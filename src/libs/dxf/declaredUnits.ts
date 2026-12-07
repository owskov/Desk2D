/**
 * A DXF that DECLARES units Desk2D cannot represent (yards, miles, µm, dm…) must never be relabelled
 * as millimetres — that would silently change every dimension. Returns a user-facing reason, or null
 * when the units are supported (mm, cm, m, in, ft) or not declared at all ($INSUNITS 0 / missing).
 */
export function unsupportedDxfUnitsReason(text: string): string | null {
  const ins = /\$INSUNITS\s*\r?\n\s*70\s*\r?\n\s*(-?\d+)/.exec(text);
  const code = ins ? Number(ins[1]) : 0;
  if (code === 0 || [1, 2, 4, 5, 6].includes(code)) return null;
  const names: Record<number, string> = {
    3: 'miles', 7: 'kilometres', 8: 'microinches', 9: 'mils', 10: 'yards', 11: 'ångström', 12: 'nanometres',
    13: 'micrometres', 14: 'decimetres', 15: 'decametres', 16: 'hectometres', 17: 'gigametres',
    18: 'astronomical units', 19: 'light years', 20: 'parsecs',
  };
  return `the DXF declares its units as ${names[code] ?? `code ${code}`} ($INSUNITS ${code}), which Desk2D cannot convert — re-export it in mm, cm, m, inch or feet. Nothing was changed.`;
}
