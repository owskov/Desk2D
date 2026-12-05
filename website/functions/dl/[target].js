// Cloudflare Pages Function: GET/HEAD /dl/:target
// Cookie-free, tracking-free 302 redirect from desk2d.com/dl/<target> to the pinned
// GitHub Release asset URL in targets.js (auto-synced from website/site.config.json).
// Enables zero-cookie, server-side Cloudflare Analytics counts for desktop downloads.
import { DOWNLOAD_TARGETS } from './targets.js';

const SLUG_RE = /^[a-z0-9-]+$/;

function isSafeHttpsUrl(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && Boolean(u.hostname) && !u.username && !u.password;
  } catch {
    return false;
  }
}

export function resolveDownloadTarget(rawTarget, targets = DOWNLOAD_TARGETS) {
  const slug = String(rawTarget || '').trim().toLowerCase();
  if (!slug || !SLUG_RE.test(slug)) return null;
  if (!Object.prototype.hasOwnProperty.call(targets, slug)) return null;
  const dest = targets[slug];
  return isSafeHttpsUrl(dest) ? dest : null;
}

function baseHeaders() {
  return new Headers({
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    'CDN-Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
  });
}

function handleRedirect(context, targets = DOWNLOAD_TARGETS) {
  const dest = resolveDownloadTarget(context?.params?.target, targets);
  const headers = baseHeaders();
  if (!dest) {
    headers.set('Content-Type', 'text/plain; charset=utf-8');
    return new Response('Download target not found.\n', { status: 404, headers });
  }
  headers.set('Location', dest);
  return new Response(null, { status: 302, headers });
}

export function onRequestGet(context) {
  return handleRedirect(context);
}

export function onRequestHead(context) {
  return handleRedirect(context);
}

export function onRequest(context) {
  const method = String(context?.request?.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') {
    return handleRedirect(context);
  }
  const headers = baseHeaders();
  headers.set('Allow', 'GET, HEAD');
  headers.set('Content-Type', 'text/plain; charset=utf-8');
  return new Response('Method Not Allowed\n', { status: 405, headers });
}
