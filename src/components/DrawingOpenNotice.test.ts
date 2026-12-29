import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { drawingFailure, technicalDetail, type Failure } from './DrawingOpenNotice';
import { FileOpenNotice } from './UnsupportedFileNotice';
import type { AppLanguage } from '../libs/core/i18n';
import { buildErrorReportDescription, getDiagnosticErrors, recordDiagnosticError, subscribeDiagnosticErrors } from '../libs/core/diagnostics';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage } from '../libs/core/i18n';
import { deserializeProject } from '../libs/export/projectIO';
import { deserializeTemplate } from '../libs/export/templateIO';
import { VECTOR_COUNT_ERROR, VECTOR_SIZE_ERROR } from '../libs/export/vectorImportLimits';

// Damaged drawings are shown on the one file card (bank-f-047), together with any refused files.
const card = (failures: Failure[], lang: AppLanguage) =>
  renderToStaticMarkup(createElement(FileOpenNotice, { refused: [], failures, lang, report: vi.fn(), close: vi.fn(), openAnother: vi.fn() }));

describe('drawing open guidance', () => {
  it('gives a way past PDF and Illustrator limits without suggesting the file is damaged', () => {
    const failures = [drawingFailure('sheet.pdf', new Error(VECTOR_SIZE_ERROR)), drawingFailure('cut.ai', new Error(VECTOR_COUNT_ERROR))];
    expect(card(failures, 'en')).toContain('250 MiB. Split');
    expect(card(failures, 'en')).toContain('500000 objects. Export fewer layers');
    expect(card(failures, 'en')).not.toContain('complete copy');
    expect(card(failures, 'da')).toContain('Eksportér færre lag');
    expect(technicalDetail(failures[0], 'da')).toBe('PDF · Filen er for stor');
    expect(technicalDetail(failures[1], 'da')).toBe('AI · For mange objekter');
    expect(drawingFailure('cut.ai', new Error(VECTOR_COUNT_ERROR + ' private')).reason).toBe('read');
  });

  it.each(['part.F2D', 'sheet.dwt', 'sheet.F2DT', 'notes.json'])('explains a rejected %s in both languages', name => {
    const template = /dwt|f2dt/i.test(name);
    const read = template ? deserializeTemplate : deserializeProject;
    const error = vi.fn(() => read(name.endsWith('json') ? '{"notes":[]}' : '{"document":'));
    expect(error).toThrow();
    const failure = drawingFailure(name, error.mock.results[0].value);
    expect(failure.reason).toBe(name.endsWith('json') ? 'structure' : 'json');
    for (const da of [false, true]) {
      const html = card([failure], da ? 'da' : 'en');
      expect(html).toContain(name);
      expect(html).toContain(template ? 'F2DT / DWT' : 'F2D / JSON');
      expect(html).toContain(da ? 'komplet kopi' : 'complete copy');
      expect(html).not.toContain(da ? 'åbne faner' : 'open tabs');
    }
  });

  it('lists each rejected file and keeps parser input out of diagnostics and automatic prompts', () => {
    const failures = [drawingFailure('one.f2d', new SyntaxError('private fragment')), drawingFailure('two.dwt', new Error('private fragment'))];
    const html = card(failures, 'en');
    expect(html).not.toContain('private');
    expect(html).toContain('one.f2d');
    expect(html).toContain('two.dwt');
    const listener = vi.fn();
    const unsubscribe = subscribeDiagnosticErrors(listener);
    try {
      for (const f of failures) {
        expect(technicalDetail(f, 'da')).not.toContain('private');
        recordDiagnosticError('import', technicalDetail(f, 'en'), undefined, { handled: true });
        expect(getDiagnosticErrors().at(-1)?.message).not.toContain('private');
      }
      expect(listener).not.toHaveBeenCalled();
      recordDiagnosticError('import', 'Other error');
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      unsubscribe();
    }
  });
});

describe('#252 damaged drawing notice in every UI language', () => {
  const others = SUPPORTED_APP_LANGUAGES.filter(l => l !== 'en' && l !== 'da');
  beforeAll(async () => { await Promise.all(others.map(l => loadAppLanguage(l))); });
  const failure = drawingFailure('Plate-copy.f2d', new SyntaxError('x'));

  it('says what went wrong and what to do in English and Danish', () => {
    const text = (lang: 'en' | 'da') => card([failure], lang);
    expect(text('en')).toContain('The file may be incomplete. Try again with a complete copy of the original.');
    expect(text('en')).toContain('Report this problem…');
    expect(text('da')).toContain('Filen kan være ufuldstændig. Prøv igen med en komplet kopi af originalen.');
    expect(text('da')).toContain('Rapportér problemet…');
    expect(technicalDetail(failure, 'en')).toBe('F2D / JSON · Invalid or incomplete JSON');
    expect(buildErrorReportDescription({ source: 'import', message: 'F2D / JSON · Invalid or incomplete JSON' }, 'en'))
      .toBe('An error occurred while opening/importing a file: F2D / JSON · Invalid or incomplete JSON\n\nWhat I was doing: ');
  });

  it.each(others)('shows the notice, its details and the error-report text in %s', lang => {
    const two = [failure, drawingFailure('sheet.dwt', new Error('x'))];
    for (const failures of [[failure], two]) {
      const html = card(failures, lang);
      for (const english of ['Could not open', 'may be incomplete', 'complete copy', 'Report this problem', 'Open another file', '>Close<'])
        expect(html, english).not.toContain(english);
      expect(html).toContain('Plate-copy.f2d');
    }
    expect(technicalDetail(failure, lang)).not.toContain('Invalid or incomplete JSON');
    const prefill = buildErrorReportDescription({ source: 'import', message: technicalDetail(failure, lang) }, lang);
    expect(prefill).not.toMatch(/An error occurred|What I was doing/);
    expect(prefill).toContain('F2D / JSON');
  });
});
