import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Outbox, MemoryOutboxStore } from '../src/sync/outbox.ts';

test('enqueue → flush success marks sincronizado', async () => {
  const ob = new Outbox(new MemoryOutboxStore());
  await ob.enqueue('F1', { faena: { id: 'F1' } });
  const calls = [];
  const r = await ob.flush(async (p) => { calls.push(p); });
  assert.deepEqual(r, { ok: 1, fail: 0 });
  assert.equal(calls.length, 1);
  assert.equal((await ob.pendientes()).length, 0);
});

test('flush failure keeps entry pending (retryable) and records error', async () => {
  const store = new MemoryOutboxStore();
  const ob = new Outbox(store);
  await ob.enqueue('F1', { faena: { id: 'F1' } });

  let attempt = 0;
  const flaky = async () => { attempt++; if (attempt === 1) throw new Error('network down'); };

  const r1 = await ob.flush(flaky);
  assert.deepEqual(r1, { ok: 0, fail: 1 });
  const e = await store.get('F1');
  assert.equal(e.state, 'error');
  assert.equal(e.ultimoError, 'network down');
  assert.ok((await ob.pendientes()).length === 1);   // still retryable

  // second flush (reconnected) succeeds
  const r2 = await ob.flush(flaky);
  assert.deepEqual(r2, { ok: 1, fail: 0 });
  assert.equal((await store.get('F1')).state, 'sincronizado');
  assert.equal((await store.get('F1')).intentos, 2);
});

test('re-flushing a synced entry does nothing (no duplicate sends)', async () => {
  const ob = new Outbox(new MemoryOutboxStore());
  await ob.enqueue('F1', { faena: { id: 'F1' } });
  let sends = 0;
  await ob.flush(async () => { sends++; });
  await ob.flush(async () => { sends++; });   // already sincronizado → skipped
  assert.equal(sends, 1);
});

test('re-enqueue same faena id updates payload, preserves creadoEn', async () => {
  let t = 1000;
  const store = new MemoryOutboxStore();
  const ob = new Outbox(store, () => t);
  await ob.enqueue('F1', { v: 1 });
  const created = (await store.get('F1')).creadoEn;
  t = 2000;
  await ob.enqueue('F1', { v: 2 });
  const e = await store.get('F1');
  assert.equal(e.payload.v, 2);
  assert.equal(e.creadoEn, created);   // unchanged
  assert.equal(e.actualizadoEn, 2000);
});

test('descartar removes a single queued faena before sync', async () => {
  const store = new MemoryOutboxStore();
  const ob = new Outbox(store);
  await ob.enqueue('F1', { faena: { id: 'F1' } });
  await ob.enqueue('F2', { faena: { id: 'F2' } });
  assert.equal((await ob.pendientes()).length, 2);
  await ob.descartar('F1');
  assert.equal(await store.get('F1'), undefined);
  assert.deepEqual((await ob.pendientes()).map((e) => e.faenaId), ['F2']);
});

test('enqueue keeps __answers in the stored payload (for offline re-edit)', async () => {
  const store = new MemoryOutboxStore();
  const ob = new Outbox(store);
  await ob.enqueue('F1', { faena: { id: 'F1', fecha: '2026-07-09' },
                           __answers: { generales: { capitan: 'X' } } });
  const e = await store.get('F1');
  assert.deepEqual(e.payload.__answers, { generales: { capitan: 'X' } });
});

// ---- data-loss / robustness invariants ----

test('a faena left in "enviando" by a killed flush is still listed and gets re-sent', async () => {
  const store = new MemoryOutboxStore();
  const ob = new Outbox(store);
  await ob.enqueue('F1', { faena: { id: 'F1' } });
  // simulate: flush marked it enviando, then the app was killed before the outcome
  await store.upsert({ ...(await store.get('F1')), state: 'enviando' });

  assert.deepEqual((await ob.pendientes()).map((e) => e.faenaId), ['F1'], 'must stay visible');
  let sends = 0;
  const r = await ob.flush(async () => { sends++; });
  assert.deepEqual(r, { ok: 1, fail: 0 });
  assert.equal(sends, 1);
  assert.equal((await store.get('F1')).state, 'sincronizado');
});

test('one faena that always fails does not block the ones after it', async () => {
  let t = 0;
  const store = new MemoryOutboxStore();
  const ob = new Outbox(store, () => ++t);
  await ob.enqueue('BAD', { faena: { id: 'BAD' } });
  await ob.enqueue('G1', { faena: { id: 'G1' } });
  await ob.enqueue('G2', { faena: { id: 'G2' } });
  const sync = async (p) => { if (p.faena.id === 'BAD') throw new Error('unique_violation'); };

  for (let i = 0; i < 3; i++) await ob.flush(sync);
  assert.equal((await store.get('G1')).state, 'sincronizado');
  assert.equal((await store.get('G2')).state, 'sincronizado');
  const bad = await store.get('BAD');
  assert.equal(bad.state, 'error');
  assert.equal(bad.intentos, 3);
  assert.equal(bad.ultimoError, 'unique_violation');
  assert.deepEqual(bad.payload, { faena: { id: 'BAD' } }, 'payload is never dropped');
});

test('concurrent flushes share one run (double tap does not double-send)', async () => {
  const ob = new Outbox(new MemoryOutboxStore());
  await ob.enqueue('F1', { faena: { id: 'F1' } });
  let sends = 0;
  const slow = async () => { sends++; await new Promise((r) => setTimeout(r, 10)); };
  const [a, b] = await Promise.all([ob.flush(slow), ob.flush(slow)]);
  assert.equal(sends, 1);
  assert.deepEqual(a, { ok: 1, fail: 0 });
  assert.deepEqual(b, { ok: 1, fail: 0 });
  // and a later flush is a fresh run, not the memoized one
  await ob.enqueue('F2', { faena: { id: 'F2' } });
  assert.deepEqual(await ob.flush(slow), { ok: 1, fail: 0 });
  assert.equal(sends, 2);
});

test('a faena deleted while it is being sent is not resurrected', async () => {
  const store = new MemoryOutboxStore();
  const ob = new Outbox(store);
  await ob.enqueue('F1', { faena: { id: 'F1' } });
  const r = await ob.flush(async () => { await ob.descartar('F1'); });
  assert.deepEqual(r, { ok: 0, fail: 0 });
  assert.equal(await store.get('F1'), undefined);
});

test('a faena edited while it is being sent stays pending with the NEW payload', async () => {
  let t = 0;
  const store = new MemoryOutboxStore();
  const ob = new Outbox(store, () => ++t);
  await ob.enqueue('F1', { v: 1 });
  const sent = [];
  // the edit lands while the old payload is in flight — both on success and on failure
  await ob.flush(async (p) => { sent.push(p.v); await ob.enqueue('F1', { v: 2 }); });
  let e = await store.get('F1');
  assert.equal(e.state, 'pendiente', 'must not be marked sincronizado: v2 never reached the server');
  assert.equal(e.payload.v, 2);

  await ob.flush(async (p) => { sent.push(p.v); await ob.enqueue('F1', { v: 3 }); throw new Error('timeout'); });
  e = await store.get('F1');
  assert.equal(e.state, 'pendiente');
  assert.equal(e.payload.v, 3);
  assert.equal(e.ultimoError, undefined, 'the error belonged to the old payload');

  assert.deepEqual(await ob.flush(async (p) => { sent.push(p.v); }), { ok: 1, fail: 0 });
  assert.deepEqual(sent, [1, 2, 3]);
});

test('flush never throws when the local store fails, and loses nothing', async () => {
  const store = new MemoryOutboxStore();
  const ob = new Outbox(store);
  await ob.enqueue('F1', { faena: { id: 'F1' } });
  await ob.enqueue('F2', { faena: { id: 'F2' } });
  const realUpsert = store.upsert.bind(store);
  store.upsert = async (e) => { if (e.faenaId === 'F1') throw new Error('disk full'); return realUpsert(e); };
  const r = await ob.flush(async () => {});
  assert.deepEqual(r, { ok: 1, fail: 1 });
  store.upsert = realUpsert;
  assert.deepEqual((await ob.pendientes()).map((e) => e.faenaId), ['F1']);

  const broken = new Outbox({ list: async () => { throw new Error('db closed'); } });
  assert.deepEqual(await broken.flush(async () => {}), { ok: 0, fail: 0 });
});

test('purgarSincronizados removes only old, server-confirmed rows', async () => {
  let t = 1000;
  const store = new MemoryOutboxStore();
  const ob = new Outbox(store, () => t);
  await ob.enqueue('OLD', { faena: { id: 'OLD' } });
  await ob.enqueue('STUCK', { faena: { id: 'STUCK' } });
  await ob.flush(async (p) => { if (p.faena.id === 'STUCK') throw new Error('x'); });   // OLD synced @1000
  t = 5000;
  await ob.enqueue('NEW', { faena: { id: 'NEW' } });
  await ob.flush(async (p) => { if (p.faena.id === 'STUCK') throw new Error('x'); });   // NEW synced @5000
  t = 6000;
  assert.equal(await ob.purgarSincronizados(2000), 1);
  assert.equal(await store.get('OLD'), undefined);
  assert.equal((await store.get('NEW')).state, 'sincronizado');
  assert.equal((await store.get('STUCK')).state, 'error', 'unsynced rows are never purged, however old');
});
