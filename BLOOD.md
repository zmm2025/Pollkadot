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

**How it's used.**

- **Transitions**: `render.js` describes each frame, `motion.js` hands rows of it to up to four workers, and each worker draws its rows with the kernel.
- **Dragging and zooming** contiguous maps and packed circles works as before: the browser moves a picture or shapes it already has, which is less work than drawing the map again. Overlapping circles are mixed at the same lower resolution as before, now in the workers.
- **At rest**, the canvas code draws the map exactly as before, worked out in short steps so the page doesn't stall. The workers mix the overlapping circles for it, since that gives the same bytes.
- Without WebAssembly, SIMD or module workers, or when a worker fails or stops answering, the canvas code draws everything.

**Build and check**

```bash
npm run build:wasm   # needs Blood 0.0.22 on PATH, or BLOOD=/path/to/blood
npm run check:wasm   # the built file belongs to the source; with the same version of Blood installed, also rebuilds and compares the bytes
npm run test:wasm    # see below
```

`test:wasm` compares overlapping circles with the original JavaScript, byte for byte, and draws 3,000 random frames, many with shapes that reach far past the edges. No frame may crash the kernel, leave a pixel unpainted or depend on what was drawn before it.

**Same picture?**

- Still maps are drawn by the same canvas calls as before, in one go. Without a GPU no pixel differs, and none does in Firefox or WebKit. In Chrome with a GPU, some views have a few pixels that differ: up to about 150 by at most 3 levels of 255, or up to 4 by at most 12 next to comparison rings. The old code also differs from itself when it draws the same map twice.
- Maps being dragged or zoomed are the same too. In 110 views of overlapping circles, 6 had up to 27 pixels that differ, and the old code compared with itself had 8. The exception is a drag that starts before the browser has the ready-made picture: the kernel draws those frames, like a transition.
- Overlapping circles are byte-identical to the original JavaScript.
- Shapes, lines and circles in motion have slightly different edge pixels, because every anti-aliasing method rounds edges its own way. Chrome's software and GPU canvas also differ from each other.
- What must not differ is the look of touching shapes. Chrome with a GPU takes 4 samples per pixel, so two shapes that share an edge fill it completely. Canvases that work with coverage blend one edge over the other, and a little background shows through as a faint line. The kernel can do both: a shape either takes the free part of a pixel first (`Paint.beside`), or is blended over what's there. `lookForSeams()` in `render.js` tries it on the browser's own canvas and picks.
- Outlines in motion skip points that would move them by less than a fifth of a pixel at any moment of the transition.
- Lines have a rule of their own. Borders meet end to end, so where two overlap the stronger one counts. Comparison outlines are separate shapes that cross, and add up: a tangle of thin lines turns solid white, as it does on a canvas.

### Speed

Median time from one drawn frame to the next, before → after, in Chrome with a GPU. "Slow phone" is a phone-sized page on the same PC with everything slowed to a quarter of its speed: Chrome slows the page, and the workers draw every frame four times.

| Transition                         | Desktop      | Slow phone    |
| ---------------------------------- | ------------ | ------------- |
| Packed circles, population to GDP  | 7.0 → 6.9 ms | 29 → 14.5 ms  |
| Packed circles to circles in place | 16 → 10 ms   | 44 → 18 ms    |
| Packed circles to contiguous       | 32 → 7.7 ms  | 119 → 28 ms   |
| The same with land outlines        | 446 → 12 ms  | 1,942 → 38 ms |
| Contiguous, population to GDP      | 30 → 7.8 ms  | 157 → 32 ms   |
| The same with land outlines        | 560 → 14 ms  | 1,224 → 37 ms |
| Contiguous, vote share to winner   | 32 → 8.2 ms  | 130 → 33 ms   |

The page also stalled when a transition ended, because the still map was drawn in one go. With land outlines, the longest wait for a frame there went from 443 to 555 ms on desktop to 21 to 31 ms, and from 1.2 to 1.9 s on the slow phone to 75 to 83 ms.

| Slow phone                  | Circles in place | Contiguous   | Contiguous, land outlines |
| --------------------------- | ---------------- | ------------ | ------------------------- |
| Dragging                    | 16 → 6.8 ms      | 6.9 → 6.9 ms | 7.0 → 7.0 ms              |
| Dragging, zoomed in 4 times | 31 → 7.7 ms      | 7.1 → 7.0 ms | 9.9 → 10 ms               |
| Zooming                     | 14 → 7.2 ms      | 7.0 → 7.0 ms | 9.3 → 9.0 ms              |
| Hovering over the map       | 11 → 6.7 ms      | 20 → 18 ms   | 17 → 17 ms                |
| Moving along the curve      | 46 → 22 ms       | 74 → 39 ms   | 94 → 40 ms                |
| Picking a state             | 38 → 19 ms       | 110 → 23 ms  | 226 → 28 ms               |

Packed circles drag and zoom at 7 ms, before and after. Hovering over them went from 14 to 9.4 ms, moving along the curve from 42 to 18 ms and picking a state from 31 to 14 ms.

Old and new took turns on a busy PC (Ryzen 5 5600X). The desktop and dragging numbers are medians of 2 runs, the others are from 1. The screen refreshes every 6.9 ms, so nothing can be faster than that.

### What didn't help

- **Drawing the map again while it's dragged.** Even with the workers, a contiguous map took 36 to 52 ms per repaint on a slowed phone, and moving the ready-made picture takes 7 ms.
- **Guessing each worker's share from the shapes.** Splitting rows by the number of points in them before the first frame balanced the load no better than using the last frame's times.
- **Keeping outlines in a buffer of their own.** Moving the edge of the fill outward by half the outline's width comes just as close to the canvas, with less work.

### Not done

- The full tests only ran in Chromium. In Firefox and WebKit (Safari's engine, on Windows), a short run of transitions and still maps worked and used the kernel. Safari itself wasn't available.
- No real phone was available. The phone numbers come from a PC slowed to a quarter of its speed.

### Next

- Land outlines are the slowest thing left to draw in motion, because every county has one of its own.
- A picture drawn on the graphics card (WebGPU) would take the load off the processor, but its edges would look different from the canvas's.

## Pipeline (native)

`pipeline/native/` holds the slow steps of the data build as one program. Python still reads the inputs and writes the output files, and hands the arrays over in between.

| Step                                    | Called by                                        | Blood source                                              |
| --------------------------------------- | ------------------------------------------------ | --------------------------------------------------------- |
| Contiguous cartograms: the whole solver | `carto2.py`                                      | `carto`, `geom`, `raster`, `flow`, `fft`, `dd`, `regions` |
| Circle packing                          | `dorling.py`, `build_circles.py`                 | `circles`, `kdtree`                                       |
| Outline simplification                  | `simplify.py`, `build_data.py`, `build_data2.py` | `simplify`                                                |

`build_data2.py` also compresses its 120 files in parallel. That's still Python's own zlib, so the files stay the same.

**How it's used.** If `build/native/pollkadot-native` exists, the scripts run it. If it's missing or fails, or with `POLLKADOT_NATIVE=0`, they run the original Python. `build.py` leaves a hash of the source next to the program, so after a source change the old program isn't used until it's built again. A program that is outdated or fails prints a message, and so does a `POLLKADOT_NATIVE` path with nothing there. CI and normal rebuilds don't need Blood.

**Build and check**

```bash
python -P pipeline/native/build.py              # needs Blood 0.0.22 on PATH, or BLOOD=/path/to/blood; --test adds the unit tests
python -P pipeline/tests/native_check.py        # every step against the original Python, a few minutes
python -P pipeline/tests/native_check.py --all  # also remakes the 40 maps and 25 circle layouts in data/ that today's code can
python -P pipeline/tests/jobs_check.py          # the order --jobs works in; doesn't need Blood
```

**Many maps at once.** `carto2.py data/geometry/topo_s.pkl --jobs pipeline/cartogram/maps.txt --out-dir build/maps` remakes all 58 contiguous maps in one run. `maps.txt` records how each was made. A map only starts once the map it starts from is done, and is skipped if that one failed. With `--out-dir`, maps start from the published ones in `data/`. Without it, they start from the new ones and replace the published files, so more of them change: the 2001–2006 GDP maps start from GDP 2008, which today's code can't reproduce, and move by up to 52 map units.

### Same files?

Yes, down to the last bit, wherever the Python itself can reproduce a file:

- **Contiguous maps, free flow (42).** 24 are byte-identical to the published files, including their error histories. The other 18 are from the first version of the site, and the Python no longer reproduces them either. For those, native was compared with full-length runs of the original Python: all 18 files are byte-identical.
- **Contiguous maps, states first (16).** They match the published files to 0.00006 map units (about a ten-thousandth of a pixel), except Senate 2024, which differs by up to 0.26. Python and native give the same bytes for this mode too, checked on short runs of one map.
- **Circles (59).** 25 layouts are byte-identical to the published files. The other 34 are from the first version. Four of them were also packed by the original Python in full, and native matched every f64 bit. The other 30 weren't compared at full length.
- **Site data.** All 120 files in `site/data/` are byte-identical to the original script's, and to the published ones.

Two limits:

- **`--mode anchored` isn't identical.** Its county stage solves the same linear system to the same tolerance, but by a different route. After one iteration from the same start, vertices differ by up to 0.00006 map units. No published map uses this mode.
- **Only the normal grid runs natively.** The cosine transform repeats scipy's rounding for just some lengths, and the 1024 × 743 grid is the only one of these maps' shape, up to 1100 cells wide, where both sides qualify. With any other `--grid`, the solver says so and runs in Python.

All of this was tested on Windows 11 with Python 3.14, numpy 2.5.5, scipy 1.18.1 and Pillow 13.0.0. Another build of scipy, such as the one for macOS, may order its k-d tree or round its transforms differently, and then the last bits wouldn't match. `native_check.py` would show it.

Bit-identical takes more than the same formulas. Sums follow numpy's pairwise order, polygons are filled by Pillow's rules, the cosine transform repeats scipy's steps with the same sines and cosines, and circle pushes are added in the order scipy's k-d tree finds them. That last one matters most: in a crowded area, a difference in the last bit of one push ends with circles up to 90 map units away.

### Speed

Each time covers a whole command, including Python's start-up and reading and writing the files.

| Step                             | Python                          | With Blood | Processor time   |
| -------------------------------- | ------------------------------- | ---------- | ---------------- |
| One contiguous map, 6 iterations | 174 s                           | 11 s       | 82 s → 3.1 s     |
| One circle layout                | 71 s                            | 18 s       | 32 s → 2.7 s     |
| `build_data.py`                  | 67 s                            | 7.9 s      | 32 s → 3.2 s     |
| `build_data2.py` (120 files)     | 254 s                           | 19 s       | 117 s → 6.4 s    |
| All 58 contiguous maps           | not run, almost 3 hours or more | 165 s      | 335 s with Blood |
| All 59 circle layouts            | not run, about 70 minutes       | 51 s       | 101 s with Blood |

These are single runs on a busy PC (Ryzen 5 5600X, 6 cores), where other programs used 91–97% of the processor, or 74–79% for the last two rows. Clock times would be shorter on a quiet PC. Processor time depends less on that, so it's the fairer comparison: 10 to 26 times less. The two estimates multiply the time of the single map or layout above, and most maps take more iterations than that one.

### What didn't help

- **Adding circle pushes in a simpler order.** Faster, but 58 of 59 layouts came out differently.
- **One big solve for closed state borders.** It spent its time waiting for memory. Solving each connected piece of a state on its own small box fixed that.
- **A wider margin in the circles' neighbor lists.** Fewer rebuilds, but more pairs to look at each round, so slower overall.

### How the published maps were made

`DEVELOPMENT.md` used to say that `--mode anchored --iters 16` made the 2008–2026 population and 2016–2026 Senate maps, and that it no longer reproduced their history. It never did: they were made without closed state borders, as 14 iterations on whole states and then 20 of one global flow at the finest blur. That recipe is now `--mode staged`.

### Next

- The solver spends most of an iteration moving points along the flow. It already handles them in groups of four, so a big step from here would need a graphics card.
- What's left of `build_data.py` and `build_data2.py` is reading CSV and JSON files in Python.
