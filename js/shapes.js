// Shapes for ImmersivePoints: flat outlines drawn between points in the scene, such as distance
// rings around a vehicle, the boundary of a region to annotate, or a line that measures a gap.
//
// In a scene config:
//
//   "shapes": [
//       { "type": "circle", "center": [0, 0, 0], "radius": [10, 20, 30], "label": true },
//       { "type": "rectangle", "corners": [[5, -2, 0], [15, 4, 0]], "color": "yellow", "fill": 0.15 },
//       { "type": "rectangle", "center": [20, 0, 0], "size": [4, 2], "yaw": 0.3 },
//       { "type": "polygon", "points": [[0, 0, 0], [4, 0, 0], [5, 3, 0], [1, 4, 0]], "label": "Parking" },
//       { "type": "line", "points": [[0, 0, 0], [12, 5, 0]], "label": true }
//   ]
//
//   circle     "center" and "radius" (a number, or a list for several rings), or "through" a
//              point instead of a radius. Lies flat (around the up axis) unless "normal" is given.
//   rectangle  "corners": two opposite corners, flat at the height of the first one; or "center"
//              and "size" ([length, width], or one number for a square) with an optional "yaw"
//              (radians, around the up axis). "square" is the same type.
//   polygon    "points": three or more corners, closed automatically.
//   line       "points": two or more points, not closed.
//
// "label": true writes the shape's measurement (radius, length, length x width, or area) with
// the scene's "unit" (default m); a string writes that text instead. Labels keep the same size
// on screen; "labelSize" makes them that tall in scene units instead (size null means on-screen). "fill" is the opacity of
// the inside (0 to 1, default 0: outline only).
//
// Nothing here depends on three.js: buildShape returns plain arrays the viewer turns into meshes.

const TAU = Math.PI * 2;
const CIRCLE_SEGMENTS = 96;
const TYPE_ALIASES = {
    circle: 'circle', ring: 'circle', rings: 'circle', disc: 'circle', disk: 'circle',
    rectangle: 'rectangle', rect: 'rectangle', square: 'rectangle', box: 'rectangle',
    polygon: 'polygon', area: 'polygon', region: 'polygon',
    line: 'line', polyline: 'line', segment: 'line', ruler: 'line'
};
export const SHAPE_TYPES = ['circle', 'rectangle', 'polygon', 'line'];

function vec(value, what) {
    if (!Array.isArray(value) || value.length < 3) throw new Error(what + ' must be [x, y, z]');
    const v = value.slice(0, 3).map(Number);
    if (!v.every(isFinite)) throw new Error(what + ' must be [x, y, z] numbers, not ' + JSON.stringify(value));
    return v;
}
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a) => Math.sqrt(dot(a, a));
const normalize = (a) => { const l = length(a); return l > 1e-12 ? scale(a, 1 / l) : null; };

function unitAxis(index) {
    const v = [0, 0, 0];
    v[index] = 1;
    return v;
}

// Two directions spanning the plane with the given normal. The first is as close as possible to
// the data's X axis (forward), so a circle's label sits straight ahead of its center.
function planeBasis(normal) {
    let u = normalize(sub([1, 0, 0], scale(normal, normal[0])));
    if (!u) u = normalize(sub([0, 1, 0], scale(normal, normal[1])));
    return [u, cross(normal, u)];
}

// A number for a label: at most two decimals, no trailing zeros.
export function formatMeasure(value) {
    const rounded = Math.abs(value) >= 100 ? Math.round(value * 10) / 10 : Math.round(value * 100) / 100;
    return String(rounded);
}

function labelText(shape, measure, unit) {
    if (shape.label === true) return measure;
    if (typeof shape.label === 'string' || typeof shape.label === 'number') return String(shape.label);
    return null;
}

// Area and normal of a closed polygon (Newell's method).
function polygonNormal(points) {
    let n = [0, 0, 0];
    for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length];
        n = add(n, [(a[1] - b[1]) * (a[2] + b[2]), (a[2] - b[2]) * (a[0] + b[0]), (a[0] - b[0]) * (a[1] + b[1])]);
    }
    return { area: length(n) / 2, normal: normalize(n) };
}

// Triangulates a simple polygon (convex or not) by ear clipping, after flattening it onto its
// own plane. Returns the corners as triangles, flattened: [x, y, z, x, y, z, ...].
export function triangulate(points, normal) {
    const n = points.length;
    if (n < 3 || !normal) return [];
    const [u, v] = planeBasis(normal);
    const p2 = points.map((p) => [dot(p, u), dot(p, v)]);
    let signed = 0;
    for (let i = 0; i < n; i++) {
        const a = p2[i], b = p2[(i + 1) % n];
        signed += a[0] * b[1] - b[0] * a[1];
    }
    const ccw = signed > 0;
    const remaining = [...Array(n).keys()];
    const out = [];
    const area2 = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const inside = (p, a, b, c) => area2(a, b, p) >= 0 && area2(b, c, p) >= 0 && area2(c, a, p) >= 0;
    let guard = 0;
    while (remaining.length > 3 && guard++ < n * n) {
        let clipped = false;
        for (let k = 0; k < remaining.length; k++) {
            const ia = remaining[(k + remaining.length - 1) % remaining.length], ib = remaining[k], ic = remaining[(k + 1) % remaining.length];
            let a = p2[ia], b = p2[ib], c = p2[ic];
            if (!ccw) [a, c] = [c, a];
            if (area2(a, b, c) <= 1e-12) continue;  // reflex or flat corner: not an ear
            let ear = true;
            for (const j of remaining) {
                if (j === ia || j === ib || j === ic) continue;
                if (inside(p2[j], a, b, c)) { ear = false; break; }
            }
            if (!ear) continue;
            out.push(...points[ia], ...points[ib], ...points[ic]);
            remaining.splice(k, 1);
            clipped = true;
            break;
        }
        if (!clipped) break;  // self-intersecting: fill what we have
    }
    if (remaining.length === 3) out.push(...points[remaining[0]], ...points[remaining[1]], ...points[remaining[2]]);
    return out;
}

function fan(center, ring) {
    const out = [];
    for (let i = 0; i < ring.length; i++) out.push(...center, ...ring[i], ...ring[(i + 1) % ring.length]);
    return out;
}

function fillOpacity(shape) {
    const f = Number(shape.fill);
    return f > 0 ? Math.min(1, f) : 0;
}

// Builds one shape. options.upIndex is the up axis of the data (2: Z up, 1: Y up) and
// options.unit the unit written after measurements. Returns
//   { outlines: [{ points: [[x, y, z], ...], closed }], fill: [x, y, z, ...] triangles,
//     fillOpacity, labels: [{ text, position: [x, y, z], size, normal }] }
// and throws an Error with a readable message for a shape it cannot draw.
export function buildShape(shape, options) {
    const opts = options || {};
    const up = unitAxis(opts.upIndex === undefined ? 2 : opts.upIndex);
    const unit = opts.unit === undefined ? 'm' : String(opts.unit);
    const withUnit = (text) => unit ? text + ' ' + unit : text;
    const type = TYPE_ALIASES[String(shape && shape.type || '').toLowerCase()];
    if (!type) throw new Error('Unknown shape type ' + JSON.stringify(shape && shape.type) + ': use ' + SHAPE_TYPES.join(', '));
    const result = { type: type, outlines: [], fill: [], fillOpacity: fillOpacity(shape), labels: [] };
    const labelSize = Number(shape.labelSize) > 0 ? Number(shape.labelSize) : null;

    if (type === 'circle') {
        const center = vec(shape.center || [0, 0, 0], 'A circle\'s "center"');
        const normal = shape.normal ? normalize(vec(shape.normal, 'A circle\'s "normal"')) : up;
        if (!normal) throw new Error('A circle\'s "normal" cannot be [0, 0, 0]');
        let radii = shape.radius !== undefined ? [].concat(shape.radius).map(Number) : null;
        if (!radii && shape.through) {
            const d = sub(vec(shape.through, 'A circle\'s "through"'), center);
            radii = [length(sub(d, scale(normal, dot(d, normal))))];  // measured in the circle's plane
        }
        if (!radii || !radii.length || !radii.every((r) => r > 0 && isFinite(r))) {
            throw new Error('A circle needs a "radius" (a positive number or a list of them) or a "through" point');
        }
        const [u, v] = planeBasis(normal);
        radii.forEach((r) => {
            const ring = [];
            for (let i = 0; i < CIRCLE_SEGMENTS; i++) {
                const a = TAU * i / CIRCLE_SEGMENTS;
                ring.push(add(center, add(scale(u, r * Math.cos(a)), scale(v, r * Math.sin(a)))));
            }
            result.outlines.push({ points: ring, closed: true });
            if (result.fillOpacity) result.fill.push(...fan(center, ring));
            const text = labelText(shape, withUnit(formatMeasure(r)), unit);
            if (text !== null) {
                result.labels.push({ text: text, position: add(center, scale(u, r)), size: labelSize, normal: normal });
            }
        });
        return result;
    }

    if (type === 'rectangle') {
        const upIndex = up.indexOf(1);
        const [h1, h2] = [0, 1, 2].filter((i) => i !== upIndex);
        let corners, size;
        if (shape.corners) {
            if (!Array.isArray(shape.corners) || shape.corners.length < 2) throw new Error('A rectangle\'s "corners" must be two opposite corners');
            const a = vec(shape.corners[0], 'A rectangle corner');
            const b = vec(shape.corners[1], 'A rectangle corner');
            const c = (x, y) => { const p = a.slice(); p[h1] = x; p[h2] = y; return p; };
            corners = [c(a[h1], a[h2]), c(b[h1], a[h2]), c(b[h1], b[h2]), c(a[h1], b[h2])];
            size = [Math.abs(b[h1] - a[h1]), Math.abs(b[h2] - a[h2])];
        } else {
            const center = vec(shape.center || [0, 0, 0], 'A rectangle\'s "center"');
            size = Array.isArray(shape.size) ? shape.size.slice(0, 2).map(Number) : [Number(shape.size), Number(shape.size)];
            if (!size.every((s) => s > 0 && isFinite(s))) throw new Error('A rectangle needs "corners", or a "center" and a "size" ([length, width] or one number)');
            const yaw = Number(shape.yaw) || 0;
            const ax = unitAxis(h1), ay = unitAxis(h2);
            const along = add(scale(ax, Math.cos(yaw)), scale(ay, Math.sin(yaw)));
            const across = add(scale(ax, -Math.sin(yaw)), scale(ay, Math.cos(yaw)));
            corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) =>
                add(center, add(scale(along, sx * size[0] / 2), scale(across, sy * size[1] / 2))));
        }
        if (size[0] <= 0 || size[1] <= 0) throw new Error('A rectangle cannot have zero size: ' + JSON.stringify(shape.corners || shape.size));
        result.outlines.push({ points: corners, closed: true });
        if (result.fillOpacity) result.fill.push(...corners[0], ...corners[1], ...corners[2], ...corners[0], ...corners[2], ...corners[3]);
        const center = scale(corners.reduce(add), 0.25);
        const text = labelText(shape, withUnit(formatMeasure(size[0]) + ' × ' + formatMeasure(size[1])), unit);
        if (text !== null) result.labels.push({ text: text, position: center, size: labelSize, normal: up });
        return result;
    }

    const raw = shape.points;
    if (!Array.isArray(raw)) throw new Error('A ' + type + ' needs "points": a list of [x, y, z]');
    const points = raw.map((p, i) => vec(p, 'Point ' + (i + 1) + ' of a ' + type));

    if (type === 'polygon') {
        if (points.length < 3) throw new Error('A polygon needs at least 3 points');
        const { area, normal } = polygonNormal(points);
        result.outlines.push({ points: points, closed: true });
        if (result.fillOpacity) result.fill.push(...triangulate(points, normal));
        const center = scale(points.reduce(add), 1 / points.length);
        const text = labelText(shape, withUnit(formatMeasure(area)) + (unit ? '²' : ''), unit);
        if (text !== null) result.labels.push({ text: text, position: center, size: labelSize, normal: normal || up });
        return result;
    }

    // line
    if (points.length < 2) throw new Error('A line needs at least 2 points');
    result.fillOpacity = 0;
    result.outlines.push({ points: points, closed: false });
    let total = 0;
    const lengths = [];
    for (let i = 1; i < points.length; i++) {
        lengths.push(length(sub(points[i], points[i - 1])));
        total += lengths[lengths.length - 1];
    }
    // The label goes halfway along the line.
    let walked = 0, middle = points[0];
    for (let i = 0; i < lengths.length; i++) {
        if (walked + lengths[i] >= total / 2) {
            const t = lengths[i] > 0 ? (total / 2 - walked) / lengths[i] : 0;
            middle = add(points[i], scale(sub(points[i + 1], points[i]), t));
            break;
        }
        walked += lengths[i];
    }
    const text = labelText(shape, withUnit(formatMeasure(total)), unit);
    if (text !== null) result.labels.push({ text: text, position: middle, size: labelSize, normal: up });
    return result;
}

// Distance rings for the rings= URL parameter: "10,20,30" or "10-50/10" (from 10 to 50 every 10).
export function parseRings(text) {
    const value = String(text).trim();
    const range = /^([\d.]+)\s*-\s*([\d.]+)\s*\/\s*([\d.]+)$/.exec(value);
    let radii;
    if (range) {
        const [from, to, step] = range.slice(1).map(Number);
        if (!(step > 0) || !(to >= from)) throw new Error('rings= range must be like 10-50/10');
        radii = [];
        for (let r = from; r <= to + 1e-9 && radii.length < 1000; r += step) radii.push(Math.round(r * 1e6) / 1e6);
    } else {
        radii = value.split(/[,;\s]+/).filter(Boolean).map(Number);
    }
    radii = radii.filter((r) => r > 0 && isFinite(r));
    if (!radii.length) throw new Error('rings= needs radii, such as 10,20,30 or 10-50/10');
    return radii;
}
