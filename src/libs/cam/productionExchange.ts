/** Model-space production data in DESK2D XDATA. The file's handles and Desk2D ids can both change.
 * Keep a numbered set of the objects involved, including the stock and the sources. A partial set
 * cannot tell a missing hole, toolpath or sheet frame from an intentional omission. Never move geometry. */
import type { CadDocument, CadEntity, NestCopyTag } from '@core/types';
import { sampleSplineEntity } from '@core/entityOps';
import { jsonXdataChunks } from '@core/wireNetExchange';
import { analyzeCamContours, planKerfToolpaths, camContourSignature, camGeometrySignature, CAM_KERF_LAYER, getKerfPaths } from './camOps';

const TAG = 'PRODUCTION';
type Stock = CadEntity['cutListMeta'];
type Nest = Omit<NestCopyTag, 'sourceIds' | 'remnantIds'> & { sourceIds?: number[]; remnantIds?: number[] };
interface RecordData {
  i: number;
  nest?: Nest;
  stock?: Stock;
  stroke?: boolean;
  fit?: { points: [number, number][]; degree?: number };
  offset?: { width: number; path: string };
  kerf?: { sources: number[]; width: number; outer: boolean; fresh: boolean };
}
interface FileMark { v: 1; count: number; check: string; data: RecordData }

const index = (n: number) => Number.isSafeInteger(n) && n >= 0;
const positive = (n: number) => Number.isFinite(n) && n > 0;
const refs = (a: number[] | undefined, count: number) =>
  a === undefined || (Array.isArray(a) && a.every(i => index(i) && i < count));
const optionalText = (s?: string) => s === undefined || typeof s === 'string';
const optionalFlag = (b?: boolean) => b === undefined || typeof b === 'boolean';

function valid(d: RecordData, count: number): boolean {
  if (!d || typeof d !== 'object' || !index(d.i) || d.i >= count || !optionalFlag(d.stroke)) return false;
  const { nest: n, stock: m, kerf: k } = d;
  if (m !== undefined && (!m || typeof m !== 'object' || Array.isArray(m) ||
    !optionalText(m.partName) || !optionalText(m.material) ||
    (m.kerf !== undefined && !positive(m.kerf)) ||
    ![m.thickness, m.grainAngleDeg, m.quantity].every(v => v === undefined || Number.isFinite(v)))) return false;
  if (d.fit !== undefined && (!d.fit || !Array.isArray(d.fit.points) || d.fit.points.length < 3 ||
    !d.fit.points.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) ||
    (d.fit.degree !== undefined && !index(d.fit.degree)))) return false;
  if (d.offset !== undefined && (!d.offset || !positive(d.offset.width) || typeof d.offset.path !== 'string')) return false;
  if (k !== undefined && (!k || !refs(k.sources, count) || !k.sources?.length || !positive(k.width) ||
    typeof k.fresh !== 'boolean' || typeof k.outer !== 'boolean')) return false;
  if (n === undefined) return true;
  if (!n || typeof n.run !== 'string' || !n.run || !index(n.sheet!) || !optionalText(n.partName) ||
    !optionalFlag(n.customPartName) || !refs(n.sourceIds, count) || !refs(n.remnantIds, count) || !optionalFlag(n.mark)) return false;
  const b = n.sheetBox;
  if (b !== undefined && (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || !positive(b.w) || !positive(b.h))) return false;
  const l = n.left;
  if (l !== undefined && (!l || ![l.unplaced, l.lines, l.texts, l.other ?? 0].every(index) ||
    (l.byLayer !== undefined && (!Array.isArray(l.byLayer) ||
      !l.byLayer.every(r => r && typeof r.layer === 'string' && [r.texts, r.lines, r.other].every(index)))))) return false;
  return n.role === 'sheet' || (n.role === 'part' && index(n.place!) && !!b);
}

// Compare the actual cutting geometry, including intermediate vertices and arcs, not just its box.
// File writers round coordinates and convert angles. Clockwise arcs are written counterclockwise.
function geometry(e: CadEntity) {
  const xy = (p: { x: number; y: number }) => [p.x, p.y];
  const angle = (a: number) => [Math.cos(a), Math.sin(a)];
  switch (e.type) {
    case 'line': return [xy(e.p1), xy(e.p2)];
    case 'polyline': return [e.closed, e.vertices.map(p => [p.x, p.y, p.bulge || 0])];
    case 'circle': return [xy(e.center), e.radius];
    case 'arc': return [xy(e.center), e.radius, angle(e.clockwise ? e.endAngle : e.startAngle), angle(e.clockwise ? e.startAngle : e.endAngle)];
    case 'ellipse': return [xy(e.center), e.rx, e.ry, angle(e.rotation), angle(e.startAngle ?? 0), angle(e.endAngle ?? 0)];
    case 'spline': return [e.closed, e.points.map(xy), e.mode ?? 'fit', e.degree, e.knots, e.weights];
    case 'point': return xy(e.position);
    case 'text': case 'mtext': return [xy(e.position), e.height, angle(e.rotation)];
    default: return undefined;
  }
}

// A checksum for accidental edits in another application, covering the metadata and the units too.
function checksum(doc: CadDocument, entries: [CadEntity, RecordData][]): string {
  let a = 0x811c9dc5, b = 5381;
  for (const [e, data] of entries) {
    const coords = JSON.stringify(geometry(e), (_, v) => typeof v === 'number' ? Math.round(v * 1e7) : v);
    const s = JSON.stringify([doc.settings.units, e.type, e.layer.toUpperCase(), coords, data]);
    for (let i = 0; i < s.length; i++) {
      a = Math.imul(a ^ s.charCodeAt(i), 16777619);
      b = (Math.imul(b, 33) ^ s.charCodeAt(i));
    }
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

// Keep real paths in the native document, including when a package also writes F2D.
// Recheck the translated paths at write time: a later edit must not revive an old offset.
const sheetOffsets = Symbol('sheetOffsets');
type ExchangeDoc = CadDocument & { [sheetOffsets]?: Map<string, RecordData['offset'] | null> };
export function sheetDrawingForExchange(doc: CadDocument): ExchangeDoc {
  if (!doc.entities.some(e => e.camKerf?.sheetOffset)) return doc;
  const offsets = new Map<string, RecordData['offset'] | null>();
  const info = getKerfPaths(doc);
  const entities = doc.entities.filter(e => {
    const k = e.camKerf;
    if (!k?.sheetOffset) return true;
    const source = k.sourceIds?.[0] ?? k.sourceId;
    const path = info.get(k.sourceId);
    offsets.set(source, !offsets.has(source) && path?.fresh && path.kerfId === e.id
      ? { width: k.width, path: checksum(doc, [[e, { i: 0 }]]) } : null);
    return false;
  });
  return { ...doc, entities, [sheetOffsets]: offsets };
}

function restoreSheetOffsets(doc: CadDocument, entries: [CadEntity, RecordData][]) {
  const groups = new Map<number, Map<string, string>>();
  for (const [e, d] of entries) {
    if (!d.offset) continue;
    const group = groups.get(d.offset.width) ?? new Map<string, string>();
    group.set(e.id, d.offset.path);
    groups.set(d.offset.width, group);
  }
  const paths: CadEntity[] = [];
  const drawing = { ...doc };
  for (const [width, expected] of groups) {
    const { result } = planKerfToolpaths(drawing, [...expected.keys()], width);
    for (const path of result.createdEntities) {
      const k = path.camKerf;
      if (!k) return false;
      const source = (k.sourceIds ?? [k.sourceId]).find(id => expected.has(id));
      if (!source || checksum(doc, [[path, { i: 0 }]]) !== expected.get(source)) return false;
      expected.delete(source);
      k.sheetOffset = true;
      paths.push(path);
    }
    if (expected.size) return false;
  }
  for (const path of paths) doc.entities.push(path);
  return true;
}

function linkedContour(doc: CadDocument, ids: string[]) {
  const contour = analyzeCamContours(doc).contourByEntityId.get(ids[0]);
  const sources = new Set(ids);
  return contour && contour.sourceEntityIds.length === sources.size && contour.sourceEntityIds.every(s => sources.has(s))
    ? contour : undefined;
}

const marked = (e: CadEntity) => !!(e.nestCopy || e.camKerf || e.cutListMeta);
export function planProductionExchange(doc: ExchangeDoc, canTag: (e: CadEntity) => boolean) {
  const tags = new Map<string, string[]>();
  const lost = doc.layouts?.some(l => l.paperEntities?.some(marked)) || Object.values(doc.blocks).some(b => b.entities.some(marked));
  const offsets = doc[sheetOffsets];
  if (!offsets && !doc.entities.some(marked)) return { tags, lost };
  const needed = new Set<string>();
  for (const e of doc.entities) {
    if (marked(e)) needed.add(e.id);
    for (const id of e.nestCopy?.sourceIds ?? []) needed.add(id);
    for (const id of e.nestCopy?.remnantIds ?? []) needed.add(id);
    if (e.camKerf) for (const id of e.camKerf.sourceIds ?? [e.camKerf.sourceId]) needed.add(id);
  }
  const members = doc.entities.filter(e => needed.has(e.id));
  const ids = new Map(members.map((e, i) => [e.id, i]));
  const count = members.length;
  const fail = { tags: new Map<string, string[]>(), lost: true };
  if (ids.size !== count || (offsets && [...offsets.keys()].some(id => !ids.has(id)))) return fail;
  const entries: [CadEntity, RecordData][] = [];
  for (const e of members) {
    if (!canTag(e) || !geometry(e) || (e.camKerf && e.layer.toUpperCase() !== CAM_KERF_LAYER)) return fail;
    const data: RecordData = { i: entries.length };
    const offset = offsets?.get(e.id);
    if (offset === null) return fail;
    if (offset) data.offset = offset;
    if (e.type === 'spline' && e.closed && e.mode !== 'cv') {
      data.fit = { points: e.points.map(p => [p.x, p.y]), degree: e.degree };
    }
    if (e.cutListMeta) {
      const { partName, material, thickness, grainAngleDeg, quantity, kerf } = e.cutListMeta;
      data.stock = { partName, material, thickness, grainAngleDeg, quantity, kerf };
    }
    if (e.type === 'polyline' && e.engravingStroke) data.stroke = true;
    if (e.nestCopy) {
      const { run, role, place, sheet, sheetBox, mark, left, partName, sourceIds, remnantIds } = e.nestCopy;
      // Sheets-only files deliberately omit originals. Never leave a dangling reference to a drawing id.
      data.nest = { run, role, place, sheet, sheetBox, mark, left, partName, customPartName: e.nestCopy.customPartName,
        sourceIds: sourceIds?.filter(id => ids.has(id)).map(id => ids.get(id)!),
        remnantIds: remnantIds?.map(id => ids.get(id) ?? -1) };
    }
    if (e.camKerf) {
      const { sourceId, sourceIds, width, outer } = e.camKerf;
      const sources = sourceIds ?? [sourceId];
      if (!linkedContour(doc, sources)) return fail;
      const path = getKerfPaths(doc).get(sourceId);
      data.kerf = { sources: sources.map(id => ids.get(id) ?? -1), width, outer,
        fresh: path?.kerfId === e.id && path.fresh };
    }
    if (!valid(data, count)) return fail;
    entries.push([e, data]);
  }
  const check = checksum(doc, entries);
  for (const [e, data] of entries) {
    const chunks = jsonXdataChunks({ v: 1, count, check, data });
    if (!chunks) return fail;
    tags.set(e.id, [TAG, ...chunks]);
  }
  return { tags, lost };
}

// DXF rounds the fit points. The DWG writer emits a sampled polyline. Recover the exact
// source only if the visible curve still matches every point in the corresponding representation.
function fitSource(e: CadEntity, fit: NonNullable<RecordData['fit']>): CadEntity | undefined {
  if ((e.type !== 'polyline' && e.type !== 'spline') || !e.closed) return;
  const points = fit.points.map(([x, y]) => ({ x, y }));
  if (e.type === 'spline' && (e.mode === 'cv' || (e.degree ?? 3) !== (fit.degree ?? 3))) return;
  if (e.type === 'polyline' && e.vertices.some(p => p.bulge)) return;
  const actual = e.type === 'spline' ? e.points : e.vertices;
  const expected = e.type === 'spline' ? points : sampleSplineEntity({ points, closed: true }, 24);
  if (expected.length !== actual.length || !expected.every((p, i) =>
    Math.hypot(p.x - actual[i].x, p.y - actual[i].y) <= 1e-8)) return;
  if (e.type === 'spline') return { ...e, points, degree: fit.degree };
  const { vertices: _vertices, ...base } = e;
  return { ...base, type: 'spline', mode: 'fit', points, degree: fit.degree };
}

const pending = new WeakMap<CadEntity, string[]>();
export function noteProductionData(e: CadEntity, strings: string[]) {
  if (strings[0]?.toUpperCase() === TAG) pending.set(e, strings.slice(1));
}

const dropped = new WeakSet<CadDocument>();
export const productionDataDropped = (doc: CadDocument) => dropped.has(doc);

export function restoreProductionData(doc: CadDocument) {
  const members = doc.entities.filter(e => pending.has(e));
  if (!members.length) return;
  const reject = () => dropped.add(doc);
  const entries: [CadEntity, RecordData][] = [];
  const staged = new Map<CadEntity, CadEntity>();
  let check: string | undefined;
  try {
    for (const e of members) {
      const chunks = pending.get(e)!;
      pending.delete(e);
      if (chunks.length > 64) return reject();
      const m = JSON.parse(chunks.join('')) as FileMark;
      if (m?.v !== 1 || m.count !== members.length || !valid(m.data, m.count) || entries[m.data.i] ||
        typeof m.check !== 'string' || (check && check !== m.check) || !geometry(e) || e.importedZ) return reject();
      check = m.check;
      const copy = m.data.fit ? fitSource(e, m.data.fit) : { ...e };
      if (!copy) return reject();
      staged.set(e, copy);
      entries[m.data.i] = [copy, m.data];
    }
    if (checksum(doc, entries) !== check) return reject();
  } catch { return reject(); }

  // A layer change can break a contour even with intact geometry. Check all links on a
  // temporary drawing so late failures cannot leave parts of the rejected set in use.
  const drawing = { ...doc, entities: doc.entities.map(e => staged.get(e) ?? e) };
  const id = (i: number) => entries[i][0].id;
  for (const [e, d] of entries) {
    if (d.stock) e.cutListMeta = d.stock;
    if (d.stroke && e.type === 'polyline') e.engravingStroke = true;
    if (d.nest) {
      const { sourceIds, remnantIds, ...n } = d.nest;
      e.nestCopy = { ...n, sourceIds: sourceIds?.map(id), remnantIds: remnantIds?.map(id) };
      if (e.type === 'polyline' && n.role === 'part') e.nestedOutput = true;
    }
  }
  if (!restoreSheetOffsets(drawing, entries)) return reject();
  // Only re-sign paths known fresh BEFORE save, after checking the exact set of source pieces.
  const byId = new Map(drawing.entities.map(e => [e.id, e]));
  for (const [e, { kerf: k }] of entries) {
    if (!k) continue;
    const contour = linkedContour(drawing, k.sources.map(id));
    if (!contour || e.layer.toUpperCase() !== CAM_KERF_LAYER) return reject();
    e.camKerf = { sourceId: contour.id, ...(contour.sourceEntityIds.length > 1 && { sourceIds: contour.sourceEntityIds }),
      width: k.width, outer: k.outer, pathSig: camGeometrySignature(e),
      sourceSig: k.fresh ? camContourSignature(drawing, contour, byId) : '' };
  }
  doc.entities = drawing.entities;
}
