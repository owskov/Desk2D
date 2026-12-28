import { describe, expect, it } from 'vitest';
import { importSvgToCadDocument } from './svgImporter';
import { cutOutlines } from './cutOutlines';
import { parseOpacity, unresolvedOpacity } from './svgOpacity';

const pair = (x: number) => `<rect x="${x}" y="26" width="19" height="6" fill="#000000"/>
  <line x1="${x}" x2="${x + 30}" y1="38" y2="38" stroke="black"/>`;
function read(attrs: string, root = '', outlinesOnly = false) {
  return importSvgToCadDocument(
    `<svg width="160mm" height="130mm" viewBox="0 0 160 130" ${root}>
      <g ${attrs}>${pair(23)}</g>${pair(90)}</svg>`, 'opacity', { outlinesOnly },
  ).doc;
}

describe('SVG opacity calculations before generating outlines', () => {
  it.each([
    '0.1 + 0.2 - 0.3', '1e-1 + .2 - .3', '0.1% + 0.2% - 0.3%',
    '.1 * 3 - .3', '1 / 3 + 2 / 3 - 1', 'max(.3, .1 + .2) - .3',
  ])('omits exactly cancelled opacity %s, including its outlines', expression => {
    const value = 'calc(' + expression + ')';
    expect(parseOpacity(value)).toBe(0);
    const doc = cutOutlines(read('style="opacity:' + value + '"'), 'outlines');
    expect(doc.entities).toMatchObject([
      { type: 'line', p1: { x: 90 } }, { type: 'polyline', vertices: expect.arrayContaining([expect.objectContaining({ x: 90 })]) },
    ]);
  });

  it.each(['1e-18', '1 + 1e-18 - 1', '.1 + .2 - .3 + 1e-18', '1e-16%', '1 / 3 * 3e-18',
    'min(1 + 1e-18, 1 + 2e-18) - 1', 'clamp(0, .1 + .2 - .3 + 1e-18, 1)'])(
    'retains a deliberately positive opacity from %s', expression => {
      const value = 'calc(' + expression + ')';
      expect(parseOpacity(value)).toBe(1e-18);
      const doc = read('opacity="' + value + '"');
      expect(doc.entities[0]).toMatchObject({ type: 'hatch', solidOpacity: 1e-18 });
      expect(cutOutlines(doc, 'outlines').entities).toHaveLength(4);
    });

  it('bounds exponent work and never silently underflows positive opacity', () => {
    expect(parseOpacity('calc(1e-1000000000)')).toBe(unresolvedOpacity);
    expect(parseOpacity('calc(1e-400)')).toBe(unresolvedOpacity);
    expect(parseOpacity('calc(1e-400 / 1e-400)')).toBe(1);
  });

  it.each([
    ['opacity:calc(0%)', false],
    ['opacity:0; opacity:calc(100%)', true],
    ['opacity:1; opacity:calc((1 - 1) * 2)', false],
    ['opacity:CALC(0%) !important;opacity:1', false],
    ['opacity:0 !important;opacity:calc(1) !important', true],
    ['opacity:calc(1);opacity:calc(0 + ) !important', true],
    ['opacity:0;opacity:calc(1px) !important', false],
    ['opacity:0;opacity:calc(1+1)', false],
    ['opacity:0;opacity:calc(1 + 10%)', false],
    ['opacity:0;opacity:bogus(1)', false],
    ['opacity:var(--unknown);opacity:calc(100%)', true],
    ['opacity:0 !important;opacity:var(--unknown)', false],
  ] as const)('uses the winning declaration for %s', (style, visible) => {
    const attrs = `style="${style}"`;
    const expected = visible ? [23, 90] : [90];
    for (const doc of [cutOutlines(read(attrs), 'outlines'), read(attrs, '', true)]) {
      expect(doc.entities.filter(e => e.type === 'line').map(e => e.p1.x)).toEqual(expected);
      expect(doc.entities.filter(e => e.type === 'polyline').map(e => e.vertices[0].x)).toEqual(expected);
    }
  });

  it('resolves group and presentation attributes before the rectangle fast path', () => {
    expect(read('', 'opacity="calc(50% - 50%)"').entities).toEqual([]);
    expect(read('fill-opacity="calc(-2)" stroke-opacity="calc(2e-1 * 2)"',
      'style="opacity:calc(80% / 2)"').entities).toMatchObject([
      { type: 'line', transparency: expect.closeTo(.84) },
      { type: 'hatch', solidOpacity: .4 }, { type: 'line', transparency: .6 },
    ]);
  });

  it('clamps only the final value and respects operator precedence', () => {
    expect(read('style="opacity:clamp(0, calc(2 - .8 * 2), 1)"').entities[0])
      .toMatchObject({ type: 'hatch', solidOpacity: expect.closeTo(.4) });
  });

  it('keeps visible RGB paints with calculated alpha and omits only the zero-alpha paint', () => {
    const body = '<rect width="17" height="8" fill="rgba(0,0,0,calc(80% / 2))"/>' +
      '<line x2="30" stroke="rgb(0 0 0 / calc(1 - 1))"/>' +
      '<line x2="40" stroke="rgb(0 0 0 / calc(100%))"/>';
    expect(importSvgToCadDocument(`<svg>${body}</svg>`, 'color').doc.entities)
      .toMatchObject([{ type: 'hatch', solidOpacity: .4 }, { type: 'line' }]);
  });

  it.each(['\n', '\r\n', '\r'])('reads wrapped RGB alpha in both syntaxes with %j', newline => {
    const body = `<rect width="21" height="8" fill="rgba(0,0,0,calc(50% +${newline} 50%))"/>
      <line x2="37" stroke="rgb(0 0 0 / calc(80% /${newline} 2))"/>`;
    const { doc } = importSvgToCadDocument(`<svg>${body}</svg>`, 'wrapped');
    expect(doc.entities).toMatchObject([{ type: 'hatch', solidOpacity: 1 }, { type: 'line', transparency: .6 }]);
    expect(cutOutlines(doc, 'outlines').entities.map(e => e.type)).toEqual(['line', 'polyline']);
  });

  it.each(['calc(50% -\n 50%)', 'calc(1 +\n )', 'calc(1px\n)', 'calc(1)\n junk', '1\n2'])(
    'does not turn zero or malformed wrapped alpha into cutting paths for %s', alpha => {
      const body = `<rect width="21" height="8" fill="rgb(0 0 0 / ${alpha})"/>
        <line x2="37" stroke="rgba(0,0,0,${alpha})"/>`;
      const { doc } = importSvgToCadDocument(
        `<svg width="160mm" height="130mm" viewBox="0 0 160 130">${body}${pair(90)}</svg>`, 'wrapped');
      expect(cutOutlines(doc, 'outlines').entities).toMatchObject([
        { type: 'line', p1: { x: 90 } }, { type: 'polyline' },
      ]);
    });

  it.each(['var(--alpha)', 'calc(1 / 0)', 'calc(sin(0deg))', 'calc('.repeat(80) + '1' + ')'.repeat(80)])(
    'stops the entire import when the winning opacity cannot be resolved (%s)', value => {
      expect(() => read(`style="opacity:0;opacity:${value}"`)).toThrow(/opacity/i);
    });
});
