/**
 * What Laser Clean cleans in the open drawing after 2D Nesting (core-laserrens-01).
 *
 * Nest → Transfer to drawing leaves the packed copies next to their originals, with the sheet frames, labels and
 * perhaps the remnant the parts were laid on. A cutting file of the whole drawing cuts every part twice and the edge
 * of the remnant too. Laser Clean therefore takes the sheets only by default — the packed parts and the marking that
 * travels with them — using the same tags as the DXF, CNC and Laser Studio exports (`inspectNestExport`,
 * `isNestStock`). Nothing here changes the drawing.
 */
import type { CadDocument } from '@core/index';
import { inspectNestExport, type NestExportInfo } from '../cam/nestExport';
import { isNestStock } from '../cam/camOps';
import { isNestSheetFrameTrace } from '../cam/nestLeftOut';

export interface LaserNestScope {
  /** The same answer the DXF export asks with (counts, doubled, sheet marks). */
  info: NestExportInfo;
  /** Ids cleaned with »Sheets only«: every packed part and the marking (engraving, bend lines) that travels with it. */
  partIds: string[];
  /** Objects left out of the cutting file with »Sheets only«. */
  leftOut: { originals: number; sheets: number; remnant: number };
}

/** The packed parts of the drawing, or null when the drawing holds no nest tags (plain drawing, Undo of Transfer). */
export function laserNestScope(doc: CadDocument): LaserNestScope | null {
  const info = inspectNestExport(doc);
  if (info.packedParts === 0) return null;
  const partIds: string[] = [];
  const originals = new Set<string>();
  for (const e of doc.entities) {
    if (e.camKerf || e.nestCopy?.role !== 'part') continue;
    partIds.push(e.id);
    for (const id of e.nestCopy.sourceIds ?? []) originals.add(id);
  }
  let originalObjects = 0;
  // Sheets, not objects: a frame and its label are one sheet. Older nests did not tag the sheet, so count their frames.
  const sheets = new Set<string>();
  let remnant = 0;
  for (const e of doc.entities) {
    if (e.nestCopy?.role === 'part') continue;
    if (e.nestCopy?.role === 'sheet') {
      if (e.nestCopy.sheet !== undefined) sheets.add(`${e.nestCopy.run}:${e.nestCopy.sheet}`);
      else if (e.type === 'polyline') sheets.add(e.id);
    }
    else if (isNestStock(doc, e)) remnant++;
    else if (originals.has(e.id)) originalObjects++;
  }
  return { info, partIds, leftOut: { originals: originalObjects, sheets: sheets.size || (info.sheetMarks > 0 ? 1 : 0), remnant } };
}

/**
 * When the user picked the objects: the choice stands, but it says what would be cut twice — originals picked together
 * with their packed copies — and whether the remnant the parts were laid on is in it.
 */
export function laserNestSelectionDoubles(doc: CadDocument, selectedIds: ReadonlySet<string>): { doubled: number; stock: number } {
  const places = new Map<string, readonly string[]>();
  for (const e of doc.entities) {
    if (!selectedIds.has(e.id) || e.camKerf || e.nestCopy?.role !== 'part' || e.nestCopy.mark) continue;
    places.set(`${e.nestCopy.run}:${e.nestCopy.place ?? e.id}`, e.nestCopy.sourceIds ?? []);
  }
  let doubled = 0;
  for (const sources of places.values()) if (sources.some((id) => selectedIds.has(id))) doubled++;
  let stock = 0;
  for (const e of doc.entities) if (selectedIds.has(e.id) && !e.nestCopy && isNestStock(doc, e)) stock++;
  return { doubled, stock };
}

/**
 * A nest saved as DXF or DWG and opened again: its sheet frames are there, but nothing says which parts are the packed
 * copies. Laser Clean then says so instead of guessing.
 */
export function laserNestTagsMissing(doc: CadDocument): boolean {
  if (doc.entities.some((e) => e.nestCopy)) return false;
  return doc.entities.some(isNestSheetFrameTrace);
}

/**
 * The objects Laser Clean cleans in the open drawing: the user's selection when there is one, otherwise the packed
 * parts after 2D Nesting (»Sheets only«, the default) or the whole drawing (null).
 */
export function laserDrawingScope(doc: CadDocument, selectedIds: ReadonlySet<string>, sheetsOnly = true): string[] | null {
  const picked = selectedIds.size > 0 ? doc.entities.filter((e) => selectedIds.has(e.id)).map((e) => e.id) : [];
  if (picked.length > 0) return picked;
  if (!sheetsOnly) return null;
  return laserNestScope(doc)?.partIds ?? null;
}
