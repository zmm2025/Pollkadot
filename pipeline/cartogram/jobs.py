"""Runs jobs a few at a time when some of them start from a file that another one makes."""
import os, traceback
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait


def same(path): return os.path.normcase(os.path.abspath(path))


def starts(jobs):
    """jobs is a list of (output file, start file or None). Returns, for each job, the number of the
    job that makes its start file, or None. Raises ValueError if the jobs can't all be done."""
    makes = {}
    for i, (out, _) in enumerate(jobs):
        if makes.setdefault(same(out), i) != i: raise ValueError(f'two jobs make {out}')
    after = [makes.get(same(start)) if start else None for _, start in jobs]
    for i in range(len(jobs)):
        at = after[i]; steps = 0
        while at is not None and at != i and steps < len(jobs): at = after[at]; steps += 1
        if at == i: raise ValueError(f'{jobs[i][0]} starts from itself' + (', by way of other jobs' if after[i] != i else ''))
    return after


def run(jobs, work, width):
    """Calls work(i) for every job in up to `width` threads. A job is only handed to a thread once the
    job that makes its start file is done, so waiting jobs never hold a thread.

    Returns a list with True, False (work returned something false or raised) or None: skipped,
    because the job it starts from failed or was skipped."""
    after = starts(jobs); done = [None]*len(jobs); running = {}
    with ThreadPoolExecutor(width) as pool:
        def begin(i): running[pool.submit(work, i)] = i
        for i, a in enumerate(after):
            if a is None: begin(i)
        while running:
            for f in wait(running, return_when=FIRST_COMPLETED).done:
                i = running.pop(f)
                try: done[i] = bool(f.result())
                except Exception: traceback.print_exc(); done[i] = False
                if done[i]:
                    for k, a in enumerate(after):
                        if a == i: begin(k)
    return done
