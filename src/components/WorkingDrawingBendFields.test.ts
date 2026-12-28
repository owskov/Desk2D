import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { loadAppLanguage, trUi, type AppLanguage } from '@core/i18n';
import { parseDxf } from '../libs/dxf';
import { WorkingDrawingDialog } from './WorkingDrawingDialog';
import { UiLanguageProvider } from './UiLanguageContext';

const part = (...bends: number[][]) => parseDxf([0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES',
  0, 'LWPOLYLINE', 8, '0', 90, 4, 70, 1, 10, 0, 20, 0, 10, 160, 20, 0, 10, 160, 20, 80, 10, 0, 20, 80,
  ...bends.flatMap(([x1, y1, x2, y2]) => [0, 'LINE', 8, 'BEND', 10, x1, 20, y1, 11, x2, 21, y2]),
  0, 'ENDSEC', 0, 'EOF', ''].join('\n'));
const decode = (html: string) => html.replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');
const render = (doc: ReturnType<typeof part>, lang: AppLanguage = 'en') => decode(renderToStaticMarkup(createElement(UiLanguageProvider, {
  lang, children: createElement(WorkingDrawingDialog, {
    doc, otherDocs: [], selectedIds: new Set<string>(), onClose: () => {}, onLog: () => {}, onCommitDoc: () => {},
  }),
})));

describe('Working drawing bend fields', () => {
  it('offers direction, angle and inside radius for each bend line, empty by default', () => {
    const html = render(part([0, 30, 160, 30], [120, 0, 120, 80]));
    expect(html).toContain('Bend lines (2)');
    expect(html.match(/class="sheet-bend"/g)).toHaveLength(2);
    expect(html).toContain('B1 · Length 160 mm');
    expect(html).toContain('B2 · Length 80 mm');
    expect(html.match(/<option value="up">Bend up<\/option>/g)).toHaveLength(2);
    expect(html).toContain('Inside radius (mm)');
    expect(html).toContain('Angle (°)');
    expect(html).toContain('Bend direction, angle or inside radius not entered.');
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Create sheet/);
  });

  it('shows no bend fields for a part without bend lines and translates them in Danish', async () => {
    expect(render(part())).not.toContain('sheet-bend');
    await loadAppLanguage('da');
    const html = render(part([0, 30, 160, 30]), 'da');
    expect(html).toContain(trUi('Bend lines', 'da') + ' (1)');
    expect(html).toContain(trUi('Bend down', 'da'));
    expect(html).toContain(trUi('Enter direction, angle and inside radius for each bend. Empty values print as ? on the sheet. Nothing is guessed.', 'da'));
  });
});
