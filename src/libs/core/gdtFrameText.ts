import { getToleranceDisplayRows } from './entityOps';
import type { CadDocument, GdtSymbol, ToleranceEntity } from './types';

/**
 * The text of a TOLERANCE feature control frame as DXF (group 1) and DWG store it: cells separated by `%%v`, rows by a
 * line break, and every GD&T symbol as a character of the gdt font (`{\Fgdt;r}` is concentricity). DXF and DWG share it, so
 * a frame saved in either format opens in other CAD programs with its frame, symbols and datums (dwg-tolerance).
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

/** Single source of truth mapping Unicode GD&T characteristic symbols to `GdtSymbol`. */
export const UNICODE_TO_GDT_SYMBOL: Readonly<Record<string, GdtSymbol>> = {
  '⌖': 'position',
  '⊥': 'perpendicularity',
  '∥': 'parallelism',
  '◎': 'concentricity',
  '⏥': 'flatness',
  '⎯': 'straightness',
  '○': 'circularity',
  '⌭': 'cylindricity',
  '⌒': 'profileLine',
  '⌓': 'profileSurface',
  '∠': 'angularity',
  '↗': 'runout',
  '⌰': 'totalRunout',
  '⌯': 'symmetry',
};

export type GdtModifierLetter = 'M' | 'L' | 'S' | 'P';

const UNICODE_TO_GDT_MODIFIER: Readonly<Record<string, GdtModifierLetter>> = {
  'Ⓜ': 'M',
  'Ⓛ': 'L',
  'Ⓢ': 'S',
  'Ⓟ': 'P',
};

export type GdtCellToken =
  | { kind: 'symbol'; symbol: GdtSymbol }
  | { kind: 'modifier'; letter: GdtModifierLetter }
  | { kind: 'text'; text: string };

/**
 * Splits a GD&T feature-control-frame cell string (from Desk2D structured fields, DXF, or DWG `rawRows`)
 * into renderable tokens so Canvas, SVG, PDF, and bounding boxes all render `Ⓜ`/`Ⓛ`/`Ⓢ`/`Ⓟ` as circled
 * letters, all 14 characteristic symbols as vectors, and `⌀` as crisp capital `Ø` (never tofu boxes `☐`).
 */
export function parseToleranceCellTokens(cell: string): GdtCellToken[] {
  const trimmed = cell.trim();
  if (!trimmed) return [];
  const exactSym = UNICODE_TO_GDT_SYMBOL[trimmed];
  if (exactSym) return [{ kind: 'symbol', symbol: exactSym }];

  const tokens: GdtCellToken[] = [];
  let buf = '';
  const flushText = (trimTrailingForModifier = false) => {
    const t = trimTrailingForModifier ? buf.replace(/\s+$/, '') : buf;
    if (t) tokens.push({ kind: 'text', text: t });
    buf = '';
  };

  const chars = Array.from(trimmed);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const mod = UNICODE_TO_GDT_MODIFIER[ch];
    if (mod) {
      flushText(true);
      tokens.push({ kind: 'modifier', letter: mod });
      continue;
    }
    // ASCII fallback forms `(M)`, `(L)`, `(S)`, `(P)`
    if (
      ch === '(' &&
      i + 2 < chars.length &&
      chars[i + 2] === ')' &&
      (chars[i + 1] === 'M' || chars[i + 1] === 'L' || chars[i + 1] === 'S' || chars[i + 1] === 'P')
    ) {
      flushText(true);
      tokens.push({ kind: 'modifier', letter: chars[i + 1] as GdtModifierLetter });
      i += 2;
      continue;
    }
    const sym = UNICODE_TO_GDT_SYMBOL[ch];
    if (sym) {
      flushText(true);
      tokens.push({ kind: 'symbol', symbol: sym });
      continue;
    }
    // Normalize U+2300 diameter sign to capital Ø so every renderer matches Desk2D's native frames.
    const outCh = ch === '⌀' ? 'Ø' : ch;
    // Drop leading whitespace right after a modifier/symbol token (spacing is added by layout).
    if (buf === '' && tokens.length > 0 && /\s/.test(outCh)) continue;
    buf += outCh;
  }
  flushText(false);
  return tokens;
}

export interface GdtCellLayoutItem {
  token: GdtCellToken;
  /** Left offset from the cell's left edge. */
  x: number;
  /** Width occupied by this token. */
  width: number;
}

export interface GdtCellLayout {
  cellWidth: number;
  items: GdtCellLayoutItem[];
  modRadius: number;
  symbolRadius: number;
}

/**
 * Shared horizontal cell layout for a GD&T frame cell of text height `h` (row height `2 * h`).
 * Used by Canvas, SVG, PDF, and `entityBBox` so every output aligns identically.
 */
export function layoutToleranceCell(
  tokens: readonly GdtCellToken[],
  h: number,
  measureText: (text: string) => number,
  minWidthFactor = 1,
): GdtCellLayout {
  const boxH = h * 2;
  const pad = h * 0.45;
  const modRadius = h * 0.7;
  const symbolRadius = h * 0.62;
  const gap = pad * 0.5;
  const minW = boxH * minWidthFactor;

  if (tokens.length === 0) {
    return { cellWidth: minW, items: [], modRadius, symbolRadius };
  }
  if (tokens.length === 1 && tokens[0].kind === 'symbol') {
    const w = symbolRadius * 2;
    return {
      cellWidth: minW,
      items: [{ token: tokens[0], x: (minW - w) * 0.5, width: w }],
      modRadius,
      symbolRadius,
    };
  }

  const widths = tokens.map((tok) => {
    if (tok.kind === 'modifier') return modRadius * 2;
    if (tok.kind === 'symbol') return symbolRadius * 2;
    return measureText(tok.text);
  });
  const contentW = widths.reduce((a, b) => a + b, 0) + Math.max(0, tokens.length - 1) * gap;
  const cellWidth = Math.max(minW, contentW + pad * 2);
  let x = (cellWidth - contentW) * 0.5;
  const items: GdtCellLayoutItem[] = [];
  for (let i = 0; i < tokens.length; i++) {
    items.push({ token: tokens[i], x, width: widths[i] });
    x += widths[i] + gap;
  }
  return { cellWidth, items, modRadius, symbolRadius };
}

/** Normalized vector geometry (Y-up in [-1, 1] × [-1, 1]) for all 14 GD&T characteristic symbols. */
export interface GdtSymbolPrimitives {
  circles: Array<{ cx: number; cy: number; r: number }>;
  polylines: Array<{ pts: Array<[number, number]>; closed?: boolean; fill?: boolean }>;
  /** Upper semicircle arc in Y-up coordinates (0 to π), optionally closed with its base chord. */
  semicircle?: { cx: number; cy: number; r: number; closed: boolean };
}

export function gdtSymbolPrimitives(symbol: GdtSymbol): GdtSymbolPrimitives {
  const runoutArrow = (dx: number): GdtSymbolPrimitives['polylines'] => [
    { pts: [[dx - 0.45, -0.8], [dx + 0.3, 0.5]] },
    { pts: [[dx + 0.5, 0.85], [dx + 0.48, 0.33], [dx + 0.08, 0.56]], closed: true, fill: true },
  ];
  switch (symbol) {
    case 'position':
      return {
        circles: [{ cx: 0, cy: 0, r: 0.6 }],
        polylines: [
          { pts: [[-1, 0], [1, 0]] },
          { pts: [[0, -1], [0, 1]] },
        ],
      };
    case 'perpendicularity':
      return {
        circles: [],
        polylines: [
          { pts: [[-0.9, -0.8], [0.9, -0.8]] },
          { pts: [[0, -0.8], [0, 0.9]] },
        ],
      };
    case 'parallelism':
      return {
        circles: [],
        polylines: [
          { pts: [[-0.65, -0.85], [0.15, 0.85]] },
          { pts: [[-0.15, -0.85], [0.65, 0.85]] },
        ],
      };
    case 'concentricity':
      return {
        circles: [
          { cx: 0, cy: 0, r: 0.9 },
          { cx: 0, cy: 0, r: 0.45 },
        ],
        polylines: [],
      };
    case 'flatness':
      return {
        circles: [],
        polylines: [{ pts: [[-1, -0.55], [-0.4, 0.55], [1, 0.55], [0.4, -0.55]], closed: true }],
      };
    case 'straightness':
      return { circles: [], polylines: [{ pts: [[-1, 0], [1, 0]] }] };
    case 'circularity':
      return { circles: [{ cx: 0, cy: 0, r: 0.8 }], polylines: [] };
    case 'cylindricity':
      return {
        circles: [{ cx: 0, cy: 0, r: 0.55 }],
        polylines: [
          { pts: [[-0.95, -0.8], [-0.2, 0.8]] },
          { pts: [[0.2, -0.8], [0.95, 0.8]] },
        ],
      };
    case 'profileLine':
      return { circles: [], polylines: [], semicircle: { cx: 0, cy: -0.45, r: 0.9, closed: false } };
    case 'profileSurface':
      return { circles: [], polylines: [], semicircle: { cx: 0, cy: -0.45, r: 0.9, closed: true } };
    case 'angularity':
      return {
        circles: [],
        polylines: [
          { pts: [[-0.9, -0.7], [0.9, -0.7]] },
          { pts: [[-0.9, -0.7], [0.7, 0.7]] },
        ],
      };
    case 'runout':
      return { circles: [], polylines: runoutArrow(0) };
    case 'totalRunout':
      return {
        circles: [],
        polylines: [...runoutArrow(-0.45), ...runoutArrow(0.45), { pts: [[-0.9, -0.8], [0, -0.8]] }],
      };
    case 'symmetry':
      return {
        circles: [],
        polylines: [
          { pts: [[-0.9, 0], [0.9, 0]] },
          { pts: [[-0.55, 0.5], [0.55, 0.5]] },
          { pts: [[-0.55, -0.5], [0.55, -0.5]] },
        ],
      };
  }
}

/**
 * `escapeChar` writes one ordinary character for the target format (a non-ASCII letter as `\U+XXXX`). Empty cells are
 * kept, so a frame with an empty symbol cell or datum slot keeps its layout. `rowBreak` is the line break between rows:
 * DXF writes it as `^J`, DWG stores the line break itself.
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
      .replace(/\(S\)/g, '{\\Fgdt;s}')
      .replace(/\(P\)/g, '{\\Fgdt;p}');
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
