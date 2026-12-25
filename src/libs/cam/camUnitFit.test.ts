import { describe, expect, it } from 'vitest';
import { CadDocument, CadEntity, createBlankDocument, createId, makeBaseProps } from '@core/index';
import { pt } from '@geom/index';
import { applyLaserCleanupToDocument, cleanDocumentForLaser, getDefaultLaserProfile } from '../laser/laserCleanup';
import { nestParts2D } from './nestingEngine';
import {
  applyKerfToolpathPlan,
  CAM_TOOL_LIBRARY,
  checkNestGap,
  defaultRouterToolId,
  exportDocumentToGcode,
  findCutterInterference,
  fitRouterToolFor,
  getCamCutterPresets,
  getContourDepths,
  getDefaultCamParamsForUnits,
  planKerfToolpaths,
  outlineGap,
  roundGapUp,
  routerGapNeed,
  routerPartSpacing,
} from './camOps';
import { sheetLocalCutDoc, splitCutByNestSheet } from './nestSheetCut';
import { nestAgainRequest } from './nestAgain';

// cam-tommer-afstand-01 (finder K1): 2D Nesting and CNC / CAM Studio must fit together with their standard values in
// every unit. Facit, recomputed here without the exporter: a router cuts a channel one bit wide on the waste side of
// every outline (kerf toolpath = outline + ½ bit). A holding tab bridges that channel to the material between the parts,
// so two neighbouring channels must not meet: gap ≥ 2 × bit with tabs (≥ 1 × bit without tabs, then only the
// channels may not cut into the neighbour part).

const MM = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 } as const;
type Unit = keyof typeof MM;
const UNITS: Unit[] = ['mm', 'cm', 'm', 'in', 'ft'];

/** Plate 200×100 mm with a Ø20 hole, a Ø80 disc with a Ø20 hole, and the plate drawn twice (Laser Clean removes it). */
function fixture(units: Unit) {
  const k = 1 / MM[units];
  const doc = createBlankDocument('K1 plates', units);
  const base = () => makeBaseProps(doc);
  const rect = () => ({ ...base(), id: createId(), type: 'polyline', closed: true, vertices: [pt(0, 0), pt(200 * k, 0), pt(200 * k, 100 * k), pt(0, 100 * k)] }) as CadEntity;
  const plate = rect();
  const twin = rect();
  const hole = { ...base(), id: createId(), type: 'circle', center: pt(40 * k, 50 * k), radius: 10 * k } as CadEntity;
  const disc = { ...base(), id: createId(), type: 'circle', center: pt(400 * k, 50 * k), radius: 40 * k } as CadEntity;
  const discHole = { ...base(), id: createId(), type: 'circle', center: pt(400 * k, 50 * k), radius: 10 * k } as CadEntity;
  doc.entities.push(plate, twin, hole, disc, discHole);
  return { doc, k };
}

/** Laser Clean with its standard profile, applied to the drawing. */
function laserClean(doc: CadDocument) {
  const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
  return { res, doc: applyLaserCleanupToDocument(doc, res) };
}

/** 3 + 3 parts with Nesting Studio's values for the gap (margin = gap, as the Studio does) on a 300 × 250 mm sheet. */
function nest(doc: CadDocument, units: Unit, gap: number) {
  const k = 1 / MM[units];
  const depths = getContourDepths(doc);
  const outers = doc.entities.filter((e) => (depths.get(e.id) ?? -1) === 0);
  const plate = outers.find((e) => e.type === 'polyline')!;
  const disc = outers.find((e) => e.type === 'circle')!;
  const ids = doc.entities.filter((e) => depths.has(e.id)).map((e) => e.id);
  const res = nestParts2D(doc, ids, {
    sheetWidth: 300 * k, sheetHeight: 250 * k, spacing: gap, sheetMargin: gap, timeBudgetMs: 800,
    quantities: { [plate.id]: 3, [disc.id]: 3 }, origin: { x: 495 * k, y: 0 },
  });
  return res;
}

const packedOutlines = (doc: CadDocument) => {
  const depths = getContourDepths(doc);
  return doc.entities.filter((e) => e.nestCopy?.role === 'part' && depths.has(e.id)).map((e) => e.id);
};

/** The Studio's step 4 options for the default bit, exactly as CamStudioDialog builds them. */
function studioGcodeOptions(units: Unit, depthById: Map<string, number>) {
  const tool = CAM_TOOL_LIBRARY.find((t) => t.id === defaultRouterToolId(units))!;
  const inch = units === 'in';
  const k = inch ? 1 / 25.4 : 1;
  const d = getDefaultCamParamsForUnits(units);
  return {
    tool,
    opts: {
      cutDepth: d.cutDepth,
      stepDown: Number((tool.stepDownMm * k).toFixed(3)),
      feedRate: Math.round(tool.feedRateMmMin * k),
      spindleRpm: tool.spindleRpm,
      holdingTabs: 2,
      units: inch ? ('in' as const) : ('mm' as const),
      postProcessor: 'grbl' as const,
      toolNumber: tool.toolNumber,
      toolDiameter: inch ? tool.diameterMm / 25.4 : tool.diameterMm,
      plungeRate: Math.round(tool.plungeRateMmMin * k),
      cutterComp: 'none' as const,
      drillCycle: 'none' as const,
      arcs: true,
      depthById,
    },
  };
}

/** Independent reader: G20/G21, plunges to full depth (toolpaths) and lifts to the tab height on the last pass. */
function readGcode(text: string, cutDepth: number, tabHeight: number) {
  const g20 = /^G20\b/m.test(text);
  const g21 = /^G21\b/m.test(text);
  let z = 0;
  let tabs = 0;
  let plunges = 0;
  const full = -cutDepth;
  const tabZ = -(cutDepth - tabHeight);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\(.*?\)/g, '').replace(/;.*$/, '').trim().toUpperCase();
    const m = /Z\s*(-?\d*\.?\d+)/.exec(line);
    if (!m || !/^G[01]\b/.test(line)) continue;
    const nz = Number(m[1]);
    if (Math.abs(nz - full) < 1e-6 && z >= 0) plunges++;
    if (Math.abs(nz - tabZ) < 1e-6 && Math.abs(z - full) < 1e-6) tabs++;
    z = nz;
  }
  return { g20, g21, tabs, plunges };
}

/** Smallest distance between two outlines of different placements, measured on the drawing (circles and boxes). */
function measuredGap(doc: CadDocument): number {
  const depths = getContourDepths(doc);
  type Shape = { place: string; kind: 'box'; x0: number; y0: number; x1: number; y1: number } | { place: string; kind: 'circle'; cx: number; cy: number; r: number };
  const shapes: Shape[] = [];
  for (const e of doc.entities) {
    if (e.nestCopy?.role !== 'part' || !depths.has(e.id)) continue;
    const place = `${e.nestCopy.run}:${e.nestCopy.sheet}:${e.nestCopy.place}`;
    if (e.type === 'circle') shapes.push({ place, kind: 'circle', cx: e.center.x, cy: e.center.y, r: e.radius });
    else if (e.type === 'polyline') {
      const xs = e.vertices.map((v) => v.x), ys = e.vertices.map((v) => v.y);
      shapes.push({ place, kind: 'box', x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
    }
  }
  const boxGap = (a: Extract<Shape, { kind: 'box' }>, b: Extract<Shape, { kind: 'box' }>) =>
    Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.y0 - b.y1, b.y0 - a.y1));
  const circleBox = (c: Extract<Shape, { kind: 'circle' }>, b: Extract<Shape, { kind: 'box' }>) => {
    const inside = c.cx > b.x0 && c.cx < b.x1 && c.cy > b.y0 && c.cy < b.y1;
    if (inside) return Math.min(c.cx - b.x0, b.x1 - c.cx, c.cy - b.y0, b.y1 - c.cy) - c.r; // disc in a plate's hole box: not expected
    return Math.hypot(Math.max(0, b.x0 - c.cx, c.cx - b.x1), Math.max(0, b.y0 - c.cy, c.cy - b.y1)) - c.r;
  };
  const circleCircle = (a: Extract<Shape, { kind: 'circle' }>, b: Extract<Shape, { kind: 'circle' }>) => {
    const d = Math.hypot(a.cx - b.cx, a.cy - b.cy);
    // a disc inside a hole: the gap is to the hole edge
    return d + Math.min(a.r, b.r) <= Math.max(a.r, b.r) ? Math.max(a.r, b.r) - d - Math.min(a.r, b.r) : d - a.r - b.r;
  };
  let best = Infinity;
  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      const a = shapes[i], b = shapes[j];
      if (a.place === b.place || a.place.split(':')[1] !== b.place.split(':')[1]) continue;
      const g = a.kind === 'box' && b.kind === 'box' ? boxGap(a, b)
        : a.kind === 'circle' && b.kind === 'circle' ? circleCircle(a, b)
          : a.kind === 'circle' ? circleBox(a, b as Extract<Shape, { kind: 'box' }>) : circleBox(b as Extract<Shape, { kind: 'circle' }>, a);
      best = Math.min(best, g);
    }
  }
  return best;
}

const FACIT: Record<Unit, { laserGap: number; routerGap: number; bit: string; bitDoc: number; g: 'G20' | 'G21' }> = {
  mm: { laserGap: 5, routerGap: 6, bit: 'em-3mm', bitDoc: 3, g: 'G21' },
  cm: { laserGap: 0.5, routerGap: 0.6, bit: 'em-3mm', bitDoc: 0.3, g: 'G21' },
  m: { laserGap: 0.005, routerGap: 0.006, bit: 'em-3mm', bitDoc: 0.003, g: 'G21' },
  in: { laserGap: 0.2, routerGap: 0.25, bit: 'em-1-8in', bitDoc: 0.125, g: 'G20' },
  ft: { laserGap: 0.02, routerGap: 0.025, bit: 'em-1-8in', bitDoc: 0.01042, g: 'G21' },
};

describe('cam-tommer-afstand-01: standard values of Nesting and CNC / CAM fit together in every unit', () => {
  it.each(UNITS)('%s: the standard values are common numbers and the router gap is at least 2 × the standard bit', (u) => {
    const d = getDefaultCamParamsForUnits(u);
    const f = FACIT[u];
    expect(d.partSpacing).toBe(f.laserGap);
    expect(defaultRouterToolId(u)).toBe(f.bit);
    const bitMm = CAM_TOOL_LIBRARY.find((t) => t.id === f.bit)!.diameterMm;
    expect(routerPartSpacing(u, bitMm / MM[u], 2)).toBe(f.routerGap);
    // without tabs one bit is enough, and Nesting never goes below the laser gap
    expect(routerPartSpacing(u, bitMm / MM[u], 0)).toBe(f.laserGap);
    expect(bitMm / MM[u]).toBeCloseTo(f.bitDoc, 4);
    // independent rule: with tabs the gap holds two channels of one bit each
    expect(f.routerGap * MM[u]).toBeGreaterThanOrEqual(2 * bitMm - 1e-9);
    expect(routerGapNeed(bitMm / MM[u], 2)).toBeCloseTo((2 * bitMm) / MM[u], 9);
    expect(routerGapNeed(bitMm / MM[u], 0)).toBeCloseTo(bitMm / MM[u], 9);
  });

  it.each(UNITS)('%s router facit: Laser Clean → Nest 3+3 on 2 sheets → kerf for the bit → G-code with 2 tabs per part exports', (u) => {
    const f = FACIT[u];
    const { doc } = fixture(u);
    const cleaned = laserClean(doc);
    // Laser Clean removes the plate drawn twice: 4 contours stay (plate, its hole, disc, its hole)
    expect(cleaned.doc.entities.filter((e) => getContourDepths(cleaned.doc).has(e.id))).toHaveLength(4);
    const res = nest(cleaned.doc, u, f.routerGap);
    expect(res.sheetsUsed).toBe(2);
    expect(res.placedCount).toBe(6);
    const nd = res.doc;
    const gap = measuredGap(nd);
    expect(gap).toBeGreaterThanOrEqual(f.routerGap * (1 - 1e-6));
    const tool = CAM_TOOL_LIBRARY.find((t) => t.id === defaultRouterToolId(u))!;
    const bit = tool.diameterMm / MM[u];
    // The Studio's pre-check agrees: nothing to say
    const outlines = packedOutlines(nd);
    expect(checkNestGap(nd, outlines, routerGapNeed(bit, 2)).tooClose).toBe(false);
    // Step 3 with the router bit, then step 4 per sheet
    const kd = applyKerfToolpathPlan(nd, planKerfToolpaths(nd, outlines, bit));
    expect(findCutterInterference(kd, outlines)).toEqual([]);
    const kerfIds = kd.entities.filter((e) => e.camKerf).map((e) => e.id);
    expect(kerfIds).toHaveLength(12);
    const depthById = new Map<string, number>();
    const depths = getContourDepths(kd);
    for (const e of kd.entities) if (e.camKerf) depthById.set(e.id, depths.get(e.camKerf.sourceId) ?? 0);
    const { opts } = studioGcodeOptions(u, depthById);
    const split = splitCutByNestSheet(kd, kerfIds);
    expect(split.sheets.map((s) => s.ids.length).sort()).toEqual([4, 8]);
    const tabH = u === 'in' ? 0.06 : 1.5;
    for (const s of split.sheets) {
      const out = exportDocumentToGcode(sheetLocalCutDoc(kd, s.ids, s.origin), s.ids, opts);
      expect(out.error).toBeUndefined();
      const g = readGcode(out.gcode, opts.cutDepth, tabH);
      expect(g.g20).toBe(f.g === 'G20');
      expect(g.g21).toBe(f.g === 'G21');
      // 2 tabs on every outer part (not on holes): plates and discs on this sheet = half the outlines
      expect(g.tabs).toBe(s.ids.length);
    }
  });

  it.each(UNITS)('%s laser facit: the laser gap stays (no extra sheet waste) and a 0.15 mm laser kerf fits it', (u) => {
    const { doc } = fixture(u);
    const res = nest(laserClean(doc).doc, u, getDefaultCamParamsForUnits(u).partSpacing);
    expect(res.sheetsUsed).toBe(2);
    const nd = res.doc;
    const outlines = packedOutlines(nd);
    const laser = getCamCutterPresets(u).find((p) => p.kind === 'laser')!.width;
    expect(Math.abs(laser * MM[u] - 0.15)).toBeLessThan(0.005);
    const kd = applyKerfToolpathPlan(nd, planKerfToolpaths(nd, outlines, laser));
    expect(findCutterInterference(kd, outlines)).toEqual([]);
    expect(checkNestGap(nd, outlines, routerGapNeed(laser, 0)).tooClose).toBe(false);
  });

  it('inches, nested with the laser gap 0.2 in: the Studio says 0.2 in apart, the bit is 0.25 in, needs 0.5 in, and the 1/8" bit is not enough with tabs', () => {
    const { doc } = fixture('in');
    const nd = nest(laserClean(doc).doc, 'in', 0.2).doc;
    const outlines = packedOutlines(nd);
    const quarter = 0.25;
    const c = checkNestGap(nd, outlines, routerGapNeed(quarter, 2));
    expect(c.tooClose).toBe(true);
    expect(c.gap).toBeCloseTo(0.2, 3);
    expect(c.ids.length).toBeGreaterThanOrEqual(2);
    expect(roundGapUp(routerGapNeed(quarter, 2), 'in')).toBe(0.5);
    // 1/8" with tabs needs 0.25 in: still too wide for 0.2 in; the 1.5 mm detail bit (0.059 in) fits
    expect(fitRouterToolFor(c.gap!, 2, 'in')?.id).toBe('em-1.5mm');
    // without tabs one channel is enough: the 1/8" bit fits 0.2 in
    expect(fitRouterToolFor(c.gap!, 0, 'in')?.id).toBe('em-1-8in');
    // Before the fix: K1 reproduced — the export is blocked with the 1/4" bit
    const kd = applyKerfToolpathPlan(nd, planKerfToolpaths(nd, outlines, quarter));
    const kerfIds = kd.entities.filter((e) => e.camKerf).map((e) => e.id);
    const split = splitCutByNestSheet(kd, kerfIds);
    const blocked = split.sheets.map((s) =>
      exportDocumentToGcode(sheetLocalCutDoc(kd, s.ids, s.origin), s.ids, { cutDepth: 0.25, holdingTabs: 2, units: 'in', toolDiameter: quarter, depthById: getContourDepths(kd) }).error,
    );
    expect(blocked.some((e) => /Holding tabs .* would be cut away/.test(e ?? ''))).toBe(true);
  });

  it('nest again: the run, its quantities (3 + 3), its sheet and where it lay, so the new nest replaces it', () => {
    const { doc } = fixture('in');
    const nd = nest(laserClean(doc).doc, 'in', 0.2).doc;
    const outlines = packedOutlines(nd);
    const req = nestAgainRequest(nd, outlines, 0.5)!;
    expect(req).not.toBeNull();
    expect(req.gap).toBe(0.5);
    expect(req.margin).toBe(0.5);
    expect(req.run).toBeTruthy();
    expect(req.sheet!.w).toBeCloseTo(300 / 25.4, 6);
    expect(req.sheet!.h).toBeCloseTo(250 / 25.4, 6);
    expect(req.quantities.map((q) => q.count).sort()).toEqual([3, 3]);
    // every source still in the drawing
    const live = new Set(nd.entities.map((e) => e.id));
    expect(req.quantities.every((q) => q.sourceIds.every((id) => live.has(id)))).toBe(true);
    expect(req.origin!.x).toBeCloseTo(495 / 25.4, 6);
    // the originals are gone: no nest again (only the gap is offered)
    const gone = { ...nd, entities: nd.entities.filter((e) => e.nestCopy) };
    expect(nestAgainRequest(gone, packedOutlines(gone), 0.5)).toBeNull();
  });
  it('K2 (French tester, mm): Ø6 bit and 8 mm gap — the pre-check and the blocked export name the parts, the sheet and 12 mm', () => {
    const { doc } = fixture('mm');
    const nd = nest(laserClean(doc).doc, 'mm', 8).doc;
    const outlines = packedOutlines(nd);
    const c = checkNestGap(nd, outlines, routerGapNeed(6, 2));
    expect(c.tooClose).toBe(true);
    expect(c.gap).toBeCloseTo(8, 3);
    expect(c.sheets.length).toBeGreaterThanOrEqual(1);
    expect(roundGapUp(c.need, 'mm')).toBe(12);
    expect(fitRouterToolFor(8, 2, 'mm')?.id).toBe('em-3mm');
    const kd = applyKerfToolpathPlan(nd, planKerfToolpaths(nd, outlines, 6));
    const kerfIds = kd.entities.filter((e) => e.camKerf).map((e) => e.id);
    const split = splitCutByNestSheet(kd, kerfIds);
    const hits = split.sheets.map((s) => ({
      s,
      out: exportDocumentToGcode(sheetLocalCutDoc(kd, s.ids, s.origin), s.ids, { cutDepth: 6, holdingTabs: 2, units: 'mm', toolDiameter: 6, depthById: getContourDepths(kd) }),
    })).filter((h) => h.out.error);
    expect(hits.length).toBeGreaterThanOrEqual(1);
    const { out, s } = hits[0];
    expect(out.tabClash).toBeDefined();
    // both ids are kerf toolpaths of that sheet; their outlines are 8 mm apart in the drawing
    expect(s.ids).toContain(out.tabClash!.tabId);
    expect(s.ids).toContain(out.tabClash!.cutId);
    const src = (id: string) => kd.entities.find((e) => e.id === id)!.camKerf!.sourceId;
    expect(outlineGap(kd, src(out.tabClash!.tabId), src(out.tabClash!.cutId))).toBeCloseTo(8, 2);
    // and the same pair is in the pre-check's list
    expect(c.ids).toEqual(expect.arrayContaining([src(out.tabClash!.tabId), src(out.tabClash!.cutId)]));
  });
});
