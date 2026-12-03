# Open-Source License Compliance (`Free2dCad`)

**Free2dCad** is licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** (see [`LICENSE`](./LICENSE)), ensuring full compatibility with **GNU LibreDWG** for native binary `.dwg` decoding.

All core 2D CAD engines — 2D Geometry Kernel, Planar-Graph Boundary Solver, Snapping & Command Engine, Binary `.dwg` (`AC1004`) Writer, ASCII `.dxf` Parser/Writer, Vector SVG Exporter, Pure TypeScript Vector PDF 1.4 Generator, Custom Technical Vector Icons, and HiDPI Canvas Renderer — were written from scratch in this repository.

## Direct Dependencies

### Runtime Dependencies
| Package | License | Purpose |
| --- | --- | --- |
| `@mlightcad/libredwg-web` | GPL-3.0 | WebAssembly build of GNU LibreDWG for reading binary `.dwg` files (R9–R2024) |
| `react` | MIT | UI component rendering |
| `react-dom` | MIT | Browser DOM bindings |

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

Run the built-in license auditor at any time to verify every direct and transitive package in `node_modules` uses a GPL-3.0-compatible open-source license:

```bash
npm run check-licenses
```
