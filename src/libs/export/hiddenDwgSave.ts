import { resolveDrawingFileFormat, type CadDocument, type CadEntity, type DefaultDrawingFormat } from '@core/index';
import { trBi, type AppLanguage } from '@core/i18n';
import type { BatchTabSource } from './batchFileOps';

export type HiddenDwgExportMode = 'show-all' | 'visible-only';

export interface HiddenDwgItem {
  name: string;
  count: number;
}

// Match the Model visibility commands. Off/frozen layers are retained by the DWG writer.
export function hiddenDwgObjects(doc: CadDocument): number {
  let count = 0;
  for (const entity of doc.entities) if (entity.visible === false) count++;
  return count;
}

/** Return a shallow copy of `doc` with all top-level hidden objects restored (off/frozen layers untouched). */
export function withAllDwgObjectsVisible(doc: CadDocument): CadDocument {
  if (hiddenDwgObjects(doc) === 0) return doc;
  return {
    ...doc,
    entities: doc.entities.map((e) => (e.visible === false ? { ...e, visible: true } : e)),
  };
}

function collectReferencedBlocks(
  entities: readonly CadEntity[],
  blocks: CadDocument['blocks'],
  out: Set<string>,
  depth = 0,
): void {
  if (depth > 16) return;
  for (const e of entities) {
    if (e.type !== 'insert') continue;
    const name = e.blockName;
    if (!name || out.has(name)) continue;
    out.add(name);
    const def = Object.prototype.hasOwnProperty.call(blocks, name) ? blocks[name] : undefined;
    if (def?.entities?.length) {
      collectReferencedBlocks(def.entities, blocks, out, depth + 1);
    }
  }
}

/**
 * Prepare a DWG-export document containing only visible Model Space entities AND stripping
 * any block definitions referenced exclusively by hidden objects (preventing unintended
 * disclosure of hidden block definitions in the exported DWG).
 */
export function prepareVisibleOnlyDwgDoc(doc: CadDocument): CadDocument {
  if (hiddenDwgObjects(doc) === 0) return doc;
  const visibleEntities: CadEntity[] = [];
  const hiddenEntities: CadEntity[] = [];
  for (const e of doc.entities) {
    if (e.visible === false) hiddenEntities.push(e);
    else visibleEntities.push(e);
  }
  const hiddenBlockRefs = new Set<string>();
  collectReferencedBlocks(hiddenEntities, doc.blocks, hiddenBlockRefs);

  if (hiddenBlockRefs.size === 0) {
    return { ...doc, entities: visibleEntities };
  }

  const visibleBlockRefs = new Set<string>();
  collectReferencedBlocks(visibleEntities, doc.blocks, visibleBlockRefs);
  for (const layout of doc.layouts ?? []) {
    if (layout.paperEntities?.length) {
      collectReferencedBlocks(
        layout.paperEntities.filter((e) => e.visible !== false),
        doc.blocks,
        visibleBlockRefs,
      );
    }
  }

  let prunedAny = false;
  const nextBlocks: CadDocument['blocks'] = {};
  for (const [key, def] of Object.entries(doc.blocks)) {
    if (hiddenBlockRefs.has(key) && !visibleBlockRefs.has(key)) {
      prunedAny = true;
      continue;
    }
    nextBlocks[key] = def;
  }

  return {
    ...doc,
    entities: visibleEntities,
    ...(prunedAny ? { blocks: nextBlocks } : {}),
  };
}

/** Collect drawings that have top-level hidden objects for pre-export DWG warnings. */
export function hiddenDwgExportEntries(
  entries: ReadonlyArray<{ name: string; doc: CadDocument }>,
): HiddenDwgItem[] {
  const out: HiddenDwgItem[] = [];
  for (const entry of entries) {
    const count = hiddenDwgObjects(entry.doc);
    if (count > 0) out.push({ name: entry.name, count });
  }
  return out;
}

/** Check the entire Save All selection before serializing even its first drawing. */
export function firstHiddenDwg(tabs: readonly BatchTabSource[], fallback: DefaultDrawingFormat, onlyDirty = false) {
  for (const [index, tab] of tabs.entries()) {
    if (onlyDirty && !tab.dirty) continue;
    if (resolveDrawingFileFormat(tab.sourceFileName, fallback) !== 'dwg') continue;
    const count = hiddenDwgObjects(tab.doc);
    if (count) return { index, count };
  }
  return null;
}

export function hiddenDwgWarning(name: string, count: number, lang: AppLanguage) {
  return trBi(
    `“${name}” has ${count} hidden object${count === 1 ? '' : 's'}. Saving as DWG would omit hidden objects, but block definitions can remain in the file. Nothing was saved.`,
    `“${name}” har ${count} skjult${count === 1 ? ' objekt' : 'e objekter'}. DWG ville udelade de skjulte objekter, men blokdefinitioner kan blive i filen. Intet er gemt.`,
    lang,
  );
}

export function hiddenDwgOptions(lang: AppLanguage) {
  return trBi(
    'Use Show All in Model before saving the full drawing as DWG. A .f2d file keeps hidden objects and their visibility. Check the contents before sharing.',
    'Brug Vis alle i Model før du gemmer hele tegningen som DWG. En .f2d-fil bevarer skjulte objekter og deres synlighed. Kontrollér indholdet før deling.',
    lang,
  );
}

export function hiddenDwgExportTitle(lang: AppLanguage) {
  return trBi('Hidden objects in DWG export', 'Skjulte objekter i DWG-eksport', lang);
}

export function hiddenDwgExportMessage(items: ReadonlyArray<HiddenDwgItem>, lang: AppLanguage) {
  if (items.length === 1) {
    const { name, count } = items[0];
    return trBi(
      `“${name}” has ${count} hidden object${count === 1 ? '' : 's'}. DWG cannot store per-object hidden state. Nothing has been exported yet.`,
      `“${name}” har ${count} skjult${count === 1 ? ' objekt' : 'e objekter'}. DWG kan ikke gemme skjult tilstand pr. objekt. Intet er eksporteret endnu.`,
      lang,
    );
  }
  const total = items.reduce((sum, item) => sum + item.count, 0);
  return trBi(
    `${items.length} selected drawings have ${total} hidden objects in total. DWG cannot store per-object hidden state. Nothing has been exported yet.`,
    `${items.length} valgte tegninger har i alt ${total} skjulte objekter. DWG kan ikke gemme skjult tilstand pr. objekt. Intet er eksporteret endnu.`,
    lang,
  );
}

export function hiddenDwgExportDetail(lang: AppLanguage, kind: 'dwg' | 'etransmit' = 'dwg') {
  if (kind === 'etransmit') {
    return trBi(
      'Choose “Show All & Export” to reveal hidden objects (keeping off/frozen layers) and include every object in the package, or “Continue with visible only” to omit hidden objects and strip hidden-only block definitions from the DWG.',
      'Vælg “Vis alle og eksportér” for at vise skjulte objekter (slukkede/frosne lag bevares) og medtage alle objekter i pakken, eller “Fortsæt med kun synlige” for at udelade skjulte objekter og fjerne blokdefinitioner, der kun bruges af dem, fra DWG-filen.',
      lang,
    );
  }
  return trBi(
    'Choose “Show All & Export” to reveal hidden objects (keeping off/frozen layers) and export the full DWG, or “Continue with visible only” to omit hidden objects and strip hidden-only block definitions from the DWG. Use .f2d to keep hidden objects and their visibility.',
    'Vælg “Vis alle og eksportér” for at vise skjulte objekter (slukkede/frosne lag bevares) og eksportere hele DWG-filen, eller “Fortsæt med kun synlige” for at udelade skjulte objekter og fjerne blokdefinitioner, der kun bruges af dem, fra DWG-filen. Brug .f2d for at bevare skjulte objekter og deres synlighed.',
    lang,
  );
}

export function hiddenDwgExportActions(lang: AppLanguage) {
  return {
    back: trBi('Back', 'Tilbage', lang),
    visibleOnly: trBi('Continue with visible only', 'Fortsæt med kun synlige', lang),
    showAll: trBi('Show All & Export', 'Vis alle og eksportér', lang),
  };
}
