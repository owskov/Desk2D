import type { CadDocument, CadEntity } from './types';

/**
 * underlag-i-dxf-01 (K1): a PDF underlay is a reference picture, never part of the drawing. Desk2D keeps only its
 * vectors and the PDF's file name, not the PDF file, so a DXF or DWG has no file to point a PDFUNDERLAY at, and the
 * R2000 formats Desk2D writes have no such object. DXF and DWG therefore leave the underlay out, and the save says so
 * first. Cutting files never hold it. EXPLODE or PDF import still gives its lines as the user's own objects.
 */

/** The PDF's own name, never a folder: the notice must not show a path. */
export function pdfUnderlayFileName(fileName: string | undefined): string {
  const name = (fileName ?? '').split(/[\\/]/).pop()?.trim();
  return name || 'PDF';
}

/**
 * Every PDF underlay a DXF or DWG of this drawing would hold: in model space, on the sheets, in block definitions and
 * in XREFs, on any layer (hidden and frozen too). Returns their count and file names (each name once).
 */
export function pdfUnderlaysInDrawing(doc: Pick<CadDocument, 'entities' | 'blocks' | 'layouts'>): { count: number; names: string[] } {
  let count = 0;
  const names = new Set<string>();
  const scan = (list: readonly CadEntity[] | undefined, depth: number) => {
    if (!list || depth > 16) return;
    for (const e of list) {
      if (e.type === 'pdfunderlay') {
        count++;
        names.add(pdfUnderlayFileName(e.fileName));
      } else if (e.type === 'xref') {
        scan(e.entities, depth + 1);
      }
    }
  };
  scan(doc.entities, 0);
  for (const block of Object.values(doc.blocks ?? {})) scan(block.entities, 0);
  for (const layout of doc.layouts ?? []) scan(layout.paperEntities, 0);
  return { count, names: [...names] };
}

/**
 * The drawing as a DXF or DWG holds it: without PDF underlays at any depth (blocks, XREFs, sheets). Used for the file's
 * extents, so the view of the saved file fits the user's own objects. The same drawing when it has no underlay.
 */
export function withoutPdfUnderlays<T extends Pick<CadDocument, 'entities' | 'blocks' | 'layouts'>>(doc: T): T {
  if (!pdfUnderlaysInDrawing(doc).count) return doc;
  const strip = (list: readonly CadEntity[], depth: number): CadEntity[] => list.filter((e) => e.type !== 'pdfunderlay')
    .map((e) => (e.type === 'xref' && depth < 16 && e.entities.some((c) => c.type === 'pdfunderlay' || c.type === 'xref')
      ? { ...e, entities: strip(e.entities, depth + 1) } : e));
  return {
    ...doc,
    entities: strip(doc.entities, 0),
    blocks: Object.fromEntries(Object.entries(doc.blocks ?? {}).map(([name, b]) => [name, { ...b, entities: strip(b.entities, 0) }])),
    layouts: (doc.layouts ?? []).map((l) => (l.paperEntities ? { ...l, paperEntities: strip(l.paperEntities, 0) } : l)),
  };
}
