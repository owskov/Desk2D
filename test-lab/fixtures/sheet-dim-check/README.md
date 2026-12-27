# Sheets with dimensions at different scales (synthetic)

Two synthetic drawings written by Desk2D's own DXF writer from a small script. There is no user data in them: a 120 × 80 mm flange and a 1500 × 1000 mm frame in Model, with linear dimensions on layer `DIM` that all use one dimension style (text 3.5, arrowheads 1.8, overall scale 1). License: GPL-3.0-or-later, the same as Desk2D.

| File | Sheets | On paper before any fix | SHA-256 |
|---|---|---|---|
| `two-sheets-1-1-and-1-5.dxf` | `Flange A4 1-1` (A4, one viewport 1:1 on the flange) and `Frame A3 1-5` (A3, one viewport 1:5 on the frame) | flange dimensions 3.5 mm, frame dimensions 0.7 mm | `9c237c51d5322e4ec56972dd60414ace384829a10ae85c4cddeb46a75751c3bc` |
| `six-sheets-1-4-and-1-5.dxf` | `Detail 1-4` (A4, flange at 1:4) and `Frame 1` … `Frame 5` (A3, the frame at 1:5) | flange 0.875 mm, frame 0.7 mm on every sheet | `bcb4ab6fc5c000ab43b25271f261a80216e2c6c3de3760ceeaa7dd25f08814be` |

Used by Suite 08 group `pdf_sheet_dim_check`: Publish to PDF names each sheet whose dimensions are too small, and the dimension fix in Plot says which other sheets it changes. No single dimension scale suits 1:1 and 1:5 (text 1.8–8 mm needs 0.51–2.29 at 1:1 and 2.57–11.4 at 1:5), so in the first file Plot offers the fix for the frame sheet's own dimensions only.
