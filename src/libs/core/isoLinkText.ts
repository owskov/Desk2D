import type { Projection2DMode } from '@geom/index';
import { trUi, type AppLanguage } from './i18n';

export function isoCutNotice(lang: AppLanguage): string {
  return trUi('Linked iso views are illustrations and are left out of cutting. To use one as geometry, select it and choose Break link.', lang);
}

/**
 * Every command-line text of ISOLINK (linked iso views) as one template catalog, so the prompts and
 * messages can be shown in every UI language. The English template is also the translation key
 * (`isolink::<template>` in `src/locales/ui/*.json`).
 *
 * Placeholders:
 * - `{mode}`: a projection name (Iso Top …), shown with its translated option-chip label.
 * - `{n|one|other}` (or `{n|one|few|many}` for Polish): a count followed by the right word form;
 *   `{n|}` is just the count (languages that put the word elsewhere).
 * - any other `{name}`: copied unchanged (typed input, numbers, object types).
 */
export const ISOLINK_TEXT = {
  selectPrompt: 'ISOLINK: Select objects to project or a linked iso view (click, or W / C for a window), then Enter:',
  pickOnCanvas: 'ISOLINK: Select objects to project or a linked iso view on the canvas (Esc cancels).',
  pickMore: 'ISOLINK ({n} selected): Click more objects to project or a linked iso view, or press Enter to continue:',
  pickSkipped: 'ISOLINK: {n} object(s) selected ({k} skipped — not objects to project or a linked iso view).',
  pickCannotUse: 'ISOLINK: That {type} cannot be used here — click objects to project or a linked iso view.',
  pickNothingThere: 'ISOLINK: No object there — click objects to project or a linked iso view, or press Enter when done.',
  pickedCount: 'ISOLINK: {n} object(s) selected.',
  pickMoreGeneric: 'ISOLINK {n} object(s) selected — click more or press Enter:',
  windowCorner: 'ISOLINK (Window) Specify opposite corner:',
  crossingCorner: 'ISOLINK (Crossing) Specify opposite corner:',
  noObjectAtClick: 'ISOLINK: No object at click point. Click object or press Enter when done.',
  lockedObject: 'ISOLINK: Object is on a locked layer.',
  pickHowTo: 'ISOLINK: Click objects, type x,y / ALL / L / P / W / C, then press Enter.',
  noSelection: 'ISOLINK: The current selection has no objects to project or a linked iso view. Select objects to project or a linked iso view on the canvas (Esc cancels).',
  modePrompt: 'ISOLINK ({n|original|originals}): Choose projection for the linked view (Enter = Iso Top):',
  placePrompt: 'ISOLINK ({mode}): Click where to place the linked view (Enter = beside the originals):',
  managePrompt: 'ISOLINK ({mode} view, {n|original|originals}):',
  blockedPrompt: 'ISOLINK: Edit undone — the view follows its originals:',
  cylinderPrompt: 'ISOLINK (Cylinder): Radius of the cylinder to wrap the part around <{r}>:',
  switchPrompt: 'ISOLINK (now {mode}): Choose the new projection:',
  addPrompt: 'ISOLINK: Click objects to add as originals (e.g. a new hole), then press Enter:',
  removePrompt: 'ISOLINK: Click originals to remove from the view, then press Enter:',
  addMorePrompt: 'ISOLINK ({n} to add): Click more objects, or press Enter to add them:',
  removeMorePrompt: 'ISOLINK ({n} to remove): Click more objects, or press Enter to remove them:',

  selected: 'ISOLINK: {n|original|originals} selected. Choose a projection — the view stays linked to them.',
  othersIgnored: 'ISOLINK: {n|other selected object|other selected objects} ignored — use Add originals to link them.',
  manageInfo: 'ISOLINK: This linked {mode} view follows {n|original|originals}. Switch projection, add or remove originals, select them, select the whole view, or break the link (Esc = keep as is).',
  cannotProject: 'ISOLINK: The selected objects cannot be projected. Pick lines, arcs, circles, polylines, splines, text or blocks.',
  cannotProjectTypes: 'ISOLINK: The selected objects cannot be projected (unsupported: {types}). Pick lines, arcs, circles, polylines, splines, text or blocks.',
  ghost: 'ISOLINK ({mode}): The linked view of {n|original|originals} follows the mouse. Click to place it. Later edits of the originals update it automatically.',
  ghostSkipped: 'ISOLINK ({mode}): The linked view of {n|original|originals} follows the mouse (skipped: {types}). Click to place it. Later edits of the originals update it automatically.',
  placed: 'ISOLINK ({mode}): Placed a linked view of {n|original|originals}. Edit the originals and the view follows (same Ctrl+Z step); move the whole view freely.',
  originalsGone: 'ISOLINK: The originals no longer exist — nothing was placed.',
  viewGone: 'ISOLINK: The linked view no longer exists.',
  nothingToPlace: 'ISOLINK: Nothing to place.',
  clickToPlace: 'ISOLINK: Click to place the linked view, or press Enter to put it beside the originals.',
  unknownMode: 'ISOLINK: Unknown projection "{input}". Use TOP, LEFT, RIGHT, DIMETRIC, CABINET, CAVALIER or CYLINDER.',
  positiveRadius: 'ISOLINK: Type a positive radius.',
  chooseChip: 'ISOLINK: Choose one of the options (chips), or press Esc.',
  chooseManage: 'ISOLINK: Choose Switch projection, Add originals, Remove originals, Select originals, Select view, Break link or Done.',
  blockNeedsBreak: 'ISOLINK: Break the link before putting an iso view in a block. Its lines can then be cut.',
  partialOutline: 'ISOLINK: Only some edges of an outline are linked, so they stay separate. Add the other edges as originals to join them.',
  modelOnly: 'ISOLINK: Create linked views in model space. Exit BEDIT or TRACE first.',
  staysLinked: 'ISOLINK: The view stays linked.',
  removeHighlighted: 'ISOLINK: {n|original of the view is|originals of the view are} highlighted. Click the ones to remove.',
  noOriginalThere: 'ISOLINK: No original of this view there — click an original (highlighted after Select originals), or press Enter.',
  noNewThere: 'ISOLINK: No new object there — click an object that is not yet an original, or press Enter.',
  clickOnCanvas: 'ISOLINK: Click objects on the canvas, then press Enter (or Apply).',
  selectedOriginals: 'ISOLINK: Selected the {n|original|originals} of the view.',
  selectedView: 'ISOLINK: Selected the {n|object|objects} of the view. Use Move to put the view elsewhere — it stays linked.',
  broken: 'ISOLINK: Link broken — {n|object of the view is|objects of the view are} now ordinary geometry you can edit freely (Ctrl+Z links them again).',
  nothingChosen: 'ISOLINK: Nothing chosen — the originals are unchanged.',
  nothingChanged: 'ISOLINK: Nothing changed.',
  added: 'ISOLINK: Added {n|original|originals} — the view now follows {total|original|originals}.',
  removed: 'ISOLINK: Removed {n|original|originals} — the view now follows {total|original|originals}.',
  switched: 'ISOLINK: The linked view is now {mode} — it stays linked and in place.',
  refusedOwn: 'ISOLINK: Not added — {n|object belongs|objects belong} to this view itself.',
  refusedLoop: 'ISOLINK: Not added — {n|object belongs|objects belong} to a view made from this one (that would be a loop).',
  refusedUnprojectable: 'ISOLINK: Not added — {n|object|objects} cannot be projected.',
  refusedNotOriginal: 'ISOLINK: Not removed — none of those objects is an original of this view.',
  refusedLastOriginal: 'ISOLINK: Not removed — a linked view needs at least one original. Choose Break link, or delete the view.',

  blocked: 'ISOLINK: Edit undone — this iso view follows its originals. Edit the originals instead, or select the view and choose Switch projection, Add/remove originals or Break link (Power Edit tab > Linked Iso View).',
  copyPlain: 'ISOLINK: {n|copied object is|copied objects are} ordinary geometry — only the original iso view stays linked.',
  sourcesDeleted: 'ISOLINK: All originals of a linked iso view were deleted, so the view was removed too (Ctrl+Z restores both).',
  viewDeleted: 'ISOLINK: Linked iso view deleted. Its originals are unchanged.',
  originalsDropped: 'ISOLINK: The linked iso view was updated too — {n|deleted original is|deleted originals are} no longer shown.',
  dimOnView: 'ISOLINK: This dimension is on a linked iso view, so it shows the drawn (projected) length, not the true length of the part.',
  exportPlain: 'ISOLINK: Linked iso views are written as plain lines — the link is kept only in the Desk2D (.f2d) file.',
  explodeHint: 'ISOLINK: This is part of a linked iso view — choose Break link (Linked Iso View) to turn it into ordinary lines.',
  notInView: 'ISOLINK: The new object is not in the linked iso view — select the view and choose Add originals to include it.',
  cycle: 'ISOLINK: Two linked iso views use each other as originals, so they are not updated. Break one of the links.',
} as const;

export type IsoLinkTextId = keyof typeof ISOLINK_TEXT;

/** Projection name of a link as shown in ISOLINK texts and the Properties panel (same words as its option chips). */
export const ISOLINK_MODE_LABEL: Record<Projection2DMode, string> = {
  'iso-top': 'Iso Top', 'iso-left': 'Iso Left', 'iso-right': 'Iso Right', dimetric: 'Dimetric',
  cabinet: 'Cabinet', cavalier: 'Cavalier', cylinder: 'Cylinder',
};

/** Projection names as shown in ISOLINK texts (same words as its option chips). */
export const ISOLINK_MODE_NAMES = ['Iso Top', 'Iso Left', 'Iso Right', 'Dimetric', 'Cabinet', 'Cavalier', 'Cylinder'] as const;

type Params = Readonly<Record<string, string | number>>;
const PLACEHOLDER = /\{(\w+)((?:\|[^|}]*)*)\}/g;

function pluralForm(n: number, forms: readonly string[], lang: AppLanguage): string {
  if (forms.length >= 3 && lang === 'pl') {
    if (n === 1) return forms[0];
    const d = n % 10;
    const h = n % 100;
    return d >= 2 && d <= 4 && (h < 12 || h > 14) ? forms[1] : forms[2];
  }
  return n === 1 ? forms[0] : forms[forms.length - 1];
}

function render(template: string, params: Params, lang: AppLanguage): string {
  return template.replace(PLACEHOLDER, (match, name: string, formsRaw: string) => {
    const value = params[name];
    if (value === undefined) return match;
    if (formsRaw) {
      const form = pluralForm(Number(value), formsRaw.slice(1).split('|'), lang);
      return form ? `${value} ${form}` : String(value);
    }
    if (name === 'mode' && lang !== 'en') return trUi(String(value), lang, 'option');
    return String(value);
  });
}

/** English text of one ISOLINK message (what the engine logs and stores in prompts). */
export function isoLinkText(id: IsoLinkTextId, params: Params = {}): string {
  return render(ISOLINK_TEXT[id], params, 'en');
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

let compiled: { template: string; re: RegExp; names: string[] }[] | null = null;

function compile() {
  if (compiled) return compiled;
  const modes = ISOLINK_MODE_NAMES.map(escapeRe).join('|');
  compiled = Object.values(ISOLINK_TEXT).map((template) => {
    const names: string[] = [];
    let re = '';
    let last = 0;
    for (const m of template.matchAll(PLACEHOLDER)) {
      re += escapeRe(template.slice(last, m.index));
      names.push(m[1]);
      if (m[2]) {
        const forms = m[2].slice(1).split('|').sort((a, b) => b.length - a.length).map(escapeRe);
        re += `(\\d+) (?:${forms.join('|')})`;
      } else if (m[1] === 'mode') {
        re += `(${modes})`;
      } else {
        re += '(.+?)';
      }
      last = (m.index ?? 0) + m[0].length;
    }
    re += escapeRe(template.slice(last));
    return { template, re: new RegExp(`^${re}$`, 's'), names };
  });
  return compiled;
}

/**
 * ISOLINK messages about something that changed or is missing in the drawing (a deleted original, a new hole that is
 * not in the view, a plain copy, views that are not updated). They are shown on the drawing as well as in the history.
 */
const ON_DRAWING: readonly IsoLinkTextId[] = ['sourcesDeleted', 'originalsDropped', 'notInView', 'copyPlain', 'cycle', 'partialOutline'];

/** True when this ISOLINK line (English, as logged) is one of the messages shown on the drawing. */
export function isoLinkShowsOnDrawing(line: string): boolean {
  if (!line.startsWith('ISOLINK')) return false;
  const all = compile();
  const ids = Object.keys(ISOLINK_TEXT) as IsoLinkTextId[];
  return ON_DRAWING.some((id) => all[ids.indexOf(id)].re.test(line));
}

/** ISOLINK prompt or log line in `lang`, or null when the line is not an ISOLINK text or has no translation. */
export function isoLinkDisplayText(line: string, lang: AppLanguage): string | null {
  if (lang === 'en' || !line.startsWith('ISOLINK')) return null;
  for (const { template, re, names } of compile()) {
    const m = re.exec(line);
    if (!m) continue;
    const translated = trUi(template, lang, 'isolink');
    if (translated === template) return null;
    const params: Record<string, string> = {};
    names.forEach((name, i) => { params[name] = m[i + 1]; });
    return render(translated, params, lang);
  }
  return null;
}
