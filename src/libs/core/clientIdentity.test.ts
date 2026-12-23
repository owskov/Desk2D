import { afterEach, describe, expect, it } from 'vitest';
import swSource from '../../../public/sw.js?raw';
import viteConfigSource from '../../../vite.config.ts?raw';
import {
  askWorkerBuildId,
  buildCrashReportMeta,
  buildLocalDiagnosticReport,
  collectClientIdentity,
  collectDiagnosticSnapshot,
  createBlankDocument,
  FEATURE_REGISTRY,
  formatClientIdLine,
  formatFeedbackSummaryMarkdown,
  isStaleSwStatus,
  normalizeBuildId,
  probePortableLauncher,
  probeSwBuildStatus,
  resetClientIdentityForTests,
  resolveInstallChannel,
  setDiagnosticClientLineProvider,
  toClientIdentityDiagnostics,
  type ClientIdentity,
  type FeedbackReportMeta,
  type SwBuildStatus,
} from '@core/index';

/** A fake Service Worker that answers the build-ID question like `public/sw.js` does (or stays silent). */
function fakeWorker(buildId: string | null) {
  return {
    postMessage(message: unknown, transfer: Transferable[]) {
      const port = transfer[0] as MessagePort;
      if (buildId === null) return; // an older worker without build IDs never answers
      if ((message as { type?: string }).type === 'DESK2D_GET_BUILD_ID') {
        port.postMessage({ type: 'DESK2D_BUILD_ID', buildId, cacheVersion: 'v4-abc' });
      }
    },
  };
}

function container(opts: { controller?: string | null | undefined; waiting?: string | null | undefined }) {
  return {
    controller: opts.controller === undefined ? null : fakeWorker(opts.controller),
    getRegistration: async () => ({ waiting: opts.waiting === undefined ? null : fakeWorker(opts.waiting) }),
  };
}

function identity(over: Partial<ClientIdentity> = {}): ClientIdentity {
  return {
    version: '1.0.0-beta.36',
    build: '094616ae12c4',
    channel: 'Web',
    profile: 'v1-clean',
    preview: false,
    enabledGroups: ['core_drafting', 'nesting_2d'],
    totalGroups: 19,
    sw: { state: 'current' },
    ...over,
  };
}

// Built from parts so the repository's local-path guard never sees a literal user folder.
const WIN_USER_FILE = ['C:', 'Users', 'alice', 'plan.dwg'].join('\\');
const WIN_USER_DIR = ['C:', 'Users', 'alice'].join('\\');
const UNIX_USER_DIR = ['', 'home', 'alice', 'x'].join('/');

const LINE_RE =
  /^Desk2D (?:\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?|unknown) · build (?:[0-9a-f]{7,40}(?:\+dirty)?|test|unknown) · channel (?:Store|NSIS|MSI|Portable|Web|DEB|AppImage|macOS|unknown) · profile (?:v1-clean|desktop-agent|v2-ai) · Preview (?:on|off) · groups \d+\/\d+ · (?:SW (?:none|current|unknown)|OLD CODE RUNNING: (?:newer build [0-9a-f+dirtyunknown]+ downloaded \(SW waiting\)|build [0-9a-f+dirtyunknown]+ is active \(SW active\)))$/;

afterEach(() => {
  setDiagnosticClientLineProvider(null);
  resetClientIdentityForTests();
});

describe('client ID line: install channel from existing signals only', () => {
  it('maps the native bundle kind and never guesses', () => {
    expect(resolveInstallChannel({ runtime: 'tauri', bundleKind: 'msix' })).toBe('Store');
    expect(resolveInstallChannel({ runtime: 'tauri', bundleKind: 'nsis' })).toBe('NSIS');
    expect(resolveInstallChannel({ runtime: 'tauri', bundleKind: 'msi' })).toBe('MSI');
    expect(resolveInstallChannel({ runtime: 'tauri', bundleKind: 'unknown' })).toBe('unknown');
    expect(resolveInstallChannel({ runtime: 'tauri', bundleKind: null })).toBe('unknown');
    expect(resolveInstallChannel({ runtime: 'tauri', bundleKind: 'something-new' })).toBe('unknown');
  });

  it('only calls a loopback page Portable when the Portable launcher answered', () => {
    expect(resolveInstallChannel({ runtime: 'desktop-loopback', launcherConfirmed: true })).toBe('Portable');
    expect(resolveInstallChannel({ runtime: 'desktop-loopback', launcherConfirmed: false })).toBe('unknown');
    expect(resolveInstallChannel({ runtime: 'desktop-loopback' })).toBe('unknown');
  });

  it('calls an http(s) page Web and everything else unknown', () => {
    expect(resolveInstallChannel({ runtime: 'web', protocol: 'https:' })).toBe('Web');
    expect(resolveInstallChannel({ runtime: 'web', protocol: 'http:' })).toBe('Web');
    expect(resolveInstallChannel({ runtime: 'web', protocol: 'file:' })).toBe('unknown');
    expect(resolveInstallChannel({ runtime: 'unknown' })).toBe('unknown');
  });

  it('is unknown in a non-browser process (no window, no native shell)', () => {
    expect(collectClientIdentity({ showPreviewFeatures: false }).channel).toBe('unknown');
  });
});

describe('client ID line: Portable launcher confirmation', () => {
  const answer = (body: string, contentType = 'application/json; charset=utf-8', status = 200) =>
    async () => new Response(body, { status, headers: { 'content-type': contentType } });

  it('accepts only the launcher JSON answer on a loopback page', async () => {
    expect(await probePortableLauncher({ runtime: 'desktop-loopback', fetchFn: answer('{"supported":true,"items":[]}') })).toBe(true);
  });

  it('does not treat another localhost server as the launcher', async () => {
    expect(await probePortableLauncher({ runtime: 'desktop-loopback', fetchFn: answer('<!doctype html>', 'text/html') })).toBe(false);
    expect(await probePortableLauncher({ runtime: 'desktop-loopback', fetchFn: answer('{"ok":true}') })).toBe(false);
    expect(await probePortableLauncher({ runtime: 'desktop-loopback', fetchFn: answer('Not Found', 'text/plain', 404) })).toBe(false);
    expect(await probePortableLauncher({ runtime: 'desktop-loopback', fetchFn: async () => { throw new Error('offline'); } })).toBe(false);
  });

  it('never asks outside a loopback page', async () => {
    let calls = 0;
    const fetchFn = async () => { calls++; return new Response('{"supported":true}', { headers: { 'content-type': 'application/json' } }); };
    expect(await probePortableLauncher({ runtime: 'web', fetchFn })).toBe(false);
    expect(await probePortableLauncher({ runtime: 'tauri', fetchFn })).toBe(false);
    expect(calls).toBe(0);
  });
});

describe('client ID line: format and privacy', () => {
  it('is one line with every field in a fixed order', () => {
    const line = formatClientIdLine(identity());
    expect(line).toBe(
      'Desk2D 1.0.0-beta.36 · build 094616ae12c4 · channel Web · profile v1-clean · Preview off · groups 2/19 · SW current',
    );
    expect(line).not.toMatch(/[\r\n]/);
    expect(line).toMatch(LINE_RE);
  });

  it('marks clearly when newer code is downloaded or active but the old code still runs', () => {
    const waiting = formatClientIdLine(identity({ sw: { state: 'stale-waiting', build: '1a2b3c4d5e6f' } }));
    expect(waiting).toContain('OLD CODE RUNNING: newer build 1a2b3c4d5e6f downloaded (SW waiting)');
    const active = formatClientIdLine(identity({ sw: { state: 'stale-active', build: '1a2b3c4d5e6f' } }));
    expect(active).toContain('OLD CODE RUNNING: build 1a2b3c4d5e6f is active (SW active)');
    const noId = formatClientIdLine(identity({ sw: { state: 'stale-waiting', build: null } }));
    expect(noId).toContain('newer build unknown downloaded');
    for (const line of [waiting, active, noId]) expect(line).toMatch(LINE_RE);
    expect(isStaleSwStatus({ state: 'stale-waiting', build: null })).toBe(true);
    expect(isStaleSwStatus({ state: 'current' })).toBe(false);
  });

  it('acceptance: same version, different commit or features give different lines', () => {
    const cachedBrowser = formatClientIdLine(identity({ build: '094616ae12c4', sw: { state: 'stale-waiting', build: '5dac1f9df3b2' } }));
    const updatedInstall = formatClientIdLine(identity({ build: '5dac1f9df3b2', channel: 'NSIS', profile: 'desktop-agent', sw: { state: 'none' } }));
    expect(cachedBrowser).not.toBe(updatedInstall);
    expect(cachedBrowser.startsWith('Desk2D 1.0.0-beta.36 · build 094616ae12c4')).toBe(true);
    expect(updatedInstall.startsWith('Desk2D 1.0.0-beta.36 · build 5dac1f9df3b2')).toBe(true);
    const previewOn = formatClientIdLine(identity({ preview: true, enabledGroups: FEATURE_REGISTRY.map((s) => s.id) }));
    expect(previewOn).toContain(`Preview on · groups ${FEATURE_REGISTRY.length}/19`);
    expect(previewOn).not.toBe(formatClientIdLine(identity()));
  });

  it('counts the enabled feature groups from the Preview setting', () => {
    const off = collectClientIdentity({ showPreviewFeatures: false, sw: { state: 'none' } });
    const on = collectClientIdentity({ showPreviewFeatures: true, sw: { state: 'none' } });
    expect(on.enabledGroups.length).toBe(FEATURE_REGISTRY.length);
    expect(off.enabledGroups).toContain('core_drafting');
    expect(off.enabledGroups.length).toBeLessThan(on.enabledGroups.length);
    expect(off.build).toBe('test'); // vite.config.ts uses a fixed ID under Vitest
  });

  it('never lets free text, paths or e-mail addresses into the line', () => {
    for (const bad of [WIN_USER_FILE, UNIX_USER_DIR, 'alice@example.com', '094616ae12c4 x', '../../etc', '']) {
      expect(normalizeBuildId(bad)).toBe('unknown');
    }
    expect(normalizeBuildId('094616AE12C4+dirty')).toBe('094616ae12c4+dirty');
    const line = formatClientIdLine(identity({ version: WIN_USER_DIR, build: UNIX_USER_DIR }));
    expect(line).toMatch(LINE_RE);
    expect(line).not.toContain('alice');
    const diag = toClientIdentityDiagnostics(identity());
    expect(Object.keys(diag).sort()).toEqual(['build', 'channel', 'enabledGroups', 'line', 'preview', 'sw']);
  });
});

describe('client ID line: Service Worker build probe', () => {
  const cases: Array<[string, Parameters<typeof container>[0] | null, SwBuildStatus]> = [
    ['no Service Worker support', null, { state: 'none' }],
    ['no controlling worker', {}, { state: 'none' }],
    ['controller from the same build', { controller: '094616ae12c4' }, { state: 'current' }],
    ['newer worker waiting', { controller: '094616ae12c4', waiting: '5dac1f9df3b2' }, { state: 'stale-waiting', build: '5dac1f9df3b2' }],
    ['other build already active', { controller: '5dac1f9df3b2' }, { state: 'stale-active', build: '5dac1f9df3b2' }],
    ['older worker without build IDs', { controller: null }, { state: 'unknown' }],
    ['waiting worker that does not answer', { controller: '094616ae12c4', waiting: null }, { state: 'stale-waiting', build: null }],
    ['page already runs the waiting build', { controller: 'aaaaaaaaaaaa', waiting: '094616ae12c4' }, { state: 'current' }],
  ];
  for (const [name, c, expected] of cases) {
    it(name, async () => {
      const status = await probeSwBuildStatus({ runningBuild: '094616ae12c4', container: c ? container(c) : null, timeoutMs: 50 });
      expect(status).toEqual(expected);
    });
  }

  it('rejects a malformed answer', async () => {
    const worker = {
      postMessage(_m: unknown, transfer: Transferable[]) {
        (transfer[0] as MessagePort).postMessage({ type: 'DESK2D_BUILD_ID', buildId: WIN_USER_DIR });
      },
    };
    expect(await askWorkerBuildId(worker, 50)).toBe('unknown');
  });

  it('the service worker answers with its stamped build ID, and the build stamps it', () => {
    expect(swSource).toContain("const BUILD_ID = '__DESK2D_BUILD_ID__';");
    expect(swSource).toMatch(/DESK2D_GET_BUILD_ID[\s\S]{0,200}event\.ports\[0\]\.postMessage\(\{ type: 'DESK2D_BUILD_ID', buildId: BUILD_ID/);
    expect(viteConfigSource).toContain('swSrc.replace(/__DESK2D_BUILD_ID__/g, desk2dBuildId)');
    expect(viteConfigSource).toContain('__DESK2D_BUILD_ID__: JSON.stringify(desk2dBuildId)');
    // Never a test hook: the build ID is plain data, and test hooks stay off unless VITE_TEST_HOOKS=true.
    expect(viteConfigSource).toContain("process.env.VITE_TEST_HOOKS === 'true'");
  });
});

describe('client ID line in reports and diagnostics', () => {
  const meta: FeedbackReportMeta = {
    kind: 'bug',
    category: 'other',
    title: 'Test',
    description: 'Something broke',
    source: 'in-app',
    includeDiagnostics: true,
    attachedFiles: [],
    createdAt: '2026-12-23T00:00:00.000Z',
  };

  it('goes into the diagnostics snapshot and the report summary', () => {
    const client = toClientIdentityDiagnostics(identity({ sw: { state: 'stale-waiting', build: '5dac1f9df3b2' } }));
    const snap = collectDiagnosticSnapshot({
      doc: createBlankDocument(),
      selectedCount: 0,
      undoDepth: 0,
      redoDepth: 0,
      theme: 'dark',
      defaultSaveFormat: 'f2d',
      activeCommand: null,
      client,
    });
    expect(snap.app.client?.line).toBe(client.line);
    const md = formatFeedbackSummaryMarkdown(meta, snap);
    expect(md).toContain(`- **Client:** \`${client.line}\``);
    expect(md).toContain('OLD CODE RUNNING');
  });

  it('is left out of the summary when technical diagnostics are off', () => {
    expect(formatFeedbackSummaryMarkdown(meta, null)).not.toContain('**Client:**');
  });

  it('goes into the local crash report and its description', () => {
    const line = formatClientIdLine(identity());
    setDiagnosticClientLineProvider(() => line);
    const report = buildLocalDiagnosticReport(new Error('boom'));
    expect(report.client).toBe(line);
    expect(buildCrashReportMeta(report).description).toContain(`Client: ${line}`);
    setDiagnosticClientLineProvider(() => {
      throw new Error('provider failed');
    });
    expect(buildLocalDiagnosticReport(new Error('boom')).client).toBeUndefined();
  });
});
