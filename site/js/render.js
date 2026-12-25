// Canvas rendering: fills, borders, rings, path caches and the pan/zoom bitmap.
import {
  countyRing,
  D,
  NC,
  NS,
  ringPt,
  ringStart,
  shared,
  stAllArcs,
  stArcs,
  stCent,
  stMembers,
  stRep,
} from './data.js';
import { colorOf, dark, LUT, LUTN, NONERGB, packed, packedColor } from './color.js';
import { app, scene, st, unitOf } from './state.js';
import { cancelMotion, drawMotion, keep, motionReady } from './motion.js';

// ================= drawing =================
export const cv = document.getElementById('map'); // the visible map canvas
// Scenes are painted into an offscreen buffer (bcv), then copied to the visible canvas with the selection on top.
const mctx = cv.getContext('2d');
export let bcv = document.createElement('canvas');
let spare = document.createElement('canvas'); // the next still picture is painted here, then swapped with bcv (see settle)
let ctx = bcv.getContext('2d'); // current drawing target; temporarily swapped by settle, buildExtent and drawSel
// Sizes the map canvases to their element and refits the map, then redraws it.
export function resizeMap() {
  const r = cv.getBoundingClientRect();
  app.DPR = Math.min(2, window.devicePixelRatio || 1);
  app.W = r.width;
  app.H = r.height;
  cv.width = bcv.width = spare.width = Math.round(app.W * app.DPR);
  cv.height = bcv.height = spare.height = Math.round(app.H * app.DPR);
  app.baseK = fitBox(D.bbox).k;
  app.fit = fitBox(app.box || D.bbox);
  drawStill(); // right away, since resizing cleared the canvas
}
// The transform that fits map-space box b ([x0, y0, x1, y1]) into the stage.
export function fitBox(b) {
  const r = cv.getBoundingClientRect();
  // Fit the box into the stage without touching the overlays: the chip row on top, the legend (bottom right) and zoom buttons (bottom left,
  // hidden on phones, where the legend is full width). Try the ways the box can clear both bottom overlays and keep the largest fit.
  const bw = b[2] - b[0],
    bh = b[3] - b[1],
    pad = 8,
    g = 6,
    top = Math.max(pad, document.getElementById('chips').getBoundingClientRect().bottom - r.top + 2);
  const lg = document.getElementById('legcard').getBoundingClientRect(),
    zb = document.querySelector('.zoombtns').getBoundingClientRect();
  const L = { w: r.right - lg.left + g, h: r.bottom - lg.top + g },
    Z = zb.width ? { w: zb.right - r.left + g, h: r.bottom - zb.top + g } : { w: pad, h: pad }; // zoom buttons are hidden on phones
  const { W, H } = app;
  let best = null;
  for (const [x0, x1, y1] of [
    [pad, W - pad, H - Math.max(L.h, Z.h)],
    [Z.w, W - L.w, H - pad],
    [pad, W - L.w, H - Z.h],
    [Z.w, W - pad, H - L.h],
  ]) {
    const w = x1 - x0,
      h = y1 - top;
    if (w <= 0 || h <= 0) continue;
    const k = Math.min(w / bw, h / bh);
    if (!best || k > best.k) best = { k, x: x0 + (w - bw * k) / 2 - b[0] * k, y: top + (h - bh * k) / 2 - b[1] * k };
  }
  if (!best) {
    const k = Math.max(1e-6, Math.min((W - 2 * pad) / bw, (H - 2 * pad) / bh));
    best = { k, x: (W - bw * k) / 2 - b[0] * k, y: (H - bh * k) / 2 - b[1] * k };
  }
  return best;
}
const T = () => {
  const k = app.fit.k * app.view.k;
  return { k, ox: app.fit.x * app.view.k + app.view.x, oy: app.fit.y * app.view.k + app.view.y };
};
function dispT(i) {
  const t = scene.colT[i];
  return scene.winnerness > 0 ? t + ((t > 0.5 ? 1 : t < 0.5 ? 0 : 0.5) - t) * scene.winnerness : t;
}
// Opacity of county i: dimmed outside the curve selection, hidden outside the chosen state.
export const hf = i => (app.hl ? app.hl[unitOf(i)] : 1) * (scene.vis ? scene.vis[i] : 1);
let img = null,
  accR = null,
  accV = null,
  accN = null;
function mixCircles(c, RS) {
  // Pixel colour = OKLab(Σ R-weight / Σ vote-weight) over all circles covering the pixel; each circle's weight is its
  // two-party votes per unit of circle area (its colour value is its share, or 0/1 in Winner mode).
  const { k, ox, oy } = T();
  const w = Math.round(app.W * RS),
    h = Math.round(app.H * RS),
    s = k * RS;
  const DPR_ = RS;
  if (!img || img.width !== w || img.height !== h) {
    img = ctx.createImageData(w, h);
    accR = new Float32Array(w * h);
    accV = new Float32Array(w * h);
    accN = new Float32Array(w * h);
  } else {
    accR.fill(0);
    accV.fill(0);
    accN.fill(0);
  }
  const data = img.data;
  data.fill(0);
  for (let i = 0; i < NC; i++) {
    const r = c[2 * NC + i] * s;
    if (r < 0.05) continue;
    const cx = (c[i] * k + ox) * DPR_,
      cy = (c[NC + i] * k + oy) * DPR_;
    const y0 = Math.max(0, Math.floor(cy - r - 1)),
      y1 = Math.min(h - 1, Math.ceil(cy + r + 1));
    if (y0 > y1 || cx + r < 0 || cx - r > w) continue;
    const hh = hf(i);
    if (hh <= 0.001) continue;
    const dens = scene.colV[i] / (Math.PI * r * r),
      rd = dens * dispT(i),
      nn = scene.colN[i];
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - cy;
      const half = Math.sqrt(Math.max(0, (r + 1) * (r + 1) - dy * dy));
      const x0 = Math.max(0, Math.floor(cx - half)),
        x1 = Math.min(w - 1, Math.ceil(cx + half));
      let o = y * w + x0;
      for (let x = x0; x <= x1; x++, o++) {
        const dx = x + 0.5 - cx;
        const a = Math.min(1, Math.max(0, r - Math.sqrt(dx * dx + dy * dy) + 0.5));
        if (a <= 0) continue;
        if (nn < 1) {
          const q = a * hh * (1 - nn);
          accV[o] += q * dens;
          accR[o] += q * rd;
        }
        accN[o] = Math.min(1, accN[o] + a * hh);
      }
    }
  }
  for (let o = 0; o < w * h; o++) {
    const cov = accN[o];
    if (cov <= 0) continue;
    const p = 4 * o;
    if (accV[o] > 0) {
      const li = 3 * Math.round((accR[o] / accV[o]) * LUTN);
      data[p] = LUT[li];
      data[p + 1] = LUT[li + 1];
      data[p + 2] = LUT[li + 2];
    } else {
      data[p] = NONERGB[0];
      data[p + 1] = NONERGB[1];
      data[p + 2] = NONERGB[2];
    }
    data[p + 3] = Math.round(255 * cov);
  }
  return { w, h, parts: [{ image: img, x: 0, y: 0, clip: [0, 0, w, h] }] };
}
// Has the workers do what mixCircles does. They give the same bytes.
function mixInWorkers(c, RS, t, done, failed) {
  const w = Math.round(app.W * RS),
    h = Math.round(app.H * RS);
  drawMotion({ w, h, ...t, scale: RS, raw: mixOp(c) }, parts => done({ w, h, parts }), failed);
}
// full resolution during shape transitions (a low-res pass reads as blur that snaps sharp at the end); reduced only while panning/zooming
const mixScale = () => (app.interacting && !scene.moving ? Math.min(1, app.DPR) : app.DPR);
let mixed = null; // scratch canvas for the mixed circles
function drawCirclesBlended({ w, h, parts }) {
  // composite over whatever is already drawn (e.g. state borders) via a scratch canvas
  if (!mixed) mixed = document.createElement('canvas');
  if (mixed.width !== w || mixed.height !== h) {
    mixed.width = w;
    mixed.height = h;
  }
  for (const { image, x, y, clip } of parts) mixed.getContext('2d').putImageData(image, x, y, ...clip);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(mixed, 0, 0, w, h, 0, 0, bcv.width, bcv.height);
}
function drawCirclesFlat(c) {
  const { k } = T();
  for (let i = 0; i < NC; i++) {
    const r = c[2 * NC + i];
    if (r * k < 0.05 || hf(i) <= 0.001) continue;
    ctx.globalAlpha = hf(i);
    ctx.beginPath();
    ctx.arc(c[i], c[NC + i], r, 0, 2 * Math.PI);
    ctx.fillStyle = colorOf(dispT(i), scene.colN[i]);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}
function tracePath(pos, i) {
  for (const r of countyRing[i]) {
    const s = ringStart[r],
      e = ringStart[r + 1];
    ctx.moveTo(pos[2 * s], pos[2 * s + 1]);
    for (let k = s + 1; k < e; k++) ctx.lineTo(pos[2 * k], pos[2 * k + 1]);
    ctx.closePath();
  }
}
function arcsPath(pos, list, P = null) {
  const t = P || ctx;
  for (const a of list) {
    const s = D.arcOff[a],
      e = D.arcOff[a + 1];
    t.moveTo(pos[2 * s], pos[2 * s + 1]);
    for (let i = s + 1; i < e; i++) t.lineTo(pos[2 * i], pos[2 * i + 1]);
  }
}
function strokeArcs(pos, list) {
  ctx.beginPath();
  arcsPath(pos, list);
  ctx.stroke();
}
function whiteLine(k, w) {
  ctx.strokeStyle = 'rgba(255,255,255,.95)';
  ctx.lineWidth = w / k;
  ctx.lineJoin = 'round';
}
function noShadow() {
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
}
// Working out what to draw takes long, so that part is written as generators that yield between short steps. `run` does it
// all at once, and `settle` spreads it out so the page stays responsive. Only when spread out may they yield a promise, to
// get back what it gives. The drawing itself has to happen in one go: browsers finish what a canvas holds after every task,
// and edges drawn before and after that don't blend the same way.
function run(steps) {
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
  }
}
// One path with the rings of every county that isn't skipped. Points closer than `tol` to the last one kept are dropped.
function* countiesPath(E2, skip, tol) {
  const P = new Path2D();
  for (let i = 0; i < NC; i++) {
    if (i % 64 === 63) yield;
    if (skip(i)) continue;
    // Chrome measures the whole path on every closePath, so closing thousands of rings in one path freezes the page.
    // Each county is closed in a path of its own instead; the result is the same.
    const Q = new Path2D();
    for (const r of countyRing[i]) {
      const s = ringStart[r],
        e = ringStart[r + 1];
      let lx = E2[2 * s],
        ly = E2[2 * s + 1];
      Q.moveTo(lx, ly);
      for (let k = s + 1; k < e; k++) {
        const x = E2[2 * k],
          y = E2[2 * k + 1];
        if (Math.abs(x - lx) + Math.abs(y - ly) < tol) continue;
        Q.lineTo(x, y);
        lx = x;
        ly = y;
      }
      Q.closePath();
    }
    P.addPath(Q);
  }
  return P;
}
const expandedPath = (E2, skip) => countiesPath(E2, skip, 0);
const OTOL = 0.3; // map units (~0.4 px at full view): outlines are guides, so tiny wiggles are dropped
const decimatedPath = (E2, skip) => countiesPath(E2, skip, OTOL);
// Lines for both the canvas and the workers: the points, where each line starts, and the numbers of all lines.
const lineSet = (pts, start) => ({
  pts,
  start,
  at: Float32Array.from(pts),
  all: Uint32Array.from(start.slice(1).keys()),
});
// Every state's real shape in outline o, sized for its share and centred on its spot in the cartogram, as lines:
// { pts: [x, y, ...], start: first point of each line, and one past the last }, and see lineSet.
function stateOutlines(o) {
  if (o.lines && o.linesHl === app.hl) return o.lines;
  const pts = [],
    start = [],
    cent = scene.dispL.cent,
    g = shared.geo;
  let Atot = 0;
  for (let i = 0; i < NC; i++) Atot += cent.county[3 * i + 2];
  for (let s = 0; s < NS; s++) {
    if (app.hl && app.hl[s] < 0.5) continue;
    let ga = 0;
    for (const i of stMembers[s]) ga += D.area[i];
    const f = Math.sqrt((o.share[s] * Atot) / ga);
    if (!(f > 0)) continue;
    const cx = cent.state[3 * s],
      cy = cent.state[3 * s + 1],
      gx = stCent[s][0],
      gy = stCent[s][1];
    for (const a of stArcs[s]) {
      const p = D.arcOff[a],
        e = D.arcOff[a + 1];
      let lx = cx + (g[2 * p] - gx) * f,
        ly = cy + (g[2 * p + 1] - gy) * f;
      start.push(pts.length / 2);
      pts.push(lx, ly);
      for (let q = p + 1; q < e; q++) {
        const x = cx + (g[2 * q] - gx) * f,
          y = cy + (g[2 * q + 1] - gy) * f;
        if (q < e - 1 && Math.abs(x - lx) + Math.abs(y - ly) < OTOL) continue;
        pts.push(x, y);
        lx = x;
        ly = y;
      }
    }
  }
  start.push(pts.length / 2);
  o.linesHl = app.hl;
  return (o.lines = lineSet(pts, start));
}
// Every county outline in o without the wiggles decimatedPath drops, in the same form.
function countyOutlines(o) {
  if (o.lines) return o.lines;
  const pts = [],
    start = [];
  for (let r = 0; r + 1 < ringStart.length; r++) {
    start.push(pts.length / 2);
    let lx = Infinity,
      ly = Infinity;
    for (let k = ringStart[r]; k < ringStart[r + 1]; k++) {
      const x = o.E[2 * k],
        y = o.E[2 * k + 1];
      if (Math.abs(x - lx) + Math.abs(y - ly) < OTOL) continue;
      pts.push(x, y);
      lx = x;
      ly = y;
    }
  }
  start.push(pts.length / 2);
  return (o.lines = lineSet(pts, start));
}
function* outlinePath(o) {
  // cached per outline object (static shapes)
  const { hl } = app,
    { vis } = scene;
  if (o.path && o.pathHl === hl && o.pathVis === vis) return o.path;
  let P;
  if (o.gran === 'state') {
    P = new Path2D();
    const { pts, start } = stateOutlines(o);
    for (let i = 0; i + 1 < start.length; i++) {
      P.moveTo(pts[2 * start[i]], pts[2 * start[i] + 1]);
      for (let q = start[i] + 1; q < start[i + 1]; q++) P.lineTo(pts[2 * q], pts[2 * q + 1]);
    }
  } else P = yield* decimatedPath(o.E, i => hf(i) < 0.5);
  if (hl !== app.hl || vis !== scene.vis) return P; // changed halfway: a new picture is on its way, so don't keep this one
  o.path = P;
  o.pathHl = hl;
  o.pathVis = vis;
  return P;
}
// ---- static path caches (map coordinates; reused across pan/zoom frames) ----
const SC = {};
const kept = []; // { pos, paths } of the last few layouts shown, newest last
// Every county's outline as a path of its own.
function* countyPaths(pos) {
  let c = kept.find(k => k.pos === pos);
  if (!c) {
    kept.push((c = { pos, paths: [] }));
    if (kept.length > 3) kept.shift();
  }
  while (c.paths.length < NC) {
    const P = new Path2D();
    for (const r of countyRing[c.paths.length]) {
      const s = ringStart[r],
        e = ringStart[r + 1];
      P.moveTo(pos[2 * s], pos[2 * s + 1]);
      for (let q = s + 1; q < e; q++) P.lineTo(pos[2 * q], pos[2 * q + 1]);
      P.closePath();
    }
    if (c.paths.push(P) % 32 === 0) yield;
  }
  return c.paths;
}
function* groupPaths(kind) {
  // one Path2D per (colour, alpha) for the current shapes: ~hundreds of fills instead of 3,142
  const key = kind + '|' + app.colorVer,
    { disp } = scene;
  if (SC.groups && SC.groups.key === key && SC.groups.disp === disp) return SC.groups.list;
  const m = new Map(),
    paths = kind === 'circ' ? null : yield* countyPaths(disp.pos);
  for (let i = 0; i < NC; i++) {
    if (i % 128 === 127) yield;
    if (kind === 'circ' && !(disp.c[2 * NC + i] > 0)) continue;
    const a = hf(i);
    if (a <= 0.001) continue;
    const col = colorOf(dispT(i), scene.colN[i]),
      gk = col + '|' + a;
    let g = m.get(gk);
    if (!g) {
      g = { col, a, P: new Path2D() };
      m.set(gk, g);
    }
    if (kind === 'circ') {
      const { c } = disp,
        r = c[2 * NC + i];
      g.P.moveTo(c[i] + r, c[NC + i]);
      g.P.arc(c[i], c[NC + i], r, 0, 2 * Math.PI);
    } else g.P.addPath(paths[i]);
  }
  const list = [...m.values()];
  SC.groups = { key, disp, list };
  return list;
}
function cachedArcs(name, pos, list) {
  const c = SC[name];
  if (c && c.pos === pos) return c.P;
  const P = new Path2D();
  arcsPath(pos, list, P);
  SC[name] = { pos, P };
  return P;
}
function ringPath() {
  if (SC.ring && SC.ring.r === scene.ringC && SC.ring.disp === scene.disp && SC.ring.v === app.colorVer)
    return SC.ring.P;
  const P = new Path2D(),
    c = scene.disp.c,
    thr = 0;
  for (let i = 0; i < NC; i++) {
    const r = scene.ringC[i];
    if (!(r > 0) || hf(i) < 0.5) continue;
    P.moveTo(c[i] + r, c[NC + i]);
    P.arc(c[i], c[NC + i], r, 0, 2 * Math.PI);
  }
  SC.ring = { r: scene.ringC, disp: scene.disp, v: app.colorVer, P };
  return P;
}
let interactTimer = null;
export function markInteracting() {
  app.interacting = true;
  clearTimeout(interactTimer);
  interactTimer = setTimeout(() => {
    app.interacting = false;
    if (!scene.disp) return;
    if (motionReady()) {
      if (!scene.moving) settle();
    } else if (!scene.settled || inMotion || scene.disp.type === 'shape' || scene.disp.overlap > 0.001) requestDraw();
  }, 160);
}
// ---- contiguous: whole-map bitmap used while panning/zooming (always complete and exactly aligned) ----
const EXT = { canvas: null, key: null, S: 1, x0: 0, y0: 0 };
export let extTimer = null;
function extKey() {
  return [scene.disp, app.colorVer, st.gran, dark, app.box]
    .map(v => (typeof v === 'object' && v ? v.__id || (v.__id = Math.random()) : v))
    .join('|');
}
function buildExtent() {
  if (!scene.disp || scene.disp.type !== 'shape' || scene.moving) return;
  const key = extKey();
  if (EXT.key === key) return;
  const b = app.box || D.bbox,
    maxDim = Math.min(4096, innerWidth < 700 ? 2600 : 4096),
    bw = b[2] - b[0],
    bh = b[3] - b[1];
  const S = Math.min(maxDim / bw, maxDim / bh);
  if (!EXT.canvas) EXT.canvas = document.createElement('canvas');
  const c = EXT.canvas;
  c.width = Math.ceil(bw * S);
  c.height = Math.ceil(bh * S);
  const saved = ctx;
  ctx = c.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.setTransform(S, 0, 0, S, -b[0] * S, -b[1] * S);
  const k = app.fit.k * Math.max(1, app.view.k);
  paintScene(k, 'fills', run(gather(k, 'fills')));
  ctx = saved;
  Object.assign(EXT, { key, S, x0: b[0], y0: b[1] });
}
function scheduleExtent() {
  clearTimeout(extTimer);
  extTimer = setTimeout(buildExtent, 60);
}
// Whether the bitmap can stand in for the fills right now.
const extentFits = () => scene.disp.type === 'shape' && !scene.moving && app.interacting && EXT.key === extKey();
// The same for the paths of packed circles.
const circlesFit = () => {
  const { disp, moving } = scene;
  if (disp.type !== 'circ' || disp.overlap > 0.001 || moving || !app.interacting) return false;
  return !!SC.groups && SC.groups.disp === disp && SC.groups.key === 'circ|' + app.colorVer;
};
export const renderBase = () => run(paintBase());
function* paintBase(spread) {
  const t = T(),
    { k, ox, oy } = t,
    fromExtent = extentFits(),
    part = fromExtent ? 'lines' : 'all',
    ready = yield* gather(k, part, spread);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, bcv.width, bcv.height);
  if (fromExtent) {
    ctx.imageSmoothingEnabled = true;
    ctx.setTransform(
      (k * app.DPR) / EXT.S,
      0,
      0,
      (k * app.DPR) / EXT.S,
      (EXT.x0 * k + ox) * app.DPR,
      (EXT.y0 * k + oy) * app.DPR,
    );
    ctx.drawImage(EXT.canvas, 0, 0);
  }
  ctx.setTransform(app.DPR * k, 0, 0, app.DPR * k, app.DPR * ox, app.DPR * oy);
  paintScene(k, part, ready, t);
  if (scene.disp.type === 'shape' && !scene.moving && !app.interacting) scheduleExtent();
}
// States whose counties are showing, each with its opacity, or null when the whole country shows.
function visibleStates() {
  if (!scene.vis) return null;
  const out = [];
  for (let s = 0; s < NS; s++) {
    const a = scene.vis[stMembers[s][0]];
    if (a > 0.01) out.push([s, a]);
  }
  return out;
}
// Strokes the arcs in `all`, or with the view limited to some states (vs), each visible state's own arcs at its opacity.
const lineLists = (name, all, perState, vs) => (vs ? vs.map(([s, a]) => [perState[s], a, name + s]) : [[all, 1, name]]);
function* cacheLines(name, pos, all, perState, vs) {
  for (const [list, , key] of lineLists(name, all, perState, vs)) {
    cachedArcs(key, pos, list);
    yield;
  }
}
function strokeLines(name, pos, all, perState, alpha, still, vs) {
  for (const [list, a, key] of lineLists(name, all, perState, vs)) {
    ctx.globalAlpha = alpha * a;
    if (still) ctx.stroke(cachedArcs(key, pos, list));
    else strokeArcs(pos, list);
  }
}
// Zoomed in this far, the borders between counties show.
const countyLines = z => z > 2.5 && st.gran === 'county';
// Everything paintScene needs that takes long to work out: { groups, mix, outline }. `mix` is for circles already mixed.
function* gather(k, part, spread, mix) {
  const ready = {},
    { disp } = scene,
    circles = disp.type === 'circ',
    still = !scene.moving;
  if (part === 'lines') {
  } else if (circles && disp.overlap > 0.001)
    ready.mix =
      mix ||
      (spread && motionReady() && (yield new Promise((...on) => mixInWorkers(disp.c, app.DPR, T(), ...on)))) ||
      mixCircles(disp.c, mixScale());
  else if (still) ready.groups = yield* groupPaths(circles ? 'circ' : 'shape');
  if (part === 'fills') return ready;
  if (still && scene.lineShared && scene.lineAlpha > 0.01) {
    const vs = visibleStates();
    yield* cacheLines('stL', scene.lineShared, D.stateArcs, stArcs, vs);
    if (countyLines(k / app.baseK)) yield* cacheLines('allL', scene.lineShared, D.allArcs, stAllArcs, vs);
  }
  if (scene.ringAlpha > 0.01) {
    const hidden = i => hf(i) < 0.5;
    if (scene.ringE) ready.outline = yield* expandedPath(scene.ringE, hidden);
    else if (scene.outl && !circles && scene.dispL && scene.dispL.type === 'shape')
      ready.outline =
        scene.moving && scene.outl.gran === 'county'
          ? yield* expandedPath(scene.outl.E, hidden)
          : yield* outlinePath(scene.outl);
  }
  return ready;
}
function paintScene(k, part, ready, t = T()) {
  const F = part !== 'lines',
    LN = part !== 'fills';
  // optional geographic state borders under circles
  const bA = st.borders ? 1 - scene.lineAlpha : 0,
    vs = visibleStates(),
    z = k / app.baseK; // zoom relative to the whole-country view
  if (LN && bA > 0.01) {
    ctx.strokeStyle = dark ? 'rgba(255,255,255,.55)' : 'rgba(0,0,0,.5)';
    ctx.lineWidth = (1.3 * Math.min(1.6, Math.sqrt(z))) / k;
    ctx.lineJoin = 'round';
    strokeLines('geoB', shared.geo, D.stateArcs, stArcs, bA, true, vs);
    ctx.globalAlpha = 1;
  }
  if (!F) {
  } else if (scene.disp.type === 'circ' && scene.disp.overlap > 0.001) {
    drawCirclesBlended(ready.mix);
    ctx.setTransform(app.DPR * t.k, 0, 0, app.DPR * t.k, app.DPR * t.ox, app.DPR * t.oy);
  } else if (scene.disp.type === 'circ') {
    if (scene.moving) drawCirclesFlat(scene.disp.c);
    else
      for (const g of ready.groups) {
        ctx.globalAlpha = g.a;
        ctx.fillStyle = g.col;
        ctx.fill(g.P);
      }
    ctx.globalAlpha = 1;
  } else {
    // the hairline stroke hides seams between touching contiguous shapes; fade it out as shapes become circles so the last frame matches the true arcs
    const sw = scene.moving ? scene.lineAlpha : 1;
    ctx.lineWidth = (0.35 * sw) / k;
    ctx.lineJoin = 'round';
    if (!scene.moving) {
      for (const g of ready.groups) {
        ctx.globalAlpha = g.a;
        ctx.fillStyle = ctx.strokeStyle = g.col;
        ctx.fill(g.P);
        ctx.stroke(g.P);
      }
    } else
      for (let i = 0; i < NC; i++) {
        if (hf(i) <= 0.001) continue;
        ctx.globalAlpha = hf(i);
        const s = colorOf(dispT(i), scene.colN[i]);
        ctx.fillStyle = s;
        ctx.strokeStyle = s;
        ctx.beginPath();
        tracePath(scene.disp.pos, i);
        ctx.fill();
        if (sw > 0.01) ctx.stroke();
      }
    ctx.globalAlpha = 1;
  }
  if (LN && scene.lineShared && scene.lineAlpha > 0.01) {
    ctx.lineJoin = 'round';
    const still = !scene.moving;
    if (countyLines(z)) {
      ctx.strokeStyle = dark ? 'rgba(0,0,0,.35)' : 'rgba(255,255,255,.45)';
      ctx.lineWidth = 0.5 / k;
      strokeLines('allL', scene.lineShared, D.allArcs, stAllArcs, scene.lineAlpha, still, vs);
    }
    ctx.strokeStyle = dark ? 'rgba(20,20,22,.95)' : 'rgba(255,255,255,.95)';
    ctx.lineWidth = (1.3 * Math.min(2, Math.sqrt(z))) / k;
    strokeLines('stL', scene.lineShared, D.stateArcs, stArcs, scene.lineAlpha, still, vs);
    ctx.globalAlpha = 1;
  }
  // comparison lines (white)
  if (LN && scene.ringAlpha > 0.01) {
    ctx.globalAlpha = scene.ringAlpha;
    if (scene.ringE) {
      whiteLine(k, 0.9);
      ctx.stroke(ready.outline);
    } else if (scene.outl && scene.disp.type === 'shape' && scene.dispL && scene.dispL.type === 'shape') {
      whiteLine(k, scene.outl.gran === 'state' ? 1.3 : 0.8);
      ctx.stroke(ready.outline);
    } else if (scene.ringC && scene.disp.type === 'circ') {
      whiteLine(k, 0.9);
      if (scene.moving) {
        ctx.beginPath();
        const c = scene.disp.c;
        for (let i = 0; i < NC; i++) {
          const r = scene.ringC[i];
          if (r * k < 0.6 || hf(i) < 0.5) continue;
          ctx.moveTo(c[i] + r, c[NC + i]);
          ctx.arc(c[i], c[NC + i], r, 0, 2 * Math.PI);
        }
        ctx.stroke();
      } else ctx.stroke(ringPath());
    }
    noShadow();
    ctx.globalAlpha = 1;
  }
}
let drawPending = false;
export function requestDraw() {
  if (drawPending) return;
  drawPending = true;
  requestAnimationFrame(() => {
    drawPending = false;
    draw();
  });
}
export function draw() {
  document.getElementById('zout').disabled = app.view.k <= 1;
  if (!scene.disp) return;
  if (!motionReady()) return drawStill();
  const t = T();
  settling++;
  scene.settled = false;
  if (extentFits() || circlesFit()) {
    // moving what's there around is less work than drawing the map again, even for the workers
    cancelMotion();
    inMotion = null;
    renderBase();
    return drawOverlay();
  }
  const { disp } = scene;
  if (disp.type === 'circ' && disp.overlap > 0.001 && app.interacting && !scene.moving) {
    mixInWorkers(disp.c, mixScale(), t, mix => showMix(mix, t, disp), draw);
    return;
  }
  // the outline of what's selected, where this frame has it
  if (scene.moving && app.sel >= 0) Object.assign(t, { sel: app.sel, path: selPath(t.k) });
  drawMotion(describeFrame(t), parts => showFrame(parts, t), draw);
  if (!scene.moving && !app.interacting) settle();
}
// Shows overlapping circles that the workers mixed while the visitor drags or zooms, with the lines drawn by the canvas.
function showMix(mix, t, disp) {
  if (disp !== scene.disp || scene.moving) return; // there's a newer frame on its way
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, bcv.width, bcv.height);
  ctx.setTransform(app.DPR * t.k, 0, 0, app.DPR * t.k, app.DPR * t.ox, app.DPR * t.oy);
  paintScene(t.k, 'all', run(gather(t.k, 'all', false, mix)), t);
  inMotion = t;
  drawOverlay();
}
// Draws the current state with the canvas, before returning.
function drawStill() {
  if (!scene.disp) return;
  settling++;
  renderBase();
  showStill();
}
function showStill() {
  cancelMotion();
  inMotion = null;
  scene.settled = true;
  drawOverlay();
}
// Replaces the workers' picture of a map that stopped moving with the canvas's own, which takes so long to work out that
// it's spread over many short steps. Anything that changes the picture meanwhile starts it over.
let settling = 0; // goes up whenever a still picture in the making is out of date
function settle() {
  const mine = ++settling,
    { disp } = scene;
  let steps = null;
  const go = answer => {
    if (mine !== settling || disp !== scene.disp) return; // whatever changed it draws the map again
    const from = performance.now(),
      was = ctx;
    let step;
    ctx = spare.getContext('2d');
    try {
      if (!steps) {
        ctx.globalAlpha = 1;
        steps = paintBase(true);
      }
      do {
        step = steps.next(answer);
        answer = undefined;
      } while (!step.done && !step.value && performance.now() - from < 5);
    } finally {
      ctx = was;
    }
    if (step.value) return void step.value.then(go, () => go(null));
    if (!step.done) return void setTimeout(go);
    [bcv, spare] = [spare, bcv];
    ctx = bcv.getContext('2d');
    showStill();
  };
  setTimeout(go, 40);
}
export function drawOverlay() {
  mctx.setTransform(1, 0, 0, 1, 0, 0);
  mctx.clearRect(0, 0, cv.width, cv.height);
  mctx.drawImage(bcv, 0, 0);
  drawSel(inMotion || T());
}
// Adds the outline of the selected county or state to the current path.
function traceSel(k) {
  if (scene.disp.type === 'circ') {
    const c = scene.disp.c;
    const i = st.gran === 'state' ? stRep[app.sel] : app.sel;
    ctx.arc(c[i], c[NC + i], Math.max(c[2 * NC + i], 1.5 / k), 0, 2 * Math.PI);
  } else if (st.gran === 'state' && scene.lineShared) arcsPath(scene.lineShared, stArcs[app.sel]);
  else tracePath(scene.disp.pos, app.sel);
}
function selPath(k) {
  const saved = ctx;
  ctx = new Path2D();
  traceSel(k);
  const path = ctx;
  ctx = saved;
  return path;
}
function drawSel({ k, ox, oy, sel, path }) {
  if (app.sel < 0 || !scene.disp) return;
  const saved = ctx;
  ctx = mctx;
  ctx.setTransform(app.DPR * k, 0, 0, app.DPR * k, app.DPR * ox, app.DPR * oy);
  ctx.beginPath();
  if (sel !== app.sel) traceSel(k);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2.2 / k;
  ctx.shadowColor = 'rgba(0,0,0,.55)';
  ctx.shadowBlur = 3 * app.DPR;
  if (sel === app.sel) ctx.stroke(path);
  else ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
  ctx = saved;
}

// ================= frames in motion =================
// While the map moves, the paint workers draw it from a description of the frame (see painter.js). What they draw matches
// paintScene to within the small differences that browsers have among themselves; the still map is always drawn here.
let inMotion = null; // transform of the worker frame on screen, or null when the canvas drew it
function showFrame(parts, t) {
  const c = bcv.getContext('2d');
  c.setTransform(1, 0, 0, 1, 0, 0);
  for (const { image, x, y, clip } of parts) c.putImageData(image, x, y, ...clip);
  inMotion = t;
  drawOverlay();
}
const WHITE = packed([255, 255, 255]);
// The colour behind the map, which changes when the visitor's device switches between light and dark.
const stage = document.getElementById('stage');
let page = null;
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => (page = null));
const behind = () =>
  (page =
    page ??
    packed(
      getComputedStyle(stage)
        .backgroundColor.match(/[\d.]+/g)
        .map(Number),
    ));
const typedLists = new WeakMap();
// A list of numbers as an array the workers can hold on to.
function keepList(list) {
  if (!typedLists.has(list)) typedLists.set(list, Uint32Array.from(list));
  return keep(typedLists.get(list));
}
// Where each county's rings and points start, and which way around each ring goes: 1 for land, -1 for a hole.
let county = null;
function countyShapes() {
  if (county) return county;
  const first = new Uint32Array(NC + 1),
    starts = new Uint32Array(NC + 1),
    sign = new Float32Array(ringStart.length - 1),
    alone = Uint32Array.from({ length: NC }, (_, i) => i),
    each = Uint32Array.from({ length: NC + 1 }, (_, i) => i),
    g = shared.geo,
    at = k => [g[2 * ringPt[k]], g[2 * ringPt[k] + 1]];
  const area = r => {
    let a = 0;
    for (let k = ringStart[r], j = ringStart[r + 1] - 1; k < ringStart[r + 1]; j = k++) {
      const [x0, y0] = at(j),
        [x1, y1] = at(k);
      a += x0 * y1 - x1 * y0;
    }
    return a;
  };
  const inside = (r, [x, y]) => {
    let hit = false;
    for (let k = ringStart[r], j = ringStart[r + 1] - 1; k < ringStart[r + 1]; j = k++) {
      const [x0, y0] = at(j),
        [x1, y1] = at(k);
      if (y0 > y !== y1 > y && x < ((x1 - x0) * (y - y0)) / (y1 - y0) + x0) hit = !hit;
    }
    return hit;
  };
  for (let i = 0; i < NC; i++) {
    const rs = countyRing[i],
      areas = rs.map(area);
    first[i + 1] = first[i] + rs.length;
    starts[i + 1] = ringStart[first[i + 1]];
    rs.forEach((r, j) => {
      const q = [
        (at(ringStart[r])[0] + at(ringStart[r] + 1)[0]) / 2,
        (at(ringStart[r])[1] + at(ringStart[r] + 1)[1]) / 2,
      ];
      const outer = rs.findIndex((o, n) => n !== j && Math.abs(areas[n]) > Math.abs(areas[j]) && inside(o, q));
      const hole = outer >= 0 && areas[outer] > 0 !== areas[j] > 0;
      sign[r] = (areas[j] < 0 ? -1 : 1) * (hole ? -1 : 1);
    });
  }
  const every = Uint32Array.from(sign.keys()); // all rings
  return (county = { first, starts, sign, alone, each, every, rings: Uint32Array.from(ringStart) });
}
// The still map paints counties of one colour together, so no gaps show between those that touch (see groupPaths).
// These are the same groups in the same order, split where counties don't touch: { order, groups } for the painter.
let neighbours = null,
  blocks = null;
function colorBlocks(color, alpha) {
  if (blocks && blocks.ver === app.colorVer && blocks.disp === scene.disp) return blocks;
  if (!neighbours) {
    neighbours = [];
    const owner = new Map();
    for (let i = 0; i < NC; i++)
      for (const r of D.polys[i])
        for (const a of r) {
          const k = a >= 0 ? a : ~a;
          if (owner.has(k)) neighbours.push([owner.get(k), i]);
          else owner.set(k, i);
        }
  }
  const top = Array.from({ length: NC }, (_, i) => i);
  const root = i => {
    while (top[i] !== i) i = top[i] = top[top[i]];
    return i;
  };
  for (const [a, b] of neighbours) {
    if (color[a] !== color[b] || alpha[a] !== alpha[b]) continue;
    const x = root(a),
      y = root(b);
    top[Math.max(x, y)] = Math.min(x, y);
  }
  const colors = new Map(); // colour and opacity -> first county of each block -> its counties
  for (let i = 0; i < NC; i++) {
    const key = color[i] + '|' + alpha[i];
    if (!colors.has(key)) colors.set(key, new Map());
    const own = colors.get(key),
      first = root(i);
    if (!own.has(first)) own.set(first, []);
    own.get(first).push(i);
  }
  const order = new Uint32Array(NC),
    groups = [0];
  let n = 0;
  for (const own of colors.values())
    for (const list of own.values()) {
      order.set(list, n);
      groups.push((n += list.length));
    }
  return (blocks = { ver: app.colorVer, disp: scene.disp, order, groups: Uint32Array.from(groups) });
}
let mixLut = null; // LUT as numbers
// Overlapping circles as an operation for the painter.
function mixOp(c) {
  if (!mixLut) mixLut = Uint32Array.from({ length: LUTN + 1 }, (_, i) => packed(LUT.subarray(3 * i, 3 * i + 3), 0));
  const value = new Float64Array(NC),
    alpha = new Float64Array(NC);
  for (let i = 0; i < NC; i++) {
    value[i] = dispT(i);
    alpha[i] = hf(i);
  }
  return { op: 'blend', c, votes: scene.colV, value, none: scene.colN, alpha, lut: keep(mixLut), blank: packed(NONERGB, 0) }; // prettier-ignore
}
// Whether this browser's canvas lets the background shine through where two shapes share an edge. Those that take several
// samples per pixel (Chrome with a GPU) don't, and the ones that work with coverage do. The workers follow its example.
let seams = true;
export function lookForSeams() {
  const c = document.createElement('canvas');
  c.width = c.height = 320; // large enough to be drawn like the map is
  const g = c.getContext('2d');
  g.lineWidth = 0.35;
  for (const shape of [
    [10, 10, 150.3, 10, 157.7, 310, 10, 310, 40, 160],
    [150.3, 10, 310, 10, 280, 160, 310, 310, 157.7, 310],
  ]) {
    // prettier-ignore
    g.beginPath();
    for (let i = 0; i < shape.length; i += 2) g.lineTo(shape[i], shape[i + 1]);
    g.closePath();
    g.fill();
    g.stroke();
  }
  const { data } = g.getImageData(140, 20, 30, 280);
  let missing = 0;
  for (let i = 3; i < data.length; i += 4) missing += 255 - data[i];
  return (seams = missing > 0.03 * 255 * 280);
}
// Describes what paintScene(k, 'all') would draw now, for the paint workers.
function describeFrame({ k, ox, oy }) {
  const ops = [],
    px = app.DPR,
    disp = scene.disp,
    vs = visibleStates(),
    z = k / app.baseK,
    still = !scene.moving;
  const color = new Uint32Array(NC),
    alpha = new Float32Array(NC);
  for (let i = 0; i < NC; i++) {
    color[i] = packedColor(dispT(i), scene.colN[i]);
    alpha[i] = hf(i);
  }
  const lines = (move, all, perState, width, color, alpha) => {
    for (const [list, a] of vs ? vs.map(([s, a]) => [perState[s], a]) : [[all, 1]])
      ops.push({ op: 'lines', a: keep(move.from), b: keep(move.to), at: move.at, starts: keepList(D.arcOff), list: keepList(list), closed: false, width: width * px, slack: 0.05, color, alpha: alpha * a }); // prettier-ignore
  };
  const bA = st.borders ? 1 - scene.lineAlpha : 0;
  if (bA > 0.01)
    lines({ from: shared.geo, to: shared.geo, at: 0 }, D.stateArcs, stArcs, 1.3 * Math.min(1.6, Math.sqrt(z)), dark ? WHITE : packed([0, 0, 0]), (dark ? 0.55 : 0.5) * bA); // prettier-ignore
  if (disp.type === 'circ' && disp.overlap > 0.001) {
    ops.push(mixOp(disp.c));
  } else if (disp.type === 'circ') ops.push({ op: 'circles', c: disp.c, color, alpha });
  else {
    const { first, starts, sign, alone, each, rings } = countyShapes(),
      own = still ? colorBlocks(color, alpha) : null,
      stroke = still ? 1 : scene.lineAlpha,
      { from, to, at } = disp.move;
    ops.push({ op: 'shapes', a: keep(from), b: keep(to), at, starts: keep(starts), rings: keep(rings), first: keep(first), sign: keep(sign), order: keep(own ? own.order : alone), groups: keep(own ? own.groups : each), color, alpha, stroke: stroke > 0.01 ? 0.35 * stroke * px : 0, seams }); // prettier-ignore
  }
  if (scene.lines && scene.lineAlpha > 0.01) {
    if (countyLines(z))
      lines(scene.lines, D.allArcs, stAllArcs, 0.5, dark ? packed([0, 0, 0]) : WHITE, (dark ? 0.35 : 0.45) * scene.lineAlpha); // prettier-ignore
    lines(scene.lines, D.stateArcs, stArcs, 1.3 * Math.min(2, Math.sqrt(z)), dark ? packed([20, 20, 22]) : WHITE, 0.95 * scene.lineAlpha); // prettier-ignore
  }
  if (scene.ringAlpha > 0.01) {
    const white = 0.95 * scene.ringAlpha;
    // the rings of every county that isn't dimmed or hidden
    const shown = () => {
      if (!app.hl && !scene.vis) return keep(countyShapes().every);
      return Uint32Array.from(countyRing.flatMap((rs, i) => (hf(i) < 0.5 ? [] : rs)));
    };
    const outlines = (move, starts, list, width, closed) =>
      ops.push({ op: 'lines', a: keep(move.from), b: keep(move.to), at: move.at, starts, list, closed, width: width * px, slack: 0.05, color: WHITE, alpha: white }); // prettier-ignore
    const o = scene.outl;
    if (scene.ringMove) outlines(scene.ringMove, keep(countyShapes().rings), shown(), 0.9, true);
    else if (o && disp.type === 'shape' && scene.dispL && scene.dispL.type === 'shape') {
      if (o.gran === 'county' && scene.moving) outlines({ from: o.E, to: o.E, at: 0 }, keep(countyShapes().rings), shown(), 0.8, true); // prettier-ignore
      else {
        const l = o.gran === 'county' ? countyOutlines(o) : stateOutlines(o);
        outlines({ from: l.at, to: l.at, at: 0 }, keepList(l.start), o.gran === 'county' ? shown() : keep(l.all), o.gran === 'county' ? 0.8 : 1.3, o.gran === 'county'); // prettier-ignore
      }
    } else if (scene.ringC && disp.type === 'circ')
      ops.push({ op: 'rings', c: disp.c, r: scene.ringC, shown: alpha, width: 0.9 * px, least: still ? 0 : 0.6 * px, color: WHITE, alpha: white }); // prettier-ignore
  }
  return { w: cv.width, h: cv.height, k: k * px, x: ox * px, y: oy * px, bg: behind(), ops };
}
