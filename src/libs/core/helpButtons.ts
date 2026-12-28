/**
 * F1 Help »where is the button?«: every function with the button as it looks and where it sits
 * (Ribbon tab › group › button, Quick Access bar, File menu, status bar, right-click menu).
 *
 * `helpPlaces.json` is generated from the real Ribbon, File menu and status bar by
 * `src/components/helpPlaces.test.ts`, which fails as soon as the two drift apart.
 * Regenerate with `UPDATE_HELP_PLACES=1 npx vitest run src/components/helpPlaces.test.ts`.
 */
import { COMMAND_CATALOG, localizeCommandMeta, previousCommandLabels, type CommandMeta } from './commands';
import {
  FEATURE_REGISTRY,
  getRibbonTabLabel,
  getVisibleRibbonTabs,
  isCommandInPreview,
  isCommandVisibleInUi,
  RIBBON_TAB_ORDER,
  type RibbonTabId,
} from './featureRegistry';
import { HELP_EVERYDAY_WORDS } from './helpEverydayWords';
import { type AppLanguage, trUi } from './i18n';
import { getTauriInvoke } from './appPreferences';
import type { HelpVideoTutorial } from './helpContent';
import agentPlace from './helpAgentPlace.json';
import placesJson from './helpPlaces.json';

export type HelpPlaceAt = 'ribbon' | 'qat' | 'file' | 'status' | 'context';
export type HelpPlaceMode = 'core' | 'preview' | 'both';
export type HelpPlaceField = 'group' | 'slide' | 'narrowSlide' | 'label';

export interface HelpPlace {
  cmd: string;
  at: HelpPlaceAt;
  tab?: RibbonTabId;
  /** English group title (Ribbon) or section heading (File menu). */
  group?: string;
  /** Slide-out (▾) that holds the button, and its `data-testid`. */
  slide?: string;
  slideId?: string;
  /** Below 1400 px the button moves into this slide-out. */
  narrowSlide?: string;
  narrowSlideId?: string;
  /** English button text as rendered. */
  label: string;
  icon?: string;
  large?: boolean;
  mode: HelpPlaceMode;
  /** Order on the Ribbon with Preview off / on (-1: not shown). */
  order: [number, number];
  /** Rendered text where `trUi(english, lang)` does not give what the button shows. */
  l10n?: Partial<Record<AppLanguage, Partial<Record<HelpPlaceField, string>>>>;
}

export interface HelpPlacesData {
  /** Per language: English text → what the button or group shows, where `trUi` gives something else. */
  text: Partial<Record<AppLanguage, Record<string, string>>>;
  places: HelpPlace[];
}

const PLACES_DATA = placesJson as unknown as HelpPlacesData;
export const HELP_PLACES: readonly HelpPlace[] = PLACES_DATA.places;
// Generated alongside helpPlaces.json. A separate import keeps the agent out of web-only builds.
const AGENT_PLACE = typeof __DESK2D_ENABLE_MCP__ !== 'undefined' && __DESK2D_ENABLE_MCP__ ? agentPlace as HelpPlace : undefined;

const AT_RANK: Record<HelpPlaceAt, number> = { ribbon: 0, qat: 1, file: 2, status: 3, context: 4 };

/** Text of a place in the UI language, exactly as the button or group shows it. */
export function placeText(
  place: HelpPlace,
  field: HelpPlaceField,
  lang: AppLanguage,
  table: HelpPlacesData['text'] = PLACES_DATA.text,
): string {
  const raw = place[field];
  if (!raw) return '';
  if (lang === 'en') return raw;
  const own = place.l10n?.[lang]?.[field];
  if (own !== undefined) return own;
  const shared = table[lang]?.[raw];
  if (shared !== undefined) return shared;
  return trUi(raw, lang, field === 'label' && place.cmd === 'POINT' ? 'cmdLabel' : undefined);
}

/** The slide-out's own name: »Draw · More curves« → »More curves«; an icon trigger (»Wires«) keeps its title. */
export function slideName(place: HelpPlace, lang: AppLanguage, narrow = false): string {
  const t = narrow && place.narrowSlide ? placeText(place, 'narrowSlide', lang) : placeText(place, 'slide', lang);
  return t.includes(' · ') ? t.split(' · ').slice(1).join(' · ') : t;
}

/** Visible button text without the Quick Access symbol prefix (»⚙ Settings« → »Settings«). */
export function plainButtonText(text: string): string {
  return text.replace(/^[+☀☾⚙?⚑✦]\s+/u, '').trim();
}

export interface HelpPlaceContext {
  lang: AppLanguage;
  showPreviewFeatures: boolean;
  hiddenTabs?: readonly RibbonTabId[];
  /** Window narrower than 1400 px: some groups fold into a slide-out. */
  narrow?: boolean;
}

function inMode(p: HelpPlace, preview: boolean): boolean {
  return p.mode === 'both' || p.mode === (preview ? 'preview' : 'core');
}

/** The steps a user follows, e.g. ["Home", "Modify", "Fillet"] or ["File ▾", "Save", "Save As…"]. */
export function placeSteps(place: HelpPlace, ctx: HelpPlaceContext, name?: string): string[] {
  const { lang } = ctx;
  const label = plainButtonText(placeText(place, 'label', lang)) || name || place.cmd;
  switch (place.at) {
    case 'ribbon': {
      const steps = [getRibbonTabLabel(place.tab ?? 'home', lang)];
      const group = placeText(place, 'group', lang);
      if (group) steps.push(group);
      const slide = slideName(place, lang, ctx.narrow);
      if (slide) steps.push(`${slide} ▾`);
      steps.push(label);
      return steps;
    }
    case 'qat':
      return [trUi('Quick Access bar', lang), label];
    case 'file':
      return [trUi('File ▾', lang), placeText(place, 'group', lang), label].filter(Boolean);
    case 'status':
      return [trUi('Status bar', lang), label];
    case 'context':
      return [trUi('Right-click on the drawing', lang), label];
  }
}

export interface HelpFunction {
  /** Command name (or the button id when there is no typed command, e.g. OPEN). */
  id: string;
  name: string;
  description: string;
  /** Localized catalog entry when the function is also a command. */
  command?: CommandMeta;
  /** All places, best first: Ribbon in tab order, Quick Access, File menu, status bar, right-click. */
  places: HelpPlace[];
  /** Places on a Ribbon tab the user has hidden. */
  hiddenPlaces: HelpPlace[];
  /** Only in Preview (shown when Preview features are on). */
  preview: boolean;
}

const catalogByName = new Map(COMMAND_CATALOG.map((c) => [c.name, c]));
const tabRank = (t?: RibbonTabId) => (t ? RIBBON_TAB_ORDER.indexOf(t) : 99);

function sortPlaces(a: HelpPlace, b: HelpPlace, preview: boolean): number {
  const i = preview ? 1 : 0;
  return AT_RANK[a.at] - AT_RANK[b.at] || tabRank(a.tab) - tabRank(b.tab) || a.order[i] - b.order[i];
}

/** The AI commands. The registry has their group only in builds with MCP. */
const AI_COMMANDS: ReadonlySet<string> = new Set(FEATURE_REGISTRY.find((g) => g.id === 'experimental_ai')?.commands ?? []);

/**
 * AI commands this edition does not have: the browser edition has neither AI Chat nor the AI agent connection,
 * so Help must not offer them (App.tsx enables them the same way).
 */
export function missingInThisEdition(id: string): boolean {
  const ai = typeof __FREE2DCAD_ENABLE_AI__ !== 'undefined' ? __FREE2DCAD_ENABLE_AI__ : true;
  const mcp = typeof __DESK2D_ENABLE_MCP__ !== 'undefined' ? __DESK2D_ENABLE_MCP__ : true;
  // The browser edition is built without AI and MCP. Then every AI command is missing, and their names come from the
  // registry's AI group, which only MCP builds contain, so the browser bundle holds none of them (AGENTS.md §2.2, Suite 01 1.3).
  if (!ai && !mcp) return AI_COMMANDS.has(id);
  // Same rule as the app (App.tsx aiEnabled): AI needs the AI build or the desktop app's local chat.
  // The AI agent and AI script also need MCP; in a plain browser the app refuses them with a message.
  const aiHere = ai || (mcp && Boolean(getTauriInvoke()));
  if (id === 'AICHAT') return !aiHere;
  if (id === 'AICONNECT' || id === 'AISCRIPT') return !(mcp && aiHere);
  return false;
}

/** Text without its closing full stop, so »DXF Laser-oprydn.« followed by ». « does not read »..«. */
export function withoutEndStop(text: string): string {
  return text.replace(/[\s.]+$/, '');
}

/** Every function the user can reach in this mode, with its button(s) and place(s). */
export function getHelpFunctions(ctx: HelpPlaceContext): HelpFunction[] {
  const { lang, showPreviewFeatures: preview } = ctx;
  const visibleTabs = new Set(getVisibleRibbonTabs(preview));
  const hidden = new Set(ctx.hiddenTabs ?? []);
  const byId = new Map<string, HelpPlace[]>();
  for (const p of HELP_PLACES) {
    if (!inMode(p, preview)) continue;
    if (p.at === 'ribbon' && p.tab && !visibleTabs.has(p.tab)) continue;
    const canonical = p.cmd === 'U' ? 'UNDO' : p.cmd;
    const list = byId.get(canonical) ?? [];
    list.push(p);
    byId.set(canonical, list);
  }
  const ids = new Set<string>(byId.keys());
  for (const c of COMMAND_CATALOG) if (isCommandVisibleInUi(c.name, preview)) ids.add(c.name);
  const out: HelpFunction[] = [];
  for (const id of ids) {
    if (missingInThisEdition(id)) continue;
    const meta = catalogByName.get(id);
    if (meta && !isCommandVisibleInUi(id, preview)) continue;
    const all = (byId.get(id) ?? []).sort((a, b) => sortPlaces(a, b, preview));
    const places = all.filter((p) => !(p.at === 'ribbon' && p.tab && hidden.has(p.tab)));
    const hiddenPlaces = all.filter((p) => p.at === 'ribbon' && p.tab && hidden.has(p.tab));
    const command = meta ? (lang === 'en' ? meta : localizeCommandMeta(meta, lang)) : undefined;
    const first = all[0];
    const name = command?.label ?? plainButtonText(first ? placeText(first, 'label', lang) : id) ?? id;
    out.push({
      id,
      name: name || id,
      description: command?.description ?? '',
      command,
      places,
      hiddenPlaces,
      preview: meta ? isCommandInPreview(id) : all.every((p) => p.mode === 'preview'),
    });
  }
  return out;
}

/** Use the command taught by a short guide, or the first button in a multi-command workflow.
 * Nested parts and split parts are also under Tools, but the films demonstrate them on Output. */
export function helpVideoPath(
  video: HelpVideoTutorial,
  ctx: HelpPlaceContext,
  buttons: ReadonlyMap<string, HelpFunction>,
) {
  const commands = video.academyCommand ? [video.academyCommand] : video.relatedCommands;
  for (const id of commands) {
    const fn = buttons.get(id);
    // In a desktop build opened in a plain browser the film is present but its button isn't.
    // Identify the installed app explicitly instead of directing the user to an unrelated export.
    if (AGENT_PLACE?.cmd === id && ctx.showPreviewFeatures) {
      const place = AGENT_PLACE;
      const hidden = Boolean(fn && place.tab && ctx.hiddenTabs?.includes(place.tab));
      return { place, steps: placeSteps(place, ctx), preview: isCommandInPreview(id), hidden, desktopOnly: !fn };
    }
    if (!fn) continue;
    // Home opens a specific door/window category. Symbol tutorials need the whole library.
    if (id === 'TOOLPALETTES') {
      const library = fn.places.find(p => p.tab === 'insert');
      const place = library ?? fn.hiddenPlaces.find(p => p.tab === 'insert');
      if (place) return { place, steps: placeSteps(place, ctx, fn.name), preview: fn.preview, hidden: !library };
    }
    const hidden = fn.places.length === 0;
    const places = hidden ? fn.hiddenPlaces : fn.places;
    const output = id === 'NEST' || id === 'SPLITPARTS';
    const place = (output && places.find(p => p.tab === 'output')) || places[0];
    if (place) return { place, steps: placeSteps(place, ctx, fn.name), preview: fn.preview, hidden };
  }
  return undefined;
}

export interface HelpRibbonSection {
  key: string;
  at: HelpPlaceAt | 'command';
  tab?: RibbonTabId;
  /** e.g. "Home › Modify", "Quick Access bar", "Only as a command". */
  title: string;
  items: Array<{ fn: HelpFunction; place?: HelpPlace }>;
}

/** Functions ordered as the Ribbon: tab › group, then Quick Access, File menu, status bar, right-click, commands. */
export function groupHelpFunctions(fns: readonly HelpFunction[], ctx: HelpPlaceContext): HelpRibbonSection[] {
  const { lang, showPreviewFeatures: preview } = ctx;
  const i = preview ? 1 : 0;
  const sections = new Map<string, HelpRibbonSection & { rank: number }>();
  const add = (key: string, s: Omit<HelpRibbonSection, 'items' | 'key'>, rank: number, item: HelpRibbonSection['items'][number]) => {
    let sec = sections.get(key);
    if (!sec) {
      sec = { ...s, key, items: [], rank };
      sections.set(key, sec);
    }
    if (!sec.items.some((x) => x.fn.id === item.fn.id && x.place?.label === item.place?.label)) sec.items.push(item);
  };
  for (const fn of fns) {
    for (const p of fn.places) {
      if (p.at === 'ribbon') {
        const group = placeText(p, 'group', lang);
        add(`ribbon:${p.tab}:${p.group}`, { at: 'ribbon', tab: p.tab, title: [getRibbonTabLabel(p.tab ?? 'home', lang), group].filter(Boolean).join(' › ') },
          tabRank(p.tab) * 10000 + p.order[i], { fn, place: p });
      } else {
        const title = p.at === 'qat' ? trUi('Quick Access bar', lang)
          : p.at === 'file' ? `${trUi('File ▾', lang)} › ${placeText(p, 'group', lang)}`
            : p.at === 'status' ? trUi('Status bar', lang) : trUi('Right-click on the drawing', lang);
        add(`${p.at}:${p.group ?? ''}`, { at: p.at, title }, 100000 + AT_RANK[p.at] * 10000 + p.order[i], { fn, place: p });
      }
    }
    if (fn.places.length === 0) {
      add('command', { at: 'command', title: trUi('Only as a command', lang) }, 1e9, { fn });
    }
  }
  const list = [...sections.values()].sort((a, b) => a.rank - b.rank);
  for (const s of list) {
    if (s.at === 'command') s.items.sort((a, b) => a.fn.name.localeCompare(b.fn.name, lang));
    else s.items.sort((a, b) => (a.place?.order[i] ?? 0) - (b.place?.order[i] ?? 0));
  }
  return list;
}

/** The text a user types instead, e.g. "FILLET or F". */
export function typedCommandHint(fn: HelpFunction): string | null {
  if (!fn.command) return null;
  const alias = fn.command.aliases.find((a) => a !== fn.command!.name);
  return alias ? `${fn.command.name} · ${alias}` : fn.command.name;
}

export interface HelpFunctionHit {
  fn: HelpFunction;
  score: number;
  /** Matched an everyday phrase such as »round corners«. */
  everyday?: string;
  /** Exact case-insensitive match on the command name or one of its aliases. */
  exact?: 'name' | 'alias';
}

export interface HelpFunctionSearch {
  best: HelpFunctionHit | null;
  /** »Did you mean«: up to three close alternatives. */
  alternatives: HelpFunctionHit[];
  /** Every other matching function. */
  more: HelpFunctionHit[];
}

export interface HelpFunctionSearchWithPreview extends HelpFunctionSearch {
  /** Matching Preview-only tools when Preview features are off. */
  previewHits: HelpFunctionHit[];
  /**
   * True when Preview is off and a Preview-only tool should stand at the top
   * (exact command/alias, stronger everyday phrase, or no Core match). When true, `best`
   * is null so no other tool appears as "Best answer".
   */
  previewPromoted: boolean;
  /** Top answer shown first and pre-selected in the card (Core `best` or top Preview hit). */
  top: HelpFunctionHit | null;
}

const ASCII_RE = /^[\x00-\x7f]*$/;
const norm = (s: string) =>
  (ASCII_RE.test(s) ? s.toLowerCase() : s.toLowerCase().normalize('NFC'))
    .replace(/[\s,/]+/g, ' ')
    .trim();

const exactRank = (exact?: 'name' | 'alias'): number => (exact === 'name' ? 2 : exact === 'alias' ? 1 : 0);

interface IndexedField {
  text: string;
  spaceWords: string[];
  words: string[];
  w: number;
}

interface IndexedHelpFunction {
  fn: HelpFunction;
  idUpper: string;
  aliasesUpper: string[];
  fields: IndexedField[];
  placeBonus: number;
}

const searchIndexCache = new WeakMap<readonly HelpFunction[], Map<AppLanguage, IndexedHelpFunction[]>>();

function getIndexedFunctions(fns: readonly HelpFunction[], lang: AppLanguage): IndexedHelpFunction[] {
  let byLang = searchIndexCache.get(fns);
  if (!byLang) {
    byLang = new Map();
    searchIndexCache.set(fns, byLang);
  }
  const cached = byLang.get(lang);
  if (cached) return cached;
  const indexed: IndexedHelpFunction[] = fns.map((fn) => {
    const en = catalogByName.get(fn.id);
    const labels = fn.places.map((p) => plainButtonText(placeText(p, 'label', lang)));
    // The group a button sits in (»Oprydning og opsætning«) also says what it is for.
    const groups = [...new Set(fn.places.flatMap((p) => (p.group ? [placeText(p, 'group', lang), p.group] : [])))];
    const rawFields: Array<[string, number]> = [
      [fn.id, 12],
      ...previousCommandLabels(fn.id, lang).map((label): [string, number] => [label, 10]),
      ...(fn.command?.aliases ?? []).map((a): [string, number] => [a, 11]),
      ...labels.map((l): [string, number] => [l, 10]),
      [fn.name, 9],
      [en?.label ?? '', 6],
      ...groups.map((g): [string, number] => [g, 4]),
      [fn.description, 3],
      [en?.description ?? '', 2],
    ];
    const fields: IndexedField[] = [];
    for (const [raw, w] of rawFields) {
      const text = norm(raw);
      if (!text) continue;
      fields.push({
        text,
        spaceWords: text.split(' '),
        words: text.split(/[ -]/).map((word) => word.replace(/\.+$/, '')),
        w,
      });
    }
    return {
      fn,
      idUpper: fn.id.toUpperCase(),
      aliasesUpper: (fn.command?.aliases ?? []).map((a) => a.toUpperCase()),
      fields,
      placeBonus: fn.places.length > 0 ? 1 : 0,
    };
  });
  byLang.set(lang, indexed);
  return indexed;
}

function fieldScoreIndexed(tokens: string[], fields: readonly IndexedField[]): { score: number; matched: number } {
  let score = 0;
  let matched = 0;
  for (const tok of tokens) {
    let best = 0;
    for (const { text, spaceWords, words, w } of fields) {
      if (text === tok) best = Math.max(best, w * 3);
      else if (spaceWords.includes(tok)) best = Math.max(best, w * 2.4);
      else if (text.startsWith(tok) || spaceWords.some((word) => word.startsWith(tok))) best = Math.max(best, w * 2);
      else if (tok.length >= 3 && text.includes(tok)) best = Math.max(best, w);
      // A shortened button name (»Laser-oprydn.«) still matches the whole word the user types.
      else if (tok.length >= 6 && words.some((word) => word.length >= 5 && tok.startsWith(word))) best = Math.max(best, w * 1.2);
    }
    if (best > 0) matched += 1;
    score += best;
  }
  return { score, matched };
}

const normalizedEverydayCache = new Map<AppLanguage, ReadonlyArray<readonly [string, string, readonly string[]]>>();

function getNormalizedEveryday(lang: AppLanguage): ReadonlyArray<readonly [string, string, readonly string[]]> {
  let cached = normalizedEverydayCache.get(lang);
  if (!cached) {
    cached = (HELP_EVERYDAY_WORDS[lang] ?? []).map(([phraseRaw, cmds]) => [norm(phraseRaw), phraseRaw, cmds] as const);
    normalizedEverydayCache.set(lang, cached);
  }
  return cached;
}

/** Everyday phrases for `lang` (and English, which many users type anyway). */
function everydayScores(query: string, lang: AppLanguage): Map<string, { score: number; phrase: string }> {
  const out = new Map<string, { score: number; phrase: string }>();
  const q = norm(query);
  if (!q) return out;
  const lists: Array<[ReadonlyArray<readonly [string, string, readonly string[]]>, number]> = [[getNormalizedEveryday(lang), 1]];
  if (lang !== 'en') lists.push([getNormalizedEveryday('en'), 0.6]);
  for (const [list, factor] of lists) {
    for (const [phrase, phraseRaw, cmds] of list) {
      let base = 0;
      if (phrase === q) base = 1000;
      else if (` ${q} `.includes(` ${phrase} `)) base = 500 + phrase.length;
      else if (q.length >= 3 && phrase.startsWith(q)) base = 300;
      if (!base) continue;
      cmds.forEach((cmd, rank) => {
        const s = (base - rank * 25) * factor;
        const prev = out.get(cmd);
        if (!prev || prev.score < s) out.set(cmd, { score: s, phrase: phraseRaw });
      });
    }
  }
  return out;
}

/**
 * Rank functions for a search: exact command names and aliases always win first (case-insensitive),
 * then everyday phrases (»runde hjørner« → Fillet), button text, name, typed command/aliases, group
 * and description. All words must match; if none do, the functions that match most words are shown instead.
 */
export function searchHelpFunctions(query: string, fns: readonly HelpFunction[], ctx: HelpPlaceContext): HelpFunctionSearch {
  const qTrim = query.trim();
  const tokens = norm(qTrim).split(' ').filter(Boolean);
  if (tokens.length === 0) return { best: null, alternatives: [], more: [] };
  const qUpper = qTrim.toUpperCase();
  const everyday = everydayScores(query, ctx.lang);
  const indexed = getIndexedFunctions(fns, ctx.lang);
  const scored: Array<HelpFunctionHit & { matched: number }> = [];
  for (const item of indexed) {
    const exact: 'name' | 'alias' | undefined = item.idUpper === qUpper
      ? 'name'
      : item.aliasesUpper.includes(qUpper)
        ? 'alias'
        : undefined;
    const { score, matched } = fieldScoreIndexed(tokens, item.fields);
    const ev = everyday.get(item.fn.id);
    if (!ev && matched === 0 && !exact) continue;
    scored.push({
      fn: item.fn,
      score: (ev?.score ?? 0) + score + item.placeBonus,
      matched: ev || exact ? tokens.length : matched,
      everyday: ev?.phrase,
      exact,
    });
  }
  const full = scored.filter((s) => s.matched === tokens.length);
  const pool = full.length > 0 ? full : scored.filter((s) => s.matched === Math.max(0, ...scored.map((x) => x.matched)));
  pool.sort((a, b) => exactRank(b.exact) - exactRank(a.exact) || b.score - a.score || a.fn.name.localeCompare(b.fn.name));
  const [best, ...rest] = pool.map(({ matched: _m, ...hit }) => hit);
  if (!best) return { best: null, alternatives: [], more: [] };
  const alternatives = rest.filter((h) => h.score >= best.score * 0.4).slice(0, 3);
  const more = rest.filter((h) => !alternatives.includes(h));
  return { best, alternatives, more };
}

/**
 * Search Help functions while also checking Preview-only functions when Preview features are off.
 * If Preview wins by exact command/alias or a stronger everyday phrase, or Core has no match,
 * the Preview tool is promoted to the top and no Core tool is shown as "Best answer".
 */
export function searchHelpFunctionsWithPreview(
  query: string,
  functions: readonly HelpFunction[],
  ctx: HelpPlaceContext,
  previewExtra?: readonly HelpFunction[],
): HelpFunctionSearchWithPreview {
  const core = searchHelpFunctions(query, functions, ctx);
  if (ctx.showPreviewFeatures || !query.trim()) {
    return { ...core, previewHits: [], previewPromoted: false, top: core.best };
  }
  const pctx: HelpPlaceContext = { ...ctx, showPreviewFeatures: true };
  let extra = previewExtra;
  if (!extra) {
    const coreIds = new Set(functions.map((f) => f.id));
    extra = getHelpFunctions(pctx).filter((f) => !coreIds.has(f.id));
  }
  const previewRes = searchHelpFunctions(query, extra, pctx);
  const previewTop = [previewRes.best, ...previewRes.alternatives].filter((h): h is HelpFunctionHit => Boolean(h));
  const previewBeatsCoreExact =
    Boolean(previewRes.best?.exact) && exactRank(previewRes.best?.exact) > exactRank(core.best?.exact);
  const strongerPhrase = previewRes.best?.everyday && !core.best?.exact &&
    previewRes.best.score > (core.best?.score ?? 0);
  const previewPromoted = Boolean(previewRes.best && (previewBeatsCoreExact || strongerPhrase || !core.best));
  if (previewPromoted && previewRes.best) {
    const previewHits = previewTop.slice(0, 3);
    const coreAll = [core.best, ...core.alternatives, ...core.more].filter((h): h is HelpFunctionHit => Boolean(h));
    const altThreshold = previewRes.best.score * 0.4;
    const alternatives = coreAll.filter((h) => h.score >= altThreshold).slice(0, 3);
    const more = coreAll.filter((h) => !alternatives.includes(h));
    return {
      best: null,
      alternatives,
      more,
      previewHits,
      previewPromoted: true,
      top: previewHits[0] ?? null,
    };
  }
  const bar = core.best ? core.best.score * 0.8 : 0;
  const previewHits = previewTop.filter((h) => h.score >= bar).slice(0, 3);
  return {
    ...core,
    previewHits,
    previewPromoted: false,
    top: core.best,
  };
}

/** Explanation when the button cannot be shown right now (hidden tab, Preview, narrow window), else null. */
export function placeAvailability(fn: HelpFunction, ctx: HelpPlaceContext): { kind: 'hidden-tab'; tab: RibbonTabId } | { kind: 'context' } | { kind: 'command-only' } | null {
  if (fn.places.length === 0 && fn.hiddenPlaces[0]?.tab) return { kind: 'hidden-tab', tab: fn.hiddenPlaces[0].tab };
  if (fn.places.length === 0) return { kind: 'command-only' };
  if (fn.places[0].at === 'context') return { kind: 'context' };
  return null;
}

/** All buttons of one Ribbon tab, grouped, for the small Ribbon map. */
export function ribbonTabLayout(tab: RibbonTabId, ctx: HelpPlaceContext): Array<{ group: string; key: string; buttons: HelpPlace[] }> {
  const i = ctx.showPreviewFeatures ? 1 : 0;
  const groups: Array<{ group: string; key: string; buttons: HelpPlace[] }> = [];
  const places = HELP_PLACES.filter((p) => p.at === 'ribbon' && p.tab === tab && inMode(p, ctx.showPreviewFeatures))
    .sort((a, b) => a.order[i] - b.order[i]);
  for (const p of places) {
    const key = p.group ?? '';
    let g = groups.find((x) => x.key === key);
    if (!g) {
      g = { group: placeText(p, 'group', ctx.lang), key, buttons: [] };
      groups.push(g);
    }
    g.buttons.push(p);
  }
  return groups;
}
