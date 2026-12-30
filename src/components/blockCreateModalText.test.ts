import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { BlockCreateModal } from './Dialogs';
import { UiLanguageProvider } from './UiLanguageContext';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from '@core/i18n';

const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

const noop = () => {};
function render(lang: AppLanguage, selectedCount: number, name = 'BOLT'): string {
  const modal = createElement(BlockCreateModal, {
    selectedCount,
    defaultBase: () => ({ x: 0, y: 0 }),
    existingBlockNames: [],
    initialDraft: { name, desc: '', bx: 0, by: 0, convert: true, explicitBase: false },
    onClose: noop,
    onCreate: noop,
    onStartPick: noop,
  });
  return renderToStaticMarkup(createElement(UiLanguageProvider, { lang, children: modal }))
    .replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
}

// Find Blocks users reach Create Block (BLOCK) too. Every text in it must be in the UI language.
const ENGLISH = [
  'Automatic base point at the lower left of the selection',
  'The ring marks the insertion point.',
  'Turn the 3 selected objects into a block insert',
  '(3 objects)',
  'Use a name without reserved characters',
];

describe('Create Block dialog text', () => {
  it('is complete English', () => {
    const en = render('en', 3);
    for (const s of ENGLISH.filter((s) => !s.startsWith('Use'))) expect(en).toContain(s);
    expect(render('en', 1)).toContain('Turn the selected object into a block insert');
    expect(render('en', 1)).toContain('(1 object)');
    expect(render('en', 3, 'A/B')).toContain('Use a name without reserved characters, e.g. BRACKET_1.');
  });

  it('has no English left in any other language', () => {
    for (const lang of OTHER_LANGS) {
      const markup = render(lang, 3) + render(lang, 1) + render(lang, 3, 'A/B');
      // Dutch writes "1 object" as in English.
      for (const s of [...ENGLISH, 'Turn the selected object', ...(lang === 'nl' ? [] : ['(1 object)'])]) expect(markup, `${lang}: ${s}`).not.toContain(s);
    }
    expect(render('de', 3)).toContain('Automatischer Basispunkt');
    expect(render('da', 3)).toContain('Lav de 3 valgte objekter om til en blokreference');
  });
});
