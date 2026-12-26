import { describe, expect, it } from 'vitest';
import { dist, type Point2D } from '@geom/index';
import {
  computeDimensionGeometry,
  computeDimensionTextPos,
  createBlankDocument,
  createJoggedRadiusDim,
  dimensionLinePieces,
  estimateTextWidth,
  joggedDimensionSegments,
  makeBaseProps,
  resolveDimStyle,
  TEXT_ASCENT,
  type CadDocument,
  type ComputedDimension,
  type DimensionEntity,
} from '@core/index';
import { handleCommandPoint, startCommand, type ActiveCommandState } from '../../engine/commandRunner';
import { repairDimensionVertexRefs, syncAssociativeDimensions, syncAssociativeHatches } from '../parametric/associative';
import { parseDxf } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { parseDwg } from '../dwg/reader';
import { writeDwgR2000WithReport } from '../dwg/r2000Writer';
import { exportDocumentToSvg } from '../export/svgExporter';

// maal-hjaelpebue-02 F1: a radius, diameter or jogged radius whose line would run through its value breaks
// around the value with the style's text gap (DIMGAP, 0.25 text heights), on screen and in every output.
// The value, its place and the links stay as they are.

const DIMGAP = 0.25;

function commit(prev: CadDocument, next: CadDocument): CadDocument {
  return syncAssociativeHatches(syncAssociativeDimensions(repairDimensionVertexRefs(prev, next)), prev);
}

function addCurveDim(doc: CadDocument, cmd: 'DIMRADIUS' | 'DIMDIAMETER', pick: Point2D, at: Point2D, px: number): CadDocument {
  let st = startCommand(cmd, doc, new Set()).nextState!;
  st = handleCommandPoint(st, pick, doc, px).nextState!;
  return commit(doc, handleCommandPoint(st, at, doc, px).docPatch!(doc));
}

function stretchBy(doc: CadDocument, c1: Point2D, c2: Point2D, base: Point2D, to: Point2D, px: number): CadDocument {
  let st: ActiveCommandState | null = startCommand('STRETCH', doc, new Set()).nextState!;
  st = handleCommandPoint(st!, c1, doc, px).nextState!;
  st = handleCommandPoint(st!, c2, doc, px).nextState!;
  st = handleCommandPoint(st!, base, doc, px).nextState!;
  return commit(doc, handleCommandPoint(st!, to, doc, px).docPatch!(doc));
}

/** The User Test plate: REC 0,0 – 200,100, FILLET R15 on all four corners (one closed polyline). */
function plate(units: 'mm' | 'in', k: number): CadDocument {
  const doc = createBlankDocument(`plate-${units}`, units);
  const t = Math.tan(Math.PI / 8);
  const V = (x: number, y: number, bulge?: number) => (bulge ? { x: x * k, y: y * k, bulge } : { x: x * k, y: y * k });
  doc.entities = [{
    ...makeBaseProps(doc), id: 'plate', type: 'polyline', closed: true,
    vertices: [V(15, 0), V(185, 0, t), V(200, 15), V(200, 85, t), V(185, 100), V(15, 100, t), V(0, 85), V(0, 15, t)],
  }];
  return doc;
}

const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');

interface Box { minX: number; minY: number; maxX: number; maxY: number }

/** The value's letters: one row, centred on its text point, from the baseline up to the capitals. */
function letters(g: ComputedDimension, th: number): Box {
  const base = computeDimensionTextPos(g, th);
  const half = estimateTextWidth(g.label, th) / 2;
  return { minX: base.x - half, maxX: base.x + half, minY: base.y, maxY: base.y + th * TEXT_ASCENT };
}

const grow = (b: Box, d: number): Box => ({ minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d });

/** Liang–Barsky: does segment a–b run into the open box? */
function entersBox(a: Point2D, b: Point2D, box: Box): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - box.minX], [dx, box.maxX - a.x], [-dy, a.y - box.minY], [dy, box.maxY - a.y]] as const) {
    if (Math.abs(p) < 1e-15) {
      if (q <= 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 >= t1) return false;
  }
  return t1 - t0 > 1e-9;
}

/** Distance from a point to a box (0 inside). */
function boxDistance(p: Point2D, b: Box): number {
  const dx = Math.max(b.minX - p.x, 0, p.x - b.maxX);
  const dy = Math.max(b.minY - p.y, 0, p.y - b.maxY);
  return Math.hypot(dx, dy);
}

/** Every straight stroke a radius or diameter draws: its line pieces and its leader. */
function straightStrokes(g: ComputedDimension): Array<[Point2D, Point2D]> {
  return [...dimensionLinePieces(g), ...(g.ext1Start && g.ext1End ? [[g.ext1Start, g.ext1End] as [Point2D, Point2D]] : [])];
}

/** The tester's steps: R on the bottom-right corner (value right of it), Ø on the top-left (value left), two stretches. */
function stretchedPlate(units: 'mm' | 'in', k: number) {
  const px = 0.05 * k;
  const P = (x: number, y: number): Point2D => ({ x: x * k, y: y * k });
  let doc = plate(units, k);
  doc = addCurveDim(doc, 'DIMRADIUS', P(185 + 15 * Math.SQRT1_2, 15 - 15 * Math.SQRT1_2), P(225, 8), px);
  doc = addCurveDim(doc, 'DIMDIAMETER', P(15 - 15 * Math.SQRT1_2, 85 + 15 * Math.SQRT1_2), P(-25, 92), px);
  const before = doc;
  doc = stretchBy(doc, P(180, -10), P(210, 110), P(200, 50), P(240, 50), px);
  doc = stretchBy(doc, P(-10, -10), P(20, 110), P(0, 50), P(-30, 50), px);
  expect(dims(doc)[0].textPos.x).toBeCloseTo(265 * k, 8);
  expect(dims(doc)[1].textPos.x).toBeCloseTo(-55 * k, 8);
  // Place the values back over the lines deliberately to exercise DIMGAP. STRETCH itself
  // now keeps the original clearance between each value and the translated corner.
  dims(doc).forEach((d, i) => { d.textPos = dims(before)[i].textPos; });
  return { before, after: doc };
}

describe('a radius or diameter line that would run through its value breaks around it (maal-hjaelpebue-02 F1)', () => {
  for (const { units, k } of [{ units: 'mm' as const, k: 1 }, { units: 'in' as const, k: 1 / 25.4 }]) {
    it(`the line stops DIMGAP short of a value placed over it (${units})`, () => {
      const { before, after } = stretchedPlate(units, k);
      const [radB, diaB] = dims(before);
      const [rad, dia] = dims(after);
      // The value, its place and its links stay as they were.
      expect(rad.textPos).toEqual(radB.textPos);
      expect(dia.textPos).toEqual(diaB.textPos);
      expect(rad.assocRef1).toEqual(radB.assocRef1);
      expect(dia.assocRef1).toEqual(diaB.assocRef1);
      for (const d of [rad, dia]) {
        const g = computeDimensionGeometry(d, after, true);
        expect(g.label).toBe(d.dimType === 'radius' ? (units === 'mm' ? 'R15.00' : 'R0.591') : (units === 'mm' ? 'Ø30.00' : 'Ø1.181'));
        const th = resolveDimStyle(d, after).textHeight * (d.dimScale ?? 1);
        const box = letters(g, th);
        // Before the fix the line ran straight through the digits.
        expect(entersBox(g.dimLineStart, g.dimLineEnd, box)).toBe(true);
        const strokes = straightStrokes(g);
        for (const [a, b] of strokes) expect(entersBox(a, b, grow(box, th * DIMGAP - 1e-9 * th))).toBe(false);
        // It is broken, not removed: the ends of the line are still drawn, and the cuts sit DIMGAP from the letters.
        const touches = (p: Point2D) => strokes.some(([a, b]) => dist(a, p) < 1e-9 * th || dist(b, p) < 1e-9 * th);
        for (const end of [g.dimLineStart, g.dimLineEnd]) if (boxDistance(end, box) > th * DIMGAP) expect(touches(end)).toBe(true);
        const cuts = strokes.flat().filter((p) => dist(p, g.dimLineStart) > 1e-9 * th && dist(p, g.dimLineEnd) > 1e-9 * th);
        expect(cuts.length).toBeGreaterThan(0);
        for (const p of cuts) expect(boxDistance(p, box)).toBeCloseTo(th * DIMGAP, 9);
      }
    });
  }

  it('a value clear of its line keeps exactly the same strokes as before', () => {
    const { before } = stretchedPlate('mm', 1);
    for (const d of dims(before)) {
      const g = computeDimensionGeometry(d, before, true);
      expect(g.dimLineHidden).toBeUndefined();
      expect(g.extraLines).toBeUndefined();
    }
  });

  it('SVG, DXF and DWG draw the same broken line; the reopened dimension keeps its value and place', async () => {
    const { after } = stretchedPlate('mm', 1);
    const shown = dims(after).map((d) => computeDimensionGeometry(d, after, true));
    const boxes = dims(after).map((d, i) => grow(letters(shown[i], resolveDimStyle(d, after).textHeight), 2.5 * DIMGAP - 1e-6));

    // SVG: no line of the dimension's colour crosses a value.
    const svg = exportDocumentToSvg(after);
    const lines = [...svg.matchAll(/<line x1="([-\d.e]+)" y1="([-\d.e]+)" x2="([-\d.e]+)" y2="([-\d.e]+)"/g)]
      .map((m) => [{ x: +m[1], y: -m[2] }, { x: +m[3], y: -m[4] }] as [Point2D, Point2D]);
    expect(lines.length).toBeGreaterThan(0);
    for (const [a, b] of lines) for (const box of boxes) expect(entersBox(a, b, box)).toBe(false);

    // DXF: the dimension blocks (*D) other programs show hold the broken line, not one through the value.
    const dxf = writeDxf(after);
    const blocks = dxf.split(/\n0\r?\nBLOCK\r?\n/).slice(1).filter((s) => /\n2\r?\n\*D\d+\r?\n/.test(s)).map((s) => s.split(/\n0\r?\nENDBLK\r?\n/)[0]);
    expect(blocks).toHaveLength(2);
    // As many lines as the screen draws: the pieces of the dimension line and its leader.
    const lineCounts = blocks.map((block) => block.split(/\n0\r?\nLINE\r?\n/).length - 1).sort();
    expect(lineCounts).toEqual(shown.map((g) => straightStrokes(g).length).sort());
    for (const block of blocks) {
      const recs = block.split(/\n0\r?\nLINE\r?\n/).slice(1);
      expect(recs.length).toBeGreaterThan(0);
      for (const rec of recs) {
        const v = (code: number) => Number(new RegExp(`\\n\\s*${code}\\r?\\n([^\\r\\n]+)`).exec(`\n${rec}`)![1]);
        const a = { x: v(10), y: v(20) };
        const b = { x: v(11), y: v(21) };
        for (const box of boxes) expect(entersBox(a, b, box)).toBe(false);
      }
    }
    const back = parseDxf(dxf, 'plate.dxf');
    dims(back).forEach((d, i) => {
      const g = computeDimensionGeometry(d, back, true);
      expect(g.label).toBe(shown[i].label);
      expect(dist(g.textPoint, shown[i].textPoint)).toBeLessThan(1e-9);
      expect(dimensionLinePieces(g)).toHaveLength(dimensionLinePieces(shown[i]).length);
    });

    const dwg = (await parseDwg(writeDwgR2000WithReport(after).bytes, 'plate.dwg')).doc;
    dims(dwg).forEach((d, i) => {
      const g = computeDimensionGeometry(d, dwg, true);
      expect(g.label).toBe(shown[i].label);
      expect(dimensionLinePieces(g)).toHaveLength(dimensionLinePieces(shown[i]).length);
    });
  });

  it('costs no noticeable time: thousands of broken lines against the same dimensions with their value clear', () => {
    const { after } = stretchedPlate('mm', 1);
    const rad = dims(after)[0];
    // 3000 radii whose line breaks around the value, against the same 3000 with the value clear outside the arc,
    // measured in the same run.
    const many = (at: Point2D) => Array.from({ length: 3000 }, (_, i) => ({ ...rad, id: `r${i}`, textPos: at }));
    const broken = many(rad.textPos);
    const clear = many({ x: 260, y: 40 });
    expect(computeDimensionGeometry(broken[0], after, true).dimLineHidden).toBe(true);
    expect(computeDimensionGeometry(clear[0], after, true).dimLineHidden).toBeUndefined();
    const time = (list: DimensionEntity[]) => {
      const t = performance.now();
      for (const d of list) computeDimensionGeometry(d, after, true);
      return performance.now() - t;
    };
    time(broken);
    time(clear);
    let best = Infinity;
    for (let i = 0; i < 3; i++) best = Math.min(best, time(broken) / Math.max(1e-3, time(clear)));
    expect(best).toBeLessThan(1.25);
  });

  it('a jogged radius with its value on the jog breaks with the same DIMGAP', () => {
    const doc = createBlankDocument('jog', 'mm');
    doc.entities.push({ ...makeBaseProps(doc), id: 'arc', type: 'arc', center: { x: 90, y: -310 }, radius: 420, startAngle: Math.atan2(410, 90), endAngle: Math.atan2(410, -90) });
    // The value right on the jogged line between the rim and the override centre.
    const dim = createJoggedRadiusDim(doc, { x: 90, y: -310 }, { x: 90, y: 110 }, { x: 75, y: 70 }, { x: 86, y: 90 });
    const g = computeDimensionGeometry(dim, doc, true);
    const th = resolveDimStyle(dim, doc).textHeight;
    const box = letters(g, th);
    const segs = joggedDimensionSegments(dim, g, doc);
    for (const [a, b] of segs) expect(entersBox(a, b, grow(box, th * DIMGAP - 1e-9))).toBe(false);
    const cuts = segs.flat().filter((p) => !g.jogPath!.some((q) => dist(p, q) < 1e-9));
    expect(cuts.length).toBeGreaterThan(0);
    for (const p of cuts) expect(boxDistance(p, box)).toBeCloseTo(th * DIMGAP, 9);
  });
});
