import { tableNameKey } from './tableNames';
import { type CadDocument, type Layer, type LayerIsolationSnapshot } from './types';

function captureXrefLayers(doc: CadDocument): Record<string, Layer[]> | undefined {
  let map: Record<string, Layer[]> | undefined;
  for (const e of doc.entities) {
    if (e.type !== 'xref' || !e.layers?.length) continue;
    if (!map) map = {};
    map[e.id] = e.layers.map((l) => ({ ...l }));
  }
  return map;
}

/**
 * Isolate `targetLayerName` while capturing pre-isolation layer flags and the previously active layer.
 * Repeated isolations keep the original pre-isolation snapshot (layers + previousCurrentLayer) and update
 * `isolatedCurrentLayer` to the newly isolated layer.
 */
export function isolateLayerDoc(doc: CadDocument, targetLayerName: string): CadDocument {
  const targetLayer =
    doc.layers.find((l) => l.name.toLowerCase() === targetLayerName.toLowerCase())?.name ?? targetLayerName;
  const existing = doc.layerIsolation;
  const xrefLayers = existing ? existing.xrefLayers : captureXrefLayers(doc);
  const nextIsolation: LayerIsolationSnapshot = existing
    ? {
        layers: existing.layers,
        previousCurrentLayer: existing.previousCurrentLayer,
        isolatedCurrentLayer: targetLayer,
        ...(xrefLayers ? { xrefLayers } : {}),
      }
    : {
        layers: doc.layers.map((l) => ({ ...l })),
        previousCurrentLayer: doc.currentLayer,
        isolatedCurrentLayer: targetLayer,
        ...(xrefLayers ? { xrefLayers } : {}),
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

/**
 * Isolate a single Xref-owned layer (`xrefId`, `xrefLayerName`): keeps the Xref's own insertion layer
 * visible in the host drawing, turns off all other host layers and all other Xref layers, and records
 * the pre-isolation snapshot (including Xref layer tables) so LAYUNISO restores everything cleanly.
 */
export function isolateXrefLayerDoc(doc: CadDocument, xrefId: string, xrefLayerName: string): CadDocument {
  const xref = doc.entities.find((e) => e.type === 'xref' && e.id === xrefId);
  if (!xref || xref.type !== 'xref') return doc;
  const hostKeepLayer =
    doc.layers.find((l) => l.name.toLowerCase() === xref.layer.toLowerCase())?.name ?? doc.currentLayer;
  const existing = doc.layerIsolation;
  const xrefLayers = existing ? existing.xrefLayers : captureXrefLayers(doc);
  const nextIsolation: LayerIsolationSnapshot = existing
    ? {
        layers: existing.layers,
        previousCurrentLayer: existing.previousCurrentLayer,
        isolatedCurrentLayer: hostKeepLayer,
        ...(xrefLayers ? { xrefLayers } : {}),
      }
    : {
        layers: doc.layers.map((l) => ({ ...l })),
        previousCurrentLayer: doc.currentLayer,
        isolatedCurrentLayer: hostKeepLayer,
        ...(xrefLayers ? { xrefLayers } : {}),
      };
  const targetKey = tableNameKey(xrefLayerName);
  return {
    ...doc,
    currentLayer: hostKeepLayer,
    layers: doc.layers.map((l) =>
      l.name === hostKeepLayer
        ? { ...l, visible: true, frozen: false }
        : { ...l, visible: false },
    ),
    entities: doc.entities.map((e) => {
      if (e.type !== 'xref' || !e.layers?.length) return e;
      if (e.id !== xrefId) {
        return { ...e, layers: e.layers.map((xl) => ({ ...xl, visible: false })) };
      }
      return {
        ...e,
        layers: e.layers.map((xl) =>
          tableNameKey(xl.name) === targetKey
            ? { ...xl, visible: true, frozen: false }
            : { ...xl, visible: false },
        ),
      };
    }),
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
  const savedXrefs = snap.xrefLayers;
  const nextEntities = savedXrefs
    ? doc.entities.map((e) => {
        if (e.type !== 'xref' || !e.layers?.length) return e;
        const savedList = savedXrefs[e.id];
        if (!savedList) return e;
        const savedMap = new Map<string, Layer>(savedList.map((xl) => [tableNameKey(xl.name), xl]));
        return {
          ...e,
          layers: e.layers.map((xl) => {
            const s = savedMap.get(tableNameKey(xl.name));
            if (!s) return xl;
            return {
              ...xl,
              visible: s.visible,
              frozen: s.frozen,
              ...(isTrace ? {} : { locked: s.locked }),
            };
          }),
        };
      })
    : doc.entities;
  return {
    doc: {
      ...doc,
      currentLayer: nextCurrentLayer,
      layers: nextLayers,
      entities: nextEntities,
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
  if (snap.xrefLayers && doc.entities) {
    for (const e of doc.entities) {
      if (e.type !== 'xref' || !e.layers?.length) continue;
      const savedList = snap.xrefLayers[e.id];
      if (!savedList) continue;
      const savedMap = new Map<string, Layer>(savedList.map((xl) => [tableNameKey(xl.name), xl]));
      for (const xl of e.layers) {
        const s = savedMap.get(tableNameKey(xl.name));
        if (!s) continue;
        if (xl.visible !== s.visible || xl.frozen !== s.frozen || (!isTrace && xl.locked !== s.locked)) {
          return true;
        }
      }
    }
  }
  return false;
}
