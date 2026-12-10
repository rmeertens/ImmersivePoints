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
//       { "pose": [[r, r, r, x], [r, r, r, y], [r, r, r, z], [0, 0, 0, 1]], "convention": "opengl" },
//       { "name": "Surround", "position": [3.7, 0, 0.6], "model": "fisheye", "fov": 190, "range": 3 }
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
//   model       the lens: "pinhole" (the default: straight lines stay straight, less than 180
//               degrees), "fisheye" (Kannala-Brandt, OpenCV's fisheye model; can see more than
//               180 degrees) or "panoramic" (equirectangular, up to 360 by 180). A fisheye given by
//               one fov and no aspect or resolution is circular: it sees that angle all around.
//   distortion  [k1, k2, p1, p2, k3, k4, k5, k6] (as OpenCV, any length) for a pinhole, or
//               [k1, k2, k3, k4] for a fisheye.
//   circle      the field of view of a fisheye's image circle, in degrees, when its corners are black.
//   range       how far the outline reaches (default 5): along the view direction for a pinhole
//               lens, whose outline is a flat rectangle, and from the lens for the others, whose
//               outline is traced point by point around the border of the image, so it curves.
//   near        draws a second outline at this distance (default: none).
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

const LENS_MODELS = {
    pinhole: 'pinhole', perspective: 'pinhole', rectilinear: 'pinhole', opencv: 'pinhole', brown: 'pinhole',
    fisheye: 'fisheye', equidistant: 'fisheye', kannala_brandt: 'fisheye', 'kannala-brandt': 'fisheye', kb: 'fisheye',
    opencv_fisheye: 'fisheye',
    panoramic: 'panoramic', equirectangular: 'panoramic', spherical: 'panoramic', '360': 'panoramic'
};
// The widest field of view each lens model can have, in degrees (horizontal, vertical).
const MAX_FOV = { pinhole: [180, 180], fisheye: [360, 360], panoramic: [360, 180] };
const DEFAULT_FOVS = { pinhole: [DEFAULT_FOV], fisheye: [180], panoramic: [360, 180] };
const DEFAULT_ASPECTS = { pinhole: DEFAULT_ASPECT, fisheye: DEFAULT_ASPECT, panoramic: 2 };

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
    return { fx: fx, fy: fy, cx: cx, cy: cy, width: resolution[0], height: resolution[1] };
}

// Intrinsics for a camera given by its field of view: an image of "resolution", or of "aspect"
// (default 4:3), with square pixels unless both angles are given.
function intrinsicsFromFov(entry, model) {
    const fov = entry.fov === undefined ? [].concat(DEFAULT_FOVS[model]) : [].concat(entry.fov).map(Number);
    // A fisheye given by one angle and no image shape is circular: it sees that angle in every
    // direction, in a round image.
    const circular = model === 'fisheye' && fov.length === 1 && entry.resolution === undefined && entry.aspect === undefined;
    const max = MAX_FOV[model];
    // A pinhole lens sees less than half of everything; a fisheye or panorama can see all around.
    const fits = (deg, most) => deg > 0 && (model === 'pinhole' ? deg < most : deg <= most);
    if (!fov.length || !fits(fov[0], max[0]) || (fov.length > 1 && !fits(fov[1], max[1]))) {
        throw new Error('A ' + model + ' camera\'s "fov" must be degrees above 0 and ' +
            (model === 'pinhole' ? 'below 180' : 'up to ' + max[0] + (max[1] !== max[0] ? ' (' + max[1] + ' vertically)' : '')) +
            ', or [horizontal, vertical]');
    }
    let width, height;
    if (entry.resolution !== undefined) {
        [width, height] = numbers(entry.resolution, 2, 'A camera\'s "resolution" must be [width, height] in pixels');
    } else {
        const aspect = entry.aspect !== undefined ? Number(entry.aspect)
            : circular ? 1
            : (fov.length > 1 && model !== 'pinhole' ? fov[0] / fov[1] : DEFAULT_ASPECTS[model]);
        width = 1000 * aspect;
        height = 1000;
    }
    if (!(width > 0 && height > 0 && isFinite(width / height))) throw new Error('A camera\'s "aspect" must be a positive number (width / height)');
    // How far from the center a ray at an angle lands, for a focal length of one.
    const reach = model === 'pinhole' ? (deg) => Math.tan(deg * DEG / 2) : (deg) => deg * DEG / 2;
    const fx = (width / 2) / reach(fov[0]);
    const fy = fov.length > 1 ? (height / 2) / reach(fov[1]) : fx;
    const lens = { fx: fx, fy: fy, cx: width / 2, cy: height / 2, width: width, height: height };
    if (circular) lens.circle = fov[0] * DEG / 2;
    return lens;
}

// The lens: its model, intrinsics and distortion. Everything below works from these.
export function cameraLens(entry) {
    const key = String(entry.model === undefined ? 'pinhole' : entry.model).toLowerCase();
    const model = LENS_MODELS[key];
    if (!model) throw new Error('Unknown camera "model" ' + JSON.stringify(entry.model) + ': use pinhole, fisheye or panoramic');
    const lens = entry.K !== undefined || entry.intrinsics !== undefined ? readIntrinsics(entry) : intrinsicsFromFov(entry, model);
    lens.model = model;
    const count = model === 'fisheye' ? 4 : 8;
    let d = [];
    if (entry.distortion !== undefined && entry.distortion !== null) {
        d = [].concat(entry.distortion).map(Number);
        if (!d.every(isFinite)) throw new Error('A camera\'s "distortion" must be a list of numbers');
        if (model === 'panoramic' && d.some((v) => v !== 0)) throw new Error('A panoramic camera has no "distortion"');
    }
    lens.distortion = d.slice(0, count).concat(new Array(Math.max(0, count - d.length)).fill(0));
    lens.distorted = lens.distortion.some((v) => v !== 0);
    if (entry.circle !== undefined) {
        // The image circle of a fisheye: what it sees reaches this angle (degrees, across) from
        // the center at most, and the rest of the image is black.
        const circle = Number(entry.circle);
        if (model !== 'fisheye' || !(circle > 0 && circle <= 360)) throw new Error('A camera\'s "circle" is the field of view of a fisheye\'s image circle, in degrees up to 360');
        lens.circle = circle * DEG / 2;
    }
    return lens;
}

// Turns a point of the image (in pixels) into the direction it was seen from, in the camera's
// own frame: x right, y down (in the image), z forward. Its length is not one.
function unproject(lens, u, v) {
    const xd = (u - lens.cx) / lens.fx, yd = (v - lens.cy) / lens.fy;
    if (lens.model === 'panoramic') {
        // x is the longitude and y the latitude, in radians.
        const lat = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, yd));
        return [Math.cos(lat) * Math.sin(xd), Math.sin(lat), Math.cos(lat) * Math.cos(xd)];
    }
    const k = lens.distortion;
    if (lens.model === 'fisheye') {
        // Kannala-Brandt, as OpenCV's fisheye model: the distance from the center is
        // theta (1 + k1 theta^2 + k2 theta^4 + k3 theta^6 + k4 theta^8), theta the angle to the axis.
        const rd = Math.hypot(xd, yd);
        if (rd < 1e-12) return [0, 0, 1];
        let theta = lens.distorted ? fisheyeAngle(k, rd) : rd;
        theta = Math.max(0, Math.min(Math.PI, theta));
        const s = Math.sin(theta) / rd;
        return [xd * s, yd * s, Math.cos(theta)];
    }
    if (!lens.distorted) return [xd, yd, 1];
    const [x, y] = undistortPinhole(k, xd, yd);
    return [x, y, 1];
}

// Brown-Conrady, as OpenCV: [k1, k2, p1, p2, k3, k4, k5, k6]. Where a point of the image goes:
function distortPinhole(k, x, y) {
    const [k1, k2, p1, p2, k3, k4, k5, k6] = k;
    const r2 = x * x + y * y;
    const radial = (1 + r2 * (k1 + r2 * (k2 + r2 * k3))) / (1 + r2 * (k4 + r2 * (k5 + r2 * k6)));
    return [
        x * radial + 2 * p1 * x * y + p2 * (r2 + 2 * x * x),
        y * radial + p1 * (r2 + 2 * y * y) + 2 * p2 * x * y
    ];
}

// And back, by Newton's method. Strong distortion can fold over toward the edge of the image,
// where no point maps to it: such a point is taken from where the lens reaches furthest in its
// direction, so the outline stays at the edge of what the lens sees.
function undistortPinhole(k, xd, yd) {
    let x = xd, y = yd;
    const h = 1e-7;
    for (let i = 0; i < 50; i++) {
        const [fx, fy] = distortPinhole(k, x, y);
        const ex = fx - xd, ey = fy - yd;
        if (Math.hypot(ex, ey) < 1e-10) return [x, y];
        const [ax, ay] = distortPinhole(k, x + h, y), [bx, by] = distortPinhole(k, x, y + h);
        const j11 = (ax - fx) / h, j21 = (ay - fy) / h, j12 = (bx - fx) / h, j22 = (by - fy) / h;
        const det = j11 * j22 - j12 * j21;
        if (!(Math.abs(det) > 1e-12)) break;
        let dx = (j22 * ex - j12 * ey) / det, dy = (j11 * ey - j21 * ex) / det;
        // Small steps: a step past the fold would jump to a far, wrong branch.
        const step = Math.hypot(dx, dy), most = 0.25 * (1 + Math.hypot(x, y));
        if (step > most) { dx *= most / step; dy *= most / step; }
        x -= dx;
        y -= dy;
        if (!isFinite(x) || !isFinite(y)) break;
    }
    const [fx, fy] = distortPinhole(k, x, y);
    if (isFinite(x) && isFinite(y) && Math.hypot(fx - xd, fy - yd) < 1e-6 * (1 + Math.hypot(xd, yd))) return [x, y];
    // No solution: walk out along the direction of the point while the lens still reaches further.
    const length = Math.hypot(xd, yd), ux = xd / length, uy = yd / length;
    let best = 0, bestReach = 0;
    for (let s = 0.01; s < 20; s *= 1.02) {
        const [px, py] = distortPinhole(k, ux * s, uy * s);
        const reach = px * ux + py * uy;
        if (!(reach > bestReach)) break;
        best = s;
        bestReach = reach;
    }
    return [ux * best, uy * best];
}

// The angle to the axis (theta) of a fisheye seen at distance rd from the center of the image.
function fisheyeAngle(k, rd) {
    let theta = rd;
    for (let i = 0; i < 30; i++) {
        const t2 = theta * theta;
        const f = theta * (1 + t2 * (k[0] + t2 * (k[1] + t2 * (k[2] + t2 * k[3])))) - rd;
        const df = 1 + t2 * (3 * k[0] + t2 * (5 * k[1] + t2 * (7 * k[2] + t2 * 9 * k[3])));
        if (!(Math.abs(df) > 1e-9)) break;
        const next = theta - f / df;
        if (!isFinite(next)) break;
        if (Math.abs(next - theta) < 1e-12) return next;
        theta = next;
    }
    return theta;
}

// And the other way: how far from the center (for a focal length of one) a fisheye sees theta.
function fisheyeRadius(k, theta) {
    const t2 = theta * theta;
    return theta * (1 + t2 * (k[0] + t2 * (k[1] + t2 * (k[2] + t2 * k[3]))));
}

// The image's border, clockwise from the top left corner, with `steps` points per side. The
// corners are at 0, steps, 2 steps and 3 steps.
function border(lens, steps) {
    const { width: w, height: h } = lens;
    const points = [];
    if (lens.circle) {
        // The image circle, cut off where it runs past the image's edges.
        const r = fisheyeRadius(lens.distortion, lens.circle);
        for (let i = 0; i < 4 * steps; i++) {
            const angle = -0.75 * Math.PI + 2 * Math.PI * i / (4 * steps);
            points.push([
                Math.max(0, Math.min(w, lens.cx + lens.fx * r * Math.cos(angle))),
                Math.max(0, Math.min(h, lens.cy + lens.fy * r * Math.sin(angle)))
            ]);
        }
        return points;
    }
    for (let i = 0; i < steps; i++) points.push([w * i / steps, 0]);
    for (let i = 0; i < steps; i++) points.push([w, h * i / steps]);
    for (let i = 0; i < steps; i++) points.push([w * (1 - i / steps), h]);
    for (let i = 0; i < steps; i++) points.push([0, h * (1 - i / steps)]);
    return points;
}

const MAX_TANGENT = Math.tan(85 * DEG);

// How far the view reaches to each side, as tangents of the angles from the view direction:
// { left, right, top, bottom }, at most tan(85 degrees). The viewer looks through a camera with these.
export function cameraTangents(entry) {
    return tangentsOf(cameraLens(entry));
}

function tangentsOf(lens) {
    const t = { left: -Infinity, right: -Infinity, top: -Infinity, bottom: -Infinity };
    for (const [u, v] of border(lens, 16)) {
        const [x, y, z] = unproject(lens, u, v);
        const reach = (a) => z > 1e-9 ? Math.min(MAX_TANGENT, a / z) : (a > 0 ? MAX_TANGENT : -MAX_TANGENT);
        t.left = Math.max(t.left, reach(-x));
        t.right = Math.max(t.right, reach(x));
        t.top = Math.max(t.top, reach(-y));
        t.bottom = Math.max(t.bottom, reach(y));
    }
    if (!(t.left + t.right > 0 && t.top + t.bottom > 0)) throw new Error('The camera\'s principal point lies outside its image');
    return t;
}

// The field of view, in degrees [horizontal, vertical], across the middle of the image. Can be
// more than 180 for a fisheye or panoramic lens.
function fovOf(lens) {
    const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(normalize(a), normalize(b))))) / DEG;
    const sweep = (from, count) => {
        let total = 0, prev = unproject(lens, ...from(0));
        for (let i = 1; i <= count; i++) {
            const next = unproject(lens, ...from(i / count));
            total += angle(prev, next);
            prev = next;
        }
        return total;
    };
    const most = lens.circle ? 2 * lens.circle / DEG : 360;
    return [
        Math.min(most, sweep((s) => [lens.width * s, lens.cy], 32)),
        Math.min(most, sweep((s) => [lens.cx, lens.height * s], 32))
    ];
}

// Builds one camera. options.forward and options.up are the data's forward and up axes, and
// options.name the name it gets without a "name". Returns
//   { name, position, forward, up, right, model, tangents, fov: [horizontal, vertical] in degrees,
//     range, outlines: [{ points, closed }] (the lines to draw), fill: [x, y, z, ...] triangles of
//     the sides, fillFade: a weight per fill vertex (1 at the lens, 0 at the range: the fill fades
//     out), fillOpacity, marker: [x, y, z, ...] triangle on the top edge, body: { size },
//     label: { text, position } }
// and throws an Error with a readable message for a camera it cannot draw.
export function buildCamera(entry, options) {
    if (!entry || typeof entry !== 'object') throw new Error('A camera must be an object, such as { "position": [0, 0, 1], "lookAt": [10, 0, 0] }');
    const opts = options || {};
    const frame = { forward: opts.forward || [1, 0, 0], up: opts.up || [0, 0, 1] };
    const pose = cameraPose(entry, frame);
    const lens = cameraLens(entry);
    const tangents = tangentsOf(lens);
    const range = entry.range === undefined ? DEFAULT_RANGE : Number(entry.range);
    if (!(range > 0 && isFinite(range))) throw new Error('A camera\'s "range" must be a positive number');
    const near = entry.near === undefined ? 0 : Number(entry.near);
    if (!(near >= 0 && near < range)) throw new Error('A camera\'s "near" must be between 0 and its range (' + range + ')');

    const { position, forward, up, right } = pose;
    const curved = lens.model !== 'pinhole' || lens.distorted;
    // A pinhole lens without distortion sees straight lines as straight: its outline is a flat
    // rectangle at the range, along the view direction. Any other lens bends them, so its border
    // is traced point by point, at the range from the lens (a sphere for a fisheye or panorama).
    const place = (dir, distance) => {
        const [x, y, z] = dir;
        const world = add(add(scale(forward, z), scale(right, x)), scale(up, -y));
        const s = lens.model === 'pinhole' ? distance / z : distance / Math.hypot(x, y, z);
        return add(position, scale(world, s));
    };
    const steps = curved ? 24 : 1;
    const rays = border(lens, steps).map(([u, v]) => unproject(lens, u, v));
    const far = rays.map((dir) => place(dir, range));
    const start = near > 0 ? rays.map((dir) => place(dir, near)) : null;
    const corners = [0, steps, 2 * steps, 3 * steps];

    const outlines = [{ points: far, closed: true }];
    for (const i of corners) outlines.push({ points: [start ? start[i] : position, far[i]], closed: false });
    if (start) outlines.push({ points: start, closed: true });

    // A small triangle on the top edge, pointing up (out of the image), shows which way up it is.
    const half = 0.06 * Math.min(lens.width, lens.height);
    const top = lens.circle ? Math.max(0, lens.cy - lens.fy * fisheyeRadius(lens.distortion, lens.circle)) : 0;
    const markerPixels = [[lens.cx - half, top], [lens.cx + half, top], [lens.cx, top - 1.4 * half]];
    const marker = markerPixels.map(([u, v]) => place(unproject(lens, u, v), range));
    outlines.push({ points: marker, closed: true });

    const fillOpacity = entry.fill === undefined ? DEFAULT_FILL : Math.min(1, Math.max(0, Number(entry.fill) || 0));
    // The sides only, fading from the lens (or the near outline) to nothing at the range, like
    // a beam of light: overlapping cameras stay readable, and nothing walls off the far end.
    const fill = [], fillFade = [];
    if (fillOpacity > 0) {
        for (let i = 0; i < far.length; i++) {
            const j = (i + 1) % far.length;
            fill.push(...(start ? start[i] : position), ...far[i], ...far[j]);
            fillFade.push(1, 0, 0);
            if (start) {
                fill.push(...start[i], ...far[j], ...start[j]);
                fillFade.push(1, 0, 1);
            }
        }
    }

    const size = Number(entry.size) > 0 ? Number(entry.size) : range * 0.03;
    const name = entry.name !== undefined && entry.name !== null && String(entry.name) !== '' ? String(entry.name) : (opts.name || 'Camera');
    let label = null;
    if (entry.label === true) label = name;
    else if (typeof entry.label === 'string' || typeof entry.label === 'number') label = String(entry.label);

    return {
        name: name, position: position, forward: forward, up: up, right: right, model: lens.model,
        tangents: tangents, fov: fovOf(lens), range: range,
        outlines: outlines, fill: fill, fillFade: fillFade, fillOpacity: fillOpacity,
        marker: [].concat(...marker), body: { size: size },
        label: label === null ? null : { text: label, position: add(position, scale(up, size * 0.6)) }
    };
}
