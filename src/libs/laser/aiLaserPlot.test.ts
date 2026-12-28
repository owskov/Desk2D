import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import { buildDxf, makePlotPlateDxf } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';
import { getAiLaserPreset, prepareAiForLaser, writeAiLaserOutput, type AiLaserLayerOverride } from './aiToLaser';
import { applyAiLaserKeepingLeftOut, prepareAiForLaserWithText } from './aiLaserText';

const plate = () => parseDxf(makePlotPlateDxf(), 'plate.dxf');

describe('Laser Studio respects the DXF layer plot flag', () => {
  for (const choice of [undefined, 'score', 'ignore', 'auto'] as const) {
    it(`keeps preview, SVG and reopened DXF geometry in sync for ${choice ?? 'default'}`, () => {
      const doc = plate();
      expect(doc.layers.find(l => l.name === 'SCORE')?.printable).toBe(false);
      const layerRoles: Record<string, AiLaserLayerOverride> = {};
      if (choice) layerRoles.SCORE = choice;
      const r = prepareAiForLaserWithText(doc, { ...getAiLaserPreset(), layerRoles });
      const included = choice === 'score';
      const paths = [...(included ? ['M12 12L148 88'] : []), 'M12 70L148 70'];
      expect.soft(r.preview.after.filter(p => p.role === 'score').map(p => p.d)).toEqual(paths);
      expect.soft(r.layers.find(l => l.name === 'SCORE')).toMatchObject({
        visible: true, autoRole: 'ignore', effectiveRole: included ? 'score' : 'ignore',
      });
      const svg = new TextDecoder().decode(writeAiLaserOutput(r, 'plate', 'svg').bytes);
      expect.soft(svg).toContain('M12 70L148 70');
      expect.soft(svg.includes('M12 12L148 88')).toBe(included);
      for (const fmt of ['dxf-r12', 'dxf-r2000'] as const) {
        const bytes = writeAiLaserOutput(r, 'plate', fmt).bytes;
        const saved = parseDxf(new TextDecoder().decode(bytes), 'laser.dxf');
        expect.soft(saved.entities.filter(e => e.layer === 'SCORE')).toMatchObject([
          ...(included ? [{ type: 'line', p1: { x: 12, y: 12 }, p2: { x: 148, y: 88 } }] : []),
          { type: 'line', p1: { x: 12, y: 70 }, p2: { x: 148, y: 70 } },
        ]);
        expect.soft(saved.entities.filter(e => e.layer === 'CUT')).toMatchObject([{
          type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 160, y: 0 }, { x: 160, y: 100 }, { x: 0, y: 100 }],
        }]);
      }
      if (!included) expect(applyAiLaserKeepingLeftOut(doc, r).entities).toContainEqual(doc.entities[1]);
    });
  }

  it('does not make a non-plotting layer printable when hidden layers are included', () => {
    const doc = plate();
    const layer = doc.layers.find(l => l.name === 'SCORE')!;
    layer.frozen = true;
    const r = prepareAiForLaser(doc, { ...getAiLaserPreset(), ignoreHiddenLayers: false });
    expect(r.scoreEntities).toHaveLength(1);
  });

  it('keeps the original and refuses automatic engraving on a non-plotting text layer', () => {
    const doc = parseDxf(buildDxf({
      layers: [{ name: 'ENGRAVE', printable: false }],
      entities: [{ t: 'TEXT', layer: 'ENGRAVE', p: [5, 6], text: 'ABC' }],
    }), 'label.dxf');
    const result = prepareAiForLaserWithText(doc, { ...getAiLaserPreset(), engraveTextLayers: ['ENGRAVE'] });
    expect(result.engraveEntities).toHaveLength(0);
    expect(result.text?.keepIds).toEqual([doc.entities[0].id]);
    const included = prepareAiForLaserWithText(doc, { ...getAiLaserPreset(), layerRoles: { ENGRAVE: 'engrave' } });
    expect(included.engraveEntities.length).toBeGreaterThan(0);
  });

  it.each([false, true])('respects a non-plotting insert even with printable children (nested %s)', nested => {
    const inner = { t: 'INSERT', name: 'Detail', layer: 'SCORE', p: [0, 0] };
    const doc = parseDxf(buildDxf({
      layers: [{ name: 'SCORE', printable: false }, { name: 'FOLD' }],
      blocks: [
        { name: 'Detail', base: [0, 0], entities: [{ t: 'LINE', layer: 'FOLD', a: [12, 12], b: [148, 88] }] },
        { name: 'Outer', base: [0, 0], entities: [inner] },
      ],
      entities: [nested ? { t: 'INSERT', name: 'Outer', layer: '0', p: [0, 0] } : inner],
    }), 'block.dxf');
    const result = prepareAiForLaserWithText(doc, getAiLaserPreset());
    expect(result.allEntities).toHaveLength(0);
    expect(result.text?.keepIds).toEqual([doc.entities[0].id]);
    const included = prepareAiForLaserWithText(doc, { ...getAiLaserPreset(), layerRoles: { SCORE: 'score' } });
    expect(included.scoreEntities).toHaveLength(1);
  });
});
