/**
 * Parts from an open tab that 2D Nesting already laid out (nesting-pladerest K2).
 *
 * "From open tabs" takes every closed outline of the other drawings. A tab can hold the result of an earlier nesting:
 * a sheet file the Nesting Studio exported (opened again), or a drawing whose nested sheets were saved without the
 * nest tags. Those parts are copies of parts that are already on a sheet: nesting them again cuts them twice. They are
 * kept in the list, but start unticked with the reason, so the user sees them and can still tick one.
 * Packed copies that still carry their nest tags never reach the list (the composite builder skips them).
 */
import { bboxFromPoints } from '@geom/index';
import { entityBBox, type CadDocument, type CadEntity } from '@core/index';
import type { ExtractedNestPart } from './nestingEngine';
import { externalEntityRef, type NestExternalSource } from './nestingBatch';

/** `sheet-file`: the whole tab is a sheet file from the Nesting Studio. `on-sheet`: the part lies on a nested sheet. */
export type NestEarlierNestReason = 'sheet-file' | 'on-sheet';

/** The name the Nesting Studio gives a sheet file: `<drawing>[_<material>]_nested_sheet_2.dxf`, `…_nested_all_sheets.dxf`. */
const SHEET_FILE_NAME_RE = /_nested_(?:sheet_\d+|all_sheets|sheets)(?:_\d+)?(?:\.(?:dxf|dwg|f2d|svg))?$/i;

/** Layers only the Nesting Studio writes into a sheet file: the sheet edge and the labels. */
const SHEET_FILE_LAYERS = new Set(['nest_sheet', 'nest_labels']);

/** True when the tab looks like a sheet file exported by the Nesting Studio (by its name or its Desk2D layers). */
export function isEarlierNestSheetFile(source: Pick<NestExternalSource, 'fileName' | 'doc'>): boolean {
  if (SHEET_FILE_NAME_RE.test(source.fileName.trim()) || SHEET_FILE_NAME_RE.test((source.doc.name ?? '').trim())) return true;
  return source.doc.entities.some((e) => SHEET_FILE_LAYERS.has(e.layer.toLowerCase()));
}

type Box = { minX: number; minY: number; maxX: number; maxY: number };

/** The dashed sheet frames 2D Nesting draws on DEFPOINTS; DXF and DWG keep them when the nest tags are lost. */
function sheetFrames(doc: CadDocument): Box[] {
  const frames: Box[] = [];
  for (const e of doc.entities) {
    if (e.type !== 'polyline' || !e.closed || e.vertices.length !== 4 || e.vertices.some((v) => v.bulge)) continue;
    if (e.layer.toUpperCase() !== 'DEFPOINTS' || String(e.linetype ?? '').toUpperCase() !== 'DASHED') continue;
    frames.push(bboxFromPoints(e.vertices));
  }
  return frames;
}

function sourceBox(doc: CadDocument, entities: readonly CadEntity[]): Box | null {
  let box: Box | null = null;
  for (const e of entities) {
    const b = entityBBox(e, doc);
    if (!Number.isFinite(b.minX) || !Number.isFinite(b.maxX)) continue;
    box = box
      ? { minX: Math.min(box.minX, b.minX), minY: Math.min(box.minY, b.minY), maxX: Math.max(box.maxX, b.maxX), maxY: Math.max(box.maxY, b.maxY) }
      : b;
  }
  return box;
}

/**
 * The parts of open tabs that come from an earlier nesting, with the reason. Parts of the drawing itself and of added
 * files are never listed: the user chose those files.
 */
export function earlierNestParts(
  parts: readonly ExtractedNestPart[],
  externalSources: readonly NestExternalSource[],
): Map<string, NestEarlierNestReason> {
  const out = new Map<string, NestEarlierNestReason>();
  const tabs = new Map<string, { src: NestExternalSource; sheetFile: boolean; frames: Box[] | null }>();
  for (const src of externalSources) {
    if (src.kind !== 'tab') continue;
    tabs.set(src.sourceId, { src, sheetFile: isEarlierNestSheetFile(src), frames: null });
  }
  if (tabs.size === 0) return out;
  for (const part of parts) {
    const refs = part.sourceEntityIds.map(externalEntityRef).filter((r): r is NonNullable<typeof r> => r !== null);
    const tab = refs.length > 0 ? tabs.get(refs[0].sourceId) : undefined;
    if (!tab) continue;
    if (tab.sheetFile) {
      out.set(part.id, 'sheet-file');
      continue;
    }
    tab.frames ??= sheetFrames(tab.src.doc);
    if (tab.frames.length === 0) continue;
    const ents = refs.map((r) => tab.src.doc.entities[r.index]).filter((e): e is CadEntity => Boolean(e));
    const b = sourceBox(tab.src.doc, ents);
    if (!b) continue;
    const eps = 1e-6 * Math.max(1, b.maxX - b.minX, b.maxY - b.minY);
    if (tab.frames.some((f) => b.minX >= f.minX - eps && b.maxX <= f.maxX + eps && b.minY >= f.minY - eps && b.maxY <= f.maxY + eps)) {
      out.set(part.id, 'on-sheet');
    }
  }
  return out;
}

/**
 * Parts of an earlier nesting that a sheet file still carries with their nest tag (a DXF or DWG that keeps the
 * nest data when it is opened again). The Nesting Studio never nests them again, so such a file gives no parts:
 * this count lets it say why instead of "0 closed parts".
 */
export function keptNestPartCount(doc: Pick<CadDocument, 'entities'>): number {
  // One placed part can be several objects (an outline and its holes): count placements, not objects.
  const placed = new Set<string>();
  for (const e of doc.entities) {
    const t = e.nestCopy;
    if (t?.role === 'part') placed.add(t.place === undefined ? `id:${e.id}` : `${t.run}|${t.sheet ?? 0}|${t.place}`);
  }
  return placed.size;
}
