import type { CadDocument, CadEntity, DimStyleOverrides } from './types';

/**
 * The decimal separator a dimension style writes (AutoCAD DIMDSEP). Missing means a period, as Desk2D always
 * showed dimensions. Only the way a number is written changes, never its value.
 */
export type DimDecimalSeparator = '.' | ',';

/** DIMDSEP as stored in DXF/DWG: the character code (44, 46) in the header and DSTYLE, the character itself in a DWG style. */
export function dimDecimalSeparatorFromFile(raw: unknown): DimDecimalSeparator | undefined {
  const text = typeof raw === 'string' ? raw.trim() : '';
  const code = typeof raw === 'number' ? raw : /^\d+$/.test(text) ? Number(text) : text.length === 1 ? text.charCodeAt(0) : NaN;
  return code === 44 ? ',' : code === 46 ? '.' : undefined;
}

/** DIMDSEP character code to write (46 when the style never chose one). */
export function dimDecimalSeparatorCode(sep: DimDecimalSeparator | undefined): number {
  return sep === ',' ? 44 : 46;
}

/** Writes one formatted number (`12.50`, `.50`, `1.5e-7`) with the separator. */
export function withDimDecimalSeparator(num: string, sep: DimDecimalSeparator | undefined): string {
  return sep === ',' ? num.replace('.', ',') : num;
}

/**
 * AutoCAD keeps a header DIMDSEP that differs from the current style's own value as a setting for new dimensions
 * only; dimensions already drawn with that style keep the style's separator. Desk2D's current style carries the
 * header value, so existing dimensions of that style without their own value are given the style's separator.
 */
export function keepStyleDecimalSeparator(
  doc: CadDocument,
  styleName: string,
  styleSep: DimDecimalSeparator | undefined,
  headerSep: DimDecimalSeparator | undefined,
): void {
  if (!headerSep || (styleSep ?? '.') === headerSep) return;
  const key = styleName.toUpperCase();
  const pin = (list: readonly CadEntity[] | undefined) => {
    for (const e of list ?? []) {
      if (e.type !== 'dimension' || e.styleOverrides?.decimalSeparator) continue;
      if ((e.styleName ?? styleName).toUpperCase() !== key) continue;
      e.styleOverrides = { ...e.styleOverrides, decimalSeparator: styleSep ?? '.' };
    }
  };
  pin(doc.entities);
  for (const block of Object.values(doc.blocks ?? {})) pin(block.entities);
  for (const layout of doc.layouts ?? []) pin(layout.paperEntities);
}

/** A dimension's own values without its own decimal mark (applying a style gives it the style's mark). */
export function withoutOwnDecimalMark(ov: DimStyleOverrides | undefined): DimStyleOverrides | undefined {
  if (!ov || ov.decimalSeparator === undefined) return ov;
  const { decimalSeparator: _own, ...rest } = ov;
  return Object.keys(rest).length ? rest : undefined;
}
