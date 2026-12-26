import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry, createBlankDocument, enterBlockEditorSession, explodeEntity, explodeInsertOneLevel, makeBaseProps,
  resolveInsertEntities, type CadDocument, type CadEntity, type DimensionEntity, type InsertEntity,
} from '@core/index';
import { splitBlockSource } from '@core/blockFieldEntry';
import { dimensionDisplayGeometry } from '@core/dimensionDisplay';
import { parseDwg } from '../dwg/reader';
import { writeDwgR2000 } from '../dwg/r2000Writer';
import { exportMultiLayoutPdf } from '../export/multiPagePdf';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { exportDocumentToSvg } from '../export/svgExporter';
import { parseDxf } from './parser';
import { writeDxf } from './writer';

// Synthetic 40 mm span and X=37. LT 2027 plots the definition's measurement in both spaces,
// even when mirrored or enlarged. EXPLODE makes the dimensions belong to the destination.
function fixture() {
  const d = createBlankDocument('Blocks', 'mm');
  const origin = { x: 0, y: 0 };
  const linear: DimensionEntity = {
    ...makeBaseProps(d), type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
    p1: { x: 10, y: 30 }, p2: { x: 50, y: 30 }, textPos: { x: 30, y: 42 },
    styleOverrides: { linearFactor: -2, precision: 2 },
  };
  const ord: DimensionEntity = {
    ...linear, id: 'ord', dimType: 'ordinate', ordinatePlain: true, ordinateAxis: 'x',
    p1: { x: 37, y: 10 }, p2: { x: 37, y: 25 }, textPos: { x: 37, y: 25 },
  };
  const sheet = d.layouts[0];
  const dims = [linear, ord];
  sheet.paperEntities = dims;
  const modelDims = dims.map(e => ({ ...e, id: 'm' + e.id }));
  d.entities = modelDims;
  for (const [name, selected] of [['A', modelDims], ['P', dims]] as const) {
    const { geometry } = splitBlockSource(selected, origin, d);
    d.blocks[name] = { name, basePoint: origin, entities: geometry.map(e => ({ ...e, id: name + e.id })) };
  }
  const insert = (blockName: string, x: number): InsertEntity => ({
    ...makeBaseProps(d), type: 'insert', blockName, position: { x, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
  });
  const a = insert('A', 60), p = insert('P', 120);
  d.entities = [a, p];
  sheet.paperEntities = [...dims, insert('A', 60), insert('P', 120)];
  return { d, a, p, sheet, insert };
}

function labels(d: CadDocument, entities: CadEntity[]): string[] {
  return entities.flatMap(e => e.type === 'insert' ? labels(d, resolveInsertEntities(e, d))
    : e.type === 'dimension' ? [dimensionDisplayGeometry(e, d).label] : []);
}

const model = ['40.00', '37.00'], paper = ['80.00', '74.00'];

describe('negative DIMLFAC in block definitions', () => {
  it('keeps the original measurement on screen, in the block editor, nested and across viewports', () => {
    const { d, sheet, p, insert } = fixture();
    d.activeSpace = sheet.id;
    expect(labels(d, d.entities)).toEqual([...model, ...paper]);
    expect(labels(d, sheet.paperEntities!)).toEqual([...paper, ...model, ...paper]);
    const editing = enterBlockEditorSession(d, 'P')!.editingEntities;
    expect(labels({ ...d, activeSpace: 'model', entities: editing }, editing)).toEqual(paper);
    d.blocks.N = { name: 'N', basePoint: { x: 0, y: 0 }, entities: [p] };
    expect(labels(d, [insert('N', 20)])).toEqual(paper);
    expect(exportDocumentToSvg(d)).toContain('80.00');
    const pdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(d));
    expect(pdf).toContain('(40.00)');
    expect(pdf).toContain('(74.00)');
    const parts = explodeEntity(d.blocks.P.entities[0], d)!;
    expect(parts.some(e => e.type === 'text' && e.text === '80.00')).toBe(true);
  });

  it('keeps XREF block measurements and model viewport measurements independent of the sheet', () => {
    const { d, sheet, p, a } = fixture();
    d.entities = [a];
    sheet.viewports = [{
      id: 'vp', x: 10, y: 80, width: 110, height: 70, scale: 1, locked: false, frozenLayers: [],
      camera: { x: 90, y: 25, zoom: 1 },
    }];
    const xref: CadEntity = {
      ...makeBaseProps(d), type: 'xref', name: 'ref', fileName: 'ref.dxf', loaded: true,
      position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, entities: [p],
    };
    sheet.paperEntities = [xref];
    const pdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(d));
    for (const n of [...model, ...paper]) expect(pdf).toContain('(' + n + ')');
    d.entities = [xref];
    const svg = exportDocumentToSvg(d);
    for (const n of paper) expect(svg).toContain(n);
    for (const n of model) expect(svg).not.toContain('>' + n + '<');
  });

  it('does not remeasure a scaled or mirrored copy until EXPLODE', () => {
    const { d, a, p, sheet } = fixture();
    const scaled = { ...a, scaleX: -2, scaleY: 2 };
    expect(labels(d, [scaled])).toEqual(model);
    expect(labels(d, [{ ...scaled, scaleY: 3 }])).toEqual(model);
    expect(labels(d, [{ ...p, scaleX: -2, scaleY: 2 }])).toEqual(paper);
    sheet.paperEntities = explodeInsertOneLevel(scaled, d).entities;
    expect(labels(d, sheet.paperEntities)).toEqual(['160.00', '148.00']);
    d.entities = explodeInsertOneLevel(p, d).entities;
    expect(labels(d, d.entities)).toEqual(model);
  });

  it('ignores a stale stored measurement and keeps a block editable', () => {
    const { d } = fixture();
    const saved = writeDxf(d);
    const stale = saved.replace(/(\n42\r?\n)80(?:\.0+)?(?=\r?\n)/, (_, prefix) => prefix + '99');
    expect(stale).not.toBe(saved);
    const copy = parseDxf(stale, 'stale.dxf');
    expect(labels(copy, copy.blocks.P.entities)).toEqual([model[0], paper[1]]);
    const span = d.blocks.P.entities[0] as DimensionEntity;
    expect(computeDimensionGeometry({ ...span, p2: { x: 60, y: 30 } }, d).label).toBe('100.00');
  });

  it('scales the nominal and alternate measurement once, leaving tolerances and positive factors alone', () => {
    const { d } = fixture();
    const dim = d.blocks.P.entities[0] as DimensionEntity;
    dim.styleOverrides = { ...dim.styleOverrides, toleranceMode: 'symmetrical', toleranceUpper: 0.05, altUnits: true, altScale: 0.5 };
    expect(computeDimensionGeometry(dim, d).label).toBe('80.00 ±0.05 [40.00]');
    dim.styleOverrides = { linearFactor: 3, precision: 2 };
    expect(computeDimensionGeometry(dim, d).label).toBe('120.00');
  });

  it.each(['f2d', 'dxf', 'dwg'])('retains the definition and negative factor through %s', async format => {
    const { d } = fixture();
    const copy = format === 'f2d' ? deserializeProject(serializeProject(d), 'blocks.f2d')
      : format === 'dxf' ? parseDxf(writeDxf(d), 'blocks.dxf')
      : (await parseDwg(writeDwgR2000(d), 'blocks.dwg')).doc;
    expect(labels(copy, copy.entities)).toEqual([...model, ...paper]);
    expect(labels(copy, copy.layouts[0].paperEntities!)).toEqual([...paper, ...model, ...paper]);
    expect((copy.blocks.P.entities[0] as DimensionEntity).styleOverrides?.linearFactor).toBe(-2);
  });
});
