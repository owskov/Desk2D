/**
 * Command-line line after Laser Clean "Apply to Drawing" (pure, so it can be tested without the studio).
 *
 * The history stores the English line. `laserCleanHistoryLine` reads it back into its parts and builds
 * the same sentences in the UI language, so the line is shown in all 13 languages.
 */
import { trFmt, trUi, type AppLanguage } from '../core/i18n';
import { readerUnitsHistoryLine } from '../dxf/unitsText';
import { LC_SUMMARY, laserCleanLogLine, lcCount, lcText } from './laserCleanText';

export interface LaserCleanApplyParts {
  removed: number;
  /** Loose segments merged into contours. */
  joined: number;
  /** Gaps closed with bridge lines (when nothing was merged). */
  bridged: number;
  unitsCorrected: boolean;
  /** Open contours still in the drawing. */
  open: number;
  /** Overlapping lines/arcs still in the drawing (cut twice). */
  overlaps: number;
  /** The leftovers are selected in the drawing. */
  selected: boolean;
  /** Bend lines kept on their own layer (not cut). */
  bends?: number;
}

const S_REMOVED_ONE = 'LASERCLEAN: Removed 1 object.';
const S_REMOVED = 'LASERCLEAN: Removed {count} objects.';
const S_JOINED = 'Joined {count} segment(s) into contours.';
const S_BRIDGED = 'Closed {count} gap(s) with bridge line(s).';
const S_UNITS = 'Corrected the source unit declaration to mm.';
const S_BENDS = 'Kept {count} bend line(s) on their own layer — not cut.';
const S_CLEAN = 'No open contours or overlapping lines are left.';
const S_LEFT = '⚠ Left in the drawing: {open} open contour(s), {overlaps} overlapping line(s)/arc(s).';
const S_SELECTED = 'They are selected so you can find them — Esc clears the selection.';
const S_UNDO = 'Undo with Ctrl+Z.';

/** Every whole-sentence key of the line (the locale catalogs must translate each of them). */
export const LASER_CLEAN_SUMMARY_KEYS: readonly string[] = [S_REMOVED_ONE, S_REMOVED, S_UNITS, S_CLEAN, S_SELECTED, S_UNDO];

/**
 * The Apply line. English keeps the "(s)" wording that MCP, the log and `parseLaserCleanApplySummary` read;
 * the other languages get their own wording for 1 and for more (laserClean:: keys).
 */
export function laserCleanApplySummary(p: LaserCleanApplyParts, lang: AppLanguage = 'en'): string {
  const en = lang === 'en';
  const parts = [p.removed === 1 ? trUi(S_REMOVED_ONE, lang) : trFmt(S_REMOVED, { count: p.removed }, lang)];
  if (p.joined > 0) parts.push(en ? trFmt(S_JOINED, { count: p.joined }) : lcCount(p.joined, ...LC_SUMMARY.joined, lang));
  else if (p.bridged > 0) parts.push(en ? trFmt(S_BRIDGED, { count: p.bridged }) : lcCount(p.bridged, ...LC_SUMMARY.bridged, lang));
  if (p.unitsCorrected) parts.push(trUi(S_UNITS, lang));
  if (p.bends && p.bends > 0) parts.push(en ? trFmt(S_BENDS, { count: p.bends }) : lcCount(p.bends, ...LC_SUMMARY.bends, lang));
  // Never let the studio close on "done" while open contours or double cuts are still there.
  if (p.open === 0 && p.overlaps === 0) parts.push(trUi(S_CLEAN, lang));
  else {
    if (en) parts.push(trFmt(S_LEFT, { open: p.open, overlaps: p.overlaps }));
    else {
      const items = [
        p.open > 0 ? lcCount(p.open, ...LC_SUMMARY.open, lang) : '',
        p.overlaps > 0 ? lcCount(p.overlaps, ...LC_SUMMARY.overlaps, lang) : '',
      ].filter(Boolean);
      parts.push('⚠ ' + lcText(LC_SUMMARY.left, lang, { items: items.join(', ') }));
    }
    if (p.selected) parts.push(trUi(S_SELECTED, lang));
  }
  parts.push(trUi(S_UNDO, lang));
  return parts.join(' ');
}

const LINE_RE = new RegExp(
  '^LASERCLEAN: Removed (?:1 object|(\\d+) objects)\\.' +
    '(?: Joined (\\d+) segment\\(s\\) into contours\\.| Closed (\\d+) gap\\(s\\) with bridge line\\(s\\)\\.)?' +
    '( Corrected the source unit declaration to mm\\.)?' +
    '(?: Kept (\\d+) bend line\\(s\\) on their own layer — not cut\\.)?' +
    '(?: (No open contours or overlapping lines are left\\.)| ⚠ Left in the drawing: (\\d+) open contour\\(s\\), (\\d+) overlapping line\\(s\\)/arc\\(s\\)\\.( They are selected so you can find them — Esc clears the selection\\.)?)' +
    ' Undo with Ctrl\\+Z\\.$',
);

/** The parts of an English summary line, or null for any other text. */
export function parseLaserCleanApplySummary(line: string): LaserCleanApplyParts | null {
  const m = LINE_RE.exec(line);
  if (!m) return null;
  return {
    removed: m[1] === undefined ? 1 : Number(m[1]),
    joined: m[2] === undefined ? 0 : Number(m[2]),
    bridged: m[3] === undefined ? 0 : Number(m[3]),
    unitsCorrected: m[4] !== undefined,
    ...(m[5] === undefined ? {} : { bends: Number(m[5]) }),
    open: m[7] === undefined ? 0 : Number(m[7]),
    overlaps: m[8] === undefined ? 0 : Number(m[8]),
    selected: m[9] !== undefined,
  };
}

/** A LASERCLEAN history line (Apply summary, open, profile saved/deleted) or the unsupported-units warning on open in `lang`, or null for any other line. */
export function laserCleanHistoryLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  // Opening a drawing with unsupported declared units sends the user to Laser Cleanup.
  if (!line.startsWith('LASERCLEAN: ')) return readerUnitsHistoryLine(line, lang);
  if (!line.startsWith('LASERCLEAN: Removed ')) return laserCleanLogLine(line, lang);
  const parts = parseLaserCleanApplySummary(line);
  return parts ? laserCleanApplySummary(parts, lang) : null;
}
