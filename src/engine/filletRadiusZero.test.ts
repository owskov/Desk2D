import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import type { ArcEntity, CadDocument, CadEntity, LineEntity, PolylineEntity } from '@core/types';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/** Two loose lines meeting (when extended) at the sharp corner (630,150). */
function cornerDoc(radius: number): CadDocument {
  const doc = createBlankDocument();
  doc.settings.filletRadius = radius;
  doc.entities = [
    { ...makeBaseProps(doc), id: 'h', type: 'line', p1: { x: 500, y: 150 }, p2: { x: 600, y: 150 } },
    { ...makeBaseProps(doc), id: 'v', type: 'line', p1: { x: 630, y: 20 }, p2: { x: 630, y: 120 } },
  ];
  return doc;
}

/** Runs one FILLET between line `h` and line `v`; returns the result and the patched document. */
function filletLines(doc: CadDocument, radius: number) {
  const d = { ...doc, settings: { ...doc.settings, filletRadius: radius } };
  const start = startCommand('FILLET', d, new Set()).nextState!;
  const first = handleCommandPoint(start, { x: 535, y: 150 }, d, 0.1);
  const result = handleCommandPoint(first.nextState!, { x: 630, y: 60 }, d, 0.1);
  return { result, doc: result.docPatch ? result.docPatch(d) : d };
}

/** Runs FILLET → Polyline on the polyline under `pick`. */
function filletPolyline(doc: CadDocument, radius: number, pick: { x: number; y: number }) {
  const d = { ...doc, settings: { ...doc.settings, filletRadius: radius } };
  const start = startCommand('FILLET', d, new Set()).nextState!;
  const poly = handleCommandInput(start, 'P', d, null, 0.1).nextState!;
  const result = handleCommandPoint(poly, pick, d, 0.1);
  return { result, doc: result.docPatch ? result.docPatch(d) : d };
}

const lines = (d: CadDocument) => d.entities.filter((e): e is LineEntity => e.type === 'line');
const arcs = (d: CadDocument) => d.entities.filter((e): e is ArcEntity => e.type === 'arc');
const polyOf = (d: CadDocument) => d.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;

describe('B1: FILLET R=0 on an already rounded corner between two loose lines', () => {
  it('extends both lines to the sharp corner and removes the old fillet arc in one undo step', () => {
    const rounded = filletLines(cornerDoc(25), 25).doc;
    expect(arcs(rounded)).toHaveLength(1);

    const { result, doc } = filletLines(rounded, 0);
    expect(result.pushUndo).toBe(true);
    expect(result.logs).toEqual(['FILLET: Sharp corner created.']);
    expect(arcs(doc)).toHaveLength(0);
    const [h, v] = lines(doc);
    expect(h.p2).toEqual({ x: 630, y: 150 });
    expect(v.p2).toEqual({ x: 630, y: 150 });
    expect(h.p1).toEqual({ x: 500, y: 150 });
    expect(v.p1).toEqual({ x: 630, y: 20 });
  });

  it('removes an imported tangent arc without fillet memory and drops constraints that referenced it', () => {
    const doc0 = cornerDoc(0);
    // Same geometry as a R=25 fillet drawn elsewhere (e.g. read from DXF): tangent arc, no filletMemory.
    doc0.entities = [
      { ...makeBaseProps(doc0), id: 'h', type: 'line', p1: { x: 500, y: 150 }, p2: { x: 605, y: 150 } },
      { ...makeBaseProps(doc0), id: 'v', type: 'line', p1: { x: 630, y: 20 }, p2: { x: 630, y: 125 } },
      { ...makeBaseProps(doc0), id: 'old', type: 'arc', center: { x: 605, y: 125 }, radius: 25, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
    ];
    doc0.constraints = [{ id: 'tan', category: 'geometric', kind: 'tangent', entityIds: ['h', 'old'] }];
    const { result, doc } = filletLines(doc0, 0);
    expect(result.logs?.[0]).toMatch(/^FILLET: Sharp corner created/);
    expect(doc.entities.map((e) => e.id).sort()).toEqual(['h', 'v']);
    expect((doc.constraints ?? []).some((c) => c.entityIds.includes('old'))).toBe(false);
    const [h, v] = lines(doc);
    expect(h.p2).toEqual({ x: 630, y: 150 });
    expect(v.p2).toEqual({ x: 630, y: 150 });
  });

  it('also removes older fillet arcs of the same corner left behind by an earlier re-round (UT r1 N2)', () => {
    // Before fillet-restfejl-01 (N1), R=10 then R=20 on the same corner left the R=10 arc behind. Such drawings
    // still exist, so build that state by hand: the R=20 result plus the remembered R=10 arc. R=0 removes both.
    const withLeftover = (doc: CadDocument, older: CadDocument) => ({ ...doc, entities: [...doc.entities, ...arcs(older)] });
    const r10 = filletLines(cornerDoc(10), 10).doc;
    const r20 = withLeftover(filletLines(r10, 20).doc, r10);
    expect(arcs(r20)).toHaveLength(2);
    const { result, doc } = filletLines(r20, 0);
    expect(result.logs).toEqual(['FILLET: Sharp corner created.']);
    expect(arcs(doc)).toHaveLength(0);
    const [h, v] = lines(doc);
    expect(h.p2).toEqual({ x: 630, y: 150 });
    expect(v.p2).toEqual({ x: 630, y: 150 });

    const r30 = withLeftover(filletLines(r10, 30).doc, r10);
    const thrice = withLeftover(filletLines(r30, 5).doc, r30);
    expect(arcs(thrice)).toHaveLength(3);
    expect(arcs(filletLines(thrice, 0).doc)).toHaveLength(0);
  });

  it('keeps a remembered fillet arc of another corner of the same lines', () => {
    const rounded = filletLines(cornerDoc(25), 25).doc;
    // Move the remembered corner away: the arc is no longer this corner's fillet.
    const moved = {
      ...rounded,
      entities: rounded.entities.map((e) =>
        e.type === 'arc' && e.filletMemory
          ? { ...e, center: { x: 900, y: 900 }, filletMemory: { ...e.filletMemory, corner: { x: 925, y: 925 } } }
          : e,
      ),
    };
    expect(arcs(filletLines(moved, 0).doc)).toHaveLength(1);
  });

  it('keeps an arc that is not the fillet of the picked corner', () => {
    const doc0 = cornerDoc(0);
    doc0.entities = [
      ...doc0.entities.slice(0, 2),
      // Touches the end of h, but is not tangent to it and does not reach v.
      { ...makeBaseProps(doc0), id: 'other', type: 'arc', center: { x: 600, y: 170 }, radius: 20, startAngle: -Math.PI / 2, endAngle: 0, clockwise: false },
    ];
    const { doc } = filletLines(doc0, 0);
    expect(arcs(doc).map((a) => a.id)).toEqual(['other']);
  });

  it('R>0 re-fillet replaces the old arc (changed by fillet-restfejl-01 N1, was: old arc kept)', () => {
    const rounded = filletLines(cornerDoc(25), 25).doc;
    const { result, doc } = filletLines(rounded, 10);
    expect(result.logs?.[0]).toMatch(/^FILLET: Applied radius 10/);
    expect(arcs(doc).map((a) => a.radius)).toEqual([10]);
  });
});

describe('B2: FILLET Polyline R=0', () => {
  const rect = (doc: CadDocument): PolylineEntity => ({
    ...makeBaseProps(doc),
    id: 'pl',
    type: 'polyline',
    closed: true,
    vertices: [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 0, y: 60 },
    ],
  });

  it('makes every rounded corner of a closed polyline sharp again in one undo step', () => {
    const d = createBlankDocument();
    d.entities = [rect(d)];
    const rounded = filletPolyline(d, 10, { x: 50, y: 0 }).doc;
    expect(polyOf(rounded).vertices).toHaveLength(8);

    const { result, doc } = filletPolyline(rounded, 0, { x: 50, y: 0 });
    expect(result.pushUndo).toBe(true);
    expect(result.logs).toEqual(['FILLET (Polyline): Made 4 rounded corner(s) sharp.']);
    const pl = polyOf(doc);
    expect(pl.id).toBe('pl');
    expect(pl.vertices).toHaveLength(4);
    const expected = [[0, 0], [100, 0], [100, 60], [0, 60]];
    for (const [x, y] of expected) {
      expect(pl.vertices.some((v) => near(v.x, x) && near(v.y, y) && !(v.bulge ?? 0))).toBe(true);
    }
  });

  it('makes the rounded corners of an open polyline sharp and keeps its end points', () => {
    const d = createBlankDocument();
    d.entities = [{
      ...makeBaseProps(d), id: 'pl', type: 'polyline', closed: false,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 200, y: 80 }],
    }];
    const rounded = filletPolyline(d, 15, { x: 50, y: 0 }).doc;
    expect(polyOf(rounded).vertices).toHaveLength(6);
    const { doc } = filletPolyline(rounded, 0, { x: 50, y: 0 });
    const v = polyOf(doc).vertices;
    expect(v).toHaveLength(4);
    expect(v.map((p) => [Math.round(p.x * 1e6) / 1e6, Math.round(p.y * 1e6) / 1e6, p.bulge ?? 0])).toEqual([
      [0, 0, 0], [100, 0, 0], [100, 80, 0], [200, 80, 0],
    ]);
  });

  it('says there is nothing to make sharp on a polyline without rounded corners', () => {
    const d = createBlankDocument();
    d.entities = [rect(d)];
    const { result } = filletPolyline(d, 0, { x: 50, y: 0 });
    expect(result.docPatch).toBeUndefined();
    expect(result.logs).toEqual(['FILLET (Polyline): No rounded corners to make sharp — polyline unchanged.']);
  });

  it('keeps arc segments that are not tangent fillets (e.g. a slot end)', () => {
    const d = createBlankDocument();
    // Slot: straight, semicircle (bulge 1), straight, semicircle. The semicircles are not fillets of a corner.
    const slot: CadEntity = {
      ...makeBaseProps(d), id: 'slot', type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0, bulge: 1 }, { x: 100, y: 40 }, { x: 0, y: 40, bulge: 1 }],
    };
    d.entities = [slot];
    const { result } = filletPolyline(d, 0, { x: 50, y: 0 });
    expect(result.docPatch).toBeUndefined();
    expect(result.logs?.[0]).toMatch(/No rounded corners/);
  });

  it('leaves the R>0 polyline result and its too-large message unchanged', () => {
    const d = createBlankDocument();
    d.entities = [rect(d)];
    expect(filletPolyline(d, 10, { x: 50, y: 0 }).result.logs).toEqual(['FILLET (Polyline): Rounded polyline corners with radius 10.']);
    expect(filletPolyline(d, 999, { x: 50, y: 0 }).result.logs).toEqual([
      'FILLET (Polyline): Radius 999 is too large for polyline segments — no corners modified.',
    ]);
  });
});
