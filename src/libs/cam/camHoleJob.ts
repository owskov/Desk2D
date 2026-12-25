// cnc-kun-huller-01: holes the router bit cannot cut, said with count and size before the export, written into the
// G-code header, and cut in a separate file with a narrower bit. Together the two files cut every outline once.

import type { CadDocument, CadUnit } from '@core/index';
import {
  CAM_TOOL_LIBRARY,
  getContourTree,
  planKerfToolpaths,
  type CamToolPreset,
  type KerfPathInfo,
} from './camOps';

const UNIT_TO_MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/**
 * Part outlines that enclose a hole of `ids` but are not in `ids` themselves. They are only used to tell the inside
 * of a part from the outside (the hole is cut as a hole, without tabs); they are not cut unless the user adds them.
 */
export function referenceOutlinesOf(doc: CadDocument, ids: readonly string[]): string[] {
  const tree = getContourTree(doc);
  const chosen = new Set(ids);
  const out = new Set<string>();
  for (const id of ids) {
    const node = tree.get(id);
    if (!node || node.depth % 2 === 0 || !node.parent || chosen.has(node.parent)) continue;
    out.add(node.parent);
  }
  return [...out];
}

/**
 * Outlines whose own kerf toolpath was made for a narrower cutter than `bitDia`, and that this bit does not fit
 * (document units). They are not "made for the wrong bit": they belong to the separate file of the narrower bit, so the
 * file of this bit leaves them out, as it leaves out any outline the bit does not fit.
 */
export function narrowKerfLeftOut(
  doc: CadDocument,
  partIds: readonly string[],
  bitDia: number,
  kerfInfo: ReadonlyMap<string, KerfPathInfo>,
): string[] {
  if (!(bitDia > 0)) return [];
  const narrow = partIds.filter((id) => {
    const k = kerfInfo.get(id);
    return !!k && k.fresh && k.width < bitDia - Math.max(bitDia * 0.01, 1e-9);
  });
  if (narrow.length === 0) return [];
  return planKerfToolpaths(doc, narrow, bitDia).result.collapsedIds;
}

/** One size of the left-out outlines: a round hole by its diameter (document units), anything else as null. */
export interface LeftOutSize {
  dia: number | null;
  count: number;
}

/** The left-out outlines by size, round holes first (smallest first), then the other shapes. */
export function leftOutSizes(doc: CadDocument, ids: readonly string[]): LeftOutSize[] {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const round = new Map<string, LeftOutSize>();
  let other = 0;
  for (const id of ids) {
    const e = byId.get(id);
    if (e?.type === 'circle') {
      const dia = Number((e.radius * 2).toPrecision(6));
      const key = String(dia);
      const s = round.get(key) ?? { dia, count: 0 };
      s.count++;
      round.set(key, s);
    } else other++;
  }
  const out = [...round.values()].sort((a, b) => a.dia! - b.dia!);
  if (other > 0) out.push({ dia: null, count: other });
  return out;
}

/** "2 x D4 mm, 1 x other" for the G-code header (ASCII, the output units; `k` converts document units). */
export function leftOutHeaderText(sizes: readonly LeftOutSize[], k: number, units: string): string {
  return sizes
    .map((s) => (s.dia === null ? `${s.count} x other shape` : `${s.count} x D${Number((s.dia * k).toFixed(3))} ${units}`))
    .join(', ');
}

const isInchTool = (t: CamToolPreset) => /in$/.test(t.id);

/**
 * The bit for the separate file of the left-out outlines: the widest end mill of the library that is narrower than the
 * bit in use (`currentMm`) and fits every one of them (the kerf planner decides, as for the first file). Bits of the
 * drawing's own system come first (metric in mm/cm/m, inch sizes in in/ft). Null when no bit of the library fits.
 */
export function fitBitForOutlines(doc: CadDocument, ids: readonly string[], currentMm: number): CamToolPreset | null {
  if (ids.length === 0) return null;
  const units = doc.settings.units;
  const k = UNIT_TO_MM[units] ?? 1;
  const imperial = units === 'in' || units === 'ft';
  const narrower = CAM_TOOL_LIBRARY.filter((t) => t.kind === 'endmill' && t.diameterMm < currentMm - 1e-9)
    .sort((a, b) => b.diameterMm - a.diameterMm);
  const fits = (t: CamToolPreset) => planKerfToolpaths(doc, ids, Number((t.diameterMm / k).toPrecision(4))).result.collapsedIds.length === 0;
  const own = narrower.filter((t) => isInchTool(t) === imperial);
  return own.find(fits) ?? narrower.filter((t) => isInchTool(t) !== imperial).find(fits) ?? null;
}
