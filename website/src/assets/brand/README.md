# Desk2D brand mark

Original geometric mark for Desk2D, built only from Nordic Accessible
Design System (NDS) v2.0 palette colours. Do not substitute colours
from outside the NDS palette.

The mark is a chamfered, architectural letter D drawn like a drafting
sheet: a closed even-odd ring, an OSNAP diamond node in the counter,
and a dimension line with end ticks along the baseline.

## Files

| File | Use |
| --- | --- |
| `desk2d-mark.svg` | Primary mark on light (Kalk) surfaces: Skifer `#0c0f13` + Fjord `#115878` |
| `desk2d-mark-dark.svg` | Primary mark on dark (Skifer) surfaces: Kalk `#f6f7f9` + Fjord `#9bd6f6` |
| `desk2d-mark-mono.svg` | Monochrome `currentColor` mark for inline SVG, forced-colors and print |
| `desk2d-lockup-horizontal.svg` | Horizontal lockup on light surfaces (mark + single-stroke CAD lettering, no text element) |
| `desk2d-lockup-dark.svg` | Horizontal lockup on dark surfaces |
| `desk2d-favicon.svg` | Browser favicon: Skifer plate with Kalk mark and Fjord node |

## Rules

- Keep clear space of at least one quarter of the mark width on all sides.
- Never stretch, rotate, add shadows, gradients or glow, or recolour
  the Fjord elements with status colours.
- Below 120 px lockup width, use the standalone mark instead.
- The monochrome mark only inherits `currentColor` when embedded as
  inline SVG or via CSS mask; with a mask in forced-colors mode, set
  `forced-color-adjust: none` and `background-color: CanvasText`.
