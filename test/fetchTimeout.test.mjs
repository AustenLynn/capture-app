import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchWithTimeout, timeoutFor, TimeoutError, TIMEOUT_MS, TIMEOUT_RPC_MS } from '../src/sync/fetchTimeout.ts';

// a fetch that never answers until its signal aborts — like a dead mobile link
const hang = (_input, init) => new Promise((_, reject) => {
  init.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
});

test('a request that never answers is aborted with a Spanish TimeoutError', async () => {
  const f = fetchWithTimeout(hang, () => 20);
  await assert.rejects(() => f('https://x.supabase.co/rest/v1/cat_especie'),
    (e) => e instanceof TimeoutError && /Sin respuesta del servidor/.test(e.message));
});

test('a fast response passes through untouched, with init preserved', async () => {
  let seen;
  const f = fetchWithTimeout(async (input, init) => { seen = { input, init }; return { ok: true }; }, () => 1000);
  assert.deepEqual(await f('https://x/y', { method: 'POST', headers: { a: '1' } }), { ok: true });
  assert.equal(seen.init.method, 'POST');
  assert.deepEqual(seen.init.headers, { a: '1' });
  assert.ok(seen.init.signal instanceof AbortSignal);
});

test('real network errors are not turned into timeouts', async () => {
  const f = fetchWithTimeout(async () => { throw new TypeError('Network request failed'); }, () => 1000);
  await assert.rejects(() => f('https://x/y'), /Network request failed/);
});

test("the caller's own abort signal still works", async () => {
  const f = fetchWithTimeout(hang, () => 10_000);
  const ctrl = new AbortController();
  const p = f('https://x/y', { signal: ctrl.signal });
  ctrl.abort();
  await assert.rejects(p, (e) => e.name === 'AbortError' && !(e instanceof TimeoutError));
});

test('the sync RPC gets the longer deadline', () => {
  assert.equal(timeoutFor('https://x.supabase.co/rest/v1/rpc/crear_faena_completa'), TIMEOUT_RPC_MS);
  assert.equal(timeoutFor('https://x.supabase.co/rest/v1/cat_especie?select=id'), TIMEOUT_MS);
  assert.equal(timeoutFor('https://x.supabase.co/auth/v1/token?grant_type=refresh_token'), TIMEOUT_MS);
  assert.ok(TIMEOUT_RPC_MS > TIMEOUT_MS);
});
