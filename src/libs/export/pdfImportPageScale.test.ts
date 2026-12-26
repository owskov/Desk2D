import { describe, expect, it } from 'vitest';
import type { CadDocument, CadEntity } from '@core/types';
import {
  detectDrawingScale,
  detectPdfPageScale,
  importPdfToCadDocument,
  inspectPdfForImport,
  PDF_IMPORT_ALL_PAGES_LIMIT,
} from './pdfImporter';
import { buildPdf, detailPageContent, planPageContent, planTwoPagesPdf } from '../../test-support/planPdf';

// pdf-import-side-01: a plan drawn at 1:50 comes in at its real size when the user picks the page and the scale.
// Facit: the synthetic two-page A3 plan in test-support/planPdf.ts. Page 1 holds a 9000 mm wall drawn as 180 mm on
// paper, a dashed centre line, a door swing (radius 900 mm at 1:50) and "SCALE 1:50"; page 2 a 50 x 50 mm detail.

const lineLengths = (doc: CadDocument) =>
  doc.entities.flatMap((e) => (e.type === 'line' ? [Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y)] : []));
const texts = (doc: CadDocument) => doc.entities.filter((e): e is Extract<CadEntity, { type: 'text' }> => e.type === 'text');
const longest = (doc: CadDocument) => Math.max(...lineLengths(doc));
const minX = (doc: CadDocument) => Math.min(...doc.entities.flatMap((e) => {
  if (e.type === 'line') return [e.p1.x, e.p2.x];
  if (e.type === 'polyline') return e.vertices.map((v) => v.x);
  if (e.type === 'text') return [e.position.x];
  return [];
}));

describe('inspectPdfForImport', () => {
  it('gives the page count and each page size in mm', async () => {
    const info = await inspectPdfForImport(planTwoPagesPdf());
    expect(info.pageCount).toBe(2);
    expect(info.pages[0].width).toBeCloseTo(420, 2);
    expect(info.pages[0].height).toBeCloseTo(297, 2);
  });

  it('says clearly that a password protected PDF cannot be imported', async () => {
    const pdf = buildPdf([{ content: planPageContent(['SCALE 1:50']) }], { encrypt: true });
    await expect(inspectPdfForImport(pdf)).rejects.toThrow(/password/i);
  });

  it('reads a PDF with many pages without reading their drawings', async () => {
    const many = buildPdf(Array.from({ length: 300 }, () => ({ content: detailPageContent() })));
    const info = await inspectPdfForImport(many);
    expect(info.pageCount).toBe(300);
    expect(info.pageCount).toBeGreaterThan(PDF_IMPORT_ALL_PAGES_LIMIT);
  });
});

describe('detectPdfPageScale', () => {
  it('finds 1:50 in the title block of page 1 and nothing on page 2', async () => {
    const pdf = planTwoPagesPdf();
    expect(await detectPdfPageScale(pdf, 1)).toMatchObject({ status: 'found', suggestion: 50, found: [50] });
    expect(await detectPdfPageScale(pdf, 2)).toMatchObject({ status: 'none', suggestion: 1, found: [] });
  });
});

describe('detectDrawingScale', () => {
  it.each([
    [['SCALE 1:50'], 50],
    [['1:50'], 50],
    [['M 1:100'], 100],
    [['M1:20'], 20],
    [['Målestok 1:200'], 200],
    [['Scale: 1:50 @ A3'], 50],
    [['MASSSTAB 1 : 25'], 25],
    [['1:2,5'], 2.5],
    [['ÉCHELLE 1:500'], 500],
    [['SCALE 1:50', 'M 1:50'], 50],
  ])('suggests a common scale it is sure of: %j', (lines, scale) => {
    expect(detectDrawingScale(lines)).toMatchObject({ status: 'found', suggestion: scale });
  });

  it.each([
    [['11:50']],
    [['01:50']],
    [['DRAWN 2026-12-26 11:50']],
    [['Printed 1:50 PM']],
    [['kl. 1:50']],
    [['1:50:30']],
    [['1:50.5']],
    [['1:10000']],
    [['1:7']],
    [['Page 1 of 2']],
  ])('never reads a clock time or an uncommon ratio as a scale: %j', (lines) => {
    expect(detectDrawingScale(lines)).toMatchObject({ status: 'none', suggestion: 1 });
  });

  it('suggests 1:1 and says so when the page has several scales', () => {
    expect(detectDrawingScale(['PLAN 1:50', 'DETAIL A 1:20'])).toEqual({ status: 'several', suggestion: 1, found: [50, 20] });
  });

  it('suggests 1:1 and says so when a ratio stands inside other text', () => {
    expect(detectDrawingScale(['Mix 1:5 cement and sand'])).toEqual({ status: 'uncertain', suggestion: 1, found: [5] });
  });
});

describe('importPdfToCadDocument with a page and a scale', () => {
  it('imports only page 1 at 1:50: the wall measures 9000 mm, text, arc and dashes follow', async () => {
    const res = await importPdfToCadDocument(planTwoPagesPdf(), 'plan.pdf', { pages: [1], scaleFactor: 50 });
    expect(longest(res.doc)).toBeGreaterThan(9000 - 0.5);
    expect(longest(res.doc)).toBeLessThan(9000 + 0.5);
    expect(texts(res.doc).some((t) => t.text === 'DETAIL PAGE 2')).toBe(false);
    const swing = res.doc.entities.find((e) => e.type === 'arc');
    expect(swing && swing.type === 'arc' && swing.radius).toBeCloseTo(900, 0);
    const dashed = res.doc.entities.find((e) => e.linetype !== 'CONTINUOUS')!;
    expect(dashed.ltscale).toBeCloseTo(50, 6);
    expect(res.pageCount).toBe(2);
    expect(res.pagesImported).toEqual([1]);
  });

  it('imports only page 2 at its own place, not moved to the right of page 1', async () => {
    const res = await importPdfToCadDocument(planTwoPagesPdf(), 'plan.pdf', { pages: [2], scaleFactor: 1 });
    expect(texts(res.doc).map((t) => t.text)).toEqual(['DETAIL PAGE 2']);
    expect(minX(res.doc)).toBeCloseTo(40, 1);
    const square = res.doc.entities.find((e) => e.type === 'polyline');
    expect(square && square.type === 'polyline' && Math.max(...square.vertices.map((v) => v.x)) - Math.min(...square.vertices.map((v) => v.x)))
      .toBeCloseTo(50, 1);
  });

  it('gives true sizes in a drawing in metres and in inches', async () => {
    const m = await importPdfToCadDocument(planTwoPagesPdf(), 'plan.pdf', { pages: [1], scaleFactor: 50, targetUnits: 'm' });
    expect(m.doc.settings.units).toBe('m');
    expect(Math.abs(longest(m.doc) * 1000 - 9000)).toBeLessThan(0.5);
    const inch = await importPdfToCadDocument(planTwoPagesPdf(), 'plan.pdf', { pages: [1], scaleFactor: 50, targetUnits: 'in' });
    expect(inch.doc.settings.units).toBe('in');
    expect(Math.abs(longest(inch.doc) * 25.4 - 9000)).toBeLessThan(0.5);
  });

  it('scales at the end, so text joining gives the same texts at 1:1 and at 1:50', async () => {
    const one = await importPdfToCadDocument(planTwoPagesPdf(), 'plan.pdf', { pages: [1], scaleFactor: 1 });
    const fifty = await importPdfToCadDocument(planTwoPagesPdf(), 'plan.pdf', { pages: [1], scaleFactor: 50 });
    expect(texts(fifty.doc).map((t) => t.text)).toEqual(texts(one.doc).map((t) => t.text));
    expect(fifty.joinedTexts).toEqual(one.joinedTexts);
    const a = texts(one.doc)[0];
    const b = texts(fifty.doc)[0];
    expect(b.position.x).toBeCloseTo(a.position.x * 50, 6);
    expect(b.position.y).toBeCloseTo(a.position.y * 50, 6);
    expect(b.height).toBeCloseTo(a.height * 50, 6);
  });

  it('keeps the old behaviour without choices: all pages side by side at paper size', async () => {
    const res = await importPdfToCadDocument(planTwoPagesPdf(), 'plan.pdf');
    expect(res.doc.settings.units).toBe('mm');
    expect(longest(res.doc)).toBeCloseTo(180, 2);
    const detail = texts(res.doc).find((t) => t.text === 'DETAIL PAGE 2')!;
    expect(detail.position.x).toBeCloseTo(420 * 1.1 + 40, 1);
    expect(res.pagesImported).toEqual([1, 2]);
  });

  it('rejects page numbers outside the file', async () => {
    await expect(importPdfToCadDocument(planTwoPagesPdf(), 'plan.pdf', { pages: [3] })).rejects.toThrow(/page 3/i);
  });
});
