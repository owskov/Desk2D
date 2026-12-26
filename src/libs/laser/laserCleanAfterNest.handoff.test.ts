/**
 * Hand-off from core-pladerest-01 to core-laserrens-01 (Laser Clean). Red on udvikling before the »Sheets only« rule;
 * Laser Clean cleans what `laserDrawingScope` gives it, as the dialog does.
 * Flow: draw an L-shaped remnant on layer REST and two parts beside it -> NESTREMNANT -> Apply to Drawing -> LASERCLEAN
 * on the whole drawing. Laser Clean then (1) keeps the remnant outline and its hole as cuts, although the edge already
 * exists in the plate, and (2) keeps both the original parts and the packed copies, so every part is cut twice.
 * CNC (camOps.isNestStock + nestCopy) and AI -> Laser already leave both out.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { entityBBox } from '../core/entityOps';
import { nestParts2D } from '../cam/nestingEngine';
import { resolveNestRemnant } from '../cam/nestRemnant';
import { cleanDocumentForLaser, getDefaultLaserProfile } from './laserCleanup';
import { laserDrawingScope } from './laserNestScope';

function poly(doc: CadDocument, pts: Array<[number, number, number?]>, layer: string): CadEntity {
  return { ...makeBaseProps(doc), id: createId(), layer, type: 'polyline', closed: true, vertices: pts.map(([x, y, bulge]) => (bulge ? { x, y, bulge } : { x, y })) };
}

function nestedOnRemnant() {
  const doc = createBlankDocument('laserclean-after-remnant-nest', 'mm');
  for (const name of ['REST', 'CUT']) doc.layers.push({ ...doc.layers[0], name });
  const outline = poly(doc, [[0, 0], [470, 0, 0.4142], [520, 50], [520, 210], [300, 210], [300, 360], [0, 360]], 'REST');
  const hole: CadEntity = { ...makeBaseProps(doc), id: createId(), layer: 'REST', type: 'circle', center: { x: 150, y: 180 }, radius: 20 };
  const parts = [poly(doc, [[700, 0], [860, 0], [860, 110], [700, 110]], 'CUT'), poly(doc, [[900, 0], [1020, 0], [1020, 80], [900, 80]], 'CUT')];
  doc.entities.push(outline, hole, ...parts);
  const remnant = resolveNestRemnant(doc, outline.id);
  if (!remnant.ok) throw new Error('remnant not resolved');
  const res = nestParts2D(doc, parts.map((p) => p.id), { sheetWidth: 520, sheetHeight: 360, spacing: 5, sheetMargin: 5, quality: 'fast', sheetContour: remnant.contour, drawSheetFrames: true });
  expect(res.placedCount).toBe(2);
  return res.doc;
}

const sizes = (doc: CadDocument, sheetsOnly = true) => {
  const scope = laserDrawingScope(doc, new Set(), sheetsOnly);
  return cleanDocumentForLaser(doc, getDefaultLaserProfile(), { scopeIds: scope ? new Set(scope) : null }).kept.map((e) => {
    const b = entityBBox(e, doc);
    return `${Math.round(b.maxX - b.minX)}x${Math.round(b.maxY - b.minY)}`;
  });
};

describe('Laser Clean after NESTREMNANT -> Apply to Drawing', () => {
  it('does not cut the remnant edge or its hole (the plate already has them)', () => {
    const kept = sizes(nestedOnRemnant());
    expect(kept).not.toContain('520x360');
    expect(kept).not.toContain('40x40');
  });

  it('cuts each part once, not the original and the packed copy', () => {
    const kept = sizes(nestedOnRemnant());
    expect(kept.filter((s) => s === '160x110' || s === '110x160')).toHaveLength(1);
    expect(kept.filter((s) => s === '120x80' || s === '80x120')).toHaveLength(1);
  });

  it('keeps everything when the user chooses the whole drawing', () => {
    const kept = sizes(nestedOnRemnant(), false);
    expect(kept).toContain('520x360');
    expect(kept.filter((s) => s === '160x110' || s === '110x160')).toHaveLength(2);
  });
});
