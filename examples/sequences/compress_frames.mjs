// Compresses the .xyzrgb frames in a folder to Cloudini (.cldn) and removes the originals.
// Uses the same WebAssembly build of Cloudini as the viewer (js/cloudini.js).
//
//   node examples/sequences/compress_frames.mjs <folder> [resolution in meters, default 0.005]

import { readdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import vm from 'node:vm';

// The vendored build only runs in browsers, so it gets a sandbox that looks like one.
const sandbox = { WebAssembly, console, atob, fetch, URL, TextDecoder, TextEncoder, setTimeout, clearTimeout };
sandbox.window = sandbox.globalThis = sandbox;
vm.createContext(sandbox);
const wasmScript = new URL('../../js/vendor/cloudini/cloudini_wasm_single.js', import.meta.url);
vm.runInContext(readFileSync(wasmScript, 'utf8') + '\nwindow.CloudiniModule = CloudiniModule;', sandbox);
globalThis.CloudiniModule = sandbox.CloudiniModule;
const { encodeCloudini, readImmersiveFloats } = await import('../../js/cloudini.js');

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
const mb = (n) => (n / 1e6).toFixed(1) + ' MB';
console.log(`${basename(folder)}: compressed ${files.length} frames, ${mb(rawBytes)} -> ${mb(packedBytes)}`);
