import { describe, expect, it } from 'vitest';
import { pickAcademyFilm } from './academyMode';
import { COMMAND_CATALOG, resolveCommandName } from './commands';
import { HELP_VIDEO_TUTORIALS } from './helpContent';
import { HELP_COMMAND_VIDEO_SPECS } from './helpVideoCatalog';

// Every film in F1 Help and Academy Mode must open the right, public video. The chain is
//   command → film (academyCommand) → /v/<slug> → youtubeId (youtube.json, targets.js) → the video on YouTube.
// helpVideoSync.test.ts checks the middle links. This file checks both ends against
// website/content/youtube-verified.json, the saved list of YouTube's own facts (videos.list), offline: a video that
// is private, unlisted, deleted, on another channel or of another length (a youtubeId pasted from the wrong film)
// fails here.

interface YoutubeVideo {
  id: string;
  slug?: string;
  status: string;
  youtubeId?: string;
  duration?: string;
  poster?: string;
  posterSm?: string;
}
interface VerifiedVideo {
  slug: string;
  title: string | null;
  seconds: number | null;
  public: boolean;
  channelId: string | null;
}

/** One-command guides without an academyCommand, each with the reason. */
const NOT_A_COMMAND_GUIDE: Readonly<Record<string, string>> = {
  'cmd-workingdrawing': 'The Working Drawing dialog opens from the Ribbon; WORKINGDRAWING is not a command to start.',
};

interface NodeFs {
  readFileSync: (file: URL, encoding: 'utf8') => string;
  existsSync: (file: URL) => boolean;
}
async function nodeFs(): Promise<NodeFs> {
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  return (await import(/* @vite-ignore */ fsModule)) as NodeFs;
}
const repoUrl = (fromRoot: string) => new URL(`../../../${fromRoot}`, import.meta.url);

/** Same derivation as the /v/ redirect generator in website/build.mjs. */
function redirectSlug(v: YoutubeVideo): string {
  return String(v.slug || v.id || '')
    .trim()
    .toLowerCase()
    .replace(/^minute-/, '')
    .replace(/-3min$/, '');
}

function seconds(duration: string | undefined): number {
  const parts = String(duration ?? '').split(':').map(Number);
  return parts.some((p) => !Number.isFinite(p)) ? Number.NaN : parts.reduce((total, p) => total * 60 + p, 0);
}

async function load() {
  const fs = await nodeFs();
  const youtube = JSON.parse(fs.readFileSync(repoUrl('website/content/youtube.json'), 'utf8')) as {
    channel: { url: string };
    videos: YoutubeVideo[];
  };
  let verified: Record<string, VerifiedVideo> = {};
  if (fs.existsSync(repoUrl('website/content/youtube-verified.json'))) {
    verified = (
      JSON.parse(fs.readFileSync(repoUrl('website/content/youtube-verified.json'), 'utf8')) as {
        videos: Record<string, VerifiedVideo>;
      }
    ).videos;
  }
  const live = new Map(youtube.videos.filter((v) => v.status === 'live').map((v) => [redirectSlug(v), v]));
  const channelId = /\/channel\/([A-Za-z0-9_-]{24})/.exec(youtube.channel.url)?.[1];
  return { fs, live, verified, channelId };
}

const HOW_TO_ADD =
  'once the video is public on YouTube, save its videos.list response and run `npm --prefix website run check:videos -- --import <file>`';

describe('Every Help and Academy film opens the right public video', () => {
  it('points every F1 Help film at a public video on the Desk2D channel with the right length', async () => {
    const { live, verified, channelId } = await load();
    expect(channelId).toMatch(/^UC[A-Za-z0-9_-]{22}$/);
    for (const film of HELP_VIDEO_TUTORIALS) {
      const site = live.get(film.slug);
      expect(site, `${film.slug}: no live entry in website/content/youtube.json`).toBeDefined();
      expect(site!.duration, `${film.slug}: duration in youtube.json vs Help`).toBe(film.duration);
      const yt = verified[site!.youtubeId ?? ''];
      expect(yt, `${film.slug} (${site!.youtubeId}) is not in youtube-verified.json: ${HOW_TO_ADD}`).toBeDefined();
      expect(yt.slug, `${site!.youtubeId} verified for another slug`).toBe(film.slug);
      expect(yt.public, `${film.slug} (${site!.youtubeId}) is private, unlisted or deleted on YouTube`).toBe(true);
      expect(yt.channelId, `${film.slug} (${site!.youtubeId}) channel`).toBe(channelId);
      expect(
        Math.abs((yt.seconds ?? Number.NaN) - seconds(film.duration)) <= 1,
        `${film.slug} (${site!.youtubeId}) is ${yt.seconds} s on YouTube but ${film.duration} in Help: wrong film?`,
      ).toBe(true);
    }
  });

  it('keeps youtube-verified.json in step with the live videos', async () => {
    const { live, verified } = await load();
    const liveIds = new Map([...live.values()].map((v) => [v.youtubeId, redirectSlug(v)]));
    for (const [youtubeId, entry] of Object.entries(verified)) {
      expect(liveIds.get(youtubeId), `${youtubeId} (${entry.slug}) is no longer live: ${HOW_TO_ADD}`).toBe(entry.slug);
    }
  });

  it('has a self-hosted poster in both sizes for every live video', async () => {
    const { fs, live } = await load();
    for (const [slug, v] of live) {
      for (const poster of [v.poster, v.posterSm]) {
        // The Academy poster plugin in vite.config.ts silently skips other paths.
        expect(poster, `${slug} poster path`).toMatch(/^\/media\/[a-z0-9-]+\.webp$/);
        expect(fs.existsSync(repoUrl(`website/src${poster}`)), `${slug}: ${poster} exists`).toBe(true);
      }
    }
  });

  it('gives every one-command guide one canonical command, and its YouTube title names that command', async () => {
    const { live, verified } = await load();
    const seen = new Map<string, string>();
    const catalog = new Set(COMMAND_CATALOG.map((c) => c.name));
    // The short single-command NEST guide predates the cmd- series and keeps its published URL.
    const nest = HELP_VIDEO_TUTORIALS.find(v => v.slug === 'nest')!;
    expect(nest.academyCommand).toBe('NEST');
    expect(nest.relatedCommands).toEqual(['NEST']);
    const guides = [...HELP_COMMAND_VIDEO_SPECS, nest];
    for (const spec of guides) {
      if (!spec.academyCommand) {
        expect(NOT_A_COMMAND_GUIDE[spec.slug], `${spec.slug}: set academyCommand or explain why not`).toBeDefined();
        continue;
      }
      const cmd = spec.academyCommand;
      expect(catalog.has(cmd), `${spec.slug}: ${cmd} is not a command`).toBe(true);
      expect(resolveCommandName(cmd), `${spec.slug}: ${cmd} is not the canonical name`).toBe(cmd);
      expect(seen.get(cmd), `${cmd} has two films`).toBeUndefined();
      seen.set(cmd, spec.slug);
      const title = verified[live.get(spec.slug)?.youtubeId ?? '']?.title ?? '';
      expect(new RegExp(`\\b${cmd}\\b`, spec === nest ? 'i' : '').test(title), `${spec.slug}: YouTube title "${title}" does not name ${cmd}`).toBe(true);
    }
    for (const slug of Object.keys(NOT_A_COMMAND_GUIDE)) {
      expect(HELP_COMMAND_VIDEO_SPECS.some((s) => s.slug === slug && !s.academyCommand), slug).toBe(true);
    }
    // Only one-command guides may carry the field.
    for (const film of HELP_VIDEO_TUTORIALS.filter((v) => v.academyCommand)) {
      expect(guides.some((s) => s.slug === film.slug), film.slug).toBe(true);
    }
  });

  it('shows only the film made for a command, for every command and alias, in Core and Preview', () => {
    const typed = COMMAND_CATALOG.flatMap((c) => [c.name, ...c.aliases]);
    for (const showPreview of [false, true]) {
      for (const input of typed) {
        const cmd = resolveCommandName(input) ?? input;
        const film = pickAcademyFilm(cmd, showPreview);
        if (!film) continue;
        expect(film.academyCommand, `${input} → ${cmd} → ${film.slug}`).toBe(cmd);
        expect(film.url).toBe(`https://desk2d.com/v/${film.slug}`);
      }
    }
    for (const [input, slug] of [
      ['L', 'cmd-line'],
      ['REC', 'cmd-rectang'],
      ['DLI', 'cmd-dimlinear'],
      ['AUTODIM', 'cmd-smartdim'],
      ['DT', 'cmd-text'],
      ['CO', 'cmd-copy'],
    ] as const) {
      expect(pickAcademyFilm(resolveCommandName(input) ?? input, false)?.slug, input).toBe(slug);
    }
  });
});
