import { type CadDocument, type Layer, type LayerIsolationSnapshot } from './types';

/**
 * Isolate `targetLayerName` while capturing pre-isolation layer flags and the previously active layer.
 * Repeated isolations keep the original pre-isolation snapshot (layers + previousCurrentLayer) and update
 * `isolatedCurrentLayer` to the newly isolated layer.
 */
export function isolateLayerDoc(doc: CadDocument, targetLayerName: string): CadDocument {
  const targetLayer =
    doc.layers.find((l) => l.name.toLowerCase() === targetLayerName.toLowerCase())?.name ?? targetLayerName;
  const existing = doc.layerIsolation;
  const nextIsolation: LayerIsolationSnapshot = existing
    ? {
        layers: existing.layers,
        previousCurrentLayer: existing.previousCurrentLayer,
        isolatedCurrentLayer: targetLayer,
      }
    : {
        layers: doc.layers.map((l) => ({ ...l })),
        previousCurrentLayer: doc.currentLayer,
        isolatedCurrentLayer: targetLayer,
      };
  return {
    ...doc,
    currentLayer: targetLayer,
    layers: doc.layers.map((l) =>
      l.name === targetLayer
        ? { ...l, visible: true, frozen: false }
        : { ...l, visible: false },
    ),
    layerIsolation: nextIsolation,
  };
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
      doc: {
        ...doc,
        layers: doc.layers.map((l) => ({ ...l, visible: true })),
      },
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
    doc: {
      ...doc,
      currentLayer: nextCurrentLayer,
      layers: nextLayers,
      layerIsolation: undefined,
    },
    restoredFromSnapshot: true,
  };
}

/**
 * True only when a LAYISO snapshot is active AND running LAYUNISO would actually restore something
 * (at least one layer's visibility/freeze/lock or the active layer).
 */
export function canRestoreIsolatedLayers(
  doc: Pick<CadDocument, 'layers' | 'currentLayer' | 'layerIsolation' | 'activeTraceId'>,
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
  return false;
}
