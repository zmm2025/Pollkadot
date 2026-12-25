// Draws many random frames with the kernel: shapes, outlines, borders and circles at every size, half on the
// screen or far larger than it. None may crash, every working buffer must be left empty, and drawing a frame in parts, as
// the workers do, must give the same picture as drawing it in one go.
//   npm run test:wasm
import { readFileSync } from 'node:fs';
import { startKernel } from '../../site/js/kernel.js';
import { Painter, PAD } from '../../site/js/painter.js';

const file = process.argv[2] ?? new URL('../../site/map.wasm', import.meta.url);
const module = await WebAssembly.compile(readFileSync(file));
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const between = (a, b) => a + (b - a) * rnd();
const pick = list => list[Math.floor(rnd() * list.length)];

// A closed outline of `n` points around (x, y). It goes the same way around in both layouts, so its sign holds.
function outline(n, x, y, rx, ry, whole) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n,
      far = between(0.5, 1);
    out.push(x + rx * far * Math.cos(t), y + ry * far * Math.sin(t));
  }
  return whole ? out.map(Math.round) : out;
}

function randomFrame(refs) {
  const w = Math.floor(between(30, 700)),
    h = Math.floor(between(30, 500)),
    k = Math.exp(between(Math.log(0.2), Math.log(80))),
    count = Math.floor(between(1, 12)),
    // edges on whole numbers, moved by a part no number of bits can hold, are what rounding goes wrong on
    whole = rnd() < 0.5;
  const a = [],
    b = [],
    starts = [0];
  for (let i = 0; i < count; i++) {
    const n = Math.floor(between(3, 40)),
      size = (Math.exp(between(Math.log(0.3), Math.log(4 * w))) / k) * 0.5,
      at = [between(-0.2 * w, 1.2 * w) / k, between(-0.2 * h, 1.2 * h) / k];
    a.push(...outline(n, ...at, size, size * between(0.1, 1), whole));
    b.push(...outline(n, at[0] + between(-20, 20) / k, at[1], size, size * between(0.1, 1), whole));
    starts.push(starts[i] + n);
  }
  const ref = array => {
    refs.push(array);
    return { ref: refs.length };
  };
  const [pa, pb] = [a, b].map(p => ref(Float32Array.from(p))),
    start = ref(Uint32Array.from(starts)),
    each = Uint32Array.from({ length: count + 1 }, (_, i) => i),
    alone = each.slice(0, count),
    colors = Uint32Array.from({ length: count }, () => (0xff000000 | Math.floor(rnd() * 0xffffff)) >>> 0),
    alphas = Float32Array.from({ length: count }, () => pick([1, 1, 0.5, 0])),
    at = pick([0, 1, rnd()]);
  const c = Float32Array.from(
      { length: 3 * count },
      (_, i) => (i < count ? between(0, w) : i < 2 * count ? between(0, h) : Math.exp(between(-2, Math.log(w)))) / k,
    ),
    r = c.slice(2 * count);
  const line = { at, width: pick([0.8, 1.6, 2.6]), slack: 0.05, color: 0xffffffff, alpha: 0.95 };
  const ops = [
    { op: 'shapes', a: pa, b: pb, at, starts: start, rings: start, first: each, sign: new Float32Array(count).fill(1), order: alone, groups: each, color: colors, alpha: alphas, stroke: pick([0, 0.35, 1.05]), seams: rnd() < 0.5 }, // prettier-ignore
    { op: 'lines', a: pa, b: pb, starts: start, list: alone, closed: rnd() < 0.7, ...line },
    { op: 'circles', c: ref(c), color: colors, alpha: alphas },
    { op: 'rings', c: ref(c.slice()), r: ref(r), shown: new Float32Array(count).fill(1), least: 0.4, ...line },
  ];
  const shift = whole ? [between(-3, 3), between(-3, 3)] : [between(-50, 50), between(-50, 50)];
  return {
    w,
    h,
    k: whole ? pick([1, 2, k]) : k,
    x: shift[0],
    y: shift[1],
    bg: 0xff202020,
    ops: ops.filter(() => rnd() < 0.6),
  };
}

const rows = (part, w) => {
  const out = new Uint8Array(4 * w * (part.height - 2 * PAD));
  for (let y = PAD; y < part.height - PAD; y++) {
    const from = 4 * (y * part.width + PAD);
    out.set(part.px.subarray(from, from + 4 * w), 4 * w * (y - PAD));
  }
  return out;
};
const bad = [];
const frames = 3000;
let worst = 0;
let painter = null;
let empty = Buffer.alloc(0);
for (let i = 0; i < frames && bad.length < 10; i++) {
  painter ??= new Painter(await startKernel(module));
  const refs = [],
    frame = randomFrame(refs),
    what = `frame ${i}, ${frame.w} x ${frame.h}, scale ${frame.k.toFixed(2)}: ${frame.ops.map(o => o.op).join(', ')}`;
  refs.forEach((array, j) => painter.hold(j + 1, array));
  try {
    const one = rows(painter.paint(frame, 0, frame.h), frame.w);
    const cut = Math.floor(between(1, frame.h));
    const two = [
      [0, cut],
      [cut, frame.h],
    ].map(([y0, y1]) => rows(painter.paint(frame, y0, y1), frame.w));
    const both = Buffer.concat(two);
    let most = 0;
    for (let j = 0; j < one.length; j++) most = Math.max(most, Math.abs(one[j] - both[j]));
    worst = Math.max(worst, most);
    if (most > 16) bad.push(`${what}: drawn in two parts, a pixel differs by ${most}`);
    for (const [name, b] of Object.entries({ ...painter.buf, rows: painter.rows, lineRows: painter.lineRows })) {
      if (['px', 'mix', 'share', 'votes'].includes(name)) continue;
      const bytes = Buffer.from(b.a.buffer, b.p, b.a.byteLength);
      if (empty.length < bytes.length) empty = Buffer.alloc(bytes.length);
      if (bytes.equals(empty.subarray(0, bytes.length))) continue;
      bad.push(`${what}: something was left in the ${name} buffer`);
      painter = null;
      break;
    }
  } catch (e) {
    bad.push(`${what}: ${e.message}`);
    painter = null;
  }
  if (painter) refs.forEach((_, j) => painter.drop(j + 1));
}

// Shapes far larger than the frame fill it up to its last pixel, and those that end inside it stop there.
painter = new Painter(await startKernel(module));
const [w, h, far] = [200, 100, 900];
for (const seams of [true, false])
  for (const [left, right] of [
    [-far, far],
    [50, far],
    [-far, 50],
    [50, 150],
  ]) {
    painter.hold(1, Float32Array.from([left, -far, left, far, right, far, right, -far]));
    painter.hold(2, Uint32Array.from([0, 4]));
    const [points, start, one] = [{ ref: 1 }, { ref: 2 }, Uint32Array.from([0, 1])];
    const shape = { op: 'shapes', a: points, b: points, at: 0, starts: start, rings: start, first: one, sign: new Float32Array([-1]), order: one.slice(0, 1), groups: one, color: new Uint32Array([0xffffffff]), alpha: new Float32Array([1]), stroke: 0, seams }; // prettier-ignore
    const px = rows(painter.paint({ w, h, k: 1, x: 0, y: 0, bg: 0xff000000, ops: [shape] }, 0, h), w);
    const wrong = [...Array(w * h).keys()].filter(i => px[4 * i] !== (i % w >= left && i % w < right ? 255 : 0));
    if (wrong.length)
      bad.push(`A shape from ${left} to ${right} pixels, seams ${seams}: ${wrong.length} pixels are wrong`);
    painter.drop(1);
    painter.drop(2);
  }
for (const b of bad) console.log(b);
console.log(
  bad.length
    ? 'Random frames: the kernel got some wrong.'
    : `Random frames: ${frames} drawn, all whole. Drawn in two parts, no pixel differs by more than ${worst} of 255.`,
);
if (bad.length) process.exitCode = 1;
