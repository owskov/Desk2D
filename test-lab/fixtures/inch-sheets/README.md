# Inch sheets (synthetic)

Two synthetic drawings made with the AutoCAD LT 2027 Core Console from a script. There is no user data in them: one rectangle, one text, one viewport and one line on an ANSI B (17 × 11 in) layout. The "last saved by" fields have been replaced with `Desk2D`. Local paths from the AutoCAD template have been made neutral: the unused page setup's plotter is `none_device`, and the material library is named only by its file name, `assetlibrary_base.adsklib`. AutoCAD LT still opens both files with AUDIT 0 errors. License: GPL-3.0-or-later, the same as Desk2D.

| File | Page Setup | Plot scale | Paper space drawn in | SHA-256 |
|---|---|---|---|---|
| `ansi-b-in.dxf` | ANSI B, inches (72=0) | 1:1 | inches (frame 0.5..16.5 × 0.5..10.5) | `1e9d7ecae4248974caefd52bdb217700f2b4d8647025dcf1f9190431404f6cab` |
| `ansi-b-mixed.dxf` | ANSI B, inches (72=0), millimetre drawing | 1 in = 25.4 units | millimetres (frame 12.7..419.1 × 12.7..266.7) | `a5bf81dc5b5d2c3dc3e922027fd4ab87212e093e24422dd7c193ad73dc6ba6d0` |

Used by `src/libs/dxf/paperUnits.test.ts`: both must open as an ANSI B sheet with the frame and the viewport in millimetres.

`desk2d-older-inch-drawing.dwg` (SHA-256 below) was written by Desk2D's own DWG writer as it was before ark-tommer-forkert-01, from a synthetic inch drawing with one ANSI B sheet: the sheet is in mm (frame 12.7..419.1 × 12.7..266.7, text 6.35), but the layout says inch paper units with 17 × 11 limits. It must open unchanged and must not be converted a second time.
SHA-256 `269f98a1df2c8e39c88887caba7a8ff608c19db4127a05eeaf2be5f5b85e1c56`.
