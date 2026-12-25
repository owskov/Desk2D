/**
 * DXF → laser-ready cleanup engine (pure TypeScript, no runtime dependencies).
 *
 * Removes everything that must not be cut — title block / frame, texts & attributes, dimensions,
 * leaders & tolerances, bend lines, countersink symbols, thread markings, centre lines & centre
 * marks, hatches/fills/images, construction / hidden lines, duplicates and zero-length debris —
 * and keeps only the cut geometry. Kept geometry is never moved or scaled: lines, arcs, circles,
 * polylines, ellipses and splines are copied coordinate-for-coordinate (only block references are
 * resolved to world coordinates). Optionally loose segments are joined into polylines (endpoints
 * closer than `joinToleranceMm` are treated as touching), and open contours, duplicates and overlaps
 * are reported.
 *
 * Every rule can be switched on/off individually, stored in a profile, and overridden per file.
 */
import {
  aciToHex,
  createBlankDocument,
  createId,
  exchangeLinetypeName,
  exchangeLinetypePattern,
  exchangeLtscale,
  explodeEntity,
  getCachedEllipsePoints,
  getCachedSplinePoints,
  getLayer,
  hexToClosestAci,
  layerColorAci,
  MAX_BLOCK_RECURSION_DEPTH,
  resolveEntityLinetype,
  type ArcEntity,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type CircleEntity,
  type EllipseEntity,
  type InsertEntity,
  type Layer,
  type LineEntity,
  type LinetypeName,
  type PolylineEntity,
  type SplineEntity,
} from '@core/index';
import { hasCutWord, tokenizeCadName } from '../core/cutLayerNames';
import { TEXT_CHAR_WIDTH } from '../core/textMetrics';
import { encodeDxfSpecialChars, parseDxfWithStats, unsupportedDxfUnitsReason, writeDxf } from '@dxf/index';
import { polylineIsClosedLoop, type Point2D, type PolylineVertex } from '@geom/index';

export { hasCutWord, tokenizeCadName };
import { classifyCadName, isBendNoteText, WORD_SETS, type NameCategory } from './layerRoles';
export { classifyCadName };

// ---------------------------------------------------------------------------------------------
// Rules, categories & profiles
// ---------------------------------------------------------------------------------------------

export type LaserRuleId =
  | 'titleblock'
  | 'text'
  | 'dimension'
  | 'bend'
  | 'countersink'
  | 'thread'
  | 'centerline'
  | 'hatch'
  | 'construction'
  | 'duplicates'
  | 'tiny';

/** Why an object was removed (rule categories + `custom` layer/colour rules + `unsupported`). */
export type LaserCategory = LaserRuleId | 'custom' | 'unsupported';

export interface LaserRuleSpec {
  id: LaserRuleId;
  label: string;
  description: string;
  /** Rule relies on geometry heuristics (may need review), not only names/types. */
  heuristic: boolean;
}

export const LASER_RULES: readonly LaserRuleSpec[] = [
  { id: 'titleblock', label: 'Title block & frame', heuristic: true, description: 'Layers/blocks named TITLE, BORDER, FRAME, RAMME, TEGNINGSHOVED…, plus a drawing frame detected by geometry (outer rectangle + inner border/title grid + texts).' },
  { id: 'text', label: 'Texts & attributes', heuristic: false, description: 'TEXT, MTEXT, attributes, arc text and tables.' },
  { id: 'dimension', label: 'Dimensions & leaders', heuristic: false, description: 'DIMENSION, LEADER/MLEADER, GD&T tolerances and DIM/MÅL layers.' },
  { id: 'bend', label: 'Bend lines', heuristic: true, description: 'BEND/BUK/FOLD layers and dashed/phantom straight lines that run from edge to edge of the part.' },
  { id: 'countersink', label: 'Countersink symbols', heuristic: true, description: 'Outer concentric circle around a hole inside the part (the hole itself is kept), CSK/SENK layers. Without a CSK callout next to the hole the file is flagged for review (could be a washer).' },
  { id: 'thread', label: 'Thread markings', heuristic: true, description: '¾-circle thread arcs (≈270°) around a hole, THREAD/GEVIND layers. The drill circle is kept.' },
  { id: 'centerline', label: 'Centre lines & marks', heuristic: true, description: 'CENTER/DASHDOT linetypes, CENTER/AKSE layers and short centre-mark crosses through hole centres.' },
  { id: 'hatch', label: 'Hatches, fills & images', heuristic: false, description: 'HATCH, gradient, solid fills, wipeouts, images and PDF underlays.' },
  { id: 'construction', label: 'Construction & hidden lines', heuristic: false, description: 'XLINE/RAY/POINT, DEFPOINTS/HJÆLP/CONSTRUCTION layers and hidden/dashed lines that are not bend lines.' },
  { id: 'duplicates', label: 'Duplicates', heuristic: false, description: 'Identical objects drawn on top of each other (one copy is kept).' },
  { id: 'tiny', label: 'Zero-length debris', heuristic: false, description: 'Zero-length lines and zero-radius circles (exact — small holes and chamfers are never debris).' },
];

export const LASER_RULE_IDS: readonly LaserRuleId[] = LASER_RULES.map((r) => r.id);

export type LaserDxfFormat = 'R12' | 'R2000';

export interface LaserOutputOptions {
  format: LaserDxfFormat;
  layerName: string;
  /** AutoCAD Color Index 1..255 for the cut layer. */
  colorAci: number;
}

export interface LaserCleanupProfile {
  id: string;
  name: string;
  builtIn?: boolean;
  rules: Record<LaserRuleId, boolean>;
  /** Extra layer-name patterns to remove (comma separated, `*` wildcard, case-insensitive). */
  removeLayers: string;
  /** Layers that hold cut geometry: never removed by name/linetype/colour/geometry rules. */
  keepLayers: string;
  /** ACI colours to remove (e.g. 1 = red marking layer). */
  removeColors: number[];
  /**
   * Geometry heuristics (frame detection, thread ¾ arcs, centre marks, countersink rings, dashed
   * bend lines). Off = only layer/block names, entity types and linetypes decide.
   */
  useGeometry: boolean;
  joinContours: boolean;
  /** Max endpoint gap (mm) treated as touching when joining. */
  joinToleranceMm: number;
  output: LaserOutputOptions;
}

const ALL_ON: Record<LaserRuleId, boolean> = {
  titleblock: true,
  text: true,
  dimension: true,
  bend: true,
  countersink: true,
  thread: true,
  centerline: true,
  hatch: true,
  construction: true,
  duplicates: true,
  tiny: true,
};

export const BUILTIN_LASER_PROFILES: readonly LaserCleanupProfile[] = [
  {
    id: 'standard',
    name: 'Standard laser (all rules)',
    builtIn: true,
    rules: { ...ALL_ON },
    removeLayers: '',
    keepLayers: '',
    removeColors: [],
    useGeometry: true,
    joinContours: true,
    joinToleranceMm: 0.001,
    output: { format: 'R12', layerName: 'CUT', colorAci: 7 },
  },
  {
    id: 'names-only',
    name: 'Conservative (names, types & linetypes only — no geometry guessing)',
    builtIn: true,
    rules: { ...ALL_ON },
    removeLayers: '',
    keepLayers: '',
    removeColors: [],
    useGeometry: false,
    joinContours: true,
    joinToleranceMm: 0.001,
    output: { format: 'R2000', layerName: 'CUT', colorAci: 7 },
  },
];

export function getDefaultLaserProfile(): LaserCleanupProfile {
  return cloneLaserProfile(BUILTIN_LASER_PROFILES[0]);
}

export function cloneLaserProfile(p: LaserCleanupProfile): LaserCleanupProfile {
  return {
    ...p,
    rules: { ...ALL_ON, ...p.rules },
    removeColors: [...p.removeColors],
    output: { ...p.output },
  };
}

/** Validate / repair a profile loaded from storage. */
export function sanitizeLaserProfile(raw: unknown): LaserCleanupProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<LaserCleanupProfile>;
  if (typeof r.id !== 'string' || typeof r.name !== 'string') return null;
  const base = getDefaultLaserProfile();
  const rules = { ...base.rules };
  if (r.rules && typeof r.rules === 'object') {
    for (const id of LASER_RULE_IDS) {
      const v = (r.rules as Record<string, unknown>)[id];
      if (typeof v === 'boolean') rules[id] = v;
    }
  }
  const out = r.output && typeof r.output === 'object' ? r.output : base.output;
  return {
    id: r.id,
    name: r.name.slice(0, 80),
    rules,
    removeLayers: typeof r.removeLayers === 'string' ? r.removeLayers : '',
    keepLayers: typeof r.keepLayers === 'string' ? r.keepLayers : '',
    removeColors: Array.isArray(r.removeColors)
      ? r.removeColors.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= 255)
      : [],
    useGeometry: typeof r.useGeometry === 'boolean' ? r.useGeometry : base.useGeometry,
    joinContours: typeof r.joinContours === 'boolean' ? r.joinContours : base.joinContours,
    joinToleranceMm:
      typeof r.joinToleranceMm === 'number' && r.joinToleranceMm >= 0 && r.joinToleranceMm <= 5 ? r.joinToleranceMm : base.joinToleranceMm,
    output: {
      format: out.format === 'R2000' ? 'R2000' : 'R12',
      layerName: sanitizeLayerName(out.layerName) || 'CUT',
      colorAci: Number.isInteger(out.colorAci) && out.colorAci >= 1 && out.colorAci <= 255 ? out.colorAci : 7,
    },
  };
}

function sanitizeLayerName(name: unknown): string {
  if (typeof name !== 'string') return '';
  return name.replace(/[<>/\\":;?*|=,`]/g, '_').trim().slice(0, 64);
}

export function effectiveLaserRules(
  profile: LaserCleanupProfile,
  overrides?: Partial<Record<string, boolean>>,
): Record<LaserRuleId, boolean> {
  const rules = { ...ALL_ON, ...profile.rules };
  if (overrides) {
    for (const id of LASER_RULE_IDS) {
      const v = overrides[id];
      if (typeof v === 'boolean') rules[id] = v;
    }
  }
  return rules;
}

/** `*`-wildcard, comma-separated, case-insensitive layer pattern matching. */
export function matchesLayerPatterns(name: string, patterns: string): boolean {
  const list = patterns
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.length === 0) return false;
  const lower = name.toLowerCase();
  return list.some((p) => {
    const re = new RegExp(`^${p.toLowerCase().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    return re.test(lower);
  });
}

// ---------------------------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------------------------

export type LaserCounts = Record<LaserCategory, number>;

export function emptyLaserCounts(): LaserCounts {
  return {
    titleblock: 0,
    text: 0,
    dimension: 0,
    bend: 0,
    countersink: 0,
    thread: 0,
    centerline: 0,
    hatch: 0,
    construction: 0,
    duplicates: 0,
    tiny: 0,
    custom: 0,
    unsupported: 0,
  };
}

export interface LaserPreviewPath {
  /** SVG path data in world coordinates (y up — renderer flips). */
  d: string;
  /** `keep` for cut geometry, otherwise the removal category. */
  cat: LaserCategory | 'keep';
}

export interface LaserPreview {
  bbox: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** Extent of the cut geometry only ("fit part" zoom — a small part inside a big frame). */
  cutBBox: { minX: number; minY: number; maxX: number; maxY: number } | null;
  before: LaserPreviewPath[];
  after: LaserPreviewPath[];
  /** Source layers keyed by case-insensitive name, with geometry in the Before coordinate system. */
  layers: ReadonlyMap<string, { name: string; path: string }>;
  /** Endpoints of open contours in the cleaned result (highlighted in the preview). */
  openEnds: Point2D[];
  /** SVG path of the objects on a bend layer that are not straight lines (`uncertainBends`), highlighted in After. */
  uncertain: string;
}

/** A kept bend line: written on `layer`, never on the cut layer. */
export interface LaserBendLine {
  entity: CadEntity;
  /** The bend layer's own name when the source layer is one (BEND, BUKKELINJER…), otherwise `BEND`. */
  layer: string;
  /** Colour (ACI) of the source object, used for the bend layer unless it equals the cut colour. */
  aci: number;
  /** Top-level drawing object it came from. */
  sourceId: string;
  /** Linetype the object is drawn with in the source (its own or its layer's), kept on the bend layer. */
  linetype?: string;
  /** The file's own name of that linetype, when it differs (see `DrawingSettings.linetypePatterns`). */
  linetypeName?: string;
}

/** Keep the bend notes with the kept bend lines (default) or leave them out of the file. */
export type LaserBendNotesChoice = 'keep' | 'remove';

/** How the source drawing draws its linetypes: the writers give the bend layers the same pattern. */
export type LaserLinetypeSource = Pick<CadDocument['settings'], 'units' | 'ltscale' | 'linetypeUnits' | 'linetypePatterns' | 'psltscale' | 'linetypeModelScale'>;

/** What to do with objects on a bend layer that are not straight lines. */
export type LaserUncertainBendChoice = 'bend' | 'cut';

/** Default layer for kept bend lines that are not on a bend layer of their own (e.g. a dashed line on 0). */
export const LASER_BEND_LAYER = 'BEND';

export interface LaserCleanupResult {
  units: CadUnit;
  counts: LaserCounts;
  removedTotal: number;
  /** Cut entities in the output (after joining). */
  kept: CadEntity[];
  keptSourceCount: number;
  closedContours: number;
  openContours: number;
  joinedSegments: number;
  maxGapClosed: number;
  overlaps: number;
  warnings: string[];
  /** Informational lines for the details panel (not warnings: they do not flag the file). */
  notes: string[];
  /** Ids of top-level drawing entities that are completely removed. */
  removedTopLevelIds: string[];
  /** Block references that were partly kept: id → kept world-space children (for in-drawing apply). */
  partialInserts: Record<string, CadEntity[]>;
  /** Kept source objects that were merged into joined polylines (`kept` holds the polylines). */
  joinedSources: CadEntity[];
  /** New entities created by joining/normalising (added to the drawing on apply). */
  joinedCreated: CadEntity[];
  /** Objects in `kept` that are still to check after Apply: open contours, and overlaps (cut twice). */
  leftovers: { open: CadEntity[]; overlapping: CadEntity[] };
  /** Kept source object → id of the top-level drawing object it came from (block children too). */
  keptSourceIds: ReadonlyMap<CadEntity, string>;
  /**
   * Bend lines the user keeps (»Bend lines« off under Remove, or the bend layer under Keep layers). They are never
   * cut: not in `kept`, not joined, not counted as contours, and written on their own layer next to the cut layer.
   */
  bendLines: LaserBendLine[];
  /**
   * Objects on a bend layer that are not straight lines (a circle, an arc, a closed shape): they may be bend lines or
   * parts drawn on the wrong layer. Without a choice (`uncertainChoice` null) they are kept as bend lines, not cut.
   */
  uncertainBends: CadEntity[];
  /** The user's choice for `uncertainBends` (`LaserCleanupOptions.uncertainBends`), or null while undecided. */
  uncertainChoice: LaserUncertainBendChoice | null;
  /**
   * Notes for the press brake (»BEND UP 90 R2«) that go with a kept bend line: written on its bend layer, never on the
   * cut layer. Empty when the user removes them (`LaserCleanupOptions.bendNotes`).
   */
  bendNotes: LaserBendLine[];
  /** Bend notes left out while bend lines are kept (by choice, or because their own bend line was removed). */
  bendNotesRemoved: number;
  /** The choice for the bend notes this result was made with. */
  bendNotesChoice: LaserBendNotesChoice;
  /** The source drawing's linetype settings (bend layers keep their pattern in the written file). */
  linetypes?: LaserLinetypeSource;
  rules: Record<LaserRuleId, boolean>;
  preview: LaserPreview;
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------------------------

const TWO_PI = Math.PI * 2;

function mmPerUnit(units: CadUnit): number {
  switch (units) {
    case 'cm':
      return 10;
    case 'm':
      return 1000;
    case 'in':
      return 25.4;
    case 'ft':
      return 304.8;
    default:
      return 1;
  }
}

const dist = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y);

/** Normalised CCW arc: start angle and sweep in (0, 2π]. */
function arcCcw(a: ArcEntity): { s: number; sweep: number } {
  const s0 = a.clockwise ? a.endAngle : a.startAngle;
  const e0 = a.clockwise ? a.startAngle : a.endAngle;
  let sweep = (e0 - s0) % TWO_PI;
  if (sweep <= 1e-12) sweep += TWO_PI;
  return { s: s0, sweep };
}

/**
 * A near-full arc is a closed circle only when its angular AND physical gap are rounding noise:
 * within 1e-6 rad of a full turn and at most 1e-4 drawing units apart (a 10 m radius arc missing
 * 8e-7 rad leaves an 8 µm gap — a real gap, left to the Join rules).
 */
function isFullArcSweep(sweep: number, radius: number): boolean {
  if (sweep >= TWO_PI - 1e-12) return true;
  return sweep >= TWO_PI - 1e-6 && radius * (TWO_PI - sweep) <= 1e-4;
}
function isFullArc(a: ArcEntity): boolean {
  return isFullArcSweep(arcCcw(a).sweep, a.radius);
}

function arcPoint(c: Point2D, r: number, ang: number): Point2D {
  return { x: c.x + r * Math.cos(ang), y: c.y + r * Math.sin(ang) };
}

function arcEndpoints(a: ArcEntity): { start: Point2D; end: Point2D } {
  const { s, sweep } = arcCcw(a);
  return { start: arcPoint(a.center, a.radius, s), end: arcPoint(a.center, a.radius, s + sweep) };
}

type BBox = { minX: number; minY: number; maxX: number; maxY: number };

function bboxOfPoints(pts: readonly Point2D[]): BBox | null {
  if (pts.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

function unionBBox(a: BBox | null, b: BBox | null): BBox | null {
  if (!a) return b;
  if (!b) return a;
  return { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) };
}

function bulgeArcSamplePoints(p1: Point2D, p2: Point2D, bulge: number): Point2D[] {
  const chord = dist(p1, p2);
  if (!bulge || chord < 1e-12) return [p1, p2];
  const theta = 4 * Math.atan(bulge);
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const dx = (p2.x - p1.x) / chord;
  const dy = (p2.y - p1.y) / chord;
  const apothem = (chord / 2) * ((1 - bulge * bulge) / (2 * bulge));
  const c = { x: mid.x - dy * apothem, y: mid.y + dx * apothem };
  const a0 = Math.atan2(p1.y - c.y, p1.x - c.x);
  const n = Math.max(4, Math.ceil(Math.abs(theta) / (Math.PI / 18)));
  const pts: Point2D[] = [];
  for (let i = 0; i <= n; i++) pts.push(arcPoint(c, r, a0 + (theta * i) / n));
  pts[0] = p1;
  pts[n] = p2;
  return pts;
}

/** Points that describe the entity's extent (for bboxes and containment tests). */
function entityPoints(e: CadEntity): Point2D[] {
  switch (e.type) {
    case 'line':
      return [e.p1, e.p2];
    case 'circle':
      return [
        { x: e.center.x - e.radius, y: e.center.y - e.radius },
        { x: e.center.x + e.radius, y: e.center.y + e.radius },
      ];
    case 'arc': {
      const { s, sweep } = arcCcw(e);
      const pts: Point2D[] = [];
      const n = Math.max(4, Math.ceil(sweep / (Math.PI / 8)));
      for (let i = 0; i <= n; i++) pts.push(arcPoint(e.center, e.radius, s + (sweep * i) / n));
      return pts;
    }
    case 'polyline': {
      const v = e.vertices;
      if (!v.some((q) => q.bulge)) return v.map((q) => ({ x: q.x, y: q.y }));
      // Bulge arcs bulge outside their vertices: sample them (bboxes, "fit part", containment).
      const pts: Point2D[] = [];
      const n = e.closed ? v.length : v.length - 1;
      if (n <= 0) return v.map((q) => ({ x: q.x, y: q.y }));
      for (let i = 0; i < n; i++) {
        const a = v[i];
        const b = v[(i + 1) % v.length];
        if (a.bulge) pts.push(...bulgeArcSamplePoints(a, b, a.bulge));
        else pts.push({ x: a.x, y: a.y }, { x: b.x, y: b.y });
      }
      return pts;
    }
    case 'ellipse':
      return getCachedEllipsePoints(e, 48);
    case 'spline':
      return e.points.length > 0 ? getCachedSplinePoints(e, 8) : [];
    case 'text':
    case 'mtext': {
      const h = e.height || 1;
      const w = e.type === 'mtext' && e.width ? e.width : Math.max(h, (e.text?.length ?? 1) * h * TEXT_CHAR_WIDTH);
      return [e.position, { x: e.position.x + w, y: e.position.y + h }];
    }
    case 'hatch':
    case 'region':
      return e.loops.flat();
    case 'point':
      return [e.position];
    case 'leader':
      return e.points;
    case 'dimension':
      return [e.p1, e.p2, e.textPos, ...(e.p3 ? [e.p3] : [])];
    case 'insert':
      return [e.position];
    default: {
      const anyE = e as unknown as { position?: Point2D; center?: Point2D; points?: Point2D[] };
      if (anyE.points) return anyE.points;
      if (anyE.position) return [anyE.position];
      if (anyE.center) return [anyE.center];
      return [];
    }
  }
}

function fmt(n: number): string {
  return Number.isFinite(n) ? String(Math.round(n * 1e6) / 1e6) : '0';
}

/** SVG path for one entity (world coords). Texts render as their bounding box outline. */
function entityToSvgPath(e: CadEntity, doc: CadDocument, depth = 0): string {
  switch (e.type) {
    case 'line':
      return `M${fmt(e.p1.x)} ${fmt(e.p1.y)}L${fmt(e.p2.x)} ${fmt(e.p2.y)}`;
    case 'circle': {
      const { x, y } = e.center;
      const r = e.radius;
      return `M${fmt(x + r)} ${fmt(y)}A${fmt(r)} ${fmt(r)} 0 1 1 ${fmt(x - r)} ${fmt(y)}A${fmt(r)} ${fmt(r)} 0 1 1 ${fmt(x + r)} ${fmt(y)}`;
    }
    case 'arc': {
      const { s, sweep } = arcCcw(e);
      if (isFullArcSweep(sweep, e.radius)) return entityToSvgPath({ ...e, type: 'circle' } as unknown as CircleEntity, doc);
      const a = arcPoint(e.center, e.radius, s);
      const b = arcPoint(e.center, e.radius, s + sweep);
      // y-up world → sweep-flag 1 = CCW (renderer flips the whole group).
      return `M${fmt(a.x)} ${fmt(a.y)}A${fmt(e.radius)} ${fmt(e.radius)} 0 ${sweep > Math.PI ? 1 : 0} 1 ${fmt(b.x)} ${fmt(b.y)}`;
    }
    case 'polyline': {
      const v = e.vertices;
      if (v.length === 0) return '';
      let d = `M${fmt(v[0].x)} ${fmt(v[0].y)}`;
      const n = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < n; i++) {
        const p1 = v[i];
        const p2 = v[(i + 1) % v.length];
        if (p1.bulge) {
          const pts = bulgeArcSamplePoints(p1, p2, p1.bulge);
          for (let k = 1; k < pts.length; k++) d += `L${fmt(pts[k].x)} ${fmt(pts[k].y)}`;
        } else d += `L${fmt(p2.x)} ${fmt(p2.y)}`;
      }
      return e.closed ? d + 'Z' : d;
    }
    case 'ellipse':
    case 'spline': {
      const pts = e.type === 'ellipse' ? getCachedEllipsePoints(e, 72) : e.points.length > 0 ? getCachedSplinePoints(e, 12) : [];
      if (pts.length === 0) return '';
      return `M${pts.map((p) => `${fmt(p.x)} ${fmt(p.y)}`).join('L')}${e.type === 'spline' && e.closed ? 'Z' : ''}`;
    }
    case 'text':
    case 'mtext': {
      const [p, q] = entityPoints(e);
      return `M${fmt(p.x)} ${fmt(p.y)}H${fmt(q.x)}V${fmt(q.y)}H${fmt(p.x)}Z`;
    }
    case 'hatch':
    case 'region':
      return e.loops
        .filter((l) => l.length > 1)
        .map((l) => `M${l.map((p) => `${fmt(p.x)} ${fmt(p.y)}`).join('L')}Z`)
        .join('');
    case 'point':
      return `M${fmt(e.position.x)} ${fmt(e.position.y)}h0.001`;
    case 'leader':
      return e.points.length > 1 ? `M${e.points.map((p) => `${fmt(p.x)} ${fmt(p.y)}`).join('L')}` : '';
    default: {
      if (depth > 3) return '';
      try {
        const parts = explodeEntity(e, doc);
        if (parts && parts.length > 0) return parts.map((c) => entityToSvgPath(c, doc, depth + 1)).join('');
      } catch {
        /* ignore */
      }
      const pts = entityPoints(e);
      return pts.length > 1 ? `M${pts.map((p) => `${fmt(p.x)} ${fmt(p.y)}`).join('L')}` : '';
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Flattening (resolve block references to world geometry, keep track of the top-level source)
// ---------------------------------------------------------------------------------------------

interface FlatItem {
  e: CadEntity;
  sourceId: string;
  /** Block chain names (outermost first) for name-based rules. */
  blocks: string[];
  exploded: boolean;
  /** On a layer that is switched off or frozen in the source drawing. */
  hiddenLayer: boolean;
  cat: LaserCategory | null;
  /** Set by a geometry heuristic (vs. type/name rules) — eligible for the safety net. */
  geo?: boolean;
  /** Dashed / hidden / phantom linetype (bend or hidden line — never part of a reference outline). */
  dashed?: boolean;
  /** CENTER / DASHDOT linetype (removed as a centre line in pass 1). */
  centerLt?: boolean;
  /** Hidden because a block reference on the path sits on this switched-off/frozen layer. */
  hiddenVia?: string;
  /** Layers of the block references this object came through (outermost first). */
  insLayers?: string[];
  /** Layer 0 in a block picks up the reference's layer, so a Keep on it is inherited. */
  inheritedLayer?: boolean;
  /** Came from a non-uniformly scaled block reference: how the explode had to convert it. */
  scaled?: 'bulge' | 'wide' | 'curve';
  /** A dashed line the geometry pass recognised as a bend line (also when the bend rule keeps it). */
  bendGeo?: boolean;
}

const CUT_TYPES = new Set(['line', 'arc', 'circle', 'polyline', 'ellipse', 'spline']);

const PATH_TAG = '__laserBlockPath';
const HIDDEN_TAG = '__laserHidden';
const SCALE_TAG = '__laserScaled';
/** Layers of the nested block references on the path (a block inserted on TITLEBLOCK is a title block). */
const LAYERS_TAG = '__laserInsertLayers';
const INHERITED_LAYER_TAG = '__laserInheritedLayer';

function isNonUniformInsert(e: CadEntity): boolean {
  if (e.type !== 'insert') return false;
  const sx = Math.abs(e.scaleX ?? 1);
  const sy = Math.abs(e.scaleY ?? 1);
  return Math.abs(sx - sy) > 1e-9 * Math.max(1, sx, sy);
}

/** What a non-uniform block transform does to this entity (null = stays exact). */
function scaledKind(e: CadEntity): FlatItem['scaled'] | null {
  if (e.type === 'polyline') {
    if (e.width && e.width > 1e-6) return 'wide';
    return e.vertices.some((v) => v.bulge && Math.abs(v.bulge) > 1e-7) ? 'bulge' : null;
  }
  if (e.type === 'arc' || e.type === 'circle') return 'curve';
  return null;
}

/**
 * A copy of the block table in which every block reference gets its own block definition whose
 * entities carry their exact block chain (outermost first). After a normal recursive explode each
 * world-space child therefore knows which (nested) blocks it came from — so a nested
 * `TITLEBLOCK` only taints its own children, never the sibling part geometry of the parent block.
 */
function taggedBlockDoc(doc: CadDocument, root: InsertEntity) {
  const blocks: CadDocument['blocks'] = { ...doc.blocks };
  const paths = new Map<string, { path: string[]; hidden: string | false; layers: string[] }>();
  const unresolved = new Map<string, string>();
  let budget = 20_000;
  let counter = 0;
  // `hidden`: the layer of the first block reference on the path that is off/frozen (false: none).
  // `scaled`: the composed transform down to here is non-uniform (curves cannot stay circular).
  // `layers`: layers of the nested block references on the path.
  const clone = (insert: InsertEntity, path: string[], hidden: string | false = false, scaled = isNonUniformInsert(root), layers: string[] = []): string => {
    const name = insert.blockName;
    const key = `\u0000laser${counter++}:${name}`;
    const p2 = [...path, name];
    const b = Object.prototype.hasOwnProperty.call(doc.blocks, name) ? doc.blocks[name] : undefined;
    if (!b || !Array.isArray(b.entities) || path.length > MAX_BLOCK_RECURSION_DEPTH || path.includes(name) || budget <= 0) {
      unresolved.set(key, p2.join(' → '));
      return key;
    }
    paths.set(key, { path: p2, hidden, layers });
    const entities = b.entities.map((e) => {
      budget -= 1;
      if (e.type === 'insert') {
        const k = clone(e, p2, hidden || (isOnHiddenLayer(e, doc) ? e.layer : false), scaled || isNonUniformInsert(e), [...layers, e.layer]);
        return { ...e, blockName: k };
      }
      const kind = scaled ? scaledKind(e) : null;
      return { ...e, [PATH_TAG]: p2, [HIDDEN_TAG]: hidden, [LAYERS_TAG]: layers, [INHERITED_LAYER_TAG]: e.layer === '0', ...(kind ? { [SCALE_TAG]: kind } : {}) } as unknown as CadEntity;
    });
    // The block's fields stay as they are: the shared resolver (insertAttributeSlots) draws every attribute the
    // drawing shows exactly once, also the n-th field with a repeated tag and an opened ATTRIB without its ATTDEF.
    blocks[key] = { ...b, name: key, entities };
    return key;
  };
  const rootKey = clone(root, []);
  return { doc: { ...doc, blocks }, rootKey, paths, unresolved };
}

function takePath(
  e: CadEntity,
  fallback: string[],
): { e: CadEntity; path: string[]; hidden: boolean; hiddenVia?: string; layers: string[]; inheritedLayer?: boolean; scaled?: FlatItem['scaled'] } {
  const tagged = e as CadEntity & { [PATH_TAG]?: string[]; [HIDDEN_TAG]?: string | false; [LAYERS_TAG]?: string[]; [SCALE_TAG]?: FlatItem['scaled']; [INHERITED_LAYER_TAG]?: boolean };
  const path = tagged[PATH_TAG];
  if (!path) return { e, path: fallback, hidden: false, layers: [] };
  const { [PATH_TAG]: _drop, [HIDDEN_TAG]: hidden, [LAYERS_TAG]: layers, [SCALE_TAG]: scaled, [INHERITED_LAYER_TAG]: inheritedLayer, ...clean } = tagged;
  return { e: clean as CadEntity, path, hidden: Boolean(hidden), ...(hidden ? { hiddenVia: hidden } : {}), layers: layers ?? [], scaled, inheritedLayer };
}

function isOnHiddenLayer(e: CadEntity, doc: CadDocument): boolean {
  const l = getLayer(doc, e.layer);
  return Boolean(l && (!l.visible || l.frozen));
}

/**
 * A REGION (Desk2D REGION/boolean result, round-tripped through DXF as a tagged HATCH) is a filled
 * area whose loops ARE the part outline and its holes: each loop becomes a closed polyline.
 */
function regionLoopsAsPolylines(r: CadEntity): CadEntity[] {
  if (r.type !== 'region') return [];
  return r.loops
    .filter((l) => l.length >= 3)
    .map((l) => {
      const pts = l.length > 3 && dist(l[0], l[l.length - 1]) <= 1e-12 ? l.slice(0, -1) : l;
      return {
        id: createId(),
        type: 'polyline',
        layer: r.layer,
        color: r.color,
        colorAci: r.colorAci,
        linetype: r.linetype,
        lineweight: r.lineweight,
        ltscale: 1,
        closed: true,
        vertices: pts.map((q) => ({ x: q.x, y: q.y, bulge: 0 })),
      } as unknown as CadEntity;
    });
}

function flattenEntities(doc: CadDocument, scope: ReadonlySet<string> | null, out: FlatItem[], unresolved: Set<string>): void {
  // `rootHidden`: the reference itself sits on a switched-off/frozen layer — its contents are
  // exploded anyway (so they can be warned about and rescued), but count as hidden.
  const pushInsert = (ins: InsertEntity, sourceId: string, rootHidden: boolean) => {
    const chain = [ins.blockName];
    let children: CadEntity[] | null = null;
    const tagged = taggedBlockDoc(doc, ins);
    try {
      children = explodeEntity({ ...ins, blockName: tagged.rootKey }, tagged.doc, {
        onUnresolvedBlock: (ref) => {
          unresolved.add(tagged.unresolved.get(ref.blockName) ?? ins.blockName);
        },
        mapAttributeText: (text, ref) => {
          const meta = tagged.paths.get(ref.blockName);
          return meta ? { ...text, [PATH_TAG]: meta.path, [HIDDEN_TAG]: meta.hidden, [LAYERS_TAG]: meta.layers } : text;
        },
      });
    } catch {
      unresolved.add(ins.blockName);
    }
    if (!children || tagged.unresolved.has(tagged.rootKey)) {
      out.push({ e: ins, sourceId, blocks: [], exploded: false, hiddenLayer: rootHidden, cat: null });
      return;
    }
    for (const raw of children) {
      const { e: c, path, hidden, hiddenVia, layers, scaled, inheritedLayer } = takePath(raw, chain);
      const via = rootHidden ? { hiddenVia: ins.layer } : hiddenVia ? { hiddenVia } : {};
      if (c.visible === false) continue;
      if (c.type === 'region') {
        for (const pl of regionLoopsAsPolylines(c)) {
          out.push({ e: pl, sourceId, blocks: path, exploded: true, hiddenLayer: rootHidden || hidden || isOnHiddenLayer(c, doc), cat: null, insLayers: [ins.layer, ...layers], inheritedLayer, ...via });
        }
        continue;
      }
      out.push({ e: c, sourceId, blocks: path, exploded: true, hiddenLayer: rootHidden || hidden || isOnHiddenLayer(c, doc), cat: null, insLayers: [ins.layer, ...layers], inheritedLayer, ...via, ...(scaled ? { scaled } : {}) });
    }
  };

  for (const e of doc.entities) {
    if (scope && !scope.has(e.id)) continue;
    if (e.visible === false) continue;
    if (e.type === 'insert') {
      pushInsert(e, e.id, isOnHiddenLayer(e, doc));
    } else if (e.type === 'region') {
      // Exploded like a block: a fully kept region stays a region on apply, a partly removed one is
      // replaced by its kept loops (partialInserts).
      for (const pl of regionLoopsAsPolylines(e)) out.push({ e: pl, sourceId: e.id, blocks: [], exploded: true, hiddenLayer: isOnHiddenLayer(e, doc), cat: null });
    } else out.push({ e, sourceId: e.id, blocks: [], exploded: false, hiddenLayer: isOnHiddenLayer(e, doc), cat: null });
  }
}

// ---------------------------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------------------------

interface ClassifyCtx {
  doc: CadDocument;
  rules: Record<LaserRuleId, boolean>;
  profile: LaserCleanupProfile;
  tol: number; // drawing units
  units: CadUnit;
}

function isKeepLayer(ctx: ClassifyCtx, layer: string): boolean {
  return ctx.profile.keepLayers.trim() !== '' && matchesLayerPatterns(layer, ctx.profile.keepLayers);
}

/** Own layer + the layers of every enclosing block reference: what the user's Keep / Remove layer patterns see. */
function patternLayers(item: FlatItem): string[] {
  return item.insLayers && item.insLayers.length > 0 ? [item.e.layer, ...item.insLayers] : [item.e.layer];
}

function batchLayerNames(item: FlatItem): string[] {
  // Block expansion already resolves inherited layer 0. A neutral INSERT on 0
  // does not move its explicitly layered children onto that layer.
  return [item.e.layer, ...(item.insLayers?.filter((layer) => layer !== '0') ?? [])];
}

/** Source-layer inventory for readable drawings whose units still need correction. */
export function collectLaserSourceLayers(doc: CadDocument, scopeIds: ReadonlySet<string> | null): ReadonlyMap<string, { name: string }> {
  const flat: FlatItem[] = [];
  flattenEntities(doc, scopeIds, flat, new Set());
  const layers = new Map<string, { name: string }>();
  for (const item of flat) {
    for (const name of batchLayerNames(item)) {
      const key = name.toLowerCase();
      if (!layers.has(key)) layers.set(key, { name });
    }
  }
  return layers;
}

/** Enclosing Keep patterns protect solid geometry; styled marks still follow the linetype rules. */
function isItemKeep(ctx: ClassifyCtx, item: FlatItem): boolean {
  if (!item.inheritedLayer && isKeepLayer(ctx, item.e.layer)) return true;
  if (item.centerLt || item.dashed) return false;
  return (item.insLayers ?? []).some((l) => isKeepLayer(ctx, l));
}

/** Compound title-block words that never name a part (TITLE_BLOCK, ISO_TITLEBLOCK, DIN_SCHRIFTFELD…). */
const STRONG_TITLE_COMPOUNDS = ['titleblock', 'titelblock', 'titelblok', 'schriftfeld', 'tegningshoved', 'zeichnungsrahmen', 'formatramme', 'drawingframe'];

/** A block name that is unmistakably a title block (TITLEBLOCK, TITLE_BLOCK, SCHRIFTFELD…, not the ambiguous FRAME/RAMME/TITLE_PLATE). */
function isStrongTitleBlockName(name: string): boolean {
  if (hasCutWord(name)) return false;
  if (classifyCadName(name, true) === 'titleblock' && tokenizeCadName(name).some((t) => WORD_SETS.titleblock.has(t))) return true;
  const squashed = name.toLowerCase().replace(/[^a-z0-9æøåäöüß]/g, '');
  return STRONG_TITLE_COMPOUNDS.some((w) => squashed.includes(w));
}


/**
 * The layers that decide an item's fate: its own layer, then the layers of the block references
 * it sits in. An explicit cut word on the object's own layer wins — the enclosing insert layers
 * (and block names) are then ignored.
 */
function decisionLayers(item: FlatItem): string[] {
  if (hasCutWord(item.e.layer)) return [item.e.layer];
  return [item.e.layer, ...(item.insLayers ?? [])];
}

/**
 * Keep / custom / name-dictionary / hidden-layer checks shared by every entity type.
 * `undefined` = no decision (fall through to the type default).
 */
function classifyByNameRules(item: FlatItem, ctx: ClassifyCtx): LaserCategory | null | undefined {
  const e = item.e;
  const { rules } = ctx;
  // The user's explicit Keep / Remove layer patterns see every enclosing layer, always.
  if (isItemKeep(ctx, item)) return null;
  // Custom profile rules first (explicit user intent).
  if (ctx.profile.removeLayers.trim() && patternLayers(item).some((l) => matchesLayerPatterns(l, ctx.profile.removeLayers))) return 'custom';
  const layers = decisionLayers(item);
  if (ctx.profile.removeColors.length > 0 && ctx.profile.removeColors.includes(entityAci(e, ctx.doc))) return 'custom';
  // Layer + block-name dictionary: own layer, enclosing insert layers, then block names (whole
  // names only). A cut word on the own layer stops the search (see decisionLayers).
  const names: Array<[string, boolean]> = layers.map((n): [string, boolean] => [n, false]);
  if (!hasCutWord(e.layer)) for (const b of item.blocks) names.push([b, true]);
  // Title-block templates often draw on a visible-edge layer called KONTUR/OUTLINE: an unmistakable
  // title-block BLOCK name (SCHRIFTFELD, TITLEBLOCK…) still wins over that layer's cut word.
  else if (rules.titleblock && item.blocks.some(isStrongTitleBlockName)) return 'titleblock';
  // Multi-word title-block block names (ISO_TITLE_BLOCK) fail the whole-name test below — they are
  // unambiguous, so they count too.
  if (rules.titleblock && item.blocks.some(isStrongTitleBlockName)) return 'titleblock';
  for (const [name, wholeOnly] of names) {
    const cat = classifyCadName(name, wholeOnly);
    if (!cat) continue;
    const rule = nameCatToRule(cat);
    if (rules[rule]) return rule;
  }
  // Layer switched off / frozen in the source drawing: not meant to be seen, so not cut. (A named
  // layer — TITLEBLOCK, DIM… — keeps its own category above, so it never looks like a frozen part.)
  if (item.hiddenLayer && rules.construction) return 'construction';
  return undefined;
}

function entityAci(e: CadEntity, doc: CadDocument): number {
  if (e.color === 'BYLAYER' || e.color === 'BYBLOCK') {
    const l = getLayer(doc, e.layer);
    return l ? layerColorAci(l) : 7;
  }
  return e.colorAci ?? hexToClosestAci(e.color);
}

/** Map a name category to the rule that removes it. */
function nameCatToRule(cat: NameCategory): LaserRuleId {
  if (cat === 'hidden') return 'construction';
  return cat;
}

/** Type- and name-based classification (pass 1). */
function classifyByTypeAndName(item: FlatItem, ctx: ClassifyCtx): LaserCategory | null {
  const e = item.e;
  const { rules } = ctx;
  switch (e.type) {
    case 'text':
    case 'mtext':
    case 'arctext':
    case 'table':
      return rules.text ? 'text' : (classifyByNameRules(item, ctx) ?? null);
    case 'dimension':
    case 'leader':
    case 'tolerance':
      return rules.dimension ? 'dimension' : (classifyByNameRules(item, ctx) ?? null);
    case 'image':
    case 'pdfunderlay':
      // A raster picture or PDF underlay is a reference, never a cut (underlag-i-dxf-01): it goes also when fills are kept.
      return rules.hatch ? 'hatch' : 'unsupported';
    case 'hatch':
    case 'gradient':
    case 'wipeout':
      // A wide polyline in a non-uniformly scaled block is exploded to a filled outline — it is
      // not a hatch the user drew, so it is reported (unsupported) instead of silently dropped.
      if (item.scaled === 'wide') return 'unsupported';
      return rules.hatch ? 'hatch' : (classifyByNameRules(item, ctx) ?? null);
    case 'xline':
    case 'ray':
    case 'point':
      return rules.construction ? 'construction' : (classifyByNameRules(item, ctx) ?? null);
    case 'insert':
    case 'xref':
      // Unresolvable block reference / external reference — never cut.
      return item.hiddenLayer && rules.construction ? 'construction' : 'unsupported';
    default:
      break;
  }
  if (!CUT_TYPES.has(e.type)) return 'unsupported';

  // Linetype flags first, so later passes (hole protection, dashed loops) can see them.
  const lt = resolveEntityLinetype(e, ctx.doc);
  if (isDashedLinetype(lt)) item.dashed = true;
  if (isCenterLinetype(lt)) item.centerLt = true;

  const byName = classifyByNameRules(item, ctx);
  if (byName !== undefined) return byName;
  // Linetypes are explicit drawing intent — they apply with or without geometry rules. Dashed:
  // bend vs hidden/construction is decided in pass 2.
  if (item.centerLt) return rules.centerline ? 'centerline' : null;
  return null;
}

function isDashedLinetype(lt: string): boolean {
  return lt === 'HIDDEN' || lt === 'DASHED' || lt === 'DASHED2' || lt === 'PHANTOM' || lt === 'DOT' || lt === 'DIVIDE' || lt === 'BORDER';
}
function isCenterLinetype(lt: string): boolean {
  return lt === 'CENTER' || lt === 'CENTER2' || lt === 'DASHDOT';
}

// Spatial hash of endpoints / segments for "touches the outline" tests.
class PointGrid {
  private cells = new Map<string, Point2D[]>();
  constructor(private cell: number) {}
  private key(x: number, y: number) {
    return `${Math.floor(x / this.cell)},${Math.floor(y / this.cell)}`;
  }
  add(p: Point2D) {
    const k = this.key(p.x, p.y);
    const arr = this.cells.get(k);
    if (arr) arr.push(p);
    else this.cells.set(k, [p]);
  }
  near(p: Point2D, r: number): Point2D[] {
    const out: Point2D[] = [];
    const cx = Math.floor(p.x / this.cell);
    const cy = Math.floor(p.y / this.cell);
    const span = Math.max(1, Math.ceil(r / this.cell));
    for (let i = -span; i <= span; i++)
      for (let j = -span; j <= span; j++) {
        const arr = this.cells.get(`${cx + i},${cy + j}`);
        if (arr) for (const q of arr) if (dist(p, q) <= r) out.push(q);
      }
    return out;
  }
}

/** Distance from p to the boundary of a cut entity (approximate for curves). */
function distToEntity(p: Point2D, e: CadEntity): number {
  const segDist = (a: Point2D, b: Point2D) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L2 = dx * dx + dy * dy;
    if (L2 < 1e-24) return dist(p, a);
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  };
  switch (e.type) {
    case 'line':
      return segDist(e.p1, e.p2);
    case 'circle':
      return Math.abs(dist(p, e.center) - e.radius);
    case 'arc': {
      const { s, sweep } = arcCcw(e);
      let ang = Math.atan2(p.y - e.center.y, p.x - e.center.x) - s;
      ang = ((ang % TWO_PI) + TWO_PI) % TWO_PI;
      if (ang <= sweep) return Math.abs(dist(p, e.center) - e.radius);
      const { start, end } = arcEndpoints(e);
      return Math.min(dist(p, start), dist(p, end));
    }
    case 'polyline': {
      let best = Infinity;
      const v = e.vertices;
      const n = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < n; i++) {
        const a = v[i];
        const b = v[(i + 1) % v.length];
        if (a.bulge) {
          const pts = bulgeArcSamplePoints(a, b, a.bulge);
          for (let k = 0; k < pts.length - 1; k++) best = Math.min(best, segDist(pts[k], pts[k + 1]));
        } else best = Math.min(best, segDist(a, b));
      }
      return best;
    }
    default: {
      const pts = entityPoints(e);
      let best = Infinity;
      for (let k = 0; k < pts.length - 1; k++) best = Math.min(best, segDist(pts[k], pts[k + 1]));
      return best;
    }
  }
}

function polygonContains(poly: readonly Point2D[], p: Point2D): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Closed outline polygon of a closed cut entity (for "inside the part" tests). */
function closedOutline(e: CadEntity): Point2D[] | null {
  if (e.type === 'circle') {
    const pts: Point2D[] = [];
    for (let i = 0; i < 48; i++) pts.push(arcPoint(e.center, e.radius, (i / 48) * TWO_PI));
    return pts;
  }
  // A disc of two half arcs is an outline too (hatch-to-buer-01).
  if (e.type === 'polyline' && e.closed && polylineIsClosedLoop(e.vertices, true)) {
    const pts: Point2D[] = [];
    const v = e.vertices;
    for (let i = 0; i < v.length; i++) {
      const a = v[i];
      const b = v[(i + 1) % v.length];
      if (a.bulge) pts.push(...bulgeArcSamplePoints(a, b, a.bulge).slice(0, -1));
      else pts.push({ x: a.x, y: a.y });
    }
    return pts;
  }
  if (e.type === 'ellipse' && ellipseSweep(e) >= TWO_PI - ELLIPSE_FULL_EPS) {
    return getCachedEllipsePoints(e, 48);
  }
  if (e.type === 'spline' && e.closed && e.points.length > 2) return getCachedSplinePoints(e, 8);
  return null;
}

function polygonArea(poly: readonly Point2D[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j].x + poly[i].x) * (poly[j].y - poly[i].y);
  return Math.abs(a / 2);
}

interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  items: FlatItem[];
}

/** Axis-aligned rectangles among kept items (closed 4-vertex polylines or 4 lines). */
function findRectangles(items: FlatItem[], tol: number): Rect[] {
  const rects: Rect[] = [];
  const isAxisRect = (pts: Point2D[]): BBox | null => {
    if (pts.length !== 4) return null;
    const bb = bboxOfPoints(pts)!;
    const onCorner = pts.every(
      (p) => (Math.abs(p.x - bb.minX) <= tol || Math.abs(p.x - bb.maxX) <= tol) && (Math.abs(p.y - bb.minY) <= tol || Math.abs(p.y - bb.maxY) <= tol),
    );
    const w = bb.maxX - bb.minX;
    const h = bb.maxY - bb.minY;
    return onCorner && w > tol * 10 && h > tol * 10 ? bb : null;
  };
  for (const it of items) {
    const e = it.e;
    if (e.type !== 'polyline') continue;
    let v = e.vertices;
    if (v.length === 5 && dist(v[0], v[4]) <= tol) v = v.slice(0, 4);
    if ((e.closed || (e.vertices.length === 5 && dist(e.vertices[0], e.vertices[4]) <= tol)) && v.every((p) => !p.bulge)) {
      const bb = isAxisRect(v.map((p) => ({ x: p.x, y: p.y })));
      if (bb) rects.push({ ...bb, items: [it] });
    }
  }
  // 4 separate axis-aligned lines forming a rectangle.
  const hLines = items.filter((it) => it.e.type === 'line' && Math.abs((it.e as LineEntity).p1.y - (it.e as LineEntity).p2.y) <= tol);
  const vLines = items.filter((it) => it.e.type === 'line' && Math.abs((it.e as LineEntity).p1.x - (it.e as LineEntity).p2.x) <= tol);
  if (hLines.length * vLines.length < 4_000_000) {
    const span = (l: LineEntity, axis: 'x' | 'y') => [Math.min(l.p1[axis], l.p2[axis]), Math.max(l.p1[axis], l.p2[axis])];
    const hs = hLines.map((it) => ({ it, y: (it.e as LineEntity).p1.y, x: span(it.e as LineEntity, 'x') }));
    const vs = vLines.map((it) => ({ it, x: (it.e as LineEntity).p1.x, y: span(it.e as LineEntity, 'y') }));
    // Only consider long lines (≥ 20 % of the drawing span) to keep this cheap.
    const all = bboxOfPoints(items.flatMap((i) => entityPoints(i.e)));
    if (all) {
      const minLen = 0.2 * Math.max(all.maxX - all.minX, all.maxY - all.minY);
      const H = hs.filter((h) => h.x[1] - h.x[0] >= minLen);
      const V = vs.filter((v) => v.y[1] - v.y[0] >= minLen);
      for (let i = 0; i < H.length; i++)
        for (let j = i + 1; j < H.length; j++) {
          const a = H[i];
          const b = H[j];
          if (Math.abs(a.x[0] - b.x[0]) > tol || Math.abs(a.x[1] - b.x[1]) > tol) continue;
          const y0 = Math.min(a.y, b.y);
          const y1 = Math.max(a.y, b.y);
          const left = V.find((v) => Math.abs(v.x - a.x[0]) <= tol && Math.abs(v.y[0] - y0) <= tol && Math.abs(v.y[1] - y1) <= tol);
          const right = V.find((v) => Math.abs(v.x - a.x[1]) <= tol && Math.abs(v.y[0] - y0) <= tol && Math.abs(v.y[1] - y1) <= tol);
          if (left && right) rects.push({ minX: a.x[0], maxX: a.x[1], minY: y0, maxY: y1, items: [a.it, b.it, left.it, right.it] });
        }
    }
  }
  return rects;
}

/**
 * Geometric drawing-frame detection. A frame is the largest axis-aligned rectangle that encloses
 * everything AND shows at least two of: an inner border at a constant margin, a title grid (lines
 * touching the frame in the bottom band), texts in the bottom-right title area, a paper aspect ratio.
 * A plain rectangular plate with holes never scores (no grid, no border, no title texts).
 */
function detectFrame(items: FlatItem[], all: FlatItem[], ctx: ClassifyCtx): FlatItem[] {
  const tol = Math.max(ctx.tol, 1e-6);
  const kept = items.filter((it) => it.cat === null && !isItemKeep(ctx, it));
  const rects = findRectangles(kept, tol).sort((a, b) => (b.maxX - b.minX) * (b.maxY - b.minY) - (a.maxX - a.minX) * (a.maxY - a.minY));
  if (rects.length === 0) return [];
  const outer = rects[0];
  const W = outer.maxX - outer.minX;
  const H = outer.maxY - outer.minY;
  const inside = (p: Point2D, r: BBox, pad = tol) => p.x >= r.minX - pad && p.x <= r.maxX + pad && p.y >= r.minY - pad && p.y <= r.maxY + pad;
  // Must enclose all other geometry. Annotations (plot stamps, revision notes, file paths outside
  // the border) and objects already removed (frozen layers, construction, debris) do not count —
  // only objects that would be cut.
  const others = all.filter((it) => !outer.items.includes(it) && it.cat === null && CUT_TYPES.has(it.e.type));
  if (!others.every((it) => entityPoints(it.e).every((p) => inside(p, outer, tol * 10)))) return [];

  let score = 0;
  const removed: FlatItem[] = [...outer.items];
  // Inner border with constant margin.
  const inner = rects.find((r) => {
    if (r === outer) return false;
    const m = [r.minX - outer.minX, outer.maxX - r.maxX, r.minY - outer.minY, outer.maxY - r.maxY];
    if (m.some((v) => v < tol)) return false;
    const maxM = Math.max(...m);
    return maxM < 0.12 * Math.min(W, H) && Math.min(...m) > 0.15 * maxM;
  });
  if (inner) {
    score += 2;
    removed.push(...inner.items);
  }
  const frameBox: BBox = inner ?? outer;
  // Title grid: axis-aligned lines in the bottom 35 % band that touch the frame or other grid lines.
  const band: BBox = { minX: frameBox.minX, maxX: frameBox.maxX, minY: frameBox.minY, maxY: frameBox.minY + 0.35 * (frameBox.maxY - frameBox.minY) };
  const candidates = kept.filter((it) => {
    if (removed.includes(it) || it.e.type !== 'line') return false;
    const l = it.e as LineEntity;
    const axis = Math.abs(l.p1.x - l.p2.x) <= tol || Math.abs(l.p1.y - l.p2.y) <= tol;
    return axis && inside(l.p1, band) && inside(l.p2, band);
  });
  const touchesFrame = (p: Point2D) =>
    Math.abs(p.x - frameBox.minX) <= tol || Math.abs(p.x - frameBox.maxX) <= tol || Math.abs(p.y - frameBox.minY) <= tol || Math.abs(p.y - frameBox.maxY) <= tol;
  // Title boxes drawn as one rectangle resting on the frame (often subdivided by LINEs inside).
  const cellOnFrame = (r: BBox) =>
    Math.abs(r.minX - frameBox.minX) <= tol || Math.abs(r.maxX - frameBox.maxX) <= tol || Math.abs(r.minY - frameBox.minY) <= tol;
  const bandRects = rects.filter((r) => r !== outer && r !== inner && inside({ x: r.minX, y: r.minY }, band) && inside({ x: r.maxX, y: r.maxY }, band));
  const frameBoxes = bandRects.filter(cellOnFrame);
  const onFrameBox = (p: Point2D) => frameBoxes.find((r) => r.items.some((it) => distToEntity(p, it.e) <= tol));
  // Connected groups of candidate lines; a group belongs to the title grid when it touches the frame
  // (or a title box on it) and every line end rests on the frame, a title box or another line of the
  // group (no free ends).
  const grid: FlatItem[] = [];
  const gridComps: FlatItem[][] = [];
  let boxGrids = 0;
  const touchesOther = (p: Point2D, self: FlatItem, pool: FlatItem[]) => pool.some((g) => g !== self && distToEntity(p, g.e) <= tol);
  const seen = new Set<FlatItem>();
  for (const seed of candidates) {
    if (seen.has(seed)) continue;
    const comp: FlatItem[] = [seed];
    seen.add(seed);
    for (let k = 0; k < comp.length; k++) {
      const cur = comp[k].e as LineEntity;
      for (const c of candidates) {
        if (seen.has(c)) continue;
        const l = c.e as LineEntity;
        if (distToEntity(l.p1, cur) <= tol || distToEntity(l.p2, cur) <= tol || distToEntity(cur.p1, l) <= tol || distToEntity(cur.p2, l) <= tol) {
          seen.add(c);
          comp.push(c);
        }
      }
    }
    const anchorOf = (q: Point2D) => touchesFrame(q) || onFrameBox(q) !== undefined;
    const anchored = comp.some((c) => anchorOf((c.e as LineEntity).p1) || anchorOf((c.e as LineEntity).p2));
    const noFreeEnds = comp.every((c) => {
      const l = c.e as LineEntity;
      return [l.p1, l.p2].every((q) => anchorOf(q) || touchesOther(q, c, comp));
    });
    if (anchored && noFreeEnds) {
      const boxes = new Set<Rect>();
      for (const c of comp) for (const q of [(c.e as LineEntity).p1, (c.e as LineEntity).p2]) {
        const b = onFrameBox(q);
        if (b) boxes.add(b);
      }
      const withBoxes = [...comp, ...[...boxes].flatMap((b) => b.items.filter((it) => !comp.includes(it)))];
      grid.push(...withBoxes.filter((it) => !grid.includes(it)));
      gridComps.push(withBoxes);
      if (boxes.size > 0) boxGrids += 1;
    }
  }
  // Title cells drawn as rectangles (LWPOLYLINE boxes): groups of cells in the band that touch each
  // other, at least one of them resting on the frame.
  // All band rectangles take part (a plain cell next to a subdivided title box joins it); only cells
  // not yet in the grid are added.
  const cells = bandRects;
  const cellsTouch = (a: BBox, b: BBox) => a.minX <= b.maxX + tol && b.minX <= a.maxX + tol && a.minY <= b.maxY + tol && b.minY <= a.maxY + tol;
  const cellSeen = new Set<(typeof cells)[number]>();
  let cellGrids = 0;
  for (const seed of cells) {
    if (cellSeen.has(seed)) continue;
    const comp = [seed];
    cellSeen.add(seed);
    for (let k = 0; k < comp.length; k++)
      for (const c of cells) {
        if (cellSeen.has(c) || !cellsTouch(comp[k], c)) continue;
        cellSeen.add(c);
        comp.push(c);
      }
    const its = comp.flatMap((r) => r.items).filter((it) => !grid.includes(it));
    if (comp.length >= 2 && comp.some(cellOnFrame) && its.length > 0) {
      grid.push(...its);
      gridComps.push(comp.flatMap((r) => r.items));
      cellGrids += 1;
    }
  }
  // A title grid (≥ 3 connected, frame-anchored lines with no free ends) is mandatory: a part with
  // a rectangular cut-out and a few notes (gasket, door frame, bezel) has none.
  if (grid.length < 3 && cellGrids === 0 && boxGrids === 0) return [];
  score += 2;
  // One box per title-grid component (a revision block bottom-left and a title block bottom-right
  // must not span the whole bottom edge and swallow a part in between).
  const gridBoxes = gridComps.map((c) => bboxOfPoints(c.flatMap((g) => entityPoints(g.e)))).filter((b): b is BBox => b !== null);
  // Title texts inside the title grid are mandatory: a front plate with a window and a few joined
  // lines at the bottom has no text in its "grid".
  const texts = all.filter((it) => it.e.type === 'text' || it.e.type === 'mtext');
  const titleTexts = texts.filter((t) => gridBoxes.some((b) => inside((t.e as { position: Point2D }).position, b)));
  if (titleTexts.length < 2) return [];
  // …and they must read like a title block: at least one title-block word (scale, material, drawn,
  // dato…). Panel labels such as START / STOP / RESET / STATUS never qualify, however many.
  const titleWord = /\b(scale|skala|ma[aå]lestok|massstab|maßstab|skal|material|materiale|werkstoff|dwg|drawing|tegning|tegn|zeichnung|drawn|tegnet|gezeichnet|checked|kontrol\w*|godkendt|approved|date|dato|datum|sheet|ark|blatt|title|titel|rev|revision|weight|v[æa]gt|gewicht|format|projection|projektion|tolerance|tolerancer?|toleranz|part\s*no|varenr|item|pos|qty|antal)\b/i;
  const textOf = (t: FlatItem) => String((t.e as { text?: string }).text ?? '');
  if (!titleTexts.some((t) => titleWord.test(textOf(t)))) return [];
  score += 2;
  const ratio = Math.max(W, H) / Math.min(W, H);
  if ([Math.SQRT2, 11 / 8.5, 17 / 11, 22 / 17, 34 / 22, 36 / 24].some((r) => Math.abs(ratio - r) / r < 0.02)) score += 1;
  if (score < 5) return [];
  // Rectangular text cells inside the title area are part of the title block too.
  for (const gb of gridBoxes) {
    for (const r of rects) {
      if (r === outer || r === inner) continue;
      if (r.minX >= gb.minX - tol && r.maxX <= gb.maxX + tol && r.minY >= gb.minY - tol && r.maxY <= gb.maxY + tol) removed.push(...r.items);
    }
  }
  return [...removed, ...grid];
}

/**
 * Thread/countersink LAYERS often hold the drill circle as well. A circle removed by such a layer
 * name is kept when it is the innermost of its concentric group (= the hole that must be cut).
 */
function protectHoleCircles(items: FlatItem[], ctx: ClassifyCtx, notes: string[]): void {
  /** Circle of a CIRCLE or of a closed polyline made only of arcs of one circle (a hole drawn as 2 half arcs). */
  const circ = (e: CadEntity): { c: Point2D; r: number } | null =>
    e.type === 'circle' ? { c: e.center, r: e.radius } : e.type === 'polyline' && e.closed ? polylineAsCircle(e.vertices) : null;
  const named = items.filter((it) => (it.cat === 'thread' || it.cat === 'countersink') && !it.hiddenLayer && circ(it.e) !== null);
  if (named.length === 0) return;
  const eps = exactEps(ctx.units);
  // Dashed/centre-linetype circles are markings themselves — they never count as "the hole".
  const pool = items
    .filter((it) => !it.dashed && !it.centerLt && (it.cat === null || named.includes(it)))
    .map((it) => ({ it, g: circ(it.e) }))
    .filter((x): x is { it: FlatItem; g: { c: Point2D; r: number } } => x.g !== null);
  // A drill hole exported as loose half arcs (STEP/SolidWorks DXFs) is a hole too: kept arcs of at
  // least half a turn count as the inner circle (they are joined later, after this pass).
  for (const it of items) {
    if (it.cat !== null || it.dashed || it.centerLt || it.e.type !== 'arc') continue;
    if (arcCcw(it.e).sweep >= Math.PI - 1e-6) pool.push({ it, g: { c: it.e.center, r: it.e.radius } });
  }
  let kept = 0;
  for (const it of named) {
    if (it.dashed || it.centerLt) continue; // a dashed/centre circle is a marking, never the hole
    const g = circ(it.e)!;
    // Exact comparison (never the join tolerance): an M6 thread circle 0.5 mm outside its drill hole
    // is still the outer one.
    const smaller = pool.some((o) => o.it !== it && o.g.r < g.r - eps && dist(o.g.c, g.c) <= Math.max(eps, g.r * 1e-3));
    if (!smaller) {
      it.cat = null;
      kept += 1;
    }
  }
  if (kept > 0) notes.push(`${kept} hole circle(s) on a thread/countersink layer kept (innermost circle = the hole to cut).`);
}

/** Exact-geometry epsilon (drawing units) for debris and duplicates — independent of the join tolerance. */
function exactEps(units: CadUnit): number {
  return 1e-6 / mmPerUnit(units);
}

/** Geometry heuristics on the remaining (cut-candidate) items — pass 2. */
function classifyByGeometry(items: FlatItem[], all: FlatItem[], ctx: ClassifyCtx, notes: string[], warnings: string[]): void {
  const { rules } = ctx;
  const tol = Math.max(ctx.tol, 1e-9);
  const eps = exactEps(ctx.units);
  const mm = (v: number) => v / mmPerUnit(ctx.units);
  /** "Touching" for connectivity tests: generous so near-misses count as connected = kept. */
  const touchTol = Math.max(tol * 2, mm(0.05));
  /** Reference geometry: every kept cut object, INCLUDING keep layers (they are real outlines). */
  const ref = () => items.filter((it) => it.cat === null && CUT_TYPES.has(it.e.type));
  /** Objects a heuristic may remove: never on a keep layer. */
  const removable = () => ref().filter((it) => !isItemKeep(ctx, it));
  const setGeo = (it: FlatItem, cat: LaserCategory) => {
    it.cat = cat;
    it.geo = true;
  };

  // 1. Zero-length debris (exact: a real Ø1.8 hole or a 0.7 mm chamfer is never debris).
  if (rules.tiny) {
    for (const it of ref()) {
      const e = it.e;
      if (
        (e.type === 'line' && dist(e.p1, e.p2) <= eps) ||
        ((e.type === 'circle' || e.type === 'arc') && e.radius <= eps) ||
        (e.type === 'polyline' && e.vertices.length < 2) ||
        (e.type === 'polyline' && e.vertices.every((v) => dist(v, e.vertices[0]) <= eps))
      ) {
        it.cat = 'tiny';
      }
    }
  }

  // 2. Exact duplicates (either direction; closed polylines from any start vertex; a circle drawn
  //    as arcs). Also on keep layers — removing an identical copy never changes the part. The copy
  //    that survives is the most "real" one: keep layer first, then solid, then dashed — never by
  //    file order (a hidden line listed first must not replace the solid outline edge).
  if (rules.duplicates) {
    const groups = new Map<string, FlatItem[]>();
    for (const it of ref()) {
      const key = duplicateKey(it.e, eps);
      if (!key) continue;
      const g = groups.get(key);
      if (g) g.push(it);
      else groups.set(key, [it]);
    }
    const rank = (it: FlatItem) => (isItemKeep(ctx, it) ? 0 : 2) + (it.dashed || it.centerLt ? 1 : 0);
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      let best = g[0];
      for (const it of g) if (rank(it) < rank(best)) best = it;
      for (const it of g) if (it !== best) it.cat = 'duplicates';
    }
  }

  // 3. Dashed linetypes: an edge-to-edge dashed LINE is a bend line; any other dashed object is a
  //    hidden/construction line. Without geometry rules every dashed line counts as a bend line.
  {
    const solid = ref().filter((it) => !it.dashed);
    let closedDashed = 0;
    for (const it of items) {
      if (!it.dashed || it.cat !== null || isItemKeep(ctx, it)) continue;
      // On a bend layer with the bend rule off the user keeps it: a bend line, or a question when not straight.
      if (!rules.bend && bendByName(it)) continue;
      const isLine = it.e.type === 'line';
      let bend = false;
      if (isLine && ctx.profile.useGeometry) {
        const l = it.e as LineEntity;
        const onOutline = (p: Point2D) => solid.some((s) => distToEntity(p, s.e) <= Math.max(tol * 5, mm(0.001)));
        bend = onOutline(l.p1) && onOutline(l.p2);
      } else if (isLine) bend = true; // names/linetypes only: every dashed straight line is a bend line
      if (bend) {
        // With the bend rule off a bend line stays — as a bend line on its own layer, never as a cut.
        it.bendGeo = true;
        if (rules.bend) setGeo(it, 'bend');
      } else if (rules.construction) {
        it.cat = 'construction';
      }
    }
    // A CLOSED shape drawn with a dashed or centre linetype — one entity or several pieces that
    // chain into a loop — and removed BECAUSE of that linetype may be a part drawn in the wrong
    // linetype: flag it. Named layers (CSK, TITLEBLOCK…) and custom rules are explicit and stay
    // quiet, and so does a centre-linetype circle that runs through ≥ 2 hole centres (pitch circle).
    const holeCentres = ref()
      .map((it) => (it.e.type === 'circle' ? it.e.center : it.e.type === 'polyline' && it.e.closed ? polylineAsCircle(it.e.vertices)?.c ?? null : null))
      .filter((c): c is Point2D => c !== null);
    // Distinct hole centres on the circle (the drill circle and countersink ring of one hole are one centre).
    const isPitchCircle = (e: CadEntity) => {
      if (e.type !== 'circle') return false;
      const on: Point2D[] = [];
      for (const c of holeCentres) {
        if (Math.abs(dist(c, e.center) - e.radius) > Math.max(touchTol, e.radius * 0.01)) continue;
        if (!on.some((o) => dist(o, c) <= touchTol)) on.push(c);
      }
      return on.length >= 2;
    };
    const byLinetype = items.filter(
      (it) =>
        (it.dashed || it.centerLt) &&
        (it.cat === 'construction' || it.cat === 'bend' || it.cat === 'centerline') &&
        CUT_TYPES.has(it.e.type) &&
        // Removed for another reason (frozen layer has its own warning; a named layer is explicit).
        !it.hiddenLayer &&
        !decisionLayers(it).some((n) => classifyCadName(n, false) !== null) &&
        !(!hasCutWord(it.e.layer) && it.blocks.some((n) => classifyCadName(n, true) !== null)) &&
        !(it.centerLt && !it.dashed && isPitchCircle(it.e)),
    );
    if (byLinetype.length > 0) {
      closedDashed = joinContours(byLinetype.map((it) => it.e), tol, true, eps).closed;
    }
    if (closedDashed > 0) {
      warnings.push(`${closedDashed} closed shape(s) drawn with a dashed/centre linetype were removed — check they are not parts (Exceptions → Construction / Bend / Centre lines off).`);
    }
  }

  if (!ctx.profile.useGeometry) return;

  /** Does point p rest on any other kept cut entity (= the piece is connected there)? */
  const connectedAt = (p: Point2D, self: FlatItem, pool: FlatItem[], t = touchTol) => pool.some((o) => o !== self && distToEntity(p, o.e) <= t);

  // 4. Drawing frame / title block by geometry (before the hole heuristics, so the frame never
  //    counts as the part outline).
  if (rules.titleblock) {
    for (const it of detectFrame(items, all, ctx)) setGeo(it, 'titleblock');
  }

  // Callouts: texts (and dimension overrides) that name a feature. A callout belongs to the hole
  // centre NEAREST to it (or to the hole its leader points at), so one "CSK" label never vouches for
  // a washer next door.
  // `free`: a free TEXT/MTEXT label that a classic LEADER may carry to its tip.
  const callouts: Array<{ p: Point2D; t: string; free?: boolean }> = [];
  for (const it of all) {
    const e = it.e;
    if (e.type === 'text' || e.type === 'mtext') callouts.push({ p: e.position, t: String(e.text ?? ''), free: true });
    else if (e.type === 'dimension' && e.textOverride) callouts.push({ p: e.textPos, t: e.textOverride }, { p: e.p1, t: e.textOverride });
  }
  // A free label at a classic leader's tail speaks for the feature at the leader's TIP only — its own
  // position (often right beside another hole) no longer counts. It belongs to the NEAREST tail (a
  // neighbouring label is never stolen) — and to every other tail that ends at the same spot ("2x CSK"
  // with two converging leaders). MLEADER-style leaders carry their own text for every arrow tip and
  // never take a free label.
  const base = callouts.length;
  const leaders = all.flatMap((it) => (it.e.type === 'leader' && it.e.points.length >= 2 ? [it.e] : []));
  const classic = leaders.filter((l) => !l.text?.trim());
  const tailOf = (l: (typeof leaders)[number]) => l.points[l.points.length - 1];
  const tipsOf = (l: (typeof leaders)[number]) => [l.points, ...(l.extraLeaders ?? [])].filter((pts) => pts.length > 0).map((pts) => pts[0]);
  const ledBy = new Set<number>();
  for (let i = 0; i < base; i++) {
    if (!callouts[i].free) continue;
    let bestD = Infinity;
    for (const l of classic) bestD = Math.min(bestD, dist(callouts[i].p, tailOf(l)));
    if (bestD > mm(15)) continue;
    for (const l of classic) {
      if (dist(callouts[i].p, tailOf(l)) > bestD + mm(1)) continue;
      for (const tip of tipsOf(l)) callouts.push({ p: tip, t: callouts[i].t });
    }
    ledBy.add(i);
  }
  for (const l of leaders) {
    if (!l.text?.trim()) continue;
    for (const tip of tipsOf(l)) callouts.push({ p: tip, t: l.text });
  }
  for (const i of [...ledBy].sort((a, b) => b - a)) callouts.splice(i, 1);
  const featureCentres = ref()
    .map((it) => (it.e.type === 'circle' ? it.e.center : it.e.type === 'polyline' && it.e.closed ? polylineAsCircle(it.e.vertices)?.c ?? null : null))
    .filter((c): c is Point2D => c !== null);
  const hasCallout = (re: RegExp, c: Point2D, r: number) => {
    const reach = Math.max(4 * r, mm(30));
    return callouts.some((co) => {
      if (!re.test(co.t) || dist(co.p, c) > reach) return false;
      let best = c;
      let bestD = dist(co.p, c);
      for (const fc of featureCentres) {
        const d = dist(co.p, fc);
        if (d < bestD - 1e-9) {
          best = fc;
          bestD = d;
        }
      }
      return dist(best, c) <= Math.max(tol, r * 1e-3);
    });
  };
  const threadWord = /\bM\s?\d+(?:[.,]\d+)?(?:\s*[x×]\s*\d+(?:[.,]\d+)?)?\b|\bthread|gevind|gewinde|g[äa]nga|gjenge|\bUNC\b|\bUNF\b|\bNPT\b|\bG\s?\d\/\d/i;

  // 5. Thread markings: a ¾ arc (240°–300°) concentric with a hole circle whose BOTH ends are free
  //    (nothing within 0.2 mm). A connected arc (rounded lug around a bolt hole, even with a small
  //    drawing gap) or a lone C-shaped arc stays — the latter is reported as an open contour.
  if (rules.thread) {
    let unsureThread = 0;
    const allCircles = ref().filter((it) => it.e.type === 'circle') as Array<FlatItem & { e: CircleEntity }>;
    const pool = ref();
    const freeTol = Math.max(touchTol, mm(0.2));
    for (const it of removable()) {
      if (it.e.type !== 'arc') continue;
      const a = it.e;
      const { sweep } = arcCcw(a);
      const deg = (sweep * 180) / Math.PI;
      if (deg < 240 || deg > 300) continue;
      const concentric = allCircles.some(
        (c) =>
          dist(c.e.center, a.center) <= Math.max(tol, a.radius * 1e-3) &&
          // Cosmetic thread: the ¾ arc is the major (tapped hole) or minor (bolt) diameter —
          // within ~±30 % of the drill circle. Anything further out is a real slot/slit.
          c.e.radius / a.radius > 0.75 &&
          c.e.radius / a.radius < 1.35 &&
          Math.abs(c.e.radius - a.radius) > touchTol,
      );
      if (!concentric) continue;
      const { start, end } = arcEndpoints(a);
      if (connectedAt(start, it, pool, freeTol) || connectedAt(end, it, pool, freeTol)) continue;
      setGeo(it, 'thread');
      // Without a thread callout (M8, gevind, UNC…) at THIS hole a free ¾ arc may be a flexure slit.
      if (!hasCallout(threadWord, a.center, a.radius)) unsureThread += 1;
    }
    if (unsureThread > 0) {
      warnings.push(`${unsureThread} thread arc(s) removed by geometry without a thread callout (M8, gevind…) at the hole — check in Before/After that they are not slits to cut (Exceptions → Thread markings off).`);
    }
  }

  // 6. Centre marks: lines through the centre of a FULL circle with both ends free (touching no
  //    other cut geometry, not on the circle) that either cross the whole circle or form a "+"
  //    with a perpendicular partner. Diameter edges, slot edges, D-cut chords and short interior
  //    slits all stay.
  if (rules.centerline) {
    const pool = ref();
    const centres = pool
      .filter((it) => it.e.type === 'circle' || (it.e.type === 'arc' && isFullArc(it.e)))
      .map((it) => ({ c: (it.e as CircleEntity).center, r: (it.e as CircleEntity).radius }));
    const lines = removable().filter((it) => it.e.type === 'line') as Array<FlatItem & { e: LineEntity }>;
    const through = (l: LineEntity, c: Point2D, r: number) => distToEntity(c, l) <= Math.min(r * 0.02, touchTol);
    const hit = new Set<FlatItem>();
    const single = new Set<FlatItem>();
    const partnered = new Set<FlatItem>();
    const hitByPartner = (it: FlatItem) => partnered.has(it);
    for (const { c, r } of centres) {
      // Candidates for THIS hole: short, centred, through the centre, ends free and off the circle.
      const others = pool.filter((o) => !(o.e.type === 'line' && through(o.e, c, r)));
      const cands = lines.filter((it) => {
        const l = it.e;
        const len = dist(l.p1, l.p2);
        if (len > 3.2 * r || !through(l, c, r)) return false;
        const mid = { x: (l.p1.x + l.p2.x) / 2, y: (l.p1.y + l.p2.y) / 2 };
        if (dist(mid, c) > 0.35 * Math.max(len, r)) return false;
        const onCircle = (p: Point2D) => Math.abs(dist(p, c) - r) <= touchTol;
        if (onCircle(l.p1) || onCircle(l.p2)) return false;
        // Partner lines through the same centre do not count as "connected".
        return !connectedAt(l.p1, it, others) && !connectedAt(l.p2, it, others);
      });
      for (const it of cands) {
        const l = it.e;
        const len = dist(l.p1, l.p2);
        const crosses = len > 2 * r;
        const ux = (l.p2.x - l.p1.x) / (len || 1);
        const uy = (l.p2.y - l.p1.y) / (len || 1);
        // The perpendicular partner must be a centre-mark candidate of the same hole as well — a
        // long rib/edge through the centre never turns a real slit into a "+".
        const partner = cands.some((o) => {
          if (o === it) return false;
          const ol = dist(o.e.p1, o.e.p2) || 1;
          return Math.abs(ux * (o.e.p2.x - o.e.p1.x) + uy * (o.e.p2.y - o.e.p1.y)) / ol < 0.05;
        });
        if (partner) {
          hit.add(it);
          partnered.add(it);
        } else if (crosses) {
          hit.add(it);
          single.add(it);
        }
      }
    }
    // A lone straight line across a hole (no "+") could be a slit: flag it for review.
    for (const it of single) if (hitByPartner(it)) single.delete(it);
    if (single.size > 0) {
      warnings.push(`${single.size} single line(s) across a hole removed as centre marks (no crossing partner) — check they are not slits (Exceptions → Centre lines off).`);
    }
    for (const it of hit) setGeo(it, 'centerline');
  }

  // 7. Countersink: exactly two concentric full circles (hole + ring) where the ring is fastener
  //    sized (≤ Ø60 mm), sits in the material of a VERIFIED closed outer contour (even nesting
  //    depth) and nothing else lives in the ring. The hole is kept; an outermost contour is never
  //    removed. When the enclosing outline holds nothing but such rings — or other complete parts —
  //    it may be a sheet with washers rather than a part: those rings are flagged for review.
  if (rules.countersink) {
    const pool = ref();
    const allCircles = pool.filter((it) => it.e.type === 'circle') as Array<FlatItem & { e: CircleEntity }>;
    const prelim = joinContours(pool.map((it) => it.e), tol, true).entities;
    // Verified closed outlines only — plus outlines with a tiny drawing gap (≤ 1 mm, reported as an
    // open contour anyway). An open U-shape never counts as material.
    const nearlyClosed = (e: CadEntity) =>
      e.type === 'polyline' && e.vertices.length >= 3 && dist(e.vertices[0], e.vertices[e.vertices.length - 1]) <= mm(1);
    const outlines = prelim
      .map((e) => ({
        e,
        poly: isClosedEntity(e, tol) ? closedOutline(e) : nearlyClosed(e) ? closedOutline({ ...(e as PolylineEntity), closed: true }) : null,
      }))
      .filter((o): o is { e: CadEntity; poly: Point2D[] } => o.poly !== null)
      .map((o) => ({ ...o, area: polygonArea(o.poly), bb: bboxOfPoints(o.poly)!, depth: -1 }));
    const containsPt = (o: (typeof outlines)[number], p: Point2D) =>
      p.x >= o.bb.minX && p.x <= o.bb.maxX && p.y >= o.bb.minY && p.y <= o.bb.maxY && polygonContains(o.poly, p);
    const depthOf = (o: (typeof outlines)[number]) => {
      if (o.depth < 0) o.depth = outlines.filter((q) => q !== o && q.area > o.area && containsPt(q, o.poly[0])).length;
      return o.depth;
    };
    const maxR = mm(30);
    const sameCentre = (a: CircleEntity, b: CircleEntity) => dist(a.center, b.center) <= Math.max(tol, Math.min(a.radius, b.radius) * 1e-3);
    const found: Array<{ outer: FlatItem; enclosing: (typeof outlines)[number]; group: FlatItem[] }> = [];
    const done = new Set<FlatItem>();
    for (const inner of [...allCircles].sort((a, b) => a.e.radius - b.e.radius)) {
      if (done.has(inner)) continue;
      const group = allCircles.filter((o) => sameCentre(o.e, inner.e));
      for (const g of group) done.add(g);
      if (group.length !== 2) continue;
      const outer = group.find((g) => g !== inner)!;
      if (isItemKeep(ctx, outer) || outer.e.radius > maxR) continue;
      const ratio = outer.e.radius / inner.e.radius;
      if (ratio < 1.15 || ratio > 3.2) continue;
      const outerArea = Math.PI * outer.e.radius * outer.e.radius;
      const enclosing = outlines
        .filter((o) => o.e !== outer.e && o.e !== inner.e && o.area > outerArea * 1.05 && containsPt(o, outer.e.center) && distToEntity(outer.e.center, o.e) > outer.e.radius)
        .sort((a, b) => a.area - b.area)[0];
      if (!enclosing || depthOf(enclosing) % 2 !== 0) continue;
      const crowd = pool.some(
        (o) => !(group as FlatItem[]).includes(o) && entityPoints(o.e).some((p) => {
          const d = dist(p, inner.e.center);
          return d > inner.e.radius + tol && d < outer.e.radius - tol;
        }),
      );
      if (crowd) continue;
      found.push({ outer, enclosing, group });
    }
    // Two concentric circles are geometrically identical to a washer cut from a sheet. A ring is
    // only "confident" when the drawing itself says countersink next to it (a CSK / ⌵ / 90° callout
    // within reach); every other geometry-only removal flags the file for review. Named CSK layers
    // never get here.
    const cskWord = /\b(csk|c['’]?sink|countersinks?|countersunk|undersænk\w*|undersaenk\w*|forsænk\w*|forsaenk\w*|senkung|senk|försänk\w*)\b|⌵|(?:Ø|ø|%%c)\s*\d+(?:[.,]\d+)?\s*[x×]\s*(?:82|90|100|120)\s*°/i;
    let unsure = 0;
    for (const f of found) {
      setGeo(f.outer, 'countersink');
      const oc = f.outer.e as CircleEntity;
      // The callout must belong to THIS hole (nearest hole centre), not to a countersink next door.
      if (!hasCallout(cskWord, oc.center, oc.radius)) unsure += 1;
    }
    if (unsure > 0) {
      warnings.push(`${unsure} countersink ring(s) removed by geometry without a CSK callout nearby — check in Before/After that they are not washers or rings to cut (Exceptions → Countersink off).`);
    }
  }

  // Safety net: a piece removed by a geometry heuristic that is chained end-to-end into kept cut
  // geometry on BOTH ends is part of a real contour — restore it.
  const keptPool = ref();
  let restored = 0;
  for (const it of items) {
    if (!it.geo || (it.cat !== 'thread' && it.cat !== 'centerline')) continue;
    const ends = openEndpoints(it.e);
    if (ends.length !== 2) continue;
    const endTouches = (p: Point2D) => keptPool.some((k) => openEndpoints(k.e).some((q) => dist(p, q) <= touchTol));
    if (endTouches(ends[0]) && endTouches(ends[1])) {
      it.cat = null;
      it.geo = false;
      restored += 1;
    }
  }
  if (restored > 0) notes.push(`${restored} piece(s) looked like markings but are part of a closed cut contour — kept.`);
}

/** Centre, radius, CCW start angle and sweep of a bulge segment (null = straight). */
function bulgeArcGeom(p1: Point2D, p2: Point2D, bulge: number): { c: Point2D; r: number; s: number; sweep: number } | null {
  const chord = dist(p1, p2);
  if (!bulge || chord < 1e-12) return null;
  const theta = 4 * Math.atan(bulge);
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const dx = (p2.x - p1.x) / chord;
  const dy = (p2.y - p1.y) / chord;
  const apothem = (chord / 2) * ((1 - bulge * bulge) / (2 * bulge));
  const c = { x: mid.x - dy * apothem, y: mid.y + dx * apothem };
  const a0 = Math.atan2(p1.y - c.y, p1.x - c.x);
  return theta > 0 ? { c, r, s: a0, sweep: theta } : { c, r, s: a0 + theta, sweep: -theta };
}

/** A closed polyline whose segments are all arcs of one circle, going round once → that circle. */
function polylineAsCircle(v: readonly PolylineVertex[]): { c: Point2D; r: number } | null {
  if (v.length < 2) return null;
  let c0: Point2D | null = null;
  let r0 = 0;
  let total = 0;
  let sign = 0;
  for (let i = 0; i < v.length; i++) {
    const bl = v[i].bulge ?? 0;
    const g = bulgeArcGeom(v[i], v[(i + 1) % v.length], bl);
    if (!g) return null;
    const sg = Math.sign(bl);
    if (sign === 0) sign = sg;
    else if (sg !== sign) return null;
    if (!c0) {
      c0 = g.c;
      r0 = g.r;
    } else if (dist(g.c, c0) > Math.max(1e-9, r0 * 1e-9) * 1e3 || Math.abs(g.r - r0) > Math.max(1e-9, r0 * 1e-9) * 1e3) return null;
    total += g.sweep;
  }
  return c0 && Math.abs(total - TWO_PI) < 1e-6 ? { c: c0, r: r0 } : null;
}

/** Canonical key for exact-duplicate detection (null = not compared). */
function duplicateKey(e: CadEntity, eps: number): string | null {
  const q = (n: number) => Math.round(n / Math.max(eps, 1e-12));
  const pt = (p: Point2D) => `${q(p.x)},${q(p.y)}`;
  if (e.type === 'line') {
    const a = pt(e.p1);
    const b = pt(e.p2);
    return `L${a < b ? a + '|' + b : b + '|' + a}`;
  }
  if (e.type === 'circle') return `C${pt(e.center)},${q(e.radius)}`;
  if (e.type === 'arc') {
    const { start, end } = arcEndpoints(e);
    const { sweep } = arcCcw(e);
    if (isFullArcSweep(sweep, e.radius)) return `C${pt(e.center)},${q(e.radius)}`;
    return `A${pt(e.center)},${q(e.radius)},${pt(start)},${pt(end)}`;
  }
  if (e.type === 'polyline') {
    const v = e.vertices;
    if (v.length < 2) return null;
    const b = (x: number) => Math.round(x * 1e6);
    if (!e.closed) {
      const fwd = v.map((p) => `${pt(p)}~${b(p.bulge ?? 0)}`).join(';');
      const rev = [...v].reverse().map((p, i, arr) => `${pt(p)}~${b(-(arr[i + 1]?.bulge ?? 0))}`).join(';');
      return `Po${fwd < rev ? fwd : rev}`;
    }
    // A closed polyline made only of arcs of one circle (2 half circles, 4 quarters…) is the same
    // cut as a CIRCLE.
    const circ = polylineAsCircle(v);
    if (circ) return `C${pt(circ.c)},${q(circ.r)}`;
    // Closed: canonical over both directions, starting at the smallest vertex (linear-ish: only the
    // starts at that vertex are tried — no n² rotation strings for big contours).
    const n = v.length;
    const pts = v.map(pt);
    let minPt = pts[0];
    for (const p of pts) if (p < minPt) minPt = p;
    let best: string | null = null;
    for (let s0 = 0; s0 < n; s0++) {
      if (pts[s0] !== minPt) continue;
      const fwd: string[] = [];
      const rev: string[] = [];
      for (let k = 0; k < n; k++) {
        const i = (s0 + k) % n;
        fwd.push(`${pts[i]}~${b(v[i].bulge ?? 0)}`);
        const j = (s0 - k + n) % n;
        const prev = (j - 1 + n) % n;
        rev.push(`${pts[j]}~${b(-(v[prev].bulge ?? 0))}`);
      }
      for (const cand of [fwd.join(';'), rev.join(';')]) if (best === null || cand < best) best = cand;
    }
    return `Pc${best}`;
  }
  if (e.type === 'ellipse') {
    // Canonical: major ≥ minor, rotation of the major axis mod π (full) — partial ellipses add
    // their (always counter-clockwise) start and end points.
    const swap = e.ry > e.rx;
    const major = swap ? e.ry : e.rx;
    const minor = swap ? e.rx : e.ry;
    let rot = (e.rotation ?? 0) + (swap ? Math.PI / 2 : 0);
    rot = ((rot % Math.PI) + Math.PI) % Math.PI;
    const rq = Math.round(rot * 1e6) % Math.round(Math.PI * 1e6);
    if (Math.abs(major - minor) <= eps) {
      if (isClosedEntity(e, eps)) return `C${pt(e.center)},${q(major)}`;
    }
    const head = `E${pt(e.center)},${q(major)},${q(minor)},${Math.abs(major - minor) <= eps ? 0 : rq}`;
    if (isClosedEntity(e, eps)) return head;
    const ends = openEndpoints(e);
    return ends.length === 2 ? `${head},${pt(ends[0])},${pt(ends[1])}` : null;
  }
  if (e.type === 'spline') {
    const p = e.points;
    if (p.length < 2) return null;
    // Same points, degree, knots (normalised to 0…1) and weights = same curve. Reversed: points and
    // weights reversed, knots mirrored (k → 1 − k, reversed).
    const w = (e as { weights?: number[] }).weights;
    const k = e.knots;
    const kq = (x: number) => Math.round(x * 1e9);
    let kn: number[] | null = null;
    if (k && k.length > 1) {
      const k0 = k[0];
      const span = k[k.length - 1] - k0 || 1;
      kn = k.map((x) => (x - k0) / span);
    }
    const sig = (pts: Point2D[], ws: number[] | undefined, ks: number[] | null) =>
      `${e.mode ?? 'fit'}${e.degree ?? 3}:${pts.map(pt).join(';')}|${ws ? ws.map((x) => kq(x)).join(',') : ''}|${ks ? ks.map(kq).join(',') : ''}`;
    const fwd = sig(p, w, kn);
    const rev = sig([...p].reverse(), w ? [...w].reverse() : undefined, kn ? kn.map((x) => 1 - x).reverse() : null);
    return `S${e.closed ? 'c' : 'o'}${fwd < rev ? fwd : rev}`;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Contour joining
// ---------------------------------------------------------------------------------------------

type Piece =
  | { kind: 'line'; a: Point2D; b: Point2D; src: CadEntity }
  | { kind: 'arc'; a: Point2D; b: Point2D; bulge: number; sweep: number; src: CadEntity }
  | { kind: 'poly'; a: Point2D; b: Point2D; verts: PolylineVertex[]; src: CadEntity }
  /** Open ellipse/spline: part of the contour graph, never merged into a polyline. */
  | { kind: 'curve'; a: Point2D; b: Point2D; src: CadEntity };

function toPiece(e: CadEntity): Piece | null {
  if (e.type === 'line') return { kind: 'line', a: e.p1, b: e.p2, src: e };
  if (e.type === 'arc') {
    const { sweep } = arcCcw(e);
    if (isFullArcSweep(sweep, e.radius)) return null;
    const { start, end } = arcEndpoints(e);
    return { kind: 'arc', a: start, b: end, bulge: Math.tan(sweep / 4), sweep, src: e };
  }
  if (e.type === 'polyline' && !e.closed && e.vertices.length >= 2) {
    const v = e.vertices;
    return { kind: 'poly', a: { x: v[0].x, y: v[0].y }, b: { x: v[v.length - 1].x, y: v[v.length - 1].y }, verts: v, src: e };
  }
  if ((e.type === 'ellipse' || e.type === 'spline') && !isClosedEntity(e, 1e-12)) {
    const ends = openEndpoints(e);
    if (ends.length === 2 && ends[0] && ends[1]) return { kind: 'curve', a: ends[0], b: ends[1], src: e };
  }
  return null;
}

/** Vertices for a piece traversed forward or reversed (last vertex excluded — it starts the next piece). */
function pieceVertices(p: Piece, reversed: boolean): PolylineVertex[] {
  if (p.kind === 'line' || p.kind === 'curve') return [reversed ? { x: p.b.x, y: p.b.y, bulge: 0 } : { x: p.a.x, y: p.a.y, bulge: 0 }];
  if (p.kind === 'arc') return [reversed ? { x: p.b.x, y: p.b.y, bulge: -p.bulge } : { x: p.a.x, y: p.a.y, bulge: p.bulge }];
  const v = p.verts;
  if (!reversed) return v.slice(0, -1).map((q) => ({ x: q.x, y: q.y, bulge: q.bulge ?? 0 }));
  const out: PolylineVertex[] = [];
  for (let k = v.length - 1; k >= 1; k--) out.push({ x: v[k].x, y: v[k].y, bulge: -(v[k - 1].bulge ?? 0) });
  return out;
}

interface JoinOutcome {
  entities: CadEntity[];
  closed: number;
  open: number;
  openEnds: Point2D[];
  joinedSegments: number;
  maxGap: number;
  nanoJoins: number;
  /** Open chains whose BOTH ends sit on T/X junctions (shared edges, stray lines across a part). */
  junctionPaths: number;
  /** Input entities replaced in `entities` (merged into a chain or normalised to closed). */
  consumed: CadEntity[];
  /** Entities created here (joined / normalised polylines). */
  created: CadEntity[];
  /** Output entities (in `entities`) that make up the open contours. */
  openEntities: CadEntity[];
}

/** A sweep within 1e-6 rad of a full turn is a full ellipse — the same threshold as the DXF parser,
 * the writer and the curve sampler (7-digit exporters write 6.283185). */
const ELLIPSE_FULL_EPS = 1e-6;

/** Counter-clockwise parametric sweep of an ellipse (2π when full; a wrapped 3.0 → 2.99 rad arc is ≈ 2π − 0.01). */
function ellipseSweep(e: EllipseEntity): number {
  if (e.startAngle === undefined || e.endAngle === undefined) return TWO_PI;
  const raw = e.endAngle - e.startAngle;
  if (Math.abs(raw) >= TWO_PI - 1e-12) return TWO_PI;
  return ((raw % TWO_PI) + TWO_PI) % TWO_PI;
}

/** Where the cut really starts and ends: the evaluated curve, not the first/last control vertex. */
function splineEnds(e: SplineEntity): Point2D[] {
  if (e.points.length < 2) return [];
  const pts = getCachedSplinePoints(e, 8);
  return pts.length >= 2 ? [pts[0], pts[pts.length - 1]] : [e.points[0], e.points[e.points.length - 1]];
}

function isClosedEntity(e: CadEntity, tol: number): boolean {
  if (e.type === 'circle') return true;
  if (e.type === 'arc') return isFullArc(e);
  if (e.type === 'polyline') return e.closed || (e.vertices.length > 2 && dist(e.vertices[0], e.vertices[e.vertices.length - 1]) <= tol);
  // Same threshold as the DXF writer: only a true full turn is closed; a near-full ellipse with a
  // physical gap is an open curve (joined by the graph, or reported open).
  if (e.type === 'ellipse') return ellipseSweep(e) >= TWO_PI - ELLIPSE_FULL_EPS;
  if (e.type === 'spline') {
    if (e.closed) return true;
    const ends = splineEnds(e);
    return e.points.length > 2 && ends.length === 2 && dist(ends[0], ends[1]) <= tol;
  }
  return false;
}

function openEndpoints(e: CadEntity): Point2D[] {
  if (e.type === 'line') return [e.p1, e.p2];
  if (e.type === 'arc') {
    const { start, end } = arcEndpoints(e);
    return [start, end];
  }
  if (e.type === 'polyline') return [e.vertices[0], e.vertices[e.vertices.length - 1]];
  if (e.type === 'spline') return splineEnds(e);
  if (e.type === 'ellipse') {
    const pts = getCachedEllipsePoints(e, 16);
    return [pts[0], pts[pts.length - 1]];
  }
  return [];
}

/**
 * Join loose segments into polylines — deterministic, independent of the source order, and it never
 * moves or bends kept geometry:
 *
 * 1. Endpoints that coincide exactly (within `eps`) share a node.
 * 2. Only with `doJoin`: a FREE end (node of degree 1) is joined to another free end within `tol`
 *    only when each is the other's single candidate. Ambiguous gaps stay open (reported), a free end
 *    is never pulled onto a junction. A piece may close onto itself only when it is a nearly full arc
 *    or a polyline with a real area — never a straight line or a short open stroke.
 * 3. Chains run through degree-2 nodes; junctions (shared edges, T-joints) end chains without being
 *    "open". A chain that returns to its start node is closed.
 * 4. A gap that is closed becomes a short straight BRIDGE segment: both original endpoints (and every
 *    arc radius) stay exactly where they were.
 *
 * Open ellipses/splines take part in the graph (a loop through them counts as closed) but are never
 * merged. With `doJoin` off nothing is merged or rewritten: exact loops are only COUNTED as closed.
 */
function joinContours(entities: CadEntity[], tol: number, doJoin: boolean, eps = 1e-9): JoinOutcome {
  const out: CadEntity[] = [];
  const pieces: Piece[] = [];
  const consumed: CadEntity[] = [];
  const created: CadEntity[] = [];
  const exact = Math.max(eps, 1e-12);
  let closed = 0;
  let maxGap = 0;
  /** Sub-micron (≤ 1e-4 mm) mismatches joined without a bridge segment. */
  let nanoJoins = 0;
  let junctionPaths = 0;
  const nonDegenerate = (verts: readonly PolylineVertex[]) => verts.length >= 3 || (verts.length === 2 && verts.some((q) => q.bulge));
  for (const e of entities) {
    if (isClosedEntity(e, exact) && !(e.type === 'polyline' && !e.closed)) {
      out.push(e);
      closed += 1;
      continue;
    }
    if (e.type === 'polyline' && !e.closed && e.vertices.length > 2) {
      // Open polyline whose last vertex returns EXACTLY to the first (anything else is a gap and goes
      // through the same unambiguous-pair test as every other gap).
      const v = e.vertices;
      if (dist(v[0], v[v.length - 1]) <= exact && nonDegenerate(v.slice(0, -1))) {
        closed += 1;
        if (doJoin) {
          const norm = { ...e, id: createId(), vertices: v.slice(0, -1), closed: true } as PolylineEntity;
          out.push(norm);
          consumed.push(e);
          created.push(norm);
        } else out.push(e); // counted as closed, written untouched
        continue;
      }
    }
    const p = toPiece(e);
    // Zero-length pieces (debris rule off) are kept as they are and never count as contours.
    if (p && (dist(p.a, p.b) > exact || p.kind === 'arc' || p.kind === 'poly' || p.kind === 'curve')) pieces.push(p);
    else out.push(e);
  }

  // 1. Exact nodes.
  const cell = Math.max(exact * 4, 1e-9);
  const nodePos: Point2D[] = [];
  const grid = new Map<string, number[]>();
  const nodeFor = (pt: Point2D): number => {
    const cx = Math.floor(pt.x / cell);
    const cy = Math.floor(pt.y / cell);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        for (const id of grid.get(`${cx + dx},${cy + dy}`) ?? []) if (dist(pt, nodePos[id]) <= exact) return id;
      }
    nodePos.push(pt);
    const id = nodePos.length - 1;
    const k = `${cx},${cy}`;
    const arr = grid.get(k);
    if (arr) arr.push(id);
    else grid.set(k, [id]);
    return id;
  };
  const nodeOf = pieces.map((p) => ({ a: nodeFor(p.a), b: nodeFor(p.b) }));
  const parent = nodePos.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const degree = new Array<number>(nodePos.length).fill(0);
  nodeOf.forEach(({ a, b }) => {
    degree[a] += 1;
    degree[b] += 1;
  });

  /** May this piece close onto itself (its two free ends paired)? */
  const canSelfClose = (p: Piece): boolean => {
    if (p.kind === 'arc') return p.sweep >= TWO_PI - 0.1; // a hole drawn as a 354°+ arc
    if (p.kind === 'poly') return p.verts.length >= 4 || (p.verts.length === 3 && p.verts.some((q) => q.bulge));
    // A near-full ellipse (e.g. 359.9°) may close onto itself with a bridge.
    if (p.kind === 'curve' && p.src.type === 'ellipse') return ellipseSweep(p.src) >= TWO_PI - 0.1;
    return false;
  };

  // 2. Unambiguous gap pairs between free ends.
  if (doJoin && tol > exact) {
    const free: number[] = [];
    for (let n = 0; n < nodePos.length; n++) if (degree[n] === 1) free.push(n);
    const owner = new Map<number, number>();
    nodeOf.forEach(({ a, b }, idx) => {
      if (degree[a] === 1) owner.set(a, idx);
      if (degree[b] === 1) owner.set(b, idx);
    });
    const fcell = Math.max(tol * 2, 1e-9);
    // Candidates: every OTHER endpoint within tol counts (free or not) — a competing continuation
    // makes the gap ambiguous. Only free↔free pairs are ever joined.
    const allCell = new Map<string, number[]>();
    for (let n = 0; n < nodePos.length; n++) {
      const k = `${Math.floor(nodePos[n].x / fcell)},${Math.floor(nodePos[n].y / fcell)}`;
      const arr = allCell.get(k);
      if (arr) arr.push(n);
      else allCell.set(k, [n]);
    }
    const cands = new Map<number, number[]>();
    for (const n of free) {
      const p = nodePos[n];
      const cx = Math.floor(p.x / fcell);
      const cy = Math.floor(p.y / fcell);
      const list: number[] = [];
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (const m of allCell.get(`${cx + dx},${cy + dy}`) ?? []) {
            if (m === n || dist(p, nodePos[m]) > tol) continue;
            const own = owner.get(n)!;
            // The other end of the same piece only counts when the piece may close onto itself.
            if (owner.get(m) === own && degree[m] === 1 && !canSelfClose(pieces[own])) continue;
            list.push(m);
          }
      cands.set(n, list);
    }
    for (const n of free) {
      const c = cands.get(n)!;
      if (c.length !== 1 || n > c[0]) continue;
      const m = c[0];
      if (degree[m] !== 1) continue;
      const back = cands.get(m)!;
      if (back.length !== 1 || back[0] !== n) continue;
      parent[find(m)] = find(n);
    }
  }
  const ends = new Map<number, Array<{ idx: number; end: 'a' | 'b' }>>();
  const nodeA: number[] = [];
  const nodeB: number[] = [];
  nodeOf.forEach(({ a, b }, idx) => {
    const ra = find(a);
    const rb = find(b);
    nodeA.push(ra);
    nodeB.push(rb);
    (ends.get(ra) ?? ends.set(ra, []).get(ra)!).push({ idx, end: 'a' });
    (ends.get(rb) ?? ends.set(rb, []).get(rb)!).push({ idx, end: 'b' });
  });
  const deg = (n: number) => ends.get(n)?.length ?? 0;

  let open = 0;
  let joinedSegments = 0;
  const openEnds: Point2D[] = [];
  const used = new Uint8Array(pieces.length);
  const startOf = (c: { p: Piece; rev: boolean }) => (c.rev ? c.p.b : c.p.a);
  const endOf = (c: { p: Piece; rev: boolean }) => (c.rev ? c.p.a : c.p.b);

  const keepSources = (chain: Array<{ p: Piece; rev: boolean }>) => {
    for (const c of chain) out.push(c.p.src);
  };
  const openEntities: CadEntity[] = [];
  /** Emit one chain and remember which output objects belong to it when it stays open. */
  const emit = (chain: Array<{ p: Piece; rev: boolean }>, startNode: number, endNode: number, isClosed: boolean) => {
    const openBefore = open;
    const outBefore = out.length;
    emitChain(chain, startNode, endNode, isClosed);
    if (open > openBefore) openEntities.push(...out.slice(outBefore));
  };
  const emitChain = (chain: Array<{ p: Piece; rev: boolean }>, startNode: number, endNode: number, isClosed: boolean) => {
    const start = startOf(chain[0]);
    const tail = endOf(chain[chain.length - 1]);
    if (!isClosed) {
      // Only free ends make a contour "open"; ends on a junction are connected cut paths.
      const freeStart = deg(startNode) === 1;
      const freeEnd = deg(endNode) === 1;
      if (freeStart) openEnds.push(start);
      if (freeEnd) openEnds.push(tail);
      if (freeStart || freeEnd) open += 1;
      // Both ends on junctions: connected, yet not a simple closed contour — reported separately so
      // a drawing of only T/X-joined paths never reads "0 closed / 0 open" without a word.
      else if (deg(startNode) >= 3 && deg(endNode) >= 3) junctionPaths += 1;
    }
    // Vertices with explicit bridges wherever consecutive pieces do not meet. Sub-micron mismatches
    // (rounded arc angles) get no bridge vertex: the next piece simply starts there — a shift far
    // below any machine resolution, and no near-zero segments for CAM corner detection.
    const nano = exact * 100; // 1e-4 mm
    const verts: PolylineVertex[] = [];
    const bridges: Array<[Point2D, Point2D]> = [];
    let bridged = 0;
    for (let i = 0; i < chain.length; i++) {
      verts.push(...pieceVertices(chain[i].p, chain[i].rev));
      const next = i + 1 < chain.length ? chain[i + 1] : isClosed ? chain[0] : null;
      const e = endOf(chain[i]);
      if (next && dist(e, startOf(next)) > exact) {
        // (A lone self-closing piece always gets its bridge — it needs ≥ 2 vertices.)
        if (dist(e, startOf(next)) > nano || chain.length === 1) {
          bridges.push([e, startOf(next)]);
          verts.push({ x: e.x, y: e.y, bulge: 0 });
        } else nanoJoins += 1;
        bridged = Math.max(bridged, dist(e, startOf(next)));
      }
    }
    if (!isClosed) verts.push({ x: tail.x, y: tail.y, bulge: 0 });
    // A curve piece (ellipse/spline) is never straight, so a loop containing one always encloses area.
    if (isClosed && !nonDegenerate(verts) && !chain.some((c) => c.p.kind === 'curve')) {
      // Back-and-forth pieces: keep them as they are (the overlap check reports doubled lines).
      keepSources(chain);
      open += 1;
      openEnds.push(start, tail);
      return;
    }
    if (isClosed) closed += 1;
    // Ellipses/splines stay native; without Join nothing is rewritten; a lone open piece stays as is.
    if (chain.some((c) => c.p.kind === 'curve')) {
      // Ellipses/splines stay native. Gaps the graph closed get explicit straight bridge LINEs, so the
      // written file really is closed where the report says "closed".
      keepSources(chain);
      if (!doJoin) return; // Join off: nothing is added (gaps this small were merged exactly)
      // Curves need no vertices, so even a lone self-closing ellipse gets no sub-micron bridge LINE.
      for (const [a, b] of bridges) {
        if (dist(a, b) <= nano) {
          nanoJoins += 1;
          continue;
        }
        const src = chain[0].p.src;
        const ln = { id: createId(), type: 'line', layer: src.layer, color: src.color, linetype: src.linetype, lineweight: src.lineweight, ltscale: src.ltscale, p1: { x: a.x, y: a.y }, p2: { x: b.x, y: b.y } } as CadEntity;
        out.push(ln);
        created.push(ln);
      }
      maxGap = Math.max(maxGap, bridged);
      return;
    }
    if (!doJoin || (chain.length === 1 && !isClosed) || (chain.length === 1 && chain[0].p.kind === 'line')) {
      keepSources(chain);
      return;
    }
    maxGap = Math.max(maxGap, bridged);
    joinedSegments += chain.length;
    const src = chain[0].p.src;
    for (const c of chain) consumed.push(c.p.src);
    const joinedPoly = {
      id: createId(),
      type: 'polyline',
      layer: src.layer,
      color: src.color,
      linetype: src.linetype,
      lineweight: src.lineweight,
      ltscale: src.ltscale,
      vertices: verts,
      closed: isClosed,
    } as PolylineEntity;
    out.push(joinedPoly);
    created.push(joinedPoly);
  };

  /** Walk from piece `idx` (reversed or not) until a node of degree ≠ 2 or back at `startNode`. */
  const walk = (idx: number, rev: boolean, startNode: number) => {
    const chain: Array<{ p: Piece; rev: boolean }> = [{ p: pieces[idx], rev }];
    used[idx] = 1;
    let node = rev ? nodeA[idx] : nodeB[idx];
    while (node !== startNode && deg(node) === 2) {
      const next = ends.get(node)!.find((en) => !used[en.idx]);
      if (!next) break;
      used[next.idx] = 1;
      const r = next.end === 'b';
      chain.push({ p: pieces[next.idx], rev: r });
      node = r ? nodeA[next.idx] : nodeB[next.idx];
    }
    return { chain, endNode: node };
  };
  const nodeIds = [...ends.keys()].sort((x, y) => x - y);
  for (const n of nodeIds) {
    if (deg(n) === 2) continue;
    for (const en of ends.get(n)!) {
      if (used[en.idx]) continue;
      const { chain, endNode } = walk(en.idx, en.end === 'b', n);
      emit(chain, n, endNode, endNode === n);
    }
  }
  for (let i = 0; i < pieces.length; i++) {
    if (used[i]) continue;
    const startNode = nodeA[i];
    const { chain, endNode } = walk(i, false, startNode);
    emit(chain, startNode, endNode, endNode === startNode);
  }
  return { entities: out, closed, open, openEnds, joinedSegments: doJoin ? joinedSegments : 0, maxGap, nanoJoins: doJoin ? nanoJoins : 0, junctionPaths, consumed, created, openEntities };
}

/**
 * Collinear partially overlapping straight segments — loose lines AND straight polyline segments
 * (so overlaps are still found after joining). Exact duplicates are handled separately.
 */
function countOverlaps(entities: CadEntity[], tol: number): { count: number; entities: CadEntity[] } {
  const groups = new Map<string, Array<[number, number, CadEntity]>>();
  const segs: Array<[Point2D, Point2D, CadEntity]> = [];
  /** Objects taking part in an overlap (both sides), in first-seen order. */
  const involved = new Set<CadEntity>();
  for (const e of entities) {
    if (e.type === 'line') segs.push([e.p1, e.p2, e]);
    else if (e.type === 'polyline') {
      const v = e.vertices;
      const n = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < n; i++) if (!v[i].bulge) segs.push([v[i], v[(i + 1) % v.length], e]);
    }
  }
  for (const [p1, p2, ent] of segs) {
    const e = { p1, p2 };
    const dx = e.p2.x - e.p1.x;
    const dy = e.p2.y - e.p1.y;
    const L = Math.hypot(dx, dy);
    if (L <= tol) continue;
    let ux = dx / L;
    let uy = dy / L;
    if (ux < -1e-12 || (Math.abs(ux) <= 1e-12 && uy < 0)) {
      ux = -ux;
      uy = -uy;
    }
    const off = -uy * e.p1.x + ux * e.p1.y;
    const k = `${Math.round(Math.atan2(uy, ux) * 1e6)}|${Math.round(off / Math.max(tol, 1e-6))}`;
    const t1 = ux * e.p1.x + uy * e.p1.y;
    const t2 = ux * e.p2.x + uy * e.p2.y;
    const arr = groups.get(k) ?? [];
    arr.push([Math.min(t1, t2), Math.max(t1, t2), ent]);
    groups.set(k, arr);
  }
  let overlaps = 0;
  for (const arr of groups.values()) {
    if (arr.length < 2) continue;
    arr.sort((a, b) => a[0] - b[0]);
    let end = arr[0][1];
    let endOwner = arr[0][2];
    for (let i = 1; i < arr.length; i++) {
      if (arr[i][0] < end - tol) {
        overlaps += 1;
        involved.add(endOwner);
        involved.add(arr[i][2]);
      }
      if (arr[i][1] > end) {
        end = arr[i][1];
        endOwner = arr[i][2];
      }
    }
  }
  // Curved spans on the same circle (circle vs. arcs vs. bulge segments): coincident arcs are cut twice.
  const t = Math.max(tol, 1e-6);
  const arcs = new Map<string, { r: number; list: Array<{ s: number; sweep: number; e: CadEntity }> }>();
  const addSpan = (k: string, r: number, st: number, sweep: number, e: CadEntity) => {
    const g = arcs.get(k) ?? { r, list: [] };
    g.list.push({ s: ((st % TWO_PI) + TWO_PI) % TWO_PI, sweep: Math.min(sweep, TWO_PI), e });
    arcs.set(k, g);
  };
  const addArc = (c: Point2D, r: number, st: number, sweep: number, e: CadEntity) => {
    if (r <= t) return;
    addSpan(`${Math.round(c.x / t)},${Math.round(c.y / t)},${Math.round(r / t)}`, r, st, sweep, e);
  };
  /** Ellipse spans in a canonical frame (major ≥ minor, axis angle in [0, π)) — parameters shifted to match. */
  const addEllipse = (e: EllipseEntity) => {
    const swap = e.ry > e.rx;
    const major = swap ? e.ry : e.rx;
    const minor = swap ? e.rx : e.ry;
    if (major <= t) return;
    const sweep = ellipseSweep(e);
    let rot = (e.rotation ?? 0) + (swap ? Math.PI / 2 : 0);
    let shift = swap ? -Math.PI / 2 : 0;
    rot = ((rot % TWO_PI) + TWO_PI) % TWO_PI;
    // A rotation a hair below 2π is the same frame as 0 (a full turn changes nothing).
    if (rot >= TWO_PI - 1e-9) rot = 0;
    if (rot >= Math.PI - 1e-9) {
      rot -= Math.PI;
      shift += Math.PI;
    }
    const st = (e.startAngle ?? 0) + shift;
    if (Math.abs(major - minor) <= t) {
      addArc(e.center, major, st + rot, sweep, e); // a circle drawn as an ellipse
      return;
    }
    addSpan(`E${Math.round(e.center.x / t)},${Math.round(e.center.y / t)},${Math.round(major / t)},${Math.round(minor / t)},${Math.round(rot * 1e6)}`, major, st, sweep, e);
  };
  for (const e of entities) {
    if (e.type === 'circle') addArc(e.center, e.radius, 0, TWO_PI, e);
    else if (e.type === 'ellipse') addEllipse(e);
    else if (e.type === 'arc') {
      const { s: st, sweep } = arcCcw(e);
      addArc(e.center, e.radius, st, sweep, e);
    } else if (e.type === 'polyline') {
      const v = e.vertices;
      const n = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < n; i++) {
        const g = v[i].bulge ? bulgeArcGeom(v[i], v[(i + 1) % v.length], v[i].bulge!) : null;
        if (g) addArc(g.c, g.r, g.s, g.sweep, e);
      }
    }
  }
  for (const { r, list: arr } of arcs.values()) {
    if (arr.length < 2) continue;
    const minAng = Math.max(1e-6, (2 * tol) / Math.max(r, 1e-9));
    const inside = (a: { s: number; sweep: number }, ang: number) => ((((ang - a.s) % TWO_PI) + TWO_PI) % TWO_PI) < a.sweep - minAng;
    for (let i = 0; i < arr.length; i++)
      for (let j = i + 1; j < arr.length; j++) {
        const a = arr[i];
        const b = arr[j];
        // Overlap when either span starts strictly inside the other, or both are full circles.
        if ((a.sweep >= TWO_PI - ELLIPSE_FULL_EPS && b.sweep >= TWO_PI - ELLIPSE_FULL_EPS) || inside(a, b.s + minAng / 2) || inside(b, a.s + minAng / 2)) {
          overlaps += 1;
          involved.add(a.e);
          involved.add(b.e);
          break;
        }
      }
  }
  // Splines have no span model: identical ones (same duplicate signature, incl. knots / weights) are
  // reported even when the Duplicates rule is off and both stay in the output.
  const splineKeys = new Map<string, CadEntity>();
  for (const e of entities) {
    if (e.type !== 'spline') continue;
    const k = duplicateKey(e, tol);
    if (!k) continue;
    const first = splineKeys.get(k);
    if (first) {
      overlaps += 1;
      involved.add(first);
      involved.add(e);
    } else splineKeys.set(k, e);
  }
  return { count: overlaps, entities: [...involved] };
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

export interface LaserCleanupOptions {
  /** Per-file overrides (rule id → on/off). */
  overrides?: Partial<Record<string, boolean>>;
  /** Only process these top-level entity ids (noun-first selection). */
  scopeIds?: ReadonlySet<string> | null;
  /** Exact source-layer keys explicitly removed in this batch (lowercase, no wildcard matching). */
  removedLayerKeys?: ReadonlySet<string>;
  /** The user's choice for objects on a bend layer that are not straight lines (see `uncertainBends`). */
  uncertainBends?: LaserUncertainBendChoice;
  /** Bend notes with kept bend lines: kept on the bend layer (default) or removed. */
  bendNotes?: LaserBendNotesChoice;
}

const TEXT_TYPES = new Set(['text', 'mtext']);

function textOf(e: CadEntity): string {
  return e.type === 'text' || e.type === 'mtext' ? e.text ?? '' : '';
}

/** A text's anchor point (for the nearest bend line). */
function textAnchor(e: CadEntity): Point2D | null {
  return e.type === 'text' || e.type === 'mtext' ? e.position : null;
}

/** The linetype an object is drawn with (own, else its layer's) and the file's own name for it. */
function drawnLinetype(e: CadEntity, doc: CadDocument): { linetype: string; linetypeName?: string } {
  const linetype = resolveEntityLinetype(e, doc);
  const own = e.linetype !== 'BYLAYER' && (e.linetype as string) !== 'BYBLOCK';
  const linetypeName = own ? e.linetypeName : getLayer(doc, e.layer)?.linetypeName;
  return linetypeName && linetypeName !== linetype ? { linetype, linetypeName } : { linetype };
}

/**
 * The bend layer an item sits on by name: its own layer or an enclosing reference layer called BEND, BUK,
 * BUKKELINJER… (`layer`), or a block named like one (`layer` null). A cut word on the own layer wins, as everywhere.
 */
function bendByName(item: FlatItem): { layer: string | null } | null {
  for (const name of decisionLayers(item)) if (classifyCadName(name, false) === 'bend') return { layer: name };
  if (!hasCutWord(item.e.layer) && item.blocks.some((b) => classifyCadName(b, true) === 'bend')) return { layer: null };
  return null;
}

/** A straight line: a LINE, or an open polyline without arcs whose vertices lie on one line. */
function isStraightLine(e: CadEntity): boolean {
  if (e.type === 'line') return true;
  if (e.type !== 'polyline' || e.closed || e.vertices.length < 2 || e.vertices.some((v) => v.bulge)) return false;
  const a = e.vertices[0];
  const b = e.vertices[e.vertices.length - 1];
  const len = dist(a, b);
  if (len <= 1e-12) return false;
  return e.vertices.every((v) => Math.abs((b.x - a.x) * (v.y - a.y) - (b.y - a.y) * (v.x - a.x)) / len <= len * 1e-6);
}

export function cleanDocumentForLaser(
  doc: CadDocument,
  profile: LaserCleanupProfile,
  options: LaserCleanupOptions = {},
): LaserCleanupResult {
  const rules = effectiveLaserRules(profile, options.overrides);
  const units = doc.settings?.units ?? 'mm';
  const tol = Math.max(0, profile.joinToleranceMm) / mmPerUnit(units);
  const ctx: ClassifyCtx = { doc, rules, profile, tol: Math.max(tol, 1e-9), units };
  const notes: string[] = [];
  const flat: FlatItem[] = [];
  const unresolved = new Set<string>();
  flattenEntities(doc, options.scopeIds ?? null, flat, unresolved);

  // Pass 1: block-name based title blocks (whole reference), types and names.
  const removedLayerKeys = options.removedLayerKeys;
  for (const it of flat) {
    it.cat = removedLayerKeys?.size && batchLayerNames(it).some((layer) => removedLayerKeys.has(layer.toLowerCase()))
      ? 'custom'
      : classifyByTypeAndName(it, ctx);
  }
  protectHoleCircles(flat, ctx, notes);
  // Pass 2: geometry heuristics on what is left.
  const geoWarnings: string[] = [];
  classifyByGeometry(flat, flat, ctx, notes, geoWarnings);

  const counts = emptyLaserCounts();
  const keptRaw: CadEntity[] = [];
  const keptBySource = new Map<string, CadEntity[]>();
  const keptSourceIds = new Map<CadEntity, string>();
  const removedBySource = new Map<string, number>();
  const sourceExploded = new Set<string>();
  // Kept bend lines never join the cut: recognised by their layer/block name or as a dashed edge-to-edge line.
  const bendLines: LaserBendLine[] = [];
  const uncertainBends: CadEntity[] = [];
  const uncertainChoice = options.uncertainBends ?? null;
  const bendLineOf = (it: FlatItem): LaserBendLine | null => {
    if (it.cat || !CUT_TYPES.has(it.e.type)) return null;
    const named = bendByName(it);
    if (!named && !it.bendGeo) return null;
    if (!it.bendGeo && !isStraightLine(it.e)) {
      uncertainBends.push(it.e);
      if (uncertainChoice === 'cut') return null;
    }
    return { entity: it.e, layer: sanitizeLayerName(named?.layer ?? '') || LASER_BEND_LAYER, aci: entityAci(it.e, doc), sourceId: it.sourceId, ...drawnLinetype(it.e, doc) };
  };
  // Bend notes are decided after the bend lines (they follow the line they belong to).
  const noteItems = flat.filter((it) => TEXT_TYPES.has(it.e.type) && (isBendNoteText(textOf(it.e)) || bendByName(it) !== null));
  const noteSet = new Set(noteItems);
  const removedBendLines: CadEntity[] = [];
  for (const it of flat) {
    if (it.exploded) sourceExploded.add(it.sourceId);
    if (noteSet.has(it)) continue;
    if (it.cat === 'bend' && CUT_TYPES.has(it.e.type)) removedBendLines.push(it.e);
    if (it.cat) {
      counts[it.cat] += 1;
      removedBySource.set(it.sourceId, (removedBySource.get(it.sourceId) ?? 0) + 1);
    } else {
      const bend = bendLineOf(it);
      if (bend) bendLines.push(bend);
      else keptRaw.push(it.e);
      keptSourceIds.set(it.e, it.sourceId);
      const arr = keptBySource.get(it.sourceId) ?? [];
      arr.push(it.e);
      keptBySource.set(it.sourceId, arr);
    }
  }
  // A bend note goes with its nearest bend line (kept or removed): on that line's bend layer when it is kept, else out.
  // It is never cut — also when texts are kept (»Texts & attributes« off).
  const bendNotesChoice: LaserBendNotesChoice = options.bendNotes === 'remove' ? 'remove' : 'keep';
  const bendNotes: LaserBendLine[] = [];
  let bendNotesRemoved = 0;
  const keptBendByEntity = new Map(bendLines.filter((b) => uncertainChoice !== null || !uncertainBends.includes(b.entity)).map((b) => [b.entity, b]));
  for (const it of noteItems) {
    const at = textAnchor(it.e);
    let owner: LaserBendLine | undefined;
    const named = bendByName(it);
    if (named?.layer) owner = [...keptBendByEntity.values()].find((b) => b.layer.toLowerCase() === sanitizeLayerName(named.layer ?? '').toLowerCase());
    if (!owner && at) {
      let best = Infinity;
      let bestEntity: CadEntity | null = null;
      for (const e of [...keptBendByEntity.keys(), ...removedBendLines]) {
        const d = distToEntity(at, e);
        if (d < best) {
          best = d;
          bestEntity = e;
        }
      }
      owner = bestEntity ? keptBendByEntity.get(bestEntity) : undefined;
    }
    if (owner && bendNotesChoice === 'keep') {
      bendNotes.push({ entity: it.e, layer: owner.layer, aci: owner.aci, sourceId: it.sourceId, linetype: owner.linetype, linetypeName: owner.linetypeName });
      it.cat = null;
      keptSourceIds.set(it.e, it.sourceId);
      const arr = keptBySource.get(it.sourceId) ?? [];
      arr.push(it.e);
      keptBySource.set(it.sourceId, arr);
      continue;
    }
    if (keptBendByEntity.size > 0) bendNotesRemoved += 1;
    // Out of the file: counted where the text rule counts it, or with the bend lines when texts are kept.
    const cat: LaserCategory = it.cat ?? 'bend';
    it.cat = cat;
    counts[cat] += 1;
    removedBySource.set(it.sourceId, (removedBySource.get(it.sourceId) ?? 0) + 1);
  }
  const joined = joinContours(keptRaw, ctx.tol, profile.joinContours, exactEps(units));
  const consumedSet = new Set(joined.consumed);

  const removedTopLevelIds: string[] = [];
  const partialInserts: Record<string, CadEntity[]> = {};
  for (const [id] of removedBySource) {
    const kept = keptBySource.get(id);
    if (!kept || kept.length === 0) removedTopLevelIds.push(id);
    else if (sourceExploded.has(id)) partialInserts[id] = kept;
  }
  // A fully kept block whose children were joined into polylines is exploded on apply as well,
  // so the drawing matches the "After" preview without double geometry.
  for (const [id, kept] of keptBySource) {
    if (partialInserts[id] || !sourceExploded.has(id)) continue;
    if (kept.some((k) => consumedSet.has(k))) partialInserts[id] = kept;
  }
  // Coincidence is a geometric fact, independent of the join tolerance: two parallel cuts 0.2 mm
  // apart are never "cut twice".
  const overlapScan = countOverlaps(joined.entities, 0.001 / mmPerUnit(units));
  const overlaps = overlapScan.count;
  const removedTotal = Object.values(counts).reduce((s, n) => s + n, 0);

  const warnings: string[] = [];
  if (unresolved.size > 0) {
    const names = [...unresolved].slice(0, 5).join(', ');
    warnings.push(`Could not resolve ${unresolved.size} block reference path(s): ${names}${unresolved.size > 5 ? ', …' : ''}. Cut geometry may be missing. Restore the block definitions in the source drawing and reopen it.`);
  }
  if (keptRaw.length === 0) {
    warnings.push(
      flat.length === 0
        ? 'The file contains no drawable objects.'
        : removedLayerKeys?.size && counts.custom
          ? 'No cut geometry left — review the highlighted layers and clear Remove under “Batch layers”, or adjust the cleanup rules.'
        : 'No cut geometry left — every object matched a cleanup rule. Turn a rule off for this file (Exceptions) or add the part layer to “Keep layers”.',
    );
  }
  if (joined.open > 0) warnings.push(`${joined.open} open contour(s) — the laser path will not close (red dots in the preview).`);
  if (uncertainBends.length > 0 && uncertainChoice === null) {
    warnings.push(`${uncertainBends.length} object(s) on a bend layer are not straight lines — they may be bend lines or cuts. Choose which before you save or apply.`);
  }
  // While undecided the unclear objects are not counted as bend lines yet (they are in the warning).
  const decidedBends = uncertainChoice === null ? bendLines.filter((b) => !uncertainBends.includes(b.entity)) : bendLines;
  if (decidedBends.length > 0) {
    const layers = [...new Set(decidedBends.map((b) => b.layer))].slice(0, 4).join(', ');
    notes.push(`${decidedBends.length} bend line(s) kept on their own layer (${layers}) — not cut.`);
  }
  if (bendNotes.length > 0) {
    const layers = [...new Set(bendNotes.map((b) => b.layer))].slice(0, 4).join(', ');
    notes.push(`${bendNotes.length} bend note(s) kept on the bend layer (${layers}) — not cut.`);
  }
  if (bendNotesRemoved > 0) notes.push(`${bendNotesRemoved} bend note(s) removed — they are not in the file.`);
  if (joined.junctionPaths > 0) {
    warnings.push(`${joined.junctionPaths} path(s) run between T/X junctions (shared edges or lines crossing a part) — not simple closed contours; check the preview.`);
  }
  if (overlaps > 0) warnings.push(`${overlaps} overlapping line(s)/arc(s) — the laser would cut twice.`);
  if (counts.unsupported > 0) warnings.push(`${counts.unsupported} unsupported object(s) removed (e.g. external references, multilines) — check the preview.`);
  // Rounding gaps (6-decimal exports) are a note; a visible gap the join bridged is worth a check.
  if (joined.nanoJoins > 0) {
    notes.push(`${joined.nanoJoins} sub-micron mismatch(es) (≤ 0.0001 mm, e.g. rounded arc angles) joined without a bridge segment — no near-zero segments for CAM.`);
  }
  if (joined.maxGap > exactEps(units) * 100) {
    const gapMm = joined.maxGap * mmPerUnit(units);
    (gapMm > 0.01 ? warnings : notes).push(`Closed gap(s) up to ${gapMm.toPrecision(2)} mm while joining.`);
  }
  warnings.push(...geoWarnings);
  const curves = joined.entities.filter((e) => e.type === 'ellipse' || e.type === 'spline').length;
  if (curves > 0 && profile.output.format === 'R12') {
    warnings.push(`${curves} ellipse/spline(s) will be written as fine polylines (R12 has no ELLIPSE/SPLINE) — choose R2000 to keep them exact.`);
  }
  // Non-uniformly scaled blocks (at any nesting depth): bulge arcs had to be tessellated.
  const tessellated = flat.filter((it) => it.cat === null && it.scaled === 'bulge').length;
  if (tessellated > 0) {
    warnings.push(`${tessellated} polyline(s) with arcs in non-uniformly scaled block(s) were converted to fine line segments — check the cut quality.`);
  }
  const ellipses = flat.filter((it) => it.cat === null && it.scaled === 'curve').length;
  if (ellipses > 0) notes.push(`${ellipses} arc/circle(s) in non-uniformly scaled block(s) became exact ellipses.`);
  // Counted before joining: a wide polyline merged into a joined contour loses its width too.
  const wide = keptRaw.filter((e) => e.type === 'polyline' && e.width && e.width > 1e-9).length;
  if (wide > 0) warnings.push(`${wide} polyline(s) have a line width — the laser output uses their centre line (width is not written).`);
  // Objects on switched-off/frozen layers are not drawn, so they are not cut — but a frozen part
  // layer would silently lose every hole: flag closed shapes among them.
  // Contours, not single entities: a frozen part outline drawn as loose lines counts too.
  const hiddenCut = flat.filter((it) => it.hiddenLayer && it.cat === 'construction' && CUT_TYPES.has(it.e.type)).map((it) => it.e);
  const hiddenClosed = hiddenCut.length > 0 ? joinContours(hiddenCut, ctx.tol, true, exactEps(units)).closed : 0;
  if (hiddenClosed > 0) {
    const layers = [...new Set(flat.filter((it) => it.hiddenLayer && it.cat === 'construction').map((it) => it.hiddenVia ?? it.e.layer))].slice(0, 4).join(', ');
    warnings.push(`${hiddenClosed} closed shape(s) on switched-off/frozen layer(s) (${layers}) were removed — check that no part layer is frozen (Exceptions → Construction off keeps them).`);
  }
  const unwritable = joined.entities.filter((e) => !laserWritable(e, profile.output.format));
  if (unwritable.length > 0) {
    const types = [...new Set(unwritable.map((e) => e.type))].join(', ');
    warnings.push(`${unwritable.length} kept object(s) (${types}) cannot be written to ${profile.output.format} and will be left out of the saved file${profile.output.format === 'R12' && unwritable.some((e) => e.type !== 'xline' && e.type !== 'ray') ? ' — choose R2000 to keep them' : ''}.`);
  }
  const geoRemoved = flat.filter((it) => it.geo && it.cat && isClosedEntity(it.e, ctx.tol)).length;
  if (geoRemoved > 0) notes.push(`${geoRemoved} closed shape(s) removed by geometry rules (frame, countersink…) — shown dashed in “Before”.`);
  const geoThread = flat.filter((it) => it.geo && it.cat === 'thread').length;
  const geoCentre = flat.filter((it) => it.geo && it.cat === 'centerline').length;
  if (geoThread + geoCentre > 0) notes.push(`Recognised by geometry: ${geoThread} thread arc(s), ${geoCentre} centre-mark line(s).`);
  if (!profile.useGeometry) notes.push('Geometry rules are off in this profile — only layer/block names, types and linetypes were used.');

  // Preview.
  const before: LaserPreviewPath[] = [];
  const byCat = new Map<LaserCategory | 'keep', string[]>();
  const byLayer = new Map<string, { name: string; paths: string[] }>();
  let bbox: BBox | null = null;
  for (const it of flat) {
    const d = entityToSvgPath(it.e, doc);
    const seen = new Set<string>();
    for (const name of batchLayerNames(it)) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const layer = byLayer.get(key) ?? { name, paths: [] };
      if (d) layer.paths.push(d);
      byLayer.set(key, layer);
    }
    if (!d) continue;
    const cat = it.cat ?? 'keep';
    const arr = byCat.get(cat) ?? [];
    arr.push(d);
    byCat.set(cat, arr);
    bbox = unionBBox(bbox, bboxOfPoints(entityPoints(it.e)));
  }
  for (const [cat, ds] of byCat) before.push({ cat, d: ds.join('') });
  const afterD = joined.entities.map((e) => entityToSvgPath(e, doc)).join('');
  const after: LaserPreviewPath[] = afterD ? [{ cat: 'keep', d: afterD }] : [];
  const bendD = bendLines.map((b) => entityToSvgPath(b.entity, doc)).join('');
  if (bendD) after.push({ cat: 'bend', d: bendD });

  return {
    units,
    counts,
    removedTotal,
    kept: joined.entities,
    keptSourceCount: keptRaw.length,
    closedContours: joined.closed,
    openContours: joined.open,
    joinedSegments: joined.joinedSegments,
    maxGapClosed: joined.maxGap,
    overlaps,
    warnings,
    notes,
    removedTopLevelIds,
    partialInserts,
    joinedSources: joined.consumed,
    joinedCreated: joined.created,
    leftovers: { open: joined.openEntities, overlapping: overlapScan.entities },
    keptSourceIds,
    bendLines,
    uncertainBends,
    uncertainChoice,
    bendNotes,
    bendNotesRemoved,
    bendNotesChoice,
    linetypes: {
      units: doc.settings.units,
      ltscale: doc.settings.ltscale,
      linetypeUnits: doc.settings.linetypeUnits,
      linetypePatterns: doc.settings.linetypePatterns,
      psltscale: doc.settings.psltscale,
      linetypeModelScale: doc.settings.linetypeModelScale,
    },
    rules,
    preview: {
      bbox,
      cutBBox: bboxOfPoints(joined.entities.flatMap((e) => entityPoints(e))),
      before,
      after,
      layers: new Map([...byLayer].map(([key, { name, paths }]) => [key, { name, path: paths.join('') }])),
      openEnds: joined.openEnds,
      uncertain: uncertainBends.map((e) => entityToSvgPath(e, doc)).join(''),
    },
  };
}

export interface ParsedLaserSource {
  doc: CadDocument;
  warnings: string[];
}

/** Parse ASCII DXF text into a document for cleanup. */
export function parseDxfForLaser(text: string, fileName: string): ParsedLaserSource {
  const unsupported = unsupportedDxfUnitsReason(text);
  if (unsupported) throw new Error(unsupported);
  const res = parseDxfWithStats(text, fileName);
  const warnings: string[] = [];
  if (res.skippedCount > 0) warnings.push(`${res.skippedCount} unsupported DXF entity(s) (${res.skippedTypes.slice(0, 4).join(', ')}) were not read.`);
  if (res.doc.settings.unsupportedSourceUnits) throw new Error(res.doc.settings.unsupportedSourceUnits);
  if (res.doc.settings.importUnitsNote) warnings.push(res.doc.settings.importUnitsNote);
  return { doc: res.doc, warnings };
}

// ---------------------------------------------------------------------------------------------
// Output writers
// ---------------------------------------------------------------------------------------------

function unitsCode(u: CadUnit): number {
  return u === 'in' ? 1 : u === 'ft' ? 2 : u === 'cm' ? 5 : u === 'm' ? 6 : 4;
}

/** Full-precision number, never in exponent notation (some CAM readers misread "3e-16"). */
function num(n: number): string {
  if (!Number.isFinite(n) || Math.abs(n) < 1e-10) return '0';
  const s = String(n);
  if (!/e/i.test(s)) return s;
  // toFixed handles |n| < 1e21; strip trailing zeros, then a dangling decimal point.
  if (Math.abs(n) >= 1e21) return n.toFixed(0);
  return n.toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
}

/** Can the laser writer put this kept object into the chosen DXF version? */
export function laserWritable(e: CadEntity, format: LaserDxfFormat): boolean {
  // Infinite construction lines can never be cut — not even when the user keeps them (Construction off).
  if (e.type === 'xline' || e.type === 'ray') return false;
  if (CUT_TYPES.has(e.type) || e.type === 'text' || e.type === 'point') return true;
  return format === 'R2000';
}

function deg(rad: number): number {
  const d = (rad * 180) / Math.PI;
  return ((d % 360) + 360) % 360;
}

/** A non-cut layer written next to the cut layer (kept bend lines and their notes). */
export interface LaserMarkLayer {
  name: string;
  colorAci: number;
  entities: readonly CadEntity[];
  /** The layer's linetype: the one its bend lines are drawn with in the source (DASHED …), else CONTINUOUS. */
  linetype: string;
  /** The file's own name for it, when it differs. */
  linetypeName?: string;
  /** Per entity: its own linetype when it differs from the layer's (written on the object). */
  entityLinetypes: ReadonlyArray<{ linetype: string; linetypeName?: string } | undefined>;
}

/**
 * The layers the kept bend lines are written on: never the cut layer (a bend layer with the cut layer's name gets
 * `_LINES`), and never in the cut colour. R12 layer names are kept to the characters every R12 reader accepts.
 */
export function laserBendLayers(bends: readonly LaserBendLine[], out: LaserOutputOptions, notes: readonly LaserBendLine[] = []): LaserMarkLayer[] {
  const cut = (sanitizeLayerName(out.layerName) || 'CUT').toLowerCase();
  type Layer = { name: string; colorAci: number; entities: CadEntity[]; items: LaserBendLine[]; linetype: string; linetypeName?: string; entityLinetypes: LaserMarkLayer['entityLinetypes'] };
  const byName = new Map<string, Layer>();
  // Lines first: they give the layer its linetype; a note goes on the layer of the line it belongs to.
  for (const b of [...bends, ...notes]) {
    let name = out.format === 'R12' ? b.layer.replace(/[^A-Za-z0-9_$-]/g, '_').slice(0, 31) || LASER_BEND_LAYER : b.layer;
    if (name.toLowerCase() === cut || name === '0') name = `${name === '0' ? LASER_BEND_LAYER : name}_LINES`;
    const key = name.toLowerCase();
    const layer: Layer = byName.get(key) ?? {
      name,
      colorAci: b.aci >= 1 && b.aci <= 255 && b.aci !== out.colorAci ? b.aci : out.colorAci === 1 ? 3 : 1,
      entities: [],
      items: [],
      linetype: b.linetype ?? 'CONTINUOUS',
      linetypeName: b.linetypeName,
      entityLinetypes: [],
    };
    layer.entities.push(b.entity);
    layer.items.push(b);
    byName.set(key, layer);
  }
  return [...byName.values()].map(({ items, ...layer }) => ({
    ...layer,
    // Texts take no linetype; a line drawn with another linetype than its layer carries its own.
    entityLinetypes: items.map((b) => (TEXT_TYPES.has(b.entity.type) || (b.linetype ?? 'CONTINUOUS') === layer.linetype && b.linetypeName === layer.linetypeName
      ? undefined
      : { linetype: b.linetype ?? 'CONTINUOUS', linetypeName: b.linetypeName })),
  }));
}

/** Settings that draw `source`'s linetypes (a blank Desk2D drawing when the result has none). */
function linetypeSettings(source: LaserLinetypeSource | undefined, units: CadUnit): CadDocument['settings'] {
  const base = createBlankDocument('laser', units).settings;
  return source ? { ...base, ...source, units } : base;
}

/** Plain one-line text of an MTEXT (formatting codes dropped) for an R12 TEXT. */
function plainMText(text: string): string {
  return text
    .replace(/\\P/g, ' ')
    .replace(/\\[A-Za-z][^;\\]*;/g, '')
    .replace(/\\[A-Za-z]/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** One TEXT line for an MTEXT, on the first line's baseline (where the MTEXT shows its first line). */
function mtextAsR12Text(e: Extract<CadEntity, { type: 'mtext' }>): CadEntity {
  const rot = e.rotation ?? 0;
  const position = { x: e.position.x + Math.sin(rot) * e.height, y: e.position.y - Math.cos(rot) * e.height };
  return { ...e, type: 'text', text: plainMText(e.text ?? ''), position, align: 'left', rotation: rot } as unknown as CadEntity;
}

/** Minimal, maximally compatible AutoCAD R12 (AC1009) ASCII DXF writer for cut geometry (plus non-cut mark layers). */
export function writeLaserDxfR12(
  entities: readonly CadEntity[],
  units: CadUnit,
  out: LaserOutputOptions,
  marks: readonly LaserMarkLayer[] = [],
  linetypes?: LaserLinetypeSource,
): { text: string; approximated: number } {
  const ltSettings = linetypeSettings(linetypes, units);
  // Every linetype the mark layers and their objects use, under the name the file had (DASHED, HIDDEN2 …).
  const ltName = (lt: string, name?: string) => (lt === 'CONTINUOUS' ? 'CONTINUOUS' : exchangeLinetypeName(ltSettings, lt, name).replace(/[^A-Za-z0-9_$-]/g, '_').slice(0, 31));
  const usedLinetypes = new Map<string, number[]>();
  for (const m of marks) {
    for (const lt of [{ linetype: m.linetype, linetypeName: m.linetypeName }, ...m.entityLinetypes]) {
      if (!lt || lt.linetype === 'CONTINUOUS') continue;
      const n = ltName(lt.linetype, lt.linetypeName);
      if (!usedLinetypes.has(n)) usedLinetypes.set(n, exchangeLinetypePattern(ltSettings, lt.linetypeName && n === lt.linetypeName ? n : lt.linetype));
    }
  }
  const L: string[] = [];
  const p = (code: number, value: string | number) => {
    L.push(String(code).padStart(3, ' '));
    L.push(typeof value === 'number' ? num(value) : value);
  };
  const cutLayer = sanitizeLayerName(out.layerName) || 'CUT';
  let layer = cutLayer;
  const pts = [...entities, ...marks.flatMap((m) => m.entities)].flatMap(entityPoints);
  const bb = bboxOfPoints(pts) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  p(0, 'SECTION');
  p(2, 'HEADER');
  p(9, '$ACADVER');
  p(1, 'AC1009');
  p(9, '$INSUNITS');
  p(70, unitsCode(units));
  p(9, '$MEASUREMENT');
  p(70, units === 'in' || units === 'ft' ? 0 : 1);
  p(9, '$EXTMIN');
  p(10, bb.minX);
  p(20, bb.minY);
  p(9, '$EXTMAX');
  p(10, bb.maxX);
  p(20, bb.maxY);
  if (usedLinetypes.size > 0) {
    // The pattern length other programs draw the bend layers with: the same as in the source drawing.
    p(9, '$LTSCALE');
    p(40, exchangeLtscale({ settings: ltSettings, layouts: [] }));
  }
  p(0, 'ENDSEC');
  p(0, 'SECTION');
  p(2, 'TABLES');
  p(0, 'TABLE');
  p(2, 'LTYPE');
  p(70, 1 + usedLinetypes.size);
  p(0, 'LTYPE');
  p(2, 'CONTINUOUS');
  p(70, 0);
  p(3, 'Solid line');
  p(72, 65);
  p(73, 0);
  p(40, 0);
  for (const [name, elements] of usedLinetypes) {
    p(0, 'LTYPE');
    p(2, name);
    p(70, 0);
    p(3, name);
    p(72, 65);
    p(73, elements.length);
    p(40, elements.reduce((acc, v) => acc + Math.abs(v), 0));
    for (const v of elements) p(49, v);
  }
  p(0, 'ENDTAB');
  p(0, 'TABLE');
  p(2, 'LAYER');
  const layerRecords: Array<[string, number, string]> = [...(layer === '0' ? [['0', out.colorAci, 'CONTINUOUS']] : [['0', 7, 'CONTINUOUS'], [layer, out.colorAci, 'CONTINUOUS']]) as Array<[string, number, string]>,
    ...marks.map((m): [string, number, string] => [m.name, m.colorAci, ltName(m.linetype, m.linetypeName)])];
  p(70, layerRecords.length);
  for (const [name, color, lt] of layerRecords) {
    p(0, 'LAYER');
    p(2, name);
    p(70, 0);
    p(62, color);
    p(6, lt);
  }
  p(0, 'ENDTAB');
  p(0, 'ENDSEC');
  p(0, 'SECTION');
  p(2, 'ENTITIES');
  let approximated = 0;
  // A mark object drawn with another linetype than its layer: written on the object (after the colour).
  let ownLinetype: string | null = null;
  const head = (type: string) => {
    p(0, type);
    p(8, layer);
    p(62, 256);
    if (ownLinetype) p(6, ownLinetype);
  };
  const writePoly = (verts: readonly PolylineVertex[], closed: boolean) => {
    head('POLYLINE');
    p(66, 1);
    p(10, 0);
    p(20, 0);
    p(30, 0);
    p(70, closed ? 1 : 0);
    for (const v of verts) {
      p(0, 'VERTEX');
      p(8, layer);
      p(10, v.x);
      p(20, v.y);
      p(30, 0);
      if (v.bulge) p(42, v.bulge);
    }
    p(0, 'SEQEND');
    p(8, layer);
  };
  const writeEntity = (e: CadEntity) => {
    switch (e.type) {
      case 'line':
        head('LINE');
        p(10, e.p1.x);
        p(20, e.p1.y);
        p(30, 0);
        p(11, e.p2.x);
        p(21, e.p2.y);
        p(31, 0);
        break;
      case 'circle':
        head('CIRCLE');
        p(10, e.center.x);
        p(20, e.center.y);
        p(30, 0);
        p(40, e.radius);
        break;
      case 'arc': {
        const { s, sweep } = arcCcw(e);
        if (isFullArcSweep(sweep, e.radius)) {
          head('CIRCLE');
          p(10, e.center.x);
          p(20, e.center.y);
          p(30, 0);
          p(40, e.radius);
          break;
        }
        head('ARC');
        p(10, e.center.x);
        p(20, e.center.y);
        p(30, 0);
        p(40, e.radius);
        p(50, deg(s));
        p(51, deg(s + sweep));
        break;
      }
      case 'polyline':
        writePoly(e.vertices, e.closed);
        break;
      case 'text':
        // Kept only when the text rule is off (e.g. engraved part numbers).
        head('TEXT');
        p(10, e.position.x);
        p(20, e.position.y);
        p(30, 0);
        p(40, e.height || 2.5);
        // R12 readers assume the ANSI code page: the shared encoder writes non-ASCII as \U+XXXX and
        // keeps literal %% / \U+ sequences literal (same as the main DXF writer).
        p(1, encodeDxfSpecialChars((e.text ?? '').replace(/\s*[\r\n]+\s*/g, ' ')));
        if (e.rotation) p(50, deg(e.rotation));
        if (e.widthFactor && Math.abs(e.widthFactor - 1) > 1e-9) p(41, e.widthFactor);
        if (e.obliqueDeg && Math.abs(e.obliqueDeg) > 1e-4) p(51, e.obliqueDeg);
        if (e.align === 'center' || e.align === 'right') {
          // Desk2D keeps the alignment point as the position (same as the main DXF writer).
          p(72, e.align === 'center' ? 1 : 2);
          p(11, e.position.x);
          p(21, e.position.y);
          p(31, 0);
        }
        break;
      case 'point':
        head('POINT');
        p(10, e.position.x);
        p(20, e.position.y);
        p(30, 0);
        break;
      case 'ellipse':
      case 'spline': {
        approximated += 1;
        const sampled = e.type === 'ellipse' ? getCachedEllipsePoints(e, 180) : getCachedSplinePoints(e, 32);
        // Same closedness as the contour report (exact eps of the drawing units).
        const eps = exactEps(units);
        const closed = isClosedEntity(e, eps);
        const verts = closed && sampled.length > 2 && dist(sampled[0], sampled[sampled.length - 1]) <= eps ? sampled.slice(0, -1) : sampled;
        writePoly(verts.map((q) => ({ x: q.x, y: q.y })), closed);
        break;
      }
      default:
        break;
    }
  };
  for (const e of entities) writeEntity(e);
  for (const m of marks) {
    layer = m.name;
    m.entities.forEach((e, i) => {
      const own = m.entityLinetypes[i];
      ownLinetype = own ? ltName(own.linetype, own.linetypeName) : null;
      // R12 has no MTEXT: a bend note written as MTEXT becomes one TEXT line, so the operator still reads it. The
      // MTEXT's position is its top-left corner; the TEXT sits on the first line's baseline, one text height below it.
      writeEntity(e.type === 'mtext' ? mtextAsR12Text(e) : e);
    });
    ownLinetype = null;
  }
  layer = cutLayer;
  p(0, 'ENDSEC');
  p(0, 'EOF');
  return { text: L.join('\r\n') + '\r\n', approximated };
}

/** Write the cleaned geometry as DXF (R12 or R2000): the cut on one layer / one colour, kept bend lines on their own layer. */
export function writeLaserDxf(result: LaserCleanupResult, out: LaserOutputOptions, name = 'laser'): { text: string; notices: string[] } {
  const notices: string[] = [];
  const marks = laserBendLayers(result.bendLines ?? [], out, result.bendNotes ?? []);
  if (out.format === 'R12') {
    const { text, approximated } = writeLaserDxfR12(result.kept, result.units, out, marks, result.linetypes);
    if (approximated > 0) notices.push(`${approximated} ellipse/spline(s) written as fine polylines (R12 has no ELLIPSE/SPLINE).`);
    return { text, notices };
  }
  const layerName = sanitizeLayerName(out.layerName) || 'CUT';
  const doc = createBlankDocument(name, result.units);
  // The bend layers draw with the source drawing's pattern lengths (DXF/DWG table, LTSCALE).
  if (marks.length > 0) doc.settings = linetypeSettings(result.linetypes, result.units);
  const color = aciToHex(out.colorAci);
  const cutLayer = { name: layerName, color, linetype: 'CONTINUOUS' as const, lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true };
  doc.layers = layerName === '0' ? [{ ...doc.layers[0], ...cutLayer }] : [{ ...doc.layers[0], name: '0' }, cutLayer];
  for (const m of marks) {
    doc.layers.push({ ...cutLayer, name: m.name, color: aciToHex(m.colorAci), linetype: m.linetype as Layer['linetype'], ...(m.linetypeName ? { linetypeName: m.linetypeName } : {}) });
  }
  doc.currentLayer = layerName;
  // Model space only: no paper-space layouts/viewports or title-block metadata in a CAM file.
  doc.layouts = [];
  // A near-full arc (sweep within ELLIPSE_FULL_EPS of 2π) is a closed contour everywhere in the
  // engine — write it as the CIRCLE it is, like the R12 writer does.
  const asCircle = (e: CadEntity): CadEntity => {
    if (e.type !== 'arc' || !isFullArc(e)) return e;
    const { startAngle: _s, endAngle: _e, clockwise: _c, ...rest } = e;
    return { ...rest, type: 'circle' } as unknown as CadEntity;
  };
  // Layer colours are stored as hex; a few ACI numbers (e.g. 250–255 greys) do not map back to the
  // same number — then every entity carries the exact ACI itself.
  const onLayer = (list: readonly CadEntity[], layer: string, aci: number) => {
    const hex = aciToHex(aci);
    const exact = hexToClosestAci(hex) === aci;
    return list.filter((e) => laserWritable(e, 'R2000')).map(asCircle).map((e) => ({
      ...e,
      ...(e.type === 'polyline' ? { width: undefined } : {}),
      layer,
      color: exact ? 'BYLAYER' : hex,
      colorAci: exact ? undefined : aci,
      colorTrueColor: undefined,
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
    })) as CadEntity[];
  };
  // A mark object drawn with another linetype than its layer keeps its own (and its own linetype scale).
  const marked = marks.flatMap((m) =>
    m.entities.flatMap((src, i) => onLayer([src], m.name, m.colorAci).map((e) => {
      const lt = m.entityLinetypes[i];
      const ltscale = Number.isFinite(src.ltscale) && src.ltscale > 0 ? src.ltscale : 1;
      return { ...e, ltscale, ...(lt ? { linetype: lt.linetype, linetypeName: lt.linetypeName } : {}) } as CadEntity;
    })));
  doc.entities = [...onLayer(result.kept, layerName, out.colorAci), ...marked];
  return { text: writeDxf(doc, { version: 'AC1015' }), notices };
}

/** One-line summary of the removed categories (for lists and logs). */
export function summarizeLaserCounts(counts: LaserCounts): string {
  const parts: string[] = [];
  for (const r of LASER_RULES) if (counts[r.id] > 0) parts.push(`${r.label.toLowerCase()} ${counts[r.id]}`);
  if (counts.custom > 0) parts.push(`custom ${counts.custom}`);
  if (counts.unsupported > 0) parts.push(`unsupported ${counts.unsupported}`);
  return parts.join(', ') || 'nothing removed';
}

/**
 * Apply a cleanup result to the open drawing: delete fully removed objects, replace partly kept
 * block references by their kept (world-space) children. Kept objects are untouched (same ids).
 */
/**
 * Everything in the profile and batch-layer removals that changes the cleanup result. The studio
 * re-processes every file when it changes (a profile switch); output layer/colour only change the file
 * written, and saving the same settings under a new name changes nothing.
 */
export function laserCleanupConfigKey(profile: LaserCleanupProfile, removedLayers: ReadonlySet<string> = new Set()): string {
  return JSON.stringify({ ...profile, id: '', name: '', builtIn: false, output: { format: profile.output.format }, removedLayers: [...removedLayers].sort() });
}

/**
 * Apply a cleanup result to the drawing. `childIds` (from planLaserCleanupApply) fixes the ids of the
 * block children that partly kept references are exploded into, so the caller knows them in advance.
 */
export function applyLaserCleanupToDocument(doc: CadDocument, result: LaserCleanupResult, childIds?: ReadonlyMap<CadEntity, string>): CadDocument {
  const removed = new Set(result.removedTopLevelIds);
  const consumed = new Set(result.joinedSources);
  const consumedIds = new Set(result.joinedSources.map((e) => e.id));
  // Kept bend lines go to their bend layer (a dashed line on 0 → BEND), so the drawing matches "After".
  // Their notes go with them (»BEND UP 90 R2« from NOTES onto BEND).
  const marks = [...(result.bendLines ?? []), ...(result.bendNotes ?? [])];
  const bendLayer = new Map<CadEntity, LaserBendLine>(marks.map((b) => [b.entity, b]));
  const bendById = new Map(marks.filter((b) => b.sourceId === b.entity.id).map((b) => [b.entity.id, b]));
  const usedBendLayers = new Map<string, LaserBendLine>();
  const onBendLayer = <T extends CadEntity>(e: T, b: LaserBendLine | undefined): T => {
    if (!b) return e;
    // The first bend line on a new layer gives it its linetype (a note never does).
    const key = b.layer.toLowerCase();
    if (!usedBendLayers.has(key) || (TEXT_TYPES.has(usedBendLayers.get(key)!.entity.type) && !TEXT_TYPES.has(e.type))) usedBendLayers.set(key, b);
    if (e.layer === b.layer) return e;
    // A ByLayer line keeps the dash it was drawn with on its old layer.
    const keepDash = !TEXT_TYPES.has(e.type) && e.linetype === 'BYLAYER' && b.linetype && b.linetype !== 'CONTINUOUS';
    return { ...e, layer: b.layer, ...(keepDash ? { linetype: b.linetype as LinetypeName, ...(b.linetypeName ? { linetypeName: b.linetypeName } : {}) } : {}) };
  };
  const entities: CadEntity[] = [];
  for (const e of doc.entities) {
    if (removed.has(e.id)) continue;
    const partial = result.partialInserts[e.id];
    if (partial) {
      for (const c of partial) if (!consumed.has(c)) entities.push(onBendLayer({ ...c, id: childIds?.get(c) ?? createId() } as CadEntity, bendLayer.get(c)));
      continue;
    }
    // Merged into a joined polyline (same as the "After" preview) — the polyline is added below.
    if (consumed.has(e) || consumedIds.has(e.id)) continue;
    entities.push(onBendLayer(e, bendById.get(e.id)));
  }
  let layers = doc.layers;
  for (const [key, b] of usedBendLayers) {
    if (layers.some((l) => l.name.toLowerCase() === key)) continue;
    const aci = b.aci >= 1 && b.aci <= 255 && b.aci !== 7 ? b.aci : 1;
    const linetype = (TEXT_TYPES.has(b.entity.type) ? undefined : b.linetype) ?? 'CONTINUOUS';
    layers = [...layers, {
      name: b.layer, color: aciToHex(aci), colorAci: aci, linetype: linetype as Layer['linetype'], ...(b.linetypeName && linetype !== 'CONTINUOUS' ? { linetypeName: b.linetypeName } : {}),
      lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true,
    }];
  }
  // Only objects that joining created are new — untouched blocks stay block references. They keep
  // the id the result gave them, so applying the same result twice adds nothing the second time.
  const present = new Set(doc.entities.map((e) => e.id));
  for (const k of result.joinedCreated) if (!present.has(k.id)) entities.push({ ...k } as CadEntity);
  return layers === doc.layers ? { ...doc, entities } : { ...doc, layers, entities };
}

/**
 * Ids for an Apply to Drawing, fixed before it runs: the new ids of exploded block children, and the
 * ids the leftover open contours and overlaps will have in the drawing, so they can be selected after.
 */
export function planLaserCleanupApply(result: LaserCleanupResult): { childIds: Map<CadEntity, string>; openIds: string[]; overlapIds: string[] } {
  const childIds = new Map<CadEntity, string>();
  for (const kept of Object.values(result.partialInserts)) for (const c of kept) childIds.set(c, createId());
  const idOf = (e: CadEntity): string => {
    const child = childIds.get(e);
    if (child) return child;
    // Created by joining: added with its own id. Otherwise the object itself, or the block reference
    // that stays in the drawing around it.
    return result.keptSourceIds.get(e) ?? e.id;
  };
  const ids = (list: CadEntity[]) => [...new Set(list.map(idOf))];
  return { childIds, openIds: ids(result.leftovers.open), overlapIds: ids(result.leftovers.overlapping) };
}

export type { ArcEntity, EllipseEntity, SplineEntity };
