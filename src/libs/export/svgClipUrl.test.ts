import { describe, expect, it } from 'vitest';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument } from './svgImporter';

const read = (attribute: string) => importSvgToCadDocument(
  `<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="60mm" viewBox="0 0 120 60" fill="none" stroke="black">
    <defs><clipPath id="Window"><rect x="40" y="0" width="40" height="60"/></clipPath></defs>
    <g ${attribute}><path d="M10 30H110"/></g>
  </svg>`,
);

describe('local SVG clip-path URLs', () => {
  it.each([
    `clip-path="url('#Window')"`,
    `clip-path='url("#Window")'`,
    `clip-path="  url(  '#Window'  )  "`,
    `clip-path="url( &quot;#Window&quot; )"`,
    `clip-path="url(  #Window  )"`,
    `style="clip-path: url( '#Window' )"`,
  ])('keeps both clipped endpoints for %s', attribute => {
    const { doc, skipped } = read(attribute);
    expect(skipped.clipPaths).toBe(0);
    const saved = serializeProject(doc);
    for (const drawing of [doc, JSON.parse(saved).document, deserializeProject(saved)]) {
      expect(drawing.entities).toMatchObject([{
        type: 'polyline', closed: false, vertices: [{ x: 40, y: 30 }, { x: 80, y: 30 }],
      }]);
    }
  });

  it.each([
    "url('#window')",
    "url('other.svg#Window')",
    "url('https://example.invalid/a.svg#Window')",
    'url(//example.invalid/a.svg#Window)',
    'url(&#160;#Window)', // A non-breaking space is part of the URL, not CSS whitespace.
    "url('#Window&quot;)",
    "url('#Window)",
    "url('#Window') url(#Window)",
  ])('leaves unresolved references on the existing warning path for %s', value => {
    expect(read(`clip-path="${value}"`).skipped.clipPaths).toBe(1);
  });
});
