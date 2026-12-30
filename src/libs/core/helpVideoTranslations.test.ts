import { beforeAll, describe, expect, it } from 'vitest';
import { HELP_VIDEO_TUTORIALS, getVideosForHelpArticle, getVisibleHelpArticles, getVisibleHelpVideos } from './helpContent';
import { pickAcademyFilm } from './academyMode';
import { getHelpFunctions, helpVideoPath } from './helpButtons';
import {
  SUPPORTED_APP_LANGUAGES,
  UI_TRANSLATIONS,
  getLoadedHelpLocale,
  loadAppLanguage,
  loadHelpLocale,
  type AppLanguage,
} from './i18n';

// Every film card in F1 Help, and its title in Academy, has its own title, summary and language note in all 13
// app languages. The text sits either in the film's Help bundle entry (src/locales/help/<lang>.json, `videos`)
// or, for the published guides in helpVideoCatalog.ts, in the UI catalog under `video::<English text>`. Both are
// loaded with the other texts of the language. A film added in English only fails here.

const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
const COMMAND_FILM_TITLE = /^How to Use ([A-Z0-9]+) \(([A-Z0-9]+)\)$/;
const COMMAND_FILM_TEMPLATE = 'video::How to Use {command} ({alias})';
/** Titles never advertise Preview status or name another CAD program. */
const FORBIDDEN_IN_TITLE =
  /\bpreview\b|autocad|bricscad|draftsight|librecad|\bqcad|zwcad|nanocad|solidworks|fusion ?360|corelcad|turbocad|progecad|gstarcad|sketchup/i;

type Field = 'title' | 'summary' | 'langNote';

interface NodeFs {
  readFileSync: (file: URL, encoding: 'utf8') => string;
}
async function nodeFs(): Promise<NodeFs> {
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  return (await import(/* @vite-ignore */ fsModule)) as NodeFs;
}

let verifiedSeconds = new Map<string, number>();
let youtubeIdBySlug = new Map<string, string>();

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.flatMap((l) => [loadAppLanguage(l), loadHelpLocale(l)]));
  const fs = await nodeFs();
  const read = (p: string) => JSON.parse(fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8'));
  const site = read('website/content/youtube.json') as { videos: { id: string; slug?: string; youtubeId?: string }[] };
  const verified = read('website/content/youtube-verified.json') as { videos: Record<string, { seconds: number }> };
  youtubeIdBySlug = new Map(
    site.videos.map((v) => [String(v.slug || v.id).toLowerCase().replace(/^minute-/, '').replace(/-3min$/, ''), v.youtubeId ?? '']),
  );
  verifiedSeconds = new Map(Object.entries(verified.videos).map(([id, v]) => [id, v.seconds]));
});

/** Where a film's text for one field comes from in `lang`, or null when nothing translates it. */
function translationSource(slug: string, field: Field, english: string, lang: AppLanguage): string | null {
  const entry = getLoadedHelpLocale(lang)?.videos?.[slug];
  if (entry?.[field]?.trim()) return `help/${lang}.json videos.${slug}.${field}`;
  const catalog = UI_TRANSLATIONS[lang];
  const key = field === 'title' && COMMAND_FILM_TITLE.test(english) ? COMMAND_FILM_TEMPLATE : `video::${english}`;
  const value = catalog[key];
  if (value?.trim() && value !== english) return `ui/${lang}.json ${key}`;
  return null;
}

describe('film cards in all 13 app languages', () => {
  it.each(SUPPORTED_APP_LANGUAGES)('links SELZERO from Academy, the selection article and its own button in %s', (lang) => {
    for (const showPreviewFeatures of [false, true]) {
      const ctx = { lang, showPreviewFeatures };
      const buttons = new Map(getHelpFunctions(ctx).map(fn => [fn.id, fn]));
      const film = pickAcademyFilm('SELZERO', showPreviewFeatures, lang);
      expect(film?.url).toBe('https://desk2d.com/v/cmd-selzero');
      expect(film?.academyCommand).toBe('SELZERO');
      expect(helpVideoPath(film!, ctx, buttons)?.place.cmd).toBe('SELZERO');
      expect(getVisibleHelpArticles(showPreviewFeatures).some(a => a.id === 'selection-modes')).toBe(true);
      expect(getVideosForHelpArticle('selection-modes', showPreviewFeatures, lang)
        .filter(v => v.academyCommand === 'SELZERO')).toEqual([film]);
      expect(pickAcademyFilm('SELDUPLICATES', showPreviewFeatures, lang)?.slug).not.toBe(film?.slug);
    }
  });

  it('has a title, summary and language note of its own for every film in every language', () => {
    const missing: string[] = [];
    for (const film of HELP_VIDEO_TUTORIALS) {
      for (const field of ['title', 'summary', 'langNote'] as const) {
        const english = film[field];
        if (!english) continue;
        for (const lang of OTHER_LANGS) {
          if (!translationSource(film.slug, field, english, lang)) missing.push(`${lang} ${film.slug}.${field}`);
        }
      }
    }
    expect(missing, `films without a translation:\n${missing.join('\n')}`).toEqual([]);
  });

  it('shows the translated text in F1 Help and Academy, with Preview films both off and on', () => {
    for (const preview of [false, true]) {
      const en = new Map(getVisibleHelpVideos(preview, 'en').map((v) => [v.slug, v]));
      for (const lang of OTHER_LANGS) {
        for (const film of getVisibleHelpVideos(preview, lang)) {
          const source = en.get(film.slug)!;
          expect(film.title, `${lang} ${film.slug} title`).not.toBe(source.title);
          expect(film.summary, `${lang} ${film.slug} summary`).not.toBe(source.summary);
          if (source.langNote) expect(film.langNote, `${lang} ${film.slug} langNote`).not.toBe(source.langNote);
        }
      }
    }
  });

  it('keeps Preview and other CAD programs out of every film title', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      for (const film of getVisibleHelpVideos(true, lang)) {
        expect(film.title, `${lang} ${film.slug}`).not.toMatch(FORBIDDEN_IN_TITLE);
      }
    }
  });

  it('names part names and customers in the Danish batch film titles', () => {
    const da = new Map(getVisibleHelpVideos(true, 'da').map((v) => [v.slug, v.title]));
    expect(da.get('laserclean')).toContain('kundernes DXF-filer');
    expect(da.get('engrave')).toContain('emnenavne');
  });

  it('shows the length YouTube reports for every film, to the second', () => {
    for (const film of HELP_VIDEO_TUTORIALS) {
      const id = youtubeIdBySlug.get(film.slug);
      const secs = id ? verifiedSeconds.get(id) : undefined;
      expect(secs, `${film.slug}: no saved YouTube length`).toBeTypeOf('number');
      const [m, s] = film.duration.split(':').map(Number);
      expect(m * 60 + s, `${film.slug} shows ${film.duration}, YouTube has ${secs} s`).toBe(secs);
    }
  });
});
