"""Runs the compiled versions of the slow pipeline steps (pipeline/native), when they are there.

Build them with `python -P pipeline/native/build.py`. Every caller keeps its original Python
code and uses it whenever run() returns None: the program is missing, out of date or failed, or
POLLKADOT_NATIVE=0 is set. POLLKADOT_NATIVE can also be the path of another build, which is used
as it is. Only a program that was never built is passed over without a message.
"""
import functools, glob, hashlib, json, os, struct, sys
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TAGS = {'<f8': 1, '<f4': 2, '<i8': 3, '|u1': 4}
TYPES = {v: k for k, v in TAGS.items()}


BUILT = os.path.join(ROOT, 'build', 'native', 'pollkadot-native' + ('.exe' if os.name == 'nt' else ''))


def say(message): print(message, file=sys.stderr, flush=True)


def digests(exe):
    """Hashes of the program and of its source, whatever line endings the checkout uses."""
    files = sorted(f for f in glob.glob(os.path.join(ROOT, 'pipeline', 'native', '*.blood')) if not f.endswith('_tests.blood'))
    h = hashlib.sha256()
    for f in files:
        with open(f, 'rb') as g: h.update(os.path.basename(f).encode() + b'\n' + g.read().replace(b'\r\n', b'\n'))
    with open(exe, 'rb') as g: return dict(source=h.hexdigest(), program=hashlib.sha256(g.read()).hexdigest())


@functools.cache
def find(want):
    if want == '0': return None
    if want not in ('', '1'):
        if os.path.isfile(want): return os.path.abspath(want)
        say(f'POLLKADOT_NATIVE: there is no program at {want}; using Python instead'); return None
    if not os.path.isfile(BUILT): return None
    try:
        with open(BUILT + '.json', encoding='utf-8') as f: fits = json.load(f) == digests(BUILT)
    except (OSError, ValueError): fits = False
    if fits: return BUILT
    say('The compiled solver was not built from the current source; using Python instead. Build it again with python -P pipeline/native/build.py')
    return None


def program():
    """Path of the compiled program, or None. Says why, once, if there is one that can't be used."""
    return find(os.environ.get('POLLKADOT_NATIVE', ''))


def dump(path, arrays):
    """Blocks of (type tag, count, elements, padding to 8 bytes), all little-endian."""
    with open(path, 'wb') as f:
        for a in arrays:
            a = np.ascontiguousarray(a)
            f.write(struct.pack('<QQ', TAGS[a.dtype.str], a.size)); f.write(a.data if a.size else b'')
            f.write(b'\0' * (-a.nbytes % 8))


def load(path):
    with open(path, 'rb') as f: d = f.read()
    at = 0; out = []
    while at < len(d):
        tag, n = struct.unpack_from('<QQ', d, at); a = np.frombuffer(d, TYPES[tag], n, at + 16)
        out.append(a); at += 16 + (a.nbytes + 7) // 8 * 8
    return out


def run(command, arrays, threads=None):
    """Runs one command on some arrays and returns the arrays it answers with, or None."""
    exe = program()
    if exe is None: return None
    import subprocess, tempfile
    env = {**os.environ, 'BLOOD_THREADS': str(threads)} if threads and 'BLOOD_THREADS' not in os.environ else None
    try:
        with tempfile.TemporaryDirectory(prefix='pollkadot-', ignore_cleanup_errors=True) as tmp:
            src, dst = os.path.join(tmp, 'in.bin'), os.path.join(tmp, 'out.bin')
            dump(src, arrays)
            r = subprocess.run([exe, command, src, dst], capture_output=True, text=True, errors='replace', env=env)
            if r.returncode == 0: return load(dst)
            why = (r.stderr.strip().splitlines() or [f'exit code {r.returncode}'])[0]
    except (OSError, struct.error, KeyError, ValueError) as e: why = str(e)
    say(f'native {command} failed ({why}); using Python instead'); return None


def ints(xs): return np.asarray(xs, dtype='<i8').reshape(-1)
def floats(xs): return np.asarray(xs, dtype='<f8').reshape(-1)
def offsets(parts): return np.concatenate([[0], np.cumsum([len(p) for p in parts], dtype='<i8')]).astype('<i8')


def gaussian_half(sigma):
    """scipy.ndimage.gaussian_filter's weights at distance 0, 1, 2 ... (truncate=4)."""
    r = int(4.0*sigma + 0.5); x = np.arange(-r, r+1); w = np.exp(-0.5/(sigma*sigma) * x**2)
    return (w/w.sum())[r:]


def cartogram(topo, P, state, sigmas, stages, *, grid, anchored, keep_best, taper, init=None, start=None, threads=None):
    """The whole solver loop of carto2.py.

    stages is the iteration count of the state, county and clean-up stages, and sigmas has one
    blur width per iteration. init holds another map's vertices; start is a finished state
    stage (points, arc offsets, flags). Returns a dict, or None to use Python, which is also what
    happens for a grid whose sides the exact cosine transform doesn't cover. Everything matches
    the Python bit for bit, except the county stage of the anchored mode, which solves the same
    linear system to the same tolerance by another route.
    """
    arcs = topo['arcs']; rings = [r for c in topo['polys'] for r in c]
    refs = [2*a if a >= 0 else 2*(~a) + 1 for r in rings for a in r]
    kernels = [gaussian_half(s) for s in sigmas]
    empty = np.zeros(0)
    g, offs, flag = start if start else (empty, [], empty)
    out = run('cartogram', [
        ints([grid, int(anchored), *stages, int(keep_best)]), floats([taper]),
        floats(np.concatenate(arcs)), offsets(arcs), offsets(topo['polys']), offsets(rings), ints(refs),
        floats(P), ints(state), floats(sigmas), offsets(kernels), floats(np.concatenate(kernels or [empty])),
        floats(empty if init is None else init), floats(g), ints(offs), ints(flag)], threads)
    if out is None: return None
    names = ['base_xy', 'base_offs', 'xy', 'err', 'hist', 'steps', 'secs', 'final', 'rounds', 'spent', 's1_xy', 's1_offs', 's1_flag']
    d = dict(zip(names, out))
    for k in ('base_xy', 'xy', 'hist', 's1_xy'):
        if k in d: d[k] = d[k].reshape(-1, 2)
    return d
