# Production checklist — what the owner still has to do

The code and the pipelines are in the repo; the items below need an account, a secret, a
decision or a physical tablet. How the pipeline works: `README.md` (CI/CD) and `BUILD.md`.

## 1. Expo / EAS (account `pronatura050927`, project `capture-app`)

- [ ] **EAS environment variables** — the Supabase config is read from EAS, not from GitHub.
      For `production` (and `preview` if QA builds are used):
      ```bash
      eas env:set --environment production --name EXPO_PUBLIC_SUPABASE_URL      --value https://<prod-ref>.supabase.co --visibility plaintext
      eas env:set --environment production --name EXPO_PUBLIC_SUPABASE_ANON_KEY --value <prod anon / publishable key>   --visibility sensitive
      eas env:list production
      ```
      Visibility must be `plaintext` or `sensitive`, **not** `secret` (CI's `eas update` could not
      read it). Only the **anon / publishable** key — never the service-role key.
- [ ] **Access token for CI** — expo.dev → Account settings → Access tokens → create one
      (ideally for a dedicated robot user with access to this project). This is `EXPO_TOKEN`.
      An Expo token is not limited to one channel: whoever holds it can publish to every
      tablet. Where it is stored on GitHub is therefore not a matter of taste — see §2.
- [ ] **Channel `production`** exists and points at a branch (`eas channel:list`). It is created
      by the first production build; if it is missing: `eas channel:create production`.
- [ ] **Back up the Android keystore** — `eas credentials` → Android → download the keystore and
      store it with its passwords somewhere safe and offline. It only exists in Expo's cloud;
      losing the account means no update can ever be installed over the current app.
- [ ] Turn on 2FA for the Expo account.

## 2. GitHub repository (`PronaturaNoroeste/capture-app`)

### 2.1 Mandatory before `EXPO_TOKEN` is added — the four locks

A change merged to `main` is published **over the air to every field tablet** as soon as CI is
green, and a pushed `v*` tag starts a release build with the same Expo token. So whoever can
get a commit onto `main`, or push a `v*` tag, or read `EXPO_TOKEN`, can ship code to the
tablets — these four settings are what restricts that to reviewed code and a human click, and
none of them is optional.

- [ ] **`EXPO_TOKEN` is a secret of the `production` environment — NOT a repository secret.**
      Settings → Environments → `production` → *Environment secrets*. A repository secret is
      handed to every workflow job of every branch (including the Claude automation jobs and
      any workflow file pushed to a branch); an environment secret only to the jobs that run
      in that environment, after its protection rules passed. If `EXPO_TOKEN` already exists
      under Settings → Secrets and variables → Actions → *Repository secrets*, delete it there.
- [ ] **Required reviewers on `production`** (Settings → Environments → `production`): at least
      one human; enable *Prevent self-review* if there is more than one maintainer. Every OTA
      update and every release build then waits for a click. Set *Deployment branches and tags*
      to **Selected**: branch `main` and tag `v*`. Without this, GitHub creates the environment
      unprotected on first use and OTA updates publish with no approval at all.
- [ ] **Tag ruleset for `v*`** (Settings → Rules → Rulesets → New tag ruleset, target `v*`):
      restrict **creations, updates and deletions**; bypass list = the maintainers who release —
      **not** the Claude GitHub App, no other App, no "write" role. A `v*` tag starts a release
      build, and moving one silently changes the baseline the OTA guard compares against.
- [ ] **Branch ruleset for `main`**: require a pull request with at least one approval; require
      the status check **`Typecheck, lint, test, bundle`** (job of the `CI` workflow) and "branch
      up to date"; block force pushes and deletion; **empty bypass list** — in particular the
      Claude GitHub App and repository administrators must not be able to bypass it ("Do not
      allow bypassing" / no bypass actors). The automation never needs to push to `main`.

How the workflows back this up (so the settings above are a second lock, not the only one):
`EAS Build` verifies with plain git that the tagged commit is on `main` *before* any code of
that commit runs; `EXPO_TOKEN` is not in any job environment — only the individual steps that
call `eas` receive it, never `npm ci` (run with `--ignore-scripts`), the tests or repo scripts.

### 2.2 Secrets and environments

| Name | Where | Used by |
|---|---|---|
| `EXPO_TOKEN` | secret of the **`production` environment** (see 2.1) | `EAS Update`, `EAS Build` (release) |

No other secret and **no repository variable** is needed by CI / EAS Update / EAS Build.
`EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY` are deliberately **not** GitHub
secrets (see §1); CI bundles with dummy values. Until `EXPO_TOKEN` exists, both EAS workflows
skip with a note in the job summary and stay green. (The Claude-automation and alert workflows
have their own requirements: `docs/AUTOMATION.md`.)

- [ ] `preview` environment — only if manual QA builds (`EAS Build` → *Run workflow* → profile
      `preview`) are wanted. It needs its own `EXPO_TOKEN` secret, and that token is just as
      powerful as the production one, while a preview build runs the code of **any branch**.
      So give `preview` the **same required reviewers**, or do not create its secret (preview
      builds then skip, green) and make QA builds from a maintainer's machine instead.

### 2.3 Actions and security settings

- [ ] Settings → Actions → General: workflow permissions **read-only** by default; require
      approval for workflows from outside collaborators (public repo); allow only GitHub-owned
      actions plus the third-party ones the workflows use (`expo/expo-github-action`, and those
      listed in `docs/AUTOMATION.md`).
- [ ] Settings → Code security: enable Dependabot alerts + security updates, secret scanning
      and push protection.

## 3. First release after this change — it must be an APK

This change removes `expo-location` and the location permissions: a **native change**. It
cannot go out as an OTA update, and the OTA guard will say so.

- [ ] Optional but sensible while a new APK is needed anyway: `npx expo install --fix`
      (CI currently warns that `expo` and `expo-updates` are two patch releases behind).
- [ ] Bump `app.json`: `expo.version` `1.0.4` → `1.0.5`, `android.versionCode` `5` → `6`; merge.
- [ ] `git tag v1.0.5 && git push origin v1.0.5` → **EAS Build** → download the APK from the EAS
      build page → sideload on every tablet.
- [ ] Recommended: also tag the commit the *currently installed* 1.0.4 APK was built from
      (`git tag v1.0.4 <commit> && git push origin v1.0.4`) so the version history is complete.
      That commit has no workflow files, so the tag starts no build.

From `v1.0.5` on, JS-only merges to `main` ship over the air by themselves.

## 4. Device smoke test — still owed

Nothing in this repo has been run on a physical tablet since these changes. On a real Huawei
tablet with the new APK, run `DEVICE_TESTING.md` and additionally:

- [ ] **Upgrade in place**: with 1.0.4 installed and at least one faena *pending* in the outbox,
      install 1.0.5 over it. The pending faena must still be listed and sync (this exercises the
      new local-database migration on a real pre-migration install).
- [ ] Capture offline, sync online: "Sincronización completa"; the faena is in the console.
- [ ] Start a sync and kill the app mid-way (or switch on airplane mode): after reopening, the
      faena is still under *Pendientes* and the next sync sends it — once.
- [ ] Offline for more than an hour, then *Sincronizar*: the message is "Sin conexión…", **not**
      "Tu sesión expiró". Also time the offline cold start (see §5, last item).
- [ ] *Salir* with pending faenas shows the warning; *Salir* while offline really logs out
      (reopen the app: it asks for login).
- [ ] Header **ⓘ** shows the version (`1.0.5`, later `1.0.5+<update id>` after an OTA).
- [ ] **OTA end to end**: merge a trivial text change, approve `EAS Update`, open the app twice
      with internet, confirm the change and the `+<update id>` suffix.
- [ ] Android *App info → Permissions*: no location permission.

## 5. Known limitations and follow-ups (not blockers for the pilot)

- **Crash-log upload** — errors are only stored on the tablet (last 50; header ⓘ → *Ver
  errores*). Uploading them needs a backend table + RPC that does not exist; it was not invented.
  When it exists, plug it in at `setRemoteReporter()` in `src/diagnostics/report.ts`.
- **Editing a faena whose first send actually reached the server** — if a send times out after
  the server committed, the faena shows as an error; if the técnico then edits it and syncs
  again, the RPC's `ON CONFLICT DO NOTHING` keeps the **first** version and the app reports
  success. Fixing it needs an upsert/version rule in `crear_faena_completa` (backend).
- **Shared tablets** — pending faenas are sent under whoever is logged in when *Sincronizar* is
  pressed (the RPC stamps `auth.uid()`). The app now warns on logout; it does not prevent it.
- **`device_id` is the constant `huawei-pilot-01`** for every tablet (`App.tsx`). A per-install id
  is a small change but the server-side expectations for that column were not verifiable here.
- **Data at rest** — the Supabase session and queued faenas sit unencrypted in the app's private
  SQLite file. Fine against other apps; not against a rooted/forensically imaged tablet.
  Encrypting (SQLCipher / `expo-secure-store`) is a native change.
- **Unit-test fixture** — `test/fixtures/boca_alamo_form.json` is a synthetic stand-in; the real
  seed lives outside this repo. Replace it with a copy of the real published form when convenient.
- **`npm audit`** is advisory in CI (all current findings are Expo build tooling, not shipped
  code). Review the CI job summary occasionally; Dependabot opens the update PRs.
- **Node 22** (`.nvmrc`, also used by EAS Build) leaves LTS maintenance in April 2027 — move to
  the next LTS together with an Expo SDK upgrade.
- **Offline cold start with an expired access token** may sit on "Cargando perfil…" for up to
  ~30 s while supabase-js retries the token refresh before the cached profile is used. Not
  changed here; measure it in the smoke test.
