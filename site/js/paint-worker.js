// A worker that draws rows of map frames, so the page stays free. motion.js runs a few of these side by side.
import { startKernel } from './kernel.js';
import { Painter } from './painter.js';

let painter = null;
self.onmessage = ({ data }) => handle(data).catch(e => postMessage({ error: String(e.message || e) }));
async function handle(m) {
  if (m.module) {
    painter = new Painter(await startKernel(m.module));
    postMessage({ ready: true });
    return;
  }
  for (const [id, array] of m.hold) painter.hold(id, array);
  for (const id of m.drop) painter.drop(id);
  if (!m.frame) return;
  const t0 = performance.now(),
    { px, width, height } = painter.paint(m.frame, m.y0, m.y1),
    out = m.spare?.byteLength === px.length ? new Uint8ClampedArray(m.spare) : new Uint8ClampedArray(px.length);
  out.set(px);
  postMessage({ n: m.n, i: m.i, px: out, width, height, ms: performance.now() - t0 }, [out.buffer]);
}
