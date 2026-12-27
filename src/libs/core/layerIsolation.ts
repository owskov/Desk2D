import { sameTableName, tableNameKey } from './tableNames';
import { type CadDocument, type Layer, type LayerIsolationSnapshot } from './types';
import { restoreXrefLayerSnapshot, setAllXrefLayers, setXrefLayerProps, xrefLayerSnapshot } from './xrefLayerTable';

/** Keep the first snapshot across repeated isolations. The same qualified names as the layer
 * list let rename, merge and bind update both host layers and effective Xref settings. */
export function isolateLayerDoc(doc: CadDocument, targetLayerName: string): CadDocument {
  const target = doc.layers.find(l => tableNameKey(l.name) === tableNameKey(targetLayerName))?.name ?? targetLayerName;
  const snapshot = doc.layerIsolation ?? {
    layers: [...doc.layers, ...xrefLayerSnapshot(doc)],
    previousCurrentLayer: doc.currentLayer,
  };
  return setAllXrefLayers({
    ...doc,
    currentLayer: target,
    layers: doc.layers.map(l => l.name === target ? { ...l, visible: true, frozen: false } : { ...l, visible: false }),
    layerIsolation: { ...snapshot, isolatedCurrentLayer: target },
  }, { visible: false });
}

export function isolateXrefLayerDoc(doc: CadDocument, xrefId: string, xrefLayerName: string): CadDocument {
  const xref = doc.entities.find(e => e.id === xrefId);
  if (xref?.type !== 'xref') return doc;
  const host = doc.layers.find(l => tableNameKey(l.name) === tableNameKey(xref.layer))?.name ?? doc.currentLayer;
  return setXrefLayerProps(isolateLayerDoc(doc, host), xref.name, [xrefLayerName], { visible: true, frozen: false });
}

function resolveRestoredCurrentLayer(
  doc: Pick<CadDocument, 'layers' | 'currentLayer'>,
  snap: LayerIsolationSnapshot,
  saved: Map<string, Layer>,
) {
  const previous = !snap.previousLayerDeleted && doc.layers.find(l => sameTableName(l.name, snap.previousCurrentLayer));
  const current = doc.layers.find(l => sameTableName(l.name, doc.currentLayer));
  const switched = current && !sameTableName(current.name, snap.isolatedCurrentLayer);
  if (previous) return { name: switched ? current.name : previous.name };

  // Prefer an editable layer in the restored drawing. Never unlock a layer to make it current.
  const usable = (l: Layer) => {
    const state = saved.get(tableNameKey(l.name)) ?? l;
    return state.visible && !state.frozen && !state.locked && !l.locked;
  };
  const zero = doc.layers.find(l => l.name === '0');
  const fallback = (switched && usable(current) && current)
    || (zero && usable(zero) && zero)
    || doc.layers.find(usable)
    || doc.layers.find(l => !l.locked && !saved.get(tableNameKey(l.name))?.locked)
    || zero || current || doc.layers[0];
  return { name: fallback?.name ?? '0', missing: snap.previousCurrentLayer };
}

/**
 * Restore layers (and the previously active layer unless the user changed it manually) from `doc.layerIsolation`.
 * Preserves layers created during isolation and keeps locked states untouched while TRACE mode is active.
 */
export function unisolateLayersDoc(doc: CadDocument): { doc: CadDocument; restoredFromSnapshot: boolean; missingLayer?: string } {
  const isTrace = Boolean(doc.activeTraceId);
  const snap = doc.layerIsolation;
  if (!snap) {
    return {
      doc: setAllXrefLayers({
        ...doc,
        layers: doc.layers.map((l) => ({ ...l, visible: true })),
      }, { visible: true }),
      restoredFromSnapshot: false,
    };
  }
  const prevByName = new Map<string, Layer>(snap.layers.map((l) => [tableNameKey(l.name), l]));
  const { name: nextCurrentLayer, missing } = resolveRestoredCurrentLayer(doc, snap, prevByName);
  const nextCurrentKey = tableNameKey(nextCurrentLayer);
  const nextLayers = doc.layers.map((l) => {
    const saved = prevByName.get(tableNameKey(l.name));
    const active = tableNameKey(l.name) === nextCurrentKey;
    if (!saved) return active && missing ? { ...l, visible: true, frozen: false } : l;
    const nextFrozen = active ? false : saved.frozen;
    return {
      ...l,
      visible: active && missing ? true : saved.visible,
      frozen: nextFrozen,
      ...(isTrace ? {} : { locked: saved.locked }),
    };
  });
  return {
    doc: restoreXrefLayerSnapshot({
      ...doc,
      currentLayer: nextCurrentLayer,
      layers: nextLayers,
      layerIsolation: undefined,
    }, snap.layers),
    restoredFromSnapshot: true,
    missingLayer: missing,
  };
}

/**
 * True only when a LAYISO snapshot is active AND running LAYUNISO would actually restore something
 * (at least one layer's visibility/freeze/lock or the active layer).
 */
export function canRestoreIsolatedLayers(
  doc: Pick<CadDocument, 'layers' | 'currentLayer' | 'layerIsolation' | 'activeTraceId'> & Partial<Pick<CadDocument, 'entities'>>,
): boolean {
  const snap = doc.layerIsolation;
  if (!snap || snap.layers.length === 0) return false;
  const isTrace = Boolean(doc.activeTraceId);
  const prevByName = new Map<string, Layer>(snap.layers.map((l) => [tableNameKey(l.name), l]));
  const { name, missing } = resolveRestoredCurrentLayer(doc, snap, prevByName);
  if (missing || !sameTableName(name, doc.currentLayer)) return true;
  const nextCurrentKey = tableNameKey(name);
  for (const l of doc.layers) {
    const saved = prevByName.get(tableNameKey(l.name));
    if (!saved) continue;
    const nextFrozen = tableNameKey(l.name) === nextCurrentKey ? false : saved.frozen;
    if (l.visible !== saved.visible || l.frozen !== nextFrozen || (!isTrace && l.locked !== saved.locked)) {
      return true;
    }
  }
  if (doc.entities) {
    for (const layer of xrefLayerSnapshot(doc as CadDocument)) {
      const saved = prevByName.get(tableNameKey(layer.name));
      if (saved && (layer.visible !== saved.visible || layer.frozen !== saved.frozen)) return true;
    }
  }
  return false;
}
