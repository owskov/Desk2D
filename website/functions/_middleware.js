// Cloudflare Pages middleware: cookie-free daily totals (website/lib/site-count.js).
// Runs only for the paths listed in dist/_routes.json (the site's HTML pages and our own redirect links),
// never for /app/, images, scripts or fonts. The response is answered first and returned unchanged; counting
// happens afterwards in waitUntil(), and any error there is swallowed, so it can never delay or break a page.
import { countsFor, recordCounts, utcDay } from '../lib/site-count.js';
import { PAGE_HEADERS } from '../lib/page-headers.js';

// Safety net: the site's security headers come from _headers. If a page served through this middleware ever
// arrives without them, the same headers (generated from _headers by build.mjs) are added here.
export function withPageHeaders(request, response) {
  try {
    if (response.headers.has('Content-Security-Policy')) return response;
    if (!/^text\/html\b/i.test(response.headers.get('Content-Type') || '')) return response;
    const headers = PAGE_HEADERS[new URL(request.url).pathname];
    if (!headers) return response;
    const fixed = new Response(response.body, response);
    for (const [k, v] of Object.entries(headers)) fixed.headers.set(k, v);
    return fixed;
  } catch {
    return response;
  }
}

export function countInBackground(context, response) {
  try {
    const db = context.env?.VISITS_DB;
    if (!db || typeof context.waitUntil !== 'function') return;
    const pairs = countsFor(context.request, response);
    if (!pairs.length) return;
    context.waitUntil(recordCounts(db, utcDay(), pairs).catch(() => {}));
  } catch {
    // Counting is never allowed to affect the visitor.
  }
}

export async function onRequest(context) {
  const response = await context.next();
  countInBackground(context, response);
  return withPageHeaders(context.request, response);
}
