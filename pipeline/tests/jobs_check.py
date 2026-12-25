"""Checks the order carto2.py --jobs works in, with a stand-in for the solver. Takes a second or two.
usage: python -P pipeline/tests/jobs_check.py"""
import io, os, contextlib, shlex, sys, threading
sys.path.insert(0, 'pipeline/cartogram')
import jobs as J


def run(list_, width, fails=()):
    """Runs the jobs with a stand-in that checks its start is finished. Returns (results, order of starting)."""
    lock = threading.Lock(); began = []; made = set(); out = []
    names = {J.same(o) for o, _ in list_}
    def work(i):
        o, start = list_[i]
        with lock:
            began.append(o); assert not start or J.same(start) not in names or J.same(start) in made, f'{o} began before {start}'
        if o in fails: raise RuntimeError('no luck')
        with lock: made.add(J.same(o))
        return True
    # a deadlock must fail this check, not hang it
    t = threading.Thread(target=lambda: out.append(J.run(list_, work, width)), daemon=True); t.start(); t.join(20)
    assert out, f'still waiting after 20 seconds with {width} threads, having begun {began}'
    return out[0], began


def refuses(list_, words):
    try: J.starts(list_)
    except ValueError as e: assert words in str(e), str(e); return
    raise AssertionError(f'accepted {list_}')


# every job of the real list, in place, where many start from a later one
real = []
for line in open('pipeline/cartogram/maps.txt', encoding='utf-8'):
    w = shlex.split(line, comments=True)
    if w: real.append((w[1], w[w.index('--init')+1] if '--init' in w else None))
for width in (1, 2, 4):
    done, began = run(real, width); assert all(done) and sorted(began) == sorted(o for o, _ in real)

# four jobs that wait for the last one, and one that waits for them
late = [('a', 'z'), ('b', 'z'), ('c', 'z'), ('d', 'z'), ('e', 'a'), ('z', None)]
for width in (1, 4): assert run(late, width)[0] == [True]*6

# whatever starts from a failed job is skipped, and so is what starts from that
with contextlib.redirect_stderr(io.StringIO()): done, began = run([('a', 'z'), ('b', 'a'), ('c', None), ('z', None)], 2, fails=('z',))
assert done == [None, None, True, False] and sorted(began) == ['c', 'z']

refuses([('a', 'a')], 'starts from itself')
refuses([('a', 'c'), ('b', 'a'), ('c', 'b')], 'by way of other jobs')
refuses([('x/a', None), (os.path.join('x', '.', 'a'), None)], 'two jobs make')
assert J.starts([('d', 'a'), ('a', 'b'), ('b', 'elsewhere')]) == [1, 2, None]
print(f'ok: {len(real)} maps and the made-up cases run in the right order')
