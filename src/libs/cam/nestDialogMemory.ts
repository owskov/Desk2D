import type { CadUnit } from '@core/index';
import type { NestGravity, NestQuality } from './nestingEngine';
import type { NestRotationPresetId } from './nestingBatch';

/** Sheet, gap and Fill Sheet choices remembered per drawing across Nesting Studio reopenings. */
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
  quality: NestQuality;
  gravity: NestGravity;
  allowPartInHole: boolean;
}

const rememberedByDoc = new Map<string, NestRememberedSettings>();

export function rememberNestDialogSettings(docId: string, settings: NestRememberedSettings): void {
  rememberedByDoc.set(docId, { ...settings });
}

export function recallNestDialogSettings(docId: string, units: CadUnit): NestRememberedSettings | null {
  const saved = rememberedByDoc.get(docId);
  if (!saved || saved.units !== units) return null;
  return { ...saved };
}

export function clearNestDialogSettings(docId?: string): void {
  if (docId === undefined) rememberedByDoc.clear();
  else rememberedByDoc.delete(docId);
}
