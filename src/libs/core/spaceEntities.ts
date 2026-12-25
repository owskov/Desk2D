import type { CadDocument, CadEntity } from './types';

const NO_ENTITIES: readonly CadEntity[] = [];

/** Entities of the space the user is working in: Model Space, or the active layout's own objects (paper space). */
export function spaceEntities(doc: CadDocument): readonly CadEntity[] {
  if (doc.activeSpace === 'model') return doc.entities;
  return doc.layouts?.find((l) => l.id === doc.activeSpace)?.paperEntities ?? NO_ENTITIES;
}

/** The drawing with `updater` applied to every entity of the space the user is working in (see `spaceEntities`). */
export function mapSpaceEntities(doc: CadDocument, updater: (e: CadEntity) => CadEntity): CadDocument {
  if (doc.activeSpace === 'model') return { ...doc, entities: doc.entities.map(updater) };
  const layout = doc.layouts?.find((l) => l.id === doc.activeSpace);
  if (!layout) return doc;
  return {
    ...doc,
    layouts: doc.layouts.map((l) => (l === layout ? { ...l, paperEntities: (l.paperEntities ?? []).map(updater) } : l)),
  };
}
