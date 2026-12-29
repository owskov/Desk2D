import { beforeAll, describe, expect, it } from 'vitest';
import { getVisibleHelpArticles, getVisibleHelpVideos, HELP_ARTICLES, HELP_VIDEO_TUTORIALS } from './index';
import { pickAcademyFilm } from './academyMode';
import { APP_LANGUAGES, loadHelpLocale } from './i18n';

// Every F1 Help guide and video ends in clickable command chips, and an Academy command film is matched to the
// running command by its first related command. An entry without related commands is a dead end: the card has
// no chip to try the command, and the film can never be checked against the command it teaches.
//
// Exceptions must name the entry and the reason. Keep this list empty unless an entry really has no command.
const NO_RELATED_COMMANDS: Readonly<Record<string, string>> = {};

interface YoutubeVideo {
  id: string;
  status: string;
  commands?: string[];
}

async function readYoutubeVideos(): Promise<YoutubeVideo[]> {
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
    readFileSync: (file: URL, encoding: 'utf8') => string;
  };
  const raw = readFileSync(new URL('../../../website/content/youtube.json', import.meta.url), 'utf8');
  return (JSON.parse(raw) as { videos: YoutubeVideo[] }).videos;
}

function emptyEntries(entries: ReadonlyArray<{ id: string; commands: readonly string[] | undefined }>): string[] {
  return entries.filter((e) => !(e.id in NO_RELATED_COMMANDS) && (e.commands?.length ?? 0) === 0).map((e) => e.id);
}

describe('Help related commands', () => {
  beforeAll(async () => {
    for (const { code } of APP_LANGUAGES) await loadHelpLocale(code);
  });

  it('lists every exception with a reason and only for entries that exist', () => {
    const ids = new Set([...HELP_ARTICLES.map((a) => a.id), ...HELP_VIDEO_TUTORIALS.map((v) => v.slug)]);
    for (const [id, reason] of Object.entries(NO_RELATED_COMMANDS)) {
      expect(ids.has(id), `exception for unknown entry ${id}`).toBe(true);
      expect(reason.trim().length, `reason for ${id}`).toBeGreaterThan(10);
    }
  });

  it('gives every Help guide and video at least one related command in the catalog', () => {
    expect(emptyEntries(HELP_ARTICLES.map((a) => ({ id: a.id, commands: a.relatedCommands })))).toEqual([]);
    expect(emptyEntries(HELP_VIDEO_TUTORIALS.map((v) => ({ id: v.slug, commands: v.relatedCommands })))).toEqual([]);
  });

  it('keeps a clickable command on every visible guide and video, in Core and Preview, in every app language', () => {
    for (const { code } of APP_LANGUAGES) {
      for (const preview of [false, true]) {
        const where = `${code}, preview ${preview}`;
        const articles = getVisibleHelpArticles(preview).map((a) => ({ id: a.id, commands: a.relatedCommands }));
        const videos = getVisibleHelpVideos(preview, code).map((v) => ({ id: v.slug, commands: v.relatedCommands }));
        expect(emptyEntries(articles), `guides without a command (${where})`).toEqual([]);
        expect(emptyEntries(videos), `videos without a command (${where})`).toEqual([]);
      }
    }
  });

  it('gives every live film on desk2d.com at least one command chip', async () => {
    const live = (await readYoutubeVideos()).filter((v) => v.status === 'live');
    expect(emptyEntries(live.map((v) => ({ id: v.id, commands: v.commands })))).toEqual([]);
  });

  it('links the working drawing film to Smart Dimension, Layout and Plot without taking over their Academy films', () => {
    const film = HELP_VIDEO_TUTORIALS.find((v) => v.slug === 'cmd-workingdrawing');
    expect(film?.relatedCommands).toEqual(['SMARTDIM', 'LAYOUT', 'PLOT']);
    expect(pickAcademyFilm('SMARTDIM', true)?.slug).toBe('cmd-smartdim');
    expect(pickAcademyFilm('SMARTDIM', false)?.slug).toBe('cmd-smartdim');
    expect(pickAcademyFilm('LAYOUT', true)?.slug).toBe('cmd-layout');
    expect(pickAcademyFilm('PLOT', true)?.slug).toBe('cmd-plot');
  });
});
