/**
 * laserclean-rester-02: the gap closing in Laser Studio (laserstudio-gab-01) and the overlap/stub cleanup plus the
 * unit fix (laserclean-rester-01) together. An 8 x 5 in plate drawn as loose lines with small gaps, a line partly on
 * top of the bottom edge and a 0.001 in stub gives one closed outer edge, the right outer size and the same unit —
 * in Laser Studio (Apply to drawing) and in Laser Clean. Synthetic drawing only.
 */
import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import { createBlankDocument, createId, type CadDocument, type CadEntity, type PolylineEntity } from '@core/index';
import { getAiLaserPreset } from './aiToLaser';
import { applyAiLaserKeepingLeftOut, prepareAiForLaserWithText, type AiLaserTextOptions } from './aiLaserText';
import { applyLaserCleanupToDocument, cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from './laserCleanup';

const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true } as const;
const line = (x1: number, y1: number, x2: number, y2: number): CadEntity =>
  ({ ...base, id: createId(), type: 'line', layer: 'CUT', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;
const circle = (x: number, y: number, r: number): CadEntity =>
  ({ ...base, id: createId(), type: 'circle', layer: 'CUT', center: { x, y }, radius: r }) as CadEntity;

/** 8 x 5 in. Corner gaps 0.005 in (0.127 mm) and 0.012 in (0.305 mm), both within the 0.5 mm "Close gaps". */
function plate(): CadDocument {
  const doc = createBlankDocument('Plate', 'in');
  doc.settings = { ...doc.settings, textHeight: 0.125, gridSpacing: 1, hatchScale: 0.25 };
  doc.dimStyle = { ...doc.dimStyle, textHeight: 0.125, arrowSize: 0.125 };
  doc.layers.push({ name: 'CUT', color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
  doc.entities = [
    line(0, 0, 8, 0),
    line(8, 0.005, 8, 5),
    line(8, 5, 0.012, 5),
    line(0, 5, 0, 0),
    line(2, 0, 6, 0), // partly on top of the bottom edge
    line(8, 2.5, 8.001, 2.5), // 0.001 in stub on the right edge
    circle(4, 2.5, 0.25),
  ];
  return doc;
}

const closedPolys = (entities: readonly CadEntity[]) => entities.filter((e): e is PolylineEntity => e.type === 'polyline' && e.closed);
const box = (p: PolylineEntity) => {
  const xs = p.vertices.map((v) => v.x);
  const ys = p.vertices.map((v) => v.y);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
};
const outer = (entities: readonly CadEntity[]) => closedPolys(entities).sort((a, b) => box(b).w * box(b).h - box(a).w * box(a).h)[0];

describe('Inch plate with small gaps, a partial overlap and a short stub', () => {
  it('Laser Studio: one closed outer edge of 8 x 5 in, the hole once, and Apply keeps inches', () => {
    const doc = plate();
    const before = structuredClone({ settings: doc.settings, dimStyle: doc.dimStyle });
    const options: AiLaserTextOptions = { ...getAiLaserPreset('auto'), engraveTextLayers: [] };
    const res = prepareAiForLaserWithText(doc, options, null, 'en');
    expect(res.ready).toBe(true);
    expect(res.stats.widthMm).toBeCloseTo(8 * 25.4, 0);
    expect(res.stats.heightMm).toBeCloseTo(5 * 25.4, 0);
    const out = applyAiLaserKeepingLeftOut(doc, res, { scopeIds: null, append: false });
    expect(out.settings).toEqual(before.settings);
    expect(out.dimStyle).toEqual(before.dimStyle);
    const cut = out.entities.filter((e) => e.layer === 'CUT');
    expect(closedPolys(cut)).toHaveLength(1);
    expect(cut.filter((e) => e.type === 'circle')).toHaveLength(1);
    expect(cut.filter((e) => e.type === 'line' || (e.type === 'polyline' && !e.closed))).toHaveLength(0);
    const b = box(outer(cut));
    expect(b.w).toBeCloseTo(8, 2);
    expect(b.h).toBeCloseTo(5, 2);
  });

  it('Laser Clean: the overlap is cut once, the stub goes, the gaps close at 0.5 mm, and the drawing stays in inches', () => {
    const doc = plate();
    const before = structuredClone({ settings: doc.settings, dimStyle: doc.dimStyle });
    const profile = { ...getDefaultLaserProfile(), joinToleranceMm: 0.5 };
    const r = cleanDocumentForLaser(doc, profile);
    expect(r.overlaps).toBe(0);
    expect(r.openContours).toBe(0);
    expect(closedPolys(r.kept)).toHaveLength(1);
    expect(r.kept.filter((e) => e.type === 'circle')).toHaveLength(1);
    const b = box(outer(r.kept));
    expect(b.w).toBeCloseTo(8, 2);
    expect(b.h).toBeCloseTo(5, 2);
    // The finished DXF: inches ($INSUNITS 1), one closed outline and the hole, same outer size.
    const text = writeLaserDxf(r, profile.output).text;
    expect(text).toMatch(/\$INSUNITS\r?\n\s*70\r?\n\s*1\r?\n/);
    const saved = parseDxf(text, 'plate.dxf').entities;
    expect(closedPolys(saved)).toHaveLength(1);
    expect(box(outer(saved)).w).toBeCloseTo(8, 2);
    // Apply keeps the unit and every drawing setting; the drawing before Apply is untouched (one Undo).
    const original = structuredClone(doc);
    const applied = applyLaserCleanupToDocument(doc, r);
    expect(doc).toEqual(original);
    expect(applied.settings).toEqual(before.settings);
    expect(applied.dimStyle).toEqual(before.dimStyle);
    expect(closedPolys(applied.entities)).toHaveLength(1);
  });
});
