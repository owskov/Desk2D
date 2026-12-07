/**
 * A DXF/DWG that DECLARES units Desk2D cannot represent (yards, miles, µm, dm…) must never be
 * relabelled as millimetres — that would silently change every dimension.
 */
const UNIT_NAMES: Record<number, string> = {
  3: 'miles', 7: 'kilometres', 8: 'microinches', 9: 'mils', 10: 'yards', 11: 'ångström', 12: 'nanometres',
  13: 'micrometres', 14: 'decimetres', 15: 'decametres', 16: 'hectometres', 17: 'gigametres',
  18: 'astronomical units', 19: 'light years', 20: 'parsecs',
};

/** User-facing reason for an `$INSUNITS` code Desk2D cannot convert, or null (0/missing = undeclared, 1/2/4/5/6 = supported). */
export function unsupportedInsunitsReason(code: number | null | undefined, format = 'DXF'): string | null {
  if (code === null || code === undefined || !Number.isFinite(code)) return null;
  if (code === 0 || [1, 2, 4, 5, 6].includes(code)) return null;
  return `the ${format} declares its units as ${UNIT_NAMES[code] ?? `code ${code}`} ($INSUNITS ${code}), which Desk2D cannot convert — re-export it in mm, cm, m, inch or feet. Nothing was changed.`;
}

/**
 * Text-level probe (no full parse). Case-insensitive and skips 999 comment pairs between the
 * variable name and its value, like the parser does. Returns a reason or null.
 */
export function unsupportedDxfUnitsReason(text: string): string | null {
  const ins = /\$INSUNITS[ \t]*\r?\n(?:[ \t]*999[ \t]*\r?\n[^\r\n]*\r?\n)*[ \t]*70[ \t]*\r?\n[ \t]*(-?\d+)/i.exec(text);
  return unsupportedInsunitsReason(ins ? Number(ins[1]) : null);
}

/**
 * Whether an elliptical arc from `start` to `end` (radians, counter-clockwise) is a full ellipse.
 * Exact full turns (either sign) and CCW sweeps within 1e-6 rad of 2π are full; a wrapped sliver
 * such as (2π − 5e-7) → 1e-7 is a tiny arc. Shared by the DXF parser, writer and laser engine.
 */
export function isFullEllipseSweep(start: number, end: number, eps = 1e-6): boolean {
  const TWO_PI = Math.PI * 2;
  const raw = end - start;
  if (Math.abs(raw) >= TWO_PI - 1e-12) return true;
  if (raw >= TWO_PI - eps) return true;
  return ((raw % TWO_PI) + TWO_PI) % TWO_PI >= TWO_PI - eps;
}
