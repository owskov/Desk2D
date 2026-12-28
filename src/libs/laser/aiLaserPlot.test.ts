import { describe, expect, it } from 'vitest';
import { parseDxf, writeDxf } from '@dxf/index';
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

  it.each(['auto', 'score', 'ignore'] as const)('keeps printable paths after Apply, reopen and a second export (%s)', choice => {
    const doc = plate();
    const original = doc.layers.find(l => l.name === 'SCORE')!;
    const opts = getAiLaserPreset();
    const result = prepareAiForLaserWithText(doc, { ...opts, layerRoles: { SCORE: choice } });
    const applied = applyAiLaserKeepingLeftOut(doc, result);
    expect(applied.layers.find(l => l.name === 'SCORE')).toEqual(original);
    expect(original.printable).toBe(false);
    const expected = choice === 'score' ? ['M12 12L148 88', 'M12 70L148 70'] : ['M12 70L148 70'];
    for (const part of [applied, parseDxf(writeDxf(applied), 'applied.dxf')]) {
      const again = prepareAiForLaserWithText(part, opts);
      expect(again.preview.after.filter(p => p.role === 'score').map(p => p.d)).toEqual(expected);
      expect(again.cutEntities).toHaveLength(1);
      expect(again.layers.some(l => l.unknown)).toBe(false);
      expect(part.entities.filter(e => e.layer === 'SCORE')).toHaveLength(choice === 'score' ? 0 : 1);
      const next = parseDxf(new TextDecoder().decode(writeAiLaserOutput(again, 'again', 'dxf-r12').bytes), 'again.dxf');
      expect(next.entities.filter(e => e.layer === 'SCORE')).toHaveLength(expected.length);
    }
    expect(applyAiLaserKeepingLeftOut(applied, prepareAiForLaserWithText(applied, opts)).layers).toEqual(applied.layers);
  });

  it('keeps canonical output roles when printable artwork has a mixed-case layer name', () => {
    const doc = parseDxf(buildDxf({
      layers: [{ name: 'Engrave' }],
      entities: [{ t: 'LINE', layer: 'Engrave', a: [5, 6], b: [8, 7] }],
    }), 'artwork.dxf');
    const result = prepareAiForLaserWithText(doc, { ...getAiLaserPreset(), layerRoles: { Engrave: 'engrave' } });
    const applied = applyAiLaserKeepingLeftOut(doc, result);
    expect(applied.entities.map(e => e.layer)).toEqual(['ENGRAVE']);
    expect(applied.layers.some(l => l.name === 'ENGRAVE' && l.printable !== false)).toBe(true);
  });

  it('avoids non-printable destinations for appended CUT and ENGRAVE, including case-insensitive collisions', () => {
    const dest = parseDxf(buildDxf({
      layers: [{ name: 'cut', printable: false }, { name: 'CUT_1', printable: false }, { name: 'ENGRAVE', printable: false }],
      entities: [{ t: 'LINE', layer: 'cut', a: [5, 6], b: [8, 7] }],
    }), 'drawing.dxf');
    const result = prepareAiForLaserWithText(plate(), { ...getAiLaserPreset(), layerRoles: { FOLD: 'engrave' } });
    const applied = applyAiLaserKeepingLeftOut(dest, result, { append: true });
    expect(applied.entities[0]).toEqual(dest.entities[0]);
    expect(applied.currentLayer).not.toBe('CUT');
    expect(applied.entities.find(e => e.type === 'polyline')?.layer).toBe(applied.currentLayer);
    for (const original of dest.layers.filter(l => l.printable === false)) {
      expect(applied.layers.find(l => l.name === original.name)).toEqual(original);
    }
    const again = prepareAiForLaserWithText(applied, getAiLaserPreset());
    expect(again.cutEntities).toHaveLength(1);
    expect(again.engraveEntities).toHaveLength(1);
  });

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
