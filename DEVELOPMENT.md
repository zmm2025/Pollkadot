# Developing Pollkadot

Everything technical lives here. The user guide is [README.md](README.md). How to open a PR, and the evidence it needs, is in [CONTRIBUTING.md](CONTRIBUTING.md); coding agents also follow [AGENTS.md](AGENTS.md).

## Quick start

The site must be served over HTTP, because `file://` can't fetch the data files.

```bash
python scripts/preview.py      # or python3; standard library only
```

This serves `site/` from the checkout or worktree it runs in on `http://127.0.0.1:8765/` (or the next free port) and opens it in your default browser. **Closing the tab is the whole cleanup:** the server exits about 3 seconds after the last tab closes, so there's nothing to stop. Running it again while a preview of the same `site/` is already up just opens another tab on that server. Ctrl+C stops it immediately. Flags: `--port N`, `--no-browser`.

How it notices the tab closing: the dev server injects a one-line `EventSource` snippet into the HTML it serves (never into `site/index.html` on disk, so the deployed site is unchanged). A tab keeps that stream open while it's alive, and reloads reconnect within the 3-second grace period. Every open tab counts, in any browser, so the server runs until the **last** one closes. A tab that a browser's memory saver discards counts as closed. A tab left open after its server stopped (say after Ctrl+C) doesn't reconnect to the next preview, so reload it.

**T3 Code:** the project's **Preview site** action opens the site in T3's built-in browser instead. It's configured in T3's project settings, not in this repo:

- Command: `python scripts/preview.py --no-browser; if ($LASTEXITCODE -eq 0) { exit }`. The `exit` closes the terminal once the server is done. The script exits non-zero only when something went wrong (for example, no tab connected within 2 minutes), so the terminal stays open to show why.
- Preview URL `http://127.0.0.1:8765/`, with "open preview automatically" on.

T3 keeps a preview tab loaded even while its panel is hidden or you're in another thread, so the server keeps running until you close that preview tab. If T3 ever shows "Connection refused", it loaded the page before the server was ready; reload the tab.

The plain alternative still works if you want a server you control yourself: `npm run serve` (the same as `cd site && python3 -m http.server 8000`).

The site is static: `index.html`, a stylesheet, a set of JavaScript modules, and gzipped binary data under `site/data/`. It has no build step, framework or runtime dependencies. `npm install` only pulls in dev tools (Prettier for formatting, Playwright for tests). You only need to run the Python pipeline if you change the **data**.

## Repository layout

```
site/                      ← deployed as-is to GitHub Pages
  index.html               ← page markup; loads the stylesheet and scripts below
  favicon.svg
  css/styles.css
  js/                      ← app code as layered ES modules (see "How the app works")
  map.wasm                 ← drawing kernel, built from wasm/ (see BLOOD.md)
  data/core.bin            ← gzip JSON: contests, results, metrics, topology, scales
  data/v/*.bin             ← gzip Int16 delta-encoded vertex arrays, one per shape variant
  data/c/*.bin             ← gzip circle layouts (packed/Dorling), per metric × year
  data/places.bin          ← gzip JSON: largest cities per county and state, for the tooltip
  CNAME, .nojekyll
wasm/                      ← Blood source of site/map.wasm, and its tests
scripts/build-wasm.mjs     ← builds site/map.wasm and checks that it matches its source
scripts/preview.py         ← local dev server: opens the browser, exits when the tab closes
scripts/check-import-cycles.mjs ← fails if site/js modules import each other in a loop
scripts/capture.mjs        ← before/after screenshots of a ref and the working tree (npm run capture)
scripts/pr-evidence.mjs    ← uploads or fetches this branch's PR evidence (npm run pr-evidence)
scripts/kept-evidence.mjs  ← where images kept for chat live (see "Screenshots and PR evidence")
.github/scripts/pr-evidence.mjs ← fills a PR's Preview section; run by .github/workflows/pr-evidence.yml
pipeline/
  build_data.py            ← results + metrics → build/payload.b64 (the contests payload)
  build_data2.py           ← payload + geometry + cartograms + circles → site/data/*
  cartogram/
    geo.py                 ← Census shapefile → shared-arc topology (TopoJSON-like) pickle
    simplify.py            ← Douglas–Peucker mask over shared arcs
    carto2.py              ← Gastner–Seguy–More flow-based contiguous cartogram
    weights.py             ← per-county weights per metric/year → data/weights/w/*.csv
    dorling.py, build_circles.py ← circle packing layouts → data/circles/
    render.py              ← quick PNG preview of a cartogram (debugging)
  data_sources/
    population/            ← Census county population estimates → data/pop/
    medsl/                 ← MEDSL precinct/county returns → data/results/
    metrics/               ← USDA ERS education, BEA GDP → data/metrics/
    places/                ← Census ACS largest cities per county and state → data/places/
  native/                  ← Blood source of the compiled solver, circle packer and outline simplifier
  tests/                   ← Playwright UI checks (sweep.js, pantest.js, exptest.js), and native_check.py
                             and jobs_check.py for the compiled steps
data/
  pop/ results/ metrics/ places/ ← cleaned county tables (each has its own README with provenance + hashes)
  raw/                     ← dataverse_lock.csv (exact inputs + checksums), state/ (official files behind the patches)
  geometry/topo_s.pkl      ← simplified shared-arc county topology (Albers USA, 3,142 units)
  weights/                 ← population by year, metric weights, electoral vote tables
  circles/                 ← circle centers/radii per metric × year + circle_meta.json
  cartograms/              ← base.npz (geographic vertices + arc offsets) + contig_<metric>_<year>.npz (float32 xy)
build/                     ← scratch output, git-ignored; the main checkout's build/evidence/ is the exception
```

## Rebuilding the data

Run every command from the **repository root** with `python -P` (Python 3.10+; `numpy`, `scipy`, `pandas`, `Pillow`, `pyreadr`). The scripts use repo-relative paths.

**Results** (`data/results/`). The sources are pinned in `pipeline/sources.json`; see `data/results/README.md` for what each one covers.

```bash
python -P pipeline/fetch.py                     # ~12 GB of MIT / Amlani & Algara files -> build/downloads/dataverse/
python -P pipeline/data_sources/medsl/stage1_2016.py build/work/s1_2016.csv     build/downloads/dataverse/prec2016_senate/2016-precinct-senate.csv     build/downloads/dataverse/prec2016_house/2016-precinct-house.tab     build/downloads/dataverse/prec2016_state/2016-precinct-state.csv
for y in 2018 2020 2022 2024; do
  python -P pipeline/data_sources/medsl/stage1_extract.py $y build/work/s1_$y.csv build/downloads/dataverse/prec$y/*.{csv,tab,zip}
done
python -P pipeline/data_sources/medsl/stage2_aggregate.py 2016 2018 2020 2022 2024   # uses the 2018/2020 stage-1 files as a town->county map
python -P pipeline/data_sources/medsl/build_outputs.py 2016 2018 2020 2022 2024
python -P pipeline/build_results.py             # merges MIT + Amlani & Algara + data/results/patches -> data/results/
python -P pipeline/validate_results.py          # data/results/validation.csv; prints anything >0.5% off a statewide total
```

Some MIT datasets require a one-time Dataverse "guestbook" response (name, email, institution, position). `fetch.py` reads it from the `DATAVERSE_GUESTBOOK` environment variable (JSON) or a git-ignored `.dataverse-guestbook.json` at the repo root.

**Patches** (`data/results/patches/`) are official state results for races the main sources miss. Each has a CSV, a JSON with its sources, method and validation, the raw official file under `data/raw/state/<name>/` when small, and (for machine-readable sources) `pipeline/patches/<name>.py`, which regenerates the CSV. See `data/results/patches/README.md` for the format.

**Population and metrics** (`data/pop/`, `data/metrics/`): download the Census, BEA and USDA files listed in their READMEs into `build/downloads/{census,bea,ers}/`, then run `pipeline/data_sources/population/build_county_pop.py` and `pipeline/data_sources/metrics/build_metrics.py`.

**Largest cities** (`data/places/`): download the ACS files listed in `data/places/README.md` into `build/downloads/census/`, then run `pipeline/data_sources/places/build_places.py` and the site data step below.

**Site data** (results or metrics changed, shapes unchanged):

```bash
python -P pipeline/build_data.py        # contests payload -> build/payload.b64
python -P pipeline/cartogram/weights.py # area weights (needs build/payload.b64 for votes_*)
python -P pipeline/build_data2.py       # -> site/data/core.bin, places.bin, v/*.bin, c/*.bin
```

**Faster rebuilds** (optional): with [Blood](https://blood-lang.org) installed, `python -P pipeline/native/build.py` compiles the slow steps into `build/native/`. `carto2.py`, `build_circles.py`, `simplify.py`, `build_data.py` and `build_data2.py` use the program when it's there, and give the same files either way. The exceptions are `carto2.py --mode anchored`, which differs by about 0.0001 map units, and any `--grid` other than the normal one, which still runs in Python. Build it again after changing `pipeline/native/`, since an outdated program isn't used. `POLLKADOT_NATIVE=0` turns it off, and `python -P pipeline/tests/native_check.py` compares the two. See [BLOOD.md](BLOOD.md).

**New years or new weights** also need cartograms and circles (minutes per cartogram):

1. **Geometry** (rarely): `geo.py <shp> <dbf> <out.pkl>`, then `simplify.py <in> <out> <tol>` → `data/geometry/topo_s.pkl` (Census `cb_2019_us_county_500k`).
2. **Cartograms**: `carto2.py data/geometry/topo_s.pkl <weights.csv> data/cartograms/contig_<metric>_<year>.npz --mode free --init <start.npz> --iters 6 --keep-best`. Each new map starts from the nearest well-converged map of the same metric where one exists (population 2000–2006 from population 2008, Senate 2000–2014 from Senate 2016, GDP 2001–2006 from GDP 2008, education 2000 from education 2008–12, `--iters 12` for GDP and education); votes cast and electoral votes start from that year's population map (votes `--iters 12`). Free flow at the finest scale improves for a few iterations and then slowly drifts, so `--keep-best` saves the most accurate iterate. Each output keeps its error history in `hist`.

   The 2008–2026 population and 2016–2026 Senate maps were made with `--mode staged --iters 16`: 14 iterations on whole states, then 20 of one global flow at the finest blur. (`--mode anchored` keeps state borders closed during the county stage. No published map uses it.)

   `pipeline/cartogram/maps.txt` lists how every map was made. This remakes them all, a few at a time:

   ```bash
   python -P pipeline/cartogram/carto2.py data/geometry/topo_s.pkl --jobs pipeline/cartogram/maps.txt --out-dir build/maps
   ```

   Other options next to `--jobs` hold for every line that doesn't set them. Maps that start from another map wait for it, and are skipped if it fails. Without `--out-dir`, the new maps replace the ones in `data/` and also start from each other, so more of them come out different.

   Made this way, the maps for years before 2008, the Senate maps up to 2014, and votes cast in 2012, 2020 and 2024 come out byte for byte. The population maps from 2008 on and the Senate maps from 2016 on match to 0.0001 map units, except Senate 2024 (0.3). The 18 other maps are from the first version of the site, and today's inputs or code no longer give the same shapes: a typical vertex moves between 0.003 and 13 map units, depending on the map, and at most 39 (GDP 2008). They were saved without `--keep-best`.
3. **Circles**: `build_circles.py` (uses `dorling.py`) adds layouts for any new keys → `data/circles/`. Existing scales in `circle_meta.json` are kept so earlier layouts stay valid.
4. **Site data** as above.

### Weekly data check

`.github/workflows/data-check.yml` runs `python -P pipeline/fetch.py --check` every Monday. It opens (or comments on) a "New election data available" issue when a pinned dataset has a newer version or MIT has published a dataset for a newer election (for example its 2026 precinct returns). Updating is then: bump `pipeline/sources.json`, rebuild as above, and review `validation.csv`.


### Data conventions

- 3,142 county units: 50 states + DC. Connecticut uses its 8 old counties, Virginia's independent cities are separate, Alaska is one statewide unit (results aren't reported by borough), Kansas City is folded into Jackson County MO, and DC wards map to 11001.
- President 2000–2024: MEDSL county presidential returns (Alaska from MEDSL statewide totals).
- Senate, House and Governor 2016–2024: MEDSL precinct returns aggregated to county; House is summed across every district that touches a county. Senate and Governor 2000–2014: Amlani & Algara county returns. Gaps: official state results (`data/results/patches/`).
- Population: Census intercensal (2000–2009), V2019 and V2025 estimates. GDP: BEA CAGDP1, 2001–2024 (thousands of dollars; `build_data2.py` multiplies its circle scale by 1000). Education: USDA ERS (Census 2000, ACS 2008–12, ACS 2019–23). Largest cities: ACS 2020–24 5-year, one snapshot used for every year.
- Everything is deterministic: no randomness and no live fetching.

## How the app works (`site/js/`)

The code is a set of ES modules. `index.html` loads only `main.js`, which imports the rest. Each file `export`s what other files use and `import`s what it needs, so nothing is global.

**Layers**: every import points down this list, never up or sideways in a loop. `npm run check:imports` checks this, and the deploy workflow runs the same check, so a loop blocks deployment.

| Layer | File | What's in it |
| --- | --- | --- |
| entry | `main.js` | imports every module, sets up `window.pollkadot`, resizes the map, chip row and curve, loads the data and shows the first contest |
| controls | `ui.js` | `go()` (apply the settings), icons, the chip row and its dropdown menus, header and popular-vote bar, details sheet |
| animation | `transition.js` | `transitionTo()`: animates what's on screen to the current settings |
| | `export.js` | PNG export |
| features | `interaction.js` | map tooltips, hit testing, pan/pinch/wheel zoom |
| | `legend.js` | the vote-share curve, range selection, snapping and scale zoom |
| drawing | `render.js` | the map canvas and fitting the map around the overlays, Canvas drawing, path caches, the contiguous-mode extent bitmap, descriptions of moving frames |
| | `motion.js` | the paint workers: hands them moving frames in rows, keeps large arrays there, collects the pictures |
| state | `state.js` | settings (`st`), shared state (`app`), what's on screen (`scene`), county/state unit helpers, comparison rings and outlines |
| basics | `data.js` | loading `core.bin`, vertex decoding, circle/cartogram layouts, shared-arc geometry and state structures |
| | `color.js` | OKLab math and the blue–red color lookup table |
| | `format.js` | number and label formatting |
| | `aux-drag.js` | context-menu suppression after right/middle-button drags |
| | `kernel.js` | loads `map.wasm` and hands out its memory |
| worker | `paint-worker.js` | runs in each paint worker, not on the page |
| | `painter.js` | draws rows of a described frame with the kernel; the frame format is documented at its top |

A lower module never calls up. When something low-level needs to trigger something higher up, the higher module does the coordinating. For example, `render.js` only resizes the map, and `main.js` resizes the map, the chip row's edge fades and the curve. Likewise, `go()` lives in `ui.js` because it refreshes the controls before starting the animation.

**Where state lives**:
- **`st`** (`state.js`): what the user picked, i.e. contest, size, shape, rings, color, granularity, borders and `region` (one state's FIPS code, or null).
- **`app`** (`state.js`): state several modules change, i.e. canvas size, `view`/`fit` (and `box`, the map-space extent `fit` frames, and `baseK`, the whole-country `fit.k`), `sel`, `hl`, the curve selection (`selBand`, `preview`, `xr`), `interacting` and `colorVer`. Code reads and writes it as `app.view`, `app.sel` and so on.
- **`scene`** (`state.js`): what's on screen (`disp`, `colT`, `ringC`…). Only `transition.js` changes it; `render.js` draws it.
- **Everything else** belongs to the one module that changes it, and others import it read-only. For example, `data.js` owns the loaded data (`D`, `NC`…).
- **Adding something new.** If one module changes it, keep it there and export it. If several do, add it to `app`. Put it as low as it can go: in the lowest layer that everything using it can import from.

**Debug handle**: `window.pollkadot` reads `app` and `scene` fields and any exported value, all live: `pollkadot.disp`, `pollkadot.go()`, `pollkadot.st.metric = 'gdp'`. It can also assign `app` and `scene` fields, e.g. `pollkadot.view = { k: 1, x: 0, y: 0 }`. The Playwright tests use it, and it's handy in the browser console.

Code is formatted with Prettier (`npm run format`, settings in `.prettierrc.json`).

- **Loading**: `getBin(path)` fetches a `.bin` and gunzips it with `DecompressionStream`. `core.bin` loads first, then shape variants and circle layouts load lazily when needed. `places.bin` (the tooltip's city list) loads after the first map is drawn; until it arrives, or if it fails, the tooltip just has no city list.
- **Geometry**: one shared-arc topology. Each variant (geographic or a contiguous cartogram) is just a vertex array on the same arcs, so morphing is a per-vertex lerp. Simplification is the union of DP masks across all variants, so every variant uses the same point set.
- **Projection**: Census Albers USA (d3-style composite), precomputed in the pipeline.
- **Rendering**: Canvas2D for the still map and for most dragging and zooming, and the drawing kernel in workers for transitions.
  - **In motion** (transitions, and zooming or panning when there's no ready-made picture yet), `draw()` describes the frame (`describeFrame`) and the paint workers draw it with `map.wasm`. `paintScene` and `describeFrame` must stay in step: whatever one draws, the other has to draw too. Without workers, WebAssembly or SIMD, `motionReady()` stays false and `paintScene` draws moving frames as well, with the cheaper paths below. See [BLOOD.md](BLOOD.md).
  - **When it stops**, the last frame from the workers stays up while `settle()` works out the still map (`gather`) in steps of at most 5 ms, then paints it with the canvas and swaps it in. `scene.moving` is true during a transition, and `pollkadot.animating` stays true until the still map is up, which is what the tests wait for. All canvas calls of one picture have to be in one task: with a GPU, Chrome finishes a canvas after every task, and edges on either side of that come out differently.
  - `lookForSeams()` checks once whether the browser's canvas leaves faint lines between shapes that touch, and the kernel does the same.
  - `renderBase`/`paintScene(k, part, ready)` draws fills grouped by color into cached `Path2D`s (`groupPaths`), then white lines.
  - In contiguous mode, panning and zooming reuse a whole-map extent bitmap for fills (`buildExtent`/`EXT`) and stroke lines live, so the bitmap never drifts out of alignment.
  - **Circles in place** blends overlaps per pixel in OKLab, weighted by votes (`drawCirclesBlended`, lower resolution while interacting, mixed in the workers by `mixInWorkers`).
  - Draws are coalesced with `requestDraw` (one per animation frame). `markInteracting` switches to the cheap paths while the user is interacting.
- **Transitions**: `transitionTo()` picks a strategy (radii-only, stay, morph or fade) based on what changed. Rings/outlines come from `computeCompare`, `ringExpanded` and `outlineExpanded`.
- **Color**: OKLab interpolation between fixed red and blue endpoints through a LUT.
- **Legend curve**: weighted KDE (`computeCurve`/`drawLegend`), range selection with snapping (`snap`, `setBand`), wheel zoom and right/middle-drag pan. `auxDrag` suppresses the context menu after aux-button drags, even when the button is released outside the element.
- **One state** (`st.region`): the map stays the national layout. `visFor()` gives each county an opacity (`scene.vis`, folded into `hf(i)`), so other states fade out, and `regionBox()` gives the extent the camera frames (`app.box`, through `fitBox()`). `transitionTo()` moves the camera along a zoom-out-and-in path (`camPath`) and resets the user's zoom when the state changes. `unitSkip()` and `inRegion()` limit the vote bar, the curve, the tooltips' shares and the rings to the state's counties. Lines are drawn per visible state (`stArcs`, `stAllArcs`), and line detail follows the zoom relative to the whole country (`app.baseK`). States granularity is unavailable while a state is picked.
- **Export**: `renderExport()` re-renders the full map off-screen and ignores zoom, hover and selection. `exportName()` builds the file name and `downloadBlob` saves it through an `<a download>` link.
- **URL hash**: `#<year>-<race>` (for example `#2024-pres`) picks the contest; `#2024-pres/pa` also limits the view to one state (`readHash`/`writeHash` in `ui.js`).

## Tests

The tests use Playwright (Chromium) against a local server, by default `http://localhost:8000`. To test against a server on another port, set `BASE_URL`, for example `BASE_URL=http://localhost:8765 npm test`.

```bash
npm install && npx playwright install chromium
npm run serve &
npm run check:imports # no import loops between modules
npm run check:wasm    # site/map.wasm matches its source in wasm/
npm run test:wasm     # the drawing kernel: overlapping circles against the original JavaScript, and random frames
npm test              # sweep.js: every contest × metric × shape × rings × color × granularity, single states; screenshots → build/sweep/
npm run test:pan      # pantest.js: pan/zoom frame times, cursor, context-menu suppression
npm run test:export   # exptest.js: PNG export and download
```

`sweep.js` fails on any console error, any blank or misaligned render, or any broken control state.

## Screenshots and PR evidence

| Command | What it does |
| --- | --- |
| `npm run capture -- <options>` | Screenshots `main` (or `--before <ref>`) and this checkout's `site/` with the same contest, settings and color scheme. Images go to `build/capture/`, or with `--keep` to the kept evidence folder. Options are at the top of `scripts/capture.mjs`. |
| `npm run pr-evidence` | Uploads `build/pr-evidence/` as the branch's PR evidence (see [CONTRIBUTING.md](CONTRIBUTING.md#pr-evidence)). |
| `npm run pr-evidence:fetch` | Downloads the branch's current evidence into an empty `build/pr-evidence/`. |

`capture` needs no server or extra checkout: it reads the ref's `site/` with `git archive`, keeps it in memory, and serves both sides on free local ports until it finishes. It waits for the map the way the tests do (`pollkadot.disp && !pollkadot.animating`).

**Kept evidence.** Images shown in a chat (T3 Code reads them from disk every time it shows the message) are kept in the main checkout's `build/evidence/<worktree folder>/`, or `build/evidence/main/` for the main checkout itself. The folder outlives the worktree, and nothing cleans it up: never delete it, or clear `build/` in the main checkout wholesale, since old chats would show broken images. `capture --keep` adds `-2`, `-3` and so on to a name rather than replacing a file.

**Evidence refs.** Each branch's evidence is a commit at `refs/pr-evidence/branches/<branch>`, outside every branch. The [PR evidence workflow](.github/workflows/pr-evidence.yml) pins it as `refs/pr-evidence/pulls/<number>` and fills the PR's Preview section between `<!-- pr-evidence:start sha=... -->` and `<!-- pr-evidence:end -->` markers. When the PR merges, the workflow deletes the branch's ref, since the pinned copy stays. To check what it would write without changing anything:

```bash
GITHUB_TOKEN=$(gh auth token) GITHUB_REPOSITORY=zmm2025/Pollkadot PR_NUMBER=8 DRY_RUN=1 node .github/scripts/pr-evidence.mjs
```

## Deployment

GitHub Pages deploys through Actions (`.github/workflows/pages.yml`). Every push to `main` uploads `site/` as-is.

One-time setup:

1. Repo **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. **Custom domain**: `pollkadot.zain.build`. `site/CNAME` already contains it. Tick **Enforce HTTPS** once the certificate has been issued, which can take up to an hour.
3. DNS at Namecheap (**Domain List → zain.build → Advanced DNS**): add a **CNAME Record**, Host `pollkadot`, Value `zmm2025.github.io.`, TTL Automatic.
4. Optional: verify `zain.build` under GitHub **Settings → Pages → Verified domains** so no one else can claim subdomains.

## Known issues / TODO

- **2026 results**: there are no 2026 contests yet. The site only shows results built into `site/data`, so 2026 races appear once their results are added to the pipeline. Once states certify (December 2026), they can be added the same way as the patches (official state results, `data/results/patches/`), then replaced by MIT's 2026 precinct data when the weekly check reports it. The 2026 population and Senate weights, cartograms and circle layouts are already built.
- **House before 2016**: no free source has House results by county for earlier years.
- The contiguous cartogram plus state outlines at full-map zoom is the slowest frame (about 45–55 ms in headless Chromium). Possible fixes: decimate outlines further while interacting, or use OffscreenCanvas/WebGL.
- Mobile: touch pan/zoom works through pointer events. Phones (≤640px) use the same layout with a two-line header, full-width legend and full-width chip menus over a dimmed map.
