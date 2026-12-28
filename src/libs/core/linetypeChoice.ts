import { getLayer, isEntityLocked, LINETYPE_DASHES, resolveEntityLinetype } from './colors';
import { currentLinetypeOf, getEntityMetrics } from './entityOps';
import { entityLinetypeDashes, linetypeBase, linetypeBaseIn } from './linetypePatterns';
import { entityLinetypeFactor, linetypeUnitLength, MODEL_LINETYPE_SPACE } from './linetypeScale';
import { mapSpaceEntities, spaceEntities } from './spaceEntities';
import type { CadDocument, CadEntity, DrawingSettings, LinetypeName } from './types';

/**
 * The Linetype choice on the Home Ribbon (stregtype-indgang-01): one place to make a line dashed. With objects
 * selected it changes them; with nothing selected it sets the linetype of the next objects (`currentLinetype`).
 */

/** Order in the list: the usual choice first, then the everyday linetypes, then the rest. */
export const LINETYPE_CHOICES: readonly LinetypeName[] = [
  'BYLAYER',
  'CONTINUOUS',
  'DASHED',
  'DOT',
  'HIDDEN',
  'CENTER',
  'DASHDOT',
  'PHANTOM',
  'DASHED2',
  'CENTER2',
  'BORDER',
  'DIVIDE',
];

/** English name a person uses; the UI translates it with the `linetype` context. */
const LABELS: Record<LinetypeName, string> = {
  BYLAYER: 'ByLayer',
  CONTINUOUS: 'Solid',
  DASHED: 'Dashed',
  DASHED2: 'Dashed, short',
  DOT: 'Dotted',
  HIDDEN: 'Hidden edge',
  CENTER: 'Centerline',
  CENTER2: 'Centerline, short',
  DASHDOT: 'Dash-dot',
  PHANTOM: 'Dash-dot-dot',
  BORDER: 'Border',
  DIVIDE: 'Divide',
};

export function linetypeLabel(lt: LinetypeName): string {
  return LABELS[lt] ?? lt;
}

/**
 * The file's own linetype name to show for an object or layer (`DASHED_X`, `FENCELINE1`), when it still is this
 * linetype; undefined for the built-in names, which show their translated name. Nothing is written back.
 */
export function linetypeOwnName(lt: LinetypeName, linetypeName: string | undefined, settings?: DrawingSettings): string | undefined {
  if (!linetypeName || linetypeName === lt || lt === 'BYLAYER') return undefined;
  return (settings ? linetypeBaseIn(settings, linetypeName) : linetypeBase(linetypeName)) === lt ? linetypeName : undefined;
}

/** Built-in linetype or ByLayer; anything else (a file name) is read as its built-in base. */
export function asLinetypeChoice(value: string): LinetypeName {
  if (value === 'BYLAYER') return 'BYLAYER';
  if (Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, value)) return value as LinetypeName;
  const base = linetypeBase(value);
  return base === 'BYLAYER' || (base as string) === 'BYBLOCK' ? 'CONTINUOUS' : base;
}

export interface LinetypeChoiceState {
  /** `selection`: the choice changes the selected objects; `next`: it sets the linetype of the next objects. */
  target: 'selection' | 'next';
  /** Selected objects the choice can change (not on a locked layer). */
  count: number;
  /** Selected objects on locked layers: they are left as they are. */
  locked: number;
  /** Linetype the selected objects share, or that the next objects get; `VARIES` when the selection differs. */
  value: LinetypeName | 'VARIES';
}

function selectedInSpace(doc: CadDocument, selectedIds: ReadonlySet<string>): CadEntity[] {
  if (selectedIds.size === 0) return [];
  return spaceEntities(doc).filter((e) => selectedIds.has(e.id));
}

export function linetypeChoiceState(doc: CadDocument, selectedIds: ReadonlySet<string>): LinetypeChoiceState {
  const selected = selectedInSpace(doc, selectedIds);
  if (selected.length === 0) return { target: 'next', count: 0, locked: 0, value: currentLinetypeOf(doc.settings) };
  const open = selected.filter((e) => !isEntityLocked(e, doc));
  const shown = open.length > 0 ? open : selected;
  const first = asLinetypeChoice(shown[0].linetype);
  const value = shown.every((e) => asLinetypeChoice(e.linetype) === first) ? first : 'VARIES';
  return { target: 'selection', count: open.length, locked: selected.length - open.length, value };
}

/** The drawing with `lt` on every selected object that is not on a locked layer, and the ids that changed. */
export function applyLinetypeToSelection(
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  lt: LinetypeName,
): { doc: CadDocument; changedIds: string[] } {
  const changedIds: string[] = [];
  const next = mapSpaceEntities(doc, (e) => {
    if (!selectedIds.has(e.id) || isEntityLocked(e, doc)) return e;
    if (e.linetype === lt && e.linetypeName === undefined) return e;
    changedIds.push(e.id);
    // An explicit choice replaces the file pattern even if it has the same built-in base.
    const { linetypeName: _fileName, ...rest } = e;
    return { ...rest, linetype: lt } as CadEntity;
  });
  return { doc: changedIds.length > 0 ? next : doc, changedIds };
}

/** The drawing's linetype for new objects: `BYLAYER` clears it (the usual choice). */
export function withCurrentLinetype(doc: CadDocument, lt: LinetypeName): CadDocument {
  const { currentLinetype: _old, ...rest } = doc.settings;
  return { ...doc, settings: lt === 'BYLAYER' ? rest : { ...rest, currentLinetype: lt } };
}

/** Fewer screen pixels per pattern repeat than this and the canvas draws a full line (`MIN_SCREEN_DASH_PERIOD_PX`). */
const MIN_PATTERN_PX = 4;

/**
 * Why a dashed object would look like a full line on screen: `short` when the object is shorter than the first dash,
 * `fine` when one repeat of the pattern is too small to show at this zoom (`pxPerUnit`). Null when the pattern shows.
 * Model space only, as drawn on screen; the scale is never changed here.
 */
export function linetypeLooksSolid(doc: CadDocument, entity: CadEntity, pxPerUnit: number): 'short' | 'fine' | null {
  const lt = resolveEntityLinetype(entity, doc);
  const dashes = entityLinetypeDashes(entity, doc, lt, getLayer(doc, entity.layer));
  if (dashes.length === 0) return null;
  const unit = linetypeUnitLength(doc, MODEL_LINETYPE_SPACE) * entityLinetypeFactor(entity, doc.settings);
  if (!(unit > 0)) return null;
  // Short first: zooming in does not make a line shorter than one dash show its pattern.
  const length = getEntityMetrics(entity, doc).length;
  if (length !== undefined && Number.isFinite(length) && length > 0 && length <= dashes[0] * unit) return 'short';
  const period = dashes.reduce((a, b) => a + b, 0) * unit;
  if (Number.isFinite(pxPerUnit) && pxPerUnit > 0 && period * pxPerUnit < MIN_PATTERN_PX) return 'fine';
  return null;
}

/** The first reason among `ids` that the new linetype would look like a full line (`short` wins: zooming does not help). */
export function linetypeSolidReason(doc: CadDocument, ids: readonly string[], pxPerUnit: number): 'short' | 'fine' | null {
  if (doc.activeSpace !== 'model' || ids.length === 0) return null;
  const wanted = new Set(ids);
  let reason: 'short' | 'fine' | null = null;
  for (const e of doc.entities) {
    if (!wanted.has(e.id)) continue;
    const r = linetypeLooksSolid(doc, e, pxPerUnit);
    if (r === 'short') return 'short';
    if (r === 'fine') reason = 'fine';
  }
  return reason;
}
