import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  explodeEntity,
  getEntityMetrics,
  makeBaseProps,
  offsetEntity,
  resolveCommandName,
  type CadDocument,
  type CadEntity,
  type PolylineEntity,
} from '@core/index';
import { bulgeToArc } from '@geom/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg, writeDwgR2000WithReport } from '@dwg/index';
import { exportDocumentToPdf } from '@export/index';
import { cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from '../libs/laser/laserCleanup';
import { handleCommandPoint, startCommand } from './commandRunner';
import { cpuNow } from '../test-support/cpuTime';

const QUARTER_BULGE = Math.tan(Math.PI / 8); // sqrt(2) - 1

function runBoundary(doc: CadDocument, pt: { x: number; y: number }) {
  const state = startCommand(resolveCommandName('BOUNDARY')!, doc, new Set()).nextState!;
  return handleCommandPoint(state, pt, doc, 0);
}

function runHatch(doc: CadDocument, pt: { x: number; y: number }) {
  const state = startCommand(resolveCommandName('HATCH')!, doc, new Set()).nextState!;
  return handleCommandPoint(state, pt, doc, 0);
}

function makeRoundedPlateDoc(
  units: 'mm' | 'cm' | 'in',
  W: number,
  H: number,
  R: number,
  gap?: { kind: 'line' | 'arc'; size: number },
): CadDocument {
  const doc = createBlankDocument(`plate-${units}`, units);
  const base = () => makeBaseProps(doc);
  const lineEndY = gap?.kind === 'line' ? H - R - gap.size : H - R;
  const arcEndAngle = gap?.kind === 'arc' ? Math.PI / 2 - gap.size / R : Math.PI / 2;
  doc.entities = [
    { ...base(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: W, y: 0 } },
    { ...base(), type: 'line', p1: { x: W, y: 0 }, p2: { x: W, y: lineEndY } },
    {
      ...base(),
      type: 'arc',
      center: { x: W - R, y: H - R },
      radius: R,
      startAngle: 0,
      endAngle: arcEndAngle,
      clockwise: false,
    },
    { ...base(), type: 'line', p1: { x: W - R, y: H }, p2: { x: 0, y: H } },
    { ...base(), type: 'line', p1: { x: 0, y: H }, p2: { x: 0, y: 0 } },
  ];
  return doc;
}

function arcsOfPolyline(pl: PolylineEntity) {
  const n = pl.vertices.length;
  const count = pl.closed ? n : n - 1;
  const arcs: NonNullable<ReturnType<typeof bulgeToArc>>[] = [];
  for (let i = 0; i < count; i++) {
    const a = pl.vertices[i];
    const b = pl.vertices[(i + 1) % n];
    if (a.bulge && Math.abs(a.bulge) > 1e-7) {
      const arc = bulgeToArc(a, b, a.bulge);
      if (arc) arcs.push(arc);
    }
  }
  return arcs;
}

describe('BOUNDARY with true arcs (boundary-buer-01)', () => {
  it.each([
    { units: 'mm' as const, W: 200, H: 100, R: 20 },
    { units: 'cm' as const, W: 20, H: 10, R: 2 },
    { units: 'in' as const, W: 8, H: 4, R: 0.75 },
  ])('produces a 5-vertex polyline with true quarter-circle arc and exact area/perimeter in $units', ({ units, W, H, R }) => {
    const doc = makeRoundedPlateDoc(units, W, H, R);
    const res = runBoundary(doc, { x: W * 0.4, y: H * 0.5 });
    expect(res.docPatch).toBeDefined();
    const after = res.docPatch!(doc);
    const pl = after.entities[after.entities.length - 1] as PolylineEntity;
    expect(pl.type).toBe('polyline');
    expect(pl.closed).toBe(true);
    expect(pl.vertices).toHaveLength(5);

    const arcs = arcsOfPolyline(pl);
    expect(arcs).toHaveLength(1);
    expect(arcs[0].radius).toBeCloseTo(R, 6);
    expect(arcs[0].center.x).toBeCloseTo(W - R, 6);
    expect(arcs[0].center.y).toBeCloseTo(H - R, 6);

    // Original endpoints preserved
    const expectedCorners = [
      { x: 0, y: 0 },
      { x: W, y: 0 },
      { x: W, y: H - R },
      { x: W - R, y: H },
      { x: 0, y: H },
    ];
    for (const c of expectedCorners) {
      expect(pl.vertices.some((v) => Math.hypot(v.x - c.x, v.y - c.y) < 1e-6)).toBe(true);
    }

    // Exact area and perimeter matching FACIT.md
    const expectedArea = W * H - R * R * (1 - Math.PI / 4);
    const expectedPerimeter = 2 * W + 2 * H - 2 * R + (Math.PI * R) / 2;
    const m = getEntityMetrics(pl, after);
    expect(m.area).toBeCloseTo(expectedArea, 5);
    expect(m.perimeter).toBeCloseTo(expectedPerimeter, 5);
  });

  it('traces partial arc and partial line when another line crosses the contour', () => {
    const doc = makeRoundedPlateDoc('mm', 200, 100, 20);
    // Vertical cutter x = 190 cuts the quarter arc at 60 deg (190, 80 + sqrt(300)) and bottom line at (190, 0)
    doc.entities.push({ ...makeBaseProps(doc), type: 'line', p1: { x: 190, y: -10 }, p2: { x: 190, y: 120 } });

    const rightRes = runBoundary(doc, { x: 195, y: 40 });
    expect(rightRes.docPatch).toBeDefined();
    const rightPl = rightRes.docPatch!(doc).entities.at(-1) as PolylineEntity;
    expect(rightPl.vertices).toHaveLength(4);
    const rightArcs = arcsOfPolyline(rightPl);
    expect(rightArcs).toHaveLength(1);
    expect(rightArcs[0].radius).toBeCloseTo(20, 6);
    expect(rightArcs[0].center.x).toBeCloseTo(180, 6);
    expect(rightArcs[0].center.y).toBeCloseTo(80, 6);
    // 60 deg arc bulge = tan(15 deg)
    const rightBulge = rightPl.vertices.find((v) => v.bulge && Math.abs(v.bulge) > 1e-6)!.bulge!;
    expect(Math.abs(rightBulge)).toBeCloseTo(Math.tan(Math.PI / 12), 6);

    const leftRes = runBoundary(doc, { x: 100, y: 50 });
    expect(leftRes.docPatch).toBeDefined();
    const leftPl = leftRes.docPatch!(doc).entities.at(-1) as PolylineEntity;
    expect(leftPl.vertices).toHaveLength(5);
    const leftArcs = arcsOfPolyline(leftPl);
    expect(leftArcs).toHaveLength(1);
    expect(leftArcs[0].radius).toBeCloseTo(20, 6);
    // 30 deg arc bulge = tan(7.5 deg)
    const leftBulge = leftPl.vertices.find((v) => v.bulge && Math.abs(v.bulge) > 1e-6)!.bulge!;
    expect(Math.abs(leftBulge)).toBeCloseTo(Math.tan(Math.PI / 24), 6);
  });

  it('produces a true 2-arc closed polyline for a full circle, and preserves a polyline with bulges', () => {
    const doc = createBlankDocument('circle-and-pline', 'mm');
    doc.entities = [
      { ...makeBaseProps(doc), type: 'circle', center: { x: 50, y: 50 }, radius: 30 },
      {
        ...makeBaseProps(doc),
        type: 'polyline',
        closed: true,
        vertices: [
          { x: 150, y: 0 },
          { x: 250, y: 0 },
          { x: 250, y: 80, bulge: QUARTER_BULGE },
          { x: 230, y: 100 },
          { x: 150, y: 100 },
        ],
      },
    ];

    const cRes = runBoundary(doc, { x: 50, y: 50 });
    const cPl = cRes.docPatch!(doc).entities.at(-1) as PolylineEntity;
    expect(cPl.vertices).toHaveLength(2);
    expect(arcsOfPolyline(cPl)).toHaveLength(2);
    expect(arcsOfPolyline(cPl)[0].radius).toBeCloseTo(30, 6);
    expect(getEntityMetrics(cPl, doc).area).toBeCloseTo(Math.PI * 900, 4);
    expect(getEntityMetrics(cPl, doc).perimeter).toBeCloseTo(2 * Math.PI * 30, 4);

    const pRes = runBoundary(doc, { x: 190, y: 50 });
    const pPl = pRes.docPatch!(doc).entities.at(-1) as PolylineEntity;
    expect(pPl.vertices).toHaveLength(5);
    expect(arcsOfPolyline(pPl)).toHaveLength(1);
    expect(arcsOfPolyline(pPl)[0].radius).toBeCloseTo(20, 6);
  });

  it('handles islands/holes, blocks, ellipses, and splines cleanly', () => {
    // 1. Islands / holes: outer rounded plate + inner circular hole
    const doc = makeRoundedPlateDoc('mm', 200, 100, 20);
    doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: { x: 60, y: 50 }, radius: 15 });
    const outerPl = runBoundary(doc, { x: 140, y: 50 }).docPatch!(doc).entities.at(-1) as PolylineEntity;
    expect(outerPl.vertices).toHaveLength(5);
    expect(arcsOfPolyline(outerPl)).toHaveLength(1);
    const holePl = runBoundary(doc, { x: 60, y: 50 }).docPatch!(doc).entities.at(-1) as PolylineEntity;
    expect(holePl.vertices).toHaveLength(2);
    expect(arcsOfPolyline(holePl)).toHaveLength(2);
    expect(arcsOfPolyline(holePl)[0].radius).toBeCloseTo(15, 6);

    // 2. Block (INSERT) containing lines + quarter-circle arc
    const blkDoc = createBlankDocument('block-arc', 'mm');
    const b = () => makeBaseProps(blkDoc);
    blkDoc.blocks['PLATE_BLK'] = {
      name: 'PLATE_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...b(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
        { ...b(), type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 60 } },
        { ...b(), type: 'arc', center: { x: 80, y: 60 }, radius: 20, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
        { ...b(), type: 'line', p1: { x: 80, y: 80 }, p2: { x: 0, y: 80 } },
        { ...b(), type: 'line', p1: { x: 0, y: 80 }, p2: { x: 0, y: 0 } },
      ],
    };
    blkDoc.entities = [
      { ...b(), type: 'insert', blockName: 'PLATE_BLK', position: { x: 30, y: 40 }, scaleX: 1, scaleY: 1, rotation: 0 },
    ];
    const blkPl = runBoundary(blkDoc, { x: 70, y: 70 }).docPatch!(blkDoc).entities.at(-1) as PolylineEntity;
    expect(blkPl.vertices).toHaveLength(5);
    const blkArcs = arcsOfPolyline(blkPl);
    expect(blkArcs).toHaveLength(1);
    expect(blkArcs[0].radius).toBeCloseTo(20, 6);
    expect(blkArcs[0].center.x).toBeCloseTo(110, 6);
    expect(blkArcs[0].center.y).toBeCloseTo(100, 6);

    // 3. Full ellipse (accurate approximation) + mixed contour with circular arc & spline (only spline approximated)
    const elDoc = createBlankDocument('ellipse-spline', 'mm');
    elDoc.entities = [
      { ...makeBaseProps(elDoc), type: 'ellipse', center: { x: 0, y: 0 }, rx: 50, ry: 30, rotation: 0 },
    ];
    const elPl = runBoundary(elDoc, { x: 0, y: 0 }).docPatch!(elDoc).entities.at(-1) as PolylineEntity;
    expect(getEntityMetrics(elPl, elDoc).area!).toBeCloseTo(Math.PI * 50 * 30, 0);

    const mixDoc = createBlankDocument('mix-spline-arc', 'mm');
    const mb = () => makeBaseProps(mixDoc);
    mixDoc.entities = [
      { ...mb(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...mb(), type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 60 } },
      { ...mb(), type: 'arc', center: { x: 80, y: 60 }, radius: 20, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
      { ...mb(), type: 'spline', points: [{ x: 80, y: 80 }, { x: 40, y: 95 }, { x: 0, y: 80 }], closed: false, mode: 'fit' },
      { ...mb(), type: 'line', p1: { x: 0, y: 80 }, p2: { x: 0, y: 0 } },
    ];
    const mixPl = runBoundary(mixDoc, { x: 50, y: 40 }).docPatch!(mixDoc).entities.at(-1) as PolylineEntity;
    const mixArcs = arcsOfPolyline(mixPl);
    expect(mixArcs).toHaveLength(1);
    expect(mixArcs[0].radius).toBeCloseTo(20, 6);
  });

  it('reports open gap location & marker on a contour with an arc, and bridges it cleanly with HPGAPTOL keeping the true arc', () => {
    for (const kind of ['line', 'arc'] as const) {
      const doc = makeRoundedPlateDoc('mm', 200, 100, 20, { kind, size: 0.5 });
      doc.settings.hatchGapTolerance = 0;

      const miss = runBoundary(doc, { x: 100, y: 50 });
      expect(miss.docPatch).toBeUndefined();
      expect(miss.logs?.[0]).toMatch(/Open gap near \(\d+\.\d{2}, \d+\.\d{2}\)\./);
      expect(miss.outcome?.gapPoints).toHaveLength(1);

      // Now bridge with HPGAPTOL = 1.0: must succeed AND keep the true arc R=20!
      doc.settings.hatchGapTolerance = 1.0;
      const hit = runBoundary(doc, { x: 100, y: 50 });
      expect(hit.docPatch).toBeDefined();
      expect(hit.logs?.[0]).toContain('gap-bridged');
      const pl = hit.docPatch!(doc).entities.at(-1) as PolylineEntity;
      const arcs = arcsOfPolyline(pl);
      expect(arcs).toHaveLength(1);
      expect(arcs[0].radius).toBeCloseTo(20, 5);
    }
  });

  it('OFFSET, EXPLODE, and LASERCLEAN after BOUNDARY preserve true arcs', () => {
    const doc = makeRoundedPlateDoc('mm', 200, 100, 20);
    const after = runBoundary(doc, { x: 100, y: 50 }).docPatch!(doc);
    const pl = after.entities.at(-1) as PolylineEntity;

    // 1. OFFSET outward by 5 mm -> R = 25 mm, same center (180, 80)
    const offOut = offsetEntity(pl, 5, { x: 250, y: 50 }) as PolylineEntity;
    expect(offOut?.type).toBe('polyline');
    const offArcs = arcsOfPolyline(offOut);
    expect(offArcs).toHaveLength(1);
    expect(offArcs[0].radius).toBeCloseTo(25, 5);
    expect(offArcs[0].center.x).toBeCloseTo(180, 5);
    expect(offArcs[0].center.y).toBeCloseTo(80, 5);

    // 2. EXPLODE -> 4 lines + 1 true arc R = 20
    const exploded = explodeEntity(pl, after) ?? [];
    expect(exploded.filter((e) => e.type === 'line')).toHaveLength(4);
    const expArcs = exploded.filter((e) => e.type === 'arc');
    expect(expArcs).toHaveLength(1);
    if (expArcs[0].type === 'arc') {
      expect(expArcs[0].radius).toBeCloseTo(20, 6);
      expect(expArcs[0].center.x).toBeCloseTo(180, 6);
      expect(expArcs[0].center.y).toBeCloseTo(80, 6);
    }

    // 3. Laser export (LASERCLEAN) on a doc containing only the BOUNDARY polyline keeps true arc bulge
    const laserDoc = createBlankDocument('laser-boundary', 'mm');
    laserDoc.entities = [pl];
    const profile = getDefaultLaserProfile();
    const clean = cleanDocumentForLaser(laserDoc, profile);
    const dxf = writeLaserDxf(clean, profile.output, 'laser').text;
    const reopened = parseDxf(dxf, 'laser-out.dxf');
    const hasTrueArc = reopened.entities.some(
      (e) =>
        (e.type === 'arc' && Math.abs(e.radius - 20) < 1e-3) ||
        (e.type === 'polyline' && arcsOfPolyline(e).some((a) => Math.abs(a.radius - 20) < 1e-3)),
    );
    expect(hasTrueArc).toBe(true);
  });

  it('merges synthetic split vertices from pruned spurs and handles arc-circle intersections', () => {
    // 1. Dangling spur line crossing the quarter arc -> spur pruned, synthetic vertex merged -> still 5 vertices!
    const spurDoc = makeRoundedPlateDoc('mm', 200, 100, 20);
    spurDoc.entities.push({ ...makeBaseProps(spurDoc), type: 'line', p1: { x: 180, y: 80 }, p2: { x: 215, y: 115 } });
    const spurPl = runBoundary(spurDoc, { x: 100, y: 50 }).docPatch!(spurDoc).entities.at(-1) as PolylineEntity;
    expect(spurPl.vertices).toHaveLength(5);
    expect(arcsOfPolyline(spurPl)).toHaveLength(1);
    expect(arcsOfPolyline(spurPl)[0].radius).toBeCloseTo(20, 6);

    // 2. Two overlapping circles (lens region) -> 2 vertices, 2 true circular arcs!
    const lensDoc = createBlankDocument('lens', 'mm');
    lensDoc.entities = [
      { ...makeBaseProps(lensDoc), type: 'circle', center: { x: 0, y: 0 }, radius: 20 },
      { ...makeBaseProps(lensDoc), type: 'circle', center: { x: 20, y: 0 }, radius: 20 },
    ];
    const lensPl = runBoundary(lensDoc, { x: 10, y: 0 }).docPatch!(lensDoc).entities.at(-1) as PolylineEntity;
    expect(lensPl.vertices).toHaveLength(2);
    const lensArcs = arcsOfPolyline(lensPl);
    expect(lensArcs).toHaveLength(2);
    expect(lensArcs[0].radius).toBeCloseTo(20, 6);
    expect(lensArcs[1].radius).toBeCloseTo(20, 6);
    // Exact lens area = 2 * R^2 * (pi/3 - sqrt(3)/4)
    const expectedLensArea = 2 * 400 * (Math.PI / 3 - Math.sqrt(3) / 4);
    expect(getEntityMetrics(lensPl, lensDoc).area!).toBeCloseTo(expectedLensArea, 4);
  });

  it('HATCH on the same loose arc contour keeps accurate area and survives DXF, DWG, and PDF export', async () => {
    const doc = makeRoundedPlateDoc('mm', 200, 100, 20);
    const res = runHatch(doc, { x: 100, y: 50 });
    expect(res.docPatch).toBeDefined();
    const after = res.docPatch!(doc);
    const hatch = after.entities.find((e) => e.type === 'hatch')!;
    expect(hatch).toBeDefined();
    const expectedArea = 200 * 100 - 20 * 20 * (1 - Math.PI / 4);
    expect(getEntityMetrics(hatch, after).area!).toBeCloseTo(expectedArea, 1);

    // DXF roundtrip
    const dxfBack = parseDxf(writeDxf(after), 'hatch-arc.dxf');
    const dxfHatch = dxfBack.entities.find((e) => e.type === 'hatch')!;
    expect(dxfHatch).toBeDefined();
    expect(getEntityMetrics(dxfHatch, dxfBack).area!).toBeCloseTo(expectedArea, 0);

    // DWG roundtrip: the pattern remains editable inside the rounded contour
    const dwgBytes = writeDwgR2000WithReport(after).bytes;
    const dwgBack = (await parseDwg(dwgBytes, 'hatch-arc.dwg')).doc;
    expect(dwgBack.entities).toHaveLength(after.entities.length);
    const dwgHatch = dwgBack.entities.find(e => e.type === 'hatch')!;
    expect(dwgHatch.pattern).toBe(dxfHatch.pattern);
    expect(getEntityMetrics(dwgHatch, dwgBack).area!).toBeCloseTo(expectedArea, 0);
    // And BOUNDARY polyline itself survives DWG roundtrip with exact 5 vertices & true R=20 arc!
    const bDoc = runBoundary(doc, { x: 100, y: 50 }).docPatch!(doc);
    const bDwgBack = (await parseDwg(writeDwgR2000WithReport(bDoc).bytes, 'boundary-arc.dwg')).doc;
    const dwgPl = bDwgBack.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
    expect(dwgPl).toBeDefined();
    expect(dwgPl.vertices).toHaveLength(5);
    expect(arcsOfPolyline(dwgPl)).toHaveLength(1);
    expect(arcsOfPolyline(dwgPl)[0].radius).toBeCloseTo(20, 5);

    // PDF export succeeds cleanly
    const pdfBytes = exportDocumentToPdf(after, after.layouts[1]);
    expect(pdfBytes.length).toBeGreaterThan(500);
  });

  it('stays fast on a large drawing with thousands of lines and arcs', () => {
    const doc = makeRoundedPlateDoc('mm', 200, 100, 20);
    const b = () => makeBaseProps(doc);
    const extras: CadEntity[] = [];
    // Add 3000 grid lines + 1000 arcs outside the main contour
    for (let i = 0; i < 1500; i++) {
      const ox = 500 + (i % 50) * 30;
      const oy = Math.floor(i / 50) * 30;
      extras.push(
        { ...b(), type: 'line', p1: { x: ox, y: oy }, p2: { x: ox + 20, y: oy } },
        { ...b(), type: 'line', p1: { x: ox, y: oy }, p2: { x: ox, y: oy + 20 } },
      );
    }
    for (let i = 0; i < 1000; i++) {
      const ox = 500 + (i % 40) * 40;
      const oy = -500 - Math.floor(i / 40) * 40;
      extras.push({ ...b(), type: 'arc', center: { x: ox, y: oy }, radius: 10, startAngle: 0, endAngle: Math.PI / 2, clockwise: false });
    }
    doc.entities.push(...extras);

    const t0 = cpuNow();
    const res = runBoundary(doc, { x: 100, y: 50 });
    const elapsedMs = cpuNow() - t0;
    expect(res.docPatch).toBeDefined();
    const pl = res.docPatch!(doc).entities.at(-1) as PolylineEntity;
    expect(pl.vertices).toHaveLength(5);
    expect(arcsOfPolyline(pl)).toHaveLength(1);
    expect(elapsedMs).toBeLessThan(2000);
  });
});
