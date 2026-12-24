// Checks the kernel's overlapping circles against the original JavaScript, byte for byte, on the site's own data.
//   npm run test:wasm
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { startKernel } from '../../site/js/kernel.js';
import { blendReference } from './blend-reference.mjs';

const site = new URL('../../site/', import.meta.url);
const D = JSON.parse(gunzipSync(readFileSync(new URL('data/core.bin', site))));
const kernel = await startKernel(await WebAssembly.compile(readFileSync(new URL('map.wasm', site))));
const NC = D.names.length;

// A palette where every step differs from its neighbours, so a wrong step can't hide.
const LUTN = 1024;
const LUT = Uint8ClampedArray.from({ length: 3 * (LUTN + 1) }, (_, i) => (Math.imul(i, 2654435761) >>> 11) & 255);
const NONERGB = [217, 215, 210];
const lut = Uint32Array.from(
  { length: LUTN + 1 },
  (_, i) => LUT[3 * i] | (LUT[3 * i + 1] << 8) | (LUT[3 * i + 2] << 16),
);
const blank = NONERGB[0] | (NONERGB[1] << 8) | (NONERGB[2] << 16);

const fit = Math.min(1280 / (D.bbox[2] - D.bbox[0]), 846 / (D.bbox[3] - D.bbox[1]));
const views = [
  { w: 1280, h: 846, k: fit, ox: 173.479, oy: 98.2207, scale: 1 },
  { w: 780, h: 1536, k: 0.3607, ox: 38.438, oy: 247.828, scale: 2 },
  { w: 390, h: 768, k: 0.3607, ox: 38.438, oy: 247.828, scale: 1 },
  { w: 1280, h: 846, k: fit * 5.3, ox: -2100.7, oy: -1300.2, scale: 1 },
  { w: 333, h: 217, k: fit * 40, ox: -21000.123, oy: -9300.456, scale: 1.5 },
];
let checks = 0,
  failed = 0;
for (const [metric, key] of Object.keys(D.weights)
  .map(k => k.split('|'))
  .filter((_, i) => i % 7 === 0)) {
  const weights = D.weights[metric + '|' + key],
    c = new Float32Array(3 * NC),
    votes = new Float32Array(NC),
    value = new Float64Array(NC),
    none = new Float32Array(NC),
    alpha = new Float64Array(NC);
  for (let i = 0; i < NC; i++) {
    c[i] = D.cent[i][0];
    c[NC + i] = D.cent[i][1];
    c[2 * NC + i] = Math.sqrt((Math.max(0, weights[i]) * D.scales[metric]) / Math.PI);
    votes[i] = (weights[i] * 0.4 + i) % 1e6;
    value[i] = Math.fround(((i * 7919) % 1000) / 999);
    none[i] = i % 37 ? 0 : i % 2 ? 1 : 0.4;
    alpha[i] = i % 11 ? 1 : 0.12;
  }
  for (const v of views) {
    const n = v.w * v.h,
      sums = [0, 1, 2].map(() => kernel.zeros(Float32Array, n)),
      out = kernel.make(Uint32Array, n),
      blocks = [c, votes, value, none, alpha, lut].map(a => kernel.put(a));
    kernel.call('blend_add', ...blocks.slice(0, 5), v.k * v.scale, v.k, v.ox, v.oy, v.scale, ...sums, v.w, v.h, 0);
    kernel.call('blend_pixels', ...sums, blocks[5], blank, out);
    const want = blendReference({ c, votes, value, none, alpha, NC, ...v, LUT, LUTN, NONERGB }),
      got = new Uint8Array(kernel.fn.memory.buffer, out.p, 4 * n);
    let wrong = 0;
    for (let i = 0; i < want.length; i++) if (want[i] !== got[i]) wrong++;
    const left = sums.some(s => s.a.some(x => x !== 0));
    checks++;
    if (wrong || left) {
      failed++;
      console.error(
        `${metric} ${key} at ${v.w}x${v.h}: ${wrong} bytes differ${left ? ', and sums were left behind' : ''}`,
      );
    }
    for (const b of [...sums, out, ...blocks]) kernel.free(b);
  }
}
console.log(`Overlapping circles: ${checks - failed} of ${checks} pictures match the original byte for byte.`);
process.exit(failed ? 1 : 0);
