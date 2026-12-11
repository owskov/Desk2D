export interface LargeDxfTypeCounts {
  line: number;
  lwpolyline: number;
  polyline: number;
  vertices: number;
  spline: number;
  arc: number;
  circle: number;
  text: number;
  mtext: number;
  hatch: number;
  insert: number;
  attribs: number;
}
export interface LargeDxfCounts {
  blocks: number;
  top: LargeDxfTypeCounts;
  block: LargeDxfTypeCounts;
}
export interface LargeDxfOptions {
  targetBytes?: number;
  layers?: number;
  blockShare?: number;
  seed?: number;
  crlf?: boolean;
  latin1Text?: boolean;
  partChars?: number;
}
export function largeDxfParts(o?: LargeDxfOptions, counts?: LargeDxfCounts): Generator<string, void, void>;
export function newCounts(): LargeDxfCounts;
export function buildLargeDxf(o?: LargeDxfOptions): { text: string; counts: LargeDxfCounts };
export function encodeLatin1(text: string): Uint8Array;
