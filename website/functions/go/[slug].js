// Cloudflare Pages Function: GET/HEAD /go/:slug
// Cookie-free 302 campaign redirect to a same-site landing page (targets.js).
// The landing address gets one coarse label for the channel (?via=youtube, bilibili, facebook or other),
// never an ID, so the server can count the page and later clicks by source (website/lib/site-count.js).
// No cookies are set. ?notrack=1 is passed on, so a test visit stays uncounted on the landing page too.
import { CAMPAIGN_TARGETS, youtubeLanguageTarget } from './targets.js';
import { goSource, hasNoTrack } from '../../lib/site-count.js';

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

// The landing address for a known slug: the same-site page plus ?via=<channel> (and notrack, if asked for).
export function campaignLocation(rawSlug, requestUrl, targets = CAMPAIGN_TARGETS) {
  const dest = resolveCampaignTarget(rawSlug, targets);
  if (!dest) return null;
  const slug = String(rawSlug).trim().toLowerCase();
  let notrack = false;
  try { notrack = hasNoTrack(new URL(requestUrl).searchParams); } catch { notrack = false; }
  // The test probe (#60) always lands with ?notrack=1, so a check never adds to the counts.
  if (slug.startsWith('yt-test-probe')) return `${dest}?notrack=1`;
  // Links straight into the app get no label: the app is not counted here.
  if (dest.startsWith('/app/')) return notrack ? `${dest}?notrack=1` : dest;
  return `${dest}?via=${goSource(slug)}${notrack ? '&notrack=1' : ''}`;
}

function handleRedirect(context, targets = CAMPAIGN_TARGETS) {
  const dest = campaignLocation(context?.params?.slug, context?.request?.url, targets);
  const headers = baseHeaders();
  if (!dest) {
    // Unknown campaign links still land on the home page instead of a dead end (keeping ?notrack=1).
    let notrack = false;
    try { notrack = hasNoTrack(new URL(context?.request?.url).searchParams); } catch { notrack = false; }
    headers.set('Location', notrack ? '/?notrack=1' : '/');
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
