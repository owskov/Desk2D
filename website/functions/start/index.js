// Cloudflare Pages Function: GET/HEAD /start/ -> /app/
// The "Open in browser" buttons link here so a click can be counted on the server (website/lib/site-count.js)
// without a cookie or a script. It always sends the visitor on to our own /app/ with the same query string
// (for example ?notrack=1); it never redirects to another site. Not cached, not indexed.
// If Functions are unavailable, _redirects sends /start/ to /app/ as well.
import { hasNoTrack } from '../../lib/site-count.js';

export const APP_PATH = '/app/';
const MAX_QUERY_LENGTH = 512;

export function startLocation(requestUrl) {
  let search = '';
  let notrack = false;
  try {
    const u = new URL(requestUrl);
    search = u.search;
    notrack = hasNoTrack(u.searchParams);
  } catch { search = ''; }
  // An over-long query is dropped, but a notrack request is kept so the app does not count either.
  if (search.length > MAX_QUERY_LENGTH) search = notrack ? '?notrack=1' : '';
  return `${APP_PATH}${search}`;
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

export function onRequest(context) {
  const method = String(context?.request?.method || 'GET').toUpperCase();
  const headers = baseHeaders();
  if (method === 'GET' || method === 'HEAD') {
    headers.set('Location', startLocation(context?.request?.url));
    return new Response(null, { status: 302, headers });
  }
  headers.set('Allow', 'GET, HEAD');
  headers.set('Content-Type', 'text/plain; charset=utf-8');
  return new Response('Method Not Allowed\n', { status: 405, headers });
}
