import { describe, expect, it } from 'vitest';
import daUi from '../../locales/ui/da.json';
import deUi from '../../locales/ui/de.json';
import enUi from '../../locales/ui/en.json';
import esUi from '../../locales/ui/es.json';
import frUi from '../../locales/ui/fr.json';
import itUi from '../../locales/ui/it.json';
import nlUi from '../../locales/ui/nl.json';
import noUi from '../../locales/ui/no.json';
import plUi from '../../locales/ui/pl.json';
import ptUi from '../../locales/ui/pt.json';
import svUi from '../../locales/ui/sv.json';
import trUiJson from '../../locales/ui/tr.json';
import zhUi from '../../locales/ui/zh.json';
import { RIBBON_TAB_DISPLAY_INFO, getRibbonTabLabel } from './featureRegistry';
import { trUi } from './i18n';

type Dict = Record<string, string>;

// The word each locale already uses for DWG's "fixed" colors in dwgPalette.used.
const FIXED: Record<string, [Dict, string]> = {
  da: [daUi, 'faste'], de: [deUi, 'feste'], es: [esUi, 'fij'], fr: [frUi, 'fixe'], it: [itUi, 'fiss'],
  nl: [nlUi, 'vaste'], no: [noUi, 'faste'], pl: [plUi, 'stał'], pt: [ptUi, 'fix'], sv: [svUi, 'fast'],
  tr: [trUiJson, 'sabit'], zh: [zhUi, '固定'],
};

const count = (text: string, word: string) => text.split(word).length - 1;

describe('DWG palette save notice', () => {
  it('says "the fixed DWG color palette" in English', () => {
    expect((enUi as Dict)['dwgPalette.file']).toBe('{file} uses the fixed DWG color palette.');
    expect((enUi as Dict)['dwgPalette.files']).toBe('The DWG files use the fixed DWG color palette.');
  });

  it.each(Object.keys(FIXED))('names the fixed DWG palette, not just "a color palette", in %s', (lang) => {
    const [dict, fixed] = FIXED[lang];
    expect(dict['dwgPalette.used'], 'dwgPalette.used').toContain(fixed);
    const file = dict['dwgPalette.file'];
    expect(file).toContain('{file}');
    expect(file, 'dwgPalette.file').toContain('DWG');
    expect(file, 'dwgPalette.file').toContain(fixed);
    // The subject is "the DWG files", so the palette itself must name DWG a second time.
    const files = dict['dwgPalette.files'];
    expect(count(files, 'DWG'), 'dwgPalette.files').toBeGreaterThanOrEqual(2);
    expect(files, 'dwgPalette.files').toContain(fixed);
  });
});

describe('Danish Annotate ribbon tab', () => {
  it('is translated and matches the Danish Annotate group on the Home tab', () => {
    const da = daUi as Dict;
    const group = trUi('Annotate', 'da');
    expect(group).toBe('Noter');
    expect(getRibbonTabLabel('annotate', 'da')).toBe(group);
    expect(RIBBON_TAB_DISPLAY_INFO.annotate.labelDa).toBe(group);
    expect(da['tab.annotate']).toBe(group);
    for (const label of [getRibbonTabLabel('annotate', 'da'), da['ribbonTab::Annotate'], da['tab.annotate']]) {
      expect(label).not.toBe('Annotation');
    }
  });
});
