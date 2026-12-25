"""Builds the compiled pipeline steps: build/native/pollkadot-native, which carto2.py, dorling.py
and simplify.py run when it's there. Needs Blood (https://blood-lang.org) on PATH, or BLOOD=path.
A .json file next to the program ties it to its source, so that an old one isn't used by mistake.
usage: python -P pipeline/native/build.py [--test]     --test also runs the unit tests"""
import json, os, shutil, subprocess, sys

here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(here), 'cartogram'))
import native
blood = shutil.which(os.environ.get('BLOOD', 'blood'))
if blood is None:
    sys.exit('Blood is not installed, or not on PATH. Get it from https://blood-lang.org, or set BLOOD to the path of the program.\n'
             'The pipeline also works without it: every step then runs in Python.')
out = native.BUILT; os.makedirs(os.path.dirname(out), exist_ok=True)
source = native.digests(__file__)['source']
steps = [['build', 'native.main', '-o', out + '.new']] + ([['test']] if '--test' in sys.argv else [])
for args in steps:
    if subprocess.run([blood, *args], cwd=here).returncode: sys.exit(f'blood {args[0]} failed')
if native.digests(out + '.new')['source'] != source: sys.exit('The source changed during the build. Build it again.')
os.replace(out + '.new', out)
with open(out + '.json', 'w', encoding='utf-8') as f: json.dump(native.digests(out), f)
print('built', os.path.relpath(out))
