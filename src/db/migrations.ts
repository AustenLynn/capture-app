// Local SQLite schema migrations, versioned with `PRAGMA user_version`.
//
// Rules — the outbox lives in this database, so a bad migration can cost field data:
//   · APPEND ONLY. Never edit or reorder a released migration; add a new one.
//   · Keep them ADDITIVE (new table / new nullable column). Never drop or rewrite the
//     `outbox` table. An OTA update can be rolled back, and the older JS must still
//     be able to read a database a newer JS already migrated.
//   · Each migration runs in its own transaction together with the user_version bump:
//     it either fully applies or leaves the database exactly as it was.
//   · A failing migration THROWS (boot stops with a visible error) instead of being
//     swallowed — silently running on a half-migrated schema is how data gets lost.
//
// This module has no expo imports so it is unit-tested in Node against a real SQLite
// (test/migrations.test.mjs).

// The subset of expo-sqlite's SQLiteDatabase the migrator needs.
export interface MigrationDb {
  execAsync(sql: string): Promise<void>;
  getFirstAsync<T>(sql: string): Promise<T | null>;
  getAllAsync<T>(sql: string): Promise<T[]>;
}

export interface Migration {
  version: number;          // 1, 2, 3 … strictly increasing
  nombre: string;
  up(db: MigrationDb): Promise<void>;
}

async function hasColumn(db: MigrationDb, table: string, column: string): Promise<boolean> {
  const cols = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
  return cols.some((c) => c.name === column);
}

export const MIGRATIONS: Migration[] = [
  {
    // Baseline = the schema every release up to v1.0.4 created with CREATE TABLE IF
    // NOT EXISTS. Idempotent on purpose: installs that predate the migration system
    // sit at user_version 0 with these tables already present (and full of data).
    version: 1,
    nombre: 'baseline',
    async up(db) {
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS outbox (
          faena_id     TEXT PRIMARY KEY,
          payload      TEXT NOT NULL,
          state        TEXT NOT NULL DEFAULT 'pendiente',
          intentos     INTEGER NOT NULL DEFAULT 0,
          ultimo_error TEXT,
          creado_en    INTEGER NOT NULL,
          actualizado_en INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS catalogo (
          tabla   TEXT NOT NULL,
          id      TEXT NOT NULL,
          nombre  TEXT NOT NULL,
          estado  TEXT,
          PRIMARY KEY (tabla, id)
        );
        CREATE INDEX IF NOT EXISTS idx_catalogo_tabla ON catalogo (tabla);

        -- last successful catalog delta-sync timestamp per table
        CREATE TABLE IF NOT EXISTS catalogo_sync (
          tabla     TEXT PRIMARY KEY,
          updated_at TEXT
        );

        -- the published form-definition currently cached on the device
        CREATE TABLE IF NOT EXISTS formulario_cache (
          formato_origen_id TEXT PRIMARY KEY,
          formulario_id     TEXT NOT NULL,
          version           REAL NOT NULL,     -- decimal form version (R-F: 0.8, 0.9…)
          nombre            TEXT,              -- form display name (header title)
          definicion        TEXT NOT NULL,
          constantes        TEXT
        );

        -- generic key/value store; backs the Supabase Auth session, the cached user
        -- profile and the local error log.
        CREATE TABLE IF NOT EXISTS kv (
          k TEXT PRIMARY KEY,
          v TEXT
        );

        -- curated per-form option lists (mirror of lista_opcion for the cached formato):
        -- which catalog rows are options for a named list, + their importancia rank.
        CREATE TABLE IF NOT EXISTS lista_opcion (
          lista       TEXT NOT NULL,
          tabla       TEXT NOT NULL,
          registro_id TEXT NOT NULL,
          importancia INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (lista, registro_id)
        );
        CREATE INDEX IF NOT EXISTS idx_lista_opcion_lista ON lista_opcion (lista);
      `);
    },
  },
  {
    // Installs that created formulario_cache before the nombre column existed
    // (CREATE TABLE IF NOT EXISTS does not touch an existing table).
    version: 2,
    nombre: 'formulario_cache.nombre',
    async up(db) {
      if (!(await hasColumn(db, 'formulario_cache', 'nombre'))) {
        await db.execAsync('ALTER TABLE formulario_cache ADD COLUMN nombre TEXT');
      }
    },
  },
];

// Bring the database up to the newest migration. Returns the resulting version.
export async function migrate(db: MigrationDb, migrations: Migration[] = MIGRATIONS): Promise<number> {
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  let current = row?.user_version ?? 0;
  // A database migrated by a NEWER app version (OTA rollback): leave it alone.
  // Migrations are additive, so the older code still finds everything it needs.
  for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
    if (m.version <= current) continue;
    await db.execAsync('BEGIN IMMEDIATE');
    try {
      await m.up(db);
      await db.execAsync(`PRAGMA user_version = ${Math.trunc(m.version)}`);
      await db.execAsync('COMMIT');
    } catch (err) {
      await db.execAsync('ROLLBACK').catch(() => { /* nothing to roll back */ });
      throw new Error(
        `Migración local ${m.version} (${m.nombre}) falló: ${String((err as Error)?.message ?? err)}`);
    }
    current = m.version;
  }
  return current;
}
