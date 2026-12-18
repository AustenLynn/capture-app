// Release sanity check, run by the EAS Build workflow before a build is started.
//
//   node scripts/check-release.mjs [--tag v1.0.5]
//
// With --tag (a release build):
//   · the tag must be exactly "v" + app.json expo.version
//   · expo.version must be greater than the previous v* tag's version
//   · android.versionCode must be greater than the previous v* tag's versionCode
//     (Android refuses to install an APK over one with a higher or equal versionCode,
//     and the OTA guard relies on "one tag = one runtime version = one APK")
// Without --tag it only prints what would be built.
// Needs the tag history: actions/checkout with fetch-depth: 0.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const i = process.argv.indexOf('--tag');
const tag = i > -1 ? process.argv[i + 1] : null;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const fail = (msg) => {
  console.error(`check-release: ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error::${msg}`);
  process.exit(1);
};
const parse = (v) => {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? '');
  return m ? m.slice(1).map(Number) : null;
};
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

const app = JSON.parse(readFileSync('app.json', 'utf8')).expo;
const version = app.version;
const versionCode = app.android?.versionCode;

if (!parse(version)) fail(`app.json expo.version "${version}" is not MAJOR.MINOR.PATCH`);
if (!Number.isInteger(versionCode) || versionCode < 1) fail(`app.json android.versionCode "${versionCode}" is not a positive integer`);

const lines = [`### Release check`, `app.json: version \`${version}\`, versionCode \`${versionCode}\``];

if (tag) {
  if (tag !== `v${version}`) {
    fail(`tag "${tag}" does not match app.json version "${version}" (expected tag "v${version}"). ` +
      'Bump expo.version in app.json, commit, then tag that commit.');
  }
  const previous = git('tag', '--list', 'v*', '--sort=-v:refname').split('\n')
    .map((t) => t.trim())
    .filter((t) => t && t !== tag && parse(t.slice(1)))
    .sort((a, b) => cmp(parse(b.slice(1)), parse(a.slice(1))))[0];
  if (!previous) {
    lines.push('No earlier `v*` tag: nothing to compare the versionCode against (first tagged release).');
  } else {
    let prev;
    try {
      prev = JSON.parse(git('show', `${previous}:app.json`)).expo;
    } catch {
      fail(`could not read app.json at tag ${previous}`);
    }
    if (cmp(parse(version), parse(previous.slice(1))) <= 0) {
      fail(`version ${version} is not greater than the latest released version (tag ${previous})`);
    }
    if (!(versionCode > prev.android?.versionCode)) {
      fail(`android.versionCode ${versionCode} was not bumped: tag ${previous} already has ${prev.android?.versionCode}. ` +
        'Android will refuse to install this APK over the previous one.');
    }
    lines.push(`Previous release \`${previous}\`: version \`${prev.version}\`, versionCode \`${prev.android?.versionCode}\` → OK.`);
  }
}

console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
