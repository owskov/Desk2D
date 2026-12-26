/**
 * FINGERBOX — finger-joint box generator for laser cutters and CNC routers.
 *
 * From the box size (inside or outside W × D × H), material thickness, kerf and finger width it builds
 * the 5 (open top) or 6 (with lid) plates as closed rectilinear outlines with interlocking finger joints.
 *
 * How the joints are made: the box shell is split into the six faces, twelve edge bands and eight corner
 * cubes (each t thick). Every edge band is divided into an odd number of equal segments that alternate
 * between the two plates meeting there; the corner cubes belong to the front and back plates. Each plate is
 * the union of the cells it owns, so every tab of one plate fills exactly one slot of its neighbour — no
 * gaps and no overlaps by construction (checked in fingerBox.test.ts).
 *
 * Kerf: the drawn cut path is the nominal outline offset outwards by kerf / 2. Tabs are drawn kerf wider,
 * slots kerf narrower; after the beam removes kerf / 2 on each side both are exactly the finger width.
 *
 * Pure TypeScript, no runtime dependencies, units = the drawing's units.
 */
import type { Point2D } from '@geom/index';
import type { CadDocument, CadUnit, PolylineEntity } from '@core/index';
import { makeBaseProps } from '@core/index';

export type FingerBoxDimensionMode = 'inner' | 'outer';

export interface FingerBoxParams {
  /** Size along X (the front plate's width). */
  width: number;
  /** Size along Y (the side plates' width). */
  depth: number;
  /** Size along Z (the wall height). */
  height: number;
  /** Whether width / depth / height are the inside (cavity) or outside size. */
  dimensionMode: FingerBoxDimensionMode;
  /** Material thickness. */
  thickness: number;
  /** Full kerf width (material the beam / bit removes). 0 = no compensation. */
  kerf: number;
  /** Wanted finger width; the generator rounds it so each edge gets an odd number of equal fingers. */
  fingerWidth: number;
  /** true = closed box with a lid plate (6 plates); false = open top (5 plates). */
  lid: boolean;
  /**
   * Fixed grain (wood, veneer): every plate gets grain 0°, along its long horizontal edge as laid out (around the box
   * on the walls, along the width on bottom and lid), so nesting lays it along the sheet's grain. Off = no grain (MDF,
   * acrylic, card): the plates may turn freely. Default off.
   */
  fixedGrain?: boolean;
}

export type FingerBoxPlateId = 'bottom' | 'top' | 'front' | 'back' | 'left' | 'right';

export type FingerBoxField = 'width' | 'depth' | 'height' | 'thickness' | 'kerf' | 'fingerWidth';

export type FingerBoxIssueCode =
  | 'not-a-number'
  | 'not-positive'
  | 'kerf-negative'
  | 'outer-too-small'
  | 'edge-too-short'
  | 'kerf-too-wide'
  | 'too-many-fingers'
  | 'fingers-narrow'
  | 'finger-too-wide'
  | 'thin-material'
  | 'kerf-large';

export interface FingerBoxIssue {
  readonly field: FingerBoxField;
  readonly code: FingerBoxIssueCode;
  readonly severity: 'error' | 'warning';
  /** Numbers for the message, in drawing units (already rounded for display by the caller). */
  readonly values: Readonly<Record<string, number>>;
}

export interface FingerBoxAxisFingers {
  /** Number of segments along the joint (odd; the two plates alternate). */
  readonly count: number;
  /** Actual finger / slot width. */
  readonly width: number;
  /** Length of the jointed part of the edge. */
  readonly length: number;
}

export interface FingerBoxPlate {
  readonly id: FingerBoxPlateId;
  /** Nominal (finished) plate width and height = bounding box of `outline`. */
  readonly width: number;
  readonly height: number;
  /** Finished outline in plate coordinates (0,0 = lower-left), counter-clockwise, without the closing point. */
  readonly outline: readonly Point2D[];
  /** Kerf-compensated cut path (outline offset outwards by kerf / 2), counter-clockwise. */
  readonly cutPath: readonly Point2D[];
  /** Lower-left corner of the plate's nominal outline in the laid-out sheet. */
  readonly origin: Point2D;
  /** Number of separate pieces the plate's cells form (always 1 for a valid box). */
  readonly pieces: number;
}

export interface FingerBoxResult {
  readonly ok: boolean;
  readonly errors: readonly FingerBoxIssue[];
  readonly warnings: readonly FingerBoxIssue[];
  readonly plates: readonly FingerBoxPlate[];
  readonly outer: { readonly width: number; readonly depth: number; readonly height: number };
  readonly inner: { readonly width: number; readonly depth: number; readonly height: number };
  readonly fingers: { readonly x: FingerBoxAxisFingers; readonly y: FingerBoxAxisFingers; readonly z: FingerBoxAxisFingers } | null;
  /** Size of the laid-out sheet including kerf (lower-left = 0,0). */
  readonly layout: { readonly width: number; readonly height: number; readonly gap: number };
  /** Material thickness and kerf the plates were built with (drawing units). */
  readonly thickness: number;
  readonly kerf: number;
  readonly fixedGrain: boolean;
}

const MM_PER_UNIT: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/** Hard cap so a typo (e.g. 0.01 mm fingers on a 2 m box) cannot freeze the app with a huge outline. */
export const FINGER_BOX_MAX_FINGERS_PER_EDGE = 199;

export const FINGER_BOX_PLATE_ORDER: readonly FingerBoxPlateId[] = ['bottom', 'top', 'front', 'back', 'left', 'right'];

function mmToUnits(mm: number, units: CadUnit): number {
  return mm / (MM_PER_UNIT[units] ?? 1);
}

function niceRound(v: number, units: CadUnit): number {
  const decimals = units === 'mm' ? 2 : units === 'cm' ? 3 : 4;
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
}

/** Sensible starting values in the drawing's units (3 mm plywood box, 100 × 80 × 50 mm inside). */
export function defaultFingerBoxParams(units: CadUnit = 'mm'): FingerBoxParams {
  if (units === 'in' || units === 'ft') {
    const k = units === 'ft' ? 1 / 12 : 1;
    return { width: 4 * k, depth: 3 * k, height: 2 * k, dimensionMode: 'inner', thickness: 0.125 * k, kerf: 0.006 * k, fingerWidth: 0.4 * k, lid: true };
  }
  const u = (mm: number) => niceRound(mmToUnits(mm, units), units);
  return { width: u(100), depth: u(80), height: u(50), dimensionMode: 'inner', thickness: u(3), kerf: u(0.15), fingerWidth: u(10), lid: true };
}

/** Odd segment count ≥ 3 whose width is closest to the wanted finger width. */
export function fingerCount(length: number, wanted: number): number {
  const raw = length / wanted;
  if (!Number.isFinite(raw) || raw <= 3) return 3;
  const lo = Math.max(3, Math.floor(raw) % 2 === 1 ? Math.floor(raw) : Math.floor(raw) - 1);
  const hi = lo + 2;
  return Math.abs(length / lo - wanted) <= Math.abs(length / hi - wanted) ? lo : hi;
}

/** Sizes of the box (outer, inner) and the jointed length of each edge band. */
function boxSizes(p: FingerBoxParams) {
  const t = p.thickness;
  const outer = p.dimensionMode === 'outer'
    ? { width: p.width, depth: p.depth, height: p.height }
    : { width: p.width + 2 * t, depth: p.depth + 2 * t, height: p.height + (p.lid ? 2 * t : t) };
  const inner = { width: outer.width - 2 * t, depth: outer.depth - 2 * t, height: outer.height - (p.lid ? 2 * t : t) };
  return { outer, inner, bandX: outer.width - 2 * t, bandY: outer.depth - 2 * t, bandZ: outer.height - (p.lid ? 2 * t : t) };
}

/** Check the parameters. Errors block the box; warnings are shown but the box can still be placed. */
export function validateFingerBox(p: FingerBoxParams, units: CadUnit = 'mm'): FingerBoxIssue[] {
  const issues: FingerBoxIssue[] = [];
  const err = (field: FingerBoxField, code: FingerBoxIssueCode, values: Record<string, number> = {}) => issues.push({ field, code, severity: 'error', values });
  const warn = (field: FingerBoxField, code: FingerBoxIssueCode, values: Record<string, number> = {}) => issues.push({ field, code, severity: 'warning', values });
  const positives: FingerBoxField[] = ['width', 'depth', 'height', 'thickness', 'fingerWidth'];
  for (const f of positives) {
    const v = p[f];
    if (!Number.isFinite(v)) err(f, 'not-a-number');
    else if (v <= 0) err(f, 'not-positive');
  }
  if (!Number.isFinite(p.kerf)) err('kerf', 'not-a-number');
  else if (p.kerf < 0) err('kerf', 'kerf-negative');
  if (issues.length) return issues;

  const t = p.thickness;
  const s = boxSizes(p);
  if (p.dimensionMode === 'outer') {
    const needZ = p.lid ? 2 * t : t;
    if (s.inner.width <= 0) err('width', 'outer-too-small', { min: 2 * t });
    if (s.inner.depth <= 0) err('depth', 'outer-too-small', { min: 2 * t });
    if (s.inner.height <= 0) err('height', 'outer-too-small', { min: needZ });
    if (issues.length) return issues;
  }
  const bands: Array<[FingerBoxField, number]> = [['width', s.bandX], ['depth', s.bandY], ['height', s.bandZ]];
  // Smallest edge that still gives three fingers each at least as wide as twice the kerf (or 1 mm).
  const minFinger = Math.max(2 * p.kerf, mmToUnits(1, units));
  for (const [field, len] of bands) {
    if (len < 3 * minFinger) {
      const extra = field === 'height' ? (p.lid ? 2 * t : t) : 2 * t;
      const min = p.dimensionMode === 'outer' ? 3 * minFinger + extra : 3 * minFinger;
      err(field, 'edge-too-short', { min });
      continue;
    }
    const n = fingerCount(len, p.fingerWidth);
    if (n > FINGER_BOX_MAX_FINGERS_PER_EDGE) {
      err('fingerWidth', 'too-many-fingers', { count: n, max: FINGER_BOX_MAX_FINGERS_PER_EDGE, min: len / FINGER_BOX_MAX_FINGERS_PER_EDGE });
      continue;
    }
    const w = len / n;
    if (p.kerf >= w / 2) err('kerf', 'kerf-too-wide', { finger: w, max: w / 2 });
  }
  if (issues.some((i) => i.severity === 'error')) return issues;
  const shortest = Math.min(s.bandX, s.bandY, s.bandZ);
  if (p.fingerWidth > shortest) {
    err('fingerWidth', 'finger-too-wide', { max: shortest / 3 });
    return issues;
  }
  const narrowest = Math.min(...bands.map(([, len]) => len / fingerCount(len, p.fingerWidth)));
  if (t <= p.kerf) warn('thickness', 'thin-material');
  if (narrowest < t) warn('fingerWidth', 'fingers-narrow', { finger: narrowest, thickness: t });
  if (p.kerf > mmToUnits(0.5, units)) warn('kerf', 'kerf-large', { kerf: p.kerf, typicalMin: mmToUnits(0.05, units), typicalMax: mmToUnits(0.3, units) });
  return issues;
}

type Axis = 0 | 1 | 2;

interface PlateFrame {
  id: FingerBoxPlateId;
  /** 3D axes mapped to the plate's u and v. */
  u: Axis;
  v: Axis;
  /** Fixed 3D axis and the coordinate of the plate's mid-thickness on it. */
  w: Axis;
  wAt: number;
}

/**
 * Which plate owns the shell point (x, y, z) — the single rule both sides of every joint use.
 * Returns null for points inside the box (air).
 */
function makeOwner(o: { width: number; depth: number; height: number }, t: number, lid: boolean, wx: number, wy: number, wz: number) {
  return (x: number, y: number, z: number): FingerBoxPlateId | null => {
    const x0 = x < t, x1 = x > o.width - t;
    const y0 = y < t, y1 = y > o.depth - t;
    const z0 = z < t, z1 = lid && z > o.height - t;
    const inX = x0 || x1, inY = y0 || y1, inZ = z0 || z1;
    const k = (inX ? 1 : 0) + (inY ? 1 : 0) + (inZ ? 1 : 0);
    const xPlate: FingerBoxPlateId = x0 ? 'left' : 'right';
    const yPlate: FingerBoxPlateId = y0 ? 'front' : 'back';
    const zPlate: FingerBoxPlateId = z0 ? 'bottom' : 'top';
    if (k === 0) return null;
    if (k === 3) return yPlate;
    if (k === 1) return inX ? xPlate : inY ? yPlate : zPlate;
    if (inY && inZ) return Math.floor((x - t) / wx) % 2 === 0 ? yPlate : zPlate;
    if (inX && inY) return Math.floor((z - t) / wz) % 2 === 0 ? yPlate : xPlate;
    return Math.floor((y - t) / wy) % 2 === 0 ? zPlate : xPlate;
  };
}

function breaks(total: number, t: number, bandEnd: number, n: number): number[] {
  const out = [0, t];
  const w = (bandEnd - t) / n;
  for (let i = 1; i < n; i++) out.push(t + i * w);
  out.push(bandEnd);
  if (bandEnd < total) out.push(total);
  return out;
}

interface Node { i: number; j: number }

/**
 * Outline(s) of the union of owned grid cells, counter-clockwise, collinear points removed.
 * At a pinch point the left-most turn is taken so touching cells give separate loops.
 */
export function traceCellUnion(us: readonly number[], vs: readonly number[], owned: (i: number, j: number) => boolean): Point2D[][] {
  const nu = us.length - 1, nv = vs.length - 1;
  const has = (i: number, j: number) => i >= 0 && j >= 0 && i < nu && j < nv && owned(i, j);
  const key = (n: Node) => n.i * (nv + 2) + n.j;
  const out = new Map<number, Array<{ from: Node; to: Node; used: boolean }>>();
  const add = (from: Node, to: Node) => {
    const k = key(from);
    const list = out.get(k);
    const e = { from, to, used: false };
    if (list) list.push(e);
    else out.set(k, [e]);
  };
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      if (!has(i, j)) continue;
      if (!has(i, j - 1)) add({ i, j }, { i: i + 1, j });
      if (!has(i + 1, j)) add({ i: i + 1, j }, { i: i + 1, j: j + 1 });
      if (!has(i, j + 1)) add({ i: i + 1, j: j + 1 }, { i, j: j + 1 });
      if (!has(i - 1, j)) add({ i, j: j + 1 }, { i, j });
    }
  }
  const loops: Point2D[][] = [];
  for (const list of out.values()) {
    for (const start of list) {
      if (start.used) continue;
      const nodes: Node[] = [];
      let e = start;
      for (let guard = 0; guard < 1e6; guard++) {
        e.used = true;
        nodes.push(e.from);
        const di = Math.sign(e.to.i - e.from.i), dj = Math.sign(e.to.j - e.from.j);
        const cand = (out.get(key(e.to)) ?? []).filter((c) => !c.used);
        if (cand.length === 0) break;
        let best = cand[0];
        let bestRank = Infinity;
        for (const c of cand) {
          const ci = Math.sign(c.to.i - c.from.i), cj = Math.sign(c.to.j - c.from.j);
          const cross = di * cj - dj * ci;
          const rank = cross > 0 ? 0 : cross === 0 ? 1 : 2;
          if (rank < bestRank) { bestRank = rank; best = c; }
        }
        e = best;
      }
      loops.push(simplifyRectilinear(nodes.map((n) => ({ x: us[n.i], y: vs[n.j] }))));
    }
  }
  return loops;
}

function simplifyRectilinear(pts: Point2D[]): Point2D[] {
  const n = pts.length;
  const keep: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n], b = pts[i], c = pts[(i + 1) % n];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) > 1e-12) keep.push(b);
  }
  return keep;
}

/** Signed area (positive = counter-clockwise). */
export function polygonArea(pts: readonly Point2D[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/**
 * Offset a counter-clockwise rectilinear polygon by `d` (positive = outwards). Exact mitre for 90° corners,
 * which is what a laser path needs: the burnt-away kerf / 2 brings every edge back to its nominal place.
 */
export function offsetRectilinear(pts: readonly Point2D[], d: number): Point2D[] {
  if (d === 0) return pts.map((p) => ({ x: p.x, y: p.y }));
  const n = pts.length;
  const res: Point2D[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n], b = pts[i], c = pts[(i + 1) % n];
    const l1 = Math.hypot(b.x - a.x, b.y - a.y) || 1, l2 = Math.hypot(c.x - b.x, c.y - b.y) || 1;
    // Outward normal of a CCW edge with direction (dx, dy) is (dy, -dx).
    const n1x = (b.y - a.y) / l1, n1y = -(b.x - a.x) / l1;
    const n2x = (c.y - b.y) / l2, n2y = -(c.x - b.x) / l2;
    res[i] = { x: b.x + d * (n1x + n2x), y: b.y + d * (n1y + n2y) };
  }
  return res;
}

/** Build the box. Invalid input returns `ok: false` with errors and no plates. */
export function buildFingerBox(p: FingerBoxParams, units: CadUnit = 'mm'): FingerBoxResult {
  const issues = validateFingerBox(p, units);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  const s = Number.isFinite(p.thickness) ? boxSizes(p) : null;
  const zero = { width: 0, depth: 0, height: 0 };
  if (errors.length || !s) {
    return { ok: false, errors, warnings, plates: [], outer: s?.outer ?? zero, inner: s?.inner ?? zero, fingers: null, layout: { width: 0, height: 0, gap: 0 }, thickness: p.thickness, kerf: p.kerf, fixedGrain: p.fixedGrain === true };
  }
  const t = p.thickness;
  const o = s.outer;
  const nx = fingerCount(s.bandX, p.fingerWidth);
  const ny = fingerCount(s.bandY, p.fingerWidth);
  const nz = fingerCount(s.bandZ, p.fingerWidth);
  const wx = s.bandX / nx, wy = s.bandY / ny, wz = s.bandZ / nz;
  const owner = makeOwner(o, t, p.lid, wx, wy, wz);
  const axisBreaks: [number[], number[], number[]] = [
    breaks(o.width, t, o.width - t, nx),
    breaks(o.depth, t, o.depth - t, ny),
    breaks(o.height, t, p.lid ? o.height - t : o.height, nz),
  ];
  const frames: PlateFrame[] = [
    { id: 'bottom', u: 0, v: 1, w: 2, wAt: t / 2 },
    ...(p.lid ? [{ id: 'top' as const, u: 0 as Axis, v: 1 as Axis, w: 2 as Axis, wAt: o.height - t / 2 }] : []),
    { id: 'front', u: 0, v: 2, w: 1, wAt: t / 2 },
    { id: 'back', u: 0, v: 2, w: 1, wAt: o.depth - t / 2 },
    { id: 'left', u: 1, v: 2, w: 0, wAt: t / 2 },
    { id: 'right', u: 1, v: 2, w: 0, wAt: o.width - t / 2 },
  ];
  const size: [number, number, number] = [o.width, o.depth, o.height];
  const half = p.kerf / 2;
  const shapes = frames.map((f) => {
    const us = axisBreaks[f.u], vs = axisBreaks[f.v];
    const xyz: [number, number, number] = [0, 0, 0];
    const loops = traceCellUnion(us, vs, (i, j) => {
      xyz[f.u] = (us[i] + us[i + 1]) / 2;
      xyz[f.v] = (vs[j] + vs[j + 1]) / 2;
      xyz[f.w] = f.wAt;
      return owner(xyz[0], xyz[1], xyz[2]) === f.id;
    });
    // By construction every plate is one connected piece; keep the largest loop defensively.
    const outline = loops.sort((a, b) => Math.abs(polygonArea(b)) - Math.abs(polygonArea(a)))[0] ?? [];
    return { id: f.id, width: size[f.u], height: size[f.v], outline, cutPath: offsetRectilinear(outline, half), pieces: loops.length };
  });

  // Layout: rows bottom|top, front|back, left|right from the top down, lower-left of the sheet at (0,0).
  const gap = Math.max(2 * t, mmToUnits(5, units)) + p.kerf;
  const rows: FingerBoxPlateId[][] = [p.lid ? ['bottom', 'top'] : ['bottom'], ['front', 'back'], ['left', 'right']];
  const byId = new Map(shapes.map((sh) => [sh.id, sh]));
  const rowHeights = rows.map((r) => Math.max(...r.map((id) => byId.get(id)!.height)) + p.kerf);
  const totalH = rowHeights.reduce((a, b) => a + b, 0) + gap * (rows.length - 1);
  let top = totalH;
  let maxW = 0;
  const plates: FingerBoxPlate[] = [];
  rows.forEach((r, ri) => {
    let x = half;
    const rowTop = top;
    for (const id of r) {
      const sh = byId.get(id)!;
      plates.push({ ...sh, origin: { x, y: rowTop - rowHeights[ri] + half } });
      x += sh.width + p.kerf + gap;
    }
    maxW = Math.max(maxW, x - gap - half);
    top = rowTop - rowHeights[ri] - gap;
  });
  plates.sort((a, b) => FINGER_BOX_PLATE_ORDER.indexOf(a.id) - FINGER_BOX_PLATE_ORDER.indexOf(b.id));
  return {
    ok: true,
    errors,
    warnings,
    plates,
    outer: o,
    inner: s.inner,
    fingers: {
      x: { count: nx, width: wx, length: s.bandX },
      y: { count: ny, width: wy, length: s.bandY },
      z: { count: nz, width: wz, length: s.bandZ },
    },
    layout: { width: maxW, height: totalH, gap },
    thickness: t,
    kerf: p.kerf,
    fixedGrain: p.fixedGrain === true,
  };
}

/** Cut path of a plate in sheet coordinates (origin + offset), shifted by `at`. */
export function plateCutPathAt(plate: FingerBoxPlate, at: Point2D = { x: 0, y: 0 }): Point2D[] {
  const ox = plate.origin.x + at.x, oy = plate.origin.y + at.y;
  return plate.cutPath.map((q) => ({ x: q.x + ox, y: q.y + oy }));
}

export interface FingerBoxEntityOptions {
  /** The plate names as the dialog shows them (UI language); they become each plate's cut-list part name. */
  readonly names?: Readonly<Partial<Record<FingerBoxPlateId, string>>>;
}

/**
 * One closed polyline per plate (kerf-compensated cut path) on the current layer, lower-left of the sheet at `at`.
 * Each plate carries its cut-list data: the name from the dialog, the material thickness and the kerf already in the
 * outline, so the cut list and nesting keep them and never add the kerf again, and a fixed grain when chosen. The
 * material stays open: the Box Maker does not know it.
 */
export function fingerBoxEntities(result: FingerBoxResult, doc: CadDocument, at: Point2D = { x: 0, y: 0 }, opts: FingerBoxEntityOptions = {}): PolylineEntity[] {
  return result.plates.map((plate) => {
    const partName = opts.names?.[plate.id]?.trim();
    return {
      ...makeBaseProps(doc),
      type: 'polyline' as const,
      closed: true,
      vertices: plateCutPathAt(plate, at),
      cutListMeta: {
        ...(partName ? { partName } : {}),
        thickness: result.thickness,
        ...(result.kerf > 0 ? { kerf: result.kerf } : {}),
        ...(result.fixedGrain ? { grainAngleDeg: 0 } : {}),
      },
    };
  });
}
