import { historyLine } from './historyMessage';
import type { CadDocument } from './types';

// Layers: put annotation where the drawing already keeps it (gns-lag-blokke-01 RAPPORT §4: lag 0 → målelag).
// Used by the dimension and text commands, SMARTDIM / automatic dimensions and sketch dimensions alike.

/** Hidden layer that keeps the editable source text after STROKEFONT (see annotateDataFlows.ts). */
const STROKEFONT_SOURCE_LAYER_NAME = 'STROKEFONT-SOURCE';

const DIM_LAYER_NAMES = ['DIMENSIONS', 'DIMENSION', 'DIMS', 'DIM', 'MAAL', 'MÅL', 'MAALSAETNING', 'MÅLSÆTNING', 'ANNO', 'ANNOTATION'];
const TEXT_LAYER_NAMES = ['TEXT', 'TEKST', 'TXT', 'NOTES', 'NOTER', 'ANNO', 'ANNOTATION'];

/**
 * Pick the layer an annotation should go on: the layer most existing objects of the same kind use,
 * else a conventionally named layer, else the current layer.
 */
export function annotationLayerFor(doc: CadDocument, kind: 'dim' | 'text'): string {
  // Never auto-pick a layer the new object would be invisible or uneditable on (e.g. the hidden
  // STROKEFONT-SOURCE copy layer, which can become the most used text layer).
  const layerOk = (name: string) => {
    const l = doc.layers.find((x) => x.name === name);
    return Boolean(l) && !l!.locked && !l!.frozen && l!.visible !== false && name !== STROKEFONT_SOURCE_LAYER_NAME;
  };
  const types = kind === 'dim' ? new Set(['dimension', 'tolerance']) : new Set(['text', 'mtext', 'table']);
  const counts = new Map<string, number>();
  for (const e of doc.entities) {
    if (types.has(e.type) && e.layer !== '0') counts.set(e.layer, (counts.get(e.layer) ?? 0) + 1);
  }
  const best = [...counts.entries()].filter(([name]) => layerOk(name)).sort((a, b) => b[1] - a[1])[0];
  if (best) return best[0];
  const names = kind === 'dim' ? DIM_LAYER_NAMES : TEXT_LAYER_NAMES;
  for (const n of names) {
    const hit = doc.layers.find((l) => l.name.toUpperCase() === n);
    if (hit && layerOk(hit.name)) return hit.name;
  }
  if (doc.currentLayer && layerOk(doc.currentLayer)) return doc.currentLayer;
  if (layerOk('0')) return '0';
  // Last resort: any visible, editable layer, so the placed object never disappears on placement.
  return doc.layers.find((l) => layerOk(l.name))?.name ?? '0';
}

/** The history line when a new dimension or leader does not go on the current layer. */
export const DIM_LAYER_NOTE = '{cmd}: Placed on layer "{layer}", where this drawing keeps its dimensions (current layer: "{current}").';

/** `DIM_LAYER_NOTE` for new dimensions of `cmd` on `layer`, or nothing when that is the current layer. */
export function dimLayerNote(doc: CadDocument, cmd: string, layer: string): string[] {
  return layer.toLowerCase() === doc.currentLayer.toLowerCase()
    ? [] : [historyLine(DIM_LAYER_NOTE, { cmd, layer, current: doc.currentLayer })];
}
