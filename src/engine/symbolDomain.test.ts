import { describe, expect, it } from 'vitest';
import {
  CadDocument,
  CadEntity,
  CadUnit,
  computeMLineOutlineSegments,
  createBlankDocument,
  createId,
  describeSymbolSize,
  getAllBuiltInSymbols,
  InsertEntity,
  makeBaseProps,
  MLineEntity,
  symbolUnitScale,
  TextEntity,
} from '@core/index';
import {
  autoNumberWireNets,
  connectBlockPinsWithWire,
  findDuplicateDesignators,
  fixComponentDesignators,
  createRoomAreaTag,
  cutOpeningInLineWall,
  generateElectricalCrossRefReport,
  healSmartWallOpenings,
  insertSmartWallOpening,
  nextFreeWireNumber,
  rerouteConnectedWires,
  resolveBlockPinWorldPosition,
} from '@niche/index';
import { createPlaceBlockCommandState, handleCommandInput, handleCommandPoint, startCommand, type CommandPointMeta } from './commandRunner';
import { resolveInterruptingCommand } from './symbolDomainCommands';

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

  it('finishing PLACEBLOCK clears the selection (the last stamp is not handed to the next tool)', () => {
    const doc = createBlankDocument('P', 'mm');
    const lamp = sym('ELEC-LAMP-PILOT');
    const st = createPlaceBlockCommandState(lamp.block.name, 1, 1, 0, lamp.block);
    const r1 = handleCommandPoint(st, { x: 0, y: 0 }, doc, 2);
    expect(r1.selection?.size).toBe(1);
    const done = handleCommandInput(r1.nextState!, '', r1.docPatch!(doc), null, 2);
    expect(done.nextState).toBeNull();
    expect(done.selection?.size).toBe(0);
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

  it('noun-first WIRECONNECT picks the closest free pins, not blindly the first pin', () => {
    const doc = createBlankDocument('Elec', 'mm');
    const f1 = addInsert(doc, 'ELEC-FUSE', 0, 0); // pins 1 (-18,0) and 2 (18,0)
    const h1 = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0); // pins X1 (82,0) X2 (118,0)
    const res = startCommand('WIRECONNECT', doc, new Set([f1.id, h1.id]));
    expect(res.docPatch).toBeDefined();
    const after = res.docPatch!(doc);
    const net = after.wireNets![0];
    expect(net.from).toEqual({ insertId: f1.id, pinId: '2' });
    expect(net.to).toEqual({ insertId: h1.id, pinId: 'X1' });
    // stays active (continuous) for more wires
    expect(res.nextState?.name).toBe('WIRECONNECT');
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

  it('ROOMTAG text height follows the room size and drawing units; name + area on layer A-ROOM; Danish comma', () => {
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
      // ~220 mm high in a 4.85 m room: readable at normal zoom (was a fixed 12 units)
      expect(res.tagEntity!.height / f).toBeCloseTo(4850 / 22, 3);
      expect(res.tagEntity!.layer).toBe('A-ROOM');
    }
    // small room stays inside: min 100 mm unless the room is tiny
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
    expect(createRoomAreaTag(small, { x: 600, y: 450 }).tagEntity!.height).toBeCloseTo(100, 6);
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
    const tiny = handleCommandPoint(a.nextState!, { x: 2, y: 300 }, doc, 40);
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
});
