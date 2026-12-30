import { describe, expect, it } from 'vitest';
import {
  CadDocument,
  CadEntity,
  CadUnit,
  computeMLineOutlineSegments,
  entityBBox as entityBBoxOf,
  createBlankDocument,
  createId,
  describeSymbolSize,
  getAllBuiltInSymbols,
  InsertEntity,
  makeBaseProps,
  LineEntity,
  MLineEntity,
  PolylineEntity,
  resolveInsertEntities,
  searchSymbolLibrary,
  symbolUnitScale,
  TextEntity,
} from '@core/index';
import {
  autoNumberWireNets,
  connectBlockPinsWithWire,
  findDuplicateDesignators,
  fixComponentDesignators,
  createRoomAreaTag,
  currentOpeningCenter,
  cutOpeningInLineWall,
  generateElectricalCrossRefReport,
  selectedWireConnection,
  selectedWireNumbers,
  healSmartWallOpenings,
  insertSmartWallOpening,
  isInsertInLineWallOpening,
  nextFreeWireNumber,
  rerouteConnectedWires,
  resolveBlockPinWorldPosition,
} from '@niche/index';
import { parseDwg, writeDwg, writeDwgR2000 } from '@dwg/index';
import { expectGrowth } from '../test-support/growth';
import { bboxIntersects, bboxFromPoints, distPointToSegment } from '@geom/index';
import { parseDxf } from '@dxf/parser';
import { summarizeDxfExportSimplifications, writeDxf } from '@dxf/writer';
import { createPlaceBlockCommandState, handleCommandInput, handleCommandPoint, isCommandTextStep, rescalePlaceBlockState, startCommand, type CommandPointMeta } from './commandRunner';
import { computeSymbolDomainPreview, createWireTablePlacementState, isOpeningSymbol, resolveInterruptingCommand } from './symbolDomainCommands';
import { cpuNow } from '../test-support/cpuTime';

const sym = (id: string) => {
  const s = getAllBuiltInSymbols().find((x) => x.id === id);
  if (!s) throw new Error(`missing symbol ${id}`);
  return s;
};

function addInsert(doc: CadDocument, blockId: string, x: number, y: number, scale = 1, rotation = 0): InsertEntity {
  const s = sym(blockId);
  doc.blocks[s.block.name] = s.block;
  const ins: InsertEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'insert',
    blockName: s.block.name,
    position: { x, y },
    scaleX: scale,
    scaleY: scale,
    rotation,
  };
  doc.entities.push(ins);
  return ins;
}

function mmWallDoc(): { doc: CadDocument; wall: MLineEntity } {
  const doc = createBlankDocument('Plan', 'mm');
  const wall: MLineEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'mline',
    points: [
      { x: 0, y: 0 },
      { x: 8000, y: 0 },
      { x: 8000, y: 5000 },
      { x: 0, y: 5000 },
    ],
    width: 150,
    justification: 'zero',
    closed: true,
    caps: true,
  } as MLineEntity;
  doc.entities.push(wall);
  return { doc, wall };
}

describe('Symbol library & smart domain tools', () => {
  it('symbol scale follows drawing units: a 90 cm door is 900 mm / 90 cm / 0.9 m', () => {
    const door = sym('DOOR-SINGLE-90');
    expect(door.nativeUnit).toBe('cm');
    const cases: Array<[CadUnit, number, string]> = [
      ['mm', 10, '900 mm'],
      ['cm', 1, ''],
      ['m', 0.01, '0.9 m'],
    ];
    for (const [unit, scale, label] of cases) {
      expect(symbolUnitScale(door.nativeUnit, unit)).toBeCloseTo(scale, 10);
      const size = describeSymbolSize(door, unit);
      expect(size.real).toBe('90 cm');
      expect(size.inDrawing ?? '').toBe(label);
    }
    // Electrical schematic symbols are drawn in mm
    const lamp = sym('ELEC-LAMP-PILOT');
    expect(lamp.nativeUnit).toBe('mm');
    expect(symbolUnitScale(lamp.nativeUnit, 'mm')).toBe(1);
    expect(symbolUnitScale(lamp.nativeUnit, 'cm')).toBeCloseTo(0.1, 10);
  });

  it('WALLOPENING centres the hole on the door (not the hinge) with square jambs, follows MOVE and closes on delete', () => {
    const { doc, wall } = mmWallDoc();
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1000, 30, 10); // 90 cm door at scale 10 in a mm drawing
    const res = insertSmartWallOpening(doc, wall.id, door.id);
    expect(res.aligned).toBe(true);
    const w = res.doc.entities.find((e) => e.id === wall.id) as MLineEntity;
    const op = w.openings![0];
    const ins = res.doc.entities.find((e) => e.id === door.id) as InsertEntity;
    // Door block spans local x -4..94 (jamb to jamb) -> hole width 980 mm centred on the door
    expect(op.width).toBeCloseTo(980, 6);
    const doorLeft = ins.position.x - 40;
    const doorRight = ins.position.x + 940;
    expect(op.offsetAlong - op.width / 2).toBeCloseTo(doorLeft, 6);
    expect(op.offsetAlong + op.width / 2).toBeCloseTo(doorRight, 6);
    expect(ins.position.y).toBeCloseTo(0, 6); // hinge on the wall centreline

    // Square (perpendicular) jambs: each jamb cap has equal x on both faces
    const segs = computeMLineOutlineSegments(w);
    const jambs = segs.filter(([a, b]) => Math.abs(a.y - b.y) > 100 && Math.abs(a.y - b.y) < 200 && a.y < 1000 && b.y < 1000);
    expect(jambs.length).toBe(2);
    for (const [a, b] of jambs) expect(Math.abs(a.x - b.x)).toBeLessThan(1e-6);
    expect(jambs.map(([a]) => a.x).sort((x, y) => x - y)[0]).toBeCloseTo(doorLeft, 6);

    // MOVE the door 500 mm along the wall -> opening follows
    const moved: CadDocument = {
      ...res.doc,
      entities: res.doc.entities.map((e) => (e.id === door.id && e.type === 'insert' ? { ...e, position: { x: e.position.x + 500, y: e.position.y } } : e)),
    };
    const healed = healSmartWallOpenings(moved);
    expect(healed.reprojectedCount).toBe(1);
    const w2 = healed.doc.entities.find((e) => e.id === wall.id) as MLineEntity;
    expect(w2.openings![0].offsetAlong).toBeCloseTo(op.offsetAlong + 500, 6);

    // Delete the door -> opening closes
    const deleted = healSmartWallOpenings({ ...healed.doc, entities: healed.doc.entities.filter((e) => e.id !== door.id) });
    expect(deleted.healedCount).toBe(1);
    expect((deleted.doc.entities.find((e) => e.id === wall.id) as MLineEntity).openings).toHaveLength(0);
  });

  it('reopens exported MLINE walls with both gaps, square jambs, and outside end caps', async () => {
    const { doc, wall } = mmWallDoc();
    wall.closed = false;
    wall.points = [{ x: 0, y: 0 }, { x: 3000, y: 0 }];
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1000, 30, 10);
    const cut = insertSmartWallOpening(doc, wall.id, door.id).doc;
    const segmentKey = (a: LineEntity['p1'], b: LineEntity['p2']) =>
      [`${a.x.toFixed(4)},${a.y.toFixed(4)}`, `${b.x.toFixed(4)},${b.y.toFixed(4)}`].sort().join(' to ');
    const expected = [-75, 75].flatMap((y) => [
      segmentKey({ x: 0, y }, { x: 960, y }),
      segmentKey({ x: 1940, y }, { x: 3000, y }),
    ]).concat([0, 960, 1940, 3000].map((x) => segmentKey({ x, y: -75 }, { x, y: 75 }))).sort();

    // Export only the cut wall so inserts flattened by R12 cannot contribute extra lines.
    const wallOnly = { ...cut, entities: cut.entities.filter((e) => e.id === wall.id), blocks: {} };
    expect(summarizeDxfExportSimplifications(wallOnly)).toContain('MLINE wall openings kept as fixed geometry');
    const reopened = [
      parseDxf(writeDxf(wallOnly)),
      (await parseDwg(writeDwg(wallOnly), 'Wall-R12.dwg')).doc,
      (await parseDwg(writeDwgR2000(wallOnly), 'Wall-R2000.dwg')).doc,
    ];
    for (const drawing of reopened) {
      expect(drawing.entities).toHaveLength(expected.length);
      const actual = drawing.entities.filter((e): e is LineEntity => e.type === 'line');
      expect(actual.map((line) => segmentKey(line.p1, line.p2)).sort()).toEqual(expected);
    }
  });

  it('preserves MLINE jambs and gaps through export of scaled clipped XREFs and nested clipped blocks', async () => {
    const { doc, wall } = mmWallDoc();
    wall.closed = false;
    wall.points = [{ x: 0, y: 0 }, { x: 3000, y: 0 }];
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1000, 30, 10);
    const cut = insertSmartWallOpening(doc, wall.id, door.id).doc.entities.find((e) => e.id === wall.id)!;
    const rectClip = (scale: number) => [
      { x: 500 * scale, y: -200 }, { x: 2500 * scale, y: -200 },
      { x: 2500 * scale, y: 200 }, { x: 500 * scale, y: 200 },
    ];
    const transform = (scale: number) => ({ position: { x: 0, y: 0 }, scaleX: scale, scaleY: scale, rotation: 0 });
    const xref = createBlankDocument('Clipped XREF', 'mm');
    xref.entities.push({
      ...makeBaseProps(xref), ...transform(2), id: 'ref', type: 'xref', name: 'Wall',
      fileName: 'wall.dxf', opacity: 1, loaded: true, entities: [cut], clipPolygon: rectClip(2),
    });
    const nested = createBlankDocument('Nested clipped block', 'mm');
    const base = makeBaseProps(nested);
    nested.blocks.Wall = { name: 'Wall', basePoint: { x: 0, y: 0 }, entities: [cut] };
    nested.blocks.Room = {
      name: 'Room', basePoint: { x: 0, y: 0 }, entities: [{
        ...base, ...transform(1), id: 'clipped-wall', type: 'insert', blockName: 'Wall', clipPolygon: rectClip(1),
      }],
    };
    nested.entities.push({ ...base, ...transform(1), id: 'room', type: 'insert', blockName: 'Room' });

    const fixtures = [{ doc: xref, scale: 2 }, { doc: nested, scale: 1 }];
    for (const { doc: fixture, scale } of fixtures) {
      // DWG R2000 keeps the XREF (dwg-xref-tab-01): it opens as the same clipped, scaled XREF, and binding it (as DXF
      // does) gives the same jambs and gaps.
      const r2000 = (await parseDwg(writeDwgR2000(fixture), 'Clipped-R2000.dwg')).doc;
      const ref = r2000.entities.find((e) => e.type === 'xref');
      if (fixture === xref) expect(ref).toMatchObject({ name: 'Wall', fileName: 'wall.dxf', scaleX: 2, scaleY: 2, clipPolygon: rectClip(2) });
      else expect(ref).toBeUndefined();
      const reopened = [
        parseDxf(writeDxf(fixture)),
        (await parseDwg(writeDwg(fixture), 'Clipped-R12.dwg')).doc,
        ref ? parseDxf(writeDxf(r2000)) : r2000,
      ];
      for (const drawing of reopened) {
        const entities = drawing.entities.flatMap((e) => e.type === 'insert' ? resolveInsertEntities(e, drawing) : [e]);
        expect(entities).toHaveLength(6);
        const lines = entities.filter((e): e is LineEntity => e.type === 'line');
        const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;
        const jambs = lines.filter(({ p1, p2 }) => near(p1.x, p2.x) && near(Math.abs(p1.y - p2.y), 150 * scale));
        expect(jambs.map(({ p1 }) => Math.round(p1.x)).sort((a, b) => a - b)).toEqual([960 * scale, 1940 * scale]);
        for (const y of [-75 * scale, 75 * scale]) {
          const facePieces = lines.filter(({ p1, p2 }) => near(p1.y, y) && near(p2.y, y))
            .map(({ p1, p2 }) => [Math.round(Math.min(p1.x, p2.x)), Math.round(Math.max(p1.x, p2.x))]);
          expect(facePieces.sort((a, b) => a[0] - b[0])).toEqual([[500 * scale, 960 * scale], [1940 * scale, 2500 * scale]]);
        }
      }
    }
  });

  it('WALLOPENING verb-first: one click on a door finds the wall automatically and stays active for the next door', () => {
    const { doc } = mmWallDoc();
    const d1 = addInsert(doc, 'DOOR-SINGLE-90', 1000, 30, 10);
    const st = startCommand('WALLOPENING', doc, new Set()).nextState!;
    expect(st.name).toBe('WALLOPENING');
    // click on the door leaf (local x 45, y 2 -> world 1450, 50)
    const r = handleCommandPoint(st, { x: 1450, y: 50 }, doc, 20);
    expect(r.docPatch).toBeDefined();
    expect(r.nextState?.name).toBe('WALLOPENING');
    const after = r.docPatch!(doc);
    const w = after.entities.find((e) => e.type === 'mline') as MLineEntity;
    expect(w.openings?.[0].insertId).toBe(d1.id);
    // Enter finishes
    expect(handleCommandInput(r.nextState!, '', after, null, 20).nextState).toBeNull();
  });

  it('WALLOPENING supports LINE walls: cuts both faces jamb to jamb and adds jamb lines', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const line = (y: number): CadEntity => ({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: { x: 0, y }, p2: { x: 5000, y } });
    const f1 = line(0);
    const f2 = line(150);
    doc.entities.push(f1, f2);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 2000, 60, 10);
    const res = cutOpeningInLineWall(doc, f1.id, door.id, { x: 2000, y: 0 });
    expect(res.aligned).toBe(true);
    expect(res.partnerFound).toBe(true);
    const lines = res.doc.entities.filter((e): e is Extract<CadEntity, { type: 'line' }> => e.type === 'line');
    // 2 faces x 2 pieces + 2 jambs
    expect(lines).toHaveLength(6);
    const jambs = lines.filter((l) => Math.abs(l.p1.x - l.p2.x) < 1e-6);
    expect(jambs).toHaveLength(2);
    const ins = res.doc.entities.find((e) => e.id === door.id) as InsertEntity;
    expect(ins.position.y).toBeCloseTo(75, 6); // centred in the 150 mm wall
    const gap = jambs.map((j) => j.p1.x).sort((a, b) => a - b);
    expect(gap[1] - gap[0]).toBeCloseTo(980, 6);
  });

  it('WALLOPENING ignores a stale electrical selection and never cuts the same LINE-wall opening twice', () => {
    let doc = createBlankDocument('Lines', 'mm');
    const line = (y: number): CadEntity => ({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: { x: 0, y }, p2: { x: 12000, y } });
    doc.entities.push(line(0), line(150));
    const d1 = addInsert(doc, 'DOOR-SINGLE-90', 485.4, 75.03, 10);
    const pb = addInsert(doc, 'ELEC-PUSHBUTTON', 2986, -1000);
    // last stamped symbol still selected: WALLOPENING must start verb-first, not "click the wall" for the pushbutton
    const st = startCommand('WALLOPENING', doc, new Set([pb.id]));
    expect(st.docPatch).toBeUndefined();
    expect(st.nextState?.step).toBe(0);
    const r = handleCommandPoint(st.nextState!, { x: 950, y: 95 }, doc, 80);
    expect(r.docPatch).toBeDefined();
    doc = r.docPatch!(doc);
    expect((doc.entities.find((e) => e.id === d1.id) as InsertEntity).position.y).toBeCloseTo(75, 9);
    expect((doc.entities.find((e) => e.id === pb.id) as InsertEntity).position.y).toBe(-1000);
    const linesBefore = doc.entities.filter((e) => e.type === 'line').length;
    expect(linesBefore).toBe(6);
    // clicking the same door again: no second cut, no duplicate jambs
    const again = handleCommandPoint(r.nextState!, { x: 950, y: 95 }, doc, 80);
    expect(again.docPatch).toBeUndefined();
    expect(again.logs?.[0]).toContain('already');
    // noun-first on an already-cut door falls back to verb-first
    const nf = startCommand('WALLOPENING', doc, new Set([d1.id]));
    expect(nf.docPatch).toBeUndefined();
    expect(nf.nextState?.name).toBe('WALLOPENING');
  });

  it('finishing Symbol Library stamping clears the selection; a plain Insert Block keeps the last copy selected', () => {
    const doc = createBlankDocument('P', 'mm');
    const lamp = sym('ELEC-LAMP-PILOT');
    const st = { ...createPlaceBlockCommandState(lamp.block.name, 1, 1, 0, lamp.block), fromSymbolLibrary: true };
    const r1 = handleCommandPoint(st, { x: 0, y: 0 }, doc, 2);
    expect(r1.selection?.size).toBe(1);
    const done = handleCommandInput(r1.nextState!, '', r1.docPatch!(doc), null, 2);
    expect(done.nextState).toBeNull();
    expect(done.selection?.size).toBe(0);
    // Insert Block -> Place on Canvas: the placed copy stays selected for ATTDEF / Properties
    const plain = handleCommandPoint(createPlaceBlockCommandState(lamp.block.name, 1, 1, 0, lamp.block), { x: 0, y: 0 }, doc, 2);
    const plainDone = handleCommandInput(plain.nextState!, '', plain.docPatch!(doc), null, 2);
    expect(plainDone.nextState).toBeNull();
    expect(plainDone.selection).toBeUndefined();
  });

  it('wire numbers stay unique after deleting a wire and drawing a new one', () => {
    let doc = createBlankDocument('Elec', 'mm');
    const f1 = addInsert(doc, 'ELEC-FUSE', 0, 0);
    const h1 = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    const h2 = addInsert(doc, 'ELEC-LAMP-PILOT', 100, -60);
    doc = connectBlockPinsWithWire(doc, { insertId: f1.id, pinId: '2' }, { insertId: h1.id, pinId: 'X1' }).doc;
    doc = connectBlockPinsWithWire(doc, { insertId: f1.id, pinId: '2' }, { insertId: h2.id, pinId: 'X1' }).doc;
    expect(doc.wireNets!.map((n) => n.wireNumber)).toEqual(['W001', 'W002']);
    // delete wire W001 (its polyline) -> net + its label are pruned
    const w1 = doc.wireNets![0];
    doc = rerouteConnectedWires({ ...doc, entities: doc.entities.filter((e) => e.id !== w1.entityId) }).doc;
    expect(doc.wireNets!.map((n) => n.wireNumber)).toEqual(['W002']);
    expect(doc.entities.some((e) => e.id === w1.labelEntityId)).toBe(false);
    expect(nextFreeWireNumber(doc)).toBe('W003');
    doc = connectBlockPinsWithWire(doc, { insertId: h1.id, pinId: 'X2' }, { insertId: h2.id, pinId: 'X2' }).doc;
    const nums = doc.wireNets!.map((n) => n.wireNumber);
    expect(new Set(nums).size).toBe(nums.length);
    expect(nums).toEqual(['W002', 'W003']);
    // Wire number is shown on the drawing, wires are on the E-WIRE layer (not layer 0)
    const net = doc.wireNets![1];
    const label = doc.entities.find((e) => e.id === net.labelEntityId) as TextEntity;
    expect(label.text).toBe('W003');
    expect(label.layer).toBe('E-WIRE');
    expect(doc.entities.find((e) => e.id === net.entityId)?.layer).toBe('E-WIRE');
    expect(doc.layers.some((l) => l.name === 'E-WIRE')).toBe(true);
  });

  it('keeps the numbers on adjacent wire branches readable through placement, rerouting and renumbering', () => {
    let doc = createBlankDocument('Elec', 'mm');
    const fuse = addInsert(doc, 'ELEC-FUSE', 0, 0);
    const sw = addInsert(doc, 'ELEC-PUSHBUTTON', 100, 0);
    const lamp = addInsert(doc, 'ELEC-LAMP-PILOT', 100, -80);
    const fusePin = { insertId: fuse.id, pinId: '2' };
    const switchPin = { insertId: sw.id, pinId: '1' };
    doc = connectBlockPinsWithWire(doc, fusePin, switchPin).doc;
    doc = connectBlockPinsWithWire(doc, switchPin, { insertId: lamp.id, pinId: 'X1' }).doc;
    doc = connectBlockPinsWithWire(doc, fusePin, { insertId: lamp.id, pinId: 'X2' }).doc;

    const branchLabels = (drawing: CadDocument) => drawing.wireNets!.slice(1).map((net) =>
      drawing.entities.find((e) => e.id === net.labelEntityId) as TextEntity,
    );
    const branchesOverlap = (drawing: CadDocument) => {
      const [a, b] = branchLabels(drawing);
      return bboxIntersects(entityBBoxOf(a, drawing), entityBBoxOf(b, drawing));
    };
    // Each number reads as its own wire's: nearer to it than to any other wire, and never on top of a wire.
    const expectLabelsOutsideBranches = (drawing: CadDocument) => {
      const wires = drawing.wireNets!.map((net) => (drawing.entities.find((e) => e.id === net.entityId) as PolylineEntity).vertices);
      const toWire = (p: { x: number; y: number }, pts: readonly { x: number; y: number }[]) => Math.min(...pts.slice(1).map((b, i) => distPointToSegment(p, pts[i], b)));
      drawing.wireNets!.forEach((net, i) => {
        if (i === 0) return;
        const box = entityBBoxOf(drawing.entities.find((e) => e.id === net.labelEntityId) as TextEntity, drawing);
        const centre = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
        const own = toWire(centre, wires[i]);
        wires.forEach((other, j) => { if (j !== i) expect(toWire(centre, other), `${net.wireNumber} vs wire ${j + 1}`).toBeGreaterThan(own); });
        for (const pts of wires) {
          for (let k = 1; k < pts.length; k++) {
            const seg = bboxFromPoints([pts[k - 1], pts[k]]);
            expect(bboxIntersects(seg, box), `${net.wireNumber} on a wire`).toBe(false);
          }
        }
      });
    };
    expect(branchLabels(doc).map((label) => label.text)).toEqual(['W002', 'W003']);
    expect(branchesOverlap(doc)).toBe(false);
    expectLabelsOutsideBranches(doc);
    const [first, second] = branchLabels(doc);
    const previousDrawing = {
      ...doc,
      entities: doc.entities.map((entity) => entity.id === first.id || entity.id === second.id
        ? { ...entity, position: { x: 74, y: -45 }, align: 'left' as const }
        : entity),
    };
    expect(branchesOverlap(previousDrawing)).toBe(true);
    const renumbered = autoNumberWireNets(previousDrawing).doc;
    expect(branchesOverlap(renumbered)).toBe(false);
    expectLabelsOutsideBranches(renumbered);

    const moved = {
      ...doc,
      entities: doc.entities.map((entity) => entity.id === lamp.id
        ? { ...lamp, position: { x: 100, y: -100 } }
        : entity),
    };
    const rerouted = rerouteConnectedWires(moved, new Set([lamp.id]));
    expect(rerouted.reroutedCount).toBe(2);
    expect(branchesOverlap(rerouted.doc)).toBe(false);
    expectLabelsOutsideBranches(rerouted.doc);
    expect(rerouteConnectedWires(rerouted.doc, new Set([lamp.id])).doc).toBe(rerouted.doc);
  });

  it('WIRECONNECT rejects the same pair in either direction and leaves distinct connections available', () => {
    const doc = createBlankDocument('Elec', 'mm');
    const fuse = addInsert(doc, 'ELEC-FUSE', 0, 0);
    const lamp = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    const a = { insertId: fuse.id, pinId: '2' };
    const b = { insertId: lamp.id, pinId: 'X1' };
    const connected = connectBlockPinsWithWire(doc, a, b).doc;
    for (const [from, to] of [[a, b], [b, a]]) {
      const state = startCommand('WIRECONNECT', connected, new Set()).nextState!;
      const firstPoint = resolveBlockPinWorldPosition(connected, from)!.point;
      const secondPoint = resolveBlockPinWorldPosition(connected, to)!.point;
      const firstPick = handleCommandPoint(state, firstPoint, connected, 2).nextState!;
      const repeat = handleCommandPoint(firstPick, secondPoint, connected, 2);
      expect(repeat.logs?.[0]).toContain('already connected by W001');
      expect(repeat.docPatch).toBeUndefined();
      expect(repeat.nextState?.step).toBe(1);
      expect(connectBlockPinsWithWire(connected, from, to).doc).toBe(connected);
    }

    const ids = new Set([fuse.id, lamp.id]);
    const saturated = connectBlockPinsWithWire(connected, { ...a, pinId: '1' }, { ...b, pinId: 'X2' }).doc;
    const next = startCommand('WIRECONNECT', saturated, ids).nextState!;
    const third = handleCommandInput(next, '', saturated, null, 2).docPatch!(saturated);
    expect(third.wireNets).toHaveLength(3);
    const last = handleCommandInput(startCommand('WIRECONNECT', third, ids).nextState!, '', third, null, 2).docPatch!(third);
    expect(last.wireNets).toHaveLength(4);
    expect(new Set(last.wireNets!.map((n) => `${n.from.pinId}/${n.to.pinId}`)).size).toBe(4);
    const noPair = startCommand('WIRECONNECT', last, ids).nextState!;
    expect(noPair.prompt).toContain('No new automatic connection found');
    expect(handleCommandInput(noPair, '', last, null, 2).docPatch).toBeUndefined();
  });

  it('noun-first WIRECONNECT asks for the pins; Enter takes the closest free pins, not blindly the first pin', () => {
    const doc = createBlankDocument('Elec', 'mm');
    const f1 = addInsert(doc, 'ELEC-FUSE', 0, 0); // pins 1 (-18,0) and 2 (18,0)
    const h1 = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0); // pins X1 (82,0) X2 (118,0)
    const res = startCommand('WIRECONNECT', doc, new Set([f1.id, h1.id]));
    expect(res.docPatch).toBeUndefined(); // nothing is committed before the user confirms
    expect(res.nextState?.prompt).toContain('Enter = closest pins (F1:2 → H1:X1)');
    const enter = handleCommandInput(res.nextState!, '', doc, null, 2);
    const after = enter.docPatch!(doc);
    const net = after.wireNets![0];
    expect(net.from).toEqual({ insertId: f1.id, pinId: '2' });
    expect(net.to).toEqual({ insertId: h1.id, pinId: 'X1' });
    // stays active (continuous) for more wires
    expect(enter.nextState?.name).toBe('WIRECONNECT');
    // ... or the user clicks other pins: F1:1 -> H1:X2
    const pin = (id: string, p: string) => resolveBlockPinWorldPosition(doc, { insertId: id, pinId: p })!.point;
    const a = handleCommandPoint(res.nextState!, pin(f1.id, '1'), doc, 2);
    const bb = handleCommandPoint(a.nextState!, pin(h1.id, 'X2'), doc, 2);
    const manual = bb.docPatch!(doc).wireNets![0];
    expect(manual.from).toEqual({ insertId: f1.id, pinId: '1' });
    expect(manual.to).toEqual({ insertId: h1.id, pinId: 'X2' });
  });

  it('WIRECONNECT verb-first: click near pin ends, live rubber band, continuous, report uses designators', () => {
    let doc = createBlankDocument('Elec', 'mm');
    const f1 = addInsert(doc, 'ELEC-FUSE', 0, 0);
    const lamps = [0, 1, 2, 3, 4, 5, 6].map((i) => addInsert(doc, 'ELEC-LAMP-PILOT', 100, -40 * i));
    let st = startCommand('WIRECONNECT', doc, new Set()).nextState!;
    const pinPt = (insId: string, pinId: string) => resolveBlockPinWorldPosition(doc, { insertId: insId, pinId })!.point;
    for (const lamp of lamps) {
      const a = handleCommandPoint(st, { x: pinPt(f1.id, '2').x + 0.5, y: 0.4 }, doc, 2);
      expect(a.nextState?.step).toBe(1);
      const p = pinPt(lamp.id, 'X1');
      const b = handleCommandPoint(a.nextState!, { x: p.x - 0.5, y: p.y + 0.3 }, doc, 2);
      expect(b.docPatch).toBeDefined();
      doc = b.docPatch!(doc);
      st = b.nextState!;
      expect(st.name).toBe('WIRECONNECT');
    }
    const rep = generateElectricalCrossRefReport(doc);
    expect(rep.wires).toHaveLength(7); // no truncation after 6
    expect(rep.wires[0].fromComponent).toBe('F1');
    expect(rep.wires.map((w) => w.toComponent)).toEqual(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7']);
    expect(rep.csv.split('\r\n')).toHaveLength(8);
    const [first, second] = doc.wireNets!;
    const selection = new Set([second.entityId, second.labelEntityId!]);
    const connection = { number: 'W002', from: 'F1:2', to: 'H2:X1', terminals: [
      { point: resolveBlockPinWorldPosition(doc, second.from)!.point, label: '2' },
      { point: resolveBlockPinWorldPosition(doc, second.to)!.point, label: 'X1' },
    ] };
    const multiple = new Set([...selection, first.entityId]);
    expect(selectedWireNumbers(doc, multiple)).toEqual(['W001', 'W002']);
    expect(selectedWireConnection(doc, multiple)).toBeNull();
    expect(selectedWireNumbers(doc, new Set([...multiple, f1.id]))).toEqual([]);
    expect(selectedWireNumbers(doc, selection)).toEqual([]);
    expect(selectedWireConnection(doc, selection)).toEqual(connection);
    expect(selectedWireConnection(doc, new Set([second.entityId]))).toEqual(connection);
    expect(selectedWireConnection(doc, new Set([first.entityId]))?.to).toBe('H1:X1');
    for (const ids of [[], [second.labelEntityId!], [first.entityId, second.entityId],
      [first.entityId, second.labelEntityId!], [...selection, f1.id]]) {
      expect(selectedWireConnection(doc, new Set(ids))).toBeNull();
    }
    const without = (id: string) => ({ ...doc, entities: doc.entities.filter(e => e.id !== id) });
    expect(selectedWireNumbers(without(first.entityId), multiple)).toEqual([]);
    for (const id of [second.entityId, second.labelEntityId!, second.from.insertId!, second.to.insertId]) {
      expect(selectedWireConnection(without(id), selection)).toBeNull();
    }
    expect(selectedWireConnection({ ...doc, wireNets: [] }, selection)).toBeNull();
    expect(selectedWireConnection({ ...doc, wireNets: [second, { ...second }] }, selection)).toBeNull();
    const renamed = doc.entities.map(e => e.id === second.to.insertId ? { ...e, attributes: { TAG: 'H42' } } : e);
    expect(selectedWireConnection({ ...doc, entities: renamed }, selection)?.to).toBe('H42:X1');
    const startRep = startCommand('WIREREPORT', doc, new Set());
    expect(startRep.openDialog).toBe('wireReport');
    expect(startRep.logs!.length).toBe(8);
  });

  it('typing a command name while a pick tool waits interrupts it (no "Invalid input")', () => {
    const st = createPlaceBlockCommandState('X', 1, 1, 0);
    expect(resolveInterruptingCommand(st, 'LINE')).toBe('LINE');
    expect(resolveInterruptingCommand(st, 'R')).toBeNull(); // rotate keyword
    expect(resolveInterruptingCommand(st, 'F')).toBeNull(); // flip keyword
    expect(resolveInterruptingCommand(st, '100,200')).toBeNull();
    const wire = { name: 'WIRECONNECT', step: 1, prompt: '', options: [], points: [] };
    expect(resolveInterruptingCommand(wire, 'WIREREPORT')).toBe('WIREREPORT');
    const roomName = { name: 'ROOMTAG', step: 0, mode: 'NAME', prompt: '', options: [], points: [] };
    expect(resolveInterruptingCommand(roomName, 'LINE')).toBeNull(); // literal room name entry
    // in ROOMTAG typed words are room names, even when they spell a command ("Area", "Copy")
    const roomPick = { name: 'ROOMTAG', step: 0, mode: 'PICK', prompt: '', options: [], points: [] };
    expect(resolveInterruptingCommand(roomPick, 'AREA')).toBeNull();
  });

  it('PLACEBLOCK: R rotates 90°, electrical symbols get the next free designator (H1, H2)', () => {
    const doc = createBlankDocument('Elec', 'mm');
    const lamp = sym('ELEC-LAMP-PILOT');
    const st = createPlaceBlockCommandState(lamp.block.name, 1, 1, 0, lamp.block);
    const r1 = handleCommandPoint(st, { x: 0, y: 0 }, doc, 2);
    const d1 = r1.docPatch!(doc);
    expect((d1.entities[0] as InsertEntity).attributes?.TAG).toBe('H1');
    const rot = handleCommandInput(r1.nextState!, 'R', d1, null, 2);
    expect(rot.nextState?.numbers?.[2]).toBe(90);
    const r2 = handleCommandPoint(rot.nextState!, { x: 50, y: 0 }, d1, 2);
    const d2 = r2.docPatch!(d1);
    expect((d2.entities[1] as InsertEntity).attributes?.TAG).toBe('H2');
    expect((d2.entities[1] as InsertEntity).rotation).toBeCloseTo(Math.PI / 2, 6);
  });

  it('ROOMTAG text height follows the drawing scale and units consistently across large and small rooms; name + area on layer A-ROOM; Danish comma', () => {
    for (const [unit, f] of [['mm', 1], ['cm', 0.1], ['m', 0.001]] as Array<[CadUnit, number]>) {
      const doc = createBlankDocument('Room', unit);
      doc.entities.push({
        ...makeBaseProps(doc),
        type: 'polyline',
        closed: true,
        vertices: [
          { x: 0, y: 0 },
          { x: 4850 * f, y: 0 },
          { x: 4850 * f, y: 4875 * f },
          { x: 0, y: 4875 * f },
        ],
      } as CadEntity);
      const res = createRoomAreaTag(doc, { x: 1000 * f, y: 1000 * f }, 'Stue', { decimalComma: true });
      expect(res.tagEntity?.text).toBe('Stue');
      expect(res.areaEntity?.text).toBe('23,64 m²');
      // 3.5 mm on paper at the default 1:50 scale = 175 mm in model units (consistent across units and rooms)
      expect(res.tagEntity!.height / f).toBeCloseTo(175, 3);
      expect(res.tagEntity!.layer).toBe('A-ROOM');
    }
    // Small room keeps the exact same readable paper height (175 mm at 1:50) instead of shrinking
    const small = createBlankDocument('Small', 'mm');
    small.entities.push({
      ...makeBaseProps(small),
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 1200, y: 0 },
        { x: 1200, y: 900 },
        { x: 0, y: 900 },
      ],
    } as CadEntity);
    expect(createRoomAreaTag(small, { x: 600, y: 450 }).tagEntity!.height).toBeCloseTo(175, 6);
  });

  it('PLACEBLOCK never stacks an identical copy on the same point (OSNAP pulled the click onto the previous stamp)', () => {
    const doc = createBlankDocument('Elec', 'mm');
    const lamp = sym('ELEC-LAMP-PILOT');
    const st = createPlaceBlockCommandState(lamp.block.name, 1, 1, 0, lamp.block);
    const r1 = handleCommandPoint(st, { x: 10, y: 10 }, doc, 2);
    const d1 = r1.docPatch!(doc);
    const snapped = { endSnap: { point: { x: 10, y: 10 }, kind: 'insertion', label: 'Insertion', guides: [] } } as unknown as CommandPointMeta;
    const r2 = handleCommandPoint(r1.nextState!, { x: 10, y: 10 }, d1, 2, snapped);
    expect(r2.docPatch).toBeUndefined();
    expect(r2.nextState?.name).toBe('PLACEBLOCK');
    expect(r2.logs?.[0]).toContain('Skipped');
    // an unsnapped (typed / OSNAP off) click on the same point is deliberate and allowed
    expect(handleCommandPoint(r1.nextState!, { x: 10, y: 10 }, d1, 2).docPatch).toBeDefined();
    // a rotated or rescaled copy at the same point is a deliberate choice and is allowed
    const rot = handleCommandInput(r1.nextState!, 'R', d1, null, 2).nextState!;
    expect(handleCommandPoint(rot, { x: 10, y: 10 }, d1, 2, snapped).docPatch).toBeDefined();
    const scaled = { ...r1.nextState!, numbers: [2, 2, 0] };
    expect(handleCommandPoint(scaled, { x: 10, y: 10 }, d1, 2, snapped).docPatch).toBeDefined();
  });

  it('ZOOM W explains a too-small window instead of silently doing nothing', () => {
    const doc = createBlankDocument('Z', 'mm');
    const st = startCommand('ZW', doc, new Set()).nextState!;
    const a = handleCommandPoint(st, { x: 0, y: 0 }, doc, 40);
    // A narrow window is a real window (it fits on its height); only the same point twice is too small.
    expect(handleCommandPoint(a.nextState!, { x: 2, y: 300 }, doc, 40).zoomAction).toEqual({ window: [{ x: 0, y: 0 }, { x: 2, y: 300 }] });
    const tiny = handleCommandPoint(a.nextState!, { x: 0, y: 0 }, doc, 40);
    expect(tiny.zoomAction).toBeUndefined();
    expect(tiny.nextState?.name).toBe('ZOOM');
    expect(tiny.logs?.[0]).toContain('too small');
    const ok = handleCommandPoint(tiny.nextState!, { x: 300, y: 300 }, doc, 40);
    expect(ok.zoomAction).toEqual({ window: [{ x: 0, y: 0 }, { x: 300, y: 300 }] });
  });

  it('ROOMTAG area is measured to the wall faces even after door/window openings are cut (review drawing)', () => {
    const doc = createBlankDocument('Flat', 'mm');
    const mk = (points: Array<{ x: number; y: number }>, width: number, closed: boolean): MLineEntity =>
      ({ ...makeBaseProps(doc), id: createId(), type: 'mline', points, width, justification: 'zero', closed, caps: true }) as MLineEntity;
    const outer = mk([{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 5000 }, { x: 0, y: 5000 }], 150, true);
    const part = mk([{ x: 5000, y: 0 }, { x: 5000, y: 5000 }], 100, false);
    doc.entities.push(outer, part);
    const before = createRoomAreaTag(doc, { x: 2500, y: 2500 }).area;
    expect(before).toBeCloseTo((4875 * 4850) / 1e6, 6); // 23.64 m² (area is reported in m²)
    let d = doc;
    const door = addInsert(d, 'DOOR-SINGLE-90', 1500, 0, 10);
    const win = addInsert(d, 'WINDOW-120', 2000, 5000, 10);
    d = insertSmartWallOpening(d, outer.id, door.id).doc;
    d = insertSmartWallOpening(d, outer.id, win.id).doc;
    const w = d.entities.find((e) => e.id === win.id) as InsertEntity;
    expect(w.rotation).toBeGreaterThanOrEqual(0);
    expect(w.rotation).toBeLessThan(Math.PI * 2);
    const after = createRoomAreaTag(d, { x: 2500, y: 2500 }, 'Stue', { decimalComma: true });
    expect(after.area).toBeCloseTo(before, 6);
    expect(after.areaEntity?.text).toBe('23,64 m²');
  });

  const lineWallDoc = (faceLen2 = 12000) => {
    const doc = createBlankDocument('Lines', 'mm');
    const line = (x1: number, x2: number, y: number): CadEntity => ({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: { x: x1, y }, p2: { x: x2, y } });
    const f1 = line(0, 12000, 0);
    const f2 = line(0, faceLen2, 150);
    doc.entities.push(f1, f2);
    return { doc, f1, f2 };
  };

  it('WALLOPENING never sets furniture into a wall (only doors/windows qualify)', () => {
    const { doc, wall } = mmWallDoc();
    const sofa = addInsert(doc, 'SOFA-3SEAT', 3000, 300, 10);
    const st = startCommand('WALLOPENING', doc, new Set([sofa.id]));
    expect(st.docPatch).toBeUndefined();
    const r = handleCommandPoint(st.nextState!, { x: 3180, y: 600 }, doc, 50);
    expect(r.docPatch).toBeUndefined();
    expect(r.logs?.[0]).toContain('not a door or window');
    expect((doc.entities.find((e) => e.id === wall.id) as MLineEntity).openings ?? []).toHaveLength(0);
  });

  it('WALLOPENING moves a door between MLINE walls without leaving the old opening behind', () => {
    const { doc, wall } = mmWallDoc();
    const inner: MLineEntity = { ...(wall as MLineEntity), id: createId(), points: [{ x: 0, y: 1500 }, { x: 8000, y: 1500 }], closed: false, openings: [] };
    doc.entities.push(inner);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1000, 30, 10);
    let d = insertSmartWallOpening(doc, wall.id, door.id).doc;
    d = insertSmartWallOpening(d, inner.id, door.id).doc;
    const outerNow = d.entities.find((e) => e.id === wall.id) as MLineEntity;
    const innerNow = d.entities.find((e) => e.id === inner.id) as MLineEntity;
    expect(outerNow.openings ?? []).toHaveLength(0);
    expect(innerNow.openings).toHaveLength(1);
  });

  it('WALLOPENING refuses a LINE wall whose other face does not span the whole door (never deletes a short line)', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const line = (x1: number, x2: number, y: number): CadEntity => ({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: { x: x1, y }, p2: { x: x2, y } });
    const f1 = line(0, 12000, 0);
    const short = line(1700, 2100, 150); // 400 mm piece of the other face
    doc.entities.push(f1, short);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, 60, 10);
    const res = cutOpeningInLineWall(doc, f1.id, door.id, { x: 1900, y: 0 });
    expect(res.aligned).toBe(false);
    expect(res.reason).toBeTruthy();
    expect(res.doc).toBe(doc);
  });

  it('WALLOPENING ignores walls on hidden or locked layers', () => {
    const { doc, f1, f2 } = lineWallDoc();
    doc.layers = [...doc.layers, { ...doc.layers[0], name: 'HIDDEN-WALL', visible: false }];
    (f2 as { layer: string }).layer = 'HIDDEN-WALL';
    const door = addInsert(doc, 'DOOR-SINGLE-90', 2000, 60, 10);
    const res = cutOpeningInLineWall(doc, f1.id, door.id, { x: 2400, y: 0 });
    // the hidden face is never used as the partner (nor cut)
    expect(res.partnerFound).toBe(false);
    if (res.aligned) expect(res.doc.entities.some((e) => e.id === f2.id)).toBe(true);
  });

  it('ROOMTAG area for LINE walls stays the same after an opening is cut', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const L = (a: [number, number], b: [number, number]): CadEntity => ({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } });
    // inner face rectangle 4000 x 3000 inside an outer face 150 mm away
    doc.entities.push(
      L([0, 0], [4000, 0]), L([4000, 0], [4000, 3000]), L([4000, 3000], [0, 3000]), L([0, 3000], [0, 0]),
      L([-150, -150], [4150, -150]), L([4150, -150], [4150, 3150]), L([4150, 3150], [-150, 3150]), L([-150, 3150], [-150, -150]),
    );
    const before = createRoomAreaTag(doc, { x: 2000, y: 1500 }).area;
    expect(before).toBeCloseTo(12, 6);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, -75, 10);
    const cut = cutOpeningInLineWall(doc, doc.entities[0].id, door.id, { x: 1900, y: 0 });
    expect(cut.aligned).toBe(true);
    expect(cut.partnerFound).toBe(true);
    const after = createRoomAreaTag(cut.doc, { x: 2000, y: 1500 }).area;
    expect(after).toBeCloseTo(before, 6);
  });

  it('ROOMTAG takes typed x,y as a point inside the room, not as a room name', () => {
    const doc = createBlankDocument('Room', 'mm');
    doc.entities.push({ ...makeBaseProps(doc), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 3000 }, { x: 0, y: 3000 }] } as CadEntity);
    const st = startCommand('ROOMTAG', doc, new Set()).nextState!;
    const r = handleCommandInput(st, '1500,1500', doc, null, 5);
    expect(r.docPatch).toBeDefined();
    expect(r.nextState?.pendingText).not.toBe('1500,1500');
  });

  it('AUTOWIRENUM adds missing wire-number labels (older drawings) and keeps them in sync', () => {
    let doc = createBlankDocument('Elec', 'mm');
    const f1 = addInsert(doc, 'ELEC-FUSE', 0, 0);
    const h1 = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    doc = connectBlockPinsWithWire(doc, { insertId: f1.id, pinId: '2' }, { insertId: h1.id, pinId: 'X1' }).doc;
    const oldLabel = doc.wireNets![0].labelEntityId!;
    // simulate an older drawing: no label entity, no labelEntityId
    doc = { ...doc, entities: doc.entities.filter((e) => e.id !== oldLabel), wireNets: doc.wireNets!.map((n) => ({ ...n, labelEntityId: undefined })) };
    const res = autoNumberWireNets(doc).doc;
    const net = res.wireNets![0];
    const label = res.entities.find((e) => e.id === net.labelEntityId) as TextEntity;
    expect(label?.text).toBe('W001');
  });

  it('duplicate designators after COPY are detected and fixed', () => {
    const doc = createBlankDocument('Elec', 'mm');
    const a = addInsert(doc, 'ELEC-LAMP-PILOT', 0, 0);
    const b = addInsert(doc, 'ELEC-LAMP-PILOT', 50, 0);
    const c = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    a.attributes = { TAG: 'H1' };
    b.attributes = { TAG: 'H1' }; // copied
    c.attributes = { TAG: 'H?' }; // never designated
    expect(findDuplicateDesignators(doc)).toEqual(['H1']);
    const fixed = fixComponentDesignators(doc);
    expect(fixed.changed).toBe(2);
    const tags = fixed.doc.entities.filter((e): e is InsertEntity => e.type === 'insert').map((e) => e.attributes?.TAG);
    expect(tags).toEqual(['H1', 'H2', 'H3']);
    expect(findDuplicateDesignators(fixed.doc)).toEqual([]);
  });

  it('WIRECONNECT never picks pins of symbols on hidden layers', () => {
    const doc = createBlankDocument('Elec', 'mm');
    doc.layers = [...doc.layers, { ...doc.layers[0], name: 'OFF', visible: false }];
    const h = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    (h as { layer: string }).layer = 'OFF';
    const p = resolveBlockPinWorldPosition(doc, { insertId: h.id, pinId: 'X1' }, true)!.point;
    const st = startCommand('WIRECONNECT', doc, new Set()).nextState!;
    const r = handleCommandPoint(st, p, doc, 2);
    expect(r.nextState?.step ?? 0).toBe(0);
  });

  it('ROOMTAG is continuous and accepts a typed room name', () => {
    const doc = createBlankDocument('Room', 'mm');
    doc.entities.push({
      ...makeBaseProps(doc),
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 3000, y: 0 },
        { x: 3000, y: 3000 },
        { x: 0, y: 3000 },
      ],
    } as CadEntity);
    let st = startCommand('ROOMTAG', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'Kitchen', doc, null, 5).nextState!;
    expect(st.pendingText).toBe('Kitchen');
    const r = handleCommandPoint(st, { x: 1500, y: 1500 }, doc, 5);
    const after = r.docPatch!(doc);
    expect(after.entities.some((e) => e.type === 'text' && e.text === 'Kitchen')).toBe(true);
    expect(r.nextState?.name).toBe('ROOMTAG');
    expect(handleCommandInput(r.nextState!, '', after, null, 5).nextState).toBeNull();
  });

  // ---- council round 2 regressions ----

  const lineAt = (doc: CadDocument, x1: number, y1: number, x2: number, y2: number): LineEntity => {
    const l = { ...makeBaseProps(doc), id: createId(), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } } as LineEntity;
    doc.entities.push(l);
    return l;
  };

  it('furniture touching two walls never counts as a wall opening (ROOMTAG area unchanged)', () => {
    const doc = createBlankDocument('Bath', 'mm');
    lineAt(doc, 0, 0, 4000, 0);
    lineAt(doc, 4000, 0, 4000, 3000);
    lineAt(doc, 4000, 3000, 0, 3000);
    lineAt(doc, 0, 3000, 0, 0);
    lineAt(doc, 1700, 0, 1700, 700); // alcove partition
    const before = createRoomAreaTag(doc, { x: 3000, y: 2500 }).area;
    expect(before).toBeCloseTo(12, 6);
    addInsert(doc, 'PLUMB-BATHTUB', 0, 0, 10); // 1700×750 library bathtub in the corner
    expect(createRoomAreaTag(doc, { x: 3000, y: 2500 }).area).toBeCloseTo(before, 6);
  });

  it('ROOMTAG: a library column still reduces the room area and a user block of walls still bounds the room', () => {
    const doc = createBlankDocument('Columns', 'mm');
    lineAt(doc, 0, 0, 4000, 0);
    lineAt(doc, 4000, 0, 4000, 3000);
    lineAt(doc, 4000, 3000, 0, 3000);
    lineAt(doc, 0, 3000, 0, 0);
    addInsert(doc, 'ARCH-COLUMN-SQ', 2000, 1500, 10); // 300×300 column
    expect(createRoomAreaTag(doc, { x: 1000, y: 500 }).area).toBeCloseTo(12 - 0.09, 6);
    // walls imported inside a (non-library) block: the partition splits the room
    doc.blocks.PARTITION = {
      name: 'PARTITION',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...makeBaseProps(doc), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: 3000 } } as CadEntity],
    };
    doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'insert', blockName: 'PARTITION', position: { x: 1000, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as InsertEntity);
    expect(createRoomAreaTag(doc, { x: 500, y: 500 }).area).toBeCloseTo(3, 6);
  });

  it('WALLOPENING asks for the other face when the door sits off the picked face and the only partner is on the other side', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const f1 = lineAt(doc, 0, 0, 12000, 0);
    lineAt(doc, 0, 150, 12000, 150);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, -75, 10); // drawn on the wrong side of the face
    const res = cutOpeningInLineWall(doc, f1.id, door.id, { x: 1900, y: 0 });
    expect(res.ambiguous).toBe(true);
    expect(res.doc).toBe(doc);
  });

  it('ROOMTAG keeps bridging a LINE-wall opening after a DXF round trip lost the jamb tags', () => {
    const doc = createBlankDocument('Lines', 'mm');
    lineAt(doc, 0, 0, 4000, 0); lineAt(doc, 4000, 0, 4000, 3000); lineAt(doc, 4000, 3000, 0, 3000); lineAt(doc, 0, 3000, 0, 0);
    lineAt(doc, -150, -150, 4150, -150); lineAt(doc, 4150, -150, 4150, 3150); lineAt(doc, 4150, 3150, -150, 3150); lineAt(doc, -150, 3150, -150, -150);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, -75, 10);
    const cut = cutOpeningInLineWall(doc, doc.entities[0].id, door.id, { x: 1900, y: 0 });
    expect(cut.aligned).toBe(true);
    const untagged = { ...cut.doc, entities: cut.doc.entities.map((e) => (e.type === 'line' && e.wallJamb ? { ...e, wallJamb: undefined } : e)) };
    expect(createRoomAreaTag(untagged, { x: 2000, y: 1500 }).area).toBeCloseTo(12, 6);
  });

  it('WALLOPENING LINE cut uses the face on the door side, never a guide line on the other side', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const f1 = lineAt(doc, 0, 0, 12000, 0);
    const f2 = lineAt(doc, 0, 150, 12000, 150);
    const guide = lineAt(doc, 0, -30, 12000, -30);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, 75, 10); // centred in the wall
    const res = cutOpeningInLineWall(doc, f1.id, door.id, { x: 1900, y: 0 });
    expect(res.aligned).toBe(true);
    expect(res.partnerFound).toBe(true);
    expect(res.doc.entities.find((e) => e.id === guide.id)).toEqual(guide); // untouched
    expect(res.doc.entities.some((e) => e.id === f2.id)).toBe(false); // the real face was broken
    const jambs = res.doc.entities.filter((e): e is LineEntity => e.type === 'line' && Boolean(e.wallJamb));
    expect(jambs).toHaveLength(2);
    expect(jambs.every((j) => Math.abs(Math.abs(j.p2.y - j.p1.y) - 150) < 1e-6)).toBe(true);
  });

  it('WALLOPENING asks for the other face when the door sits on a line with parallel lines on both sides', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const f1 = lineAt(doc, 0, 0, 12000, 0);
    const f2 = lineAt(doc, 0, 150, 12000, 150);
    const guide = lineAt(doc, 0, -30, 12000, -30);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, 0, 10);
    const amb = cutOpeningInLineWall(doc, f1.id, door.id, { x: 1900, y: 0 });
    expect(amb.ambiguous).toBe(true);
    expect(amb.doc).toBe(doc);
    // the command turns that into a pick of the other face
    const st = startCommand('WALLOPENING', doc, new Set([door.id, f1.id]));
    expect(st.nextState?.mode).toBe('PARTNER');
    const pick = handleCommandPoint(st.nextState!, { x: 4000, y: 150 }, doc, 20);
    const after = pick.docPatch!(doc);
    expect(after.entities.find((e) => e.id === guide.id)).toEqual(guide);
    expect(after.entities.some((e) => e.id === f2.id)).toBe(false);
  });

  it('WALLOPENING prefers the wall face that spans the opening over a short sill line in between', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const f1 = lineAt(doc, 0, 0, 12000, 0);
    const f2 = lineAt(doc, 0, 150, 12000, 150);
    const sill = lineAt(doc, 1800, 40, 2100, 40);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, 75, 10);
    const res = cutOpeningInLineWall(doc, f1.id, door.id, { x: 1900, y: 0 });
    expect(res.aligned).toBe(true);
    expect(res.doc.entities.find((e) => e.id === sill.id)).toEqual(sill);
    expect(res.doc.entities.some((e) => e.id === f2.id)).toBe(false);
  });

  it('ROOMTAG still measures a LINE-wall room after the door of a cut opening is deleted', () => {
    const doc = createBlankDocument('Lines', 'mm');
    lineAt(doc, 0, 0, 4000, 0); lineAt(doc, 4000, 0, 4000, 3000); lineAt(doc, 4000, 3000, 0, 3000); lineAt(doc, 0, 3000, 0, 0);
    lineAt(doc, -150, -150, 4150, -150); lineAt(doc, 4150, -150, 4150, 3150); lineAt(doc, 4150, 3150, -150, 3150); lineAt(doc, -150, 3150, -150, -150);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, -75, 10);
    const cut = cutOpeningInLineWall(doc, doc.entities[0].id, door.id, { x: 1900, y: 0 });
    const noDoor = { ...cut.doc, entities: cut.doc.entities.filter((e) => e.id !== door.id) };
    expect(createRoomAreaTag(noDoor, { x: 2000, y: 1500 }).area).toBeCloseTo(12, 6);
  });

  it('MLINE opening: refused when the door is wider than the wall piece; centred on a top-justified wall', () => {
    const doc = createBlankDocument('Short', 'mm');
    const short = { ...makeBaseProps(doc), id: createId(), type: 'mline', points: [{ x: 0, y: 0 }, { x: 600, y: 0 }], width: 150, justification: 'zero', closed: false, caps: true } as MLineEntity;
    doc.entities.push(short);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 0, 0, 10);
    const r = insertSmartWallOpening(doc, short.id, door.id);
    expect(r.aligned).toBe(false);
    expect(r.reason).toContain('wider');

    const d2 = createBlankDocument('Top', 'mm');
    const top = { ...makeBaseProps(d2), id: createId(), type: 'mline', points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }], width: 150, justification: 'top', closed: false, caps: true } as MLineEntity;
    d2.entities.push(top);
    const door2 = addInsert(d2, 'DOOR-SINGLE-90', 1000, -40, 10);
    const r2 = insertSmartWallOpening(d2, top.id, door2.id);
    expect(r2.aligned).toBe(true);
    const placed = r2.doc.entities.find((e) => e.id === door2.id) as InsertEntity;
    const segs = computeMLineOutlineSegments(top);
    const faceYs = [...new Set(segs.flatMap(([a, b]) => (Math.abs(a.y - b.y) < 1e-9 ? [Number(a.y.toFixed(6))] : [])))];
    const mid = (Math.min(...faceYs) + Math.max(...faceYs)) / 2;
    expect(currentOpeningCenter(placed, r2.doc).y).toBeCloseTo(mid, 6);
  });

  it('WALLOPENING never moves a door on a locked layer', () => {
    const { doc, wall } = mmWallDoc();
    doc.layers = [...doc.layers, { ...doc.layers[0], name: 'LOCKED', locked: true }];
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1000, 30, 10);
    (door as { layer: string }).layer = 'LOCKED';
    const st = startCommand('WALLOPENING', doc, new Set([door.id, wall.id]));
    expect(st.docPatch).toBeUndefined();
    expect(st.logs?.join(' ')).toContain('locked');
    expect(insertSmartWallOpening(doc, wall.id, door.id).aligned).toBe(false);
  });

  it('deleting a component removes its wire polyline and label too (nothing orphaned off the wire list)', () => {
    let doc = createBlankDocument('Elec', 'mm');
    const f1 = addInsert(doc, 'ELEC-FUSE', 0, 0);
    const h1 = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    doc = connectBlockPinsWithWire(doc, { insertId: f1.id, pinId: '2' }, { insertId: h1.id, pinId: 'X1' }).doc;
    const net = doc.wireNets![0];
    const res = rerouteConnectedWires({ ...doc, entities: doc.entities.filter((e) => e.id !== h1.id) });
    const after = res.doc;
    expect(after.wireNets).toHaveLength(0);
    expect(after.entities.some((e) => e.id === net.entityId || e.id === net.labelEntityId)).toBe(false);
    expect(res.removedWithComponentCount).toBe(1);
    // erasing only the wire itself is not "removed with a component" (no misleading warning)
    const wireOnly = rerouteConnectedWires({ ...doc, entities: doc.entities.filter((e) => e.id !== net.entityId) });
    expect(wireOnly.prunedCount).toBe(1);
    expect(wireOnly.removedWithComponentCount).toBe(0);
  });

  it('wire stubs are 2–12 mm in real size, also in a metre drawing', () => {
    let doc = createBlankDocument('Elec', 'm');
    const a = addInsert(doc, 'ELEC-LAMP-PILOT', 0, 0, 0.001);
    const b = addInsert(doc, 'ELEC-LAMP-PILOT', 0.1, 0.05, 0.001);
    doc = connectBlockPinsWithWire(doc, { insertId: a.id, pinId: 'X2' }, { insertId: b.id, pinId: 'X1' }).doc;
    const wire = doc.entities.find((e) => e.id === doc.wireNets![0].entityId) as { vertices: Array<{ x: number; y: number }> };
    const v = wire.vertices;
    expect(Math.hypot(v[1].x - v[0].x, v[1].y - v[0].y)).toBeLessThanOrEqual(0.012 + 1e-12);
    expect(Math.hypot(v[1].x - v[0].x, v[1].y - v[0].y)).toBeGreaterThanOrEqual(0.002 - 1e-12);
    expect(v[1].x).toBeGreaterThan(v[0].x);
    const xs = v.map((p) => p.x);
    expect(Math.min(...xs)).toBeGreaterThan(-0.02);
    expect(Math.max(...xs)).toBeLessThan(0.14);
  });

  it('only real doors/windows count as openings (a wardrobe "with doors" or OUTDOOR-BENCH does not)', () => {
    const doc = createBlankDocument('Plan', 'mm');
    const ward = addInsert(doc, 'FURN-WARDROBE', 0, 0, 10);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 0, 0, 10);
    const win = addInsert(doc, 'WINDOW-120', 0, 0, 10);
    const slide = addInsert(doc, 'ARCH-DOOR-SLIDING', 0, 0, 10);
    doc.blocks['OUTDOOR-BENCH'] = { name: 'OUTDOOR-BENCH', basePoint: { x: 0, y: 0 }, entities: [] };
    const bench = { ...door, id: createId(), blockName: 'OUTDOOR-BENCH' } as InsertEntity;
    doc.entities.push(bench);
    expect(isOpeningSymbol(doc, ward)).toBe(false);
    expect(isOpeningSymbol(doc, bench)).toBe(false);
    expect(isOpeningSymbol(doc, door)).toBe(true);
    expect(isOpeningSymbol(doc, win)).toBe(true);
    expect(isOpeningSymbol(doc, slide)).toBe(true);
  });

  it('ROOMTAG noun-first: a selected L-shaped room outline with a column is tagged with its name and net area', () => {
    const doc = createBlankDocument('Room', 'mm');
    const outline = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 3000 }, { x: 3000, y: 3000 }, { x: 3000, y: 5000 }, { x: 0, y: 5000 }] } as CadEntity;
    const column = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 1000, y: 1000 }, { x: 1300, y: 1000 }, { x: 1300, y: 1300 }, { x: 1000, y: 1300 }] } as CadEntity;
    doc.entities.push(outline, column);
    const st = startCommand('ROOMTAG', doc, new Set([outline.id]));
    expect(st.docPatch).toBeUndefined();
    expect(st.nextState?.mode).toBe('NAME');
    const r = handleCommandInput(st.nextState!, 'Kitchen', doc, null, 5);
    const after = r.docPatch!(doc);
    const texts = after.entities.filter((e): e is TextEntity => e.type === 'text').map((t) => t.text);
    expect(texts).toContain('Kitchen');
    expect(texts).toContain('23.91 m²');
    expect(r.nextState?.mode).toBe('PICK');
  });

  it('Wire List table is placed where the user clicks, with a ghost that follows the cursor', () => {
    let doc = createBlankDocument('Elec', 'mm');
    const f1 = addInsert(doc, 'ELEC-FUSE', 0, 0);
    const h1 = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    doc = connectBlockPinsWithWire(doc, { insertId: f1.id, pinId: '2' }, { insertId: h1.id, pinId: 'X1' }).doc;
    const st = createWireTablePlacementState();
    const ghost = computeSymbolDomainPreview(st, { x: 300, y: -200 }, doc);
    expect(ghost?.entities[0]).toMatchObject({ type: 'table', position: { x: 300, y: -200 } });
    const r = handleCommandPoint(st, { x: 500, y: 400 }, doc, 2);
    const after = r.docPatch!(doc);
    const tbl = after.entities.find((e) => e.type === 'table') as { position: { x: number; y: number }; cells: string[][] } | undefined;
    expect(tbl?.position).toEqual({ x: 500, y: 400 });
    expect(r.nextState).toBeNull();
    expect(handleCommandInput(st, '', doc, null, 2).nextState).toBeNull(); // Enter/Esc = not placed
  });

  it('WALLOPENING: clicking a wall right next to a non-door symbol picks the wall', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const f1 = lineAt(doc, 0, 0, 12000, 0);
    lineAt(doc, 0, 150, 12000, 150);
    addInsert(doc, 'SOFA-3SEAT', 1000, 160, 10);
    const st = startCommand('WALLOPENING', doc, new Set()).nextState!;
    const r = handleCommandPoint(st, { x: 1500, y: 2 }, doc, 40);
    expect(r.nextState?.mode).toBe('DOOR');
    expect(r.nextState?.entityIds).toEqual([f1.id]);
  });

  it('WALLOPENING PARTNER step cuts exactly the face line the user clicked; a perpendicular line is refused', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const f1 = lineAt(doc, 0, 0, 12000, 0);
    const f2 = lineAt(doc, 0, 150, 12000, 150);
    const guide = lineAt(doc, 0, -30, 12000, -30);
    const cross = lineAt(doc, 3000, -400, 3000, 400);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, 0, 10);
    const st = startCommand('WALLOPENING', doc, new Set([door.id, f1.id])).nextState!;
    expect(st.mode).toBe('PARTNER');
    const bad = handleCommandPoint(st, { x: 3000, y: 300 }, doc, 20);
    expect(bad.docPatch).toBeUndefined();
    expect(bad.nextState?.mode).toBe('PARTNER');
    expect(bad.logs?.[0]).toContain('not a parallel wall face');
    // the user may also pick the guide on purpose: then only the guide is cut, never f2
    const g = handleCommandPoint(st, { x: 6000, y: -30 }, doc, 20).docPatch!(doc);
    expect(g.entities.some((e) => e.id === guide.id)).toBe(false);
    expect(g.entities.find((e) => e.id === f2.id)).toEqual(f2);
    expect(g.entities.find((e) => e.id === cross.id)).toEqual(cross);
  });

  it('WALLOPENING asks instead of guessing when several full-length lines could be the other face', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const f1 = lineAt(doc, 0, 0, 12000, 0);
    lineAt(doc, 0, 35, 12000, 35); // full-length guide inside the wall
    lineAt(doc, 0, 150, 12000, 150);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, 75, 10);
    const res = cutOpeningInLineWall(doc, f1.id, door.id, { x: 1900, y: 0 });
    expect(res.ambiguous).toBe(true);
    expect(res.reason).toContain('Several parallel lines');
  });

  it('WALLOPENING: a slightly angled other face gets jambs that end exactly on it (no open corners)', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const f1 = lineAt(doc, 0, 0, 5000, 0);
    lineAt(doc, 0, 150, 5000, 175);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, 75, 10);
    const res = cutOpeningInLineWall(doc, f1.id, door.id, { x: 1900, y: 0 });
    expect(res.aligned).toBe(true);
    const onPartner = (p: { x: number; y: number }) => Math.abs(p.y - (150 + (25 * p.x) / 5000)) < 1e-6;
    const jambs = res.doc.entities.filter((e): e is LineEntity => e.type === 'line' && Boolean(e.wallJamb));
    expect(jambs).toHaveLength(2);
    expect(jambs.every((j) => onPartner(j.p2) && Math.abs(j.p1.y) < 1e-9 && Math.abs(j.p1.x - j.p2.x) < 1e-9)).toBe(true);
    // the cut ends of the partner coincide with the jamb ends
    const partnerPieces = res.doc.entities.filter((e): e is LineEntity => e.type === 'line' && !e.wallJamb && e.id !== f1.id && (onPartner(e.p1) && onPartner(e.p2)));
    const pieceEnds = partnerPieces.flatMap((l) => [l.p1, l.p2]);
    for (const j of jambs) expect(pieceEnds.some((q) => Math.hypot(q.x - j.p2.x, q.y - j.p2.y) < 1e-6)).toBe(true);
    expect(isInsertInLineWallOpening(res.doc, door.id)).toBe(true);
  });

  it('WALLOPENING noun-first keeps the "click the other face" step when the face is unclear', () => {
    const doc = createBlankDocument('Lines', 'mm');
    lineAt(doc, 0, 0, 12000, 0);
    lineAt(doc, 0, 150, 12000, 150);
    lineAt(doc, 0, -30, 12000, -30);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, 0, 10);
    const st = startCommand('WALLOPENING', doc, new Set([door.id]));
    // the wall was found automatically: first the wall face, then (lines on both sides) the other face
    expect(st.nextState?.mode).toBe('WALL');
    expect(st.nextState?.step).toBe(1);
    const face = handleCommandPoint(st.nextState!, { x: 4000, y: 0 }, doc, 10);
    expect(face.nextState?.mode).toBe('PARTNER');
  });

  it('WALLOPENING wall-first: a click inside the door swing (not on its lines) picks the door', () => {
    const { doc, wall } = mmWallDoc();
    const door = addInsert(doc, 'DOOR-SINGLE-90', 2000, 0, 10);
    const st = startCommand('WALLOPENING', doc, new Set()).nextState!;
    const w = handleCommandPoint(st, { x: 4000, y: 75 }, doc, 20);
    expect(w.nextState?.mode).toBe('DOOR');
    const c = currentOpeningCenter(door, doc);
    const bb = entityBBoxOf(door, doc);
    const inside = { x: c.x, y: (bb.minY + bb.maxY) / 2 };
    const r = handleCommandPoint(w.nextState!, inside, doc, 1);
    expect(r.docPatch).toBeDefined();
    const after = r.docPatch!(doc).entities.find((e) => e.id === wall.id) as MLineEntity;
    expect(after.openings?.[0]?.insertId).toBe(door.id);
  });

  it('MLINE: the wall leg the user clicked is used; MOVE into the corner keeps the old opening', () => {
    const doc = createBlankDocument('L', 'mm');
    const wall = { ...makeBaseProps(doc), id: createId(), type: 'mline', points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }], width: 150, justification: 'zero', closed: false, caps: true } as MLineEntity;
    doc.entities.push(wall);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 3800, 700, 10);
    expect((insertSmartWallOpening(doc, wall.id, door.id).doc.entities.find((e) => e.id === wall.id) as MLineEntity).openings?.[0].segmentIndex).toBe(0);
    const picked = insertSmartWallOpening(doc, wall.id, door.id, undefined, { x: 5000, y: 2000 });
    expect(picked.aligned).toBe(true);
    const leg = (picked.doc.entities.find((e) => e.id === wall.id) as MLineEntity).openings![0];
    expect(leg.segmentIndex).toBe(1);

    // straight wall with a corner: moving the door into the corner keeps the previous opening
    const d2 = createBlankDocument('L2', 'mm');
    const w2 = { ...makeBaseProps(d2), id: createId(), type: 'mline', points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }], width: 150, justification: 'zero', closed: false, caps: true } as MLineEntity;
    d2.entities.push(w2);
    const door2 = addInsert(d2, 'DOOR-SINGLE-90', 3550, 0, 10); // opening 3550–4450, corner clear to 4925
    const cut = insertSmartWallOpening(d2, w2.id, door2.id).doc;
    const before = (cut.entities.find((e) => e.id === w2.id) as MLineEntity).openings![0];
    const moveBy = (dx: number) => ({ ...cut, entities: cut.entities.map((e) => (e.id === door2.id && e.type === 'insert' ? { ...e, position: { x: e.position.x + dx, y: e.position.y } } : e)) });
    // partly into the corner: the old hole (still on the door) stays
    const healed = healSmartWallOpenings(moveBy(600));
    expect(healed.blockedCount).toBe(1);
    expect(healed.blocked).toEqual([{ insertId: door2.id, wallId: w2.id }]);
    expect((healed.doc.entities.find((e) => e.id === w2.id) as MLineEntity).openings![0]).toEqual(before);
    // the wall start dragged through the door: never a stray hole beside the door — the opening closes
    const dragged = { ...cut, entities: cut.entities.map((e) => (e.id === w2.id && e.type === 'mline' ? { ...e, points: [{ x: 3800, y: 0 }, ...e.points.slice(1)] } : e)) };
    const hd = healSmartWallOpenings(dragged);
    expect(hd.closedBlocked).toBe(1);
    expect((hd.doc.entities.find((e) => e.id === w2.id) as MLineEntity).openings ?? []).toHaveLength(0);
    // a normal move still follows the door
    const h2 = healSmartWallOpenings(moveBy(-1000));
    expect(h2.blockedCount).toBe(0);
    expect((h2.doc.entities.find((e) => e.id === w2.id) as MLineEntity).openings![0].offsetAlong).toBeCloseTo(before.offsetAlong - 1000, 6);
  });

  it('WALLOPENING on the wrong piece of a split LINE wall explains instead of claiming the opening exists', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const a = lineAt(doc, 0, 0, 3000, 0);
    lineAt(doc, 3000, 0, 8000, 0);
    lineAt(doc, 0, 150, 8000, 150);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 4500, 75, 10);
    const r = cutOpeningInLineWall(doc, a.id, door.id, { x: 1000, y: 0 });
    expect(r.alreadyOpen).toBeFalsy();
    expect(r.reason).toContain('past the end of this wall line');
  });

  it('ROOMTAG noun-first never tags a different area when a wall line splits the selected outline', () => {
    const doc = createBlankDocument('Split', 'mm');
    const outline = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }] } as CadEntity;
    doc.entities.push(outline);
    lineAt(doc, 2100, 0, 2100, 3000);
    const st = startCommand('ROOMTAG', doc, new Set([outline.id])).nextState!;
    const r = handleCommandInput(st, 'Office', doc, null, 2);
    expect(r.docPatch).toBeUndefined();
    expect(r.logs?.[0]).toContain('more than one area');
  });

  it('WIRECONNECT: the pin lit under the cursor is the pin a click there connects (also over the symbol body)', () => {
    const doc = createBlankDocument('Elec', 'mm');
    doc.camera = { ...doc.camera, zoom: 1 };
    addInsert(doc, 'ELEC-FUSE', 0, 0);
    addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    const st = startCommand('WIRECONNECT', doc, new Set()).nextState!;
    let hits = 0;
    for (const cur of [{ x: 104, y: 3 }, { x: 116, y: 1 }, { x: 96, y: -2 }]) {
      const click = handleCommandPoint(st, cur, doc, 10);
      const prev = computeSymbolDomainPreview(st, cur, doc);
      if (click.nextState?.step !== 1) {
        expect(prev?.entities ?? []).toHaveLength(0);
        continue;
      }
      const marker = prev!.entities[0] as CadEntity & { center: { x: number; y: number } };
      expect(marker.center.x).toBeCloseTo(click.nextState.points[0].x, 9);
      expect(marker.center.y).toBeCloseTo(click.nextState.points[0].y, 9);
      hits++;
    }
    expect(hits).toBeGreaterThanOrEqual(2);
  });

  it('PLACEBLOCK: an OSNAP click onto an identical stamp from an earlier session is skipped too', () => {
    const doc = createBlankDocument('Elec', 'mm');
    const lamp = sym('ELEC-LAMP-PILOT');
    const first = createPlaceBlockCommandState(lamp.block.name, 1, 1, 0, lamp.block);
    const d1 = handleCommandPoint(first, { x: 10, y: 10 }, doc, 2).docPatch!(doc);
    const fresh = createPlaceBlockCommandState(lamp.block.name, 1, 1, 0, lamp.block);
    const snapped = { endSnap: { point: { x: 10, y: 10 }, kind: 'insertion', label: 'Insertion', guides: [] } } as unknown as CommandPointMeta;
    const r = handleCommandPoint(fresh, { x: 10, y: 10 }, d1, 2, snapped);
    expect(r.docPatch).toBeUndefined();
    expect(r.logs?.[0]).toContain('Skipped');
  });

  it('WALLOPENING door-first asks for wall face then other face when several parallel lines exist, cuts inner cavity lines, and leaves outside guides untouched', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const outsideGuide = lineAt(doc, 0, -30, 12000, -30);
    const f1 = lineAt(doc, 0, 0, 12000, 0);
    const inner = lineAt(doc, 0, 35, 12000, 35);
    const f2 = lineAt(doc, 0, 150, 12000, 150);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, 20, 10);
    const st = startCommand('WALLOPENING', doc, new Set([door.id]));
    expect(st.docPatch).toBeUndefined();
    expect(st.nextState?.mode).toBe('WALL');
    const face = handleCommandPoint(st.nextState!, { x: 4000, y: 0 }, doc, 10);
    expect(face.docPatch).toBeUndefined();
    expect(face.nextState?.mode).toBe('PARTNER');
    const after = handleCommandPoint(face.nextState!, { x: 4000, y: 150 }, doc, 10).docPatch!(doc);
    // Outside guide stays completely untouched
    expect(after.entities.find((e) => e.id === outsideGuide.id)).toEqual(outsideGuide);
    // Both picked faces AND the inner parallel wall line at y=35 are cut cleanly across the opening
    expect(after.entities.some((e) => e.id === f1.id)).toBe(false);
    expect(after.entities.some((e) => e.id === f2.id)).toBe(false);
    expect(after.entities.some((e) => e.id === inner.id)).toBe(false);
    const innerPieces = after.entities.filter((e): e is LineEntity => e.type === 'line' && !e.wallJamb && Math.abs(e.p1.y - 35) < 1e-6 && Math.abs(e.p2.y - 35) < 1e-6);
    expect(innerPieces).toHaveLength(2);
    // the same in the verb-first door click
    const v = handleCommandPoint(startCommand('WALLOPENING', doc, new Set()).nextState!, currentOpeningCenter(door, doc), doc, 1);
    expect(v.docPatch).toBeUndefined();
    expect(v.nextState?.mode).toBe('WALL');
  });

  it('WALLOPENING other-face step on an L-shaped PLINE uses only the clicked leg', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const f1 = lineAt(doc, 0, 0, 12000, 0);
    lineAt(doc, 0, -30, 12000, -30);
    const l = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: false, vertices: [{ x: 0, y: 150 }, { x: 12000, y: 150 }, { x: 12000, y: 3000 }] } as CadEntity;
    doc.entities.push(l);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, 0, 10);
    const st = startCommand('WALLOPENING', doc, new Set([door.id, f1.id])).nextState!;
    expect(st.mode).toBe('PARTNER');
    const perp = handleCommandPoint(st, { x: 12000, y: 1000 }, doc, 10);
    expect(perp.docPatch).toBeUndefined();
    expect(perp.nextState?.mode).toBe('PARTNER');
    expect(handleCommandPoint(st, { x: 5000, y: 150 }, doc, 10).docPatch).toBeDefined();
  });

  it('MLINE: a click on the outer face of the other leg at a mitred corner picks that leg', () => {
    const doc = createBlankDocument('L', 'mm');
    const wall = { ...makeBaseProps(doc), id: createId(), type: 'mline', points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }], width: 150, justification: 'zero', closed: false, caps: true } as MLineEntity;
    doc.entities.push(wall);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 3800, 700, 10);
    const r = insertSmartWallOpening(doc, wall.id, door.id, undefined, { x: 5075, y: -50 });
    expect(r.aligned).toBe(true);
    expect((r.doc.entities.find((e) => e.id === wall.id) as MLineEntity).openings![0].segmentIndex).toBe(1);
  });

  it('ROOMTAG: a partition drawn across a room polyline splits it (click → part area; noun-first → guidance)', () => {
    const doc = createBlankDocument('Split', 'mm');
    const outline = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 4000 }, { x: 0, y: 4000 }] } as CadEntity;
    doc.entities.push(outline);
    lineAt(doc, 9000, 0, 9000, 4000);
    expect(createRoomAreaTag(doc, { x: 3000, y: 2000 }).area).toBeCloseTo(36, 6);
    expect(createRoomAreaTag(doc, { x: 9500, y: 2000 }).area).toBeCloseTo(4, 6);
    const st = startCommand('ROOMTAG', doc, new Set([outline.id])).nextState!;
    expect(handleCommandInput(st, 'Hall', doc, null, 2).docPatch).toBeUndefined();
    // a line 250 mm inside one wall is a wall face (wall thickness), not a room: the outline tags gross
    const d2 = createBlankDocument('Face', 'mm');
    const o2 = { ...outline, id: createId() };
    d2.entities.push(o2);
    lineAt(d2, 9750, 0, 9750, 4000);
    const r2 = handleCommandInput(startCommand('ROOMTAG', d2, new Set([o2.id])).nextState!, 'Hall', d2, null, 2);
    expect(r2.logs?.[0]).toContain('gross');
  });

  it('palette Size % rescales the symbol on the cursor, keeping rotation, flip and stamps placed', () => {
    const lamp = sym('ELEC-LAMP-PILOT');
    const st = { ...createPlaceBlockCommandState(lamp.block.name, -10, 10, 90, lamp.block), step: 3 };
    const r = rescalePlaceBlockState(st, 1.5);
    expect(r.numbers).toEqual([-15, 15, 90]);
    expect(r.step).toBe(3);
    expect(r.pendingText).toBe(lamp.block.name);
    // an absolute size from the palette replaces a typed S scale (flip kept)
    expect(rescalePlaceBlockState({ ...st, numbers: [-20, 20, 90] }, { scale: 15 }).numbers).toEqual([-15, 15, 90]);
  });

  it('WIRECONNECT pin highlight uses the zoom of the view under the cursor (split viewports)', () => {
    const doc = createBlankDocument('Elec', 'mm');
    doc.camera = { ...doc.camera, zoom: 1 };
    const h1 = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    const st = startCommand('WIRECONNECT', doc, new Set()).nextState!;
    const x1 = resolveBlockPinWorldPosition(doc, { insertId: h1.id, pinId: 'X1' })!.point;
    const cur = { x: x1.x - 60, y: x1.y };
    const click = handleCommandPoint(st, cur, doc, 10 / 0.1); // pane zoomed out to 0.1
    expect(click.nextState?.step).toBe(1);
    const prev = computeSymbolDomainPreview(st, cur, doc, 0.1)!;
    const marker = prev.entities[0] as CadEntity & { center: { x: number; y: number } };
    expect(marker.center).toEqual(click.nextState!.points[0]);
  });

  it('ROOMTAG never stacks a second tag in a room that is already tagged', () => {
    const doc = createBlankDocument('Room', 'mm');
    lineAt(doc, 0, 0, 4000, 0); lineAt(doc, 4000, 0, 4000, 3000); lineAt(doc, 4000, 3000, 0, 3000); lineAt(doc, 0, 3000, 0, 0);
    const st = startCommand('ROOMTAG', doc, new Set()).nextState!;
    const first = handleCommandPoint(st, { x: 1000, y: 1000 }, doc, 2);
    const d1 = first.docPatch!(doc);
    const again = handleCommandPoint(first.nextState!, { x: 3000, y: 2000 }, d1, 2);
    expect(again.docPatch).toBeUndefined();
    expect(again.logs?.[0]).toContain('already tagged');
  });

  it('ROOMTAG noun-first on an outline drawn on the wall centre lines tags its own (gross) area', () => {
    const doc = createBlankDocument('Gross', 'mm');
    const pts = [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 5000 }, { x: 0, y: 5000 }];
    doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'mline', points: pts, width: 150, justification: 'zero', closed: true, caps: true } as MLineEntity);
    const outline = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: pts.map((p) => ({ ...p })) } as CadEntity;
    doc.entities.push(outline);
    const st = startCommand('ROOMTAG', doc, new Set([outline.id])).nextState!;
    const r = handleCommandInput(st, 'Stue', doc, null, 2);
    expect(r.logs?.[0]).toContain('25.00 m²');
    expect(r.logs?.[0]).toContain('gross');
    const texts = r.docPatch!(doc).entities.filter((e): e is TextEntity => e.type === 'text').map((t) => t.text);
    expect(texts).toEqual(['Stue', '25.00 m²']);
  });

  it('ROOMTAG noun-first measures an outline with an arc along the curve', () => {
    const doc = createBlankDocument('Bay', 'mm');
    const outline = {
      ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 4000, y: 0, bulge: 0.5 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }],
    } as CadEntity;
    doc.entities.push(outline);
    const byClick = createRoomAreaTag(doc, { x: 1000, y: 1500 }).area;
    expect(byClick).toBeGreaterThan(12.2);
    const st = startCommand('ROOMTAG', doc, new Set([outline.id])).nextState!;
    const r = handleCommandInput(st, 'Bay', doc, null, 2);
    expect(r.docPatch).toBeDefined();
    const area = r.docPatch!(doc).entities.filter((e): e is TextEntity => e.type === 'text')[1].text;
    expect(area).toBe(`${byClick.toFixed(2)} m²`);
  });

  it('ROOMTAG / WIRECONNECT say so when their layer is off (the result would be invisible)', () => {
    const doc = createBlankDocument('Room', 'mm');
    lineAt(doc, 0, 0, 4000, 0); lineAt(doc, 4000, 0, 4000, 3000); lineAt(doc, 4000, 3000, 0, 3000); lineAt(doc, 0, 3000, 0, 0);
    doc.layers = [...doc.layers, { name: 'A-ROOM', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true }];
    const st = startCommand('ROOMTAG', doc, new Set()).nextState!;
    expect(handleCommandPoint(st, { x: 1000, y: 1000 }, doc, 2).logs?.[0]).toContain('layer A-ROOM is off');
  });

  it('a WINDOW-120 that lost its wall centre line in a DXF round trip still centres on the built-in centre line', () => {
    const doc = createBlankDocument('Win', 'mm');
    const win = addInsert(doc, 'WINDOW-120', 1000, 0, 10);
    const withCentre = currentOpeningCenter(win, doc);
    const { wallCenterY: _drop, ...stripped } = doc.blocks[win.blockName];
    doc.blocks[win.blockName] = stripped;
    expect(currentOpeningCenter(win, doc)).toEqual(withCentre);
  });

  it('WALLOPENING asks for the wall face also when the door sits on a full-length guide line', () => {
    for (const y of [35, 40]) {
      const doc = createBlankDocument('Lines', 'mm');
      lineAt(doc, 0, 0, 12000, 0);
      lineAt(doc, 0, 35, 12000, 35);
      lineAt(doc, 0, 150, 12000, 150);
      const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, y, 10);
      const st = startCommand('WALLOPENING', doc, new Set([door.id]));
      expect(st.docPatch).toBeUndefined();
      expect(st.nextState?.mode).toBe('WALL');
    }
  });

  it('ROOMTAG: a partition that runs on beyond the room polyline still splits it', () => {
    const doc = createBlankDocument('Split', 'mm');
    const outline = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 4000 }, { x: 0, y: 4000 }] } as CadEntity;
    doc.entities.push(outline);
    lineAt(doc, 9000, -1000, 9000, 9000);
    expect(createRoomAreaTag(doc, { x: 3000, y: 2000 }).area).toBeCloseTo(36, 6);
    const st = startCommand('ROOMTAG', doc, new Set([outline.id])).nextState!;
    expect(handleCommandInput(st, 'Hall', doc, null, 2).docPatch).toBeUndefined();
  });

  it('ROOMTAG recognises its own tags (also on a hidden A-ROOM layer), not plain notes on A-ROOM', () => {
    const doc = createBlankDocument('Room', 'mm');
    lineAt(doc, 0, 0, 4000, 0); lineAt(doc, 4000, 0, 4000, 3000); lineAt(doc, 4000, 3000, 0, 3000); lineAt(doc, 0, 3000, 0, 0);
    const tagged = createRoomAreaTag(doc, { x: 1000, y: 1000 }).doc;
    const hidden = { ...tagged, layers: tagged.layers.map((l) => (l.name === 'A-ROOM' ? { ...l, visible: false } : l)) };
    expect(createRoomAreaTag(hidden, { x: 1000, y: 1000 }, 'ROOM', { skipIfTagged: true }).alreadyTagged).toBe(true);
    const noteOnly = createRoomAreaTag(doc, { x: 1000, y: 1000 }).doc;
    const notes = { ...noteOnly, entities: noteOnly.entities.filter((e) => !(e.type === 'text' && /m²/.test(e.text))) };
    const res = createRoomAreaTag(notes, { x: 1000, y: 1000 }, 'ROOM', { skipIfTagged: true });
    expect(res.alreadyTagged).toBeFalsy();
    expect(res.tagEntity).not.toBeNull();
  });

  it('ROOMTAG noun-first gross outline also works with LINE walls, outer-face outlines and furniture lines inside', () => {
    const rect = (doc: CadDocument, x0: number, y0: number, x1: number, y1: number) => {
      lineAt(doc, x0, y0, x1, y0); lineAt(doc, x1, y0, x1, y1); lineAt(doc, x1, y1, x0, y1); lineAt(doc, x0, y1, x0, y0);
    };
    const outlineOf = (doc: CadDocument, x0: number, y0: number, x1: number, y1: number) => {
      const o = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] } as CadEntity;
      doc.entities.push(o);
      return o;
    };
    // walls as two LINE rectangles (±75 mm), outline on the centre line, a sofa line inside
    const doc = createBlankDocument('Lines', 'mm');
    rect(doc, 75, 75, 4925, 4925);
    rect(doc, -75, -75, 5075, 5075);
    lineAt(doc, 1000, 1000, 2000, 1000);
    const o = outlineOf(doc, 0, 0, 5000, 5000);
    const r = handleCommandInput(startCommand('ROOMTAG', doc, new Set([o.id])).nextState!, 'Stue', doc, null, 2);
    expect(r.logs?.[0]).toContain('25.00 m²');
    // MLINE walls with the outline on the outer faces
    const d2 = createBlankDocument('M', 'mm');
    d2.entities.push({ ...makeBaseProps(d2), id: createId(), type: 'mline', points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 5000 }, { x: 0, y: 5000 }], width: 150, justification: 'zero', closed: true, caps: true } as MLineEntity);
    const o2 = outlineOf(d2, -75, -75, 5075, 5075);
    const r2 = handleCommandInput(startCommand('ROOMTAG', d2, new Set([o2.id])).nextState!, 'Stue', d2, null, 2);
    expect(r2.docPatch).toBeDefined();
    expect(r2.logs?.[0]).toContain('gross');
  });

  it('ROOMTAG noun-first refuses an outline holding a closet (overshoot or T) or an MLINE partition', () => {
    const outlineOf = (doc: CadDocument, x0: number, y0: number, x1: number, y1: number) => {
      const o = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] } as CadEntity;
      doc.entities.push(o);
      return o;
    };
    const tag = (doc: CadDocument, id: string) => handleCommandInput(startCommand('ROOMTAG', doc, new Set([id])).nextState!, 'Stue', doc, null, 2);
    for (const sideEndY of [2900, 3000]) {
      // closet front line + side line overshooting it (2900) or ending on it (3000, T)
      const doc = createBlankDocument('C', 'mm');
      const o = outlineOf(doc, 0, 0, 5000, 4000);
      lineAt(doc, 0, 3000, 1600, 3000);
      lineAt(doc, 1500, 4000, 1500, sideEndY);
      const r = tag(doc, o.id);
      expect(r.docPatch).toBeUndefined();
      expect(r.logs?.[0]).toContain('more than one area');
      expect(createRoomAreaTag(doc, { x: 3000, y: 1500 }).area).toBeCloseTo(18.5, 6);
    }
    // closed MLINE 8000 x 5000 with an MLINE partition at x = 5000, outline on the outer faces
    const d2 = createBlankDocument('M', 'mm');
    d2.entities.push({ ...makeBaseProps(d2), id: createId(), type: 'mline', points: [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 5000 }, { x: 0, y: 5000 }], width: 150, justification: 'zero', closed: true, caps: true } as MLineEntity);
    d2.entities.push({ ...makeBaseProps(d2), id: createId(), type: 'mline', points: [{ x: 5000, y: 0 }, { x: 5000, y: 5000 }], width: 150, justification: 'zero', closed: false, caps: true } as MLineEntity);
    const o2 = outlineOf(d2, -75, -75, 8075, 5075);
    expect(tag(d2, o2.id).docPatch).toBeUndefined();
  });

  it('ROOMTAG noun-first gross outline on the outer faces of LINE walls still tags with a door cut in', () => {
    const doc = createBlankDocument('Lines', 'mm');
    const L = (a: [number, number], c: [number, number]): CadEntity => ({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: c[0], y: c[1] } });
    doc.entities.push(
      L([0, 0], [4000, 0]), L([4000, 0], [4000, 3000]), L([4000, 3000], [0, 3000]), L([0, 3000], [0, 0]),
      L([-150, -150], [4150, -150]), L([4150, -150], [4150, 3150]), L([4150, 3150], [-150, 3150]), L([-150, 3150], [-150, -150]),
    );
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1500, -75, 10);
    const cut = cutOpeningInLineWall(doc, doc.entities[0].id, door.id, { x: 1900, y: 0 });
    expect(cut.partnerFound).toBe(true);
    const d = cut.doc;
    const o = { ...makeBaseProps(d), id: createId(), type: 'polyline', closed: true, vertices: [{ x: -150, y: -150 }, { x: 4150, y: -150 }, { x: 4150, y: 3150 }, { x: -150, y: 3150 }] } as CadEntity;
    d.entities.push(o);
    const r = handleCommandInput(startCommand('ROOMTAG', d, new Set([o.id])).nextState!, 'Stue', d, null, 2);
    expect(r.docPatch).toBeDefined();
    expect(r.logs?.[0]).toContain('gross');
  });

  it('ROOMTAG splits a room polyline at a T-joined corner room, a small shaft and a rectangle partition', () => {
    const mk = () => {
      const doc = createBlankDocument('T', 'mm');
      const o = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 4000 }, { x: 0, y: 4000 }] } as CadEntity;
      doc.entities.push(o);
      return { doc, o };
    };
    const tag = (doc: CadDocument, id: string) => handleCommandInput(startCommand('ROOMTAG', doc, new Set([id])).nextState!, 'Hall', doc, null, 2);
    // corner room by a T: stub (3000,0)->(3000,3000) and (0,2000)->(3000,2000)
    const a = mk();
    lineAt(a.doc, 3000, 0, 3000, 3000);
    lineAt(a.doc, 0, 2000, 3000, 2000);
    expect(tag(a.doc, a.o.id).docPatch).toBeUndefined();
    expect(createRoomAreaTag(a.doc, { x: 1000, y: 1000 }).area).toBeCloseTo(6, 6);
    // a 1 x 1 m shaft in a corner by a T (verb-first click outside it gets 39 m²)
    const s = mk();
    lineAt(s.doc, 1000, 0, 1000, 1500);
    lineAt(s.doc, 0, 1000, 1000, 1000);
    expect(createRoomAreaTag(s.doc, { x: 5000, y: 2000 }).area).toBeCloseTo(39, 6);
    // a thick partition drawn as a closed rectangle wall to wall
    const r = mk();
    r.doc.entities.push({ ...makeBaseProps(r.doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 5000, y: 0 }, { x: 5150, y: 0 }, { x: 5150, y: 4000 }, { x: 5000, y: 4000 }] } as CadEntity);
    expect(tag(r.doc, r.o.id).docPatch).toBeUndefined();
    expect(createRoomAreaTag(r.doc, { x: 2000, y: 2000 }).area).toBeCloseTo(20, 6);
    // a free-standing table rectangle does not split it
    const t = mk();
    t.doc.entities.push({ ...makeBaseProps(t.doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 4000, y: 1000 }, { x: 6000, y: 1000 }, { x: 6000, y: 2000 }, { x: 4000, y: 2000 }] } as CadEntity);
    expect(tag(t.doc, t.o.id).docPatch).toBeDefined();
  });

  it('ROOMTAG noun-first gross outline: two doors, thick walls with a partition, a counter flush on a wall', () => {
    const tagOutline = (doc: CadDocument, v: Array<[number, number]>) => {
      const o = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: v.map(([x, y]) => ({ x, y })) } as CadEntity;
      const d = { ...doc, entities: [...doc.entities, o] };
      return handleCommandInput(startCommand('ROOMTAG', d, new Set([o.id])).nextState!, 'Stue', d, null, 2);
    };
    const box = (k: number): Array<[number, number]> => [[-k, -k], [4000 + k, -k], [4000 + k, 3000 + k], [-k, 3000 + k]];
    // LINE walls 150 mm with a door on two walls (opposite / adjacent), outline on the outer faces or centre lines
    for (const second of ['top', 'right'] as const) {
      const doc = createBlankDocument('Lines', 'mm');
      const L = (a: [number, number], c: [number, number]): CadEntity => ({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: c[0], y: c[1] } });
      const inner = [L([0, 0], [4000, 0]), L([4000, 0], [4000, 3000]), L([4000, 3000], [0, 3000]), L([0, 3000], [0, 0])];
      doc.entities.push(...inner, L([-150, -150], [4150, -150]), L([4150, -150], [4150, 3150]), L([4150, 3150], [-150, 3150]), L([-150, 3150], [-150, -150]));
      const d1 = addInsert(doc, 'DOOR-SINGLE-90', 1500, -75, 10);
      let cut = cutOpeningInLineWall(doc, inner[0].id, d1.id, { x: 1900, y: 0 });
      expect(cut.partnerFound).toBe(true);
      const d = cut.doc;
      const d2 = second === 'top' ? addInsert(d, 'DOOR-SINGLE-90', 2500, 3075, 10) : addInsert(d, 'DOOR-SINGLE-90', 4075, 1500, 10, 270);
      cut = cutOpeningInLineWall(d, (second === 'top' ? inner[2] : inner[1]).id, d2.id, second === 'top' ? { x: 2100, y: 3000 } : { x: 4000, y: 1900 });
      expect(cut.partnerFound).toBe(true);
      for (const k of [150, 75]) {
        const r = tagOutline(cut.doc, box(k));
        expect(r.docPatch, `${second} door, outline at ${k}`).toBeDefined();
        expect(r.logs?.[0]).toContain('gross');
      }
    }
    // 300 mm LINE walls round a 2400 x 1500 room with a partition at x = 1200: two rooms, never one gross area
    const t = createBlankDocument('Thick', 'mm');
    for (const [x0, y0, x1, y1] of [[0, 0, 2400, 1500], [-300, -300, 2700, 1800]]) {
      lineAt(t, x0, y0, x1, y0); lineAt(t, x1, y0, x1, y1); lineAt(t, x1, y1, x0, y1); lineAt(t, x0, y1, x0, y0);
    }
    lineAt(t, 1200, 0, 1200, 1500);
    expect(tagOutline(t, [[-300, -300], [2700, -300], [2700, 1800], [-300, 1800]]).docPatch).toBeUndefined();
    // a counter drawn as a closed rectangle flush on the wall does not make two rooms
    const c = createBlankDocument('Counter', 'mm');
    c.entities.push({ ...makeBaseProps(c), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 1000, y: 3400 }, { x: 3400, y: 3400 }, { x: 3400, y: 4000 }, { x: 1000, y: 4000 }] } as CadEntity);
    const rc = tagOutline(c, [[0, 0], [5000, 0], [5000, 4000], [0, 4000]]);
    expect(rc.docPatch).toBeDefined();
  });

  it('ROOMTAG noun-first (round 7): small closet refused; table of lines, wall column and door+window are fine', () => {
    const outlineOf = (doc: CadDocument, x0: number, y0: number, x1: number, y1: number) => {
      const o = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] } as CadEntity;
      doc.entities.push(o);
      return o;
    };
    const tag = (doc: CadDocument, id: string) => handleCommandInput(startCommand('ROOMTAG', doc, new Set([id])).nextState!, 'Rum', doc, null, 2);
    // a 1.0 x 0.9 m closet by a T in a 10 x 10 m room (0.9 % of it) is a second room
    const c = createBlankDocument('Closet', 'mm');
    const oc = outlineOf(c, 0, 0, 10000, 10000);
    lineAt(c, 0, 9100, 1100, 9100);
    lineAt(c, 1000, 10000, 1000, 9100);
    expect(tag(c, oc.id).docPatch).toBeUndefined();
    // a table drawn with four lines in the corner of an MLINE room: still one room (gross outline)
    const m = createBlankDocument('Table', 'mm');
    m.entities.push({ ...makeBaseProps(m), id: createId(), type: 'mline', points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }], width: 150, justification: 'zero', closed: true, caps: true } as MLineEntity);
    lineAt(m, 300, 300, 1300, 300); lineAt(m, 1300, 300, 1300, 1300); lineAt(m, 1300, 1300, 300, 1300); lineAt(m, 300, 1300, 300, 300);
    const om = outlineOf(m, -75, -75, 5075, 4075);
    const rm = tag(m, om.id);
    expect(rm.docPatch).toBeDefined();
    // a column against the wall of a room polyline: the net area (room minus column), as a click inside gives
    const k = createBlankDocument('Column', 'mm');
    const ok = outlineOf(k, 0, 0, 4000, 3000);
    const col = addInsert(k, 'ARCH-COLUMN-SQ', 2000, 0, 10);
    const cb = entityBBoxOf(col, k);
    col.position = { x: col.position.x, y: col.position.y - cb.minY };
    const net = createRoomAreaTag(k, { x: 1000, y: 1500 }).area;
    expect(net).toBeLessThan(12);
    const rk = tag(k, ok.id);
    expect(rk.docPatch).toBeDefined();
    expect(rk.logs?.[0]).not.toContain('gross');
    expect(rk.logs?.[0]).toContain(net.toFixed(2));
  });

  it('ROOMTAG keeps both tag lines inside a narrow L wing (text fitted to the space)', () => {
    const doc = createBlankDocument('L', 'mm');
    const v = [{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 500 }, { x: 500, y: 500 }, { x: 500, y: 10000 }, { x: 0, y: 10000 }];
    for (let i = 0; i < v.length; i++) lineAt(doc, v[i].x, v[i].y, v[(i + 1) % v.length].x, v[(i + 1) % v.length].y);
    const res = createRoomAreaTag(doc, { x: 11000, y: 250 });
    const inL = (p: { x: number; y: number }) => (p.x > 0 && p.x < 12000 && p.y > 0 && p.y < 500) || (p.x > 0 && p.x < 500 && p.y > 0 && p.y < 10000);
    expect(inL(res.tagEntity!.position)).toBe(true);
    expect(inL(res.areaEntity!.position)).toBe(true);
    // the area line is inside, so a second click finds the tag
    expect(createRoomAreaTag(res.doc, { x: 11000, y: 250 }, 'ROOM', { skipIfTagged: true }).alreadyTagged).toBe(true);
  });

  it('WIRECONNECT noun-first pair only picks pins of the two selected symbols until the first wire', () => {
    const doc = createBlankDocument('Elec', 'mm');
    const h1 = addInsert(doc, 'ELEC-LAMP-PILOT', 0, 0);
    const h2 = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    const h3 = addInsert(doc, 'ELEC-LAMP-PILOT', 50, -60);
    const pin = (id: string, p: string) => resolveBlockPinWorldPosition(doc, { insertId: id, pinId: p })!.point;
    const st = startCommand('WIRECONNECT', doc, new Set([h1.id, h2.id])).nextState!;
    expect(st.mode).toBe('PAIR');
    const onH3 = handleCommandPoint(st, pin(h3.id, 'X1'), doc, 2);
    expect(onH3.nextState?.step).toBe(0);
    expect(onH3.logs?.[0]).toContain('selected symbols');
    const first = handleCommandPoint(st, pin(h1.id, 'X2'), doc, 2);
    expect(first.nextState?.step).toBe(1);
    expect(handleCommandPoint(first.nextState!, pin(h3.id, 'X1'), doc, 2).docPatch).toBeUndefined();
    const second = handleCommandPoint(first.nextState!, pin(h2.id, 'X1'), doc, 2);
    expect(second.docPatch).toBeDefined();
    // after the first wire, any pin again
    const after = second.docPatch!(doc);
    const a = handleCommandPoint(second.nextState!, pin(h3.id, 'X1'), after, 2);
    expect(a.nextState?.step).toBe(1);
  });

  it('round 8: 0.35 % closet refused, vertical-wing tag box inside, pair pins never hidden, 360° stamp is identical', () => {
    // a 16 x 16 m outline with a 1.0 x 0.9 m closet by a T: two rooms, never 255.10 m² as one
    const c = createBlankDocument('Closet', 'mm');
    const oc = { ...makeBaseProps(c), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 16000, y: 0 }, { x: 16000, y: 16000 }, { x: 0, y: 16000 }] } as CadEntity;
    c.entities.push(oc);
    lineAt(c, 0, 15100, 1100, 15100);
    lineAt(c, 1000, 16000, 1000, 15100);
    expect(handleCommandInput(startCommand('ROOMTAG', c, new Set([oc.id])).nextState!, 'Rum', c, null, 2).docPatch).toBeUndefined();
    // L room with 500 mm wings: a long name in the vertical wing stays between its walls (whole text box)
    const l = createBlankDocument('L', 'mm');
    const v = [{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 500 }, { x: 500, y: 500 }, { x: 500, y: 10000 }, { x: 0, y: 10000 }];
    for (let i = 0; i < v.length; i++) lineAt(l, v[i].x, v[i].y, v[(i + 1) % v.length].x, v[(i + 1) % v.length].y);
    const res = createRoomAreaTag(l, { x: 250, y: 9000 }, 'Service corridor');
    const inL = (x: number, y: number) => (x > 0 && x < 12000 && y > 0 && y < 500) || (x > 0 && x < 500 && y > 0 && y < 10000);
    for (const t of [res.tagEntity!, res.areaEntity!]) {
      const w = t.text.length * 0.62 * t.height;
      for (const [dx, dy] of [[-w / 2, 0], [w / 2, 0], [-w / 2, t.height], [w / 2, t.height]]) expect(inL(t.position.x + dx, t.position.y + dy)).toBe(true);
    }
    // noun-first pair: a third lamp's pin right next to the second selected lamp's pin never hides it
    const e = createBlankDocument('Elec', 'mm');
    const h1 = addInsert(e, 'ELEC-LAMP-PILOT', 0, 0);
    const h2 = addInsert(e, 'ELEC-LAMP-PILOT', 100, 0);
    const pin = (id: string, p: string) => resolveBlockPinWorldPosition(e, { insertId: id, pinId: p })!.point;
    const target = pin(h2.id, 'X1');
    const h3 = addInsert(e, 'ELEC-LAMP-PILOT', 0, 0);
    const p3 = pin(h3.id, 'X1');
    h3.position = { x: h3.position.x + (target.x - p3.x) + 1.4, y: h3.position.y + (target.y - p3.y) };
    const st = startCommand('WIRECONNECT', e, new Set([h1.id, h2.id])).nextState!;
    const first = handleCommandPoint(st, pin(h1.id, 'X2'), e, 2);
    const click = pin(h3.id, 'X1');
    const r = handleCommandPoint(first.nextState!, click, e, 1);
    expect(r.docPatch).toBeDefined();
    expect(r.docPatch!(e).wireNets?.[0]?.to.insertId).toBe(h2.id);
    // PLACEBLOCK: a stamp at 360° on the same snapped point as one at 0° is identical
    const d0 = createBlankDocument('Elec', 'mm');
    const lamp = sym('ELEC-LAMP-PILOT');
    const d1 = handleCommandPoint(createPlaceBlockCommandState(lamp.block.name, 1, 1, 0, lamp.block), { x: 10, y: 10 }, d0, 2).docPatch!(d0);
    const snapped = { endSnap: { point: { x: 10, y: 10 }, kind: 'insertion', label: 'Insertion', guides: [] } } as unknown as CommandPointMeta;
    expect(handleCommandPoint(createPlaceBlockCommandState(lamp.block.name, 1, 1, 360, lamp.block), { x: 10, y: 10 }, d1, 2, snapped).docPatch).toBeUndefined();
  });

  it('round 8 (Neon): room polylines inside an outline, columns + closet, an 800 mm corridor', () => {
    const rect = (doc: CadDocument, x0: number, y0: number, x1: number, y1: number) => {
      const o = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] } as CadEntity;
      doc.entities.push(o);
      return o;
    };
    const tag = (doc: CadDocument, id: string) => handleCommandInput(startCommand('ROOMTAG', doc, new Set([id])).nextState!, 'Rum', doc, null, 2);
    // two rooms drawn side by side as closed polylines inside the apartment outline
    const a = createBlankDocument('Apt', 'mm');
    const oa = rect(a, 0, 0, 8000, 5000);
    rect(a, 0, 0, 5000, 5000);
    rect(a, 5000, 0, 8000, 5000);
    expect(tag(a, oa.id).docPatch).toBeUndefined();
    // a corner bathroom drawn as a rectangle
    const b2 = createBlankDocument('Bath', 'mm');
    const ob = rect(b2, 0, 0, 5000, 4000);
    rect(b2, 0, 0, 2000, 2000);
    expect(tag(b2, ob.id).docPatch).toBeUndefined();
    // a 0.9 m² closet and four free-standing columns: still two rooms
    const k = createBlankDocument('Cols', 'mm');
    const ok = rect(k, 0, 0, 5000, 4000);
    lineAt(k, 0, 3100, 1100, 3100);
    lineAt(k, 1000, 4000, 1000, 3100);
    for (const [x, y] of [[2000, 1000], [3500, 1000], [2000, 2500], [3500, 2500]]) addInsert(k, 'ARCH-COLUMN-SQ', x, y, 10);
    expect(tag(k, ok.id).docPatch).toBeUndefined();
    // an 800 mm corridor behind a partition is a room
    const c = createBlankDocument('Corr', 'mm');
    const oc = rect(c, 0, 0, 5000, 4000);
    lineAt(c, 4200, 0, 4200, 4000);
    expect(tag(c, oc.id).docPatch).toBeUndefined();
  });

  it('round 8 (Opus): half-room polylines (flush or overshooting), 1 m strip, 4 selected lamps, loose linework stays fast', () => {
    const rect = (doc: CadDocument, x0: number, y0: number, x1: number, y1: number) => {
      const o = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] } as CadEntity;
      doc.entities.push(o);
      return o;
    };
    const tag = (doc: CadDocument, id: string) => handleCommandInput(startCommand('ROOMTAG', doc, new Set([id])).nextState!, 'Rum', doc, null, 2);
    for (const top of [4000, 4100]) {
      const d = createBlankDocument('Half', 'mm');
      const o = rect(d, 0, 0, 6000, 4000);
      rect(d, 0, 0, 3000, top);
      expect(tag(d, o.id).docPatch, `top ${top}`).toBeUndefined();
    }
    const s = createBlankDocument('Strip', 'mm');
    const os = rect(s, 0, 0, 10000, 10000);
    rect(s, 0, 0, 1000, 10000);
    expect(tag(s, os.id).docPatch).toBeUndefined();
    // four lamps selected: a pin of any of them can start the wire
    const e = createBlankDocument('Elec', 'mm');
    const lamps = [0, 1, 2, 3].map((i) => addInsert(e, 'ELEC-LAMP-PILOT', 100 * i, 0));
    const st = startCommand('WIRECONNECT', e, new Set(lamps.map((l) => l.id))).nextState!;
    const p4 = resolveBlockPinWorldPosition(e, { insertId: lamps[3].id, pinId: 'X1' })!.point;
    const r = handleCommandPoint(st, p4, e, 2);
    expect(r.nextState?.step).toBe(1);
    const p3 = resolveBlockPinWorldPosition(e, { insertId: lamps[2].id, pinId: 'X2' })!.point;
    expect(handleCommandPoint(r.nextState!, p3, e, 2).docPatch).toBeDefined();
    // an outline on the inner wall faces with 2000 loose detail lines inside tags quickly
    const f = createBlankDocument('Dense', 'mm');
    const of = rect(f, 0, 0, 10000, 10000);
    for (let i = 0; i < 2000; i++) lineAt(f, 200 + (i % 45) * 210, 200 + Math.floor(i / 45) * 210, 300 + (i % 45) * 210, 200 + Math.floor(i / 45) * 210);
    const t0 = cpuNow();
    const rf = tag(f, of.id);
    expect(cpuNow() - t0).toBeLessThan(3000);
    expect(rf.logs?.[0]).toContain('100.00 m²');
  });

  it('round 9 (Sol): MLINE-faced closet, crossing detail groups stay fast, door + lamps selected, wide glyphs, Paper Space ZW', () => {
    const tag = (doc: CadDocument, id: string) => handleCommandInput(startCommand('ROOMTAG', doc, new Set([id])).nextState!, 'Rum', doc, null, 2);
    // 16 x 16 m closed MLINE (200 mm), outline on its outer faces, a 1.1 x 1.1 m corner closet of two LINEs on the inner faces
    const m = createBlankDocument('M', 'mm');
    m.entities.push({ ...makeBaseProps(m), id: createId(), type: 'mline', points: [{ x: 0, y: 0 }, { x: 16000, y: 0 }, { x: 16000, y: 16000 }, { x: 0, y: 16000 }], width: 200, justification: 'zero', closed: true, caps: true } as MLineEntity);
    lineAt(m, 100, 14800, 1200, 14800);
    lineAt(m, 1200, 15900, 1200, 14800);
    const om = { ...makeBaseProps(m), id: createId(), type: 'polyline', closed: true, vertices: [{ x: -100, y: -100 }, { x: 16100, y: -100 }, { x: 16100, y: 16100 }, { x: -100, y: 16100 }] } as CadEntity;
    m.entities.push(om);
    expect(tag(m, om.id).docPatch).toBeUndefined();
    // 400 groups of three crossing detail lines inside a room outline: quick, one room
    const d = createBlankDocument('Detail', 'mm');
    const od = { ...makeBaseProps(d), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 10000 }, { x: 0, y: 10000 }] } as CadEntity;
    d.entities.push(od);
    for (let i = 0; i < 400; i++) {
      const x = 300 + (i % 20) * 480, y = 300 + Math.floor(i / 20) * 480;
      lineAt(d, x, y, x + 200, y + 200);
      lineAt(d, x, y + 200, x + 200, y);
      lineAt(d, x + 100, y - 20, x + 100, y + 220);
    }
    const t0 = cpuNow();
    const rd = tag(d, od.id);
    expect(cpuNow() - t0).toBeLessThan(3000);
    expect(rd.logs?.[0]).toContain('100.00 m²');
    // a door selected first, then two lamps: the lamps are wired
    const e = createBlankDocument('Elec', 'mm');
    const door = addInsert(e, 'DOOR-SINGLE-90', -500, 0, 1);
    const h1 = addInsert(e, 'ELEC-LAMP-PILOT', 0, 0);
    const h2 = addInsert(e, 'ELEC-LAMP-PILOT', 100, 0);
    const st = startCommand('WIRECONNECT', e, new Set([door.id, h1.id, h2.id])).nextState!;
    expect(st.mode).toBe('PAIR');
    expect(handleCommandInput(st, '', e, null, 2).docPatch).toBeDefined();
    // a wide-glyph name clicked in a 500 mm vertical wing moves to the wide horizontal wing at full readable height (never shrunk)
    const l = createBlankDocument('L', 'mm');
    const v = [{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 500 }, { x: 500, y: 500 }, { x: 500, y: 10000 }, { x: 0, y: 10000 }];
    for (let i = 0; i < v.length; i++) lineAt(l, v[i].x, v[i].y, v[(i + 1) % v.length].x, v[(i + 1) % v.length].y);
    const res = createRoomAreaTag(l, { x: 250, y: 9000 }, 'WWW Workshop');
    expect(res.tagEntity!.height).toBeCloseTo(175, 4);
    expect(res.tagEntity!.position.x).toBeGreaterThan(500);
    expect(res.tagEntity!.position.y).toBeLessThan(500);
    // Paper Space: a window of 8 units or less is refused (the canvas would ignore it)
    const p = createBlankDocument('Paper', 'mm');
    p.activeSpace = 'sheet-custom';
    const z = handleCommandPoint(startCommand('ZW', p, new Set()).nextState!, { x: 0, y: 0 }, p, 1);
    const small = handleCommandPoint(z.nextState!, { x: 5, y: 5 }, p, 1);
    expect(small.zoomAction).toBeUndefined();
    expect(small.nextState?.name).toBe('ZOOM');
  });

  it('round 9 (Opus): corner fixtures as closed polylines tag the room; a tile grid stays fast', () => {
    const rect = (doc: CadDocument, x0: number, y0: number, x1: number, y1: number) => {
      const o = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] } as CadEntity;
      doc.entities.push(o);
      return o;
    };
    const tag = (doc: CadDocument, id: string) => handleCommandInput(startCommand('ROOMTAG', doc, new Set([id])).nextState!, 'Rum', doc, null, 2);
    const cases: Array<[string, [number, number], Array<[number, number, number, number]>]> = [
      ['bath + corner shower', [2500, 2000], [[1600, 1100, 2500, 2000]]],
      ['corner cupboard', [5000, 4000], [[4400, 3400, 5000, 4000]]],
      ['corner counter', [4000, 3000], [[0, 2400, 2400, 3000], [0, 0, 600, 2400]]],
      ['full-length counter', [4000, 3000], [[0, 2400, 4000, 3000]]],
      ['counter on one wall', [3500, 3500], [[0, 0, 2000, 600]]],
      ['bed against a wall', [4000, 3500], [[1200, 1500, 2800, 3500]]],
    ];
    for (const [label, [w, h], fixtures] of cases) {
      const d = createBlankDocument(label, 'mm');
      const o = rect(d, 0, 0, w, h);
      for (const [x0, y0, x1, y1] of fixtures) rect(d, x0, y0, x1, y1);
      expect(tag(d, o.id).docPatch, label).toBeDefined();
    }
    // a tile grid of 100 mm tiles drawn as plain lines inside a square room (10 x 10 m was the original case)
    const tiledRoom = (tilesPerSide: number) => {
      const g = createBlankDocument('Tiles', 'mm');
      const side = tilesPerSide * 100;
      const og = rect(g, 0, 0, side, side);
      for (let i = 1; i < tilesPerSide; i++) {
        lineAt(g, i * 100, 0, i * 100, side);
        lineAt(g, 0, i * 100, side, i * 100);
      }
      return { g, og };
    };
    // The work grows with the number of tiles (crossings). Tracing every tile one by one as a possible room, as before
    // round 9, grows with its square. Sizes are tiles in the room: 20 x 20 and 40 x 40.
    expectGrowth({
      label: 'round 9 tile grid ROOMTAG',
      sizes: [400, 1600],
      prepare: (tiles) => tiledRoom(Math.round(Math.sqrt(tiles))),
      measure: ({ g, og }) => tag(g, og.id),
    });
    // a dangling line touching the outline once is no partition (the outline's own edges count once)
    const s = createBlankDocument('Stub', 'mm');
    const os = rect(s, 0, 0, 6000, 4000);
    lineAt(s, 3000, 0, 3000, 2000);
    expect(tag(s, os.id).docPatch).toBeDefined();
  });

  it('round 10: wall fixtures tag net, near-edge and curved PLINE partitions, free pins first, spaced names, palette keys, tiny ZW, visible wire list', () => {
    const rect = (doc: CadDocument, x0: number, y0: number, x1: number, y1: number) => {
      const o = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] } as CadEntity;
      doc.entities.push(o);
      return o;
    };
    const tag = (doc: CadDocument, id: string, name = 'Rum') => handleCommandInput(startCommand('ROOMTAG', doc, new Set([id])).nextState!, name, doc, null, 2);
    // outline on the inner wall faces + a bed against a wall: the same net area as clicking inside the room
    const b = createBlankDocument('Bed', 'mm');
    const ob = rect(b, 0, 0, 4000, 3500);
    rect(b, 1200, 1500, 2800, 3500);
    const rb = tag(b, ob.id).logs!.join(' ');
    expect(rb).toContain('10.80 m²');
    expect(rb).not.toContain('gross');
    // a through line 550 mm from one edge of a 30 x 10 m outline splits it: refused
    const s = createBlankDocument('Strip', 'mm');
    const os = rect(s, 0, 0, 30000, 10000);
    lineAt(s, 0, 550, 30000, 550);
    expect(tag(s, os.id).docPatch).toBeUndefined();
    // a semicircular partition drawn as an open PLINE with a bulge splits it too
    const c = createBlankDocument('Curve', 'mm');
    const oc = rect(c, 0, 0, 10000, 6000);
    c.entities.push({ ...makeBaseProps(c), id: createId(), type: 'polyline', closed: false, vertices: [{ x: 3000, y: 0, bulge: -1 }, { x: 7000, y: 0 }] } as CadEntity);
    expect(tag(c, oc.id).docPatch).toBeUndefined();
    // a room name with a space: the NAME prompt is free text
    const n = createBlankDocument('Name', 'mm');
    const on = rect(n, 0, 0, 4000, 3000);
    const nameSt = startCommand('ROOMTAG', n, new Set([on.id])).nextState!;
    expect(isCommandTextStep(nameSt)).toBe(true);
    expect(tag(n, on.id, 'Living Room').logs!.join(' ')).toContain('Living Room');
    // four lamps selected, the two closest fully wired: Enter suggests the free pair
    let e = createBlankDocument('Elec', 'mm');
    const l = [0, 100, 1000, 1150].map((x) => addInsert(e, 'ELEC-LAMP-PILOT', x, 0));
    e = connectBlockPinsWithWire(e, { insertId: l[0].id, pinId: 'X1' }, { insertId: l[1].id, pinId: 'X1' }).doc;
    e = connectBlockPinsWithWire(e, { insertId: l[0].id, pinId: 'X2' }, { insertId: l[1].id, pinId: 'X2' }).doc;
    const ws = startCommand('WIRECONNECT', e, new Set(l.map((x) => x.id))).nextState!;
    expect(new Set(ws.entityIds!.slice(0, 2))).toEqual(new Set([l[2].id, l[3].id]));
    // palette ⟲ 90° while the Angle… prompt is open rotates at once; a palette size change leaves the prompt
    const lamp = sym('ELEC-LAMP-PILOT');
    const pb = createBlankDocument('P', 'mm');
    const angle = handleCommandInput(createPlaceBlockCommandState(lamp.block.name, 1, 1, 0, lamp.block), 'A', pb, null, 2).nextState!;
    expect(angle.mode).toBe('ROTATE_INPUT');
    const rot = handleCommandInput(angle, 'R90', pb, null, 2).nextState!;
    expect(rot.mode).toBe('PLACE');
    expect(rot.numbers?.[2]).toBe(90);
    expect(rescalePlaceBlockState(angle, { scale: 2 }).mode).toBe('PLACE');
    // Model Space: a window under 0.001 units is refused (the canvas would ignore it)
    const m = createBlankDocument('M', 'mm');
    const z = handleCommandPoint(startCommand('ZW', m, new Set()).nextState!, { x: 0, y: 0 }, m, 1e-6);
    expect(handleCommandPoint(z.nextState!, { x: 0.0006, y: 0.0006 }, m, 1e-6).zoomAction).toEqual({ window: [{ x: 0, y: 0 }, { x: 0.0006, y: 0.0006 }] });
    expect(handleCommandPoint(z.nextState!, { x: 0, y: 0 }, m, 1e-6).zoomAction).toBeUndefined();
    // wire list with E-WIRE switched off: the table goes on a visible layer
    e = { ...e, layers: e.layers.map((ly) => (ly.name === 'E-WIRE' ? { ...ly, visible: false } : ly)) };
    expect(e.layers.some((ly) => ly.name === 'E-WIRE')).toBe(true);
    const placed = handleCommandPoint(createWireTablePlacementState(), { x: 0, y: -500 }, e, 2).docPatch!(e);
    expect(placed.entities.find((x) => x.type === 'table')?.layer).not.toBe('E-WIRE');
  });

  it('MLINE: a door moved off its wall leg reports that its opening was closed', () => {
    const { doc, wall } = mmWallDoc();
    const door = addInsert(doc, 'DOOR-SINGLE-90', 2000, 0, 10);
    const cut = insertSmartWallOpening(doc, wall.id, door.id).doc;
    const moved = { ...cut, entities: cut.entities.map((e) => (e.id === door.id && e.type === 'insert' ? { ...e, position: { x: 2000, y: 2500 } } : e)) };
    const h = healSmartWallOpenings(moved);
    expect(h.detachedCount).toBe(1);
    // a deleted door is not "moved off"
    expect(healSmartWallOpenings({ ...cut, entities: cut.entities.filter((e) => e.id !== door.id) }).detachedCount).toBe(0);
  });

  it('the built-in wall centre line is only used for the real built-in symbol, not a look-alike name', () => {
    const doc = createBlankDocument('Win', 'mm');
    doc.blocks['WINDOW-120'] = {
      name: 'WINDOW-120',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...makeBaseProps(doc), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1000, y: 0 } } as CadEntity, { ...makeBaseProps(doc), type: 'line', p1: { x: 0, y: 50 }, p2: { x: 1000, y: 50 } } as CadEntity],
    };
    const ins = { ...makeBaseProps(doc), id: createId(), type: 'insert', blockName: 'WINDOW-120', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as InsertEntity;
    doc.entities.push(ins);
    expect(currentOpeningCenter(ins, doc)).toEqual({ x: 500, y: 0 });
  });

  it('MLINE: dragging the corner/end vertex or widening the wall closes an opening that no longer fits', () => {
    const doc = createBlankDocument('L', 'mm');
    const w = { ...makeBaseProps(doc), id: createId(), type: 'mline', points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }], width: 150, justification: 'zero', closed: false, caps: true } as MLineEntity;
    doc.entities.push(w);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 3550, 0, 10);
    const cut = insertSmartWallOpening(doc, w.id, door.id).doc;
    const withWall = (patch: Partial<MLineEntity>) => ({ ...cut, entities: cut.entities.map((e) => (e.id === w.id && e.type === 'mline' ? { ...e, ...patch } : e)) });
    const shortened = healSmartWallOpenings(withWall({ points: [{ x: 0, y: 0 }, { x: 4200, y: 0 }, { x: 4200, y: 4000 }] }));
    expect(shortened.closedBlocked).toBe(1);
    expect((shortened.doc.entities.find((e) => e.id === w.id) as MLineEntity).openings ?? []).toHaveLength(0);
    const widened = healSmartWallOpenings(withWall({ width: 1400 }));
    expect(widened.closedBlocked).toBe(1);
    // an unrelated change keeps it
    expect(healSmartWallOpenings(cut).closedBlocked).toBe(0);
  });

  it('electrical wires never split or bound a room', () => {
    let doc = createBlankDocument('Room', 'mm');
    lineAt(doc, 0, 0, 4000, 0); lineAt(doc, 4000, 0, 4000, 3000); lineAt(doc, 4000, 3000, 0, 3000); lineAt(doc, 0, 3000, 0, 0);
    const f1 = addInsert(doc, 'ELEC-FUSE', 500, 1500, 10);
    const h1 = addInsert(doc, 'ELEC-LAMP-PILOT', 3500, 1500, 10);
    doc = connectBlockPinsWithWire(doc, { insertId: f1.id, pinId: '1' }, { insertId: h1.id, pinId: 'X2' }).doc;
    expect(createRoomAreaTag(doc, { x: 2000, y: 500 }).area).toBeCloseTo(12, 6);
  });

  it('WALLOPENING never cuts an electrical wire running along the wall', () => {
    let doc = createBlankDocument('Lines', 'mm');
    const wall = lineAt(doc, 0, 0, 12000, 0);
    const f1 = addInsert(doc, 'ELEC-FUSE', 1000, 60, 10);
    const h1 = addInsert(doc, 'ELEC-LAMP-PILOT', 8000, 60, 10);
    doc = connectBlockPinsWithWire(doc, { insertId: f1.id, pinId: '2' }, { insertId: h1.id, pinId: 'X1' }).doc;
    const wireId = doc.wireNets![0].entityId;
    const door = addInsert(doc, 'DOOR-SINGLE-90', 4000, 0, 10);
    const st = startCommand('WALLOPENING', doc, new Set()).nextState!;
    const w = handleCommandPoint(st, { x: 6000, y: 0 }, doc, 10);
    const r = handleCommandPoint(w.nextState!, currentOpeningCenter(door, doc), doc, 1);
    const after = r.docPatch ? r.docPatch(doc) : doc;
    expect(after.entities.some((e) => e.id === wireId)).toBe(true);
    expect(after.wireNets).toHaveLength(1);
    expect(after.entities.some((e) => e.id === wall.id)).toBe(!r.docPatch);
  });

  it('ROOMTAG noun-first refuses an outline split by a T-junction partition', () => {
    const doc = createBlankDocument('T', 'mm');
    const outline = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 4000 }, { x: 0, y: 4000 }] } as CadEntity;
    doc.entities.push(outline);
    lineAt(doc, 7500, 0, 7500, 4000); // wall to wall
    lineAt(doc, 7500, 2000, 10000, 2000); // ends on the other partition (T)
    const st = startCommand('ROOMTAG', doc, new Set([outline.id])).nextState!;
    expect(handleCommandInput(st, 'Hall', doc, null, 2).docPatch).toBeUndefined();
    // a free-standing T (not reaching the outline twice) does not split
    const d2 = createBlankDocument('T2', 'mm');
    const o2 = { ...makeBaseProps(d2), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 4000 }, { x: 0, y: 4000 }] } as CadEntity;
    d2.entities.push(o2);
    lineAt(d2, 7500, 0, 7500, 3000);
    expect(handleCommandInput(startCommand('ROOMTAG', d2, new Set([o2.id])).nextState!, 'Hall', d2, null, 2).docPatch).toBeDefined();
  });

  it('ROOMTAG lets the user distinguish a drawn boundary from a double bed or tile grid', () => {
    const doc = createBlankDocument('Room with details', 'mm');
    const pt = (x: number, y: number) => ({ x, y });
    const outline = {
      ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true,
      vertices: [pt(0, 0), pt(4000, 0), pt(4000, 3000), pt(2500, 3000), pt(1500, 3000), pt(0, 3000)],
    } as CadEntity;
    doc.entities.push(outline);
    const bed = {
      ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true,
      vertices: [pt(1000, 1000), pt(2800, 1000), pt(2800, 3000), pt(1000, 3000)],
    } as CadEntity;
    doc.entities.push(bed);
    for (let x = 500; x < 4000; x += 500) lineAt(doc, x, 0, x, 3000);
    for (let y = 500; y < 3000; y += 500) lineAt(doc, 0, y, 4000, y);

    const selected = startCommand('ROOMTAG', doc, new Set([outline.id])).nextState!;
    const explicit = handleCommandInput(selected, '_OUTLINE', doc, null, 2);
    const tag = handleCommandInput(explicit.nextState!, 'Stue', doc, null, 2);
    expect(tag.logs?.[0]).toContain('12.00 m²');
    expect(tag.docPatch?.(doc).entities.find((e) => e.type === 'text' && e.text === 'Stue')).toBeDefined();

    const hiddenDetails = { ...doc, entities: doc.entities.map((e) => e.id === outline.id ? e : { ...e, visible: false }) };
    expect(createRoomAreaTag(hiddenDetails, pt(1750, 1750), 'Stue').area).toBe(12);

    // Collinear vertices on one wall are not opposite walls for a narrow wall fixture.
    const narrow = { ...bed, vertices: [pt(1000, 1750), pt(2800, 1750), pt(2800, 3000), pt(1000, 3000)] } as CadEntity;
    const fixture = { ...doc, entities: [outline, narrow] };
    const auto = handleCommandInput(selected, 'Stue', fixture, null, 2);
    expect(auto.logs?.[0]).toContain('9.75 m²');
    expect(auto.logs?.[0]).not.toContain('gross');
  });

  it('ROOMTAG puts both tag lines inside an L-shaped room, also when clicked next to a wall', () => {
    const doc = createBlankDocument('L', 'mm');
    const v = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 1000 }, { x: 1000, y: 1000 }, { x: 1000, y: 4000 }, { x: 0, y: 4000 }];
    for (let i = 0; i < v.length; i++) lineAt(doc, v[i].x, v[i].y, v[(i + 1) % v.length].x, v[(i + 1) % v.length].y);
    const res = createRoomAreaTag(doc, { x: 3990, y: 500 });
    expect(res.area).toBeCloseTo(7, 6);
    const inL = (p: { x: number; y: number }) => (p.x > 0 && p.x < 4000 && p.y > 0 && p.y < 1000) || (p.x > 0 && p.x < 1000 && p.y > 0 && p.y < 4000);
    expect(inL(res.tagEntity!.position)).toBe(true);
    expect(inL(res.areaEntity!.position)).toBe(true);
  });

  it('symbol search matches word starts and lists name/tag hits before description-only hits', () => {
    const ids = searchSymbolLibrary('door').map((s) => s.id);
    expect(ids).not.toContain('FURN-PLANT'); // "Indoor Plant"
    const firstOther = ids.findIndex((id) => !id.includes('DOOR'));
    expect(ids.slice(0, firstOther < 0 ? ids.length : firstOther).length).toBeGreaterThanOrEqual(3);
    expect(ids.slice(firstOther < 0 ? ids.length : firstOther).every((id) => !id.includes('DOOR'))).toBe(true);
    expect(searchSymbolLibrary('window')[0].id).toContain('WINDOW');
  });

  it('WALLOPENING cuts inner cavity/insulation lines on 3-line, 4-line and offset-polyline cavity walls (while keeping locked/hidden/wire lines intact)', () => {
    // 3-line cavity wall (0, 150, 300) + locked/hidden lines inside
    const doc = createBlankDocument('Cavity', 'mm');
    doc.layers = [
      ...doc.layers,
      { name: 'LOCKED_MID', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: true, printable: true },
      { name: 'HIDDEN_MID', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true },
    ];
    const f1 = lineAt(doc, 0, 0, 4500, 0);
    const mid = lineAt(doc, 0, 150, 4500, 150);
    const f2 = lineAt(doc, 0, 300, 4500, 300);
    const lockedMid = { ...makeBaseProps(doc), id: createId(), type: 'line', layer: 'LOCKED_MID', p1: { x: 0, y: 100 }, p2: { x: 4500, y: 100 } } as LineEntity;
    const hiddenMid = { ...makeBaseProps(doc), id: createId(), type: 'line', layer: 'HIDDEN_MID', p1: { x: 0, y: 200 }, p2: { x: 4500, y: 200 } } as LineEntity;
    doc.entities.push(lockedMid, hiddenMid);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1800, 150, 10);

    const st = startCommand('WALLOPENING', doc, new Set()).nextState!;
    const s1 = handleCommandPoint(st, { x: 2250, y: 400 }, doc, 20); // click door swing
    expect(s1.nextState?.mode).toBe('WALL');
    const s2 = handleCommandPoint(s1.nextState!, { x: 500, y: 0 }, doc, 20);
    expect(s2.nextState?.mode).toBe('PARTNER');
    const s3 = handleCommandPoint(s2.nextState!, { x: 500, y: 300 }, doc, 20);
    expect(s3.docPatch).toBeDefined();
    expect(s3.logs?.[0]).toContain('1 inner wall line');
    const after = s3.docPatch!(doc);
    expect(after.entities.some((e) => e.id === f1.id)).toBe(false);
    expect(after.entities.some((e) => e.id === f2.id)).toBe(false);
    expect(after.entities.some((e) => e.id === mid.id)).toBe(false);
    // Middle insulation line split cleanly around door [1760..2740] with no piece spanning inside
    const midPieces = after.entities.filter((e): e is LineEntity => e.type === 'line' && !e.wallJamb && e.layer === '0' && Math.abs(e.p1.y - 150) < 1e-6 && Math.abs(e.p2.y - 150) < 1e-6);
    expect(midPieces).toHaveLength(2);
    expect(midPieces.every((p) => Math.max(p.p1.x, p.p2.x) <= 1760.1 || Math.min(p.p1.x, p.p2.x) >= 2739.9)).toBe(true);
    // Locked and hidden lines stay untouched
    expect(after.entities.find((e) => e.id === lockedMid.id)).toEqual(lockedMid);
    expect(after.entities.find((e) => e.id === hiddenMid.id)).toEqual(hiddenMid);
    // Two jamb lines span full 300 mm thickness
    const jambs = after.entities.filter((e): e is LineEntity => e.type === 'line' && Boolean(e.wallJamb));
    expect(jambs).toHaveLength(2);
    expect(jambs.every((j) => Math.abs(Math.abs(j.p2.y - j.p1.y) - 300) < 1e-6)).toBe(true);

    // 4-line Danish cavity wall (0, 108, 233, 350) + concentric 3-polyline cavity room
    const doc4 = createBlankDocument('Cavity4', 'mm');
    const o1 = lineAt(doc4, 0, 0, 5000, 0);
    const c1 = lineAt(doc4, 0, 108, 5000, 108);
    const c2 = lineAt(doc4, 0, 233, 5000, 233);
    const o2 = lineAt(doc4, 0, 350, 5000, 350);
    const d4 = addInsert(doc4, 'DOOR-SINGLE-90', 1800, 175, 10);
    const cut4 = cutOpeningInLineWall(doc4, o1.id, d4.id, { x: 500, y: 0 }, { point: { x: 500, y: 350 }, entityId: o2.id });
    expect(cut4.aligned).toBe(true);
    expect(cut4.cavityCutCount).toBe(2);
    expect(cut4.doc.entities.some((e) => e.id === c1.id || e.id === c2.id)).toBe(false);

    // 3 concentric closed RECTANG polylines
    const docPl = createBlankDocument('CavityPL', 'mm');
    const rectPl = (pad: number): CadEntity => ({
      ...makeBaseProps(docPl),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [
        { x: pad, y: pad },
        { x: 5000 - pad, y: pad },
        { x: 5000 - pad, y: 4000 - pad },
        { x: pad, y: 4000 - pad },
      ],
    });
    const plOut = rectPl(0);
    const plMid = rectPl(150);
    const plIn = rectPl(300);
    docPl.entities.push(plOut, plMid, plIn);
    const dPl = addInsert(docPl, 'DOOR-SINGLE-90', 2000, 150, 10);
    const cutPl = cutOpeningInLineWall(docPl, plOut.id, dPl.id, { x: 1000, y: 0 }, { point: { x: 1000, y: 300 }, entityId: plIn.id });
    expect(cutPl.aligned).toBe(true);
    expect(cutPl.cavityCutCount).toBe(1);
    expect(cutPl.doc.entities.some((e) => e.id === plMid.id)).toBe(false);
    // Middle closed polyline is now opened (closed: false)
    const openedPl = cutPl.doc.entities.filter((e) => e.type === 'polyline');
    expect(openedPl.every((e) => e.type === 'polyline' && !e.closed)).toBe(true);
  });

  it('WALLOPENING cuts cavity polylines with collinear vertices, closed-polyline seams, and adjoining collinear LINEs inside the opening (and scales in metre drawings)', () => {
    // 1) Open polyline with collinear vertex (2250, 150) right inside door opening [1760..2740]
    const docVert = createBlankDocument('CollinearVert', 'mm');
    const f1 = lineAt(docVert, 0, 0, 4500, 0);
    const f2 = lineAt(docVert, 0, 300, 4500, 300);
    const midPl: CadEntity = {
      ...makeBaseProps(docVert),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [{ x: 0, y: 150 }, { x: 2250, y: 150 }, { x: 4500, y: 150 }],
    };
    docVert.entities.push(midPl);
    const door = addInsert(docVert, 'DOOR-SINGLE-90', 1800, 150, 10);
    const rVert = cutOpeningInLineWall(docVert, f1.id, door.id, { x: 500, y: 0 }, { point: { x: 500, y: 300 }, entityId: f2.id });
    expect(rVert.aligned).toBe(true);
    expect(rVert.cavityCutCount).toBe(1);
    expect(rVert.doc.entities.some((e) => e.id === midPl.id)).toBe(false);
    const vertPieces = rVert.doc.entities.filter((e): e is PolylineEntity => e.type === 'polyline');
    expect(vertPieces).toHaveLength(2);
    expect(vertPieces.every((p) => Math.max(...p.vertices.map((v) => v.x)) <= 1760.1 || Math.min(...p.vertices.map((v) => v.x)) >= 2739.9)).toBe(true);

    // 2) Closed cavity polyline whose start/end seam (2250, 150) lies inside the opening
    const docSeam = createBlankDocument('ClosedSeam', 'mm');
    const s1 = lineAt(docSeam, 0, 0, 4500, 0);
    const s2 = lineAt(docSeam, 0, 300, 4500, 300);
    const seamPl: CadEntity = {
      ...makeBaseProps(docSeam),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [{ x: 2250, y: 150 }, { x: 4500, y: 150 }, { x: 4500, y: 3850 }, { x: 0, y: 3850 }, { x: 0, y: 150 }],
    };
    docSeam.entities.push(seamPl);
    const dSeam = addInsert(docSeam, 'DOOR-SINGLE-90', 1800, 150, 10);
    const rSeam = cutOpeningInLineWall(docSeam, s1.id, dSeam.id, { x: 500, y: 0 }, { point: { x: 500, y: 300 }, entityId: s2.id });
    expect(rSeam.aligned).toBe(true);
    expect(rSeam.cavityCutCount).toBe(1);
    const seamResult = rSeam.doc.entities.filter((e): e is PolylineEntity => e.type === 'polyline');
    expect(seamResult).toHaveLength(1);
    expect(seamResult[0].closed).toBe(false);
    // Endpoints of the opened polyline meet the jambs at x=1760 and x=2740
    const endXs = [seamResult[0].vertices[0].x, seamResult[0].vertices[seamResult[0].vertices.length - 1].x].sort((a, b) => a - b);
    expect(endXs[0]).toBeCloseTo(1760, 1);
    expect(endXs[1]).toBeCloseTo(2740, 1);

    // 3) Three adjoining collinear LINEs with middle piece wholly inside opening + isolated short sill preserved
    const docSplit = createBlankDocument('CollinearLines', 'mm');
    const l1 = lineAt(docSplit, 0, 0, 4500, 0);
    const l2 = lineAt(docSplit, 0, 300, 4500, 300);
    const cLeft = lineAt(docSplit, 0, 150, 1950, 150);
    const cMid = lineAt(docSplit, 1950, 150, 2500, 150);
    const cRight = lineAt(docSplit, 2500, 150, 4500, 150);
    const shortSill = lineAt(docSplit, 2000, 80, 2400, 80); // isolated short sill inside opening
    const dSplit = addInsert(docSplit, 'DOOR-SINGLE-90', 1800, 150, 10);
    const rSplit = cutOpeningInLineWall(docSplit, l1.id, dSplit.id, { x: 500, y: 0 }, { point: { x: 500, y: 300 }, entityId: l2.id });
    expect(rSplit.aligned).toBe(true);
    expect(rSplit.cavityCutCount).toBe(1);
    expect(rSplit.doc.entities.some((e) => e.id === cLeft.id || e.id === cMid.id || e.id === cRight.id)).toBe(false);
    const remaining150 = rSplit.doc.entities.filter((e): e is LineEntity => e.type === 'line' && !e.wallJamb && Math.abs(e.p1.y - 150) < 1e-6 && Math.abs(e.p2.y - 150) < 1e-6);
    expect(remaining150).toHaveLength(2);
    expect(remaining150.every((p) => Math.max(p.p1.x, p.p2.x) <= 1760.1 || Math.min(p.p1.x, p.p2.x) >= 2739.9)).toBe(true);
    expect(rSplit.doc.entities.find((e) => e.id === shortSill.id)).toEqual(shortSill);

    // 4) Self-touching polyline with excursion outside wall (y=900) must preserve the loop intact
    const docLoop = createBlankDocument('SelfTouchLoop', 'mm');
    const lf1 = lineAt(docLoop, 0, 0, 4500, 0);
    const lf2 = lineAt(docLoop, 0, 300, 4500, 300);
    const loopPl: CadEntity = {
      ...makeBaseProps(docLoop),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [
        { x: 0, y: 150 },
        { x: 2250, y: 150 },
        { x: 2250, y: 900 },
        { x: 2500, y: 900 },
        { x: 2500, y: 150 },
        { x: 2250, y: 150 },
        { x: 4500, y: 150 },
      ],
    };
    docLoop.entities.push(loopPl);
    const dLoop = addInsert(docLoop, 'DOOR-SINGLE-90', 1800, 150, 10);
    const rLoop = cutOpeningInLineWall(docLoop, lf1.id, dLoop.id, { x: 500, y: 0 }, { point: { x: 500, y: 300 }, entityId: lf2.id });
    expect(rLoop.aligned).toBe(true);
    expect(rLoop.cavityCutCount).toBe(1);
    const loopPieces = rLoop.doc.entities.filter((e): e is PolylineEntity => e.type === 'polyline');
    expect(loopPieces).toHaveLength(3);
    // Excursion at y=900 must survive intact
    expect(loopPieces.some((p) => p.vertices.some((v) => Math.abs(v.y - 900) < 1e-6))).toBe(true);
    // No segment at y=150 crosses inside the opening (1760..2740)
    for (const p of loopPieces) {
      for (let i = 0; i < p.vertices.length - 1; i++) {
        const a = p.vertices[i], b = p.vertices[i + 1];
        if (Math.abs(a.y - 150) < 1e-6 && Math.abs(b.y - 150) < 1e-6) {
          expect(Math.max(a.x, b.x) <= 1760.1 || Math.min(a.x, b.x) >= 2739.9).toBe(true);
        }
      }
    }

    // 5) Overlapping collinear LINEs (0..2250 and 2000..4500) join as one continuous cavity run and trim cleanly
    const docOverlap = createBlankDocument('OverlapLines', 'mm');
    const of1 = lineAt(docOverlap, 0, 0, 4500, 0);
    const of2 = lineAt(docOverlap, 0, 300, 4500, 300);
    const ov1 = lineAt(docOverlap, 0, 150, 2250, 150);
    const ov2 = lineAt(docOverlap, 2000, 150, 4500, 150);
    const dOv = addInsert(docOverlap, 'DOOR-SINGLE-90', 1800, 150, 10);
    const rOv = cutOpeningInLineWall(docOverlap, of1.id, dOv.id, { x: 500, y: 0 }, { point: { x: 500, y: 300 }, entityId: of2.id });
    expect(rOv.aligned).toBe(true);
    expect(rOv.cavityCutCount).toBe(1);
    expect(rOv.doc.entities.some((e) => e.id === ov1.id || e.id === ov2.id)).toBe(false);
    const ovRem = rOv.doc.entities.filter((e): e is LineEntity => e.type === 'line' && !e.wallJamb && Math.abs(e.p1.y - 150) < 1e-6 && Math.abs(e.p2.y - 150) < 1e-6);
    expect(ovRem).toHaveLength(2);
    expect(ovRem.every((p) => Math.max(p.p1.x, p.p2.x) <= 1760.1 || Math.min(p.p1.x, p.p2.x) >= 2739.9)).toBe(true);

    // 6) Non-mm units ('m'): 0.20 m wall with 0.60 m distant worktop cuts in 1 click, AND 0.30 m cavity wall cuts middle line
    const docM = createBlankDocument('Metres', 'm');
    const mf1 = lineAt(docM, 0, 0, 5, 0);
    const mf2 = lineAt(docM, 0, 0.2, 5, 0.2);
    const mWorktop = lineAt(docM, 0, 0.8, 5, 0.8);
    const mDoor = addInsert(docM, 'DOOR-SINGLE-90', 1.8, 0.1, 0.01);
    const mRes = startCommand('WALLOPENING', docM, new Set([mDoor.id]));
    expect(mRes.docPatch).toBeDefined();
    const mAfter = mRes.docPatch!(docM);
    expect(mAfter.entities.some((e) => e.id === mf1.id || e.id === mf2.id)).toBe(false);
    expect(mAfter.entities.find((e) => e.id === mWorktop.id)).toEqual(mWorktop);

    const docMCav = createBlankDocument('MetresCavity', 'm');
    const mcf1 = lineAt(docMCav, 0, 0, 5, 0);
    const mcm1 = lineAt(docMCav, 0, 0.15, 2.25, 0.15);
    const mcm2 = lineAt(docMCav, 2.0, 0.15, 5, 0.15);
    const mcf2 = lineAt(docMCav, 0, 0.3, 5, 0.3);
    const mcDoor = addInsert(docMCav, 'DOOR-SINGLE-90', 1.8, 0.15, 0.01);
    const mcRes = cutOpeningInLineWall(docMCav, mcf1.id, mcDoor.id, { x: 0.5, y: 0 }, { point: { x: 0.5, y: 0.3 }, entityId: mcf2.id });
    expect(mcRes.aligned).toBe(true);
    expect(mcRes.cavityCutCount).toBe(1);
    expect(mcRes.doc.entities.some((e) => e.id === mcm1.id || e.id === mcm2.id)).toBe(false);
    const mcRem = mcRes.doc.entities.filter((e): e is LineEntity => e.type === 'line' && !e.wallJamb && Math.abs(e.p1.y - 0.15) < 1e-6 && Math.abs(e.p2.y - 0.15) < 1e-6);
    expect(mcRem).toHaveLength(2);
    expect(mcRem.every((p) => Math.max(p.p1.x, p.p2.x) <= 1.761 || Math.min(p.p1.x, p.p2.x) >= 2.739)).toBe(true);
  });

  it('WALLOPENING cuts a tight straddling double-line wall in 1 click despite a parallel worktop/furniture line 600 mm away', () => {
    const doc = createBlankDocument('Worktop', 'mm');
    const f1 = lineAt(doc, 0, 2500, 4500, 2500);
    const f2 = lineAt(doc, 0, 2700, 4500, 2700);
    const worktop = lineAt(doc, 0, 3300, 4500, 3300);
    const counterOtherSide = lineAt(doc, 0, 1900, 4500, 1900);
    const door = addInsert(doc, 'DOOR-SINGLE-90', 1800, 2600, 10);

    // Verb-first 1-click on door swing
    const st = startCommand('WALLOPENING', doc, new Set()).nextState!;
    const r = handleCommandPoint(st, { x: 2250, y: 3000 }, doc, 20);
    expect(r.docPatch).toBeDefined();
    expect(r.nextState?.mode).toBeUndefined();
    const after = r.docPatch!(doc);
    expect(after.entities.some((e) => e.id === f1.id)).toBe(false);
    expect(after.entities.some((e) => e.id === f2.id)).toBe(false);
    // Worktop and counter on the other side remain completely untouched
    expect(after.entities.find((e) => e.id === worktop.id)).toEqual(worktop);
    expect(after.entities.find((e) => e.id === counterOtherSide.id)).toEqual(counterOtherSide);
    const jambs = after.entities.filter((e): e is LineEntity => e.type === 'line' && Boolean(e.wallJamb));
    expect(jambs).toHaveLength(2);
    expect(jambs.every((j) => Math.abs(Math.abs(j.p2.y - j.p1.y) - 200) < 1e-6)).toBe(true);

    // Noun-first (door selected) also cuts in 1 step
    const nf = startCommand('WALLOPENING', doc, new Set([door.id]));
    expect(nf.docPatch).toBeDefined();

    // Door OSNAP-snapped onto either wall face (y=2500 or y=2700) with worktop 600 mm away also cuts in 1 click
    for (const faceY of [2500, 2700]) {
      const dSnapDoc = createBlankDocument('WorktopFaceSnap', 'mm');
      const s1 = lineAt(dSnapDoc, 0, 2500, 4500, 2500);
      const s2 = lineAt(dSnapDoc, 0, 2700, 4500, 2700);
      const wt = lineAt(dSnapDoc, 0, 3300, 4500, 3300);
      const snapDoor = addInsert(dSnapDoc, 'DOOR-SINGLE-90', 1800, faceY, 10);
      const snapCut = startCommand('WALLOPENING', dSnapDoc, new Set([snapDoor.id]));
      expect(snapCut.docPatch).toBeDefined();
      const snapAfter = snapCut.docPatch!(dSnapDoc);
      expect(snapAfter.entities.some((e) => e.id === s1.id)).toBe(false);
      expect(snapAfter.entities.some((e) => e.id === s2.id)).toBe(false);
      expect(snapAfter.entities.find((e) => e.id === wt.id)).toEqual(wt);
    }

    // Still asks when a 3rd parallel line is close (e.g. 150 mm cavity wall, not a distant worktop)
    const docClose = createBlankDocument('Close3', 'mm');
    lineAt(docClose, 0, 0, 4500, 0);
    lineAt(docClose, 0, 150, 4500, 150);
    lineAt(docClose, 0, 300, 4500, 300);
    const dClose = addInsert(docClose, 'DOOR-SINGLE-90', 1800, 160, 10);
    const ask = startCommand('WALLOPENING', docClose, new Set([dClose.id]));
    expect(ask.docPatch).toBeUndefined();
    expect(ask.nextState?.mode).toBe('WALL');
  });

  it('WALLOPENING prioritizes a door/window over an overlapping single-line PLINE or RECTANG when clicked at the hinge', () => {
    const doc = createBlankDocument('SinglePline', 'mm');
    const rect: CadEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 5000, y: 0 },
        { x: 5000, y: 4000 },
        { x: 0, y: 4000 },
      ],
    };
    doc.entities.push(rect);
    addInsert(doc, 'DOOR-SINGLE-90', 1800, 0, 10);

    // Clicking directly on the door hinge lying right on top of the RECTANG edge (y=0) cuts in 1 click
    const st = startCommand('WALLOPENING', doc, new Set()).nextState!;
    const r = handleCommandPoint(st, { x: 1780, y: 0 }, doc, 30);
    expect(r.docPatch).toBeDefined();
    expect(r.nextState?.mode).toBeUndefined();
    const after = r.docPatch!(doc);
    expect(after.entities.some((e) => e.id === rect.id)).toBe(false);

    // Clicking on the wall far away from the door still enters wall-first mode
    const w = handleCommandPoint(st, { x: 500, y: 0 }, doc, 30);
    expect(w.nextState?.mode).toBe('DOOR');
    expect(w.nextState?.entityIds).toEqual([rect.id]);
  });

  it('WINDOW-120 has vertically centred origin (y=-10..10), cuts in 1 click when snapped to a wall face, and keeps legacy DXF compatibility', () => {
    const doc = createBlankDocument('WinCentered', 'mm');
    const f1 = lineAt(doc, 0, 0, 5000, 0);
    const f2 = lineAt(doc, 0, 200, 5000, 200);
    // Snapping WINDOW-120 directly onto the top wall face (y=200)
    const win = addInsert(doc, 'WINDOW-120', 1800, 200, 10);
    expect(doc.blocks[win.blockName].wallCenterY).toBe(0);
    expect(currentOpeningCenter(win, doc)).toEqual({ x: 2400, y: 200 });

    // 1-click cut centres the window at y=100 and cuts both faces
    const st = startCommand('WALLOPENING', doc, new Set()).nextState!;
    const r = handleCommandPoint(st, { x: 2400, y: 200 }, doc, 30);
    expect(r.docPatch).toBeDefined();
    const after = r.docPatch!(doc);
    expect(after.entities.some((e) => e.id === f1.id)).toBe(false);
    expect(after.entities.some((e) => e.id === f2.id)).toBe(false);
    const placed = after.entities.find((e) => e.id === win.id) as InsertEntity;
    expect(currentOpeningCenter(placed, after).y).toBeCloseTo(100, 6);

    // Legacy pre-fix DXF WINDOW-120 (0..20 without wallCenterY) still resolves centre at y=10 (100 at scale 10)
    const legacyDoc = createBlankDocument('LegacyWin', 'mm');
    legacyDoc.blocks['WINDOW-120'] = {
      name: 'WINDOW-120',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(legacyDoc),
          id: createId(),
          type: 'polyline',
          closed: true,
          vertices: [
            { x: 0, y: 0 },
            { x: 120, y: 0 },
            { x: 120, y: 20 },
            { x: 0, y: 20 },
          ],
        },
      ],
    };
    const legacyIns: InsertEntity = {
      ...makeBaseProps(legacyDoc),
      id: createId(),
      type: 'insert',
      blockName: 'WINDOW-120',
      position: { x: 1000, y: 0 },
      scaleX: 10,
      scaleY: 10,
      rotation: 0,
    };
    legacyDoc.entities.push(legacyIns);
    expect(currentOpeningCenter(legacyIns, legacyDoc)).toEqual({ x: 1600, y: 100 });
  });
});
