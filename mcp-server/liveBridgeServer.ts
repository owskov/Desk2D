import http from 'node:http';
import crypto from 'node:crypto';
import type { BBox } from '../src/libs/geom/types';
import type { CadDocument, CameraState } from '../src/libs/core/types';
import { deserializeProject, serializeProject } from '../src/libs/export/projectIO';
import type { AgentUiContext } from '../src/libs/agent/types';
import type { AgentSessionManager } from '../src/libs/agent/sessionManager';

export interface LiveBridgeServerOptions {
  port: number; // 0 = ephemeral loopback port
  token?: string;
  sessionMgr: AgentSessionManager;
}

export interface LiveBridgeHandle {
  port: number;
  url: string;
  token: string;
  serverEpoch: string;
  getUiContext: () => AgentUiContext;
  broadcastDocumentUpdate: (sessionId: string, doc: CadDocument, summary: string) => void;
  close: () => Promise<void>;
}

const MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MiB
const HARD_DRAIN_CAP_BYTES = 64 * 1024 * 1024; // 64 MiB hard cap while draining oversized bodies cleanly for browsers

export function normalizeSessionId(raw: unknown): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return 'default';
  return trimmed.slice(0, 64).trim() || 'default';
}

function normalizeClientId(raw: unknown): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return '__default__';
  return trimmed.slice(0, 64).trim() || '__default__';
}

export function isAllowedLocalOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    const host = u.hostname.toLowerCase();
    if (u.protocol === 'tauri:' && host === 'localhost') return true;
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === 'tauri.localhost';
  } catch {
    return false;
  }
}

export function isAllowedLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const trimmed = hostHeader.trim().toLowerCase();
  if (/^127\.0\.0\.1(:\d{1,5})?$/.test(trimmed)) return true;
  if (/^localhost(:\d{1,5})?$/.test(trimmed)) return true;
  if (/^\[::1\](:\d{1,5})?$/.test(trimmed)) return true;
  return false;
}

export function safeParseRequestUrl(rawUrl: string | undefined): URL | null {
  if (!rawUrl || !rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
    return null;
  }
  try {
    return new URL(rawUrl, 'http://127.0.0.1');
  } catch {
    return null;
  }
}

export function timingSafeTokenMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sanitizeCamera(raw: unknown): CameraState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.x === 'number' &&
    Number.isFinite(r.x) &&
    typeof r.y === 'number' &&
    Number.isFinite(r.y) &&
    typeof r.zoom === 'number' &&
    Number.isFinite(r.zoom) &&
    r.zoom > 0
  ) {
    return { x: r.x, y: r.y, zoom: r.zoom };
  }
  return undefined;
}

function sanitizeBBox(raw: unknown): BBox | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.minX === 'number' &&
    Number.isFinite(r.minX) &&
    typeof r.minY === 'number' &&
    Number.isFinite(r.minY) &&
    typeof r.maxX === 'number' &&
    Number.isFinite(r.maxX) &&
    typeof r.maxY === 'number' &&
    Number.isFinite(r.maxY)
  ) {
    return { minX: r.minX, minY: r.minY, maxX: r.maxX, maxY: r.maxY };
  }
  return null;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body too large.');
    this.name = 'PayloadTooLargeError';
  }
}

function readRequestBody(req: http.IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let exceeded = false;
    let settled = false;
    const hardCap = Math.max(HARD_DRAIN_CAP_BYTES, maxBytes * 2);

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        if (!exceeded) {
          exceeded = true;
          chunks.length = 0; // O(1) memory while draining remaining browser upload bytes
        }
        if (total > hardCap) {
          settled = true;
          req.resume();
          reject(new PayloadTooLargeError());
        }
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        if (exceeded) {
          reject(new PayloadTooLargeError());
        } else {
          resolve(Buffer.concat(chunks).toString('utf8'));
        }
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

interface SseClientEntry {
  res: http.ServerResponse;
  sessionId: string;
  clientId: string;
  keepAlive: ReturnType<typeof setInterval>;
}

/**
 * Loopback-only (`127.0.0.1`) Live Co-pilot Bridge server.
 * - True 256-bit random Bearer token + strict Host & Origin allowlist (incl. Tauri v2 `http://tauri.localhost`)
 * - Session-scoped SSE subscriptions (`?sessionId=default`) with monotonic `basedOnUiRevision` tracking
 * - Clean HTTP 413 on oversized bodies, 404 on unknown named sessions (no ghost eviction!), and 400 on malformed URLs
 */
export async function startLiveBridgeServer(options: LiveBridgeServerOptions): Promise<LiveBridgeHandle> {
  const token = options.token?.trim() || crypto.randomBytes(32).toString('hex');
  const serverEpoch = crypto.randomBytes(16).toString('hex');
  const sseClients = new Set<SseClientEntry>();
  const lastUiRevisionBySession = new Map<string, number>();
  // Nested per-session -> per-client revision ceilings, Pull/Push sync fences, and retired disconnected clients
  const lastUiRevisionBySessionClient = new Map<string, Map<string, number>>();
  const minSyncSeqBySessionClient = new Map<string, Map<string, number>>();
  const retiredClientsBySession = new Map<string, Set<string>>();
  const serverVersionBySession = new Map<string, number>();
  const lastContextSeqByClient = new Map<string, number>();
  const lastLayerContextSeqByClient = new Map<string, number>();
  const mutationBlockReasonsByClient = new Map<string, string>();
  const disconnectedSseClients = new Set<string>();
  interface OpenClientUiSnapshot {
    documentName?: string;
    currentLayer?: string;
    activeSpace?: string;
    selectedIds: string[];
    camera?: AgentUiContext['camera'];
    visibleBBox?: AgentUiContext['visibleBBox'];
    units?: string;
    updatedAt: string;
  }
  const openUiContextByClient = new Map<string, OpenClientUiSnapshot>();
  let latestUiContextOwnerClientId: string | null = null;
  let authoritativeDefaultDocMeta: { name: string; units: string; currentLayer: string } | null = null;
  let lastLayerSyncMeta: { clientIds: Set<string>; serverVersion: number; layerName: string } | null = null;

  const markDefaultSseClientDisconnected = (clientId: string) => {
    disconnectedSseClients.delete(clientId);
    if (disconnectedSseClients.size >= 1024) {
      const oldest = disconnectedSseClients.values().next().value;
      if (oldest !== undefined) disconnectedSseClients.delete(oldest);
    }
    disconnectedSseClients.add(clientId);
  };

  const hasDefaultSseClients = (): boolean => {
    const retiredDefault = retiredClientsBySession.get('default');
    for (const client of sseClients) {
      if (client.sessionId === 'default' && !retiredDefault?.has(client.clientId)) return true;
    }
    return false;
  };

  const hasLiveDefaultSseClient = (clientId: string): boolean => {
    const retiredDefault = retiredClientsBySession.get('default');
    if (retiredDefault?.has(clientId)) return false;
    for (const client of sseClients) {
      if (client.sessionId === 'default' && client.clientId === clientId) return true;
    }
    return false;
  };

  const upsertOpenClientUiContext = (clientId: string, snapshot: OpenClientUiSnapshot) => {
    openUiContextByClient.delete(clientId);
    if (openUiContextByClient.size >= 64) {
      const oldest = openUiContextByClient.keys().next().value;
      if (oldest !== undefined) openUiContextByClient.delete(oldest);
    }
    openUiContextByClient.set(clientId, snapshot);
  };

  const getLatestOpenPeerUiContext = (): { clientId: string; snapshot: OpenClientUiSnapshot } | null => {
    const retiredDefault = retiredClientsBySession.get('default');
    const requireLiveSse = hasDefaultSseClients();
    let latest: { clientId: string; snapshot: OpenClientUiSnapshot } | null = null;
    for (const [clientId, snapshot] of openUiContextByClient) {
      if (disconnectedSseClients.has(clientId) || retiredDefault?.has(clientId)) continue;
      if (requireLiveSse && !hasLiveDefaultSseClient(clientId)) continue;
      latest = { clientId, snapshot };
    }
    return latest;
  };

  const clearSharedUiContext = (connected: boolean, nowIso = new Date().toISOString()) => {
    latestUiContextOwnerClientId = null;
    latestUiContext = {
      connected,
      documentName: undefined,
      currentLayer:
        authoritativeDefaultDocMeta?.currentLayer ?? options.sessionMgr.getExistingSession('default')?.doc.currentLayer,
      activeSpace: 'model',
      selectedIds: [],
      camera: undefined,
      visibleBBox: null,
      units: undefined,
      mutationBlockReason: connected ? getEffectiveMutationBlockReason() : null,
      updatedAt: nowIso,
    };
  };

  const reconcileUiContextAfterClientLeft = (clientId: string, removedBlock: boolean) => {
    const defaultStillConnected = hasDefaultSseClients();
    if (!defaultStillConnected) {
      openUiContextByClient.clear();
      mutationBlockReasonsByClient.clear();
      clearSharedUiContext(false);
      return;
    }
    const peerFallback = getLatestOpenPeerUiContext();
    if (latestUiContextOwnerClientId === clientId) {
      if (peerFallback) {
        latestUiContextOwnerClientId = peerFallback.clientId;
        latestUiContext = {
          connected: true,
          ...peerFallback.snapshot,
          mutationBlockReason: getEffectiveMutationBlockReason(),
          updatedAt: new Date().toISOString(),
        };
      } else {
        clearSharedUiContext(true);
      }
    } else if (latestUiContextOwnerClientId !== null && !hasLiveDefaultSseClient(latestUiContextOwnerClientId) && !peerFallback) {
      clearSharedUiContext(true);
    } else if (removedBlock) {
      latestUiContext = {
        ...latestUiContext,
        connected: true,
        mutationBlockReason: getEffectiveMutationBlockReason(),
        updatedAt: new Date().toISOString(),
      };
    }
  };

  const syncOpenPeersWithAuthoritativeDoc = (doc: CadDocument, nowIso: string) => {
    authoritativeDefaultDocMeta = {
      name: doc.name,
      units: doc.settings.units,
      currentLayer: doc.currentLayer,
    };
    const validEntityIds = new Set(doc.entities.map((e) => e.id));
    for (const [cid, entry] of openUiContextByClient) {
      openUiContextByClient.set(cid, {
        ...entry,
        documentName: doc.name,
        units: doc.settings.units,
        currentLayer: doc.currentLayer,
        selectedIds: entry.selectedIds.filter((id) => validEntityIds.has(id)),
        updatedAt: nowIso,
      });
    }
  };

  const getEffectiveMutationBlockReason = (): string | null => {
    let active: string | null = null;
    for (const reason of mutationBlockReasonsByClient.values()) {
      active = reason;
    }
    return active;
  };

  const setClientMutationBlockReason = (clientKey: string, reason: string | null) => {
    if (reason) {
      mutationBlockReasonsByClient.delete(clientKey);
      if (mutationBlockReasonsByClient.size >= 1024) {
        const oldest = mutationBlockReasonsByClient.keys().next().value;
        if (oldest !== undefined) mutationBlockReasonsByClient.delete(oldest);
      }
      mutationBlockReasonsByClient.set(clientKey, reason);
    } else {
      mutationBlockReasonsByClient.delete(clientKey);
    }
  };

  const advanceBoundedClientSeq = (map: Map<string, number>, clientKey: string, seq: number): boolean => {
    const prev = map.get(clientKey) ?? -1;
    if (seq <= prev) return false;
    map.delete(clientKey);
    if (map.size >= 64) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(clientKey, seq);
    return true;
  };

  const advanceContextSeqForClient = (clientKey: string, seq: number): boolean =>
    advanceBoundedClientSeq(lastContextSeqByClient, clientKey, seq);

  const advanceLayerContextSeqForClient = (clientKey: string, seq: number): boolean =>
    advanceBoundedClientSeq(lastLayerContextSeqByClient, clientKey, seq);

  const retireClientForSession = (sessionId: string, clientId: string) => {
    if (!clientId || clientId === '__default__') return;
    let set = retiredClientsBySession.get(sessionId);
    if (!set) {
      if (retiredClientsBySession.size >= 64) {
        const oldestSession = retiredClientsBySession.keys().next().value;
        if (oldestSession !== undefined) retiredClientsBySession.delete(oldestSession);
      }
      set = new Set<string>();
      retiredClientsBySession.set(sessionId, set);
    }
    set.delete(clientId);
    if (set.size >= 64) {
      const oldestClient = set.values().next().value;
      if (oldestClient !== undefined) set.delete(oldestClient);
    }
    set.add(clientId);
    // Remove ONLY this retiring client's block entry, open-tab context & layer-sync metadata while keeping any other connected client's state intact!
    if (sessionId === 'default') {
      openUiContextByClient.delete(clientId);
      if (lastLayerSyncMeta && lastLayerSyncMeta.clientIds.delete(clientId) && lastLayerSyncMeta.clientIds.size === 0) {
        lastLayerSyncMeta = null;
      }
      const removedBlock = mutationBlockReasonsByClient.delete(clientId);
      reconcileUiContextAfterClientLeft(clientId, removedBlock);
    }
  };

  const validateUiContextFields = (raw: Record<string, unknown>, allowSyncLayerFlag: boolean): string | null => {
    for (const key of ['documentName', 'currentLayer', 'activeSpace', 'units'] as const) {
      if (raw[key] !== undefined && typeof raw[key] !== 'string') {
        return `${key} must be a string.`;
      }
    }
    if (allowSyncLayerFlag && raw.syncCurrentLayer !== undefined && typeof raw.syncCurrentLayer !== 'boolean') {
      return 'syncCurrentLayer must be a boolean.';
    }
    if (raw.selectedIds !== undefined) {
      if (!Array.isArray(raw.selectedIds) || !raw.selectedIds.every((item) => typeof item === 'string')) {
        return 'selectedIds must be an array of strings.';
      }
    }
    if (raw.mutationBlockReason !== undefined && raw.mutationBlockReason !== null && typeof raw.mutationBlockReason !== 'string') {
      return 'mutationBlockReason must be a string or null.';
    }
    if (raw.camera !== undefined && raw.camera !== null && (typeof raw.camera !== 'object' || Array.isArray(raw.camera))) {
      return 'camera must be an object or null.';
    }
    if (
      raw.visibleBBox !== undefined &&
      raw.visibleBBox !== null &&
      (typeof raw.visibleBBox !== 'object' || Array.isArray(raw.visibleBBox))
    ) {
      return 'visibleBBox must be an object or null.';
    }
    return null;
  };

  const setNestedSessionClientValue = (
    rootMap: Map<string, Map<string, number>>,
    sessionId: string,
    clientId: string,
    val: number,
  ) => {
    let inner = rootMap.get(sessionId);
    if (!inner) {
      if (rootMap.size >= 64) {
        const oldestSession = rootMap.keys().next().value;
        if (oldestSession !== undefined) rootMap.delete(oldestSession);
      }
      inner = new Map<string, number>();
      rootMap.set(sessionId, inner);
    }
    inner.delete(clientId);
    if (inner.size >= 64) {
      const oldestClient = inner.keys().next().value;
      if (oldestClient !== undefined) inner.delete(oldestClient);
    }
    inner.set(clientId, val);
  };
  let latestUiContext: AgentUiContext = {
    connected: false,
    selectedIds: [],
  };

  const applyCors = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const origin = req.headers.origin;
    if (isAllowedLocalOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin!);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
  };

  const isAuthorized = (req: http.IncomingMessage, urlObj: URL, allowQueryToken: boolean): boolean => {
    const auth = req.headers.authorization;
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
      return timingSafeTokenMatch(token, auth.slice(7).trim());
    }
    if (allowQueryToken) {
      const qTok = urlObj.searchParams.get('token');
      if (qTok) return timingSafeTokenMatch(token, qTok);
    }
    return false;
  };

  const sendJson = (
    res: http.ServerResponse,
    status: number,
    body: Record<string, unknown>,
    extraHeaders?: Record<string, string>,
  ) => {
    if (res.writableEnded) return;
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(payload, 'utf8')),
      'Cache-Control': 'no-store',
      ...extraHeaders,
    });
    res.end(payload);
  };

  const send413AndClose = (req: http.IncomingMessage, res: http.ServerResponse, message: string) => {
    // Let Node close the connection gracefully (`Connection: close` -> TCP FIN) while discarding any unread body!
    req.resume();
    res.once('finish', () => {
      const cleanupTimer = setTimeout(() => {
        if (req.socket && !req.socket.destroyed) req.socket.destroy();
      }, 2000);
      if (typeof (cleanupTimer as { unref?: () => void }).unref === 'function') {
        (cleanupTimer as { unref: () => void }).unref();
      }
    });
    sendJson(res, 413, { ok: false, error: message }, { Connection: 'close' });
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (!isAllowedLoopbackHostHeader(req.headers.host)) {
        sendJson(res, 403, { ok: false, error: 'Forbidden Host header.' });
        return;
      }

      const origin = req.headers.origin;
      if (origin && !isAllowedLocalOrigin(origin)) {
        sendJson(res, 403, { ok: false, error: 'Forbidden Origin header.' });
        return;
      }

      applyCors(req, res);
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const urlObj = safeParseRequestUrl(req.url);
      if (!urlObj) {
        sendJson(res, 400, { ok: false, error: 'Malformed request URL.' });
        return;
      }

      if (req.method === 'GET' && urlObj.pathname === '/health') {
        let activeClients = 0;
        for (const client of sseClients) {
          if (!retiredClientsBySession.get(client.sessionId)?.has(client.clientId)) activeClients++;
        }
        sendJson(res, 200, {
          ok: true,
          bridge: 'free2dcad-live-bridge',
          version: '3.0.0',
          clients: activeClients,
        });
        return;
      }

      if (req.method === 'GET' && urlObj.pathname === '/events') {
        if (!isAuthorized(req, urlObj, true)) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized bridge token.' });
          return;
        }
        const subscribedSession = normalizeSessionId(urlObj.searchParams.get('sessionId'));
        const eventClientId = normalizeClientId(urlObj.searchParams.get('clientSessionId'));
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write(
          `event: connected\ndata: ${JSON.stringify({
            ok: true,
            sessionId: subscribedSession,
            serverEpoch,
            serverVersion: serverVersionBySession.get(subscribedSession) ?? 0,
            timestamp: new Date().toISOString(),
          })}\n\n`,
        );

        const keepAlive = setInterval(() => {
          if (!res.writableEnded) res.write(': ping\n\n');
        }, 20000);
        if (typeof (keepAlive as { unref?: () => void }).unref === 'function') {
          (keepAlive as { unref: () => void }).unref();
        }

        const entry: SseClientEntry = {
          res,
          sessionId: subscribedSession,
          clientId: eventClientId,
          keepAlive,
        };
        sseClients.add(entry);
        if (subscribedSession === 'default') {
          disconnectedSseClients.delete(eventClientId);
          latestUiContext = { ...latestUiContext, connected: hasDefaultSseClients(), updatedAt: new Date().toISOString() };
        }

        req.on('close', () => {
          clearInterval(keepAlive);
          sseClients.delete(entry);
          if (entry.sessionId === 'default') {
            let clientStillSubscribed = false;
            for (const other of sseClients) {
              if (other.sessionId === 'default' && other.clientId === entry.clientId) {
                clientStillSubscribed = true;
                break;
              }
            }
            if (!clientStillSubscribed) {
              markDefaultSseClientDisconnected(entry.clientId);
              openUiContextByClient.delete(entry.clientId);
              if (
                lastLayerSyncMeta &&
                lastLayerSyncMeta.clientIds.delete(entry.clientId) &&
                lastLayerSyncMeta.clientIds.size === 0
              ) {
                lastLayerSyncMeta = null;
              }
              const removedBlock = mutationBlockReasonsByClient.delete(entry.clientId);
              reconcileUiContextAfterClientLeft(entry.clientId, removedBlock);
            } else if (!hasDefaultSseClients()) {
              openUiContextByClient.clear();
              mutationBlockReasonsByClient.clear();
              clearSharedUiContext(false);
            }
          }
        });
        return;
      }

      if (!isAuthorized(req, urlObj, false)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized bridge token.' });
        return;
      }

      if (req.method === 'GET' && urlObj.pathname === '/document') {
        const sessionId = normalizeSessionId(urlObj.searchParams.get('sessionId'));
        // Never create/evict named sessions on a read-only GET!
        const session = options.sessionMgr.getExistingSession(sessionId);
        if (!session) {
          sendJson(res, 404, { ok: false, error: `Session "${sessionId}" does not exist.` });
          return;
        }
        // Optional per-client syncSeq & contextSeq fences (validate ALL params BEFORE mutating any server state!)
        const rawFenceSeq = urlObj.searchParams.get('fenceSyncSeq');
        const rawFenceContextSeq = urlObj.searchParams.get('fenceContextSeq');
        const rawClientId = urlObj.searchParams.get('clientSessionId');
        const rawRetiredIds = urlObj.searchParams.get('retiredClientIds');
        let parsedFenceNum: number | null = null;
        let parsedFenceCtxNum: number | null = null;
        if (rawFenceSeq !== null) {
          if (!/^\d+$/.test(rawFenceSeq)) {
            sendJson(res, 400, { ok: false, error: 'fenceSyncSeq must be a non-negative safe integer.' });
            return;
          }
          const fenceNum = Number(rawFenceSeq);
          if (!Number.isSafeInteger(fenceNum) || fenceNum < 0) {
            sendJson(res, 400, { ok: false, error: 'fenceSyncSeq must be a non-negative safe integer.' });
            return;
          }
          parsedFenceNum = fenceNum;
        }
        if (rawFenceContextSeq !== null) {
          if (!/^\d+$/.test(rawFenceContextSeq)) {
            sendJson(res, 400, { ok: false, error: 'fenceContextSeq must be a non-negative safe integer.' });
            return;
          }
          const fenceCtxNum = Number(rawFenceContextSeq);
          if (!Number.isSafeInteger(fenceCtxNum) || fenceCtxNum < 0) {
            sendJson(res, 400, { ok: false, error: 'fenceContextSeq must be a non-negative safe integer.' });
            return;
          }
          parsedFenceCtxNum = fenceCtxNum;
        }
        const activeClientId = rawClientId && rawClientId.trim() ? normalizeClientId(rawClientId) : null;
        if (parsedFenceNum !== null && activeClientId) {
          const curFence = minSyncSeqBySessionClient.get(sessionId)?.get(activeClientId) ?? -1;
          if (parsedFenceNum > curFence) {
            setNestedSessionClientValue(minSyncSeqBySessionClient, sessionId, activeClientId, parsedFenceNum);
          }
        }
        if (sessionId === 'default' && parsedFenceCtxNum !== null && activeClientId) {
          advanceContextSeqForClient(activeClientId, parsedFenceCtxNum);
          advanceLayerContextSeqForClient(activeClientId, parsedFenceCtxNum);
        }
        if (rawRetiredIds !== null && rawRetiredIds.trim()) {
          for (const part of rawRetiredIds.split(',').slice(0, 16)) {
            const trimmed = part.trim();
            if (!trimmed) continue;
            const retiredId = normalizeClientId(trimmed);
            if (retiredId !== activeClientId) {
              retireClientForSession(sessionId, retiredId);
            }
          }
        }
        sendJson(res, 200, {
          ok: true,
          sessionId,
          serverEpoch,
          serverVersion: serverVersionBySession.get(sessionId) ?? 0,
          basedOnUiRevision: lastUiRevisionBySession.get(sessionId) ?? null,
          projectJson: serializeProject(session.doc, true),
        });
        return;
      }

      if (req.method === 'POST' && urlObj.pathname === '/sync-from-ui') {
        try {
          const raw = await readRequestBody(req, MAX_BODY_BYTES);
          const parsedRaw: unknown = JSON.parse(raw);
          if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
            sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object.' });
            return;
          }
          const parsed = parsedRaw as {
            sessionId?: unknown;
            clientSessionId?: unknown;
            syncSeq?: unknown;
            contextSeq?: unknown;
            uiRevision?: unknown;
            expectedServerEpoch?: unknown;
            expectedServerVersion?: unknown;
            force?: unknown;
            projectJson?: unknown;
            uiContext?: Partial<AgentUiContext>;
          };
          if (parsed.sessionId !== undefined && typeof parsed.sessionId !== 'string') {
            sendJson(res, 400, { ok: false, error: 'sessionId must be a string.' });
            return;
          }
          if (parsed.clientSessionId !== undefined && typeof parsed.clientSessionId !== 'string') {
            sendJson(res, 400, { ok: false, error: 'clientSessionId must be a string.' });
            return;
          }
          if (parsed.projectJson !== undefined && typeof parsed.projectJson !== 'string') {
            sendJson(res, 400, { ok: false, error: 'projectJson must be a string.' });
            return;
          }
          if (parsed.force !== undefined && typeof parsed.force !== 'boolean') {
            sendJson(res, 400, { ok: false, error: 'force must be a boolean.' });
            return;
          }
          const sessionId = normalizeSessionId(parsed.sessionId);
          const clientId = normalizeClientId(parsed.clientSessionId);
          // Never create/evict unknown named sessions via `/sync-from-ui` (only existing sessions or `default`)!
          if (sessionId !== 'default' && !options.sessionMgr.getExistingSession(sessionId)) {
            sendJson(res, 404, { ok: false, error: `Session "${sessionId}" does not exist.` });
            return;
          }
          const curServerVersion = serverVersionBySession.get(sessionId) ?? 0;
          const prevUiRevForClient = lastUiRevisionBySessionClient.get(sessionId)?.get(clientId);
          const minSyncSeqForClient = minSyncSeqBySessionClient.get(sessionId)?.get(clientId);
          const force = parsed.force === true;

          // Validate precondition field types strictly (reject null, strings, floats, unsafe integers, and negatives!)
          if (
            parsed.uiRevision !== undefined &&
            (typeof parsed.uiRevision !== 'number' || !Number.isSafeInteger(parsed.uiRevision) || parsed.uiRevision < 0)
          ) {
            sendJson(res, 400, { ok: false, error: 'uiRevision must be a non-negative safe integer.' });
            return;
          }
          if (
            parsed.syncSeq !== undefined &&
            (typeof parsed.syncSeq !== 'number' || !Number.isSafeInteger(parsed.syncSeq) || parsed.syncSeq < 0)
          ) {
            sendJson(res, 400, { ok: false, error: 'syncSeq must be a non-negative safe integer.' });
            return;
          }
          if (
            parsed.contextSeq !== undefined &&
            (typeof parsed.contextSeq !== 'number' || !Number.isSafeInteger(parsed.contextSeq) || parsed.contextSeq < 0)
          ) {
            sendJson(res, 400, { ok: false, error: 'contextSeq must be a non-negative safe integer.' });
            return;
          }
          if (
            parsed.expectedServerVersion !== undefined &&
            parsed.expectedServerVersion !== null &&
            (typeof parsed.expectedServerVersion !== 'number' || !Number.isSafeInteger(parsed.expectedServerVersion))
          ) {
            sendJson(res, 400, { ok: false, error: 'expectedServerVersion must be an integer.' });
            return;
          }
          if (
            parsed.expectedServerEpoch !== undefined &&
            parsed.expectedServerEpoch !== null &&
            typeof parsed.expectedServerEpoch !== 'string'
          ) {
            sendJson(res, 400, { ok: false, error: 'expectedServerEpoch must be a string.' });
            return;
          }
          if (parsed.uiContext !== undefined && parsed.uiContext !== null) {
            if (typeof parsed.uiContext !== 'object' || Array.isArray(parsed.uiContext)) {
              sendJson(res, 400, { ok: false, error: 'uiContext must be an object.' });
              return;
            }
            const uiCtxErr = validateUiContextFields(parsed.uiContext as Record<string, unknown>, false);
            if (uiCtxErr) {
              sendJson(res, 400, { ok: false, error: uiCtxErr });
              return;
            }
          }

          // Always reject uploads from explicitly retired/disconnected clients, epoch-mismatched uploads,
          // version-mismatched uploads when expectedServerVersion is supplied, AND stale/replayed syncSeq uploads (even if force=true!)
          if (retiredClientsBySession.get(sessionId)?.has(clientId)) {
            sendJson(res, 409, {
              ok: false,
              conflict: true,
              error: 'Stale sync from a disconnected client session rejected.',
              serverEpoch,
              serverVersion: curServerVersion,
            });
            return;
          }
          if (
            typeof parsed.expectedServerEpoch === 'string' &&
            parsed.expectedServerEpoch.trim() &&
            parsed.expectedServerEpoch.trim() !== serverEpoch
          ) {
            sendJson(res, 409, {
              ok: false,
              conflict: true,
              error: 'Bridge server restarted (epoch mismatch).',
              serverEpoch,
              serverVersion: curServerVersion,
            });
            return;
          }
          if (
            typeof parsed.expectedServerVersion === 'number' &&
            parsed.expectedServerVersion !== curServerVersion
          ) {
            sendJson(res, 409, {
              ok: false,
              conflict: true,
              error: 'MCP server document changed while UI sync was in flight.',
              serverEpoch,
              serverVersion: curServerVersion,
            });
            return;
          }
          if (
            typeof parsed.syncSeq === 'number' &&
            minSyncSeqForClient !== undefined &&
            parsed.syncSeq < minSyncSeqForClient
          ) {
            sendJson(res, 409, {
              ok: false,
              conflict: true,
              error: 'Stale sync superseded by a newer Pull or Push.',
              serverEpoch,
              serverVersion: curServerVersion,
            });
            return;
          }

          // Optimistic concurrency check: NEVER let a delayed/in-flight automatic UI push overwrite an acknowledged MCP edit!
          if (!force) {
            const hasProjectJson = typeof parsed.projectJson === 'string' && parsed.projectJson.trim().length > 0;
            if (
              (hasProjectJson || parsed.uiRevision !== undefined) &&
              curServerVersion > 0 &&
              (parsed.expectedServerVersion === undefined || parsed.expectedServerVersion === null)
            ) {
              sendJson(res, 409, {
                ok: false,
                conflict: true,
                error: 'expectedServerVersion is required when syncing to an active session unless force=true.',
                serverEpoch,
                serverVersion: curServerVersion,
              });
              return;
            }
            if (
              typeof parsed.uiRevision === 'number' &&
              prevUiRevForClient !== undefined &&
              parsed.uiRevision < prevUiRevForClient
            ) {
              sendJson(res, 409, {
                ok: false,
                conflict: true,
                error: 'Stale non-monotonic uiRevision rejected.',
                serverEpoch,
                serverVersion: curServerVersion,
              });
              return;
            }
          }

          const prevContextSeq = lastContextSeqByClient.get(clientId) ?? -1;
          const contextIsFresh = typeof parsed.contextSeq === 'number' ? parsed.contextSeq > prevContextSeq : true;
          const prevLayerContextSeq = lastLayerContextSeqByClient.get(clientId) ?? -1;
          const layerContextIsFresh =
            typeof parsed.contextSeq === 'number' ? parsed.contextSeq > prevLayerContextSeq : true;

          let nextServerVersion = curServerVersion;
          let effectiveDocLayer: string | undefined;
          let syncedDocForDefault: CadDocument | null = null;
          const syncNowIso = new Date().toISOString();
          if (typeof parsed.projectJson === 'string' && parsed.projectJson.trim()) {
            const doc = deserializeProject(parsed.projectJson);
            if (sessionId === 'default') {
              const otherClientSyncedLayerAtSameVersion =
                !force &&
                lastLayerSyncMeta !== null &&
                lastLayerSyncMeta.serverVersion === curServerVersion &&
                Array.from(lastLayerSyncMeta.clientIds).some((id) => id !== clientId);
              if (!layerContextIsFresh) {
                // Preserve a newer active layer ONLY when a newer `/ui-context` from this client actually synced a layer!
                const existingSession = options.sessionMgr.getExistingSession(sessionId);
                const existingLayer = existingSession?.doc.currentLayer;
                if (existingLayer && doc.layers.some((l) => l.name === existingLayer)) {
                  doc.currentLayer = existingLayer;
                }
              } else if (otherClientSyncedLayerAtSameVersion) {
                // Preserve another client's acknowledged `/ui-context` layer change made at this exact serverVersion!
                const peerLayer = lastLayerSyncMeta!.layerName;
                if (doc.layers.some((l) => l.name === peerLayer)) {
                  doc.currentLayer = peerLayer;
                }
              }
              effectiveDocLayer = doc.currentLayer;
              syncedDocForDefault = doc;
            }
            options.sessionMgr.setSessionDocument(sessionId, doc, { recordUndo: true });
            nextServerVersion = curServerVersion + 1;
            serverVersionBySession.set(sessionId, nextServerVersion);
            if (sessionId === 'default') {
              lastLayerSyncMeta = null;
              syncOpenPeersWithAuthoritativeDoc(doc, syncNowIso);
            }
          }
          if (force) {
            // An explicit forced push resets prior client uiRevision ceilings ONLY for this exact session!
            lastUiRevisionBySessionClient.delete(sessionId);
          }
          if (typeof parsed.syncSeq === 'number') {
            // Advance per-client floor to syncSeq + 1 so duplicate/replayed copies of this exact syncSeq get 409!
            const curFence = minSyncSeqBySessionClient.get(sessionId)?.get(clientId) ?? -1;
            const nextMinSeq = parsed.syncSeq + 1;
            if (nextMinSeq > curFence) {
              setNestedSessionClientValue(minSyncSeqBySessionClient, sessionId, clientId, nextMinSeq);
            }
          }
          if (typeof parsed.contextSeq === 'number' && sessionId === 'default' && contextIsFresh) {
            advanceContextSeqForClient(clientId, parsed.contextSeq);
          }
          if (typeof parsed.contextSeq === 'number' && sessionId === 'default' && layerContextIsFresh) {
            advanceLayerContextSeqForClient(clientId, parsed.contextSeq);
          }
          if (typeof parsed.uiRevision === 'number') {
            lastUiRevisionBySession.set(sessionId, parsed.uiRevision);
            setNestedSessionClientValue(lastUiRevisionBySessionClient, sessionId, clientId, parsed.uiRevision);
          }
          const validSyncEntityIds =
            sessionId === 'default' && syncedDocForDefault
              ? new Set(syncedDocForDefault.entities.map((e) => e.id))
              : null;
          if (
            sessionId === 'default' &&
            contextIsFresh &&
            !disconnectedSseClients.has(clientId) &&
            parsed.uiContext &&
            typeof parsed.uiContext === 'object'
          ) {
            const syncUiCtx = parsed.uiContext;
            if (syncUiCtx.mutationBlockReason !== undefined) {
              const clientReason =
                typeof syncUiCtx.mutationBlockReason === 'string' && syncUiCtx.mutationBlockReason.trim()
                  ? syncUiCtx.mutationBlockReason.trim().slice(0, 300)
                  : null;
              setClientMutationBlockReason(clientId, clientReason);
            }
            const isSyncClosedTabClear = syncUiCtx.documentName === '';
            if (isSyncClosedTabClear) {
              if (syncUiCtx.mutationBlockReason === undefined) {
                setClientMutationBlockReason(clientId, null);
              }
              openUiContextByClient.delete(clientId);
              const openPeer = getLatestOpenPeerUiContext();
              if (openPeer) {
                if (latestUiContextOwnerClientId === clientId || latestUiContext.documentName === undefined) {
                  latestUiContextOwnerClientId = openPeer.clientId;
                  latestUiContext = {
                    connected: hasDefaultSseClients(),
                    ...openPeer.snapshot,
                    mutationBlockReason: getEffectiveMutationBlockReason(),
                    updatedAt: syncNowIso,
                  };
                } else {
                  latestUiContext = {
                    ...latestUiContext,
                    connected: hasDefaultSseClients(),
                    ...(syncedDocForDefault
                      ? {
                          documentName: syncedDocForDefault.name,
                          units: syncedDocForDefault.settings.units,
                          currentLayer: effectiveDocLayer,
                          selectedIds: openPeer.snapshot.selectedIds,
                        }
                      : {}),
                    mutationBlockReason: getEffectiveMutationBlockReason(),
                    updatedAt: syncNowIso,
                  };
                }
              } else {
                clearSharedUiContext(hasDefaultSseClients(), syncNowIso);
              }
            } else {
              const ownPrevSyncEntry = openUiContextByClient.get(clientId);
              const isOpenSyncPayload =
                typeof syncUiCtx.documentName === 'string' && syncUiCtx.documentName.length > 0;
              const openPeer = !isOpenSyncPayload && !ownPrevSyncEntry ? getLatestOpenPeerUiContext() : null;
              if (openPeer && openPeer.clientId !== clientId) {
                // Non-open peer sent a partial `uiContext` omitting `documentName` on `/sync-from-ui`:
                // preserve the live open peer's drawing, selection, activeSpace, camera, and visibleBBox!
                latestUiContext = {
                  ...latestUiContext,
                  connected: hasDefaultSseClients(),
                  ...(syncedDocForDefault
                    ? {
                        documentName: syncedDocForDefault.name,
                        units: syncedDocForDefault.settings.units,
                        currentLayer: effectiveDocLayer,
                        selectedIds: openPeer.snapshot.selectedIds,
                      }
                    : {}),
                  mutationBlockReason: getEffectiveMutationBlockReason(),
                  updatedAt: syncNowIso,
                };
              } else {
                const ownsLatestSyncContext = !ownPrevSyncEntry && latestUiContextOwnerClientId === clientId;
                const defSyncSession = options.sessionMgr.getExistingSession('default');
                const hasAuthSyncDoc =
                  nextServerVersion > 0 && (authoritativeDefaultDocMeta !== null || defSyncSession !== undefined);
                const syncVersionMatched =
                  syncedDocForDefault !== null ||
                  (typeof parsed.expectedServerVersion === 'number' &&
                    parsed.expectedServerVersion === curServerVersion);
                const authSyncName = authoritativeDefaultDocMeta?.name ?? defSyncSession?.doc.name;
                const authSyncUnits = authoritativeDefaultDocMeta?.units ?? defSyncSession?.doc.settings.units;
                const authSyncLayer = authoritativeDefaultDocMeta?.currentLayer ?? defSyncSession?.doc.currentLayer;

                const nextSyncDocName = isOpenSyncPayload
                  ? !syncVersionMatched && hasAuthSyncDoc && authSyncName
                    ? authSyncName
                    : syncUiCtx.documentName
                  : ownPrevSyncEntry
                    ? syncedDocForDefault?.name ?? ownPrevSyncEntry.documentName
                    : ownsLatestSyncContext
                      ? latestUiContext.documentName
                      : undefined;
                const nextSyncLayer =
                  effectiveDocLayer ??
                  (typeof syncUiCtx.currentLayer === 'string'
                    ? authSyncLayer ?? syncUiCtx.currentLayer
                    : ownPrevSyncEntry
                      ? ownPrevSyncEntry.currentLayer ?? authSyncLayer
                      : ownsLatestSyncContext
                        ? latestUiContext.currentLayer ?? authSyncLayer
                        : authSyncLayer);
                const nextSyncSpace =
                  typeof syncUiCtx.activeSpace === 'string'
                    ? syncUiCtx.activeSpace
                    : ownPrevSyncEntry
                      ? ownPrevSyncEntry.activeSpace
                      : ownsLatestSyncContext
                        ? latestUiContext.activeSpace
                        : 'model';
                const rawSyncSelected = Array.isArray(syncUiCtx.selectedIds)
                  ? syncUiCtx.selectedIds.filter((s): s is string => typeof s === 'string').slice(0, 500)
                  : ownPrevSyncEntry
                    ? ownPrevSyncEntry.selectedIds
                    : ownsLatestSyncContext
                      ? latestUiContext.selectedIds
                      : [];
                const nextSyncSelected = validSyncEntityIds
                  ? rawSyncSelected.filter((id) => validSyncEntityIds.has(id))
                  : rawSyncSelected;
                const nextSyncCamera =
                  syncUiCtx.camera === null
                    ? undefined
                    : sanitizeCamera(syncUiCtx.camera) ??
                      (ownPrevSyncEntry
                        ? ownPrevSyncEntry.camera
                        : ownsLatestSyncContext
                          ? latestUiContext.camera
                          : undefined);
                const nextSyncBBox =
                  syncUiCtx.visibleBBox !== undefined
                    ? sanitizeBBox(syncUiCtx.visibleBBox)
                    : ownPrevSyncEntry
                      ? ownPrevSyncEntry.visibleBBox ?? null
                      : ownsLatestSyncContext
                        ? latestUiContext.visibleBBox ?? null
                        : null;
                const nextSyncUnits =
                  typeof syncUiCtx.units === 'string'
                    ? !syncVersionMatched && hasAuthSyncDoc && authSyncUnits
                      ? authSyncUnits
                      : syncUiCtx.units || undefined
                    : syncedDocForDefault && nextSyncDocName
                      ? syncedDocForDefault.settings.units
                      : ownPrevSyncEntry
                        ? ownPrevSyncEntry.units
                        : hasAuthSyncDoc && isOpenSyncPayload
                          ? authSyncUnits
                          : ownsLatestSyncContext
                            ? latestUiContext.units
                            : undefined;

                latestUiContext = {
                  connected: hasDefaultSseClients(),
                  documentName: nextSyncDocName,
                  currentLayer: nextSyncLayer,
                  activeSpace: nextSyncSpace,
                  selectedIds: nextSyncSelected,
                  camera: nextSyncCamera,
                  visibleBBox: nextSyncBBox,
                  units: nextSyncUnits,
                  mutationBlockReason: getEffectiveMutationBlockReason(),
                  updatedAt: syncNowIso,
                };
                if (isOpenSyncPayload || ownPrevSyncEntry) {
                  upsertOpenClientUiContext(clientId, {
                    documentName: nextSyncDocName,
                    currentLayer: nextSyncLayer,
                    activeSpace: nextSyncSpace,
                    selectedIds: nextSyncSelected,
                    camera: nextSyncCamera,
                    visibleBBox: nextSyncBBox,
                    units: nextSyncUnits,
                    updatedAt: syncNowIso,
                  });
                  latestUiContextOwnerClientId = clientId;
                } else {
                  latestUiContextOwnerClientId = clientId;
                }
              }
            }
          } else if (sessionId === 'default' && effectiveDocLayer) {
            latestUiContext = {
              ...latestUiContext,
              connected: hasDefaultSseClients(),
              ...(syncedDocForDefault && latestUiContext.documentName !== undefined
                ? { documentName: syncedDocForDefault.name, units: syncedDocForDefault.settings.units }
                : {}),
              ...(validSyncEntityIds
                ? { selectedIds: latestUiContext.selectedIds.filter((id) => validSyncEntityIds.has(id)) }
                : {}),
              currentLayer: effectiveDocLayer,
              updatedAt: syncNowIso,
            };
          }
          sendJson(res, 200, {
            ok: true,
            sessionId,
            serverEpoch,
            serverVersion: nextServerVersion,
            uiRevision: lastUiRevisionBySession.get(sessionId) ?? null,
          });
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            send413AndClose(req, res, 'Payload too large (max 16 MiB).');
            return;
          }
          sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      if (req.method === 'POST' && urlObj.pathname === '/retire-client') {
        try {
          const raw = await readRequestBody(req, 8 * 1024);
          const parsedRaw: unknown = JSON.parse(raw);
          if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
            sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object.' });
            return;
          }
          const parsed = parsedRaw as { sessionId?: unknown; clientSessionId?: unknown };
          if (parsed.sessionId !== undefined && typeof parsed.sessionId !== 'string') {
            sendJson(res, 400, { ok: false, error: 'sessionId must be a string.' });
            return;
          }
          if (typeof parsed.clientSessionId !== 'string' || !parsed.clientSessionId.trim()) {
            sendJson(res, 400, { ok: false, error: 'clientSessionId must be a non-empty string.' });
            return;
          }
          const sessionId = normalizeSessionId(parsed.sessionId);
          if (sessionId !== 'default' && !options.sessionMgr.getExistingSession(sessionId)) {
            sendJson(res, 404, { ok: false, error: `Session "${sessionId}" does not exist.` });
            return;
          }
          const clientId = normalizeClientId(parsed.clientSessionId);
          if (clientId === '__default__') {
            sendJson(res, 400, { ok: false, error: 'clientSessionId cannot be "__default__".' });
            return;
          }
          retireClientForSession(sessionId, clientId);
          sendJson(res, 200, { ok: true, sessionId, retiredClientId: clientId });
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            send413AndClose(req, res, 'Payload too large (max 8 KiB).');
            return;
          }
          sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      if (req.method === 'POST' && urlObj.pathname === '/ui-context') {
        try {
          const raw = await readRequestBody(req, 256 * 1024);
          const parsedRaw: unknown = JSON.parse(raw);
          if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
            sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object.' });
            return;
          }
          const parsed = parsedRaw as Partial<AgentUiContext> & {
            syncCurrentLayer?: boolean;
            expectedServerEpoch?: unknown;
            expectedServerVersion?: unknown;
            clientSessionId?: unknown;
            contextSeq?: unknown;
          };
          const defServerVersion = serverVersionBySession.get('default') ?? 0;

          if (parsed.clientSessionId !== undefined && typeof parsed.clientSessionId !== 'string') {
            sendJson(res, 400, { ok: false, error: 'clientSessionId must be a string.' });
            return;
          }
          if (
            parsed.expectedServerEpoch !== undefined &&
            parsed.expectedServerEpoch !== null &&
            typeof parsed.expectedServerEpoch !== 'string'
          ) {
            sendJson(res, 400, { ok: false, error: 'expectedServerEpoch must be a string.' });
            return;
          }
          if (
            parsed.expectedServerVersion !== undefined &&
            parsed.expectedServerVersion !== null &&
            (typeof parsed.expectedServerVersion !== 'number' || !Number.isSafeInteger(parsed.expectedServerVersion))
          ) {
            sendJson(res, 400, { ok: false, error: 'expectedServerVersion must be an integer.' });
            return;
          }
          if (
            parsed.contextSeq !== undefined &&
            (typeof parsed.contextSeq !== 'number' || !Number.isSafeInteger(parsed.contextSeq) || parsed.contextSeq < 0)
          ) {
            sendJson(res, 400, { ok: false, error: 'contextSeq must be a non-negative safe integer.' });
            return;
          }
          const ctxFieldErr = validateUiContextFields(parsedRaw as Record<string, unknown>, true);
          if (ctxFieldErr) {
            sendJson(res, 400, { ok: false, error: ctxFieldErr });
            return;
          }

          const clientKey = normalizeClientId(parsed.clientSessionId);
          // Reject stale UI context (including layer flips and mutationBlockReason!) from retired or SSE-disconnected clients or prior server epochs!
          if (retiredClientsBySession.get('default')?.has(clientKey) || disconnectedSseClients.has(clientKey)) {
            sendJson(res, 409, {
              ok: false,
              conflict: true,
              error: 'Stale UI context from a disconnected client session rejected.',
              serverEpoch,
              serverVersion: defServerVersion,
            });
            return;
          }
          if (
            typeof parsed.expectedServerEpoch === 'string' &&
            parsed.expectedServerEpoch.trim() &&
            parsed.expectedServerEpoch.trim() !== serverEpoch
          ) {
            sendJson(res, 409, {
              ok: false,
              conflict: true,
              error: 'Bridge server restarted (epoch mismatch).',
              serverEpoch,
              serverVersion: defServerVersion,
            });
            return;
          }

          // Reject out-of-order delayed `/ui-context` requests from the same UI client (including Pull/Push fences)!
          let contextOrderOk = true;
          if (typeof parsed.contextSeq === 'number') {
            contextOrderOk = advanceContextSeqForClient(clientKey, parsed.contextSeq);
          }

          if (!contextOrderOk) {
            sendJson(res, 200, { ok: true, layerSynced: false, staleOrder: true, serverVersion: defServerVersion });
            return;
          }

          const layerEpochOk =
            !parsed.expectedServerEpoch ||
            (typeof parsed.expectedServerEpoch === 'string' && parsed.expectedServerEpoch.trim() === serverEpoch);
          // Require an exact safe integer `expectedServerVersion` matching the current default session version for layer sync!
          const layerVersionOk =
            typeof parsed.expectedServerVersion === 'number' &&
            Number.isSafeInteger(parsed.expectedServerVersion) &&
            parsed.expectedServerVersion === defServerVersion;
          const isStaleVersionCtx =
            typeof parsed.expectedServerVersion === 'number' &&
            Number.isSafeInteger(parsed.expectedServerVersion) &&
            parsed.expectedServerVersion !== defServerVersion;
          const canApplyLayer = parsed.syncCurrentLayer === true && layerEpochOk && layerVersionOk;

          if (parsed.mutationBlockReason !== undefined) {
            const clientReason =
              typeof parsed.mutationBlockReason === 'string' && parsed.mutationBlockReason.trim()
                ? parsed.mutationBlockReason.trim().slice(0, 300)
                : null;
            setClientMutationBlockReason(clientKey, clientReason);
          }

          const defSession = options.sessionMgr.getExistingSession('default');
          const nowIso = new Date().toISOString();
          const isClosedTabClear = parsed.documentName === '';

          // Closed-tab clear: always clear THIS client's block (unless a new explicit reason was passed) and remove THIS client from open peers,
          // while preserving any OTHER live connected peer's open drawing context and viewport!
          if (isClosedTabClear) {
            if (parsed.mutationBlockReason === undefined) {
              setClientMutationBlockReason(clientKey, null);
            }
            openUiContextByClient.delete(clientKey);
            const openPeer = getLatestOpenPeerUiContext();
            if (openPeer) {
              if (latestUiContextOwnerClientId === clientKey || latestUiContext.documentName === undefined) {
                latestUiContextOwnerClientId = openPeer.clientId;
                latestUiContext = {
                  connected: hasDefaultSseClients(),
                  ...openPeer.snapshot,
                  mutationBlockReason: getEffectiveMutationBlockReason(),
                  updatedAt: nowIso,
                };
              } else {
                latestUiContext = {
                  ...latestUiContext,
                  connected: hasDefaultSseClients(),
                  mutationBlockReason: getEffectiveMutationBlockReason(),
                  updatedAt: nowIso,
                };
              }
            } else {
              clearSharedUiContext(hasDefaultSseClients(), nowIso);
            }
            sendJson(res, 200, { ok: true, layerSynced: false, serverVersion: defServerVersion });
            return;
          }

          // Mirror the bound tab's active layer selection ONLY if serverVersion/epoch still match (never revert an acknowledged MCP set_current_layer!)
          let layerSynced = false;
          let appliedLayerName: string | null = null;
          if (canApplyLayer && typeof parsed.currentLayer === 'string' && parsed.currentLayer.trim() && defSession) {
            const matched = defSession.doc.layers.find(
              (l) => l.name.toLowerCase() === parsed.currentLayer!.trim().toLowerCase(),
            );
            if (matched) {
              if (defSession.doc.currentLayer !== matched.name) {
                defSession.doc = { ...defSession.doc, currentLayer: matched.name };
                lastLayerSyncMeta = {
                  clientIds: new Set([clientKey]),
                  serverVersion: defServerVersion,
                  layerName: matched.name,
                };
              } else if (
                lastLayerSyncMeta &&
                lastLayerSyncMeta.serverVersion === defServerVersion &&
                lastLayerSyncMeta.layerName === matched.name
              ) {
                lastLayerSyncMeta.clientIds.add(clientKey);
              }
              if (authoritativeDefaultDocMeta) {
                authoritativeDefaultDocMeta = { ...authoritativeDefaultDocMeta, currentLayer: matched.name };
              }
              for (const [cid, entry] of openUiContextByClient) {
                openUiContextByClient.set(cid, { ...entry, currentLayer: matched.name, updatedAt: nowIso });
              }
              appliedLayerName = matched.name;
              layerSynced = true;
              if (typeof parsed.contextSeq === 'number') {
                advanceLayerContextSeqForClient(clientKey, parsed.contextSeq);
              }
            }
          }

          const hasAuthoritativeServerDoc =
            defServerVersion > 0 && (authoritativeDefaultDocMeta !== null || defSession !== undefined);
          const authoritativeName = authoritativeDefaultDocMeta?.name ?? defSession?.doc.name;
          const authoritativeUnits = authoritativeDefaultDocMeta?.units ?? defSession?.doc.settings.units;
          const authoritativeLayer = authoritativeDefaultDocMeta?.currentLayer ?? defSession?.doc.currentLayer;
          const ownPrevEntry = openUiContextByClient.get(clientKey);
          const isOpenTabPayload = typeof parsed.documentName === 'string' && parsed.documentName.length > 0;

          // Non-open / closed-tab peer sending a partial update (omitting `documentName`) while another live peer has an open tab:
          // preserve the open peer's drawing, selection, activeSpace, camera, and visibleBBox!
          if (!isOpenTabPayload && !ownPrevEntry) {
            const openPeer = getLatestOpenPeerUiContext();
            if (openPeer && openPeer.clientId !== clientKey) {
              latestUiContext = {
                ...latestUiContext,
                connected: hasDefaultSseClients(),
                ...(appliedLayerName ? { currentLayer: appliedLayerName } : {}),
                mutationBlockReason: getEffectiveMutationBlockReason(),
                updatedAt: nowIso,
              };
              sendJson(res, 200, { ok: true, layerSynced, serverVersion: defServerVersion });
              return;
            }
          }

          // Only reuse fields from latestUiContext when THIS SAME client already owns it (never inherit a disconnected or peer client's state!).
          const ownsLatestContext = !ownPrevEntry && latestUiContextOwnerClientId === clientKey;
          const ownPrunedSelectedIds = ownPrevEntry
            ? ownPrevEntry.selectedIds
            : ownsLatestContext
              ? latestUiContext.selectedIds
              : [];
          const parsedSelectedIds = Array.isArray(parsed.selectedIds)
            ? parsed.selectedIds.filter((s): s is string => typeof s === 'string').slice(0, 500)
            : null;

          // Never let a stale-version OR unversioned/conflicting `/ui-context` revert MCP's authoritative documentName, units, or layer!
          const nextDocumentName = isStaleVersionCtx
            ? ownPrevEntry?.documentName ??
              (isOpenTabPayload
                ? authoritativeName ?? parsed.documentName
                : ownsLatestContext
                  ? latestUiContext.documentName
                  : undefined)
            : isOpenTabPayload
              ? !layerVersionOk && hasAuthoritativeServerDoc && authoritativeName
                ? authoritativeName
                : parsed.documentName
              : ownPrevEntry
                ? ownPrevEntry.documentName
                : ownsLatestContext
                  ? latestUiContext.documentName
                  : undefined;
          const nextUnits = isStaleVersionCtx
            ? ownPrevEntry?.units ??
              (typeof parsed.units === 'string'
                ? authoritativeUnits ?? (parsed.units || undefined)
                : hasAuthoritativeServerDoc && isOpenTabPayload
                  ? authoritativeUnits
                  : ownsLatestContext
                    ? latestUiContext.units
                    : undefined)
            : typeof parsed.units === 'string'
              ? !layerVersionOk && hasAuthoritativeServerDoc && authoritativeUnits
                ? authoritativeUnits
                : parsed.units || undefined
              : ownPrevEntry
                ? ownPrevEntry.units
                : hasAuthoritativeServerDoc && isOpenTabPayload
                  ? authoritativeUnits
                  : ownsLatestContext
                    ? latestUiContext.units
                    : undefined;
          const nextCurrentLayer =
            appliedLayerName ??
            (!parsed.syncCurrentLayer && !isStaleVersionCtx && typeof parsed.currentLayer === 'string'
              ? authoritativeLayer ?? parsed.currentLayer
              : ownPrevEntry
                ? ownPrevEntry.currentLayer ?? authoritativeLayer
                : ownsLatestContext
                  ? latestUiContext.currentLayer ?? authoritativeLayer
                  : authoritativeLayer);
          const nextActiveSpace =
            typeof parsed.activeSpace === 'string'
              ? parsed.activeSpace
              : ownPrevEntry
                ? ownPrevEntry.activeSpace
                : ownsLatestContext
                  ? latestUiContext.activeSpace
                  : 'model';
          // On a stale-version request, retain ONLY THIS client's own already-pruned selection (never bleed another peer's global selection!).
          const nextSelectedIds = isStaleVersionCtx
            ? parsedSelectedIds !== null
              ? ownPrunedSelectedIds.filter((id) => parsedSelectedIds.includes(id))
              : ownPrunedSelectedIds
            : parsedSelectedIds !== null
              ? parsedSelectedIds
              : ownPrevEntry
                ? ownPrevEntry.selectedIds
                : ownsLatestContext
                  ? latestUiContext.selectedIds
                  : [];
          const nextCamera =
            parsed.camera === null
              ? undefined
              : sanitizeCamera(parsed.camera) ??
                (ownPrevEntry ? ownPrevEntry.camera : ownsLatestContext ? latestUiContext.camera : undefined);
          const nextVisibleBBox =
            parsed.visibleBBox !== undefined
              ? sanitizeBBox(parsed.visibleBBox)
              : ownPrevEntry
                ? ownPrevEntry.visibleBBox ?? null
                : ownsLatestContext
                  ? latestUiContext.visibleBBox ?? null
                  : null;

          latestUiContext = {
            connected: hasDefaultSseClients(),
            documentName: nextDocumentName,
            currentLayer: nextCurrentLayer,
            activeSpace: nextActiveSpace,
            selectedIds: nextSelectedIds,
            camera: nextCamera,
            visibleBBox: nextVisibleBBox,
            units: nextUnits,
            mutationBlockReason: getEffectiveMutationBlockReason(),
            updatedAt: nowIso,
          };

          if (isOpenTabPayload || ownPrevEntry) {
            upsertOpenClientUiContext(clientKey, {
              documentName: nextDocumentName,
              currentLayer: nextCurrentLayer,
              activeSpace: nextActiveSpace,
              selectedIds: nextSelectedIds,
              camera: nextCamera,
              visibleBBox: nextVisibleBBox,
              units: nextUnits,
              updatedAt: nowIso,
            });
            latestUiContextOwnerClientId = clientKey;
          } else {
            // Partial-only client with no open peers: record ownership so retiring/disconnecting it clears its fields cleanly!
            latestUiContextOwnerClientId = clientKey;
          }
          sendJson(res, 200, { ok: true, layerSynced, serverVersion: defServerVersion });
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            send413AndClose(req, res, 'Payload too large (max 256 KiB).');
            return;
          }
          sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found.' });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : 'Internal server error.' });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : options.port;
  const url = `http://127.0.0.1:${actualPort}`;

  return {
    port: actualPort,
    url,
    token,
    serverEpoch,
    getUiContext: () => ({
      ...latestUiContext,
      connected: hasDefaultSseClients(),
    }),
    broadcastDocumentUpdate(sessionId: string, doc: CadDocument, summary: string) {
      const targetSession = normalizeSessionId(sessionId);
      // Always bump serverVersion unconditionally on every MCP mutation (even if SSE is momentarily reconnecting!)
      const nextServerVersion = (serverVersionBySession.get(targetSession) ?? 0) + 1;
      serverVersionBySession.set(targetSession, nextServerVersion);
      if (targetSession === 'default') {
        lastLayerSyncMeta = null;
        const nowIso = new Date().toISOString();
        syncOpenPeersWithAuthoritativeDoc(doc, nowIso);
        const validEntityIds = new Set(doc.entities.map((e) => e.id));
        const prunedSelectedIds = latestUiContext.selectedIds.filter((id) => validEntityIds.has(id));
        latestUiContext = {
          ...latestUiContext,
          connected: hasDefaultSseClients(),
          // Only update documentName/units if a bound tab is currently open (never resurrect a closed drawing's metadata!)
          ...(latestUiContext.documentName !== undefined
            ? { documentName: doc.name, units: doc.settings.units }
            : {}),
          currentLayer: doc.currentLayer,
          selectedIds: prunedSelectedIds,
          updatedAt: nowIso,
        };
      }
      if (sseClients.size === 0) return;
      const basedOnUiRevision = lastUiRevisionBySession.get(targetSession) ?? null;
      const payload = JSON.stringify({
        type: 'doc_update',
        sessionId: targetSession,
        serverEpoch,
        serverVersion: nextServerVersion,
        basedOnUiRevision,
        summary,
        projectJson: serializeProject(doc, true),
        timestamp: new Date().toISOString(),
      });
      const frame = `event: doc_update\ndata: ${payload}\n\n`;
      for (const client of sseClients) {
        if (client.sessionId === targetSession && !client.res.writableEnded) {
          client.res.write(frame);
        }
      }
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of sseClients) {
          clearInterval(client.keepAlive);
          try {
            client.res.end();
          } catch {
            // ignore
          }
        }
        sseClients.clear();
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
      }),
  };
}
