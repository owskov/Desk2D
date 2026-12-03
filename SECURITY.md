# Security Policy

## Local-First Privacy Architecture
- **100% Local Processing:** Binary `.dwg` (LibreDWG WebAssembly), `.dxf`, `.pdf`, `.f2d`, and rendering execute strictly on the user's machine. Drawings are never uploaded to external servers.
- **Loopback-Only Desktop Server:** `desktop/Launch-Desk2D-App.ps1` binds strictly to `127.0.0.1` (never `0.0.0.0`), enforces strict `Host` / `Origin` CSRF validation on state-changing endpoints (`/__file-associations`, `/__open-default-apps`), uses one-time cryptographically random open tokens, and shuts down automatically when idle.
- **Sandboxed Scripting:** CAD LISP (`APPLOAD`) runs inside a pure TypeScript interpreter without arbitrary OS shell or Node filesystem access.

## Supported Versions
| Version | Supported |
| --- | --- |
| `1.x` (clean v1 release line) | Active support & security fixes |

## Reporting a Vulnerability
If you discover a security issue (for example in the local loopback launcher, file-association registration, DWG/DXF/PDF parser, or LISP sandbox):
1. Do **not** publish exploit details publicly before a fix is available.
2. Document reproduction steps, affected version (`vX.Y.Z`), and impact, and contact the repository maintainer privately.
3. Security fixes are released as patch versions (`v1.0.x`) and recorded in `CHANGELOG.md`.
