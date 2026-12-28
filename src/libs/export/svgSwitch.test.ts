import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument, type SvgImportOptions } from './svgImporter';

const line = (x1: number, x2: number, attrs = '') =>
  `<line stroke="black" x1="${x1}" x2="${x2}" y1="25" y2="25" ${attrs}/>`;
const read = (content: string, options?: SvgImportOptions) => importSvgToCadDocument(
  `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50">${content}</svg>`,
  'switch', options,
);
const segment = (x1: number, x2: number, y = 25) => ({ type: 'line', p1: { x: x1, y }, p2: { x: x2, y } });
const fallback = line(65, 95);
const choice = (first: string) => `<switch>${first}${fallback}</switch>`;

describe('SVG switch selection', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([[10, 90, 20, 80], [10, 50, 65, 95]])(
    'keeps only x=%i..%i through project and DXF round trips', (a, b, c, d) => {
      const result = read(`<switch>${line(a, b)}${line(c, d)}</switch>`);
      expect(result.entityCount).toBe(1);
      expect(result.sizeMm).toEqual({ width: b - a, height: 0 });
      const project = serializeProject(result.doc);
      const dxf = writeDxf(result.doc);
      for (const entities of [result.doc.entities, JSON.parse(project).document.entities,
        deserializeProject(project).entities, parseDxf(dxf).entities]) {
        expect(entities).toMatchObject([segment(a, b)]);
      }
    },
  );

  it.each(['display="none"', 'visibility="hidden"', 'opacity="0"', 'style="display:none"'])(
    'does not try the fallback when the selected group has %s', attrs => {
      expect(read(choice(`<g ${attrs}>${line(10, 50)}</g>`) + line(1, 2)).doc.entities).toMatchObject([segment(1, 2)]);
    },
  );

  it('does not retry after an empty, unresolved or invalid choice', () => {
    for (const child of ['<g/>', '<use href="#missing"/>', '<line x2="3bad" stroke="red"/>']) {
      expect(read(choice(child)).doc.entities).toEqual([]);
    }
    expect(read(choice(line(10, 10))).doc.entities).toMatchObject([segment(10, 10)]);
  });

  it('respects inherited visibility and explicit overrides in the selected group', () => {
    const body = choice(`<g visibility="hidden">${line(1, 2)}${line(3, 5, 'visibility="visible"')}</g>`);
    expect(read(body).doc.entities).toMatchObject([segment(3, 5)]);
    expect(read(choice(line(1, 2, 'style="visibility: collapse"'))).doc.entities).toEqual([]);
    expect(read(choice(line(1, 2, 'style="display: none !important"'))).doc.entities).toEqual([]);
  });

  it('selects once per nested switch while retaining ordinary siblings, transforms and explicit references', () => {
    const body = `<defs><switch id="s" transform="translate(2 0)">
      <g>${choice(line(1, 5))}${line(7, 9)}</g>${line(40, 50, 'id="other"')}</switch></defs>
      <use href="#s" x="10"/><use href="#s" x="20"/><use href="#other"/>`;
    expect(read(body).doc.entities).toMatchObject([
      segment(13, 17), segment(19, 21), segment(23, 27), segment(29, 31), segment(40, 50),
    ]);
  });

  it('measures the selected contour only, including scale and physical units', () => {
    const body = choice('<line x1="1cm" x2="20mm" y1="25" y2="25" stroke="black"/>');
    const result = importSvgToCadDocument(`<svg width="100mm" height="50mm">${body}</svg>`, 'cut',
      { outlinesOnly: true, widthMm: 40 });
    expect(result.doc.entities).toMatchObject([{
      type: 'line', p1: { x: expect.closeTo(40, 8) }, p2: { x: expect.closeTo(80, 8) },
    }]);
  });

  it('skips unsupported required extensions and respects conjunction and language boundaries', () => {
    vi.stubGlobal('navigator', { language: 'en-US', languages: ['en-US'] });
    const body = line(1, 2, 'requiredExtensions="urn:unsupported" systemLanguage="en"') +
      line(3, 4, 'systemLanguage="eng,fr"') + line(5, 6, 'systemLanguage="de, en"');
    expect(read(choice(body)).doc.entities).toMatchObject([segment(5, 6)]);
    expect(read(choice(line(4, 8, 'requiredExtensions=""'))).doc.entities).toMatchObject([segment(65, 95)]);
    expect(read(`<switch>${line(1, 2, 'systemLanguage="fr"')}</switch>`).doc.entities).toEqual([]);
  });

  it('uses the SVG 2 browser choice for extensions, legacy feature tests and regional tags', () => {
    vi.stubGlobal('navigator', { language: 'en-US' });
    for (const attrs of ['systemLanguage="EN-gb"', 'requiredFeatures="urn:obsolete"',
      'requiredExtensions="http://www.w3.org/1999/xhtml http://www.w3.org/1998/Math/MathML"']) {
      expect(read(choice(line(1, 2, attrs))).doc.entities).toMatchObject([segment(1, 2)]);
    }
  });

  it('skips an uncertain switch with a warning instead of guessing a language or flattening unknown content', () => {
    vi.stubGlobal('navigator', undefined);
    for (const child of [line(1, 2, 'systemLanguage="fr"'), `<unknown>${line(1, 2)}</unknown>`]) {
      const result = read(choice(child) + line(2, 6));
      expect(result.doc.entities).toMatchObject([segment(2, 6)]);
      expect(result.warnings.join(' ')).toMatch(/switch/i);
    }
  });

  it('does not import failed conditions on the switch itself or inside the selected subtree', () => {
    const disabled = 'requiredExtensions="urn:unsupported"';
    const body = `<switch ${disabled}>${fallback}</switch>` +
      choice(`<g>${line(1, 2, disabled)}${line(3, 5)}</g>`);
    expect(read(body).doc.entities).toMatchObject([segment(3, 5)]);
  });

  it('does not import layers or report images in unselected alternatives', () => {
    const result = read(`<switch>${line(1, 2)}<g id="unused"><image/><use href="#s"/></g></switch>`);
    expect(result.layersCreated).not.toContain('unused');
    expect(result.skipped.images).toBe(0);
    expect(result.warnings).toEqual([]);
  });
});
