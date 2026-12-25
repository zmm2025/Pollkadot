# Blood ports

Heavy work in the site and the data pipeline, rewritten in [Blood](https://blood-lang.org), a language that compiles to native code and WebAssembly. The original code stays in place as the fallback, and as the reference the tests compare against.

## Site (WebAssembly)

`wasm/` is the source of `site/map.wasm`, the drawing kernel. The site has no build step, so the built file is committed.

| File                 | What's in it                                                                         |
| -------------------- | ------------------------------------------------------------------------------------ |
| `wasm/shapes.blood`  | filled outlines: signed-area coverage, merged sub-pixel edges, clipping to the frame |
| `wasm/lines.blood`   | county, state and comparison lines by distance to the line                           |
| `wasm/thin.blood`    | which points of a moving outline are needed at this zoom                             |
| `wasm/circles.blood` | packed circles, comparison rings and the overlapping circles that mix in OKLab       |
| `wasm/paint.blood`   | coverage to pixels, four at a time                                                   |
| `wasm/exports.blood` | what JavaScript can call                                                             |

**How it's used.** While the map moves (transitions, zooming, panning), `render.js` describes the frame, `motion.js` hands rows of it to up to four workers, and each worker draws its rows with the kernel. As soon as the map is still, the Canvas code draws it exactly as before, worked out in short steps so the page doesn't stall. The workers also mix the overlapping circles for the still map, since that gives the same bytes. Without WebAssembly, SIMD, or module workers, everything is drawn with the Canvas code.

**Build and check**

```bash
npm run build:wasm   # needs Blood 0.0.22 on PATH, or BLOOD=/path/to/blood
npm run check:wasm   # the built file belongs to the source; with Blood installed, also rebuilds and compares the bytes
npm run test:wasm    # overlapping circles against the original JavaScript, byte for byte
```

**Same picture?**

- Still frames are drawn by the same canvas calls as before, in one go: no pixel differs, with or without a GPU.
- Overlapping circles are byte-identical to the original JavaScript.
- Shapes, lines and circles in motion have slightly different edge pixels, because every anti-aliasing method rounds edges its own way. Chrome's software and GPU canvas also differ from each other.
- What must not differ is the look of touching shapes. Chrome with a GPU takes 4 samples per pixel, so two shapes that share an edge fill it completely. Canvases that work with coverage blend one edge over the other, and a little background shows through as a faint line. The kernel can do both: a shape either takes the free part of a pixel first (`Paint.beside`), or is blended over what's there. `lookForSeams()` in `render.js` tries it on the browser's own canvas and picks.
- Outlines in motion skip points that would move them by less than a tenth of a pixel at any moment of the transition.
- Lines have a rule of their own. Borders meet end to end, so where two overlap the stronger one counts. Comparison outlines are separate shapes that cross, and add up: a tangle of thin lines turns solid white, as it does on a canvas.

## Pipeline (native)

`pipeline/native/` is the contiguous cartogram solver. `carto2.py` runs it when it's built and otherwise solves in Python.
