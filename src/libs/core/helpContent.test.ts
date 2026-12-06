import { describe, expect, it } from 'vitest';
import {
  COMMAND_CATALOG,
  getVisibleHelpArticles,
  getVisibleHelpShortcuts,
  HELP_ARTICLES,
  HELP_SHORTCUTS,
  helpTextMentionsHiddenFeature,
  isCommandVisibleInUi,
  searchHelpContent,
} from './index';

describe('English Help Center & Search', () => {
  it('returns all guides, commands, and shortcuts when query is empty', () => {
    const res = searchHelpContent('', COMMAND_CATALOG);
    expect(res.articles.length).toBe(HELP_ARTICLES.length);
    expect(res.commands.length).toBe(COMMAND_CATALOG.length);
    expect(res.shortcuts.length).toBe(HELP_SHORTCUTS.length);
    expect(res.totalMatches).toBe(HELP_ARTICLES.length + COMMAND_CATALOG.length + HELP_SHORTCUTS.length);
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
  });

  it('requires all words in a multi-word query to match and returns zero on gibberish', () => {
    const none = searchHelpContent('nonexistent-cad-token-xyz999', COMMAND_CATALOG);
    expect(none.totalMatches).toBe(0);
    expect(none.articles).toEqual([]);
    expect(none.commands).toEqual([]);
    expect(none.shortcuts).toEqual([]);
  });

  describe('with Preview features hidden (released Core UI)', () => {
    const articles = getVisibleHelpArticles(false);
    const shortcuts = getVisibleHelpShortcuts(false);

    it('never names a hidden command, tab, or toggle in any visible guide text', () => {
      for (const art of articles) {
        const texts = [art.title, art.summary, ...art.steps, ...(art.tips ?? [])];
        for (const text of texts) {
          expect(helpTextMentionsHiddenFeature(text, false), `${art.id}: ${text}`).toBe(false);
        }
        for (const cmd of art.relatedCommands ?? []) {
          expect(isCommandVisibleInUi(cmd, false), `${art.id}: ${cmd}`).toBe(true);
        }
      }
      const overview = articles.find((a) => a.id === 'getting-started-overview');
      expect(overview?.steps.join(' ')).toContain('(Home, Insert, Annotate, View, Output)');
    });

    it('drops preview-only guides and shortcuts but keeps the core essentials', () => {
      const ids = articles.map((a) => a.id);
      expect(ids).not.toContain('dynamic-parametric-constraints');
      expect(ids).not.toContain('scripting-automation');
      expect(ids).toContain('drawing-geometry');
      expect(ids).toContain('layouts-plotting-pdf');
      const drawing = articles.find((a) => a.id === 'drawing-geometry');
      expect(drawing?.steps.some((s) => s.startsWith('HATCH (H)'))).toBe(true);
      expect(shortcuts.some((s) => s.keys === 'F6')).toBe(false);
      expect(shortcuts.some((s) => s.keys === 'F3')).toBe(true);
    });

    it('filters search results to visible commands only', () => {
      const res = searchHelpContent('', COMMAND_CATALOG, false);
      expect(res.commands.every((c) => isCommandVisibleInUi(c.name, false))).toBe(true);
      expect(res.commands.some((c) => c.name === 'NEST')).toBe(true);
      expect(res.commands.some((c) => c.name === 'GCODEOUT')).toBe(false);
      expect(searchHelpContent('constraint', COMMAND_CATALOG, false).articles.map((a) => a.id)).not.toContain(
        'dynamic-parametric-constraints',
      );
    });

    it('returns everything unchanged when Preview features are shown', () => {
      expect(getVisibleHelpArticles(true).length).toBe(HELP_ARTICLES.length);
      expect(getVisibleHelpShortcuts(true).length).toBe(HELP_SHORTCUTS.length);
    });
  });
});
