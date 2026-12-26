import { describe, expect, it, vi } from 'vitest';
import {
  COMMAND_CATALOG,
  getVideosForHelpArticle,
  getVisibleHelpArticles,
  getVisibleHelpShortcuts,
  getVisibleHelpVideos,
  HELP_ARTICLES,
  HELP_SHORTCUTS,
  HELP_VIDEO_BASE_URL,
  HELP_VIDEO_CHANNEL_URL,
  HELP_VIDEO_TUTORIALS,
  helpTextMentionsHiddenFeature,
  isAllowedExternalHelpUrl,
  isCommandVisibleInUi,
  openExternalHelpUrl,
  searchHelpContent,
} from './index';

describe('English Help Center & Search', () => {
  it('returns all guides, videos, commands, and shortcuts when query is empty', () => {
    const res = searchHelpContent('', COMMAND_CATALOG);
    expect(res.articles.length).toBe(HELP_ARTICLES.length);
    expect(res.videos.length).toBe(HELP_VIDEO_TUTORIALS.length);
    expect(res.commands.length).toBe(COMMAND_CATALOG.length);
    expect(res.shortcuts.length).toBe(HELP_SHORTCUTS.length);
    expect(res.totalMatches).toBe(
      HELP_ARTICLES.length + HELP_VIDEO_TUTORIALS.length + COMMAND_CATALOG.length + HELP_SHORTCUTS.length,
    );
  });

  it('ranks exact command and multi-word workflow queries accurately', () => {
    const lineRes = searchHelpContent('line', COMMAND_CATALOG);
    expect(lineRes.commands[0]?.name).toBe('LINE');

    const dwgSaveRes = searchHelpContent('save dwg', COMMAND_CATALOG);
    expect(dwgSaveRes.articles.some((a) => a.id === 'new-open-save')).toBe(true);

    const zoomExtRes = searchHelpContent('zoom extents', COMMAND_CATALOG);
    expect(zoomExtRes.articles[0]?.id).toBe('navigation-zoom-pan');
    expect(zoomExtRes.shortcuts.some((s) => s.keys.toLowerCase().includes('middle'))).toBe(true);

    const f2Res = searchHelpContent('f2', COMMAND_CATALOG);
    expect(f2Res.shortcuts.some((s) => s.keys === 'F2')).toBe(true);
    expect(f2Res.commands.some((c) => c.name === 'TEXTSCR')).toBe(true);

    const f8Res = searchHelpContent('f8', COMMAND_CATALOG);
    expect(f8Res.shortcuts.some((s) => s.keys === 'F8')).toBe(true);
    expect(f8Res.commands.some((c) => c.name === 'ORTHO')).toBe(true);

    const assocRes = searchHelpContent('file associations', COMMAND_CATALOG);
    expect(assocRes.articles[0]?.id).toBe('desktop-associations-faq');

    const hatchVidRes = searchHelpContent('hatch leak', COMMAND_CATALOG);
    expect(hatchVidRes.videos[0]?.slug).toBe('hatch');
  });

  it('requires all words in a multi-word query to match and returns zero on gibberish', () => {
    const none = searchHelpContent('nonexistent-cad-token-xyz999', COMMAND_CATALOG);
    expect(none.totalMatches).toBe(0);
    expect(none.articles).toEqual([]);
    expect(none.videos).toEqual([]);
    expect(none.commands).toEqual([]);
    expect(none.shortcuts).toEqual([]);
  });

  describe('YouTube video tutorials & desk2d.com/v/ redirect parity', () => {
    it('maps every video tutorial to valid help articles, commands, and desk2d.com/v/ redirect slugs', () => {
      const articleIds = new Set(HELP_ARTICLES.map((a) => a.id));
      const commandNames = new Set(COMMAND_CATALOG.map((c) => c.name));
      const slugs = new Set<string>();

      expect(isAllowedExternalHelpUrl(HELP_VIDEO_CHANNEL_URL)).toBe(true);
      expect(HELP_VIDEO_TUTORIALS.length).toBeGreaterThanOrEqual(16);

      for (const vid of HELP_VIDEO_TUTORIALS) {
        expect(slugs.has(vid.slug), `duplicate video slug: ${vid.slug}`).toBe(false);
        slugs.add(vid.slug);
        expect(vid.url).toBe(`${HELP_VIDEO_BASE_URL}/${vid.slug}`);
        expect(isAllowedExternalHelpUrl(vid.url)).toBe(true);
        expect(vid.articleIds.length).toBeGreaterThan(0);
        for (const artId of vid.articleIds) {
          expect(articleIds.has(artId), `${vid.slug} references missing article ${artId}`).toBe(true);
        }
        for (const cmd of vid.relatedCommands) {
          expect(commandNames.has(cmd), `${vid.slug} references unknown command ${cmd}`).toBe(true);
        }
      }
    });

    it('returns matching tutorials for linked articles', () => {
      const overviewVideos = getVideosForHelpArticle('getting-started-overview', false);
      expect(overviewVideos.map((v) => v.slug)).toContain('tour');

      const layersVideos = getVideosForHelpArticle('layers-properties', false);
      expect(layersVideos.map((v) => v.slug)).toEqual(expect.arrayContaining(['layers', 'props']));
    });

    it('strictly allowlists external help URLs and opens via Tauri invoke or window.open', async () => {
      expect(isAllowedExternalHelpUrl('https://desk2d.com/v/layers')).toBe(true);
      expect(isAllowedExternalHelpUrl('https://youtu.be/t9zdJVr1UDM')).toBe(true);
      expect(isAllowedExternalHelpUrl('https://www.youtube.com/watch?v=t9zdJVr1UDM')).toBe(true);

      for (const bad of [
        '',
        'http://desk2d.com/v/layers',
        'javascript:alert(1)',
        'https://evil.example/v/layers',
        'https://desk2d.com.evil.example/v/layers',
        'https://desk2d.com@evil.example/v/layers',
        'https://desk2d.com:8443/v/layers',
        'https://desk2d.com/v/layers bad',
      ]) {
        expect(isAllowedExternalHelpUrl(bad), `expected rejected: ${bad}`).toBe(false);
        expect(await openExternalHelpUrl(bad, null)).toBe(false);
      }

      const tauriInvoke = vi.fn().mockResolvedValue(true);
      const fakeTauriWin = {
        __TAURI_INTERNALS__: { invoke: tauriInvoke },
        open: vi.fn(),
      } as unknown as Window;
      expect(await openExternalHelpUrl('https://desk2d.com/v/tour', fakeTauriWin)).toBe(true);
      expect(tauriInvoke).toHaveBeenCalledWith('open_external_url', { url: 'https://desk2d.com/v/tour' });
      expect(fakeTauriWin.open).not.toHaveBeenCalled();

      const fakeWebWin = { open: vi.fn() } as unknown as Window;
      expect(await openExternalHelpUrl('https://desk2d.com/v/pdf', fakeWebWin)).toBe(true);
      expect(fakeWebWin.open).toHaveBeenCalledWith('https://desk2d.com/v/pdf', '_blank', 'noopener,noreferrer');
    });
  });

  describe('with Preview features hidden (released Core UI)', () => {
    const articles = getVisibleHelpArticles(false);
    const videos = getVisibleHelpVideos(false);
    const shortcuts = getVisibleHelpShortcuts(false);

    it('never names a hidden command, tab, or toggle in any visible guide or video text', () => {
      for (const art of articles) {
        const texts = [art.title, art.summary, ...art.steps, ...(art.tips ?? [])];
        for (const text of texts) {
          expect(helpTextMentionsHiddenFeature(text, false), `${art.id}: ${text}`).toBe(false);
        }
        for (const cmd of art.relatedCommands ?? []) {
          expect(isCommandVisibleInUi(cmd, false), `${art.id}: ${cmd}`).toBe(true);
        }
      }
      for (const vid of videos) {
        expect(helpTextMentionsHiddenFeature(vid.title, false), `${vid.slug}: ${vid.title}`).toBe(false);
        expect(helpTextMentionsHiddenFeature(vid.summary, false), `${vid.slug}: ${vid.summary}`).toBe(false);
        for (const cmd of vid.relatedCommands) {
          expect(isCommandVisibleInUi(cmd, false), `${vid.slug}: ${cmd}`).toBe(true);
        }
      }
      const overview = articles.find((a) => a.id === 'getting-started-overview');
      expect(overview?.steps.join(' ')).toContain('(Home, Insert, Annotate, Parametric, View, Tools, Power Edit, Output)');
    });

    it('drops preview-only guides and shortcuts but keeps the core essentials and all core videos', () => {
      const ids = articles.map((a) => a.id);
      expect(ids).toContain('dynamic-parametric-constraints');
      expect(ids).toContain('power-edit-tools');
      expect(ids).toContain('regions-fills-curves');
      expect(ids).toContain('ai-to-laser-studio');
      expect(ids).toContain('dxf-laser-cleanup');
      expect(ids).toContain('academy-mode');
      expect(articles.find((a) => a.id === 'academy-mode')?.steps[0]).toContain('View → Academy');
      expect(ids).toContain('finger-joint-box');
      expect(ids).toContain('scripting-automation');
      expect(ids).not.toContain('split-parts-to-files');
      expect(ids).toContain('drawing-geometry');
      expect(ids).toContain('layouts-plotting-pdf');

      const videoSlugs = videos.map((v) => v.slug);
      expect(videoSlugs).toContain('nest');
      expect(videoSlugs).toContain('deep-nestdeep');
      expect(videoSlugs).toContain('poweredit');
      expect(videoSlugs).toContain('engrave');
      expect(videoSlugs).toContain('regions');
      expect(videoSlugs).toContain('ailaser');
      expect(videoSlugs).not.toContain('splitparts');
      expect(videoSlugs).not.toContain('cam');
      expect(videoSlugs).toContain('scripts');
      expect(videoSlugs).toContain('laserclean');
      expect(videoSlugs).toContain('cmd-move');
      expect(videoSlugs).toContain('redlines-v3');
      expect(videoSlugs).toContain('smartdim');
      for (const slug of ['sheetjob-v3', 'dxfcheck-v3', 'dogbones-v3', 'ai-dwg-v3', 'ai-clean-v3', 'ai-pdf-v3', 'cabinetcnc', 'kerfgcode']) {
        expect(videoSlugs).not.toContain(slug);
      }
      expect(videos.length).toBe(HELP_VIDEO_TUTORIALS.length - 10);

      const drawing = articles.find((a) => a.id === 'drawing-geometry');
      expect(drawing?.steps.some((s) => s.startsWith('HATCH (H, BH)'))).toBe(true);
      expect(shortcuts.some((s) => s.keys === 'F6')).toBe(true);
      expect(shortcuts.some((s) => s.keys === 'F3')).toBe(true);
    });

    it('filters search results to visible commands only', () => {
      const res = searchHelpContent('', COMMAND_CATALOG, false);
      expect(res.commands.every((c) => isCommandVisibleInUi(c.name, false))).toBe(true);
      expect(res.commands.some((c) => c.name === 'NEST')).toBe(true);
      expect(res.commands.some((c) => c.name === 'GEOMCONSTRAINT')).toBe(true);
      expect(res.commands.some((c) => c.name === 'ENGRAVETEXT')).toBe(true);
      expect(res.commands.some((c) => c.name === 'REGION')).toBe(true);
      expect(res.commands.some((c) => c.name === 'SUPERHATCH')).toBe(true);
      expect(res.commands.some((c) => c.name === 'GRADIENT')).toBe(true);
      expect(res.commands.some((c) => c.name === 'AIIMPORT')).toBe(true);
      expect(res.commands.some((c) => c.name === 'AILASER')).toBe(true);
      expect(res.commands.some((c) => c.name === 'LASERCLEAN')).toBe(true);
      expect(res.commands.some((c) => c.name === 'GCODEOUT')).toBe(false);
      expect(res.commands.some((c) => c.name === 'SPLITPARTS')).toBe(false);
      expect(searchHelpContent('lisp', COMMAND_CATALOG, false).articles.map((a) => a.id)).toContain(
        'scripting-automation',
      );
    });

    it('returns everything unchanged when Preview features are shown', () => {
      expect(getVisibleHelpArticles(true).length).toBe(HELP_ARTICLES.length);
      expect(getVisibleHelpVideos(true).length).toBe(HELP_VIDEO_TUTORIALS.length);
      expect(getVisibleHelpShortcuts(true).length).toBe(HELP_SHORTCUTS.length);
    });
  });
});
