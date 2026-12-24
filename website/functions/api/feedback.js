// Cloudflare Pages Function: POST /api/feedback
// Designed for 100% Cloudflare Free Tier (Pages Functions 100k req/day + optional R2 10 GB/mo free +
// optional GitHub Issues API + optional Webhook / Resend email). Zero cookies, zero tracking, zero npm deps.

const MAX_TOTAL_BYTES = 14 * 1024 * 1024; // 14 MiB total attachment limit
const MAX_MULTIPART_BODY_BYTES = MAX_TOTAL_BYTES + 256 * 1024; // 14 MiB attachments + 256 KiB multipart/fields overhead
const MAX_JSON_BODY_BYTES = 256 * 1024; // 256 KiB cap for JSON submissions
const MAX_DIAGNOSTICS_CHARS = 64_000;
const MAX_FILES = 5;
const MAX_DESC_CHARS = 10_000;
const MAX_TITLE_CHARS = 120;
const RATE_WINDOW_SEC = 600; // 10 minutes
const RATE_MAX_REQUESTS = 5;

const ALLOWED_EXTS = new Set([
  '.zip', '.f2d', '.dwg', '.dxf', '.dwt', '.svg', '.pdf',
  '.png', '.jpg', '.jpeg', '.webp', '.txt', '.json', '.log',
]);

const ALLOWED_CATEGORIES = new Set([
  'dwg-dxf-import',
  'export-pdf',
  'drawing-editing',
  'snap-selection',
  'performance',
  'ui-crash',
  'cad-command',
  'file-format',
  'cnc-laser-cam',
  'parametric-blocks',
  'ui-shortcuts',
  'other',
]);

const ALLOWED_SOURCES = new Set(['website', 'in-app', 'cli']);

const DEFAULT_ORIGINS = new Set([
  'https://desk2d.com',
  'https://www.desk2d.com',
  'https://app.desk2d.com',
  // Packaged Desk2D Tauri desktop app origins (Windows WebView2 & macOS/Linux WebKit)
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
]);

class PayloadTooLargeError extends Error {
  constructor(limitBytes) {
    super(`Payload exceeds the ${formatBytes(limitBytes)} limit.`);
    this.name = 'PayloadTooLargeError';
  }
}

// Per-isolate serialized rate-limit buckets (prevents concurrent burst races within an isolate,
// backed by Cloudflare caches.default when available)
const isolateRateWindows = new Map();
const isolateRateLocks = new Map();

function allowedOriginFor(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return null;
  if (DEFAULT_ORIGINS.has(origin)) return origin;
  const extra = String(env?.FEEDBACK_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (extra.includes(origin)) return origin;
  if (env?.ALLOW_LOCAL_DEV === 'true' && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
    return origin;
  }
  return null;
}

function responseHeaders(origin) {
  const h = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Vary': 'Origin',
  });
  if (origin) {
    h.set('Access-Control-Allow-Origin', origin);
    h.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    h.set('Access-Control-Allow-Headers', 'Content-Type');
    h.set('Access-Control-Max-Age', '86400');
  }
  return h;
}

function json(status, body, origin, extraHeaders = null) {
  const h = responseHeaders(origin);
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) h.set(k, String(v));
  }
  return new Response(JSON.stringify(body), { status, headers: h });
}

function sanitizeFilename(raw, fallback = 'attachment.bin') {
  const base = String(raw || '').split(/[\\/]/).pop() || fallback;
  const safe = base.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 96);
  return safe || fallback;
}

function fileExtension(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

function generateReportId() {
  const now = new Date();
  const ymd = now.toISOString().slice(0, 10).replace(/-/g, '');
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `D2D-${ymd}-${rand}`;
}

// Spam-limit keys are HMAC-SHA-256 of the UTC date and the client IP under a secret from the
// environment, so a stored key cannot be traced back to an address without that secret, and the
// key changes every day. Without a usable secret, nothing IP-derived is persisted (see checkRateLimit).
const RATE_SECRET_ENV = 'FEEDBACK_RATE_SECRET';
const RATE_SECRET_MIN_CHARS = 32;
const RATE_KEY_PREFIX = '_ratelimit/';
const hmacKeyCache = new Map();
let isolateOnlyRateSecret = null;

async function hmacHex(secret, text) {
  let key = hmacKeyCache.get(secret);
  if (!key) {
    key = crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    if (hmacKeyCache.size >= 4) hmacKeyCache.clear();
    hmacKeyCache.set(secret, key);
  }
  const sig = await crypto.subtle.sign('HMAC', await key, new TextEncoder().encode(text));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Keys to consume for one request: today's key, preceded by yesterday's while a window that started
 * before UTC midnight can still be open. A request is allowed only if every key allows it, so the
 * limit carries across midnight without ever storing anything that links the two days.
 */
async function rateKeysFor(secret, ip, now) {
  const day = utcDay(now);
  const keyFor = async (d) => (await hmacHex(secret, `desk2d-feedback-rl:v2:${d}:${ip}`)).slice(0, 32);
  const keys = [await keyFor(day)];
  const dayStart = Date.parse(`${day}T00:00:00.000Z`);
  if (now - dayStart < RATE_WINDOW_SEC * 1000) keys.unshift(await keyFor(utcDay(dayStart - 1)));
  return keys;
}

async function consumeAll(keys, consume) {
  for (const key of keys) {
    const result = await consume(key);
    if (!result.allowed) return result;
  }
  return { allowed: true };
}

function isolateSecret() {
  if (!isolateOnlyRateSecret) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    isolateOnlyRateSecret = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return isolateOnlyRateSecret;
}

/**
 * Deletes spam-limit records whose window has certainly ended: a record's window ends at most
 * RATE_WINDOW_SEC after its last write. Covers the old unsalted `_ratelimit/<sha256>.json` records too.
 */
async function sweepExpiredRateRecords(bucket, now) {
  if (typeof bucket.list !== 'function' || typeof bucket.delete !== 'function') return;
  try {
    const listed = await bucket.list({ prefix: RATE_KEY_PREFIX, limit: 1000 });
    const stale = [];
    for (const obj of listed?.objects || []) {
      const t = obj?.uploaded instanceof Date ? obj.uploaded.getTime() : Date.parse(obj?.uploaded);
      if (typeof obj?.key === 'string' && obj.key.startsWith(RATE_KEY_PREFIX) && Number.isFinite(t) && t + RATE_WINDOW_SEC * 1000 < now) {
        stale.push(obj.key);
      }
    }
    if (stale.length) await bucket.delete(stale);
  } catch {
    // Cleanup is best effort; the R2 lifecycle rule for `_ratelimit/` is the backstop.
  }
}

async function readRequestBodyBounded(request, maxBytes) {
  const declaredLen = Number(request.headers.get('Content-Length') || 0);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }
  if (!request.body || typeof request.body.getReader !== 'function') {
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new PayloadTooLargeError(maxBytes);
    return buf;
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel errors
        }
        throw new PayloadTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // already released/cancelled
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function getActiveRateLockCount() {
  return isolateRateLocks.size;
}

async function withIsolateKeyLock(keyHash, fn) {
  const prevLock = isolateRateLocks.get(keyHash) || Promise.resolve();
  let releaseLock = () => {};
  const nextLock = new Promise((resolve) => {
    releaseLock = resolve;
  });
  const lockTail = prevLock.then(() => nextLock);
  isolateRateLocks.set(keyHash, lockTail);
  await prevLock;
  try {
    return await fn();
  } finally {
    releaseLock();
    if (isolateRateLocks.get(keyHash) === lockTail) {
      isolateRateLocks.delete(keyHash);
    }
  }
}

function isRetryableR2ContentionError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  const code = Number(err?.code ?? err?.status ?? 0);
  return (
    code === 10058 ||
    code === 412 ||
    code === 429 ||
    msg.includes('10058') ||
    msg.includes('concurrent') ||
    msg.includes('precondition') ||
    msg.includes('reduce your concurrent request rate')
  );
}

/**
 * Strongly consistent cross-isolate rate limit using Cloudflare R2 conditional ETag CAS
 * (`onlyIf: { etagMatches }` / `{ etagDoesNotMatch: '*' }`). Serialized per isolate to minimize
 * same-key contention, catches R2 per-key write-limit exceptions (e.g. error 10058) with bounded
 * backoff retries, and degrades cleanly to a controlled 503 fallback instead of throwing 500.
 */
async function checkR2AtomicRateLimit(bucket, keyHash) {
  const rlKey = `${RATE_KEY_PREFIX}v2/${keyHash}.json`;
  const contentionDelaysMs = [350, 400, 450]; // spans > 1,000 ms to clear R2's 1-write/sec per-key limit
  let contentionRetries = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const now = Date.now();
      const existing = await bucket.get(rlKey);
      let count = 0;
      let expiresAt = now + RATE_WINDOW_SEC * 1000;
      if (existing) {
        const rawText = await existing.text();
        let data;
        try {
          data = JSON.parse(rawText);
        } catch {
          // Corrupt/unreadable quota record: fail closed instead of resetting the quota bucket
          return { allowed: false, unavailable: true, retryAfterSec: 2 };
        }
        if (
          !data ||
          typeof data !== 'object' ||
          !Number.isFinite(data.expiresAt) ||
          !Number.isInteger(data.count) ||
          data.count < 0
        ) {
          return { allowed: false, unavailable: true, retryAfterSec: 2 };
        }
        if (data.expiresAt > now) {
          count = data.count;
          expiresAt = data.expiresAt;
        }
      }
      if (count >= RATE_MAX_REQUESTS) {
        return { allowed: false };
      }
      const nextPayload = JSON.stringify({ count: count + 1, expiresAt });
      const putOpts = existing?.etag
        ? { onlyIf: { etagMatches: existing.etag }, httpMetadata: { contentType: 'application/json' } }
        : { onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'application/json' } };
      const written = await bucket.put(rlKey, nextPayload, putOpts);
      if (written !== null && written !== undefined) {
        return { allowed: true };
      }
      // Precondition failed (concurrent isolate won the CAS) -> re-read and retry
    } catch (err) {
      if (isRetryableR2ContentionError(err) && contentionRetries < contentionDelaysMs.length) {
        const delayMs = contentionDelaysMs[contentionRetries++];
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      return { allowed: false, unavailable: true, retryAfterSec: 2 };
    }
  }
  // Sustained CAS contention -> controlled retryable response (never an unhandled 500)
  return { allowed: false, unavailable: true, retryAfterSec: 2 };
}

async function consumeDurableObject(ns, keyHash) {
  try {
    const id = ns.idFromName(keyHash);
    const stub = ns.get(id);
    const resp = await stub.fetch('https://rate-limit.desk2d.invalid/consume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxRequests: RATE_MAX_REQUESTS, windowSec: RATE_WINDOW_SEC }),
    });
    if (resp.status === 429) return { allowed: false };
    if (!resp.ok) return { allowed: false, unavailable: true, retryAfterSec: 2 };
    const body = await resp.json();
    return { allowed: Boolean(body?.allowed) };
  } catch {
    return { allowed: false, unavailable: true, retryAfterSec: 2 };
  }
}

// Serialized per-isolate limiter (with leak-free lock cleanup), optionally shared through the edge cache.
function consumeInIsolate(keyHash, useEdgeCache) {
  return withIsolateKeyLock(keyHash, async () => {
    const now = Date.now();
    // Prune expired entries occasionally to keep isolate memory bounded
    if (isolateRateWindows.size > 2000) {
      for (const [k, v] of isolateRateWindows.entries()) {
        if (v.expiresAt <= now) isolateRateWindows.delete(k);
      }
    }
    const memEntry = isolateRateWindows.get(keyHash);
    let count = memEntry && memEntry.expiresAt > now ? memEntry.count : 0;

    const cache = useEdgeCache && typeof caches !== 'undefined' ? caches.default : null;
    const cacheReq = cache ? new Request(`https://rate-limit.desk2d.invalid/${keyHash}`) : null;
    if (cache && cacheReq) {
      try {
        const hit = await cache.match(cacheReq);
        if (hit) {
          const cachedCount = Number(await hit.text()) || 0;
          if (cachedCount > count) count = cachedCount;
        }
      } catch {
        // Ignore transient edge cache read error
      }
    }

    if (count >= RATE_MAX_REQUESTS) {
      return { allowed: false };
    }

    const updated = count + 1;
    isolateRateWindows.set(keyHash, {
      count: updated,
      expiresAt: memEntry && memEntry.expiresAt > now ? memEntry.expiresAt : now + RATE_WINDOW_SEC * 1000,
    });
    if (cache && cacheReq) {
      try {
        await cache.put(
          cacheReq,
          new Response(String(updated), {
            headers: { 'Cache-Control': `public, max-age=${RATE_WINDOW_SEC}` },
          }),
        );
      } catch {
        // Ignore transient edge cache write error
      }
    }
    return { allowed: true };
  });
}

async function checkRateLimit(request, env) {
  const requireAtomic = String(env?.FEEDBACK_REQUIRE_ATOMIC_RATE_LIMIT ?? '').toLowerCase() === 'true';
  // Trust only Cloudflare's edge-authenticated CF-Connecting-IP (never spoofable X-Forwarded-For)
  const ip = (request.headers.get('CF-Connecting-IP') || '').trim();
  if (!ip) {
    // In strict atomic quota mode, fail closed when no verified edge client identity is present
    return requireAtomic ? { allowed: false, unavailable: true } : { allowed: true };
  }
  const now = Date.now();
  const secret = String(env?.[RATE_SECRET_ENV] ?? '');

  // 0) No usable secret: never fall back to an unsalted, guessable key. Keep feedback open with a
  //    per-isolate limit under a random in-memory secret, write nothing IP-derived to R2, a Durable
  //    Object or the edge cache, and tell the operator. Strict atomic mode keeps failing closed.
  if (secret.length < RATE_SECRET_MIN_CHARS) {
    console.warn(
      `[feedback] ${RATE_SECRET_ENV} is missing or shorter than ${RATE_SECRET_MIN_CHARS} characters: ` +
        'the spam limit runs in memory per isolate only and stores nothing derived from IP addresses.',
    );
    if (requireAtomic) return { allowed: false, unavailable: true };
    const keys = await rateKeysFor(isolateSecret(), ip, now);
    return consumeAll(keys, (k) => consumeInIsolate(k, false));
  }
  const keys = await rateKeysFor(secret, ip, now);

  // 1) Primary strongly atomic cross-isolate quota on Cloudflare Pages: Durable Object binding
  if (
    env?.FEEDBACK_RATE_DO &&
    typeof env.FEEDBACK_RATE_DO.idFromName === 'function' &&
    typeof env.FEEDBACK_RATE_DO.get === 'function'
  ) {
    return consumeAll(keys, (k) => consumeDurableObject(env.FEEDBACK_RATE_DO, k));
  }

  // 2) Secondary strongly atomic cross-isolate quota on Cloudflare Pages: R2 conditional ETag CAS
  //    Serialized within the isolate to avoid hitting R2's 1-write/sec per-key limit from local concurrency.
  //    After an accepted request, records whose window has ended are deleted.
  if (
    env?.FEEDBACK_BUCKET &&
    typeof env.FEEDBACK_BUCKET.get === 'function' &&
    typeof env.FEEDBACK_BUCKET.put === 'function'
  ) {
    const bucket = env.FEEDBACK_BUCKET;
    const result = await consumeAll(keys, (k) => withIsolateKeyLock(k, () => checkR2AtomicRateLimit(bucket, k)));
    if (result.allowed) await sweepExpiredRateRecords(bucket, Date.now());
    return result;
  }

  // 3) Strict fail-closed mode when an operator requires atomic cross-isolate enforcement
  if (requireAtomic) {
    return { allowed: false, unavailable: true };
  }

  // 4) Fallback serialized per-isolate + edge-cache limiter
  return consumeAll(keys, (k) => consumeInIsolate(k, true));
}

function truncate(s, max) {
  const cleaned = String(s ?? '').trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

function normalizeCategory(raw) {
  const cleaned = truncate(raw || 'other', 48).toLowerCase();
  return ALLOWED_CATEGORIES.has(cleaned) ? cleaned : 'other';
}

function normalizeSource(raw) {
  const cleaned = truncate(raw || 'website', 32).toLowerCase();
  return ALLOWED_SOURCES.has(cleaned) ? cleaned : 'website';
}

function sanitizeMarkdownFences(raw) {
  return String(raw ?? '')
    .replace(/```/g, '`\u200b`\u200b`')
    .replace(/<\/details\s*>/gi, '<\u200b/details>');
}

/**
 * Scrub accidental local machine paths (including Windows subdirectories with spaces and
 * non-home Unix filesystem mounts) and private drawing filenames before any text is
 * mirrored into a public GitHub issue.
 */
function redactPublicTextPii(raw) {
  let text = String(raw ?? '');
  // Windows user profiles (allows spaces, balanced `(...)`, and company-name commas in usernames, subdirs, and CAD filenames)
  text = text.replace(
    /[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)(?:(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|\\/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=(?:\\\\|\\|\/))|[^\\/\s"'`<>|,;()[\]{}]+)(?:(?:\\\\|\\|\/)(?:(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|\\/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=(?:\\\\|\\|\/))|(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|\\/:,;()[\]{}]+))*/gi,
    '<USER_DIR>',
  );
  // Unix / macOS user home directories
  text = text.replace(
    /(^|[\s("'`:=,/])\/(?:Users|home)\/(?:(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=\/)|[^\\/\s"'`<>|,;()[\]{}]+)(?:\/(?:(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=\/)|(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|/:,;()[\]{}]+))*/g,
    '$1<USER_DIR>',
  );
  // Remaining Windows drive-letter local paths (must run BEFORE UNC so JSON-escaped `E:\\Dir\\...` is never split as UNC)
  text = text.replace(
    /(^|[\s("'`:=,/])([A-Za-z]:(?:\\\\|\\|\/)(?:(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|\\/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=(?:\\\\|\\|\/))|(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|\\/:,;()[\]{}]+)(?:(?:\\\\|\\|\/)(?:(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|\\/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=(?:\\\\|\\|\/))|(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|\\/:,;()[\]{}]+))*)/g,
    '$1<LOCAL_PATH>',
  );
  // Windows UNC shares (\\server\share\... or JSON-escaped \\\\server\\share\\..., allowing spaced/parenthesized/comma share names)
  text = text.replace(
    /(^|[\s("'`:=,/])(?:\\\\){1,2}[^\\/\s"'`<>|,;()[\]{}]+(?:\\\\|\\)(?:(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|\\/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=(?:\\\\|\\))|[^\\/\s"'`<>|,;()[\]{}]+)(?:(?:\\\\|\\)(?:(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|\\/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=(?:\\\\|\\))|(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|\\/:,;()[\]{}]+))*/g,
    '$1<UNC_SHARE>',
  );
  // Non-home Unix filesystem mount paths (e.g. /mnt/Client (2026)/Example Design, Inc/Floor Plan (Rev 2).dwg)
  text = text.replace(
    /(^|[\s("'`:=,])\/(?:mnt|media|Volumes|srv|opt|tmp|var|data|projects|private|run)\/(?:(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=\/)|(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|/:,;()[\]{}]+)(?:\/(?:(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=\/)|(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|/:,;()[\]{}]+))*/g,
    '$1<LOCAL_PATH>',
  );
  // Scrub quoted drawing/document filenames (including names containing spaces or parentheses)
  text = text.replace(
    /(["'`])([^"'`\r\n]{1,240}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg))\1/gi,
    '$1<DRAWING_FILE>$1',
  );
  // Scrub standalone unquoted drawing/document filenames (multi-word, interior prepositions/punctuation including
  // company-name commas like `Example Design, Inc. Floor Plan.dwg`, and multiple parenthesized tags; bounded token
  // lengths and disjoint leading delimiters keep runtime strictly linear on adversarial input)
  text = text.replace(
    /(^|[\s("'`:=,/\\[{])(?:(?:(?!(?:failed|error|corrupt|unable|crash|crashed|broken|open|opening|read|reading|load|loading|save|saving|import|importing|export|exporting|parse|parsing|in|at|on|to|of|for|from|with|when|while|the|a|an|file|path|check)\b)[^\s/\\"'`<>|:;,=()[\]{}]{1,128}(?:,[^\s/\\"'`<>|:;,=()[\]{}]{0,64})?|\([^()\r\n\t/\\]{1,80}\))(?:[ \t]+(?:[^\s/\\"'`<>|:;,=()[\]{}]{1,128}(?:,[^\s/\\"'`<>|:;,=()[\]{}]{0,64})?|\([^()\r\n\t/\\]{1,80}\))){0,8}(?:\([^()\r\n\t/\\]{1,80}\))?)\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b/gi,
    '$1<DRAWING_FILE>',
  );
  return text;
}

/**
 * Render untrusted user text inside a dynamically-sized tilde fenced text block so GitHub
 * Flavored Markdown NEVER turns autolinks, reference-style links/images, HTML tags, or
 * @mentions into active links, images, or notifications.
 */
function formatInertGithubCodeBlock(raw) {
  const cleaned = redactPublicTextPii(raw)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/@([A-Za-z0-9_-]+)/g, '@\u200b$1');
  let maxTildes = 3;
  for (const m of cleaned.matchAll(/~+/g)) {
    if (m[0].length > maxTildes) maxTildes = m[0].length;
  }
  const fence = '~'.repeat(maxTildes + 1);
  return `${fence}text\n${cleaned}\n${fence}`;
}

function sanitizePublicGithubTitle(raw) {
  return redactPublicTextPii(raw)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/@(everyone|here|[A-Za-z0-9_-]+)/gi, '@\u200b$1')
    .replace(/https?:\/\/\S+/gi, '<URL>')
    .replace(/\bwww\.\S+/gi, '<URL>')
    .trim();
}

function sanitizeWebhookText(raw) {
  return String(raw ?? '')
    .replace(/@(everyone|here|[A-Za-z0-9_-]+)/gi, '@\u200b$1')
    .replace(/<@/g, '<@\u200b');
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Public GitHub Issue body: NEVER publishes unreviewed diagnostics JSON, raw attachment filenames,
 * or private contact details. User free-text is either withheld pending moderation
 * (`publishFreeText: false`) or rendered strictly inert inside a dynamic tilde code block.
 */
function buildPublicGithubIssueMarkdown({
  id,
  kind,
  category,
  description,
  source,
  storedFilesCount,
  submittedFilesCount,
  hasPrivateStorage,
  hasDiagnostics,
  publishFreeText,
}) {
  const lines = [
    `**Report ID:** \`${id}\``,
    `**Type:** ${kind} · **Category:** \`${category}\` · **Source:** \`${source}\``,
    '',
    '### Description',
    publishFreeText
      ? formatInertGithubCodeBlock(description)
      : `> User description withheld from public issue pending maintainer triage (Report ID \`${id}\`).`,
    '',
  ];
  const fileCountForNote = hasPrivateStorage ? storedFilesCount : submittedFilesCount;
  if (fileCountForNote > 0 || hasDiagnostics) {
    const notes = [];
    if (fileCountForNote > 0) notes.push(`${fileCountForNote} attachment(s)`);
    if (hasDiagnostics) notes.push('technical diagnostics payload');
    if (hasPrivateStorage) {
      lines.push(
        `> Private artifacts archived under Report ID \`${id}\` (${notes.join(' + ')} — withheld from public issue).`,
        '',
      );
    } else {
      lines.push(
        `> Private artifacts (${notes.join(' + ')}) were withheld from this public issue (no private storage backend configured).`,
        '',
      );
    }
  }
  return lines.join('\n');
}

/** Private maintainer email body (Resend): includes sanitized diagnostics & private R2 keys. */
function buildPrivateReportMarkdown({ id, kind, category, description, contactEmail, source, diagnostics, storedFiles }) {
  const lines = [
    `**Report ID:** \`${id}\``,
    `**Type:** ${kind} · **Category:** \`${category}\` · **Source:** \`${source}\``,
    '',
    '### Description',
    sanitizeMarkdownFences(description),
    '',
  ];
  if (contactEmail) {
    lines.push(`**Contact requested:** \`${contactEmail}\` *(private maintainer email)*`, '');
  }
  if (storedFiles.length > 0) {
    lines.push('### Stored Attachments (Private R2)');
    for (const f of storedFiles) {
      lines.push(`- \`${f.name}\` (${formatBytes(f.size)}) → R2 key: \`${f.r2Key}\``);
    }
    lines.push('');
  }
  if (diagnostics) {
    lines.push('<details><summary>Technical Diagnostics (metadata only)</summary>', '', '```json');
    lines.push(sanitizeMarkdownFences(JSON.stringify(diagnostics, null, 2).slice(0, 12_000)));
    lines.push('```', '</details>');
  }
  return lines.join('\n');
}

export async function onRequestOptions({ request, env }) {
  const origin = allowedOriginFor(request, env);
  return new Response(null, { status: 204, headers: responseHeaders(origin) });
}

export async function onRequestPost({ request, env }) {
  const origin = allowedOriginFor(request, env);
  const reqOrigin = request.headers.get('Origin');
  if (reqOrigin && !origin) {
    return json(403, { ok: false, error: 'Origin not allowed.' }, null);
  }

  const rl = await checkRateLimit(request, env);
  if (!rl.allowed) {
    if (rl.unavailable) {
      return json(
        503,
        { ok: false, fallback: true, error: 'Rate limiter temporarily unavailable. Please try again shortly.' },
        origin,
        rl.retryAfterSec ? { 'Retry-After': rl.retryAfterSec } : null,
      );
    }
    return json(429, { ok: false, error: 'Too many submissions in a short time. Please try again in a few minutes.' }, origin);
  }

  // Parse multipart/form-data or application/json with strict streaming ingress byte caps
  const rawContentType = request.headers.get('Content-Type') || '';
  const contentType = rawContentType.toLowerCase();
  let kind = 'bug';
  let category = 'other';
  let rawTitle = '';
  let title = '';
  let description = '';
  let contactEmail = '';
  let source = 'website';
  let honeypot = '';
  let diagnosticsRaw = '';
  const uploads = [];

  try {
    if (contentType.includes('multipart/form-data')) {
      const rawBytes = await readRequestBodyBounded(request, MAX_MULTIPART_BODY_BYTES);
      const form = await new Response(rawBytes, {
        headers: { 'Content-Type': rawContentType },
      }).formData();
      kind = String(form.get('kind') || 'bug').trim().toLowerCase();
      category = normalizeCategory(form.get('category'));
      // Retain full raw title (bounded to 1024 chars) until AFTER public PII redaction so extensions are never chopped first
      rawTitle = String(form.get('title') || '').trim().slice(0, 1024);
      title = truncate(rawTitle, MAX_TITLE_CHARS);
      // Normalize CRLF -> LF so HTML multipart line-ending expansion agrees with JSON on the 10,000-char limit
      description = String(form.get('description') || '').replace(/\r\n/g, '\n').trim();
      contactEmail = truncate(form.get('contactEmail') || '', 160);
      source = normalizeSource(form.get('source'));
      honeypot = String(form.get('website') || '').trim();
      diagnosticsRaw = String(form.get('diagnostics') || '').trim().slice(0, MAX_DIAGNOSTICS_CHARS);

      for (const [, val] of form.entries()) {
        if (val && typeof val === 'object' && typeof val.arrayBuffer === 'function' && typeof val.size === 'number') {
          uploads.push(val);
        }
      }
    } else if (contentType.includes('application/json')) {
      const rawBytes = await readRequestBodyBounded(request, MAX_JSON_BODY_BYTES);
      const rawText = new TextDecoder().decode(rawBytes);
      const body = JSON.parse(rawText);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return json(400, { ok: false, error: 'Invalid JSON submission payload.' }, origin);
      }
      kind = String(body.kind || 'bug').trim().toLowerCase();
      category = normalizeCategory(body.category);
      rawTitle = String(body.title || '').trim().slice(0, 1024);
      title = truncate(rawTitle, MAX_TITLE_CHARS);
      description = String(body.description || '').replace(/\r\n/g, '\n').trim();
      contactEmail = truncate(body.contactEmail || '', 160);
      source = normalizeSource(body.source);
      honeypot = String(body.website || '').trim();
      diagnosticsRaw = body.diagnostics ? JSON.stringify(body.diagnostics).slice(0, MAX_DIAGNOSTICS_CHARS) : '';
    } else {
      return json(415, { ok: false, error: 'Expected multipart/form-data or application/json.' }, origin);
    }
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return json(413, { ok: false, error: err.message }, origin);
    }
    return json(400, { ok: false, error: 'Could not read submission payload.' }, origin);
  }

  // Silent honeypot drop for bots
  if (honeypot) {
    return json(200, { ok: true, id: 'D2D-ACCEPTED', delivered: [] }, origin);
  }

  if (kind !== 'bug' && kind !== 'feature') {
    return json(400, { ok: false, error: 'Invalid report type (must be "bug" or "feature").' }, origin);
  }
  if (!description) {
    return json(400, { ok: false, error: 'Please include a short description.' }, origin);
  }
  if (description.length > MAX_DESC_CHARS) {
    return json(
      400,
      {
        ok: false,
        error: `Description exceeds the ${MAX_DESC_CHARS}-character limit (${description.length} characters). Please shorten it or download the local ZIP bundle instead.`,
      },
      origin,
    );
  }
  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    return json(400, { ok: false, error: 'Contact email does not look valid.' }, origin);
  }

  if (uploads.length > MAX_FILES) {
    return json(400, { ok: false, error: `Maximum ${MAX_FILES} attached files allowed.` }, origin);
  }

  let totalBytes = 0;
  const validatedFiles = [];
  for (const file of uploads) {
    const safeName = sanitizeFilename(file.name, 'attachment.bin');
    const ext = fileExtension(safeName);
    if (!ALLOWED_EXTS.has(ext)) {
      return json(400, { ok: false, error: `File type "${ext || '(none)'}" is not accepted.` }, origin);
    }
    if (file.size <= 0) {
      return json(400, { ok: false, error: `Attached file "${safeName}" is empty (0 bytes) and cannot be uploaded.` }, origin);
    }
    totalBytes += file.size;
    if (totalBytes > MAX_TOTAL_BYTES) {
      return json(413, { ok: false, error: `Attachments exceed the ${formatBytes(MAX_TOTAL_BYTES)} upload limit.` }, origin);
    }
    validatedFiles.push({ file, safeName });
  }

  let diagnostics = null;
  if (diagnosticsRaw) {
    try {
      const parsed = JSON.parse(diagnosticsRaw);
      if (parsed && typeof parsed === 'object') diagnostics = parsed;
    } catch {
      diagnostics = { raw: truncate(diagnosticsRaw, 2000) };
    }
  }

  const finalTitle = title || truncate(description.split(/\r?\n/)[0] || `${kind} report`, 84);
  const id = generateReportId();
  const createdAt = new Date().toISOString();

  // Check configured Cloudflare Free Tier backends
  const hasR2 = Boolean(env?.FEEDBACK_BUCKET && typeof env.FEEDBACK_BUCKET.put === 'function');
  const hasGithub = Boolean(env?.GITHUB_TOKEN && env?.GITHUB_REPO);
  const hasWebhook = Boolean(env?.FEEDBACK_WEBHOOK_URL);
  const hasCloudflareMailer = Boolean(
    env?.FEEDBACK_TO_EMAIL &&
      ((env?.FEEDBACK_MAILER && typeof env.FEEDBACK_MAILER.fetch === 'function') ||
        (env?.SEND_EMAIL && typeof env.SEND_EMAIL.send === 'function')),
  );
  const hasResend = Boolean(env?.RESEND_API_KEY && env?.FEEDBACK_TO_EMAIL);

  if (!hasR2 && !hasGithub && !hasWebhook && !hasCloudflareMailer && !hasResend) {
    return json(
      503,
      {
        ok: false,
        fallback: true,
        error: 'Feedback storage is not yet configured on this server. Please download the ZIP bundle instead.',
      },
      origin,
    );
  }

  const delivered = [];
  let fullTextDelivered = false;
  const storedFiles = [];
  const prefix = `reports/${createdAt.slice(0, 10)}/${id}`;

  // 1) Cloudflare R2 (10 GB/mo free): stores report JSON + any attached files privately with safe download headers
  if (hasR2) {
    try {
      const r2Uploaded = [];
      for (let i = 0; i < validatedFiles.length; i++) {
        const { file, safeName } = validatedFiles[i];
        const r2Key = `${prefix}/${i + 1}-${safeName}`;
        await env.FEEDBACK_BUCKET.put(r2Key, await file.arrayBuffer(), {
          httpMetadata: {
            contentType: 'application/octet-stream',
            contentDisposition: `attachment; filename="${safeName}"`,
          },
          customMetadata: { reportId: id, kind, category, source },
        });
        r2Uploaded.push({ name: safeName, size: file.size, r2Key });
      }
      const manifest = {
        id,
        createdAt,
        kind,
        category,
        title: finalTitle,
        description,
        contactEmail: contactEmail || null,
        source,
        diagnostics,
        files: r2Uploaded,
      };
      await env.FEEDBACK_BUCKET.put(`${prefix}/report.json`, JSON.stringify(manifest, null, 2), {
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
      });
      storedFiles.push(...r2Uploaded);
      delivered.push('r2');
      fullTextDelivered = true;
    } catch {
      // Transient R2 transport/storage error — degrade cleanly to remaining configured backends
    }
  }

  // 2) Optional Private Maintainer Email — delivered BEFORE public GitHub issue so the public
  //    issue footer accurately reflects whether private archival actually succeeded.
  //    Supports native Cloudflare Email Sending (via `FEEDBACK_MAILER` Service Binding or `SEND_EMAIL`)
  //    with fallback to Resend (`RESEND_API_KEY`).
  if (hasCloudflareMailer || hasResend) {
    const emailBody = buildPrivateReportMarkdown({
      id,
      kind,
      category,
      description,
      contactEmail,
      source,
      diagnostics,
      storedFiles,
    });
    const emailFrom = env.FEEDBACK_FROM_EMAIL || 'Desk2D Feedback <feedback@desk2d.com>';
    const emailSubject = `[Desk2D ${kind === 'bug' ? 'Bug' : 'Feature'}] ${finalTitle} (${id})`;

    if (hasCloudflareMailer) {
      try {
        if (env?.FEEDBACK_MAILER && typeof env.FEEDBACK_MAILER.fetch === 'function') {
          const mailRes = await env.FEEDBACK_MAILER.fetch('https://feedback-mailer.internal/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              from: emailFrom,
              to: env.FEEDBACK_TO_EMAIL,
              ...(contactEmail ? { replyTo: contactEmail } : {}),
              subject: emailSubject,
              text: emailBody,
            }),
          });
          if (mailRes.ok) {
            delivered.push('email');
            fullTextDelivered = true;
          }
        } else if (env?.SEND_EMAIL && typeof env.SEND_EMAIL.send === 'function') {
          const addrMatch = /^(.+?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(emailFrom.trim());
          const fromField = addrMatch
            ? { name: addrMatch[1].replace(/^["']|["']$/g, '').trim(), email: addrMatch[2].trim() }
            : emailFrom.trim();
          await env.SEND_EMAIL.send({
            from: fromField,
            to: env.FEEDBACK_TO_EMAIL,
            ...(contactEmail ? { replyTo: contactEmail } : {}),
            subject: emailSubject,
            text: emailBody,
          });
          delivered.push('email');
          fullTextDelivered = true;
        }
      } catch {
        // Transient Cloudflare Email Sending error — degrade cleanly to remaining configured backends
      }
    }

    if (hasResend && !delivered.includes('email')) {
      try {
        const mailRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.RESEND_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: emailFrom,
            to: [env.FEEDBACK_TO_EMAIL],
            ...(contactEmail ? { reply_to: contactEmail } : {}),
            subject: emailSubject,
            text: emailBody,
          }),
        });
        if (mailRes.ok) {
          delivered.push('email');
          fullTextDelivered = true;
        }
      } catch {
        // Transient Resend network/transport error — degrade cleanly to remaining configured backends
      }
    }
  }

  // 3) GitHub Issues (free) — STRICTLY public-safe by default: never leaks contactEmail, unreviewed diagnostics,
  //    attachment filenames, or unmoderated user free-text unless GITHUB_PUBLISH_FREE_TEXT='true' is explicitly opted in.
  if (hasGithub) {
    try {
      const publishFreeText = String(env.GITHUB_PUBLISH_FREE_TEXT ?? 'false').toLowerCase() === 'true';
      const privateArchived = delivered.includes('r2') || delivered.includes('email');
      const issueBody = buildPublicGithubIssueMarkdown({
        id,
        kind,
        category,
        description,
        source,
        storedFilesCount: storedFiles.length,
        submittedFilesCount: validatedFiles.length,
        hasPrivateStorage: privateArchived,
        hasDiagnostics: Boolean(diagnostics),
        publishFreeText,
      });
      const issuePrefix = `[${kind === 'bug' ? 'Bug' : 'Feature'}]`;
      // Redact full untruncated title source BEFORE truncating to 84 chars so long spaced filenames
      // cannot lose their extension before PII scrubbing runs (also recovers full first line if an
      // older browser client pre-truncated or sentence-split `title` from the first line of `description`).
      const firstDescLine = description.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
      const titlePrefix = rawTitle.endsWith('…') ? rawTitle.slice(0, -1) : rawTitle;
      const titleIsPrefixOfDesc =
        titlePrefix.length > 0 &&
        firstDescLine.length > titlePrefix.length &&
        firstDescLine.startsWith(titlePrefix);
      const rawTitleSource = !rawTitle || titleIsPrefixOfDesc ? firstDescLine : rawTitle;
      const safePublicTitle = truncate(sanitizePublicGithubTitle(rawTitleSource), 84) || 'User feedback report';
      const issueTitle = publishFreeText
        ? `${issuePrefix} ${safePublicTitle}`
        : `${issuePrefix} Moderated feedback report (${id})`;
      const ghRes = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/issues`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.GITHUB_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Desk2D-Feedback-Worker/1.0',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: issueTitle,
          body: issueBody,
          labels: [kind === 'bug' ? 'bug' : 'enhancement', `area:${category}`],
        }),
      });
      if (ghRes.ok) {
        delivered.push('github');
        if (publishFreeText) fullTextDelivered = true;
      }
    } catch {
      // Transient GitHub API transport error — degrade cleanly to remaining configured backends
    }
  }

  // 4) Optional Webhook (Discord / Slack / ntfy / custom) — free; provider-level mention suppression + sanitized fields
  if (hasWebhook) {
    try {
      const safeTitle = sanitizeWebhookText(finalTitle);
      const summaryText = sanitizeWebhookText(
        `[Desk2D ${kind.toUpperCase()} ${id}] (${category}) ${safeTitle}\n${truncate(description, 500)}${storedFiles.length ? `\nAttachments: ${storedFiles.length} file(s)` : ''}`,
      );
      const whRes = await fetch(env.FEEDBACK_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: summaryText,
          text: summaryText,
          mrkdwn: false,
          allowed_mentions: { parse: [] },
          reportId: id,
          kind,
          category,
          title: safeTitle,
          attachments: storedFiles.length,
        }),
      });
      if (whRes.ok) {
        delivered.push('webhook');
        if (description.length <= 500) fullTextDelivered = true;
      }
    } catch {
      // Transient webhook transport error — degrade cleanly
    }
  }

  if (delivered.length === 0) {
    return json(
      502,
      { ok: false, fallback: true, error: 'Configured delivery backend did not accept the report. Please download the ZIP instead.' },
      origin,
    );
  }

  const attachmentsExpected = validatedFiles.length;
  const attachmentsLost = attachmentsExpected > 0 && storedFiles.length < attachmentsExpected;
  if (!fullTextDelivered) {
    const hasGithubStub = delivered.includes('github');
    const hasTruncatedWebhook = delivered.includes('webhook');
    const incompleteMsg =
      hasGithubStub && hasTruncatedWebhook
        ? 'Only a public reference stub and a truncated notification were sent — your full report text could not be archived privately. Please download the local ZIP bundle or copy the summary instead.'
        : hasGithubStub
          ? 'Only a public reference stub was logged — your full report text could not be archived privately. Please download the local ZIP bundle or copy the summary instead.'
          : hasTruncatedWebhook
            ? 'Only a truncated notification could be sent — your full report text was not archived. Please download the local ZIP bundle or copy the summary instead.'
            : 'Your full report text could not be archived. Please download the local ZIP bundle or copy the summary instead.';
    return json(
      502,
      {
        ok: false,
        id,
        delivered,
        textDelivered: false,
        fallback: true,
        ...(attachmentsExpected > 0
          ? { attachmentsStored: storedFiles.length, attachmentsExpected }
          : {}),
        error: incompleteMsg,
      },
      origin,
    );
  }

  return json(
    200,
    {
      ok: true,
      id,
      delivered,
      textDelivered: true,
      ...(attachmentsLost
        ? {
            partial: true,
            fallback: true,
            attachmentsStored: storedFiles.length,
            attachmentsExpected,
            warning:
              'Your report text was delivered, but attached file(s) could not be archived. Please keep or download the local ZIP bundle.',
          }
        : {}),
    },
    origin,
  );
}
