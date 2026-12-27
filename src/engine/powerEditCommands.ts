/**
 * Power Edit & CAD Utilities (`power_edit_tools`) — AGENTS.md §7 interaction layer.
 *
 * - §7.1 verb-first: every command that needs objects asks for them on the canvas (filtered picks) instead of
 *   ending with "select … first".
 * - §7.2/7.3: ISOPROJECT and NCOPY place their result with a live ghost; CALIBRATE confirms with a scaled ghost.
 * - Shape-preserving SPLINEDIT Fit/CV switch, SELLAYER layer choice, SELECTSIMILAR refinement, safe GOTOURL.
 *
 * Hooks are called first by `commandRunner` (start / point / input / preview / object-pick); returning `null`
 * hands control back to the existing v3/v4/v5 runners unchanged.
 */
import {
  bboxCenter,
  bboxUnion,
  dist,
  emptyBBox,
  isBBoxValid,
  matBlockTransform,
  type BBox,
  type Point2D,
  type Projection2DMode,
} from '@geom/index';
import {
  clipEntitiesToPolygon,
  cloneEntity,
  cloneEntitySetWithRemap,
  convertSplineMode,
  countDocumentZ,
  readPure2DImports,
  describeSimilarCriteria,
  documentBBox,
  entityBBox,
  flattenDocument2D,
  flattenDocument2DWithStats,
  isEntityLocked,
  isEntityVisible,
  layersWithVisibleObjects,
  normalizeHyperlinkUrl,
  parseCadInput,
  parseCommandNumber,
  parseNumberExpr,
  pickBestEntity,
  projectEntities2D,
  resolveDynamicInsertEntities,
  xrefChildDoc,
  scaleEntity,
  selectByLayer,
  selectSimilarByCriteria,
  entitySizeKey,
  transformEntityByMatrix,
  translateEntity,
  type CadDocument,
  type CadEntity,
  updateAssociativeArray,
  selectionUnitKey,
  applySimplifyCurvesPlan,
  findStraighteningSimplifyTolerance,
  findWorkingSimplifyTolerance,
  planSimplifyCurves,
  suggestedSimplifyTolerance,
  SIMPLIFY_LEGACY_TOLERANCE,
} from '@core/index';
import { calibrateEntitiesBy2Points, simplifyImportedMicroSegments } from '@export/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';
import { historyCount, historyJoin, historyLine, historyLineCount, historyPart, type HistoryText } from '@core/historyMessage';
import { handleIsoLinkInput, handleIsoLinkPoint, isoLinkObjectPick, isoLinkPreview, isoLinkSelectPoint, startIsoLink } from './isoLinkCommands';

// ---------------------------------------------------------------------------
// §7.1 Verb-first selection specs
// ---------------------------------------------------------------------------

interface PickSpec {
  /** Plain-language plural noun, no article, for prompts ("text objects"). */
  noun: string;
  /** Single-object phrase with article for click prompts of `single` commands ("a spline"). */
  one?: string;
  /** Why an object is skipped, when that is not obvious from the noun ("locked or held by a Fix constraint"). */
  skipWhy?: string;
  filter: (e: CadEntity, doc: CadDocument) => boolean;
  /** Finish selection after the first valid pick. */
  single?: boolean;
  /** Offer an explicit "Whole drawing" chip (never the silent default). */
  allowAll?: boolean;
}

const unlocked = (e: CadEntity, doc: CadDocument) => !isEntityLocked(e, doc);
const ofTypes =
  (...types: CadEntity['type'][]) =>
  (e: CadEntity, doc: CadDocument) =>
    types.includes(e.type) && unlocked(e, doc);

export const POWER_EDIT_PICK_SPECS: Readonly<Record<string, PickSpec>> = {
  SELECTSIMILAR: { noun: 'example objects', one: 'one example object', filter: () => true, single: true },
  REVERSE: { noun: 'lines, arcs, polylines or splines', filter: ofTypes('line', 'arc', 'polyline', 'spline') },
  TCASE: { noun: 'text objects', filter: ofTypes('text', 'mtext', 'leader', 'arctext', 'table') },
  TXTEXP: { noun: 'text objects', filter: ofTypes('text', 'mtext', 'arctext') },
  BURST: { noun: 'block inserts', filter: ofTypes('insert') },
  // Copying out of a block never changes it, so locked underlays / xrefs are fine (only visible ones).
  NCOPY: {
    noun: 'blocks or xrefs',
    one: 'a block or xref',
    filter: (e, d) => (e.type === 'insert' || e.type === 'xref') && isEntityVisible(e, d),
    single: true,
  },
  GOTOURL: { noun: 'objects to link', one: 'the object to link', filter: unlocked, single: true },
  SPLINEDIT: { noun: 'splines', one: 'a spline', filter: ofTypes('spline'), single: true },
  SLOTEQUAL: { noun: 'slots (made with Slot)', filter: (e, d) => e.type === 'polyline' && Boolean(e.slotMeta) && unlocked(e, d) },
  // Objects pinned by a Fix constraint are never scaled (the app restores them), so they are not offered either.
  CALIBRATE: { noun: 'objects to scale', skipWhy: 'on a locked layer or held by a Fix constraint', filter: (e, d) => unlocked(e, d) && !isFixConstrained(e, d), allowAll: true },
  ISOPROJECT: { noun: 'objects to project', filter: (e, d) => isEntityVisible(e, d) },
  // ISOLINK (Preview): originals for a linked iso view, or a click on a linked view to manage it.
  ISOLINK: { noun: 'objects to project or a linked iso view', filter: (e, d) => isEntityVisible(e, d) },
  // Hidden polylines (HIDEOBJECTS, layer off or frozen) are never simplified, also not by "Whole drawing" (as OVERKILL).
  SIMPLIFYCURVES: {
    noun: 'imported polylines to clean up',
    filter: (e, d) => e.type === 'polyline' && unlocked(e, d) && isEntityVisible(e, d),
    allowAll: true,
  },
};

/**
 * "Whole drawing" for an allowAll command: every eligible object. For CALIBRATE that includes objects on
 * hidden layers (so the drawing never ends up at two scales); locked layers are skipped like in every modify command.
 */
function isFixConstrained(e: CadEntity, doc: CadDocument): boolean {
  return (doc.constraints ?? []).some((c) => c.kind === 'fix' && c.entityIds.includes(e.id));
}

function calibrateSkipReasons(doc: CadDocument, entities: readonly CadEntity[] = doc.entities): HistoryText[] {
  const fixedIds = new Set((doc.constraints ?? []).filter((c) => c.kind === 'fix').flatMap((c) => c.entityIds));
  let locked = 0;
  let fixed = 0;
  for (const entity of entities) {
    if (isEntityLocked(entity, doc)) locked++;
    else if (fixedIds.has(entity.id)) fixed++;
  }
  const reasons: HistoryText[] = [];
  if (locked) reasons.push(historyCount(locked, '1 on a locked layer', '{count} on locked layers'));
  if (fixed) reasons.push(historyCount(fixed, '1 held by a Fix constraint', '{count} held by a Fix constraint'));
  return reasons;
}

/** "a and b" in the UI language (the skip reasons of Calibrate Scale, at most two). */
function andList(parts: readonly HistoryText[]): HistoryText {
  return parts.length === 2 ? historyPart('{first} and {second}', { first: parts[0], second: parts[1] }) : parts[0];
}

/** The address errors of normalizeHyperlinkUrl as UI-language parts (the address itself stays as typed). */
function urlErrorText(error: string): HistoryText {
  const scheme = /^"(.*)" links cannot be opened\. Use an https:\/\/, http:\/\/, mailto: or tel: address\.$/s.exec(error);
  if (scheme) return historyPart('"{scheme}" links cannot be opened. Use an https://, http://, mailto: or tel: address.', { scheme: scheme[1] });
  const incomplete = /^"(.*)" is not a complete address\. Example: https:\/\/example\.com$/s.exec(error);
  if (incomplete) return historyPart('"{url}" is not a complete address. Example: https://example.com', { url: incomplete[1] });
  return historyPart(error);
}

/** The noun phrases of the pick specs, shown in the UI language in the history. */
const pickText = (text: string): HistoryText => historyPart(text);

function calibrateTargets(doc: CadDocument, state: ActiveCommandState): CadEntity[] {
  const ids = new Set(state.entityIds);
  return doc.entities.filter((e) => ids.has(e.id));
}

function calibrateScopeChange(doc: CadDocument, state: ActiveCommandState, targets: CadEntity[]): string | null {
  const reasons = calibrateSkipReasons(doc, targets);
  if (reasons.length) {
    return historyLine('CALIBRATE: Nothing was scaled. Objects to scale include {reasons}. Unlock their layers or remove Fix constraints, then restart Calibrate Scale.', { reasons: andList(reasons) });
  }
  if (
    targets.length !== state.entityIds?.length ||
    (state.mode === 'ALL' && wholeDrawingIds(state.name, doc).length !== targets.length) ||
    (state.previewSources && !state.previewSources.every((entity, index) => entity === targets[index]))
  ) {
    return 'CALIBRATE: The objects to scale have changed. Restart Calibrate Scale to see a new preview.';
  }
  return null;
}

function wholeDrawingIds(name: string, doc: CadDocument): string[] {
  const spec = POWER_EDIT_PICK_SPECS[name];
  return doc.entities.filter((e) => spec.filter(e, doc)).map((e) => e.id);
}

function calibrateStart(doc: CadDocument, ids: string[], mode: 'ALL' | 'SEL'): CommandActionResult {
  const state: ActiveCommandState = { name: 'CALIBRATE', step: 0, mode, prompt: '', options: [], points: [], entityIds: ids };
  const scope = calibrateScope(state, doc);
  return {
    nextState: { ...state, prompt: `CALIBRATE (${calibrateScope(state, doc, true)}): Pick the first point of a distance you know:` },
    logs: [historyLine('CALIBRATE: {scope} will be scaled. Click two points whose true distance you know, then type that distance — you confirm with Apply after the preview.', { scope })],
  };
}

/** Full scope for the log; `short` keeps prompts to one line ("WHOLE drawing, 61 objects"). */
function calibrateScope(state: ActiveCommandState, doc: CadDocument, short = false): HistoryText {
  const ids = new Set(state.entityIds ?? []);
  const n = ids.size;
  if (state.mode !== 'ALL') return historyCount(n, '1 selected object', '{count} selected objects');
  if (short) return historyCount(n, 'WHOLE drawing, 1 object', 'WHOLE drawing, {count} objects');
  const hidden = doc.entities.filter((e) => ids.has(e.id) && !isEntityVisible(e, doc)).length;
  const extras: HistoryText[] = [
    ...(hidden ? [historyPart('incl. {count} on hidden layers', { count: hidden })] : []),
    ...calibrateSkipReasons(doc).map((reason) => historyPart('{reason} skipped', { reason })),
  ];
  return historyCount(n, 'WHOLE drawing, 1 object{extras}', 'WHOLE drawing, {count} objects{extras}', {
    extras: extras.length ? historyPart(', {list}', { list: historyJoin(extras) }) : '',
  });
}

function eligibleIds(spec: PickSpec, doc: CadDocument, ids: ReadonlySet<string>): string[] {
  if (ids.size === 0) return [];
  return doc.entities.filter((e) => ids.has(e.id) && spec.filter(e, doc)).map((e) => e.id);
}

function selectState(name: string, spec: PickSpec, fromScript = false): ActiveCommandState {
  const options = spec.single ? [] : [{ label: 'Done', keyword: 'DONE' }];
  if (spec.allowAll) options.push({ label: 'Whole drawing', keyword: 'ALL' });
  return {
    ...(fromScript ? { fromScript: true } : {}),
    name,
    step: -1,
    mode: 'SELECT',
    prompt: spec.single
      ? `${name}: Click ${spec.one ?? spec.noun}:`
      : `${name}: Select ${spec.noun} (click, or W / C for a window), then Enter:`,
    options,
    points: [],
    entityIds: [],
  };
}

function startSelect(name: string, spec: PickSpec, hadSelection: boolean, fromScript = false): CommandActionResult {
  const guidance = spec.single
    ? historyPart('Click {object} on the canvas (Esc cancels).', { object: pickText(spec.one ?? spec.noun) })
    : historyPart('Select {objects} on the canvas (Esc cancels).', { objects: pickText(spec.noun) });
  return {
    nextState: selectState(name, spec, fromScript),
    logs: [
      hadSelection
        ? historyLine('{cmd}: The current selection has no {objects}. {guidance}', { cmd: name, objects: pickText(spec.noun), guidance })
        : historyLine('{cmd}: {guidance}', { cmd: name, guidance }),
    ],
  };
}

const LOCKED_SPLINE_GUIDANCE = 'SPLINEDIT: The spline is on a locked layer. Unlock its layer or pick an unlocked spline.';
const CONSTRAINED_SPLINE_GUIDANCE = 'SPLINEDIT: This spline has parametric constraints on its points; remove them first (DELCONSTRAINT), because switching changes the point list.';

function splineConversionBlock(doc: CadDocument, spline: CadEntity | undefined, source?: CadEntity): string | null {
  if (spline?.type !== 'spline') return 'SPLINEDIT: The spline no longer exists. Pick another spline with Edit Spline.';
  if (isEntityLocked(spline, doc)) return LOCKED_SPLINE_GUIDANCE;
  if ((doc.constraints ?? []).some((constraint) => constraint.entityIds.includes(spline.id))) return CONSTRAINED_SPLINE_GUIDANCE;
  if (source && spline !== source) return 'SPLINEDIT: The spline changed after the preview. Restart Edit Spline to see a new preview.';
  return null;
}

function isLockedSpline(entity: CadEntity, doc: CadDocument): boolean {
  return entity.type === 'spline' && isEntityLocked(entity, doc);
}

/** True when `state` is a Power Edit verb-first SELECT step (generic Enter / W / C / ALL handling applies). */
export function isPowerEditSelectState(state: ActiveCommandState): boolean {
  return (
    (state.mode === 'SELECT' || state.mode === 'SELECT_W' || state.mode === 'SELECT_C') &&
    Object.prototype.hasOwnProperty.call(POWER_EDIT_PICK_SPECS, state.name)
  );
}

/**
 * Window / Crossing / ALL in a Power Edit SELECT step: keep only objects the command can use, so the
 * highlighted set and its count match what will actually be processed.
 */
export function filterPowerEditSelection(state: ActiveCommandState, res: CommandActionResult, doc: CadDocument): CommandActionResult {
  const next = res.nextState;
  if (!next || !isPowerEditSelectState(next) || next.name !== state.name) return res;
  // Typing W / C (or the first corner) is not a finished pick yet — filter once the window is complete.
  if (next.mode !== 'SELECT') return res;
  const spec = POWER_EDIT_PICK_SPECS[state.name];
  const raw = next.entityIds ?? [];
  // Nothing picked by a plain input (e.g. a typo): keep its own message. A finished empty window still re-asks below.
  if (raw.length === 0 && state.mode === 'SELECT') return res;
  const kept = eligibleIds(spec, doc, new Set(raw));
  // Single-object commands: W / C / Last / Previous / ALL take the first usable object and go on.
  if (spec.single && kept.length > 0) return tryStartPowerEditCommand(state.name, doc, new Set([kept[0]])) ?? res;
  if (spec.single) {
    const why = raw.length === 0 ? historyPart('The window caught nothing') : historyPart('None of those objects can be used');
    const rawIds = new Set(raw);
    const lockedSpline = state.name === 'SPLINEDIT' && doc.entities.some((e) => rawIds.has(e.id) && isLockedSpline(e, doc));
    const message = lockedSpline ? LOCKED_SPLINE_GUIDANCE
      : historyLine('{cmd}: {why} — click {object}.', { cmd: state.name, why, object: pickText(spec.one ?? spec.noun) });
    return { ...res, nextState: selectState(state.name, spec), selection: new Set(), logs: [message] };
  }
  if (kept.length === raw.length) return res;
  const skipped = raw.length - kept.length;
  return {
    ...res,
    nextState: { ...next, entityIds: kept, prompt: `${state.name} (${kept.length} selected): Click more ${spec.noun}, or press Enter to continue:` },
    selection: new Set(kept),
    logs: [historyLineCount(kept.length, '{cmd}: 1 object selected ({skipped} skipped — {why}).', '{cmd}: {count} objects selected ({skipped} skipped — {why}).', {
      cmd: state.name,
      skipped,
      why: spec.skipWhy ? pickText(spec.skipWhy) : historyPart('not {objects}', { objects: pickText(spec.noun) }),
    })],
  };
}

/** Object-pick override for `isObjectPickStep` (OSNAP off while picking objects, on while placing). */
export function powerEditObjectPick(state: ActiveCommandState): boolean | undefined {
  const iso = isoLinkObjectPick(state);
  if (iso !== undefined) return iso;
  if (state.name === 'NCOPY') return state.mode === 'NESTED' || state.mode === 'SELECT';
  if (state.name === 'SELLAYER') return true;
  if (state.name === 'ARRAYEDIT' && state.step === 0) return true;
  return undefined;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function bboxOf(entities: readonly CadEntity[], doc: CadDocument): BBox {
  let bb = emptyBBox();
  for (const e of entities) {
    const eb = entityBBox(e, doc);
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  return bb;
}

function fmt(v: number, doc: CadDocument): string {
  return v.toFixed(Math.max(0, Math.min(6, doc.settings.precision ?? 3)));
}

/** Deviation as % of the curve size (tolerance = 0.01 % of size); empty for a zero-size curve. */
function pctOfSize(dev: number, tolerance: number): string {
  return tolerance > 0 ? `${((dev / tolerance) * 0.01).toPrecision(2)} %` : 'n/a';
}

/** An upper bound that never rounds a small non-zero value down to "0.000" (then: "less than 0.001"). */
function fmtUpTo(v: number, doc: CadDocument): string {
  const p = Math.max(0, Math.min(6, doc.settings.precision ?? 3));
  const step = 10 ** -p;
  return v > 0 && v < step / 2 ? `less than ${step.toFixed(p)}` : fmt(v, doc);
}

const GHOST_PREVIEW_LIMIT = 2500;

function ghostPreview(entities: readonly CadEntity[], dx: number, dy: number): CadEntity[] {
  const out: CadEntity[] = [];
  for (let i = 0; i < entities.length && i < GHOST_PREVIEW_LIMIT; i++) out.push(translateEntity(entities[i], dx, dy));
  return out;
}

/**
 * World-space children of a block/xref that are VISIBLE in the drawing (same layer rules as the canvas), so the ghost
 * and the copy match what the user sees. `hidden` counts children left out because their layer is off/frozen.
 */
function nestedWorldChildren(parent: CadEntity, doc: CadDocument): { children: CadEntity[]; hidden: number } {
  let all: CadEntity[];
  let visible: CadEntity[];
  if (parent.type === 'insert') {
    all = resolveDynamicInsertEntities(parent, doc, { applyLayerVisibility: false });
    visible = resolveDynamicInsertEntities(parent, doc).filter((c) => isEntityVisible(c, doc));
  } else if (parent.type === 'xref') {
    // Same rules as the canvas: nothing is drawn until the reference is loaded, and the xref's own layer overrides apply.
    const m = matBlockTransform(parent.position, parent.rotation, parent.scaleX, parent.scaleY, { x: 0, y: 0 });
    all = parent.entities.map((c) => transformEntityByMatrix(c, m));
    const xrefDoc = xrefChildDoc(doc, parent);
    // A copy lands on the child's layer in THIS drawing, so it must be visible there too (else it would vanish).
    visible = parent.loaded ? all.filter((c) => isEntityVisible(c, xrefDoc) && isEntityVisible(c, doc)) : [];
  } else {
    return { children: [], hidden: 0 };
  }
  const hidden = Math.max(0, all.length - visible.length);
  if (parent.clipPolygon && parent.clipPolygon.length >= 3) {
    visible = clipEntitiesToPolygon(visible, parent.clipPolygon, doc);
  }
  return { children: cloneEntitySetWithRemap(visible, (c) => cloneEntity(c, false)), hidden };
}

const PROJ_MODES: Record<string, Projection2DMode> = {
  TOP: 'iso-top',
  T: 'iso-top',
  LEFT: 'iso-left',
  L: 'iso-left',
  RIGHT: 'iso-right',
  R: 'iso-right',
  DIMETRIC: 'dimetric',
  D: 'dimetric',
  CABINET: 'cabinet',
  CAB: 'cabinet',
  CAVALIER: 'cavalier',
  CAV: 'cavalier',
  CYLINDER: 'cylinder',
  CYL: 'cylinder',
};

const PROJ_LABEL: Record<Projection2DMode, string> = {
  'iso-top': 'Iso Top',
  'iso-left': 'Iso Left',
  'iso-right': 'Iso Right',
  dimetric: 'Dimetric',
  cabinet: 'Cabinet',
  cavalier: 'Cavalier',
  cylinder: 'Cylinder',
};

function isoLabel(state: ActiveCommandState): string {
  return PROJ_LABEL[(state.pendingText as Projection2DMode) ?? 'iso-top'] ?? 'Iso Top';
}

// ---------------------------------------------------------------------------
// START
// ---------------------------------------------------------------------------

export function tryStartPowerEditCommand(
  name: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  opts?: { fromScript?: boolean },
): CommandActionResult | null {
  const fromScript = Boolean(opts?.fromScript);
  const spec = POWER_EDIT_PICK_SPECS[name];
  let ids: string[] = [];
  if (spec) {
    ids = eligibleIds(spec, doc, selectedIds);
    if (name === 'CALIBRATE' && selectedIds.size > ids.length) {
      const reasons = calibrateSkipReasons(doc, doc.entities.filter((e) => selectedIds.has(e.id)));
      if (reasons.length) {
        if (ids.length > 0) {
          const result = calibrateStart(doc, ids, 'SEL');
          return { ...result, selection: new Set(ids), logs: [historyLine('CALIBRATE: Skipped {reasons}.', { reasons: andList(reasons) }), ...(result.logs ?? [])] };
        }
        return {
          nextState: selectState(name, spec),
          selection: new Set(),
          logs: [historyLine('CALIBRATE: Skipped {reasons}. Select unlocked objects without a Fix constraint.', { reasons: andList(reasons) })],
        };
      }
    }
    if (ids.length === 0) {
      if (name === 'SPLINEDIT' && selectedIds.size > 0 && doc.entities.some((e) => selectedIds.has(e.id) && isLockedSpline(e, doc))) {
        return { nextState: selectState(name, spec), selection: new Set(), logs: [LOCKED_SPLINE_GUIDANCE] };
      }
      return startSelect(name, spec, selectedIds.size > 0, fromScript);
    }
  }

  switch (name) {
    case 'SELECTSIMILAR':
      return runSelectSimilar(doc, ids, { layer: true, color: false, size: false });

    case 'SELLAYER': {
      if (selectedIds.size > 0) {
        const layers = [...new Set(doc.entities.filter((e) => selectedIds.has(e.id)).map((e) => e.layer))];
        return selectLayersResult(doc, layers);
      }
      const top = layersWithVisibleObjects(doc).slice(0, 6);
      return {
        nextState: {
          name: 'SELLAYER',
          step: 0,
          prompt: `SELLAYER: Click an object on the layer, or choose a layer (Enter = "${doc.currentLayer}"):`,
          options: top.map((l) => ({ label: `${l.name} (${l.count})`, keyword: l.name })),
          points: [],
        },
        logs: ['SELLAYER: Click any object on the layer you want, pick a layer chip, or type a layer name.'],
      };
    }

    case 'SPLINEDIT': {
      const sp = doc.entities.find((e) => e.id === ids[0]);
      if (!sp || sp.type !== 'spline') return null;
      const modeLabel = sp.mode === 'cv' ? 'Control points' : 'Fit points';
      return {
        logs: [
          'SPLINEDIT: The curve passes through fit points. Control points pull it toward them. A fit approximation must stay within 0.01% of the original size.',
        ],
        nextState: {
          name: 'SPLINEDIT',
          step: 0,
          prompt: `SPLINEDIT (${modeLabel}, ${sp.closed ? 'closed' : 'open'}): Choose how to edit the spline:`,
          options: [
            { label: sp.mode === 'cv' ? 'Edit as Fit points' : 'Edit as Control points', keyword: sp.mode === 'cv' ? 'FIT' : 'CV' },
            { label: sp.closed ? 'Open' : 'Close', keyword: 'CLOSE' },
            { label: 'Reverse direction', keyword: 'REVERSE' },
          ],
          points: [],
          entityIds: [sp.id],
        },
      };
    }

    case 'GOTOURL': {
      const ent = doc.entities.find((e) => e.id === ids[0]);
      if (!ent) return null;
      if (ent.url) {
        return {
          nextState: {
            name: 'GOTOURL',
            step: 0,
            prompt: `GOTOURL: Link is ${ent.url} — Open it, Remove it, or type a new web address:`,
            options: [
              { label: 'Open link ↗', keyword: 'OPEN' },
              { label: 'Remove link', keyword: 'REMOVE' },
            ],
            points: [],
            entityIds: [ent.id],
          },
          expectText: true,
        };
      }
      return {
        nextState: {
          name: 'GOTOURL',
          step: 0,
          prompt: 'GOTOURL: Type the web address to attach (e.g. https://example.com):',
          options: [],
          points: [],
          entityIds: [ent.id],
        },
        expectText: true,
      };
    }

    case 'CALIBRATE': {
      return calibrateStart(doc, ids, 'SEL');
    }

    case 'ISOLINK':
      return startIsoLink(doc, ids);

    case 'ISOPROJECT':
      return {
        nextState: {
          name: 'ISOPROJECT',
          step: 0,
          mode: 'MODE',
          prompt: `ISOPROJECT (${ids.length} object${ids.length === 1 ? '' : 's'}): Choose projection (Enter = Iso Top):`,
          options: [
            { label: 'Iso Top', keyword: 'TOP' },
            { label: 'Iso Left', keyword: 'LEFT' },
            { label: 'Iso Right', keyword: 'RIGHT' },
            { label: 'Dimetric', keyword: 'DIMETRIC' },
            { label: 'Cabinet', keyword: 'CABINET' },
            { label: 'Cavalier', keyword: 'CAVALIER' },
            { label: 'Cylinder', keyword: 'CYLINDER' },
          ],
          points: [],
          entityIds: ids,
        },
      };

    case 'NCOPY': {
      const parent = doc.entities.find((e) => e.id === ids[0]);
      if (!parent) return null;
      if (parent.type === 'xref' && !parent.loaded) {
        return { nextState: null, logs: [historyLine('NCOPY: The external reference "{name}" is not loaded — load it first (Xref Manager), then run NCOPY again.', { name: parent.name })] };
      }
      const { children, hidden } = nestedWorldChildren(parent, doc);
      const label = parent.type === 'insert' ? `block "${parent.blockName}"` : parent.type === 'xref' ? `xref "${parent.name}"` : 'object';
      const hiddenNote = hidden ? historyCount(hidden,
        ' 1 object on layers that are off or frozen is left out (a copy there would not show).',
        ' {count} objects on layers that are off or frozen are left out (a copy there would not show).') : '';
      if (children.length === 0) {
        return {
          nextState: null,
          logs: [hidden
            ? historyLineCount(hidden,
              'NCOPY: Nothing visible to copy — the 1 object in the {source} is on a layer that is off or frozen. Turn that layer on first.',
              'NCOPY: Nothing visible to copy — all {count} objects in the {source} are on layers that are off or frozen. Turn those layers on first.',
              { source: ncopySourceText(label) })
            : 'NCOPY: The block has no geometry to copy.'],
        };
      }
      return {
        nextState: ncopyBaseState(label, children, []),
        logs: [historyLineCount(children.length,
          'NCOPY: 1 visible object in {source}.{hidden} Click a base point and then where the copy goes, or choose Pick objects / In place.',
          'NCOPY: {count} visible objects in {source}.{hidden} Click a base point and then where the copy goes, or choose Pick objects / In place.',
          { source: ncopySourceText(label), hidden: hiddenNote })],
      };
    }

    case 'FLATTEN': {
      const z = countDocumentZ(doc);
      if (z.zValues === 0 && z.nonFinite === 0) {
        return {
          nextState: null,
          pushUndo: false,
          outcome: {
            cmd: 'FLATTEN',
            summary: historyLineCount(doc.entities.length, 'The 1 object already lies on Z = 0.', 'All {count} objects already lie on Z = 0.'),
            tone: 'info',
            scope: 'drawing',
            zero: true,
          },
          logs: ['FLATTEN: Nothing to flatten — no object has a Z height (DXF/DWG import already stores 2D only).'],
        };
      }
      const { doc: flat, changedIds } = flattenDocument2DWithStats(doc);
      const summary =
        z.zValues > 0
          ? historyLine('Reset {values} on {objects}{blocks}.', {
            values: historyCount(z.zValues, '1 Z value', '{count} Z values'),
            objects: historyCount(z.objects, '1 object', '{count} objects'),
            blocks: z.inBlocks ? historyPart(' (+{count} in blocks)', { count: z.inBlocks }) : '',
          })
          : historyLineCount(z.nonFinite, 'Repaired 1 invalid number to 0.', 'Repaired {count} invalid numbers to 0.');
      return {
        nextState: null,
        docPatch: () => flat,
        pushUndo: true,
        undoLabel: `Flatten (${z.objects || changedIds.length})`,
        outcome: {
          cmd: 'FLATTEN',
          summary,
          tone: 'success',
          scope: 'drawing',
          zero: false,
          changedIds,
        },
        logs: [
          z.zValues > 0
            ? historyLine('FLATTEN: Removed {values} from {objects}{blocks}. The drawing is now flat (Z = 0).', {
              values: historyCount(z.zValues, '1 Z value', '{count} Z values'),
              objects: historyCount(z.objects, '1 object', '{count} objects'),
              blocks: z.inBlocks ? historyPart(' ({count} inside block definitions)', { count: z.inBlocks }) : '',
            })
            : 'FLATTEN: No Z heights found.',
          ...(z.nonFinite ? [historyLineCount(z.nonFinite,
            'FLATTEN: Also repaired 1 invalid number (NaN/Infinity) to 0.', 'FLATTEN: Also repaired {count} invalid numbers (NaN/Infinity) to 0.')] : []),
        ],
      };
    }

    case 'PURE2D': {
      if (readPure2DImports()) {
        return {
          nextState: {
            name: 'PURE2D',
            mode: 'ENABLED',
            step: 0,
            prompt: 'PURE2D: "Enforce pure 2D" is ON (future DXF/DWG imports are flattened). Apply again (Enter) or turn Off:',
            options: [
              { label: 'Apply again', keyword: 'APPLY' },
              { label: 'Turn Off', keyword: 'OFF' },
            ],
            points: [],
          },
        };
      }
      return {
        nextState: {
          name: 'PURE2D',
          step: 0,
          prompt: 'PURE2D: Flatten this drawing once (Enter) or also flatten future DXF/DWG imports?',
          options: [
            { label: 'This drawing only', keyword: 'ONCE' },
            { label: 'Also enable pure 2D', keyword: 'ON' },
          ],
          points: [],
        },
      };
    }

    case 'SIMPLIFYCURVES': {
      // simplify-tolerance-01: the user picks the tolerance and sees the result first. Scripts and AI scripts give no
      // number, so they keep today's result (0.05 in drawing units, applied at once).
      if (!fromScript) return simplifyPreview(doc, ids, suggestedSimplifyTolerance(doc.settings.units));
      const res = simplifyImportedMicroSegments(doc, ids, SIMPLIFY_LEGACY_TOLERANCE);
      if (res.simplifiedCount === 0) {
        return {
          nextState: null,
          logs: [historyLineCount(ids.length,
            'SIMPLIFYCURVES: Checked 1 polyline — it had no micro-segments to merge (nothing changed).',
            'SIMPLIFYCURVES: Checked {count} polylines — none had micro-segments to merge (nothing changed).')],
        };
      }
      return {
        nextState: null,
        docPatch: (d) => simplifyImportedMicroSegments(d, ids, SIMPLIFY_LEGACY_TOLERANCE).doc,
        pushUndo: true,
        selection: new Set(ids),
        logs: [historyLineCount(ids.length,
          'SIMPLIFYCURVES: Simplified {simplified} of 1 polyline, removed {vertices} (Ctrl+Z to undo).',
          'SIMPLIFYCURVES: Simplified {simplified} of {count} polylines, removed {vertices} (Ctrl+Z to undo).', {
            simplified: res.simplifiedCount,
            vertices: historyCount(res.verticesSaved, '1 tiny vertex', '{count} tiny vertices'),
          })],
      };
    }

    case 'ARRAYEDIT': {
      const member = doc.entities.find((e) => selectedIds.has(e.id) && e.arrayMeta);
      if (member?.arrayMeta) return openArrayEditor(member.arrayMeta.arrayId, doc);
      return {
        nextState: { name: 'ARRAYEDIT', step: 0, prompt: 'ARRAYEDIT: Click any object of an array made with Array:', options: [], points: [] },
        logs: ['ARRAYEDIT: Click a member of the array — it opens in the Array dialog for editing.'],
      };
    }

    default:
      return null; // REVERSE / TCASE / TXTEXP / BURST / SLOTEQUAL: gating passed, existing runners do the work.
  }
}

// ---------------------------------------------------------------------------
// SIMPLIFYCURVES with a tolerance and a preview (simplify-tolerance-01)
// ---------------------------------------------------------------------------

/** Quick choices in millimetres; shown converted to the drawing's unit. */
const SIMPLIFY_PRESETS_MM = [0.05, 0.1, 0.25, 0.5];
const SIMPLIFY_HINT_MAX_POINTS = 20000;
const UNIT_IN_MM: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

function tolText(v: number): string {
  return String(Number(v.toPrecision(6)));
}

function simplifyChips(doc: CadDocument, current: number, extra?: number): ActiveCommandState['options'] {
  const unit = doc.settings.units ?? 'mm';
  const mm = UNIT_IN_MM[unit] ?? 1;
  // Other units get round values of their own (0.004 in, not 0.0039 in).
  const values = SIMPLIFY_PRESETS_MM.map((v) => (mm === 1 ? v : Number((v / mm).toPrecision(1))));
  if (extra !== undefined && !values.includes(extra)) values.unshift(extra);
  return values.map((v) => ({ label: `${tolText(v)} ${unit}`, keyword: tolText(v), pressed: Math.abs(v - current) <= current * 1e-9 }));
}

function simplifyNotes(plan: ReturnType<typeof planSimplifyCurves>): string[] {
  const notes: string[] = [];
  if (plan.hatchesFollowing) {
    notes.push(historyLineCount(plan.hatchesFollowing,
      'SIMPLIFYCURVES: 1 associative hatch follows the new outline.',
      'SIMPLIFYCURVES: {count} associative hatches follow the new outlines.'));
  }
  if (plan.dimensionsKept) {
    notes.push(historyLineCount(plan.dimensionsKept,
      'SIMPLIFYCURVES: 1 dimension is attached — its points stay, so it keeps its value.',
      'SIMPLIFYCURVES: {count} dimensions are attached — their points stay, so they keep their values.'));
  }
  if (plan.skippedConstrained) {
    notes.push(historyLineCount(plan.skippedConstrained,
      'SIMPLIFYCURVES: 1 polyline with constraints or slot rules is left as it is.',
      'SIMPLIFYCURVES: {count} polylines with constraints or slot rules are left as they are.'));
  }
  if (plan.refined) {
    notes.push(historyLineCount(plan.refined,
      'SIMPLIFYCURVES: 1 polyline uses a smaller tolerance in places, so it does not cross itself or another line.',
      'SIMPLIFYCURVES: {count} polylines use a smaller tolerance in places, so they do not cross themselves or another line.'));
  }
  return notes;
}

/** The largest tolerance a hint may offer: 5 % of the chosen lines' size. */
function simplifyLimit(doc: CadDocument, ids: string[]): number {
  const bb = bboxOf(doc.entities.filter((e) => ids.includes(e.id)), doc);
  const size = isBBoxValid(bb) ? Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY) : 0;
  return Number((size * 0.05).toPrecision(2));
}

function simplifyPreview(doc: CadDocument, ids: string[], tolerance: number): CommandActionResult {
  const unit = doc.settings.units ?? 'mm';
  const plan = planSimplifyCurves(doc, ids, tolerance);
  const base: ActiveCommandState = {
    name: 'SIMPLIFYCURVES',
    step: 0,
    mode: 'TOL',
    prompt: '',
    options: [],
    points: [],
    entityIds: ids,
    numbers: [tolerance],
    ghostEntities: [...plan.changed.values()].slice(0, GHOST_PREVIEW_LIMIT),
    previewSources: doc.entities.filter((e) => plan.changed.has(e.id)),
  };
  const tol = tolText(tolerance);
  const before = plan.pointsBefore;
  const after = plan.pointsAfter;
  if (plan.changed.size > 0) {
    // Bumps larger than the tolerance stay: say so, and which tolerance straightens the line (User Test r2).
    // The search costs about a dozen quick plans, so very large selections skip it to keep the preview fast.
    const straighter = before <= SIMPLIFY_HINT_MAX_POINTS
      ? findStraighteningSimplifyTolerance(doc, ids, tolerance, after, simplifyLimit(doc, ids))
      : null;
    return {
      nextState: {
        ...base,
        prompt: `SIMPLIFYCURVES: ${before} → ${after} points within ${tol} ${unit}. Type another tolerance, or press Enter to apply:`,
        options: [{ label: 'Apply', keyword: 'APPLY' }, ...simplifyChips(doc, tolerance, straighter?.tolerance)],
      },
      // No selection highlight on the old line while the preview shows, so the new line stands out on top.
      selection: new Set<string>(),
      logs: [
        historyLineCount(plan.checked,
          'SIMPLIFYCURVES: Preview at {tolerance} {unit}: {before} → {after} points, at most {deviation} {unit} from the old line. Enter applies, Esc changes nothing.',
          'SIMPLIFYCURVES: Preview at {tolerance} {unit}: {before} → {after} points on {changed} of {count} polylines, at most {deviation} {unit} from the old line. Enter applies, Esc changes nothing.', {
            tolerance: tol, unit, before: plan.pointsBefore, after: plan.pointsAfter, changed: plan.changed.size, deviation: fmtUpTo(plan.maxDeviation, doc),
          }),
        ...(straighter
          ? [historyLine('SIMPLIFYCURVES: Bumps larger than {tolerance} {unit} remain, so the line is not smooth yet. A tolerance of {hint} {unit} gives {after} points — the line may then move up to {hint} {unit}.', {
            tolerance: tol, unit, hint: tolText(straighter.tolerance), after: straighter.pointsAfter,
          })]
          : []),
        ...simplifyNotes(plan),
      ],
    };
  }
  if (plan.checked === 0) {
    return {
      nextState: null,
      logs: ['SIMPLIFYCURVES: Nothing to simplify — the chosen polylines have constraints or slot rules that count their points.'],
    };
  }
  // Nothing within the tolerance: say why, and which tolerance would give a result.
  const limit = simplifyLimit(doc, ids);
  const hint = limit > tolerance ? findWorkingSimplifyTolerance(doc, ids, tolerance, limit) : null;
  return {
    nextState: {
      ...base,
      prompt: `SIMPLIFYCURVES: Nothing to remove within ${tol} ${unit}. Type a larger tolerance, or press Enter to finish:`,
      options: simplifyChips(doc, tolerance, hint?.tolerance),
    },
    logs: [
      historyLine('SIMPLIFYCURVES: Nothing changes at {tolerance} {unit} — removing any point would move the line more than that.', { tolerance: tol, unit }),
      hint
        ? historyLine('SIMPLIFYCURVES: A tolerance of {hint} {unit} removes {removed} of {count} points — click it or type it.', {
          hint: tolText(hint.tolerance), unit, removed: hint.removed, count: plan.pointsBefore,
        })
        : historyLine('SIMPLIFYCURVES: Even at {limit} {unit} no point can go: each one is a corner, a true arc or shared with another line.', { limit: tolText(Math.max(limit, tolerance)), unit }),
      ...simplifyNotes(plan),
    ],
  };
}

function simplifyApply(state: ActiveCommandState, doc: CadDocument): CommandActionResult {
  const ids = state.entityIds ?? [];
  const tolerance = state.numbers?.[0] ?? suggestedSimplifyTolerance(doc.settings.units);
  const sources = state.previewSources ?? [];
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  if (sources.some((e) => byId.get(e.id) !== e)) {
    return { nextState: null, logs: ['SIMPLIFYCURVES: The polylines changed after the preview. Start Simplify Curves again to see a new preview.'] };
  }
  const plan = planSimplifyCurves(doc, ids, tolerance);
  if (plan.changed.size === 0) return { nextState: null, logs: ['SIMPLIFYCURVES: Nothing changed.'] };
  const applied = applySimplifyCurvesPlan(doc, plan);
  const unit = doc.settings.units ?? 'mm';
  return {
    nextState: null,
    docPatch: (d) => (d === doc ? applied : applySimplifyCurvesPlan(d, plan, doc)),
    pushUndo: true,
    selection: new Set(plan.changed.keys()),
    logs: [historyLineCount(plan.checked,
      'SIMPLIFYCURVES: Simplified 1 polyline: {before} → {after} points, at most {deviation} {unit} from the old line (Ctrl+Z to undo).',
      'SIMPLIFYCURVES: Simplified {changed} of {count} polylines: {before} → {after} points, at most {deviation} {unit} from the old line (Ctrl+Z to undo).', {
        changed: plan.changed.size, before: plan.pointsBefore, after: plan.pointsAfter, deviation: fmtUpTo(plan.maxDeviation, doc), unit,
      })],
  };
}

function openArrayEditor(arrayId: string, doc: CadDocument): CommandActionResult {
  // Dry run first: an array that cannot be rebuilt safely is explained right away, not after editing the dialog.
  const check = updateAssociativeArray(doc, arrayId, {});
  if (check.error) return { nextState: null, logs: [historyLine('ARRAYEDIT: {reason}', { reason: historyPart(check.error) })] };
  const moved = check.movedCenter;
  return {
    nextState: null,
    // A polar array moved as a whole: the dialog starts from its real center (a draft — Cancel changes nothing).
    openDialog: 'array',
    dialogTab: `edit:${arrayId}`,
    logs: [
      ...(moved ? [historyLine('ARRAYEDIT: This array was moved after it was made — the dialog uses its real center {x}, {y}.', { x: moved.x.toFixed(2), y: moved.y.toFixed(2) })] : []),
      'ARRAYEDIT: Edit rows, columns, spacing or count in the Array dialog, then click Update Array.',
    ],
  };
}

function applyPure2D(doc: CadDocument, enable: boolean): CommandActionResult {
  const z = countDocumentZ(doc);
  const next = flattenDocument2D(doc);
  return {
    nextState: null,
    ...(enable ? { pure2DImports: true } : {}),
    ...(next !== doc ? { docPatch: () => next, pushUndo: true } : {}),
    logs: [
      z.zValues > 0
        ? historyLineCount(z.zValues, 'PURE2D: Removed 1 Z value{blocks}. The drawing is flat (Z = 0).', 'PURE2D: Removed {count} Z values{blocks}. The drawing is flat (Z = 0).', {
          blocks: z.inBlocks ? historyCount(z.inBlocks, ' (1 object inside block definitions)', ' ({count} objects inside block definitions)') : '',
        })
        : 'PURE2D: No Z heights found — the drawing is already flat.',
      ...(z.nonFinite ? [historyLineCount(z.nonFinite,
        'PURE2D: Also repaired 1 invalid number (NaN/Infinity) to 0.', 'PURE2D: Also repaired {count} invalid numbers (NaN/Infinity) to 0.')] : []),
      ...(enable ? ['PURE2D: Setting "Enforce pure 2D" is now ON — future DXF/DWG imports are flattened too. Run PURE2D again and choose Turn Off to stop.'] : []),
    ],
  };
}

function selectLayersResult(doc: CadDocument, layers: string[]): CommandActionResult {
  const ids = new Set<string>();
  for (const l of layers) for (const id of selectByLayer(doc, l)) ids.add(id);
  return {
    nextState: null,
    selection: ids,
    logs: [historyLineCount(ids.size, 'SELLAYER: Selected 1 object on layer {layers}.', 'SELLAYER: Selected {count} objects on layer {layers}.', {
      layers: layers.map((l) => `"${l}"`).join(', '),
    })],
  };
}

function runSelectSimilar(
  doc: CadDocument,
  seeds: string[],
  c: { layer: boolean; color: boolean; size: boolean },
): CommandActionResult {
  const sel = selectSimilarByCriteria(doc, new Set(seeds), c);
  const onOff = (v: boolean) => (v ? 'on' : 'off');
  return {
    nextState: {
      name: 'SELECTSIMILAR',
      step: 0,
      mode: 'REFINE',
      prompt: `SELECTSIMILAR: ${sel.size} selected (same ${describeSimilarCriteria(c)}). Refine, or Enter to finish:`,
      options: [
        // "Same size" only where the object type has a defined size (radius, length, height, scale…).
        ...(doc.entities.some((e) => seeds.includes(e.id) && entitySizeKey(e) !== null)
          ? [{ label: `Same size: ${onOff(c.size)}`, keyword: 'SIZE', pressed: c.size }]
          : []),
        { label: `Same color: ${onOff(c.color)}`, keyword: 'COLOR', pressed: c.color },
        { label: `Same layer: ${onOff(c.layer)}`, keyword: 'LAYER', pressed: c.layer },
        { label: 'Done', keyword: 'DONE' },
      ],
      points: [],
      entityIds: seeds,
      numbers: [c.layer ? 1 : 0, c.color ? 1 : 0, c.size ? 1 : 0],
    },
    selection: sel,
    logs: [historyLineCount(sel.size, 'SELECTSIMILAR: Selected 1 object with the same {criteria}.', 'SELECTSIMILAR: Selected {count} objects with the same {criteria}.', {
      criteria: historyJoin([
        historyPart('type'),
        ...(c.layer ? [historyPart('layer')] : []),
        ...(c.color ? [historyPart('color')] : []),
        ...(c.size ? [historyPart('size')] : []),
      ], ' + '),
    })],
  };
}

/** The block or xref NCOPY copies from ('block "Door"', 'xref "Site"', 'object', 'the block') in the UI language. */
function ncopySourceText(label: string): HistoryText {
  const named = /^(block|xref) "(.*)"$/s.exec(label);
  if (named) return named[1] === 'block' ? historyPart('block "{name}"', { name: named[2] }) : historyPart('xref "{name}"', { name: named[2] });
  return label === 'object' ? historyPart('object') : historyPart('the block');
}

function ncopyBaseState(label: string, children: CadEntity[], chosen: string[]): ActiveCommandState {
  const n = chosen.length > 0 ? chosen.length : children.length;
  return {
    name: 'NCOPY',
    step: 0,
    mode: 'BASE',
    prompt: `NCOPY (${n} of ${children.length} from ${label}): Click a base point:`,
    options: [
      { label: 'Pick objects…', keyword: 'PICK' },
      { label: 'In place', keyword: 'INPLACE' },
    ],
    points: [],
    entityIds: chosen,
    ghostEntities: children,
    pendingText: label,
  };
}

function ncopyChosen(state: ActiveCommandState): CadEntity[] {
  const all = state.ghostEntities ?? [];
  const chosen = new Set(state.entityIds ?? []);
  return chosen.size > 0 ? all.filter((e) => chosen.has(e.id)) : all;
}

function commitCopies(entities: CadEntity[], dx: number, dy: number, log: string): CommandActionResult {
  const placed = cloneEntitySetWithRemap(entities, (e) => translateEntity(e, dx, dy));
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, entities: [...d.entities, ...placed] }),
    pushUndo: true,
    selection: new Set(placed.map((e) => e.id)),
    logs: [log],
  };
}

// ---------------------------------------------------------------------------
// POINT
// ---------------------------------------------------------------------------

export function tryHandlePowerEditPoint(
  state: ActiveCommandState,
  worldPt: Point2D,
  doc: CadDocument,
  pickTol: number,
): CommandActionResult | null {
  if (isPowerEditSelectState(state) && state.mode !== 'SELECT') return null; // W / C corner: commandRunner
  if (isPowerEditSelectState(state) && state.mode === 'SELECT') {
    if (state.name === 'ISOLINK') {
      const manage = isoLinkSelectPoint(state, worldPt, doc, pickTol);
      if (manage) return manage;
    }
    const spec = POWER_EDIT_PICK_SPECS[state.name];
    const hit = pickBestEntity(doc, worldPt, pickTol, (e) => spec.filter(e, doc));
    if (!hit) {
      const any = pickBestEntity(doc, worldPt, pickTol);
      if (any && state.name === 'CALIBRATE') {
        const reason = isEntityLocked(any, doc) ? historyPart('is on a locked layer') : historyPart('is held by a Fix constraint');
        return { nextState: state, logs: [historyLine('CALIBRATE: That {type} {reason}. Pick an unlocked object without a Fix constraint.', { type: any.type, reason })] };
      }
      if (any && state.name === 'SPLINEDIT' && isLockedSpline(any, doc)) {
        return { nextState: state, logs: [LOCKED_SPLINE_GUIDANCE] };
      }
      return {
        nextState: state,
        logs: [
          any
            ? historyLine('{cmd}: That {type} cannot be used here — click {object}.', { cmd: state.name, type: any.type, object: pickText(spec.one ?? spec.noun) })
            : spec.single
              ? historyLine('{cmd}: No object there — click {object}.', { cmd: state.name, object: pickText(spec.one ?? spec.noun) })
              : historyLine('{cmd}: No object there — click {object}, or press Enter when done.', { cmd: state.name, object: pickText(spec.one ?? spec.noun) }),
        ],
      };
    }
    if (spec.single) return tryStartPowerEditCommand(state.name, doc, new Set([hit.id]));
    const current = new Set(state.entityIds ?? []);
    // Like the core SELECT step: a click on a grouped object (e.g. an imported PDF) takes its whole group.
    const hitUnit = selectionUnitKey(hit);
    const picked = hitUnit
      ? doc.entities.filter((e) => selectionUnitKey(e) === hitUnit && spec.filter(e, doc)).map((e) => e.id)
      : [hit.id];
    const removing = current.has(hit.id);
    for (const id of picked) {
      if (removing) current.delete(id);
      else current.add(id);
    }
    const arr = [...current];
    return {
      nextState: { ...state, entityIds: arr, prompt: `${state.name} (${arr.length} selected): Click more ${spec.noun}, or press Enter to continue:` },
      selection: current,
    };
  }

  switch (state.name) {
    case 'ISOLINK':
      return handleIsoLinkPoint(state, worldPt, doc, pickTol);

    case 'SELLAYER': {
      const hit = pickBestEntity(doc, worldPt, pickTol);
      if (!hit) return { nextState: state, logs: ['SELLAYER: No object there — click an object on the layer you want.'] };
      return selectLayersResult(doc, [hit.layer]);
    }

    case 'ARRAYEDIT': {
      if (state.step !== 0) return null;
      const ent = pickBestEntity(doc, worldPt, pickTol, (e) => Boolean(e.arrayMeta));
      if (!ent?.arrayMeta) {
        return { nextState: state, logs: ['ARRAYEDIT: That object is not part of an array made with Array — click an array member.'] };
      }
      return openArrayEditor(ent.arrayMeta.arrayId, doc);
    }

    case 'CALIBRATE': {
      if (state.step === 0) {
        return { nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'CALIBRATE: Pick the second point of the known distance:' } };
      }
      if (state.step === 1) {
        const measured = dist(state.points[0], worldPt);
        if (!(measured > 1e-9)) return { nextState: state, logs: ['CALIBRATE: The two points must be different.'] };
        return {
          nextState: {
            ...state,
            step: 2,
            points: [state.points[0], worldPt],
            basePoint: null,
            prompt: `CALIBRATE (measured ${fmt(measured, doc)} ${doc.settings.units}): Type the TRUE distance between the two points:`,
          },
          expectText: true,
        };
      }
      return { nextState: state };
    }

    case 'ISOPROJECT': {
      if (state.mode !== 'PLACE') return { nextState: state, logs: ['ISOPROJECT: Choose a projection first (chips or type TOP/LEFT/…).'] };
      const ghost = state.ghostEntities ?? [];
      const base = state.basePoint ?? worldPt;
      return commitCopies(
        ghost,
        worldPt.x - base.x,
        worldPt.y - base.y,
        historyLineCount(ghost.length, 'ISOPROJECT ({mode}): Placed 1 projected object.', 'ISOPROJECT ({mode}): Placed {count} projected objects.', { mode: historyPart(isoLabel(state)) }),
      );
    }

    case 'NCOPY': {
      if (state.mode === 'NESTED') {
        const pool = state.ghostEntities ?? [];
        const hit = pickBestEntity({ ...doc, entities: pool }, worldPt, pickTol);
        if (!hit) return { nextState: state, logs: ['NCOPY: No object of the block there — click inside the block.'] };
        const chosen = new Set(state.entityIds ?? []);
        if (chosen.has(hit.id)) chosen.delete(hit.id);
        else chosen.add(hit.id);
        return {
          nextState: {
            ...state,
            entityIds: [...chosen],
            prompt: `NCOPY: ${chosen.size} object(s) chosen — click more objects inside the block, or Enter when done:`,
          },
        };
      }
      if (state.mode === 'BASE') {
        return {
          // The Pick objects / In place chips belong to the base-point step only.
          nextState: { ...state, mode: 'DEST', step: 1, points: [worldPt], basePoint: worldPt, options: [], prompt: 'NCOPY: Specify second point (where the copy goes):' },
        };
      }
      if (state.mode === 'DEST') {
        const base = state.points[0] ?? worldPt;
        const items = ncopyChosen(state);
        return commitCopies(items, worldPt.x - base.x, worldPt.y - base.y, historyLineCount(items.length,
          'NCOPY: Copied 1 object out of {source}; the block is unchanged.', 'NCOPY: Copied {count} objects out of {source}; the block is unchanged.',
          { source: ncopySourceText(state.pendingText ?? 'the block') }));
      }
      return null;
    }

    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// INPUT (typed text, chips, Enter)
// ---------------------------------------------------------------------------

export function tryHandlePowerEditInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
  cursorWorld: Point2D | null = null,
  pickTol = 1,
): CommandActionResult | null {
  const trimmed = rawInput.trim();
  const up = trimmed.toUpperCase();
  if (isPowerEditSelectState(state)) {
    // Explicit "Whole drawing" chip: start straight away (no extra Done) with the full, stated scope.
    const spec = POWER_EDIT_PICK_SPECS[state.name];
    if (spec.allowAll && state.mode === 'SELECT' && up === 'ALL') {
      const ids = wholeDrawingIds(state.name, doc);
      if (state.name === 'CALIBRATE') {
        if (ids.length > 0) return calibrateStart(doc, ids, 'ALL');
        const reasons = calibrateSkipReasons(doc);
        if (reasons.length) {
          return {
            nextState: state,
            logs: [historyLine('CALIBRATE: Skipped {reasons}. Unlock layers or remove Fix constraints, then select objects to scale.', { reasons: andList(reasons) })],
          };
        }
      }
      if (ids.length === 0) return { nextState: state, logs: [historyLine('{cmd}: The drawing has no {objects}.', { cmd: state.name, objects: pickText(spec.noun) })] };
      return tryStartPowerEditCommand(state.name, doc, new Set(ids), { fromScript: Boolean(state.fromScript) });
    }
    return null; // generic SELECT handling (Enter/W/C/ALL) in commandRunner, filtered by filterPowerEditSelection
  }
  /** Typed coordinates (x,y / @dx,dy / polar) on a point step behave exactly like a click. */
  const typedPoint = (): CommandActionResult | null => {
    if (!trimmed) return null;
    const parsed = parseCadInput(trimmed, state.basePoint ?? null, cursorWorld, doc.ucs);
    return parsed.kind === 'point' ? tryHandlePowerEditPoint(state, parsed.point, doc, pickTol) : null;
  };

  switch (state.name) {
    case 'ISOLINK':
      return handleIsoLinkInput(state, rawInput, doc, cursorWorld);

    case 'SELECTSIMILAR': {
      if (state.mode !== 'REFINE') return null;
      if (!up || up === 'DONE' || up === 'D') {
        return { nextState: null, logs: ['SELECTSIMILAR: Done.'] };
      }
      const [l = 1, c = 0, s = 0] = state.numbers ?? [];
      const next = { layer: l === 1, color: c === 1, size: s === 1 };
      if (up === 'SIZE' || up === 'S') next.size = !next.size;
      else if (up === 'COLOR' || up === 'C') next.color = !next.color;
      else if (up === 'LAYER' || up === 'L') next.layer = !next.layer;
      else return { nextState: state, logs: ['SELECTSIMILAR: Choose Same size, Same color, Same layer, or press Enter.'] };
      return runSelectSimilar(doc, state.entityIds ?? [], next);
    }

    case 'SELLAYER': {
      const target = trimmed ? doc.layers.find((l) => l.name.toLowerCase() === trimmed.toLowerCase())?.name : doc.currentLayer;
      if (!target) return { nextState: state, logs: [historyLine('SELLAYER: No layer named "{name}".', { name: trimmed })] };
      return selectLayersResult(doc, [target]);
    }

    case 'SPLINEDIT': {
      if (state.mode === 'CONFIRM_FIT') {
        if (up === 'CANCEL') {
          return { nextState: null, logs: ['SPLINEDIT: Conversion cancelled.'] };
        }
        if (up !== 'APPLY') return { nextState: state, logs: ['SPLINEDIT: Choose Apply or Cancel.'] };
        const [fit] = state.ghostEntities ?? [];
        const [source] = state.previewSources ?? [];
        if (fit?.type !== 'spline' || !source) return { nextState: null };
        const block = splineConversionBlock(doc, doc.entities.find((e) => e.id === fit.id), source);
        if (block) return { nextState: null, logs: [block] };
        return {
          nextState: null,
          docPatch: (d) => splineConversionBlock(d, d.entities.find((e) => e.id === fit.id), source)
            ? d
            : { ...d, entities: d.entities.map((e) => (e.id === fit.id ? fit : e)) },
          pushUndo: true,
          selection: new Set([fit.id]),
          logs: [historyLine('SPLINEDIT: Converted to {count} fit points. Undo restores the original spline.', { count: fit.points.length })],
        };
      }
      const id = state.entityIds?.[0];
      const sp = doc.entities.find((e) => e.id === id);
      if (up !== 'CV' && up !== 'FIT') {
        if (['CLOSE', 'C', 'OPEN', 'REVERSE', 'R'].includes(up) && sp && isLockedSpline(sp, doc)) {
          return { nextState: null, logs: [LOCKED_SPLINE_GUIDANCE] };
        }
        return null; // Close / Reverse: existing runner
      }
      const block = splineConversionBlock(doc, sp);
      if (block) return { nextState: null, logs: [block] };
      if (!sp || sp.type !== 'spline') return { nextState: null };
      const target = up === 'CV' ? 'cv' : 'fit';
      const label = target === 'cv' ? historyPart('Control points (CV)') : historyPart('Fit points');
      if ((sp.mode === 'cv' ? 'cv' : 'fit') === target) return { nextState: null, logs: [historyLine('SPLINEDIT: The spline already uses {mode}.', { mode: label })] };
      const conv = convertSplineMode(sp, target);
      if (!(conv.maxDeviation <= conv.tolerance)) {
        return {
          nextState: null,
          logs: [historyLine('SPLINEDIT: Could not switch to {mode} without changing the shape (deviation {deviation}, {percent} of its size; the limit is 0.01 %). The spline was kept as it is.', {
            mode: label, deviation: fmtUpTo(conv.maxDeviation, doc), percent: pctOfSize(conv.maxDeviation, conv.tolerance),
          })],
        };
      }
      const next = conv.entity;
      if (target === 'fit' && (conv.maxDeviation > conv.tolerance * 1e-6 || next.points.length > sp.points.length)) {
        return {
          nextState: {
            ...state,
            mode: 'CONFIRM_FIT',
            prompt: `SPLINEDIT: ${sp.points.length} control points → ${next.points.length} fit points. Apply conversion?`,
            options: [{ label: 'Apply', keyword: 'APPLY' }, { label: 'Cancel', keyword: 'CANCEL' }],
            ghostEntities: [next],
            previewSources: [sp],
          },
          logs: [
            historyLine('SPLINEDIT: Apply to create {count} editable grips. Estimated deviation: {deviation} ({percent} of the original size).', {
              count: next.points.length, deviation: fmtUpTo(conv.maxDeviation, doc), percent: pctOfSize(conv.maxDeviation, conv.tolerance),
            }),
          ],
        };
      }
      return {
        nextState: null,
        docPatch: (d) => splineConversionBlock(d, d.entities.find((e) => e.id === next.id), sp)
          ? d
          : { ...d, entities: d.entities.map((e) => (e.id === next.id ? next : e)) },
        pushUndo: true,
        selection: new Set([next.id]),
        logs: [historyLine('SPLINEDIT: Now edited as {mode} ({count} points). The shape is exactly the same.', { mode: label, count: next.points.length })],
      };
    }

    case 'GOTOURL': {
      if (state.step !== 0) return null;
      const id = state.entityIds?.[0];
      const ent = doc.entities.find((e) => e.id === id);
      if (!ent) return { nextState: null, logs: ['GOTOURL: The object no longer exists.'] };
      if (up === 'OPEN' && ent.url) {
        const norm = normalizeHyperlinkUrl(ent.url);
        if (!norm.url) return { nextState: null, logs: [historyLine('GOTOURL: {reason}', { reason: urlErrorText(norm.error ?? 'The link cannot be opened.') })] };
        return { nextState: null, openUrl: norm.url, logs: [historyLine('GOTOURL: Opening {url} in a new browser tab.', { url: norm.url })] };
      }
      if (up === 'REMOVE' || (!trimmed && !ent.url)) {
        if (!ent.url) return { nextState: null, logs: ['GOTOURL: Cancelled (no address typed).'] };
        return {
          nextState: null,
          docPatch: (d) => ({ ...d, entities: d.entities.map((e) => (e.id === id ? { ...e, url: undefined } : e)) }),
          pushUndo: true,
          logs: ['GOTOURL: Link removed.'],
        };
      }
      if (!trimmed) return { nextState: null, logs: ['GOTOURL: Link kept unchanged.'] };
      const norm = normalizeHyperlinkUrl(trimmed);
      if (!norm.url) return { nextState: state, logs: [historyLine('GOTOURL: {reason}', { reason: urlErrorText(norm.error ?? 'Invalid address.') })] };
      const url = norm.url;
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: d.entities.map((e) => (e.id === id ? { ...e, url } : e)) }),
        pushUndo: true,
        logs: [historyLine('GOTOURL: Linked {url}. To open it: select the object and click Hyperlink again (Open link), or ↗ in Properties › Hyperlink.', { url })],
      };
    }

    case 'CALIBRATE': {
      if (state.step === 2) {
        const target = trimmed ? parseCommandNumber(trimmed) : null;
        if (target === null || !(target > 0)) return { nextState: state, logs: ['CALIBRATE: Type a positive distance, e.g. 250.'] };
        const targets = calibrateTargets(doc, state);
        const scopeChange = calibrateScopeChange(doc, state, targets);
        if (scopeChange) return { nextState: null, logs: [scopeChange] };
        const [p1] = state.points;
        const factor = target / dist(state.points[0], state.points[1]);
        // Same numbers as the commit: refuse factors that would collapse or blow up the coordinates.
        const ghost: CadEntity[] = [];
        for (const e of targets) {
          if (ghost.length >= GHOST_PREVIEW_LIMIT) break;
          // Hidden-layer objects are scaled too, but not flashed as ghosts.
          if (isEntityVisible(e, doc)) ghost.push(scaleEntity(e, p1, factor));
        }
        const gb = bboxOf(ghost, doc);
        const finite = [gb.minX, gb.minY, gb.maxX, gb.maxY].every(Number.isFinite);
        if (!(target > 1e-9) || !Number.isFinite(factor) || factor < 1e-6 || factor > 1e6 || (ghost.length > 0 && !finite)) {
          return {
            nextState: state,
            logs: [historyLine('CALIBRATE: A scale of ×{factor} is out of range (1e-6 … 1e6) — check the distance you typed and the two points.', {
              factor: Number.isFinite(factor) ? factor.toPrecision(3) : '∞',
            })],
          };
        }
        const scope = calibrateScope(state, doc, true);
        return {
          logs: [historyLine('CALIBRATE: Preview shown — {scope} would be scaled by ×{factor} around the first point. Apply or Cancel.', {
            scope: calibrateScope(state, doc), factor: factor.toPrecision(6),
          })],
          nextState: {
            ...state,
            step: 3,
            numbers: [target],
            ghostEntities: ghost,
            previewSources: targets,
            prompt: `CALIBRATE: Scale ${scope} by ×${factor.toPrecision(6)}? [Apply/Cancel]:`,
            options: [
              { label: 'Apply', keyword: 'APPLY' },
              { label: 'Cancel', keyword: 'CANCEL' },
            ],
          },
        };
      }
      if (state.step === 3) {
        if (up === 'CANCEL' || up === 'C' || up === 'N' || up === 'NO') {
          return { nextState: null, logs: ['CALIBRATE: Cancelled — nothing was scaled.'] };
        }
        if (up !== 'APPLY' && up !== 'A' && up !== 'Y' && up !== 'YES') {
          return { nextState: state, logs: ['CALIBRATE: Nothing scaled yet — click Apply (or type Y) to scale, or Cancel.'] };
        }
        const ids = state.entityIds ?? [];
        const targets = calibrateTargets(doc, state);
        const scopeChange = calibrateScopeChange(doc, state, targets);
        if (scopeChange) return { nextState: null, logs: [scopeChange] };
        const [p1, p2] = state.points;
        const target = state.numbers?.[0] ?? 0;
        const check = calibrateEntitiesBy2Points(doc, ids, p1, p2, target);
        if (check.calibratedCount === 0) return { nextState: null, logs: ['CALIBRATE: Nothing was scaled (the objects no longer exist).'] };
        // Scaling about the first point can push the drawing out of view: show the whole drawing (pdf-import-side-01).
        const after = documentBBox(check.doc);
        return {
          nextState: null,
          ...(isBBoxValid(after) ? {
            zoomAction: { window: [{ x: after.minX, y: after.minY }, { x: after.maxX, y: after.maxY }] as [Point2D, Point2D], restoreViewOnUndo: true },
          } : {}),
          docPatch: (d) => {
            if (d === doc) return check.doc;
            if (calibrateScopeChange(d, state, calibrateTargets(d, state))) return d;
            return calibrateEntitiesBy2Points(d, ids, p1, p2, target).doc;
          },
          pushUndo: true,
          // Select what the user can see and edit (hidden-layer objects were scaled too, but stay unselected).
          selection: new Set(targets.filter((e) => isEntityVisible(e, doc)).map((e) => e.id)),
          logs: [historyLineCount(check.calibratedCount, 'CALIBRATE: Scaled 1 object by ×{factor} (Ctrl+Z to undo).', 'CALIBRATE: Scaled {count} objects by ×{factor} (Ctrl+Z to undo).', {
            factor: check.scaleFactor.toPrecision(6),
          })],
        };
      }
      return typedPoint() ?? { nextState: state, logs: ['CALIBRATE: Click the points on the canvas (or type x,y).'] };
    }

    case 'ISOPROJECT': {
      if (state.mode === 'MODE') {
        const mode: Projection2DMode | undefined = up === '' ? 'iso-top' : PROJ_MODES[up];
        if (!mode) {
          return { nextState: state, logs: [historyLine('ISOPROJECT: Unknown projection "{input}". Use TOP, LEFT, RIGHT, DIMETRIC, CABINET, CAVALIER or CYLINDER.', { input: trimmed })] };
        }
        if (mode === 'cylinder') {
          const bb = bboxOf(doc.entities.filter((e) => (state.entityIds ?? []).includes(e.id)), doc);
          const def = isBBoxValid(bb) ? Number(Math.max(1, (bb.maxX - bb.minX) / Math.PI).toPrecision(3)) : 100;
          return {
            nextState: { ...state, mode: 'CYLR', numbers: [def], prompt: `ISOPROJECT (Cylinder): Cylinder radius <${def}>:`, options: [] },
          };
        }
        return isoPlaceState(state, doc, mode, undefined);
      }
      if (state.mode === 'CYLR') {
        const r = trimmed ? parseCommandNumber(trimmed) : state.numbers?.[0] ?? 100;
        if (r === null || !(r > 0)) return { nextState: state, logs: ['ISOPROJECT: Type a positive radius.'] };
        return isoPlaceState(state, doc, 'cylinder', r);
      }
      if (state.mode === 'PLACE') {
        const ids = state.entityIds ?? [];
        if (up === 'REPLACE' && state.options.some((o) => o.keyword === 'REPLACE')) {
          const mode = (state.pendingText as Projection2DMode | undefined) ?? 'iso-top';
          const res = projectEntities2D(doc, ids, { mode, keepOriginal: false, cylinderRadius: state.numbers?.[0] });
          if (res.projectedCount === 0) {
            return { nextState: state, logs: ['ISOPROJECT: The originals are on locked layers and cannot be replaced — click to place a copy instead.'] };
          }
          return {
            nextState: null,
            docPatch: () => res.doc,
            pushUndo: true,
            selection: new Set(res.createdIds),
            logs: [historyLineCount(res.projectedCount,
              'ISOPROJECT ({mode}): Replaced 1 object with its projection.', 'ISOPROJECT ({mode}): Replaced {count} objects with their projection.', { mode: historyPart(isoLabel(state)) })],
          };
        }
        return typedPoint() ?? { nextState: state, logs: [state.prompt] };
      }
      return null;
    }

    case 'NCOPY': {
      const label = state.pendingText ?? 'the block';
      const all = state.ghostEntities ?? [];
      if (state.mode === 'BASE') {
        if (up === 'PICK' || up === 'P') {
          return {
            nextState: {
              ...state,
              mode: 'NESTED',
              prompt: `NCOPY: Click objects inside ${label} (${state.entityIds?.length ?? 0} chosen), Enter when done:`,
              options: [
                { label: 'All objects', keyword: 'ALL' },
                { label: 'Done', keyword: 'DONE' },
              ],
            },
          };
        }
        if (up === 'INPLACE' || up === 'I') {
          const items = ncopyChosen(state);
          return commitCopies(items, 0, 0, historyLineCount(items.length,
            'NCOPY: Copied 1 object in place — it lies exactly on top of {source} and is selected (use Move to shift it).',
            'NCOPY: Copied {count} objects in place — they lie exactly on top of {source} and are selected (use Move to shift them).',
            { source: ncopySourceText(label) }));
        }
        return typedPoint() ?? { nextState: state, logs: ['NCOPY: Click a base point, or choose Pick objects / In place.'] };
      }
      if (state.mode === 'NESTED') {
        if (up === 'ALL' || up === 'A') return { nextState: ncopyBaseState(label, all, []) };
        if (!up || up === 'DONE' || up === 'D') {
          // An empty pick never silently means "whole block" — the user must choose All objects explicitly.
          if ((state.entityIds?.length ?? 0) === 0) {
            return { nextState: state, logs: [historyLine('NCOPY: No object chosen yet — click objects inside {source}, or choose All objects.', { source: ncopySourceText(label) })] };
          }
          return { nextState: ncopyBaseState(label, all, state.entityIds ?? []) };
        }
        return { nextState: state, logs: ['NCOPY: Click objects inside the block, All, or Enter.'] };
      }
      if (state.mode === 'DEST') {
        return typedPoint() ?? { nextState: state, logs: ['NCOPY: Click (or type x,y / @dx,dy) where the copy goes.'] };
      }
      return null;
    }

    case 'SIMPLIFYCURVES': {
      if (state.mode !== 'TOL') return null;
      if (!up || up === 'APPLY' || up === 'A' || up === 'Y' || up === 'YES') return simplifyApply(state, doc);
      if (up === 'CANCEL' || up === 'N' || up === 'NO') return { nextState: null, logs: ['SIMPLIFYCURVES: Cancelled — nothing changed.'] };
      const value = parseCommandNumber(trimmed);
      if (value === null || !(value > 0) || !Number.isFinite(value)) {
        return { nextState: state, logs: ['SIMPLIFYCURVES: Type a tolerance greater than 0 in drawing units (e.g. 0.1), or press Enter to apply.'] };
      }
      return simplifyPreview(doc, state.entityIds ?? [], value);
    }

    case 'PURE2D': {
      if (state.mode !== 'ENABLED') {
        if (!up || up === 'ONCE') return applyPure2D(doc, false);
        if (up === 'ON') return applyPure2D(doc, true);
        return { nextState: state, logs: [state.prompt] };
      }
      if (up === 'OFF') {
        return {
          nextState: null,
          pure2DImports: false,
          logs: ['PURE2D: "Enforce pure 2D" is now OFF — future DXF/DWG imports keep their Z values.'],
        };
      }
      if (!up || up === 'APPLY' || up === 'A') return applyPure2D(doc, false);
      return { nextState: state, logs: ['PURE2D: Choose Apply again or Turn Off.'] };
    }

    default:
      return null;
  }
}

function isoPlaceState(
  state: ActiveCommandState,
  doc: CadDocument,
  mode: Projection2DMode,
  cylinderRadius: number | undefined,
): CommandActionResult {
  const ids = state.entityIds ?? [];
  const res = projectEntities2D(doc, ids, { mode, keepOriginal: true, ...(cylinderRadius ? { cylinderRadius } : {}) });
  if (res.createdIds.length === 0) {
    return {
      nextState: null,
      logs: [historyLine('ISOPROJECT: The selected objects could not be projected{unsupported}.', {
        unsupported: res.skippedTypes.length ? historyPart(' (unsupported: {types})', { types: res.skippedTypes.join(', ') }) : '',
      })],
    };
  }
  const created = new Set(res.createdIds);
  const ghost = res.doc.entities.filter((e) => created.has(e.id));
  const gb = bboxOf(ghost, doc);
  const base = isBBoxValid(gb) ? bboxCenter(gb) : { x: 0, y: 0 };
  const label = PROJ_LABEL[mode];
  const sources = new Set(ids);
  // Never replace a subset of the preview, or destroy a block's hidden contents.
  const canReplace = res.projectedCount === ids.length && !res.skippedCount && doc.entities.every((e) =>
    !sources.has(e.id) || (e.type !== 'insert' && !isEntityLocked(e, doc)));
  return {
    nextState: {
      ...state,
      mode: 'PLACE',
      step: 1,
      ghostEntities: ghost,
      basePoint: base,
      numbers: cylinderRadius ? [cylinderRadius] : [],
      pendingText: mode,
      prompt: `ISOPROJECT (${label}): Click to place the projection or press Esc to cancel:`,
      options: canReplace ? [{ label: 'Replace original', keyword: 'REPLACE' }] : [],
    },
    logs: [
      historyLineCount(ghost.length,
        'ISOPROJECT ({mode}): 1 projected object follows the mouse{skipped}. Click to place.',
        'ISOPROJECT ({mode}): {count} projected objects follow the mouse{skipped}. Click to place.', {
          mode: historyPart(label),
          skipped: res.skippedCount > 0 ? historyPart(' ({count} skipped: {types})', { count: res.skippedCount, types: res.skippedTypes.join(', ') }) : '',
        }),
    ],
  };
}

// ---------------------------------------------------------------------------
// PREVIEW (ghosts)
// ---------------------------------------------------------------------------

/**
 * `cursor` is null while the mouse is off the canvas (e.g. on the Apply / Cancel chips): the static previews
 * (CALIBRATE confirm ghost, NCOPY chosen objects) still render; cursor-following ghosts need the cursor.
 */
export function tryComputePowerEditPreview(state: ActiveCommandState, cursor: Point2D | null, doc: CadDocument): CommandPreview | null {
  switch (state.name) {
    case 'SPLINEDIT':
      return state.mode === 'CONFIRM_FIT' ? { entities: state.ghostEntities ?? [], rubberBands: [] } : null;
    case 'ISOLINK':
      return isoLinkPreview(state, cursor);
    case 'SIMPLIFYCURVES':
      return state.mode === 'TOL' ? { entities: state.ghostEntities ?? [], rubberBands: [] } : null;
    case 'ISOPROJECT': {
      if (!cursor || state.mode !== 'PLACE' || !state.ghostEntities || !state.basePoint) return null;
      return {
        entities: ghostPreview(state.ghostEntities, cursor.x - state.basePoint.x, cursor.y - state.basePoint.y),
        rubberBands: [],
      };
    }
    case 'NCOPY': {
      if (!state.ghostEntities) return null;
      if (state.mode === 'DEST' && state.points[0]) {
        if (!cursor) return null;
        const b = state.points[0];
        return {
          entities: ghostPreview(ncopyChosen(state), cursor.x - b.x, cursor.y - b.y),
          rubberBands: [{ p1: b, p2: cursor, dashed: true }],
        };
      }
      if (state.mode === 'NESTED' || state.mode === 'BASE') {
        const chosen = new Set(state.entityIds ?? []);
        return { entities: ghostPreview(state.mode === 'NESTED' ? state.ghostEntities.filter((e) => chosen.has(e.id)) : ncopyChosen(state), 0, 0), rubberBands: [] };
      }
      return null;
    }
    case 'CALIBRATE': {
      if (state.step === 1 && state.points[0]) return cursor ? { entities: [], rubberBands: [{ p1: state.points[0], p2: cursor }] } : null;
      if (state.step === 2 && state.points.length >= 2) {
        return { entities: [], rubberBands: [{ p1: state.points[0], p2: state.points[1], dashed: true }] };
      }
      if (state.step === 3 && state.points.length >= 2) {
        const [p1, p2] = state.points;
        const target = state.numbers?.[0] ?? 0;
        const factor = target / dist(p1, p2);
        const ents = state.ghostEntities ?? []; // computed once when the distance was typed
        const p2s = { x: p1.x + (p2.x - p1.x) * factor, y: p1.y + (p2.y - p1.y) * factor };
        return { entities: ents, rubberBands: [{ p1, p2: p2s, dashed: true }] };
      }
      return null;
    }
    default:
      return null;
  }
}
