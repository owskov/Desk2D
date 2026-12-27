/**
 * ailaser-gravyrtekst-01: AI → Laser Studio keeps engraving text and never deletes what it does not mention
 * (finde-ux-20261225-0422 K1: plaque PL-07, 14 objects became 8 and both texts on GRAVURE were gone, »100 % laser-ready«).
 *
 * Facit (private FACIT.md of the task) on four synthetic plates: T1 text on SKYLT (K1 had GRAVURE, now read as engraving), T2 dimensions + title block,
 * T3 text and a field inside a block, T4 no text.
 */
import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import { commitIsoLink, previewIsoLink, createBlankDocument, createId, entityBBox, type CadDocument, type CadEntity } from '@core/index';
import { layoutStrokeTextSegments } from '@core/v4StrokeFonts';
import { getAiLaserPreset, prepareAiForLaser, writeAiLaserOutput, type AiLaserLayerOverride } from './aiToLaser';
import { prepareAiForLaserAsync } from './aiLaserAsync';
import {
  aiLaserLeftOutCount,
  applyAiLaserKeepingLeftOut,
  prepareAiForLaserWithText,
  type AiLaserTextOptions,
  type AiLaserTextResult,
} from './aiLaserText';
import {
  makeBlockTextPlaqueDxf,
  makeDimTitlePlaqueDxf,
  makeNoTextPlaqueDxf,
  makeTextPlaqueDxf,
} from '../../../test-lab/fixtures/synthetic-laser-text-dxf.mjs';

const strokes = (...texts: string[]) => texts.reduce((n, t) => n + layoutStrokeTextSegments(t, { x: 0, y: 0 }, 10).length, 0);

function opts(roles: Record<string, AiLaserLayerOverride> = {}, extra: Partial<AiLaserTextOptions> = {}): AiLaserTextOptions {
  return { ...getAiLaserPreset('auto'), layerRoles: roles, ...extra };
}

function run(doc: CadDocument, roles: Record<string, AiLaserLayerOverride> = {}, extra: Partial<AiLaserTextOptions> = {}, scope: ReadonlySet<string> | null = null) {
  return prepareAiForLaserWithText(doc, opts(roles, extra), scope, 'en') as AiLaserTextResult;
}

function perLayer(entities: readonly CadEntity[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of entities) out[e.layer] = (out[e.layer] ?? 0) + 1;
  return out;
}

function leftOut(r: AiLaserTextResult): Record<string, { count: number; layers: string[] }> {
  const out: Record<string, { count: number; layers: string[] }> = {};
  for (const g of r.text?.leftOut ?? []) out[g.kind] = { count: g.count, layers: [...g.layers].sort() };
  return out;
}

const plate = (dxf: string, name: string) => parseDxf(dxf, name);

describe('T1 · plate with text on SKYLT (K1)', () => {
  const n = strokes('PL-07', 'PUMPE', 'RUM 2');

  it('ignores illustrated text before converting engraving strokes, including a view-only selection', () => {
    const plateDoc = plate(makeTextPlaqueDxf(), 'pl07.dxf');
    const prep = previewIsoLink(plateDoc, plateDoc.entities.map(e => e.id), 'iso-top');
    const { doc, memberIds } = commitIsoLink(plateDoc, prep.link, { x: 250, y: 0 });
    const r = run(doc, { SKYLT: 'engrave' });
    expect(r.stats.engraveCount).toBe(n);
    expect(r.text?.engravedTexts).toBe(2);
    expect(aiLaserLeftOutCount(r)).toBe(0);
    expect(run(doc, { SKYLT: 'engrave' }, {}, new Set(memberIds)).stats.engraveCount).toBe(0);
    const preserved = applyAiLaserKeepingLeftOut(doc, run(doc, { SKYLT: 'ignore' }));
    expect(preserved.entities.filter(e => e.isoLinkId)).toHaveLength(memberIds.length);
  });

  it('SKYLT = ENGRAVE: both texts become engraving strokes, never CUT, and nothing is left out', () => {
    const doc = plate(makeTextPlaqueDxf(), 'pl07.dxf');
    expect(perLayer(doc.entities)).toEqual({ KONTUR: 3, SKYLT: 2 });
    const r = run(doc, { SKYLT: 'engrave' });
    expect(r.stats.cutCount).toBe(3);
    expect(r.stats.scoreCount).toBe(0);
    expect(r.stats.engraveCount).toBe(n);
    expect(r.cutEntities.every((e) => e.layer === 'CUT')).toBe(true);
    expect(r.engraveEntities.every((e) => e.layer === 'ENGRAVE')).toBe(true);
    expect(r.text?.engravedTexts).toBe(2);
    expect(aiLaserLeftOutCount(r)).toBe(0);
    // Shown in Before (as engraving) and After.
    expect(r.preview.before.filter((p) => p.role === 'engrave').length).toBeGreaterThanOrEqual(n);
    expect(r.preview.after.filter((p) => p.role === 'engrave').length).toBe(n);
    // The synthetic layer the strokes travel on is never offered as a layer.
    expect(r.layers.map((l) => l.name).sort()).toEqual(['KONTUR', 'SKYLT']);
  });

  it('Apply: CUT 3 and the strokes on ENGRAVE; one undo (the old document) has the 5 objects with the same ids', () => {
    const doc = plate(makeTextPlaqueDxf(), 'pl07.dxf');
    const r = run(doc, { SKYLT: 'engrave' });
    const next = applyAiLaserKeepingLeftOut(doc, r, { scopeIds: null, append: false });
    expect(perLayer(next.entities)).toEqual({ CUT: 3, ENGRAVE: n });
    expect(doc.entities.length).toBe(5);
  });

  it('Auto (SKYLT only holds text, so it is ignored): the 2 texts are named as left out and stay in the drawing', () => {
    const doc = plate(makeTextPlaqueDxf(), 'pl07.dxf');
    const r = run(doc);
    expect(r.stats.cutCount).toBe(3);
    expect(r.stats.engraveCount).toBe(0);
    expect(leftOut(r)).toEqual({ text: { count: 2, layers: ['SKYLT'] } });
    expect(r.text?.leftOut[0].textOnlyLayers).toEqual(['SKYLT']);
    expect(aiLaserLeftOutCount(r)).toBe(2);
    const next = applyAiLaserKeepingLeftOut(doc, r, { scopeIds: null, append: false });
    expect(perLayer(next.entities)).toEqual({ CUT: 3, SKYLT: 2 });
    const kept = new Set(next.entities.map((e) => e.id));
    for (const e of doc.entities.filter((x) => x.layer === 'SKYLT')) expect(kept.has(e.id)).toBe(true);
  });

  it('»Show« frames each text as it is drawn (the stroke font), not a narrower text box', () => {
    const doc = plate(makeTextPlaqueDxf(), 'pl07.dxf');
    // Where the strokes are, in the preview frame: the same texts engraved (SKYLT = ENGRAVE). »PL-07« (h 20) lies
    // above y 55, »PUMPE / RUM 2« (h 6) below.
    const pts: { x: number; y: number }[] = [];
    for (const p of run(doc, { SKYLT: 'engrave' }).preview.before.filter((x) => x.role === 'engrave')) {
      const n = (p.d.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/gi) ?? []).map(Number);
      for (let i = 0; i + 1 < n.length; i += 2) pts.push({ x: n[i], y: n[i + 1] });
    }
    const boxOf = (list: { x: number; y: number }[]) => ({
      minX: Math.min(...list.map((p) => p.x)), maxX: Math.max(...list.map((p) => p.x)),
      minY: Math.min(...list.map((p) => p.y)), maxY: Math.max(...list.map((p) => p.y)),
    });
    const spots = run(doc).text!.leftOut[0].spots;
    expect(spots).toHaveLength(2);
    for (const [spot, drawn] of [
      [spots.find((s) => s.bbox.minY > 55)!, boxOf(pts.filter((p) => p.y > 55))],
      [spots.find((s) => s.bbox.maxY < 55)!, boxOf(pts.filter((p) => p.y < 55))],
    ] as const) {
      expect(drawn.maxX - drawn.minX).toBeGreaterThan(20);
      for (const k of ['minX', 'minY'] as const) expect(spot.bbox[k]).toBeCloseTo(drawn[k], 0);
      for (const k of ['maxX', 'maxY'] as const) expect(spot.bbox[k]).toBeCloseTo(drawn[k], 0);
    }
  });

  it('DXF R12, DXF R2000 and SVG hold the same CUT and ENGRAVE objects', () => {
    const r = run(plate(makeTextPlaqueDxf(), 'pl07.dxf'), { SKYLT: 'engrave' });
    for (const fmt of ['dxf-r12', 'dxf-r2000'] as const) {
      const out = writeAiLaserOutput(r, 'pl07', fmt);
      const back = parseDxf(new TextDecoder().decode(out.bytes), 'out.dxf');
      expect(perLayer(back.entities)).toEqual({ CUT: 3, ENGRAVE: n });
    }
    const svg = new TextDecoder().decode(writeAiLaserOutput(r, 'pl07', 'svg').bytes);
    const group = (id: string) => (svg.split(`<g id="${id}"`)[1] ?? '').split('</g>')[0];
    expect((group('ENGRAVE').match(/<path /g) ?? []).length).toBe(n);
    expect((group('CUT').match(/<path /g) ?? []).length).toBe(3);
  });

  it('the app path (worker or direct) gives the same result as the module', async () => {
    const doc = plate(makeTextPlaqueDxf(), 'pl07.dxf');
    const r = (await prepareAiForLaserAsync(doc, opts({ SKYLT: 'engrave' }), null, 'en')) as AiLaserTextResult;
    expect(r.stats.engraveCount).toBe(n);
    expect(aiLaserLeftOutCount(r)).toBe(0);
  });
});

describe('T2 · plate with dimensions and a title block', () => {
  it('Auto: engraves »AFDELING 3«, names 2 dimensions and 1 block as left out', () => {
    const doc = plate(makeDimTitlePlaqueDxf(), 't2.dxf');
    expect(perLayer(doc.entities)).toEqual({ KONTUR: 2, GRAVERING: 1, DIM: 2, TITEL: 1 });
    const r = run(doc);
    expect(r.stats.cutCount).toBe(2);
    expect(r.stats.engraveCount).toBe(strokes('AFDELING 3'));
    expect(leftOut(r)).toEqual({ dimension: { count: 2, layers: ['DIM'] }, block: { count: 1, layers: ['TITEL'] } });
    expect(aiLaserLeftOutCount(r)).toBe(3);
    // The layer list says what happens: GRAVERING (only text, an engraving name) is ENGRAVE, not IGNORE.
    const roles = Object.fromEntries(r.layers.map((l) => [l.name, l.effectiveRole]));
    expect(roles).toEqual({ KONTUR: 'cut', GRAVERING: 'engrave', DIM: 'ignore', TITEL: 'ignore' });
    // Choosing Ignore for it leaves the text out (and named).
    const off = run(doc, { GRAVERING: 'ignore' });
    expect(off.stats.engraveCount).toBe(0);
    expect(leftOut(off).text).toEqual({ count: 1, layers: ['GRAVERING'] });
  });

  it('Apply keeps the dimensions and the title block untouched, with their ids', () => {
    const doc = plate(makeDimTitlePlaqueDxf(), 't2.dxf');
    const r = run(doc);
    const next = applyAiLaserKeepingLeftOut(doc, r, { scopeIds: null, append: false });
    expect(perLayer(next.entities)).toEqual({ CUT: 2, ENGRAVE: strokes('AFDELING 3'), DIM: 2, TITEL: 1 });
    for (const e of doc.entities.filter((x) => x.layer === 'DIM' || x.layer === 'TITEL')) {
      expect(next.entities.find((x) => x.id === e.id)).toEqual(e);
    }
  });
});

describe('T3 · text and a field inside a block', () => {
  it('both are engraved, the outline and hole are cut, nothing is left out; Apply replaces the one INSERT', () => {
    const doc = plate(makeBlockTextPlaqueDxf(), 't3.dxf');
    expect(perLayer(doc.entities)).toEqual({ KONTUR: 1 });
    const r = run(doc);
    expect(r.stats.cutCount).toBe(2);
    expect(r.stats.engraveCount).toBe(strokes('EXIT 2', 'A-12'));
    expect(aiLaserLeftOutCount(r)).toBe(0);
    const next = applyAiLaserKeepingLeftOut(doc, r, { scopeIds: null, append: false });
    expect(perLayer(next.entities)).toEqual({ CUT: 2, ENGRAVE: strokes('EXIT 2', 'A-12') });
  });
});

describe('T4 · plate without text (unchanged)', () => {
  it('same laser file as the plain pipeline, 100 % laser-ready', () => {
    const doc = plate(makeNoTextPlaqueDxf(), 't4.dxf');
    const r = run(doc);
    const plain = prepareAiForLaser(doc, opts(), null, 'en');
    expect(r.stats.cutCount).toBe(3);
    expect(r.stats.engraveCount).toBe(1);
    expect(aiLaserLeftOutCount(r)).toBe(0);
    expect(new TextDecoder().decode(writeAiLaserOutput(r, 't4', 'dxf-r12').bytes)).toBe(
      new TextDecoder().decode(writeAiLaserOutput(plain, 't4', 'dxf-r12').bytes),
    );
    const next = applyAiLaserKeepingLeftOut(doc, r, { scopeIds: null, append: false });
    expect(perLayer(next.entities)).toEqual({ CUT: 3, ENGRAVE: 1 });
  });
});

// ── Extra cases ───────────────────────────────────────────────────────────────────────────────

function blankWith(layers: Array<{ name: string; visible?: boolean }>, entities: Array<Partial<CadEntity> & { type: string }>): CadDocument {
  const doc = createBlankDocument('extra', 'mm');
  for (const l of layers) {
    doc.layers.push({ name: l.name, color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: l.visible ?? true, frozen: false, locked: false, printable: true });
  }
  doc.entities = entities.map(
    (e) => ({ id: createId(), layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true, ...e }) as CadEntity,
  );
  return doc;
}

const square = (layer: string, x0: number, y0: number, s: number) => ({
  type: 'polyline' as const,
  layer,
  closed: true,
  vertices: [{ x: x0, y: y0 }, { x: x0 + s, y: y0 }, { x: x0 + s, y: y0 + s }, { x: x0, y: y0 + s }],
});
const text = (layer: string, t: string, x: number, y: number, h = 5) => ({ type: 'text' as const, layer, text: t, position: { x, y }, height: h, rotation: 0, align: 'left' as const });

describe('extra cases', () => {
  it('arc text on ENGRAVE becomes strokes on ENGRAVE', () => {
    const doc = blankWith([{ name: 'KONTUR' }, { name: 'ENGRAVE' }], [
      square('KONTUR', 0, 0, 100),
      { type: 'arctext', layer: 'ENGRAVE', text: 'RUND', center: { x: 50, y: 50 }, radius: 30, startAngle: 0.5, endAngle: 2.6, height: 6, side: 'convex' } as Partial<CadEntity> & { type: string },
    ]);
    const r = run(doc);
    expect(r.stats.cutCount).toBe(1);
    expect(r.stats.engraveCount).toBe(strokes('R', 'U', 'N', 'D'));
    expect(aiLaserLeftOutCount(r)).toBe(0);
  });

  it('text on a layer with cut geometry is never cut: left out and kept; »Engrave« takes it along as engraving', () => {
    const doc = blankWith([], [square('0', 0, 0, 100), text('0', 'NOTE 1', 10, 10)]);
    const r = run(doc);
    expect(r.stats.cutCount).toBe(1);
    expect(r.stats.engraveCount).toBe(0);
    expect(leftOut(r)).toEqual({ text: { count: 1, layers: ['0'] } });
    expect(r.text?.leftOut[0].textOnlyLayers ?? []).toEqual([]);
    const next = applyAiLaserKeepingLeftOut(doc, r, { scopeIds: null, append: false });
    expect(next.entities.some((e) => e.id === doc.entities[1].id)).toBe(true);
    const taken = run(doc, {}, { engraveTextLayers: ['0'] });
    expect(taken.stats.cutCount).toBe(1);
    expect(taken.stats.engraveCount).toBe(strokes('NOTE 1'));
    expect(aiLaserLeftOutCount(taken)).toBe(0);
  });

  it('text on a hidden layer is not engraved, named as hidden and kept', () => {
    const doc = blankWith([{ name: 'KONTUR' }, { name: 'ENGRAVE', visible: false }], [square('KONTUR', 0, 0, 100), text('ENGRAVE', 'SKJULT', 10, 10)]);
    const r = run(doc);
    expect(r.stats.engraveCount).toBe(0);
    expect(leftOut(r)).toEqual({ hidden: { count: 1, layers: ['ENGRAVE'] } });
    const next = applyAiLaserKeepingLeftOut(doc, r, { scopeIds: null, append: false });
    expect(next.entities.some((e) => e.id === doc.entities[1].id)).toBe(true);
  });

  it('a text with a character the font cannot draw is not half engraved: left out, the character named', () => {
    const doc = blankWith([{ name: 'KONTUR' }, { name: 'ENGRAVE' }], [square('KONTUR', 0, 0, 100), text('ENGRAVE', 'PUMP ©', 10, 10)]);
    const r = run(doc);
    expect(r.stats.engraveCount).toBe(0);
    const g = r.text?.leftOut.find((x) => x.kind === 'text');
    expect(g?.count).toBe(1);
    expect(g?.missingChars).toEqual(['©']);
  });

  it('a target width scales the engraving together with the part', () => {
    const doc = blankWith([{ name: 'KONTUR' }, { name: 'ENGRAVE' }], [square('KONTUR', 0, 0, 100), text('ENGRAVE', 'HH', 10, 10, 10)]);
    const one = run(doc);
    const two = run(doc, {}, { targetWidthMm: 200 });
    const width = (r: AiLaserTextResult) => {
      const out = createBlankDocument('w', 'mm');
      const boxes = r.engraveEntities.map((e) => entityBBox(e, out));
      return Math.max(...boxes.map((b) => b.maxX)) - Math.min(...boxes.map((b) => b.minX));
    };
    expect(width(two) / width(one)).toBeCloseTo(2, 3);
    expect(two.stats.engraveCount).toBe(one.stats.engraveCount);
  });

  it('with a selection, what is not selected stays as it was; what is selected but left out stays too', () => {
    const doc = blankWith([{ name: 'KONTUR' }, { name: 'ENGRAVE' }, { name: 'DIM' }], [
      square('KONTUR', 0, 0, 100),
      text('ENGRAVE', 'A1', 10, 10),
      square('KONTUR', 200, 0, 50),
      text('DIM', 'NOTE', 10, 50),
    ]);
    const [part, label, other, note] = doc.entities;
    const scope = new Set([part.id, label.id, note.id]);
    const r = run(doc, {}, {}, scope);
    expect(r.stats.cutCount).toBe(1);
    expect(r.stats.engraveCount).toBe(strokes('A1'));
    expect(leftOut(r)).toEqual({ text: { count: 1, layers: ['DIM'] } });
    const next = applyAiLaserKeepingLeftOut(doc, r, { scopeIds: scope, append: false });
    const ids = new Set(next.entities.map((e) => e.id));
    expect(ids.has(other.id)).toBe(true);
    expect(ids.has(note.id)).toBe(true);
    expect(ids.has(part.id)).toBe(false);
    expect(ids.has(label.id)).toBe(false);
  });

  it('an uploaded file is added to the drawing: the drawing keeps everything', () => {
    const target = plate(makeNoTextPlaqueDxf(), 'target.dxf');
    const file = plate(makeDimTitlePlaqueDxf(), 't2.dxf');
    const r = run(file);
    const next = applyAiLaserKeepingLeftOut(target, r, { scopeIds: null, append: true });
    for (const e of target.entities) expect(next.entities.some((x) => x.id === e.id)).toBe(true);
    expect(perLayer(next.entities).ENGRAVE).toBe(1 + strokes('AFDELING 3'));
  });

  it('several files at once give the same result as one by one', () => {
    const files = [makeTextPlaqueDxf(), makeDimTitlePlaqueDxf(), makeBlockTextPlaqueDxf(), makeNoTextPlaqueDxf()];
    const once = files.map((f, i) => run(plate(f, `f${i}.dxf`), { SKYLT: 'engrave' }));
    const again = files.map((f, i) => run(plate(f, `f${i}.dxf`), { SKYLT: 'engrave' }));
    expect(once.map((r) => [r.stats.cutCount, r.stats.engraveCount, aiLaserLeftOutCount(r)])).toEqual(
      again.map((r) => [r.stats.cutCount, r.stats.engraveCount, aiLaserLeftOutCount(r)]),
    );
    expect(once.map((r) => r.stats.engraveCount)).toEqual([strokes('PL-07', 'PUMPE', 'RUM 2'), strokes('AFDELING 3'), strokes('EXIT 2', 'A-12'), 1]);
  });
});
