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

describe('every side panel ✕ says the same', () => {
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
    expect(dockCloseTitle('QuickCalc', 'en')).toBe('Close QuickCalc (Esc)');
    expect(dockCloseTitle('Egenskaber', 'da', 'Esc · Ctrl+1')).toBe('Luk Egenskaber (Esc · Ctrl+1)');
  });
});
