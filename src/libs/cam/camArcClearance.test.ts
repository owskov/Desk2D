import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type CircleEntity, type PolylineEntity } from '@core/index';
import { pt, samplePolyline, type Point2D, type PolylineVertex } from '@geom/index';
import {
  applyKerfToolpathPlan,
  densifyCurvesForCutFile,
  exportDocumentToGcode,
  getContourDepths,
  getKerfPaths,
  planKerfToolpaths,
  simulateGcodeToolpath,
} from './camOps';

function mkPoly(doc: CadDocument, vertices: PolylineVertex[], closed = true): PolylineEntity {
  return { ...makeBaseProps(doc), type: 'polyline', vertices, closed };
}

function mkCircle(doc: CadDocument, cx: number, cy: number, radius: number): CircleEntity {
  return { ...makeBaseProps(doc), type: 'circle', center: pt(cx, cy), radius };
}

/** Closed CCW rounded rectangle of size W x H with corner radius R, starting at (x, y). */
function roundedRectPoly(doc: CadDocument, x: number, y: number, w: number, h: number, r: number): PolylineEntity {
  const b = Math.tan(Math.PI / 8); // 90 deg CCW arc
  return mkPoly(doc, [
    { x: x + r, y },
    { x: x + w - r, y, bulge: b },
    { x: x + w, y: y + r },
    { x: x + w, y: y + h - r, bulge: b },
    { x: x + w - r, y: y + h },
    { x: x + r, y: y + h, bulge: b },
    { x, y: y + h - r },
    { x, y: y + r, bulge: b },
  ]);
}

/** Closed CCW stadium of width W, height H (H < W) centered at (cx, cy). */
function stadiumPoly(doc: CadDocument, cx: number, cy: number, w: number, h: number): PolylineEntity {
  const r = h / 2;
  const hs = w / 2 - r;
  return mkPoly(doc, [
    { x: cx - hs, y: cy - r },
    { x: cx + hs, y: cy - r, bulge: 1 },
    { x: cx + hs, y: cy + r },
    { x: cx - hs, y: cy + r, bulge: 1 },
  ]);
}

/** Closed 2-vertex CCW circle polyline centered at (cx, cy) of radius R. */
function circlePoly(doc: CadDocument, cx: number, cy: number, r: number): PolylineEntity {
  return mkPoly(doc, [
    { x: cx - r, y: cy, bulge: 1 },
    { x: cx + r, y: cy, bulge: 1 },
  ]);
}

/** Independent exact bounding box of a bulged polyline or circle. */
function exactBBox(e: CadEntity): { minX: number; minY: number; maxX: number; maxY: number; w: number; h: number } {
  if (e.type === 'circle') {
    return {
      minX: e.center.x - e.radius,
      minY: e.center.y - e.radius,
      maxX: e.center.x + e.radius,
      maxY: e.center.y + e.radius,
      w: e.radius * 2,
      h: e.radius * 2,
    };
  }
  if (e.type !== 'polyline') throw new Error(`Unexpected entity type: ${e.type}`);
  const pts: Point2D[] = [...samplePolyline(e.vertices, e.closed)];
  const n = e.vertices.length;
  for (let i = 0; i < (e.closed ? n : n - 1); i++) {
    const a = e.vertices[i];
    const b = e.vertices[(i + 1) % n];
    const bu = a.bulge ?? 0;
    if (Math.abs(bu) < 1e-12) continue;
    const theta = 4 * Math.atan(bu);
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    if (chord < 1e-12) continue;
    const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const hh = r * Math.cos(Math.abs(theta) / 2) * Math.sign(theta);
    const cx = mx - ((b.y - a.y) / chord) * hh;
    const cy = my + ((b.x - a.x) / chord) * hh;
    const a0 = Math.atan2(a.y - cy, a.x - cx);
    for (let s = 0; s <= 180; s++) {
      const ang = a0 + (theta * s) / 180;
      pts.push(pt(cx + r * Math.cos(ang), cy + r * Math.sin(ang)));
    }
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

/** Extract all bulged arc radii from a closed polyline. */
function arcRadiiOfPoly(e: PolylineEntity): number[] {
  const out: number[] = [];
  const n = e.vertices.length;
  for (let i = 0; i < n; i++) {
    const a = e.vertices[i];
    const b = e.vertices[(i + 1) % n];
    const bu = a.bulge ?? 0;
    if (Math.abs(bu) < 1e-9) continue;
    const theta = 4 * Math.atan(bu);
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    out.push(chord / (2 * Math.sin(Math.abs(theta) / 2)));
  }
  return out;
}

describe('KERFCOMP true-arc clearance validation (regression from fe362e118)', () => {
  it('offsets 100x60 plate with R10 corners, 80x30 stadium, and Ø40 circle polyline with 6 mm bit', () => {
    const d0 = createBlankDocument('arc_outer_three', 'mm');
    const plate = roundedRectPoly(d0, 0, 0, 100, 60, 10);
    const stadium = stadiumPoly(d0, 200, 30, 80, 30);
    const disc = circlePoly(d0, 320, 30, 20);
    const doc: CadDocument = { ...d0, entities: [plate, stadium, disc] };

    const plan = planKerfToolpaths(doc, undefined, 6);
    expect(plan.result.outerCompensated).toBe(3);
    expect(plan.result.collapsedIds).toHaveLength(0);
    expect(plan.result.createdEntities).toHaveLength(3);

    const bySource = new Map(plan.result.createdEntities.map((e) => [e.camKerf!.sourceId, e as PolylineEntity]));

    // 100x60 R10 + 3 mm -> 106x66, R13 corners
    const plateKerf = bySource.get(plate.id)!;
    const bbPlate = exactBBox(plateKerf);
    expect(bbPlate.w).toBeCloseTo(106, 3);
    expect(bbPlate.h).toBeCloseTo(66, 3);
    const plateRadii = arcRadiiOfPoly(plateKerf);
    expect(plateRadii).toHaveLength(4);
    for (const r of plateRadii) expect(r).toBeCloseTo(13, 3);

    // 80x30 stadium (R15 ends) + 3 mm -> 86x36, R18 ends
    const stadKerf = bySource.get(stadium.id)!;
    const bbStad = exactBBox(stadKerf);
    expect(bbStad.w).toBeCloseTo(86, 3);
    expect(bbStad.h).toBeCloseTo(36, 3);
    const stadRadii = arcRadiiOfPoly(stadKerf);
    expect(stadRadii).toHaveLength(2);
    for (const r of stadRadii) expect(r).toBeCloseTo(18, 3);

    // Ø40 circle polyline (R20) + 3 mm -> Ø46 (R23)
    const discKerf = bySource.get(disc.id)!;
    const bbDisc = exactBBox(discKerf);
    expect(bbDisc.w).toBeCloseTo(46, 3);
    expect(bbDisc.h).toBeCloseTo(46, 3);
    for (const r of arcRadiiOfPoly(discKerf)) expect(r).toBeCloseTo(23, 3);
  });

  it('offsets 4x2 in plate with R0.5 in corners using 0.25 in bit', () => {
    const d0 = createBlankDocument('arc_inch', 'in');
    const plate = roundedRectPoly(d0, 0, 0, 4, 2, 0.5);
    const doc: CadDocument = { ...d0, entities: [plate] };

    const plan = planKerfToolpaths(doc, undefined, 0.25);
    expect(plan.result.outerCompensated).toBe(1);
    expect(plan.result.collapsedIds).toHaveLength(0);
    const kerf = plan.result.createdEntities[0] as PolylineEntity;
    const bb = exactBBox(kerf);
    expect(bb.w).toBeCloseTo(4.25, 4);
    expect(bb.h).toBeCloseTo(2.25, 4);
    const radii = arcRadiiOfPoly(kerf);
    expect(radii).toHaveLength(4);
    for (const r of radii) expect(r).toBeCloseTo(0.625, 4);
  });

  it('offsets small R2 outer corners with 3 mm bit and huge R500 arcs with 6 mm router and 0.15 mm laser kerf', () => {
    // R2 outer corners + 3 mm bit -> R3.5
    const d1 = createBlankDocument('arc_r2', 'mm');
    const small = roundedRectPoly(d1, 0, 0, 40, 20, 2);
    const planSmall = planKerfToolpaths({ ...d1, entities: [small] }, undefined, 3);
    expect(planSmall.result.outerCompensated).toBe(1);
    expect(planSmall.result.collapsedIds).toHaveLength(0);
    const bbSmall = exactBBox(planSmall.result.createdEntities[0]);
    expect(bbSmall.w).toBeCloseTo(43, 3);
    expect(bbSmall.h).toBeCloseTo(23, 3);
    for (const r of arcRadiiOfPoly(planSmall.result.createdEntities[0] as PolylineEntity)) {
      expect(r).toBeCloseTo(3.5, 3);
    }

    // Large R500 rounded plate (1400x1200) and R500 circle polyline (Ø1000)
    const d2 = createBlankDocument('arc_r500', 'mm');
    const bigPlate = roundedRectPoly(d2, 0, 0, 1400, 1200, 500);
    const bigDisc = circlePoly(d2, 2500, 600, 500);
    const bigDoc: CadDocument = { ...d2, entities: [bigPlate, bigDisc] };

    // 6 mm router kerf
    const planRouter = planKerfToolpaths(bigDoc, undefined, 6);
    expect(planRouter.result.outerCompensated).toBe(2);
    expect(planRouter.result.collapsedIds).toHaveLength(0);
    const rMap = new Map(planRouter.result.createdEntities.map((e) => [e.camKerf!.sourceId, e as PolylineEntity]));
    expect(exactBBox(rMap.get(bigPlate.id)!).w).toBeCloseTo(1406, 3);
    expect(exactBBox(rMap.get(bigDisc.id)!).w).toBeCloseTo(1006, 3);
    for (const r of arcRadiiOfPoly(rMap.get(bigPlate.id)!)) expect(r).toBeCloseTo(503, 3);
    for (const r of arcRadiiOfPoly(rMap.get(bigDisc.id)!)) expect(r).toBeCloseTo(503, 3);

    // 0.15 mm laser kerf + SVG curve densification
    const planLaser = planKerfToolpaths(bigDoc, undefined, 0.15);
    expect(planLaser.result.outerCompensated).toBe(2);
    expect(planLaser.result.collapsedIds).toHaveLength(0);
    const lMap = new Map(planLaser.result.createdEntities.map((e) => [e.camKerf!.sourceId, e as PolylineEntity]));
    expect(exactBBox(lMap.get(bigPlate.id)!).w).toBeCloseTo(1400.15, 3);
    expect(exactBBox(lMap.get(bigDisc.id)!).w).toBeCloseTo(1000.15, 3);
    const densified = densifyCurvesForCutFile(bigDoc, planLaser.result.createdEntities);
    expect(densified).toHaveLength(2);
    expect(exactBBox(densified[0]).w).toBeCloseTo(1400.15, 2);
  });

  it('still rejects too-narrow concave arcs, narrow arc necks, and undersized holes', () => {
    const d0 = createBlankDocument('arc_reject', 'mm');

    // 1) Plate with a semicircular concave notch of R=2 (width 4 mm) — 6 mm bit cannot fit
    const narrowNotch = mkPoly(d0, [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 60 },
      { x: 52, y: 60, bulge: -1 }, // curves INWARD into plate (R=2 semicircle down to y=58)
      { x: 48, y: 60 },
      { x: 0, y: 60 },
    ]);
    const p1 = planKerfToolpaths({ ...d0, entities: [narrowNotch] }, undefined, 6);
    expect(p1.result.outerCompensated).toBe(0);
    expect(p1.result.collapsedIds).toContain(narrowNotch.id);

    // 2) Hole with a 4 mm-wide stadium slot (R=2 ends) inside a plate — 6 mm bit cannot fit
    const plate = roundedRectPoly(d0, 0, 0, 120, 80, 10);
    const narrowSlotHole = stadiumPoly(d0, 60, 40, 30, 4);
    const p2 = planKerfToolpaths({ ...d0, entities: [plate, narrowSlotHole] }, undefined, 6);
    expect(p2.result.outerCompensated).toBe(1);
    expect(p2.result.innerCompensated).toBe(0);
    expect(p2.result.collapsedIds).toContain(narrowSlotHole.id);

    // 3) Undersized Ø4 circular polyline hole inside plate with 6 mm bit -> rejected
    const tinyCircleHole = circlePoly(d0, 60, 40, 2);
    const p3 = planKerfToolpaths({ ...d0, entities: [plate, tinyCircleHole] }, undefined, 6);
    expect(p3.result.outerCompensated).toBe(1);
    expect(p3.result.innerCompensated).toBe(0);
    expect(p3.result.collapsedIds).toContain(tinyCircleHole.id);

    // 4) Hourglass hole with two inward convex arcs creating a 4 mm narrow neck — 6 mm bit cannot pass
    // Left lobe and right lobe pinched at x=60 by top arc (y=42) and bottom arc (y=38), 4 mm clearance < 6 mm bit
    const pinchedHole = mkPoly(d0, [
      { x: 20, y: 20 },
      { x: 45, y: 20 },
      { x: 45, y: 38, bulge: -0.4 },
      { x: 75, y: 38 },
      { x: 75, y: 20 },
      { x: 100, y: 20 },
      { x: 100, y: 60 },
      { x: 75, y: 60 },
      { x: 75, y: 42, bulge: -0.4 },
      { x: 45, y: 42 },
      { x: 45, y: 60 },
      { x: 20, y: 60 },
    ]);
    const p4 = planKerfToolpaths({ ...d0, entities: [plate, pinchedHole] }, undefined, 6);
    expect(p4.result.outerCompensated).toBe(1);
    expect(p4.result.innerCompensated).toBe(0);
    expect(p4.result.collapsedIds).toContain(pinchedHole.id);
  });

  it('offsets holes with arcs (rounded pocket, stadium slot, circle polyline hole) inward cleanly', () => {
    const d0 = createBlankDocument('arc_holes', 'mm');
    const plate = roundedRectPoly(d0, 0, 0, 260, 120, 15);
    const roundedHole = roundedRectPoly(d0, 20, 30, 60, 40, 8); // -> 54x34, R5
    const stadHole = stadiumPoly(d0, 140, 50, 50, 20); // R10 -> 44x14, R7
    const circPolyHole = circlePoly(d0, 215, 50, 12); // Ø24 -> Ø18 (R9)
    const doc: CadDocument = { ...d0, entities: [plate, roundedHole, stadHole, circPolyHole] };

    const plan = planKerfToolpaths(doc, undefined, 6);
    expect(plan.result.outerCompensated).toBe(1);
    expect(plan.result.innerCompensated).toBe(3);
    expect(plan.result.collapsedIds).toHaveLength(0);

    const bySource = new Map(plan.result.createdEntities.map((e) => [e.camKerf!.sourceId, e as PolylineEntity]));
    const bbP = exactBBox(bySource.get(roundedHole.id)!);
    expect(bbP.w).toBeCloseTo(54, 3);
    expect(bbP.h).toBeCloseTo(34, 3);
    for (const r of arcRadiiOfPoly(bySource.get(roundedHole.id)!)) expect(r).toBeCloseTo(5, 3);

    const bbS = exactBBox(bySource.get(stadHole.id)!);
    expect(bbS.w).toBeCloseTo(44, 3);
    expect(bbS.h).toBeCloseTo(14, 3);
    for (const r of arcRadiiOfPoly(bySource.get(stadHole.id)!)) expect(r).toBeCloseTo(7, 3);

    const bbC = exactBBox(bySource.get(circPolyHole.id)!);
    expect(bbC.w).toBeCloseTo(18, 3);
    expect(bbC.h).toBeCloseTo(18, 3);
    for (const r of arcRadiiOfPoly(bySource.get(circPolyHole.id)!)) expect(r).toBeCloseTo(9, 3);
  });

  it('exports full G-code with holding tabs and true G2/G3 arcs for a rounded plate + hole', () => {
    const d0 = createBlankDocument('arc_gcode', 'mm');
    const plate = roundedRectPoly(d0, 0, 0, 100, 60, 10);
    const hole = mkCircle(d0, 50, 30, 6); // Ø12 hole -> Ø6 kerf path (R3)
    const doc: CadDocument = { ...d0, entities: [plate, hole] };

    const plan = planKerfToolpaths(doc, undefined, 6);
    expect(plan.result.outerCompensated).toBe(1);
    expect(plan.result.innerCompensated).toBe(1);
    const kerfedDoc = applyKerfToolpathPlan(doc, plan);

    const kerfMap = getKerfPaths(kerfedDoc);
    const depths = getContourDepths(kerfedDoc);
    const kerfIds = [...kerfMap.values()].map((k) => k.kerfId);
    const depthById = new Map<string, number>();
    for (const [srcId, k] of kerfMap) depthById.set(k.kerfId, depths.get(srcId) ?? 0);

    const out = exportDocumentToGcode(kerfedDoc, kerfIds, {
      cutDepth: 6,
      stepDown: 3,
      holdingTabs: 2,
      tabWidth: 6,
      tabHeight: 1.5,
      toolDiameter: 6,
      units: 'mm',
      arcs: true,
      depthById,
    });
    expect(out.error).toBeUndefined();
    expect(out.pathCount).toBe(2);
    expect(out.gcode).toContain('Path 1 (Inner Cutout)');
    expect(out.gcode).toContain('Path 2 (Outer Profile)');
    const holeSec = out.gcode.split('Path 2')[0];
    const outerSec = out.gcode.split('Path 2')[1];
    expect(holeSec).not.toContain('Holding tab');
    expect(outerSec).toContain('Holding tab');

    // True G2/G3 arcs on both hole (R=3) and rounded outer corners (R=13)
    const arcRadii = (sec: string) =>
      sec.split('\n')
        .filter((l) => /^G[23]\b/.test(l))
        .map((l) => {
          const mi = /I(-?[0-9.]+)/.exec(l);
          const mj = /J(-?[0-9.]+)/.exec(l);
          return mi && mj ? Math.hypot(Number(mi[1]), Number(mj[1])) : NaN;
        })
        .filter((r) => Number.isFinite(r));
    const hRadii = arcRadii(holeSec);
    const oRadii = arcRadii(outerSec);
    expect(hRadii.length).toBeGreaterThan(0);
    expect(oRadii.length).toBeGreaterThanOrEqual(4);
    for (const r of hRadii) expect(r).toBeCloseTo(3, 2);
    for (const r of oRadii) expect(r).toBeCloseTo(13, 2);

    // Simulation bounding box matches 106x66 outer kerf path ([-3, 103] x [-3, 63])
    const sim = simulateGcodeToolpath(out.gcode);
    expect(sim.bbox.minX).toBeCloseTo(-3, 1);
    expect(sim.bbox.maxX).toBeCloseTo(103, 1);
    expect(sim.bbox.minY).toBeCloseTo(-3, 1);
    expect(sim.bbox.maxY).toBeCloseTo(63, 1);
  });
});
