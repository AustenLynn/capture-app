// Supabase client + auth + the one server call the app makes for sync.
// GMS-free: nothing here depends on Google Play Services.
//
// Auth (Phase 1, AppDashboardSpec/15): real email+password accounts (admin-created).
// The session persists in the local SQLite kv store and works offline once cached.
// The sync RPC stamps auth.uid() onto every faena (= the registrant = usuario.id).

import { createClient, isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js';
import { SqliteAuthStorage } from '../db/kvStorage.ts';
import { fetchWithTimeout } from './fetchTimeout.ts';

let _client: SupabaseClient | null = null;
const USUARIO_KEY = 'usuario_perfil';

export interface Usuario {
  id: string;
  nombre: string;
  rol: string;                  // TECNICO | ADMINISTRADOR | ANALISTA | PESCADOR
  region_id: string | null;
  tecnico_id: string | null;    // → cat_tecnico (prefills faena.tecnico_id)
  pescador_id: string | null;   // → cat_pescador (Phase 2; prefills faena.capitan_id)
  formato_origen_id: string | null;   // → cat_formato_origen (R4: which form loads on the tablet)
}

export function initSupabase(url: string, anonKey: string): SupabaseClient {
  _client = createClient(url, anonKey, {
    auth: {
      storage: SqliteAuthStorage,     // persist the session per install (offline)
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,      // no deep-link OAuth in this app
    },
    // Every request gets a deadline (RN's fetch has none) — see fetchTimeout.ts.
    global: { fetch: fetchWithTimeout((input, init) => fetch(input, init)) },
  });
  return _client;
}

export function supabase(): SupabaseClient {
  if (!_client) throw new Error('initSupabase() no fue llamado');
  return _client;
}

// uid of the persisted *real* session (works offline), or null. Anonymous sessions
// (left over from the retired anon-auth flow) don't count — force a real login.
export async function getSessionUserId(): Promise<string | null> {
  const { data: { session } } = await supabase().auth.getSession();
  const user = session?.user;
  if (!user || user.is_anonymous) return null;
  return user.id;
}

async function cachedUsuario(): Promise<Usuario | null> {
  const cached = await SqliteAuthStorage.getItem(USUARIO_KEY);
  return cached ? (JSON.parse(cached) as Usuario) : null;
}

// Offline-safe "is this device logged in?". A cached profile means the user has an
// established session here — we trust it so the app stays logged in offline, even
// when getSession() can't validate/refresh an expired access token without network.
// No network, no token refresh. autoRefreshToken revalidates the session when back online.
export async function hasLocalAuth(): Promise<boolean> {
  if (await cachedUsuario()) return true;
  try { return !!(await getSessionUserId()); } catch { return false; }
}

export async function signInEmail(email: string, password: string): Promise<void> {
  const { error } = await supabase().auth.signInWithPassword({ email, password });
  if (error) throw new Error(error.message);
}

// Password recovery via emailed OTP code (needs the "Reset Password" email template
// to include the {{ .Token }} code). Step 1: email a code.
export async function sendRecoveryCode(email: string): Promise<void> {
  const { error } = await supabase().auth.resetPasswordForEmail(email);
  if (error) throw new Error(error.message);
}

// Step 2: verify the code and set the new password.
export async function resetPasswordWithCode(email: string, token: string,
                                            newPassword: string): Promise<void> {
  const { error } = await supabase().auth.verifyOtp({ email, token, type: 'recovery' });
  if (error) throw new Error(error.message);
  const { error: e2 } = await supabase().auth.updateUser({ password: newPassword });
  if (e2) throw new Error(e2.message);
}

// Sign out of THIS device. Must work offline: supabase-js first tries to revoke the
// session on the server and, when that request fails (no network), returns an error
// WITHOUT clearing the stored session — the next app launch would silently log the
// previous user back in. So on any failure we delete the stored session ourselves.
export async function signOut(): Promise<void> {
  await SqliteAuthStorage.removeItem(USUARIO_KEY);
  const auth = supabase().auth;
  let cleared = false;
  try {
    const { error } = await auth.signOut({ scope: 'local' });
    cleared = !error;
  } catch { /* fall through to the manual clear */ }
  if (!cleared) {
    const storageKey = (auth as unknown as { storageKey?: string }).storageKey;
    if (storageKey) await SqliteAuthStorage.removeItem(storageKey);
  }
}

// Load the signed-in user's profile (rol, tecnico_id, region…). Online: fetch +
// cache; offline: fall back to the cached copy so prefill still works.
export async function loadUsuario(): Promise<Usuario | null> {
  try {
    const uid = await getSessionUserId();
    if (!uid) return await cachedUsuario();   // offline / unrefreshable token → cached profile
    const { data, error } = await supabase()
      .from('usuario')
      .select('id, nombre, rol, region_id, tecnico_id, pescador_id, formato_origen_id')
      .eq('id', uid)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (data) await SqliteAuthStorage.setItem(USUARIO_KEY, JSON.stringify(data));
    return (data as Usuario) ?? await cachedUsuario();
  } catch {
    return await cachedUsuario();
  }
}

export const SIN_CONEXION =
  'Sin conexión con el servidor. Tus faenas siguen guardadas en el dispositivo; sincroniza cuando tengas internet.';

export const SESION_EXPIRADA =
  'Tu sesión expiró. Toca "Salir", vuelve a iniciar sesión con internet y sincroniza de nuevo. Tus faenas pendientes se conservan en el dispositivo.';

// The single sync call: hand the built payload to the atomic, idempotent RPC.
// Conforms to SyncFn in outbox.ts. Throws on error so the outbox marks it retryable.
export async function syncFaena(payload: Record<string, unknown>): Promise<void> {
  // No usable session (refresh token revoked/expired, or the session was lost while
  // the cached profile kept the app "logged in" offline): the RPC would run as anon
  // and fail with an opaque permission error. Say what to do instead. The faena
  // stays in the outbox and syncs after the next login.
  //
  // Careful: an EXPIRED ACCESS TOKEN WHILE OFFLINE is the normal state in the field
  // (tokens last ~1 h). getSession() then fails to refresh with a *retryable* network
  // error and keeps the stored session — that is "no connection", NOT "session
  // expired". Telling the técnico to log out there would lock them out until they
  // have internet again.
  const { data, error: sessionError } = await supabase().auth.getSession();
  if (sessionError && isAuthRetryableFetchError(sessionError)) throw new Error(SIN_CONEXION);
  const user = data.session?.user;
  if (!user || user.is_anonymous) throw new Error(SESION_EXPIRADA);

  // __answers is the raw form state stashed for offline re-editing — never upload it.
  const { __answers: _answers, ...clean } = payload;
  const { error } = await supabase().rpc('crear_faena_completa', { payload: clean });
  if (error) throw new Error(error.message);
}
