import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  APP_MESSAGES_DISMISSED_STORAGE_KEY,
  dismissAppMessage,
  isAppMessageVisible,
  localDateString,
  messageTargetsVersion,
  parseAppMessage,
  parseAppMessages,
  readDismissedAppMessages,
  resolveAppMessageChannel,
  selectAppMessage,
  type AppMessageContext,
} from './appMessages';
import {
  _resetAppUpdaterForTest,
  checkForAppUpdates,
  initAppUpdater,
  notifyLoopbackLauncherAvailable,
  setAppUpdateMode,
  subscribeAppMessagesFeed,
} from './appUpdater';
import type { PreferenceStorageLike } from './appPreferences';
// The website build validates the source file with its own copy of the rules. Both must agree.
import { earliestMessageDate, validateAppMessages } from '../../../website/tools/app-messages.mjs';
import fixtureFile from '../../../test-lab/fixtures/app-messages/test-message.json';
import websiteFile from '../../../website/content/app-messages.json';

const fixture = fixtureFile as { schemaVersion: 1; messages: Record<string, unknown>[] };
const website = websiteFile as { schemaVersion: 1; messages: unknown[] };

function memoryStorage(): PreferenceStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

function message(overrides: Record<string, unknown> = {}) {
  return {
    id: 'beta31-notice',
    target: { versions: ['1.0.0-beta.31'] },
    titleEn: 'Title',
    titleDa: 'Titel',
    bodyEn: 'Body text.',
    bodyDa: 'Brødtekst.',
    expires: '2027-01-31',
    ...overrides,
  };
}

const NOW = new Date(2026, 11, 22, 12, 0, 0);
function ctx(over: Partial<AppMessageContext> = {}): AppMessageContext {
  return { currentVersion: '1.0.0-beta.31', channel: 'desktop', now: NOW, dismissed: new Set(), ...over };
}

describe('app message targeting', () => {
  it.each([
    // [target, version, expected]
    [{ versions: ['1.0.0-beta.31'] }, '1.0.0-beta.31', true],
    [{ versions: ['1.0.0-beta.31'] }, 'v1.0.0-beta.31', true],
    [{ versions: ['1.0.0-beta.31'] }, '1.0.0-beta.32', false],
    [{ versions: ['1.0.0-beta.31', '1.0.0-beta.32'] }, '1.0.0-beta.32', true],
    [{ from: '1.0.0-beta.31', to: '1.0.0-beta.32' }, '1.0.0-beta.30', false],
    [{ from: '1.0.0-beta.31', to: '1.0.0-beta.32' }, '1.0.0-beta.31', true],
    [{ from: '1.0.0-beta.31', to: '1.0.0-beta.32' }, '1.0.0-beta.32', true],
    [{ from: '1.0.0-beta.31', to: '1.0.0-beta.32' }, '1.0.0-beta.33', false],
    // beta.10 sorts after beta.9 (numeric pre-release identifiers), not as text.
    [{ from: '1.0.0-beta.9', to: '1.0.0-beta.10' }, '1.0.0-beta.10', true],
    [{ from: '1.0.0-beta.31' }, '1.0.0', true],
    [{ to: '1.0.0-beta.32' }, '0.9.0', true],
    [{ to: '1.0.0-beta.32' }, '1.0.0', false],
    [{ all: true }, '1.0.0-beta.40', true],
    [{ all: true, except: ['1.0.0-beta.33'] }, '1.0.0-beta.33', false],
    [{ all: true, except: ['1.0.0-beta.33'] }, '1.0.0-beta.34', true],
    [{ from: '1.0.0-beta.31', to: '1.0.0-beta.35', except: ['1.0.0-beta.33'] }, '1.0.0-beta.33', false],
    [{ all: true }, 'not-a-version', false],
  ])('%j on %s → %s', (target, version, expected) => {
    expect(messageTargetsVersion(target as never, version)).toBe(expected);
  });

  it('never turns a missing or ambiguous target into a broadcast', () => {
    for (const target of [undefined, {}, { except: ['1.0.0'] }, { all: false }, { all: true, versions: ['1.0.0'] },
      { versions: [] }, { from: '1.0.0-beta.32', to: '1.0.0-beta.31' }, { versions: ['beta.31'] }, { every: true }]) {
      expect(parseAppMessage(message({ target }))).toBeNull();
    }
  });
});

describe('app message parsing', () => {
  it('accepts a complete message and keeps only known fields', () => {
    const parsed = parseAppMessage(message({ channels: ['store', 'store', 'desktop'], link: { url: 'https://desk2d.com/changelog/', labelEn: 'Read more', labelDa: 'Læs mere' }, extra: 1 }));
    expect(parsed).toEqual({ ...message(), channels: ['store', 'desktop'], link: { url: 'https://desk2d.com/changelog/', labelEn: 'Read more', labelDa: 'Læs mere' } });
  });

  it('rejects unsafe or incomplete messages', () => {
    const bad = [
      message({ id: 'Bad Id' }),
      message({ titleDa: '' }),
      message({ bodyEn: 'x'.repeat(601) }),
      message({ expires: '2027-02-30' }),
      message({ expires: undefined }),
      message({ channels: ['mobile'] }),
      message({ channels: [] }),
      message({ link: { url: 'https://evil.example/', labelEn: 'Go', labelDa: 'Gå' } }),
      message({ link: { url: 'http://desk2d.com/', labelEn: 'Go', labelDa: 'Gå' } }),
      message({ link: { url: 'ms-windows-store://pdp/?productid=9PDX50LBDZB5', labelEn: 'Go', labelDa: 'Gå' } }),
      message({ link: { url: 'https://desk2d.com/', labelEn: '', labelDa: 'Gå' } }),
    ];
    for (const raw of bad) expect(parseAppMessage(raw)).toBeNull();
  });

  it('drops repeated ids and caps a flooded feed', () => {
    const feed = [message(), message({ titleEn: 'Second copy' }), ...Array.from({ length: 40 }, (_, i) => message({ id: `m-${i}x` }))];
    const parsed = parseAppMessages(feed);
    expect(parsed[0].titleEn).toBe('Title');
    expect(parsed.filter((m) => m.id === 'beta31-notice')).toHaveLength(1);
    expect(parsed.length).toBeLessThanOrEqual(20);
    expect(parseAppMessages('nope')).toEqual([]);
    expect(parseAppMessages(undefined)).toEqual([]);
  });
});

describe('which message is shown', () => {
  it('shows a message through its last local day and not after', () => {
    const m = parseAppMessage(message({ expires: '2026-12-22' }))!;
    expect(localDateString(NOW)).toBe('2026-12-22');
    expect(isAppMessageVisible(m, ctx())).toBe(true);
    expect(isAppMessageVisible(m, ctx({ now: new Date(2026, 11, 23, 0, 1) }))).toBe(false);
  });

  it('respects channels for web, desktop, portable and Store', () => {
    const m = parseAppMessage(message({ channels: ['store'] }))!;
    expect(isAppMessageVisible(m, ctx({ channel: 'store' }))).toBe(true);
    expect(isAppMessageVisible(m, ctx({ channel: 'desktop' }))).toBe(false);
    expect(isAppMessageVisible(m, ctx({ channel: null }))).toBe(false);
    expect(resolveAppMessageChannel('web', 'web')).toBe('web');
    expect(resolveAppMessageChannel('desktop-loopback', 'unknown')).toBe('portable');
    expect(resolveAppMessageChannel('tauri', 'msix')).toBe('store');
    expect(resolveAppMessageChannel('tauri', 'nsis')).toBe('desktop');
    expect(resolveAppMessageChannel('unknown', 'unknown')).toBeNull();
  });

  it('shows one message at a time in feed order, skipping dismissed and session-hidden ones', () => {
    const list = parseAppMessages([message({ id: 'first-one' }), message({ id: 'second-one' }), message({ id: 'third-one' })]);
    expect(selectAppMessage(list, ctx())?.id).toBe('first-one');
    expect(selectAppMessage(list, ctx({ dismissed: new Set(['first-one']) }))?.id).toBe('second-one');
    expect(selectAppMessage(list, ctx({ dismissed: new Set(['first-one']), hidden: new Set(['second-one']) }))?.id).toBe('third-one');
    expect(selectAppMessage(list, ctx({ currentVersion: '1.0.0-beta.30' }))).toBeNull();
  });

  it('remembers "Don\'t show again" as message ids only, bounded and robust to bad storage', () => {
    const store = memoryStorage();
    dismissAppMessage('first-one', store);
    dismissAppMessage('first-one', store);
    dismissAppMessage('second-one', store);
    expect(JSON.parse(store.map.get(APP_MESSAGES_DISMISSED_STORAGE_KEY)!)).toEqual(['first-one', 'second-one']);
    expect([...store.map.keys()]).toEqual([APP_MESSAGES_DISMISSED_STORAGE_KEY]);
    for (let i = 0; i < 250; i++) dismissAppMessage(`id-${i}`, store);
    const kept = readDismissedAppMessages(store);
    expect(kept.size).toBe(200);
    expect(kept.has('id-249')).toBe(true);
    store.map.set(APP_MESSAGES_DISMISSED_STORAGE_KEY, '{broken');
    expect(readDismissedAppMessages(store).size).toBe(0);
    const throwing: PreferenceStorageLike = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(dismissAppMessage('first-one', throwing).has('first-one')).toBe(true);
    expect(readDismissedAppMessages(null).size).toBe(0);
  });
});

describe('message sources', () => {
  it('keeps the last local day available even west of UTC', () => {
    const data = { schemaVersion: 1, messages: [message({ expires: '2026-12-26' })] };
    const published = (at: string) => validateAppMessages(data, earliestMessageDate(Date.parse(at))).messages;
    expect(published('2026-12-27T00:01:00Z')).toHaveLength(1);
    expect(published('2026-12-27T11:59:59Z')).toHaveLength(1);
    expect(published('2026-12-27T12:00:00Z')).toHaveLength(0);
  });

  it('ships no active messages', () => {
    expect(website.messages).toEqual([]);
    const check = validateAppMessages(website, '2026-12-22');
    expect(check.problems).toEqual([]);
    expect(check.messages).toEqual([]);
  });

  it('keeps the test fixture to exactly one valid message in both validators', () => {
    expect(fixture.messages).toHaveLength(1);
    expect(validateAppMessages(fixture, '2026-12-22')).toEqual({ problems: [], messages: fixture.messages, expired: [] });
    expect(parseAppMessages(fixture.messages)).toHaveLength(1);
  });

  it('website validator and app parser agree on valid and invalid examples', () => {
    const examples = [
      message(),
      message({ target: { all: true, except: ['1.0.0-beta.33'] } }),
      message({ target: { from: '1.0.0-beta.31', to: '1.0.0-beta.32' }, channels: ['web', 'portable'] }),
      message({ link: { url: 'https://github.com/owskov/Desk2D/releases/tag/v1.0.0-beta.36', labelEn: 'Release', labelDa: 'Udgivelse' } }),
      message({ target: {} }),
      message({ target: { all: true, to: '1.0.0' } }),
      message({ target: { from: '1.0.0-beta.32', to: '1.0.0-beta.31' } }),
      message({ target: { versions: ['v1.0.0-beta.31x!'] } }),
      message({ id: 'x' }),
      message({ expires: '2027-13-01' }),
      message({ channels: ['mobile'] }),
      message({ link: { url: 'https://example.com/', labelEn: 'a', labelDa: 'b' } }),
      message({ link: { url: 'MS-WINDOWS-STORE://pdp/?productid=9PDX50LBDZB5', labelEn: 'Store', labelDa: 'Store' } }),
      message({ titleEn: 'x'.repeat(121) }),
    ];
    for (const raw of examples) {
      const app = parseAppMessage(raw) !== null;
      const site = validateAppMessages({ schemaVersion: 1, messages: [raw] }, '2026-12-22').problems.length === 0;
      expect({ raw, app }).toEqual({ raw, app: site });
    }
  });

  it('fails the website build on repeated ids and unknown fields, and leaves expired messages out', () => {
    const dup = validateAppMessages({ schemaVersion: 1, messages: [message(), message()] }, '2026-12-22');
    expect(dup.problems.join(' ')).toMatch(/used twice/);
    expect(dup.messages).toEqual([]);
    expect(validateAppMessages({ schemaVersion: 1, messages: [message({ colour: 'red' })] }, '2026-12-22').problems.join(' ')).toMatch(/unknown field "colour"/);
    const old = validateAppMessages({ schemaVersion: 1, messages: [message({ expires: '2026-12-21' })] }, '2026-12-22');
    expect(old).toEqual({ problems: [], messages: [], expired: ['beta31-notice'] });
  });
});

describe('messages arrive with the existing update check', () => {
  const manifest = {
    schemaVersion: 1,
    version: '1.0.0-beta.31',
    date: '2026-12-22',
    status: 'released',
    headlineEn: 'h',
    headlineDa: 'h',
    summaryEn: '',
    summaryDa: '',
    changelogUrl: 'https://desk2d.com/changelog/',
    changelogUrlDa: 'https://desk2d.com/da/changelog/',
    highlights: [],
    downloads: {},
    messages: fixture.messages,
  };
  const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
  let feed: unknown[] = [];

  beforeEach(() => {
    _resetAppUpdaterForTest();
    feed = [];
  });

  function start(runtime: 'web' | 'desktop-loopback' | 'tauri', fetchFn: ReturnType<typeof vi.fn>, tauriInvoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>) {
    initAppUpdater({ currentVersion: '1.0.0-beta.31', runtime, platform: 'windows', storage: memoryStorage(), fetchFn: fetchFn as unknown as typeof fetch, tauriInvoke: tauriInvoke ?? null, startupDelayMs: Infinity });
    subscribeAppMessagesFeed((f) => { feed = f; });
  }

  it('web: reads messages from the same-origin /version.json, without cookies', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json(manifest));
    start('web', fetchFn);
    await checkForAppUpdates({ manual: false });
    expect(fetchFn).toHaveBeenCalledWith('/version.json', expect.objectContaining({ credentials: 'omit', cache: 'no-store' }));
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(parseAppMessages(feed).map((m) => m.id)).toEqual(['test-fixture-update-advice']);
  });

  it('update checks Off: no request and no message', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json(manifest));
    start('web', fetchFn);
    setAppUpdateMode('off');
    await checkForAppUpdates({ manual: false });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(feed).toEqual([]);
  });

  it('switching checks off withdraws an existing message, including during a pending check', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json(manifest));
    start('web', fetchFn);
    await checkForAppUpdates({ manual: false });
    expect(feed).toHaveLength(1);
    const pending = checkForAppUpdates({ manual: true });
    setAppUpdateMode('off');
    expect(feed).toEqual([]);
    await pending;
    expect(feed).toEqual([]);
  });

  it('portable: only through the launcher, never before it is confirmed', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json(manifest));
    start('desktop-loopback', fetchFn);
    await checkForAppUpdates({ manual: false });
    expect(fetchFn).not.toHaveBeenCalled();
    notifyLoopbackLauncherAvailable(true);
    await checkForAppUpdates({ manual: false });
    expect(fetchFn.mock.calls.map((c) => c[0])).toEqual(['/__check-update']);
    expect(parseAppMessages(feed)).toHaveLength(1);
  });

  it('does not contact the website when Windows cannot identify the package at all', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json(manifest));
    const invoke = vi.fn(async () => { throw new Error('No response from host'); });
    start('tauri', fetchFn, invoke);
    await checkForAppUpdates({ manual: false });
    expect((await checkForAppUpdates({ manual: true })).status).toBe('error');
    expect(fetchFn).not.toHaveBeenCalled();
    expect(feed).toEqual([]);
  });

  it('Microsoft Store: the check asks only the Store, so no request to desk2d.com and no message', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json(manifest));
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_updater_capabilities') {
        return { configured: false, inAppSupported: false, platform: 'windows', arch: 'x64', bundleKind: 'msix', currentVersion: '1.0.0-beta.31' };
      }
      if (cmd === 'store_update') return 'current';
      return null;
    });
    start('tauri', fetchFn, invoke);
    const state = await checkForAppUpdates({ manual: false });
    expect(state.updateSource).toBe('store');
    expect(fetchFn).not.toHaveBeenCalled();
    expect(feed).toEqual([]);
  });

  it('a later manifest without messages withdraws them; an invalid manifest changes nothing', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(json(manifest)).mockResolvedValueOnce(json({ broken: true })).mockResolvedValueOnce(json({ ...manifest, messages: undefined }));
    start('web', fetchFn);
    await checkForAppUpdates({ manual: true });
    expect(parseAppMessages(feed)).toHaveLength(1);
    await checkForAppUpdates({ manual: true });
    expect(parseAppMessages(feed)).toHaveLength(1);
    await checkForAppUpdates({ manual: true });
    expect(feed).toEqual([]);
  });
});
