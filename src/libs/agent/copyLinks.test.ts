import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadEntity, type DimensionEntity, type HatchEntity } from '@core/index';
import { parseDwg } from '@dwg/reader';
import { parseDxfBytesWithStats } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { syncAssociativeDimensions, syncAssociativeHatches } from '@parametric/index';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { AgentSessionManager, executeAgentTool } from './index';

const transforms = [
  { action: 'move', dx: 100, dy: 20 },
  { action: 'rotate', angleDeg: 90 },
  { action: 'scale', factor: 2 },
  { action: 'mirror', axisP1: { x: 0, y: 0 }, axisP2: { x: 0, y: 1 } },
];

function plate() {
  const doc = createBlankDocument('Plate', 'mm');
  const base = makeBaseProps(doc);
  const vertices = [{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 30 }, { x: 10, y: 30 }];
  doc.entities = [
    { ...base, id: 'plate', type: 'polyline', vertices, closed: true, groupId: 'pair', dxfHandle: 'AB' },
    { ...base, id: 'dim', type: 'dimension', dimType: 'aligned', p1: vertices[0], p2: vertices[1], textPos: { x: 30, y: 5 },
      assocRef1: { entityId: 'plate', pointRole: 'vertex', vertexIndex: 0 },
      assocRef2: { entityId: 'plate', pointRole: 'vertex', vertexIndex: 1 } },
    { ...base, id: 'fill', type: 'hatch', loops: [vertices], pattern: 'ANSI31', scale: 1, angle: 0,
      associativeIds: ['plate'], groupId: 'pair' },
  ];
  return doc;
}

function assembly() {
  const doc = plate();
  const base = makeBaseProps(doc);
  const origin = { x: 0, y: 0 };
  doc.blocks.PART = { name: 'PART', basePoint: origin, connectionPins: [{ id: 'p', name: 'P', position: origin }],
    entities: [{ ...base, id: 'edge', type: 'line', p1: { x: -5, y: 0 }, p2: { x: 5, y: 0 } }] };
  const part = { ...base, type: 'insert', blockName: 'PART', rotation: 0, scaleX: 1, scaleY: 1 } as const;
  doc.entities.push(
    { ...base, type: 'mline', id: 'wall', points: [origin, { x: 100, y: 0 }], width: 4, closed: false,
      justification: 'zero', caps: true, openings: [{ id: 'gap', insertId: 'door', segmentIndex: 0, offsetAlong: 40, width: 10 }] },
    { ...part, id: 'door', position: { x: 40, y: 0 } },
    { ...part, id: 'a', position: { x: 10, y: 70 } },
    { ...part, id: 'b', position: { x: 40, y: 70 } },
    { ...base, id: 'wire', type: 'polyline', vertices: [{ x: 10, y: 70 }, { x: 40, y: 70 }], closed: false },
    { ...base, id: 'label', type: 'text', position: { x: 25, y: 70 }, height: 2, rotation: 0, text: '1', align: 'center' },
    { ...base, id: 'line', type: 'line', p1: origin, p2: { x: 30, y: 0 } },
  );
  doc.constraints = [{ id: 'rule', category: 'geometric', kind: 'horizontal', entityIds: ['line'] }];
  doc.wireNets = [{ id: 'net', entityId: 'wire', wireNumber: '1', labelEntityId: 'label',
    from: { insertId: 'a', pinId: 'p' }, to: { insertId: 'b', pinId: 'p' } }];
  return doc;
}

async function copy(mgr: AgentSessionManager, transform = transforms[0], ids = mgr.getDocument().entities.map(e => e.id)) {
  const result = await executeAgentTool(mgr, 'cad_modify_entities', { ...transform, ids, copy: true });
  expect(result.ok, result.error).toBe(true);
  const created = result.data!.createdIds as string[];
  const copies = mgr.getDocument().entities.slice(-created.length);
  expect(copies.map(e => e.id)).toEqual(created);
  expect(new Set(created).size).toBe(created.length);
  return copies;
}

function checkPlate([outline, dim, fill]: CadEntity[]) {
  expect(outline.id).not.toBe('plate');
  expect.soft(outline.dxfHandle).toBeUndefined();
  expect.soft(outline.groupId).toBeTruthy();
  expect.soft(outline.groupId).not.toBe('pair');
  expect.soft(fill.groupId).toBe(outline.groupId);
  expect.soft((dim as DimensionEntity).assocRef1?.entityId).toBe(outline.id);
  expect.soft((dim as DimensionEntity).assocRef2?.entityId).toBe(outline.id);
  expect.soft((fill as HatchEntity).associativeIds).toEqual([outline.id]);
}

function commandCopy(doc: ReturnType<typeof assembly>, action: string, ids = doc.entities.map(e => e.id)) {
  const cmd = action === 'move' ? 'COPY' : action === 'mirror' ? 'MIRROR' : action === 'scale' ? 'SCALE' : 'ROTATE';
  const start = startCommand(cmd, doc, new Set(ids)).nextState!;
  const first = handleCommandPoint(start, { x: 0, y: 0 }, doc, 2).nextState!;
  if (cmd === 'COPY') return handleCommandPoint(first, { x: 100, y: 20 }, doc, 2).docPatch!(doc);
  if (cmd === 'MIRROR') {
    const axis = handleCommandPoint(first, { x: 0, y: 1 }, doc, 2).nextState!;
    return handleCommandInput(axis, 'N', doc, null, 2).docPatch!(doc);
  }
  const copying = handleCommandInput(first, 'C', doc, null, 2).nextState!;
  return handleCommandInput(copying, cmd === 'SCALE' ? '2' : '90', doc, null, 2).docPatch!(doc);
}

it('ROTATE Copy warns on the existing outline and links the dimension and hatch to the new one by click or angle', () => {
  const doc = plate();
  const ids = new Set(doc.entities.map(e => e.id));
  doc.entities.push({ ...makeBaseProps(doc), id: 'target', type: 'polyline', closed: true,
    vertices: [{ x: -10, y: 10 }, { x: -10, y: 50 }, { x: -30, y: 50 }, { x: -30, y: 10 }] });
  for (const mode of ['click', 'angle']) {
    const start = startCommand('ROTATE', doc, ids).nextState!;
    const first = handleCommandPoint(start, { x: 0, y: 0 }, doc, 2).nextState!;
    const copying = handleCommandInput(first, 'C', doc, null, 2).nextState!;
    const result = mode === 'click'
      ? handleCommandPoint(copying, { x: 0, y: 10 }, doc, 2)
      : handleCommandInput(copying, '90', doc, null, 2);
    const next = result.docPatch!(doc);
    expect(next.entities).toHaveLength(7);
    expect(next.entities.slice(0, 4)).toEqual(doc.entities);
    const copies = next.entities.slice(4);
    expect(copies[0].id).not.toBe('target');
    checkPlate(copies);
    expect(result.pushUndo).toBe(true);
    expect.soft(result.logs, mode).toEqual(['ROTATE: 1 copy lies exactly on top of an existing object. Press Ctrl+Z to undo.']);
  }
});

describe.each(transforms)('agent $action copy', transform => {
  it('matches command links for the wall, rule and wire and undoes in one step', async () => {
    const doc = assembly();
    const mgr = new AgentSessionManager(doc);
    const copies = await copy(mgr, transform);
    checkPlate(copies);
    const next = mgr.getDocument();
    const reference = commandCopy(doc, transform.action);
    // Separate copy operations generate distinct IDs. Compare geometry after checking
    // that each opening belongs to its own copied door, never to the source door.
    const copiedOpening = (entities: CadEntity[]) => {
      const wall = entities[3];
      if (wall.type !== 'mline') throw Error('Expected copied wall');
      expect(wall.openings).toHaveLength(1);
      const { id, insertId, ...geometry } = wall.openings![0];
      expect(id).toBeTruthy();
      expect(id).not.toBe('gap');
      expect(insertId).toBe(entities[4].id);
      expect(insertId).not.toBe('door');
      return geometry;
    };
    expect(copiedOpening(copies)).toEqual(copiedOpening(reference.entities.slice(doc.entities.length)));
    const refCopies = reference.entities.slice(doc.entities.length);
    const copiedConstraint = (d: typeof next, ents: CadEntity[]) => {
      expect(d.constraints).toHaveLength(2);
      expect(d.constraints![0]).toEqual(doc.constraints![0]);
      const { id, entityIds, ...rest } = d.constraints![1];
      expect(id).toBeTruthy();
      expect(id).not.toBe('rule');
      expect(entityIds).toEqual([ents[9].id]);
      return rest;
    };
    expect(copiedConstraint(next, copies)).toEqual(copiedConstraint(reference, refCopies));
    const copiedWireNet = (d: typeof next, ents: CadEntity[]) => {
      expect(d.wireNets).toHaveLength(2);
      expect(d.wireNets![0]).toEqual(doc.wireNets![0]);
      const { id, entityId, labelEntityId, from, to, ...rest } = d.wireNets![1];
      expect(id).toBeTruthy();
      expect(id).not.toBe('net');
      expect(entityId).toBe(ents[7].id);
      expect(labelEntityId).toBe(ents[8].id);
      expect(from).toEqual({ insertId: ents[5].id, pinId: 'p' });
      expect(to).toEqual({ insertId: ents[6].id, pinId: 'p' });
      return rest;
    };
    expect(copiedWireNet(next, copies)).toEqual(copiedWireNet(reference, refCopies));
    expect(next.entities.slice(0, doc.entities.length)).toEqual(reference.entities.slice(0, doc.entities.length));
    expect(mgr.undo()).toMatchObject({ applied: 1, undoRemaining: 0, doc: {
      entities: doc.entities, constraints: doc.constraints, wireNets: doc.wireNets } });
  });

  it('keeps each dimension and hatch on its own outline after MOVE', async () => {
    const mgr = new AgentSessionManager(plate());
    const [outline, dim, fill] = await copy(mgr, transform);
    const x = (dim as DimensionEntity).p1.x;
    let doc = mgr.getDocument();
    for (const [id, dx] of [['plate', 7], [outline.id, 13]] as const) {
      const start = startCommand('MOVE', doc, new Set([id])).nextState!;
      const first = handleCommandPoint(start, { x: 0, y: 0 }, doc, 2).nextState!;
      const moved = handleCommandPoint(first, { x: dx, y: 0 }, doc, 2).docPatch!(doc);
      doc = syncAssociativeHatches(syncAssociativeDimensions(moved), doc);
      const entities = doc.entities;
      const copyX = id === 'plate' ? x : x + dx;
      expect.soft((entities[1] as DimensionEntity).p1.x).toBeCloseTo(17);
      expect.soft((entities[2] as HatchEntity).loops[0][0].x).toBeCloseTo(17);
      expect.soft((entities[4] as DimensionEntity).p1.x).toBeCloseTo(copyX);
      expect.soft((entities[5] as HatchEntity).loops[0][0].x).toBeCloseTo(copyX);
      expect(entities[5].id).toBe(fill.id);
    }
  });
});

it('drops external links, including targets omitted by a layer lock', async () => {
  const doc = assembly();
  doc.layers.push({ ...doc.layers[0], name: 'Locked', locked: true });
  doc.entities[0].layer = 'Locked';
  const mgr = new AgentSessionManager(doc);
  const result = await executeAgentTool(mgr, 'cad_modify_entities', { ...transforms[0], copy: true,
    ids: ['fill', 'dim', 'plate', 'wall', 'wire', 'a', 'unknown', 'fill'] });
  // The copies come in the order of the ids asked for; a copied fill takes its own place in the draw order
  // (behind only what it overlaps), so they are found by id, not by their place in the drawing.
  const created = (result.data as { createdIds: string[] }).createdIds;
  const added = mgr.getDocument().entities.slice(doc.entities.length);
  expect(added.map((e) => e.id).sort()).toEqual([...created].sort());
  const [fill, dim, wall, wire, a] = created.map((id) => added.find((e) => e.id === id)!);
  expect([fill, dim, wall, wire, a].map((e) => e.type)).toEqual(['hatch', 'dimension', 'mline', 'polyline', 'insert']);
  expect(result.data).toMatchObject({ skippedLockedIds: ['plate'], missingIds: ['unknown'],
    createdIds: [fill.id, dim.id, wall.id, wire.id, a.id] });
  expect.soft((dim as DimensionEntity).assocRef1).toBeUndefined();
  expect.soft((fill as HatchEntity).associativeIds).toBeUndefined();
  const reference = commandCopy(doc, 'move', ['wall']).entities.at(-1)!;
  expect(wall.type === 'mline' && wall.openings).toEqual(reference.type === 'mline' && reference.openings);
  expect(mgr.getDocument().wireNets).toEqual(doc.wireNets);
});

it('rejects the entire copy if one object crosses the coordinate limit', async () => {
  const mgr = new AgentSessionManager(plate());
  const result = await executeAgentTool(mgr, 'cad_modify_entities', { action: 'move', ids: ['dim', 'plate'], copy: true, dx: 1e12, dy: 0 });
  expect(result.error).toMatch(/out-of-range/);
  expect(mgr.undo().applied).toBe(0);
  expect(mgr.getDocument().entities).toHaveLength(3);
});

it('copies a complete nest as one new run with a translated sheet origin', async () => {
  const doc = plate();
  const sheetBox = { x: 5, y: 6, w: 80, h: 60 };
  for (const e of doc.entities) e.nestCopy = { run: 'old', role: 'part', sheet: 0, sheetBox };
  const mgr = new AgentSessionManager(doc);
  const copies = await copy(mgr);
  expect.soft(copies[0].nestCopy?.run).not.toBe('old');
  for (const e of copies) expect(e.nestCopy).toMatchObject({ run: copies[0].nestCopy?.run, sheetBox: { ...sheetBox, x: 105, y: 26 } });
  expect(mgr.getDocument().entities[0].nestCopy?.sheetBox).toEqual(sheetBox);
});

it.each([true, false])('keeps links inside block definitions (replace originals %s)', async removeOriginals => {
  const doc = assembly();
  const mgr = new AgentSessionManager(doc);
  const result = await executeAgentTool(mgr, 'cad_manage_layers_blocks', { action: 'create_block', blockName: 'Panel',
    entityIds: doc.entities.slice(0, 3).map(e => e.id), removeOriginals });
  expect(result.ok, result.error).toBe(true);
  const block = mgr.getDocument().blocks.Panel.entities;
  checkPlate(block);
  expect(mgr.undo()).toMatchObject({ applied: 1, undoRemaining: 0, doc: { entities: doc.entities } });
});

it('swaps mirrored arc endpoints and remaps the third dimension point', async () => {
  const doc = plate();
  const base = makeBaseProps(doc);
  const center = { x: 0, y: 0 };
  doc.entities = [
    { ...base, id: 'arc', type: 'arc', center, radius: 5, startAngle: 0, endAngle: Math.PI / 2 },
    { ...base, id: 'angle', type: 'dimension', dimType: 'angular', p1: center, p2: { x: 5, y: 0 }, p3: { x: 0, y: 5 },
      textPos: { x: 7, y: 7 }, assocRef1: { entityId: 'arc', pointRole: 'center' },
      assocRef2: { entityId: 'arc', pointRole: 'start' }, assocRef3: { entityId: 'arc', pointRole: 'end' } },
  ];
  const [arc, dim] = await copy(new AgentSessionManager(doc), transforms[3]);
  expect(dim).toMatchObject({ assocRef1: { entityId: arc.id }, assocRef2: { entityId: arc.id, pointRole: 'end' },
    assocRef3: { entityId: arc.id, pointRole: 'start' } });
});

it.each(['F2D', 'DXF', 'DWG'])('reopens the copied plate in %s', async format => {
  const mgr = new AgentSessionManager(plate());
  await copy(mgr);
  const doc = mgr.getDocument();
  const back = format === 'F2D' ? deserializeProject(serializeProject(doc))
    : format === 'DXF' ? parseDxfBytesWithStats(new TextEncoder().encode(writeDxf(doc)), 'plate.dxf').doc
    : (await parseDwg(serializeDrawingDwg(doc).bytes, 'plate.dwg')).doc;
  const dims = back.entities.filter(e => e.type === 'dimension');
  const fills = back.entities.filter(e => e.type === 'hatch');
  expect(dims).toHaveLength(2);
  // DWG R2000 writes patterned hatches as linework. DXF keeps the hatch, F2D also keeps its link.
  expect(fills).toHaveLength(format === 'DWG' ? 0 : 2);
  for (const x of [10, 110]) {
    const outline = back.entities.find(e => e.type === 'polyline' && e.vertices[0].x === x);
    const dim = dims.find(e => e.p1.x === x);
    const fill = fills.find(e => Math.min(...e.loops[0].map(p => p.x)) === x);
    expect(outline).toBeDefined();
    expect.soft(dim?.assocRef1?.entityId).toBe(outline!.id);
    expect.soft(dim?.assocRef2?.entityId).toBe(outline!.id);
    if (format === 'DWG') {
      const y = x === 10 ? 10 : 30;
      const strokes = back.entities.filter(e => e.type === 'line' && [e.p1, e.p2].every(p =>
        p.x >= x - 1e-6 && p.x <= x + 40 + 1e-6 && p.y >= y - 1e-6 && p.y <= y + 20 + 1e-6));
      expect(strokes).toHaveLength(9);
    } else {
      expect(fill).toBeDefined();
      expect(fill?.associativeIds).toEqual(format === 'F2D' ? [outline!.id] : undefined);
    }
  }
});
