import { aciToHex } from './colors';

/**
 * GAP-11: Rich MTEXT Inline Formatting Parser & Layout Engine.
 * Strict O(n) bounded single-pass lexer supporting standard MTEXT control sequences:
 *  - `\P` (paragraph/line break)
 *  - `\L ... \l` (underline on/off), `\O ... \o` (overline on/off)
 *  - `\fFontName|b1|i1|...;` (bold / italic / font family switches)
 *  - `\H2x;` or `\H5;` (relative or absolute height override)
 *  - `\C1;` (ACI color), `\C256;` (ByLayer), `\C0;` (ByBlock) and `\c16711680;` (24-bit BGR true color)
 *  - `\Snum/den;`, `\Snum^den;`, `\Snum#den;` (stacked horizontal, tolerance, or diagonal fractions)
 *  - `{ ... }` (scoped formatting groups) and `\\`, `\{`, `\}`, `\~` escapes
 *  - Leading `- `, `* `, `• `, `1. ` (bullet / numbered list indentation)
 */

export interface RichMTextSpan {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  overline: boolean;
  heightScale: number;
  /** Optional explicit font family override from `\fName|...;` */
  fontFamily?: string;
  /** Optional absolute text height override from `\H5;` */
  absHeight?: number;
  color?: string;
  /** The ACI number of a `\C<n>;` colour, so the run prints through the same pen as an object of that colour. */
  colorAci?: number;
  /** True for a `\c<bgr>;` TrueColor run. */
  colorTrueColor?: boolean;
  /** A `\C256;` (ByLayer) or `\C0;` (ByBlock) run: shown like the text with that colour (no `color`). */
  colorBy?: 'layer' | 'block';
  /** When present, render as a stacked fraction instead of plain `text` */
  stack?: {
    top: string;
    bottom: string;
    divider: '/' | '^' | '#';
  };
}

export interface RichMTextLine {
  spans: RichMTextSpan[];
  isBullet: boolean;
  indentEm: number;
}

interface FormatState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  overline: boolean;
  heightScale: number;
  fontFamily?: string;
  absHeight?: number;
  color?: string;
  colorAci?: number;
  colorTrueColor?: boolean;
  colorBy?: 'layer' | 'block';
}

const MAX_CTRL_ARG_LEN = 128;

function cloneState(s: FormatState): FormatState {
  return { ...s };
}

/**
 * Bounded O(1) scan for a semicolon-terminated MTEXT control argument (`\f...;`, `\S...;`, etc.).
 * Stops at `;`, `{`, `}`, `\n`, or after `MAX_CTRL_ARG_LEN` chars so malformed input stays strictly O(n)!
 */
function findBoundedSemicolon(str: string, start: number): number {
  const limit = Math.min(str.length, start + MAX_CTRL_ARG_LEN);
  for (let j = start; j < limit; j++) {
    const c = str[j];
    if (c === ';') return j;
    if (c === '\n' || c === '{' || c === '}') return -1;
    if (c === '\\' && j + 1 < limit) j++; // skip escaped char inside argument
  }
  return -1;
}

/**
 * Parse raw MTEXT text into structured lines of formatted spans (including stacked fractions).
 */
export function parseRichMText(
  raw: string,
  base?: { bold?: boolean; italic?: boolean; height?: number },
): RichMTextLine[] {
  const normalized = (raw ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines: RichMTextLine[] = [];
  let curSpans: RichMTextSpan[] = [];
  let buf = '';

  const stateStack: FormatState[] = [
    {
      bold: Boolean(base?.bold),
      italic: Boolean(base?.italic),
      underline: false,
      overline: false,
      heightScale: 1,
    },
  ];
  const cur = () => stateStack[stateStack.length - 1];

  const flushBuf = () => {
    if (!buf) return;
    const st = cur();
    curSpans.push({
      text: buf,
      bold: st.bold,
      italic: st.italic,
      underline: st.underline,
      overline: st.overline,
      heightScale: st.heightScale,
      ...(st.fontFamily ? { fontFamily: st.fontFamily } : {}),
      ...(st.absHeight !== undefined ? { absHeight: st.absHeight } : {}),
      color: st.color,
      ...(st.colorAci !== undefined ? { colorAci: st.colorAci } : {}),
      ...(st.colorTrueColor ? { colorTrueColor: true } : {}),
      ...(st.colorBy ? { colorBy: st.colorBy } : {}),
    });
    buf = '';
  };

  const commitLine = () => {
    flushBuf();
    const firstText = curSpans[0]?.text ?? '';
    const bulletMatch = /^(\s*)([-*•]|\d+[.)])\s+/.exec(firstText);
    const isBullet = Boolean(bulletMatch);
    const indentEm = bulletMatch ? 1.2 + bulletMatch[1].length * 0.4 : 0;
    if (bulletMatch && curSpans.length > 0 && (bulletMatch[2] === '-' || bulletMatch[2] === '*')) {
      curSpans[0] = {
        ...curSpans[0],
        text: `${bulletMatch[1]}• ${firstText.slice(bulletMatch[0].length)}`,
      };
    }
    lines.push({ spans: curSpans, isBullet, indentEm });
    curSpans = [];
  };

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === '\n') {
      commitLine();
      continue;
    }
    if (ch === '{') {
      flushBuf();
      if (stateStack.length < 32) stateStack.push(cloneState(cur()));
      continue;
    }
    if (ch === '}') {
      flushBuf();
      if (stateStack.length > 1) stateStack.pop();
      continue;
    }
    if (ch === '\\' && i + 1 < normalized.length) {
      const next = normalized[i + 1];
      if (next === 'P') {
        commitLine();
        i++;
        continue;
      }
      if (next === 'L' || next === 'l') {
        flushBuf();
        cur().underline = next === 'L';
        i++;
        continue;
      }
      if (next === 'O' || next === 'o') {
        flushBuf();
        cur().overline = next === 'O';
        i++;
        continue;
      }
      if (next === '~') {
        buf += ' ';
        i++;
        continue;
      }
      if (next === '\\' || next === '{' || next === '}') {
        buf += next;
        i++;
        continue;
      }
      // Semicolon-terminated MTEXT control codes: \f...; \H...; \C...; \c...; \S...; \W...; \Q...; \A...; \T...; \p...;
      if (/[fFHCcSWQAaTp]/.test(next)) {
        const semi = findBoundedSemicolon(normalized, i + 2);
        if (semi > i + 1) {
          const arg = normalized.slice(i + 2, semi);
          if (next === 'f' || next === 'F') {
            flushBuf();
            const parts = arg.split('|');
            const fam = parts[0]?.trim();
            if (fam) cur().fontFamily = fam;
            for (const p of parts.slice(1)) {
              if (/^b[01]$/i.test(p)) cur().bold = p[1] === '1';
              if (/^i[01]$/i.test(p)) cur().italic = p[1] === '1';
            }
          } else if (next === 'H') {
            flushBuf();
            const trimmed = arg.trim();
            const mRel = /^([0-9.]+)x$/i.exec(trimmed);
            if (mRel) {
              const factor = parseFloat(mRel[1]);
              if (Number.isFinite(factor) && factor > 0.1 && factor < 10) {
                cur().heightScale = Math.max(0.25, Math.min(4, cur().heightScale * factor));
              }
            } else {
              const absVal = parseFloat(trimmed);
              if (Number.isFinite(absVal) && absVal > 0 && absVal < 1e5) {
                cur().absHeight = absVal;
                if (base?.height && base.height > 1e-6) {
                  cur().heightScale = Math.max(0.25, Math.min(4, absVal / base.height));
                }
              }
            }
          } else if (next === 'C') {
            flushBuf();
            const aci = parseInt(arg.trim(), 10);
            if (Number.isInteger(aci) && aci >= 1 && aci <= 255) {
              cur().color = aciToHex(aci);
              cur().colorAci = aci;
              cur().colorTrueColor = undefined;
              cur().colorBy = undefined;
            } else if (aci === 0 || aci === 256) {
              // mtext-lagfarve-01: ByBlock / ByLayer, the colour the text would have with that colour itself.
              cur().color = undefined;
              cur().colorAci = undefined;
              cur().colorTrueColor = undefined;
              cur().colorBy = aci === 256 ? 'layer' : 'block';
            }
          } else if (next === 'c') {
            // 24-bit BGR true-color override (per DXF MTEXT \c<int>; spec)
            flushBuf();
            const bgr = parseInt(arg.trim(), 10);
            if (Number.isInteger(bgr) && bgr >= 0 && bgr <= 0xffffff) {
              const r = bgr & 0xff;
              const g = (bgr >>> 8) & 0xff;
              const b = (bgr >>> 16) & 0xff;
              cur().color = '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
              cur().colorAci = undefined;
              cur().colorTrueColor = true;
              cur().colorBy = undefined;
            }
          } else if (next === 'S') {
            flushBuf();
            const divIdx = arg.search(/[/^#]/);
            const divider = (divIdx >= 0 ? arg[divIdx] : '/') as '/' | '^' | '#';
            const top = divIdx >= 0 ? arg.slice(0, divIdx).trim() : arg.trim();
            const bottom = divIdx >= 0 ? arg.slice(divIdx + 1).trim() : '';
            const st = cur();
            curSpans.push({
              text: `${top}${divider === '^' ? ' ' : divider}${bottom}`,
              bold: st.bold,
              italic: st.italic,
              underline: st.underline,
              overline: st.overline,
              heightScale: st.heightScale,
              ...(st.fontFamily ? { fontFamily: st.fontFamily } : {}),
              ...(st.absHeight !== undefined ? { absHeight: st.absHeight } : {}),
              color: st.color,
      ...(st.colorAci !== undefined ? { colorAci: st.colorAci } : {}),
      ...(st.colorTrueColor ? { colorTrueColor: true } : {}),
      ...(st.colorBy ? { colorBy: st.colorBy } : {}),
              stack: { top, bottom, divider },
            });
          }
          i = semi;
          continue;
        }
      }
    }
    buf += ch;
  }

  commitLine();
  return lines;
}

/** Check whether an MTEXT string contains inline rich formatting codes (fast O(n) scan). */
export function hasRichMTextCodes(raw: string): boolean {
  return /\\([LlOoPfFHCcS]|\\)|[{}]/.test(raw) || /(^|\n)\s*[-*]\s+/.test(raw);
}

/** Convert rich MTEXT to clean readable plain text (preserving stacked fractions). */
export function richMTextToPlain(raw: string): string {
  return parseRichMText(raw)
    .map((line) => line.spans.map((s) => s.text).join(''))
    .join('\n');
}

/**
 * Scale absolute inline height codes (`\H50;` -> `\H500;`) in an MTEXT string by `scale`,
 * leaving relative codes (`\H2x;`) and escaped backslashes (`\\H50;`) untouched.
 * Used when exporting annotative MTEXT at its effective height to DXF/DWG.
 */
export function scaleRichMTextAbsHeights(raw: string, scale: number): string {
  if (!raw || !Number.isFinite(scale) || Math.abs(scale - 1) < 1e-9 || scale <= 0) return raw;
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === '\\' || next === '{' || next === '}') {
        out += raw.slice(i, i + 2);
        i++;
        continue;
      }
      if (next === 'H') {
        const semi = findBoundedSemicolon(raw, i + 2);
        if (semi > i + 1) {
          const arg = raw.slice(i + 2, semi).trim();
          if (!/[xX]$/.test(arg)) {
            const val = parseFloat(arg);
            if (Number.isFinite(val) && val > 0 && val < 1e5) {
              const scaled = Number((val * scale).toFixed(4)).toString();
              out += `\\H${scaled};`;
              i = semi;
              continue;
            }
          }
        }
      }
    }
    out += ch;
  }
  return out;
}
