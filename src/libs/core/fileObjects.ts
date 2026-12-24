import { applyFileGroups, hasGroupReadLoss, type FileGroup } from './drawingGroups';
import { layerStateFromRecord, parseLayerStateXrecord } from './layerStateRecords';
import type { OpenReplacements } from './openReplacements';
import type { CadDocument, CadEntity, LinetypeName } from './types';

// grupper-lagtilstande-gem-01: groups and layer states from the objects of a DXF or DWG file, read the same way for
// both formats. Handles are upper-case hex without leading zeros.

export interface FileObjects {
  /** DICTIONARY handle → its entries (name, handle), in file order. */
  dicts: ReadonlyMap<string, ReadonlyArray<readonly [string, string]>>;
  /** GROUP handle → its data. */
  groups: ReadonlyMap<string, { description: string; unnamed: boolean; selectable: boolean; handles: readonly string[] }>;
  /** XRECORD handle → its data pairs. */
  xrecords: ReadonlyMap<string, ReadonlyArray<{ code: number; value: string | number }>>;
  /** Drawing objects (model space and sheets) by the handle they had in the file. */
  byHandle: ReadonlyMap<string, readonly CadEntity[]>;
  /** Layer name of a LAYER handle. */
  layerName: (handle: string) => string | undefined;
  /** Desk2D linetype of an LTYPE handle. */
  linetype: (handle: string) => Exclude<LinetypeName, 'BYLAYER'> | undefined;
  /** Gets `groups` when a group could not be kept as it was. */
  replaced?: OpenReplacements;
}

/** The handle the first dictionary entry named `key` (any dictionary, any case) points to. */
function dictionaryEntry(dicts: FileObjects['dicts'], key: string): string | undefined {
  for (const entries of dicts.values()) {
    const hit = entries.find(([name]) => name.toUpperCase() === key);
    if (hit) return hit[1];
  }
  return undefined;
}

/** Give the drawing the groups (ACAD_GROUP) and layer states (ACAD_LAYERSTATES) of the file. */
export function applyFileObjects(doc: CadDocument, o: FileObjects): void {
  if (o.groups.size) {
    const groupDict = dictionaryEntry(o.dicts, 'ACAD_GROUP');
    const order: FileGroup[] = [];
    const seen = new Set<string>();
    for (const [name, h] of groupDict ? o.dicts.get(groupDict) ?? [] : []) {
      const g = o.groups.get(h);
      if (!g || seen.has(h)) continue;
      seen.add(h);
      order.push({ name, ...g });
    }
    // A GROUP no dictionary names is kept as an unnamed group.
    let anon = 0;
    for (const [h, g] of o.groups) if (!seen.has(h)) order.push({ name: '*A' + ++anon, ...g, unnamed: true });
    const loss = applyFileGroups(doc, order, o.byHandle);
    if (o.replaced && hasGroupReadLoss(loss)) o.replaced.groups = loss;
  }
  const statesDict = dictionaryEntry(o.dicts, 'ACAD_LAYERSTATES');
  if (!statesDict) return;
  const byName = new Map(doc.layers.map((l) => [l.name.toUpperCase(), l]));
  const states = (o.dicts.get(statesDict) ?? []).flatMap(([name, h]) => {
    const data = o.xrecords.get(h);
    const rec = data ? parseLayerStateXrecord(data) : null;
    const state = rec ? layerStateFromRecord(name, rec, (lh) => byName.get((o.layerName(lh) ?? '').toUpperCase()), o.linetype) : null;
    return state ? [state] : [];
  });
  if (states.length) doc.layerStates = [...(doc.layerStates ?? []), ...states];
}
