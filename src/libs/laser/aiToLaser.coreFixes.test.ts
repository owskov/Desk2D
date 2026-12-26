/**
 * bank-f-002-05: the two Core (Preview off) changes to Illustrator → Laser that came with Laser-Heal and are kept
 * because each one corrects a wrong result. Each test fails on udvikling 77ad105af. Synthetic drawings only.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, type CadDocument, type CadEntity, type PolylineEntity, type TextEntity } from '@core/index';
import { applyAiLaserToDocument, getAiLaserPreset, prepareAiForLaser } from './aiToLaser';
import { applyAiLaserKeepingLeftOut, prepareAiForLaserWithText } from './aiLaserText';

const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true } as const;
const poly = (pts: Array<[number, number]>, closed: boolean, layer = '0'): PolylineEntity =>
  ({ ...base, id: createId(), type: 'polyline', layer, closed, vertices: pts.map(([x, y]) => ({ x, y })) }) as PolylineEntity;
const rect = (x: number, y: number, w: number, h: number): PolylineEntity => poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true);
function docWith(entities: CadEntity[]): CadDocument {
  const doc = createBlankDocument('Core', 'mm');
  doc.entities = entities;
  return doc;
}
const width = (doc: { preview: { cutBBox?: { minX: number; maxX: number } | null; outputBBox?: { minX: number; maxX: number } | null } }) => {
  const b = doc.preview.cutBBox ?? doc.preview.outputBBox;
  return b ? b.maxX - b.minX : 0;
};
const xsOf = (entities: readonly CadEntity[]) =>
  entities.filter((e) => e.layer === 'CUT').flatMap((e) => (e as PolylineEntity).vertices.map((v) => v.x));

describe('Illustrator → Laser in Core: target width', () => {
  it('the finished part has the typed width when a repair removes something that widened the drawing', () => {
    // A 100 mm plate and a 0.01 mm loose stroke 300 mm away. The stroke is removed as a micro-segment after the
    // drawing was scaled, so scaling once by the whole drawing gave a 37.5 mm part (udvikling); the target is 150 mm.
    const doc = docWith([rect(0, 0, 100, 60), poly([[400, 0], [400.01, 0]], false)]);
    const res = prepareAiForLaser(doc, { ...getAiLaserPreset('auto'), targetWidthMm: 150 });
    expect(width(res)).toBeCloseTo(150, 2);
    expect(res.warnings.some((w) => /Target width/.test(w))).toBe(false);
  });

  it('a drawing that already reaches the width in one pass is unchanged', () => {
    const doc = docWith([rect(0, 0, 100, 60), rect(20, 20, 10, 10)]);
    const res = prepareAiForLaser(doc, { ...getAiLaserPreset('auto'), targetWidthMm: 150 });
    expect(width(res)).toBeCloseTo(150, 6);
  });
});

describe('Illustrator → Laser in Core: Apply of an added file', () => {
  it('an added file goes beside the drawing that is open, not on top of it', () => {
    const added = prepareAiForLaser(docWith([rect(0, 0, 80, 80)]), getAiLaserPreset('auto'));
    const out = applyAiLaserToDocument(docWith([rect(0, 0, 140, 90)]), added, { append: true, placeBeside: true });
    const cut = out.entities.filter((e) => e.layer === 'CUT');
    expect(cut).toHaveLength(1);
    expect(Math.min(...xsOf(cut))).toBeGreaterThan(140);
  });

  it('Apply on the open drawing keeps the laser output where the part is, also when texts stay on the drawing', () => {
    // The texts that are not put into the laser file stay on the drawing; the plate must stay under them.
    const label = { ...base, id: createId(), type: 'text', layer: 'NOTES', position: { x: 10, y: 70 }, text: 'PLATE A', height: 5, rotation: 0, align: 'left' } as TextEntity;
    const doc = docWith([rect(0, 0, 100, 60), label]);
    const res = prepareAiForLaserWithText(doc, { ...getAiLaserPreset('auto'), engraveTextLayers: [] }, null, 'en');
    const out = applyAiLaserKeepingLeftOut(doc, res, { scopeIds: null, append: false });
    expect(out.entities.some((e) => e.type === 'text')).toBe(true);
    const xs = xsOf(out.entities);
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.max(...xs)).toBeCloseTo(100, 6);
  });
});
