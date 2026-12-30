import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity, type Layer } from '@core/index';
import { pt } from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { buildSvgFile, serializeDrawingForFormat } from './batchFileOps';
import { deserializeProject, serializeProject } from './projectIO';
import { exportDocumentToSvg } from './svgExporter';
import { svgExportOptions } from './svgCutFile';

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

const count = (svg: string, re: RegExp) => (svg.match(re) ?? []).length;
/** Elements per layer group, in the viewing copy. */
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

describe('Ordinary SVG retains drawing annotations', () => {
  it('For viewing is unchanged: every layer, the dimensions and the page, byte for byte as before', () => {
    const doc = plate();
    const view = buildSvgFile(doc, {}, 'en');
    expect(view.svg).toBe(exportDocumentToSvg(doc, svgExportOptions(doc)));
    expect(count(view.svg, /<text/g)).toBe(4);
    expect(byLayer(view.svg)).toMatchObject({ DIMENSIONS: expect.any(Number), CENTER: 2, '0': 2 });
    expect(view.notices).toEqual([]);
    const plain = decoder.decode(serializeDrawingForFormat(doc, 'svg', undefined, 'en').bytes);
    expect(plain).toBe(view.svg);
  });

  it.each(['0', 'DIMENSIONS'])('retains the drawing through F2D and DXF on %s', (layer) => {
    const doc = plate(layer, '0');
    doc.entities.push({ ...makeBaseProps(doc), layer: '0', type: 'leader',
      points: [pt(150, 70), pt(140, 60)], text: 'R2', textHeight: 3 });
    const stale = { purpose: 'cut', textToLines: true, cutFile: undefined };
    for (const drawing of [doc, deserializeProject(serializeProject(doc), 'A'), parseDxf(writeDxf(doc), 'A.dxf')]) {
      const file = buildSvgFile(drawing, stale, 'en');
      expect(file.svg).toEqual(exportDocumentToSvg(drawing, svgExportOptions(drawing)));
      expect(file.svg).toContain('<rect ');
      expect(file.svg).toContain('>R2</text>');
      expect(count(file.svg, /<text/g)).toBeGreaterThanOrEqual(5);
      expect(file.svg).toContain('x1="42" y1="-40" x2="58" y2="-40"');
      expect(file.svg).toContain('x1="50" y1="-32" x2="50" y2="-48"');
    }
  });
});
