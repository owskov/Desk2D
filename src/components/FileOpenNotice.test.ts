import { beforeAll, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { FileOpenNotice, closedOpenNoticeText, type UnsupportedOpen } from './UnsupportedFileNotice';
import { drawingFailure, type Failure } from './DrawingOpenNotice';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from '../libs/core/i18n';

// bank-f-047-01 (User Test bank-f-040-01 R3): one card for every file that did not open, with the same
// actions in the same order every time and nothing that changes without saying so.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(async () => { await Promise.all(OTHER_LANGS.map(l => loadAppLanguage(l))); });

const plate = drawingFailure('Plate-copy.f2d', new SyntaxError('private fragment'));
const step: UnsupportedOpen = { name: 'housing.step', zip: false };
const plot: UnsupportedOpen = { name: 'plot.plt', zip: false };
const html = (refused: UnsupportedOpen[], failures: Failure[], lang: AppLanguage = 'en') =>
  renderToStaticMarkup(createElement(FileOpenNotice, {
    refused, failures, lang, close: () => {}, openAnother: () => {}, report: () => {},
  }));
const text = (markup: string) => markup.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#x27;/g, "'");
const buttons = (markup: string) => [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(m => text(m[1]));
const actions = (markup: string) => buttons(/sw-update-banner__actions">(.*)$/.exec(markup)?.[1] ?? '');

describe('bank-f-047 S3: the same actions in the same order for every case', () => {
  const ORDER = ['Open another file…', 'Report this problem…', 'Close'];
  const cases: [string, UnsupportedOpen[], Failure[]][] = [
    ['one damaged drawing', [], [plate]],
    ['one refused file', [step], []],
    ['several refused files', [step, plot], []],
    ['refused and damaged together', [step, plot], [plate]],
    ['two damaged drawings', [], [plate, drawingFailure('sheet.dwt', new Error('x'))]],
  ];
  it.each(cases)('%s: Open another file… first, Close last, nothing out of order', (_, refused, failures) => {
    const got = actions(html(refused, failures));
    expect(got[0]).toBe('Open another file…');
    expect(got.at(-1)).toBe('Close');
    expect(got).toEqual(ORDER.filter(label => got.includes(label)));
    // Reporting is only offered for a damaged drawing: a file type Desk2D does not read is not a malfunction.
    expect(got.includes('Report this problem…')).toBe(failures.length > 0);
  });

  it('shows the technical detail on the line itself, so no extra toggle is needed', () => {
    const markup = html([step], [plate]);
    expect(text(markup)).toContain('(F2D / JSON · Invalid or incomplete JSON)');
    expect(text(markup)).not.toContain('Technical details');
    expect(text(markup)).not.toContain('private fragment');
    expect(text(html([], [plate]))).toContain('(F2D / JSON · Invalid or incomplete JSON)');
  });

  it('drops the extra sentences from the single damaged-drawing card', () => {
    const plain = text(html([], [plate]));
    expect(plain).toContain('Could not open “Plate-copy.f2d”');
    expect(plain).toContain('The file may be incomplete. Try again with a complete copy of the original.');
    expect(plain).not.toContain('You can keep working in your open tabs');
    expect(plain).not.toContain('Review error report');
  });
});

describe('bank-f-047 N5: one title for one file, whatever went wrong', () => {
  it.each(['en', 'da', 'de'] as const)('%s uses the same title and quotes for a refused and a damaged file', lang => {
    const title = (markup: string) => /<strong>(.*?)<\/strong>/.exec(markup)?.[1] ?? '';
    const refused = text(title(html([step], [], lang))).replace('housing.step', 'X');
    const damaged = text(title(html([], [plate], lang))).replace('Plate-copy.f2d', 'X');
    expect(refused).toBe(damaged);
  });
});

describe('bank-f-047 S5: the close button says close', () => {
  it('uses the plain Close word in every language (French “Fermer”, not “Ignorer”)', () => {
    expect(actions(html([step], [], 'fr')).at(-1)).toBe('Fermer');
    expect(actions(html([step], [], 'da')).at(-1)).toBe('Luk');
    for (const lang of OTHER_LANGS) expect(actions(html([step], [plate], lang)).at(-1), lang).not.toBe('Close');
  });
});

describe('bank-f-047 S1/S2/N3: closing the card on a new open is said, not silent', () => {
  it('names the single file and points to the command history', () => {
    expect(closedOpenNoticeText(['Plate-copy.f2d'], 'en'))
      .toBe('You opened more files, so the notice about “Plate-copy.f2d” was closed. It is still listed in the command history.');
    expect(closedOpenNoticeText(['a.step', 'b.plt', 'c.f2d'], 'en'))
      .toBe('You opened more files, so the notice about 3 files that did not open was closed. They are still listed in the command history.');
  });

  it.each(OTHER_LANGS)('is translated in %s', lang => {
    for (const names of [['Plate-copy.f2d'], ['a.step', 'b.plt']]) {
      const said = closedOpenNoticeText(names, lang);
      expect(said, lang).not.toMatch(/Closed the notice|You opened more files|command history/);
      expect(said).toContain(names.length === 1 ? 'Plate-copy.f2d' : '2');
    }
  });

  it.each(OTHER_LANGS)('has the card texts in %s', lang => {
    const plain = text(html([step, plot], [plate], lang)) + text(html([], [plate], lang));
    for (const english of ['Report this problem', 'Could not open', 'Open another file', 'Close'])
      expect(plain, `${lang}: ${english}`).not.toContain(english);
  });
});
