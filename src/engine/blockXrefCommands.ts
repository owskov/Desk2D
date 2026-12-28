import { bboxExpand, DEG2RAD, isBBoxValid, matApply, matBlockTransform, Point2D } from '@geom/index';
import {
  addAttributeDefToBlock,
  addDynamicBlockParam,
  bindXrefGroup,
  BlockAttributeDef,
  CadDocument,
  CadEntity,
  DynamicBlockParam,
  entityBBox,
  entityClipIsOff,
  entityHasClip,
  freeFieldText,
  stretchParamAxis,
  findReferenceInsert,
  inferBlockAttributeTextHeight,
  InsertEntity,
  isEntityVisible,
  makeBaseProps,
  isTypedCommaModeActive,
  parseAngleExpr,
  parseCadInput,
  parseCommandNumber,
  pickBestEntity,
  getInsertAttributeRows,
  planAttributeSync,
  resolveInsertEntities,
  syncBlockAttributes,
  worldToAttributeLocal,
  worldToBlockLocal,
  xbindViewportConflictLines,
  XrefEntity,
  xrefHasOwnLayers,
} from '@core/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';
import { historyLine, historyLineCount, historyPart, type HistoryText } from '@core/historyMessage';
import { spaceEntities } from '@core/spaceEntities';
import { withPastedLinetypes } from '@core/linetypePatterns';
import type { LinetypeDefinition } from '@core/types';

/**
 * Block Editor, Attributes & XREF interactive flows (preview group `advanced_blocks_xref`).
 *
 * Every flow here is mouse-first and verb-first (AGENTS.md §7):
 *  - ATTEDIT / XCLIP / XBIND without a selection ask the user to click the object instead of stopping.
 *  - New attribute fields (ATTDEF), dynamic grips (DYNBLOCKEDITOR) and attached XREFs (XATTACH) are placed
 *    on the canvas with a live ghost + OSNAP; XATTACH defaults to 0,0 on Enter.
 *  - WBLOCK without a block asks for a base point (Enter = 0,0) instead of silently using the last cursor spot.
 */

/** What WBLOCK should write. `drawing` = the whole drawing. */
export interface WBlockRequest {
  source: 'block' | 'selection' | 'drawing';
  blockName?: string;
  entityIds?: string[];
  basePoint?: Point2D;
  fileName?: string;
}

export type BlockXrefPayload =
  | { kind: 'pick'; target: 'ATTEDIT' | 'XCLIP' | 'IMAGECLIP' | 'XBIND' | 'WBLOCK'; suggestedId?: string }
  | { kind: 'xbind'; xrefId: string }
  /** `free`: a field before its block exists, placed on the drawing (BLOCK makes it a field, insert-feltvaerdier-01). */
  | { kind: 'attdef'; blockName: string; insertId?: string; def: Omit<BlockAttributeDef, 'position'>; free?: boolean }
  | {
      kind: 'dyngrip';
      blockName: string;
      insertId?: string;
      param: Omit<DynamicBlockParam, 'id' | 'position'>;
      linkTag?: string;
    }
  | { kind: 'xattach'; xref: XrefEntity; fileName: string; linetypePatterns?: Record<string, number[]>; linetypeDefinitions?: Record<string, LinetypeDefinition> }
  | { kind: 'wblock'; request: WBlockRequest };

const PICK_PROMPTS: Record<string, string> = {
  ATTEDIT: 'ATTEDIT: Click the block whose values you want to edit:',
  XCLIP: 'XCLIP: Click the block, Xref or image to clip:',
  IMAGECLIP: 'IMAGECLIP: Click the image (or Xref) to clip:',
  XBIND: 'XBIND: Click the Xref to bind into this drawing:',
  WBLOCK: 'WBLOCK: Click the block on the sheet to save as a file (Esc = cancel):',
};

/** Human-readable type + name of a clip target ("Block DØR-90", "External reference STOMME", "Image PLAN"). */
export function clipTargetLabel(target: CadEntity): HistoryText {
  if (target.type === 'insert') return historyPart('Block {name}', { name: target.blockName });
  if (target.type === 'xref') return historyPart('External reference {name}', { name: target.name || target.fileName });
  if (target.type === 'image') return historyPart('Image {name}', { name: target.name || target.file || 'image' });
  return historyPart('this object');
}

function pickState(target: 'ATTEDIT' | 'XCLIP' | 'IMAGECLIP' | 'XBIND' | 'WBLOCK', suggested?: CadEntity): ActiveCommandState {
  if (suggested && (target === 'XCLIP' || target === 'IMAGECLIP')) {
    const label = clipTargetLabel(suggested);
    const prompt = target === 'XCLIP'
      ? historyLine('XCLIP: Click the block, Xref or image to clip, or press Enter for {target}:', { target: label })
      : historyLine('IMAGECLIP: Click the image (or Xref) to clip, or press Enter for {target}:', { target: label });
    return {
      name: target,
      step: 0,
      mode: 'PICKOBJ',
      prompt,
      options: [{ label: 'Use suggested', labelDa: 'Brug forslag', keyword: 'USE' }],
      points: [],
      blockXref: { kind: 'pick', target, suggestedId: suggested.id },
    };
  }
  return {
    name: target,
    step: 0,
    mode: 'PICKOBJ',
    prompt: PICK_PROMPTS[target],
    options: [],
    points: [],
    blockXref: { kind: 'pick', target },
  };
}

/** ATTEDIT's canvas pick (the dialog's "pick a block on the drawing" button starts the same step as the command). */
export function createAttEditPickState(): ActiveCommandState {
  return pickState('ATTEDIT');
}

function xbindChoiceState(xr: XrefEntity): ActiveCommandState {
  return {
    name: 'XBIND',
    step: 1,
    prompt: 'XBIND: Insert to merge layers, or Bind to prefix them:',
    options: [
      { label: 'Insert – merge layers', keyword: 'INSERT' },
      { label: 'Bind – prefix layers', keyword: 'BIND' },
    ],
    points: [],
    entityIds: [xr.id],
    blockXref: { kind: 'xbind', xrefId: xr.id },
  };
}

/**
 * xbind-lagfarver-01: an Xref saved before Desk2D kept its layer table cannot give XBIND its layer settings. The
 * browser cannot read its file again on its own: the history says how to (Reload File), so the user can undo first.
 */
export function xbindWithoutLayersLines(xr: XrefEntity): string[] {
  if (xrefHasOwnLayers(xr) || !xr.entities.some((e) => (e.layer || '0') !== '0')) return [];
  return [
    historyLine(
      'XBIND: Xref "{name}" was saved without its own layer settings, so its layers got plain settings. To keep its colours, press Ctrl+Z, click "Reload File" for it in the XREF manager, choose its file, and bind again.',
      { name: xr.name },
    ),
  ];
}

function xbindResult(doc: CadDocument, xrefId: string, mode: 'bind' | 'insert'): CommandActionResult {
  const xr = doc.entities.find((e): e is XrefEntity => e.id === xrefId && e.type === 'xref');
  if (!xr) return { nextState: null, logs: ['XBIND: The Xref no longer exists.'] };
  return {
    nextState: null,
    docPatch: (d) => bindXrefGroup(d, xrefId, mode),
    pushUndo: true,
    selection: new Set(),
    logs: [
      mode === 'insert'
        ? historyLine('XBIND: Inserted Xref "{name}" as a block — its layers were merged into this drawing\'s layers (clipping kept).', { name: xr.name })
        : historyLine('XBIND: Bound Xref "{name}" as a block — its layers are kept apart as "{name}$0$<layer>" (clipping kept).', { name: xr.name }),
      ...xbindViewportConflictLines(doc, xrefId, mode),
      ...xbindWithoutLayersLines(xr),
    ],
  };
}

/**
 * The block copy a plain click on a layout sheet selects (paper millimetres): the smallest visible block that
 * contains the point, else one just outside its edge. Lets a title block be selected first, then ATTEDIT / WBLOCK.
 */
export function pickPaperBlockAt(doc: CadDocument, pt: Point2D, pickTol: number): InsertEntity | undefined {
  if (doc.activeSpace === 'model') return undefined;
  const hit = pickContaining(doc, pt, pickTol, (e) => e.type === 'insert');
  return hit && hit.type === 'insert' ? hit : undefined;
}

/** Topmost visible entity whose bounding box contains `pt` (so clicking INSIDE a block/xref picks it). */
function pickContaining(
  doc: CadDocument,
  pt: Point2D,
  pickTol: number,
  filter: (e: CadEntity) => boolean,
): CadEntity | null {
  // 1. The smallest object whose extents really contain the point (what the preview shows under the cursor).
  let best: CadEntity | null = null;
  let bestArea = Infinity;
  for (const e of spaceEntities(doc)) {
    if (!filter(e) || !isEntityVisible(e, doc)) continue;
    const raw = entityBBox(e, doc);
    if (!isBBoxValid(raw) || pt.x < raw.minX || pt.x > raw.maxX || pt.y < raw.minY || pt.y > raw.maxY) continue;
    const area = (raw.maxX - raw.minX) * (raw.maxY - raw.minY);
    // Same tie-break as insertUnder (first of equal size wins), so preview and click pick the same copy.
    if (area < bestArea) {
      best = e;
      bestArea = area;
    }
  }
  // 2. Model Space: a click right ON a smaller object's outline (e.g. a block's edge inside a big border
  //    block) picks that smaller object — its outline is its bounding box, so half such clicks fall outside.
  if (doc.activeSpace === 'model') {
    const edgeHit = pickBestEntity(doc, pt, pickTol, (e) => filter(e) && isEntityVisible(e, doc));
    if (edgeHit) {
      const eb = entityBBox(edgeHit, doc);
      const edgeArea = isBBoxValid(eb) ? (eb.maxX - eb.minX) * (eb.maxY - eb.minY) : Infinity;
      if (!best || edgeArea < bestArea) return edgeHit;
    }
  }
  if (best) return best;
  // 3. Only when nothing contains the point: a click just outside an edge (pick tolerance) still counts.
  for (const e of spaceEntities(doc)) {
    if (!filter(e) || !isEntityVisible(e, doc)) continue;
    const raw = entityBBox(e, doc);
    if (!isBBoxValid(raw)) continue;
    const bb = bboxExpand(raw, pickTol);
    if (pt.x < bb.minX || pt.x > bb.maxX || pt.y < bb.minY || pt.y > bb.maxY) continue;
    const area = (raw.maxX - raw.minX) * (raw.maxY - raw.minY);
    if (area < bestArea) {
      best = e;
      bestArea = area;
    }
  }
  return best;
}

const isXrefOrImage = (e: CadEntity) => e.type === 'xref' || e.type === 'image';
/** What XCLIP clips (blok-beskaering-01): an ordinary block too, as well as an Xref or an image. */
const isClipTarget = (e: CadEntity) => e.type === 'insert' || isXrefOrImage(e);

/** Smallest visible entity containing `pt`, breaking equal-area ties toward the topmost entity in draw order. */
function pickContainingTopmost(
  doc: CadDocument,
  pt: Point2D,
  pickTol: number,
  filter: (e: CadEntity) => boolean,
): CadEntity | null {
  const list = spaceEntities(doc);
  let best: CadEntity | null = null;
  let bestArea = Infinity;
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (!filter(e) || !isEntityVisible(e, doc)) continue;
    const raw = entityBBox(e, doc);
    if (!isBBoxValid(raw) || pt.x < raw.minX || pt.x > raw.maxX || pt.y < raw.minY || pt.y > raw.maxY) continue;
    const area = (raw.maxX - raw.minX) * (raw.maxY - raw.minY);
    if (area < bestArea - 1e-6) {
      best = e;
      bestArea = area;
    }
  }
  if (best) return best;
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (!filter(e) || !isEntityVisible(e, doc)) continue;
    const raw = entityBBox(e, doc);
    if (!isBBoxValid(raw)) continue;
    const bb = bboxExpand(raw, pickTol);
    if (pt.x < bb.minX || pt.x > bb.maxX || pt.y < bb.minY || pt.y > bb.maxY) continue;
    const area = (raw.maxX - raw.minX) * (raw.maxY - raw.minY);
    if (area < bestArea - 1e-6) {
      best = e;
      bestArea = area;
    }
  }
  return best;
}

/**
 * Shared target picker for XCLIP / IMAGECLIP (both hover highlight and click): uses the exact same topmost /
 * nearest-geometry rule as ordinary canvas selection (`pickBestEntity` with block-interior picking), falling back to
 * the smallest containing clip target when clicking open space inside an object.
 */
export function pickClipTarget(
  doc: CadDocument,
  pt: Point2D,
  pickTol: number,
  cmd: 'XCLIP' | 'IMAGECLIP',
): CadEntity | null {
  if (cmd === 'IMAGECLIP') {
    return (
      pickBestEntity(doc, pt, pickTol, (e) => e.type === 'image', false)
      ?? pickContainingTopmost(doc, pt, pickTol, (e) => e.type === 'image')
      ?? pickBestEntity(doc, pt, pickTol, isXrefOrImage, false)
      ?? pickContainingTopmost(doc, pt, pickTol, isXrefOrImage)
    );
  }
  return (
    pickBestEntity(doc, pt, pickTol, isClipTarget, true)
    ?? pickContainingTopmost(doc, pt, pickTol, isClipTarget)
  );
}

function startClip(name: 'XCLIP' | 'IMAGECLIP', target: CadEntity): CommandActionResult {
  return {
    nextState: createClipState(name, target.id, target),
    selection: new Set([target.id]),
    logs: [historyLine('{cmd}: Selected {target}.', { cmd: name, target: clipTargetLabel(target) })],
  };
}

/** XCLIP that asks which insertion to clip (the Xref Manager's "Clip" for an Xref inserted more than once). */
export function createClipPickState(): ActiveCommandState {
  return pickState('XCLIP');
}

/**
 * XCLIP on a known block, Xref or image (also the Xref Manager's "Clip" button).
 * - If the target already has a clip (and `replace` is not set), asks explicitly to choose New boundary, Polygonal,
 *   Off/On, Delete or Frame so an existing clip is never silently replaced.
 * - Otherwise prompts for the first corner of a rectangular clip boundary (or Polygonal / Frame), naming the target.
 */
export function createClipState(
  name: 'XCLIP' | 'IMAGECLIP',
  targetId: string,
  target?: CadEntity,
  opts?: { replace?: boolean },
): ActiveCommandState {
  const label = target ? clipTargetLabel(target) : null;
  if (target && entityHasClip(target) && !opts?.replace) {
    const isOff = entityClipIsOff(target);
    const options = [
      { label: 'New boundary', labelDa: 'Ny beskæring', keyword: 'N' },
      { label: 'Polygonal', labelDa: 'Polygon', keyword: 'P' },
      isOff
        ? { label: 'On', labelDa: 'Til', keyword: 'ON' }
        : { label: 'Off', labelDa: 'Fra', keyword: 'OFF' },
      { label: 'Delete', labelDa: 'Slet', keyword: 'D' },
      { label: 'Frame', labelDa: 'Ramme', keyword: 'F' },
    ];
    const optList = `[${options.map((o) => o.label).join('/')}]`;
    return {
      name,
      step: 0,
      mode: 'EXISTING',
      prompt: isOff
        ? historyLine('{cmd} ({target} has a clip that is off): Choose {options}:', { cmd: name, target: label!, options: optList })
        : historyLine('{cmd} ({target} already has a clip): Choose {options}:', { cmd: name, target: label!, options: optList }),
      options,
      points: [],
      entityIds: [targetId],
    };
  }
  const options = [
    { label: 'Polygonal', labelDa: 'Polygon', keyword: 'P' },
    { label: 'Frame', labelDa: 'Ramme', keyword: 'F' },
  ];
  const optList = `[${options.map((o) => o.label).join('/')}]`;
  return {
    name,
    step: 0,
    prompt: label
      ? historyLine('{cmd} ({target}): Pick first corner of clip rectangle, or {options}:', { cmd: name, target: label, options: optList })
      : historyLine('{cmd}: Pick first corner of clip rectangle, or {options}:', { cmd: name, options: optList }),
    options,
    points: [],
    entityIds: [targetId],
  };
}

function wblockBaseState(request: WBlockRequest, count: number): ActiveCommandState {
  return {
    name: 'WBLOCK',
    step: 0,
    mode: 'BASE',
    prompt: `WBLOCK (${count} object${count === 1 ? '' : 's'}): Pick the base point the new file will use as 0,0 (Enter = 0,0):`,
    options: [{ label: 'Use 0,0', keyword: '0,0' }],
    points: [],
    blockXref: { kind: 'wblock', request },
  };
}

/** WBLOCK "Selected objects" with nothing selected: pick objects on the canvas, Enter → base point (keeps file name). */
export function createWBlockSelectState(request: WBlockRequest): ActiveCommandState {
  return {
    name: 'WBLOCK',
    step: 0,
    mode: 'SELECT',
    prompt: 'WBLOCK: Click the objects to save (click again to deselect), then press Enter:',
    options: [{ label: 'All', keyword: 'ALL' }, { label: 'Done', keyword: 'DONE' }],
    points: [],
    entityIds: [],
    blockXref: { kind: 'wblock', request: { ...request, source: 'selection' } },
  };
}

/** Start the WBLOCK base-point pick from the WBLOCK dialog (keeps source + file name). */
export function createWBlockBasePointState(request: WBlockRequest, count: number): ActiveCommandState {
  return wblockBaseState(request, count);
}

/** Start canvas placement of a new attribute field (ATTDEF) with ghost text + OSNAP. */
export function createAttDefPlaceState(
  blockName: string,
  def: Omit<BlockAttributeDef, 'position'>,
  insertId?: string,
  opts?: { free?: boolean },
): ActiveCommandState {
  const free = Boolean(opts?.free);
  return {
    name: 'ATTDEF',
    step: 0,
    mode: 'PLACE',
    prompt: free
      ? historyLine('ATTDEF: Click where the field "{tag}" goes on the drawing (Esc = cancel):', { tag: def.tag })
      : `ATTDEF: Click where the new field "${def.tag}" goes on the block (Esc = cancel):`,
    options: [],
    points: [],
    blockXref: { kind: 'attdef', blockName, insertId: free ? undefined : insertId, def, ...(free ? { free: true } : {}) },
  };
}

const GRIP_PRESETS: Record<'SX' | 'SY' | 'FLIP' | 'ROT', Omit<DynamicBlockParam, 'id' | 'position'>> = {
  SX: { name: 'Width', kind: 'stretch', axis: 'x' },
  SY: { name: 'Depth', kind: 'stretch', axis: 'y' },
  FLIP: { name: 'Flip', kind: 'flip', axis: 'x' },
  ROT: { name: 'Rotate', kind: 'rotate' },
};

const GRIP_OPTIONS = [
  { label: 'Width ↔', keyword: 'SX' },
  { label: 'Depth ↕', keyword: 'SY' },
  { label: 'Flip', keyword: 'FLIP' },
  { label: 'Rotate', keyword: 'ROT' },
  { label: 'More options…', keyword: 'DIALOG' },
];

/** Start canvas placement of a dynamic grip with a live preview of what moves. */
export function createDynGripPlaceState(
  blockName: string,
  insertId: string | undefined,
  param: Omit<DynamicBlockParam, 'id' | 'position'>,
  linkTag?: string,
): ActiveCommandState {
  const what =
    param.kind === 'stretch'
      ? `"${param.name}" grip (${param.axis === 'y' ? 'above' : 'right'} side moves)`
      : `${param.kind} grip "${param.name}"`;
  return {
    name: 'DYNBLOCKEDITOR',
    step: 0,
    mode: 'PLACE',
    prompt: `DYNBLOCKEDITOR: Click the block to place the ${what}:`,
    options: GRIP_OPTIONS,
    points: [],
    blockXref: { kind: 'dyngrip', blockName, ...(insertId ? { insertId } : {}), param, ...(linkTag ? { linkTag } : {}) },
  };
}

const XATTACH_OPTIONS = [
  { label: 'Origin 0,0', keyword: 'ORIGIN' },
  { label: 'Scale…', keyword: 'S' },
  { label: 'Rotate…', keyword: 'R' },
  { label: 'Rotate +90°', keyword: 'R90' },
];

function xattachPrompt(xr: XrefEntity): string {
  const rot = Math.round((xr.rotation / DEG2RAD) * 1000) / 1000;
  return `XATTACH: Click to place "${xr.name}", or press Enter for 0,0. Scale ${xr.scaleX}, rotation ${rot}°.`;
}

/** Start ghost placement of a freshly loaded XREF (Enter = 0,0, so drawings sharing coordinates line up). */
export function createXrefPlaceState(
  xref: XrefEntity,
  fileName: string,
  /** The attached drawing's linetype patterns this drawing lacks (linjetype-skala-03), added when it is placed. */
  linetypePatterns?: Record<string, number[]>,
  /** Their spelling, description and text or shapes (linjetyper-bevares-01). */
  linetypeDefinitions?: Record<string, LinetypeDefinition>,
): ActiveCommandState {
  return {
    name: 'XATTACH',
    step: 0,
    mode: 'PLACE',
    prompt: xattachPrompt(xref),
    options: XATTACH_OPTIONS,
    points: [],
    basePoint: { x: 0, y: 0 },
    blockXref: {
      kind: 'xattach', xref, fileName, ...(linetypePatterns ? { linetypePatterns } : {}), ...(linetypeDefinitions ? { linetypeDefinitions } : {}),
    },
  };
}

export function tryStartBlockXrefCommand(
  cmd: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
  switch (cmd) {
    case 'ATTEDIT': {
      const copies = spaceEntities(doc).filter((e) => selectedIds.has(e.id) && e.type === 'insert').length;
      if (copies > 1) {
        return {
          nextState: null,
          openDialog: 'attributes',
          dialogTab: 'values',
          logs: [historyLine('ATTEDIT: {count} copies selected. The marked copy is edited; use Next or Previous, or choose all copies.', { count: copies })],
        };
      }
      if (copies === 1) {
        return { nextState: null, openDialog: 'attributes', dialogTab: 'values', logs: ['ATTEDIT: Edit the values of the selected block (Enter saves).'] };
      }
      const anyWithFields = spaceEntities(doc).some(
        (e) => e.type === 'insert' && ((doc.blocks[e.blockName]?.attDefs?.length ?? 0) > 0 || getInsertAttributeRows(e, doc).length > 0),
      );
      if (!anyWithFields) {
        return { nextState: null, openDialog: 'attributes', logs: ['ATTEDIT: No block in this drawing has fields yet — add one with "Place Field on Canvas".'] };
      }
      return { nextState: pickState('ATTEDIT') };
    }
    case 'ATTSYNC': {
      const plan = planAttributeSync(doc);
      if (plan.length === 0) {
        return { nextState: null, executed: true, logs: ['ATTSYNC: All block copies already have every field — nothing to sync.'] };
      }
      const n = plan.reduce((s, p) => s + p.outdatedInsertIds.length, 0);
      return { nextState: null, openDialog: 'attributes', dialogTab: 'sync', logs: [historyLineCount(n, 'ATTSYNC: 1 block copy is out of date — review and sync.', 'ATTSYNC: {count} block copies are out of date — review and sync.')] };
    }
    case 'XCLIP':
    case 'IMAGECLIP': {
      // Prefer what the command is named after (an Xref for XCLIP, an image for IMAGECLIP) when both are selected.
      const want = cmd === 'IMAGECLIP' ? 'image' : 'xref';
      const target =
        doc.entities.find((e) => selectedIds.has(e.id) && e.type === want)
        ?? (cmd === 'XCLIP' ? doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'insert') : undefined)
        ?? doc.entities.find((e) => selectedIds.has(e.id) && isXrefOrImage(e));
      if (target) return startClip(cmd as 'XCLIP' | 'IMAGECLIP', target);
      const filter = cmd === 'XCLIP' ? isClipTarget : isXrefOrImage;
      const candidates = doc.entities.filter((e) => filter(e) && isEntityVisible(e, doc));
      if (!doc.entities.some(filter)) {
        if (cmd === 'XCLIP') {
          return { nextState: null, outcome:{cmd,summary:'Insert a block or attach an Xref or image first (INSERT / XATTACH / IMAGEATTACH).',tone:'warn',zero:true}, logs: [historyLine('{cmd}: There is no block, Xref or image in this drawing — insert or attach one first (INSERT / XATTACH / IMAGEATTACH).', { cmd })] };
        }
        return { nextState: null, outcome:{cmd,summary:'Attach an image or Xref first (IMAGEATTACH / XATTACH).',tone:'warn',zero:true}, logs: [historyLine('{cmd}: There is no Xref or image in this drawing — attach one first (XATTACH / IMAGEATTACH).', { cmd })] };
      }
      return { nextState: pickState(cmd, candidates.length === 1 ? candidates[0] : undefined) };
    }
    case 'XBIND': {
      const xr = doc.entities.find((e): e is XrefEntity => selectedIds.has(e.id) && e.type === 'xref');
      if (xr) return { nextState: xbindChoiceState(xr), selection: new Set([xr.id]) };
      if (!doc.entities.some((e) => e.type === 'xref')) {
        return { nextState: null, logs: ['XBIND: There is no Xref in this drawing — attach one first (XATTACH).'] };
      }
      return { nextState: pickState('XBIND') };
    }
    case 'WBLOCK': {
      const selected = spaceEntities(doc).filter((e) => selectedIds.has(e.id));
      // One block copy selected → save that block's definition (works on a layout too: the definition is space-independent).
      if (selected.length === 1 && selected[0].type === 'insert') {
        const blockName = selected[0].blockName;
        return {
          nextState: null,
          exportAction: 'wblock',
          wblockRequest: { source: 'block', blockName, fileName: blockName },
        };
      }
      if (doc.activeSpace !== 'model') {
        // Layout: click the block on the sheet; objects / whole drawing are saved from Model Space.
        if (spaceEntities(doc).some((e) => e.type === 'insert' && isEntityVisible(e, doc))) {
          const st = pickState('WBLOCK');
          return { nextState: st, logs: [historyLine('{prompt} For objects or the whole drawing, click the "Model" tab and run WBLOCK again.', { prompt: st.prompt })] };
        }
        return { nextState: null, logs: ['WBLOCK: There is no block on this layout. For objects or the whole drawing, click the "Model" tab and run WBLOCK again.'] };
      }
      if (selected.length > 0) {
        return { nextState: wblockBaseState({ source: 'selection', entityIds: selected.map((e) => e.id) }, selected.length) };
      }
      return { nextState: null, openDialog: 'wblock', logs: ['WBLOCK: Choose what to save as a new file.'] };
    }
    case 'DYNBLOCKEDITOR': {
      // Noun-first: one block copy selected → go straight to placing a width grip (chips switch the grip type).
      const sel = doc.entities.filter((e) => selectedIds.has(e.id));
      if (sel.length === 1 && sel[0].type === 'insert' && sel[0].blockName.startsWith('*') && Object.prototype.hasOwnProperty.call(doc.blocks, sel[0].blockName)) {
        // Unnamed blocks (*U…) are helper geometry from other programs: name them first, then add grips.
        return { nextState: null, openDialog: 'bedit', dialogTab: 'anon', logs: [historyLine('DYNBLOCKEDITOR: "{name}" has no name yet — give it a name here, then run Add Grips again.', { name: sel[0].blockName })] };
      }
      if (sel.length === 1 && sel[0].type === 'insert' && Object.prototype.hasOwnProperty.call(doc.blocks, sel[0].blockName)) {
        const st = createDynGripPlaceState(sel[0].blockName, sel[0].id, GRIP_PRESETS.SX);
        return { nextState: st, logs: [st.prompt] };
      }
      // Verb-first: if any named block copy is on screen, just click the block (no dropdown first).
      if (spaceEntities(doc).some((e) => e.type === 'insert' && !e.blockName.startsWith('*') && Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName))) {
        const st = createDynGripPlaceState('', undefined, GRIP_PRESETS.SX);
        return { nextState: st, logs: [st.prompt] };
      }
      // Only unnamed *U copies on screen: naming them comes first (saves a detour through the grips tab).
      if (spaceEntities(doc).some((e) => e.type === 'insert' && e.blockName.startsWith('*') && Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName))) {
        return { nextState: null, openDialog: 'bedit', dialogTab: 'anon', logs: ['DYNBLOCKEDITOR: The blocks here have no names yet — name them first, then run Add Grips again.'] };
      }
      return { nextState: null, openDialog: 'bedit', dialogTab: 'dynamic', logs: ['DYNBLOCKEDITOR: Opened Block Editor › Dynamic Grips.'] };
    }
    case 'RENAMEANONBLOCKS': {
      const anon = Object.keys(doc.blocks).filter((n) => n.startsWith('*'));
      if (anon.length === 0) {
        return { nextState: null, executed: true, logs: ['RENAMEANONBLOCKS: No anonymous blocks (*U…) in this drawing.'] };
      }
      return { nextState: null, openDialog: 'bedit', dialogTab: 'anon', logs: [historyLineCount(anon.length, 'RENAMEANONBLOCKS: 1 anonymous block — name it or accept the suggestion.', 'RENAMEANONBLOCKS: {count} anonymous blocks — name them or accept the suggestions.')] };
    }
    default:
      return null;
  }
}

export function tryHandleBlockXrefPoint(
  state: ActiveCommandState,
  pt: Point2D,
  doc: CadDocument,
  pickTol: number,
): CommandActionResult | null {
  const payload = state.blockXref;
  if (!payload) return null;

  switch (payload.kind) {
    case 'pick': {
      if (payload.target === 'ATTEDIT') {
        const hit = pickContaining(doc, pt, pickTol, (e) => e.type === 'insert');
        if (!hit) return { nextState: state, logs: ['ATTEDIT: No block there — click on or inside a block.'] };
        return {
          nextState: null,
          selection: new Set([hit.id]),
          openDialog: 'attributes',
          dialogTab: 'values',
        };
      }
      if (payload.target === 'WBLOCK') {
        // Layout: click the title block → its definition is saved (same as WBLOCK with it selected).
        const hit = pickContaining(doc, pt, pickTol, (e) => e.type === 'insert');
        if (!hit || hit.type !== 'insert') return { nextState: state, logs: ['WBLOCK: No block there — click on or inside a block.'] };
        return {
          nextState: null,
          selection: new Set([hit.id]),
          exportAction: 'wblock',
          wblockRequest: { source: 'block', blockName: hit.blockName, fileName: hit.blockName },
        };
      }
      if (payload.target === 'XBIND') {
        const hit = pickContaining(doc, pt, pickTol, (e) => e.type === 'xref');
        if (!hit || hit.type !== 'xref') return { nextState: state, logs: ['XBIND: No Xref there — click on or inside the Xref.'] };
        return { nextState: xbindChoiceState(hit), selection: new Set([hit.id]) };
      }
      const hit = pickClipTarget(doc, pt, pickTol, payload.target);
      if (!hit) {
        return { nextState: state, logs: [payload.target === 'XCLIP'
          ? historyLine('{cmd}: No block, Xref or image there — click on or inside it.', { cmd: payload.target })
          : historyLine('{cmd}: No Xref or image there — click on or inside it.', { cmd: payload.target })] };
      }
      return startClip(payload.target, hit);
    }
    case 'xbind':
      return { nextState: state, logs: ['XBIND: Choose Insert (Enter) or Bind.'] };
    case 'attdef': {
      if (state.mode === 'NEXT_TAG') return { nextState: state, logs: ['ATTDEF: Type the next field name, or press Enter when done.'] };
      if (payload.free) {
        if (doc.activeSpace !== 'model') {
          return { nextState: null, logs: ['ATTDEF: Switch to Model Space to place a field before its block (BLOCK works in Model Space).'] };
        }
        // A field before its block: drawn as its name where clicked; BLOCK with it makes it a field.
        const height = payload.def.height > 0 ? payload.def.height : doc.settings.textHeight || 2.5;
        const def: BlockAttributeDef = { ...payload.def, height, position: { x: pt.x, y: pt.y } };
        const field = freeFieldText(makeBaseProps(doc), def);
        // Local placement with a named target belongs to the isolated editor until BSAVE.
        if (payload.blockName) field.blockEditorFieldSourceId = field.id;
        return {
          nextState: {
            ...state,
            mode: 'NEXT_TAG',
            prompt: historyLine('ATTDEF: Next field: type NAME or NAME=default, or press Enter when done:'),
            options: [{ label: 'Done', keyword: 'DONE' }],
            blockXref: { ...payload, def: { ...payload.def, height } },
          },
          expectText: true,
          docPatch: (d) => ({ ...d, entities: [...d.entities, field] }),
          pushUndo: true,
          selection: new Set([field.id]),
          logs: [payload.blockName ? historyLine('ATTDEF: Added "{tag}". Save the block with BSAVE.', { tag: def.tag })
            : historyLine('ATTDEF: Placed field "{tag}" (default "{value}"). Select it with the drawing and use BLOCK: it becomes a field of the block.', { tag: def.tag, value: def.defaultValue })],
        };
      }
      let blockName = payload.blockName;
      let ref: InsertEntity | undefined;
      if (payload.insertId) {
        ref = resolveRefInsert(doc, blockName, payload.insertId, pt);
      } else {
        // No copy chosen yet: the clicked block (or copy of the chosen block) decides where the field goes.
        // The click is the field's position, not an outline pick: same rule as the ghost preview (the smallest
        // block containing the point), so a click near a logo's edge inside a title block still lands in the title block.
        const hit =
          insertUnder(doc, pt, blockName || undefined, Boolean(blockName)) ??
          pickContaining(doc, pt, pickTol, (e) => e.type === 'insert' && (!blockName || e.blockName === blockName));
        if (!hit || hit.type !== 'insert') {
          return {
            nextState: state,
            logs: [blockName ? historyLine('ATTDEF: Click on a copy of "{name}" — that copy is used to position the field.', { name: blockName }) : 'ATTDEF: Click on the block that should get the new field.'],
          };
        }
        ref = hit;
        blockName = hit.blockName;
      }
      const blk = Object.prototype.hasOwnProperty.call(doc.blocks, blockName) ? doc.blocks[blockName] : undefined;
      if (!blk || !ref) return { nextState: null, logs: [historyLine('ATTDEF: Block "{name}" no longer exists.', { name: blockName })] };
      const local = worldToAttributeLocal(ref, pt);
      const height = payload.def.height > 0 ? payload.def.height : inferBlockAttributeTextHeight(blk, doc.settings.textHeight);
      const def: BlockAttributeDef = { ...payload.def, height, position: { x: round4(local.x), y: round4(local.y) } };
      return {
        // Chain: keep the same block/copy/height/justify so a title block's fields can be added one after another.
        nextState: {
          ...state,
          mode: 'NEXT_TAG',
          prompt: `ATTDEF: Added "${def.tag}". Next field for "${blockName}": type NAME or NAME=default (Enter = done):`,
          options: [{ label: 'Done', keyword: 'DONE' }],
          blockXref: { ...payload, blockName, insertId: ref.id, def: { ...payload.def, height } },
        },
        expectText: true,
        docPatch: (d) => syncBlockAttributes(addAttributeDefToBlock(d, blockName, def), blockName, []),
        pushUndo: true,
        selection: new Set([ref.id]),
        logs: [
          doc.activeSpace === 'model'
            ? historyLine('ATTDEF: Added field "{tag}" to every "{name}" (default "{value}"). Edit a copy\'s value in Properties.', { tag: def.tag, name: blockName, value: def.defaultValue })
            : historyLine('ATTDEF: Added field "{tag}" to every "{name}" (default "{value}"). Edit its value with ATTEDIT.', { tag: def.tag, name: blockName, value: def.defaultValue }),
        ],
      };
    }
    case 'dyngrip': {
      // blockName '' = "the block I click" (verb-first): the clicked copy decides which block gets the grip.
      // Same pick tolerance as other block picks, so a click just past the edge (or a snapped corner) still counts.
      // Same rule as the preview: the smallest block under the cursor; only a click just outside uses the pick tolerance.
      const hit =
        insertUnder(doc, pt, payload.blockName || undefined) ??
        pickContaining(doc, pt, pickTol, (e) => e.type === 'insert' && (!payload.blockName || e.blockName === payload.blockName));
      const clicked = hit && hit.type === 'insert' ? hit : undefined;
      if (!clicked) {
        return {
          nextState: state,
          logs: [
            payload.blockName
              ? historyLine('DYNBLOCKEDITOR: Click on a copy of "{name}" — the grip goes where you click on the block.', { name: payload.blockName })
              : 'DYNBLOCKEDITOR: Click on the block that should get the grip.',
          ],
        };
      }
      if (clicked.blockName.startsWith('*')) {
        return { nextState: state, logs: [historyLine('DYNBLOCKEDITOR: "{name}" has no name yet — name it with Insert › Name Blocks first, or click another block.', { name: clicked.blockName })] };
      }
      const gripBlockName = clicked.blockName;
      const blk = Object.prototype.hasOwnProperty.call(doc.blocks, gripBlockName) ? doc.blocks[gripBlockName] : undefined;
      const ref = clicked;
      if (!blk || !ref) return { nextState: null, logs: ['DYNBLOCKEDITOR: The block (or its copy) no longer exists.'] };
      const position = gripLocal(doc, blk, ref, payload.param, pt);
      const prop =
        payload.param.kind === 'rotate'
          ? 'extraRotation'
          : payload.param.kind === 'visibility'
            ? 'visibilityState'
            : payload.param.axis === 'y'
              ? 'stretchY'
              : 'stretchX';
      const baseValue =
        payload.param.kind === 'stretch' ? round4(stretchBaseValue(blk, doc, payload.param.axis === 'y' ? 'y' : 'x')) : undefined;
      const link =
        payload.linkTag && payload.param.kind !== 'flip'
          ? { tag: payload.linkTag, prop: prop as 'stretchX' | 'stretchY' | 'extraRotation' | 'visibilityState', ...(baseValue !== undefined ? { baseValue } : {}) }
          : undefined;
      const blockName = gripBlockName;
      // A stretch grip always records its axis, so it can never be mistaken for the other axis later.
      const param = { ...payload.param, ...(payload.param.kind === 'stretch' ? { axis: payload.param.axis === 'y' ? ('y' as const) : ('x' as const) } : {}), position };
      const replaced = sameAxisStretch(blk, payload.param);
      return {
        nextState: null,
        docPatch: (d) => addDynamicBlockParam(removeDynamicParams(d, blockName, replaced), blockName, param, link),
        pushUndo: true,
        selection: new Set([ref.id]),
        logs: [
          historyLine(
            !replaced.length
              ? 'DYNBLOCKEDITOR: Added {grip} "{name}" on "{block}" at ({x}, {y}). Drag the grip on any copy, or set its value in Properties › Dynamic Block.'
              : param.axis === 'y'
                ? 'DYNBLOCKEDITOR: Replaced the existing vertical stretch grip with {grip} "{name}" on "{block}" at ({x}, {y}). Drag the grip on any copy, or set its value in Properties › Dynamic Block.'
                : 'DYNBLOCKEDITOR: Replaced the existing horizontal stretch grip with {grip} "{name}" on "{block}" at ({x}, {y}). Drag the grip on any copy, or set its value in Properties › Dynamic Block.',
            {
              grip: {
                stretch: historyPart('stretch grip'), flip: historyPart('flip grip'), rotate: historyPart('rotate grip'), visibility: historyPart('visibility grip'),
              }[param.kind] ?? `${param.kind} grip`,
              name: param.name, block: blockName, x: position.x, y: position.y,
            }),
          ...(param.kind === 'stretch' &&
          Math.abs((param.axis === 'y' ? position.y - blk.basePoint.y : position.x - blk.basePoint.x)) < 1e-6
            ? ["DYNBLOCKEDITOR: This grip sits on the block's base point, so it stretches from the middle of the block — place it on the edge that should move."]
            : []),
        ],
      };
    }
    case 'xattach':
      if (state.mode === 'SCALE_INPUT' || state.mode === 'ROT_INPUT') {
        return {
          nextState: state,
          logs: [state.mode === 'SCALE_INPUT'
            ? 'XATTACH: Type the scale factor and press Enter first (Enter = keep).'
            : 'XATTACH: Type the angle and press Enter first (Enter = keep).'],
        };
      }
      return placeXref(payload.xref, pt, payload.fileName, payload.linetypePatterns, payload.linetypeDefinitions);
    case 'wblock':
      return {
        nextState: null,
        exportAction: 'wblock',
        wblockRequest: { ...payload.request, basePoint: { x: pt.x, y: pt.y } },
      };
  }
}

function placeXref(
  xref: XrefEntity,
  pt: Point2D,
  fileName: string,
  linetypePatterns?: Record<string, number[]>,
  linetypeDefinitions?: Record<string, LinetypeDefinition>,
): CommandActionResult {
  const placed: XrefEntity = { ...xref, position: { x: pt.x, y: pt.y } };
  return {
    nextState: null,
    docPatch: (d) => ({
      ...d,
      ...(linetypePatterns || linetypeDefinitions
        ? { settings: withPastedLinetypes(d.settings, { patterns: linetypePatterns, definitions: linetypeDefinitions }) }
        : {}),
      entities: [...d.entities, placed],
    }),
    pushUndo: true,
    selection: new Set([placed.id]),
    logs: [
      historyLineCount(placed.entities.length,
        'XATTACH: Attached "{file}" as Xref "{name}" (1 object) at ({x}, {y}), scale {scale}, rot {angle}°.',
        'XATTACH: Attached "{file}" as Xref "{name}" ({count} objects) at ({x}, {y}), scale {scale}, rot {angle}°.', {
          file: fileName, name: placed.name, x: round4(pt.x), y: round4(pt.y), scale: placed.scaleX,
          angle: Math.round((placed.rotation / DEG2RAD) * 1000) / 1000,
        }),
    ],
  };
}

export function tryHandleBlockXrefInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
): CommandActionResult | null {
  const payload = state.blockXref;
  if (!payload) return null;
  const trimmed = rawInput.trim();
  const upper = trimmed.toUpperCase();

  switch (payload.kind) {
    case 'xbind': {
      if (!upper || upper === 'I' || upper === 'INSERT') return xbindResult(doc, payload.xrefId, 'insert');
      if (upper === 'B' || upper === 'BIND') return xbindResult(doc, payload.xrefId, 'bind');
      return { nextState: state, logs: ['XBIND: Type I (Insert) or B (Bind), or press Enter for Insert.'] };
    }
    case 'xattach': {
      const xr = payload.xref;
      if (state.mode === 'SCALE_INPUT' || state.mode === 'ROT_INPUT') {
        const isScale = state.mode === 'SCALE_INPUT';
        if (!trimmed) {
          return {
            nextState: { ...state, mode: 'PLACE', prompt: xattachPrompt(xr), options: XATTACH_OPTIONS, blockXref: { ...payload, xref: xr } },
            logs: [isScale ? 'XATTACH: Kept current scale.' : 'XATTACH: Kept current rotation.'],
          };
        }
        // A rotation reads degrees as everywhere else: 45-1/2 is 44.5, never parseFloat's 45 (vinkel-broek-og-valg-01).
        const v = parseCommandNumber(trimmed, !isScale) ?? NaN;
        const ok = Number.isFinite(v) && (!isScale || v > 0);
        if (!ok && isTypedCommaModeActive()) {
          return { nextState: state, logs: [isScale ? 'XATTACH: Kept current scale.' : 'XATTACH: Kept current rotation.'] };
        }
        const nextXr = !ok ? xr : isScale ? { ...xr, scaleX: v, scaleY: v } : { ...xr, rotation: normAngle(v * DEG2RAD) };
        return {
          nextState: { ...state, mode: 'PLACE', prompt: xattachPrompt(nextXr), options: XATTACH_OPTIONS, blockXref: { ...payload, xref: nextXr } },
          logs: [!ok
            ? (isScale ? 'XATTACH: Kept current scale.' : 'XATTACH: Kept current rotation.')
            : isScale ? historyLine('XATTACH: Scale set to {value}.', { value: v }) : historyLine('XATTACH: Rotation set to {value}°.', { value: v })],
        };
      }
      if (!upper || upper === 'ORIGIN' || upper === 'O') return placeXref(xr, { x: 0, y: 0 }, payload.fileName, payload.linetypePatterns, payload.linetypeDefinitions);
      if (upper === 'S' || upper === 'SCALE') {
        return { nextState: { ...state, mode: 'SCALE_INPUT', options: [], prompt: `XATTACH: Enter scale factor <${xr.scaleX}>:` }, expectText: true };
      }
      if (upper === 'R' || upper === 'ROTATE') {
        const cur = Math.round((xr.rotation / DEG2RAD) * 1000) / 1000;
        return { nextState: { ...state, mode: 'ROT_INPUT', options: [], prompt: `XATTACH: Enter rotation angle in degrees <${cur}>:` }, expectText: true };
      }
      const rTyped = /^R\s*(-?\d+(?:\.\d+)?)$/.exec(upper);
      if (upper === 'R90' || rTyped) {
        const nextXr = { ...xr, rotation: upper === 'R90' ? normAngle(xr.rotation + Math.PI / 2) : normAngle(parseFloat(rTyped![1]) * DEG2RAD) };
        return { nextState: { ...state, prompt: xattachPrompt(nextXr), blockXref: { ...payload, xref: nextXr } } };
      }
      if (upper === 'DONE' || upper === 'CANCEL') return { nextState: null, logs: ['XATTACH: Cancelled.'] };
      const coord = parseCadInput(trimmed, { x: 0, y: 0 }, null, doc.ucs);
      if (coord.kind === 'point') return placeXref(xr, coord.point, payload.fileName, payload.linetypePatterns, payload.linetypeDefinitions);
      return { nextState: state, logs: ['XATTACH: Click a point, type x,y, or press Enter for 0,0.'] };
    }
    case 'wblock': {
      if (state.mode === 'SELECT') {
        if (upper && upper !== 'DONE') return null; // ALL / W / C / typed picks → generic selection handler
        const ids = state.entityIds ?? [];
        if (ids.length === 0) return { nextState: state, logs: ['WBLOCK: Click at least one object, then press Enter (Esc = cancel).'] };
        return { nextState: wblockBaseState({ ...payload.request, source: 'selection', entityIds: ids }, ids.length), selection: new Set(ids) };
      }
      if (!upper) {
        return { nextState: null, exportAction: 'wblock', wblockRequest: { ...payload.request, basePoint: { x: 0, y: 0 } } };
      }
      const coord = parseCadInput(trimmed, null, null, doc.ucs);
      if (coord.kind === 'point') {
        return { nextState: null, exportAction: 'wblock', wblockRequest: { ...payload.request, basePoint: coord.point } };
      }
      return { nextState: state, logs: ['WBLOCK: Click the base point, type x,y, or press Enter for 0,0.'] };
    }
    case 'attdef':
    case 'dyngrip': {
      if (payload.kind === 'attdef' && state.mode === 'NEXT_TAG') {
        if (!upper || upper === 'DONE' || upper === 'CANCEL') return { nextState: null, logs: ['ATTDEF: Done adding fields.'] };
        const eq = trimmed.indexOf('=');
        const tag = (eq >= 0 ? trimmed.slice(0, eq) : trimmed).trim().toUpperCase().replace(/\s+/g, '_');
        const defaultValue = eq >= 0 ? trimmed.slice(eq + 1).trim() : '?';
        if (!tag) return { nextState: state, logs: ['ATTDEF: Type a field name (e.g. DATE or DATE=2026-12-07).'] };
        const blk = !payload.free && Object.prototype.hasOwnProperty.call(doc.blocks, payload.blockName) ? doc.blocks[payload.blockName] : undefined;
        if (blk?.attDefs?.some((a) => a.tag.toUpperCase() === tag) ||
            (payload.free && payload.blockName && doc.entities.some(e => e.type === 'text' &&
              (e.attDef || e.blockEditorFieldSourceId) && e.text.toUpperCase() === tag))) {
          return { nextState: state, logs: [historyLine('ATTDEF: "{name}" already has a field "{tag}" — type another name.', { name: payload.blockName, tag })] };
        }
        const def = { ...payload.def, tag, defaultValue, prompt: tag };
        const next = createAttDefPlaceState(payload.blockName, def, payload.insertId, { free: payload.free });
        return { nextState: next, logs: [next.prompt] };
      }
      if (payload.kind === 'dyngrip') {
        if (upper === 'DIALOG') {
          return { nextState: null, openDialog: 'bedit', dialogTab: 'dynamic', ...(payload.insertId ? { selection: new Set([payload.insertId]) } : {}) };
        }
        if (upper === 'SX' || upper === 'SY' || upper === 'FLIP' || upper === 'ROT') {
          const next = createDynGripPlaceState(payload.blockName, payload.insertId, GRIP_PRESETS[upper], upper === 'FLIP' ? undefined : payload.linkTag);
          return { nextState: next, logs: [next.prompt] };
        }
      }
      if (!upper || upper === 'CANCEL') return { nextState: null, logs: [historyLine('{cmd}: Cancelled.', { cmd: state.name })] };
      const coord = parseCadInput(trimmed, null, null, doc.ucs);
      if (coord.kind === 'point') return tryHandleBlockXrefPoint(state, coord.point, doc, 0);
      return { nextState: state, logs: [historyLine('{cmd}: Click on the block, or type x,y.', { cmd: state.name })] };
    }
    case 'pick': {
      if ((payload.target === 'XCLIP' || payload.target === 'IMAGECLIP') && payload.suggestedId && (!upper || upper === 'USE')) {
        const suggested = doc.entities.find((e) => e.id === payload.suggestedId);
        if (suggested) return startClip(payload.target, suggested);
      }
      if (!upper || upper === 'CANCEL') return { nextState: null, logs: [historyLine('{cmd}: Cancelled.', { cmd: state.name })] };
      if (payload.target === 'XCLIP' || payload.target === 'IMAGECLIP') {
        const coord = parseCadInput(trimmed, null, null, doc.ucs);
        if (coord.kind === 'point') return tryHandleBlockXrefPoint(state, coord.point, doc, 0);
      }
      return { nextState: state, logs: [PICK_PROMPTS[payload.target]] };
    }
  }
}

export function tryComputeBlockXrefPreview(
  state: ActiveCommandState,
  cursor: Point2D,
  doc: CadDocument,
): CommandPreview | null {
  const payload = state.blockXref;
  if (!payload) return null;
  switch (payload.kind) {
    case 'xattach': {
      if (state.mode === 'SCALE_INPUT' || state.mode === 'ROT_INPUT') return { entities: [], rubberBands: [] };
      const ghost: XrefEntity = { ...payload.xref, position: { x: cursor.x, y: cursor.y } };
      return {
        entities: [ghost],
        rubberBands: [{ p1: { x: 0, y: 0 }, p2: cursor, color: '#38bdf8', dashed: true }],
      };
    }
    case 'attdef': {
      if (state.mode === 'NEXT_TAG') return { entities: [], rubberBands: [] };
      if (payload.free) {
        const h = payload.def.height > 0 ? payload.def.height : doc.settings.textHeight || 2.5;
        return { entities: [freeFieldText(makeBaseProps(doc), { ...payload.def, height: h, position: { x: cursor.x, y: cursor.y } })], rubberBands: [] };
      }
      const ref = payload.insertId
        ? resolveRefInsert(doc, payload.blockName, payload.insertId, cursor)
        : insertUnder(doc, cursor, payload.blockName || undefined, Boolean(payload.blockName));
      const blk = ref && Object.prototype.hasOwnProperty.call(doc.blocks, ref.blockName) ? doc.blocks[ref.blockName] : undefined;
      const scale = ref ? Math.abs(ref.scaleY || 1) : 1;
      const h = payload.def.height > 0 ? payload.def.height : inferBlockAttributeTextHeight(blk, doc.settings.textHeight);
      return {
        entities: [
          {
            ...makeBaseProps(doc),
            type: 'text',
            position: { x: cursor.x, y: cursor.y },
            text: payload.def.defaultValue || payload.def.tag,
            height: Math.max(1e-4, h * scale),
            rotation: (ref?.rotation ?? 0) + (ref?.dynamicValues?.extraRotation ?? 0) + (payload.def.rotation ?? 0),
            align: payload.def.align ?? 'left',
          },
        ],
        rubberBands: [],
      };
    }
    case 'dyngrip': {
      const name = payload.blockName || insertUnder(doc, cursor)?.blockName || '';
      if (!name || name.startsWith('*')) return { entities: [], rubberBands: [] };
      const blk = Object.prototype.hasOwnProperty.call(doc.blocks, name) ? doc.blocks[name] : undefined;
      const ref = resolveRefInsert(doc, name, payload.insertId, cursor);
      if (!blk || !ref) return { entities: [], rubberBands: [] };
      return computeGripPreview(doc, blk, ref, payload.param, cursor);
    }
    default:
      return null;
  }
}

/**
 * Reference copy for field/grip placement: the copy of `blockName` under the cursor (so clicking on ANY
 * copy works), else the copy chosen when the flow started, else the first copy in the drawing.
 */
function resolveRefInsert(doc: CadDocument, blockName: string, insertId?: string, at?: Point2D): InsertEntity | undefined {
  if (at) {
    let best: InsertEntity | undefined;
    let bestArea = Infinity;
    for (const e of spaceEntities(doc)) {
      if (e.type !== 'insert' || e.blockName !== blockName || !isEntityVisible(e, doc)) continue;
      const bb = entityBBox(e, doc);
      if (!isBBoxValid(bb) || at.x < bb.minX || at.x > bb.maxX || at.y < bb.minY || at.y > bb.maxY) continue;
      const area = (bb.maxX - bb.minX) * (bb.maxY - bb.minY);
      if (area < bestArea) {
        best = e;
        bestArea = area;
      }
    }
    if (best) return best;
  }
  if (insertId) {
    const byId = spaceEntities(doc).find((e): e is InsertEntity => e.id === insertId && e.type === 'insert');
    if (byId && byId.blockName === blockName) return byId;
  }
  return findReferenceInsert(doc, blockName);
}

function stretchBaseValue(blk: NonNullable<CadDocument['blocks'][string]>, doc: CadDocument, axis: 'x' | 'y'): number {
  let min = Infinity;
  let max = -Infinity;
  for (const e of blk.entities) {
    const bb = entityBBox(e, doc);
    if (!isBBoxValid(bb)) continue;
    min = Math.min(min, axis === 'x' ? bb.minX : bb.minY);
    max = Math.max(max, axis === 'x' ? bb.maxX : bb.maxY);
  }
  return Number.isFinite(min) && Number.isFinite(max) ? max - min : 0;
}

/**
 * Live preview while placing a grip: the reference copy drawn as it would look after using the grip
 * (stretched by a quarter of its size, flipped, or rotated), plus an arrow showing the grip motion —
 * so the user sees WHICH parts move before committing (council/RAPPORT 2.11).
 */
function computeGripPreview(
  doc: CadDocument,
  blk: NonNullable<CadDocument['blocks'][string]>,
  ref: InsertEntity,
  param: Omit<DynamicBlockParam, 'id' | 'position'>,
  cursor: Point2D,
): CommandPreview {
  const local = gripLocal(doc, blk, ref, param, cursor);
  // Same explicit axis as the committed grip.
  const trialParam: DynamicBlockParam = {
    ...param,
    ...(param.kind === 'stretch' ? { axis: param.axis === 'y' ? ('y' as const) : ('x' as const) } : {}),
    id: '__preview__',
    position: local,
  };
  const replaced = new Set(sameAxisStretch(blk, param));
  const otherParams = (blk.dynamicParams ?? []).filter((p) => !replaced.has(p.id));
  const trialDoc: CadDocument = {
    ...doc,
    blocks: { ...doc.blocks, [blk.name]: { ...blk, dynamicParams: [...otherParams, trialParam] } },
  };
  const axisY = param.axis === 'y';
  const size = stretchBaseValue(blk, doc, axisY ? 'y' : 'x');
  const delta = Math.max(1e-3, size * 0.25);
  const dyn: InsertEntity['dynamicValues'] = { ...(ref.dynamicValues ?? {}) };
  if (param.kind === 'stretch') {
    if (axisY) dyn.stretchY = (dyn.stretchY ?? 0) + delta;
    else dyn.stretchX = (dyn.stretchX ?? 0) + delta;
  } else if (param.kind === 'flip') {
    if (axisY) dyn.flipY = !dyn.flipY;
    else dyn.flipX = !dyn.flipX;
  } else if (param.kind === 'rotate') {
    dyn.extraRotation = (dyn.extraRotation ?? 0) + Math.PI / 2;
  }
  const trialIns: InsertEntity = { ...ref, dynamicValues: dyn };
  const entities = resolveInsertEntities(trialIns, trialDoc, 0, new Set(), undefined, undefined, { applyLayerVisibility: true });
  const rubberBands: CommandPreview['rubberBands'] = [];
  if (param.kind === 'stretch') {
    // Map the grip motion through the copy's real transform (rotation + extra rotation, scale, mirror).
    const rd = ref.dynamicValues ?? {};
    const bp = blk.basePoint;
    const m = matBlockTransform(ref.position, (ref.rotation || 0) + (rd.extraRotation ?? 0), ref.scaleX || 1, ref.scaleY || 1, bp);
    const toWorld = (p: Point2D) => matApply(m, { x: rd.flipX ? 2 * bp.x - p.x : p.x, y: rd.flipY ? 2 * bp.y - p.y : p.y });
    const a = toWorld(local);
    const b = toWorld(axisY ? { x: local.x, y: local.y + delta } : { x: local.x + delta, y: local.y });
    rubberBands.push({ p1: cursor, p2: { x: cursor.x + (b.x - a.x), y: cursor.y + (b.y - a.y) }, color: '#f59e0b' });
  }
  return { entities, rubberBands };
}

/** Smallest visible block copy (optionally of `blockName`) whose extents contain `at`, in the active space. */
// Only a named target allows placement beside a copy. Limit that reach to one block span so
// a distant miss cannot stamp a field far away on every copy. Preview and click share the rule.
function insertUnder(doc: CadDocument, at: Point2D, blockName?: string, beside = false): InsertEntity | undefined {
  let nearest = Infinity;
  let best: InsertEntity | undefined;
  let bestArea = Infinity;
  for (const e of spaceEntities(doc)) {
    if (e.type !== 'insert' || (blockName && e.blockName !== blockName) || !isEntityVisible(e, doc)) continue;
    const bb = entityBBox(e, doc);
    if (!isBBoxValid(bb)) continue;
    const dx = Math.max(bb.minX - at.x, 0, at.x - bb.maxX);
    const dy = Math.max(bb.minY - at.y, 0, at.y - bb.maxY);
    const distance = Math.hypot(dx, dy);
    if (distance > 0 && (!beside || distance > Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY))) continue;
    const area = (bb.maxX - bb.minX) * (bb.maxY - bb.minY);
    if (distance < nearest || (distance === nearest && area < bestArea)) {
      nearest = distance;
      best = e;
      bestArea = area;
    }
  }
  return best;
}

/**
 * A click on a copy that is already stretched lands in stretched space; map it back to the block's own
 * (unstretched) geometry so a grip placed on the visual edge of a 2000-wide copy of a 1600 table sits at 1600.
 */
function unstretchLocal(local: Point2D, blk: NonNullable<CadDocument['blocks'][string]>, ref: InsertEntity): Point2D {
  const dyn = ref.dynamicValues;
  if (!dyn || (!dyn.stretchX && !dyn.stretchY)) return local;
  const out = { x: local.x, y: local.y };
  for (const p of blk.dynamicParams ?? []) {
    if (p.kind !== 'stretch') continue;
    const axis = stretchAxisOf(p, blk);
    if (axis === 'x' && dyn.stretchX && out.x > p.position.x) out.x = Math.max(p.position.x, out.x - dyn.stretchX);
    if (axis === 'y' && dyn.stretchY && out.y > p.position.y) out.y = Math.max(p.position.y, out.y - dyn.stretchY);
  }
  return out;
}

/** A block has one stretch per axis: placing a new one replaces the old (the preview shows exactly that). */
function sameAxisStretch(blk: NonNullable<CadDocument['blocks'][string]>, param: Omit<DynamicBlockParam, 'id' | 'position'>): string[] {
  if (param.kind !== 'stretch') return [];
  const want = param.axis === 'y' ? 'y' : 'x';
  return (blk.dynamicParams ?? []).filter((p) => p.kind === 'stretch' && stretchAxisOf(p, blk) === want).map((p) => p.id);
}

/**
 * The axis a stretch grip acts on — the same rule the geometry engine uses (entityOps resolveStretchThresholds):
 * an explicit axis, else whichever offset from the base point is larger (ties → horizontal).
 */
function stretchAxisOf(p: Pick<DynamicBlockParam, 'axis' | 'position'>, blk: NonNullable<CadDocument['blocks'][string]>): 'x' | 'y' {
  return stretchParamAxis(p, blk.basePoint);
}

/**
 * Where a grip goes in the block's own coordinates for a click at `world`. A stretch grip is kept on the
 * block's geometry along its axis: a click just past the edge (pick tolerance) puts it ON the edge, so the
 * edge really moves (a grip beyond the geometry would stretch nothing).
 */
function gripLocal(
  doc: CadDocument,
  blk: NonNullable<CadDocument['blocks'][string]>,
  ref: InsertEntity,
  param: Omit<DynamicBlockParam, 'id' | 'position'>,
  world: Point2D,
): Point2D {
  const raw = unstretchLocal(worldToBlockLocal(ref, blk, world), blk, ref);
  // Rounded here (not after clamping), so the stored grip can never be rounded off the block's edge.
  const local = { x: round4(raw.x), y: round4(raw.y) };
  if (param.kind !== 'stretch') return local;
  const axisY = param.axis === 'y';
  let min = Infinity;
  let max = -Infinity;
  for (const e of blk.entities) {
    const bb = entityBBox(e, doc);
    if (!isBBoxValid(bb)) continue;
    min = Math.min(min, axisY ? bb.minY : bb.minX);
    max = Math.max(max, axisY ? bb.maxY : bb.maxX);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return local;
  return axisY ? { x: local.x, y: Math.min(max, Math.max(min, local.y)) } : { x: Math.min(max, Math.max(min, local.x)), y: local.y };
}

function removeDynamicParams(doc: CadDocument, blockName: string, ids: readonly string[]): CadDocument {
  const blk = doc.blocks[blockName];
  if (!blk || ids.length === 0) return doc;
  const drop = new Set(ids);
  return {
    ...doc,
    blocks: {
      ...doc.blocks,
      [blockName]: {
        ...blk,
        dynamicParams: (blk.dynamicParams ?? []).filter((p) => !drop.has(p.id)),
        ...(blk.attrParamLinks ? { attrParamLinks: blk.attrParamLinks.filter((l) => !drop.has(l.paramId)) } : {}),
      },
    },
  };
}

function normAngle(a: number): number {
  const t = Math.PI * 2;
  return ((a % t) + t) % t;
}

function round4(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}
