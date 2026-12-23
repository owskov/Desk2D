import { describe, expect, it } from 'vitest';
import { COMMAND_CATALOG } from './commands';
import { FEATURE_REGISTRY } from './featureRegistry';
import { HELP_VIDEO_TUTORIALS, type HelpVideoTutorial } from './helpContent';

// Every film's summary, keywords and requirements must describe that film's own commands or task,
// never text copied from another film (for example LASERCLEAN text on the OFFSET film). The check is
// deliberately loose: a field passes when it names one of the film's own commands or shares a word
// with the film's title or with the catalog label/description of its commands.

type Film = Pick<HelpVideoTutorial, 'slug' | 'title' | 'summary' | 'keywords' | 'relatedCommands' | 'requiresFeatures'>;

interface YoutubeVideo {
  id: string;
  slug?: string;
  status: string;
  commands?: string[];
  en?: { title?: string; summary?: string };
  da?: { title?: string; summary?: string };
}

interface HelpBundle {
  videos?: Record<string, { title?: string; summary?: string; keywords?: string[] }>;
}

const CANONICAL = new Map<string, string>();
for (const c of COMMAND_CATALOG) CANONICAL.set(c.name, c.name);
for (const c of COMMAND_CATALOG) for (const a of c.aliases) if (!CANONICAL.has(a)) CANONICAL.set(a, c.name);
const CATALOG = new Map(COMMAND_CATALOG.map((c) => [c.name, c]));

/** Drafting aids that any summary may mention while drawing, whatever the film is about. */
const DRAFTING_AIDS = new Set(['OSNAP', 'ORTHO', 'OTRACK', 'POLAR', 'SNAP', 'GRID']);
const STOP_WORDS = new Set([
  'video', 'youtube', 'tutorial', 'guide', 'film', 'command', 'kommando', 'with', 'from', 'into', 'your',
  'that', 'this', 'then', 'than', 'them', 'each', 'every', 'only', 'more', 'make', 'create', 'desk2d',
]);

/** Commands written in capitals in a text (exact command names; aliases are too ambiguous in prose). */
function namedCommands(text: string): Set<string> {
  const found = new Set<string>();
  for (const m of text.matchAll(/\b[A-Z][A-Z0-9]+\b/g)) if (CATALOG.has(m[0])) found.add(m[0]);
  return found;
}

/** Five-letter word stems, so "chamfers" matches "chamfer" and "dimensions" matches "dimension". */
function stems(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (w.length >= 4 && !STOP_WORDS.has(w)) out.add(w.slice(0, 5));
  }
  return out;
}

/** How many catalog descriptions use each stem: common CAD words such as "lines" say nothing about a film. */
const DESCRIPTION_STEM_COUNT = new Map<string, number>();
for (const c of COMMAND_CATALOG) {
  for (const s of stems(c.description)) DESCRIPTION_STEM_COUNT.set(s, (DESCRIPTION_STEM_COUNT.get(s) ?? 0) + 1);
}
const MAX_DESCRIPTION_STEM_COUNT = 3;

function vocabulary(film: Film): Set<string> {
  const vocab = stems([film.title, ...film.relatedCommands].join(' '));
  for (const name of film.relatedCommands) {
    const meta = CATALOG.get(name);
    if (!meta) continue;
    for (const s of stems([meta.label, ...meta.aliases].join(' '))) vocab.add(s);
    for (const s of stems(meta.description)) {
      if ((DESCRIPTION_STEM_COUNT.get(s) ?? 0) <= MAX_DESCRIPTION_STEM_COUNT) vocab.add(s);
    }
  }
  return vocab;
}

function relatesToFilm(text: string, film: Film): boolean {
  const own = new Set(film.relatedCommands);
  for (const m of text.matchAll(/\b[A-Z][A-Z0-9]+\b/g)) {
    if (own.has(CANONICAL.get(m[0]) ?? '')) return true;
  }
  const vocab = vocabulary(film);
  return [...stems(text)].some((s) => vocab.has(s));
}

/** A keyword that is exactly a command name (aliases such as "del" or "el" are ordinary words in other languages). */
function keywordCommand(keyword: string): string | undefined {
  const upper = keyword.trim().toUpperCase();
  return CATALOG.has(upper) ? upper : undefined;
}

/** Problems that show a field belongs to another film. Empty when the metadata fits the film. */
function filmMetadataProblems(film: Film): string[] {
  const problems: string[] = [];
  const own = new Set(film.relatedCommands);
  if (!relatesToFilm(film.summary, film)) {
    problems.push(`summary names none of ${film.relatedCommands.join(', ') || 'its commands'} and shares no word with "${film.title}"`);
  }
  const foreignInSummary = [...namedCommands(film.summary)].filter((c) => !own.has(c) && !DRAFTING_AIDS.has(c));
  if (foreignInSummary.length > 0 && ![...namedCommands(film.summary)].some((c) => own.has(c))) {
    problems.push(`summary is about ${foreignInSummary.join(', ')}`);
  }
  if (!film.keywords.some((k) => own.has(CANONICAL.get(k.trim().toUpperCase()) ?? '') || relatesToFilm(k, film))) {
    problems.push(`no keyword names ${film.relatedCommands.join(', ') || 'its commands'} or a word from "${film.title}"`);
  }
  for (const group of film.requiresFeatures ?? []) {
    const spec = FEATURE_REGISTRY.find((f) => f.id === group);
    if (!spec) {
      problems.push(`requires unknown feature group ${group}`);
    } else if (!spec.commands.some((c) => own.has(c))) {
      problems.push(`requires ${group} (${spec.commands.join(', ')}) but the film shows ${film.relatedCommands.join(', ')}`);
    }
  }
  return problems;
}

/** A translated entry may not bring in commands that neither the film nor its English text uses. */
function translationProblems(film: Film, tr: { summary?: string; keywords?: string[] }): string[] {
  const problems: string[] = [];
  const own = new Set(film.relatedCommands);
  const english = namedCommands(film.summary);
  const translated = namedCommands(tr.summary ?? '');
  const foreign = [...translated].filter((c) => !own.has(c) && !english.has(c) && !DRAFTING_AIDS.has(c));
  if (foreign.length > 0) problems.push(`summary names ${foreign.join(', ')}`);
  if ([...english].some((c) => own.has(c)) && tr.summary && ![...translated].some((c) => own.has(c))) {
    problems.push(`summary names none of ${[...english].filter((c) => own.has(c)).join(', ')}`);
  }
  const englishKeywordCommands = new Set(film.keywords.map(keywordCommand).filter(Boolean));
  const foreignKeywords = (tr.keywords ?? []).filter((k) => {
    const c = keywordCommand(k);
    return c !== undefined && !own.has(c) && !englishKeywordCommands.has(c);
  });
  if (foreignKeywords.length > 0) problems.push(`keywords name other commands: ${foreignKeywords.join(', ')}`);
  return problems;
}

async function readRepoFile(fromRoot: string): Promise<string> {
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
    readFileSync: (file: URL, encoding: 'utf8') => string;
  };
  return readFileSync(new URL(`../../../${fromRoot}`, import.meta.url), 'utf8');
}

const HELP_LOCALES = ['da', 'de', 'en', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'] as const;

function redirectSlug(v: YoutubeVideo): string {
  return String(v.slug || v.id || '')
    .trim()
    .toLowerCase()
    .replace(/^minute-/, '')
    .replace(/-3min$/, '');
}

function filmBySlug(slug: string): HelpVideoTutorial {
  const film = HELP_VIDEO_TUTORIALS.find((v) => v.slug === slug);
  if (!film) throw new Error(`no Help film ${slug}`);
  return film;
}

describe('Help film metadata belongs to the film itself', () => {
  it('flags the reported mix-up: LASERCLEAN summary, keywords and requirement on the OFFSET film', () => {
    const offset = filmBySlug('offset');
    const laserclean = filmBySlug('laserclean');
    const mixed: Film = {
      ...offset,
      summary: laserclean.summary,
      keywords: laserclean.keywords,
      requiresFeatures: laserclean.requiresFeatures,
    };
    const problems = filmMetadataProblems(mixed);
    expect(problems.some((p) => p.startsWith('summary'))).toBe(true);
    expect(problems.some((p) => p.startsWith('no keyword'))).toBe(true);
    expect(problems.some((p) => p.startsWith('requires dxf_laser_cleanup'))).toBe(true);
    expect(filmMetadataProblems(offset)).toEqual([]);
    expect(filmMetadataProblems(laserclean)).toEqual([]);
  });

  it('gives OFFSET films an OFFSET summary, OFFSET keywords and no Preview requirement', () => {
    for (const slug of ['offset', 'cmd-offset']) {
      const film = filmBySlug(slug);
      expect(film.relatedCommands, slug).toContain('OFFSET');
      expect(film.summary, slug).toMatch(/offset/i);
      expect(film.summary, slug).not.toMatch(/laser/i);
      expect(film.keywords, slug).toContain('offset');
      expect(film.keywords.some((k) => /laser/i.test(k)), slug).toBe(false);
      expect(film.requiresFeatures, slug).toBeUndefined();
    }
  });

  it('checks every film in the F1 Help catalog', () => {
    const failures = HELP_VIDEO_TUTORIALS.flatMap((film) =>
      filmMetadataProblems(film).map((p) => `${film.slug}: ${p}`),
    );
    expect(failures).toEqual([]);
  });

  it('checks every translated film in the Help language files', async () => {
    const failures: string[] = [];
    for (const lang of HELP_LOCALES) {
      const bundle = JSON.parse(await readRepoFile(`src/locales/help/${lang}.json`)) as HelpBundle;
      for (const [slug, tr] of Object.entries(bundle.videos ?? {})) {
        const film = HELP_VIDEO_TUTORIALS.find((v) => v.slug === slug);
        if (!film) {
          failures.push(`${lang}/${slug}: no such Help film`);
          continue;
        }
        for (const p of translationProblems(film, tr)) failures.push(`${lang}/${slug}: ${p}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('checks every live film text on desk2d.com (website/content/youtube.json)', async () => {
    const youtube = JSON.parse(await readRepoFile('website/content/youtube.json')) as { videos: YoutubeVideo[] };
    const failures: string[] = [];
    for (const v of youtube.videos.filter((x) => x.status === 'live')) {
      const film = HELP_VIDEO_TUTORIALS.find((f) => f.slug === redirectSlug(v));
      if (!film) continue; // helpVideoSync.test.ts reports missing films
      const site: Film = { ...film, relatedCommands: v.commands ?? [] };
      if (!relatesToFilm(v.en?.title ?? '', film)) failures.push(`${v.id}: en title "${v.en?.title}" does not match "${film.title}"`);
      for (const lang of ['en', 'da'] as const) {
        const text = v[lang];
        if (!text?.summary) {
          failures.push(`${v.id}: ${lang} summary missing`);
          continue;
        }
        // The Danish site text often describes the task without command names; its commands are checked below.
        if (lang === 'en' && !relatesToFilm(text.summary, site)) {
          failures.push(`${v.id}: en summary does not describe ${site.relatedCommands.join(', ') || `"${film.title}"`}`);
        }
        const foreign = [...namedCommands(text.summary)].filter(
          (c) => !site.relatedCommands.includes(c) && !film.relatedCommands.includes(c) && !DRAFTING_AIDS.has(c) && !namedCommands(film.summary).has(c),
        );
        if (foreign.length > 0) failures.push(`${v.id}: ${lang} summary names ${foreign.join(', ')}`);
      }
    }
    expect(failures).toEqual([]);
  });
});
