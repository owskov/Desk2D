import { serializeProject, deserializeProject } from '@export/projectIO';
import { sheetLocalCutDoc } from './nestSheetCut';
import { writtenHistoryLine } from '@core/historyMessage';
import { commandChoiceLabel, commandPrompt } from '@core/commandDisplay';
import { describe, expect, it } from 'vitest';
import {
  dist,
  distPointToSegment,
  pt,
  sampleArc,
  samplePolyline,
  type Point2D,
} from '@geom/index';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, type AppLanguage } from '@core/i18n';
import {
  createBlankDocument,
  makeBaseProps,
  type ArcEntity,
  type CadDocument,
  type CadEntity,
  type CircleEntity,
  type EllipseEntity,
  type LineEntity,
  type PolylineEntity,
  type SplineEntity,
} from '@core/index';
import { camContourIssuesText } from '../../components/camStudioText';
import {
  analyzeCamContours,
  applyKerfCompensation,
  applyKerfToolpathPlan,
  CAM_KERF_LAYER,
  densifyCurvesForCutFile,
  exportDocumentToGcode,
  getContourDepths,
  getContourTree,
  getKerfPaths,
  isContourInsideAnother,
  planKerfToolpaths,
  simulateGcodeToolpath,
} from '@cam/index';
import { handleCommandInput, startCommand } from '../../engine/commandRunner';
import { cpuNow } from '../../test-support/cpuTime';

// ============================================================================
// Independent geometry helpers (no app CAM math) for 0.005 mm ground-truth checks
// ============================================================================

function mkLine(doc: CadDocument, x1: number, y1: number, x2: number, y2: number, layer = doc.currentLayer): LineEntity {
  return { ...makeBaseProps(doc), layer, type: 'line', p1: pt(x1, y1), p2: pt(x2, y2) };
}

function mkArc(
  doc: CadDocument,
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  clockwise = false,
  layer = doc.currentLayer,
): ArcEntity {
  return { ...makeBaseProps(doc), layer, type: 'arc', center: pt(cx, cy), radius, startAngle, endAngle, clockwise };
}

function mkCircle(doc: CadDocument, cx: number, cy: number, radius: number, layer = doc.currentLayer): CircleEntity {
  return { ...makeBaseProps(doc), layer, type: 'circle', center: pt(cx, cy), radius };
}

function mkPoly(
  doc: CadDocument,
  vertices: Array<{ x: number; y: number; bulge?: number }>,
  closed = true,
  layer = doc.currentLayer,
): PolylineEntity {
  return { ...makeBaseProps(doc), layer, type: 'polyline', closed, vertices };
}

function mkRect(doc: CadDocument, x: number, y: number, w: number, h: number, layer = doc.currentLayer): PolylineEntity {
  return mkPoly(doc, [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], true, layer);
}

/** Build a stadium (capsule) of total width W, height H (H < W) centered at (cx, cy) from 2 LINE + 2 ARC. */
function looseStadium(doc: CadDocument, cx: number, cy: number, w: number, h: number, gap = 0): CadEntity[] {
  const r = h / 2;
  const halfStraight = w / 2 - r;
  const xL = cx - halfStraight;
  const xR = cx + halfStraight;
  const yB = cy - r;
  const yT = cy + r;
  return [
    mkLine(doc, xL, yB, xR, yB),
    mkArc(doc, xR, cy, r, -Math.PI / 2, Math.PI / 2, false),
    mkLine(doc, xR, yT, xL + gap, yT),
    mkArc(doc, xL, cy, r, Math.PI / 2, (3 * Math.PI) / 2, false),
  ];
}

/** Build a rectangle from 4 loose LINE entities. */
function looseRect(doc: CadDocument, x: number, y: number, w: number, h: number): LineEntity[] {
  return [
    mkLine(doc, x, y, x + w, y),
    mkLine(doc, x + w, y, x + w, y + h),
    mkLine(doc, x + w, y + h, x, y + h),
    mkLine(doc, x, y + h, x, y),
  ];
}

/** Independent bounding box of an entity (including exact arc extrema for bulged polylines & circles). */
function exactEntityBBox(e: CadEntity): { minX: number; minY: number; maxX: number; maxY: number; w: number; h: number } {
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
  if (e.type === 'polyline') {
    const pts = samplePolyline(e.vertices, e.closed);
    // Also finely sample every bulged arc independently
    const all: Point2D[] = [...pts];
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
      const steps = 180;
      for (let s = 0; s <= steps; s++) {
        const ang = a0 + (theta * s) / steps;
        all.push(pt(cx + r * Math.cos(ang), cy + r * Math.sin(ang)));
      }
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of all) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
  }
  throw new Error(`Unsupported entity type for exactEntityBBox: ${e.type}`);
}

/** Independent analytic distance from a point to a stadium boundary (centered at (cx,cy), width W, height H). */
function analyticDistToStadium(p: Point2D, cx: number, cy: number, w: number, h: number): number {
  const r = h / 2;
  const halfStraight = w / 2 - r;
  const dx = Math.abs(p.x - cx);
  const dy = Math.abs(p.y - cy);
  if (dx <= halfStraight) return Math.abs(dy - r);
  return Math.abs(Math.hypot(dx - halfStraight, dy) - r);
}

/** Independent signed radial offset check on a circle centered at (cx, cy) of radius R. */
function maxRadialErrorCircle(e: CadEntity, cx: number, cy: number, expectedR: number): number {
  if (e.type === 'circle') {
    return Math.hypot(e.center.x - cx, e.center.y - cy) + Math.abs(e.radius - expectedR);
  }
  if (e.type === 'polyline') {
    let worst = 0;
    const n = e.vertices.length;
    for (let i = 0; i < n; i++) {
      const a = e.vertices[i];
      const b = e.vertices[(i + 1) % n];
      worst = Math.max(worst, Math.abs(Math.hypot(a.x - cx, a.y - cy) - expectedR));
      const bu = a.bulge ?? 0;
      if (Math.abs(bu) > 1e-12) {
        const theta = 4 * Math.atan(bu);
        const chord = Math.hypot(b.x - a.x, b.y - a.y);
        const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const hh = r * Math.cos(Math.abs(theta) / 2) * Math.sign(theta);
        const acx = mx - ((b.y - a.y) / chord) * hh;
        const acy = my + ((b.x - a.x) / chord) * hh;
        const a0 = Math.atan2(a.y - acy, a.x - acx);
        for (let s = 1; s < 16; s++) {
          const ang = a0 + (theta * s) / 16;
          const q = pt(acx + r * Math.cos(ang), acy + r * Math.sin(ang));
          worst = Math.max(worst, Math.abs(Math.hypot(q.x - cx, q.y - cy) - expectedR));
        }
      }
    }
    return worst;
  }
  throw new Error(`Unexpected entity ${e.type}`);
}

/** Independent analytic distance from a point to an axis-aligned ellipse (cx, cy, rx, ry). */
function analyticDistToEllipse(p: Point2D, cx: number, cy: number, rx: number, ry: number): number {
  // High-precision dense parameter search + golden-section refinement (independent of app code)
  const px = Math.abs(p.x - cx);
  const py = Math.abs(p.y - cy);
  let bestT = 0;
  let bestD = Infinity;
  const N = 720;
  for (let i = 0; i <= N; i++) {
    const t = (Math.PI / 2) * (i / N);
    const d = Math.hypot(px - rx * Math.cos(t), py - ry * Math.sin(t));
    if (d < bestD) {
      bestD = d;
      bestT = t;
    }
  }
  let lo = Math.max(0, bestT - Math.PI / N);
  let hi = Math.min(Math.PI / 2, bestT + Math.PI / N);
  const phi = (Math.sqrt(5) - 1) / 2;
  for (let k = 0; k < 40; k++) {
    const t1 = hi - phi * (hi - lo);
    const t2 = lo + phi * (hi - lo);
    const d1 = Math.hypot(px - rx * Math.cos(t1), py - ry * Math.sin(t1));
    const d2 = Math.hypot(px - rx * Math.cos(t2), py - ry * Math.sin(t2));
    if (d1 < d2) hi = t2;
    else lo = t1;
  }
  const tMid = (lo + hi) / 2;
  return Math.hypot(px - rx * Math.cos(tMid), py - ry * Math.sin(tMid));
}

// ============================================================================
// 1. Fund 4 exact reproduction + core loose-contour classification
// ============================================================================

describe('Loose-piece contours in KERFCOMP, DOGBONE, GCODEOUT, simulation and laser-kerf', () => {
  it('Fund 4: 100x40 stadium (2 LINE + 2 ARC) + Ø10 hole with 6 mm bit offsets outer +3 and hole -3', () => {
    const d0 = createBlankDocument('fund4', 'mm');
    const outerPieces = looseStadium(d0, 50, 20, 100, 40);
    const hole = mkCircle(d0, 50, 20, 5);
    const doc: CadDocument = { ...d0, entities: [...outerPieces, hole] };

    // Contour tree recognizes both the chained outer stadium (depth 0) and the circular hole (depth 1)
    const tree = getContourTree(doc);
    expect(tree.size).toBe(2);
    expect(tree.get(hole.id)?.depth).toBe(1);
    expect(tree.get(hole.id)?.parent).not.toBeNull();
    expect(isContourInsideAnother(doc, hole)).toBe(true);

    // KERFCOMP with 6 mm cutter: outer +3 mm (106x46), hole -3 mm (r=2 mm -> Ø10 finished, NOT r=8 / Ø22!)
    const plan = planKerfToolpaths(doc, undefined, 6);
    expect(plan.result.outerCompensated).toBe(1);
    expect(plan.result.innerCompensated).toBe(1);
    expect(plan.result.createdEntities).toHaveLength(2);

    const outDoc = applyKerfToolpathPlan(doc, plan);
    // Originals untouched (exact same 5 entities with same geometry)
    const originalsAfter = outDoc.entities.filter((e) => e.layer !== CAM_KERF_LAYER);
    expect(originalsAfter).toEqual(doc.entities);

    const kerfPaths = outDoc.entities.filter((e) => e.layer === CAM_KERF_LAYER);
    expect(kerfPaths).toHaveLength(2);
    expect(kerfPaths.every((e) => e.color === 'BYLAYER')).toBe(true);

    const holeKerf = kerfPaths.find((e) => e.type === 'circle') as CircleEntity;
    const outerKerf = kerfPaths.find((e) => e.type === 'polyline') as PolylineEntity;
    expect(holeKerf).toBeDefined();
    expect(outerKerf).toBeDefined();

    // Finished dimensions within 0.005 mm (tool cuts +/- 3 mm from center)
    expect(Math.abs(holeKerf.radius - 2)).toBeLessThan(0.005); // r=2 + 3 = r=5 -> Ø10 mm finished
    const ob = exactEntityBBox(outerKerf);
    expect(Math.abs(ob.w - 106)).toBeLessThan(0.005); // 106 - 6 = 100 mm finished
    expect(Math.abs(ob.h - 46)).toBeLessThan(0.005); // 46 - 6 = 40 mm finished
    // True circular arcs preserved on the outer kerf polyline
    expect(outerKerf.vertices.some((v) => Math.abs(v.bulge ?? 0) > 0.1)).toBe(true);

    // Every point on the outer kerf path is at distance 3.000 ± 0.005 mm from the original stadium
    for (const p of samplePolyline(outerKerf.vertices, true)) {
      expect(Math.abs(analyticDistToStadium(p, 50, 20, 100, 40) - 3)).toBeLessThan(0.005);
    }

    // Re-running KERFCOMP replaces earlier paths without stacking
    const plan2 = planKerfToolpaths(outDoc, undefined, 4);
    expect(plan2.replacedKerfIds).toHaveLength(2);
    const outDoc2 = applyKerfToolpathPlan(outDoc, plan2);
    expect(outDoc2.entities.filter((e) => e.layer === CAM_KERF_LAYER)).toHaveLength(2);
    expect(getKerfPaths(outDoc2).size).toBe(2);
    expect([...getKerfPaths(outDoc2).values()].every((k) => k.fresh)).toBe(true);
  });

  it('Fund 4 via KERFCOMP command, GCODEOUT (with holding tabs & true G2/G3 arcs), and simulation', () => {
    const d0 = createBlankDocument('fund4_cmd', 'mm');
    const outerPieces = looseStadium(d0, 50, 20, 100, 40);
    const hole = mkCircle(d0, 50, 20, 5);
    const doc: CadDocument = { ...d0, entities: [...outerPieces, hole] };

    // Standalone KERFCOMP command
    const s0 = startCommand('KERFCOMP', doc, new Set());
    const s1 = handleCommandInput(s0.nextState!, '6', doc, null, 2);
    expect(s1.docPatch).toBeDefined();
    expect(s1.logs?.join(' ')).toContain('1 outer outline');
    expect(s1.logs?.join(' ')).toContain('1 hole');
    const kerfedDoc = s1.docPatch!(doc);

    // GCODEOUT directly on loose-piece drawing (without kerf): chains outer stadium, cuts hole FIRST (no tabs), outer LAST (with tabs), keeps true G2/G3 arcs
    const directGcode = exportDocumentToGcode(doc, undefined, {
      cutDepth: 6,
      stepDown: 3,
      holdingTabs: 2,
      tabWidth: 4,
      tabHeight: 1.5,
      toolDiameter: 6,
      units: 'mm',
      arcs: true,
    });
    expect(directGcode.error).toBeUndefined();
    expect(directGcode.pathCount).toBe(2);
    expect(directGcode.gcode).toContain('Path 1 (Inner Cutout)');
    expect(directGcode.gcode).toContain('Path 2 (Outer Profile)');
    expect(directGcode.gcode).not.toContain('(Open)');
    const holeSection = directGcode.gcode.split('Path 2')[0];
    const outerSection = directGcode.gcode.split('Path 2')[1];
    expect(holeSection).not.toContain('Holding tab');
    expect(outerSection).toContain('Holding tab');
    // True G2/G3 arcs in BOTH hole and outer stadium (fe362e118), with exact arc radii (R=5 and R=20)
    expect(holeSection).toMatch(/^G[23] /m);
    expect(outerSection).toMatch(/^G[23] /m);
    const parseArcRadii = (section: string): number[] => {
      const radii: number[] = [];
      for (const line of section.split('\n')) {
        if (!/^G[23]\b/.test(line)) continue;
        const mi = /I(-?[0-9.]+)/.exec(line);
        const mj = /J(-?[0-9.]+)/.exec(line);
        if (mi && mj) radii.push(Math.hypot(Number(mi[1]), Number(mj[1])));
      }
      return radii;
    };
    const holeRadii = parseArcRadii(holeSection);
    const outerRadii = parseArcRadii(outerSection);
    expect(holeRadii.length).toBeGreaterThan(0);
    expect(outerRadii.length).toBeGreaterThan(0);
    for (const r of holeRadii) expect(Math.abs(r - 5)).toBeLessThan(0.005);
    for (const r of outerRadii) expect(Math.abs(r - 20)).toBeLessThan(0.005);

    // Simulation of direct G-code covers full 100x40 stadium extent (simulator steps arcs at ~10° -> <= 0.1 mm chord)
    const sim = simulateGcodeToolpath(directGcode.gcode);
    expect(Math.abs(sim.bbox.minX - 0)).toBeLessThan(0.1);
    expect(Math.abs(sim.bbox.maxX - 100)).toBeLessThan(0.1);
    expect(Math.abs(sim.bbox.minY - 0)).toBeLessThan(0.1);
    expect(Math.abs(sim.bbox.maxY - 40)).toBeLessThan(0.1);

    // GCODEOUT on CAM_KERF toolpaths generated from loose stadium + hole
    const kerfIds = [...getKerfPaths(kerfedDoc).values()].map((k) => k.kerfId);
    const depths = getContourDepths(kerfedDoc);
    const depthById = new Map<string, number>();
    for (const [srcId, k] of getKerfPaths(kerfedDoc)) depthById.set(k.kerfId, depths.get(srcId) ?? 0);
    const kerfGcode = exportDocumentToGcode(kerfedDoc, kerfIds, {
      cutDepth: 6,
      stepDown: 3,
      holdingTabs: 2,
      tabWidth: 4,
      tabHeight: 1.5,
      toolDiameter: 6,
      units: 'mm',
      arcs: true,
      depthById,
    });
    expect(kerfGcode.error).toBeUndefined();
    expect(kerfGcode.pathCount).toBe(2);
    expect(kerfGcode.gcode).toContain('Path 1 (Inner Cutout)');
    expect(kerfGcode.gcode).toContain('Path 2 (Outer Profile)');
    const kerfHoleSec = kerfGcode.gcode.split('Path 2')[0];
    const kerfOuterSec = kerfGcode.gcode.split('Path 2')[1];
    expect(kerfHoleSec).not.toContain('Holding tab');
    expect(kerfOuterSec).toContain('Holding tab');
    expect(kerfOuterSec).toMatch(/^G[23] /m);
    for (const r of parseArcRadii(kerfHoleSec)) expect(Math.abs(r - 2)).toBeLessThan(0.005);
    for (const r of parseArcRadii(kerfOuterSec)) expect(Math.abs(r - 23)).toBeLessThan(0.005);
    const kerfSim = simulateGcodeToolpath(kerfGcode.gcode);
    expect(Math.abs(kerfSim.bbox.minX - (-3))).toBeLessThan(0.1);
    expect(Math.abs(kerfSim.bbox.maxX - 103)).toBeLessThan(0.1);
    expect(Math.abs(kerfSim.bbox.minY - (-3))).toBeLessThan(0.1);
    expect(Math.abs(kerfSim.bbox.maxY - 43)).toBeLessThan(0.1);
  });

  // ============================================================================
  // 2. Facit: 8+ synthetic ground-truth parts (mm & in) within 0.005 mm
  // ============================================================================

  it('Facit #1–#8: 8 synthetic parts in mm and inches with independent ground-truth math within 0.005 mm', () => {
    const TOL_MM = 0.005;
    const TOL_IN = TOL_MM / 25.4;

    // #1 (mm, 6 mm router): Loose stadium (100x40, 2 LINE + 2 ARC) + closed Ø10 hole
    {
      const d0 = createBlankDocument('f1', 'mm');
      const doc: CadDocument = { ...d0, entities: [...looseStadium(d0, 50, 20, 100, 40), mkCircle(d0, 50, 20, 5)] };
      const res = planKerfToolpaths(doc, undefined, 6).result;
      expect(res.outerCompensated).toBe(1);
      expect(res.innerCompensated).toBe(1);
      const outer = res.createdEntities.find((e) => e.camKerf?.outer)!;
      const hole = res.createdEntities.find((e) => !e.camKerf?.outer)!;
      expect(Math.abs(exactEntityBBox(outer).w - 6 - 100)).toBeLessThan(TOL_MM);
      expect(Math.abs(exactEntityBBox(outer).h - 6 - 40)).toBeLessThan(TOL_MM);
      expect(maxRadialErrorCircle(hole, 50, 20, 2)).toBeLessThan(TOL_MM);
    }

    // #2 (mm, 6 mm router): Loose 4-line outer (120x80) + loose 4-line hole (40x30) + closed island circle (Ø14)
    {
      const d0 = createBlankDocument('f2', 'mm');
      const doc: CadDocument = {
        ...d0,
        entities: [
          ...looseRect(d0, 0, 0, 120, 80),
          ...looseRect(d0, 40, 25, 40, 30),
          mkCircle(d0, 60, 40, 7),
        ],
      };
      const res = planKerfToolpaths(doc, undefined, 6).result;
      expect(res.outerCompensated).toBe(2); // outer plate (depth 0) + island (depth 2)
      expect(res.innerCompensated).toBe(1); // hole (depth 1)
      const island = res.createdEntities.find((e) => e.type === 'circle') as CircleEntity;
      const polys = res.createdEntities.filter((e) => e.type === 'polyline').map(exactEntityBBox).sort((a, b) => b.w - a.w);
      expect(Math.abs(polys[0].w - 6 - 120)).toBeLessThan(TOL_MM);
      expect(Math.abs(polys[0].h - 6 - 80)).toBeLessThan(TOL_MM);
      expect(Math.abs(polys[1].w + 6 - 40)).toBeLessThan(TOL_MM);
      expect(Math.abs(polys[1].h + 6 - 30)).toBeLessThan(TOL_MM);
      expect(Math.abs((island.radius - 3) * 2 - 14)).toBeLessThan(TOL_MM);
    }

    // #3 (mm, 3 mm router): Closed outer polyline (100x100) + loose 2-semicircle hole (Ø20) + loose 4-line island (8x8)
    {
      const d0 = createBlankDocument('f3', 'mm');
      const doc: CadDocument = {
        ...d0,
        entities: [
          mkRect(d0, 0, 0, 100, 100),
          mkArc(d0, 50, 50, 10, 0, Math.PI, false),
          mkArc(d0, 50, 50, 10, Math.PI, Math.PI * 2, false),
          ...looseRect(d0, 46, 46, 8, 8),
        ],
      };
      const res = planKerfToolpaths(doc, undefined, 3).result;
      expect(res.outerCompensated).toBe(2);
      expect(res.innerCompensated).toBe(1);
      const holePath = res.createdEntities.find((e) => !e.camKerf?.outer)!;
      expect(maxRadialErrorCircle(holePath, 50, 50, 8.5)).toBeLessThan(TOL_MM); // r=10 - 1.5 = 8.5
      const outers = res.createdEntities.filter((e) => e.camKerf?.outer).map(exactEntityBBox).sort((a, b) => b.w - a.w);
      expect(Math.abs(outers[0].w - 3 - 100)).toBeLessThan(TOL_MM);
      expect(Math.abs(outers[1].w - 3 - 8)).toBeLessThan(TOL_MM);
      expect(Math.abs(outers[1].h - 3 - 8)).toBeLessThan(TOL_MM);
    }

    // #4 (mm, 0.2 mm laser kerf): 2 open polylines meeting within 0.04 mm (<= 0.05 mm nesting tolerance) + closed hole
    {
      const d0 = createBlankDocument('f4', 'mm');
      const pTop = mkPoly(d0, [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 50 }], false);
      const pBot = mkPoly(d0, [{ x: 80, y: 50.03 }, { x: 0, y: 50 }, { x: 0, y: 0.02 }], false);
      const hole = mkRect(d0, 20, 15, 30, 20);
      const doc: CadDocument = { ...d0, entities: [pTop, pBot, hole] };
      const res = planKerfToolpaths(doc, undefined, 0.2).result;
      expect(res.outerCompensated).toBe(1);
      expect(res.innerCompensated).toBe(1);
      const holeKerf = exactEntityBBox(res.createdEntities.find((e) => !e.camKerf?.outer)!);
      expect(Math.abs(holeKerf.w + 0.2 - 30)).toBeLessThan(TOL_MM);
      expect(Math.abs(holeKerf.h + 0.2 - 20)).toBeLessThan(TOL_MM);
    }

    // #5 (mm, 0.2 mm laser kerf): 2 loose elliptical arcs (rx=50, ry=30) + closed Ø16 hole
    {
      const d0 = createBlankDocument('f5', 'mm');
      const eTop: EllipseEntity = { ...makeBaseProps(d0), type: 'ellipse', center: pt(60, 40), rx: 50, ry: 30, rotation: 0, startAngle: 0, endAngle: Math.PI };
      const eBot: EllipseEntity = { ...makeBaseProps(d0), type: 'ellipse', center: pt(60, 40), rx: 50, ry: 30, rotation: 0, startAngle: Math.PI, endAngle: Math.PI * 2 };
      const hole = mkCircle(d0, 60, 40, 8);
      const doc: CadDocument = { ...d0, entities: [eTop, eBot, hole] };
      const res = planKerfToolpaths(doc, undefined, 0.2).result;
      expect(res.outerCompensated).toBe(1);
      expect(res.innerCompensated).toBe(1);
      const outer = res.createdEntities.find((e) => e.camKerf?.outer) as PolylineEntity;
      const holeK = res.createdEntities.find((e) => !e.camKerf?.outer) as CircleEntity;
      expect(Math.abs((holeK.radius + 0.1) * 2 - 16)).toBeLessThan(TOL_MM);
      const ob = exactEntityBBox(outer);
      expect(Math.abs(ob.w - 0.2 - 100)).toBeLessThan(TOL_MM);
      expect(Math.abs(ob.h - 0.2 - 60)).toBeLessThan(TOL_MM);
      for (const p of samplePolyline(outer.vertices, true)) {
        expect(Math.abs(analyticDistToEllipse(p, 60, 40, 50, 30) - 0.1)).toBeLessThan(TOL_MM);
      }
    }

    // #6 (mm, 0.2 mm laser kerf): 2 loose open splines forming closed symmetric leaf + closed Ø12 hole
    {
      const d0 = createBlankDocument('f6', 'mm');
      const spTop: SplineEntity = {
        ...makeBaseProps(d0),
        type: 'spline',
        closed: false,
        degree: 3,
        points: [pt(0, 0), pt(25, 30), pt(75, 30), pt(100, 0)],
      };
      const spBot: SplineEntity = {
        ...makeBaseProps(d0),
        type: 'spline',
        closed: false,
        degree: 3,
        points: [pt(100, 0), pt(75, -30), pt(25, -30), pt(0, 0)],
      };
      const hole = mkCircle(d0, 50, 0, 6);
      const doc: CadDocument = { ...d0, entities: [spTop, spBot, hole] };
      const res = planKerfToolpaths(doc, undefined, 0.2).result;
      expect(res.outerCompensated).toBe(1);
      expect(res.innerCompensated).toBe(1);
      const holeK = res.createdEntities.find((e) => !e.camKerf?.outer) as CircleEntity;
      expect(Math.abs((holeK.radius + 0.1) * 2 - 12)).toBeLessThan(TOL_MM);
      const outer = res.createdEntities.find((e) => e.camKerf?.outer) as PolylineEntity;
      const ob = exactEntityBBox(outer);
      expect(Math.abs(ob.w - 0.2 - 100)).toBeLessThan(TOL_MM);
    }

    // #7 (inches, 0.25 in = 1/4" router bit): Loose stadium (4.000 x 2.000 in, R=1.000 in) + Ø0.750 in hole
    {
      const d0 = createBlankDocument('f7', 'in');
      const doc: CadDocument = { ...d0, entities: [...looseStadium(d0, 2, 1, 4, 2), mkCircle(d0, 2, 1, 0.375)] };
      const res = planKerfToolpaths(doc, undefined, 0.25).result;
      expect(res.outerCompensated).toBe(1);
      expect(res.innerCompensated).toBe(1);
      const outer = res.createdEntities.find((e) => e.camKerf?.outer) as PolylineEntity;
      const holeK = res.createdEntities.find((e) => !e.camKerf?.outer) as CircleEntity;
      const ob = exactEntityBBox(outer);
      expect(Math.abs(ob.w - 0.25 - 4)).toBeLessThan(TOL_IN);
      expect(Math.abs(ob.h - 0.25 - 2)).toBeLessThan(TOL_IN);
      expect(Math.abs((holeK.radius + 0.125) * 2 - 0.75)).toBeLessThan(TOL_IN);
    }

    // #8 (inches, 0.006 in laser kerf): Loose 4-line plate (6x4 in) + loose stadium slot hole (2x1 in) + closed island (0.4x0.3 in)
    {
      const d0 = createBlankDocument('f8', 'in');
      const doc: CadDocument = {
        ...d0,
        entities: [
          ...looseRect(d0, 0, 0, 6, 4),
          ...looseStadium(d0, 3, 2, 2, 1),
          mkRect(d0, 2.8, 1.85, 0.4, 0.3),
        ],
      };
      const res = planKerfToolpaths(doc, undefined, 0.006).result;
      expect(res.outerCompensated).toBe(2); // outer plate + island
      expect(res.innerCompensated).toBe(1); // stadium slot hole
      const outers = res.createdEntities.filter((e) => e.camKerf?.outer).map(exactEntityBBox).sort((a, b) => b.w - a.w);
      const hole = exactEntityBBox(res.createdEntities.find((e) => !e.camKerf?.outer)!);
      expect(Math.abs(outers[0].w - 0.006 - 6)).toBeLessThan(TOL_IN);
      expect(Math.abs(outers[0].h - 0.006 - 4)).toBeLessThan(TOL_IN);
      expect(Math.abs(hole.w + 0.006 - 2)).toBeLessThan(TOL_IN);
      expect(Math.abs(hole.h + 0.006 - 1)).toBeLessThan(TOL_IN);
      expect(Math.abs(outers[1].w - 0.006 - 0.4)).toBeLessThan(TOL_IN);
      expect(Math.abs(outers[1].h - 0.006 - 0.3)).toBeLessThan(TOL_IN);
    }
  });

  // ============================================================================
  // 3. Unclosed contours, branches, duplicate lines: NEVER silent, NEVER guess,
  //    NEVER promote an enclosed hole to an outer outline!
  // ============================================================================

  it('Unclosed stadium (1 mm gap) with Ø10 hole: reports count+location, never offsets hole as outer', () => {
    const d0 = createBlankDocument('unclosed', 'mm');
    const brokenOuter = looseStadium(d0, 50, 20, 100, 40, 1); // 1 mm gap at top-left
    const hole = mkCircle(d0, 50, 20, 5);
    const doc: CadDocument = { ...d0, entities: [...brokenOuter, hole] };

    // Hole MUST NOT be classified as depth 0 outer!
    const depths = getContourDepths(doc);
    expect(depths.has(hole.id)).toBe(false);

    // KERFCOMP must create 0 paths (never offset the hole outward!)
    const plan = planKerfToolpaths(doc, undefined, 6);
    expect(plan.result.createdEntities).toHaveLength(0);
    expect(plan.result.outerCompensated).toBe(0);

    // Standalone KERFCOMP command explains how many unclosed contours and where (coordinates), never silent
    const s0 = startCommand('KERFCOMP', doc, new Set());
    const s1 = handleCommandInput(s0.nextState!, '6', doc, null, 2);
    expect(s1.docPatch).toBeUndefined();
    const log = (s1.logs ?? []).join(' ');
    expect(log).toMatch(/1.*open|unclosed/i);
    expect(log).toMatch(/30|31|40/); // gap coordinate near (30, 40) / (31, 40)
  });

  it('Unclosed contour next to a valid part: valid part still compensated, broken one reported, its hole protected', () => {
    const d0 = createBlankDocument('mixed_broken', 'mm');
    const brokenOuter = looseStadium(d0, 50, 20, 100, 40, 2); // 2 mm gap
    const trappedHole = mkCircle(d0, 50, 20, 5);
    const validOuter = mkRect(d0, 200, 0, 100, 60);
    const validHole = mkCircle(d0, 250, 30, 8);
    const doc: CadDocument = { ...d0, entities: [...brokenOuter, trappedHole, validOuter, validHole] };

    const plan = planKerfToolpaths(doc, undefined, 6);
    expect(plan.result.outerCompensated).toBe(1);
    expect(plan.result.innerCompensated).toBe(1);
    expect(plan.result.sourceIdsOfCreated).not.toContain(trappedHole.id);

    const s0 = startCommand('KERFCOMP', doc, new Set());
    const s1 = handleCommandInput(s0.nextState!, '6', doc, null, 2);
    const log = (s1.logs ?? []).join(' ');
    expect(log).toMatch(/1 outer outline.*1 hole/i);
    expect(log).toMatch(/unclosed|open/i);
  });

  it('Branched loose lines (shared divider between two parts) + hole: refuses to guess, protects hole', () => {
    const d0 = createBlankDocument('branched', 'mm');
    // Two adjacent 60x50 boxes sharing the vertical divider at x=60
    const pieces = [
      mkLine(d0, 0, 0, 60, 0),
      mkLine(d0, 60, 0, 120, 0),
      mkLine(d0, 120, 0, 120, 50),
      mkLine(d0, 120, 50, 60, 50),
      mkLine(d0, 60, 50, 0, 50),
      mkLine(d0, 0, 50, 0, 0),
      mkLine(d0, 60, 0, 60, 50), // shared divider -> branch at (60,0) and (60,50)
    ];
    const hole = mkCircle(d0, 30, 25, 6);
    const doc: CadDocument = { ...d0, entities: [...pieces, hole] };

    expect(getContourDepths(doc).has(hole.id)).toBe(false);
    const plan = planKerfToolpaths(doc, undefined, 4);
    expect(plan.result.createdEntities).toHaveLength(0);

    const s0 = startCommand('KERFCOMP', doc, new Set());
    const s1 = handleCommandInput(s0.nextState!, '4', doc, null, 2);
    const log = (s1.logs ?? []).join(' ');
    expect(log).toMatch(/branch/i);
    expect(log).toMatch(/60/);
  });

  it('Duplicate line on a loose 4-line rectangle + hole: refuses to guess, protects hole', () => {
    const d0 = createBlankDocument('dup_loose', 'mm');
    const pieces = [
      ...looseRect(d0, 0, 0, 100, 60),
      mkLine(d0, 0, 60, 100, 60), // duplicate top edge
    ];
    const hole = mkCircle(d0, 50, 30, 8);
    const doc: CadDocument = { ...d0, entities: [...pieces, hole] };

    expect(getContourDepths(doc).has(hole.id)).toBe(false);
    const plan = planKerfToolpaths(doc, undefined, 4);
    expect(plan.result.createdEntities).toHaveLength(0);

    const s0 = startCommand('KERFCOMP', doc, new Set());
    const s1 = handleCommandInput(s0.nextState!, '4', doc, null, 2);
    const log = (s1.logs ?? []).join(' ');
    expect(log).toMatch(/duplicate/i);
  });

  // ============================================================================
  // 4. DOGBONE & Laser-kerf & Drill-cycle parity on loose-piece contours
  // ============================================================================

  it('DOGBONE auto mode recognizes a closed pocket inside a loose-line outer contour and relieves all 4 corners', () => {
    const d0 = createBlankDocument('dogbone_loose_outer', 'mm');
    const outerPieces = looseStadium(d0, 100, 50, 200, 100);
    const pocket = mkRect(d0, 70, 30, 60, 40);
    const doc: CadDocument = { ...d0, entities: [...outerPieces, pocket] };

    expect(isContourInsideAnother(doc, pocket)).toBe(true);
    const s0 = startCommand('DOGBONE', doc, new Set([pocket.id]));
    expect(s0.nextState?.mode).toBe('dogbone:auto');
    const s1 = handleCommandInput(s0.nextState!, '6', doc, null, 2);
    expect(s1.docPatch).toBeDefined();
    expect(s1.logs?.join(' ')).toContain('4 dog-bone reliefs');
    expect(s1.logs?.join(' ')).toContain('1 hole/pocket');
    const updated = s1.docPatch!(doc);
    // Loose outer pieces remain untouched
    expect(updated.entities.slice(0, 4)).toEqual(outerPieces);
  });

  it('DOGBONE protects a closed pocket inside an unclosed loose outer contour and directly relieves loose pockets', () => {
    // 1) Closed pocket inside an unclosed loose outer contour (1 mm gap): held back (never misclassified as outer)
    const dOpen = createBlankDocument('dogbone_unclosed_outer', 'mm');
    const brokenOuter = looseStadium(dOpen, 100, 50, 200, 100, 1.0);
    const closedPocket = mkRect(dOpen, 70, 30, 60, 40);
    const docOpen: CadDocument = { ...dOpen, entities: [...brokenOuter, closedPocket] };
    const sOpen = startCommand('DOGBONE', docOpen, new Set([closedPocket.id]));
    expect(sOpen.nextState?.mode).toBe('SELECT');
    expect((sOpen.logs ?? []).join(' ')).toMatch(/unclosed|held back/i);

    // 2) Loose 4-line pocket inside a plate: no manual Geometry Doctor pass (auto -> 4 reliefs)
    const d0 = createBlankDocument('dogbone_loose_pocket', 'mm');
    const plate = mkRect(d0, 0, 0, 200, 100);
    const loosePocket = looseRect(d0, 60, 30, 80, 40);
    const doc: CadDocument = { ...d0, entities: [plate, ...loosePocket] };

    const s0 = startCommand('DOGBONE', doc, new Set(loosePocket.map((l) => l.id)));
    expect(s0.nextState?.mode).toBe('dogbone:auto');
    const s3 = handleCommandInput(s0.nextState!, '6', doc, null, 2);
    expect(s3.docPatch).toBeDefined();
    expect(s3.logs?.join(' ')).toContain('4 dog-bone reliefs');
    expect(s3.logs?.join(' ')).toContain('1 hole/pocket');
  });

  it('uses every loose piece in at most one contour across mixed loose and closed shapes', () => {
    const d0 = createBlankDocument('single_use', 'mm');
    const outerA = looseStadium(d0, 60, 30, 120, 60);
    const holeA = looseRect(d0, 40, 15, 40, 30);
    const islandA = mkCircle(d0, 60, 30, 8);
    const outerB = mkRect(d0, 200, 0, 80, 60);
    const holeB = looseStadium(d0, 240, 30, 40, 20);
    const doc: CadDocument = { ...d0, entities: [...outerA, ...holeA, islandA, outerB, ...holeB] };

    const analysis = analyzeCamContours(doc);
    expect(analysis.issues).toHaveLength(0);
    expect(analysis.contours).toHaveLength(5);
    const seen = new Set<string>();
    for (const c of analysis.contours) {
      for (const sid of c.sourceEntityIds) {
        expect(seen.has(sid)).toBe(false);
        seen.add(sid);
      }
    }
    expect(seen.size).toBe(doc.entities.length);
  });

  it('GCODEOUT drills a bit-sized circular hole inside a loose-line outer contour when G81 is active', () => {
    const d0 = createBlankDocument('drill_loose', 'mm');
    const outerPieces = looseStadium(d0, 50, 20, 100, 40);
    const bitHole = mkCircle(d0, 50, 20, 3); // Ø6 mm hole = Ø6 mm bit
    const doc: CadDocument = { ...d0, entities: [...outerPieces, bitHole] };

    const res = exportDocumentToGcode(doc, undefined, {
      cutDepth: 6,
      stepDown: 3,
      toolDiameter: 6,
      drillCycle: 'G81',
      holdingTabs: 2,
      units: 'mm',
    });
    expect(res.error).toBeUndefined();
    const sim = simulateGcodeToolpath(res.gcode);
    expect(sim.drillCount).toBe(1);
    expect(res.gcode).toContain('Outer Profile');
    expect(res.gcode).toContain('Holding tab');
  });

  it('Laser-kerf (0.15 mm) + SVG curve densification on loose stadium + hole stays within 0.005 mm', () => {
    const d0 = createBlankDocument('laser_loose', 'mm');
    const doc: CadDocument = { ...d0, entities: [...looseStadium(d0, 50, 20, 100, 40), mkCircle(d0, 50, 20, 5)] };
    const plan = planKerfToolpaths(doc, undefined, 0.15);
    expect(plan.result.outerCompensated).toBe(1);
    expect(plan.result.innerCompensated).toBe(1);
    const densified = densifyCurvesForCutFile(doc, plan.result.createdEntities);
    const outer = densified.find((e) => e.type === 'polyline') as PolylineEntity;
    const hole = densified.find((e) => e.type === 'circle') as CircleEntity;
    expect(Math.abs(hole.radius - (5 - 0.075))).toBeLessThan(0.001);
    for (const v of outer.vertices) {
      expect(Math.abs(analyticDistToStadium(v, 50, 20, 100, 40) - 0.075)).toBeLessThan(0.005);
    }
  });

  // ============================================================================
  // 5. Performance benchmark: 500 loose-piece parts (each 4 loose pieces + 1 hole)
  // ============================================================================

  it('Performance: 500 loose-piece stadium parts with holes (2500 entities) complete cleanly and quickly', () => {
    const d0 = createBlankDocument('perf500', 'mm');
    const entities: CadEntity[] = [];
    for (let i = 0; i < 500; i++) {
      const col = i % 25;
      const row = Math.floor(i / 25);
      const cx = col * 120 + 50;
      const cy = row * 60 + 20;
      entities.push(...looseStadium(d0, cx, cy, 100, 40), mkCircle(d0, cx, cy, 5));
    }
    const doc: CadDocument = { ...d0, entities };
    const t0 = cpuNow();
    const plan = planKerfToolpaths(doc, undefined, 6);
    const elapsedMs = cpuNow() - t0;
    expect(plan.result.outerCompensated).toBe(500);
    expect(plan.result.innerCompensated).toBe(500);
    expect(plan.result.createdEntities).toHaveLength(1000);
    // Keep well under 5 s even under load (target << 1 s)
    expect(elapsedMs).toBeLessThan(5000);
    // Emit measurement for report evidence
    console.info(`[BENCH 500 loose parts] ${elapsedMs.toFixed(1)} ms (2500 input entities -> 1000 kerf paths)`);
  });

  it('localizes Studio contour issue warnings cleanly across all 13 UI languages (formal Sie/usted)', async () => {
    const langs = SUPPORTED_APP_LANGUAGES as readonly AppLanguage[];
    await Promise.all(langs.map((l) => loadAppLanguage(l)));
    const d0 = createBlankDocument('i18n_issues', 'mm');
    const broken = looseStadium(d0, 50, 20, 100, 40, 1.0);
    const hole = mkCircle(d0, 50, 20, 5);
    const doc: CadDocument = { ...d0, entities: [...broken, hole] };
    const analysis = analyzeCamContours(doc);
    expect(analysis.issues).toHaveLength(1);
    const enMsg = camContourIssuesText(analysis.issues, 'en');
    for (const lang of langs) {
      const msg = camContourIssuesText(analysis.issues, lang);
      expect(msg.length, `non-empty warning for ${lang}`).toBeGreaterThan(20);
      expect(msg, `coords preserved for ${lang}`).toContain('(21, 40)');
      expect(msg, `no raw placeholders for ${lang}`).not.toMatch(/\{v\d\}|\{count\}|\{at\}/);
      if (lang !== 'en') expect(msg, `translated for ${lang}`).not.toBe(enMsg);
      if (lang === 'de') expect(msg).toContain('Sie');
      if (lang === 'es') expect(msg).toMatch(/Ciérrelos|límpielos/);
    }
  });
});

describe('relief regression', () => {
  it('uses the kerf chain, replaces the selected chain, resolves one picked piece, and cuts each outline once', () => {
    const doc = createBlankDocument('chain', 'mm');
    const plate = looseRect(doc, 0, 0, 200, 120);
    const pocket = [mkLine(doc, 30, 30, 80, 30), mkArc(doc, 80, 50, 20, -Math.PI / 2, Math.PI / 2),
      mkLine(doc, 80, 70, 30, 70), mkLine(doc, 30, 70, 30, 30.049)];
    doc.layers.push({ ...doc.layers[0], name: 'other' });
    pocket[1].layer = 'other';
    pocket[0].lineweight = 0.6;
    pocket[2].cutListMeta = { partName: 'Pocket' };
    pocket[0].url = 'https://example.org/';
    doc.entities.push(...plate, ...pocket);
    const original = structuredClone(doc.entities);
    const sel = new Set([pocket[1].id]);
    const start = startCommand('DOGBONE', doc, sel);
    expect(start.nextState?.mode).toBe('dogbone:auto');
    const done = handleCommandInput(start.nextState!, '6', doc, null, 2);
    expect(done.pushUndo).toBe(true);
    expect(done.logs?.join(' ')).toContain('2 dog-bone reliefs');
    const next = done.docPatch!(doc);
    expect(doc.entities).toEqual(original);
    expect(next.entities).toHaveLength(5);
    expect(next.entities.slice(0, 4)).toEqual(plate);
    expect(next.entities[4]).toMatchObject({ layer: pocket[0].layer, lineweight: 0.6, url: pocket[0].url, cutListMeta: pocket[2].cutListMeta });
    expect(done.logs?.join(' ')).toContain('Joined 4');
    const analysis = analyzeCamContours(next);
    expect(analysis.contours).toHaveLength(2);
    const relieved = analysis.contourByEntityId.get(next.entities[4].id)!;
    expect(relieved.depth).toBe(1);
    expect(relieved.entity.camDogbone?.bitDiameter).toBe(6);
    const reopened = deserializeProject(serializeProject(next));
    expect(analyzeCamContours(reopened).contourById.get(relieved.id)?.entity.camDogbone?.bitDiameter).toBe(6);
    const local = sheetLocalCutDoc(reopened, [relieved.id], pt(10, 10));
    const localPath = analyzeCamContours(local).contourById.get(relieved.id)!;
    expect(localPath.entity.camDogbone?.bitDiameter).toBe(6);
    expect(localPath.bbox.minX).toBeCloseTo(relieved.bbox.minX - 10, 6);
    const plan = planKerfToolpaths(next, undefined, 6);
    expect(plan.result.createdEntities).toHaveLength(2);
    expect(plan.result.createdEntities.find(e => !e.camKerf?.outer)?.camKerf?.sourceId).toBe(relieved.id);
    expect(planKerfToolpaths(next, [...done.selection!], 6).sourceIds).toEqual([relieved.id]);
  });

  it('replaces an earlier kerf on the loose source, never cutting it twice', () => {
    const doc = createBlankDocument('kerf before relief', 'mm');
    const pieces = looseRect(doc, 20, 20, 40, 40);
    doc.entities.push(mkRect(doc, 0, 0, 100, 100), ...pieces);
    const cut = applyKerfToolpathPlan(doc, planKerfToolpaths(doc, undefined, 6));
    const id = analyzeCamContours(cut).contourByEntityId.get(pieces[0].id)!.id;
    const start = startCommand('DOGBONE', cut, new Set([pieces[2].id]));
    const done = handleCommandInput(start.nextState!, '6', cut, null, 2);
    const relieved = done.docPatch!(cut);
    expect(done.joinedIds?.get(pieces[2].id)).toBe(id);
    expect(getKerfPaths(relieved).get(id)?.fresh).toBe(false);
    const final = applyKerfToolpathPlan(relieved, planKerfToolpaths(relieved, undefined, 6));
    expect(getKerfPaths(final).get(id)?.fresh).toBe(true);
    expect(final.entities.filter(e => e.camKerf)).toHaveLength(2);
  });

  it('skips previously relieved outlines even with a new bit and leaves the kerf fresh', async () => {
    const doc = createBlankDocument('pocket', 'mm');
    const pocket = mkRect(doc, 10, 10, 50, 50);
    doc.entities.push(mkRect(doc, 0, 0, 100, 100), pocket);
    const start = startCommand('DOGBONE', doc, new Set([pocket.id]));
    const first = handleCommandInput(start.nextState!, '1/4"', doc, null, 2).docPatch!(doc);
    expect(first.entities[1].camDogbone?.bitDiameter).toBeCloseTo(6.35);
    const cut = applyKerfToolpathPlan(first, planKerfToolpaths(first, undefined, 6.35));
    const again = startCommand('DOGBONE', cut, new Set([pocket.id]));
    expect(again.nextState).toBeNull();
    expect(again.docPatch).toBeUndefined();
    expect(again.pushUndo).toBeFalsy();
    expect(getKerfPaths(cut).get(pocket.id)?.fresh).toBe(true);
    const note = again.logs![0];
    expect(note).toContain('already have reliefs');
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const text = writtenHistoryLine(note, lang) ?? note;
      expect(text, lang).toContain('Ctrl+Z');
      if (lang !== 'en') expect(text, lang).not.toBe(note);
    }
  });

  it('uses the same gap limit, issue count and coordinates as kerf, and respects a locked member', () => {
    const doc = createBlankDocument('gap', 'mm');
    const pieces = looseRect(doc, 10, 10, 40, 40);
    pieces[3].p2.y += 0.051;
    doc.entities.push(...pieces);
    const ids = new Set(pieces.map(e => e.id));
    const dog = startCommand('DOGBONE', doc, ids);
    const kerf = handleCommandInput(startCommand('KERFCOMP', doc, ids).nextState!, '6', doc, null, 2);
    expect(dog.nextState?.mode).toBe('SELECT');
    const issue = dog.logs![0].match(/1 unclosed contour at .+?(?=\. Close)/)?.[0];
    expect(issue).toBeTruthy();
    expect(kerf.logs![0]).toContain(issue);
    expect(dog.logs![1]).toContain('1 open outline');
    const locked = { ...doc, layers: [...doc.layers, { ...doc.layers[0], name: 'fixed', locked: true }],
      entities: looseRect(doc, 10, 10, 40, 40) };
    locked.entities[2].layer = 'fixed';
    expect(startCommand('DOGBONE', locked, new Set([locked.entities[0].id])).logs?.join(' ')).toContain('locked layer');
  });

  it('names the repair chip in the advice and translates the doctor actions', async () => {
    const doc = createBlankDocument('repair', 'mm');
    doc.entities.push(...looseRect(doc, 0, 0, 100, 50), mkLine(doc, 0, 0, 100, 0));
    const repair = startCommand('DOGBONE', doc, new Set(doc.entities.map(e => e.id)));
    const chip = repair.nextState!.options.find(o => o.keyword === 'GEOMDOCTOR')!;
    const doctor = handleCommandInput(repair.nextState!, 'GEOMDOCTOR', doc, null, 2).nextState!;
    const advice = repair.logs!.find(l => l.includes('Close the selected outlines first'))!;
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      for (const action of doctor.options) {
        expect(commandPrompt(doctor, lang), lang).toContain(commandChoiceLabel(action, 'GEOMDOCTOR', lang));
      }
      expect(writtenHistoryLine(advice, lang) ?? advice).toContain(commandChoiceLabel(chip, 'DOGBONE', lang));
      const label = (name: string, command: string) => commandChoiceLabel({ label: name, keyword: '' }, command, lang);
      if (lang !== 'en') {
        expect(label('Close the selected outlines first', 'DOGBONE'), lang).not.toBe('Close the selected outlines first');
        expect(label('Apply fixes', 'GEOMDOCTOR'), lang).not.toBe('Apply fixes');
        expect(label('Cancel', 'GEOMDOCTOR'), lang).not.toBe('Cancel');
      }
    }
  });
});
