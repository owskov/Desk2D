import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  initialProgress,
  advanceProgress,
  drainProgress,
  progress,
  setProgressOptIn,
  startProgress,
  progressExport,
  progressChoice,
  progressAnswersSaved,
  progressEnabled,
} from './progressMetrics';

const DAY = 86400000;
const day = Math.floor(Date.UTC(2026, 11, 17) / DAY);
describe('optional progress counters', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  it('keeps cohort weeks independent of calendar rollover and does not count repeat clicks', () => {
    const s = initialProgress(day);
    const received: typeof s.queue = [];
    for (const n of [0, 0, 4, 5, 7, 13, 28, 34, 35]) {
      advanceProgress(s, day + n, 'result', 7200000);
      drainProgress(s, () => crypto.randomUUID());
      received.push(...s.queue.splice(0));
    }
    drainProgress(s, () => crypto.randomUUID());
    const total = (key: string) => received.reduce((n, b) => n + (b.counts[key] || 0), 0);
    for (const key of ['start', 'value_7', 'value_28', 'first_week_repeat', 'first_week_heavy', 'activated'])
      expect(total(key), key).toBe(1);
    expect(total('min_120')).toBe(8);
    expect(total('value_1')).toBe(0);
  });
  it('counts preview once per calendar window across New Year', () => {
    const first = Math.floor(Date.UTC(2026, 11, 31) / DAY);
    const s = initialProgress(first);
    for (const n of [0, 0, 1, 1, 4, 4]) advanceProgress(s, first + n, 'preview');
    drainProgress(s, () => crypto.randomUUID());
    const total = (key: string) => s.queue.reduce((sum, b) => sum + (b.counts[key] || 0), 0);
    expect(total('preview')).toBe(3);
    expect(total('preview_week')).toBe(2);
    expect(total('preview_month')).toBe(2);
  });
  it('matches 1,000 known profiles across 90 days, including silent dropouts', () => {
    const total: Record<string, number> = {};
    for (let i = 0; i < 1000; i++) {
      const s = initialProgress(day);
      for (let d = 0; d < 90; d++) {
        if ((d > 0 && i >= 500) || (d > 6 && i >= 300) || (d > 13 && i >= 100)) continue;
        advanceProgress(s, day + d, 'open', i < 100 ? 3 * 3600000 : 180000);
        if (i < 600) advanceProgress(s, day + d, 'result');
        if (i < 300) advanceProgress(s, day + d, 'result');
        drainProgress(s, () => String(i));
        for (const b of s.queue) for (const [k, n] of Object.entries(b.counts)) total[k] = (total[k] || 0) + n;
        s.queue = [];
      }
    }
    expect(total).toMatchObject({
      start: 1000,
      activated: 600,
      return_1: 500,
      value_1: 500,
      return_7: 300,
      value_7: 300,
      return_28: 100,
      value_28: 100,
      first_week_repeat: 500,
      first_week_heavy: 100,
      min_120: 9000,
    });
  });
  function fixture() {
    vi.useFakeTimers();
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    };
    const fetch = vi.fn(async () => ({ ok: false }));
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', {
      location: { protocol: 'https:', hostname: 'desk2d.com', origin: 'https://desk2d.com' },
      localStorage: storage,
      addEventListener: vi.fn(),
      setInterval: vi.fn(),
    });
    vi.stubGlobal('document', { addEventListener: vi.fn() });
    vi.stubGlobal('innerWidth', 1400);
    vi.stubGlobal('navigator', { locks: { request: async (...a: any[]) => a.at(-1)({}) } });
    vi.stubGlobal('fetch', fetch);
    const listeners = new Map<string, (event: Partial<StorageEvent>) => void>();
    vi.mocked(window.addEventListener).mockImplementation((name, fn) => {
      listeners.set(name, fn as (event: Partial<StorageEvent>) => void);
    });
    return { store, fetch, listeners };
  }
  const key = 'desk2d_progress_v1';
  const opt = 'desk2d_progress_opt_v1';
  const main = 'desk2d_usage_counter_enabled_v1';

  it.each([
    ['tauri', 'macos', 'dmg'],
    ['tauri', 'dmg', 'dmg'],
    ['tauri', 'nsis', 'nsis'],
    ['tauri', 'msi', 'msi'],
    ['tauri', 'msix', 'msix'],
    ['tauri', 'appimage', 'appimage'],
    ['tauri', 'deb', 'deb'],
    ['tauri', 'pwa', 'pwa'],
    ['tauri', 'unrecognized', 'unknown'],
    ['web', 'macos', 'web'],
  ])('reports one daily active profile for %s bundle %s under %s', async (runtime, bundle, channel) => {
    const { store } = fixture();
    startProgress(runtime, false, bundle);
    await vi.advanceTimersByTimeAsync(1);
    const { queue } = JSON.parse(store.get(key)!) as ReturnType<typeof initialProgress>;
    expect(queue.filter(b => b.channel)).toEqual([
      expect.objectContaining({ channel, counts: { active: 1 } }),
    ]);
    expect(queue.filter(b => !b.channel)).toMatchObject([{ counts: { start: 1, active: 1 } }]);
  });

  it.each([
    [null, null, null],
    ['1', null, null],
    ['0', null, false],
    ['false', 'yes', false],
    [null, 'no', false],
    ['1', 'false', false],
    ['1', '0', false],
    [null, 'yes', true],
  ] as const)('reads main %s and extended %s on startup', async (usage, saved, choice) => {
    const { store, fetch } = fixture();
    if (usage) store.set(main, usage);
    if (saved) store.set(opt, saved);
    store.set(key, JSON.stringify(initialProgress(day)));
    startProgress('web', false);
    await vi.advanceTimersByTimeAsync(1);
    expect(progressChoice()).toBe(choice);
    expect(progressEnabled()).toBe(choice !== false);
    expect(store.get(opt) ?? null).toBe(saved);
    expect(store.has(key)).toBe(choice !== false);
    if (choice === false) expect(fetch).not.toHaveBeenCalled();
  });

  it.each([opt, main])('aborts pending reports after another tab disables %s', async (pref) => {
    const { store, fetch, listeners } = fixture();
    startProgress('web', false);
    await vi.advanceTimersByTimeAsync(1);
    const signal = (fetch.mock.calls as unknown as [string, RequestInit][])[0][1].signal!;
    store.set(pref, pref === main ? '0' : 'no');
    store.delete(key);
    listeners.get('storage')!({ key: pref });
    expect(signal.aborted).toBe(true);
    progress('result');
    listeners.get('pagehide')!({});
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledOnce();
    expect(store.has(key)).toBe(false);
  });

  it.each([0, 7, 13, 14])('shares only selected milestones once when saving on day +%i', async (age) => {
    const { store } = fixture();
    vi.setSystemTime(day * DAY);
    startProgress('web', false);
    await vi.advanceTimersByTimeAsync(1);
    vi.setSystemTime((day + age) * DAY);
    progress('result');
    setProgressOptIn(true, 'work', 'metal', true);
    await vi.advanceTimersByTimeAsync(1);
    setProgressOptIn(true, 'work', 'metal', true);
    await vi.advanceTimersByTimeAsync(1);
    const { queue } = JSON.parse(store.get(key)!) as ReturnType<typeof initialProgress>;
    expect(queue.filter(b => b.purpose)).toHaveLength(1);
    const totals = (name: string) => queue.filter(b => b.sector === 'metal' && b.counts[name]).length;
    expect(totals('start')).toBe(age < 14 ? 1 : 0);
    expect(totals('value_7')).toBe(age >= 7 && age < 14 ? 1 : 0);
    expect(totals('web')).toBe(0);
  });

  it('confirms answers only after storage and clears the confirmation on opt-out', async () => {
    fixture();
    startProgress('web', false);
    const saving = setProgressOptIn(true, 'work', 'metal');
    await saving;
    expect(progressAnswersSaved()).toBe(true);
    setProgressOptIn(false);
    expect(progressAnswersSaved()).toBe(false);
    await setProgressOptIn(true);
    expect(progressAnswersSaved()).toBe(false);
  });

  it('does not confirm unavailable reporting or override another tab’s refusal from a stale survey', async () => {
    const { store } = fixture();
    startProgress('web', true);
    expect(await setProgressOptIn(true, 'work')).toBe(false);
    expect(progressChoice()).toBeNull();
    expect(progressAnswersSaved()).toBe(false);
    store.set(opt, 'no');
    startProgress('web', false);
    expect(await setProgressOptIn(true, 'work')).toBe(false);
    expect(progressChoice()).toBe(false);
    expect(store.has(key)).toBe(false);
  });

  it('retries unavailable answers without changing the preference or queueing twice', async () => {
    const { store } = fixture();
    startProgress('web', true);
    expect(await setProgressOptIn(true, 'work', 'metal', true)).toBe(false);
    expect(store.has(key)).toBe(false);
    expect(store.has(opt)).toBe(false);
    startProgress('web', false);
    expect(await setProgressOptIn(true, 'study', 'education')).toBe(true);
    await setProgressOptIn(true, 'work', 'metal', true);
    expect(progressChoice()).toBeNull();
    expect(progressAnswersSaved()).toBe(true);
    const s = JSON.parse(store.get(key)!) as ReturnType<typeof initialProgress>;
    expect(s.queue.filter(b => b.purpose)).toEqual([
      expect.objectContaining({ purpose: 'study', sector: 'education' }),
    ]);
    expect(s.sector).toBeUndefined();
  });

  it('keeps the form available after a failed storage write', async () => {
    const { store } = fixture();
    startProgress('web', false);
    const write = localStorage.setItem;
    localStorage.setItem = () => { throw new Error('Storage unavailable'); };
    try {
      expect(await setProgressOptIn(true, 'study')).toBe(false);
      expect(progressAnswersSaved()).toBe(false);
      expect(store.has(opt)).toBe(false);
    } finally {
      localStorage.setItem = write;
    }
    expect(await setProgressOptIn(true, 'study')).toBe(true);
    expect(progressAnswersSaved()).toBe(true);
  });

  it('keeps answers separate from milestones without explicit sharing', async () => {
    const { store } = fixture();
    startProgress('web', false);
    setProgressOptIn(true, 'personal', 'wood');
    await vi.advanceTimersByTimeAsync(1);
    const s = JSON.parse(store.get(key)!) as ReturnType<typeof initialProgress>;
    expect(s.sector).toBeUndefined();
    expect(s.queue.filter(b => b.sector)).toMatchObject([{ purpose: 'personal', counts: { answer: 1 } }]);
  });

  it('keeps raw inputs out of reports and treats browser downloads separately', async () => {
    const { store, fetch } = fixture();
    startProgress('web', false);
    progressExport({ saved: true, cancelled: false, via: 'browser' }, 'private-name.dxf', false);
    progressExport({ saved: false, cancelled: false, via: 'tauri' }, 'private-name.dxf', false);
    await vi.advanceTimersByTimeAsync(1);
    const raw = store.get('desk2d_progress_v1')!;
    expect(raw).not.toContain('private-name');
    expect(raw).toContain('download_start');
    expect(raw).toContain('fail_dxf');
    expect(raw).not.toContain('"result"');
    expect(fetch).toHaveBeenCalledOnce();
    setProgressOptIn(false);
    progress('result');
    expect([...store]).toEqual([[opt, 'no']]);
    startProgress('web', false);
    expect(progressEnabled()).toBe(false);
    expect(store.has(key)).toBe(false);
  });
});
