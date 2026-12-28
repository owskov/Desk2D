export interface SyntheticExpect {
  closedContours: number;
  openContours: number;
  circles: Array<{ c: [number, number]; r: number }>;
  outline: { w: number; h: number };
  slot: Array<[number, number, number]>;
}
export function buildDxf(spec: {
  units?: number | null;
  layers?: Array<{ name: string; color?: number; ltype?: string; printable?: boolean }>;
  ltypes?: Array<string | { name: string; pattern: number[] }>;
  blocks?: Array<{ name: string; base?: [number, number]; entities: unknown[]; attdefs?: unknown[] }>;
  entities?: unknown[];
}): string;
export function makeSheetMetalDrawing(o?: {
  w?: number;
  h?: number;
  frame?: 'geometry' | 'block' | 'layer' | 'none';
  openGap?: boolean;
}): { dxf: string; expect: SyntheticExpect };
export function makeSyntheticBatch(n?: number): Array<{ name: string; dxf: string; expect: SyntheticExpect }>;
export function makeBendPartDxf(): string;
export function makePlotPlateDxf(): string;
