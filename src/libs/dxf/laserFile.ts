import { withoutIsoIllustrations } from '@core/cutGeometry';
import { remapDynamicVisibilityIndices } from '@core/blockOps';
import type { CadDocument } from '@core/types';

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

/** A copy for the laser file: the model without its dimensions and without sheets, so no viewport is written. */
export function withoutLaserFileExtras(doc: CadDocument): CadDocument {
  doc = withoutIsoIllustrations(doc);
  const blocks = { ...doc.blocks };
  for (const [name, block] of Object.entries(blocks)) {
    if (!block.entities.some(e => e.type === 'dimension')) continue;
    const entities = block.entities.filter(e => e.type !== 'dimension');
    const dynamicParams = remapDynamicVisibilityIndices(block.entities, entities, block.dynamicParams);
    blocks[name] = { ...block, entities, dynamicParams };
  }
  return { ...doc, blocks, entities: doc.entities.filter((e) => e.type !== 'dimension'), layouts: [], activeSpace: 'model' };
}
