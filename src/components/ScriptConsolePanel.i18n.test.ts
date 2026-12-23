import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { ScriptConsolePanel, SCRIPT_EXAMPLES, SCRIPT_LANG_INFO, type ScriptLang } from './ScriptConsolePanel';
import { UiLanguageProvider } from './UiLanguageContext';
import { createBlankDocument } from '@core/types';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, decodeUiText, loadAppLanguage, type AppLanguage } from '@core/i18n';

// Side finding from bank-f-001-01: the hint under each Scripts tab, the example names and the run button
// stayed in English in a Danish (or any other) UI. Every text must come from the locale catalogs.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
const SCRIPT_LANGS: ScriptLang[] = ['scr', 'lisp', 'js'];
const noop = () => {};

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

function render(ui: AppLanguage, lang: ScriptLang): string {
  const panel = createElement(ScriptConsolePanel, {
    lang,
    onLangChange: noop,
    buffers: { scr: { code: '' }, lisp: { code: '' }, js: { code: '' } },
    onBufferChange: noop,
    doc: createBlankDocument(),
    selectedIds: new Set<string>(),
    startupActive: false,
    lispEnv: new Map(),
    hostHistory: { undoStack: [], redoStack: [] },
    onApplyScriptHistory: noop,
    onUpdateUndoMeta: noop,
    onCommitDoc: noop,
    onLog: noop,
    onRegisterLispCommands: noop,
    onRunHostAction: noop,
    onRunCommand: noop,
    onSetCurrentLayer: noop,
    onRevealEntities: noop,
    onOpenHelp: noop,
    onClose: noop,
  });
  return renderToStaticMarkup(createElement(UiLanguageProvider, { lang: ui, children: panel }));
}

/** The same escaping React uses for text nodes and attribute values. */
const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

function texts(lang: ScriptLang): string[] {
  const info = SCRIPT_LANG_INFO[lang];
  return [info.intro, info.run, ...SCRIPT_EXAMPLES[lang].map((ex) => ex.label)];
}

describe('Scripts panel tab hints and example names', () => {
  it('has a catalog entry in all 13 languages for every tab hint, run button and example name', () => {
    for (const lang of SCRIPT_LANGS) {
      for (const text of texts(lang)) {
        expect(UI_TRANSLATIONS.en[text], `en.json: ${text}`).toBe(text);
        for (const ui of OTHER_LANGS) {
          const value = UI_TRANSLATIONS[ui][text];
          expect(value?.trim(), `${ui}.json: ${text}`).toBeTruthy();
          expect(value, `${ui}.json still English: ${text}`).not.toBe(text);
        }
      }
    }
  });

  it('shows the translated hint, run button and example names in every UI language', () => {
    for (const lang of SCRIPT_LANGS) {
      for (const ui of OTHER_LANGS) {
        const markup = render(ui, lang);
        for (const text of texts(lang)) {
          expect(markup, `${ui}/${lang} shows English: ${text}`).not.toContain(html(text));
          expect(markup, `${ui}/${lang} lacks translation of: ${text}`).toContain(html(decodeUiText(UI_TRANSLATIONS[ui][text])));
        }
      }
    }
  });

  it('shows the Danish texts in the Danish UI', () => {
    const lisp = render('da', 'lisp');
    expect(lisp).toContain('Kør LISP');
    expect(lisp).toContain('Boltcirkel');
    expect(lisp).not.toContain('Classic CAD LISP');
    const scr = render('da', 'scr');
    expect(scr).toContain('Kør script');
    expect(scr).not.toContain('Row of 6 holes');
    const js = render('da', 'js');
    expect(js).toContain('Kør JavaScript');
    expect(js).not.toContain('Flange with 6 holes');
  });

  it('keeps the English texts in the English UI', () => {
    for (const lang of SCRIPT_LANGS) {
      const markup = render('en', lang);
      for (const text of texts(lang)) expect(markup).toContain(html(text));
    }
  });
});
