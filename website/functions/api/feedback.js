// Cloudflare Pages Function: POST /api/feedback
// Designed for 100% Cloudflare Free Tier (Pages Functions 100k req/day + optional R2 10 GB/mo free +
// optional GitHub Issues API + optional Webhook / Resend email). Zero cookies, zero tracking, zero npm deps.

const MAX_TOTAL_BYTES = 14 * 1024 * 1024; // 14 MiB total attachment limit
const MAX_FILES = 5;
const MAX_DESC_CHARS = 10_000;
const MAX_TITLE_CHARS = 120;
const RATE_WINDOW_SEC = 600; // 10 minutes
const RATE_MAX_REQUESTS = 5;

const ALLOWED_EXTS = new Set([
  '.zip', '.f2d', '.dwg', '.dxf', '.dwt', '.svg', '.pdf',
  '.png', '.jpg', '.jpeg', '.webp', '.txt', '.json', '.log',
]);

const DEFAULT_ORIGINS = new Set([
  'https://desk2d.com',
  'https://www.desk2d.com',
  'https://app.desk2d.com',
]);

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

function json(status, body, origin) {
  return new Response(JSON.stringify(body), { status, headers: responseHeaders(origin) });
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

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function checkRateLimit(request) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (!cache) return { allowed: true };
  const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown';
  if (ip === 'unknown') return { allowed: true };
  const keyHash = (await sha256Hex(`desk2d-feedback-rl:${ip}`)).slice(0, 24);
  const cacheReq = new Request(`https://rate-limit.desk2d.invalid/${keyHash}`);
  const hit = await cache.match(cacheReq);
  let count = 0;
  if (hit) {
    count = Number(await hit.text()) || 0;
  }
  if (count >= RATE_MAX_REQUESTS) {
    return { allowed: false };
  }
  await cache.put(
    cacheReq,
    new Response(String(count + 1), {
      headers: { 'Cache-Control': `public, max-age=${RATE_WINDOW_SEC}` },
    }),
  );
  return { allowed: true };
}

function truncate(s, max) {
  const cleaned = String(s ?? '').trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function buildIssueMarkdown({ id, kind, category, description, contactEmail, source, diagnostics, storedFiles }) {
  const lines = [
    `**Report ID:** \`${id}\``,
    `**Type:** ${kind} · **Category:** \`${category}\` · **Source:** \`${source}\``,
    '',
    '### Description',
    description,
    '',
  ];
  if (contactEmail) {
    lines.push(`**Contact requested:** \`${contactEmail}\` *(keep private if public repo)*`, '');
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
    lines.push(JSON.stringify(diagnostics, null, 2).slice(0, 12_000));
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

  const rl = await checkRateLimit(request);
  if (!rl.allowed) {
    return json(429, { ok: false, error: 'Too many submissions in a short time. Please try again in a few minutes.' }, origin);
  }

  // Parse multipart/form-data or application/json
  const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
  let kind = 'bug';
  let category = 'other';
  let title = '';
  let description = '';
  let contactEmail = '';
  let source = 'website';
  let honeypot = '';
  let diagnosticsRaw = '';
  const uploads = [];

  try {
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      kind = String(form.get('kind') || 'bug').trim().toLowerCase();
      category = truncate(form.get('category') || 'other', 48);
      title = truncate(form.get('title') || '', MAX_TITLE_CHARS);
      description = truncate(form.get('description') || '', MAX_DESC_CHARS);
      contactEmail = truncate(form.get('contactEmail') || '', 160);
      source = truncate(form.get('source') || 'website', 32);
      honeypot = String(form.get('website') || '').trim();
      diagnosticsRaw = String(form.get('diagnostics') || '').trim();

      for (const [, val] of form.entries()) {
        if (val && typeof val === 'object' && typeof val.arrayBuffer === 'function' && typeof val.size === 'number') {
          if (val.size > 0) uploads.push(val);
        }
      }
    } else if (contentType.includes('application/json')) {
      const body = await request.json();
      kind = String(body.kind || 'bug').trim().toLowerCase();
      category = truncate(body.category || 'other', 48);
      title = truncate(body.title || '', MAX_TITLE_CHARS);
      description = truncate(body.description || '', MAX_DESC_CHARS);
      contactEmail = truncate(body.contactEmail || '', 160);
      source = truncate(body.source || 'website', 32);
      honeypot = String(body.website || '').trim();
      diagnosticsRaw = body.diagnostics ? JSON.stringify(body.diagnostics) : '';
    } else {
      return json(415, { ok: false, error: 'Expected multipart/form-data or application/json.' }, origin);
    }
  } catch {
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
  const hasResend = Boolean(env?.RESEND_API_KEY && env?.FEEDBACK_TO_EMAIL);

  if (!hasR2 && !hasGithub && !hasWebhook && !hasResend) {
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
  const storedFiles = [];
  const prefix = `reports/${createdAt.slice(0, 10)}/${id}`;

  // 1) Cloudflare R2 (10 GB/mo free): stores report JSON + any attached diagnostic ZIP / DWG / DXF / screenshots privately
  if (hasR2) {
    for (let i = 0; i < validatedFiles.length; i++) {
      const { file, safeName } = validatedFiles[i];
      const r2Key = `${prefix}/${i + 1}-${safeName}`;
      await env.FEEDBACK_BUCKET.put(r2Key, await file.arrayBuffer(), {
        httpMetadata: { contentType: file.type || 'application/octet-stream' },
        customMetadata: { reportId: id, kind, category, source },
      });
      storedFiles.push({ name: safeName, size: file.size, r2Key });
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
      files: storedFiles,
    };
    await env.FEEDBACK_BUCKET.put(`${prefix}/report.json`, JSON.stringify(manifest, null, 2), {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });
    delivered.push('r2');
  }

  // 2) GitHub Issues (free) — NOTE: never puts contactEmail or raw customer CAD files into a public issue!
  //    If GITHUB_INCLUDE_EMAIL === 'true' (for private repos), email is included; otherwise kept in R2/email only.
  if (hasGithub) {
    const includeEmailInIssue = env?.GITHUB_INCLUDE_EMAIL === 'true';
    const issueBody = buildIssueMarkdown({
      id,
      kind,
      category,
      description,
      contactEmail: includeEmailInIssue ? contactEmail : '',
      source,
      diagnostics,
      storedFiles,
    });
    const ghRes = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/issues`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Desk2D-Feedback-Worker/1.0',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: `[${kind === 'bug' ? 'Bug' : 'Feature'}] ${finalTitle}`,
        body: issueBody,
        labels: [kind === 'bug' ? 'bug' : 'enhancement', `area:${category}`],
      }),
    });
    if (ghRes.ok) delivered.push('github');
  }

  // 3) Optional Webhook (Discord / Slack / ntfy / custom) — free
  if (hasWebhook) {
    const summaryText = `[Desk2D ${kind.toUpperCase()} ${id}] (${category}) ${finalTitle}\n${truncate(description, 500)}${storedFiles.length ? `\nAttachments: ${storedFiles.map((f) => f.name).join(', ')}` : ''}`;
    const whRes = await fetch(env.FEEDBACK_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: summaryText,
        text: summaryText,
        reportId: id,
        kind,
        category,
        title: finalTitle,
        attachments: storedFiles.length,
      }),
    });
    if (whRes.ok) delivered.push('webhook');
  }

  // 4) Optional Resend Email (3,000/mo free)
  if (hasResend) {
    const emailBody = buildIssueMarkdown({
      id,
      kind,
      category,
      description,
      contactEmail,
      source,
      diagnostics,
      storedFiles,
    });
    const mailRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.FEEDBACK_FROM_EMAIL || 'Desk2D Feedback <feedback@desk2d.com>',
        to: [env.FEEDBACK_TO_EMAIL],
        ...(contactEmail ? { reply_to: contactEmail } : {}),
        subject: `[Desk2D ${kind === 'bug' ? 'Bug' : 'Feature'}] ${finalTitle} (${id})`,
        text: emailBody,
      }),
    });
    if (mailRes.ok) delivered.push('email');
  }

  if (delivered.length === 0) {
    return json(
      502,
      { ok: false, fallback: true, error: 'Configured delivery backend did not accept the report. Please download the ZIP instead.' },
      origin,
    );
  }

  return json(200, { ok: true, id, delivered }, origin);
}
