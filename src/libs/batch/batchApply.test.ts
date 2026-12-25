import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument } from '@core/index';
import { cleanDocumentForLaser, getDefaultLaserProfile } from '../laser/laserCleanup';
import { DEFAULT_ENGRAVE_PROFILE, planEngraving } from '../cam/engraveText';
import { appendEngraveToDocument, appendLaserCleanupToDocument } from './batchApply';

function makePlate(name: string, w: number, h: number, units: CadDocument['settings']['units'] = 'mm'): CadDocument {
  const doc = createBlankDocument(name);
  doc.settings.units = units;
  doc.entities.push({
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    closed: true,
    vertices: [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: h },
      { x: 0, y: h },
    ],
  });
  return doc;
}

describe('Unified batch Apply to Drawing for uploaded files (B2)', () => {
  it('appends cleaned Laser Clean file entities into an empty or populated drawing without mutating originals', () => {
    const src = makePlate('part_a.dxf', 120, 80, 'mm');
    // Add a text annotation that Laser Clean strips
    src.entities.push({
      ...makeBaseProps(src),
      id: createId(),
      type: 'text',
      position: { x: 10, y: 10 },
      text: 'NOTE',
      height: 5,
      rotation: 0,
      align: 'left',
    });
    const res = cleanDocumentForLaser(src, getDefaultLaserProfile());
    expect(res.kept.length).toBe(1);
    expect(res.removedTotal).toBe(1);

    // 1. Blank drawing adopts units and receives only the cleaned geometry
    const blank = createBlankDocument('Drawing1');
    blank.settings.units = 'in';
    const appliedBlank = appendLaserCleanupToDocument(blank, src, res);
    expect(appliedBlank.settings.units).toBe('mm');
    expect(appliedBlank.entities.length).toBe(1);
    expect(appliedBlank.entities[0].type).toBe('polyline');
    expect(appliedBlank.entities[0].id).not.toBe(src.entities[0].id);

    // 2. Populated inch drawing preserves its own entities and scales incoming mm part to inches
    const destIn = makePlate('Existing', 10, 10, 'in');
    const destBefore = JSON.stringify(destIn.entities);
    const appliedIn = appendLaserCleanupToDocument(destIn, src, res);
    expect(appliedIn.settings.units).toBe('in');
    expect(appliedIn.entities.length).toBe(2);
    expect(JSON.stringify(destIn.entities)).toBe(destBefore);
    const added = appliedIn.entities[1];
    expect(added.type).toBe('polyline');
    if (added.type === 'polyline') {
      const xs = added.vertices.map((v) => v.x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(120 / 25.4, 3);
    }
  });

  it('appends engraved file entities and engraving layer into the active drawing', () => {
    const src = makePlate('BRK-101.dxf', 200, 100, 'mm');
    const profile = { ...DEFAULT_ENGRAVE_PROFILE, layer: 'ENGRAVE', aci: 3 };
    const plan = planEngraving(src, { fileName: 'BRK-101.dxf', index: 1 }, profile);
    expect(plan.fits).toBe(true);

    const dest = makePlate('OpenDrawing', 50, 50, 'mm');
    const applied = appendEngraveToDocument(dest, src, plan, profile);
    expect(applied.entities.length).toBeGreaterThanOrEqual(3); // existing + imported plate + engraving
    expect(applied.layers.some((l) => l.name.toUpperCase() === 'ENGRAVE')).toBe(true);
    expect(applied.entities.some((e) => e.layer.toUpperCase() === 'ENGRAVE')).toBe(true);
    // Original entity untouched
    expect(applied.entities[0].id).toBe(dest.entities[0].id);
  });
});
