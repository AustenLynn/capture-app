import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scanText, scanFile } from '../scripts/check-secrets.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/check-secrets.mjs', import.meta.url));

const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload) => `${b({ alg: 'HS256', typ: 'JWT' })}.${b(payload)}.c2lnbmF0dXJlLXNpZ25hdHVyZQ`;
const ANON = jwt({ iss: 'supabase', ref: 'abcdefghijklmnop', role: 'anon', iat: 1, exp: 2 });
const SERVICE = jwt({ iss: 'supabase', ref: 'abcdefghijklmnop', role: 'service_role', iat: 1, exp: 2 });
const rules = (t) => scanText(t).map((f) => f.rule);
// Secret-SHAPED fixtures are assembled at runtime, never written as one literal: this
// file is itself scanned by `check-secrets.mjs --git` in CI, and a literal fixture
// would be a (false) finding there. Keep it that way when adding cases.
const glue = (...parts) => parts.join('');

test('the anon key and ordinary code are allowed', () => {
  assert.deepEqual(rules(`const k = "${ANON}"; const url = "https://abc.supabase.co";`), []);
  assert.deepEqual(rules('SUPABASE_SERVICE_ROLE_KEY=   # never put it here'), []);
  assert.deepEqual(rules('the service-role key must NEVER go here; EXPO_TOKEN: ${{ secrets.EXPO_TOKEN }}'), []);
  assert.deepEqual(rules('eyJub3QiOiJhIGp3dCJ9.not.ajwt'), []);
});

test('a service-role JWT is caught wherever it sits', () => {
  assert.deepEqual(rules(`x="${SERVICE}"`), ['supabase-service-role-jwt']);
  assert.deepEqual(rules(`\u0000\u0001${SERVICE}\u0002binary`), ['supabase-service-role-jwt']);
});

test('other privileged material is caught', () => {
  assert.deepEqual(rules(glue('sb_', 'secret_', 'abcdefghijklmnopqrstuvwx')), ['supabase-secret-key']);
  assert.deepEqual(rules(glue('-----BEGIN ', 'PRIVATE KEY-----')), ['private-key']);
  assert.deepEqual(rules(glue('-----BEGIN RSA ', 'PRIVATE KEY-----')), ['private-key']);
  assert.deepEqual(rules('ghp_' + 'a'.repeat(36)), ['github-token']);
  assert.deepEqual(rules('AKIA' + 'A'.repeat(16)), ['aws-access-key']);
  assert.deepEqual(rules(glue('SUPABASE_SERVICE_ROLE_KEY', '=', 'abcdefghijklmnopqrstuvwxyz0123')), ['service-role-assignment']);
  assert.deepEqual(rules(glue('EXPO_TOKEN', '=', 'abcdefghijklmnopqrstuvwxyz0123456789')), ['expo-token-assignment']);
  assert.deepEqual(rules(jwt({ iss: 'supabase', role: 'authenticated' })), ['supabase-jwt-role-authenticated']);
});

test('findings never print the secret itself', () => {
  const [f] = scanText(SERVICE);
  assert.ok(!f.preview.includes(SERVICE.slice(10, 40)));
  assert.ok(f.preview.length < 40);
});

test('scanFile finds a key inside a binary file, also when stored as UTF-16', () => {
  const dir = mkdtempSync(join(tmpdir(), 'secrets-'));
  const ascii = join(dir, 'a.hbc');
  writeFileSync(ascii, Buffer.concat([Buffer.from([0xc6, 0x1f, 0xbc, 0x03, 0, 0, 255]), Buffer.from(SERVICE), Buffer.from([0, 9, 9])]));
  assert.ok(scanFile(ascii).some((f) => f.rule === 'supabase-service-role-jwt'));
  for (const pad of [0, 1]) {
    const wide = join(dir, `w${pad}.hbc`);
    writeFileSync(wide, Buffer.concat([Buffer.alloc(pad + 4, 7), Buffer.from(SERVICE, 'utf16le'), Buffer.from([1, 2])]));
    assert.ok(scanFile(wide).some((f) => f.rule === 'supabase-service-role-jwt'), `utf16 offset ${pad}`);
  }
  const clean = join(dir, 'clean.js');
  writeFileSync(clean, `export const k = "${ANON}";`);
  assert.deepEqual(scanFile(clean), []);
});

test('CLI: --git scans tracked files only, --all also untracked files that are not ignored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'secrets-repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  const run = (...a) => spawnSync(process.execPath, [SCRIPT, ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '' } });
  git('init', '-q');
  writeFileSync(join(dir, '.gitignore'), 'ignored.txt\n');
  writeFileSync(join(dir, 'clean.js'), `export const k = "${ANON}";\n`);
  git('add', '.gitignore', 'clean.js');
  assert.equal(run('--git').status, 0);
  assert.equal(run('--all').status, 0);

  // An ignored file (like .env) is never scanned; a new, not yet added file is —
  // by --all only. That is the mode to run locally before committing.
  writeFileSync(join(dir, 'ignored.txt'), SERVICE);
  assert.equal(run('--all').status, 0);
  writeFileSync(join(dir, 'new.test.mjs'), `const k = "${SERVICE}";\n`);
  assert.equal(run('--git').status, 0);
  const all = run('--all');
  assert.equal(all.status, 1);
  assert.match(all.stderr, /new\.test\.mjs\s+\[supabase-service-role-jwt\]/);
  assert.ok(!all.stderr.includes(SERVICE));

  git('add', 'new.test.mjs');
  assert.equal(run('--git').status, 1);
  assert.equal(run().status, 2);
});
