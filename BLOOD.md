# Blood ports

Heavy work in the site and the data pipeline, rewritten in [Blood](https://blood-lang.org), a language that compiles to native code and WebAssembly. The original code stays in place as the fallback, and as the reference the tests compare against.

## Site (WebAssembly)

`wasm/` is the source of `site/map.wasm`, the drawing kernel. The site has no build step, so the built file is committed.

| File                 | What's in it                                                                         |
| -------------------- | ------------------------------------------------------------------------------------ |
| `wasm/shapes.blood`  | filled outlines: signed-area coverage, merged sub-pixel edges, clipping to the frame |
| `wasm/lines.blood`   | county, state and comparison lines by distance to the line                           |
| `wasm/circles.blood` | packed circles, comparison rings and the overlapping circles that mix in OKLab       |
| `wasm/paint.blood`   | coverage to pixels, four at a time                                                   |
| `wasm/exports.blood` | what JavaScript can call                                                             |

**How it's used.** While the map moves (transitions, zooming, panning), `render.js` describes the frame, `motion.js` hands rows of it to up to four workers, and each worker draws its rows with the kernel. As soon as the map is still, the Canvas code draws it exactly as before. Without WebAssembly, SIMD, or module workers, everything is drawn with the Canvas code.

**Build and check**

```bash
npm run build:wasm   # needs Blood 0.0.22 on PATH, or BLOOD=/path/to/blood
npm run check:wasm   # the built file belongs to the source; with Blood installed, also rebuilds and compares the bytes
npm run test:wasm    # overlapping circles against the original JavaScript, byte for byte
```

**Same picture?**

- Still frames are drawn by the same code as before: no pixel differs.
- Overlapping circles are byte-identical to the original JavaScript.
- Shapes, lines and circles in motion have slightly different edge pixels, because every anti-aliasing method rounds edges its own way. Chrome's software and GPU canvas also differ from each other. Measured on the same moving frames, the kernel is as close to either as they are to one another, and usually closer.

## Pipeline (native)

`pipeline/native/` is the contiguous cartogram solver. `carto2.py` runs it when it's built and otherwise solves in Python.
