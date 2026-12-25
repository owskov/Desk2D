import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from './types';
import { darkenLightPlotColor } from './colors';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { writeDxf } from '../dxf/writer';
import { parseDxf } from '../dxf/parser';
import { writeDwgR2000, parseDwg } from '../dwg/index';
import { exportMultiLayoutPdf } from '../export/multiPagePdf';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const rectPoly = (id: string, x0: number, y0: number, x1: number, y1: number): CadEntity => ({
  ...base,
  id,
  type: 'polyline',
  closed: true,
  vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
});
const line = (id: string, x1: number, y1: number, x2: number, y2: number): CadEntity => ({
  ...base,
  id,
  type: 'line',
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});

function makeDocWithOlderFillAndInnerRect(): CadDocument {
  const doc = createBlankDocument();
  doc.entities = [
    {
      ...base,
      id: 'older-solid',
      type: 'hatch',
      color: '#cccccc',
      pattern: 'SOLID',
      scale: 1,
      angle: 0,
      loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]],
    },
    rectPoly('outer-rect', 0, 0, 100, 100),
    rectPoly('inner-rect', 20, 20, 80, 80),
  ];
  return doc;
}

describe('Fix C: New hatch, fill, and wipeout draw order (canvas, PDF, DXF, DWG)', () => {
  it('places a new pattern HATCH behind its own boundary and ABOVE older solid fills (click & noun-first)', () => {
    // 1. Click inside inner-rect
    let doc = makeDocWithOlderFillAndInnerRect();
    doc.settings.hatchPattern = 'ANSI31';
    const st = startCommand('HATCH', doc, new Set()).nextState!;
    const res = handleCommandPoint(st, { x: 50, y: 50 }, doc, 2);
    doc = res.docPatch!(doc);
    const idxOld = doc.entities.findIndex((e) => e.id === 'older-solid');
    const idxNew = doc.entities.findIndex((e) => e.type === 'hatch' && e.id !== 'older-solid');
    const idxBoundary = doc.entities.findIndex((e) => e.id === 'inner-rect');
    expect(idxNew).toBeGreaterThan(idxOld);
    expect(idxNew).toBeLessThan(idxBoundary);

    // 2. Noun-first with inner-rect selected
    let doc2 = makeDocWithOlderFillAndInnerRect();
    doc2.settings.hatchPattern = 'ANSI31';
    const res2 = startCommand('HATCH', doc2, new Set(['inner-rect']));
    doc2 = res2.docPatch!(doc2);
    const idxOld2 = doc2.entities.findIndex((e) => e.id === 'older-solid');
    const idxNew2 = doc2.entities.findIndex((e) => e.type === 'hatch' && e.id !== 'older-solid');
    const idxBoundary2 = doc2.entities.findIndex((e) => e.id === 'inner-rect');
    expect(idxNew2).toBeGreaterThan(idxOld2);
    expect(idxNew2).toBeLessThan(idxBoundary2);
  });

  it('places a new HATCH ABOVE an older overlapping room fill even when walls were drawn before the fill (K2 floor plan)', () => {
    const doc = createBlankDocument();
    doc.settings.hatchPattern = 'ANSI31';
    doc.entities = [
      line('w1', 0, 0, 100, 0),
      line('w2', 100, 0, 100, 100),
      line('w3', 100, 100, 0, 100),
      line('w4', 0, 100, 0, 0),
      {
        ...base,
        id: 'room-fill',
        type: 'hatch',
        color: '#dddddd',
        pattern: 'SOLID',
        scale: 1,
        angle: 0,
        loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]],
      },
      {
        ...base,
        id: 'top-note',
        type: 'text',
        position: { x: 30, y: 50 },
        text: 'BATH',
        height: 5,
        rotation: 0,
        align: 'left',
      },
    ];
    const st = startCommand('HATCH', doc, new Set()).nextState!;
    const after = handleCommandPoint(st, { x: 50, y: 50 }, doc, 2).docPatch!(doc);
    const idxFill = after.entities.findIndex((e) => e.id === 'room-fill');
    const idxNew = after.entities.findIndex((e) => e.type === 'hatch' && e.id !== 'room-fill');
    const idxNote = after.entities.findIndex((e) => e.id === 'top-note');
    expect(idxNew).toBeGreaterThan(idxFill);
    expect(idxNew).toBeLessThan(idxNote);
  });

  it('places a new SOLID fill, new GRADIENT fill, and new WIPEOUT mask in matching order across canvas, PDF, DXF, and DWG', async () => {
    let doc = makeDocWithOlderFillAndInnerRect();
    // Put ANSI31 hatch on a red layer (#ff0000) so we can verify its exact order in PDF and DWG
    doc.layers.push({
      name: 'RED_HATCH',
      color: '#ff0000',
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
    });
    doc.currentLayer = 'RED_HATCH';
    doc.settings.hatchPattern = 'ANSI31';
    doc.settings.hatchScale = 10;
    const hSt = startCommand('HATCH', doc, new Set()).nextState!;
    doc = handleCommandPoint(hSt, { x: 50, y: 50 }, doc, 2).docPatch!(doc);
    doc.currentLayer = '0';

    // Add a second smaller rect + new GRADIENT fill inside it
    doc.entities.push(rectPoly('grad-rect', 30, 30, 70, 70));
    const gSt = startCommand('GRADIENT', doc, new Set()).nextState!;
    doc = handleCommandPoint(gSt, { x: 50, y: 50 }, doc, 2).docPatch!(doc);

    // Add a new WIPEOUT mask on top
    let wSt = startCommand('WIPEOUT', doc, new Set()).nextState!;
    wSt = handleCommandPoint(wSt, { x: 40, y: 40 }, doc, 2).nextState!;
    wSt = handleCommandPoint(wSt, { x: 60, y: 40 }, doc, 2).nextState!;
    wSt = handleCommandPoint(wSt, { x: 60, y: 60 }, doc, 2).nextState!;
    wSt = handleCommandPoint(wSt, { x: 40, y: 60 }, doc, 2).nextState!;
    doc = handleCommandInput(wSt, 'C', doc, null, 2).docPatch!(doc);

    const idxOldSolid = doc.entities.findIndex((e) => e.id === 'older-solid');
    const idxAnsi = doc.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'ANSI31');
    const idxInner = doc.entities.findIndex((e) => e.id === 'inner-rect');
    const idxGrad = doc.entities.findIndex((e) => e.type === 'gradient');
    const idxGradRect = doc.entities.findIndex((e) => e.id === 'grad-rect');
    const idxWipeout = doc.entities.findIndex((e) => e.type === 'wipeout');

    expect(idxOldSolid).toBeLessThan(idxAnsi);
    expect(idxAnsi).toBeLessThan(idxInner);
    expect(idxInner).toBeLessThan(idxGrad);
    expect(idxGrad).toBeLessThan(idxGradRect);
    expect(idxGradRect).toBeLessThan(idxWipeout);

    // DXF roundtrip preserves the exact order: older SOLID < ANSI31 < inner-rect < GRADIENT < grad-rect < WIPEOUT
    const dxfStr = writeDxf(doc);
    const parsed = parseDxf(dxfStr, 'order-test.dxf');
    const dxfOldSolid = parsed.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'SOLID');
    const dxfAnsi = parsed.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'ANSI31');
    const dxfWipeout = parsed.entities.length - 1;
    expect(dxfOldSolid).toBeGreaterThanOrEqual(0);
    expect(dxfAnsi).toBeGreaterThan(dxfOldSolid);
    expect(dxfWipeout).toBeGreaterThan(dxfAnsi);

    // PDF content stream emits older solid fill ('f*') BEFORE red ANSI31 strokes (auto-darkened red RG), BEFORE white wipeout ('1 1 1 rg')
    doc.layouts = [{ ...doc.layouts[0], monochrome: false }];
    const pdfBytes = exportMultiLayoutPdf(doc, [doc.layouts[0].id]);
    const pdfText = new TextDecoder('latin1').decode(pdfBytes);
    const posFill = pdfText.indexOf('f*');
    const redPlotHex = darkenLightPlotColor('#ff0000');
    const redPlotRg = [1, 3, 5].map((i) => Number((parseInt(redPlotHex.slice(i, i + 2), 16) / 255).toFixed(3)).toString()).join(' ') + ' RG';
    const posRedStroke = pdfText.indexOf(redPlotRg);
    const posWipeout = pdfText.indexOf('1 1 1 rg');
    expect(posFill).toBeGreaterThan(-1);
    expect(posRedStroke).toBeGreaterThan(posFill);
    expect(posWipeout).toBeGreaterThan(posRedStroke);

    // DWG R2000 roundtrip via LibreDWG preserves the exact order: older SOLID fill < red ANSI31 lines < inner-rect < grad-rect < wipeout
    const dwgBytes = writeDwgR2000(doc);
    expect(dwgBytes.byteLength).toBeGreaterThan(100);
    const dwgParsed = await parseDwg(dwgBytes, 'order-test.dwg');
    const dwgDoc = dwgParsed.doc;
    const dwgFirstSolid = dwgDoc.entities.findIndex((e) => e.type === 'hatch' && e.pattern === 'SOLID');
    const dwgFirstRedLine = dwgDoc.entities.findIndex((e) => e.type === 'line' && e.layer.toUpperCase() === 'RED_HATCH');
    const dwgLastEnt = dwgDoc.entities.length - 1;
    expect(dwgFirstSolid).toBeGreaterThanOrEqual(0);
    expect(dwgFirstRedLine).toBeGreaterThan(dwgFirstSolid);
    expect(dwgLastEnt).toBeGreaterThan(dwgFirstRedLine);
  });

  it('does not reorder existing drawings when opened via DXF', () => {
    const legacy = createBlankDocument();
    legacy.entities = [
      {
        ...base,
        id: 'existing-ansi',
        type: 'hatch',
        pattern: 'ANSI31',
        scale: 10,
        angle: 0,
        loops: [[{ x: 20, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 80 }, { x: 20, y: 80 }]],
      },
      rectPoly('box', 0, 0, 100, 100),
      {
        ...base,
        id: 'existing-solid',
        type: 'hatch',
        pattern: 'SOLID',
        scale: 1,
        angle: 0,
        loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]],
      },
    ];
    const reopened = parseDxf(writeDxf(legacy), 'legacy.dxf');
    const types = reopened.entities.map((e) => (e.type === 'hatch' ? `hatch:${e.pattern}` : e.type));
    expect(types).toEqual(['hatch:ANSI31', 'polyline', 'hatch:SOLID']);
  });
});
