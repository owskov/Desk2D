# Desk2D

**Desk2D** is an open-source, strictly 2D CAD drafting studio (`GPL-3.0-or-later`) — featuring **native binary `.dwg` reading (R9–R2024) & export**, **ASCII `.dxf`**, **pure-TypeScript Vector `PDFIMPORT` & Multi-Page `PUBLISH`**, **high-speed 2D spatial BVH & dual-layer 120 FPS rendering** (verified on 140,000+ entity factory-floor DWGs), **2D Parametric Constraints**, **sandboxed CAD LISP (`.lsp`) & `.scr` Script Runner**, **Dynamic Blocks, Attributes & XREFs**, **searchable English Help Center (`F1`)**, **Windows Desktop App & File Associations**, and **155+ commands & custom aliases**.

> **Build Profiles:**
> - **Desktop (default `npm run build`)** includes optional local AI Chat. In the installed app choose **Settings → Show Preview / Experimental Features → Save Settings**, then **AI**. Your selected provider may receive messages, images and drawing data. See [AI setup](docs/AI_AGENT_CONNECT.md).
> - **Browser and browser-based portable ZIP** omit the native client integration (`VITE_ENABLE_MCP=false`).
> - **v2 / AI Edition (`npm run build:ai` / `npm run dev:ai`):** Enables the built-in AI & Voice Assistant + MCP Live Bridge kept ready in the repository.
>
> **Trademark Disclaimer:** Desk2D is an independent open-source project (`GPL-3.0-or-later`) and is not affiliated with, sponsored by, or endorsed by Autodesk, Inc. Any third-party file format or industry terms referenced for interoperability remain the property of their respective trademark holders.

---

## Core Architecture

| Internal Library | Path | Purpose | Dependencies |
| --- | --- | --- | --- |
| **Geometry & Boolean Kernel** | `src/libs/geom/` | 2D vectors, affine matrices, curve-curve intersections, 2D Polygon Booleans (`UNION`/`SUBTRACT`/`INTERSECT`), NURBS B-Spline CV, tangent `BLEND`, `ARC`/`CIRCLE`/`ELLIPSEARC`/`HELIX`, `BOUNDARY`, scanline `HATCH` | **0** |
| **Spatial Index & Core Engine** | `src/libs/core/` | STR-packed `FlatBvh2D` & `DocumentSceneIndex`, 25 entity types, Extended OSNAP, Dynamic Blocks & Attributes, `DWGCOMPARE`, `COUNT`, `DATAEXTRACTION`, `AUDIT`, `MEASUREGEOM`, async IndexedDB autosave, searchable English Help Center (`helpContent.ts`), 155+ command registry | **0** |
| **HiDPI Dual-Layer Renderer** | `src/libs/renderer/` | Style-batched `StrokeBatcher`, viewport frustum culling, sub-pixel LOD, dual-layer Scene + Overlay passes (`renderCadScene` / `renderCadOverlay`), Isometric grids, Tiled `VPORTS`, Multi-Viewport Paper Space, GD&T & Trace overlays | **0** |
| **Binary DWG Engine** | `src/libs/dwg/` | Binary `.dwg` reader for R9–R2024 (`AC1002`–`AC1032`) via GNU LibreDWG WASM + built-in R2000 (AC1015) writer for Save, export and WBLOCK. Windows Save As can make an R2018 (AC1032) copy with a separately installed CAD Core Console (accoreconsole.exe) | `@mlightcad/libredwg-web` (GPL-3.0) |
| **ASCII DXF Engine** | `src/libs/dxf/` | Standards-compliant ASCII DXF parser & writer covering all 2D entities, layers, linetypes, blocks & attributes | **0** |
| **PDF Import, Publish & ZIP** | `src/libs/export/` | Pure-TS `PDFIMPORT`, Multi-Layout `PUBLISH` Vector PDF 1.4 with `MVIEW` & `.ctb` styles, `ETRANSMIT` ZIP, `.dwt` templates, layered SVG, `.f2d` schema v3 I/O | **0** |
| **Parametric Engine** | `src/libs/parametric/` | Recursive-descent equation parser (`PARAMETERS`), 2D Geometric & Dimensional Constraint Solver, associative dimension & hatch syncing | **0** |
| **Scripting & Formulas** | `src/libs/scripting/` | Sandboxed pure-TS CAD LISP (`APPLOAD`), `.scr` Script Runner (`SCRIPT`), dynamic `FIELD`, `TABLE` formulas & CSV `DATALINK` | **0** |
| **Optional v2 AI / MCP Layer** | `src/libs/agent/`, `mcp-server/`, `cli/` | Experimental local chat on desktop, optional legacy voice/bridge build, standalone tools via `npm run build:agent` | **0** |

Run `npm run check-licenses` at any time to audit all installed packages for GPL-3.0 compatibility.

---

## Quick Start & Scripts

```bash
npm install
npm run dev              # Local development server
```

- `npm run build` — Build the desktop frontend with experimental AI Chat
- `npm run build:ai` — Build **v2** bundle with AI & Voice Assistant enabled (`VITE_ENABLE_AI=true`)
- `npm run typecheck` — Strict TypeScript check (`tsc --noEmit`)
- `npm test` — Run all Vitest unit & integration suites
- `npm run check-licenses` — Audit all dependencies for GPL-3.0 compatibility
- `npm run test:lab:build` / `test:lab:tier0` / `test:lab:tier1` / `test:lab:mutants` / `test:lab:webkit` — Isolated Playwright/Edge & WebKit E2E Test Lab, 15-mutant oracle gate & 3-mode Luna pilot (see [`docs/TEST_LAB_GUIDE.md`](./docs/TEST_LAB_GUIDE.md))
- `npm run release:bump -- <patch|minor|major|X.Y.Z>` — Bump SemVer version across manifests
- `npm run release:package` — Build & package portable Windows v1 ZIP + GPL source archive + SHA-256

---

## System Requirements

Desk2D is strictly 2D and lightweight (~3 MB native desktop installer, no dedicated GPU required, works 100% offline):

| Edition / Platform | Requirements | Notes |
| --- | --- | --- |
| **Browser (`/app/`)** | Modern Chromium desktop browser (Chrome, Edge, Brave) on Windows, macOS, or Linux | Runs 100% locally via WebAssembly + Web Workers; works offline after first load. Designed for desktop (not phones/tablets). |
| **Windows Desktop** | Windows 10 or 11 (64-bit / `x64`) · Microsoft Edge WebView2 | Built into Windows 11 (auto-bootstrapped on Windows 10). `.exe`, `.msi`, Microsoft Store `.msix`, or zero-install Portable ZIP (no admin rights needed). |
| **macOS Desktop** | macOS 11 Big Sur or newer · Universal (`arm64` Apple Silicon M1–M4 + `x86_64` Intel) | Unsigned open-source beta `.dmg` — approve first launch via *System Settings → Privacy & Security → Open Anyway*. |
| **Linux Desktop** | 64-bit Linux (`x86_64`) · WebKitGTK 4.1 (`libwebkit2gtk-4.1-0`) | Built on Ubuntu 22.04 `glibc` baseline for broad distro compatibility. `.deb` installs dependencies automatically; `.AppImage` needs `chmod +x` and `libfuse2` (or `--appimage-extract-and-run`). |
| **Hardware & Input (All)** | 64-bit CPU · 4 GB RAM (8 GB recommended for >50,000-entity DWGs) · < 50 MB disk · 1280 × 720+ display (960 × 640 min. window) | No dedicated GPU required. Scroll-wheel mouse recommended for pan/zoom. |

### Windows Desktop Launchers (Zero Admin Rights)
- `desktop/Desk2D-App.cmd` — Dedicated frameless App window (loopback port `42741`, auto-shuts down after 30s idle when closed)
- `desktop/Desk2D-Web.cmd` — Opens in default browser tab (loopback port `42740`)
- `desktop/Install-StartMenu-Shortcuts.ps1` — Installs per-user Start Menu shortcuts
- `desktop/Register-FileAssociations.ps1` — Registers `.dwg`, `.dxf`, `.f2d`, `.dwt` per user (`HKCU`)

---

## Documentation & Governance

- [`ROADMAP.md`](./ROADMAP.md) — Technical product roadmap & preview feature graduation plan
- [`docs/FEATURE_GRADUATION.md`](./docs/FEATURE_GRADUATION.md) — Feature maturity & soft-gate policy (`src/libs/core/featureRegistry.ts`)
- [`CHANGELOG.md`](./CHANGELOG.md) — Full version history (Keep a Changelog)
- [`RELEASE_NOTES.md`](./RELEASE_NOTES.md) — End-user release notes for the current version
- [`docs/VERSIONING_AND_RELEASES.md`](./docs/VERSIONING_AND_RELEASES.md) — SemVer policy, Git tagging & release checklist
- [`docs/FEEDBACK_SETUP.md`](./docs/FEEDBACK_SETUP.md) — Bug report & feature request architecture and Cloudflare Free Tier setup
- [`docs/RDS_DESKTOP_DEPLOYMENT.md`](./docs/RDS_DESKTOP_DEPLOYMENT.md) — Windows desktop & RDS multi-user guide
- [`docs/TEST_LAB_GUIDE.md`](./docs/TEST_LAB_GUIDE.md) — Reusable Test Lab operator & contributor guide (Tier 0/1, 15-mutant gate, CAD corpus, history ledger & 3-mode Luna pilot)
- [`docs/TEST_PLAN.md`](./docs/TEST_PLAN.md) — Phased Test & Stabilization Plan (Waves 1–5 CAD corpus scale-up & defect promotion roadmap)
- [`docs/TEST_HISTORY.md`](./docs/TEST_HISTORY.md) — Auto-generated version, feature & CAD format verification ledger
- [`docs/TEST_LAB_ARCHITECTURE.md`](./docs/TEST_LAB_ARCHITECTURE.md) — Council-approved Test Lab architecture specification
- [`AGENTS.md`](./AGENTS.md) — Public repository engineering, privacy & security rules for AI agents and contributors
- [`CONTRIBUTING.md`](./CONTRIBUTING.md) — Contribution guidelines & PR checks
- [`SECURITY.md`](./SECURITY.md) — Local-first privacy architecture & vulnerability reporting
- [`LICENSE`](./LICENSE) — Full official GNU General Public License v3.0 text (`GPL-3.0-or-later`)
