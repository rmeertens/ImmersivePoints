# ImmersivePoints

**Explore point clouds in 3D, including in VR and in Python**

ImmersivePoints is a web viewer, with Python helpers, that lets you visualize 3D point clouds in VR, in the browser and in Jupyter notebooks. Whether you're working with LiDAR data, 3D scans, ML embeddings, or any spatial data, ImmersivePoints makes it easy to see your data in an immersive, natural way.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Python 3.6+](https://img.shields.io/badge/python-3.6+-blue.svg)](https://www.python.org/downloads/)

---

## Features

- **🎮 VR Visualization**: View point clouds in virtual reality (Oculus Quest, PC VR headsets)
- **📊 Jupyter Integration**: Render point clouds inline in notebooks with a single function call
- **🎨 Flexible Formats**: Support for XYZ, XYZI (with hue coloring), and XYZRGB point clouds, plus 3D boxes, lines, cameras and 3D models (glTF/GLB, OBJ, STL, PLY, FBX, COLLADA and 3MF)
- **👁️ Groups and cameras**: Show and hide groups of points and annotations, and look through the cameras in your scene
- **🗜️ Cloudini Compression**: Load [Cloudini](https://github.com/facontidavide/cloudini) compressed `.cldn` files directly, and convert to and from Cloudini in the browser
- **⚡ Fast**: Efficient binary format and Three.js renderer for smooth performance

---

## Gallery

<table>
  <tr>
    <td align="center">
      <img src="images/astyx_lidar_radar.gif" width="250"/><br/>
      <b>Astyx LiDAR + Radar</b><br/>
      Automotive sensor fusion data
    </td>
    <td align="center">
      <img src="images/pandaset_rgb.gif" width="250"/><br/>
      <b>PandaSet RGB</b><br/>
      Full-color urban scene
    </td>
    <td align="center">
      <img src="images/pandaset_semantic.gif" width="250"/><br/>
      <b>Semantic Segmentation</b><br/>
      Labeled autonomous driving data
    </td>
  </tr>
</table>

[**→ View more examples on immersivepoints.meertens.dev**](https://immersivepoints.meertens.dev/)

## Quick start

There is nothing to install or upload: the viewer is driven entirely by its URL.

**From Python** (needs only numpy), with the standalone helper [`examples/viewer_link.py`](examples/viewer_link.py):

```python
import numpy as np
from viewer_link import fit_to_view, hue_from_values, viewer_link

xyz = fit_to_view(my_xyz)                        # (N, 3): centered and scaled for a good first view
hue = hue_from_values(my_values)                 # (N,): a value per point -> hue
print(viewer_link(np.column_stack([xyz, hue])))  # a link with the points inside it
```

That embeds the points in the link, which works up to about 30k points. For more, write a file, host it anywhere that serves HTTPS with CORS allowed, and link to it:

```python
points.astype(">f4").tofile("scan.xyzi")         # big-endian float32, one row per point
print(viewer_link(url="https://example.com/scan.xyzi"))
```

**From a file you already host**: open `https://immersivepoints.meertens.dev/oculus.html?url=<your file URL>`.

## Examples

The [`examples/`](examples/) directory contains comprehensive tutorials:

### 📚 Tutorial Notebooks
- **[`inline_visualization.ipynb`](examples/inline_visualization.ipynb)** - Complete guide to Jupyter rendering
- **[`export_subsample.ipynb`](examples/export_subsample.ipynb)** - Subsample large point clouds
- **[`export_csv.ipynb`](examples/export_csv.ipynb)** - Load and export CSV data
- **[`export_ply.ipynb`](examples/export_ply.ipynb)** - Work with PLY 3D scan files
- **[`export_embeddings.ipynb`](examples/export_embeddings.ipynb)** - Visualize neural network embeddings

### 🚗 Autonomous Driving Examples
- **[`export_AEV_data.ipynb`](examples/export_AEV_data.ipynb)** - AEV self-driving car dataset
- **[`Astyx dataset lidar and radar.ipynb`](examples/Astyx%20dataset%20lidar%20and%20radar.ipynb)** - Sensor fusion visualization
- **[`Export PandaSet.ipynb`](examples/Export%20PandaSet.ipynb)** - PandaSet with semantic labels

### 🧪 Projects with real datasets
Molecular structures, star catalogs, city-scale LiDAR, ML embeddings and sports tracking: see [`examples/README.md`](examples/README.md).

---

## Supported Data Formats

ImmersivePoints supports three point cloud formats:

| Format | Columns | Description |
|--------|---------|-------------|
| **XYZ** | 3 | `[x, y, z]` - Positions only (colored by height, blue low to red high) |
| **XYZI** | 4 | `[x, y, z, hue]` - Positions + hue (0.0-1.0) |
| **XYZRGB** | 6 | `[x, y, z, r, g, b]` - Positions + RGB (0.0-1.0) |

A file is those rows written as **big-endian float32**, with no header: `points.astype(">f4").tofile("scan.xyzi")` in numpy. The viewer takes the format from the extension (`.xyzi`, `.cldn`, anything else is XYZRGB), from `&mode=`, or from `"type"` in a JSON config.

### Boxes, lines and models

A JSON config (see [Scene config](#scene-config)) can add these to a scene. Box and line files are big-endian float32 too:

| File | Values per row | Row |
|------|----------------|-----|
| **Boxes** | 13 | center `x, y, z`, size `x, y, z` (length, width, height), rotation around `x, y, z` in radians, `r, g, b`, opacity (colors and opacity 0.0-1.0) |
| **Lines** | 6 | segment start `x, y, z`, end `x, y, z` |
| **Paths** | 3, 4 or 5 | a pose `x, y, z` (`XYZ`), with a track id first (`IXYZ`, the default), and optionally a time last (`IXYZT`) |

Models (`"objects"`) can be glTF/GLB (also Draco compressed), OBJ (with its MTL materials), STL, PLY (a mesh, or a point cloud when it has no faces), FBX, COLLADA (`.dae`) or 3MF, from a URL or base64. They are placed with `position`, `rotation` and `scale` (a list or one number):

```json
"objects": [
  {"source": "url", "url": "https://example.com/car.glb", "position": [5, 0, 0], "rotation": [0, 0, 1.57]},
  {"source": "url", "url": "https://example.com/part.stl", "scale": 0.001, "color": "orange", "opacity": 1}
]
```

- `up`: the file's up axis, `"y"` (default for glTF, OBJ, FBX) or `"z"` (default for STL, PLY, 3MF). Y-up models face +Z and are turned to face forward (+X).
- `opacity`: 0 to 1. Models are half transparent in scenes with points, and solid otherwise.
- `color` replaces the model's colors; `pointSize` sizes PLY point clouds; `mtl` names an OBJ material file; `format` names the format when the URL has no extension.

A single model also opens on its own: `oculus.html?url=https://example.com/car.glb` (add `&up=y` or `&format=stl` if needed).

### Shapes: circles, rectangles, polygons and lines

Flat shapes drawn between points in the scene: distance rings around a vehicle, the boundary of a region you want to annotate, or a line that measures a gap. They are JSON only, so no file is needed:

```json
"shapes": [
  {"type": "circle", "center": [0, 0, 0], "radius": [10, 20, 30], "label": true},
  {"type": "rectangle", "corners": [[5, -2, 0], [15, 4, 0]], "color": "yellow", "fill": 0.2, "label": "Annotate here"},
  {"type": "square", "center": [20, 0, 0], "size": 4, "yaw": 0.3},
  {"type": "polygon", "points": [[0, 0, 0], [4, 0, 0], [5, 3, 0], [1, 4, 0]], "fill": 0.2, "label": true},
  {"type": "line", "points": [[0, 0, 0], [12, 5, 0]], "label": true}
]
```

| Type | Defined by |
|------|------------|
| `circle` | `center` and `radius` (a number, or a list for several rings), or a `through` point instead of a radius. Lies flat around the up axis; `normal` tilts it. |
| `rectangle` / `square` | `corners`: two opposite corners (flat, at the height of the first), or `center` and `size` (`[length, width]`, or one number for a square) with an optional `yaw` in radians. |
| `polygon` | `points`: three or more corners, closed automatically; concave shapes are fine. |
| `line` | `points`: two or more points. |

Every shape takes `color` (default white), `width` (outline thickness), `fill` (opacity of the inside, 0 to 1; default 0, outline only) and `label`: `true` writes its measurement (radius, length, length × width or area), and text writes that text. Labels stay the same size on screen; `labelSize` makes them a fixed height in scene units instead. Measurements use `"unit"` from the config (default `m`; `""` for none). A frame of a sequence can have its own `"shapes"`.

For a lidar scan opened straight from a file, `&rings=10,20,30` (or `&rings=10-50/10`) draws labeled distance rings around the origin without a config.

### Text

Words placed in the scene, from a `"texts"` list in a JSON config:

```json
"texts": [
  {"text": "Loading dock", "position": [12, -4, 2]},
  {"text": "Car 12\nspeed 8.2 m/s", "position": [20, 3, 2], "color": "#26bfff",
   "background": "rgba(0, 0, 0, 0.6)", "anchor": "left", "align": "left"},
  {"text": "LANE 1", "position": [5, -1.75, 0.05], "flat": true, "size": 1.5, "color": "yellow"}
]
```

Text faces the viewer and keeps the same size on screen, so it stays readable from anywhere; `size` makes it a fixed height in scene units instead. `"flat": true` lays it on the ground like a road marking, reading left to right for someone facing forward (+X), turned by `yaw` (radians); flat text is sized in scene units (`size`, default 1). `\n` starts a new line. Other options: `color` (default white), `background` (a box behind the text, any CSS color, transparency allowed), `anchor` (which point of the text sits on `position`: `bottom`, the default, `center`, `top`, `left`, `right` or a corner such as `bottom-left`) and `align` (`left`, `center` or `right` for several lines). A frame of a sequence can have its own `"texts"`, for per-frame notes such as track ids.

### Cameras

A camera shows where a camera is, which way it looks, and the outline of what it sees: lines from the lens to the corners of its view at `range`, the border of its image there, a fill that fades out like a beam of light, and a small triangle on the top edge that shows which way up its image is. From a `"cameras"` list in a JSON config:

```json
"cameras": [
  {"name": "Front", "position": [1.5, 0, 1.4], "lookAt": [20, 0, 0.5], "fov": 90, "aspect": 1.78, "range": 20, "label": true},
  {"name": "Left", "position": [0, 0.8, 1.4], "rotation": [0, 0, 1.57], "fov": [100, 60], "color": "#26bfff"},
  {"name": "Calibrated", "position": [1.2, -0.5, 1.5], "quaternion": [-0.5, 0.5, -0.5, 0.5], "convention": "opencv",
   "intrinsics": [1266.4, 1266.4, 816.3, 491.5], "resolution": [1600, 900], "range": 30},
  {"name": "Fisheye", "position": [3.7, 0, 0.6], "model": "fisheye", "fov": 190, "range": 3}
]
```

- **Where it looks**: `lookAt` (a point, with the image upright), `rotation` (`[x, y, z]` in radians, like boxes and models), `quaternion` (`[x, y, z, w]`) or `pose` (a 4x4 camera-to-world matrix, which sets the position too). Without any, it looks forward (+X). A rotation turns the camera from its rest pose, given by `convention`: `body` (the default: looking forward along +X, up along +Z), `opencv` (looking along +Z with the image's up along -Y: OpenCV, COLMAP and ROS optical frames) or `opengl` (looking along -Z with up along +Y: NeRF and Blender).
- **What it sees**: `fov` in degrees, the horizontal one (default 60) or `[horizontal, vertical]`, with `aspect` (width / height, default 4:3) or `resolution`; or the calibration, `intrinsics` (`[fx, fy, cx, cy]`) or `K` (the 3x3 camera matrix) with `resolution` (`[width, height]` in pixels). An off-center principal point gives a lopsided outline, as it should.
- **The lens**: `model` is `pinhole` (the default: straight lines stay straight), `fisheye` (Kannala-Brandt, OpenCV's fisheye model; it can see more than 180 degrees) or `panoramic` (equirectangular, up to 360 by 180). `distortion` gives the coefficients: `[k1, k2, p1, p2, k3]` (up to `k6`, as OpenCV) for a pinhole and `[k1, k2, k3, k4]` for a fisheye. A fisheye given by one `fov` and no `aspect` or `resolution` is circular: it sees that angle in every direction (`{"model": "fisheye", "fov": 190}`); with intrinsics, `circle` (degrees) sets its image circle. A wide, rounded or distorted lens is drawn as it sees: the border of its image is traced point by point, so its outline curves, and a fisheye or panorama reaches around at `range` from the lens, like a dome.
- **Looks**: `range` (how far the outline reaches, default 5), `near` (a second outline at that distance), `color` (default yellow), `fill` (opacity of the sides at the lens, fading out toward the range; default 0.18, 0 for none), `size` (of the camera body) and `label` (`true` writes its name, text writes that text).

**Looking through a camera**: the panel in the top left lists the cameras by `name`. Choosing one puts the view where the camera is, looking where it looks, with its whole field of view fitted into the window (the view stays upright, so a camera's roll is not shown). In a sequence the view follows the camera with the same name from frame to frame, until you move the view yourself; **Free view** goes back to where you were. The `C` key cycles through the cameras. `&view=Front` in a link, or `"view": "Front"` in a config, opens the scene looking through that camera. A frame of a sequence can have its own `"cameras"`, for a camera that moves with the data.

### Groups: show and hide parts of the scene

Every entry of a config (`points`, `bboxes`, `lines`, `paths`, `objects`, `shapes`, `texts` and `cameras`) can name its `"group"`. Once a scene has two or more groups, a panel in the top left lists them with a checkbox each, and the `1` to `9` keys show and hide the first nine:

```json
"points": [
  {"source": "url", "url": "https://example.com/lidar.xyzi", "group": "Lidar"},
  {"source": "url", "url": "https://example.com/radar.xyzrgb", "group": "Radar", "visible": false}
],
"shapes": [{"type": "circle", "center": [0, 0, 0], "radius": [10, 20], "group": "Distance rings"}]
```

Entries with the same group are shown and hidden together, in every frame of a sequence too. Without a `"group"`, entries are grouped by kind (`Points`, `Boxes`, `Lines`, `Paths`, `Models`, `Shapes`, `Texts`, `Cameras`), numbered when a list has several (`Points 1`, `Points 2`), so two point clouds can be toggled apart without naming them. `"visible": false` on an entry starts its group hidden, as does `&hide=Radar,Boxes` in a link. A top-level `"groups"` list sets the order of the panel and which groups start hidden: `"groups": ["Lidar", "Radar", {"name": "Distance rings", "visible": false}]`.

The [self-driving car example](https://immersivepoints.meertens.dev/oculus.html?config=/examples/sequences/self_driving/scene.json) uses all of this: lidar, radar, six calibrated cameras and four fisheyes, boxes per class, odometry and tracks, each a group you can switch off, with viewpoints that follow the car. From Python, `viewer_link({"Lidar": lidar, "Radar": radar}, hide=["Radar"])` makes a link with two groups of points.

### Paths (trajectories)

A path shows where something has been: your robot's odometry, or the tracks of other vehicles and people you observed. It is drawn as a tube through the poses, with a dot at every pose and an arrow at the newest one, pointing the way it was going. A thin line along the tube keeps it visible from far away.

```json
"paths": [
  {"points": [[0, 0, 0], [1, 0, 0], [2, 0.5, 0]], "color": "orange"},
  {"source": "url", "url": "https://example.com/tracks.path", "type": "IXYZT", "trail": 3}
]
```

- **Inline**: `"points"` is one path, as `[x, y, z]` rows, or `[x, y, z, t]` with a time.
- **Files** (`url` or `base64`) are big-endian float32 rows: `XYZ` (one path), `IXYZ` (`track id, x, y, z`: one path per id) or `IXYZT` (with a time last). The rows of a track don't need to be together, so a tracker's output, written frame by frame, works as is: `np.column_stack([ids, xyz, t]).astype(">f4").tofile("tracks.path")`.
- **Options**: `color` (a CSS color or `[r, g, b]`; otherwise one color per track id), `width` (tube diameter, default 2.5 × the point size), `markers` (`false` hides the dots), `markerSize`, `arrow` (`false` hides the arrow), `arrowSize` and `trail`.
- **Over time**: in a [sequence](#sequences), a pose with a time shows once the sequence reaches that time, so timed paths grow while it plays, and `"trail": 3` keeps only the last 3 time units (fading the older part). A frame's time is its `"time"` in the config, or else its position in the sequence (0, 1, 2, ...). Paths without times always show in full. Paths can also be given per frame (`"paths"` in a frame, or `sequence.paths` with a `{i}` URL), for data that moves with the vehicle: the [lidar drive example](https://immersivepoints.meertens.dev/oculus.html?config=/examples/sequences/lidar_drive/scene.json) shows the car's odometry and the recent tracks of everything around it that way.

From Python, `viewer_link(points, paths=[odometry_xyz, other_car_xyz])` in [`examples/viewer_link.py`](examples/viewer_link.py) adds paths to a link.

### Coordinate system

Positions use a right-handed frame with **X forward, Y left and Z up**, the ROS convention (REP 103) used by most lidar datasets, so sensor data needs no conversion. Boxes, lines and objects use the same axes; a box's heading is its rotation around Z. The viewer converts this to three.js axes internally with a rotation, so nothing is mirrored.

Don't swap columns to make Y point up: that mirrors the scene. Files made for the older convention (three.js axes: X right, Y up, Z toward the viewer) can be shown as stored with `&axes=threejs`. The live examples below use it.

### Point size

`pointSize` is a point's diameter in your data's units (usually meters), drawn at its real perspective size on desktop and in VR. The default is `0.02`. Set it with `&pointSize=0.05` in a link, or `"pointSize"` in a JSON config: at the top level for every cloud, or on a points entry for that cloud. While viewing, use the Point size buttons, the `+`/`-`/`0` keys, or hold the right (bigger) or left (smaller) grip in VR.

### Point shape and background

Points are squares by default. `&pointShape=circle` (or `"pointShape"` at the top level of a JSON config) draws them as `circle`, `sphere` (a lit ball, which helps to see depth), `diamond`, `ring`, `cross` or `star`. The size stays the diameter, so a circle of size 0.05 is 5 cm across.

The background is blue by default. Set it with `&background=` or `"background"` in a JSON config, using any CSS color: `black`, `white`, `202020`, `rgb(32, 32, 32)`. In a link, write a hex color without the `#` (or as `%23202020`): a bare `#` starts the URL fragment. URL parameters win over the config.

While viewing, the Shape menu and Background color picker under the point size change both, as do the `S` and `B` keys (with Shift to go back) and, in VR, pressing the right (shape) or left (background) thumbstick.

### Legend

A legend explains your colors: labeled swatches in the top right of the page, and in VR on a small panel above the second controller. In a JSON config:

```json
"legend": {"title": "Classes", "items": [
  {"label": "Car", "color": "#26bfff"},
  {"label": "Pedestrian", "color": [1, 0.3, 0.6], "shape": "circle"},
  {"label": "Odometry", "color": "orange", "shape": "line"}
]}
```

`"legend"` can also be just the list of items. A color is any CSS color or `[r, g, b]` between 0 and 1; `shape` is `square` (the default), `circle` or `line`. In a link, `&legend=Car:26bfff,Pedestrian:ff4d99:circle,Odometry:ff9f1a:line&legendTitle=Classes` does the same (write hex colors without `#`), and replaces a legend from the config. For labels with commas, pass the JSON list instead, URL-encoded. Click the title to fold the legend away. From Python: `viewer_link(..., legend={"Car": "#26bfff", "Odometry": "orange"})`.

### Caching with a version

Add `&version=3` to a link, or `"version"` to a JSON config, and viewers keep the files in their browser: the next visit loads them without downloading. Change the version after updating a file and every viewer downloads it again and discards the old copy. A top-level `"version"` covers every file in the config; a `"version"` on one entry covers just that file. Without a version nothing is cached. See [Caching](https://immersivepoints.meertens.dev/upload.html#caching).

### Cloudini (compressed)

The viewer also reads [Cloudini](https://github.com/facontidavide/cloudini) compressed point clouds (`.cldn`). Cloudini is the compression format used for ROS `point_cloud_interfaces/CompressedPointCloud2` messages, and it typically makes files several times smaller (a 115k-point lidar scan at 1 mm precision goes from 1.8 MB to 0.4 MB).

- **View**: use `"type": "CLOUDINI"` in a `jsonb64` config, or just point at a `.cldn` URL (`oculus.html?url=https://example.com/scan.cldn`). Cloudini data is detected automatically from its `CLOUDINI_V` header.
- **Convert**: the [Your files](https://immersivepoints.meertens.dev/upload.html#cloudini) page compresses `.xyz`/`.xyzi`/`.xyzrgb` files to `.cldn` and decompresses `.cldn` files back, entirely in your browser.
- **Fields**: `x`, `y`, `z` are required. Colors come from `hue`, packed `rgb`/`rgba`, separate `r`/`g`/`b`, or `intensity` (in that order), otherwise from height.

Encoding and decoding use the official Cloudini WebAssembly build (release 1.5.0, Apache-2.0), vendored in [`js/vendor/cloudini/`](js/vendor/cloudini/). The wrapper is [`js/cloudini.js`](js/cloudini.js).

That build has 128 MB of memory for the compressed and the decompressed cloud together, so a single `.cldn` file can hold about 5 million points (about 3 million to compress in the browser). For bigger clouds use the uncompressed formats: a 51-million-point `.xyzrgb` file (1.2 GB) loads from a local server in about 10 seconds in desktop Chrome and uses about 1.2 GB of memory once loaded.


## Live Examples

Explore pre-loaded datasets:

- [Astyx LiDAR + Radar Fusion](https://immersivepoints.meertens.dev/oculus.html?jsonb64=eyJwb2ludHMiOiBbeyJzb3VyY2UiOiAidXJsIiwgInVybCI6ICJodHRwczovL3BvaW50Y2xvdWR2aXN1YWxpemF0aW9uLnMzLmV1LWNlbnRyYWwtMS5hbWF6b25hd3MuY29tL2FzdHl4L2FzdHl4MDAwMDAwLnR4dC54eXpyZ2IiLCAidHlwZSI6ICJYWVpSR0IifV0sICJiYm94ZXMiOiBbeyJzb3VyY2UiOiAidXJsIiwgInVybCI6ICJodHRwczovL3BvaW50Y2xvdWR2aXN1YWxpemF0aW9uLnMzLmV1LWNlbnRyYWwtMS5hbWF6b25hd3MuY29tL2FzdHl4L2FzdHl4YmJveDAwMDAwMC50eHQuYmJveCJ9XX0=&axes=threejs)
- [PandaSet RGB Point Cloud](https://immersivepoints.meertens.dev/oculus.html?jsonb64=eyJwb2ludHMiOiBbeyJzb3VyY2UiOiAidXJsIiwgInVybCI6ICJodHRwczovL3BvaW50Y2xvdWR2aXN1YWxpemF0aW9uLnMzLmV1LWNlbnRyYWwtMS5hbWF6b25hd3MuY29tL3BhbmRhLWV4cG9ydC8wMjRfeHl6cmdiLm5weSIsICJ0eXBlIjogIlhZWlJHQiJ9XX0=&axes=threejs)
- [PandaSet Semantic Segmentation](https://immersivepoints.meertens.dev/oculus.html?jsonb64=eyJwb2ludHMiOiBbeyJzb3VyY2UiOiAidXJsIiwgInVybCI6ICJodHRwczovL3BvaW50Y2xvdWR2aXN1YWxpemF0aW9uLnMzLmV1LWNlbnRyYWwtMS5hbWF6b25hd3MuY29tL3BhbmRhLWV4cG9ydC8wMjRfeHl6aS5ucHkiLCAidHlwZSI6ICJYWVpJIn1dLCAiYmJveGVzIjogW3sic291cmNlIjogInVybCIsICJ1cmwiOiAiaHR0cHM6Ly9wb2ludGNsb3VkdmlzdWFsaXphdGlvbi5zMy5ldS1jZW50cmFsLTEuYW1hem9uYXdzLmNvbS9wYW5kYS1leHBvcnQvMDI0X2Jib3gubnB5In1dfQ==&axes=threejs)
- [AEV Autonomous Driving](https://immersivepoints.meertens.dev/oculus.html?name=e2652aab-4ace-4a09-86f4-374b23cb677b.xyzi&axes=threejs)
- [Notre Dame 3D Scan](https://immersivepoints.meertens.dev/oculus.html?name=d6263c4a-7121-432f-8712-b0de530a78ff.xyzrgb&axes=threejs)
- [Brain Clustering Visualization](https://immersivepoints.meertens.dev/oculus.html?name=77b04781-5d7c-445f-9e6a-65956758d644.xyzi&axes=threejs)

---

### Your own files

Host the file anywhere that serves it over HTTPS with CORS allowed, then open `https://immersivepoints.meertens.dev/oculus.html?url=<your file URL>`. Presigned or other URLs with their own query string can be pasted unencoded, as long as `url=` comes last (or is followed only by other viewer parameters, such as `mode`, `frames`, `pointSize`, `pointShape`, `background` or `version`). Add `&mode=xyzi`, `xyzrgb` or `cloudini` when the file extension doesn't give the format.

### Sequences

Play a series of point clouds over time, such as a lidar recording. Export one file per frame and put `{i}` (or zero-padded `{i:04}`) where the frame number goes:

`https://immersivepoints.meertens.dev/oculus.html?url=https://example.com/scan_{i:04}.xyzi&frames=0-199&fps=10`

For per-frame boxes, lines and paths, a static map, or files that aren't numbered, use a JSON config with a `sequence` or `frames` entry, passed as `jsonb64=` or hosted and passed with `config=<url>`. See [Sequences](https://immersivepoints.meertens.dev/upload.html#sequences) for the format. Space and the arrow keys control playback on desktop; in VR, A/X plays and pauses and B/Y steps.

Playback starts as soon as the first frame is in, and loading keeps going from the playhead on, several frames at a time. `parallelFrames` sets how many frames load at the same time (default 12; more helps on a slow, far-away server) and `keepFrames` how many stay in memory, from the current one on (default: all of them, so a loop plays smoothly the second time; set it for sequences too large to keep whole, and frames further ahead are loaded again when playback gets there). Both go in the URL (`&parallelFrames=16&keepFrames=100`) or the config.

Examples, generated by [`examples/sequences/generate_sequences.py`](examples/sequences/generate_sequences.py): a [lidar drive with boxes, paths, distance rings and a front camera](https://immersivepoints.meertens.dev/oculus.html?config=/examples/sequences/lidar_drive/scene.json), a [self-driving car with lidar, radar and six calibrated cameras in toggleable groups](https://immersivepoints.meertens.dev/oculus.html?config=/examples/sequences/self_driving/scene.json), a [galaxy merger](https://immersivepoints.meertens.dev/oculus.html?config=/examples/sequences/galaxy_merger/scene.json) and [looping ocean waves](https://immersivepoints.meertens.dev/oculus.html?config=/examples/sequences/ocean_waves/scene.json).

## Reference

### URL parameters

Parameters go after `?`, or after `#` to keep the data out of server requests and logs (and free of server URL length limits).

| Parameter | Meaning |
|-----------|---------|
| `url=<file URL>` | A hosted point cloud. With `{i}` in it, a sequence (needs `frames=`). |
| `name=<file>` | Older form of `url=`; a bare file name refers to the example bucket. |
| `mode=xyzi`, `xyzrgb` or `cloudini` | Format of the `url=` file when its extension doesn't give it. |
| `jsonb64=<base64>` | A scene config (JSON, base64-encoded). |
| `config=<URL>` | The same scene config, hosted as a JSON file. |
| `base64=<base64>` | Inline XYZI points (or an inline Cloudini file). |
| `frames=0-199`, `fps=10` | Frames of a `url=` sequence (a range, or a count such as `200`), and playback speed. |
| `parallelFrames=12`, `keepFrames=100` | How many frames of a sequence load at the same time (default 12), and how many stay in memory from the current one on (default all). |
| `pointSize=0.02` | Point diameter in data units. |
| `pointShape=circle` | Point shape: `square` (default), `circle`, `sphere`, `diamond`, `ring`, `cross` or `star`. |
| `rings=10,20,30` or `rings=10-50/10` | Distance rings around the origin, labeled with their radius. See [Shapes](#shapes-circles-rectangles-polygons-and-lines). |
| `legend=Car:26bfff,Odometry:ff9f1a:line` | A legend in the top right: `label:color` items (an optional `:circle` or `:line` sets the swatch), or a URL-encoded JSON list. Replaces a `"legend"` from the config. |
| `legendTitle=Classes` | A title for the legend; clicking it folds the legend away. |
| `hide=Radar,Boxes` | Groups that start hidden. See [Groups](#groups-show-and-hide-parts-of-the-scene). |
| `view=Front` | Start looking through the camera with this name. See [Cameras](#cameras). |
| `background=black` | Background color: a CSS color name, a hex value (`202020`, or `%23202020` with the `#` encoded), `rgb()` or `hsl()`. |
| `version=<text>` | Keep the files in the viewer's browser until the version changes. |
| `axes=threejs` | Read the data as X right, Y up, Z toward the viewer (older files). |
| `showAxes=true` | Draw the axes: X red, Y green, Z blue. |
| `autoRotate=true` | Rotate the view on desktop. |

### Scene config

`jsonb64=` and `config=` take a JSON object. Every key is optional:

```json
{
  "points":  [{"source": "url", "url": "https://example.com/scan.xyzi", "type": "XYZI", "pointSize": 0.03, "group": "Lidar"},
              {"source": "base64", "base64": "<big-endian float32 rows>", "type": "XYZRGB", "group": "Radar"}],
  "bboxes":  [{"source": "url", "url": "https://example.com/scan.bbox"}],
  "lines":   [{"source": "url", "url": "https://example.com/scan.lines"}],
  "shapes":  [{"type": "circle", "center": [0, 0, 0], "radius": [10, 20, 30], "label": true}],
  "texts":   [{"text": "Loading dock", "position": [12, -4, 2]}],
  "cameras": [{"name": "Front", "position": [1.5, 0, 1.4], "lookAt": [20, 0, 0], "fov": 90, "range": 20}],
  "paths":   [{"source": "url", "url": "https://example.com/odometry.path", "type": "IXYZ"},
              {"points": [[0, 0, 0], [5, 0, 0], [9, 2, 0]], "color": "orange", "width": 0.1}],
  "objects": [{"source": "url", "url": "https://example.com/car.glb",
               "position": [1, 2, 0], "rotation": [0, 0, 1.57], "scale": [1, 1, 1]}],
  "legend":  {"title": "Classes", "items": [{"label": "Car", "color": "#26bfff"},
                                         {"label": "Odometry", "color": "orange", "shape": "line"}]},
  "pointSize": 0.02, "pointShape": "circle", "background": "#000000", "version": "3", "axes": "flu", "view": "Front"
}
```

Any entry can carry `"group"` (and `"visible": false`): see [Groups](#groups-show-and-hide-parts-of-the-scene).

`"type"` is `XYZ`, `XYZI`, `XYZRGB` or `CLOUDINI`. Outside a sequence, only the first `bboxes` and the first `lines` entry are loaded, and only from a URL. Sequences add `"sequence"` or `"frames"`, plus `"fps"`, `"loop"` and `"autoplay"`: see [Sequences](https://immersivepoints.meertens.dev/upload.html#sequences).

### Controls

| | Desktop | VR |
|---|---------|----|
| Look around | Drag to rotate, right-drag or arrow keys to pan, scroll to zoom | Move your head; one thumbstick turns |
| Move | | The other thumbstick; one trigger flies forward, the other backward |
| Point size | `+` / `-` / `0`, or the Point size buttons | Hold the right grip (bigger) or left grip (smaller) |
| Point shape | `S` (`Shift+S` goes back), or the Shape menu | Press the right thumbstick |
| Background | `B` cycles presets (`Shift+B` goes back), or the Background color picker | Press the left thumbstick |
| Full screen | `F`, or the button in the bottom right (`Esc` leaves) | |
| Groups | The checkboxes in the top left, or `1` to `9` | |
| Cameras | The camera buttons in the top left, or `C` (`Shift+C` goes back) | |
| Sequences | Space plays and pauses, left and right arrows step | A/X plays and pauses, B/Y steps |

### Performance

- Standalone headsets stay smooth up to about 500k points; subsample beyond that ([`export_subsample.ipynb`](examples/export_subsample.ipynb), or `subsample()` in `viewer_link.py`).
- Download time usually dominates: Cloudini files are several times smaller, and `version=` skips the download on later visits.
- Points inside the link cost about 28 characters per XYZI point and 43 per XYZRGB point: host a file beyond about 30k points.
- On a screen the viewer only redraws when the view or the data changes, so an open tab with a still view uses no GPU time.

## Development

The site is static and has no build step. Serve the repository root and open the viewer:

```bash
python3 -m http.server 8000       # then http://localhost:8000/oculus.html
python3 examples/viewer_link.py   # smoke test of the Python helper: prints a demo link
```

Use `localhost` rather than a LAN address: versioned caching and WebXR need a secure context. three.js is loaded from a CDN; the `three.js` git submodule is not used by any page and does not need to be initialized.

| Path | Contents |
|------|----------|
| [`oculus.html`](oculus.html) | The viewer: URL parsing, scene loading, rendering, desktop and VR controls |
| [`js/sequence.js`](js/sequence.js) | Raw float rows to position and color arrays, and sequence playback |
| [`js/cloudini.js`](js/cloudini.js) | Cloudini encoding and decoding (WebAssembly build in [`js/vendor/cloudini/`](js/vendor/cloudini/)) |
| [`js/filecache.js`](js/filecache.js) | Downloads with progress, and the versioned cache |
| [`upload.html`](upload.html) | "Your files": hosting, link building, Cloudini conversion, sequences, caching |
| [`index.html`](index.html), [`examples.html`](examples.html), [`for-ai-agents.html`](for-ai-agents.html), [`llms.txt`](llms.txt) | Landing page, example gallery, and the guides for agents |
| [`examples/`](examples/) | Notebooks and `viewer_link.py` |

## Documentation

- **[immersivepoints.meertens.dev](https://immersivepoints.meertens.dev/)** - Live demos and viewer link generator
- **[For AI Agents](https://immersivepoints.meertens.dev/for-ai-agents.html)** - How agents and scripts turn data into a viewer link, and how to make it look good. The standalone helper is [`examples/viewer_link.py`](examples/viewer_link.py); a plain-text summary for language models is in [`llms.txt`](llms.txt).

---

## VR Headset Support

ImmersivePoints works with:
- **Oculus Quest 1/2/3** (standalone)
- **Meta Quest Pro**
- **PC VR headsets** (Valve Index, HTC Vive, Oculus Rift, etc.)
- **Any WebXR-compatible browser**

---

## About the Creator

**Roland Meertens** is a robotics engineer and machine learning researcher with a passion for making data exploration more intuitive and accessible.

The story of ImmersivePoints began ~10 years ago when Roland was working on clustering algorithms for 3D brain data. Existing visualization tools were slow and uninformative, so he learned JavaScript to build better 3D visualizations. When Google launched Cardboard, he added VR support. Years later, when the Oculus Quest made untethered VR accessible, he finally realized his vision: walking freely through data in virtual reality.

**Website**: [pinchofintelligence.com](https://www.pinchofintelligence.com/)

---

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

---

## Citation

If you use ImmersivePoints in your research, please cite:

```bibtex
@software{immersivepoints2024,
  author = {Meertens, Roland},
  title = {ImmersivePoints: 3D Point Cloud Visualization in VR},
  year = {2024},
  url = {https://github.com/rmeertens/ImmersivePoints}
}
```
