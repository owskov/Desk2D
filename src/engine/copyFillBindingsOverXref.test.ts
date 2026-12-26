import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  type CadDocument,
  type CadEntity,
  type HatchEntity,
  type MLineEntity,
  type XrefEntity,
} from '@core/index';
import { AgentSessionManager, executeAgentTool } from '../libs/agent';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

/**
 * skravering-over-xref-02: where the fill draw-order fix meets copy-bindinger-aabninger.
 * A room in the current drawing (boundary, hatch, wall with door opening, constrained line and a wire net)
 * sits over an XREF with filled rooms. COPY and MIRROR put the copy on the other filled XREF room.
 */
function makeRoomOverFilledXref(): CadDocument {
  const doc = createBlankDocument('RoomOverXref', 'mm');
  const base = makeBaseProps(doc);
  doc.blocks.DOOR = {
    name: 'DOOR',
    basePoint: { x: 0, y: 0 },
    wallCenterY: 0,
    entities: [{ ...base, id: 'door_leaf', type: 'line', p1: { x: -10, y: 0 }, p2: { x: 10, y: 0 } }],
  };
  doc.blocks.PART = {
    name: 'PART',
    basePoint: { x: 0, y: 0 },
    connectionPins: [{ id: 'p', name: 'P', position: { x: 0, y: 0 } }],
    entities: [{ ...base, id: 'part_edge', type: 'line', p1: { x: -2, y: 0 }, p2: { x: 2, y: 0 } }],
  };
  const xrefFill = (id: string, x0: number, x1: number): CadEntity => ({
    ...base,
    id,
    layer: 'XREF_ROOM_FILL',
    type: 'hatch',
    pattern: 'SOLID',
    solidOpacity: 1,
    scale: 1,
    angle: 0,
    loops: [[{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 100 }, { x: x0, y: 100 }]],
  });
  const xref: XrefEntity = {
    ...base,
    id: 'xr1',
    type: 'xref',
    name: 'xref-filled-rooms',
    fileName: 'xref-filled-rooms.dxf',
    position: { x: 0, y: 0 },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    opacity: 0.65,
    loaded: true,
    layers: [
      { name: 'XREF_ROOM_FILL', color: '#808080', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    ],
    entities: [xrefFill('xr-fill-left', 0, 150), xrefFill('xr-fill-right', 150, 300)],
  };
  doc.entities = [
    xref,
    { ...base, id: 'room', type: 'polyline', closed: true, vertices: [{ x: 10, y: 10 }, { x: 140, y: 10 }, { x: 140, y: 90 }, { x: 10, y: 90 }] },
    {
      ...base,
      id: 'wall',
      type: 'mline',
      points: [{ x: 10, y: 10 }, { x: 140, y: 10 }],
      width: 4,
      closed: false,
      justification: 'zero',
      caps: true,
      openings: [{ id: 'gap1', insertId: 'door', segmentIndex: 0, offsetAlong: 60, width: 20 }],
    },
    { ...base, id: 'door', type: 'insert', blockName: 'DOOR', position: { x: 70, y: 10 }, rotation: 0, scaleX: 1, scaleY: 1 },
    { ...base, id: 'Lh', type: 'line', p1: { x: 20, y: 80 }, p2: { x: 60, y: 80 } },
    { ...base, id: 'S1', type: 'insert', blockName: 'PART', position: { x: 30, y: 40 }, rotation: 0, scaleX: 1, scaleY: 1 },
    { ...base, id: 'S2', type: 'insert', blockName: 'PART', position: { x: 50, y: 40 }, rotation: 0, scaleX: 1, scaleY: 1 },
    { ...base, id: 'W1', type: 'polyline', closed: false, vertices: [{ x: 30, y: 40 }, { x: 50, y: 40 }] },
    // The current drawing's own line and text in the right room, where COPY and MIRROR land.
    { ...base, id: 'l-right', type: 'line', p1: { x: 170, y: 30 }, p2: { x: 280, y: 70 } },
    { ...base, id: 't-right', type: 'text', position: { x: 200, y: 50 }, text: 'R2', height: 6, rotation: 0, align: 'left' },
  ];
  doc.constraints = [
    { id: 'c_h', category: 'geometric', kind: 'horizontal', entityIds: ['Lh'] },
    { id: 'c_len', category: 'dimensional', kind: 'distance', entityIds: ['Lh'], expression: '40', targetValue: 40 },
  ];
  doc.wireNets = [
    { id: 'net1', wireNumber: 'W001', entityId: 'W1', from: { insertId: 'S1', pinId: 'p' }, to: { insertId: 'S2', pinId: 'p' } },
  ];
  // The room's own fill, made with HATCH by clicking inside the room.
  doc.settings.hatchPattern = 'ANSI31';
  const hatched = handleCommandPoint(startCommand('HATCH', doc, new Set()).nextState!, { x: 100, y: 60 }, doc, 2);
  expect(hatched.docPatch, 'HATCH click inside the room').toBeTruthy();
  return hatched.docPatch!(doc);
}

const ROOM_IDS = ['room', 'wall', 'door', 'Lh', 'S1', 'S2', 'W1'];

function runCopyOrMirror(doc: CadDocument, cmd: 'COPY' | 'MIRROR', ids: string[]) {
  if (cmd === 'COPY') {
    let s = startCommand('COPY', doc, new Set(ids)).nextState!;
    s = handleCommandPoint(s, { x: 0, y: 0 }, doc, 2).nextState!;
    return handleCommandPoint(s, { x: 150, y: 0 }, doc, 2);
  }
  let s = startCommand('MIRROR', doc, new Set(ids)).nextState!;
  s = handleCommandPoint(s, { x: 150, y: 0 }, doc, 2).nextState!;
  s = handleCommandPoint(s, { x: 150, y: 100 }, doc, 2).nextState!;
  return handleCommandInput(s, 'N', doc, null, 2);
}

describe('skravering-over-xref-02: COPY and MIRROR of a room with fill, bindings and door over a filled XREF', () => {
  for (const cmd of ['COPY', 'MIRROR'] as const) {
    it(`${cmd}: copied fill is visible over the XREF fill, copy owns its bindings and opening, original untouched, one undo step`, () => {
      const before = makeRoomOverFilledXref();
      const hatch = before.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
      expect(hatch).toBeTruthy();
      const snapshot = structuredClone(before);
      const ids = [...ROOM_IDS, hatch.id];

      const res = runCopyOrMirror(before, cmd, ids);
      expect(res.pushUndo).toBe(true);
      expect(res.docPatch).toBeTruthy();
      const after = res.docPatch!(before);

      // Original document object is never mutated, so the single undo snapshot restores it exactly.
      expect(before).toEqual(snapshot);

      const origIds = new Set(before.entities.map((e) => e.id));
      const newEnts = after.entities.filter((e) => !origIds.has(e.id));
      expect(newEnts).toHaveLength(ids.length);
      const idx = (id: string) => after.entities.findIndex((e) => e.id === id);
      const newOfType = <T extends CadEntity['type']>(t: T) => newEnts.filter((e) => e.type === t);

      // 1) Fill: the copied hatch lies above the XREF (with its filled rooms) and below the copy's own lines.
      const [cHatch] = newOfType('hatch');
      expect(cHatch).toBeTruthy();
      const iHatch = idx(cHatch.id);
      expect(iHatch).toBeGreaterThan(idx('xr1'));
      const cRoom = newEnts.find((e) => e.type === 'polyline' && (e as { closed?: boolean }).closed)!;
      const cWall = newOfType('mline')[0] as MLineEntity;
      const cLh = newOfType('line')[0];
      for (const e of [cRoom, cWall, cLh]) expect(iHatch, `fill below ${e.type}`).toBeLessThan(idx(e.id));
      // ...and below the line and text already drawn in the room it lands on.
      expect(iHatch, 'fill below l-right').toBeLessThan(idx('l-right'));
      expect(iHatch, 'fill below t-right').toBeLessThan(idx('t-right'));
      // The original fill also stays above the XREF.
      expect(idx(hatch.id)).toBeGreaterThan(idx('xr1'));

      // 2) Copy owns its opening, pointing at the copied door with a fresh id.
      const cDoor = newEnts.find((e) => e.type === 'insert' && (e as { blockName?: string }).blockName === 'DOOR')!;
      expect(cDoor).toBeTruthy();
      expect(cWall.openings).toHaveLength(1);
      expect(cWall.openings![0].id).not.toBe('gap1');
      expect(cWall.openings![0].insertId).toBe(cDoor.id);

      // 3) Copy owns its constraints and wire net.
      expect(after.constraints).toHaveLength(snapshot.constraints!.length * 2);
      const copiedConstraints = after.constraints!.slice(snapshot.constraints!.length);
      for (const c of copiedConstraints) {
        expect(c.entityIds).toEqual([cLh.id]);
        expect(['c_h', 'c_len']).not.toContain(c.id);
      }
      expect(copiedConstraints.map((c) => c.kind).sort()).toEqual(['distance', 'horizontal']);
      expect(after.wireNets).toHaveLength(2);
      const cNet = after.wireNets![1];
      const cParts = newEnts.filter((e) => e.type === 'insert' && (e as { blockName?: string }).blockName === 'PART').map((e) => e.id);
      const cWire = newEnts.find((e) => e.type === 'polyline' && !(e as { closed?: boolean }).closed)!;
      expect(cNet.id).not.toBe('net1');
      expect(cNet.entityId).toBe(cWire.id);
      expect(cParts).toContain(cNet.from.insertId);
      expect(cParts).toContain(cNet.to.insertId);

      // 4) Original untouched: same entities (by id and content), same constraints, wire net and opening.
      for (const orig of snapshot.entities) {
        expect(after.entities.find((e) => e.id === orig.id)).toEqual(orig);
      }
      expect(after.constraints!.slice(0, snapshot.constraints!.length)).toEqual(snapshot.constraints);
      expect(after.wireNets![0]).toEqual(snapshot.wireNets![0]);
    });
  }

  it('AI copy of the same room: one Undo removes fill, bindings, net and opening together; Redo brings them back', async () => {
    const before = makeRoomOverFilledXref();
    const hatch = before.entities.find((e) => e.type === 'hatch')!;
    const mgr = new AgentSessionManager(before);
    const res = await executeAgentTool(mgr, 'cad_modify_entities', { action: 'move', dx: 150, dy: 0, ids: [...ROOM_IDS, hatch.id], copy: true });
    expect(res.ok, res.error).toBe(true);
    const after = mgr.getDocument();
    expect(after.entities).toHaveLength(before.entities.length + ROOM_IDS.length + 1);
    expect(after.constraints).toHaveLength(4);
    expect(after.wireNets).toHaveLength(2);
    const origIds = new Set(before.entities.map((e) => e.id));
    const cHatchIdx = after.entities.findIndex((e) => e.type === 'hatch' && !origIds.has(e.id));
    expect(cHatchIdx).toBeGreaterThan(after.entities.findIndex((e) => e.id === 'xr1'));
    expect(cHatchIdx).toBeLessThan(after.entities.findIndex((e) => e.id === 'l-right'));

    expect(mgr.undo()).toMatchObject({ applied: 1, undoRemaining: 0 });
    expect(mgr.getDocument().entities).toEqual(before.entities);
    expect(mgr.getDocument().constraints).toEqual(before.constraints);
    expect(mgr.getDocument().wireNets).toEqual(before.wireNets);
    expect(mgr.redo()).toMatchObject({ applied: 1, redoRemaining: 0 });
    expect(mgr.getDocument().entities).toEqual(after.entities);
    expect(mgr.getDocument().constraints).toEqual(after.constraints);
    expect(mgr.getDocument().wireNets).toEqual(after.wireNets);
  });
});
