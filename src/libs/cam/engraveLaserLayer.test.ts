/**
 * graveringsramme-konflikt-01: Engrave name (ENGRAVETEXT) on a drawing prepared for laser.
 *
 * finde-ux-20261225-1855 K7 and finde-ux-20261225-0501 K3 on synthetic plates: a frame on the engraving layer is a
 * mark, not a cut; the engraved text takes the layer's colour; the height shown is the height the text gets.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, layerColorAci, type CadDocument, type CadEntity, type Layer } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { AI_LASER_LAYER_STYLES, applyAiLaserToDocument, getAiLaserPreset, prepareAiForLaser } from '../laser/aiToLaser';
import { isLaserPreparedDoc, LASER_PREPARED_LAYERS } from '../laser/laserPrepared';
import { applyEngravePlan, DEFAULT_ENGRAVE_PROFILE, planEngraving, sanitizeEngraveProfile, type EngraveProfile } from './engraveText';

const base = { color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const layer = (name: string, color = '#ffffff'): Layer => ({ name, color, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
const box = (id: string, lay: string, x0: number, y0: number, x1: number, y1: number): CadEntity =>
  ({ ...base, id, layer: lay, type: 'polyline', closed: true, vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] }) as CadEntity;

/** A name plate as it comes from a drawing program: plate outline, one hole, and an engraved frame inside the plate. */
function namePlate(units: 'mm' | 'in' = 'mm'): CadDocument {
  const k = units === 'in' ? 1 / 25.4 : 1;
  const doc = createBlankDocument('skilt', units);
  doc.layers.push(layer('Plade'), layer('Gravering'));
  doc.entities = [
    box('plate', 'Plade', 0, 0, 120 * k, 60 * k),
    { ...base, id: 'hole', layer: 'Plade', type: 'circle', center: { x: 8 * k, y: 30 * k }, radius: 2.5 * k } as CadEntity,
    box('frame', 'Gravering', 16 * k, 6 * k, 114 * k, 54 * k),
  ];
  return doc;
}

/** The same plate after AI → Laser: CUT (red) and ENGRAVE (green) layers. */
function laserReady(units: 'mm' | 'in' = 'mm'): CadDocument {
  const src = namePlate(units);
  const result = prepareAiForLaser(src, getAiLaserPreset('auto'), null, 'en');
  return applyAiLaserToDocument(src, result);
}

const profile = (p: Partial<EngraveProfile> = {}) => sanitizeEngraveProfile({ ...DEFAULT_ENGRAVE_PROFILE, textHeightMm: 8, ...p });

describe('graveringsramme-konflikt-01 · engraving layer of a laser-ready drawing', () => {
  it('AI → Laser puts the frame on a green ENGRAVE layer and the plate on CUT', () => {
    const doc = laserReady();
    const eng = doc.layers.find((l) => l.name === 'ENGRAVE');
    expect(eng && layerColorAci(eng)).toBe(3);
    expect(doc.entities.filter((e) => e.layer === 'ENGRAVE').length).toBe(1);
    expect(doc.entities.filter((e) => e.layer === 'CUT').length).toBe(2);
  });

  for (const units of ['mm', 'in'] as const) {
    it(`a frame on the ENGRAVE layer is a mark, not a layer conflict (${units})`, () => {
      const doc = laserReady(units);
      const plan = planEngraving(doc, { fileName: 'Skilt', index: 1, textOverride: 'RUM 101' }, profile());
      expect(plan.status).not.toBe('layer-conflict');
      expect(plan.fits).toBe(true);
      expect(plan.marksByLayerName).toBe(true);
      // Only a note in the row, not a warning that sends the row to "To check".
      expect(plan.warnings).toEqual([]);
      // The text sits inside the frame (16..114 × 6..54 mm) and keeps clear of it.
      const k = units === 'in' ? 1 / 25.4 : 1;
      for (const q of plan.box) {
        expect(q.x).toBeGreaterThan(16 * k);
        expect(q.x).toBeLessThan(114 * k);
        expect(q.y).toBeGreaterThan(6 * k);
        expect(q.y).toBeLessThan(54 * k);
      }
      const out = applyEngravePlan(doc, plan, profile()).doc;
      // The frame and the cut layer are unchanged.
      const cutBefore = JSON.stringify(doc.entities.filter((e) => e.layer === 'CUT'));
      expect(JSON.stringify(out.entities.filter((e) => e.layer === 'CUT'))).toBe(cutBefore);
      expect(out.entities.some((e) => e.id === doc.entities.find((x) => x.layer === 'ENGRAVE')!.id)).toBe(true);
    });
  }

  it('a frame on a layer that is not named for engraving still asks', () => {
    const doc = laserReady();
    doc.layers.push(layer('LAG1'));
    doc.entities = doc.entities.map((e) => (e.layer === 'ENGRAVE' ? { ...e, layer: 'LAG1' } : e));
    const plan = planEngraving(doc, { fileName: 'Skilt', index: 1, textOverride: 'RUM 101' }, profile({ layer: 'LAG1' }));
    expect(plan.status).toBe('layer-conflict');
    expect(plan.conflictConfirmable).toBe(true);
    // A cut layer is never guessed to be an engraving layer.
    expect(planEngraving(doc, { fileName: 'Skilt', index: 1, textOverride: 'RUM 101' }, profile({ layer: 'CUT' })).status).toBe('layer-conflict');
  });

  it('a hole or a shape outside the part on the engraving layer still asks as today', () => {
    const doc = laserReady();
    // A small circle could be a cut hole drawn on the wrong layer: it is confirmed by the user, as before.
    doc.entities.push({ ...base, id: 'eng-dot', layer: 'ENGRAVE', type: 'circle', center: { x: 112, y: 3 }, radius: 1 } as CadEntity);
    const dot = planEngraving(doc, { fileName: 'Skilt', index: 1, textOverride: 'RUM 101' }, profile());
    expect(dot.status).toBe('layer-conflict');
    expect(dot.conflictConfirmable).toBe(true);
    // A closed shape outside every cut part may be a part of its own: it blocks.
    doc.entities = doc.entities.filter((e) => e.id !== 'eng-dot');
    doc.entities.push(box('eng-part', 'ENGRAVE', 140, 0, 180, 30));
    const plan = planEngraving(doc, { fileName: 'Skilt', index: 1, textOverride: 'RUM 101' }, profile());
    expect(plan.status).toBe('layer-conflict');
    expect(plan.conflictConfirmable).toBe(false);
  });

  for (const output of ['text', 'polylines'] as const) {
    it(`engraved ${output} takes the colour of the existing layer (one colour per layer)`, () => {
      const doc = laserReady();
      const p = profile({ output });
      const plan = planEngraving(doc, { fileName: 'Skilt', index: 1, textOverride: 'RUM 101' }, p);
      expect(plan.fits).toBe(true);
      expect(plan.warnings.join(' ')).not.toMatch(/already exists with colour/);
      const saved = parseDxf(writeDxf(applyEngravePlan(doc, plan, p).doc), 'out');
      const eng = saved.entities.filter((e) => e.layer === 'ENGRAVE');
      expect(eng.length).toBeGreaterThan(1);
      const engLayer = saved.layers.find((l) => l.name === 'ENGRAVE')!;
      expect(layerColorAci(engLayer)).toBe(3);
      const colours = new Set(eng.map((e) => (e.colorAci ?? layerColorAci(engLayer))));
      expect([...colours]).toEqual([3]);
    });
  }

  it('a pen the user chose stays', () => {
    const doc = laserReady();
    const p = sanitizeEngraveProfile({ ...profile(), aci: 6, penFromLayer: false });
    const plan = planEngraving(doc, { fileName: 'Skilt', index: 1, textOverride: 'RUM 101' }, p);
    const out = applyEngravePlan(doc, plan, p).doc;
    const added = out.entities.filter((e) => e.layer === 'ENGRAVE' && !doc.entities.some((d) => d.id === e.id));
    expect(added.length).toBeGreaterThan(0);
    expect(new Set(added.map((e) => e.colorAci))).toEqual(new Set([6]));
  });

  it('a new engraving layer gets the profile pen', () => {
    const doc = namePlate();
    doc.entities = doc.entities.filter((e) => e.layer !== 'Gravering');
    const p = profile({ layer: 'MARK_TEXT' });
    const plan = planEngraving(doc, { fileName: 'Skilt', index: 1, textOverride: 'RUM 101' }, p);
    const out = applyEngravePlan(doc, plan, p).doc;
    expect(layerColorAci(out.layers.find((l) => l.name === 'MARK_TEXT')!)).toBe(DEFAULT_ENGRAVE_PROFILE.aci);
  });
});

describe('graveringsramme-konflikt-01 · Export DXF points to the laser file', () => {
  it('knows a drawing prepared by AI → Laser, and not an ordinary drawing', () => {
    expect(isLaserPreparedDoc(laserReady())).toBe(true);
    expect(isLaserPreparedDoc(laserReady('in'))).toBe(true);
    expect(isLaserPreparedDoc(namePlate())).toBe(false);
    // A layer that is only called CUT, in another colour, is an ordinary drawing.
    const plain = namePlate();
    plain.layers.push(layer('CUT', '#ffffff'));
    plain.entities = plain.entities.map((e) => ({ ...e, layer: 'CUT' }));
    expect(isLaserPreparedDoc(plain)).toBe(false);
  });

  it('repeats the layer names and pens of AI → Laser exactly', () => {
    expect(LASER_PREPARED_LAYERS).toEqual(Object.fromEntries(Object.values(AI_LASER_LAYER_STYLES).map((s) => [s.name, s.aci])));
  });
});

describe('graveringsramme-konflikt-01 · saved DXF measured', () => {
  for (const units of ['mm', 'in'] as const) {
    for (const output of ['text', 'polylines'] as const) {
      it(`layer, colour, height, number of lines and an unchanged cut layer (${units}, ${output})`, () => {
        const doc = laserReady(units);
        const p = profile({ output, textHeightMm: 60 });
        const plan = planEngraving(doc, { fileName: 'RUM-101.dxf', index: 1 }, p);
        expect(plan.status).toBe('scaled');
        const toMm = units === 'in' ? 25.4 : 1;
        const shownMm = plan.height * toMm;
        expect(shownMm).toBeLessThan(60);
        const dxf = writeDxf(applyEngravePlan(doc, plan, p).doc);
        const saved = parseDxf(dxf, 'out');
        expect(saved.settings.units).toBe(units);
        const engLayer = saved.layers.find((l) => l.name === 'ENGRAVE')!;
        expect(layerColorAci(engLayer)).toBe(3);
        const eng = saved.entities.filter((e) => e.layer === 'ENGRAVE');
        // Pen 3 on every ENGRAVE object in the file (group 62), the frame from AI → Laser and the new engraving alike.
        const pens = [...dxf.matchAll(/\n\s*8\r?\n\s*ENGRAVE\r?\n(?:\s*\d+\r?\n[^\n]*\n)*?\s*62\r?\n\s*(\d+)/g)].map((m) => Number(m[1]));
        expect(pens.length).toBe(eng.length);
        expect(new Set(pens)).toEqual(new Set([3]));
        // The true colour too: one colour on the layer also for a program that reads true colours (#22c55e).
        expect(new Set(eng.map((e) => e.color.toLowerCase()))).toEqual(new Set([engLayer.color.toLowerCase()]));
        expect(engLayer.color.toLowerCase()).toBe('#22c55e');
        expect((dxf.match(/\n\s*420\r?\n\s*2278750\r?\n/g) ?? []).length).toBeGreaterThan(output === 'text' ? 2 : 3);
        const added = eng.filter((e) => e.type !== 'polyline' || !e.closed);
        if (output === 'text') {
          expect(added.map((e) => e.type)).toEqual(['text']);
          expect((added[0] as { height: number }).height * toMm).toBeCloseTo(shownMm, 6);
        } else {
          expect(added.length).toBe(plan.strokes.filter((s) => s.length >= 2).length);
          const ys = added.flatMap((e) => (e.type === 'polyline' ? e.vertices.map((v) => v.y) : []));
          expect((Math.max(...ys) - Math.min(...ys)) * toMm).toBeCloseTo(shownMm, 1);
        }
        const cut = (d: CadDocument) => d.entities.filter((e) => e.layer === 'CUT').map((e) => JSON.stringify({ ...e, id: '' }));
        expect(cut(saved)).toEqual(cut(parseDxf(writeDxf(doc), 'before')));
      });
    }
  }
});
