import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/types';
import { CJK_PDF_FACE_EM, HELVETICA_CAP_EM } from '@core/textMetrics';
import { writeDxf, parseDxf } from '../dxf';
import { exportDocumentToPdf } from './pdfExporter';
import { importPdfToCadDocument, PT_TO_MM } from './pdfImporter';
import { joinPdfTextRuns, type PdfDividerSegment, type PdfTextRun } from './pdfTextJoin';
import { helveticaAdvanceEm, timesAdvanceEm } from './pdfUnicodeAndImages';
import { expectGrowth } from '../../test-support/growth';
import { countRecordReads, expectWorkGrowth } from '../../test-support/workCount';

// pdf-import-bogstaver-01: a PDF that places every letter on its own (one Tj per glyph) must come back as words and
// whole lines, without moving them, and without ever fusing numbers that stand close in a table.
//
// Facit: six synthetic PDFs, each written the way a different kind of producer writes text, plus the two public PDFs
// in test-lab/corpus/public/pdf. Each fixture states how many texts the import gave before the change and the lines
// it must give now.

type Txt = { text: string; height: number; rotation: number; widthFactor?: number; bold?: boolean; position: { x: number; y: number } };
const texts = (doc: CadDocument) => doc.entities.filter((e) => e.type === 'text') as unknown as Txt[];

// node-only module, kept out of the browser type set
const fsName = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string) => Uint8Array };

// ---------- a small PDF writer for the fixtures ----------

const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

function buildPdf(bodies: Array<string | { dict: string; stream: string }>, infoObj: number): Uint8Array {
  const chunks: Uint8Array[] = [bytes('%PDF-1.7\n')];
  bodies.forEach((body, i) => {
    if (typeof body === 'string') chunks.push(bytes(`${i + 1} 0 obj\n${body}\nendobj\n`));
    else chunks.push(bytes(`${i + 1} 0 obj\n<< ${body.dict} /Length ${body.stream.length} >>\nstream\n${body.stream}\nendstream\nendobj\n`));
  });
  chunks.push(bytes(`trailer\n<< /Root 1 0 R /Info ${infoObj} 0 R >>\n%%EOF\n`));
  const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

const regularEm = (ch: string) => helveticaAdvanceEm(ch, false);
const boldEm = (ch: string) => helveticaAdvanceEm(ch, true);
const widthsArray = (em: (ch: string) => number) =>
  Array.from({ length: 224 }, (_, i) => {
    const code = 32 + i;
    return code >= 0x80 && code <= 0x9f ? 556 : Math.round(em(String.fromCharCode(code)) * 1000);
  }).join(' ');

/** Glyphs of the composite font F3: CJK at 1000, a few Latin letters, and two ligatures (ﬁ to U+FB01, ﬂ to "fl"). */
const CID_GLYPHS: Array<{ ch: string; unicode: string; width: number }> = [
  ...Array.from('图纸标题比例审核：张伟').map((ch) => ({ ch, unicode: ch, width: 1000 })),
  ...Array.from('ProlInatin').filter((c, i, a) => a.indexOf(c) === i).map((ch) => ({ ch, unicode: ch, width: Math.round(regularEm(ch) * 1000) })),
  { ch: 'ﬁ', unicode: '\uFB01', width: 500 },
  { ch: 'ﬂ', unicode: 'fl', width: 500 },
];
const cidOf = (ch: string) => {
  const i = CID_GLYPHS.findIndex((g) => g.ch === ch);
  if (i < 0) throw new Error(`no CID glyph for ${ch}`);
  return i + 1;
};
const hex4 = (n: number) => n.toString(16).padStart(4, '0');
const utf16 = (s: string) => Array.from(s).map((c) => {
  const cp = c.codePointAt(0)!;
  return hex4(cp);
}).join('');

type FontName = 'F1' | 'F2' | 'F3';
const glyphEm = (font: FontName, ch: string) =>
  font === 'F1' ? regularEm(ch) : font === 'F2' ? boldEm(ch) : CID_GLYPHS[cidOf(ch) - 1].width / 1000;
const literal = (s: string) =>
  '(' + Array.from(s).map((c) => {
    const code = c.charCodeAt(0);
    if (c === '(' || c === ')' || c === '\\') return '\\' + c;
    return code < 0x20 || code > 0x7e ? '\\' + code.toString(8).padStart(3, '0') : c;
  }).join('') + ')';
const shown = (font: FontName, s: string) => (font === 'F3' ? `<${Array.from(s).map((c) => hex4(cidOf(c))).join('')}>` : literal(s));

function pdfFile(producer: string, content: string): Uint8Array {
  const toUnicode = [
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CMapName /Synth-UCS def 1 begincodespacerange <0000> <FFFF> endcodespacerange',
    `${CID_GLYPHS.length} beginbfchar`,
    ...CID_GLYPHS.map((g, i) => `<${hex4(i + 1)}> <${utf16(g.unicode)}>`),
    'endbfchar endcmap CMapName currentdict /CMap defineresource pop end end',
  ].join('\n');
  return buildPdf(
    [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: content },
      `<< /Type /Font /Subtype /TrueType /BaseFont /ArialMT /FirstChar 32 /LastChar 255 /Widths [${widthsArray(regularEm)}] /Encoding /WinAnsiEncoding >>`,
      `<< /Type /Font /Subtype /TrueType /BaseFont /Arial-BoldMT /FirstChar 32 /LastChar 255 /Widths [${widthsArray(boldEm)}] /Encoding /WinAnsiEncoding >>`,
      '<< /Type /Font /Subtype /Type0 /BaseFont /SynthSong /Encoding /Identity-H /DescendantFonts [9 0 R] /ToUnicode 10 0 R >>',
      `<< /Producer ${literal(producer)} >>`,
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /SynthSong /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 /W [1 [${CID_GLYPHS.map((g) => g.width).join(' ')}]] >>`,
      { dict: '', stream: toUnicode },
    ],
    8,
  );
}

/** Where a placed line is expected: its first glyph's origin and its length along the baseline, in pt. */
interface Placed {
  x: number;
  y: number;
  rotationDeg: number;
  widthPt: number;
  /** Font size in pt. */
  sizePt: number;
}

interface GlyphOptions {
  font?: FontName;
  size: number;
  rotationDeg?: number;
  /** 'tm': one BT and Tm per glyph. 'qt': one BT per glyph inside q … cm … Q with a mirrored Tm (cm d < 0, Tm d < 0). */
  style?: 'tm' | 'qt';
  /** Extra space after each glyph, in em (letter spacing). */
  trackingEm?: number;
  /** Fill colour as RGB 0..1. */
  rgb?: [number, number, number];
  /** Text rise in pt (superscript). */
  rise?: number;
  /** Draw word spaces as space glyphs of their own (true) or leave only the gap (false). */
  spaceGlyphs?: boolean;
  /** Gap between words in em when spaces are not drawn (default the regular space, 0.278 em). */
  wordGapEm?: number;
  /** Glyphs drawn over the previous glyph (an accent): centred on it, advancing nothing. */
  overlay?: string;
}

/** Writes `text` one glyph at a time, starting at (x, y). Returns the content and where the line lies. */
function glyphs(text: string, x: number, y: number, o: GlyphOptions): { content: string; placed: Placed } {
  const font = o.font ?? 'F1';
  const rot = ((o.rotationDeg ?? 0) * Math.PI) / 180;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const color = o.rgb ? `${o.rgb.join(' ')} rg ` : '0 0 0 rg ';
  let along = 0;
  let lastGlyphStart = 0;
  let lastGlyphEm = 0;
  let end = 0;
  const out: string[] = [];
  const emit = (ch: string, at: number) => {
    const px = x + at * c;
    const py = y + at * s;
    const rise = `${o.rise ?? 0} Ts `;
    if (o.style === 'qt') {
      const k = o.size / 100;
      out.push(`q ${(k * c).toFixed(6)} ${(k * s).toFixed(6)} ${(k * s).toFixed(6)} ${(-k * c).toFixed(6)} ${px.toFixed(4)} ${py.toFixed(4)} cm BT ${color}/${font} 100 Tf ${rise}1 0 0 -1 0 0 Tm ${shown(font, ch)} Tj ET Q`);
    } else {
      out.push(`BT ${color}/${font} ${o.size} Tf ${rise}${c.toFixed(6)} ${s.toFixed(6)} ${(-s).toFixed(6)} ${c.toFixed(6)} ${px.toFixed(4)} ${py.toFixed(4)} Tm ${shown(font, ch)} Tj ET`);
    }
  };
  for (const ch of Array.from(text)) {
    if (o.overlay && o.overlay.includes(ch)) {
      // Centre the accent over the previous glyph.
      const w = glyphEm(font, ch) * o.size;
      emit(ch, lastGlyphStart + (lastGlyphEm * o.size - w) / 2);
      continue;
    }
    if (ch === ' ' && !o.spaceGlyphs) {
      along += (o.wordGapEm ?? 0.278) * o.size;
      continue;
    }
    emit(ch, along);
    const w = glyphEm(font, ch) * o.size;
    if (ch !== ' ') {
      lastGlyphStart = along;
      lastGlyphEm = glyphEm(font, ch);
      end = along + w;
    }
    along += w + (o.trackingEm ?? 0) * o.size;
  }
  return { content: out.join('\n'), placed: { x, y, rotationDeg: o.rotationDeg ?? 0, widthPt: end, sizePt: o.size } };
}

interface Fixture {
  name: string;
  producer: string;
  pdf: Uint8Array;
  /** Texts the import gave before pdf-import-bogstaver-01. */
  before: number;
  /** The lines it must give now (order free), and where the joined ones lie. */
  lines: string[];
  placed: Record<string, Placed>;
  /** Field gaps inside one TJ that now split it into texts of their own. */
  splits: number;
}

function fixture(
  name: string,
  producer: string,
  before: number,
  parts: Array<[string, { content: string; placed: Placed }] | string>,
  extraLines: string[] = [],
  splits = 0,
): Fixture {
  const placed: Record<string, Placed> = {};
  const content: string[] = [];
  const lines: string[] = [];
  for (const part of parts) {
    if (typeof part === 'string') {
      content.push(part);
      continue;
    }
    const [expected, run] = part;
    content.push(run.content);
    lines.push(expected);
    placed[expected] = run.placed;
  }
  return { name, producer, pdf: pdfFile(producer, content.join('\n')), before, lines: [...lines, ...extraLines], placed, splits };
}

const ems = (s: string, bold = false) => Array.from(s).reduce((a, ch) => a + (bold ? boldEm(ch) : regularEm(ch)), 0);

/** One TJ, as a TeX-like producer writes a line: kerning numbers between strings, a word space as -278. */
const tj = (x: number, y: number, size: number, items: Array<string | number>, font: FontName = 'F1') =>
  `BT 0 0 0 rg /${font} ${size} Tf 1 0 0 1 ${x} ${y} Tm [${items.map((i) => (typeof i === 'number' ? String(i) : literal(i))).join(' ')}] TJ ET`;

const FIXTURES: Fixture[] = [
  // 1. A Qt-style writer: each glyph in its own q … cm … BT … ET … Q, with a mirrored Tm (as flange.pdf).
  fixture('1 Qt-stil, titelfelt', 'Synthetic Qt-style 5.6 (per glyph, mirrored Tm)', 72, [
    ['Rev', glyphs('Rev', 40, 520, { size: 8, style: 'qt' })],
    // The next word continues at a word gap but in red: it stays its own text.
    ['No', glyphs('No', 40 + (regularEm('R') + regularEm('e') + regularEm('v') + 0.278) * 8, 520, { size: 8, style: 'qt', rgb: [1, 0, 0] })],
    ['Revision note', glyphs('Revision note', 100, 520, { size: 8, style: 'qt' })],
    ['Date', glyphs('Date', 300, 520, { size: 8, style: 'qt' })],
    ['Signature', glyphs('Signature', 360, 520, { size: 8, style: 'qt' })],
    ['Designed by', glyphs('Designed by', 40, 500, { size: 8, style: 'qt' })],
    ['Checked by', glyphs('Checked by', 150, 500, { size: 8, style: 'qt' })],
    ['Approved by - date', glyphs('Approved by - date', 260, 500, { size: 8, style: 'qt' })],
    ['Filename', glyphs('Filename', 400, 500, { size: 8, style: 'qt' })],
  ]),
  // 2. One BT and Tm per glyph with letter spacing, space glyphs drawn on their own, Danish letters and an accent
  //    drawn over its letter.
  fixture('2 Tm pr. bogstav, dansk', 'Synthetic per-glyph Tm writer', 52, [
    ['Kontrolleret af: Søren Ærø', glyphs('Kontrolleret af: Søren Ærø', 60, 420, { size: 10, trackingEm: 0.03, spaceGlyphs: true })],
    ['Å-strøget 7, 2. sal', glyphs('Å-strøget 7, 2. sal', 60, 400, { size: 10, trackingEm: 0.03, spaceGlyphs: true })],
    ['Café og bageri', glyphs('Cafe´ og bageri', 60, 380, { size: 10, overlay: '´' })],
  ]),
  // 3. A TeX-like writer: words in TJ with kerning, a field gap inside one TJ, and a bold word in another font.
  fixture('3 TJ med afstand', 'Synthetic TeX-style (TJ kerning)', 7, [
    tj(60, 300, 9, ['T', 80, 'egnet', -278, 'af', -6000, 'Godkendt']),
    tj(60, 280, 9, ['Materiale:']),
    tj(60 + (ems('Materiale:') + 0.25) * 9, 280, 9, ['St', 10, '\u00e5l']),
    tj(60 + (ems('Materiale:Stål') - 0.01 + 0.5) * 9, 280, 9, ['S235']),
    tj(60 + (ems('Materiale:StålS235') - 0.01 + 0.75) * 9, 280, 9, ['galvaniseret']),
    tj(60, 260, 9, ['NB:'], 'F2'),
    tj(60 + (ems('NB:', true) + 0.278) * 9, 260, 9, ['kun', -278, 'til', -278, 'tilbud']),
  ], ['Tegnet af', 'Godkendt', 'Materiale: Stål S235 galvaniseret', 'NB:', 'kun til tilbud'], 1),
  // 4. Rotated text, one glyph at a time: vertical (90°), 30° and 270°.
  fixture('4 Drejet og lodret', 'Synthetic rotated per-glyph writer', 31, [
    ['LODRET TEKST', glyphs('LODRET TEKST', 100, 100, { size: 10, rotationDeg: 90 })],
    ['Snit A-A', glyphs('Snit A-A', 300, 200, { size: 10, rotationDeg: 30 })],
    ['Set fra venstre', glyphs('Set fra venstre', 500, 400, { size: 10, rotationDeg: -90 })],
  ]),
  // 5. A table of numbers and dimension texts: close cells must never fuse into another number.
  fixture('5 Tabel med tal og mål', 'Synthetic table writer', 60, [
    ['12', glyphs('12', 100, 400, { size: 8 })],
    ['345', glyphs('345', 100 + (regularEm('1') + regularEm('2') + 0.3) * 8, 400, { size: 8 })],
    ['6,78', glyphs('6,78', 200, 400, { size: 8 })],
    ['10', glyphs('10', 100, 388, { size: 8 })],
    ['20', glyphs('20', 100 + (regularEm('1') + regularEm('0') + 0.1) * 8, 388, { size: 8 })],
    ['Pos', glyphs('Pos', 100, 376, { size: 8 })],
    ['Antal', glyphs('Antal', 130, 376, { size: 8 })],
    ['Beskrivelse', glyphs('Beskrivelse', 170, 376, { size: 8 })],
    ['Ø12,5 ±0,1', glyphs('Ø12,5 ±0,1', 100, 300, { size: 8 })],
    ['45°', glyphs('45°', 200, 300, { size: 8 })],
    ['1½"', glyphs('1½"', 260, 300, { size: 8 })],
    ['Areal 12 m', glyphs('Areal 12 m', 100, 280, { size: 8 })],
    // A raised, smaller 2 after the m: its own text, at its own size and place.
    ['2', glyphs('2', 100 + Array.from('Areal12m').reduce((a, ch) => a + regularEm(ch), 0) * 8 + 2 * 0.278 * 8, 280, { size: 5, rise: 4 })],
    ['2×M8', glyphs('2×M8', 200, 280, { size: 8 })],
  ]),
  // 6. A composite font (Identity-H with ToUnicode): Chinese, and Latin with ligature glyphs.
  fixture('6 Kinesisk og ligaturer', 'Synthetic CID writer (Identity-H)', 28, [
    ['图纸标题', glyphs('图纸标题', 100, 500, { size: 12, font: 'F3' })],
    ['比例', glyphs('比例', 100, 480, { size: 12, font: 'F3' })],
    ['1:50', glyphs('1:50', 100 + 2 * 12 + 0.278 * 12, 480, { size: 12 })],
    ['审核：张伟', glyphs('审核：张伟', 100, 460, { size: 12, font: 'F3' })],
    ['Profil', glyphs('Proﬁl', 100, 440, { size: 12, font: 'F3' })],
    ['Inflation', glyphs('Inﬂation', 200, 440, { size: 12, font: 'F3' })],
  ]),
];

/**
 * Desk2D's width of a text, as its PDF writer draws it. The height is the height of the capitals, so the Helvetica
 * font size is height / HELVETICA_CAP_EM; Chinese characters are 1 em of a face whose characters are CJK_PDF_FACE_EM
 * high, so each is height / CJK_PDF_FACE_EM wide.
 */
const desk2dWidthMm = (t: Txt) =>
  Array.from(t.text).reduce(
    (a, ch) => a + (/[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1 / CJK_PDF_FACE_EM : helveticaAdvanceEm(ch, t.bold) / HELVETICA_CAP_EM),
    0,
  ) * t.height * (t.widthFactor ?? 1);

describe('PDF import · letters placed one by one come back as words and lines (pdf-import-bogstaver-01)', () => {
  for (const f of FIXTURES) {
    it(`${f.name}: ${f.before} texts before, ${f.lines.length} lines now`, async () => {
      const res = await importPdfToCadDocument(f.pdf, `${f.name}.pdf`);
      const got = texts(res.doc);
      expect(got.map((t) => t.text).sort()).toEqual([...f.lines].sort());
      expect(res.textCount).toBe(f.lines.length);
      // The history counts what was joined: pieces minus texts is what the joining removed.
      expect(res.joinedTexts.pieces - res.joinedTexts.texts).toBe(f.before + f.splits - f.lines.length);
      for (const [line, p] of Object.entries(f.placed)) {
        if (Array.from(line).length < 2) continue;
        const t = got.find((g) => g.text === line)!;
        // The first glyph keeps its place, the line keeps its direction and the height of its capitals (the fixture
        // fonts have no CapHeight: Helvetica's; a Chinese line: that of its characters), and its width stays within 2 %.
        const capEm = /[\u3000-\u9fff\uff00-\uffef]/.test(line) ? CJK_PDF_FACE_EM : HELVETICA_CAP_EM;
        expect(t.height).toBeCloseTo(p.sizePt * PT_TO_MM * capEm, 5);
        expect(t.position.x).toBeCloseTo(p.x * PT_TO_MM, 2);
        expect(t.position.y).toBeCloseTo(p.y * PT_TO_MM, 2);
        expect(Math.abs(Math.atan2(Math.sin(t.rotation - (p.rotationDeg * Math.PI) / 180), Math.cos(t.rotation - (p.rotationDeg * Math.PI) / 180)))).toBeLessThan(1e-3);
        expect(Math.abs(desk2dWidthMm(t) / (p.widthPt * PT_TO_MM) - 1)).toBeLessThanOrEqual(0.02);
      }
    });
  }

  it('flange.pdf (public, one glyph per BT): 248 letters become 47 words and lines', async () => {
    const res = await importPdfToCadDocument(readFileSync('test-lab/corpus/public/pdf/flange.pdf'), 'flange.pdf');
    const got = texts(res.doc).map((t) => t.text);
    expect(res.textCount).toBe(47);
    expect(res.joinedTexts.pieces - res.joinedTexts.texts).toBe(248 - 47);
    for (const line of ['Revision note', 'Date', 'Signature', 'Checked', 'Rev No', 'Item ref', 'Designed by', 'Checked by', 'Filename', 'Scale', 'Edition', 'Sheet', 'flange.dxf', 'Flange', '11/10/2017', '1:1', 'Detail 2:1']) {
      expect(got).toContain(line);
    }
    // The title is drawn twice on the same spot in the PDF: both copies come back whole.
    expect(got.filter((t) => t === 'Flange')).toHaveLength(2);
    // "11" is kerned in the PDF (the second 1 starts 0.075 em early): the date still comes back whole.
    expect(got).not.toContain('1/10/2017');
    // Labels with a smaller index (B with a lowered 1, three times) stay two texts at their own sizes.
    expect(got.filter((t) => t === 'B')).toHaveLength(5);
    expect(got).not.toContain('B1');
  });

  it('orchard-house-sample.pdf (public, one Tj per word or line): separate cells stay separate', async () => {
    const res = await importPdfToCadDocument(readFileSync('test-lab/corpus/public/pdf/orchard-house-sample.pdf'), 'orchard.pdf');
    const got = texts(res.doc).map((t) => t.text);
    expect(res.textCount).toBe(321);
    for (const cell of ['Sheet', 'Title', 'Scale', 'Size', 'G-001', 'Cover', 'NTS', 'A3', '1:200']) expect(got).toContain(cell);
  });
});

// ---------- the joining rules on their own ----------

const SIZE = 3;
/** One glyph run of `text` at (x, y), Helvetica-wide, in the given style. */
const run = (text: string, x: number, y = 0, extra: Partial<PdfTextRun> & { layer?: string; color?: string; bold?: boolean } = {}): PdfTextRun => {
  const width = Array.from(text).reduce((a, ch) => a + helveticaAdvanceEm(ch, extra.bold), 0) * SIZE;
  return {
    entity: {
      text,
      position: { x, y },
      height: (extra.size ?? SIZE) * HELVETICA_CAP_EM,
      layer: extra.layer ?? 'PDF_Text',
      color: extra.color ?? '#ffffff',
      fontFamily: 'sans',
      bold: extra.bold ?? false,
      italic: false,
    },
    page: 0,
    end: { x: x + width, y },
    size: SIZE,
    capEm: HELVETICA_CAP_EM,
    rotation: 0,
    widthFactor: 1,
    font: extra.bold ? 'Arial-BoldMT' : 'ArialMT',
    ...extra,
  };
};
/** Glyph runs of `text`, letter by letter, from x; words separated by a regular space gap. */
const letters = (text: string, x: number, y = 0, extra: Parameters<typeof run>[3] = {}) => {
  const out: PdfTextRun[] = [];
  let at = x;
  for (const ch of Array.from(text)) {
    if (ch === ' ') {
      at += 0.278 * SIZE;
      continue;
    }
    out.push(run(ch, at, y, extra));
    at = out[out.length - 1].end.x;
  }
  return out;
};
const joinedTexts = (runs: PdfTextRun[]) => {
  const res = joinPdfTextRuns(runs);
  return runs.filter((r) => !res.removed.has(r.entity) && !r.blocker).map((r) => r.entity.text);
};

describe('PDF import · joining rules (pdf-import-bogstaver-01)', () => {
  it('a different layer, colour, font or size ends the word', () => {
    expect(joinedTexts([...letters('ab', 0), ...letters('cd', run('ab', 0).end.x, 0, { layer: 'Other' })])).toEqual(['ab', 'cd']);
    expect(joinedTexts([...letters('ab', 0), ...letters('cd', run('ab', 0).end.x, 0, { color: '#ff0000' })])).toEqual(['ab', 'cd']);
    expect(joinedTexts([...letters('ab', 0), ...letters('cd', run('ab', 0).end.x, 0, { bold: true })])).toEqual(['ab', 'cd']);
    expect(joinedTexts([...letters('ab', 0), { ...run('c', run('ab', 0).end.x), size: SIZE * 0.6 }])).toEqual(['ab', 'c']);
  });

  it('a word printed twice with a small offset (fake bold) comes back as two whole words', () => {
    expect(joinedTexts([...letters('Bold word', 0), ...letters('Bold word', 0.02)]).sort()).toEqual(['Bold word', 'Bold word']);
  });

  it('nothing joins across a text that cannot join, or across a glyph in another style', () => {
    const before = letters('Gd', 0);
    const between = { ...run('ą', before[1].end.x), blocker: true };
    expect(joinedTexts([...before, between, ...letters('nsk', between.end.x)])).toEqual(['Gd', 'nsk']);
    const bold = run('i', run('x', 0).end.x + 0.1, 0, { bold: true });
    expect(joinedTexts([run('x', 0), bold, run('y', bold.end.x + 0.1)])).toEqual(['x', 'i', 'y']);
  });

  it('digits: kerned or exact digits join, a gap of 0.1 em or a space between numbers never does', () => {
    expect(joinedTexts(letters('2017', 0))).toEqual(['2017']);
    const one = () => run('1', 0);
    const end = one().end.x;
    expect(joinedTexts([one(), run('1', end - 0.075 * SIZE)])).toEqual(['11']);
    expect(joinedTexts([one(), run('2', end + 0.1 * SIZE)])).toEqual(['1', '2']);
    expect(joinedTexts([one(), run('2', end + 0.278 * SIZE)])).toEqual(['1', '2']);
    expect(joinedTexts([run('12', 0), run(' 345', run('12', 0).end.x)])).toEqual(['12', ' 345']);
    // A number followed by a word, and a word followed by a number, keep their space.
    expect(joinedTexts(letters('M8 x 20 mm', 0))).toEqual(['M8 x 20 mm']);
  });

  it('a gap wider than a word space splits; a second line or a raised piece stays apart', () => {
    expect(joinedTexts([...letters('Rev', 0), ...letters('No', run('Rev', 0).end.x + 0.6 * SIZE)])).toEqual(['Rev', 'No']);
    expect(joinedTexts([...letters('ab', 0), ...letters('cd', run('ab', 0).end.x, 0.3 * SIZE)])).toEqual(['ab', 'cd']);
  });

  it('the work grows about linearly with the number of pieces', () => {
    // Counted, not timed (tidsproever-belastning-01): a wall-clock ratio failed whenever the PC was busy. The test
    // counts every read of a piece's or a divider's fields, so the number is the same on any load. Looking at each
    // piece a fixed number of times (and sorting them) grows about 8 × for 8 × the pieces; comparing every piece with
    // every other grows 64 ×. A table divider stands after every line, out of the way of the text.
    const tally = { reads: 0 };
    const page = (lines: number) => {
      const runs: PdfTextRun[] = [];
      const dividers: PdfDividerSegment[] = [];
      for (let i = 0; i < lines; i++) {
        const y = i * 2 * SIZE;
        runs.push(...letters('Revision note  Date 11/10/2017', 0, y));
        dividers.push({ page: 0, p1: { x: 400, y: y - 0.5 }, p2: { x: 400, y: y + SIZE * 1.1 } });
      }
      return { runs: countRecordReads(runs, tally), dividers: countRecordReads(dividers, tally) };
    };
    expectWorkGrowth({
      label: 'pdf text join',
      sizes: [200, 1600],
      prepare: page,
      measure: ({ runs, dividers }) => {
        tally.reads = 0;
        return joinPdfTextRuns(runs, dividers);
      },
      skipInputProxy: true,
      readExtraSteps: () => tally.reads,
      // Each line still becomes the same two texts ("Revision note", "Date 11/10/2017") at both sizes.
      check: (res, lines) => expect(res.texts).toBe(2 * lines),
      maxRatio: 20,
    });
  });
});

// ---------- pdf-samling-rest-01: A1 (serif/mono widths + PDF/DXF), A2 (accents), A3 (table dividers), A4 (Standard-14 without /Widths) ----------

const TIMES_SAMPLE_W: Record<string, number> = {
  ' ': 250, I: 333, l: 278, u: 500, s: 389, t: 278, r: 333, a: 444, i: 278, o: 500, n: 500, M: 889, m: 778, W: 944,
};
const timesW = (ch: string) => (TIMES_SAMPLE_W[ch] ?? 500) / 1000;
const CONSOLAS_H_PER_CHAR = 0.5498 / 0.6387;

function simpleFontPdf(baseFont: string, widths: number[] | null, content: string): Uint8Array {
  const wPart = widths ? ` /FirstChar 32 /LastChar ${31 + widths.length} /Widths [${widths.join(' ')}]` : '';
  return buildPdf(
    [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: content },
      `<< /Type /Font /Subtype /Type1 /BaseFont /${baseFont} /Encoding /WinAnsiEncoding${wPart} >>`,
      '<< /Producer (Synthetic A1-A4 test) >>',
    ],
    6,
  );
}

function type0FontPdf(baseFont: string, glyphWidths: Record<string, number>, lines: Array<{ text: string; x: number; y: number; size: number }>): Uint8Array {
  const uniq: string[] = [];
  for (const l of lines) for (const ch of Array.from(l.text)) if (!uniq.includes(ch)) uniq.push(ch);
  const cid = (ch: string) => uniq.indexOf(ch) + 1;
  const wArr = uniq.map((ch) => `${cid(ch)} [${glyphWidths[ch] ?? 500}]`).join(' ');
  const toUni = [
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CMapName /U def 1 begincodespacerange <0000> <FFFF> endcodespacerange',
    `${uniq.length} beginbfchar`,
    ...uniq.map((ch) => `<${hex4(cid(ch))}> <${utf16(ch)}>`),
    'endbfchar endcmap CMapName currentdict /CMap defineresource pop end end',
  ].join('\n');
  const ops: string[] = [];
  for (const l of lines) {
    let x = l.x;
    const part = [`BT /F1 ${l.size} Tf`];
    for (const ch of Array.from(l.text)) {
      if (ch !== ' ') part.push(`1 0 0 1 ${x.toFixed(3)} ${l.y.toFixed(3)} Tm <${hex4(cid(ch))}> Tj`);
      x += ((glyphWidths[ch] ?? 500) / 1000) * l.size;
    }
    part.push('ET');
    ops.push(part.join('\n'));
  }
  return buildPdf(
    [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: ops.join('\n') },
      `<< /Type /Font /Subtype /Type0 /BaseFont /${baseFont} /Encoding /Identity-H /DescendantFonts [7 0 R] /ToUnicode 8 0 R >>`,
      '<< /Producer (Synthetic Type0 test) >>',
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${baseFont} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 /W [${wArr}] /CIDToGIDMap /Identity >>`,
      { dict: '', stream: toUni },
    ],
    6,
  );
}

function perGlyphTm(text: string, x: number, y: number, size: number, emOf: (ch: string) => number, rotDeg = 0): string {
  const rot = (rotDeg * Math.PI) / 180;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  let along = 0;
  const ops = [`BT /F1 ${size} Tf`];
  for (const ch of Array.from(text)) {
    if (ch !== ' ') {
      const px = x + along * c;
      const py = y + along * s;
      ops.push(`${c.toFixed(6)} ${s.toFixed(6)} ${(-s).toFixed(6)} ${c.toFixed(6)} ${px.toFixed(3)} ${py.toFixed(3)} Tm ${literal(ch)} Tj`);
    }
    along += emOf(ch) * size;
  }
  ops.push('ET');
  return ops.join('\n');
}

describe('PDF import · A1–A4 fixes (pdf-samling-rest-01)', () => {
  it('A1: Courier (simple & Type0) keeps true width in Consolas without stretching iiii or squeezing WWWW', async () => {
    const courierWidths = Array.from({ length: 224 }, () => 600);
    const content = [
      perGlyphTm('iiii', 50, 700, 10, () => 0.6),
      perGlyphTm('WWWW', 120, 700, 10, () => 0.6),
      perGlyphTm('iiii WWWW', 50, 680, 10, () => 0.6),
    ].join('\n');
    const resSimple = await importPdfToCadDocument(simpleFontPdf('Courier', courierWidths, content), 'courier.pdf');
    const gotSimple = texts(resSimple.doc);
    for (const [label, len] of [['iiii', 4], ['WWWW', 4], ['iiii WWWW', 9]] as const) {
      const t = gotSimple.find((g) => g.text === label)!;
      expect(t, label).toBeDefined();
      const targetMm = len * 6 * PT_TO_MM;
      const drawnMm = len * CONSOLAS_H_PER_CHAR * t.height * (t.widthFactor ?? 1);
      expect(Math.abs(drawnMm / targetMm - 1), `${label} simple wf=${t.widthFactor}`).toBeLessThanOrEqual(0.02);
    }
    const tI = gotSimple.find((g) => g.text === 'iiii')!;
    const tW = gotSimple.find((g) => g.text === 'WWWW')!;
    expect(Math.abs((tI.widthFactor ?? 1) - (tW.widthFactor ?? 1))).toBeLessThan(0.02);

    // Type0 CourierNewPSMT
    const wMap = Object.fromEntries(Array.from('iW ').map((ch) => [ch, 600]));
    const resT0 = await importPdfToCadDocument(
      type0FontPdf('GHIJKL+CourierNewPSMT', wMap, [{ text: 'iiii', x: 50, y: 700, size: 10 }, { text: 'WWWW', x: 120, y: 700, size: 10 }]),
      'courier-t0.pdf',
    );
    const t0I = texts(resT0.doc).find((g) => g.text === 'iiii')!;
    const t0W = texts(resT0.doc).find((g) => g.text === 'WWWW')!;
    expect(Math.abs((t0I.widthFactor ?? 1) - (t0W.widthFactor ?? 1))).toBeLessThan(0.02);
    expect(Math.abs((4 * CONSOLAS_H_PER_CHAR * t0I.height * (t0I.widthFactor ?? 1)) / (24 * PT_TO_MM) - 1)).toBeLessThanOrEqual(0.02);
  });

  it('A1: Times (simple & Type0) keeps true width in Georgia instead of growing 15 % too wide', async () => {
    const timesWidths = Array.from({ length: 224 }, (_, i) => Math.round(timesW(String.fromCharCode(32 + i)) * 1000));
    const line = 'Illustration Mmm';
    const pdfWidthMm = Array.from(line).reduce((a, ch) => a + timesW(ch), 0) * 10 * PT_TO_MM;
    const res = await importPdfToCadDocument(
      simpleFontPdf('Times-Roman', timesWidths, perGlyphTm(line, 50, 700, 10, timesW)),
      'times.pdf',
    );
    const t = texts(res.doc).find((g) => g.text === line)!;
    expect(t).toBeDefined();
    // Georgia is ~7.2% wider than Times New Roman for "Illustration Mmm" (11.464 h vs 10.696 h), so wf must be ~0.933, NOT >1.04!
    expect(t.widthFactor ?? 1).toBeLessThan(0.96);
    expect(t.widthFactor ?? 1).toBeGreaterThan(0.90);
    // And Type0 TimesNewRomanPSMT matches
    const t0Map = Object.fromEntries(Array.from(line).map((ch) => [ch, Math.round(timesW(ch) * 1000)]));
    const resT0 = await importPdfToCadDocument(
      type0FontPdf('ABCDEF+TimesNewRomanPSMT', t0Map, [{ text: line, x: 50, y: 700, size: 10 }]),
      'times-t0.pdf',
    );
    const t0 = texts(resT0.doc).find((g) => g.text === line)!;
    expect(Math.abs((t0.widthFactor ?? 1) - (t.widthFactor ?? 1))).toBeLessThan(0.01);
    expect(pdfWidthMm).toBeCloseTo(24.98, 1);
  });

  it('A1: PDF export and DXF round-trip preserve serif and mono fonts and their widths', async () => {
    const courierWidths = Array.from({ length: 224 }, () => 600);
    const timesWidths = Array.from({ length: 224 }, (_, i) => Math.round(timesW(String.fromCharCode(32 + i)) * 1000));
    const cRes = await importPdfToCadDocument(simpleFontPdf('Courier', courierWidths, perGlyphTm('iiii WWWW', 50, 700, 10, () => 0.6)), 'c.pdf');
    const tRes = await importPdfToCadDocument(simpleFontPdf('Times-Roman', timesWidths, perGlyphTm('Illustration Mmm', 50, 680, 10, timesW)), 't.pdf');
    const doc = cRes.doc;
    doc.entities.push(...tRes.doc.entities);
    // DXF round-trip must preserve mono and serif via STYLE table + widthFactor
    const dxfStr = writeDxf(doc);
    const reopened = parseDxf(dxfStr, 'roundtrip.dxf');
    const styleOf = (e: { styleName?: string; fontFamily?: string }) =>
      e.fontFamily ?? reopened.textStyles?.find((s) => s.name.toLowerCase() === (e.styleName ?? '').toLowerCase())?.fontFamily ?? 'sans';
    const rMono = texts(reopened).find((e) => e.text === 'iiii WWWW') as Txt & { styleName?: string; fontFamily?: string };
    const rSerif = texts(reopened).find((e) => e.text === 'Illustration Mmm') as Txt & { styleName?: string; fontFamily?: string };
    expect(styleOf(rMono)).toBe('mono');
    expect(styleOf(rSerif)).toBe('serif');
    expect(rMono.widthFactor).toBeCloseTo(texts(cRes.doc)[0].widthFactor ?? 1, 2);
    expect(rSerif.widthFactor).toBeCloseTo(texts(tRes.doc)[0].widthFactor ?? 1, 2);
    // PDF export must actually use /Courier and /Times-Roman and keep the line widths!
    const layout = { ...doc.layouts[1], viewports: [], showTitleBlock: false, paperSize: 'A3' as const, orientation: 'landscape' as const, scale: 1 };
    const exportedPdf = exportDocumentToPdf(doc, layout);
    const pdfLatin1 = new TextDecoder('latin1').decode(exportedPdf);
    expect(pdfLatin1).toContain('/BaseFont /Courier');
    expect(pdfLatin1).toContain('/BaseFont /Times-Roman');
  });

  it('A2: loose ^, ~, ´ after a letter stay literal while accents drawn over a letter still compose', async () => {
    const helvWidths = Array.from({ length: 224 }, (_, i) => {
      const code = 32 + i;
      return code >= 0x80 && code <= 0x9f ? 556 : Math.round(regularEm(String.fromCharCode(code)) * 1000);
    });
    const content = [
      perGlyphTm('a^2 + n~5', 50, 700, 10, regularEm),
      perGlyphTm('Rene\u00b4s', 200, 700, 10, regularEm),
      // Loose ¨ drawn directly on top of a (same x) -> must still become ä
      'BT /F1 10 Tf 1 0 0 1 50 680 Tm (a) Tj 1 0 0 1 50 680 Tm (\\250) Tj ET',
    ].join('\n');
    const res = await importPdfToCadDocument(simpleFontPdf('ArialMT', helvWidths, content), 'accents.pdf');
    const got = texts(res.doc).map((t) => t.text).sort();
    expect(got).toEqual(['Rene´s', 'a^2 + n~5', 'ä']);
  });

  it('A3: vertical divider keeps close table cells apart, while underline, fraction bar and frame do not split text', async () => {
    const helvWidths = Array.from({ length: 224 }, (_, i) => {
      const code = 32 + i;
      return code >= 0x80 && code <= 0x9f ? 556 : Math.round(regularEm(String.fromCharCode(code)) * 1000);
    });
    const wOf = (s: string) => Array.from(s).reduce((a, ch) => a + regularEm(ch), 0) * 10;
    const eAntal = 52 + wOf('Antal');
    const eStaal = 52 + wOf('Stål');
    const eRev = 50 + wOf('Revision note');
    const content = [
      // Close table cells (4 pt = 0.4 em gap) with a vertical rule between them
      perGlyphTm('Antal', 52, 600, 10, regularEm),
      `0.5 w ${(eAntal + 2).toFixed(2)} 597 m ${(eAntal + 2).toFixed(2)} 610 l S`,
      perGlyphTm('4', eAntal + 4, 600, 10, regularEm),
      perGlyphTm('Stål', 52, 586, 10, regularEm),
      `0.5 w ${(eStaal + 2).toFixed(2)} 583 m ${(eStaal + 2).toFixed(2)} 596 l S`,
      perGlyphTm('S235', eStaal + 4, 586, 10, regularEm),
      // Box frame + underline around "Revision note" -> must NOT split!
      perGlyphTm('Revision note', 50, 540, 10, regularEm),
      `0.5 w 48 538.5 m ${(eRev + 2).toFixed(2)} 538.5 l S`,
      `0.5 w 48 537 ${(eRev - 46).toFixed(2)} 14 re S`,
      // Horizontal fraction bar between numerator and denominator -> must NOT split!
      perGlyphTm('a + b', 50, 500, 10, regularEm),
      '0.5 w 48 498 m 90 498 l S',
      perGlyphTm('c + d', 50, 486, 10, regularEm),
    ].join('\n');
    const res = await importPdfToCadDocument(simpleFontPdf('ArialMT', helvWidths, content), 'table.pdf');
    const got = texts(res.doc).map((t) => t.text).sort();
    expect(got).toEqual(['4', 'Antal', 'Revision note', 'S235', 'Stål', 'a + b', 'c + d']);
  });

  it('A4: Standard-14 PDF fonts without /Widths join identically to the same PDF with /Widths', async () => {
    const fonts: Array<[string, (ch: string) => number, number[]]> = [
      ['Helvetica', regularEm, Array.from({ length: 224 }, (_, i) => Math.round(regularEm(String.fromCharCode(32 + i)) * 1000))],
      ['Helvetica-Bold', boldEm, Array.from({ length: 224 }, (_, i) => Math.round(boldEm(String.fromCharCode(32 + i)) * 1000))],
      ['Helvetica-Oblique', regularEm, Array.from({ length: 224 }, (_, i) => Math.round(regularEm(String.fromCharCode(32 + i)) * 1000))],
      ['Helvetica-BoldOblique', boldEm, Array.from({ length: 224 }, (_, i) => Math.round(boldEm(String.fromCharCode(32 + i)) * 1000))],
      ['Times-Roman', (ch) => timesAdvanceEm(ch, false, false), Array.from({ length: 224 }, (_, i) => Math.round(timesAdvanceEm(String.fromCharCode(32 + i), false, false) * 1000))],
      ['Times-Bold', (ch) => timesAdvanceEm(ch, true, false), Array.from({ length: 224 }, (_, i) => Math.round(timesAdvanceEm(String.fromCharCode(32 + i), true, false) * 1000))],
      ['Times-Italic', (ch) => timesAdvanceEm(ch, false, true), Array.from({ length: 224 }, (_, i) => Math.round(timesAdvanceEm(String.fromCharCode(32 + i), false, true) * 1000))],
      ['Times-BoldItalic', (ch) => timesAdvanceEm(ch, true, true), Array.from({ length: 224 }, (_, i) => Math.round(timesAdvanceEm(String.fromCharCode(32 + i), true, true) * 1000))],
      ['Courier', () => 0.6, Array.from({ length: 224 }, () => 600)],
      ['Courier-Bold', () => 0.6, Array.from({ length: 224 }, () => 600)],
      ['Courier-Oblique', () => 0.6, Array.from({ length: 224 }, () => 600)],
      ['Courier-BoldOblique', () => 0.6, Array.from({ length: 224 }, () => 600)],
    ];
    for (const [name, emOf, widths] of fonts) {
      const content = [
        perGlyphTm('LIVING ROOM', 50, 700, 12, emOf),
        perGlyphTm('BEDROOM 1', 50, 680, 12, emOf),
        perGlyphTm('19.6 m2', 50, 660, 10, emOf),
      ].join('\n');
      const noW = await importPdfToCadDocument(simpleFontPdf(name, null, content), `${name}-now.pdf`);
      const withW = await importPdfToCadDocument(simpleFontPdf(name, widths, content), `${name}-w.pdf`);
      const gotNoW = texts(noW.doc).sort((a, b) => a.text.localeCompare(b.text));
      const gotWithW = texts(withW.doc).sort((a, b) => a.text.localeCompare(b.text));
      expect(gotNoW.map((t) => t.text), name).toEqual(['19.6 m2', 'BEDROOM 1', 'LIVING ROOM']);
      expect(gotNoW.map((t) => t.text), name).toEqual(gotWithW.map((t) => t.text));
      for (let i = 0; i < gotNoW.length; i++) {
        expect(gotNoW[i].height, `${name} height`).toBeCloseTo(gotWithW[i].height, 4);
        expect(gotNoW[i].widthFactor ?? 1, `${name} wf`).toBeCloseTo(gotWithW[i].widthFactor ?? 1, 3);
      }
    }
  });

  it('A3: 40 000 letters with 20 000 divider & horizontal lines stay fast (the work grows linearly with the rows)', () => {
    // A growth check, not a fixed time (tidsproever-belastning-01): the divider search works on the join's own index,
    // which no counter in the test can see, so it is timed, in this thread's CPU time, at 250 and 1000 rows (at
    // fewer rows a quadratic divider search is still hidden by the linear work).
    const table = (rows: number) => {
      const runs: PdfTextRun[] = [];
      const dividers: PdfDividerSegment[] = [];
      for (let r = 0; r < rows; r++) {
        const y = r * 2 * SIZE;
        runs.push(...letters('Antal 4 Stk Stål S235 EN 10025 12,5 3,0 7', 0, y));
        // 10 vertical cell rules + 10 horizontal rules per row = 20 000 segments at 1000 rows
        for (let c = 0; c < 10; c++) {
          const vx = 50 + c * 25;
          dividers.push({ page: 0, p1: { x: vx, y: y - 0.5 }, p2: { x: vx, y: y + SIZE * 1.1 } });
          dividers.push({ page: 0, p1: { x: 0, y: y - 0.4 - c * 0.01 }, p2: { x: 300, y: y - 0.4 - c * 0.01 } });
        }
      }
      return { runs, dividers };
    };
    expectGrowth({
      label: 'pdf text join with table dividers',
      sizes: [250, 1000],
      prepare: table,
      measure: ({ runs, dividers }) => joinPdfTextRuns(runs, dividers),
      // More than 30 of the 40 letters of a row are joined (more than 30 000 at 1000 rows).
      check: (res, rows) => expect(res.pieces).toBeGreaterThan(30 * rows),
    });
  });
});
