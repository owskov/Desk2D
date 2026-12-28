import { withoutSurfaceMarks } from '@core/cutAnnotations';
import { remapDynamicVisibilityIndices } from '@core/blockOps';
import { isDrawingNoteLayer } from '@core/cutLayerNames';
import { purgeDocument } from '@core/modifyOps';
import type { CadDocument, CadEntity } from '@core/types';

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

/** Keeping dimensions and sheets never opts into cutting drawing notes. */
export function laserFileDocument(doc: CadDocument, keepExtras: boolean): CadDocument {
  // BEND carries both fold axes and instructions. Normal drawing DXF keeps them.
  const excluded = (e: CadEntity) => !!e.isoLinkId || isDrawingNoteLayer(e.layer)
    || e.layer.toUpperCase() === 'BEND'
    || (!keepExtras && e.type === 'dimension');
  function filter(entities: CadEntity[]): CadEntity[] {
    return entities.filter(e => !excluded(e))
      .map(e => e.type === 'xref' ? { ...e, entities: filter(e.entities) } : e);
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
  const layers = doc.layers.some(l => isDrawingNoteLayer(l.name))
    ? doc.layers.filter(l => !isDrawingNoteLayer(l.name)) : doc.layers;
  const currentLayer = isDrawingNoteLayer(doc.currentLayer) ? '0' : doc.currentLayer;
  return { ...doc, isoLinks: undefined, layers, currentLayer, blocks, entities: filter(doc.entities), layouts, activeSpace: keepExtras ? doc.activeSpace : 'model' };
}

/** Follow references after filtering. Editing defaults must not keep empty layers
 * in a laser DXF, and an omitted sheet must not keep its block definitions alive. */
export function laserDxfDocument(doc: CadDocument, keepExtras: boolean): CadDocument {
  const copy = laserFileDocument(doc, keepExtras);
  return purgeDocument({ ...copy, currentLayer: '0', settings: { ...copy.settings, dimLayer: undefined } }).doc;
}
