import { describe, expect, it } from 'vitest';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from './projectIO';
import { importPdfToCadDocument, PT_TO_MM } from './pdfImporter';

// Original synthetic PDF operators, in points. The page tree supplies the inherited boxes.
const crop = '/CropBox [108 0 252 180]';
const across = '36 90 m 324 90 l S';
function page(ops: string, extra = crop, media = '0 0 360 180', userUnit = 1) {
  return new TextEncoder().encode(`%PDF-1.6
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [${media}] ${extra} >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /UserUnit ${userUnit} /Resources << >> /Contents 4 0 R >>
endobj
4 0 obj
<< /Length ${ops.length} >>
stream
${ops}
endstream
endobj
trailer
<< /Root 1 0 R >>
%%EOF`);
}

// Read the actual LINE group pairs independently of the DXF reader.
function rawLines(text: string) {
  const rows = text.trim().split(/\r?\n/).map(s => s.trim());
  const lines: number[][] = [];
  for (let i = 0; i < rows.length; i += 2) {
    if (rows[i] !== '0' || rows[i + 1] !== 'LINE') continue;
    const tags = new Map<string, number>();
    for (let j = i + 2; j < rows.length && rows[j] !== '0'; j += 2) tags.set(rows[j], Number(rows[j + 1]));
    lines.push(['10', '20', '11', '21'].map(k => tags.get(k)!));
  }
  return lines;
}

async function check(pdf: Uint8Array, expectedPt: number[][]) {
  const { doc } = await importPdfToCadDocument(pdf);
  const f2d = serializeProject(doc);
  const dxf = writeDxf(doc);
  const coords = (drawing: typeof doc) => drawing.entities.map(e => {
    if (e.type !== 'line') throw Error(`Unexpected ${e.type}`);
    return [e.p1.x, e.p1.y, e.p2.x, e.p2.y];
  });
  const expected = expectedPt.map(line => line.map(n => expect.closeTo(n * PT_TO_MM, 6)));
  expect(coords(doc)).toEqual(expected);
  expect(coords(JSON.parse(f2d).document)).toEqual(expected);
  expect(coords(deserializeProject(f2d))).toEqual(expected);
  expect(rawLines(dxf)).toEqual(expected);
  expect(coords(parseDxf(dxf))).toEqual(expected);
}

describe('PDF page clipping through F2D and DXF', () => {
  it('keeps only the visible 50.8 mm and discards wholly hidden lines', async () => {
    await check(page(`${across} 0 60 m 72 60 l S 260 30 m 300 30 l S`), [[0, 90, 144, 90]]);
  });

  it.each(['', '/CropBox [0 0 360 180]'])('preserves a full page %s', async extra => {
    await check(page(across, extra), [[36, 90, 324, 90]]);
  });

  it.each(['', '/CropBox [0 0 360 180]', '/CropBox [-36 -36 396 216]'])(
    'clips to the physical sheet with no narrower crop %s', async extra => {
      // Five inches across, a hidden half-inch line and a visible control of the same length.
      await check(page('-36 90 m 396 90 l S 378 36 m 414 36 l S 36 18 m 72 18 l S', extra),
        [[0, 90, 360, 90], [36, 18, 72, 18]]);
    });

  it.each([
    [0, [0, 72, 288, 72]], [90, [72, 288, 72, 0]],
    [180, [288, 144, 0, 144]], [270, [144, 0, 144, 288]],
  ] as const)('uses the shifted MediaBox and UserUnit before rotation %i', async (angle, line) => {
    // (-72, 36) to (72, 144), 2 pt per unit. The second line lies just above the sheet.
    await check(page('-90 72 m 90 72 l S 0 145 m 60 145 l S', `/Rotate ${angle}`, '-72 36 72 144', 2), [[...line]]);
  });

  it('restores the paper edge after Q, preserving an edge line and excluding a nearby outside line', async () => {
    await check(page('q 36 0 72 180 re W n -36 90 m 396 90 l S Q -36 180 m 396 180 l S 0 180.001 m 360 180.001 l S', ''),
      [[36, 90, 108, 90], [0, 180, 360, 180]]);
  });

  it('respects a triangular mask even when its bounds equal the whole page', async () => {
    await check(page('0 0 m 360 0 l 0 180 l h W n 36 90 m 324 90 l S', ''), [[36, 90, 180, 90]]);
  });

  it.each([
    [0, [0, 36, 144, 36]], [90, [36, 144, 36, 0]],
    [180, [144, 72, 0, 72]], [270, [72, 0, 72, 144]],
  ] as const)('handles shifted, reversed boxes at %i degrees', async (angle, line) => {
    await check(page('0 60 m 360 60 l S', `/CropBox [216 132 72 24] /Rotate ${angle}`), [[...line]]);
  });

  it('intersects the crop with the media and clips diagonals in both axes', async () => {
    await check(page('-72 -72 m 216 216 l S', '/CropBox [-36 -36 144 108]'), [[0, 0, 108, 108]]);
  });

  it('keeps all four boundary strokes and ignores corner contact', async () => {
    await check(page('0 0 m 360 0 l S 360 180 m 0 180 l S 108 -10 m 108 190 l S 252 0 m 252 180 l S 72 36 m 144 -36 l S'),
      [[0, 0, 144, 0], [144, 180, 0, 180], [0, 0, 0, 180], [144, 0, 144, 180]]);
  });

  it.each(['W', 'W*'])('intersects %s with the page, restoring only the saved clip', async op => {
    await check(page(`q 72 0 144 180 re ${op} n ${across} Q 36 36 m 324 36 l S 144 0 180 180 re ${op} n 36 120 m 324 120 l S`),
      [[0, 90, 108, 90], [0, 36, 144, 36], [36, 120, 144, 120]]);
  });

  it('respects a narrow inset even when it nearly matches the page', async () => {
    await check(page(`109 0 142 180 re W n ${across}`), [[1, 90, 143, 90]]);
  });

  it('does not connect separate visible spans along the page edge', async () => {
    await check(page('144 36 m 288 36 l 288 144 l 144 144 l S'), [[36, 36, 144, 36], [144, 144, 36, 144]]);
  });

  it('retains a short visible part of a long line', async () => {
    await check(page('-100000 90 m 108.01 90 l S'), [[0, 90, 0.01, 90]]);
  });

  it('does not drop the tail after the mask sampling budget', async () => {
    const zigzag = Array.from({ length: 2100 }, (_, i) => `${110 + i / 20} ${90 + i % 2} l`).join(' ');
    const { doc } = await importPdfToCadDocument(page(`36 90 m ${zigzag} 320 90 l S`));
    const e = doc.entities[0];
    expect(e.type).toBe('polyline');
    if (e.type !== 'polyline') return;
    expect(e.vertices).toHaveLength(2102);
    expect(e.vertices.at(-1)?.x).toBeCloseTo(50.8, 7);
    expect(e.closed).toBe(false);
  });

  it('keeps a native curve tangent to the edge', async () => {
    const { doc } = await importPdfToCadDocument(page('108 90 m 108 70.11775 124.11775 54 144 54 c S'));
    expect(doc.entities.map(e => e.type)).toEqual(['arc']);
  });

  it.each(['400 0 500 180', '108 0 108 180', '1 2 3'])('rejects an unusable crop [%s]', async box => {
    await expect(importPdfToCadDocument(page(across, `/CropBox [${box}]`))).rejects.toThrow(/CropBox/);
  });

  it('restores a cropped page after a disjoint mask and never strokes the crop rectangle', async () => {
    await check(page(`q 0 0 36 180 re W n ${across} Q 0 -18 360 216 re S ${across}`), [[0, 90, 144, 90]]);
  });

  it('rejects over-budget clipped strokes instead of silently cutting them short', async () => {
    const ops = '108 90 m ' + '120 91 l 121 90 l '.repeat(5100) + '300 90 l S';
    await expect(importPdfToCadDocument(page(ops))).rejects.toThrow(/clipping vertex limit/);
  });

  it('applies page offsets, content transforms and drawing scale once', async () => {
    const { doc } = await importPdfToCadDocument(page('2 0 0 2 36 18 cm 0 36 m 144 36 l S'),
      'synthetic.pdf', { pages: [1, 1], scaleFactor: 10 });
    expect(doc.entities.map(e => e.type === 'line' && [e.p1.x, e.p2.x])).toEqual([
      [expect.closeTo(0), expect.closeTo(508)], [expect.closeTo(558.8), expect.closeTo(1066.8)],
    ]);
  });
});
