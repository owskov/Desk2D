import { trUi, type AppLanguage } from './i18n';
import { COMMAND_CATALOG, resolveCommandName } from './commands';
import type { PreferenceStorageLike } from './appPreferences';

/**
 * ALIASEDIT helpers: validation of alias targets, a user-wide alias list shared by all drawings
 * (like AutoCAD's acad.pgp) and .pgp import/export.
 */

export const USER_ALIASES_STORAGE_KEY = 'desk2d_user_aliases_v1';
const MAX_ALIASES = 500;
const MAX_ALIAS_TARGET_LENGTH = 64;
/** Most shortcuts kept for all drawings (extra ones would be dropped when saved). */
export const MAX_USER_ALIASES = MAX_ALIASES;
/** Upper bound for one .pgp file (a real acad.pgp has a few hundred lines). */
const MAX_PGP_ENTRIES = 10_000;
const ALIAS_RE = /^[A-Z0-9][A-Z0-9_-]{0,31}$/;

export interface BuiltinAliasRow {
  alias: string;
  command: string;
  label: string;
}

let builtinRowsCache: BuiltinAliasRow[] | null = null;
/** Every built-in alias (`L` → LINE, `C` → CIRCLE, …), sorted by alias. */
export function listBuiltinAliases(): BuiltinAliasRow[] {
  if (!builtinRowsCache) {
    const rows: BuiltinAliasRow[] = [];
    for (const c of COMMAND_CATALOG) for (const a of c.aliases) if (a !== c.name) rows.push({ alias: a.toUpperCase(), command: c.name, label: c.label });
    rows.sort((a, b) => a.alias.localeCompare(b.alias));
    builtinRowsCache = rows;
  }
  return builtinRowsCache;
}

/** Built-in command that `alias` already means (ignoring user aliases), or null. */
export function builtinMeaningOf(alias: string): string | null {
  return resolveCommandName(alias.trim().toUpperCase());
}

function editDistance(a: string, b: string, cap = 3): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const prev = new Array(b.length + 1).fill(0).map((_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    let rowMin = prev[0];
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
      if (prev[j] < rowMin) rowMin = prev[j];
    }
    if (rowMin > cap) return cap + 1;
  }
  return prev[b.length];
}

// Guide suggestions are never executed. Prefer a local tool label over a
// similarly spelled command code, and show only the closest alternatives.
export function suggestGuideCommands(input: string, lang: AppLanguage): string[] {
  const q = input.trim().toUpperCase();
  if (q.length < 2) return [];
  let best = q.length <= 4 ? 1 : 2;
  const matches: string[] = [];
  if (q.includes(' ')) {
    const phrases = [
      { name: 'OFFSET', examples: ['PARALLEL KOPI', 'PARALLEL COPY'] },
      { name: 'DIMLINEAR', examples: ['VANDRET MÅL', 'LODRET MÅL', 'HORIZONTAL DIMENSION', 'VERTICAL DIMENSION'] },
    ];
    for (const { name, examples } of phrases) {
      if (examples.some(phrase => editDistance(q, phrase, 2) <= 2)) return [name];
    }
  }
  for (const { name, label } of COMMAND_CATALOG) {
    const local = trUi(label, lang, 'cmdLabel').toUpperCase();
    const distance = Math.min(editDistance(q, local, 2), editDistance(q, name, 2));
    // A transposition in a translated label (e.g. spjel → spejl) counts as one typo.
    const i = distance === 2 && local.length === q.length ? [...q].findIndex((c, j) => c !== local[j]) : -1;
    const cost = i >= 0 && q.slice(0, i) + q[i + 1] + q[i] + q.slice(i + 2) === local ? 1 : distance;
    if (cost > best) continue;
    if (cost < best) matches.length = 0;
    best = cost;
    matches.push(name);
  }
  return matches.slice(0, 3);
}

/** Closest known command names for a mistyped command (e.g. CIRCEL → CIRCLE). */
export function suggestCommands(input: string, extraNames: Iterable<string> = [], max = 3): string[] {
  const q = input.trim().toUpperCase();
  if (q.length < 2) return [];
  const names = new Set<string>([...COMMAND_CATALOG.map((c) => c.name), ...[...extraNames].map((n) => n.toUpperCase())]);
  const scored: Array<{ n: string; d: number }> = [];
  for (const n of names) {
    const d = editDistance(q, n, 2);
    if (d <= (q.length <= 4 ? 1 : 2)) scored.push({ n, d });
  }
  scored.sort((a, b) => a.d - b.d || a.n.localeCompare(b.n));
  return scored.slice(0, max).map((s) => s.n);
}

export interface AliasValidation {
  ok: boolean;
  alias: string;
  target: string;
  /** What the target is: a built-in command or a LISP command defined with (defun c:NAME ...). */
  targetKind?: 'command' | 'lisp';
  error?: string;
  /** Non-blocking warning that needs an explicit confirmation (e.g. overriding L = LINE). */
  overrides?: { kind: 'builtin' | 'custom'; current: string };
  suggestions?: string[];
}

/**
 * Validate an alias binding before it is saved. The target must be a command Desk2D knows or a
 * LISP command that is loaded right now; overriding an existing meaning is reported so the UI can
 * ask first.
 */
export function validateAliasBinding(
  rawAlias: string,
  rawTarget: string,
  opts: { customAliases?: Record<string, string>; lispCommands?: Record<string, string> } = {},
): AliasValidation {
  const alias = rawAlias.trim().toUpperCase();
  // "C:NAME" explicitly means the LISP command; a plain name that is a built-in always means the built-in.
  const explicitLisp = /^C:/i.test(rawTarget.trim());
  const target = rawTarget.trim().toUpperCase().replace(/^C:/, '');
  const base: AliasValidation = { ok: false, alias, target };
  if (!alias) return { ...base, error: 'Type the shortcut you want (for example HUL).' };
  if (!ALIAS_RE.test(alias)) return { ...base, error: 'A shortcut may only use letters, digits, "-" and "_" (max 32 characters, no spaces).' };
  if (alias === 'CONSTRUCTOR') return { ...base, error: '"CONSTRUCTOR" is reserved. Choose another shortcut.' };
  if (!target) return { ...base, error: 'Choose the command the shortcut should run.' };
  if (alias === target) return { ...base, error: 'The shortcut and the command are the same.' };
  const lisp = opts.lispCommands ?? {};
  const lispLoaded = Boolean(lisp[target] ?? lisp[`C:${target}`]);
  const builtinTarget = resolveCommandName(target);
  if (explicitLisp && !lispLoaded) {
    return { ...base, error: `The LISP command ${target} is not loaded. Load its .lsp file first (Tools → LISP).` };
  }
  const isLisp = explicitLisp || (lispLoaded && !builtinTarget);
  if (!isLisp && !builtinTarget) {
    const suggestions = suggestCommands(target, Object.keys(lisp));
    return {
      ...base,
      error: `"${target}" is not a command Desk2D knows${suggestions.length ? ` — did you mean ${suggestions.join(', ')}?` : '.'} Load a LISP file first if it is your own command.`,
      suggestions,
    };
  }
  // A LISP command named like a built-in (c:CIRCLE) is saved as C:CIRCLE, so the shortcut never silently
  // runs the built-in when the LISP file is not loaded — and a plain built-in target never turns into LISP.
  const resolvedTarget = isLisp ? (builtinTarget ? `C:${target}` : target) : builtinTarget!;
  if (resolvedTarget.length > MAX_ALIAS_TARGET_LENGTH) {
    return { ...base, error: `A shortcut target may use at most ${MAX_ALIAS_TARGET_LENGTH} characters.` };
  }
  const custom = opts.customAliases ?? {};
  const currentCustom = custom[alias];
  let overrides: AliasValidation['overrides'];
  if (currentCustom && currentCustom.toUpperCase() !== resolvedTarget) overrides = { kind: 'custom', current: currentCustom.toUpperCase() };
  const builtin = builtinMeaningOf(alias);
  if (!overrides && builtin && builtin !== resolvedTarget) overrides = { kind: 'builtin', current: builtin };
  if (lisp[alias] || lisp[`C:${alias}`]) {
    return { ...base, error: `"${alias}" is already the name of a loaded LISP command. Choose another shortcut.` };
  }
  return { ok: true, alias, target: resolvedTarget, targetKind: isLisp ? 'lisp' : 'command', ...(overrides ? { overrides } : {}) };
}

/* ---------------------------------------------------------------------------------------------- */

function defaultStorage(): PreferenceStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    /* storage blocked */
  }
  return null;
}

function cleanAliasMap(raw: unknown, max = MAX_ALIASES): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let n = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (n >= max) break;
    const a = String(k).trim().toUpperCase();
    const t = typeof v === 'string' ? v.trim().toUpperCase() : '';
    if (!ALIAS_RE.test(a) || !t || t.length > MAX_ALIAS_TARGET_LENGTH || a === '__PROTO__' || a === 'CONSTRUCTOR') continue;
    out[a] = t;
    n++;
  }
  return out;
}

/** Aliases saved for every drawing on this computer. */
export function readUserAliases(storage: PreferenceStorageLike | null = defaultStorage()): Record<string, string> {
  try {
    const raw = storage?.getItem(USER_ALIASES_STORAGE_KEY);
    return raw ? cleanAliasMap(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

export function writeUserAliases(aliases: Record<string, string>, storage: PreferenceStorageLike | null = defaultStorage()): Record<string, string> {
  const clean = cleanAliasMap(aliases);
  try {
    storage?.setItem(USER_ALIASES_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    /* quota / blocked storage: keep in memory only */
  }
  return clean;
}

/** True when user-wide aliases can really be saved (false in private windows or with blocked site data). */
export function canSaveUserAliases(storage: PreferenceStorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    const probe = `${USER_ALIASES_STORAGE_KEY}__probe`;
    storage.setItem(probe, '1');
    (storage as { removeItem?: (k: string) => void }).removeItem?.(probe);
    return true;
  } catch {
    return false;
  }
}

/** User-wide aliases first, then aliases stored in the drawing (drawing wins). */
export function mergeAliases(user: Record<string, string> | undefined, drawing: Record<string, string> | undefined): Record<string, string> | undefined {
  const u = user && Object.keys(user).length ? user : undefined;
  const d = drawing && Object.keys(drawing).length ? drawing : undefined;
  if (!u) return d;
  if (!d) return u;
  return { ...u, ...d };
}

/** Parse AutoCAD acad.pgp style lines: `HUL, *CIRCLE`. Comments start with `;`. */
export function parsePgp(text: string): { aliases: Record<string, string>; skipped: number } {
  const aliases: Record<string, string> = {};
  let skipped = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/;.*$/, '').trim();
    if (!line) continue;
    const m = /^([^,\s]+)\s*,\s*\*?\s*([^\s,]+)\s*$/.exec(line);
    if (!m) {
      skipped++;
      continue;
    }
    const a = m[1].toUpperCase();
    if (!ALIAS_RE.test(a)) {
      skipped++;
      continue;
    }
    aliases[a] = m[2].toUpperCase();
  }
  // Not capped at the all-drawings limit here: the importer applies that limit per scope and reports it.
  const all = Object.keys(aliases).length;
  const clean = cleanAliasMap(aliases, MAX_PGP_ENTRIES);
  skipped += all - Object.keys(clean).length;
  return { aliases: clean, skipped };
}

export function formatPgp(aliases: Record<string, string>): string {
  const lines = ['; Desk2D command aliases (acad.pgp format)', '; <shortcut>, *<COMMAND>'];
  for (const [a, t] of Object.entries(aliases).sort(([x], [y]) => x.localeCompare(y))) lines.push(`${a},${' '.repeat(Math.max(1, 8 - a.length))}*${t}`);
  return `${lines.join('\n')}\n`;
}
