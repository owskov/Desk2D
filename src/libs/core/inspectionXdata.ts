import type { DimensionEntity } from './types';

/**
 * DESK2D XDATA for a dimension's inspection frame (DIMINSPECT), so Desk2D shows the frame again when a saved DXF is
 * opened (maal-hjaelpebue-02 F3). Other programs draw the frame from the dimension's `*D` block.
 * The record is the tag, the shape, then the label and the rate; an empty string means there is none.
 */
export const INSPECTION_XDATA_TAG = 'INSPECT';

export function inspectionXdataStrings(dim: DimensionEntity): string[] | undefined {
  const insp = dim.inspection;
  if (!insp) return undefined;
  return [INSPECTION_XDATA_TAG, insp.shape, insp.label ?? '', insp.rate ?? ''];
}

/**
 * The inspection frame in a dimension's DESK2D strings (tag first), or undefined. The tag is looked for as the
 * first `INSPECT`, as the records before it (ORD_PREFIX, ARC_EXT and its numbers) can never be that word.
 */
export function parseInspectionXdata(values: readonly string[]): DimensionEntity['inspection'] {
  const i = values.findIndex((v) => v.trim().toUpperCase() === INSPECTION_XDATA_TAG);
  if (i < 0) return undefined;
  const shape = values[i + 1]?.trim().toLowerCase();
  if (shape !== 'round' && shape !== 'angular') return undefined;
  const label = values[i + 2]?.trim();
  const rate = values[i + 3]?.trim();
  return { shape, ...(label ? { label } : {}), ...(rate ? { rate } : {}) };
}
