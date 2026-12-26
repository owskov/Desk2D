// Cloudflare Pages Function: GET/HEAD /v/:slug
// Cookie-free, tracking-free 302 redirect from desk2d.com/v/<slug> to an allowlisted
// Desk2D YouTube learning video or channel URL (targets.js, auto-synced from youtube.json).
// Lets desktop & web app Help Center links stay stable even if a video is replaced later,
// while providing anonymous, cookie-free per-path Cloudflare request counts.
import { VIDEO_CHANNEL_URL, VIDEO_TARGETS } from './targets.js';

const SLUG_RE = /^[a-z0-9-]+$/;
// F-066: the Chinese page links to our Bilibili channel through /v/bilibili, so that click can be counted on
// the server (website/lib/site-count.js). This one fixed address is the only target outside YouTube.
export const BILIBILI_PROFILE_URL = 'https://space.bilibili.com/3747599385365764';
const ALLOWED_YOUTUBE_HOSTS = new Set(['www.youtube.com', 'youtube.com', 'youtu.be']);

export function isSafeYouTubeUrl(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    const u = new URL(value);
    return (
      u.protocol === 'https:' &&
      ALLOWED_YOUTUBE_HOSTS.has(u.hostname.toLowerCase()) &&
      !u.username &&
      !u.password
    );
  } catch {
    return false;
  }
}

export function resolveVideoTarget(rawSlug, targets = VIDEO_TARGETS) {
  const slug = String(rawSlug || '').trim().toLowerCase();
  if (!slug || !SLUG_RE.test(slug)) return null;
  if (!Object.prototype.hasOwnProperty.call(targets, slug)) return null;
  const dest = targets[slug];
  return isSafeYouTubeUrl(dest) ? dest : null;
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

function handleRedirect(context, targets = VIDEO_TARGETS) {
  const slug = String(context?.params?.slug || '').trim().toLowerCase();
  const dest = slug === 'bilibili' ? BILIBILI_PROFILE_URL : resolveVideoTarget(slug, targets);
  const fallback = resolveVideoTarget('channel', targets) || VIDEO_CHANNEL_URL;
  const headers = baseHeaders();
  headers.set('Location', dest || fallback);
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
