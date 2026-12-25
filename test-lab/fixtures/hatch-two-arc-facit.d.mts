type V = { x: number; y: number; bulge?: number };
export interface HatchTwoArcCase {
  loops: V[][];
  pick: { x: number; y: number };
  area: number;
}
export function twoArcCircle(cx: number, cy: number, r: number): V[];
export function arcChord(cx: number, cy: number, r: number): V[];
export const PLATE: V[];
export const HATCH_TWO_ARC_FACIT: Record<
  'twoArcHole' | 'arcChordHole' | 'twoArcOuter' | 'slotHole' | 'twoIslands' | 'islandInIsland',
  HatchTwoArcCase
>;
export const ISLAND_PICKS: Record<'ring' | 'core', { pick: { x: number; y: number }; area: number }>;
export const BLOCK_AT: { x: number; y: number };
