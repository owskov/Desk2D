import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  type CadDocument,
  type EllipseEntity,
  type LineEntity,
  type SplineEntity,
} from './types';
import { breakEntityAtPoints, extendEntityAtPoint, trimEntityAtPoint } from './modifyOps';
import { exportDocumentToSvg } from '../export/svgExporter';
import { pointOnEllipse } from '../geom/index';

const baseProps = {
  layer: '0',
  color: 'BYLAYER',
  linetype: 'BYLAYER' as const,
  lineweight: -1,
  ltscale: 1,
};

function makeDoc(entities: CadDocument['entities'], units: CadDocument['settings']['units'] = 'mm'): CadDocument {
  const doc = createBlankDocument();
  return {
    ...doc,
    settings: { ...doc.settings, units },
    entities,
  };
}

describe('ELLIPSE TRIM, EXTEND, and BREAK (modifyOps)', () => {
  it('trims a full ellipse between two cutting lines into an exact elliptical arc', () => {
    const el: EllipseEntity = {
      ...baseProps,
      id: 'el1',
      type: 'ellipse',
      center: { x: 0, y: 0 },
      rx: 20,
      ry: 10,
      rotation: 0,
    };
    const cutX: LineEntity = { ...baseProps, id: 'c1', type: 'line', p1: { x: -30, y: 0 }, p2: { x: 30, y: 0 } };
    const doc = makeDoc([el, cutX]);

    // Click top half (0, 10) -> removes upper half [0, PI], keeps lower half [PI, 2*PI]
    const res = trimEntityAtPoint(doc, el, { x: 0, y: 10 });
    expect(res).not.toBeNull();
    expect(res!.removeIds).toEqual(['el1']);
    expect(res!.addEntities).toHaveLength(1);
    const out = res!.addEntities[0] as EllipseEntity;
    expect(out.type).toBe('ellipse');
    expect(out.id).toBe('el1');
    expect(out.startAngle).toBeCloseTo(Math.PI, 4);
    expect(out.endAngle === 0 || Math.abs((out.endAngle ?? 0) - Math.PI * 2) < 1e-4).toBe(true);
  });

  it('trims an open elliptical arc in the middle into two elliptical arcs', () => {
    const el: EllipseEntity = {
      ...baseProps,
      id: 'el-arc',
      type: 'ellipse',
      center: { x: 0, y: 0 },
      rx: 20,
      ry: 10,
      rotation: 0,
      startAngle: 0,
      endAngle: Math.PI,
    };
    const cutL: LineEntity = { ...baseProps, id: 'cl', type: 'line', p1: { x: -10, y: -5 }, p2: { x: -10, y: 20 } };
    const cutR: LineEntity = { ...baseProps, id: 'cr', type: 'line', p1: { x: 10, y: -5 }, p2: { x: 10, y: 20 } };
    const doc = makeDoc([el, cutL, cutR]);

    const res = trimEntityAtPoint(doc, el, { x: 0, y: 10 });
    expect(res).not.toBeNull();
    expect(res!.addEntities).toHaveLength(2);
    const [a1, a2] = res!.addEntities as EllipseEntity[];
    expect(a1.type).toBe('ellipse');
    expect(a2.type).toBe('ellipse');
    // Exact x = 10 on rx = 20 -> cos(t) = 0.5 -> t = PI/3; x = -10 -> t = 2*PI/3
    expect(a1.startAngle).toBeCloseTo(0, 4);
    expect(a1.endAngle).toBeCloseTo(Math.PI / 3, 4);
    expect(a2.startAngle).toBeCloseTo((2 * Math.PI) / 3, 4);
    expect(a2.endAngle).toBeCloseTo(Math.PI, 4);
  });

  it('extends an open elliptical arc at both start and end to boundary lines and skips full ellipses', () => {
    const openEl: EllipseEntity = {
      ...baseProps,
      id: 'el-ext',
      type: 'ellipse',
      center: { x: 0, y: 0 },
      rx: 20,
      ry: 10,
      rotation: 0,
      startAngle: Math.PI / 3,
      endAngle: (2 * Math.PI) / 3,
    };
    const horizLine: LineEntity = { ...baseProps, id: 'b1', type: 'line', p1: { x: -30, y: 0 }, p2: { x: 30, y: 0 } };
    const doc = makeDoc([openEl, horizLine]);

    // Extend near start (x = +10, y = 8.66) -> reaches right axis t = 0
    const extStart = extendEntityAtPoint(doc, openEl, pointOnEllipse(openEl, Math.PI / 3)) as EllipseEntity | null;
    expect(extStart).not.toBeNull();
    expect(extStart!.startAngle === 0 || Math.abs((extStart!.startAngle ?? 0) - Math.PI * 2) < 1e-4).toBe(true);
    expect(extStart!.endAngle).toBeCloseTo((2 * Math.PI) / 3, 4);

    // Extend near end (x = -10, y = 8.66) -> reaches left axis t = PI
    const extEnd = extendEntityAtPoint(doc, openEl, pointOnEllipse(openEl, (2 * Math.PI) / 3)) as EllipseEntity | null;
    expect(extEnd).not.toBeNull();
    expect(extEnd!.startAngle).toBeCloseTo(Math.PI / 3, 4);
    expect(extEnd!.endAngle).toBeCloseTo(Math.PI, 4);

    // Full ellipse cannot be extended
    const fullEl: EllipseEntity = { ...openEl, id: 'el-full', startAngle: undefined, endAngle: undefined };
    expect(extendEntityAtPoint(makeDoc([fullEl, horizLine]), fullEl, { x: 20, y: 0 })).toBeNull();
  });

  it('breaks full and partial ellipses accurately at two points', () => {
    const fullEl: EllipseEntity = {
      ...baseProps,
      id: 'el-brk',
      type: 'ellipse',
      center: { x: 0, y: 0 },
      rx: 20,
      ry: 10,
      rotation: 0,
    };
    const broken = breakEntityAtPoints(fullEl, { x: 20, y: 0 }, { x: 0, y: 10 });
    expect(broken).not.toBeNull();
    expect(broken!).toHaveLength(1);
    const b0 = broken![0] as EllipseEntity;
    expect(b0.type).toBe('ellipse');
    expect(b0.startAngle).toBeCloseTo(Math.PI / 2, 3);
    expect(b0.endAngle === 0 || Math.abs((b0.endAngle ?? 0) - Math.PI * 2) < 1e-3).toBe(true);

    // Single-point break on full ellipse returns null (matches circle convention)
    expect(breakEntityAtPoints(fullEl, { x: 20, y: 0 }, { x: 20, y: 0 })).toBeNull();
  });
});

describe('SPLINE TRIM, EXTEND, and BREAK (modifyOps)', () => {
  it('trims an open fit spline between two vertical cutters into two open splines', () => {
    const sp: SplineEntity = {
      ...baseProps,
      id: 'sp1',
      type: 'spline',
      points: [
        { x: 0, y: 0 },
        { x: 30, y: 10 },
        { x: 60, y: -10 },
        { x: 90, y: 0 },
      ],
      closed: false,
      mode: 'fit',
      degree: 3,
    };
    const cut1: LineEntity = { ...baseProps, id: 'l1', type: 'line', p1: { x: 30, y: -30 }, p2: { x: 30, y: 30 } };
    const cut2: LineEntity = { ...baseProps, id: 'l2', type: 'line', p1: { x: 60, y: -30 }, p2: { x: 60, y: 30 } };
    const doc = makeDoc([sp, cut1, cut2]);

    const res = trimEntityAtPoint(doc, sp, { x: 45, y: 0 });
    expect(res).not.toBeNull();
    expect(res!.addEntities).toHaveLength(2);
    const [left, right] = res!.addEntities as SplineEntity[];
    expect(left.type).toBe('spline');
    expect(right.type).toBe('spline');
    expect(left.closed).toBe(false);
    expect(right.closed).toBe(false);
    expect(left.points[0].x).toBeCloseTo(0, 3);
    expect(left.points[left.points.length - 1].x).toBeCloseTo(30, 2);
    expect(right.points[0].x).toBeCloseTo(60, 2);
    expect(right.points[right.points.length - 1].x).toBeCloseTo(90, 3);
  });

  it('extends open fit and NURBS/CV splines cleanly to boundary lines without corrupting knots', () => {
    const fitSp: SplineEntity = {
      ...baseProps,
      id: 'sp-fit',
      type: 'spline',
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 20, y: 0 },
      ],
      closed: false,
      mode: 'fit',
      degree: 3,
    };
    const wall: LineEntity = { ...baseProps, id: 'w1', type: 'line', p1: { x: 50, y: -20 }, p2: { x: 50, y: 20 } };
    const extFit = extendEntityAtPoint(makeDoc([fitSp, wall]), fitSp, { x: 20, y: 0 }) as SplineEntity | null;
    expect(extFit).not.toBeNull();
    expect(extFit!.points[extFit!.points.length - 1].x).toBeCloseTo(50, 3);

    const cvSp: SplineEntity = {
      ...baseProps,
      id: 'sp-cv',
      type: 'spline',
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 20, y: 0 },
        { x: 30, y: 0 },
      ],
      closed: false,
      mode: 'cv',
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
    };
    const extCv = extendEntityAtPoint(makeDoc([cvSp, wall]), cvSp, { x: 30, y: 0 }) as SplineEntity | null;
    expect(extCv).not.toBeNull();
    expect(extCv!.mode).toBe('cv');
    expect(extCv!.degree).toBe(3);
    expect(extCv!.knots?.length).toBe(extCv!.points.length + 4);
    expect(extCv!.points[extCv!.points.length - 1].x).toBeCloseTo(50, 3);
  });

  it('breaks an open spline between two points into two smooth open splines', () => {
    const sp: SplineEntity = {
      ...baseProps,
      id: 'sp-brk',
      type: 'spline',
      points: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 100, y: 0 },
      ],
      closed: false,
      mode: 'fit',
      degree: 3,
    };
    const res = breakEntityAtPoints(sp, { x: 30, y: 0 }, { x: 70, y: 0 });
    expect(res).not.toBeNull();
    expect(res!).toHaveLength(2);
    const [s1, s2] = res! as SplineEntity[];
    expect(s1.points[s1.points.length - 1].x).toBeCloseTo(30, 1);
    expect(s2.points[0].x).toBeCloseTo(70, 1);
  });
});

describe('SVG export physical length units (svgExporter)', () => {
  const rectLine: LineEntity = { ...baseProps, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 50 } };

  it('emits 1:1 physical mm, cm, in, and converted m/ft dimensions by default', () => {
    const exactBox = { minX: 0, minY: 0, maxX: 100, maxY: 50 };
    const svgMm = exportDocumentToSvg(makeDoc([rectLine], 'mm'), { viewportBBox: exactBox });
    expect(svgMm).toContain('width="100mm" height="50mm"');
    expect(svgMm).toContain('data-desk2d-units="mm"');

    // Default padded export keeps exact 1:1 correspondence between viewBox and physical mm
    const svgMmPadded = exportDocumentToSvg(makeDoc([rectLine], 'mm'), { padding: 0 });
    expect(svgMmPadded).toContain('viewBox="-5 -55 110 60" width="110mm" height="60mm"');

    const svgIn = exportDocumentToSvg(makeDoc([rectLine], 'in'), { viewportBBox: exactBox });
    expect(svgIn).toContain('width="100in" height="50in"');
    expect(svgIn).toContain('data-desk2d-units="in"');

    const svgCm = exportDocumentToSvg(makeDoc([rectLine], 'cm'), { viewportBBox: exactBox });
    expect(svgCm).toContain('width="100cm" height="50cm"');

    const svgM = exportDocumentToSvg(makeDoc([rectLine], 'm'), { viewportBBox: exactBox });
    expect(svgM).toContain('width="100000mm" height="50000mm"');
    expect(svgM).toContain('data-desk2d-units="m"');

    const svgFt = exportDocumentToSvg(makeDoc([rectLine], 'ft'), { viewportBBox: exactBox });
    expect(svgFt).toContain('width="1200in" height="600in"');
    expect(svgFt).toContain('data-desk2d-units="ft"');

    const svgUnitless = exportDocumentToSvg(makeDoc([rectLine], 'mm'), { viewportBBox: exactBox, physicalUnits: false });
    expect(svgUnitless).toContain('width="100" height="50"');
  });
});
