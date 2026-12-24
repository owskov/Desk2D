import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { ScriptConsolePanel, SCRIPT_EXAMPLES, SCRIPT_LANG_INFO, type ScriptLang } from './ScriptConsolePanel';
import { UiLanguageProvider } from './UiLanguageContext';
import { createBlankDocument } from '@core/types';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, decodeUiText, loadAppLanguage, trFmt, trUi, type AppLanguage } from '@core/i18n';
import { commandHistoryLine } from '@core/commandDisplay';
import {
  SCRIPT_EXAMPLE_PHRASES,
  drawingDiffText,
  loadedFileText,
  localizeExampleCode,
  newCommandsReadyText,
  runFinishedText,
  scriptFinishedText,
  selectionText,
} from '@core/scriptConsoleText';
import { runAutoLisp, runCadScript } from '@scripting/index';

// Side finding from oversaet-scriptspanel-01: the rest of the Scripts panel stayed in English in a non-English
// UI (run results, loaded-file message, Run tooltip and "Running…", the editor's aria-label, the example code's
// comments, the APPLOAD history line), and "Nothing selected…" existed only in Danish.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
const SCRIPT_LANGS: ScriptLang[] = ['scr', 'lisp', 'js'];
const noop = () => {};

const KEYS = [
  '{count} new object', '{count} new objects', 'one::{count} changed', '{count} changed', 'one::{count} deleted', '{count} deleted',
  '{count} new layer', '{count} new layers', 'no drawing changes', '{label} finished: {result}.', 'Script finished: {commands}, {result}.',
  '{count} command', '{count} commands',
  'New command ready: {names} — type it in the command line or click Run below.',
  'New commands ready: {names} — type them in the command line or click Run below.',
  'Startup copy "{name}" updated.',
  'Loaded "{name}" ({count} line). Press {run} to run it.', 'Loaded "{name}" ({count} lines). Press {run} to run it.',
  // tekstfejl-samlekort-2 item 18: the Scripts panel has its own "Running…" (Nesting has nest::Running…).
  'script::Running…', 'JS macro running… (Esc cancels)',
  'Run (Ctrl+Enter). One Ctrl+Z undoes the whole run.',
  'Run (Ctrl+Enter). One Ctrl+Z normally undoes the run. Code or drawing UNDO settings can change this.',
  'Applying the result…', 'Macro cancelled.', '{language} code', 'Stop loading {name}',
  '{count} selected object → {target}', '{count} selected objects → {target}', 'used by MOVE/ERASE…',
  'Nothing selected (select objects first if the code should work on them).',
  '{names} is loaded in another drawing only — run the file again here to use it in this drawing.',
  '{names} are loaded in another drawing only — run the file again here to use them in this drawing.',
  '(enable Preview features in Settings first)', '(run the edited code first)', 'Loaded in every drawing',
  'Startup files (Preview features off)', '"{name}" removed from startup.',
  'The code changed since it last ran — run it again (Ctrl+Enter) before adding it to startup.',
  '"{name}" now loads in every drawing (its commands only — it never changes a drawing on open).',
  'Save cancelled ("{name}").', 'Saved "{name}".', 'Could not save "{name}": {error}',
  'APPLOAD: Opened the Script Console (LISP).', 'SCRIPT: Opened the Script Console (.scr command script).',
  ...SCRIPT_EXAMPLE_PHRASES,
];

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
const englishOf = (key: string) => key.replace(/^(?:one|script)::/, '');

describe('Scripts panel: the rest of the texts in every UI language', () => {
  it('has a catalog entry in all 13 languages for every new text', () => {
    for (const key of KEYS) {
      expect(UI_TRANSLATIONS.en[key], `en.json: ${key}`).toBe(englishOf(key));
      for (const ui of OTHER_LANGS) {
        const value = UI_TRANSLATIONS[ui][key];
        expect(value?.trim(), `${ui}.json: ${key}`).toBeTruthy();
        expect(value, `${ui}.json still English: ${key}`).not.toBe(englishOf(key));
        for (const name of key.match(/\{\w+\}/g) ?? []) expect(value, `${ui}.json lost ${name}: ${key}`).toContain(name);
      }
    }
  });

  it('shows the selection hint, Run tooltip and editor label in the UI language', () => {
    for (const ui of OTHER_LANGS) {
      for (const lang of SCRIPT_LANGS) {
        const markup = render(ui, lang);
        const nothing = 'Nothing selected (select objects first if the code should work on them).';
        expect(markup, `${ui}/${lang}`).not.toContain(html(nothing));
        expect(markup, `${ui}/${lang}`).toContain(html(trUi(nothing, ui)));
        const title = lang === 'js'
          ? 'Run (Ctrl+Enter). One Ctrl+Z undoes the whole run.'
          : 'Run (Ctrl+Enter). One Ctrl+Z normally undoes the run. Code or drawing UNDO settings can change this.';
        expect(markup, `${ui}/${lang} title`).toContain(`title="${html(trUi(title, ui))}"`);
        expect(markup, `${ui}/${lang} aria-label`).toContain(`aria-label="${html(trFmt('{language} code', { language: SCRIPT_LANG_INFO[lang].tab }, ui))}"`);
        expect(markup).not.toContain(`aria-label="${html(SCRIPT_LANG_INFO[lang].tab)} code"`);
      }
    }
    const en = render('en', 'lisp');
    expect(en).toContain('aria-label="LISP (.lsp) code"');
    expect(en).toContain(html('Nothing selected (select objects first if the code should work on them).'));
  });

  it('writes run results with singular and plural in the UI language', () => {
    expect(runFinishedText('JavaScript', { created: 7, changed: 0, deleted: 0 })).toBe('JavaScript finished: 7 new objects.');
    expect(runFinishedText('LISP', { created: 0, changed: 0, deleted: 0 })).toBe('LISP finished: no drawing changes.');
    expect(scriptFinishedText(1, { created: 1, changed: 0, deleted: 0 })).toBe('Script finished: 1 command, 1 new object.');
    expect(scriptFinishedText(6, { created: 6, changed: 2, deleted: 1, layers: 2 })).toBe('Script finished: 6 commands, 6 new objects, 2 changed, 1 deleted, 2 new layers.');
    expect(runFinishedText('LISP', { created: 1, changed: 1, deleted: 1, layers: 1 }, 'da')).toBe('LISP er færdig: 1 nyt objekt, 1 ændret, 1 slettet, 1 nyt lag.');
    expect(runFinishedText('LISP', { created: 2, changed: 2, deleted: 2, layers: 2 }, 'da')).toBe('LISP er færdig: 2 nye objekter, 2 ændrede, 2 slettede, 2 nye lag.');
    expect(scriptFinishedText(1, { created: 0, changed: 0, deleted: 0 }, 'da')).toBe('Scriptet er færdigt: 1 kommando, ingen ændringer i tegningen.');
    expect(scriptFinishedText(6, { created: 6, changed: 0, deleted: 0 }, 'de')).toBe('Skript fertig: 6 Befehle, 6 neue Objekte.');
    expect(loadedFileText('a.lsp', 1, 'Run LISP', 'da')).toBe('Indlæste »a.lsp« (1 linje). Klik på Kør LISP for at køre den.');
    expect(loadedFileText('a.lsp', 12, 'Run LISP', 'da')).toBe('Indlæste »a.lsp« (12 linjer). Klik på Kør LISP for at køre den.');
    expect(newCommandsReadyText(['A', 'B'], 'da')).toBe('Nye kommandoer klar: A, B — skriv dem på kommandolinjen, eller klik på Kør herunder.');
    expect(selectionText(1, '(ssget "I")', 'da')).toBe('1 valgt objekt → (ssget "I")');
    expect(selectionText(3, '(ssget "I")', 'da')).toBe('3 valgte objekter → (ssget "I")');
    for (const ui of OTHER_LANGS) {
      for (const n of [1, 3]) {
        const d = { created: n, changed: n, deleted: n, layers: n };
        const shown = runFinishedText('LISP', d, ui);
        expect(shown, ui).not.toContain('finished');
        expect(shown, ui).not.toMatch(/new objects?|changed|deleted|new layers?/);
        expect(shown, ui).toContain(String(n));
        expect(scriptFinishedText(n, d, ui), ui).not.toMatch(/Script finished|commands?\b/);
        expect(loadedFileText('a.scr', n, 'Run Script', ui), ui).not.toMatch(/Loaded|Press|to run it/);
      }
      expect(drawingDiffText({ created: 0, changed: 0, deleted: 0 }, ui), ui).not.toBe('no drawing changes');
    }
  });

  it('shows the saved English history lines in the UI language', () => {
    const lines = [
      'APPLOAD: Opened the Script Console (LISP).',
      'SCRIPT: Opened the Script Console (.scr command script).',
      'LISP finished: 2 new objects, 1 changed.',
      'JavaScript finished: no drawing changes.',
      'Script finished: 6 commands, 6 new objects.',
      'NUMBER finished: 1 new object.',
      'New command ready: NUMBER — type it in the command line or click Run below.',
    ];
    for (const line of lines) expect(commandHistoryLine(line, 'en')).toBe(line);
    expect(commandHistoryLine('APPLOAD: Opened the Script Console (LISP).', 'da')).toBe('APPLOAD: Åbnede Scripts og makroer (LISP).');
    expect(commandHistoryLine('LISP finished: 2 new objects, 1 changed.', 'da')).toBe('LISP er færdig: 2 nye objekter, 1 ændret.');
    expect(commandHistoryLine('NUMBER finished: 1 new object.', 'da')).toBe('NUMBER er færdig: 1 nyt objekt.');
    for (const ui of OTHER_LANGS) {
      for (const line of lines) {
        const shown = commandHistoryLine(line, ui);
        expect(shown, `${ui}: ${line}`).not.toBe(line);
        expect(shown, `${ui}: ${line}`).not.toMatch(/Opened the Script Console|finished:|ready:/);
      }
    }
    // Only exact application lines: other text is left alone.
    expect(commandHistoryLine('My macro finished: a lot.', 'da')).toBe('My macro finished: a lot.');
  });

  it('puts the example code comments and messages in the UI language, and the examples still run', () => {
    for (const ui of OTHER_LANGS) {
      for (const lang of SCRIPT_LANGS) {
        SCRIPT_EXAMPLES[lang].forEach((ex) => {
          const code = localizeExampleCode(ex.code, ui);
          for (const phrase of SCRIPT_EXAMPLE_PHRASES) {
            expect(code, `${ui}/${lang} "${ex.label}" still has: ${phrase}`).not.toContain(phrase);
            expect(UI_TRANSLATIONS[ui][phrase], `${ui}: ${phrase}`).not.toMatch(/["`\\$\r\n]/);
          }
          expect(code.split('\n').length).toBe(ex.code.split('\n').length);
          const doc = createBlankDocument();
          if (lang === 'lisp') {
            const res = runAutoLisp(code, doc);
            expect(res.error, `${ui}/${lang} ${ex.label}`).toBeFalsy();
            expect(res.output.join('\n')).not.toMatch(/Bolt circle done|holes numbered|Holes numbered/);
          } else if (lang === 'scr') {
            const res = runCadScript(code, doc);
            expect(res.error, `${ui}/${lang} ${ex.label}`).toBeFalsy();
            expect(res.doc.entities.length).toBe(runCadScript(ex.code, doc).doc.entities.length);
          } else {
            expect(() => new Function('cad', code), `${ui}/${lang} ${ex.label}`).not.toThrow();
          }
        });
      }
    }
    const bolt = runAutoLisp(localizeExampleCode(SCRIPT_EXAMPLES.lisp[0].code, 'da'), createBlankDocument());
    expect(bolt.doc.entities.filter((e) => e.type === 'circle')).toHaveLength(6);
    expect(bolt.output.join('\n')).toContain(decodeUiText(UI_TRANSLATIONS.da['Bolt circle done.']));
    expect(localizeExampleCode(SCRIPT_EXAMPLES.lisp[0].code, 'en')).toBe(SCRIPT_EXAMPLES.lisp[0].code);
  });
});
