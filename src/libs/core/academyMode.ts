/**
 * Academy Mode (Preview): when the user starts a command from the Ribbon or the command line, a slim
 * collapsible column docked beside the canvas (never on top of the drawing) shows the command's short guide
 * from F1 Help, or a neutral note when that command has no guide yet.
 *
 * The films come from the F1 Help video catalog (`HELP_VIDEO_TUTORIALS`, fed by helpVideoCatalog.ts and
 * kept in sync with website/content/youtube.json). This file only picks which of those films belongs to a
 * command, so there is no second list of videos.
 *
 * Privacy: the panel shows the self-hosted poster and the title. YouTube is only reached when the user
 * clicks Play, and then through the external browser (desk2d.com/v/<slug>), never an embedded player.
 */
import type { AppLanguage } from './i18n';
import { getVisibleHelpVideos, type HelpVideoTutorial } from './helpContent';
import { isFeatureEnabled } from './featureRegistry';
import { HELP_COMMAND_VIDEO_SPECS } from './helpVideoCatalog';
import type { PreferenceStorageLike } from './appPreferences';

export const ACADEMY_MODE_STORAGE_KEY = 'desk2d_academy_mode_v1';
export const ACADEMY_PANEL_COLLAPSED_STORAGE_KEY = 'desk2d_academy_panel_collapsed_v1';

/** The command that turns Academy Mode on and off (Ribbon → View → Academy). */
export const ACADEMY_COMMAND = 'ACADEMY';

/** The one-command guides ("How to Use LINE (L)"): the only films Academy Mode shows. */
const COMMAND_GUIDE_SLUGS: ReadonlySet<string> = new Set(HELP_COMMAND_VIDEO_SPECS.map((spec) => spec.slug));

/**
 * Commands that never change the film: Academy itself, Help, history, settings and screen toggles.
 * Starting one of them keeps whatever the panel shows.
 */
const ACADEMY_IGNORED_COMMANDS: ReadonlySet<string> = new Set([
  ACADEMY_COMMAND,
  'HELP',
  'UNDO',
  'REDO',
  'U',
  'OPTIONS',
  'FEEDBACK',
  'CHECKUPDATE',
  'TEXTSCR',
  'GRAPHSCR',
  'REGEN',
  'REDRAW',
  'LANGUAGE',
  'PROPERTIES',
  'LAYER',
]);

function storageOrDefault(storage?: PreferenceStorageLike | null): PreferenceStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Restricted storage (sandboxed iframe, Node tests)
  }
  return null;
}

function readFlag(key: string, fallback: boolean, storage?: PreferenceStorageLike | null): boolean {
  const store = storageOrDefault(storage);
  if (!store) return fallback;
  try {
    const raw = store.getItem(key);
    if (raw === null) return fallback;
    return raw === '1' || raw === 'true';
  } catch {
    return fallback;
  }
}

function writeFlag(key: string, value: boolean, storage?: PreferenceStorageLike | null): boolean {
  const next = Boolean(value);
  const store = storageOrDefault(storage);
  if (store) {
    try {
      store.setItem(key, next ? '1' : '0');
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return next;
}

/** Academy Mode is off until the user turns it on (and it only works while Preview features are shown). */
export function readAcademyMode(storage?: PreferenceStorageLike | null): boolean {
  return readFlag(ACADEMY_MODE_STORAGE_KEY, false, storage);
}

export function writeAcademyMode(enabled: boolean, storage?: PreferenceStorageLike | null): boolean {
  return writeFlag(ACADEMY_MODE_STORAGE_KEY, enabled, storage);
}

/** Whether the user folded the panel to its slim tab. Remembered so the next command does not unfold it. */
export function readAcademyPanelCollapsed(storage?: PreferenceStorageLike | null): boolean {
  return readFlag(ACADEMY_PANEL_COLLAPSED_STORAGE_KEY, false, storage);
}

export function writeAcademyPanelCollapsed(collapsed: boolean, storage?: PreferenceStorageLike | null): boolean {
  return writeFlag(ACADEMY_PANEL_COLLAPSED_STORAGE_KEY, collapsed, storage);
}

/** Academy Mode is a Preview feature: it is active only while Preview features are shown AND the user turned it on. */
export function isAcademyModeActive(showPreviewFeatures: boolean, academyMode: boolean): boolean {
  return academyMode && isFeatureEnabled('academy_mode', showPreviewFeatures);
}

function durationSeconds(duration: string): number {
  const parts = duration.split(':').map((p) => Number(p));
  if (parts.some((p) => !Number.isFinite(p))) return Number.POSITIVE_INFINITY;
  return parts.reduce((total, p) => total * 60 + p, 0);
}

/**
 * The short guide for a command (LINE → "How to Use LINE (L)"), or `null` when the catalog has no guide for it.
 *
 * Only the one-command guides count: a task film that merely uses the command (a bolt-circle flange for CIRCLE,
 * an inch-to-mm conversion for DIST) would teach something else, so the panel shows its neutral empty state
 * instead. Films for hidden Preview tools stay hidden in the same way as in F1 Help, and titles follow the app
 * language like F1 Help. When two guides share a command, the shorter one wins.
 */
export function pickAcademyFilm(
  command: string,
  showPreviewFeatures: boolean,
  lang: AppLanguage = 'en',
): HelpVideoTutorial | null {
  const cmd = command.trim().toUpperCase();
  if (!cmd || ACADEMY_IGNORED_COMMANDS.has(cmd)) return null;
  let best: HelpVideoTutorial | null = null;
  let bestSeconds = Number.POSITIVE_INFINITY;
  for (const film of getVisibleHelpVideos(showPreviewFeatures, lang)) {
    if (!COMMAND_GUIDE_SLUGS.has(film.slug) || film.relatedCommands[0]?.toUpperCase() !== cmd) continue;
    const seconds = durationSeconds(film.duration);
    if (seconds < bestSeconds) {
      best = film;
      bestSeconds = seconds;
    }
  }
  return best;
}

/** True when starting `command` should leave the panel as it is (Academy, Help, Undo and similar). */
export function isAcademyIgnoredCommand(command: string): boolean {
  return ACADEMY_IGNORED_COMMANDS.has(command.trim().toUpperCase());
}

/**
 * How the Academy panel shows itself (F-061). `dynamic` (the standard): a slim band at the edge that pops out
 * when a command with a film starts and folds back for a command without one. `always`: the panel stays open.
 * `manual`: the band stays folded until the user clicks it.
 */
export type AcademyView = 'dynamic' | 'always' | 'manual';
export const ACADEMY_VIEWS: readonly AcademyView[] = ['dynamic', 'always', 'manual'];
export const ACADEMY_VIEW_STORAGE_KEY = 'desk2d_academy_view_v1';
export const ACADEMY_PANEL_WIDTH_STORAGE_KEY = 'desk2d_academy_panel_width_v1';
export const ACADEMY_PANEL_MIN_WIDTH = 200;
export const ACADEMY_PANEL_MAX_WIDTH = 560;
/** One arrow key press; Shift+arrow moves four steps. */
export const ACADEMY_PANEL_WIDTH_STEP = 16;
/** The panel never takes more than this share of the window, so the drawing keeps most of it. */
const ACADEMY_PANEL_MAX_SHARE = 0.4;
/** Extra room around the place the open panel would take before it may pop out (px). */
const ACADEMY_POP_OUT_MARGIN = 24;

function isAcademyView(value: unknown): value is AcademyView {
  return typeof value === 'string' && (ACADEMY_VIEWS as readonly string[]).includes(value);
}

export function readAcademyView(storage?: PreferenceStorageLike | null): AcademyView {
  const store = storageOrDefault(storage);
  if (!store) return 'dynamic';
  try {
    const raw = store.getItem(ACADEMY_VIEW_STORAGE_KEY);
    return isAcademyView(raw) ? raw : 'dynamic';
  } catch {
    return 'dynamic';
  }
}

export function writeAcademyView(view: AcademyView, storage?: PreferenceStorageLike | null): AcademyView {
  const next: AcademyView = isAcademyView(view) ? view : 'dynamic';
  const store = storageOrDefault(storage);
  if (store) {
    try {
      store.setItem(ACADEMY_VIEW_STORAGE_KEY, next);
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return next;
}

/** In "manually" the band stays folded until the user opens it, so folded is the default there. */
export function readAcademyManualCollapsed(storage?: PreferenceStorageLike | null): boolean {
  return readFlag(ACADEMY_PANEL_COLLAPSED_STORAGE_KEY, true, storage);
}

/**
 * Whether the panel starts folded. `turnedOnNow` is true when the user just switched Academy on: the open panel
 * then shows once what it does (except in "manually"); on app start "pop out by itself" waits for a film.
 */
export function academyCollapsedAtStart(view: AcademyView, manualCollapsed: boolean, turnedOnNow: boolean): boolean {
  if (view === 'always') return false;
  if (view === 'manual') return manualCollapsed;
  return !turnedOnNow;
}

/** Whether the panel is folded after a command starts (`hasFilm`: the command has a short film). */
export function academyCollapsedAfterCommand(view: AcademyView, hasFilm: boolean, collapsed: boolean): boolean {
  if (view === 'always') return false;
  if (view === 'manual') return collapsed;
  return !hasFilm;
}

export interface AcademyPointer {
  readonly x: number;
  readonly y: number;
  /** MouseEvent.buttons: non-zero while a button is held (a click or drag in progress). */
  readonly buttons: number;
  /** The pointer left the window; it may come back anywhere. */
  readonly outside?: boolean;
}
export interface AcademyDockRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * True when popping the panel out now could cover the place the user is about to click. The panel then waits as a
 * strip. It pops out only while the pointer rests in the workspace clear of the area the open panel would take
 * (plus a margin), with no mouse button held. A pointer over the Ribbon, the command line or outside the window
 * waits too: the next click may land anywhere in the drawing (User Test R1-1). Without any pointer (keyboard
 * only) nothing can be covered.
 * `canvasRight` is the drawing's right edge: a panel docked between the drawing and the strip (Layers, Properties)
 * slides left by the same amount when the strip opens, so the place under the pointer would change there too.
 */
export function academyPopOutWouldCover(
  pointer: AcademyPointer | null,
  dock: AcademyDockRect | null,
  openWidth: number,
  canvasRight?: number | null,
): boolean {
  if (!pointer || !dock) return false;
  if (pointer.outside || pointer.buttons !== 0) return true;
  if (pointer.y < dock.top || pointer.y > dock.bottom) return true;
  const growth = Math.max(0, openWidth - Math.max(0, dock.right - dock.left));
  const shiftFrom = typeof canvasRight === 'number' && Number.isFinite(canvasRight)
    ? Math.min(canvasRight, dock.left)
    : dock.left;
  const left = shiftFrom - growth - ACADEMY_POP_OUT_MARGIN;
  return pointer.x >= left;
}

export function academyPanelMaxWidth(viewportWidth: number): number {
  const share = Number.isFinite(viewportWidth) ? Math.floor(viewportWidth * ACADEMY_PANEL_MAX_SHARE) : ACADEMY_PANEL_MAX_WIDTH;
  return Math.max(ACADEMY_PANEL_MIN_WIDTH, Math.min(ACADEMY_PANEL_MAX_WIDTH, share));
}

export function clampAcademyPanelWidth(width: number, viewportWidth: number = Number.POSITIVE_INFINITY): number {
  if (!Number.isFinite(width)) return ACADEMY_PANEL_MIN_WIDTH;
  return Math.max(ACADEMY_PANEL_MIN_WIDTH, Math.min(academyPanelMaxWidth(viewportWidth), Math.round(width)));
}

/** The width the user chose, or null while they have not chosen one (the stylesheet default applies). */
export function readAcademyPanelWidth(storage?: PreferenceStorageLike | null): number | null {
  const store = storageOrDefault(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(ACADEMY_PANEL_WIDTH_STORAGE_KEY);
    if (raw === null || !/^\d{1,5}$/.test(raw.trim())) return null;
    return clampAcademyPanelWidth(Number(raw));
  } catch {
    return null;
  }
}

export function writeAcademyPanelWidth(width: number, storage?: PreferenceStorageLike | null): number {
  const next = clampAcademyPanelWidth(width);
  const store = storageOrDefault(storage);
  if (store) {
    try {
      store.setItem(ACADEMY_PANEL_WIDTH_STORAGE_KEY, String(next));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return next;
}

/**
 * Keyboard on the width handle at the panel's left edge: ← moves the edge left (wider), → right (narrower),
 * Shift for four steps, Home and End for the limits. Returns null for any other key.
 */
export function academyWidthFromKey(key: string, shift: boolean, width: number, viewportWidth: number): number | null {
  const step = ACADEMY_PANEL_WIDTH_STEP * (shift ? 4 : 1);
  switch (key) {
    case 'ArrowLeft':
      return clampAcademyPanelWidth(width + step, viewportWidth);
    case 'ArrowRight':
      return clampAcademyPanelWidth(width - step, viewportWidth);
    case 'Home':
      return ACADEMY_PANEL_MIN_WIDTH;
    case 'End':
      return academyPanelMaxWidth(viewportWidth);
    default:
      return null;
  }
}
