/**
 * script-svar-01 point 2: -INSERT, -BLOCK and -WBLOCK in a script, in AutoCAD LT's order. -INSERT places the copy
 * with PLACEBLOCK's code, -BLOCK makes the block with the BLOCK dialog's steps, -WBLOCK writes through the host as the
 * WBLOCK dialog does (Downloads in a browser, the save dialog on the desktop, never over a file without being asked).
 */
import type { Point2D } from '@geom/index';
import {
  blockEntitiesInUcs,
  cloneEntity,
  cloneEntitySetWithRemap,
  findTableName,
  isoLinkText,
  splitBlockSource,
  wouldCreateBlockCycle,
  type CadDocument,
} from '@core/index';
import { countRulesUsing, rulesRemovedLogs } from '@parametric/index';
import type { ActiveCommandState } from './commandRunner';
import { createPlaceBlockCommandState, handleCommandPoint } from './commandRunner';
import { askRes, invalidAnswer, isEnter, notInDrawing, numberOf, pointOf, selectStep, validName, word, yesNo, type Data, type Res, type ScriptDashHandler, type ScriptDashPayload } from './scriptDashPrompts';

const INSERT_POINT_PROMPT = 'Specify insertion point or [Basepoint/Scale/X/Y/Z/Rotate]';

function insertInput(state: ActiveCommandState, sd: ScriptDashPayload, raw: string, doc: CadDocument): Res {
  const name = state.name;
  const d = sd.data;
  switch (sd.key) {
    case 'name': {
      const typed = raw.trim();
      const found = findTableName(Object.keys(doc.blocks), typed);
      if (!found) return notInDrawing(state, 'Block', typed);
      if (doc.activeSpace !== 'model') return { nextState: null, logs: ['INSERT: Switch to Model Space before inserting blocks.'] };
      return askRes(name, 'point', INSERT_POINT_PROMPT, { block: found });
    }
    case 'point': {
      const w = word(raw);
      if (w === 'S' || w === 'SCALE') return askRes(name, 'presetScale', 'Specify scale factor for XYZ axes', d, '1');
      if (w === 'X') return askRes(name, 'presetX', 'Specify X scale factor', d, '1');
      if (w === 'Y') return askRes(name, 'presetY', 'Specify Y scale factor', d, '1');
      if (w === 'Z') return askRes(name, 'presetZ', 'Specify Z scale factor', d, '1');
      if (w === 'R' || w === 'ROTATE') return askRes(name, 'presetRot', 'Specify rotation angle', d, '0');
      if (w === 'B' || w === 'BASEPOINT') return askRes(name, 'base', 'Specify base point', d);
      const p = pointOf(raw, doc);
      if (!p) return invalidAnswer(state, raw);
      const next = { ...d, at: p };
      if (d.presetSx !== undefined || d.presetSy !== undefined) {
        if (d.presetRot !== undefined) return placeInsert(next, doc);
        return askRes(name, 'rot', 'Specify rotation angle', next, '0');
      }
      if (d.presetRot !== undefined) return askRes(name, 'sx', 'Enter X scale factor or [XYZ]', next, '1');
      return askRes(name, 'sx', 'Enter X scale factor or [XYZ]', next, '1');
    }
    case 'presetScale':
    case 'presetX':
    case 'presetY': {
      const v = isEnter(raw) ? 1 : numberOf(raw);
      if (v === null || v === 0) return invalidAnswer(state, raw);
      const next = sd.key === 'presetScale' ? { ...d, presetSx: v, presetSy: v } : sd.key === 'presetX' ? { ...d, presetSx: v } : { ...d, presetSy: v };
      return askRes(name, 'point', INSERT_POINT_PROMPT, next);
    }
    case 'presetZ': {
      const v = isEnter(raw) ? 1 : numberOf(raw);
      if (v === null) return invalidAnswer(state, raw);
      return askRes(name, 'point', INSERT_POINT_PROMPT, d);
    }
    case 'presetRot': {
      const v = isEnter(raw) ? 0 : numberOf(raw, true);
      if (v === null) return invalidAnswer(state, raw);
      return askRes(name, 'point', INSERT_POINT_PROMPT, { ...d, presetRot: v });
    }
    case 'base': {
      const p = pointOf(raw, doc);
      if (!p) return invalidAnswer(state, raw);
      return askRes(name, 'point', INSERT_POINT_PROMPT, { ...d, base: p });
    }
    case 'sx': {
      if (word(raw) === 'XYZ') return askRes(name, 'xyzX', 'Specify X scale factor', d, '1');
      const v = isEnter(raw) ? 1 : numberOf(raw);
      if (v === null || v === 0) return invalidAnswer(state, raw);
      return askRes(name, 'sy', 'Enter Y scale factor', { ...d, sx: v }, 'use X scale factor');
    }
    case 'xyzX': {
      const v = isEnter(raw) ? 1 : numberOf(raw);
      if (v === null || v === 0) return invalidAnswer(state, raw);
      return askRes(name, 'xyzY', 'Enter Y scale factor', { ...d, sx: v }, 'use X scale factor');
    }
    case 'xyzY':
    case 'sy': {
      const v = isEnter(raw) ? (d.sx as number) : numberOf(raw);
      if (v === null || v === 0) return invalidAnswer(state, raw);
      const next = { ...d, sy: v };
      if (sd.key === 'xyzY') return askRes(name, 'xyzZ', 'Specify Z scale factor', next, 'use X scale factor');
      if (d.presetRot !== undefined) return placeInsert(next, doc);
      return askRes(name, 'rot', 'Specify rotation angle', next, '0');
    }
    case 'xyzZ': {
      if (!isEnter(raw) && numberOf(raw) === null) return invalidAnswer(state, raw);
      if (d.presetRot !== undefined) return placeInsert(d, doc);
      return askRes(name, 'rot', 'Specify rotation angle', d, '0');
    }
    case 'rot': {
      const v = isEnter(raw) ? 0 : numberOf(raw, true);
      if (v === null) return invalidAnswer(state, raw);
      return placeInsert({ ...d, rot: v }, doc);
    }
    default:
      return invalidAnswer(state, raw);
  }
}

/** One copy, placed exactly as PLACEBLOCK places it (fields, numbering, UCS). */
function placeInsert(d: Data, doc: CadDocument): Res {
  const block = d.block as string;
  const sx = (d.presetSx as number | undefined) ?? (d.sx as number | undefined) ?? 1;
  const sy = (d.presetSy as number | undefined) ?? (d.sy as number | undefined) ?? (d.presetSx as number | undefined) ?? sx;
  const rot = (d.presetRot as number | undefined) ?? (d.rot as number | undefined) ?? 0;
  let at = d.at as Point2D;
  const base = d.base as Point2D | undefined;
  const def = doc.blocks[block];
  if (base && def) at = { x: at.x - (base.x - def.basePoint.x), y: at.y - (base.y - def.basePoint.y) };
  const placed = handleCommandPoint(createPlaceBlockCommandState(block, sx, sy, rot), at, doc, 0);
  // PLACEBLOCK's own history line says where the copy went.
  return { ...placed, nextState: null };
}

function blockInput(state: ActiveCommandState, sd: ScriptDashPayload, raw: string, doc: CadDocument): Res {
  const name = state.name;
  if (sd.key === 'name') {
    const typed = raw.trim();
    if (typed === '?') return { nextState: null, logs: [`BLOCK: ${Object.keys(doc.blocks).filter((b) => !b.startsWith('*')).join(', ') || 'No blocks.'}`] };
    if (!validName(typed)) return invalidAnswer(state, raw);
    const existing = findTableName(Object.keys(doc.blocks), typed);
    if (existing) return askRes(name, 'redefine', `Block "${existing}" already exists. Redefine it? [Yes/No]`, { ...sd.data, block: existing }, 'N');
    return askRes(name, 'base', 'Specify insertion base point', { ...sd.data, block: typed });
  }
  if (sd.key === 'redefine') {
    const yes = yesNo(raw, false);
    if (yes === null) return invalidAnswer(state, raw);
    if (!yes) return { nextState: null, logs: [`BLOCK: Cancelled redefinition of existing block "${sd.data.block as string}".`] };
    return askRes(name, 'base', 'Specify insertion base point', { ...sd.data, redefine: true });
  }
  if (sd.key === 'base') {
    const p = pointOf(raw, doc);
    if (!p) return invalidAnswer(state, raw);
    const data = { ...sd.data, base: p };
    // Objects selected before the run are the block's objects, as noun-first BLOCK.
    if ((sd.data.picked as string[]).length > 0) return finishBlock(name, data, doc);
    return selectStep(name, data, 'objects');
  }
  return invalidAnswer(state, raw);
}

/**
 * The block the BLOCK dialog makes (same steps as App's onCreateBlock): the objects become the definition in the UCS
 * axes, loose fields become its fields. As in AutoCAD's -BLOCK (Object conversion = Delete), the objects leave the
 * drawing; -INSERT places copies.
 */
function finishBlock(name: string, data: Data, doc: CadDocument): Res {
  const block = data.block as string;
  const basePoint = data.base as Point2D;
  const ids = new Set(data.picked as string[]);
  const src = doc.entities.filter((e) => ids.has(e.id));
  if (doc.activeTraceId) return { nextState: null, logs: ['TRACE mode active: exit Trace before creating or redefining blocks (BLOCK).'] };
  if (src.some(e => e.isoLinkId)) return { nextState: null, logs: [isoLinkText('blockNeedsBreak')] };
  if (wouldCreateBlockCycle(doc.blocks, block, src)) {
    return { nextState: null, logs: [`Invalid input "${block}" for ${name}: the selected objects already use "${block}" (circular block reference).`] };
  }
  const { geometry, attDefs } = splitBlockSource(blockEntitiesInUcs(src, basePoint, doc.ucs), basePoint, doc);
  const blockEnts = cloneEntitySetWithRemap(geometry, (e) => cloneEntity(e, false));
  const def = { name: block, description: '', basePoint, entities: blockEnts, ...(attDefs.length ? { attDefs } : {}) };
  const rulesGone = countRulesUsing(doc, ids);
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, blocks: { ...d.blocks, [block]: def }, entities: d.entities.filter((e) => !ids.has(e.id)) }),
    pushUndo: true,
    undoLabel: `Create Block "${block}"`,
    selection: new Set(),
    logs: [
      `BLOCK "${block}" ${data.redefine ? 'redefined' : 'defined'} (${geometry.length} ${geometry.length === 1 ? 'entity' : 'entities'}).`,
      ...rulesRemovedLogs('BLOCK', rulesGone),
    ],
  };
}

function wblockInput(state: ActiveCommandState, sd: ScriptDashPayload, raw: string, doc: CadDocument): Res {
  const name = state.name;
  if (sd.key === 'file') {
    const file = raw.trim().replace(/\.dwg$/i, '');
    if (!file || /[<>:"/\\|?*]/.test(file)) return invalidAnswer(state, raw);
    return askRes(name, 'source', 'Enter name of existing block or [= (block=output file)/* (whole drawing)]', { ...sd.data, file }, 'define new drawing');
  }
  if (sd.key === 'source') {
    const t = raw.trim();
    const file = sd.data.file as string;
    if (t === '*') return finishWblock({ ...sd.data, source: 'drawing' });
    if (t === '=') {
      const found = findTableName(Object.keys(doc.blocks), file);
      if (!found) return notInDrawing(state, 'Block', file);
      return finishWblock({ ...sd.data, source: 'block', block: found });
    }
    if (t) {
      const found = findTableName(Object.keys(doc.blocks), t);
      if (!found) return notInDrawing(state, 'Block', t);
      return finishWblock({ ...sd.data, source: 'block', block: found });
    }
    if (doc.activeSpace !== 'model') return { nextState: null, logs: ['WBLOCK: For objects, click the "Model" tab and run the script again.'] };
    return askRes(name, 'base', 'Specify insertion base point', sd.data);
  }
  if (sd.key === 'base') {
    const p = pointOf(raw, doc);
    if (!p) return invalidAnswer(state, raw);
    const data = { ...sd.data, base: p, source: 'selection' };
    if ((sd.data.picked as string[]).length > 0) return finishWblock(data);
    return selectStep(name, data, 'objects');
  }
  return invalidAnswer(state, raw);
}

/** The file WBLOCK writes, through the host like the WBLOCK dialog (Downloads in a browser, a save dialog on the desktop). */
function finishWblock(data: Data): Res {
  const file = data.file as string;
  const source = data.source as 'block' | 'selection' | 'drawing';
  return {
    nextState: null,
    exportAction: 'wblock',
    wblockRequest:
      source === 'block'
        ? { source, blockName: data.block as string, fileName: file }
        : source === 'selection'
          ? { source, entityIds: data.picked as string[], basePoint: data.base as Point2D, fileName: file }
          : { source, fileName: file },
  };
}

export const SCRIPT_DASH_INSERT: ScriptDashHandler = {
  start: (name) => askRes(name, 'name', 'Enter block name or [?]', {}),
  input: insertInput,
};

export const SCRIPT_DASH_BLOCK: ScriptDashHandler = {
  start: (name, _doc, selection) => askRes(name, 'name', 'Enter block name or [?]', { picked: [...selection] }),
  input: blockInput,
  picked: finishBlock,
};

export const SCRIPT_DASH_WBLOCK: ScriptDashHandler = {
  start: (name, _doc, selection) => askRes(name, 'file', 'Enter name of output file', { picked: [...selection] }),
  input: wblockInput,
  picked: (_name, data) => finishWblock(data),
};
