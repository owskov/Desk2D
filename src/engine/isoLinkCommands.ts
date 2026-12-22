/**
 * ISOLINK — Linked Iso View (F-014, Preview group `linked_iso_views`). AGENTS.md §7 interaction layer.
 *
 * - Verb-first: with nothing selected the command asks for objects on the canvas (or a click on a linked view).
 * - Noun-first: selected originals go straight to the projection chips; a selected linked view opens its actions.
 * - Canvas-first placement: the linked view follows the mouse as a ghost (OSNAP on); Enter puts it beside the originals.
 * - A linked view offers 1-click Switch projection, Add originals, Remove originals, Select originals and Break link.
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
  isoLinkMemberIds,
  isoLinkOfEntity,
  parseCadInput,
  parseNumberExpr,
  pickBestEntity,
  previewIsoLink,
  removeIsoLinkSources,
  setIsoLinkProjection,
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

export const ISOLINK_MODE_LABEL: Record<Projection2DMode, string> = {
  'iso-top': 'Iso Top', 'iso-left': 'Iso Left', 'iso-right': 'Iso Right', dimetric: 'Dimetric',
  cabinet: 'Cabinet', cavalier: 'Cavalier', cylinder: 'Cylinder',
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
  { label: 'Break link', keyword: 'BREAK' },
  { label: 'Done', keyword: 'DONE' },
];

const UNKNOWN_MODE = 'Use TOP, LEFT, RIGHT, DIMETRIC, CABINET, CAVALIER or CYLINDER.';

function bboxOf(entities: readonly CadEntity[], doc: CadDocument): BBox {
  let bb = emptyBBox();
  for (const e of entities) {
    const eb = entityBBox(e, doc);
    if (isBBoxValid(eb)) bb = bboxUnion(bb, eb);
  }
  return bb;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function linkLabel(link: IsoLinkDef): string {
  return `linked ${ISOLINK_MODE_LABEL[link.mode]} view, ${plural(link.sourceIds.length, 'original')}`;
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
    prompt: `ISOLINK (${linkLabel(link)}): Choose what to do with the view:`,
    options: MANAGE_CHIPS,
    points: [],
    entityIds: isoLinkMemberIds(doc, link.id),
  };
}

function manageResult(doc: CadDocument, link: IsoLinkDef, logs: string[] = []): CommandActionResult {
  const state = isoLinkManageState(doc, link);
  return {
    nextState: state,
    selection: new Set(state.entityIds),
    logs: [
      ...logs,
      `ISOLINK: This ${linkLabel(link)} follows its originals. Switch projection, add or remove originals, select them, or break the link (Esc = keep as is).`,
    ],
  };
}

function modeState(ids: string[]): ActiveCommandState {
  return {
    name: 'ISOLINK',
    step: 0,
    mode: 'MODE',
    prompt: `ISOLINK (${plural(ids.length, 'original')}): Choose projection for the linked view (Enter = Iso Top):`,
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
      logs: [`ISOLINK: The selected objects cannot be projected${prep.skippedTypes.length ? ` (unsupported: ${prep.skippedTypes.join(', ')})` : ''}. Pick lines, arcs, circles, polylines, splines, text or blocks.`],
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
      prompt: `ISOLINK (${label}): Click where to place the linked view (Enter = beside the originals):`,
      options: [{ label: 'Beside originals', keyword: 'BESIDE' }],
    },
    logs: [
      `ISOLINK (${label}): The linked view of ${plural(prep.link.sourceIds.length, 'original')} follows the mouse${prep.skippedTypes.length ? ` (skipped: ${prep.skippedTypes.join(', ')})` : ''}. Click to place it. Later edits of the originals update it automatically.`,
    ],
  };
}

function commitPlace(state: ActiveCommandState, doc: CadDocument, offset: Point2D, how: string): CommandActionResult {
  const mode = (state.pendingText as Projection2DMode | undefined) ?? 'iso-top';
  const radius = mode === 'cylinder' ? state.numbers?.[0] : undefined;
  const prep = previewIsoLink(doc, state.entityIds ?? [], mode, radius);
  const made = commitIsoLink(doc, prep.link, offset);
  if (!made.link) return { nextState: null, logs: ['ISOLINK: The originals no longer exist — nothing was placed.'] };
  return {
    nextState: null,
    docPatch: (d) => (d === doc ? made.doc : commitIsoLink(d, prep.link, offset).doc),
    pushUndo: true,
    undoLabel: 'Linked iso view',
    selection: new Set(made.memberIds),
    logs: [
      `ISOLINK (${ISOLINK_MODE_LABEL[mode]}): Placed a linked view of ${plural(made.link.sourceIds.length, 'original')} ${how}. Edit the originals and the view follows (same Ctrl+Z step); move the whole view freely.`,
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
      return manageResult(doc, link, others ? [`ISOLINK: ${plural(others, 'other selected object')} ignored — use Add originals to link them.`] : []);
    }
  }
  return {
    nextState: modeState(ids),
    logs: [`ISOLINK: ${plural(ids.length, 'original')} selected. Choose a projection — the view stays linked to them.`],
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
    return commitPlace(state, doc, { x: worldPt.x - base.x, y: worldPt.y - base.y }, 'where you clicked');
  }
  if (state.mode === 'ADD' || state.mode === 'REMOVE') {
    const link = getIsoLink(doc, state.pendingText ?? '');
    if (!link) return { nextState: null, logs: ['ISOLINK: The linked view no longer exists.'] };
    const sources = new Set(link.sourceIds);
    const hit = pickBestEntity(doc, worldPt, pickTol, (e) =>
      state.mode === 'REMOVE' ? sources.has(e.id) : e.isoLinkId !== link.id && !sources.has(e.id),
    );
    if (!hit) {
      return {
        nextState: state,
        logs: [state.mode === 'REMOVE'
          ? 'ISOLINK: No original of this view there — click an original (highlighted after Select originals), or press Enter.'
          : 'ISOLINK: No new object there — click an object that is not yet an original, or press Enter.'],
      };
    }
    const chosen = new Set(state.entityIds ?? []);
    if (chosen.has(hit.id)) chosen.delete(hit.id);
    else chosen.add(hit.id);
    const verb = state.mode === 'REMOVE' ? 'remove' : 'add';
    return {
      nextState: { ...state, entityIds: [...chosen], prompt: `ISOLINK (${chosen.size} to ${verb}): Click more objects, or press Enter to ${verb} them:` },
      selection: chosen,
    };
  }
  if (state.mode === 'MANAGE' || state.mode === 'SWITCH' || state.mode === 'MODE') {
    return { nextState: state, logs: ['ISOLINK: Choose one of the options (chips), or press Esc.'] };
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
    if (!mode) return { nextState: state, logs: [`ISOLINK: Unknown projection "${trimmed}". ${UNKNOWN_MODE}`] };
    if (mode === 'cylinder') {
      const def = defaultCylinderRadius(doc, state.entityIds ?? []);
      return { nextState: { ...state, mode: 'CYLR', numbers: [def], options: [], prompt: `ISOLINK (Cylinder): Cylinder radius <${def}>:` }, expectText: true };
    }
    return placeState(state, doc, mode, undefined);
  }
  if (state.mode === 'CYLR') {
    const r = trimmed ? parseNumberExpr(trimmed) : state.numbers?.[0] ?? 100;
    if (r === null || !(r > 0)) return { nextState: state, logs: ['ISOLINK: Type a positive radius.'] };
    return placeState(state, doc, 'cylinder', r);
  }
  if (state.mode === 'PLACE') {
    if (!up || up === 'BESIDE' || up === 'B') {
      const set = new Set(state.entityIds ?? []);
      const src = bboxOf(doc.entities.filter((e) => set.has(e.id)), doc);
      const gb = bboxOf(state.ghostEntities ?? [], doc);
      if (!isBBoxValid(src) || !isBBoxValid(gb)) return { nextState: null, logs: ['ISOLINK: Nothing to place.'] };
      const gap = Math.max(src.maxX - src.minX, src.maxY - src.minY, 1) * 0.15;
      return commitPlace(state, doc, { x: src.maxX + gap - gb.minX, y: bboxCenter(src).y - bboxCenter(gb).y }, 'beside the originals');
    }
    if (trimmed) {
      const p = parseCadInput(trimmed, state.basePoint ?? null, cursorWorld, doc.ucs);
      if (p && p.kind === 'point') {
        const base = state.basePoint ?? p.point;
        return commitPlace(state, doc, { x: p.point.x - base.x, y: p.point.y - base.y }, 'at the typed point');
      }
    }
    return { nextState: state, logs: ['ISOLINK: Click to place the linked view, or press Enter to put it beside the originals.'] };
  }

  const link = state.pendingText ? getIsoLink(doc, state.pendingText) : undefined;
  if (state.mode === 'MANAGE' || state.mode === 'SWITCH' || state.mode === 'SWCYLR' || state.mode === 'ADD' || state.mode === 'REMOVE') {
    if (!link) return { nextState: null, logs: ['ISOLINK: The linked view no longer exists.'] };
  }
  if (!link) return null;

  if (state.mode === 'MANAGE') {
    if (!up || up === 'DONE' || up === 'D') return { nextState: null, logs: ['ISOLINK: The view stays linked.'] };
    if (up === 'SWITCH' || up === 'S') {
      return {
        nextState: { ...state, mode: 'SWITCH', options: MODE_CHIPS, prompt: `ISOLINK (now ${ISOLINK_MODE_LABEL[link.mode]}): Choose the new projection:` },
      };
    }
    if (up === 'ADD' || up === 'A') {
      return {
        nextState: { ...state, mode: 'ADD', entityIds: [], options: [{ label: 'Apply', keyword: 'APPLY' }], prompt: 'ISOLINK: Click objects to add as originals (e.g. a new hole), then press Enter:' },
        selection: new Set(),
      };
    }
    if (up === 'REMOVE' || up === 'R') {
      return {
        nextState: { ...state, mode: 'REMOVE', entityIds: [], options: [{ label: 'Apply', keyword: 'APPLY' }], prompt: 'ISOLINK: Click originals to remove from the view, then press Enter:' },
        selection: new Set(link.sourceIds),
        logs: [`ISOLINK: The ${plural(link.sourceIds.length, 'original')} of the view are highlighted. Click the ones to remove.`],
      };
    }
    if (up === 'ORIGINALS' || up === 'O') {
      const existing = new Set(doc.entities.map((e) => e.id));
      return {
        nextState: null,
        selection: new Set(link.sourceIds.filter((id) => existing.has(id))),
        logs: [`ISOLINK: Selected the ${plural(link.sourceIds.length, 'original')} of the view.`],
      };
    }
    if (up === 'BREAK' || up === 'B') {
      const members = isoLinkMemberIds(doc, link.id);
      return {
        nextState: null,
        docPatch: (d) => breakIsoLink(d, link.id),
        pushUndo: true,
        undoLabel: 'Break iso link',
        selection: new Set(members),
        logs: [`ISOLINK: Link broken — the ${plural(members.length, 'object')} of the view are now ordinary geometry you can edit freely (Ctrl+Z links them again).`],
      };
    }
    return { nextState: state, logs: ['ISOLINK: Choose Switch projection, Add originals, Remove originals, Select originals, Break link or Done.'] };
  }

  if (state.mode === 'SWITCH') {
    const mode = MODES[up];
    if (!mode) return { nextState: state, logs: [`ISOLINK: Unknown projection "${trimmed}". ${UNKNOWN_MODE}`] };
    if (mode === 'cylinder') {
      const def = link.cylinderRadius ?? defaultCylinderRadius(doc, link.sourceIds);
      return { nextState: { ...state, mode: 'SWCYLR', numbers: [def], options: [], prompt: `ISOLINK (Cylinder): Cylinder radius <${def}>:` }, expectText: true };
    }
    return switchResult(doc, link, mode, undefined);
  }
  if (state.mode === 'SWCYLR') {
    const r = trimmed ? parseNumberExpr(trimmed) : state.numbers?.[0] ?? 100;
    if (r === null || !(r > 0)) return { nextState: state, logs: ['ISOLINK: Type a positive radius.'] };
    return switchResult(doc, link, 'cylinder', r);
  }

  if (state.mode === 'ADD' || state.mode === 'REMOVE') {
    if (up && up !== 'APPLY' && up !== 'DONE') {
      return { nextState: state, logs: ['ISOLINK: Click objects on the canvas, then press Enter (or Apply).'] };
    }
    const ids = state.entityIds ?? [];
    if (ids.length === 0) return manageResult(doc, link, ['ISOLINK: Nothing chosen — the originals are unchanged.']);
    const res = state.mode === 'ADD' ? addIsoLinkSources(doc, link.id, ids) : removeIsoLinkSources(doc, link.id, ids);
    const refusedLog = res.refused.length ? [`ISOLINK: Not ${state.mode === 'ADD' ? 'added' : 'removed'}: ${res.refused.join('; ')}.`] : [];
    if (res.changed === 0) return manageResult(doc, link, refusedLog.length ? refusedLog : ['ISOLINK: Nothing changed.']);
    const next = getIsoLink(res.doc, link.id)!;
    const verb = state.mode === 'ADD' ? 'Added' : 'Removed';
    return {
      nextState: null,
      docPatch: (d) => (d === doc ? res.doc : (state.mode === 'ADD' ? addIsoLinkSources(d, link.id, ids) : removeIsoLinkSources(d, link.id, ids)).doc),
      pushUndo: true,
      undoLabel: state.mode === 'ADD' ? 'Add iso originals' : 'Remove iso originals',
      selection: new Set(isoLinkMemberIds(res.doc, link.id)),
      logs: [...refusedLog, `ISOLINK: ${verb} ${plural(res.changed, 'original')} — the view now follows ${plural(next.sourceIds.length, 'original')}.`],
    };
  }
  return null;
}

function switchResult(doc: CadDocument, link: IsoLinkDef, mode: Projection2DMode, radius: number | undefined): CommandActionResult {
  const nextDoc = setIsoLinkProjection(doc, link.id, mode, radius);
  return {
    nextState: null,
    docPatch: (d) => (d === doc ? nextDoc : setIsoLinkProjection(d, link.id, mode, radius)),
    pushUndo: true,
    undoLabel: 'Switch iso projection',
    selection: new Set(isoLinkMemberIds(nextDoc, link.id)),
    logs: [`ISOLINK: The linked view is now ${ISOLINK_MODE_LABEL[mode]} — it stays linked and in place.`],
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
