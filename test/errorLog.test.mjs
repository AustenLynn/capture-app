import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ErrorLog, toRecord, ERROR_LOG_KEY } from '../src/diagnostics/errorLog.ts';

function memKv() {
  const m = new Map();
  return {
    m,
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => { m.set(k, v); },
    removeItem: async (k) => { m.delete(k); },
  };
}

test('records are stored oldest-first with kind, message, stack and version', async () => {
  const log = new ErrorLog(memKv());
  await log.record(toRecord('render', new Error('boom'), { fatal: true, contexto: 'in <App>', version: '1.0.4', now: 5 }));
  await log.record(toRecord('promise', 'texto plano', { now: 6 }));
  const all = await log.list();
  assert.equal(all.length, 2);
  assert.deepEqual({ ...all[0], stack: undefined },
    { en: 5, tipo: 'render', fatal: true, mensaje: 'boom', stack: undefined, contexto: 'in <App>', version: '1.0.4' });
  assert.match(all[0].stack, /boom/);
  assert.equal(all[1].mensaje, 'texto plano');
  assert.equal(all[1].fatal, false);
});

test('the log is bounded: only the newest N records are kept', async () => {
  const log = new ErrorLog(memKv(), 5);
  for (let i = 0; i < 12; i++) await log.record(toRecord('js', new Error(`e${i}`), { now: i }));
  assert.deepEqual((await log.list()).map((r) => r.mensaje), ['e7', 'e8', 'e9', 'e10', 'e11']);
});

test('concurrent records do not overwrite each other', async () => {
  const log = new ErrorLog(memKv());
  await Promise.all(Array.from({ length: 10 }, (_, i) => log.record(toRecord('js', new Error(`e${i}`)))));
  assert.equal((await log.list()).length, 10);
});

test('huge messages and stacks are truncated; odd values do not throw', () => {
  const big = new Error('x'.repeat(5000));
  big.stack = 's'.repeat(50000);
  const r = toRecord('js', big);
  assert.ok(r.mensaje.length <= 501);
  assert.ok(r.stack.length <= 2001);
  const circular = {}; circular.self = circular;
  for (const v of [undefined, null, 42, { code: 'X' }, circular, Symbol('s')])
    assert.equal(typeof toRecord('js', v).mensaje, 'string');
  assert.equal(toRecord('js', { code: 'X' }).mensaje, '{"code":"X"}');
});

test('record() and list() never throw — broken or corrupt storage', async () => {
  const broken = { getItem: async () => { throw new Error('db'); }, setItem: async () => { throw new Error('db'); }, removeItem: async () => { throw new Error('db'); } };
  const log = new ErrorLog(broken);
  await log.record(toRecord('js', new Error('a')));
  assert.deepEqual(await log.list(), []);
  await log.clear();

  const kv = memKv();
  kv.m.set(ERROR_LOG_KEY, '{not json');
  const log2 = new ErrorLog(kv);
  assert.deepEqual(await log2.list(), []);
  await log2.record(toRecord('js', new Error('b')));
  assert.equal((await log2.list()).length, 1);
  await log2.clear();
  assert.deepEqual(await log2.list(), []);
});
