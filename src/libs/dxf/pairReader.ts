/**
 * Streaming DXF group-code/value pair reader.
 *
 * Very large DXF files (hundreds of MB, tens of millions of lines) must never be materialised as one
 * `string[]` of lines plus one `DxfPair[]` for the whole file: inside a Chromium / WebView2 renderer
 * (≈4 GB V8 heap) that transient peak alone exhausts memory. This reader scans the text once, one
 * line at a time — either from a string or from raw bytes decoded in bounded chunks — and hands out
 * pairs on demand, so callers can process one section / entity chunk at a time.
 *
 * Tokenizing semantics match the previous `replace(/\r\n?/g, '\n').split('\n')` tokenizer exactly:
 * - CRLF, lone CR and LF line breaks; a trailing break yields one final empty line.
 * - Non-integer code lines resynchronise by one line.
 * - Empty HEADER string values (`9 / $MENU / 1 / 9 / $NEXT`) are recovered as empty pairs.
 * - Text codes 1, 3, 4, 300–309 and XDATA string 1000 keep their surrounding whitespace; all other values are trimmed.
 *
 * Values that may be kept in the document (string-typed group codes) are copied into standalone
 * strings, so a retained layer name or text never pins the whole decoded file (V8 substrings of 13+
 * characters otherwise reference their parent string).
 */

export interface DxfPair {
  code: number;
  value: string;
}

/** Returns the next decoded text chunk, or `null` when the input is exhausted. */
export type DxfTextChunkSource = () => string | null;

const UNKNOWN = -2;
const INT_LINE_RE = /^-?\d+$/;
/** Repeated symbol values (entity types, names, layers, linetypes, styles, subclass markers) share one copy. */
const SYMBOL_CODES = new Set([0, 2, 3, 6, 7, 8, 100]);
const SYMBOL_CACHE_LIMIT = 50_000;

function isAsciiSpace(c: number): boolean {
  return c === 32 || (c >= 9 && c <= 13);
}

/** True when the DXF reference types a group code's value as a number (it is parsed, never stored raw). */
export function isNumericDxfGroupCode(code: number): boolean {
  return (
    (code >= 10 && code <= 99) ||
    (code >= 110 && code <= 149) ||
    (code >= 160 && code <= 179) ||
    (code >= 210 && code <= 239) ||
    (code >= 270 && code <= 299) ||
    (code >= 370 && code <= 389) ||
    (code >= 400 && code <= 409) ||
    (code >= 420 && code <= 429) ||
    (code >= 440 && code <= 469) ||
    (code >= 1010 && code <= 1071)
  );
}

/** Copy a (possibly sliced) string into a standalone string that does not reference its parent. */
export function detachString(s: string): string {
  return (' ' + s).slice(1);
}

export interface DxfPairReaderOptions {
  /** Further decoded chunks after the initial text (byte streaming). */
  more?: DxfTextChunkSource | null;
  /** Progress in [0, 1]; defaults to the scan position within the initial text. */
  progress?: () => number;
}

export class DxfPairReader {
  /** Structural counters for validation (whole input, like the previous tokenizer pre-pass). */
  sectionCount = 0;
  endsecCount = 0;
  hasEof = false;
  /** Called for every group 999 comment value. */
  onComment: ((value: string) => void) | null = null;

  private buf: string;
  private pos = 0;
  private crPos = UNKNOWN;
  private nlPos = UNKNOWN;
  private sourceDone: boolean;
  private finalLineEmitted = false;
  private ls = 0;
  private le = 0;
  private readonly lookahead: string[] = [];
  private prevCode = Number.NaN;
  private prevValue = '';
  private readonly symbols = new Map<string, string>();
  private readonly more: DxfTextChunkSource | null;
  private readonly progressFn: (() => number) | null;

  constructor(text: string, opts: DxfPairReaderOptions = {}) {
    this.buf = text;
    this.more = opts.more ?? null;
    this.sourceDone = !this.more;
    this.progressFn = opts.progress ?? null;
  }

  /** Fraction of the input consumed so far, in [0, 1]. */
  progress(): number {
    if (this.progressFn) return this.progressFn();
    return this.buf.length > 0 ? Math.min(1, this.pos / this.buf.length) : 1;
  }

  /** Next pair, or `null` at the end of the input. */
  next(): DxfPair | null {
    for (;;) {
      let code: number;
      if (this.lookahead.length > 0) {
        const raw = this.lookahead.shift()!.trim();
        if (!INT_LINE_RE.test(raw)) continue;
        code = parseInt(raw, 10);
      } else {
        if (!this.nextLine()) return null;
        code = this.codeAt(this.ls, this.le);
        if (Number.isNaN(code)) continue;
      }

      // Third-party writers may omit an empty HEADER string value line (`9 / $MENU / 1 / 9 / $ELEVATION`).
      if ((code === 1 || code === 2 || code === 3) && this.prevCode === 9 && this.prevValue.startsWith('$')) {
        const valueLine = this.peekLine(0);
        if (valueLine === null) return null;
        if (valueLine.trim() === '9') {
          const after = this.peekLine(1);
          if (after !== null && after.trim().startsWith('$')) return this.emit(code, '');
        }
      }

      const preserveSpaces =
        code === 1 ||
        code === 3 ||
        code === 4 ||
        (code >= 300 && code <= 309) ||
        (code === 1000 && this.prevCode === 1070 && (this.prevValue === '3' || this.prevValue === '4'));
      let value: string;
      if (this.lookahead.length > 0) {
        const raw = this.lookahead.shift()!;
        value = preserveSpaces ? raw : raw.trim();
      } else {
        if (!this.nextLine()) return null;
        value = this.valueAt(this.ls, this.le, preserveSpaces);
      }
      if (value.length >= 13 && !isNumericDxfGroupCode(code)) value = this.keep(code, value);
      return this.emit(code, value);
    }
  }

  private emit(code: number, value: string): DxfPair {
    this.prevCode = code;
    this.prevValue = value;
    if (code === 0) {
      const u = value.trim().toUpperCase();
      if (u === 'SECTION') this.sectionCount++;
      else if (u === 'ENDSEC') this.endsecCount++;
      else if (u === 'EOF') this.hasEof = true;
    } else if (code === 999 && this.onComment) {
      this.onComment(value);
    }
    return { code, value };
  }

  private keep(code: number, value: string): string {
    if (!SYMBOL_CODES.has(code)) return detachString(value);
    const hit = this.symbols.get(value);
    if (hit !== undefined) return hit;
    const copy = detachString(value);
    if (this.symbols.size >= SYMBOL_CACHE_LIMIT) this.symbols.clear();
    this.symbols.set(copy, copy);
    return copy;
  }

  private peekLine(k: number): string | null {
    while (this.lookahead.length <= k) {
      if (!this.nextLine()) return null;
      this.lookahead.push(this.buf.slice(this.ls, this.le));
    }
    return this.lookahead[k];
  }

  /** Parse an integer group code from `buf[s, e)` without allocating; NaN when the line is not an integer. */
  private codeAt(s: number, e: number): number {
    const buf = this.buf;
    while (s < e && isAsciiSpace(buf.charCodeAt(s))) s++;
    while (e > s && isAsciiSpace(buf.charCodeAt(e - 1))) e--;
    if (s === e) return Number.NaN;
    const first = buf.charCodeAt(s);
    if (first >= 0x80 || buf.charCodeAt(e - 1) >= 0x80 || e - s > 15) {
      const t = buf.slice(s, e).trim();
      return INT_LINE_RE.test(t) ? parseInt(t, 10) : Number.NaN;
    }
    let k = s;
    const negative = first === 45;
    if (negative) {
      k++;
      if (k === e) return Number.NaN;
    }
    let n = 0;
    for (; k < e; k++) {
      const d = buf.charCodeAt(k) - 48;
      if (d < 0 || d > 9) return Number.NaN;
      n = n * 10 + d;
    }
    return negative ? -n : n;
  }

  private valueAt(s: number, e: number, preserveSpaces: boolean): string {
    const buf = this.buf;
    if (preserveSpaces) return buf.slice(s, e);
    while (s < e && isAsciiSpace(buf.charCodeAt(s))) s++;
    while (e > s && isAsciiSpace(buf.charCodeAt(e - 1))) e--;
    const v = buf.slice(s, e);
    // Exact String.prototype.trim semantics for non-ASCII whitespace (NBSP, BOM, …) at the edges.
    if (v.length > 0 && (v.charCodeAt(0) >= 0x80 || v.charCodeAt(v.length - 1) >= 0x80)) return v.trim();
    return v;
  }

  /** Locate the next line in `buf` as [ls, le); false at the end of input. */
  private nextLine(): boolean {
    for (;;) {
      const buf = this.buf;
      const len = buf.length;
      const i = this.pos;
      // Both positions are cached (including "none left in this buffer"): searching again for every line
      // would rescan the rest of the buffer each time in files that only use the other line ending.
      if (this.nlPos === UNKNOWN || (this.nlPos >= 0 && this.nlPos < i)) this.nlPos = buf.indexOf('\n', i);
      const nl = this.nlPos;
      if (this.crPos === UNKNOWN || (this.crPos >= 0 && this.crPos < i)) this.crPos = buf.indexOf('\r', i);
      const cr = this.crPos;
      if (cr >= 0 && (nl < 0 || cr < nl)) {
        if (cr + 1 >= len && !this.sourceDone) {
          this.refill();
          continue;
        }
        this.ls = i;
        this.le = cr;
        this.pos = cr + 1 < len && buf.charCodeAt(cr + 1) === 10 ? cr + 2 : cr + 1;
        return true;
      }
      if (nl >= 0) {
        this.ls = i;
        this.le = nl;
        this.pos = nl + 1;
        return true;
      }
      if (!this.sourceDone) {
        this.refill();
        continue;
      }
      if (this.finalLineEmitted) return false;
      this.finalLineEmitted = true;
      this.ls = i;
      this.le = len;
      this.pos = len;
      return true;
    }
  }

  private refill(): void {
    const chunk = this.more ? this.more() : null;
    if (chunk === null) {
      this.sourceDone = true;
      return;
    }
    if (chunk.length === 0) return;
    this.buf = this.pos < this.buf.length ? this.buf.slice(this.pos) + chunk : chunk;
    this.pos = 0;
    this.crPos = UNKNOWN;
    this.nlPos = UNKNOWN;
  }
}
