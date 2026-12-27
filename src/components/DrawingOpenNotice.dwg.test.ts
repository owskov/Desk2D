import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { drawingFailure, failureReason, failureToReport, technicalDetail, type Failure } from './DrawingOpenNotice';
import { parseExternalCadFileForNesting } from './nestingFileLoader';
import { FileOpenNotice } from './UnsupportedFileNotice';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from '../libs/core/i18n';
import { parseDwg } from '../libs/dwg';
import { parseDxfBytesAsync } from '@dxf/parser';
import { looksLikeDxf } from '../libs/core/drawingSniff';

// node:fs without Node typings in the app's tsconfig (as in v5GapFeatures.test.ts).
const fsName = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string) => Uint8Array };

// gns-importfejl-01 / finde-fejl K1: an empty, cut-off or misnamed DWG (or DXF) used to give only an anonymous
// "Send an error report?" banner. Now it is a line on the file card with its name and a reason, in every language.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(async () => { await Promise.all(OTHER_LANGS.map(l => loadAppLanguage(l))); });

const dwg = readFileSync('test-lab/corpus/public/dwg/r2000-ac1015-example.dwg');
const ascii = (s: string) => new TextEncoder().encode(s);
const thrown = async (read: () => Promise<unknown>) => {
  try { await read(); } catch (e) { return e; }
  throw new Error('expected the reader to reject the file');
};
// The real reader's error for each synthetic file, classified as the app does (name, size, first bytes).
const failureOf = async (name: string, bytes: Uint8Array) => {
  const read = /\.dxf$/i.test(name) || looksLikeDxf(bytes)
    ? () => parseDxfBytesAsync(bytes, name, {})
    : () => parseDwg(bytes, name);
  return drawingFailure(name, await thrown(read), bytes.length, bytes.length > 0 && looksLikeDxf(bytes));
};

const CASES: [string, Uint8Array, Failure['reason'], string][] = [
  ['tom.dwg', new Uint8Array(), 'empty', 'DWG · Empty file'],
  ['header-only.dwg', dwg.subarray(0, 20), 'damaged', 'DWG · Damaged or incomplete file'],
  ['afkortet.dwg', dwg.subarray(0, 1500), 'damaged', 'DWG · Damaged or incomplete file'],
  ['halv.dwg', dwg.subarray(0, dwg.length >> 1), 'damaged', 'DWG · Damaged or incomplete file'],
  ['noter.dwg', ascii('bracket 120 x 60'), 'structure', 'DWG · Invalid file structure'],
  ['rapport.dwg', ascii('%PDF-1.7\n%âãÏÓ\n1 0 obj\n'), 'structure', 'DWG · Invalid file structure'],
  ['afkortet-dxf.dwg', ascii('  0\r\nSECTION\r\n  2\r\nENTITIES\r\n  0\r\nLINE\r\n  8\r\n0\r\n 10\r\n0'), 'damaged', 'DWG · Damaged or incomplete file'],
  ['tom.dxf', new Uint8Array(), 'empty', 'DXF · Empty file'],
  ['mellemrum.dxf', ascii('   \r\n'), 'empty', 'DXF · Empty file'],
  ['afkortet.dxf', ascii('  0\r\nSECTION\r\n  2\r\nENTITIES\r\n  0\r\nLINE\r\n  8\r\n0\r\n 10\r\n0'), 'damaged', 'DXF · Damaged or incomplete file'],
  ['noter.dxf', ascii('bracket 120 x 60'), 'structure', 'DXF · Invalid file structure'],
];

describe('K1: a DWG or DXF that does not open is named with a reason', () => {
  it.each(['AC1015 truncated drawing', 'unknown signature'])('gives the same remedy for Open and batch import: %s', async data => {
    const file = new File([data], 'plate.dwg');
    const failure = await failureOf(file.name, ascii(data));
    const message = 'Filen er ikke en læsbar tegning. Gem den igen som DWG eller DXF i det program, den kom fra.';
    const html = renderToStaticMarkup(createElement(FileOpenNotice, {
      refused: [], failures: [failure], lang: 'da', close: vi.fn(), openAnother: vi.fn(), report: vi.fn(),
    }));
    expect(html).toContain(message);
    for (const keepUnsupportedUnitDeclaration of [true, false]) {
      const result = await parseExternalCadFileForNesting(file, 'mm', { keepUnsupportedUnitDeclaration, lang: 'da' });
      expect(result).toMatchObject({ ok: false, fileName: file.name, error: message });
    }
  });

  it.each(CASES)('%s', async (name, bytes, reason, detail) => {
    const failure = await failureOf(name, bytes);
    expect(failure.reason).toBe(reason);
    expect(technicalDetail(failure, 'en')).toBe(detail);
    const html = renderToStaticMarkup(createElement(FileOpenNotice, {
      refused: [], failures: [failure], lang: 'en', close: vi.fn(), openAnother: vi.fn(), report: vi.fn(),
    }));
    expect(html).toContain(`Could not open “${name}”`);
    expect(html).toContain(failureReason(failure, 'en'));
    // The report is still offered, but never alone.
    expect(html).toContain('Report this problem…');
    expect(html).toContain('Open another file…');
    // No parser text from the file (signature bytes, LibreDWG codes) reaches the card.
    expect(html).not.toMatch(/LibreDWG|signature|AC1015|SECTION|bracket/);
  });

  it('lists every failed file of one open on the one card', async () => {
    const failures = await Promise.all(CASES.slice(0, 3).map(([name, bytes]) => failureOf(name, bytes)));
    const html = renderToStaticMarkup(createElement(FileOpenNotice, {
      refused: [], failures, lang: 'en', close: vi.fn(), openAnother: vi.fn(), report: vi.fn(),
    }));
    expect(html).toContain('Could not open 3 files');
    for (const [name] of CASES.slice(0, 3)) expect(html).toContain(name);
    expect(html).toContain('The file is empty.');
    expect(html).toContain('The file is not a readable drawing. Save it again as DWG or DXF in the program that created it.');
  });

  it.each(OTHER_LANGS)('says it in %s', async lang => {
    for (const [name, bytes] of [CASES[0], CASES[2], CASES[4]]) {
      const failure = await failureOf(name, bytes);
      const html = renderToStaticMarkup(createElement(FileOpenNotice, {
        refused: [], failures: [failure], lang, close: vi.fn(), openAnother: vi.fn(), report: vi.fn(),
      }));
      expect(html).toContain(name);
      const reason = failureReason(failure, lang);
      expect(reason, `${lang} ${failure.reason}`).not.toBe(failureReason(failure, 'en'));
      expect(html).toContain(reason.replace(/"/g, '&quot;').replace(/'/g, '&#x27;'));
      expect(technicalDetail(failure, lang), lang).not.toBe(technicalDetail(failure, 'en'));
      for (const english of ['The file is empty', 'may be incomplete', 'expected format', 'Empty file', 'Damaged or incomplete'])
        expect(html, `${lang}: ${english}`).not.toContain(english);
    }
  });

  it('keeps the earlier categories for Desk2D drawings', () => {
    expect(drawingFailure('a.f2d', new SyntaxError('x'), 20).reason).toBe('json');
    expect(drawingFailure('a.f2d', new SyntaxError('x'), 0).reason).toBe('empty');
    expect(drawingFailure('a.f2d', new Error('Unsupported Free2dCad (.f2d) schemaVersion: 9.')).reason).toBe('version');
    expect(technicalDetail(drawingFailure('a.dwt', new Error('Failed to decode DWG binary data (detected header "AC1015").')), 'en'))
      .toBe('F2DT / DWT · Damaged or incomplete file');
    expect(technicalDetail(drawingFailure('logo.svg', new Error('boom')), 'en')).toBe('SVG · File read error');
  });
});

describe('User Test R1 bug 2: the error report attaches a file that shows the problem', () => {
  const sizes: Record<string, number> = { 'Snit-A.dwg': 1500, 'Noter.dwg': 34, 'Tom.dxf': 0, 'Plade-tom.f2d': 0 };
  const of = (...names: string[]) => names.map(n => drawingFailure(n, new Error('x'), sizes[n]));
  const pick = (failures: Failure[]) => failureToReport(failures, name => ({ size: sizes[name] }))?.name;
  it('skips empty files that were opened after it', () => {
    expect(pick(of('Snit-A.dwg', 'Noter.dwg', 'Tom.dxf', 'Plade-tom.f2d'))).toBe('Noter.dwg');
    expect(pick(of('Noter.dwg', 'Snit-A.dwg', 'Tom.dxf'))).toBe('Snit-A.dwg');
  });
  it('takes the latest failure when every file is empty or not kept', () => {
    expect(pick(of('Tom.dxf', 'Plade-tom.f2d'))).toBe('Plade-tom.f2d');
    expect(failureToReport(of('Snit-A.dwg', 'Noter.dwg'), () => null)?.name).toBe('Noter.dwg');
    expect(failureToReport([], () => null)).toBeUndefined();
  });
});
