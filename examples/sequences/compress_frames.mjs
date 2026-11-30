// Compresses the .xyzrgb frames in a folder to Cloudini (.cldn) and removes the originals.
// Uses the same WebAssembly build of Cloudini as the viewer (js/cloudini.js).
//
//   node examples/sequences/compress_frames.mjs <folder> [resolution in meters, default 0.005]

import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

// The vendored build only runs in browsers, so it gets a sandbox that looks like one.
const sandbox = { WebAssembly, console, atob, fetch, URL, TextDecoder, TextEncoder, setTimeout, clearTimeout };
sandbox.window = sandbox.globalThis = sandbox;
vm.createContext(sandbox);
const wasmScript = new URL('../../js/vendor/cloudini/cloudini_wasm_single.js', import.meta.url);
vm.runInContext(readFileSync(wasmScript, 'utf8') + '\nwindow.CloudiniModule = CloudiniModule;', sandbox);
globalThis.CloudiniModule = sandbox.CloudiniModule;
// Imported through an .mjs copy, since Node before 22 would load the .js file as CommonJS.
const moduleCopy = join(mkdtempSync(join(tmpdir(), 'cloudini-')), 'cloudini.mjs');
copyFileSync(new URL('../../js/cloudini.js', import.meta.url), moduleCopy);
const { encodeCloudini, readImmersiveFloats } = await import(pathToFileURL(moduleCopy).href);
rmSync(dirname(moduleCopy), { recursive: true });

const folder = process.argv[2];
const resolution = process.argv[3] ? Number(process.argv[3]) : 0.005;
if (!folder) {
    console.error('Usage: node compress_frames.mjs <folder> [resolution]');
    process.exit(1);
}

let rawBytes = 0;
let packedBytes = 0;
const files = readdirSync(folder).filter((name) => name.endsWith('.xyzrgb')).sort();
for (const name of files) {
    const path = join(folder, name);
    const raw = readFileSync(path);
    const packed = await encodeCloudini(readImmersiveFloats(raw), 'XYZRGB', { resolution });
    writeFileSync(path.replace(/\.xyzrgb$/, '.cldn'), packed);
    unlinkSync(path);
    rawBytes += raw.length;
    packedBytes += packed.length;
}
// Point the folder's scene config at the compressed frames, e.g. after generate_sequences.py --raw.
const scenePath = join(folder, 'scene.json');
if (existsSync(scenePath)) {
    const scene = JSON.parse(readFileSync(scenePath, 'utf8'));
    for (const frame of scene.frames || []) {
        for (const entry of frame.points || []) {
            if (entry.url && entry.url.endsWith('.xyzrgb')) {
                entry.url = entry.url.replace(/\.xyzrgb$/, '.cldn');
                entry.type = 'CLOUDINI';
            }
        }
    }
    writeFileSync(scenePath, JSON.stringify(scene, null, 1) + '\n');
}
const mb = (n) => (n / 1e6).toFixed(1) + ' MB';
console.log(`${basename(folder)}: compressed ${files.length} frames, ${mb(rawBytes)} -> ${mb(packedBytes)}`);
