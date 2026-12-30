import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ribbonSource from '../../components/Ribbon.tsx?raw';
import canvasSource from '../../components/CadCanvas.tsx?raw';
import usageSource from './usageAnalytics.ts?raw';
import trackSource from '../../../website/functions/api/track.js?raw';
import { CadIcon } from '../../components/CadIcons';
import {
  QUICK_BAND_BUTTONS,
  QUICK_BAND_COMMANDS,
  QUICK_BAND_START_MOST_USED,
  SELECTION_CONTEXT_COMMANDS,
  emptyQuickBandHistory,
  keepQuickBandSlots,
  parseQuickBandHistory,
  quickBandLayout,
  quickBandMostUsed,
  quickBandRule,
  quickBandSuggestions,
  readQuickBandHistory,
  recordQuickBandCommand,
  QUICK_BAND_STORAGE_KEY,
  type QuickBandHistory,
} from './quickBand';
import { COMMAND_CATALOG } from './commands';
import { UI_TRANSLATIONS, SUPPORTED_APP_LANGUAGES, trUi, loadAppLanguage } from './i18n';

const svg = (name: string) => renderToStaticMarkup(createElement(CadIcon, { name, size: 22 })).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
const FALLBACK = svg('NO_SUCH_ICON_FOR_QUICK_BAND');
const play = (cmds: string[], h: QuickBandHistory = emptyQuickBandHistory()) => cmds.reduce(recordQuickBandCommand, h);

/** Every <ToolBtn> in Ribbon.tsx: its command, icon (icon prop or the command) and label. */
function ribbonButtons() {
  const out = new Map<string, { icon: string | null; label: string }[]>();
  for (const m of ribbonSource.matchAll(/<ToolBtn\b([\s\S]*?)\/?>/g)) {
    const a = m[1];
    const cmd = a.match(/\bcmd="([A-Z0-9_]+)"/)?.[1];
    if (!cmd) continue;
    const icon = /\bicon=\{false\}/.test(a) ? null : (a.match(/\bicon="([A-Z0-9_]+)"/)?.[1] ?? cmd);
    const label = a.match(/\blabel=(?:"([^"]+)"|\{tr\("([^"]+)"\)\})/);
    out.set(cmd, [...(out.get(cmd) ?? []), { icon, label: label?.[1] ?? label?.[2] ?? '' }]);
  }
  return out;
}

describe('Quick Bar icons', () => {
  const ribbon = ribbonButtons();

  it('uses exactly the icon and label of the command’s Ribbon button', () => {
    for (const cmd of QUICK_BAND_COMMANDS) {
      const own = QUICK_BAND_BUTTONS[cmd];
      const buttons = ribbon.get(cmd);
      expect(buttons, `${cmd} has no Ribbon button; give it an own icon`).toBeDefined();
      for (const b of buttons!) expect(b.icon, `${cmd}: every Ribbon button of it must use the same icon`).toBe(own.icon);
      expect(buttons!.map((b) => b.label), `${cmd} label`).toContain(own.label);
    }
  });

  it('never falls back to text or the shared default icon, and no two buttons look alike', () => {
    const drawn = QUICK_BAND_COMMANDS.map((cmd) => svg(QUICK_BAND_BUTTONS[cmd].icon));
    for (const [i, s] of drawn.entries()) expect(s, `${QUICK_BAND_COMMANDS[i]} draws the default icon`).not.toBe(FALLBACK);
    expect(new Set(drawn).size).toBe(drawn.length);
  });

  it('every command the band can show is a real command, and every suggestion is one of them', () => {
    const names = new Set(COMMAND_CATALOG.map((c) => c.name));
    for (const cmd of QUICK_BAND_COMMANDS) expect(names.has(cmd), cmd).toBe(true);
    const lasts = [null, ...QUICK_BAND_COMMANDS];
    for (const last of lasts) for (const paper of [false, true]) {
      for (const c of quickBandRule(last, paper)) expect(QUICK_BAND_COMMANDS, `rule after ${last}`).toContain(c);
    }
    for (const c of [...QUICK_BAND_START_MOST_USED, ...SELECTION_CONTEXT_COMMANDS]) expect(QUICK_BAND_COMMANDS).toContain(c);
  });

  it('the QUICKBAR toggle has its own icon too', () => {
    expect(svg('QUICKBAR')).not.toBe(FALLBACK);
    expect(ribbon.get('QUICKBAR')?.[0]?.icon).toBe('QUICKBAR');
  });

  it.each(SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en'))('every button name is translated in %s', async (lang) => {
    expect(await loadAppLanguage(lang)).toBe(true);
    for (const cmd of QUICK_BAND_COMMANDS) {
      const label = QUICK_BAND_BUTTONS[cmd].label;
      expect(Object.prototype.hasOwnProperty.call(UI_TRANSLATIONS[lang] ?? {}, label), `${lang}: "${label}"`).toBe(true);
      expect(trUi(label, lang)).not.toBe('');
    }
  });
});

describe('Quick Bar history', () => {
  it('counts started commands, keeps the 10 newest first and ignores others', () => {
    const h = play(['LINE', 'ZOOM', 'OFFSET', 'LINE', 'TRIM']);
    expect(h.counts).toEqual({ LINE: 2, OFFSET: 1, TRIM: 1 });
    expect(h.recent).toEqual(['TRIM', 'LINE', 'OFFSET']);
    expect(h.follow.LINE).toEqual({ OFFSET: 1, TRIM: 1 });
    const many = play(QUICK_BAND_COMMANDS.slice(0, 14));
    expect(many.recent).toHaveLength(10);
    expect(many.recent[0]).toBe(QUICK_BAND_COMMANDS[13]);
  });

  it('stores only known command names and counts', () => {
    const h = parseQuickBandHistory(JSON.stringify({
      v: 1, counts: { LINE: 3, 'C:\\Users\\x': 4, OFFSET: -2, TEXT: 'x' }, recent: ['LINE', 'secret.dwg', 'LINE'],
      follow: { LINE: { TRIM: 2, ZOOM: 9 }, 'a b': { LINE: 1 } }, last: 'nope', extra: 'x',
    }));
    expect(h).toEqual({ v: 1, counts: { LINE: 3 }, recent: ['LINE'], follow: { LINE: { TRIM: 2 } }, last: null });
    expect(parseQuickBandHistory('{bad')).toEqual(emptyQuickBandHistory());
    expect(JSON.stringify(play(['LINE', 'TRIM']))).not.toMatch(/time|date|x|y"/i);
  });

  it('halves the counts when they grow large, so they follow the current work', () => {
    let h = emptyQuickBandHistory();
    for (let i = 0; i < 1001; i++) h = recordQuickBandCommand(h, i % 2 ? 'LINE' : 'CIRCLE');
    expect((h.counts.LINE ?? 0) + (h.counts.CIRCLE ?? 0)).toBeLessThan(600);
  });

  it('reads nothing when there is no storage', () => {
    expect(readQuickBandHistory(null)).toEqual(emptyQuickBandHistory());
  });
});

describe('Quick Bar groups', () => {
  it('Most used starts with the start list and takes the user’s own commands from 5 uses', () => {
    expect(quickBandMostUsed(emptyQuickBandHistory())).toEqual([...QUICK_BAND_START_MOST_USED]);
    const h = play(Array(5).fill('HATCH'));
    expect(quickBandMostUsed(h)[0]).toBe('HATCH');
    expect(quickBandMostUsed(play(Array(4).fill('HATCH')))).not.toContain('HATCH');
    expect(quickBandMostUsed(h, (c) => c !== 'LINE')).not.toContain('LINE');
  });

  it('suggests with the fixed rule first and the user’s own habit after 3 times', () => {
    const ctx = { selectionCount: 0, paper: false };
    expect(quickBandSuggestions(emptyQuickBandHistory(), { ...ctx, last: 'LINE' }).list.slice(0, 4)).toEqual(['OFFSET', 'TRIM', 'DIMLINEAR', 'FILLET']);
    const twice = play(['LINE', 'HATCH', 'LINE', 'HATCH', 'LINE']);
    expect(quickBandSuggestions(twice, { ...ctx, last: 'LINE' }).list[0]).toBe('OFFSET');
    const thrice = play(['LINE', 'HATCH', 'LINE', 'HATCH', 'LINE', 'HATCH', 'LINE']);
    expect(quickBandSuggestions(thrice, { ...ctx, last: 'LINE' }).list[0]).toBe('HATCH');
    expect(quickBandSuggestions(thrice, { ...ctx, last: 'LINE' }).list).not.toContain('LINE');
  });

  it('suggests the standalone selection commands and keeps the four draw order options on the menu', () => {
    const r = quickBandSuggestions(play(['LINE']), { last: 'LINE', selectionCount: 2, paper: false });
    expect(r).toEqual({ list: [...SELECTION_CONTEXT_COMMANDS], reason: { kind: 'selection' } });
    const menuStart = canvasSource.indexOf('data-help-cmd="REPEAT"');
    const menuEnd = canvasSource.indexOf('</div>', canvasSource.indexOf('data-help-cmd="ERASE"', menuStart));
    const menu = canvasSource.slice(menuStart, menuEnd);
    const selectionItems = [...menu.matchAll(/disabled=\{selectedIds\.size === 0\} data-help-cmd="([A-Z]+)"/g)]
      .map((m) => m[1])
      .filter((c) => !c.endsWith('CLIP'));
    // These are four answers to one command. None starts the bare DRAWORDER command.
    const options = [...menu.matchAll(/data-help-cmd="DRAWORDER"[^\n]*?onRunCommand\('DRAWORDER ([A-Z])'\)/g)];
    expect(options.map(m => m[1])).toEqual(['F', 'B', 'A', 'U']);
    expect(selectionItems.filter(c => c === 'DRAWORDER')).toHaveLength(options.length);
    expect(selectionItems.filter(c => c !== 'DRAWORDER')).toEqual([...SELECTION_CONTEXT_COMMANDS]);
  });

  it('shows each command in one place only and marks a suggestion that already stands in Most used', () => {
    const h = play(['FILLET', 'HATCH', 'TEXT', 'LINE']);
    const most = quickBandMostUsed(h);
    const l = quickBandLayout(h, { last: 'LINE', selectionCount: 0, paper: false }, { most, suggestions: true });
    const all = [...l.recent, ...l.most, ...l.next];
    expect(new Set(all).size).toBe(all.length);
    expect(l.next).toHaveLength(4);
    expect(l.marked).toEqual(['OFFSET', 'TRIM', 'DIMLINEAR'].filter((c) => most.includes(c)));
    const off = quickBandLayout(h, { last: 'LINE', selectionCount: 0, paper: false }, { most, suggestions: false });
    expect(off.next).toEqual([]);
    expect(off.marked).toEqual([]);
    expect(off.recent).toContain('FILLET');
  });

  it('keeps a suggestion in its slot while it is still suggested', () => {
    expect(keepQuickBandSlots(['A', 'B', 'C', 'D'], ['D', 'X', 'B', 'Y', 'A'], 4)).toEqual(['X', 'B', 'Y', 'D']);
    expect(keepQuickBandSlots([], ['A', 'B'], 4)).toEqual(['A', 'B']);
  });
});

describe('Quick Bar privacy', () => {
  it('usage statistics never read or send the band’s history, and the server list has no new names', () => {
    expect(usageSource).not.toMatch(/quickBand|quick_band_v1|QUICK_BAND_STORAGE_KEY/);
    expect(QUICK_BAND_STORAGE_KEY).toBe('desk2d_quick_band_v1');
    expect(trackSource).not.toMatch(/QUICKBAR|quick_band/);
  });
});
