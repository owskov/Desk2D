import type { CadDocument } from '@core/index';
import { sheetThicknessMm } from '../laser/cutPathCheck';

export interface CutDepthComparison {
  status: 'unknown' | 'shallower' | 'equal' | 'deeper';
  /** Positive difference |cutDepth - sheetThickness| in G-code units (0 when equal or unknown). */
  diff: number;
  /** True when cutDepth exceeds sheetThickness by more than a normal spoilboard allowance (> 2 mm or > 0.08 in). */
  excessive: boolean;
  /** Recommended depth to cut cleanly through the sheet (sheetThickness + 0.3 mm or + 0.01 in), or null when unknown. */
  throughDepth: number | null;
}

const round3 = (n: number): number => Number(n.toFixed(3));

/** Exact pass count matching exportDocumentToGcode's 0.001-unit integer planning (0 when depth is invalid). */
export function camPassCount(cutDepth: number, stepDown: number): number {
  if (!Number.isFinite(cutDepth) || cutDepth <= 0) return 0;
  const rawStep = Number.isFinite(stepDown) && stepDown > 0 ? stepDown : cutDepth;
  const cutMils = Math.round(cutDepth * 1000);
  let maxStepMils = Math.floor(rawStep * 1000);
  if ((maxStepMils + 1) / 1000 <= rawStep) maxStepMils++;
  if (cutMils < 1 || maxStepMils < 1) return 1;
  return Math.max(1, Math.ceil(cutMils / maxStepMils));
}

/** Standard through-cut depth: sheet thickness plus ~0.3 mm (metric) or ~0.01 in (inch). */
export function recommendedThroughDepth(sheetThickness: number, gcodeUnit: 'mm' | 'in'): number {
  const margin = gcodeUnit === 'in' ? 0.01 : 0.3;
  return round3(sheetThickness + margin);
}

/** Compare the router cut depth to the sheet thickness in the active G-code units (`mm` or `in`). */
export function compareCutDepthToSheet(
  cutDepth: number,
  sheetThickness: number | null | undefined,
  gcodeUnit: 'mm' | 'in',
): CutDepthComparison {
  if (sheetThickness === null || sheetThickness === undefined || !Number.isFinite(sheetThickness) || sheetThickness <= 0) {
    return { status: 'unknown', diff: 0, excessive: false, throughDepth: null };
  }
  const throughDepth = recommendedThroughDepth(sheetThickness, gcodeUnit);
  if (!Number.isFinite(cutDepth) || cutDepth <= 0) {
    return { status: 'shallower', diff: round3(sheetThickness), excessive: false, throughDepth };
  }
  const tol = gcodeUnit === 'in' ? 0.0005 : 0.005;
  const delta = cutDepth - sheetThickness;
  if (Math.abs(delta) <= tol) {
    return { status: 'equal', diff: 0, excessive: false, throughDepth };
  }
  if (delta < 0) {
    return { status: 'shallower', diff: round3(-delta), excessive: false, throughDepth };
  }
  const spoilboardLimit = gcodeUnit === 'in' ? 0.08 : 2;
  return {
    status: 'deeper',
    diff: round3(delta),
    excessive: delta > spoilboardLimit + tol,
    throughDepth,
  };
}

/** Pre-fill sheet thickness from Cut list metadata in the drawing, converted to the G-code unit (`mm` or `in`). */
export function initialSheetThicknessForCam(
  doc: CadDocument,
  scopeIds: readonly string[],
  gcodeUnit: 'mm' | 'in',
): number | null {
  const mm = sheetThicknessMm(doc, scopeIds.length > 0 ? new Set(scopeIds) : null);
  if (mm === null || !Number.isFinite(mm) || mm <= 0) return null;
  return round3(gcodeUnit === 'in' ? mm / 25.4 : mm);
}

/** Compare the final emitted Z (three decimals) with known material thickness. */
export function reachesBottom(depth: number, stock: number | null): boolean {
  return stock !== null && stock > 0 && Math.round(depth * 1000) >= stock * 1000 - 1e-8;
}
