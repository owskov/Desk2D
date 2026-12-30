import { exchangeIssues } from '@core/cadExchangeGeometry';
import { appLanguageTag, formatUi, trBi, tUi, type AppLanguage } from '@core/i18n';
import { translateTitleFieldNote } from '@core/titleBlockFile';
import { MAX_DRAWING_ZIP_BYTES } from './drawingZip';

const SAVE_ALL_ZIP_TOO_LARGE = 'SAVEALL: Nothing was saved. Together the {count} drawings would make a ZIP file of {size} MB, and Desk2D opens ZIP files of at most {max} MB. Save them in smaller groups: close some tabs and use Save All again, or save each drawing with Save As….';
const SAVE_ALL_ZIP_TOO_LARGE_FOLDER = 'SAVEALL: Nothing was saved. Together the {count} drawings would make a ZIP file of {size} MB, and Desk2D opens ZIP files of at most {max} MB. Save them as separate files with Save All to Folder…, or in smaller groups: close some tabs and use Save All again.';

/** oversaet-rest-app-01: the save notices in every UI language (catalog keys under "app.history::", English as the key). */
const say2 = (english: string, lang: AppLanguage, vars: Record<string, string | number> = {}) =>
  formatUi(tUi('app.history::' + english, lang, english), vars);

export const paletteNotice = 'TrueColor mapped to indexed colors';
/**
 * Log-only note: colors chosen in Desk2D that have no exact DWG palette match. Desk2D keeps them exactly (DESK2D_COLOR
 * XDATA); other programs show the nearest palette color. Not a loss.
 */
export const exactPaletteNotice = 'TrueColor kept for Desk2D, indexed colors for other programs';
/** Log-only note: empty layers from the default drawing template that keep their default color. Not a loss on screen. */
export const standardPaletteNotice = 'TrueColor mapped to indexed colors on empty standard layers';

/** e.g. `Wire connections not kept (2)`: connections a DWG save cannot bring back on open (wireNetExchange.ts). */
export function wireLossNote(count: number): string {
  return 'Wire connections not kept (' + count + ')';
}
const wireLossCount = (note: string) => Number(/^Wire connections not kept \((\d+)\)$/.exec(note)?.[1] ?? 0);

/** Objects marked Annotative lose that setting in DWG (the drawing keeps their current size). */
export function annotativeLossNote(count: number): string {
  return 'Annotative setting not kept (' + count + ')';
}
const annotativeLossCount = (note: string) => Number(/^Annotative setting not kept \((\d+)\)$/.exec(note)?.[1] ?? 0);

/** e.g. `XREFs saved as blocks (6)` (dwg-xref-tab-01): Desk2D opens them again as XREFs, other programs show blocks. */
export function xrefBlocksNote(count: number): string {
  return 'XREFs saved as blocks (' + count + ')';
}
const xrefBlocksCount = (note: string) => Number(/^XREFs saved as blocks \((\d+)\)$/.exec(note)?.[1] ?? 0);

/** e.g. `Arrays saved as separate objects (2)` (dwg-moenster-advarsel-01): arrays the file cannot open as arrays again. */
export function arrayLossNote(count: number): string {
  return 'Arrays saved as separate objects (' + count + ')';
}
const arrayLossCount = (note: string) => Number(/^Arrays saved as separate objects \((\d+)\)$/.exec(note)?.[1] ?? 0);

/**
 * e.g. `PDF underlays left out (2: plan.pdf, el.pdf)` (underlag-i-dxf-01): DWG leaves PDF underlays out instead of
 * writing them as loose lines among the user's own. Only file names, never a folder.
 */
export function pdfUnderlayLossNote(names: readonly string[], count = names.length): string {
  return 'PDF underlays left out (' + count + ': ' + names.join(', ') + ')';
}
const pdfUnderlayLoss = (note: string): { n: number; names: string } | null => {
  const m = /^PDF underlays left out \((\d+): (.*)\)$/s.exec(note);
  return m ? { n: Number(m[1]), names: m[2] } : null;
};

/**
 * e.g. `Block clips not read (2: Door, Stair)` (blok-beskaering-01): copies the opened file clipped, whose clip could not
 * be read. They are saved whole; the save asks first.
 */
export function blockClipLossNote(names: readonly string[]): string {
  return 'Block clips not read (' + names.length + ': ' + [...new Set(names)].join(', ') + ')';
}
const blockClipLoss = (note: string): { n: number; names: string } | null => {
  const m = /^Block clips not read \((\d+): (.*)\)$/s.exec(note);
  return m ? { n: Number(m[1]), names: m[2] } : null;
};
/** The sentence for clips a save cannot keep, in the UI language (also asked before a DXF save). */
export function blockClipLossSentence(names: readonly string[], lang: AppLanguage): string {
  const unique = [...new Set(names)];
  return say(names.length === 1 ? 'blockClip.lost.one' : 'blockClip.lost.many', lang, { n: names.length, names: unique.join(', ') });
}

/**
 * e.g. `Images left out (1: scan.png)` (billede-i-dxf-01): Desk2D's DWG has no IMAGE, so it leaves pictures out
 * instead of writing a frame among the user's own lines. Only file names, never a folder.
 */
export function imageLossNote(names: readonly string[], count = names.length): string {
  return 'Images left out (' + count + ': ' + names.join(', ') + ')';
}
const imageLoss = (note: string): { n: number; names: string } | null => {
  const m = /^Images left out \((\d+): (.*)\)$/s.exec(note);
  return m ? { n: Number(m[1]), names: m[2] } : null;
};

/** Log-only note, e.g. `Arrays kept for Desk2D (3)`: Desk2D opens them as arrays again, other programs see the objects. Not a loss. */
export function arraysKeptNote(count: number): string {
  return 'Arrays kept for Desk2D (' + count + ')';
}
const arraysKeptCount = (note: string) => Number(/^Arrays kept for Desk2D \((\d+)\)$/.exec(note)?.[1] ?? 0);

/**
 * e.g. `External references saved as empty blocks (2: grund.dwg, el.dwg)` (gns-lag-blokke-01): references read from a
 * DXF (BLOCK 70 bit 4) are written to DWG as empty ordinary blocks, so the DWG loses the link. DXF and .f2d keep it.
 */
export function xrefLinksLostNote(names: readonly string[]): string {
  return 'External references saved as empty blocks (' + names.length + ': ' + names.join(', ') + ')';
}
const xrefLinksLost = (note: string): { n: number; names: string } | null => {
  const m = /^External references saved as empty blocks \((\d+): (.*)\)$/s.exec(note);
  return m ? { n: Number(m[1]), names: m[2] } : null;
};
const xrefLinksSentence = (l: { n: number; names: string }, lang: AppLanguage) =>
  say(l.n === 1 ? 'dwgAsk.xrefLinks.one' : 'dwgAsk.xrefLinks.many', lang, { n: l.n, names: l.names });

/**
 * e.g. `Linetypes saved without their text or shapes (2: GAS_LINE, ZIGZAG)` (linjetyper-bevares-01): a DXF the drawing
 * came from keeps them, a DWG save writes them as before, as lines without the text or shapes. DXF and .f2d keep them.
 */
export function complexLinetypeLossNote(names: readonly string[]): string {
  return 'Linetypes saved without their text or shapes (' + names.length + ': ' + names.join(', ') + ')';
}
const complexLinetypeLoss = (note: string): { n: number; names: string } | null => {
  const m = /^Linetypes saved without their text or shapes \((\d+): (.*)\)$/s.exec(note);
  return m ? { n: Number(m[1]), names: m[2] } : null;
};
const complexLinetypeSentence = (l: { n: number; names: string }, lang: AppLanguage) =>
  say(l.n === 1 ? 'complexLinetypes.dwgAsk.one' : 'complexLinetypes.dwgAsk.many', lang, { n: l.n, names: l.names });

/** e.g. `Parametric data omitted (constraints × 10, variables × 2)`: a DWG file keeps only the solved geometry. */
export function parametricLossNote(constraints: number, variables: number): string {
  const parts = [...(constraints ? ['constraints × ' + constraints] : []), ...(variables ? ['variables × ' + variables] : [])];
  return 'Parametric data omitted (' + parts.join(', ') + ')';
}
/** The counts in a parametric note. The older note without counts gives null (it is said as "other Desk2D data"). */
function parametricParts(note: string): { constraints: number; variables: number } | null {
  const m = /^Parametric data omitted \((.+)\)$/.exec(note);
  if (!m) return null;
  const constraints = Number(/constraints × (\d+)/.exec(m[1])?.[1] ?? 0);
  const variables = Number(/variables × (\d+)/.exec(m[1])?.[1] ?? 0);
  return constraints || variables ? { constraints, variables } : null;
}

/** DWG R2000 writes these objects as loose lines, fills and text, so they can no longer be edited as such. */
export const loweredNotice = 'Converted to plain geometry';

/** e.g. `Converted to plain geometry (dimension × 3, hatch × 1)`: the count per Desk2D object type. */
export function loweredNote(counts: Readonly<Record<string, number>>): string {
  return loweredNotice + ' (' + Object.entries(counts).map(([type, n]) => type + ' × ' + n).join(', ') + ')';
}

interface Lowered { type: string; count: number }
const LOWERED = new RegExp('^' + loweredNotice + String.raw` \(([a-z0-9]+ × \d+(?:, [a-z0-9]+ × \d+)*)\)$`, 'i');

function loweredParts(note: string): Lowered[] | null {
  const m = LOWERED.exec(note);
  return m ? m[1].split(', ').map(item => {
    const [type, n] = item.split(' × ');
    return { type, count: Number(n) };
  }) : null;
}

/** Object types named in the notice. Anything else is counted as "other objects". */
const LOWERED_NAMES = new Set(['dimension', 'arclengthdimension', 'joggeddimension', 'brokendimension', 'inspectiondimension',
  'hatch', 'leader', 'table', 'spline']);

/** `3 dimensions and 1 hatch`, each type once, the named types first. */
function loweredList(items: readonly Lowered[], lang: AppLanguage) {
  const counts = new Map<string, number>();
  for (const { type, count } of items) {
    const key = LOWERED_NAMES.has(type.toLowerCase()) ? type.toLowerCase() : 'other';
    counts.set(key, (counts.get(key) ?? 0) + count);
  }
  // Only unnamed types: "2 objects", not "2 other objects".
  if (counts.size === 1 && counts.has('other')) {
    counts.set('object', counts.get('other')!);
    counts.delete('other');
  }
  const order = [...LOWERED_NAMES, 'other', 'object'].filter(k => counts.has(k));
  return joinAnd(order.map(k => {
    const n = counts.get(k)!;
    return say('dwgLowered.' + k + (n === 1 ? '.one' : '.many'), lang, { n });
  }), lang);
}

const loweredTotal = (items: readonly Lowered[]) => items.reduce((sum, i) => sum + i.count, 0);

/** The lowered objects of a file, or null if its DWG save lowered nothing. */
const loweredOf = (c: { notices: readonly string[] }) => c.notices.map(loweredParts).find(Boolean) ?? null;

/** True if the save of this file wrote objects as loose geometry, so a native (.f2d) or DXF copy keeps them editable. */
export function hasLoweredObjects(notices: readonly string[]): boolean {
  return notices.some(n => loweredParts(n) !== null);
}

/** A layer whose color has no exact DWG palette match: its color before the save and the DWG color (ACI) it gets. */
export interface PaletteLayer {
  name: string;
  from: string;
  to: number;
}

/** Objects with their own color (not by layer): how many have this color, and the DWG color they get. */
export interface PaletteObjects {
  count: number;
  from: string;
  to: number;
}

interface PaletteDetail {
  layers: PaletteLayer[];
  /** Per color. A note with only a count (older form) gives one entry with from '?'. */
  objects: PaletteObjects[];
  empty: PaletteLayer[];
}

const quote = (name: string) => JSON.stringify(name);
const colorText = (color: string) => (/^#[0-9a-f]{3,8}$/.test(color) ? color : '?');
const layerItems = (layers: readonly PaletteLayer[]) => layers.map(l => quote(l.name) + ' ' + colorText(l.from) + ' → ACI ' + l.to).join(', ');

const objectItems = (objects: readonly PaletteObjects[]) => objects.map(o => o.count + ' × ' + colorText(o.from) + ' → ACI ' + o.to).join(', ');

/** The palette notice, e.g. `TrueColor mapped to indexed colors (layer "A" #58a6ff → ACI 4; objects 2 × #123457 → ACI 160; empty layer "B" #123457 → ACI 160)`.
 *  `layers` hold objects. `empty` are the user's own layers without objects: created by the user, or a standard layer
 *  whose color the user changed. Untouched empty standard layers go in {@link standardPaletteNote} instead. */
export function paletteNote(layers: readonly PaletteLayer[], objects: number | readonly PaletteObjects[], empty: readonly PaletteLayer[] = []): string {
  const parts = [];
  if (layers.length) parts.push((layers.length === 1 ? 'layer ' : 'layers ') + layerItems(layers));
  if (typeof objects === 'number') {
    if (objects) parts.push(objects + (objects === 1 ? ' object' : ' objects'));
  } else if (objects.length) {
    parts.push('objects ' + objectItems(objects));
  }
  if (empty.length) parts.push((empty.length === 1 ? 'empty layer ' : 'empty layers ') + layerItems(empty));
  return parts.length ? paletteNotice + ' (' + parts.join('; ') + ')' : paletteNotice;
}

/** e.g. `TrueColor kept for Desk2D, indexed colors for other programs (layer "A" #58a6ff → ACI 4)`. */
export function exactPaletteNote(layers: readonly PaletteLayer[], objects: readonly PaletteObjects[]): string {
  return paletteNote(layers, objects).replace(paletteNotice, exactPaletteNotice);
}

/** True for the note of colors Desk2D keeps exactly: other programs show the nearest palette color. */
export const isExactPaletteNote = (note: string) => note.startsWith(exactPaletteNotice + ' (');

/** e.g. `TrueColor mapped to indexed colors on empty standard layers ("DIMENSIONS" #38bdf8 → ACI 4, "CENTER" #f87171 → ACI 1)`. */
export function standardPaletteNote(layers: readonly PaletteLayer[]): string {
  return standardPaletteNotice + ' (' + layerItems(layers) + ')';
}

/** True for the palette loss note: colors from the file itself that DWG R2000 can only store as indexed colors. */
export const isPalette = (note: string) => note === paletteNotice || note.startsWith(paletteNotice + ' (');

/** Said once per drawing after a DWG save that keeps Desk2D's exact colors: other programs show the nearest ones. */
export function othersNearestNote(fileName: string, lang: AppLanguage): string {
  return say('dwgPalette.othersNearest', lang, { file: fileName });
}

const STRING = String.raw`"(?:[^"\\]|\\.)*"`;
const LAYER = STRING + String.raw` (?:#[0-9a-f]{3,8}|\?) → ACI \d+`;
const LAYERS = `(${LAYER}(?:, ${LAYER})*)`;
const OBJECT = String.raw`\d+ × (?:#[0-9a-f]{3,8}|\?) → ACI \d+`;
const SEGMENT = new RegExp(String.raw`^(?:layers? ${LAYERS}|(\d+) objects?|empty layers? ${LAYERS}|objects (${OBJECT}(?:, ${OBJECT})*))(?:; |$)`);
const OBJECT_ITEM = /(\d+) × (#[0-9a-f]{3,8}|\?) → ACI (\d+)/g;
const LAYER_ITEM = new RegExp(String.raw`(${STRING}) (#[0-9a-f]{3,8}|\?) → ACI (\d+)`, 'g');
const STANDARD = new RegExp('^' + standardPaletteNotice + String.raw` \(${LAYERS}\)$`);

function layerList(text: string): PaletteLayer[] {
  return [...text.matchAll(LAYER_ITEM)].map(item => ({ name: JSON.parse(item[1]), from: item[2], to: Number(item[3]) }));
}

function paletteParts(note: string): PaletteDetail | null {
  if (!note.startsWith(paletteNotice + ' (') || !note.endsWith(')')) return null;
  let rest = note.slice(paletteNotice.length + 2, -1);
  const detail: PaletteDetail = { layers: [], objects: [], empty: [] };
  try {
    while (rest) {
      const m = SEGMENT.exec(rest);
      if (!m) return null;
      if (m[1]) detail.layers = layerList(m[1]);
      else if (m[2]) detail.objects = [{ count: Number(m[2]), from: '?', to: 0 }];
      else if (m[3]) detail.empty = layerList(m[3]);
      else detail.objects = [...m[4].matchAll(OBJECT_ITEM)].map(o => ({ count: Number(o[1]), from: o[2], to: Number(o[3]) }));
      rest = rest.slice(m[0].length);
    }
  } catch {
    return null;
  }
  return detail.layers.length || detail.objects.length || detail.empty.length ? detail : null;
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

/** `#58a6ff → cyan (ACI 4)`. ACI 1–7 have names. */
function colorChange(from: string, to: number, lang: AppLanguage) {
  const aci = to >= 1 && to <= 7 ? say('dwgPalette.aci.' + to, lang) + ' (ACI ' + to + ')' : 'ACI ' + to;
  return (from === '?' ? '' : from + ' → ') + aci;
}

/** `"A" (#58a6ff → cyan (ACI 4))`. */
const layerText = (l: PaletteLayer, lang: AppLanguage) => '"' + l.name + '" (' + colorChange(l.from, l.to, lang) + ')';

/** `2 objects (#123457 → ACI 160)`; a count without colors (older note) is just `2 objects`. */
function objectText(o: PaletteObjects, lang: AppLanguage) {
  const n = say(o.count === 1 ? 'dwgPalette.objects.one' : 'dwgPalette.objects.many', lang, { n: o.count });
  return o.from === '?' ? n : n + ' (' + colorChange(o.from, o.to, lang) + ')';
}

/** How much of each list the notice on screen (which grows with its text) shows: everything up to `all` items, else
 *  `shown` and "3 more (see the command history)". The command history (`Infinity`) lists everything. One file: up to
 *  ten. Several files in one save: up to four per list and file, so the notice stays readable. */
interface Room { all: number; shown: number }
const FULL: Room = { all: Infinity, shown: Infinity };
const ONE_FILE: Room = { all: 10, shown: 8 };
const PER_FILE: Room = { all: 4, shown: 3 };
function names(items: readonly string[], lang: AppLanguage, room: Room) {
  if (items.length <= room.all) return joinAnd(items, lang);
  return joinAnd([...items.slice(0, room.shown), say('dwgPalette.more', lang, { n: items.length - room.shown })], lang);
}
const layerNames = (layers: readonly PaletteLayer[], lang: AppLanguage, room: Room) => names(layers.map(l => layerText(l, lang)), lang, room);

/**
 * Why colors change and what changes, one sentence per kind, e.g. "DWG has only 256 fixed colors, so the nearest color
 * is used for layer "A" (#58a6ff → cyan (ACI 4)). Objects with their own color also get the nearest color: 2 objects
 * (#123457 → ACI 160). Empty layers also get the nearest color: "B" (#123457 → ACI 160)."
 */
function describePalette(d: PaletteDetail, lang: AppLanguage, room: Room) {
  const sentences: string[] = [];
  if (d.layers.length) {
    sentences.push(say('dwgPalette.used', lang, {
      items: say(d.layers.length === 1 ? 'dwgPalette.layer.one' : 'dwgPalette.layer.many', lang, { list: layerNames(d.layers, lang, room) }),
    }));
  }
  if (d.objects.length) {
    sentences.push(say(sentences.length ? 'dwgPalette.objectsAlso' : 'dwgPalette.objectsOnly', lang,
      { list: names(d.objects.map(o => objectText(o, lang)), lang, room) }));
  }
  if (d.empty.length) {
    sentences.push(say(sentences.length ? 'dwgPalette.emptyAlso' : 'dwgPalette.emptyOnly', lang, { list: layerNames(d.empty, lang, room) }));
  }
  return sentences.join(' ');
}

/** The DWG note for saved layer states, which DWG files from Desk2D do not hold: `Layer states omitted ("A", "B")`. */
export function layerStatesNote(names: readonly string[]): string {
  return 'Layer states omitted (' + names.map(n => JSON.stringify(n)).join(', ') + ')';
}
/** The names in a layer state note, or null for any other note. */
export function layerStatesParts(note: string): string[] | null {
  const m = /^Layer states omitted \((".*")\)$/s.exec(note);
  if (!m) return null;
  try {
    return JSON.parse('[' + m[1] + ']') as string[];
  } catch {
    return null;
  }
}
const quoted = (items: readonly string[], lang: AppLanguage) => joinAnd(items.map(n => '"' + n + '"'), lang);

// The notes the DWG writer adds (drawingDwg.ts, r2000Writer.ts). Type names, counts and block names stay as written.
const FIXED_NOTES: ReadonlySet<string> = new Set(['Custom properties omitted', 'Drawing metadata omitted', 'Parametric data omitted',
  'Multi-line attribute values saved on one line']);
const one = (n: string, singular: string, plural: string) => (n === '1' ? singular : plural);

/** One part of the layout viewport note ("2 layout viewport(s) are kept … (1 without …)", "1 layout viewport(s) were too large …"). */
function viewportPart(part: string, lang: AppLanguage): string | null {
  let m = /^(\d+) layout viewport\(s\) are kept for reopening in Desk2D but are not native DWG viewports yet — other CAD programs show those layouts without them(?: \((\d+) without their frozen-layer lists \/ layer overrides, which were too large to store\))?$/.exec(part);
  if (m) {
    const kept = say2(one(m[1], '1 layout viewport is kept for reopening in Desk2D but is not a native DWG viewport yet — other CAD programs show that layout without it',
      '{count} layout viewports are kept for reopening in Desk2D but are not native DWG viewports yet — other CAD programs show those layouts without them'), lang, { count: m[1] });
    return m[2] ? kept + ' (' + say2('{count} without their frozen-layer lists / layer overrides, which were too large to store', lang, { count: m[2] }) + ')' : kept;
  }
  m = /^(\d+) layout viewport\(s\) were too large to store and are not in the file$/.exec(part);
  if (m) return say2(one(m[1], '1 layout viewport was too large to store and is not in the file', '{count} layout viewports were too large to store and are not in the file'), lang, { count: m[1] });
  return null;
}

const viewportLimit = /^(\d+) native layout viewport\(s\) saved without some Desk2D settings/;
const viewportLimitText = (note: string, lang: AppLanguage) =>
  say('Some Desk2D settings were too large to save for {v0} viewports.', lang, { v0: viewportLimit.exec(note)![1] });

/** A DWG writer note in the UI language. Unknown notes stay as written. */
export const productionLossNote = 'Sheet, material or toolpath data omitted';

function writerNote(note: string, lang: AppLanguage): string {
  if (note === productionLossNote) return say('productionExchange.save', lang);
  if (FIXED_NOTES.has(note)) return say2(note, lang);
  const states = layerStatesParts(note);
  if (states) return say2('Layer states omitted ({names})', lang, { names: quoted(states, lang) });
  const wires = wireLossCount(note);
  if (wires) return say(wires === 1 ? 'wireExchange.log.one' : 'wireExchange.log.many', lang, { n: wires });
  const annotative = annotativeLossCount(note);
  if (annotative) return say(annotative === 1 ? 'annotativeLoss.log.one' : 'annotativeLoss.log.many', lang, { n: annotative });
  const xrefs = xrefBlocksCount(note);
  if (xrefs) return say(xrefs === 1 ? 'dwgAsk.xrefs.one' : 'dwgAsk.xrefs.many', lang, { n: xrefs });
  const arrays = arrayLossCount(note);
  if (arrays) return say(arrays === 1 ? 'arrayExchange.log.one' : 'arrayExchange.log.many', lang, { n: arrays });
  const links = xrefLinksLost(note);
  if (links) return xrefLinksSentence(links, lang);
  const linetypes = complexLinetypeLoss(note);
  if (linetypes) return complexLinetypeSentence(linetypes, lang);
  const underlays = pdfUnderlayLoss(note);
  if (underlays) return say(underlays.n === 1 ? 'pdfUnderlayLoss.log.one' : 'pdfUnderlayLoss.log.many', lang, underlays);
  const clips = blockClipLoss(note);
  if (clips) return say(clips.n === 1 ? 'blockClip.lost.one' : 'blockClip.lost.many', lang, clips);
  const images = imageLoss(note);
  if (images) return say(images.n === 1 ? 'imageLink.log.one' : 'imageLink.log.many', lang, images);
  const parametric = parametricParts(note);
  if (parametric) return say('dwgAsk.notKept', lang, { list: joinAnd(parametricItems(parametric, lang), lang) });
  if (viewportLimit.test(note)) return viewportLimitText(note, lang);
  const titleNote = translateTitleFieldNote(note, lang);
  if (titleNote) return titleNote;
  let m = /^Omitted (\d+) hidden objects? \(hidden-only block definitions removed\)$/.exec(note);
  if (m) return say2(one(m[1], 'Omitted 1 hidden object (hidden-only block definitions removed)', 'Omitted {count} hidden objects (hidden-only block definitions removed)'), lang, { count: m[1] });
  m = /^Objects omitted \((.*)\)$/s.exec(note);
  if (m) return say2('Objects omitted ({types})', lang, { types: m[1] });
  m = /^Converted to plain geometry \((.*)\)$/s.exec(note);
  if (m) return say2('Converted to plain geometry ({types})', lang, { types: m[1] });
  m = /^The grips and other Desk2D block data of (.+?)( and (\d+) more)? were too large to store and are not in the file \(geometry and fields are\)\.$/s.exec(note);
  if (m) {
    const list = m[3] ? say2('{names} and {count} more', lang, { names: m[1], count: m[3] }) : m[1];
    return say2('The grips and other Desk2D block data of {list} were too large to store and are not in the file (geometry and fields are).', lang, { list });
  }
  if (note.endsWith('.')) {
    const parts = note.slice(0, -1).split('; ').map(part => viewportPart(part, lang));
    if (parts.every((part): part is string => part !== null)) return parts.join('; ') + '.';
  }
  return note;
}

export function saveDetail(note: string, lang: AppLanguage): string {
  if (exchangeIssues.some(key => key === note)) return say(note, lang);
  const links = dimensionLinkLossCount(note);
  if (links) return say(links === 1 ? 'dimLinkLoss.log.one' : 'dimLinkLoss.log.many', lang, { n: links });
  const kept = arraysKeptCount(note);
  if (kept) return say(kept === 1 ? 'arrayExchange.kept.one' : 'arrayExchange.kept.many', lang, { n: kept });
  if (isExactPaletteNote(note)) {
    const kept = paletteParts(paletteNotice + note.slice(exactPaletteNotice.length));
    if (kept) return say('dwgPalette.log', lang, { text: say('dwgPalette.exactKept', lang) + ' ' + describePalette(kept, lang, FULL) });
  }
  const palette = paletteParts(note);
  if (palette) return say('dwgPalette.log', lang, { text: describePalette(palette, lang, FULL) });
  const standard = standardParts(note);
  if (standard) return say('dwgPalette.log', lang, { text: say('dwgPalette.standard', lang, { list: layerNames(standard, lang, FULL) }) });
  const lowered = loweredParts(note);
  if (lowered) return say('dwgLowered.log', lang, { list: loweredList(lowered, lang) });
  if (lang === 'en') return note;
  if (note === paletteNotice || DXF_EXPORT_NOTES.has(note)) return say2(note, lang);
  return writerNote(note, lang);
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
  /** The palette sentence was already shown for this drawing: it is said once per drawing. */
  omitPalette?: boolean;
} = {}): string {
  const lines: string[] = [];
  if (options.zip) {
    const list = copies.length <= 2 ? copies.map(c => c.fileName).join(', ')
      : say2('{count} drawings', lang, { count: copies.length });
    lines.push('ZIP · ' + list + '.');
  }
  // Objects written as loose geometry come first: the user can no longer edit them in the DWG file.
  const lowered = copies.map(c => ({ c, items: loweredOf(c) })).filter((x): x is { c: Copy; items: Lowered[] } => !!x.items);
  if (lowered.length && !options.log) {
    if (lowered.length === 1) {
      const { c, items } = lowered[0];
      lines.push(say(loweredTotal(items) === 1 ? 'dwgLowered.file.one' : 'dwgLowered.file.many', lang,
        { file: c.fileName, list: loweredList(items, lang) }));
    } else {
      lines.push(say('dwgLowered.files', lang,
        { list: joinAnd(lowered.map(({ c, items }) => c.fileName + ' (' + loweredList(items, lang) + ')'), lang) }));
    }
  }
  const palette = copies.filter(c => c.notices.some(isPalette));
  if (palette.length && !options.log && !options.omitPalette) {
    // Every file is named with what changes in it, e.g. "DWG files use … Plate.dwg: DWG has only 256 fixed colors, so …".
    const what = (c: Copy, room: Room) => {
      const detail = c.notices.map(paletteParts).find(Boolean);
      return detail ? describePalette(detail, lang, room) : say('dwgPalette.mayChange', lang);
    };
    if (palette.length === 1) lines.push(say('dwgPalette.file', lang, { file: palette[0].fileName }) + ' ' + what(palette[0], ONE_FILE));
    else lines.push([say('dwgPalette.files', lang), ...palette.map(c => c.fileName + ': ' + what(c, PER_FILE))].join(' '));
  }
  // Saved layer states the DWG lacks are named, not only "see the command history" (grupper-lagtilstande-gem-01 User Test r1).
  const states = copies.map(c => ({ c, names: c.notices.map(layerStatesParts).find(Boolean) }))
    .filter((x): x is { c: Copy; names: string[] } => !!x.names);
  if (!options.log) {
    for (const { c, names } of states) {
      const text = say(names.length === 1 ? 'dwgAsk.layerStates.one' : 'dwgAsk.layerStates.many', lang, { list: quoted(names, lang) });
      lines.push(states.length > 1 || options.zip ? c.fileName + ': ' + text : text);
    }
  }
  // Sheet viewports kept only for Desk2D are said in the notice too, not only in the command history
  // (toast-over-gembanner-01, User Test S2): the same sentence as in the DWG question.
  const sheets = copies.map(c => ({ c, v: c.notices.map(viewportParts).find(Boolean) }))
    .filter((x): x is { c: Copy; v: { kept: number; dropped: number } } => !!x.v);
  if (!options.log) {
    for (const { c, v } of sheets) {
      const text = [
        ...(v.kept ? [say(v.kept === 1 ? 'dwgAsk.viewports.one' : 'dwgAsk.viewports.many', lang, { n: v.kept })] : []),
        ...(v.dropped ? [say(v.dropped === 1 ? 'dwgAsk.viewportsDropped.one' : 'dwgAsk.viewportsDropped.many', lang, { n: v.dropped })] : []),
      ].join(' ');
      lines.push(copies.length > 1 || options.zip ? c.fileName + ': ' + text : text);
    }
  }
  const block = copies.some(c => c.pendingBlock);
  if (block) lines.push(say2('Pending block edits are excluded. Save the block (BSAVE), then save the drawing again.', lang));
  if (copies.some(c => c.notices.some(n => !isPalette(n) && !loweredParts(n) && (options.log || (!layerStatesParts(n) && !viewportOnly(n)))))) {
    lines.push(say2('Content was changed or omitted. See the command history.', lang));
  }
  if (options.snapshot) lines.push(say2('This is an earlier snapshot. Save again.', lang));
  if (lowered.length) {
    lines.push(say(lowered.reduce((sum, x) => sum + loweredTotal(x.items), 0) === 1 ? 'dwgLowered.keep.one' : 'dwgLowered.keep.many', lang));
  } else if (copies.some(c => c.notices.length)) {
    lines.push(say2('Also save as .f2d to retain Desk2D data.', lang));
  }
  if (options.closing) lines.push(say2('Tabs remain open because some changes are unsaved.', lang));
  return lines.join(' ');
}

/**
 * The question asked the first time a drawing is saved as DWG and that loses editable content (objects written as
 * loose lines, parametric data, other Desk2D data). Null when nothing is lost but DWG's fixed color palette: then
 * nothing is asked.
 */
/** Sheet (layout) viewports in a DWG save notice: kept only as Desk2D data, or left out because they were too large. */
function viewportParts(note: string): { kept: number; dropped: number } | null {
  const kept = Number(/(\d+) layout viewport\(s\) are kept for reopening in Desk2D/.exec(note)?.[1] ?? 0);
  const dropped = Number(/(\d+) layout viewport\(s\) were too large to store/.exec(note)?.[1] ?? 0);
  return kept || dropped ? { kept, dropped } : null;
}

/** A note that says only what happened to sheet viewports (every `; ` part is a viewport part). */
function viewportOnly(note: string): boolean {
  return note.endsWith('.') && note.slice(0, -1).split('; ').every(part => viewportPart(part, 'en') !== null);
}

/** `10 constraints`, `2 variables`. */
function parametricItems(p: { constraints: number; variables: number }, lang: AppLanguage): string[] {
  return [
    ...(p.constraints ? [say(p.constraints === 1 ? 'dwgAsk.constraints.one' : 'dwgAsk.constraints.many', lang, { n: p.constraints })] : []),
    ...(p.variables ? [say(p.variables === 1 ? 'dwgAsk.variables.one' : 'dwgAsk.variables.many', lang, { n: p.variables })] : []),
  ];
}

/** What a DWG file of this drawing loses, sorted by kind. Colors (the palette) are not a loss here. */
function dwgLosses(notices: readonly string[]) {
  const parametric = notices.map(parametricParts).find(Boolean) ?? null;
  const custom = notices.includes('Custom properties omitted');
  const metadata = notices.includes('Drawing metadata omitted');
  const named = (n: string) => exchangeIssues.some(key => key === n) || n === productionLossNote || isPalette(n) || !!loweredParts(n) || !!viewportParts(n) ||
    viewportLimit.test(n) || !!wireLossCount(n) || !!annotativeLossCount(n) ||
    !!layerStatesParts(n) || !!xrefBlocksCount(n) || !!xrefLinksLost(n) || !!parametricParts(n) || !!arrayLossCount(n) || !!pdfUnderlayLoss(n) || !!imageLoss(n) ||
    !!dimensionLinkLossCount(n) || !!blockClipLoss(n) || !!complexLinetypeLoss(n) || n === 'Custom properties omitted' || n === 'Drawing metadata omitted';
  return {
    lowered: notices.map(loweredParts).find(Boolean) ?? null,
    clips: notices.map(blockClipLoss).find(Boolean) ?? null,
    underlays: notices.map(pdfUnderlayLoss).find(Boolean) ?? null,
    images: notices.map(imageLoss).find(Boolean) ?? null,
    // Arrays and dimensions without a link are named with their count, never as "other Desk2D data" (dwg-moenster-advarsel-01).
    exchange: exchangeIssues.filter(key => notices.includes(key)),
    production: notices.includes(productionLossNote),
    arrays: notices.map(arrayLossCount).find(Boolean) ?? 0,
    links: notices.map(dimensionLinkLossCount).find(Boolean) ?? 0,
    xrefs: notices.map(xrefBlocksCount).find(Boolean) ?? 0,
    xrefLinks: notices.map(xrefLinksLost).find(Boolean) ?? null,
    limitedViews: notices.find(n => viewportLimit.test(n)),
    linetypes: notices.map(complexLinetypeLoss).find(Boolean) ?? null,
    viewports: notices.map(viewportParts).find(Boolean) ?? null,
    states: notices.map(layerStatesParts).find(Boolean) ?? null,
    wires: notices.map(wireLossCount).find(Boolean) ?? 0,
    annotative: notices.map(annotativeLossCount).find(Boolean) ?? 0,
    parametric, custom, metadata,
    other: notices.some(n => !named(n)),
  };
}
type DwgLosses = ReturnType<typeof dwgLosses>;
const anyLoss = (l: DwgLosses) => !!(l.exchange.length || l.production || l.lowered || l.clips || l.underlays || l.images || l.arrays || l.xrefs || l.xrefLinks ||
  l.viewports || l.linetypes || l.limitedViews || l.states || l.wires || l.annotative ||
  l.parametric || l.links || l.custom || l.metadata || l.other);

/** Constraints, variables, custom properties and drawing metadata: named in one list, so the question stays short. */
function notKeptItems(l: DwgLosses, lang: AppLanguage): string[] {
  return [
    ...(l.parametric ? parametricItems(l.parametric, lang) : []),
    ...(l.custom ? [say('dwgAsk.part.customProperties', lang)] : []),
    ...(l.metadata ? [say('dwgAsk.part.metadata', lang)] : []),
  ];
}

/** The losses of one file as short items, e.g. `6 XREFs as blocks`, `10 constraints`, `1 table as loose lines`. */
function dwgLossParts(notices: readonly string[], lang: AppLanguage): string[] {
  const l = dwgLosses(notices);
  const viewports = (l.viewports?.kept ?? 0) + (l.viewports?.dropped ?? 0);
  return [
    ...(l.underlays ? [say(l.underlays.n === 1 ? 'pdfUnderlayLoss.part.one' : 'pdfUnderlayLoss.part.many', lang, l.underlays)] : []),
    ...(l.clips ? [say(l.clips.n === 1 ? 'blockClip.lost.part.one' : 'blockClip.lost.part.many', lang, l.clips)] : []),
    ...(l.images ? [say(l.images.n === 1 ? 'imageLink.part.one' : 'imageLink.part.many', lang, l.images)] : []),
    ...(l.xrefs ? [say(l.xrefs === 1 ? 'dwgAsk.part.xrefs.one' : 'dwgAsk.part.xrefs.many', lang, { n: l.xrefs })] : []),
    ...(l.xrefLinks ? [say(l.xrefLinks.n === 1 ? 'dwgAsk.part.xrefLinks.one' : 'dwgAsk.part.xrefLinks.many', lang, { n: l.xrefLinks.n })] : []),
    ...(l.lowered ? [say('dwgAsk.part.lowered', lang, { list: loweredList(l.lowered, lang) })] : []),
    ...l.exchange.map(key => say(key, lang)),
    ...(l.production ? [say('productionExchange.save', lang)] : []),
    ...(l.linetypes ? [say(l.linetypes.n === 1 ? 'complexLinetypes.part.one' : 'complexLinetypes.part.many', lang, { n: l.linetypes.n })] : []),
    ...(l.arrays ? [say(l.arrays === 1 ? 'arrayExchange.part.one' : 'arrayExchange.part.many', lang, { n: l.arrays })] : []),
    ...(l.links ? [say(l.links === 1 ? 'dimLinkLoss.part.one' : 'dimLinkLoss.part.many', lang, { n: l.links })] : []),
    ...notKeptItems(l, lang),
    ...(l.states ? [say(l.states.length === 1 ? 'dwgAsk.part.layerStates.one' : 'dwgAsk.part.layerStates.many', lang, { list: quoted(l.states, lang) })] : []),
    ...(l.wires ? [say(l.wires === 1 ? 'dwgAsk.part.wires.one' : 'dwgAsk.part.wires.many', lang, { n: l.wires })] : []),
    ...(l.annotative ? [say(l.annotative === 1 ? 'dwgAsk.part.annotative.one' : 'dwgAsk.part.annotative.many', lang, { n: l.annotative })] : []),
    ...(l.limitedViews ? [viewportLimitText(l.limitedViews, lang)] : []),
    ...(viewports ? [say(viewports === 1 ? 'dwgAsk.part.viewports.one' : 'dwgAsk.part.viewports.many', lang, { n: viewports })] : []),
    ...(l.other ? [say('dwgAsk.part.other', lang)] : []),
  ];
}

export function dwgLossQuestion(
  notices: readonly string[],
  lang: AppLanguage,
  options?: { imageNoticeMode?: 'default' | 'etransmit' | 'etransmitUnembedded' },
): {
  title: string; message: string; detail: string; saveDwg: string; alsoF2d: string; cancel: string;
} | null {
  const losses = dwgLosses(notices);
  if (!anyLoss(losses)) return null;
  const { lowered, viewports, states, wires, annotative, other } = losses;
  const sentences: string[] = [];
  // PDF underlays first (underlag-i-dxf-01): the file leaves them out, and the way to get their lines.
  if (losses.underlays) {
    sentences.push(say(losses.underlays.n === 1 ? 'pdfUnderlayLoss.dwgAsk.one' : 'pdfUnderlayLoss.dwgAsk.many', lang, losses.underlays));
  }
  // Pictures next (billede-i-dxf-01): the DWG leaves them out; DXF and eTransmit keep them as images.
  // Inside eTransmit itself, do not recommend using eTransmit: state what is actually in the ZIP.
  if (losses.images) {
    const mode = options?.imageNoticeMode ?? 'default';
    const prefix = mode === 'etransmit'
      ? 'imageLink.etransmit'
      : mode === 'etransmitUnembedded'
        ? 'imageLink.etransmitMissing'
        : 'imageLink.dwgAsk';
    sentences.push(say(losses.images.n === 1 ? `${prefix}.one` : `${prefix}.many`, lang, losses.images));
  }
  // Block clips the opened file had but Desk2D could not read (blok-beskaering-01): the copies are saved whole.
  if (losses.clips) sentences.push(say(losses.clips.n === 1 ? 'blockClip.lost.one' : 'blockClip.lost.many', lang, losses.clips));
  if (lowered) {
    const text = say(loweredTotal(lowered) === 1 ? 'dwgAsk.lowered.one' : 'dwgAsk.lowered.many', lang, { list: loweredList(lowered, lang) });
    sentences.push(text.charAt(0).toUpperCase() + text.slice(1));
  }
  // Arrays the file cannot open as arrays again (dwg-moenster-advarsel-01). Those it keeps are not a loss.
  for (const key of losses.exchange) sentences.push(say(key, lang));
  if (losses.production) sentences.push(say('productionExchange.save', lang));
  if (losses.arrays) sentences.push(say(losses.arrays === 1 ? 'arrayExchange.dwgAsk.one' : 'arrayExchange.dwgAsk.many', lang, { n: losses.arrays }));
  // XREFs (dwg-xref-tab-01): Desk2D keeps them, other programs get blocks without the link to the source file.
  if (losses.xrefs) sentences.push(say(losses.xrefs === 1 ? 'dwgAsk.xrefs.one' : 'dwgAsk.xrefs.many', lang, { n: losses.xrefs }));
  if (losses.xrefLinks) sentences.push(xrefLinksSentence(losses.xrefLinks, lang));
  // Linetypes with text or shapes from a DXF (linjetyper-bevares-01): the DWG gets lines without them.
  if (losses.linetypes) sentences.push(complexLinetypeSentence(losses.linetypes, lang));
  const notKept = notKeptItems(losses, lang);
  if (notKept.length) sentences.push(say('dwgAsk.notKept', lang, { list: joinAnd(notKept, lang) }));
  if (losses.limitedViews) sentences.push(viewportLimitText(losses.limitedViews, lang));
  // Older export reports can still describe sheets without native views.
  if (viewports?.kept) sentences.push(say(viewports.kept === 1 ? 'dwgAsk.viewports.one' : 'dwgAsk.viewports.many', lang, { n: viewports.kept }));
  if (viewports?.dropped) {
    sentences.push(say(viewports.dropped === 1 ? 'dwgAsk.viewportsDropped.one' : 'dwgAsk.viewportsDropped.many', lang, { n: viewports.dropped }));
  }
  // Saved layer states are named (grupper-lagtilstande-gem-01): DXF and .f2d keep them.
  if (states) sentences.push(say(states.length === 1 ? 'dwgAsk.layerStates.one' : 'dwgAsk.layerStates.many', lang, { list: quoted(states, lang) }));
  // Wire and pipe connections are named with their count (ledning-dwg-forbindelse-01): .f2d keeps them.
  if (wires) sentences.push(say(wires === 1 ? 'wireExchange.dwgAsk.one' : 'wireExchange.dwgAsk.many', lang, { n: wires }));
  if (annotative) sentences.push(say(annotative === 1 ? 'annotativeLoss.dwgAsk.one' : 'annotativeLoss.dwgAsk.many', lang, { n: annotative }));
  if (other) sentences.push(say('dwgAsk.other', lang));
  // Dimensions that become fixed dimensions (maal-kobling-dxf-dwg-01), in the same question.
  if (losses.links) sentences.push(say(losses.links === 1 ? 'dimLinkLoss.dwgAsk.one' : 'dimLinkLoss.dwgAsk.many', lang, { n: losses.links }));
  return {
    title: say('dwgAsk.title', lang),
    message: sentences.join(' '),
    detail: say('dwgAsk.detail', lang),
    saveDwg: say('dwgAsk.saveDwg', lang),
    alsoF2d: say('dwgAsk.alsoF2d', lang),
    cancel: say('dwgAsk.cancel', lang),
  };
}

/**
 * The same question for a save of several drawings at once (Batch export to DWG): each file that loses something is
 * named with what it loses, in one short sentence; after three files the rest are counted. Null when no file loses
 * anything but colors. With one such file it is that file's question.
 */
export function dwgLossQuestionFiles(files: readonly { fileName: string; notices: readonly string[] }[], lang: AppLanguage) {
  const lossy = files.filter(f => anyLoss(dwgLosses(f.notices)));
  if (!lossy.length) return null;
  const first = dwgLossQuestion(lossy[0].notices, lang)!;
  const message = lossy.length === 1 ? lossy[0].fileName + ': ' + first.message : say('dwgAsk.files', lang, {
    list: [...lossy.slice(0, 3).map(f => f.fileName + ' (' + joinAnd(dwgLossParts(f.notices, lang), lang) + ')'),
      ...(lossy.length > 3 ? [say(lossy.length === 4 ? 'dwgAsk.moreFiles.one' : 'dwgAsk.moreFiles.many', lang, { n: lossy.length - 3 })] : [])].join('; '),
  });
  return { ...first, message, detail: say('dwgAsk.detailFiles', lang), alsoF2d: say('dwgAsk.alsoF2dFiles', lang) };
}

const FOREIGN_3D = new Set(['3DSOLID', 'REGION', 'BODY', 'MESH', 'HELIX', 'LIGHT', 'SURFACE', 'PLANESURFACE', 'EXTRUDEDSURFACE',
  'LOFTEDSURFACE', 'REVOLVEDSURFACE', 'SWEPTSURFACE', 'POLYLINEMESH', 'POLYLINEPFACE']);

/**
 * Said once per drawing, on its first DWG save, when it was opened from a DWG another program may have written
 * (director, 24/12): the new DWG has what Desk2D shows, some DWG-specific data is not included, and the original is
 * unchanged. What reading the file left out is named with counts: images, PDF underlays, shapes, 3D objects, other
 * objects, and tables that became lines and text.
 */
export function foreignDwgNote(losses: { dropped?: Record<string, number>; omitted3d?: number; tables?: number }, lang: AppLanguage): string {
  const counts = { image: 0, pdf: 0, shape: 0, solid: losses.omitted3d ?? 0, other: 0 };
  for (const [type, n] of Object.entries(losses.dropped ?? {})) {
    const key = type === 'IMAGE' ? 'image' : type === 'PDFUNDERLAY' ? 'pdf' : type === 'SHAPE' ? 'shape'
      : FOREIGN_3D.has(type.replace(/_/g, '')) ? 'solid' : 'other';
    counts[key] += n;
  }
  const parts = (Object.keys(counts) as (keyof typeof counts)[]).filter(k => counts[k] > 0)
    .map(k => say('dwgForeign.' + k + (counts[k] === 1 ? '.one' : '.many'), lang, { n: counts[k] }));
  const tables = losses.tables ?? 0;
  return [
    say('dwgForeign.intro', lang),
    ...(parts.length ? [say('dwgForeign.leftOut', lang, { list: joinAnd(parts, lang) })] : []),
    ...(tables ? [say(tables === 1 ? 'dwgForeign.tables.one' : 'dwgForeign.tables.many', lang, { n: tables })] : []),
    say('dwgForeign.original', lang),
  ].join(' ');
}

/** Said after a lossy save that the browser could only download: where the file went, and why. */
/** Where a browser download went. Says the browser cannot choose a folder only when it really has no file picker. */
export function browserDownloadNote(fileName: string, lang: AppLanguage, canChoose = false): string {
  return say(canChoose ? 'save.browserDownloadsHere' : 'save.browserDownloads', lang, { file: fileName });
}

export function interruptedSave(lang: AppLanguage, browser: boolean) {
  const message = say2('File selection was interrupted. Nothing was saved.', lang);
  if (!browser) return message;
  return message + ' ' + say2('Retry or download a copy using the DWG button or Output → Save .f2d.', lang);
}

/** How DXF export simplified objects (dxf/writer.ts summarizeDxfExportSimplifications), as Batch export lists them. */
const DXF_EXPORT_NOTES: ReadonlySet<string> = new Set([
  'leaders exported as polyline + solid arrowhead + text',
  'tables exported as grid lines + text',
  'MLINEs exported as parallel lines',
  'MLINE wall openings kept as fixed geometry',
  'Gradients are kept in Desk2D; other programs show a solid fill',
  'Regions are kept in Desk2D; other programs show a solid fill and outline',
  'ARCTEXT exploded to per-glyph TEXT',
  'arc-length/jogged dimensions exported as primitives',
]);

/** One DXF export note in the UI language: `XREFs saved as blocks (4)` is said as `4 XREFs as blocks` (dxf-xref-tab-01). */
function dxfExportNote(note: string, lang: AppLanguage): string {
  const xrefs = xrefBlocksCount(note);
  if (xrefs) return say(xrefs === 1 ? 'dwgAsk.part.xrefs.one' : 'dwgAsk.part.xrefs.many', lang, { n: xrefs });
  return lang !== 'en' && DXF_EXPORT_NOTES.has(note) ? say2(note, lang) : note;
}

/** A Batch export notice ("<file>: <note>; <note>") in the UI language. The file name and other notes stay as written. */
export function batchNotice(notice: string, lang: AppLanguage): string {
  const m = /^([^:]+): (.+)$/s.exec(notice);
  if (!m) return notice;
  return `${m[1]}: ${m[2].split('; ').map((note) => dxfExportNote(note, lang)).join('; ')}`;
}

/** The DXF export simplifications of one save, joined with "; ", each known one in the UI language. */
export function dxfExportNotes(notes: readonly string[], lang: AppLanguage): string {
  return notes.map((note) => dxfExportNote(note, lang)).join('; ');
}

/** What a DXF of a drawing cannot keep (`dxfLosses` in dxf/writer.ts). */
export interface DxfLosses { xrefs: number; constraints: number; variables: number }

/** The losses of one DXF file as short items, e.g. `4 XREFs as blocks`, `10 constraints`. */
function dxfLossParts(l: DxfLosses, lang: AppLanguage): string[] {
  return [
    ...(l.xrefs ? [say(l.xrefs === 1 ? 'dwgAsk.part.xrefs.one' : 'dwgAsk.part.xrefs.many', lang, { n: l.xrefs })] : []),
    ...parametricItems(l, lang),
  ];
}

/**
 * dxf-xref-tab-01: the question before a DXF save that loses something, with the DWG question's words and choices
 * (Save as DXF, also save a .f2d, Cancel): XREFs saved as blocks, and the constraints and variables the DXF does not
 * keep. Null when nothing is lost: then nothing is asked. Arrays, wires and the like keep their own question.
 */
export function dxfLossQuestion(l: DxfLosses, lang: AppLanguage): {
  title: string; message: string; detail: string; saveDxf: string; alsoF2d: string; cancel: string;
} | null {
  if (!l.xrefs && !l.constraints && !l.variables) return null;
  const sentences: string[] = [];
  if (l.xrefs) sentences.push(say(l.xrefs === 1 ? 'dwgAsk.xrefs.one' : 'dwgAsk.xrefs.many', lang, { n: l.xrefs }));
  const notKept = parametricItems(l, lang);
  if (notKept.length) sentences.push(say('dxfAsk.notKept', lang, { list: joinAnd(notKept, lang) }));
  return {
    title: say('dxfAsk.title', lang),
    message: sentences.join(' '),
    detail: say('dwgAsk.detail', lang),
    saveDxf: say('dxfAsk.saveDxf', lang),
    alsoF2d: say('dwgAsk.alsoF2d', lang),
    cancel: say('dwgAsk.cancel', lang),
  };
}

/**
 * The array question before a DXF save (arrays, wires, annotative objects or dimension links the DXF cannot keep) with
 * what the DXF question would name added, so a drawing with both gets one question (dxf-xref-tab-02).
 */
export function withDxfLossText(arrayNotice: string, question: { message: string } | null): string {
  return question ? arrayNotice + ' ' + question.message : arrayNotice;
}

/** The same question for several drawings at once (Batch export to DXF), as {@link dwgLossQuestionFiles} asks it. */
export function dxfLossQuestionFiles(files: readonly { fileName: string; losses: DxfLosses }[], lang: AppLanguage) {
  const lossy = files.filter((f) => dxfLossQuestion(f.losses, lang));
  if (!lossy.length) return null;
  const first = dxfLossQuestion(lossy[0].losses, lang)!;
  const message = lossy.length === 1 ? lossy[0].fileName + ': ' + first.message : say('dxfAsk.files', lang, {
    list: [...lossy.slice(0, 3).map((f) => f.fileName + ' (' + joinAnd(dxfLossParts(f.losses, lang), lang) + ')'),
      ...(lossy.length > 3 ? [say(lossy.length === 4 ? 'dwgAsk.moreFiles.one' : 'dwgAsk.moreFiles.many', lang, { n: lossy.length - 3 })] : [])].join('; '),
  });
  return { ...first, message, detail: say('dwgAsk.detailFiles', lang), alsoF2d: say('dwgAsk.alsoF2dFiles', lang) };
}

/**
 * SAVEALL failed: "<file> already exists" (export/batchFileOps.ts) or a ZIP larger than Desk2D opens again
 * (`SaveAllZipTooLargeError`, with the ways to save in smaller groups; `folder` when Save All to Folder… can write
 * to a folder here) in the UI language, anything else as written.
 */
export function saveAllError(err: unknown, lang: AppLanguage, options: { folder?: boolean } = {}): string {
  const tooLarge = err as { name?: string; zipBytes?: number; count?: number };
  if (tooLarge?.name === 'SaveAllZipTooLargeError' && typeof tooLarge.zipBytes === 'number') {
    const vars = { count: tooLarge.count ?? 0, size: Math.ceil(tooLarge.zipBytes / (1024 * 1024)), max: MAX_DRAWING_ZIP_BYTES / (1024 * 1024) };
    return say2(options.folder ? SAVE_ALL_ZIP_TOO_LARGE_FOLDER : SAVE_ALL_ZIP_TOO_LARGE, lang, vars);
  }
  const exists = /^(.+) already exists\. Choose an empty folder\.$/s.exec((err as Error)?.message ?? '');
  return exists ? say2('SAVEALL: {file} already exists. Choose an empty folder.', lang, { file: exists[1] }) : 'SAVEALL: ' + String(err);
}

/**
 * maal-kobling-dxf-dwg-01: e.g. `Dimension links not kept (2)`: associative dimensions a DWG file keeps as fixed
 * dimensions, because it cannot point to their geometry (in a block, or a kind of point the file has no link for).
 */
export function dimensionLinkLossNote(count: number): string {
  return 'Dimension links not kept (' + count + ')';
}
function dimensionLinkLossCount(note: string): number {
  return Number(/^Dimension links not kept \((\d+)\)$/.exec(note)?.[1] ?? 0);
}

/**
 * The question before a DWG save. {@link dwgLossQuestion} names the dimensions that become fixed dimensions itself
 * (dwg-moenster-advarsel-01); kept so callers need not change.
 */
export function dwgLossQuestionWithLinks(notices: readonly string[], lang: AppLanguage): ReturnType<typeof dwgLossQuestion> {
  return dwgLossQuestion(notices, lang);
}
