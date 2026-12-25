import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  hiddenCurrentLayerNote,
  makeBaseProps,
  type CadDocument,
  type CadEntity,
} from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage } from '@core/i18n';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { serializeProject, deserializeProject } from '@export/projectIO';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { dwgLossQuestion, dwgLossQuestionFiles } from '@export/saveNotice';
import { parseDwg } from '@dwg/reader';
import { nestParts2D } from '../libs/cam/nestingEngine';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

/**
 * gns-lag-blokke-01 (facit L2, L5, L6, L10, L11). A received drawing with nine layers keeps nine, new dimensions
 * follow the drawing's own dimension layer, and the current layer can never be frozen.
 */
const P = (pairs: Array<[number, string | number]>) => pairs.map(([c, v]) => `${c}\n${v}`).join('\n');
const T9_LAYERS = ['0', 'VAEG', 'DOER', 'VINDUE', 'MAAL-KUNDE', 'TEKST-KUNDE', 'AKSE', 'MOEBEL', 'SKJULT'];

/** Synthetic DXF as another program writes it: nine layers, no DEFPOINTS, two dimensions on MAAL-KUNDE. */
function t9Dxf(): string {
  const layer = (n: string, i: number) => P([[0, 'LAYER'], [2, n], [70, 0], [62, (i % 7) + 1], [6, 'CONTINUOUS']]);
  const line = (l: string, y: number) => P([[0, 'LINE'], [8, l], [10, 0], [20, y], [11, 100], [21, y]]);
  const dim = (y: number) => P([[0, 'DIMENSION'], [8, 'MAAL-KUNDE'], [2, '*D' + y], [10, 50], [20, y + 10], [11, 50], [21, y + 12],
    [70, 0], [13, 0], [23, y], [14, 100], [24, y]]);
  return [
    P([[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1015'], [9, '$CLAYER'], [8, 'VAEG'], [0, 'ENDSEC']]),
    P([[0, 'SECTION'], [2, 'TABLES'], [0, 'TABLE'], [2, 'LAYER'], [70, T9_LAYERS.length]]),
    ...T9_LAYERS.map(layer),
    P([[0, 'ENDTAB'], [0, 'ENDSEC'], [0, 'SECTION'], [2, 'ENTITIES']]),
    ...T9_LAYERS.slice(1).filter((l) => l !== 'MAAL-KUNDE').map((l, i) => line(l, i * 10)),
    dim(200), dim(300),
    P([[0, 'ENDSEC'], [0, 'EOF']]),
  ].join('\n') + '\n';
}
const names = (d: CadDocument) => d.layers.map((l) => l.name);

function dimLinear(doc: CadDocument) {
  let st = startCommand('DIMLINEAR', doc, new Set()).nextState!;
  st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 0).nextState!;
  st = handleCommandPoint(st, { x: 10, y: 0 }, doc, 0).nextState!;
  const res = handleCommandPoint(st, { x: 5, y: 5 }, doc, 0);
  const next = res.docPatch!(doc);
  return { res, next, dim: next.entities[next.entities.length - 1] };
}

function layerCommand(doc: CadDocument, option: string, target: string) {
  const st = handleCommandInput(startCommand('-LAYER', doc, new Set()).nextState!, option, doc, null, 0).nextState!;
  const res = handleCommandInput(st, target, doc, null, 0);
  return { res, next: res.docPatch ? res.docPatch(doc) : doc };
}

describe('layers of a received drawing (gns-lag-blokke-01)', () => {
  it('opens a nine-layer DXF with its nine layers in file order and saves nine in DXF, .f2d and DWG', async () => {
    const opened = parseDxf(t9Dxf(), 'T9');
    expect(names(opened)).toEqual(T9_LAYERS);
    expect(names(parseDxf(writeDxf(opened), 'T9'))).toEqual(T9_LAYERS);
    expect(names(deserializeProject(serializeProject(opened)))).toEqual(T9_LAYERS);
    const dwg = (await parseDwg(serializeDrawingDwg(opened).bytes, 'T9.dwg')).doc;
    expect(names(dwg).slice().sort()).toEqual(T9_LAYERS.slice().sort());
  });

  it('keeps DEFPOINTS when the file has it, and new drawings keep all their starter layers', () => {
    const withDefpoints = t9Dxf().replace(P([[0, 'LAYER'], [2, 'SKJULT']]), P([[0, 'LAYER'], [2, 'DEFPOINTS'], [70, 0], [62, 7], [0, 'LAYER'], [2, 'SKJULT']]));
    expect(names(parseDxf(withDefpoints, 'T10'))).toContain('DEFPOINTS');
    expect(names(createBlankDocument())).toContain('DEFPOINTS');
  });

  it('nesting creates DEFPOINTS for its sheet frames when the drawing has no such layer', () => {
    const doc = parseDxf(t9Dxf(), 'T9');
    const part = { ...makeBaseProps(doc), layer: 'VAEG', type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 0, y: 20 }] } as CadEntity;
    doc.entities.push(part);
    const res = nestParts2D(doc, [part.id], { sheetWidth: 100, sheetHeight: 100, spacing: 2, sheetMargin: 2, drawSheetFrames: true });
    expect(res.doc.entities.some((e) => e.layer === 'DEFPOINTS')).toBe(true);
    const defpoints = res.doc.layers.filter((l) => l.name === 'DEFPOINTS');
    expect(defpoints).toHaveLength(1);
    expect(defpoints[0].printable).toBe(false);
  });
});

describe('new dimensions follow the drawing (gns-lag-blokke-01, fault c)', () => {
  it('lands on the customer dimension layer, says so and adds no layer', () => {
    const doc = parseDxf(t9Dxf(), 'T9');
    expect(doc.currentLayer).toBe('VAEG');
    const { res, next, dim } = dimLinear(doc);
    expect(dim.type).toBe('dimension');
    expect(dim.layer).toBe('MAAL-KUNDE');
    expect(next.layers).toHaveLength(9);
    expect(res.logs?.join('\n')).toContain('Placed on layer "MAAL-KUNDE"');
  });

  it('also when an older save left an unused DIMENSIONS layer behind', () => {
    const doc = parseDxf(t9Dxf(), 'T9');
    doc.layers.push({ ...doc.layers[0], name: 'DIMENSIONS' });
    expect(dimLinear(doc).dim.layer).toBe('MAAL-KUNDE');
  });

  it('keeps DIMENSIONS in a new drawing and says nothing when the dimension goes on the current layer', () => {
    const blank = createBlankDocument();
    expect(dimLinear(blank).dim.layer).toBe('DIMENSIONS');
    const doc = parseDxf(t9Dxf(), 'T9');
    doc.currentLayer = 'MAAL-KUNDE';
    const { res, dim } = dimLinear(doc);
    expect(dim.layer).toBe('MAAL-KUNDE');
    expect(res.logs?.join('\n')).not.toContain('Placed on layer');
  });
});

describe('the current layer is never frozen (gns-lag-blokke-01, fault a)', () => {
  it('-LAYER Freeze refuses the current layer with a message and still freezes the others', () => {
    const doc = createBlankDocument();
    doc.layers.push({ ...doc.layers[0], name: 'A' });
    const only = layerCommand(doc, 'F', '0');
    expect(only.res.docPatch).toBeUndefined();
    expect(only.next.layers.find((l) => l.name === '0')!.frozen).toBe(false);
    expect(only.res.logs?.[0]).toContain('The current layer "0" cannot be frozen');
    const both = layerCommand(doc, 'F', '0,A');
    expect(both.next.layers.find((l) => l.name === '0')!.frozen).toBe(false);
    expect(both.next.layers.find((l) => l.name === 'A')!.frozen).toBe(true);
    const all = layerCommand(doc, 'F', '*');
    expect(all.next.layers.find((l) => l.name === '0')!.frozen).toBe(false);
    expect(all.next.layers.filter((l) => l.frozen)).toHaveLength(doc.layers.length - 1);
  });

  it('LAYFRZ on an object of the current layer says it cannot, instead of "Froze layer"', () => {
    const doc = createBlankDocument();
    const line = { ...makeBaseProps(doc), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } } as CadEntity;
    doc.entities.push(line);
    const res = startCommand('LAYFRZ', doc, new Set([line.id]));
    expect(res.docPatch).toBeUndefined();
    expect(res.logs?.[0]).toContain('cannot be frozen');
  });

  it('making a frozen layer current thaws it', () => {
    const doc = createBlankDocument();
    doc.layers.push({ ...doc.layers[0], name: 'A', frozen: true });
    const set = layerCommand(doc, 'S', 'A');
    expect(set.next.currentLayer).toBe('A');
    expect(set.next.layers.find((l) => l.name === 'A')!.frozen).toBe(false);
    const make = layerCommand(doc, 'M', 'A');
    expect(make.next.layers.find((l) => l.name === 'A')!.frozen).toBe(false);
  });

  it('says once that new objects land on a current layer that is off, and again after it was shown', () => {
    const doc = createBlankDocument();
    doc.layers = doc.layers.map((l) => (l.name === '0' ? { ...l, visible: false } : l));
    const warned = new Set<string>();
    const add = (d: CadDocument): CadDocument => ({ ...d, entities: [...d.entities,
      { ...makeBaseProps(d), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } } as CadEntity] });
    const one = add(doc);
    expect(hiddenCurrentLayerNote(doc, one, 'tab', warned)).toContain('The current layer "0" is turned off or frozen');
    expect(hiddenCurrentLayerNote(one, add(one), 'tab', warned)).toBeNull();
    const shown = { ...one, layers: one.layers.map((l) => ({ ...l, visible: true })) };
    expect(hiddenCurrentLayerNote(one, shown, 'tab', warned)).toBeNull();
    const hiddenAgain = { ...shown, layers: shown.layers.map((l) => (l.name === '0' ? { ...l, frozen: true } : l)) };
    expect(hiddenCurrentLayerNote(hiddenAgain, add(hiddenAgain), 'tab', warned)).toContain('turned off or frozen');
    // A visible current layer and an edit without new objects say nothing.
    expect(hiddenCurrentLayerNote(createBlankDocument(), add(createBlankDocument()), 'other', warned)).toBeNull();
    expect(hiddenCurrentLayerNote(doc, { ...doc }, 'third', warned)).toBeNull();
  });

  it('shows the new lines in every language', async () => {
    const doc = parseDxf(t9Dxf(), 'T9');
    const lines = [
      dimLinear(doc).res.logs!.find((l) => l.includes('Placed on layer'))!,
      layerCommand(createBlankDocument(), 'F', '0').res.logs![0],
      hiddenCurrentLayerNote(createBlankDocument(), { ...createBlankDocument(), layers: [], entities: [] }, 'x', new Set()) ?? '',
    ].filter(Boolean);
    const blank = createBlankDocument();
    blank.layers = blank.layers.map((l) => ({ ...l, visible: false }));
    lines.push(hiddenCurrentLayerNote(blank, { ...blank, entities: [{ ...makeBaseProps(blank), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } } as CadEntity] }, 'y', new Set())!);
    expect(lines).toHaveLength(3);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      await loadAppLanguage(lang);
      for (const line of lines) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
        expect(shown).not.toMatch(/\{(cmd|layer|current)\}/);
      }
    }
  });
});

describe('an external reference in a received DXF (gns-lag-blokke-01, facit B9)', () => {
  const xrefDxf = () => [
      P([[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1015'], [0, 'ENDSEC']]),
      P([[0, 'SECTION'], [2, 'BLOCKS'], [0, 'BLOCK'], [8, '0'], [2, 'GRUND'], [70, 4], [10, 0], [20, 0], [3, 'GRUND'], [1, 'grund.dwg'], [0, 'ENDBLK'],
        [0, 'BLOCK'], [8, '0'], [2, 'OVERLAY'], [70, 12], [10, 0], [20, 0], [3, 'OVERLAY'], [1, 'ref/overlay.dxf'], [0, 'ENDBLK'], [0, 'ENDSEC']]),
      P([[0, 'SECTION'], [2, 'ENTITIES'], [0, 'INSERT'], [8, '0'], [2, 'GRUND'], [10, 0], [20, 0], [0, 'INSERT'], [8, '0'], [2, 'OVERLAY'], [10, 5], [20, 5],
        [0, 'ENDSEC'], [0, 'EOF']]),
    ].join('\n') + '\n';
  it('keeps its flag and path after open and save, also with the file missing', () => {
    const opened = parseDxf(xrefDxf(), 'XR');
    expect(opened.blocks.GRUND.xref).toEqual({ path: 'grund.dwg' });
    expect(opened.blocks.OVERLAY.xref).toEqual({ path: 'ref/overlay.dxf', overlay: true });
    for (const round of [parseDxf(writeDxf(opened), 'XR'), deserializeProject(serializeProject(opened))]) {
      expect(round.blocks.GRUND.xref).toEqual({ path: 'grund.dwg' });
      expect(round.blocks.OVERLAY.xref).toEqual({ path: 'ref/overlay.dxf', overlay: true });
      expect(round.entities.filter((e) => e.type === 'insert')).toHaveLength(2);
    }
    // An ordinary block stays ordinary.
    const plain = createBlankDocument();
    plain.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [] };
    plain.entities.push({ ...makeBaseProps(plain), type: 'insert', blockName: 'B', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);
    expect(parseDxf(writeDxf(plain), 'P').blocks.B?.xref).toBeUndefined();
  });

  it('names the lost links, by file name only, in the question before saving as DWG', () => {
    const opened = parseDxf(xrefDxf(), 'XR');
    const { notices } = serializeDrawingDwg(opened);
    expect(notices).toContain('External references saved as empty blocks (2: grund.dwg, overlay.dxf)');
    const en = dwgLossQuestion(notices, 'en');
    expect(en?.message).toContain('2 external references (grund.dwg, overlay.dxf) are saved as empty blocks');
    expect(en?.message).not.toContain('ref/');
    const files = dwgLossQuestionFiles([{ fileName: 'a.dxf', notices }, { fileName: 'b.dxf', notices }], 'en');
    expect(files?.message).toContain('a.dxf (2 external references as empty blocks)');
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      expect(dwgLossQuestion(notices, lang)?.message, lang).toContain('grund.dwg, overlay.dxf');
    }
    // A drawing without references asks nothing about them.
    expect(serializeDrawingDwg(createBlankDocument()).notices.join(' ')).not.toMatch(/External references/);
  });
});
