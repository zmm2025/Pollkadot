// Builds site/map.wasm, the site's drawing kernel, from the Blood source in wasm/, and checks that the two belong together.
//
//   npm run build:wasm     compiles it (needs Blood, https://blood-lang.org) and records what it was built from
//   npm run check:wasm     fails if the source or the built file changed since. Doesn't need Blood, but where Blood is
//                          installed it also compiles again and compares the bytes
//
// The site has no build step, so the built file is committed. wasm/build.json ties it to its source.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'wasm');
const built = join(root, 'site', 'map.wasm');
const record = join(source, 'build.json');
const sha = data => createHash('sha256').update(data).digest('hex');
const blood = process.env.BLOOD || 'blood';
const command = ['build', 'map', '--target', 'wasm32-unknown-unknown', '--emit', 'cdylib'];

// Covers the source files and how they are built. The same on every system, whatever line endings the checkout uses.
function sourceHash() {
  const files = readdirSync(source, { recursive: true })
    .map(f => f.replace(/\\/g, '/'))
    .filter(f => /^\w.*\.blood$/.test(f)) // not Blood's own .blood folder
    .sort();
  const texts = files.map(f => `${f}\n${readFileSync(join(source, f), 'utf8').replace(/\r\n/g, '\n')}`);
  return sha([command.join(' '), ...texts].join('\n'));
}
const version = () => {
  const r = spawnSync(blood, ['--version'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim().split(' ')[1] : null;
};
function compile(out) {
  const r = spawnSync(blood, [...command, '-o', out], { cwd: source, stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0) fail('Blood could not build the kernel.');
}
function fail(message) {
  console.error(message);
  process.exit(1);
}

if (process.argv.includes('--check')) {
  const was = JSON.parse(readFileSync(record, 'utf8'));
  if (was.source !== sourceHash()) fail('wasm/ changed since site/map.wasm was built. Run npm run build:wasm.');
  if (was.wasm !== sha(readFileSync(built)))
    fail('site/map.wasm is not the file wasm/build.json describes. Run npm run build:wasm.');
  if (version() === was.blood) {
    const dir = mkdtempSync(join(tmpdir(), 'map-wasm-'));
    try {
      compile(join(dir, 'map.wasm'));
      if (sha(readFileSync(join(dir, 'map.wasm'))) !== was.wasm)
        fail('Building wasm/ again gives a different site/map.wasm.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    console.log('site/map.wasm matches its source, and building it again gives the same bytes.');
  } else console.log('site/map.wasm matches its source.');
} else {
  const v = version();
  if (!v) fail('Blood is not installed. Set BLOOD to its path, or put it on PATH.');
  compile(built);
  const wasm = readFileSync(built);
  writeFileSync(record, JSON.stringify({ blood: v, source: sourceHash(), wasm: sha(wasm) }, null, 2) + '\n');
  console.log(`site/map.wasm: ${wasm.length} bytes`);
}
