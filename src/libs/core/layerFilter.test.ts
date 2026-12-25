import { describe, expect, it } from 'vitest';
import { filterByLayerName, layerNameMatches } from './layerFilter';

// UX finde-ux-20261224-2111 K2: 70 layers, "E-" gave 22 rows instead of 9 and "E-*" gave none.
const LAYERS = [
  'E-BELYSNING', 'E-STIK', 'E-KABEL', 'VE-KANAL', 'VE-ARMATUR', 'XREF-GRANNE-E-SKEL', 'A-VÆG', 'A-RUMSNAMN',
  'HJÄLP-GAMLA-ÄNDRINGAR', 'Ø-DØRE', 'ø-vinduer', 'Å-TAG', '0',
];
const names = (filter: string) => filterByLayerName(LAYERS, filter, (n) => n);

describe('layer filter', () => {
  it('plain text finds the layers that begin with it, nothing that only contains it', () => {
    expect(names('E-')).toEqual(['E-BELYSNING', 'E-STIK', 'E-KABEL']);
    expect(names('A-')).toEqual(['A-VÆG', 'A-RUMSNAMN']);
  });

  it('E-* gives the same layers as E-', () => {
    expect(names('E-*')).toEqual(names('E-'));
  });

  it('* and ? are wildcards over the whole name', () => {
    expect(names('*-KA*')).toEqual(['E-KABEL', 'VE-KANAL']);
    expect(names('*GRANNE*')).toEqual(['XREF-GRANNE-E-SKEL']);
    expect(names('E-STI?')).toEqual(['E-STIK']);
    expect(names('E-ST?')).toEqual([]);
    expect(names('?E-*')).toEqual(['VE-KANAL', 'VE-ARMATUR']);
    expect(names('*')).toEqual(LAYERS);
  });

  it('letter case does not matter, also for æ, ø and å', () => {
    expect(names('e-')).toEqual(names('E-'));
    expect(names('ø-')).toEqual(['Ø-DØRE', 'ø-vinduer']);
    expect(names('å-*')).toEqual(['Å-TAG']);
    expect(names('a-væg')).toEqual(['A-VÆG']);
    expect(names('*ändringar')).toEqual(['HJÄLP-GAMLA-ÄNDRINGAR']);
  });

  it('a word from the middle of a name still finds it when no name begins with it', () => {
    expect(names('RUMSNAMN')).toEqual(['A-RUMSNAMN']);
    expect(names('kanal')).toEqual(['VE-KANAL']);
  });

  it('regular-expression characters are plain text', () => {
    expect(filterByLayerName(['A.B', 'AxB', 'A(1)'], 'A.B', (n) => n)).toEqual(['A.B']);
    expect(filterByLayerName(['A.B', 'AxB', 'A(1)'], 'A(*', (n) => n)).toEqual(['A(1)']);
  });

  it('a blank filter shows everything', () => {
    expect(names('  ')).toEqual(LAYERS);
  });
});

describe('layer name patterns in -LAYER lists', () => {
  it('a name without wildcards is that layer only', () => {
    expect(layerNameMatches('E-', 'E-STIK')).toBe(false);
    expect(layerNameMatches('e-stik', 'E-STIK')).toBe(true);
    expect(layerNameMatches('E-*', 'E-STIK')).toBe(true);
    expect(layerNameMatches('E-*', 'VE-KANAL')).toBe(false);
  });
});
