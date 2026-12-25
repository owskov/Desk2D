# Versioning & Release Process

Desk2D follows **Semantic Versioning 2.0.0 (`MAJOR.MINOR.PATCH`)** and **Keep a Changelog**.

## Single Source of Truth
- App release version lives in `package.json` (`"version"`).
- Vite automatically injects `__FREE2DCAD_APP_VERSION__` from `package.json` into the startup log banner and Help Center footer.
- `scripts/package-v1-release.ps1` automatically reads the version from `package.json` unless `-Version` is explicitly overridden.
- Note: `.f2d` document schema version (`3.0.0` in `src/libs/core/types.ts`) is intentionally decoupled from the app release version so saved `.f2d` files remain forward/backward compatible across app releases.

## Microsoft Store

The Microsoft Store workflow runs after a successful release tag push starting
with `v1.0.0-beta.16`. Keep the tag at the tip of `main` until submission, or at
most one automation-only commit behind it (see below). The
workflow checks the published MSIX against GitHub's asset digest, SHA256SUMS,
the expected publisher, identity, architecture and version. It submits a new
x64 package for certification using the existing immediate publication policy.
Microsoft still performs certification. An existing draft stops the workflow.

The final rolling updater step sends a `desk2d-store-release` repository
dispatch with the numeric release run ID. The Store workflow independently
checks the run, its completion, the repository, the tag and the commit through
GitHub before submitting. The release commit must be the tip of `main`, or
`main` may be exactly one child commit ahead when that child only modifies or
adds files under `.github/` or the post-build automation scripts listed in
`RELEASE_AUTOMATION` in `scripts/microsoft_store.py`. Anything else, including
two commits, a merge, a side branch, app code or build and packaging scripts,
is rejected with `Release must match main`.

Before tagging a beta, run the CI workflow manually (`workflow_dispatch`) on the
candidate branch. A manual run includes the Windows Edge UI check (Suite 07),
which a push runs only on `main`. `npm run release:check` also fails early when a
workflow runs a Test Lab suite without building the profiles it needs.
Running the release workflow manually on the candidate branch builds the Linux
packages the same way as the tag does. Both CI and release install the Ubuntu
packages through `.github/scripts/apt-install.sh`, which limits each download to
5 minutes and tries three times. Every job in the CI, release and Store workflows
has a `timeout-minutes` limit, so a stalled step fails the run instead of hanging
for GitHub's default of 6 hours. `npm run release:check` fails when a job loses
its limit or a workflow fetches packages without the script.

Add optional `storeNotesEn` and `storeNotesDa` fields to the latest entry in
`website/content/releases.json` for Store-specific release notes. Otherwise the
listing points to the localized changelog and identifies the version.

Manual runs are read-only. They report the status of any pending submission,
verify the published Store configuration and check
the public MSIX selected by the rolling updater. Run the offline tests with
`python -B -m unittest discover -s scripts -p test_microsoft_store.py`.
If submission fails, inspect the existing submission before retrying. Manage
API-created drafts through the [Store submission API](https://learn.microsoft.com/en-us/windows/uwp/monetize/manage-app-submissions).
The workflow never deletes a draft or retries a commit.

Restrict the `microsoft-store` GitHub environment to the `main` branch. Its Entra
federation requires the exact GitHub environment subject and the environment
secrets `MS_STORE_CLIENT_ID` and `MS_STORE_TENANT_ID`. Keep the existing repository
variables `MSIX_IDENTITY_NAME` and `MSIX_PUBLISHER` in sync with Partner Center.

## Version Policy
- **PATCH (`1.0.1`):** Bug fixes, DWG/DXF import edge cases, rendering/snap fixes, documentation updates.
- **MINOR (`1.1.0`):** Backward-compatible 2D CAD commands, UI enhancements, performance improvements.
- **MAJOR (`2.0.0`):** Major product milestones (e.g. rebrand, Pro/AI edition, breaking schema changes).

## Branching & Git Tags
- `main` — Always releasable; every release is tagged with an annotated Git tag `vX.Y.Z` (e.g. `v1.0.0`).
- Feature / bugfix work — Use short-lived branches (`feat/...`, `fix/...`, `perf/...`) merged cleanly into `main`.

## Feature checks for every release

Register CAD commands in the command catalog and groups in the feature registry. Use a static
`cmd` on Ribbon buttons, including buttons that open a dialog directly. Register desktop tools
and prompts in their existing TypeScript definitions. The release checks read these sources.
A new ordinary command or group belongs in every edition by default. Keep intentional differences
in `scripts/release-catalog.mjs` and the Windows package policy in `scripts/verify-windows-agent.mjs`
under review when changing edition support. Preview and Core retain their existing visibility rules.

- `npm run release:sync` regenerates the embedded MCP manifest and both Test Lab matrices.
  Install dependencies with `npm ci` and `npm --prefix test-lab ci` first. The npm version bump runs it automatically. Include changed generated files in the feature
  commit when developing between releases. CI checks the committed files without rewriting them.
- `npm run release:check` validates the snapshots, executor coverage and negative controls.
  Run `node scripts/verify-release-frontend.mjs agent dist` after the default desktop build.
  Use `clean` for browser-only packages and `ai` for the legacy voice/Live Bridge build. Checks follow imported production
  chunks from the entry page and compare command metadata, groups, static Ribbon controls and the data-driven Power Edit catalog.
- The release job checks the extracted portable ZIP and the MCP responses from unpacked MSI,
  NSIS and, when packaged, MSIX executables. All three must match every tool, schema and prompt.
  MSI, Store and NSIS use the same verified desktop frontend. The Store executable must match the staged binary.
  AI Chat and Connect AI Agent remain experimental. The browser app and portable ZIP explicitly
  opt out of native MCP. Store builds retain Store updates and omit permanent external registration.
- These checks establish catalog presence. Keep workflow tests for behavior, dynamic controls,
  permissions and UI visibility. Test installed Store identity and updates on Windows separately.
  Extend the discovery code and add a negative test when introducing a new registration mechanism.

## Beta Performance Gate

Before cutting or tagging a new beta or stable release, run the beta-to-beta performance gate against the previous release tag to catch structural performance regressions, bundle bloat, and timing slowdowns:

```bash
node scripts/bench-beta-gate.mjs --base <prev-tag> --cand HEAD
```

Omit `--base` to automatically compare `HEAD` against the latest `v*` tag whose commit differs from `HEAD`. Prerequisites are `npm ci`, `npm --prefix test-lab ci`, and a local Edge/Chrome/Chromium binary (no private files or fixed paths are required).

- **How it works:** Extracts both revisions via `git archive` into a temporary directory, builds isolated `dist-test` and `dist-prod` outputs, verifies `BUILD_COMMIT.txt` on both local HTTP servers (`127.0.0.1:0`), and generates deterministic SHA-256-verified synthetic drawings on demand via `scripts/bench-fixtures.mjs` (`simple-50k.dxf`, `heavy-50k.f2d`, `heavy-200k.f2d`).
- **Layer 1 (hard gate, exit code `1` on failure):** Deterministic checks that produce identical results on a busy machine — production bundle gzip sizes (`index-*.js` and `sw.js` `BUILD_PRECACHE_ASSETS`), engine counters (scene index reuse on layer toggle, `O(1)` overlay entity reads, `curvedCompositeIndices`, Canvas2D sub-pixel LOD call counts, box-selection block lookup memoization, DXF handle `Set.add` count), single-paint browser layer toggles, and JS heap after forced GC.
- **Layer 2 (timing signal, alternating A/B/B/A pairs):** Runs 6 alternating pairs across core CAD actions (`open`, `zoom`, `pan`, `osnapMove`, `windowSelect`, `delete`, `undo`, `layerOff`, `save`). When average host CPU is `>= 40%`, Layer 2 reports `NOT_MEASURED` (busy host) without failing the gate; run on a quiet machine (or pass `--fail-on-layer2`) when you need a clean timing comparison.

## Step-by-Step Release Checklist
1. **Bump version:**
   ```bash
   npm run release:bump -- patch   # or minor / major / 1.0.1
   ```
2. **Update release documentation:**
   - Move items from `[Unreleased]` to `[X.Y.Z] - YYYY-MM-DD` in `CHANGELOG.md`.
   - Update `RELEASE_NOTES.md` with user-facing highlights.
3. **Run all automated quality gates:**
   ```bash
   npm run release:check
   npm run typecheck
   npm test
   npm run check-licenses
   npm run build:ai    # verify v2 AI build stays healthy
   npm run build       # verify the standard desktop build with experimental AI
   node scripts/bench-beta-gate.mjs --base <prev-tag> --cand HEAD
   ```
4. **Run launcher smoke tests (Windows):**
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\desktop\Launch-Desk2D-App.ps1 -SmokeTest
   powershell -NoProfile -ExecutionPolicy Bypass -File .\desktop\Launch-Desk2D-App.ps1 -Web -SmokeTest
   ```
5. **Package portable Windows release ZIP (with GPL v3 source archive & SHA-256):**
   ```bash
   npm run release:package
   ```
   *(Optional: pass `-IncludeThirdPartySource` directly to `scripts/package-v1-release.ps1` to bundle upstream `@mlightcad/libredwg-web` and GNU LibreDWG source tarballs inside `source/third-party/`.)*
6. **Commit, verify CAD exchange and create an annotated Git tag:**

   CI and the release workflow run the large synthetic DXF/DWG round trip in
   `npm run release:check`. For a quick local check use `npm run test:cad-exchange`.
   The cases include malformed solid fills from older versions, dimension arrows,
   anonymous block references, hidden layers, table counts around 256 and
   polylines around 20,000 vertices. The large case adds 100,000 lines.

   For official releases run `npm run release:cad` on the clean release commit
   on a Windows host with AutoCAD LT. Set `DESK2D_LT_CONSOLE` to the console
   executable if it is outside the default LT 2027 location. With
   `git config core.hooksPath .githooks`, a version tag push on this host
   automatically runs the native check. A missing reader on other hosts is
   reported as unavailable. Require 22 files with zero AUDIT errors or erasures
   and correct marker geometry. Archive the commit-bound result from
   `test-lab/runs/exchange/` privately. No user drawings are required.

   ```bash
   git add -A
   git commit -m "chore(release): prepare vX.Y.Z"
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   ```
7. **Build, audit & deploy the online edition (`desk2d.com` + `/app/`):**
   - Ensure the repository tree outside `website/` is clean (so `/app/source/` archives the exact built commit for GPL-3.0 compliance), and verify version parity in `website/site.config.json` and `website/content/releases.json`.
   - Build and audit locally:
     ```bash
     npm --prefix website run build:all
     npm --prefix website run test:audit
     npm --prefix website run test:feedback
     ```
   - Push `main` and the release tag (`git push origin main --follow-tags`) to trigger `.github/workflows/release.yml` (desktop installers) and the Cloudflare Pages production deploy for `desk2d.com` (`npm run build:all` inside `website/`, output `website/dist/`).
   - **Cloudflare Cache Hygiene (mandatory for PWA updates):**
     - `website/_headers` serves `/app/sw.js` with `Cache-Control: no-cache, no-store, must-revalidate` and `CDN-Cache-Control: no-store`.
     - In Cloudflare Dashboard → **Caching → Configuration**, keep **Browser Cache TTL** set to **Respect Existing Headers** so Cloudflare never overrides `/app/sw.js` with a 4-hour `max-age=14400` header.
8. **Post-launch live verification (mandatory):**
   ```bash
   npm run release:verify-live -- --expect-commit $(git rev-parse HEAD)
   ```
   This verifies live production across `/` (version & zero cookies), `/version.json` (version & `no-store`), `/app/` (CSP & entry bundle), `/app/sw.js` (uncached `no-store`, zero `max-age`, matching precache manifest, `DESK2D_SKIP_WAITING` handshake), the live JS bundle (exact version & zero AI bytes), and `/app/source/SOURCES.txt` (exact version & commit SHA). Also confirm `/api/feedback` (in-app + website) and Windows release SHA-256 parity.

## Native Desktop In-App Auto-Updater Signing (One-Time Setup)
Desk2D's Tauri 2 desktop app supports Ed25519-verified in-app updates on **Windows NSIS (`.exe`)**, **macOS (`.app`)**, and **Linux (`.AppImage`)**. **Windows MSI (`.msi`)**, **Portable ZIP**, **Linux `.deb`**, and unsigned local builds automatically fall back to direct download links on `desk2d.com/dl/*`.

To activate signed in-app updates on GitHub Releases:
1. Generate an Ed25519 Tauri signing keypair locally (never commit the private key):
   ```bash
   npx --yes @tauri-apps/cli@2.13.0 signer generate -w ~/.tauri/desk2d-updater.key
   ```
2. Add the **private key** content as GitHub Actions Repository Secrets (used ONLY in the isolated signing step of `publish-release`, never exposed to `cargo build`):
   - `TAURI_SIGNING_PRIVATE_KEY` (contents of `desk2d-updater.key`)
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (the password you chose, or empty if none)
3. Add the **public key** content (contents of `desk2d-updater.key.pub`) either as a GitHub Actions Repository Variable named `TAURI_UPDATER_PUBKEY`, or commit it under `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`.
4. Push a `v*` release tag — `.github/workflows/release.yml` signs the staged NSIS `.exe`, macOS `.app.tar.gz`, and Linux `.AppImage` artifacts in an isolated post-build step, publishes `latest.json` to both the release tag and the rolling `updater-latest` tag (so both beta pre-releases and stable releases are discoverable immediately).

> **macOS runners and capacity cancellations:** The release build and the CI WebKit check run macOS on the standard Intel runner (`macos-26-intel`). It still builds the Universal (`arm64` + `x86_64`) app. GitHub often left Apple Silicon (`macos-latest`) jobs without a runner and cancelled them after about 15 minutes. The Apple Silicon checks run in `.github/workflows/macos-arm64.yml`, which never blocks CI or a release. It runs Suite 09 and the Rust tests on pushes to `main`, and a startup smoke test of each successful release's `.dmg` with SHA-256 verification. The release itself starts only the Intel slice, so after every release check that the *macOS Apple Silicon checks* run for it is green. If it is red for a reason other than a missing runner, treat it as a release fault before you announce the release. If a job fails or is cancelled, the `runner-diagnostics` job writes the cause to the run summary. *No GitHub runner (capacity)* means no Desk2D step ran: run `gh run rerun <run-id> --failed` later. *GitHub runner stopped* means the machine went away during the job: re-run the failed jobs once, and treat it as a fault only if it fails the same way again. *Job failed*, *Job timed out* and *Job cancelled after start* are real faults, so read the log before you re-run.
>
> **Rolling manifest recovery (`updater-latest`):** The `update-rolling-manifest` job is serialized with `concurrency.queue: max` and enforces strict SemVer 2.0.0 anti-rollback. If a transient GitHub failure ever leaves `updater-latest` without a completed `latest.json` asset, re-run the latest release tag's workflow (or publish the next `v*` tag) — the job automatically verifies it against published releases and self-heals `latest.json`.
>
> **Unattended Windows NSIS uninstall automation:** Standard NSIS `uninstall.exe` detaches through a temporary bootstrap process unless invoked with `_?=<InstallDir>`. For automated deployments that need synchronous completion and exact worker exit codes (including exit code `79` if an AppData recovery path could not be recorded to `HKCU\Software\Desk2D\LastAppDataRecoveryPath` or the UTF-16LE fallback log `%WINDIR%\Logs\Desk2D\desk2d-appdata-recovery-u16.log` when elevated / `%TEMP%\desk2d-appdata-recovery-u16.log` when non-elevated), invoke the setup executable with exact standalone switches `Desk2D-setup.exe /DESK2D_UNINSTALL [/AllUsers|/CurrentUser] [/S|/P] [/DELETEAPPDATA]`. `/AllUsers` requires an elevated caller and `/CurrentUser` requires a non-elevated caller (an elevated caller intentionally fails closed with exit code `1` rather than running a user-writable HKCU uninstaller). The wrapper verifies and pins the registered `uninstall.exe`, waits synchronously with `_?=<InstallDir>`, cleans up the remaining uninstaller binary and empty folder under the scope and directory locks, and forwards the worker's exact exit code.
