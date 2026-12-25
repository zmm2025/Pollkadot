// Draws frames in a few workers while the map moves, so the page stays responsive. render.js describes each frame and
// shows the finished picture. Where workers or the kernel don't work, `motionReady` stays false and the canvas does it all.
import { fetchKernel } from './kernel.js';
import { PAD } from './painter.js';

const KEEP = 48e6; // bytes of geometry each worker holds on to between frames
let workers = []; // { port, cost: how long a row took lately, spare: a picture buffer to use again }
let wanted = null, // newest frame waiting for the workers
  current = null, // the frame they are drawing
  serial = 0,
  idle = []; // callbacks for when nothing is being drawn

// Starts the workers. Drawing in more than 4 doesn't get faster, and one core stays free for the page itself.
export async function startMotion() {
  if (typeof Worker === 'undefined') return;
  const module = await fetchKernel();
  if (!module) return;
  const count = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
  const ports = [];
  const start = () => {
    const port = new Worker(new URL('./paint-worker.js', import.meta.url), { type: 'module' });
    ports.push(port);
    return new Promise((done, fail) => {
      port.onmessage = e => (e.data.ready ? done({ port, spare: null }) : fail(new Error(e.data.error)));
      port.onerror = e => fail(e);
      port.postMessage({ module });
    });
  };
  try {
    const all = await Promise.all(Array.from({ length: count }, start));
    all.forEach((w, i) => {
      w.port.onmessage = e => (e.data.error ? stopMotion(e.data.error) : finishPart(i, e.data));
      w.port.onerror = e => stopMotion(e.message);
    });
    workers = all;
  } catch (e) {
    console.warn('Drawing without workers:', e.message);
    for (const port of ports) port.terminate();
  }
}
// Goes back to drawing everything with the canvas.
function stopMotion(why) {
  console.warn('Drawing without workers:', why);
  clearTimeout(patience);
  for (const w of workers) w.port.terminate();
  workers = [];
  held.clear();
  const lost = wanted || current;
  wanted = current = null;
  lost?.failed();
  settle();
}
export const motionReady = () => workers.length > 0;

// ---- geometry the workers keep ----
const ids = new WeakMap(); // array -> its number in the workers
const held = new Map(); // number -> { bytes, used }
let nextId = 1,
  news = { hold: [], drop: [] };
// Refers to a large array that stays the same for many frames: it's sent to the workers once. Never change it afterwards.
export function keep(array) {
  let id = ids.get(array);
  if (!id || !held.has(id)) {
    id = nextId++;
    ids.set(array, id);
    held.set(id, { bytes: array.byteLength, used: serial });
    news.hold.push([id, array]);
  }
  held.get(id).used = serial;
  return { ref: id };
}
function dropOld() {
  let total = 0;
  for (const h of held.values()) total += h.bytes;
  for (const [id, h] of [...held].sort((a, b) => a[1].used - b[1].used)) {
    if (total <= KEEP || h.used >= serial - 1) break;
    total -= h.bytes;
    held.delete(id);
    news.drop.push(id);
  }
}

// ---- frames ----
// Draws a frame when the workers are free. Only the newest one waits; older ones that never started are skipped.
// `shown` gets the finished parts, { image, x, y, clip }: a picture, where its corner goes and which part of it counts.
export function drawMotion(frame, shown, failed) {
  serial++;
  wanted = { frame, shown, failed };
  if (!current) startNext();
}
export function cancelMotion() {
  wanted = null;
  if (current) current.shown = null;
  settle();
}
// Resolves once every requested frame is on screen.
export const motionIdle = () => new Promise(done => (current || wanted ? idle.push(done) : done()));
function settle() {
  if (!current && !wanted) for (const f of idle.splice(0)) f();
}
// Gives up on workers that don't answer: a frame takes a fraction of a second even on a slow phone. It looks twice, since a
// page that was asleep wakes up to a timer that has run out before it hears from the workers.
let patience = 0;
function waitFor(job, again) {
  clearTimeout(patience);
  patience = setTimeout(() => {
    if (current !== job) return;
    if (again) waitFor(job, false);
    else stopMotion('no answer');
  }, 4000);
}
let load = []; // drawing time per 16 rows of the last frame, to hand every worker the same amount of work
function startNext() {
  const job = wanted;
  wanted = null;
  if (!job) return settle();
  const { h } = job.frame,
    n = workers.length,
    strips = Math.ceil(h / 16);
  if (load.length !== strips) load = new Array(strips).fill(1);
  const total = load.reduce((a, b) => a + b, 0);
  const edges = [0];
  let sum = 0;
  for (let i = 0; i < strips && edges.length < n; i++) {
    sum += load[i];
    if (sum >= (total * edges.length) / n) edges.push(Math.min(h, 16 * (i + 1)));
  }
  while (edges.length <= n) edges.push(h);
  if (!(h > 0)) {
    job.shown?.([]);
    return startNext();
  }
  dropOld();
  const { hold, drop } = news;
  news = { hold: [], drop: [] };
  current = Object.assign(job, { n: ++serial, edges, left: n, parts: [] });
  workers.forEach((w, i) => {
    const m = { n: job.n, i, frame: job.frame, y0: edges[i], y1: edges[i + 1], hold, drop, spare: w.spare };
    if (m.y0 >= m.y1) {
      m.frame = null;
      current.left--;
    }
    w.port.postMessage(m, m.spare ? [m.spare] : []);
    w.spare = null;
  });
  waitFor(current, true);
}
function finishPart(i, m) {
  const job = current;
  if (!job || m.n !== job.n) return;
  const y0 = job.edges[i],
    y1 = job.edges[i + 1];
  job.parts.push({ px: m.px, width: m.width, height: m.height, y0, y1, ms: m.ms, worker: i });
  for (let s = y0 / 16; s < y1 / 16; s++) load[s] = 0.5 * load[s] + (0.5 * m.ms) / ((y1 - y0) / 16);
  if (--job.left) return;
  current = null;
  clearTimeout(patience);
  if (job.shown) {
    const pad = job.frame.raw ? 0 : PAD;
    job.shown(
      job.parts.map(p => ({ image: new ImageData(p.px, p.width, p.height), x: -pad, y: p.y0 - pad, clip: [pad, pad, job.frame.w, p.y1 - p.y0] })), // prettier-ignore
    );
  }
  for (const p of job.parts) workers[p.worker].spare = p.px.buffer;
  startNext();
}
