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
  // Only the HEADER section, and only a real group-code-9 variable name (a 999 comment that mentions
  // $INSUNITS before an entity's 70 flag is not a units declaration).
  const hdr = /(?:^|\n)[ \t]*2[ \t]*\r?\n[ \t]*HEADER[ \t]*\r?\n([\s\S]*?)\n[ \t]*0[ \t]*\r?\n[ \t]*ENDSEC/i.exec(text);
  if (!hdr) return null;
  const ins = /(?:^|\n)[ \t]*9[ \t]*\r?\n[ \t]*\$INSUNITS[ \t]*\r?\n(?:[ \t]*999[ \t]*\r?\n[^\r\n]*\r?\n)*[ \t]*70[ \t]*\r?\n[ \t]*(-?\d+)/i.exec(hdr[1]);
  return unsupportedInsunitsReason(ins ? Number(ins[1]) : null);
}


export { isFullEllipseSweep } from '@geom/index';
