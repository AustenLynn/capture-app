# Store readiness audit — Google Play & Huawei AppGallery

_Audited 2026-12-07 against `main` (v1.0.4 / versionCode 5). Audit only — nothing was
published, no accounts created, no builds run. Companion to
`catalog-review-app/docs/PROD_READINESS_PLAN.md`._

## Verdicts

| Store | Verdict | Blocking gaps |
|---|---|---|
| **Google Play** | ❌ **GAPS** | AAB build profile, store-distribution profile, developer account, store assets, privacy-policy URL live, data-safety form, location-permission declaration (or drop the unused permissions) |
| **Huawei AppGallery** | ⚠️ **GAPS (smaller)** | Enterprise developer account + verification, store assets, privacy-policy URL live |
| **Current sideload flow** | ✅ READY | None — this is what the app was designed for and it works today |

**Good news up front:** the app is technically compliant where it matters most.
Expo SDK 54 targets **Android 16 / API 36** ([SDK 54 changelog](https://expo.dev/changelog/sdk-54)),
which satisfies Google Play's current requirement (new apps and updates must target API 36 since
**2026-08-31** — [Play target-API policy](https://support.google.com/googleplay/android-developer/answer/11926878)).
No secrets leak into the bundle (verified: the service-role key appears nowhere in this repo;
only `EXPO_PUBLIC_SUPABASE_URL` / `_ANON_KEY` are inlined, and the anon key is publishable by
design). No cleartext `http://` endpoints. GMS-free as intended — no Firebase/GMS dependency
exists, so **no HMS work is needed for AppGallery** (no push notifications are used).

---

## Findings in the code / config

1. **✅ RESOLVED (after this audit): the location permissions and `expo-location` were
   removed** — verified unused by grep; `app.json` no longer declares any permission and the
   merged manifest has no location permission. It is a native change, so it takes effect with
   the next APK (not via OTA). The original finding, for the record:
   **🔴 Location permissions are declared but never used.** `app.json` requests
   `ACCESS_FINE_LOCATION` + `ACCESS_COARSE_LOCATION` (each listed **twice** — a harmless but
   sloppy duplicate), and `expo-location` is a dependency — but **no code in `src/` or
   `App.tsx` ever calls it**. There is no GPS capture and no map in the current app (the
   "MapLibre/OSM" note in `app.json.extra` is aspirational; no map library is in
   `package.json`). For Play this matters twice over:
   - Review flags dangerous permissions with no visible in-app use.
   - Any `ACCESS_FINE_LOCATION` declaration triggers the **location permissions declaration**
     in Play Console and in-app prominent-disclosure expectations.
   **Fix before any store submission:** either remove the two permissions + the
   `expo-location` dep (if GPS capture is genuinely not shipping), or implement the GPS field
   first. Note `DEVICE_TESTING.md`/handoff mention "GPS/map works" as a smoke item — that
   expectation does not match the code on `main`.
2. **Build profiles produce sideload APKs only.** Both `eas.json` profiles set
   `distribution: "internal"` + `buildType: "apk"`. Play requires an **AAB** uploaded via a
   store-distribution build. The change (do **not** apply until Play is actually the plan):

   ```jsonc
   // eas.json — add alongside the existing profiles
   "production-store": {
     "channel": "production",
     "environment": "production"
     // no "distribution": defaults to "store"; no buildType: defaults to app-bundle (AAB)
   }
   ```

   AppGallery accepts plain **APKs signed with your own key**, so the existing
   `production` profile output is fine for Huawei as-is.
3. **Signing.** Builds use the **EAS-managed keystore** (nothing in the repo overrides it).
   - Play: fine — enroll in **Play App Signing** (upload key = EAS key).
   - AppGallery: fine — Huawei accepts self-signed APKs and does not hold your key; their
     release certificate for verified developers is valid 3 years.
   - ⚠️ The keystore lives in Expo's cloud under the `pronatura050927` account — losing access
     to that Expo account loses the signing identity. Consider `eas credentials` → download a
     backup of the keystore to a secure place.
4. **versionCode strategy** is manual (`appVersionSource: "local"`, bump `version` +
   `versionCode` in `app.json` per release — documented in `BUILD.md`). Acceptable; both
   stores just need it monotonically increasing. `eas.json` could switch to
   `appVersionSource: "remote"` + `autoIncrement` later if manual bumps become error-prone.
5. **expo-updates is wired** (`runtimeVersion: appVersion`, update URL set). OTA JS updates
   are allowed by both stores for JS-only changes, and they work equally well for the
   sideloaded APK — this is the cheapest way to ship fixes without re-sideloading. The
   `production` channel just needs `eas update --channel production` after a JS-only change.

## Store assets inventory

| Asset | Required by | Status |
|---|---|---|
| App icon 1024×1024 | both (Play derives 512×512) | ✅ `assets/icon.png` (1024×1024) |
| Adaptive icon | Android | ✅ `assets/adaptive-icon.png` (1024×1024) |
| Splash | — | ✅ `assets/splash.png` |
| **Feature graphic 1024×500** | Play (mandatory) | ❌ missing |
| **Screenshots** (≥2 phone; 7–10" tablet set recommended — it *is* a tablet app) | Play | ❌ none in repo |
| Screenshots (per device class) | AppGallery | ❌ none in repo |
| Short + full description (Spanish) | both | ❌ not written |
| **Privacy-policy URL** | both (Play mandatory since the app collects personal data) | ⏳ being produced by the console workstream at `https://<console-domain>/privacidad` — must be **live** before submission |

## Google Play specifics

- **Developer account**: none exists today. One-time **US$25**. For an organization,
  registering as an **organization account** needs a **D-U-N-S number** (can take weeks to
  obtain) — but it is exempt from the closed-testing gate below, and Pronatura Noroeste, A.C.
  should register as an organization anyway (personal accounts show an individual's name and
  address publicly).
- **12-tester / 14-day rule**: personal accounts created after 2023-11-13 must run a closed
  test with ≥12 testers opted in continuously for 14 days before production access.
  **Organization accounts are exempt** (per current reporting — reverify in Play Console at
  registration time: [Play help](https://support.google.com/googleplay/android-developer/answer/14151465)).
  With ~6 real users, satisfying the personal-account rule would be artificial — one more
  reason to register as an organization *or* avoid Play entirely.
- **Data-safety form** (what to declare, given what the app actually does):
  - *Personal info → Name*: collected (fisher names in faena records), app functionality,
    not shared with third parties, encrypted in transit (HTTPS to Supabase), stored
    server-side; also cached on-device (SQLite) for offline use.
  - *Location*: **only if the permissions stay** — precise location, app functionality, not
    shared. If permissions are removed, declare no location collection.
  - *App activity / device IDs*: none collected (no analytics SDK present — verified).
  - Data deletion: handled by the organization's admins on request (see privacy policy).
- **Account deletion requirement**: Play's policy targets apps that let users **create**
  accounts in-app. This app has no sign-up — accounts are created by administrators.
  The strict in-app + web deletion-URL requirement therefore shouldn't apply, but the
  data-safety form still asks how users can request deletion → answer: via the
  organization (contact in the privacy policy). Keep a short written procedure for it.
- **Content rating questionnaire**: utility/productivity app, no UGC visible to others, no
  ads, no violence — expect **Everyone / PEGI 3**. Straightforward.
- **Login for review**: Google's reviewers need working credentials for a login-gated app —
  provide the `Test_07072026` técnico account (PRUEBAS — never a real técnico) in the
  "App access" section, and expect test faenas to be captured by reviewers (purge via the
  console's 🧹 Datos de prueba afterwards).
- **Target API**: compliant (API 36 via SDK 54) — but note the policy moves annually
  (one year after each major Android release). Staying on current Expo SDKs keeps this solved.

## Huawei AppGallery specifics

1. **Developer account**: register Pronatura Noroeste as an **enterprise developer** at
   developer.huawei.com — via D-U-N-S number *or* business license + legal representative ID
   ([Huawei verification paths](https://developer.huawei.com/consumer/en/doc/start/policycenter-0000001053129900)).
   Account itself is free; verification review ~1–2 working days.
2. **App signing**: upload the APK signed with the existing EAS key — Huawei doesn't hold it.
3. **Submission**: AppGallery Connect → new app → upload APK, Spanish listing, screenshots,
   privacy-policy URL, rating questionnaire. Review typically 1–2 working days. Provide the
   PRUEBAS test login for review here too.
4. **No HMS needed**: the app uses no push, no maps SDK, no IAP — nothing that would require
   HMS Core integration on GMS-free devices.
5. **Regional note**: check at submission that AppGallery distribution to **Mexico** is
   enabled for the account/app (market availability is selected per-app in AGC).

## Recommendation

For an internal tool with **~6 managed users on known Huawei tablets**:

| Option | Cost | Effort | Fit |
|---|---|---|---|
| **(a) Keep sideloading + use EAS Update for JS fixes** | $0 | ~none (already wired) | ✅ **Recommended** |
| (b) Huawei AppGallery | $0 + enterprise verification paperwork | listing assets, review, per-release submission | Worth it **only** if OTA install/update on the tablets is painful in the field |
| (c) Google Play (closed testing / internal track) | $25 + D-U-N-S/org registration | highest: AAB profile, data-safety, assets, review, permission cleanup | ❌ Skip — the fleet is Huawei (no Play Services on those tablets anyway, so Play **can't even reach them**) |

**(a)** is the pragmatic choice: the devices are Huawei (GMS-free — the Play Store isn't on
them), the user count is tiny and known, and `expo-updates` already gives OTA delivery of
JS-level changes; a new APK sideload is only needed for native-level changes (Expo SDK bumps,
new native deps). If the org later wants managed distribution, do **(b)** — it reaches these
exact devices and costs only paperwork. Before *any* store submission, resolve finding #1
(unused location permissions) and have the privacy-policy URL live.

### Pre-submission checklist (if/when a store is chosen)
- [ ] Remove unused location permissions + `expo-location`, **or** ship GPS capture first
- [ ] Privacy policy live at a public URL (console `/privacidad`)
- [ ] Feature graphic 1024×500 + ≥4 tablet screenshots + Spanish descriptions
- [ ] Back up the EAS keystore (`eas credentials`)
- [ ] (Play) org developer account + D-U-N-S; AAB `production-store` profile; data-safety form
- [ ] (AppGallery) enterprise verification; Mexico availability; APK upload
- [ ] Review login: `Test_07072026` (PRUEBAS técnico); purge test faenas after review

### Sources
- [Play target API level policy](https://support.google.com/googleplay/android-developer/answer/11926878)
- [Expo SDK 54 changelog (Android 16 / API 36)](https://expo.dev/changelog/sdk-54)
- [Play closed-testing requirements for personal accounts](https://support.google.com/googleplay/android-developer/answer/14151465)
- [Huawei developer verification](https://developer.huawei.com/consumer/en/doc/start/policycenter-0000001053129900)
- [AppGallery release FAQ (certificates)](https://developer.huawei.com/consumer/en/doc/app/agc-help-releasefaq-0000001110342644)
