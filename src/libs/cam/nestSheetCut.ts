// CNC / CAM files of a nest: one file per sheet, zeroed at the sheet's lower-left corner (cam-plader-nulpunkt-01).
// Nesting Studio's own sheet export already writes one file per sheet at (0, 0); these helpers give CNC / CAM Studio
// the same split (by the sheet each packed part was nested on) and the same sheet numbers and file names.

import { isBBoxValid, type Point2D } from '@geom/index';
import { createId, entityBBox, translateEntity, type CadDocument, type CadEntity, type CadUnit, type NestCopyTag } from '@core/index';
import { analyzeCamContours } from './camOps';

const SHEET_UNIT_TO_MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/** One sheet of the cut job. */
export interface NestCutSheet {
  /** 0-based sheet number, ordered by NEST run and `nestCopy.sheet` (shared by CNC / CAM, Nesting Studio and inspectNestExport). */
  sheet: number;
  /** Lower-left corner of the sheet in the drawing; null when an older nest did not record it and it has no frame. */
  origin: Point2D | null;
  /** Sheet width and height in drawing units (null when unknown). */
  size: { w: number; h: number } | null;
  /** Material / thickness layer name when the nest separated sheets by material. */
  material?: string;
  /** Cut ids on this sheet, in the order given. */
  ids: string[];
}

export interface NestCutSplit {
  sheets: NestCutSheet[];
  /** Cut ids that lie on no sheet (not packed by NEST): they keep the drawing's coordinates. */
  rest: string[];
}

export const nestSheetKey = (tag: Pick<NestCopyTag, 'run' | 'sheet'>) => `${tag.run}:${tag.sheet}`;

/**
 * MOVE/COPY of a complete sheet also moves its corner. Editing individual parts leaves the stock in place; a part moved
 * off a sheet without a frame drops its stored corner, so export asks for the origin instead of trusting a stale one.
 */
export function sheetTranslation(doc: CadDocument, ids: ReadonlySet<string>, dx: number, dy: number, copy: boolean) {
  const incomplete = new Set<string>();
  const framed = new Set<string>();
  const runs = new Map<string, string>();
  for (const e of doc.entities) {
    const tag = e.nestCopy;
    if (!tag || tag.sheet === undefined) continue;
    if (tag.role === 'sheet' && tag.run) framed.add(nestSheetKey(tag));
    if (ids.has(e.id)) continue;
    if (tag.role === 'part' || e.type === 'polyline') incomplete.add(nestSheetKey(tag));
  }
  return (e: CadEntity): CadEntity => {
    const moved = translateEntity(e, dx, dy);
    const tag = e.nestCopy;
    if (!tag || tag.sheet === undefined) return moved;
    if (incomplete.has(nestSheetKey(tag))) {
      if (!tag.sheetBox || framed.has(nestSheetKey(tag))) return moved;
      const { sheetBox: _stale, ...rest } = tag;
      return { ...moved, nestCopy: rest };
    }
    if (copy && !runs.has(tag.run)) runs.set(tag.run, createId());
    const b = tag.sheetBox;
    return { ...moved, nestCopy: {
      ...tag, run: runs.get(tag.run) ?? tag.run,
      ...(b && { sheetBox: { ...b, x: b.x + dx, y: b.y + dy } }),
    } };
  };
}

/**
 * Parse `createId()` strings (`<prefix>_<base36Ms>_<base36Seq>`) so NEST runs always sort in
 * chronological creation order — even within the same millisecond or across base-36 digit rollover.
 */
function parseCreateIdRun(run: string): { prefix: string; time: number; seq: number } | null {
  const m = /^([^_]+)_([0-9a-z]+)_([0-9a-z]+)$/.exec(run);
  if (!m) return null;
  const time = parseInt(m[2], 36);
  const seq = parseInt(m[3], 36);
  if (!Number.isFinite(time) || !Number.isFinite(seq)) return null;
  return { prefix: m[1], time, seq };
}

/** Deterministic, locale-independent fallback for custom run ids (e.g. "run-2" before "run-10"). */
function compareNaturalCodeUnits(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(j);
    const da = ca >= 48 && ca <= 57;
    const db = cb >= 48 && cb <= 57;
    if (da && db) {
      let iEnd = i;
      while (iEnd < a.length && a.charCodeAt(iEnd) >= 48 && a.charCodeAt(iEnd) <= 57) iEnd++;
      let jEnd = j;
      while (jEnd < b.length && b.charCodeAt(jEnd) >= 48 && b.charCodeAt(jEnd) <= 57) jEnd++;
      const na = parseInt(a.slice(i, iEnd), 10);
      const nb = parseInt(b.slice(j, jEnd), 10);
      if (na !== nb) return na - nb;
      if (iEnd - i !== jEnd - j) return (iEnd - i) - (jEnd - j);
      i = iEnd;
      j = jEnd;
    } else {
      if (ca !== cb) return ca - cb;
      i++;
      j++;
    }
  }
  return a.length - b.length;
}

/** Stable ordering between NEST runs saved in the drawing (independent of DRAWORDER, copy, move, undo, or save/reopen). */
export function compareNestRuns(a: string, b: string): number {
  const sa = typeof a === 'string' ? a : '';
  const sb = typeof b === 'string' ? b : '';
  if (sa === sb) return 0;
  const pa = parseCreateIdRun(sa);
  const pb = parseCreateIdRun(sb);
  if (pa && pb && pa.prefix === pb.prefix) {
    if (pa.time !== pb.time) return pa.time - pb.time;
    if (pa.seq !== pb.seq) return pa.seq - pb.seq;
  }
  return compareNaturalCodeUnits(sa, sb);
}

/**
 * "run:sheet" → 0-based sheet number over all NEST runs in the drawing.
 * Within a run, sheets always follow `nestCopy.sheet` ascending; across runs, runs follow `compareNestRuns`.
 * Independent of entity draw order (`DRAWORDER`), moving sheets, copying, Undo, or save/reopen.
 */
export function nestSheetNumbers(doc: Pick<CadDocument, 'entities'>): Map<string, number> {
  const sheets = new Map<string, { run: string; sheet: number }>();
  for (const e of doc.entities) {
    const tag = e.nestCopy;
    if (tag?.role !== 'part' || typeof tag.run !== 'string' || !tag.run || typeof tag.sheet !== 'number') continue;
    const key = nestSheetKey(tag);
    if (!sheets.has(key)) sheets.set(key, { run: tag.run, sheet: tag.sheet });
  }
  const ordered = [...sheets.entries()].sort(([, a], [, b]) =>
    compareNestRuns(a.run, b.run) || (a.sheet - b.sheet),
  );
  const out = new Map<string, number>();
  for (let i = 0; i < ordered.length; i++) out.set(ordered[i][0], i);
  return out;
}

/** The packed-part tag of a cut entity: its own, or for a kerf toolpath the tag of the outline it was made from. */
function partTagOf(e: CadEntity, byId: ReadonlyMap<string, CadEntity>): NestCopyTag | undefined {
  const own = e.nestCopy;
  if (own?.role === 'part') return own;
  if (!e.camKerf) return undefined;
  const srcId = e.camKerf.sourceIds?.[0] ?? e.camKerf.sourceId;
  const src = byId.get(srcId)?.nestCopy;
  return src?.role === 'part' ? src : undefined;
}

function polylineBox(e: CadEntity) {
  if (e.type !== 'polyline' || e.vertices.length < 3) return null;
  const xs = e.vertices.map((v) => v.x);
  const ys = e.vertices.map((v) => v.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/**
 * Splits the cut ids by the nest sheet they lie on. The sheet corner is the current position of its dashed frame
 * (so a sheet moved with its frame still zeroes right), else the corner NEST recorded, else (older nests) the frame of
 * that run around the parts. The drawing is only read.
 */
export function splitCutByNestSheet(doc: CadDocument, cutIds: readonly string[]): NestCutSplit {
  const analysis = analyzeCamContours(doc);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const numbers = nestSheetNumbers(doc);
  const groups = new Map<number, { tag: NestCopyTag; ids: string[] }>();
  const rest: string[] = [];
  for (const id of cutIds) {
    const c = analysis.contourById.get(id);
    const e = byId.get(id) ?? (c ? byId.get(c.sourceEntityIds[0]) : undefined);
    const tag = e ? partTagOf(e, byId) : undefined;
    const n = tag && typeof tag.run === 'string' && tag.run && typeof tag.sheet === 'number'
      ? numbers.get(nestSheetKey(tag))
      : undefined;
    if (n === undefined || !tag) {
      rest.push(id);
      continue;
    }
    const g = groups.get(n) ?? { tag, ids: [] };
    g.ids.push(id);
    groups.set(n, g);
  }
  if (groups.size === 0) return { sheets: [], rest };

  const frames = doc.entities.filter(
    (e) => e.nestCopy?.role === 'sheet' && typeof e.nestCopy.run === 'string' && e.nestCopy.run.length > 0 && e.type === 'polyline' && e.closed,
  );
  const docRoundTol = 0.01 / (SHEET_UNIT_TO_MM[doc.settings.units] ?? 1);
  const sheets: NestCutSheet[] = [];
  for (const [sheet, g] of [...groups].sort((a, b) => a[0] - b[0])) {
    const { tag } = g;
    let box: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
    const ownFrames = frames.filter((f) => f.nestCopy!.run === tag.run && f.nestCopy!.sheet === tag.sheet);
    const hasDuplicateFrames = ownFrames.length > 1;
    if (ownFrames.length === 1) box = polylineBox(ownFrames[0]);
    if (!box && !hasDuplicateFrames && tag.sheetBox) {
      // Without a visible sheet frame, only trust the recorded sheetBox when EVERY cut entity on this sheet
      // agrees on the same valid box and all parts still fit safely inside it (never use a stale corner after
      // MOVE / ROTATE / MIRROR / SCALE / COPY / ARRAY / unit mismatch).
      const b = tag.sheetBox;
      let valid = Number.isFinite(b.x + b.y + b.w + b.h) && b.w > 0 && b.h > 0;
      let pMinX = Infinity, pMinY = Infinity, pMaxX = -Infinity, pMaxY = -Infinity;
      let maxKerfHalf = 0;
      for (const id of g.ids) {
        const ent = byId.get(id);
        if (!ent) continue;
        const eTag = partTagOf(ent, byId);
        const eb = eTag?.sheetBox;
        if (
          !eb ||
          !Number.isFinite(eb.x + eb.y + eb.w + eb.h) ||
          Math.abs(eb.x - b.x) > 1e-4 ||
          Math.abs(eb.y - b.y) > 1e-4 ||
          Math.abs(eb.w - b.w) > 1e-4 ||
          Math.abs(eb.h - b.h) > 1e-4
        ) {
          valid = false;
          break;
        }
        if (ent.camKerf && Number.isFinite(ent.camKerf.width) && ent.camKerf.width > 0) {
          maxKerfHalf = Math.max(maxKerfHalf, ent.camKerf.width * 0.5);
        }
        const bb = entityBBox(ent, doc);
        if (isBBoxValid(bb)) {
          pMinX = Math.min(pMinX, bb.minX);
          pMinY = Math.min(pMinY, bb.minY);
          pMaxX = Math.max(pMaxX, bb.maxX);
          pMaxY = Math.max(pMaxY, bb.maxY);
        }
      }
      if (valid && Number.isFinite(pMinX)) {
        const fitTol = maxKerfHalf + docRoundTol;
        if (
          pMinX >= b.x - fitTol &&
          pMinY >= b.y - fitTol &&
          pMaxX <= b.x + b.w + fitTol &&
          pMaxY <= b.y + b.h + fitTol
        ) {
          box = { minX: b.x, minY: b.y, maxX: b.x + b.w, maxY: b.y + b.h };
        }
      }
    }
    if (!box) {
      // A nest made before the sheet corner was recorded: the frame of this run that holds the parts.
      let pMinX = Infinity, pMinY = Infinity, pMaxX = -Infinity, pMaxY = -Infinity;
      for (const id of g.ids) {
        const bb = entityBBox(byId.get(id)!, doc);
        pMinX = Math.min(pMinX, bb.minX);
        pMinY = Math.min(pMinY, bb.minY);
        pMaxX = Math.max(pMaxX, bb.maxX);
        pMaxY = Math.max(pMaxY, bb.maxY);
      }
      for (const f of frames) {
        if (f.nestCopy!.run !== tag.run || typeof f.nestCopy!.sheet === 'number') continue;
        const fb = polylineBox(f);
        if (fb && fb.minX <= pMinX + 1e-6 && fb.minY <= pMinY + 1e-6 && fb.maxX >= pMaxX - 1e-6 && fb.maxY >= pMaxY - 1e-6) {
          box = fb;
          break;
        }
      }
    }
    sheets.push({
      sheet,
      origin: box ? { x: box.minX, y: box.minY } : null,
      size: box ? { w: box.maxX - box.minX, h: box.maxY - box.minY } : null,
      ...(tag.material ? { material: tag.material } : {}),
      ids: g.ids,
    });
  }
  return { sheets, rest };
}

/**
 * A copy of the drawing in which only `ids` are kept, moved so that `origin` becomes (0, 0). Ids stay the same, so a
 * part / hole classification keyed by id still applies. Layers and settings are kept; the drawing itself is unchanged.
 */
export function sheetLocalCutDoc(doc: CadDocument, ids: readonly string[], origin: Point2D | null): CadDocument {
  const analysis = analyzeCamContours(doc);
  const keep = new Set<string>();
  for (const id of ids) {
    const c = analysis.contourById.get(id);
    if (c) {
      for (const sid of c.sourceEntityIds) keep.add(sid);
    } else {
      keep.add(id);
    }
  }
  const dx = origin ? -origin.x : 0;
  const dy = origin ? -origin.y : 0;
  const moved = (e: CadEntity) => (dx === 0 && dy === 0 ? e : { ...translateEntity(e, dx, dy), id: e.id });
  return { ...doc, entities: doc.entities.filter((e) => keep.has(e.id)).map(moved) };
}

/** The cut moves of a simulated program (rapids at safe height are not cuts) — for the "inside the sheet" check. */
export function cutExtent(segments: readonly { kind: string; from: Point2D; to: Point2D }[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of segments) {
    if (s.kind === 'rapid') continue;
    for (const p of [s.from, s.to]) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/** True when the extent lies on a sheet of `w` × `h` placed at (0, 0) (`tol` absorbs output rounding). */
export function extentOnSheet(
  ext: { minX: number; minY: number; maxX: number; maxY: number } | null,
  w: number,
  h: number,
  tol: number,
): boolean {
  if (!ext) return true;
  if (!Number.isFinite(ext.minX + ext.minY + ext.maxX + ext.maxY + w + h + tol)) return false;
  return ext.minX >= -tol && ext.minY >= -tol && ext.maxX <= w + tol && ext.maxY <= h + tol;
}

export type SheetExportIssueReason = 'unsafe-origin' | 'outside-sheet';

export interface SheetExportIssue {
  /** 1-based sheet number (or 0 for a combined all-sheets export). */
  sheet: number;
  reason: SheetExportIssueReason;
  size?: { w: number; h: number };
  extent?: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface SheetExportSafetyCheck {
  ok: boolean;
  issues: SheetExportIssue[];
}

export interface CamSheetExportEntry {
  /** 1-based sheet number, or null for outlines not on a sheet (drawing coordinates). */
  sheet: number | null;
  origin: Point2D | null;
  size: { w: number; h: number } | null;
  /** Cut extent in output units after zeroing at `origin` (null when there are no cut moves). */
  extent: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** Multiplier from drawing units to output units (e.g. `docToOut` for G-code, `1` for DXF/SVG). */
  unitScale: number;
  /** Cutter radius in output units (e.g. half tool diameter or kerf width); allowed past the sheet edge. */
  cutterRadius: number;
  /** Numeric rounding tolerance in output units (e.g. 0.01 mm or 0.0005 in). */
  roundingTol: number;
}

/**
 * Shared export-time safety net for sheet-zeroed exports (CAM G-code / DXF / SVG, multi-sheet ZIP, and
 * reusable by downstream CNC origin checks). Blocks download whenever ANY sheet has an uncertain/missing
 * origin or its cut moves reach outside `[0, w] × [0, h]` beyond `cutterRadius + roundingTol`.
 */
export function checkCamExportSafety(entries: readonly CamSheetExportEntry[]): SheetExportSafetyCheck {
  const issues: SheetExportIssue[] = [];
  for (const job of entries) {
    if (job.sheet === null) continue;
    const originValid =
      job.origin !== null &&
      Number.isFinite(job.origin.x) &&
      Number.isFinite(job.origin.y);
    const sizeValid =
      job.size !== null &&
      Number.isFinite(job.size.w) &&
      Number.isFinite(job.size.h) &&
      job.size.w > 0 &&
      job.size.h > 0 &&
      Number.isFinite(job.unitScale) &&
      job.unitScale > 0;
    if (!originValid || !sizeValid) {
      issues.push({ sheet: job.sheet, reason: 'unsafe-origin' });
      continue;
    }
    const ext = job.extent;
    if (!ext) continue;
    if (!Number.isFinite(ext.minX + ext.minY + ext.maxX + ext.maxY)) {
      issues.push({ sheet: job.sheet, reason: 'unsafe-origin' });
      continue;
    }
    const w = job.size!.w * job.unitScale;
    const h = job.size!.h * job.unitScale;
    const tol = Math.max(0, job.cutterRadius) + Math.max(0, job.roundingTol);
    if (!extentOnSheet(ext, w, h, tol)) {
      issues.push({ sheet: job.sheet, reason: 'outside-sheet', size: { w, h }, extent: ext });
    }
  }
  return { ok: issues.length === 0, issues };
}

/** Minimal shape of Nesting Studio's sheet result and built export doc for shared safety validation. */
export interface NestStudioSheetInfo {
  sheetIndex: number;
  originX: number;
  originY: number;
  width: number;
  height: number;
}

export interface NestStudioExportDocInfo {
  exportDoc: CadDocument;
}

/**
 * Export-time safety net for Nesting Studio's own sheet DXF and multi-sheet ZIP export.
 * Verifies every sheet's origin, dimensions, and actual exported cut-entity bounds before download.
 */
/** NEST_SHEET_FRAME_LAYER and NEST_SHEET_LABEL_LAYER (nestingEngine imports this file, so no import back). */
const NEST_EXPORT_EXTRA_LAYERS: ReadonlySet<string> = new Set(['NEST_SHEET', 'NEST_LABELS']);

export function checkNestStudioExportSafety(
  nestResult: { sheets: readonly NestStudioSheetInfo[] },
  filters: readonly (number | 'all')[],
  builtDocs: readonly (NestStudioExportDocInfo | null)[],
  kerfAllowance = 0,
): SheetExportSafetyCheck {
  const entries: CamSheetExportEntry[] = [];
  for (let i = 0; i < filters.length; i++) {
    const filter = filters[i];
    const built = builtDocs[i];
    const sheetNo = filter === 'all' ? 0 : filter + 1;
    if (!built) {
      entries.push({ sheet: sheetNo, origin: null, size: null, extent: null, unitScale: 1, cutterRadius: 0, roundingTol: 0 });
      continue;
    }
    const doc = built.exportDoc;
    const roundTol = 0.01 / (SHEET_UNIT_TO_MM[doc.settings.units] ?? 1);
    const cutterRadius = Number.isFinite(kerfAllowance) && kerfAllowance > 0 ? kerfAllowance * 0.5 : 0;

    // Measure actual exported part geometry (exclude sheet frames and labels: the sheet title sits above the sheet).
    let ext: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
    for (const e of doc.entities) {
      if (e.nestCopy?.role === 'sheet' || NEST_EXPORT_EXTRA_LAYERS.has(e.layer)) continue;
      const bb = entityBBox(e, doc);
      if (!isBBoxValid(bb)) continue;
      ext = ext
        ? {
            minX: Math.min(ext.minX, bb.minX),
            minY: Math.min(ext.minY, bb.minY),
            maxX: Math.max(ext.maxX, bb.maxX),
            maxY: Math.max(ext.maxY, bb.maxY),
          }
        : { minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY };
    }

    if (filter === 'all') {
      const ref = nestResult.sheets[0];
      if (
        !ref ||
        nestResult.sheets.some(
          (s) => !Number.isFinite(s.originX + s.originY + s.width + s.height) || s.width <= 0 || s.height <= 0,
        )
      ) {
        entries.push({ sheet: 0, origin: null, size: null, extent: ext, unitScale: 1, cutterRadius, roundingTol: roundTol });
        continue;
      }
      const maxW = Math.max(...nestResult.sheets.map((s) => (s.originX - ref.originX) + s.width));
      const maxH = Math.max(...nestResult.sheets.map((s) => (s.originY - ref.originY) + s.height));
      const minX = Math.min(...nestResult.sheets.map((s) => s.originX - ref.originX));
      const minY = Math.min(...nestResult.sheets.map((s) => s.originY - ref.originY));
      const shiftedExt = ext
        ? { minX: ext.minX - minX, minY: ext.minY - minY, maxX: ext.maxX - minX, maxY: ext.maxY - minY }
        : null;
      entries.push({
        sheet: 0,
        origin: { x: ref.originX, y: ref.originY },
        size: { w: maxW - minX, h: maxH - minY },
        extent: shiftedExt,
        unitScale: 1,
        cutterRadius,
        roundingTol: roundTol,
      });
    } else {
      const ref = nestResult.sheets.find((s) => s.sheetIndex === filter) ?? nestResult.sheets[filter];
      entries.push({
        sheet: sheetNo,
        origin: ref && Number.isFinite(ref.originX + ref.originY) ? { x: ref.originX, y: ref.originY } : null,
        size: ref && Number.isFinite(ref.width + ref.height) && ref.width > 0 && ref.height > 0 ? { w: ref.width, h: ref.height } : null,
        extent: ext,
        unitScale: 1,
        cutterRadius,
        roundingTol: roundTol,
      });
    }
  }
  return checkCamExportSafety(entries);
}
