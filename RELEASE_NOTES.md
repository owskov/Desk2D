# Desk2D v1.0.0 — Release Notes

**Release Date:** 2026-12-03  
**License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`)  
**Platform:** Windows x64 (App Mode & Local Web Mode — zero Admin rights required)

---

## Highlights

### 1. Built for Heavy Real-World 2D DWG Layouts
Desk2D v1.0.0 introduces a custom zero-dependency 2D spatial index (`FlatBvh2D`), compiled block cache, style-batched Canvas2D renderer, viewport frustum culling, and dual-layer canvas pipeline.

Measured on a real **7.27 MB `AC1032` factory-floor DWG** (27,247 top-level entities, 855 blocks, **142,684 expanded leaf entities**, 396m × 158m):
- **Hover / Click Hit-Testing:** `~590 ms` → **`0.09 ms`** (~6,800× faster)
- **Mouse-Move Overlay Redraw:** `~850 ms` → **`0.023 ms`** (1 stroke vs 127,414 strokes)
- **Model Space Full Fit Redraw:** `~850 ms` → **`28 ms`** (125× fewer Canvas strokes)
- **Model Space 10× Zoom-In Redraw:** `811 ms` → **`4.65 ms`** (174× faster)
- **Paper Space Multi-Viewport Redraw:** `2,144 ms` → **`39.7 ms`** (54× faster)
- **Zoom Extents & Deep Blocks:** Fixed zoom floor (`1e-5`) for huge millimeter layouts and raised block nesting depth from `8` to `32`.
- **Heavy Autosave:** Automatically saves large drawings asynchronously in IndexedDB during idle time with zero UI freeze.

### 2. Searchable English Help Center (`F1` / `? Help`)
Press **F1** or click **? Help** to open the built-in English Help Center with instant multi-word search across:
- **16 practical step-by-step Guides** (getting started, DWG/DXF/PDF I/O, zoom/pan, OSNAP, layers, blocks, dimensions, layouts, plotting, LISP/scripts, autosave, Windows desktop setup)
- **155+ CAD Commands & Aliases** with category filters and one-click **Run**
- **24 Keyboard & Mouse Shortcuts**

### 3. Clean, Focused 2D Drafting Build
- v1.0.0 ships as a distraction-free, strictly 2D CAD workspace (no AI UI or cloud dependencies).
- Native binary `.dwg` (R9–R2024), `.dxf`, vector `.pdf` import (`PDFIMPORT`), multi-sheet vector PDF plotting (`PLOT` / `PUBLISH`), `.svg`, `.png`, `.f2d`, `.dwt`, and `ETRANSMIT` ZIP export all run **100% locally offline**.

### 4. Zero-Admin Windows Desktop & File Associations
- **App Mode** (`desktop\Desk2D-App.cmd`, port `42741`): Dedicated frameless window where `Ctrl+N`, `Ctrl+W`, and `Ctrl+S` go straight to the CAD editor. Loopback backend automatically shuts down after 30 seconds once closed.
- **Web Mode** (`desktop\Desk2D-Web.cmd`, port `42740`): Runs in your default browser tab.
- **Default File Associations:** Open **Settings (`⚙ Settings` / `OPTIONS`) → Windows File Associations** to register `.dwg`, `.dxf`, `.f2d`, and `.dwt` per user (`HKCU`) without Administrator rights.

---

## Installation (Portable ZIP)
1. Extract `Desk2D-v1.0.0-win-x64.zip` to a permanent folder (e.g. `C:\Tools\Desk2D\`).
2. Double-click `desktop\Desk2D-App.cmd` (or `desktop\Desk2D-Web.cmd`).
3. Optional: run `desktop\Install-StartMenu-Shortcuts.ps1` to add Start Menu shortcuts.

## Source Code & Verification
- Complete GPL v3.0 corresponding source code is included inside `source\desk2d-source.zip`.
- Verify download integrity with `Desk2D-v1.0.0-win-x64.zip.sha256`.
