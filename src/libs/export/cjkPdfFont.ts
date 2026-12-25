/**
 * Embedded Chinese, Japanese and Korean text in Vector PDF.
 *
 * The app ships `public/fonts/desk2d-cjk-sans.otf` (a renamed OFL-1.1 subset of Noto Sans CJK SC,
 * rebuilt by `scripts/fonts/build-cjk-font.py`). It is read only when a drawing with such characters is
 * exported. Each PDF then embeds just the glyphs it uses as a CID-keyed CFF font with a ToUnicode map,
 * so the text reads the same in every viewer, also without Asian system fonts, and stays searchable.
 * No runtime dependency: OpenType/CFF parsing and CFF subsetting are implemented here.
 */
import { CJK_FONT_MANIFEST } from './cjkFontManifest';

export interface CjkPdfFont {
  readonly sha256: string;
  readonly glyphFor: (codePoint: number) => number;
  readonly charString: (gid: number) => Uint8Array;
  readonly fdOf: (gid: number) => number;
  readonly fdWidths: ReadonlyArray<{ defaultWidthX: number; nominalWidthX: number }>;
  readonly bbox: readonly [number, number, number, number];
}

// ---------- OpenType + CFF reading ----------

interface CffIndex {
  count: number;
  /** Absolute offsets into the table (count + 1 entries). */
  offsets: Uint32Array;
  end: number;
}

function readIndex(b: Uint8Array, pos: number): CffIndex {
  const count = (b[pos] << 8) | b[pos + 1];
  if (count === 0) return { count: 0, offsets: new Uint32Array(1), end: pos + 2 };
  const offSize = b[pos + 2];
  const base = pos + 3 + (count + 1) * offSize - 1;
  const offsets = new Uint32Array(count + 1);
  for (let i = 0; i <= count; i++) {
    let v = 0;
    for (let k = 0; k < offSize; k++) v = v * 256 + b[pos + 3 + i * offSize + k];
    offsets[i] = base + v;
  }
  return { count, offsets, end: offsets[count] };
}

type DictValue = number[];
function readDict(b: Uint8Array, start: number, end: number): Map<number, DictValue> {
  const out = new Map<number, DictValue>();
  let operands: number[] = [];
  let p = start;
  while (p < end) {
    const b0 = b[p];
    if (b0 <= 21) {
      let op = b0;
      p++;
      if (b0 === 12) op = 1200 + b[p++];
      out.set(op, operands);
      operands = [];
    } else if (b0 === 28) {
      operands.push(((b[p + 1] << 24) >> 16) | b[p + 2]);
      p += 3;
    } else if (b0 === 29) {
      operands.push((b[p + 1] << 24) | (b[p + 2] << 16) | (b[p + 3] << 8) | b[p + 4]);
      p += 5;
    } else if (b0 === 30) {
      let s = '';
      p++;
      for (let done = false; !done; p++) {
        for (const nib of [b[p] >> 4, b[p] & 15]) {
          if (nib === 15) { done = true; break; }
          s += nib <= 9 ? String(nib) : nib === 10 ? '.' : nib === 11 ? 'E' : nib === 12 ? 'E-' : nib === 14 ? '-' : '';
        }
      }
      operands.push(Number(s));
    } else if (b0 >= 32 && b0 <= 246) {
      operands.push(b0 - 139);
      p++;
    } else if (b0 >= 247 && b0 <= 250) {
      operands.push((b0 - 247) * 256 + b[p + 1] + 108);
      p += 2;
    } else if (b0 >= 251 && b0 <= 254) {
      operands.push(-(b0 - 251) * 256 - b[p + 1] - 108);
      p += 2;
    } else {
      p++;
    }
  }
  return out;
}

const u16 = (b: Uint8Array, p: number) => (b[p] << 8) | b[p + 1];
const u32 = (b: Uint8Array, p: number) => ((b[p] << 24) >>> 0) + ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]);

/** Parse the bundled OpenType/CFF font. Throws on anything it does not understand. */
export function parseCjkPdfFont(bytes: Uint8Array, sha256 = ''): CjkPdfFont {
  if (u32(bytes, 0) !== 0x4f54544f) throw new Error('CJK font: not an OpenType/CFF file');
  const numTables = u16(bytes, 4);
  const tables = new Map<string, { offset: number; length: number }>();
  for (let i = 0; i < numTables; i++) {
    const r = 12 + i * 16;
    const tag = String.fromCharCode(bytes[r], bytes[r + 1], bytes[r + 2], bytes[r + 3]);
    tables.set(tag, { offset: u32(bytes, r + 8), length: u32(bytes, r + 12) });
  }
  const cmapT = tables.get('cmap');
  const cffT = tables.get('CFF ');
  if (!cmapT || !cffT) throw new Error('CJK font: cmap or CFF table missing');

  // cmap: Windows Unicode BMP (3,1) format 4.
  const cm = bytes.subarray(cmapT.offset, cmapT.offset + cmapT.length);
  let sub = -1;
  for (let i = 0; i < u16(cm, 2); i++) {
    const r = 4 + i * 8;
    if (u16(cm, r) === 3 && u16(cm, r + 2) === 1 && u16(cm, u32(cm, r + 4)) === 4) sub = u32(cm, r + 4);
  }
  if (sub < 0) throw new Error('CJK font: no format-4 Unicode cmap');
  const segX2 = u16(cm, sub + 6);
  const endsAt = sub + 14;
  const startsAt = endsAt + segX2 + 2;
  const deltasAt = startsAt + segX2;
  const rangesAt = deltasAt + segX2;
  const glyphFor = (cp: number): number => {
    if (cp > 0xffff || cp < 0) return 0;
    let lo = 0;
    let hi = segX2 / 2 - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (u16(cm, endsAt + mid * 2) < cp) lo = mid + 1;
      else hi = mid - 1;
    }
    const seg = lo;
    if (seg >= segX2 / 2 || u16(cm, startsAt + seg * 2) > cp) return 0;
    const delta = u16(cm, deltasAt + seg * 2);
    const ro = u16(cm, rangesAt + seg * 2);
    if (ro === 0) return (cp + delta) & 0xffff;
    const g = u16(cm, rangesAt + seg * 2 + ro + (cp - u16(cm, startsAt + seg * 2)) * 2);
    return g === 0 ? 0 : (g + delta) & 0xffff;
  };

  const c = bytes.subarray(cffT.offset, cffT.offset + cffT.length);
  const nameIdx = readIndex(c, c[2]);
  const topIdx = readIndex(c, nameIdx.end);
  const top = readDict(c, topIdx.offsets[0], topIdx.offsets[1]);
  const stringIdx = readIndex(c, topIdx.end);
  const gsubr = readIndex(c, stringIdx.end);
  if (gsubr.count !== 0) throw new Error('CJK font: expected desubroutinized charstrings');
  const csAt = top.get(17)?.[0];
  const fdArrayAt = top.get(1236)?.[0];
  const fdSelectAt = top.get(1237)?.[0];
  if (csAt === undefined || fdArrayAt === undefined || fdSelectAt === undefined || !top.has(1230)) {
    throw new Error('CJK font: expected a CID-keyed CFF');
  }
  const cs = readIndex(c, csAt);
  const fdArr = readIndex(c, fdArrayAt);
  const fdWidths: Array<{ defaultWidthX: number; nominalWidthX: number }> = [];
  for (let i = 0; i < fdArr.count; i++) {
    const fd = readDict(c, fdArr.offsets[i], fdArr.offsets[i + 1]);
    const [size, off] = fd.get(18) ?? [0, 0];
    const priv = readDict(c, off, off + size);
    if (priv.has(19)) throw new Error('CJK font: local subroutines are not supported');
    fdWidths.push({ defaultWidthX: priv.get(20)?.[0] ?? 0, nominalWidthX: priv.get(21)?.[0] ?? 0 });
  }
  const fdOfGlyph = new Uint8Array(cs.count);
  const fmt = c[fdSelectAt];
  if (fmt === 0) {
    fdOfGlyph.set(c.subarray(fdSelectAt + 1, fdSelectAt + 1 + cs.count));
  } else if (fmt === 3) {
    const n = u16(c, fdSelectAt + 1);
    for (let i = 0; i < n; i++) {
      const r = fdSelectAt + 3 + i * 3;
      const first = u16(c, r);
      const next = u16(c, r + 3);
      fdOfGlyph.fill(c[r + 2], first, Math.min(next, cs.count));
    }
  } else {
    throw new Error('CJK font: unsupported FDSelect format');
  }
  const bboxRaw = top.get(5) ?? [-1002, -549, 1000, 1323];
  return {
    sha256,
    glyphFor,
    charString: (gid) => c.subarray(cs.offsets[gid], cs.offsets[gid + 1]),
    fdOf: (gid) => fdOfGlyph[gid] ?? 0,
    fdWidths,
    bbox: [bboxRaw[0], bboxRaw[1], bboxRaw[2], bboxRaw[3]],
  };
}

// ---------- CFF subset writing ----------

function encodeInt(v: number): number[] {
  if (v >= -107 && v <= 107) return [v + 139];
  if (v >= 108 && v <= 1131) {
    const w = v - 108;
    return [(w >> 8) + 247, w & 0xff];
  }
  if (v >= -1131 && v <= -108) {
    const w = -v - 108;
    return [(w >> 8) + 251, w & 0xff];
  }
  if (v >= -32768 && v <= 32767) return [28, (v >> 8) & 0xff, v & 0xff];
  return encodeInt32(v);
}
const encodeInt32 = (v: number): number[] => [29, (v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
function encodeReal(v: number): number[] {
  if (Number.isInteger(v)) return encodeInt(v);
  const s = String(v).replace('e', 'E');
  const nibs: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch >= '0' && ch <= '9') nibs.push(ch.charCodeAt(0) - 48);
    else if (ch === '.') nibs.push(10);
    else if (ch === '-') nibs.push(14);
    else if (ch === 'E') {
      if (s[i + 1] === '-') { nibs.push(12); i++; } else nibs.push(11);
    }
  }
  nibs.push(15);
  if (nibs.length % 2) nibs.push(15);
  const out = [30];
  for (let i = 0; i < nibs.length; i += 2) out.push((nibs[i] << 4) | nibs[i + 1]);
  return out;
}
const op = (o: number): number[] => (o >= 1200 ? [12, o - 1200] : [o]);

function buildIndex(items: ReadonlyArray<Uint8Array | number[]>): Uint8Array {
  if (items.length === 0) return new Uint8Array([0, 0]);
  const total = items.reduce((a, it) => a + it.length, 0) + 1;
  const offSize = total < 0x100 ? 1 : total < 0x10000 ? 2 : total < 0x1000000 ? 3 : 4;
  const out = new Uint8Array(3 + (items.length + 1) * offSize + total - 1);
  out[0] = items.length >> 8;
  out[1] = items.length & 0xff;
  out[2] = offSize;
  let rel = 1;
  let data = 3 + (items.length + 1) * offSize;
  for (let i = 0; i <= items.length; i++) {
    for (let k = 0; k < offSize; k++) out[3 + i * offSize + k] = (rel >>> (8 * (offSize - 1 - k))) & 0xff;
    if (i < items.length) {
      out.set(items[i], data);
      data += items[i].length;
      rel += items[i].length;
    }
  }
  return out;
}

const ascii = (s: string): number[] => Array.from(s, (ch) => ch.charCodeAt(0) & 0x7f);

/** Write a CID-keyed CFF holding `gids` (new GID = CID = index + 1; GID 0 is .notdef). */
export function buildCjkCffSubset(font: CjkPdfFont, gids: readonly number[], fontName: string): Uint8Array {
  const all = [0, ...gids];
  const fdMap = new Map<number, number>();
  const fdNew: number[] = all.map((g) => {
    const fd = font.fdOf(g);
    if (!fdMap.has(fd)) fdMap.set(fd, fdMap.size);
    return fdMap.get(fd)!;
  });
  const n = all.length;
  const header = [1, 0, 4, 4];
  const nameIndex = buildIndex([ascii(fontName)]);
  const stringIndex = buildIndex([ascii('Adobe'), ascii('Identity')]);
  const gsubrIndex = buildIndex([]);
  const charset = n > 1 ? [2, 0, 1, ((n - 2) >> 8) & 0xff, (n - 2) & 0xff] : [0];
  const ranges: Array<[number, number]> = [];
  fdNew.forEach((fd, gid) => {
    if (!ranges.length || ranges[ranges.length - 1][1] !== fd) ranges.push([gid, fd]);
  });
  const fdSelect = [3, ranges.length >> 8, ranges.length & 0xff];
  for (const [first, fd] of ranges) fdSelect.push(first >> 8, first & 0xff, fd);
  fdSelect.push(n >> 8, n & 0xff);
  const charStrings = buildIndex(all.map((g) => font.charString(g)));
  const privates = Array.from(fdMap.keys()).map((fd) => {
    const w = font.fdWidths[fd] ?? { defaultWidthX: 0, nominalWidthX: 0 };
    return [...encodeReal(w.defaultWidthX), ...op(20), ...encodeReal(w.nominalWidthX), ...op(21)];
  });
  const topDict = (cs: number, cset: number, sel: number, fda: number) => [
    ...encodeInt(391), ...encodeInt(392), ...encodeInt(0), ...op(1230), // ROS Adobe Identity 0
    ...encodeInt(n), ...op(1234), // CIDCount
    ...font.bbox.flatMap((v) => encodeReal(v)), ...op(5),
    ...encodeInt32(cset), ...op(15),
    ...encodeInt32(sel), ...op(1237),
    ...encodeInt32(cs), ...op(17),
    ...encodeInt32(fda), ...op(1236),
  ];
  const topLen = buildIndex([topDict(0, 0, 0, 0)]).length;
  const charsetAt = header.length + nameIndex.length + topLen + stringIndex.length + gsubrIndex.length;
  const fdSelectAt = charsetAt + charset.length;
  const charStringsAt = fdSelectAt + fdSelect.length;
  const fdArrayAt = charStringsAt + charStrings.length;
  const fontDict = (size: number, off: number) => [...encodeInt32(size), ...encodeInt32(off), ...op(18)];
  const fdArrayLen = buildIndex(privates.map((p) => fontDict(p.length, 0))).length;
  let privAt = fdArrayAt + fdArrayLen;
  const fdArray = buildIndex(privates.map((p) => {
    const d = fontDict(p.length, privAt);
    privAt += p.length;
    return d;
  }));
  const parts: Array<Uint8Array | number[]> = [
    header, nameIndex, buildIndex([topDict(charStringsAt, charsetAt, fdSelectAt, fdArrayAt)]), stringIndex, gsubrIndex,
    charset, fdSelect, charStrings, fdArray, ...privates,
  ];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

// ---------- Per-export collection ----------

/** One PDF export's embedded CJK glyphs and the characters that could not be embedded. */
export interface CjkPdfCollector {
  readonly font: CjkPdfFont | null;
  /** Glyph id → CID; a character the font lacks is keyed by its negated code point (drawn as .notdef). */
  readonly cidByGid: Map<number, number>;
  readonly gids: number[];
  readonly unicodes: string[];
  /** Text → characters that fell back to a referenced (not embedded) font. */
  readonly fallback: Map<string, Set<string>>;
}

let active: CjkPdfCollector | null = null;

export function activeCjkPdfCollector(): CjkPdfCollector | null {
  return active;
}

/** Run one PDF export with its own glyph collector (exports never interleave: they are synchronous). */
export function withCjkPdfCollector<T>(run: (collector: CjkPdfCollector) => T): T {
  const previous = active;
  const collector: CjkPdfCollector = { font: loadedFont, cidByGid: new Map(), gids: [], unicodes: [], fallback: new Map() };
  active = collector;
  try {
    return run(collector);
  } finally {
    active = previous;
  }
}

/** CID for one character in the current export, or null when it has to fall back. */
export function cjkPdfCid(ch: string, text: string): number | null {
  const col = active;
  if (!col) return null;
  const cp = ch.codePointAt(0) ?? 0;
  const gid = col.font ? col.font.glyphFor(cp) : 0;
  if (gid === 0) {
    let set = col.fallback.get(text);
    if (!set) col.fallback.set(text, (set = new Set()));
    set.add(ch);
    // Without the font, the referenced Adobe CIDFont is the only option. With it, a character the font lacks
    // gets its own CID drawn as the embedded .notdef box: the PDF looks the same on every computer, and
    // ToUnicode keeps the real character for search and copy.
    if (!col.font) return null;
  }
  const key = gid === 0 ? -cp : gid;
  let cid = col.cidByGid.get(key);
  if (cid === undefined) {
    col.gids.push(gid);
    col.unicodes.push(ch);
    cid = col.gids.length;
    col.cidByGid.set(key, cid);
  }
  return cid;
}

function subsetTag(gids: readonly number[]): string {
  let h = 2166136261;
  for (const g of gids) {
    h ^= g;
    h = Math.imul(h, 16777619) >>> 0;
  }
  let tag = '';
  for (let i = 0; i < 6; i++) {
    tag += String.fromCharCode(65 + (h % 26));
    h = Math.floor(h / 26) + i * 7919;
  }
  return tag;
}

const hex4 = (v: number) => v.toString(16).toUpperCase().padStart(4, '0');
function utf16Hex(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) out += hex4(s.charCodeAt(i));
  return out;
}

/** PDF objects for the collected glyphs: [Type0, CIDFont, FontDescriptor, FontFile3, ToUnicode], first at `firstObj`. */
export function cjkPdfFontObjects(col: CjkPdfCollector, firstObj: number): Array<{ dict: string; stream?: Uint8Array }> | null {
  if (!col.font || col.gids.length === 0) return null;
  const name = `${subsetTag(col.gids)}+${CJK_FONT_MANIFEST.postScriptName}`;
  const cff = buildCjkCffSubset(col.font, col.gids, name);
  const lines: string[] = [];
  for (let i = 0; i < col.gids.length; i += 100) {
    const chunk = col.unicodes.slice(i, i + 100);
    lines.push(`${chunk.length} beginbfchar`);
    chunk.forEach((u, k) => lines.push(`<${hex4(i + k + 1)}> <${utf16Hex(u)}>`));
    lines.push('endbfchar');
  }
  const cmap =
    '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
    '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n' +
    `${lines.join('\n')}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
  const [x0, y0, x1, y1] = col.font.bbox;
  const [cid, desc, file, toUni] = [1, 2, 3, 4].map((k) => firstObj + k);
  return [
    { dict: `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${toUni} 0 R >>` },
    {
      dict:
        `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /${name} ` +
        `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 /FontDescriptor ${desc} 0 R >>`,
    },
    {
      dict:
        `<< /Type /FontDescriptor /FontName /${name} /Flags 4 /FontBBox [${x0} ${y0} ${x1} ${y1}] ` +
        `/ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 733 /StemV 80 /FontFile3 ${file} 0 R >>`,
    },
    { dict: `<< /Subtype /CIDFontType0C /Length ${cff.length} >>`, stream: cff },
    { dict: `<< /Length ${cmap.length} >>`, stream: Uint8Array.from(cmap, (ch) => ch.charCodeAt(0)) },
  ];
}

// ---------- Loading (only when a drawing with such characters is exported) ----------

let loadedFont: CjkPdfFont | null = null;
let loading: Promise<CjkPdfFont | null> | null = null;

export function getLoadedCjkPdfFont(): CjkPdfFont | null {
  return loadedFont;
}

/** For tests and hosts that already have the bytes. Pass null to unload. */
export function setCjkPdfFontBytes(bytes: Uint8Array | null): void {
  loadedFont = bytes ? parseCjkPdfFont(bytes, CJK_FONT_MANIFEST.sha256) : null;
  loading = null;
}

async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytes as unknown as ArrayBuffer));
  return Array.from(digest, (v) => v.toString(16).padStart(2, '0')).join('');
}

async function readFontBytes(): Promise<Uint8Array> {
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    // Same origin only (CSP connect-src 'self'). The version query gives each font build its own URL.
    const url = new URL(`${CJK_FONT_MANIFEST.file}?v=${CJK_FONT_MANIFEST.sha256.slice(0, 12)}`, document.baseURI).href;
    for (const cache of ['default', 'reload'] as const) {
      const res = await fetch(url, { cache });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const hash = await sha256Hex(bytes);
      if (hash === null || hash === CJK_FONT_MANIFEST.sha256) return bytes;
    }
    throw new Error('font checksum mismatch');
  }
  // Node (CLI, MCP, tests): the file next to the app build or in the source tree.
  const fsSpec = 'node:fs/promises';
  const pathSpec = 'node:path';
  const urlSpec = 'node:url';
  const fs = (await import(/* @vite-ignore */ fsSpec)) as { readFile: (p: string) => Promise<Uint8Array> };
  const path = (await import(/* @vite-ignore */ pathSpec)) as { dirname: (p: string) => string; resolve: (...p: string[]) => string };
  const { fileURLToPath } = (await import(/* @vite-ignore */ urlSpec)) as { fileURLToPath: (u: string) => string };
  const here = path.dirname(fileURLToPath(import.meta.url));
  const env = (globalThis as { process?: { env?: Record<string, string | undefined>; cwd?: () => string } }).process;
  const cwd = env?.cwd?.() ?? '.';
  const candidates = [
    env?.env?.DESK2D_CJK_FONT,
    path.resolve(here, '../../../public', CJK_FONT_MANIFEST.file),
    path.resolve(here, '../dist', CJK_FONT_MANIFEST.file),
    path.resolve(here, CJK_FONT_MANIFEST.file),
    path.resolve(cwd, 'public', CJK_FONT_MANIFEST.file),
    path.resolve(cwd, 'dist', CJK_FONT_MANIFEST.file),
  ].filter((p): p is string => Boolean(p));
  for (const p of candidates) {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await fs.readFile(p));
    } catch {
      continue; // try the next location
    }
    const hash = await sha256Hex(bytes);
    if (hash === null || hash === CJK_FONT_MANIFEST.sha256) return bytes;
  }
  throw new Error('font file not found');
}

/** Load the bundled CJK font once. Resolves null when it cannot be read (e.g. offline the first time). */
export function loadCjkPdfFont(): Promise<CjkPdfFont | null> {
  if (loadedFont) return Promise.resolve(loadedFont);
  if (!loading) {
    loading = readFontBytes()
      .then((bytes) => (loadedFont = parseCjkPdfFont(bytes, CJK_FONT_MANIFEST.sha256)))
      .catch(() => null)
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}
