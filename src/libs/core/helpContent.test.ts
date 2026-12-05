import { describe, expect, it } from 'vitest';
import { COMMAND_CATALOG, HELP_ARTICLES, HELP_SHORTCUTS, searchHelpContent } from './index';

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
});
