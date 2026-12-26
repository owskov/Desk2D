import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity, type Layer } from '@core/index';
import { pt } from '@geom/index';
import { writeDxf } from '@dxf/index';
import { loadAppLanguage } from '@core/i18n';
import { exportDocumentToSvg } from './svgExporter';
import { serializeDrawingForFormat } from './batchFileOps';
import { nestParts2D } from '@cam/nestingEngine';
import { nestLayerQuestion } from '../laser/layerRoles';
import { inspectNestExport, nestExportQuestionText, nestSheetsLeftOutNotice, nestSheetsOnlyDoc } from '@cam/nestExport';

// svg-skaerefil-lag-01: after NEST, Export SVG asks »Sheets only« (the cutting file) or »Whole drawing«. The whole
// drawing stays whole, but the question now says what else it holds that is not for cutting (dimensions, DEFPOINTS,
// Plot-off and helper layers, by the shared layer rule). The sheets-only file says what it leaves out, by layer, and
// how lines of a part get in. An ordinary SVG (no nest) is unchanged.

const decoder = new TextDecoder();

function addLayer(doc: CadDocument, name: string, color: string, extra: Partial<Layer> = {}) {
  doc.layers.push({ ...doc.layers[0], name, color, ...extra });
}

/** A plate with a hole, an engraving line and an unknown-layer line inside it, two dimensions, a DEFPOINTS frame, a Plot-off line and a centre line. */
function plateDrawing(units: 'mm' | 'in') {
  const doc = createBlankDocument(units);
  doc.settings.units = units;
  doc.name = 'Beslag';
  const k = units === 'in' ? 1 / 25.4 : 1;
  addLayer(doc, 'PLADE', '#ff0000');
  addLayer(doc, 'GRAVERING', '#00ff00');
  addLayer(doc, 'MÅL', '#00ffff');
  addLayer(doc, 'CENTER', '#ffff00');
  addLayer(doc, 'XYZ', '#ff00ff');
  addLayer(doc, 'DEFPOINTS', '#ffffff', { printable: false });
  addLayer(doc, 'NOPLOT', '#0000ff', { printable: false });
  const on = (layer: string) => ({ ...makeBaseProps(doc), id: createId(), layer, color: 'BYLAYER' });
  const P = (x: number, y: number) => pt(x * k, y * k);
  const plate = { ...on('PLADE'), type: 'polyline', closed: true, vertices: [P(0, 0), P(120, 0), P(120, 80), P(0, 80)] } as CadEntity;
  const hole = { ...on('PLADE'), type: 'circle', center: P(60, 40), radius: 10 * k } as CadEntity;
  const engrave = { ...on('GRAVERING'), type: 'line', p1: P(10, 10), p2: P(40, 10) } as CadEntity;
  const unknown = { ...on('XYZ'), type: 'line', p1: P(100, 60), p2: P(110, 70) } as CadEntity;
  const dim = { ...on('MÅL'), type: 'dimension', dimType: 'linear', p1: P(0, 80), p2: P(120, 80), textPos: P(60, 95), linearDir: 'horizontal' } as CadEntity;
  const dimOn0 = { ...on('0'), type: 'dimension', dimType: 'linear', p1: P(120, 0), p2: P(120, 80), textPos: P(135, 40), linearDir: 'vertical' } as CadEntity;
  const frame = { ...on('DEFPOINTS'), type: 'polyline', closed: true, vertices: [P(-20, -20), P(160, -20), P(160, 120), P(-20, 120)] } as CadEntity;
  const noPlot = { ...on('NOPLOT'), type: 'line', p1: P(0, -10), p2: P(120, -10) } as CadEntity;
  const center = { ...on('CENTER'), type: 'line', p1: P(60, -5), p2: P(60, 85) } as CadEntity;
  doc.entities.push(plate, hole, engrave, unknown, dim, dimOn0, frame, noPlot, center);
  return { doc, plate, hole, engrave, unknown };
}

/** NEST of the plate (with its hole, engraving and the XYZ line) twice on a 300 × 200 mm sheet, next to the original. */
function nested(units: 'mm' | 'in') {
  const { doc, plate, hole, engrave, unknown } = plateDrawing(units);
  const k = units === 'in' ? 1 / 25.4 : 1;
  const res = nestParts2D(doc, [plate.id, hole.id, engrave.id, unknown.id], {
    sheetWidth: 300 * k, sheetHeight: 200 * k, spacing: 5 * k, timeBudgetMs: 800,
    quantities: { [plate.id]: 2 }, origin: { x: 400 * k, y: 0 }, attachMarkings: true,
  });
  expect(res.placedCount).toBe(2);
  return res.doc;
}

/** Layer group ids in the order the SVG holds them ("PLADE", "PLADE-2" → "PLADE"). */
function layerGroups(svg: string): string[] {
  return [...new Set([...svg.matchAll(/<g id="layer-([^"]+?)(?:-\d+)?"(?: data-layer="([^"]+)")?/g)].map((m) => m[2] ?? m[1]))];
}

const svgOf = (doc: CadDocument) => decoder.decode(serializeDrawingForFormat(doc, 'svg', undefined, 'en').bytes);

describe('svg-skaerefil-lag-01: the export question says what Whole drawing holds that is not for cutting', () => {
  for (const units of ['mm', 'in'] as const) {
    it(`counts dimensions and helper lines by the shared layer rule (${units}), never the parts, engraving or unknown layers`, () => {
      const info = inspectNestExport(nested(units));
      expect(info.ask).toBe(true);
      // MÅL and the dimension on layer 0; DEFPOINTS frame, Plot-off line and centre line. Not the NEST sheet frame.
      expect(info.notForCutting).toEqual({ dimensions: 2, helperLines: 3, helperTexts: 0 });
      const text = nestExportQuestionText(info, 'en');
      expect(text.wholeNote).toBe('Whole drawing also holds what is not for cutting: 2 dimensions, 3 helper lines.');
      expect(text.detail).toMatch(/^Sheets only is the file for cutting: the packed parts \(2\)/);
    });
  }

  it('says it in Danish, and singular for one of each', async () => {
    await loadAppLanguage('da');
    const { doc } = plateDrawing('mm');
    const info = inspectNestExport(nested('mm'));
    expect(nestExportQuestionText(info, 'da').wholeNote).toBe('Hele tegningen har også det, der ikke skal skæres: 2 mål, 3 hjælpestreger.');
    const one = inspectNestExport({ ...doc, entities: [...doc.entities.filter((e) => e.layer !== 'NOPLOT' && e.layer !== 'CENTER' && e.layer !== '0'),
      { ...doc.entities[0], id: createId(), nestCopy: { role: 'part', run: 'r', place: 0, sheet: 0 } }] });
    expect(one.notForCutting).toEqual({ dimensions: 1, helperLines: 1, helperTexts: 0 });
    expect(nestExportQuestionText(one, 'en').wholeNote).toBe('Whole drawing also holds what is not for cutting: 1 dimension, 1 helper line.');
  });

  it('a hidden helper layer and marking layers are not counted; nothing to say gives no line', () => {
    const { doc } = plateDrawing('mm');
    const packed = { ...doc.entities[0], id: createId(), nestCopy: { role: 'part' as const, run: 'r', place: 0, sheet: 0 } };
    const bare = { ...doc, entities: [doc.entities[0], doc.entities[2], doc.entities[3], packed] };
    expect(inspectNestExport(bare).notForCutting).toEqual({ dimensions: 0, helperLines: 0, helperTexts: 0 });
    expect(nestExportQuestionText(inspectNestExport(bare), 'en').wholeNote).toBe('');
    const hidden = { ...doc, layers: doc.layers.map((l) => (l.name === 'CENTER' ? { ...l, visible: false } : l)), entities: [...doc.entities, packed] };
    expect(inspectNestExport(hidden).notForCutting?.helperLines).toBe(2);
  });

  it('Whole drawing stays whole: every visible layer and the dimensions are in its SVG', () => {
    const svg = svgOf(nested('mm'));
    expect(layerGroups(svg)).toEqual(expect.arrayContaining(['PLADE', 'GRAVERING', 'XYZ', 'MÅL', '0', 'DEFPOINTS', 'NOPLOT', 'CENTER']));
    expect((svg.match(/<text/g) ?? []).length).toBe(2);
  });
});

describe('svg-skaerefil-lag-01: Sheets only, the cutting file', () => {
  for (const units of ['mm', 'in'] as const) {
    it(`SVG and DXF hold the same cuts, the true size and the colour of each role (${units})`, () => {
      const sheets = nestSheetsOnlyDoc(nested(units));
      const svg = svgOf(sheets);
      const dxf = writeDxf(sheets);
      const dxfCircles = (dxf.match(/\n\s*0\r?\nCIRCLE\r?\n/g) ?? []).length;
      const dxfPlates = (dxf.match(/\n\s*0\r?\nLWPOLYLINE\r?\n/g) ?? []).length;
      expect([dxfPlates, dxfCircles]).toEqual([2, 2]);
      expect((svg.match(/<circle /g) ?? []).length).toBe(dxfCircles);
      expect((svg.match(/<g id="layer-PLADE[^"]*"[^>]*>[\s\S]*?<\/g>/g) ?? []).join('').match(/<(path|polyline|polygon) /g)?.length).toBe(dxfPlates);
      // No dimension, DEFPOINTS, Plot-off, centre line or unknown line in the cutting file; the engraving follows the parts.
      expect(layerGroups(svg).sort()).toEqual(['GRAVERING', 'PLADE']);
      expect(svg).not.toMatch(/<text/);
      // True size: the root carries the drawing unit, so a laser program reads it 1:1.
      const [, w, h] = /width="([\d.]+)(?:mm|in)" height="([\d.]+)(?:mm|in)"/.exec(svg) ?? [];
      expect(svg).toMatch(units === 'mm' ? /width="[\d.]+mm" height="[\d.]+mm"/ : /width="[\d.]+in" height="[\d.]+in"/);
      expect(Number(w)).toBeGreaterThan(Number(h));
      // Colour per role, as the layers (and the DXF) say: cut red, engraving green.
      const groupColour = (layer: string) => new RegExp(`<g id="layer-${layer}"[^>]*>\\s*<[^>]*stroke="([^"]+)"`).exec(svg)?.[1]?.toLowerCase();
      expect(groupColour('PLADE')).toBe('#ff0000');
      expect(groupColour('GRAVERING')).toBe('#00ff00');
    });
  }

  it('the notice after saving names what is left out, by layer and count, and how lines of a part get in', async () => {
    const info = inspectNestExport(nested('mm'));
    const notice = nestSheetsLeftOutNotice(info, 'en');
    expect(notice).toMatch(/^Not in the file: /);
    expect(notice).toMatch(/lines on layer XYZ: 2/);
    expect(notice).toMatch(/To keep lines that belong to a part, choose “Keep as marking \(not cut\)” for their layer in 2D Nesting and nest again\.$/);
    expect(notice).not.toMatch(/layer (PLADE|GRAVERING)\b/);
    await loadAppLanguage('da');
    expect(nestSheetsLeftOutNotice(info, 'da')).toMatch(/^Ikke med i filen: .*linjer på laget XYZ: 2.*»Behold som markering \(skæres ikke\)«/);
  });

  it('the notice counts dimensions and helper lines as the question does, and names other layers on the parts (User Test R1 F1, R2)', async () => {
    const info = inspectNestExport(nested('mm'));
    // The question said "2 dimensions, 3 helper lines"; the notice says the same, not "MÅL: 1, CENTER: 2" on the parts.
    expect(nestExportQuestionText(info, 'en').wholeNote).toMatch(/2 dimensions, 3 helper lines\./);
    expect(nestSheetsLeftOutNotice(info, 'en')).toMatch(/^Not in the file: what is not for cutting \(2 dimensions, 3 helper lines\), on the parts \(lines on layer XYZ: 2\)\. /);
    expect(nestSheetsLeftOutNotice(info, 'en')).not.toMatch(/layer (MÅL|CENTER|DEFPOINTS|NOPLOT)\b/);
    await loadAppLanguage('da');
    expect(nestSheetsLeftOutNotice(info, 'da')).toMatch(/^Ikke med i filen: det, der ikke skal skæres \(2 mål, 3 hjælpestreger\), på delene \(linjer på laget XYZ: 2\)\. /);
  });

  it('Keep as marking is only named when 2D Nesting has that button for a left-out layer (User Test R1 F2)', () => {
    const { doc, plate, hole, engrave, unknown } = plateDrawing('mm');
    // Without the XYZ line only the centre line crosses the plate: CENTER is left out by its name, 2D Nesting asks nothing.
    const noXyz = { ...doc, entities: doc.entities.filter((e) => e.id !== unknown.id) };
    const res = nestParts2D(noXyz, [plate.id, hole.id, engrave.id], {
      sheetWidth: 300, sheetHeight: 200, spacing: 5, timeBudgetMs: 800, quantities: { [plate.id]: 2 }, origin: { x: 400, y: 0 }, attachMarkings: true,
    });
    const info = inspectNestExport(res.doc);
    const notice = nestSheetsLeftOutNotice(info, 'en');
    expect(notice).toBe('Not in the file: what is not for cutting (2 dimensions, 3 helper lines).');
    expect(info.helperLayers).toContain('CENTER');
    expect(info.keepableLayers).toEqual([]);
    // With it, XYZ is a layer 2D Nesting asks about, so the notice points there (and only XYZ is keepable).
    expect(inspectNestExport(nested('mm')).keepableLayers).toEqual(['XYZ']);
  });

  it('nestLayerQuestion is the rule 2D Nesting asks by', () => {
    expect(nestLayerQuestion('XYZ')).toBe('always');
    expect(nestLayerQuestion('CENTER')).toBe('closed');
    expect(nestLayerQuestion('DIM')).toBe('closed');
    expect(nestLayerQuestion('0')).toBe('never');
    expect(nestLayerQuestion('GRAVERING')).toBe('never');
    expect(nestLayerQuestion('CUT')).toBe('never');
  });

  it('no notice when the sheets-only file leaves nothing out', () => {
    const { doc, plate } = plateDrawing('mm');
    const only = { ...doc, entities: doc.entities.filter((e) => e.layer === 'PLADE') };
    const res = nestParts2D(only, [plate.id, only.entities[1].id], { sheetWidth: 300, sheetHeight: 200, spacing: 5, timeBudgetMs: 500, origin: { x: 400, y: 0 } });
    expect(nestSheetsLeftOutNotice(inspectNestExport(res.doc), 'en')).toBe('');
  });

  it('NEST_SHEET and NEST_LABELS: a frame or label of a nest counts once as a sheet mark, an untagged one once as helper', () => {
    const { doc, plate } = plateDrawing('mm');
    const only = { ...doc, entities: doc.entities.filter((e) => e.layer === 'PLADE') };
    const res = nestParts2D(only, [plate.id, only.entities[1].id], { sheetWidth: 300, sheetHeight: 200, spacing: 5, timeBudgetMs: 500, origin: { x: 400, y: 0 } });
    // The nest's own frames and labels, moved onto NEST_SHEET / NEST_LABELS (as in a sheet DXF): still sheet marks only.
    const onNestLayers = res.doc.entities.map((e) => (e.nestCopy?.role === 'sheet' ? { ...e, layer: e.type === 'text' ? 'NEST_LABELS' : 'NEST_SHEET' } : e));
    const base = inspectNestExport(res.doc);
    const tagged = inspectNestExport({ ...res.doc, entities: onNestLayers });
    expect(tagged.sheetMarks).toBe(base.sheetMarks);
    expect(tagged.notForCutting).toEqual({ dimensions: 0, helperLines: 0, helperTexts: 0 });
    // The same frame and a label without the nest's tag (a drawing that came back from a DXF): helper, counted once.
    const on = { ...makeBaseProps(res.doc), color: 'BYLAYER' };
    const loose = [
      { ...on, id: createId(), layer: 'NEST_SHEET', type: 'polyline', closed: true, vertices: [pt(400, 0), pt(700, 0), pt(700, 200), pt(400, 200)] },
      { ...on, id: createId(), layer: 'NEST_LABELS', type: 'text', position: pt(400, 210), text: 'SHEET 1', height: 5, rotation: 0 },
    ] as CadEntity[];
    const withLoose = inspectNestExport({ ...res.doc, entities: [...onNestLayers, ...loose] });
    expect(withLoose.sheetMarks).toBe(base.sheetMarks);
    expect(withLoose.notForCutting).toEqual({ dimensions: 0, helperLines: 1, helperTexts: 1 });
  });
});

describe('svg-skaerefil-lag-01: an ordinary SVG is unchanged', () => {
  it('without a nest: dimensions, DEFPOINTS and every visible layer stay, with the page background', () => {
    const { doc } = plateDrawing('mm');
    const svg = svgOf(doc);
    expect(svg).toBe(exportDocumentToSvg(doc, { theme: 'light', background: true, constructionLines: true, cutFile: false }));
    expect(layerGroups(svg)).toEqual(expect.arrayContaining(['PLADE', 'GRAVERING', 'MÅL', '0', 'DEFPOINTS', 'NOPLOT', 'CENTER', 'XYZ']));
    expect((svg.match(/<text/g) ?? []).length).toBe(2);
    expect(svg).toMatch(/<rect /);
  });
});
