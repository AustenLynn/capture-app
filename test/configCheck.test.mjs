import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig, isPrivilegedSupabaseKey } from '../src/configCheck.ts';

const jwt = (payload) => {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'HS256', typ: 'JWT' })}.${b(payload)}.c2lnbmF0dXJl`;
};
const URL_OK = 'https://abcdefghijklmnop.supabase.co';
const ANON = jwt({ iss: 'supabase', ref: 'abcdefghijklmnop', role: 'anon', iat: 1, exp: 2 });
const SERVICE = jwt({ iss: 'supabase', ref: 'abcdefghijklmnop', role: 'service_role', iat: 1, exp: 2 });

test('a real-looking config has no problems (legacy anon JWT and new publishable key)', () => {
  assert.deepEqual(validateConfig(URL_OK, ANON), []);
  assert.deepEqual(validateConfig(URL_OK, 'sb_publishable_abcdefghijklmnopqrstuvwxyz012345'), []);
});

test('missing values are reported per variable', () => {
  assert.deepEqual(validateConfig('', '').map((p) => p.variable),
    ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY']);
  assert.deepEqual(validateConfig(undefined, undefined).length, 2);
  assert.deepEqual(validateConfig('   ', ANON).map((p) => p.variable), ['EXPO_PUBLIC_SUPABASE_URL']);
});

test('the .env.example placeholders are rejected', () => {
  const p = validateConfig('https://YOUR-DEV-REF.supabase.co', 'YOUR-DEV-ANON-KEY');
  assert.equal(p.length, 2);
  assert.match(p[0].mensaje, /ejemplo/);
});

test('non-https or malformed URLs are rejected', () => {
  for (const u of ['http://abc.supabase.co', 'abc.supabase.co', 'https://', 'ftp://x.y'])
    assert.equal(validateConfig(u, ANON).length, 1, u);
});

test('a service-role key is refused — it must never ship in the app', () => {
  // (the sb_secret_ fixture is assembled at runtime: this file is scanned by check-secrets in CI)
  assert.equal(isPrivilegedSupabaseKey(SERVICE), true);
  assert.equal(isPrivilegedSupabaseKey(['sb_', 'secret_', 'abcdefghijklmnopqrstuvwxyz'].join('')), true);
  assert.equal(isPrivilegedSupabaseKey(ANON), false);
  assert.equal(isPrivilegedSupabaseKey('not-a-jwt'), false);
  const p = validateConfig(URL_OK, SERVICE);
  assert.equal(p.length, 1);
  assert.equal(p[0].variable, 'EXPO_PUBLIC_SUPABASE_ANON_KEY');
});

test('problems never echo the configured values', () => {
  const p = validateConfig('http://secret-host.example.org', SERVICE);
  assert.ok(!JSON.stringify(p).includes('secret-host'));
  assert.ok(!JSON.stringify(p).includes(SERVICE));
});
