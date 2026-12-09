# Free ($0) Windows Distribution & SmartScreen Mitigation Guide

This checklist covers the **100% free ($0)** distribution paths for Desk2D on Windows to eliminate Windows Defender SmartScreen warnings and support locked-down corporate/work PCs without purchasing a commercial EV code-signing certificate.

> **Already live today (zero setup required):** Users on locked-down work PCs can run the full Desk2D studio at `https://desk2d.com/app/` and install it as a standalone Edge/Chrome desktop app (PWA) with zero SmartScreen prompts, zero admin rights, full offline CAD support, and 100% local files.

---

## Track 1 (Recommended — Eliminates SmartScreen from Day 1): Microsoft Store (MSIX, $0)

Microsoft waives the developer registration fee for individual developers, and **Microsoft signs every submitted MSIX package with Microsoft's own trusted Store certificate** — eliminating SmartScreen warnings and enabling admin-free installation on Windows 10/11.

### 1. Register your free ($0) Individual Microsoft Store developer account
1. Open [`https://storedeveloper.microsoft.com`](https://storedeveloper.microsoft.com).
2. Click **Get started for free** and choose **Individual developer (free)** (no credit card required).
3. Sign in with your Microsoft Account (MSA) and complete the mobile photo ID + selfie identity verification.
4. Once verified, open **Partner Center** (`https://partner.microsoft.com/dashboard`).

### 2. Reserve the app name & copy Partner Center identity values
1. In Partner Center, go to **Apps and games → New product → MSIX or PWA app**.
2. Reserve the product name (e.g. `Desk2D`).
3. Open **Product management → Product identity** and copy these three exact values:
   - `Package/Identity/Name` (e.g. `<PublisherPrefix>.Desk2D`)
   - `Package/Identity/Publisher` (e.g. `CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX`)
   - `Package/Properties/PublisherDisplayName`

### 3. Wire Partner Center variables into GitHub Actions (automated builds)
In GitHub → **Settings → Secrets and variables → Actions → Variables**, add:
- `MSIX_IDENTITY_NAME` = exact `Package/Identity/Name`
- `MSIX_PUBLISHER` = exact `Package/Identity/Publisher` (`CN=...`)
- `MSIX_PUBLISHER_DISPLAY_NAME` = exact `Package/Properties/PublisherDisplayName`
- *(Optional)* `MSIX_VERSION` = explicit 4-part `A.B.C.0` override (normally auto-derived cleanly from `package.json`, e.g. `1.0.0-beta.6` → `0.99.6.0`, `1.0.0` → `1.0.0.0`, keeping the Store-reserved 4th segment at `0`).

> **Store Policy 10.2.2 safety:** `.github/workflows/release.yml` automatically packages the **Store-clean** `desk2d.exe` binary (compiled without the external NSIS auto-updater plugin) so Microsoft Store manages all updates cleanly.

### 4. Build & verify the `.msix`
- **In CI (easiest):** Tag and push the next `v*` release — `build-windows-release` automatically validates `src-tauri/msix/AppxManifest.xml.template`, builds `Desk2D-v<ver>-win-x64.msix` (+ `.sha256`), and attaches it to the workflow artifacts / release.
- **Locally (Windows + Windows 10/11 SDK installed):**
  ```powershell
  # Quick smoke check (no desk2d.exe or Windows SDK needed):
  powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-msix.ps1 -SmokeTest

  # Full Store-ready MSIX build (requires Store-clean desk2d.exe + makeappx.exe):
  $env:MSIX_IDENTITY_NAME = '<Package/Identity/Name>'
  $env:MSIX_PUBLISHER = 'CN=<Partner-Center-Publisher-GUID>'
  $env:MSIX_PUBLISHER_DISPLAY_NAME = '<PublisherDisplayName>'
  powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-msix.ps1 -ExePath .\src-tauri\target\release\desk2d.exe
  ```

### 5. Submit the `.msix` in Partner Center
1. Start a new submission in Partner Center → **Packages** and upload the **unsigned** `Desk2D-v<ver>-win-x64.msix` (Microsoft signs it during ingestion).
2. Complete **Properties** (Category: *Productivity* or *Multimedia design*), **Age ratings**, **Pricing and availability** (Free), and **Store listings** (English + Danish descriptions and screenshots).
3. In **Submission options → Notes for certification**, include a short `runFullTrust` explanation:
   > *"Desk2D is a local-first open-source (GPL-3.0) 2D CAD drafting studio built with Tauri 2 and Microsoft Edge WebView2. It uses `runFullTrust` strictly as a standard packaged Win32 desktop app to open and save user-selected CAD files (`.dwg`, `.dxf`, `.f2d`, `.dwt`, `.svg`, `.pdf`) locally. It requires no admin elevation, installs no background services, and performs zero telemetry."*
4. Submit for certification. Once published, test installing on a standard non-admin Windows account (zero SmartScreen prompt!) and optionally add the Microsoft Store badge to `desk2d.com`.

---

## Track 2 (Immediate, $0): Microsoft Security Intelligence — Software Developer Submission

For direct GitHub Release `.exe`/`.msi` downloads before Authenticode signing is active, submit each released installer directly to Microsoft Defender SmartScreen / Security Intelligence to accelerate hash reputation clearance:

1. Open [`https://www.microsoft.com/en-us/wdsi/filesubmission`](https://www.microsoft.com/en-us/wdsi/filesubmission).
2. Sign in with your Microsoft Account and select **Software developer**.
3. Upload the exact published `Desk2D-v<ver>-win-x64-setup.exe` (and optionally `Desk2D-v<ver>-win-x64.msi`) from the GitHub Release.
4. Choose **Incorrectly detected / SmartScreen false positive**, select **Microsoft Defender SmartScreen**, and include:
   - Official release page URL (`https://github.com/owskov/Desk2D/releases/tag/v<ver>`)
   - Link to `SHA256SUMS.txt` and `GPL-3.0-or-later` source archive
   - Short description: *"Desk2D is a local-first GPL-3.0 open-source 2D CAD desktop app built with Tauri 2 on GitHub Actions (`windows-latest`)."*
5. Submit and track the determination in your submission history. Re-submit on major releases until Authenticode signing (Track 3) is active.

---

## Track 3 (Optional, $0): SignPath Foundation — Free OSS Authenticode Signing

If you also want direct `.exe` and `.msi` downloads from `desk2d.com` / GitHub Releases to carry a publicly trusted Authenticode signature at $0 cost:

### 1. Confirm prerequisites
- Public repository on GitHub (`https://github.com/owskov/Desk2D`) under OSI-approved `GPL-3.0-or-later`.
- Public code-signing policy committed at [`docs/CODE_SIGNING_POLICY.md`](./CODE_SIGNING_POLICY.md).
- Multi-Factor Authentication (MFA) enabled on your GitHub account.
- Release builds run exclusively on GitHub-hosted runners (`windows-latest`) in `.github/workflows/release.yml`.

### 2. Apply to SignPath Foundation
1. Open [`https://signpath.org/apply/`](https://signpath.org/apply/) and submit an open-source application referencing:
   - Repository: `https://github.com/owskov/Desk2D`
   - Website: `https://desk2d.com`
   - Code Signing Policy: `https://github.com/owskov/Desk2D/blob/main/docs/CODE_SIGNING_POLICY.md`
2. Complete SignPath's onboarding and MFA setup once approved.

### 3. Configure SignPath + GitHub Actions (zero workflow edits required)
1. In SignPath, connect the **GitHub Trusted Build System** to `owskov/Desk2D` and allow `.github/workflows/release.yml`.
2. Create a SignPath project, an artifact configuration (default slug: `windows-installers`) covering `Desk2D-v*-win-x64-setup.exe` and `Desk2D-v*-win-x64.msi`, and a release signing policy requiring manual Approver authorization.
3. In GitHub → **Settings → Secrets and variables → Actions**:
   - **Repository Variables:**
     - `SIGNPATH_ORGANIZATION_ID`
     - `SIGNPATH_PROJECT_SLUG`
     - `SIGNPATH_SIGNING_POLICY_SLUG`
     - *(Optional)* `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` (defaults to `windows-installers`)
   - **Repository Secret:**
     - `SIGNPATH_API_TOKEN`
4. Push the next `v*` release tag:
   - `.github/workflows/release.yml` automatically uploads the unsigned `.exe`/`.msi` as a native GitHub workflow artifact, submits the SignPath signing request, waits for your SignPath approval, verifies `Get-AuthenticodeSignature == Valid` on both binaries, refreshes `.sha256` + `SHA256SUMS.txt`, and generates the Tauri Ed25519 updater manifest against the signed `.exe`.
5. Once live, add the mandatory SignPath Foundation attribution (*"Free code signing provided by SignPath.io, certificate by SignPath Foundation"*) to `README.md` and `desk2d.com`, and update the SmartScreen notice copy in `website/content/locales/{en,da}.json`.

---

## Summary Comparison

| Channel | Cost | SmartScreen | Admin Rights Required? | Best For |
| --- | --- | --- | --- | --- |
| **Browser / Edge-Chrome PWA (`/app/`)** | $0 | None | No | Locked-down corporate / work PCs (live today) |
| **Microsoft Store (MSIX)** | $0 | None (Microsoft-signed) | No | Everyday Windows 10/11 desktop users |
| **Direct `.exe` / `.msi` + Defender submission** | $0 | Reduced over time | Optional (NSIS supports per-user) | Power users & IT admins |
| **Direct `.exe` / `.msi` + SignPath Foundation** | $0 | Eliminated once trusted | Optional (NSIS supports per-user) | Direct downloads from `desk2d.com` & GitHub |
