# Pure Sudoku — Material 3, Offline & Ad-Free

Pure Sudoku is an offline-first, ad-free Material Design 3 Sudoku PWA and Kotlin Android wrapper with zero external runtime dependencies and zero Android permissions.

> **Need an offline-first PWA, hardened Kotlin Android WebView app, or automated store release pipeline?** I offer fixed-scope engineering sprints and 48-hour fixes: [trishul-dev.com/hire](https://www.trishul-dev.com/hire)

## Screenshots

| Light Indigo & Smart Hint | Dark Mode & Auto-Notes | Emerald Material 3 Theme | Dark Mode Settings |
| :---: | :---: | :---: | :---: |
| <img src="./docs/screenshots/screenshot-1-light-gameplay.png" width="200" alt="Light Indigo gameplay with Smart Hint" /> | <img src="./docs/screenshots/screenshot-2-dark-notes.png" width="200" alt="Dark Mode with Auto-Notes enabled" /> | <img src="./docs/screenshots/screenshot-3-emerald-theme.png" width="200" alt="Emerald Material 3 accent theme" /> | <img src="./docs/screenshots/screenshot-4-dark-settings.png" width="200" alt="Dark Mode Game Settings modal" /> |

## Features

- **Five modes:** Calibrated 4-tier difficulty ladder (**Easy**, **Medium**, **Hard**, **Expert**) plus a deterministic local-date **Daily Challenge** with separate saved-slot persistence
- **Verified unique & graded puzzles:** Bitmask + MRV solver guarantees a single unique solution, grades logical complexity across **Tier 1** (Naked Singles), **Tier 2** (Hidden Singles), **Tier 3** (Locked Candidates & Naked/Hidden Pairs), and **Tier 4** (Naked/Hidden Triples, X-Wing, XY-Wing, Swordfish), and runs off the main thread via a Web Worker
- **Full gameplay suite:** Smart Hints (Mistake Fix, Naked/Hidden Singles, Pointing/Claiming, Naked/Hidden Pairs & Triples, X-Wing, XY-Wing, Swordfish, and labeled Reveal), Pencil Notes, Auto-Notes (disabled on Hard & Expert), Undo/Redo with persisted history, Cell-First & Number-First input, optional manual checking mode, stats & consecutive-day Daily streaks, Light/Dark & accent themes, Web Audio, native Android sharing, and haptics
- **Strictly offline & private:** No ads, accounts, analytics, CDNs, or network requests at runtime

## Project Structure

- `www/` — Canonical modular web app (`index.html`, `styles/tokens.css`, `styles/app.css`, `js/engine.js`, `js/worker.js`, `js/audio.js`, `js/storage.js`, `js/app.js`, `manifest.webmanifest`, `sw.js`, and vector/generated `icons/`)
- `android/` — Zero-permission Kotlin Android wrapper serving bundled `www/` assets over a strict `https://appassets.androidplatform.net/assets/` allowlist (`allowFileAccess = false`, `blockNetworkLoads = true`), synced automatically at Gradle build time
- `tests/` — Unit tests (`engine.test.mjs`, `release.test.mjs`) and Playwright mobile/accessibility smoke suite (`ui_smoke.py`)
- `scripts/` — Local server (`serve.mjs`), zero-dependency PNG icon generator (`generate-icons.mjs`), PWA packager (`package-pwa.sh`), atomic version bumper (`set-version.mjs`), and optional manual asset sync (`sync-android.mjs`)

## Run Locally

No `npm install` is required. Node.js 20+ is recommended:

```sh
npm test
npm start
```

Open `http://127.0.0.1:4173` (configurable via `HOST` and `PORT`). To package the offline PWA archive:

```sh
npm run package:pwa
```

To bump the version atomically across `package.json`, `www/sw.js`, and `.github/release-request.json` (with downgrade protection):

```sh
npm run version:set -- 0.2.6
```

## Android

- **Package ID:** `com.trishul.sudoku` (retained from `v0.1.0` for upgrade continuity)
- **`versionCode`:** Derived from `package.json` SemVer (`major * 1_000_000 + minor * 1_000 + patch`), e.g. `0.2.6` → `2006`
- **SDK targets:** `compileSdk = 36`, `targetSdk = 36`, `minSdk = 24`
- **Toolchain:** Gradle `8.13`, AGP `8.13.2`, Kotlin `2.1.20`, Java `17`
- **Assets:** `android/app/build.gradle.kts` syncs `www/` (excluding `sw.js` and `manifest.webmanifest`) into generated build assets automatically—no duplicated assets are tracked in Git

```sh
npm run icons
cd android
gradle :app:assembleDebug
```

## CI & Signed Releases

- `.github/workflows/verify.yml` runs unit/invariant tests, SemVer downgrade verification, PWA packaging, Android debug APK build + zero-permission verification, and Playwright mobile/landscape/accessibility smoke tests.
- `.github/workflows/release.yml` triggers on `vX.Y.Z` tags or manual `workflow_dispatch`. It runs a `verify` job (unit tests + Playwright UI smoke) before gating signing and publishing behind the `release` GitHub Environment.
- Required secrets in the `release` environment: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.

## Commercial Support & Custom Work

If you're building or shipping an offline-first web or Android product and want hands-on engineering help, I offer fixed-scope sprints and 48-hour fixes:

- **Offline-first PWAs & zero-dependency engines:** Fast, accessible Material 3 interfaces, Web Workers, service worker caching, and client-side solvers or games without framework bloat.
- **Hardened Kotlin Android WebView wrappers:** Zero-permission offline bundling, `appassets.androidplatform.net` asset allowlisting, edge-to-edge/Predictive Back compliance, and R8/ProGuard release tuning.
- **Automated mobile CI/CD & store publishing:** Reproducible signed APK/AAB pipelines, Playwright mobile smoke suites, and automated releases to GitHub Releases and PhonePe Appstore.

Book a fixed-scope sprint at [trishul-dev.com/hire](https://www.trishul-dev.com/hire) or email [sumit.dhaka@trishul-dev.com](mailto:sumit.dhaka@trishul-dev.com).

## License

MIT — see [LICENSE](./LICENSE).
