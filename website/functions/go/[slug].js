// Cloudflare Pages Function: GET/HEAD /go/:slug
// Cookie-free, tracking-free 302 campaign redirect to a same-site landing page (targets.js).
// No query parameters, cookies or identifiers are added: Cloudflare's aggregate per-path
// request counts are the only measurement.
import { CAMPAIGN_TARGETS, youtubeLanguageTarget } from './targets.js';

const SLUG_RE = /^[a-z0-9-]+$/;
const SAME_SITE_PATH_RE = /^\/(?!\/)[A-Za-z0-9/_.-]*$/;

export function resolveCampaignTarget(rawSlug, targets = CAMPAIGN_TARGETS) {
  const slug = String(rawSlug || '').trim().toLowerCase();
  if (!slug || !SLUG_RE.test(slug)) return null;
  const dest = Object.prototype.hasOwnProperty.call(targets, slug)
    ? targets[slug]
    : youtubeLanguageTarget(slug);
  if (typeof dest !== 'string' || !SAME_SITE_PATH_RE.test(dest) || dest.includes('..')) return null;
  return dest;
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

function handleRedirect(context, targets = CAMPAIGN_TARGETS) {
  const dest = resolveCampaignTarget(context?.params?.slug, targets);
  const headers = baseHeaders();
  if (!dest) {
    // Unknown campaign links still land on the home page instead of a dead end.
    headers.set('Location', '/');
    return new Response(null, { status: 302, headers });
  }
  headers.set('Location', dest);
  return new Response(null, { status: 302, headers });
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
