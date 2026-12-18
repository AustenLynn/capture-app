// OTA guard: is the code in --head safe to ship as an over-the-air update to the
// APKs built from --base?
//
// Why this exists. app.json uses `runtimeVersion: { policy: "appVersion" }`, so EAS
// Update delivers an update to EVERY installed APK whose app version matches — it
// knows nothing about what native code that APK contains. JavaScript that expects a
// native module, permission or config-plugin change the installed APK does not have
// crashes at launch on tablets that are out in the field. So before publishing we
// compare the *native fingerprint* (@expo/fingerprint: native deps, autolinking,
// config plugins, app.json, eas.json…) of the commit being published against the
// commit the installed APK was built from (the git tag v<version>).
//
// The baseline must be the BUILD, not the previous commit: with "previous commit",
// a native change (correctly skipped) followed by any JS-only commit would look
// "unchanged" and ship on top of APKs that never got the native change.
//
//   node scripts/ota-guard.mjs --base <checkout of tag v<version>> [--head <dir>]
//
// Both directories need node_modules (the fingerprint hashes native module folders).
//
// Exit codes — the workflow (eas-update.yml) relies on them, keep them distinct:
//   0  OTA-safe                       (output safe=true,  reason=ota-safe)
//   3  native change, needs a new APK (output safe=false, reason=native-change)
//   2  the guard could NOT decide: bad arguments, unreadable app.json, the fingerprint
//      library missing or throwing, any other internal error (reason=guard-error)
// Deliberately NOT 1 for "native change": 1 is what Node exits with on an uncaught
// exception, and a broken guard must never look like the normal "needs a new build"
// outcome (that would silently stop every OTA hotfix while the run stays green).
// Writes `safe`, `reason` to $GITHUB_OUTPUT and a report to $GITHUB_STEP_SUMMARY.
import { appendFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const EXIT_SAFE = 0;
const EXIT_ERROR = 2;
const EXIT_NATIVE_CHANGE = 3;

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : fallback;
}

function out(key, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}
function summary(md) {
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
}
function finish(code, reason, md) {
  out('safe', code === EXIT_SAFE ? 'true' : 'false');
  out('reason', reason);
  summary(md);
  process.exit(code);
}
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

async function main() {
  const head = resolve(arg('--head', '.'));
  const base = arg('--base') ? resolve(arg('--base')) : null;
  if (!base) finish(EXIT_ERROR, 'guard-error', '### OTA guard: ❌ could not decide\nNo baseline checkout given (`--base`).');

  // Always the fingerprint library of the commit being published, for both sides.
  const require = createRequire(resolve(head, 'package.json'));
  const fp = require('@expo/fingerprint');

  const options = {
    platforms: ['android'],                       // the only platform that is built
    // Not native-relevant: .gitignore, and package.json scripts (lint/test…). The EAS
    // build hooks among the scripts ARE relevant and are compared separately below.
    sourceSkips: fp.SourceSkips.GitIgnore | fp.SourceSkips.PackageJsonScriptsAll,
    silent: true,
  };

  const headApp = readJson(resolve(head, 'app.json')).expo;
  const baseApp = readJson(resolve(base, 'app.json')).expo;
  const problems = [];

  // The update is published to runtime = app version; it must be the baseline's.
  if (headApp.version !== baseApp.version) {
    problems.push(`app version differs: baseline \`${baseApp.version}\`, this commit \`${headApp.version}\``);
  }
  const policy = (c) => (typeof c.runtimeVersion === 'object' ? c.runtimeVersion?.policy : c.runtimeVersion);
  if (policy(headApp) !== 'appVersion' || policy(baseApp) !== 'appVersion') {
    problems.push(`runtimeVersion policy is not \`appVersion\` on both sides (baseline \`${policy(baseApp)}\`, this commit \`${policy(headApp)}\`) — this guard assumes it`);
  }

  // EAS build lifecycle hooks run during the native build.
  const hooks = (dir) => Object.fromEntries(
    Object.entries(readJson(resolve(dir, 'package.json')).scripts ?? {})
      .filter(([k]) => k.startsWith('eas-build-')).sort());
  if (JSON.stringify(hooks(head)) !== JSON.stringify(hooks(base))) {
    problems.push('`eas-build-*` hook scripts in package.json changed');
  }

  const [fHead, fBase] = await Promise.all([
    fp.createFingerprintAsync(head, options),
    fp.createFingerprintAsync(base, options),
  ]);
  // A fingerprint without a hash is a broken guard, not "identical".
  if (typeof fHead?.hash !== 'string' || !fHead.hash || typeof fBase?.hash !== 'string' || !fBase.hash) {
    throw new Error('@expo/fingerprint returned no hash');
  }

  let diffLines = [];
  if (fHead.hash !== fBase.hash) {
    const diff = fp.diffFingerprints(fBase, fHead);
    diffLines = diff.map((d) => {
      const src = d.addedSource ?? d.removedSource ?? d.afterSource ?? d.beforeSource ?? {};
      const name = src.filePath ?? src.id ?? '?';
      const why = (src.reasons ?? []).join(', ');
      return `- **${d.op}** \`${name}\`${why ? ` (${why})` : ''}`;
    });
    problems.push(`native fingerprint changed: \`${fBase.hash.slice(0, 12)}\` → \`${fHead.hash.slice(0, 12)}\``);
  }

  if (problems.length === 0) {
    finish(EXIT_SAFE, 'ota-safe', [
      '### OTA guard: ✅ JS-only change',
      `Native fingerprint \`${fHead.hash.slice(0, 12)}\` is identical to the build baseline (v${baseApp.version}).`,
    ].join('\n'));
  }

  finish(EXIT_NATIVE_CHANGE, 'native-change', [
    '### OTA guard: ⛔ native change — needs a new build',
    'This commit was **not** published over the air. It differs natively from the APK tablets have installed, so it must ship as a new APK:',
    'bump `expo.version` + `android.versionCode` in `app.json`, tag `v<version>`, let **EAS Build** produce the APK, sideload it (see BUILD.md).',
    '',
    ...problems.map((p) => `- ${p}`),
    ...(diffLines.length ? ['', '<details><summary>What changed natively</summary>', '', ...diffLines.slice(0, 60), '', '</details>'] : []),
  ].join('\n'));
}

try {
  await main();
} catch (err) {
  const msg = String(err?.message ?? err).split('\n')[0].slice(0, 300);
  console.error(err);
  try {
    out('safe', 'false');
    out('reason', 'guard-error');
    summary(`### OTA guard: ❌ could not decide — nothing published\nThe guard itself failed (this is a pipeline problem, not a native change): \`${msg.replaceAll('`', "'")}\``);
  } catch { /* reporting must not change the exit code */ }
  process.exit(EXIT_ERROR);
}
