import { describe, expect, it } from 'vitest';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument } from './svgImporter';

const line = (x: number, width: number, attrs = '') =>
  `<line x1="${x}" x2="${x + width}" y1="25" y2="25" ${attrs}/>`;
const segment = (a: number, b: number) => ({ type: 'line', p1: { x: a, y: 25 }, p2: { x: b, y: 25 } });
const read = (content: string, languageMatches: Map<string, boolean>) => importSvgToCadDocument(
  `<svg width="160mm" height="50mm" viewBox="0 0 160 50" stroke="black">${content}</svg>`,
  'language', { languageMatches },
);

describe('SVG systemLanguage outside switch', () => {
  it('resolves display and exact opacity without reviving a switch alternative', () => {
    const body = `<style>.guide { display:none } .guide.keep { display:inline }</style>
      <switch>
        ${line(5, 40, 'class="guide" systemLanguage="en"')}
        ${line(50, 40)}
      </switch>
      <g systemLanguage="en">
        ${line(10, 30, 'class="guide keep" style="opacity:calc(0.1 + 0.2 - 0.3) !important; opacity:1"')}
        ${line(60, 40, 'class="guide keep" style="opacity:calc(1 + 1e-18 - 1) !important; opacity:0"')}
      </g>`;
    const { doc, warnings } = read(body, new Map([['en', true]]));
    expect(warnings).toEqual([]);
    expect(doc.entities).toMatchObject([segment(60, 100)]);
    const reopened = deserializeProject(serializeProject(doc));
    expect(parseDxf(writeDxf(reopened)).entities).toMatchObject([segment(60, 100)]);
    expect(read(body, new Map([['en', false]])).doc.entities).toMatchObject([segment(50, 90)]);
  });

  it('lets a child override inherited visibility but never a rejected language or display:none', () => {
    const show = 'visibility="visible"';
    const content = `<g visibility="hidden" systemLanguage="en">
      <g>${line(10, 30, show)}${line(45, 10)}</g>
      <g systemLanguage="fi">${line(50, 40, show)}</g>
      <switch>
        <g systemLanguage="en" style="display:none">${line(60, 40, show)}</g>
        ${line(100, 40, show)}
      </switch>
      <switch><g systemLanguage="en">${line(110, 30, show)}</g>${line(50, 40, show)}</switch>
    </g>`;
    const { doc, warnings } = read(content, new Map([['en', true], ['fi', false]]));
    const expected = [segment(10, 40), segment(110, 140)];
    expect(warnings).toEqual([]);
    expect(doc.entities).toMatchObject(expected);
    expect(deserializeProject(serializeProject(doc)).entities).toMatchObject(expected);
    expect(parseDxf(writeDxf(doc)).entities).toMatchObject(expected);
  });

  it('filters individual elements and whole groups without suppressing matching siblings', () => {
    const { doc, warnings } = read(
      line(10, 50, 'systemLanguage="fi"') +
      `<g systemLanguage="ja"><g systemLanguage="en">${line(20, 60)}</g></g>
       <g transform="translate(5 0)" systemLanguage="en">
         ${line(5, 15, 'systemLanguage="en"')}${line(45, 50, 'systemLanguage="fi"')}
         <g systemLanguage="ja">${line(25, 30)}</g>
         <g systemLanguage="en">${line(35, 40)}</g>
       </g>` + line(90, 10, 'systemLanguage=""') + line(110, 30),
      new Map([['fi', false], ['ja', false], ['en', true]]),
    );
    expect(warnings).toEqual([]);
    const expected = [segment(10, 25), segment(40, 80), segment(110, 140)];
    const file = serializeProject(doc);
    expect(doc.entities).toMatchObject(expected);
    expect(JSON.parse(file).document.entities).toMatchObject(expected);
    expect(deserializeProject(file).entities).toMatchObject(expected);
    expect(parseDxf(writeDxf(doc)).entities).toMatchObject(expected);
  });

  it('checks both the reference and the referenced subtree against renderer results', () => {
    const content = `<defs><g id="part" systemLanguage="da">${line(5, 10)}${line(25, 30, 'systemLanguage="en"')}</g></defs>
      <use href="#part" x="5"/><use href="#part" x="60" systemLanguage="en"/>
      <switch><g systemLanguage="da">${line(70, 20)}</g>${line(95, 40)}</switch>`;
    expect(read(content, new Map([['en', false], ['da', true]])).doc.entities)
      .toMatchObject([segment(10, 20), segment(70, 90)]);
    expect(read(content, new Map([['en', true], ['da', false]])).doc.entities)
      .toMatchObject([segment(95, 135)]);
  });

  it('warns once and skips unresolved geometry without losing known siblings', () => {
    const result = read(
      `<g systemLanguage="fi">${line(5, 10)}</g>` + line(30, 50, 'systemLanguage="ja"') +
      line(100, 25, 'systemLanguage="en"'), new Map([['en', true]]),
    );
    expect(result.doc.entities).toMatchObject([segment(100, 125)]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/language/i);
  });
});
