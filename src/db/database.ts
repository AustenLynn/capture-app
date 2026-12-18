// expo-sqlite: open the local DB and bring its schema up to date.
// Stores living here: the outbox (queued faena payloads), the catalog mirror
// (approved catalog rows + this device's own pending proposals, for offline
// autocomplete), the cached form-definition and a small key/value table.
import * as SQLite from 'expo-sqlite';
import { migrate } from './migrations.ts';

// Memoize the *promise*, not the instance: at boot the Supabase auth storage and
// hasLocalAuth() call getDb() concurrently, and a second openDatabaseAsync on the
// same file races the DDL below — on Android expo-sqlite dies with
// "NativeDatabase.prepareAsync has been rejected → java.lang.NullPointerException".
let _db: Promise<SQLite.SQLiteDatabase> | null = null;

export function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!_db) {
    const opening = openDb();
    _db = opening;
    // Do not cache a failed open forever: the next caller gets a fresh attempt
    // (e.g. after the tablet frees storage) instead of the same rejected promise.
    opening.catch(() => { if (_db === opening) _db = null; });
  }
  return _db;
}

async function openDb(): Promise<SQLite.SQLiteDatabase> {
  const db = await SQLite.openDatabaseAsync('capture.db');
  // WAL: a crash or power loss mid-write cannot corrupt committed rows.
  // (Must run outside a transaction, hence not part of a migration.)
  await db.execAsync('PRAGMA journal_mode = WAL;');
  await migrate(db);
  return db;
}
