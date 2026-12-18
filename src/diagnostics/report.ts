// Error reporting — THE single integration point.
//
// Everything that goes wrong in JS funnels through reportError():
//   · render crashes            (src/ui/ErrorBoundary.tsx)
//   · uncaught JS errors        (ErrorUtils global handler, below)
//   · unhandled promise rejections (Hermes rejection tracker, below)
//   · anything the app reports explicitly
//
// Today a report is only written to the local, bounded log (SQLite kv, last 50
// records — see errorLog.ts) and can be read on the tablet from the header "ⓘ"
// dialog. There is deliberately NO third-party SDK and NO upload.
//
// To send reports somewhere later (a Supabase table + RPC, Sentry, …) call
// setRemoteReporter() once at startup; that function is the only thing to add.
// Follow-up noted in docs/PRODUCTION_CHECKLIST.md: an "upload on next sync" needs a
// backend table/RPC that does not exist yet — it was not invented here.
import * as Updates from 'expo-updates';
import { SqliteAuthStorage } from '../db/kvStorage';
import { ErrorLog, toRecord, type ErrorKind, type ErrorRecord } from './errorLog';

export const errorLog = new ErrorLog(SqliteAuthStorage);

type RemoteReporter = (rec: ErrorRecord) => void | Promise<void>;
let remote: RemoteReporter | null = null;

export function setRemoteReporter(fn: RemoteReporter | null): void { remote = fn; }

// "1.0.4" for the embedded bundle, "1.0.4+1a2b3c4d" when running an OTA update.
export function appVersionLabel(): string {
  try {
    const rv = Updates.runtimeVersion ?? '?';
    const id = Updates.isEmbeddedLaunch === false && Updates.updateId ? `+${Updates.updateId.slice(0, 8)}` : '';
    return `${rv}${id}`;
  } catch {
    return '?';
  }
}

// Never throws. Resolves once the record is stored locally.
export function reportError(
  tipo: ErrorKind, error: unknown, extra: { fatal?: boolean; contexto?: string } = {},
): Promise<void> {
  try {
    const rec = toRecord(tipo, error, { ...extra, version: appVersionLabel() });
    // Message only (no payloads) and dev builds only: release logcat stays clean.
    if (__DEV__) console.warn(`[${tipo}] ${rec.mensaje}`);
    if (remote) {
      try { Promise.resolve(remote(rec)).catch(() => { /* reporter failed — ignore */ }); } catch { /* ignore */ }
    }
    return errorLog.record(rec);
  } catch {
    return Promise.resolve();
  }
}

let installed = false;

// Call once, before the root component is registered (index.ts).
export function installGlobalErrorHandlers(): void {
  if (installed) return;
  installed = true;
  const g = globalThis as any;

  // Uncaught JS errors. Chain to React Native's own handler (red box in dev, native
  // crash in release) — but for a fatal error give the local write a moment first,
  // otherwise the process dies before the record reaches disk.
  const EU = g.ErrorUtils;
  if (EU?.setGlobalHandler) {
    const previous = EU.getGlobalHandler?.();
    EU.setGlobalHandler((error: unknown, isFatal?: boolean) => {
      const stored = reportError('js', error, { fatal: !!isFatal });
      if (!previous) return;
      if (!isFatal) { previous(error, isFatal); return; }
      let done = false;
      const forward = () => { if (!done) { done = true; previous(error, isFatal); } };
      stored.then(forward, forward);
      setTimeout(forward, 1500);
    });
  }

  // Unhandled promise rejections. React Native only tracks these in dev (it shows a
  // warning); in release they vanish silently, so install Hermes' tracker ourselves.
  if (!__DEV__) {
    g.HermesInternal?.enablePromiseRejectionTracker?.({
      allRejections: true,
      onUnhandled: (_id: number, rejection: unknown) => { void reportError('promise', rejection); },
      onHandled: () => { /* handled later — nothing to do */ },
    });
  }
}
