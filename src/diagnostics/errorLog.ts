// Local, bounded log of JS errors (render crashes, uncaught errors, unhandled
// promise rejections). Nothing leaves the device from here — see report.ts for the
// single place where a remote reporter can be plugged in.
//
// Storage is injected (the SQLite kv table on device, a Map in tests). Pure → tested
// in Node (test/errorLog.test.mjs).

export type ErrorKind = 'render' | 'js' | 'promise' | 'sync' | 'boot';

export interface ErrorRecord {
  en: number;            // epoch ms
  tipo: ErrorKind;
  fatal: boolean;
  mensaje: string;
  stack?: string;
  contexto?: string;     // e.g. React component stack
  version?: string;      // app version / OTA update id at the time
}

export interface KvStorage {
  getItem(k: string): Promise<string | null>;
  setItem(k: string, v: string): Promise<void>;
  removeItem(k: string): Promise<void>;
}

export const ERROR_LOG_KEY = 'error_log';
export const MAX_RECORDS = 50;
const MAX_MESSAGE = 500;
const MAX_STACK = 2000;

function clip(s: unknown, max: number): string | undefined {
  if (s === undefined || s === null) return undefined;
  const str = typeof s === 'string' ? s : String(s);
  return str.length > max ? str.slice(0, max) + '…' : str;
}

export function toRecord(
  tipo: ErrorKind, error: unknown,
  extra: { fatal?: boolean; contexto?: string; version?: string; now?: number } = {},
): ErrorRecord {
  const e = error as { message?: unknown; stack?: unknown } | null | undefined;
  const mensaje = clip(e?.message ?? (typeof error === 'string' ? error : safeString(error)), MAX_MESSAGE) ?? 'error desconocido';
  return {
    en: extra.now ?? Date.now(),
    tipo,
    fatal: !!extra.fatal,
    mensaje,
    stack: clip(e?.stack, MAX_STACK),
    contexto: clip(extra.contexto, MAX_STACK),
    version: extra.version,
  };
}

function safeString(v: unknown): string {
  try { return typeof v === 'object' ? JSON.stringify(v) ?? String(v) : String(v); } catch { return 'error no serializable'; }
}

export class ErrorLog {
  private storage: KvStorage;
  private max: number;
  // Writes are chained so two errors arriving together cannot overwrite each other.
  private tail: Promise<unknown> = Promise.resolve();

  constructor(storage: KvStorage, max: number = MAX_RECORDS) {
    this.storage = storage;
    this.max = max;
  }

  // Never throws and never rejects: logging an error must not cause another one.
  record(rec: ErrorRecord): Promise<void> {
    const run = async () => {
      try {
        const all = await this.read();
        all.push(rec);
        await this.storage.setItem(ERROR_LOG_KEY, JSON.stringify(all.slice(-this.max)));
      } catch { /* storage unavailable — drop the record */ }
    };
    const p = this.tail.then(run, run);
    this.tail = p;
    return p;
  }

  // Oldest first. A corrupt blob reads as empty (and is replaced by the next write).
  async list(): Promise<ErrorRecord[]> {
    try { return await this.read(); } catch { return []; }
  }

  async clear(): Promise<void> {
    try { await this.storage.removeItem(ERROR_LOG_KEY); } catch { /* ignore */ }
  }

  private async read(): Promise<ErrorRecord[]> {
    const raw = await this.storage.getItem(ERROR_LOG_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
}
