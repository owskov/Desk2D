import { AgentSessionManager } from '../agent/sessionManager';
import { describe, expect, it } from 'vitest';
import {
  type CadDocument,
  createBlankDocument,
  entityBBox,
  getAllBuiltInSymbols,
  type InsertEntity,
  makeBaseProps,
  mirrorEntity,
  type PolylineEntity,
  resolveInsertEntities,
  rotateEntity,
} from '@core/index';
import type { BBox, Point2D } from '@geom/index';
import {
  buildOrthogonalRoute,
  wireRoute,
  connectBlockPinsWithWire,
  generateElectricalCrossRefReport,
  rerouteConnectedWires,
  resolveBlockPinWorldPosition,
} from '@niche/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { createPlaceBlockCommandState, handleCommandPoint } from '../../engine/commandRunner';

const sym = (id: string) => {
  const s = getAllBuiltInSymbols().find((x) => x.id === id);
  if (!s) throw new Error(`missing symbol ${id}`);
  return s;
};

/** Stamp with the same PLACEBLOCK path the symbol library uses (TAG and terminal fields as for the user). */
function stamp(doc: CadDocument, id: string, x: number, y: number): CadDocument {
  const block = sym(id).block;
  const st = createPlaceBlockCommandState(block.name, 1, 1, 0, doc.blocks[block.name] ? undefined : block);
  return handleCommandPoint(st, { x, y }, doc, 2).docPatch!(doc);
}

const inserts = (doc: CadDocument) => doc.entities.filter((e): e is InsertEntity => e.type === 'insert');

interface Circuit {
  doc: CadDocument;
  s1: string; s2: string; coil: string; hold: string; lampContact: string; lamp: string;
}

/** S1 and S2 in series to the coil K1, hold contact K1 13-14 across S2, lamp contact K1 23-24 and lamp H1. */
function controlCircuit(layout: 'compact' | 'series' | 'wide' = 'compact'): Circuit {
  let doc = createBlankDocument('Styrestrøm', 'mm');
  const positions = layout === 'series'
    ? [[100, 100], [160, 100], [220, 100], [130, 60], [100, 20], [160, 20]]
    : layout === 'wide'
      ? [[-150.214, 59.879], [-80.011, 59.879], [0, 59.879], [-80.011, 19.616], [-80.011, -39.747], [0, -39.747]]
      : [[0, 0], [50, 0], [120, 0], [50, -30], [50, -60], [120, -60]];
  const symbols = ['ELEC-PUSHBUTTON', 'ELEC-PUSHBUTTON', 'ELEC-RELAY-COIL', 'ELEC-CONTACT-NO', 'ELEC-CONTACT-NO', 'ELEC-LAMP-PILOT'];
  positions.forEach(([x, y], i) => { doc = stamp(doc, symbols[i], x, y); });
  const [s1, s2, coil, hold, lampContact, lamp] = inserts(doc).map((e) => e.id);
  const wire = (a: string, pa: string, b: string, pb: string) => {
    const from = { insertId: a, pinId: pa }, to = { insertId: b, pinId: pb };
    const preview = wireRoute(doc, from, to);
    const res = connectBlockPinsWithWire(doc, from, to);
    expect(routes(res.doc).at(-1)?.pts).toEqual(preview);
    expect(res.wireNet, `${pa} → ${pb}`).not.toBeNull();
    doc = res.doc;
  };
  wire(s1, '2', s2, '1');
  if (layout === 'series') {
    wire(s2, '2', coil, 'A1');
    wire(s1, '2', hold, '13');
    wire(s2, '2', hold, '14');
    wire(s1, '1', lampContact, '13');
    wire(lampContact, '14', lamp, 'X1');
    wire(coil, 'A2', lamp, 'X2');
    return { doc, s1, s2, coil, hold, lampContact, lamp };
  }
  wire(s2, '1', hold, '13');
  wire(s2, '2', coil, 'A1');
  wire(hold, '14', coil, 'A1');
  wire(coil, 'A2', lamp, 'X2');
  wire(lampContact, '14', lamp, 'X1');
  wire(s1, '1', lampContact, '13');
  return { doc, s1, s2, coil, hold, lampContact, lamp };
}

const EPS = 1e-6;
/** Wires closer than this (mm) and side by side read as one line or a short. */
const MIN_SPACING = 4;

type Seg = { a: Point2D; b: Point2D };
/** The straight runs of a route (points on a straight line in between, like the end of a stub, are merged). */
const segmentsOf = (pts: readonly Point2D[]): Seg[] => {
  const out: Seg[] = [];
  for (let i = 1; i < pts.length; i++) {
    const s = { a: pts[i - 1], b: pts[i] };
    const last = out.at(-1);
    if (last && horizontal(last) === horizontal(s) && (horizontal(s) ? Math.abs(last.a.y - s.a.y) < EPS : Math.abs(last.a.x - s.a.x) < EPS)) last.b = s.b;
    else out.push(s);
  }
  return out;
};
const horizontal = (s: Seg) => Math.abs(s.a.y - s.b.y) < EPS;
const same = (p: Point2D, q: Point2D) => Math.abs(p.x - q.x) < 1e-6 && Math.abs(p.y - q.y) < 1e-6;

/** The drawn part of each symbol (legs included, designation and terminal texts left out). */
function symbolBodies(doc: CadDocument): { tag: string; box: BBox }[] {
  return inserts(doc).map((ins) => {
    const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const part of resolveInsertEntities(ins, doc)) {
      if (part.type === 'text' || part.type === 'mtext') continue;
      const r = entityBBox(part, doc);
      box.minX = Math.min(box.minX, r.minX); box.minY = Math.min(box.minY, r.minY);
      box.maxX = Math.max(box.maxX, r.maxX); box.maxY = Math.max(box.maxY, r.maxY);
    }
    return { tag: `${ins.attributes?.TAG ?? ins.blockName}@${ins.position.x},${ins.position.y}`, box };
  });
}

/** A piece of wire inside a symbol's outline or along one of its edges (its legs), not just touching it at a pin. */
function runsThrough(s: Seg, r: BBox): boolean {
  const left = Math.min(s.a.x, s.b.x), right = Math.max(s.a.x, s.b.x);
  const low = Math.min(s.a.y, s.b.y), high = Math.max(s.a.y, s.b.y);
  if (horizontal(s)) return low >= r.minY - EPS && low <= r.maxY + EPS && Math.min(right, r.maxX) - Math.max(left, r.minX) > 1e-3;
  return left >= r.minX - EPS && left <= r.maxX + EPS && Math.min(high, r.maxY) - Math.max(low, r.minY) > 1e-3;
}

function routes(doc: CadDocument) {
  return (doc.wireNets ?? []).map((net) => {
    const w = doc.entities.find((e): e is PolylineEntity => e.id === net.entityId && e.type === 'polyline')!;
    return { net, pts: w.vertices.map((v) => ({ x: v.x, y: v.y })) };
  });
}

function pinPoint(doc: CadDocument, ref: { insertId: string; pinId: string }) {
  return resolveBlockPinWorldPosition(doc, ref)!;
}

function allPins(doc: CadDocument): Point2D[] {
  return inserts(doc).flatMap((ins) => (doc.blocks[ins.blockName]?.connectionPins ?? []).map((p) => pinPoint(doc, { insertId: ins.id, pinId: p.id }).point));
}

/** Geometry and connectivity checks, as a list of readable problems (empty = fine). */
function problems(doc: CadDocument): string[] {
  const out: string[] = [];
  const all = routes(doc);
  for (const d of detours(doc)) {
    if (d.len > d.direct + 60) out.push(d.wire + ': excess detour');
  }
  const pins = allPins(doc);
  const bodies = symbolBodies(doc);
  for (const { net, pts } of all) {
    // Connection: the wire starts and ends exactly on the pins and leaves each pin outwards, in the leg's direction.
    for (const [end, ref, next] of [[pts[0], net.from, pts[1]], [pts.at(-1)!, net.to, pts.at(-2)!]] as const) {
      if (ref.kind === 'rail') throw new Error('Expected a pin');
      const pin = pinPoint(doc, ref);
      if (!same(end, pin.point)) out.push(`${net.wireNumber}: ends at ${end.x},${end.y}, pin ${ref.pinId} is at ${pin.point.x},${pin.point.y}`);
      const dx = next.x - end.x, dy = next.y - end.y;
      const outward = pin.direction === 'left' ? dx < -EPS : pin.direction === 'right' ? dx > EPS : pin.direction === 'up' ? dy > EPS : dy < -EPS;
      if (!outward) out.push(`${net.wireNumber}: leaves pin ${ref.pinId} into the symbol (${pin.direction})`);
    }
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1], p = pts[i], next = pts[i + 1];
      if (Math.abs(prev.x - p.x) > EPS && Math.abs(prev.y - p.y) > EPS) out.push('diagonal');
      if (next && (p.x - prev.x) * (next.x - p.x) + (p.y - prev.y) * (next.y - p.y) < -EPS) out.push('backtracking');
    }
    for (const s of segmentsOf(pts)) {
      for (const { tag, box } of bodies) if (runsThrough(s, box)) out.push(`${net.wireNumber}: runs through ${tag} (${s.a.x},${s.a.y} → ${s.b.x},${s.b.y})`);
      // A wire over another pin would look connected to it.
      for (const p of pins) {
        if (same(p, pts[0]) || same(p, pts.at(-1)!)) continue;
        const onIt = horizontal(s)
          ? Math.abs(p.y - s.a.y) < EPS && p.x >= Math.min(s.a.x, s.b.x) - EPS && p.x <= Math.max(s.a.x, s.b.x) + EPS
          : Math.abs(p.x - s.a.x) < EPS && p.y >= Math.min(s.a.y, s.b.y) - EPS && p.y <= Math.max(s.a.y, s.b.y) + EPS;
        if (onIt) out.push(`${net.wireNumber}: runs over the pin at ${p.x},${p.y}`);
      }
    }
  }
  // Distance: two wires never run side by side closer than MIN_SPACING. Wires from the same pin may share the lead at that pin.
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const A = all[i], B = all[j];
      const ends = (n: typeof A) => [n.pts[0], n.pts.at(-1)!];
      const shared = ends(A).filter((p) => ends(B).some((q) => same(p, q)));
      for (const sa of segmentsOf(A.pts)) {
        for (const sb of segmentsOf(B.pts)) {
          if (horizontal(sa) !== horizontal(sb)) continue;
          if (shared.some((p) => (same(sa.a, p) || same(sa.b, p)) && (same(sb.a, p) || same(sb.b, p)))) continue;
          const h = horizontal(sa);
          const gap = h ? Math.abs(sa.a.y - sb.a.y) : Math.abs(sa.a.x - sb.a.x);
          const k = h ? 'x' : 'y';
          const overlap = Math.min(Math.max(sa.a[k], sa.b[k]), Math.max(sb.a[k], sb.b[k])) - Math.max(Math.min(sa.a[k], sa.b[k]), Math.min(sb.a[k], sb.b[k]));
          if (gap < MIN_SPACING - EPS && overlap > 1e-3) out.push(`${A.net.wireNumber} and ${B.net.wireNumber}: ${gap.toFixed(2)} mm apart over ${overlap.toFixed(1)} mm`);
        }
      }
    }
  }
  return out;
}

/** Route length compared with the shortest rectilinear distance between the pins. */
function detours(doc: CadDocument) {
  return routes(doc).map(({ net, pts }) => {
    const len = segmentsOf(pts).reduce((sum, s) => sum + Math.abs(s.a.x - s.b.x) + Math.abs(s.a.y - s.b.y), 0);
    const a = pts[0], b = pts.at(-1)!;
    return { wire: net.wireNumber, len, direct: Math.abs(a.x - b.x) + Math.abs(a.y - b.y) };
  });
}

function moveInsert(doc: CadDocument, id: string, f: (i: InsertEntity) => InsertEntity): CadDocument {
  const moved = { ...doc, entities: doc.entities.map((e) => (e.id === id && e.type === 'insert' ? f(e) : e)) };
  const result = rerouteConnectedWires(moved, new Set([id]));
  expect(result.blocked).toBeFalsy();
  return result.doc;
}

describe('Automatic routing: wires keep their distance and never run through a symbol', () => {
  it('wiring the control circuit: every wire on its pins, outside every symbol and clear of the others', () => {
    const { doc } = controlCircuit();
    expect(problems(doc)).toEqual([]);
  });

  it('the wire from S1:1 does not run along the legs of S1 over to S1:2', () => {
    const { doc, s1 } = controlCircuit();
    const s1Box = symbolBodies(doc)[inserts(doc).findIndex((e) => e.id === s1)].box;
    const w7 = routes(doc).find((r) => r.net.from.kind !== 'rail' && r.net.from.insertId === s1 && r.net.from.pinId === '1')!;
    expect(segmentsOf(w7.pts).filter((s) => runsThrough(s, s1Box))).toEqual([]);
  });

  it('after turning the coil 90° and moving it, wires 2 and 7 are not drawn on top of each other', () => {
    const c = controlCircuit('series');
    expect(problems(c.doc)).toEqual([]);
    let doc = moveInsert(c.doc, c.coil, (i) => rotateEntity(i, i.position, Math.PI / 2));
    expect(problems(doc)).toEqual([]);
    doc = moveInsert(doc, c.coil, (i) => ({ ...i, position: { x: i.position.x + 40, y: i.position.y - 30 } }));
    expect(problems(doc)).toEqual([]);
    const row = generateElectricalCrossRefReport(doc).wires.find(w => w.wireNumber === 'W007')!;
    const highlighted = doc.wireNets!.find(n => n.id === row.netId)!;
    expect(highlighted.entityId).toBe(c.doc.wireNets![6].entityId);
    expect(highlighted.from).toMatchObject({ insertId: c.coil, pinId: 'A2' });
    expect(highlighted.to).toMatchObject({ insertId: c.lamp, pinId: 'X2' });
  });

  it.each(['compact', 'wide'] as const)('after mirroring the coil, no wire runs through the coil or the lamp (%s)', layout => {
    const c = controlCircuit(layout);
    expect(problems(c.doc)).toEqual([]);
    const doc = moveInsert(c.doc, c.coil, (i) => mirrorEntity(i, i.position, { x: i.position.x, y: i.position.y + 10 }));
    // the coil really is mirrored: A1 is now on the right
    expect(pinPoint(doc, { insertId: c.coil, pinId: 'A1' }).point.x).toBeGreaterThan(layout === 'wide' ? 0 : 120);
    expect(problems(doc)).toEqual([]);
    // the lamp too
    const lampDoc = moveInsert(doc, c.lamp, (i) => mirrorEntity(i, i.position, { x: i.position.x, y: i.position.y + 10 }));
    expect(problems(lampDoc)).toEqual([]);
  });

  it('detours around a third symbol between two facing pins', () => {
    let doc = createBlankDocument('Obstacle', 'mm');
    for (const x of [0, 120, 60]) doc = stamp(doc, 'ELEC-LAMP-PILOT', x, 0);
    const [a, b] = inserts(doc);
    const result = connectBlockPinsWithWire(doc, { insertId: a.id, pinId: 'X2' }, { insertId: b.id, pinId: 'X1' });
    expect(result.wireNet).not.toBeNull();
    expect(problems(result.doc)).toEqual([]);
    const [route] = detours(result.doc);
    expect(route.len).toBeGreaterThan(route.direct);
  });

  it('does not draw a wire through a symbol covering the source pin', () => {
    let doc = createBlankDocument('Blocked pin', 'mm');
    for (const x of [0, 100, 18]) doc = stamp(doc, 'ELEC-LAMP-PILOT', x, 0);
    const [a, b] = inserts(doc);
    const from = { insertId: a.id, pinId: 'X2' };
    const to = { insertId: b.id, pinId: 'X1' };
    expect(wireRoute(doc, from, to)).toEqual([]);
    expect(connectBlockPinsWithWire(doc, from, to)).toMatchObject({ doc, wireNet: null });
  });

  it('undo restores the exact vertices, labels and connections before mirroring', () => {
    const { doc, coil } = controlCircuit();
    const session = new AgentSessionManager(doc);
    const before = structuredClone(doc);
    const mirrored = moveInsert(doc, coil, (i) => mirrorEntity(i, i.position, { x: i.position.x, y: 10 }));
    session.setSessionDocument(undefined, mirrored, { recordUndo: true });
    expect(routes(session.getDocument())).not.toEqual(routes(doc));
    const undone = session.undo();
    expect(undone.applied).toBe(1);
    expect(undone.doc.entities).toEqual(doc.entities);
    expect(undone.doc.wireNets).toEqual(doc.wireNets);
    expect(doc).toEqual(before);
  });

  it('the wire list, numbers and connections are unchanged by the new routes, also after save and reopen', () => {
    const c = controlCircuit();
    const connections = (d: CadDocument) => generateElectricalCrossRefReport(d).wires.map((w) => [w.wireNumber, w.fromComponent, w.fromPin, w.toComponent, w.toPin]);
    const before = connections(c.doc);
    expect(before).toHaveLength(7);
    const mirrored = moveInsert(c.doc, c.coil, (i) => mirrorEntity(i, i.position, { x: i.position.x, y: i.position.y + 10 }));
    expect(connections(mirrored)).toEqual(before);
    for (const back of [deserializeProject(serializeProject(mirrored)), parseDxf(writeDxf(mirrored))]) {
      expect(connections(back)).toEqual(before);
    }
    // .f2d keeps the exact routes
    const reopened = deserializeProject(serializeProject(mirrored));
    expect(routes(reopened).map((r) => r.pts)).toEqual(routes(mirrored).map((r) => r.pts));
    expect(problems(reopened)).toEqual([]);
  });

  it('old drawings: wires drawn by the earlier route stay exactly where they are on opening and on edits that move no symbol', () => {
    const c = controlCircuit();
    // Rebuild the wires as the earlier version drew them (straight dog-leg, no obstacles).
    const old: CadDocument = {
      ...c.doc,
      entities: c.doc.entities.map((e) => {
        const net = c.doc.wireNets!.find((n) => n.entityId === e.id);
        if (!net || e.type !== 'polyline' || net.from.kind === 'rail') return e;
        const a = pinPoint(c.doc, net.from), b = pinPoint(c.doc, net.to);
        return { ...e, vertices: buildOrthogonalRoute(a.point, b.point, a.direction, b.direction, 'mm') };
      }),
    };
    const oldRoutes = routes(old).map((r) => r.pts);
    const reopened = deserializeProject(serializeProject(old));
    expect(routes(reopened).map((r) => r.pts)).toEqual(oldRoutes);
    // Any edit runs a reroute without moved symbols (App, ERASE, STRETCH): old wires stay as drawn.
    const line = { ...makeBaseProps(reopened), type: 'line' as const, p1: { x: 300, y: 300 }, p2: { x: 310, y: 300 } };
    const edited = rerouteConnectedWires({ ...reopened, entities: [...reopened.entities, line] });
    expect(routes(edited.doc).map((r) => r.pts)).toEqual(oldRoutes);
    expect(edited.doc.entities.filter((e) => e.type === 'text').map((e) => e.id))
      .toEqual(reopened.entities.filter((e) => e.type === 'text').map((e) => e.id));
    // Moving one symbol re-routes only its own wires.
    const moved = moveInsert(reopened, c.lamp, (i) => ({ ...i, position: { x: i.position.x + 20, y: i.position.y } }));
    const lampNets = new Set(moved.wireNets!.filter((n) => n.to.insertId === c.lamp || (n.from.kind !== 'rail' && n.from.insertId === c.lamp)).map((n) => n.id));
    routes(moved).forEach((r, i) => {
      if (!lampNets.has(r.net.id)) expect(r.pts, r.net.wireNumber).toEqual(oldRoutes[i]);
    });
  });

  it('turned and mirrored in every direction: still on the pins, outside the symbols and clear of the other wires', () => {
    const turns: [string, (i: InsertEntity) => InsertEntity][] = [
      ['90°', (i) => rotateEntity(i, i.position, Math.PI / 2)],
      ['180°', (i) => rotateEntity(i, i.position, Math.PI)],
      ['270°', (i) => rotateEntity(i, i.position, (3 * Math.PI) / 2)],
      ['mirrored about a horizontal line', (i) => mirrorEntity(i, i.position, { x: i.position.x + 10, y: i.position.y })],
    ];
    for (const [name, f] of turns) {
      for (const which of ['coil', 'lamp', 'hold'] as const) {
        const c = controlCircuit();
        const doc = moveInsert(c.doc, c[which], f);
        expect(problems(doc), `${which} ${name}`).toEqual([]);
      }
    }
  });
});
