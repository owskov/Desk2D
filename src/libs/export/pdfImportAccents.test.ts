import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import type { CadDocument, CadEntity } from '@core/types';
import { exportDocumentToPdf } from './pdfExporter';
import { importPdfToCadDocument } from './pdfImporter';
import { helveticaAdvanceEm } from './pdfUnicodeAndImages';

// pdf-import-accenter-01: Desk2D draws the accents of Polish, Czech, Hungarian and Turkish letters as strokes.
// A PDF from Desk2D must come back as one text per line, without those strokes as loose lines.

const base = { layer: '0', color: '#ffffff', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };
const frame: CadEntity = {
  ...base, id: 'frame', type: 'polyline', lineweight: 0.25, closed: true,
  vertices: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 200 }, { x: 0, y: 200 }],
} as CadEntity;

type Imported = CadDocument;
type Txt = { text: string; height: number; rotation: number; widthFactor?: number; bold?: boolean; position: { x: number; y: number } };

async function plot(entities: CadEntity[], layers: string[] = []): Promise<Imported> {
  const doc = createBlankDocument('Accents', 'mm');
  for (const name of layers) doc.layers.push({ ...doc.layers[0], name });
  doc.entities = [frame, ...entities];
  const layout = { ...doc.layouts[1], viewports: [], showTitleBlock: false, paperSize: 'A3' as const, orientation: 'landscape' as const, scale: 1 };
  return (await importPdfToCadDocument(exportDocumentToPdf(doc, layout), 'accents.pdf')).doc;
}

const texts = (doc: Imported) => doc.entities.filter((e) => e.type === 'text') as unknown as Txt[];
const shapes = (doc: Imported) => doc.entities.filter((e) => e.type !== 'text');
const points = (e: CadEntity): Array<{ x: number; y: number }> => {
  const any = e as unknown as { p1?: { x: number; y: number }; p2?: { x: number; y: number }; vertices?: Array<{ x: number; y: number }>; center?: { x: number; y: number } };
  return [any.p1, any.p2, any.center, ...(any.vertices ?? [])].filter((p): p is { x: number; y: number } => Boolean(p));
};
/** The drawing frame's lower-left corner on the paper (not the sheet border): every drawing point maps to corner + point (1:1). */
const corner = (doc: Imported) => {
  for (const e of shapes(doc)) {
    const pts = points(e);
    if (pts.length < 4) continue;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    if (Math.abs(Math.max(...xs) - Math.min(...xs) - 300) < 0.1 && Math.abs(Math.max(...ys) - Math.min(...ys) - 200) < 0.1) return { x: Math.min(...xs), y: Math.min(...ys) };
  }
  throw new Error('drawing frame not found');
};
/** Every non-text object as a sorted, rounded description, to compare two imports. */
const geometry = (doc: Imported) =>
  shapes(doc)
    .map((e) => `${e.type}:${points(e).map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}`)
    .sort();
/** The same text with only base letters (no accent strokes in the PDF). */
const plain = (s: string) => s.replace(/Ł/g, 'L').replace(/ł/g, 'l').replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const textEntity = (text: string, extra: Record<string, unknown> = {}): CadEntity =>
  ({ ...base, id: 't', type: 'text', position: { x: 20, y: 50 }, text, height: 5, rotation: 0, align: 'left', ...extra }) as CadEntity;

const LINES = [
  'Zażółć gęślą jaźń',
  'ZAŻÓŁĆ GĘŚLĄ JAŹŃ',
  'Příliš žluťoučký kůň úpěl ďábelské ódy',
  'PŘÍLIŠ ŽLUŤOUČKÝ KŮŇ',
  'Árvíztűrő tükörfúrógép ŐŰ',
  'Kırmızı İstanbul Şişli ağ ĞŞ',
  'ĄąĆćĘęŁłŃńŚśŹźŻż ČčĎďĚěŇňŘřŤťŮů ŐőŰű ĞğİıŞş',
  'ÆØÅæøåÄÖÜäöüß ÀÂÇÈÉÊËÎÏÔÙÛŸŒàâçèéêëîïôùûÿœ ÑñÁÍÓÚáíóúÃÕãõÌÒìò',
  'ą  ę ł',
];

describe('PDF import · accents from a Desk2D PDF come back as one text (pdf-import-accenter-01)', () => {
  const variants: Array<[string, Record<string, unknown>, number]> = [
    ['horizontal', {}, 0],
    ['rotated 30°', { rotation: Math.PI / 6 }, 30],
    ['oblique 15°', { obliqueDeg: 15 }, 0],
    ['width factor 0.7', { widthFactor: 0.7 }, 0],
    ['bold', { bold: true }, 0],
  ];
  for (const [name, extra, deg] of variants) {
    it.each(LINES)(`TEXT ${name}: "%s" returns as one text at the same height and place, no loose strokes`, async (line) => {
      const doc = await plot([textEntity(line, extra)]);
      const got = texts(doc);
      expect(got.map((t) => t.text)).toEqual([line]);
      const [t] = got;
      expect(Math.abs(t.height - 5)).toBeLessThanOrEqual(0.05);
      const c = corner(doc);
      expect(Math.hypot(t.position.x - (c.x + 20), t.position.y - (c.y + 50))).toBeLessThanOrEqual(0.05);
      expect(Math.abs((t.rotation * 180) / Math.PI - deg)).toBeLessThanOrEqual(0.1);
      if (extra.widthFactor) expect(Math.abs((t.widthFactor ?? 1) - 0.7)).toBeLessThanOrEqual(0.01);
      expect(Boolean(t.bold)).toBe(Boolean(extra.bold));
      expect(geometry(doc)).toEqual(geometry(await plot([textEntity(plain(line), extra)])));
    });
  }

  it('a sign drawn as strokes and the number after it are one text (⌀0.1)', async () => {
    const doc = await plot([textEntity('⌀0.1 ± 0,05 ąę')]);
    expect(texts(doc).map((t) => t.text)).toEqual(['⌀0.1 ± 0,05 ąę']);
  });

  it.each([
    ['horizontal', 0],
    ['rotated 30°', Math.PI / 6],
  ])('MTEXT %s: one text per line, each line starting where the same MTEXT without accents starts', async (_name, rotation) => {
    const value = ['Zażółć gęślą jaźń', 'ŻÓŁW Ů ŐŰ ĄĘ', 'Kırmızı ağ Şişli'];
    const mtext = (text: string) =>
      ({ ...base, id: 'm', type: 'mtext', position: { x: 20, y: 80 }, text, height: 5, width: 180, lineSpacing: 1.35, rotation }) as CadEntity;
    const doc = await plot([mtext(value.join('\\P'))]);
    const ref = await plot([mtext(value.map(plain).join('\\P'))]);
    const got = texts(doc);
    expect(got.map((t) => t.text)).toEqual(value);
    const refTexts = texts(ref);
    expect(refTexts.map((t) => t.text)).toEqual(value.map(plain));
    got.forEach((t, i) => {
      expect(Math.abs(t.height - 5)).toBeLessThanOrEqual(0.05);
      expect(Math.hypot(t.position.x - refTexts[i].position.x, t.position.y - refTexts[i].position.y)).toBeLessThanOrEqual(0.05);
    });
    expect(geometry(doc)).toEqual(geometry(ref));
  });
});

describe('PDF import · real geometry close to accented text stays (pdf-import-accenter-01)', () => {
  const sameGeometryAsPlain = async (accented: CadEntity[], plainEntities: CadEntity[], layers: string[] = []) => {
    const doc = await plot(accented, layers);
    expect(geometry(doc)).toEqual(geometry(await plot(plainEntities, layers)));
    return doc;
  };
  const line = (id: string, x1: number, y1: number, x2: number, y2: number): CadEntity =>
    ({ ...base, id, type: 'line', lineweight: 0.25, p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;

  it('dimension arrows next to the text "Długość 50"', async () => {
    const dim = (textOverride: string) =>
      ({ ...base, id: 'd', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 20, y: 20 }, p2: { x: 120, y: 20 }, textPos: { x: 70, y: 40 }, textOverride }) as CadEntity;
    const doc = await sameGeometryAsPlain([dim('Długość 50')], [dim('Dlugosc 50')]);
    expect(texts(doc).map((t) => t.text)).toEqual(['Długość 50']);
    expect(shapes(doc).length).toBeGreaterThan(3);
  });

  it('a 3 mm underline 0.5 mm below "ą"', async () => {
    const doc = await sameGeometryAsPlain([textEntity('Mąka'), line('u', 23, 49.5, 26, 49.5)], [textEntity('Maka'), line('u', 23, 49.5, 26, 49.5)]);
    expect(texts(doc).map((t) => t.text)).toEqual(['Mąka']);
    const c = corner(doc);
    expect(geometry(doc)).toContain(`line:${(c.x + 23).toFixed(2)},${(c.y + 49.5).toFixed(2)} ${(c.x + 26).toFixed(2)},${(c.y + 49.5).toFixed(2)}`);
  });

  it('a fraction bar between "ł" and "ś"', async () => {
    const frac = (top: string, bottom: string) => [
      textEntity(top, { id: 'a', position: { x: 40, y: 55 } }),
      line('bar', 39.5, 54, 42.5, 54),
      textEntity(bottom, { id: 'b', position: { x: 40, y: 48 } }),
    ];
    const doc = await sameGeometryAsPlain(frac('ł', 'ś'), frac('l', 's'));
    expect(texts(doc).map((t) => t.text)).toEqual(['ł', 'ś']);
  });

  it('a notch in a laser plate on layer CUT right next to "Ł"', async () => {
    const plate: CadEntity = {
      ...base, id: 'plate', type: 'polyline', layer: 'CUT', lineweight: 0.25, closed: true,
      vertices: [{ x: 18, y: 45 }, { x: 60, y: 45 }, { x: 60, y: 62 }, { x: 22, y: 62 }, { x: 22, y: 60 }, { x: 20, y: 60 }, { x: 20, y: 62 }, { x: 18, y: 62 }],
    } as CadEntity;
    const doc = await sameGeometryAsPlain([plate, textEntity('Łoś', { layer: 'CUT' })], [plate, textEntity('Los', { layer: 'CUT' })], ['CUT']);
    expect(texts(doc).map((t) => t.text)).toEqual(['Łoś']);
  });
});

// One-page PDFs written by hand. /F1 is the standard Helvetica without /Widths, as Desk2D writes it.
const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
function page(content: string, fontDict = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'): Uint8Array {
  const bodies: Array<string | Uint8Array> = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 300] >>',
    '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    ascii(content),
    fontDict,
  ];
  const chunks: Uint8Array[] = [ascii('%PDF-1.6\n')];
  bodies.forEach((body, i) => {
    if (typeof body === 'string') chunks.push(ascii(`${i + 1} 0 obj\n${body}\nendobj\n`));
    else chunks.push(ascii(`${i + 1} 0 obj\n<< /Length ${body.length} >>\nstream\n`), body, ascii('\nendstream\nendobj\n'));
  });
  chunks.push(ascii('trailer\n<< /Root 1 0 R >>\n%%EOF\n'));
  const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}
const utf16 = (text: string) => '<FEFF' + Array.from(text, (c) => c.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()).join('') + '>';
const importPage = async (content: string, fontDict?: string) => (await importPdfToCadDocument(page(content, fontDict), 'hand.pdf')).doc;

describe('PDF import · Desk2D\'s accent pattern, kept when in doubt (pdf-import-accenter-01)', () => {
  // "Gdą": "Gd" then "a" with /ActualText "ą", and after ET the strokes in the text's own em space (20 pt Helvetica at 50,50).
  const gda = (overlay: string) =>
    `BT /F1 20 Tf 1 0 0 1 50 50 Tm (Gd) Tj /Span << /ActualText ${utf16('ą')} >> BDC (a) Tj EMC ET q [] 0 d 1 J 1 j 20 0 0 20 50 50 cm 0.064 w ${overlay} S Q`;
  const aStart = helveticaAdvanceEm('Gd');
  const ogonek = `${(aStart + 0.434).toFixed(3)} 0 m ${(aStart + 0.389).toFixed(3)} -0.12 l ${(aStart + 0.478).toFixed(3)} -0.16 l`;

  it('the ogonek of the accented letter is part of the letter: one text, no stroke', async () => {
    const doc = await importPage(gda(ogonek));
    expect(texts(doc).map((t) => t.text)).toEqual(['Gdą']);
    expect(shapes(doc)).toHaveLength(0);
  });

  it('a stroke outside the accented letter stays', async () => {
    expect(shapes(await importPage(gda('0.1 -0.3 m 0.5 -0.3 l')))).toHaveLength(1);
  });

  it('one stroke inside and one outside: both stay', async () => {
    expect(shapes(await importPage(gda(`${ogonek} 0.1 -0.3 m 0.5 -0.3 l`))).length).toBeGreaterThanOrEqual(1);
    const doc = await importPage(gda(`${ogonek} 0.1 -0.3 m 0.5 -0.3 l`));
    expect(geometry(doc).length).toBe(geometry(await importPage(`BT /F1 20 Tf 1 0 0 1 50 50 Tm (Gd) Tj ET q [] 0 d 1 J 1 j 20 0 0 20 50 50 cm 0.064 w ${ogonek} 0.1 -0.3 m 0.5 -0.3 l S Q`)).length);
  });

  it('a curve instead of straight strokes stays', async () => {
    const curve = `${(aStart + 0.3).toFixed(3)} 0 m ${(aStart + 0.32).toFixed(3)} -0.1 ${(aStart + 0.4).toFixed(3)} -0.12 ${(aStart + 0.45).toFixed(3)} -0.15 c`;
    expect(shapes(await importPage(gda(curve))).length).toBeGreaterThan(0);
  });

  it('a stroke drawn in another place than the text stays', async () => {
    const doc = await importPage(
      `BT /F1 20 Tf 1 0 0 1 50 50 Tm (Gd) Tj /Span << /ActualText ${utf16('ą')} >> BDC (a) Tj EMC ET q [] 0 d 1 J 1 j 20 0 0 20 150 50 cm 0.064 w ${ogonek} S Q`,
    );
    expect(shapes(doc).length).toBeGreaterThan(0);
  });
});

describe('PDF import · foreign PDFs are unchanged (pdf-import-accenter-01)', () => {
  const widths = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 126 /Widths [${Array(95).fill(500).join(' ')}] >>`;

  it('/ActualText per letter equal to the visible letter: each Tj stays its own text', async () => {
    const doc = await importPage(`BT /F1 12 Tf 60 70 Td /Span << /ActualText ${utf16('A')} >> BDC (A) Tj EMC /Span << /ActualText ${utf16('B')} >> BDC (B) Tj EMC ET`);
    expect(texts(doc).map((t) => t.text)).toEqual(['A', 'B']);
  });

  it('/ActualText per word: two texts', async () => {
    const doc = await importPage(
      `/Span << /ActualText ${utf16('Hello')} >> BDC BT /F1 12 Tf 60 70 Td (Hello) Tj ET EMC /Span << /ActualText ${utf16('World')} >> BDC BT /F1 12 Tf 100 70 Td (World) Tj ET EMC`,
    );
    expect(texts(doc).map((t) => t.text)).toEqual(['Hello', 'World']);
  });

  it('a font with its own /Widths and per-letter /ActualText: the pieces and the stroke after ET stay as before', async () => {
    const doc = await importPage(
      `BT /F1 12 Tf 1 0 0 1 60 70 Tm (Gd) Tj /Span << /ActualText ${utf16('ą')} >> BDC (a) Tj EMC (nsk) Tj ET q 12 0 0 12 60 70 cm 0.064 w 1.4 0 m 1.35 -0.12 l S Q`,
      widths,
    );
    expect(texts(doc).map((t) => t.text)).toEqual(['Gd', 'ą', 'nsk']);
    expect(shapes(doc)).toHaveLength(1);
  });

  it('two Tj without accents separated by a column gap in one BT: two texts', async () => {
    expect(texts(await importPage('BT /F1 12 Tf 60 70 Td (AB) Tj 40 0 Td (CD) Tj ET')).map((t) => t.text)).toEqual(['AB', 'CD']);
  });
});

describe('PDF import · accented pieces never join columns, cells or other heights (pdf-import-accenter-01)', () => {
  it('two columns on the same baseline stay two texts', async () => {
    const doc = await plot([textEntity('Zażółć', { id: 'a', position: { x: 10, y: 50 } }), textEntity('gęślą', { id: 'b', position: { x: 110, y: 50 } })]);
    expect(texts(doc).map((t) => t.text)).toEqual(['Zażółć', 'gęślą']);
  });

  it('table cells stay one text each', async () => {
    const table = { ...base, id: 'tab', type: 'table', position: { x: 10, y: 90 }, rows: 1, cols: 2, colWidths: [40, 40], rowHeights: [10], cells: [['Łódź', 'Kraków']], textHeight: 5 } as CadEntity;
    const got = texts(await plot([table])).map((t) => t.text);
    expect(got).toContain('Łódź');
    expect(got).toContain('Kraków');
  });

  it('texts of different heights set end to end stay apart', async () => {
    const x2 = 10 + helveticaAdvanceEm('Gdan') * 5 * 1.15;
    const doc = await plot([textEntity('Gdań', { id: 'a', position: { x: 10, y: 50 } }), textEntity('sk', { id: 'b', position: { x: x2, y: 50 }, height: 3 })]);
    const got = texts(doc);
    expect(got.map((t) => t.text)).toEqual(['Gdań', 'sk']);
    expect(got.map((t) => Math.round(t.height * 100) / 100)).toEqual([5, 3]);
  });
});
