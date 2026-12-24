import { beforeAll, describe, expect, it } from 'vitest';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, formatUi, loadAppLanguage, tUi } from './i18n';
import { formatDrawingFileName } from './appPreferences';
import { agentDrawingTabName, isUntitledDrawingName, nextUntitledDrawingName, untitledDrawingBase } from './untitledDrawing';

// ny-fane-navne-dubletfil-01: a new drawing from "+ New" is named in the user's language, in the default format.
beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
});

describe('name of a new drawing', () => {
  it('uses the catalog base name in all 13 languages, the same word as the Save As placeholder', () => {
    expect(SUPPORTED_APP_LANGUAGES).toHaveLength(13);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const base = untitledDrawingBase(lang);
      expect(UI_TRANSLATIONS[lang]['newDrawing.baseName'], lang).toBeTruthy();
      expect(`${base}1`, lang).toBe(UI_TRANSLATIONS[lang].Drawing1);
      expect(nextUntitledDrawingName([], lang), lang).toBe(`${base}1`);
    }
  });

  it('is "Tegning1.f2d" in Danish and "Drawing1.f2d" in English with the default .f2d format', () => {
    expect(formatDrawingFileName(nextUntitledDrawingName([], 'da'), 'f2d')).toBe('Tegning1.f2d');
    expect(formatDrawingFileName(nextUntitledDrawingName([], 'en'), 'f2d')).toBe('Drawing1.f2d');
  });

  it('skips names already open, case-insensitively', () => {
    expect(nextUntitledDrawingName(['tegning1', 'Tegning2', 'Drawing3'], 'da')).toBe('Tegning3');
    expect(nextUntitledDrawingName(['Tegning1'], 'en')).toBe('Drawing1');
  });

  it('recognises an untitled name from any language, with or without an extension', () => {
    expect(isUntitledDrawingName('Drawing1')).toBe(true);
    expect(isUntitledDrawingName('Tegning12')).toBe(true);
    expect(isUntitledDrawingName('Çizim3')).toBe(true);
    expect(isUntitledDrawingName('图纸2.f2d', ['dwg', 'dxf', 'f2d'])).toBe(true);
    expect(isUntitledDrawingName('Tegning2.dwg', ['dwg', 'dxf', 'f2d'])).toBe(true);
    expect(isUntitledDrawingName('Tegning2.pdf', ['dwg', 'dxf', 'f2d'])).toBe(false);
    expect(isUntitledDrawingName('Tegning')).toBe(false);
    expect(isUntitledDrawingName('Bracket')).toBe(false);
    expect(isUntitledDrawingName('MyDrawing1')).toBe(false);
  });
});

describe('notices about a file that is already open', () => {
  const keys = ['openDuplicate.switched', 'openDuplicate.switchedUnsaved', 'openDuplicate.differs', 'openDuplicate.unknown'];

  it('exist in all 13 languages and name the file (and the new tab) unchanged', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      for (const key of keys) {
        const text = formatUi(tUi(key, lang), { file: 'Bracket.dxf', tab: '3. Bracket.dxf' });
        expect(text, `${lang} ${key}`).toContain('Bracket.dxf');
        expect(text, `${lang} ${key}`).not.toMatch(/\{(file|tab)\}/);
        if (key === 'openDuplicate.differs' || key === 'openDuplicate.unknown') {
          expect(text, `${lang} ${key}`).toContain('3. Bracket.dxf');
        }
        if (lang !== 'en') expect(text, `${lang} ${key}`).not.toBe(formatUi(tUi(key, 'en'), { file: 'Bracket.dxf', tab: '3. Bracket.dxf' }));
      }
      expect(tUi('openDuplicate.openCopy', lang), lang).not.toBe('openDuplicate.openCopy');
    }
  });
});

// bank-f-052-01: a drawing an AI agent opens without a name is named like any other new tab.
describe('name of an unnamed AI agent drawing', () => {
  it('is the next free "+ New" name in every language', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const base = untitledDrawingBase(lang);
      expect(agentDrawingTabName('Drawing1', undefined, [], lang), lang).toBe(`${base}1`);
      expect(agentDrawingTabName('Drawing1', undefined, [`${base}1`], lang), lang).toBe(`${base}2`);
    }
    expect(agentDrawingTabName('Drawing1', undefined, [], 'da')).toBe('Tegning1');
    expect(agentDrawingTabName('Drawing1', undefined, [], 'de')).toBe('Zeichnung1');
  });

  it('keeps a name the agent chose and the name of a file it opened', () => {
    expect(agentDrawingTabName('Bracket', undefined, [], 'da')).toBeNull();
    expect(agentDrawingTabName('Drawing1', 'Drawing1.dxf', [], 'da')).toBeNull();
    expect(agentDrawingTabName('Drawing1', 'plan.dwg', [], 'da')).toBeNull();
  });
});
