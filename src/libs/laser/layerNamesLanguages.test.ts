/**
 * laser-lagnavne-01: layer names in all 13 app languages (finde-ux-20261225-1540 K3/K4).
 *
 * The words fabricators use for cut, hole, engrave, bend, dimension, text, centre line and construction line are
 * read the same way in every language, also without accents and in capitals. An engraving layer is never cut
 * because its name is in another language.
 */
import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import type { CadEntity } from '@core/index';
import { classifyCadName, classifyLayerAutoRole, isEngraveLayerName, isMarkLayerName, layerRoleByName } from './layerRoles';
import { hasCutWord } from '../core/cutLayerNames';
import {
  applyLaserCleanupToDocument,
  cleanDocumentForLaser,
  getDefaultLaserProfile,
  parseDxfForLaser,
  planLaserCleanupApply,
  writeLaserDxf,
  type LaserCleanupProfile,
} from './laserCleanup';
import { buildDxf } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';

type Role = 'cut' | 'hole' | 'engrave' | 'bend' | 'dimension' | 'text' | 'centerline' | 'construction';

/** Layer names a fabricator in that language would use (synthetic, typed the usual ways). */
const NAMES: Record<string, Partial<Record<Role, string[]>>> = {
  da: { cut: ['SKÆRING', 'Skaering'], hole: ['HULLER'], engrave: ['GRAVÉR', 'GRAVERING'], bend: ['BUKKELINJER', 'Bøjning'], dimension: ['MÅL', 'MAALSAETNING'], text: ['TEKST'], centerline: ['MIDTLINJER', 'CENTERLINJE'], construction: ['HJÆLPELINJER', 'HJAELPELINJE'] },
  de: { cut: ['SCHNEIDEN', 'Zuschnitt'], hole: ['BOHRUNGEN', 'Löcher', 'LOECHER'], engrave: ['GRAVUR', 'Gravieren'], bend: ['BIEGELINIEN', 'Biegung', 'ABKANTUNG'], dimension: ['BEMASSUNG', 'Bemaßung'], text: ['BESCHRIFTUNG'], centerline: ['MITTELLINIE', 'ACHSE'], construction: ['HILFSLINIEN'] },
  en: { cut: ['CUT', 'Outline'], hole: ['HOLES'], engrave: ['ENGRAVE', 'Etching'], bend: ['BEND_LINES', 'FOLD'], dimension: ['DIMENSIONS'], text: ['TEXT', 'NOTES'], centerline: ['CENTERLINES', 'CL'], construction: ['CONSTRUCTION', 'DEFPOINTS'] },
  es: { cut: ['CONTORNO', 'Cortar'], hole: ['AGUJEROS'], engrave: ['GRABADO', 'Grabado_1'], bend: ['PLEGADO', 'Pliegues', 'DOBLEZ'], dimension: ['COTAS', 'ACOTACIÓN', 'ACOTACION'], text: ['TEXTO', 'Textos', 'NOTAS'], centerline: ['EJES'], construction: ['AUXILIAR', 'Lineas_auxiliares'] },
  fr: { cut: ['DÉCOUPE', 'DECOUPE', 'Découpage'], hole: ['TROUS', 'PERÇAGE', 'PERCAGE'], engrave: ['GRAVURE'], bend: ['PLIAGE', 'PLI'], dimension: ['COTATION', 'COTES'], text: ['TEXTE'], centerline: ['AXES', 'Axes_1'], construction: ['AUXILIAIRE', 'Lignes_auxiliaires'] },
  it: { cut: ['TAGLIO', 'Contorno'], hole: ['FORI'], engrave: ['INCISIONE', 'Incisioni'], bend: ['PIEGATURA', 'PIEGHE'], dimension: ['QUOTE_QUOTATURA', 'QUOTATURA'], text: ['TESTO', 'NOTA'], centerline: ['ASSE'], construction: ['AUSILIARIA', 'Linee_ausiliarie'] },
  nl: { cut: ['SNIJDEN', 'Snijlijnen'], hole: ['GATEN'], engrave: ['GRAVEREN', 'Gravure'], bend: ['BUIGLIJNEN', 'Buigen', 'VOUWLIJN'], dimension: ['MAATVOERING', 'Maat'], text: ['TEKST', 'Teksten'], centerline: ['HARTLIJN', 'Hartlijnen'], construction: ['HULPLIJNEN'] },
  no: { cut: ['SKJÆRING', 'SKJAERING', 'Kutt'], hole: ['HULLER'], engrave: ['GRAVERING', 'Gravere'], bend: ['BØYELINJER', 'Bøying', 'BOEYELINJE'], dimension: ['MÅLSETTING', 'MAALSETTING', 'Dimensjoner'], text: ['TEKST'], centerline: ['SENTERLINJE', 'Senterlinjer'], construction: ['HJELPELINJER', 'Hjelpelinje'] },
  pl: { cut: ['CIĘCIE', 'CIECIE', 'Kontury'], hole: ['OTWORY', 'OTWÓR'], engrave: ['GRAWEROWANIE', 'Grawer'], bend: ['GIĘCIE', 'GIECIE', 'Zagięcia'], dimension: ['WYMIARY', 'Wymiarowanie'], text: ['TEKST', 'Opisy'], centerline: ['OSIOWE', 'Linia_osiowa'], construction: ['POMOCNICZE', 'Linie_pomocnicze'] },
  pt: { cut: ['CONTORNO', 'Cortar'], hole: ['FUROS'], engrave: ['GRAVAÇÃO', 'GRAVACAO', 'Gravura'], bend: ['DOBRAGEM', 'Dobramento'], dimension: ['COTAS', 'COTAGEM', 'DIMENSÕES', 'DIMENSOES'], text: ['TEXTO', 'Notas'], centerline: ['EIXOS', 'EIXO'], construction: ['AUXILIAR', 'Linhas_auxiliares'] },
  sv: { cut: ['SKÄRNING', 'Skärning', 'SKARNING'], hole: ['HÅL'], engrave: ['GRAVYR', 'Gravera'], bend: ['BOCKNING', 'Bockningslinjer'], dimension: ['MÅTT', 'Måttsättning', 'MATTSATTNING'], text: ['TEXT', 'Texter'], centerline: ['CENTRUMLINJE', 'Mittlinje'], construction: ['HJÄLPLINJER', 'HJALPLINJE'] },
  tr: { cut: ['KESİM', 'KESIM', 'Kesme'], hole: ['DELİKLER', 'DELIK'], engrave: ['GRAVÜR', 'GRAVUR'], bend: ['BÜKÜM', 'BUKUM', 'Bükme'], dimension: ['ÖLÇÜ', 'OLCU', 'Ölçülendirme'], text: ['METİN', 'METIN', 'Yazı'], centerline: ['EKSEN', 'Eksenler'], construction: ['YARDIMCI', 'Yardımcı_çizgiler'] },
  zh: { cut: ['切割', '切割线', '轮廓'], hole: ['孔'], engrave: ['雕刻', '刻字层'], bend: ['折弯', '折弯线'], dimension: ['尺寸', '标注', '尺寸标注'], text: ['文字', '文本'], centerline: ['中心线', '轴线'], construction: ['辅助线', '构造线'] },
};

const LANGS = ['da', 'de', 'en', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];

describe('layer names in all 13 app languages', () => {
  it('covers every app language and every role', () => {
    expect(Object.keys(NAMES).sort()).toEqual(LANGS);
    for (const lang of LANGS) for (const role of ['cut', 'hole', 'engrave', 'bend', 'dimension', 'text', 'centerline', 'construction'] as Role[]) {
      expect(NAMES[lang][role]?.length ?? 0, `${lang} ${role}`).toBeGreaterThan(0);
    }
  });

  for (const lang of LANGS) {
    it(`${lang}: each role is read from the name`, () => {
      const wrong: string[] = [];
      const want = (name: string, ok: boolean, what: string) => {
        if (!ok) wrong.push(`${name} → ${what}`);
      };
      for (const [role, names] of Object.entries(NAMES[lang]) as Array<[Role, string[]]>) {
        for (const name of names) {
          const byName = layerRoleByName(name);
          const auto = classifyLayerAutoRole(name, true, undefined, false, {});
          if (role === 'cut' || role === 'hole') {
            want(name, byName.role === 'cut' && byName.byName, `${role}: got ${byName.role}/${byName.byName}`);
          } else if (role === 'engrave') {
            want(name, auto === 'engrave' && isEngraveLayerName(name) && isMarkLayerName(name), `engrave: got ${auto}`);
          } else if (role === 'bend') {
            want(name, classifyCadName(name) === 'bend' && auto === 'score' && isMarkLayerName(name), `bend: got ${classifyCadName(name)}/${auto}`);
          } else {
            want(name, classifyCadName(name) === role && auto === 'ignore', `${role}: got ${classifyCadName(name)}/${auto}`);
          }
        }
      }
      expect(wrong).toEqual([]);
    });
  }

  it('cut words win over every other word, in every language', () => {
    expect(layerRoleByName('SNIJDEN_MAATVOERING').role).toBe('cut');
    expect(layerRoleByName('TAGLIO_TESTO').role).toBe('cut');
    expect(hasCutWord('KESİM')).toBe(true);
    expect(hasCutWord('切割层')).toBe(true);
  });

  it('a word that also means "section" only says cut when nothing else in the name does', () => {
    // CORTE (es/pt), COUPE (fr) and SNIT/SNITT (da, nl, sv, no) also name a section view.
    for (const name of ['CORTE', 'Corte_exterior', 'COUPE', 'SNIT', 'SNITT']) expect(layerRoleByName(name), name).toEqual({ role: 'cut', byName: true });
    expect(hasCutWord('CORTE')).toBe(false);
    expect(classifyCadName('CORTE_COTAS')).toBe('dimension');
    expect(layerRoleByName('COUPE_TEXTE').role).toBe('ignore');
  });

  it('a name that means something else in another app language is left out of the list', () => {
    // Polish »dobra« (good), Danish »nota« (bill), Swedish »maten« (the food), English »hull« and »axe«, Turkish »testi« (jug).
    for (const name of ['DOBRA', 'MATEN', 'HULL', 'TESTI', 'MATT', 'HAL', 'OS', 'AXE']) expect(layerRoleByName(name), name).toEqual({ role: 'cut', byName: false });
  });
});

// ---------------------------------------------------------------------------------------------
// Laser Clean: synthetic drawings in seven languages, saved and opened again
// ---------------------------------------------------------------------------------------------

interface LangDrawing {
  lang: string;
  cut: string;
  hole: string;
  engrave: string;
  bend: string;
  dimension: string;
  text: string;
  centerline: string;
}

const DRAWINGS: LangDrawing[] = [
  { lang: 'es', cut: 'CONTORNO', hole: 'AGUJEROS', engrave: 'GRABADO', bend: 'PLEGADO', dimension: 'COTAS', text: 'TEXTO', centerline: 'EJES' },
  { lang: 'nl', cut: 'SNIJDEN', hole: 'GATEN', engrave: 'GRAVEREN', bend: 'BUIGLIJNEN', dimension: 'MAATVOERING', text: 'TEKST', centerline: 'HARTLIJN' },
  { lang: 'fr', cut: 'DECOUPE', hole: 'TROUS', engrave: 'GRAVURE', bend: 'PLIAGE', dimension: 'COTATION', text: 'TEXTE', centerline: 'AXES' },
  { lang: 'it', cut: 'TAGLIO', hole: 'FORI', engrave: 'INCISIONE', bend: 'PIEGATURA', dimension: 'QUOTATURA', text: 'TESTO', centerline: 'ASSE' },
  { lang: 'pt', cut: 'CORTAR', hole: 'FUROS', engrave: 'GRAVACAO', bend: 'DOBRAGEM', dimension: 'COTAGEM', text: 'TEXTO', centerline: 'EIXOS' },
  { lang: 'pl', cut: 'CIECIE', hole: 'OTWORY', engrave: 'GRAWEROWANIE', bend: 'GIECIE', dimension: 'WYMIARY', text: 'OPISY', centerline: 'OSIOWE' },
  { lang: 'tr', cut: 'KESIM', hole: 'DELIKLER', engrave: 'GRAVUR', bend: 'BUKUM', dimension: 'OLCU', text: 'METIN', centerline: 'EKSEN' },
];

/** A 200 × 120 plate with two holes, an engraved mark, a bend line, a dimension line, a text and a centre line. */
function plateDxf(d: LangDrawing): string {
  return buildDxf({
    layers: [d.cut, d.hole, d.engrave, d.bend, d.dimension, d.text, d.centerline].map((name) => ({ name, color: 7 })),
    entities: [
      { t: 'LWPOLYLINE', layer: d.cut, closed: true, pts: [[0, 0], [200, 0], [200, 120], [0, 120]] },
      { t: 'CIRCLE', layer: d.hole, c: [30, 30], r: 6 },
      { t: 'CIRCLE', layer: d.hole, c: [170, 30], r: 6 },
      { t: 'LINE', layer: d.engrave, a: [60, 80], b: [140, 80] },
      { t: 'LINE', layer: d.engrave, a: [60, 90], b: [140, 90] },
      { t: 'LINE', layer: d.bend, a: [100, 0], b: [100, 120] },
      { t: 'LINE', layer: d.dimension, a: [0, -10], b: [200, -10] },
      { t: 'TEXT', layer: d.text, p: [10, 100], h: 4, text: 'P-1' },
      { t: 'LINE', layer: d.centerline, a: [20, 30], b: [40, 30] },
    ],
  });
}

function byLayer(entities: readonly CadEntity[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const e of entities) (out[e.layer] ??= []).push(e.type);
  for (const k of Object.keys(out)) out[k].sort();
  return out;
}

describe('Laser Clean reads layer names in every language (K3)', () => {
  for (const d of DRAWINGS) {
    for (const format of ['R12', 'R2000'] as const) {
      it(`${d.lang} ${format}: the saved file cuts the plate and holes, engraves ${d.engrave} and leaves out the rest`, () => {
        const { doc } = parseDxfForLaser(plateDxf(d), `plate-${d.lang}.dxf`);
        const profile: LaserCleanupProfile = { ...getDefaultLaserProfile(), output: { ...getDefaultLaserProfile().output, format } };
        const res = cleanDocumentForLaser(doc, profile);
        const { text } = writeLaserDxf(res, profile.output, `plate-${d.lang}`);
        // Open the finished file again and count what is on each layer.
        const written = byLayer(parseDxf(text, `plate-${d.lang}_laser.dxf`).entities);
        expect(written).toEqual({ CUT: ['circle', 'circle', 'polyline'], [d.engrave]: ['line', 'line'] });
      });
    }

    it(`${d.lang}: Apply to Drawing gives the same split, on the drawing's own layers`, () => {
      const { doc } = parseDxfForLaser(plateDxf(d), `plate-${d.lang}.dxf`);
      const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
      const applied = byLayer(applyLaserCleanupToDocument(doc, res, planLaserCleanupApply(res).childIds).entities);
      expect(applied).toEqual({ [d.cut]: ['polyline'], [d.hole]: ['circle', 'circle'], [d.engrave]: ['line', 'line'] });
    });
  }
});

describe('Laser Clean shows what happens to each layer, and the user can change it (K3)', () => {
  const dxf = () => buildDxf({
    layers: [{ name: 'KONTUR' }, { name: 'LAG7' }, { name: 'COTAS' }, { name: 'GRAVAÇÃO' }],
    entities: [
      { t: 'LWPOLYLINE', layer: 'KONTUR', closed: true, pts: [[0, 0], [100, 0], [100, 60], [0, 60]] },
      { t: 'LWPOLYLINE', layer: 'LAG7', closed: true, pts: [[10, 10], [30, 10], [30, 25], [10, 25]] },
      { t: 'LINE', layer: 'COTAS', a: [0, -10], b: [100, -10] },
      { t: 'LINE', layer: 'GRAVAÇÃO', a: [40, 40], b: [80, 40] },
      { t: 'TEXT', layer: 'LAG7', p: [12, 15], h: 3, text: 'A-1' },
    ],
  });
  const row = (res: ReturnType<typeof cleanDocumentForLaser>, name: string) => res.layerPlan.find((r) => r.name === name);

  it('names every layer with its objects, and marks a cut layer whose name is unknown', () => {
    const { doc } = parseDxfForLaser(dxf(), 'mix.dxf');
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(row(res, 'KONTUR')).toMatchObject({ cut: 1, engrave: 0, removed: 0, byName: true });
    expect(row(res, 'LAG7')).toMatchObject({ cut: 1, removed: 1, byName: false });
    expect(row(res, 'COTAS')).toMatchObject({ cut: 0, removed: 1, byName: true });
    expect(row(res, 'GRAVAÇÃO')).toMatchObject({ cut: 0, engrave: 1, byName: true });
  });

  it('engraves an unknown layer with one choice, in the file and in the drawing', () => {
    const { doc } = parseDxfForLaser(dxf(), 'mix.dxf');
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile(), { layerChoices: new Map([['lag7', 'engrave']]) });
    expect(row(res, 'LAG7')).toMatchObject({ cut: 0, engrave: 2, removed: 0, byName: true, choice: 'engrave' });
    const profile = getDefaultLaserProfile();
    const written = byLayer(parseDxf(writeLaserDxf(res, profile.output, 'mix').text, 'mix_laser.dxf').entities);
    // Its text A-1 is engraved with it (engraved text is kept by default).
    expect(written).toEqual({ CUT: ['polyline'], LAG7: ['polyline', 'text'], GRAVA__O: ['line'] });
    const applied = byLayer(applyLaserCleanupToDocument(doc, res, planLaserCleanupApply(res).childIds).entities);
    expect(applied).toEqual({ KONTUR: ['polyline'], LAG7: ['polyline', 'text'], 'GRAVAÇÃO': ['line'] });
  });

  it('cuts a layer the name would leave out, when the user says so', () => {
    const { doc } = parseDxfForLaser(dxf(), 'mix.dxf');
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile(), { layerChoices: new Map([['cotas', 'cut'], ['lag7', 'cut']]) });
    expect(row(res, 'COTAS')).toMatchObject({ cut: 1, removed: 0, choice: 'cut' });
    // Confirming the unknown layer as cut clears the mark; its text still follows the Texts rule.
    expect(row(res, 'LAG7')).toMatchObject({ cut: 1, removed: 1, byName: true, choice: 'cut' });
  });

  it('R2000 keeps the engraving layer name; R12 names the difference', async () => {
    const { laserFileLayerName } = await import('./laserCleanup');
    const out = getDefaultLaserProfile().output;
    expect(laserFileLayerName('GRAVAÇÃO', { ...out, format: 'R12' })).toBe('GRAVA__O');
    expect(laserFileLayerName('GRAVAÇÃO', { ...out, format: 'R2000' })).toBe('GRAVAÇÃO');
    expect(laserFileLayerName('CUT', { ...out, format: 'R2000' })).toBe('CUT_LINES');
  });

  it('R12: a name with no plain letter gets its role, so engraving and bend never share a layer (laser-lagnavne-02)', async () => {
    const { laserFileLayerName, laserBendLayers } = await import('./laserCleanup');
    const out = { ...getDefaultLaserProfile().output, format: 'R12' as const };
    expect(laserFileLayerName('雕刻', out, 'ENGRAVE')).toBe('ENGRAVE');
    expect(laserFileLayerName('折弯', out)).toBe('BEND');
    expect(laserFileLayerName('雕刻2', out, 'ENGRAVE')).toBe('__2');
    expect(laserFileLayerName('雕刻', { ...out, format: 'R2000' }, 'ENGRAVE')).toBe('雕刻');
    const { doc } = parseDxfForLaser(buildDxf({ layers: [{ name: '雕刻' }, { name: '折弯' }], entities: [
      { t: 'LINE', layer: '雕刻', a: [0, 0], b: [10, 0] },
      { t: 'LINE', layer: '折弯', a: [0, 5], b: [10, 5] },
    ] }), 'zh.dxf');
    const line = (layer: string) => ({ entity: doc.entities.find((e) => e.layer === layer)!, layer, aci: 7, sourceId: layer });
    expect(laserBendLayers([line('折弯')], out, [], [line('雕刻')]).map((l) => l.name)).toEqual(['BEND', 'ENGRAVE']);
  });
});

describe('Engraved text on a layer named in another language is shown and can be kept (User Test r2)', () => {
  const dxf = () => buildDxf({
    layers: [{ name: 'CORTE' }, { name: 'GRABADO' }, { name: 'COTAS' }, { name: 'LAG7' }],
    entities: [
      { t: 'LWPOLYLINE', layer: 'CORTE', closed: true, pts: [[0, 0], [120, 0], [120, 80], [0, 80]] },
      { t: 'LINE', layer: 'GRABADO', a: [20, 60], b: [100, 60] },
      { t: 'TEXT', layer: 'GRABADO', p: [20, 40], h: 6, text: 'SOP-120' },
      { t: 'TEXT', layer: 'COTAS', p: [50, -10], h: 3.5, text: '120' },
      { t: 'TEXT', layer: 'LAG7', p: [5, 5], h: 3, text: 'A-1' },
    ],
  });
  const texts = (entities: readonly CadEntity[]) => entities.filter((e) => e.type === 'text').map((e) => `${e.layer}:${(e as { text?: string }).text}`).sort();

  it('»Remove text« hands it to the Texts rule, and the result says how many', () => {
    const { doc } = parseDxfForLaser(dxf(), 'es.dxf');
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile(), { engraveText: 'remove' });
    expect(res.engraveText).toEqual({ removed: 1, kept: 0 });
    expect(byLayer(parseDxf(writeLaserDxf(res, getDefaultLaserProfile().output, 'es').text, 'es_laser.dxf').entities)).toEqual({ CUT: ['polyline'], GRABADO: ['line'] });
  });

  for (const format of ['R12', 'R2000'] as const) {
    it(`${format}: by default the part number is engraved on its own layer, in the file and in the drawing; other texts still go`, () => {
      const { doc } = parseDxfForLaser(dxf(), 'es.dxf');
      const profile: LaserCleanupProfile = { ...getDefaultLaserProfile(), output: { ...getDefaultLaserProfile().output, format } };
      const res = cleanDocumentForLaser(doc, profile);
      expect(res.engraveText).toEqual({ removed: 0, kept: 1 });
      const written = parseDxf(writeLaserDxf(res, profile.output, 'es').text, 'es_laser.dxf').entities;
      expect(byLayer(written)).toEqual({ CUT: ['polyline'], GRABADO: ['line', 'text'] });
      expect(texts(written)).toEqual(['GRABADO:SOP-120']);
      const applied = applyLaserCleanupToDocument(doc, res, planLaserCleanupApply(res).childIds).entities;
      expect(byLayer(applied)).toEqual({ CORTE: ['polyline'], GRABADO: ['line', 'text'] });
    });
  }

  it('a layer the user engraves keeps its text too; a layer the user cuts does not get text on CUT', () => {
    const { doc } = parseDxfForLaser(dxf(), 'es.dxf');
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile(), { engraveText: 'keep', layerChoices: new Map([['lag7', 'engrave'], ['grabado', 'cut']]) });
    const written = parseDxf(writeLaserDxf(res, getDefaultLaserProfile().output, 'es').text, 'es_laser.dxf').entities;
    expect(texts(written)).toEqual(['LAG7:A-1']);
    expect(written.some((e) => e.layer === 'CUT' && e.type === 'text')).toBe(false);
  });

  it('the choice is part of the batch settings key', async () => {
    const { laserCleanupConfigKey } = await import('./laserCleanup');
    const p = getDefaultLaserProfile();
    expect(laserCleanupConfigKey(p, new Set(), new Map(), 'remove')).not.toBe(laserCleanupConfigKey(p));
    expect(laserCleanupConfigKey(p, new Set(), new Map(), 'keep')).toBe(laserCleanupConfigKey(p));
  });
});
