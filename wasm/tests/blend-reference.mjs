// The original JavaScript for overlapping circles, kept as the reference the WebAssembly version has to match byte for byte.
export function blendReference({ c, votes, value, none, alpha, NC, k, ox, oy, scale, w, h, LUT, LUTN, NONERGB }) {
  const s = k * scale,
    accR = new Float32Array(w * h),
    accV = new Float32Array(w * h),
    accN = new Float32Array(w * h),
    data = new Uint8ClampedArray(4 * w * h);
  for (let i = 0; i < NC; i++) {
    const r = c[2 * NC + i] * s;
    if (r < 0.05) continue;
    const cx = (c[i] * k + ox) * scale,
      cy = (c[NC + i] * k + oy) * scale;
    const y0 = Math.max(0, Math.floor(cy - r - 1)),
      y1 = Math.min(h - 1, Math.ceil(cy + r + 1));
    if (y0 > y1 || cx + r < 0 || cx - r > w) continue;
    const hh = alpha[i];
    if (hh <= 0.001) continue;
    const dens = votes[i] / (Math.PI * r * r),
      rd = dens * value[i],
      nn = none[i];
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
  return data;
}
