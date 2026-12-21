import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type DimensionEntity } from '@core/index';
import { polarPoint, arcSweepCCW } from '@geom/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000WithReport } from '@dwg/r2000Writer';
import { writeDwg } from '@dwg/writer';
import { serializeDrawingDwg } from './drawingDwg';
import { exportDocumentToPdf } from './pdfExporter';

const center = { x: -25, y: -10 };
const rad = Math.PI / 180;
const at = (angle: number, radius = 80) => polarPoint(center, radius, angle * rad);

function drawing(start: number, breaks: DimensionEntity['breaks'] = [], textOverride = 'TYP\n<>') {
  const doc = createBlankDocument();
  doc.entities = [
    { ...makeBaseProps(doc), type: 'arc', center, radius: 60, startAngle: start * rad, endAngle: (start + 90) * rad },
    { ...makeBaseProps(doc), type: 'dimension', dimType: 'arcLength', p1: center, p2: at(start, 60),
      p3: at(start + 90, 60), textPos: at(start + 45), breaks, textOverride },
  ];
  return doc;
}

const read = {
  DXF: async (doc: CadDocument) => parseDxf(writeDxf(doc)),
  DWG: async (doc: CadDocument) => (await parseDwg(serializeDrawingDwg(doc).bytes)).doc,
  AC1004: async (doc: CadDocument) => (await parseDwg(writeDwg(doc))).doc,
};
const arcs = (doc: CadDocument) => doc.entities.filter(e => e.type === 'arc').filter(e => e.radius === 80);

it.each(['arrow', 'dot', 'archtick'] as const)('R2000 reports the dimension, not its generated %s ticks', tickStyle => {
  const doc = drawing(0, [at(20)]);
  doc.dimStyle.tickStyle = tickStyle;
  expect(writeDwgR2000WithReport(doc).simplified).toEqual({ dimension: 1 });
  doc.entities.push({
    ...makeBaseProps(doc), type: 'hatch', pattern: 'SOLID', angle: 0, scale: 1,
    loops: [[{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 5 }]],
  });
  expect(writeDwgR2000WithReport(doc).simplified).toEqual({ dimension: 1, hatch: 1 });
});

for (const [format, roundTrip] of Object.entries(read)) {
  const label = format === 'AC1004' ? 'ARC 94.25' : '⌒94.25';
  describe('DIMARC ' + format, () => {
    it.each([0, 45])('preserves circular pieces, gap, ends and both rows at %i degrees', async start => {
      const doc = drawing(start, [at(start + 20)]);
      const original = structuredClone(doc.entities);
      const result = await roundTrip(doc);
      expect(doc.entities).toEqual(original);
      expect(result.entities.filter(e => e.type === 'arc' && e.radius === 60)).toHaveLength(1);
      const pieces = arcs(result);
      expect(pieces).toHaveLength(start === 0 ? 3 : 2);
      expect(pieces[0].startAngle).toBeCloseTo(start * rad, 8);
      expect(pieces[0].endAngle).toBeCloseTo((start + 20) * rad - 2.25 / 80, 8);
      expect(pieces[1].startAngle).toBeCloseTo((start + 20) * rad + 2.25 / 80, 8);
      expect(pieces.at(-1)!.endAngle).toBeCloseTo((start + 90) * rad, 8);
      const rows = result.entities.filter(e => e.type === 'text');
      expect(rows.map(t => t.text)).toEqual(['TYP', label]);
      expect(rows[0].position.y - rows[1].position.y).toBeCloseTo(12, 8);
      expect(rows[1].position.x).toBeCloseTo(at(start + 45, 86.5).x, 8);
      expect(rows[1].position.y).toBeCloseTo(at(start + 45, 86.5).y, 8);
    });

    it('does not cut a clear arc', async () => {
      const doc = drawing(45, [], '<>');
      const result = await roundTrip(doc);
      expect(arcs(result)).toHaveLength(1);
      expect(arcSweepCCW(arcs(result)[0].startAngle, arcs(result)[0].endAngle)).toBeCloseTo(Math.PI / 2);
      expect(result.entities.filter(e => e.type === 'text').map(t => t.text)).toEqual([label]);
    });

    it('merges repeated gaps and trims both ends across zero without changing the sweep direction', async () => {
      // Narrow override keeps the label off the arc, isolating the manual gaps.
      const pieces = arcs(await roundTrip(drawing(315, [at(315), at(0), at(0), at(45)], '1')));
      expect(pieces).toHaveLength(2);
      expect(arcSweepCCW(pieces[0].startAngle, pieces[0].endAngle) * 80).toBeCloseTo(20 * Math.PI - 4.5, 6);
      expect(arcSweepCCW(pieces[1].startAngle, pieces[1].endAngle) * 80).toBeCloseTo(20 * Math.PI - 4.5, 6);
    });

    it('keeps the union when the label straddles zero and covers a manual break', async () => {
      const plain = arcs(await roundTrip(drawing(315)));
      const broken = arcs(await roundTrip(drawing(315, [at(0)])));
      expect(plain).toHaveLength(2);
      expect(broken.map(a => [a.startAngle, a.endAngle])).toEqual(plain.map(a => [a.startAngle, a.endAngle]));
      expect(plain[0].endAngle).toBeGreaterThan(315 * rad);
      expect(plain[1].startAngle).toBeLessThan(45 * rad);
    });

    it('cuts the marked extension only', async () => {
      const doc = await roundTrip(drawing(45, [at(45, 70)]));
      expect(arcs(doc)).toHaveLength(1);
      const lines = doc.entities.filter(e => e.type === 'line');
      expect(lines).toHaveLength(3);
      expect(Math.hypot(lines[0].p2.x - lines[1].p1.x, lines[0].p2.y - lines[1].p1.y)).toBeCloseTo(4.5, 6);
    });

    it('applies a block clip after the dimension break', async () => {
      const doc = drawing(45, [at(65)]);
      doc.blocks.A = { name: 'A', basePoint: { x: 0, y: 0 }, entities: [doc.entities[1]] };
      doc.entities = [{ ...makeBaseProps(doc), type: 'insert', blockName: 'A',
        position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1,
        clipPolygon: [{ x: -90, y: -1 }, { x: 50, y: -1 }, { x: 50, y: 66 }, { x: -90, y: 66 }] }];
      const parts = arcs(await roundTrip(doc));
      expect(parts).toHaveLength(3);
      expect(parts[0].endAngle).toBeCloseTo(65 * rad - 2.25 / 80, 8);
      expect(parts[1].startAngle).toBeCloseTo(65 * rad + 2.25 / 80, 8);
      expect(center.y + 80 * Math.sin(parts[1].endAngle)).toBeCloseTo(66, 6);
      expect(center.y + 80 * Math.sin(parts[2].startAngle)).toBeCloseTo(66, 6);
    });

    it('uses the dimension scale for automatic wrapping and overlapping manual gaps', async () => {
      const doc = drawing(45, [at(65), at(66)], 'TYP <>');
      doc.dimStyle.multilineWrapWidth = 40;
      const dim = doc.entities[1] as DimensionEntity;
      dim.dimScale = 0.5;
      const result = await roundTrip(doc);
      const pieces = arcs(result);
      expect(pieces).toHaveLength(2);
      expect(pieces[0].endAngle).toBeCloseTo(65 * rad - 1.125 / 80, 8);
      expect(pieces[1].startAngle).toBeCloseTo(66 * rad + 1.125 / 80, 8);
      const rows = result.entities.filter(e => e.type === 'text');
      expect(rows.map(t => t.text)).toEqual(['TYP', label]);
      expect(rows[0].position.y - rows[1].position.y).toBeCloseTo(6, 8);
    });
  });
}

describe('DIMARC PDF sheet fit', () => {
  function plot(doc: CadDocument, scale = 0) {
    const bytes = exportDocumentToPdf(doc, { ...doc.layouts[0], scale, showTitleBlock: false });
    const pdf = new TextDecoder().decode(bytes);
    const [, left, bottom, width, height] = pdf.match(/([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re W n/)!.map(Number);
    const rows = [...pdf.matchAll(/F1 ([\d.]+) Tf 1 0 0 1 ([-\d.]+) ([-\d.]+) Tm \(([^)]+)\) Tj/g)]
      .map(([, em, x, y, label]) => ({ em: +em, x: +x, y: +y, label }));
    const strokes = pdf.split('\n').filter(l => /^[-\d.]+ [-\d.]+ m .* l S$/.test(l));
    return { rows, strokes, left, bottom, top: bottom + height, right: left + width };
  }

  it.each([false, true])('fits the painted top row without changing scale, manual break %s', broken => {
    const breaks = broken ? [at(65)] : [];
    const one = plot(drawing(45, breaks, '<>'));
    const { rows, top, bottom } = plot(drawing(45, breaks));
    expect(rows.map(r => r.label)).toEqual(['TYP', '94.25']);
    const [typ, value] = rows;
    expect(typ.em).toBe(one.rows[0].em);
    expect(value.x).toBe(one.rows[0].x);
    expect(typ.y - value.y).toBeCloseTo(1.2 * typ.em / 1.15, 2);
    expect(typ.y + 0.8 * typ.em).toBeLessThan(top);
    expect(value.y - 0.25 * value.em).toBeGreaterThan(bottom);
  });

  it('includes all wrapped rows and the horizontal extent of a wide annotation', () => {
    const doc = drawing(45, [], 'TYP A B C D E <>');
    doc.dimStyle.multilineWrapWidth = 35;
    const { rows, top } = plot(doc);
    expect(rows.length).toBeGreaterThan(2);
    expect(rows[0].y + 0.8 * rows[0].em).toBeLessThan(top);
    const wide = plot(drawing(0, [], 'WWWWWWWWWWWWWWWW\n<>'));
    const first = wide.rows[0];
    expect(first.x).toBeGreaterThan(wide.left);
    expect(first.x + 16 * 0.944 * first.em).toBeLessThan(wide.right);
  });

  it.each([true, false])('keeps the opposite edge visible with another entity first %s', first => {
    const doc = drawing(45);
    const line = { ...makeBaseProps(doc), type: 'line' as const, p1: center, p2: { x: 25, y: center.y } };
    if (first) doc.entities.unshift(line);
    else doc.entities.push(line);
    const { rows, strokes, top, bottom } = plot(doc);
    const segment = first ? strokes[0] : strokes.at(-1)!;
    const [, y, , , endY] = segment.split(' ').map(Number);
    expect(y).toBe(endY);
    expect(y).toBeGreaterThan(bottom + 1);
    expect(rows[0].y + 0.8 * rows[0].em).toBeLessThan(top);
  });

  it('respects explicit plot scales and the original frame and center', () => {
    const one = plot(drawing(45, [], '<>'), 2);
    const two = plot(drawing(45), 2);
    expect({ ...two, rows: two.rows.slice(1) }).toEqual(one);
  });
});

it.each([false, true])('PDF leaves the full symbol and number clear, with manual gap %s', broken => {
  const doc = drawing(0, broken ? [at(20)] : []);
  const pdf = new TextDecoder().decode(exportDocumentToPdf(doc, { ...doc.layouts[0], showTitleBlock: false }));
  expect(pdf).toContain('(94.25) Tj');
  expect(pdf).toContain('(TYP) Tj');
  const symbol = pdf.split('\n').find(l => l.includes('/ActualText <FEFF2312>'))!;
  const [em, x, y] = symbol.match(/([\d.]+) 0 0 [\d.]+ ([\d.]+) ([\d.]+) cm/)!.slice(1).map(Number);
  // Only the dimension strokes, excluding the R60 object and the two extension lines.
  const strokes = pdf.split('\n').filter(l => /^[-\d.]+ [-\d.]+ m .* l S$/.test(l)).slice(1, -2);
  expect(strokes.length).toBeGreaterThan(1);
  for (const stroke of strokes) {
    const points = [...stroke.matchAll(/([-\d.]+) ([-\d.]+) [ml]/g)].map(m => m.slice(1).map(Number));
    for (let i = 1; i < points.length; i++) {
      const [a, b] = points[i - 1], [c, d] = points[i];
      // The label spans 0.68 em for the arc and 2.502 em for Helvetica 94.25.
      const clear = Math.max(a, c) < x || Math.min(a, c) > x + 3.182 * em ||
        Math.max(b, d) < y - 0.2 * em || Math.min(b, d) > y + 2.05 * em;
      expect(clear).toBe(true);
    }
  }
});
