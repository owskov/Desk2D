import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  _resetUsageCounterPreferenceMemoryForTest,
  createBlankDocument,
  FEATURE_REGISTRY,
  HELP_ARTICLES,
  PreferenceStorageLike,
  USAGE_COUNTER_ENABLED_STORAGE_KEY,
  writeUsageCounterEnabled,
} from './index';
import {
  _resetUsageAnalyticsForTest,
  ALLOWED_USAGE_COMMANDS,
  ALLOWED_USAGE_EXPORT_FORMATS,
  ALLOWED_USAGE_FEATURE_GROUPS,
  ALLOWED_USAGE_FRICTION_KEYS,
  ALLOWED_USAGE_HELP_ARTICLES,
  UNCOUNTED_COMMANDS,
  UNCOUNTED_FEATURE_GROUPS,
  UNCOUNTED_HELP_ARTICLES,
  ALLOWED_USAGE_INPUT_SOURCES,
  ALLOWED_USAGE_OPEN_FORMATS,
  ALLOWED_USAGE_WORKFLOWS,
  buildUsageSummaryPayload,
  classifyEntitySizeBucket,
  configureUsageAnalyticsRuntime,
  flushUsageSummaryIfNeeded,
  normalizeExportFileFormat,
  normalizeOpenFileFormat,
  persistPendingDeltaNow,
  readStoredUsageSummary,
  recordUsageCommand,
  recordUsageContextSnapshot,
  recordUsageFileExport,
  recordUsageFileOpen,
  recordUsageFriction,
  recordUsageHelpArticle,
  recordUsageWorkflowDone,
  recordUsageWorkflowOpen,
  syncUsageSummaryState,
  USAGE_SUMMARY_ACK_PREFIX,
  USAGE_SUMMARY_INFLIGHT_STORAGE_KEY,
  USAGE_SUMMARY_LOG_PREFIX,
  USAGE_SUMMARY_MUTEX_X_KEY,
  USAGE_SUMMARY_MUTEX_Y_KEY,
  USAGE_SUMMARY_SPILL_PREFIX,
  USAGE_SUMMARY_STORAGE_KEY,
} from './usageAnalytics';
import { downloadBlobFile } from './fileDownload';
import { commitScriptMutationAndReportSuccess } from '../../components/ScriptConsolePanel';
import {
  _resetAppUpdaterForTest,
  initAppUpdater,
  setAppUsageCounterEnabled,
} from './appUpdater';
// @ts-expect-error — plain ESM Cloudflare Function module tested for exact allowlist parity
import { USAGE_SUMMARY_ALLOWLISTS as SERVER_ALLOWLISTS } from '../../../website/functions/api/track.js';

function makeMemoryStorage(): PreferenceStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem(k: string) {
      return map.has(k) ? map.get(k)! : null;
    },
    setItem(k: string, v: string) {
      map.set(k, String(v));
    },
    removeItem(k: string) {
      map.delete(k);
    },
  };
}

describe('Anonymous ID-free usage pattern & feature summary analytics (F-003)', () => {
  afterEach(() => {
    _resetAppUpdaterForTest();
    _resetUsageAnalyticsForTest();
    _resetUsageCounterPreferenceMemoryForTest();
    vi.restoreAllMocks();
  });

  it('maintains 100% exact allowlist parity between client registries and server /api/track', () => {
    // Every group and article is counted, except the few that wait for the owner's approval to be measured.
    for (const spec of FEATURE_REGISTRY) {
      expect(ALLOWED_USAGE_FEATURE_GROUPS.has(spec.id)).toBe(!UNCOUNTED_FEATURE_GROUPS.has(spec.id));
    }
    for (const art of HELP_ARTICLES) {
      expect(ALLOWED_USAGE_HELP_ARTICLES.has(art.id)).toBe(!UNCOUNTED_HELP_ARTICLES.has(art.id));
    }
    // These features stay out of statistics until measurement is approved.
    expect(UNCOUNTED_FEATURE_GROUPS).toEqual(new Set(['quick_band', 'linked_iso_views']));
    expect(UNCOUNTED_HELP_ARTICLES).toEqual(new Set(['quick-band', 'linked-iso-views']));
    for (const command of ['QUICKBAR', 'DIMEDIT', 'ISOLINK', 'MAKERAIL']) {
      expect(UNCOUNTED_COMMANDS.has(command)).toBe(true);
      expect(ALLOWED_USAGE_COMMANDS.has(command)).toBe(false);
    }

    const eqSets = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
      expect([...a].sort()).toEqual([...b].sort());
    };
    eqSets(ALLOWED_USAGE_FEATURE_GROUPS, SERVER_ALLOWLISTS.g);
    eqSets(ALLOWED_USAGE_COMMANDS, SERVER_ALLOWLISTS.c);
    eqSets(ALLOWED_USAGE_OPEN_FORMATS, SERVER_ALLOWLISTS.of);
    eqSets(ALLOWED_USAGE_EXPORT_FORMATS, SERVER_ALLOWLISTS.ef);
    eqSets(ALLOWED_USAGE_HELP_ARTICLES, SERVER_ALLOWLISTS.h);
    eqSets(ALLOWED_USAGE_WORKFLOWS, SERVER_ALLOWLISTS.so);
    eqSets(ALLOWED_USAGE_WORKFLOWS, SERVER_ALLOWLISTS.sd);
    eqSets(ALLOWED_USAGE_FRICTION_KEYS, SERVER_ALLOWLISTS.se);
    eqSets(ALLOWED_USAGE_INPUT_SOURCES, SERVER_ALLOWLISTS.in);
  });

  it('classifies entity size buckets and file formats without ever storing filenames', () => {
    expect(classifyEntitySizeBucket(0)).toBe('empty');
    expect(classifyEntitySizeBucket(1)).toBe('xs');
    expect(classifyEntitySizeBucket(25)).toBe('xs');
    expect(classifyEntitySizeBucket(26)).toBe('s');
    expect(classifyEntitySizeBucket(500)).toBe('m');
    expect(classifyEntitySizeBucket(2500)).toBe('l');
    expect(classifyEntitySizeBucket(10000)).toBe('xl');

    expect(normalizeOpenFileFormat('C:\\Secret\\ClientFloorplan.DWG')).toBe('dwg');
    expect(normalizeOpenFileFormat('laser-part.dxf')).toBe('dxf');
    expect(normalizeOpenFileFormat('logo.svg')).toBe('svg');
    expect(normalizeOpenFileFormat('drawing.pdf')).toBe('pdf');
    expect(normalizeOpenFileFormat('template.dwt')).toBe('dwt');
    expect(normalizeOpenFileFormat('photo.jpeg')).toBe('image');
    expect(normalizeOpenFileFormat('image')).toBe('image');
    expect(normalizeOpenFileFormat('unknown.xyz')).toBe('other');

    expect(normalizeExportFileFormat('sheet_01.nc')).toBe('gcode');
    expect(normalizeExportFileFormat('bundle.zip')).toBe('zip');
    expect(normalizeExportFileFormat('bom.csv')).toBe('csv');
    expect(normalizeExportFileFormat('review.html')).toBe('html');
    expect(normalizeExportFileFormat('plan.f2d')).toBe('f2d');
  });

  it('skips recording and flushing when disabled or on loopback/webdriver/self-hosted environments', async () => {
    const store = makeMemoryStorage();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202 });

    configureUsageAnalyticsRuntime('web', {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      windowLike: { location: { origin: 'http://localhost:5173', hostname: 'localhost', protocol: 'http:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    });
    expect(recordUsageCommand('LINE', 'ribbon')).toBe(false);
    expect(store.map.size).toBe(0);

    configureUsageAnalyticsRuntime('web', {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      windowLike: { location: { origin: 'https://cad.company.internal', hostname: 'cad.company.internal', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    });
    expect(recordUsageCommand('LINE', 'ribbon')).toBe(false);
    expect(store.map.size).toBe(0);

    configureUsageAnalyticsRuntime('web', {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: true },
    });
    expect(recordUsageCommand('LINE', 'ribbon')).toBe(false);
    expect(store.map.size).toBe(0);

    writeUsageCounterEnabled(false, store);
    configureUsageAnalyticsRuntime('web', {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    });
    expect(recordUsageCommand('LINE', 'ribbon')).toBe(false);
    const res = await flushUsageSummaryIfNeeded({
      mode: 'exit',
      currentVersion: '1.0.0-beta.8',
      runtime: 'web',
    });
    expect(res).toEqual({ sent: false, skipped: 'disabled' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never writes an empty envelope on idle boot and seeds new UTC day context across midnight', () => {
    const store = makeMemoryStorage();
    const env = {
      storage: store,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const day1 = Date.UTC(2026, 11, 9, 23, 55, 0);
    // Idle boot snapshot: must NOT create a localStorage entry when 0 user actions occurred
    expect(
      recordUsageContextSnapshot(
        { preview: true, theme: 'light', units: 'in', entityCount: 400 },
        { nowMs: day1, env },
      ),
    ).toBe(true);
    expect(store.getItem(USAGE_SUMMARY_STORAGE_KEY)).toBeNull();

    // First real action happens after UTC midnight without re-firing the context effect
    const day2 = Date.UTC(2026, 11, 10, 0, 5, 0);
    expect(recordUsageCommand('LINE', 'ribbon', { nowMs: day2, env })).toBe(true);
    const stored = readStoredUsageSummary(store);
    expect(stored.current?.day).toBe('2026-12-10');
    expect(stored.current?.ctx).toEqual({
      preview: true,
      theme: 'light',
      units: 'in',
      size: 'm',
      sample: 0,
    });
  });

  it('preserves >32 distinct commands in storage and delivers all of them across multiple rollover batches', async () => {
    const store = makeMemoryStorage();
    const sentBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body)));
      return { ok: true, status: 202 };
    });
    const env = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const day1 = Date.UTC(2026, 11, 9, 10, 0, 0);
    const fortyCommands = [...ALLOWED_USAGE_COMMANDS].sort().slice(0, 40);
    for (const cmd of fortyCommands) {
      expect(recordUsageCommand(cmd, 'ribbon', { nowMs: day1, env })).toBe(true);
    }

    // All 40 commands MUST remain in storage (never truncated to 32 on read!)
    const storedBefore = readStoredUsageSummary(store);
    expect(Object.keys(storedBefore.current?.counts.c || {})).toHaveLength(40);

    // Next UTC day rollover drains all 40 commands across 2 batches (32 + 8) with exact reach!
    const day2 = Date.UTC(2026, 11, 10, 9, 0, 0);
    const r = await flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 },
      env,
    );
    expect(r.sent).toBe(true);
    expect(r.batchesSent).toBe(2);
    expect(sentBodies).toHaveLength(2);

    const c1 = Object.keys((sentBodies[0].c as Record<string, number>) || {});
    const c2 = Object.keys((sentBodies[1].c as Record<string, number>) || {});
    expect(c1).toHaveLength(32);
    expect(c2).toHaveLength(8);
    expect(new Set([...c1, ...c2]).size).toBe(40);
    expect(sentBodies[0].cont).toBe(false);
    expect(sentBodies[0].day).toBe('2026-12-09');
    expect(sentBodies[1].cont).toBe(true);
    expect(sentBodies[1].day).toBe('2026-12-09');
    const nr2 = (sentBodies[1].nr as string[]) || [];
    for (const cmd of c2) {
      expect(nr2).toContain(`c:${cmd}`);
    }
    expect(readStoredUsageSummary(store).prior).toBeUndefined();
  });

  it('remembers ALL >64 keys acknowledged in an initial flush so continuations never double-count reach', async () => {
    const store = makeMemoryStorage();
    const sentBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body)));
      return { ok: true, status: 202 };
    });
    const env = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const t1 = Date.UTC(2026, 11, 9, 10, 0, 0);
    // Record >70 distinct tokens across c, g, of, ef, h, so, sd, se, in
    for (const cmd of [...ALLOWED_USAGE_COMMANDS].slice(0, 28)) {
      recordUsageCommand(cmd, 'ribbon', { nowMs: t1, env });
    }
    for (const art of [...ALLOWED_USAGE_HELP_ARTICLES].slice(0, 20)) {
      recordUsageHelpArticle(art, { nowMs: t1, env });
    }
    for (const wf of [...ALLOWED_USAGE_WORKFLOWS].slice(0, 15)) {
      recordUsageWorkflowOpen(wf, { nowMs: t1, env });
      recordUsageWorkflowDone(wf, { nowMs: t1, env });
    }

    const r1 = await flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 + 1000 },
      env,
    );
    expect(r1.sent).toBe(true);
    expect(r1.cont).toBe(false);

    const firstDoneKeys = Object.keys((sentBodies[0].sd as Record<string, number>) || {});
    expect(firstDoneKeys.length).toBe(15);
    const totalFirstTokens = ['g', 'c', 'of', 'ef', 'h', 'so', 'sd', 'se', 'in'].reduce(
      (acc, cat) => acc + Object.keys((sentBodies[0][cat] as Record<string, number>) || {}).length,
      0,
    );
    expect(totalFirstTokens).toBeGreaterThan(64);

    // Repeating an already-acknowledged workflow key later the same day must NOT emit it in nr!
    const repeatedWf = firstDoneKeys[firstDoneKeys.length - 1];
    const t2 = t1 + 90_000;
    recordUsageWorkflowDone(repeatedWf, { nowMs: t2, env });
    const r2 = await flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t2 },
      env,
    );
    expect(r2.sent).toBe(true);
    expect(r2.cont).toBe(true);
    expect(sentBodies[1].sd).toEqual({ [repeatedWf]: 1 });
    expect('nr' in sentBodies[1]).toBe(false);
  });

  it('optimistically drains on background hide & releases lease immediately so pagehide never double-counts or orphans lease', async () => {
    const store = makeMemoryStorage();
    let resolveBg!: (val: { ok: boolean; status: number }) => void;
    const sentBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body)));
      return new Promise<{ ok: boolean; status: number }>((resolve) => {
        resolveBg = resolve;
      });
    });
    const env = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const t1 = Date.UTC(2026, 11, 9, 23, 59, 59);
    recordUsageCommand('LINE', 'ribbon', { nowMs: t1, env });

    // Start background flush (tab closing sequence: visibilitychange:hidden fires before pagehide)
    const bgPromise = flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 },
      env,
    );
    // Even BEFORE fetch resolves (simulating tab death!), storage is already drained and lease is released!
    expect(store.getItem(USAGE_SUMMARY_INFLIGHT_STORAGE_KEY)).toBeNull();
    expect(readStoredUsageSummary(store).current?.counts.c).toEqual({});

    // Milliseconds later across UTC midnight (00:00:01), pagehide exit flush fires -> ZERO duplicate send!
    const exitRes = await flushUsageSummaryIfNeeded(
      { mode: 'exit', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 + 2000 },
      env,
    );
    expect(exitRes).toEqual({ sent: false, skipped: 'empty' });
    expect(sentBodies).toHaveLength(1);

    resolveBg({ ok: true, status: 202 });
    const bgRes = await bgPromise;
    expect(bgRes.sent).toBe(true);
  });

  it('prevents duplicate sends when a rollover flush is in-flight across exit/sibling calls', async () => {
    const store = makeMemoryStorage();
    let resolveRollover!: (val: { ok: boolean; status: number }) => void;
    const fetchMock = vi.fn().mockImplementation(
      () => new Promise<{ ok: boolean; status: number }>((resolve) => {
        resolveRollover = resolve;
      }),
    );
    const env = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const day1 = Date.UTC(2026, 11, 9, 20, 0, 0);
    recordUsageCommand('LASERCLEAN', 'ribbon', { nowMs: day1, env });

    const day2 = Date.UTC(2026, 11, 10, 8, 0, 0);
    const rolloverPromise = flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 },
      env,
    );
    // Concurrent exit flush for the same immutable UTC day must see in-flight and skip!
    const exitRes = await flushUsageSummaryIfNeeded(
      { mode: 'exit', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 + 500 },
      env,
    );
    expect(exitRes).toEqual({ sent: false, skipped: 'in-flight', slot: 'prior', day: '2026-12-09' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveRollover({ ok: true, status: 202 });
    const r = await rolloverPromise;
    expect(r.sent).toBe(true);
  });

  it('restores complete prior-day context AND continuation newlyReached when an optimistic exit flush fails', async () => {
    const store = makeMemoryStorage();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 202 })
      .mockResolvedValueOnce({ ok: false, status: 503 });
    const env = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const day1 = Date.UTC(2026, 11, 9, 12, 0, 0);
    recordUsageContextSnapshot({ preview: true, theme: 'light', units: 'in', entityCount: 8000 }, { nowMs: day1, env });
    recordUsageCommand('LINE', 'ribbon', { nowMs: day1, env });
    // Flush 1 succeeds (`sentAny = true`, reached includes c:LINE)
    const r1 = await flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day1 + 1000 },
      env,
    );
    expect(r1.sent).toBe(true);

    // Later on day1: record NEST (continuation), then day rolls over and exit flush of prior fails with 503!
    recordUsageCommand('NEST', 'cli', { nowMs: day1 + 70_000, env });
    const day2 = Date.UTC(2026, 11, 10, 8, 0, 0);
    const rFail = await flushUsageSummaryIfNeeded(
      { mode: 'exit', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 },
      env,
    );
    expect(rFail.sent).toBe(false);
    expect(rFail.skipped).toBe('failed');

    // Prior bucket MUST be restored with original context (preview/light/in/xl) AND c:NEST removed from reached!
    const restored = readStoredUsageSummary(store);
    expect(restored.prior?.day).toBe('2026-12-09');
    expect(restored.prior?.counts.c.NEST).toBe(1);
    expect(restored.prior?.ctx).toEqual({
      preview: true,
      theme: 'light',
      units: 'in',
      size: 'xl',
      sample: 0,
    });
    expect(restored.prior?.sentAny).toBe(true);
    expect(restored.prior?.reached).toContain('c:LINE');
    expect(restored.prior?.reached).not.toContain('c:NEST');
    expect(restored.prior?.reached).not.toContain('g:nesting_2d');
  });

  it('enforces write-once fallback isolation and never resurrects storage after concurrent opt-out', async () => {
    const backing = new Map<string, string>();
    let onWriteHook: (() => void) | null = null;
    const sharedStore: PreferenceStorageLike & { length: number; key: (i: number) => string | null } = {
      get length() {
        return backing.size;
      },
      key(i: number) {
        return Array.from(backing.keys())[i] ?? null;
      },
      getItem(k: string) {
        return backing.has(k) ? backing.get(k)! : null;
      },
      setItem(k: string, v: string) {
        if (k.startsWith(USAGE_SUMMARY_SPILL_PREFIX) && onWriteHook) {
          const fn = onWriteHook;
          onWriteHook = null;
          fn();
        }
        backing.set(k, String(v));
      },
      removeItem(k: string) {
        backing.delete(k);
      },
    };

    vi.resetModules();
    const workerA = await import('./usageAnalytics');
    vi.resetModules();
    const workerB = await import('./usageAnalytics');

    const makeEnv = () => ({
      storage: sharedStore,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    });
    const envA = makeEnv();
    const envB = makeEnv();
    workerA.configureUsageAnalyticsRuntime('web', envA);
    workerB.configureUsageAnalyticsRuntime('web', envB);

    const t1 = Date.UTC(2026, 11, 9, 10, 0, 0);
    workerA.recordUsageCommand('LINE', 'ribbon', { nowMs: t1, env: envA });

    // Interleave Worker A recording ARC right before Worker B writes CIRCLE:
    // Both write to disjoint write-once entries (ZERO shared-envelope RMW!).
    onWriteHook = () => {
      workerA.recordUsageCommand('ARC', 'ribbon', { nowMs: t1, env: envA });
    };
    workerB.recordUsageCommand('CIRCLE', 'ribbon', { nowMs: t1, env: envB });

    expect(workerA.readStoredUsageSummary(sharedStore).current?.counts.c).toEqual({
      LINE: 1,
      ARC: 1,
      CIRCLE: 1,
    });

    // Concurrent opt-out right before Worker A commits TRIM must wipe ALL keys and never resurrect data
    onWriteHook = () => {
      backing.set(USAGE_COUNTER_ENABLED_STORAGE_KEY, '0');
      for (const k of Array.from(backing.keys())) {
        if (k !== USAGE_COUNTER_ENABLED_STORAGE_KEY) backing.delete(k);
      }
    };
    workerA.recordUsageCommand('TRIM', 'ribbon', { nowMs: t1, env: envA });
    const remainingDataKeys = Array.from(backing.keys()).filter((k) => k !== USAGE_COUNTER_ENABLED_STORAGE_KEY);
    expect(remainingDataKeys).toEqual([]);

    workerA._resetUsageAnalyticsForTest();
    workerB._resetUsageAnalyticsForTest();
  });

  it('does not let prior rollover flush put current day on cooldown, and survives clock skew + quota fallback + opt-out', async () => {
    const store = makeMemoryStorage();
    const sentBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body)));
      return { ok: true, status: 202 };
    });
    const env = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const day1 = Date.UTC(2026, 11, 9, 15, 0, 0);
    recordUsageCommand('LINE', 'ribbon', { nowMs: day1, env });

    // Day 2: rollover flushes prior (day1), then 5s later user runs TRIM and hides tab -> MUST NOT be cooldown-blocked!
    const day2 = Date.UTC(2026, 11, 10, 9, 0, 0);
    const rPrior = await flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 },
      env,
    );
    expect(rPrior).toEqual({ sent: true, slot: 'prior', day: '2026-12-09', cont: false });

    recordUsageCommand('TRIM', 'ribbon', { nowMs: day2 + 2000, env });
    const rCurrent = await flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 + 5000 },
      env,
    );
    expect(rCurrent).toEqual({ sent: true, slot: 'current', day: '2026-12-10', cont: false });
    expect(sentBodies).toHaveLength(2);

    // Backwards NTP clock skew: future-dated lease (>35s ahead) must NOT wedge flushes!
    const day3 = Date.UTC(2026, 11, 11, 9, 0, 0);
    recordUsageCommand('CIRCLE', 'ribbon', { nowMs: day3, env });
    store.setItem(
      USAGE_SUMMARY_INFLIGHT_STORAGE_KEY,
      JSON.stringify({ day: '2026-12-11', exp: day3 + 3_600_000, token: 'skewed' }),
    );
    const rSkew = await flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day3 + 1000 },
      env,
    );
    expect(rSkew.sent).toBe(true);

    // Storage quota failure fallback retains counts in memory and wipes cleanly on opt-out
    const throwingStore: PreferenceStorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {},
    };
    const qEnv = {
      storage: throwingStore,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', qEnv);
    recordUsageCommand('OFFSET', 'ribbon', { nowMs: day3, env: qEnv });
    expect(readStoredUsageSummary(throwingStore).current?.counts.c.OFFSET).toBe(1);
    syncUsageSummaryState(false, throwingStore);
    expect(readStoredUsageSummary(throwingStore).current).toBeUndefined();
  });

  it('enforces strict payload byte budget (<= 3600 B) while keeping trimmed keys queued for later batches', () => {
    const store = makeMemoryStorage();
    const env = {
      storage: store,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const t1 = Date.UTC(2026, 11, 9, 16, 0, 0);
    for (const spec of FEATURE_REGISTRY) {
      for (const cmd of spec.commands.slice(0, 6)) {
        recordUsageCommand(cmd, 'ribbon', { nowMs: t1, env });
      }
    }
    for (const art of HELP_ARTICLES) {
      recordUsageHelpArticle(art.id, { nowMs: t1, env });
    }
    const bucket = readStoredUsageSummary(store).current!;
    const built = buildUsageSummaryPayload(
      bucket,
      { runtime: 'web', os: 'windows', currentVersion: '1.0.0-beta.8', lang: 'da' },
      env,
    );
    expect(built).not.toBeNull();
    const bytes = new TextEncoder().encode(JSON.stringify(built!.payload)).byteLength;
    expect(bytes).toBeLessThanOrEqual(3600);
    expect(Object.keys(built!.payload.c || {}).length).toBeLessThanOrEqual(32);
    // newlyReached must match exact keys present in the final trimmed payload!
    const payload = built!.payload;
    const finalKeys = ['g', 'c', 'of', 'ef', 'h', 'so', 'sd', 'se', 'in'].flatMap((cat) =>
      Object.keys((payload[cat as keyof typeof payload] as Record<string, number>) || {}).map(
        (k) => `${cat}:${k}`,
      ),
    );
    expect(built!.newlyReached.sort()).toEqual(finalKeys.sort());
  });

  it('integrates with initAppUpdater & setAppUsageCounterEnabled opt-out wipe', () => {
    const store = makeMemoryStorage();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202 });
    initAppUpdater({
      currentVersion: '1.0.0-beta.8',
      runtime: 'web',
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowTelemetryInTests: true,
      startupDelayMs: Number.POSITIVE_INFINITY,
    });
    expect(recordUsageCommand('LINE', 'ribbon', { env: { storage: store, allowLoopback: true } })).toBe(true);
    expect(readStoredUsageSummary(store).current?.counts.c).toEqual({ LINE: 1 });

    setAppUsageCounterEnabled(false);
    expect(store.getItem(USAGE_SUMMARY_STORAGE_KEY)).toBeNull();
    expect(readStoredUsageSummary(store).current).toBeUndefined();
    expect(recordUsageCommand('LINE', 'ribbon', { env: { storage: store, allowLoopback: true } })).toBe(false);
  });

  it('recovers base active user-day without double-counting features when initial flush fails after a confirmed continuation', async () => {
    const store = makeMemoryStorage();
    let resolveFirst!: (val: { ok: boolean; status: number }) => void;
    const sentBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body));
      sentBodies.push(parsed);
      if (sentBodies.length === 1) {
        return new Promise<{ ok: boolean; status: number }>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({ ok: true, status: 202 });
    });
    const env = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const t1 = Date.UTC(2026, 11, 9, 10, 0, 0);
    recordUsageCommand('LINE', 'ribbon', { nowMs: t1, env });
    // Flush #1 (cont: false, LINE) stays pending
    const p1 = flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 },
      env,
    );

    // 11s later: CIRCLE is recorded and exit continuation succeeds with 202 (confirms continuation, NOT base day!)
    const t2 = t1 + 11_000;
    recordUsageCommand('CIRCLE', 'ribbon', { nowMs: t2, env });
    const r2 = await flushUsageSummaryIfNeeded(
      { mode: 'exit', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t2 },
      env,
    );
    expect(r2.sent).toBe(true);
    expect(sentBodies[1]).toMatchObject({ cont: true, c: { CIRCLE: 1 }, nr: ['c:CIRCLE'] });

    // Now Flush #1 finally fails with 503!
    resolveFirst({ ok: false, status: 503 });
    const r1 = await p1;
    expect(r1.sent).toBe(false);

    // After backoff: user runs CIRCLE again and flushes:
    // Flush #3 recovers base user-day (`cont: false`) with ONLY unreached tokens (`LINE`, `g:draw`, `in:ribbon`)
    // while keeping already-reached `CIRCLE` queued so neither activeUserDays nor CIRCLE reach is lost or doubled!
    const t3 = t2 + 16 * 60 * 1000;
    recordUsageCommand('CIRCLE', 'ribbon', { nowMs: t3, env });
    const r3 = await flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t3 },
      env,
    );
    expect(r3.sent).toBe(true);
    expect(sentBodies[2]).toMatchObject({
      cont: false,
      c: { LINE: 1 },
      g: { core_drafting: 2 },
      in: { ribbon: 2 },
    });
    expect(sentBodies[2].nr).toBeUndefined();
    expect((sentBodies[2].c as Record<string, number>).CIRCLE).toBeUndefined();

    // Flush #4 delivers the queued repeated CIRCLE as a continuation with NO new reach!
    const t4 = t3 + 15_000;
    const r4 = await flushUsageSummaryIfNeeded(
      { mode: 'exit', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t4 },
      env,
    );
    expect(r4.sent).toBe(true);
    expect(sentBodies[3]).toMatchObject({
      cont: true,
      c: { CIRCLE: 1 },
    });
    expect(sentBodies[3].nr).toBeUndefined();

    // Verify exact aggregate semantics across all 3 accepted payloads (sentBodies[1], [2], [3]):
    const accepted = [sentBodies[1], sentBodies[2], sentBodies[3]];
    const activeUserDays = accepted.filter((p) => p.cont === false).length;
    const cmdRuns: Record<string, number> = {};
    const cmdDays: Record<string, number> = {};
    for (const p of accepted) {
      const cMap = (p.c as Record<string, number>) || {};
      for (const [k, v] of Object.entries(cMap)) {
        cmdRuns[k] = (cmdRuns[k] || 0) + v;
        if (p.cont === false) cmdDays[k] = (cmdDays[k] || 0) + 1;
      }
      if (p.cont === true && Array.isArray(p.nr)) {
        for (const tok of p.nr as string[]) {
          if (tok.startsWith('c:')) {
            const k = tok.slice(2);
            cmdDays[k] = (cmdDays[k] || 0) + 1;
          }
        }
      }
    }
    expect(activeUserDays).toBe(1);
    expect(cmdRuns).toEqual({ LINE: 1, CIRCLE: 2 });
    expect(cmdDays).toEqual({ LINE: 1, CIRCLE: 1 });
  });

  it('retries rollover 2xx acknowledgement under mutex contention so accepted counts are never duplicated', async () => {
    const store = makeMemoryStorage();
    const sentBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body)));
      // Hold the storage mutex across the 202 resolution, then release it 60 ms later
      store.setItem(
        USAGE_SUMMARY_MUTEX_Y_KEY,
        JSON.stringify({ token: 'other-tab-brief', exp: Date.now() + 200 }),
      );
      setTimeout(() => {
        store.removeItem?.(USAGE_SUMMARY_MUTEX_Y_KEY);
      }, 60);
      return { ok: true, status: 202 };
    });
    const env = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const day1 = Date.UTC(2026, 11, 9, 10, 0, 0);
    recordUsageCommand('LINE', 'ribbon', { nowMs: day1, env });

    const day2 = Date.UTC(2026, 11, 10, 9, 0, 0);
    const r1 = await flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 },
      env,
    );
    expect(r1).toEqual({ sent: true, slot: 'prior', day: '2026-12-09', cont: false });
    expect(readStoredUsageSummary(store).prior).toBeUndefined();

    // Second rollover flush MUST see empty storage and send ZERO duplicates!
    const r2 = await flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 + 5_000 },
      env,
    );
    expect(r2).toEqual({ sent: false, skipped: 'empty' });
    expect(sentBodies).toHaveLength(1);
  });

  it('preserves a contended prior-day delta across UTC midnight when a new day starts', () => {
    const store = makeMemoryStorage();
    const env = {
      storage: store,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    // Hold a valid mutex while day-1 LINE and day-2 CIRCLE are recorded
    store.setItem(
      USAGE_SUMMARY_MUTEX_Y_KEY,
      JSON.stringify({ token: 'busy-tab', exp: Date.now() + 200 }),
    );
    const day1 = Date.UTC(2026, 11, 9, 23, 59, 58);
    const day2 = Date.UTC(2026, 11, 10, 0, 0, 2);
    recordUsageCommand('LINE', 'ribbon', { nowMs: day1, env });
    recordUsageCommand('CIRCLE', 'ribbon', { nowMs: day2, env });

    // Release mutex and persist both buffered per-day deltas
    store.removeItem?.(USAGE_SUMMARY_MUTEX_Y_KEY);
    persistPendingDeltaNow(store);

    const stored = readStoredUsageSummary(store);
    expect(stored.prior?.day).toBe('2026-12-09');
    expect(stored.prior?.counts.c).toEqual({ LINE: 1 });
    expect(stored.current?.day).toBe('2026-12-10');
    expect(stored.current?.counts.c).toEqual({ CIRCLE: 1 });
    // Suppress unused import lint if X key is only referenced in helper assertion
    expect(USAGE_SUMMARY_MUTEX_X_KEY).toBeTruthy();
  });

  it('coordinates two independent collector instances via storage mutex without losing counts or sending stale duplicates', async () => {
    const backing = new Map<string, string>();
    let onSummaryReadHook: (() => void) | null = null;
    const sharedStore: PreferenceStorageLike = {
      getItem(k: string) {
        const v = backing.has(k) ? backing.get(k)! : null;
        if (k === USAGE_SUMMARY_STORAGE_KEY && onSummaryReadHook) {
          const fn = onSummaryReadHook;
          onSummaryReadHook = null;
          fn();
        }
        return v;
      },
      setItem(k: string, v: string) {
        backing.set(k, String(v));
      },
      removeItem(k: string) {
        backing.delete(k);
      },
    };

    vi.resetModules();
    const tabA = await import('./usageAnalytics');
    vi.resetModules();
    const tabB = await import('./usageAnalytics');

    const sentA: Record<string, unknown>[] = [];
    const sentB: Record<string, unknown>[] = [];
    const makeEnv = (sink: Record<string, unknown>[]) => ({
      storage: sharedStore,
      fetchFn: vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
        sink.push(JSON.parse(String(init?.body)));
        return { ok: true, status: 202 };
      }) as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    });

    const envA = makeEnv(sentA);
    const envB = makeEnv(sentB);
    tabA.configureUsageAnalyticsRuntime('web', envA);
    tabB.configureUsageAnalyticsRuntime('web', envB);

    const t1 = Date.UTC(2026, 11, 9, 10, 0, 0);
    tabA.recordUsageCommand('LINE', 'ribbon', { nowMs: t1, env: envA });

    // Interleave Tab B recording CIRCLE while Tab A holds the storage mutex to persist ARC:
    // Tab B sees mutex held, preserves CIRCLE in memory, then persists it cleanly once Tab A releases!
    onSummaryReadHook = () => {
      tabB.recordUsageCommand('CIRCLE', 'ribbon', { nowMs: t1, env: envB });
    };
    tabA.recordUsageCommand('ARC', 'ribbon', { nowMs: t1, env: envA });
    // Now Tab A released the mutex; flush Tab B's queued delta
    tabB.persistPendingDeltaNow(sharedStore);

    const storedAfterMerge = tabA.readStoredUsageSummary(sharedStore);
    expect(storedAfterMerge.current?.counts.c).toEqual({ LINE: 1, ARC: 1, CIRCLE: 1 });

    // Single-step atomic snapshot+drain: Tab B flushes first, then Tab A flushes -> ZERO duplicate LINE!
    const rb = await tabB.flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 + 1000 },
      envB,
    );
    expect(rb.sent).toBe(true);
    expect(sentB).toHaveLength(1);
    expect(sentB[0]).toMatchObject({ cont: false, c: { LINE: 1, ARC: 1, CIRCLE: 1 } });

    const ra = await tabA.flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 + 2000 },
      envA,
    );
    expect(ra).toEqual({ sent: false, skipped: 'empty' });
    expect(sentA).toHaveLength(0);

    tabA._resetUsageAnalyticsForTest();
    tabB._resetUsageAnalyticsForTest();
  });

  it('guards midnight boundary context snapshots from polluting a prior day pending delta', () => {
    const store = makeMemoryStorage();
    const env = {
      storage: store,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const day1 = Date.UTC(2026, 11, 9, 23, 59, 59);
    const day2 = Date.UTC(2026, 11, 10, 0, 0, 1);
    // Record without custom storage override so delta stays buffered in memory (debounced)
    configureUsageAnalyticsRuntime('web', {
      storage: store,
      allowLoopback: true,
      windowLike: env.windowLike,
      navigatorLike: env.navigatorLike,
    });
    recordUsageContextSnapshot({ theme: 'dark', units: 'mm', entityCount: 10 }, { nowMs: day1 });
    recordUsageCommand('LINE', 'ribbon', { nowMs: day1 });
    // Immediately after midnight (while day1 delta is still debounced in memory), context changes on day2:
    recordUsageContextSnapshot({ theme: 'light', units: 'in', entityCount: 5000 }, { nowMs: day2 });
    const stored = readStoredUsageSummary(store);
    expect(stored.current?.day).toBe('2026-12-09');
    expect(stored.current?.ctx.theme).toBe('dark');
    expect(stored.current?.ctx.units).toBe('mm');
    expect(stored.current?.ctx.size).toBe('xs');
  });

  it('prevents fallback recorders AND flush writers paused immediately before setItem beyond 200 ms from overwriting another collector’s counts', async () => {
    const backing = new Map<string, string>();
    let nowCursor = Date.UTC(2026, 11, 9, 12, 0, 0);
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowCursor);

    let pauseOnPrefix: string | null = null;
    let pauseBeforeSetItem: (() => void) | null = null;
    const sharedStore: PreferenceStorageLike & { length: number; key: (i: number) => string | null } = {
      get length() {
        return backing.size;
      },
      key(i: number) {
        return Array.from(backing.keys())[i] ?? null;
      },
      getItem(k: string) {
        return backing.has(k) ? backing.get(k)! : null;
      },
      setItem(k: string, v: string) {
        if (pauseBeforeSetItem && pauseOnPrefix && k.startsWith(pauseOnPrefix)) {
          const fn = pauseBeforeSetItem;
          pauseBeforeSetItem = null;
          pauseOnPrefix = null;
          fn();
        }
        backing.set(k, String(v));
      },
      removeItem(k: string) {
        backing.delete(k);
      },
    };

    try {
      vi.resetModules();
      const workerA = await import('./usageAnalytics');
      vi.resetModules();
      const workerB = await import('./usageAnalytics');

      const sent: Record<string, unknown>[] = [];
      const fetchMock = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return { ok: true, status: 202 };
      });
      const makeEnv = () => ({
        storage: sharedStore,
        fetchFn: fetchMock as unknown as typeof fetch,
        allowLoopback: true,
        windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
        navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
      });
      const envA = makeEnv();
      const envB = makeEnv();
      workerA.configureUsageAnalyticsRuntime('web', envA);
      workerB.configureUsageAnalyticsRuntime('web', envB);

      const t1 = Date.UTC(2026, 11, 9, 10, 0, 0);
      workerA.recordUsageCommand('LINE', 'ribbon', { nowMs: t1, env: envA });

      // 1) Recorder vs Recorder pause immediately before `setItem`:
      pauseOnPrefix = USAGE_SUMMARY_SPILL_PREFIX;
      pauseBeforeSetItem = () => {
        nowCursor += 201;
        workerB.recordUsageCommand('CIRCLE', 'ribbon', { nowMs: t1, env: envB });
      };
      workerA.recordUsageCommand('ARC', 'ribbon', { nowMs: t1, env: envA });
      expect(workerA.readStoredUsageSummary(sharedStore).current?.counts.c).toEqual({
        LINE: 1,
        CIRCLE: 1,
        ARC: 1,
      });

      // 2) Exact Sol R6 P1 repro — Flush vs Recorder+Rollover pause immediately before `setItem`:
      // Pause Worker A's `background` flush right before its `drain` log `setItem`, advance 201 ms,
      // let Worker B record TRIM and run same-day `rollover`, then let Worker A finish!
      pauseOnPrefix = USAGE_SUMMARY_LOG_PREFIX;
      pauseBeforeSetItem = () => {
        nowCursor += 201;
        workerB.recordUsageCommand('TRIM', 'ribbon', { nowMs: t1, env: envB });
        void workerB.flushUsageSummaryIfNeeded(
          { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 + 500 },
          envB,
        );
      };
      const flushA = await workerA.flushUsageSummaryIfNeeded(
        { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 + 100 },
        envA,
      );
      expect(flushA.sent).toBe(true);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ cont: false, c: { LINE: 1, CIRCLE: 1, ARC: 1 } });
      // Worker B's TRIM MUST remain pending (ZERO lost counts even under pause-before-setItem during flush!)
      expect(workerB.readStoredUsageSummary(sharedStore).current?.counts.c).toEqual({ TRIM: 1 });
      // And no shared-envelope RMW touched USAGE_SUMMARY_STORAGE_KEY!
      expect(backing.has(USAGE_SUMMARY_STORAGE_KEY)).toBe(false);

      workerA._resetUsageAnalyticsForTest();
      workerB._resetUsageAnalyticsForTest();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('serializes all writers through exclusive Web Locks across suspension and spills exit deltas safely when locked', async () => {
    const backing = new Map<string, string>();
    const enumerableStore: PreferenceStorageLike & { length: number; key: (i: number) => string | null } = {
      get length() {
        return backing.size;
      },
      key(i: number) {
        return Array.from(backing.keys())[i] ?? null;
      },
      getItem(k: string) {
        return backing.has(k) ? backing.get(k)! : null;
      },
      setItem(k: string, v: string) {
        backing.set(k, String(v));
      },
      removeItem(k: string) {
        backing.delete(k);
      },
    };

    // Real FIFO exclusive Web Locks mock (no TTL expiration while held!)
    let locked = false;
    const waiters: Array<() => void> = [];
    const sharedLocks = {
      async request<T>(
        _name: string,
        options: { mode?: 'exclusive' | 'shared'; ifAvailable?: boolean },
        cb: (lock: unknown | null) => Promise<T> | T,
      ): Promise<T> {
        if (options.ifAvailable && locked) {
          return cb(null);
        }
        if (locked) {
          await new Promise<void>((resolve) => waiters.push(resolve));
        }
        locked = true;
        try {
          return await cb({ name: _name });
        } finally {
          locked = false;
          const next = waiters.shift();
          if (next) next();
        }
      },
    };

    vi.resetModules();
    const tabA = await import('./usageAnalytics');
    vi.resetModules();
    const tabB = await import('./usageAnalytics');

    const sent: Record<string, unknown>[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return { ok: true, status: 202 };
    });
    const makeEnv = () => ({
      storage: enumerableStore,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false, locks: sharedLocks },
    });
    const envA = makeEnv();
    const envB = makeEnv();
    tabA.configureUsageAnalyticsRuntime('web', envA);
    tabB.configureUsageAnalyticsRuntime('web', envB);

    const t1 = Date.UTC(2026, 11, 9, 10, 0, 0);
    tabA.recordUsageCommand('LINE', 'ribbon', { nowMs: t1, env: envA });
    await new Promise((r) => setTimeout(r, 10));

    // Hold the exclusive Web Lock simulating Tab A suspended for 250 ms (> 200 ms fallback TTL!)
    let releaseLock!: () => void;
    const lockHeld = sharedLocks.request('desk2d_usage_summary_v1', { mode: 'exclusive' }, async () => {
      await new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
    });

    // While Tab A holds the Web Lock AND the synchronous storage mutex (simulating an active
    // cross-tab mutation in progress), Tab B gets `exit` (pagehide) with CIRCLE:
    // Tab B MUST NOT touch USAGE_SUMMARY_STORAGE_KEY; instead it spills CIRCLE to its isolated spill key!
    backing.set(USAGE_SUMMARY_MUTEX_Y_KEY, JSON.stringify({ token: 'tab-a-active-mutation', exp: Date.now() + 200 }));
    tabB.recordUsageCommand('CIRCLE', 'ribbon', { nowMs: t1, env: envB });
    const exitRes = await tabB.flushUsageSummaryIfNeeded(
      { mode: 'exit', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 + 1_000 },
      envB,
    );
    expect(exitRes).toEqual({ sent: false, skipped: 'in-flight' });
    const spillKeys = Array.from(backing.keys()).filter((k) => k.startsWith(USAGE_SUMMARY_SPILL_PREFIX));
    expect(spillKeys.length).toBeGreaterThanOrEqual(1);

    // Release the storage mutex and exclusive Web Lock; next flush sweeps Tab B's spill key and delivers BOTH LINE & CIRCLE!
    backing.delete(USAGE_SUMMARY_MUTEX_Y_KEY);
    releaseLock();
    await lockHeld;
    await new Promise((r) => setTimeout(r, 15));

    const flushRes = await tabA.flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 + 2_000 },
      envA,
    );
    expect(flushRes.sent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ cont: false, c: { LINE: 1, CIRCLE: 1 } });
    // Spill key was cleanly swept & deleted
    expect(Array.from(backing.keys()).filter((k) => k.startsWith(USAGE_SUMMARY_SPILL_PREFIX))).toHaveLength(0);

    tabA._resetUsageAnalyticsForTest();
    tabB._resetUsageAnalyticsForTest();
  });

  it('defers rollover 2xx acknowledgement when contention outlasts the entire retry budget so accepted batches never duplicate', async () => {
    const backing = new Map<string, string>();
    let holdMutex = false;
    const store: PreferenceStorageLike = {
      getItem(k: string) {
        if (k === USAGE_SUMMARY_MUTEX_Y_KEY && holdMutex) {
          return JSON.stringify({ token: 'persistent-holder', exp: Date.now() + 200 });
        }
        return backing.has(k) ? backing.get(k)! : null;
      },
      setItem(k: string, v: string) {
        backing.set(k, String(v));
      },
      removeItem(k: string) {
        backing.delete(k);
      },
    };

    const sentBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body)));
      // Keep mutex held throughout the ENTIRE 26-attempt post-fetch retry window!
      holdMutex = true;
      return { ok: true, status: 202 };
    });
    const env = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const day1 = Date.UTC(2026, 11, 9, 10, 0, 0);
    recordUsageCommand('LINE', 'ribbon', { nowMs: day1, env });

    const day2 = Date.UTC(2026, 11, 10, 9, 0, 0);
    const r1 = await flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 },
      env,
    );
    expect(r1).toEqual({ sent: true, slot: 'prior', day: '2026-12-09', cont: false });

    // Contention finally ends AFTER retry exhaustion
    holdMutex = false;

    // Next rollover reconciles the deferred rollover_ack FIRST and sends ZERO duplicates!
    const r2 = await flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 + 5_000 },
      env,
    );
    expect(r2).toEqual({ sent: false, skipped: 'empty' });
    expect(sentBodies).toHaveLength(1);
    expect(readStoredUsageSummary(store).prior).toBeUndefined();
  });

  it('retains 3+ unsent UTC days in chronological order across offline outages and prunes days older than 14 days', async () => {
    const store = makeMemoryStorage();
    let offline = true;
    const sentBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
      if (offline) return { ok: false, status: 503 };
      sentBodies.push(JSON.parse(String(init?.body)));
      return { ok: true, status: 202 };
    });
    const env = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    // Record an expired 20-day-old day plus 3 consecutive unsent days (Dec 7, Dec 8, Dec 9) while offline
    const expiredDay = Date.UTC(2026, 10, 18, 10, 0, 0); // 2026-11-18 (>14d before Dec 10)
    const dec7 = Date.UTC(2026, 11, 7, 10, 0, 0);
    const dec8 = Date.UTC(2026, 11, 8, 10, 0, 0);
    const dec9 = Date.UTC(2026, 11, 9, 10, 0, 0);
    const dec10 = Date.UTC(2026, 11, 10, 9, 0, 0);

    recordUsageCommand('RECTANGLE', 'ribbon', { nowMs: expiredDay, env });
    recordUsageCommand('LINE', 'ribbon', { nowMs: dec7, env });
    recordUsageCommand('CIRCLE', 'ribbon', { nowMs: dec8, env });
    // Simulate a failed rollover attempt on Dec 8/9
    await flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: dec8 + 60_000 },
      env,
    );
    recordUsageCommand('ARC', 'ribbon', { nowMs: dec9, env });

    const beforeRecovery = readStoredUsageSummary(store);
    expect(beforeRecovery.prior?.day).toBe('2026-12-07');
    expect(beforeRecovery.priorQueue?.map((b) => b.day)).toEqual(['2026-12-08']);
    expect(beforeRecovery.current?.day).toBe('2026-12-09');

    // Recover online on Dec 10: ALL 3 valid days drain chronologically (Dec 7, Dec 8, Dec 9), each exactly once!
    offline = false;
    const res = await flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: dec10 },
      env,
    );
    expect(res).toMatchObject({ sent: true, slot: 'prior', day: '2026-12-07', batchesSent: 3 });
    expect(sentBodies.map((p) => p.day)).toEqual(['2026-12-07', '2026-12-08', '2026-12-09']);
    expect(sentBodies[0]).toMatchObject({ cont: false, c: { LINE: 1 } });
    expect(sentBodies[1]).toMatchObject({ cont: false, c: { CIRCLE: 1 } });
    expect(sentBodies[2]).toMatchObject({ cont: false, c: { ARC: 1 } });

    const afterRecovery = readStoredUsageSummary(store);
    expect(afterRecovery.prior).toBeUndefined();
    expect(afterRecovery.priorQueue).toBeUndefined();
    expect(afterRecovery.current).toBeUndefined();
  });

  it('does not credit export or workflow counters when a native Tauri Save dialog is cancelled', async () => {
    const store = makeMemoryStorage();
    const env = {
      storage: store,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const mockWin = {
      __TAURI_INTERNALS__: {
        invoke: vi.fn().mockResolvedValueOnce({ saved: false, cancelled: true }).mockResolvedValueOnce({ saved: true, path: 'C:/out.dxf' }),
      },
    };
    const saveWithUsage = async (name: string) => {
      const res = await downloadBlobFile(new Blob(['0\nEOF\n'], { type: 'application/dxf' }), name, { win: mockWin });
      if (res.saved) {
        recordUsageFileExport(name, { env });
        recordUsageWorkflowDone('nesting', { env });
      }
      return res;
    };

    const cancelledRes = await saveWithUsage('part.dxf');
    expect(cancelledRes.saved).toBe(false);
    expect(cancelledRes.cancelled).toBe(true);
    expect(readStoredUsageSummary(store).current).toBeUndefined();

    const savedRes = await saveWithUsage('part.dxf');
    expect(savedRes.saved).toBe(true);
    const stored = readStoredUsageSummary(store);
    expect(stored.current?.counts.ef).toEqual({ dxf: 1 });
    expect(stored.current?.counts.sd).toEqual({ nesting: 1 });
  });

  it('gates LISP/SCR/JS scripting completion strictly on accepted commits via the real ScriptConsolePanel handler', () => {
    const store = makeMemoryStorage();
    const env = {
      storage: store,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const doc = createBlankDocument();
    const onRunSuccess = () => recordUsageWorkflowDone('scripting', { env });

    // 1) Modifying LISP/SCR whose host commit is REJECTED (e.g. active TRACE) -> 0 completions
    commitScriptMutationAndReportSuccess({
      hasError: false,
      docChanged: true,
      nextDoc: doc,
      onApplyScriptHistory: vi.fn(),
      onCommitDoc: (_patch, _pushUndo, opts) => opts?.onOutcome?.(false, true),
      onUpdateUndoMeta: vi.fn(),
      onRunSuccess,
    });
    expect(readStoredUsageSummary(store).current).toBeUndefined();

    // 2) Partial error run -> 0 completions even if commit applies
    commitScriptMutationAndReportSuccess({
      hasError: true,
      docChanged: true,
      nextDoc: doc,
      onApplyScriptHistory: vi.fn(),
      onCommitDoc: (_patch, _pushUndo, opts) => opts?.onOutcome?.(true, false),
      onUpdateUndoMeta: vi.fn(),
      onRunSuccess,
    });
    expect(readStoredUsageSummary(store).current).toBeUndefined();

    // 3) History-mutating run rejected -> 0 completions
    commitScriptMutationAndReportSuccess({
      hasError: false,
      docChanged: true,
      nextDoc: doc,
      hostHistoryMutated: true,
      undoStack: [doc],
      redoStack: [],
      onApplyScriptHistory: (_d, _u, _r, _m, onOutcome) => onOutcome?.(false, true),
      onCommitDoc: vi.fn(),
      onUpdateUndoMeta: vi.fn(),
      onRunSuccess,
    });
    expect(readStoredUsageSummary(store).current).toBeUndefined();

    // 4) Modifying LISP/SCR whose commit is ACCEPTED -> EXACTLY 1 completion
    commitScriptMutationAndReportSuccess({
      hasError: false,
      docChanged: true,
      nextDoc: doc,
      onApplyScriptHistory: vi.fn(),
      onCommitDoc: (_patch, _pushUndo, opts) => opts?.onOutcome?.(true, false),
      onUpdateUndoMeta: vi.fn(),
      onRunSuccess,
    });
    expect(readStoredUsageSummary(store).current?.counts.sd).toEqual({ scripting: 1 });

    // 5) Read-only error-free run (no doc mutation) -> +1 completion (total 2)
    commitScriptMutationAndReportSuccess({
      hasError: false,
      docChanged: false,
      nextDoc: doc,
      onApplyScriptHistory: vi.fn(),
      onCommitDoc: vi.fn(),
      onUpdateUndoMeta: vi.fn(),
      onRunSuccess,
    });
    expect(readStoredUsageSummary(store).current?.counts.sd).toEqual({ scripting: 2 });
  });

  it('preserves deltas for pagehide when a background flush is waiting on a held Web Lock', async () => {
    const backing = new Map<string, string>();
    const enumerableStore: PreferenceStorageLike & { length: number; key: (i: number) => string | null } = {
      get length() {
        return backing.size;
      },
      key(i: number) {
        return Array.from(backing.keys())[i] ?? null;
      },
      getItem(k: string) {
        return backing.has(k) ? backing.get(k)! : null;
      },
      setItem(k: string, v: string) {
        backing.set(k, String(v));
      },
      removeItem(k: string) {
        backing.delete(k);
      },
    };

    let locked = false;
    const waiters: Array<() => void> = [];
    const sharedLocks = {
      async request<T>(
        _name: string,
        options: { mode?: 'exclusive' | 'shared'; ifAvailable?: boolean },
        cb: (lock: unknown | null) => Promise<T> | T,
      ): Promise<T> {
        if (options.ifAvailable && locked) return cb(null);
        if (locked) await new Promise<void>((resolve) => waiters.push(resolve));
        locked = true;
        try {
          return await cb({ name: _name });
        } finally {
          locked = false;
          const next = waiters.shift();
          if (next) next();
        }
      },
    };

    vi.resetModules();
    const tabDying = await import('./usageAnalytics');
    vi.resetModules();
    const tabSurvivor = await import('./usageAnalytics');

    const sent: Record<string, unknown>[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return { ok: true, status: 202 };
    });
    const makeEnv = () => ({
      storage: enumerableStore,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false, locks: sharedLocks },
    });
    const envDying = makeEnv();
    const envSurvivor = makeEnv();
    tabDying.configureUsageAnalyticsRuntime('web', envDying);
    tabSurvivor.configureUsageAnalyticsRuntime('web', envSurvivor);

    // Hold Web Lock from another tab
    let releaseLock!: () => void;
    const heldPromise = sharedLocks.request('desk2d_usage_summary_v1', { mode: 'exclusive' }, async () => {
      await new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
    });

    const t1 = Date.UTC(2026, 11, 9, 10, 0, 0);
    // Debounced record (no storage override -> stays in pendingDeltasByDay)
    tabDying.recordUsageCommand('CIRCLE', 'ribbon', { nowMs: t1 });
    // visibilitychange(hidden) queues a `background` flush waiting on the held Web Lock
    const bgPromise = tabDying.flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 },
      envDying,
    );
    // Immediately followed by pagehide (`exit`) BEFORE the lock is released!
    // Because `exit` runs synchronously without awaiting Web Locks (which Chromium/WebView2
    // abort during pagehide teardown), it spills CIRCLE durably and immediately flushes it
    // synchronously when the storage mutex is free — while `bgPromise` sees 0 remaining deltas!
    const exitRes = await tabDying.flushUsageSummaryIfNeeded(
      { mode: 'exit', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 + 10 },
      envDying,
    );
    expect(exitRes.sent).toBe(true);

    // Simulate page termination of `tabDying` and release the lock so `bgPromise` finishes:
    releaseLock();
    await heldPromise;
    await bgPromise;

    // Total CIRCLE sent across surviving/completing tabs MUST be exactly 1 (never 0, never 2!)
    const totalCircle = sent.reduce((sum, p) => sum + (((p.c as Record<string, number>) || {}).CIRCLE || 0), 0);
    expect(totalCircle).toBe(1);

    tabDying._resetUsageAnalyticsForTest();
    tabSurvivor._resetUsageAnalyticsForTest();
  });

  it('shares deferred rollover acknowledgements with sibling collectors even after 30s lease expiry', async () => {
    const backing = new Map<string, string>();
    let holdMutex = false;
    const sharedStore: PreferenceStorageLike & { length: number; key: (i: number) => string | null } = {
      get length() {
        return backing.size;
      },
      key(i: number) {
        return Array.from(backing.keys())[i] ?? null;
      },
      getItem(k: string) {
        if (k === USAGE_SUMMARY_MUTEX_Y_KEY && holdMutex) {
          return JSON.stringify({ token: 'other-holder', exp: Date.now() + 200 });
        }
        return backing.has(k) ? backing.get(k)! : null;
      },
      setItem(k: string, v: string) {
        backing.set(k, String(v));
      },
      removeItem(k: string) {
        backing.delete(k);
      },
    };

    vi.resetModules();
    const collectorA = await import('./usageAnalytics');
    vi.resetModules();
    const collectorB = await import('./usageAnalytics');

    const sent: Record<string, unknown>[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      holdMutex = true;
      return { ok: true, status: 202 };
    });
    const makeEnv = () => ({
      storage: sharedStore,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    });
    const envA = makeEnv();
    const envB = makeEnv();
    collectorA.configureUsageAnalyticsRuntime('web', envA);
    collectorB.configureUsageAnalyticsRuntime('web', envB);

    const day1 = Date.UTC(2026, 11, 9, 10, 0, 0);
    const day2 = Date.UTC(2026, 11, 10, 9, 0, 0);
    collectorA.recordUsageCommand('LINE', 'ribbon', { nowMs: day1, env: envA });

    // Collector A gets 202 and writes a write-once `drain` log entry immediately (even while mutex is held!)
    const rA = await collectorA.flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 },
      envA,
    );
    expect(rA).toEqual({ sent: true, slot: 'prior', day: '2026-12-09', cont: false });
    expect(
      Array.from(backing.keys()).some(
        (k) => k.startsWith(USAGE_SUMMARY_LOG_PREFIX) || k.startsWith(USAGE_SUMMARY_ACK_PREFIX),
      ),
    ).toBe(true);

    // Keep Collector A ALIVE (do NOT reset!) and also test sibling Collector B with a late Day-1 LINE + 31s advance:
    holdMutex = false;
    collectorB.recordUsageCommand('LINE', 'ribbon', { nowMs: day1 + 1000, env: envB });
    await new Promise((r) => setTimeout(r, 40));

    // Sibling Collector B MUST see ONLY the new Day-1 LINE as `cont: true` (never re-sending A's LINE and never double-subtracting B's LINE!)
    const rB = await collectorB.flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 + 31_000 },
      envB,
    );
    expect(rB).toEqual({ sent: true, slot: 'prior', day: '2026-12-09', cont: true });
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ day: '2026-12-09', cont: false, c: { LINE: 1 } });
    expect(sent[1]).toMatchObject({ day: '2026-12-09', cont: true, c: { LINE: 1 } });
    expect(sent[1].nr).toBeUndefined();

    // Subsequent rollover from either collector sees empty storage!
    const rAfter = await collectorA.flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 + 35_000 },
      envA,
    );
    expect(rAfter).toEqual({ sent: false, skipped: 'empty' });

    collectorA._resetUsageAnalyticsForTest();
    collectorB._resetUsageAnalyticsForTest();
  });

  it('never double-applies keepalive_restore or resurrects accepted counts when originator stays alive across sibling consumption', async () => {
    const backing = new Map<string, string>();
    let holdMutex = false;
    const sharedStore: PreferenceStorageLike & { length: number; key: (i: number) => string | null } = {
      get length() {
        return backing.size;
      },
      key(i: number) {
        return Array.from(backing.keys())[i] ?? null;
      },
      getItem(k: string) {
        if (k === USAGE_SUMMARY_MUTEX_Y_KEY && holdMutex) {
          return JSON.stringify({ token: 'busy', exp: Date.now() + 200 });
        }
        return backing.has(k) ? backing.get(k)! : null;
      },
      setItem(k: string, v: string) {
        backing.set(k, String(v));
      },
      removeItem(k: string) {
        backing.delete(k);
      },
    };

    vi.resetModules();
    const collectorA = await import('./usageAnalytics');
    vi.resetModules();
    const collectorB = await import('./usageAnalytics');

    const sent: Record<string, unknown>[] = [];
    let failFirst = true;
    const fetchMock = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      if (failFirst) {
        failFirst = false;
        holdMutex = true;
        return { ok: false, status: 503 };
      }
      return { ok: true, status: 202 };
    });
    const makeEnv = () => ({
      storage: sharedStore,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    });
    const envA = makeEnv();
    const envB = makeEnv();
    collectorA.configureUsageAnalyticsRuntime('web', envA);
    collectorB.configureUsageAnalyticsRuntime('web', envB);

    const t1 = Date.UTC(2026, 11, 9, 10, 0, 0);
    for (let i = 0; i < 5; i++) {
      collectorA.recordUsageCommand('LINE', 'ribbon', { nowMs: t1, env: envA });
    }

    // Collector A's background flush gets 503 while mutex is held -> cancels drain cleanly
    const rA = await collectorA.flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 },
      envA,
    );
    expect(rA.sent).toBe(false);
    holdMutex = false;

    // Sibling Collector B flushes the restored LINE:5 successfully (202)
    const rB = await collectorB.flushUsageSummaryIfNeeded(
      { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 + 1_000 },
      envB,
    );
    expect(rB.sent).toBe(true);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ cont: false, c: { LINE: 5 } });

    // Keep Collector A ALIVE and wait past 25ms retry window -> accepted LINE:5 MUST NOT resurrect!
    await new Promise((r) => setTimeout(r, 45));
    expect(collectorA.readStoredUsageSummary(sharedStore).current?.counts.c).toEqual({});
    expect(collectorB.readStoredUsageSummary(sharedStore).current?.counts.c).toEqual({});

    collectorA._resetUsageAnalyticsForTest();
    collectorB._resetUsageAnalyticsForTest();
  });

  it('retains 14-day doneDays tombstones so late-arriving deltas after drain emit as continuations without duplicating activeUserDays or reach', async () => {
    const backing = new Map<string, string>();
    const sharedStore: PreferenceStorageLike & { length: number; key: (i: number) => string | null } = {
      get length() {
        return backing.size;
      },
      key(i: number) {
        return Array.from(backing.keys())[i] ?? null;
      },
      getItem(k: string) {
        return backing.has(k) ? backing.get(k)! : null;
      },
      setItem(k: string, v: string) {
        backing.set(k, String(v));
      },
      removeItem(k: string) {
        backing.delete(k);
      },
    };

    vi.resetModules();
    const collectorA = await import('./usageAnalytics');
    vi.resetModules();
    const collectorB = await import('./usageAnalytics');

    const sent: Record<string, unknown>[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return { ok: true, status: 202 };
    });
    const makeEnv = () => ({
      storage: sharedStore,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    });
    const envA = makeEnv();
    const envB = makeEnv();
    collectorA.configureUsageAnalyticsRuntime('web', envA);
    collectorB.configureUsageAnalyticsRuntime('web', envB);

    const day1 = Date.UTC(2026, 11, 9, 23, 59, 58);
    const day2 = Date.UTC(2026, 11, 10, 0, 0, 5);

    // Collector A persists day-1 LINE; Collector B buffers day-1 ARC in memory (debounced)
    collectorA.recordUsageCommand('LINE', 'ribbon', { nowMs: day1, env: envA });
    collectorB.recordUsageCommand('ARC', 'ribbon', { nowMs: day1 });

    // On day 2, Collector A completes rollover and fully drains day-1 (recording doneDays tombstone!)
    const r1 = await collectorA.flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 },
      envA,
    );
    expect(r1).toEqual({ sent: true, slot: 'prior', day: '2026-12-09', cont: false });

    // Now Collector B's debounced day-1 ARC persists late into shared storage
    collectorB.persistPendingDeltaNow(sharedStore);

    // Collector A's next rollover MUST emit day-1 ARC as `cont: true` with `nr: ['c:ARC']` only
    // (NOT `cont: false`, and NOT double-crediting `g:core_drafting` or `in:ribbon`!)
    const r2 = await collectorA.flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 + 5_000 },
      envA,
    );
    expect(r2).toEqual({ sent: true, slot: 'prior', day: '2026-12-09', cont: true });
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ day: '2026-12-09', cont: false, c: { LINE: 1 } });
    expect(sent[1]).toMatchObject({ day: '2026-12-09', cont: true, c: { ARC: 1 }, nr: ['c:ARC'] });

    collectorA._resetUsageAnalyticsForTest();
    collectorB._resetUsageAnalyticsForTest();
  });

  it('prevents duplicate sends in Mode 2 when two collectors pause immediately before writing their drain claim (background vs background and background vs rollover)', async () => {
    const runRace = async (modeA: 'background' | 'rollover', modeB: 'background' | 'rollover') => {
      const backing = new Map<string, string>();
      const makeEnumerable = (onBeforeSet?: (k: string) => void): PreferenceStorageLike & {
        length: number;
        key: (i: number) => string | null;
      } => ({
        get length() {
          return backing.size;
        },
        key(i: number) {
          return Array.from(backing.keys())[i] ?? null;
        },
        getItem(k: string) {
          return backing.has(k) ? backing.get(k)! : null;
        },
        setItem(k: string, v: string) {
          if (onBeforeSet) onBeforeSet(k);
          backing.set(k, String(v));
        },
        removeItem(k: string) {
          backing.delete(k);
        },
      });

      vi.resetModules();
      const collectorA = await import('./usageAnalytics');
      vi.resetModules();
      const collectorB = await import('./usageAnalytics');

      const sent: Record<string, unknown>[] = [];
      const fetchMock = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return { ok: true, status: 202 };
      });
      const baseWin = { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } };
      const baseNav = { userAgent: 'Mozilla/5.0', webdriver: false };

      const storeB = makeEnumerable();
      const envB = {
        storage: storeB,
        fetchFn: fetchMock as unknown as typeof fetch,
        allowLoopback: true,
        windowLike: baseWin,
        navigatorLike: baseNav,
      };

      const recordDayMs = modeA === 'rollover' ? Date.UTC(2026, 11, 8, 12, 0, 0) : Date.UTC(2026, 11, 9, 12, 0, 0);
      const flushMs = Date.UTC(2026, 11, 9, 12, 0, 10);

      let bFlushPromise: Promise<unknown> | null = null;
      let pausedOnce = false;
      const storeA = makeEnumerable((k) => {
        if (!pausedOnce && k.startsWith(USAGE_SUMMARY_LOG_PREFIX)) {
          pausedOnce = true;
          // Collector A pauses immediately before its drain-log setItem; Collector B flushes the same counts!
          bFlushPromise = collectorB.flushUsageSummaryIfNeeded(
            { mode: modeB, currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: flushMs },
            envB,
          );
        }
      });
      const envA = {
        storage: storeA,
        fetchFn: fetchMock as unknown as typeof fetch,
        allowLoopback: true,
        windowLike: baseWin,
        navigatorLike: baseNav,
      };
      collectorA.configureUsageAnalyticsRuntime('web', envA);
      collectorB.configureUsageAnalyticsRuntime('web', envB);

      collectorA.recordUsageCommand('LINE', 'ribbon', { nowMs: recordDayMs, env: envA });
      const resA = await collectorA.flushUsageSummaryIfNeeded(
        { mode: modeA, currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: flushMs },
        envA,
      );
      const resB = await bFlushPromise;

      expect(pausedOnce).toBe(true);
      expect(resA).toMatchObject({ sent: false, skipped: 'in-flight' });
      expect(resB).toMatchObject({ sent: true, cont: false });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ cont: false, c: { LINE: 1 }, g: { core_drafting: 1 } });
      expect(backing.has(USAGE_SUMMARY_STORAGE_KEY)).toBe(false);

      const finalEnv = collectorA.readStoredUsageSummary(storeB);
      expect(finalEnv.current?.counts.c ?? {}).toEqual({});
      expect(finalEnv.prior?.counts.c ?? {}).toEqual({});

      collectorA._resetUsageAnalyticsForTest();
      collectorB._resetUsageAnalyticsForTest();
    };

    await runRace('background', 'background');
    await runRace('rollover', 'background');
  });

  it('never retransmits an accepted Mode 2 rollover batch when post-202 storage writes throw QuotaExceededError', async () => {
    const backing = new Map<string, string>();
    let throwOnWrite = false;
    const store: PreferenceStorageLike & { length: number; key: (i: number) => string | null } = {
      get length() {
        return backing.size;
      },
      key(i: number) {
        return Array.from(backing.keys())[i] ?? null;
      },
      getItem(k: string) {
        return backing.has(k) ? backing.get(k)! : null;
      },
      setItem(k: string, v: string) {
        if (throwOnWrite) {
          throw new Error('QuotaExceededError');
        }
        backing.set(k, String(v));
      },
      removeItem(k: string) {
        backing.delete(k);
      },
    };

    const sent: Record<string, unknown>[] = [];
    const fetchMock = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      // Simulate storage filling up immediately after the server accepts the rollover payload
      throwOnWrite = true;
      return { ok: true, status: 202 };
    });
    const env = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const day1 = Date.UTC(2026, 11, 8, 12, 0, 0);
    const day2 = Date.UTC(2026, 11, 9, 12, 0, 0);
    recordUsageCommand('LINE', 'ribbon', { nowMs: day1, env });

    const r1 = await flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 },
      env,
    );
    expect(r1).toMatchObject({ sent: true, slot: 'prior', day: '2026-12-08', cont: false });
    expect(sent).toHaveLength(1);

    // Even after storage recovers, the pre-fetch drain key keeps the accepted batch permanently drained
    throwOnWrite = false;
    const r2 = await flushUsageSummaryIfNeeded(
      { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 + 5_000 },
      env,
    );
    expect(r2).toEqual({ sent: false, skipped: 'empty' });
    expect(sent).toHaveLength(1);
  });

  it('bounds Mode 2 spill keys to one exclusive key per (tab, UTC day) across repeated persists and context snapshots', () => {
    const backing = new Map<string, string>();
    const store: PreferenceStorageLike & { length: number; key: (i: number) => string | null } = {
      get length() {
        return backing.size;
      },
      key(i: number) {
        return Array.from(backing.keys())[i] ?? null;
      },
      getItem(k: string) {
        return backing.has(k) ? backing.get(k)! : null;
      },
      setItem(k: string, v: string) {
        backing.set(k, String(v));
      },
      removeItem(k: string) {
        backing.delete(k);
      },
    };
    const env = {
      storage: store,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false },
    };
    configureUsageAnalyticsRuntime('web', env);

    const t = Date.UTC(2026, 11, 9, 12, 0, 0);
    for (let i = 0; i < 50; i += 1) {
      recordUsageCommand('LINE', 'ribbon', { nowMs: t + i * 1_000, env });
    }
    for (let i = 0; i < 20; i += 1) {
      recordUsageContextSnapshot(
        { theme: i % 2 === 0 ? 'dark' : 'light', units: 'mm', entityCount: i * 50, preview: false },
        { nowMs: t + 60_000 + i * 100, env },
      );
    }

    const spillKeys = Array.from(backing.keys()).filter((k) => k.startsWith(USAGE_SUMMARY_SPILL_PREFIX));
    expect(spillKeys).toHaveLength(1);
    const merged = readStoredUsageSummary(store);
    expect(merged.current?.counts.c.LINE).toBe(50);
    expect(merged.current?.ctx.theme).toBe('light');
    expect(merged.current?.ctx.size).toBe('m');
  });

  it('exercises Mode 1 authoritative USAGE_SUMMARY_ACK_PREFIX + persistedToSharedKey with a live originator for both rollover_ack and keepalive_restore', async () => {
    const createSharedWebLocks = () => {
      let locked = false;
      const waiters: Array<() => void> = [];
      return {
        async request<T>(
          _name: string,
          options: { mode?: 'exclusive' | 'shared'; ifAvailable?: boolean },
          callback: (lock: { name: string } | null) => Promise<T> | T,
        ): Promise<T> {
          if (locked) {
            if (options.ifAvailable) return await callback(null);
            await new Promise<void>((resolve) => waiters.push(resolve));
          }
          locked = true;
          try {
            return await callback({ name: _name });
          } finally {
            locked = false;
            const next = waiters.shift();
            if (next) next();
          }
        },
      };
    };

    const makeEnumerableBacking = () => {
      const backing = new Map<string, string>();
      const store: PreferenceStorageLike & { length: number; key: (i: number) => string | null } = {
        get length() {
          return backing.size;
        },
        key(i: number) {
          return Array.from(backing.keys())[i] ?? null;
        },
        getItem(k: string) {
          return backing.has(k) ? backing.get(k)! : null;
        },
        setItem(k: string, v: string) {
          backing.set(k, String(v));
        },
        removeItem(k: string) {
          backing.delete(k);
        },
      };
      return { backing, store };
    };

    // Case 1: Mode 1 `rollover_ack` written to USAGE_SUMMARY_ACK_PREFIX -> sibling consumes -> live originator does NOT double-subtract
    {
      const { backing, store } = makeEnumerableBacking();
      const sharedLocks = createSharedWebLocks();
      let failLocksA = false;
      const locksA = {
        request: <T,>(
          name: string,
          options: { mode?: 'exclusive' | 'shared'; ifAvailable?: boolean },
          callback: (lock: { name: string } | null) => Promise<T> | T,
        ): Promise<T> => {
          if (failLocksA) return Promise.reject(new Error('Web Lock transiently unavailable'));
          return sharedLocks.request(name, options, callback);
        },
      };

      vi.resetModules();
      const collectorA = await import('./usageAnalytics');
      vi.resetModules();
      const collectorB = await import('./usageAnalytics');

      const sent: Record<string, unknown>[] = [];
      let resolveFetchA!: (v: unknown) => void;
      const fetchA = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return await new Promise((resolve) => {
          resolveFetchA = resolve;
        });
      });
      const fetchB = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return { ok: true, status: 202 };
      });
      const baseWin = { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } };
      const envA = {
        storage: store,
        fetchFn: fetchA as unknown as typeof fetch,
        allowLoopback: true,
        windowLike: baseWin,
        navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false, locks: locksA },
      };
      const envB = {
        storage: store,
        fetchFn: fetchB as unknown as typeof fetch,
        allowLoopback: true,
        windowLike: baseWin,
        navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false, locks: sharedLocks },
      };
      collectorA.configureUsageAnalyticsRuntime('web', envA);
      collectorB.configureUsageAnalyticsRuntime('web', envB);

      const day1 = Date.UTC(2026, 11, 8, 12, 0, 0);
      const day2 = Date.UTC(2026, 11, 9, 12, 0, 0);
      collectorA.recordUsageCommand('LINE', 'ribbon', { nowMs: day1, env: envA });
      await new Promise((r) => setTimeout(r, 10));

      const flushAPromise = collectorA.flushUsageSummaryIfNeeded(
        { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 },
        envA,
      );
      await vi.waitFor(() => {
        expect(fetchA).toHaveBeenCalledTimes(1);
      });

      // Force Mode 1's post-202 ack path into Lamport fallback while mutex is held so it exhausts
      // retries and mirrors `rollover_ack` into an actual USAGE_SUMMARY_ACK_PREFIX key.
      failLocksA = true;
      backing.set(USAGE_SUMMARY_MUTEX_Y_KEY, JSON.stringify({ token: 'busy-tab', exp: Date.now() + 5_000 }));
      resolveFetchA({ ok: true, status: 202 });
      const resA = await flushAPromise;
      expect(resA.sent).toBe(true);

      const ackKeysBefore = Array.from(backing.keys()).filter((k) => k.startsWith(USAGE_SUMMARY_ACK_PREFIX));
      expect(ackKeysBefore).toHaveLength(1);

      // Release Lamport mutex & re-enable Web Locks on A; sibling B records a late Day-1 LINE
      // and consumes/deletes the shared ACK key via Web Lock.
      backing.delete(USAGE_SUMMARY_MUTEX_Y_KEY);
      failLocksA = false;
      collectorB.recordUsageCommand('LINE', 'ribbon', { nowMs: day1 + 1_000, env: envB });
      await new Promise((r) => setTimeout(r, 15));

      const ackKeysAfterB = Array.from(backing.keys()).filter((k) => k.startsWith(USAGE_SUMMARY_ACK_PREFIX));
      expect(ackKeysAfterB).toHaveLength(0);

      // Keep Collector A ALIVE past its 25ms reconciliation retry timer -> MUST NOT double-subtract B's late LINE!
      await new Promise((r) => setTimeout(r, 50));
      const snapAfterATimer = collectorB.readStoredUsageSummary(store);
      expect((snapAfterATimer.prior?.counts.c.LINE ?? 0) + (snapAfterATimer.current?.counts.c.LINE ?? 0)).toBe(1);

      const resB = await collectorB.flushUsageSummaryIfNeeded(
        { mode: 'rollover', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: day2 + 31_000 },
        envB,
      );
      expect(resB.sent).toBe(true);
      expect(sent).toHaveLength(2);
      expect(sent[0]).toMatchObject({ day: '2026-12-08', cont: false, c: { LINE: 1 } });
      expect(sent[1]).toMatchObject({ day: '2026-12-08', cont: true, c: { LINE: 1 } });

      collectorA._resetUsageAnalyticsForTest();
      collectorB._resetUsageAnalyticsForTest();
    }

    // Case 2: Mode 1 `keepalive_restore` written to USAGE_SUMMARY_ACK_PREFIX -> sibling consumes & sends 202 -> live originator does NOT resurrect
    {
      const { backing, store } = makeEnumerableBacking();
      const sharedLocks = createSharedWebLocks();
      let failLocksA = false;
      const locksA = {
        request: <T,>(
          name: string,
          options: { mode?: 'exclusive' | 'shared'; ifAvailable?: boolean },
          callback: (lock: { name: string } | null) => Promise<T> | T,
        ): Promise<T> => {
          if (failLocksA) return Promise.reject(new Error('Web Lock transiently unavailable'));
          return sharedLocks.request(name, options, callback);
        },
      };

      vi.resetModules();
      const collectorA = await import('./usageAnalytics');
      vi.resetModules();
      const collectorB = await import('./usageAnalytics');

      const sent: Record<string, unknown>[] = [];
      let resolveFetchA!: (v: unknown) => void;
      const fetchA = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return await new Promise((resolve) => {
          resolveFetchA = resolve;
        });
      });
      const fetchB = vi.fn().mockImplementation(async (_u: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return { ok: true, status: 202 };
      });
      const baseWin = { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } };
      const envA = {
        storage: store,
        fetchFn: fetchA as unknown as typeof fetch,
        allowLoopback: true,
        windowLike: baseWin,
        navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false, locks: locksA },
      };
      const envB = {
        storage: store,
        fetchFn: fetchB as unknown as typeof fetch,
        allowLoopback: true,
        windowLike: baseWin,
        navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false, locks: sharedLocks },
      };
      collectorA.configureUsageAnalyticsRuntime('web', envA);
      collectorB.configureUsageAnalyticsRuntime('web', envB);

      const t1 = Date.UTC(2026, 11, 9, 12, 0, 0);
      for (let i = 0; i < 5; i += 1) {
        collectorA.recordUsageCommand('LINE', 'ribbon', { nowMs: t1 + i, env: envA });
      }
      await new Promise((r) => setTimeout(r, 10));

      const flushAPromise = collectorA.flushUsageSummaryIfNeeded(
        { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 + 100 },
        envA,
      );
      await vi.waitFor(() => {
        expect(fetchA).toHaveBeenCalledTimes(1);
      });

      // Fail A with 503 while Web Locks fails + Lamport mutex is held -> writes actual USAGE_SUMMARY_ACK_PREFIX key!
      failLocksA = true;
      backing.set(USAGE_SUMMARY_MUTEX_Y_KEY, JSON.stringify({ token: 'busy-tab', exp: Date.now() + 5_000 }));
      resolveFetchA({ ok: false, status: 503 });
      const resA = await flushAPromise;
      expect(resA).toMatchObject({ sent: false, skipped: 'failed' });

      const ackKeysBefore = Array.from(backing.keys()).filter((k) => k.startsWith(USAGE_SUMMARY_ACK_PREFIX));
      expect(ackKeysBefore).toHaveLength(1);

      // Release contention; sibling B flushes via Web Lock, sweeps & deletes ACK key, sends LINE:5 (202), drains storage
      backing.delete(USAGE_SUMMARY_MUTEX_Y_KEY);
      failLocksA = false;
      const resB = await collectorB.flushUsageSummaryIfNeeded(
        { mode: 'background', currentVersion: '1.0.0-beta.8', runtime: 'web', nowMs: t1 + 120_000 },
        envB,
      );
      expect(resB.sent).toBe(true);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toMatchObject({ cont: false, c: { LINE: 5 } });
      expect(Array.from(backing.keys()).filter((k) => k.startsWith(USAGE_SUMMARY_ACK_PREFIX))).toHaveLength(0);

      // Keep Collector A ALIVE past 25ms retry window -> MUST NOT resurrect accepted LINE:5!
      await new Promise((r) => setTimeout(r, 50));
      expect(collectorA.readStoredUsageSummary(store).current?.counts.c).toEqual({});
      expect(collectorB.readStoredUsageSummary(store).current?.counts.c).toEqual({});

      collectorA._resetUsageAnalyticsForTest();
      collectorB._resetUsageAnalyticsForTest();
    }
  });

  it('initiates keepalive fetch synchronously during pagehide exit even when navigator.locks never resolves', async () => {
    const store = makeMemoryStorage();
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return { ok: true, status: 202 };
    });
    // Simulate real Chromium/WebView2 pagehide teardown where async Web Lock IPC never resolves
    const neverSettlingLocks = {
      request: vi.fn(() => new Promise<never>(() => {})),
    };
    const env = {
      storage: store,
      fetchFn: fetchMock as unknown as typeof fetch,
      allowLoopback: true,
      windowLike: { location: { origin: 'https://desk2d.com', hostname: 'desk2d.com', protocol: 'https:' } },
      navigatorLike: { userAgent: 'Mozilla/5.0', webdriver: false, locks: neverSettlingLocks },
    };
    configureUsageAnalyticsRuntime('web', env);

    const t1 = Date.UTC(2026, 11, 9, 17, 0, 0);
    recordUsageCommand('LINE', 'ribbon', { nowMs: t1, env });
    recordUsageCommand('CIRCLE', 'cli', { nowMs: t1, env });

    // Clear lock calls from the earlier recording calls; `exit` itself must NOT touch navigator.locks
    neverSettlingLocks.request.mockClear();

    // Invoke `mode: 'exit'` WITHOUT awaiting yet: `fetchFn` MUST have fired synchronously!
    const exitPromise = flushUsageSummaryIfNeeded(
      { mode: 'exit', currentVersion: '1.0.0-beta.10', runtime: 'web', nowMs: t1 + 500 },
      env,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].init?.keepalive).toBe(true);
    expect((calls[0].init?.headers as Record<string, string>)?.['Content-Type']).toBe('text/plain;charset=UTF-8');
    expect(neverSettlingLocks.request).not.toHaveBeenCalled();

    const res = await exitPromise;
    expect(res.sent).toBe(true);
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body).toMatchObject({
      event: 'app_usage_summary',
      runtime: 'web',
      version: '1.0.0-beta.10',
      c: { LINE: 1, CIRCLE: 1 },
      in: { ribbon: 1, cli: 1 },
    });
  });
});
