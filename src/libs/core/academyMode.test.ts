import { describe, expect, it } from 'vitest';
import {
  ACADEMY_MODE_STORAGE_KEY,
  isAcademyIgnoredCommand,
  isAcademyModeActive,
  pickAcademyFilm,
  readAcademyMode,
  readAcademyPanelCollapsed,
  writeAcademyMode,
  writeAcademyPanelCollapsed,
} from './academyMode';
import { getFeatureForCommand, getFeatureSpec, isCommandVisibleInUi, isFeatureEnabled } from './featureRegistry';
import { HELP_ARTICLES, HELP_VIDEO_TUTORIALS, searchHelpContent } from './helpContent';
import { COMMAND_CATALOG } from './commands';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
  };
}

interface NodeFs {
  readFileSync: (file: URL, encoding: 'utf8') => string;
  existsSync: (file: URL) => boolean;
}
async function nodeFs(): Promise<NodeFs> {
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  return (await import(/* @vite-ignore */ fsModule)) as NodeFs;
}
const repoUrl = (fromRoot: string) => new URL(`../../../${fromRoot}`, import.meta.url);

describe('Academy Mode', () => {
  it('is available in Core but stays off until enabled', () => {
    const spec = getFeatureSpec('academy_mode');
    expect(spec.tier).toBe('preview');
    expect(spec.ownerApproved).toBe(true);
    expect(isFeatureEnabled('academy_mode', false)).toBe(true);
    expect(isFeatureEnabled('academy_mode', true)).toBe(true);
    expect(getFeatureForCommand('ACADEMY').id).toBe('academy_mode');
    expect(isCommandVisibleInUi('ACADEMY', false)).toBe(true);
    expect(COMMAND_CATALOG.some((c) => c.name === 'ACADEMY')).toBe(true);

    const store = memoryStorage();
    expect(readAcademyMode(store)).toBe(false);
    expect(readAcademyMode(null)).toBe(false);
    expect(isAcademyModeActive(false, true)).toBe(true);
    expect(isAcademyModeActive(true, false)).toBe(false);
    expect(isAcademyModeActive(true, true)).toBe(true);

    expect(writeAcademyMode(true, store)).toBe(true);
    expect(store.getItem(ACADEMY_MODE_STORAGE_KEY)).toBe('1');
    expect(readAcademyMode(store)).toBe(true);
    expect(writeAcademyMode(false, store)).toBe(false);
    expect(readAcademyMode(store)).toBe(false);

    expect(readAcademyPanelCollapsed(store)).toBe(false);
    writeAcademyPanelCollapsed(true, store);
    expect(readAcademyPanelCollapsed(store)).toBe(true);
  });

  it('shows the LINE film for LINE and the film made for each command first', () => {
    expect(pickAcademyFilm('LINE', true)?.slug).toBe('cmd-line');
    expect(pickAcademyFilm('line', true)?.slug).toBe('cmd-line');
    expect(pickAcademyFilm('OFFSET', true)?.slug).toBe('cmd-offset');
    expect(pickAcademyFilm('CHAMFER', true)?.slug).toBe('cmd-chamfer');
    expect(pickAcademyFilm('MIRROR', true)?.slug).toBe('cmd-mirror');
    // Every one-command guide ("How to Use X") is the film for the command named in its academyCommand field.
    for (const film of HELP_VIDEO_TUTORIALS.filter((v) => v.academyCommand)) {
      const cmd = film.academyCommand!;
      expect(pickAcademyFilm(cmd, true)?.slug, `${cmd}`).toBe(film.slug);
    }
  });

  it('shows the short nesting tutorial, not a workflow or the longer deep dive', () => {
    for (const preview of [false, true]) {
      const film = pickAcademyFilm('NEST', preview, 'da');
      expect(film?.slug).toBe('nest');
      expect(film?.relatedCommands).toEqual(['NEST']);
    }
  });

  it('picks the film by its academyCommand field, not by the order of related commands (F-043)', () => {
    // The working drawing film lists SMARTDIM first, but it is not the Smart Dimension guide.
    const workingDrawing = HELP_VIDEO_TUTORIALS.find((v) => v.slug === 'cmd-workingdrawing');
    expect(workingDrawing?.relatedCommands[0]).toBe('SMARTDIM');
    expect(workingDrawing?.academyCommand).toBeUndefined();
    expect(pickAcademyFilm('SMARTDIM', true)?.slug).toBe('cmd-smartdim');
    // LINE lists ORTHO too, so ORTHO must not show the LINE film.
    expect(HELP_VIDEO_TUTORIALS.find((v) => v.slug === 'cmd-line')?.relatedCommands).toContain('ORTHO');
    expect(pickAcademyFilm('ORTHO', true)).toBeNull();
  });

  it('takes every film from the F1 Help catalog and has a self-hosted poster for it', async () => {
    const fs = await nodeFs();
    const youtube = JSON.parse(fs.readFileSync(repoUrl('website/content/youtube.json'), 'utf8')) as {
      videos: Array<{ id: string; status: string; posterSm?: string }>;
    };
    const slugs = new Set(HELP_VIDEO_TUTORIALS.map((v) => v.slug));
    const posters = new Map<string, string>();
    for (const v of youtube.videos) {
      if (v.status !== 'live' || !v.posterSm) continue;
      posters.set(v.id.replace(/^minute-/, '').replace(/-3min$/, ''), v.posterSm);
    }
    const commands = new Set(HELP_VIDEO_TUTORIALS.flatMap((v) => v.relatedCommands));
    for (const cmd of commands) {
      const film = pickAcademyFilm(cmd, true);
      if (!film) continue;
      expect(slugs.has(film.slug)).toBe(true);
      expect(film.url).toBe(`https://desk2d.com/v/${film.slug}`);
      const poster = posters.get(film.slug);
      expect(poster, `poster for ${film.slug}`).toMatch(/^\/media\/[a-z0-9-]+\.webp$/);
      expect(fs.existsSync(repoUrl(`website/src${poster!}`)), `${poster} exists`).toBe(true);
    }
  });

  it('never shows a task film that only uses the command (User Test r1 B4)', () => {
    // The tour uses ZOOM and the LINE guide mentions ORTHO. Neither is a dedicated guide.
    for (const cmd of ['ZOOM', 'ORTHO']) {
      expect(pickAcademyFilm(cmd, true), cmd).toBeNull();
    }
    // Commands that now have their own command guide open that guide directly.
    for (const [cmd, slug] of [
      ['CIRCLE', 'cmd-circle'],
      ['JOIN', 'cmd-join'],
      ['EXPLODE', 'cmd-explode'],
      ['FILLET', 'cmd-fillet'],
      ['DIST', 'cmd-dist'],
      ['INSERT', 'cmd-insert'],
      ['DIMANGULAR', 'cmd-dimangular'],
      ['ARC', 'cmd-arc'],
      ['ROTATE', 'cmd-rotate'],
      ['AREA', 'cmd-area'],
      ['TRIM', 'cmd-trim'],
      ['POLYGON', 'cmd-polygon'],
      ['ID', 'cmd-id'],
      ['LAYER', 'cmd-layer'],
    ] as const) {
      expect(pickAcademyFilm(cmd, true)?.slug, cmd).toBe(slug);
    }
    const commands = new Set(HELP_VIDEO_TUTORIALS.flatMap((v) => v.relatedCommands));
    for (const cmd of commands) {
      const film = pickAcademyFilm(cmd, true);
      if (!film) continue;
      expect(film.slug, `${cmd} → ${film.slug}`).toMatch(cmd === 'NEST' ? /^nest$/ : /^cmd-/);
      expect(film.academyCommand).toBe(cmd);
    }
  });

  it('shows no film for commands without one and leaves Academy, Help and Undo alone', () => {
    expect(pickAcademyFilm('BREAK', true)).toBeNull();
    expect(pickAcademyFilm('NOSUCHCOMMAND', true)).toBeNull();
    expect(pickAcademyFilm('', true)).toBeNull();
    for (const cmd of ['ACADEMY', 'HELP', 'UNDO', 'REDO', 'OPTIONS']) {
      expect(isAcademyIgnoredCommand(cmd)).toBe(true);
      expect(pickAcademyFilm(cmd, true)).toBeNull();
    }
    expect(isAcademyIgnoredCommand('LINE')).toBe(false);
  });

  it('follows the app language like F1 Help', () => {
    const en = pickAcademyFilm('LINE', true, 'en');
    const da = pickAcademyFilm('LINE', true, 'da');
    expect(da?.slug).toBe(en?.slug);
    expect(typeof da?.title).toBe('string');
  });

  it('is documented in F1 Help with and without Preview', () => {
    const article = HELP_ARTICLES.find((a) => a.id === 'academy-mode');
    expect(article?.requiresFeatures).toEqual(['academy_mode']);
    expect(article?.relatedCommands).toContain('ACADEMY');
    const withPreview = searchHelpContent('academy', COMMAND_CATALOG, true);
    expect(withPreview.articles.some((a) => a.id === 'academy-mode')).toBe(true);
    const core = searchHelpContent('academy', COMMAND_CATALOG, false);
    expect(core.articles.some((a) => a.id === 'academy-mode')).toBe(true);
    expect(core.commands.some((c) => c.name === 'ACADEMY')).toBe(true);
  });
});
