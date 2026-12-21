import type { AppLanguage } from '@core/i18n';

export const paletteNotice = 'TrueColor mapped to indexed colors';

/** A layer whose color has no exact DWG palette match: its color before the save and the DWG color (ACI) it gets. */
export interface PaletteLayer {
  name: string;
  from: string;
  to: number;
}

interface PaletteDetail {
  layers: PaletteLayer[];
  objects: number;
  unused: string[];
}

const quote = (name: string) => JSON.stringify(name);
const colorText = (color: string) => (/^#[0-9a-f]{3,8}$/.test(color) ? color : '?');

/** The palette notice, e.g. `TrueColor mapped to indexed colors (layer "A" #58a6ff → ACI 4; 2 objects; unused layers "B", "C")`.
 *  Layers that hold objects are listed with their colors. Layers without objects are listed apart, since nothing visible changes. */
export function paletteNote(layers: readonly PaletteLayer[], objects: number, unused: readonly string[] = []): string {
  const parts = [];
  if (layers.length) {
    parts.push((layers.length === 1 ? 'layer ' : 'layers ') + layers.map(l => quote(l.name) + ' ' + colorText(l.from) + ' → ACI ' + l.to).join(', '));
  }
  if (objects) parts.push(objects + (objects === 1 ? ' object' : ' objects'));
  if (unused.length) parts.push((unused.length === 1 ? 'unused layer ' : 'unused layers ') + unused.map(quote).join(', '));
  return parts.length ? paletteNotice + ' (' + parts.join('; ') + ')' : paletteNotice;
}

const isPalette = (note: string) => note === paletteNotice || note.startsWith(paletteNotice + ' (');

const STRING = String.raw`"(?:[^"\\]|\\.)*"`;
const LAYER = STRING + String.raw` (?:#[0-9a-f]{3,8}|\?) → ACI \d+`;
const SEGMENT = new RegExp(String.raw`^(?:layers? (${LAYER}(?:, ${LAYER})*)|(\d+) objects?|unused layers? (${STRING}(?:, ${STRING})*))(?:; |$)`);
const LAYER_ITEM = new RegExp(String.raw`(${STRING}) (#[0-9a-f]{3,8}|\?) → ACI (\d+)`, 'g');

function paletteParts(note: string): PaletteDetail | null {
  if (!note.startsWith(paletteNotice + ' (') || !note.endsWith(')')) return null;
  let rest = note.slice(paletteNotice.length + 2, -1);
  const detail: PaletteDetail = { layers: [], objects: 0, unused: [] };
  try {
    while (rest) {
      const m = SEGMENT.exec(rest);
      if (!m) return null;
      if (m[1]) {
        for (const item of m[1].matchAll(LAYER_ITEM)) detail.layers.push({ name: JSON.parse(item[1]), from: item[2], to: Number(item[3]) });
      } else if (m[2]) {
        detail.objects = Number(m[2]);
      } else {
        detail.unused = JSON.parse('[' + m[3] + ']');
      }
      rest = rest.slice(m[0].length);
    }
  } catch {
    return null;
  }
  return detail.layers.length || detail.objects || detail.unused.length ? detail : null;
}

function joinAnd(items: readonly string[], da: boolean) {
  return items.length <= 1 ? items.join('') : items.slice(0, -1).join(', ') + (da ? ' og ' : ' and ') + items[items.length - 1];
}

/** At most three items, then "og 2 andre" / "and 2 more". */
function shortList(items: readonly string[], da: boolean) {
  const shown = items.slice(0, 3);
  const more = items.length - shown.length;
  if (!more) return joinAnd(shown, da);
  return shown.join(', ') + (da ? (more === 1 ? ' og 1 andet' : ' og ' + more + ' andre') : ' and ' + more + ' more');
}

const ACI_NAMES: Record<number, [string, string]> = {
  1: ['rød', 'red'], 2: ['gul', 'yellow'], 3: ['grøn', 'green'], 4: ['cyan', 'cyan'],
  5: ['blå', 'blue'], 6: ['magenta', 'magenta'], 7: ['hvid', 'white'],
};

function aciName(aci: number, da: boolean) {
  const name = ACI_NAMES[aci];
  return name ? (da ? name[0] : name[1]) + ' (ACI ' + aci + ')' : 'ACI ' + aci;
}

/**
 * Why colors change and what changes, e.g. "DWG har kun 256 faste farver, så den nærmeste bruges for laget "A"
 * (#58a6ff → cyan (ACI 4)) samt 2 objekter. 6 lag uden objekter får også den nærmeste farve."
 * The command history names the layers without objects; the notice on screen only counts them.
 */
function describePalette(d: PaletteDetail, da: boolean, nameUnused: boolean) {
  const parts: string[] = [];
  if (d.layers.length) {
    const names = shortList(d.layers.map(l => '"' + l.name + '" (' + (l.from === '?' ? '' : l.from + ' → ') + aciName(l.to, da) + ')'), da);
    parts.push((da ? (d.layers.length === 1 ? 'laget ' : 'lagene ') : (d.layers.length === 1 ? 'layer ' : 'layers ')) + names);
  }
  if (d.objects) parts.push(d.objects + (da ? (d.objects === 1 ? ' objekt' : ' objekter') : (d.objects === 1 ? ' object' : ' objects')));
  const reason = da ? 'DWG har kun 256 faste farver, så ' : 'DWG has only 256 fixed colors, so ';
  const unused = d.unused.length
    ? d.unused.length + (da ? ' lag uden objekter' : d.unused.length === 1 ? ' layer without objects' : ' layers without objects')
      + (nameUnused ? ' (' + shortList(d.unused.map(n => '"' + n + '"'), da) + ')' : '')
    : '';
  if (!parts.length) return reason + unused + (da ? ' får den nærmeste farve.' : (d.unused.length === 1 ? ' gets' : ' get') + ' the nearest color.');
  const visible = reason + (da ? 'den nærmeste bruges for ' : 'the nearest is used for ') + parts.join(da ? ' samt ' : ', plus ') + '.';
  if (!unused) return visible;
  return visible + ' ' + (da ? unused + ' får også den nærmeste farve.'
    : unused.charAt(0).toUpperCase() + unused.slice(1) + (d.unused.length === 1 ? ' also gets' : ' also get') + ' the nearest color.');
}

const danishNotes: Record<string, string> = {
  [paletteNotice]: 'Lag- eller objektfarver er tilpasset DWG-farvepaletten',
  'Custom properties omitted': 'Brugerdefinerede egenskaber er udeladt',
  'Drawing metadata omitted': 'Tegningens metadata er udeladt',
  'Parametric data omitted': 'Parametriske data er udeladt',
};

export function saveDetail(note: string, lang: AppLanguage): string {
  const palette = paletteParts(note);
  if (palette) return (lang === 'da' ? 'DWG-farvepalet · ' : 'DWG palette · ') + describePalette(palette, lang === 'da', true);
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
} = {}): string {
  const da = lang === 'da';
  const lines: string[] = [];
  if (options.zip) {
    const list = copies.length <= 2 ? copies.map(c => c.fileName).join(', ')
      : copies.length + (da ? ' tegninger' : ' drawings');
    lines.push('ZIP · ' + list + '.');
  }
  const palette = copies.filter(c => c.notices.some(isPalette));
  if (palette.length) {
    const target = palette.length === 1 ? palette[0].fileName : (da ? 'DWG-filerne' : 'DWG files');
    const verb = palette.length === 1 ? ' uses' : ' use';
    const detail = palette.length === 1 ? palette[0].notices.map(paletteParts).find(Boolean) : null;
    lines.push(target + (da ? ' bruger en farvepalet. ' : verb + ' a palette. ') + (detail ? describePalette(detail, da, false)
      : da ? 'Lag og objekter kan skifte farve.' : 'Layer and object colors may change.'));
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