import type { CadDocument, LayoutConfig } from './types';
import { createId } from './entityOps';
import { cloneEntitySetWithRemap } from './modifyOps';
import { automaticSheetWord, nextSheetName, sheetNameTaken } from './paperSheet';
import { refreshDocumentFields } from '../scripting/fieldsAndFormulas';

export function addPaperSheet(doc: CadDocument, sheet: LayoutConfig): CadDocument {
  return refreshDocumentFields({ ...doc, layouts: [...doc.layouts, sheet], activeSpace: sheet.id });
}

/** Insert and activate in one document change. Model objects and block definitions stay shared. */
export function copySheet(doc: CadDocument, id: string, copyId = createId('layout')): CadDocument {
  const index = doc.layouts.findIndex(l => l.id === id);
  if (index < 0) return doc;
  const { paperEntities, ...source } = doc.layouts[index];
  const copy: LayoutConfig = structuredClone(source);
  copy.id = copyId;
  const stem = source.name.trim();
  const word = automaticSheetWord(stem, source.autoName);
  if (word) {
    copy.autoName = true;
    copy.name = nextSheetName(doc.layouts, word, copy.paperSize);
  } else {
    const root = stem.replace(/ \(\d+\)$/, '') || stem;
    let n = 2;
    do { copy.name = `${root} (${n++})`; } while (sheetNameTaken(doc.layouts, copy.name));
  }
  for (const viewport of copy.viewports ?? []) viewport.id = createId('vp');
  if (paperEntities) {
    const ids = new Map<string, string>();
    const arrays = new Map<string, string>();
    const entities = cloneEntitySetWithRemap(paperEntities, e => structuredClone(e), undefined, ids);
    // Ordinary COPY drops associations outside the selection. Both sheets still see the same model.
    entities.forEach((entity, i) => {
      const meta = entity.arrayMeta;
      if (meta) {
        const id = arrays.get(meta.arrayId) ?? createId('array');
        arrays.set(meta.arrayId, id);
        meta.arrayId = id;
        if (meta.sourceIds) meta.sourceIds = meta.sourceIds.map(source => ids.get(source) ?? source);
        if (meta.pathEntityId) meta.pathEntityId = ids.get(meta.pathEntityId) ?? meta.pathEntityId;
      }
      const original = paperEntities[i];
      if (entity.type !== 'dimension' || original.type !== 'dimension') return;
      for (const key of ['assocRef1', 'assocRef2', 'assocRef3'] as const) {
        const ref = original[key];
        if (!entity[key] && ref) entity[key] = { ...ref };
      }
    });
    copy.paperEntities = entities;
  }
  const layouts = doc.layouts.slice();
  layouts.splice(index + 1, 0, copy);
  return refreshDocumentFields({ ...doc, layouts, activeSpace: copy.id });
}

/** 'to' is the final zero-based sheet index, excluding Model. */
export function moveSheet(doc: CadDocument, id: string, to: number): CadDocument {
  const from = doc.layouts.findIndex(l => l.id === id);
  if (from < 0 || from === to || !Number.isInteger(to) || to < 0 || to >= doc.layouts.length) return doc;
  const layouts = doc.layouts.slice();
  layouts.splice(to, 0, ...layouts.splice(from, 1));
  return refreshDocumentFields({ ...doc, layouts });
}
