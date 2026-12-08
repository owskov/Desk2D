# Desk2D Code Signing Policy

> **Status & Applicability Notice:** This policy defines the governance, build provenance, and privacy commitments required for free open-source Windows Authenticode code signing through the **SignPath Foundation** (`https://signpath.org/`). It applies to official public `GPL-3.0-or-later` Desk2D builds once SignPath signing is enabled in CI, and may be updated or replaced at any time if Desk2D transitions to another code-signing provider or certificate authority.

## Attribution

> Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

*(Displayed publicly when SignPath Foundation signing is active for official Windows `.exe`/`.msi` releases.)*

---

## 1. Scope of Signed Artifacts

Official Windows desktop releases of Desk2D are distributed under **GNU GPL v3.0 or later (`GPL-3.0-or-later`)** from the public GitHub repository (`https://github.com/owskov/Desk2D`).

- **Authenticode-signed via SignPath (when configured):**
  - Windows x64 NSIS Installer (`Desk2D-v<version>-win-x64-setup.exe`)
  - Windows x64 WiX MSI Installer (`Desk2D-v<version>-win-x64.msi`)
- **Signed by Microsoft Store (separate channel):**
  - Windows x64 MSIX Package (`Desk2D-v<version>-win-x64.msix`) is uploaded unsigned to Microsoft Partner Center and signed exclusively by Microsoft during Store ingestion.
- **Not submitted to SignPath:**
  - Third-party binaries or unrelated external software.
  - Local developer builds, pull-request builds, or experimental AI-enabled builds (`VITE_ENABLE_AI=true`).

All signed release artifacts are accompanied by their matching `SHA256SUMS.txt` checksums and complete `GPL-3.0-or-later` corresponding source archive (`Desk2D-v<version>-source.zip`) built from the exact same tagged Git commit.

---

## 2. Trusted Build System & Reproducible Release Pipeline

Every artifact submitted for code signing is produced exclusively by automated CI in `.github/workflows/release.yml` on **GitHub-hosted runners** (`windows-latest`):

1. **Tagged public source only:** Signing is triggered only from annotated version tags (`v*`) on the public repository with `VITE_ENABLE_AI=false` and `VITE_TEST_HOOKS=false`.
2. **Automated pre-signing gates:** Prior to packaging, CI runs `npm run typecheck`, `npm test`, `npm run check-licenses` (GPL-3.0 compatibility), clean v1 bundle verification (zero AI/test-hook/mutant markers), Rust `cargo test`, Desk2D Test Lab Tier-1 release-candidate hygiene & CSP checks, byte-for-byte `dist/` parity verification, and a live WebView2 desktop startup smoke test.
3. **GitHub Actions native artifact provenance:** Unsigned Windows installers are uploaded via `actions/upload-artifact` and submitted to SignPath by `github-artifact-id` so SignPath independently verifies build origin and integrity directly from GitHub.
4. **No signing credentials on developer workstations:** Signing secrets (`SIGNPATH_API_TOKEN`) live exclusively in protected GitHub Actions repository/environment secrets and are never committed to Git or passed on command lines.
5. **Post-signing verification:** CI validates `Get-AuthenticodeSignature` (`Status == Valid`) on every returned binary before computing final `SHA256SUMS.txt` digests and publishing the GitHub Release.

---

## 3. Team Roles & Governance

Desk2D maintains clear separation of responsibilities and enforces multi-factor authentication (MFA) for all privileged GitHub and SignPath accounts:

| Role | Responsibility |
| --- | --- |
| **Committers / Maintainers** | Author and merge code changes to `main` following public open-source review and automated CI gates. |
| **Reviewers** | Review external pull requests and release-tag diffs before merge or signing submission. |
| **Approvers** | Explicitly review and approve SignPath signing requests for tagged public releases before a release certificate signature is issued. |

- All Committers, Reviewers, and Approvers must have MFA enabled on both GitHub and SignPath.
- Pull requests from external contributors require review before merge and cannot trigger release signing.
- Release tags (`v*`) are reviewed against `CHANGELOG.md`, `RELEASE_NOTES.md`, and CI quality-gate outputs before approval.

---

## 4. Privacy & Security Posture

> **This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.**

Specifically, the released Desk2D desktop application:

- **100% local-first CAD processing:** Opens, edits, nests, and exports `.dwg`, `.dxf`, `.f2d`, `.dwt`, `.svg`, and `.pdf` drawings entirely locally on the user's device. Drawings are never uploaded to any server.
- **Zero telemetry and zero advertising:** Contains no analytics, no tracking beacons, no license servers, and no background AI or cloud services in the released build (`VITE_ENABLE_AI=false`).
- **Strictly user-initiated network actions only:**
  - *In-app feedback (`FEEDBACK`):* Nothing is sent unless the user explicitly composes and clicks **Send**; attached drawings/screenshots are strictly opt-in.
  - *Update checks (`CHECKUPDATE`):* Configurable in Settings (`Notify`, `Auto`, or `Off`); only checks the public GitHub Releases manifest (`latest.json`) and verifies Ed25519 signatures before installing any NSIS update.
  - *Help videos (`HELP`):* Opening external documentation or tutorial links happens only when the user clicks a link.

See also the website Cookie & Privacy Policy at `https://desk2d.com/cookies/`.

---

## 5. Security Reporting & Revocation

Suspected security vulnerabilities or integrity concerns with any signed Desk2D binary may be reported privately via GitHub Security Advisories on `https://github.com/owskov/Desk2D/security` (or via the issue tracker for non-sensitive bugs). If a signing credential or artifact is ever suspected of compromise, signing access will be revoked immediately and affected releases will be documented publicly.
