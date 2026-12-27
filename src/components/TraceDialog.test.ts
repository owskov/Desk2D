import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps } from '@core/index';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trUi } from '@core/i18n';
import { TraceDialog } from './CompareDataDialogs';
import { UiLanguageProvider } from './UiLanguageContext';

it('localizes the trace controls and keeps reviewer and layer names', async () => {
  const doc = createBlankDocument();
  const mark = { ...makeBaseProps(doc), type: 'line' as const, id: createId(), p1: { x: 1, y: 1 }, p2: { x: 5, y: 2 } };
  doc.traces = [
    { id: 'a', name: 'Layer A', visible: true, author: 'Bo', createdAt: '', entities: [mark] },
    { id: 'b', name: 'Layer B', visible: false, author: 'Reviewer B', createdAt: '', entities: [] },
  ];
  doc.activeTraceId = 'a';
  for (const lang of SUPPORTED_APP_LANGUAGES.filter(code => code !== 'en')) {
    await loadAppLanguage(lang);
    const html = renderToStaticMarkup(createElement(UiLanguageProvider, {
      lang, children: createElement(TraceDialog, { doc, onClose() {}, onLog() {}, onCommitDoc() {} }),
    }));
    // The default author "Reviewer" is deliberately hidden. Use two named reviewers.
    const rows = html.split('class="layer-card trace-layer-row"').slice(1);
    expect(rows, lang).toHaveLength(2);
    const names = rows.map(row => row.split('</span>')[0]);
    expect(names[0], lang).toContain('<strong>Layer A</strong>');
    expect(names[0], lang).toContain(' · Bo · ' + trUi('Drawing now', lang));
    expect(names[1], lang).toContain('<strong>Layer B</strong>');
    expect(names[1], lang).toMatch(/ · Reviewer B$/);
    expect(rows[0], lang).toContain('>' + trUi('Exit Trace', lang) + '</button>');
    expect(rows[1], lang).toContain('>' + trUi('Draw On', lang) + '</button>');
    expect(html, lang).not.toMatch(/DRAWING NOW|Draw On|Delete review trace|Shown<|Hidden<|Name \(e.g.|1 comment by |Show this comment layer|Stop drawing into/);
  }
});
