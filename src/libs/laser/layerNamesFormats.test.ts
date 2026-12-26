/**
 * laser-lagnavne-02: layer names in Turkish, Chinese, German, Spanish and Polish, read from DXF, DWG and SVG all the
 * way to the laser file. The files go through the loader Laser Clean uses, so cut, engraving, bend and left-out
 * layers come out as they would for the user, and a layer whose name says nothing is asked about.
 */
import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import type { CadEntity } from '@core/index';
import { writeDwgR2000 } from '../dwg/r2000Writer';
import { parseExternalCadFileForNesting } from '../../components/nestingFileLoader';
import { cleanDocumentForLaser, getDefaultLaserProfile, LASER_BEND_LAYER, LASER_ENGRAVE_LAYER, laserFileLayerName, writeLaserDxf, type LaserCleanupProfile } from './laserCleanup';
import { laserLayerPlanView } from './laserLayerPlanView';
import { buildDxf } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';

interface Plate {
  lang: string;
  cut: string;
  hole: string;
  engrave: string;
  bend: string;
  dimension: string;
  text: string;
  unknown: string;
}

const PLATES: Plate[] = [
  { lang: 'tr', cut: 'KESİM', hole: 'DELİKLER', engrave: 'GRAVÜR', bend: 'BÜKÜM', dimension: 'ÖLÇÜ', text: 'METİN', unknown: 'KATMAN7' },
  { lang: 'zh', cut: '切割', hole: '孔', engrave: '雕刻', bend: '折弯', dimension: '尺寸', text: '文字', unknown: '图层7' },
  { lang: 'de', cut: 'ZUSCHNITT', hole: 'BOHRUNGEN', engrave: 'GRAVUR', bend: 'BIEGELINIEN', dimension: 'BEMASSUNG', text: 'BESCHRIFTUNG', unknown: 'EBENE7' },
  { lang: 'es', cut: 'CONTORNO', hole: 'AGUJEROS', engrave: 'GRABADO', bend: 'PLEGADO', dimension: 'COTAS', text: 'TEXTO', unknown: 'CAPA7' },
  { lang: 'pl', cut: 'CIĘCIE', hole: 'OTWORY', engrave: 'GRAWEROWANIE', bend: 'GIĘCIE', dimension: 'WYMIARY', text: 'OPISY', unknown: 'WARSTWA7' },
];

const layersOf = (p: Plate) => [p.cut, p.hole, p.engrave, p.bend, p.dimension, p.text, p.unknown];

/** A 200 × 120 plate: outline, 2 holes, 2 engraved lines, a bend line, a dimension line, a text, a small square on the unknown layer. */
function plateDxf(p: Plate): string {
  return buildDxf({
    layers: layersOf(p).map((name) => ({ name, color: 7 })),
    entities: [
      { t: 'LWPOLYLINE', layer: p.cut, closed: true, pts: [[0, 0], [200, 0], [200, 120], [0, 120]] },
      { t: 'CIRCLE', layer: p.hole, c: [30, 30], r: 6 },
      { t: 'CIRCLE', layer: p.hole, c: [170, 30], r: 6 },
      { t: 'LINE', layer: p.engrave, a: [60, 80], b: [140, 80] },
      { t: 'LINE', layer: p.engrave, a: [60, 90], b: [140, 90] },
      { t: 'LINE', layer: p.bend, a: [100, 0], b: [100, 120] },
      { t: 'LINE', layer: p.dimension, a: [0, -10], b: [200, -10] },
      { t: 'TEXT', layer: p.text, p: [10, 100], h: 4, text: 'P-1' },
      { t: 'LWPOLYLINE', layer: p.unknown, closed: true, pts: [[150, 60], [170, 60], [170, 75], [150, 75]] },
    ],
  });
}

/** The same plate as an SVG with one named group per layer, in millimetres. */
function plateSvg(p: Plate): string {
  const g = (name: string, body: string) => `<g inkscape:groupmode="layer" inkscape:label="${name}">${body}</g>`;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="200mm" height="140mm" viewBox="0 -10 200 140">',
    g(p.cut, '<rect x="0" y="0" width="200" height="120" fill="none" stroke="#000"/>'),
    g(p.hole, '<circle cx="30" cy="90" r="6" fill="none" stroke="#000"/><circle cx="170" cy="90" r="6" fill="none" stroke="#000"/>'),
    g(p.engrave, '<line x1="60" y1="40" x2="140" y2="40" stroke="#000"/><line x1="60" y1="30" x2="140" y2="30" stroke="#000"/>'),
    g(p.bend, '<line x1="100" y1="0" x2="100" y2="120" stroke="#000"/>'),
    g(p.dimension, '<line x1="0" y1="130" x2="200" y2="130" stroke="#000"/>'),
    g(p.text, '<text x="10" y="20" font-size="4">P-1</text>'),
    g(p.unknown, '<rect x="150" y="45" width="20" height="15" fill="none" stroke="#000"/>'),
    '</svg>',
  ].join('');
}

type Format = 'dxf' | 'dwg' | 'svg';

function fileFor(p: Plate, format: Format): File {
  const name = `plate-${p.lang}.${format}`;
  if (format === 'dxf') return new File([plateDxf(p)], name);
  if (format === 'svg') return new File([plateSvg(p)], name);
  const dwg = writeDwgR2000(parseDxf(plateDxf(p), `plate-${p.lang}.dxf`));
  return new File([new Uint8Array(dwg)], name);
}

async function load(p: Plate, format: Format) {
  const res = await parseExternalCadFileForNesting(fileFor(p, format), 'mm', { keepUnsupportedUnitDeclaration: true });
  if (!res.ok) throw new Error(res.error);
  return res.doc;
}

function countByLayer(entities: readonly CadEntity[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of entities) out[e.layer] = (out[e.layer] ?? 0) + 1;
  return out;
}

describe('layer names from DXF, DWG and SVG to the laser file', () => {
  for (const p of PLATES) {
    for (const format of ['dxf', 'dwg', 'svg'] as const) {
      it(`${p.lang} ${format}: every layer keeps its name when the file is read`, async () => {
        const doc = await load(p, format);
        const names = new Set(doc.entities.map((e) => e.layer));
        for (const name of layersOf(p)) expect(names.has(name), `${name} in ${[...names].join(', ')}`).toBe(true);
      });

      it(`${p.lang} ${format}: cut, holes and the unknown layer on CUT, ${p.engrave} engraved, bend, dimension and text left out`, async () => {
        const doc = await load(p, format);
        const profile = getDefaultLaserProfile();
        const res = cleanDocumentForLaser(doc, profile);
        const view = laserLayerPlanView([res.layerPlan], profile.output);
        // The overview: what is cut, engraved and left out, and the one layer it asks about.
        expect([...view.cut].sort()).toEqual([p.cut, p.hole, p.unknown].sort());
        expect(view.engrave).toEqual([p.engrave]);
        expect([...view.removed].sort()).toEqual([p.bend, p.dimension, p.text].sort());
        expect(view.unknown).toEqual([p.unknown.toLowerCase()]);
        // The saved file, read again.
        const engraveFile = res.layerPlan.find((r) => r.name === p.engrave)?.fileLayer ?? p.engrave;
        const written = countByLayer(parseDxf(writeLaserDxf(res, profile.output, `plate-${p.lang}`).text, `plate-${p.lang}_laser.dxf`).entities);
        expect(written).toEqual({ CUT: 4, [laserName(engraveFile, profile, LASER_ENGRAVE_LAYER)]: 2 });
      });

      it(`${p.lang} ${format}: with bend lines kept, ${p.bend} goes on its own layer, never on CUT`, async () => {
        const doc = await load(p, format);
        const base = getDefaultLaserProfile();
        const profile: LaserCleanupProfile = { ...base, rules: { ...base.rules, bend: false } };
        const res = cleanDocumentForLaser(doc, profile);
        const view = laserLayerPlanView([res.layerPlan], profile.output);
        expect(view.bend).toEqual([p.bend]);
        expect(view.cut).not.toContain(p.bend);
        const written = countByLayer(parseDxf(writeLaserDxf(res, profile.output, `plate-${p.lang}`).text, `plate-${p.lang}_laser.dxf`).entities);
        expect(written.CUT).toBe(4);
        const bendFile = res.bendLines.map((b) => b.layer);
        expect(bendFile.length).toBe(1);
        expect(written[laserName(bendFile[0], profile, LASER_BEND_LAYER)]).toBe(1);
      });

      it(`${p.lang} ${format}: one choice engraves the unknown layer, and nothing is asked any more`, async () => {
        const doc = await load(p, format);
        const profile = getDefaultLaserProfile();
        const res = cleanDocumentForLaser(doc, profile, { layerChoices: new Map([[p.unknown.toLowerCase(), 'engrave']]) });
        const view = laserLayerPlanView([res.layerPlan], profile.output);
        expect(view.unknown).toEqual([]);
        expect([...view.engrave].sort()).toEqual([p.engrave, p.unknown].sort());
        const written = parseDxf(writeLaserDxf(res, profile.output, `plate-${p.lang}`).text, `plate-${p.lang}_laser.dxf`).entities;
        expect(countByLayer(written).CUT).toBe(3);
      });
    }
  }
});

/** The layer name the saved file uses (R12 writes plain letters). */
function laserName(name: string, profile: LaserCleanupProfile, fallback: string): string {
  return laserFileLayerName(name, profile.output, fallback);
}
