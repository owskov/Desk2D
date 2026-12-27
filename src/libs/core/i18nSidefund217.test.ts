import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import enHelp from '../../locales/help/en.json';
import { ArrayPanel } from '../../components/Wave1ToolPanels';
import { UiLanguageProvider } from '../../components/UiLanguageContext';
import { createBlankDocument, type CadDocument } from './types';
import { commandHistoryLine, commandPrompt } from './commandDisplay';
import { HELP_ARTICLES, powerEditHelpSteps, searchHelpContent } from './helpContent';
import { POWER_EDIT_TOOLS } from './powerEditCatalog';
import {
  SUPPORTED_APP_LANGUAGES,
  UI_TRANSLATIONS,
  loadAppLanguage,
  loadHelpLocale,
  type AppLanguage,
} from './i18n';

// #217 sidefund B1–B3: English left in the Help steps, LINE/ZOOM prompts and hard-coded UI text.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
const POWER_EDIT = 'power-edit-tools';
type HelpJson = { articles: Record<string, { steps?: string[]; tips?: string[] }> };

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.flatMap((l) => [loadAppLanguage(l), loadHelpLocale(l)]));
});

function localizedArticle(id: string, lang: AppLanguage) {
  const art = searchHelpContent('', [], true, lang).articles.find((a) => a.id === id);
  expect(art, `${id} visible in ${lang}`).toBeDefined();
  return art!;
}

describe('B1 Help steps', () => {
  it('help/en.json lists the same steps and tips as helpContent.ts for every catalog guide', () => {
    const help = enHelp as HelpJson;
    for (const art of HELP_ARTICLES) {
      const en = help.articles[art.id];
      // ai-agent-connect only exists in builds with MCP and is not part of the catalog; Power Edit steps are derived.
      if (!en || art.id === POWER_EDIT) continue;
      expect(en.steps ?? [], `${art.id} steps`).toEqual(art.steps);
      expect(en.tips ?? [], `${art.id} tips`).toEqual(art.tips ?? []);
    }
  });

  it('the Modify guide shows translated steps, including the TRIM boundary step, in every language', () => {
    const english = localizedArticle('editing-modifying', 'en').steps;
    expect(english).toHaveLength(16);
    for (const lang of OTHER_LANGS) {
      const steps = localizedArticle('editing-modifying', lang).steps;
      expect(steps, lang).toHaveLength(english.length);
      steps.forEach((step, i) => expect(step, `${lang} step ${i + 1}`).not.toBe(english[i]));
      expect(steps[1], lang).toContain('TRIM');
      expect(steps[2], lang).toContain('TRIM');
      expect(steps[6], lang).toContain('TRIM');
      expect(steps[6], lang).toContain('BREAK');
    }
  });

  it('the Power Edit guide shows all 30 tools with translated labels and tooltips in every language', () => {
    const english = localizedArticle(POWER_EDIT, 'en').steps;
    expect(english).toHaveLength(POWER_EDIT_TOOLS.length);
    // The article keeps plain English steps (no module-level trUi); they must match the Ribbon-derived text.
    expect(english).toEqual(powerEditHelpSteps('en'));
    for (const lang of OTHER_LANGS) {
      const steps = localizedArticle(POWER_EDIT, lang).steps;
      expect(steps, lang).toHaveLength(english.length);
      steps.forEach((step, i) => {
        expect(step, `${lang} ${POWER_EDIT_TOOLS[i].cmd}`).not.toBe(english[i]);
        expect(step).toContain(`(${POWER_EDIT_TOOLS[i].cmd}):`);
        expect(step).not.toContain(POWER_EDIT_TOOLS[i].when);
      });
    }
  });
});

describe('B2 LINE and ZOOM prompts', () => {
  const PROMPTS = [
    'LINE Specify first point:',
    'LINE Specify next point or [Undo]:',
    'LINE Specify next point or [Close/Undo]:',
    'ZOOM Specify first corner of window or [Extents/All/Window/Object/Previous]:',
    'ZOOM Select objects to zoom to, then press Enter:',
    'ZOOM WINDOW Specify first corner:',
    'ZOOM Specify opposite corner:',
    'ZOOM Specify opposite corner (drag the window larger):',
  ];

  it('are translated in every language and keep the command name and option keywords', () => {
    for (const lang of OTHER_LANGS) {
      for (const prompt of PROMPTS) {
        const shown = commandPrompt({ prompt }, lang);
        expect(shown, `${lang}: ${prompt}`).not.toBe(prompt);
        expect(shown.startsWith(prompt.split(' ')[0] + ' ')).toBe(true);
        const options = /\[[^\]]+\]/.exec(prompt)?.[0];
        if (options) expect(shown, `${lang}: ${prompt}`).toContain(options);
      }
    }
  });

  it('keeps the existing Danish prompt wording', () => {
    expect(commandPrompt({ prompt: 'LINE Specify next point or [Close/Undo]:' }, 'da')).toBe('LINE Angiv næste punkt eller [Close/Undo]:');
    // #327 punkt 16: the English mode word WINDOW is now translated, like FILLET's "(R=10)".
    expect(commandPrompt({ prompt: 'ZOOM WINDOW Specify first corner:' }, 'da')).toBe('ZOOM (Vindue) Angiv første hjørne:');
  });

  it('translates "Invalid input" and the ZOOM/LINE history lines without touching the user input', () => {
    expect(commandHistoryLine('Invalid input "foo" for LINE.', 'da')).toBe('Ugyldig indtastning til LINE: "foo".');  // FILLET's generic log:: line (c3cb0895) wins
    expect(commandHistoryLine('Invalid input "foo" for FILLET.', 'tr')).toBe('FILLET için geçersiz giriş: "foo".');
    const lines = [
      'Zoomed to window.',
      'Zoomed All.',
      'Zoomed by 2x.',
      'ZOOM WINDOW: Specify first corner of window.',
      'LINE: Zero-length segment ignored — specify a distinct next point.',
    ];
    for (const lang of OTHER_LANGS) {
      const invalid = commandHistoryLine('Invalid input "{cmd} x" for ZOOM.', lang);
      expect(invalid, lang).not.toBe('Invalid input "{cmd} x" for ZOOM.');
      expect(invalid, lang).toContain('"{cmd} x"');
      expect(invalid, lang).toContain('ZOOM');
      for (const line of lines) expect(commandHistoryLine(line, lang), `${lang}: ${line}`).not.toBe(line);
      expect(commandHistoryLine('Zoomed by 2.5x.', lang)).toContain('2.5');
    }
    expect(commandHistoryLine('Invalid input "foo" for LINE.', 'en')).toBe('Invalid input "foo" for LINE.');
  });
});

describe('B3 hard-coded English', () => {
  const WELCOME = [
    'Desk2D v1.0.0-beta.33 — Strictly 2D CAD Studio: Native DWG/DXF/SVG/AI/Vector-PDF, Layers, Blocks, Dimensions & Precision 2D Drafting.',
    'Drop .DWG / .DXF / .PDF / .AI / .SVG / .F2D / .DWT / Images, type any CAD command, press F1 for Help, or open Settings (OPTIONS) to toggle Preview Features.',
    'Desk2D v1.0.0-beta.33 — Strictly 2D CAD Studio: Native DWG/DXF/PDF/Illustrator Import, Parametric Constraints, CAD LISP/.SCR, Dynamic Blocks, XREFs, Multi-Viewport Publish, AI/Voice Assistant & 155+ Commands.',
    'Drop .DWG / .DXF / .PDF / .AI / .SVG / .F2D / .DWT / Images, type any CAD command or (LISP), open AI Chat (AICHAT), or press F1 for searchable Help.',
  ];

  it('translates the welcome lines and NEW in every language', () => {
    for (const lang of OTHER_LANGS) {
      for (const line of WELCOME) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line.slice(0, 30)}`).not.toBe(line);
        if (line.startsWith('Desk2D v')) expect(shown.startsWith('Desk2D v1.0.0-beta.33 — ')).toBe(true);
      }
      const opened = commandHistoryLine('NEW: Opened blank DXF drawing "Drawing 2.dxf" (mm).', lang);
      expect(opened, lang).not.toContain('Opened blank');
      expect(opened, lang).toContain('"Drawing 2.dxf" (mm)');
    }
    expect(commandHistoryLine(WELCOME[0], 'da')).toBe('Desk2D v1.0.0-beta.33 — 2D CAD med lag, blokke, målsætning og præcisionstegning.');
  });

  it('translates the Array history lines and keeps layer names unchanged', () => {
    const lines = [
      'ARRAY (Rectangular): Created 11 associative copies (3×4). Edit live with ARRAYEDIT (AE).',
      'ARRAY (Polar): Created 5 associative copies (6 total items over 360°). Edit live with ARRAYEDIT (AE).',
      'ARRAYPATH: Created 7 associative copies along LINE.',
      'ARRAY: Polar center set to (10.00, -5.50).',
      'ARRAYEDIT: Updated the array (12 items).',
      'ARRAYEDIT: The array no longer exists.',
    ];
    for (const lang of OTHER_LANGS) {
      for (const line of lines) expect(commandHistoryLine(line, lang), `${lang}: ${line}`).not.toBe(line);
      expect(commandHistoryLine('ARRAYPATH: Selected ARC on layer Rail on layer X as path curve.', lang)).toContain('Rail on layer X');
    }
    expect(commandHistoryLine(lines[0], 'de')).toBe('ARRAY (Rechteckig): 11 assoziative Kopien erstellt (3×4). Live bearbeiten mit ARRAYEDIT (AE).');
  });

  it('has a translation for every named UI text in every language', () => {
    const translated = [
      'Filter layers…', 'Filter layers', 'Divide', 'Divide a curve into equal intervals', 'Extents', 'Window', 'Pick boundary',
      'Generate Array', 'Update Array', 'Item Count', 'Live preview on canvas before committing',
      'prop::Pos X', 'prop::LT Scale', 'prop::Transp %', 'prop::Width',
    ];
    for (const lang of OTHER_LANGS) {
      const dict = UI_TRANSLATIONS[lang];
      for (const key of translated) {
        expect(Object.prototype.hasOwnProperty.call(dict, key), `${lang}: ${key}`).toBe(true);
        expect(dict[key], `${lang}: ${key}`).not.toBe(UI_TRANSLATIONS.en[key]);
      }
      expect(dict['Rotation °'] ?? dict['prop::Rotation °'], `${lang}: Rotation °`).toBeDefined();
      // "pdf, eller autosave": the list joins its last item without the English serial comma.
      expect(dict[', or'], lang).not.toMatch(/^[,，]/);
    }
    expect(UI_TRANSLATIONS.tr.MLine).not.toBe('MLine');
  });

  it('renders the Array panel without English in German', () => {
    const doc: CadDocument = createBlankDocument();
    doc.entities = [0, 1].map((i) => ({
      id: String(i), type: 'line', p1: { x: 0, y: i * 10 }, p2: { x: 50, y: i * 10 },
      layer: doc.layers[0].name, color: 'BYLAYER', linetype: 'BYLAYER', ltscale: 1, lineweight: -1,
    }));
    const noop = () => {};
    const html = renderToStaticMarkup(createElement(UiLanguageProvider, {
      lang: 'de',
      children: createElement(ArrayPanel, {
        doc, selectedIds: new Set(['0', '1']), defaultCenter: { x: 0, y: 0 }, uiLang: 'de',
        onStartPickCenter: noop, onStartPickPath: noop, onRect: noop, onPolar: noop, onPath: noop,
        onUxOverlayChange: noop, onClose: noop,
      }),
    }));
    expect(html).toContain('Reihe (2 ausgewählte Objekte)');
    expect(html).toContain('Reihe erstellen');
    expect(html).toContain('Live-Vorschau');
    for (const english of ['Generate Array', 'Live preview', 'selected objects', 'Array (']) expect(html).not.toContain(english);
  });
});
