// fetch() with a hard deadline.
//
// React Native's fetch has NO default timeout: on a flaky rural link (or a captive
// portal) a request can hang for many minutes. Without a deadline the boot sequence
// would sit on "Actualizando catálogos…" instead of falling back to the offline
// cache, and a sync would sit on "Sincronizando…" forever.
//
// Aborting a request the server may already have processed is safe here: the sync
// RPC is idempotent (client UUIDs + ON CONFLICT DO NOTHING), so the retry is a no-op.

export const TIMEOUT_MS = 30_000;        // reads, auth
export const TIMEOUT_RPC_MS = 90_000;    // crear_faena_completa: big payload on a slow uplink

export class TimeoutError extends Error {
  constructor(ms: number) {
    super(`Sin respuesta del servidor después de ${Math.round(ms / 1000)} s. Revisa la conexión e inténtalo de nuevo.`);
    this.name = 'TimeoutError';
  }
}

export function timeoutFor(url: string): number {
  return url.includes('/rest/v1/rpc/') ? TIMEOUT_RPC_MS : TIMEOUT_MS;
}

type FetchLike = (input: any, init?: any) => Promise<any>;

export function fetchWithTimeout(
  baseFetch: FetchLike,
  pickTimeout: (url: string) => number = timeoutFor,
): FetchLike {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input);
    const ms = pickTimeout(url);
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, ms);
    // Respect a caller-supplied signal too.
    const outer: AbortSignal | undefined = init?.signal;
    const onOuterAbort = () => ctrl.abort();
    if (outer) {
      if (outer.aborted) ctrl.abort();
      else outer.addEventListener('abort', onOuterAbort);
    }
    try {
      return await baseFetch(input, { ...init, signal: ctrl.signal });
    } catch (err) {
      if (timedOut) throw new TimeoutError(ms);
      throw err;
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuterAbort);
    }
  };
}
