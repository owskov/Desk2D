import type { CadDocument } from './types';

/**
 * ISOLINK selects its result automatically. Even a selection containing that result
 * cannot authorize a cut. Break Link explicitly makes the illustration real geometry.
 * Use only for output copies, never to replace the user's drawing.
 */
export function withoutIsoIllustrations(doc: CadDocument): CadDocument {
  if (!doc.isoLinks?.length) return doc;
  return { ...doc, isoLinks: undefined, entities: doc.entities.filter(e => !e.isoLinkId) };
}
