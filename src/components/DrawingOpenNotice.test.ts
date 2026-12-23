import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { DrawingOpenNotice, drawingFailure, technicalDetail } from './DrawingOpenNotice';
import { buildErrorReportDescription, getDiagnosticErrors, recordDiagnosticError, subscribeDiagnosticErrors } from '../libs/core/diagnostics';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage } from '../libs/core/i18n';
import { deserializeProject } from '../libs/export/projectIO';
import { deserializeTemplate } from '../libs/export/templateIO';

describe('drawing open guidance', () => {
  it.each(['part.F2D', 'sheet.dwt', 'sheet.F2DT', 'notes.json'])('explains a rejected %s in both languages', name => {
    const template = /dwt|f2dt/i.test(name);
    const read = template ? deserializeTemplate : deserializeProject;
    const error = vi.fn(() => read(name.endsWith('json') ? '{"notes":[]}' : '{"document":'));
    expect(error).toThrow();
    const failure = drawingFailure(name, error.mock.results[0].value);
    expect(failure.reason).toBe(name.endsWith('json') ? 'structure' : 'json');
    for (const da of [false, true]) {
      const html = renderToStaticMarkup(createElement(DrawingOpenNotice, { failures: [failure], lang: da ? 'da' : 'en', report: vi.fn(), close: vi.fn() }));
      expect(html).toContain(name);
      expect(html).toContain(template ? '.f2dt' : '.f2d');
      expect(html).toContain(da ? 'komplet kopi' : 'complete copy');
      expect(html).toContain(da ? 'åbne faner' : 'open tabs');
    }
  });

  it('lists each rejected file and keeps parser input out of diagnostics and automatic prompts', () => {
    const failures = [drawingFailure('one.f2d', new SyntaxError('private fragment')), drawingFailure('two.dwt', new Error('private fragment'))];
    const html = renderToStaticMarkup(createElement(DrawingOpenNotice, { failures, lang: 'en', report: vi.fn(), close: vi.fn() }));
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

  it('keeps the English and Danish wording unchanged', () => {
    const text = (lang: 'en' | 'da') => renderToStaticMarkup(createElement(DrawingOpenNotice, { failures: [failure], lang, report: vi.fn(), close: vi.fn() }));
    expect(text('en')).toContain('The file may be incomplete. Check that you selected a Desk2D drawing (.f2d). Try again with a complete copy of the original. You can keep working in your open tabs.');
    expect(text('en')).toContain('Review error report…');
    expect(text('da')).toContain('Filen kan være ufuldstændig. Tjek, at du har valgt en Desk2D-tegning (.f2d). Prøv igen med en komplet kopi af originalen. Du kan fortsætte i dine åbne faner.');
    expect(text('da')).toContain('Gennemse fejlrapport…');
    expect(technicalDetail(failure, 'en')).toBe('F2D / JSON · Invalid or incomplete JSON');
    expect(buildErrorReportDescription({ source: 'import', message: 'F2D / JSON · Invalid or incomplete JSON' }, 'en'))
      .toBe('An error occurred while opening/importing a file: F2D / JSON · Invalid or incomplete JSON\n\nWhat I was doing: ');
  });

  it.each(others)('shows the notice, its details and the error-report text in %s', lang => {
    const two = [failure, drawingFailure('sheet.dwt', new Error('x'))];
    for (const failures of [[failure], two]) {
      const html = renderToStaticMarkup(createElement(DrawingOpenNotice, { failures, lang, report: vi.fn(), close: vi.fn() }));
      for (const english of ['Could not open', 'may be incomplete', 'Check that you selected', 'complete copy', 'Technical details', 'Review error report', 'Dismiss'])
        expect(html, english).not.toContain(english);
      expect(html).toContain('Plate-copy.f2d');
    }
    expect(technicalDetail(failure, lang)).not.toContain('Invalid or incomplete JSON');
    const prefill = buildErrorReportDescription({ source: 'import', message: technicalDetail(failure, lang) }, lang);
    expect(prefill).not.toMatch(/An error occurred|What I was doing/);
    expect(prefill).toContain('F2D / JSON');
  });
});
