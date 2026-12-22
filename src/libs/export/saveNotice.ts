import { appLanguageTag, formatUi, tUi, type AppLanguage } from '@core/i18n';

export const paletteNotice = 'TrueColor mapped to indexed colors';
/** Log-only note: empty layers from the default drawing template that keep their default color. Not a loss on screen. */
export const standardPaletteNotice = 'TrueColor mapped to indexed colors on empty standard layers';

/** A layer whose color has no exact DWG palette match: its color before the save and the DWG color (ACI) it gets. */
export interface PaletteLayer {
  name: string;
  from: string;
  to: number;
}

interface PaletteDetail {
  layers: PaletteLayer[];
  objects: number;
  empty: PaletteLayer[];
}

const quote = (name: string) => JSON.stringify(name);
const colorText = (color: string) => (/^#[0-9a-f]{3,8}$/.test(color) ? color : '?');
const layerItems = (layers: readonly PaletteLayer[]) => layers.map(l => quote(l.name) + ' ' + colorText(l.from) + ' → ACI ' + l.to).join(', ');

/** The palette notice, e.g. `TrueColor mapped to indexed colors (layer "A" #58a6ff → ACI 4; 2 objects; empty layer "B" #123457 → ACI 160)`.
 *  `layers` hold objects. `empty` are the user's own layers without objects: created by the user, or a standard layer
 *  whose color the user changed. Untouched empty standard layers go in {@link standardPaletteNote} instead. */
export function paletteNote(layers: readonly PaletteLayer[], objects: number, empty: readonly PaletteLayer[] = []): string {
  const parts = [];
  if (layers.length) parts.push((layers.length === 1 ? 'layer ' : 'layers ') + layerItems(layers));
  if (objects) parts.push(objects + (objects === 1 ? ' object' : ' objects'));
  if (empty.length) parts.push((empty.length === 1 ? 'empty layer ' : 'empty layers ') + layerItems(empty));
  return parts.length ? paletteNotice + ' (' + parts.join('; ') + ')' : paletteNotice;
}

/** e.g. `TrueColor mapped to indexed colors on empty standard layers ("DIMENSIONS" #38bdf8 → ACI 4, "CENTER" #f87171 → ACI 1)`. */
export function standardPaletteNote(layers: readonly PaletteLayer[]): string {
  return standardPaletteNotice + ' (' + layerItems(layers) + ')';
}

const isPalette = (note: string) => note === paletteNotice || note.startsWith(paletteNotice + ' (');

const STRING = String.raw`"(?:[^"\\]|\\.)*"`;
const LAYER = STRING + String.raw` (?:#[0-9a-f]{3,8}|\?) → ACI \d+`;
const LAYERS = `(${LAYER}(?:, ${LAYER})*)`;
const SEGMENT = new RegExp(String.raw`^(?:layers? ${LAYERS}|(\d+) objects?|empty layers? ${LAYERS})(?:; |$)`);
const LAYER_ITEM = new RegExp(String.raw`(${STRING}) (#[0-9a-f]{3,8}|\?) → ACI (\d+)`, 'g');
const STANDARD = new RegExp('^' + standardPaletteNotice + String.raw` \(${LAYERS}\)$`);

function layerList(text: string): PaletteLayer[] {
  return [...text.matchAll(LAYER_ITEM)].map(item => ({ name: JSON.parse(item[1]), from: item[2], to: Number(item[3]) }));
}

function paletteParts(note: string): PaletteDetail | null {
  if (!note.startsWith(paletteNotice + ' (') || !note.endsWith(')')) return null;
  let rest = note.slice(paletteNotice.length + 2, -1);
  const detail: PaletteDetail = { layers: [], objects: 0, empty: [] };
  try {
    while (rest) {
      const m = SEGMENT.exec(rest);
      if (!m) return null;
      if (m[1]) detail.layers = layerList(m[1]);
      else if (m[2]) detail.objects = Number(m[2]);
      else detail.empty = layerList(m[3]);
      rest = rest.slice(m[0].length);
    }
  } catch {
    return null;
  }
  return detail.layers.length || detail.objects || detail.empty.length ? detail : null;
}

function standardParts(note: string): PaletteLayer[] | null {
  const m = STANDARD.exec(note);
  if (!m) return null;
  try {
    return layerList(m[1]);
  } catch {
    return null;
  }
}

/** "A, B and C" in the UI language. */
function joinAnd(items: readonly string[], lang: AppLanguage) {
  if (items.length <= 1) return items.join('');
  try {
    return new Intl.ListFormat(appLanguageTag(lang), { style: 'long', type: 'conjunction' }).format(items);
  } catch {
    return items.join(', ');
  }
}

const say = (key: string, lang: AppLanguage, vars: Record<string, string | number> = {}) => formatUi(tUi(key, lang), vars);

/** `"A" (#58a6ff → cyan (ACI 4))`. ACI 1–7 have names. */
function layerText(l: PaletteLayer, lang: AppLanguage) {
  const aci = l.to >= 1 && l.to <= 7 ? say('dwgPalette.aci.' + l.to, lang) + ' (ACI ' + l.to + ')' : 'ACI ' + l.to;
  return '"' + l.name + '" (' + (l.from === '?' ? '' : l.from + ' → ') + aci + ')';
}

/** The command history lists every layer. The notice on screen lists up to four, else three and "2 more (see the command history)". */
function layerNames(layers: readonly PaletteLayer[], lang: AppLanguage, all: boolean) {
  const items = layers.map(l => layerText(l, lang));
  if (all || items.length <= 4) return joinAnd(items, lang);
  return joinAnd([...items.slice(0, 3), say('dwgPalette.more', lang, { n: items.length - 3 })], lang);
}

/**
 * Why colors change and what changes, e.g. "DWG has only 256 fixed colors, so the nearest color is used for layer "A"
 * (#58a6ff → cyan (ACI 4)) and 2 objects. Empty layers also get the nearest color: "B" (#123457 → ACI 160)."
 */
function describePalette(d: PaletteDetail, lang: AppLanguage, all: boolean) {
  const items: string[] = [];
  if (d.layers.length) {
    items.push(say(d.layers.length === 1 ? 'dwgPalette.layer.one' : 'dwgPalette.layer.many', lang, { list: layerNames(d.layers, lang, all) }));
  }
  if (d.objects) items.push(say(d.objects === 1 ? 'dwgPalette.objects.one' : 'dwgPalette.objects.many', lang, { n: d.objects }));
  const sentences: string[] = [];
  if (items.length) sentences.push(say('dwgPalette.used', lang, { items: joinAnd(items, lang) }));
  if (d.empty.length) {
    sentences.push(say(items.length ? 'dwgPalette.emptyAlso' : 'dwgPalette.emptyOnly', lang, { list: layerNames(d.empty, lang, all) }));
  }
  return sentences.join(' ');
}

const danishNotes: Record<string, string> = {
  [paletteNotice]: 'Lag- eller objektfarver er tilpasset DWG-farvepaletten',
  'Custom properties omitted': 'Brugerdefinerede egenskaber er udeladt',
  'Drawing metadata omitted': 'Tegningens metadata er udeladt',
  'Parametric data omitted': 'Parametriske data er udeladt',
};

export function saveDetail(note: string, lang: AppLanguage): string {
  const palette = paletteParts(note);
  if (palette) return say('dwgPalette.log', lang, { text: describePalette(palette, lang, true) });
  const standard = standardParts(note);
  if (standard) return say('dwgPalette.log', lang, { text: say('dwgPalette.standard', lang, { list: layerNames(standard, lang, true) }) });
  if (lang !== 'da') return note;
  if (Object.hasOwn(danishNotes, note)) return danishNotes[note];
  return note.replace(/^Objects omitted /, 'Udeladte objekter ')
    .replace(/^Converted to plain geometry /, 'Omregnet til simpel geometri ')
    .replace(/^The grips and other Desk2D block data of (.+) were too large to store and are not in the file \(geometry and fields are\)\.$/,
      'Greb og øvrige blokdata for $1 var for store og er udeladt. Geometri og felter er med.')
    .replaceAll('layout viewport(s) are kept for reopening in Desk2D but are not native DWG viewports yet — other CAD programs show those layouts without them',
      'layoutvisninger kan genåbnes i Desk2D, men vises ikke i andre CAD-programmer')
    .replace('without their frozen-layer lists / layer overrides, which were too large to store', 'uden lagindstillinger, der var for store til at gemme')
    .replace('layout viewport(s) were too large to store and are not in the file', 'layoutvisninger var for store og er udeladt');
}

interface Copy {
  fileName: string;
  notices: readonly string[];
  pendingBlock: boolean;
}

export function copyWarning(copies: readonly Copy[], lang: AppLanguage, options: {
  zip?: boolean;
  closing?: boolean;
  snapshot?: boolean;
  /** The copy for the command history: the palette detail lines there already list every change, so the palette sentence is left out. */
  log?: boolean;
} = {}): string {
  const da = lang === 'da';
  const lines: string[] = [];
  if (options.zip) {
    const list = copies.length <= 2 ? copies.map(c => c.fileName).join(', ')
      : copies.length + (da ? ' tegninger' : ' drawings');
    lines.push('ZIP · ' + list + '.');
  }
  const palette = copies.filter(c => c.notices.some(isPalette));
  if (palette.length && !options.log) {
    const detail = palette.length === 1 ? palette[0].notices.map(paletteParts).find(Boolean) : null;
    lines.push((palette.length === 1 ? say('dwgPalette.file', lang, { file: palette[0].fileName }) : say('dwgPalette.files', lang))
      + ' ' + (detail ? describePalette(detail, lang, false) : say('dwgPalette.mayChange', lang)));
  }
  const block = copies.some(c => c.pendingBlock);
  if (block) lines.push(da ? 'Ugemte blokændringer er ikke med. Gem blokken (BSAVE), og gem tegningen igen.'
    : 'Pending block edits are excluded. Save the block (BSAVE), then save the drawing again.');
  if (copies.some(c => c.notices.some(n => !isPalette(n)))) {
    lines.push(da ? 'Indhold er ændret eller udeladt. Se kommandologgen.'
      : 'Content was changed or omitted. See the command history.');
  }
  if (options.snapshot) lines.push(da ? 'Kopien viser et tidligere trin. Gem igen.' : 'This is an earlier snapshot. Save again.');
  if (copies.some(c => c.notices.length)) {
    lines.push(da ? 'Gem også som .f2d for at bevare Desk2D-data.' : 'Also save as .f2d to retain Desk2D data.');
  }
  if (options.closing) lines.push(da ? 'Fanerne er stadig åbne, fordi ikke alt er gemt.' : 'Tabs remain open because some changes are unsaved.');
  return lines.join(' ');
}

export function interruptedSave(lang: AppLanguage, browser: boolean) {
  const da = lang === 'da';
  const message = da ? 'Filvalget blev afbrudt. Der blev ikke gemt.' : 'File selection was interrupted. Nothing was saved.';
  if (!browser) return message;
  return message + (da
    ? ' Prøv igen, eller hent en kopi med DWG-knappen eller Eksport → Gem .f2d.'
    : ' Retry or download a copy using the DWG button or Output → Save .f2d.');
}