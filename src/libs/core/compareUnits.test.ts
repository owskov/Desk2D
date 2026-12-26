/**
 * sammenlign-panel-01: DWG Compare compares drawings with different units at their real size. The flange plate
 * drawn in inches is the same plate as in mm, so only the real changes are found, not every object.
 *
 * Facit: test-lab/fixtures/comparePanelFixture.mjs (rev 1 in mm, rev 2 in mm or in inches).
 */
import { describe, expect, it } from 'vitest';
import { compareDocInUnits, compareDrawings, compareResultCounts } from '@core/index';
import { parseDxf } from '@dxf/index';
import { filterCompareResult } from '@export/index';
import { detectPdfPageScale, importPdfToCadDocument } from '../export/pdfImporter';
import { buildPdf } from '../../test-support/planPdf';
import { makeFlangeDxf } from '../../../test-lab/fixtures/comparePanelFixture.mjs';

const opts = { detectMoves: true, detectChanges: true, skipHiddenLayers: true } as const;

describe('DWG Compare across units (sammenlign-panel-01)', () => {
  it('applies a detached PDF scale once, independent of the active sheet and its paper geometry', async () => {
    const pdf = buildPdf([{ content: [
      '20 20 m 303.464567 20 l S',
      'BT /F1 10 Tf 100 200 Td (Scale) Tj ET',
      'BT /F1 10 Tf 200 200 Td (Fall) Tj ET',
      'BT /F1 14 Tf 138 182 Td (1:40) Tj ET',
      'BT /F1 14 Tf 210 182 Td (1:50) Tj ET',
    ].join('\n') }]);
    const reading = await detectPdfPageScale(pdf, 1);
    expect(reading).toMatchObject({ status: 'found', suggestion: 40 });
    const load = async (targetUnits: 'mm' | 'in') => (await importPdfToCadDocument(pdf, 'line.pdf', {
      pages: [1], scaleFactor: reading.suggestion, targetUnits,
    })).doc;
    const mm = await load('mm');
    const inch = await load('in');
    const line = mm.entities.find(e => e.type === 'line')!;
    expect(Math.hypot(line.p2.x - line.p1.x, line.p2.y - line.p1.y)).toBeCloseTo(4000, 2);
    mm.layouts[0].scale = 20;
    inch.layouts[0].scale = 100;
    inch.layouts[0].paperEntities = [{ ...line, id: 'paper-line' }];
    inch.activeSpace = inch.layouts[0].id;
    for (const [a, b] of [[mm, inch], [inch, mm]]) {
      const compared = compareDrawings(a, compareDocInUnits(b, a.settings), 1e-6, opts);
      expect(compareResultCounts(compared, true)).toMatchObject({
        added: 0, removed: 0, moved: 0, changed: 0, unchanged: mm.entities.length,
      });
    }
    expect(inch.layouts[0].paperEntities).toEqual([{ ...line, id: 'paper-line' }]);
  });

  it('a revision drawn in inches compares like the same revision drawn in mm', () => {
    const rev1 = parseDxf(makeFlangeDxf(1), 'flange-rev1');
    const mm = parseDxf(makeFlangeDxf(2), 'flange-rev2');
    const inch = parseDxf(makeFlangeDxf(2, { units: 'in' }), 'flange-rev2-in');
    expect(inch.settings.units).toBe('in');
    const want = compareResultCounts(compareDrawings(rev1, mm, 1e-6, opts), true);
    const got = compareResultCounts(compareDrawings(rev1, compareDocInUnits(inch, rev1.settings), 1e-6, opts), true);
    expect(got).toEqual(want);
    expect(got.removed + got.added).toBe(0);
    // And the other way round: the open drawing in inches, the compared one in mm.
    const back = compareResultCounts(compareDrawings(inch, compareDocInUnits(rev1, inch.settings), 1e-6, opts), true);
    expect(back).toEqual(want);
  });

  it('the change clouds lie on the changes in both units, also round a dimension drawn with the default style', () => {
    const rev1 = parseDxf(makeFlangeDxf(1), 'flange-rev1');
    const inch = parseDxf(makeFlangeDxf(2, { units: 'in' }), 'flange-rev2-in');
    const converted = compareDocInUnits(rev1, inch.settings);
    // The default dimension style is converted with the objects (10 mm text → 0.39 in).
    expect(converted.dimStyle.textHeight).toBeCloseTo(rev1.dimStyle.textHeight / 25.4, 6);
    const clouds = filterCompareResult(compareDrawings(inch, converted, 1e-6, opts), 'all').revClouds;
    const sizes = clouds.map((c) => {
      const xs = c.map((p) => p.x), ys = c.map((p) => p.y);
      return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), x: Math.min(...xs) };
    });
    // The plate is 8.66 in wide and the far detail sits at x ≈ 82.7 in: no cloud spans the empty space between them.
    expect(sizes.length).toBeGreaterThanOrEqual(5);
    for (const s of sizes) expect(Math.max(s.w, s.h)).toBeLessThan(11);
  });

  it('the same converted drawing object each time, and the drawing itself when the units agree or are not declared', () => {
    const rev1 = parseDxf(makeFlangeDxf(1), 'flange-rev1');
    const inch = parseDxf(makeFlangeDxf(2, { units: 'in' }), 'flange-rev2-in');
    const a = compareDocInUnits(inch, rev1.settings);
    expect(a).not.toBe(inch);
    expect(a.settings.units).toBe('mm');
    expect(compareDocInUnits(inch, rev1.settings)).toBe(a);
    expect(a.layers).toBe(inch.layers);
    expect(compareDocInUnits(rev1, rev1.settings)).toBe(rev1);
    const undeclared = { ...inch, settings: { ...inch.settings, importUnitsNote: 'assumed' } };
    expect(compareDocInUnits(undeclared, rev1.settings)).toBe(undeclared);
  });
});
