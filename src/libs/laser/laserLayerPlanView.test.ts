import { describe, expect, it } from 'vitest';
import { getDefaultLaserProfile, type LaserLayerPlanRow } from './laserCleanup';
import { laserLayerPlanView } from './laserLayerPlanView';

const row = (name: string, part: Partial<LaserLayerPlanRow> = {}): LaserLayerPlanRow => ({
  key: name.toLowerCase(), name, cut: 0, engrave: 0, bend: 0, removed: 0, byName: true, ...part,
});

describe('laserLayerPlanView: what Laser Clean shows above the file list (laser-lagnavne-01)', () => {
  const out = getDefaultLaserProfile().output;

  it('groups the layers of a whole batch and marks a layer that is cut only because its name is unknown', () => {
    const view = laserLayerPlanView([
      [row('CORTE', { cut: 1 }), row('GRABADO', { engrave: 2 }), row('COTAS', { removed: 3 }), row('LAG7', { cut: 1, byName: false })],
      [row('CORTE', { cut: 2 }), row('PLEGADO', { bend: 1 }), row('lag7', { cut: 1, byName: true })],
    ], out);
    expect(view.cut).toEqual(['CORTE', 'LAG7']);
    expect(view.engrave).toEqual(['GRABADO']);
    expect(view.bend).toEqual(['PLEGADO']);
    expect(view.removed).toEqual(['COTAS']);
    // Unknown in one file is unknown for the batch.
    expect(view.unknown).toEqual(['lag7']);
    expect(view.rows.find((r) => r.key === 'corte')).toMatchObject({ files: 2, cut: 3, role: 'cut' });
    expect(view.rows.find((r) => r.key === 'plegado')?.role).toBeNull();
    // The file puts CORTE and LAG7 on CUT, Apply keeps their names: said once.
    expect(view.merged).toBe(true);
  });

  it('follows the user\'s choice and the removed layers', () => {
    const view = laserLayerPlanView([[row('LAG7', { engrave: 1, removed: 1, choice: 'engrave' }), row('KONTUR', { cut: 1 })]], out, new Set(['kontur']));
    expect(view.rows.map((r) => [r.name, r.role])).toEqual([['KONTUR', 'remove'], ['LAG7', 'engrave']]);
    expect(view.unknown).toEqual([]);
  });

  it('names an engraving layer whose name changes in the saved file, and says nothing when the cut layer is CUT', () => {
    const r12 = { ...out, format: 'R12' as const };
    const view = laserLayerPlanView([[row('CUT', { cut: 1 }), row('GRAVAÇÃO', { engrave: 1 })]], r12);
    expect(view.merged).toBe(false);
    expect(view.renamed).toEqual([{ name: 'GRAVAÇÃO', file: 'GRAVA__O' }]);
  });
});
