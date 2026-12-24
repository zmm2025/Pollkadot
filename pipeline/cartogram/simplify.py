"""Douglas-Peucker on topology arcs (endpoints kept => shared borders stay shared).
usage: simplify.py in.pkl out.pkl tol"""
import os, pickle, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import native

def dp_mask(P, tol):
    n = len(P); keep = np.zeros(n, bool); keep[0] = keep[-1] = True
    if n <= 2: return keep
    closed = np.allclose(P[0], P[-1])
    stack = []
    if closed:
        # split closed ring at farthest point from start
        d = np.hypot(*(P - P[0]).T); m = int(np.argmax(d)); keep[m] = True
        stack = [(0, m), (m, n-1)]
    else:
        stack = [(0, n-1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2: continue
        A, B = P[a], P[b]; seg = P[a+1:b]
        dx, dy = B - A; L = np.hypot(dx, dy)
        if L == 0: d = np.hypot(*(seg - A).T)
        else: d = np.abs(dx*(seg[:, 1]-A[1]) - dy*(seg[:, 0]-A[0]))/L
        i = int(np.argmax(d))
        if d[i] > tol:
            m = a+1+i; keep[m] = True; stack += [(a, m), (m, b)]
    return keep

def dp_keep(offs, maps, tol):
    """Which vertices any of the maps needs: dp_mask of every arc of every map, combined.
    offs holds where each arc starts in a map's vertices. Runs in the compiled program when it is built."""
    kinds = [np.concatenate([np.empty(0, t)] + [m.reshape(-1) for m in maps if m.dtype == t]) for t in ('<f8', '<f4')]
    if sum(k.size for k in kinds) == sum(m.size for m in maps):
        out = native.run('dpmask', [native.ints(offs), native.floats([tol]), *kinds])
        if out is not None: return out[0].astype(bool)
    keep = np.zeros(offs[-1], bool)
    for s, e in zip(offs[:-1], offs[1:]):
        for m in maps: keep[s:e] |= dp_mask(m[s:e], tol)
    return keep

if __name__ == '__main__':
    T = pickle.load(open(sys.argv[1], 'rb')); tol = float(sys.argv[3])
    offs = native.offsets(T['arcs']); keep = dp_keep(offs, [np.concatenate(T['arcs'])], tol)
    T['arcs'] = [a[keep[s:e]] for a, s, e in zip(T['arcs'], offs[:-1], offs[1:])]
    # closed arcs must keep >=4 points (3 distinct) to remain a polygon
    print('points after', sum(len(a) for a in T['arcs']))
    pickle.dump(T, open(sys.argv[2], 'wb'))
