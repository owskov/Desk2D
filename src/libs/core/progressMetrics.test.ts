import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  initialProgress,
  advanceProgress,
  drainProgress,
  progress,
  setProgressOptIn,
  startProgress,
  progressExport,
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
  it('keeps raw inputs out of reports, clears opt-out and treats browser downloads separately', async () => {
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
    startProgress('web', false);
    progress('result');
    expect(store.size).toBe(0);
    expect(setProgressOptIn(true, 'work', 'wood', true)).toBe(true);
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
    expect(store.size).toBe(0);
  });
});
