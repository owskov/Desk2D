/**
 * One-line client identification for feedback reports and diagnostics.
 *
 * Example: `Desk2D 1.0.0-beta.36 · build 094616ae12c4 · channel Web · profile v1-clean · Preview off · groups 4/19 · SW current`
 *
 * Privacy: the line holds only build facts and app settings — version, build ID (git commit), install channel,
 * build profile, the Preview setting, the number of enabled feature groups and the Service Worker build state.
 * Never user names, paths, file or drawing names, customer data, device or user IDs, or IP addresses.
 *
 * The install channel comes only from existing signals: the native desktop bundle kind reported by the
 * Tauri shell, a confirmed Portable ZIP launcher, or a page served over http(s) from a non-loopback host.
 * Anything else is `unknown` — the channel is never guessed.
 */
import { getAppUpdateState, isLoopbackLauncherConfirmed } from './appUpdater';
import { readShowPreviewFeatures } from './appPreferences';
import { detectRuntimeMode } from './diagnostics';
import { FEATURE_REGISTRY, isFeatureEnabled, type FeatureGroupId } from './featureRegistry';

export type ClientChannel = 'Store' | 'NSIS' | 'MSI' | 'Portable' | 'Web' | 'DEB' | 'AppImage' | 'macOS' | 'unknown';

export type SwBuildStatus =
  /** No Service Worker controls this page (desktop app, first visit or SW unsupported). */
  | { state: 'none' }
  /** The controlling worker belongs to the same build as the running code and nothing newer waits. */
  | { state: 'current' }
  /** A newer worker (and its precached build) is downloaded and waiting; this page still runs the old code. */
  | { state: 'stale-waiting'; build: string | null }
  /** A worker from another build already controls this page; this page still runs the old code. */
  | { state: 'stale-active'; build: string | null }
  /** The worker did not answer (e.g. an older worker without build IDs). */
  | { state: 'unknown' };

export interface ClientIdentity {
  version: string;
  build: string;
  channel: ClientChannel;
  profile: 'v1-clean' | 'desktop-agent' | 'v2-ai';
  preview: boolean;
  enabledGroups: FeatureGroupId[];
  totalGroups: number;
  sw: SwBuildStatus;
}

const BUILD_ID_RE = /^(?:[0-9a-f]{7,40}(?:\+dirty)?|test)$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Accept only a well-formed build ID (hex commit, optional `+dirty`); anything else becomes `unknown`. */
export function normalizeBuildId(raw: unknown): string {
  const id = String(raw ?? '').trim().toLowerCase();
  return BUILD_ID_RE.test(id) ? id : 'unknown';
}

export function getRunningBuildId(): string {
  return normalizeBuildId(typeof __DESK2D_BUILD_ID__ !== 'undefined' ? __DESK2D_BUILD_ID__ : '');
}

function getRunningVersion(): string {
  const v = typeof __FREE2DCAD_APP_VERSION__ !== 'undefined' ? __FREE2DCAD_APP_VERSION__ : '';
  return VERSION_RE.test(v) ? v : 'unknown';
}

function getBuildProfile(): ClientIdentity['profile'] {
  const ai = typeof __FREE2DCAD_ENABLE_AI__ !== 'undefined' && __FREE2DCAD_ENABLE_AI__;
  const mcp = typeof __DESK2D_ENABLE_MCP__ !== 'undefined' && __DESK2D_ENABLE_MCP__;
  return ai ? 'v2-ai' : mcp ? 'desktop-agent' : 'v1-clean';
}

const NATIVE_CHANNELS: Readonly<Record<string, ClientChannel>> = {
  msix: 'Store',
  nsis: 'NSIS',
  msi: 'MSI',
  deb: 'DEB',
  appimage: 'AppImage',
  macos: 'macOS',
};

/**
 * Map existing runtime signals to an install channel. Pure: every input is passed in.
 * - `tauri`: only the bundle kind the native shell reports (`msix` = Microsoft Store).
 * - `desktop-loopback`: `Portable` only when the Portable ZIP launcher answered; a bare localhost page is `unknown`.
 * - `web`: `Web` only for http(s) pages.
 */
export function resolveInstallChannel(input: {
  runtime: string;
  bundleKind?: string | null;
  launcherConfirmed?: boolean;
  protocol?: string | null;
}): ClientChannel {
  if (input.runtime === 'tauri') return NATIVE_CHANNELS[String(input.bundleKind ?? '').toLowerCase()] ?? 'unknown';
  if (input.runtime === 'desktop-loopback') return input.launcherConfirmed ? 'Portable' : 'unknown';
  if (input.runtime === 'web') {
    const protocol = String(input.protocol ?? '').toLowerCase();
    return protocol === 'https:' || protocol === 'http:' ? 'Web' : 'unknown';
  }
  return 'unknown';
}

let portableLauncherSeen = false;

/**
 * Ask the Portable ZIP launcher whether it is there, with the same local, same-origin request the app uses at
 * start-up (`GET /__file-associations`). Only its JSON answer counts; a plain web server on localhost does not.
 * Only the `supported` flag is read; nothing from the answer is kept or reported.
 */
export async function probePortableLauncher(opts: {
  runtime?: string;
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
  timeoutMs?: number;
} = {}): Promise<boolean> {
  const runtime = opts.runtime ?? detectRuntimeMode();
  if (runtime !== 'desktop-loopback') return false;
  if (portableLauncherSeen || isLoopbackLauncherConfirmed()) return true;
  const fetchFn = opts.fetchFn ?? (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn) return false;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 4000) : null;
  try {
    const res = await fetchFn('/__file-associations', { cache: 'no-store', signal: ctrl?.signal });
    if (!res.ok || !(res.headers.get('content-type') || '').toLowerCase().includes('application/json')) return false;
    const body = (await res.json()) as { supported?: unknown } | null;
    portableLauncherSeen = Boolean(body && typeof body === 'object' && typeof body.supported === 'boolean');
    return portableLauncherSeen;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Test-only reset of the remembered launcher answer and Service Worker state. */
export function resetClientIdentityForTests(): void {
  portableLauncherSeen = false;
  lastSwStatus = { state: 'unknown' };
}

function currentInstallChannel(): ClientChannel {
  const runtime = detectRuntimeMode();
  let bundleKind: string | null = null;
  try {
    bundleKind = getAppUpdateState().bundleKind;
  } catch {
    bundleKind = null;
  }
  return resolveInstallChannel({
    runtime,
    bundleKind,
    launcherConfirmed: portableLauncherSeen || isLoopbackLauncherConfirmed(),
    protocol: typeof window !== 'undefined' ? window.location?.protocol ?? null : null,
  });
}

let lastSwStatus: SwBuildStatus = { state: 'unknown' };

/** The most recent probe result (used by the synchronous crash report). */
export function getLastSwBuildStatus(): SwBuildStatus {
  return lastSwStatus;
}

export function collectClientIdentity(opts: { showPreviewFeatures?: boolean; sw?: SwBuildStatus } = {}): ClientIdentity {
  const preview = opts.showPreviewFeatures ?? readShowPreviewFeatures();
  const enabledGroups = FEATURE_REGISTRY.filter((spec) => isFeatureEnabled(spec.id, preview)).map((spec) => spec.id);
  return {
    version: getRunningVersion(),
    build: getRunningBuildId(),
    channel: currentInstallChannel(),
    profile: getBuildProfile(),
    preview,
    enabledGroups,
    totalGroups: FEATURE_REGISTRY.length,
    sw: opts.sw ?? lastSwStatus,
  };
}

function formatSw(sw: SwBuildStatus): string {
  switch (sw.state) {
    case 'none':
      return 'SW none';
    case 'current':
      return 'SW current';
    case 'stale-waiting':
      return `OLD CODE RUNNING: newer build ${sw.build ?? 'unknown'} downloaded (SW waiting)`;
    case 'stale-active':
      return `OLD CODE RUNNING: build ${sw.build ?? 'unknown'} is active (SW active)`;
    default:
      return 'SW unknown';
  }
}

export function isStaleSwStatus(sw: SwBuildStatus): boolean {
  return sw.state === 'stale-waiting' || sw.state === 'stale-active';
}

/** The single copyable line. Fixed field order, ` · ` separators, never a line break. */
export function formatClientIdLine(id: ClientIdentity): string {
  return [
    `Desk2D ${VERSION_RE.test(id.version) ? id.version : 'unknown'}`,
    `build ${normalizeBuildId(id.build)}`,
    `channel ${id.channel}`,
    `profile ${id.profile}`,
    `Preview ${id.preview ? 'on' : 'off'}`,
    `groups ${id.enabledGroups.length}/${id.totalGroups}`,
    formatSw(id.sw),
  ].join(' · ');
}

/** What a diagnostics snapshot carries: the line plus its fields, for searching reports. */
export interface ClientIdentityDiagnostics {
  line: string;
  build: string;
  channel: ClientChannel;
  preview: boolean;
  enabledGroups: FeatureGroupId[];
  sw: SwBuildStatus;
}

export function toClientIdentityDiagnostics(id: ClientIdentity): ClientIdentityDiagnostics {
  return {
    line: formatClientIdLine(id),
    build: normalizeBuildId(id.build),
    channel: id.channel,
    preview: id.preview,
    enabledGroups: [...id.enabledGroups],
    sw: id.sw,
  };
}

// ---------------------------------------------------------------------------
// Service Worker build probe
// ---------------------------------------------------------------------------

interface WorkerLike {
  postMessage(message: unknown, transfer: Transferable[]): void;
}

interface SwContainerLike {
  controller: WorkerLike | null;
  getRegistration(): Promise<{ waiting: WorkerLike | null; installing?: WorkerLike | null } | undefined>;
}

/** Ask one worker for its build ID. Resolves `undefined` when it does not answer in time. */
export function askWorkerBuildId(worker: WorkerLike, timeoutMs = 800): Promise<string | undefined> {
  if (typeof MessageChannel === 'undefined') return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(undefined);
    }, timeoutMs);
    channel.port1.onmessage = (ev: MessageEvent) => {
      clearTimeout(timer);
      channel.port1.close();
      const data = ev.data as { type?: unknown; buildId?: unknown } | null;
      resolve(data && data.type === 'DESK2D_BUILD_ID' ? normalizeBuildId(data.buildId) : undefined);
    };
    try {
      worker.postMessage({ type: 'DESK2D_GET_BUILD_ID' }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      channel.port1.close();
      resolve(undefined);
    }
  });
}

/**
 * Compare the running code's build with the controlling and the waiting Service Worker.
 * A waiting worker always means a newer build has been downloaded but not applied.
 */
export async function probeSwBuildStatus(opts: {
  runningBuild?: string;
  container?: SwContainerLike | null;
  timeoutMs?: number;
} = {}): Promise<SwBuildStatus> {
  const running = normalizeBuildId(opts.runningBuild ?? getRunningBuildId());
  const container =
    opts.container !== undefined
      ? opts.container
      : typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        ? (navigator.serviceWorker as unknown as SwContainerLike)
        : null;
  let result: SwBuildStatus;
  try {
    if (!container) {
      result = { state: 'none' };
    } else {
      const reg = await container.getRegistration().catch(() => undefined);
      const waiting = reg?.waiting ?? null;
      if (waiting) {
        const id = await askWorkerBuildId(waiting, opts.timeoutMs);
        // A page loaded straight from the network can already run the waiting worker's build.
        result = id && id !== 'unknown' && id === running && running !== 'unknown'
          ? { state: 'current' }
          : { state: 'stale-waiting', build: id && id !== 'unknown' ? id : null };
      } else if (!container.controller) {
        result = { state: 'none' };
      } else {
        const id = await askWorkerBuildId(container.controller, opts.timeoutMs);
        if (!id || id === 'unknown' || running === 'unknown') result = { state: 'unknown' };
        else if (id === running) result = { state: 'current' };
        else result = { state: 'stale-active', build: id };
      }
    }
  } catch {
    result = { state: 'unknown' };
  }
  lastSwStatus = result;
  return result;
}
