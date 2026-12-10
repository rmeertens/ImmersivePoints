"""Generates the example point cloud sequences shown on the ImmersivePoints site.

Each sequence is written to its own folder next to this script:

    lidar_drive/    a simulated 32-beam lidar on a car driving down a city street, with boxes
                    around the other cars, cyclists and pedestrians in every frame, the path the
                    car has driven (its odometry) and the recent tracks of everything moving
    self_driving/   the same street in world coordinates, seen by a car with six calibrated
                    cameras, four fisheyes, five radars and a lidar, with boxes per class and
                    named groups
    galaxy_merger/  two disk galaxies flying past each other and pulling out tidal tails
    ocean_waves/    a patch of ocean whose waves loop seamlessly

A folder holds one point cloud per frame (frame_000.cldn, ...), one box file and one path file
per frame where there are boxes and paths, and scene.json, the scene config the viewer opens with
oculus.html?config=/examples/sequences/<name>/scene.json

Everything is synthetic and seeded, so running the script again gives the same files. Points use
X forward, Y left, Z up (ROS REP 103), like the viewer. Frames are written as big-endian float32
XYZRGB rows, then compressed to Cloudini (.cldn) with compress_frames.mjs, which needs Node.js 18+.
Pass --raw to keep the uncompressed .xyzrgb files instead.

    python3 examples/sequences/generate_sequences.py [--raw] [names ...]
"""

import argparse
import json
import os
import shutil
import subprocess
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
SITE_PATH = '/examples/sequences'  # where the folders are served on the site


def write_floats(path, rows):
    np.asarray(rows, dtype=np.float32).astype('>f4').tofile(path)


def write_scene(name, frames, fps, title, point_size, extra=None):
    """Writes scene.json: an explicit "frames" list, so every frame can carry a time label."""
    config = {
        'title': title,
        'version': 1,
        'pointSize': point_size,
        'fps': fps,
        'loop': True,
        'autoplay': True,
        'frames': frames,
    }
    config.update(extra or {})
    with open(os.path.join(HERE, name, 'scene.json'), 'w') as f:
        json.dump(config, f, indent=1)
        f.write('\n')


RAW = False  # set by --raw: frames stay .xyzrgb instead of being compressed to .cldn


def frame_entry(name, index, label, has_boxes=False, paths=None, group=None):
    ext, kind = ('xyzrgb', 'XYZRGB') if RAW else ('cldn', 'CLOUDINI')
    url = '%s/%s/frame_%03d.%s' % (SITE_PATH, name, index, ext)
    frame = {'label': label, 'points': [{'source': 'url', 'url': url, 'type': kind}]}
    if group:
        frame['points'][0]['group'] = group
    if has_boxes:
        frame['bboxes'] = [{'source': 'url', 'url': '%s/%s/boxes_%03d.bbox' % (SITE_PATH, name, index)}]
    if paths:
        frame['paths'] = [dict(entry, source='url', url='%s/%s/%s_%03d.path' % (SITE_PATH, name, entry.pop('file'), index))
                          for entry in paths]
    return frame


def fresh_dir(name):
    path = os.path.join(HERE, name)
    shutil.rmtree(path, ignore_errors=True)
    os.makedirs(path)
    return path


# ---------------------------------------------------------------------------------------------
# Lidar drive: ray casting a simple street made of boxes, cylinders and spheres
# ---------------------------------------------------------------------------------------------

SENSOR_HEIGHT = 1.9
CLASS_COLORS = {
    'car': (0.15, 0.75, 1.0, 0.25),
    'cyclist': (1.0, 0.8, 0.1, 0.3),
    'pedestrian': (1.0, 0.3, 0.6, 0.3),
}


def ray_boxes(origin, dirs, boxes):
    """Distance along each ray to the nearest of the yawed boxes, and which box (or -1).

    boxes: array of rows (cx, cy, cz, length, width, height, yaw) in world coordinates.
    """
    n = dirs.shape[0]
    best_t = np.full(n, np.inf)
    best_i = np.full(n, -1)
    for start in range(0, len(boxes), 16):
        chunk = boxes[start:start + 16]
        c, s = np.cos(chunk[:, 6]), np.sin(chunk[:, 6])
        # Rotate the ray into each box frame (inverse yaw).
        ox = origin[0] - chunk[:, 0]
        oy = origin[1] - chunk[:, 1]
        oz = origin[2] - chunk[:, 2]
        lox = (c * ox + s * oy)[:, None]
        loy = (-s * ox + c * oy)[:, None]
        loz = oz[:, None]
        ldx = c[:, None] * dirs[None, :, 0] + s[:, None] * dirs[None, :, 1]
        ldy = -s[:, None] * dirs[None, :, 0] + c[:, None] * dirs[None, :, 1]
        ldz = np.broadcast_to(dirs[None, :, 2], ldx.shape)
        half = chunk[:, 3:6] / 2
        with np.errstate(divide='ignore', invalid='ignore'):
            tmin = np.full(ldx.shape, -np.inf)
            tmax = np.full(ldx.shape, np.inf)
            for o, d, h in ((lox, ldx, half[:, 0:1]), (loy, ldy, half[:, 1:2]), (loz, ldz, half[:, 2:3])):
                t1 = (-h - o) / d
                t2 = (h - o) / d
                tmin = np.maximum(tmin, np.minimum(t1, t2))
                tmax = np.minimum(tmax, np.maximum(t1, t2))
        hit = (tmax >= tmin) & (tmin > 0.05)
        t = np.where(hit, tmin, np.inf)
        idx = np.argmin(t, axis=0)
        tt = t[idx, np.arange(n)]
        better = tt < best_t
        best_t[better] = tt[better]
        best_i[better] = idx[better] + start
    return best_t, best_i


def ray_cylinders(origin, dirs, cyls):
    """Vertical cylinders: rows (cx, cy, radius, z_bottom, z_top)."""
    n = dirs.shape[0]
    best_t = np.full(n, np.inf)
    best_i = np.full(n, -1)
    if len(cyls) == 0:
        return best_t, best_i
    ox = (origin[0] - cyls[:, 0])[:, None]
    oy = (origin[1] - cyls[:, 1])[:, None]
    dx, dy, dz = dirs[None, :, 0], dirs[None, :, 1], dirs[None, :, 2]
    a = dx * dx + dy * dy
    b = 2 * (ox * dx + oy * dy)
    cc = ox * ox + oy * oy - (cyls[:, 2] ** 2)[:, None]
    disc = b * b - 4 * a * cc
    with np.errstate(invalid='ignore', divide='ignore'):
        t = np.where(disc > 0, (-b - np.sqrt(disc)) / (2 * a), np.inf)
    z = origin[2] + np.where(np.isfinite(t), t, 0) * dz
    ok = (disc > 0) & (t > 0.05) & (z >= cyls[:, 3:4]) & (z <= cyls[:, 4:5])
    t = np.where(ok, t, np.inf)
    idx = np.argmin(t, axis=0)
    best_t = t[idx, np.arange(n)]
    best_i = np.where(np.isfinite(best_t), idx, -1)
    return best_t, best_i


def ray_spheres(origin, dirs, spheres):
    """Spheres (or, with a z scale, ellipsoids): rows (cx, cy, cz, radius, z_scale)."""
    n = dirs.shape[0]
    if len(spheres) == 0:
        return np.full(n, np.inf), np.full(n, -1)
    zs = spheres[:, 4:5]
    o = (origin[None, :] - spheres[:, :3])
    ox, oy, oz = o[:, 0:1], o[:, 1:2], o[:, 2:3] / zs
    dx, dy, dz = dirs[None, :, 0], dirs[None, :, 1], dirs[None, :, 2] / zs
    a = dx * dx + dy * dy + dz * dz
    b = 2 * (ox * dx + oy * dy + oz * dz)
    cc = ox * ox + oy * oy + oz * oz - spheres[:, 3:4] ** 2
    disc = b * b - 4 * a * cc
    with np.errstate(invalid='ignore'):
        t = np.where(disc > 0, (-b - np.sqrt(disc)) / (2 * a), np.inf)
    t = np.where(t > 0.05, t, np.inf)
    idx = np.argmin(t, axis=0)
    best_t = t[idx, np.arange(n)]
    return best_t, np.where(np.isfinite(best_t), idx, -1)


def build_street(rng):
    """The static world: buildings, parked cars, trees and street lights. Ego lane at y = -1.75."""
    boxes, colors, cyls, cyl_colors, spheres, sphere_colors = [], [], [], [], [], []
    labeled = []  # static boxes that get a bounding box (parked cars)
    for side in (-1, 1):
        x = -40.0
        while x < 170:
            length = rng.uniform(8, 22)
            depth = rng.uniform(8, 14)
            height = rng.uniform(6, 22)
            setback = 10.0 + rng.uniform(0, 1.5)
            boxes.append((x + length / 2, side * (setback + depth / 2), height / 2, length, depth, height, 0.0))
            base = rng.choice([(0.85, 0.75, 0.6), (0.75, 0.7, 0.7), (0.9, 0.85, 0.8), (0.65, 0.55, 0.5)])
            colors.append(np.array(base) * rng.uniform(0.85, 1.05))
            x += length + rng.uniform(1.5, 7)
        # Parked cars along the curb, with gaps.
        x = -35.0
        while x < 160:
            if rng.random() < 0.6:
                length = rng.uniform(4.0, 4.8)
                boxes.append((x, side * 4.6, 0.75, length, 1.85, 1.5, rng.normal(0, 0.03)))
                colors.append(rng.choice([(0.8, 0.1, 0.1), (0.9, 0.9, 0.92), (0.15, 0.15, 0.2),
                                          (0.2, 0.35, 0.7), (0.55, 0.55, 0.6), (0.1, 0.45, 0.25)]))
                labeled.append(('car', len(boxes) - 1))
            x += rng.uniform(5.5, 8.0)
        # Trees and street lights on the sidewalk.
        for x in np.arange(-36, 165, 11.0) + rng.uniform(-1, 1):
            if rng.random() < 0.8:
                cyls.append((x, side * 7.2, 0.18, 0.0, 3.0))
                cyl_colors.append((0.45, 0.3, 0.18))
                r = rng.uniform(1.4, 2.2)
                spheres.append((x, side * 7.2, 3.0 + r * 0.8, r, 0.85))
                sphere_colors.append(np.array((0.2, 0.6, 0.2)) * rng.uniform(0.8, 1.2))
        for x in np.arange(-30, 165, 25.0):
            cyls.append((x + 5.5, side * 6.3, 0.09, 0.0, 6.5))
            cyl_colors.append((0.8, 0.8, 0.85))
    return {
        'boxes': np.array(boxes), 'box_colors': np.array(colors), 'labeled': labeled,
        'cyls': np.array(cyls), 'cyl_colors': np.array(cyl_colors),
        'spheres': np.array(spheres), 'sphere_colors': np.array(sphere_colors),
    }


def moving_agents(t):
    """Cars, a cyclist and pedestrians at time t: (class, box row, color)."""
    agents = []
    # Lead car in the ego lane, slowly pulling away; oncoming traffic in the other lane.
    agents.append(('car', (14.0 + 0.6 * t + 9.0 * t, -1.75, 0.78, 4.6, 1.9, 1.55, 0.0), (0.95, 0.95, 0.95)))
    for i, x0 in enumerate((60.0, 95.0, 130.0, 170.0)):
        agents.append(('car', (x0 - 11.0 * t, 1.75, 0.8, 4.5, 1.85, 1.6, np.pi), [(0.7, 0.1, 0.1), (0.1, 0.2, 0.5), (0.9, 0.6, 0.1), (0.3, 0.3, 0.3)][i]))
    agents.append(('car', (77.5 - 11.0 * t, 1.75, 1.5, 9.5, 2.5, 3.0, np.pi), (0.95, 0.85, 0.2)))  # a van, between two cars
    agents.append(('cyclist', (30.0 + 5.0 * t, -3.6, 0.85, 1.8, 0.6, 1.7, 0.0), (0.2, 0.2, 0.2)))
    for i, (x0, y0, vx, vy) in enumerate(((20, -7.8, 1.3, 0), (45, 7.6, -1.2, 0), (60, -7.4, -1.4, 0),
                                          (78, -6.5, 0.1, 1.4), (79, -6.2, 0.0, 1.3), (110, 7.8, 1.1, 0))):
        x, y = x0 + vx * t, y0 + vy * t
        agents.append(('pedestrian', (x, y, 0.88, 0.6, 0.6, 1.76, np.arctan2(vy, vx)), (0.9, 0.35, 0.5)))
    return agents


def scene_geometry(street, agents):
    """The street with the agents of one moment in it, as boxes, cylinders and spheres to ray cast."""
    ped_rows = [a for a in agents if a[0] == 'pedestrian']
    box_agents = [a for a in agents if a[0] != 'pedestrian']
    boxes = np.vstack([street['boxes'], np.array([a[1] for a in box_agents])])
    box_colors = np.vstack([street['box_colors'], np.array([a[2] for a in box_agents])])
    # Pedestrians are a body cylinder and a head sphere.
    cyls = np.vstack([street['cyls'], np.array([(p[1][0], p[1][1], 0.22, 0.0, 1.5) for p in ped_rows])])
    cyl_colors = np.vstack([street['cyl_colors'], np.array([p[2] for p in ped_rows])])
    spheres = np.vstack([street['spheres'], np.array([(p[1][0], p[1][1], 1.62, 0.13, 1.0) for p in ped_rows])])
    sphere_colors = np.vstack([street['sphere_colors'], np.array([(0.95, 0.75, 0.6)] * len(ped_rows))])
    return {'boxes': boxes, 'box_colors': box_colors, 'cyls': cyls, 'cyl_colors': cyl_colors,
            'spheres': spheres, 'sphere_colors': sphere_colors}


def scan_lidar(geometry, ego, dirs, rng):
    """One lidar sweep from `ego` along `dirs`: points relative to the sensor, in the world, and colors."""
    boxes, box_colors = geometry['boxes'], geometry['box_colors']
    cyls, cyl_colors = geometry['cyls'], geometry['cyl_colors']
    spheres, sphere_colors = geometry['spheres'], geometry['sphere_colors']
    # Only test what is in range.
    near = np.abs(boxes[:, 0] - ego[0]) < 90
    t_box, i_box = ray_boxes(ego, dirs, boxes[near])
    box_colors_near = box_colors[near]
    t_cyl, i_cyl = ray_cylinders(ego, dirs, cyls)
    t_sph, i_sph = ray_spheres(ego, dirs, spheres)
    with np.errstate(divide='ignore'):
        t_ground = np.where(dirs[:, 2] < 0, -ego[2] / dirs[:, 2], np.inf)

    candidates = np.stack([t_ground, t_box, t_cyl, t_sph])
    kind = np.argmin(candidates, axis=0)
    dist = candidates[kind, np.arange(len(dirs))]
    keep = dist < 70.0
    kind, dist, d = kind[keep], dist[keep], dirs[keep]
    dist = dist + rng.normal(0, 0.015, dist.shape)
    local = d * dist[:, None]
    world = local + ego

    color = np.zeros((len(dist), 3))
    g = kind == 0
    wy = world[g, 1]
    wx = world[g, 0]
    road = np.full((g.sum(), 3), 0.33)
    road[np.abs(wy) > 6.0] = 0.62  # sidewalk
    marking = ((np.abs(wy) < 0.08) & ((wx % 6.0) < 3.0)) | (np.abs(np.abs(wy) - 5.9) < 0.08)
    crossing = (np.abs(wx - 78.5) < 2.0) & (np.abs(wy) < 6.0) & ((wy % 1.0) < 0.5)
    road[marking | crossing] = 0.95
    color[g] = road
    color[kind == 1] = box_colors_near[i_box[keep][kind == 1]]
    color[kind == 2] = cyl_colors[i_cyl[keep][kind == 2]]
    color[kind == 3] = sphere_colors[i_sph[keep][kind == 3]]
    # Darken with distance, like lidar intensity falling off with range.
    color *= (1.0 - 0.45 * np.clip(dist / 70.0, 0, 1))[:, None]
    color = np.clip(color * rng.uniform(0.92, 1.05, (len(dist), 1)), 0, 1)
    return local, world, color


def lidar_drive(frames=80, rate=10.0):
    name = 'lidar_drive'
    out = fresh_dir(name)
    rng = np.random.default_rng(7)
    street = build_street(rng)

    elevations = np.radians(np.concatenate([np.linspace(-24.0, -8.0, 14), np.linspace(-7.0, 10.0, 18)]))
    azimuths = np.radians(np.arange(0.0, 360.0, 0.35))
    el, az = np.meshgrid(elevations, azimuths, indexing='ij')
    dirs = np.stack([np.cos(el) * np.cos(az), np.cos(el) * np.sin(az), np.sin(el)], axis=-1).reshape(-1, 3)

    ego_speed = 8.0
    scene_frames = []
    for f in range(frames):
        t = f / rate
        ego = np.array([ego_speed * t, -1.75, SENSOR_HEIGHT])
        agents = moving_agents(t)
        local, world, color = scan_lidar(scene_geometry(street, agents), ego, dirs, rng)

        local[:, 2] = world[:, 2]  # height above the road, so the road is the floor in VR
        write_floats(os.path.join(out, 'frame_%03d.xyzrgb' % f), np.hstack([local, color]))

        # Boxes, in the same frame as the points, for everything labeled within 60 m.
        rows = []
        labeled = [(cls, street['boxes'][i]) for cls, i in street['labeled']] + [(a[0], np.array(a[1])) for a in agents]
        for cls, b in labeled:
            dx, dy = b[0] - ego[0], b[1] - ego[1]
            if dx * dx + dy * dy > 60 ** 2:
                continue
            r, gg, bb, a = CLASS_COLORS[cls]
            rows.append((dx, dy, b[2], b[3], b[4], b[5], 0.0, 0.0, b[6], r, gg, bb, a))
        write_floats(os.path.join(out, 'boxes_%03d.bbox' % f), rows)

        # Paths, also relative to the car now: where the car has driven (its odometry, track 0,
        # on the road surface) and the last 2.5 s of every moving agent within 60 m (tracks 1+).
        past = np.arange(f + 1) / rate
        odometry = [(0, ego_speed * tp - ego[0], 0.0, 0.05) for tp in past]
        write_floats(os.path.join(out, 'odometry_%03d.path' % f), odometry)
        track_rows = []
        recent = past[past > t - 2.5]
        for k, agent in enumerate(agents):
            history = [moving_agents(tp)[k][1] for tp in recent]
            if (history[-1][0] - ego[0]) ** 2 + (history[-1][1] - ego[1]) ** 2 > 60 ** 2:
                continue
            track_rows += [(k + 1, b[0] - ego[0], b[1] - ego[1], 0.1) for b in history]
        write_floats(os.path.join(out, 'tracks_%03d.path' % f), track_rows)
        paths = [{'file': 'odometry', 'type': 'IXYZ', 'color': '#ff9f1a', 'width': 0.15, 'markers': False, 'group': 'Odometry'},
                 {'file': 'tracks', 'type': 'IXYZ', 'width': 0.08, 'markerSize': 0.2, 'group': 'Tracks'}]
        scene_frames.append(frame_entry(name, f, 't = %.1f s' % t, has_boxes=True, paths=paths, group='Lidar'))
        print('\r%s: frame %d/%d, %d points' % (name, f + 1, frames, len(local)), end='', flush=True)
    print()
    legend = {'title': 'Lidar drive', 'items': [
        {'label': cls.capitalize(), 'color': list(CLASS_COLORS[cls][:3])} for cls in ('car', 'cyclist', 'pedestrian')
    ] + [{'label': 'Odometry', 'color': '#ff9f1a', 'shape': 'line'},
         {'label': 'Tracks, last 2.5 s (a color each)', 'color': '#bbbbbb', 'shape': 'line'}]}
    # Distance rings around the car, on the road: the frames move with the car, so they do too.
    rings = [{'type': 'circle', 'center': [0, 0, 0.02], 'radius': [10, 20, 30, 40, 50], 'label': True,
              'color': '#d0d0d0', 'width': 0.06, 'group': 'Distance rings'}]
    # A camera on the car's roof, looking ahead: its outline shows what it can see, and the
    # viewer's panel can show the drive through it.
    cameras = [{'name': 'Front camera', 'position': [0.5, 0, 1.7], 'lookAt': [20, 0, 0.6], 'fov': 90,
                'aspect': 16 / 9, 'range': 18, 'label': True}]
    write_scene(name, scene_frames, rate, 'Simulated lidar drive', 0.05,
                extra={'legend': legend, 'shapes': rings, 'cameras': cameras})


# ---------------------------------------------------------------------------------------------
# Self-driving: the same street, seen by a car with a full sensor rig, in world coordinates
# ---------------------------------------------------------------------------------------------

# The rig, like those of public driving datasets: six cameras around the roof, five radars in the
# bumpers and a lidar on top. Positions are on the car, from the middle of the rear axle on the
# road: x forward, y left, z up. Yaws are in degrees, counterclockwise from straight ahead.
RIG_RESOLUTION = (1600, 900)
RIG_CAMERAS = [  # name, position, yaw, intrinsics (fx, fy, cx, cy)
    ('Front', (1.7, 0.0, 1.55), 0, (1266.0, 1266.0, 816.0, 491.0)),
    ('Front left', (1.5, 0.5, 1.55), 55, (1260.0, 1260.0, 808.0, 495.0)),
    ('Front right', (1.5, -0.5, 1.55), -55, (1260.0, 1260.0, 822.0, 488.0)),
    ('Back left', (1.0, 0.5, 1.55), 110, (1258.0, 1258.0, 813.0, 497.0)),
    ('Back right', (1.0, -0.5, 1.55), -110, (1262.0, 1262.0, 820.0, 490.0)),
    ('Back', (0.0, 0.0, 1.55), 180, (800.0, 800.0, 800.0, 450.0)),  # a wider lens
]
# Four fisheye cameras low around the car, for parking and surround view, with the Kannala-Brandt
# model (OpenCV's fisheye) and an image circle of 195 degrees. Their group starts hidden.
FISHEYE_RESOLUTION = (1280, 966)
FISHEYE_INTRINSICS = (330.0, 330.0, 640.0, 483.0)
FISHEYE_DISTORTION = (0.05, -0.012, 0.002, 0.0)
RIG_FISHEYES = [  # name, position, yaw, pitch down, in degrees
    ('Fisheye front', (3.75, 0.0, 0.65), 0, 20),
    ('Fisheye left', (2.0, 1.0, 1.05), 90, 45),
    ('Fisheye right', (2.0, -1.0, 1.05), -90, 45),
    ('Fisheye rear', (-0.95, 0.0, 0.9), 180, 25),
]
RIG_RADARS = [  # position, yaw, half the field of view, in degrees
    ((3.6, 0.0, 0.5), 0, 45), ((3.4, 0.8, 0.5), 60, 60), ((3.4, -0.8, 0.5), -60, 60),
    ((-0.9, 0.8, 0.5), 150, 60), ((-0.9, -0.8, 0.5), -150, 60),
]
RIG_LIDAR = (1.0, 0.0, SENSOR_HEIGHT)
# From a camera's optical frame (x right, y down, z ahead) to the car's frame.
OPTICAL_TO_BODY = np.array([[0.0, 0.0, 1.0], [-1.0, 0.0, 0.0], [0.0, -1.0, 0.0]])
RADAR_COLORS = {'approaching': (1.0, 0.25, 0.2), 'away': (0.3, 1.0, 0.45), 'static': (0.92, 0.92, 0.92)}


def yaw_matrix(degrees):
    c, s = np.cos(np.radians(degrees)), np.sin(np.radians(degrees))
    return np.array([[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]])


def pitch_matrix(degrees):
    """Tilts the forward axis (x) down by this many degrees."""
    c, s = np.cos(np.radians(degrees)), np.sin(np.radians(degrees))
    return np.array([[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]])


def rounded(values, digits=4):
    return [round(float(v), digits) + 0.0 for v in values]  # + 0.0 turns -0.0 into 0.0


def agent_velocities(t, dt=0.05):
    """The velocity of every agent of moving_agents(t), in the same order."""
    now, later = moving_agents(t), moving_agents(t + dt)
    return [(np.array(b[1][:3]) - np.array(a[1][:3])) / dt for a, b in zip(now, later)]


def scan_radar(geometry, velocities, origin, yaw, half_fov, rng):
    """Sparse radar returns from cars, cyclists, pedestrians, poles and walls, colored by the
    radial velocity of what they hit (compensated for the car's own motion, as radars report it)."""
    az = np.radians(yaw + np.arange(-half_fov, half_fov + 1e-9, 0.75))
    el = np.radians([-1.5, 0.0, 1.5])
    a, e = np.meshgrid(az, el, indexing='ij')
    dirs = np.stack([np.cos(e) * np.cos(a), np.cos(e) * np.sin(a), np.sin(e)], axis=-1).reshape(-1, 3)
    t_box, i_box = ray_boxes(origin, dirs, geometry['boxes'])
    t_cyl, i_cyl = ray_cylinders(origin, dirs, geometry['cyls'])
    hit_box = t_box <= t_cyl
    dist = np.where(hit_box, t_box, t_cyl)
    keep = (dist < 80.0) & (rng.random(len(dist)) < 0.15)
    rows = []
    for k in np.flatnonzero(keep):
        v = velocities['boxes'][i_box[k]] if hit_box[k] else velocities['cyls'][i_cyl[k]]
        radial = float(np.dot(v, dirs[k]))
        kind = 'approaching' if radial < -0.5 else 'away' if radial > 0.5 else 'static'
        p = origin + dirs[k] * dist[k] + rng.normal(0, 0.12, 3)
        rows.append(tuple(p) + RADAR_COLORS[kind])
    return rows


def self_driving(frames=60, rate=10.0):
    name = 'self_driving'
    out = fresh_dir(name)
    rng = np.random.default_rng(11)
    street = build_street(rng)
    n_static_boxes, n_static_cyls = len(street['boxes']), len(street['cyls'])

    elevations = np.radians(np.concatenate([np.linspace(-24.0, -8.0, 14), np.linspace(-7.0, 10.0, 18)]))
    azimuths = np.radians(np.arange(0.0, 360.0, 0.35))
    el, az = np.meshgrid(elevations, azimuths, indexing='ij')
    dirs = np.stack([np.cos(el) * np.cos(az), np.cos(el) * np.sin(az), np.sin(el)], axis=-1).reshape(-1, 3)

    ego_speed = 8.0
    ext, kind = ('xyzrgb', 'XYZRGB') if RAW else ('cldn', 'CLOUDINI')
    url = lambda file: '%s/%s/%s' % (SITE_PATH, name, file)
    scene_frames = []
    odometry = []
    for f in range(frames):
        t = f / rate
        car = np.array([ego_speed * t, -1.75, 0.0])  # the rear axle, on the road; the car drives along +x
        agents = moving_agents(t)
        geometry = scene_geometry(street, agents)
        speeds = agent_velocities(t)
        velocities = {
            'boxes': [np.zeros(3)] * n_static_boxes + [v for a, v in zip(agents, speeds) if a[0] != 'pedestrian'],
            'cyls': [np.zeros(3)] * n_static_cyls + [v for a, v in zip(agents, speeds) if a[0] == 'pedestrian'],
        }

        _, lidar_points, lidar_colors = scan_lidar(geometry, car + RIG_LIDAR, dirs, rng)
        write_floats(os.path.join(out, 'lidar_%03d.xyzrgb' % f), np.hstack([lidar_points, lidar_colors]))
        radar = []
        for position, yaw, half_fov in RIG_RADARS:
            radar += scan_radar(geometry, velocities, car + position, yaw, half_fov, rng)
        write_floats(os.path.join(out, 'radar_%03d.xyzrgb' % f), radar)

        # Boxes in world coordinates, one file per class, for everything labeled within 60 m.
        labeled = [(cls, street['boxes'][i]) for cls, i in street['labeled']] + [(a[0], np.array(a[1])) for a in agents]
        by_class = {'car': [], 'cyclist': [], 'pedestrian': []}
        for cls, b in labeled:
            if (b[0] - car[0]) ** 2 + (b[1] - car[1]) ** 2 <= 60 ** 2:
                r, g, bb, alpha = CLASS_COLORS[cls]
                by_class[cls].append((b[0], b[1], b[2], b[3], b[4], b[5], 0.0, 0.0, b[6], r, g, bb, alpha))
        by_class['ego'] = [(car[0] + 1.4, car[1], 0.8, 4.6, 1.9, 1.6, 0.0, 0.0, 0.0, 1.0, 0.62, 0.1, 0.35)]
        bboxes = []
        for cls, group in (('ego', 'Ego vehicle'), ('car', 'Cars'), ('cyclist', 'Cyclists'), ('pedestrian', 'Pedestrians')):
            if by_class[cls]:  # a class with nothing in range has no file in this frame
                file = '%s_%03d.bbox' % (cls, f)
                write_floats(os.path.join(out, file), by_class[cls])
                bboxes.append({'source': 'url', 'url': url(file), 'group': group})

        # The cameras, posed in the world as a calibration gives them: camera-to-world matrices
        # in the OpenCV convention, with the intrinsics of each lens.
        cameras = []
        for cam_name, position, yaw, (fx, fy, cx, cy) in RIG_CAMERAS:
            pose = np.eye(4)
            pose[:3, :3] = yaw_matrix(yaw) @ OPTICAL_TO_BODY
            pose[:3, 3] = car + position
            cameras.append({'name': cam_name, 'group': 'Cameras', 'convention': 'opencv',
                            'pose': [rounded(row) for row in pose], 'intrinsics': [fx, fy, cx, cy],
                            'resolution': list(RIG_RESOLUTION), 'range': 7})
        for cam_name, position, yaw, pitch in RIG_FISHEYES:
            pose = np.eye(4)
            pose[:3, :3] = yaw_matrix(yaw) @ pitch_matrix(pitch) @ OPTICAL_TO_BODY
            pose[:3, 3] = car + position
            cameras.append({'name': cam_name, 'group': 'Fisheye cameras', 'convention': 'opencv',
                            'pose': [rounded(row) for row in pose], 'model': 'fisheye',
                            'intrinsics': list(FISHEYE_INTRINSICS), 'distortion': list(FISHEYE_DISTORTION),
                            'resolution': list(FISHEYE_RESOLUTION), 'circle': 195, 'range': 2.5, 'color': '#ff8a65'})
        # Two viewpoints that follow the car, to watch the drive from. Their group starts hidden
        # (see "groups" below), so they are not drawn, but the panel can still look through them.
        cameras.append({'name': 'Chase', 'group': 'Viewpoints', 'position': rounded(car + (-11.0, 9.0, 8.0)),
                        'lookAt': rounded(car + (12.0, -2.0, 0.0)), 'fov': 75, 'aspect': 16 / 9, 'range': 3, 'fill': 0})
        cameras.append({'name': "Bird's eye", 'group': 'Viewpoints', 'position': rounded(car + (8.0, 0.0, 45.0)),
                        'lookAt': rounded(car + (12.0, 0.0, 0.0)), 'fov': 70, 'aspect': 16 / 9, 'range': 3, 'fill': 0})

        odometry.append(rounded(car + (0.0, 0.0, 0.05)) + [round(t, 2)])
        scene_frames.append({
            'label': 't = %.1f s' % t, 'time': round(t, 2),
            'points': [{'source': 'url', 'url': url('lidar_%03d.%s' % (f, ext)), 'type': kind, 'group': 'Lidar'},
                       {'source': 'url', 'url': url('radar_%03d.%s' % (f, ext)), 'type': kind, 'group': 'Radar', 'pointSize': 0.2}],
            'bboxes': bboxes,
            'cameras': cameras,
            'shapes': [{'type': 'circle', 'center': rounded(car + (RIG_LIDAR[0], 0.0, 0.02)), 'radius': [10, 20, 30, 40, 50],
                        'color': '#d0d0d0', 'width': 0.06, 'group': 'Distance rings'}],
        })
        print('\r%s: frame %d/%d, %d lidar points, %d radar points' % (name, f + 1, frames, len(lidar_points), len(radar)), end='', flush=True)
    print()

    # Tracks of everything that moves, with times: the viewer shows the last 2.5 s of each.
    tracks = []
    for f in range(frames):
        t = f / rate
        for k, agent in enumerate(moving_agents(t)):
            tracks.append((k + 1, agent[1][0], agent[1][1], 0.1, t))
    write_floats(os.path.join(out, 'tracks.path'), tracks)

    legend = {'title': 'Self-driving car', 'items': [
        {'label': 'Ego vehicle', 'color': [1.0, 0.62, 0.1]},
    ] + [{'label': cls.capitalize(), 'color': list(CLASS_COLORS[cls][:3])} for cls in ('car', 'cyclist', 'pedestrian')] + [
        {'label': 'Radar: approaching', 'color': list(RADAR_COLORS['approaching']), 'shape': 'circle'},
        {'label': 'Radar: moving away', 'color': list(RADAR_COLORS['away']), 'shape': 'circle'},
        {'label': 'Radar: static', 'color': list(RADAR_COLORS['static']), 'shape': 'circle'},
        {'label': 'Cameras (what they see)', 'color': '#ffd23f', 'shape': 'line'},
        {'label': 'Fisheye cameras', 'color': '#ff8a65', 'shape': 'line'},
        {'label': 'Odometry', 'color': '#ff9f1a', 'shape': 'line'},
        {'label': 'Tracks, last 2.5 s', 'color': '#bbbbbb', 'shape': 'line'},
    ]}
    paths = [
        {'points': odometry, 'color': '#ff9f1a', 'width': 0.15, 'markers': False, 'group': 'Odometry'},
        {'source': 'url', 'url': url('tracks.path'), 'type': 'IXYZT', 'trail': 2.5, 'width': 0.08,
         'markerSize': 0.2, 'group': 'Tracks'},
    ]
    # The order of the groups in the viewer's panel; the fisheyes, viewpoints and rings start hidden.
    groups = ['Lidar', 'Radar', 'Cameras', {'name': 'Fisheye cameras', 'visible': False}, 'Ego vehicle', 'Cars',
              'Cyclists', 'Pedestrians', 'Odometry', 'Tracks',
              {'name': 'Distance rings', 'visible': False}, {'name': 'Viewpoints', 'visible': False}]
    write_scene(name, scene_frames, rate, 'Self-driving car: cameras, radar and lidar', 0.05,
                extra={'groups': groups, 'legend': legend, 'paths': paths, 'view': 'Chase', 'pointShape': 'circle'})


# ---------------------------------------------------------------------------------------------
# Galaxy merger: stars as test particles around two softened point masses (Toomre & Toomre)
# ---------------------------------------------------------------------------------------------

def disk(rng, n, mass, radius, center, velocity, normal):
    """Stars on circular orbits in a disk around `center`, in the plane with the given normal."""
    r = radius * np.sqrt(rng.uniform(0.04, 1.0, n))
    phi = rng.uniform(0, 2 * np.pi, n)
    normal = np.asarray(normal, float) / np.linalg.norm(normal)
    a = np.cross(normal, [0.0, 0.0, 1.0] if abs(normal[2]) < 0.9 else [1.0, 0.0, 0.0])
    a /= np.linalg.norm(a)
    b = np.cross(normal, a)
    pos = r[:, None] * (np.cos(phi)[:, None] * a + np.sin(phi)[:, None] * b)
    pos += normal * rng.normal(0, 0.02 * radius, n)[:, None]
    speed = np.sqrt(mass * r ** 2 / (r ** 2 + SOFTENING ** 2) ** 1.5)
    vel = speed[:, None] * (-np.sin(phi)[:, None] * a + np.cos(phi)[:, None] * b)
    return pos + center, vel + velocity, r / radius


SOFTENING = 0.15


def galaxy_merger(frames=120, rate=15.0):
    name = 'galaxy_merger'
    out = fresh_dir(name)
    rng = np.random.default_rng(3)
    masses = np.array([1.0, 0.5])
    cores = np.array([[-3.0, -1.0, 0.0], [3.0, 1.0, 0.0]])
    # A close, slightly bound passage: the cores swing past each other and later fall back together.
    v = 0.36
    core_vel = np.array([[v * 0.33, v * 0.0, 0.0], [-v * 0.66, -v * 0.0, 0.0]]) + np.array([[0, 0.12, 0], [0, -0.24, 0]])
    core_vel[:, 0] *= 1.0
    pa, va, ra = disk(rng, 6500, masses[0], 1.6, cores[0], core_vel[0], (0.0, 0.25, 1.0))
    pb, vb, rb = disk(rng, 3500, masses[1], 1.1, cores[1], core_vel[1], (0.6, -0.3, 0.75))
    pos = np.vstack([pa, pb])
    vel = np.vstack([va, vb])

    # Colors: the big galaxy blue-white with a yellow core, the small one orange.
    col_a = np.where(ra[:, None] < 0.25, [1.0, 0.9, 0.6], [0.6, 0.75, 1.0]) * rng.uniform(0.7, 1.0, (len(ra), 1))
    col_b = np.where(rb[:, None] < 0.25, [1.0, 0.85, 0.5], [1.0, 0.55, 0.25]) * rng.uniform(0.7, 1.0, (len(rb), 1))
    colors = np.clip(np.vstack([col_a, col_b]), 0, 1)

    def accel(p, c):
        acc = np.zeros_like(p)
        for k in range(len(masses)):
            d = c[k] - p
            acc += masses[k] * d / ((d ** 2).sum(-1, keepdims=True) + SOFTENING ** 2) ** 1.5
        return acc

    def core_accel(c):
        acc = np.zeros_like(c)
        for i in range(len(masses)):
            for k in range(len(masses)):
                if i != k:
                    d = c[k] - c[i]
                    acc[i] += masses[k] * d / ((d ** 2).sum() + SOFTENING ** 2) ** 1.5
        return acc

    dt, substeps = 0.01, 15
    scale = 1.2  # simulation units to meters: the galaxies start about 10 m apart
    # The orbit is simulated in the x-y plane; turn it to stand up in front of the default
    # desktop camera (which looks along +X), tilted back a little, at eye height.
    tilt = np.radians(25)
    to_scene = np.array([[0, -np.sin(tilt), -np.cos(tilt)], [1, 0, 0], [0, np.cos(tilt), -np.sin(tilt)]])
    lift = np.array([0.0, 0.0, 1.5])
    scene_frames = []
    for f in range(frames):
        center = (masses[:, None] * cores).sum(0) / masses.sum()
        xyz = (pos - center) @ to_scene.T * scale + lift
        write_floats(os.path.join(out, 'frame_%03d.xyzrgb' % f), np.hstack([xyz, colors]))
        scene_frames.append(frame_entry(name, f, 'step %d' % (f * substeps)))
        for _ in range(substeps):  # leapfrog
            vel += 0.5 * dt * accel(pos, cores)
            core_vel += 0.5 * dt * core_accel(cores)
            pos += dt * vel
            cores += dt * core_vel
            vel += 0.5 * dt * accel(pos, cores)
            core_vel += 0.5 * dt * core_accel(cores)
        print('\r%s: frame %d/%d' % (name, f + 1, frames), end='', flush=True)
    print()
    write_scene(name, scene_frames, rate, 'Galaxy merger', 0.03)


# ---------------------------------------------------------------------------------------------
# Ocean waves: Gerstner waves whose periods divide the loop length, so the last frame meets the first
# ---------------------------------------------------------------------------------------------

def ocean_waves(frames=60, rate=15.0, size=40.0, grid=170):
    name = 'ocean_waves'
    out = fresh_dir(name)
    rng = np.random.default_rng(11)
    loop = frames / rate
    g = 9.81
    xs = np.linspace(-size / 2, size / 2, grid)
    gx, gy = np.meshgrid(xs, xs, indexing='ij')
    gx = gx + rng.uniform(-0.05, 0.05, gx.shape)
    gy = gy + rng.uniform(-0.05, 0.05, gy.shape)
    waves = []
    for harmonic, amplitude in ((1, 0.55), (1, 0.35), (2, 0.22), (2, 0.18), (3, 0.1), (4, 0.06), (5, 0.04), (6, 0.03)):
        omega = 2 * np.pi * harmonic / loop
        k = omega ** 2 / g  # deep water dispersion
        heading = rng.uniform(-0.7, 0.7) + (0.4 if harmonic > 2 else 0.0)
        steepness = min(0.8, 0.55 / (k * amplitude * 8))
        waves.append((k, omega, np.cos(heading), np.sin(heading), amplitude, steepness, rng.uniform(0, 2 * np.pi)))

    # Teal rather than blue, so the water stands out against the blue background.
    deep = np.array([0.04, 0.28, 0.30])
    shallow = np.array([0.15, 0.70, 0.65])
    foam = np.array([0.92, 0.97, 1.0])
    scene_frames = []
    for f in range(frames):
        t = f / rate
        x, y, z = gx.copy(), gy.copy(), np.zeros_like(gx)
        for k, omega, dx, dy, amp, q, phase in waves:
            theta = k * (dx * gx + dy * gy) - omega * t + phase
            x += q * amp * dx * np.cos(theta)
            y += q * amp * dy * np.cos(theta)
            z += amp * np.sin(theta)
        h = np.clip((z + 0.8) / 1.6, 0, 1)[..., None]
        color = deep + (shallow - deep) * h
        color = color + (foam - color) * np.clip((z - 0.55) / 0.35, 0, 1)[..., None]
        rows = np.stack([x.ravel(), y.ravel(), z.ravel() - 1.2], -1)  # the sea 1.2 m below the floor
        write_floats(os.path.join(out, 'frame_%03d.xyzrgb' % f), np.hstack([rows, color.reshape(-1, 3)]))
        scene_frames.append(frame_entry(name, f, 't = %.2f s' % t))
    print('%s: %d frames, %d points each' % (name, frames, grid * grid))
    write_scene(name, scene_frames, rate, 'Ocean waves', 0.05)


# Each sequence with the Cloudini resolution (largest rounding step of x, y and z, in meters).
SEQUENCES = {'lidar_drive': (lidar_drive, 0.01), 'self_driving': (self_driving, 0.01), 'galaxy_merger': (galaxy_merger, 0.005), 'ocean_waves': (ocean_waves, 0.01)}


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('names', nargs='*', help='sequences to generate: %s (default: all)' % ', '.join(SEQUENCES))
    parser.add_argument('--raw', action='store_true', help='keep uncompressed .xyzrgb frames instead of .cldn')
    args = parser.parse_args()
    unknown = sorted(set(args.names) - set(SEQUENCES))
    if unknown:
        parser.error('unknown sequence %s' % ', '.join(unknown))
    global RAW
    RAW = args.raw
    for name in args.names or SEQUENCES:
        generate, resolution = SEQUENCES[name]
        generate()
        sys.stdout.flush()
        if not args.raw:
            subprocess.run(['node', os.path.join(HERE, 'compress_frames.mjs'), os.path.join(HERE, name), str(resolution)], check=True)


if __name__ == '__main__':
    sys.exit(main())
