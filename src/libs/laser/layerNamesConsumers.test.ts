/**
 * laser-lagnavne-01, part 4: every place that reads layer names follows the shared 13-language list — 2D Nesting,
 * CNC / CAM, Illustrator → Laser, the cut-path check behind the Pre-Export Check and the SVG cutting file — and the English
 * names they knew before still give the same answer.
 */
import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { isMarkingLayer, isNonCuttingLayer, nestParts2D, type NestOptions } from '../cam/nestingEngine';
import { isCamPartCandidate } from '../cam/camOps';
import { exportDocumentToSvg } from '../export/svgExporter';
import { checkCutPaths } from './cutPathCheck';
import { classifyLayerAutoRole as aiLaserLayerRole, getAiLaserPreset, prepareAiForLaser } from './aiToLaser';
import { nestMarkingDrawing } from '../../../test-lab/fixtures/nest-marking-dxf.mjs';
import { makeTextPlaqueDxf } from '../../../test-lab/fixtures/synthetic-laser-text-dxf.mjs';
import { aiLaserLeftOutCount, prepareAiForLaserWithText, type AiLaserTextResult } from './aiLaserText';

const line = (doc: CadDocument, layer: string, x1: number, y1: number, x2: number, y2: number, extra: Partial<CadEntity> = {}): CadEntity =>
  ({ ...makeBaseProps(doc), layer, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 }, ...extra }) as CadEntity;

function withLayers(names: string[]): CadDocument {
  const d = createBlankDocument('Lag', 'mm');
  d.layers = [...d.layers, ...names.map((name) => ({ ...d.layers[0], name }))];
  return d;
}

describe('2D Nesting follows the shared list', () => {
  it('carries engraving and bend layers in any language as marking, and leaves out dimension and text layers', () => {
    for (const name of ['GRABADO', 'GRAVYR', 'INCISIONE', 'GRAWEROWANIE', '雕刻', 'PLEGADO', 'BUIGLIJNEN', 'BÜKÜM', 'ENGRAVE', 'BEND']) expect(isMarkingLayer(name), name).toBe(true);
    for (const name of ['COTAS', 'TEKST', 'MAATVOERING', 'WYMIARY', 'HARTLIJN', 'HJÆLPELINJER', '辅助线', 'TEXT', 'DIMENSIONS', 'DEFPOINTS']) expect(isNonCuttingLayer(name), name).toBe(true);
    for (const name of ['CONTORNO', 'PART_1', 'SKYLT', '0', 'FRAME', 'COTAS_PLATE']) expect(isNonCuttingLayer(name), name).toBe(false);
  });

  it('does not ask about a Swedish engraving layer: GRAVYR is carried as marking with the parts', () => {
    const doc = parseDxf(nestMarkingDrawing().dxf.replace(/\bSKYLT\b/g, 'GRAVYR'), 'SKYLT.dxf');
    const r = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 1500, sheetHeight: 1000, spacing: 5, quality: 'fast', timeBudgetMs: 4000,
      excludeNonCuttingLayers: true, attachMarkings: true, outputLayer: 'NESTED', undecidedLayers: 'mark',
    } as NestOptions);
    expect(r.doubtfulLayers).toEqual([]);
    const placed = r.addedEntities.filter((e) => e.nestCopy?.role === 'part');
    expect(placed.filter((e) => e.layer === 'GRAVYR' && !e.nestCopy?.mark)).toEqual([]);
    expect(placed.filter((e) => e.layer === 'GRAVYR' && e.nestCopy?.mark).length).toBeGreaterThan(0);
  });
});

describe('CNC / CAM follows the shared list', () => {
  it('never takes an outline on a dimension, text, centre or construction layer as a part, in any language', () => {
    const doc = withLayers(['COTAS', 'TEKST', 'EKSEN', 'AUXILIAR', 'CONTORNO', 'NOTES']);
    const at = (layer: string) => isCamPartCandidate(doc, line(doc, layer, 0, 0, 10, 0));
    expect(['COTAS', 'TEKST', 'EKSEN', 'AUXILIAR', 'NOTES'].filter(at)).toEqual([]);
    expect(at('CONTORNO')).toBe(true);
    expect(at('0')).toBe(true);
  });
});

describe('AI → Laser follows the shared list', () => {
  it('gives each layer its role by name in every language', () => {
    const role = (name: string) => aiLaserLayerRole(name, true, undefined, false, {});
    expect(['CONTORNO', 'SNIJDEN', 'KESIM', '切割'].map(role)).toEqual(['cut', 'cut', 'cut', 'cut']);
    expect(['GRABADO', 'GRAVURE', 'GRAVAÇÃO', '雕刻'].map(role)).toEqual(['engrave', 'engrave', 'engrave', 'engrave']);
    expect(['PLEGADO', 'PIEGATURA', 'GIĘCIE', '折弯'].map(role)).toEqual(['score', 'score', 'score', 'score']);
    expect(['COTAS', 'TESTO', 'EKSEN', 'POMOCNICZE'].map(role)).toEqual(['ignore', 'ignore', 'ignore', 'ignore']);
  });

  it('a Spanish engraving layer comes out as engraving, never as a cut', () => {
    const doc = withLayers(['CONTORNO', 'GRABADO']);
    doc.entities = [
      line(doc, 'CONTORNO', 0, 0, 100, 0), line(doc, 'CONTORNO', 100, 0, 100, 50), line(doc, 'CONTORNO', 100, 50, 0, 50), line(doc, 'CONTORNO', 0, 50, 0, 0),
      line(doc, 'GRABADO', 20, 25, 80, 25),
    ];
    const res = prepareAiForLaser(doc, getAiLaserPreset('auto'));
    expect(res.layers.find((l) => l.name === 'GRABADO')?.effectiveRole).toBe('engrave');
    expect(res.engraveEntities.length).toBeGreaterThan(0);
    expect(res.cutEntities.every((e) => e.layer !== 'GRABADO')).toBe(true);
  });

  it('the text on a French GRAVURE plaque (K1) is engraved in Auto; on SKYLT it is named as left out', () => {
    const engraved = prepareAiForLaserWithText(parseDxf(makeTextPlaqueDxf('GRAVURE'), 'pl07.dxf'), getAiLaserPreset('auto'), null, 'en') as AiLaserTextResult;
    expect(engraved.stats.cutCount).toBe(3);
    expect(engraved.stats.engraveCount).toBeGreaterThan(0);
    expect(engraved.text?.engravedTexts).toBe(2);
    expect(aiLaserLeftOutCount(engraved)).toBe(0);
    expect(engraved.cutEntities.every((e) => e.layer === 'CUT')).toBe(true);
    const unknown = prepareAiForLaserWithText(parseDxf(makeTextPlaqueDxf('SKYLT'), 'pl07.dxf'), getAiLaserPreset('auto'), null, 'en') as AiLaserTextResult;
    expect(unknown.stats.engraveCount).toBe(0);
    expect(aiLaserLeftOutCount(unknown)).toBe(2);
  });
});

describe('Pre-Export Check and the SVG cutting file follow the shared list', () => {
  it('the cut-path check looks only at cut layers: an open engraving or bend line in any language is not a cut', () => {
    const doc = withLayers(['GRABADO', 'PLEGADO', 'CONTORNO']);
    doc.entities = [line(doc, 'GRABADO', 0, 0, 50, 0), line(doc, 'PLEGADO', 0, 10, 50, 10)];
    expect(checkCutPaths(doc).paths).toBe(0);
    doc.entities.push(line(doc, 'CONTORNO', 0, 20, 50, 20));
    expect(checkCutPaths(doc).paths).toBe(1);
  });

  it('the SVG cutting file keeps the dashes of a bend line on PLEGADO and draws a dashed cut solid', () => {
    const doc = withLayers(['PLEGADO', 'CONTORNO']);
    doc.entities = [
      line(doc, 'PLEGADO', 0, 0, 50, 0, { linetype: 'DASHED' } as Partial<CadEntity>),
      line(doc, 'CONTORNO', 0, 10, 50, 10, { linetype: 'DASHED' } as Partial<CadEntity>),
    ];
    const svg = exportDocumentToSvg(doc, { cutFile: true, background: false, constructionLines: false });
    const dashed = (svg.match(/stroke-dasharray="[^"]+"/g) ?? []).length;
    expect(dashed).toBe(1);
  });
});
