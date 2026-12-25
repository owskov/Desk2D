export interface NestMarkingPartExpect {
  key: string;
  w: number;
  h: number;
  holes: number;
  holesIfCut?: number;
  net: number;
  mark?: { layer: string; closed?: number; lines?: number; texts?: number };
  left?: Array<{ layer: string; texts?: number; lines?: number; other?: number }>;
  ask?: string;
  cutLayers?: string[];
}
export const NEST_MARKING_EXPECT: {
  parts: NestMarkingPartExpect[];
  ask: string[];
  marks: { closed: number; lines: number; texts: number };
  leftOut: { texts: number; lines: number; other: number };
};
export function nestMarkingDrawing(): { dxf: string; expect: typeof NEST_MARKING_EXPECT };
