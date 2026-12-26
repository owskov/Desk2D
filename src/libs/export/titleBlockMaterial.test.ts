import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type LayoutConfig } from '@core/index';
import { revisionValue, titleBlockColumns, titleBlockTexts } from '@core/paperSheet';
import { sheetFieldsForFile, withFileTitleBlocks } from '@core/titleBlockFile';
import { parseDwg } from '@dwg/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from '../laser/laserCleanup';
import { serializeDrawingDwg } from './drawingDwg';
import { exportDocumentToPdf } from './pdfExporter';
import { helveticaAdvanceEm } from './pdfUnicodeAndImages';
import { deserializeProject, serializeProject } from './projectIO';

// titelblok-oplysninger-01: a workshop drawing's material in Desk2D's title block, on the sheet only.

const MATERIAL = 'S235JR, 3 mm';
const PT = 72 / 25.4;

function workshop(layout: Partial<LayoutConfig> = {}): CadDocument {
  const doc = createBlankDocument('Drawing1', 'mm');
  Object.assign(doc.layouts[0], { title: 'Flange-160', drawingNumber: 'FL-160', author: 'Anna Lind', revision: 'Rev A', material: MATERIAL, ...layout });
  doc.entities.push({ ...makeBaseProps(doc), id: 'm1', type: 'circle', center: { x: 0, y: 0 }, radius: 80 });
  return doc;
}

const pageWidthPt = (l: LayoutConfig) => (l.paperSize === 'A4' ? (l.orientation === 'portrait' ? 210 : 297) : 420) * PT;
const pdfText = (doc: CadDocument, l: LayoutConfig) => new TextDecoder('latin1').decode(exportDocumentToPdf(doc, l));

describe('revision is printed once', () => {
  it.each([
    ['A', 'A'], ['Rev A', 'A'], ['REV A', 'A'], ['rev. B', 'B'], ['Rev.C', 'C'], ['REV: 2', '2'], ['Rev2', '2'],
    ['Revision 3', '3'], ['Rew. 4', '4'], ['Review 1', 'Review 1'], ['Rev', 'Rev'], ['', ''],
  ])('%s → %s', (raw, shown) => {
    expect(revisionValue(raw)).toBe(shown);
  });

  it('the sheet cell and the PDF say "A3 REV A" for "Rev A"', () => {
    const doc = workshop();
    const l = doc.layouts[0];
    const texts = titleBlockTexts(doc, l, pageWidthPt(l), 'f').map((t) => t.text);
    expect(texts).toContain('A3 REV A');
    expect(texts.join('|')).not.toMatch(/REV Rev/i);
    const pdf = pdfText(doc, l);
    expect(pdf).toContain('(A3 REV A)');
    expect(pdf).not.toMatch(/REV Rev/i);
  });

  it('the localized label is left out too (Danish: "REV")', () => {
    expect(revisionValue('REV B', 'REV')).toBe('B');
    expect(revisionValue('Ændring B', 'ÆNDRING')).toBe('B');
  });
});

describe('Material in the title block', () => {
  it('without a material the title block is the one of earlier versions', () => {
    const doc = workshop({ material: undefined });
    const l = doc.layouts[0];
    expect(titleBlockColumns(l)).toEqual({ number: 0.48, scale: 0.72, sheet: 0.88, middle: [[0.48, 1]] });
    const texts = titleBlockTexts(doc, l, pageWidthPt(l), 'f');
    expect(texts.map((t) => t.text)).not.toContain('MATERIAL');
    expect(texts).toHaveLength(15);
    // The drawing number where it always was.
    const w = pageWidthPt(l) - 2 * 10 * PT;
    expect(texts.find((t) => t.text === 'FL-160')?.x).toBeCloseTo(10 * PT + w * 0.48 + 6, 6);
  });

  it.each([
    ['A3 landscape', { paperSize: 'A3', orientation: 'landscape' }],
    ['A4 portrait', { paperSize: 'A4', orientation: 'portrait' }],
  ] as const)('%s: label and value in their own cell, readable and inside it', (_, paper) => {
    const doc = workshop(paper);
    const l = doc.layouts[0];
    const W = pageWidthPt(l);
    const texts = titleBlockTexts(doc, l, W, 'Desk2D - Sheet 1');
    const label = texts.find((t) => t.text === 'MATERIAL');
    const value = texts.find((t) => t.text === MATERIAL);
    expect(label?.role).toBe('label');
    expect(value?.sizePt).toBeGreaterThanOrEqual(6.5);
    // Every value stays left of the next line of the title block (Helvetica Bold is at most ~0.62 em per letter here).
    const cols = titleBlockColumns(l);
    const m = 10 * PT, w = W - 2 * m;
    const lines = [cols.number, cols.material!, cols.scale, cols.sheet, 1].map((f) => m + w * f);
    for (const t of texts.filter((x) => x.role !== 'footer' && x.text)) {
      const right = lines.find((x) => x > t.x)!;
      expect(t.x + t.text.length * t.sizePt * 0.62, `${t.text} overruns its cell`).toBeLessThanOrEqual(right);
    }
    const pdf = pdfText(doc, l);
    expect(pdf).toContain('(MATERIAL)');
    expect(pdf).toContain(`(${MATERIAL})`);
  });

  // User Test R1 #3: a long material ran into Scale and Units on A4 portrait.
  it.each([
    ['AlMg3 H22, 2,5 mm, anodiseret sort', false],
    ['S235JR, 3 mm, laserskåret + bukket, EN 10025-2', false],
    ['S355J2+N, 12 mm, laserskåret, kanter afrundet R1, varmforzinket efter EN ISO 1461, pakket på palle', false],
    ['S355J2+N, 12 mm, laserskåret, kanter afrundet R1, varmforzinket efter EN ISO 1461, pakket på palle med folie, mærket med ordrenummer og position, leveres samlet med bolte M12 og skiver efter tegning', true],
  ])('a long material on A4 portrait stays inside its cell: %s', (material, cut) => {
    const doc = workshop({ paperSize: 'A4', orientation: 'portrait', material });
    const l = doc.layouts[0];
    const W = pageWidthPt(l);
    const m = 10 * PT;
    const cols = titleBlockColumns(l);
    const left = m + (W - 2 * m) * cols.material!, right = m + (W - 2 * m) * cols.scale;
    const texts = titleBlockTexts(doc, l, W, 'f');
    const label = texts.find((t) => t.text === 'MATERIAL')!;
    const lines = texts.filter((t) => t.role === 'value' && t.x > left && t.x < right);
    expect(lines.length).toBeGreaterThan(1);
    for (const v of lines) {
      expect(v.sizePt).toBeGreaterThanOrEqual(5.5);
      expect(v.x + helveticaAdvanceEm(v.text, true) * v.sizePt).toBeLessThanOrEqual(right - 3);
      expect(v.y).toBeGreaterThan(m + 1);
      expect(v.y + v.sizePt * 0.72).toBeLessThan(label.y - 1);
    }
    const shown = lines.map((v) => v.text).join(' ');
    if (cut) expect(shown.endsWith('…') && material.startsWith(shown.slice(0, -1).trimEnd())).toBe(true);
    else expect(shown).toBe(material);
  });

  it('a short material stays one line at 9 pt', () => {
    const doc = workshop({ paperSize: 'A4', orientation: 'portrait' });
    const l = doc.layouts[0];
    const v = titleBlockTexts(doc, l, pageWidthPt(l), 'f').filter((t) => t.text === MATERIAL);
    expect(v).toHaveLength(1);
    expect(v[0].sizePt).toBe(9);
  });
});

describe('Material in files', () => {
  it('F2D keeps it, and a sheet without it is saved without the key', () => {
    const back = deserializeProject(serializeProject(workshop()), 'x');
    expect(back.layouts[0].material).toBe(MATERIAL);
    expect(serializeProject(workshop({ material: undefined }))).not.toContain('"material"');
  });

  it('DXF: a MATERIAL field of the title block on the sheet, never text in Model space; opening restores it', () => {
    const doc = workshop();
    const dxf = writeDxf(doc);
    // Desk2D's title block on the sheet carries the field (paper space, 67=1).
    const file = withFileTitleBlocks(doc, '2026-12-26');
    const insert = file.layouts[0].paperEntities?.find((e) => e.type === 'insert');
    expect(insert && insert.type === 'insert' ? insert.attributes?.MATERIAL : null).toBe(MATERIAL);
    expect(insert && insert.type === 'insert' ? insert.attributes?.REVISION : null).toBe('A');
    const back = parseDxf(dxf, 'Drawing1');
    expect(back.layouts[0].material).toBe(MATERIAL);
    expect(back.layouts[0].revision).toBe('Rev A');
    // Model space has only the circle.
    expect(back.entities.map((e) => e.type)).toEqual(['circle']);
    expect(JSON.stringify(back.entities)).not.toContain('S235JR');
  });

  it('DWG: kept on the sheet and restored', async () => {
    const back = (await parseDwg(serializeDrawingDwg(workshop()).bytes, 'Drawing1.dwg')).doc;
    expect(back.layouts[0].material).toBe(MATERIAL);
    expect(JSON.stringify(back.entities)).not.toContain('S235JR');
  });

  it('a sheet without a material writes the title block and the sheet data as before', () => {
    const doc = workshop({ material: undefined, revision: 'B' });
    const file = withFileTitleBlocks(doc, '2026-12-26');
    const block = Object.values(file.blocks).find((b) => b.name.startsWith('DESK2D_TITLEBLOCK'))!;
    expect(block.attDefs?.map((a) => a.tag)).toEqual(['TITLE', 'DRAWING_NO', 'DRAWN_BY', 'REVISION']);
    // The first vertical line of the title block at 48 % of A3's 400 mm.
    expect(block.entities.some((e) => e.type === 'line' && Math.abs(e.p1.x - 202) < 1e-9 && Math.abs(e.p2.x - 202) < 1e-9)).toBe(true);
    const insert = file.layouts[0].paperEntities?.find((e) => e.type === 'insert');
    expect(Object.keys(insert && insert.type === 'insert' ? insert.attributes ?? {} : {})).toEqual(['TITLE', 'DRAWING_NO', 'REVISION', 'DRAWN_BY']);
    expect(sheetFieldsForFile(doc.layouts[0], doc.name)).not.toHaveProperty('material');
    expect(sheetFieldsForFile(workshop().layouts[0], 'Drawing1')).toMatchObject({ material: MATERIAL });
  });

  it('never in a cutting file', () => {
    const doc = workshop();
    const result = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    const { text } = writeLaserDxf(result, getDefaultLaserProfile().output);
    expect(text).not.toContain('S235JR');
    expect(text).not.toContain('MATERIAL');
  });
});
