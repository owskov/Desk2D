# Desk2D Brand Identity & Assets

This directory contains the canonical **Single Source of Truth** (`desk2d-brand-spec.mjs`) and exported SVG brand kit for **Desk2D**.

## Brand Mark: UCS L-Axis D (`D2`)

The Desk2D mark pairs the two foundational axioms of strictly-2D CAD drafting inside an architectural **D**:
- **Circular drafting arc & orthogonal spine** (`#e8eef6` on dark / `#0f172a` on light)
- **1:1 symmetric orthogonal X/Y UCS corner** (`#38d9ff` on dark / `#0277bd` on light), separated by crisp `2u` snap gaps so the CAD geometry survives intact in 1-color monochrome.

## Canonical Color Tokens

| Role | Dark Theme | Light Theme |
| --- | --- | --- |
| Primary Ink | `#e8eef6` | `#0f172a` |
| Precision CAD Accent (UCS L) | `#38d9ff` | `#0277bd` (`4.38:1` on `#f1f5f9`, `4.80:1` on `#ffffff`) |
| App Icon Plate Gradient | `#172030` → `#0b1019` | `#172030` → `#0b1019` (consistent dark chip) |
| Favicon Plate (16px flat midpoint) | `#121926` (borderless `rx=3`) | `#121926` (borderless `rx=3`) |

## Lockup Rules

- **Website Navbar (`desk2d.com`):** `21×20` (`1u = 1px`) mark + `8px` layout gap (`8.75px` visual gap) + `13px`-cap outlined Geist-640 `Desk2D` wordmark (`mark/cap = 1.54×`, centered on cap height).
- **In-App Ribbon (`Desk2DBrand.tsx`):** `14×14` pixel-snapped mark + `6px` gap + `9px`-cap outlined Geist-640 `Desk2D` wordmark inside an even `12px` SVG box (`mark/cap = 1.56×`, cap-top at `y=1`, baseline at `y=10`, zero `.5px` flex offset).
- **Wordmark color:** Always plain monochrome ink (`currentColor`). Reserve cyan exclusively for the UCS L-axis inside the mark.
- **PWA Maskable Icons:** Dedicated full-bleed square assets (`icon-192-maskable.png`, `icon-512-maskable.png`, `purpose: "maskable"`) scaled at `0.78×` (`r_max = 10.88u <= 12.80u` W3C 80% safe circle). Never combine `"any maskable"` on a single icon.
- **macOS Desktop Icon (`src-tauri/icons/icon.icns`):** Modern macOS 11+ Big Sur/Sonoma HIG Dock geometry (`824/1024` optical plate margin + ambient shadow) packing all 11 standard & Retina chunks (`icp4`, `ic11`, `icp5`, `ic12`, `icp6`, `ic07`, `ic13`, `ic08`, `ic14`, `ic09`, `ic10` up to `1024×1024`).

## Regenerating & Verifying Derived Assets

All favicons, PWA PNGs, Tauri desktop icons (`.png`, 10-frame snapped `.ico`, 11-chunk Retina `.icns`), and `brand/*.svg` exports are generated from `brand/desk2d-brand-spec.mjs` via:

```bash
node scripts/generate-brand-assets.mjs
node scripts/generate-brand-assets.mjs --check
```

## Licensing & Attribution

- The Desk2D logo, brand assets, and generator script are licensed under **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** as part of the Desk2D repository (see [`../LICENSE`](../LICENSE)).
- The outlined `Desk2D` wordmark vector paths are derived from **Geist** (`wght=640`), licensed under the **SIL Open Font License 1.1** (see [`../website/src/fonts/OFL-LICENSE.txt`](../website/src/fonts/OFL-LICENSE.txt)).
- **Trademark Notice:** Desk2D is an independent open-source project and is not affiliated with, sponsored by, or endorsed by Autodesk, Inc. or any third-party CAD vendor.
