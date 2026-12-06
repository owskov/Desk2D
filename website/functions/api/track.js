// Cloudflare Pages Function: POST /api/track
// Consent-gated, first-party website analytics collector (Cloudflare Free Tier).
// Stores minimal anonymous event records in R2 (FEEDBACK_BUCKET under analytics/YYYY-MM-DD/).
// Never stores IP addresses, raw User-Agent strings, drawing data, or personal identifiers.

const MAX_BODY_BYTES = 2048;
const ALLOWED_EVENTS = new Set([
  'pageview',
  'cta_launch_app',
  'cta_download',
  'youtube_click',
  'lang_switch',
  'consent_accept',
]);

const ALLOWED_ORIGINS = new Set([
  'https://desk2d.com',
  'https://www.desk2d.com',
]);

function allowedOriginFor(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return null;
  if (ALLOWED_ORIGINS.has(origin)) return origin;
  if (env?.ALLOW_LOCAL_DEV === 'true' && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
    return origin;
  }
  return null;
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

export async function onRequestOptions({ request, env }) {
  const origin = allowedOriginFor(request, env);
  if (!origin) return new Response(null, { status: 403, headers: headers(null) });
  return new Response(null, { status: 204, headers: headers(origin) });
}

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get('Origin');
  const validOrigin = allowedOriginFor(request, env);
  if (origin && !validOrigin) {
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
  if (rawText.length > MAX_BODY_BYTES) {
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

  const event = String(body?.event || '').trim();
  if (!ALLOWED_EVENTS.has(event)) {
    return new Response(JSON.stringify({ ok: false, error: 'unsupported_event' }), {
      status: 400,
      headers: headers(validOrigin),
    });
  }

  const now = new Date();
  const iso = now.toISOString();
  const day = iso.slice(0, 10);
  const hour = iso.slice(11, 13);
  const country = String(request.cf?.country || request.headers.get('CF-IPCountry') || '').toUpperCase().slice(0, 4);

  const record = {
    ts: iso,
    event,
    path: cleanPath(body?.path),
    lang: cleanLang(body?.lang),
    label: cleanLabel(body?.label),
    refHost: cleanReferrerHost(body?.referrer),
    sid: cleanSessionId(body?.sid),
    vp: cleanViewportBucket(body?.vw),
    country: /^[A-Z]{2}$/.test(country) ? country : '',
  };

  const bucket = env?.ANALYTICS_BUCKET || env?.FEEDBACK_BUCKET;
  if (bucket && typeof bucket.put === 'function') {
    const rand = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/[^a-z0-9-]/gi, '');
    const key = `analytics/${day}/${hour}/${Date.now()}-${rand.slice(0, 12)}.json`;
    try {
      await bucket.put(key, JSON.stringify(record), {
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
      });
    } catch {
      // Never block or break UX if R2 write fails transiently
    }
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
