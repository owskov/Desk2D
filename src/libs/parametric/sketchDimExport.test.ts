/**
 * skitsemaal-eksport-01: dimensional constraints (DCHORIZ / DCVERT / DCDISTANCE / DCRADIUS / DCANGLE / Auto-Dim) only
 * show as badges on screen. The Pre-Export Check must say how many of them PDF, DXF and DWG leave out.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type LayoutConfig, type ParametricConstraint } from '../core/types';
import { getPreExportCheck, isPreExportIssue } from '../core/compareDataQa';
import { exportDocumentToPdf } from '../export/pdfExporter';
import { writeDxf } from '../dxf/writer';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };

/** An L-shaped bracket 150 × 100 mm with 30 mm legs, one hole Ø 12 and a loose strut at an angle. */
export function bracketDoc(): CadDocument {
  const doc = createBlankDocument('Bracket');
  const ents: CadEntity[] = [
    { ...base, id: 'L', type: 'polyline', closed: true, vertices: [
      { x: 0, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 30 }, { x: 30, y: 30 }, { x: 30, y: 100 }, { x: 0, y: 100 },
    ] } as CadEntity,
    { ...base, id: 'hole', type: 'circle', center: { x: 15, y: 15 }, radius: 6 } as CadEntity,
    { ...base, id: 'a', type: 'line', p1: { x: 200, y: 0 }, p2: { x: 260, y: 0 } } as CadEntity,
    { ...base, id: 'b', type: 'line', p1: { x: 200, y: 0 }, p2: { x: 230, y: 51.961524 } } as CadEntity,
  ];
  doc.entities = ents;
  const dc = (id: string, kind: ParametricConstraint['kind'], entityIds: string[], value: number, pointIndices?: number[]): ParametricConstraint => ({
    id, category: 'dimensional', kind, entityIds, expression: String(value), targetValue: value, ...(pointIndices ? { pointIndices } : {}),
  });
  doc.constraints = [
    dc('w', 'horizontalDist', ['L'], 150, [0, 1]),
    dc('h', 'verticalDist', ['L'], 100, [5, 0]),
    dc('t1', 'verticalDist', ['L'], 30, [1, 2]),
    dc('t2', 'horizontalDist', ['L'], 30, [4, 5]),
    dc('d', 'diameter', ['hole'], 12),
    dc('ang', 'angle', ['a', 'b'], 60, [0, 0]),
    // Between two separate objects: no single dimension can show it.
    dc('gap', 'distance', ['hole', 'a'], 185, [2, 0]),
    { id: 'g', category: 'geometric', kind: 'horizontal', entityIds: ['a'] },
  ];
  return doc;
}

export const a4: (doc: CadDocument) => LayoutConfig = (doc) => ({
  ...doc.layouts[0], paperSize: 'A3', orientation: 'landscape', scale: 1, viewports: [], showTitleBlock: false,
});

/** The text strings drawn on the PDF page (`(...) Tj`). */
export function pdfTexts(bytes: Uint8Array): string[] {
  const raw = new TextDecoder('latin1').decode(bytes);
  return [...raw.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map((m) => m[1].replace(/\\(.)/g, '$1'));
}

export const dxfDimensionCount = (dxf: string) => (dxf.match(/\r?\n\s*0\r?\nDIMENSION\r?\n/g) ?? []).length;

describe('skitsemaal-eksport-01 · Pre-Export Check counts sketch dimensions that do not export', () => {
  it('reproduces the loss: no dimension text in the PDF and no DIMENSION in the DXF', () => {
    const doc = bracketDoc();
    const texts = pdfTexts(exportDocumentToPdf(doc, a4(doc)));
    expect(texts.filter((t) => /^\d+(\.\d+)?$/.test(t))).toEqual([]);
    expect(dxfDimensionCount(writeDxf(doc))).toBe(0);
  });

  it('is no longer green: one item counts every dimensional constraint without a dimension', () => {
    const doc = bracketDoc();
    const cat = getPreExportCheck(doc).find((c) => c.key === 'unexportedSketchDims');
    expect(cat).toBeDefined();
    expect(cat!.count).toBe(7);
    expect(isPreExportIssue(cat!)).toBe(true);
    expect(cat!.explanation).toMatch(/7 .*PDF, DXF and DWG/);
    expect([...new Set(cat!.entityIds)].sort()).toEqual(['L', 'a', 'b', 'hole']);
  });

  it('stays quiet for a drawing without them', () => {
    const plain = createBlankDocument();
    expect(getPreExportCheck(plain).find((c) => c.key === 'unexportedSketchDims')!.count).toBe(0);
  });
});
