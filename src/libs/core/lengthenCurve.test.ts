import { describe, expect, it } from 'vitest';
import {
  arcLength,
  bulgeToArc,
  decomposePolyline,
  dist,
  type Point2D,
} from '@geom/index';
import {
  createBlankDocument,
  lengthenEntity,
  makeBaseProps,
  mirrorEntity,
  rotateEntity,
  sampleSplineEntity,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type PolylineEntity,
  type PolylineVertex,
  type SplineEntity,
} from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { commandHistoryLine } from './commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from './i18n';

function makeDoc(entities: CadEntity[], units: CadUnit = 'mm'): CadDocument {
  const doc = createBlankDocument();
  doc.settings.units = units;
  doc.layers.push({
    name: 'CURVE_LAYER',
    color: '#22aaee',
    linetype: 'DASHED',
    lineweight: 0.35,
    visible: true,
    frozen: false,
    locked: false,
    printable: true,
  });
  doc.entities = entities;
  return doc;
}

function styledPolyline(doc: CadDocument, id: string, vertices: PolylineVertex[], closed = false): PolylineEntity {
  return {
    ...makeBaseProps(doc),
    id,
    type: 'polyline',
    layer: 'CURVE_LAYER',
    color: '#22aaee',
    colorAci: 140,
    colorTrueColor: true,
    linetype: 'DASHED',
    linetypeName: 'DASHED_CUSTOM',
    lineweight: 0.35,
    ltscale: 1.5,
    transparency: 0.2,
    plotStyleName: 'StyleB',
    width: 0.5,
    vertices,
    closed,
  };
}

function styledSpline(doc: CadDocument, id: string, points: Point2D[], closed = false): SplineEntity {
  return {
    ...makeBaseProps(doc),
    id,
    type: 'spline',
    layer: 'CURVE_LAYER',
    color: '#22aaee',
    colorAci: 140,
    colorTrueColor: true,
    linetype: 'DASHED',
    linetypeName: 'DASHED_CUSTOM',
    lineweight: 0.35,
    ltscale: 1.5,
    transparency: 0.2,
    plotStyleName: 'StyleB',
    points,
    closed,
    mode: 'fit',
    degree: 3,
  };
}

function polylineTotalLength(pl: PolylineEntity): number {
  return decomposePolyline(pl.vertices, pl.closed).reduce(
    (sum, pc) => sum + (pc.kind === 'line' ? dist(pc.p1, pc.p2) : arcLength(pc.arc)),
    0,
  );
}

function splineApproxLength(sp: SplineEntity): number {
  const pts = sampleSplineEntity(sp, 24);
  let total = 0;
  const count = sp.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    total += dist(pts[i], pts[(i + 1) % pts.length]);
  }
  return total;
}

describe('Point 5: LENGTHEN on open polylines and splines', () => {
  it('lengthens and shortens open straight polylines (Delta, Percent, Total) preserving style', () => {
    const doc = makeDoc([]);
    // (0,0) -> (50,0) -> (50,40), total length = 90
    const pl = styledPolyline(doc, 'pl1', [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 40 }], false);
    doc.entities = [pl];

    // Delta +20 near end (50,38) -> end becomes (50,60), length = 110
    const extEnd = lengthenEntity(pl, 'delta', 20, { x: 50, y: 38 }) as PolylineEntity;
    expect(extEnd).not.toBeNull();
    expect(polylineTotalLength(extEnd)).toBeCloseTo(110, 5);
    expect(dist(extEnd.vertices[0], { x: 0, y: 0 })).toBeLessThan(1e-6);
    expect(dist(extEnd.vertices[2], { x: 50, y: 60 })).toBeLessThan(1e-6);
    expect(extEnd.layer).toBe('CURVE_LAYER');
    expect(extEnd.colorAci).toBe(140);
    expect(extEnd.colorTrueColor).toBe(true);
    expect(extEnd.linetypeName).toBe('DASHED_CUSTOM');
    expect(extEnd.width).toBe(0.5);

    // Delta +15 near start (2,0) -> start becomes (-15,0), length = 105
    const extStart = lengthenEntity(pl, 'delta', 15, { x: 2, y: 0 }) as PolylineEntity;
    expect(extStart).not.toBeNull();
    expect(polylineTotalLength(extStart)).toBeCloseTo(105, 5);
    expect(dist(extStart.vertices[0], { x: -15, y: 0 })).toBeLessThan(1e-6);
    expect(dist(extStart.vertices[2], { x: 50, y: 40 })).toBeLessThan(1e-6);

    // Delta -50 near end -> cuts past corner (50,0) into first segment: (0,0) -> (40,0), length = 40
    const shortEnd = lengthenEntity(pl, 'delta', -50, { x: 50, y: 38 }) as PolylineEntity;
    expect(shortEnd).not.toBeNull();
    expect(polylineTotalLength(shortEnd)).toBeCloseTo(40, 5);
    expect(shortEnd.vertices).toHaveLength(2);
    expect(dist(shortEnd.vertices[0], { x: 0, y: 0 })).toBeLessThan(1e-6);
    expect(dist(shortEnd.vertices[1], { x: 40, y: 0 })).toBeLessThan(1e-6);

    // Percent 150% near end -> length = 135 -> end at (50, 85)
    const pct = lengthenEntity(pl, 'percent', 150, { x: 50, y: 38 }) as PolylineEntity;
    expect(polylineTotalLength(pct)).toBeCloseTo(135, 5);
    expect(dist(pct.vertices[2], { x: 50, y: 85 })).toBeLessThan(1e-5);

    // Total 70 near start -> cuts 20 from start -> (20,0) -> (50,0) -> (50,40)
    const tot = lengthenEntity(pl, 'total', 70, { x: 5, y: 0 }) as PolylineEntity;
    expect(polylineTotalLength(tot)).toBeCloseTo(70, 5);
    expect(dist(tot.vertices[0], { x: 20, y: 0 })).toBeLessThan(1e-5);
  });

  it('preserves exact center and radius when lengthening or shortening a polyline ending or starting with an arc (CCW & CW)', () => {
    const doc = makeDoc([]);
    // Straight (0,0)->(20,0) followed by CCW semicircle (20,0)->(40,0) with bulge=1 (center (30,0), R=10, arcLen=10*pi)
    const plArcEnd = styledPolyline(doc, 'pl-arc-end', [{ x: 0, y: 0 }, { x: 20, y: 0, bulge: 1 }, { x: 40, y: 0 }], false);
    const origArc = bulgeToArc(plArcEnd.vertices[1], plArcEnd.vertices[2], plArcEnd.vertices[1].bulge!)!;
    expect(dist(origArc.center, { x: 30, y: 0 })).toBeLessThan(1e-6);
    expect(origArc.radius).toBeCloseTo(10, 6);
    const origLen = 20 + 10 * Math.PI;

    // Lengthen +5 at the arc end -> new length = origLen + 5, EXACT same center (30,0) and radius 10
    const ext = lengthenEntity(plArcEnd, 'delta', 5, { x: 40, y: 0 }) as PolylineEntity;
    expect(ext).not.toBeNull();
    expect(polylineTotalLength(ext)).toBeCloseTo(origLen + 5, 4);
    const extArc = bulgeToArc(ext.vertices[1], ext.vertices[2], ext.vertices[1].bulge!)!;
    expect(dist(extArc.center, origArc.center)).toBeLessThan(1e-5);
    expect(extArc.radius).toBeCloseTo(origArc.radius, 5);
    // Expected end angle: orig endAngle = 0, CCW + 5/10 = +0.5 rad -> (30 + 10*cos(0.5), 10*sin(0.5))
    expect(dist(ext.vertices[2], { x: 30 + 10 * Math.cos(0.5), y: 10 * Math.sin(0.5) })).toBeLessThan(1e-4);

    // Shorten -5 at the arc end -> new length = origLen - 5, EXACT same center (30,0) and radius 10
    const sh = lengthenEntity(plArcEnd, 'delta', -5, { x: 40, y: 0 }) as PolylineEntity;
    expect(sh).not.toBeNull();
    expect(polylineTotalLength(sh)).toBeCloseTo(origLen - 5, 4);
    const shArc = bulgeToArc(sh.vertices[1], sh.vertices[2], sh.vertices[1].bulge!)!;
    expect(dist(shArc.center, origArc.center)).toBeLessThan(1e-5);
    expect(shArc.radius).toBeCloseTo(origArc.radius, 5);

    // CW arc at start of polyline (bulge = -1): (0,0)->(20,0) CW (center (10,0), R=10) then (20,0)->(40,0)
    const plArcStart = styledPolyline(doc, 'pl-arc-start', [{ x: 0, y: 0, bulge: -1 }, { x: 20, y: 0 }, { x: 40, y: 0 }], false);
    const origStartArc = bulgeToArc(plArcStart.vertices[0], plArcStart.vertices[1], -1)!;
    const extStart = lengthenEntity(plArcStart, 'delta', 5, { x: 0, y: 0 }) as PolylineEntity;
    expect(extStart).not.toBeNull();
    expect(polylineTotalLength(extStart)).toBeCloseTo(origLen + 5, 4);
    const newStartArc = bulgeToArc(extStart.vertices[0], extStart.vertices[1], extStart.vertices[0].bulge!)!;
    expect(dist(newStartArc.center, origStartArc.center)).toBeLessThan(1e-5);
    expect(newStartArc.radius).toBeCloseTo(origStartArc.radius, 5);

    // Extending arc segment past full 360 deg must be rejected
    expect(lengthenEntity(plArcEnd, 'delta', 100, { x: 40, y: 0 })).toBeNull();
  });

  it('lengthens and shortens open splines (fit and CV) smoothly along end tangents', () => {
    const doc = makeDoc([]);
    const sp = styledSpline(doc, 'sp1', [{ x: 0, y: 0 }, { x: 50, y: 30 }, { x: 100, y: 0 }], false);
    const origLen = splineApproxLength(sp);

    // Delta +20 at end
    const extEnd = lengthenEntity(sp, 'delta', 20, { x: 95, y: 3 }) as SplineEntity;
    expect(extEnd).not.toBeNull();
    expect(extEnd.type).toBe('spline');
    expect(extEnd.closed).toBe(false);
    expect(splineApproxLength(extEnd)).toBeCloseTo(origLen + 20, 0);
    // Original start untouched
    expect(dist(extEnd.points[0], { x: 0, y: 0 })).toBeLessThan(1e-3);
    // Extended end advances further past x=100, y<0 along downward-right end tangent
    const endPt = extEnd.points[extEnd.points.length - 1];
    expect(endPt.x).toBeGreaterThan(105);
    expect(endPt.y).toBeLessThan(-5);
    expect(extEnd.layer).toBe('CURVE_LAYER');
    expect(extEnd.colorAci).toBe(140);

    // Delta -20 at end
    const shEnd = lengthenEntity(sp, 'delta', -20, { x: 95, y: 3 }) as SplineEntity;
    expect(shEnd).not.toBeNull();
    expect(splineApproxLength(shEnd)).toBeCloseTo(origLen - 20, 0);

    // Delta +15 at start
    const extStart = lengthenEntity(sp, 'delta', 15, { x: 5, y: 3 }) as SplineEntity;
    expect(extStart).not.toBeNull();
    expect(splineApproxLength(extStart)).toBeCloseTo(origLen + 15, 0);
    expect(extStart.points[0].x).toBeLessThan(-4);
    expect(dist(extStart.points[extStart.points.length - 1], { x: 100, y: 0 })).toBeLessThan(1e-3);
  });

  it('gives honest command error messages for closed objects, over-shortening, and full-circle arcs, and runs via LENGTHEN CLI', () => {
    const doc = makeDoc([]);
    const openPl = styledPolyline(doc, 'opl', [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 40 }], false);
    const closedPl = styledPolyline(
      doc,
      'cpl',
      [{ x: 100, y: 0 }, { x: 140, y: 0 }, { x: 140, y: 40 }, { x: 100, y: 40 }],
      true,
    );
    const closedSp = styledSpline(
      doc,
      'csp',
      [{ x: 200, y: 0 }, { x: 230, y: 30 }, { x: 260, y: 0 }, { x: 230, y: -30 }],
      true,
    );
    const openSp = styledSpline(doc, 'osp', [{ x: 0, y: 80 }, { x: 50, y: 110 }, { x: 100, y: 80 }], false);
    doc.entities = [openPl, closedPl, closedSp, openSp];

    // Command flow: LENGTHEN -> DE -> 20 -> click openPl & openSp
    let st = startCommand('LENGTHEN', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'DE', doc, null, 2).nextState!;
    st = handleCommandInput(st, '20', doc, null, 2).nextState!;

    const rPl = handleCommandPoint(st, { x: 50, y: 38 }, doc, 5);
    expect(rPl.docPatch).toBeDefined();
    expect(rPl.pushUndo).toBe(true);
    expect(rPl.logs).toEqual(['LENGTHEN (delta=20): Updated polyline.']);
    const afterPl = rPl.docPatch!(doc);
    const plAfter = afterPl.entities.find((e) => e.id === 'opl') as PolylineEntity;
    expect(dist(plAfter.vertices[2], { x: 50, y: 60 })).toBeLessThan(1e-5);

    const rSp = handleCommandPoint(st, { x: 95, y: 83 }, afterPl, 6);
    expect(rSp.docPatch).toBeDefined();
    expect(rSp.logs).toEqual(['LENGTHEN (delta=20): Updated spline.']);

    // Closed polyline & closed spline give honest closed error
    const rClosedPl = handleCommandPoint(st, { x: 120, y: 0 }, doc, 5);
    expect(rClosedPl.docPatch).toBeUndefined();
    expect(rClosedPl.logs).toEqual(['LENGTHEN: Closed objects cannot be lengthened — use BREAK first to open it.']);

    const rClosedSp = handleCommandPoint(st, { x: 230, y: 30 }, doc, 6);
    expect(rClosedSp.docPatch).toBeUndefined();
    expect(rClosedSp.logs).toEqual(['LENGTHEN: Closed objects cannot be lengthened — use BREAK first to open it.']);

    // Over-shortening gives honest length > 0 error
    let stNeg = handleCommandInput(st, 'DE', doc, null, 2).nextState!;
    stNeg = handleCommandInput(stNeg, '-500', doc, null, 2).nextState!;
    const rShort = handleCommandPoint(stNeg, { x: 50, y: 38 }, doc, 5);
    expect(rShort.docPatch).toBeUndefined();
    expect(rShort.logs).toEqual(['LENGTHEN: New length must be greater than zero.']);
  });

  it('works across mm, cm, in, negative/large coords, rotated/mirrored curves, DXF/DWG round-trip, and translates all 13 UI languages', async () => {
    const cases: Array<{ units: CadUnit; ox: number; oy: number; s: number }> = [
      { units: 'mm', ox: -400, oy: -250, s: 1 },
      { units: 'cm', ox: 15, oy: -8, s: 0.4 },
      { units: 'in', ox: -3, oy: 2, s: 0.1 },
      { units: 'mm', ox: 1_000_000, oy: -500_000, s: 2 },
    ];
    for (const tc of cases) {
      const doc = makeDoc([], tc.units);
      const basePl = styledPolyline(
        doc,
        'pl',
        [
          { x: tc.ox, y: tc.oy },
          { x: tc.ox + 20 * tc.s, y: tc.oy, bulge: 1 },
          { x: tc.ox + 40 * tc.s, y: tc.oy },
        ],
        false,
      );
      const rotPl = rotateEntity(basePl, { x: tc.ox, y: tc.oy }, Math.PI / 5) as PolylineEntity;
      const mirSp = mirrorEntity(
        styledSpline(
          doc,
          'sp',
          [
            { x: tc.ox, y: tc.oy + 50 * tc.s },
            { x: tc.ox + 30 * tc.s, y: tc.oy + 70 * tc.s },
            { x: tc.ox + 60 * tc.s, y: tc.oy + 50 * tc.s },
          ],
          false,
        ),
        { x: tc.ox, y: tc.oy },
        { x: tc.ox, y: tc.oy + 10 },
      ) as SplineEntity;

      const origArc = bulgeToArc(rotPl.vertices[1], rotPl.vertices[2], rotPl.vertices[1].bulge!)!;
      const origPlLen = polylineTotalLength(rotPl);
      const origSpLen = splineApproxLength(mirSp);
      const delta = 5 * tc.s;

      const nextPl = lengthenEntity(rotPl, 'delta', delta, rotPl.vertices[2]) as PolylineEntity;
      const nextSp = lengthenEntity(mirSp, 'delta', delta, mirSp.points[2]) as SplineEntity;
      expect(polylineTotalLength(nextPl)).toBeCloseTo(origPlLen + delta, 3);
      const nextArc = bulgeToArc(nextPl.vertices[1], nextPl.vertices[2], nextPl.vertices[1].bulge!)!;
      expect(dist(nextArc.center, origArc.center)).toBeLessThan(1e-3);
      expect(nextArc.radius).toBeCloseTo(origArc.radius, 3);
      expect(splineApproxLength(nextSp)).toBeCloseTo(origSpLen + delta, 0);

      const savedDoc = makeDoc([nextPl, nextSp], tc.units);
      const dxfBack = parseDxf(writeDxf(savedDoc), `len-${tc.units}.dxf`);
      const dxfPl = dxfBack.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
      const dxfSp = dxfBack.entities.find((e): e is SplineEntity => e.type === 'spline')!;
      expect(polylineTotalLength(dxfPl)).toBeCloseTo(origPlLen + delta, 2);
      expect(dxfPl.layer).toBe('CURVE_LAYER');
      expect(dxfSp).toBeDefined();

      if (tc.units === 'mm' || tc.units === 'in') {
        const dwgBack = (await parseDwg(writeDwgR2000(savedDoc), `len-${tc.units}.dwg`)).doc;
        const dwgPls = dwgBack.entities.filter((e): e is PolylineEntity => e.type === 'polyline');
        expect(dwgPls.length).toBeGreaterThanOrEqual(2);
        const matchPl = dwgPls.find((p) => Math.abs(polylineTotalLength(p) - (origPlLen + delta)) < 0.05);
        expect(matchPl).toBeDefined();
      }
    }

    const langs = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
    await Promise.all(langs.map((l) => loadAppLanguage(l)));
    for (const msg of [
      'LENGTHEN: Click an open line, arc, polyline, or spline.',
      'LENGTHEN: Closed objects cannot be lengthened — use BREAK first to open it.',
      'LENGTHEN: New length must be greater than zero.',
      'LENGTHEN: Arc cannot be lengthened to a full circle.',
      'LENGTHEN (delta=20): Updated polyline.',
      'LENGTHEN (delta=20): Updated spline.',
      'LENGTHEN (delta=20): Updated polyline (removed 1 invalidated constraint(s)).',
      'LENGTHEN (delta=20): Updated spline (removed 1 invalidated constraint(s)).',
    ]) {
      for (const lang of langs) {
        expect(commandHistoryLine(msg, lang), `${lang}: ${msg}`).not.toBe(msg);
      }
    }
  });
});
