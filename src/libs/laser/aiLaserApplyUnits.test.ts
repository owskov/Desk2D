/**
 * laserclean-rester-01 (B): »Apply to drawing« in Illustrator → Laser keeps the drawing's unit, size, dimension
 * style, texts, arrows, grid and hatch scale, also when nothing is left out. The path with a left-out object did
 * this right already; both paths must give the same drawing settings and the same part size. Synthetic drawings only.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, type CadDocument, type CadEntity, type CadUnit, type PolylineEntity, type TextEntity } from '@core/index';
import { getAiLaserPreset } from './aiToLaser';
import { aiLaserLeftOutCount, applyAiLaserKeepingLeftOut, prepareAiForLaserWithText, type AiLaserTextOptions } from './aiLaserText';
import { applyLaserHealPlan, createLaserHealPlan } from './laserHeal';

const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true } as const;
const rect = (x: number, y: number, w: number, h: number): PolylineEntity =>
  ({ ...base, id: createId(), type: 'polyline', layer: '0', closed: true, vertices: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] }) as PolylineEntity;

/** A 10 × 6 part with a 2 × 1 hole, in the drawing's own unit, with that unit's own text, arrow, grid and hatch sizes. */
function part(units: CadUnit, withNote: boolean): CadDocument {
  const doc = createBlankDocument('Plate', units);
  const s = units === 'mm' ? 2.5 : units === 'in' ? 0.125 : 0.01;
  doc.settings = {
    ...doc.settings,
    textHeight: s,
    hatchScale: units === 'mm' ? 1 : 0.25,
    gridSpacing: units === 'mm' ? 10 : 1,
  };
  doc.dimStyle = { ...doc.dimStyle, textHeight: s, arrowSize: s };
  const entities: CadEntity[] = [rect(0, 0, 10, 6), rect(4, 2, 2, 1)];
  if (withNote) {
    entities.push({ ...base, id: createId(), type: 'text', layer: 'NOTES', position: { x: 0, y: 7 }, text: 'PLATE A', height: s, rotation: 0, align: 'left' } as TextEntity);
  }
  doc.entities = entities;
  return doc;
}

const cutBox = (doc: CadDocument) => {
  const pts = doc.entities.filter((e) => e.layer === 'CUT').flatMap((e) => (e as PolylineEntity).vertices);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
};

function apply(units: CadUnit, withNote: boolean) {
  const doc = part(units, withNote);
  const before = structuredClone({ settings: doc.settings, dimStyle: doc.dimStyle });
  const res = prepareAiForLaserWithText(doc, { ...getAiLaserPreset('auto'), engraveTextLayers: [] }, null, 'en');
  expect(aiLaserLeftOutCount(res)).toBe(withNote ? 1 : 0);
  const out = applyAiLaserKeepingLeftOut(doc, res, { scopeIds: null, append: false });
  return { before, out };
}

describe('Illustrator → Laser: Apply to drawing keeps the drawing unit', () => {
  for (const units of ['mm', 'in', 'ft'] as const) {
    it(`${units}: nothing left out keeps unit, size and every drawing setting`, () => {
      const { before, out } = apply(units, false);
      expect(out.settings.units).toBe(units);
      expect(out.settings).toEqual(before.settings);
      expect(out.dimStyle).toEqual(before.dimStyle);
      const box = cutBox(out);
      expect(box.w).toBeCloseTo(10, 6);
      expect(box.h).toBeCloseTo(6, 6);
    });

    it(`${units}: nothing left out gives the same drawing as the path where an object is left out`, () => {
      const plain = apply(units, false).out;
      const withNote = apply(units, true).out;
      expect(withNote.entities.some((e) => e.type === 'text')).toBe(true);
      expect(plain.settings).toEqual(withNote.settings);
      expect(plain.dimStyle).toEqual(withNote.dimStyle);
      expect(cutBox(plain)).toEqual(cutBox(withNote));
    });
  }
});

/**
 * Laser-Heal's »Apply plan to drawing« uses the same Apply (finde-fejl-20261226-1025): a 6 × 4 in plate became mm
 * (5.906 in → 150 mm, $INSUNITS=4). It keeps the drawing's unit, size and settings too, and the drawing before
 * Apply is untouched, so one Undo brings it back.
 */
describe('Laser-Heal: Apply plan to drawing keeps the drawing unit', () => {
  const line = (x1: number, y1: number, x2: number, y2: number): CadEntity =>
    ({ ...base, id: createId(), type: 'line', layer: '0', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;
  const circle = (x: number, y: number, r: number): CadEntity =>
    ({ ...base, id: createId(), type: 'circle', layer: '0', center: { x, y }, radius: r }) as CadEntity;
  for (const units of ['in', 'ft'] as const) {
    it(`${units}: a messy plate is healed in its own unit; the drawing before Apply is untouched`, () => {
      const k = units === 'in' ? 1 : 1 / 12;
      const doc = part(units, false);
      // 6 × 4 in plate drawn as loose lines with a doubled bottom edge, a Ø0.8 in hole and a dust speck.
      doc.entities = [
        line(0, 0, 6 * k, 0), line(6 * k, 0, 6 * k, 4 * k), line(6 * k, 4 * k, 0, 4 * k), line(0, 4 * k, 0, 0),
        line(0, 0, 6 * k, 0),
        circle(2 * k, 2 * k, 0.4 * k),
        circle(4 * k, 2 * k, 0.0002 * k),
      ];
      const original = structuredClone(doc);
      // Like the studio: the plan is applied to the options first, then the chosen engrave-text layers (none here).
      const options: AiLaserTextOptions = { ...applyLaserHealPlan(getAiLaserPreset('auto'), createLaserHealPlan(), true), engraveTextLayers: [] };
      const res = prepareAiForLaserWithText(doc, options, null, 'en');
      const out = applyAiLaserKeepingLeftOut(doc, res, { scopeIds: null, append: false });
      expect(doc).toEqual(original);
      expect(out.settings).toEqual(original.settings);
      expect(out.dimStyle).toEqual(original.dimStyle);
      const xs: number[] = [];
      const ys: number[] = [];
      let hole = 0;
      for (const e of out.entities.filter((x) => x.layer === 'CUT')) {
        if (e.type === 'circle') {
          xs.push(e.center.x - e.radius, e.center.x + e.radius);
          ys.push(e.center.y - e.radius, e.center.y + e.radius);
          if (Math.abs(e.radius - 0.4 * k) < 1e-6 * k) hole++;
        } else if (e.type === 'polyline') {
          for (const v of e.vertices) { xs.push(v.x); ys.push(v.y); }
        } else if (e.type === 'line') {
          xs.push(e.p1.x, e.p2.x);
          ys.push(e.p1.y, e.p2.y);
        }
      }
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(6 * k, 6);
      expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(4 * k, 6);
      expect(hole).toBe(1);
    });
  }
});
