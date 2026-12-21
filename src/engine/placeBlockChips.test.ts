import { expect, it } from 'vitest';
import { PLACEBLOCK_OPTIONS } from './commandRunner';

it('labels every block placement option in Danish', () => {
  const danish = PLACEBLOCK_OPTIONS.map((o) => o.labelDa);
  expect(danish).toEqual(['Drej +90° (R)', 'Vend (F)', 'Vinkel…', 'Skala…', 'Afslut (Enter)']);
  for (const label of danish) expect(label).not.toMatch(/Rotate|Flip|Angle|Scale|Done/);
  expect(PLACEBLOCK_OPTIONS.map((o) => o.keyword)).toEqual(['R90', 'F', 'A', 'S', 'DONE']);
});
