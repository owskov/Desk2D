import { describe, expect, it } from 'vitest';
import { buildModelPlotBaseLayout, createBlankDocument, type CadDocument, type CadUnit } from '@core/index';
import { sheetScaleLabel } from '@core/paperSheet';
import { createWorkshopPartMm } from '@core/drawingTemplates';
import { checkSheetFit } from './sheetFit';
import { suggestMetricSheet, takesMetricSheetSuggestion } from './metricPaper';

// nybegynder-emne-01 (2): the PDF dialog of a new mm drawing starts on the smallest A sheet the part fits on at a
// common scale, and the title block then says that scale instead of FIT.

function part(units: CadUnit, w: number, h: number): CadDocument {
  const doc = createBlankDocument('Part', units);
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 } as const;
  const pts = [[0, 0], [w, 0], [w, h], [0, h]];
  doc.entities = pts.map(([x, y], i) => {
    const [x2, y2] = pts[(i + 1) % 4];
    return { ...base, id: `l${i}`, type: 'line', p1: { x, y }, p2: { x: x2, y: y2 } };
  }) as CadDocument['entities'];
  return doc;
}

describe('nybegynder-emne-01: metric sheet and scale suggestion', () => {
  it('puts the first-time user’s 600 × 200 mm shelf on A4 at 1:5, and the title block says 1:5', () => {
    const doc = part('mm', 600, 200);
    const base = buildModelPlotBaseLayout(doc);
    expect(base.paperSize).toBe('A3');
    expect(sheetScaleLabel(base)).toBe('FIT');
    expect(takesMetricSheetSuggestion(doc, base)).toBe(true);
    const s = suggestMetricSheet(doc, base);
    expect(s).toEqual({ paperSize: 'A4', orientation: 'landscape', scale: 5 });
    const sheet = { ...base, ...s! };
    expect(checkSheetFit(doc, sheet)).toBeNull();
    expect(sheetScaleLabel(sheet)).toBe('1:5');
  });

  it('takes the largest common scale that fits: 1:1 for a small part, a turned sheet for a tall one', () => {
    expect(suggestMetricSheet(part('mm', 150, 80), buildModelPlotBaseLayout(part('mm', 150, 80)))).toEqual({ paperSize: 'A4', orientation: 'landscape', scale: 1 });
    const tall = part('mm', 120, 250);
    expect(suggestMetricSheet(tall, buildModelPlotBaseLayout(tall))).toEqual({ paperSize: 'A4', orientation: 'portrait', scale: 1 });
    const hall = part('m', 40, 25);
    expect(suggestMetricSheet(hall, buildModelPlotBaseLayout(hall))).toEqual({ paperSize: 'A4', orientation: 'landscape', scale: 200 });
  });

  it('keeps the drawing’s own scale when it has one and the part fits a sheet at it', () => {
    const doc = part('mm', 18000, 9000);
    doc.settings = { ...doc.settings, annotativeScale: 50 };
    // Without its own scale it would go on A4 at 1:100; at its 1:50 it needs A3 (360 × 180 mm).
    const s = suggestMetricSheet(doc, buildModelPlotBaseLayout(doc));
    expect(s).toEqual({ paperSize: 'A3', orientation: 'landscape', scale: 50 });
    const plain = part('mm', 18000, 9000);
    expect(suggestMetricSheet(plain, buildModelPlotBaseLayout(plain))).toEqual({ paperSize: 'A4', orientation: 'landscape', scale: 100 });
    expect(checkSheetFit(doc, { ...buildModelPlotBaseLayout(doc), ...s! })).toBeNull();
  });

  it('never changes a sheet the user set up, an inch drawing or an empty drawing', () => {
    const doc = part('mm', 600, 200);
    const mine = { ...doc.layouts[0], scale: 10 };
    expect(takesMetricSheetSuggestion({ ...doc, layouts: [mine, doc.layouts[1]] }, mine)).toBe(false);
    const a2 = { ...doc.layouts[0], paperSize: 'A2' as const, name: 'Layout 1 (A2)' };
    expect(takesMetricSheetSuggestion({ ...doc, layouts: [a2, doc.layouts[1]] }, a2)).toBe(false);
    expect(takesMetricSheetSuggestion(doc, doc.layouts[1])).toBe(false); // the A4 sheet: nothing to change
    const inch = part('in', 20, 10);
    expect(takesMetricSheetSuggestion(inch, buildModelPlotBaseLayout(inch))).toBe(false);
    const empty = createBlankDocument('Empty', 'mm');
    expect(suggestMetricSheet(empty, buildModelPlotBaseLayout(empty))).toBeNull();
  });
});

describe('nybegynder-emne-02 (C): the untouched sheet of the Parts and workshop template', () => {
  const workshop = (w: number, h: number) => ({ ...createWorkshopPartMm('Part'), entities: part('mm', w, h).entities });

  it('gets the same sheet and scale as a blank drawing when the part does not fit at 1:1', () => {
    const doc = workshop(600, 200);
    const base = buildModelPlotBaseLayout(doc);
    expect(base.scale).toBe(1);
    expect(takesMetricSheetSuggestion(doc, base)).toBe(true);
    expect(suggestMetricSheet(doc, base)).toEqual({ paperSize: 'A4', orientation: 'landscape', scale: 5 });
    expect(takesMetricSheetSuggestion(doc, doc.layouts[0])).toBe(true);
  });

  it('keeps the template’s A3 at 1:1 when the part fits there', () => {
    const doc = workshop(180, 100);
    expect(takesMetricSheetSuggestion(doc, buildModelPlotBaseLayout(doc))).toBe(false);
  });

  it('never changes a sheet the user touched, nor a blank drawing’s sheet set to 1:1 by the user', () => {
    const doc = workshop(600, 200);
    const titled = { ...doc.layouts[0], title: 'Shelf' };
    expect(takesMetricSheetSuggestion({ ...doc, layouts: [titled, doc.layouts[1]] }, titled)).toBe(false);
    const scaled = { ...doc.layouts[0], scale: 2 };
    expect(takesMetricSheetSuggestion({ ...doc, layouts: [scaled, doc.layouts[1]] }, scaled)).toBe(false);
    const plain = part('mm', 600, 200);
    const oneToOne = { ...plain.layouts[0], scale: 1 };
    expect(takesMetricSheetSuggestion({ ...plain, layouts: [oneToOne, plain.layouts[1]] }, oneToOne)).toBe(false);
  });
});
