import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine, commandOptionLabel, commandPrompt } from './commandDisplay';
import { ISOLINK_MODE_NAMES, ISOLINK_TEXT, isoLinkDisplayText, isoLinkShowsOnDrawing, isoLinkText, type IsoLinkTextId } from './isoLinkText';
import { loadAppLanguage, UI_TRANSLATIONS, type AppLanguage } from './i18n';

const LANGS = Object.keys(UI_TRANSLATIONS).filter((l) => l !== 'en') as AppLanguage[];

/** Sample values for every placeholder a template uses. */
function sample(id: IsoLinkTextId, n: number): Record<string, string | number> {
  const t = ISOLINK_TEXT[id];
  const p: Record<string, string | number> = {};
  if (t.includes('{mode}')) p.mode = 'Iso Left';
  if (/\{n[|}]/.test(t)) p.n = n;
  if (/\{total[|}]/.test(t)) p.total = n + 2;
  if (t.includes('{r}')) p.r = 31.8;
  if (t.includes('{types}')) p.types = 'hatch, image';
  if (t.includes('{input}')) p.input = 'SIDE';
  if (t.includes('{k}')) p.k = n + 1;
  if (t.includes('{type}')) p.type = 'hatch';
  return p;
}

describe('ISOLINK texts in every UI language', () => {
  beforeAll(async () => {
    await Promise.all(LANGS.map((l) => loadAppLanguage(l)));
  });

  it('English rendering picks the singular or plural word and leaves no placeholder', () => {
    expect(isoLinkText('selected', { n: 1 })).toBe('ISOLINK: 1 original selected. Choose a projection — the view stays linked to them.');
    expect(isoLinkText('selected', { n: 3 })).toBe('ISOLINK: 3 originals selected. Choose a projection — the view stays linked to them.');
    expect(isoLinkText('removeHighlighted', { n: 1 })).toMatch(/^ISOLINK: 1 original of the view is highlighted\./);
    for (const id of Object.keys(ISOLINK_TEXT) as IsoLinkTextId[]) {
      for (const n of [1, 2, 5]) expect(isoLinkText(id, sample(id, n))).not.toMatch(/[{}]/);
    }
  });

  it.each(LANGS)('%s: every prompt and message is translated with its live values', (lang) => {
    for (const id of Object.keys(ISOLINK_TEXT) as IsoLinkTextId[]) {
      for (const n of [1, 2, 5, 12, 22]) {
        const params = sample(id, n);
        const en = isoLinkText(id, params);
        const shown = isoLinkDisplayText(en, lang);
        expect(shown, `${lang} ${id}`).not.toBeNull();
        expect(shown, `${lang} ${id}`).not.toBe(en);
        expect(shown, `${lang} ${id}`).not.toMatch(/[{}]/);
        expect(shown!.startsWith('ISOLINK')).toBe(true);
        if (params.n !== undefined) expect(shown).toContain(String(params.n));
        if (params.r !== undefined) expect(shown).toContain('31.8');
        if (params.input !== undefined) expect(shown).toContain('SIDE');
        if (params.mode !== undefined) expect(shown).toContain(commandOptionLabel('Iso Left', 'ISOLINK', lang));
      }
    }
  });

  it('Danish shows the prompts, messages, chips and the localized tab name', () => {
    expect(commandPrompt({ prompt: isoLinkText('modePrompt', { n: 6 }) }, 'da'))
      .toBe('ISOLINK (6 originaler): Vælg projektion til den linkede visning (Enter = Iso top):');
    expect(commandPrompt({ prompt: isoLinkText('managePrompt', { mode: 'Iso Top', n: 1 }) }, 'da'))
      .toBe('ISOLINK (Iso top-visning, 1 original):');
    expect(commandHistoryLine(isoLinkText('blocked'), 'da')).toContain('fanen Udvidet > Linket iso-visning');
    expect(commandHistoryLine(isoLinkText('blocked'), 'da')).not.toContain('Vælg visning');
    expect(commandHistoryLine(isoLinkText('copyPlain', { n: 8 }), 'da'))
      .toBe('ISOLINK: 8 kopierede objekter er almindelig geometri — kun den oprindelige iso-visning er stadig linket.');
    expect(commandHistoryLine(isoLinkText('copyPlain', { n: 5 }), 'pl')).toMatch(/^ISOLINK: 5 skopiowanych obiektów jest/);
    expect(commandHistoryLine(isoLinkText('broken', { n: 6 }), 'da')).toMatch(/^ISOLINK: Linket er brudt — visningens 6 objekter/);
    for (const label of [...ISOLINK_MODE_NAMES, 'Switch projection', 'Add originals', 'Remove originals', 'Select originals', 'Select view', 'Break link', 'Beside originals']) {
      for (const lang of LANGS) expect(UI_TRANSLATIONS[lang]?.[`option::${label}`], `${lang} ${label}`).toBeTruthy();
    }
  });

  it('Polish uses its three count forms', () => {
    const pl = (n: number) => isoLinkDisplayText(isoLinkText('ghost', { mode: 'Iso Top', n }), 'pl');
    expect(pl(1)).toContain('(1 oryginał)');
    expect(pl(3)).toContain('(3 oryginały)');
    expect(pl(5)).toContain('(5 oryginałów)');
    expect(pl(22)).toContain('(22 oryginały)');
  });

  it('leaves other commands and English alone', () => {
    expect(isoLinkDisplayText('LINE Specify first point:', 'da')).toBeNull();
    expect(isoLinkDisplayText(isoLinkText('staysLinked'), 'en')).toBeNull();
    expect(commandPrompt({ prompt: isoLinkText('staysLinked') }, 'en')).toBe('ISOLINK: The view stays linked.');
  });
});

describe('ISOLINK messages shown on the drawing', () => {
  it('a deleted original, a new hole outside the view, a plain copy and a loop are shown on the drawing', () => {
    expect(isoLinkShowsOnDrawing(isoLinkText('originalsDropped', { n: 1 }))).toBe(true);
    expect(isoLinkShowsOnDrawing(isoLinkText('originalsDropped', { n: 3 }))).toBe(true);
    expect(isoLinkShowsOnDrawing(isoLinkText('notInView'))).toBe(true);
    expect(isoLinkShowsOnDrawing(isoLinkText('sourcesDeleted'))).toBe(true);
    expect(isoLinkShowsOnDrawing(isoLinkText('copyPlain', { n: 2 }))).toBe(true);
    expect(isoLinkShowsOnDrawing(isoLinkText('cycle'))).toBe(true);
  });

  it('prompts, the refusal with its own actions and other commands stay in the command line only', () => {
    expect(isoLinkShowsOnDrawing(isoLinkText('blocked'))).toBe(false);
    expect(isoLinkShowsOnDrawing(isoLinkText('viewDeleted'))).toBe(false);
    expect(isoLinkShowsOnDrawing(isoLinkText('placed', { mode: 'Iso Top', n: 3 }))).toBe(false);
    expect(isoLinkShowsOnDrawing('ERASE: Deleted 1 object. (Type OOPS to restore.)')).toBe(false);
  });
});
