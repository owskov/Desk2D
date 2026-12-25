import { createId, type CadDocument, type CadEntity, type CadUnit } from '@core/index';
import { scaleEntityForUnits } from '@core/pasteUnits';
import { applyEngravePlan, type EngravePlan, type EngraveProfile } from '@cam/engraveText';
import { applyLaserCleanupToDocument, type LaserCleanupResult } from '../laser/laserCleanup';

const UNIT_TO_MM: Record<CadUnit, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

function appendBuiltDocument(destDoc: CadDocument, builtDoc: CadDocument): CadDocument {
  const existingLayers = new Map(destDoc.layers.map((l) => [l.name.toLowerCase(), l]));
  const mergedLayers = [...destDoc.layers];
  const usedLayers = new Set(builtDoc.entities.map((e) => e.layer.toLowerCase()));
  for (const l of builtDoc.layers) {
    const key = l.name.toLowerCase();
    if (!usedLayers.has(key)) continue;
    const prev = existingLayers.get(key);
    if (!prev) {
      const added = { ...l, visible: true, frozen: false };
      existingLayers.set(key, added);
      mergedLayers.push(added);
    } else if (!prev.visible || prev.frozen) {
      const idx = mergedLayers.indexOf(prev);
      if (idx >= 0) {
        const shown = { ...prev, visible: true, frozen: false };
        mergedLayers[idx] = shown;
        existingLayers.set(key, shown);
      }
    }
  }

  const keepDestUnits = destDoc.entities.length > 0 && destDoc.settings.units !== builtDoc.settings.units;
  const factor = keepDestUnits
    ? (UNIT_TO_MM[builtDoc.settings.units] ?? 1) / (UNIT_TO_MM[destDoc.settings.units] ?? 1)
    : 1;

  const remapped: CadEntity[] = builtDoc.entities.map((e) => {
    const scaled = Math.abs(factor - 1) > 1e-9 ? scaleEntityForUnits(e, factor) : e;
    const matchedLayer = existingLayers.get(scaled.layer.toLowerCase())?.name ?? scaled.layer;
    return { ...scaled, id: createId(), layer: matchedLayer } as CadEntity;
  });

  // Merge any block definitions referenced by appended INSERT entities
  const blocks = { ...destDoc.blocks };
  for (const e of remapped) {
    if (e.type !== 'insert' || blocks[e.blockName]) continue;
    const srcBlock = builtDoc.blocks[e.blockName];
    if (srcBlock) {
      blocks[srcBlock.name] =
        Math.abs(factor - 1) > 1e-9
          ? {
              ...srcBlock,
              basePoint: { x: srcBlock.basePoint.x * factor, y: srcBlock.basePoint.y * factor },
              entities: srcBlock.entities.map((be) => ({ ...scaleEntityForUnits(be, factor), id: createId() }) as CadEntity),
            }
          : srcBlock;
    }
  }

  return {
    ...destDoc,
    settings: { ...destDoc.settings, units: keepDestUnits ? destDoc.settings.units : builtDoc.settings.units },
    layers: mergedLayers,
    blocks,
    entities: [...destDoc.entities, ...remapped],
  };
}

/**
 * Append a cleaned uploaded file's Laser Clean result into the active drawing (one Undo step),
 * matching AI → Laser's `append` behaviour for uploaded files.
 */
export function appendLaserCleanupToDocument(
  destDoc: CadDocument,
  sourceDoc: CadDocument,
  result: LaserCleanupResult,
): CadDocument {
  const cleaned = applyLaserCleanupToDocument(sourceDoc, result);
  return appendBuiltDocument(destDoc, cleaned);
}

/**
 * Append an engraved uploaded file (its geometry + new engraving) into the active drawing (one Undo step),
 * matching AI → Laser's `append` behaviour for uploaded files.
 */
export function appendEngraveToDocument(
  destDoc: CadDocument,
  sourceDoc: CadDocument,
  plan: EngravePlan,
  profile: EngraveProfile,
): CadDocument {
  const engraved = applyEngravePlan(sourceDoc, plan, profile).doc;
  return appendBuiltDocument(destDoc, engraved);
}
