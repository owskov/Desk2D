/**
 * ISOLINK — Linked Iso View (Preview group `linked_iso_views`). AGENTS.md §7 interaction layer.
 *
 * - Verb-first: with nothing selected the command asks for objects on the canvas (or a click on a linked view).
 * - Noun-first: selected originals go straight to the projection chips; a selected linked view opens its actions.
 * - Canvas-first placement: the linked view follows the mouse as a ghost (OSNAP on); Enter puts it beside the originals.
 * - A linked view offers 1-click Switch projection, Add originals, Remove originals, Select originals, Select view and Break link.
 * - Every text comes from the ISOLINK_TEXT catalog (`@core/isoLinkText`), so the command line shows it in the UI language.
 *
 * Called from powerEditCommands (start / point / input / preview); the link data itself lives in `@core/isoLink`.
 */
import { bboxCenter, bboxUnion, emptyBBox, isBBoxValid, type BBox, type Point2D, type Projection2DMode } from '@geom/index';
import {
  addIsoLinkSources,
  breakIsoLink,
  commitIsoLink,
  entityBBox,
  getIsoLink,
  ISOLINK_MODE_LABEL,
  isoLinkMemberIds,
  isoLinkOfEntity,
  isoLinkText,
  parseCadInput,
  parseNumberExpr,
  pickBestEntity,
  previewIsoLink,
  removeIsoLinkSources,
  isoLinkBounds,
  switchIsoLinkProjection,
  translateEntity,
  type CadDocument,
  type CadEntity,
  type IsoLinkDef,
} from '@core/index';
import type { ActiveCommandState, CommandActionResult, CommandOptionChip, CommandPreview } from './commandRunner';

const MODES: Record<string, Projection2DMode> = {
  TOP: 'iso-top', T: 'iso-top', LEFT: 'iso-left', L: 'iso-left', RIGHT: 'iso-right', R: 'iso-right',
  DIMETRIC: 'dimetric', D: 'dimetric', CABINET: 'cabinet', CAB: 'cabinet', CAVALIER: 'cavalier', CAV: 'cavalier',
  CYLINDER: 'cylinder', CYL: 'cylinder',
};


const MODE_CHIPS: CommandOptionChip[] = [
  { label: 'Iso Top', keyword: 'TOP' },
  { label: 'Iso Left', keyword: 'LEFT' },
  { label: 'Iso Right', keyword: 'RIGHT' },
  { label: 'Dimetric', keyword: 'DIMETRIC' },
  { label: 'Cabinet', keyword: 'CABINET' },
  { label: 'Cavalier', keyword: 'CAVALIER' },
  { label: 'Cylinder', keyword: 'CYLINDER' },
];

const MANAGE_CHIPS: CommandOptionChip[] = [
  { label: 'Switch projection', keyword: 'SWITCH' },
  { label: 'Add originals', keyword: 'ADD' },
  { label: 'Remove originals', keyword: 'REMOVE' },
  { label: 'Select originals', keyword: 'ORIGINALS' },
  { label: 'Select view', keyword: 'VIEW' },
  { label: 'Break link', keyword: 'BREAK' },
  { label: 'Done', keyword: 'DONE' },
];


function bboxOf(entities: readonly CadEntity[], doc: CadDocument): BBox {
  let bb = emptyBBox();
  for (const e of entities) {
    const eb = entityBBox(e, doc);
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  return bb;
}


function defaultCylinderRadius(doc: CadDocument, ids: readonly string[]): number {
  const set = new Set(ids);
  const bb = bboxOf(doc.entities.filter((e) => set.has(e.id)), doc);
  return isBBoxValid(bb) ? Number(Math.max(1, (bb.maxX - bb.minX) / Math.PI).toPrecision(3)) : 100;
}

// ---------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------

export function isoLinkManageState(doc: CadDocument, link: IsoLinkDef): ActiveCommandState {
  return {
    name: 'ISOLINK',
    step: 0,
    mode: 'MANAGE',
    pendingText: link.id,
    prompt: isoLinkText('managePrompt', { mode: ISOLINK_MODE_LABEL[link.mode], n: link.sourceIds.length }),
    options: MANAGE_CHIPS,
    points: [],
    entityIds: isoLinkMemberIds(doc, link.id),
  };
}

/** The link actions right after a direct edit of the view was undone (the reason stays in the prompt bar). */
export function isoLinkBlockedManage(doc: CadDocument, linkId: string): CommandActionResult | null {
  const link = getIsoLink(doc, linkId);
  if (!link) return null;
  const state = isoLinkManageState(doc, link);
  return { nextState: { ...state, prompt: isoLinkText('blockedPrompt') }, selection: new Set(state.entityIds) };
}

function manageResult(doc: CadDocument, link: IsoLinkDef, logs: string[] = []): CommandActionResult {
  const state = isoLinkManageState(doc, link);
  return {
    nextState: state,
    selection: new Set(state.entityIds),
    logs: [
      ...logs,
      isoLinkText('manageInfo', { mode: ISOLINK_MODE_LABEL[link.mode], n: link.sourceIds.length }),
    ],
  };
}

function modeState(ids: string[]): ActiveCommandState {
  return {
    name: 'ISOLINK',
    step: 0,
    mode: 'MODE',
    prompt: isoLinkText('modePrompt', { n: ids.length }),
    options: MODE_CHIPS,
    points: [],
    entityIds: ids,
  };
}

function placeState(state: ActiveCommandState, doc: CadDocument, mode: Projection2DMode, radius: number | undefined): CommandActionResult {
  const ids = state.entityIds ?? [];
  const prep = previewIsoLink(doc, ids, mode, radius);
  if (prep.members.length === 0) {
    return {
      nextState: null,
      logs: [prep.skippedTypes.length ? isoLinkText('cannotProjectTypes', { types: prep.skippedTypes.join(', ') }) : isoLinkText('cannotProject')],
    };
  }
  const gb = bboxOf(prep.members, doc);
  const label = ISOLINK_MODE_LABEL[mode];
  return {
    nextState: {
      ...state,
      mode: 'PLACE',
      step: 1,
      entityIds: prep.link.sourceIds,
      ghostEntities: prep.members,
      basePoint: isBBoxValid(gb) ? bboxCenter(gb) : { x: 0, y: 0 },
      pendingText: mode,
      numbers: radius ? [radius] : [],
      prompt: isoLinkText('placePrompt', { mode: label }),
      options: [{ label: 'Beside originals', keyword: 'BESIDE' }],
    },
    logs: [
      prep.skippedTypes.length
        ? isoLinkText('ghostSkipped', { mode: label, n: prep.link.sourceIds.length, types: prep.skippedTypes.join(', ') })
        : isoLinkText('ghost', { mode: label, n: prep.link.sourceIds.length }),
    ],
  };
}

/** Show the originals and the view together (only when one of them is off screen). */
function revealLink(doc: CadDocument, linkId: string): CommandActionResult['zoomAction'] {
  const b = isoLinkBounds(doc, linkId);
  if (!b || !isBBoxValid(b.sources) || !isBBoxValid(b.view)) return undefined;
  const bb = bboxUnion(b.sources, b.view);
  const m = Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY, 1) * 0.08;
  return { window: [{ x: bb.minX - m, y: bb.minY - m }, { x: bb.maxX + m, y: bb.maxY + m }], onlyIfClipped: true };
}

/** One of the link actions (Switch projection, Add / Remove originals, Select …, Break link) started from the Properties panel. */
export function isoLinkAction(doc: CadDocument, linkId: string, keyword: string): CommandActionResult | null {
  const link = getIsoLink(doc, linkId);
  if (!link) return null;
  return handleIsoLinkInput(isoLinkManageState(doc, link), keyword, doc, null);
}

function commitPlace(state: ActiveCommandState, doc: CadDocument, offset: Point2D): CommandActionResult {
  const mode = (state.pendingText as Projection2DMode | undefined) ?? 'iso-top';
  const radius = mode === 'cylinder' ? state.numbers?.[0] : undefined;
  const prep = previewIsoLink(doc, state.entityIds ?? [], mode, radius);
  const made = commitIsoLink(doc, prep.link, offset);
  if (!made.link) return { nextState: null, logs: [isoLinkText('originalsGone')] };
  return {
    nextState: null,
    docPatch: (d) => (d === doc ? made.doc : commitIsoLink(d, prep.link, offset).doc),
    pushUndo: true,
    undoLabel: 'Linked iso view',
    selection: new Set(made.memberIds),
    zoomAction: revealLink(made.doc, made.link.id),
    logs: [
      isoLinkText('placed', { mode: ISOLINK_MODE_LABEL[mode], n: made.link.sourceIds.length }),
    ],
  };
}

// ---------------------------------------------------------------------------
// START (selection already filtered by the ISOLINK pick spec)
// ---------------------------------------------------------------------------

export function startIsoLink(doc: CadDocument, ids: string[]): CommandActionResult {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  for (const id of ids) {
    const link = isoLinkOfEntity(doc, byId.get(id));
    if (link) {
      const others = ids.filter((x) => byId.get(x)?.isoLinkId !== link.id).length;
      return manageResult(doc, link, others ? [isoLinkText('othersIgnored', { n: others })] : []);
    }
  }
  return {
    nextState: modeState(ids),
    logs: [isoLinkText('selected', { n: ids.length })],
  };
}

/** Verb-first SELECT step: a click on a linked view opens its actions straight away. */
export function isoLinkSelectPoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument, pickTol: number): CommandActionResult | null {
  if ((state.entityIds?.length ?? 0) > 0) return null;
  const hit = pickBestEntity(doc, worldPt, pickTol);
  const link = isoLinkOfEntity(doc, hit ?? undefined);
  return link ? manageResult(doc, link) : null;
}

// ---------------------------------------------------------------------------
// POINT
// ---------------------------------------------------------------------------

export function handleIsoLinkPoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument, pickTol: number): CommandActionResult | null {
  if (state.mode === 'PLACE') {
    const base = state.basePoint ?? worldPt;
    return commitPlace(state, doc, { x: worldPt.x - base.x, y: worldPt.y - base.y });
  }
  if (state.mode === 'ADD' || state.mode === 'REMOVE') {
    const link = getIsoLink(doc, state.pendingText ?? '');
    if (!link) return { nextState: null, logs: [isoLinkText('viewGone')] };
    const sources = new Set(link.sourceIds);
    const hit = pickBestEntity(doc, worldPt, pickTol, (e) =>
      state.mode === 'REMOVE' ? sources.has(e.id) : e.isoLinkId !== link.id && !sources.has(e.id),
    );
    if (!hit) {
      return {
        nextState: state,
        logs: [state.mode === 'REMOVE'
          ? isoLinkText('noOriginalThere')
          : isoLinkText('noNewThere')],
      };
    }
    const chosen = new Set(state.entityIds ?? []);
    if (chosen.has(hit.id)) chosen.delete(hit.id);
    else chosen.add(hit.id);
    return {
      nextState: { ...state, entityIds: [...chosen], prompt: isoLinkText(state.mode === 'REMOVE' ? 'removeMorePrompt' : 'addMorePrompt', { n: chosen.size }) },
      selection: chosen,
    };
  }
  if (state.mode === 'MANAGE' || state.mode === 'SWITCH' || state.mode === 'MODE') {
    return { nextState: state, logs: [isoLinkText('chooseChip')] };
  }
  return null;
}

// ---------------------------------------------------------------------------
// INPUT (chips, typed keywords, Enter)
// ---------------------------------------------------------------------------

export function handleIsoLinkInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
  cursorWorld: Point2D | null,
): CommandActionResult | null {
  const trimmed = rawInput.trim();
  const up = trimmed.toUpperCase();

  if (state.mode === 'MODE') {
    const mode: Projection2DMode | undefined = up === '' ? 'iso-top' : MODES[up];
    if (!mode) return { nextState: state, logs: [isoLinkText('unknownMode', { input: trimmed })] };
    if (mode === 'cylinder') {
      const def = defaultCylinderRadius(doc, state.entityIds ?? []);
      return { nextState: { ...state, mode: 'CYLR', numbers: [def], options: [], prompt: isoLinkText('cylinderPrompt', { r: def }) }, expectText: true };
    }
    return placeState(state, doc, mode, undefined);
  }
  if (state.mode === 'CYLR') {
    const r = trimmed ? parseNumberExpr(trimmed) : state.numbers?.[0] ?? 100;
    if (r === null || !(r > 0)) return { nextState: state, logs: [isoLinkText('positiveRadius')] };
    return placeState(state, doc, 'cylinder', r);
  }
  if (state.mode === 'PLACE') {
    if (!up || up === 'BESIDE' || up === 'B') {
      const set = new Set(state.entityIds ?? []);
      const src = bboxOf(doc.entities.filter((e) => set.has(e.id)), doc);
      const gb = bboxOf(state.ghostEntities ?? [], doc);
      if (!isBBoxValid(src) || !isBBoxValid(gb)) return { nextState: null, logs: [isoLinkText('nothingToPlace')] };
      const gap = Math.max(src.maxX - src.minX, src.maxY - src.minY, 1) * 0.15;
      return commitPlace(state, doc, { x: src.maxX + gap - gb.minX, y: bboxCenter(src).y - bboxCenter(gb).y });
    }
    if (trimmed) {
      const p = parseCadInput(trimmed, state.basePoint ?? null, cursorWorld, doc.ucs);
      if (p && p.kind === 'point') {
        const base = state.basePoint ?? p.point;
        return commitPlace(state, doc, { x: p.point.x - base.x, y: p.point.y - base.y });
      }
    }
    return { nextState: state, logs: [isoLinkText('clickToPlace')] };
  }

  const link = state.pendingText ? getIsoLink(doc, state.pendingText) : undefined;
  if (state.mode === 'MANAGE' || state.mode === 'SWITCH' || state.mode === 'SWCYLR' || state.mode === 'ADD' || state.mode === 'REMOVE') {
    if (!link) return { nextState: null, logs: [isoLinkText('viewGone')] };
  }
  if (!link) return null;

  if (state.mode === 'MANAGE') {
    if (!up || up === 'DONE' || up === 'D') return { nextState: null, selection: new Set(), logs: [isoLinkText('staysLinked')] };
    if (up === 'SWITCH' || up === 'S') {
      return {
        nextState: {
          ...state,
          mode: 'SWITCH',
          // The current projection is shown pressed.
          options: MODE_CHIPS.map((c) => (MODES[c.keyword] === link.mode ? { ...c, pressed: true } : c)),
          prompt: isoLinkText('switchPrompt', { mode: ISOLINK_MODE_LABEL[link.mode] }),
        },
      };
    }
    if (up === 'ADD' || up === 'A') {
      return {
        nextState: { ...state, mode: 'ADD', entityIds: [], options: [{ label: 'Apply', keyword: 'APPLY' }], prompt: isoLinkText('addPrompt') },
        selection: new Set(),
      };
    }
    if (up === 'REMOVE' || up === 'R') {
      return {
        nextState: { ...state, mode: 'REMOVE', entityIds: [], options: [{ label: 'Apply', keyword: 'APPLY' }], prompt: isoLinkText('removePrompt') },
        selection: new Set(link.sourceIds),
        logs: [isoLinkText('removeHighlighted', { n: link.sourceIds.length })],
      };
    }
    if (up === 'ORIGINALS' || up === 'O') {
      const existing = new Set(doc.entities.map((e) => e.id));
      return {
        nextState: null,
        selection: new Set(link.sourceIds.filter((id) => existing.has(id))),
        logs: [isoLinkText('selectedOriginals', { n: link.sourceIds.length })],
      };
    }
    if (up === 'VIEW' || up === 'V') {
      const members = isoLinkMemberIds(doc, link.id);
      return { nextState: null, selection: new Set(members), logs: [isoLinkText('selectedView', { n: members.length })] };
    }
    if (up === 'BREAK' || up === 'B') {
      const members = isoLinkMemberIds(doc, link.id);
      return {
        nextState: null,
        docPatch: (d) => breakIsoLink(d, link.id),
        pushUndo: true,
        undoLabel: 'Break iso link',
        selection: new Set(members),
        logs: [isoLinkText('broken', { n: members.length })],
      };
    }
    return { nextState: state, logs: [isoLinkText('chooseManage')] };
  }

  if (state.mode === 'SWITCH') {
    const mode = MODES[up];
    if (!mode) return { nextState: state, logs: [isoLinkText('unknownMode', { input: trimmed })] };
    if (mode === 'cylinder') {
      const def = link.cylinderRadius ?? defaultCylinderRadius(doc, link.sourceIds);
      return { nextState: { ...state, mode: 'SWCYLR', numbers: [def], options: [], prompt: isoLinkText('cylinderPrompt', { r: def }) }, expectText: true };
    }
    return switchResult(doc, link, mode, undefined);
  }
  if (state.mode === 'SWCYLR') {
    const r = trimmed ? parseNumberExpr(trimmed) : state.numbers?.[0] ?? 100;
    if (r === null || !(r > 0)) return { nextState: state, logs: [isoLinkText('positiveRadius')] };
    return switchResult(doc, link, 'cylinder', r);
  }

  if (state.mode === 'ADD' || state.mode === 'REMOVE') {
    if (up && up !== 'APPLY' && up !== 'DONE') {
      return { nextState: state, logs: [isoLinkText('clickOnCanvas')] };
    }
    const ids = state.entityIds ?? [];
    if (ids.length === 0) return manageResult(doc, link, [isoLinkText('nothingChosen')]);
    const res = state.mode === 'ADD' ? addIsoLinkSources(doc, link.id, ids) : removeIsoLinkSources(doc, link.id, ids);
    const refusedLog = res.refused;
    if (res.changed === 0) return manageResult(doc, link, refusedLog.length ? refusedLog : [isoLinkText('nothingChanged')]);
    const next = getIsoLink(res.doc, link.id)!;
    return {
      nextState: null,
      docPatch: (d) => (d === doc ? res.doc : (state.mode === 'ADD' ? addIsoLinkSources(d, link.id, ids) : removeIsoLinkSources(d, link.id, ids)).doc),
      pushUndo: true,
      undoLabel: state.mode === 'ADD' ? 'Add iso originals' : 'Remove iso originals',
      selection: new Set(isoLinkMemberIds(res.doc, link.id)),
      logs: [...refusedLog, isoLinkText(state.mode === 'ADD' ? 'added' : 'removed', { n: res.changed, total: next.sourceIds.length })],
    };
  }
  return null;
}

function switchResult(doc: CadDocument, link: IsoLinkDef, mode: Projection2DMode, radius: number | undefined): CommandActionResult {
  const nextDoc = switchIsoLinkProjection(doc, link.id, mode, radius);
  return {
    nextState: null,
    docPatch: (d) => (d === doc ? nextDoc : switchIsoLinkProjection(d, link.id, mode, radius)),
    pushUndo: true,
    undoLabel: 'Switch iso projection',
    zoomAction: revealLink(nextDoc, link.id),
    selection: new Set(isoLinkMemberIds(nextDoc, link.id)),
    logs: [isoLinkText('switched', { mode: ISOLINK_MODE_LABEL[mode] })],
  };
}

// ---------------------------------------------------------------------------
// PREVIEW
// ---------------------------------------------------------------------------

const GHOST_LIMIT = 2500;

export function isoLinkPreview(state: ActiveCommandState, cursor: Point2D | null): CommandPreview | null {
  if (!cursor || state.mode !== 'PLACE' || !state.ghostEntities || !state.basePoint) return null;
  const dx = cursor.x - state.basePoint.x;
  const dy = cursor.y - state.basePoint.y;
  const out: CadEntity[] = [];
  for (let i = 0; i < state.ghostEntities.length && i < GHOST_LIMIT; i++) out.push(translateEntity(state.ghostEntities[i], dx, dy));
  return { entities: out, rubberBands: [] };
}

/** OSNAP off while picking originals to add/remove. */
export function isoLinkObjectPick(state: ActiveCommandState): boolean | undefined {
  if (state.name !== 'ISOLINK') return undefined;
  if (state.mode === 'ADD' || state.mode === 'REMOVE') return true;
  return undefined;
}
