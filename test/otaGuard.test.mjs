// scripts/ota-guard.mjs as the EAS Update workflow runs it: exit code + $GITHUB_OUTPUT.
// The contract that matters: a guard that BREAKS (exit 2) must be distinguishable from
// "native change" (exit 3) — the workflow fails red on the former and stays green on
// the latter. Node's own crash code (1) must never be produced on purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = join(ROOT, 'scripts', 'ota-guard.mjs');

function guard(...args) {
  const dir = mkdtempSync(join(tmpdir(), 'ota-guard-'));
  const outFile = join(dir, 'output');
  const sumFile = join(dir, 'summary');
  writeFileSync(outFile, '');
  writeFileSync(sumFile, '');
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT, encoding: 'utf8',
    env: { ...process.env, GITHUB_OUTPUT: outFile, GITHUB_STEP_SUMMARY: sumFile },
  });
  return { status: r.status, output: readFileSync(outFile, 'utf8').split('\n').filter(Boolean), summary: readFileSync(sumFile, 'utf8') };
}

// A minimal project directory (app.json + package.json, no node_modules).
function project(edit = (x) => x) {
  const dir = mkdtempSync(join(tmpdir(), 'ota-base-'));
  const app = JSON.parse(readFileSync(join(ROOT, 'app.json'), 'utf8'));
  writeFileSync(join(dir, 'app.json'), JSON.stringify(edit(app)));
  cpSync(join(ROOT, 'package.json'), join(dir, 'package.json'));
  return dir;
}

test('identical head and baseline: exit 0, safe=true', () => {
  const r = guard('--head', ROOT, '--base', ROOT);
  assert.equal(r.status, 0, r.summary);
  assert.deepEqual(r.output, ['safe=true', 'reason=ota-safe']);
});

test('a different app version is a native change: exit 3, safe=false — never exit 1', () => {
  const base = project((app) => { app.expo.version = '0.0.1'; return app; });
  const r = guard('--head', ROOT, '--base', base);
  assert.equal(r.status, 3, r.summary);
  assert.deepEqual(r.output, ['safe=false', 'reason=native-change']);
  assert.match(r.summary, /needs a new build/);
});

test('missing --base: exit 2, reason=guard-error', () => {
  const r = guard('--head', ROOT);
  assert.equal(r.status, 2);
  assert.deepEqual(r.output, ['safe=false', 'reason=guard-error']);
});

test('an internal error (unreadable baseline) is exit 2, not the native-change outcome', () => {
  const r = guard('--head', ROOT, '--base', join(tmpdir(), 'ota-guard-does-not-exist'));
  assert.equal(r.status, 2);
  assert.deepEqual(r.output, ['safe=false', 'reason=guard-error']);
  assert.match(r.summary, /could not decide/);
  assert.doesNotMatch(r.summary, /needs a new build/);
});

test('a broken app.json or a missing fingerprint library is exit 2 as well', () => {
  const broken = project();
  writeFileSync(join(broken, 'app.json'), '{ not json');
  assert.equal(guard('--head', ROOT, '--base', broken).status, 2);
  // head without node_modules: require('@expo/fingerprint') throws
  const bare = project();
  const r = guard('--head', bare, '--base', ROOT);
  assert.equal(r.status, 2);
  assert.deepEqual(r.output, ['safe=false', 'reason=guard-error']);
});
