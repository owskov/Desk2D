import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/types';
import { CJK_PDF_FACE_EM, HELVETICA_CAP_EM } from '@core/textMetrics';
import { importPdfToCadDocument, PT_TO_MM } from './pdfImporter';
import { joinPdfTextRuns, type PdfTextRun } from './pdfTextJoin';
import { helveticaAdvanceEm } from './pdfUnicodeAndImages';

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
    const page = (lines: number) => {
      const out: PdfTextRun[] = [];
      for (let i = 0; i < lines; i++) out.push(...letters('Revision note  Date 11/10/2017', 0, i * 2 * SIZE));
      return out;
    };
    const time = (runs: PdfTextRun[]) => {
      const t0 = performance.now();
      joinPdfTextRuns(runs);
      return performance.now() - t0;
    };
    time(page(200));
    const small = Math.min(time(page(500)), time(page(500)));
    const large = Math.min(time(page(4000)), time(page(4000)));
    // 8 × the pieces (100 000 glyphs) may take at most about 8 × log-factor the time, never quadratic (64 ×).
    expect(large / Math.max(small, 0.5)).toBeLessThan(20);
  });
});
