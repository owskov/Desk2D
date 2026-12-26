/**
 * skitsemaal-eksport-01: dimensional constraints (DCHORIZ / DCVERT / DCDISTANCE / DCRADIUS / DCANGLE / Auto-Dim) only
 * show as badges on screen. The Pre-Export Check must say how many of them PDF, DXF and DWG leave out.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type DimensionEntity, type LayoutConfig, type ParametricConstraint } from '../core/types';
import { getPreExportCheck, isPreExportIssue } from '../core/compareDataQa';
import { computeDimensionGeometry } from '../core/entityOps';
import { exportDocumentToPdf } from '../export/pdfExporter';
import { writeDxf } from '../dxf/writer';
import { parseDxf } from '../dxf/parser';
import { syncAssociativeDimensions } from './associative';
import { trySketchDimensionValue } from './sketchDimension';
import { convertSketchDimsToDimensions, planSketchDimConversion, sketchDimConversionMessage } from './sketchDimExport';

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
  return [...raw.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map((m) =>
    m[1].replace(/\\([0-7]{1,3}|.)/g, (_, e: string) => (/^[0-7]+$/.test(e) ? String.fromCharCode(parseInt(e, 8)) : e)));
}

/** Stroked paths (`S`) in the PDF page. */
export function pdfStrokeCount(bytes: Uint8Array): number {
  const raw = new TextDecoder('latin1').decode(bytes);
  return (raw.match(/(^|\s)S(\s|$)/gm) ?? []).length;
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

describe('skitsemaal-eksport-01 · Show sketch dimensions as dimensions', () => {
  const convert = (doc: CadDocument) => convertSketchDimsToDimensions(doc);
  const dimsOf = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');

  it('adds one linked dimension per rule it can show and names the one it cannot', () => {
    const doc = bracketDoc();
    const res = convert(doc);
    expect(res.dimensionIds).toHaveLength(6);
    expect(res.skipped.map((s) => [s.constraint.id, s.reason])).toEqual([['gap', 'twoObjects']]);
    const links = new Map((res.doc.constraints ?? []).filter((c) => c.dimensionId).map((c) => [c.id, c.dimensionId]));
    expect([...links.keys()].sort()).toEqual(['ang', 'd', 'h', 't1', 't2', 'w']);
    expect(dimsOf(res.doc).map((d) => d.id).sort()).toEqual([...res.dimensionIds].sort());
    // The geometry is untouched and the original stays as it was (one Undo step restores `doc`).
    expect(res.doc.entities.filter((e) => e.type !== 'dimension')).toEqual(doc.entities);
    expect(doc.entities.some((e) => e.type === 'dimension')).toBe(false);
    const cat = getPreExportCheck(res.doc).find((c) => c.key === 'unexportedSketchDims')!;
    expect(cat.count).toBe(1);
    expect(sketchDimConversionMessage(res)).toBe(
      'Showed 6 sketch dimensions as drawing dimensions. They still drive the shape. Ctrl+Z undoes. 1 cannot be shown as one dimension (between two objects) and stays on screen only.',
    );
    expect(planSketchDimConversion(doc)).toMatchObject({ convertible: 6, skipped: [{ reason: 'twoObjects' }] });
  });

  it('measures what the rules say and keeps them driving: 150 → 180 moves the edge and the dimension follows', () => {
    const res = convert(bracketDoc());
    const byRule = (id: string) => {
      const c = res.doc.constraints!.find((x) => x.id === id)!;
      return dimsOf(res.doc).find((d) => d.id === c.dimensionId)!;
    };
    expect(computeDimensionGeometry(byRule('w'), res.doc).value).toBeCloseTo(150, 6);
    expect(computeDimensionGeometry(byRule('h'), res.doc).value).toBeCloseTo(100, 6);
    expect(computeDimensionGeometry(byRule('t1'), res.doc).value).toBeCloseTo(30, 6);
    expect(computeDimensionGeometry(byRule('t2'), res.doc).value).toBeCloseTo(30, 6);
    expect(byRule('d').dimType).toBe('diameter');
    expect(computeDimensionGeometry(byRule('ang'), res.doc).value).toBeCloseTo(60, 3);
    const dimId = byRule('w').id;
    const edited = trySketchDimensionValue(res.doc, dimId, '180');
    expect(edited.status).toBe('driving');
    const L = edited.doc.entities.find((e) => e.id === 'L') as Extract<CadEntity, { type: 'polyline' }>;
    expect(L.vertices[1].x - L.vertices[0].x).toBeCloseTo(180, 4);
    const after = syncAssociativeDimensions(edited.doc);
    expect(computeDimensionGeometry(after.entities.find((e) => e.id === dimId) as DimensionEntity, after).value).toBeCloseTo(180, 4);
  });

  it('places the dimensions outside the bracket and never on top of each other', () => {
    const res = convert(bracketDoc());
    expect(getPreExportCheck(res.doc).find((c) => c.key === 'dimOverlap')!.count).toBe(0);
    const texts = dimsOf(res.doc).map((d) => d.textPos);
    for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
      expect(Math.hypot(texts[i].x - texts[j].x, texts[i].y - texts[j].y)).toBeGreaterThan(2.5);
    }
    // Width and height lines lie outside the 150 × 100 outline.
    const w = dimsOf(res.doc).find((d) => d.id === res.doc.constraints!.find((c) => c.id === 'w')!.dimensionId)!;
    const h = dimsOf(res.doc).find((d) => d.id === res.doc.constraints!.find((c) => c.id === 'h')!.dimensionId)!;
    expect(w.textPos.y).toBeLessThan(0);
    expect(h.textPos.x).toBeLessThan(0);
  });

  it('PDF has the values as text and the dimension lines as strokes; DXF has one DIMENSION each', () => {
    const res = convert(bracketDoc());
    const pdf = exportDocumentToPdf(res.doc, a4(res.doc));
    const texts = pdfTexts(pdf);
    for (const v of ['150', '100', '30']) expect(texts.some((t) => t.replace(/0+$/, '').replace(/\.$/, '') === v)).toBe(true);
    expect(texts.filter((t) => /^30(\.0+)?$/.test(t))).toHaveLength(2);
    expect(texts).toContain('\u00d812.00');
    expect(texts).toContain('60.00\u00b0');
    const before = pdfStrokeCount(exportDocumentToPdf(bracketDoc(), a4(bracketDoc())));
    expect(pdfStrokeCount(pdf)).toBeGreaterThan(before + 6);
    const dxf = writeDxf(res.doc);
    expect(dxfDimensionCount(dxf)).toBe(6);
    const back = parseDxf(dxf, 'bracket.dxf');
    expect(back.entities.filter((e) => e.type === 'dimension')).toHaveLength(6);
  });

  it('does nothing to a drawing whose sketch dimensions already show', () => {
    const once = convert(bracketDoc()).doc;
    const twice = convert(once);
    expect(twice.dimensionIds).toEqual([]);
    expect(twice.doc).toBe(once);
  });
});
