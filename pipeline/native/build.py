"""Builds the compiled pipeline steps: build/native/pollkadot-native, which carto2.py, dorling.py
and simplify.py run when it's there. Needs Blood (https://blood-lang.org) on PATH, or BLOOD=path.
usage: python -P pipeline/native/build.py [--test]     --test also runs the unit tests"""
import os, shutil, subprocess, sys

here = os.path.dirname(os.path.abspath(__file__)); root = os.path.dirname(os.path.dirname(here))
blood = shutil.which(os.environ.get('BLOOD', 'blood'))
if blood is None:
    sys.exit('Blood is not installed, or not on PATH. Get it from https://blood-lang.org, or set BLOOD to the path of the program.\n'
             'The pipeline also works without it: every step then runs in Python.')
out = os.path.join(root, 'build', 'native', 'pollkadot-native' + ('.exe' if os.name == 'nt' else ''))
os.makedirs(os.path.dirname(out), exist_ok=True)
steps = [['build', 'native.main', '-o', out + '.new']] + ([['test']] if '--test' in sys.argv else [])
for args in steps:
    if subprocess.run([blood, *args], cwd=here).returncode: sys.exit(f'blood {args[0]} failed')
os.replace(out + '.new', out); print('built', os.path.relpath(out))
