import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument } from '@core/index';
import { exportDocumentToPdf, exportMultiLayoutPdf, exportTiledPdf } from '@export/index';
import { CJK_FONT_MANIFEST } from './cjkFontManifest';
import { getLoadedCjkPdfFont, loadCjkPdfFont, parseCjkPdfFont, setCjkPdfFontBytes } from './cjkPdfFont';
import { checkPdfCjkText, collectPdfCjkTexts } from './multiPagePdf';

const FONT_PATH = 'public/fonts/desk2d-cjk-sans.otf';
const fsModule = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as { readFileSync: (p: string) => Uint8Array };
const fontBytes = new Uint8Array(readFileSync(FONT_PATH));
const sha256 = async (b: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b as unknown as ArrayBuffer)), (v) => v.toString(16).padStart(2, '0')).join('');
const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };

const ZH = '条形基础剖面图 混凝土';
const JA = '日本語の図面 カタカナ';
const KO = '한국어 도면 기초 철근';
const MIXED = 'Mix: 混凝土 C30 / 鉄筋 / 철근 D13 ÆØÅ';

function textDoc(lines: string[], name = 'CJK'): CadDocument {
  const doc = createBlankDocument(name, 'mm');
  lines.forEach((text, i) => {
    doc.entities.push({ ...base, id: `t${i}`, type: 'text', position: { x: 10, y: 110 - i * 20 }, text, height: 8, rotation: 0, align: 'left' } as never);
  });
  return doc;
}

const latin1 = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');

/** Inflate-free PDF reader for our own uncompressed output: object number -> [dict, stream bytes]. */
function pdfObjects(bytes: Uint8Array): Map<number, { dict: string; stream?: Uint8Array }> {
  const s = latin1(bytes);
  const out = new Map<number, { dict: string; stream?: Uint8Array }>();
  const re = /(\d+) 0 obj\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const streamAt = s.indexOf('\nstream\n', start);
    const endObj = s.indexOf('\nendobj\n', start);
    if (streamAt >= 0 && streamAt < endObj) {
      const dict = s.slice(start, streamAt);
      const len = Number(/\/Length (\d+)/.exec(dict)?.[1]);
      const dataAt = streamAt + 8;
      out.set(Number(m[1]), { dict, stream: bytes.subarray(dataAt, dataAt + len) });
    } else {
      out.set(Number(m[1]), { dict: s.slice(start, endObj) });
    }
  }
  return out;
}

function toUnicodeMap(cmap: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const [, cid, uni] of cmap.matchAll(/<([0-9A-F]{4})> <([0-9A-F]+)>/g)) {
    let s = '';
    for (let i = 0; i < uni.length; i += 4) s += String.fromCharCode(parseInt(uni.slice(i, i + 4), 16));
    map.set(parseInt(cid, 16), s);
  }
  return map;
}

/** Text drawn with the embedded font, decoded through its own ToUnicode map, in content-stream order. */
function embeddedText(pdf: Uint8Array): string {
  const objs = pdfObjects(pdf);
  const type0 = Array.from(objs.values()).find((o) => o.dict.includes('/Encoding /Identity-H'));
  if (!type0) return '';
  const toUni = toUnicodeMap(latin1(objs.get(Number(/\/ToUnicode (\d+) 0 R/.exec(type0.dict)![1]))!.stream!));
  let text = '';
  for (const o of objs.values()) {
    if (!o.stream || o.dict.includes('/Subtype') || latin1(o.stream).includes('begincmap')) continue;
    for (const [, hex] of latin1(o.stream).matchAll(/\/F7 [\d.]+ Tf[^<]*<([0-9A-F]+)> Tj/g)) {
      for (let i = 0; i < hex.length; i += 4) text += toUni.get(parseInt(hex.slice(i, i + 4), 16)) ?? '?';
    }
  }
  return text;
}

/** Minimal CFF reader for the embedded FontFile3: returns its charstrings. */
function cffCharStrings(cff: Uint8Array): Uint8Array[] {
  const index = (pos: number) => {
    const count = (cff[pos] << 8) | cff[pos + 1];
    if (!count) return { items: [] as Uint8Array[], end: pos + 2 };
    const off = cff[pos + 2];
    const read = (i: number) => { let v = 0; for (let k = 0; k < off; k++) v = v * 256 + cff[pos + 3 + i * off + k]; return v; };
    const base0 = pos + 2 + (count + 1) * off;
    const items = Array.from({ length: count }, (_, i) => cff.subarray(base0 + read(i), base0 + read(i + 1)));
    return { items, end: base0 + read(count) };
  };
  const name = index(cff[2]);
  const top = index(name.end).items[0];
  // CharStrings offset: operand before operator 17, encoded by us as 29 + int32.
  for (let i = 0; i + 5 < top.length; i++) {
    if (top[i] === 29 && top[i + 5] === 17) {
      const at = (top[i + 1] << 24) | (top[i + 2] << 16) | (top[i + 3] << 8) | top[i + 4];
      return index(at).items;
    }
  }
  throw new Error('no CharStrings');
}

const contentStreams = (pdf: Uint8Array) =>
  Array.from(pdfObjects(pdf).values())
    .filter((o) => o.stream && !o.dict.includes('/Subtype') && !o.dict.includes('/N 3'))
    .map((o) => latin1(o.stream!))
    .filter((cs) => !cs.includes('begincmap'));

describe('Embedded CJK font in Vector PDF (pdf-asiatisk-skrift-01)', () => {
  beforeAll(() => setCjkPdfFontBytes(fontBytes));
  afterEach(() => setCjkPdfFontBytes(fontBytes));

  it('ships the pinned, renamed OFL subset within 4 MB, covering GB2312, JIS X 0208, kana and KS X 1001 hangul', async () => {
    expect(await sha256(fontBytes)).toBe(CJK_FONT_MANIFEST.sha256);
    expect(fontBytes.length).toBeLessThanOrEqual(4_000_000);
    expect(CJK_FONT_MANIFEST.source.sha256).toBe('2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b');
    expect(latin1(fontBytes)).not.toMatch(/Noto Sans|NotoSans|Source Han/);
    const font = parseCjkPdfFont(fontBytes);
    const decode = (enc: string, lead: number, trail: number) => new TextDecoder(enc).decode(new Uint8Array([lead, trail]));
    const samples = [
      ...[[0xb0, 0xa1], [0xd7, 0xf9], [0xf7, 0xfe]].map(([a, b]) => decode('gb2312', a, b)), // first/last GB2312 hanzi
      ...[[0xb0, 0xa1], [0xcf, 0xd3], [0xf4, 0xa6]].map(([a, b]) => decode('euc-jp', a, b)), // JIS X 0208 level 1 + 2
      ...[[0xb0, 0xa1], [0xc8, 0xfe]].map(([a, b]) => decode('euc-kr', a, b)), // KS X 1001 hangul 가 … 힝
      'あ', 'ン', 'ー', '、', '。', '（', '）', '１', '体', '體', '圖', '機', '應',
    ];
    for (const ch of samples) expect([ch, font.glyphFor(ch.charCodeAt(0))]).not.toEqual([ch, 0]);
  });

  it('embeds only the used glyphs with ToUnicode, so Chinese, Japanese and Korean text no longer depends on the recipient (plot)', () => {
    const pdf = exportDocumentToPdf(textDoc([ZH, JA, KO]), createBlankDocument('x').layouts[0]);
    const s = latin1(pdf);
    expect(s).toContain('/Subtype /CIDFontType0C');
    expect(s).toMatch(/\/BaseFont \/[A-Z]{6}\+Desk2DCJKSans-Regular/);
    expect(s).toContain('/ToUnicode');
    expect(s).toContain('/FontFile3');
    // Every CJK character is painted from the embedded font, none from the referenced fonts.
    for (const cs of contentStreams(pdf)) expect(cs).not.toMatch(/\/F[456] /);
    const text = embeddedText(pdf);
    for (const line of [ZH, JA, KO]) expect(text).toContain(line.replace(/ /g, ''));
    // Exactly one glyph per distinct character (+ .notdef) in the embedded CFF, each a real outline.
    const distinct = new Set([...ZH + JA + KO].filter((c) => c !== ' '));
    const objs = pdfObjects(pdf);
    const cff = Array.from(objs.values()).find((o) => o.dict.includes('/CIDFontType0C'))!.stream!;
    const glyphs = cffCharStrings(cff);
    expect(glyphs.length).toBe(distinct.size + 1);
    const font = getLoadedCjkPdfFont()!;
    for (const g of glyphs.slice(1)) expect(g.length).toBeGreaterThan(20);
    // The embedded charstrings are byte-identical to the bundled font's glyphs.
    const gidsInOrder = [...(ZH + JA + KO).replace(/ /g, '')].filter((c, i, a) => a.indexOf(c) === i).map((c) => font.glyphFor(c.charCodeAt(0)));
    gidsInOrder.forEach((gid, i) => expect(Array.from(glyphs[i + 1])).toEqual(Array.from(font.charString(gid))));
  });

  it('keeps text matrices, sizes and 1-em advances exactly as before for mixed Latin/CJK text', () => {
    const doc = textDoc([MIXED, ZH, JA, KO]);
    const layout = doc.layouts[0];
    const withFont = exportDocumentToPdf(doc, layout);
    setCjkPdfFontBytes(null);
    const without = exportDocumentToPdf(doc, layout);
    const norm = (cs: string) => cs.replace(/\/F[4-7] /g, '/Fcjk ').replace(/<[0-9A-F]+> Tj/g, '<…> Tj');
    // Same operators and coordinates, only the font resource and glyph codes differ.
    expect(contentStreams(withFont).map(norm)).toEqual(contentStreams(without).map(norm));
    // Search/copy: the /ActualText spans are unchanged.
    const spans = (pdf: Uint8Array) => contentStreams(pdf).join('\n').match(/\/ActualText <[0-9A-F]+>/g);
    expect(spans(withFont)).toEqual(spans(without));
    expect(embeddedText(withFont)).toBe('混凝土鉄筋철근' + [ZH, JA, KO].join('').replace(/ /g, ''));
  });

  it('leaves Latin-only PDFs byte-identical and never needs the font for them', async () => {
    const doc = textDoc(['Foundation 1:20 ÆØÅ', 'Ølsted — 50 Ω / ΔP', 'Привет'], 'Latin');
    const withFont = exportDocumentToPdf(doc, doc.layouts[0]);
    setCjkPdfFontBytes(null);
    const without = exportDocumentToPdf(doc, doc.layouts[0]);
    expect(Array.from(withFont)).toEqual(Array.from(without));
    expect(latin1(withFont)).not.toContain('/F7');
    expect(await checkPdfCjkText([doc])).toEqual({ ok: true, fontUnavailable: false, texts: [] });
    expect(getLoadedCjkPdfFont()).toBeNull();
  });

  it('uses the same embedded font in Publish PDF (multi-sheet) and tiled plots', () => {
    const doc = textDoc([MIXED]);
    for (const pdf of [exportMultiLayoutPdf(doc), exportTiledPdf(doc, { paperSize: 'A4', scale: 2 })]) {
      expect(latin1(pdf)).toContain('/CIDFontType0C');
      expect(embeddedText(pdf)).toContain('混凝土鉄筋철근');
    }
  });

  it('keeps the file small: about 0.2 KB per distinct character', () => {
    const doc = textDoc([ZH, JA, KO, MIXED]);
    const withFont = exportDocumentToPdf(doc, doc.layouts[0]);
    setCjkPdfFontBytes(null);
    const without = exportDocumentToPdf(doc, doc.layouts[0]);
    const distinct = new Set([...ZH + JA + KO + MIXED].filter((c) => c.charCodeAt(0) > 0x2e80)).size;
    const growth = withFont.length - without.length;
    expect(growth).toBeGreaterThan(0);
    expect(growth).toBeLessThan(3000 + distinct * 400);
  });

  it('reports characters the font lacks before export and draws them as an embedded box that keeps the text', async () => {
    const rare = '丂'; // U+4E02: not in GB2312, JIS X 0208 or Big5 level 1
    const font = getLoadedCjkPdfFont()!;
    expect(font.glyphFor(rare.charCodeAt(0))).toBe(0);
    const doc = textDoc([`图${rare}面`, 'OK 图面', `${rare}${rare}`]);
    const check = await checkPdfCjkText([doc]);
    expect(check).toEqual({
      ok: false,
      fontUnavailable: false,
      texts: [{ text: `图${rare}面`, missing: [rare] }, { text: `${rare}${rare}`, missing: [rare] }],
    });
    const pdf = exportDocumentToPdf(doc, doc.layouts[0]);
    const cs = contentStreams(pdf).join('\n');
    expect(cs).not.toMatch(/\/F[456] [\d.]+ Tf/); // nothing depends on the reader's own fonts
    expect(cs).not.toContain('<4E02>');
    expect(embeddedText(pdf)).toBe(`图${rare}面图面${rare}${rare}`); // search and copy keep the real character
    // The missing character is one extra glyph: a copy of the font's .notdef box, shared by every occurrence.
    const objs = pdfObjects(pdf);
    const fontFile = Array.from(objs.values()).find((o) => o.dict.includes('/CIDFontType0C'))!;
    const glyphs = cffCharStrings(fontFile.stream!);
    expect(glyphs).toHaveLength(1 + 3); // .notdef + 图, box for 丂, 面 (in drawing order)
    expect(Array.from(glyphs[2])).toEqual(Array.from(font.charString(0)));
  });

  it('reports CJK ideographs outside the Basic Multilingual Plane as missing', async () => {
    const extB = '\u{2000B}'; // CJK Extension B: no PDF font path can paint it
    const doc = textDoc([`Room ${extB} 1`, 'Room 图 2', 'Plain']);
    const check = await checkPdfCjkText([doc]);
    expect(check).toEqual({ ok: false, fontUnavailable: false, texts: [{ text: `Room ${extB} 1`, missing: [extB] }] });
    expect(collectPdfCjkTexts([textDoc([`only ${extB}`])])).toEqual([`only ${extB}`]);
  });

  it('finds CJK text in blocks, sheet titles and the drawing name, but not in layer names', () => {
    const doc = textDoc(['plain'], '图纸');
    doc.layers[0] = { ...doc.layers[0], name: '图层' };
    doc.layouts[0] = { ...doc.layouts[0], title: '平面図' };
    doc.blocks = { B: { name: 'B', basePoint: { x: 0, y: 0 }, entities: [{ ...base, id: 'b1', type: 'text', position: { x: 0, y: 0 }, text: '기초', height: 2, rotation: 0, align: 'left' }] } } as never;
    expect(collectPdfCjkTexts([doc]).sort()).toEqual(['图纸', '平面図', '기초'].sort());
  });

  it('loads the bundled font from disk outside the browser and verifies it', async () => {
    setCjkPdfFontBytes(null);
    const font = await loadCjkPdfFont();
    expect(font?.sha256).toBe(CJK_FONT_MANIFEST.sha256);
    expect(font?.glyphFor('图'.charCodeAt(0))).toBeGreaterThan(0);
  });
});
