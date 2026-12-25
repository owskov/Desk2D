export interface MessyPartExpect { w: number; h: number; holes: number }
export function overlapPlateLines(o?: { doubleTop?: boolean; layer?: string }): unknown[];
export const MESSY_BRACKET_EXPECT: {
  duplicates: { lines: number; arcs: number; circles: number };
  openOutline: { objects: number; w: number; h: number; overlapMm: number; discsInside: number };
  titleBlock: { w: number; h: number; layer: string };
  afterRemove: { parts: MessyPartExpect[]; removedObjects: number; cutLengthPerSetMm: number };
};
export function messyBracketDrawing(): { dxf: string; expect: typeof MESSY_BRACKET_EXPECT };
export const PLATES_IN_FRAME_EXPECT: {
  frame: { block: string; w: number; h: number };
  closedParts: MessyPartExpect[];
  open: Array<{ objects: number; w: number; h: number; gapMm: number }>;
  discsInside: number;
  bridgeMm: number;
  afterBridge: MessyPartExpect[];
};
export function platesInFrameDrawing(o?: { gapB?: number }): { dxf: string; expect: typeof PLATES_IN_FRAME_EXPECT };
export function joinOverlapLines(o?: { doubleTop?: boolean }): { dxf: string; perimeterMm: number };
