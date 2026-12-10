// Cameras for ImmersivePoints: where a camera is, which way it looks, and the outline of what it
// sees (its view frustum, drawn out to a range). The viewer can also show the scene through one.
//
// In a scene config:
//
//   "cameras": [
//       { "name": "Front", "position": [1.5, 0, 1.4], "lookAt": [20, 0, 0], "fov": 90, "aspect": 1.78, "range": 25 },
//       { "name": "Left", "position": [0, 0.8, 1.4], "rotation": [0, 0.2, 1.57], "fov": [100, 60] },
//       { "position": [2, 0, 1.5], "quaternion": [x, y, z, w], "convention": "opencv",
//         "intrinsics": [fx, fy, cx, cy], "resolution": [1920, 1080] },
//       { "pose": [[r, r, r, x], [r, r, r, y], [r, r, r, z], [0, 0, 0, 1]], "convention": "opengl" }
//   ]
//
// Where it looks, from the first of these that is given:
//   pose        a 4x4 camera-to-world matrix (nested rows, or 16 numbers row by row). It sets the
//               position too.
//   lookAt      a point [x, y, z] to look at, with the image upright (no roll).
//   quaternion  [x, y, z, w], a rotation.
//   rotation    [x, y, z] in radians, a rotation like the ones of boxes and models (XYZ order).
//   nothing     looks forward (+X in the default axes) with the image upright.
// A rotation turns the camera from its rest pose, which "convention" says:
//   body        (the default) looking along the data's forward axis, up along its up axis
//   opencv      looking along +Z with the image's up along -Y (also "optical", "colmap", "ros":
//               the camera frame of OpenCV, COLMAP and ROS optical frames)
//   opengl      looking along -Z with up along +Y (also "nerf", "blender", "threejs")
//
// What it sees:
//   intrinsics  [fx, fy, cx, cy] or { fx, fy, cx, cy }, or "K", the 3x3 camera matrix, with
//               "resolution" [width, height] in pixels (default: twice the principal point).
//               The principal point may be off center, which tilts the outline.
//   fov         field of view in degrees: the horizontal one (default 60), or [horizontal,
//               vertical]. With one number the vertical one follows from "aspect" (width /
//               height), or from "resolution", or 4:3.
//   range       how far the outline reaches, along the view direction (default 5).
//   near        draws a second, smaller rectangle at this distance (default: none).
//   fill        the opacity of the sides at the lens (default 0.18); they fade out toward the range.
//
// Nothing here depends on three.js: buildCamera returns plain arrays the viewer turns into meshes.

const DEG = Math.PI / 180;
const DEFAULT_FOV = 60;
const DEFAULT_ASPECT = 4 / 3;
const DEFAULT_RANGE = 5;
const DEFAULT_FILL = 0.18;

const CONVENTIONS = {
    body: 'body', default: 'body', flu: 'body',
    opencv: 'opencv', optical: 'opencv', colmap: 'opencv', ros: 'opencv', rdf: 'opencv',
    opengl: 'opengl', nerf: 'opengl', blender: 'opengl', threejs: 'opengl', rub: 'opengl'
};

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (a) => { const l = Math.sqrt(dot(a, a)); return l > 1e-12 ? scale(a, 1 / l) : null; };
const apply = (m, v) => [dot(m[0], v), dot(m[1], v), dot(m[2], v)];

function numbers(value, count, what) {
    const flat = Array.isArray(value) ? [].concat(...value.map((v) => Array.isArray(v) ? v : [v])) : null;
    if (!flat || flat.length < count) throw new Error(what);
    const out = flat.slice(0, count).map(Number);
    if (!out.every(isFinite)) throw new Error(what);
    return out;
}

function vec(value, what) {
    return numbers(value, 3, what + ' must be [x, y, z]');
}

// A rotation matrix (rows) from Euler angles in XYZ order, the order three.js uses for the
// rotations of boxes and models, so a camera turns the same way they do.
function eulerXYZ(x, y, z) {
    const a = Math.cos(x), b = Math.sin(x), c = Math.cos(y), d = Math.sin(y), e = Math.cos(z), f = Math.sin(z);
    return [
        [c * e, -c * f, d],
        [a * f + b * e * d, a * e - b * f * d, -b * c],
        [b * f - a * e * d, b * e + a * f * d, a * c]
    ];
}

function quaternionMatrix(q) {
    const l = Math.hypot(q[0], q[1], q[2], q[3]);
    if (!(l > 1e-12)) throw new Error('A camera\'s "quaternion" cannot be all zeros');
    const [x, y, z, w] = q.map((v) => v / l);
    return [
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]
    ];
}

// The camera's rest pose: the direction it looks and the direction of the top of its image.
function restPose(convention, frame) {
    if (convention === 'opencv') return { forward: [0, 0, 1], up: [0, -1, 0] };
    if (convention === 'opengl') return { forward: [0, 0, -1], up: [0, 1, 0] };
    return { forward: frame.forward, up: frame.up };
}

// Where the camera is and which way it looks: { position, forward, up, right }, unit vectors in
// the data's axes. frame.forward and frame.up are the data's own forward and up axes.
export function cameraPose(entry, frame) {
    const name = String(entry.convention || 'body').toLowerCase();
    const convention = CONVENTIONS[name];
    if (!convention) throw new Error('Unknown camera "convention" ' + JSON.stringify(entry.convention) + ': use body, opencv or opengl');
    const rest = restPose(convention, frame);
    let position = vec(entry.position || [0, 0, 0], 'A camera\'s "position"');
    let rotation = null;

    if (entry.pose !== undefined) {
        const m = numbers(entry.pose, 12, 'A camera\'s "pose" must be a 4x4 (or 3x4) matrix, row by row');
        rotation = [[m[0], m[1], m[2]], [m[4], m[5], m[6]], [m[8], m[9], m[10]]];
        position = [m[3], m[7], m[11]];
    } else if (entry.lookAt !== undefined) {
        const forward = normalize(sub(vec(entry.lookAt, 'A camera\'s "lookAt"'), position));
        if (!forward) throw new Error('A camera cannot look at its own position');
        // Upright: the image's top points along the data's up axis, as far as it can.
        let up = normalize(sub(frame.up, scale(forward, dot(frame.up, forward))));
        if (!up) up = normalize(sub(frame.forward, scale(forward, dot(frame.forward, forward))));  // straight up or down
        return { position: position, forward: forward, up: up, right: cross(forward, up) };
    } else if (entry.quaternion !== undefined) {
        rotation = quaternionMatrix(numbers(entry.quaternion, 4, 'A camera\'s "quaternion" must be [x, y, z, w]'));
    } else if (entry.rotation !== undefined) {
        const r = vec(entry.rotation, 'A camera\'s "rotation"');
        rotation = eulerXYZ(r[0], r[1], r[2]);
    }

    let forward = rotation ? apply(rotation, rest.forward) : rest.forward;
    let up = rotation ? apply(rotation, rest.up) : rest.up;
    forward = normalize(forward);
    up = forward && normalize(sub(up, scale(forward, dot(up, forward))));
    if (!forward || !up) throw new Error('A camera\'s rotation is not a rotation: ' + JSON.stringify(entry.pose || entry.quaternion || entry.rotation));
    return { position: position, forward: forward, up: up, right: cross(forward, up) };
}

function readIntrinsics(entry) {
    let fx, fy, cx, cy;
    if (entry.K !== undefined) {
        const k = numbers(entry.K, 9, 'A camera\'s "K" must be a 3x3 matrix');
        [fx, cx, fy, cy] = [k[0], k[2], k[4], k[5]];
    } else if (Array.isArray(entry.intrinsics)) {
        [fx, fy, cx, cy] = numbers(entry.intrinsics, 4, 'A camera\'s "intrinsics" must be [fx, fy, cx, cy]');
    } else {
        const i = entry.intrinsics || {};
        [fx, fy, cx, cy] = [i.fx, i.fy, i.cx, i.cy].map(Number);
        if (![fx, fy, cx, cy].every(isFinite)) throw new Error('A camera\'s "intrinsics" needs fx, fy, cx and cy');
    }
    if (!(fx > 0 && fy > 0)) throw new Error('A camera\'s focal lengths (fx, fy) must be positive');
    const resolution = entry.resolution !== undefined
        ? numbers(entry.resolution, 2, 'A camera\'s "resolution" must be [width, height] in pixels')
        : [2 * cx, 2 * cy];
    if (!(resolution[0] > 0 && resolution[1] > 0)) throw new Error('A camera needs a "resolution" [width, height] with its intrinsics');
    return {
        left: cx / fx, right: (resolution[0] - cx) / fx,
        top: cy / fy, bottom: (resolution[1] - cy) / fy
    };
}

// How far the view reaches to each side, as tangents of the angles from the view direction:
// { left, right, top, bottom }. All four are the same distance for an ordinary lens.
export function cameraTangents(entry) {
    if (entry.K !== undefined || entry.intrinsics !== undefined) {
        const t = readIntrinsics(entry);
        if (!(t.left + t.right > 0 && t.top + t.bottom > 0)) throw new Error('The camera\'s principal point lies outside its image');
        return t;
    }
    const fov = entry.fov === undefined ? [DEFAULT_FOV] : [].concat(entry.fov).map(Number);
    if (!fov.length || !fov.slice(0, 2).every((f) => f > 0 && f < 180)) {
        throw new Error('A camera\'s "fov" must be degrees between 0 and 180, or [horizontal, vertical]');
    }
    const h = Math.tan(fov[0] * DEG / 2);
    let v;
    if (fov.length > 1) {
        v = Math.tan(fov[1] * DEG / 2);
    } else {
        let aspect = DEFAULT_ASPECT;
        if (entry.aspect !== undefined) {
            aspect = Number(entry.aspect);
        } else if (entry.resolution !== undefined) {
            const r = numbers(entry.resolution, 2, 'A camera\'s "resolution" must be [width, height] in pixels');
            aspect = r[0] / r[1];
        }
        if (!(aspect > 0 && isFinite(aspect))) throw new Error('A camera\'s "aspect" must be a positive number (width / height)');
        v = h / aspect;
    }
    return { left: h, right: h, top: v, bottom: v };
}

// Builds one camera. options.forward and options.up are the data's forward and up axes, and
// options.name the name it gets without a "name". Returns
//   { name, position, forward, up, right, tangents, fov: [horizontal, vertical] in degrees, range,
//     outlines: [{ points, closed }], fill: [x, y, z, ...] triangles of the sides, fillFade: a weight
//     per fill vertex (1 at the lens, 0 at the range: the fill fades out), fillOpacity,
//     marker: [x, y, z, ...] triangle on the top edge, body: { size }, label: { text, position } }
// and throws an Error with a readable message for a camera it cannot draw.
export function buildCamera(entry, options) {
    if (!entry || typeof entry !== 'object') throw new Error('A camera must be an object, such as { "position": [0, 0, 1], "lookAt": [10, 0, 0] }');
    const opts = options || {};
    const frame = { forward: opts.forward || [1, 0, 0], up: opts.up || [0, 0, 1] };
    const pose = cameraPose(entry, frame);
    const tangents = cameraTangents(entry);
    const range = entry.range === undefined ? DEFAULT_RANGE : Number(entry.range);
    if (!(range > 0 && isFinite(range))) throw new Error('A camera\'s "range" must be a positive number');
    const near = entry.near === undefined ? 0 : Number(entry.near);
    if (!(near >= 0 && near < range)) throw new Error('A camera\'s "near" must be between 0 and its range (' + range + ')');

    const { position, forward, up, right } = pose;
    const at = (depth, sx, sy) => add(position, scale(add(forward, add(scale(right, sx), scale(up, sy))), depth));
    const rect = (depth) => [
        at(depth, -tangents.left, tangents.top), at(depth, tangents.right, tangents.top),
        at(depth, tangents.right, -tangents.bottom), at(depth, -tangents.left, -tangents.bottom)
    ];
    const far = rect(range);
    const start = near > 0 ? rect(near) : [position, position, position, position];

    const outlines = [{ points: far, closed: true }];
    for (let i = 0; i < 4; i++) outlines.push({ points: [start[i], far[i]], closed: false });
    if (near > 0) outlines.push({ points: start, closed: true });

    // A small triangle on the top edge, pointing up, shows which way up the image is.
    const topMiddle = scale(add(far[0], far[1]), 0.5);
    const half = Math.min(range * (tangents.left + tangents.right), range * (tangents.top + tangents.bottom)) * 0.06;
    const marker = [add(topMiddle, scale(right, -half)), add(topMiddle, scale(right, half)), add(topMiddle, scale(up, half * 1.4))];
    outlines.push({ points: marker, closed: true });

    const fillOpacity = entry.fill === undefined ? DEFAULT_FILL : Math.min(1, Math.max(0, Number(entry.fill) || 0));
    // The sides only, fading from the lens (or the near rectangle) to nothing at the range, like
    // a beam of light: overlapping cameras stay readable, and nothing walls off the far end.
    const fill = [], fillFade = [];
    if (fillOpacity > 0) {
        for (let i = 0; i < 4; i++) {
            const j = (i + 1) % 4;
            fill.push(...start[i], ...far[i], ...far[j]);
            fillFade.push(1, 0, 0);
            if (near > 0) {
                fill.push(...start[i], ...far[j], ...start[j]);
                fillFade.push(1, 0, 1);
            }
        }
    }

    const size = Number(entry.size) > 0 ? Number(entry.size) : range * 0.03;
    const name = entry.name !== undefined && entry.name !== null && String(entry.name) !== '' ? String(entry.name) : (opts.name || 'Camera');
    const fov = [
        (Math.atan(tangents.left) + Math.atan(tangents.right)) / DEG,
        (Math.atan(tangents.top) + Math.atan(tangents.bottom)) / DEG
    ];
    let label = null;
    if (entry.label === true) label = name;
    else if (typeof entry.label === 'string' || typeof entry.label === 'number') label = String(entry.label);

    return {
        name: name, position: position, forward: forward, up: up, right: right,
        tangents: tangents, fov: fov, range: range,
        outlines: outlines, fill: fill, fillFade: fillFade, fillOpacity: fillOpacity,
        marker: [].concat(...marker), body: { size: size },
        label: label === null ? null : { text: label, position: add(position, scale(up, size * 0.6)) }
    };
}
