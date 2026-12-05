# Open-Source License Compliance (`Desk2D`)

**Desk2D** original source code is licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** (see [`LICENSE`](./LICENSE)), ensuring full compatibility with **GNU LibreDWG** for native binary `.dwg` decoding.

> **Combined Distribution License Note (`GPL-3.0` vs. `GPL-3.0-or-later`):**
> The runtime package `@mlightcad/libredwg-web` declares `"license": "GPL-3.0"` (GPLv3 only) in its npm metadata. Under GPLv3 §5/§14, Desk2D's own original source files remain licensed under `GPL-3.0-or-later`, while **combined binary/web distributions** that bundle `@mlightcad/libredwg-web` are redistributed as a whole under **GNU GPL v3.0 (`GPL-3.0-only`)** terms, with full corresponding source archives included in every public release.

> **Native DWG Reader Attribution (`src/libs/dwg/native/`):**
> Desk2D's own TypeScript reader for R13–R2018 binary `.dwg` files was written in this repository. Its knowledge of the file format (container layouts, bit codes, object and entity field order) was derived from the source code of **GNU LibreDWG** (Copyright (C) Free Software Foundation, Inc., `GPL-3.0-or-later`, <https://www.gnu.org/software/libredwg/>) and the Open Design Alliance *Open Design Specification for .dwg files*. It is distributed under `GPL-3.0-or-later` like the rest of Desk2D's original source.

All core 2D CAD engines — 2D Geometry Kernel, Planar-Graph Boundary Solver, Snapping & Command Engine, Binary `.dwg` (`AC1004`) Writer, ASCII `.dxf` Parser/Writer, Vector SVG Exporter, Pure TypeScript Vector PDF 1.4 Generator, Custom Technical Vector Icons, and HiDPI Canvas Renderer — were written from scratch in this repository.

## Direct Dependencies

### Runtime Dependencies (Web / App)
| Package | License | Purpose |
| --- | --- | --- |
| `@mlightcad/libredwg-web` | GPL-3.0 | WebAssembly build of GNU LibreDWG: reads pre-R13 binary `.dwg` files (R9–R11) and is the on-demand fallback behind the native R13–R2018 reader |
| `react` | MIT | UI component rendering |
| `react-dom` | MIT | Browser DOM bindings |

### Desktop Shell Dependencies (`src-tauri/Cargo.toml`)
| Crate | License | Purpose |
| --- | --- | --- |
| `tauri` / `tauri-build` | MIT OR Apache-2.0 | Native Windows/macOS/Linux WebView shell |
| `serde` / `serde_json` | MIT OR Apache-2.0 | Typed Rust IPC serialization |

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
