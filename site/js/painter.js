// Draws a described frame (or some of its rows) into plain pixels with the drawing kernel. Runs in the paint workers.
//
// A frame says what to draw, back to front, without touching the DOM or the canvas:
//   { w, h, k, x, y, bg, ops }   size in device pixels, map-to-pixel transform, background colour, list of operations
// Operations (geometry moves in straight lines from `a` to `b`, `at` 0..1 of the way):
//   shapes   filled outlines with a thin line around them in the same colour: a, b, at, starts (first point of each shape),
//            rings, first (first ring of each shape), sign, order, groups, color, alpha, stroke
//   lines    lines of one colour, all in one layer: a, b, at, starts, list, closed, width, skip, color, alpha
//   circles  filled circles: c, color, alpha
//   rings    circle outlines of one colour: c, r, shown, width, least, color, alpha
//   blend    overlapping circles that mix: c, votes, value, none, alpha, lut, blank
// Colours are 0xAABBGGRR numbers. Arrays are typed arrays, or { ref } for one sent to the worker earlier.

export const PAD = 4; // spare pixels around every buffer: the kernel may leave its outermost ones incomplete

// Buffers are a whole number of blocks wide, with at most 62 blocks, so a row's blocks fit the bits of one number.
function rowSize(w) {
  let shift = 2;
  while (Math.ceil((w + 2 * PAD) / (1 << shift)) > 62) shift++;
  return { shift, width: Math.ceil((w + 2 * PAD) / (1 << shift)) << shift };
}

export class Painter {
  constructor(kernel) {
    this.k = kernel;
    this.held = new Map(); // arrays kept in kernel memory: id -> block
    this.boxes = new Map(); // bounds of the groups of points in kept arrays: 'points|starts' -> block
    this.temps = [];
    this.size = 0;
  }
  hold(id, array) {
    this.held.set(id, this.k.put(array));
  }
  drop(id) {
    const block = this.held.get(id);
    if (!block) return;
    this.k.free(block);
    this.held.delete(id);
    for (const [key, box] of this.boxes)
      if (key.split('|').includes(String(id))) {
        this.k.free(box);
        this.boxes.delete(key);
      }
  }
  // The kernel block for an array in a frame. Arrays that came with the frame are freed after it.
  in(array) {
    if ('ref' in array) return this.held.get(array.ref);
    const block = this.k.put(array);
    this.temps.push(block);
    return block;
  }
  box(points, starts) {
    const key = points.ref + '|' + starts.ref;
    let box = this.boxes.get(key);
    if (!box) {
      const s = this.in(starts);
      box = this.k.make(Float32Array, 4 * (s.n - 1));
      this.k.call('bounds', this.in(points), s, box);
      this.boxes.set(key, box);
    }
    return box;
  }
  // Working memory for `width` x `h` pixels: every buffer is all zeros between frames.
  reserve(width, h) {
    const n = width * h;
    if (n > this.size) {
      for (const b of Object.values(this.buf ?? {})) this.k.free(b);
      const { k } = this,
        f = () => k.zeros(Float32Array, n);
      this.size = n;
      this.buf = {
        fill: f(),
        edge: f(),
        line: f(),
        votes: f(),
        share: f(),
        px: k.make(Uint32Array, n),
        mix: k.make(Uint32Array, n),
      };
    }
    if (h > (this.rows?.n ?? 0)) {
      if (this.rows) for (const b of [this.rows, this.lineRows]) this.k.free(b);
      this.rows = this.k.zeros(BigUint64Array, h);
      this.lineRows = this.k.zeros(BigUint64Array, h);
    }
    if (!this.points) this.points = this.k.make(Float32Array, 1 << 17);
  }
  // Paints rows y0..y1 of a frame. Gives { px, width, height }: RGBA bytes with PAD spare pixels on every side.
  paint(frame, y0, y1) {
    const { shift, width } = rowSize(frame.w),
      height = y1 - y0 + 2 * PAD;
    this.reserve(width, height);
    const cut = (b, n) => ({ p: b.p, n }),
      n = width * height,
      px = cut(this.buf.px, n),
      rows = cut(this.rows, height),
      lineRows = cut(this.lineRows, height),
      line = cut(this.buf.line, n),
      x = frame.x + PAD,
      y = frame.y + PAD - y0;
    new Uint32Array(this.k.fn.memory.buffer, px.p, n).fill(frame.bg);
    for (const op of frame.ops) {
      const view = [op.at ?? 0, frame.k, x, y];
      if (op.op === 'shapes') {
        const { a, b } = op;
        this.k.call('fill_shapes', ...view, this.in(a), this.in(b), this.box(a, op.starts), this.box(b, op.starts),
          this.in(op.rings), this.in(op.first), this.in(op.sign), this.in(op.order), this.in(op.groups), this.in(op.color), this.in(op.alpha), op.stroke, this.points,
          this.buf.fill, this.buf.edge, rows, px, width, height); // prettier-ignore
      } else if (op.op === 'circles') {
        const c = this.in(op.c);
        this.k.call('fill_circles', ...view, c, c, this.in(op.color), this.in(op.alpha), this.buf.fill, this.buf.edge, rows, px, width, height); // prettier-ignore
      } else if (op.op === 'blend') {
        const mix = cut(this.buf.mix, n),
          sums = [this.buf.share, this.buf.votes, this.buf.edge].map(b => cut(b, n));
        this.k.call('blend_add', this.in(op.c), this.in(op.votes), this.in(op.value), this.in(op.none), this.in(op.alpha), frame.k, frame.k, x, y, 1, ...sums, width, height); // prettier-ignore
        this.k.call('blend_pixels', ...sums, this.in(op.lut), op.blank, mix);
        this.k.call('blend_over', mix, px);
      } else {
        const half = op.width / 2;
        if (op.op === 'lines') {
          const { a, b } = op;
          this.k.call('trace_lines', ...view, this.in(a), this.in(b), this.box(a, op.starts), this.box(b, op.starts),
            this.in(op.starts), this.in(op.list), op.closed ? 1 : 0, half, op.skip, line, lineRows, width, height, shift); // prettier-ignore
        } else {
          const c = this.in(op.c),
            r = this.in(op.r);
          this.k.call('trace_circles', ...view, c, c, r, r, this.in(op.shown), half, op.least, line, lineRows, width, height, shift); // prettier-ignore
        }
        this.k.call('ink', line, lineRows, px, width, shift, op.color, op.alpha);
      }
    }
    for (const t of this.temps.splice(0)) this.k.free(t);
    return { px: new Uint8Array(this.k.fn.memory.buffer, px.p, 4 * n), width, height };
  }
}
