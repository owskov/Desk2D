import { activePaperLayout, paperPatch, paperSpaceView } from '@core/paperSpaceView';
import { applyEntityGripMove, entityMatchesBox, getEntityGrips, pickBestEntity, type EntityGrip } from '@core/entityOps';
import { isEntityLocked, isEntityVisible } from '@core/colors';
import type { BBox } from '@geom/index';
import { isMutantActive } from '@core/testHooks';
import type { BlockDefinition, CadDocument, CadEntity } from '@core/types';
import { isSurfaceFinish } from '@core/surfaceFinish';
import type { Point2D } from '@geom/index';
import { pickPaperBlockAt } from './blockXrefCommands';
import {
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  type ActiveCommandState,
  type CommandActionResult,
} from './commandRunner';

/**
 * papirrum-skriv: the commands that work directly on a layout sheet. They run on the sheet view (`paperSpaceView`), so
 * their points, objects and heights are paper millimetres, and their changes are written back to that sheet only.
 * Every other command that changes geometry keeps the Paper Space refusal with its one-click way to the Model tab.
 */
export const PAPER_EDIT_COMMANDS: ReadonlySet<string> = new Set([
  // Trin 1: select, erase and list the objects of a sheet.
  'ERASE',
  // Trin 2: write and draw on the sheet (TEXT is 3.5 mm high there; MTEXT and INSERT place through their dialogs).
  'LINE', 'PLINE', 'RECTANG', 'CIRCLE', 'TEXT', 'REVCLOUD', 'PLACEBLOCK', 'PLACEENTS', 'MTEXT', 'INSERT',
  // Trin 3: move, copy and turn the objects of a sheet.
  'MOVE', 'COPY', 'ROTATE',
]);

/** The command `name` (as resolved by the Command Line) runs on the active sheet in `doc`. */
export function runsOnSheet(doc: CadDocument, name: string | null | undefined): boolean {
  return !!name && doc.activeSpace !== 'model' && !!activePaperLayout(doc) && PAPER_EDIT_COMMANDS.has(name.toUpperCase());
}

/**
 * A copy of `block` can be placed on the active sheet. A surface finish symbol gets its size from the dimension style,
 * which is in drawing units and not in paper millimetres, so it is placed in Model Space only.
 */
export function blockPlacesOnSheet(doc: CadDocument, block: BlockDefinition | undefined): boolean {
  return runsOnSheet(doc, 'PLACEBLOCK') && !isSurfaceFinish(block);
}

/**
 * A result made on the sheet view, for the real drawing: its change is written to the sheet `layoutId` only. Objects
 * erased on a sheet do not go to the OOPS buffer (OOPS brings objects back into Model Space); Ctrl+Z restores them.
 */
export function onSheetResult(res: CommandActionResult, layoutId: string): CommandActionResult {
  if (!res.docPatch && !res.erasedEntities) return res;
  const out: CommandActionResult = { ...res };
  if (res.docPatch) out.docPatch = paperPatch(layoutId, res.docPatch);
  if (res.erasedEntities) {
    delete out.erasedEntities;
    delete out.erasedConstraints;
    delete out.appendErased;
    if (out.logs) out.logs = out.logs.map(sheetEraseLine);
  }
  return out;
}

/** "ERASE: Deleted 2 objects. (Type OOPS to restore.)" said for a sheet, where Ctrl+Z (not OOPS) restores them. */
export function sheetEraseLine(line: string): string {
  const m = /^ERASE: Deleted (\d+) (objects?)\. \(Type OOPS to restore\.\)$/.exec(line);
  return m ? `ERASE: Deleted ${m[1]} ${m[2]} from the sheet. (Ctrl+Z to undo.)` : line;
}

/** `res` (made by command `name` on the sheet view of `doc`), for the real drawing; unchanged when `name` is not a sheet command. */
export function resultInSpace(doc: CadDocument, name: string, res: CommandActionResult): CommandActionResult {
  return runsOnSheet(doc, name) ? onSheetResult(res, doc.activeSpace) : res;
}

function sheetOf(doc: CadDocument, name: string | null | undefined): { view: CadDocument; layoutId: string } | null {
  if (!runsOnSheet(doc, name)) return null;
  // Mutant M14: a sheet command writes into the model instead (Suite 02's paper check must catch it).
  if (typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M14_PAPER_SPACE_ALLOW_DRAW')) return null;
  const view = paperSpaceView(doc);
  return view ? { view, layoutId: doc.activeSpace } : null;
}

/** `startCommand`, on the active sheet for a sheet command (see `PAPER_EDIT_COMMANDS`). */
export function startCommandInSpace(
  name: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  opts?: Parameters<typeof startCommand>[3],
): CommandActionResult {
  const sheet = sheetOf(doc, name);
  if (!sheet) return startCommand(name, doc, selectedIds, opts);
  return onSheetResult(startCommand(name, sheet.view, selectedIds, opts), sheet.layoutId);
}

/** `handleCommandPoint`, on the active sheet for a sheet command. `pt` is then in paper millimetres. */
export function handleCommandPointInSpace(
  state: ActiveCommandState,
  pt: Point2D,
  doc: CadDocument,
  pickTol: number,
  meta?: Parameters<typeof handleCommandPoint>[4],
): CommandActionResult {
  const sheet = sheetOf(doc, state.name);
  if (!sheet) return handleCommandPoint(state, pt, doc, pickTol, meta);
  return onSheetResult(handleCommandPoint(state, pt, sheet.view, pickTol, meta), sheet.layoutId);
}

/** `handleCommandInput`, on the active sheet for a sheet command. */
export function handleCommandInputInSpace(
  state: ActiveCommandState,
  input: string,
  doc: CadDocument,
  ...rest: Parameters<typeof handleCommandInput> extends [unknown, unknown, unknown, ...infer R] ? R : never
): CommandActionResult {
  const sheet = sheetOf(doc, state.name);
  if (!sheet) return handleCommandInput(state, input, doc, ...rest);
  return onSheetResult(handleCommandInput(state, input, sheet.view, ...rest), sheet.layoutId);
}

/** `computeCommandPreview`, on the active sheet for a sheet command (the ghost is then in paper millimetres). */
export function computeCommandPreviewInSpace(
  state: ActiveCommandState | null,
  pt: Point2D | null,
  doc: CadDocument,
  ...rest: Parameters<typeof computeCommandPreview> extends [unknown, unknown, unknown, ...infer R] ? R : never
): ReturnType<typeof computeCommandPreview> {
  const sheet = sheetOf(doc, state?.name);
  return computeCommandPreview(state, pt, sheet ? sheet.view : doc, ...rest);
}

/**
 * The object on the active sheet under `mm` (paper millimetres): a text, line, circle, polyline, cloud … whose outline
 * is within `tol`, else the smallest block whose box holds the point (a click inside a title block picks it).
 */
export function pickPaperEntityAt(doc: CadDocument, mm: Point2D, tol: number): CadEntity | null {
  const view = paperSpaceView(doc);
  if (!view) return null;
  return pickBestEntity(view, mm, tol) ?? pickPaperBlockAt(doc, mm, tol) ?? null;
}

/**
 * The selection after a click on the sheet, as in Model Space: a click adds the object, Shift (or Ctrl) + click adds or
 * removes it, and a click on empty paper clears the selection.
 */
export function paperClickSelection(current: ReadonlySet<string>, hitId: string | null, toggle: boolean): Set<string> {
  if (!hitId) return toggle ? new Set(current) : new Set();
  const next = new Set(current);
  if (toggle && next.has(hitId)) next.delete(hitId);
  else next.add(hitId);
  return next;
}

/**
 * Window (left to right: wholly inside) or crossing (right to left: touched) selection of the sheet's objects in the
 * box `box` (paper mm), as in Model Space. Shift adds to or removes from the current selection.
 */
export function paperBoxSelection(doc: CadDocument, current: ReadonlySet<string>, box: BBox, crossing: boolean, shift: boolean): Set<string> {
  const view = paperSpaceView(doc);
  const matched = new Set<string>(shift ? current : []);
  if (!view) return matched;
  for (const e of view.entities) {
    if (!isEntityVisible(e, view) || !entityMatchesBox(e, box, crossing, view, 0)) continue;
    if (shift && current.has(e.id)) matched.delete(e.id);
    else matched.add(e.id);
  }
  return matched;
}

/** The grips (paper mm) of the selected objects of the active sheet; objects on locked layers have none. */
export function paperGrips(doc: CadDocument, selectedIds: ReadonlySet<string>): EntityGrip[] {
  const view = paperSpaceView(doc);
  if (!view || selectedIds.size === 0) return [];
  const out: EntityGrip[] = [];
  for (const e of view.entities) {
    if (!selectedIds.has(e.id) || !isEntityVisible(e, view) || isEntityLocked(e, view)) continue;
    out.push(...getEntityGrips(e, view));
  }
  return out;
}

/** The change of dragging grip `gripId` of the sheet object `entityId` to `pos` (paper mm), for the sheet only. */
export function sheetGripMove(layoutId: string, entityId: string, gripId: string, pos: Point2D): (doc: CadDocument) => CadDocument {
  return paperPatch(layoutId, (view) => {
    const index = view.entities.findIndex((e) => e.id === entityId);
    if (index === -1 || isEntityLocked(view.entities[index], view)) return view;
    const moved = applyEntityGripMove(view.entities[index], gripId, pos, view);
    if (moved === view.entities[index]) return view;
    const entities = view.entities.slice();
    entities[index] = moved;
    return { ...view, entities };
  });
}

/** The sheet object as it would be with grip `gripId` at `pos`: the ghost shown while the grip is dragged. */
export function paperGripGhost(doc: CadDocument, entityId: string, gripId: string, pos: Point2D): CadEntity | null {
  const view = paperSpaceView(doc);
  const e = view?.entities.find((x) => x.id === entityId);
  return view && e ? applyEntityGripMove(e, gripId, pos, view) : null;
}
