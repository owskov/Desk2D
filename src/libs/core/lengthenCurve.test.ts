import { describe, expect, it } from 'vitest';
import {
  arcLength,
  bulgeToArc,
  decomposePolyline,
  dist,
  type Point2D,
  type PolylineVertex,
} from '@geom/index';
import {
  createBlankDocument,
  lengthenEntity,
  lengthenEntityDetailed,
  makeBaseProps,
  rotateEntity,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type PolylineEntity,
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

describe('Point 5: LENGTHEN on open polylines (splines refused safely)', () => {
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

  it('refuses open splines (fit and CV with knots/weights) unchanged across Delta, negative Delta, Percent, Total, and preselection', () => {
    const doc = makeDoc([]);
    const fitSp = styledSpline(
      doc,
      'sp-fit',
      [{ x: 0, y: 0 }, { x: 150, y: 120 }, { x: 350, y: -40 }, { x: 520, y: 80 }],
      false,
    );
    const cvSp: SplineEntity = {
      ...styledSpline(
        doc,
        'sp-cv',
        [{ x: 0, y: 200 }, { x: 120, y: 340 }, { x: 260, y: 160 }, { x: 420, y: 260 }],
        false,
      ),
      mode: 'cv',
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      weights: [1, 1.5, 0.8, 1],
    };
    const closedSp = styledSpline(
      doc,
      'sp-closed',
      [{ x: 600, y: 0 }, { x: 630, y: 30 }, { x: 660, y: 0 }, { x: 630, y: -30 }],
      true,
    );
    doc.entities = [fitSp, cvSp, closedSp];
    const fitSnap = JSON.stringify(fitSp);
    const cvSnap = JSON.stringify(cvSp);

    // Direct engine API: every mode leaves fit, CV, and closed splines unsupported & unchanged
    for (const sp of [fitSp, cvSp, closedSp]) {
      const pt = sp.points[sp.points.length - 1];
      for (const [mode, val] of [
        ['delta', 10],
        ['delta', -10],
        ['percent', 150],
        ['total', 300],
      ] as const) {
        expect(lengthenEntityDetailed(sp, mode, val, pt)).toEqual({ entity: null, reason: 'unsupported' });
        expect(lengthenEntity(sp, mode, val, pt)).toBeNull();
      }
    }

    // CLI flow: Delta (+10, -10), Percent (150), Total (300), both verb-first and with spline preselected
    for (const preselected of [new Set<string>(), new Set<string>(['sp-fit', 'sp-cv'])]) {
      for (const [kw, valText] of [
        ['DE', '10'],
        ['DE', '-10'],
        ['P', '150'],
        ['T', '300'],
      ] as const) {
        let st = startCommand('LENGTHEN', doc, preselected).nextState!;
        expect(st.prompt).not.toMatch(/spline/i);
        st = handleCommandInput(st, kw, doc, null, 2).nextState!;
        st = handleCommandInput(st, valText, doc, null, 2).nextState!;
        expect(st.prompt).not.toMatch(/spline/i);

        for (const [sp, clickPt] of [
          [fitSp, { x: 515, y: 78 }],
          [cvSp, { x: 418, y: 259 }],
        ] as const) {
          const res = handleCommandPoint(st, clickPt, doc, 10);
          expect(res.docPatch).toBeUndefined();
          expect(res.logs).toEqual(['LENGTHEN: Click an open line, arc, or polyline.']);
          expect(JSON.stringify(doc.entities.find((e) => e.id === sp.id))).toBe(sp.id === 'sp-fit' ? fitSnap : cvSnap);
        }
      }
    }
  });

  it('gives honest command error messages for closed objects, over-shortening, full-circle arcs, and splines via LENGTHEN CLI', () => {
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

    // Command flow: LENGTHEN -> DE -> 20 -> click openPl (updates) & openSp (refused unchanged)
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
    expect(rSp.docPatch).toBeUndefined();
    expect(rSp.logs).toEqual(['LENGTHEN: Click an open line, arc, or polyline.']);

    // Closed polyline gives honest closed error; closed spline is refused as unsupported
    const rClosedPl = handleCommandPoint(st, { x: 120, y: 0 }, doc, 5);
    expect(rClosedPl.docPatch).toBeUndefined();
    expect(rClosedPl.logs).toEqual(['LENGTHEN: Closed objects cannot be lengthened — use BREAK first to open it.']);

    const rClosedSp = handleCommandPoint(st, { x: 230, y: 30 }, doc, 6);
    expect(rClosedSp.docPatch).toBeUndefined();
    expect(rClosedSp.logs).toEqual(['LENGTHEN: Click an open line, arc, or polyline.']);

    // Over-shortening gives honest length > 0 error
    let stNeg = handleCommandInput(st, 'DE', doc, null, 2).nextState!;
    stNeg = handleCommandInput(stNeg, '-500', doc, null, 2).nextState!;
    const rShort = handleCommandPoint(stNeg, { x: 50, y: 38 }, doc, 5);
    expect(rShort.docPatch).toBeUndefined();
    expect(rShort.logs).toEqual(['LENGTHEN: New length must be greater than zero.']);
  });

  it('works across mm, cm, in, negative/large coords, rotated polylines, DXF/DWG round-trip, and translates all 13 UI languages', async () => {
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

      const origArc = bulgeToArc(rotPl.vertices[1], rotPl.vertices[2], rotPl.vertices[1].bulge!)!;
      const origPlLen = polylineTotalLength(rotPl);
      const delta = 5 * tc.s;

      const nextPl = lengthenEntity(rotPl, 'delta', delta, rotPl.vertices[2]) as PolylineEntity;
      expect(polylineTotalLength(nextPl)).toBeCloseTo(origPlLen + delta, 3);
      const nextArc = bulgeToArc(nextPl.vertices[1], nextPl.vertices[2], nextPl.vertices[1].bulge!)!;
      expect(dist(nextArc.center, origArc.center)).toBeLessThan(1e-3);
      expect(nextArc.radius).toBeCloseTo(origArc.radius, 3);

      const savedDoc = makeDoc([nextPl], tc.units);
      const dxfBack = parseDxf(writeDxf(savedDoc), `len-${tc.units}.dxf`);
      const dxfPl = dxfBack.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
      expect(polylineTotalLength(dxfPl)).toBeCloseTo(origPlLen + delta, 2);
      expect(dxfPl.layer).toBe('CURVE_LAYER');

      if (tc.units === 'mm' || tc.units === 'in') {
        const dwgBack = (await parseDwg(writeDwgR2000(savedDoc), `len-${tc.units}.dwg`)).doc;
        const dwgPls = dwgBack.entities.filter((e): e is PolylineEntity => e.type === 'polyline');
        expect(dwgPls.length).toBeGreaterThanOrEqual(1);
        const matchPl = dwgPls.find((p) => Math.abs(polylineTotalLength(p) - (origPlLen + delta)) < 0.05);
        expect(matchPl).toBeDefined();
      }
    }

    const langs = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
    await Promise.all(langs.map((l) => loadAppLanguage(l)));
    for (const msg of [
      'LENGTHEN: Click an open line, arc, or polyline.',
      'LENGTHEN: Closed objects cannot be lengthened — use BREAK first to open it.',
      'LENGTHEN: New length must be greater than zero.',
      'LENGTHEN: Arc cannot be lengthened to a full circle.',
      'LENGTHEN (delta=20): Updated polyline.',
      'LENGTHEN (delta=20): Updated polyline (removed 1 invalidated constraint(s)).',
    ]) {
      for (const lang of langs) {
        expect(commandHistoryLine(msg, lang), `${lang}: ${msg}`).not.toBe(msg);
      }
    }
  });
});
