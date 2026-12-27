import type { CadUnit } from '@core/index';
import type { ExtractedNestPart, NestGravity, NestQuality } from './nestingEngine';
import type { NestPartRotOverride, NestRotationPresetId } from './nestingBatch';

/** Default value for "Put all cuts on one layer (NESTED)": OFF so part layers & colors are preserved. */
export const DEFAULT_NEST_USE_DEDICATED_LAYER = false;

/** Remembered per-part choices, matched by stable source entity IDs and geometry fingerprint. */
export interface NestRememberedPartState {
  qty: number;
  /** Re-evaluate text defaults when reopening on a different selection of matching parts. */
  automaticQty?: boolean;
  enabled: boolean;
  rot: NestPartRotOverride;
  customName?: string;
  geomSig: string;
}

/** Sheet, gap, label, layer and per-part choices remembered per drawing across Nesting Studio reopenings. */
export interface NestRememberedSettings {
  units: CadUnit;
  presetId: string;
  sheetWStr: string;
  sheetHStr: string;
  sheetTouched: boolean;
  spacingStr: string;
  marginStr: string;
  kerfStr: string;
  fillSheetMode: boolean;
  rotationPreset: NestRotationPresetId;
  /** Grain of the stock sheet for parts with a fixed grain ('x' = along the sheet width). */
  sheetGrain?: import('./nestingEngine').NestSheetGrain;
  quality: NestQuality;
  gravity: NestGravity;
  allowPartInHole: boolean;
  /** Preview Labels checkbox ("Etiketter") remembered across reopenings. */
  showPartLabels?: boolean;
  drawSheetFrames?: boolean;
  drawSheetLabels?: boolean;
  useDedicatedLayer?: boolean;
  includeFramesInDxf?: boolean;
  includeLabelsInDxf?: boolean;
  /** Explicit opt-in for this set of drawing sources only. */
  packKerfFor?: string;
  markTextAs?: 'text' | 'strokes';
  /** Remembered multi-material choice for this drawing ('separate' = each material on its own sheet, 'combined' = all together). */
  materialMode?: 'separate' | 'combined';
  /** Per-part choices keyed by `nestPartStableKey(part)` for active drawing parts. */
  partStates?: Record<string, NestRememberedPartState>;
  /** Stable keys of the drawing parts present when these settings were saved. */
  partOrderKeys?: string[];
}

export function nestPartStableKey(part: Pick<ExtractedNestPart, 'id' | 'sourceEntityIds'>): string {
  if (part.sourceEntityIds && part.sourceEntityIds.length > 0) {
    return [...part.sourceEntityIds].sort().join(',');
  }
  return part.id;
}

export function nestPartGeomSig(part: Pick<ExtractedNestPart, 'width' | 'height' | 'grossArea' | 'netArea' | 'holes'>): string {
  const w = Math.round(part.width * 100);
  const h = Math.round(part.height * 100);
  const gross = Math.round(part.grossArea * 10);
  const net = Math.round(part.netArea * 10);
  return `${w}x${h}:${gross}:${part.holes.length}:${net}`;
}

export interface ReconciledRememberedParts {
  partQty: Record<string, number>;
  partEnabled: Record<string, boolean>;
  partRot: Record<string, NestPartRotOverride>;
  partCustomNames: Record<string, string>;
  /** True when the parts in the drawing changed (added, removed, or resized/modified) since last open. */
  changed: boolean;
  keptCount: number;
  addedCount: number;
  removedCount: number;
  modifiedCount: number;
}

/**
 * Reconciles remembered per-part quantities, enabled flags, rotations, and custom names against the
 * current parts in the drawing. Unchanged parts keep their exact choices; added or modified parts
 * reset to defaults and `changed: true` tells the dialog to notify the user clearly.
 */
export function reconcileRememberedParts(
  currentParts: readonly ExtractedNestPart[],
  recalled: NestRememberedSettings | null,
): ReconciledRememberedParts {
  const partQty: Record<string, number> = {};
  const partEnabled: Record<string, boolean> = {};
  const partRot: Record<string, NestPartRotOverride> = {};
  const partCustomNames: Record<string, string> = {};

  if (!recalled?.partStates) {
    return { partQty, partEnabled, partRot, partCustomNames, changed: false, keptCount: 0, addedCount: 0, removedCount: 0, modifiedCount: 0 };
  }

  const savedStates = recalled.partStates;
  const savedKeys = new Set(recalled.partOrderKeys ?? Object.keys(savedStates));
  const currentKeys = new Set<string>();
  let keptCount = 0;
  let addedCount = 0;
  let modifiedCount = 0;

  for (const p of currentParts) {
    const key = nestPartStableKey(p);
    currentKeys.add(key);
    const saved = savedStates[key];
    if (!saved) {
      addedCount++;
      continue;
    }
    const curSig = nestPartGeomSig(p);
    if (saved.geomSig !== curSig) {
      modifiedCount++;
      continue;
    }
    keptCount++;
    if (!saved.automaticQty) partQty[p.id] = saved.qty;
    partEnabled[p.id] = saved.enabled;
    partRot[p.id] = saved.rot;
    if (saved.customName) partCustomNames[p.id] = saved.customName;
  }

  let removedCount = 0;
  for (const k of savedKeys) {
    if (!currentKeys.has(k)) removedCount++;
  }

  const changed = addedCount > 0 || removedCount > 0 || modifiedCount > 0;
  return { partQty, partEnabled, partRot, partCustomNames, changed, keptCount, addedCount, removedCount, modifiedCount };
}

const rememberedByDoc = new Map<string, NestRememberedSettings>();

export function rememberNestDialogSettings(docId: string, settings: NestRememberedSettings): void {
  rememberedByDoc.set(docId, {
    ...settings,
    ...(settings.partStates ? { partStates: { ...settings.partStates } } : {}),
    ...(settings.partOrderKeys ? { partOrderKeys: [...settings.partOrderKeys] } : {}),
  });
}

export function recallNestDialogSettings(docId: string, units: CadUnit): NestRememberedSettings | null {
  const saved = rememberedByDoc.get(docId);
  if (!saved || saved.units !== units) return null;
  return {
    ...saved,
    ...(saved.partStates ? { partStates: { ...saved.partStates } } : {}),
    ...(saved.partOrderKeys ? { partOrderKeys: [...saved.partOrderKeys] } : {}),
  };
}

export function clearNestDialogSettings(docId?: string): void {
  if (docId === undefined) rememberedByDoc.clear();
  else rememberedByDoc.delete(docId);
}
