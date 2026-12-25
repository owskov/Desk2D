import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { ScriptConsolePanel } from './ScriptConsolePanel';
import { UiLanguageProvider } from './UiLanguageContext';
import { createBlankDocument, type CadDocument, type CadEntity } from '@core/types';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage, type AppLanguage } from '@core/i18n';

// Academy Mode and AI script help texts with a value use trFmt() with {v0} placeholders, which trBiCatalog.test
// does not scan. Every such template must be in all 13 UI catalogs, keep its placeholders and be translated.
const SOURCES = import.meta.glob(['./AcademyPanel.tsx', './ScriptAiAssist.tsx', './ScriptConsolePanel.tsx'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
const placeholders = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();

function templates(): string[] {
  const out: string[] = [];
  for (const source of Object.values(SOURCES)) {
    for (const m of source.matchAll(/trFmt\(\s*'((?:[^'\\]|\\.)*)'/g)) out.push(m[1].replace(/\\(.)/g, '$1'));
  }
  return out;
}

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

describe('Academy Mode and AI script help templates', () => {
  it('finds the templates in the three files', () => {
    const found = templates();
    expect(found).toContain('Show the Academy panel for {v0}');
    expect(found).toContain('Skipped for an AI script: {v0}. Run it yourself if you need it.');
    expect(found.length).toBeGreaterThanOrEqual(26);
  });

  it('has every template in all 13 catalogs with the same placeholders, translated', () => {
    const problems: string[] = [];
    for (const key of templates()) {
      if (UI_TRANSLATIONS.en[key] !== key) problems.push(`en.json lacks: ${key}`);
      for (const lang of OTHER_LANGS) {
        const value = UI_TRANSLATIONS[lang][key];
        if (!value?.trim()) problems.push(`${lang}.json lacks: ${key}`);
        else if (value === key) problems.push(`${lang}.json still English: ${key}`);
        else if (placeholders(value).join() !== placeholders(key).join()) problems.push(`${lang}.json placeholders differ: ${key}`);
      }
    }
    expect(problems).toEqual([]);
  });
});

describe('Script Console selection line', () => {
  const noop = () => {};
  function render(ui: AppLanguage, selected: number): string {
    const doc: CadDocument = createBlankDocument();
    const ids = ['a', 'b', 'c'].slice(0, selected);
    const withEntities = { ...doc, entities: ids.map((id) => ({ id, type: 'point', layer: '0', x: 0, y: 0 }) as unknown as CadEntity) };
    const panel = createElement(ScriptConsolePanel, {
      lang: 'scr',
      onLangChange: noop,
      buffers: { scr: { code: '' }, lisp: { code: '' }, js: { code: '' } },
      onBufferChange: noop,
      doc: withEntities,
      selectedIds: new Set(ids),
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
    const markup = renderToStaticMarkup(createElement(UiLanguageProvider, { lang: ui, children: panel }));
    return markup.match(/data-testid="script-selection-info">([^<]*)</)?.[1] ?? '';
  }

  it('uses singular for one object and plural for more, in the UI language', () => {
    expect(render('en', 1)).toBe('1 selected object → used by MOVE/ERASE…');
    expect(render('en', 3)).toBe('3 selected objects → used by MOVE/ERASE…');
    expect(render('da', 1)).toBe('1 valgt objekt → bruges af MOVE/ERASE …');
    expect(render('da', 3)).toBe('3 valgte objekter → bruges af MOVE/ERASE …');
    expect(render('de', 1)).toBe('1 ausgewähltes Objekt → von MOVE/ERASE… verwendet');
    expect(render('de', 3)).toBe('3 ausgewählte Objekte → von MOVE/ERASE… verwendet');
    expect(render('pl', 3)).toBe('Zaznaczone obiekty: 3 → używane przez MOVE/ERASE…');
    expect(render('fr', 1)).toBe('1 objet sélectionné → utilisé par MOVE/ERASE…');
    expect(render('fr', 0)).toBe('Rien de sélectionné (sélectionnez d’abord des objets si le code doit agir sur eux).');
  });
});
