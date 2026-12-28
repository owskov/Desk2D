export interface WorkshopExpect {
  W: number;
  H: number;
  units: 'mm' | 'in';
  gap: number;
  gapKind: 'none' | 'tiny' | 'small';
  frame: 'geometry' | 'layer' | 'block' | 'none';
  unknown: boolean;
  lang: 'da' | 'de' | 'es';
  bendLayer: string;
  cutLayer: string;
  bendY: number;
  holes: number[];
  closedContours: number;
  cutLength: number;
  bends: number;
  texts: string[];
}
export interface WorkshopDrawing {
  name: string;
  text: string;
  encoding: 'latin1' | 'utf8';
  units: 'mm' | 'in';
  lang: 'da' | 'de' | 'es';
  expect: WorkshopExpect;
}
export const UNKNOWN_LAYER: string;
export function makeWorkshopDrawing(i: number): WorkshopDrawing;
export function makeWorkshopCorpus(n?: number): WorkshopDrawing[];
export function workshopBytes(d: WorkshopDrawing): Uint8Array<ArrayBuffer>;
