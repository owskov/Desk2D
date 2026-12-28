import { withoutSurfaceMarks } from '@core/cutAnnotations';
import { remapDynamicVisibilityIndices } from '@core/blockOps';
import { getLayer } from '@core/colors';
import { isDrawingNoteLayer } from '@core/cutLayerNames';
import { entityTableReferences, purgeDocument } from '@core/modifyOps';
import { tableNameKey } from '@core/tableNames';
import { isHostSharedLayer, xrefChildDoc, xrefHasOwnLayers } from '@core/xrefLayers';
import type { CadDocument, CadEntity, Layer } from '@core/types';

/**
 * nybegynder-emne-01: a DXF of a Desk2D drawing holds more than the part. Its dimensions are DIMENSION objects, and
 * every sheet is written to paper space with its viewport. A laser or cutting program can read them as lines to cut,
 * so the laser file says so and lets the user leave them out. The drawing itself never changes.
 */
export interface LaserFileExtras {
  /** Dimension objects in the model and in each saved block definition, counted once per definition. */
  dimensions: number;
  /** Sheets (layouts), each written to paper space with its viewport. */
  sheets: number;
}

export function laserFileExtras(doc: CadDocument): LaserFileExtras {
  let dimensions = 0;
  for (const e of doc.entities) if (e.type === 'dimension') dimensions++;
  // The writer emits all block definitions, even unused ones. No recursion through inserts or cycles.
  for (const block of Object.values(doc.blocks)) {
    for (const e of block.entities) if (e.type === 'dimension') dimensions++;
  }
  return { dimensions, sheets: doc.layouts?.length ?? 0 };
}

export const hasLaserFileExtras = (x: LaserFileExtras) => x.dimensions > 0 || x.sheets > 0;

/** The result bar's "Save without them" copy. */
export function withoutLaserFileExtras(doc: CadDocument): CadDocument {
  return laserFileDocument(doc, false);
}

const defaultLayer = (l: Layer) => l.visible !== false && !l.frozen && l.printable !== false;

/** An insert whose entire definition was filtered out is not an exportable part. */
export function hasLaserGeometry(doc: CadDocument): boolean {
  const { visitEntity, blocks } = entityTableReferences(doc);
  const path = (e: CadEntity): boolean => e.type === 'xref' ? e.entities.some(path)
    : e.type !== 'insert' && e.type !== 'dimension';
  for (const e of doc.entities) {
    if (path(e)) return true;
    visitEntity(e);
  }
  return blocks.some(block => block.entities.some(path));
}

/** Offer used drawing layers, including reachable block contents, not editing defaults or abandoned blocks. */
export function laserLayerOptions(doc: CadDocument, copy = laserFileDocument(doc, true, new Set())) {
  const { visitEntity, usedLayers } = entityTableReferences(copy);
  for (const e of copy.entities) visitEntity(e);
  for (const sheet of copy.layouts) for (const e of sheet.paperEntities ?? []) visitEntity(e);
  return doc.layers.filter(l => usedLayers.has(tableNameKey(l.name)))
    .map(l => ({ ...l, key: tableNameKey(l.name), included: defaultLayer(l) }));
}

/** Only the standalone laser command supplies a layer choice. An empty set explicitly includes every layer. */
export function laserFileDocument(doc: CadDocument, keepExtras: boolean, omitted?: ReadonlySet<string>): CadDocument {
  // BEND carries both fold axes and instructions. Normal drawing DXF keeps them.
  const excluded = (e: CadEntity, ref?: CadDocument) => !!e.isoLinkId || isDrawingNoteLayer(e.layer)
    || e.layer.toUpperCase() === 'BEND'
    || (!keepExtras && e.type === 'dimension')
    || (omitted && (e.visible === false || (ref && !isHostSharedLayer(e.layer)
      ? !defaultLayer(getLayer(ref, e.layer)) : omitted.has(tableNameKey(e.layer)))));
  function filter(entities: CadEntity[], ref?: CadDocument): CadEntity[] {
    return entities.filter(e => !excluded(e, ref)).map(e => {
      if (e.type !== 'xref') return e;
      // Private reference layers are independent of identically named host layers.
      const childDoc = omitted && xrefHasOwnLayers(e) ? xrefChildDoc(ref ?? doc, e) : ref;
      return { ...e, entities: filter(e.entities, childDoc) };
    });
  }
  doc = withoutSurfaceMarks(doc);
  const blocks = { ...doc.blocks };
  for (const [name, block] of Object.entries(blocks)) {
    if (!block.entities.some(e => excluded(e) || e.type === 'xref')) continue;
    const entities = filter(block.entities);
    const dynamicParams = remapDynamicVisibilityIndices(block.entities, entities, block.dynamicParams);
    blocks[name] = { ...block, entities, dynamicParams };
  }
  const layouts = keepExtras ? doc.layouts.map(l => l.paperEntities?.length
    ? { ...l, paperEntities: filter(l.paperEntities) } : l) : [];
  let layers = doc.layers.some(l => isDrawingNoteLayer(l.name))
    ? doc.layers.filter(l => !isDrawingNoteLayer(l.name)) : doc.layers;
  // Explicit opt-ins must participate in contour/mark selection and be visible when reopened.
  if (omitted) layers = layers.map(l => defaultLayer(l) || omitted.has(tableNameKey(l.name))
    ? l : { ...l, visible: true, frozen: false, printable: true });
  const currentLayer = isDrawingNoteLayer(doc.currentLayer) ? '0' : doc.currentLayer;
  return { ...doc, isoLinks: undefined, layers, currentLayer, blocks, entities: filter(doc.entities), layouts, activeSpace: keepExtras ? doc.activeSpace : 'model' };
}

/** Follow references after filtering. Editing defaults must not keep empty layers
 * in a laser DXF, and an omitted sheet must not keep its block definitions alive. */
export function laserDxfDocument(doc: CadDocument, keepExtras: boolean): CadDocument {
  const copy = laserFileDocument(doc, keepExtras);
  return purgeDocument({ ...copy, currentLayer: '0', settings: { ...copy.settings, dimLayer: undefined } }).doc;
}
