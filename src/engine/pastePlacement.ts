/**
 * Paste on the cursor (indsaet-med-punkt-01, AGENTS.md §7.2).
 *
 * Ctrl+V, right-click Paste and a typed PASTECLIP put Desk2D's own copy on the cursor as a light ghost with full
 * OSNAP (the canvas snaps the cursor before it reaches the command). A click or a typed x,y places the copy's base
 * point there: the lower-left corner of what was copied, already in this drawing's units. Esc leaves the drawing
 * as it was. The host (App) keeps the copied objects and pastes them as before, with layers, blocks, styles and
 * associative links, in one Undo step; this module only decides where.
 *
 * Scripts and AI are unchanged: PASTECLIP there still asks the host, which has no copy to place.
 */
import { isBBoxValid, Point2D } from '@geom/index';
import { BlockDefinition, CadDocument, CadEntity, entityBBox, makeBaseProps, parseCadInput, PolylineEntity, translateEntity } from '@core/index';
import { historyLine } from '@core/historyMessage';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';

export const PASTE_PLACE_CMD = 'PASTECLIP';

/** Up to this many objects the ghost shows every object. */
export const PASTE_GHOST_ALL_LIMIT = 400;
/** Above it, the ghost shows the frame and this many of the largest objects (chosen once, not per mouse move). */
export const PASTE_GHOST_SAMPLE = 250;

/** PASTEORIG in the drawing the objects were copied from: the copy would cover the originals exactly. */
export const PASTEORIG_SAME_DRAWING = 'PASTEORIG: The copy is from this drawing and would land exactly on the originals. Press Ctrl+V and click where it goes.';

/** Option chip: paste at the coordinates the objects were copied from (as PASTEORIG). Only from another drawing. */
export const PASTE_ORIGINAL_OPTION = { label: 'Original position', keyword: 'O' } as const;

/** What the host passes in: the copied objects as they will be pasted (already in this drawing's units). */
export interface PastePlacementInput {
  entities: readonly CadEntity[];
  /** Blocks that come with the copy; the drawing's own blocks of the same name win, as at paste. */
  blocks: Readonly<Record<string, BlockDefinition>>;
  /** Unit conversion line (e.g. "PASTE: Scaled 10: centimeters to millimeters."), shown on the canvas while placing. */
  unitNotice?: string | null;
  /** The copy came from another drawing: offer "Original position" (O). */
  offerOriginal: boolean;
}

function pastePrompt(count: number): string {
  // "object" / "{v0} copied objects" are prompt words; the instruction is prompt.place.clickPlaceOsnap (13 languages).
  return `${PASTE_PLACE_CMD}: Click to place the ${count === 1 ? 'copied object' : `${count} copied objects`} (OSNAP on), or type x,y. Esc cancels:`;
}

function frameOf(box: { minX: number; minY: number; maxX: number; maxY: number }, doc: CadDocument): PolylineEntity {
  return {
    ...makeBaseProps(doc),
    type: 'polyline',
    closed: true,
    vertices: [
      { x: box.minX, y: box.minY }, { x: box.maxX, y: box.minY },
      { x: box.maxX, y: box.maxY }, { x: box.minX, y: box.maxY },
    ],
  } as PolylineEntity;
}

/**
 * The placement state, or null when there is nothing with a size to place. Everything heavy happens here, once:
 * the extents (for the base point and the frame) and the choice of ghost objects. A mouse move only moves them.
 */
export function createPastePlacementState(input: PastePlacementInput, doc: CadDocument): ActiveCommandState | null {
  const boxDoc: CadDocument = { ...doc, blocks: { ...input.blocks, ...doc.blocks } };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const sized: Array<{ e: CadEntity; size: number; box: { minX: number; minY: number; maxX: number; maxY: number } }> = [];
  for (const e of input.entities) {
    const b = entityBBox(e, boxDoc, 0, true);
    if (!isBBoxValid(b) || ![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) continue;
    minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
    sized.push({ e, size: Math.hypot(b.maxX - b.minX, b.maxY - b.minY), box: b });
  }
  if (!sized.length) return null;
  const all = sized.length <= PASTE_GHOST_ALL_LIMIT;
  const shown = all ? sized : [...sized].sort((a, b) => b.size - a.size).slice(0, PASTE_GHOST_SAMPLE);
  // A block that is not in this drawing yet cannot be drawn by the ghost: show its outline instead.
  const ghost = shown.map(({ e, box }) => (e.type === 'insert' && !doc.blocks[e.blockName] ? frameOf(box, doc) : e));
  return {
    name: PASTE_PLACE_CMD,
    step: 0,
    mode: 'PLACE',
    points: [],
    pendingEntities: ghost,
    placeAnchor: { x: minX, y: minY },
    // Width and height of the copy, for the frame; whether the ghost shows every object (1) or a sample (0).
    numbers: [maxX - minX, maxY - minY, all ? 1 : 0],
    prompt: pastePrompt(input.entities.length),
    options: input.offerOriginal ? [{ ...PASTE_ORIGINAL_OPTION }] : [],
    ...(input.unitNotice ? { notice: input.unitNotice } : {}),
  };
}

/** Where the host should paste: the move from the copied base point to the picked point. */
export interface PastePlacement {
  dx: number;
  dy: number;
  /** "Original position": the copied coordinates, no move. */
  original?: boolean;
}

export function handlePastePlacePoint(state: ActiveCommandState, worldPt: Point2D): CommandActionResult {
  const anchor = state.placeAnchor ?? { x: 0, y: 0 };
  return { nextState: null, exportAction: 'pasteClipAt', pastePlacement: { dx: worldPt.x - anchor.x, dy: worldPt.y - anchor.y } };
}

export function handlePastePlaceInput(state: ActiveCommandState, rawInput: string, doc: CadDocument, cursorWorld: Point2D | null): CommandActionResult {
  const trimmed = rawInput.trim();
  const upper = trimmed.toUpperCase();
  if (!trimmed || upper === 'CANCEL') return { nextState: null, logs: [historyLine('{label}: Cancelled — nothing was placed.', { label: PASTE_PLACE_CMD })] };
  if ((upper === 'O' || upper === 'ORIGINAL') && state.options?.some((o) => o.keyword === 'O')) {
    return { nextState: null, exportAction: 'pasteClipAt', pastePlacement: { dx: 0, dy: 0, original: true } };
  }
  const parsed = parseCadInput(trimmed, null, cursorWorld, doc.ucs);
  if (parsed.kind === 'point') return handlePastePlacePoint(state, parsed.point);
  return { nextState: state, logs: [historyLine('{label}: Click on the canvas or type x,y. Esc cancels.', { label: PASTE_PLACE_CMD })] };
}

/** The ghost at the cursor: the chosen objects moved (no copies kept, no ids made) and a dashed frame of the copy. */
export function computePastePlacePreview(state: ActiveCommandState, cursor: Point2D): CommandPreview {
  const anchor = state.placeAnchor ?? { x: 0, y: 0 };
  const dx = cursor.x - anchor.x;
  const dy = cursor.y - anchor.y;
  const entities = (state.pendingEntities ?? []).map((e) => translateEntity(e, dx, dy));
  const [w = 0, h = 0] = state.numbers ?? [];
  const rubberBands: CommandPreview['rubberBands'] = [];
  if (w > 0 || h > 0) {
    const a = { x: cursor.x, y: cursor.y };
    const b = { x: cursor.x + w, y: cursor.y };
    const c = { x: cursor.x + w, y: cursor.y + h };
    const d = { x: cursor.x, y: cursor.y + h };
    for (const [p1, p2] of [[a, b], [b, c], [c, d], [d, a]] as const) rubberBands.push({ p1, p2, dashed: true });
  }
  return { entities, rubberBands };
}
