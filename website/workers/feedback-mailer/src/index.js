// Private internal Cloudflare Worker (workers_dev = false), invoked exclusively
// via Service Binding `FEEDBACK_MAILER` from desk2d.com Pages Functions (`POST /api/feedback`).
// Zero third-party dependencies, zero external API keys, $0/month on Cloudflare Email Sending.

function parseAddress(raw, fallbackEmail, fallbackName) {
  const s = String(raw || '').trim();
  const m = /^(.+?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(s);
  if (m) return { name: m[1].replace(/^["']|["']$/g, '').trim(), email: m[2].trim() };
  if (/^[^\s<>]+@[^\s<>]+$/.test(s)) return fallbackName ? { name: fallbackName, email: s } : s;
  return fallbackName ? { name: fallbackName, email: fallbackEmail } : fallbackEmail;
}

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ ok: false, error: 'Method not allowed' }), {
        status: 405,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    if (!env?.SEND_EMAIL || typeof env.SEND_EMAIL.send !== 'function') {
      return new Response(JSON.stringify({ ok: false, error: 'SEND_EMAIL binding not configured' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    try {
      const payload = await request.json();
      const to = String(payload?.to || '').trim();
      const subject = String(payload?.subject || '').trim();
      const text = String(payload?.text || '');
      if (!to || !subject || !text) {
        return new Response(JSON.stringify({ ok: false, error: 'Missing required email fields' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      }
      const from = parseAddress(payload?.from, 'feedback@desk2d.com', 'Desk2D Feedback');
      const replyTo = typeof payload?.replyTo === 'string' && payload.replyTo.trim()
        ? payload.replyTo.trim()
        : undefined;
      const result = await env.SEND_EMAIL.send({
        from,
        to,
        subject,
        text,
        ...(replyTo ? { replyTo } : {}),
      });
      return new Response(JSON.stringify({ ok: true, messageId: result?.messageId ?? null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    } catch (err) {
      return new Response(
        JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'Email send failed' }),
        {
          status: 502,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        },
      );
    }
  },
};
