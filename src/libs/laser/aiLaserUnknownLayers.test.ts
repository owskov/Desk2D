/**
 * ailaser-ukendt-lag-01: Laser Studio (AILASER) never cuts or engraves a layer wrongly under a green status because
 * its name is unknown or in another language.
 *
 * - A word for holes wins over the layer colour in all 13 app languages (OTWORY in green is cut, not engraved).
 * - A layer whose name no word list knows gets the same warning and choice as Laser Clean; until a choice is made the
 *   file is not laser-ready without a warning, and the choice is what the saved file holds.
 * - Plain .ai / SVG / PDF artwork without real layer names (Layer 1, g12, AI_Geometry) follows the colour as before,
 *   with no new warning.
 */
import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { classifyLayerAutoRole, getAiLaserPreset, prepareAiForLaser, writeAiLaserDxf, writeAiLaserSvg, type AiLaserOptions, type AiLaserResult } from './aiToLaser';
import { isLaserLayerNameKnown } from './layerRoles';
import { applyAiLaserKeepingLeftOut } from './aiLaserText';
import { makePolishPlateDxf, makeSpanishPlateDxf, PLATE_HOLES } from '../../../test-lab/fixtures/laser-layer-language-dxf.mjs';

const GREEN = '#00ff00';
const BLUE = '#0000ff';

/** One word for holes per app language, as a layer name. */
const HOLE_LAYERS: Record<string, string> = {
  en: 'HOLES', da: 'HULLER', de: 'BOHRUNGEN', sv: 'HÅL', no: 'HULLENE', nl: 'GATEN', fr: 'TROUS',
  es: 'AGUJEROS', it: 'FORI', pt: 'FUROS', pl: 'OTWORY', tr: 'DELIKLER', zh: '孔',
};

const run = (dxf: string, name: string, layerRoles: AiLaserOptions['layerRoles'] = {}, lang: 'en' | 'da' | 'pl' | 'es' = 'en'): AiLaserResult =>
  prepareAiForLaser(parseDxf(dxf, name), { ...getAiLaserPreset('auto'), layerRoles }, null, lang);

/** Entities of the saved DXF (R2000 and R12) per layer. */
function savedDxfLayers(res: AiLaserResult, format: 'dxf-r12' | 'dxf-r2000'): Map<string, CadEntity[]> {
  const doc = parseDxf(writeAiLaserDxf(res, format), `saved-${format}.dxf`);
  const out = new Map<string, CadEntity[]>();
  for (const e of doc.entities) out.set(e.layer, [...(out.get(e.layer) ?? []), e]);
  return out;
}

/** Closed shapes per group of the saved SVG (`<g id="CUT">` …). */
function savedSvgGroups(res: AiLaserResult): Record<string, number> {
  const svg = writeAiLaserSvg(res);
  const out: Record<string, number> = {};
  for (const m of svg.matchAll(/<g id="(\w+)"[^>]*>([\s\S]*?)<\/g>/g)) out[m[1]] = (m[2].match(/<path /g) ?? []).length;
  return out;
}

const isHoleCircle = (e: CadEntity): boolean =>
  e.type === 'circle' && PLATE_HOLES.some(([x, y]) => Math.hypot(e.center.x - x, e.center.y - y) < 0.01) && Math.abs(e.radius - 4) < 0.01;

describe('a word for holes wins over the layer colour', () => {
  it('cuts a green or blue hole layer in all 13 languages', () => {
    for (const [lang, name] of Object.entries(HOLE_LAYERS)) {
      expect(classifyLayerAutoRole(name, true, GREEN, false, {}), `${lang} ${name} green`).toBe('cut');
      expect(classifyLayerAutoRole(name, true, BLUE, false, {}), `${lang} ${name} blue`).toBe('cut');
    }
  });

  it('keeps a name that says something else first: a hole dimension stays a dimension, a hole engraving stays engraving', () => {
    expect(classifyLayerAutoRole('HOLE_DIM', true, GREEN, false, {})).toBe('ignore');
    expect(classifyLayerAutoRole('OTWORY_GRAWER', true, GREEN, false, {})).toBe('engrave');
    expect(classifyLayerAutoRole('SKYLT', true, GREEN, false, {})).toBe('engrave');
  });
});

describe('Polish plate (OTWORY in green, KONTROLA_QC unknown)', () => {
  it('cuts the five holes, before the outline, in the saved DXF and SVG', () => {
    const res = run(makePolishPlateDxf(), 'plyta.dxf', { KONTROLA_QC: 'ignore' }, 'pl');
    expect(res.layers.find((l) => l.name === 'OTWORY')?.autoRole).toBe('cut');
    for (const format of ['dxf-r2000', 'dxf-r12'] as const) {
      const layers = savedDxfLayers(res, format);
      const cut = layers.get('CUT') ?? [];
      expect(cut.filter(isHoleCircle).length, format).toBe(5);
      expect(cut.length, format).toBe(6);
      expect((layers.get('ENGRAVE') ?? []).filter(isHoleCircle), format).toEqual([]);
      // Holes are cut before the outline, so a part never drops before its holes are cut.
      const outlineAt = cut.findIndex((e) => !isHoleCircle(e));
      expect(cut.slice(0, outlineAt).filter(isHoleCircle).length, format).toBe(5);
    }
    expect(savedSvgGroups(res).CUT).toBe(6);
  });

  it('warns about KONTROLA_QC until the user has chosen, and is not laser-ready without a warning before that', () => {
    const res = run(makePolishPlateDxf(), 'plyta.dxf', {}, 'pl');
    const qc = res.layers.find((l) => l.name === 'KONTROLA_QC');
    expect(qc?.unknown).toBe(true);
    expect(res.layers.filter((l) => l.unknown).map((l) => l.name)).toEqual(['KONTROLA_QC']);
    expect(res.warnings.some((w) => w.includes('KONTROLA_QC'))).toBe(true);
  });

  it('holds exactly the choice in the saved file: Leave out, Engrave or Cut', () => {
    const left = run(makePolishPlateDxf(), 'plyta.dxf', { KONTROLA_QC: 'ignore' });
    expect(left.layers.some((l) => l.unknown)).toBe(false);
    expect(left.warnings.some((w) => w.includes('KONTROLA_QC'))).toBe(false);
    expect((savedDxfLayers(left, 'dxf-r2000').get('CUT') ?? []).length).toBe(6);
    expect(savedSvgGroups(left).ENGRAVE ?? 0).toBe(0);

    const engraved = run(makePolishPlateDxf(), 'plyta.dxf', { KONTROLA_QC: 'engrave' });
    expect(engraved.layers.some((l) => l.unknown)).toBe(false);
    expect((savedDxfLayers(engraved, 'dxf-r2000').get('CUT') ?? []).length).toBe(6);
    expect((savedDxfLayers(engraved, 'dxf-r2000').get('ENGRAVE') ?? []).length).toBe(1);
    expect(savedSvgGroups(engraved).ENGRAVE).toBe(1);

    const cut = run(makePolishPlateDxf(), 'plyta.dxf', { KONTROLA_QC: 'cut' });
    expect(cut.layers.some((l) => l.unknown)).toBe(false);
    expect((savedDxfLayers(cut, 'dxf-r2000').get('CUT') ?? []).length).toBe(7);
  });

  it('Apply to drawing puts the same layers on the drawing as the saved file', () => {
    for (const [choice, cuts, engraves] of [['ignore', 6, 0], ['engrave', 6, 1], ['cut', 7, 0]] as const) {
      const res = run(makePolishPlateDxf(), 'plyta.dxf', { KONTROLA_QC: choice });
      const applied = applyAiLaserKeepingLeftOut(createBlankDocument('target', 'mm'), res, { append: true });
      const on = (layer: string) => applied.entities.filter((e) => e.layer === layer);
      expect(on('CUT').length, choice).toBe(cuts);
      expect(on('CUT').filter(isHoleCircle).length, choice).toBe(5);
      expect(on('ENGRAVE').length, choice).toBe(engraves);
      expect(on('CUT').length, choice).toBe((savedDxfLayers(res, 'dxf-r2000').get('CUT') ?? []).length);
    }
  });
});

describe('Spanish plate (AGUJEROS in blue, CONTROL_QC unknown)', () => {
  it('cuts the holes instead of scoring them, and asks about CONTROL_QC', () => {
    const res = run(makeSpanishPlateDxf(), 'placa.dxf', {}, 'es');
    expect(res.layers.find((l) => l.name === 'AGUJEROS')?.autoRole).toBe('cut');
    expect(res.layers.filter((l) => l.unknown).map((l) => l.name)).toEqual(['CONTROL_QC']);
    const chosen = run(makeSpanishPlateDxf(), 'placa.dxf', { CONTROL_QC: 'ignore' }, 'es');
    const cut = savedDxfLayers(chosen, 'dxf-r2000').get('CUT') ?? [];
    expect(cut.filter(isHoleCircle).length).toBe(5);
    expect((savedDxfLayers(chosen, 'dxf-r2000').get('SCORE') ?? []).filter(isHoleCircle)).toEqual([]);
  });
});

describe('artwork without real layer names follows the colour, without a warning', () => {
  /** Three squares on one layer, all in `color` (Laser Studio reads a layer by its main colour). */
  const art = (layer: string, color = '#ff0000'): CadDocument => {
    const d = createBlankDocument('art', 'mm');
    d.layers = [...d.layers, { ...d.layers[0], name: layer }];
    const sq = (x: number): CadEntity =>
      ({ ...makeBaseProps(d), layer, color, type: 'polyline', closed: true, vertices: [{ x, y: 0 }, { x: x + 10, y: 0 }, { x: x + 10, y: 10 }, { x, y: 10 }] }) as CadEntity;
    d.entities = [sq(0), sq(20), sq(40)];
    return d;
  };

  it.each(['Layer 1', 'Layer_1', 'layer1', 'Lag 1', 'Ebene 1', 'Calque 1', 'Capa 1', 'Warstwa 1', 'g12', 'Group_3', 'AI_Geometry', 'PDF_Geometry', 'SVG_IMPORT', '_x3C_Group_x3E_', '0', 'Art', 'Artwork'])(
    '%s',
    (layer) => {
      expect(isLaserLayerNameKnown(layer, true)).toBe(true);
      const opts = { ...getAiLaserPreset('auto'), artworkLayerNames: true };
      const red = prepareAiForLaser(art(layer), opts);
      expect(red.layers.some((l) => l.unknown)).toBe(false);
      expect(red.warnings.filter((w) => w.includes('unknown layer name'))).toEqual([]);
      expect(red.stats.cutCount).toBe(3);
      // The colour still decides: the same artwork in green is engraved, without a warning.
      const green = prepareAiForLaser(art(layer, GREEN), opts);
      expect(green.layers.find((l) => l.name === layer)?.autoRole).toBe('engrave');
      expect(green.layers.some((l) => l.unknown)).toBe(false);
      expect(green.warnings.filter((w) => w.includes('unknown layer name'))).toEqual([]);
    },
  );

  it('a real artwork name in a laser colour follows the colour; the same name in black asks', () => {
    const opts = { ...getAiLaserPreset('auto'), artworkLayerNames: true };
    const red = prepareAiForLaser(art('Logo'), opts);
    expect(red.layers.some((l) => l.unknown)).toBe(false);
    expect(red.stats.cutCount).toBe(3);
    const black = prepareAiForLaser(art('Logo', '#000000'), opts);
    expect(black.layers.filter((l) => l.unknown).map((l) => l.name)).toEqual(['Logo']);
  });

  it('a named artwork layer with some lines in laser colours follows the colours, without a warning', () => {
    // An Illustrator layer such as "Art" or "Body" mixes black outlines with red, blue and green lines.
    const d = art('Art', '#000000');
    d.entities = d.entities.map((e, i) => (i === 0 ? e : { ...e, color: i === 1 ? '#ff0000' : BLUE }));
    d.entities = [...d.entities, { ...d.entities[0], id: 'k9', color: '#000000' } as CadEntity];
    const res = prepareAiForLaser(d, { ...getAiLaserPreset('auto'), artworkLayerNames: true });
    expect(res.layers.some((l) => l.unknown)).toBe(false);
    expect(res.warnings.filter((w) => w.includes('unknown layer name'))).toEqual([]);
  });

  it('still asks about a real name no word list knows', () => {
    for (const name of ['KONTROLA_QC', 'PLATTE_A', 'Ramka QC', 'Body']) {
      expect(isLaserLayerNameKnown(name), name).toBe(false);
      expect(isLaserLayerNameKnown(name, true), name).toBe(false);
    }
    for (const name of ['KONTUR', 'OTWORY', 'GRABADO', 'COTAS', 'TITLEBLOCK', 'AI_Geometry', 'g12']) expect(isLaserLayerNameKnown(name), name).toBe(true);
  });

  it('asks about LAG7 in a CAD drawing, where it is a name someone gave the layer', () => {
    expect(isLaserLayerNameKnown('LAG7')).toBe(false);
    expect(isLaserLayerNameKnown('Layer 1')).toBe(false);
    const res = prepareAiForLaser(art('LAG7'), getAiLaserPreset('auto'));
    expect(res.layers.filter((l) => l.unknown).map((l) => l.name)).toEqual(['LAG7']);
  });
});
