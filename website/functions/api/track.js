// Cloudflare Pages Function: POST /api/track
// Consent-gated, first-party website analytics & opt-in in-app update statistics collector (Cloudflare Free Tier).
// Stores minimal anonymous event records in R2 (ANALYTICS_BUCKET / FEEDBACK_BUCKET under analytics/YYYY-MM-DD/HH/).
// Never stores IP addresses, raw User-Agent strings, city/GPS data, drawing data, or personal identifiers.

const MAX_BODY_BYTES = 2048;

const WEBSITE_EVENTS = new Set([
  'pageview',
  'cta_launch_app',
  'cta_download',
  'youtube_click',
  'lang_switch',
  'consent_accept',
]);

const APP_UPDATE_EVENTS = new Set([
  'app_update_started',
  'app_update_completed',
  'app_update_failed',
]);

const APP_USAGE_EVENTS = new Set([
  'app_active_ping',
]);

const APP_ALLOWED_EVENTS = new Set([
  ...APP_UPDATE_EVENTS,
  ...APP_USAGE_EVENTS,
]);

const ALLOWED_EVENTS = new Set([
  ...WEBSITE_EVENTS,
  ...APP_ALLOWED_EVENTS,
]);

const WEBSITE_ORIGINS = new Set([
  'https://desk2d.com',
  'https://www.desk2d.com',
]);

const APP_ONLY_ORIGINS = new Set([
  'https://app.desk2d.com',
  // Packaged Desk2D Tauri desktop app origins (Windows WebView2 & macOS/Linux WebKit)
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
]);

const ALLOWED_TRIGGERS = new Set(['manual', 'auto']);
const ALLOWED_RUNTIMES = new Set(['tauri', 'web', 'desktop-loopback', 'unknown']);
const ALLOWED_BUNDLE_KINDS = new Set([
  'nsis',
  'msi',
  'dmg',
  'appimage',
  'deb',
  'msix',
  'portable',
  'pwa',
  'unknown',
]);
const ALLOWED_OS = new Set(['windows', 'macos', 'linux', 'ios', 'android', 'chromeos', 'unknown']);
const ALLOWED_ARCH = new Set(['x64', 'arm64', 'unknown']);
const ALLOWED_ERROR_CODES = new Set([
  'offline',
  'busy',
  'unsaved-work',
  'other-instances',
  'other-sessions',
  'instance-probe-failed',
  'sw-not-ready',
  'download-failed',
  'install-failed',
  'check-failed',
  'generic',
]);

const STRICT_SEMVER_RE =
  /^[vV]?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function classifyOrigin(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return { origin: null, kind: 'none' };
  if (WEBSITE_ORIGINS.has(origin)) return { origin, kind: 'website' };
  if (APP_ONLY_ORIGINS.has(origin)) return { origin, kind: 'app' };
  if (env?.ALLOW_LOCAL_DEV === 'true' && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
    return { origin, kind: 'dev' };
  }
  return { origin: null, kind: 'disallowed' };
}

function headers(origin) {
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

function cleanPath(v) {
  const s = String(v || '/').trim();
  if (!s.startsWith('/')) return '/';
  return s.split('?')[0].split('#')[0].slice(0, 120) || '/';
}

function cleanLabel(v) {
  return String(v || '')
    .trim()
    .replace(/[^a-zA-Z0-9._:/ -]/g, '')
    .slice(0, 80);
}

function cleanReferrerHost(v) {
  const raw = String(v || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.hostname.toLowerCase().slice(0, 100);
  } catch {
    return '';
  }
}

function cleanSessionId(v) {
  const s = String(v || '').trim();
  return /^[a-f0-9]{8,32}$/i.test(s) ? s.toLowerCase() : '';
}

function cleanLang(v) {
  const s = String(v || '').trim().toLowerCase();
  return s === 'da' || s === 'en' ? s : '';
}

function cleanViewportBucket(w) {
  const n = Number(w);
  if (!Number.isFinite(n) || n <= 0) return 'unknown';
  if (n < 640) return 'mobile';
  if (n < 1024) return 'tablet';
  return 'desktop';
}

function cleanEnum(v, allowedSet, fallback = 'unknown') {
  const s = String(v || '').trim().toLowerCase();
  return allowedSet.has(s) ? s : fallback;
}

function cleanSemver(v) {
  if (typeof v !== 'string') return '';
  const trimmed = v.trim();
  if (!trimmed || trimmed.length > 64) return '';
  const m = STRICT_SEMVER_RE.exec(trimmed);
  if (!m) return '';
  return m[1].length <= 48 ? m[1] : '';
}

function cleanCountry(v) {
  const s = String(v || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(s) ? s : '';
}

function cleanRegion(v) {
  if (v === null || v === undefined) return '';
  const s = String(v)
    .trim()
    .replace(/[^A-Za-z0-9 _-]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 40);
  return s;
}

function cleanTimezone(v) {
  if (v === null || v === undefined) return '';
  const s = String(v).trim();
  if (!s || s.length > 64) return '';
  return /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(s) ? s : '';
}

export async function onRequestOptions({ request, env }) {
  const { origin, kind } = classifyOrigin(request, env);
  if (kind === 'disallowed' || !origin) return new Response(null, { status: 403, headers: headers(null) });
  return new Response(null, { status: 204, headers: headers(origin) });
}

export async function onRequestPost({ request, env }) {
  const { origin: validOrigin, kind: originKind } = classifyOrigin(request, env);
  if (originKind === 'disallowed') {
    return new Response(JSON.stringify({ ok: false, error: 'origin_not_allowed' }), {
      status: 403,
      headers: headers(null),
    });
  }

  const contentLength = Number(request.headers.get('Content-Length') || '0');
  if (contentLength > MAX_BODY_BYTES) {
    return new Response(JSON.stringify({ ok: false, error: 'payload_too_large' }), {
      status: 413,
      headers: headers(validOrigin),
    });
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'invalid_body' }), {
      status: 400,
      headers: headers(validOrigin),
    });
  }
  const rawBytes = new TextEncoder().encode(rawText).byteLength;
  if (rawBytes > MAX_BODY_BYTES) {
    return new Response(JSON.stringify({ ok: false, error: 'payload_too_large' }), {
      status: 413,
      headers: headers(validOrigin),
    });
  }

  let body;
  try {
    body = JSON.parse(rawText);
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'invalid_json' }), {
      status: 400,
      headers: headers(validOrigin),
    });
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return new Response(JSON.stringify({ ok: false, error: 'invalid_json' }), {
      status: 400,
      headers: headers(validOrigin),
    });
  }

  const event = String(body.event || '').trim();
  if (!ALLOWED_EVENTS.has(event)) {
    return new Response(JSON.stringify({ ok: false, error: 'unsupported_event' }), {
      status: 400,
      headers: headers(validOrigin),
    });
  }

  // Enforce strict origin boundary: packaged Tauri / app-only origins may ONLY emit app telemetry events.
  if (originKind === 'app' && !APP_ALLOWED_EVENTS.has(event)) {
    return new Response(JSON.stringify({ ok: false, error: 'origin_not_allowed' }), {
      status: 403,
      headers: headers(null),
    });
  }

  const now = new Date();
  const iso = now.toISOString();
  const day = iso.slice(0, 10);
  const hour = iso.slice(11, 13);
  const country = cleanCountry(request.cf?.country || request.headers.get('CF-IPCountry'));

  if (APP_USAGE_EVENTS.has(event)) {
    const newDay = body.newDay === true;
    const newWeek = body.newWeek === true;
    const newMonth = body.newMonth === true;
    if (!newDay && !newWeek && !newMonth) {
      return new Response(JSON.stringify({ ok: false, error: 'invalid_usage_ping' }), {
        status: 400,
        headers: headers(validOrigin),
      });
    }
  }

  const isAppUsageEvent = APP_USAGE_EVENTS.has(event);
  const record = isAppUsageEvent
    ? {
        ts: iso,
        event,
        newDay: body.newDay === true,
        newWeek: body.newWeek === true,
        newMonth: body.newMonth === true,
        runtime: cleanEnum(body.runtime, ALLOWED_RUNTIMES, 'unknown'),
        bundleKind: cleanEnum(body.bundleKind, ALLOWED_BUNDLE_KINDS, 'unknown'),
        os: cleanEnum(body.os, ALLOWED_OS, 'unknown'),
        arch: cleanEnum(body.arch, ALLOWED_ARCH, 'unknown'),
        version: cleanSemver(body.version),
        lang: cleanLang(body.lang),
        country,
      }
    : APP_UPDATE_EVENTS.has(event)
      ? {
          ts: iso,
          event,
          trigger: cleanEnum(body.trigger, ALLOWED_TRIGGERS, 'unknown'),
          runtime: cleanEnum(body.runtime, ALLOWED_RUNTIMES, 'unknown'),
          bundleKind: cleanEnum(body.bundleKind, ALLOWED_BUNDLE_KINDS, 'unknown'),
          os: cleanEnum(body.os, ALLOWED_OS, 'unknown'),
          arch: cleanEnum(body.arch, ALLOWED_ARCH, 'unknown'),
          fromVersion: cleanSemver(body.fromVersion),
          toVersion: cleanSemver(body.toVersion),
          lang: cleanLang(body.lang),
          vp: cleanViewportBucket(body.vw),
          country,
          region: cleanRegion(request.cf?.regionCode || request.cf?.region),
          timezone: cleanTimezone(request.cf?.timezone),
          ...(event === 'app_update_failed'
            ? { errorCode: cleanEnum(body.errorCode, ALLOWED_ERROR_CODES, 'generic') }
            : {}),
        }
      : {
          ts: iso,
          event,
          path: cleanPath(body.path),
          lang: cleanLang(body.lang),
          label: cleanLabel(body.label),
          refHost: cleanReferrerHost(body.referrer),
          sid: cleanSessionId(body.sid),
          vp: cleanViewportBucket(body.vw),
          country,
        };

  const bucket = env?.ANALYTICS_BUCKET || env?.FEEDBACK_BUCKET;
  if (bucket && typeof bucket.put === 'function') {
    const rand = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/[^a-z0-9-]/gi, '');
    const keyPrefix = isAppUsageEvent ? 'ping-' : '';
    const key = `analytics/${day}/${hour}/${keyPrefix}${Date.now()}-${rand.slice(0, 12)}.json`;
    try {
      await bucket.put(key, JSON.stringify(record), {
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
      });
    } catch {
      if (isAppUsageEvent) {
        // Return a retryable 503 so clients do not permanently consume day/week/month period markers
        return new Response(JSON.stringify({ ok: false, error: 'storage_write_failed' }), {
          status: 503,
          headers: headers(validOrigin),
        });
      }
      // Never block or break website UX if R2 write fails transiently
    }
  } else if (isAppUsageEvent) {
    return new Response(JSON.stringify({ ok: false, error: 'storage_unavailable' }), {
      status: 503,
      headers: headers(validOrigin),
    });
  }

  return new Response(JSON.stringify({ ok: true }), {
    status: 202,
    headers: headers(validOrigin),
  });
}

export async function onRequest() {
  return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), {
    status: 405,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Allow': 'POST, OPTIONS',
      'Cache-Control': 'no-store',
    },
  });
}
