import { bboxExpand, DEG2RAD, isBBoxValid, Point2D } from '@geom/index';
import {
  addAttributeDefToBlock,
  addDynamicBlockParam,
  bindXrefIntoDocument,
  BlockAttributeDef,
  CadDocument,
  CadEntity,
  DynamicBlockParam,
  entityBBox,
  findReferenceInsert,
  InsertEntity,
  isEntityVisible,
  makeBaseProps,
  parseCadInput,
  pickBestEntity,
  planAttributeSync,
  resolveInsertEntities,
  syncBlockAttributes,
  worldToAttributeLocal,
  worldToBlockLocal,
  XrefEntity,
} from '@core/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';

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
  | { kind: 'pick'; target: 'ATTEDIT' | 'XCLIP' | 'IMAGECLIP' | 'XBIND' }
  | { kind: 'xbind'; xrefId: string }
  | { kind: 'attdef'; blockName: string; insertId?: string; def: Omit<BlockAttributeDef, 'position'> }
  | {
      kind: 'dyngrip';
      blockName: string;
      insertId?: string;
      param: Omit<DynamicBlockParam, 'id' | 'position'>;
      linkTag?: string;
    }
  | { kind: 'xattach'; xref: XrefEntity; fileName: string }
  | { kind: 'wblock'; request: WBlockRequest };

const PICK_PROMPTS: Record<string, string> = {
  ATTEDIT: 'ATTEDIT: Click the block whose values you want to edit:',
  XCLIP: 'XCLIP: Click the Xref (or image) to clip:',
  IMAGECLIP: 'IMAGECLIP: Click the image (or Xref) to clip:',
  XBIND: 'XBIND: Click the Xref to bind into this drawing:',
};

function pickState(target: 'ATTEDIT' | 'XCLIP' | 'IMAGECLIP' | 'XBIND'): ActiveCommandState {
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

function xbindChoiceState(xr: XrefEntity): ActiveCommandState {
  return {
    name: 'XBIND',
    step: 1,
    prompt: `XBIND "${xr.name}": Insert = merge its layers into yours (Enter) · Bind = keep them apart as "${xr.name}$0$LAYER":`,
    options: [
      { label: 'Insert – merge layers', keyword: 'INSERT' },
      { label: 'Bind – prefix layers', keyword: 'BIND' },
    ],
    points: [],
    entityIds: [xr.id],
    blockXref: { kind: 'xbind', xrefId: xr.id },
  };
}

function xbindResult(doc: CadDocument, xrefId: string, mode: 'bind' | 'insert'): CommandActionResult {
  const xr = doc.entities.find((e): e is XrefEntity => e.id === xrefId && e.type === 'xref');
  if (!xr) return { nextState: null, logs: ['XBIND: The Xref no longer exists.'] };
  return {
    nextState: null,
    docPatch: (d) => bindXrefIntoDocument(d, xrefId, mode),
    pushUndo: true,
    selection: new Set(),
    logs: [
      mode === 'insert'
        ? `XBIND: Inserted Xref "${xr.name}" as a block — its layers were merged into this drawing's layers (clipping kept).`
        : `XBIND: Bound Xref "${xr.name}" as a block — its layers are kept apart as "${xr.name}$0$<layer>" (clipping kept).`,
    ],
  };
}

/** Topmost visible entity whose bounding box contains `pt` (so clicking INSIDE a block/xref picks it). */
function pickContaining(
  doc: CadDocument,
  pt: Point2D,
  pickTol: number,
  filter: (e: CadEntity) => boolean,
): CadEntity | null {
  const edgeHit = pickBestEntity(doc, pt, pickTol, (e) => filter(e) && isEntityVisible(e, doc));
  if (edgeHit) return edgeHit;
  let best: CadEntity | null = null;
  let bestArea = Infinity;
  for (const e of doc.entities) {
    if (!filter(e) || !isEntityVisible(e, doc)) continue;
    const raw = entityBBox(e, doc);
    if (!isBBoxValid(raw)) continue;
    const bb = bboxExpand(raw, pickTol);
    if (pt.x < bb.minX || pt.x > bb.maxX || pt.y < bb.minY || pt.y > bb.maxY) continue;
    const area = (raw.maxX - raw.minX) * (raw.maxY - raw.minY);
    if (area <= bestArea) {
      best = e;
      bestArea = area;
    }
  }
  return best;
}

const isXrefOrImage = (e: CadEntity) => e.type === 'xref' || e.type === 'image';

function startClip(name: 'XCLIP' | 'IMAGECLIP', target: CadEntity): CommandActionResult {
  return { nextState: createClipState(name, target.id), selection: new Set([target.id]) };
}

/** XCLIP on a known Xref/image (used by the Xref Manager's "Clip" button). */
export function createClipState(name: 'XCLIP' | 'IMAGECLIP', targetId: string): ActiveCommandState {
  return {
    name,
    step: 0,
    prompt: `${name}: Pick first corner of clip boundary (or [Off] to remove clip):`,
    options: [{ label: 'Off (Unclip)', keyword: 'OFF' }],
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
): ActiveCommandState {
  return {
    name: 'ATTDEF',
    step: 0,
    mode: 'PLACE',
    prompt: `ATTDEF: Click where the new field "${def.tag}" goes on the block (Esc = cancel):`,
    options: [],
    points: [],
    blockXref: { kind: 'attdef', blockName, insertId, def },
  };
}

/** Start canvas placement of a dynamic grip with a live preview of what moves. */
export function createDynGripPlaceState(
  blockName: string,
  insertId: string | undefined,
  param: Omit<DynamicBlockParam, 'id' | 'position'>,
  linkTag?: string,
): ActiveCommandState {
  const what =
    param.kind === 'stretch'
      ? `stretch grip "${param.name}" (everything ${param.axis === 'y' ? 'above' : 'right of'} the grip moves)`
      : `${param.kind} grip "${param.name}"`;
  return {
    name: 'DYNBLOCKEDITOR',
    step: 0,
    mode: 'PLACE',
    prompt: `DYNBLOCKEDITOR: Click on the block to place the ${what} (Esc = cancel):`,
    options: [],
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
  return `XATTACH "${xr.name}" (scale ${xr.scaleX}, rot ${rot}°): Click the insertion point, or press Enter for 0,0 [Origin 0,0/Scale/Rotate/Rotate +90°]:`;
}

/** Start ghost placement of a freshly loaded XREF (Enter = 0,0, so drawings sharing coordinates line up). */
export function createXrefPlaceState(xref: XrefEntity, fileName: string): ActiveCommandState {
  return {
    name: 'XATTACH',
    step: 0,
    mode: 'PLACE',
    prompt: xattachPrompt(xref),
    options: XATTACH_OPTIONS,
    points: [],
    basePoint: { x: 0, y: 0 },
    blockXref: { kind: 'xattach', xref, fileName },
  };
}

export function tryStartBlockXrefCommand(
  cmd: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
  switch (cmd) {
    case 'ATTEDIT': {
      const ins = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'insert');
      if (ins) {
        return { nextState: null, openDialog: 'attributes', dialogTab: 'values', logs: ['ATTEDIT: Edit the values of the selected block (Enter saves).'] };
      }
      const anyWithFields = doc.entities.some(
        (e) => e.type === 'insert' && (doc.blocks[e.blockName]?.attDefs?.length ?? 0) > 0,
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
      return { nextState: null, openDialog: 'attributes', dialogTab: 'sync', logs: [`ATTSYNC: ${n} block cop${n === 1 ? 'y is' : 'ies are'} out of date — review and sync.`] };
    }
    case 'XCLIP':
    case 'IMAGECLIP': {
      const target = doc.entities.find((e) => selectedIds.has(e.id) && isXrefOrImage(e));
      if (target) return startClip(cmd as 'XCLIP' | 'IMAGECLIP', target);
      if (!doc.entities.some(isXrefOrImage)) {
        return { nextState: null, logs: [`${cmd}: There is no Xref or image in this drawing — attach one first (XATTACH / IMAGEATTACH).`] };
      }
      return { nextState: pickState(cmd) };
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
      if (doc.activeSpace !== 'model') {
        return { nextState: null, logs: ['WBLOCK: Switch to Model Space first.'] };
      }
      const selected = doc.entities.filter((e) => selectedIds.has(e.id));
      if (selected.length === 1 && selected[0].type === 'insert') {
        const blockName = selected[0].blockName;
        return {
          nextState: null,
          exportAction: 'wblock',
          wblockRequest: { source: 'block', blockName, fileName: blockName },
        };
      }
      if (selected.length > 0) {
        return { nextState: wblockBaseState({ source: 'selection', entityIds: selected.map((e) => e.id) }, selected.length) };
      }
      return { nextState: null, openDialog: 'wblock', logs: ['WBLOCK: Choose what to save as a new file.'] };
    }
    case 'DYNBLOCKEDITOR':
      return { nextState: null, openDialog: 'bedit', dialogTab: 'dynamic', logs: ['DYNBLOCKEDITOR: Opened Block Editor › Dynamic Grips.'] };
    case 'RENAMEANONBLOCKS': {
      const anon = Object.keys(doc.blocks).filter((n) => n.startsWith('*'));
      if (anon.length === 0) {
        return { nextState: null, executed: true, logs: ['RENAMEANONBLOCKS: No anonymous blocks (*U…) in this drawing.'] };
      }
      return { nextState: null, openDialog: 'bedit', dialogTab: 'anon', logs: [`RENAMEANONBLOCKS: ${anon.length} anonymous block(s) — name them or accept the suggestions.`] };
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
      if (payload.target === 'XBIND') {
        const hit = pickContaining(doc, pt, pickTol, (e) => e.type === 'xref');
        if (!hit || hit.type !== 'xref') return { nextState: state, logs: ['XBIND: No Xref there — click on or inside the Xref.'] };
        return { nextState: xbindChoiceState(hit), selection: new Set([hit.id]) };
      }
      const hit = pickContaining(doc, pt, pickTol, isXrefOrImage);
      if (!hit) return { nextState: state, logs: [`${payload.target}: No Xref or image there — click on or inside it.`] };
      return startClip(payload.target, hit);
    }
    case 'xbind':
      return { nextState: state, logs: ['XBIND: Choose Insert (Enter) or Bind.'] };
    case 'attdef': {
      const blk = Object.prototype.hasOwnProperty.call(doc.blocks, payload.blockName) ? doc.blocks[payload.blockName] : undefined;
      if (!blk) return { nextState: null, logs: [`ATTDEF: Block "${payload.blockName}" no longer exists.`] };
      if (state.mode === 'NEXT_TAG') return { nextState: state, logs: ['ATTDEF: Type the next field name, or press Enter when done.'] };
      if (!payload.insertId && !copyUnder(doc, payload.blockName, pt)) {
        return { nextState: state, logs: [`ATTDEF: Click on a copy of "${payload.blockName}" — that copy is used to position the field.`] };
      }
      const ref = resolveRefInsert(doc, payload.blockName, payload.insertId, pt);
      if (!ref) return { nextState: null, logs: [`ATTDEF: "${payload.blockName}" is not placed in the drawing, so there is nothing to click on.`] };
      const local = worldToAttributeLocal(ref, pt);
      const def: BlockAttributeDef = { ...payload.def, position: { x: round4(local.x), y: round4(local.y) } };
      const blockName = payload.blockName;
      return {
        // Chain: keep the same block/copy/height/justify so a title block's fields can be added one after another.
        nextState: {
          ...state,
          mode: 'NEXT_TAG',
          prompt: `ATTDEF: Added "${def.tag}". Type the next field name for "${blockName}" (Enter = done):`,
          options: [{ label: 'Done', keyword: 'DONE' }],
          blockXref: { ...payload, insertId: ref.id },
        },
        expectText: true,
        docPatch: (d) => syncBlockAttributes(addAttributeDefToBlock(d, blockName, def), blockName),
        pushUndo: true,
        selection: new Set([ref.id]),
        logs: [`ATTDEF: Added field "${def.tag}" to every "${blockName}" (default "${def.defaultValue}"). Edit a copy's value in Properties.`],
      };
    }
    case 'dyngrip': {
      const blk = Object.prototype.hasOwnProperty.call(doc.blocks, payload.blockName) ? doc.blocks[payload.blockName] : undefined;
      if (blk && !payload.insertId && !copyUnder(doc, payload.blockName, pt)) {
        return { nextState: state, logs: [`DYNBLOCKEDITOR: Click on a copy of "${payload.blockName}" — that copy is used to position the grip.`] };
      }
      const ref = resolveRefInsert(doc, payload.blockName, payload.insertId, pt);
      if (!blk || !ref) return { nextState: null, logs: ['DYNBLOCKEDITOR: The block (or its copy) no longer exists.'] };
      const local = worldToBlockLocal(ref, blk, pt);
      const position = { x: round4(local.x), y: round4(local.y) };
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
      const blockName = payload.blockName;
      const param = { ...payload.param, position };
      const replaced = sameAxisStretch(blk.dynamicParams, payload.param);
      return {
        nextState: null,
        docPatch: (d) => addDynamicBlockParam(removeDynamicParams(d, blockName, replaced), blockName, param, link),
        pushUndo: true,
        selection: new Set([ref.id]),
        logs: [
          `DYNBLOCKEDITOR: ${replaced.length ? `Replaced the existing ${param.axis === 'y' ? 'vertical' : 'horizontal'} stretch grip with` : 'Added'} ${param.kind} grip "${param.name}" on "${blockName}" at (${position.x}, ${position.y}). Drag the grip on any copy, or set its value in Properties › Dynamic Block.`,
        ],
      };
    }
    case 'xattach':
      if (state.mode === 'SCALE_INPUT' || state.mode === 'ROT_INPUT') {
        return { nextState: state, logs: [`XATTACH: Type the ${state.mode === 'SCALE_INPUT' ? 'scale factor' : 'angle'} and press Enter first (Enter = keep).`] };
      }
      return placeXref(payload.xref, pt, payload.fileName);
    case 'wblock':
      return {
        nextState: null,
        exportAction: 'wblock',
        wblockRequest: { ...payload.request, basePoint: { x: pt.x, y: pt.y } },
      };
  }
}

function placeXref(xref: XrefEntity, pt: Point2D, fileName: string): CommandActionResult {
  const placed: XrefEntity = { ...xref, position: { x: pt.x, y: pt.y } };
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, entities: [...d.entities, placed] }),
    pushUndo: true,
    selection: new Set([placed.id]),
    logs: [
      `XATTACH: Attached "${fileName}" as Xref "${placed.name}" (${placed.entities.length} objects) at (${round4(pt.x)}, ${round4(pt.y)}), scale ${placed.scaleX}, rot ${Math.round((placed.rotation / DEG2RAD) * 1000) / 1000}°.`,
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
        const v = parseFloat(trimmed);
        const isScale = state.mode === 'SCALE_INPUT';
        const ok = Number.isFinite(v) && (!isScale || v > 0);
        const nextXr = !ok ? xr : isScale ? { ...xr, scaleX: v, scaleY: v } : { ...xr, rotation: normAngle(v * DEG2RAD) };
        return {
          nextState: { ...state, mode: 'PLACE', prompt: xattachPrompt(nextXr), options: XATTACH_OPTIONS, blockXref: { ...payload, xref: nextXr } },
          logs: [!ok ? `XATTACH: Kept current ${isScale ? 'scale' : 'rotation'}.` : `XATTACH: ${isScale ? 'Scale' : 'Rotation'} set to ${v}${isScale ? '' : '°'}.`],
        };
      }
      if (!upper || upper === 'ORIGIN' || upper === 'O') return placeXref(xr, { x: 0, y: 0 }, payload.fileName);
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
      if (coord.kind === 'point') return placeXref(xr, coord.point, payload.fileName);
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
        const tag = upper.replace(/\s+/g, '_');
        const blk = Object.prototype.hasOwnProperty.call(doc.blocks, payload.blockName) ? doc.blocks[payload.blockName] : undefined;
        if (blk?.attDefs?.some((a) => a.tag.toUpperCase() === tag)) {
          return { nextState: state, logs: [`ATTDEF: "${payload.blockName}" already has a field "${tag}" — type another name.`] };
        }
        const def = { ...payload.def, tag, defaultValue: '', prompt: tag };
        const next = createAttDefPlaceState(payload.blockName, def, payload.insertId);
        return { nextState: next, logs: [next.prompt] };
      }
      if (!upper || upper === 'CANCEL') return { nextState: null, logs: [`${state.name}: Cancelled.`] };
      const coord = parseCadInput(trimmed, null, null, doc.ucs);
      if (coord.kind === 'point') return tryHandleBlockXrefPoint(state, coord.point, doc, 0);
      return { nextState: state, logs: [`${state.name}: Click on the block, or type x,y.`] };
    }
    case 'pick':
      if (!upper || upper === 'CANCEL') return { nextState: null, logs: [`${state.name}: Cancelled.`] };
      return { nextState: state, logs: [PICK_PROMPTS[payload.target]] };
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
      const ref = resolveRefInsert(doc, payload.blockName, payload.insertId, cursor);
      const scale = ref ? Math.abs(ref.scaleY || 1) : 1;
      return {
        entities: [
          {
            ...makeBaseProps(doc),
            type: 'text',
            position: { x: cursor.x, y: cursor.y },
            text: payload.def.defaultValue || payload.def.tag,
            height: Math.max(1e-4, payload.def.height * scale),
            rotation: (ref?.rotation ?? 0) + (payload.def.rotation ?? 0),
            align: payload.def.align ?? 'left',
          },
        ],
        rubberBands: [],
      };
    }
    case 'dyngrip': {
      const blk = Object.prototype.hasOwnProperty.call(doc.blocks, payload.blockName) ? doc.blocks[payload.blockName] : undefined;
      const ref = resolveRefInsert(doc, payload.blockName, payload.insertId, cursor);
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
    for (const e of doc.entities) {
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
    const byId = doc.entities.find((e): e is InsertEntity => e.id === insertId && e.type === 'insert');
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
  const local = worldToBlockLocal(ref, blk, cursor);
  const trialParam: DynamicBlockParam = { ...param, id: '__preview__', position: local };
  const otherParams = (blk.dynamicParams ?? []).filter((p) => !(p.kind === 'stretch' && param.kind === 'stretch' && (p.axis ?? 'x') === (param.axis ?? 'x')));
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
    const cosR = Math.cos(ref.rotation || 0);
    const sinR = Math.sin(ref.rotation || 0);
    const d = delta * (axisY ? Math.abs(ref.scaleY || 1) : Math.abs(ref.scaleX || 1));
    const dir = axisY ? { x: -sinR, y: cosR } : { x: cosR, y: sinR };
    rubberBands.push({ p1: cursor, p2: { x: cursor.x + dir.x * d, y: cursor.y + dir.y * d }, color: '#f59e0b' });
  }
  return { entities, rubberBands };
}

/** The visible copy of `blockName` whose extents contain `at`, if any. */
function copyUnder(doc: CadDocument, blockName: string, at: Point2D): boolean {
  for (const e of doc.entities) {
    if (e.type !== 'insert' || e.blockName !== blockName || !isEntityVisible(e, doc)) continue;
    const bb = entityBBox(e, doc);
    if (isBBoxValid(bb) && at.x >= bb.minX && at.x <= bb.maxX && at.y >= bb.minY && at.y <= bb.maxY) return true;
  }
  return false;
}

/** A block has one stretch per axis: placing a new one replaces the old (the preview shows exactly that). */
function sameAxisStretch(params: readonly DynamicBlockParam[] | undefined, param: Omit<DynamicBlockParam, 'id' | 'position'>): string[] {
  if (param.kind !== 'stretch') return [];
  return (params ?? []).filter((p) => p.kind === 'stretch' && (p.axis ?? 'x') === (param.axis ?? 'x')).map((p) => p.id);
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
