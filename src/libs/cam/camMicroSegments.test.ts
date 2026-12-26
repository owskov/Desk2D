import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createId,
  makeBaseProps,
  type CadDocument,
  type CadUnit,
  type CircleEntity,
  type PolylineEntity,
} from '@core/index';
import { exportDocumentToSvg } from '@export/svgExporter';
import {
  applyDogBoneFillets,
  applyKerfToolpathPlan,
  densifyCurvesForCutFile,
  describeLeftOutOutlines,
  exportDocumentToGcode,
  fitBitForOutlines,
  getContourDepths,
  leftOutHeaderText,
  nestParts2D,
  planKerfToolpaths,
  sheetLocalCutDoc,
  splitCutByNestSheet,
  type CamPostProcessor,
} from './index';

// ============================================================================
// Completely independent G-code parser & geometric verifier
// (Does NOT use simulateGcodeToolpath, samplePolyline, or any app geometry code)
// ============================================================================

interface Pt {
  x: number;
  y: number;
}

type GcodeMove =
  | { kind: 'line'; from: Pt; to: Pt; z: number; length: number; line: number; raw: string }
  | {
      kind: 'arc';
      cw: boolean;
      from: Pt;
      to: Pt;
      center: Pt;
      rStart: number;
      rEnd: number;
      sweep: number;
      arcLength: number;
      chordLength: number;
      z: number;
      line: number;
      raw: string;
    };

interface ParsedPath {
  header: string;
  isOuter: boolean;
  isInner: boolean;
  passes: Array<{
    z: number;
    start: Pt;
    end: Pt;
    moves: GcodeMove[];
    usedComp: 'none' | 'G41' | 'G42';
  }>;
}

interface ParsedGcode {
  units: 'mm' | 'in';
  paths: ParsedPath[];
}

function parseGcodeIndependently(gcode: string): ParsedGcode {
  let units: 'mm' | 'in' = 'mm';
  let x = 0;
  let y = 0;
  let z = 0;
  let modal = 0;
  const paths: ParsedPath[] = [];
  let curPath: ParsedPath | null = null;
  let curPass: ParsedPath['passes'][number] | null = null;
  let compActive: 'none' | 'G41' | 'G42' = 'none';

  const rawLines = gcode.split(/\r?\n/);
  for (let idx = 0; idx < rawLines.length; idx++) {
    const raw = rawLines[idx];
    const pathMatch = /Path \d+ \(?(Outer Profile|Inner Cutout|Open)\)?/.exec(raw);
    if (pathMatch) {
      curPath = {
        header: pathMatch[1],
        isOuter: pathMatch[1] === 'Outer Profile',
        isInner: pathMatch[1] === 'Inner Cutout',
        passes: [],
      };
      paths.push(curPath);
      curPass = null;
      compActive = 'none';
      continue;
    }

    const clean = raw
      .replace(/;.*$/, '')
      .replace(/\([^)]*\)/g, '')
      .trim()
      .toUpperCase();
    if (!clean || clean === '%' || /^O\d+$/.test(clean)) continue;

    const tokens = clean.match(/[A-Z][+-]?(?:\d+\.?\d*|\.\d+)/g) ?? [];
    let nx: number | null = null;
    let ny: number | null = null;
    let nz: number | null = null;
    let iVal: number | null = null;
    let jVal: number | null = null;
    let lineComp: 'none' | 'G40' | 'G41' | 'G42' = 'none';

    for (const tok of tokens) {
      const code = tok[0];
      const val = Number(tok.slice(1));
      if (!Number.isFinite(val)) continue;
      if (code === 'G') {
        if (Math.abs(val - Math.round(val)) > 1e-6) continue;
        const g = Math.round(val);
        if (g === 20) units = 'in';
        else if (g === 21) units = 'mm';
        else if (g === 0 || g === 1 || g === 2 || g === 3) modal = g;
        else if (g === 40) lineComp = 'G40';
        else if (g === 41) lineComp = 'G41';
        else if (g === 42) lineComp = 'G42';
      } else if (code === 'X') nx = val;
      else if (code === 'Y') ny = val;
      else if (code === 'Z') nz = val;
      else if (code === 'I') iVal = val;
      else if (code === 'J') jVal = val;
    }

    const tx = nx ?? x;
    const ty = ny ?? y;
    const tz = nz ?? z;

    if (curPath) {
      if (modal === 0 && nz !== null && tz > 0) {
        curPass = null;
        compActive = 'none';
      } else if (modal === 1 && nz !== null && tz < 0 && nx === null && ny === null) {
        if (!curPass) {
          curPass = { z: tz, start: { x, y }, end: { x, y }, moves: [], usedComp: 'none' };
          curPath.passes.push(curPass);
        }
      } else if (curPass && (modal === 1 || modal === 2 || modal === 3) && (nx !== null || ny !== null)) {
        if (lineComp === 'G41' || lineComp === 'G42') {
          // Entry move onto the contour start point
          compActive = lineComp;
          curPass.usedComp = lineComp;
          curPass.start = { x: tx, y: ty };
          curPass.end = { x: tx, y: ty };
        } else if (lineComp === 'G40') {
          // Exit move off the contour
          compActive = 'none';
        } else if (modal === 1) {
          const length = Math.hypot(tx - x, ty - y);
          if (length > 0) {
            curPass.moves.push({
              kind: 'line',
              from: { x, y },
              to: { x: tx, y: ty },
              z: tz,
              length,
              line: idx + 1,
              raw,
            });
            curPass.end = { x: tx, y: ty };
          }
        } else {
          const cw = modal === 2;
          const cx = x + (iVal ?? 0);
          const cy = y + (jVal ?? 0);
          const rStart = Math.hypot(x - cx, y - cy);
          const rEnd = Math.hypot(tx - cx, ty - cy);
          const a0 = Math.atan2(y - cy, x - cx);
          const a1 = Math.atan2(ty - cy, tx - cx);
          const chordLength = Math.hypot(tx - x, ty - y);
          let sweep = cw ? a0 - a1 : a1 - a0;
          if (chordLength < 1e-9) {
            sweep = Math.PI * 2;
          } else {
            while (sweep <= 0) sweep += Math.PI * 2;
          }
          const rMid = (rStart + rEnd) * 0.5;
          curPass.moves.push({
            kind: 'arc',
            cw,
            from: { x, y },
            to: { x: tx, y: ty },
            center: { x: cx, y: cy },
            rStart,
            rEnd,
            sweep,
            arcLength: rMid * sweep,
            chordLength,
            z: tz,
            line: idx + 1,
            raw,
          });
          curPass.end = { x: tx, y: ty };
        }
      }
    }

    x = tx;
    y = ty;
    z = tz;
    void compActive;
  }

  return { units, paths };
}

function sampleMovePoints(m: GcodeMove, stepOut: number): Pt[] {
  if (m.kind === 'line') {
    const n = Math.max(2, Math.ceil(m.length / stepOut));
    const out: Pt[] = [];
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      out.push({ x: m.from.x + (m.to.x - m.from.x) * t, y: m.from.y + (m.to.y - m.from.y) * t });
    }
    return out;
  }
  const n = Math.max(8, Math.ceil(m.arcLength / stepOut));
  const a0 = Math.atan2(m.from.y - m.center.y, m.from.x - m.center.x);
  const r = (m.rStart + m.rEnd) * 0.5;
  const dir = m.cw ? -1 : 1;
  const out: Pt[] = [];
  for (let k = 0; k <= n; k++) {
    const a = a0 + dir * m.sweep * (k / n);
    out.push({ x: m.center.x + r * Math.cos(a), y: m.center.y + r * Math.sin(a) });
  }
  return out;
}

function passSignedArea(moves: readonly GcodeMove[], stepOut: number): number {
  const pts: Pt[] = [];
  for (const m of moves) {
    const s = sampleMovePoints(m, stepOut);
    for (let k = pts.length === 0 ? 0 : 1; k < s.length; k++) pts.push(s[k]);
  }
  if (pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

type AnalyticalPiece =
  | { kind: 'line'; a: Pt; b: Pt }
  | { kind: 'arc'; center: Pt; r: number; a0: number; sweep: number; cw: boolean };

function polylineToAnalytical(pl: PolylineEntity): AnalyticalPiece[] {
  const pieces: AnalyticalPiece[] = [];
  const vs = pl.vertices;
  const n = vs.length;
  for (let i = 0; i < n; i++) {
    const a = vs[i];
    const b = vs[(i + 1) % n];
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    if (chord < 1e-12) continue;
    const bu = a.bulge ?? 0;
    if (Math.abs(bu) < 1e-12) {
      pieces.push({ kind: 'line', a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } });
    } else {
      const theta = 4 * Math.atan(Math.abs(bu));
      const r = chord / (2 * Math.sin(theta / 2));
      const apothem = (chord / 2) * ((1 - bu * bu) / (2 * bu));
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const dx = (b.x - a.x) / chord;
      const dy = (b.y - a.y) / chord;
      const center = { x: mx - dy * apothem, y: my + dx * apothem };
      pieces.push({
        kind: 'arc',
        center,
        r: Math.abs(r),
        a0: Math.atan2(a.y - center.y, a.x - center.x),
        sweep: theta,
        cw: bu < 0,
      });
    }
  }
  return pieces;
}

function distPointToPiece(p: Pt, piece: AnalyticalPiece): number {
  if (piece.kind === 'line') {
    const dx = piece.b.x - piece.a.x;
    const dy = piece.b.y - piece.a.y;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-18) return Math.hypot(p.x - piece.a.x, p.y - piece.a.y);
    const t = Math.max(0, Math.min(1, ((p.x - piece.a.x) * dx + (p.y - piece.a.y) * dy) / l2));
    return Math.hypot(p.x - (piece.a.x + dx * t), p.y - (piece.a.y + dy * t));
  }
  const ang = Math.atan2(p.y - piece.center.y, p.x - piece.center.x);
  let off = piece.cw ? piece.a0 - ang : ang - piece.a0;
  off = ((off % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  if (off <= piece.sweep + 1e-9) {
    return Math.abs(Math.hypot(p.x - piece.center.x, p.y - piece.center.y) - piece.r);
  }
  const p0 = { x: piece.center.x + piece.r * Math.cos(piece.a0), y: piece.center.y + piece.r * Math.sin(piece.a0) };
  const endAng = piece.a0 + (piece.cw ? -piece.sweep : piece.sweep);
  const p1 = { x: piece.center.x + piece.r * Math.cos(endAng), y: piece.center.y + piece.r * Math.sin(endAng) };
  return Math.min(Math.hypot(p.x - p0.x, p.y - p0.y), Math.hypot(p.x - p1.x, p.y - p1.y));
}

function distPointToContour(p: Pt, contour: readonly AnalyticalPiece[]): number {
  let best = Infinity;
  for (const piece of contour) {
    const d = distPointToPiece(p, piece);
    if (d < best) best = d;
  }
  return best;
}

function assertCleanGcodeMoves(parsed: ParsedGcode, label: string, expectArcs = true) {
  const toMm = parsed.units === 'in' ? 25.4 : 1;
  const minSegMm = 0.01;
  const closeTolMm = 0.005;
  const maxArcRadiusMismatchMm = 0.002;
  let totalArcs = 0;

  for (let pi = 0; pi < parsed.paths.length; pi++) {
    const p = parsed.paths[pi];
    expect(p.passes.length, `${label} path ${pi + 1} has passes`).toBeGreaterThan(0);
    for (let si = 0; si < p.passes.length; si++) {
      const pass = p.passes[si];
      expect(pass.moves.length, `${label} path ${pi + 1} pass ${si + 1} has moves`).toBeGreaterThan(0);
      if (p.isOuter || p.isInner) {
        const closeGapMm = Math.hypot(pass.end.x - pass.start.x, pass.end.y - pass.start.y) * toMm;
        expect(closeGapMm, `${label} path ${pi + 1} pass ${si + 1} stays closed`).toBeLessThanOrEqual(closeTolMm);
      }
      for (const mv of pass.moves) {
        if (mv.kind === 'line') {
          const lenMm = mv.length * toMm;
          expect(
            lenMm,
            `${label} path ${pi + 1} line ${mv.line} (${mv.raw}) G1 length ${lenMm.toFixed(6)} mm < ${minSegMm} mm`,
          ).toBeGreaterThanOrEqual(minSegMm - 1e-6);
        } else {
          totalArcs++;
          const arcMm = mv.arcLength * toMm;
          expect(
            arcMm,
            `${label} path ${pi + 1} line ${mv.line} (${mv.raw}) arc length ${arcMm.toFixed(6)} mm < ${minSegMm} mm`,
          ).toBeGreaterThanOrEqual(minSegMm - 1e-6);
          const rDiffMm = Math.abs(mv.rStart - mv.rEnd) * toMm;
          expect(
            rDiffMm,
            `${label} path ${pi + 1} line ${mv.line} (${mv.raw}) arc radius mismatch ${rDiffMm.toFixed(6)} mm`,
          ).toBeLessThanOrEqual(maxArcRadiusMismatchMm);
        }
      }
    }
  }
  if (expectArcs) {
    expect(totalArcs, `${label} emits true G2/G3 arcs`).toBeGreaterThan(0);
  }
}

// ============================================================================
// Synthetic test fixtures
// ============================================================================

function makePoly(doc: CadDocument, pts: Array<[number, number]>, layer = doc.currentLayer): PolylineEntity {
  return {
    ...makeBaseProps(doc),
    id: createId(),
    layer,
    type: 'polyline',
    closed: true,
    vertices: pts.map(([x, y]) => ({ x, y })),
  };
}

function makeRect(doc: CadDocument, x: number, y: number, w: number, h: number): PolylineEntity {
  return makePoly(doc, [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ]);
}

function makeCircle(doc: CadDocument, x: number, y: number, r: number): CircleEntity {
  return {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'circle',
    center: { x, y },
    radius: r,
  };
}

/** Synthetic chamfered bracket with rectangular pocket, narrow slot, center bore and 4 bolt holes (reproduces K1). */
function makeSyntheticBracket(units: CadUnit = 'mm') {
  const k = units === 'in' ? 1 / 25.4 : 1;
  const doc = createBlankDocument(`bracket-${units}`, units);
  const outer = makePoly(doc, [
    [8 * k, 0],
    [152 * k, 0],
    [160 * k, 8 * k],
    [160 * k, 92 * k],
    [152 * k, 100 * k],
    [8 * k, 100 * k],
    [0, 92 * k],
    [0, 8 * k],
  ]);
  const pocket = makeRect(doc, 25 * k, 32 * k, 50 * k, 36 * k);
  const slot = makeRect(doc, 103 * k, 12 * k, 24 * k, 10 * k);
  const bore = makeCircle(doc, 115 * k, 50 * k, 16 * k);
  const bolts = [
    makeCircle(doc, 12 * k, 12 * k, 3.25 * k),
    makeCircle(doc, 148 * k, 12 * k, 3.25 * k),
    makeCircle(doc, 12 * k, 88 * k, 3.25 * k),
    makeCircle(doc, 148 * k, 88 * k, 3.25 * k),
  ];
  doc.entities.push(outer, pocket, slot, bore, ...bolts);
  return { doc, outer, pocket, slot, bore, bolts, k };
}

function runKerfAndGcode(
  doc: CadDocument,
  kerfDiaDoc: number,
  opts: {
    postProcessor?: CamPostProcessor;
    cutterComp?: 'none' | 'G41' | 'G42';
    arcs?: boolean;
    holdingTabs?: number;
    cutDepth?: number;
    stepDown?: number;
  } = {},
) {
  const units = doc.settings.units === 'in' ? 'in' : 'mm';
  const plan = planKerfToolpaths(doc, undefined, kerfDiaDoc);
  const kerfDoc = applyKerfToolpathPlan(doc, plan);
  const depths = getContourDepths(doc);
  const depthById = new Map<string, number>();
  plan.result.createdIds.forEach((kid, idx) => {
    depthById.set(kid, depths.get(plan.result.sourceIdsOfCreated[idx]) ?? 0);
  });
  const res = exportDocumentToGcode(kerfDoc, plan.result.createdIds, {
    cutDepth: opts.cutDepth ?? (units === 'in' ? 0.48 : 12.3),
    stepDown: opts.stepDown ?? (units === 'in' ? 0.12 : 2.46),
    holdingTabs: opts.holdingTabs ?? 0,
    units,
    postProcessor: opts.postProcessor ?? 'grbl',
    cutterComp: opts.cutterComp ?? 'none',
    toolDiameter: kerfDiaDoc,
    arcs: opts.arcs ?? true,
    depthById,
  });
  return { plan, kerfDoc, res };
}

// ============================================================================
// Tests
// ============================================================================

describe('cnc-mikrosegmenter-01: DOGBONE + KERFCOMP + GCODEOUT root-cause & accuracy', () => {
  it('K1 reproduction: Ø6 dog-bone + Ø6 kerf on bracket produces ZERO moves under 0.01 mm and writes arcs as G2/G3', () => {
    const { doc, pocket, slot } = makeSyntheticBracket('mm');
    const dbPocket = applyDogBoneFillets(pocket, 6, 'dogbone', 'convex');
    const dbSlot = applyDogBoneFillets(slot, 6, 'dogbone', 'convex');
    expect(dbPocket.cornersModified).toBe(4);
    expect(dbSlot.cornersModified).toBe(4);

    const docWithDb: CadDocument = {
      ...doc,
      entities: doc.entities.map((e) => (e.id === pocket.id ? dbPocket.entity : e.id === slot.id ? dbSlot.entity : e)),
    };

    const { plan, res } = runKerfAndGcode(docWithDb, 6, { postProcessor: 'grbl', holdingTabs: 4 });
    expect(plan.result.collapsedIds).toEqual([]);
    expect(res.error).toBeUndefined();

    // Root-cause check on CAM_KERF geometry itself: pocket & slot kerf polylines keep true bulge arcs (<= 20 vertices, not 180+ micro-chords!)
    const pocketKerf = plan.result.createdEntities.find((e) => e.camKerf?.sourceId === pocket.id) as PolylineEntity;
    const slotKerf = plan.result.createdEntities.find((e) => e.camKerf?.sourceId === slot.id) as PolylineEntity;
    expect(pocketKerf.vertices.length).toBeLessThanOrEqual(20);
    expect(slotKerf.vertices.length).toBeLessThanOrEqual(20);
    expect(pocketKerf.vertices.some((v) => Math.abs(v.bulge ?? 0) > 0.1)).toBe(true);
    expect(slotKerf.vertices.some((v) => Math.abs(v.bulge ?? 0) > 0.1)).toBe(true);

    // Independent G-code verification: zero <0.01 mm moves, valid G2/G3 arcs, closed loops
    const parsed = parseGcodeIndependently(res.gcode);
    assertCleanGcodeMoves(parsed, 'K1 bracket Ø6+Ø6');

    // Total G1 count per pass on pocket & slot should be small (4 walls each), not 556 micro-segments!
    const totalG1Moves = parsed.paths.reduce(
      (sum, p) => sum + p.passes[0].moves.filter((m) => m.kind === 'line').length,
      0,
    );
    expect(totalG1Moves).toBeLessThan(40);
  });

  it('independent geometric proof: cutter center vs workpiece contour (outer, holes, inside corners, pockets) within 0.005 mm for smaller, equal, and larger bits in mm & inches', () => {
    const cases: Array<{
      label: string;
      units: CadUnit;
      dbDia: number;
      bitDia: number;
      style: 'dogbone' | 'tbone';
    }> = [
      { label: 'mm dogbone Ø6 cut Ø3 (smaller)', units: 'mm', dbDia: 6, bitDia: 3, style: 'dogbone' },
      { label: 'mm dogbone Ø6 cut Ø6 (equal)', units: 'mm', dbDia: 6, bitDia: 6, style: 'dogbone' },
      { label: 'mm dogbone Ø3 cut Ø3 (equal small)', units: 'mm', dbDia: 3, bitDia: 3, style: 'dogbone' },
      { label: 'mm dogbone Ø1.5 cut Ø1.5 (equal detail)', units: 'mm', dbDia: 1.5, bitDia: 1.5, style: 'dogbone' },
      { label: 'mm tbone Ø6 cut Ø6 (equal)', units: 'mm', dbDia: 6, bitDia: 6, style: 'tbone' },
      { label: 'mm tbone Ø6 cut Ø3 (smaller)', units: 'mm', dbDia: 6, bitDia: 3, style: 'tbone' },
      { label: 'in dogbone Ø1/4" cut Ø1/8" (smaller)', units: 'in', dbDia: 0.25, bitDia: 0.125, style: 'dogbone' },
      { label: 'in dogbone Ø1/4" cut Ø1/4" (equal)', units: 'in', dbDia: 0.25, bitDia: 0.25, style: 'dogbone' },
      { label: 'in dogbone Ø1/8" cut Ø1/8" (equal)', units: 'in', dbDia: 0.125, bitDia: 0.125, style: 'dogbone' },
      { label: 'in tbone Ø1/4" cut Ø1/4" (equal)', units: 'in', dbDia: 0.25, bitDia: 0.25, style: 'tbone' },
    ];

    for (const c of cases) {
      const k = c.units === 'in' ? 1 / 25.4 : 1;
      const toMm = c.units === 'in' ? 25.4 : 1;
      const doc = createBlankDocument(c.label, c.units);

      // L-shaped outer contour with concave inside corner at (80, 60)
      const lOuterRaw = makePoly(doc, [
        [0, 0],
        [160 * k, 0],
        [160 * k, 60 * k],
        [80 * k, 60 * k],
        [80 * k, 120 * k],
        [0, 120 * k],
      ]);
      const lOuterDb = applyDogBoneFillets(lOuterRaw, c.dbDia, c.style, 'concave');
      expect(lOuterDb.cornersModified, `${c.label} L-outer inside corner`).toBe(1);

      // Interior rectangular pocket
      const pocketRaw = makeRect(doc, 18 * k, 16 * k, 46 * k, 30 * k);
      const pocketDb = applyDogBoneFillets(pocketRaw, c.dbDia, c.style, 'convex');
      expect(pocketDb.cornersModified, `${c.label} pocket corners`).toBe(4);

      // Round hole
      const hole = makeCircle(doc, 125 * k, 30 * k, 10 * k);

      doc.entities.push(lOuterDb.entity, pocketDb.entity, hole);

      const { plan, res } = runKerfAndGcode(doc, c.bitDia, {
        postProcessor: 'grbl',
        cutDepth: c.units === 'in' ? 0.25 : 6,
        stepDown: c.units === 'in' ? 0.25 : 6,
        holdingTabs: 0,
      });
      expect(plan.result.collapsedIds, `${c.label} collapsed`).toEqual([]);
      expect(res.error, `${c.label} gcode error`).toBeUndefined();

      const parsed = parseGcodeIndependently(res.gcode);
      assertCleanGcodeMoves(parsed, c.label);
      expect(parsed.paths.length, `${c.label} path count`).toBe(3);

      // Independently match each G-code path to its analytical workpiece contour and check exact cutter radius clearance!
      const contours: Array<{ name: string; isOuter: boolean; pieces: AnalyticalPiece[]; nominalCorners?: Pt[] }> = [
        {
          name: 'L-outer',
          isOuter: true,
          pieces: polylineToAnalytical(lOuterDb.entity),
          nominalCorners: [{ x: 80 * k, y: 60 * k }],
        },
        {
          name: 'pocket',
          isOuter: false,
          pieces: polylineToAnalytical(pocketDb.entity),
          nominalCorners: [
            { x: 18 * k, y: 16 * k },
            { x: 64 * k, y: 16 * k },
            { x: 64 * k, y: 46 * k },
            { x: 18 * k, y: 46 * k },
          ],
        },
        {
          name: 'round-hole',
          isOuter: false,
          pieces: [{ kind: 'arc', center: hole.center, r: hole.radius, a0: 0, sweep: Math.PI * 2, cw: false }],
        },
      ];

      const rBit = c.bitDia / 2;
      const stepOut = 0.05 / toMm;

      for (const path of parsed.paths) {
        const pass = path.passes[0];
        const sampled: Pt[] = [];
        for (const mv of pass.moves) sampled.push(...sampleMovePoints(mv, stepOut));

        // Identify which contour this path belongs to (nearest average distance ~ rBit)
        let bestContour = contours[0];
        let bestScore = Infinity;
        for (const ct of contours) {
          if (ct.isOuter !== path.isOuter) continue;
          const avgErr = sampled.reduce((acc, p) => acc + Math.abs(distPointToContour(p, ct.pieces) - rBit), 0) / sampled.length;
          if (avgErr < bestScore) {
            bestScore = avgErr;
            bestContour = ct;
          }
        }

        // 1. Every point along the toolpath MUST maintain distance == rBit within ±0.005 mm from the workpiece contour!
        let maxDevMm = 0;
        let minClearanceMm = Infinity;
        for (const p of sampled) {
          const d = distPointToContour(p, bestContour.pieces);
          const errMm = Math.abs(d - rBit) * toMm;
          if (errMm > maxDevMm) maxDevMm = errMm;
          if (d * toMm < minClearanceMm) minClearanceMm = d * toMm;
        }
        expect(
          maxDevMm,
          `${c.label} [${bestContour.name}] max contour deviation ${maxDevMm.toFixed(5)} mm > 0.005 mm`,
        ).toBeLessThanOrEqual(0.005);
        expect(
          minClearanceMm,
          `${c.label} [${bestContour.name}] gouge check`,
        ).toBeGreaterThanOrEqual(rBit * toMm - 0.005);

        // 2. For every relieved dog-bone/T-bone corner, the cutter edge MUST actually clear the square corner point!
        if (bestContour.nominalCorners) {
          for (const corner of bestContour.nominalCorners) {
            const minDistToCorner = Math.min(...sampled.map((p) => Math.hypot(p.x - corner.x, p.y - corner.y)));
            // Cutter of radius rBit reaches `corner` when cutter center comes within rBit (+ small clearance) of `corner`
            expect(
              (minDistToCorner - rBit) * toMm,
              `${c.label} [${bestContour.name}] corner relief reach`,
            ).toBeLessThanOrEqual(0.005);
          }
        }
      }
    }
  });

  it('all 5 controllers (grbl, linuxcnc, mach3, fanuc, marlin), climb & conventional milling, arcs on & off, in mm & inches', () => {
    const posts: readonly CamPostProcessor[] = ['grbl', 'linuxcnc', 'mach3', 'fanuc', 'marlin'];
    const compPosts = new Set<CamPostProcessor>(['linuxcnc', 'mach3', 'fanuc']);

    for (const units of ['mm', 'in'] as const) {
      const k = units === 'in' ? 1 / 25.4 : 1;
      const bitDia = units === 'in' ? 0.25 : 6;
      const doc = createBlankDocument(`ctrl-${units}`, units);
      const outer = makeRect(doc, 0, 0, 160 * k, 100 * k);
      const pocketRaw = makeRect(doc, 30 * k, 25 * k, 60 * k, 40 * k);
      const pocket = applyDogBoneFillets(pocketRaw, bitDia, 'dogbone', 'convex').entity;
      doc.entities.push(outer, pocket);

      for (const post of posts) {
        // 1) Kerf-compensated climb milling (all 5 controllers), both arcs=true and arcs=false
        for (const arcs of [true, false]) {
          const { res } = runKerfAndGcode(doc, bitDia, {
            postProcessor: post,
            arcs,
            cutDepth: units === 'in' ? 0.25 : 6,
            stepDown: units === 'in' ? 0.25 : 6,
          });
          expect(res.error, `${units} ${post} arcs=${arcs}`).toBeUndefined();
          const parsed = parseGcodeIndependently(res.gcode);
          assertCleanGcodeMoves(parsed, `${units} ${post} kerf climb arcs=${arcs}`, arcs);

          const outerPath = parsed.paths.find((p) => p.isOuter)!;
          const innerPath = parsed.paths.find((p) => p.isInner)!;
          // Climb milling: outer CW (signedArea < 0), inner CCW (signedArea > 0)
          expect(passSignedArea(outerPath.passes[0].moves, 0.2 * k), `${units} ${post} outer CW`).toBeLessThan(0);
          expect(passSignedArea(innerPath.passes[0].moves, 0.2 * k), `${units} ${post} inner CCW`).toBeGreaterThan(0);
        }

        // 2) Controller G41 (climb) & G42 (conventional) directly on the dog-boned geometry (linuxcnc, mach3, fanuc)
        if (compPosts.has(post)) {
          for (const comp of ['G41', 'G42'] as const) {
            const res = exportDocumentToGcode(doc, undefined, {
              cutDepth: units === 'in' ? 0.25 : 6,
              stepDown: units === 'in' ? 0.25 : 6,
              units,
              postProcessor: post,
              cutterComp: comp,
              toolDiameter: bitDia,
              arcs: true,
            });
            expect(res.error, `${units} ${post} ${comp}`).toBeUndefined();
            const parsed = parseGcodeIndependently(res.gcode);
            assertCleanGcodeMoves(parsed, `${units} ${post} ${comp}`, true);

            const outerPath = parsed.paths.find((p) => p.isOuter)!;
            const innerPath = parsed.paths.find((p) => p.isInner)!;
            const aOuter = passSignedArea(outerPath.passes[0].moves, 0.2 * k);
            const aInner = passSignedArea(innerPath.passes[0].moves, 0.2 * k);
            if (comp === 'G41') {
              expect(aOuter, `${units} ${post} G41 outer CW`).toBeLessThan(0);
              expect(aInner, `${units} ${post} G41 inner CCW`).toBeGreaterThan(0);
            } else {
              expect(aOuter, `${units} ${post} G42 outer CCW`).toBeGreaterThan(0);
              expect(aInner, `${units} ${post} G42 inner CW`).toBeLessThan(0);
            }
          }
        }
      }
    }
  });

  it('larger bit than dog-bone still collapses and gives the exact dog-bone explanation & fitting bit suggestion (mm & inches, dog-bone & T-bone)', () => {
    for (const style of ['dogbone', 'tbone'] as const) {
      // Metric: Ø6 mm relief cut with Ø6.35 mm bit
      const docMm = createBlankDocument(`too-big-mm-${style}`, 'mm');
      const outerMm = makeRect(docMm, 0, 0, 200, 120);
      const pocketMm = applyDogBoneFillets(makeRect(docMm, 40, 30, 100, 50), 6, style, 'convex').entity;
      docMm.entities.push(outerMm, pocketMm);

      const planMm = planKerfToolpaths(docMm, [outerMm.id, pocketMm.id], 6.35);
      expect(planMm.result.collapsedIds, `mm ${style} collapses`).toEqual([pocketMm.id]);
      const detailsMm = describeLeftOutOutlines(docMm, planMm.result.collapsedIds, 6.35, 'mm');
      expect(detailsMm).toHaveLength(1);
      expect(detailsMm[0].reason).toBe('dogbone_bit_too_large');
      expect(detailsMm[0].dogboneBitDia).toBeCloseTo(6, 2);
      expect(fitBitForOutlines(docMm, [pocketMm.id], 6.35)?.diameterMm).toBeCloseTo(6, 2);
      expect(leftOutHeaderText([], 1, 'mm', detailsMm).toLowerCase()).toContain('dog-bone');

      // Imperial: Ø1/8" relief cut with Ø1/4" bit
      const docIn = createBlankDocument(`too-big-in-${style}`, 'in');
      const outerIn = makeRect(docIn, 0, 0, 8, 5);
      const pocketIn = applyDogBoneFillets(makeRect(docIn, 1.5, 1, 4, 2), 0.125, style, 'convex').entity;
      docIn.entities.push(outerIn, pocketIn);

      const planIn = planKerfToolpaths(docIn, [outerIn.id, pocketIn.id], 0.25);
      expect(planIn.result.collapsedIds, `in ${style} collapses`).toEqual([pocketIn.id]);
      const detailsIn = describeLeftOutOutlines(docIn, planIn.result.collapsedIds, 0.25, 'in');
      expect(detailsIn).toHaveLength(1);
      expect(detailsIn[0].reason).toBe('dogbone_bit_too_large');
      expect(detailsIn[0].dogboneBitDia).toBeCloseTo(0.125, 3);
      expect(fitBitForOutlines(docIn, [pocketIn.id], 6.35)?.diameterMm).toBeCloseTo(3.175, 2);
    }
  });

  it('nesting with kerf allowance and laser kerf cut files keep exact target dimensions', () => {
    // 1. Nesting with kerfAllowance + KERFCOMP + sheet-local G-code
    const doc = createBlankDocument('nest-kerf', 'mm');
    const part = makeRect(doc, 0, 0, 120, 80);
    const pocket = applyDogBoneFillets(makeRect(doc, 25, 20, 50, 30), 6, 'dogbone', 'convex').entity;
    doc.entities.push(part, pocket);

    const nest = nestParts2D(doc, [part.id, pocket.id], {
      sheetWidth: 400,
      sheetHeight: 300,
      spacing: 12,
      kerfAllowance: 0.2,
      quantities: { [part.id]: 2 },
    });
    expect(nest.placedCount).toBe(2);
    const nestedPartIds = nest.doc.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id);
    const plan = planKerfToolpaths(nest.doc, nestedPartIds, 6);
    expect(plan.result.collapsedIds).toEqual([]);
    const kerfDoc = applyKerfToolpathPlan(nest.doc, plan);
    const depths = getContourDepths(nest.doc);
    const depthById = new Map<string, number>();
    plan.result.createdIds.forEach((kid, i) => depthById.set(kid, depths.get(plan.result.sourceIdsOfCreated[i]) ?? 0));

    const split = splitCutByNestSheet(kerfDoc, plan.result.createdIds);
    expect(split.sheets.length).toBe(1);
    const sheet = split.sheets[0];
    const gc = exportDocumentToGcode(sheetLocalCutDoc(kerfDoc, sheet.ids, sheet.origin!), sheet.ids, {
      cutDepth: 6,
      stepDown: 6,
      toolDiameter: 6,
      units: 'mm',
      depthById,
    });
    expect(gc.error).toBeUndefined();
    const parsedNest = parseGcodeIndependently(gc.gcode);
    assertCleanGcodeMoves(parsedNest, 'nested dog-bone sheet Ø6');

    // Outer kerf path of each 120x80 part offset by +3 mm => exact 126x86 mm bounding box
    for (const outerPath of parsedNest.paths.filter((p) => p.isOuter)) {
      const pts = outerPath.passes[0].moves.flatMap((m) => sampleMovePoints(m, 0.2));
      const w = Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x));
      const h = Math.max(...pts.map((p) => p.y)) - Math.min(...pts.map((p) => p.y));
      expect(Math.max(w, h)).toBeCloseTo(126, 2);
      expect(Math.min(w, h)).toBeCloseTo(86, 2);
    }

    // 2. Laser kerf (0.15 mm) + SVG cut file densification keep exact dimensions
    const laserDoc = createBlankDocument('laser-kerf', 'mm');
    const lPlate = makeRect(laserDoc, 0, 0, 100, 60);
    const lSlot = applyDogBoneFillets(makeRect(laserDoc, 20, 15, 40, 20), 3, 'dogbone', 'convex').entity;
    const lHole = makeCircle(laserDoc, 80, 30, 5);
    laserDoc.entities.push(lPlate, lSlot, lHole);

    const laserPlan = planKerfToolpaths(laserDoc, [lPlate.id, lSlot.id, lHole.id], 0.15);
    expect(laserPlan.result.collapsedIds).toEqual([]);
    const laserKerfDoc = applyKerfToolpathPlan(laserDoc, laserPlan);

    // Outer 100x60 + 0.15 = 100.15 x 60.15; Circle R=5 - 0.075 = 4.925
    const outerLaser = laserPlan.result.createdEntities.find((e) => e.camKerf?.sourceId === lPlate.id) as PolylineEntity;
    const holeLaser = laserPlan.result.createdEntities.find((e) => e.camKerf?.sourceId === lHole.id) as CircleEntity;
    expect(holeLaser.radius).toBeCloseTo(4.925, 5);

    const dense = densifyCurvesForCutFile(laserKerfDoc, laserPlan.result.createdEntities);
    const svg = exportDocumentToSvg({ ...laserKerfDoc, entities: dense }, { theme: 'light', background: false, minCoordinateDecimals: 6 });
    expect(svg).toContain('<svg');
    const xs = outerLaser.vertices.map((v) => v.x);
    const ys = outerLaser.vertices.map((v) => v.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(100.15, 3);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(60.15, 3);

    // Laser kerf G-code also has zero micro-segments
    const laserGc = exportDocumentToGcode(laserKerfDoc, laserPlan.result.createdIds, {
      cutDepth: 1,
      stepDown: 1,
      units: 'mm',
      toolDiameter: 0.15,
    });
    expect(laserGc.error).toBeUndefined();
    assertCleanGcodeMoves(parseGcodeIndependently(laserGc.gcode), 'laser 0.15 mm kerf');
  });

  it('edge cases: CW-drawn contours, acute 60° & obtuse 120° dog-bones, zero-clearance dog-bones, Ø0.5 mm micro-bit, holding tabs on L-shape, and exact-fit notch', () => {
    // 1. CW-drawn plate + CW-drawn pocket with Ø6 dog-bone & Ø6 kerf
    const cwDoc = createBlankDocument('cw-drawn', 'mm');
    const cwOuter = makePoly(cwDoc, [[0, 0], [0, 100], [160, 100], [160, 0]]);
    const cwPocketRaw = makePoly(cwDoc, [[30, 25], [30, 65], [90, 65], [90, 25]]);
    const cwPocket = applyDogBoneFillets(cwPocketRaw, 6, 'dogbone', 'convex').entity;
    cwDoc.entities.push(cwOuter, cwPocket);
    const cwRun = runKerfAndGcode(cwDoc, 6, { holdingTabs: 2 });
    expect(cwRun.plan.result.collapsedIds).toEqual([]);
    expect(cwRun.res.error).toBeUndefined();
    assertCleanGcodeMoves(parseGcodeIndependently(cwRun.res.gcode), 'CW-drawn Ø6+Ø6');

    // 2. Non-90° polygon pockets:
    // (a) 85°/95° parallelogram with tangent entrances with Ø6 dog-bone fits Ø6 bit cleanly and collapses under Ø6.35 mm
    const paraDoc = createBlankDocument('para-pocket', 'mm');
    const paraOuter = makeRect(paraDoc, 0, 0, 200, 160);
    const dx85 = 60 / Math.tan((85 * Math.PI) / 180);
    const paraRaw = makePoly(paraDoc, [[40, 30], [140, 30], [140 + dx85, 90], [40 + dx85, 90]]);
    const paraDb = applyDogBoneFillets(paraRaw, 6, 'dogbone', 'convex');
    expect(paraDb.cornersModified).toBe(4);
    paraDoc.entities.push(paraOuter, paraDb.entity);
    const paraEq = runKerfAndGcode(paraDoc, 6);
    expect(paraEq.plan.result.collapsedIds).toEqual([]);
    expect(paraEq.res.error).toBeUndefined();
    assertCleanGcodeMoves(parseGcodeIndependently(paraEq.res.gcode), '85/95 deg parallelogram Ø6+Ø6');
    expect(planKerfToolpaths(paraDoc, [paraOuter.id, paraDb.entity.id], 6.35).result.collapsedIds).toEqual([paraDb.entity.id]);

    // (b) 69°/111° trapezoid: tangent entrances admit the matching cutter as well as a smaller one
    const angDoc = createBlankDocument('angled-pocket', 'mm');
    const angOuter = makeRect(angDoc, 0, 0, 200, 160);
    const trapRaw = makePoly(angDoc, [[40, 30], [160, 30], [130, 110], [70, 110]]);
    const trapDb = applyDogBoneFillets(trapRaw, 6, 'dogbone', 'convex');
    expect(trapDb.cornersModified).toBe(4);
    angDoc.entities.push(angOuter, trapDb.entity);
    const angSmall = runKerfAndGcode(angDoc, 3);
    expect(angSmall.plan.result.collapsedIds).toEqual([]);
    expect(angSmall.res.error).toBeUndefined();
    assertCleanGcodeMoves(parseGcodeIndependently(angSmall.res.gcode), 'trapezoid 69/111 deg Ø6 dogbone + Ø3 bit');
    expect(planKerfToolpaths(angDoc, [angOuter.id, trapDb.entity.id], 6).result.collapsedIds).toEqual([]);
    expect(planKerfToolpaths(angDoc, [trapDb.entity.id], 6.35).result.collapsedIds).toEqual([trapDb.entity.id]);

    // 3. Zero-clearance dog-bone (clearanceTolerance = 0 => R_off = 0) with equal Ø6 bit
    const zeroDoc = createBlankDocument('zero-clear', 'mm');
    const zeroOuter = makeRect(zeroDoc, 0, 0, 160, 100);
    const zeroPocket = applyDogBoneFillets(makeRect(zeroDoc, 30, 25, 60, 40), 6, 'dogbone', 'convex', 0).entity;
    zeroDoc.entities.push(zeroOuter, zeroPocket);
    const zeroRun = runKerfAndGcode(zeroDoc, 6);
    expect(zeroRun.plan.result.collapsedIds).toEqual([]);
    expect(zeroRun.res.error).toBeUndefined();
    assertCleanGcodeMoves(parseGcodeIndependently(zeroRun.res.gcode), 'zero-clearance dog-bone Ø6+Ø6');

    // 4. Micro Ø0.5 mm bit (1% residual arc R_off = 0.0025 mm, arcLen = 0.00785 mm < 0.01 mm) collapses cleanly within 0.005 mm
    const microDoc = createBlankDocument('micro-bit', 'mm');
    const microOuter = makeRect(microDoc, 0, 0, 60, 40);
    const microPocket = applyDogBoneFillets(makeRect(microDoc, 10, 10, 20, 15), 0.5, 'dogbone', 'convex', 0.01).entity;
    microDoc.entities.push(microOuter, microPocket);
    const microRun = runKerfAndGcode(microDoc, 0.5, { cutDepth: 1, stepDown: 1 });
    expect(microRun.plan.result.collapsedIds).toEqual([]);
    expect(microRun.res.error).toBeUndefined();
    assertCleanGcodeMoves(parseGcodeIndependently(microRun.res.gcode), 'micro Ø0.5+Ø0.5');

    // 5. L-shape with inside dog-bone + holding tabs on outer contour
    const tabDoc = createBlankDocument('l-tabs', 'mm');
    const lRaw = makePoly(tabDoc, [[0, 0], [160, 0], [160, 60], [80, 60], [80, 120], [0, 120]]);
    const lDb = applyDogBoneFillets(lRaw, 6, 'dogbone', 'concave').entity;
    tabDoc.entities.push(lDb);
    const tabRun = runKerfAndGcode(tabDoc, 6, { holdingTabs: 4, cutDepth: 6, stepDown: 3 });
    expect(tabRun.res.error).toBeUndefined();
    assertCleanGcodeMoves(parseGcodeIndependently(tabRun.res.gcode), 'L-shape inside dog-bone with 4 tabs');

    // 6. Exact-fit 6 mm notch cut with Ø6 mm bit produces zero <0.01 mm moves
    const notchDoc = createBlankDocument('exact-notch', 'mm');
    const notch = makePoly(notchDoc, [[0, 0], [200, 0], [200, 100], [96, 100], [96, 80], [90, 80], [90, 100], [0, 100]]);
    notchDoc.entities.push(notch);
    const notchRun = runKerfAndGcode(notchDoc, 6, { cutDepth: 6, stepDown: 6 });
    expect(notchRun.plan.result.collapsedIds).toEqual([]);
    expect(notchRun.res.error).toBeUndefined();
    assertCleanGcodeMoves(parseGcodeIndependently(notchRun.res.gcode), 'exact-fit 6 mm notch');
  });
});

describe('relief regression', () => {
  it('keeps the complete program byte-identical without reliefs', () => {
    const { doc } = makeSyntheticBracket();
    const { res } = runKerfAndGcode(doc, 6, { cutDepth: 6, stepDown: 3 });
    expect(res.error).toBeUndefined();
    expect(res.gcode).toMatchSnapshot();
  });

  it('offsets six right-angle reliefs to six points per pass before writing G-code', () => {
    const doc = createBlankDocument('six corners', 'mm');
    const outer = makePoly(doc, [[0, 0], [160, 0], [160, 100], [130, 100], [130, 70], [100, 70], [100, 100], [0, 100]]);
    const pocket = makeRect(doc, 20, 20, 40, 40);
    doc.entities.push(applyDogBoneFillets(outer, 6).entity, applyDogBoneFillets(pocket, 6, 'dogbone', 'convex').entity);
    const { plan, res } = runKerfAndGcode(doc, 6, { cutDepth: 6, stepDown: 3 });
    expect(plan.result.collapsedIds).toEqual([]);
    const moves = parseGcodeIndependently(res.gcode).paths.flatMap(p => p.passes.flatMap(pass => pass.moves));
    expect(moves.flatMap(m => m.kind === 'arc' && m.rStart < 2.999 ? [m.raw] : [])).toEqual([]);
    for (const e of plan.result.createdEntities) {
      if (e.type !== 'polyline') throw Error('Expected a compensated outline');
      for (const pc of polylineToAnalytical(e)) if (pc.kind === 'arc') expect(pc.r).toBeCloseTo(3, 7);
    }
  });

  it('budgets both ends of a short edge and does not reverse an overlapping pair', () => {
    const doc = createBlankDocument('narrow', 'mm');
    const slot = (width: number) => applyDogBoneFillets(makeRect(doc, 20, 20, width, 40), 6, 'dogbone', 'convex');
    const close = slot(8.6);
    expect(close.cornersModified).toBe(4);
    doc.entities.push(makeRect(doc, 0, 0, 80, 80), close.entity);
    const { plan, res } = runKerfAndGcode(doc, 6);
    expect(plan.result.collapsedIds).toEqual([]);
    assertCleanGcodeMoves(parseGcodeIndependently(res.gcode), 'short shared wall');
    const overlapping = slot(8);
    expect(overlapping.cornersModified).toBeLessThan(4);
    for (const pc of polylineToAnalytical(overlapping.entity)) {
      if (pc.kind === 'line' && pc.a.y === pc.b.y) expect(Math.sign(pc.b.x - pc.a.x)).toBe(pc.a.y === 20 ? 1 : -1);
    }
  });

  it.each([3, 6, 6.35])('cuts square and angled corners with a matching %s mm bit without tiny return arcs', (dia) => {
    const doc = createBlankDocument('fit', 'mm');
    const outer = makePoly(doc, [[0, 0], [160, 0], [160, 65], [130, 65], [130, 110], [0, 110]]);
    const square = makeRect(doc, 10, 10, 40, 40);
    const angled = makePoly(doc, [[70, 20], [110, 20], [100, 50], [80, 50]]);
    const parts = [outer, square, angled].map((pl, i) => applyDogBoneFillets(pl, dia, 'dogbone', i ? 'convex' : 'concave'));
    expect(parts.map(p => p.cornersModified)).toEqual([1, 4, 4]);
    doc.entities.push(...parts.map(p => p.entity));
    const { plan, res } = runKerfAndGcode(doc, dia, { cutDepth: 6, stepDown: 3 });
    expect(plan.result.collapsedIds).toEqual([]);
    expect(res.error).toBeUndefined();
    const paths = parseGcodeIndependently(res.gcode).paths;
    expect(paths).toHaveLength(3);
    const moves = paths.flatMap(p => p.passes.flatMap(pass => pass.moves));
    expect(moves.flatMap(m => m.kind === 'arc' && m.rStart < dia / 2 - 0.001 ? [m.raw] : [])).toEqual([]);
    // Check the swept cutter against the nominal insert, sampling all four sides every 0.25 mm.
    const centers: AnalyticalPiece[] = moves.map(m => m.kind === 'line'
      ? { kind: 'line', a: m.from, b: m.to }
      : { kind: 'arc', center: m.center, r: m.rStart, sweep: m.sweep, cw: m.cw,
          a0: Math.atan2(m.from.y - m.center.y, m.from.x - m.center.x) });
    const fit = (p: Pt) => distPointToContour(p, centers) - dia / 2;
    for (const p of [...angled.vertices, outer.vertices[3]]) expect(Math.abs(fit(p))).toBeLessThan(0.005);
    for (let i = 0; i <= 160; i++) {
      const t = 10 + i / 4;
      for (const edge of [10, 50]) {
        expect(fit({ x: edge, y: t })).toBeLessThan(0.005);
        expect(fit({ x: t, y: edge })).toBeLessThan(0.005);
      }
    }
  });
});
