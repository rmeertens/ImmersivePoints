// Paths (trajectories) for ImmersivePoints: where a robot, a car or a tracked object has been.
// A path is a list of poses (x, y, z, optionally a time) drawn as a tube through them, with a
// dot at every pose and an arrow at the newest one, pointing the way it was going.
//
// In a scene config:
//
//   "paths": [
//       { "source": "url", "url": "https://host/tracks.path", "type": "IXYZT", "trail": 3 },
//       { "points": [[0, 0, 0], [1, 0, 0], [2, 0.5, 0]], "color": "orange", "width": 0.1 }
//   ]
//
// A file (or "base64") holds big-endian float32 rows, like the other ImmersivePoints formats:
//
//   XYZ     3 values   x, y, z               one path, in order
//   IXYZ    4 values   track id, x, y, z     the default: one path per track id
//   IXYZT   5 values   track id, x, y, z, t  with a time per pose
//
// Rows of a track don't have to be next to each other: the output of a tracker, written frame by
// frame with every object interleaved, works as it is. With times, a track's poses are sorted by
// time; without, they stay in file order. Inline "points" are [x, y, z] or [x, y, z, t] rows of
// one path. Rows with a NaN or infinite value are skipped.
//
// Times only matter in a sequence: a pose shows once the sequence reaches its time, so paths
// grow as the sequence plays, and "trail" keeps only the last part. A frame's time is its "time"
// in the config, otherwise its position in the sequence (0 for the first frame).
//
// Nothing here depends on three.js: the viewer builds the meshes from what this returns.

export const PATH_COLUMNS = { XYZ: 3, IXYZ: 4, IXYZT: 5 };

// Times of poses that are always shown, and of things that never disappear.
export const ALWAYS = 3.0e38;

// Reads float32 rows (a Float32Array) of the given type into tracks:
// [{ id, positions: Float32Array (x, y, z, ...), times: Float32Array or null }]
export function tracksFromFloats(floats, type) {
    var kind = String(type || 'IXYZ').toUpperCase();
    var columns = PATH_COLUMNS[kind];
    if (!columns) throw new Error('Unknown path type "' + type + '": expected XYZ, IXYZ or IXYZT');
    if (floats.length % columns !== 0) {
        throw new Error(floats.length + ' values cannot be divided into ' + kind + ' rows (' + columns + ' float32 values each)');
    }
    var hasId = kind !== 'XYZ';
    var hasTime = kind === 'IXYZT';
    var byId = new Map();
    for (var row = 0; row < floats.length; row += columns) {
        var ok = true;
        for (var c = 0; c < columns; c++) {
            if (!isFinite(floats[row + c])) { ok = false; break; }
        }
        if (!ok) continue;
        var id = hasId ? floats[row] : 0;
        var start = hasId ? row + 1 : row;
        var track = byId.get(id);
        if (!track) {
            track = { id: id, xyz: [], t: [] };
            byId.set(id, track);
        }
        track.xyz.push(floats[start], floats[start + 1], floats[start + 2]);
        if (hasTime) track.t.push(floats[start + 3]);
    }
    var tracks = [];
    byId.forEach(function (track) {
        tracks.push(finishTrack(track.id, track.xyz, hasTime ? track.t : null));
    });
    return tracks;
}

// Reads inline "points": [[x, y, z], ...] or [[x, y, z, t], ...] into one track.
export function tracksFromInline(points, id) {
    if (!Array.isArray(points)) throw new Error('"points" of a path must be a list of [x, y, z] or [x, y, z, t] rows');
    var timed = points.length > 0 && Array.isArray(points[0]) && points[0].length >= 4;
    var xyz = [];
    var t = [];
    points.forEach(function (p) {
        if (!Array.isArray(p) || p.length < 3) return;
        var values = p.slice(0, timed ? 4 : 3).map(Number);
        if (values.length < (timed ? 4 : 3) || !values.every(isFinite)) return;
        xyz.push(values[0], values[1], values[2]);
        if (timed) t.push(values[3]);
    });
    return [finishTrack(id === undefined ? 0 : id, xyz, timed ? t : null)];
}

function finishTrack(id, xyz, times) {
    var n = xyz.length / 3;
    var order = null;
    if (times) {
        order = new Array(n);
        for (var k = 0; k < n; k++) order[k] = k;
        order.sort(function (a, b) { return times[a] - times[b] || a - b; });
    }
    var positions = new Float32Array(n * 3);
    var sortedTimes = times ? new Float32Array(n) : null;
    for (var i = 0; i < n; i++) {
        var j = order ? order[i] : i;
        positions[i * 3] = xyz[j * 3];
        positions[i * 3 + 1] = xyz[j * 3 + 1];
        positions[i * 3 + 2] = xyz[j * 3 + 2];
        if (sortedTimes) sortedTimes[i] = times[j];
    }
    return { id: id, positions: positions, times: sortedTimes };
}

// A distinct color per track id, as RGB in 0..1: hues spread by the golden ratio, so nearby
// ids get clearly different colors. Track 0 is orange.
export function trackColor(id) {
    var hue = ((0.08 + id * 0.618033988749895) % 1 + 1) % 1;
    return hslToRgb(hue, 0.9, 0.55);
}

function hslToRgb(h, s, l) {
    function channel(n) {
        var k = (n + h * 12) % 12;
        var a = s * Math.min(l, 1 - l);
        return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    }
    return [channel(0), channel(8), channel(4)];
}

// When each part of a track shows, as [appear, disappear, stamp] per item: an item is drawn while
// appear <= now < disappear, and with a trail only while now - stamp <= trail.
//   segments: one per pair of consecutive poses, shown once the later pose is reached
//   markers:  one per pose
//   arrows:   at the newest pose reached, so one per pose for a timed track, which hands over
//             to the next pose when its time comes; only at the last pose for an untimed one
export function trackSpans(track) {
    var n = track.positions.length / 3;
    var times = track.times;
    var segments = [];
    var markers = [];
    var arrows = [];
    for (var i = 0; i < n; i++) {
        var t = times ? times[i] : -ALWAYS;
        var stamp = times ? times[i] : ALWAYS;
        markers.push([i, t, ALWAYS, stamp]);
        if (i > 0) segments.push([i - 1, i, t, ALWAYS, stamp]);
        if (times) {
            arrows.push([i, t, i + 1 < n ? times[i + 1] : ALWAYS, stamp]);
        } else if (i === n - 1) {
            arrows.push([i, -ALWAYS, ALWAYS, ALWAYS]);
        }
    }
    return { segments: segments, markers: markers, arrows: arrows };
}
