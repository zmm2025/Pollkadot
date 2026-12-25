"""Compares the compiled pipeline steps (pipeline/native) with the original Python on real inputs.

  python -P pipeline/tests/native_check.py            a few minutes: short runs of every step
  python -P pipeline/tests/native_check.py --all      also remakes every map and layout in data/ that the
                                                      Python reproduces, and compares the files byte for byte
  python -P pipeline/tests/native_check.py --python METRIC_KEY ...
                                                      also solves these maps and layouts in Python at full
                                                      length (minutes each), for example ev_2016

Everything goes to build/native-check/. Nothing under data/ is touched. Exits with 1 on any mismatch.
"""
import argparse, csv, filecmp, glob, json, os, shutil, subprocess, sys, time
import numpy as np
sys.path.insert(0, 'pipeline/cartogram')
import native

ap = argparse.ArgumentParser(); ap.add_argument('--all', action='store_true'); ap.add_argument('--python', nargs='+', default=[])
args = ap.parse_args(); OUT = 'build/native-check'; TOPO = 'data/geometry/topo_s.pkl'
exe = native.program()
if exe is None: sys.exit('The compiled program is missing. Build it with python -P pipeline/native/build.py')
bad = []; T0 = time.time(); shutil.rmtree(OUT, ignore_errors=True); os.makedirs(OUT)

def report(name, ok, note=''):
    if not ok: bad.append(name)
    print(f'{time.time()-T0:5.0f}s {"ok  " if ok else "FAIL"} {name}{": " + note if note else ""}', flush=True)

def carto(options, use_native):
    """Runs carto2.py as a user would. A silent switch to Python would make the check pointless."""
    env = {**os.environ, 'POLLKADOT_NATIVE': exe if use_native else '0', 'PYTHONUTF8': '1'}; t = time.time()
    r = subprocess.run([sys.executable, '-P', 'pipeline/cartogram/carto2.py', TOPO, *options], env=env, capture_output=True, text=True, encoding='utf-8')
    if r.returncode or 'using Python instead' in r.stderr: print(r.stdout + r.stderr); return None
    return time.time() - t

def compare(name, a, b, move=0.0, slip=0.0):
    """Two saved maps. move is the most a vertex may differ (map units), slip the same for the error history."""
    a, b = np.load(a), np.load(b); d = float(np.abs(a['xy'].astype(float) - b['xy']).max()); h = float(np.abs(a['hist'] - b['hist']).max())
    same = all(np.array_equal(a[k], b[k]) for k in ('xy', 'err', 'hist'))
    report(name, same or (d <= move and h <= slip), 'identical' if same else f'vertices differ by up to {d:.2g} map units, errors by up to {h:.2g}')

def weights(metric, key): return f'data/weights/pop/pop_{key}.csv' if metric == 'pop' else f'data/weights/w/{metric}_{key}.csv'

# ---------- cosine transform: every bit ----------
from scipy.fft import dct, idct
rng = np.random.default_rng(1)
for n in (1024, 743):
    x = rng.normal(size=(n, 4)); one = int(np.float64(1.0).view('<u8'))   # scale 1, as two halves of its bits
    for kind, scipys, norm in ((2, dct, 'backward'), (3, idct, 'forward')):
        y = native.run('dct', [native.ints([kind, one >> 32, one & 0xffffffff]), native.floats(x)])[0].reshape(n, 4)
        report(f'cosine transform {scipys.__name__}, length {n}', np.array_equal(y, scipys(x, norm=norm, orthogonalize=True, axis=0)), 'every bit')

# ---------- solver: the smaller grid keeps Python quick, but its transform isn't bit-exact ----------
small = ['--grid', '256', '--s1iters', '1', '--s3iters', '1', '--iters', '1']
for name, options, move, slip in (('free', ['--init', 'data/cartograms/contig_pop_2008.npz', '--keep-best', '--iters', '2'], 1e-4, 1e-8),
                                  ('staged', [], 1e-4, 1e-8), ('anchored', [], 0.05, 1e-3)):
    files = [f'{OUT}/{name}_{who}.npz' for who in ('python', 'native')]
    secs = [carto([weights('pop', '2006'), f, '--mode', name, *small, *options], k == 1) for k, f in enumerate(files)]
    if None in secs: report(f'solver, {name}', False, 'did not run'); continue
    compare(f'solver, {name}, small grid', *files, move, slip)

def jobs(want):
    """Lines of maps.txt whose name is in want."""
    lines = [l.split() for l in open('pipeline/cartogram/maps.txt', encoding='utf-8') if l.strip() and l[0] != '#']
    return [w for w in lines if os.path.basename(w[1])[7:-4] in want]
def solve(want, folder):
    with open(f'{OUT}/{folder}.txt', 'w') as f: f.writelines(' '.join(w) + '\n' for w in jobs(want))
    # start maps come from data/, not from this run
    return carto(['--jobs', f'{OUT}/{folder}.txt', '--out-dir', f'{OUT}/{folder}'], True) is not None

# Maps and layouts made by the current code. The older ones come from inputs that have changed since,
# so the Python doesn't reproduce them either; --python checks those.
MAPS = ['pop_2000', 'pop_2002', 'pop_2004', 'pop_2006', *(f'senate_{y}' for y in range(2000, 2015, 2)), 'ev_2000', 'ev_2004', 'edu_2000',
        *(f'gdp_{y}' for y in (2001, 2002, 2004, 2006)), *(f'votes_{y}' for y in (2000, 2004, 2012, 2020, 2024))]
STAGED = [*(f'pop_{y}' for y in range(2008, 2027, 2)), *(f'senate_{y}' for y in range(2016, 2027, 2))]
want = MAPS + STAGED if args.all else ['pop_2006']
if solve(want, 'maps'):
    for name in want:
        # rounding differed when the staged ones were made; Senate 2024 passes through one bad iteration
        move, slip = (0, 0) if name in MAPS else (0.3, 1e-4) if name == 'senate_2024' else (1e-4, 1e-8)
        compare(f'map {name} against data/', f'data/cartograms/contig_{name}.npz', f'{OUT}/maps/contig_{name}.npz', move, slip)
else: report('maps', False, 'did not run')

# ---------- circles ----------
import dorling as dl
scales = json.load(open('data/circles/circle_meta.json'))['scales']
def job(name):
    metric, key = name.split('_', 1)
    if metric == 'land': return dl.AREA, scales['land']
    d = {r['fips']: float(r['pop']) for r in csv.DictReader(open(weights(metric, key)))}; return np.array([d.get(f, 0.0) for f in dl.T['ids']]), scales[metric]
def pack(names, iters, use_native):
    os.environ['POLLKADOT_NATIVE'] = exe if use_native else '0'
    return [np.stack(z) for z in dl.layouts([job(n) for n in names], iters=iters)]
some = ['pop_2010', 'gdp_2024']
for name, a, b in zip(some, pack(some, 100, False), pack(some, 100, True)): report(f'circles {name}, 100 rounds', np.array_equal(a, b), 'every bit')
names = MAPS + ['land_all'] if args.all else ['pop_2006', 'land_all']
for name, z in zip(names, pack(names, 2500, True)):
    report(f'circles {name} against data/', np.array_equal(z.astype(np.float32), np.load(f'data/circles/circ_{name}.npy')), 'every bit')

# ---------- outlines ----------
from simplify import dp_keep
b = np.load('data/cartograms/base.npz'); offs = b['base_offs']
maps = [b['base_xy'], np.load('data/cartograms/contig_gdp_2024.npz')['xy'], np.load('data/cartograms/contig_pop_2008.npz')['xy']]
os.environ['POLLKADOT_NATIVE'] = exe; fast = dp_keep(offs, maps, 0.12); os.environ['POLLKADOT_NATIVE'] = '0'
report('simplified outlines', np.array_equal(fast, dp_keep(offs, maps, 0.12)), f'{int(fast.sum())} of {len(fast)} points kept by both')

# ---------- full-length Python runs ----------
for name in args.python:
    os.environ.pop('POLLKADOT_NATIVE', None); metric, key = name.split('_', 1); w = jobs([name])
    if w:
        files = [f'{OUT}/full_{who}_{name}.npz' for who in ('python', 'native')]
        secs = [carto([w[0][0], f, *w[0][2:]], k == 1) for k, f in enumerate(files)]
        if None in secs: report(f'map {name}, full length', False, 'did not run')
        else: compare(f'map {name}, full length ({secs[0]:.0f} s in Python, {secs[1]:.1f} s native)', *files)
    a, c = pack([name], 2500, False)[0], pack([name], 2500, True)[0]; report(f'circles {name}, full length', np.array_equal(a, c), 'every bit')

print('\nEverything matches.' if not bad else f'\n{len(bad)} mismatches: ' + ', '.join(bad)); sys.exit(bool(bad))
