/**
 * Build-time validation of `website/content/app-messages.json`, the one place where messages to selected
 * Desk2D versions are defined. `build.mjs` publishes the valid, unexpired messages as `messages` inside
 * `/version.json`, which the app already fetches for its update check. See docs/APP_MESSAGES.md.
 *
 * The rules mirror the app's own parser (src/libs/core/appMessages.ts); src/libs/core/appMessages.test.ts runs
 * both on the same examples so they cannot drift apart. Here every problem is an error, so a mistake fails the
 * build instead of being silently dropped by the app.
 */

// Keep a message until its last local day has ended even at UTC-12.
// Each app applies the user's own calendar date when choosing what to show.
export function earliestMessageDate(now = Date.now()) {
  return new Date(now - 12 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/;
const CHANNELS = ['web', 'desktop', 'portable', 'store'];
const MESSAGE_KEYS = ['id', 'target', 'channels', 'titleEn', 'titleDa', 'bodyEn', 'bodyDa', 'link', 'expires'];
const TARGET_KEYS = ['all', 'versions', 'from', 'to', 'except'];
const LINK_KEYS = ['url', 'labelEn', 'labelDa'];
export const MAX_MESSAGES = 20;

function semverParts(v) {
  const m = SEMVER_RE.exec(v);
  if (!m) return null;
  return { core: [BigInt(m[1]), BigInt(m[2]), BigInt(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

export function compareVersions(a, b) {
  const x = semverParts(a);
  const y = semverParts(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] < y.core[i] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    if (i >= x.pre.length) return -1;
    if (i >= y.pre.length) return 1;
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return BigInt(p) < BigInt(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

export function isValidDate(raw) {
  const m = typeof raw === 'string' && DATE_RE.exec(raw);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function isAllowedLink(raw) {
  if (typeof raw !== 'string' || raw !== raw.trim() || raw.length > 512 || /[\u0000-\u001F\s\\"'`<>]/.test(raw)) return false;
  const lower = raw.toLowerCase();
  if (lower.includes('..') || lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c')) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    if (host === 'desk2d.com' || host === 'www.desk2d.com') return true;
    if (host === 'apps.microsoft.com') return u.pathname.toLowerCase() === '/detail/9pdx50lbdzb5';
    return host === 'github.com' && (u.pathname === '/owskov/Desk2D/releases' || u.pathname.startsWith('/owskov/Desk2D/releases/'));
  } catch {
    return false;
  }
}

function checkText(problems, where, raw, max) {
  if (typeof raw !== 'string' || !raw.trim()) problems.push(`${where} must be non-empty text`);
  else if (raw.replace(/\s+/g, ' ').trim().length > max) problems.push(`${where} is longer than ${max} characters`);
}

function checkKeys(problems, where, obj, allowed) {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) problems.push(`${where} has unknown field "${k}"`);
}

function checkVersionList(problems, where, raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) {
    problems.push(`${where} must be a list of 1-50 versions`);
    return;
  }
  for (const v of raw) if (typeof v !== 'string' || !SEMVER_RE.test(v)) problems.push(`${where} has an invalid version "${v}" (write e.g. 1.0.0-beta.31, without v)`);
}

/**
 * Validates the source file. Returns `{ problems, messages, expired }`: `problems` lists every error,
 * `messages` holds the messages to publish (only when there are no problems), `expired` the ids left out
 * because their last day has passed.
 */
export function validateAppMessages(data, today) {
  const problems = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { problems: ['app-messages.json must be an object'], messages: [], expired: [] };
  if (data.schemaVersion !== 1) problems.push('schemaVersion must be 1');
  checkKeys(problems, 'app-messages.json', data, ['$comment', 'schemaVersion', 'messages']);
  if (!Array.isArray(data.messages)) return { problems: [...problems, 'messages must be a list'], messages: [], expired: [] };
  if (data.messages.length > MAX_MESSAGES) problems.push(`at most ${MAX_MESSAGES} messages (the app ignores the rest)`);
  const seen = new Set();
  const out = [];
  const expired = [];
  data.messages.forEach((msg, i) => {
    const where = `messages[${i}]${msg && typeof msg.id === 'string' ? ` (${msg.id})` : ''}`;
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      problems.push(`${where} must be an object`);
      return;
    }
    checkKeys(problems, where, msg, MESSAGE_KEYS);
    if (typeof msg.id !== 'string' || !ID_RE.test(msg.id)) problems.push(`${where}.id must be 3-64 lowercase letters, digits or dashes`);
    else if (seen.has(msg.id)) problems.push(`${where}.id is used twice. Every message needs its own id, also a new version of an old message`);
    else seen.add(msg.id);

    const t = msg.target;
    if (!t || typeof t !== 'object' || Array.isArray(t)) problems.push(`${where}.target must be an object`);
    else {
      checkKeys(problems, `${where}.target`, t, TARGET_KEYS);
      if (t.all !== undefined && t.all !== true) problems.push(`${where}.target.all can only be true`);
      if (t.versions !== undefined) checkVersionList(problems, `${where}.target.versions`, t.versions);
      if (t.except !== undefined) checkVersionList(problems, `${where}.target.except`, t.except);
      for (const b of ['from', 'to']) {
        if (t[b] !== undefined && (typeof t[b] !== 'string' || !SEMVER_RE.test(t[b]))) problems.push(`${where}.target.${b} must be a version such as 1.0.0-beta.31`);
      }
      const scoped = t.versions !== undefined || t.from !== undefined || t.to !== undefined;
      if (t.all === true && scoped) problems.push(`${where}.target: use either "all": true or versions/from/to, not both`);
      if (t.all !== true && !scoped) problems.push(`${where}.target must name versions, an interval (from/to) or "all": true`);
      if (typeof t.from === 'string' && typeof t.to === 'string' && compareVersions(t.from, t.to) === 1) problems.push(`${where}.target.from comes after target.to`);
    }

    if (msg.channels !== undefined) {
      if (!Array.isArray(msg.channels) || msg.channels.length === 0 || msg.channels.some((c) => !CHANNELS.includes(c))) {
        problems.push(`${where}.channels must list some of ${CHANNELS.join(', ')} (or be left out for all)`);
      }
    }
    checkText(problems, `${where}.titleEn`, msg.titleEn, 120);
    checkText(problems, `${where}.titleDa`, msg.titleDa, 120);
    checkText(problems, `${where}.bodyEn`, msg.bodyEn, 600);
    checkText(problems, `${where}.bodyDa`, msg.bodyDa, 600);
    if (msg.link !== undefined) {
      const l = msg.link;
      if (!l || typeof l !== 'object' || Array.isArray(l)) problems.push(`${where}.link must be an object`);
      else {
        checkKeys(problems, `${where}.link`, l, LINK_KEYS);
        if (!isAllowedLink(l.url)) problems.push(`${where}.link.url must be https on desk2d.com, the Desk2D GitHub releases or the Desk2D Store page`);
        checkText(problems, `${where}.link.labelEn`, l.labelEn, 40);
        checkText(problems, `${where}.link.labelDa`, l.labelDa, 40);
      }
    }
    if (!isValidDate(msg.expires)) problems.push(`${where}.expires must be the last day to show it, as YYYY-MM-DD`);
    else if (msg.expires < today) expired.push(msg.id);
    else out.push(msg);
  });
  return { problems, messages: problems.length ? [] : out, expired };
}
