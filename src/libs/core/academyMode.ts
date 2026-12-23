/**
 * Academy Mode (Preview): when the user starts a command from the Ribbon or the command line, a small
 * collapsible panel on the right of the canvas shows the matching short guide from F1 Help.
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

/**
 * Commands that never change the film: Academy itself, Help, history, settings and screen toggles.
 * Starting one of them keeps whatever the panel shows.
 */
/** The one-command guides ("How to Use LINE (L)"), the first choice for their command. */
const COMMAND_GUIDE_SLUGS: ReadonlySet<string> = new Set(HELP_COMMAND_VIDEO_SPECS.map((spec) => spec.slug));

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
 * The short film for a command, or `null` when the catalog has none.
 *
 * Preference: the one-command guide for it (LINE → "How to Use LINE"), then the shortest film that lists the
 * command first, then the shortest film that uses the command at all. Films for hidden Preview tools stay hidden in the
 * same way as in F1 Help, and titles follow the app language like F1 Help.
 */
export function pickAcademyFilm(
  command: string,
  showPreviewFeatures: boolean,
  lang: AppLanguage = 'en',
): HelpVideoTutorial | null {
  const cmd = command.trim().toUpperCase();
  if (!cmd || ACADEMY_IGNORED_COMMANDS.has(cmd)) return null;
  let best: HelpVideoTutorial | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  let bestSeconds = Number.POSITIVE_INFINITY;
  for (const film of getVisibleHelpVideos(showPreviewFeatures, lang)) {
    const at = film.relatedCommands.findIndex((c) => c.toUpperCase() === cmd);
    if (at < 0) continue;
    const rank = at === 0 ? (COMMAND_GUIDE_SLUGS.has(film.slug) ? 0 : 1) : 2;
    const seconds = durationSeconds(film.duration);
    if (rank < bestRank || (rank === bestRank && seconds < bestSeconds)) {
      best = film;
      bestRank = rank;
      bestSeconds = seconds;
    }
  }
  return best;
}

/** True when starting `command` should leave the panel as it is (Academy, Help, Undo and similar). */
export function isAcademyIgnoredCommand(command: string): boolean {
  return ACADEMY_IGNORED_COMMANDS.has(command.trim().toUpperCase());
}
