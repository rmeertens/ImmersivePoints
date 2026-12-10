// Sequence playback for ImmersivePoints: a scene whose points, boxes and lines change over time,
// such as a lidar recording with one point cloud per sweep.
//
// A sequence is part of the scene config (jsonb64=, config= or the url= shorthand):
//
//   "sequence": {                                   numbered files, expanded with a template
//       "points": { "url": "https://host/scan_{i:04}.xyzi", "type": "XYZI" },
//       "bboxes": { "url": "https://host/boxes_{i:04}.bbox" },
//       "lines":  { "url": "https://host/lines_{i:04}.lines" },
//       "paths":  { "url": "https://host/paths_{i:04}.path" },
//       "start": 0, "count": 200                    or "end": 199 (inclusive); optional "step"
//   },
//   "frames": [ { "points": [...], "bboxes": [...], "lines": [...], "paths": [...], "label": "t=0.1s",
//                 "time": 0.1 }, ... ],
//                                                   "label" is optional and shown next to the frame number;
//                                                   "time" is optional, see SequencePlayer.time()
//   "fps": 10, "loop": true, "autoplay": true,
//   "parallelFrames": 12, "keepFrames": 100      how many frames load at once (default 12), and
//                                                   how many stay loaded (default all); also in the URL
//
// "frames" is an explicit list in which every frame uses the same schema as a static scene.
// Top-level "points", "bboxes", "lines", "paths" and "objects" stay visible for the whole sequence.
// A frame can also carry "shapes", "texts" and "cameras", and any entry a "group" (see the viewer).
//
// Nothing in this module depends on three.js: the viewer passes in a loadFrame function that
// returns any object with a `visible` flag, which keeps the playback logic testable on its own.

import { hueToRGB, robustRange } from './cloudini.js';

export const POINTS_PER_ROW = { XYZ: 3, XYZI: 4, XYZRGB: 6 };

const MAX_FRAMES = 100000;
const PLACEHOLDER = /\{i(?::(\d+)d?)?\}/g; // {i}, {i:4}, {i:04} or {i:04d}

// Braces can arrive percent-encoded when the template was part of a URL.
function decodeBraces(template) {
    return String(template).replace(/%7B/gi, '{').replace(/%7D/gi, '}');
}

export function isFrameTemplate(url) {
    return typeof url === 'string' && /\{i(?::\d+d?)?\}/.test(decodeBraces(url));
}

// Fills {i} or a zero-padded {i:04} with the frame number.
export function fillTemplate(template, index) {
    return decodeBraces(template).replace(PLACEHOLDER, function (_, width) {
        var text = String(Math.abs(index));
        if (width) {
            while (text.length < parseInt(width, 10)) text = '0' + text;
        }
        return (index < 0 ? '-' : '') + text;
    });
}

// Parses the frames= URL parameter: "0-199" (inclusive range) or "200" (count from 0).
export function parseFrameRange(text) {
    var value = String(text).trim();
    var range = /^(-?\d+)\s*(?:-|\.\.)\s*(-?\d+)$/.exec(value);
    if (range) {
        return { start: parseInt(range[1], 10), end: parseInt(range[2], 10) };
    }
    if (/^\d+$/.test(value)) {
        return { start: 0, count: parseInt(value, 10) };
    }
    throw new Error('frames= must be a range like 0-199 or a count like 200, not "' + text + '"');
}

function integer(value, fallback) {
    if (value === undefined || value === null || value === '') return fallback;
    var n = Number(value);
    if (!Number.isInteger(n)) throw new Error('Expected a whole number, got ' + JSON.stringify(value));
    return n;
}

// Turns a scene config into a list of frame specs, each shaped like a static scene.
export function expandFrames(config) {
    if (Array.isArray(config.frames)) {
        if (config.frames.length > MAX_FRAMES) throw new Error('A sequence can have at most ' + MAX_FRAMES + ' frames');
        return config.frames.slice();
    }
    var seq = config.sequence;
    if (!seq) return [];

    var start = integer(seq.start, 0);
    var step = integer(seq.step, 1);
    if (step === 0) throw new Error('"step" cannot be 0');
    var count;
    if (seq.count !== undefined) {
        count = integer(seq.count);
    } else if (seq.end !== undefined) {
        count = Math.floor((integer(seq.end) - start) / step) + 1;
    } else {
        throw new Error('A sequence needs "count" or "end" to know how many frames there are');
    }
    if (!(count > 0)) throw new Error('The sequence has no frames (count ' + count + ')');
    if (count > MAX_FRAMES) throw new Error('A sequence can have at most ' + MAX_FRAMES + ' frames');

    var kinds = ['points', 'bboxes', 'lines', 'paths'].filter(function (kind) { return seq[kind]; });
    if (!kinds.length) throw new Error('A sequence needs a "points", "bboxes", "lines" or "paths" entry with a url template');
    kinds.forEach(function (kind) {
        if (!seq[kind].url) throw new Error('sequence.' + kind + ' needs a "url"');
    });

    var frames = [];
    for (var k = 0; k < count; k++) {
        var index = start + k * step;
        var frame = {};
        kinds.forEach(function (kind) {
            frame[kind] = [Object.assign({}, seq[kind], { source: 'url', url: fillTemplate(seq[kind].url, index) })];
        });
        frames.push(frame);
    }
    return frames;
}

// Converts ImmersivePoints floats (XYZ, XYZI or XYZRGB rows) to position and color arrays.
// `floats` is a Float32Array or the raw file (big-endian float32, as an ArrayBuffer or view),
// which is read in place so a large cloud is not copied first. Colors come out as RGB bytes.
// XYZ points are colored by height, blue (low) to red (high). upIndex is the up axis:
// 2 for Z up (the default), 1 for Y up.
export function floatsToPointArrays(floats, pointType, upIndex) {
    var up = upIndex === undefined ? 2 : upIndex;
    var type = String(pointType || '').toUpperCase();
    var ppr = POINTS_PER_ROW[type];
    if (!ppr) throw new Error('Unknown point type "' + pointType + '": expected XYZ, XYZI, XYZRGB or CLOUDINI');
    var view = floats instanceof Float32Array ? null
        : ArrayBuffer.isView(floats) ? new DataView(floats.buffer, floats.byteOffset, floats.byteLength)
        : new DataView(floats);
    var bytes = view ? view.byteLength : floats.length * 4;
    if (bytes % 4 !== 0) throw new Error('File size (' + bytes + ' bytes) is not a multiple of 4: not a float32 file');
    var length = bytes / 4;
    if (length === 0) throw new Error('The point cloud is empty');
    if (length % ppr !== 0) {
        throw new Error(bytes + ' bytes cannot be divided into ' + type + ' points (' + ppr + ' float32 values each)');
    }
    var get = view ? function (k) { return view.getFloat32(k * 4, false); } : function (k) { return floats[k]; };
    var count = length / ppr;
    var positions = new Float32Array(count * 3);
    var colors = new Uint8Array(count * 3);
    var rgb = new Float32Array(3);
    for (var i = 0; i < count; i++) {
        var row = i * ppr;
        positions[i * 3] = get(row);
        positions[i * 3 + 1] = get(row + 1);
        positions[i * 3 + 2] = get(row + 2);
        if (type === 'XYZI') {
            hueToRGB(get(row + 3), rgb, 0);
            setColor(colors, i * 3, rgb[0], rgb[1], rgb[2]);
        } else if (type === 'XYZRGB') {
            setColor(colors, i * 3, get(row + 3), get(row + 4), get(row + 5));
        }
    }
    if (type === 'XYZ') {
        var heights = new Float32Array(count);
        for (var j = 0; j < count; j++) heights[j] = positions[j * 3 + up];
        var range = robustRange(heights, count);
        var span = range[1] - range[0] || 1;
        for (var p = 0; p < count; p++) {
            var t = Math.min(1, Math.max(0, (heights[p] - range[0]) / span));
            hueToRGB(0.7 * (1 - t), rgb, 0);
            setColor(colors, p * 3, rgb[0], rgb[1], rgb[2]);
        }
    }
    return { count: count, positions: positions, colors: colors };
}

// Stores an RGB color in 0..1 as bytes.
function setColor(colors, i, r, g, b) {
    colors[i] = Math.min(255, Math.max(0, r * 255 + 0.5));
    colors[i + 1] = Math.min(255, Math.max(0, g * 255 + 0.5));
    colors[i + 2] = Math.min(255, Math.max(0, b * 255 + 0.5));
}

// Loads frames in the background and steps through them over time.
//
// options.frames      frame specs from expandFrames
// options.loadFrame   (spec, index) => Promise of an object with a `visible` flag
// options.parent      gets parent.add(object) for every loaded frame
// options.onChange    called after anything visible changes (frame, play state, loading)
// options.concurrency how many frames load at the same time (default 12)
// options.keep        how many frames to keep loaded, from the current one on (default: all of
//                     them; at least 2). Frames further away are removed again, and loaded again when needed.
// options.unloadFrame (object, index) => called for a frame that is removed, to free it
//
// Playback starts as soon as the first frame is there. Frames load several at a time, nearest
// to the current frame first, so loading keeps up with the playhead; playback waits on a frame
// that has not loaded yet, and skips frames that failed to load.
export const DEFAULT_CONCURRENCY = 12;

export class SequencePlayer {
    constructor(options) {
        this.frames = options.frames;
        this.loadFrame = options.loadFrame;
        this.parent = options.parent;
        this.onChange = options.onChange || function () {};
        this.fps = options.fps > 0 ? options.fps : 10;
        this.loop = options.loop !== false;
        this.playing = options.autoplay !== false;
        this.concurrency = Math.max(1, Math.floor(options.concurrency) || DEFAULT_CONCURRENCY);
        // At least the current frame and the next one, or playback would wait forever.
        this.keep = options.keep > 0 ? Math.max(2, Math.floor(options.keep)) : Infinity;
        this.unloadFrame = options.unloadFrame || null;
        this.active = 0;

        var n = this.frames.length;
        this.objects = new Array(n).fill(null);
        this.status = new Array(n).fill('pending');
        this.errors = new Array(n).fill(null);
        this.loadedCount = 0;
        this.failedCount = 0;
        this.current = 0;
        this.elapsed = 0;
        this.buffering = false;
        this.stopped = false;
    }

    get length() {
        return this.frames.length;
    }

    // Starts loading. Resolves once the first frame is shown, rejects if it fails to load.
    start() {
        var self = this;
        return new Promise(function (resolve, reject) {
            self._first = { resolve: resolve, reject: reject };
            // The first frame loads on its own, so it does not share the connection with the
            // ones after it: playback starts sooner, and the rest follows once it is there.
            self._load(self.current);
        });
    }

    stop() {
        this.stopped = true;
        this.playing = false;
    }

    // The next frame to load: the first one not loaded yet from the current frame on, among the
    // frames to keep.
    _nextPending() {
        var n = this.length;
        var reach = Math.min(n, this.keep);
        for (var k = 0; k < reach; k++) {
            var i = (this.current + k) % n;
            if (this.status[i] === 'pending') return i;
        }
        return -1;
    }

    // Starts loading frames until `concurrency` of them are on their way.
    _fill() {
        while (!this.stopped && this.active < this.concurrency) {
            var i = this._nextPending();
            if (i < 0) return;
            this._load(i);
        }
    }

    _load(i) {
        var self = this;
        this.status[i] = 'loading';
        this.active++;
        Promise.resolve()
            .then(function () { return self.loadFrame(self.frames[i], i); })
            .then(function (object) {
                if (self.stopped) return;
                object.visible = (i === self.current);
                self.objects[i] = object;
                self.status[i] = 'ready';
                self.loadedCount++;
                if (self.parent) self.parent.add(object);
            }, function (error) {
                self.status[i] = 'failed';
                self.errors[i] = error;
                self.failedCount++;
                console.warn('Sequence frame ' + (i + 1) + ' failed to load:', error);
            })
            .then(function () {
                self.active--;
                if (self._first && self.status[0] !== 'loading' && self.status[0] !== 'pending') {
                    var first = self._first;
                    self._first = null;
                    if (self.status[0] === 'ready') {
                        first.resolve();
                    } else {
                        self.stop();
                        first.reject(self.errors[0] || new Error('The first frame failed to load'));
                    }
                }
                self._evict();
                self.onChange(self);
                self._fill();
            });
    }

    // With a limited "keep", removes the loaded frames that are furthest ahead of the current one
    // (the ones just played are the furthest: playback reaches them last).
    _evict() {
        if (this.keep >= this.length) return;
        var n = this.length;
        for (var k = n - 1; k >= this.keep && this.loadedCount > this.keep; k--) {
            var i = (this.current + k) % n;
            if (this.status[i] === 'ready') this._unload(i);
        }
    }

    _unload(i) {
        var object = this.objects[i];
        this.objects[i] = null;
        this.status[i] = 'pending';
        this.loadedCount--;
        if (!object) return;
        if (this.parent && this.parent.remove) this.parent.remove(object);
        if (this.unloadFrame) {
            try {
                this.unloadFrame(object, i);
            } catch (error) {
                console.warn('Could not free sequence frame ' + (i + 1) + ':', error);
            }
        }
    }

    isAvailable(i) {
        return this.status[i] === 'ready' || this.status[i] === 'failed';
    }

    // Advances playback by dt seconds. Call it once per rendered frame.
    update(dt) {
        if (!this.playing || this.stopped) return;
        var frameDuration = 1 / this.fps;
        // Cap the backlog so a hidden tab does not fast-forward through many frames at once.
        this.elapsed = Math.min(this.elapsed + dt, Math.max(1, frameDuration));
        var changed = false;
        var wasBuffering = this.buffering;
        this.buffering = false;
        while (this.elapsed >= frameDuration) {
            var next = this.current + 1;
            if (next >= this.length) {
                if (!this.loop) {
                    this.playing = false;
                    this.elapsed = 0;
                    changed = true;
                    break;
                }
                next = 0;
            }
            if (!this.isAvailable(next)) {
                this.buffering = true;
                this.elapsed = frameDuration;
                break;
            }
            this._show(next);
            this.elapsed -= frameDuration;
            changed = true;
        }
        if (changed || wasBuffering !== this.buffering) this.onChange(this);
    }

    _show(i) {
        var previous = this.objects[this.current];
        if (previous) previous.visible = false;
        this.current = i;
        var object = this.objects[i];
        if (object) object.visible = true;
        if (this.keep < this.length) {
            this._evict();
            this._fill();
        }
    }

    seek(i) {
        var n = this.length;
        var target = Math.max(0, Math.min(n - 1, Math.round(i)));
        this._show(target);
        this.elapsed = 0;
        this.buffering = false;
        this.onChange(this);
    }

    // Steps forward (1) or back (-1), wrapping around, and pauses.
    step(delta) {
        this.playing = false;
        var n = this.length;
        this.seek(((this.current + delta) % n + n) % n);
    }

    togglePlay() {
        if (!this.playing && !this.loop && this.current === this.length - 1) {
            this._show(0);
        }
        this.playing = !this.playing;
        this.elapsed = 0;
        this.onChange(this);
    }

    // The time of a frame, which timed paths are shown up to: the frame's "time" if the config
    // gave one, otherwise its position in the sequence (0 for the first frame).
    time(i) {
        var index = i === undefined ? this.current : i;
        var frame = this.frames[index];
        var t = frame && frame.time !== undefined && frame.time !== null ? Number(frame.time) : NaN;
        return isFinite(t) ? t : index;
    }

    // The frame's own "label" (e.g. a timestamp) if the config gave one, otherwise null.
    label(i) {
        var frame = this.frames[i === undefined ? this.current : i];
        return frame && frame.label !== undefined && frame.label !== null ? String(frame.label) : null;
    }
}
