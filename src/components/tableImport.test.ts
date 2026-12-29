import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';
import { parseDxfBytesAsync, parseDxfWithStats } from '@dxf/parser';
import { dwgDatabaseToCadDocument } from '@dwg/reader';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { drawingFailure, failureReason, technicalDetail } from './DrawingOpenNotice';
import { FileOpenNotice } from './UnsupportedFileNotice';

// Synthetic ACAD_TABLE followed by unrelated geometry. The first 92 is a proxy byte count.
function table(rows: number, cols: number) {
  return ['0', 'ACAD_TABLE', '100', 'AcDbEntity', '8', '0', '92', '501',
    '100', 'AcDbBlockReference', '10', '0', '20', '0', '100', 'AcDbTable', '91', rows, '92', cols,
    ...Array.from({ length: rows * cols }, (_, i) => '171\n1\n1\nV' + (i + 1))].join('\n');
}
function dxf(body: string) {
  return ['0', 'SECTION', '2', 'ENTITIES', body, '0', 'LINE', '10', '3', '20', '4', '11', '5', '21', '6',
    '0', 'ENDSEC', '0', 'EOF', ''].join('\n');
}
function dwg(rows: number, cols: number) {
  const entities = [
    { type: 'ACAD_TABLE', layer: '0', startPoint: { x: 0, y: 0 }, rowCount: rows, columnCount: cols,
      cells: Array.from({ length: rows * cols }, (_, i) => ({ text: 'V' + (i + 1) })) },
    { type: 'LINE', layer: '0', startPoint: { x: 3, y: 4 }, endPoint: { x: 5, y: 6 } },
  ];
  return dwgDatabaseToCadDocument({
    header: {}, tables: { LAYER: { entries: [] }, BLOCK_RECORD: { entries: [] } }, entities,
  } as never, 'table.dwg').doc;
}

describe('opening a drawing with a table', () => {
  beforeAll(async () => { await Promise.all(SUPPORTED_APP_LANGUAGES.map(lang => loadAppLanguage(lang))); });

  it.each([
    ['DXF', 2000, 1], ['DXF', 1, 500], ['DXF', 200, 500],
    ['DWG model', 5000, 1], ['DWG model', 1, 1000], ['DWG model', 100, 1000],
  ] as const)('reopens every value and the line at the %s limit %i × %i', (kind, rows, cols) => {
    const doc = kind === 'DXF' ? parseDxfWithStats(dxf(table(rows, cols))).doc : dwg(rows, cols);
    const [grid, line] = deserializeProject(serializeProject(doc)).entities;
    expect(grid).toMatchObject({ type: 'table', rows, cols });
    if (grid.type !== 'table') throw new Error('Missing table');
    expect(grid.cells.every((row, r) => row.length === cols && row.every((v, c) => v === 'V' + (r * cols + c + 1)))).toBe(true);
    expect(grid.cells).toHaveLength(rows);
    expect(line).toMatchObject({ type: 'line', p1: { x: 3, y: 4 }, p2: { x: 5, y: 6 } });
  });

  it.each([[2001, 1], [1, 501]])('never silently changes a DXF dimension to one (%i × %i)', async (rows, cols) => {
    const text = dxf(table(rows, cols));
    const bytes = new TextEncoder().encode(text);
    expect(() => parseDxfWithStats(text)).toThrow(/ACAD_TABLE/);
    await expect(parseDxfBytesAsync(bytes)).rejects.toThrow(/ACAD_TABLE/);
    expect(new TextDecoder().decode(bytes)).toBe(text);
  });

  it('rejects a table in a block before returning the rest of the DXF', () => {
    const block = ['0', 'SECTION', '2', 'BLOCKS', '0', 'BLOCK', '2', 'B', table(1, 501), '0', 'ENDBLK', '0', 'ENDSEC'];
    expect(() => parseDxfWithStats([...block, dxf('0\nINSERT\n2\nB')].join('\n'))).toThrow(/ACAD_TABLE/);
  });

  it.each([[1, 1001], [5001, 1]])('refuses DWG model tables F2D cannot reopen (%i × %i)', (rows, cols) => {
    expect(() => dwg(rows, cols)).toThrow(/ACAD_TABLE/);
  });

  it('keeps the existing DWG limit for tables represented by anonymous block geometry', () => {
    const block = { name: '*T1', entities: [
      { type: 'LINE', layer: '0', startPoint: { x: 3, y: 4 }, endPoint: { x: 5, y: 6 } },
    ] };
    const { doc } = dwgDatabaseToCadDocument({
      header: {}, tables: { LAYER: { entries: [] }, BLOCK_RECORD: { entries: [block] } },
      entities: [{ type: 'ACAD_TABLE', name: '*T1', rowCount: 1, columnCount: 2000, cells: [],
        layer: '0', startPoint: { x: 10, y: 20 } }],
    } as never, 'grid.dwg');
    expect(deserializeProject(serializeProject(doc)).entities).toMatchObject([
      { type: 'line', p1: { x: 13, y: 24 }, p2: { x: 15, y: 26 } },
    ]);
  });

  it('explains the refusal on the file card without exposing drawing contents', () => {
    for (const [file, read] of [
      ['grid.dxf', () => parseDxfWithStats(dxf(table(1, 501)))],
      ['many.dxf', () => parseDxfWithStats(dxf(table(200, 500) + '\n' + table(1, 1)))],
      ['grid.dwg', () => dwg(1, 1001)],
    ] as const) {
      let error: unknown;
      try { read(); } catch (e) { error = e; }
      expect(error).toBeInstanceOf(Error);
      const failure = drawingFailure(file, error);
      expect(technicalDetail(failure, 'en')).toContain('Table too large');
      const html = renderToStaticMarkup(createElement(FileOpenNotice, {
        failures: [failure], refused: [], lang: 'en', close() {}, openAnother() {}, report() {},
      }));
      expect(html).toContain(file);
      expect(html).toContain('separate drawings');
      expect(html).not.toMatch(/ACAD_TABLE|Try again with a complete copy/);
      for (const lang of SUPPORTED_APP_LANGUAGES.filter(lang => lang !== 'en')) {
        expect(failureReason(failure, lang)).not.toBe(failureReason(failure, 'en'));
        expect(technicalDetail(failure, lang)).not.toBe(technicalDetail(failure, 'en'));
      }
    }
  });
});
