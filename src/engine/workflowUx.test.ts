import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createId,
  joinEntities,
  makeBaseProps,
  resolveCommandName,
  routeAndProtectActiveTrace,
} from '@core/index';
import { analyzeNestCandidates, nestParts2D } from '@cam/index';
import {
  getConstraintEntityBounds,
  solveConstraints,
  tryApplyConstraintSafely,
  upsertParametricConstraint,
} from '@parametric/index';
import {
  computeCommandPreview,
  createBlockPickCommandState,
  createConstrainPickCommandState,
  createPlaceBlockCommandState,
  handleCommandInput,
  handleCommandPoint,
  isObjectPickStep,
} from './commandRunner';
import { cpuNow } from '../test-support/cpuTime';

describe('CAD Workflow UX: Interactive Symbol Placement, Verb-First Constraints & Nesting Diagnostics', () => {
  it('PLACEBLOCK defers block registration until first stamp, populates default attributes, supports ghost/rotate/flip/scale, and guards Paper Space', () => {
    const doc = createBlankDocument('SymPlace', 'mm');
    const pendingDef = {
      name: 'BOLT_M12',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...makeBaseProps(doc), id: createId(), type: 'circle' as const, center: { x: 0, y: 0 }, radius: 6 }],
      attDefs: [
        { tag: 'PART_NO', prompt: 'Part No', defaultValue: 'ISO-4017-M12', position: { x: 0, y: -12 }, height: 3 },
        { tag: 'MATERIAL', prompt: 'Material', defaultValue: 'A4-80', position: { x: 0, y: -18 }, height: 3 },
      ],
    };

    const state = createPlaceBlockCommandState('BOLT_M12', 0.001, 0.001, 0, pendingDef);
    expect(isObjectPickStep(state)).toBe(false);
    // Meter-scale formatting must NOT round 0.001 to "scale 0"!
    expect(state.prompt).toContain('scale 0.001');
    // Block definition is NOT mutated into doc.blocks before first click!
    expect(doc.blocks['BOLT_M12']).toBeUndefined();

    // Ghost preview tracks cursor live using pendingBlockDef
    const ghost = computeCommandPreview(state, { x: 50, y: 25 }, doc);
    expect(ghost.entities).toHaveLength(1);
    expect(ghost.entities[0].type).toBe('insert');
    if (ghost.entities[0].type === 'insert') {
      expect(ghost.entities[0].position).toEqual({ x: 50, y: 25 });
    }

    // Pressing Enter/Done before stamping leaves doc untouched (zero orphan blocks!)
    const cancelled = handleCommandInput(state, '', doc, { x: 0, y: 0 }, 2);
    expect(cancelled.nextState).toBeNull();
    expect(cancelled.docPatch).toBeUndefined();
    expect(doc.blocks['BOLT_M12']).toBeUndefined();

    // Paper Space guard rejects coordinate/click stamping cleanly!
    const paperDoc = { ...doc, activeSpace: doc.layouts[0].id };
    const blockedPaper = handleCommandInput(state, '10,10', paperDoc, { x: 0, y: 0 }, 2);
    expect(blockedPaper.nextState).toBeNull();
    expect(blockedPaper.docPatch).toBeUndefined();

    // 1st click registers block + places insert #1 with default attributes atomically
    const st1 = createPlaceBlockCommandState('BOLT_M12', 1, 1, 0, pendingDef);
    const r1 = handleCommandPoint(st1, { x: 10, y: 20 }, doc, 2);
    expect(r1.nextState?.name).toBe('PLACEBLOCK');
    expect(r1.pushUndo).toBe(true);
    const doc1 = r1.docPatch!(doc);
    expect(doc1.blocks['BOLT_M12']).toBeDefined();
    expect(doc1.entities).toHaveLength(1);
    const ins1 = doc1.entities[0];
    expect(ins1.type).toBe('insert');
    if (ins1.type === 'insert') {
      expect(ins1.attributes).toEqual({ PART_NO: 'ISO-4017-M12', MATERIAL: 'A4-80' });
    }

    // Rotate +90° via R90 chip keyword, Flip X via F, then stamp #2
    const rRot = handleCommandInput(r1.nextState!, 'R90', doc1, { x: 0, y: 0 }, 2);
    expect(rRot.nextState?.numbers?.[2]).toBe(90);
    const rFlip = handleCommandInput(rRot.nextState!, 'F', doc1, { x: 0, y: 0 }, 2);
    expect(rFlip.nextState?.numbers?.[0]).toBe(-1);

    const r2 = handleCommandPoint(rFlip.nextState!, { x: 40, y: 60 }, doc1, 2);
    const doc2 = r2.docPatch!(doc1);
    expect(doc2.entities).toHaveLength(2);
    const ins2 = doc2.entities[1];
    expect(ins2.type).toBe('insert');
    if (ins2.type === 'insert') {
      expect(ins2.position).toEqual({ x: 40, y: 60 });
      expect(ins2.rotation).toBeCloseTo(Math.PI / 2, 5);
      expect(ins2.scaleX).toBe(-1);
    }
  });

  it('CONSTRAIN_PICK validates entity types, never poisons doc.constraints on rollback, links parameters, and supports 1-line DISTANCE/ANGLE & 3-obj SYMMETRIC', () => {
    const doc = createBlankDocument('ConstrainPick', 'mm');
    const l1 = { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 60, y: 15 } };
    const l2 = { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 50 }, p2: { x: 60, y: 80 } };
    const c1 = { ...makeBaseProps(doc), id: createId(), type: 'circle' as const, center: { x: 120, y: 30 }, radius: 10 };
    doc.entities.push(l1, l2, c1);

    // 1. Bounds check: distance/angle allow 1..2, symmetric allows 2..3
    expect(getConstraintEntityBounds('dimensional', 'distance')).toEqual({ min: 1, max: 2 });
    expect(getConstraintEntityBounds('dimensional', 'angle')).toEqual({ min: 1, max: 2 });
    expect(getConstraintEntityBounds('geometric', 'symmetric')).toEqual({ min: 2, max: 3 });

    // 2. Incompatible pick (clicking a LINE for RADIUS) MUST be rejected while keeping CONSTRAIN_PICK active & doc untouched!
    const stBadR = createConstrainPickCommandState({ category: 'dimensional', kind: 'radius', expression: '25' });
    const badPick = handleCommandPoint(stBadR, { x: 30, y: 7.5 }, doc, 5);
    expect(badPick.nextState?.name).toBe('CONSTRAIN_PICK');
    expect(badPick.docPatch).toBeUndefined();
    expect(badPick.logs?.[0]).toMatch(/requires a Circle or Arc/i);

    // Direct safe-apply of RADIUS on a LINE must also fail cleanly with doc.constraints unchanged!
    const safeFail = tryApplyConstraintSafely(doc, {
      category: 'dimensional',
      kind: 'radius',
      entityIds: [l1.id],
      expression: '25',
    });
    expect(safeFail.ok).toBe(false);
    expect(safeFail.doc.constraints ?? []).toHaveLength(0);

    // 3. 1-entity geometric horizontal pick
    const stH = createConstrainPickCommandState({ category: 'geometric', kind: 'horizontal' });
    expect(isObjectPickStep(stH)).toBe(true);
    const resH = handleCommandPoint(stH, { x: 30, y: 7.5 }, doc, 5);
    expect(resH.nextState).toBeNull();
    const docH = resH.docPatch!(doc);
    const solvedL1 = docH.entities.find((e) => e.id === l1.id);
    expect(solvedL1?.type).toBe('line');
    if (solvedL1?.type === 'line') {
      expect(Math.abs(solvedL1.p1.y - solvedL1.p2.y)).toBeLessThan(1e-3);
    }

    // 4. Single-line DISTANCE = 100 via 1 click + Enter!
    const stDist1 = createConstrainPickCommandState({ category: 'dimensional', kind: 'distance', expression: '100' });
    const dStep1 = handleCommandPoint(stDist1, { x: 30, y: 0 }, docH, 5);
    expect(dStep1.nextState?.name).toBe('CONSTRAIN_PICK');
    expect(dStep1.nextState?.options.some((o) => o.keyword === 'APPLY')).toBe(true);
    const dApply = handleCommandInput(dStep1.nextState!, '', docH, { x: 0, y: 0 }, 5);
    expect(dApply.nextState).toBeNull();
    const docD = dApply.docPatch!(docH);
    const distLine = docD.entities.find((e) => e.id === l1.id);
    expect(distLine?.type).toBe('line');
    if (distLine?.type === 'line') {
      expect(Math.hypot(distLine.p2.x - distLine.p1.x, distLine.p2.y - distLine.p1.y)).toBeCloseTo(100, 1);
    }

    // 5. 2-entity PARALLEL followed by PERPENDICULAR replaces cleanly (no conflicting dual constraints!)
    const stPar = createConstrainPickCommandState({ category: 'geometric', kind: 'parallel' });
    const par1 = handleCommandPoint(stPar, { x: 50, y: 0 }, docD, 5);
    const par2 = handleCommandPoint(par1.nextState!, { x: 30, y: 65 }, docD, 5);
    const docPar = par2.docPatch!(docD);
    const perpOut = tryApplyConstraintSafely(docPar, {
      category: 'geometric',
      kind: 'perpendicular',
      entityIds: [l1.id, l2.id],
    });
    expect(perpOut.ok).toBe(true);
    const pairConstraints = (perpOut.doc.constraints ?? []).filter((c) => c.entityIds.length === 2);
    expect(pairConstraints).toHaveLength(1);
    expect(pairConstraints[0].kind).toBe('perpendicular');

    // 6. Named parameter (`hole_r = 25`) drives constraint expression so editing `hole_r` to 35 updates circle radius!
    const stR = createConstrainPickCommandState({
      category: 'dimensional',
      kind: 'radius',
      expression: '25',
      parameterName: 'hole_r',
    });
    const resR = handleCommandPoint(stR, { x: 130, y: 30 }, docD, 5);
    const docR = resR.docPatch!(docD);
    const solvedC = docR.entities.find((e) => e.id === c1.id);
    expect(solvedC?.type).toBe('circle');
    if (solvedC?.type === 'circle') expect(solvedC.radius).toBeCloseTo(25, 2);

    const rCon = (docR.constraints ?? []).find((c) => c.kind === 'radius');
    expect(rCon?.expression).toBe('hole_r');
    const editedParamsDoc = {
      ...docR,
      parameters: (docR.parameters ?? []).map((p) => (p.name === 'hole_r' ? { ...p, expression: '35', value: 35 } : p)),
    };
    const reSolved = solveConstraints(editedParamsDoc).doc;
    const resizedC = reSolved.entities.find((e) => e.id === c1.id);
    expect(resizedC?.type).toBe('circle');
    if (resizedC?.type === 'circle') expect(resizedC.radius).toBeCloseTo(35, 2);

    // 7. Re-constraining radius preserves existing constraint id and never conflicts
    const prevId = rCon!.id;
    const stR2 = createConstrainPickCommandState({ category: 'dimensional', kind: 'radius', expression: '18' });
    const resR2 = handleCommandPoint(stR2, { x: 145, y: 30 }, docR, 5);
    const docR2 = resR2.docPatch!(docR);
    const updatedCons = (docR2.constraints ?? []).filter((c) => c.entityIds.includes(c1.id));
    expect(updatedCons).toHaveLength(1);
    expect(updatedCons[0].id).toBe(prevId);
  });

  it('upsertParametricConstraint preserves distinct polyline pointIndices and matches solver order sensitivity', () => {
    const existing = [
      { id: 'c_edge0', category: 'geometric' as const, kind: 'horizontal' as const, entityIds: ['poly1'], pointIndices: [0, 1] },
      { id: 'c_distAB', category: 'dimensional' as const, kind: 'distance' as const, entityIds: ['a', 'b'], expression: '10', targetValue: 10 },
      { id: 'c_symAB', category: 'geometric' as const, kind: 'symmetric' as const, entityIds: ['a', 'b', 'axis1'] },
      { id: 'c_signedH', category: 'dimensional' as const, kind: 'horizontalDist' as const, entityIds: ['a', 'b'], expression: '-15', targetValue: -15 },
    ];
    // Adding vertical on edge [1,2] of same polyline MUST preserve horizontal on edge [0,1]!
    const afterEdge = upsertParametricConstraint(existing, {
      id: 'c_edge1',
      category: 'geometric',
      kind: 'vertical',
      entityIds: ['poly1'],
      pointIndices: [1, 2],
    });
    expect(afterEdge.filter((c) => c.entityIds[0] === 'poly1')).toHaveLength(2);

    // Reversed entity order for order-insensitive `distance` and `symmetric` partners updates in place preserving ID
    const afterRevDist = upsertParametricConstraint(afterEdge, {
      id: 'new_id',
      category: 'dimensional',
      kind: 'distance',
      entityIds: ['b', 'a'],
      expression: '20',
      targetValue: 20,
    });
    const updatedDist = afterRevDist.find((c) => c.kind === 'distance');
    expect(updatedDist?.id).toBe('c_distAB');
    expect(updatedDist?.targetValue).toBe(20);

    const afterRevSym = upsertParametricConstraint(afterRevDist, {
      id: 'new_sym',
      category: 'geometric',
      kind: 'symmetric',
      entityIds: ['b', 'a', 'axis1'],
    });
    const syms = afterRevSym.filter((c) => c.kind === 'symmetric');
    expect(syms).toHaveLength(1);
    expect(syms[0].id).toBe('c_symAB');

    // Negative signed horizontalDist (literal OR expression like "-5 * 2") stays order-sensitive!
    const afterRevSigned = upsertParametricConstraint(afterRevSym, {
      id: 'c_signedBA',
      category: 'dimensional',
      kind: 'horizontalDist',
      entityIds: ['b', 'a'],
      expression: '-5 * 2',
    });
    expect(afterRevSigned.filter((c) => c.kind === 'horizontalDist')).toHaveLength(2);
    expect(afterRevSigned.some((c) => c.id === 'c_signedH')).toBe(true);
    expect(afterRevSigned.some((c) => c.id === 'c_signedBA')).toBe(true);
  });

  it('Round 3/4 safety: existing param link never silently overwrites, locked-layer geometry is immutable in solver, TANGENT rejects 2nd line cleanly', () => {
    const doc = createBlankDocument('SafetyR3', 'mm');
    doc.layers.push({ name: 'LOCKED_L', color: '#888888', visible: true, locked: true, frozen: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 });
    const l1 = { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } };
    const l2 = { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 20 }, p2: { x: 50, y: 20 } };
    const lockedDiag = { ...makeBaseProps(doc), id: createId(), layer: 'LOCKED_L', type: 'line' as const, p1: { x: 0, y: 40 }, p2: { x: 40, y: 65 } };
    const c1 = { ...makeBaseProps(doc), id: createId(), type: 'circle' as const, center: { x: 100, y: 0 }, radius: 12 };
    const c2 = { ...makeBaseProps(doc), id: createId(), type: 'circle' as const, center: { x: 180, y: 0 }, radius: 8 };
    const cLocked = { ...makeBaseProps(doc), id: createId(), layer: 'LOCKED_L', type: 'circle' as const, center: { x: 260, y: 0 }, radius: 20 };
    doc.entities.push(l1, l2, lockedDiag, c1, c2, cLocked);

    // 1. Locked-layer noun-first constraint MUST be rejected without moving geometry
    const lockedRes = tryApplyConstraintSafely(doc, {
      category: 'geometric',
      kind: 'horizontal',
      entityIds: [lockedDiag.id],
    });
    expect(lockedRes.ok).toBe(false);
    expect(lockedRes.warning).toMatch(/locked layer/i);
    expect(lockedRes.doc).toBe(doc);

    // 2. TANGENT picking two lines MUST reject 2nd pick while keeping CONSTRAIN_PICK alive and doc untouched!
    const stTan = createConstrainPickCommandState({ category: 'geometric', kind: 'tangent' });
    const tan1 = handleCommandPoint(stTan, { x: 25, y: 0 }, doc, 5);
    expect(tan1.nextState?.name).toBe('CONSTRAIN_PICK');
    const tan2 = handleCommandPoint(tan1.nextState!, { x: 25, y: 20 }, doc, 5);
    expect(tan2.nextState?.name).toBe('CONSTRAIN_PICK');
    expect(tan2.nextState?.entityIds).toEqual([l1.id]);
    expect(tan2.docPatch).toBeUndefined();
    expect(tan2.logs?.[0]).toMatch(/Circle or Arc/i);

    // 3. Linking an existing parameter WITHOUT overwriteExistingParam reuses its value and preserves circle 1!
    const first = tryApplyConstraintSafely(doc, {
      category: 'dimensional',
      kind: 'radius',
      entityIds: [c1.id],
      expression: '20',
      parameterName: 'R_STD',
    });
    expect(first.ok).toBe(true);
    const secondLink = tryApplyConstraintSafely(first.doc, {
      category: 'dimensional',
      kind: 'radius',
      entityIds: [c2.id],
      expression: '99',
      parameterName: 'R_STD',
    });
    expect(secondLink.ok).toBe(true);
    expect(secondLink.doc.parameters?.find((p) => p.name === 'R_STD')?.value).toBeCloseTo(20, 4);
    const c1After = secondLink.doc.entities.find((e) => e.id === c1.id);
    const c2After = secondLink.doc.entities.find((e) => e.id === c2.id);
    if (c1After?.type === 'circle' && c2After?.type === 'circle') {
      expect(c1After.radius).toBeCloseTo(20, 2);
      expect(c2After.radius).toBeCloseTo(20, 2);
    }

    // 4. Explicit overwriteExistingParam=true updates the parameter and both linked circles!
    const thirdOverwrite = tryApplyConstraintSafely(secondLink.doc, {
      category: 'dimensional',
      kind: 'radius',
      entityIds: [c2.id],
      expression: '28',
      parameterName: 'R_STD',
      overwriteExistingParam: true,
    });
    expect(thirdOverwrite.ok).toBe(true);
    expect(thirdOverwrite.doc.parameters?.find((p) => p.name === 'R_STD')?.value).toBeCloseTo(28, 4);
    const c1Over = thirdOverwrite.doc.entities.find((e) => e.id === c1.id);
    if (c1Over?.type === 'circle') expect(c1Over.radius).toBeCloseTo(28, 2);

    // 5. Overwriting a shared parameter MUST NOT resize a circle on a locked layer (solver keeps locked entities immutable & rolls back!)
    const docWithLockedConstraint = {
      ...secondLink.doc,
      constraints: [
        ...(secondLink.doc.constraints ?? []),
        { id: createId('con'), category: 'dimensional' as const, kind: 'radius' as const, entityIds: [cLocked.id], expression: 'R_STD', parameterName: 'R_STD', targetValue: 20 },
      ],
    };
    const blockedOverwrite = tryApplyConstraintSafely(docWithLockedConstraint, {
      category: 'dimensional',
      kind: 'radius',
      entityIds: [c2.id],
      expression: '35',
      parameterName: 'R_STD',
      overwriteExistingParam: true,
    });
    expect(blockedOverwrite.ok).toBe(false);
    const lockedStill20 = blockedOverwrite.doc.entities.find((e) => e.id === cLocked.id);
    if (lockedStill20?.type === 'circle') expect(lockedStill20.radius).toBeCloseTo(20, 4);
    // Even direct solveConstraints leaves locked circle immutable!
    const directSolve = solveConstraints({
      ...docWithLockedConstraint,
      parameters: (docWithLockedConstraint.parameters ?? []).map((p) => (p.name === 'R_STD' ? { ...p, expression: '35', value: 35 } : p)),
    });
    const directLocked = directSolve.doc.entities.find((e) => e.id === cLocked.id);
    if (directLocked?.type === 'circle') expect(directLocked.radius).toBeCloseTo(20, 4);

    // 6. Updating an unlocked circle via shared parameter MUST NOT resize an associative hatch on a locked layer!
    const lockedHatch = {
      ...makeBaseProps(doc),
      id: createId(),
      layer: 'LOCKED_L',
      type: 'hatch' as const,
      pattern: 'SOLID' as const,
      scale: 1,
      angle: 0,
      associativeIds: [c1.id],
      loops: [[{ x: 100 + 20, y: 0 }, { x: 100, y: 20 }, { x: 100 - 20, y: 0 }, { x: 100, y: -20 }]],
    };
    const docWithLockedHatch = { ...secondLink.doc, entities: [...secondLink.doc.entities, lockedHatch] };
    const resizeUnlocked = tryApplyConstraintSafely(docWithLockedHatch, {
      category: 'dimensional',
      kind: 'radius',
      entityIds: [c1.id],
      expression: '40',
      parameterName: 'R_STD',
      overwriteExistingParam: true,
    });
    expect(resizeUnlocked.ok).toBe(true);
    const hatchAfter = resizeUnlocked.doc.entities.find((e) => e.id === lockedHatch.id);
    expect(hatchAfter?.type).toBe('hatch');
    if (hatchAfter?.type === 'hatch') {
      expect(hatchAfter.loops).toEqual(lockedHatch.loops);
    }
  });

  it('BLOCK_PICK transitions cleanly to block modal, SYMBOLS aliases TOOLPALETTES, and TRACE protects constraints/parameters/paletteFolders', () => {
    expect(resolveCommandName('SYMBOLS')).toBe('TOOLPALETTES');
    const doc = createBlankDocument('BlockPick', 'mm');
    const l1 = { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } };
    doc.entities.push(l1);

    const st = createBlockPickCommandState();
    expect(isObjectPickStep(st)).toBe(true);
    const rPick = handleCommandPoint(st, { x: 25, y: 0 }, doc, 5);
    expect(rPick.nextState?.entityIds).toEqual([l1.id]);
    const rDone = handleCommandInput(rPick.nextState!, '', doc, { x: 0, y: 0 }, 5);
    expect(rDone.openDialog).toBe('block');
    expect(rDone.selection?.has(l1.id)).toBe(true);

    // Active TRACE blocks base-drawing constraint mutations even when geometry itself did not change!
    const traceDoc = {
      ...doc,
      activeTraceId: 'tr_1',
      traces: [{ id: 'tr_1', name: 'Review', visible: true, author: 'QA', createdAt: new Date().toISOString(), entities: [] }],
    };
    const attempted = {
      ...traceDoc,
      constraints: [{ id: 'c1', category: 'geometric' as const, kind: 'fix' as const, entityIds: [l1.id] }],
    };
    const traceCheck = routeAndProtectActiveTrace(traceDoc, attempted);
    expect(traceCheck.blockedBaseEdit).toBe(true);
  });

  it('analyzeNestCandidates skips DEFPOINTS, locked, and hidden entities, and nestParts2D sanitizes NaN originOffset', () => {
    const doc = createBlankDocument('NestDiag', 'mm');
    doc.layers.push({ name: 'LOCKED_L', color: '#888888', visible: true, locked: true, frozen: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 });
    const openLine = { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } };
    const lockedLine = { ...makeBaseProps(doc), id: createId(), layer: 'LOCKED_L', type: 'line' as const, p1: { x: 0, y: 10 }, p2: { x: 50, y: 10 } };
    const defFrame = {
      ...makeBaseProps(doc),
      id: createId(),
      layer: 'DEFPOINTS',
      type: 'polyline' as const,
      closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 400 }, { x: 0, y: 400 }],
    };
    const closedRect = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline' as const,
      closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }],
    };
    doc.entities.push(openLine, lockedLine, defFrame, closedRect);

    const summary = analyzeNestCandidates(doc, doc.entities.map((e) => e.id));
    expect(summary.closedIds).toEqual([closedRect.id]);
    expect(summary.openIds).toEqual([openLine.id]);
    expect(summary.skippedLockedOrHidden).toBe(1);

    const res = nestParts2D(doc, [closedRect.id], {
      sheetWidth: 600,
      sheetHeight: 400,
      spacing: 5,
      quantities: { [closedRect.id]: 2 },
      originOffset: { x: Number.NaN, y: Number.POSITIVE_INFINITY },
    });
    expect(res.placedCount).toBe(2);
    expect(res.placements.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);

    // Previously nested output copies are tagged `nestedOutput: true` and skipped when excludeNestedOutput=true
    const docWithNested = { ...doc, entities: [...doc.entities, ...(res.addedEntities ?? [])] };
    const defaultReNest = analyzeNestCandidates(docWithNested, docWithNested.entities.map((e) => e.id), { excludeNestedOutput: true });
    expect(defaultReNest.closedIds).toEqual([closedRect.id]);
    const explicitSelect = analyzeNestCandidates(docWithNested, res.placements.map((p) => p.placedEntityId), { excludeNestedOutput: false });
    expect(explicitSelect.closedIds).toHaveLength(2);

    // joinEntities(..., closedOnly=true) only replaces closed loops and leaves separate open chains untouched!
    const loopLines = [
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 20, y: 0 }, p2: { x: 20, y: 20 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 20, y: 20 }, p2: { x: 0, y: 0 } },
    ];
    const openChain = [
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 100, y: 0 }, p2: { x: 120, y: 0 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 120, y: 0 }, p2: { x: 140, y: 10 } },
    ];
    const joinedClosedOnly = joinEntities([...loopLines, ...openChain], 1e-3, true);
    expect(joinedClosedOnly.joined).toHaveLength(1);
    expect(joinedClosedOnly.joined[0].closed).toBe(true);
    expect(joinedClosedOnly.consumedIds.size).toBe(3);
    expect(openChain.every((e) => !joinedClosedOnly.consumedIds.has(e.id))).toBe(true);

    // 3 lines + 2-segment open polyline where 1 segment sticks outside MUST NOT drop the sticking-out branch!
    const sq3Lines = [
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 20, y: 0 }, p2: { x: 20, y: 20 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 20, y: 20 }, p2: { x: 0, y: 20 } },
    ];
    const tailPoly = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline' as const,
      closed: false,
      vertices: [{ x: 0, y: 20 }, { x: 0, y: 0 }, { x: -30, y: 0 }],
    };
    const joinWithTail = joinEntities([...sq3Lines, tailPoly], 1e-3, true);
    expect(joinWithTail.joined).toHaveLength(0);
    expect(joinWithTail.consumedIds.size).toBe(0);

    // 2 lines + 2-segment L-shaped open polyline forming a clean rectangle DOES close atomically!
    const lPoly = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline' as const,
      closed: false,
      vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }],
    };
    const rem2Lines = [
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 20, y: 20 }, p2: { x: 0, y: 20 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 20 }, p2: { x: 0, y: 0 } },
    ];
    const joinL = joinEntities([lPoly, ...rem2Lines], 1e-3, true);
    expect(joinL.joined).toHaveLength(1);
    expect(joinL.joined[0].closed).toBe(true);
    expect(joinL.joined[0].vertices).toHaveLength(4);
    expect(joinL.consumedIds.size).toBe(3);

    // 4-line square + extra attached spur line at a corner (even listed BEFORE the square) closes the square & preserves the spur!
    const spurLine = { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: -25, y: -15 } };
    const sq4Lines = [
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 20, y: 0 }, p2: { x: 20, y: 20 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 20, y: 20 }, p2: { x: 0, y: 20 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 20 }, p2: { x: 0, y: 0 } },
    ];
    const joinWithSpur = joinEntities([spurLine, ...sq4Lines], 1e-3, true);
    expect(joinWithSpur.joined).toHaveLength(1);
    expect(joinWithSpur.joined[0].closed).toBe(true);
    expect(joinWithSpur.joined[0].vertices).toHaveLength(4);
    expect(joinWithSpur.consumedIds.size).toBe(4);
    expect(joinWithSpur.consumedIds.has(spurLine.id)).toBe(false);

    // Square with ONE duplicated edge MUST close into 1 valid 4-vertex closed square (NEVER a 2-point zero-area loop!)
    const dupEdge = { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } };
    const joinWithDup = joinEntities([sq4Lines[0], dupEdge, sq4Lines[1], sq4Lines[2], sq4Lines[3]], 1e-3, true);
    expect(joinWithDup.joined).toHaveLength(1);
    expect(joinWithDup.joined[0].closed).toBe(true);
    expect(joinWithDup.joined[0].vertices).toHaveLength(4);
    expect(joinWithDup.consumedIds.size).toBe(4);
    expect(joinWithDup.consumedIds.has(dupEdge.id)).toBe(false);

    // Two squares sharing ONE corner (figure-8) MUST ALWAYS produce 2 independent 4-vertex closed squares regardless of input order!
    const sq2Lines = [
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: -20, y: 0 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: -20, y: 0 }, p2: { x: -20, y: -20 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: -20, y: -20 }, p2: { x: 0, y: -20 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: -20 }, p2: { x: 0, y: 0 } },
    ];
    // Adversarial order starting with edge ending at shared corner (0,0) followed immediately by square 2's edges!
    const fig8OrderA = [sq4Lines[3], ...sq2Lines, sq4Lines[0], sq4Lines[1], sq4Lines[2]];
    const fig8OrderB = [...sq4Lines, ...sq2Lines];
    for (const order of [fig8OrderA, fig8OrderB]) {
      const resFig8 = joinEntities(order, 1e-3, true);
      expect(resFig8.joined).toHaveLength(2);
      expect(resFig8.joined.every((p) => p.closed && p.vertices.length === 4)).toBe(true);
      expect(resFig8.consumedIds.size).toBe(8);
    }

    // Two semicircular arcs forming a closed circle (2 vertices with non-zero bulge & positive area) MUST close AND nest cleanly!
    const arcTop = { ...makeBaseProps(doc), id: createId(), type: 'arc' as const, center: { x: 50, y: 50 }, radius: 15, startAngle: 0, endAngle: Math.PI };
    const arcBot = { ...makeBaseProps(doc), id: createId(), type: 'arc' as const, center: { x: 50, y: 50 }, radius: 15, startAngle: Math.PI, endAngle: Math.PI * 2 };
    const joinCircleArcs = joinEntities([arcTop, arcBot], 1e-3, true);
    expect(joinCircleArcs.joined).toHaveLength(1);
    expect(joinCircleArcs.joined[0].closed).toBe(true);
    expect(joinCircleArcs.joined[0].vertices).toHaveLength(2);
    expect(joinCircleArcs.consumedIds.size).toBe(2);
    const docArcCircle = { ...createBlankDocument('ArcCircle', 'mm'), entities: [joinCircleArcs.joined[0]] };
    const arcCand = analyzeNestCandidates(docArcCircle, [joinCircleArcs.joined[0].id]);
    expect(arcCand.closedIds).toEqual([joinCircleArcs.joined[0].id]);
    const arcNest = nestParts2D(docArcCircle, arcCand.closedIds, { sheetWidth: 200, sheetHeight: 200, spacing: 5 });
    expect(arcNest.placedCount).toBe(1);

    // 20x20 square + internal diagonal MUST ALWAYS yield the full 20x20 outer square (4 vertices) across different input orderings!
    const diagLine = { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 20, y: 20 } };
    const sqDiagOrders = [
      [diagLine, ...sq4Lines],
      [sq4Lines[2], diagLine, sq4Lines[0], sq4Lines[3], sq4Lines[1]],
      [...sq4Lines, diagLine],
    ];
    for (const order of sqDiagOrders) {
      const rDiag = joinEntities(order, 1e-3, true);
      expect(rDiag.joined).toHaveLength(1);
      expect(rDiag.joined[0].closed).toBe(true);
      expect(rDiag.joined[0].vertices).toHaveLength(4);
      expect(rDiag.consumedIds.has(diagLine.id)).toBe(false);
    }

    // Large coordinates (1e8, 1e8) AND tiny meter-scale (0.005 x 0.005) squares MUST both close cleanly without float64 precision loss!
    const off = 100_000_000;
    const farSquare = [
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: off, y: off }, p2: { x: off + 1, y: off } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: off + 1, y: off }, p2: { x: off + 1, y: off + 1 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: off + 1, y: off + 1 }, p2: { x: off, y: off + 1 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: off, y: off + 1 }, p2: { x: off, y: off } },
    ];
    const farRes = joinEntities(farSquare, 1e-3, true);
    expect(farRes.joined).toHaveLength(1);
    expect(farRes.joined[0].vertices).toHaveLength(4);
    const farDoc = { ...createBlankDocument('FarNest', 'mm'), entities: [farRes.joined[0]] };
    const farNest = nestParts2D(farDoc, [farRes.joined[0].id], { sheetWidth: 2, sheetHeight: 2, spacing: 0 });
    expect(farNest.placedCount).toBe(1);
    expect(farNest.utilizationPct).toBeCloseTo(25, 1);

    // 90° + 270° circle split + chord between endpoints MUST close the full 360° circle (2 arcs, leaving chord untouched!) in all 6 permutations!
    const arc90 = { ...makeBaseProps(doc), id: createId(), type: 'arc' as const, center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI / 2 };
    const arc270 = { ...makeBaseProps(doc), id: createId(), type: 'arc' as const, center: { x: 0, y: 0 }, radius: 10, startAngle: Math.PI / 2, endAngle: Math.PI * 2 };
    const chord = { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 10, y: 0 }, p2: { x: 0, y: 10 } };
    for (const perm of [
      [arc90, arc270, chord],
      [arc90, chord, arc270],
      [arc270, arc90, chord],
      [arc270, chord, arc90],
      [chord, arc90, arc270],
      [chord, arc270, arc90],
    ]) {
      const rCirc = joinEntities(perm, 1e-3, true);
      expect(rCirc.joined).toHaveLength(1);
      expect(rCirc.consumedIds.has(arc90.id)).toBe(true);
      expect(rCirc.consumedIds.has(arc270.id)).toBe(true);
      expect(rCirc.consumedIds.has(chord.id)).toBe(false);
    }

    // Shallow arcs + long chords (10,000 & 50,000 units with 0.002 sagitta, bulge ~4e-7 and ~8e-8) MUST join AND nest cleanly!
    for (const shallowL of [10000, 50000]) {
      const shallowSag = 0.002;
      const shallowR = (shallowL * shallowL) / (8 * shallowSag) + shallowSag / 2;
      const halfAng = Math.asin((shallowL / 2) / shallowR);
      const shallowChord = { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: -shallowL / 2, y: 0 }, p2: { x: shallowL / 2, y: 0 } };
      const shallowArc = {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'arc' as const,
        center: { x: 0, y: -(shallowR - shallowSag) },
        radius: shallowR,
        startAngle: Math.PI / 2 - halfAng,
        endAngle: Math.PI / 2 + halfAng,
      };
      for (const order of [[shallowChord, shallowArc], [shallowArc, shallowChord]]) {
        const rShallow = joinEntities(order, 1e-3, true);
        expect(rShallow.joined).toHaveLength(1);
        expect(rShallow.joined[0].closed).toBe(true);
        expect(rShallow.consumedIds.size).toBe(2);
        const sDoc = { ...createBlankDocument('ShallowNest', 'mm'), entities: [rShallow.joined[0]] };
        const sCand = analyzeNestCandidates(sDoc, [rShallow.joined[0].id]);
        expect(sCand.closedIds).toEqual([rShallow.joined[0].id]);
        expect(sCand.unsupportedIds).toHaveLength(0);
        const sNest = nestParts2D(sDoc, sCand.closedIds, { sheetWidth: shallowL + 2000, sheetHeight: 100, spacing: 1 });
        expect(sNest.placedCount).toBe(1);
      }
    }

    // Rotated 1° & 28° 20x20 squares + inner tangent semicircle at (1e8, 1e8), EVEN with a tiny 0.002 open spur at tangency, MUST extract outer square!
    for (const deg of [1, 28]) {
      const rotRad = (deg * Math.PI) / 180;
      const cosR = Math.cos(rotRad);
      const sinR = Math.sin(rotRad);
      const xform = (x: number, y: number) => ({ x: off + x * cosR - y * sinR, y: off + x * sinR + y * cosR });
      const rotSq = [
        { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: xform(0, 0), p2: xform(20, 0) },
        { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: xform(20, 0), p2: xform(20, 20) },
        { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: xform(20, 20), p2: xform(0, 20) },
        { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: xform(0, 20), p2: xform(0, 0) },
      ];
      const rotSemi = {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'arc' as const,
        center: xform(10, 0),
        radius: 10,
        startAngle: rotRad,
        endAngle: rotRad + Math.PI,
      };
      const tinySpur = {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'line' as const,
        p1: xform(20, 0),
        p2: xform(20.002, 0),
      };
      const rotRes = joinEntities([tinySpur, rotSemi, ...rotSq], 1e-3, true);
      expect(rotRes.joined).toHaveLength(1);
      expect(rotRes.joined[0].vertices).toHaveLength(4);
      expect(rotRes.consumedIds.has(rotSemi.id)).toBe(false);
      expect(rotRes.consumedIds.has(tinySpur.id)).toBe(false);
    }

    // Triangle with an interior point whose X is within `tol` of the leftmost vertex MUST still extract the full outer triangle!
    const triOuter = [
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 20 }, p2: { x: 0.003, y: 0 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0.003, y: 0 }, p2: { x: 20, y: 40 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 20, y: 40 }, p2: { x: 0, y: 20 } },
    ];
    const triInner = [
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 20 }, p2: { x: 0.0005, y: 19 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0.003, y: 0 }, p2: { x: 0.0005, y: 19 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 20, y: 40 }, p2: { x: 0.0005, y: 19 } },
    ];
    const triRes = joinEntities([...triInner, ...triOuter], 1e-3, true);
    expect(triRes.joined).toHaveLength(1);
    expect(triOuter.every((e) => triRes.consumedIds.has(e.id))).toBe(true);

    // Tangent curvature tie-break: 20x20 square + inner tangent semicircle MUST extract the 4-vertex outer square (area 400)!
    const innerSemi = { ...makeBaseProps(doc), id: createId(), type: 'arc' as const, center: { x: 10, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI };
    const sqSemiRes = joinEntities([innerSemi, ...sq4Lines], 1e-3, true);
    expect(sqSemiRes.joined).toHaveLength(1);
    expect(sqSemiRes.joined[0].vertices).toHaveLength(4);
    expect(sqSemiRes.consumedIds.has(innerSemi.id)).toBe(false);

    // 40x20 rectangle with tangent corner fillets + sharp corner stubs MUST extract the sharp outer rectangle (800 area)!
    const rF = 2;
    const filletRectLines = [
      // Bottom edge split at x=2 and x=38
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: rF, y: 0 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: rF, y: 0 }, p2: { x: 40 - rF, y: 0 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 40 - rF, y: 0 }, p2: { x: 40, y: 0 } },
      // Right edge split at y=2 and y=18
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 40, y: 0 }, p2: { x: 40, y: rF } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 40, y: rF }, p2: { x: 40, y: 20 - rF } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 40, y: 20 - rF }, p2: { x: 40, y: 20 } },
      // Top edge split at x=38 and x=2
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 40, y: 20 }, p2: { x: 40 - rF, y: 20 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 40 - rF, y: 20 }, p2: { x: rF, y: 20 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: rF, y: 20 }, p2: { x: 0, y: 20 } },
      // Left edge split at y=18 and y=2
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 20 }, p2: { x: 0, y: 20 - rF } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 20 - rF }, p2: { x: 0, y: rF } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: rF }, p2: { x: 0, y: 0 } },
    ];
    const filletArcs = [
      { ...makeBaseProps(doc), id: createId(), type: 'arc' as const, center: { x: 40 - rF, y: rF }, radius: rF, startAngle: (3 * Math.PI) / 2, endAngle: Math.PI * 2 },
      { ...makeBaseProps(doc), id: createId(), type: 'arc' as const, center: { x: 40 - rF, y: 20 - rF }, radius: rF, startAngle: 0, endAngle: Math.PI / 2 },
      { ...makeBaseProps(doc), id: createId(), type: 'arc' as const, center: { x: rF, y: 20 - rF }, radius: rF, startAngle: Math.PI / 2, endAngle: Math.PI },
      { ...makeBaseProps(doc), id: createId(), type: 'arc' as const, center: { x: rF, y: rF }, radius: rF, startAngle: Math.PI, endAngle: (3 * Math.PI) / 2 },
    ];
    const filletRes = joinEntities([...filletArcs, ...filletRectLines], 1e-3, true);
    expect(filletRes.joined).toHaveLength(1);
    expect(filletArcs.every((a) => !filletRes.consumedIds.has(a.id))).toBe(true);
    expect(filletRectLines.every((l) => filletRes.consumedIds.has(l.id))).toBe(true);

    const tinySquare = [
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 0.005, y: 0 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0.005, y: 0 }, p2: { x: 0.005, y: 0.005 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0.005, y: 0.005 }, p2: { x: 0, y: 0.005 } },
      { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0.005 }, p2: { x: 0, y: 0 } },
    ];
    const tinyRes = joinEntities(tinySquare, 1e-3, true);
    expect(tinyRes.joined).toHaveLength(1);
    expect(tinyRes.joined[0].vertices).toHaveLength(4);

    // High-degree shared-hub performance: 1,000 triangles meeting at (0,0) must complete fast (O(N log N)) and extract all 1,000 loops!
    const starLines = [];
    for (let k = 0; k < 1000; k++) {
      const a1 = (k * Math.PI * 2) / 1000;
      const a2 = ((k + 0.4) * Math.PI * 2) / 1000;
      const p1 = { x: Math.cos(a1) * 50, y: Math.sin(a1) * 50 };
      const p2 = { x: Math.cos(a2) * 50, y: Math.sin(a2) * 50 };
      starLines.push(
        { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: { x: 0, y: 0 }, p2: p1 },
        { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: p1, p2: p2 },
        { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: p2, p2: { x: 0, y: 0 } },
      );
    }
    const t0 = cpuNow();
    const starRes = joinEntities(starLines, 1e-3, true);
    const dt = cpuNow() - t0;
    expect(starRes.joined).toHaveLength(1000);
    expect(dt).toBeLessThan(1000);
  });
});
