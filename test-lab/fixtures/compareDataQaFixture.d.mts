export function makeMeetingRoomDxf(rev: 'A' | 'B', options?: { lockFurniture?: boolean }): string;
export function makeCrowdedDimensionsDxf(): string;
export function makeRenumberedLineDxf(
  revision: 'A' | 'B',
  options?: { hiddenDestination?: boolean; hiddenReference?: boolean; linePositions?: number[]; extraCircle?: boolean },
): string;
export function makeNestedKitchenDxf(): string;
export const BRACKET_FACIT: Readonly<{
  unchanged: number; removed: number; added: number; moved: number; changed: number;
  radius: number; length: number; text: number; layer: number; dimension: number;
}>;
export function makeBracketCompareDxf(rev: 'A' | 'B', options?: { revisionText?: boolean; savedJulian?: number }): string;
