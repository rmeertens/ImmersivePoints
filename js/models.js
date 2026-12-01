// 3D models for ImmersivePoints: which format a model file is in, and which way is up in it.
//
// In a scene config:
//
//   "objects": [
//       { "source": "url", "url": "https://example.com/car.glb", "position": [5, 0, 0], "rotation": [0, 0, 1.57] },
//       { "source": "url", "url": "https://example.com/bracket.stl", "scale": [0.001, 0.001, 0.001], "color": "orange" },
//       { "source": "url", "url": "https://example.com/scan.ply", "up": "y", "pointSize": 0.01 },
//       { "source": "base64", "base64": "...", "format": "obj", "opacity": 1 }
//   ]
//
// Formats: glTF (.gltf, .glb, also Draco compressed), OBJ (.obj, with materials from .mtl),
// STL (.stl), PLY (.ply: a mesh, or a point cloud when it has no faces), FBX (.fbx),
// COLLADA (.dae) and 3MF (.3mf). The format comes from "format", else the file extension, else
// the first bytes of the file.
//
// "up" says which axis is up in the file: "y" (glTF, OBJ, FBX and most game and 3D tools) or
// "z" (STL, 3MF, PLY scans and most CAD, LiDAR and GIS tools). Each format has its default
// (MODEL_FORMATS). A Y-up model is also taken to face +Z, as glTF models do, and is turned to
// face +X (forward) in the scene. COLLADA files say which way is up themselves.
//
// Nothing here depends on three.js: the viewer reads the files with the three.js loaders.

export const MODEL_FORMATS = {
    gltf: { up: 'y', name: 'glTF' },
    obj: { up: 'y', name: 'OBJ' },
    fbx: { up: 'y', name: 'FBX' },
    dae: { up: 'y', name: 'COLLADA' },  // the loader turns Z-up files to Y up from their <up_axis>
    stl: { up: 'z', name: 'STL' },
    ply: { up: 'z', name: 'PLY' },
    '3mf': { up: 'z', name: '3MF' },
};

const FORMAT_ALIASES = {
    gltf: 'gltf', glb: 'gltf',
    obj: 'obj', wavefront: 'obj',
    fbx: 'fbx',
    dae: 'dae', collada: 'dae',
    stl: 'stl',
    ply: 'ply',
    '3mf': '3mf',
};

const UP_ALIASES = { y: 'y', '+y': 'y', yup: 'y', 'y-up': 'y', z: 'z', '+z': 'z', zup: 'z', 'z-up': 'z' };

// The format for a name such as "glb", "STL" or "collada", or null.
export function normalizeFormat(name) {
    if (name === undefined || name === null) return null;
    return FORMAT_ALIASES[String(name).trim().toLowerCase().replace(/^\./, '')] || null;
}

// The model format from a URL's file extension, or null when it is not a model.
export function formatFromUrl(url) {
    if (typeof url !== 'string') return null;
    const path = url.split(/[?#]/)[0];
    const dot = path.lastIndexOf('.');
    if (dot < 0 || dot < path.lastIndexOf('/')) return null;
    return normalizeFormat(path.slice(dot + 1));
}

function bytesOf(buffer) {
    if (buffer instanceof Uint8Array) return buffer;
    if (ArrayBuffer.isView(buffer)) return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    return new Uint8Array(buffer);
}

// The first `count` bytes as text (Latin-1, so binary bytes do not break it).
function head(bytes, count) {
    let text = '';
    const end = Math.min(bytes.length, count);
    for (let i = 0; i < end; i++) text += String.fromCharCode(bytes[i]);
    return text;
}

// Guesses the format from the first bytes of a file, or returns null. Binary STL files have
// no signature, so a file with none whose size fits a binary STL is taken to be one.
export function sniffFormat(buffer) {
    const bytes = bytesOf(buffer);
    const start = head(bytes, 1024);
    const text = start.replace(/^﻿|^\xEF\xBB\xBF/, '').trimStart();
    if (start.startsWith('glTF')) return 'gltf';
    if (start.startsWith('ply\n') || start.startsWith('ply\r')) return 'ply';
    if (start.startsWith('Kaydara FBX Binary') || /^; FBX/.test(text)) return 'fbx';
    if (/^<\?xml[\s\S]*<COLLADA|^<COLLADA/.test(text)) return 'dae';
    if (start.startsWith('PK\x03\x04')) return '3mf';  // a zip file; 3MF is the only zipped format
    if (text.startsWith('{') && /"asset"\s*:/.test(text)) return 'gltf';
    if (/^solid[ \t\r\n]/.test(text) && /\bfacet\b/.test(text)) return 'stl';
    if (/^(#[^\n]*\n\s*|mtllib\s|o\s|g\s|v\s)/.test(text) && /(^|\n)\s*v\s+-?[\d.]/.test(text)) return 'obj';
    if (bytes.length >= 84) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const faces = view.getUint32(80, true);
        if (84 + faces * 50 === bytes.length) return 'stl';
    }
    return null;
}

// The format of an "objects" entry: its "format", else its URL, else the file's first bytes.
// Throws when none of them tell.
export function modelFormat(entry, buffer) {
    if (entry && entry.format !== undefined && entry.format !== null) {
        const named = normalizeFormat(entry.format);
        if (!named) {
            throw new Error('Unknown model format "' + entry.format + '": use ' + supportedFormats());
        }
        return named;
    }
    const fromUrl = entry && entry.source !== 'base64' ? formatFromUrl(entry.url) : null;
    if (fromUrl) return fromUrl;
    const sniffed = buffer ? sniffFormat(buffer) : null;
    if (sniffed) return sniffed;
    throw new Error('Could not tell the format of the model: add "format" (' + supportedFormats() + ')');
}

export function supportedFormats() {
    return 'gltf, glb, obj, stl, ply, fbx, dae or 3mf';
}

// The up axis of a model: "y" or "z", from the entry's "up" or the format's default.
export function modelUp(entry, format) {
    if (entry && entry.up !== undefined && entry.up !== null) {
        const up = UP_ALIASES[String(entry.up).trim().toLowerCase()];
        if (up) return up;
        console.warn('Ignoring "up": ' + JSON.stringify(entry.up) + ': use "y" or "z"');
    }
    return (MODEL_FORMATS[format] || MODEL_FORMATS.gltf).up;
}

// Whether a glTF file (a .glb, or the JSON of a .gltf) uses Draco mesh compression, which
// needs the Draco decoder.
export function gltfUsesDraco(buffer) {
    const bytes = bytesOf(buffer);
    let json;
    if (head(bytes, 4) === 'glTF' && bytes.length >= 20) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const length = view.getUint32(12, true);
        json = new TextDecoder().decode(bytes.subarray(20, Math.min(bytes.length, 20 + length)));
    } else {
        json = new TextDecoder().decode(bytes);
    }
    return json.indexOf('KHR_draco_mesh_compression') >= 0;
}

// The material library an OBJ file names on an "mtllib" line, or null.
export function objMaterialLibrary(text) {
    const match = /^[ \t]*mtllib[ \t]+([^\r\n]+?)[ \t]*$/m.exec(text);
    return match ? match[1] : null;
}

// Resolves a file name next to `url` (e.g. a material library next to an OBJ file).
export function siblingUrl(url, name) {
    try {
        return new URL(name, url).href;
    } catch (e) {
        return name;
    }
}
