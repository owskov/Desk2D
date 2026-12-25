// blok-beskaering-01: block clips (XCLIP) as DWG and DXF store them. A clipped INSERT has an extension dictionary with
// ACAD_FILTER → SPATIAL → SPATIAL_FILTER: the boundary in the clip's own coordinates, the inverse of the copy's
// placement when it was clipped, and the transform from the drawing into the clip's coordinates. The clip in block
// coordinates is therefore `inverse · transform⁻¹ · points`; other programs leave the filter as it is when the copy is
// moved, turned or scaled. An inverted clip stores the outline of what stays visible (around the boundary, within the
// block) plus the drawn boundary in an ACAD_INVERTEDCLIP_ROUNDTRIP record, so a program that only knows ordinary
// clips still shows it right. Desk2D shows `clipPolygon` (drawing coordinates) and keeps the filter to write it back.
import { matApply, matBlockTransform, matInvert, type Matrix2D, type Point2D } from '@geom/index';
import type { CadDocument, InsertClipFilter, InsertEntity } from './types';
import { formatUi, tUi, type AppLanguage } from './i18n';

const EPS = 1e-9;

/** The 12 numbers of an identity 3×4 matrix (rows of 4). */
export const IDENTITY_3X4: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

function finite(list: readonly number[] | undefined, n: number): list is number[] {
  return !!list && list.length === n && list.every(Number.isFinite);
}

/** The plan part of a 3×4 matrix, or null when it does not keep the drawing plane flat (a tilted clip). */
function planMatrix(m: readonly number[]): Matrix2D | null {
  if (!finite(m as number[], 12)) return null;
  // z must not depend on x or y, and x, y must not depend on z (points have z = 0, so the z column is harmless, but a
  // matrix that tilts the plane cannot be shown in plan).
  if (Math.abs(m[8]) > 1e-9 || Math.abs(m[9]) > 1e-9 || Math.abs(Math.abs(m[10]) - 1) > 1e-6) return null;
  return { a: m[0], c: m[1], e: m[3], b: m[4], d: m[5], f: m[7] };
}

function toRows(m: Matrix2D): number[] {
  return [m.a, m.c, 0, m.e, m.b, m.d, 0, m.f, 0, 0, 1, 0];
}

/** The boundary as a closed outline: two points are the corners of a rectangle. */
export function filterOutline(points: readonly Point2D[]): Point2D[] {
  if (points.length === 2) {
    const [p, q] = points;
    return [{ x: p.x, y: p.y }, { x: q.x, y: p.y }, { x: q.x, y: q.y }, { x: p.x, y: q.y }];
  }
  return points.map((p) => ({ x: p.x, y: p.y }));
}

/** The matrix block definition → drawing of a copy (its placement and the block's base point). */
export function insertBlockMatrix(ins: InsertEntity, doc: Pick<CadDocument, 'blocks'>): Matrix2D {
  const block = Object.prototype.hasOwnProperty.call(doc.blocks, ins.blockName) ? doc.blocks[ins.blockName] : undefined;
  return matBlockTransform(ins.position, ins.rotation || 0, ins.scaleX || 1, ins.scaleY || 1, block?.basePoint ?? { x: 0, y: 0 });
}

/** The matrix clip coordinates → block definition, or null when the filter cannot be shown in plan. */
function filterToBlock(f: InsertClipFilter): Matrix2D | null {
  const inv = planMatrix(f.inverse);
  const tr = planMatrix(f.transform);
  if (!inv || !tr) return null;
  if (f.normal && (Math.abs(f.normal.x) > 1e-9 || Math.abs(f.normal.y) > 1e-9)) return null;
  const back = matInvert(tr);
  if (!back) return null;
  const m = mul(inv, back);
  return Math.abs(m.a * m.d - m.b * m.c) > EPS ? m : null;
}

function mul(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f,
  };
}

function area(poly: readonly Point2D[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    s += p.x * q.y - q.x * p.y;
  }
  return s / 2;
}

/** The clip outline in drawing coordinates for this copy now, or null when the filter cannot be shown. */
export function filterDrawingOutline(ins: InsertEntity, f: InsertClipFilter, doc: Pick<CadDocument, 'blocks'>): Point2D[] | null {
  if (f.points.length < 2 || !f.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
  const toBlock = filterToBlock(f);
  if (!toBlock) return null;
  const m = mul(insertBlockMatrix(ins, doc), toBlock);
  const out = filterOutline(f.points).map((p) => matApply(m, p));
  return out.length >= 3 && Math.abs(area(out)) > EPS ? out : null;
}

/** What reading a file's clip gave: shown, turned off (shown whole) or not shown (kept for the save). */
export type FileClipResult = 'shown' | 'off' | 'unshown';

/** Puts the file's clip on the copy: the filter is kept, and `clipPolygon` is what it shows. */
export function applyFileClip(ins: InsertEntity, f: InsertClipFilter, doc: Pick<CadDocument, 'blocks'>): FileClipResult {
  ins.clipFilter = f;
  delete ins.clipPolygon;
  const outline = filterDrawingOutline(ins, f, doc);
  if (!outline) return 'unshown';
  if (f.off) return 'off';
  ins.clipPolygon = outline;
  return 'shown';
}

function samePolygon(a: readonly Point2D[], b: readonly Point2D[]): boolean {
  if (a.length !== b.length) return false;
  let size = 1;
  for (const p of a) size = Math.max(size, Math.abs(p.x), Math.abs(p.y));
  const tol = size * 1e-7;
  return a.every((p, i) => Math.abs(p.x - b[i].x) <= tol && Math.abs(p.y - b[i].y) <= tol);
}

/** Two points when the outline is an axis-aligned rectangle (as other programs write a rectangular clip). */
function rectangleCorners(poly: readonly Point2D[]): Point2D[] | null {
  if (poly.length !== 4) return null;
  const xs = poly.map((p) => p.x), ys = poly.map((p) => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const tol = Math.max(1, maxX - minX, maxY - minY) * 1e-9;
  const corner = (x: number, y: number) => poly.some((p) => Math.abs(p.x - x) <= tol && Math.abs(p.y - y) <= tol);
  if (!(corner(minX, minY) && corner(maxX, minY) && corner(maxX, maxY) && corner(minX, maxY))) return null;
  if (maxX - minX <= tol || maxY - minY <= tol) return null;
  return [{ x: minX, y: minY }, { x: maxX, y: maxY }];
}

/**
 * The SPATIAL_FILTER a save writes for this copy: the file's own filter when it still gives what is shown (so an
 * unchanged drawing writes the same clip), otherwise a new filter for `clipPolygon`. Undefined: no clip.
 */
export function clipFilterToWrite(ins: InsertEntity, doc: Pick<CadDocument, 'blocks'>): InsertClipFilter | undefined {
  const shown = ins.clipPolygon && ins.clipPolygon.length >= 3 ? ins.clipPolygon : undefined;
  const f = ins.clipFilter;
  if (f) {
    const outline = filterDrawingOutline(ins, f, doc);
    // Turned off, or not shown in plan: nothing on screen to compare with, so the file's filter is written as it was.
    if (!shown && (f.off || !outline)) return f;
    if (shown && outline && !f.off && samePolygon(outline, shown)) return f;
  }
  if (!shown) return undefined;
  const inv = matInvert(insertBlockMatrix(ins, doc));
  if (!inv) return undefined;
  return { points: rectangleCorners(shown) ?? shown.map((p) => ({ x: p.x, y: p.y })), inverse: toRows(inv), transform: [...IDENTITY_3X4] };
}

/** XCLIP New / Delete: a new clip (drawing coordinates) or none. The file's filter goes with the old clip. */
export function withInsertClip(ins: InsertEntity, polygon: readonly Point2D[] | undefined): InsertEntity {
  const { clipPolygon: _c, clipFilter: _f, clipUnreadable: _u, ...rest } = ins;
  return polygon && polygon.length >= 3 ? { ...rest, clipPolygon: polygon.map((p) => ({ x: p.x, y: p.y })) } : rest;
}

/** Whether the copy has a clip, also one that is turned off. */
export function insertHasClip(ins: InsertEntity): boolean {
  return Boolean((ins.clipPolygon && ins.clipPolygon.length >= 3) || ins.clipFilter);
}

/** Whether the copy's clip is turned off (XCLIP OFF). */
export function insertClipIsOff(ins: InsertEntity): boolean {
  return Boolean(ins.clipFilter?.off && !(ins.clipPolygon && ins.clipPolygon.length >= 3));
}

/**
 * XCLIP OFF / ON: the copy shows whole while the boundary is kept, or clipped again. Null when there is nothing to
 * turn (no clip, already in that state, or a clip that cannot be shown).
 */
export function withInsertClipOff(ins: InsertEntity, off: boolean, doc: Pick<CadDocument, 'blocks'>): InsertEntity | null {
  if (off) {
    if (!(ins.clipPolygon && ins.clipPolygon.length >= 3)) return null;
    const filter = clipFilterToWrite(ins, doc);
    if (!filter) return null;
    const { clipPolygon: _c, ...rest } = ins;
    return { ...rest, clipFilter: { ...filter, off: true } };
  }
  const f = ins.clipFilter;
  if (!f?.off) return null;
  const { off: _o, ...on } = f;
  const outline = filterDrawingOutline(ins, on, doc);
  if (!outline) return null;
  return { ...ins, clipFilter: on, clipPolygon: outline };
}

/** What reading a file's block clips gave, by block name (one entry per copy), for the note on opening. */
export interface BlockClipReadNote {
  /** Clips with front and/or back clip planes: shown in plan, the planes kept for the save. */
  planes: string[];
  /** Clips that cannot be shown in plan (tilted): the copy is shown whole, the clip is kept for the save. */
  unshown: string[];
  /** Clips the file has but whose data could not be read: shown whole, and lost if the drawing is saved. */
  unreadable: string[];
}

export function hasBlockClipReadNote(n: BlockClipReadNote | undefined): n is BlockClipReadNote {
  return !!n && (n.planes.length > 0 || n.unshown.length > 0 || n.unreadable.length > 0);
}

/** One SPATIAL_FILTER as the readers give it. `extensionDict` is the filter's own dictionary (inverted clip). */
export interface FileSpatialFilter {
  handle: string;
  owner: string;
  points: Point2D[];
  inverse: number[];
  transform: number[];
  origin?: { x: number; y: number; z: number };
  normal?: { x: number; y: number; z: number };
  shown: boolean;
  front?: number;
  back?: number;
}

/** The file objects the clip of a copy is found through (handles in upper-case hex without leading zeros). */
export interface FileClipObjects {
  filters: readonly FileSpatialFilter[];
  /** Dictionary handle → its owner and entries. */
  dicts: ReadonlyMap<string, { owner: string; entries: ReadonlyArray<readonly [string, string]> }>;
  /** XRECORD handle → its owner and data (code, value; points as {x, y}). */
  xrecords: ReadonlyMap<string, { owner: string; data: ReadonlyArray<{ code: number; value: unknown }> }>;
  /** INSERT handle → the handle of its extension dictionary, when the reader gives it. */
  insertXdicts?: ReadonlyMap<string, string>;
}

function xrecordPoints(data: ReadonlyArray<{ code: number; value: unknown }>, marker: string): Point2D[] | undefined {
  const at = data.findIndex((d) => d.code === 102 && String(d.value).trim() === marker);
  if (at < 0) return undefined;
  const out: Point2D[] = [];
  for (let i = at + 1; i < data.length && data[i].code !== 102; i++) {
    const v = data[i].value as { x?: unknown; y?: unknown } | number | null;
    if (data[i].code !== 10) continue;
    // DWG gives a point; DXF gives x (10) and then y (20).
    if (v && typeof v === 'object' && typeof v.x === 'number' && typeof v.y === 'number') out.push({ x: v.x, y: v.y });
    else if (typeof v === 'number' && data[i + 1]?.code === 20 && typeof data[i + 1].value === 'number') out.push({ x: v, y: data[i + 1].value as number });
  }
  return out;
}

/**
 * The clip filter of each clipped INSERT, by the INSERT's handle: through SPATIAL_FILTER → SPATIAL dictionary →
 * ACAD_FILTER dictionary → INSERT. An INSERT whose extension dictionary has ACAD_FILTER without a readable filter maps to
 * null (the clip could not be read).
 */
export function fileClipFilters(o: FileClipObjects): Map<string, InsertClipFilter | null> {
  const out = new Map<string, InsertClipFilter | null>();
  const entry = (dict: string, name: string) => o.dicts.get(dict)?.entries.find(([k]) => k.toUpperCase() === name)?.[1];
  const byHandle = new Map(o.filters.map((f) => [f.handle, f]));
  // The filter's own extension dictionary (an inverted clip's ACAD_XREC_ROUNDTRIP), by the filter it belongs to.
  const roundTrip = new Map<string, ReadonlyArray<{ code: number; value: unknown }>>();
  for (const [, x] of o.xrecords) {
    const dict = o.dicts.get(x.owner);
    if (!dict) continue;
    if (x.data.some((d) => d.code === 102 && String(d.value).trim() === 'ACAD_INVERTEDCLIP_ROUNDTRIP')) roundTrip.set(dict.owner, x.data);
  }
  for (const f of o.filters) {
    const spatial = o.dicts.get(f.owner);
    const acadFilter = spatial ? o.dicts.get(spatial.owner) : undefined;
    if (!spatial || !acadFilter || entry(f.owner, 'SPATIAL') !== f.handle || entry(spatial.owner, 'ACAD_FILTER') !== f.owner) continue;
    const insert = acadFilter.owner;
    if (!insert) continue;
    const filter: InsertClipFilter = {
      points: f.points.map((p) => ({ x: p.x, y: p.y })),
      inverse: [...f.inverse],
      transform: [...f.transform],
      ...(f.origin ? { origin: { ...f.origin } } : {}),
      ...(f.normal ? { normal: { ...f.normal } } : {}),
      ...(f.shown ? {} : { off: true }),
      ...(f.front !== undefined ? { front: f.front } : {}),
      ...(f.back !== undefined ? { back: f.back } : {}),
    };
    const rt = roundTrip.get(f.handle);
    if (rt) {
      const drawn = xrecordPoints(rt, 'ACAD_INVERTEDCLIP_ROUNDTRIP');
      const compare = xrecordPoints(rt, 'ACAD_INVERTEDCLIP_ROUNDTRIP_COMPARE');
      // Only while the outline is still the one written for it (another program may have changed the clip since).
      if (drawn && drawn.length >= 2 && compare && samePolygon(compare, filter.points)) filter.inverted = drawn;
    }
    const ok = filter.points.length >= 2 && finite(filter.inverse, 12) && finite(filter.transform, 12);
    out.set(insert, ok ? filter : null);
  }
  // An INSERT whose extension dictionary names ACAD_FILTER → SPATIAL, but whose filter was not read. The extension
  // dictionary is the INSERT's own (DWG) or a dictionary the INSERT owns (DXF: its owner is the INSERT).
  const xdicts: Array<[string, string]> = [...(o.insertXdicts ?? [])];
  for (const [h, d] of o.dicts) if (d.owner && entry(h, 'ACAD_FILTER')) xdicts.push([d.owner, h]);
  for (const [ins, xdict] of xdicts) {
    if (out.has(ins)) continue;
    const fd = entry(xdict, 'ACAD_FILTER');
    const sf = fd ? entry(fd, 'SPATIAL') : undefined;
    if (sf && !byHandle.has(sf)) out.set(ins, null);
  }
  return out;
}

/**
 * Puts the file's clips on the copies (model space, sheets and blocks), by the handle each copy came from. Returns what
 * the note on opening must say, by block name.
 */
export function applyFileClipFilters(
  doc: CadDocument,
  filters: ReadonlyMap<string, InsertClipFilter | null>,
  handleOf: (e: InsertEntity) => string | undefined,
): BlockClipReadNote {
  const note: BlockClipReadNote = { planes: [], unshown: [], unreadable: [] };
  if (!filters.size) return note;
  const visit = (list: readonly import('./types').CadEntity[] | undefined) => {
    for (const e of list ?? []) {
      if (e.type !== 'insert') continue;
      const h = handleOf(e);
      if (!h || !filters.has(h)) continue;
      const f = filters.get(h);
      if (!f) {
        e.clipUnreadable = true;
        note.unreadable.push(e.blockName);
        continue;
      }
      const res = applyFileClip(e, f, doc);
      if (res === 'unshown') note.unshown.push(e.blockName);
      else if (f.front !== undefined || f.back !== undefined) note.planes.push(e.blockName);
    }
  };
  visit(doc.entities);
  for (const l of doc.layouts ?? []) visit(l.paperEntities);
  for (const b of Object.values(doc.blocks)) visit(b?.entities);
  return note;
}

/** The copies a save cannot keep the clip of (the clip could not be read when the file was opened), by block name. */
export function unreadableClipBlocks(doc: CadDocument): string[] {
  const names: string[] = [];
  const visit = (list: readonly import('./types').CadEntity[] | undefined) => {
    for (const e of list ?? []) if (e.type === 'insert' && e.clipUnreadable) names.push(e.blockName);
  };
  visit(doc.entities);
  for (const l of doc.layouts ?? []) visit(l.paperEntities);
  for (const b of Object.values(doc.blocks)) visit(b?.entities);
  return names;
}

/** Unique names in first-seen order. */
export function uniqueNames(list: readonly string[]): string[] {
  return [...new Set(list)];
}

/**
 * The note shown on opening `file` when a block clip is not shown as the file has it, or could not be read: with the
 * count and the block names. Null when every clip is shown (also turned-off and inverted ones).
 */
export function blockClipOpenNote(note: BlockClipReadNote | undefined, file: string, lang: AppLanguage): string | null {
  if (!hasBlockClipReadNote(note)) return null;
  const say = (kind: 'planes' | 'unshown' | 'unreadable', list: readonly string[]) =>
    formatUi(tUi(`blockClip.open.${kind}.${list.length === 1 ? 'one' : 'many'}`, lang), { n: list.length, file, names: uniqueNames(list).join(', ') });
  return [
    ...(note.unreadable.length ? [say('unreadable', note.unreadable)] : []),
    ...(note.unshown.length ? [say('unshown', note.unshown)] : []),
    ...(note.planes.length ? [say('planes', note.planes)] : []),
  ].join(' ');
}
