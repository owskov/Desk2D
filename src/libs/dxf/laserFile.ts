import type { CadDocument } from '@core/types';

/**
 * nybegynder-emne-01: a DXF of a Desk2D drawing holds more than the part. Its dimensions are DIMENSION objects, and
 * every sheet is written to paper space with its viewport. A laser or cutting program can read them as lines to cut,
 * so the laser file says so and lets the user leave them out. The drawing itself never changes.
 */
export interface LaserFileExtras {
  /** Dimensions in the model, written as DIMENSION objects. */
  dimensions: number;
  /** Sheets (layouts), each written to paper space with its viewport. */
  sheets: number;
}

export function laserFileExtras(doc: CadDocument): LaserFileExtras {
  let dimensions = 0;
  for (const e of doc.entities) if (e.type === 'dimension') dimensions++;
  return { dimensions, sheets: doc.layouts?.length ?? 0 };
}

export const hasLaserFileExtras = (x: LaserFileExtras) => x.dimensions > 0 || x.sheets > 0;

/** A copy for the laser file: the model without its dimensions and without sheets, so no viewport is written. */
export function withoutLaserFileExtras(doc: CadDocument): CadDocument {
  return { ...doc, entities: doc.entities.filter((e) => e.type !== 'dimension'), layouts: [], activeSpace: 'model' };
}
