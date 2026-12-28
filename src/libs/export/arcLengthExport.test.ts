import { describe, expect, it } from 'vitest';
import {
  ARC_SYMBOL_ADVANCE_EM,
  ARC_SYMBOL_ARC_EM,
  ARC_SYMBOL_STROKE_EM,
  ARIAL_CAP_EM,
  computeDimensionGeometry,
  createBlankDocument,
  documentBBox,
  HELVETICA_CAP_EM,
  makeBaseProps,
  TEXT_LINE_PITCH,
  type CadDocument,
  type DimensionEntity,
} from '@core/index';
import { polarPoint, arcSweepCCW, bboxExpand, bboxSize } from '@geom/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000WithReport } from '@dwg/r2000Writer';
import { writeDwg } from '@dwg/writer';
import { serializeDrawingDwg } from './drawingDwg';
import { exportDocumentToPdf } from './pdfExporter';
import { exportDocumentToSvg } from './svgExporter';

const center = { x: -25, y: -10 };
const rad = Math.PI / 180;
const at = (angle: number, radius = 80) => polarPoint(center, radius, angle * rad);

function drawing(start: number, breaks: DimensionEntity['breaks'] = [], textOverride = 'TYP\n<>') {
  const doc = createBlankDocument();
  // Explicit 10 mm / 6 mm fixture style matching the exact expected coordinates in this geometry test.
  doc.dimStyle = { ...doc.dimStyle, textHeight: 10, arrowSize: 6, extOffset: 3, extExtend: 4 };
  doc.dimStyles = [{ ...doc.dimStyle }];
  doc.entities = [
    { ...makeBaseProps(doc), type: 'arc', center, radius: 60, startAngle: start * rad, endAngle: (start + 90) * rad },
    { ...makeBaseProps(doc), type: 'dimension', dimType: 'arcLength', p1: center, p2: at(start, 60),
      p3: at(start + 90, 60), textPos: at(start + 45), breaks, textOverride },
  ];
  return doc;
}

describe('DIMARC SVG', () => {
  function frame(svg: string) {
    const [left, top, width, height] = svg.match(/viewBox="([^"]+)"/)![1].split(' ').map(Number);
    return { left, top, width, height };
  }

  it.each([false, true])('interrupts only the arc at the symbol, manual gap %s', broken => {
    const doc = drawing(0, broken ? [at(20)] : []);
    const original = structuredClone(doc.entities);
    const svg = exportDocumentToSvg(doc);
    expect(doc.entities).toEqual(original);
    expect(svg).toContain('<g aria-label="⌒94.25">');
    expect(svg).toMatch(/text-anchor="middle">TYP<\/text>/);
    expect(svg).toMatch(/>94\.25<\/text>/);
    expect(svg).not.toMatch(/>[^<]*⌒[^<]*</);
    expect(svg.match(/data-glyph="arc-length"/g)).toHaveLength(1);
    expect(svg.match(/<polygon /g)).toHaveLength(2);
    const xy = computeDimensionGeometry(doc.entities[1] as DimensionEntity, doc).textPoint;
    const paths = [...svg.matchAll(/<path d="(M [^"]+)"(?![^>]*data-glyph)/g)].slice(1);
    const lines = [...svg.matchAll(/<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/g)]
      .map(m => m.slice(1).map(Number));
    for (const [, path] of paths) {
      const points = [...path.matchAll(/([ML]) ([-\d.]+) ([-\d.]+)/g)];
      points.forEach(([, op, x, y], i) => {
        if (op === 'L') lines.push([+points[i - 1][2], +points[i - 1][3], +x, +y]);
      });
    }
    expect(lines.length).toBeGreaterThan(12);
    expect(lines.some(([x, y]) => x === 55 && y === 10)).toBe(true);
    expect(lines.some(([, , x, y]) => x === -25 && y === -70)).toBe(true);
    for (const [x, y, u, v] of lines) {
      // Sample actual exported chords in SVG coordinates, including their end caps.
      for (let i = 0; i <= 32; i++) {
        const dx = x + (u - x) * i / 32 - xy.x, dy = y + (v - y) * i / 32 + xy.y;
        if (Math.abs(dx) < 18) expect(dy < -9 || dy > 2).toBe(true);
      }
    }
  });

  it.each([false, true])('fits the upper row at 45 degrees at true scale, manual gap %s', broken => {
    const doc = drawing(45, broken ? [at(65)] : []);
    const svg = exportDocumentToSvg(doc);
    const { top, width, height } = frame(svg);
    expect(svg).toMatch(/<text x="-25" y="-93.1667"[^>]*text-anchor="middle">TYP<\/text>/);
    expect(svg).toMatch(/<g aria-label="⌒94.25"><path d="M [-\d.]+ -7[\d.]+ A [\d.]+ [\d.]+ 0 0 1 [^"]+"[^>]*data-glyph="arc-length"\/><text x="[-\d.]+" y="-76.5"[^>]*>94\.25<\/text><\/g>/);
    // The frame holds the 10 mm capitals of the upper row (5/3 × height above the value row).
    expect(top).toBeLessThan(-93.1667 - 10);
    expect(svg).toContain('width="' + width + 'mm" height="' + height + 'mm"');
    const fixed = exportDocumentToSvg(doc, { viewportBBox: { minX: -90, minY: -10, maxX: 40, maxY: 90 } });
    expect(frame(fixed)).toEqual({ left: -90, top: -90, width: 130, height: 100 });
  });

  it.each([0, 45, 90, 135, 180, 225, 270, 315])('draws ⌒ as a true circular arc left of the number, clear of the arc, at %i degrees', start => {
    const doc = drawing(start, [], '<>');
    const svg = exportDocumentToSvg(doc);
    // No font is asked for U+2312, so no viewer can show an empty box.
    expect(svg).not.toMatch(/>[^<]*⌒[^<]*</);
    const row = svg.match(/<g aria-label="⌒94.25"><path d="M ([-\d.]+) ([-\d.]+) A ([\d.]+) ([\d.]+) 0 0 1 ([-\d.]+) ([-\d.]+)"[^>]*stroke-width="([\d.]+)"[^>]*\/><text x="([-\d.]+)" y="([-\d.]+)"[^>]*font-size="([\d.]+)"[^>]*>94\.25<\/text><\/g>/)!;
    expect(row).not.toBeNull();
    const [x0, y0, rx, ry, x1, y1, stroke, textX, baseY, em] = row.slice(1).map(Number);
    const p = computeDimensionGeometry(doc.entities[1] as DimensionEntity, doc).textPoint;
    // Font size whose capitals are the 10 mm text height in Arial, the first font of the SVG.
    expect(em).toBeCloseTo(10 / ARIAL_CAP_EM, 3);
    expect(stroke).toBeCloseTo(ARC_SYMBOL_STROKE_EM * em, 3);
    expect(rx).toBeCloseTo(ARC_SYMBOL_ARC_EM.radius * em, 3);
    expect(ry).toBeCloseTo(ARC_SYMBOL_ARC_EM.radius * em, 3);
    expect(-baseY).toBeCloseTo(p.y, 3);
    expect(y0).toBeCloseTo(y1, 6);
    expect(-y0 - p.y).toBeCloseTo(ARC_SYMBOL_ARC_EM.cy * em, 3);
    expect(x0).toBeLessThan(x1);
    expect(x1).toBeLessThan(textX);
    // Row centred on the text point: ARC_SYMBOL_ADVANCE_EM symbol + Helvetica advance of 94.25.
    const width = (ARC_SYMBOL_ADVANCE_EM + 2.502) * em;
    expect(textX - ARC_SYMBOL_ADVANCE_EM * em).toBeCloseTo(p.x - width / 2, 2);
    const ink = { minX: p.x - width / 2, maxX: p.x + width / 2, minY: p.y - 0.25 * em, maxY: p.y + 0.75 * em };
    const arcPath = [...svg.matchAll(/<path d="(M [^"]+)"(?![^>]*data-glyph)/g)][1][1];
    const pts = [...arcPath.matchAll(/([ML]) ([-\d.]+) ([-\d.]+)/g)].map(m => ({ op: m[1], x: +m[2], y: -m[3] }));
    expect(pts.length).toBeGreaterThan(10);
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].op !== 'L') continue;
      for (let k = 0; k <= 32; k++) {
        const x = pts[i - 1].x + (pts[i].x - pts[i - 1].x) * k / 32;
        const y = pts[i - 1].y + (pts[i].y - pts[i - 1].y) * k / 32;
        expect(x > ink.minX && x < ink.maxX && y > ink.minY && y < ink.maxY).toBe(false);
      }
    }
  });

  it('fits wrapped rows and wide text without changing unrelated strokes', () => {
    const doc = drawing(45, [], 'TYP A B C D E <>');
    doc.dimStyle.multilineWrapWidth = 35;
    const svg = exportDocumentToSvg(doc);
    const rows = [...svg.matchAll(/<text x="[^"]+" y="([^"]+)"/g)];
    expect(rows.length).toBeGreaterThan(2);
    expect(frame(svg).top).toBeLessThan(+rows[0][1] - 10);
    const wide = exportDocumentToSvg(drawing(45, [], 'W'.repeat(20) + '\n<>'));
    expect(frame(wide).width).toBeGreaterThan(20 * 11);
    const model = (s: string) => s.match(/<path [^>]+>/)![0];
    const bounds = documentBBox(doc);
    const { width, height } = bboxSize(bounds);
    const viewportBBox = bboxExpand(bounds, Math.max(width, height) * 0.05);
    expect(model(svg)).toBe(model(exportDocumentToSvg(doc, { viewportBBox })));
  });

  it('keeps the original upper arc intact when clear and the manual gap separate', () => {
    const plain = exportDocumentToSvg(drawing(45, [], '<>'));
    const multi = exportDocumentToSvg(drawing(45));
    const paths = (svg: string) => svg.match(/<path [^>]+>/g);
    expect(paths(multi)).toEqual(paths(plain));
    expect(paths(multi)?.[1].match(/ L /g)).toHaveLength(24);
    const broken = exportDocumentToSvg(drawing(0, [at(20)]));
    const lines = [...broken.matchAll(/<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/g)]
      .map(m => m.slice(1).map(Number)).slice(0, -2);
    const gaps = lines.slice(1).map(([x, y], i) => Math.hypot(lines[i][2] - x, lines[i][3] - y))
      .filter(length => length > 0.001);
    // Label now sits completely clear of the arc, so only the manual break gap appears!
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toBeCloseTo(4.5, 2);
  });

  it('does not expand a fixed viewport or paint a background to hide the stroke', () => {
    const doc = drawing(0);
    const svg = exportDocumentToSvg(doc, {
      viewportBBox: { minX: 0, minY: 0, maxX: 50, maxY: 50 }, background: false,
    });
    expect(frame(svg)).toEqual({ left: 0, top: -50, width: 50, height: 50 });
    expect(svg).not.toMatch(/<rect|<mask|<clipPath/);
    expect(svg).toContain('⌒94.25');
  });
});

const read = {
  DXF: async (doc: CadDocument) => parseDxf(writeDxf(doc)),
  DWG: async (doc: CadDocument) => (await parseDwg(serializeDrawingDwg(doc).bytes)).doc,
  AC1004: async (doc: CadDocument) => (await parseDwg(writeDwg(doc))).doc,
};
const arcs = (doc: CadDocument) => doc.entities.filter(e => e.type === 'arc').filter(e => e.radius === 80);

it.each(['arrow', 'dot', 'archtick'] as const)('R2000 reports the dimension, not its generated %s ticks', tickStyle => {
  const doc = drawing(0, [at(20)]);
  doc.dimStyle.tickStyle = tickStyle;
  expect(writeDwgR2000WithReport(doc).simplified).toEqual({ arcLengthDimension: 1 });
  doc.entities.push({
    ...makeBaseProps(doc), type: 'hatch', pattern: 'SOLID', angle: 0, scale: 1,
    loops: [[{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 5 }]],
  });
  expect(writeDwgR2000WithReport(doc).simplified).toEqual({ arcLengthDimension: 1, hatch: 1 });
});

for (const [format, roundTrip] of Object.entries(read)) {
  const label = format === 'AC1004' ? 'ARC 94.25' : '⌒94.25';
  describe('DIMARC ' + format, () => {
    it.each([0, 45])('preserves circular pieces, gap, ends and both rows at %i degrees', async start => {
      const doc = drawing(start, [at(start + 20)]);
      const expectedTextPos = computeDimensionGeometry(doc.entities[1] as DimensionEntity, doc).textPoint;
      const original = structuredClone(doc.entities);
      const result = await roundTrip(doc);
      expect(doc.entities).toEqual(original);
      expect(result.entities.filter(e => e.type === 'arc' && e.radius === 60)).toHaveLength(1);
      const pieces = arcs(result);
      // Label sits strictly clear of the arc in DXF/DWG (2 pieces for manual break); AC1004's longer ASCII "ARC " prefix may also clip cleanly.
      expect(pieces).toHaveLength(format === 'AC1004' && start === 0 ? 3 : 2);
      expect(pieces[0].startAngle).toBeCloseTo(start * rad, 8);
      expect(pieces[0].endAngle).toBeCloseTo((start + 20) * rad - 2.25 / 80, 8);
      expect(pieces[1].startAngle).toBeCloseTo((start + 20) * rad + 2.25 / 80, 8);
      expect(pieces.at(-1)!.endAngle).toBeCloseTo((start + 90) * rad, 8);
      const rows = result.entities.filter(e => e.type === 'text');
      expect(rows.map(t => t.text)).toEqual(['TYP', label]);
      expect(rows[0].position.y - rows[1].position.y).toBeCloseTo(10 * TEXT_LINE_PITCH, 8);
      expect(rows[1].position.x).toBeCloseTo(expectedTextPos.x, 8);
      expect(rows[1].position.y).toBeCloseTo(expectedTextPos.y, 8);
    });

    it('does not cut a clear arc', async () => {
      const doc = drawing(45, [], '<>');
      const result = await roundTrip(doc);
      expect(arcs(result)).toHaveLength(1);
      expect(arcSweepCCW(arcs(result)[0].startAngle, arcs(result)[0].endAngle)).toBeCloseTo(Math.PI / 2);
      expect(result.entities.filter(e => e.type === 'text').map(t => t.text)).toEqual([label]);
    });

    it('exports the reopened label to SVG with ⌒ as a stroke, never as a font glyph', async () => {
      const result = await roundTrip(drawing(45, [], '<>'));
      const svg = exportDocumentToSvg(result);
      const texts = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]);
      expect(texts.join('')).not.toContain('⌒');
      const glyphs = svg.match(/data-glyph="arc-length"/g) ?? [];
      expect(glyphs).toHaveLength(label.includes('⌒') ? 1 : 0);
      if (label.includes('⌒')) {
        expect(svg).toContain(`aria-label="${label}"`);
        expect(texts).toContain('94.25');
      }
    });

    it('merges repeated gaps and trims both ends across zero without changing the sweep direction', async () => {
      // Narrow override keeps the label off the arc, isolating the manual gaps.
      const pieces = arcs(await roundTrip(drawing(315, [at(315), at(0), at(0), at(45)], '1')));
      expect(pieces).toHaveLength(2);
      expect(arcSweepCCW(pieces[0].startAngle, pieces[0].endAngle) * 80).toBeCloseTo(20 * Math.PI - 4.5, 6);
      expect(arcSweepCCW(pieces[1].startAngle, pieces[1].endAngle) * 80).toBeCloseTo(20 * Math.PI - 4.5, 6);
    });

    it('preserves a manual break across zero while keeping the label clear of the arc', async () => {
      const plain = arcs(await roundTrip(drawing(315)));
      const broken = arcs(await roundTrip(drawing(315, [at(0)])));
      if (format === 'AC1004') {
        expect(broken.map(a => [a.startAngle, a.endAngle])).toEqual(plain.map(a => [a.startAngle, a.endAngle]));
      } else {
        // Plain arc stays one unbroken piece because the label clears the arc; manual break at 0° splits it cleanly into 2.
        expect(plain).toHaveLength(1);
        expect(broken).toHaveLength(2);
      }
      expect(broken[0].endAngle).toBeGreaterThan(315 * rad);
      expect(broken[1].startAngle).toBeLessThan(45 * rad);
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
      const result = await roundTrip(doc);
      // DWG keeps the copy with its clip (blok-beskaering-01): a cut file holds only what the clip leaves visible.
      const kept = result.entities.find(e => e.type === 'insert');
      if (kept?.type === 'insert') expect(kept.clipPolygon).toHaveLength(4);
      const parts = arcs(kept ? parseDxf(writeDxf(result)) : result);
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
      expect(rows[0].position.y - rows[1].position.y).toBeCloseTo(5 * TEXT_LINE_PITCH, 8);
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
    // Rows 5/3 × the capital height apart (Helvetica capitals are 0.718 em).
    expect(typ.y - value.y).toBeCloseTo(TEXT_LINE_PITCH * typ.em * HELVETICA_CAP_EM, 2);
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

it.each([0, 45, 90, 135, 180].flatMap(start => [[start, false], [start, true]] as const))(
  'PDF draws ⌒ as vector strokes and leaves symbol and number clear at %i degrees, with manual gap %s', (start, broken) => {
  const doc = drawing(start, broken ? [at(start + 20)] : []);
  const pdf = new TextDecoder().decode(exportDocumentToPdf(doc, { ...doc.layouts[0], showTitleBlock: false }));
  expect(pdf).toContain('(94.25) Tj');
  expect(pdf).toContain('(TYP) Tj');
  // The symbol is a stroked vector glyph tagged with its Unicode text, never a font character.
  expect(pdf).not.toMatch(/<[0-9A-F]*2312[0-9A-F]*> Tj|\(\u2312\)/);
  const symbol = pdf.split('\n').find(l => l.includes('/ActualText <FEFF2312>'))!;
  expect(symbol).toMatch(/ S\b|\bS$/);
  const [em, x, y] = symbol.match(/([\d.]+) 0 0 [\d.]+ ([\d.]+) ([\d.]+) cm/)!.slice(1).map(Number);
  // Only the dimension strokes, excluding the R60 object and the two extension lines.
  const strokes = pdf.split('\n').filter(l => /^[-\d.]+ [-\d.]+ m .* l S$/.test(l)).slice(1, -2);
  expect(strokes.length).toBeGreaterThan(0);
  for (const stroke of strokes) {
    const points = [...stroke.matchAll(/([-\d.]+) ([-\d.]+) [ml]/g)].map(m => m.slice(1).map(Number));
    for (let i = 1; i < points.length; i++) {
      const [a, b] = points[i - 1], [c, d] = points[i];
      // The label spans ARC_SYMBOL_ADVANCE_EM for the arc and 2.502 em for Helvetica 94.25.
      const clear = Math.max(a, c) < x || Math.min(a, c) > x + (ARC_SYMBOL_ADVANCE_EM + 2.502) * em ||
        Math.max(b, d) < y - 0.2 * em || Math.min(b, d) > y + 2.05 * em;
      expect(clear).toBe(true);
    }
  }
});
