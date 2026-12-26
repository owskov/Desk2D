/**
 * Messages from Desk2D to users of selected app versions.
 *
 * Source of truth: `website/content/app-messages.json` (versioned in Git). The website build validates it and
 * publishes the list as `messages` inside the existing `/version.json` update manifest, so the app receives
 * messages with the update check it already makes. There is no separate request, no cookie, no user or device id
 * and nothing is sent back. When update checks are off, no messages arrive.
 *
 * Installations older than this module ignore the `messages` field, so a message only reaches versions that
 * contain this code.
 *
 * The only thing stored locally is the list of message ids the user chose not to see again.
 */
import { compareSemver, isAllowedUpdateUrl, parseSemver, stripLeadingV } from './appUpdater';
import type { PreferenceStorageLike } from './appPreferences';

export const APP_MESSAGES_DISMISSED_STORAGE_KEY = 'desk2d_app_messages_dismissed_v1';
/** Upper bounds keep a broken or hostile feed from flooding the UI or local storage. */
export const APP_MESSAGES_MAX_FEED = 20;
export const APP_MESSAGES_MAX_DISMISSED = 200;

export type AppMessageChannel = 'web' | 'desktop' | 'portable' | 'store';
export const APP_MESSAGE_CHANNELS: readonly AppMessageChannel[] = ['web', 'desktop', 'portable', 'store'];

export interface AppMessageTarget {
  /** Every version. Must be explicit, so a missing target never becomes a broadcast. */
  all?: true;
  /** Exact versions, e.g. `["1.0.0-beta.31", "1.0.0-beta.32"]`. */
  versions?: string[];
  /** Inclusive SemVer interval. Either bound may be left out. */
  from?: string;
  to?: string;
  /** Versions that never get the message, also inside `all` or the interval. */
  except?: string[];
}

export interface AppMessageLink {
  url: string;
  labelEn: string;
  labelDa: string;
}

export interface AppMessage {
  id: string;
  target: AppMessageTarget;
  /** Leave out to reach every kind of installation. */
  channels?: AppMessageChannel[];
  titleEn: string;
  titleDa: string;
  bodyEn: string;
  bodyDa: string;
  link?: AppMessageLink;
  /** Last day (YYYY-MM-DD, the user's local date) on which the message is shown. */
  expires: string;
}

const ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function text(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  return cleaned && cleaned.length <= max ? cleaned : null;
}

function version(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = stripLeadingV(raw);
  return parseSemver(v) && !v.includes('+') ? v : null;
}

function versionList(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) return null;
  const out: string[] = [];
  for (const entry of raw) {
    const v = version(entry);
    if (!v) return null;
    out.push(v);
  }
  return out;
}

export function isValidMessageDate(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const m = DATE_RE.exec(raw);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function parseTarget(raw: unknown): AppMessageTarget | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const known = new Set(['all', 'versions', 'from', 'to', 'except']);
  if (Object.keys(obj).some((k) => !known.has(k))) return null;
  const target: AppMessageTarget = {};
  if (obj.all !== undefined) {
    if (obj.all !== true) return null;
    target.all = true;
  }
  if (obj.versions !== undefined) {
    const list = versionList(obj.versions);
    if (!list) return null;
    target.versions = list;
  }
  for (const bound of ['from', 'to'] as const) {
    if (obj[bound] === undefined) continue;
    const v = version(obj[bound]);
    if (!v) return null;
    target[bound] = v;
  }
  if (obj.except !== undefined) {
    const list = versionList(obj.except);
    if (!list) return null;
    target.except = list;
  }
  const scoped = Boolean(target.versions || target.from || target.to);
  // Exactly one way of choosing the versions: `all`, or a list and/or an interval.
  if (target.all ? scoped : !scoped) return null;
  if (target.from && target.to && compareSemver(target.from, target.to) === 1) return null;
  return target;
}

function parseChannels(raw: unknown): AppMessageChannel[] | null | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: AppMessageChannel[] = [];
  for (const entry of raw) {
    if (!APP_MESSAGE_CHANNELS.includes(entry as AppMessageChannel)) return null;
    if (!out.includes(entry as AppMessageChannel)) out.push(entry as AppMessageChannel);
  }
  return out;
}

/** Validates one message. Returns null for anything that is not exactly a valid message. */
export function parseAppMessage(raw: unknown): AppMessage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && ID_RE.test(obj.id) ? obj.id : null;
  const target = parseTarget(obj.target);
  const channels = parseChannels(obj.channels);
  const titleEn = text(obj.titleEn, 120);
  const titleDa = text(obj.titleDa, 120);
  const bodyEn = text(obj.bodyEn, 600);
  const bodyDa = text(obj.bodyDa, 600);
  if (!id || !target || channels === null || !titleEn || !titleDa || !bodyEn || !bodyDa) return null;
  if (!isValidMessageDate(obj.expires)) return null;
  let link: AppMessageLink | undefined;
  if (obj.link !== undefined) {
    const l = obj.link as Record<string, unknown> | null;
    if (!l || typeof l !== 'object' || Array.isArray(l)) return null;
    const url = typeof l.url === 'string' && l.url === l.url.trim() ? l.url : '';
    const labelEn = text(l.labelEn, 40);
    const labelDa = text(l.labelDa, 40);
    if (!isAllowedUpdateUrl(url) || url.toLowerCase().startsWith('ms-windows-store:') || !labelEn || !labelDa) return null;
    link = { url, labelEn, labelDa };
  }
  return {
    id,
    target,
    ...(channels ? { channels } : {}),
    titleEn,
    titleDa,
    bodyEn,
    bodyDa,
    ...(link ? { link } : {}),
    expires: obj.expires,
  };
}

/** Parses the `messages` field of `/version.json`. Invalid entries and repeated ids are dropped. */
export function parseAppMessages(raw: unknown): AppMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: AppMessage[] = [];
  const seen = new Set<string>();
  for (const entry of raw.slice(0, APP_MESSAGES_MAX_FEED)) {
    const msg = parseAppMessage(entry);
    if (!msg || seen.has(msg.id)) continue;
    seen.add(msg.id);
    out.push(msg);
  }
  return out;
}

function sameVersion(a: string, b: string): boolean {
  return compareSemver(a, b) === 0;
}

/** True when the message is meant for this exact app version. */
export function messageTargetsVersion(target: AppMessageTarget, currentVersion: string): boolean {
  const current = version(currentVersion);
  if (!current) return false;
  if (target.except?.some((v) => sameVersion(v, current))) return false;
  if (target.all) return true;
  if (target.versions?.some((v) => sameVersion(v, current))) return true;
  if (target.from || target.to) {
    const afterStart = !target.from || (compareSemver(current, target.from) ?? -1) >= 0;
    const beforeEnd = !target.to || (compareSemver(current, target.to) ?? 1) <= 0;
    return afterStart && beforeEnd;
  }
  return false;
}

/** The user's local calendar date as YYYY-MM-DD. */
export function localDateString(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Which kind of installation is running, in the terms a message can target. */
export function resolveAppMessageChannel(runtime: string, bundleKind: string): AppMessageChannel | null {
  if (runtime === 'web') return 'web';
  if (runtime === 'desktop-loopback') return 'portable';
  if (runtime === 'tauri') return bundleKind === 'msix' ? 'store' : 'desktop';
  return null;
}

export interface AppMessageContext {
  currentVersion: string;
  channel: AppMessageChannel | null;
  now: Date;
  /** Ids the user chose not to see again. */
  dismissed: ReadonlySet<string>;
  /** Ids closed with "Not now" in this session. */
  hidden?: ReadonlySet<string>;
}

export function isAppMessageVisible(msg: AppMessage, ctx: AppMessageContext): boolean {
  if (ctx.dismissed.has(msg.id) || ctx.hidden?.has(msg.id)) return false;
  if (localDateString(ctx.now) > msg.expires) return false;
  if (msg.channels && (!ctx.channel || !msg.channels.includes(ctx.channel))) return false;
  return messageTargetsVersion(msg.target, ctx.currentVersion);
}

/** The first message in feed order that this installation should show now. One message is shown at a time. */
export function selectAppMessage(messages: readonly AppMessage[], ctx: AppMessageContext): AppMessage | null {
  return messages.find((msg) => isAppMessageVisible(msg, ctx)) ?? null;
}

function defaultStorage(): PreferenceStorageLike | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readDismissedAppMessages(storage?: PreferenceStorageLike | null): Set<string> {
  const store = storage === undefined ? defaultStorage() : storage;
  try {
    const parsed: unknown = JSON.parse(store?.getItem(APP_MESSAGES_DISMISSED_STORAGE_KEY) || '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string' && ID_RE.test(id)) : []);
  } catch {
    return new Set();
  }
}

/** Remembers that the user does not want to see this message again. Keeps only the newest ids. */
export function dismissAppMessage(id: string, storage?: PreferenceStorageLike | null): Set<string> {
  const store = storage === undefined ? defaultStorage() : storage;
  const ids = [...readDismissedAppMessages(store)].filter((x) => x !== id);
  if (ID_RE.test(id)) ids.push(id);
  const kept = ids.slice(-APP_MESSAGES_MAX_DISMISSED);
  try {
    store?.setItem(APP_MESSAGES_DISMISSED_STORAGE_KEY, JSON.stringify(kept));
  } catch {
    // Private mode or full storage: the message stays closed for this session.
  }
  return new Set(kept);
}
