import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity, type Layer } from '@core/index';
import { loadAppLanguage } from '@core/i18n';
import { pt } from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { inspectNestExport } from '@cam/nestExport';
import { buildSvgFile, serializeDrawingForFormat } from './batchFileOps';
import { deserializeProject, serializeProject } from './projectIO';
import { exportDocumentToSvg } from './svgExporter';
import { svgCutDoc, svgCutSummary, svgExportOptions } from './svgCutFile';

// svg-skaerefil-maal-01 (V3, User Test R1 on beta.40): the SVG »For a cutter or plotter« held the dimensions with their
// arrows and text and the centre lines, and a cutter cuts every line in the file. It now leaves out what the shared
// rule of 2D Nesting, CNC and Laser Studio calls not for cutting, says how much before and after the export, names the
// dashed lines it keeps, and never writes an empty file without a word. For viewing is unchanged.

const decoder = new TextDecoder();

function addLayer(doc: CadDocument, name: string, extra: Partial<Layer> = {}) {
  doc.layers.push({ ...doc.layers[0], name, color: '#ffffff', linetype: 'CONTINUOUS', ...extra });
}

/** The R1 plate (A.f2d): a 140 × 60 outline and a Ø10 hole on 0, X/Y dimensions, a Ø dimension and two centre lines. */
function plate(dimLayer = 'DIMENSIONS', centreLayer = 'CENTER') {
  const doc = createBlankDocument('mm');
  doc.name = 'A';
  for (const name of ['DIMENSIONS', 'CENTER', 'GRAVERING', 'BUK', 'XYZ']) addLayer(doc, name);
  addLayer(doc, 'DEFPOINTS', { printable: false });
  addLayer(doc, 'NOPLOT', { printable: false });
  doc.layers = doc.layers.map((l) => (l.name === 'CENTER' ? { ...l, linetype: 'CENTER' } : l));
  const on = (layer: string) => ({ ...makeBaseProps(doc), id: createId(), layer, color: 'BYLAYER', linetype: 'BYLAYER' });
  const outline = { ...on('0'), type: 'polyline', closed: true, vertices: [pt(0, 0), pt(140, 0), pt(140, 60), pt(0, 60)] } as CadEntity;
  const hole = { ...on('0'), type: 'circle', center: pt(50, 40), radius: 5 } as CadEntity;
  const dims = [
    { dimType: 'linear', linearDir: 'horizontal', p1: pt(0, 0), p2: pt(50, 40), textPos: pt(25, -15) },
    { dimType: 'linear', linearDir: 'vertical', p1: pt(0, 0), p2: pt(50, 40), textPos: pt(-15, 20) },
    { dimType: 'linear', linearDir: 'horizontal', p1: pt(0, 60), p2: pt(140, 60), textPos: pt(70, 75) },
    { dimType: 'diameter', p1: pt(50, 40), p2: pt(53.54, 43.54), textPos: pt(70, 50) },
  ].map((d) => ({ ...on(dimLayer), type: 'dimension', ...d }) as CadEntity);
  const centres = [
    { ...on(centreLayer), type: 'line', p1: pt(42, 40), p2: pt(58, 40) },
    { ...on(centreLayer), type: 'line', p1: pt(50, 32), p2: pt(50, 48) },
  ] as CadEntity[];
  doc.entities = [outline, hole, ...dims, ...centres];
  return doc;
}

const svgCut = (doc: CadDocument) => buildSvgFile(doc, { purpose: 'cut' }, 'en');
const count = (svg: string, re: RegExp) => (svg.match(re) ?? []).length;
/** Elements per layer group, as the cutter sees them. */
function byLayer(svg: string): Record<string, number> {
  const out: Record<string, number> = {};
  const stack: (string | null)[] = [];
  for (const m of svg.matchAll(/<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>/g)) {
    const [, close, tag, attrs, self] = m;
    if (tag === 'g') {
      if (close) stack.pop();
      else if (!self) stack.push((/data-layer="([^"]*)"/.exec(attrs) ?? /id="layer-([^"]*?)(?:-\d+)?"/.exec(attrs))?.[1] ?? null);
      continue;
    }
    if (close || !['line', 'path', 'polyline', 'polygon', 'circle', 'ellipse', 'rect', 'text'].includes(tag)) continue;
    const layer = stack.find((x) => x != null) ?? '(top)';
    out[layer] = (out[layer] ?? 0) + 1;
  }
  return out;
}

describe('svg-skaerefil-maal-01: the file for a cutter leaves out what is not for cutting', () => {
  it('R1 plate: no dimension lines, arrows, text or centre lines; the outline and the hole stay, at true size', () => {
    const doc = plate();
    const { svg, notices, leftOut } = svgCut(doc);
    expect(byLayer(svg)).toEqual({ '0': 2 });
    // Export SVG shows this line in the notice after the export too, not only in the history.
    expect(leftOut).toBe('Left out of the file because a cutter would cut them: 4 dimensions, 2 helper lines.');
    expect(buildSvgFile(doc, { purpose: 'view' }, 'en').leftOut).toBeNull();
    expect(count(svg, /<text/g)).toBe(0);
    expect(count(svg, /<polygon/g)).toBe(0);
    expect(svg).toContain('<circle cx="50" cy="-40" r="5"');
    expect(svg).toMatch(/width="140mm" height="60mm"/);
    expect(notices).toEqual(['Left out of the file because a cutter would cut them: 4 dimensions, 2 helper lines.']);
    // The drawing itself is not changed.
    expect(doc.entities).toHaveLength(8);
  });

  it('dimensions on layer 0 are left out by type; centre lines on 0 are never guessed at, and named when dashed', () => {
    const plain = svgCut(plate('0', '0'));
    expect(byLayer(plain.svg)).toEqual({ '0': 4 });
    expect(plain.notices).toEqual(['Left out of the file because a cutter would cut them: 4 dimensions.']);
    const dashedDoc = plate('0', '0');
    dashedDoc.entities = dashedDoc.entities.map((e) => (e.type === 'line' ? { ...e, linetype: 'CENTER' } : e));
    const dashed = svgCut(dashedDoc);
    expect(byLayer(dashed.svg)).toEqual({ '0': 4 });
    expect(dashed.notices).toEqual([
      'Left out of the file because a cutter would cut them: 4 dimensions.',
      '2 dashed or centre lines stay in the file. A cutter cuts them as solid lines.',
    ]);
  });

  it('DEFPOINTS, Plot off and helper layers go; engraving, bend and unknown layers stay', () => {
    const doc = plate();
    const on = (layer: string) => ({ ...makeBaseProps(doc), id: createId(), layer, color: 'BYLAYER' });
    doc.entities.push(
      { ...on('DEFPOINTS'), type: 'polyline', closed: true, vertices: [pt(-20, -20), pt(160, -20), pt(160, 80), pt(-20, 80)] } as CadEntity,
      { ...on('NOPLOT'), type: 'line', p1: pt(0, -10), p2: pt(140, -10) } as CadEntity,
      { ...on('GRAVERING'), type: 'line', p1: pt(10, 10), p2: pt(40, 10) } as CadEntity,
      { ...on('BUK'), type: 'line', p1: pt(100, 0), p2: pt(100, 60), linetype: 'DASHED' } as CadEntity,
      { ...on('XYZ'), type: 'line', p1: pt(120, 50), p2: pt(130, 55) } as CadEntity,
    );
    const { svg, notices } = svgCut(doc);
    expect(byLayer(svg)).toEqual({ '0': 2, GRAVERING: 1, BUK: 1, XYZ: 1 });
    // The bend line on its marking layer is dashed on purpose: not named.
    expect(notices).toEqual(['Left out of the file because a cutter would cut them: 4 dimensions, 4 helper lines.']);
    // The same count as 2D Nesting's Whole drawing question, from the same rule.
    const packed = { ...doc.entities[0], id: createId(), nestCopy: { role: 'part' as const, run: 'r', place: 0, sheet: 0 } };
    expect(inspectNestExport({ ...doc, entities: [...doc.entities, packed] }).notForCutting).toEqual(svgCutDoc(doc).left);
  });

  it('hidden layers are not counted; a hidden dimension layer leaves nothing to say', () => {
    const doc = plate();
    doc.layers = doc.layers.map((l) => (l.name === 'DIMENSIONS' || l.name === 'CENTER' ? { ...l, visible: false } : l));
    const { svg, notices } = svgCut(doc);
    expect(byLayer(svg)).toEqual({ '0': 2 });
    expect(notices).toEqual([]);
  });

  it('blocks: dimensions and helper lines inside a block go per insert; its own outline stays; a helper insert goes whole', () => {
    const doc = plate();
    const part = doc.entities.filter((e) => e.layer === '0');
    const inside = doc.entities.filter((e) => e.layer !== '0').map((e) => ({ ...e, id: createId() }));
    doc.blocks.PLADE = { name: 'PLADE', basePoint: pt(0, 0), entities: [...part, ...inside] };
    const insert = (layer: string, x: number) =>
      ({ ...makeBaseProps(doc), id: createId(), layer, type: 'insert', blockName: 'PLADE', position: pt(x, 0), rotation: 0, scaleX: 1, scaleY: 1 }) as CadEntity;
    doc.entities = [insert('0', 0), insert('0', 200), insert('CENTER', 400)];
    const plan = svgCutDoc(doc);
    expect(plan.left).toEqual({ dimensions: 8, helperLines: 5, helperTexts: 0 });
    expect(plan.doc.blocks.PLADE.entities.map((e) => e.type)).toEqual(['polyline', 'circle']);
    expect(doc.blocks.PLADE.entities).toHaveLength(8);
    const { svg } = svgCut(doc);
    expect(count(svg, /<circle /g)).toBe(2);
    expect(count(svg, /<text/g)).toBe(0);
  });

  it('nothing left to cut: no silent empty file, the dialog blocks it and the notice says why', () => {
    const doc = plate();
    doc.entities = doc.entities.filter((e) => e.type === 'dimension');
    expect(svgCutSummary(doc).nothingLeft).toBe(true);
    expect(svgCut(doc).notices[0]).toBe(
      'Nothing is left to cut: the drawing holds only dimensions and helper lines. Choose For viewing, or put the parts on a layer that is not a helper layer.',
    );
    expect(svgCutSummary(plate()).nothingLeft).toBe(false);
    expect(svgCutSummary(createBlankDocument('mm')).nothingLeft).toBe(false);
  });

  it('text: helper text goes, text on a part layer stays named, Text to Lines works on what is left', () => {
    const doc = plate();
    const on = (layer: string) => ({ ...makeBaseProps(doc), id: createId(), layer, color: 'BYLAYER' });
    doc.entities.push(
      { ...on('0'), type: 'text', text: 'PLADE', position: pt(80, 20), height: 8, rotation: 0, align: 'left' } as CadEntity,
      { ...on('DIMENSIONS'), type: 'text', text: 'NOTE', position: pt(80, 70), height: 5, rotation: 0, align: 'left' } as CadEntity,
    );
    const summary = svgCutSummary(doc);
    expect(summary.left).toEqual({ dimensions: 4, helperLines: 2, helperTexts: 1 });
    expect(summary.lines + summary.kept).toBe(1);
    const asText = buildSvgFile(doc, { purpose: 'cut' }, 'en');
    expect(count(asText.svg, /<text/g)).toBe(1);
    expect(asText.notices).toContain('1 text object is text in the SVG file. A cutter does not cut it as letters.');
    const asLines = buildSvgFile(doc, { purpose: 'cut', textToLines: true }, 'en');
    expect(count(asLines.svg, /<text/g)).toBe(0);
    expect(asLines.notices).toEqual(['Left out of the file because a cutter would cut them: 4 dimensions, 2 helper lines, 1 helper text.']);
  });

  it('For viewing is unchanged: every layer, the dimensions and the page, byte for byte as before', () => {
    const doc = plate();
    const view = buildSvgFile(doc, { purpose: 'view' }, 'en');
    expect(view.svg).toBe(exportDocumentToSvg(doc, svgExportOptions('view', doc)));
    expect(count(view.svg, /<text/g)).toBe(4);
    expect(byLayer(view.svg)).toMatchObject({ DIMENSIONS: expect.any(Number), CENTER: 2, '0': 2 });
    expect(view.notices).toEqual([]);
    const plain = decoder.decode(serializeDrawingForFormat(doc, 'svg', undefined, 'en').bytes);
    expect(plain).toBe(view.svg);
  });

  it('the same file from the saved .f2d and from the reopened DXF, with dimensions on their layer and on 0', () => {
    for (const [dimLayer, centreLayer] of [['DIMENSIONS', 'CENTER'], ['0', 'CENTER']] as const) {
      const doc = plate(dimLayer, centreLayer);
      const first = svgCut(doc);
      const f2d = deserializeProject(serializeProject(doc), 'A');
      const dxf = parseDxf(writeDxf(doc), 'A.dxf');
      for (const again of [f2d, dxf]) {
        const next = svgCut(again);
        expect(byLayer(next.svg)).toEqual(byLayer(first.svg));
        expect(next.svg).toContain('<circle cx="50" cy="-40" r="5"');
        expect(count(next.svg, /<text|<polygon/g)).toBe(0);
        expect(next.notices).toEqual(first.notices);
      }
    }
  });

  it('says it in Danish', async () => {
    await loadAppLanguage('da');
    expect(buildSvgFile(plate(), { purpose: 'cut' }, 'da').notices).toEqual([
      'Udeladt af filen, fordi en skærer ville skære dem: 4 mål, 2 hjælpestreger.',
    ]);
  });
});
