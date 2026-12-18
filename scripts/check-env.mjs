// Fail if the EXPO_PUBLIC_* values in the environment would produce a broken app.
// Run before anything is built or published, with the same variables the build gets:
//
//   eas env:exec production "node --experimental-strip-types scripts/check-env.mjs"
//
// Same rules as the boot-time check on the tablet (src/configCheck.ts). Prints
// variable NAMES and what is wrong — never the values.
import { validateConfig } from '../src/configCheck.ts';

const problems = validateConfig(
  process.env.EXPO_PUBLIC_SUPABASE_URL, process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY);

if (problems.length) {
  for (const p of problems) {
    console.error(`${p.variable}: ${p.mensaje}`);
    if (process.env.GITHUB_ACTIONS) console.log(`::error::${p.variable}: ${p.mensaje}`);
  }
  console.error('\ncheck-env: the app would show "Configuración incompleta" on every tablet. Nothing was published.');
  process.exit(1);
}
console.log('check-env: OK — EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY look valid.');
