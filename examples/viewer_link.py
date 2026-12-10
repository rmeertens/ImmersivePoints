"""
Turn a numpy array into an ImmersivePoints viewer link.

Self-contained (needs only numpy), so an AI agent or a script can download
this one file and use it:

    curl -O https://immersivepoints.meertens.dev/examples/viewer_link.py

Usage:

    import numpy as np
    from viewer_link import fit_to_view, hue_from_values, viewer_link

    xyz = fit_to_view(my_xyz)                    # center + scale for a good first view (Z up)
    hue = hue_from_values(my_values)             # scalar value -> hue in [0, 0.55]
    print(viewer_link(np.column_stack([xyz, hue])))

Run it directly for a demo link:  python viewer_link.py
Full guide: https://immersivepoints.meertens.dev/for-ai-agents.html
"""

import base64
import json
import urllib.parse

import numpy as np

VIEWER = "https://immersivepoints.meertens.dev/oculus.html"

# Hues (0-1) that stay readable on the viewer's blue background (#2d4aa8).
# Pure blues and violets (about 0.58-0.78) blend into it, so they are skipped.
CATEGORY_HUES = [0.0, 0.33, 0.14, 0.5, 0.85, 0.08, 0.25, 0.42, 0.93, 0.2]


# The viewer reads X forward, Y left, Z up (the ROS convention), like LiDAR, ROS, GIS and most
# CAD data, so those need no conversion. Data from Y-up tools needs the rotation below.


def y_up_to_z_up(xyz):
    """Rotate Y-up data (three.js, glTF, OBJ, Unity, most game engines: X right, Y up, Z toward
    the viewer) into the viewer's frame: X forward, Y left, Z up. A rotation, so nothing is mirrored."""
    xyz = np.asarray(xyz, dtype=np.float64)
    return np.column_stack([-xyz[:, 2], -xyz[:, 0], xyz[:, 1]])


def fit_to_view(xyz, size=8.0, clip=(1, 99), floor=False):
    """Center on the origin and scale so the bulk of the data spans `size` units.

    Percentile clipping keeps a few stray points from shrinking everything else.
    With floor=True the lowest point sits at z=0, so a VR viewer stands on the data's ground.
    """
    xyz = np.asarray(xyz, dtype=np.float64)
    lo, hi = np.percentile(xyz, clip, axis=0)
    out = (xyz - (lo + hi) / 2) * (size / max(float((hi - lo).max()), 1e-12))
    if floor:
        out[:, 2] -= np.percentile(out[:, 2], clip[0])
    return out


def hue_from_values(values, max_hue=0.55, clip=(2, 98)):
    """Map a continuous value to a hue: red (low) -> yellow -> green -> cyan (high)."""
    v = np.asarray(values, dtype=np.float64)
    lo, hi = np.percentile(v, clip)
    return np.clip((v - lo) / max(hi - lo, 1e-12), 0.0, 1.0) * max_hue


def hue_from_labels(labels):
    """Map integer or string class labels to distinct, readable hues."""
    _, idx = np.unique(np.asarray(labels), return_inverse=True)
    return np.asarray(CATEGORY_HUES * (idx.max() // len(CATEGORY_HUES) + 1))[idx]


def subsample(points, max_points=500_000, seed=0):
    """Randomly keep at most `max_points` rows (keeps VR smooth on standalone headsets)."""
    points = np.asarray(points)
    if len(points) <= max_points:
        return points
    keep = np.random.default_rng(seed).choice(len(points), max_points, replace=False)
    return points[np.sort(keep)]


def encode_points(points):
    """Nx4 (XYZI) or Nx6 (XYZRGB) array -> (base64 string, point type)."""
    pts = np.asarray(points, dtype=np.float32)
    if pts.ndim != 2 or pts.shape[1] not in (3, 4, 6):
        raise ValueError(f"expected an Nx4 (XYZI) or Nx6 (XYZRGB) array, got shape {pts.shape}")
    if pts.shape[1] == 3:  # XYZ only: add a single readable hue
        pts = np.column_stack([pts, np.full(len(pts), 0.14, dtype=np.float32)])
    if not np.isfinite(pts).all():
        raise ValueError("points contain NaN or inf; drop or fill them first")
    if pts.shape[1] == 6 and (pts[:, 3:].min() < 0 or pts[:, 3:].max() > 1):
        raise ValueError("RGB values must be in 0-1 (divide 0-255 colors by 255)")
    point_type = "XYZI" if pts.shape[1] == 4 else "XYZRGB"
    # The viewer reads big-endian float32, row by row.
    return base64.b64encode(pts.astype(">f4").tobytes()).decode("ascii"), point_type


def encode_paths(paths):
    """Encode paths (trajectories) for a "paths" entry: (base64 string, path type).

    paths: one (N, 3) array of x, y, z poses in order, or (N, 4) with a time per pose as the
           last column, or a list of such arrays: one track each, numbered 0, 1, 2, ... (which
           also picks their colors). With times, a path grows as a sequence plays.
    """
    if isinstance(paths, np.ndarray) and paths.ndim == 2:
        paths = [paths]
    tracks = [np.asarray(p, dtype=np.float64) for p in paths]
    columns = {t.shape[1] for t in tracks if t.ndim == 2}
    if len(columns) != 1 or columns - {3, 4} or any(t.ndim != 2 for t in tracks):
        raise ValueError("every path must be an (N, 3) array of x, y, z, or all (N, 4) with a time column")
    rows = np.vstack([np.column_stack([np.full(len(t), i), t]) for i, t in enumerate(tracks)])
    path_type = "IXYZT" if columns == {4} else "IXYZ"
    return base64.b64encode(rows.astype(">f4").tobytes()).decode("ascii"), path_type


def viewer_link(points=None, url=None, point_type=None, point_size=None,
                bboxes_url=None, lines_url=None, auto_rotate=False, show_axes=False, version=None,
                point_shape=None, background=None, paths=None, path_trail=None, legend=None,
                shapes=None, texts=None, cameras=None, hide=None, view=None):
    """Build a viewer link.

    points: numpy array embedded in the link itself (good up to roughly 30k points), or a dict
            of group name -> array, e.g. {"Lidar": lidar, "Radar": radar}: each is its own
            point cloud, which the viewer can show and hide on its own.
    url:    a hosted, CORS-enabled .xyzi / .xyzrgb / .cldn file (for anything bigger), or a dict
            of group name -> URL, like points.
    point_size: point diameter in scene units (the viewer's default is 0.02).
    point_shape: "square" (the default), "circle", "sphere", "diamond", "ring", "cross" or "star".
    background: background color, any CSS color such as "black", "#202020" or "rgb(32, 32, 32)".
    paths:  trajectories drawn as tubes with an arrow at the end, such as odometry or tracked
            objects: an (N, 3) array, or a list of them (see encode_paths).
    path_trail: in a sequence, keep only the last this-many time units of each timed path.
    shapes: circles, rectangles, polygons and lines between points, as a list of dicts, e.g.
            [{"type": "circle", "center": [0, 0, 0], "radius": [10, 20, 30], "label": True}]
            for distance rings, or {"type": "rectangle", "corners": [[x1, y1, z], [x2, y2, z]]}.
    texts:  words placed in the scene, e.g. [{"text": "Loading dock", "position": [12, -4, 2]}];
            add "flat": True to lay one on the ground, "size" for a height in scene units.
    cameras: cameras drawn with the outline of what they see, e.g.
            [{"name": "Front", "position": [1.5, 0, 1.4], "lookAt": [20, 0, 0], "fov": 90, "range": 20}];
            the viewer can also show the scene through them.
    hide:   group names to start hidden, e.g. ["Radar"]. Every shapes, texts, cameras or paths
            dict can carry its own "group" too.
    view:   the name of a camera to start looking through.
    legend: labeled colors shown in the top right, e.g. {"Car": "#26bfff", "Odometry": "orange"},
            or a list of {"label", "color", "shape"} dicts (shape: square, circle or line).
    version: any text; viewers cache hosted files (url=, bboxes_url=, lines_url=) until it changes.
            Bump it whenever you replace those files. Inline points are in the link and never cached.
    The data goes after '#', so it never reaches a web server and has no server URL limit.
    """
    if (points is None) == (url is None):
        raise ValueError("pass exactly one of points= or url=")

    def points_entry(cloud=None, cloud_url=None, group=None):
        if cloud is not None:
            data, kind = encode_points(cloud)
            entry = {"source": "base64", "base64": data, "type": kind}
        else:
            kind = point_type
            if kind is None:
                path = cloud_url.split("?")[0].lower()
                kind = "CLOUDINI" if path.endswith(".cldn") else "XYZI" if path.endswith("xyzi") else "XYZRGB"
            entry = {"source": "url", "url": cloud_url, "type": kind}
        if point_size is not None:
            entry["pointSize"] = float(point_size)
        if group is not None:
            entry["group"] = str(group)
        return entry

    if isinstance(points, dict):
        entries = [points_entry(cloud=cloud, group=name) for name, cloud in points.items()]
    elif isinstance(url, dict):
        entries = [points_entry(cloud_url=u, group=name) for name, u in url.items()]
    elif points is not None:
        entries = [points_entry(cloud=points)]
    else:
        entries = [points_entry(cloud_url=url)]

    config = {"points": entries}
    if version is not None:
        config["version"] = str(version)
    if point_shape is not None:
        config["pointShape"] = str(point_shape)
    if background is not None:
        config["background"] = str(background)
    if bboxes_url:
        config["bboxes"] = [{"source": "url", "url": bboxes_url}]
    if lines_url:
        config["lines"] = [{"source": "url", "url": lines_url}]
    if shapes:
        config["shapes"] = [dict(s, **{k: np.asarray(v).tolist() for k, v in s.items()
                                       if isinstance(v, np.ndarray)}) for s in shapes]
    if texts:
        config["texts"] = [dict(t, **{k: np.asarray(v).tolist() for k, v in t.items()
                                      if isinstance(v, np.ndarray)}) for t in texts]
    if cameras:
        config["cameras"] = [dict(c, **{k: np.asarray(v).tolist() for k, v in c.items()
                                        if isinstance(v, np.ndarray)}) for c in cameras]
    if view is not None:
        config["view"] = str(view)
    if legend:
        config["legend"] = ([{"label": str(k), "color": v} for k, v in legend.items()]
                            if isinstance(legend, dict) else list(legend))
    if paths is not None:
        data, path_type = encode_paths(paths)
        config["paths"] = [{"source": "base64", "base64": data, "type": path_type}]
        if path_trail is not None:
            config["paths"][0]["trail"] = float(path_trail)

    params = {"jsonb64": base64.b64encode(json.dumps(config).encode()).decode("ascii")}
    if auto_rotate:
        params["autoRotate"] = "true"
    if show_axes:
        params["showAxes"] = "true"
    if hide:
        params["hide"] = ",".join(str(name) for name in hide)
    return VIEWER + "#" + urllib.parse.urlencode(params)


if __name__ == "__main__":
    # Demo: a trefoil knot tube, colored along its length.
    t = np.linspace(0, 2 * np.pi, 12_000)
    knot = np.column_stack([np.sin(t) + 2 * np.sin(2 * t), np.cos(t) - 2 * np.cos(2 * t), -np.sin(3 * t)])
    rng = np.random.default_rng(0)
    xyz = fit_to_view(knot + rng.normal(scale=0.12, size=knot.shape), size=8)
    print(viewer_link(np.column_stack([xyz, hue_from_values(t)]), point_size=0.035, auto_rotate=True))
