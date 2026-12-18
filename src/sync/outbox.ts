// Outbox — the offline-first queue of captured faenas awaiting sync.
//
// Each entry is a fully-built RPC payload (client-UUID faena graph). Because ids are
// client-generated and the RPC is idempotent (ON CONFLICT DO NOTHING), re-sending is
// always safe — so the outbox only needs at-least-once delivery, not exactly-once.
//
// Invariants (see test/outbox.test.mjs):
//   · a faena leaves the unsynced set only when the server confirmed it, or the
//     técnico deleted it — never because the app died or the network hung mid-send;
//   · one faena that keeps failing never blocks the others;
//   · there is no automatic sync: the técnico decides when to send (they may still
//     edit or delete a pending faena), so there is no retry timer/backoff to tune.
//
// This module is storage-agnostic: an OutboxStore is injected (expo-sqlite on device,
// an in-memory map in tests). Pure orchestration → unit-tested without a device.

export type OutboxState = 'pendiente' | 'enviando' | 'sincronizado' | 'error';

export interface OutboxEntry {
  faenaId: string;                 // = payload.faena.id (primary key)
  payload: Record<string, unknown>;
  state: OutboxState;
  intentos: number;
  ultimoError?: string;
  creadoEn: number;
  actualizadoEn: number;
}

export interface OutboxStore {
  upsert(e: OutboxEntry): Promise<void>;
  get(faenaId: string): Promise<OutboxEntry | undefined>;
  list(states?: OutboxState[]): Promise<OutboxEntry[]>;
  remove(faenaId: string): Promise<void>;
}

// Calls the RPC; resolves on success, throws on failure (network or server).
export type SyncFn = (payload: Record<string, unknown>) => Promise<unknown>;

// A flush left an entry in 'enviando' and never finished (app killed, tablet died,
// request hung). Flushes are single-flight, so any 'enviando' row seen when a flush
// STARTS is such a leftover and is safe to resend (the RPC is idempotent).
const UNSYNCED: OutboxState[] = ['pendiente', 'error', 'enviando'];

export class Outbox {
  private store: OutboxStore;
  private now: () => number;
  private flushing: Promise<{ ok: number; fail: number }> | null = null;
  constructor(store: OutboxStore, now: () => number = Date.now) {
    this.store = store;
    this.now = now;
  }

  async enqueue(faenaId: string, payload: Record<string, unknown>): Promise<void> {
    const t = this.now();
    // idempotent on the client too: re-enqueue updates the payload, keeps history
    const existing = await this.store.get(faenaId);
    await this.store.upsert({
      faenaId,
      payload,
      state: 'pendiente',
      intentos: existing?.intentos ?? 0,
      creadoEn: existing?.creadoEn ?? t,
      actualizadoEn: t,
    });
  }

  // Everything not yet confirmed by the server. Includes 'enviando': a faena whose
  // send was interrupted must stay visible and retryable — never silently stranded.
  async pendientes(): Promise<OutboxEntry[]> {
    return this.store.list(UNSYNCED);
  }

  // Delete one queued faena (pendiente or error) before it syncs — used by the
  // técnico from the Pendientes list to discard a capture they don't want to send.
  async descartar(faenaId: string): Promise<void> {
    await this.store.remove(faenaId);
  }

  // Discard entries stuck in 'error' (e.g. a bad payload during dev). Returns count.
  async descartarErrores(): Promise<number> {
    const errored = await this.store.list(['error']);
    for (const e of errored) await this.store.remove(e.faenaId);
    return errored.length;
  }

  // Housekeeping: drop rows the server confirmed more than `maxAgeMs` ago, so the
  // table (which holds full payloads) does not grow without bound. Only ever touches
  // 'sincronizado' rows. Returns count.
  async purgarSincronizados(maxAgeMs: number): Promise<number> {
    const limite = this.now() - maxAgeMs;
    const viejos = (await this.store.list(['sincronizado'])).filter((e) => e.actualizadoEn < limite);
    for (const e of viejos) await this.store.remove(e.faenaId);
    return viejos.length;
  }

  // Try to flush every unsynced entry. Returns counts. Never throws — per-entry
  // failures are recorded and left for the next flush, and one failing faena never
  // stops the ones after it.
  //
  // Single-flight: a second call while one is running (double tap on "Sincronizar")
  // joins the running flush instead of sending everything twice.
  flush(sync: SyncFn): Promise<{ ok: number; fail: number }> {
    if (!this.flushing) {
      this.flushing = this.flushOnce(sync).finally(() => { this.flushing = null; });
    }
    return this.flushing;
  }

  private async flushOnce(sync: SyncFn): Promise<{ ok: number; fail: number }> {
    let ok = 0, fail = 0;
    let entries: OutboxEntry[];
    try {
      entries = await this.pendientes();
    } catch {
      return { ok: 0, fail: 0 };   // local store unreadable: nothing sent, nothing lost
    }
    for (const e of entries) {
      try {
        const sentAt = this.now();
        await this.store.upsert({ ...e, state: 'enviando', actualizadoEn: sentAt });
        let error: string | undefined;
        try {
          await sync(e.payload);
        } catch (err) {
          error = String((err as Error)?.message ?? err) || 'error desconocido';
        }
        // The send took a while; the técnico may have edited or deleted this faena
        // meanwhile. Re-read before recording the outcome so we never (a) resurrect a
        // deleted faena or (b) mark an edited payload as synced when only the OLD
        // payload reached the server.
        const cur = await this.store.get(e.faenaId);
        if (!cur) continue;                                   // deleted during the send
        if (cur.state !== 'enviando' || cur.actualizadoEn !== sentAt) {
          // re-enqueued during the send → stays 'pendiente' with the new payload
          await this.store.upsert({ ...cur, intentos: cur.intentos + 1 });
          continue;
        }
        if (error === undefined) {
          await this.store.upsert({
            ...cur, state: 'sincronizado', intentos: cur.intentos + 1,
            ultimoError: undefined, actualizadoEn: this.now(),
          });
          ok++;
        } else {
          await this.store.upsert({
            ...cur, state: 'error', intentos: cur.intentos + 1,
            ultimoError: error, actualizadoEn: this.now(),
          });
          fail++;
        }
      } catch {
        // The local store itself failed for this entry (e.g. disk full). The row keeps
        // whatever unsynced state it had and is retried on the next flush.
        fail++;
      }
    }
    return { ok, fail };
  }
}

// Simple in-memory store (tests; also a reference impl for the SQLite store).
export class MemoryOutboxStore implements OutboxStore {
  private m = new Map<string, OutboxEntry>();
  async upsert(e: OutboxEntry) { this.m.set(e.faenaId, { ...e }); }
  async get(id: string) { const e = this.m.get(id); return e ? { ...e } : undefined; }
  async list(states?: OutboxState[]) {
    const all = [...this.m.values()];
    return states ? all.filter((e) => states.includes(e.state)) : all;
  }
  async remove(faenaId: string) { this.m.delete(faenaId); }
}
