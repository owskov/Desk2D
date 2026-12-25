import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine } from '@core/commandDisplay';
import { loadAppLanguage } from '@core/i18n';
import {
  computeDimensionGeometry,
  createBlankDocument,
  refilletPolylineEntity,
  sharpenPolylineEntity,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type PolylineEntity,
} from '@core/index';
import { repairDimensionVertexRefs, syncAssociativeDimensions } from '@parametric/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { dxfExportNotes } from '@export/saveNotice';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';

/**
 * maal-polylinjebue-01: DIMRADIUS, DIMDIAMETER and DIMARC measure the curved segment of a polyline under the cursor
 * (a rounded RECTANG corner, a FILLET on a polyline), also in a block, and follow it like other associative dimensions.
 *
 * Answer key (radius · diameter · arc length):
 *  - Open polyline (0,0)→(10,0), bulge +1 (half circle below the chord, through 5,-5):  R5 · Ø10 · 5π = 15.708
 *  - Open polyline (0,0)→(10,0), bulge −1 (half circle above the chord, through 5,5):   R5 · Ø10 · 15.708
 *  - Quarter arc, bulge tan(22.5°) and −tan(22.5°), chord 8√2:                          R8 · Ø16 · 4π = 12.566
 *  - Closed RECTANG 100×60 with fillet 8 (each corner, also the closing segment):      R8 · Ø16 · 12.566
 *  - That rectangle in a block, inserted at scale 1:                                    R8 · Ø16 · 12.566
 *  - Mirrored and scaled block (X scale −2, Y scale 2):                                 R16 · Ø32 · 8π = 25.133
 *  - Paper sheet: a dimension in a viewport keeps the model value (R8, not R8 × scale).
 */

const DEG = Math.PI / 180;
const Q = Math.tan(22.5 * DEG);
const TOL = 0.5;

function poly(id: string, vertices: PolylineEntity['vertices'], closed = false): PolylineEntity {
  return { id, type: 'polyline', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, vertices, closed };
}

/** The central commit of the app: repair segment refs, then let associative dimensions follow. */
function commit(prev: CadDocument, next: CadDocument): CadDocument {
  return syncAssociativeDimensions(repairDimensionVertexRefs(prev, next));
}

function run(doc: CadDocument, name: string, steps: (string | { x: number; y: number })[]): { doc: CadDocument; logs: string[]; res: CommandActionResult | null } {
  let state: ActiveCommandState | null = startCommand(name, doc, new Set()).nextState;
  const logs: string[] = [];
  let res: CommandActionResult | null = null;
  for (const step of steps) {
    if (!state) break;
    res = typeof step === 'string' ? handleCommandInput(state, step, doc, null, TOL) : handleCommandPoint(state, step, doc, TOL);
    logs.push(...(res.logs ?? []));
    if (res.docPatch) doc = commit(doc, res.docPatch(doc));
    state = res.nextState;
  }
  return { doc, logs, res };
}

const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
const value = (doc: CadDocument, d = dims(doc).at(-1)!) => computeDimensionGeometry(d, doc).value;

function roundedRect(doc: CadDocument): { doc: CadDocument; rect: PolylineEntity } {
  const out = run(doc, 'RECTANG', ['F', '8', { x: 0, y: 0 }, { x: 100, y: 60 }]).doc;
  const rect = out.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
  return { doc: out, rect };
}

/** A point on the middle of the rounded corner at the rectangle's top right (center 92,52, R8). */
const TOP_RIGHT = { x: 92 + 8 * Math.cos(45 * DEG), y: 52 + 8 * Math.sin(45 * DEG) };
const BOTTOM_LEFT = { x: 8 - 8 * Math.cos(45 * DEG), y: 8 - 8 * Math.sin(45 * DEG) };

describe('DIMRADIUS, DIMDIAMETER and DIMARC on polyline arcs: answer key', () => {
  it('measures the rounded RECTANG corner from the evidence (fillet 8)', () => {
    const { doc } = roundedRect(createBlankDocument());
    const r = run(doc, 'DIMRADIUS', [TOP_RIGHT, { x: 110, y: 70 }]);
    expect(r.logs).toContain('DIMRADIUS created.');
    expect(value(r.doc)).toBeCloseTo(8, 6);
    expect(computeDimensionGeometry(dims(r.doc)[0], r.doc).label).toBe('R8.00');
    const d = run(doc, 'DIMDIAMETER', [TOP_RIGHT, { x: 110, y: 70 }]);
    expect(value(d.doc)).toBeCloseTo(16, 6);
    const a = run(doc, 'DIMARC', [TOP_RIGHT, { x: 110, y: 70 }]);
    expect(value(a.doc)).toBeCloseTo(4 * Math.PI, 6);
  });

  it('positive and negative bulge give the same size and the arc length of the drawn side', () => {
    for (const b of [1, -1]) {
      const doc = createBlankDocument();
      doc.entities.push(poly('p', [{ x: 0, y: 0, bulge: b }, { x: 10, y: 0 }]));
      const onArc = { x: 5, y: -5 * b };
      expect(value(run(doc, 'DIMRADIUS', [onArc, { x: 5, y: -12 * b }]).doc)).toBeCloseTo(5, 6);
      expect(value(run(doc, 'DIMDIAMETER', [onArc, { x: 5, y: -12 * b }]).doc)).toBeCloseTo(10, 6);
      const arc = run(doc, 'DIMARC', [onArc, { x: 5, y: -12 * b }]);
      expect(value(arc.doc)).toBeCloseTo(5 * Math.PI, 6);
      // The dimension arc runs on the side where the polyline is.
      const g = computeDimensionGeometry(dims(arc.doc)[0], arc.doc);
      expect(Math.sign(g.textPoint.y)).toBe(-b);
    }
    for (const b of [Q, -Q]) {
      const doc = createBlankDocument();
      doc.entities.push(poly('q', [{ x: 0, y: 0, bulge: b }, { x: 8, y: 8 }]));
      // Quarter of a R8 circle: center (0,8) for + (counter-clockwise), (8,0) for − (clockwise).
      const c = b > 0 ? { x: 0, y: 8 } : { x: 8, y: 0 };
      const a = b > 0 ? -45 * DEG : 135 * DEG;
      const on = { x: c.x + 8 * Math.cos(a), y: c.y + 8 * Math.sin(a) };
      expect(value(run(doc, 'DIMRADIUS', [on, { x: 20, y: 20 }]).doc)).toBeCloseTo(8, 6);
      expect(value(run(doc, 'DIMARC', [on, { x: 20, y: 20 }]).doc)).toBeCloseTo(4 * Math.PI, 6);
    }
  });

  it('measures every corner of the closed rectangle and the closing segment of a closed polyline', () => {
    const { doc, rect } = roundedRect(createBlankDocument());
    const r = run(doc, 'DIMRADIUS', [BOTTOM_LEFT, { x: -10, y: -10 }]);
    expect(value(r.doc)).toBeCloseTo(8, 6);
    expect(dims(r.doc)[0].assocRef1?.entityId).toBe(rect.id);
    expect(value(run(doc, 'DIMARC', [BOTTOM_LEFT, { x: -10, y: -10 }]).doc)).toBeCloseTo(4 * Math.PI, 6);
    // A "D": straight from (0,0) up to (0,10), closing half circle back through (−5,5).
    const d = createBlankDocument();
    d.entities.push(poly('d', [{ x: 0, y: 0 }, { x: 0, y: 10, bulge: 1 }], true));
    const c = run(d, 'DIMRADIUS', [{ x: -5, y: 5 }, { x: -15, y: 5 }]);
    expect(value(c.doc)).toBeCloseTo(5, 6);
    expect(dims(c.doc)[0].assocRef1).toEqual({ entityId: 'd', pointRole: 'center', vertexIndex: 1 });
    expect(value(run(d, 'DIMARC', [{ x: -5, y: 5 }, { x: -15, y: 5 }]).doc)).toBeCloseTo(5 * Math.PI, 6);
    expect(run(d, 'DIMRADIUS', [{ x: 0, y: 5 }]).logs[0]).toMatch(/straight/);
  });

  it('measures a polyline arc in a block, also mirrored and scaled', () => {
    const base = roundedRect(createBlankDocument());
    const doc: CadDocument = { ...base.doc, entities: [], blocks: { ...base.doc.blocks, PLATE: { name: 'PLATE', basePoint: { x: 0, y: 0 }, entities: [base.rect] } } };
    const ins = (id: string, x: number, sx: number, sy: number): CadEntity => ({
      id, type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
      blockName: 'PLATE', position: { x, y: 0 }, scaleX: sx, scaleY: sy, rotation: 0,
    } as CadEntity);
    doc.entities.push(ins('i1', 0, 1, 1), ins('i2', 500, -2, 2));
    expect(value(run(doc, 'DIMRADIUS', [TOP_RIGHT, { x: 110, y: 70 }]).doc)).toBeCloseTo(8, 6);
    expect(value(run(doc, 'DIMDIAMETER', [TOP_RIGHT, { x: 110, y: 70 }]).doc)).toBeCloseTo(16, 6);
    expect(value(run(doc, 'DIMARC', [TOP_RIGHT, { x: 110, y: 70 }]).doc)).toBeCloseTo(4 * Math.PI, 6);
    // Mirrored about the insertion point and scaled 2: the top right corner lands at x = 500 − 2·(92 + 5.657).
    const mirrored = { x: 500 - 2 * TOP_RIGHT.x, y: 2 * TOP_RIGHT.y };
    const r = run(doc, 'DIMRADIUS', [mirrored, { x: 250, y: 140 }]);
    expect(value(r.doc)).toBeCloseTo(16, 6);
    // Block contents: a plain (non-associative) dimension, as nothing in the drawing names that arc.
    expect(dims(r.doc)[0].assocRef1).toBeUndefined();
    expect(value(run(doc, 'DIMDIAMETER', [mirrored, { x: 250, y: 140 }]).doc)).toBeCloseTo(32, 6);
    const a = run(doc, 'DIMARC', [mirrored, { x: 250, y: 140 }]);
    expect(value(a.doc)).toBeCloseTo(8 * Math.PI, 6);
  });

  beforeAll(async () => { await loadAppLanguage('da'); });
  const r0 = (doc: CadDocument) => run(doc, 'DIMRADIUS', [{ x: 50, y: 0 }]);

  it('a straight polyline segment gives a clear message and keeps the command waiting', () => {
    const { doc } = roundedRect(createBlankDocument());
    for (const cmd of ['DIMRADIUS', 'DIMDIAMETER']) {
      const r = run(doc, cmd, [{ x: 50, y: 0 }]);
      expect(r.logs).toEqual([`${cmd}: That polyline segment is straight. Click a circle, an arc or a curved segment.`]);
      expect(r.res?.nextState?.step).toBe(0);
      expect(dims(r.doc)).toHaveLength(0);
    }
    const a = run(doc, 'DIMARC', [{ x: 50, y: 0 }]);
    expect(a.logs).toEqual(['DIMARC: That polyline segment is straight. Click an arc or a curved segment.']);
    // Shown in the UI language.
    expect(commandHistoryLine(r0(doc).logs[0], 'da')).toBe('DIMRADIUS: Det stykke af polylinjen er lige. Klik på en cirkel, en bue eller et buet stykke.');
    expect(commandHistoryLine(a.logs[0], 'da')).toBe('DIMARC: Det stykke af polylinjen er lige. Klik på en bue eller et buet stykke.');
    // User Test round 1, bug 3: the result line of the two radial commands in Danish, as DIMARC's.
    for (const cmd of ['DIMRADIUS', 'DIMDIAMETER', 'DIMARC']) expect(commandHistoryLine(`${cmd} created.`, 'da')).toBe(`${cmd} oprettet.`);
    // Empty space keeps the old message.
    expect(run(doc, 'DIMRADIUS', [{ x: 50, y: 30 }]).logs).toEqual(['DIMRADIUS: Click a Circle or Arc.']);
  });

  it('circles and arcs work as before', () => {
    const doc = createBlankDocument();
    doc.entities.push(
      { id: 'c', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, radius: 20 },
      { id: 'a', type: 'arc', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 100, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI / 2 },
    );
    const r = run(doc, 'DIMRADIUS', [{ x: 20, y: 0 }, { x: 30, y: 0 }]);
    expect(dims(r.doc)[0].assocRef1).toEqual({ entityId: 'c', pointRole: 'center' });
    expect(value(r.doc)).toBeCloseTo(20, 6);
    const a = run(doc, 'DIMARC', [{ x: 100 + 10 * Math.cos(45 * DEG), y: 10 * Math.sin(45 * DEG) }, { x: 120, y: 20 }]);
    expect(dims(a.doc)[0].assocRef2).toEqual({ entityId: 'a', pointRole: 'start' });
    expect(value(a.doc)).toBeCloseTo(5 * Math.PI, 6);
  });
});

describe('a dimension on a polyline arc follows the polyline', () => {
  function withDims() {
    const { doc, rect } = roundedRect(createBlankDocument());
    let d = run(doc, 'DIMRADIUS', [TOP_RIGHT, { x: 110, y: 70 }]).doc;
    d = run(d, 'DIMDIAMETER', [TOP_RIGHT, { x: 120, y: 80 }]).doc;
    d = run(d, 'DIMARC', [TOP_RIGHT, { x: 115, y: 75 }]).doc;
    return { doc: d, rect };
  }
  const values = (doc: CadDocument) => dims(doc).map((d) => Number(computeDimensionGeometry(d, doc).value.toFixed(4)));
  const edit = (doc: CadDocument, id: string, f: (p: PolylineEntity) => PolylineEntity) =>
    commit(doc, { ...doc, entities: doc.entities.map((e) => (e.id === id && e.type === 'polyline' ? f(e) : e)) });

  it('moves with the polyline', () => {
    const { doc, rect } = withDims();
    const moved = edit(doc, rect.id, (p) => ({ ...p, vertices: p.vertices.map((v) => ({ ...v, x: v.x + 200, y: v.y - 50 })) }));
    expect(values(moved)).toEqual(values(doc));
    const r = dims(moved)[0];
    expect(r.p1.x).toBeCloseTo(292, 6);
    expect(r.p1.y).toBeCloseTo(2, 6);
  });

  it('follows a stretch of the corner and a new fillet radius', () => {
    const { doc, rect } = withDims();
    // Stretch the right side 20 to the right: the arc keeps its size, the dimension moves along.
    const stretched = edit(doc, rect.id, (p) => ({ ...p, vertices: p.vertices.map((v) => (v.x > 50 ? { ...v, x: v.x + 20 } : v)) }));
    expect(values(stretched)).toEqual([8, 16, Number((4 * Math.PI).toFixed(4))]);
    expect(dims(stretched)[0].p1.x).toBeCloseTo(112, 6);
    // FILLET Polyline with a new radius 12 replaces the corner arcs.
    const refilleted = edit(doc, rect.id, (p) => refilletPolylineEntity(p, 12).polyline);
    expect(values(refilleted)).toEqual([12, 24, Number((6 * Math.PI).toFixed(4))]);
    expect(dims(refilleted)[0].p1.x).toBeCloseTo(88, 6);
    expect(dims(refilleted)[0].p1.y).toBeCloseTo(48, 6);
  });

  it('follows the arc when another corner gets a vertex more, and when the polyline is reversed', () => {
    const doc = createBlankDocument();
    doc.entities.push(poly('p', [{ x: -20, y: 0 }, { x: 0, y: 0, bulge: 1 }, { x: 10, y: 0 }, { x: 30, y: 0 }]));
    let d = run(doc, 'DIMRADIUS', [{ x: 5, y: -5 }, { x: 5, y: -15 }]).doc;
    d = run(d, 'DIMARC', [{ x: 5, y: -5 }, { x: 5, y: -15 }]).doc;
    const more = edit(d, 'p', (p) => ({ ...p, vertices: [{ x: -40, y: 10 }, ...p.vertices] }));
    expect(dims(more).map((x) => x.assocRef1?.vertexIndex)).toEqual([2, 2]);
    expect(values(more)).toEqual([5, Number((5 * Math.PI).toFixed(4))]);
    const reversed = edit(d, 'p', (p) => {
      const v = p.vertices;
      return { ...p, vertices: v.map((_, i) => ({ x: v[v.length - 1 - i].x, y: v[v.length - 1 - i].y, bulge: -(v[v.length - 2 - i]?.bulge ?? 0) })) };
    });
    expect(values(reversed)).toEqual([5, Number((5 * Math.PI).toFixed(4))]);
    const arcDim = dims(reversed)[1];
    expect(computeDimensionGeometry(arcDim, reversed).textPoint.y).toBeLessThan(0);
  });

  it('stays where it was when the arc goes away, showing R? / Ø? / ⌒? instead of a value that is gone', () => {
    const { doc, rect } = withDims();
    const place = (d: CadDocument) => dims(d).map((x) => ({ p1: x.p1, p2: x.p2, textPos: x.textPos }));
    const labels = (d: CadDocument) => dims(d).map((x) => computeDimensionGeometry(x, d).label);
    expect(labels(doc)).toEqual(['R8.00', 'Ø16.00', '⌒12.57']);
    // FILLET Polyline radius 0: the corners become sharp (fewer vertices). User Test round 1, bug 1.
    const sharp = edit(doc, rect.id, (p) => sharpenPolylineEntity(p).polyline);
    expect(place(sharp)).toEqual(place(doc));
    expect(labels(sharp)).toEqual(['R?', 'Ø?', '⌒?']);
    expect(dims(sharp).every((d) => !d.assocRef1 && !d.assocRef2 && !d.assocRef3)).toBe(true);
    // A later edit does not bring a value back.
    const later = edit(sharp, rect.id, (p) => ({ ...p, vertices: p.vertices.map((v) => ({ ...v, x: v.x + 5 })) }));
    expect(labels(later)).toEqual(['R?', 'Ø?', '⌒?']);
    expect(place(later)).toEqual(place(doc));
    // The segment made straight in place (same vertex count): the same, never a straight segment's "radius".
    const straight = edit(doc, rect.id, (p) => ({ ...p, vertices: p.vertices.map((v) => ({ ...v, bulge: 0 })) }));
    expect(place(straight)).toEqual(place(doc));
    expect(labels(straight)).toEqual(['R?', 'Ø?', '⌒?']);
    // A text of the user's own with the measured value gets the "?" in its place; one without it is kept.
    const own = commit(doc, { ...doc, entities: doc.entities.map((e) => (e.type !== 'dimension' ? e
      : { ...e, textOverride: e.dimType === 'radius' ? '<> TYP' : e.dimType === 'diameter' ? 'BORE' : undefined })) });
    const ownSharp = edit(own, rect.id, (p) => sharpenPolylineEntity(p).polyline);
    expect(labels(ownSharp)).toEqual(['R? TYP', 'BORE', '⌒?']);
    // Other corners with arcs are not touched by straightening a different corner.
    const oneCorner = edit(doc, rect.id, (p) => {
      const at = dims(doc)[0].assocRef1!.vertexIndex!;
      const other = p.vertices.findIndex((v, k) => k !== at && Math.abs(v.bulge ?? 0) > 0.1);
      expect(other).toBeGreaterThanOrEqual(0);
      return { ...p, vertices: p.vertices.map((v, k) => (k === other ? { ...v, bulge: 0 } : v)) };
    });
    expect(labels(oneCorner)).toEqual(['R8.00', 'Ø16.00', '⌒12.57']);
    // Erased: the dimension stays with its value, as dimensions of erased circles do.
    const erased = commit(doc, { ...doc, entities: doc.entities.filter((e) => e.id !== rect.id) });
    expect(values(erased)).toEqual(values(doc));
  });
});

describe('FILLET and SKETCHDIM on the same arcs', () => {
  const line = (id: string, p1: { x: number; y: number }, p2: { x: number; y: number }): CadEntity =>
    ({ id, type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1, p2 } as CadEntity);
  const ON = { x: 6 - 6 * Math.cos(45 * DEG), y: 6 - 6 * Math.sin(45 * DEG) };

  it('FILLET on two loose lines gives an arc that DIMRADIUS measures as before', () => {
    const doc = createBlankDocument();
    doc.entities.push(line('a', { x: 0, y: 0 }, { x: 0, y: 50 }), line('b', { x: 0, y: 0 }, { x: 50, y: 0 }));
    const f = run(doc, 'FILLET', ['R', '6', { x: 0, y: 30 }, { x: 30, y: 0 }]).doc;
    const r = run(f, 'DIMRADIUS', [ON, { x: -10, y: -10 }]);
    expect(computeDimensionGeometry(dims(r.doc)[0], r.doc).label).toBe('R6.00');
    expect(dims(r.doc)[0].assocRef1?.vertexIndex).toBeUndefined();
  });

  it('FILLET on a polyline corner, then DIMRADIUS / DIMARC, then a SKETCHDIM radius on the same arc drives both', () => {
    const doc = createBlankDocument();
    doc.entities.push(poly('P', [{ x: 0, y: 50 }, { x: 0, y: 0 }, { x: 50, y: 0 }]));
    const f = run(doc, 'FILLET', ['R', '6', { x: 0, y: 30 }, { x: 30, y: 0 }]).doc;
    let d = run(f, 'DIMRADIUS', [ON, { x: -10, y: -10 }]).doc;
    d = run(d, 'DIMARC', [ON, { x: -14, y: -14 }]).doc;
    expect(dims(d).map((x) => computeDimensionGeometry(x, d).label)).toEqual(['R6.00', '⌒9.42']);
    expect(dims(d).map((x) => x.assocRef1)).toEqual([
      { entityId: 'P', pointRole: 'center', vertexIndex: 1 }, { entityId: 'P', pointRole: 'center', vertexIndex: 1 },
    ]);
    const s = run(d, 'SKETCHDIM', [ON, { x: -12, y: -12 }, '9']);
    expect(s.logs[0]).toMatch(/^SKETCHDIM: Radius = 9\./);
    expect(dims(s.doc).map((x) => computeDimensionGeometry(x, s.doc).label)).toEqual(['R9.00', '⌒14.14', 'R9.00']);
  });
});

describe('a dimension on a polyline arc survives .f2d, DXF and DWG', () => {
  function drawing(): CadDocument {
    const { doc } = roundedRect(createBlankDocument());
    let d = run(doc, 'DIMRADIUS', [TOP_RIGHT, { x: 110, y: 70 }]).doc;
    d = run(d, 'DIMDIAMETER', [BOTTOM_LEFT, { x: -10, y: -10 }]).doc;
    d = run(d, 'DIMARC', [TOP_RIGHT, { x: 115, y: 75 }]).doc;
    return d;
  }
  const summary = (doc: CadDocument) => dims(doc)
    .map((d) => `${d.dimType} ${computeDimensionGeometry(d, doc).label}`)
    .sort();
  const EXPECTED = ['arcLength ⌒12.57', 'diameter Ø16.00', 'radius R8.00'];

  it('.f2d: saved and reopened twice, the dimensions still follow the polyline', () => {
    const doc = drawing();
    expect(summary(doc)).toEqual(EXPECTED);
    const back = deserializeProject(serializeProject(deserializeProject(serializeProject(doc))));
    expect(summary(back)).toEqual(EXPECTED);
    const rect = back.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    const refilleted = commit(back, { ...back, entities: back.entities.map((e) => (e.id === rect.id ? refilletPolylineEntity(rect, 12).polyline : e)) });
    expect(summary(refilleted)).toEqual(['arcLength ⌒18.85', 'diameter Ø24.00', 'radius R12.00']);
  });

  // DXF / DWG R2000 have no arc length dimension: Desk2D writes a DIMARC (on any arc) as its lines, arcs and text, so
  // the value stays as drawn. Radius and diameter stay dimensions.
  const texts = (doc: CadDocument) => [...doc.entities, ...Object.values(doc.blocks).flatMap((b) => b.entities)]
    .flatMap((e) => (e.type === 'text' || e.type === 'mtext' ? [e.text] : []));
  const ROUND_TRIP = ['diameter Ø16.00', 'radius R8.00'];

  it('the DXF save line names the arc length note in the UI language (User Test round 1, bug 3)', async () => {
    await loadAppLanguage('da');
    expect(dxfExportNotes(['arc-length/jogged dimensions exported as primitives', 'something new'], 'da'))
      .toBe('buelængde- og knækmål gemt som enkeltelementer; something new');
    expect(dxfExportNotes(['arc-length/jogged dimensions exported as primitives'], 'en')).toBe('arc-length/jogged dimensions exported as primitives');
  });

  it('DXF: saved and reopened twice, same dimensions and values', () => {
    const doc = drawing();
    const once = parseDxf(writeDxf(doc));
    const twice = parseDxf(writeDxf(once));
    for (const back of [once, twice]) {
      expect(summary(back)).toEqual(ROUND_TRIP);
      expect(texts(back)).toContain('⌒12.57');
    }
  });

  it('DWG: saved and reopened twice, same dimensions and values', async () => {
    const doc = drawing();
    const { doc: once } = await parseDwg(writeDwgR2000(doc), 'once.dwg');
    const { doc: twice } = await parseDwg(writeDwgR2000(once), 'twice.dwg');
    for (const back of [once, twice]) {
      expect(summary(back)).toEqual(ROUND_TRIP);
      expect(texts(back)).toContain('⌒12.57');
    }
  });
});
