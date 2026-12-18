// Boot-time validation of the build-time config (EXPO_PUBLIC_* values are inlined
// into the JS bundle when it is built). A build made without them used to fail with
// a cryptic "supabaseUrl is required" crash on a white screen; now the root shows a
// clear screen instead (src/ui/Root.tsx).
//
// Pure (no react-native / expo imports) → unit-tested in Node, and reused by
// scripts/check-env.mjs to stop CI from publishing a build with a broken config.

export interface ConfigProblem {
  variable: 'EXPO_PUBLIC_SUPABASE_URL' | 'EXPO_PUBLIC_SUPABASE_ANON_KEY';
  mensaje: string;
}

const PLACEHOLDER = /YOUR[-_]|EXAMPLE|CHANGEME|PLACEHOLDER|<.*>/i;

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    // atob exists in Hermes and in Node ≥ 16.
    const json = decodeURIComponent(
      Array.from(atob(padded), (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join(''));
    const obj = JSON.parse(json);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

// True for a Supabase key that bypasses row-level security and must never ship in
// an app: a legacy JWT with role=service_role, or a new-style `sb_secret_…` key.
export function isPrivilegedSupabaseKey(key: string): boolean {
  if (/^sb_secret_/i.test(key.trim())) return true;
  const payload = decodeJwtPayload(key.trim());
  return !!payload && payload.role !== undefined && payload.role !== 'anon';
}

export function validateConfig(url: string | undefined, anonKey: string | undefined): ConfigProblem[] {
  const problems: ConfigProblem[] = [];
  const u = (url ?? '').trim();
  const k = (anonKey ?? '').trim();

  if (!u) {
    problems.push({ variable: 'EXPO_PUBLIC_SUPABASE_URL', mensaje: 'falta (está vacía)' });
  } else if (PLACEHOLDER.test(u)) {
    problems.push({ variable: 'EXPO_PUBLIC_SUPABASE_URL', mensaje: 'todavía tiene el valor de ejemplo' });
  } else if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/.*)?$/.test(u)) {
    // https only: Android blocks cleartext http in release builds anyway.
    problems.push({ variable: 'EXPO_PUBLIC_SUPABASE_URL', mensaje: 'no es una URL https válida' });
  }

  if (!k) {
    problems.push({ variable: 'EXPO_PUBLIC_SUPABASE_ANON_KEY', mensaje: 'falta (está vacía)' });
  } else if (PLACEHOLDER.test(k)) {
    problems.push({ variable: 'EXPO_PUBLIC_SUPABASE_ANON_KEY', mensaje: 'todavía tiene el valor de ejemplo' });
  } else if (isPrivilegedSupabaseKey(k)) {
    problems.push({
      variable: 'EXPO_PUBLIC_SUPABASE_ANON_KEY',
      mensaje: 'NO es la llave pública (anon): es una llave privilegiada y no debe ir en la app',
    });
  }
  return problems;
}
