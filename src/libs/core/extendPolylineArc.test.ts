import { describe, expect, it } from 'vitest';
import {
  arcEndpoints,
  arcSweepCCW,
  bulgeToArc,
  normalizeAngle,
  polarPoint,
} from '@geom/index';
import {
  createBlankDocument,
  createId,
  makeBaseProps,
  type ArcEntity,
  type CadUnit,
  type LineEntity,
  type PolylineEntity,
} from '@core/index';
import { extendEntityAtPoint } from '@core/modifyOps';
import { handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from '@export/projectIO';

const DEG = Math.PI / 180;

function makeDoc(units: CadUnit = 'mm') {
  return createBlankDocument('extend-arc', units);
}

function addLine(doc: ReturnType<typeof makeDoc>, x1: number, y1: number, x2: number, y2: number): LineEntity {
  const e: LineEntity = { ...makeBaseProps(doc), id: createId(), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } };
  doc.entities.push(e);
  return e;
}

describe('EXTEND on open polylines with start/end arc segments (extend-bue)', () => {
  it.each<[CadUnit, number]>([
    ['mm', 1],
    ['cm', 0.1],
    ['in', 0.05],
  ])('extends a trailing 60° CCW arc to x=180s in %s keeping exact center and radius (K1 repro)', (units, s) => {
    const doc = makeDoc(units);
    const center = { x: 180 * s, y: 80 * s };
    const radius = 20 * s;
    const pArcStart = polarPoint(center, radius, 0);
    const pArcEnd = polarPoint(center, radius, 60 * DEG);
    const poly: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [
        { x: 120 * s, y: 0 },
        { x: 200 * s, y: 0 },
        { x: pArcStart.x, y: pArcStart.y, bulge: Math.tan((60 * DEG) / 4) },
        { x: pArcEnd.x, y: pArcEnd.y },
      ],
    };
    doc.entities.push(poly);
    // Boundary crosses only the continued circle arc at (180s, 100s), not the straight chord extension (180s, 114.64s)
    addLine(doc, 180 * s, 85 * s, 180 * s, 108 * s);

    const clickNearEnd = polarPoint(center, radius, 57 * DEG);
    const extended = extendEntityAtPoint(doc, poly, clickNearEnd) as PolylineEntity | null;
    expect(extended).not.toBeNull();
    expect(extended!.type).toBe('polyline');
    expect(extended!.vertices).toHaveLength(4);
    expect(extended!.vertices[3].x).toBeCloseTo(180 * s, 6);
    expect(extended!.vertices[3].y).toBeCloseTo(100 * s, 6);
    expect(extended!.vertices[2].bulge).toBeCloseTo(Math.tan((90 * DEG) / 4), 6);

    const outArc = bulgeToArc(extended!.vertices[2], extended!.vertices[3], extended!.vertices[2].bulge!)!;
    expect(outArc.center.x).toBeCloseTo(center.x, 6);
    expect(outArc.center.y).toBeCloseTo(center.y, 6);
    expect(outArc.radius).toBeCloseTo(radius, 6);
    expect(outArc.clockwise).toBe(false);

    // Survives .f2d and .dxf roundtrips with identical arc geometry
    doc.entities[0] = extended!;
    const reopenedF2d = deserializeProject(serializeProject(doc));
    const f2dPoly = reopenedF2d.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    const f2dArc = bulgeToArc(f2dPoly.vertices[2], f2dPoly.vertices[3], f2dPoly.vertices[2].bulge!)!;
    expect(f2dArc.radius).toBeCloseTo(radius, 6);
    expect(f2dArc.center.x).toBeCloseTo(center.x, 6);

    const reopenedDxf = parseDxf(writeDxf(doc), 'rt.dxf');
    const dxfPoly = reopenedDxf.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    const dxfArc = bulgeToArc(dxfPoly.vertices[2], dxfPoly.vertices[3], dxfPoly.vertices[2].bulge!)!;
    expect(dxfArc.radius).toBeCloseTo(radius, 5);
    expect(dxfArc.center.x).toBeCloseTo(center.x, 5);
    expect(dxfArc.center.y).toBeCloseTo(center.y, 5);
  });

  it('ignores boundaries that only cross the chord extension and uses the circle intersection when both are crossed', () => {
    const doc = makeDoc('mm');
    const center = { x: 180, y: 80 };
    const radius = 20;
    const pArcStart = polarPoint(center, radius, 0);
    const pArcEnd = polarPoint(center, radius, 60 * DEG);
    const poly: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [
        { x: 120, y: 0 },
        { x: 200, y: 0 },
        { x: pArcStart.x, y: pArcStart.y, bulge: Math.tan((60 * DEG) / 4) },
        { x: pArcEnd.x, y: pArcEnd.y },
      ],
    };
    doc.entities.push(poly);
    // Boundary ONLY crosses the straight chord continuation at (180, 114.641), never the circle
    addLine(doc, 180, 105, 180, 130);
    expect(extendEntityAtPoint(doc, poly, polarPoint(center, radius, 58 * DEG))).toBeNull();

    // Boundary crosses BOTH circle (180, 100) and chord (180, 114.641) -> must land on circle (180, 100) with R=20
    doc.entities.pop();
    addLine(doc, 180, 85, 180, 130);
    const extended = extendEntityAtPoint(doc, poly, polarPoint(center, radius, 58 * DEG)) as PolylineEntity | null;
    expect(extended).not.toBeNull();
    expect(extended!.vertices[3].x).toBeCloseTo(180, 6);
    expect(extended!.vertices[3].y).toBeCloseTo(100, 6);
    const outArc = bulgeToArc(extended!.vertices[2], extended!.vertices[3], extended!.vertices[2].bulge!)!;
    expect(outArc.radius).toBeCloseTo(20, 6);
    expect(outArc.center.x).toBeCloseTo(180, 6);
    expect(outArc.center.y).toBeCloseTo(80, 6);
  });

  it('extends both start and end arcs in both CCW and CW directions', () => {
    // 1. Leading CCW arc: 30° -> 90°, followed by straight segment to (0, 60); extend start back CW to 0°
    {
      const doc = makeDoc('mm');
      const c = { x: 0, y: 0 };
      const r = 20;
      const v0 = polarPoint(c, r, 30 * DEG);
      const v1 = polarPoint(c, r, 90 * DEG);
      const poly: PolylineEntity = {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'polyline',
        closed: false,
        vertices: [
          { x: v0.x, y: v0.y, bulge: Math.tan((60 * DEG) / 4) },
          { x: v1.x, y: v1.y },
          { x: 0, y: 60 },
        ],
      };
      doc.entities.push(poly);
      addLine(doc, 10, 0, 30, 0); // y = 0 hits circle at (20, 0) = 0°
      const ext = extendEntityAtPoint(doc, poly, polarPoint(c, r, 32 * DEG)) as PolylineEntity | null;
      expect(ext).not.toBeNull();
      expect(ext!.vertices[0].x).toBeCloseTo(20, 6);
      expect(ext!.vertices[0].y).toBeCloseTo(0, 6);
      expect(ext!.vertices[1].x).toBeCloseTo(0, 6);
      expect(ext!.vertices[1].y).toBeCloseTo(20, 6);
      const a = bulgeToArc(ext!.vertices[0], ext!.vertices[1], ext!.vertices[0].bulge!)!;
      expect(a.radius).toBeCloseTo(20, 6);
      expect(a.center.x).toBeCloseTo(0, 6);
      expect(a.center.y).toBeCloseTo(0, 6);
      expect(a.clockwise).toBe(false);
    }

    // 2. Trailing CW arc (negative bulge): 90° -> 30° CW, preceded by straight line; extend end CW to 0°
    {
      const doc = makeDoc('mm');
      const c = { x: 0, y: 0 };
      const r = 20;
      const v1 = polarPoint(c, r, 90 * DEG);
      const v2 = polarPoint(c, r, 30 * DEG);
      const poly: PolylineEntity = {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'polyline',
        closed: false,
        vertices: [
          { x: -30, y: 20 },
          { x: v1.x, y: v1.y, bulge: -Math.tan((60 * DEG) / 4) },
          { x: v2.x, y: v2.y },
        ],
      };
      doc.entities.push(poly);
      addLine(doc, 10, 0, 30, 0); // y = 0 hits circle at (20, 0) = 0°
      const ext = extendEntityAtPoint(doc, poly, polarPoint(c, r, 32 * DEG)) as PolylineEntity | null;
      expect(ext).not.toBeNull();
      expect(ext!.vertices[2].x).toBeCloseTo(20, 6);
      expect(ext!.vertices[2].y).toBeCloseTo(0, 6);
      const a = bulgeToArc(ext!.vertices[1], ext!.vertices[2], ext!.vertices[1].bulge!)!;
      expect(a.radius).toBeCloseTo(20, 6);
      expect(a.center.x).toBeCloseTo(0, 6);
      expect(a.center.y).toBeCloseTo(0, 6);
      expect(a.clockwise).toBe(true);
    }

    // 3. Leading CW arc (negative bulge): 90° -> 30° CW, followed by straight line; extend start CCW to 120°
    {
      const doc = makeDoc('mm');
      const c = { x: 0, y: 0 };
      const r = 20;
      const v0 = polarPoint(c, r, 90 * DEG);
      const v1 = polarPoint(c, r, 30 * DEG);
      const poly: PolylineEntity = {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'polyline',
        closed: false,
        vertices: [
          { x: v0.x, y: v0.y, bulge: -Math.tan((60 * DEG) / 4) },
          { x: v1.x, y: v1.y },
          { x: 40, y: 10 },
        ],
      };
      doc.entities.push(poly);
      addLine(doc, -10, 0, -10, 30); // x = -10 hits circle at 120° (-10, 17.3205)
      const ext = extendEntityAtPoint(doc, poly, polarPoint(c, r, 88 * DEG)) as PolylineEntity | null;
      expect(ext).not.toBeNull();
      expect(ext!.vertices[0].x).toBeCloseTo(-10, 6);
      expect(ext!.vertices[0].y).toBeCloseTo(20 * Math.sin(120 * DEG), 6);
      const a = bulgeToArc(ext!.vertices[0], ext!.vertices[1], ext!.vertices[0].bulge!)!;
      expect(a.radius).toBeCloseTo(20, 6);
      expect(a.center.x).toBeCloseTo(0, 6);
      expect(a.center.y).toBeCloseTo(0, 6);
      expect(a.clockwise).toBe(true);
    }
  });

  it('extends arcs over 180° (both CCW and CW) without flipping center or radius', () => {
    // CCW 210° -> 270°
    {
      const doc = makeDoc('mm');
      const c = { x: 50, y: 50 };
      const r = 30;
      const p0 = polarPoint(c, r, 0);
      const p1 = polarPoint(c, r, 210 * DEG);
      const poly: PolylineEntity = {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'polyline',
        closed: false,
        vertices: [
          { x: p0.x, y: p0.y, bulge: Math.tan((210 * DEG) / 4) },
          { x: p1.x, y: p1.y },
        ],
      };
      doc.entities.push(poly);
      addLine(doc, 50, 10, 50, 40); // x = 50 hits bottom of circle at 270° (50, 20)
      const ext = extendEntityAtPoint(doc, poly, polarPoint(c, r, 208 * DEG)) as PolylineEntity | null;
      expect(ext).not.toBeNull();
      expect(ext!.vertices[1].x).toBeCloseTo(50, 6);
      expect(ext!.vertices[1].y).toBeCloseTo(20, 6);
      const a = bulgeToArc(ext!.vertices[0], ext!.vertices[1], ext!.vertices[0].bulge!)!;
      expect(a.radius).toBeCloseTo(30, 6);
      expect(a.center.x).toBeCloseTo(50, 6);
      expect(a.center.y).toBeCloseTo(50, 6);
      expect(arcSweepCCW(a.startAngle, a.endAngle)).toBeCloseTo(270 * DEG, 5);
    }

    // CW 210° (0° -> 150° CW) extended CW to 90° (total 270° CW)
    {
      const doc = makeDoc('mm');
      const c = { x: 50, y: 50 };
      const r = 30;
      const p0 = polarPoint(c, r, 0);
      const p1 = polarPoint(c, r, 150 * DEG);
      const poly: PolylineEntity = {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'polyline',
        closed: false,
        vertices: [
          { x: p0.x, y: p0.y, bulge: -Math.tan((210 * DEG) / 4) },
          { x: p1.x, y: p1.y },
        ],
      };
      doc.entities.push(poly);
      addLine(doc, 50, 60, 50, 95); // x = 50 hits top of circle at 90° (50, 80)
      const ext = extendEntityAtPoint(doc, poly, polarPoint(c, r, 152 * DEG)) as PolylineEntity | null;
      expect(ext).not.toBeNull();
      expect(ext!.vertices[1].x).toBeCloseTo(50, 6);
      expect(ext!.vertices[1].y).toBeCloseTo(80, 6);
      const a = bulgeToArc(ext!.vertices[0], ext!.vertices[1], ext!.vertices[0].bulge!)!;
      expect(a.radius).toBeCloseTo(30, 6);
      expect(a.center.x).toBeCloseTo(50, 6);
      expect(a.center.y).toBeCloseTo(50, 6);
      expect(a.clockwise).toBe(true);
      expect(arcSweepCCW(a.endAngle, a.startAngle)).toBeCloseTo(270 * DEG, 5);
    }
  });

  it('rejects full circles, boundaries behind the arc, and boundaries that would close into a full circle', () => {
    const doc = makeDoc('mm');
    const c = { x: 0, y: 0 };
    const r = 20;
    const p0 = polarPoint(c, r, 0);
    const p1 = polarPoint(c, r, 60 * DEG);
    const poly: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [
        { x: p0.x, y: p0.y, bulge: Math.tan((60 * DEG) / 4) },
        { x: p1.x, y: p1.y },
      ],
    };
    doc.entities.push(poly);
    // Boundary only crosses behind the end (at 30°, on the existing arc itself)
    const bBehind = addLine(doc, 0, 0, 30 * Math.cos(30 * DEG), 30 * Math.sin(30 * DEG));
    expect(extendEntityAtPoint(doc, poly, polarPoint(c, r, 58 * DEG))).toBeNull();

    // Boundary only hits the start endpoint (0°), which would turn the arc segment into a 360° full circle
    doc.entities.splice(doc.entities.indexOf(bBehind), 1);
    addLine(doc, 20, -10, 20, 10);
    expect(extendEntityAtPoint(doc, poly, polarPoint(c, r, 58 * DEG))).toBeNull();

    // Standalone full circle is rejected cleanly via command runner
    doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'circle', center: { x: 100, y: 0 }, radius: 15 });
    const started = startCommand('EXTEND', doc, new Set());
    const res = handleCommandPoint(started.nextState!, { x: 115, y: 0 }, doc, 3);
    expect(res.docPatch).toBeUndefined();
    expect(res.logs?.some((l) => /Closed objects have no open end/i.test(l))).toBe(true);
  });

  it('also extends standalone clockwise ARC entities at the clicked physical end', () => {
    const doc = makeDoc('mm');
    const cwArc: ArcEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'arc',
      center: { x: 0, y: 0 },
      radius: 20,
      startAngle: 90 * DEG,
      endAngle: 30 * DEG,
      clockwise: true,
    };
    doc.entities.push(cwArc);
    addLine(doc, 10, 0, 30, 0); // hits circle at 0°
    const { end } = arcEndpoints(cwArc);
    const out = extendEntityAtPoint(doc, cwArc, { x: end.x, y: end.y }) as ArcEntity | null;
    expect(out).not.toBeNull();
    expect(out!.clockwise).toBe(true);
    expect(normalizeAngle(out!.startAngle)).toBeCloseTo(90 * DEG, 5);
    expect(normalizeAngle(out!.endAngle)).toBeCloseTo(0, 5);
  });
});
