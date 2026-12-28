import type { CadDocument, DimStyle, DimStyleOverrides } from './types';

type Styles = Pick<CadDocument, 'dimStyle' | 'dimStyles'> & Partial<Pick<CadDocument, 'settings'>>;

/** Preserve exact table references first. Inch and foot drawings may also
 * reference the same CAD style using a different capitalization. */
export function referencedDimStyle(doc: Styles, name?: string): DimStyle | undefined {
  if (!name) return undefined;
  const styles = doc.dimStyles;
  if (styles) {
    for (let i = 0; i < styles.length; i++) if (styles[i].name === name) return styles[i];
  }
  if (doc.settings?.units !== 'in' && doc.settings?.units !== 'ft') return undefined;
  const key = name.trim().toLowerCase();
  return styles?.find(s => s.name.toLowerCase() === key) ??
    (doc.dimStyle.name.toLowerCase() === key ? doc.dimStyle : undefined);
}

/** A lone DIMTP or DIMTM override can turn a symmetric tolerance into a
 * deviation. An unused lower bound on the style itself cannot. */
export function mergeDimStyle<T extends Partial<DimStyle>>(base: T, own: DimStyleOverrides): T & DimStyleOverrides {
  const style = { ...base, ...own };
  if ((style.toleranceMode === 'symmetrical' || (style.toleranceMode === 'deviation' && own.toleranceMode === undefined)) &&
      (own.toleranceUpper !== undefined || own.toleranceLower !== undefined || own.toleranceMode !== undefined) &&
      style.toleranceUpper !== undefined && style.toleranceLower !== undefined) {
    if (own.toleranceMode === 'symmetrical' && own.toleranceUpper !== undefined && own.toleranceLower !== undefined) {
      style.toleranceLower = style.toleranceUpper;
    } else {
      style.toleranceMode = Math.abs(style.toleranceUpper - style.toleranceLower) < 1e-9 ? 'symmetrical' : 'deviation';
    }
  }
  return style;
}
