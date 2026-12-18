// syncFaena / signOut against a fake Supabase client: the offline-vs-expired-session
// decision and the offline logout are easy to get wrong and expensive in the field.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const kv = new Map();
mock.module(new URL('../src/db/kvStorage.ts', import.meta.url).href, {
  namedExports: {
    SqliteAuthStorage: {
      getItem: async (k) => kv.get(k) ?? null,
      setItem: async (k, v) => { kv.set(k, v); },
      removeItem: async (k) => { kv.delete(k); },
    },
  },
});

// what the fake auth/rpc should answer — each test sets these
const fake = { session: null, sessionError: null, rpcError: null, signOutError: null, signOutThrows: false };
const calls = { rpc: [], signOut: [] };
let clientOptions;

mock.module('@supabase/supabase-js', {
  namedExports: {
    isAuthRetryableFetchError: (e) => e?.name === 'AuthRetryableFetchError',
    createClient: (_url, _key, options) => {
      clientOptions = options;
      return {
        auth: {
          storageKey: 'sb-test-auth-token',
          getSession: async () => ({ data: { session: fake.session }, error: fake.sessionError }),
          signOut: async (opts) => {
            calls.signOut.push(opts);
            if (fake.signOutThrows) throw new Error('boom');
            return { error: fake.signOutError };
          },
        },
        rpc: async (name, args) => { calls.rpc.push({ name, args }); return { error: fake.rpcError }; },
      };
    },
  },
});

const { initSupabase, syncFaena, signOut, SIN_CONEXION, SESION_EXPIRADA } =
  await import('../src/sync/supabaseClient.ts');
initSupabase('https://x.supabase.co', 'anon');

const reset = () => {
  Object.assign(fake, { session: null, sessionError: null, rpcError: null, signOutError: null, signOutThrows: false });
  calls.rpc.length = 0; calls.signOut.length = 0; kv.clear();
};
const SESSION = { user: { id: 'U1', is_anonymous: false } };
const PAYLOAD = { faena: { id: 'F1' }, capturas: [{ id: 'C1' }], __answers: { generales: { capitan: 'X' } } };

test('the client is created with a fetch that has a deadline, and a persisted session', () => {
  assert.equal(typeof clientOptions.global.fetch, 'function');
  assert.equal(clientOptions.auth.persistSession, true);
  assert.equal(clientOptions.auth.detectSessionInUrl, false);
});

test('syncFaena sends the payload to the RPC without __answers', async () => {
  reset(); fake.session = SESSION;
  await syncFaena(PAYLOAD);
  assert.deepEqual(calls.rpc, [{
    name: 'crear_faena_completa',
    args: { payload: { faena: { id: 'F1' }, capturas: [{ id: 'C1' }] } },
  }]);
  assert.ok('__answers' in PAYLOAD, 'the stored payload itself is not mutated');
});

test('offline with an expired access token = "sin conexión", never "sesión expirada"', async () => {
  reset();
  fake.sessionError = Object.assign(new Error('Network request failed'), { name: 'AuthRetryableFetchError' });
  await assert.rejects(() => syncFaena(PAYLOAD), (e) => e.message === SIN_CONEXION);
  assert.equal(calls.rpc.length, 0);
});

test('no session at all (revoked / lost) tells the técnico to sign in again, and sends nothing as anon', async () => {
  reset();
  await assert.rejects(() => syncFaena(PAYLOAD), (e) => e.message === SESION_EXPIRADA);
  fake.sessionError = Object.assign(new Error('Invalid Refresh Token'), { name: 'AuthApiError' });
  await assert.rejects(() => syncFaena(PAYLOAD), (e) => e.message === SESION_EXPIRADA);
  fake.sessionError = null; fake.session = { user: { id: 'A', is_anonymous: true } };
  await assert.rejects(() => syncFaena(PAYLOAD), (e) => e.message === SESION_EXPIRADA);
  assert.equal(calls.rpc.length, 0);
});

test('a server error from the RPC is thrown so the outbox keeps the faena', async () => {
  reset(); fake.session = SESSION; fake.rpcError = { message: 'unique_violation' };
  await assert.rejects(() => syncFaena(PAYLOAD), /unique_violation/);
});

test('signOut online: local scope, cached profile removed', async () => {
  reset();
  kv.set('usuario_perfil', '{"id":"U1"}'); kv.set('sb-test-auth-token', '{"access_token":"t"}');
  await signOut();
  assert.deepEqual(calls.signOut, [{ scope: 'local' }]);
  assert.equal(kv.has('usuario_perfil'), false);
  // the fake does not clear its own key (the real client does on success) → untouched by us
  assert.equal(kv.has('sb-test-auth-token'), true);
});

test('signOut offline: the stored session is removed even though the server call failed', async () => {
  for (const mode of ['error', 'throws']) {
    reset();
    kv.set('usuario_perfil', '{"id":"U1"}'); kv.set('sb-test-auth-token', '{"access_token":"t"}');
    if (mode === 'error') fake.signOutError = new Error('Network request failed'); else fake.signOutThrows = true;
    await signOut();
    assert.equal(kv.has('usuario_perfil'), false, mode);
    assert.equal(kv.has('sb-test-auth-token'), false, `${mode}: next launch must not log the previous user back in`);
  }
});
