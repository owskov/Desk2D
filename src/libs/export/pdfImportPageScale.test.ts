import { describe, expect, it } from 'vitest';
import { parseDxf } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { deserializeProject, serializeProject } from './projectIO';
import type { CadDocument, CadEntity } from '@core/types';
import {
  detectDrawingScale,
  detectPdfPageScale,
  importPdfToCadDocument,
  inspectPdfForImport,
  PDF_IMPORT_ALL_PAGES_LIMIT,
} from './pdfImporter';
import { buildPdf, detailPageContent, MM_TO_PT, planPageContent, planTwoPagesPdf } from '../../test-support/planPdf';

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
  const scalePage = (label: string, width: number, height: number) => ({
    width: width * MM_TO_PT, height: height * MM_TO_PT,
    content: '0 0 m ' + 40 * MM_TO_PT + ' 0 l S\nBT /F1 12 Tf 40 60 Td (' + label + ') Tj ET',
  });

  it.each(['100% PRINT SIZE', '100 %', '125%', '200.5 %', '75%'])(
    'keeps a 40 mm line at 2000 mm through F2D and DXF when 1:50 is followed by %s',
    async (printSize) => {
      const pdf = buildPdf([scalePage('SCALE 1:50 ' + printSize, 420, 297)]);
      const guess = await detectPdfPageScale(pdf, 1);
      expect(guess).toMatchObject({ status: 'found', suggestion: 50, found: [50] });
      const { doc } = await importPdfToCadDocument(pdf, 'line.pdf', { scaleFactor: guess.suggestion });
      expect(longest(deserializeProject(serializeProject(doc)))).toBeCloseTo(2000, 3);
      expect(longest(parseDxf(writeDxf(doc)))).toBeCloseTo(2000, 3);
    },
  );

  it.each([
    ['SCALE 1:2 500', 100000], ['SCALE 1:2,500', 100000], ['SCALE 1:2.500', 100000],
    ['SCALE 1:2 500 100%', 100000], ['SCALE 1:2,500 125 %', 100000],
    ['SCALE 1:100 @ A1 / 1:200 100% @ A3', 8000],
    ['SCALE 1:100 @ A1 / 1:200 @ A3', 8000], ['1:50 (A1) / 1:100 (A3)', 4000],
    ['SCALE 1:100 A1 / 1:200 A3', 8000], ['SCALE 1:40   FALL 1:50', 1600],
    ['SCALE 1:100 @ A1 / 1:200 @ A3   FALL 1:50', 8000],
  ] as const)('preserves the length of a 40 mm A3 line through DXF for %s', async (label, length) => {
    const pdf = buildPdf([scalePage(label, 420, 297)]);
    const guess = await detectPdfPageScale(pdf, 1);
    expect(guess).toMatchObject({ status: 'found', suggestion: length / 40, found: [length / 40] });
    const { doc } = await importPdfToCadDocument(pdf, 'line.pdf', { scaleFactor: guess.suggestion });
    expect(longest(parseDxf(writeDxf(doc)))).toBeCloseTo(length, 3);
  });

  it('resolves each sheet before checking whether all pages share a scale', async () => {
    const label = 'SCALE 1:100 @ A1 / 1:200 @ A3';
    const pdf = buildPdf([scalePage(label, 594, 841), scalePage(label, 297, 420)]);
    expect(await detectPdfPageScale(pdf, 1)).toMatchObject({ status: 'found', suggestion: 100 });
    expect(await detectPdfPageScale(pdf, 2)).toMatchObject({ status: 'found', suggestion: 200 });
    expect(await detectPdfPageScale(pdf, [1, 2])).toMatchObject({ status: 'several', suggestion: 1, found: [100, 200] });
  });

  it.each([
    ['A0', 841, 1189], ['A1', 594, 841], ['A2', 420, 594], ['A3', 297, 420], ['A4', 210, 297],
    ['Letter', 215.9, 279.4], ['Legal', 215.9, 355.6], ['Tabloid', 279.4, 431.8],
    ['Arch A', 228.6, 304.8], ['Arch B', 304.8, 457.2], ['Arch C', 457.2, 609.6],
    ['Arch D', 609.6, 914.4], ['Arch E', 914.4, 1219.2],
  ] as const)('recognises rounded %s paper dimensions in either orientation', async (paper, w, h) => {
    const page = scalePage('1:50 @ ' + (paper === 'A3' ? 'A4' : 'A3') + ' / 1:100 @ ' + paper, w + 0.6, h - 0.6);
    const pdf = buildPdf([page, { ...page, rotate: 90 }]);
    expect(await detectPdfPageScale(pdf, [1, 2])).toMatchObject({ status: 'found', suggestion: 100, found: [100] });
  });

  it.each([
    'SCALE 1:100 @ A1 / 1:200 @ A2', 'SCALE 1:100 @ A3 / 1:200 @ A3',
    'SCALE 1:100 @ A3 / 1:200', 'SCALE 1:100 / 1:200', '1:100 (A1) / 1:200 (A2)',
    'SCALE 1:100 @ A5 / 1:200 @ A6', 'SCALE 1:100   1:200',
    'SCALE 1:100 100% / 1:200 100 %',
  ])('requires a choice on A3 for %s', async (label) => {
    const pdf = buildPdf([scalePage(label, 297, 420)]);
    expect(await detectPdfPageScale(pdf, 1)).toMatchObject({ status: 'several', suggestion: 1, found: [100, 200] });
  });

  it.each(['SCALE 1:100 @ A1', '1:100 @ A3'])('requires confirmation on A3 for %s', async (label) => {
    const pdf = buildPdf([scalePage(label, 297, 420)]);
    expect(await detectPdfPageScale(pdf, 1)).toMatchObject({ status: 'uncertain', suggestion: 1, found: [100] });
  });

  it('finds 1:50 in the title block of page 1 and nothing on page 2', async () => {
    const pdf = planTwoPagesPdf();
    expect(await detectPdfPageScale(pdf, 1)).toMatchObject({ status: 'found', suggestion: 50, found: [50] });
    expect(await detectPdfPageScale(pdf, 2)).toMatchObject({ status: 'none', suggestion: 1, found: [] });
  });
});

describe('detectDrawingScale', () => {
  it.each(['\u00a0100\u00a0%', '\u202f150\u202f%', '\u2009125,5 %', '   110 %', '\t100%'])(
    'separates the print percentage %j from the scale denominator',
    (suffix) => {
      expect(detectDrawingScale(['SCALE 1:50' + suffix])).toEqual({ status: 'found', suggestion: 50, found: [50] });
    },
  );

  it.each([
    ['2 500', 2500], ['2\u00a0500', 2500], ['2\u202f500', 2500], ['2,500', 2500], ['2.500', 2500],
    ['10 000', 10000], ['1.000', 1000], ['25 000', 25000], ['1,000,000', 1000000],
    ['2.5', 2.5], ['2,5', 2.5], ['2.55', 2.55], ['2.5001', 2.5001], ['2500', 2500],
  ] as const)('distinguishes grouping from decimals in 1:%s', (value, n) => {
    expect(detectDrawingScale(['SCALE 1:' + value])).toEqual({ status: 'found', suggestion: n, found: [n] });
  });

  it.each([
    [['SCALE 1:50'], 50],
    [['SCALE', '1:50'], 50],
    [['M 1:100'], 100],
    [['M1:20'], 20],
    [['Målestok 1:200'], 200],
    [['Scale: 1:50 @ A3'], 50],
    [['MASSSTAB 1 : 25'], 25],
    [['Målestok 1:2,5'], 2.5],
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
    [['Page 1 of 2']],
  ])('never reads a clock time as a scale: %j', (lines) => {
    expect(detectDrawingScale(lines)).toMatchObject({ status: 'none', suggestion: 1 });
  });

  it.each([
    ['Scale', 'fall', 'slope'], ['Målestok', 'hældning', 'fald'], ['Maßstab', 'Gefälle', 'Steigung'],
    ['Escala', 'pendiente', 'rampa'], ['Échelle', 'pente', 'rampe'], ['Scala', 'pendenza', 'rampa'],
    ['Schaal', 'helling', 'afschot'], ['Målestokk', 'stigning', 'fall'], ['Skala', 'spadek', 'nachylenie'],
    ['Escala', 'inclinação', 'declive'], ['Skala', 'lutning', 'stigning'], ['Ölçek', 'eğim', 'rampa'],
    ['比例尺', '坡度', '坡道'],
  ])('%s takes precedence over unrelated ratios in either order', (label, slope, ramp) => {
    for (const other of [[slope + ' 1:50'], ['1:50 ' + ramp], [slope, '1:50'], ['1:50', ramp]]) {
      expect(detectDrawingScale(other).status).not.toBe('found');
      const scale = label + ' 1:40';
      for (const lines of [[scale, ...other], [...other, scale], [scale + '  ' + other.join(' ')]]) {
        expect(detectDrawingScale(lines)).toEqual({ status: 'found', suggestion: 40, found: [40] });
      }
    }
  });

  it.each([
    [['SCALE 1:33', 'Detail A 1:5', 'Detail B SCALE 1:10'], 33],
    [['Mørtel 1:3', 'Målestok 1:7,5'], 7.5],
    [['比例尺：1：48', '坡度 1:20'], 48],
    [['SCALE 1/4" = 1\'-0"', 'SLOPE 1:20'], 48],
    [['FALL 1:50   SCALE 1:40'], 40],
    [['SCALE 1:40', 'Detail A', 'Scale 1:5'], 40],
    [['SCALE 1:40', 'Detail A', 'Scale', '1:5'], 40],
    [['SCALE 1:40', '1:50', 'RAMPE'], 40],
    [['SCALE 1:40', 'FALL', '1:50'], 40],
    [['SCALE', '1:40', 'FALL', '1:50'], 40],
  ])('reads an explicitly labelled scale: %j', (lines, suggestion) => {
    expect(detectDrawingScale(lines)).toEqual({ status: 'found', suggestion, found: [suggestion] });
  });

  it.each(['1:50', '1:7', '1:2,5', '1:10000', 'PLAN 1:50', '1:50 @ A3', 'UPSCALE 1:50'])('requires a choice for %s', (ratio) => {
    expect(detectDrawingScale([ratio])).toMatchObject({ status: 'uncertain', suggestion: 1 });
  });

  it.each(['Scale 1:50 / 1:20', 'SCALE 1:50   SCALE 1:20'])('reports competing scales: %s', (line) => {
    expect(detectDrawingScale([line])).toEqual({ status: 'several', suggestion: 1, found: [50, 20] });
  });

  it('keeps pages separate and preserves the stated length through DXF on rotated and unrotated sheets', async () => {
    const sheets = [['SCALE 1:40', 'FALL 1:50', '4000 mm'], ['SCALE 1:48', 'SLOPE 1:20', '4800 mm'], ['SCALE 1:50'], []];
    const pdf = buildPdf(sheets.map((labels, i) => ({
      rotate: ([undefined, 90, 180, 270] as const)[i],
      content: ['20 20 m 303.464567 20 l S', ...labels.map((s, j) => 'BT /F1 10 Tf 40 ' + (80 + 20 * j) + ' Td (' + s + ') Tj ET')].join('\n'),
    })));
    for (const [i, factor] of [40, 48, 50, 1].entries()) {
      const reading = await detectPdfPageScale(pdf, i + 1);
      expect(reading).toMatchObject({ status: i === 3 ? 'none' : 'found', suggestion: factor });
      const { doc } = await importPdfToCadDocument(pdf, 'line.pdf', { pages: [i + 1], scaleFactor: reading.suggestion });
      expect(longest(parseDxf(writeDxf(doc)))).toBeCloseTo(100 * factor, 2);
    }
    expect(await detectPdfPageScale(pdf, [1, 2])).toMatchObject({ status: 'several', suggestion: 1, found: [40, 48] });
  });

  it.each([undefined, 90, 180, 270] as const)('matches a title block printed captions first, then values (rotation %s)', async (rotate) => {
    const content = [
      'BT /F1 10 Tf 100 200 Td (Scale) Tj ET',
      'BT /F1 10 Tf 200 200 Td (Fall) Tj ET',
      'BT /F1 10 Tf 320 200 Td (Date) Tj ET',
      'BT /F1 14 Tf 138 182 Td (1:1) Tj ET',
      'BT /F1 14 Tf 210 182 Td (1:50) Tj ET',
    ].join('\n');
    expect(await detectPdfPageScale(buildPdf([{ content, rotate }]), 1)).toMatchObject({ status: 'found', suggestion: 1, found: [1] });
  });

  it.each([[140, 198], [140, 166], [155, 182]])('a closer grade caption at %s,%s rules out a detached scale field', async (x, y) => {
    const content = [
      'BT /F1 10 Tf 100 200 Td (Scale) Tj ET',
      'BT /F1 10 Tf ' + x + ' ' + y + ' Td (FALL) Tj ET',
      'BT /F1 14 Tf 140 182 Td (1:50) Tj ET',
    ].join('\n');
    expect((await detectPdfPageScale(buildPdf([{ content }]), 1)).status).not.toBe('found');
  });

  it('does not pair distant fields just because they are consecutive in the stream', async () => {
    const pdf = buildPdf([{ content: 'BT /F1 10 Tf 20 60 Td (SCALE) Tj ET BT /F1 10 Tf 700 60 Td (1:50) Tj ET' }]);
    expect(await detectPdfPageScale(pdf, 1)).toMatchObject({ status: 'uncertain', suggestion: 1 });
  });

  it('does not pair a label with a ratio on another page', async () => {
    const pdf = buildPdf(['SCALE', '1:50'].map((s) => ({ content: 'BT /F1 10 Tf 40 60 Td (' + s + ') Tj ET' })));
    expect(await detectPdfPageScale(pdf, [1, 2])).toMatchObject({ status: 'uncertain', suggestion: 1 });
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
