import { tableNameKey } from './tableNames';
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
): string {
  // If the user explicitly switched the active layer during isolation, keep their choice.
  const userSwitchedLayer = doc.currentLayer.toLowerCase() !== snap.isolatedCurrentLayer.toLowerCase();
  if (userSwitchedLayer) return doc.currentLayer;
  const prevMatch = doc.layers.find((l) => l.name.toLowerCase() === snap.previousCurrentLayer.toLowerCase());
  return prevMatch ? prevMatch.name : doc.currentLayer;
}

/**
 * Restore layers (and the previously active layer unless the user changed it manually) from `doc.layerIsolation`.
 * Preserves layers created during isolation and keeps locked states untouched while TRACE mode is active.
 */
export function unisolateLayersDoc(doc: CadDocument): { doc: CadDocument; restoredFromSnapshot: boolean } {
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
  const prevByName = new Map<string, Layer>(snap.layers.map((l) => [l.name.toLowerCase(), l]));
  const nextCurrentLayer = resolveRestoredCurrentLayer(doc, snap);
  const nextCurrentLower = nextCurrentLayer.toLowerCase();
  const nextLayers = doc.layers.map((l) => {
    const saved = prevByName.get(l.name.toLowerCase());
    if (!saved) return l;
    const nextFrozen = l.name.toLowerCase() === nextCurrentLower ? false : saved.frozen;
    return {
      ...l,
      visible: saved.visible,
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
  const nextCurrentLayer = resolveRestoredCurrentLayer(doc, snap);
  if (nextCurrentLayer.toLowerCase() !== doc.currentLayer.toLowerCase()) return true;
  const prevByName = new Map<string, Layer>(snap.layers.map((l) => [l.name.toLowerCase(), l]));
  const nextCurrentLower = nextCurrentLayer.toLowerCase();
  for (const l of doc.layers) {
    const saved = prevByName.get(l.name.toLowerCase());
    if (!saved) continue;
    const nextFrozen = l.name.toLowerCase() === nextCurrentLower ? false : saved.frozen;
    if (l.visible !== saved.visible || l.frozen !== nextFrozen || (!isTrace && l.locked !== saved.locked)) {
      return true;
    }
  }
  if (doc.entities) {
    for (const layer of xrefLayerSnapshot(doc as CadDocument)) {
      const saved = prevByName.get(layer.name.toLowerCase());
      if (saved && (layer.visible !== saved.visible || layer.frozen !== saved.frozen)) return true;
    }
  }
  return false;
}
