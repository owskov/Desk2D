import { beforeAll, describe, expect, it } from 'vitest';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trUi, type AppLanguage } from '@core/i18n';
import { camHoleFileButtonText, camTooSmallText } from './camStudioText';
import { formatPrepNumber, stripTrailingDims } from './NestPrepPanel';

const LANGS = SUPPORTED_APP_LANGUAGES as readonly AppLanguage[];

beforeAll(async () => {
  await Promise.all(LANGS.map((l) => loadAppLanguage(l)));
});

const DOUBLED_WORD = /(?<![\p{L}\p{N}_])(\p{L}{2,})\s+\1(?![\p{L}\p{N}_])/giu;

describe('B2 · Nesting status bar uses the same Apply-to-Drawing wording as the button in all 13 languages', () => {
  const EXPECTED_PHRASE: Record<AppLanguage, string> = {
    da: 'Overfør til tegning',
    de: 'Auf Zeichnung anwenden',
    en: 'Apply to Drawing',
    es: 'Aplicar al dibujo',
    fr: 'Appliquer au dessin',
    it: 'Applica al disegno',
    nl: 'Toepassen op tekening',
    no: 'Bruk på tegning',
    pl: 'Zastosuj do rysunku',
    pt: 'Aplicar ao desenho',
    sv: 'Tillämpa på ritning',
    tr: 'Çizime uygula',
    zh: '应用到图纸',
  };

  const STATUS_KEYS = [
    'Preview only — click Apply to Drawing to place',
    'Preview only — click Apply to Drawing to place {count} part(s) across {sheets} sheet(s) · {pct}% utilization ({ms} ms{engine})',
    'Preview only — click Apply to Drawing to place {count} part(s) across {sheets} sheet(s) · {pct}% overall yield ({ms} ms{engine})',
    'Nesting again for the router: {v0} {v1} between the parts. Apply to Drawing replaces the earlier nest ({v2} parts) and its kerf toolpaths.',
  ];

  it('every language names its own button consistently in every Nesting status/note string', () => {
    for (const lang of LANGS) {
      const want = EXPECTED_PHRASE[lang];
      for (const key of STATUS_KEYS) {
        const value = trUi(key, lang);
        expect(value, `${lang} · ${key}`).toContain(want);
      }
      if (lang === 'da') {
        expect(trUi('Apply {count} Part(s) to Drawing', 'da')).toContain('Overfør');
      }
    }
  });
});

describe('B3 · No doubled words in CNC hole-file button or Danish WIRECONNECT prompt', () => {
  it('camHoleFileButtonText has no consecutive duplicate words in any of the 13 languages', () => {
    for (const lang of LANGS) {
      for (const n of [1, 2, 6]) {
        for (const holesOnly of [true, false]) {
          const text = camHoleFileButtonText(n, holesOnly, 3, 'mm', lang);
          expect(text, `${lang} n=${n} holesOnly=${holesOnly}`).not.toMatch(DOUBLED_WORD);
        }
      }
    }
    expect(camHoleFileButtonText(2, true, 3, 'mm', 'da')).toBe('Lav en særskilt fil til de 2 huller med fræseren Ø3 mm');
  });

  it('Danish WIRECONNECT prompt has no doubled "andet andet"', () => {
    const s = trUi('cmd.history::WIRECONNECT: These pins are already connected by {wire}. Pick a different second pin, or press Enter/Esc to finish.', 'da');
    expect(s).not.toMatch(/\bandet\s+andet\b/i);
  });
});

describe('B4 · CNC round holes smaller than the router bit are described as holes, not narrow cutouts', () => {
  const PLURAL_MARKER = /\((?:s|e|en|n|r|er|ke|i|es|x)\)|\/-|bana\/banor|\(e\)n|onderdeel\/onderdelen/u;

  it('describes round holes directly in Danish and English (never as an outline with a narrow cutout)', () => {
    const daRouter2 = camTooSmallText(2, 0, true, 6, 'mm', 'da', true);
    expect(daRouter2).toBe('2 huller er mindre end fræseren Ø6 mm og udelades fra G-koden (en laser- eller plasmafil medtager dem stadig). Brug et mindre værktøj, eller gør dem bredere på tegningen.');
    expect(daRouter2).not.toContain('omrids har en åbning eller udskæring');

    const daCut1 = camTooSmallText(1, 0, false, 6, 'mm', 'da', true);
    expect(daCut1).toBe('1 hul er mindre end værktøjet og skæres IKKE. Brug et mindre værktøj, eller gør det bredere på tegningen.');

    const enRouter2 = camTooSmallText(2, 0, true, 6, 'mm', 'en', true);
    expect(enRouter2).toBe('2 holes are smaller than the Ø6 mm router bit and are left out of the G-code (a laser / plasma file still includes them) — use a smaller bit, or widen them in the drawing.');

    const enCut1 = camTooSmallText(1, 0, false, 6, 'mm', 'en', true);
    expect(enCut1).toBe('1 hole is smaller than the cutter and is NOT cut — use a smaller bit, or widen it in the drawing.');
  });

  it('translates round-hole messages across all 13 languages without placeholders, plural markers or doubled words', () => {
    for (const lang of LANGS) {
      for (const routerOnly of [true, false]) {
        const one = camTooSmallText(1, 0, routerOnly, 6, 'mm', lang, true);
        const two = camTooSmallText(2, 0, routerOnly, 6, 'mm', lang, true);
        const enOne = camTooSmallText(1, 0, routerOnly, 6, 'mm', 'en', true);
        const enTwo = camTooSmallText(2, 0, routerOnly, 6, 'mm', 'en', true);
        for (const text of [one, two]) {
          expect(text, `${lang} router=${routerOnly}`).not.toMatch(PLURAL_MARKER);
          expect(text, `${lang} router=${routerOnly}`).not.toMatch(/\{v\d\}/);
          expect(text, `${lang} router=${routerOnly}`).not.toMatch(DOUBLED_WORD);
        }
        if (lang !== 'en') {
          expect(one, `${lang} 1`).not.toBe(enOne);
          expect(two, `${lang} 2`).not.toBe(enTwo);
        }
      }
    }
  });
});

describe('B5 · Nesting Check-before-cutting shows dimensions once with locale decimal separator', () => {
  it('strips trailing engine dimensions from part labels so Check-before-cutting never repeats them', () => {
    expect(stripTrailingDims('Kontur #1 (200.0×60.0)')).toBe('Kontur #1');
    expect(stripTrailingDims('Kontur #1 (200,0×60,0)')).toBe('Kontur #1');
    expect(stripTrailingDims('Contour #3 (120.5×45.25)')).toBe('Contour #3');
    expect(stripTrailingDims('TitleBlock')).toBe('TitleBlock');
  });

  it('formats numbers with decimal comma in Danish and other comma-decimal languages, and dot in English/Chinese', () => {
    for (const lang of ['da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr'] as const) {
      expect(formatPrepNumber(12.5, 2, lang), lang).toBe('12,5');
      expect(formatPrepNumber(200, 2, lang), lang).toBe('200');
      expect(formatPrepNumber(0.35, 3, lang), lang).toBe('0,35');
    }
    for (const lang of ['en', 'zh'] as const) {
      expect(formatPrepNumber(12.5, 2, lang), lang).toBe('12.5');
      expect(formatPrepNumber(200, 2, lang), lang).toBe('200');
    }
  });
});
