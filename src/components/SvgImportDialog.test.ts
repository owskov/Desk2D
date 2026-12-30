import { describe, expect, it } from 'vitest';
import { importSvgToCadDocument } from '@export/svgImporter';
import * as dialog from './SvgImportDialog';

// svg-import-kurver-02: the size question keeps the exact size when nothing was typed, asks for the height when the
// width is 0 and says so when a file has nothing to import.
const api = dialog as unknown as {
  svgSizeMode: (res: { sizeMm: { width: number; height: number }; entityCount: number }) => string;
  svgScaleFactor: (naturalMm: number, text: string, shown: string, edited: boolean) => number;
};
const svg = (attrs: string, body: string) => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;
const imp = (text: string) => importSvgToCadDocument(text, 't', { targetUnits: 'mm', dpi: 96 });

describe('SVG size question', () => {
  it('keeps the factor at exactly 1 while the field still shows the file size', () => {
    const res = imp(svg('width="1.3333in" height="1in" viewBox="0 0 100 75"', '<rect width="100" height="75" fill="none" stroke="#000"/>'));
    expect(res.sizeMm.width).toBeCloseTo(33.86582, 9);
    expect(api.svgScaleFactor(res.sizeMm.width, '33.87', '33.87', false)).toBe(1);
    // Typed back as shown, also with a comma: still the file's own size.
    expect(api.svgScaleFactor(res.sizeMm.width, '33,87', '33.87', true)).toBe(1);
    expect(api.svgScaleFactor(res.sizeMm.width, '67.73164', '33.87', true)).toBeCloseTo(2, 9);
    expect(api.svgScaleFactor(res.sizeMm.width, '0', '33.87', true)).toBeNaN();
    expect(api.svgScaleFactor(res.sizeMm.width, 'abc', '33.87', true)).toBeNaN();
  });

  it('asks for the height when the file has only vertical lines', () => {
    const res = imp(svg('viewBox="0 0 100 100"', '<line x1="10" y1="0" x2="10" y2="80" stroke="#000"/>'));
    expect(res.sizeMm.width).toBe(0);
    expect(api.svgSizeMode(res)).toBe('height');
    expect(api.svgSizeMode(imp(svg('viewBox="0 0 100 100"', '<line x1="0" y1="5" x2="80" y2="5" stroke="#000"/>')))).toBe('width');
  });

  it('has no size to type for a lone point or text, and says when there is nothing at all', () => {
    expect(api.svgSizeMode({ sizeMm: { width: 0, height: 0 }, entityCount: 1 })).toBe('fixed');
    const empty = imp(svg('viewBox="0 0 10 10"', '<defs><rect width="1" height="1"/></defs>'));
    expect(empty.entityCount).toBe(0);
    expect(api.svgSizeMode(empty)).toBe('empty');
  });

  it('recognises physical SVG files without a viewBox as stating their own size (no dpi picker)', () => {
    const phys = imp(svg('width="80mm" height="40mm"', '<rect x="10mm" y="5mm" width="60mm" height="30mm" fill="none" stroke="#000"/>'));
    expect(phys.physical).toBe(true);
    expect(phys.sizeMm.width).toBeCloseTo(60, 9);
    expect(phys.sizeMm.height).toBeCloseTo(30, 9);
    expect(dialog.svgNaturalSizeAtDpi('', 'p', phys, 72)).toEqual(phys.sizeMm);
    expect(dialog.svgNaturalSizeAtDpi('', 'p', phys, 300)).toEqual(phys.sizeMm);

    const pct = imp(svg('width="100mm" height="50mm"', '<rect width="80%" height="80%" fill="none" stroke="#000"/>'));
    expect(pct.physical).toBe(true);
    expect(pct.sizeMm.width).toBeCloseTo(80, 9);
    expect(pct.sizeMm.height).toBeCloseTo(40, 9);
  });

  it('computes exact preview sizes per dpi for mixed files (physical + unitless geometry without viewBox)', () => {
    const mixed = svg('width="100mm" height="50mm"', '<rect x="0" y="0" width="60mm" height="30mm" fill="none" stroke="#000"/><line x1="0" y1="0" x2="300" y2="0" stroke="#000"/>');
    const base = imp(mixed);
    expect(base.physical).toBe(false);
    expect(base.sizeMm.width).toBeCloseTo((300 * 25.4) / 96, 6);
    const cache = new Map<number, { width: number; height: number }>([[96, base.sizeMm]]);
    expect(dialog.svgNaturalSizeAtDpi(mixed, 'mixed', base, 72, cache).width).toBeCloseTo((300 * 25.4) / 72, 6);
    // At 300 dpi the 300-unit line shrinks to 25.4 mm, while the 60 mm rect stays 60 mm.
    expect(dialog.svgNaturalSizeAtDpi(mixed, 'mixed', base, 300, cache).width).toBeCloseTo(60, 6);
    expect(dialog.svgNaturalSizeAtDpi(mixed, 'mixed', base, 300, cache).height).toBeCloseTo(30, 6);
  });
});

it('explains how to reduce SVG path work without reporting a visibility or object error', () => {
  for (const kind of ['path work', 'path commands', 'vertices'] as const) {
    const message = dialog.svgLimitMessage({ kind, max: 10 }, template => template);
    expect(message).toMatch(/Simplify the paths or split the file/);
  }
});
