import { isDesk2dTitleBlock } from '@core/titleBlockFile';
import type { CadDocument } from '@core/types';
import { laserFileExtras, type LaserFileExtras } from './laserFile';

/** Only the contents worth asking about. The file itself still includes or excludes all sheets together. */
export function laserQuestion(doc: CadDocument, { dimensions } = laserFileExtras(doc)): LaserFileExtras | null {
  let sheets = 0;
  for (const sheet of doc.layouts ?? []) {
    if (sheet.paperEntities?.some(e => !isDesk2dTitleBlock(e, doc))) sheets++;
  }
  return dimensions || sheets ? { dimensions, sheets } : null;
}
