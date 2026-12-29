import { describe, expect, it } from 'vitest';
import ribbonSrc from './Ribbon.tsx?raw';
import layersSrc from './LayerManager.tsx?raw';
import propsSrc from './PropertiesPanel.tsx?raw';
import toolDockSrc from './ToolDock.tsx?raw';
import symbolsSrc from './SymbolLibraryPanel.tsx?raw';
import { dockCloseTitle } from './dockCloseTitle';
import { COMMAND_CATALOG, localizeCommandMeta, resolveCommandName } from '@core/commands';
import { trUi } from '@core/i18n';
import type { AppLanguage } from '@core/index';
import glossary from '../locales/glossary.json';

const LANGS = glossary.languages.map((l: { code: string }) => l.code) as AppLanguage[];
const LOCALES = Object.fromEntries(
  Object.entries(import.meta.glob<Record<string, string>>('../locales/ui/*.json', { eager: true, import: 'default' }))
    .map(([file, dict]) => [file.replace(/^.*\/(\w+)\.json$/, '$1'), dict]),
) as Record<string, Record<string, string>>;

// User Test (quickcalc-luk-01): the calculator was called Calc, QuickCalc and Calculator, and every side panel's ✕
// said something different. Now it has one name, and every ✕ says "Close <panel> (<keys>)".
describe('QuickCalc has one name', () => {
  it('both Ribbon buttons and the command catalog use the panel title', () => {
    const labels = [...ribbonSrc.matchAll(/<ToolBtn cmd="CAL" label="([^"]+)"/g)].map((m) => m[1]);
    expect(labels).toEqual(['QuickCalc', 'QuickCalc']);
    expect(COMMAND_CATALOG.find((c) => c.name === 'CAL')?.label).toBe('QuickCalc');
  });

  it('is the same word in the catalog as on the panel in all 13 languages', () => {
    expect(LANGS).toHaveLength(13);
    expect(Object.keys(LOCALES).sort()).toEqual([...LANGS].sort());
    for (const lang of LANGS) {
      expect(LOCALES[lang]['cmdLabel::QuickCalc'], lang).toBe(LOCALES[lang]['QuickCalc']);
    }
    expect(localizeCommandMeta(COMMAND_CATALOG.find((c) => c.name === 'CAL')!, 'da').label).toBe('Regnemaskine');
  });

  it('keeps the command and its aliases', () => {
    for (const typed of ['CAL', 'QC', 'QUICKCALC']) expect(resolveCommandName(typed)).toBe('CAL');
  });
});

describe('side panel close shortcuts', () => {
  it('uses dockCloseTitle in Layers, Properties, the tool panels and the Symbol Library', () => {
    for (const src of [layersSrc, propsSrc, toolDockSrc, symbolsSrc]) expect(src).toMatch(/title=\{dockCloseTitle\(/);
    expect(toolDockSrc).not.toContain('Close tool panel (Esc)');
  });

  it('names the panel and its keys in all 13 languages', () => {
    for (const lang of LANGS) {
      const template = LOCALES[lang]['Close {v0} ({v1})'];
      expect(template, lang).toMatch(/\{v0\}.*\{v1\}|\{v1\}.*\{v0\}/);
      if (lang !== 'en') expect(template, lang).not.toBe('Close {v0} ({v1})');
    }
    for (const lang of ['en', 'da', 'tr', 'zh'] as AppLanguage[]) {
      const name = trUi('Layers', lang);
      const title = dockCloseTitle(name, lang);
      expect(title, lang).toContain(name);
      expect(title, lang).toContain('Esc');
      expect(title, lang).not.toContain('{v');
    }
    // User Test R1 bug 2: the ✕ says where Esc closes the panel (Esc in the drawing cancels the command).
    expect(dockCloseTitle('QuickCalc', 'en')).toBe('Close QuickCalc (Esc in the panel)');
    expect(dockCloseTitle('Egenskaber', 'da', 'Ctrl+1 efter feltredigering')).toBe('Luk Egenskaber (Ctrl+1 efter feltredigering)');
    for (const lang of LANGS) expect(LOCALES[lang]['Esc in the panel'], lang).toMatch(/\bEsc\b/);
  });

  it('distinguishes finishing an edit from closing Properties in every language', () => {
    const close = 'Ctrl+1 after editing a field';
    const edit = 'Tab applies the value and moves to the next field. Enter applies it and moves to the command line. Esc cancels the edit.';
    expect(propsSrc).toContain(`tr('${close}')`);
    expect(propsSrc).toContain(`tr('${edit}')`);
    for (const lang of LANGS) {
      const dict = LOCALES[lang];
      expect(dict[close], lang).toContain('Ctrl+1');
      expect(dict[edit], lang).toMatch(/Tab.*Enter.*Esc/);
      if (lang !== 'en') {
        expect(dict[close], lang).not.toBe(close);
        expect(dict[edit], lang).not.toBe(edit);
      }
    }
  });
});

// User Test R2 S2 / S7: the tool panel ✕ is the same ✕ as on Layers and Properties, and F1 → Shortcuts names
// Esc in a side panel and Ctrl+1 in all 13 languages.
describe('one ✕ and one Esc rule', () => {
  const HELP = Object.fromEntries(
    Object.entries(import.meta.glob<{ shortcuts: Record<string, { action: string }> }>('../locales/help/*.json', { eager: true, import: 'default' }))
      .map(([file, dict]) => [file.replace(/^.*\/(\w+)\.json$/, '$1'), dict]),
  );
  it('uses the dock-close ✕ in the tool panels', () => {
    expect(toolDockSrc).toMatch(/className="dock-close tool-dock-close"/);
  });
  it('lists Esc in a side panel and Ctrl+1 in the Shortcuts', () => {
    for (const lang of LANGS) expect(HELP[lang].shortcuts['Esc (in a side panel)'].action, lang).toContain('Ctrl+1');
    for (const lang of LANGS) for (const keys of ['Esc (in a side panel)', 'Ctrl+1']) {
      expect(HELP[lang].shortcuts[keys]?.action, `${lang}: ${keys}`).toBeTruthy();
    }
    // User Test R3 S-6: the key label with words is shown in the UI language.
    for (const lang of LANGS) if (lang !== 'en') {
      const label = (HELP[lang].shortcuts['Esc (in a side panel)'] as { keys?: string }).keys;
      expect(label, lang).toMatch(/\bEsc\b/);
      expect(label, lang).not.toBe('Esc (in a side panel)');
    }
  });
});

// User Test R1 bug 5 and suggestion 2: no English tooltips left in the Layers rows, one description for QuickCalc.
describe('side panel texts are translated', () => {
  const keys = ['Model objects on this layer · each insert counts once', 'Hide Layer (On)', 'Show Layer (Off)', 'Freeze Layer',
    'Thaw Layer', 'Lock Layer', 'Unlock Layer', 'Plot style for layer {v0}', 'Open {v0} in a new tab',
    'This link cannot be opened', 'Row {v0}, column {v1}', '(as chosen in CUTLIST)'];
  it('has every Layers / Properties text in all 13 languages', () => {
    for (const lang of LANGS) for (const k of keys) {
      expect(LOCALES[lang][k], `${lang}: ${k}`).toBeTruthy();
      if (lang !== 'en' && !/CUTLIST/.test(k)) expect(LOCALES[lang][k], `${lang}: ${k}`).not.toBe(k);
    }
    expect(layersSrc).not.toMatch(/title=\{layer\.(visible|frozen|locked) \? '/);
    expect(trUi('Freeze Layer', 'da')).toBe('Frys lag');
  });
  it('describes QuickCalc by its name in the command list', () => {
    const cal = COMMAND_CATALOG.find((c) => c.name === 'CAL')!;
    expect(cal.description).toMatch(/^Open QuickCalc/);
    expect(cal.category).toBe('inquiry');
    for (const lang of LANGS) {
      const d = LOCALES[lang][`cmdDesc::${cal.description}`];
      expect(d, lang).toContain(LOCALES[lang]['QuickCalc']);
    }
  });
});
