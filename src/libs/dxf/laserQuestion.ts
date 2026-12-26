import { isDesk2dTitleBlock } from '@core/titleBlockFile';
import type { CadDocument } from '@core/types';
import type { LaserFileExtras } from './laserFile';

/** Only the contents worth asking about. The file itself still includes or excludes all sheets together. */
export function laserQuestion(doc: CadDocument): LaserFileExtras | null {
  let sheets = 0;
  for (const sheet of doc.layouts ?? []) {
    if (sheet.paperEntities?.some(e => !isDesk2dTitleBlock(e, doc))) sheets++;
  }
  let dimensions = 0;
  for (const e of doc.entities) if (e.type === 'dimension') dimensions++;
  // DXF writes each definition once, even if it is unused or referenced multiple times.
  for (const block of Object.values(doc.blocks)) {
    for (const e of block.entities) if (e.type === 'dimension') dimensions++;
  }
  return dimensions || sheets ? { dimensions, sheets } : null;
}
