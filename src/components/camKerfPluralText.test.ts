import { beforeAll, describe, expect, it } from 'vitest';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, type AppLanguage } from '@core/i18n';
import { camKerfReadyText, camKerfRemovedText } from './camStudioText';

// CAM Studio step 3 messages with a count. 1 has its own catalog key and every other count the plural key, so no
// language shows "1 yderbaner" or "(s)" style plural markers.
const LANGS = SUPPORTED_APP_LANGUAGES as readonly AppLanguage[];
beforeAll(async () => {
  await Promise.all(LANGS.map((l) => loadAppLanguage(l)));
});

const PLURAL_MARKER = /\((?:s|e|en|n|r|er|ke|i|es|x)\)|\/-|bana\/banor|\(e\)n/u;

const samples = (lang: AppLanguage) => [
  camKerfRemovedText(1, 3, 'mm', lang),
  camKerfRemovedText(2, 3, 'mm', lang),
  camKerfReadyText('CAM_KERF', 1, 1, 0, lang),
  camKerfReadyText('CAM_KERF', 1, 1, 1, lang),
  camKerfReadyText('CAM_KERF', 2, 0, 0, lang),
  camKerfReadyText('CAM_KERF', 2, 3, 2, lang),
];

describe('CAM Studio kerf messages: singular and plural', () => {
  it('words 1 and more correctly in English', () => {
    expect(camKerfRemovedText(1, 3, 'mm', 'en')).toBe('Removed 1 earlier kerf path — no outline in scope fits the 3 mm cutter.');
    expect(camKerfRemovedText(2, 3, 'mm', 'en')).toBe('Removed 2 earlier kerf paths — no outline in scope fits the 3 mm cutter.');
    expect(camKerfReadyText('CAM_KERF', 1, 1, 1, 'en'))
      .toBe('Kerf toolpaths ready on layer CAM_KERF: 1 outer and 1 hole, 1 earlier path replaced. Step 4 now cuts these paths.');
    expect(camKerfReadyText('CAM_KERF', 2, 3, 2, 'en'))
      .toBe('Kerf toolpaths ready on layer CAM_KERF: 2 outer and 3 holes, 2 earlier paths replaced. Step 4 now cuts these paths.');
    expect(camKerfReadyText('CAM_KERF', 2, 0, 0, 'en'))
      .toBe('Kerf toolpaths ready on layer CAM_KERF: 2 outer and 0 holes. Step 4 now cuts these paths.');
  });

  it('words 1 and more correctly in Danish', () => {
    expect(camKerfRemovedText(1, 3, 'mm', 'da')).toBe('Fjernede 1 tidligere bane. Ingen omrids passer til værktøjet på 3 mm.');
    expect(camKerfRemovedText(2, 3, 'mm', 'da')).toBe('Fjernede 2 tidligere baner. Ingen omrids passer til værktøjet på 3 mm.');
    expect(camKerfReadyText('CAM_KERF', 1, 1, 0, 'da')).toBe('Trin 4 bruger banerne på laget CAM_KERF, 1 yderbane og 1 hulbane.');
    expect(camKerfReadyText('CAM_KERF', 1, 1, 1, 'da'))
      .toBe('Trin 4 bruger banerne på laget CAM_KERF, 1 yderbane og 1 hulbane. Erstatter 1 tidligere bane.');
    expect(camKerfReadyText('CAM_KERF', 2, 3, 2, 'da'))
      .toBe('Trin 4 bruger banerne på laget CAM_KERF, 2 yderbaner og 3 hulbaner. Erstatter 2 tidligere baner.');
    expect(camKerfReadyText('CAM_KERF', 2, 0, 0, 'da')).toBe('Trin 4 bruger banerne på laget CAM_KERF, 2 yderbaner og 0 hulbaner.');
  });

  it('has no plural markers, no placeholders and no English in any language', () => {
    const en = samples('en');
    for (const lang of LANGS) {
      const texts = samples(lang);
      texts.forEach((text, i) => {
        expect(text, `${lang} #${i}`).not.toMatch(PLURAL_MARKER);
        expect(text, `${lang} #${i}`).not.toMatch(/\{v\d\}/);
        expect(text, `${lang} #${i}`).toContain(i < 2 ? '3 mm' : 'CAM_KERF');
        if (lang !== 'en') expect(text, `${lang} #${i}`).not.toBe(en[i]);
      });
    }
  });
});
