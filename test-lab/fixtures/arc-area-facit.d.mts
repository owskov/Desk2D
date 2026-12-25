export interface ArcAreaCase {
  vertices: Array<{ x: number; y: number; bulge?: number }>;
  area: number;
  perimeter: number;
  signed: 1 | -1;
}
export const ARC_AREA_FACIT: Record<
  | 'halfCircles' | 'slot' | 'roundedRect' | 'inwardArc' | 'clockwise' | 'tinyCircle' | 'hugeCircle'
  | 'tinyBulge' | 'nearlyFull' | 'mirroredSlot',
  ArcAreaCase
>;
export const ELLIPSE_FACIT: { rx: number; ry: number; area: number; perimeter: number };
export function nurbsCircle(R?: number): {
  points: Array<{ x: number; y: number }>;
  weights: number[];
  knots: number[];
  degree: number;
  area: number;
  perimeter: number;
};
export function arcAreaDxf(): { dxf: string; hatchArea: number };
