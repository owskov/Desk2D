import { describe, expect, it } from 'vitest';
import {
  buildModelPlotBaseLayout,
  createBlankDocument,
  plotPaperUnit,
  takesInchPaperSuggestion,
  type CadDocument,
  type CadUnit,
} from '@core/index';
import { suggestInchPaper } from './sheetFit';

// pdf-tommer-papir: an inch drawing's PDF dialog starts on Letter or Tabloid by size, never on the large ArchD sheet.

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

describe('pdf-tommer-papir: inch paper suggestion', () => {
  it('suggests Letter for a small part and Tabloid (ANSI B) for a larger one at the template 1:1', () => {
    for (const [w, h, paper] of [[8, 5, 'Letter'], [14, 9, 'ANSI B'], [60, 40, 'ANSI B']] as const) {
      const doc = part('in', w, h);
      const base = buildModelPlotBaseLayout(doc);
      expect(base.paperSize).toBe('ArchD');
      expect(takesInchPaperSuggestion(doc, base)).toBe(true);
      expect(suggestInchPaper(doc, base).paperSize).toBe(paper);
    }
  });

  it('turns the sheet when only portrait fits, and starts on Letter in an empty drawing', () => {
    const tall = part('in', 5, 8);
    expect(suggestInchPaper(tall, buildModelPlotBaseLayout(tall))).toEqual({ paperSize: 'Letter', orientation: 'portrait' });
    const empty = createBlankDocument('Empty', 'in');
    expect(suggestInchPaper(empty, buildModelPlotBaseLayout(empty))).toEqual({ paperSize: 'Letter', orientation: 'landscape' });
  });

  it('feet drawings measure in inches on paper too', () => {
    const doc = part('ft', 0.6, 0.4); // 7.2 x 4.8 in
    expect(plotPaperUnit(doc)).toBe('in');
    expect(suggestInchPaper(doc, buildModelPlotBaseLayout(doc)).paperSize).toBe('Letter');
  });

  it('a sheet the user set up keeps its paper, and mm drawings are unchanged', () => {
    const doc = part('in', 8, 5);
    const mine = { ...doc.layouts[0], name: 'Shop drawing' };
    expect(takesInchPaperSuggestion({ ...doc, layouts: [mine, doc.layouts[1]] }, mine)).toBe(false);
    expect(takesInchPaperSuggestion(doc, doc.layouts[1])).toBe(false); // Letter sheet: nothing to change
    const mm = part('mm', 200, 120);
    expect(plotPaperUnit(mm)).toBe('mm');
    expect(takesInchPaperSuggestion(mm, buildModelPlotBaseLayout(mm))).toBe(false);
  });
});
