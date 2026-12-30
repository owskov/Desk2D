/**
 * Wire and pipe connections (FR-044 `wireNets`) in DXF and DWG.
 *
 * The connection is kept as `DESK2D` XDATA on the objects themselves, so nothing depends on handles or entity ids:
 * - the wire polyline carries `WIRE_NET` + JSON `{v,id,n,f,t,s?,g?,m?}` (net id, wire number, from pin, to pin, signal,
 *   gauge, 1 when the user set the number);
 * - the wire-number TEXT carries `WIRE_LABEL` + the net id;
 * - the symbols keep their pins in the block's own Desk2D data.
 *
 * On open, a connection is restored only when the wire still starts on exactly one `from` pin and ends on exactly one
 * `to` pin. When another program moved the symbol, the wire, or copied either of them, the connection is released:
 * the drawing keeps exactly the geometry in the file and nothing is ever pulled to a new place.
 */
import type { BlockDefinition, CadDocument, CadEntity, InsertEntity, PolylineEntity, TextEntity, WireNet, WireEndpoint, WireRailRef } from './types';
import { isRail, railIndex, railMarks, railPoint, validRailName, validRailRef } from './wireRails';
import { transformLocalBlockPoint } from './entityOps';

export const WIRE_NET_XDATA_TAG = 'WIRE_NET';
export const WIRE_LABEL_XDATA_TAG = 'WIRE_LABEL';

/** What a wire polyline carries in its XDATA. */
export interface WireNetXdata {
  id: string;
  wireNumber: string;
  fromPin: string;
  rail?: WireRailRef;
  toPin: string;
  signalName?: string;
  gauge?: string;
  /** Whether the user set the number (`m`: 1 or 0); missing in files from before. */
  numberSetByUser?: boolean;
  /** The wire's vertices when it was saved: a wire another program has redrawn is not Desk2D's route any more. */
  route?: { x: number; y: number }[];
}

/**
 * ASCII-only JSON split into XDATA strings of at most 255 characters: non-ASCII as `\uXXXX`, so every code page reads
 * it, and spaces too, so a reader that trims its strings cannot change a split value.
 */
export function jsonXdataChunks(value: unknown, maxLength = 15000): string[] | null {
  const json = JSON.stringify(value).replace(/[ \u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
  // AutoCAD caps XDATA at 16 KB per object: leave the data out rather than write a file it rejects.
  if (json.length > maxLength) return null;
  const chunks: string[] = [];
  for (let i = 0; i < json.length; i += 255) chunks.push(json.slice(i, i + 255));
  return chunks;
}

/**
 * The connection pins of a block as `DESK2D` XDATA strings: JSON `{v:1,connectionPins}`, the same block data the DWG
 * writer stores (and AutoCAD carries between DWG and DXF). Null when the block has no pins or they are too large.
 */
export function blockPinsXdataStrings(block: Pick<BlockDefinition, 'connectionPins' | 'units'>): string[] | null {
  // The block's own unit rides along (indsaet-tommer-rest-01): a standard part stays in mm after a save and open.
  if (!block.connectionPins?.length && !block.units) return null;
  return jsonXdataChunks({
    v: 1,
    ...(block.connectionPins?.length ? { connectionPins: block.connectionPins } : {}),
    ...(block.units ? { units: block.units } : {}),
  });
}

const BLOCK_UNITS = new Set(['mm', 'cm', 'm', 'in', 'ft']);

/** The block's own unit in Desk2D block data (`{v:1,units}`, from a DXF or DWG), or undefined. */
export function parseBlockUnitsXdata(strings: readonly string[]): BlockDefinition['units'] {
  try {
    const meta = JSON.parse(strings.join('')) as { v?: unknown; units?: unknown };
    return meta?.v === 1 && typeof meta.units === 'string' && BLOCK_UNITS.has(meta.units) ? (meta.units as BlockDefinition['units']) : undefined;
  } catch {
    return undefined;
  }
}

/** The pins in Desk2D block data (`{v:1,connectionPins}`, from a DXF or DWG), or undefined. */
export function parseBlockPinsXdata(strings: readonly string[]): BlockDefinition['connectionPins'] | undefined {
  try {
    const meta = JSON.parse(strings.join('')) as { v?: unknown; connectionPins?: unknown };
    return meta?.v === 1 && Array.isArray(meta.connectionPins) && meta.connectionPins.length
      ? meta.connectionPins as BlockDefinition['connectionPins'] : undefined;
  } catch {
    return undefined;
  }
}

/** The XDATA strings (after the `WIRE_NET` tag) of one connection, with the wire's vertices as written. */
export function wireNetXdataStrings(net: WireNet, vertices: readonly { x: number; y: number }[]): string[] {
  const data: Record<string, unknown> = { v: 1, id: net.id, n: net.wireNumber, f: net.from.pinId, t: net.to.pinId };
  if (net.from.kind === 'rail') {
    data.v = 2;
    data.f = net.from;
  }
  if (net.signalName) data.s = net.signalName;
  if (net.gauge) data.g = net.gauge;
  if (net.numberSetByUser !== undefined) data.m = net.numberSetByUser ? 1 : 0;
  data.r = vertices.map((p) => [p.x, p.y]);
  return jsonXdataChunks(data) ?? [];
}

const text = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** Reads the strings after a `WIRE_NET` tag. Null for anything malformed or from a newer format. */
export function parseWireNetXdata(strings: readonly string[]): WireNetXdata | null {
  try {
    const data = JSON.parse(strings.join('')) as Record<string, unknown>;
    const id = text(data?.id), wireNumber = text(data?.n), fromPin = text(data?.f), toPin = text(data?.t);
    const rail = data?.f as Record<string, unknown>;
    if (!id || wireNumber === undefined || !toPin) return null;
    const out: WireNetXdata = { id, wireNumber, fromPin: fromPin ?? '', toPin };
    if (data.v === 2 && rail && validRailRef(rail)) out.rail = { kind: 'rail', railKey: rail.railKey, t: rail.t };
    else if (data.v !== 1 || !fromPin) return null;
    const signalName = text(data.s), gauge = text(data.g);
    if (signalName) out.signalName = signalName;
    if (gauge) out.gauge = gauge;
    if (data.m === 1 || data.m === 0) out.numberSetByUser = data.m === 1;
    if (!Array.isArray(data.r) || data.r.length < 2) return null;
    const route = (data.r as unknown[]).map((p) => (Array.isArray(p) ? { x: Number(p[0]), y: Number(p[1]) } : null));
    if (route.some((p) => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
    out.route = route as { x: number; y: number }[];
    return out;
  } catch {
    return null;
  }
}

/** Wire polylines and wire-number texts of a drawing, by their Desk2D role. Empty when the drawing has no connections. */
const rolesCache = new WeakMap<readonly WireNet[], { wires: Map<string, WireNet>; labels: Map<string, WireNet> }>();
const NO_ROLES = { wires: new Map<string, WireNet>(), labels: new Map<string, WireNet>() };

export function wireNetRoles(doc: Pick<CadDocument, 'wireNets'>): { wires: ReadonlyMap<string, WireNet>; labels: ReadonlyMap<string, WireNet> } {
  if (!doc.wireNets?.length) return NO_ROLES;
  const cached = rolesCache.get(doc.wireNets);
  if (cached) return cached;
  const wires = new Map<string, WireNet>();
  const labels = new Map<string, WireNet>();
  for (const net of doc.wireNets ?? []) {
    if (!wires.has(net.entityId)) wires.set(net.entityId, net);
    if (net.labelEntityId && !labels.has(net.labelEntityId)) labels.set(net.labelEntityId, net);
  }
  const roles = { wires, labels };
  rolesCache.set(doc.wireNets, roles);
  return roles;
}

function validPins(block: BlockDefinition | undefined) {
  return (block?.connectionPins ?? []).filter((p) => Boolean(p && typeof p === 'object' && typeof p.id === 'string' && p.position &&
    Number.isFinite(p.position.x) && Number.isFinite(p.position.y)));
}

/** A pin in the drawing. `name` is '' for the base point of a block without pins (it connects under any name). */
interface PinAt { insertId: string; name: string; x: number; y: number }

const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  // DXF keeps 9 decimals; a deliberate move in another program is far larger than this.
  const tol = Math.max(1e-4, 1e-8 * Math.max(Math.abs(a.x), Math.abs(a.y)));
  return Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;
};

/** Grid cells of one drawing unit: a wire end is looked up in its own cell and the eight around it. */
const cellKey = (cx: number, cy: number) => cx + ',' + cy;

/**
 * Every pin of every symbol in model space, in a grid. A block without pins connects at its base point under any
 * name, as WIRECONNECT does (`resolvePinOnInsert`).
 */
function pinIndex(doc: CadDocument, inserts: readonly InsertEntity[]) {
  const grid = new Map<string, PinAt[]>();
  const add = (pin: PinAt) => {
    const key = cellKey(Math.floor(pin.x), Math.floor(pin.y));
    const cell = grid.get(key);
    if (cell) cell.push(pin);
    else grid.set(key, [pin]);
  };
  for (const ins of inserts) {
    const block = Object.prototype.hasOwnProperty.call(doc.blocks, ins.blockName) ? doc.blocks[ins.blockName] : undefined;
    if (!block) continue;
    const pins = validPins(block);
    if (pins.length === 0) {
      const p = transformLocalBlockPoint(block.basePoint, block, ins, doc);
      add({ insertId: ins.id, name: '', x: p.x, y: p.y });
      continue;
    }
    for (const pin of pins) {
      const p = transformLocalBlockPoint(pin.position, block, ins, doc);
      for (const name of new Set([pin.id, pin.name])) {
        if (typeof name === 'string' && name) add({ insertId: ins.id, name, x: p.x, y: p.y });
      }
    }
  }
  return grid;
}

/**
 * True when the wire is still the route Desk2D saved, read either way and possibly moved as a whole (a symbol moved
 * together with its wires in another program). Any other edit of the wire makes it the user's own drawing.
 */
function sameRoute(vertices: readonly { x: number; y: number }[], route: readonly { x: number; y: number }[]) {
  if (vertices.length !== route.length) return false;
  const along = (r: readonly { x: number; y: number }[]) => {
    const dx = vertices[0].x - r[0].x, dy = vertices[0].y - r[0].y;
    return r.every((p, i) => near(vertices[i], { x: p.x + dx, y: p.y + dy }));
  };
  return along(route) || along([...route].reverse());
}

/** The one symbol with a pin named `pinId` at `at`, or null when there is none or more than one (stacked copies). */
function onePinAt(grid: ReturnType<typeof pinIndex>, pinId: string, at: { x: number; y: number }) {
  const inserts = new Set<string>();
  const cx = Math.floor(at.x), cy = Math.floor(at.y);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (const p of grid.get(cellKey(cx + dx, cy + dy)) ?? []) {
        if ((p.name === pinId || p.name === '') && near(p, at)) inserts.add(p.insertId);
      }
    }
  }
  return inserts.size === 1 ? { insertId: [...inserts][0], pinId } : null;
}

interface Candidate { wire: PolylineEntity; meta: WireNetXdata }

/** The connections that still match the drawing, in file order. Each pin pair and net id is used once. */
function matchConnections(doc: CadDocument, candidates: readonly Candidate[], labels: ReadonlyMap<string, TextEntity[]>) {
  const inserts = doc.entities.filter((e): e is InsertEntity => e.type === 'insert');
  const index = pinIndex(doc, inserts);
  const { rails } = railIndex(doc);
  const usedIds = new Set<string>();
  const usedPairs = new Set<string>();
  const nets: WireNet[] = [];
  const kept = new Set<Candidate>();
  for (const c of candidates) {
    const { wire, meta } = c;
    const v = wire.vertices;
    if (wire.type !== 'polyline' || wire.closed || v.length < 2 || usedIds.has(meta.id)) continue;
    if (meta.route && !sameRoute(v, meta.route)) continue;
    const first = v[0], last = v[v.length - 1];
    const rail = meta.rail && rails.get(meta.rail.railKey);
    const fromAt = (p: typeof first): WireEndpoint | null => meta.rail
      ? rail && near(railPoint(rail, meta.rail.t), p) ? meta.rail : null
      : onePinAt(index, meta.fromPin, p);
    let from = fromAt(first);
    let to = onePinAt(index, meta.toPin, last);
    if (!from || !to) {
      from = fromAt(last);
      to = onePinAt(index, meta.toPin, first);
    }
    if (!from || !to || (from.insertId === to.insertId && from.pinId === to.pinId)) continue;
    const pair = [from.kind === 'rail' ? 'rail:' + from.railKey : `${from.insertId}|${from.pinId}`,
      `${to.insertId}|${to.pinId}`].sort().join('>');
    if (usedPairs.has(pair)) continue;
    usedIds.add(meta.id);
    usedPairs.add(pair);
    kept.add(c);
    const label = labels.get(meta.id);
    const labelText = label?.length === 1 ? label[0] : undefined;
    // The number on the drawing is what the user sees and edits, also in another program.
    const shown = labelText?.text.trim();
    // A number changed on the drawing (also in another program) is the user's own, as in Desk2D.
    const numberSetByUser = shown && shown !== meta.wireNumber ? true : meta.numberSetByUser;
    nets.push({
      id: meta.id,
      wireNumber: shown || meta.wireNumber,
      ...(numberSetByUser !== undefined ? { numberSetByUser } : {}),
      entityId: wire.id,
      from,
      to,
      ...(meta.signalName ? { signalName: meta.signalName } : {}),
      ...(meta.gauge ? { gauge: meta.gauge } : {}),
      ...(labelText ? { labelEntityId: labelText.id } : {}),
    });
  }
  return { nets, kept };
}

const markData = new WeakMap<CadEntity, string>();
const railData = new WeakMap<CadEntity, { key: string; name: string }>();

/** Standard LINE, TEXT and solid HATCH remain visible in readers without Desk2D support. */
export function railXdata(e: CadEntity): string[] | undefined {
  if (isRail(e)) return ['WIRE_RAIL', ...jsonXdataChunks({ v: 1, ...e.rail })!];
  if ('railMark' in e && typeof e.railMark === 'string') return ['RAIL_MARK', ...jsonXdataChunks(e.railMark)!];
}

export function noteRailData(e: CadEntity, strings: readonly string[]) {
  const tag = strings[0];
  if (tag !== 'WIRE_RAIL' && tag !== 'RAIL_MARK') return;
  try {
    const data = JSON.parse(strings.slice(1).join(''));
    if (tag === 'WIRE_RAIL' && e.type === 'line' && data?.v === 1 && validRailName(data.key) && validRailName(data.name)) {
      railData.set(e, { key: data.key, name: data.name });
    }
    if (tag === 'RAIL_MARK' && typeof data === 'string') markData.set(e, data);
  } catch { /* Leave unrecognised data as ordinary geometry. */ }
}

function restoreRails(doc: CadDocument) {
  for (const e of doc.entities) {
    const data = railData.get(e);
    if (data && e.type === 'line') e.rail = data;
  }
  const { invalid } = railIndex(doc);
  if (invalid.size) for (const e of doc.entities) {
    if (isRail(e) && invalid.has(e.rail.key)) delete (e as import('./types').LineEntity).rail;
  }
  return invalid.size;
}

/** Discard only the visual copies we can regenerate. Unmatched marks stay as file geometry. */
function removeDerivedMarks(doc: CadDocument) {
  const expected = new Map(railMarks(doc).map(m => [m.railMark, m]));
  if (!expected.size) return;
  doc.entities = doc.entities.filter(e => {
    const key = markData.get(e);
    const m = key && expected.get(key);
    if (!m) return true;
    if (e.type === 'text' && m.type === 'text') return e.text !== m.text || !near(e.position, m.position);
    if (e.type === 'hatch' && m.type === 'hatch') {
      const loop = e.loops[0];
      return !loop || loop.length < 3 || loop.some(p => !m.loops[0].some(q => near(p, q)));
    }
    return true;
  });
}

/** Released connections per opened drawing, for the message after opening. */
const releasedOnOpen = new WeakMap<CadDocument, number>();

/** How many connections in the opened file no longer matched the drawing and were released (0 when none). */
export function releasedWireConnections(doc: CadDocument): number {
  return releasedOnOpen.get(doc) ?? 0;
}

/**
 * After a DXF or DWG is read: restores the connections whose wires still end on their pins and releases the rest.
 * `wireMeta` / `labelMeta` are the XDATA the reader found on model-space objects. Changes `doc` in place.
 */
export function restoreWireNets(
  doc: CadDocument,
  wireMeta: ReadonlyMap<CadEntity, WireNetXdata>,
  labelMeta: ReadonlyMap<CadEntity, string>,
): { restored: number; released: number } {
  const invalidRails = restoreRails(doc);
  if (wireMeta.size === 0 && !invalidRails && !doc.entities.some(isRail)) return { restored: 0, released: 0 };
  const candidates: Candidate[] = [];
  const labels = new Map<string, TextEntity[]>();
  for (const e of doc.entities) {
    const meta = wireMeta.get(e);
    if (meta && e.type === 'polyline') candidates.push({ wire: e, meta });
    const netId = labelMeta.get(e);
    if (netId && e.type === 'text') labels.set(netId, [...(labels.get(netId) ?? []), e]);
  }
  const { nets } = matchConnections(doc, candidates, labels);
  const released = Math.max(invalidRails, wireMeta.size - nets.length);
  if (nets.length) doc.wireNets = [...(doc.wireNets ?? []), ...nets];
  removeDerivedMarks(doc);
  if (released > 0) releasedOnOpen.set(doc, released);
  return { restored: nets.length, released };
}

/**
 * Connections a DXF or DWG save cannot bring back: the wire no longer starts and ends on its pins, the pin is not
 * unique there (stacked copies), or the symbol is written as loose geometry (`lowered`). The same test as on open.
 */
export function wireConnectionsLostOnSave(doc: CadDocument, lowered: (ins: InsertEntity) => boolean = () => false): number {
  const nets = doc.wireNets ?? [];
  if (nets.length === 0) return 0;
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const candidates: Candidate[] = [];
  const labels = new Map<string, TextEntity[]>();
  for (const net of nets) {
    const wire = byId.get(net.entityId);
    if (wire?.type !== 'polyline') continue;
    candidates.push({ wire, meta: { id: net.id, wireNumber: net.wireNumber, fromPin: net.from.pinId ?? '', rail: net.from.kind === 'rail' ? net.from : undefined, toPin: net.to.pinId } });
  }
  const { nets: kept } = matchConnections(doc, candidates, labels);
  const byNet = new Map(nets.map((n) => [n.id, n]));
  let safe = 0;
  for (const k of kept) {
    const net = byNet.get(k.id);
    const same = (a: WireEndpoint, b: WireEndpoint) => a.kind === 'rail'
      ? b.kind === 'rail' && a.railKey === b.railKey && a.t === b.t
      : a.insertId === b.insertId && a.pinId === b.pinId;
    if (!net || !((same(net.from, k.from) && same(net.to, k.to)) || (same(net.from, k.to) && same(net.to, k.from)))) continue;
    const b = byId.get(net.to.insertId);
    if (b?.type !== 'insert' || lowered(b)) continue;
    if (net.from.kind !== 'rail') {
      const a = byId.get(net.from.insertId);
      if (a?.type !== 'insert' || lowered(a)) continue;
    }
    safe++;
  }
  return nets.length - safe;
}
