# Open-Source License Compliance (`Desk2D`)

**Desk2D** original source code is licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** (see [`LICENSE`](./LICENSE)), ensuring full compatibility with **GNU LibreDWG** for native binary `.dwg` decoding.

> **Combined Distribution License Note (`GPL-3.0` vs. `GPL-3.0-or-later`):**
> The runtime package `@mlightcad/libredwg-web` declares `"license": "GPL-3.0"` (GPLv3 only) in its npm metadata. Under GPLv3 §5/§14, Desk2D's own original source files remain licensed under `GPL-3.0-or-later`, while **combined binary/web distributions** that bundle `@mlightcad/libredwg-web` are redistributed as a whole under **GNU GPL v3.0 (`GPL-3.0-only`)** terms, with full corresponding source archives included in every public release.

All core 2D CAD engines — 2D Geometry Kernel, Planar-Graph Boundary Solver, Snapping & Command Engine, Binary `.dwg` (`AC1004`) Writer, ASCII `.dxf` Parser/Writer, Vector SVG Exporter, Pure TypeScript Vector PDF 1.4 Generator, Custom Technical Vector Icons, and HiDPI Canvas Renderer — were written from scratch in this repository.

## Direct Dependencies

### Runtime Dependencies (Web / App)
| Package | License | Purpose |
| --- | --- | --- |
| `@mlightcad/libredwg-web` | GPL-3.0 | WebAssembly build of GNU LibreDWG for reading binary `.dwg` files (R9–R2024) |
| `react` | MIT | UI component rendering |
| `react-dom` | MIT | Browser DOM bindings |

### Desktop Shell Dependencies (`src-tauri/Cargo.toml`)
| Crate / Asset | License | Purpose |
| --- | --- | --- |
| `tauri` / `tauri-build` | MIT OR Apache-2.0 | Native Windows/macOS/Linux WebView shell |
| `tauri-plugin-updater` | MIT OR Apache-2.0 | Signed in-app desktop updates (Minisign Ed25519) |
| `serde` / `serde_json` | MIT OR Apache-2.0 | Typed Rust IPC serialization |
| `src-tauri/nsis/installer.nsi`, `desk2d-reinstall.nsh`, `desk2d-process.nsh` | MIT (see `LICENSE-TAURI-MIT.txt` in installed resources or [`src-tauri/nsis/LICENSE-TAURI-MIT.txt`](./src-tauri/nsis/LICENSE-TAURI-MIT.txt)) | Derived from Tauri v2.13.0 `tauri-bundler` NSIS installer template & includes |

### Bundled Font (`public/fonts/`)
| Asset | License | Purpose |
| --- | --- | --- |
| `desk2d-cjk-sans.otf` ("Desk2D CJK Sans", subset of Noto Sans CJK SC 2.004 by Adobe, renamed) | SIL Open Font License 1.1 (see [`public/fonts/OFL.txt`](./public/fonts/OFL.txt)) | Chinese, Japanese and Korean glyphs embedded (only the characters used) in Vector PDF export. Loaded only when a drawing with such text is exported. Rebuilt from the pinned source (URL, tag, commit and SHA-256 in `scripts/fonts/build-cjk-font.py` and `src/libs/export/cjkFontManifest.ts`) with the development-only Python/fontTools script `scripts/fonts/build-cjk-font.py`; fontTools is not an app dependency. The font is a separate work aggregated with Desk2D; OFL-1.1 explicitly permits embedding it in documents. |

### Bundled Spell-Check Dictionary (`public/dictionaries/`)
| Asset | License | Purpose |
| --- | --- | --- |
| `en-12dicts-2of4brif.txt` (60,388 inflected international English words, 259,451 bytes front-coded, from Alan Beale's 12Dicts `2of4brif.txt`, packaged in [`en-wl/wordlist`](https://github.com/en-wl/wordlist) tag `rel-2020.12.07`, commit `5ef55f9c42730ebe4394a78b77855468a6f15dd2`) | Public Domain (explicitly placed in the Public Domain by Alan Beale; see [`public/dictionaries/LICENSE-12DICTS.txt`](./public/dictionaries/LICENSE-12DICTS.txt); GPL-3.0-or-later compatible) | Lazy-loaded English word list for the Drawing Spell Checker (`SPELL`). Loaded on demand only when `SPELL` is opened (zero startup bundle overhead), bundled into desktop builds for offline use, and cached by the Service Worker on first use in the web app. Rebuilt deterministically via `scripts/dictionaries/build-spell-dict.mjs` (manifest & SHA-256 in `src/libs/core/spellDictManifest.ts`; upstream address & license in `src/libs/core/spellDictSource.ts`, which the app never imports). |

### Development & Build Dependencies
| Package | License | Purpose |
| --- | --- | --- |
| `typescript` | Apache-2.0 | Static type checking |
| `vite` | MIT | Local dev server & bundler |
| `@vitejs/plugin-react` | MIT | Vite React integration |
| `vitest` | MIT | Unit & integration test runner |
| `@types/react` | MIT | TypeScript definitions for React |
| `@types/react-dom` | MIT | TypeScript definitions for React DOM |

## Automated Verification

Run the built-in license auditor at any time to verify every direct and transitive package in `node_modules` (and `src-tauri/Cargo.toml`) uses a GPL-3.0-compatible open-source license:

```bash
npm run check-licenses
node scripts/check-licenses.mjs --dir test-lab/node_modules
```
