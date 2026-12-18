// Runs the real migrations against a real SQLite (node:sqlite) through an adapter
// shaped like the slice of expo-sqlite the migrator uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate, MIGRATIONS } from '../src/db/migrations.ts';

function open() {
  const raw = new DatabaseSync(':memory:');
  const db = {
    raw,
    execAsync: async (sql) => { raw.exec(sql); },
    getFirstAsync: async (sql) => raw.prepare(sql).get() ?? null,
    getAllAsync: async (sql) => raw.prepare(sql).all(),
  };
  return db;
}
const version = (db) => db.raw.prepare('PRAGMA user_version').get().user_version;
const columns = (db, t) => db.raw.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const LATEST = Math.max(...MIGRATIONS.map((m) => m.version));

test('migration versions are unique and strictly increasing from 1', () => {
  const v = MIGRATIONS.map((m) => m.version);
  assert.deepEqual(v, v.map((_, i) => i + 1));
});

test('fresh install: creates every table and lands on the latest version', async () => {
  const db = open();
  assert.equal(await migrate(db), LATEST);
  assert.equal(version(db), LATEST);
  const tables = db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name).sort();
  assert.deepEqual(tables, ['catalogo', 'catalogo_sync', 'formulario_cache', 'kv', 'lista_opcion', 'outbox']);
  assert.ok(columns(db, 'formulario_cache').includes('nombre'));
});

test('running again is a no-op', async () => {
  const db = open();
  await migrate(db);
  db.raw.exec("INSERT INTO kv (k, v) VALUES ('a', '1')");
  assert.equal(await migrate(db), LATEST);
  assert.equal(db.raw.prepare("SELECT v FROM kv WHERE k='a'").get().v, '1');
});

test('pre-migration install (user_version 0, old schema, queued faenas) upgrades without losing a row', async () => {
  const db = open();
  // the schema as shipped before formulario_cache.nombre existed, with field data in it
  db.raw.exec(`
    CREATE TABLE outbox (faena_id TEXT PRIMARY KEY, payload TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pendiente',
      intentos INTEGER NOT NULL DEFAULT 0, ultimo_error TEXT, creado_en INTEGER NOT NULL, actualizado_en INTEGER NOT NULL);
    CREATE TABLE formulario_cache (formato_origen_id TEXT PRIMARY KEY, formulario_id TEXT NOT NULL,
      version REAL NOT NULL, definicion TEXT NOT NULL, constantes TEXT);
    CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT);
    INSERT INTO outbox VALUES ('F1', '{"faena":{"id":"F1"}}', 'pendiente', 0, NULL, 1, 1);
    INSERT INTO outbox VALUES ('F2', '{"faena":{"id":"F2"}}', 'error', 3, 'boom', 2, 3);
    INSERT INTO formulario_cache VALUES ('FMT', 'FORM', 0.8, '{"secciones":[]}', '{}');
    INSERT INTO kv VALUES ('usuario_perfil', '{"id":"U"}');
  `);
  assert.equal(version(db), 0);
  assert.equal(await migrate(db), LATEST);
  assert.ok(columns(db, 'formulario_cache').includes('nombre'));
  assert.deepEqual(
    db.raw.prepare('SELECT faena_id, state, intentos, ultimo_error FROM outbox ORDER BY creado_en').all()
      .map((r) => ({ ...r })),
    [{ faena_id: 'F1', state: 'pendiente', intentos: 0, ultimo_error: null },
     { faena_id: 'F2', state: 'error', intentos: 3, ultimo_error: 'boom' }]);
  assert.equal(db.raw.prepare('SELECT formulario_id FROM formulario_cache').get().formulario_id, 'FORM');
  assert.equal(db.raw.prepare("SELECT v FROM kv WHERE k='usuario_perfil'").get().v, '{"id":"U"}');
});

test('install already patched by the old try/ignore ALTER (nombre exists, user_version 0) upgrades cleanly', async () => {
  const db = open();
  db.raw.exec(`CREATE TABLE formulario_cache (formato_origen_id TEXT PRIMARY KEY, formulario_id TEXT NOT NULL,
    version REAL NOT NULL, definicion TEXT NOT NULL, constantes TEXT);
    ALTER TABLE formulario_cache ADD COLUMN nombre TEXT;`);
  assert.equal(await migrate(db), LATEST);
  assert.equal(columns(db, 'formulario_cache').filter((c) => c === 'nombre').length, 1);
});

test('a failing migration throws, rolls back completely and keeps the old version', async () => {
  const db = open();
  await migrate(db);
  db.raw.exec("INSERT INTO outbox VALUES ('F1', '{}', 'pendiente', 0, NULL, 1, 1)");
  const bad = [...MIGRATIONS, {
    version: LATEST + 1, nombre: 'rota',
    async up(d) {
      await d.execAsync('CREATE TABLE medio (x TEXT)');
      await d.execAsync('DELETE FROM outbox');
      await d.execAsync('ALTER TABLE no_existe ADD COLUMN y TEXT');
    },
  }];
  await assert.rejects(() => migrate(db, bad), /Migración local .* \(rota\) falló/);
  assert.equal(version(db), LATEST);
  assert.equal(db.raw.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='medio'").get().n, 0);
  assert.equal(db.raw.prepare('SELECT count(*) AS n FROM outbox').get().n, 1, 'outbox untouched');
  // and the database is still usable afterwards (no dangling transaction)
  assert.equal(await migrate(db), LATEST);
});

test('a database migrated by a newer app version is left alone (OTA rollback)', async () => {
  const db = open();
  await migrate(db);
  db.raw.exec(`PRAGMA user_version = ${LATEST + 5}`);
  assert.equal(await migrate(db), LATEST + 5);
  assert.equal(version(db), LATEST + 5);
});
