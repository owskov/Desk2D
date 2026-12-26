import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps } from '@core/index';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';
import { TraceDialog } from './CompareDataDialogs';
import { UiLanguageProvider } from './UiLanguageContext';

it('localizes the trace controls and keeps reviewer and layer names', async () => {
  const doc = createBlankDocument();
  const mark = { ...makeBaseProps(doc), type: 'line' as const, id: createId(), p1: { x: 1, y: 1 }, p2: { x: 5, y: 2 } };
  doc.traces = [
    { id: 'a', name: 'Layer A', visible: true, author: 'Bo', createdAt: '', entities: [mark] },
    { id: 'b', name: 'Layer B', visible: false, author: 'Reviewer', createdAt: '', entities: [] },
  ];
  doc.activeTraceId = 'a';
  for (const lang of SUPPORTED_APP_LANGUAGES.filter(code => code !== 'en')) {
    await loadAppLanguage(lang);
    const html = renderToStaticMarkup(createElement(UiLanguageProvider, {
      lang, children: createElement(TraceDialog, { doc, onClose() {}, onLog() {}, onCommitDoc() {} }),
    }));
    expect(html, lang).toContain('Layer A');
    expect(html, lang).toContain('Bo');
    expect(html, lang).not.toMatch(/DRAWING NOW|Draw On|Delete review trace|Shown<|Hidden<|Name \(e.g.|1 comment by |Show this comment layer|Stop drawing into/);
  }
});
