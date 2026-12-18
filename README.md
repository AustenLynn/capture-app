# capture-app — Pronatura Noroeste fisheries field-capture

Offline-first **Expo / React Native** app that renders the admin-published form-definition,
captures a fishing trip (`faena → captura → medición …`) **offline**, and syncs it atomically
to Supabase via the `crear_faena_completa` RPC. **GMS-free** for Huawei tablets.

Design: `../Planning/AppDashboardSpec/` (07 plan, 08 form builder, 09 form). Backend:
`../Planning/supabase/`.

## Architecture (the offline round-trip)

```
published form-definition (formulario.definicion)  ─pull→  cached on device
        │
   renderer (src/ui)  ──collect answers──►  engine (visible_si / validation)
        │
   buildPayload (src/forms)  ──route core|child|custom|ui, kg→gr──►  RPC payload
        │
   outbox (src/sync, SQLite)  ──offline queue, retry──►  syncFaena → crear_faena_completa
```
All ids are **client-generated UUIDs**; the RPC is **idempotent**, so the outbox only needs
at-least-once delivery (re-sending after a crash never duplicates).

## Layout

```
index.ts          installs the global error handlers, registers src/ui/Root
App.tsx           login → bootstrap (profile, catalogs, form) → capture / pendientes / sync
src/forms/        types.ts · buildPayload.ts (answers→RPC payload) · engine.ts (visibility/validation)
src/sync/         outbox.ts (offline queue) · supabaseClient.ts (auth, syncFaena) · fetchTimeout.ts
src/db/           database.ts + migrations.ts (SQLite, versioned schema) · outboxStore.ts ·
                  catalogMirror.ts · kvStorage.ts
src/catalog/      local catalog search / proposal reconcile
src/diagnostics/  errorLog.ts (bounded local error log) · report.ts (the ONE error-reporting hook)
src/ui/           Root.tsx (config gate + error boundary) · FormRenderer · Field · CatalogPicker · Login
src/configCheck.ts  boot-time validation of EXPO_PUBLIC_* (shared with scripts/check-env.mjs)
test/             node --test unit tests (pure logic) + fixtures/
scripts/          check-secrets.mjs · check-env.mjs · ota-guard.mjs · check-release.mjs (CI/CD guards)
                  build_payload_cli.mjs (bridge used by the backend integration check)
.github/          workflows: CI, EAS Update (OTA), EAS Build (APK) · dependabot.yml
```

## Tests and checks

Pure logic is unit-tested in Node — no device needed. **Use an official Node 22 build**
(`.nvmrc` pins it; `nvm use`). Some distro-packaged Node binaries are compiled without
TypeScript stripping and fail with `ERR_NO_TYPESCRIPT`.

```bash
npm ci
npm run typecheck   # tsc --noEmit (App.tsx, index.ts, src, test)
npm run lint        # eslint (eslint-config-expo), zero warnings allowed
npm test            # node --experimental-strip-types --test "test/*.test.mjs"
```
Covers: payload routing (faena / child / singleton like especie_objetivo / custom / ui-dropped),
kg→gr transform, empty-instance dropping; the engine (branch-by-gear visibility, carnada-skip,
conditional-required, range validation, gated sections); the outbox (success, retry, no
duplicate send, re-enqueue, **recovery of a send interrupted by a crash, a poison faena not
blocking the queue, edit/delete during a send, single-flight**); the SQLite migrations (run
against a real SQLite: fresh install, upgrade of a pre-migration install with queued faenas,
rollback of a failed migration); config validation; the local error log; the fetch timeout;
the secret scanner.

`test/buildPayload.test.mjs` runs against `test/fixtures/boca_alamo_form.json`, a **synthetic**
stand-in with the structure of the seeded form. To run it against the real seed (kept outside
this repo): `FORM_SEED_PATH=../Planning/supabase/seed/boca_alamo_form.json npm test`.

**Proven end-to-end against the live dev DB** (in `../Planning/supabase`): the real published
form-definition → `buildPayload` → real `crear_faena_completa` → correct graph, kg→gr, idempotent
re-sync, cascade cleanup.

## CI/CD — how a change reaches the tablets

```
pull request ──► CI (typecheck · lint · tests · expo-doctor · Android bundle · secret guard)
      │ merge to main
      ▼
     CI on main ──success──► EAS Update ─ OTA guard: native fingerprint == tag v<version>?
                                 │ yes (JS-only)                      │ no
                                 ▼                                    ▼
                    environment "production"            "native change — needs a new build"
                    eas update --channel production      (nothing published, run stays green)
                                 │
                         tablets download it on the next launch with internet

tag v<version> ──► EAS Build (release checks · verify · eas build -p android --profile production)
                       └─► APK on the EAS build page ──► sideload ──► device smoke test
```

- **A JS-only fix** (anything under `src/`, `App.tsx`, texts, validation…): merge to `main`.
  When CI is green the update is published to the `production` channel automatically (after
  the approval of the `production` environment — its reviewers are mandatory, see
  `docs/PRODUCTION_CHECKLIST.md` §2.1). No APK, no visit to the tablets.
- **A native change** (adding/removing/upgrading a package with native code, `app.json`
  plugins/permissions/icons, `eas.json`, an Expo SDK bump): the OTA guard refuses it. Bump
  `expo.version` **and** `android.versionCode` in `app.json`, merge, then
  `git tag v<version> && git push origin v<version>` → EAS Build → sideload the APK.

Why the guard exists, what counts as native, rollback and the manual commands: **`BUILD.md`**.
Everything the owner still has to configure (secrets, environments, branch protection, keystore
backup, the device smoke test): **`docs/PRODUCTION_CHECKLIST.md`**.

## Production behaviour worth knowing

- **Config gate** — a build without valid `EXPO_PUBLIC_SUPABASE_URL` / `_ANON_KEY` shows
  "Configuración incompleta" instead of crashing; a service-role key is refused outright.
- **Crashes** — a render crash shows a recoverable Spanish screen (*Reintentar* / *Reiniciar*).
  Render crashes, uncaught JS errors and unhandled promise rejections are stored locally (last
  50, SQLite) and can be read on the tablet: tap the header **ⓘ** → *Ver errores*. Nothing is
  uploaded; `src/diagnostics/report.ts` → `setRemoteReporter()` is the single place to plug a
  remote reporter in later.
- **Outbox** — sync is manual (*Sincronizar*), by design: a técnico can still edit or delete a
  pending faena. A faena leaves the queue only when the server confirmed it or the técnico
  deleted it. Synced faenas stay on the tablet for 30 days as a safety copy, then are purged.
- **Network** — every request has a deadline (30 s; 90 s for the sync RPC), so a dead link falls
  back to the offline cache instead of hanging.
- **Local database** — schema changes go through `src/db/migrations.ts` (append-only, additive,
  transactional). Read the rules at the top of that file before touching it.

## Device notes (GMS-free / Huawei)

- Distribution: **APK sideload / Huawei AppGallery** — NOT Play Store. No FCM, no Google Play
  Services dependency.
- **No GPS / map yet.** The app requests no location permission (`expo-location` was declared
  but never used and has been removed). If GPS capture is built later, add the package and its
  permissions together with the feature — that is a native change → new APK.
- A **Day-0 smoke test on a real Huawei tablet** is required before field use
  (`DEVICE_TESTING.md`).

## Setup (local development)

```bash
nvm use                # Node from .nvmrc
npm ci
cp .env.example .env   # set EXPO_PUBLIC_SUPABASE_URL / _ANON_KEY (DEV project — never prod)
npm start              # after changing .env: `npx expo start --clear` (Metro caches the old values)
```
