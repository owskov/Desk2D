import type { AppLanguage } from '@core/i18n';

export const paletteNotice = 'TrueColor mapped to indexed colors';

/** The palette notice with the layers and the number of objects whose colors change, e.g. for a blank template drawing. */
export function paletteNote(layers: readonly string[], objects: number): string {
  const parts = [];
  if (layers.length) parts.push((layers.length === 1 ? 'layer ' : 'layers ') + layers.map(n => JSON.stringify(n)).join(', '));
  if (objects) parts.push(objects + (objects === 1 ? ' object' : ' objects'));
  return parts.length ? paletteNotice + ' (' + parts.join('; ') + ')' : paletteNotice;
}

const isPalette = (note: string) => note === paletteNotice || note.startsWith(paletteNotice + ' (');

function paletteParts(note: string): { layers: string[]; objects: number } | null {
  const m = /^TrueColor mapped to indexed colors \((?:layers? (".*"))?(?:(?:; )?(\d+) objects?)?\)$/.exec(note);
  if (!m || (!m[1] && !m[2])) return null;
  try {
    const layers = m[1] ? JSON.parse('[' + m[1] + ']') : [];
    return Array.isArray(layers) && layers.every(n => typeof n === 'string') ? { layers, objects: Number(m[2] ?? 0) } : null;
  } catch {
    return null;
  }
}

function joinAnd(items: readonly string[], da: boolean) {
  return items.length <= 1 ? items.join('') : items.slice(0, -1).join(', ') + (da ? ' og ' : ' and ') + items[items.length - 1];
}

/** "Farven tilpasses for lagene "A" og "B" samt 2 objekter." — at most three layer names, then a count. */
function describePalette(d: { layers: string[]; objects: number }, da: boolean) {
  const parts: string[] = [];
  if (d.layers.length) {
    const shown = d.layers.slice(0, 3).map(n => '"' + n + '"');
    const more = d.layers.length - shown.length;
    const names = more ? shown.join(', ') + (da ? (more === 1 ? ' og 1 andet' : ' og ' + more + ' andre') : ' and ' + more + ' more') : joinAnd(shown, da);
    parts.push((da ? (d.layers.length === 1 ? 'laget ' : 'lagene ') : (d.layers.length === 1 ? 'layer ' : 'layers ')) + names);
  }
  if (d.objects) parts.push(d.objects + (da ? (d.objects === 1 ? ' objekt' : ' objekter') : (d.objects === 1 ? ' object' : ' objects')));
  return (da ? 'Farven tilpasses for ' : 'Colors are adjusted for ') + parts.join(da ? ' samt ' : ', plus ') + '.';
}

const danishNotes: Record<string, string> = {
  [paletteNotice]: 'Lag- eller objektfarver er tilpasset DWG-farvepaletten',
  'Custom properties omitted': 'Brugerdefinerede egenskaber er udeladt',
  'Drawing metadata omitted': 'Tegningens metadata er udeladt',
  'Parametric data omitted': 'Parametriske data er udeladt',
};

export function saveDetail(note: string, lang: AppLanguage): string {
  const palette = paletteParts(note);
  if (palette) return (lang === 'da' ? 'DWG-farvepalet · ' : 'DWG palette · ') + describePalette(palette, lang === 'da');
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
    lines.push(target + (da ? ' bruger en farvepalet. ' : verb + ' a palette. ') + (detail ? describePalette(detail, da)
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