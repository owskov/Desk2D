import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument } from './svgImporter';

// Synthetic plate with one hole. The viewBox is in mm, CAD Y runs upwards.
const hole = '<circle cx="30" cy="10" r="3"/>';
function plate(group: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50">
    <g stroke="black" fill="none"><rect x="10" y="5" width="80" height="40"/>${group}</g></svg>`;
  return importSvgToCadDocument(svg, 'plate', { targetUnits: 'mm' }).doc;
}

function measure(doc: CadDocument) {
  const outline = doc.entities.find(e => e.type === 'polyline');
  const circle = doc.entities.find(e => e.type === 'circle');
  expect(doc.settings.units).toBe('mm');
  expect(doc.entities).toHaveLength(2);
  expect(outline?.closed).toBe(true);
  expect(outline?.vertices.map(({ x, y }) => [x, y])).toEqual([[10, 45], [90, 45], [90, 5], [10, 5]]);
  if (!circle) throw new Error('Missing circular hole');
  return [circle.center.x, circle.center.y, circle.radius * 2];
}

describe('SVG group transform', () => {
  // Browser reference bounds (54,14) to (66,26) give CAD center (60,30), diameter 12.
  it.each([
    ['cssback', 'style="transform:scale(2)"'],
    ['attrback', 'transform="scale(2)"'],
    ['same transform once', 'transform="scale(2)" style="transform:scale(2)"'],
    ['comment after transform', 'transform="scale(2)" style="transform:scale(2); /* old; transform:scale(1); */"'],
  ])('%s matches cssref at import and after F2D and DXF round trips', (_, attrs) => {
    const doc = plate(`<g ${attrs}>${hole}</g>`);
    const f2d = serializeProject(doc);
    const dxf = writeDxf(doc);
    const expected = [60, 30, 12];
    expect.soft(measure(doc)).toEqual(expected);
    expect.soft(measure(JSON.parse(f2d).document)).toEqual(expected);
    expect.soft(measure(deserializeProject(f2d))).toEqual(expected);
    const pairs = dxf.trim().split(/\r?\n/).map(s => s.trim());
    const start = pairs.indexOf('CIRCLE');
    expect(start).toBeGreaterThan(0);
    const codes = new Map<string, number>();
    for (let i = start + 1; i < pairs.length && pairs[i] !== '0'; i += 2) {
      codes.set(pairs[i], Number(pairs[i + 1]));
    }
    expect.soft([codes.get('10'), codes.get('20'), 2 * codes.get('40')!]).toEqual(expected);
    expect.soft(measure(parseDxf(dxf))).toEqual(expected);
  });

  it.each([
    ['overrides the attribute', `<g transform="scale(3)" style="transform:scale(2)">${hole}</g>`, [60, 30, 12]],
    ['cancels the attribute', `<g transform="scale(2)" style="transform:none">${hole}</g>`, [30, 40, 6]],
    ['composes nested groups', `<g style="transform:translate(5px,-3px)"><g transform="scale(2)">${hole}</g></g>`, [65, 33, 12]],
    ['preserves list order', `<g style="transform:scale(2) translate(5px,-3px)">${hole}</g>`, [70, 36, 12]],
    ['composes CSS groups', `<g style="transform:scale(2)"><g style="transform:translate(5px,-3px)">${hole}</g></g>`, [70, 36, 12]],
    ['resolves axis units', `<g style="font-size:5px;transform:translateX(1em) translateY(10%) scaleX(2) scaleY(200%)">${hole}</g>`, [65, 25, 12]],
    ['uses the last valid value', `<g style="transform:none; TRANSFORM:matrix(2,0,0,2,5,-3);transform:scale(bad)">${hole}</g>`, [65, 33, 12]],
    ['handles a referenced group once', `<defs><g id="h" style="transform:scale(2)">${hole}</g></defs><use href="#h" x="5"/>`, [65, 30, 12]],
    ['respects important', `<g style="transform:scale(2) !important; transform:none">${hole}</g>`, [60, 30, 12]],
    ['ignores invalid lists', `<g transform="scale(2)" style="transform:scale(3) bad()">${hole}</g>`, [60, 30, 12]],
    ['ignores invalid lengths', `<g transform="scale(2)" style="transform:translate(1bad,2px)">${hole}</g>`, [60, 30, 12]],
  ] as const)('%s', (_, group, expected) => {
    expect(measure(plate(group))).toEqual(expected);
  });

  it.each([
    '/* group */ transform:scale(2)',
    '/* before */ transform/**/:scale(2) !/**/important; transform:none',
    'transform:scale(2) !important; /* old; transform:none !important; */ transform:none',
    'transform:none !important; transform:scale(2) !IMPORTANT; transform:none',
    'transform:scale(/*factor*/2) /* old; transform:none; */',
    'transform:scale(2); --note:&quot;old; transform:none !important; end&quot;',
    "transform:scale(2); --note:'it\\'s old; transform:none; end'",
    "--note:'/*'; transform:scale(2); --end:'*/'",
    'transform:scale(2); --other:fn(a(b; transform:none; c))',
    'transform:scale(2); --other:{x:[a; transform:none; b]}',
    'transform:scale(2); --escaped:a\\;transform:none;',
    'transform:scale(2); trans/**/form:none',
    'transform:scale(2) /* old; transform:none;',
  ])('reads only active top-level declarations in %s', style => {
    expect(measure(plate(`<g transform="scale(3)" style="${style}">${hole}</g>`))).toEqual([60, 30, 12]);
  });

  it('keeps the presentation attribute when all CSS transforms are inert', () => {
    const style = "/* old; transform:none; */ --note:'a; transform:scale(3); b'";
    expect(measure(plate(`<g transform="scale(2)" style="${style}">${hole}</g>`))).toEqual([60, 30, 12]);
  });

  it('uses CSS angle units for rotation and skew', () => {
    const doc = plate(`<g style="transform:translate(60px,0) rotate(.25turn) skewX(45deg)">${hole}</g>`);
    const ellipse = doc.entities.find(e => e.type === 'ellipse');
    expect(ellipse?.center.x).toBeCloseTo(50);
    expect(ellipse?.center.y).toBeCloseTo(10);
  });
});
