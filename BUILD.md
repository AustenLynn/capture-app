# Building and releasing

The capture app is distributed as a **sideloadable APK** (direct install / Huawei AppGallery),
NOT via the Play Store. GMS-free. APKs are built on Expo's cloud (EAS Build) — no local Android
SDK needed. JavaScript-only fixes reach installed tablets **over the air** (EAS Update).

Releases are made by GitHub Actions. The manual commands are at the end, for emergencies.

## The two ways a change ships

| | **OTA update** (EAS Update) | **New APK** (EAS Build) |
|---|---|---|
| For | JS-only changes: screens, texts, validation, sync logic, anything in `src/` / `App.tsx` | Native changes (see below) and every version bump |
| Trigger | merge to `main` → **CI** green → **EAS Update** | push a tag `v<version>` → **EAS Build** |
| Reaches tablets | automatically: downloaded on the next app launch with internet, active on the launch after | someone installs the APK on each tablet |
| Gate | OTA guard + `production` environment approval | tag is on `main` + release checks + `production` environment approval |

Both paths end on tablets in the field, so the GitHub settings in
`docs/PRODUCTION_CHECKLIST.md` §2.1 are **mandatory**: `EXPO_TOKEN` only as a secret of the
`production` environment, required reviewers on that environment, a tag ruleset for `v*`, and
a `main` ruleset nobody (including the Claude GitHub App) can bypass.

### What is a "native change"
Anything that changes the binary, i.e. that an already-installed APK cannot get from a JS bundle:

- adding, removing or upgrading a dependency that contains native code (`expo-*`,
  `react-native`, `@react-native-community/*`, …) — including `npx expo install --fix`
- `app.json`: plugins, permissions, icons/splash, package name, `newArchEnabled`, …
- `eas.json`, an Expo SDK upgrade, `eas-build-*` scripts in `package.json`

### Why there is an OTA guard
`app.json` has `"runtimeVersion": { "policy": "appVersion" }`: an update is delivered to **every
installed APK with the same app version** (`1.0.4` → runtime `1.0.4`). EAS does not know what
native code that APK contains. JS that expects a native module the APK lacks crashes at launch —
on tablets that are out in the field.

So `EAS Update` first runs `scripts/ota-guard.mjs`: it computes the native fingerprint
(`@expo/fingerprint`) of the commit and of the git tag `v<app.json version>` — the commit the
installed APK was built from. Identical → publish. Different, or no such tag → the job summary
says **"native change — needs a new build"** and nothing is published (the run stays green; it
is not an error).

If the guard itself cannot decide (the script crashes, `@expo/fingerprint` is missing, an
`app.json` is unreadable) the `EAS Update` run **fails** — a broken guard would otherwise look
like a permanent "native change" and silently stop every OTA fix. Exit codes of the script:
`0` OTA-safe, `3` native change, `2` could not decide (anything else is treated like `2`).

This only works if **one tag = one version = one APK**: production APKs are built from `v*`
tags only, and the tag must match `app.json`. The `EAS Build` workflow enforces both.

## Releasing a JS-only fix (OTA)
1. Open a PR; CI must pass. Merge to `main`.
2. CI runs on `main`; when it succeeds, **EAS Update** starts by itself.
3. Approve the run (Actions → EAS Update → *Review deployments*) — the `production`
   environment has required reviewers (`docs/PRODUCTION_CHECKLIST.md` §2.1).
4. The job summary shows the update group. Tablets get it on their next launch with internet.

Only the newest commit of `main` is ever published: a run whose commit is no longer the tip
says "skipped — superseded" and leaves the publishing to the newer commit's run, so an older
commit can never land on top of a newer update. If several merges came in quick succession and
the last run shows no published update, start it by hand: Actions → **EAS Update** → *Run
workflow* (branch `main`).

**Rolling back a bad OTA:** revert the commit on `main` (the revert is published like any other
fix), or immediately: `eas update:republish --channel production` and pick the last good update.

## Releasing a new APK
1. In `app.json` bump **both** `expo.version` (e.g. `1.0.4` → `1.0.5`) and
   `expo.android.versionCode` (e.g. `5` → `6`). Merge to `main`, wait for CI.
2. Tag that commit and push the tag:
   ```bash
   git checkout main && git pull
   git tag v1.0.5 && git push origin v1.0.5
   ```
3. **EAS Build** first checks — before running anything from the tagged commit — that the
   commit is on `main`; then checks the tag against `app.json`, checks the versionCode is
   higher than the previous tag's, re-runs typecheck/lint/tests, validates the EAS
   `production` environment, then builds. It waits up to 110 minutes for EAS and creates a
   GitHub release that links to the build page. (If the wait runs out, or the EAS CLI fails
   five times in a row, the run fails with a message; the build itself keeps running on EAS.)
4. Download the APK from the EAS build page (Expo login required — it is deliberately not
   attached to the public GitHub release) and sideload it.
5. Run the smoke test in `DEVICE_TESTING.md` on a real tablet before field use.

From now on OTA updates go to runtime `1.0.5`. Tablets still on the `1.0.4` APK stop receiving
updates until they are re-sideloaded — keep the fleet on one version.

A QA build of any branch: Actions → **EAS Build** → *Run workflow* → profile `preview`
(channel `preview`, EAS environment `preview`).

## Supabase config (bundled at build time)
`src/config.ts` reads `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY`; they are
inlined into the JS bundle. They are **not** GitHub secrets: both the APK build and the OTA
bundle take them from the **EAS environment** (`eas.json` → `environment`, and
`eas update --environment production`). Set them once per EAS environment:

```bash
eas env:set --environment production --name EXPO_PUBLIC_SUPABASE_URL      --value https://YOUR-PROD-REF.supabase.co --visibility plaintext
eas env:set --environment production --name EXPO_PUBLIC_SUPABASE_ANON_KEY --value YOUR-PROD-ANON-KEY                --visibility sensitive
# repeat with --environment preview for QA builds
```
Use visibility `plaintext` or `sensitive` — **not** `secret`: a `secret` variable cannot be read
by `eas update` running in CI, and these values end up in the APK anyway (the anon key is the
publishable key). **Never put the service-role key anywhere in this repo or in EAS**: the app
refuses to start with it, and CI's secret guard fails if it ever appears in the repo or bundle.

Both workflows run `scripts/check-env.mjs` against the EAS environment before building or
publishing, so a missing or placeholder value stops the release instead of reaching tablets.

Confirm prod has what the app expects: the `BOCA_ALAMO_V2` formato with a **published** form and
the `CATALOGOS_PILOTO` catalogs populated + approved (see `../Planning/supabase/PROD_ROLLOUT.md`).

## Build profiles (`eas.json`)
| Profile | Channel | EAS environment | Output |
|---|---|---|---|
| `preview` | `preview` | `preview` | APK, internal distribution |
| `production` | `production` | `production` | APK, internal distribution |

`appVersionSource` is `local`: `app.json` is the single source of truth for `version` and
`versionCode`, which is what lets the release check compare them across git tags. (EAS's
`remote` + `autoIncrement` would bump the versionCode on Expo's servers, out of git's sight.)
EAS Build uses the Node version in `.nvmrc`.

## Manual commands (emergency / no GitHub Actions)
```bash
npm i -g eas-cli && eas login

# APK
eas build -p android --profile production          # or: --profile preview

# OTA — only for a JS-only change relative to the installed APK (check it yourself:
#   git worktree add ../baseline v<version> && npm ci --prefix ../baseline
#   node scripts/ota-guard.mjs --base ../baseline ; echo "exit $?"   # must be 0; 3 = native change, 2 = guard error )
eas env:exec production "node --experimental-strip-types scripts/check-env.mjs"
eas update --channel production --environment production --platform android --clear-cache -m "what changed"
```
⚠️ Always pass `--clear-cache` to a manual `eas update` (and `--clear` to `expo export` /
`expo start` after editing `.env`): Metro's cache does not notice a changed `EXPO_PUBLIC_*`
value, so a machine that last bundled with the **dev** `.env` would otherwise publish an update
pointing production tablets at the dev database.

## Day-0 device smoke (required before field use)
On a real Huawei tablet, per `DEVICE_TESTING.md`: real email+password login, load the form,
capture a faena **offline**, then **Sincronizar** → the faena appears in the console/DB with
correct kg→gr routing. (There is no GPS/map in the app yet.) The dev "Descartar" button is
hidden in production builds.
