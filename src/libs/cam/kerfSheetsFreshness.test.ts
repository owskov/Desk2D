import { describe, expect, it } from 'vitest';
import {
  CadDocument,
  CadEntity,
  CircleEntity,
  PolylineEntity,
  SplineEntity,
  createBlankDocument,
  makeBaseProps,
  rotateEntity,
  sampleSplineEntity,
  scaleEntity,
  translateEntity,
} from '@core/index';
import { closestPointOnArc, decomposePolyline, dist, distPointToSegment, pt, sampleArc, type Point2D } from '@geom/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '../dwg/index';
import { prepareSelectionCopy } from '../../engine/copySelection';
import {
  CAM_KERF_LAYER,
  applyKerfToolpathPlan,
  camGeometrySignature,
  exportDocumentToGcode,
  findKerfPathsFor,
  getContourDepths,
  getKerfPaths,
  planKerfToolpaths,
} from './camOps';
import { KERF_MATCH_TOL_MM, kerfMatchTolerance, kerfWidthMatches } from './kerfValidation';
import { productionDataDropped } from './productionExchange';
import { nestSheetsOnlyDoc } from './nestExport';
import { nestParts2D } from './nestingEngine';
import { sheetLocalCutDoc, sheetTranslation, splitCutByNestSheet } from './nestSheetCut';

// ============================================================================
// Independent NC-to-contour distance checker (parses G0/G1/G2/G3 directly —
// completely independent of Desk2D's CAM simulator and contour engine)
// ============================================================================

type CachedSource =
  | { kind: 'circle'; center: Point2D; radius: number }
  | { kind: 'pieces'; pieces: ReturnType<typeof decomposePolyline> }
  | { kind: 'poly'; pts: Point2D[] };

function prepareSourceContours(localSourceContours: readonly CadEntity[]): CachedSource[] {
  return localSourceContours.map((ent): CachedSource => {
    if (ent.type === 'circle') return { kind: 'circle', center: ent.center, radius: ent.radius };
    if (ent.type === 'polyline') return { kind: 'pieces', pieces: decomposePolyline(ent.vertices, true) };
    if (ent.type === 'spline') return { kind: 'poly', pts: sampleSplineEntity(ent, 256) };
    return { kind: 'poly', pts: [] };
  });
}

function minDistPointToCached(p: Point2D, src: CachedSource): number {
  if (src.kind === 'circle') {
    return Math.abs(dist(p, src.center) - src.radius);
  }
  if (src.kind === 'pieces') {
    let best = Infinity;
    for (const pc of src.pieces) {
      const d = pc.kind === 'line'
        ? distPointToSegment(p, pc.p1, pc.p2)
        : closestPointOnArc(p, pc.arc).dist;
      if (d < best) best = d;
    }
    return best;
  }
  let best = Infinity;
  const { pts } = src;
  for (let i = 0; i < pts.length; i++) {
    const d = distPointToSegment(p, pts[i], pts[(i + 1) % pts.length]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Independently parse raw G-code (G0/G1/G2/G3 with G90 absolute XY and G91.1 relative I/J)
 * and sample exact points along every cutting line and circular arc to measure the true
 * perpendicular distance from the NC toolpath to the source contours.
 */
function measureNcOffsetDistances(gcode: string, localSourceContours: readonly CadEntity[]): { minDist: number; maxDist: number; samples: number } {
  const cached = prepareSourceContours(localSourceContours);
  let x = 0;
  let y = 0;
  let z = 5;
  let minDist = Infinity;
  let maxDist = 0;
  let samples = 0;

  const checkPoint = (p: Point2D) => {
    let best = Infinity;
    for (const src of cached) {
      const d = minDistPointToCached(p, src);
      if (d < best) best = d;
    }
    if (best < minDist) minDist = best;
    if (best > maxDist) maxDist = best;
    samples++;
  };

  for (const rawLine of gcode.split(/\r?\n/)) {
    const line = rawLine.replace(/\(.*?\)/g, '').trim();
    if (!line) continue;
    const gMatch = /^G0*([0123])\b/.exec(line);
    if (!gMatch) continue;
    const g = Number(gMatch[1]);
    const num = (letter: string): number | undefined => {
      const m = new RegExp(`\\b${letter}([-+]?\\d*\\.?\\d+)`).exec(line);
      return m ? Number(m[1]) : undefined;
    };
    const nx = num('X') ?? x;
    const ny = num('Y') ?? y;
    const nz = num('Z') ?? z;
    const iVal = num('I') ?? 0;
    const jVal = num('J') ?? 0;

    if (g === 0) {
      x = nx;
      y = ny;
      z = nz;
      continue;
    }
    const cutting = z < 0 || nz < 0;
    const xyMoved = Math.hypot(nx - x, ny - y) > 1e-6 || (g >= 2 && Math.hypot(iVal, jVal) > 1e-6);
    if (cutting && xyMoved) {
      if (g === 1) {
        for (const t of [0, 0.25, 0.5, 0.75, 1]) {
          checkPoint(pt(x + (nx - x) * t, y + (ny - y) * t));
        }
      } else {
        const cx = x + iVal;
        const cy = y + jVal;
        const r = Math.hypot(iVal, jVal);
        const a0 = Math.atan2(y - cy, x - cx);
        const a1 = Math.atan2(ny - cy, nx - cx);
        const cw = g === 2;
        const fullCircle = Math.hypot(nx - x, ny - y) < 1e-5;
        let sweep: number;
        if (fullCircle) {
          sweep = cw ? -Math.PI * 2 : Math.PI * 2;
        } else {
          sweep = a1 - a0;
          if (cw && sweep >= 0) sweep -= Math.PI * 2;
          if (!cw && sweep <= 0) sweep += Math.PI * 2;
        }
        const steps = Math.max(8, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * 48));
        for (let s = 0; s <= steps; s++) {
          const a = a0 + (sweep * s) / steps;
          checkPoint(pt(cx + r * Math.cos(a), cy + r * Math.sin(a)));
        }
      }
    }
    x = nx;
    y = ny;
    z = nz;
  }
  return { minDist, maxDist, samples };
}

function makeRingDoc(units: 'mm' | 'in' = 'mm', scale = 1): CadDocument {
  const d = createBlankDocument('Ring410', units);
  const base = makeBaseProps(d);
  d.entities.push(
    { ...base, id: 'R0', type: 'circle', center: pt(-200 * scale, -200 * scale), radius: 42 * scale },
    { ...base, id: 'R1', type: 'circle', center: pt(-200 * scale, -200 * scale), radius: 14 * scale },
  );
  return d;
}

function makeMixedSheetDoc(): CadDocument {
  const d = createBlankDocument('MixedSheet', 'mm');
  const base = makeBaseProps(d);
  // 1) Ring Ø84/28
  d.entities.push(
    { ...base, id: 'ring_outer', type: 'circle', center: pt(-300, -100), radius: 42 },
    { ...base, id: 'ring_hole', type: 'circle', center: pt(-300, -100), radius: 14 },
  );
  // 2) Frame with rounded arc corner (bulge) + round hole
  const r = 10;
  const bulge90 = Math.tan(Math.PI / 8); // 90 deg CCW arc
  const frame: PolylineEntity = {
    ...base,
    id: 'frame_outer',
    type: 'polyline',
    closed: true,
    vertices: [
      { x: -180 + r, y: -150 },
      { x: -80 - r, y: -150, bulge: bulge90 },
      { x: -80, y: -150 + r },
      { x: -80, y: -70 - r, bulge: bulge90 },
      { x: -80 - r, y: -70 },
      { x: -180 + r, y: -70, bulge: bulge90 },
      { x: -180, y: -70 - r },
      { x: -180, y: -150 + r, bulge: bulge90 },
    ],
  };
  const frameHole: CircleEntity = { ...base, id: 'frame_hole', type: 'circle', center: pt(-130, -110), radius: 12 };
  // 3) Closed spline part (organic cam shape)
  const spline: SplineEntity = {
    ...base,
    id: 'spline_part',
    type: 'spline',
    closed: true,
    degree: 3,
    mode: 'fit',
    points: [
      pt(-300, -260),
      pt(-250, -250),
      pt(-230, -210),
      pt(-260, -180),
      pt(-310, -190),
      pt(-325, -230),
    ],
  };
  d.entities.push(frame, frameHole, spline);
  return d;
}

function exportSheetsNc(doc: CadDocument, toolDia: number) {
  const kerfInfo = getKerfPaths(doc);
  const packedSources = doc.entities.filter((e) => !e.camKerf && e.nestCopy?.role === 'part');
  const cutIds = packedSources.map((e) => {
    const k = kerfInfo.get(e.id);
    return k?.fresh ? k.kerfId : e.id;
  });
  const depths = getContourDepths(doc);
  const depthById = new Map<string, number>();
  for (const e of packedSources) {
    const d = depths.get(e.id) ?? 0;
    depthById.set(e.id, d);
    const k = kerfInfo.get(e.id);
    if (k) depthById.set(k.kerfId, d);
  }
  const split = splitCutByNestSheet(doc, cutIds);
  const units = doc.settings.units === 'in' ? 'in' : 'mm';
  return split.sheets.map((s) => {
    const localCut = sheetLocalCutDoc(doc, s.ids, s.origin);
    const srcIds = s.ids.map((id) => doc.entities.find((e) => e.id === id)?.camKerf?.sourceId ?? id);
    const localSrc = sheetLocalCutDoc(doc, srcIds, s.origin);
    const res = exportDocumentToGcode(localCut, s.ids, {
      postProcessor: 'linuxcnc',
      units,
      toolDiameter: toolDia,
      cutDepth: units === 'in' ? 0.1 : 2,
      stepDown: units === 'in' ? 0.1 : 2,
      depthById,
    });
    return { sheet: s, gcode: res.gcode, error: res.error, localSrc: localSrc.entities };
  });
}

describe('Sheets-only kerf path freshness and shared validation tolerance', () => {
  it('1) reproduces and fixes ring3 (410;205) Sheets-only F2D reopen + legacy un-resigned signatures', () => {
    const src = makeRingDoc('mm', 1);
    const nested = nestParts2D(src, ['R0', 'R1'], {
      sheetWidth: 120,
      sheetHeight: 120,
      sheetMargin: 10,
      spacing: 5,
      origin: pt(410, 205),
      timeBudgetMs: 300,
    }).doc;
    const packedIds = nested.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id);
    const full = applyKerfToolpathPlan(nested, planKerfToolpaths(nested, packedIds, 3));
    expect([...getKerfPaths(full).values()].every((k) => k.fresh)).toBe(true);

    // Save Sheets-only F2D and reopen
    const sheetsDoc = nestSheetsOnlyDoc(full);
    const reopened = deserializeProject(serializeProject(sheetsDoc));
    const info = getKerfPaths(reopened);
    expect(info.size).toBe(2);
    expect([...info.values()].every((k) => k.fresh)).toBe(true);

    // NC must match recomputation bit-for-bit AND keep exact 1.5 mm offset from both circles
    const ncReopened = exportSheetsNc(reopened, 3);
    const recomputed = applyKerfToolpathPlan(reopened, planKerfToolpaths(reopened, undefined, 3));
    const ncRecomputed = exportSheetsNc(recomputed, 3);
    expect(ncReopened).toHaveLength(1);
    expect(ncReopened[0].gcode).toBe(ncRecomputed[0].gcode);
    const dCheck = measureNcOffsetDistances(ncReopened[0].gcode, ncReopened[0].localSrc);
    expect(dCheck.samples).toBeGreaterThan(0);
    expect(dCheck.minDist).toBeCloseTo(1.5, 2);
    expect(dCheck.maxDist).toBeCloseTo(1.5, 2);

    // Also accept a pre-existing F2D file saved before this fix (shifted to (0,0) with old signatures from (410,205))
    const legacy = deserializeProject(serializeProject(sheetsDoc));
    for (const e of legacy.entities) {
      if (e.camKerf) {
        e.camKerf = { ...e.camKerf, sourceSig: '230:1yo8ter', pathSig: '232:1lylbyf' };
      }
    }
    const legacyInfo = getKerfPaths(legacy);
    expect(legacyInfo.size).toBe(2);
    expect([...legacyInfo.values()].every((k) => k.fresh)).toBe(true);
  });

  it('2) shared tolerance: green inside <= 0.001 mm rounding, red outside (> 0.001 mm, Ø3→Ø3.01, 0.01 mm shift)', () => {
    expect(KERF_MATCH_TOL_MM).toBe(0.001);
    expect(kerfMatchTolerance('mm')).toBeCloseTo(0.001, 12);
    expect(kerfMatchTolerance('in')).toBeCloseTo(0.001 / 25.4, 12);

    // Width check (shared rule for G-code and future kerf-foraeldet-skaerefil)
    expect(kerfWidthMatches(3, 3, 'mm')).toBe(true);
    expect(kerfWidthMatches(3, 3 + 1e-9, 'mm')).toBe(true);
    expect(kerfWidthMatches(3, 3.0005, 'mm')).toBe(true);
    expect(kerfWidthMatches(3, 3.0015, 'mm')).toBe(false);
    expect(kerfWidthMatches(3, 3.01, 'mm')).toBe(false);
    expect(kerfWidthMatches(3 / 25.4, 3 / 25.4 + 1e-8, 'in')).toBe(true);
    expect(kerfWidthMatches(3 / 25.4, 3.01 / 25.4, 'in')).toBe(false);

    // Geometric freshness boundary around 0.001 mm
    const d = createBlankDocument('Boundary', 'mm');
    const c: CircleEntity = { ...makeBaseProps(d), id: 'c1', type: 'circle', center: pt(100, 100), radius: 20 };
    d.entities.push(c);
    const withKerf = applyKerfToolpathPlan(d, planKerfToolpaths(d, ['c1'], 3));
    expect(getKerfPaths(withKerf).get('c1')?.fresh).toBe(true);

    // Sub-tolerance rounding (0.0005 mm < 0.001 mm) -> GREEN
    const subTolShift: CadDocument = {
      ...withKerf,
      entities: withKerf.entities.map((e) => (e.id === 'c1' ? translateEntity(e, 0.0005, 0) : e)),
    };
    expect(getKerfPaths(subTolShift).get('c1')?.fresh).toBe(true);

    // Just over tolerance (0.002 mm > 0.001 mm) -> RED
    const overTolShift: CadDocument = {
      ...withKerf,
      entities: withKerf.entities.map((e) => (e.id === 'c1' ? translateEntity(e, 0.002, 0) : e)),
    };
    expect(getKerfPaths(overTolShift).get('c1')?.fresh).toBe(false);
    expect(findKerfPathsFor(overTolShift, ['c1']).size).toBe(0);

    // Contour shifted 0.01 mm -> RED
    const shift001: CadDocument = {
      ...withKerf,
      entities: withKerf.entities.map((e) => (e.id === 'c1' ? translateEntity(e, 0.01, 0) : e)),
    };
    expect(getKerfPaths(shift001).get('c1')?.fresh).toBe(false);

    // Kerf path shifted 0.01 mm alone -> RED
    const pathShift001: CadDocument = {
      ...withKerf,
      entities: withKerf.entities.map((e) => (e.camKerf ? translateEntity(e, 0, 0.01) : e)),
    };
    expect(getKerfPaths(pathShift001).get('c1')?.fresh).toBe(false);

    // Diameter changed Ø3 -> Ø3.01 mm (radius +0.005 mm) -> RED
    const holeDoc = createBlankDocument('Dia3', 'mm');
    holeDoc.entities.push(
      { ...makeBaseProps(holeDoc), id: 'plate', type: 'polyline', closed: true, vertices: [pt(0, 0), pt(50, 0), pt(50, 50), pt(0, 50)] },
      { ...makeBaseProps(holeDoc), id: 'h3', type: 'circle', center: pt(25, 25), radius: 1.5 },
    );
    const holeKerf = applyKerfToolpathPlan(holeDoc, planKerfToolpaths(holeDoc, ['plate', 'h3'], 1));
    expect(getKerfPaths(holeKerf).get('h3')?.fresh).toBe(true);
    const hole301: CadDocument = {
      ...holeKerf,
      entities: holeKerf.entities.map((e) => (e.id === 'h3' && e.type === 'circle' ? { ...e, radius: 1.505 } : e)),
    };
    expect(getKerfPaths(hole301).get('h3')?.fresh).toBe(false);

    // Deliberately invalidated empty signature (as written by productionExchange for stale paths) -> RED
    const explicitStale: CadDocument = {
      ...withKerf,
      entities: withKerf.entities.map((e) => (e.camKerf ? { ...e, camKerf: { ...e.camKerf, sourceSig: '' } } : e)),
    };
    expect(getKerfPaths(explicitStale).get('c1')?.fresh).toBe(false);

    // Scaled contour + path together (2x) -> width no longer matches offset -> RED
    const scaled2x: CadDocument = {
      ...withKerf,
      entities: withKerf.entities.map((e) => scaleEntity(e, pt(0, 0), 2)),
    };
    expect(getKerfPaths(scaled2x).get('c1')?.fresh).toBe(false);
  });

  it('3a) MOVE, COPY and ROTATE of a compensated sheet (ring, arced frame, spline, holes) keep valid paths and exact NC offsets', async () => {
    const src = makeMixedSheetDoc();
    const srcIds = src.entities.map((e) => e.id);
    const nested = nestParts2D(src, srcIds, {
      sheetWidth: 350,
      sheetHeight: 280,
      sheetMargin: 10,
      spacing: 12,
      origin: pt(410, 205),
      timeBudgetMs: 400,
    }).doc;
    const packedIds = nested.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id);
    expect(packedIds).toHaveLength(5); // ring(2) + frame(2) + spline(1)
    const full = applyKerfToolpathPlan(nested, planKerfToolpaths(nested, packedIds, 3));
    expect(getKerfPaths(full).size).toBe(5);
    expect([...getKerfPaths(full).values()].every((k) => k.fresh)).toBe(true);

    // Sheets-only F2D save & reopen keeps ALL 5 parts AND ALL 5 kerf paths (circles, arced polyline, spline)
    const sheetsReopened = deserializeProject(serializeProject(nestSheetsOnlyDoc(full)));
    expect(getKerfPaths(sheetsReopened).size).toBe(5);
    expect([...getKerfPaths(sheetsReopened).values()].every((k) => k.fresh)).toBe(true);

    const sheetNc = exportSheetsNc(sheetsReopened, 3);
    expect(sheetNc).toHaveLength(1);
    expect(sheetNc[0].error).toBeUndefined();
    const sheetDist = measureNcOffsetDistances(sheetNc[0].gcode, sheetNc[0].localSrc);
    expect(sheetDist.minDist).toBeGreaterThanOrEqual(1.48);
    expect(sheetDist.maxDist).toBeLessThanOrEqual(1.52);

    // A package can write all three formats from the same document. No duplicate cut curves.
    const sheets = nestSheetsOnlyDoc(full);
    const dxf = writeDxf(sheets);
    for (const back of [parseDxf(dxf), (await parseDwg(writeDwgR2000(sheets))).doc]) {
      expect(back.entities.filter(e => !e.camKerf)).toHaveLength(5);
      expect(back.entities.filter(e => e.camKerf)).toHaveLength(5);
      expect([...getKerfPaths(back).values()].filter(k => k.fresh)).toHaveLength(5);
      expect(exportSheetsNc(back, 3)[0].gcode).toBe(sheetNc[0].gcode);
    }
    for (const back of [parseDxf(writeDxf(full)), (await parseDwg(writeDwgR2000(full))).doc]) {
      expect(productionDataDropped(back)).toBe(false);
      expect([...getKerfPaths(back).values()].filter(k => k.fresh)).toHaveLength(5);
      expect(exportSheetsNc(back, 3)[0].gcode).toBe(sheetNc[0].gcode);
    }
    const edited = dxf.replace(/(\nAcDbSpline\r?\n[\s\S]*?\n11\r?\n)([-.\d]+)/, (_, prefix, x) => prefix + (Number(x) + 0.01));
    expect(edited).not.toBe(dxf);
    const changed = parseDxf(edited);
    expect(productionDataDropped(changed)).toBe(true);
    expect(getKerfPaths(changed).size).toBe(0);

    // MOVE entire sheet (parts + frame + kerf paths) by (123.456, -78.912)
    const sheetAllIds = new Set(full.entities.filter((e) => e.nestCopy || e.camKerf).map((e) => e.id));
    const moveFn = sheetTranslation(full, sheetAllIds, 123.456, -78.912, false);
    const moved: CadDocument = {
      ...full,
      entities: full.entities.map((e) => (sheetAllIds.has(e.id) ? moveFn(e) : e)),
    };
    const movedReopened = deserializeProject(serializeProject(moved));
    expect(getKerfPaths(movedReopened).size).toBe(5);
    expect([...getKerfPaths(movedReopened).values()].every((k) => k.fresh)).toBe(true);
    const movedSheetsReopened = deserializeProject(serializeProject(nestSheetsOnlyDoc(movedReopened)));
    expect([...getKerfPaths(movedSheetsReopened).values()].every((k) => k.fresh)).toBe(true);
    expect(exportSheetsNc(movedSheetsReopened, 3)[0].gcode).toBe(sheetNc[0].gcode);

    // COPY entire sheet via prepareSelectionCopy (the exact COPY command path)
    const copySources = full.entities.filter((e) => sheetAllIds.has(e.id));
    const copied = prepareSelectionCopy(full, copySources, { action: 'move', ids: sheetAllIds, dx: 400, dy: 0 }).apply(full);
    const copiedReopened = deserializeProject(serializeProject(copied));
    expect(getKerfPaths(copiedReopened).size).toBe(10);
    expect([...getKerfPaths(copiedReopened).values()].every((k) => k.fresh)).toBe(true);
    const copiedNc = exportSheetsNc(copiedReopened, 3);
    expect(copiedNc).toHaveLength(2);
    expect(copiedNc[0].gcode).toBe(sheetNc[0].gcode);
    expect(copiedNc[1].gcode).toBe(sheetNc[0].gcode);

    // ROTATE entire sheet by 90 deg and 37 deg
    for (const deg of [90, 37]) {
      const rad = (deg * Math.PI) / 180;
      const rotated: CadDocument = {
        ...full,
        entities: full.entities.map((e) => (sheetAllIds.has(e.id) ? rotateEntity(e, pt(500, 300), rad) : e)),
      };
      const rotReopened = deserializeProject(serializeProject(rotated));
      expect(getKerfPaths(rotReopened).size).toBe(5);
      expect([...getKerfPaths(rotReopened).values()].every((k) => k.fresh), `rotate ${deg} deg`).toBe(true);
      const rotNc = exportSheetsNc(rotReopened, 3);
      expect(rotNc).toHaveLength(1);
      const rotDist = measureNcOffsetDistances(rotNc[0].gcode, rotNc[0].localSrc);
      expect(rotDist.minDist, `rotate ${deg} minDist`).toBeGreaterThanOrEqual(1.48);
      expect(rotDist.maxDist, `rotate ${deg} maxDist`).toBeLessThanOrEqual(1.52);
    }
  });

  it('3b) inches, multiple sheets (including overlapping sheets separated by nestSheetsOnlyDoc), and DXF/DWG round-trip', async () => {
    // Inches: ring Ø3.307" / Ø1.102" with 0.125" (1/8") cutter at origin (16, 8) in
    const k = 1 / 25.4;
    const inSrc = makeRingDoc('in', k);
    const inNested = nestParts2D(inSrc, ['R0', 'R1'], {
      sheetWidth: 6,
      sheetHeight: 6,
      sheetMargin: 0.5,
      spacing: 0.25,
      origin: pt(16, 8),
      timeBudgetMs: 300,
    }).doc;
    const inPacked = inNested.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id);
    const inFull = applyKerfToolpathPlan(inNested, planKerfToolpaths(inNested, inPacked, 0.125));
    const inReopened = deserializeProject(serializeProject(nestSheetsOnlyDoc(inFull)));
    expect(getKerfPaths(inReopened).size).toBe(2);
    expect([...getKerfPaths(inReopened).values()].every((kp) => kp.fresh)).toBe(true);
    const inNc = exportSheetsNc(inReopened, 0.125);
    expect(inNc).toHaveLength(1);
    expect(inNc[0].gcode).toContain('G20');
    const inDist = measureNcOffsetDistances(inNc[0].gcode, inNc[0].localSrc);
    expect(inDist.minDist).toBeCloseTo(0.0625, 3);
    expect(inDist.maxDist).toBeCloseTo(0.0625, 3);

    // Multiple sheets (2 sheets in one run + overlapping second run separated by nestSheetsOnlyDoc)
    const multiSrc = makeRingDoc('mm', 1);
    const multiNested = nestParts2D(multiSrc, ['R0', 'R1'], {
      sheetWidth: 120,
      sheetHeight: 120,
      sheetMargin: 10,
      spacing: 5,
      origin: pt(410, 205),
      quantities: { R0: 2 },
      timeBudgetMs: 300,
    }).doc;
    const multiPacked = multiNested.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id);
    const multiFull = applyKerfToolpathPlan(multiNested, planKerfToolpaths(multiNested, multiPacked, 3));
    expect(getKerfPaths(multiFull).size).toBe(4);
    const multiReopened = deserializeProject(serializeProject(nestSheetsOnlyDoc(multiFull)));
    expect(getKerfPaths(multiReopened).size).toBe(4);
    expect([...getKerfPaths(multiReopened).values()].every((kp) => kp.fresh)).toBe(true);
    const multiNc = exportSheetsNc(multiReopened, 3);
    expect(multiNc).toHaveLength(2);
    for (const s of multiNc) {
      const d = measureNcOffsetDistances(s.gcode, s.localSrc);
      expect(d.minDist).toBeCloseTo(1.5, 2);
      expect(d.maxDist).toBeCloseTo(1.5, 2);
    }

    // DXF and DWG round-trip of sheets-only geometry: curves keep exact geometry and fresh kerf after re-applying or DXF/DWG rounding
    const sheetBare = nestSheetsOnlyDoc(inNested);
    const dxfBack = parseDxf(writeDxf(sheetBare), 'in_sheets.dxf');
    const dwgBack = (await parseDwg(writeDwgR2000(sheetBare), 'in_sheets.dwg')).doc;
    for (const reopened of [dxfBack, dwgBack]) {
      const kerfed = applyKerfToolpathPlan(reopened, planKerfToolpaths(reopened, undefined, 0.125));
      expect(getKerfPaths(kerfed).size).toBe(2);
      expect([...getKerfPaths(kerfed).values()].every((kp) => kp.fresh)).toBe(true);
      const ids = [...getKerfPaths(kerfed).values()].map((kp) => kp.kerfId);
      const gcode = exportDocumentToGcode(kerfed, ids, {
        postProcessor: 'linuxcnc',
        units: 'in',
        toolDiameter: 0.125,
        cutDepth: 0.1,
        stepDown: 0.1,
      }).gcode;
      const d = measureNcOffsetDistances(gcode, reopened.entities);
      expect(d.minDist).toBeCloseTo(0.0625, 3);
      expect(d.maxDist).toBeCloseTo(0.0625, 3);
    }
  });

  it('3c) overlapping sheets separated by nestSheetsOnlyDoc, stale paths never promoted, polyline/arc 0.01 mm edits blocked, and chained loose contours', () => {
    // Two overlapping sheets at the same origin (410, 205) so nestSheetsOnlyDoc assigns different (dx, dy) to sheet 1 and sheet 2
    const srcA = makeRingDoc('mm', 1);
    const runA = nestParts2D(srcA, ['R0', 'R1'], {
      sheetWidth: 120, sheetHeight: 120, sheetMargin: 10, spacing: 5, origin: pt(410, 205), timeBudgetMs: 300,
    }).doc;
    const srcB = makeRingDoc('mm', 1);
    const runB = nestParts2D(srcB, ['R0', 'R1'], {
      sheetWidth: 150, sheetHeight: 140, sheetMargin: 10, spacing: 5, origin: pt(410, 205), timeBudgetMs: 300,
    }).doc;
    const combined: CadDocument = {
      ...runA,
      entities: [
        ...runA.entities.filter((e) => e.nestCopy),
        ...runB.entities.filter((e) => e.nestCopy),
      ],
    };
    const packedIds = combined.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id);
    const compBoth = applyKerfToolpathPlan(combined, planKerfToolpaths(combined, packedIds, 3));
    const sepReopened = deserializeProject(serializeProject(nestSheetsOnlyDoc(compBoth)));
    expect(getKerfPaths(sepReopened).size).toBe(4);
    expect([...getKerfPaths(sepReopened).values()].every((k) => k.fresh)).toBe(true);
    const sepNc = exportSheetsNc(sepReopened, 3);
    expect(sepNc).toHaveLength(2);
    for (const sh of sepNc) {
      const d = measureNcOffsetDistances(sh.gcode, sh.localSrc);
      expect(d.minDist).toBeCloseTo(1.5, 2);
      expect(d.maxDist).toBeCloseTo(1.5, 2);
    }

    // A path that was already stale (0.01 mm contour shift) before nestSheetsOnlyDoc must stay stale after save & reopen
    const outerPartId = packedIds[0];
    const staleBefore: CadDocument = {
      ...compBoth,
      entities: compBoth.entities.map((e) => (e.id === outerPartId ? translateEntity(e, 0.01, 0) : e)),
    };
    expect(getKerfPaths(staleBefore).get(outerPartId)?.fresh).toBe(false);
    const staleAfterReopen = deserializeProject(serializeProject(nestSheetsOnlyDoc(staleBefore)));
    expect(getKerfPaths(staleAfterReopen).get(outerPartId)?.fresh).toBe(false);

    // Polyline with arc: shifting a single edge by 0.01 mm must be rejected
    const polyDoc = createBlankDocument('PolyEdge', 'mm');
    const bulge90 = Math.tan(Math.PI / 8);
    polyDoc.entities.push({
      ...makeBaseProps(polyDoc),
      id: 'pl',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 10, y: 0 },
        { x: 90, y: 0, bulge: bulge90 },
        { x: 100, y: 10 },
        { x: 100, y: 60 },
        { x: 0, y: 60 },
        { x: 0, y: 10, bulge: bulge90 },
      ],
    });
    const polyKerf = applyKerfToolpathPlan(polyDoc, planKerfToolpaths(polyDoc, ['pl'], 3));
    expect(getKerfPaths(polyKerf).get('pl')?.fresh).toBe(true);
    const polyEdgeMoved: CadDocument = {
      ...polyKerf,
      entities: polyKerf.entities.map((e) =>
        e.id === 'pl' && e.type === 'polyline'
          ? { ...e, vertices: e.vertices.map((v, i) => (i === 3 ? { ...v, y: v.y + 0.01 } : v)) }
          : e,
      ),
    };
    expect(getKerfPaths(polyEdgeMoved).get('pl')?.fresh).toBe(false);

    // Chained loose LINE + ARC contour: MOVE, COPY and ROTATE together keep kerf fresh
    const loose = createBlankDocument('Loose', 'mm');
    const b = makeBaseProps(loose);
    loose.entities = [
      { ...b, id: 'l1', type: 'line', p1: pt(0, -20), p2: pt(50, -20) },
      { ...b, id: 'a1', type: 'arc', center: pt(50, 0), radius: 20, startAngle: -Math.PI / 2, endAngle: Math.PI / 2 },
      { ...b, id: 'l2', type: 'line', p1: pt(50, 20), p2: pt(0, 20) },
      { ...b, id: 'a2', type: 'arc', center: pt(0, 0), radius: 20, startAngle: Math.PI / 2, endAngle: (3 * Math.PI) / 2 },
    ];
    const looseKerf = applyKerfToolpathPlan(loose, planKerfToolpaths(loose, undefined, 3));
    expect(getKerfPaths(looseKerf).size).toBe(1);
    expect([...getKerfPaths(looseKerf).values()][0].fresh).toBe(true);
    const looseMoved: CadDocument = {
      ...looseKerf,
      entities: looseKerf.entities.map((e) => translateEntity(e, 75, -30)),
    };
    expect([...getKerfPaths(looseMoved).values()][0].fresh).toBe(true);
    const looseRot: CadDocument = {
      ...looseKerf,
      entities: looseKerf.entities.map((e) => rotateEntity(e, pt(25, 0), Math.PI / 6)),
    };
    expect([...getKerfPaths(looseRot).values()][0].fresh).toBe(true);
    const allLooseIds = new Set(looseKerf.entities.map((e) => e.id));
    const looseCopied = prepareSelectionCopy(looseKerf, looseKerf.entities, {
      action: 'move', ids: allLooseIds, dx: 150, dy: 0,
    }).apply(looseKerf);
    expect(getKerfPaths(looseCopied).size).toBe(2);
    expect([...getKerfPaths(looseCopied).values()].every((k) => k.fresh)).toBe(true);

    // Shifting only one member line of the chain by 0.01 mm must invalidate the chained kerf path
    const looseBroken: CadDocument = {
      ...looseKerf,
      entities: looseKerf.entities.map((e) => (e.id === 'l1' ? translateEntity(e, 0, -0.01) : e)),
    };
    expect([...getKerfPaths(looseBroken).values()].every((k) => !k.fresh)).toBe(true);
  });

  it('4) camGeometrySignature ignores nestCopy/nestedOutput metadata', () => {
    const d = createBlankDocument('Sig', 'mm');
    const c1: CircleEntity = { ...makeBaseProps(d), id: 'a', type: 'circle', center: pt(52, 52), radius: 42 };
    const c2: CircleEntity = {
      ...c1,
      id: 'b',
      nestCopy: { run: 'r1', role: 'part', sheet: 0, place: 0, sheetBox: { x: 0, y: 0, w: 120, h: 120 } },
    };
    expect(camGeometrySignature(c1)).toBe(camGeometrySignature(c2));
    const p1: PolylineEntity = { ...makeBaseProps(d), id: 'p1', type: 'polyline', closed: true, vertices: [pt(0, 0), pt(10, 0), pt(10, 10), pt(0, 10)] };
    const p2: PolylineEntity = {
      ...p1,
      id: 'p2',
      nestedOutput: true,
      nestCopy: { run: 'r1', role: 'part', sheet: 0, place: 0, sheetBox: { x: 0, y: 0, w: 120, h: 120 } },
    };
    expect(camGeometrySignature(p1)).toBe(camGeometrySignature(p2));
    expect(CAM_KERF_LAYER).toBe('CAM_KERF');
  });

  it('5) combined source round-trip (#176): ring Ø84/28 → KERFCOMP 6 → save → reopen → NEST Whole Drawing (F2D + hand-drawn CAM_KERF)', () => {
    // Source: ring Ø84/28 with KERFCOMP 6
    const raw = createBlankDocument('Ring84', 'mm');
    const base = makeBaseProps(raw);
    raw.entities.push(
      { ...base, id: 'outer', type: 'circle', center: pt(500, 60), radius: 42 },
      { ...base, id: 'hole', type: 'circle', center: pt(500, 60), radius: 14 },
    );
    const withKerf = applyKerfToolpathPlan(raw, planKerfToolpaths(raw, undefined, 6));
    expect(withKerf.entities.filter((e) => e.camKerf)).toHaveLength(2);

    // F2D round-trip → NEST Whole Drawing → 1 part, hole & outer concentric at (52, 52), Ø22 / Ø90
    const f2dBack = deserializeProject(serializeProject(withKerf));
    expect(f2dBack.entities.filter((e) => e.camKerf)).toHaveLength(2);
    expect([...getKerfPaths(f2dBack).values()].every((k) => k.fresh)).toBe(true);
    const nestOpts = { sheetWidth: 280, sheetHeight: 200, sheetMargin: 10, spacing: 9, timeBudgetMs: 300 };
    const nestRes = nestParts2D(f2dBack, f2dBack.entities.map((e) => e.id), nestOpts);
    expect(nestRes.placedCount).toBe(1);
    const packedIds = nestRes.doc.entities.filter((e) => !e.camKerf && e.nestCopy?.role === 'part').map((e) => e.id);
    expect(packedIds).toHaveLength(2);
    const cutDoc = applyKerfToolpathPlan(nestRes.doc, planKerfToolpaths(nestRes.doc, packedIds, 6));
    const nc = exportSheetsNc(cutDoc, 6);
    expect(nc).toHaveLength(1);
    const moves = [...nc[0].gcode.matchAll(/^G0 X([-\d.]+) Y([-\d.]+)\r?\nG1 Z([-\d.]+).*\r?\nG([23]) X.* I([-\d.]+) J([-\d.]+)/gm)];
    expect(moves).toHaveLength(2);
    const circles = moves.map(([, x, y, , , i, j]) => ({ cx: +x + +i, cy: +y + +j, dia: 2 * Math.hypot(+i, +j) }));
    expect(circles[0].dia).toBeCloseTo(22, 2);
    expect(circles[1].dia).toBeCloseTo(90, 2);
    expect(circles[0].cx).toBeCloseTo(52, 2);
    expect(circles[0].cy).toBeCloseTo(52, 2);
    expect(circles[1].cx).toBeCloseTo(52, 2);
    expect(circles[1].cy).toBeCloseTo(52, 2);

    // Hand-drawn contour on CAM_KERF (without camKerf tag) must still be nestable
    const hand = createBlankDocument('HandKerfLayer', 'mm');
    const hb = makeBaseProps(hand);
    hand.entities.push(
      { ...hb, id: 'hand_outer', layer: CAM_KERF_LAYER, type: 'circle', center: pt(100, 100), radius: 42 },
      { ...hb, id: 'hand_hole', layer: '0', type: 'circle', center: pt(100, 100), radius: 14 },
    );
    const handNest = nestParts2D(hand, hand.entities.map((e) => e.id), nestOpts);
    expect(handNest.placedCount).toBe(1);
  });
});
