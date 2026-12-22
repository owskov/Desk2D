import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { UnsupportedFileNotice, unsupportedOpenLog } from '../../components/UnsupportedFileNotice';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from './i18n';
import { classifyOpenFile } from './openFileType';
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

  it('counts the refusal under its own ID-free friction key, not import_failed_other', () => {
    expect(ALLOWED_USAGE_FRICTION_KEYS.has('import_unsupported_type')).toBe(true);
  });

  it('explains the refusal in every UI language, with the ZIP hint and an Open path but no error report', () => {
    const english = renderToStaticMarkup(createElement(UnsupportedFileNotice, {
      files: [{ name: 'Batch Export.zip', zip: true }], lang: 'en', close: () => {}, openFile: () => {},
    }));
    expect(english).toContain('Cannot open &quot;Batch Export.zip&quot;: Desk2D does not support this file type.');
    expect(english).toContain('Unzip it first');
    expect(english).toContain('.dwg, .dxf, .dwt, .f2d');
    expect(english).toContain('Open another file…');
    expect(english).not.toMatch(/report/i);

    for (const lang of OTHER_LANGS) {
      const zip = renderToStaticMarkup(createElement(UnsupportedFileNotice, {
        files: [{ name: 'Batch Export.zip', zip: true }], lang, close: () => {}, openFile: () => {},
      }));
      const step = renderToStaticMarkup(createElement(UnsupportedFileNotice, {
        files: [{ name: 'part.step', zip: false }, { name: 'plot.plt', zip: false }], lang, close: () => {}, openFile: () => {},
      }));
      for (const html of [zip, step]) {
        expect(html, lang).not.toContain('Desk2D does not support');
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
