import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadEntity, type DimensionEntity, type HatchEntity } from '@core/index';
import { parseDwg } from '@dwg/reader';
import { parseDxfBytesWithStats } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { deserializeProject, serializeProject } from '@export/projectIO';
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
    { ...base, id: 'label', type: 'text', position: { x: 25, y: 70 }, height: 2, rotation: 0, text: '1' },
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

describe.each(transforms)('agent $action copy', transform => {
  it('keeps internal links, with one undo for geometry, rules and wires', async () => {
    const doc = assembly();
    const mgr = new AgentSessionManager(doc);
    const copies = await copy(mgr, transform);
    checkPlate(copies);
    const [, , , wall, door, a, b, wire, label, line] = copies;
    const gap = wall.type === 'mline' && wall.openings?.[0];
    expect.soft(gap).toMatchObject({ insertId: door.id, offsetAlong: transform.action === 'scale' ? 80 : 40 });
    expect.soft(gap && gap.id).not.toBe('gap');
    const next = mgr.getDocument();
    expect.soft(next.constraints?.[1]).toMatchObject({ id: expect.not.stringMatching(/^rule$/),
      kind: transform.action === 'rotate' ? 'vertical' : 'horizontal', entityIds: [line.id] });
    expect.soft(next.wireNets?.[1]).toMatchObject({ id: expect.not.stringMatching(/^net$/), entityId: wire.id,
      labelEntityId: label.id, from: { insertId: a.id, pinId: 'p' }, to: { insertId: b.id, pinId: 'p' } });
    expect(next.entities.slice(0, doc.entities.length)).toEqual(doc.entities);
    expect(mgr.undo()).toMatchObject({ applied: 1, undoRemaining: 0, doc: {
      entities: doc.entities, constraints: doc.constraints, wireNets: doc.wireNets } });
  });

  it('moves each outline independently through the agent', async () => {
    const mgr = new AgentSessionManager(plate());
    const [outline, dim, fill] = await copy(mgr, transform);
    const x = (dim as DimensionEntity).p1.x;
    for (const [id, dx] of [['plate', 7], [outline.id, 13]] as const) {
      const move = await executeAgentTool(mgr, 'cad_modify_entities', { action: 'move', ids: [id], dx, dy: 0 });
      expect(move.ok).toBe(true);
      const entities = mgr.getDocument().entities;
      const copyX = id === 'plate' ? x : x + dx;
      expect.soft((entities[1] as DimensionEntity).p1.x).toBeCloseTo(17);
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
  const [fill, dim, wall, wire, a] = mgr.getDocument().entities.slice(doc.entities.length);
  expect(result.data).toMatchObject({ skippedLockedIds: ['plate'], missingIds: ['unknown'],
    createdIds: [fill.id, dim.id, wall.id, wire.id, a.id] });
  expect.soft((dim as DimensionEntity).assocRef1).toBeUndefined();
  expect.soft((fill as HatchEntity).associativeIds).toBeUndefined();
  expect.soft(wall.type === 'mline' && !wall.openings?.length).toBe(true);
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
    entityIds: doc.entities.slice(0, 5).map(e => e.id), removeOriginals });
  expect(result.ok, result.error).toBe(true);
  const block = mgr.getDocument().blocks.Panel.entities;
  checkPlate(block);
  expect(block[3].type === 'mline' && block[3].openings?.[0].insertId).toBe(block[4].id);
  expect(mgr.undo()).toMatchObject({ applied: 1, undoRemaining: 0, doc: { entities: doc.entities } });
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
  expect(fills).toHaveLength(2);
  for (const x of [10, 110]) {
    const outline = back.entities.find(e => e.type === 'polyline' && e.vertices[0].x === x);
    const dim = dims.find(e => e.p1.x === x);
    const fill = fills.find(e => Math.min(...e.loops[0].map(p => p.x)) === x);
    expect(outline).toBeDefined();
    expect.soft(dim?.assocRef1?.entityId).toBe(outline!.id);
    expect.soft(dim?.assocRef2?.entityId).toBe(outline!.id);
    expect(fill).toBeDefined();
    if (format === 'F2D') expect.soft(fill?.associativeIds).toEqual([outline!.id]);
  }
});
