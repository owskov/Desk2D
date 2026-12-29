import { describe, expect, it } from 'vitest';
import { importSvgToCadDocument } from './svgImporter';

const line = '<line stroke="red" x2="1"/>';
const svg = (body: string) => '<svg>' + body + '</svg>';

describe('SVG element limits', () => {
  it('counts the root and definition contents, including tags after the last line', () => {
    const body = line + '<defs>' + '<g/>'.repeat(499_997) + '</defs>';
    expect(importSvgToCadDocument(svg(body)).entityCount).toBe(1);
    const over = importSvgToCadDocument(svg(body + '<g/>'));
    expect(over.limit).toEqual({ kind: 'elements', max: 500_000 });
    expect(over.doc.entities).toHaveLength(0);
    expect(over.layersCreated).toEqual([]);
  }, 20_000);

  it('counts each visit through use and refuses the entire drawing on overflow', () => {
    // One defs visit, 499 copies of (use + group + 998 titles), 998 titles and a line.
    const titles = '<title/>'.repeat(998);
    const copies = '<defs><g id="a">' + titles + '</g></defs>' + '<use href="#a"/>'.repeat(499);
    expect(importSvgToCadDocument(svg(copies + titles + line)).entityCount).toBe(1);
    const over = importSvgToCadDocument(svg(line + copies + titles + line));
    expect(over.limit).toEqual({ kind: 'elements', max: 500_000 });
    expect(over.doc.entities).toHaveLength(0);
    expect(over.warnings.join(' ')).toMatch(/split/i);
  });

  it('keeps the separate CAD object limit and never offers a partial drawing', () => {
    const options = { maxEntities: 100 };
    expect(importSvgToCadDocument(svg(line.repeat(100)), 'test', options).entityCount).toBe(100);
    const over = importSvgToCadDocument(svg(line.repeat(101)), 'test', options);
    expect(over.limit).toEqual({ kind: 'objects', max: 100 });
    expect(over.doc.entities).toHaveLength(0);
    expect(over.sizeMm).toEqual({ width: 0, height: 0 });
  });
});
