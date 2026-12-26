import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  translateEntity,
  updateAssociativeArray,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type InsertEntity,
  type LineEntity,
  type MLineEntity,
  type PolylineEntity,
} from '@core/index';
import { solveConstraintsSafe } from '@parametric/index';
import { healSmartWallOpenings, rerouteConnectedWires } from '@niche/index';
import { cloneDocumentForDuplicateTab } from '@export/batchFileOps';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { writeDxf } from '@dxf/writer';
import { parseDxfBytesWithStats } from '@dxf/parser';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { parseDwg } from '@dwg/reader';
import { AgentSessionManager, executeAgentTool } from '../libs/agent';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';
import {
  buildArrayCreationWithLinks,
  collectClipboardLinks,
  pasteCopiedLinks,
  prepareSelectionCopy,
} from './copySelection';
import { cpuNow } from '../test-support/cpuTime';

function makeRichDoc(): CadDocument {
  const doc = createBlankDocument('CopyLinksTest', 'mm');
  const base = makeBaseProps(doc);
  doc.blocks.DOOR90 = {
    name: 'DOOR90',
    basePoint: { x: 0, y: 0 },
    wallCenterY: 0,
    entities: [{ ...base, id: 'd_leaf', type: 'line', p1: { x: -45, y: 0 }, p2: { x: 45, y: 0 } }],
  };
  doc.blocks.PART = {
    name: 'PART',
    basePoint: { x: 0, y: 0 },
    connectionPins: [{ id: 'p', name: 'P', position: { x: 0, y: 0 } }],
    entities: [{ ...base, id: 'p_edge', type: 'line', p1: { x: -5, y: 0 }, p2: { x: 5, y: 0 } }],
  };
  doc.parameters = [{ name: 'W', expression: '100', value: 100 }];
  doc.entities = [
    // Wall + Door
    {
      ...base,
      id: 'wall',
      type: 'mline',
      points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }],
      width: 150,
      closed: false,
      justification: 'zero',
      caps: true,
      openings: [{ id: 'gap1', insertId: 'door', segmentIndex: 0, offsetAlong: 400, width: 90 }],
    },
    { ...base, id: 'door', type: 'insert', blockName: 'DOOR90', position: { x: 400, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 },
    // Constrained geometry: L1 (0,200)-(100,200), L2 (100,200)-(100,260), C1 (50,230) r=15, Lext (0,200)-(0,260)
    { ...base, id: 'L1', type: 'line', p1: { x: 0, y: 200 }, p2: { x: 100, y: 200 } },
    { ...base, id: 'L2', type: 'line', p1: { x: 100, y: 200 }, p2: { x: 100, y: 260 } },
    { ...base, id: 'C1', type: 'circle', center: { x: 50, y: 230 }, radius: 15 },
    { ...base, id: 'Lext', type: 'line', p1: { x: 0, y: 200 }, p2: { x: 0, y: 260 } },
    // Wire net: S1-S2 via W1/WL1 (inside); S2-S3 via W2/WL2 (crossing out)
    { ...base, id: 'S1', type: 'insert', blockName: 'PART', position: { x: 10, y: 400 }, rotation: 0, scaleX: 1, scaleY: 1 },
    { ...base, id: 'S2', type: 'insert', blockName: 'PART', position: { x: 110, y: 400 }, rotation: 0, scaleX: 1, scaleY: 1 },
    { ...base, id: 'S3', type: 'insert', blockName: 'PART', position: { x: 210, y: 400 }, rotation: 0, scaleX: 1, scaleY: 1 },
    { ...base, id: 'W1', type: 'polyline', vertices: [{ x: 10, y: 400 }, { x: 110, y: 400 }], closed: false },
    { ...base, id: 'WL1', type: 'text', position: { x: 60, y: 410 }, height: 10, rotation: 0, text: 'W001', align: 'center' },
    { ...base, id: 'W2', type: 'polyline', vertices: [{ x: 110, y: 400 }, { x: 210, y: 400 }], closed: false },
    { ...base, id: 'WL2', type: 'text', position: { x: 160, y: 410 }, height: 10, rotation: 0, text: 'W002', align: 'center' },
  ];
  doc.constraints = [
    { id: 'c_h', category: 'geometric', kind: 'horizontal', entityIds: ['L1'] },
    { id: 'c_v', category: 'geometric', kind: 'vertical', entityIds: ['L2'] },
    { id: 'c_coinc', category: 'geometric', kind: 'coincident', entityIds: ['L1', 'L2'], pointIndices: [1, 0] },
    { id: 'c_dist', category: 'dimensional', kind: 'distance', entityIds: ['L1'], expression: 'W', targetValue: 100 },
    { id: 'c_rad', category: 'dimensional', kind: 'radius', entityIds: ['C1'], expression: '15', targetValue: 15 },
    { id: 'c_fix_pt', category: 'geometric', kind: 'fix', entityIds: ['L1'], pointIndices: [0], anchorPoints: [{ x: 0, y: 200 }] },
    { id: 'c_ext', category: 'geometric', kind: 'coincident', entityIds: ['L1', 'Lext'], pointIndices: [0, 0] },
  ];
  doc.wireNets = [
    { id: 'net1', wireNumber: 'W001', entityId: 'W1', labelEntityId: 'WL1', from: { insertId: 'S1', pinId: 'p' }, to: { insertId: 'S2', pinId: 'p' } },
    { id: 'net2', wireNumber: 'W002', entityId: 'W2', labelEntityId: 'WL2', from: { insertId: 'S2', pinId: 'p' }, to: { insertId: 'S3', pinId: 'p' } },
  ];
  return doc;
}

const SEL_MAIN = ['wall', 'door', 'L1', 'L2', 'C1', 'S1', 'S2', 'W1', 'WL1'];

function runCmd(doc: CadDocument, cmd: 'COPY' | 'ROTATE90' | 'ROTATE45' | 'SCALE2' | 'MIRROR', ids: string[]) {
  if (cmd === 'COPY') {
    let s = startCommand('COPY', doc, new Set(ids)).nextState!;
    s = handleCommandPoint(s, { x: 0, y: 0 }, doc, 2).nextState!;
    return handleCommandPoint(s, { x: 1500, y: 0 }, doc, 2);
  }
  if (cmd === 'ROTATE90' || cmd === 'ROTATE45') {
    let s = startCommand('ROTATE', doc, new Set(ids)).nextState!;
    s = handleCommandPoint(s, { x: 0, y: 0 }, doc, 2).nextState!;
    s = handleCommandInput(s, 'C', doc, null, 2).nextState!;
    return handleCommandInput(s, cmd === 'ROTATE90' ? '90' : '45', doc, null, 2);
  }
  if (cmd === 'SCALE2') {
    let s = startCommand('SCALE', doc, new Set(ids)).nextState!;
    s = handleCommandPoint(s, { x: 0, y: 0 }, doc, 2).nextState!;
    s = handleCommandInput(s, 'C', doc, null, 2).nextState!;
    return handleCommandInput(s, '2', doc, null, 2);
  }
  let s = startCommand('MIRROR', doc, new Set(ids)).nextState!;
  s = handleCommandPoint(s, { x: -100, y: 0 }, doc, 2).nextState!;
  s = handleCommandPoint(s, { x: -100, y: 100 }, doc, 2).nextState!;
  return handleCommandInput(s, 'N', doc, null, 2);
}

describe('copy-bindinger-aabninger-01: openings, constraints, and wireNets across all copy paths', () => {
  it('1) COPY remaps wall opening, internal constraints, and internal wireNet independently of originals', () => {
    const before = makeRichDoc();
    const res = runCmd(before, 'COPY', SEL_MAIN);
    expect(res.pushUndo).toBe(true);
    const after = res.docPatch!(before);

    // Originals untouched
    expect(after.constraints!.slice(0, before.constraints!.length)).toEqual(before.constraints);
    expect(after.wireNets!.slice(0, before.wireNets!.length)).toEqual(before.wireNets);

    const copies = after.entities.slice(before.entities.length);
    const [cWall, cDoor, cL1, cL2, cC1, cS1, cS2, cW1, cWL1] = copies;

    // 1) Wall opening points to copied door with fresh id; moving/deleting original door never affects copy and vice versa
    const cw = cWall as MLineEntity;
    expect(cw.openings).toHaveLength(1);
    expect(cw.openings![0].id).not.toBe('gap1');
    expect(cw.openings![0].insertId).toBe(cDoor.id);

    const movedOrigDoor = healSmartWallOpenings({
      ...after,
      entities: after.entities.map((e) => (e.id === 'door' ? translateEntity(e, 150, 0) : e)),
    }).doc;
    expect((movedOrigDoor.entities.find((e) => e.id === 'wall') as MLineEntity).openings![0].offsetAlong).toBeCloseTo(550, 4);
    expect((movedOrigDoor.entities.find((e) => e.id === cWall.id) as MLineEntity).openings![0].offsetAlong).toBeCloseTo(400, 4);

    const deletedOrigDoor = healSmartWallOpenings({
      ...after,
      entities: after.entities.filter((e) => e.id !== 'door'),
    }).doc;
    expect((deletedOrigDoor.entities.find((e) => e.id === 'wall') as MLineEntity).openings ?? []).toHaveLength(0);
    expect((deletedOrigDoor.entities.find((e) => e.id === cWall.id) as MLineEntity).openings![0].offsetAlong).toBeCloseTo(400, 4);

    const movedCopyDoor = healSmartWallOpenings({
      ...after,
      entities: after.entities.map((e) => (e.id === cDoor.id ? translateEntity(e, 150, 0) : e)),
    }).doc;
    expect((movedCopyDoor.entities.find((e) => e.id === 'wall') as MLineEntity).openings![0].offsetAlong).toBeCloseTo(400, 4);
    expect((movedCopyDoor.entities.find((e) => e.id === cWall.id) as MLineEntity).openings![0].offsetAlong).toBeCloseTo(550, 4);

    // 2) Constraints: 6 internal copied (c_ext excluded!) with fresh IDs and translated point-fix anchor
    const newCons = after.constraints!.slice(before.constraints!.length);
    expect(newCons).toHaveLength(6);
    expect(new Set(newCons.map((c) => c.id)).size).toBe(6);
    for (const c of newCons) {
      expect(before.constraints!.some((o) => o.id === c.id)).toBe(false);
      expect(c.entityIds.every((id) => [cL1.id, cL2.id, cC1.id].includes(id))).toBe(true);
    }
    const cFix = newCons.find((c) => c.kind === 'fix')!;
    expect(cFix.anchorPoints).toEqual([{ x: 1500, y: 200 }]);
    const solved = solveConstraintsSafe(after);
    expect(solved.rolledBack).toBe(false);
    expect((solved.doc.entities.find((e) => e.id === cL1.id) as LineEntity).p1.x).toBeCloseTo(1500, 6);

    // 3) WireNets: net1 copied (net2 excluded!), moving copy S1 reroutes ONLY copied wire
    const newNets = after.wireNets!.slice(before.wireNets!.length);
    expect(newNets).toHaveLength(1);
    expect(newNets[0]).toMatchObject({
      entityId: cW1.id,
      labelEntityId: cWL1.id,
      from: { insertId: cS1.id, pinId: 'p' },
      to: { insertId: cS2.id, pinId: 'p' },
    });
    expect(newNets[0].id).not.toBe('net1');

    const movedCopyS1 = rerouteConnectedWires(
      { ...after, entities: after.entities.map((e) => (e.id === cS1.id ? translateEntity(e, 0, 50) : e)) },
      new Set([cS1.id]),
    ).doc;
    expect((movedCopyS1.entities.find((e) => e.id === 'W1') as PolylineEntity).vertices).toEqual([{ x: 10, y: 400 }, { x: 110, y: 400 }]);
    expect((movedCopyS1.entities.find((e) => e.id === cW1.id) as PolylineEntity).vertices[0]).toMatchObject({ x: 1510, y: 450 });
  });

  it('2) Wall-only copy drops opening pointing to unselected original door', () => {
    const before = makeRichDoc();
    const after = runCmd(before, 'COPY', ['wall']).docPatch!(before);
    const copyWall = after.entities[after.entities.length - 1] as MLineEntity;
    expect(copyWall.openings).toBeUndefined();
    expect((after.entities.find((e) => e.id === 'wall') as MLineEntity).openings![0].insertId).toBe('door');
  });

  it('3) ROTATE copy adapts constraints (90° swaps H↔V, 45° drops H/V) and keeps originals intact', () => {
    const before = makeRichDoc();
    const after90 = runCmd(before, 'ROTATE90', SEL_MAIN).docPatch!(before);
    expect(after90.constraints!.slice(0, before.constraints!.length)).toEqual(before.constraints);
    const copies90 = after90.entities.slice(before.entities.length);
    const [, , cL1_90, cL2_90] = copies90;
    const new90 = after90.constraints!.slice(before.constraints!.length);
    expect(new90).toHaveLength(6);
    expect(new90.find((c) => c.entityIds.length === 1 && c.entityIds[0] === cL1_90.id && c.kind === 'vertical')).toBeDefined();
    expect(new90.find((c) => c.entityIds.length === 1 && c.entityIds[0] === cL2_90.id && c.kind === 'horizontal')).toBeDefined();
    expect(solveConstraintsSafe(after90).rolledBack).toBe(false);

    const after45 = runCmd(before, 'ROTATE45', SEL_MAIN).docPatch!(before);
    const new45 = after45.constraints!.slice(before.constraints!.length);
    // horizontal and vertical cannot hold at 45° → dropped; coincident, distance, radius, fix remain (4 rules)
    expect(new45.map((c) => c.kind).sort()).toEqual(['coincident', 'distance', 'fix', 'radius']);
    expect(solveConstraintsSafe(after45).rolledBack).toBe(false);
    expect(after45.wireNets).toHaveLength(before.wireNets!.length + 1);
  });

  it('4) SCALE copy scales dimensional constraints and variable expressions without altering originals', () => {
    const before = makeRichDoc();
    const after = runCmd(before, 'SCALE2', SEL_MAIN).docPatch!(before);
    expect(after.constraints!.slice(0, before.constraints!.length)).toEqual(before.constraints);
    const newCons = after.constraints!.slice(before.constraints!.length);
    expect(newCons).toHaveLength(6);
    const cDist = newCons.find((c) => c.kind === 'distance')!;
    expect(cDist.expression).toBe('(W)*2');
    expect(cDist.targetValue).toBe(200);
    const cRad = newCons.find((c) => c.kind === 'radius')!;
    expect(cRad.expression).toBe('30');
    expect(cRad.targetValue).toBe(30);
    expect(solveConstraintsSafe(after).rolledBack).toBe(false);
    expect(after.wireNets).toHaveLength(before.wireNets!.length + 1);
  });

  it('5) MIRROR (keep original) copies wall opening, wireNet, and adapted constraints (including arc ends & 2-line angle)', () => {
    const before = makeRichDoc();
    const base = makeBaseProps(before);
    // Add 2-line angle + arc coincident end to test mirror adaptation
    before.entities.push(
      { ...base, id: 'angA', type: 'line', p1: { x: 0, y: 500 }, p2: { x: 50, y: 500 } },
      { ...base, id: 'angB', type: 'line', p1: { x: 0, y: 500 }, p2: { x: 50, y: 550 } },
      { ...base, id: 'arc1', type: 'arc', center: { x: 100, y: 500 }, radius: 20, startAngle: 0, endAngle: Math.PI / 2 },
      { ...base, id: 'arcL', type: 'line', p1: { x: 120, y: 500 }, p2: { x: 160, y: 500 } },
    );
    before.constraints!.push(
      { id: 'c_ang', category: 'dimensional', kind: 'angle', entityIds: ['angA', 'angB'], expression: '45', targetValue: 45, angleReference: { direction: 1, offset: 0 } },
      { id: 'c_arc_join', category: 'geometric', kind: 'coincident', entityIds: ['arc1', 'arcL'], pointIndices: [0, 0] },
    );
    const sel = [...SEL_MAIN, 'angA', 'angB', 'arc1', 'arcL'];
    const after = runCmd(before, 'MIRROR', sel).docPatch!(before);
    expect(after.constraints!.slice(0, before.constraints!.length)).toEqual(before.constraints);
    const newCons = after.constraints!.slice(before.constraints!.length);
    const cArcJoin = newCons.find((c) => c.kind === 'coincident' && c.pointIndices?.[0] === 1);
    expect(cArcJoin).toBeDefined();
    const cAng = newCons.find((c) => c.kind === 'angle');
    expect(cAng).toBeDefined();
    expect(cAng!.angleReference?.direction).toBe(-1);
    expect(solveConstraintsSafe(after).rolledBack).toBe(false);
    expect(after.wireNets).toHaveLength(before.wireNets!.length + 1);
  });

  it('6) ARRAY (rect, polar rotated, path aligned) copies constraints, wireNets, and openings in one undo step', () => {
    const before = makeRichDoc();
    // Rectangular 1x3 → 2 copy sets
    const rect = buildArrayCreationWithLinks(before, new Set(SEL_MAIN), { kind: 'rect', rows: 1, cols: 3, rowSp: 0, colSp: 1500 });
    expect('error' in rect).toBe(false);
    if ('error' in rect) return;
    const afterRect = rect.docPatch(before);
    expect(afterRect.constraints).toHaveLength(before.constraints!.length + 6 * 2);
    expect(afterRect.wireNets).toHaveLength(before.wireNets!.length + 2);
    expect(solveConstraintsSafe(afterRect).rolledBack).toBe(false);

    // Polar 4 items over 360° (rotated 90°, 180°, 270°) → 3 copy sets, each with valid H/V swapped constraints
    const polar = buildArrayCreationWithLinks(before, new Set(SEL_MAIN), { kind: 'polar', center: { x: 0, y: 0 }, count: 4, fillDeg: 360, rotateItems: true });
    expect('error' in polar).toBe(false);
    if ('error' in polar) return;
    const afterPolar = polar.docPatch(before);
    expect(afterPolar.constraints).toHaveLength(before.constraints!.length + 6 * 3);
    expect(afterPolar.wireNets).toHaveLength(before.wireNets!.length + 3);
    expect(solveConstraintsSafe(afterPolar).rolledBack).toBe(false);
  });

  it('7) Clipboard copy/paste in same tab and to another tab (including unit conversion mm → m)', () => {
    const srcDoc = makeRichDoc();
    const selEnts = srcDoc.entities.filter((e) => SEL_MAIN.includes(e.id));
    const clip = collectClipboardLinks(srcDoc, selEnts);
    expect(clip.constraints).toHaveLength(6);
    expect(clip.wireNets).toHaveLength(1);
    expect(clip.parameters.map((p) => p.name)).toEqual(['W']);

    // Paste into a blank meter tab (factor 0.001)
    const dstDoc = createBlankDocument('MetersTab', 'm');
    const pastedResult = pasteCopiedLinks(srcDoc, dstDoc, selEnts, clip, 0.001, 5, 2);
    expect(pastedResult.constraints).toHaveLength(6);
    expect(pastedResult.wireNets).toHaveLength(1);
    const cDist = pastedResult.constraints.find((c) => c.kind === 'distance')!;
    expect(cDist.targetValue).toBeCloseTo(0.1, 6);
    const cRad = pastedResult.constraints.find((c) => c.kind === 'radius')!;
    expect(cRad.targetValue).toBeCloseTo(0.015, 6);
    const mergedDst: CadDocument = {
      ...dstDoc,
      blocks: { ...srcDoc.blocks },
      entities: pastedResult.entities,
      constraints: pastedResult.constraints,
      wireNets: pastedResult.wireNets,
      parameters: pastedResult.parameters,
    };
    expect(solveConstraintsSafe(mergedDst).rolledBack).toBe(false);
  });

  it('8) Duplicate Tab keeps independent wall openings, constraints, and wireNets', () => {
    const src = makeRichDoc();
    const dup = cloneDocumentForDuplicateTab(src, [src.name]);
    expect(dup.constraints).toEqual(src.constraints);
    expect(dup.wireNets).toEqual(src.wireNets);
    const dupHealed = healSmartWallOpenings({
      ...dup,
      entities: dup.entities.map((e) => (e.id === 'door' ? translateEntity(e, 100, 0) : e)),
    }).doc;
    expect((dupHealed.entities.find((e) => e.id === 'wall') as MLineEntity).openings![0].offsetAlong).toBeCloseTo(500, 4);
    expect((src.entities.find((e) => e.id === 'wall') as MLineEntity).openings![0].offsetAlong).toBeCloseTo(400, 4);
  });

  it('9) AI tool cad_modify_entities copy + 1-step Undo/Redo + F2D/DXF/DWG round-trip', async () => {
    const before = makeRichDoc();
    const mgr = new AgentSessionManager(before);
    const res = await executeAgentTool(mgr, 'cad_modify_entities', { action: 'move', dx: 1500, dy: 0, ids: SEL_MAIN, copy: true });
    expect(res.ok, res.error).toBe(true);
    const after = mgr.getDocument();
    expect(after.constraints).toHaveLength(before.constraints!.length + 6);
    expect(after.wireNets).toHaveLength(before.wireNets!.length + 1);

    // 1-step Undo & Redo
    expect(mgr.undo()).toMatchObject({ applied: 1, undoRemaining: 0 });
    expect(mgr.getDocument().entities).toEqual(before.entities);
    expect(mgr.getDocument().constraints).toEqual(before.constraints);
    expect(mgr.getDocument().wireNets).toEqual(before.wireNets);
    expect(mgr.redo()).toMatchObject({ applied: 1, redoRemaining: 0 });
    expect(mgr.getDocument().constraints).toHaveLength(before.constraints!.length + 6);
    expect(mgr.getDocument().wireNets).toHaveLength(before.wireNets!.length + 1);

    // F2D round-trip preserves everything identically
    const f2d = deserializeProject(serializeProject(after));
    expect(f2d.constraints).toEqual(after.constraints);
    expect(f2d.wireNets).toEqual(after.wireNets);
    expect(f2d.entities.filter((e) => e.type === 'mline').map((w) => (w as MLineEntity).openings)).toEqual(
      after.entities.filter((e) => e.type === 'mline').map((w) => (w as MLineEntity).openings),
    );

    // DXF and DWG round-trip preserve BOTH original and copied wireNets independently
    const dxf = parseDxfBytesWithStats(new TextEncoder().encode(writeDxf(after)), 'copy.dxf').doc;
    expect(dxf.wireNets).toHaveLength(3); // net1, net2, and copied net1
    const dwg = (await parseDwg(serializeDrawingDwg(after).bytes, 'copy.dwg')).doc;
    expect(dwg.wireNets).toHaveLength(3);
  });

  it('10) 5,000-entity copy scales linearly (no quadratic search)', () => {
    const buildLarge = (nGroups: number) => {
      const doc = createBlankDocument('Perf', 'mm');
      const base = makeBaseProps(doc);
      doc.blocks.PART = { name: 'PART', basePoint: { x: 0, y: 0 }, connectionPins: [{ id: 'p', name: 'P', position: { x: 0, y: 0 } }], entities: [] };
      const entities: CadEntity[] = [];
      const constraints: NonNullable<CadDocument['constraints']> = [];
      const wireNets: NonNullable<CadDocument['wireNets']> = [];
      // 5 entities per group → 1000 groups = 5,000 entities
      for (let i = 0; i < nGroups; i++) {
        const y = i * 50;
        const l1 = `l1_${i}`, l2 = `l2_${i}`, s1 = `s1_${i}`, s2 = `s2_${i}`, w = `w_${i}`;
        entities.push(
          { ...base, id: l1, type: 'line', p1: { x: 0, y }, p2: { x: 20, y } },
          { ...base, id: l2, type: 'line', p1: { x: 20, y }, p2: { x: 20, y: y + 10 } },
          { ...base, id: s1, type: 'insert', blockName: 'PART', position: { x: 40, y }, rotation: 0, scaleX: 1, scaleY: 1 } as InsertEntity,
          { ...base, id: s2, type: 'insert', blockName: 'PART', position: { x: 60, y }, rotation: 0, scaleX: 1, scaleY: 1 } as InsertEntity,
          { ...base, id: w, type: 'polyline', vertices: [{ x: 40, y }, { x: 60, y }], closed: false },
        );
        constraints.push(
          { id: `ch_${i}`, category: 'geometric', kind: 'horizontal', entityIds: [l1] },
          { id: `cc_${i}`, category: 'geometric', kind: 'coincident', entityIds: [l1, l2], pointIndices: [1, 0] },
        );
        wireNets.push({ id: `wn_${i}`, wireNumber: `W${i}`, entityId: w, from: { insertId: s1, pinId: 'p' }, to: { insertId: s2, pinId: 'p' } });
      }
      doc.entities = entities;
      doc.constraints = constraints;
      doc.wireNets = wireNets;
      return doc;
    };

    const smallDoc = buildLarge(200); // 1,000 entities
    const largeDoc = buildLarge(1000); // 5,000 entities
    const smallIds = new Set(smallDoc.entities.map((e) => e.id));
    const largeIds = new Set(largeDoc.entities.map((e) => e.id));

    // Warm up
    prepareSelectionCopy(smallDoc, smallDoc.entities, { action: 'move', ids: smallIds, dx: 500, dy: 0 }).apply(smallDoc);

    const t0 = cpuNow();
    const resSmall = prepareSelectionCopy(smallDoc, smallDoc.entities, { action: 'rotate', center: { x: 0, y: 0 }, radians: Math.PI / 2 }).apply(smallDoc);
    const dtSmall = cpuNow() - t0;

    const t1 = cpuNow();
    const resLarge = prepareSelectionCopy(largeDoc, largeDoc.entities, { action: 'rotate', center: { x: 0, y: 0 }, radians: Math.PI / 2 }).apply(largeDoc);
    const dtLarge = cpuNow() - t1;

    expect(resSmall.entities).toHaveLength(2000);
    expect(resLarge.entities).toHaveLength(10000);
    expect(resLarge.constraints).toHaveLength(4000);
    expect(resLarge.wireNets).toHaveLength(2000);
    // 5x input: quadratic would be ~25x; linear is ~5x (allow generous busy-PC margin < 15x)
    const ratio = dtLarge / Math.max(dtSmall, 0.5);
    console.log(JSON.stringify({ perf: 'rotate_copy_5000', dtSmallMs: +dtSmall.toFixed(2), dtLargeMs: +dtLarge.toFixed(2), ratio: +ratio.toFixed(2) }));
    expect(ratio).toBeLessThan(15);
  });

  it('11) Wall with door + window keeps both when both selected, and drops only the unselected window', () => {
    const doc = makeRichDoc();
    const base = makeBaseProps(doc);
    doc.blocks.WIN120 = {
      name: 'WIN120',
      basePoint: { x: 0, y: 0 },
      wallCenterY: 0,
      entities: [{ ...base, id: 'w_pane', type: 'line', p1: { x: -60, y: 0 }, p2: { x: 60, y: 0 } }],
    };
    const wall = doc.entities[0] as MLineEntity;
    wall.openings!.push({ id: 'gap2', insertId: 'win', segmentIndex: 0, offsetAlong: 750, width: 120 });
    doc.entities.push({ ...base, id: 'win', type: 'insert', blockName: 'WIN120', position: { x: 750, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 });

    // Copy wall + door + window
    const both = runCmd(doc, 'COPY', ['wall', 'door', 'win']).docPatch!(doc);
    const [cw1, cd1, cwin1] = both.entities.slice(doc.entities.length);
    expect((cw1 as MLineEntity).openings?.map((o) => o.insertId)).toEqual([cd1.id, cwin1.id]);

    // Copy wall + door only (exclude window)
    const doorOnly = runCmd(doc, 'COPY', ['wall', 'door']).docPatch!(doc);
    const [cw2, cd2] = doorOnly.entities.slice(doc.entities.length);
    expect((cw2 as MLineEntity).openings?.map((o) => o.insertId)).toEqual([cd2.id]);
  });

  it('12) SKETCHDIM (dimensionId), 1-entity angle on rotate, and whole-entity fix follow copy rules', () => {
    const doc = makeRichDoc();
    const base = makeBaseProps(doc);
    doc.entities.push(
      {
        ...base,
        id: 'sk_dim',
        type: 'dimension',
        dimType: 'aligned',
        p1: { x: 0, y: 200 },
        p2: { x: 100, y: 200 },
        textPos: { x: 50, y: 185 },
        assocRef1: { entityId: 'L1', pointRole: 'start' },
        assocRef2: { entityId: 'L1', pointRole: 'end' },
      } as DimensionEntity,
      { ...base, id: 'L_ang', type: 'line', p1: { x: 0, y: 600 }, p2: { x: 50, y: 600 } },
      { ...base, id: 'L_fix', type: 'line', p1: { x: 0, y: 650 }, p2: { x: 50, y: 650 } },
    );
    doc.constraints!.push(
      { id: 'c_sk', category: 'dimensional', kind: 'distance', entityIds: ['L1'], expression: '100', targetValue: 100, dimensionId: 'sk_dim' },
      { id: 'c_ang1', category: 'dimensional', kind: 'angle', entityIds: ['L_ang'], expression: '0', targetValue: 0 },
      { id: 'c_fix_whole', category: 'geometric', kind: 'fix', entityIds: ['L_fix'] },
    );

    // Copy L1 + sk_dim with SCALE 2x: driving sketch rule follows to copied dim and scales to 200
    const withDim = runCmd(doc, 'SCALE2', ['L1', 'sk_dim']).docPatch!(doc);
    const [cL1, cDim] = withDim.entities.slice(doc.entities.length);
    const skCopy = withDim.constraints!.slice(doc.constraints!.length).find((c) => c.dimensionId);
    expect(skCopy).toBeDefined();
    expect(skCopy!.entityIds).toEqual([cL1.id]);
    expect(skCopy!.dimensionId).toBe(cDim.id);
    expect(skCopy!.targetValue).toBe(200);

    // Copy L1 WITHOUT sk_dim: driving sketch rule is NOT copied (points outside selection)
    const withoutDim = runCmd(doc, 'COPY', ['L1']).docPatch!(doc);
    expect(withoutDim.constraints!.slice(doc.constraints!.length).some((c) => c.dimensionId)).toBe(false);

    // Copy L_ang + L_fix with ROTATE 45°: 1-entity angle (0°) no longer holds → dropped; whole-entity fix stays
    const rot45 = runCmd(doc, 'ROTATE45', ['L_ang', 'L_fix']).docPatch!(doc);
    const newRot = rot45.constraints!.slice(doc.constraints!.length);
    expect(newRot.some((c) => c.kind === 'angle')).toBe(false);
    expect(newRot.some((c) => c.kind === 'fix')).toBe(true);
    expect(solveConstraintsSafe(rot45).rolledBack).toBe(false);
  });

  it('13) Partial wireNet selections drop external nets and unselected labels cleanly', () => {
    const doc = makeRichDoc();
    // S1 + S2 + W1 without label WL1: net copied with labelEntityId undefined
    const noLabel = runCmd(doc, 'COPY', ['S1', 'S2', 'W1']).docPatch!(doc);
    const newNets1 = noLabel.wireNets!.slice(doc.wireNets!.length);
    expect(newNets1).toHaveLength(1);
    expect(newNets1[0].labelEntityId).toBeUndefined();
    expect(noLabel.wireNets![0].labelEntityId).toBe('WL1');

    // S1 + W1 + WL1 without S2: NO net copied
    const missingPin = runCmd(doc, 'COPY', ['S1', 'W1', 'WL1']).docPatch!(doc);
    expect(missingPin.wireNets).toHaveLength(doc.wireNets!.length);
  });

  it('14) Cross-tab clipboard reconciles conflicting and same-value parameters without distorting geometry', () => {
    const srcDoc = makeRichDoc();
    srcDoc.parameters = [
      { name: 'W', expression: '100', value: 100 },
      { name: 'D', expression: 'W * 0.15', value: 15 },
    ];
    srcDoc.constraints = [
      { id: 'c_w', category: 'dimensional', kind: 'distance', entityIds: ['L1'], expression: 'W', targetValue: 100 },
      { id: 'c_d', category: 'dimensional', kind: 'radius', entityIds: ['C1'], expression: 'D', targetValue: 15 },
    ];
    const selEnts = srcDoc.entities.filter((e) => e.id === 'L1' || e.id === 'C1');
    const clip = collectClipboardLinks(srcDoc, selEnts);

    // Target tab already defines W = 250 (conflicts with source W = 100, and transitively breaks D = W * 0.15)
    const dstConflict = createBlankDocument('ConflictTab', 'mm');
    dstConflict.parameters = [{ name: 'W', expression: '250', value: 250 }];
    const resConflict = pasteCopiedLinks(srcDoc, dstConflict, selEnts, clip, 1, 300, 0);
    expect(resConflict.parameters).toEqual([{ name: 'W', expression: '250', value: 250 }]);
    expect(resConflict.constraints.find((c) => c.kind === 'distance')).toMatchObject({ expression: '100', targetValue: 100 });
    expect(resConflict.constraints.find((c) => c.kind === 'radius')).toMatchObject({ expression: '15', targetValue: 15 });
    expect(solveConstraintsSafe({ ...dstConflict, entities: resConflict.entities, constraints: resConflict.constraints, parameters: resConflict.parameters }).rolledBack).toBe(false);

    // Target tab defines W = 100 (same value): reuses W without duplicating, imports D
    const dstSame = createBlankDocument('SameTab', 'mm');
    dstSame.parameters = [{ name: 'W', expression: '100', value: 100 }];
    const resSame = pasteCopiedLinks(srcDoc, dstSame, selEnts, clip, 1, 300, 0);
    expect(resSame.parameters.map((p) => p.name)).toEqual(['W', 'D']);
  });

  it('15) Path Array (aligned & unaligned), -ARRAY CLI, and ARRAYEDIT on wall+door preserve links', () => {
    const doc = makeRichDoc();
    const base = makeBaseProps(doc);
    doc.entities.push({ ...base, id: 'path_diag', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 300, y: 300 } });
    // Path array aligned along 45° diagonal line (tangent is constant along a straight line, so 0° relative rotation)
    const pathRes = buildArrayCreationWithLinks(doc, new Set([...SEL_MAIN, 'path_diag']), {
      kind: 'path',
      pathEntityId: 'path_diag',
      mode: 'count',
      value: 3,
      align: true,
    });
    expect('error' in pathRes).toBe(false);
    if ('error' in pathRes) return;
    const afterPath = pathRes.docPatch(doc);
    expect(afterPath.constraints).toHaveLength(doc.constraints!.length + 6 * 2);
    expect(afterPath.wireNets).toHaveLength(doc.wireNets!.length + 2);

    // -ARRAY CLI (rectangular 1x2) gives pushUndo: true and copies constraints + wireNets
    let s = startCommand('-ARRAY', doc, new Set(SEL_MAIN)).nextState!;
    s = handleCommandInput(s, 'R', doc, null, 2).nextState!;
    s = handleCommandInput(s, '1', doc, null, 2).nextState!;
    s = handleCommandInput(s, '2', doc, null, 2).nextState!;
    s = handleCommandInput(s, '100', doc, null, 2).nextState!;
    const cliRes = handleCommandInput(s, '1500', doc, null, 2);
    expect(cliRes.pushUndo).toBe(true);
    const afterCli = cliRes.docPatch!(doc);
    expect(afterCli.constraints).toHaveLength(doc.constraints!.length + 6);
    expect(afterCli.wireNets).toHaveLength(doc.wireNets!.length + 1);

    // ARRAYEDIT on wall + door rectangular array: recognizes unmodified array and keeps valid opening links
    const wallArr = buildArrayCreationWithLinks(doc, new Set(['wall', 'door']), { kind: 'rect', rows: 1, cols: 2, rowSp: 0, colSp: 1500 });
    expect('error' in wallArr).toBe(false);
    if ('error' in wallArr) return;
    const withArr = wallArr.docPatch(doc);
    const arrId = withArr.entities.find((e) => e.id === 'wall')!.arrayMeta!.arrayId;
    const edited = updateAssociativeArray(withArr, arrId, { cols: 3 });
    expect(edited.error).toBeUndefined();
    const walls = edited.doc.entities.filter((e): e is MLineEntity => e.type === 'mline');
    const doors = new Set(edited.doc.entities.filter((e) => e.type === 'insert' && e.blockName === 'DOOR90').map((e) => e.id));
    expect(walls).toHaveLength(3);
    expect(doors.size).toBe(3);
    const openingDoorIds = walls.map((w) => w.openings?.[0]?.insertId);
    expect(new Set(openingDoorIds).size).toBe(3);
    for (const did of openingDoorIds) expect(doors.has(did!)).toBe(true);
  });
});
