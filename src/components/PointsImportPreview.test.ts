import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseAsciiPoints } from '../libs/export/asciiPoints';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from '../libs/core/i18n';
import { UiLanguageProvider } from './UiLanguageContext';
import * as preview from './PointsImportPreview';

// billede-placering-01: the IMPORTPOINTS dialog shows the first points read and the delimiter found, so wrong
// columns are seen before Import, and explains a file without readable points instead of an empty list.
const api = preview as unknown as {
  PointsImportPreview: React.FC<{ parsed: ReturnType<typeof parseAsciiPoints>; chosen?: boolean }>;
  pointsDelimiterOption: (choice: string, other: string) => string;
};
const OTHER = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(() => Promise.all(OTHER.map((l) => loadAppLanguage(l))));

const render = (text: string, lang: AppLanguage = 'en', delimiter = 'auto') =>
  renderToStaticMarkup(
    React.createElement(UiLanguageProvider, {
      lang,
      children: React.createElement(api.PointsImportPreview, { parsed: parseAsciiPoints(text, { delimiter }) }),
    }),
  );
const rows = (html: string) => [...html.matchAll(/<tr data-point-row="[^"]*">(.*?)<\/tr>/g)].map((m) =>
  [...m[1].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((c) => c[1]));

describe('IMPORTPOINTS preview', () => {
  it('gives a way out for a limit instead of advising a different delimiter', () => {
    const result = parseAsciiPoints('1,2');
    for (const limit of ['rows', 'chars'] as const) {
      const html = renderToStaticMarkup(React.createElement(preview.PointsImportPreview, {
        parsed: { ...result, points: [], limit },
      }));
      expect(html).toContain('Split it into smaller files');
      expect(html).not.toContain('Choose the delimiter');
    }
    const html = renderToStaticMarkup(React.createElement(preview.PointsImportPreview, {
      parsed: result, tooManyLabels: true,
    }));
    expect(html).toContain('Choose points without labels');
  });

  it('shows the first five points with number, X, Y and Z and the delimiter found', () => {
    const text = 'ID|X|Y|Z\n' + Array.from({ length: 7 }, (_, i) => `P${i + 1}|${i * 10}|${i * 5}.5|${100 + i}`).join('\n');
    const html = render(text);
    expect(html).toContain('Delimiter found: Pipe ( | )');
    expect(html).toContain('Points read: 7');
    expect(rows(html)).toEqual([
      ['P1', '0', '0.5', '100'],
      ['P2', '10', '5.5', '101'],
      ['P3', '20', '10.5', '102'],
      ['P4', '30', '15.5', '103'],
      ['P5', '40', '20.5', '104'],
    ]);
  });

  it('numbers points without an id and leaves Z empty when the file has none', () => {
    expect(rows(render('1.25;2\n3;4'))).toEqual([['1', '1.25', '2', ''], ['2', '3', '4', '']]);
    expect(render('1.25;2\n3;4')).toContain('Delimiter found: Semicolon ( ; )');
  });

  it('names a chosen delimiter as chosen', () => {
    expect(renderToStaticMarkup(React.createElement(api.PointsImportPreview, { parsed: parseAsciiPoints('10/20', { delimiter: '/' }), chosen: true }))).toContain('Delimiter used: Slash ( / )');
  });

  it('explains a file without readable points instead of showing an empty list', () => {
    const html = render('name,colour\nfoo,bar');
    expect(rows(html)).toEqual([]);
    expect(html).toContain('No points could be read');
    expect(html).not.toContain('<table');
  });

  it('is translated', () => {
    for (const lang of OTHER) {
      const html = render('ID|X|Y|Z\nP1|1|2|3', lang);
      expect(html, lang).not.toContain('Delimiter found');
      expect(render('x', lang), lang).not.toContain('No points could be read');
    }
    expect(render('ID|X|Y|Z\nP1|1|2|3', 'da')).toContain('Fundet separator: Lodret streg ( | )');
  });

  it('maps the delimiter choice, with Other using the typed character', () => {
    expect(api.pointsDelimiterOption('auto', '')).toBe('auto');
    expect(api.pointsDelimiterOption('|', '')).toBe('|');
    expect(api.pointsDelimiterOption('other', '/')).toBe('/');
    expect(api.pointsDelimiterOption('other', '')).toBe('auto');
  });
});
