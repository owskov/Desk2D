export const FLANGE_FACIT: Readonly<{
  dimension: readonly [string, string]; bore: readonly [string, string]; arc: readonly [string, string];
  text: readonly [string, string]; farHole: readonly [string, string];
}>;
export function makeFlangeDxf(rev: 1 | 2, options?: { units?: 'mm' | 'in' }): string;
export function makeManyHolesDxf(rev: 1 | 2, count?: number): string;
