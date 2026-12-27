import { historyCount, historyJoin, historyLine, historyPart, historyWordText, type HistoryText, type HistoryValue } from './historyMessage';
import { hasGroupReadLoss, type GroupReadLoss } from './drawingGroups';
import type { NamedTableKind, TableNameCaseChange } from './tableNames';
import type { BlockClipReadNote } from './blockClip';

// dxf-besked-erstattet-01: what reading a DXF or DWG replaced with something Desk2D has, counted while reading, so
// opening the file can say it in one line (and Insert, XATTACH and the batch studios with it). Linetypes and hatch
// patterns Desk2D does not have get one of its own; SOLID, TRACE and 3DFACE become solid-filled hatches; polyface and
// polygon meshes become polylines through their vertices. A file Desk2D wrote itself has none of these.

export interface OpenReplacements {
  /**
   * Source linetype name (upper case, as DXF names do not depend on case) → the Desk2D linetype it became, with how
   * many layers and objects used it. `name` is the spelling the file used first, which the line shows.
   */
  linetypes: Record<string, { to: string; layers: number; objects: number; name?: string }>;
  /** Source hatch pattern name (upper case) → the Desk2D pattern it became, with how many hatches used it. */
  hatchPatterns: Record<string, { to: string; count: number; name?: string }>;
  /** SOLID, TRACE and 3DFACE objects read as solid-filled hatches, per source type. */
  solidFills: Record<string, number>;
  /** Polyface and polygon meshes read as polylines. */
  meshes: number;
  /** Groups that could not be kept as they were: an object is in one group only in Desk2D (grupper-lagtilstande-gem-01). */
  groups?: GroupReadLoss;
  /**
   * External references (DXF BLOCK 70 bit 4) Desk2D does not show, by file name without the folder. They are kept when
   * the drawing is saved as DXF or .f2d (gns-lag-blokke-01).
   */
  xrefs?: string[];
  /**
   * Layers, blocks, text styles and dimension styles whose names differed only in letter case ("Wall" and "WALL"):
   * joined when they were the same, otherwise renamed so both keep their properties (lag-navne-store-smaa-01).
   */
  names?: TableNameCaseChange[];
  /** blok-beskaering-01: block clips that are kept but not shown as the file has them, or could not be read. */
  blockClips?: BlockClipReadNote;
  /**
   * linjetyper-bevares-01: linetypes with text or shapes the drawing keeps as the file wrote them (a DXF save writes
   * them back), but draws without the text or shapes, as the file spelled them.
   */
  drawnPlain?: string[];
}

export const emptyOpenReplacements = (): OpenReplacements => ({ linetypes: {}, hatchPatterns: {}, solidFills: {}, meshes: 0 });

/** Count a linetype the reader mapped: only a named source linetype that became another name. */
export function noteLinetype(r: OpenReplacements | undefined, raw: string | undefined, mapped: string, onLayer = false): void {
  if (!r || !raw) return;
  const u = raw.trim().toUpperCase();
  if (!u || u === mapped || u === 'BYLAYER' || u === 'BYBLOCK') return;
  const entry = (r.linetypes[u] ??= { to: mapped, layers: 0, objects: 0, name: raw.trim() });
  if (onLayer) entry.layers++;
  else entry.objects++;
}

/**
 * Count a hatch pattern the reader mapped: only a named source pattern that became another name. A solid fill stays a
 * solid fill whatever the file calls it (AutoCAD writes e.g. `SOLID,_O`), so it is not a replacement.
 */
export function noteHatchPattern(r: OpenReplacements | undefined, raw: string | undefined, mapped: string): void {
  if (!r || !raw || mapped === 'SOLID') return;
  const u = raw.trim().toUpperCase();
  if (!u || u === mapped) return;
  (r.hatchPatterns[u] ??= { to: mapped, count: 0, name: raw.trim() }).count++;
}

export function noteSolidFill(r: OpenReplacements | undefined, type: string): void {
  if (r) r.solidFills[type] = (r.solidFills[type] ?? 0) + 1;
}

export function hasOpenReplacements(r: OpenReplacements | undefined | null): r is OpenReplacements {
  return !!r && (r.meshes > 0 || Object.keys(r.linetypes).length > 0 || Object.keys(r.hatchPatterns).length > 0
    || Object.keys(r.solidFills).length > 0 || hasGroupReadLoss(r.groups) || (r.xrefs?.length ?? 0) > 0
    || (r.names?.length ?? 0) > 0 || (r.drawnPlain?.length ?? 0) > 0);
}

/** At most this many source names per target; the rest is "+N more" (never "+1 more": one more name is as short). */
const MAX_NAMES = 4;

function names(list: readonly string[]): HistoryValue {
  if (list.length <= MAX_NAMES + 1) return list.join(', ');
  return historyPart('{names} +{count} more', { names: list.slice(0, MAX_NAMES).join(', '), count: list.length - MAX_NAMES });
}

/** Group "source → target" by target, the target with the most uses first. */
function byTarget<T extends { to: string; name?: string }>(entries: Record<string, T>, uses: (e: T) => number) {
  const groups = new Map<string, { names: string[]; total: number; items: T[] }>();
  for (const [key, e] of Object.entries(entries)) {
    const g = groups.get(e.to) ?? { names: [], total: 0, items: [] };
    g.names.push(e.name || key);
    g.total += uses(e);
    g.items.push(e);
    groups.set(e.to, g);
  }
  return [...groups.entries()].sort((a, b) => b[1].total - a[1].total);
}

function linetypeParts(r: OpenReplacements): HistoryValue | null {
  const groups = byTarget(r.linetypes, (e) => e.layers + e.objects);
  if (!groups.length) return null;
  const parts = groups.map(([to, g]) => {
    const layers = g.items.reduce((s, e) => s + e.layers, 0);
    const objects = g.items.reduce((s, e) => s + e.objects, 0);
    const uses: HistoryValue[] = [];
    if (layers) uses.push(historyCount(layers, '1 layer', '{count} layers'));
    if (objects) uses.push(historyCount(objects, '1 object', '{count} objects'));
    return historyPart('{names} → {to} ({uses})', { names: names(g.names), to, uses: historyJoin(uses) });
  });
  return historyPart(Object.keys(r.linetypes).length === 1 ? 'linetype {list}' : 'linetypes {list}', { list: historyJoin(parts, '; ') });
}

function hatchParts(r: OpenReplacements): HistoryValue | null {
  const groups = byTarget(r.hatchPatterns, (e) => e.count);
  if (!groups.length) return null;
  const parts = groups.map(([to, g]) => historyPart('{names} → {to} ({uses})', {
    names: names(g.names), to, uses: historyCount(g.total, '1 hatch', '{count} hatches'),
  }));
  return historyPart(Object.keys(r.hatchPatterns).length === 1 ? 'hatch pattern {list}' : 'hatch patterns {list}', { list: historyJoin(parts, '; ') });
}

const TABLE_KIND: Record<NamedTableKind, string> = { layer: 'layer', block: 'block', textstyle: 'text style', dimstyle: 'dimension style' };

/** "layer WALL → WALL (2), block PIN → PIN (2)" */
function nameCaseList(changes: readonly TableNameCaseChange[]): HistoryValue {
  return historyJoin(changes.map((c) => historyPart('{kind} {from} → {to}', { kind: historyPart(TABLE_KIND[c.kind]), from: c.from, to: c.to })), '; ');
}

/** The names that differed only in letter case: the renamed ones first (they change what the user sees), then the joined. */
export function tableNameCaseParts(changes: readonly TableNameCaseChange[] | undefined): HistoryValue[] {
  const parts: HistoryValue[] = [];
  const renamed = (changes ?? []).filter((c) => !c.merged);
  const joined = (changes ?? []).filter((c) => c.merged);
  if (renamed.length) parts.push(historyPart('names that differ only in letter case, kept apart with their own properties: {list}', { list: nameCaseList(renamed) }));
  if (joined.length) parts.push(historyPart('names that differ only in letter case and have the same properties, joined: {list}', { list: nameCaseList(joined) }));
  return parts;
}

/**
 * Paste (lag-navne-store-smaa-02): one short part for the names that used the drawing's own spelling ("layer Wall →
 * WALL", at most three named), then the twins inside the pasted set as for Open.
 */
export function pasteNameCaseParts(fromHost: readonly TableNameCaseChange[], own: readonly TableNameCaseChange[]): HistoryValue[] {
  const parts: HistoryValue[] = [];
  if (fromHost.length) {
    const shown = nameCaseList(fromHost.slice(0, 3));
    const list = fromHost.length > 3 ? historyJoin([shown, '…'], ' ') : shown;
    parts.push(historyPart("names in another letter case use this drawing's: {list}", { list }));
  }
  return [...parts, ...tableNameCaseParts(own)];
}

/** The parts of the line, in a fixed order: names, linetypes, solid fills, meshes, hatch patterns, groups. */
function replacementParts(r: OpenReplacements): HistoryValue[] {
  const parts: HistoryValue[] = [...tableNameCaseParts(r.names)];
  const lt = linetypeParts(r);
  if (lt) parts.push(lt);
  const solidTypes = ['SOLID', 'TRACE', '3DFACE'].filter((t) => r.solidFills[t]);
  const solids = solidTypes.reduce((s, t) => s + r.solidFills[t], 0);
  if (solids) {
    parts.push(historyCount(solids, '1 {types} object → solid-fill hatch', '{count} {types} objects → solid-fill hatches', { types: solidTypes.join('/') }));
  }
  if (r.meshes) parts.push(historyCount(r.meshes, '1 3D mesh → polyline', '{count} 3D meshes → polylines'));
  const hatch = hatchParts(r);
  if (hatch) parts.push(hatch);
  // An object is in one group only: a group that shares objects with a larger one gives them to it.
  const g = r.groups;
  if (g?.shared.length) {
    parts.push(historyCount(g.shared.length, 'group {names}: objects that are also in a larger group stay only in that group',
      'groups {names}: objects that are also in a larger group stay only in that group', { names: g.shared.join(', ') }));
  }
  if (g?.merged.length) {
    parts.push(historyCount(g.merged.length, 'group {names} → its objects are all in a larger group, which keeps them',
      'groups {names} → their objects are all in larger groups, which keep them', { names: g.merged.join(', ') }));
  }
  if (g?.empty.length) {
    parts.push(historyCount(g.empty.length, 'empty group {names} left out', 'empty groups {names} left out', { names: g.empty.join(', ') }));
  }
  if (r.xrefs?.length) {
    parts.push(historyCount(r.xrefs.length, '1 external reference not shown ({names}), kept when saved as DXF or .f2d',
      '{count} external references not shown ({names}), kept when saved as DXF or .f2d', { names: names(r.xrefs) }));
  }
  return parts;
}

/** The sentence about kept linetypes with text or shapes, or null when there are none. With `file` it names the file. */
function drawnPlainSentence(r: OpenReplacements, file?: string): HistoryText | null {
  const list = r.drawnPlain ?? [];
  if (!list.length) return null;
  const vars = { names: names(list), ...(file !== undefined ? { file } : {}) };
  return file !== undefined
    ? historyCount(list.length,
      'Linetype {names} in "{file}" is shown without its text or shapes; saved as DXF it stays as in the file.',
      'Linetypes {names} in "{file}" are shown without their text or shapes; saved as DXF they stay as in the file.', vars)
    : historyCount(list.length,
      'Linetype {names} is shown without its text or shapes; saved as DXF it stays as in the file.',
      'Linetypes {names} are shown without their text or shapes; saved as DXF they stay as in the file.', vars);
}

/**
 * The one history line about what reading `file` replaced, or null when nothing was replaced. English text; the
 * history shows it in the UI language. It names only what a save still writes replaced; a linetype the drawing keeps
 * but shows without its text or shapes gets its own sentence (linjetyper-bevares-01).
 */
export function openReplacementsLine(file: string, r: OpenReplacements | undefined | null): string | null {
  if (!hasOpenReplacements(r)) return null;
  const parts = replacementParts(r);
  if (!parts.length) return historyWordText(drawnPlainSentence(r, file)!);
  const plain = drawnPlainSentence(r);
  const list = historyJoin(parts, '; ');
  return plain
    ? historyLine('Replaced when reading "{file}": {list}. Save writes them this way. {plain}', { file, list, plain })
    : historyLine('Replaced when reading "{file}": {list}. Save writes them this way.', { file, list });
}

/** The same for pasted DXF text, which has no file name: pasted objects are saved this way too. */
export function pastedReplacementsLine(r: OpenReplacements | undefined | null): string | null {
  if (!hasOpenReplacements(r)) return null;
  const parts = replacementParts(r);
  const plain = drawnPlainSentence(r);
  if (!parts.length) return historyWordText(plain!);
  const list = historyJoin(parts, '; ');
  return plain
    ? historyLine('Replaced when reading: {list}. Save writes them this way. {plain}', { list, plain })
    : historyLine('Replaced when reading: {list}. Save writes them this way.', { list });
}

/** The same, as a warning on a row of a batch studio (the row already names the file). */
export function openReplacementsWarning(r: OpenReplacements | undefined | null): string | null {
  if (!hasOpenReplacements(r)) return null;
  const parts = replacementParts(r);
  const plain = drawnPlainSentence(r);
  if (!parts.length) return historyWordText(plain!);
  const list = historyJoin(parts, '; ');
  return plain
    ? historyLine('Replaced when reading: {list}. {plain}', { list, plain })
    : historyLine('Replaced when reading: {list}', { list });
}
