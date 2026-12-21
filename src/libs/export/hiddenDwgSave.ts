import { resolveDrawingFileFormat, type CadDocument, type DefaultDrawingFormat } from '@core/index';
import { trBi, type AppLanguage } from '@core/i18n';
import type { BatchTabSource } from './batchFileOps';

// Match the Model visibility commands. Off/frozen layers are retained by the DWG writer.
export function hiddenDwgObjects(doc: CadDocument): number {
  let count = 0;
  for (const entity of doc.entities) if (entity.visible === false) count++;
  return count;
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
