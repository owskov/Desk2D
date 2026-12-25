import { getToleranceDisplayRows } from './entityOps';
import type { CadDocument, ToleranceEntity } from './types';

/**
 * The text of a TOLERANCE feature control frame as DXF (group 1) and DWG store it: cells separated by `%%v`, rows by a
 * line break, and every GD&T symbol as a character of the gdt font (`{\Fgdt;r}` is concentricity). DXF and DWG share it, so
 * a frame saved in either format opens in AutoCAD with its frame, symbols and datums (dwg-tolerance).
 */
const GDT_UNICODE_TO_FONT: Readonly<Record<string, string>> = {
  '⌖': '{\\Fgdt;j}',
  '⊥': '{\\Fgdt;b}',
  '∥': '{\\Fgdt;f}',
  '◎': '{\\Fgdt;r}',
  '⏥': '{\\Fgdt;c}',
  '⎯': '{\\Fgdt;u}',
  '○': '{\\Fgdt;e}',
  '⌭': '{\\Fgdt;g}',
  '⌒': '{\\Fgdt;k}',
  '⌓': '{\\Fgdt;d}',
  '∠': '{\\Fgdt;a}',
  '↗': '{\\Fgdt;h}',
  '⌰': '{\\Fgdt;t}',
  '⌯': '{\\Fgdt;i}',
  '⌀': '{\\Fgdt;n}',
  'Ø': '{\\Fgdt;n}',
  'Ⓜ': '{\\Fgdt;m}',
  'Ⓛ': '{\\Fgdt;l}',
  'Ⓢ': '{\\Fgdt;s}',
  'Ⓟ': '{\\Fgdt;p}',
};

/**
 * `escapeChar` writes one ordinary character for the target format (a non-ASCII letter as `\U+XXXX`). Empty cells are
 * kept, so a frame with an empty symbol cell or datum slot keeps its layout. `rowBreak` is the line break between rows:
 * DXF writes it as `^J` (AutoCAD reads that back as a line break), DWG stores the line break itself. A literal `^J` in a
 * DWG would show as one long row in AutoCAD.
 */
export function toleranceFrameText(
  e: ToleranceEntity,
  escapeChar: (ch: string) => string,
  rowBreak: '^J' | '\n',
): string {
  const cell = (text: string): string => {
    let out = '';
    for (const ch of text.trim()) out += GDT_UNICODE_TO_FONT[ch] ?? escapeChar(ch);
    return out
      .replace(/\(M\)/g, '{\\Fgdt;m}')
      .replace(/\(L\)/g, '{\\Fgdt;l}')
      .replace(/\(S\)/g, '{\\Fgdt;s}');
  };
  return getToleranceDisplayRows(e).map((row) => row.map(cell).join('%%v')).join(rowBreak);
}

/** The dimension style a saved frame refers to: the one it was read with, when the drawing still has it. */
export function toleranceStyleName(e: ToleranceEntity, doc: Pick<CadDocument, 'dimStyle' | 'dimStyles'>): string {
  const wanted = e.styleName?.trim().toLowerCase();
  if (wanted) {
    const own = [doc.dimStyle, ...(doc.dimStyles ?? [])].find((s) => s?.name?.trim().toLowerCase() === wanted);
    if (own?.name) return own.name;
  }
  return doc.dimStyle.name;
}
