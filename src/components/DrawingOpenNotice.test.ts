import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { DrawingOpenNotice, drawingFailure, technicalDetail } from './DrawingOpenNotice';
import { getDiagnosticErrors, recordDiagnosticError, subscribeDiagnosticErrors } from '../libs/core/diagnostics';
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
      const html = renderToStaticMarkup(createElement(DrawingOpenNotice, { failures: [failure], da, report: vi.fn(), close: vi.fn() }));
      expect(html).toContain(name);
      expect(html).toContain(template ? '.f2dt' : '.f2d');
      expect(html).toContain(da ? 'komplet kopi' : 'complete copy');
      expect(html).toContain(da ? 'åbne faner' : 'open tabs');
    }
  });

  it('lists each rejected file and keeps parser input out of diagnostics and automatic prompts', () => {
    const failures = [drawingFailure('one.f2d', new SyntaxError('private fragment')), drawingFailure('two.dwt', new Error('private fragment'))];
    const html = renderToStaticMarkup(createElement(DrawingOpenNotice, { failures, da: false, report: vi.fn(), close: vi.fn() }));
    expect(html).toContain('one.f2d');
    expect(html).toContain('two.dwt');
    const listener = vi.fn();
    const unsubscribe = subscribeDiagnosticErrors(listener);
    try {
      for (const f of failures) {
        expect(technicalDetail(f, true)).not.toContain('private');
        recordDiagnosticError('import', technicalDetail(f, false), undefined, { handled: true });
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
