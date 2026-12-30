import { angleBetweenPoints, arcSweepCCW, bboxExpand, bboxUnion, dist, emptyBBox, intersectSegments, isBBoxValid, normalizeAngle, Point2D, polarPoint, pt, type BBox } from '@geom/index';
import {
  BlockAttrParamLink,
  BlockDefinition,
  CadDocument,
  CadEntity,
  CadUnit,
  DimensionEntity,
  DynamicBlockParam,
  EntityType,
  HatchEntity,
  InsertEntity,
  Layer,
  LayerSymbologyOverride,
  TableEntity,
  WipeoutEntity,
  XrefEntity,
} from './types';
import { tableNameKey } from './tableNames';
import { scaleBaseUnitMeta, scaleEntityForUnits } from './pasteUnits';
import { switchDimensionOverrides, switchDimStyle } from './dimensionUnits';
import { preserveMetricStyleReferences } from './dimensionStyleRef';
import { scaleLinetypeDefinition } from './linetypePatterns';
import { estimateTextWidth, leaderPointsLeft, leaderTextOrigin, TEXT_ASCENT, TEXT_DESCENT } from './textMetrics';
import { computeTableLayout } from './tableLayout';
import { applyLayerSymbologyOverride } from './xrefLayers';
import { isEntityLocked } from './colors';
import { mtextVisibleSegments } from './findReplace';
import { attributeDefKeys, computeDimensionGeometry, computeDimensionTextPos, createId, entityBBox, getEntityMetrics, insertAttributeSlots, makeBaseProps, resolveDimStyle, resolveInsertEntities, scaleEntity, transformAttributeOverrides } from './entityOps';

// ============================================================================
// FR-020: Intelligent Collision-Free Dimensioning (DIMAUTOSPACE)
// ============================================================================

const OBSTACLE_TYPES = new Set<CadEntity['type']>(['text', 'mtext', 'table', 'arctext', 'tolerance']);

/**
 * What a dimension text must also keep clear of besides other dimensions: every shown text, note, table, leader and
 * GD&T frame, the texts and attributes inside blocks, and each block as a whole (a title block) — the whole block
 * only for dimensions that do not measure something inside it, so a sheet frame drawn as one block does not
 * block every dimension on the sheet.
 */
function dimensionTextObstacles(doc: CadDocument, shown: (layer: string) => boolean): {
  texts: BBox[]; blocks: BBox[]; segments: Array<[Point2D, Point2D]>;
} {
  const texts: BBox[] = [];
  const blocks: BBox[] = [];
  const segments: Array<[Point2D, Point2D]> = [];
  const add = (e: CadEntity) => {
    if (e.type === 'leader') {
      // A leader is its lines and its note, not the whole box around them (same note size as entityBBox).
      for (const branch of [e.points, ...(e.extraLeaders ?? [])]) {
        for (let i = 1; i < branch.length; i++) segments.push([branch[i - 1], branch[i]]);
      }
      const last = e.points[e.points.length - 1];
      if (e.text && last) {
        const th = Math.max(0.1, e.textHeight || 2.5);
        // On the side the text is aligned to: right-aligned before the last point when the leader points left.
        const left = leaderPointsLeft(e.points);
        const at = leaderTextOrigin(last, th, left);
        const w = Math.max(th, estimateTextWidth(e.text, th));
        texts.push({ minX: left ? at.x - w : last.x, minY: at.y - th * TEXT_DESCENT, maxX: left ? last.x : at.x + w, maxY: at.y + th * TEXT_ASCENT });
      }
    } else if (OBSTACLE_TYPES.has(e.type)) {
      const b = entityBBox(e, doc);
      if (isBBoxValid(b)) texts.push(b);
    }
  };
  for (const e of doc.entities) {
    if (e.visible === false || !shown(e.layer)) continue;
    if (e.type === 'insert') {
      const whole = entityBBox(e, doc);
      if (isBBoxValid(whole)) blocks.push(whole);
      for (const c of resolveInsertEntities(e, doc)) if (c.visible !== false) add(c);
    } else {
      add(e);
    }
  }
  return { texts, blocks, segments };
}

const insideBox = (p: Point2D, b: BBox) => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;

/** Does the segment a–b touch the box (clipped against it, Liang–Barsky)? */
function segmentTouchesBox(a: Point2D, b: Point2D, box: BBox): boolean {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - box.minX], [dx, box.maxX - a.x], [-dy, a.y - box.minY], [dy, box.maxY - a.y]]) {
    if (Math.abs(p) < 1e-12) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return true;
}

export function resolveDimensionCollisions(
  doc: CadDocument,
  minSpacing?: number,
  /** Only these dimensions may move; the others stay put and act as obstacles (default: all move). */
  movable?: (d: DimensionEntity) => boolean,
): { doc: CadDocument; adjustedCount: number; unresolvedCount: number; unresolvedIds: string[] } {
  // Dimensions on hidden or frozen layers are neither moved nor obstacles (nothing visible overlaps them).
  const shown = (layer: string) => {
    const l = doc.layers.find((x) => x.name === layer);
    return !l || (l.visible !== false && !l.frozen);
  };
  const all = doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension' && e.visible !== false && shown(e.layer));
  // Place short dimensions first. Longer enclosing dimensions then move outside their extension lines.
  // Fixed dimensions remain obstacles, including dimensions outside the selected set.
  const dims = [...all].sort((a, b) => {
    const fixedA = movable && !movable(a) ? 1 : 0;
    const fixedB = movable && !movable(b) ? 1 : 0;
    return fixedB - fixedA || computeDimensionGeometry(a, doc).value - computeDimensionGeometry(b, doc).value;
  });
  if (dims.length === 0) return { doc, adjustedCount: 0, unresolvedCount: 0, unresolvedIds: [] };
  // Texts, tables, leaders and blocks never move; a dimension text is only placed where it is clear of them too.
  const obstacles = dimensionTextObstacles(doc, shown);
  if (dims.length < 2 && obstacles.texts.length === 0 && obstacles.blocks.length === 0 && obstacles.segments.length === 0) {
    return { doc, adjustedCount: 0, unresolvedCount: 0, unresolvedIds: [] };
  }

  interface PlacedLabelBox {
    x: number;
    y: number;
    w: number;
    h: number;
    ux: number;
    uy: number;
    rw: number;
    rh: number;
  }
  const boxesOverlap = (a: PlacedLabelBox, b: PlacedLabelBox): boolean => {
    if (Math.abs(a.x - b.x) >= (a.w + b.w) * 0.5 || Math.abs(a.y - b.y) >= (a.h + b.h) * 0.5) return false;
    // Axis-aligned labels already resolved by AABB check above.
    if ((Math.abs(a.uy) < 1e-6 || Math.abs(a.ux) < 1e-6) && (Math.abs(b.uy) < 1e-6 || Math.abs(b.ux) < 1e-6)) return true;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const ahw = a.rw * 0.5;
    const ahh = a.rh * 0.5;
    const bhw = b.rw * 0.5;
    const bhh = b.rh * 0.5;
    if (Math.abs(dx * a.ux + dy * a.uy) >= ahw + bhw * Math.abs(b.ux * a.ux + b.uy * a.uy) + bhh * Math.abs(-b.uy * a.ux + b.ux * a.uy)) return false;
    if (Math.abs(dx * -a.uy + dy * a.ux) >= ahh + bhw * Math.abs(b.ux * -a.uy + b.uy * a.ux) + bhh * Math.abs(b.uy * a.uy + b.ux * a.ux)) return false;
    if (Math.abs(dx * b.ux + dy * b.uy) >= bhw + ahw * Math.abs(a.ux * b.ux + a.uy * b.uy) + ahh * Math.abs(-a.uy * b.ux + a.ux * b.uy)) return false;
    if (Math.abs(dx * -b.uy + dy * b.ux) >= bhh + ahw * Math.abs(a.ux * -b.uy + a.uy * b.ux) + ahh * Math.abs(a.uy * b.uy + a.ux * b.ux)) return false;
    return true;
  };
  const placed: PlacedLabelBox[] = [];
  const placedLines: Array<{ geometry: ReturnType<typeof computeDimensionGeometry>; direction: Point2D; dim: DimensionEntity }> = [];
  const updates = new Map<string, Point2D>();
  const unresolvedIds: string[] = [];
  let adjustedCount = 0;
  let unresolvedCount = 0;

  const arcChords = (arc: NonNullable<ReturnType<typeof computeDimensionGeometry>['arc']>, steps = 12): Array<[Point2D, Point2D]> => {
    const sweep = arcSweepCCW(arc.startAngle, arc.endAngle);
    const segs: Array<[Point2D, Point2D]> = [];
    let prev = polarPoint(arc.center, arc.radius, arc.startAngle);
    for (let s = 1; s <= steps; s++) {
      const next = polarPoint(arc.center, arc.radius, arc.startAngle + (sweep * s) / steps);
      segs.push([prev, next]);
      prev = next;
    }
    return segs;
  };
  const pointInSweptSector = (
    p: Point2D,
    arc0: NonNullable<ReturnType<typeof computeDimensionGeometry>['arc']>,
    arc1: NonNullable<ReturnType<typeof computeDimensionGeometry>['arc']>,
  ): boolean => {
    const r = dist(arc1.center, p);
    if (r <= arc0.radius + 1e-6 || r >= arc1.radius - 1e-6) return false;
    const sweep = arcSweepCCW(arc1.startAngle, arc1.endAngle);
    const rel = normalizeAngle(angleBetweenPoints(arc1.center, p) - arc1.startAngle);
    return rel <= sweep + 1e-6;
  };
  const sameCenter = (a: Point2D, b: Point2D) => dist(a, b) < 1e-3;

  for (const d of dims) {
    const ds = resolveDimStyle(d, doc);
    const effScale = Math.max(1e-4, d.dimScale ?? ds.scale ?? 1);
    const th = Math.max(1e-4, ds.textHeight * effScale);
    const step = minSpacing !== undefined && minSpacing > 0 ? minSpacing : th * 2.2;
    // Collisions are checked where the text is DRAWN (the renderer centres it on the dimension line, which
    // is not always textPos), with the size of the label actually shown. Moving still steps textPos.
    const drawnBox = (x: number, y: number): PlacedLabelBox => {
      const g = computeDimensionGeometry(x === d.textPos.x && y === d.textPos.y ? d : { ...d, textPos: pt(x, y) }, doc);
      const c = computeDimensionTextPos(g, th);
      // Shown capitals are the text height; the box keeps the same margin around them as before (×1.75).
      const tw = th * Math.max(3.5, Math.max(3, g.label.length) * 0.9);
      const tH = th * 1.75;
      const ux = Math.cos(g.textAngle);
      const uy = Math.sin(g.textAngle);
      const cs = Math.abs(ux), sn = Math.abs(uy);
      return { x: c.x, y: c.y, w: tw * cs + tH * sn, h: tw * sn + tH * cs, ux, uy, rw: tw, rh: tH };
    };

    let tx = d.textPos.x;
    let ty = d.textPos.y;
    let box = drawnBox(tx, ty);
    // Obstacles this dimension can reach (all candidate positions lie within 32 steps of its text).
    const reach = step * 33 + Math.max(box.w, box.h);
    const near = (o: BBox) => o.maxX >= d.textPos.x - reach && o.minX <= d.textPos.x + reach && o.maxY >= d.textPos.y - reach && o.minY <= d.textPos.y + reach;
    const fixedBoxes = [
      ...obstacles.texts.filter(near),
      ...obstacles.blocks.filter((o) => near(o) && !insideBox(d.p1, o) && !insideBox(d.p2, o)),
    ];
    const fixedSegments = obstacles.segments.filter(([a, b]) => near({ minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) }));
    const hitsFixed = (b: { x: number; y: number; w: number; h: number }) => {
      const lb = { minX: b.x - b.w * 0.5, minY: b.y - b.h * 0.5, maxX: b.x + b.w * 0.5, maxY: b.y + b.h * 0.5 };
      return fixedBoxes.some((o) => lb.maxX > o.minX && lb.minX < o.maxX && lb.maxY > o.minY && lb.minY < o.maxY) ||
        fixedSegments.some(([p, q]) => segmentTouchesBox(p, q, lb));
    };
    const collidesAt = (b: PlacedLabelBox) =>
      hitsFixed(b) || placed.some((p) => boxesOverlap(b, p));
    // A moved dimension line or arc must not run through a text either (the label alone is not enough).
    const lineHitsFixed = (g: ReturnType<typeof computeDimensionGeometry>) => {
      if (!g.arc) return fixedBoxes.some((o) => segmentTouchesBox(g.dimLineStart, g.dimLineEnd, o));
      const strokes = [...arcChords(g.arc), ...extensions(g)];
      return fixedBoxes.some((o) => strokes.some(([a, b]) => segmentTouchesBox(a, b, o)));
    };
    const arcIntrudesOnNeighbor = (g: ReturnType<typeof computeDimensionGeometry>) => {
      if (!g.arc || !g0.arc) return false;
      const gArc = g.arc;
      const gArcChords = arcChords(gArc);
      const gStrokes = [...gArcChords, ...extensions(g)];
      for (let pi = 0; pi < placedLines.length; pi++) {
        const pl = placedLines[pi];
        const concentric = Boolean(pl.geometry.arc && sameCenter(pl.geometry.arc.center, gArc.center));
        const pb = placed[pi];
        const pBox: BBox = { minX: pb.x - pb.w * 0.5, minY: pb.y - pb.h * 0.5, maxX: pb.x + pb.w * 0.5, maxY: pb.y + pb.h * 0.5 };
        if (concentric) {
          // Concentric angular/arc dimensions share radial extension lines from their common vertex; only reject
          // if the moved arc itself slices through the inner dimension's label box.
          if (gArcChords.some(([a, b]) => segmentTouchesBox(a, b, pBox))) return true;
          continue;
        }
        if (gStrokes.some(([a, b]) => segmentTouchesBox(a, b, pBox))) return true;
        if (pointInSweptSector({ x: pb.x, y: pb.y }, g0.arc, gArc)) return true;
        const pStrokes: Array<[Point2D, Point2D]> = [
          ...(pl.geometry.arc ? arcChords(pl.geometry.arc) : [[pl.geometry.dimLineStart, pl.geometry.dimLineEnd] as [Point2D, Point2D]]),
          ...extensions(pl.geometry),
        ];
        for (const [a1, b1] of gStrokes) {
          for (const [a2, b2] of pStrokes) {
            const hit = intersectSegments(a1, b1, a2, b2);
            if (hit && hit.t1 > 1e-6 && hit.t1 < 1 - 1e-6 && hit.t2 > 1e-6 && hit.t2 < 1 - 1e-6) return true;
          }
        }
      }
      // Do not expand an angular/arc dimension across another (non-concentric) dimension's anchor points either.
      for (const other of dims) {
        if (other.id === d.id) continue;
        if (other.dimType === d.dimType && sameCenter(other.p1, gArc.center)) continue;
        if (pointInSweptSector(other.p1, g0.arc, gArc) || pointInSweptSector(other.p2, g0.arc, gArc)) return true;
      }
      return false;
    };

    // Move direction: away from the measured object — the normal of the dimension line (linear/aligned) or
    // radially (angular/arc). The text point also decides what is measured (auto horizontal/vertical, the
    // angular sector), so a position is only used when the dimension still shows the same value.
    const g0 = computeDimensionGeometry(d, doc);
    let dir = { x: 0, y: 1 };
    if (g0.arc) {
      const vx = d.textPos.x - g0.arc.center.x, vy = d.textPos.y - g0.arc.center.y;
      const len = Math.hypot(vx, vy);
      if (len > 1e-9) dir = { x: vx / len, y: vy / len };
    } else {
      const lx = g0.dimLineEnd.x - g0.dimLineStart.x, ly = g0.dimLineEnd.y - g0.dimLineStart.y;
      const len = Math.hypot(lx, ly);
      if (len > 1e-9) {
        dir = { x: -ly / len, y: lx / len };
        const side = (d.textPos.x - d.p1.x) * dir.x + (d.textPos.y - d.p1.y) * dir.y;
        if (side < 0) dir = { x: -dir.x, y: -dir.y };
      } else {
        const isVert =
          d.linearDir === 'vertical' ||
          (d.linearDir !== 'horizontal' && Math.abs(d.p2.y - d.p1.y) > Math.abs(d.p2.x - d.p1.x) * 1.5);
        dir = isVert ? { x: 1, y: 0 } : { x: 0, y: 1 };
      }
    }

    let moved = false;
    const fixed = movable ? !movable(d) : false;
    const extensions = (g: ReturnType<typeof computeDimensionGeometry>): Array<[Point2D, Point2D]> => [
      ...(g.ext1Start && g.ext1End ? [[g.ext1Start, g.ext1End] as [Point2D, Point2D]] : []),
      ...(g.ext2Start && g.ext2End ? [[g.ext2Start, g.ext2End] as [Point2D, Point2D]] : []),
    ];
    const crosses = (g: ReturnType<typeof computeDimensionGeometry>) => placedLines.some((p) => {
      if (g.arc || p.geometry.arc || dir.x * p.direction.x + dir.y * p.direction.y < 1 - 1e-6) return false;
      const hits = (line: ReturnType<typeof computeDimensionGeometry>, ext: ReturnType<typeof computeDimensionGeometry>) =>
        extensions(ext).some(([a, b]) => {
          const hit = intersectSegments(line.dimLineStart, line.dimLineEnd, a, b);
          return hit && hit.t1 > 1e-3 && hit.t1 < 1 - 1e-3 && hit.t2 > 1e-3 && hit.t2 < 1 - 1e-3;
        });
      return hits(g, p.geometry) || hits(p.geometry, g);
    });
    let geometry = g0;
    let resolved = !collidesAt(box) && !crosses(geometry);
    // Always outward, away from the measured geometry (never into the part), and only to a position where the
    // dimension still measures the same thing.
    for (let k = 1; !fixed && !resolved && k <= 32; k++) {
      const cx = d.textPos.x + dir.x * step * k;
      const cy = d.textPos.y + dir.y * step * k;
      const g = computeDimensionGeometry({ ...d, textPos: pt(cx, cy) }, doc);
      if (g.label !== g0.label || Math.abs(g.value - g0.value) > 1e-9 * Math.max(1, Math.abs(g0.value))) continue;
      const b = drawnBox(cx, cy);
      if (collidesAt(b) || crosses(g) || lineHitsFixed(g) || arcIntrudesOnNeighbor(g)) continue;
      tx = cx;
      ty = cy;
      box = b;
      geometry = g;
      moved = true;
      resolved = true;
    }
    if (!resolved) {
      unresolvedIds.push(d.id);
      if (!fixed) unresolvedCount++;
    }

    placed.push(box);
    placedLines.push({ geometry, direction: dir, dim: d });
    if (moved) {
      adjustedCount++;
      updates.set(d.id, pt(tx, ty));
    }
  }

  if (adjustedCount === 0) return { doc, adjustedCount: 0, unresolvedCount, unresolvedIds };
  const entities = doc.entities.map((e) => {
    const nextPos = updates.get(e.id);
    if (nextPos && e.type === 'dimension') {
      const dx = nextPos.x - e.textPos.x, dy = nextPos.y - e.textPos.y;
      // A moved value goes along with its dimension line (maal-tekst-udenfor-01).
      return {
        ...e,
        textPos: nextPos,
        ...(e.userTextPos ? { userTextPos: pt(e.userTextPos.x + dx, e.userTextPos.y + dy) } : {}),
        ...(e.breaks ? { breaks: e.breaks.map((p) => pt(p.x + dx, p.y + dy)) } : {}),
      };
    }
    return e;
  });
  return { doc: { ...doc, entities }, adjustedCount, unresolvedCount, unresolvedIds };
}

// ============================================================================
// Automatic Object Numbering & Renumbering (TCOUNT / RENUMBER)
// ============================================================================

export type TcountPlacementMode = 'overwrite' | 'prefix' | 'suffix';

export interface AutoNumberOptions {
  prefix?: string;
  suffix?: string;
  start?: number;
  step?: number;
  padZeros?: number;
  order?: 'x' | 'y' | 'select';
  mode?: TcountPlacementMode;
  attributeTag?: string;
  /** Evaluates dynamic field text (`%<\AcVar ...>%` / `{{...}}`) to what is shown on screen. */
  resolveField?: (expr: string, doc: CadDocument, entity: CadEntity) => string;
}

export interface AutoNumberResult {
  doc: CadDocument;
  numberedCount: number;
  labels: string[];
  skippedLockedCount: number;
  skippedNoAttrCount: number;
  flattenedFieldCount: number;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasFieldToken(text: string): boolean {
  return text.includes('%<') || text.includes('{{');
}

/**
 * First visible, non-constant attribute of an `InsertEntity` in block order (matching ATTEDIT/Properties).
 * Returns null when the block has no visible editable attribute (or attributes are suppressed); never invents `TAG`.
 */
export function firstVisibleBlockAttribute(
  insert: InsertEntity,
  doc: CadDocument,
  explicitTag?: string,
): { key: string; value: string } | null {
  const blk = Object.prototype.hasOwnProperty.call(doc.blocks, insert.blockName) ? doc.blocks[insert.blockName] : undefined;
  if (blk?.suppressAttributes) return null;
  const slots = insertAttributeSlots(insert, blk);
  const slotByKey = new Map(slots.filter((s) => !s.extra).map((s) => [s.key, s]));
  const ordered = [
    ...attributeDefKeys(blk?.attDefs).map(({ key, def }) =>
      slotByKey.get(key) ?? { key, tag: def.tag, def, value: '', stored: false, extra: false, constant: false, shown: true },
    ),
    ...slots.filter((s) => s.extra && s.shown),
  ];
  const visibleEditable = ordered.filter((s) => {
    if (!s.shown || s.constant) return false;
    const ov = insert.attributeOverrides && Object.prototype.hasOwnProperty.call(insert.attributeOverrides, s.key)
      ? insert.attributeOverrides[s.key]
      : undefined;
    return !(ov?.invisible ?? s.def.invisible);
  });
  if (visibleEditable.length === 0) return null;
  if (explicitTag !== undefined) {
    const exact = visibleEditable.find((s) => s.key === explicitTag || s.tag === explicitTag)
      ?? visibleEditable.find((s) => s.key.toUpperCase() === explicitTag.toUpperCase() || s.tag.toUpperCase() === explicitTag.toUpperCase());
    return exact ? { key: exact.key, value: exact.value } : null;
  }
  return { key: visibleEditable[0].key, value: visibleEditable[0].value };
}

/** Plain visible text of a raw MTEXT string (formatting codes stripped, paragraph breaks as `\n`). */
function mtextPlainVisibleText(raw: string): string {
  const segs = mtextVisibleSegments(raw);
  let out = '';
  for (let i = 0; i < segs.length; i++) {
    if (i > 0 && segs[i].breakBefore) out += '\n';
    out += segs[i].text;
  }
  return out;
}

/**
 * Visible text currently shown on screen for a TCOUNT target, or null when the entity cannot be numbered
 * (unsupported type, locked layer, or block with no visible editable attribute).
 */
export function tcountTargetDisplayText(
  entity: CadEntity,
  doc: CadDocument,
  resolveField?: AutoNumberOptions['resolveField'],
  attributeTag?: string,
): string | null {
  if (isEntityLocked(entity, doc)) return null;
  if (entity.type === 'text') {
    if (entity.fieldExpr || hasFieldToken(entity.text)) {
      return resolveField ? resolveField(entity.fieldExpr || entity.text, doc, entity) : entity.text;
    }
    return entity.text;
  }
  if (entity.type === 'mtext') {
    if (entity.fieldExpr || hasFieldToken(entity.text)) {
      const resolved = resolveField ? resolveField(entity.fieldExpr || entity.text, doc, entity) : entity.text;
      return mtextPlainVisibleText(resolved);
    }
    return mtextPlainVisibleText(entity.text);
  }
  if (entity.type === 'leader') return entity.text;
  if (entity.type === 'insert') {
    const slot = firstVisibleBlockAttribute(entity, doc, attributeTag);
    if (!slot) return null;
    return hasFieldToken(slot.value) && resolveField ? resolveField(slot.value, doc, entity) : slot.value;
  }
  return null;
}

/** True when a label is empty or already a pure number (so Replace is the sensible default). */
export function isTcountEmptyOrNumber(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === '' || /^[#№]?\d+(?:[.,]\d+)?\.?$/.test(trimmed);
}

/**
 * Default placement mode for TCOUNT: `overwrite` when every eligible target is empty or a pure number,
 * otherwise `prefix` (Before) so existing component names are never lost.
 */
export function tcountDefaultMode(
  doc: CadDocument,
  entityIds: readonly string[],
  resolveField?: AutoNumberOptions['resolveField'],
  attributeTag?: string,
): 'prefix' | 'overwrite' {
  const idSet = new Set(entityIds);
  let eligibleCount = 0;
  for (const e of doc.entities) {
    if (!idSet.has(e.id)) continue;
    const shown = tcountTargetDisplayText(e, doc, resolveField, attributeTag);
    if (shown === null) continue;
    eligibleCount++;
    if (!isTcountEmptyOrNumber(shown)) return 'prefix';
  }
  return eligibleCount > 0 ? 'overwrite' : 'prefix';
}

function dedupTokenSource(lbl: string, prefix: string, suffix: string): string {
  // With a non-empty prefix or suffix (e.g. "P-1", "D-01"), match any number in that same numbering series
  // so re-numbering replaces the previous tag cleanly. With bare numbers ("1", "2"), match only the exact
  // generated number so unrelated leading measurements such as "100 mm" are never stripped.
  return prefix !== '' || suffix !== ''
    ? `${escapeRegExp(prefix)}-?\\d+${escapeRegExp(suffix)}`
    : escapeRegExp(lbl);
}

function applyNumberToPlainText(
  existing: string,
  lbl: string,
  mode: TcountPlacementMode,
  prefix: string,
  suffix: string,
): string {
  if (mode === 'overwrite') return lbl;
  const tokenSrc = dedupTokenSource(lbl, prefix, suffix);
  if (mode === 'prefix') {
    const re = /\s$/.test(lbl)
      ? new RegExp(`^${tokenSrc}`)
      : new RegExp(`^${tokenSrc}(?:\\s+|$)`);
    const rest = existing.replace(re, '');
    if (!rest) return lbl;
    const sep = /\s$/.test(lbl) || /^\s/.test(rest) ? '' : ' ';
    return `${lbl}${sep}${rest}`;
  }
  const re = /^\s/.test(lbl)
    ? new RegExp(`${tokenSrc}$`)
    : new RegExp(`(?:^|\\s+)${tokenSrc}$`);
  const rest = existing.replace(re, '');
  if (!rest) return lbl;
  const sep = /\s$/.test(rest) || /^\s/.test(lbl) ? '' : ' ';
  return `${rest}${sep}${lbl}`;
}

function escapeMTextReplacement(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}');
}

function countUnclosedMTextBraces(str: string): number {
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === '\\' && i + 1 < str.length) {
      i++;
      continue;
    }
    if (str[i] === '{') depth++;
    else if (str[i] === '}' && depth > 0) depth--;
  }
  return depth;
}

function applyNumberToMText(
  raw: string,
  lbl: string,
  mode: TcountPlacementMode,
  prefix: string,
  suffix: string,
): string {
  const escLbl = escapeMTextReplacement(lbl);
  const segs = mtextVisibleSegments(raw);
  const chars: Array<{ ch: string; start: number; end: number }> = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (i > 0 && seg.breakBefore) chars.push({ ch: '\n', start: -1, end: -1 });
    for (let j = 0; j < seg.text.length; j++) {
      chars.push({
        ch: seg.text[j],
        start: seg.starts ? seg.starts[j] : seg.offset + j,
        end: seg.ends ? seg.ends[j] : seg.offset + j + 1,
      });
    }
  }
  if (chars.length === 0) {
    if (!raw) return escLbl;
    const closeTail = /(?:\\[lo]|})+$/i.exec(raw);
    const at = closeTail ? closeTail.index : raw.length;
    return `${raw.slice(0, at)}${escLbl}${raw.slice(at)}`;
  }

  const first = chars[0];
  const last = chars[chars.length - 1];

  if (mode === 'overwrite') {
    const middle = raw.slice(first.start, last.end);
    if (!/[{}\n\r]|\\P/.test(middle)) {
      return `${raw.slice(0, first.start)}${escLbl}${raw.slice(last.end)}`;
    }
    const lead = raw.slice(0, first.start);
    return `${lead}${escLbl}${'}'.repeat(countUnclosedMTextBraces(lead))}`;
  }

  const visibleText = chars.map((c) => c.ch).join('');
  const tokenSrc = dedupTokenSource(lbl, prefix, suffix);

  if (mode === 'prefix') {
    const re = /\s$/.test(lbl)
      ? new RegExp(`^${tokenSrc}`)
      : new RegExp(`^${tokenSrc}(?:[ \\t]+|(?=\\n|$))`);
    const m = re.exec(visibleText);
    if (m && m[0].length > 0) {
      const k = m[0].length;
      const spanStart = chars[0].start;
      const spanEnd = chars[k - 1].end;
      const hasSameLineRest = k < chars.length && chars[k].ch !== '\n';
      const sep = hasSameLineRest && !/\s$/.test(lbl) && !/^\s/.test(chars[k].ch) ? ' ' : '';
      return `${raw.slice(0, spanStart)}${escLbl}${sep}${raw.slice(spanEnd)}`;
    }
    const sep = !/\s$/.test(lbl) && !/^\s/.test(first.ch) ? ' ' : '';
    return `${raw.slice(0, first.start)}${escLbl}${sep}${raw.slice(first.start)}`;
  }

  const re = /^\s/.test(lbl)
    ? new RegExp(`${tokenSrc}$`)
    : new RegExp(`(?:[ \\t]+|(?<=^|\\n))${tokenSrc}$`);
  const m = re.exec(visibleText);
  if (m && m[0].length > 0) {
    const matchStart = m.index;
    const spanStart = chars[matchStart].start;
    const spanEnd = last.end;
    const hasSameLineBefore = matchStart > 0 && chars[matchStart - 1].ch !== '\n';
    const sep = hasSameLineBefore && !/^\s/.test(lbl) && !/\s$/.test(chars[matchStart - 1].ch) ? ' ' : '';
    return `${raw.slice(0, spanStart)}${sep}${escLbl}${raw.slice(spanEnd)}`;
  }
  const sep = !/^\s/.test(lbl) && !/\s$/.test(last.ch) ? ' ' : '';
  return `${raw.slice(0, last.end)}${sep}${escLbl}${raw.slice(last.end)}`;
}

export function autoNumberEntities(
  doc: CadDocument,
  entityIds: readonly string[],
  opts: AutoNumberOptions = {},
): AutoNumberResult {
  const prefix = opts.prefix ?? '';
  const suffix = opts.suffix ?? '';
  const start = opts.start ?? 1;
  const step = opts.step ?? 1;
  const pad = Math.min(8, Math.max(0, Math.floor(opts.padZeros ?? 0)));
  const order = opts.order ?? 'x';
  const mode: TcountPlacementMode = opts.mode ?? 'overwrite';

  const idSet = new Set(entityIds);
  const eligible: CadEntity[] = [];
  const blockSlots = new Map<string, { key: string; value: string }>();
  let skippedLockedCount = 0;
  let skippedNoAttrCount = 0;

  for (const e of doc.entities) {
    if (!idSet.has(e.id)) continue;
    if (e.type !== 'text' && e.type !== 'mtext' && e.type !== 'leader' && e.type !== 'insert') continue;
    if (isEntityLocked(e, doc)) {
      skippedLockedCount++;
      continue;
    }
    if (e.type === 'insert') {
      const slot = firstVisibleBlockAttribute(e, doc, opts.attributeTag);
      if (!slot) {
        skippedNoAttrCount++;
        continue;
      }
      blockSlots.set(e.id, slot);
    }
    eligible.push(e);
  }

  if (eligible.length === 0) {
    return { doc, numberedCount: 0, labels: [], skippedLockedCount, skippedNoAttrCount, flattenedFieldCount: 0 };
  }

  const ordered = [...eligible];
  if (order === 'x') {
    ordered.sort((a, b) => {
      const ba = entityBBox(a, doc);
      const bb = entityBBox(b, doc);
      return ba.minX - bb.minX || bb.maxY - ba.maxY;
    });
  } else if (order === 'y') {
    ordered.sort((a, b) => {
      const ba = entityBBox(a, doc);
      const bb = entityBBox(b, doc);
      return bb.maxY - ba.maxY || ba.minX - bb.minX;
    });
  } else {
    const idxMap = new Map(entityIds.map((id, i) => [id, i]));
    ordered.sort((a, b) => (idxMap.get(a.id) ?? 0) - (idxMap.get(b.id) ?? 0));
  }

  const labelMap = new Map<string, string>();
  const labels: string[] = [];
  ordered.forEach((ent, i) => {
    const numStr = String(start + i * step).padStart(pad, '0');
    const lbl = `${prefix}${numStr}${suffix}`;
    labelMap.set(ent.id, lbl);
    labels.push(lbl);
  });

  let flattenedFieldCount = 0;
  const entities = doc.entities.map((e) => {
    const lbl = labelMap.get(e.id);
    if (lbl === undefined) return e;
    if (e.type === 'text') {
      if (e.fieldExpr || hasFieldToken(e.text)) {
        flattenedFieldCount++;
        const displayed = opts.resolveField ? opts.resolveField(e.fieldExpr || e.text, doc, e) : e.text;
        const nextText = applyNumberToPlainText(displayed, lbl, mode, prefix, suffix);
        const { fieldExpr: _fieldExpr, ...rest } = e;
        return { ...rest, text: nextText };
      }
      return { ...e, text: applyNumberToPlainText(e.text, lbl, mode, prefix, suffix) };
    }
    if (e.type === 'mtext') {
      if (e.fieldExpr || hasFieldToken(e.text)) {
        flattenedFieldCount++;
        const displayed = opts.resolveField ? opts.resolveField(e.fieldExpr || e.text, doc, e) : e.text;
        const nextText = applyNumberToMText(displayed, lbl, mode, prefix, suffix);
        const { fieldExpr: _fieldExpr, ...rest } = e;
        return { ...rest, text: nextText };
      }
      return { ...e, text: applyNumberToMText(e.text, lbl, mode, prefix, suffix) };
    }
    if (e.type === 'leader') {
      return { ...e, text: applyNumberToPlainText(e.text, lbl, mode, prefix, suffix) };
    }
    if (e.type === 'insert') {
      const slot = blockSlots.get(e.id);
      if (!slot) return e;
      const curVal = hasFieldToken(slot.value) && opts.resolveField
        ? opts.resolveField(slot.value, doc, e)
        : slot.value;
      const nextVal = applyNumberToPlainText(curVal, lbl, mode, prefix, suffix);
      return { ...e, attributes: { ...(e.attributes ?? {}), [slot.key]: nextVal } };
    }
    return e;
  });

  return { doc: { ...doc, entities }, numberedCount: ordered.length, labels, skippedLockedCount, skippedNoAttrCount, flattenedFieldCount };
}

// ============================================================================
// FR-022: Bidirectional Live Worksheets (Vectorworks-style)
// ============================================================================

export function createLiveWorksheet(
  doc: CadDocument,
  position: Point2D,
  options?: {
    title?: string;
    filterTypes?: EntityType[];
    filterLayer?: string;
    columns?: string[];
    omitEmptyLabel?: boolean;
    textHeight?: number;
  },
): TableEntity {
  const requestedColumns = options?.columns ?? ['ID', 'Type', 'Layer', 'Label', 'Length', 'Area'];
  const matching = doc.entities.filter((e) => {
    if (e.type === 'table') return false;
    // Engraving strokes from STROKEFONT (group "stroke_*") are text, not parts — also on Refresh.
    if (e.groupId?.startsWith('stroke_')) return false;
    if (options?.filterTypes && options.filterTypes.length > 0 && !options.filterTypes.includes(e.type)) return false;
    if (options?.filterLayer && e.layer.toLowerCase() !== options.filterLayer.toLowerCase()) return false;
    return true;
  });

  const rows: string[][] = [requestedColumns.slice()];
  const rowEntityIds: string[] = [];
  for (const e of matching) {
    rowEntityIds.push(e.id);
    rows.push(formatWorksheetRow(e, doc, requestedColumns));
  }
  const labelIndex = requestedColumns.indexOf('Label');
  const deferredLabel = options?.omitEmptyLabel && labelIndex >= 0 && rows.every((row, i) => i === 0 || !row[labelIndex].trim());
  if (deferredLabel) {
    for (const row of rows) row.splice(labelIndex, 1);
  }
  const columns = rows[0];

  const h =
    options?.textHeight !== undefined && Number.isFinite(options.textHeight) && options.textHeight > 0
      ? Math.max(0.001, options.textHeight)
      : (doc.settings.textHeight || 10);
  const title = options?.title ?? 'LIVE WORKSHEET';
  const layout = computeTableLayout(rows, h, { title });
  return {
    ...makeBaseProps(doc),
    type: 'table',
    position: { ...position },
    title,
    rows: rows.length,
    cols: columns.length,
    colWidths: layout.colWidths,
    rowHeights: layout.rowHeights,
    cells: rows,
    textHeight: h,
    worksheetBinding: {
      filterTypes: options?.filterTypes,
      filterLayer: options?.filterLayer,
      columns,
      ...(deferredLabel ? { deferredLabel: true } : {}),
      bidirectional: true,
      rowEntityIds,
    },
  };
}

function formatWorksheetRow(e: CadEntity, doc: CadDocument, columns: readonly string[]): string[] {
  const m = getEntityMetrics(e, doc);
  let insertAttrs: Record<string, string> | undefined;
  if (e.type === 'insert') {
    const blk = Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName) ? doc.blocks[e.blockName] : undefined;
    insertAttrs = blk
      ? Object.fromEntries(insertAttributeSlots(e, blk).filter((s) => s.shown).map((s) => [s.key, s.value]))
      : (e.attributes ?? {});
  }
  return columns.map((col) => {
    const k = col.toLowerCase();
    if (k === 'id') return e.id;
    if (k === 'type') return e.type;
    if (k === 'layer') return e.layer;
    if (k === 'color') return e.color;
    if (k === 'label' || k === 'text') {
      if (e.type === 'text' || e.type === 'mtext' || e.type === 'leader') return e.text;
      if (e.type === 'insert') return insertAttrs?.TAG ?? insertAttrs?.NAME ?? e.blockName;
      return e.cutListMeta?.partName ?? '';
    }
    if (k === 'block' || k === 'blockname') return e.type === 'insert' ? e.blockName : '';
    if (k === 'length') return Number((m.length ?? m.perimeter ?? 0).toFixed(2)).toString();
    if (k === 'area') return Number((m.area ?? 0).toFixed(2)).toString();
    if (e.type === 'insert' && insertAttrs && Object.prototype.hasOwnProperty.call(insertAttrs, col)) return insertAttrs[col];
    return '';
  });
}

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isValidCadColorInput(val: string): boolean {
  const s = val.trim();
  if (!s) return false;
  const up = s.toUpperCase();
  if (up === 'BYLAYER' || up === 'BYBLOCK') return true;
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s)) return true;
  return /^[a-z]{3,20}$/i.test(s);
}

export function refreshLiveWorksheet(doc: CadDocument, tableId: string): CadDocument {
  const tbl = doc.entities.find((e): e is TableEntity => e.id === tableId && e.type === 'table');
  if (!tbl || !tbl.worksheetBinding) return doc;
  const binding = tbl.worksheetBinding;
  // Early preview worksheets hid Label without storing a flag. Their binding identifies
  // the four-column layout even if the display title was renamed or re-encoded.
  const deferredLabel = binding.deferredLabel ?? (binding.columns.join('|') === 'Type|Layer|Length|Area');
  const rebuilt = createLiveWorksheet(doc, tbl.position, {
    title: tbl.title,
    filterTypes: binding.filterTypes,
    filterLayer: binding.filterLayer,
    // Append the label column when it becomes meaningful so existing column indices stay valid.
    columns: deferredLabel ? [...binding.columns, 'Label'] : binding.columns,
    omitEmptyLabel: deferredLabel,
    textHeight: tbl.textHeight,
  });
  // Preserve custom styling, sizing, scale, merges, and formulas on the existing worksheet table.
  // Newly added rows inherit the scaled height of existing data rows; newly revealed columns use tbl.textHeight.
  const existingDataRowH =
    tbl.rowHeights.length > 1
      ? tbl.rowHeights[tbl.rowHeights.length - 1]
      : tbl.rowHeights[0];
  const preservedColWidths = rebuilt.colWidths.map((width, idx) => tbl.colWidths[idx] ?? width);
  const preservedRowHeights = rebuilt.rowHeights.map((rh, idx) =>
    tbl.rowHeights[idx] !== undefined ? tbl.rowHeights[idx] : (existingDataRowH ?? rh),
  );
  const refreshed: TableEntity = {
    ...rebuilt,
    id: tbl.id,
    layer: tbl.layer,
    color: tbl.color,
    linetype: tbl.linetype,
    lineweight: tbl.lineweight,
    ltscale: tbl.ltscale,
    visible: tbl.visible,
    textHeight: tbl.textHeight,
    colWidths: preservedColWidths,
    rowHeights: preservedRowHeights,
    ...(tbl.mergedCells ? { mergedCells: tbl.mergedCells.map((m) => ({ ...m })) } : {}),
    ...(tbl.formulas ? { formulas: { ...tbl.formulas } } : {}),
  };
  return {
    ...doc,
    entities: doc.entities.map((e) => (e.id === tableId ? refreshed : e)),
  };
}

/**
 * FR-022: Edit a cell in a bidirectional Live Worksheet and propagate the change directly to the bound CAD entity!
 */
export function editLiveWorksheetCell(
  doc: CadDocument,
  tableId: string,
  rowIdx: number,
  colIdx: number,
  newValue: string,
): { doc: CadDocument; updatedEntityId: string | null } {
  const tbl = doc.entities.find((e): e is TableEntity => e.id === tableId && e.type === 'table');
  if (!tbl || !tbl.worksheetBinding || !tbl.worksheetBinding.bidirectional || rowIdx < 1) {
    return { doc, updatedEntityId: null };
  }
  const targetId = tbl.worksheetBinding.rowEntityIds[rowIdx - 1];
  const colName = tbl.worksheetBinding.columns[colIdx];
  if (!targetId || !colName || FORBIDDEN_OBJECT_KEYS.has(colName)) return { doc, updatedEntityId: null };

  const k = colName.toLowerCase();
  const trimmed = newValue.trim();
  let updated = false;
  let nextLayers = doc.layers;
  const entities = doc.entities.map((e) => {
    if (e.id !== targetId) return e;
    if (k === 'layer') {
      if (!trimmed || FORBIDDEN_OBJECT_KEYS.has(trimmed)) return e;
      updated = true;
      if (!nextLayers.some((l) => l.name.toLowerCase() === trimmed.toLowerCase())) {
        nextLayers = [
          ...nextLayers,
          {
            name: trimmed,
            color: '#e6edf3',
            linetype: 'CONTINUOUS',
            lineweight: 0.25,
            visible: true,
            frozen: false,
            locked: false,
            printable: true,
          },
        ];
      }
      return { ...e, layer: trimmed };
    }
    if (k === 'color') {
      if (!isValidCadColorInput(trimmed)) return e;
      updated = true;
      return { ...e, color: trimmed.toUpperCase() === 'BYLAYER' || trimmed.toUpperCase() === 'BYBLOCK' ? trimmed.toUpperCase() : trimmed };
    }
    if (k === 'label' || k === 'text') {
      if (e.type === 'text' || e.type === 'mtext' || e.type === 'leader') {
        updated = true;
        return { ...e, text: newValue };
      }
      if (e.type === 'insert') {
        updated = true;
        const tag = e.attributes && 'TAG' in e.attributes ? 'TAG' : Object.keys(e.attributes ?? {})[0] ?? 'TAG';
        return { ...e, attributes: { ...(e.attributes ?? {}), [tag]: newValue } };
      }
      updated = true;
      return { ...e, cutListMeta: { ...(e.cutListMeta ?? {}), partName: newValue } };
    }
    if (e.type === 'insert') {
      updated = true;
      return { ...e, attributes: { ...(e.attributes ?? {}), [colName]: newValue } };
    }
    return e;
  });

  if (!updated) return { doc, updatedEntityId: null };
  const nextDoc = refreshLiveWorksheet({ ...doc, layers: nextLayers, entities }, tableId);
  return { doc: nextDoc, updatedEntityId: targetId };
}

// ============================================================================
// FR-024: Seamless Metric <-> Imperial Unit Switcher (UNITSWITCH)
// ============================================================================

const UNIT_TO_MM: Record<CadUnit, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

export function switchDocumentUnits(
  doc: CadDocument,
  targetUnit: CadUnit,
  rescaleGeometry = true,
): { doc: CadDocument; scaleFactor: number } {
  const fromUnit = doc.settings.units;
  if (fromUnit === targetUnit) return { doc, scaleFactor: 1 };
  doc = preserveMetricStyleReferences(doc, targetUnit);
  // Use an exact 12:1 ratio for feet and inches, including in dimension expressions.
  // Dividing the two millimetre equivalents would turn 16 feet into 192.00000000000003 inches.
  const imperialPair = (fromUnit === 'ft' || fromUnit === 'in') && (targetUnit === 'ft' || targetUnit === 'in');
  const fromScale = imperialPair ? (fromUnit === 'ft' ? 12 : 1) : UNIT_TO_MM[fromUnit];
  const toScale = imperialPair ? (targetUnit === 'ft' ? 12 : 1) : UNIT_TO_MM[targetUnit];
  const factor = fromScale / toScale;
  const origin = pt(0, 0);
  const scalePrecise = (v: number) => (v * fromScale) / toScale;
  // Keep the full twelfth of an inch in the document. Four decimal places turn 1 in into 0.9996 in on return.
  const scaleNum = imperialPair ? scalePrecise : (v: number) => Number((v * factor).toFixed(4));
  const factorStr = String(factor);

  // A definition with its own unit (standard parts, library symbols) keeps its numbers: its copies change scale instead.
  const scaledBlockNames = new Set(Object.keys(doc.blocks).filter((n) => !doc.blocks[n].units));

  // Scale an entity once in its own coordinate space: inserts referencing a rescaled
  // block definition scale ONLY position & linear dynamic stretch values (NOT scaleX/scaleY,
  // because the block definition's own geometry is already rescaled by `factor`!).
  const absFactor = Math.abs(factor);
  const scaleEntityForUnitSwitch = (e: CadEntity): CadEntity => {
    if (e.type === 'xref') {
      const ref = scaleEntityForUnits(e, factor) as XrefEntity;
      ref.entities = ref.entities.map(child => child.type === 'dimension' ? switchDimensionOverrides(child, doc, targetUnit) : child);
      return ref;
    }
    if (e.type === 'dimension') return switchDimensionOverrides(scaleEntity(e, origin, factor), doc, targetUnit);
    if (e.type === 'insert' && scaledBlockNames.has(e.blockName)) {
      const nextPos = pt(e.position.x * factor, e.position.y * factor);
      const nextDyn = e.dynamicValues
        ? {
            ...e.dynamicValues,
            ...(e.dynamicValues.stretchX !== undefined ? { stretchX: e.dynamicValues.stretchX * factor } : {}),
            ...(e.dynamicValues.stretchY !== undefined ? { stretchY: e.dynamicValues.stretchY * factor } : {}),
          }
        : undefined;
      const nextAttOv = e.attributeOverrides ? transformAttributeOverrides(e.attributeOverrides, { a: factor, b: 0, c: 0, d: factor, e: 0, f: 0 }) : undefined;
      return scaleBaseUnitMeta({
        ...e,
        position: nextPos,
        ...(nextDyn ? { dynamicValues: nextDyn } : {}),
        ...(nextAttOv ? { attributeOverrides: nextAttOv } : {}),
        ...(e.clipPolygon ? { clipPolygon: e.clipPolygon.map((p) => pt(p.x * factor, p.y * factor)) } : {}),
      }, factor);
    }
    const scaled = scaleEntity(e, origin, factor);
    if (scaled.type === 'hatch') {
      const h = scaled as HatchEntity;
      if (h.gapTolerance !== undefined) h.gapTolerance *= absFactor;
    }
    return scaleBaseUnitMeta(scaled, factor);
  };

  // Match in Settings also works after SCALE. Only the host's measurement styles
  // and overrides need conversion then, including those on embedded snapshots.
  const matchDimension = (e: CadEntity): CadEntity => {
    if (e.type === 'dimension') return switchDimensionOverrides(e, doc, targetUnit);
    if (e.type === 'xref') return { ...e, entities: e.entities.map(matchDimension) };
    return e;
  };
  const entities = doc.entities.map(rescaleGeometry ? scaleEntityForUnitSwitch : matchDimension);

  // Rescale block definitions (geometry + basePoint + dynamic params + pins + attDefs + links + padding/wallCenterY) when rescaling geometry
  const blocks: Record<string, BlockDefinition> = rescaleGeometry
    ? Object.fromEntries(
        Object.entries(doc.blocks).map(([bName, blk]) => [
          bName,
          !scaledBlockNames.has(bName) ? blk : {
            ...blk,
            basePoint: pt(blk.basePoint.x * factor, blk.basePoint.y * factor),
            entities: blk.entities.map(scaleEntityForUnitSwitch),
            ...(blk.attDefs
              ? {
                  attDefs: blk.attDefs.map((ad) => ({
                    ...ad,
                    position: pt(ad.position.x * factor, ad.position.y * factor),
                    height: ad.height * absFactor,
                    ...(ad.width !== undefined ? { width: ad.width * absFactor } : {}),
                  })),
                }
              : {}),
            ...(blk.attrParamLinks
              ? {
                  attrParamLinks: blk.attrParamLinks.map((lnk) =>
                    lnk.baseValue !== undefined && (lnk.prop === 'stretchX' || lnk.prop === 'stretchY')
                      ? { ...lnk, baseValue: lnk.baseValue * factor }
                      : { ...lnk },
                  ),
                }
              : {}),
            ...(blk.connectionPins
              ? {
                  connectionPins: blk.connectionPins.map((pin) => ({
                    ...pin,
                    position: pt(pin.position.x * factor, pin.position.y * factor),
                  })),
                }
              : {}),
            ...(blk.dynamicParams
              ? {
                  dynamicParams: blk.dynamicParams.map((dp) => ({
                    ...dp,
                    position: pt(dp.position.x * factor, dp.position.y * factor),
                  })),
                }
              : {}),
            ...(blk.wipeoutPadding !== undefined ? { wipeoutPadding: blk.wipeoutPadding * absFactor } : {}),
            ...(blk.wallCenterY !== undefined ? { wallCenterY: blk.wallCenterY * factor } : {}),
          },
        ]),
      )
    : Object.fromEntries(Object.entries(doc.blocks).map(([name, block]) => [
        name, block.units ? block : { ...block, entities: block.entities.map(matchDimension) },
      ]));

  const isImp = targetUnit === 'in' || targetUnit === 'ft';
  const scaleDimStyle = (ds: typeof doc.dimStyle) => switchDimStyle(ds, fromUnit, targetUnit);

  const dimStyle = scaleDimStyle(doc.dimStyle);
  const dimStyles = doc.dimStyles ? doc.dimStyles.map((ds) => scaleDimStyle(ds)) : doc.dimStyles;

  const linearConstraintKinds = new Set(['distance', 'horizontalDist', 'verticalDist', 'radius', 'diameter']);
  const RESERVED_EXPR_NAMES = new Set(['pi', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinr', 'cosr', 'rad', 'deg', 'sqrt', 'abs', 'round', 'floor', 'ceil', 'min', 'max']);
  const extractParamRefs = (expr: string): string[] => {
    const matches = expr.match(/[A-Za-z_]\w*/g) ?? [];
    return [...new Set(matches.filter((m) => !RESERVED_EXPR_NAMES.has(m.toLowerCase())))];
  };

  // Identify which user parameters represent linear lengths vs dimensionless/angular/rounding-only quantities
  type ExprAst =
    | { k: 'num'; v: number; raw: string }
    | { k: 'id'; name: string }
    | { k: 'paren'; inner: ExprAst }
    | { k: 'unary'; op: string; arg: ExprAst }
    | { k: 'bin'; op: string; l: ExprAst; r: ExprAst }
    | { k: 'call'; fn: string; args: ExprAst[] };

  const parseExprAst = (src: string): ExprAst | null => {
    const trimmed = src.trim();
    if (!trimmed) return null;
    const tokens = trimmed.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_]\w*|[^\s]/g) ?? [];
    if (tokens.length === 0) return null;
    let pos = 0;
    const take = (tok: string) => {
      if (tokens[pos] !== tok) return false;
      pos++;
      return true;
    };
    const parsePrimary = (): ExprAst => {
      if (take('(')) {
        const inner = parseSum();
        if (!take(')')) throw new Error('Expected )');
        return { k: 'paren', inner };
      }
      const tok = tokens[pos++];
      if (!tok) throw new Error('EOF');
      if (/^[\d.]/.test(tok)) return { k: 'num', v: Number(tok), raw: tok };
      if (/^[A-Za-z_]/.test(tok)) {
        if (take('(')) {
          const args: ExprAst[] = [parseSum()];
          while (take(',')) args.push(parseSum());
          if (!take(')')) throw new Error('Expected )');
          return { k: 'call', fn: tok, args };
        }
        return { k: 'id', name: tok };
      }
      throw new Error(`Unexpected ${tok}`);
    };
    const parseUnary = (): ExprAst => {
      if (take('+')) return { k: 'unary', op: '+', arg: parseUnary() };
      if (take('-')) return { k: 'unary', op: '-', arg: parseUnary() };
      const base = parsePrimary();
      if (take('^')) return { k: 'bin', op: '^', l: base, r: parseUnary() };
      return base;
    };
    const parseProd = (): ExprAst => {
      let node = parseUnary();
      for (;;) {
        if (take('*')) node = { k: 'bin', op: '*', l: node, r: parseUnary() };
        else if (take('/')) node = { k: 'bin', op: '/', l: node, r: parseUnary() };
        else return node;
      }
    };
    const parseSum = (): ExprAst => {
      let node = parseProd();
      for (;;) {
        if (take('+')) node = { k: 'bin', op: '+', l: node, r: parseProd() };
        else if (take('-')) node = { k: 'bin', op: '-', l: node, r: parseProd() };
        else return node;
      }
    };
    try {
      const ast = parseSum();
      return pos === tokens.length ? ast : null;
    } catch {
      return null;
    }
  };

  const DEG2RAD_EXPR = Math.PI / 180;
  const RAD2DEG_EXPR = 180 / Math.PI;
  const evalAstNumeric = (node: ExprAst, vals: Record<string, number>): number | null => {
    switch (node.k) {
      case 'num': return node.v;
      case 'id':
        if (node.name.toLowerCase() === 'pi') return Math.PI;
        return Object.prototype.hasOwnProperty.call(vals, node.name) ? vals[node.name] : null;
      case 'paren': return evalAstNumeric(node.inner, vals);
      case 'unary': {
        const a = evalAstNumeric(node.arg, vals);
        return a === null ? null : node.op === '-' ? -a : a;
      }
      case 'bin': {
        const l = evalAstNumeric(node.l, vals);
        const r = evalAstNumeric(node.r, vals);
        if (l === null || r === null) return null;
        if (node.op === '+') return l + r;
        if (node.op === '-') return l - r;
        if (node.op === '*') return l * r;
        if (node.op === '/') return r !== 0 ? l / r : null;
        if (node.op === '^') return l ** r;
        return null;
      }
      case 'call': {
        const args = node.args.map((a) => evalAstNumeric(a, vals));
        if (args.some((a) => a === null)) return null;
        const ns = args as number[];
        const fn = node.fn.toLowerCase();
        if (fn === 'min') return Math.min(...ns);
        if (fn === 'max') return Math.max(...ns);
        if (ns.length !== 1) return null;
        const x = ns[0];
        let out: number;
        switch (fn) {
          case 'sin': out = Math.sin(x * DEG2RAD_EXPR); break;
          case 'cos': out = Math.cos(x * DEG2RAD_EXPR); break;
          case 'tan': out = Math.tan(x * DEG2RAD_EXPR); break;
          case 'asin': out = Math.asin(x) * RAD2DEG_EXPR; break;
          case 'acos': out = Math.acos(x) * RAD2DEG_EXPR; break;
          case 'atan': out = Math.atan(x) * RAD2DEG_EXPR; break;
          case 'sinr': out = Math.sin(x); break;
          case 'cosr': out = Math.cos(x); break;
          case 'rad': out = x * DEG2RAD_EXPR; break;
          case 'deg': out = x * RAD2DEG_EXPR; break;
          case 'abs': out = Math.abs(x); break;
          case 'round': out = Math.round(x); break;
          case 'floor': out = Math.floor(x); break;
          case 'ceil': out = Math.ceil(x); break;
          case 'sqrt': out = Math.sqrt(x); break;
          default: return null;
        }
        return Number.isFinite(out) ? out : null;
      }
    }
  };

  const NON_LINEAR_CALLS = new Set(['round', 'floor', 'ceil', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinr', 'cosr', 'rad', 'deg', 'sqrt']);
  const collectAllIds = (node: ExprAst, out: Set<string>) => {
    switch (node.k) {
      case 'num': return;
      case 'id':
        if (node.name.toLowerCase() !== 'pi') out.add(node.name);
        return;
      case 'paren': collectAllIds(node.inner, out); return;
      case 'unary': collectAllIds(node.arg, out); return;
      case 'bin': collectAllIds(node.l, out); collectAllIds(node.r, out); return;
      case 'call': for (const a of node.args) collectAllIds(a, out); return;
    }
  };
  const collectRefUsage = (node: ExprAst, insideNonLinear: boolean, linOut: Set<string>, nonLinOut: Set<string>) => {
    switch (node.k) {
      case 'num': return;
      case 'id':
        // In expressions.ts only `pi` is a reserved bare identifier; bare names like `floor` ARE valid parameter references!
        if (node.name.toLowerCase() !== 'pi') {
          if (insideNonLinear) nonLinOut.add(node.name);
          else linOut.add(node.name);
        }
        return;
      case 'paren':
        collectRefUsage(node.inner, insideNonLinear, linOut, nonLinOut);
        return;
      case 'unary':
        collectRefUsage(node.arg, insideNonLinear, linOut, nonLinOut);
        return;
      case 'bin': {
        const leftNl = insideNonLinear || node.op === '^';
        // Also protect division denominators so non-zero denominators can never suffer 1-ULP collapse to 0!
        const rightNl = insideNonLinear || node.op === '^' || node.op === '/';
        collectRefUsage(node.l, leftNl, linOut, nonLinOut);
        collectRefUsage(node.r, rightNl, linOut, nonLinOut);
        return;
      }
      case 'call': {
        const nextNl = insideNonLinear || NON_LINEAR_CALLS.has(node.fn.toLowerCase());
        for (const a of node.args) collectRefUsage(a, nextNl, linOut, nonLinOut);
      }
    }
  };

  const angleParamNames = new Set<string>();
  const linearDirectParamNames = new Set<string>();
  const nonLinearOnlyParamNames = new Set<string>();
  for (const c of doc.constraints ?? []) {
    if (c.expression && c.expression.trim()) {
      const ast = parseExprAst(c.expression);
      if (c.kind === 'angle') {
        if (ast) collectAllIds(ast, angleParamNames);
        else for (const r of extractParamRefs(c.expression)) angleParamNames.add(r);
      } else if (linearConstraintKinds.has(c.kind)) {
        if (ast) collectRefUsage(ast, false, linearDirectParamNames, nonLinearOnlyParamNames);
        else for (const r of extractParamRefs(c.expression)) linearDirectParamNames.add(r);
      }
    }
    if (c.parameterName) {
      if (c.kind === 'angle') {
        angleParamNames.add(c.parameterName);
      } else if (linearConstraintKinds.has(c.kind)) {
        linearDirectParamNames.add(c.parameterName);
      }
    }
  }

  // Propagate linear & non-linear usage transitively through ALL parameter definitions so ANY parameter
  // feeding a discontinuous or domain-sensitive op (round/floor/ceil/sqrt/trig/^/divisor) stays bit-for-bit exact in source units!
  const paramByName = new Map((doc.parameters ?? []).map((p) => [p.name, p]));
  for (const p of doc.parameters ?? []) {
    const ast = p.expression.trim() ? parseExprAst(p.expression) : null;
    if (ast) collectRefUsage(ast, false, new Set(), nonLinearOnlyParamNames);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of doc.parameters ?? []) {
      const ast = p.expression.trim() ? parseExprAst(p.expression) : null;
      if (!ast) continue;
      const allIds = new Set<string>();
      collectAllIds(ast, allIds);
      if (angleParamNames.has(p.name)) {
        for (const r of allIds) {
          if (paramByName.has(r) && !angleParamNames.has(r)) {
            angleParamNames.add(r);
            changed = true;
          }
        }
      }
      if (linearDirectParamNames.has(p.name)) {
        const subLin = new Set<string>();
        const subNl = new Set<string>();
        collectRefUsage(ast, false, subLin, subNl);
        for (const r of subLin) {
          if (paramByName.has(r) && !linearDirectParamNames.has(r)) {
            linearDirectParamNames.add(r);
            changed = true;
          }
        }
        for (const r of subNl) {
          if (paramByName.has(r) && !nonLinearOnlyParamNames.has(r)) {
            nonLinearOnlyParamNames.add(r);
            changed = true;
          }
        }
      }
      if (nonLinearOnlyParamNames.has(p.name)) {
        for (const r of allIds) {
          if (paramByName.has(r) && !nonLinearOnlyParamNames.has(r)) {
            nonLinearOnlyParamNames.add(r);
            changed = true;
          }
        }
      }
    }
  }

  // Parameters feeding ANY discontinuous rounding/trig/sqrt/power call (directly or transitively, EVEN if also used linearly!)
  // stay bit-for-bit exact in source units so expressions like `floor((B - 0.5) * 200000)` or `sqrt(B - 0.5)` have ZERO ULP drift!
  const scaledParamNames = new Set<string>();
  for (const p of doc.parameters ?? []) {
    if (angleParamNames.has(p.name)) continue;
    if (nonLinearOnlyParamNames.has(p.name)) continue;
    if (linearDirectParamNames.has(p.name) || !/ang|deg|rad|rot|count|qty|ratio|scale|factor/i.test(p.name)) {
      scaledParamNames.add(p.name);
    }
  }

  // Resolve original parameter values accurately from their expressions (matching expressions.ts)
  const resolveParamMap = (
    paramsList: ReadonlyArray<{ name: string; expression: string; value: number }>,
  ): Record<string, number> => {
    const out: Record<string, number> = Object.create(null);
    const defs = new Map(paramsList.map((p) => [p.name, p]));
    const visiting = new Set<string>();
    const solveOne = (name: string): number => {
      if (Object.prototype.hasOwnProperty.call(out, name)) return out[name];
      const def = defs.get(name);
      if (!def) return NaN;
      if (visiting.has(name)) return def.value;
      visiting.add(name);
      const ast = def.expression.trim() ? parseExprAst(def.expression) : null;
      let val = def.value;
      if (ast) {
        const deps = new Set<string>();
        collectAllIds(ast, deps);
        for (const dep of deps) {
          if (defs.has(dep) && !Object.prototype.hasOwnProperty.call(out, dep)) {
            solveOne(dep);
          }
        }
        const ev = evalAstNumeric(ast, out);
        if (ev !== null && Number.isFinite(ev)) val = ev;
      }
      visiting.delete(name);
      out[name] = val;
      return val;
    };
    for (const p of paramsList) solveOne(p.name);
    return out;
  };
  const origParamValues = resolveParamMap(doc.parameters ?? []);
  const scaledParamValues: Record<string, number> = Object.create(null);
  for (const p of doc.parameters ?? []) {
    const orig = origParamValues[p.name] ?? p.value;
    scaledParamValues[p.name] = scaledParamNames.has(p.name) ? scalePrecise(orig) : orig;
  }

  // Exact rational multiply/divide helpers in AST form (avoids double rounding from `1 / 25.4`!)
  const makeScaledNode = (inner: ExprAst): ExprAst => {
    const wrapped: ExprAst = inner.k === 'id' || inner.k === 'num' || inner.k === 'paren' || inner.k === 'call' ? inner : { k: 'paren', inner };
    if (fromScale === 1) {
      return { k: 'paren', inner: { k: 'bin', op: '/', l: wrapped, r: { k: 'num', v: toScale, raw: String(toScale) } } };
    }
    if (toScale === 1) {
      return { k: 'paren', inner: { k: 'bin', op: '*', l: wrapped, r: { k: 'num', v: fromScale, raw: String(fromScale) } } };
    }
    return {
      k: 'paren',
      inner: {
        k: 'bin',
        op: '/',
        l: { k: 'bin', op: '*', l: wrapped, r: { k: 'num', v: fromScale, raw: String(fromScale) } },
        r: { k: 'num', v: toScale, raw: String(toScale) },
      },
    };
  };
  const makeUnscaledNode = (inner: ExprAst): ExprAst => {
    const wrapped: ExprAst = inner.k === 'id' || inner.k === 'num' || inner.k === 'paren' || inner.k === 'call' ? inner : { k: 'paren', inner };
    if (fromScale === 1) {
      return { k: 'paren', inner: { k: 'bin', op: '*', l: wrapped, r: { k: 'num', v: toScale, raw: String(toScale) } } };
    }
    if (toScale === 1) {
      return { k: 'paren', inner: { k: 'bin', op: '/', l: wrapped, r: { k: 'num', v: fromScale, raw: String(fromScale) } } };
    }
    return {
      k: 'paren',
      inner: {
        k: 'bin',
        op: '/',
        l: { k: 'bin', op: '*', l: wrapped, r: { k: 'num', v: toScale, raw: String(toScale) } },
        r: { k: 'num', v: fromScale, raw: String(fromScale) },
      },
    };
  };

  const emitAst = (node: ExprAst): string => {
    switch (node.k) {
      case 'num': return node.raw;
      case 'id': return node.name;
      case 'paren': return `(${emitAst(node.inner)})`;
      case 'unary': return `${node.op}${emitAst(node.arg)}`;
      case 'bin': return `${emitAst(node.l)} ${node.op} ${emitAst(node.r)}`;
      case 'call': return `${node.fn}(${node.args.map(emitAst).join(', ')})`;
    }
  };

  // Universal Dimensional Homomorphism:
  // Reconstruct EVERY expression in exact source units by unscaling all `scaledParamNames` refs via
  // exact rational ratios, verify every `round`/`floor`/`ceil` argument against BOTH original values and
  // actual post-rewrite parameter values (catching transitive aliases like `B=0.5; A=B; round(A)`!),
  // and compensate by exact 2*(origVal - reconVal) ONLY when an IEEE-754 1-ULP flip crosses a discontinuity!
  const toSourceUnitsAst = (node: ExprAst, reconParamValues: Record<string, number>): ExprAst => {
    switch (node.k) {
      case 'num':
        return node;
      case 'id':
        return scaledParamNames.has(node.name) ? makeUnscaledNode(node) : node;
      case 'paren':
        return { k: 'paren', inner: toSourceUnitsAst(node.inner, reconParamValues) };
      case 'unary':
        return { k: 'unary', op: node.op, arg: toSourceUnitsAst(node.arg, reconParamValues) };
      case 'bin':
        return {
          k: 'bin',
          op: node.op,
          l: toSourceUnitsAst(node.l, reconParamValues),
          r: toSourceUnitsAst(node.r, reconParamValues),
        };
      case 'call': {
        const fnLow = node.fn.toLowerCase();
        if (fnLow === 'round' || fnLow === 'floor' || fnLow === 'ceil') {
          const applyFn = fnLow === 'round' ? Math.round : fnLow === 'floor' ? Math.floor : Math.ceil;
          return {
            k: 'call',
            fn: node.fn,
            args: node.args.map((origArg) => {
              const srcArg = toSourceUnitsAst(origArg, reconParamValues);
              const origVal = evalAstNumeric(origArg, origParamValues);
              const reconVal = evalAstNumeric(srcArg, reconParamValues);
              if (origVal !== null && reconVal !== null && Number.isFinite(origVal) && Number.isFinite(reconVal)) {
                if (applyFn(origVal) !== applyFn(reconVal)) {
                  const diff = origVal - reconVal;
                  if (Math.abs(diff) > 0 && Math.abs(diff) <= 1e-11 * Math.max(1, Math.abs(origVal))) {
                    const nudge = diff * 2;
                    const op = nudge >= 0 ? '+' : '-';
                    const absNudge = Math.abs(nudge);
                    return { k: 'bin', op, l: srcArg, r: { k: 'num', v: absNudge, raw: String(absNudge) } };
                  }
                }
              }
              return srcArg;
            }),
          };
        }
        return { k: 'call', fn: node.fn, args: node.args.map((a) => toSourceUnitsAst(a, reconParamValues)) };
      }
    }
  };

  const rewriteExprToTarget = (expr: string, reconParamValues: Record<string, number>, scaleResult: boolean): string => {
    const trimmed = expr.trim();
    if (!trimmed) return expr;
    const ast = parseExprAst(trimmed);
    if (!ast) return scaleResult ? `(${trimmed}) * ${factorStr}` : expr;
    if (scaleResult) {
      if (ast.k === 'num') return String(scalePrecise(ast.v));
      if (ast.k === 'id' && scaledParamNames.has(ast.name)) return ast.name;
      return emitAst(makeScaledNode(toSourceUnitsAst(ast, reconParamValues)));
    }
    return emitAst(toSourceUnitsAst(ast, reconParamValues));
  };

  // Pass 1: Rewrite parameters using nominal post-scale values, then resolve their EXACT post-rewrite runtime values!
  const draftParameters = doc.parameters
    ? doc.parameters.map((p) => {
        if (!rescaleGeometry) return p;
        const isScaled = scaledParamNames.has(p.name);
        const nextExpr = p.expression.trim() ? rewriteExprToTarget(p.expression, scaledParamValues, isScaled) : p.expression;
        return {
          ...p,
          value: isScaled ? scalePrecise(origParamValues[p.name] ?? p.value) : (origParamValues[p.name] ?? p.value),
          expression: nextExpr,
        };
      })
    : doc.parameters;

  const postDraftParamValues = draftParameters ? resolveParamMap(draftParameters) : scaledParamValues;

  // Pass 2: Re-verify any parameter expression containing rounding calls against the EXACT resolved post-rewrite dependencies!
  const parameters = doc.parameters
    ? doc.parameters.map((p, idx) => {
        if (!rescaleGeometry) return p;
        if (!/\b(?:round|floor|ceil)\s*\(/i.test(p.expression)) return draftParameters![idx];
        const isScaled = scaledParamNames.has(p.name);
        const nextExpr = rewriteExprToTarget(p.expression, postDraftParamValues, isScaled);
        return { ...draftParameters![idx], expression: nextExpr };
      })
    : doc.parameters;

  const finalParamValues = parameters ? resolveParamMap(parameters) : scaledParamValues;

  const constraints = doc.constraints
    ? doc.constraints.map((c) => {
        if (!rescaleGeometry) return c;
        // Point-level Fix: its stored anchors scale with the geometry (same origin & factor), or the solver would
        // pull the pinned point back to its old millimetre position.
        if (c.kind === 'fix' && c.anchorPoints?.length) {
          return {
            ...c,
            anchorPoints: c.anchorPoints.map((p) => ({ x: origin.x + (p.x - origin.x) * factor, y: origin.y + (p.y - origin.y) * factor })),
          };
        }
        if (linearConstraintKinds.has(c.kind)) {
          const nextExpr =
            c.expression && c.expression.trim()
              ? rewriteExprToTarget(c.expression, finalParamValues, true)
              : c.parameterName && paramByName.has(c.parameterName) && !scaledParamNames.has(c.parameterName)
                ? rewriteExprToTarget(c.parameterName, finalParamValues, true)
                : undefined;
          return {
            ...c,
            ...(c.targetValue !== undefined ? { targetValue: scalePrecise(c.targetValue) } : {}),
            ...(nextExpr !== undefined ? { expression: nextExpr } : {}),
          };
        }
        if (c.expression && c.expression.trim()) {
          return { ...c, expression: rewriteExprToTarget(c.expression, finalParamValues, false) };
        }
        return c;
      })
    : doc.constraints;

  const layouts = rescaleGeometry
    ? doc.layouts.map((l) =>
        l.viewports
          ? {
              ...l,
              viewports: l.viewports.map((vp) => ({
                ...vp,
                camera: {
                  x: vp.camera.x * factor,
                  y: vp.camera.y * factor,
                  zoom: vp.camera.zoom / factor,
                },
              })),
            }
          : l,
      )
    : doc.layouts;

  return {
    doc: {
      ...doc,
      entities,
      blocks,
      // Rescaling the whole drawing also changes the projection coordinate system.
      // A new link record distinguishes that conversion from editing a view directly.
      ...(rescaleGeometry && doc.isoLinks?.length ? {
        isoLinks: doc.isoLinks.map(link => ({
          ...link,
          sourceOrigin: pt(link.sourceOrigin.x * factor, link.sourceOrigin.y * factor),
          placementOffset: pt(link.placementOffset.x * factor, link.placementOffset.y * factor),
          ...(link.cylinderRadius !== undefined || link.mode === 'cylinder'
            ? { cylinderRadius: (link.cylinderRadius ?? 100) * factor } : {}),
        })),
      } : {}),
      dimStyle,
      ...(dimStyles ? { dimStyles } : {}),
      ...(constraints ? { constraints } : {}),
      ...(parameters ? { parameters } : {}),
      layouts,
      settings: {
        ...doc.settings,
        units: targetUnit,
        // A file's signed dash/gap lengths are drawing distances. Paper patterns and scale ratios stay put.
        ...(rescaleGeometry && doc.settings.linetypeUnits === 'drawing' && doc.settings.linetypePatterns
          ? { linetypePatterns: Object.fromEntries(Object.entries(doc.settings.linetypePatterns)
              .map(([name, pattern]) => [name, pattern.map(scalePrecise)])) }
          : {}),
        // linjetyper-bevares-01: the lengths of a linetype with text or shapes too.
        ...(rescaleGeometry && doc.settings.linetypeUnits === 'drawing' && doc.settings.linetypeDefinitions
          ? { linetypeDefinitions: Object.fromEntries(Object.entries(doc.settings.linetypeDefinitions)
              .map(([name, def]) => [name, scaleLinetypeDefinition(def, scalePrecise(1))])) }
          : {}),
        precision: isImp || targetUnit === 'm' ? 3 : 2,
        gridSpacing: scaleNum(doc.settings.gridSpacing),
        snapSpacing: scaleNum(doc.settings.snapSpacing),
        textHeight: scaleNum(doc.settings.textHeight),
        filletRadius: scaleNum(doc.settings.filletRadius),
        chamferDist1: scaleNum(doc.settings.chamferDist1),
        chamferDist2: scaleNum(doc.settings.chamferDist2),
        offsetDist: scaleNum(doc.settings.offsetDist),
        mlineWidth: scaleNum(doc.settings.mlineWidth),
        donutInner: scaleNum(doc.settings.donutInner),
        donutOuter: scaleNum(doc.settings.donutOuter),
        ...(doc.settings.pdsize !== undefined && doc.settings.pdsize > 0
          ? { pdsize: scaleNum(doc.settings.pdsize) }
          : {}),
        ...(doc.settings.hatchScale !== undefined ? { hatchScale: scaleNum(doc.settings.hatchScale) } : {}),
        ...(doc.settings.hatchGapTolerance !== undefined
          ? { hatchGapTolerance: scaleNum(doc.settings.hatchGapTolerance) }
          : {}),
        ...(doc.settings.dimDefaultOffset !== undefined
          ? { dimDefaultOffset: scaleNum(doc.settings.dimDefaultOffset) }
          : {}),
      },
      camera: rescaleGeometry
        ? {
            x: doc.camera.x * factor,
            y: doc.camera.y * factor,
            zoom: doc.camera.zoom / factor,
          }
        : doc.camera,
    },
    scaleFactor: factor,
  };
}

// ============================================================================
// FR-025 & FR-026 & FR-027: Dynamic Block Authoring, Auto-Wipeout, Anon Rename
// ============================================================================

/**
 * FR-025: Synchronize linked attributes <-> dynamic block parameters bidirectionally.
 */
export function syncBlockAttrParamLinks(
  insert: InsertEntity,
  block: BlockDefinition,
  direction: 'attrToParam' | 'paramToAttr',
): InsertEntity {
  const links = block.attrParamLinks;
  if (!links || links.length === 0) return insert;
  const dyn = { ...(insert.dynamicValues ?? {}) };
  const attrs = { ...(insert.attributes ?? {}) };

  for (const link of links) {
    const base = link.baseValue ?? 0;
    if (direction === 'attrToParam') {
      const raw = attrs[link.tag];
      if (raw === undefined) continue;
      if (link.prop === 'visibilityState') {
        dyn.visibilityState = raw;
      } else {
        const num = Number(raw);
        if (Number.isFinite(num)) {
          if (link.prop === 'stretchX') dyn.stretchX = num - base;
          else if (link.prop === 'stretchY') dyn.stretchY = num - base;
          else if (link.prop === 'extraRotation') dyn.extraRotation = (num * Math.PI) / 180;
        }
      }
    } else {
      if (link.prop === 'visibilityState' && dyn.visibilityState !== undefined) {
        attrs[link.tag] = dyn.visibilityState;
      } else if (link.prop === 'stretchX' && dyn.stretchX !== undefined) {
        attrs[link.tag] = String(Number((base + dyn.stretchX).toFixed(3)));
      } else if (link.prop === 'stretchY' && dyn.stretchY !== undefined) {
        attrs[link.tag] = String(Number((base + dyn.stretchY).toFixed(3)));
      } else if (link.prop === 'extraRotation' && dyn.extraRotation !== undefined) {
        attrs[link.tag] = String(Number(((dyn.extraRotation * 180) / Math.PI).toFixed(2)));
      }
    }
  }

  return { ...insert, dynamicValues: dyn, attributes: attrs };
}

export function addDynamicBlockParam(
  doc: CadDocument,
  blockName: string,
  param: Omit<DynamicBlockParam, 'id'>,
  attrLink?: Omit<BlockAttrParamLink, 'paramId'>,
): CadDocument {
  const blk = doc.blocks[blockName];
  if (!blk) return doc;
  const id = createId();
  const nextParams = [...(blk.dynamicParams ?? []), { ...param, id }];
  const nextLinks = attrLink ? [...(blk.attrParamLinks ?? []), { ...attrLink, paramId: id }] : blk.attrParamLinks;
  return {
    ...doc,
    blocks: {
      ...doc.blocks,
      [blockName]: { ...blk, dynamicParams: nextParams, attrParamLinks: nextLinks },
    },
  };
}

/**
 * FR-026: Compute automatic background WIPEOUT polygon for a block definition when `block.autoWipeout` is enabled.
 */
export function computeAutoBlockWipeout(block: BlockDefinition, doc: CadDocument): WipeoutEntity | null {
  if (!block.autoWipeout || block.entities.length === 0) return null;
  let bb = emptyBBox();
  for (const e of block.entities) {
    if (e.type === 'wipeout') continue;
    bb = bboxUnion(bb, entityBBox(e, doc));
  }
  if (!isBBoxValid(bb)) return null;
  const pad = Math.max(0, block.wipeoutPadding ?? 1);
  const exp = bboxExpand(bb, pad);
  return {
    id: `autowipe_${block.name}`,
    type: 'wipeout',
    layer: '0',
    color: 'BYLAYER',
    linetype: 'CONTINUOUS',
    lineweight: -1,
    ltscale: 1,
    visible: true,
    showFrame: false,
    points: [
      pt(exp.minX, exp.minY),
      pt(exp.maxX, exp.minY),
      pt(exp.maxX, exp.maxY),
      pt(exp.minX, exp.maxY),
    ],
  };
}

/**
 * FR-027: Cleanly rename anonymous blocks (`*U...`, `*D...`, `*X...`) to user-friendly named blocks
 * and update all referencing INSERT entities across model & paper space.
 */
export function renameAnonymousBlocks(
  doc: CadDocument,
  prefix = 'BLOCK_',
  /** Optional user-chosen names (`*U1` -> `REOL`). When given, ONLY these anonymous blocks are renamed. */
  customNames?: Record<string, string>,
): { doc: CadDocument; renamedMap: Record<string, string> } {
  const renamedMap: Record<string, string> = {};
  const nextBlocks: Record<string, BlockDefinition> = {};
  let counter = 1;
  // Names are compared without regard to letter case, but the chosen name keeps the user's spelling.
  const existingNames = new Set(Object.keys(doc.blocks).map(tableNameKey));
  const taken = (n: string) => existingNames.has(tableNameKey(n));

  for (const [name, def] of Object.entries(doc.blocks)) {
    const wanted = customNames ? customNames[name] : undefined;
    if (name.startsWith('*') && (!customNames || wanted !== undefined)) {
      const cleanWanted = (wanted ?? '').trim().replace(/[<>/\\":;?*|=,`]/g, '_');
      let candidate = cleanWanted || `${prefix}${counter++}`;
      if (cleanWanted && taken(candidate)) {
        let n = 2;
        while (taken(`${cleanWanted}_${n}`)) n++;
        candidate = `${cleanWanted}_${n}`;
      }
      while (taken(candidate)) candidate = `${prefix}${counter++}`;
      existingNames.add(tableNameKey(candidate));
      renamedMap[name] = candidate;
      nextBlocks[candidate] = { ...def, name: candidate };
    } else {
      nextBlocks[name] = def;
    }
  }

  if (Object.keys(renamedMap).length === 0) return { doc, renamedMap };

  const remapEnt = (e: CadEntity): CadEntity => {
    if (e.type === 'insert' && renamedMap[e.blockName]) {
      return { ...e, blockName: renamedMap[e.blockName] };
    }
    if (e.type === 'xref') {
      return { ...e, entities: e.entities.map(remapEnt) };
    }
    return e;
  };

  // Also remap nested INSERT references inside all block definitions!
  for (const [bName, bDef] of Object.entries(nextBlocks)) {
    nextBlocks[bName] = { ...bDef, entities: bDef.entities.map(remapEnt) };
  }

  const entities = doc.entities.map(remapEnt);
  const layouts = doc.layouts.map((l) =>
    l.paperEntities ? { ...l, paperEntities: l.paperEntities.map(remapEnt) } : l,
  );
  const traces = doc.traces
    ? doc.traces.map((t) => ({ ...t, entities: t.entities.map(remapEnt) }))
    : doc.traces;
  return {
    doc: { ...doc, blocks: nextBlocks, entities, layouts, ...(traces ? { traces } : {}) },
    renamedMap,
  };
}

// ============================================================================
// FR-029: Enhanced XREF Path Control, Reload & Per-Viewport Layer Overrides
// ============================================================================

export function setXrefPathMode(
  doc: CadDocument,
  xrefId: string,
  mode: 'relative' | 'absolute',
  newPath?: string,
): CadDocument {
  return {
    ...doc,
    entities: doc.entities.map((e) => {
      if (e.id !== xrefId || e.type !== 'xref') return e;
      const base = (newPath ?? e.fileName).replace(/\\/g, '/');
      const fileOnly = base.split('/').pop() ?? base;
      return {
        ...e,
        pathMode: mode,
        relativePath: mode === 'relative' ? `./${fileOnly}` : undefined,
        fileName: mode === 'relative' ? `./${fileOnly}` : base,
      };
    }),
  };
}

export function reloadXrefEntities(
  doc: CadDocument,
  xrefId: string,
  freshEntities: readonly CadEntity[],
  modifiedMs = Date.now(),
): CadDocument {
  return {
    ...doc,
    entities: doc.entities.map((e) => {
      if (e.id !== xrefId || e.type !== 'xref') return e;
      return {
        ...e,
        loaded: true,
        lastModifiedMs: modifiedMs,
        entities: freshEntities.map((c) => structuredClone(c)),
      };
    }),
  };
}

export function setViewportLayerOverride(
  doc: CadDocument,
  layoutId: string,
  viewportId: string,
  layerName: string,
  override: LayerSymbologyOverride | null,
): CadDocument {
  if (!layerName || FORBIDDEN_OBJECT_KEYS.has(layerName)) return doc;
  return {
    ...doc,
    layouts: doc.layouts.map((l) => {
      if (l.id !== layoutId || !l.viewports) return l;
      return {
        ...l,
        viewports: l.viewports.map((vp) => {
          if (vp.id !== viewportId) return vp;
          const next: Record<string, LayerSymbologyOverride> = Object.assign(
            Object.create(null),
            vp.layerOverrides ?? {},
          );
          if (override === null) delete next[layerName];
          else next[layerName] = override;
          return { ...vp, layerOverrides: next };
        }),
      };
    }),
  };
}

export function setXrefLayerOverride(
  doc: CadDocument,
  xrefId: string,
  layerName: string,
  override: LayerSymbologyOverride | null,
): CadDocument {
  if (!layerName || FORBIDDEN_OBJECT_KEYS.has(layerName)) return doc;
  return {
    ...doc,
    entities: doc.entities.map((e) => {
      if (e.id !== xrefId || e.type !== 'xref') return e;
      const next: Record<string, LayerSymbologyOverride> = Object.assign(
        Object.create(null),
        e.layerOverrides ?? {},
      );
      if (override === null) delete next[layerName];
      else next[layerName] = override;
      return { ...e, layerOverrides: next } as XrefEntity;
    }),
  };
}

export function resolveEffectiveLayerStyle(
  layer: Layer,
  overrides?: Record<string, LayerSymbologyOverride>,
): Layer {
  return applyLayerSymbologyOverride(layer, overrides);
}
