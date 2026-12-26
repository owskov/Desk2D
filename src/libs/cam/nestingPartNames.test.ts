import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createDefaultLayouts,
  createId,
  makeBaseProps,
  type CadDocument,
  type InsertEntity,
  type LineEntity,
  type PolylineEntity,
  type TextEntity,
} from '@core/index';
import { pt } from '@geom/index';
import { exportMultiLayoutPdf } from '@export/multiPagePdf';
import { extractNestableParts, nestParts2D } from './nestingEngine';
import { buildNestOverviewPdf } from './nestOverviewPdf';

function addLooseRect(doc: CadDocument, x: number, y: number, w: number, h: number, layer = 'SKAER'): void {
  const segs: Array<[[number, number], [number, number]]> = [
    [[x, y], [x + w, y]],
    [[x + w, y], [x + w, y + h]],
    [[x + w, y + h], [x, y + h]],
    [[x, y + h], [x, y]],
  ];
  for (const [[x1, y1], [x2, y2]] of segs) {
    const line: LineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'line',
      layer,
      p1: pt(x1, y1),
      p2: pt(x2, y2),
    };
    doc.entities.push(line);
  }
}

function addText(doc: CadDocument, x: number, y: number, text: string, layer = 'GRAVERING'): TextEntity {
  const ent: TextEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'text',
    layer,
    position: pt(x, y),
    text,
    height: 15,
    rotation: 0,
    align: 'center',
  };
  doc.entities.push(ent);
  return ent;
}

/**
 * Facit §4 (ordre-a-e.dxf): 5 parts in exact file order A, B, C, D, BESLAG_E
 * with deliberately non-monotonic sizes (A=350x220, B=600x300, C=240x180, D=500x250, E=180x120)
 * plus laser marking texts on GRAVERING and bend lines on BUK.
 */
function buildOrderAEDoc(): CadDocument {
  const doc = createBlankDocument('ordre-a-e', 'mm');
  doc.layers.push(
    { name: 'SKAER', color: '#38bdf8', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
    { name: 'GRAVERING', color: '#f59e0b', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true },
    { name: 'BUK', color: '#a855f7', visible: true, frozen: false, locked: false, linetype: 'DASHED', lineweight: 0.25, printable: true },
  );

  // Part A: 350 x 220 (loose lines + marking text + bend line)
  addLooseRect(doc, 0, 0, 350, 220, 'SKAER');
  addText(doc, 175, 110, 'A', 'GRAVERING');
  doc.entities.push({
    ...makeBaseProps(doc),
    id: createId(),
    type: 'line',
    layer: 'BUK',
    p1: pt(175, 10),
    p2: pt(175, 210),
  } as LineEntity);

  // Part B: 600 x 300 (largest — must stay 2nd, NOT jump to 1st!)
  addLooseRect(doc, 450, 0, 600, 300, 'SKAER');
  addText(doc, 750, 150, 'B', 'GRAVERING');

  // Part C: 240 x 180
  addLooseRect(doc, 1150, 0, 240, 180, 'SKAER');
  addText(doc, 1270, 90, 'C', 'GRAVERING');

  // Part D: 500 x 250
  addLooseRect(doc, 1500, 0, 500, 250, 'SKAER');
  addText(doc, 1750, 125, 'D', 'GRAVERING');

  // Part E: 180 x 120 defined as a named block BESLAG_E (no text inside -> block name used!)
  const blkRect: PolylineEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    layer: 'SKAER',
    closed: true,
    vertices: [pt(0, 0), pt(180, 0), pt(180, 120), pt(0, 120)],
  };
  doc.blocks['BESLAG_E'] = { name: 'BESLAG_E', basePoint: pt(0, 0), entities: [blkRect] };
  const ins: InsertEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'insert',
    layer: '0',
    blockName: 'BESLAG_E',
    position: pt(2100, 0),
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
  };
  doc.entities.push(ins);

  return doc;
}

describe('B · Part names from marking text / block name, file order, per-sheet counts, and PDF', () => {
  it('uses marking text or block name and preserves original file order instead of size-sorting', () => {
    const doc = buildOrderAEDoc();
    const res = extractNestableParts(doc, doc.entities.map((e) => e.id), {
      groupHoles: true,
      attachMarkings: true,
      autoChainOpenContours: true,
      resolveBlocks: true,
    });

    expect(res.parts).toHaveLength(5);
    expect(res.parts.map((p) => p.partName)).toEqual(['A', 'B', 'C', 'D', 'BESLAG_E']);
    expect(res.parts.map((p) => p.label)).toEqual(['A', 'B', 'C', 'D', 'BESLAG_E']);
    expect(res.parts.map((p) => [Math.round(p.width), Math.round(p.height)])).toEqual([
      [350, 220],
      [600, 300],
      [240, 180],
      [500, 250],
      [180, 120],
    ]);
  });

  it('never turns laser marking text or bend lines into cutting lines (946f72e79)', () => {
    const doc = buildOrderAEDoc();
    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 1000,
      sheetHeight: 600,
      spacing: 5,
      sheetMargin: 5,
      attachMarkings: true,
      outputLayer: 'NESTED',
      quality: 'fast',
    });

    const nestedTexts = res.addedEntities.filter((e) => e.type === 'text' && e.nestCopy?.role === 'part');
    expect(nestedTexts.length).toBeGreaterThanOrEqual(4);
    for (const t of nestedTexts) {
      expect(t.layer).toBe('GRAVERING');
      expect(t.nestCopy?.mark).toBe(true);
    }

    const nestedBends = res.addedEntities.filter((e) => e.layer === 'BUK');
    expect(nestedBends).toHaveLength(1);
    expect(nestedBends[0].nestCopy?.mark).toBe(true);
    expect(nestedBends[0].layer).not.toBe('NESTED');
  });

  it('reports per-sheet part names and counts in NestSheetSummary and in multi-sheet Overview PDF', () => {
    const doc = buildOrderAEDoc();
    const ext = extractNestableParts(doc, doc.entities.map((e) => e.id), {
      groupHoles: true,
      attachMarkings: true,
      autoChainOpenContours: true,
      resolveBlocks: true,
    });
    const quantities: Record<string, number> = {};
    for (const p of ext.parts) quantities[p.id] = 4; // 20 total parts across 2+ sheets on 1000x600

    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 1000,
      sheetHeight: 600,
      spacing: 5,
      sheetMargin: 5,
      attachMarkings: true,
      quantities,
      quality: 'fast',
    });

    expect(res.sheetsUsed).toBeGreaterThanOrEqual(2);
    expect(res.placedCount).toBe(20);

    // Every sheet summary carries exact per-part counts summing to placedCount
    const totalByName = new Map<string, number>();
    for (const sh of res.sheets) {
      expect(sh.parts.length).toBeGreaterThan(0);
      const sum = sh.parts.reduce((acc, item) => acc + item.count, 0);
      expect(sum).toBe(sh.placedCount);
      for (const item of sh.parts) {
        totalByName.set(item.label, (totalByName.get(item.label) ?? 0) + item.count);
      }
    }
    expect(Object.fromEntries(totalByName)).toEqual({ A: 4, B: 4, C: 4, D: 4, BESLAG_E: 4 });

    // Direct Nesting Overview PDF: consolidated Sheet Overview on page 1 + 1 page per sheet
    const pdfBytes = buildNestOverviewPdf(res, {
      docName: 'ordre-a-e.dxf',
      units: 'mm',
      lang: 'da',
    });
    const rawPdf = new TextDecoder('latin1').decode(pdfBytes);
    expect(rawPdf.startsWith('%PDF-1.4')).toBe(true);
    const pageMatches = rawPdf.match(/\/Type\s*\/Page\b[^s]/g) ?? [];
    expect(pageMatches).toHaveLength(res.sheetsUsed + 1);
    expect(rawPdf).toContain('Pladeoversigt');
    expect(rawPdf).toContain(`Plade 1 / ${res.sheetsUsed}`);
    expect(rawPdf).toContain(`Plade 2 / ${res.sheetsUsed}`);
    expect(rawPdf).toContain('BESLAG_E');
    // Every sheet's listed parts appear in the PDF
    for (const sh of res.sheets) {
      for (const p of sh.parts) {
        expect(rawPdf).toContain(p.label);
      }
    }

    // Plot PDF with Title Block also includes per-sheet summary text without breaking cut subpaths
    const layout = { ...createDefaultLayouts('mm')[0], showTitleBlock: true };
    const plotDoc = { ...res.doc, layouts: [layout] };
    const plotPdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(plotDoc, [layout.id], { lang: 'da' }));
    expect(plotPdf).toContain('Plade 1:');
    expect(plotPdf).toContain('BESLAG_E');
  });
});
