import { BBox, bboxIntersects, bboxUnion, isBBoxValid, Point2D } from '@geom/index';
import type { CadDocument, CadEntity, DimensionEntity, Layer } from './types';
import { effectiveLinearRotation, entityBBox, makeBaseProps, resolveInsertEntities } from './entityOps';
import { layoutPartDimensions, type PartQuality, type PartStrategy } from './partLayout';
import { isCenterLine, planCenters } from './partCenters';
import { estimateExpandedLeaves } from './spatialIndex';

/**
 * Deterministic production dimensioning for a 2D part: overall size, hole diameters (grouped as
 * "4x ⌀10") and optional hole positions as dimension chains. Used by the `cad_auto_dimension`
 * agent tool, so a whole folder gets the same result without the agent placing every dimension.
 */
export interface AutoDimensionOptions {
  strategy?: PartStrategy;
  centerMarks?: boolean;
  symmetryAxes?: boolean;
  /** Scope the measurement to selected model geometry. Other objects remain obstacles. */
  selection?: ReadonlySet<string>;
  /** Layer for the new dimensions (created when missing). Default "DIMENSIONS". */
  layer?: string;
  /** Overall width and height. Default true. */
  overall?: boolean;
  /** One diameter dimension per distinct hole size. Default true. */
  holes?: boolean;
  /** Dimension chains through the hole centres (top = X positions, right = Y positions). Default true. */
  holePositions?: boolean;
  /** Remove the dimensions already in the drawing first. Default false (existing ones are kept, duplicates skipped). */
  replaceExisting?: boolean;
  /** Dimension text height in drawing units. Default: fitted to the part size. */
  textHeight?: number;
  precision?: number;
}

export interface AutoDimensionResult {
  partBounds?: BBox;
  quality?: PartQuality;
  centerLinesAdded?: number;
  doc: CadDocument;
  added: number;
  removed: number;
  skippedDuplicates: number;
  overall: { width: number; height: number } | null;
  holeGroups: Array<{ diameter: number; count: number }>;
  notes: string[];
  /** Geometry that could not be measured (also listed in `notes`): the dimensions may be incomplete. */
  warnings: string[];
}

const GEOMETRY_TYPES = new Set<string>(['line', 'polyline', 'rect', 'circle', 'arc', 'ellipse', 'spline', 'insert']);
const MAX_CHAIN_POSITIONS = 14;
const NICE_TEXT_HEIGHTS = [0.5, 0.7, 1, 1.4, 1.8, 2.5, 3.5, 5, 7, 10, 14, 20, 28, 35, 50, 70, 100, 140, 200, 280, 350, 500];

function layerUsable(doc: CadDocument, name: string): boolean {
  const layer = doc.layers.find((l) => l.name === name);
  return !layer || (layer.visible && !layer.frozen);
}

export function fitTextHeight(size: number): number {
  const target = size / 45;
  let best = NICE_TEXT_HEIGHTS[0];
  for (const h of NICE_TEXT_HEIGHTS) {
    if (Math.abs(h - target) < Math.abs(best - target)) best = h;
  }
  return best;
}

/** Rendered width of one dimension-text character, as a share of the text height (digits in the UI and plot fonts). */
const CHAR_WIDTH = 0.62;

function labelWidth(value: number, precision: number, textHeight: number, prefixChars = 0): number {
  const digits = Math.abs(value).toFixed(Math.max(0, Math.min(8, Math.round(precision) || 0))).length;
  return (digits + prefixChars) * textHeight * CHAR_WIDTH;
}

/**
 * How a chain of dimensions fits next to each other: 1 = one row, 2 = alternating on two rows,
 * 0 = unreadable even on two rows.
 */
function chainRows(positions: readonly number[], precision: number, textHeight: number): 0 | 1 | 2 {
  const centres: number[] = [];
  const widths: number[] = [];
  for (let i = 0; i + 1 < positions.length; i++) {
    centres.push((positions[i] + positions[i + 1]) / 2);
    widths.push(labelWidth(positions[i + 1] - positions[i], precision, textHeight));
  }
  const fits = (step: number): boolean => {
    for (let i = 0; i + step < centres.length; i++) {
      if (centres[i + step] - centres[i] < ((widths[i] + widths[i + step]) / 2) * 1.1) return false;
    }
    return true;
  };
  return fits(1) ? 1 : fits(2) ? 2 : 0;
}

function distinctSorted(values: readonly number[], tol: number): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    if (out.length === 0 || Math.abs(v - out[out.length - 1]) > tol) out.push(v);
  }
  return out;
}

function samePoint(a: Point2D, b: Point2D, tol: number): boolean {
  return Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;
}

/** A diameter dimension already in the drawing that sits on this hole (centre + rim point, or two opposite rim points). */
function isCalloutOn(d: DimensionEntity, hole: { center: Point2D; radius: number }, tol: number): boolean {
  if (d.dimType !== 'diameter') return false;
  const span = Math.hypot(d.p2.x - d.p1.x, d.p2.y - d.p1.y);
  if (samePoint(d.p1, hole.center, tol) && Math.abs(span - hole.radius) <= tol) return true;
  const mid = { x: (d.p1.x + d.p2.x) / 2, y: (d.p1.y + d.p2.y) / 2 };
  return samePoint(mid, hole.center, tol) && Math.abs(span - hole.radius * 2) <= tol;
}

/** "4x <>", "(4 x) ⌀10", "⌀10 4X": a number, then x, and no further number right after it (that would be a size such as 8x1.25). */
const COUNT_TIMES = /(?:^|[\s([,;:])(\d{1,4})\s*[x×](?!\s*\d)/i;
/** "2 HOLES", "⌀10 (2 PLACES)", "2 PL", "4 OFF", "2 NOS", "2 huller", "2 stk". */
const COUNT_WORD = /(?:^|[\s([,;:])(\d{1,4})\s*(?:holes?|places?|plcs?|pl|off|nos|pcs|pos|huller|hul|stk)(?![a-zæøå])/i;
/** "4-<>", "4 - ⌀10": the count first, then a dash and the diameter (only at the start: "DEEP 10 - ⌀6" is a depth). */
const COUNT_DASH = /^\s*\(?\s*(\d{1,4})\s*[-–]\s*(?=<>|[⌀Øø]|%%c)/i;
/**
 * What may be a count that none of the above could read, so that "one hole" is not certain: a number next
 * to an x (a count written another way, or a size), a whole number standing on its own ("<> DP 5",
 * "DEEP 10 - ⌀6"), a word for a number of holes without its number ("FOUR HOLES"), or a word that makes
 * one callout speak for every hole of its size ("TYP", "TYPICAL", "EQ SP").
 */
const COUNT_UNCLEAR =
  /\d\s*[x×]|[x×]\s*\d|(?:^|[\s([,;:])\d{1,4}(?=[\s)\],;:]|$)|(?:^|[^a-zæøå])(?:typ(?:ical)?|eq(?:ually)?|holes?|places?|plcs?|off|nos|pcs|pos|huller|stk)(?![a-zæøå])/i;

/**
 * How many holes a callout speaks for: "4x <>" is four, a plain diameter is one. `null` when the text
 * has a number of its own that cannot be told from a count (a thread such as "M8x1.25", "2x10", a depth
 * "DP 5") or says "typical" without a number: the caller then takes the callout as right instead of
 * reporting a difference it cannot be sure of.
 */
export function calloutCount(textOverride: string | undefined): number | null {
  // Formatting codes of imported multi-line text (\A1; {\H2.5x;...} \P) are not part of the wording.
  const text = (textOverride ?? '')
    .replace(/\\[ACcFfHQSTWp][^;\\{}]*;/g, ' ')
    .replace(/\\[A-Za-z~]/g, ' ')
    .replace(/[{}]/g, ' ');
  const match = COUNT_TIMES.exec(text) ?? COUNT_WORD.exec(text) ?? COUNT_DASH.exec(text);
  if (match) return Number(match[1]) > 0 ? Number(match[1]) : null;
  // The diameter itself ("Ø 10", "%%c 10.5") is not a number of its own.
  return COUNT_UNCLEAR.test(text.replace(/(?:[⌀Øø]|%%c)\s*\d+(?:[.,]\d+)?/gi, ' ')) ? null : 1;
}

function isDuplicate(existing: readonly DimensionEntity[], candidate: DimensionEntity, tol: number): boolean {
  return existing.some(
    (d) =>
      d.dimType === candidate.dimType &&
      (d.dimType !== 'linear' || Math.abs(Math.sin(effectiveLinearRotation(d) - effectiveLinearRotation(candidate))) < 1e-8) &&
      ((samePoint(d.p1, candidate.p1, tol) && samePoint(d.p2, candidate.p2, tol)) ||
        (candidate.dimType !== 'diameter' && samePoint(d.p1, candidate.p2, tol) && samePoint(d.p2, candidate.p1, tol)) ||
        // A diameter dimension counts as the same when it sits on the same circle, whatever the rim point.
        (candidate.dimType === 'diameter' &&
          samePoint(d.p1, candidate.p1, tol) &&
          Math.abs(Math.hypot(d.p2.x - d.p1.x, d.p2.y - d.p1.y) - Math.hypot(candidate.p2.x - candidate.p1.x, candidate.p2.y - candidate.p1.y)) <= tol)),
  );
}

export function autoDimensionDocument(doc: CadDocument, options: AutoDimensionOptions = {}): AutoDimensionResult {
  const notes: string[] = [];
  const smart = options.strategy !== undefined;
  const layerName = (options.layer ?? 'DIMENSIONS').trim().slice(0, 128) || 'DIMENSIONS';

  const empty = (reason: string): AutoDimensionResult => ({
    doc,
    added: 0,
    removed: 0,
    skippedDuplicates: 0,
    overall: null,
    holeGroups: [],
    notes: [reason],
    warnings: [],
  });
  if (smart && doc.activeSpace !== 'model') return empty('Switch to Model and select one part to dimension.');
  if (options.selection && options.replaceExisting) return empty('Replace existing dimensions is unavailable with a partial selection.');
  if (smart && estimateExpandedLeaves(doc, 50001) > 50000) return empty('Open a single part in a separate drawing for Smart Dimension.');
  const geometry = doc.entities.filter(
    (e) => (!options.selection || options.selection.has(e.id)) && GEOMETRY_TYPES.has(e.type) && e.visible !== false &&
      layerUsable(doc, e.layer) && !isCenterLine(e, doc),
  );
  let bbox: BBox | null = null;
  let profile: BBox | undefined;
  for (const e of geometry) {
    const b = entityBBox(e, doc);
    if (!isBBoxValid(b)) continue;
    bbox = bbox ? bboxUnion(bbox, b) : { ...b };
    if (smart && e.type !== 'circle' && e.type !== 'insert') profile = profile ? bboxUnion(profile, b) : b;
  }
  if (!bbox) return empty('No visible geometry (lines, polylines, circles, arcs) to dimension.');
  const width = bbox.maxX - bbox.minX;
  const height = bbox.maxY - bbox.minY;
  const size = Math.max(width, height);
  if (!(size > 1e-9)) return empty('The geometry has no measurable size.');

  let removed = 0;
  let entities: CadEntity[] = doc.entities;
  if (options.replaceExisting) {
    entities = doc.entities.filter((e) => e.type !== 'dimension' || e.visible === false ||
      !layerUsable(doc, e.layer) || doc.layers.some(l => l.name === e.layer && l.locked));
    removed = doc.entities.length - entities.length;
  }
  const existingDims = entities.filter((e): e is DimensionEntity => e.type === 'dimension');
  const tol = Math.max(size * 1e-6, 1e-9);

  // Hole centres decide where the chains go and how large the text can be, so collect them first.
  // A hole drawn inside a block counts like one drawn directly: the block reference is resolved to
  // where its geometry really is (moved, rotated, scaled, nested); the drawing's blocks stay as they are.
  type Circle = Extract<CadEntity, { type: 'circle' }>;
  const warnings: string[] = [];
  const circles: Circle[] = [];
  // Hole callouts that belong to a block, resolved to where they are shown, with the block reference they came in with.
  const blockCallouts = new Map<DimensionEntity, string>();
  const missingBlocks = new Set<string>();
  const stretchedBlocks = new Map<string, number>();
  // A circle keeps its id when a block reference is resolved, also when unequal scaling (of the reference
  // or of any reference inside it) has turned it into an oval: that is how a stretched hole is told from
  // an ellipse that was drawn as one.
  let blockCircleIds: Set<string> | null = null;
  const isBlockCircle = (id: string): boolean => {
    if (!blockCircleIds) {
      blockCircleIds = new Set<string>();
      for (const block of Object.values(doc.blocks)) {
        for (const child of block.entities) if (child.type === 'circle') blockCircleIds.add(child.id);
      }
    }
    return blockCircleIds.has(id);
  };
  for (const e of geometry) {
    if (e.type === 'circle') {
      if (e.radius > tol) circles.push(e);
      continue;
    }
    if (e.type !== 'insert') continue;
    const parts = resolveInsertEntities(e, doc, 0, new Set(), undefined, undefined, {
      onUnresolvedBlock: (ins) => missingBlocks.add(ins.blockName),
    });
    for (const part of parts) {
      // Like the drawing's own dimensions, a callout in a block counts whether or not its layer is shown.
      if (part.type === 'dimension' && part.dimType === 'diameter') blockCallouts.set(part, e.blockName);
      if (part.visible === false || !layerUsable(doc, part.layer)) continue;
      if (smart && part.type !== 'circle' && GEOMETRY_TYPES.has(part.type) && !isCenterLine(part, doc)) {
        const b = entityBBox(part, doc);
        if (isBBoxValid(b)) profile = profile ? bboxUnion(profile, b) : b;
      }
      if (part.type === 'circle' && part.radius > tol) circles.push(part);
      // A circle that unequal X/Y scale has made oval is no longer round: it has no diameter.
      else if (part.type === 'ellipse' && isBlockCircle(part.id)) stretchedBlocks.set(e.blockName, (stretchedBlocks.get(e.blockName) ?? 0) + 1);
    }
  }
  /** Something could not be measured or does not agree: said in the notes and counted as a warning. */
  const warn = (message: string): void => {
    warnings.push(message);
    notes.push(message);
  };
  for (const name of missingBlocks) {
    warn(`Block "${name}" has no definition in this drawing (or refers to itself): what it contains could not be measured.`);
  }
  for (const [name, count] of stretchedBlocks) {
    warn(`Block "${name}": ${count} circle(s) are stretched to ovals by unequal X/Y scale (of this block reference or of one inside it) and got no hole dimension.`);
  }
  let circularBlank: Circle | undefined;
  if (smart && circles.length > 0) {
    // A circular blank is not itself a hole. Keep its diameter but omit a fictitious centre chain.
    const outer = circles.find(c => Math.abs(c.radius * 2 - width) <= tol && Math.abs(width - height) <= tol &&
      Math.abs(c.center.x - bbox!.minX - c.radius) <= tol && Math.abs(c.center.y - bbox!.minY - c.radius) <= tol);
    const needsEdges = options.overall !== false || options.holePositions !== false;
    if (profile && needsEdges && options.selection && (profile.minX > bbox.minX + tol || profile.maxX < bbox.maxX - tol ||
        profile.minY > bbox.minY + tol || profile.maxY < bbox.maxY - tol)) {
      return empty('Select the complete part outline around the holes before dimensioning.');
    }
    if (!profile && needsEdges) {
      // The bounds of a hole pattern are not datum edges. A round blank is
      // only a possible reference if it actually contains the other circles.
      const encloses = outer && circles.every(c =>
        Math.hypot(c.center.x - outer.center.x, c.center.y - outer.center.y) + c.radius <= outer.radius + tol);
      const outsideSelection = options.selection && doc.entities.some(e => {
        if (options.selection!.has(e.id) || !GEOMETRY_TYPES.has(e.type) || e.visible === false ||
            !layerUsable(doc, e.layer) || isCenterLine(e, doc)) return false;
        const b = entityBBox(e, doc);
        return isBBoxValid(b) && b.minX <= bbox!.minX + tol && b.maxX >= bbox!.maxX - tol &&
          b.minY <= bbox!.minY + tol && b.maxY >= bbox!.maxY - tol;
      });
      if (!outer || !encloses || outsideSelection) {
        return empty('Only holes selected. Add the part outline to measure its size and locate the holes.');
      }
      circles.splice(circles.indexOf(outer), 1);
      circularBlank = outer;
      notes.push('Circular outline: check the intended centre reference.');
    }
    const unique = new Set<string>();
    for (let i = circles.length - 1; i >= 0; i--) {
      const c = circles[i];
      const key = [c.center.x, c.center.y, c.radius].map(v => Math.round(v / tol)).join(',');
      if (unique.has(key)) circles.splice(i, 1);
      else unique.add(key);
    }
  }
  const wantChains = options.holePositions !== false && circles.length > 0;
  const xs = wantChains ? distinctSorted([bbox.minX, ...circles.map((c) => c.center.x), bbox.maxX], tol * 10) : [];
  const ys = wantChains ? distinctSorted([bbox.minY, ...circles.map((c) => c.center.y), bbox.maxY], tol * 10) : [];
  const xChainWanted = xs.length > 2 && xs.length <= MAX_CHAIN_POSITIONS;
  const yChainWanted = ys.length > 2 && ys.length <= MAX_CHAIN_POSITIONS;
  if (wantChains && xs.length > MAX_CHAIN_POSITIONS) notes.push(`Skipped the X position chain: ${xs.length} distinct hole positions would be unreadable.`);
  if (wantChains && ys.length > MAX_CHAIN_POSITIONS) notes.push(`Skipped the Y position chain: ${ys.length} distinct hole positions would be unreadable.`);

  let dimStyle = doc.dimStyle;
  if (options.precision !== undefined && options.precision !== dimStyle.precision) {
    dimStyle = { ...dimStyle, precision: options.precision };
    notes.push('Dimension style precision set to ' + options.precision + ' decimal places.');
  }
  const wantedHeight =
    typeof options.textHeight === 'number' && Number.isFinite(options.textHeight) && options.textHeight > 0
      ? options.textHeight
      : null;
  const currentHeight = dimStyle.textHeight * (dimStyle.scale > 0 ? dimStyle.scale : 1);
  const readable = currentHeight >= size / 100 && currentHeight <= size / 25;
  if (wantedHeight !== null || !readable) {
    let nextHeight = wantedHeight ?? fitTextHeight(size);
    if (wantedHeight === null) {
      // Prefer a (smaller) standard height at which the hole-position chains fit on one row.
      const chainsFit = (h: number) =>
        (!xChainWanted || chainRows(xs, dimStyle.precision, h) === 1) && (!yChainWanted || chainRows(ys, dimStyle.precision, h) === 1);
      if (!chainsFit(nextHeight)) {
        const smaller = NICE_TEXT_HEIGHTS.filter((h) => h < nextHeight && h >= size / 100).reverse();
        const fitting = smaller.find(chainsFit);
        if (fitting !== undefined) nextHeight = fitting;
      }
    }
    dimStyle = { ...dimStyle, textHeight: nextHeight, arrowSize: nextHeight, extOffset: nextHeight * 0.25, extExtend: nextHeight * 0.5, scale: 1 };
    notes.push(`Dimension text height set to ${nextHeight} ${doc.settings.units} so it is readable on a ${Number(size.toFixed(3))} ${doc.settings.units} part.`);
  }
  const textHeight = dimStyle.textHeight * (dimStyle.scale > 0 ? dimStyle.scale : 1);
  const gap = textHeight * 4;
  const rowStep = textHeight * 3.5;

  // Dimension rows go outside everything already drawn near the part (part name, notes, older dimensions),
  // but a title block far away must not push them off the sheet.
  const clear: BBox = { ...bbox };
  const nearbyAnnotations: BBox[] = [];
  for (const e of entities) {
    if (e.visible === false || !layerUsable(doc, e.layer) || GEOMETRY_TYPES.has(e.type)) continue;
    const b = entityBBox(e, doc);
    if (!isBBoxValid(b)) continue;
    const reach = size * 0.6;
    if (b.minX < bbox.minX - reach || b.maxX > bbox.maxX + reach || b.minY < bbox.minY - reach || b.maxY > bbox.maxY + reach) continue;
    nearbyAnnotations.push(b);
    clear.minX = Math.min(clear.minX, b.minX);
    clear.minY = Math.min(clear.minY, b.minY);
    clear.maxX = Math.max(clear.maxX, b.maxX);
    clear.maxY = Math.max(clear.maxY, b.maxY);
  }

  let layers: Layer[] = doc.layers;
  if (!layers.some((l) => l.name === layerName)) {
    layers = [
      ...layers,
      { name: layerName, color: '#38bdf8', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true },
    ];
    notes.push(`Created layer "${layerName}".`);
  } else {
    const target = layers.find((l) => l.name === layerName)!;
    if (target.locked || target.frozen || !target.visible || (smart && target.printable === false)) {
      return empty(`Layer "${layerName}" is locked, frozen, hidden or not printable — enable it or pass another layer.`);
    }
  }

  // Keep the appearance of existing dimensions when auto-fitting a second part.
  const separateStyle = smart && existingDims.length > 0 && dimStyle !== doc.dimStyle;
  let dimStyles = doc.dimStyles;
  if (separateStyle) {
    let name = 'SmartDim-' + textHeight;
    for (let n = 2; dimStyles?.some(s => s.name === name) || name === doc.dimStyle.name; n++) name = 'SmartDim-' + textHeight + '-' + n;
    dimStyle = { ...dimStyle, name };
    dimStyles = [...(dimStyles ?? []), dimStyle];
  }
  const baseDoc: CadDocument = { ...doc, entities, layers, dimStyles, dimStyle: separateStyle ? doc.dimStyle : dimStyle };
  const created: DimensionEntity[] = [];
  let skippedDuplicates = 0;
  // A span on a different part can have the same projected coordinates.
  const spans = (horizontal: boolean) => existingDims.filter(d => {
    if (d.dimType !== 'linear' ||
        Math.abs(Math.sin(effectiveLinearRotation(d) - (horizontal ? 0 : Math.PI / 2))) > 1e-8) return false;
    const within = (p: Point2D) => horizontal
      ? p.y >= bbox!.minY - tol && p.y <= bbox!.maxY + tol
      : p.x >= bbox!.minX - tol && p.x <= bbox!.maxX + tol;
    return within(d.p1) && within(d.p2);
  });
  const existing = { x: smart ? spans(true) : [], y: smart ? spans(false) : [] };
  const push = (dim: Omit<DimensionEntity, keyof ReturnType<typeof makeBaseProps>>): void => {
    const candidate = { ...makeBaseProps(baseDoc), layer: layerName, ...dim } as DimensionEntity;
    if (separateStyle) candidate.styleName = dimStyle.name;
    const axis = candidate.linearDir === 'vertical' ? 'y' : 'x';
    const sameSpan = smart && candidate.dimType === 'linear' && existing[axis].some(d =>
        Math.abs(Math.min(d.p1[axis], d.p2[axis]) - candidate.p1[axis]) <= tol &&
        Math.abs(Math.max(d.p1[axis], d.p2[axis]) - candidate.p2[axis]) <= tol);
    if (sameSpan || isDuplicate(existingDims, candidate, tol) || isDuplicate(created, candidate, tol)) {
      skippedDuplicates++;
      return;
    }
    created.push(candidate);
  };

  const holeGroups: Array<{ diameter: number; count: number }> = [];

  // Layout as on a workshop drawing: position chains closest to the part (below and to the left),
  // the overall size outside them, and the top / right side free for the hole callouts.
  const xRows = xChainWanted ? chainRows(xs, dimStyle.precision, textHeight) : 0;
  const yRows = yChainWanted ? chainRows(ys, dimStyle.precision, textHeight) : 0;
  if (!smart && xChainWanted && xRows === 0) notes.push('Skipped the X position chain: the holes are too close together for readable dimensions at this text height.');
  if (!smart && yChainWanted && yRows === 0) notes.push('Skipped the Y position chain: the holes are too close together for readable dimensions at this text height.');

  const missing: string[] = [];
  if (smart) {
    for (const [axis, positions, rows] of [['X', xs, xRows], ['Y', ys, yRows]] as const) {
      const baseline = options.strategy === 'baseline' || (options.strategy === 'auto' && (positions.length <= 6 || !rows));
      if (positions.length > MAX_CHAIN_POSITIONS || (!baseline && !rows && positions.length > 2)) {
        missing.push(axis);
        warn(`Missing ${axis} hole positions. Use a hole table or dimension a smaller selection.`);
        continue;
      }
      const horizontal = axis === 'X';
      // Chain and baseline describe the same positions with different spans.
      // Join known coordinates, then add only links between disconnected groups.
      // The list is bounded by MAX_CHAIN_POSITIONS, including the two edges.
      const groups = positions.map((_, i) => i);
      const join = (a: number, b: number) => {
        if (a < 0 || b < 0 || groups[a] === groups[b]) return false;
        const old = groups[b];
        for (let j = 0; j < groups.length; j++) if (groups[j] === old) groups[j] = groups[a];
        return true;
      };
      const key = horizontal ? 'x' : 'y';
      const index = (p: Point2D) => positions.findIndex(v => Math.abs(v - p[key]) <= tol * 10);
      for (const d of existing[key]) join(index(d.p1), index(d.p2));
      if (options.overall !== false && !circularBlank && positions.length > 1) join(0, positions.length - 1);
      const edge = horizontal ? bbox.minY : bbox.minX;
      const origin = (v: number) => horizontal ? { x: v, y: edge } : { x: edge, y: v };
      const center = (v: number) => circles.find(c => Math.abs((horizontal ? c.center.x : c.center.y) - v) <= tol * 10)!.center;
      // Do not close a chain with a redundant distance to the far edge.
      for (let i = 1; i < positions.length - 1; i++) {
        const from = baseline ? 0 : i - 1;
        if (!join(from, i)) { skippedDuplicates++; continue; }
        const mid = (positions[from] + positions[i]) / 2;
        const offset = gap + rowStep * (baseline ? i - 1 : (rows === 2 ? (i - 1) % 2 : 0));
        push({ type: 'dimension', dimType: 'linear', linearDir: horizontal ? 'horizontal' : 'vertical',
          p1: from ? { ...center(positions[from]) } : origin(positions[0]), p2: { ...center(positions[i]) },
          textPos: horizontal ? { x: mid, y: edge - offset } : { x: edge - offset, y: mid } });
      }
    }
  }
  for (let i = 0; !smart && xRows > 0 && i + 1 < xs.length; i++) {
    push({
      type: 'dimension',
      dimType: 'linear',
      p1: { x: xs[i], y: bbox.minY },
      p2: { x: xs[i + 1], y: bbox.minY },
      textPos: { x: (xs[i] + xs[i + 1]) / 2, y: clear.minY - gap - (xRows === 2 && i % 2 === 1 ? rowStep : 0) },
      linearDir: 'horizontal',
    });
  }
  for (let i = 0; !smart && yRows > 0 && i + 1 < ys.length; i++) {
    push({
      type: 'dimension',
      dimType: 'linear',
      p1: { x: bbox.minX, y: ys[i] },
      p2: { x: bbox.minX, y: ys[i + 1] },
      textPos: { x: clear.minX - gap - (yRows === 2 && i % 2 === 1 ? rowStep : 0), y: (ys[i] + ys[i + 1]) / 2 },
      linearDir: 'vertical',
    });
  }

  if (options.overall !== false && circularBlank) {
    const { center, radius } = circularBlank;
    push({ type: 'dimension', dimType: 'diameter', p1: { ...center },
      p2: { x: center.x + radius, y: center.y }, textPos: { x: center.x + radius + gap, y: center.y } });
  } else if (options.overall !== false) {
    if (width > tol) {
      push({
        type: 'dimension',
        dimType: 'linear',
        p1: { x: bbox.minX, y: bbox.minY },
        p2: { x: bbox.maxX, y: bbox.minY },
        textPos: { x: (bbox.minX + bbox.maxX) / 2, y: clear.minY - gap - xRows * rowStep },
        linearDir: 'horizontal',
      });
    }
    if (height > tol) {
      push({
        type: 'dimension',
        dimType: 'linear',
        p1: { x: bbox.minX, y: bbox.minY },
        p2: { x: bbox.minX, y: bbox.maxY },
        textPos: { x: clear.minX - gap - yRows * rowStep, y: (bbox.minY + bbox.maxY) / 2 },
        linearDir: 'vertical',
      });
    }
  }

  if (options.holes !== false && circles.length > 0) {
    const groups = new Map<string, typeof circles>();
    for (const c of circles) {
      const key = (c.radius * 2).toFixed(smart ? 8 : 3);
      const list = groups.get(key);
      if (list) list.push(c);
      else groups.set(key, [c]);
    }
    const ordered = Array.from(groups.values()).sort((a, b) => a[0].radius - b[0].radius);
    const diag = Math.SQRT1_2;
    // Callouts keep clear of each other and of the texts already on the drawing.
    const placed: BBox[] = [...nearbyAnnotations];
    for (const group of ordered) {
      // Label the top-right-most hole of each size: its leader points away from the part, where no dimension row is.
      const anchor = [...group].sort((a, b) => b.center.x + b.center.y - (a.center.x + a.center.y))[0];
      const diameter = Number((anchor.radius * 2).toFixed(6));
      holeGroups.push({ diameter, count: group.length });
      // Callouts already on holes of this size speak for a number of holes ("2x", or one each). When that
      // number is right they are kept as they are; when it is not, a second callout would only contradict
      // the first, so the old one stays and the difference is reported.
      // A callout that belongs to a block counts too: it is on the drawing, and replaceExisting does not renew it.
      const present = [...existingDims, ...blockCallouts.keys()].filter((d) => group.some((hole) => isCalloutOn(d, hole, tol * 10)));
      if (present.length > 0) {
        const counts = present.map((d) => calloutCount(d.textOverride));
        // A count that cannot be read for sure is taken as right: a wrong "does not fit" would be worse than none.
        const covered = counts.includes(null) ? group.length : counts.reduce<number>((sum, n) => sum + (n ?? 0), 0);
        if (covered === group.length) skippedDuplicates++;
        else {
          // Where the callouts are decides what can be done about them: replaceExisting renews the drawing's own, not a block's.
          const fromBlocks = present.filter((d) => blockCallouts.has(d));
          const blockNames = Array.from(new Set(fromBlocks.map((d) => blockCallouts.get(d) as string))).map((name) => `"${name}"`).join(', ');
          const where =
            fromBlocks.length === 0 ? '' : fromBlocks.length === present.length ? ` (inside block ${blockNames})` : ` (${fromBlocks.length} of them inside block ${blockNames})`;
          const remedy =
            fromBlocks.length === 0
              ? 'correct the callout, or run again with replaceExisting=true to renew all dimensions.'
              : fromBlocks.length === present.length
                ? 'correct the callout in the block (replaceExisting does not renew a dimension that belongs to a block).'
                : 'correct the callouts, in the drawing or in the block (replaceExisting renews the drawing\'s own dimensions, not one that belongs to a block).';
          warn(
            `The drawing already has ${present.length === 1 ? 'a hole callout' : `${present.length} hole callouts`} for ${covered} x ⌀${Number(diameter.toFixed(3))}${where}` +
              `, but there ${group.length === 1 ? 'is 1 hole' : `are ${group.length} holes`} of that size. Nothing was changed there: ${remedy}`,
          );
        }
        continue;
      }
      const prefixChars = 1 + (group.length > 1 ? `${group.length}x `.length : 0);
      const labelW = labelWidth(anchor.radius * 2, dimStyle.precision, textHeight, prefixChars);
      let reach = anchor.radius + gap * 0.75;
      // A hole near the top edge gets its text above the part instead of across the outline.
      const toTop = bbox.maxY - anchor.center.y;
      if (toTop < anchor.radius + textHeight * 5) reach = Math.max(reach, (toTop + textHeight * 1.2) / diag);
      const boxAt = (r: number): BBox => {
        const x = anchor.center.x + r * diag;
        const y = anchor.center.y + r * diag;
        return { minX: x - textHeight * 0.5, minY: y - textHeight, maxX: x + labelW + textHeight * 0.5, maxY: y + textHeight * 2 };
      };
      const collides = (b: BBox) => placed.some((o) => b.minX < o.maxX && b.maxX > o.minX && b.minY < o.maxY && b.maxY > o.minY);
      for (let tries = 0; tries < 8 && collides(boxAt(reach)); tries++) reach += textHeight * 3;
      placed.push(boxAt(reach));
      push({
        type: 'dimension',
        dimType: 'diameter',
        p1: { ...anchor.center },
        p2: { x: anchor.center.x + anchor.radius * diag, y: anchor.center.y + anchor.radius * diag },
        textPos: { x: anchor.center.x + reach * diag, y: anchor.center.y + reach * diag },
        ...(group.length > 1 ? { textOverride: `${group.length}x <>` } : {}),
      });
    }
  }

  const partial = smart && options.selection && doc.entities.some(e =>
    !options.selection!.has(e.id) && GEOMETRY_TYPES.has(e.type) && e.visible !== false &&
    layerUsable(doc, e.layer) && !isCenterLine(e, doc) && bboxIntersects(bbox!, entityBBox(e, doc)));
  if (partial) warn('Partly selected. Include the outline and all holes to verify symmetry.');
  if (smart && existingDims.some(d => d.visible === false || !layerUsable(doc, d.layer) ||
      doc.layers.some(l => l.name === d.layer && l.printable === false))) {
    warn('Hidden or non-printing dimensions were preserved. Check which measurements will appear on the sheet.');
  }
  const centers = smart ? planCenters(baseDoc, geometry, bbox, circles, textHeight,
    options.centerMarks ?? (options.holes !== false || options.holePositions !== false),
    !partial && (options.symmetryAxes ?? (options.overall !== false)), warn) : undefined;
  const lines = centers?.lines ?? [];
  if (lines.length && !centers?.layer) baseDoc.layers = [...layers, { name: 'CENTER', color: '#f87171',
    linetype: 'CENTER', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true }];
  if (lines.length) baseDoc.entities = [...entities, ...lines];
  const quality = options.strategy && layoutPartDimensions(baseDoc, bbox, created, options.strategy, missing, textHeight);
  if (quality && centers) {
    quality.symmetryAxes = centers.verified;
    quality.markedHoles = centers.marked;
  }
  if (quality?.unresolved.length) warn(`${quality.unresolved.length} dimension labels need review. Inspect the preview before export.`);
  if (quality && warnings.length) quality.reviewRequired = true;
  if (created.length === 0 && !lines.length) {
    // With something to check, the notes must not also say that all is in place.
    if (skippedDuplicates > 0) notes.push(warnings.length > 0 ? 'The other dimensions are already in the drawing.' : 'The drawing already has these dimensions — nothing added.');
    else if (warnings.length === 0) notes.push('Nothing to add.');
    return {
      quality,
      doc: removed > 0 || (!smart && (dimStyle !== doc.dimStyle || layers !== doc.layers)) ? { ...doc, entities, layers, dimStyle } : doc,
      added: 0,
      removed,
      skippedDuplicates,
      overall: { width, height },
      holeGroups,
      notes,
      warnings,
    };
  }

  return {
    quality,
    partBounds: bbox,
    doc: { ...baseDoc, entities: [...baseDoc.entities, ...created] },
    centerLinesAdded: lines.length,
    added: created.length,
    removed,
    skippedDuplicates,
    overall: { width, height },
    holeGroups,
    notes,
    warnings,
  };
}
