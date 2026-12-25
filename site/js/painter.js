// Draws a described frame (or some of its rows) into plain pixels with the drawing kernel. Runs in the paint workers.
//
// A frame says what to draw, back to front, without touching the DOM or the canvas:
//   { w, h, k, x, y, bg, ops }   size in device pixels, map-to-pixel transform, background colour, list of operations
// Operations (geometry moves in straight lines from `a` to `b`, `at` 0..1 of the way):
//   shapes   filled outlines with a thin line around them in the same colour: a, b, at, starts (first point of each shape),
//            rings, first (first ring of each shape), sign, order, groups, color, alpha, stroke, seams (true to let what's
//            behind shine through a little where two shapes touch, as some browsers do)
//   lines    lines of one colour, all in one layer: a, b, at, starts, list, closed, width, slack, color, alpha. Closed lines are
//            shapes of their own, open ones are borders that meet at their ends
//   circles  filled circles: c, color, alpha
//   rings    circle outlines of one colour: c, r, shown, width, least, color, alpha
//   blend    overlapping circles that mix: c, votes, value, none, alpha, lut, blank
// A frame with `raw` instead of `ops` is one blend operation, and gives its bare pixels, not multiplied by their opacity and
// without spare ones around them.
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
    this.boxes = new Map(); // what was worked out from kept arrays: 'points|starts' -> bounds, and see `thin`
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
        for (const b of box.pick ? [box.pick, box.count] : [box]) this.k.free(b);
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
  // Which points of the lines between two kept layouts are needed at this scale: { most, pick, count } for the kernel, which
  // fills it in. It moves lines by a fifth of a pixel at most, and starts over when the map grows past another half power of two.
  thin(a, b, starts, scale) {
    const key = ['thin', a.ref, b.ref, starts.ref].join('|'),
      level = Math.ceil(2 * Math.log2(scale)) / 2;
    let t = this.boxes.get(key);
    if (!t) {
      const s = this.in(starts);
      t = { level, pick: this.k.make(Uint16Array, this.in(a).n / 2), count: this.k.zeros(Uint32Array, s.n) };
      this.boxes.set(key, t);
    }
    if (t.level !== level) {
      t.level = level;
      t.count.a.fill(0);
    }
    return [(0.2 / 2 ** level) ** 2, t.pick, t.count];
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
  // Works out the colours of overlapping circles. `view` is the scale of the radii, then the transform of the page and
  // the pixels per page unit.
  mix(op, view, width, height, top, out) {
    const sums = [this.buf.share, this.buf.votes, this.buf.edge].map(b => ({ p: b.p, n: width * height }));
    this.k.call('blend_add', ...[op.c, op.votes, op.value, op.none, op.alpha].map(a => this.in(a)), ...view, ...sums, width, height, top); // prettier-ignore
    this.k.call('blend_pixels', ...sums, this.in(op.lut), op.blank, out);
  }
  paintRaw({ w, k, ox, oy, scale, raw }, y0, y1) {
    const height = y1 - y0,
      out = { p: 0, n: w * height };
    this.reserve(w, height);
    out.p = this.buf.mix.p;
    this.mix(raw, [k * scale, k, ox, oy, scale], w, height, y0, out);
    this.done();
    return { px: new Uint8Array(this.k.fn.memory.buffer, out.p, 4 * out.n), width: w, height };
  }
  done() {
    for (const t of this.temps.splice(0)) this.k.free(t);
  }
  // Paints rows y0..y1 of a frame. Gives { px, width, height }: RGBA bytes with PAD spare pixels on every side.
  paint(frame, y0, y1) {
    if (frame.raw) return this.paintRaw(frame, y0, y1);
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
    // Shapes that let nothing through where they touch need to know how much of a pixel is free. Right on the background, the
    // picture's own opacity keeps track of that. Over something else, they get a layer.
    const bare = frame.ops.length > 0 && frame.ops[0].op === 'shapes' && !frame.ops[0].seams,
      under = frame.bg & 0xffffff;
    new Uint32Array(this.k.fn.memory.buffer, px.p, n).fill(bare ? under : frame.bg);
    for (const op of frame.ops) {
      const view = [op.at ?? 0, frame.k, x, y];
      if (op.op === 'shapes') {
        const { a, b } = op,
          direct = op.seams || (bare && op === frame.ops[0]),
          layer = direct ? px : cut(this.buf.mix, n);
        if (!direct) new Uint32Array(this.k.fn.memory.buffer, layer.p, n).fill(0);
        this.k.call('fill_shapes', ...view, this.in(a), this.in(b), this.box(a, op.starts), this.box(b, op.starts),
          this.in(op.rings), this.in(op.first), this.in(op.sign), this.in(op.order), this.in(op.groups), this.in(op.color), this.in(op.alpha), ...this.thin(a, b, op.rings, frame.k), op.stroke, op.seams ? 1 : 0,
          this.points, this.buf.fill, this.buf.edge, rows, direct ? under : 0, layer, width, height); // prettier-ignore
        if (!direct) this.k.call('lay', layer, px);
        else if (!op.seams) this.k.call('solid', px);
      } else if (op.op === 'circles') {
        const c = this.in(op.c);
        this.k.call('fill_circles', ...view, c, c, this.in(op.color), this.in(op.alpha), this.buf.fill, this.buf.edge, rows, px, width, height); // prettier-ignore
      } else if (op.op === 'blend') {
        const mix = cut(this.buf.mix, n);
        this.mix(op, [frame.k, frame.k, x, y, 1], width, height, 0, mix);
        this.k.call('blend_over', mix, px);
      } else {
        const half = op.width / 2;
        if (op.op === 'lines') {
          const { a, b } = op;
          this.k.call('trace_lines', ...view, this.in(a), this.in(b), this.box(a, op.starts), this.box(b, op.starts),
            this.in(op.starts), this.in(op.list), ...this.thin(a, b, op.starts, frame.k), op.closed ? 1 : 0, half, op.slack, this.buf.fill, rows, line, lineRows, width, height, shift); // prettier-ignore
        } else {
          const c = this.in(op.c),
            r = this.in(op.r);
          this.k.call('trace_circles', ...view, c, c, r, r, this.in(op.shown), half, op.least, line, lineRows, width, height, shift); // prettier-ignore
        }
        this.k.call('ink', line, lineRows, px, width, shift, op.color, op.alpha);
      }
    }
    this.done();
    return { px: new Uint8Array(this.k.fn.memory.buffer, px.p, 4 * n), width, height };
  }
}
