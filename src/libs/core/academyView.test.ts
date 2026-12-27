import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACADEMY_PANEL_MAX_WIDTH,
  ACADEMY_PANEL_MIN_WIDTH,
  ACADEMY_PANEL_WIDTH_STEP,
  ACADEMY_PANEL_WIDTH_STORAGE_KEY,
  ACADEMY_VIEW_STORAGE_KEY,
  ACADEMY_VIEWS,
  academyCollapsedAfterCommand,
  academyCollapsedAtStart,
  academyPanelMaxWidth,
  academyPopOutWouldCover,
  academyWidthFromKey,
  clampAcademyPanelWidth,
  readAcademyManualCollapsed,
  readAcademyPanelWidth,
  readAcademyView,
  writeAcademyPanelCollapsed,
  writeAcademyPanelWidth,
  writeAcademyView,
} from './academyMode';
import { HELP_VIDEO_WINDOW_SIZE, isHelpVideoWindowUrl, openHelpVideoWindow } from './helpContent';
import { _resetUsageCounterPreferenceMemoryForTest, writeUsageCounterEnabled, type PreferenceStorageLike } from './index';
import {
  _resetUsageAnalyticsForTest,
  ALLOWED_USAGE_ACADEMY_KEYS,
  buildUsageSummaryPayload,
  configureUsageAnalyticsRuntime,
  persistPendingDeltaNow,
  readStoredUsageSummary,
  recordUsageAcademy,
} from './usageAnalytics';
// @ts-expect-error — plain ESM Cloudflare Function module tested for exact allowlist parity
import { USAGE_SUMMARY_ALLOWLISTS as SERVER_ALLOWLISTS } from '../../../website/functions/api/track.js';

function memoryStorage(): PreferenceStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe('Academy views (pop out by itself, always, manually)', () => {
  it('starts in "pop out by itself", remembers a choice and ignores unknown values', () => {
    const store = memoryStorage();
    expect(ACADEMY_VIEWS).toEqual(['dynamic', 'always', 'manual']);
    expect(readAcademyView(store)).toBe('dynamic');
    expect(writeAcademyView('always', store)).toBe('always');
    expect(store.map.get(ACADEMY_VIEW_STORAGE_KEY)).toBe('always');
    expect(readAcademyView(store)).toBe('always');
    writeAcademyView('manual', store);
    expect(readAcademyView(store)).toBe('manual');
    store.map.set(ACADEMY_VIEW_STORAGE_KEY, 'sideways');
    expect(readAcademyView(store)).toBe('dynamic');
    expect(readAcademyView(null)).toBe('dynamic');
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(readAcademyView(broken)).toBe('dynamic');
    expect(writeAcademyView('manual', broken)).toBe('manual');
  });

  it('decides whether the panel is folded at start, after turning on and after each command', () => {
    // App start: only "always" opens by itself; "manually" keeps the user's own choice; "pop out" waits for a film.
    expect(academyCollapsedAtStart('dynamic', false, false)).toBe(true);
    expect(academyCollapsedAtStart('always', true, false)).toBe(false);
    expect(academyCollapsedAtStart('manual', true, false)).toBe(true);
    expect(academyCollapsedAtStart('manual', false, false)).toBe(false);
    // Turning Academy on shows the open panel once, so the user sees what it does, except in "manually".
    expect(academyCollapsedAtStart('dynamic', true, true)).toBe(false);
    expect(academyCollapsedAtStart('always', true, true)).toBe(false);
    expect(academyCollapsedAtStart('manual', true, true)).toBe(true);

    expect(academyCollapsedAfterCommand('dynamic', true, true)).toBe(false);
    expect(academyCollapsedAfterCommand('dynamic', false, false)).toBe(true);
    expect(academyCollapsedAfterCommand('always', false, true)).toBe(false);
    expect(academyCollapsedAfterCommand('manual', true, true)).toBe(true);
    expect(academyCollapsedAfterCommand('manual', false, false)).toBe(false);
  });

  it('keeps the manual fold choice folded until the user opens it', () => {
    const store = memoryStorage();
    expect(readAcademyManualCollapsed(store)).toBe(true);
    writeAcademyPanelCollapsed(false, store);
    expect(readAcademyManualCollapsed(store)).toBe(false);
    writeAcademyPanelCollapsed(true, store);
    expect(readAcademyManualCollapsed(store)).toBe(true);
  });

  it('never pops out over the place the pointer is or while a mouse button is held', () => {
    const dock = { left: 1240, top: 120, right: 1272, bottom: 760 };
    // The open panel would cover x 1240-256-24 … 1272 of the workspace.
    expect(academyPopOutWouldCover({ x: 1100, y: 400, buttons: 0 }, dock, 256)).toBe(true);
    expect(academyPopOutWouldCover({ x: 1250, y: 400, buttons: 0 }, dock, 256)).toBe(true);
    expect(academyPopOutWouldCover({ x: 900, y: 400, buttons: 0 }, dock, 256)).toBe(false);
    // User Test R1-1: a pointer over the Ribbon or the command line goes to the drawing next, maybe right where the
    // panel would open, so the panel waits until the pointer is in the drawing clear of that place.
    expect(academyPopOutWouldCover({ x: 1250, y: 60, buttons: 0 }, dock, 256)).toBe(true);
    expect(academyPopOutWouldCover({ x: 300, y: 60, buttons: 0 }, dock, 256)).toBe(true);
    expect(academyPopOutWouldCover({ x: 300, y: 790, buttons: 0 }, dock, 256)).toBe(true);
    // A stationary pointer on the left of the Ribbon can see the guide without moving into the drawing.
    expect(academyPopOutWouldCover({ x: 300, y: 60, buttons: 0 }, dock, 256, 900, true)).toBe(false);
    expect(academyPopOutWouldCover({ x: 900, y: 60, buttons: 0 }, dock, 256, 900, true)).toBe(true);
    expect(academyPopOutWouldCover({ x: 300, y: 60, buttons: 1 }, dock, 256, 900, true)).toBe(true);
    expect(academyPopOutWouldCover({ x: 300, y: 790, buttons: 0 }, dock, 256, 900, true)).toBe(true);
    // A pointer that left the window may come back anywhere: wait. Never a pointer (keyboard only): pop out.
    expect(academyPopOutWouldCover({ x: 0, y: 0, buttons: 0, outside: true }, dock, 256)).toBe(true);
    // A drag in progress anywhere waits for the button to be released.
    expect(academyPopOutWouldCover({ x: 300, y: 400, buttons: 1 }, dock, 256)).toBe(true);
    expect(academyPopOutWouldCover(null, dock, 256)).toBe(false);
    expect(academyPopOutWouldCover({ x: 1250, y: 400, buttons: 0 }, null, 256)).toBe(false);
  });

  it('counts a panel docked between the drawing and the strip, because it slides left too', () => {
    const dock = { left: 1240, top: 120, right: 1272, bottom: 760 };
    // Layers is docked at x 900-1240: opening the strip by 224 px slides it to 676-1016.
    expect(academyPopOutWouldCover({ x: 950, y: 400, buttons: 0 }, dock, 256, 900)).toBe(true);
    expect(academyPopOutWouldCover({ x: 700, y: 400, buttons: 0 }, dock, 256, 900)).toBe(true);
    expect(academyPopOutWouldCover({ x: 600, y: 400, buttons: 0 }, dock, 256, 900)).toBe(false);
    // Without the drawing edge the old zone applies; a drawing edge past the strip changes nothing.
    expect(academyPopOutWouldCover({ x: 950, y: 400, buttons: 0 }, dock, 256)).toBe(false);
    expect(academyPopOutWouldCover({ x: 950, y: 400, buttons: 0 }, dock, 256, 1500)).toBe(false);
  });
});

describe('Academy panel width', () => {
  it('has limits that leave the drawing most of the window', () => {
    expect(ACADEMY_PANEL_MIN_WIDTH).toBe(200);
    expect(ACADEMY_PANEL_MAX_WIDTH).toBe(560);
    expect(academyPanelMaxWidth(1920)).toBe(560);
    expect(academyPanelMaxWidth(1280)).toBe(512);
    expect(academyPanelMaxWidth(800)).toBe(320);
    expect(academyPanelMaxWidth(300)).toBe(ACADEMY_PANEL_MIN_WIDTH);
    expect(clampAcademyPanelWidth(100, 1280)).toBe(200);
    expect(clampAcademyPanelWidth(333.7, 1280)).toBe(334);
    expect(clampAcademyPanelWidth(900, 1280)).toBe(512);
    expect(clampAcademyPanelWidth(Number.NaN, 1280)).toBe(200);
  });

  it('is remembered and read back within the limits', () => {
    const store = memoryStorage();
    expect(readAcademyPanelWidth(store)).toBeNull();
    expect(writeAcademyPanelWidth(300, store)).toBe(300);
    expect(store.map.get(ACADEMY_PANEL_WIDTH_STORAGE_KEY)).toBe('300');
    expect(readAcademyPanelWidth(store)).toBe(300);
    store.map.set(ACADEMY_PANEL_WIDTH_STORAGE_KEY, '9999');
    expect(readAcademyPanelWidth(store)).toBe(ACADEMY_PANEL_MAX_WIDTH);
    store.map.set(ACADEMY_PANEL_WIDTH_STORAGE_KEY, 'wide');
    expect(readAcademyPanelWidth(store)).toBeNull();
    expect(writeAcademyPanelWidth(10, store)).toBe(ACADEMY_PANEL_MIN_WIDTH);
  });

  it('changes with the keyboard: ← wider, → narrower, Shift for big steps, Home and End for the limits', () => {
    expect(academyWidthFromKey('ArrowLeft', false, 256, 1280)).toBe(256 + ACADEMY_PANEL_WIDTH_STEP);
    expect(academyWidthFromKey('ArrowRight', false, 256, 1280)).toBe(256 - ACADEMY_PANEL_WIDTH_STEP);
    expect(academyWidthFromKey('ArrowLeft', true, 256, 1280)).toBe(256 + 4 * ACADEMY_PANEL_WIDTH_STEP);
    expect(academyWidthFromKey('ArrowRight', false, 205, 1280)).toBe(ACADEMY_PANEL_MIN_WIDTH);
    expect(academyWidthFromKey('ArrowLeft', true, 500, 1280)).toBe(512);
    expect(academyWidthFromKey('Home', false, 300, 1280)).toBe(ACADEMY_PANEL_MIN_WIDTH);
    expect(academyWidthFromKey('End', false, 300, 1280)).toBe(512);
    expect(academyWidthFromKey('ArrowUp', false, 300, 1280)).toBeNull();
    expect(academyWidthFromKey('Enter', false, 300, 1280)).toBeNull();
  });
});

describe('Academy film in a separate window', () => {
  it('accepts only Desk2D film addresses, which can never carry a command', () => {
    expect(isHelpVideoWindowUrl('https://desk2d.com/v/cmd-line')).toBe(true);
    expect(isHelpVideoWindowUrl('https://www.desk2d.com/v/tour')).toBe(true);
    for (const bad of [
      'http://desk2d.com/v/cmd-line',
      'https://desk2d.com/v/cmd-line?x=1',
      'https://desk2d.com/v/cmd-line#t',
      'https://desk2d.com/v/',
      'https://desk2d.com/v/a/b',
      'https://desk2d.com/v/$(calc)',
      'https://desk2d.com/v/a;calc',
      'https://desk2d.com/v/a&calc',
      'https://desk2d.com/v/a|calc',
      'https://desk2d.com/v/a%20b',
      'https://desk2d.com/v/a"b',
      'https://desk2d.com/v/-flag',
      'https://evil.example/v/cmd-line',
      'https://desk2d.com.evil.example/v/cmd-line',
      'https://desk2d.com@evil.example/v/cmd-line',
      'https://desk2d.com:8443/v/cmd-line',
      'https://youtu.be/t9zdJVr1UDM',
      `https://desk2d.com/v/${'a'.repeat(80)}`,
      'javascript:alert(1)',
      '',
    ]) {
      expect(isHelpVideoWindowUrl(bad), bad).toBe(false);
    }
  });

  it('opens a sized pop-up window on the web and cuts its link back to the app', async () => {
    const popup = { opener: {} as unknown } as unknown as Window;
    const open = vi.fn().mockReturnValue(popup);
    const win = { open, screenX: 100, screenY: 50, outerWidth: 1600, outerHeight: 1000 } as unknown as Window;
    expect(await openHelpVideoWindow('https://desk2d.com/v/cmd-line', win)).toBe('window');
    expect(open).toHaveBeenCalledTimes(1);
    const [url, target, features] = open.mock.calls[0] as [string, string, string];
    expect(url).toBe('https://desk2d.com/v/cmd-line');
    expect(target).toBe('_blank');
    expect(features).toContain('popup=yes');
    expect(features).toContain(`width=${HELP_VIDEO_WINDOW_SIZE.width}`);
    expect(features).toContain(`height=${HELP_VIDEO_WINDOW_SIZE.height}`);
    expect(features).toContain(`left=${100 + (1600 - HELP_VIDEO_WINDOW_SIZE.width) / 2}`);
    // window.open with noopener always returns null, also when it worked, so it cannot tell a blocked window
    // from an opened one. The window opens without it, and the link back to the app is cut at once.
    expect(features).not.toContain('noopener');
    expect((popup as unknown as { opener: unknown }).opener).toBeNull();
  });

  it('falls back to today\'s new tab when the browser blocks the window', async () => {
    const open = vi.fn().mockReturnValueOnce(null).mockReturnValueOnce(null);
    const win = { open } as unknown as Window;
    expect(await openHelpVideoWindow('https://desk2d.com/v/cmd-line', win)).toBe('tab');
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[1]).toEqual(['https://desk2d.com/v/cmd-line', '_blank', 'noopener,noreferrer']);
  });

  it('falls back to a tab when window.open throws, and reports failure without a browser', async () => {
    let calls = 0;
    const win = {
      open: vi.fn(() => {
        calls += 1;
        if (calls === 1) throw new Error('blocked');
        return null;
      }),
    } as unknown as Window;
    expect(await openHelpVideoWindow('https://desk2d.com/v/cmd-line', win)).toBe('tab');
    expect(await openHelpVideoWindow('https://desk2d.com/v/cmd-line', null)).toBe('failed');
    expect(await openHelpVideoWindow('https://desk2d.com/v/a;calc', { open: vi.fn() } as unknown as Window)).toBe('failed');
  });

  it('asks the desktop app for a new browser window and keeps the older desktop command as fallback', async () => {
    const invoke = vi.fn().mockResolvedValue('window');
    const desk = { __TAURI_INTERNALS__: { invoke }, open: vi.fn() } as unknown as Window;
    expect(await openHelpVideoWindow('https://desk2d.com/v/cmd-line', desk)).toBe('window');
    expect(invoke).toHaveBeenCalledWith('open_video_window', { url: 'https://desk2d.com/v/cmd-line' });
    expect((desk as unknown as { open: ReturnType<typeof vi.fn> }).open).not.toHaveBeenCalled();

    const unknownBrowser = vi.fn().mockResolvedValue('browser');
    const desk2 = { __TAURI_INTERNALS__: { invoke: unknownBrowser }, open: vi.fn() } as unknown as Window;
    expect(await openHelpVideoWindow('https://desk2d.com/v/cmd-line', desk2)).toBe('browser');

    // An older desktop shell without the new command: the existing open_external_url still opens the film.
    const older = vi.fn().mockImplementation(async (cmd: string) => {
      if (cmd === 'open_video_window') throw new Error('command open_video_window not found');
      return true;
    });
    const desk3 = { __TAURI_INTERNALS__: { invoke: older }, open: vi.fn() } as unknown as Window;
    expect(await openHelpVideoWindow('https://desk2d.com/v/cmd-line', desk3)).toBe('browser');
    expect(older).toHaveBeenLastCalledWith('open_external_url', { url: 'https://desk2d.com/v/cmd-line' });
    // The desktop app never opens a web window of its own for the film.
    expect((desk3 as unknown as { open: ReturnType<typeof vi.fn> }).open).not.toHaveBeenCalled();
  });
});

describe('Academy counters in the anonymous daily usage summary (Model 2A)', () => {
  afterEach(() => {
    _resetUsageAnalyticsForTest();
    _resetUsageCounterPreferenceMemoryForTest();
  });
  const env = (storage: PreferenceStorageLike) => ({
    storage,
    allowLoopback: true,
    windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
    navigatorLike: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', webdriver: false },
  });

  it('counts only fixed Academy keys, the same list as the server', () => {
    expect([...ALLOWED_USAGE_ACADEMY_KEYS].sort()).toEqual(
      ['always', 'dynamic', 'fallback', 'manual', 'on', 'open', 'play', 'popout'].sort(),
    );
    expect([...ALLOWED_USAGE_ACADEMY_KEYS].sort()).toEqual([...SERVER_ALLOWLISTS.ac].sort());
  });

  it('adds Academy counts to the day summary without ids, and nothing after the opt-out', () => {
    const store = memoryStorage();
    const e = env(store);
    configureUsageAnalyticsRuntime('web', e);
    const t = Date.UTC(2026, 11, 24, 9, 0, 0);
    expect(recordUsageAcademy('on', { nowMs: t, env: e })).toBe(true);
    expect(recordUsageAcademy('popout', { nowMs: t, env: e })).toBe(true);
    expect(recordUsageAcademy('play', { nowMs: t, env: e })).toBe(true);
    expect(recordUsageAcademy('play', { nowMs: t, env: e })).toBe(true);
    expect(recordUsageAcademy('cmd-line' as never, { nowMs: t, env: e })).toBe(false);
    persistPendingDeltaNow(store);
    const day = readStoredUsageSummary(store).current;
    expect(day?.counts.ac).toEqual({ on: 1, popout: 1, play: 2 });
    const built = buildUsageSummaryPayload(day!, { currentVersion: '1.0.0-beta.38', runtime: 'web' }, e);
    expect(built?.payload.ac).toEqual({ on: 1, popout: 1, play: 2 });
    expect(built?.newlyReached).toEqual(expect.arrayContaining(['ac:on', 'ac:popout', 'ac:play']));
    expect(JSON.stringify(built?.payload)).not.toMatch(/cmd-line|slug|desk2d\.com\/v/);

    writeUsageCounterEnabled(false, store);
    configureUsageAnalyticsRuntime('web', e);
    expect(recordUsageAcademy('play', { nowMs: t, env: e })).toBe(false);
  });
});
