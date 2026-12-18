import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

// Concurrent first calls to getDb() (GoTrueClient storage read + hasLocalAuth at
// boot) must share ONE native connection. A second openDatabaseAsync on the same
// file races the DDL batch and NPEs expo-sqlite on Android
// ("NativeDatabase.prepareAsync has been rejected → java.lang.NullPointerException").
// Counting the WAL pragma (run once per init) proves init ran ONCE overall, not once
// per concurrent caller.
test('getDb opens once under concurrent callers, and a failed open is retried, not cached', async () => {
  let opens = 0;
  let inits = 0;
  let failNext = true;

  mock.module('expo-sqlite', {
    namedExports: {
      openDatabaseAsync: async () => {
        opens++;
        await new Promise((r) => setTimeout(r, 10));   // simulate native open latency
        if (failNext) { failNext = false; throw new Error('disk I/O error'); }
        let userVersion = 0;
        return {
          execAsync: async (sql) => {
            if (/journal_mode/.test(sql)) inits++;
            const m = /PRAGMA user_version = (\d+)/.exec(sql);
            if (m) userVersion = Number(m[1]);
          },
          getFirstAsync: async () => ({ user_version: userVersion }),
          getAllAsync: async () => [{ name: 'nombre' }],
          runAsync: async () => {},
        };
      },
    },
  });

  const { getDb } = await import('../src/db/database.ts');

  // 1st boot attempt fails: every concurrent caller sees the error…
  const failed = await Promise.allSettled([getDb(), getDb()]);
  assert.deepEqual(failed.map((r) => r.status), ['rejected', 'rejected']);
  assert.equal(opens, 1);

  // …but the rejection is not memoized forever: the next call opens again.
  const [a, b, c] = await Promise.all([getDb(), getDb(), getDb()]);
  assert.equal(opens, 2, `openDatabaseAsync ran ${opens}× — concurrent boot callers must share one connection`);
  assert.equal(inits, 1, 'the init sequence must run exactly once, not per caller');
  assert.ok(a === b && b === c, 'all callers must get the same db instance');
  assert.ok((await getDb()) === a);
  assert.equal(opens, 2);
});
