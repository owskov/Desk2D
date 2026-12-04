import { CadDocument } from '@core/index';
import { deserializeProject, serializeProject } from '@export/index';
import type { AgentUiContext } from './types';

export interface LiveBridgeConfig {
  url: string;
  token: string;
  sessionId?: string;
}

export type LiveBridgeStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export class LiveBridgeConflictError extends Error {
  readonly serverEpoch: string | null;
  readonly serverVersion: number | null;
  constructor(message: string, serverEpoch: string | null, serverVersion: number | null) {
    super(message);
    this.name = 'LiveBridgeConflictError';
    this.serverEpoch = serverEpoch;
    this.serverVersion = serverVersion;
  }
}

export interface LiveBridgeSyncOptions {
  uiRevision?: number;
  clientSessionId?: string;
  syncSeq?: number;
  contextSeq?: number;
  expectedServerEpoch?: string | null;
  expectedServerVersion?: number | null;
  force?: boolean;
  signal?: AbortSignal;
}

export interface LiveBridgeSyncResult {
  serverEpoch: string | null;
  serverVersion: number | null;
}

export interface LiveBridgeDocUpdateMeta {
  serverEpoch: string | null;
  serverVersion: number | null;
  basedOnUiRevision: number | null;
}

export interface LiveBridgeClientHandle {
  sessionId: string;
  initialServerEpoch: string | null;
  initialServerVersion: number | null;
  syncDocumentToBridge: (
    doc: CadDocument,
    uiContext: AgentUiContext,
    syncOpts?: LiveBridgeSyncOptions,
  ) => Promise<LiveBridgeSyncResult>;
  sendUiContext: (
    uiContext: AgentUiContext & {
      syncCurrentLayer?: boolean;
      expectedServerEpoch?: string | null;
      expectedServerVersion?: number | null;
      clientSessionId?: string;
      contextSeq?: number;
    },
    signal?: AbortSignal,
  ) => Promise<{ layerSynced: boolean }>;
  pullDocumentFromBridge: (pullOpts?: {
    clientSessionId?: string;
    fenceSyncSeq?: number;
    fenceContextSeq?: number;
    retiredClientIds?: readonly string[];
    signal?: AbortSignal;
  }) => Promise<{
    doc: CadDocument;
    serverEpoch: string | null;
    serverVersion: number | null;
    basedOnUiRevision: number | null;
  }>;
  retireClient: (clientSessionId: string) => void;
  disconnect: () => void;
}

/**
 * Validate that a Live Co-pilot Bridge URL is strictly local loopback (`127.0.0.1`, `localhost`, or `[::1]`).
 * Prevents users from accidentally leaking active drawings or tokens to remote hosts.
 */
export function validateLoopbackBridgeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('Bridge URL is required (e.g. http://127.0.0.1:54321).');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Bridge URL "${trimmed}".`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Bridge URL must use http:// or https://.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') {
    throw new Error('Live Co-pilot Bridge only connects to local loopback (127.0.0.1 / localhost).');
  }
  return `${parsed.protocol}//${parsed.host}`;
}

export async function connectLiveBridge(options: {
  url: string;
  token: string;
  sessionId?: string;
  clientSessionId?: string;
  retiredClientIds?: readonly string[];
  signal?: AbortSignal;
  onConnected?: (meta: { serverEpoch: string | null; serverVersion: number | null; isReconnect: boolean }) => void;
  onSseStateChange?: (sseConnected: boolean) => void;
  onDocUpdate: (doc: CadDocument, summary: string, sessionId: string, meta: LiveBridgeDocUpdateMeta) => void;
  onStatusChange: (status: LiveBridgeStatus, detail?: string) => void;
}): Promise<LiveBridgeClientHandle> {
  const baseUrl = validateLoopbackBridgeUrl(options.url);
  const token = options.token.trim();
  const expectedSessionId = options.sessionId?.trim().slice(0, 64).trim() || 'default';
  if (!token) {
    throw new Error('Bridge session token is required.');
  }

  options.onStatusChange('connecting', 'Checking bridge health...');

  // Probe unauthenticated /health FIRST so the Bearer token is NEVER sent to an unrelated local server!
  const healthCheck = await fetch(`${baseUrl}/health`, {
    method: 'GET',
    signal: options.signal,
  });
  if (!healthCheck.ok) {
    throw new Error(`Bridge health check failed (HTTP ${healthCheck.status}).`);
  }
  if (options.signal?.aborted) {
    throw new DOMException('Bridge connection aborted', 'AbortError');
  }
  let healthRaw: unknown;
  try {
    healthRaw = await healthCheck.json();
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw err;
    }
    throw new Error('Bridge URL did not return a valid Free2dCad MCP JSON response.');
  }
  if (options.signal?.aborted) {
    throw new DOMException('Bridge connection aborted', 'AbortError');
  }
  const healthData = healthRaw as { ok?: unknown; bridge?: unknown };
  if (
    !healthData ||
    typeof healthData !== 'object' ||
    healthData.ok !== true ||
    healthData.bridge !== 'free2dcad-live-bridge'
  ) {
    throw new Error('Bridge URL is not a valid Free2dCad MCP Live Bridge server.');
  }

  const handshakeQs = new URLSearchParams({ sessionId: expectedSessionId });
  if (options.retiredClientIds && options.retiredClientIds.length > 0) {
    handshakeQs.set('retiredClientIds', options.retiredClientIds.slice(-16).join(','));
  }
  const authCheck = await fetch(`${baseUrl}/document?${handshakeQs.toString()}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
    signal: options.signal,
  });
  if (authCheck.status === 401) {
    throw new Error('Invalid bridge session token (401 Unauthorized).');
  }
  if (!authCheck.ok) {
    throw new Error(`Bridge handshake failed (HTTP ${authCheck.status}).`);
  }
  if (options.signal?.aborted) {
    throw new DOMException('Bridge connection aborted', 'AbortError');
  }
  let handshakeRaw: unknown;
  try {
    handshakeRaw = await authCheck.json();
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw err;
    }
    throw new Error('Bridge URL did not return a valid Free2dCad MCP JSON response.');
  }
  if (options.signal?.aborted) {
    throw new DOMException('Bridge connection aborted', 'AbortError');
  }
  const handshakeData = handshakeRaw as {
    ok?: unknown;
    serverEpoch?: unknown;
    serverVersion?: unknown;
  };
  if (
    !handshakeData ||
    typeof handshakeData !== 'object' ||
    handshakeData.ok !== true ||
    typeof handshakeData.serverEpoch !== 'string' ||
    !handshakeData.serverEpoch.trim() ||
    typeof handshakeData.serverVersion !== 'number' ||
    !Number.isSafeInteger(handshakeData.serverVersion) ||
    handshakeData.serverVersion < 0
  ) {
    throw new Error('Bridge URL is not a valid Free2dCad MCP Live Bridge server.');
  }
  const initialServerEpoch = handshakeData.serverEpoch;
  const initialServerVersion = handshakeData.serverVersion;

  const sseQs = new URLSearchParams({ token, sessionId: expectedSessionId });
  if (options.clientSessionId && options.clientSessionId.trim()) {
    sseQs.set('clientSessionId', options.clientSessionId.trim());
  }
  const sseUrl = `${baseUrl}/events?${sseQs.toString()}`;
  const es = new EventSource(sseUrl);
  let hasConnectedOnce = false;

  es.addEventListener('connected', (ev) => {
    let evEpoch: string | null = initialServerEpoch;
    let evVersion: number | null = initialServerVersion;
    try {
      const parsed = JSON.parse((ev as MessageEvent).data) as {
        serverEpoch?: string;
        serverVersion?: number;
      };
      if (typeof parsed.serverEpoch === 'string') evEpoch = parsed.serverEpoch;
      if (typeof parsed.serverVersion === 'number' && Number.isInteger(parsed.serverVersion)) {
        evVersion = parsed.serverVersion;
      }
    } catch {
      // keep handshake defaults
    }
    const isReconnect = hasConnectedOnce;
    hasConnectedOnce = true;
    options.onSseStateChange?.(true);
    options.onStatusChange('connected', `Connected to ${baseUrl} (session "${expectedSessionId}")`);
    options.onConnected?.({ serverEpoch: evEpoch, serverVersion: evVersion, isReconnect });
  });

  es.addEventListener('doc_update', (ev) => {
    try {
      const msg = JSON.parse((ev as MessageEvent).data) as {
        sessionId?: string;
        serverEpoch?: string;
        serverVersion?: number;
        basedOnUiRevision?: number | null;
        projectJson?: string;
        summary?: string;
      };
      // Strictly ignore updates belonging to any other MCP session!
      const msgSession =
        typeof msg.sessionId === 'string' && msg.sessionId.trim()
          ? msg.sessionId.trim().slice(0, 64).trim() || 'default'
          : 'default';
      if (msgSession !== expectedSessionId) return;

      const serverEpoch = typeof msg.serverEpoch === 'string' ? msg.serverEpoch : null;
      const serverVersion =
        typeof msg.serverVersion === 'number' && Number.isInteger(msg.serverVersion) ? msg.serverVersion : null;
      const basedOnUiRevision =
        typeof msg.basedOnUiRevision === 'number' && Number.isInteger(msg.basedOnUiRevision)
          ? msg.basedOnUiRevision
          : null;

      if (typeof msg.projectJson === 'string' && msg.projectJson.trim()) {
        const nextDoc = deserializeProject(msg.projectJson);
        options.onDocUpdate(nextDoc, msg.summary || 'MCP agent updated drawing.', msgSession, {
          serverEpoch,
          serverVersion,
          basedOnUiRevision,
        });
      }
    } catch (err) {
      options.onStatusChange(
        'error',
        `Bridge update parse error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  es.onerror = () => {
    options.onSseStateChange?.(false);
    if (es.readyState === EventSource.CLOSED) {
      options.onStatusChange('disconnected', 'Bridge disconnected.');
    } else {
      options.onStatusChange('error', 'Bridge connection interrupted (retrying)...');
    }
  };

  options.onStatusChange('connected', `Connected to ${baseUrl} (session "${expectedSessionId}")`);

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  return {
    sessionId: expectedSessionId,
    initialServerEpoch,
    initialServerVersion,
    async syncDocumentToBridge(
      doc: CadDocument,
      uiContext: AgentUiContext,
      syncOpts?: LiveBridgeSyncOptions,
    ): Promise<LiveBridgeSyncResult> {
      const resp = await fetch(`${baseUrl}/sync-from-ui`, {
        method: 'POST',
        headers: authHeaders,
        signal: syncOpts?.signal,
        body: JSON.stringify({
          sessionId: expectedSessionId,
          ...(syncOpts?.clientSessionId ? { clientSessionId: syncOpts.clientSessionId } : {}),
          ...(typeof syncOpts?.syncSeq === 'number' && Number.isSafeInteger(syncOpts.syncSeq)
            ? { syncSeq: syncOpts.syncSeq }
            : {}),
          ...(typeof syncOpts?.contextSeq === 'number' && Number.isSafeInteger(syncOpts.contextSeq)
            ? { contextSeq: syncOpts.contextSeq }
            : {}),
          ...(typeof syncOpts?.uiRevision === 'number' && Number.isSafeInteger(syncOpts.uiRevision)
            ? { uiRevision: syncOpts.uiRevision }
            : {}),
          ...(syncOpts?.expectedServerEpoch ? { expectedServerEpoch: syncOpts.expectedServerEpoch } : {}),
          ...(typeof syncOpts?.expectedServerVersion === 'number' && Number.isSafeInteger(syncOpts.expectedServerVersion)
            ? { expectedServerVersion: syncOpts.expectedServerVersion }
            : {}),
          ...(syncOpts?.force === true ? { force: true } : {}),
          // Strip transient local TRACE mode (`activeTraceId`) so MCP never forces the UI back into TRACE!
          projectJson: serializeProject(
            doc.activeTraceId !== undefined ? { ...doc, activeTraceId: undefined } : doc,
            true,
          ),
          uiContext,
        }),
      });
      const payload = (await resp.json().catch(() => ({}))) as {
        error?: string;
        serverEpoch?: string;
        serverVersion?: number;
      };
      const nextEpoch = typeof payload.serverEpoch === 'string' ? payload.serverEpoch : null;
      const nextVer =
        typeof payload.serverVersion === 'number' && Number.isInteger(payload.serverVersion)
          ? payload.serverVersion
          : null;
      if (resp.status === 409) {
        throw new LiveBridgeConflictError(
          payload.error || 'MCP server document changed while UI sync was in flight.',
          nextEpoch,
          nextVer,
        );
      }
      if (!resp.ok) {
        throw new Error(payload.error || `Sync failed (HTTP ${resp.status}).`);
      }
      return { serverEpoch: nextEpoch, serverVersion: nextVer };
    },
    async sendUiContext(
      uiContext: AgentUiContext & {
        syncCurrentLayer?: boolean;
        expectedServerEpoch?: string | null;
        expectedServerVersion?: number | null;
        clientSessionId?: string;
        contextSeq?: number;
      },
      signal?: AbortSignal,
    ) {
      const resp = await fetch(`${baseUrl}/ui-context`, {
        method: 'POST',
        headers: authHeaders,
        signal,
        body: JSON.stringify(uiContext),
      });
      if (!resp.ok) {
        throw new Error(`UI context sync failed (HTTP ${resp.status}).`);
      }
      const data = (await resp.json().catch(() => ({}))) as { layerSynced?: boolean };
      return { layerSynced: data.layerSynced === true };
    },
    async pullDocumentFromBridge(pullOpts?: {
      clientSessionId?: string;
      fenceSyncSeq?: number;
      fenceContextSeq?: number;
      retiredClientIds?: readonly string[];
      signal?: AbortSignal;
    }) {
      const qs = new URLSearchParams({ sessionId: expectedSessionId });
      if (pullOpts?.clientSessionId) qs.set('clientSessionId', pullOpts.clientSessionId);
      if (typeof pullOpts?.fenceSyncSeq === 'number' && Number.isSafeInteger(pullOpts.fenceSyncSeq) && pullOpts.fenceSyncSeq >= 0) {
        qs.set('fenceSyncSeq', String(pullOpts.fenceSyncSeq));
      }
      if (
        typeof pullOpts?.fenceContextSeq === 'number' &&
        Number.isSafeInteger(pullOpts.fenceContextSeq) &&
        pullOpts.fenceContextSeq >= 0
      ) {
        qs.set('fenceContextSeq', String(pullOpts.fenceContextSeq));
      }
      if (pullOpts?.retiredClientIds && pullOpts.retiredClientIds.length > 0) {
        qs.set('retiredClientIds', pullOpts.retiredClientIds.slice(-16).join(','));
      }
      const resp = await fetch(`${baseUrl}/document?${qs.toString()}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: pullOpts?.signal,
      });
      if (!resp.ok) {
        throw new Error(`Pull failed (HTTP ${resp.status}).`);
      }
      const data = (await resp.json()) as {
        projectJson?: string;
        serverEpoch?: string;
        serverVersion?: number;
        basedOnUiRevision?: number | null;
      };
      if (!data.projectJson) throw new Error('Bridge returned empty document.');
      const serverEpoch = typeof data.serverEpoch === 'string' ? data.serverEpoch : null;
      const serverVersion =
        typeof data.serverVersion === 'number' && Number.isInteger(data.serverVersion) ? data.serverVersion : null;
      const basedOnUiRevision =
        typeof data.basedOnUiRevision === 'number' && Number.isInteger(data.basedOnUiRevision)
          ? data.basedOnUiRevision
          : null;
      return {
        doc: deserializeProject(data.projectJson),
        serverEpoch,
        serverVersion,
        basedOnUiRevision,
      };
    },
    retireClient(clientSessionId: string) {
      const trimmed = clientSessionId.trim();
      if (!trimmed) return;
      void fetch(`${baseUrl}/retire-client`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sessionId: expectedSessionId, clientSessionId: trimmed }),
        keepalive: true,
      }).catch(() => {
        // Best-effort immediate retirement; retiredClientIds on next Connect/Pull acts as offline fallback.
      });
    },
    disconnect() {
      options.onSseStateChange?.(false);
      es.close();
      options.onStatusChange('disconnected', 'Disconnected.');
    },
  };
}
