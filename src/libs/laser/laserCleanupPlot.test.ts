import { describe, expect, it } from 'vitest';
import { parseDxf, writeDxf } from '@dxf/index';
import { buildDxf, makePlotPlateDxf } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';
import { cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from './laserCleanup';
import { laserLayerPlanView } from './laserLayerPlanView';

describe('Laser Clean respects Plot independently of visibility', () => {
  it.each(['R12', 'R2000'] as const)('checks the actual paths after reopening %s', format => {
    const doc = parseDxf(makePlotPlateDxf(), 'plate.dxf');
    const before = structuredClone(doc);
    const profile = getDefaultLaserProfile();
    for (const include of [false, true]) {
      const result = cleanDocumentForLaser(doc, profile, {
        includePlotOffKeys: new Set(include ? ['score'] : []),
      });
      const saved = parseDxf(writeLaserDxf(result, { ...profile.output, format }, 'plate').text, 'laser.dxf');
      expect(saved.entities).toMatchObject([
        { layer: 'CUT', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 160, y: 0 }, { x: 160, y: 100 }, { x: 0, y: 100 }] },
        ...(include ? [{ layer: 'SCORE', type: 'line', p1: { x: 12, y: 12 }, p2: { x: 148, y: 88 } }] : []),
      ]);
      expect(result.plotOffLayers).toEqual(['SCORE']);
      expect(doc).toEqual(before);
    }
    const original = parseDxf(writeDxf(doc), 'original.dxf');
    expect(original.entities.map(e => e.layer)).toEqual(['CUT', 'SCORE', 'FOLD']);
    expect(original.layers.find(l => l.name === 'SCORE')).toMatchObject({ printable: false, visible: true });
  });

  it('shows no active role while blocked and no empty-file warning for engraving alone', () => {
    const doc = parseDxf(makePlotPlateDxf(), 'plate.dxf');
    const profile = getDefaultLaserProfile();
    const opts = { scopeIds: new Set([doc.entities[1].id]), layerChoices: new Map([['score', 'engrave' as const]]) };
    const off = cleanDocumentForLaser(doc, profile, opts);
    const on = cleanDocumentForLaser(doc, profile, { ...opts, includePlotOffKeys: new Set(['score']) });
    expect(laserLayerPlanView([off.layerPlan], profile.output).rows).toMatchObject([{ name: 'SCORE', role: null, plotBlocked: 1 }]);
    for (const plans of [[off.layerPlan, on.layerPlan], [on.layerPlan, off.layerPlan]]) {
      expect(laserLayerPlanView(plans, profile.output).rows).toMatchObject([{ name: 'SCORE', role: 'engrave', engrave: 1, removed: 1 }]);
    }
    expect(on.engraveItems).toHaveLength(1);
    expect(on.kept).toHaveLength(0);
    expect(on.warnings.join(' ')).not.toContain('No cut geometry left');
  });

  it('requires consent in this file even with selection, a saved Keep pattern or a batch role', () => {
    const doc = parseDxf(makePlotPlateDxf(), 'cut.dxf');
    for (const layer of doc.layers) layer.printable = false;
    const profile = getDefaultLaserProfile();
    profile.keepLayers = '*';
    const options = { scopeIds: new Set([doc.entities[0].id]), layerChoices: new Map([['cut', 'cut' as const]]) };
    expect(cleanDocumentForLaser(doc, profile, options).kept).toEqual([]);
    const allowed = { ...options, includePlotOffKeys: new Set(['cut']) };
    expect(cleanDocumentForLaser(doc, profile, allowed).closedContours).toBe(1);
    expect(cleanDocumentForLaser(doc, profile, { ...allowed, removedLayerKeys: new Set(['cut']) }).kept).toEqual([]);
    expect(cleanDocumentForLaser(doc, profile).kept).toEqual([]);
  });

  it('checks nested insert layers as well as child layers and never revives excluded bend notes', () => {
    const doc = parseDxf(buildDxf({
      layers: [{ name: 'CUT' }, { name: 'FOLD' }, { name: 'Guide', printable: false }, { name: 'NOTE', printable: false }],
      blocks: [
        { name: 'Plate', entities: [{ t: 'CIRCLE', layer: 'CUT', c: [10, 10], r: 5 }] },
        { name: 'Part', entities: [{ t: 'INSERT', name: 'Plate', layer: 'Guide', p: [0, 0] }] },
      ],
      entities: [
        { t: 'INSERT', name: 'Part', layer: '0', p: [0, 0] },
        { t: 'LINE', layer: 'FOLD', a: [12, 70], b: [148, 70] },
        { t: 'TEXT', layer: 'NOTE', p: [20, 72], text: 'BEND UP 90°' },
      ],
    }), 'block.dxf');
    const profile = getDefaultLaserProfile();
    profile.rules.bend = false;
    const r = cleanDocumentForLaser(doc, profile);
    expect(r.kept).toEqual([]);
    expect(r.bendLines).toHaveLength(1);
    expect(r.bendNotes).toEqual([]);
    const allowed = cleanDocumentForLaser(doc, profile, { includePlotOffKeys: new Set(['guide', 'note']) });
    expect(allowed.kept).toHaveLength(1);
    expect(allowed.bendNotes).toHaveLength(1);
  });
});
