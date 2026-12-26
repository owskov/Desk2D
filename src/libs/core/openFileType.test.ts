import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { FileOpenNotice, refusedFileHint, unsupportedOpenLog } from '../../components/UnsupportedFileNotice';
import { commandHistoryLine, drawingCounts } from './commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from './i18n';
import { classifyOpenFile, refusedFileKind, withOpenProblem } from './openFileType';
import { ALLOWED_USAGE_FRICTION_KEYS } from './usageAnalytics';

const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

describe('#252 opening a file type Desk2D cannot read', () => {
  it('keeps every type the open path reads, including damaged-project types, on the normal path', () => {
    for (const name of ['a.dwg', 'A.DXF', 'b.dwt', 'c.f2d', 'c.F2DT', 'legacy.json', 'd.pdf', 'e.ai', 'f.svg',
      'g.png', 'g.jpg', 'g.JPEG', 'g.webp', 'g.gif', 'g.bmp', 'my.drawing.f2d']) {
      expect(classifyOpenFile(name), name).toBe('supported');
    }
  });

  it('refuses ZIP archives (also Batch Export ZIPs) separately, and other unknown types', () => {
    expect(classifyOpenFile('Batch Export.zip')).toBe('zip');
    expect(classifyOpenFile('parts.ZIP')).toBe('zip');
    for (const name of ['part.step', 'part.stp', 'plot.plt', 'notes.txt', 'noextension', 'archive.dxf.zip', 'x.f2d.bak']) {
      expect(classifyOpenFile(name), name).toBe(name.endsWith('.zip') ? 'zip' : 'unsupported');
    }
  });

  it('refuses an IFC export from a plan generator up front (bank-f-025, one shared message with #252)', () => {
    expect(classifyOpenFile('House plan.IFC')).toBe('unsupported');
    expect(unsupportedOpenLog({ name: 'plan.ifc', zip: false }, 'en'))
      .toContain('Cannot open "plan.ifc": Desk2D does not support this file type.');
  });

  it('counts the refusal under its own ID-free friction key, not import_failed_other', () => {
    expect(ALLOWED_USAGE_FRICTION_KEYS.has('import_unsupported_type')).toBe(true);
  });

  it('explains the refusal in every UI language, with the ZIP hint and an Open path but no error report', () => {
    const card = (refused: { name: string; zip: boolean }[], lang: AppLanguage) => renderToStaticMarkup(createElement(FileOpenNotice, {
      refused, failures: [], lang, close: () => {}, openAnother: () => {}, report: () => {},
    }));
    const english = card([{ name: 'Batch Export.zip', zip: true }], 'en');
    expect(english).toContain('Could not open “Batch Export.zip”');
    expect(english).toContain('Unzip it first');
    expect(english).toContain('.dwg, .dxf, .dwt, .f2d');
    expect(english).toContain('Open another file…');
    expect(english).not.toMatch(/report/i);

    for (const lang of OTHER_LANGS) {
      const zip = card([{ name: 'Batch Export.zip', zip: true }], lang);
      const step = card([{ name: 'part.step', zip: false }, { name: 'plot.plt', zip: false }], lang);
      for (const html of [zip, step]) {
        expect(html, lang).not.toContain('Could not open');
        expect(html, lang).not.toContain('Supported file types');
        expect(html, lang).not.toContain('Open another file');
        expect(html, lang).toContain('.dwg, .dxf, .dwt, .f2d');
      }
      expect(zip, lang).toContain('data-testid="unsupported-file-zip"');
      expect(zip, lang).not.toContain('Unzip it first');
      expect(step, lang).not.toContain('data-testid="unsupported-file-zip"');
      expect(step, lang).toContain('plot.plt');

      const log = unsupportedOpenLog({ name: 'Batch Export.zip', zip: true }, lang);
      expect(log, lang).toContain('Batch Export.zip');
      expect(log, lang).not.toMatch(/Cannot open|Unzip it first|Supported file types/);
    }
  });
});

describe('#252 history line after a drawing opens', () => {
  const plain = `Opened "Bracket.dxf" (${drawingCounts(2, 1)}).`;
  const one = `Opened "a (1).dxf" (${drawingCounts(1, 1)}).`;
  const details = `Opened "Plan.dwg" (${drawingCounts(9, 2)}) [AC1015].`;

  it('keeps English and Danish exactly as before', () => {
    expect(commandHistoryLine(plain, 'en')).toBe('Opened "Bracket.dxf" (2 entities, 1 layer).');
    expect(commandHistoryLine(plain, 'da')).toBe('Åbnede "Bracket.dxf" (2 objekter, 1 lag i filen).');
  });

  it('is translated in every other UI language with the file name and counts kept', () => {
    expect(commandHistoryLine(plain, 'de')).toBe('"Bracket.dxf" geöffnet (Objekte: 2, Layer: 1).');
    for (const lang of OTHER_LANGS.filter((l) => l !== 'da')) {
      for (const line of [plain, one, details]) {
        const out = commandHistoryLine(line, lang);
        expect(out, `${lang}: ${line}`).not.toMatch(/Opened|entit|\d layers?\b/);
        expect(out, lang).toMatch(/"(Bracket\.dxf|a \(1\)\.dxf|Plan\.dwg)"/);
      }
      expect(commandHistoryLine(details, lang), lang).toContain('[AC1015]');
      expect(commandHistoryLine(plain, lang), lang).toMatch(/2[^0-9]+1|1[^0-9]+2/);
    }
  });
});

describe('F-040 one compact notice with a next step for every refused file', () => {
  const html = (props: Partial<Parameters<typeof FileOpenNotice>[0]>, lang: AppLanguage = 'en') =>
    renderToStaticMarkup(createElement(FileOpenNotice, {
      refused: [], failures: [], lang, close: () => {}, openAnother: () => {}, report: () => {}, ...props,
    }));
  const plate = { name: 'Plate-copy.f2d', template: false, format: 'f2d', reason: 'json' } as const;
  const text = (markup: string) => markup.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

  it('sorts refused files into the next step that fits them', () => {
    expect(['housing.step', 'part.STP', 'a.iges', 'plan.ifc'].map(refusedFileKind)).toEqual(['model3d', 'model3d', 'model3d', 'model3d']);
    expect(['plot.plt', 'x.hpgl'].map(refusedFileKind)).toEqual(['plot', 'plot']);
    expect(refusedFileKind('Batch Export.zip')).toBe('zip');
    expect(['notes.txt', 'noextension'].map(refusedFileKind)).toEqual(['other', 'other']);
  });

  it('tells STEP and PLT users to export DXF or DWG from the program that made the file', () => {
    expect(text(html({ refused: [{ name: 'housing.step', zip: false }] }))).toContain(
      'Could not open “housing.step”' +
      'This is a 3D model. Export a 2D drawing as DXF or DWG from the program that made it, then open that file.');
    expect(text(html({ refused: [{ name: 'plot.plt', zip: false }] }))).toContain(
      'This is a plot file. Export the drawing as DXF, DWG or PDF from the program that made it, then open that file.');
    expect(text(html({ refused: [{ name: 'notes.txt', zip: false }] }))).toContain(
      'If this is a drawing, export it as DXF, DWG, PDF or SVG from the program that made it, then open that file.');
    expect(unsupportedOpenLog({ name: 'housing.step', zip: false }, 'en')).toContain('Export a 2D drawing as DXF or DWG');
    expect(text(html({ refused: [{ name: 'housing.step', zip: false }] }, 'da'))).toContain('Eksportér en 2D-tegning som DXF eller DWG');
  });

  it('tells a user who opens a script file where scripts run, and that opening never runs it', () => {
    for (const name of ['holes.lsp', 'frame.scr', 'macro.js', 'tools.fas', 'tools.vlx']) expect(refusedFileKind(name)).toBe('script');
    const hint = 'This is a script. Opening a file never runs a script. To use it, click Load… under Tools › Run Script, LISP or JS Macro.';
    expect(text(html({ refused: [{ name: 'holes.lsp', zip: false }] }))).toContain(hint);
    expect(unsupportedOpenLog({ name: 'frame.scr', zip: false }, 'en')).toContain('Opening a file never runs a script.');
    expect(text(html({ refused: [{ name: 'holes.lsp', zip: false }] }, 'da'))).toContain('Værktøjer › Kør script');
  });

  it('names the ZIP file when several files are refused', () => {
    const markup = html({ refused: [{ name: 'housing.step', zip: false }, { name: 'Batch Export.zip', zip: true }] });
    const zipLine = /data-testid="unsupported-file-zip"[^>]*>(.*?)<\/li>/.exec(markup)?.[1] ?? '';
    expect(text(zipLine)).toContain('Batch Export.zip');
    expect(text(zipLine)).toContain('Unzip it first');
    expect(text(markup)).toContain('housing.step');
    expect(text(markup)).toContain('This is a 3D model.');
  });

  it('shows a refused file and a damaged drawing in one card with one row of actions', () => {
    const markup = html({ refused: [{ name: 'housing.step', zip: false }], failures: [plate] });
    expect(markup.match(/sw-update-banner"/g)?.length ?? markup.match(/class="[^"]*sw-update-banner[ "]/g)?.length).toBe(1);
    expect(markup.match(/sw-update-banner__actions/g)).toHaveLength(1);
    expect(markup.match(/>Close</g)).toHaveLength(1);
    const plain = text(markup);
    expect(plain).toContain('Could not open 2 files');
    expect(plain).toContain('housing.step');
    expect(plain).toContain('Plate-copy.f2d');
    expect(plain).toContain('The file may be incomplete. Try again with a complete copy of the original. (F2D / JSON · Invalid or incomplete JSON)');
    expect(plain).toContain('Open another file…');
    expect(plain).toContain('Report this problem…');
    expect(plain).not.toContain('Technical details');
  });

  it('has the new texts in every UI language', () => {
    for (const lang of OTHER_LANGS) {
      // Three lines each, so every line is shown in full (from four lines on the rest is folded).
      const plain = text(html({
        refused: [{ name: 'housing.step', zip: false }, { name: 'plot.plt', zip: false }],
        failures: [plate],
      }, lang)) + text(html({
        refused: [{ name: 'notes.txt', zip: false }, { name: 'a.zip', zip: true }, { name: 'b.step', zip: false }],
      }, lang)) + text(html({
        refused: [{ name: 'a.step', zip: false }, { name: 'b.plt', zip: false }, { name: 'c.txt', zip: false }, { name: 'd.zip', zip: true }],
      }, lang));
      for (const english of ['This is a 3D model', 'This is a plot file', 'If this is a drawing', 'Try again with a complete copy',
        'Could not open', 'Open another file', 'More files', 'Show all']) {
        expect(plain, `${lang}: ${english}`).not.toContain(english);
      }
      expect(plain, lang).toMatch(/DXF/);
    }
  });

  it('sends an IFC export from a plan generator to the 2D export step (team/280 message folded in here)', () => {
    expect(classifyOpenFile('House plan.IFC')).toBe('unsupported');
    expect(unsupportedOpenLog({ name: 'House plan.IFC', zip: false }, 'en')).toBe(
      'Cannot open "House plan.IFC": Desk2D does not support this file type. ' +
      'This is a 3D model. Export a 2D drawing as DXF or DWG from the program that made it, then open that file. ' +
      'Supported file types: .dwg, .dxf, .dwt, .f2d, .f2dt, .pdf, .ai, .svg, .png, .jpg, .webp, .gif, .bmp.');
  });

  it('keeps each file once', () => {
    const a = { name: 'a.step', zip: false }, b = { name: 'b.zip', zip: true };
    expect(withOpenProblem(withOpenProblem([a, b], a), b)).toEqual([a, b]);
  });
});

describe('User Test bank-f-040-02: many files stay compact', () => {
  it('puts files with the same next step on one line', () => {
    const markup = renderToStaticMarkup(createElement(FileOpenNotice, {
      refused: [{ name: 'housing.step', zip: false }, { name: 'plan.ifc', zip: false }, { name: 'plot.plt', zip: false }],
      failures: [], lang: 'en', close: () => {}, openAnother: () => {}, report: () => {},
    }));
    const items = markup.match(/<li[^>]*>.*?<\/li>/g) ?? [];
    expect(items).toHaveLength(2);
    const plain = (items[0] ?? '').replace(/<[^>]+>/g, '');
    expect(plain).toBe('housing.step, plan.ifc — This is a 3D model. Export a 2D drawing as DXF or DWG from the program that made it, then open that file.');
    expect(markup).not.toContain('data-testid="file-open-more"');
  });

  it('shows the first two lines of many in full and names the rest on one visible line with Show all', () => {
    const markup = renderToStaticMarkup(createElement(FileOpenNotice, {
      refused: [{ name: 'housing.step', zip: false }, { name: 'plan.ifc', zip: false }, { name: 'plot.plt', zip: false },
        { name: 'notes.txt', zip: false }, { name: 'Batch Export.zip', zip: true }],
      failures: [{ name: 'Plate-copy.f2d', template: false, format: 'f2d', reason: 'json' }], lang: 'en',
      close: () => {}, openAnother: () => {}, report: () => {},
    }));
    const items = (markup.match(/<li[^>]*>.*?<\/li>/g) ?? []).map(li => li.replace(/<[^>]+>/g, ''));
    expect(items).toEqual([
      'Plate-copy.f2d — The file may be incomplete. Try again with a complete copy of the original. (F2D / JSON · Invalid or incomplete JSON)',
      'housing.step, plan.ifc — This is a 3D model. Export a 2D drawing as DXF or DWG from the program that made it, then open that file.',
      'More files: plot.plt, notes.txt, Batch Export.zip Show all',
    ]);
    expect(markup).toContain('aria-expanded="false"');
    // No scroll area: the list itself is never a focusable scroller (the card is focusable on purpose, bank-f-047 R1 F-01).
    expect(/<ul[^>]*>/.exec(markup)?.[0]).not.toMatch(/tabindex/);
    expect(markup).not.toMatch(/overflow/);
    expect(markup).toContain('tabindex="-1"');
  });
});

it('gives DGN a short conversion step in the notice and history', () => {
  const file = { name: 'plan.DgN', zip: false };
  for (const lang of SUPPORTED_APP_LANGUAGES) {
    const hint = refusedFileHint(file, lang);
    expect(hint, lang).toMatch(/DXF.*DWG/);
    expect(hint, lang).not.toMatch(/PDF|SVG/);
    expect(unsupportedOpenLog(file, lang)).toContain(hint);
    if (lang !== 'en') expect(hint).not.toBe(refusedFileHint(file, 'en'));
  }
  expect(refusedFileHint({ ...file, zip: true }, 'da')).toContain('ZIP');
});
