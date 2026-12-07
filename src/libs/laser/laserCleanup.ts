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
  explodeEntity,
  getCachedEllipsePoints,
  getCachedSplinePoints,
  getLayer,
  hexToClosestAci,
  resolveEntityLinetype,
  type ArcEntity,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type CircleEntity,
  type EllipseEntity,
  type LineEntity,
  type PolylineEntity,
  type SplineEntity,
} from '@core/index';
import { parseDxfWithStats, writeDxf } from '@dxf/index';
import type { Point2D, PolylineVertex } from '@geom/index';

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
  /** Short Danish label (UI shows both where space allows). */
  labelDa: string;
  description: string;
  /** Rule relies on geometry heuristics (may need review), not only names/types. */
  heuristic: boolean;
}

export const LASER_RULES: readonly LaserRuleSpec[] = [
  { id: 'titleblock', label: 'Title block & frame', labelDa: 'Tegningshoved & ramme', heuristic: true, description: 'Layers/blocks named TITLE, BORDER, FRAME, RAMME, TEGNINGSHOVED…, plus a drawing frame detected by geometry (outer rectangle + inner border/title grid + texts).' },
  { id: 'text', label: 'Texts & attributes', labelDa: 'Tekster', heuristic: false, description: 'TEXT, MTEXT, attributes, arc text and tables.' },
  { id: 'dimension', label: 'Dimensions & leaders', labelDa: 'Målsætning', heuristic: false, description: 'DIMENSION, LEADER/MLEADER, GD&T tolerances and DIM/MÅL layers.' },
  { id: 'bend', label: 'Bend lines', labelDa: 'Bukkelinjer', heuristic: true, description: 'BEND/BUK/FOLD layers and dashed/phantom straight lines that run from edge to edge of the part.' },
  { id: 'countersink', label: 'Countersink symbols', labelDa: 'Undersænkninger', heuristic: true, description: 'Outer concentric circle around a hole inside the part (the hole itself is kept), CSK/SENK layers.' },
  { id: 'thread', label: 'Thread markings', labelDa: 'Gevind', heuristic: true, description: '¾-circle thread arcs (≈270°) around a hole, THREAD/GEVIND layers. The drill circle is kept.' },
  { id: 'centerline', label: 'Centre lines & marks', labelDa: 'Centerlinjer', heuristic: true, description: 'CENTER/DASHDOT linetypes, CENTER/AKSE layers and short centre-mark crosses through hole centres.' },
  { id: 'hatch', label: 'Hatches, fills & images', labelDa: 'Skravering', heuristic: false, description: 'HATCH, gradient, solid fills, wipeouts, images and PDF underlays.' },
  { id: 'construction', label: 'Construction & hidden lines', labelDa: 'Hjælpelinjer', heuristic: false, description: 'XLINE/RAY/POINT, DEFPOINTS/HJÆLP/CONSTRUCTION layers and hidden/dashed lines that are not bend lines.' },
  { id: 'duplicates', label: 'Duplicates', labelDa: 'Dubletter', heuristic: false, description: 'Identical objects drawn on top of each other (one copy is kept).' },
  { id: 'tiny', label: 'Zero-length debris', labelDa: 'Nul-længde', heuristic: false, description: 'Zero-length lines, zero-radius circles and fragments below the join tolerance.' },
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
    joinContours: true,
    joinToleranceMm: 0.001,
    output: { format: 'R12', layerName: 'CUT', colorAci: 7 },
  },
  {
    id: 'names-only',
    name: 'Conservative (names & types only)',
    builtIn: true,
    rules: { ...ALL_ON, titleblock: true, countersink: false, thread: false, bend: true, centerline: true },
    removeLayers: '',
    keepLayers: '',
    removeColors: [],
    joinContours: false,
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

// ---------------------------------------------------------------------------------------------
// Name dictionaries (EN / DA / DE / SV / NO)
// ---------------------------------------------------------------------------------------------

type NameCategory = 'titleblock' | 'text' | 'dimension' | 'bend' | 'centerline' | 'countersink' | 'thread' | 'hatch' | 'construction' | 'hidden';

const NAME_WORDS: Record<NameCategory, string[]> = {
  titleblock: ['title', 'titleblock', 'titel', 'tittel', 'border', 'frame', 'ramme', 'tegningshoved', 'tegnhoved', 'stamp', 'stempel', 'tb', 'schriftfeld', 'rahmen', 'zeichnungsrahmen', 'formatramme', 'blankett', 'titelblok', 'titleblk'],
  text: ['text', 'texts', 'txt', 'tekst', 'tekster', 'note', 'notes', 'label', 'labels', 'anno', 'annotation', 'beschriftung', 'attrib', 'attribute', 'pos', 'position', 'partno', 'stykliste', 'bom'],
  dimension: ['dim', 'dims', 'dimension', 'dimensions', 'dimensioning', 'maal', 'mål', 'maalsaetning', 'målsætning', 'bemaal', 'bemål', 'bemaaling', 'mass', 'masse', 'bemassung', 'bemaßung', 'measure', 'tol', 'tolerance', 'gdt', 'leader', 'leaders'],
  bend: ['bend', 'bends', 'bendline', 'bendlines', 'buk', 'bukke', 'bukkelinje', 'bukkelinjer', 'bukning', 'fold', 'folds', 'foldline', 'kantbuk', 'kantbukning', 'biege', 'biegelinie', 'biegelinien', 'bock', 'bockning', 'bendup', 'benddown', 'bend_up', 'bend_down'],
  centerline: ['center', 'centre', 'centerline', 'centerlines', 'centreline', 'cl', 'axis', 'axes', 'akse', 'akser', 'midt', 'midtlinje', 'midtlinjer', 'mittellinie', 'mitte', 'centrum', 'centermark'],
  countersink: ['csk', 'countersink', 'countersunk', 'undersænk', 'undersaenk', 'undersænkning', 'undersaenkning', 'forsænk', 'forsaenk', 'forsænkning', 'senk', 'senkung', 'cbore', 'counterbore', 'forsenkning', 'försänkning'],
  thread: ['thread', 'threads', 'gevind', 'gevindhul', 'gew', 'gewinde', 'tap', 'tapped', 'tapping', 'cosmetic', 'gänga', 'gjenge'],
  hatch: ['hatch', 'hatching', 'skravering', 'skravur', 'schraffur'],
  construction: ['construction', 'constr', 'const', 'hjælp', 'hjaelp', 'hjælpelinje', 'hjælpelinjer', 'hjaelpelinje', 'aux', 'auxiliary', 'ref', 'reference', 'defpoints', 'guide', 'guides', 'viewport', 'vport', 'konstruktion', 'hilfslinie', 'hilfslinien', 'xref'],
  hidden: ['hidden', 'skjult', 'skjulte', 'verdeckt', 'phantom', 'dashed', 'stiplet', 'dold'],
};

/** Split a layer/block name into lowercase tokens (handles `_`, `-`, spaces, digits and camelCase). */
export function tokenizeCadName(name: string): string[] {
  return name
    .replace(/([a-zæøå])([A-ZÆØÅ])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9æøåäöüß]+|(?<=[a-zæøåäöüß])(?=[0-9])|(?<=[0-9])(?=[a-zæøåäöüß])/)
    .filter(Boolean);
}

const WORD_SETS: Record<NameCategory, Set<string>> = Object.fromEntries(
  (Object.keys(NAME_WORDS) as NameCategory[]).map((k) => [k, new Set(NAME_WORDS[k])]),
) as Record<NameCategory, Set<string>>;

/** Which semantic category a layer/block name belongs to (null = looks like cut geometry). */
export function classifyCadName(name: string | undefined): NameCategory | null {
  if (!name) return null;
  const lower = name.toLowerCase();
  if (lower === '0') return null;
  const tokens = tokenizeCadName(name);
  const order: NameCategory[] = ['titleblock', 'dimension', 'text', 'bend', 'countersink', 'thread', 'centerline', 'hatch', 'construction', 'hidden'];
  for (const cat of order) {
    const set = WORD_SETS[cat];
    if (tokens.some((t) => set.has(t))) return cat;
    // Long words also match as substrings (e.g. "PLADE_BUKKELINJER_2", "AM_7_DIM_ISO").
    for (const w of NAME_WORDS[cat]) {
      if (w.length >= 6 && lower.includes(w)) return cat;
    }
  }
  return null;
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
  before: LaserPreviewPath[];
  after: LaserPreviewPath[];
  /** Endpoints of open contours in the cleaned result (highlighted in the preview). */
  openEnds: Point2D[];
}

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
  /** Ids of top-level drawing entities that are completely removed. */
  removedTopLevelIds: string[];
  /** Block references that were partly kept: id → kept world-space children (for in-drawing apply). */
  partialInserts: Record<string, CadEntity[]>;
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
    case 'polyline':
      return e.vertices.map((v) => ({ x: v.x, y: v.y }));
    case 'ellipse':
      return getCachedEllipsePoints(e, 48);
    case 'spline':
      return e.points.length > 0 ? getCachedSplinePoints(e, 8) : [];
    case 'text':
    case 'mtext': {
      const h = e.height || 1;
      const w = e.type === 'mtext' && e.width ? e.width : Math.max(h, (e.text?.length ?? 1) * h * 0.6);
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
      if (sweep >= TWO_PI - 1e-9) return entityToSvgPath({ ...e, type: 'circle' } as unknown as CircleEntity, doc);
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
  cat: LaserCategory | null;
}

const CUT_TYPES = new Set(['line', 'arc', 'circle', 'polyline', 'ellipse', 'spline']);

function flattenEntities(doc: CadDocument, scope: ReadonlySet<string> | null, out: FlatItem[]): void {
  const pushInsert = (ins: CadEntity, sourceId: string, chain: string[], depth: number, explodedFrom: boolean) => {
    if (ins.type !== 'insert') return;
    const nextChain = [...chain, ins.blockName];
    let children: CadEntity[] | null = null;
    // Nested names: every block referenced (directly) by this block also counts for name rules.
    const block = doc.blocks[ins.blockName];
    if (block) {
      for (const c of block.entities) if (c.type === 'insert' && !nextChain.includes(c.blockName)) nextChain.push(c.blockName);
    }
    if (block && depth < 8) {
      try {
        children = explodeEntity({ ...ins, attributes: undefined } as CadEntity, doc);
      } catch {
        children = null;
      }
    }
    const attrCount = ins.attributes ? Object.values(ins.attributes).filter((v) => String(v).trim()).length : 0;
    if (attrCount > 0) {
      // Attribute values become a synthetic text so the text rule counts them.
      out.push({
        e: {
          id: createId(),
          type: 'text',
          layer: ins.layer,
          color: ins.color,
          linetype: 'BYLAYER',
          lineweight: -1,
          ltscale: 1,
          position: ins.position,
          text: Object.values(ins.attributes ?? {}).join(' '),
          height: 2.5,
          rotation: 0,
          align: 'left',
        } as CadEntity,
        sourceId,
        blocks: nextChain,
        exploded: true,
        cat: null,
      });
    }
    if (!children) {
      out.push({ e: ins, sourceId, blocks: chain, exploded: explodedFrom, cat: null });
      return;
    }
    for (const c of children) {
      if (c.type === 'insert') pushInsert(c, sourceId, nextChain, depth + 1, true);
      else out.push({ e: c, sourceId, blocks: nextChain, exploded: true, cat: null });
    }
  };

  for (const e of doc.entities) {
    if (scope && !scope.has(e.id)) continue;
    if (e.visible === false) continue;
    if (e.type === 'insert') pushInsert(e, e.id, [], 0, false);
    else out.push({ e, sourceId: e.id, blocks: [], exploded: false, cat: null });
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
}

function isKeepLayer(ctx: ClassifyCtx, layer: string): boolean {
  return ctx.profile.keepLayers.trim() !== '' && matchesLayerPatterns(layer, ctx.profile.keepLayers);
}

function entityAci(e: CadEntity, doc: CadDocument): number {
  if (e.color === 'BYLAYER' || e.color === 'BYBLOCK') {
    const l = getLayer(doc, e.layer);
    return l ? hexToClosestAci(l.color) : 7;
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
      return rules.text ? 'text' : null;
    case 'dimension':
    case 'leader':
    case 'tolerance':
      return rules.dimension ? 'dimension' : null;
    case 'hatch':
    case 'gradient':
    case 'wipeout':
    case 'image':
    case 'pdfunderlay':
      return rules.hatch ? 'hatch' : null;
    case 'xline':
    case 'ray':
    case 'point':
      return rules.construction ? 'construction' : null;
    case 'insert':
    case 'xref':
      // Unresolvable block reference / external reference — never cut.
      return 'unsupported';
    default:
      break;
  }
  if (!CUT_TYPES.has(e.type)) return 'unsupported';

  if (isKeepLayer(ctx, e.layer)) return null;

  // Custom profile rules first (explicit user intent).
  if (ctx.profile.removeLayers.trim() && matchesLayerPatterns(e.layer, ctx.profile.removeLayers)) return 'custom';
  if (ctx.profile.removeColors.length > 0 && ctx.profile.removeColors.includes(entityAci(e, ctx.doc))) return 'custom';

  // Layer + block-name dictionary.
  for (const name of [e.layer, ...item.blocks]) {
    const cat = classifyCadName(name);
    if (!cat) continue;
    if (cat === 'text' || cat === 'dimension') {
      // Geometry on a TEXT/DIM layer is annotation (arrowheads, extension lines…).
      const rule: LaserRuleId = cat;
      if (rules[rule]) return rule;
      continue;
    }
    const rule = nameCatToRule(cat);
    if (rules[rule]) return rule;
  }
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
  if (e.type === 'polyline' && e.closed && e.vertices.length >= 3) {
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
  if (e.type === 'ellipse' && (e.startAngle === undefined || Math.abs((e.endAngle ?? TWO_PI) - (e.startAngle ?? 0)) >= TWO_PI - 1e-6)) {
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
  const kept = items.filter((it) => it.cat === null && !isKeepLayer(ctx, it.e.layer));
  const rects = findRectangles(kept, tol).sort((a, b) => (b.maxX - b.minX) * (b.maxY - b.minY) - (a.maxX - a.minX) * (a.maxY - a.minY));
  if (rects.length === 0) return [];
  const outer = rects[0];
  const W = outer.maxX - outer.minX;
  const H = outer.maxY - outer.minY;
  const inside = (p: Point2D, r: BBox, pad = tol) => p.x >= r.minX - pad && p.x <= r.maxX + pad && p.y >= r.minY - pad && p.y <= r.maxY + pad;
  // Must enclose all other geometry.
  const others = all.filter((it) => !outer.items.includes(it));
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
  // Connected groups of candidate lines; a group belongs to the title grid when it touches the frame
  // and every line end rests on the frame or on another line of the group (no free ends).
  const grid: FlatItem[] = [];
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
    const anchored = comp.some((c) => touchesFrame((c.e as LineEntity).p1) || touchesFrame((c.e as LineEntity).p2));
    const noFreeEnds = comp.every((c) => {
      const l = c.e as LineEntity;
      return [l.p1, l.p2].every((q) => touchesFrame(q) || touchesOther(q, c, comp));
    });
    if (anchored && noFreeEnds) grid.push(...comp);
  }
  if (grid.length >= 2) score += 2;
  // Title texts in the bottom-right quadrant.
  const texts = all.filter((it) => it.e.type === 'text' || it.e.type === 'mtext');
  const titleTexts = texts.filter((t) => {
    const p = (t.e as { position: Point2D }).position;
    return p.x >= frameBox.minX + 0.4 * (frameBox.maxX - frameBox.minX) && p.y <= frameBox.minY + 0.35 * (frameBox.maxY - frameBox.minY) && inside(p, frameBox);
  });
  if (titleTexts.length >= 3) score += 2;
  const ratio = Math.max(W, H) / Math.min(W, H);
  if ([Math.SQRT2, 11 / 8.5, 17 / 11, 22 / 17, 34 / 22, 36 / 24].some((r) => Math.abs(ratio - r) / r < 0.02)) score += 1;
  if (score < 4) return [];
  // Rectangular text cells inside the title area are part of the title block too.
  const gridBox = bboxOfPoints(grid.flatMap((g) => entityPoints(g.e)));
  if (gridBox) {
    for (const r of rects) {
      if (r === outer || r === inner) continue;
      if (r.minX >= gridBox.minX - tol && r.maxX <= gridBox.maxX + tol && r.minY >= gridBox.minY - tol && r.maxY <= gridBox.maxY + tol) removed.push(...r.items);
    }
  }
  return [...removed, ...grid];
}

/** Geometry heuristics on the remaining (cut-candidate) items — pass 2. */
function classifyByGeometry(items: FlatItem[], all: FlatItem[], ctx: ClassifyCtx): void {
  const { rules } = ctx;
  const tol = Math.max(ctx.tol, 1e-9);
  const live = () => items.filter((it) => it.cat === null && CUT_TYPES.has(it.e.type) && !isKeepLayer(ctx, it.e.layer));

  // 1. Zero-length debris.
  if (rules.tiny) {
    for (const it of live()) {
      const e = it.e;
      if (
        (e.type === 'line' && dist(e.p1, e.p2) <= tol) ||
        ((e.type === 'circle' || e.type === 'arc') && e.radius <= tol) ||
        (e.type === 'polyline' && e.vertices.length < 2) ||
        (e.type === 'polyline' && e.vertices.every((v) => dist(v, e.vertices[0]) <= tol))
      ) {
        it.cat = 'tiny';
      }
    }
  }

  // 2. Duplicates (identical geometry, either direction).
  if (rules.duplicates) {
    const seen = new Set<string>();
    const q = (n: number) => Math.round(n / Math.max(tol, 1e-6));
    for (const it of live()) {
      const e = it.e;
      let key = '';
      if (e.type === 'line') {
        const a = `${q(e.p1.x)},${q(e.p1.y)}`;
        const b = `${q(e.p2.x)},${q(e.p2.y)}`;
        key = `L${a < b ? a + '|' + b : b + '|' + a}`;
      } else if (e.type === 'circle') key = `C${q(e.center.x)},${q(e.center.y)},${q(e.radius)}`;
      else if (e.type === 'arc') {
        const { s, sweep } = arcCcw(e);
        key = `A${q(e.center.x)},${q(e.center.y)},${q(e.radius)},${Math.round(((s % TWO_PI) + TWO_PI) % TWO_PI * 1e5)},${Math.round(sweep * 1e5)}`;
      } else if (e.type === 'polyline') {
        const fwd = e.vertices.map((v) => `${q(v.x)},${q(v.y)},${Math.round((v.bulge ?? 0) * 1e6)}`).join(';');
        key = `P${e.closed ? 'c' : 'o'}${fwd}`;
      }
      if (!key) continue;
      if (seen.has(key)) it.cat = 'duplicates';
      else seen.add(key);
    }
  }

  const circles = () => live().filter((it) => it.e.type === 'circle') as Array<FlatItem & { e: CircleEntity }>;

  // 2b. Drawing frame / title block by geometry (before the hole heuristics, so the frame never
  //     counts as the part outline).
  if (rules.titleblock) {
    for (const it of detectFrame(items, all, ctx)) it.cat = 'titleblock';
  }

  // 3. Thread markings: ¾ arcs (sweep 240°–300°) concentric with a full circle, or standalone ¾ arcs.
  if (rules.thread) {
    const circ = circles();
    for (const it of live()) {
      if (it.e.type !== 'arc') continue;
      const a = it.e;
      const { sweep } = arcCcw(a);
      const deg = (sweep * 180) / Math.PI;
      if (deg < 240 || deg > 300) continue;
      const concentric = circ.some((c) => dist(c.e.center, a.center) <= Math.max(tol, a.radius * 1e-3) && c.e.radius / a.radius > 0.6 && c.e.radius / a.radius < 1.45 && Math.abs(c.e.radius - a.radius) > tol);
      const { start, end } = arcEndpoints(a);
      const others = live().filter((o) => o !== it);
      const touches = (p: Point2D) => others.some((o) => distToEntity(p, o.e) <= tol * 2);
      if (concentric || (!touches(start) && !touches(end))) it.cat = 'thread';
    }
  }

  // 4. Centre marks: short lines through a circle/arc centre (cut lines never cross a hole centre).
  if (rules.centerline) {
    const centres = live()
      .filter((it) => it.e.type === 'circle' || it.e.type === 'arc')
      .map((it) => ({ c: (it.e as CircleEntity).center, r: (it.e as CircleEntity).radius }));
    for (const it of live()) {
      if (it.e.type !== 'line') continue;
      const l = it.e;
      const len = dist(l.p1, l.p2);
      const mid = { x: (l.p1.x + l.p2.x) / 2, y: (l.p1.y + l.p2.y) / 2 };
      for (const { c, r } of centres) {
        if (len > 3.2 * r && len > 6 * tol) continue;
        if (distToEntity(c, l) > Math.max(tol, r * 0.02)) continue;
        if (dist(mid, c) > 0.35 * Math.max(len, r)) continue;
        // A chord through the centre that ends exactly on the circle could be a D-cut — keep it.
        const endsOnCircle = Math.abs(dist(l.p1, c) - r) <= tol && Math.abs(dist(l.p2, c) - r) <= tol;
        if (endsOnCircle && centres.some((o) => o.c === c && o.r === r) && len < 2 * r - tol) continue;
        it.cat = 'centerline';
        break;
      }
    }
  }

  // 5. Linetype-based: centre lines, bend lines (dashed edge-to-edge), hidden/construction.
  if (rules.centerline || rules.bend || rules.construction) {
    const outlinePts = new PointGrid(Math.max(tol * 50, 1e-3));
    const solid = live().filter((it) => {
      const lt = resolveEntityLinetype(it.e, ctx.doc);
      return !isDashedLinetype(lt) && !isCenterLinetype(lt);
    });
    for (const s of solid) for (const p of entityPoints(s.e)) outlinePts.add(p);
    for (const it of live()) {
      const lt = resolveEntityLinetype(it.e, ctx.doc);
      if (isCenterLinetype(lt)) {
        if (rules.centerline) it.cat = 'centerline';
        continue;
      }
      if (!isDashedLinetype(lt)) continue;
      const onOutline = (p: Point2D) => solid.some((s) => distToEntity(p, s.e) <= Math.max(tol * 5, 1e-6));
      if (it.e.type === 'line' && onOutline(it.e.p1) && onOutline(it.e.p2)) {
        if (rules.bend) it.cat = 'bend';
        else if (rules.construction) it.cat = 'construction';
      } else if (rules.construction) {
        it.cat = 'construction';
      }
    }
  }

  // 7. Countersink: concentric full circles where the outer one lies inside another part outline
  //    and nothing else lives in the ring. The innermost circle (the hole) is kept.
  if (rules.countersink) {
    const circ = circles();
    // Part outlines: closed entities plus loose segments joined provisionally.
    const liveItems = live();
    const prelim = joinContours(liveItems.map((it) => it.e), tol, true).entities;
    const outlines = prelim
      // Open outlines (a small gap) still count — their vertices are closed implicitly.
      .map((e) => ({ e, poly: closedOutline(e) ?? (e.type === 'polyline' && e.vertices.length >= 3 ? closedOutline({ ...e, closed: true }) : null) }))
      .filter((o): o is { e: CadEntity; poly: Point2D[] } => o.poly !== null)
      .map((o) => ({ ...o, area: polygonArea(o.poly) }));
    const used = new Set<FlatItem>();
    for (const inner of [...circ].sort((a, b) => a.e.radius - b.e.radius)) {
      if (used.has(inner)) continue;
      const ring = circ.filter(
        (o) => o !== inner && !used.has(o) && dist(o.e.center, inner.e.center) <= Math.max(tol, inner.e.radius * 1e-3) && o.e.radius / inner.e.radius >= 1.15 && o.e.radius / inner.e.radius <= 3.2,
      );
      for (const outer of ring) {
        const outerArea = Math.PI * outer.e.radius * outer.e.radius;
        const enclosed = outlines.some((o) => o.e !== outer.e && o.e !== inner.e && o.area > outerArea * 1.05 && polygonContains(o.poly, outer.e.center) && distToEntity(outer.e.center, o.e) > outer.e.radius);
        if (!enclosed) continue;
        const crowd = live().some(
          (o) => o !== outer && o !== inner && !ring.includes(o as FlatItem & { e: CircleEntity }) && entityPoints(o.e).some((p) => {
            const d = dist(p, inner.e.center);
            return d > inner.e.radius + tol && d < outer.e.radius - tol;
          }),
        );
        if (crowd) continue;
        outer.cat = 'countersink';
        used.add(outer);
      }
    }
  }

}

// ---------------------------------------------------------------------------------------------
// Contour joining
// ---------------------------------------------------------------------------------------------

type Piece =
  | { kind: 'line'; a: Point2D; b: Point2D; src: CadEntity }
  | { kind: 'arc'; a: Point2D; b: Point2D; bulge: number; src: CadEntity }
  | { kind: 'poly'; a: Point2D; b: Point2D; verts: PolylineVertex[]; src: CadEntity };

function toPiece(e: CadEntity): Piece | null {
  if (e.type === 'line') return { kind: 'line', a: e.p1, b: e.p2, src: e };
  if (e.type === 'arc') {
    const { sweep } = arcCcw(e);
    if (sweep >= TWO_PI - 1e-9) return null;
    const { start, end } = arcEndpoints(e);
    return { kind: 'arc', a: start, b: end, bulge: Math.tan(sweep / 4), src: e };
  }
  if (e.type === 'polyline' && !e.closed && e.vertices.length >= 2) {
    const v = e.vertices;
    return { kind: 'poly', a: { x: v[0].x, y: v[0].y }, b: { x: v[v.length - 1].x, y: v[v.length - 1].y }, verts: v, src: e };
  }
  return null;
}

/** Vertices for a piece traversed forward or reversed (last vertex excluded — it starts the next piece). */
function pieceVertices(p: Piece, reversed: boolean): PolylineVertex[] {
  if (p.kind === 'line') return [reversed ? { x: p.b.x, y: p.b.y, bulge: 0 } : { x: p.a.x, y: p.a.y, bulge: 0 }];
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
}

function isClosedEntity(e: CadEntity, tol: number): boolean {
  if (e.type === 'circle') return true;
  if (e.type === 'arc') return arcCcw(e).sweep >= TWO_PI - 1e-9;
  if (e.type === 'polyline') return e.closed || (e.vertices.length > 2 && dist(e.vertices[0], e.vertices[e.vertices.length - 1]) <= tol);
  if (e.type === 'ellipse') return e.startAngle === undefined || Math.abs((e.endAngle ?? TWO_PI) - (e.startAngle ?? 0)) >= TWO_PI - 1e-6;
  if (e.type === 'spline') return e.closed || (e.points.length > 2 && dist(e.points[0], e.points[e.points.length - 1]) <= tol);
  return false;
}

function openEndpoints(e: CadEntity): Point2D[] {
  if (e.type === 'line') return [e.p1, e.p2];
  if (e.type === 'arc') {
    const { start, end } = arcEndpoints(e);
    return [start, end];
  }
  if (e.type === 'polyline') return [e.vertices[0], e.vertices[e.vertices.length - 1]];
  if (e.type === 'spline') return [e.points[0], e.points[e.points.length - 1]];
  if (e.type === 'ellipse') {
    const pts = getCachedEllipsePoints(e, 16);
    return [pts[0], pts[pts.length - 1]];
  }
  return [];
}

function joinContours(entities: CadEntity[], tol: number, doJoin: boolean): JoinOutcome {
  const out: CadEntity[] = [];
  const pieces: Piece[] = [];
  let closed = 0;
  for (const e of entities) {
    if (isClosedEntity(e, tol)) {
      out.push(e);
      closed += 1;
      continue;
    }
    const p = toPiece(e);
    if (p) pieces.push(p);
    else out.push(e); // open ellipse/spline: counted as open below
  }
  // Endpoint index.
  const cell = Math.max(tol * 4, 1e-9);
  const grid = new Map<string, Array<{ idx: number; end: 'a' | 'b' }>>();
  const key = (p: Point2D, dx = 0, dy = 0) => `${Math.floor(p.x / cell) + dx},${Math.floor(p.y / cell) + dy}`;
  pieces.forEach((p, idx) => {
    for (const end of ['a', 'b'] as const) {
      const k = key(p[end]);
      const arr = grid.get(k);
      if (arr) arr.push({ idx, end });
      else grid.set(k, [{ idx, end }]);
    }
  });
  const usedPiece = new Uint8Array(pieces.length);
  const findMate = (pt: Point2D, exclude: number): { idx: number; end: 'a' | 'b'; gap: number } | null => {
    let best: { idx: number; end: 'a' | 'b'; gap: number } | null = null;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const arr = grid.get(key(pt, dx, dy));
        if (!arr) continue;
        for (const c of arr) {
          if (c.idx === exclude || usedPiece[c.idx]) continue;
          const g = dist(pt, pieces[c.idx][c.end]);
          if (g <= tol && (!best || g < best.gap)) best = { ...c, gap: g };
        }
      }
    return best;
  };

  let open = 0;
  let joinedSegments = 0;
  let maxGap = 0;
  const openEnds: Point2D[] = [];
  for (let i = 0; i < pieces.length; i++) {
    if (usedPiece[i]) continue;
    usedPiece[i] = 1;
    // Build chain forward from b, then backward from a.
    const chain: Array<{ p: Piece; rev: boolean }> = [{ p: pieces[i], rev: false }];
    let tail = pieces[i].b;
    if (doJoin) {
      for (;;) {
        const m = findMate(tail, -1);
        if (!m) break;
        usedPiece[m.idx] = 1;
        maxGap = Math.max(maxGap, m.gap);
        const rev = m.end === 'b';
        chain.push({ p: pieces[m.idx], rev });
        tail = rev ? pieces[m.idx].a : pieces[m.idx].b;
      }
      let head = pieces[i].a;
      for (;;) {
        if (dist(head, tail) <= tol && chain.length > 1) break;
        const m = findMate(head, -1);
        if (!m) break;
        usedPiece[m.idx] = 1;
        maxGap = Math.max(maxGap, m.gap);
        // Prepend: the mate must END at head → if its 'b' touches, it runs forward.
        const rev = m.end === 'a';
        chain.unshift({ p: pieces[m.idx], rev });
        head = rev ? pieces[m.idx].b : pieces[m.idx].a;
      }
    }
    const start = chain[0].rev ? chain[0].p.b : chain[0].p.a;
    const isClosed = chain.length > 1 && dist(start, tail) <= tol;
    if (chain.length === 1) {
      const e = chain[0].p.src;
      out.push(e);
      if (isClosedEntity(e, tol)) closed += 1;
      else {
        open += 1;
        openEnds.push(...openEndpoints(e));
      }
      continue;
    }
    joinedSegments += chain.length;
    const verts: PolylineVertex[] = [];
    for (const c of chain) verts.push(...pieceVertices(c.p, c.rev));
    if (!isClosed) verts.push({ x: tail.x, y: tail.y, bulge: 0 });
    const first = chain[0].p.src;
    out.push({
      id: createId(),
      type: 'polyline',
      layer: first.layer,
      color: first.color,
      linetype: first.linetype,
      lineweight: first.lineweight,
      ltscale: first.ltscale,
      vertices: verts,
      closed: isClosed,
    } as PolylineEntity);
    if (isClosed) closed += 1;
    else {
      open += 1;
      openEnds.push(start, tail);
    }
  }
  for (const e of out) {
    if ((e.type === 'ellipse' || e.type === 'spline') && !isClosedEntity(e, tol)) {
      open += 1;
      openEnds.push(...openEndpoints(e));
    }
  }
  return { entities: out, closed, open, openEnds, joinedSegments, maxGap };
}

/** Collinear partially overlapping straight lines (exact duplicates are handled separately). */
function countOverlaps(entities: CadEntity[], tol: number): number {
  const groups = new Map<string, Array<[number, number]>>();
  for (const e of entities) {
    if (e.type !== 'line') continue;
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
    arr.push([Math.min(t1, t2), Math.max(t1, t2)]);
    groups.set(k, arr);
  }
  let overlaps = 0;
  for (const arr of groups.values()) {
    if (arr.length < 2) continue;
    arr.sort((a, b) => a[0] - b[0]);
    let end = arr[0][1];
    for (let i = 1; i < arr.length; i++) {
      if (arr[i][0] < end - tol) overlaps += 1;
      end = Math.max(end, arr[i][1]);
    }
  }
  return overlaps;
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

export interface LaserCleanupOptions {
  /** Per-file overrides (rule id → on/off). */
  overrides?: Partial<Record<string, boolean>>;
  /** Only process these top-level entity ids (noun-first selection). */
  scopeIds?: ReadonlySet<string> | null;
}

export function cleanDocumentForLaser(
  doc: CadDocument,
  profile: LaserCleanupProfile,
  options: LaserCleanupOptions = {},
): LaserCleanupResult {
  const rules = effectiveLaserRules(profile, options.overrides);
  const units = doc.settings?.units ?? 'mm';
  const tol = Math.max(0, profile.joinToleranceMm) / mmPerUnit(units);
  const ctx: ClassifyCtx = { doc, rules, profile, tol: Math.max(tol, 1e-9) };
  const flat: FlatItem[] = [];
  flattenEntities(doc, options.scopeIds ?? null, flat);

  // Pass 1: block-name based title blocks (whole reference), types and names.
  for (const it of flat) it.cat = classifyByTypeAndName(it, ctx);
  // Pass 2: geometry heuristics on what is left.
  classifyByGeometry(flat, flat, ctx);

  const counts = emptyLaserCounts();
  const keptRaw: CadEntity[] = [];
  const keptBySource = new Map<string, CadEntity[]>();
  const removedBySource = new Map<string, number>();
  const sourceExploded = new Set<string>();
  for (const it of flat) {
    if (it.exploded) sourceExploded.add(it.sourceId);
    if (it.cat) {
      counts[it.cat] += 1;
      removedBySource.set(it.sourceId, (removedBySource.get(it.sourceId) ?? 0) + 1);
    } else {
      keptRaw.push(it.e);
      const arr = keptBySource.get(it.sourceId) ?? [];
      arr.push(it.e);
      keptBySource.set(it.sourceId, arr);
    }
  }
  const removedTopLevelIds: string[] = [];
  const partialInserts: Record<string, CadEntity[]> = {};
  for (const [id] of removedBySource) {
    const kept = keptBySource.get(id);
    if (!kept || kept.length === 0) removedTopLevelIds.push(id);
    else if (sourceExploded.has(id)) partialInserts[id] = kept;
  }

  const joined = joinContours(keptRaw, ctx.tol, profile.joinContours);
  const overlaps = countOverlaps(joined.entities, ctx.tol);
  const removedTotal = Object.values(counts).reduce((s, n) => s + n, 0);

  const warnings: string[] = [];
  if (keptRaw.length === 0) {
    warnings.push(
      flat.length === 0
        ? 'The file contains no drawable objects.'
        : 'No cut geometry left — every object matched a cleanup rule. Turn a rule off for this file (Exceptions) or add the part layer to “Keep layers”.',
    );
  }
  if (joined.open > 0) warnings.push(`${joined.open} open contour(s) — the laser path will not close (red dots in the preview).`);
  if (overlaps > 0) warnings.push(`${overlaps} overlapping line(s) — the laser would cut twice.`);
  if (counts.unsupported > 0) warnings.push(`${counts.unsupported} unsupported object(s) removed (e.g. external references, multilines) — check the preview.`);
  if (counts.duplicates > 0) warnings.push(`${counts.duplicates} duplicate object(s) removed.`);
  if (joined.maxGap > 1e-9) warnings.push(`Closed gap(s) up to ${(joined.maxGap * mmPerUnit(units)).toPrecision(2)} mm while joining.`);

  // Preview.
  const before: LaserPreviewPath[] = [];
  const byCat = new Map<LaserCategory | 'keep', string[]>();
  let bbox: BBox | null = null;
  for (const it of flat) {
    const d = entityToSvgPath(it.e, doc);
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
    removedTopLevelIds,
    partialInserts,
    rules,
    preview: { bbox, before, after, openEnds: joined.openEnds },
  };
}

export interface ParsedLaserSource {
  doc: CadDocument;
  warnings: string[];
}

/** Parse ASCII DXF text into a document for cleanup. */
export function parseDxfForLaser(text: string, fileName: string): ParsedLaserSource {
  const res = parseDxfWithStats(text, fileName);
  const warnings: string[] = [];
  if (res.skippedCount > 0) warnings.push(`${res.skippedCount} unsupported DXF entity(s) (${res.skippedTypes.slice(0, 4).join(', ')}) were not read.`);
  if (!res.hasExplicitUnits) warnings.push('The DXF does not declare units — assumed millimetres.');
  return { doc: res.doc, warnings };
}

// ---------------------------------------------------------------------------------------------
// Output writers
// ---------------------------------------------------------------------------------------------

function unitsCode(u: CadUnit): number {
  return u === 'in' ? 1 : u === 'ft' ? 2 : u === 'cm' ? 5 : u === 'm' ? 6 : 4;
}

/** Full-precision number (shortest round-trip representation). */
function num(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (Object.is(n, -0)) return '0';
  return String(n);
}

function deg(rad: number): number {
  const d = (rad * 180) / Math.PI;
  return ((d % 360) + 360) % 360;
}

/** Minimal, maximally compatible AutoCAD R12 (AC1009) ASCII DXF writer for cut geometry. */
export function writeLaserDxfR12(entities: readonly CadEntity[], units: CadUnit, out: LaserOutputOptions): { text: string; approximated: number } {
  const L: string[] = [];
  const p = (code: number, value: string | number) => {
    L.push(String(code).padStart(3, ' '));
    L.push(typeof value === 'number' ? num(value) : value);
  };
  const layer = sanitizeLayerName(out.layerName) || 'CUT';
  const pts = entities.flatMap(entityPoints);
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
  p(0, 'ENDSEC');
  p(0, 'SECTION');
  p(2, 'TABLES');
  p(0, 'TABLE');
  p(2, 'LTYPE');
  p(70, 1);
  p(0, 'LTYPE');
  p(2, 'CONTINUOUS');
  p(70, 0);
  p(3, 'Solid line');
  p(72, 65);
  p(73, 0);
  p(40, 0);
  p(0, 'ENDTAB');
  p(0, 'TABLE');
  p(2, 'LAYER');
  p(70, 2);
  for (const [name, color] of [['0', 7], [layer, out.colorAci]] as const) {
    if (name === '0' && layer === '0') continue;
    p(0, 'LAYER');
    p(2, name);
    p(70, 0);
    p(62, color);
    p(6, 'CONTINUOUS');
  }
  p(0, 'ENDTAB');
  p(0, 'ENDSEC');
  p(0, 'SECTION');
  p(2, 'ENTITIES');
  let approximated = 0;
  const head = (type: string) => {
    p(0, type);
    p(8, layer);
    p(62, 256);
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
  for (const e of entities) {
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
        if (sweep >= TWO_PI - 1e-9) {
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
      case 'ellipse':
      case 'spline': {
        approximated += 1;
        const sampled = e.type === 'ellipse' ? getCachedEllipsePoints(e, 180) : getCachedSplinePoints(e, 32);
        const closed = isClosedEntity(e, 1e-9);
        const verts = closed && sampled.length > 2 && dist(sampled[0], sampled[sampled.length - 1]) < 1e-9 ? sampled.slice(0, -1) : sampled;
        writePoly(verts.map((q) => ({ x: q.x, y: q.y })), closed);
        break;
      }
      default:
        break;
    }
  }
  p(0, 'ENDSEC');
  p(0, 'EOF');
  return { text: L.join('\r\n') + '\r\n', approximated };
}

/** Write the cleaned geometry as DXF (R12 or R2000) on one layer / one colour. */
export function writeLaserDxf(result: LaserCleanupResult, out: LaserOutputOptions, name = 'laser'): { text: string; notices: string[] } {
  const notices: string[] = [];
  if (out.format === 'R12') {
    const { text, approximated } = writeLaserDxfR12(result.kept, result.units, out);
    if (approximated > 0) notices.push(`${approximated} ellipse/spline(s) written as fine polylines (R12 has no ELLIPSE/SPLINE).`);
    return { text, notices };
  }
  const layerName = sanitizeLayerName(out.layerName) || 'CUT';
  const doc = createBlankDocument(name, result.units);
  const color = aciToHex(out.colorAci);
  doc.layers = [
    { ...doc.layers[0], name: '0' },
    { name: layerName, color, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
  ];
  doc.currentLayer = layerName;
  doc.entities = result.kept.map((e) => ({
    ...e,
    layer: layerName,
    color: 'BYLAYER',
    colorAci: undefined,
    colorTrueColor: undefined,
    linetype: 'BYLAYER',
    lineweight: -1,
    ltscale: 1,
  })) as CadEntity[];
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
export function applyLaserCleanupToDocument(doc: CadDocument, result: LaserCleanupResult): CadDocument {
  const removed = new Set(result.removedTopLevelIds);
  const entities: CadEntity[] = [];
  for (const e of doc.entities) {
    if (removed.has(e.id)) continue;
    const partial = result.partialInserts[e.id];
    if (partial) {
      for (const c of partial) entities.push({ ...c, id: createId() } as CadEntity);
      continue;
    }
    entities.push(e);
  }
  return { ...doc, entities };
}

export type { ArcEntity, EllipseEntity, SplineEntity };
