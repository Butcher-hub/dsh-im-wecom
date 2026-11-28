import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareRuntimeCopy } from '../lib/runtime-store.js';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-runtime-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeSource(t) {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.writeFileSync(path.join(dir, 'lib', 'host.js'), 'export async function start() {}\n');
  fs.writeFileSync(path.join(dir, 'lib', 'config.js'), 'export const value = 1;\n');
  return dir;
}

test('prepareRuntimeCopy copies lib into a fresh generation', (t) => {
  const sourceDir = makeSource(t);
  const root = path.join(tempDir(t), 'runtime');
  const first = prepareRuntimeCopy({ sourceDir, root, keep: 3 });
  assert.ok(fs.existsSync(first.entry));
  assert.ok(fs.existsSync(path.join(first.dir, 'lib', 'config.js')));
  assert.match(first.id, /^[a-z0-9]+-[a-z0-9]+$/);

  fs.writeFileSync(path.join(sourceDir, 'lib', 'host.js'), 'export async function start() { return 2; }\n');
  const second = prepareRuntimeCopy({ sourceDir, root, keep: 3 });
  assert.notEqual(first.dir, second.dir);
  const copied = fs.readFileSync(path.join(second.dir, 'lib', 'host.js'), 'utf8');
  assert.match(copied, /return 2/);
  // The first generation is still on disk until pruning.
  assert.ok(fs.existsSync(first.dir));
});

test('prepareRuntimeCopy prunes old generations', (t) => {
  const sourceDir = makeSource(t);
  const root = path.join(tempDir(t), 'runtime');
  const generations = [];
  for (let index = 0; index < 5; index += 1) {
    generations.push(prepareRuntimeCopy({ sourceDir, root, keep: 2 }));
    const stamp = new Date(Date.now() + index).toISOString();
    fs.utimesSync(generations.at(-1).dir, new Date(), new Date(stamp));
  }
  const remaining = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  assert.ok(remaining.length <= 2, `expected at most 2 generations, got ${remaining.length}`);
});

test('prepareRuntimeCopy rejects a source without host.js', (t) => {
  const dir = tempDir(t);
  const root = path.join(tempDir(t), 'runtime');
  assert.throws(() => prepareRuntimeCopy({ sourceDir: dir, root }), /host\.js/);
});
