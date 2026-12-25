import { beforeAll, describe, expect, it } from 'vitest';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, type AppLanguage } from '@core/i18n';
import { camChooseDrillCycleText, camHiddenKerfText, camStaleKerfText, camTooSmallText } from './camStudioText';

// CAM Studio messages with a count of kerf paths, drill points, holes/slots or parts. 1 has its own catalog key and
// every other count the plural key, so no language shows "1 kompenserede baner", "1 borepunkter" or "(s)" markers.
const LANGS = SUPPORTED_APP_LANGUAGES as readonly AppLanguage[];
beforeAll(async () => {
  await Promise.all(LANGS.map((l) => loadAppLanguage(l)));
});

const PLURAL_MARKER = /\((?:s|e|en|n|r|er|ke|i|es|x)\)|\/-|bana\/banor|\(e\)n|onderdeel\/onderdelen/u;

/** [name, text for 1, text for 2]. */
const pairs = (lang: AppLanguage): [string, string, string][] => [
  ['stale', camStaleKerfText(1, lang), camStaleKerfText(2, lang)],
  ['hidden', camHiddenKerfText(1, 'CAM_KERF', lang), camHiddenKerfText(2, 'CAM_KERF', lang)],
  ['drill', camChooseDrillCycleText(1, lang), camChooseDrillCycleText(2, lang)],
  ['holes', camTooSmallText(1, 0, false, 6, 'mm', lang), camTooSmallText(2, 0, false, 6, 'mm', lang)],
  ['parts', camTooSmallText(0, 1, false, 6, 'mm', lang), camTooSmallText(0, 2, false, 6, 'mm', lang)],
  ['router holes', camTooSmallText(1, 0, true, 6, 'mm', lang), camTooSmallText(2, 0, true, 6, 'mm', lang)],
  ['round holes', camTooSmallText(1, 0, false, 6, 'mm', lang, true), camTooSmallText(2, 0, false, 6, 'mm', lang, true)],
  ['router round holes', camTooSmallText(1, 0, true, 6, 'mm', lang, true), camTooSmallText(2, 0, true, 6, 'mm', lang, true)],
  ['router parts', camTooSmallText(0, 1, true, 6, 'mm', lang), camTooSmallText(0, 2, true, 6, 'mm', lang)],
  ['both', camTooSmallText(1, 1, false, 6, 'mm', lang), camTooSmallText(2, 2, false, 6, 'mm', lang)],
  ['router both', camTooSmallText(1, 1, true, 6, 'mm', lang), camTooSmallText(2, 2, true, 6, 'mm', lang)],
];

describe('CAM Studio counts: singular and plural', () => {
  it('words 1 and more correctly in English', () => {
    expect(camStaleKerfText(1, 'en')).toBe('1 kerf toolpath is out of date (the outline changed after step 3, e.g. dog-bones added). Apply step 3 again.');
    expect(camStaleKerfText(3, 'en')).toBe('3 kerf toolpaths are out of date (the outline changed after step 3, e.g. dog-bones added). Apply step 3 again.');
    expect(camHiddenKerfText(1, 'CAM_KERF', 'en')).toBe('1 kerf toolpath is on a hidden CAM_KERF layer and is ignored — show the layer to use it.');
    expect(camHiddenKerfText(2, 'CAM_KERF', 'en')).toBe('2 kerf toolpaths are on a hidden CAM_KERF layer and are ignored — show the layer to use them.');
    expect(camChooseDrillCycleText(1, 'en')).toBe('The selection holds 1 drill point: choose a Drill cycle (G81 / G83) in step 4 to drill it.');
    expect(camChooseDrillCycleText(4, 'en')).toBe('The selection holds 4 drill points: choose a Drill cycle (G81 / G83) in step 4 to drill them.');
    expect(camTooSmallText(1, 0, false, 6, 'mm', 'en')).toBe('1 hole or slot is narrower than the cutter and is NOT cut — use a smaller bit, or widen it in the drawing.');
    expect(camTooSmallText(0, 2, false, 6, 'mm', 'en'))
      .toBe('2 parts with a narrow notch are narrower than the cutter and are NOT cut — use a smaller bit, or widen them in the drawing.');
    expect(camTooSmallText(1, 1, true, 6, 'mm', 'en')).toBe('1 hole or slot and 1 part with a narrow notch are narrower than the Ø6 mm router bit and are left out of the G-code (a laser / plasma file still includes them) — use a smaller bit, or widen them in the drawing.');
    expect(camTooSmallText(0, 1, true, 6, 'mm', 'en')).toBe('1 part with a narrow notch is narrower than the Ø6 mm router bit and is left out of the G-code (a laser / plasma file still includes it) — use a smaller bit, or widen it in the drawing.');
  });

  it('words 1 and more correctly in Danish', () => {
    expect(camStaleKerfText(1, 'da')).toBe('Omridset er ændret for 1 kompenseret bane. Beregn banerne igen i trin 3.');
    expect(camStaleKerfText(2, 'da')).toBe('Omridset er ændret for 2 kompenserede baner. Beregn banerne igen i trin 3.');
    expect(camHiddenKerfText(1, 'CAM_KERF', 'da')).toBe('1 kompenseret bane er skjult på laget CAM_KERF. Vis laget for at bruge den.');
    expect(camHiddenKerfText(2, 'CAM_KERF', 'da')).toBe('2 kompenserede baner er skjult på laget CAM_KERF. Vis laget for at bruge dem.');
    expect(camChooseDrillCycleText(1, 'da')).toBe('Der er valgt 1 borepunkt. Vælg en borecyklus (G81 eller G83) i trin 4.');
    expect(camChooseDrillCycleText(2, 'da')).toBe('Der er valgt 2 borepunkter. Vælg en borecyklus (G81 eller G83) i trin 4.');
    expect(camTooSmallText(1, 0, true, 6, 'mm', 'da')).toBe('1 hul/slids er smallere end fræseren Ø6 mm og udelades fra G-koden (en laser- eller plasmafil medtager det stadig). Brug et mindre værktøj, eller gør det bredere på tegningen.');
    expect(camTooSmallText(1, 0, true, 6, 'mm', 'da', true)).toBe('1 hul er mindre end fræseren Ø6 mm og udelades fra G-koden (en laser- eller plasmafil medtager det stadig). Brug et mindre værktøj, eller gør det bredere på tegningen.');
    expect(camTooSmallText(0, 1, false, 6, 'mm', 'da')).toBe('1 emne med en smal udskæring er smallere end værktøjet og skæres IKKE. Brug et mindre værktøj, eller gør det bredere på tegningen.');
    expect(camTooSmallText(1, 1, false, 6, 'mm', 'da')).toBe('1 hul/slids og 1 emne med en smal udskæring er smallere end værktøjet og skæres IKKE. Brug et mindre værktøj, eller gør dem bredere på tegningen.');
  });

  it('has no plural markers, no placeholders and no English in any language, and 1 reads differently from 2', () => {
    const en = pairs('en');
    for (const lang of LANGS) {
      pairs(lang).forEach(([name, one, two], i) => {
        for (const text of [one, two]) {
          expect(text, `${lang} ${name}`).not.toMatch(PLURAL_MARKER);
          expect(text, `${lang} ${name}`).not.toMatch(/\{v\d\}/);
          if (lang !== 'en') expect(text, `${lang} ${name}`).not.toBe(text === one ? en[i][1] : en[i][2]);
        }
        expect(one, `${lang} ${name}`).toMatch(/(^|\D)1(\D|$)/);
        // Chinese and Turkish do not inflect a noun after a number, so 1 may read like 2 with the number changed.
        if (lang !== 'zh' && lang !== 'tr') expect(one, `${lang} ${name}`).not.toBe(two.replace(/(^|\D)2(?=\D|$)/g, '$11'));
      });
    }
  });
});
