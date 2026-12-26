import { historyLine } from './historyMessage';
import type { CadDocument, CadEntity } from './types';

// Layers: put annotation where the drawing already keeps it (gns-lag-blokke-01 RAPPORT §4: lag 0 → målelag).
// Used by the dimension and text commands, SMARTDIM / automatic dimensions and sketch dimensions alike.
//
// maal-paa-valgt-lag-01: a layer the user chose for dimensions wins. The choice is in Dimension Styles
// (`settings.dimLayer`, the file's DIMLAYER): Automatic (missing), Current layer ('.') or a named layer.
// Automatic uses the current layer when it can only be meant for dimensions: it is empty, holds only annotation, or
// its name says dimensions. Only on layer 0 or a layer with drawing geometry does the drawing's dimension layer help.

/** Hidden layer that keeps the editable source text after STROKEFONT (see annotateDataFlows.ts). */
const STROKEFONT_SOURCE_LAYER_NAME = 'STROKEFONT-SOURCE';

const DIM_LAYER_NAMES = ['DIMENSIONS', 'DIMENSION', 'DIMS', 'DIM', 'MAAL', 'MÅL', 'MAALSAETNING', 'MÅLSÆTNING', 'ANNO', 'ANNOTATION'];
const TEXT_LAYER_NAMES = ['TEXT', 'TEKST', 'TXT', 'NOTES', 'NOTER', 'ANNO', 'ANNOTATION'];

/** A layer name that says dimensions, in the app's languages (DIM…, MAAL10, MÅL, BEMASSUNG, COTAS, QUOTE, WYMIARY…). */
const DIM_NAME_HINT = /DIM|MAAL|MÅL|MÅTT|MASS|MAß|COTA|COTE|QUOT|MAAT|WYMIAR|OLCU|ÖLÇÜ|ANNO|标注|尺寸/i;
/** Empty layers with another job: an empty current CENTER or DEFPOINTS layer is not a choice for dimensions. */
const OTHER_PURPOSE_LAYERS = new Set(['0', 'DEFPOINTS', 'CENTER', 'HIDDEN', 'HATCH', STROKEFONT_SOURCE_LAYER_NAME]);
/** Objects a dimension layer may already hold. */
const ANNOTATION_TYPES = new Set<CadEntity['type']>(['dimension', 'tolerance', 'leader', 'text', 'mtext', 'arctext', 'table']);

/** `settings.dimLayer` value for "Current layer", as DIMLAYER writes it. */
export const DIM_LAYER_CURRENT = '.';

function layerOk(doc: CadDocument, name: string): boolean {
  const l = doc.layers.find((x) => x.name === name);
  return Boolean(l) && !l!.locked && !l!.frozen && l!.visible !== false && name !== STROKEFONT_SOURCE_LAYER_NAME;
}

/**
 * Pick the layer an annotation should go on: the layer most existing objects of the same kind use,
 * else a conventionally named layer, else the current layer.
 */
function drawingAnnotationLayer(doc: CadDocument, kind: 'dim' | 'text'): string {
  // Never auto-pick a layer the new object would be invisible or uneditable on (e.g. the hidden
  // STROKEFONT-SOURCE copy layer, which can become the most used text layer).
  const ok = (name: string) => layerOk(doc, name);
  const types = kind === 'dim' ? new Set(['dimension', 'tolerance']) : new Set(['text', 'mtext', 'table']);
  const counts = new Map<string, number>();
  for (const e of doc.entities) {
    if (types.has(e.type) && e.layer !== '0') counts.set(e.layer, (counts.get(e.layer) ?? 0) + 1);
  }
  const best = [...counts.entries()].filter(([name]) => ok(name)).sort((a, b) => b[1] - a[1])[0];
  if (best) return best[0];
  const names = kind === 'dim' ? DIM_LAYER_NAMES : TEXT_LAYER_NAMES;
  for (const n of names) {
    const hit = doc.layers.find((l) => l.name.toUpperCase() === n);
    if (hit && ok(hit.name)) return hit.name;
  }
  if (doc.currentLayer && ok(doc.currentLayer)) return doc.currentLayer;
  if (ok('0')) return '0';
  // Last resort: any visible, editable layer, so the placed object never disappears on placement.
  return doc.layers.find((l) => ok(l.name))?.name ?? '0';
}

/** The current layer can only be meant for dimensions: it is empty, holds only annotation, or is named for them. */
function currentLayerIsForDimensions(doc: CadDocument): boolean {
  const name = doc.currentLayer;
  if (!name || OTHER_PURPOSE_LAYERS.has(name.toUpperCase())) return false;
  if (DIM_NAME_HINT.test(name)) return true;
  const onLayer = (list: readonly CadEntity[] | undefined) => (list ?? []).every((e) => e.layer !== name || ANNOTATION_TYPES.has(e.type));
  return onLayer(doc.entities) && doc.layouts.every((l) => onLayer(l.paperEntities));
}

/** Why new dimensions go on a layer: the current layer, the layer chosen in Dimension Styles, or the drawing's own. */
export interface DimLayerPick {
  layer: string;
  why: 'current' | 'chosen' | 'drawing';
  /** The chosen layer when it cannot be used (missing, hidden, frozen or locked). */
  unusableChoice?: string;
}

/** The layer for a new dimension or leader, and why (maal-paa-valgt-lag-01). */
export function pickDimLayer(doc: CadDocument): DimLayerPick {
  const choice = doc.settings.dimLayer?.trim();
  const current = doc.currentLayer;
  if (choice && choice !== DIM_LAYER_CURRENT) {
    const hit = doc.layers.find((l) => l.name.toLowerCase() === choice.toLowerCase());
    if (hit && layerOk(doc, hit.name)) return { layer: hit.name, why: hit.name === current ? 'current' : 'chosen' };
    return { ...automaticDimLayer(doc), unusableChoice: hit?.name ?? choice };
  }
  if (choice === DIM_LAYER_CURRENT && current && layerOk(doc, current)) return { layer: current, why: 'current' };
  return automaticDimLayer(doc);
}

function automaticDimLayer(doc: CadDocument): DimLayerPick {
  const current = doc.currentLayer;
  if (current && layerOk(doc, current) && currentLayerIsForDimensions(doc)) return { layer: current, why: 'current' };
  const layer = drawingAnnotationLayer(doc, 'dim');
  return { layer, why: layer === current ? 'current' : 'drawing' };
}

/**
 * The layer a new annotation goes on. Dimensions follow `pickDimLayer`; text goes where the drawing keeps its text,
 * else a text layer by name, else the current layer.
 */
export function annotationLayerFor(doc: CadDocument, kind: 'dim' | 'text'): string {
  return kind === 'dim' ? pickDimLayer(doc).layer : drawingAnnotationLayer(doc, 'text');
}

/** The history line when a new dimension or leader does not go on the current layer. */
export const DIM_LAYER_NOTE = '{cmd}: Placed on layer "{layer}", where this drawing keeps its dimensions (current layer: "{current}").';
/** The same when the layer was chosen for dimensions in Dimension Styles. */
export const DIM_LAYER_CHOSEN_NOTE = '{cmd}: Placed on layer "{layer}", chosen for new dimensions in Dim Styles (current layer: "{current}").';
/** The layer chosen in Dimension Styles cannot take the dimension. */
export const DIM_LAYER_UNUSABLE_NOTE = '{cmd}: The layer "{chosen}" chosen for new dimensions is missing, hidden, frozen or locked. Placed on layer "{layer}" (current layer: "{current}").';

/** The history line for new dimensions of `cmd` on `layer`, or nothing when that is the current layer as expected. */
export function dimLayerNote(doc: CadDocument, cmd: string, layer: string): string[] {
  const pick = pickDimLayer(doc);
  const current = doc.currentLayer;
  if (pick.unusableChoice && pick.layer === layer) {
    return [historyLine(DIM_LAYER_UNUSABLE_NOTE, { cmd, chosen: pick.unusableChoice, layer, current })];
  }
  if (layer.toLowerCase() === current.toLowerCase()) return [];
  const template = pick.why === 'chosen' && pick.layer === layer ? DIM_LAYER_CHOSEN_NOTE : DIM_LAYER_NOTE;
  return [historyLine(template, { cmd, layer, current })];
}

/** Result banner for new dimensions that do not go on the current layer, with a one-click move (App.tsx). */
export interface DimLayerOutcome {
  cmd: string;
  summary: string;
  tone: 'info' | 'warn';
  dimLayerMove?: { layer: string };
}

/** `dimLayerNote` as a result banner, or nothing when the dimension goes on the current layer. */
export function dimLayerOutcome(doc: CadDocument, cmd: string, layer: string): DimLayerOutcome | undefined {
  const [line] = dimLayerNote(doc, cmd, layer);
  if (!line) return undefined;
  const elsewhere = layer.toLowerCase() !== doc.currentLayer.toLowerCase();
  return {
    cmd,
    summary: line,
    tone: pickDimLayer(doc).unusableChoice ? 'warn' : 'info',
    ...(elsewhere ? { dimLayerMove: { layer } } : {}),
  };
}

/**
 * True when the result bar should show this dimension layer outcome. A warning always shows. The plain note shows the
 * first time a drawing puts new dimensions on a layer other than the current one, and again when the current layer or
 * the target layer changes, so drawing dimension after dimension does not cover the canvas each time. The history keeps
 * the note every time. Refresh a visible notice so its actions target the newest dimension.
 * `shown` holds the pairs already shown for this drawing and is updated.
 */
export function shouldShowDimLayerOutcome(shown: Set<string>, currentLayer: string, outcome: DimLayerOutcome, noticeVisible = false): boolean {
  if (outcome.tone === 'warn' || !outcome.dimLayerMove) return true;
  const key = `${currentLayer.toLowerCase()}\u0000${outcome.dimLayerMove.layer.toLowerCase()}`;
  if (shown.has(key)) return noticeVisible;
  shown.add(key);
  return true;
}

/** History lines of the one-click move in the banner. */
export const DIM_LAYER_MOVED_ONE = '{cmd}: Moved 1 dimension to the current layer "{layer}".';
export const DIM_LAYER_MOVED = '{cmd}: Moved {count} dimensions to the current layer "{layer}".';
export const DIM_LAYER_MOVE_REFUSED = '{cmd}: The current layer "{layer}" is hidden, frozen or locked. Nothing was moved.';

const DIM_OBJECT_TYPES = new Set<CadEntity['type']>(['dimension', 'tolerance', 'leader']);

/** Ids of the dimensions and leaders on `layer` that `after` has and `before` had not, in model space and sheets. */
export function newDimensionIdsOnLayer(before: CadDocument, after: CadDocument, layer: string): string[] {
  const old = new Set<string>();
  for (const e of before.entities) old.add(e.id);
  for (const l of before.layouts) for (const e of l.paperEntities ?? []) old.add(e.id);
  const out: string[] = [];
  const scan = (list: readonly CadEntity[] | undefined) => {
    for (const e of list ?? []) if (DIM_OBJECT_TYPES.has(e.type) && e.layer === layer && !old.has(e.id)) out.push(e.id);
  };
  scan(after.entities);
  for (const l of after.layouts) scan(l.paperEntities);
  return out;
}

/** Move the objects `ids` to `layer` (model space and sheets), or null when that layer cannot take them. */
export function moveToLayer(doc: CadDocument, ids: ReadonlySet<string>, layer: string): { doc: CadDocument; moved: number } | null {
  if (!layerOk(doc, layer)) return null;
  let moved = 0;
  const map = (list: CadEntity[]) => list.map((e) => {
    if (!ids.has(e.id) || e.layer === layer) return e;
    moved++;
    return { ...e, layer };
  });
  const entities = map(doc.entities);
  const layouts = doc.layouts.map((l) => (l.paperEntities?.some((e) => ids.has(e.id)) ? { ...l, paperEntities: map(l.paperEntities) } : l));
  return { doc: { ...doc, entities, layouts }, moved };
}
