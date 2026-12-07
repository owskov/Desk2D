import { describe, expect, it } from 'vitest';
import {
  buildArcSlotVertices,
  buildStraightSlotVertices,
  dist,
  distPointToSegment,
  filterHatchLoopsByIslandMode,
  findBoundaryLeakPoints,
  fitArcsToMicroSegments,
  generateCustomPatSegments,
  midpointLineEndpoints,
  parsePatFile,
  pointInPolygon,
  pt,
  samplePolyline,
  simplifyPolylineDP,
  traceBinaryMaskToPolygons,
  traceEnclosedCycleWithGapTolerance,
} from '@geom/index';
import {
  addDynamicBlockParam,
  autoNumberEntities,
  CadDocument,
  CadEntity,
  clipEntitiesToPolygon,
  compareDrawings,
  computeAutoBlockWipeout,
  computeDimensionGeometry,
  computeDimensionTicks,
  createBlankDocument,
  createId,
  createLiveWorksheet,
  createMidpointLineEntity,
  createSlotEntity,
  detectEnclosedLoopsWithGapTol,
  detectHardwareCapabilities,
  dispatchWorkerOrFallback,
  divideOrMeasureWithBlock,
  editLiveWorksheetCell,
  enforcePure2DDocument,
  equalizeSlotEntities,
  explodeEntity,
  explodeStrokeTextToPolylines,
  getAllBuiltInSymbols,
  layoutStrokeTextSegments,
  makeBaseProps,
  multiWindowStretch,
  offsetEntitySymmetric,
  parseLffFont,
  peditAdvanced,
  renameAnonymousBlocks,
  resolveCommandName,
  resolveDimensionCollisions,
  resolveDynamicInsertEntities,
  resolveEffectiveLayerStyle,
  restoreFilletOrChamferCorner,
  runCadBackgroundTask,
  runCompareDrawingsAsync,
  runGeometryDoctor,
  runGeometryDoctorAsync,
  searchSymbolLibrary,
  selectByLayer,
  selectClosedCurves,
  selectDuplicateEntities,
  selectOpenCurves,
  selectZeroLengthEntities,
  setViewportLayerOverride,
  setXrefPathMode,
  smartChamferTwoLines,
  smartFilletTwoLines,
  switchDocumentUnits,
  syncBlockAttrParamLinks,
  terminateCadWorkerPool,
  translateEntity,
  updateAssociativeArray,
  updateSmartFilletRadius,
  WorkerAbortError,
  wrapDimLabel,
  type LineEntity,
  type MLineEntity,
  type PolylineEntity,
} from '@core/index';
import { analyzeParametricDof, solveConstraintsSafe } from '@parametric/index';
import {
  calibrateEntitiesBy2Points,
  compareResultToCsv,
  deserializeProject,
  exportDocumentToPdf,
  exportDocumentToSvg,
  filterCompareResult,
  importSvgToCadDocument,
  resolvePlotColorSafe,
  serializeProject,
  serializeProjectCanonical,
  simplifyImportedMicroSegments,
  vectorizeRasterMaskToDocument,
} from '@export/index';
import { exportDocumentToDwgModern } from '@dwg/index';
import {
  applyDogBoneFillets,
  applyKerfCompensation,
  exportDocumentToGcode,
  generateFingerJointPanel,
  generateTabAndSlotPair,
  getDefaultCamParamsForUnits,
  nestParts2D,
} from '@cam/index';
import {
  autoNumberWireNets,
  connectBlockPinsWithWire,
  createRoomAreaTag,
  cutListToTableEntity,
  exportShareableRedlineHtml,
  generateElectricalCrossRefReport,
  generateWoodworkingCutList,
  healSmartWallOpenings,
  importRedlinesToTrace,
  insertSmartWallOpening,
  rerouteConnectedWires,
  resolveBlockPinWorldPosition,
} from '@niche/index';
import { applyJsPluginDelta, runSandboxedJsPlugin, tryApplyJsPluginDelta } from '@scripting/index';
import {
  AgentSessionManager,
  buildMarkupAssistTrace,
  executeAgentTool,
  executeNaturalSelectionCommand,
  runPreExportDrawingAudit,
} from '@agent/index';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

function makeLine(doc: CadDocument, x1: number, y1: number, x2: number, y2: number, layer = '0'): LineEntity {
  return { ...makeBaseProps(doc), layer, type: 'line', p1: pt(x1, y1), p2: pt(x2, y2) };
}

function makeRectPoly(doc: CadDocument, x: number, y: number, w: number, h: number, closed = true): PolylineEntity {
  return {
    ...makeBaseProps(doc),
    type: 'polyline',
    closed,
    vertices: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  };
}

describe('Desk2D v4.0 Complete 46-Feature Suite (FR-001 – FR-046)', () => {
  it('FR-001 & FR-002: symmetric two-sided offset (open/line-cap/arc-cap) and midpoint line', () => {
    const doc = createBlankDocument();
    const line = makeLine(doc, 0, 0, 100, 0);

    const openOff = offsetEntitySymmetric(line, 5, 'none', doc);
    expect(openOff).toHaveLength(2);
    expect(openOff[0].type).toBe('line');
    expect(Math.abs((openOff[0] as LineEntity).p1.y - 5)).toBeLessThan(1e-6);
    expect(Math.abs((openOff[1] as LineEntity).p1.y + 5)).toBeLessThan(1e-6);

    const capped = offsetEntitySymmetric(line, 5, 'arc', doc);
    expect(capped).toHaveLength(1);
    expect(capped[0].type).toBe('polyline');
    expect((capped[0] as PolylineEntity).closed).toBe(true);
    expect((capped[0] as PolylineEntity).vertices.some((v) => v.bulge === -1)).toBe(true);

    const mid = createMidpointLineEntity(pt(50, 50), pt(80, 50), doc)!;
    expect(mid.p1).toEqual(pt(20, 50));
    expect(mid.p2).toEqual(pt(80, 50));
    expect(midpointLineEndpoints(pt(0, 0), pt(10, 5))).toEqual({ p1: pt(-10, -5), p2: pt(10, 5) });
  });

  it('FR-004: straight & curved slots and SLOTEQUAL width equalization', () => {
    let doc = createBlankDocument();
    const s1 = createSlotEntity({ kind: 'straight', center1: pt(0, 0), center2: pt(40, 0), width: 10 }, doc)!;
    const s2 = createSlotEntity({ kind: 'arc', arcCenter: pt(0, 0), midRadius: 50, startAngle: 0, endAngle: Math.PI / 2, width: 12 }, doc)!;
    expect(s1.closed).toBe(true);
    expect(s1.slotMeta?.width).toBe(10);
    expect(s2.slotMeta?.kind).toBe('arc');
    expect(buildStraightSlotVertices(pt(0, 0), pt(20, 0), 8)?.length).toBe(4);
    expect(buildArcSlotVertices(pt(0, 0), 30, 0, Math.PI / 3, 6)?.length).toBe(4);

    doc = { ...doc, entities: [s1, s2] };
    const eq = equalizeSlotEntities(doc, [s1.id, s2.id], 16);
    expect(eq.updatedCount).toBe(2);
    expect((eq.doc.entities[0] as PolylineEntity).slotMeta?.width).toBe(16);
    expect((eq.doc.entities[1] as PolylineEntity).slotMeta?.width).toBe(16);
  });

  it('FR-005: enforces strict pure 2D (Z=0) and reports stray 3D coordinates', () => {
    const doc = createBlankDocument();
    const line = makeLine(doc, 0, 0, 50, 0);
    (line.p1 as unknown as Record<string, number>).z = 12.5;
    doc.entities.push(line);

    const res = enforcePure2DDocument(doc);
    expect(res.zValuesFound).toBe(1);
    expect('z' in (res.doc.entities[0] as LineEntity).p1).toBe(false);
    expect(res.doc.settings.enforcePure2D).toBe(true);
  });

  it('FR-006: smart FILLET & CHAMFER remember corners, restore on delete, and update radius live', () => {
    const doc = createBlankDocument();
    const l1 = makeLine(doc, 0, 0, 100, 0);
    const l2 = makeLine(doc, 100, 0, 100, 100);
    const fRes = smartFilletTwoLines(l1, l2, 10, pt(20, 0), pt(100, 80), doc)!;
    expect(fRes.arc?.filletMemory?.corner.x).toBeCloseTo(100, 4);
    expect(fRes.arc?.filletMemory?.corner.y).toBeCloseTo(0, 4);

    const docWithFillet: CadDocument = { ...doc, entities: [fRes.line1, fRes.line2, fRes.arc!] };
    // Update radius dynamically from 10 -> 20
    const updated = updateSmartFilletRadius(docWithFillet, fRes.arc!.id, 20);
    expect(updated.updated).toBe(true);
    const newArc = updated.doc.entities.find((e) => e.id === fRes.arc!.id);
    expect(newArc?.type === 'arc' && newArc.radius).toBeCloseTo(20, 4);

    // Restore original corner
    const restored = restoreFilletOrChamferCorner(updated.doc, fRes.arc!.id);
    expect(restored.restored).toBe(true);
    expect(restored.doc.entities).toHaveLength(2);
    const rL1 = restored.doc.entities.find((e) => e.id === l1.id) as LineEntity;
    expect(rL1.p2.x).toBeCloseTo(100, 4);
    expect(rL1.p2.y).toBeCloseTo(0, 4);

    // Smart chamfer memory
    const cRes = smartChamferTwoLines(l1, l2, 10, 10, pt(20, 0), pt(100, 80), doc)!;
    expect(cRes.chamferLine?.filletMemory?.kind).toBe('chamfer');
  });

  it('FR-007 & FR-008 & FR-009: MSTRETCH, Persistent Selection toggle, and Rhino-style selection filters', () => {
    let doc = createBlankDocument();
    const l1 = makeLine(doc, 0, 0, 100, 0, 'WALLS');
    const l2 = makeLine(doc, 0, 0, 100, 0, 'WALLS'); // duplicate
    const zero = makeLine(doc, 5, 5, 5, 5, '0');
    const closedRect = makeRectPoly(doc, 200, 0, 50, 50, true);
    doc = { ...doc, entities: [l1, l2, zero, closedRect] };

    expect(selectByLayer(doc, 'WALLS')).toHaveLength(2);
    expect(selectOpenCurves(doc)).toContain(l1.id);
    expect(selectClosedCurves(doc)).toEqual([closedRect.id]);
    expect(selectDuplicateEntities(doc)).toHaveLength(1);
    expect(selectZeroLengthEntities(doc)).toEqual([zero.id]);

    const ms = multiWindowStretch(
      doc,
      [
        { minX: 90, minY: -5, maxX: 110, maxY: 5 },
        { minX: 245, minY: -5, maxX: 255, maxY: 55 },
      ],
      pt(25, 0),
    );
    expect(ms.stretchedCount).toBeGreaterThanOrEqual(2);
    expect((ms.doc.entities[0] as LineEntity).p2.x).toBeCloseTo(125, 5);
    expect((ms.doc.entities[3] as PolylineEntity).vertices[1].x).toBeCloseTo(275, 5);

    const toggle = startCommand('PERSISTSEL', doc, new Set());
    const nextDoc = toggle.docPatch!(doc);
    expect(nextDoc.settings.persistentSelection).toBe(true);
  });

  it('FR-010 & FR-011: Geometry Doctor heals micro-gaps/duplicates + Block DIVIDE & advanced PEDIT', () => {
    let doc = createBlankDocument();
    // Nearly-closed square with 0.03mm gap + zero-length line + duplicate line
    const l1 = makeLine(doc, 0, 0, 100, 0);
    const l2 = makeLine(doc, 100.02, 0, 100, 100);
    const l3 = makeLine(doc, 100, 100, 0, 100);
    const l4 = makeLine(doc, 0, 100, 0, 0);
    const dup = makeLine(doc, 0, 0, 100, 0);
    const zero = makeLine(doc, 50, 50, 50, 50);
    doc = { ...doc, entities: [l1, l2, l3, l4, dup, zero] };

    const report = runGeometryDoctor(doc, { gapTolerance: 0.05, autoFix: true });
    expect(report.zeroLengthRemoved).toBe(1);
    expect(report.duplicatesRemoved).toBeGreaterThanOrEqual(1);
    expect(report.microGapsHealed).toBeGreaterThanOrEqual(1);

    // Block DIVIDE & advanced PEDIT
    doc.blocks['POST'] = { name: 'POST', basePoint: pt(0, 0), entities: [makeLine(doc, 0, -2, 0, 2)] };
    const inserts = divideOrMeasureWithBlock(doc, l1, 'divide', 4, 'POST', true);
    expect(inserts).toHaveLength(3);
    expect(inserts[0].position.x).toBeCloseTo(25, 4);

    const poly = makeRectPoly(doc, 0, 0, 40, 40, true);
    doc.entities.push(poly);
    const fitted = peditAdvanced(doc, poly, { kind: 'fit' });
    expect(fitted.entity?.vertices.some((v) => Math.abs(v.bulge ?? 0) > 1e-4)).toBe(true);
    const decurved = peditAdvanced(fitted.doc, fitted.entity!, { kind: 'decurve' });
    expect(decurved.entity?.vertices.every((v) => !v.bulge)).toBe(true);
    const splined = peditAdvanced(decurved.doc, decurved.entity!, { kind: 'spline', subdivisions: 1 });
    expect((splined.entity?.vertices.length ?? 0)).toBeGreaterThan(poly.vertices.length);

    // Associative array update
    const arrSeed: CadEntity = {
      ...makeLine(doc, 0, 0, 10, 0),
      arrayMeta: { arrayId: 'arr1', kind: 'rect', rows: 2, cols: 2, rowSpacing: 20, colSpacing: 20 },
    };
    const arrDoc: CadDocument = { ...doc, entities: [arrSeed] };
    const arrUpd = updateAssociativeArray(arrDoc, 'arr1', { rows: 3, cols: 3 });
    expect(arrUpd.itemCount).toBe(9);
  });

  it('FR-014 & FR-015: HPGAPTOL gap-tolerant hatch, island modes, leak diagnostics & .PAT parser', () => {
    let doc = createBlankDocument();
    // Square with a 1.0 unit gap at top-right corner
    doc.entities.push(
      makeLine(doc, 0, 0, 100, 0),
      makeLine(doc, 100, 0, 100, 99),
      makeLine(doc, 99.5, 100, 0, 100),
      makeLine(doc, 0, 100, 0, 0),
    );
    const leaks = findBoundaryLeakPoints(
      [
        { kind: 'segment', p1: pt(0, 0), p2: pt(100, 0) },
        { kind: 'segment', p1: pt(100, 0), p2: pt(100, 99) },
        { kind: 'segment', p1: pt(99.5, 100), p2: pt(0, 100) },
        { kind: 'segment', p1: pt(0, 100), p2: pt(0, 0) },
      ],
      1e-3,
    );
    expect(leaks.length).toBeGreaterThanOrEqual(2);

    const bridged = traceEnclosedCycleWithGapTolerance(
      [
        { kind: 'segment', p1: pt(0, 0), p2: pt(100, 0) },
        { kind: 'segment', p1: pt(100, 0), p2: pt(100, 99) },
        { kind: 'segment', p1: pt(99.5, 100), p2: pt(0, 100) },
        { kind: 'segment', p1: pt(0, 100), p2: pt(0, 0) },
      ],
      pt(50, 50),
      2.0,
    );
    expect(bridged).not.toBeNull();
    expect(bridged!.length).toBeGreaterThanOrEqual(4);

    const detected = detectEnclosedLoopsWithGapTol(doc, pt(50, 50), 2.0, 'outer');
    expect(detected.loops).not.toBeNull();
    expect(detected.usedGapBridge).toBe(true);

    const outer = [pt(0, 0), pt(100, 0), pt(100, 100), pt(0, 100)];
    const mid = [pt(20, 20), pt(80, 20), pt(80, 80), pt(20, 80)];
    const inner = [pt(35, 35), pt(65, 35), pt(65, 65), pt(35, 65)];
    expect(filterHatchLoopsByIslandMode([outer, mid, inner], 'ignore')).toHaveLength(1);
    expect(filterHatchLoopsByIslandMode([outer, mid, inner], 'outer')).toHaveLength(2);
    expect(filterHatchLoopsByIslandMode([outer, mid, inner], 'normal')).toHaveLength(3);

    const pats = parsePatFile('*DIAG45, Diagonal\n45, 0,0, 0,10\n-45, 0,0, 0,10, 5,-2');
    expect(pats).toHaveLength(1);
    const segs = generateCustomPatSegments([outer], pats[0], 1, 0);
    expect(segs.length).toBeGreaterThan(5);
  });

  it('FR-019: Parametric DOF analyzer detects under/full/over constraints & safe rollback on conflicts', () => {
    const doc = createBlankDocument();
    const l1 = makeLine(doc, 0, 0, 50, 10);
    doc.entities.push(l1);
    doc.constraints = [
      { id: 'c1', category: 'geometric', kind: 'horizontal', entityIds: [l1.id] },
      { id: 'c2', category: 'geometric', kind: 'vertical', entityIds: [l1.id] },
    ];
    const dof = analyzeParametricDof(doc);
    expect(dof.overConstrainedIds).toContain(l1.id);
    expect(dof.conflictingConstraintIds).toEqual(expect.arrayContaining(['c1', 'c2']));

    const safe = solveConstraintsSafe(doc);
    expect(safe.rolledBack).toBe(true);
    expect(safe.warning).toContain('Conflicting');
  });

  it('FR-020 – FR-024: Dim collision auto-space, TCOUNT, bidirectional Live Worksheet, stroke fonts & UNITSWITCH', () => {
    let doc = createBlankDocument('Test', 'mm');
    const t1: CadEntity = { ...makeBaseProps(doc), type: 'text', position: pt(0, 0), text: 'OLD', height: 10, rotation: 0, align: 'left' };
    const t2: CadEntity = { ...makeBaseProps(doc), type: 'text', position: pt(50, 0), text: 'OLD', height: 10, rotation: 0, align: 'left' };
    const d1: CadEntity = { ...makeBaseProps(doc), type: 'dimension', dimType: 'linear', p1: pt(0, 0), p2: pt(50, 0), textPos: pt(25, 20) };
    const d2: CadEntity = { ...makeBaseProps(doc), type: 'dimension', dimType: 'linear', p1: pt(0, 0), p2: pt(60, 0), textPos: pt(25, 20) };
    doc = { ...doc, entities: [t1, t2, d1, d2] };

    // FR-020
    const spaced = resolveDimensionCollisions(doc);
    expect(spaced.adjustedCount).toBe(1);

    // FR-021
    const numbered = autoNumberEntities(spaced.doc, [t1.id, t2.id], { prefix: 'D-', start: 1, step: 1, padZeros: 2 });
    expect(numbered.labels).toEqual(['D-01', 'D-02']);

    // FR-022 Bidirectional Live Worksheet
    const ws = createLiveWorksheet(numbered.doc, pt(0, -50), { filterTypes: ['text'] });
    const docWithWs: CadDocument = { ...numbered.doc, entities: [...numbered.doc.entities, ws] };
    const labelCol = ws.cells[0].indexOf('Label');
    const edited = editLiveWorksheetCell(docWithWs, ws.id, 1, labelCol, 'DOOR-MAIN');
    expect(edited.updatedEntityId).toBe(t1.id);
    expect((edited.doc.entities.find((e) => e.id === t1.id) as { text: string }).text).toBe('DOOR-MAIN');

    // FR-023 Stroke Fonts & LFF parser
    const strokes = layoutStrokeTextSegments('CNC A42', pt(0, 0), 10, 0, 'simplex');
    expect(strokes.length).toBeGreaterThanOrEqual(7);
    const exploded = explodeStrokeTextToPolylines(t1 as Extract<CadEntity, { type: 'text' }>, 'iso');
    expect(exploded.length).toBeGreaterThan(2);
    const lff = parseLffFont('# LetterSpacing: 3\n[0041]\n0,0;3,9;6,0\n1,3;5,3\n');
    expect(lff.glyphs['A'].strokes).toHaveLength(2);

    // FR-024 Metric -> Imperial switch
    const sw = switchDocumentUnits(doc, 'in', true);
    expect(sw.doc.settings.units).toBe('in');
    expect(sw.scaleFactor).toBeCloseTo(1 / 25.4, 5);
  });

  it('FR-025 – FR-029: Dynamic block attr-param links, auto-wipeout, anon rename, deduplicated symbol library & XREF/VP overrides', () => {
    let doc = createBlankDocument();
    doc.blocks['*U12'] = {
      name: '*U12',
      basePoint: pt(0, 0),
      entities: [makeRectPoly(doc, 0, 0, 90, 10)],
      autoWipeout: true,
      attDefs: [{ tag: 'WIDTH', prompt: 'Width', defaultValue: '90', position: pt(45, 5), height: 5, multiline: true }],
    };
    const ins: CadEntity = {
      ...makeBaseProps(doc),
      type: 'insert',
      blockName: '*U12',
      position: pt(10, 10),
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      attributes: { WIDTH: '120' },
    };
    doc = { ...doc, entities: [ins] };

    // FR-027 Rename anonymous blocks
    const ren = renameAnonymousBlocks(doc, 'DOOR_');
    expect(ren.renamedMap['*U12']).toBe('DOOR_1');
    doc = ren.doc;

    // FR-025 Add dynamic param + link WIDTH attr -> stretchX
    doc = addDynamicBlockParam(
      doc,
      'DOOR_1',
      { name: 'Width', kind: 'stretch', axis: 'x', position: pt(90, 0) },
      { tag: 'WIDTH', prop: 'stretchX', baseValue: 90 },
    );
    const synced = syncBlockAttrParamLinks(
      doc.entities[0] as Extract<CadEntity, { type: 'insert' }>,
      doc.blocks['DOOR_1'],
      'attrToParam',
    );
    expect(synced.dynamicValues?.stretchX).toBeCloseTo(30, 4);

    // FR-026 Auto-wipeout
    const wipe = computeAutoBlockWipeout(doc.blocks['DOOR_1'], doc);
    expect(wipe?.type).toBe('wipeout');
    const resolved = resolveDynamicInsertEntities(synced, doc);
    expect(resolved[0].type).toBe('wipeout');

    // FR-028 Expanded deduplicated Symbol Library (56 static symbols + parametric ISO M3–M24 via STDPART)
    const allSyms = getAllBuiltInSymbols();
    expect(allSyms.length).toBeGreaterThanOrEqual(55);
    expect(new Set(allSyms.map((s) => s.id)).size).toBe(allSyms.length);
    expect(searchSymbolLibrary('plc', 'Electrical').length).toBeGreaterThanOrEqual(1);

    // FR-029 XREF relative path & Viewport layer overrides
    const xref: CadEntity = {
      ...makeBaseProps(doc),
      type: 'xref',
      name: 'BASE',
      fileName: 'C:/Projects/BasePlan.dwg',
      position: pt(0, 0),
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      entities: [],
    };
    doc = {
      ...doc,
      entities: [...doc.entities, xref],
      layouts: [{ ...doc.layouts[0], viewports: [{ id: 'vp1', x: 10, y: 10, width: 100, height: 80, camera: doc.camera, scale: 50, locked: true, frozenLayers: [] }] }],
    };
    doc = setXrefPathMode(doc, xref.id, 'relative');
    expect((doc.entities.find((e) => e.id === xref.id) as { fileName: string }).fileName).toBe('./BasePlan.dwg');
    doc = setViewportLayerOverride(doc, doc.layouts[0].id, 'vp1', '0', { color: '#ef4444', lineweight: 0.5 });
    const eff = resolveEffectiveLayerStyle(doc.layers[0], doc.layouts[0].viewports![0].layerOverrides);
    expect(eff.color).toBe('#ef4444');
    expect(eff.lineweight).toBe(0.5);
  });

  it('FR-030 – FR-035: Modern DWG export, SVGIMPORT, 2P calibration, raster trace, canonical Git .f2d, plot color safety & worker pool', async () => {
    const svg = `<svg viewBox="0 0 100 100"><g id="CUT"><rect x="10" y="10" width="40" height="20" stroke="#ff0000"/><circle cx="70" cy="50" r="10"/><path d="M0 0 L20 0 Q30 10 20 20 Z"/></g></svg>`;
    const imp = importSvgToCadDocument(svg, 'Part');
    expect(imp.entityCount).toBe(3);
    expect(imp.layersCreated).toContain('CUT');

    // FR-030 Modern DWG export (graceful AC1004 fallback in Node)
    const dwgRes = await exportDocumentToDwgModern(imp.doc, { version: 'AC1032', includeCompanionDxf: true });
    expect(dwgRes.bytes.byteLength).toBeGreaterThan(64);
    expect(dwgRes.companionDxf).toContain('SECTION');

    // FR-032 2-point calibration, micro-segment arc fitting & raster tracing
    const cal = calibrateEntitiesBy2Points(imp.doc, null, pt(0, 0), pt(10, 0), 25);
    expect(cal.scaleFactor).toBeCloseTo(2.5, 5);

    const arcPts = Array.from({ length: 16 }, (_, i) => {
      const a = (i * Math.PI) / 30;
      return pt(50 * Math.cos(a), 50 * Math.sin(a));
    });
    const fitted = fitArcsToMicroSegments(arcPts, 0.05);
    expect(fitted.length).toBeLessThan(arcPts.length);
    expect(simplifyPolylineDP([pt(0, 0), pt(5, 0.001), pt(10, 0)], 0.05)).toHaveLength(2);
    const simpDoc = simplifyImportedMicroSegments({
      ...createBlankDocument(),
      entities: [{ ...makeBaseProps(createBlankDocument()), type: 'polyline', closed: false, vertices: arcPts }],
    });
    expect(simpDoc.simplifiedCount).toBe(1);

    // 10x10 binary mask with 4x4 foreground square
    const mask = new Uint8Array(100);
    for (let y = 3; y < 7; y++) for (let x = 3; x < 7; x++) mask[y * 10 + x] = 1;
    expect(traceBinaryMaskToPolygons(10, 10, mask, 2, 0.2).length).toBeGreaterThanOrEqual(1);
    const vecDoc = vectorizeRasterMaskToDocument(createBlankDocument(), 10, 10, mask, { cellSize: 2 });
    expect(vecDoc.createdCount).toBeGreaterThanOrEqual(1);

    // FR-033 Canonical Git .f2d preserves entity draw order (Z-order) and is deterministic across object key permutations!
    const c1 = serializeProjectCanonical(imp.doc, { deterministicTimestamp: true });
    const permutedDoc = {
      ...imp.doc,
      settings: Object.fromEntries(Object.entries(imp.doc.settings).reverse()),
      blocks: Object.fromEntries(Object.entries(imp.doc.blocks).reverse()),
    } as unknown as CadDocument;
    const c2 = serializeProjectCanonical(permutedDoc, { deterministicTimestamp: true });
    expect(c1).toBe(c2);
    // Draw order IS semantically preserved (reversing entities must NOT scramble Z-order!)
    const cRev = serializeProjectCanonical({ ...imp.doc, entities: [...imp.doc.entities].reverse() }, { deterministicTimestamp: true });
    expect(cRev).not.toBe(c1);
    const roundTripped = deserializeProject(c1);
    expect(roundTripped.entities.map((e) => e.id)).toEqual(imp.doc.entities.map((e) => e.id));
    const cmp = compareDrawings(createBlankDocument(), imp.doc);
    expect(filterCompareResult(cmp, 'text').onlyInB).toHaveLength(0);
    expect(compareResultToCsv(cmp)).toContain('ADDED');

    // FR-034 Plot color safety (white ink on white paper -> crisp black)
    expect(resolvePlotColorSafe('#ffffff', { paperBackgroundHex: '#ffffff' })).toBe('#000000');
    expect(resolvePlotColorSafe('#ffffff', { explicitTrueColor: true, colorAci: 255 })).toBe('#fefefe');
    expect(resolvePlotColorSafe('#38bdf8', { monochrome: true })).toBe('#000000');

    // FR-035 Worker pool telemetry & async runner
    const hw = detectHardwareCapabilities();
    expect(hw.hardwareConcurrency).toBeGreaterThanOrEqual(1);
    const bg = await runCadBackgroundTask('custom', 21, (n) => n * 2);
    expect(bg.result).toBe(42);
  });

  it('FR-037 – FR-040: CNC/Laser kerf compensation, true-shape 2D nesting, dog-bone/finger-joint/tab-slot & G-code', () => {
    let doc = createBlankDocument();
    const outerPlate = makeRectPoly(doc, 0, 0, 100, 60, true);
    const innerHole = makeRectPoly(doc, 20, 20, 20, 20, true);
    doc = { ...doc, entities: [outerPlate, innerHole] };

    // FR-037 Kerf compensation
    const kerf = applyKerfCompensation(doc, [outerPlate.id, innerHole.id], { kerfWidth: 2, keepOriginal: true });
    expect(kerf.outerCompensated).toBe(1);
    expect(kerf.innerCompensated).toBe(1);
    const outComp = kerf.doc.entities.find((e) => e.id === kerf.createdIds[0]) as PolylineEntity;
    const inComp = kerf.doc.entities.find((e) => e.id === kerf.createdIds[1]) as PolylineEntity;
    // Outer expanded from 100x60 -> 102x62; inner shrunk from 20x20 -> 18x18
    expect(Math.max(...outComp.vertices.map((v) => v.x)) - Math.min(...outComp.vertices.map((v) => v.x))).toBeCloseTo(102, 2);
    expect(Math.max(...inComp.vertices.map((v) => v.x)) - Math.min(...inComp.vertices.map((v) => v.x))).toBeCloseTo(18, 2);

    // FR-038 True-shape 2D nesting
    const nested = nestParts2D(doc, [outerPlate.id], {
      sheetWidth: 250,
      sheetHeight: 150,
      spacing: 5,
      quantities: { [outerPlate.id]: 4 },
    });
    expect(nested.placedCount).toBe(4);
    expect(nested.sheetsUsed).toBe(1);
    expect(nested.utilizationPct).toBeGreaterThan(50);

    // FR-039 Dog-bone on L-shaped pocket with concave corner + Finger-joint + Tab-slot
    const lShape: PolylineEntity = {
      ...makeBaseProps(doc),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(60, 0), pt(60, 30), pt(30, 30), pt(30, 60), pt(0, 60)],
    };
    const db = applyDogBoneFillets(lShape, 6, 'dogbone');
    expect(db.cornersModified).toBe(1);
    expect(db.entity.vertices.length).toBeGreaterThan(lShape.vertices.length);

    const finger = generateFingerJointPanel(100, 60, 3, 5, 0.15, doc);
    expect(finger.closed).toBe(true);
    expect(finger.vertices.length).toBeGreaterThan(20);

    const ts = generateTabAndSlotPair(100, 6, 12, 3, 0.15, doc);
    expect(ts.slots).toHaveLength(3);

    // FR-040 G-code export
    const gc = exportDocumentToGcode(doc, [outerPlate.id, innerHole.id], { cutDepth: 6, stepDown: 2, holdingTabs: 2 });
    expect(gc.pathCount).toBe(2);
    expect(gc.passCount).toBe(3);
    expect(gc.gcode).toContain('G21');
    expect(gc.gcode).toContain('M3 S');
    expect(gc.gcode).toContain('Holding tab');
  });

  it('FR-041 – FR-044: Woodworking Cut List, Smart Wall Openings & Room Tag, Offline Redline HTML & Electrical Smart Wires', () => {
    let doc = createBlankDocument();
    const panel: PolylineEntity = {
      ...makeRectPoly(doc, 0, 0, 800, 400, true),
      cutListMeta: { partName: 'Side Panel', material: 'Birch Ply', thickness: 18, grainAngleDeg: 0, quantity: 2 },
    };
    doc.entities.push(panel);

    // FR-041 Woodworking Cut List
    const cl = generateWoodworkingCutList(doc, [panel.id]);
    expect(cl.totalParts).toBe(2);
    expect(cl.totalAreaM2).toBeCloseTo(0.64, 3);
    expect(cl.csv).toContain('Side Panel');
    const clTbl = cutListToTableEntity(cl, doc, pt(0, -100));
    expect(clTbl.rows).toBe(2);

    // FR-042 Smart Wall Opening + Auto-Heal + Room Area Tag
    const wall: CadEntity = {
      ...makeBaseProps(doc),
      type: 'mline',
      points: [pt(0, 0), pt(4000, 0)],
      width: 200,
      justification: 'zero',
      closed: false,
      caps: true,
    };
    doc.blocks['DOOR'] = { name: 'DOOR', basePoint: pt(0, 0), entities: [makeRectPoly(doc, -450, -50, 900, 100)] };
    const doorIns: CadEntity = {
      ...makeBaseProps(doc),
      type: 'insert',
      blockName: 'DOOR',
      position: pt(1500, 15),
      scaleX: 1,
      scaleY: 1,
      rotation: 0.5,
    };
    doc = { ...doc, entities: [...doc.entities, wall, doorIns] };
    const opened = insertSmartWallOpening(doc, wall.id, doorIns.id, 900);
    expect(opened.aligned).toBe(true);
    const wallAfter = opened.doc.entities.find((e) => e.id === wall.id) as Extract<CadEntity, { type: 'mline' }>;
    expect(wallAfter.openings).toHaveLength(1);
    // Delete door -> wall heals automatically!
    const healed = healSmartWallOpenings({ ...opened.doc, entities: opened.doc.entities.filter((e) => e.id !== doorIns.id) });
    expect(healed.healedCount).toBe(1);

    // Room Area Tag inside a 4000×3000mm room (= 12.00 m²)
    const roomDoc = createBlankDocument('Arch', 'mm');
    roomDoc.entities.push(makeRectPoly(roomDoc, 0, 0, 4000, 3000, true));
    const roomRes = createRoomAreaTag(roomDoc, pt(2000, 1500), 'LIVING');
    expect(roomRes.area).toBeCloseTo(12, 2);
    expect(roomRes.tagEntity?.text).toBe('LIVING');
    expect(roomRes.areaEntity?.text).toContain('12.00 m²');

    // FR-043 Offline Shareable Redline HTML + Import back to TRACE
    const html = exportShareableRedlineHtml(roomRes.doc, 'Floor Plan');
    expect(html).toContain('Desk2D-Redlines');
    expect(html).toContain('<svg');
    const redlineJson = JSON.stringify({
      format: 'Desk2D-Redlines',
      version: 1,
      author: 'Client',
      createdAt: '2026-12-03T12:00:00Z',
      notes: [{ x: 100, y: 200, text: 'Widen door by 100mm' }],
      strokes: [{ points: [pt(0, 0), pt(50, 50)] }],
    });
    const impRed = importRedlinesToTrace(roomRes.doc, redlineJson, 'Client Markup');
    expect(impRed.importedCount).toBe(2);
    expect(impRed.trace?.entities).toHaveLength(2);

    // FR-044 Electrical Smart Wires & Auto-Reroute
    let elecDoc = createBlankDocument();
    const resSym = getAllBuiltInSymbols().find((s) => s.id === 'ELEC-RESISTOR-IEC')!;
    elecDoc.blocks[resSym.block.name] = resSym.block;
    const r1: CadEntity = { ...makeBaseProps(elecDoc), id: createId(), type: 'insert', blockName: resSym.block.name, position: pt(0, 0), scaleX: 1, scaleY: 1, rotation: 0 };
    const r2: CadEntity = { ...makeBaseProps(elecDoc), id: createId(), type: 'insert', blockName: resSym.block.name, position: pt(100, 40), scaleX: 1, scaleY: 1, rotation: 0 };
    elecDoc = { ...elecDoc, entities: [r1, r2] };
    const conn = connectBlockPinsWithWire(elecDoc, { insertId: r1.id, pinId: '2' }, { insertId: r2.id, pinId: '1' }, { signalName: '+24V' });
    expect(conn.wireNet?.wireNumber).toBe('W001');
    // Move r2 -> reroute wire automatically
    const movedDoc: CadDocument = {
      ...conn.doc,
      entities: conn.doc.entities.map((e) => (e.id === r2.id && e.type === 'insert' ? { ...e, position: pt(200, 80) } : e)),
    };
    const rerouted = rerouteConnectedWires(movedDoc, new Set([r2.id]));
    expect(rerouted.reroutedCount).toBe(1);
    const wirePl = rerouted.doc.entities.find((e) => e.id === conn.wireNet!.entityId) as PolylineEntity;
    expect(wirePl.vertices[wirePl.vertices.length - 1].x).toBeCloseTo(180, 4);
    expect(autoNumberWireNets(rerouted.doc, 'NET-', 10, 2).doc.wireNets![0].wireNumber).toBe('NET-10');
    expect(generateElectricalCrossRefReport(rerouted.doc).csv).toContain('+24V');
  });

  it('FR-045 & FR-046: Sandboxed JS Plugin Runner (blocks escapes!) and Practical AI helpers + CLI dispatch', () => {
    const doc = createBlankDocument();

    // FR-045 Valid sandboxed plugin
    const okRun = runSandboxedJsPlugin('cad.addLine(0,0,50,0); cad.addCircle(25,25,10); cad.log("done");', doc);
    expect(okRun.ok).toBe(true);
    expect(okRun.createdIds).toHaveLength(2);
    expect(okRun.logs).toEqual(['done']);

    // FR-045 Security blocks
    expect(runSandboxedJsPlugin('fetch("https://evil.test")', doc).ok).toBe(false);
    expect(runSandboxedJsPlugin('globalThis.x = 1', doc).ok).toBe(false);
    expect(runSandboxedJsPlugin('({}).constructor.constructor("return 1")()', doc).ok).toBe(false);

    // FR-046 Natural selection & batch modify (dry-run & apply)
    let aiDoc = createBlankDocument();
    aiDoc.layers.push({ name: 'HOLES', color: '#38bdf8', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    aiDoc.entities.push(
      { ...makeBaseProps(aiDoc), layer: 'HOLES', type: 'circle', center: pt(10, 10), radius: 3 },
      { ...makeBaseProps(aiDoc), layer: 'HOLES', type: 'circle', center: pt(30, 10), radius: 3 },
      { ...makeBaseProps(aiDoc), layer: 'HOLES', type: 'circle', center: pt(50, 10), radius: 5 },
    );
    const dry = executeNaturalSelectionCommand(aiDoc, 'select all M6 holes on layer HOLES and change radius to 3.3', true);
    expect(dry.matchedIds).toHaveLength(2);
    expect(dry.applied).toBe(false);

    const applied = executeNaturalSelectionCommand(aiDoc, 'select all M6 holes on layer HOLES and change radius to 3.3', false);
    expect(applied.applied).toBe(true);
    const updatedRadii = applied.doc.entities.map((e) => (e.type === 'circle' ? e.radius : 0));
    expect(updatedRadii).toEqual([3.3, 3.3, 5]);

    // Markup Assist -> TRACE proposals
    const mk = buildMarkupAssistTrace(applied.doc, [{ x: 10, y: 10, comment: 'Countersink M6' }]);
    expect(mk.proposals).toHaveLength(1);
    expect(mk.trace.entities).toHaveLength(2);

    // Pre-Export Audit
    const audit = runPreExportDrawingAudit(applied.doc);
    expect(audit.passed).toBe(true);

    // Verify alias non-collision: MS stays MSPACE, MST resolves to MSTRETCH!
    expect(resolveCommandName('MS')).toBe('MSPACE');
    expect(resolveCommandName('MST')).toBe('MSTRETCH');
    for (const alias of ['SO', 'MLN', 'SLT', 'Z0', 'UNFILLET', 'FRAD', 'MST', 'AE', 'PSEL', 'SL', 'SOPEN', 'GDOC', 'GUNDO', 'HPGAPTOL', 'DAS', 'TCOUNT', 'WS', 'SHX', 'USW', 'VPL', 'SVGIN', 'CAL2P', 'F2DGIT', 'KERF', 'NEST', 'DOGBONE', 'GCODE', 'CLIST', 'WOPEN', 'RTAG', 'SHAREHTML', 'WIRE', 'WREP', 'JSRUN', 'PREFLIGHT']) {
      expect(resolveCommandName(alias)).not.toBeNull();
    }

    // Interactive MIDLINE flow via commandRunner
    const st0 = startCommand('MIDLINE', doc, new Set());
    const st1 = handleCommandPoint(st0.nextState!, pt(10, 10), doc, 2);
    const st2 = handleCommandPoint(st1.nextState!, pt(20, 10), doc, 2);
    const finalDoc = st2.docPatch!(doc);
    expect(dist((finalDoc.entities[0] as LineEntity).p1, (finalDoc.entities[0] as LineEntity).p2)).toBeCloseTo(20, 5);

    // Interactive HPGAPTOL flow via commandRunner
    const hp0 = startCommand('HPGAPTOL', doc, new Set());
    const hp1 = handleCommandInput(hp0.nextState!, '1.5', doc, null, 2);
    expect(hp1.docPatch!(doc).settings.hatchGapTolerance).toBe(1.5);
  });

  it('Council Hardening: JS AST sandbox security, CAM math invariants, SVG edge cases, schema validation, CLI wiring & exporter parity', async () => {
    const doc = createBlankDocument('Hardening', 'mm');

    // 1. JS Sandbox escape & DoS defenses (zero new Function / zero eval!)
    expect(runSandboxedJsPlugin('cad["con"+"structor"]["con"+"structor"]("return 1")()', doc).ok).toBe(false);
    expect(runSandboxedJsPlugin('const f = cad.addLine["constructor"]; f("return 1")()', doc).ok).toBe(false);
    expect(runSandboxedJsPlugin('while (true) {}', doc, { maxSteps: 500 }).ok).toBe(false);
    expect(runSandboxedJsPlugin('const o = {}; o["__proto__"]["polluted"] = 1;', doc).ok).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const validLoop = runSandboxedJsPlugin(
      'let total = 0; for (let i = 0; i < 4; i++) { cad.addLine(i * 10, 0, i * 10, 20); total += 1; } cad.log("count=" + total);',
      doc,
    );
    expect(validLoop.ok).toBe(true);
    expect(validLoop.createdIds).toHaveLength(4);
    expect(validLoop.logs).toEqual(['count=4']);

    // 2. Project IO v4 schema validation rejects malformed v4 fields & prototype pollution
    const badPatJson = JSON.stringify({
      format: 'Free2dCad',
      schemaVersion: 4,
      document: { ...doc, customHatchPatterns: 'not-an-array' },
    });
    expect(() => deserializeProject(badPatJson)).toThrow();
    const badProtoPalette = `{"format":"Free2dCad","schemaVersion":4,"document":{"id":"d1","name":"X","version":"4.0.0","layers":[{"name":"0","color":"#fff","linetype":"CONTINUOUS","lineweight":0.25,"visible":true,"frozen":false,"locked":false,"printable":true}],"currentLayer":"0","entities":[],"blocks":{},"paletteFolders":[{"id":"p1","name":"Evil","blocks":{"__proto__":{"name":"__proto__","basePoint":{"x":0,"y":0},"entities":[]}}}]}}`;
    expect(() => deserializeProject(badProtoPalette)).toThrow();

    // 3. CAM Math: Dog-bone circular bulge clearance, rectangular pocket mode, Finger-joint clean 90° corners, Kerf collapse rejection, Nesting oversized part
    const pocket = makeRectPoly(doc, 0, 0, 60, 40, true);
    const dbRect = applyDogBoneFillets(pocket, 6, 'dogbone', 'all');
    expect(dbRect.cornersModified).toBe(4);
    expect(dbRect.entity.vertices.some((v) => Math.abs(v.bulge ?? 0) > 0.1)).toBe(true);

    const fingerTabs = generateFingerJointPanel(100, 60, 4, 5, 0.1, doc, pt(0, 0), { bottom: 'tabs', top: 'slots', left: 'flat', right: 'flat' });
    // Verify zero duplicate consecutive vertices
    for (let i = 0; i < fingerTabs.vertices.length; i++) {
      const a = fingerTabs.vertices[i];
      const b = fingerTabs.vertices[(i + 1) % fingerTabs.vertices.length];
      expect(dist(a, b)).toBeGreaterThan(1e-5);
    }

    const tinyHole = makeRectPoly(doc, 40, 20, 4, 4, true);
    const bigPlate = makeRectPoly(doc, 0, 0, 100, 60, true);
    const kerfCollapse = applyKerfCompensation({ ...doc, entities: [bigPlate, tinyHole] }, [bigPlate.id, tinyHole.id], { kerfWidth: 10 });
    expect(kerfCollapse.outerCompensated).toBe(1);
    expect(kerfCollapse.innerCompensated).toBe(0);
    expect(kerfCollapse.collapsedIds).toContain(tinyHole.id);

    const hugePart = makeRectPoly(doc, 0, 0, 900, 900, true);
    const nestOversize = nestParts2D({ ...doc, entities: [hugePart] }, [hugePart.id], { sheetWidth: 200, sheetHeight: 200, spacing: 5 });
    expect(nestOversize.placedCount).toBe(0);
    expect(nestOversize.unplacedIds).toContain(hugePart.id);

    // G-code physical unit scaling: 10 cm square -> 100 mm in G21 output, with holding tabs on EVERY pass where z < tabZ!
    const cmDoc = createBlankDocument('MetricCm', 'cm');
    const cmSquare = makeRectPoly(cmDoc, 0, 0, 10, 10, true);
    cmDoc.entities.push(cmSquare);
    const gcCm = exportDocumentToGcode(cmDoc, [cmSquare.id], { units: 'mm', cutDepth: 6, stepDown: 2, holdingTabs: 2, tabHeight: 3 });
    expect(gcCm.gcode).toContain('G21');
    expect(gcCm.gcode).toContain('G17 G94');
    expect(gcCm.gcode).toContain('X100 Y100');
    // At cutDepth=6, stepDown=2, tabHeight=3 -> tabZ=-3. Passes at -2 (no lift), -4 (lift to -3), -6 (lift to -3) -> 2 passes * 2 tabs = 4 lifts!
    const tabLifts = gcCm.gcode.match(/Holding tab/g) ?? [];
    expect(tabLifts.length).toBeGreaterThanOrEqual(4);

    // 4. SVG Importer: compact arc flags, physical width="100mm" + viewBox scaling, <defs> skip, XML entity decode
    const trickySvg = `<svg width="100mm" height="50mm" viewBox="0 0 100 50">
      <defs><rect x="0" y="0" width="999" height="999"/></defs>
      <g style="stroke:#00ff00"><path d="M10 25 A10 10 0 0130 25"/><text x="5" y="10">A &amp; B 90&#xB0;</text></g>
    </svg>`;
    const svgRes = importSvgToCadDocument(trickySvg, 'Tricky', { targetUnits: 'mm' });
    expect(svgRes.entityCount).toBe(2); // <defs> rect skipped!
    const svgTextEnt = svgRes.doc.entities.find((e) => e.type === 'text') as Extract<CadEntity, { type: 'text' }>;
    expect(svgTextEnt.text).toBe('A & B 90°');
    expect(svgTextEnt.color).toBe('#00ff00');

    // 5. Entity metadata transforms: translating a smart fillet preserves corner memory so RESTORECORNER works at new coords!
    const fl1 = makeLine(doc, 0, 0, 100, 0);
    const fl2 = makeLine(doc, 100, 0, 100, 100);
    const sf = smartFilletTwoLines(fl1, fl2, 10, pt(20, 0), pt(100, 80), doc)!;
    const movedDoc: CadDocument = {
      ...doc,
      entities: [sf.line1, sf.line2, sf.arc!].map((e) => translateEntity(e, 50, 25)),
    };
    const restMoved = restoreFilletOrChamferCorner(movedDoc, sf.arc!.id);
    expect(restMoved.restored).toBe(true);
    const restL1 = restMoved.doc.entities.find((e) => e.id === fl1.id) as LineEntity;
    expect(restL1.p2.x).toBeCloseTo(150, 4);
    expect(restL1.p2.y).toBeCloseTo(25, 4);

    // 6. Parametric DOF: FIX on a line constrains all 4 DOF -> remainingDof === 0 ('full')
    const dofDoc = createBlankDocument();
    const dofLine = makeLine(dofDoc, 0, 0, 50, 0);
    dofDoc.entities.push(dofLine);
    dofDoc.constraints = [{ id: 'fix1', category: 'geometric', kind: 'fix', entityIds: [dofLine.id] }];
    const dofRes = analyzeParametricDof(dofDoc);
    expect(dofRes.entities[dofLine.id].remainingDof).toBe(0);
    expect(dofRes.entities[dofLine.id].status).toBe('full');

    // 7. Stroke fonts: romans has distinct serif strokes vs simplex, Nordic glyphs & LFF Cxxxx copy work!
    const simpStrokes = layoutStrokeTextSegments('HI', pt(0, 0), 10, 0, 'simplex');
    const romStrokes = layoutStrokeTextSegments('HI', pt(0, 0), 10, 0, 'romans');
    expect(romStrokes.length).toBeGreaterThan(simpStrokes.length);
    expect(layoutStrokeTextSegments('ÆØÅ%', pt(0, 0), 10, 0, 'simplex').length).toBeGreaterThanOrEqual(8);
    const lffCopy = parseLffFont('[0041]\n0,0;3,9;6,0\n[00C5]\nC0041\n2,10;4,10\n');
    expect(lffCopy.glyphs['Å'].strokes).toHaveLength(2);

    // 8. End-to-End CLI wiring: RECTANG Fillet, POLYGON Edge, ROTATE Copy, PEDIT Fit, UNITSWITCH blocks, SLOT Arc
    const r0 = startCommand('RECTANG', doc, new Set());
    const r1 = handleCommandInput(r0.nextState!, 'F', doc, null, 2);
    const r2 = handleCommandInput(r1.nextState!, '5', doc, null, 2);
    const r3 = handleCommandPoint(r2.nextState!, pt(0, 0), doc, 2);
    const r4 = handleCommandPoint(r3.nextState!, pt(40, 20), doc, 2);
    const rectEnt = r4.docPatch!(doc).entities[0] as PolylineEntity;
    expect(rectEnt.vertices.some((v) => Math.abs(v.bulge ?? 0) > 0.1)).toBe(true);

    const p0 = startCommand('POLYGON', doc, new Set());
    const p1 = handleCommandInput(p0.nextState!, '4', doc, null, 2);
    const p2 = handleCommandInput(p1.nextState!, 'E', doc, null, 2);
    const p3 = handleCommandPoint(p2.nextState!, pt(0, 0), doc, 2);
    const p4 = handleCommandPoint(p3.nextState!, pt(20, 0), doc, 2);
    const polyEdge = p4.docPatch!(doc).entities[0] as PolylineEntity;
    expect(polyEdge.vertices).toHaveLength(4);

    // 9. Exporter parity (SVG + PDF emit split MLINE wall openings & stroke font paths)
    const expDoc = createBlankDocument('Parity', 'mm');
    const wallWithOpening: MLineEntity = {
      ...makeBaseProps(expDoc),
      type: 'mline',
      points: [pt(0, 0), pt(200, 0)],
      width: 20,
      justification: 'zero',
      closed: false,
      caps: true,
      openings: [{ id: 'op1', insertId: 'ins1', segmentIndex: 0, offsetAlong: 100, width: 40 }],
    };
    expDoc.textStyles = [{ name: 'ENGRAVE', fontFamily: 'sans', height: 10, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false, strokeFont: 'simplex' }];
    const strokeTxt: CadEntity = { ...makeBaseProps(expDoc), type: 'text', position: pt(0, 40), text: 'A1', height: 10, rotation: 0, align: 'left', styleName: 'ENGRAVE' };
    expDoc.entities.push(wallWithOpening, strokeTxt);
    const svgOut = exportDocumentToSvg(expDoc);
    expect(svgOut).toContain('<line '); // split wall segments + jambs
    expect(svgOut).toContain('<path d="M '); // stroke font vector path
    const pdfBytes = exportDocumentToPdf(expDoc, expDoc.layouts[0]);
    expect(pdfBytes.byteLength).toBeGreaterThan(200);

    // 10. Agent tool wiring (cad_measure_and_check modes: pre_export_audit, nl_batch, markup_assist)
    const mgr = new AgentSessionManager();
    await executeAgentTool(mgr, 'cad_manage_session', { action: 'new', name: 'V4Agent' });
    const auditTool = await executeAgentTool(mgr, 'cad_measure_and_check', { mode: 'pre_export_audit' });
    expect(auditTool.ok).toBe(true);
    const markupTool = await executeAgentTool(mgr, 'cad_measure_and_check', {
      mode: 'markup_assist',
      notes: [{ position: { x: 10, y: 20 }, text: 'Check weld tolerance' }],
    });
    expect(markupTool.ok).toBe(true);
    expect(markupTool.mutated).toBe(true);
  });

  it('Council R2 Invariants: finger-joint monotonicity, dog-bone edge budget, G-code step cap, UNITSWITCH blocks/exprs, custom PAT bounds, DOF/rollback, SVG PAR+Z->L, PDF TrueColor/CTB, section fills, ticks/wrap, worker/niche/LFF', async () => {
    const doc = createBlankDocument('R2Invariants', 'mm');

    // Helper: segment self-intersection test
    const segsCross = (a1: { x: number; y: number }, a2: { x: number; y: number }, b1: { x: number; y: number }, b2: { x: number; y: number }) => {
      const o = (p: { x: number; y: number }, q: { x: number; y: number }, r: { x: number; y: number }) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
      const onS = (p: { x: number; y: number }, q: { x: number; y: number }, r: { x: number; y: number }) =>
        q.x <= Math.max(p.x, r.x) + 1e-7 && q.x >= Math.min(p.x, r.x) - 1e-7 && q.y <= Math.max(p.y, r.y) + 1e-7 && q.y >= Math.min(p.y, r.y) - 1e-7;
      const o1 = o(a1, a2, b1), o2 = o(a1, a2, b2), o3 = o(b1, b2, a1), o4 = o(b1, b2, a2);
      if (((o1 > 1e-7 && o2 < -1e-7) || (o1 < -1e-7 && o2 > 1e-7)) && ((o3 > 1e-7 && o4 < -1e-7) || (o3 < -1e-7 && o4 > 1e-7))) return true;
      if (Math.abs(o1) <= 1e-7 && onS(a1, b1, a2)) return true;
      if (Math.abs(o2) <= 1e-7 && onS(a1, b2, a2)) return true;
      if (Math.abs(o3) <= 1e-7 && onS(b1, a1, b2)) return true;
      if (Math.abs(o4) <= 1e-7 && onS(b1, a2, b2)) return true;
      return false;
    };
    const isSimpleRing = (rawRing: readonly { x: number; y: number }[]) => {
      const ring: Array<{ x: number; y: number }> = [];
      for (const p of rawRing) {
        if (ring.length === 0 || dist(ring[ring.length - 1], p) > 1e-6) ring.push(p);
      }
      while (ring.length > 2 && dist(ring[0], ring[ring.length - 1]) <= 1e-6) ring.pop();
      for (let i = 0; i < ring.length; i++) {
        for (let j = i + 2; j < ring.length; j++) {
          if (i === 0 && j === ring.length - 1) continue;
          if (segsCross(ring[i], ring[(i + 1) % ring.length], ring[j], ring[(j + 1) % ring.length])) return false;
        }
      }
      return true;
    };

    // 1. Finger-joint positive-kerf panel: strictly monotonic along bottom edge & zero self-intersections!
    const fj = generateFingerJointPanel(100, 60, 4, 5, 0.2, doc, pt(0, 0), { bottom: 'tabs', right: 'flat', top: 'slots', left: 'flat' });
    expect(isSimpleRing(fj.vertices)).toBe(true);
    const bottomPts = fj.vertices.filter((v) => v.y <= 0.01 && v.x >= -1e-6 && v.x <= 100.01);
    for (let i = 1; i < bottomPts.length; i++) {
      expect(bottomPts[i].x).toBeGreaterThanOrEqual(bottomPts[i - 1].x - 1e-6);
    }

    // 2. Dog-bone & T-bone edge budget: narrow 2x2 pocket with Ø2 tool does NOT self-intersect, and large 60x40 T-bone works!
    const narrowPocket = makeRectPoly(doc, 0, 0, 2, 2, true);
    const dbNarrow = applyDogBoneFillets(narrowPocket, 2, 'dogbone', 'all');
    expect(isSimpleRing(samplePolyline(dbNarrow.entity.vertices, true))).toBe(true);
    const bigPocket = makeRectPoly(doc, 0, 0, 60, 40, true);
    const tb = applyDogBoneFillets(bigPocket, 6, 'tbone', 'all');
    expect(tb.cornersModified).toBe(4);
    expect(isSimpleRing(samplePolyline(tb.entity.vertices, true))).toBe(true);
    const dbWide = applyDogBoneFillets(bigPocket, 6, 'dogbone', 'all');
    // Sampled dog-bone outline should pass near original corner (0,0) and stay non-self-intersecting
    const sampledDb = samplePolyline(dbWide.entity.vertices, true);
    expect(isSimpleRing(sampledDb)).toBe(true);
    expect(Math.min(...sampledDb.map((p) => dist(p, pt(0, 0))))).toBeLessThan(0.5);

    // 3. Tab-and-slot on short panel never overlaps adjacent slots!
    const tsShort = generateTabAndSlotPair(10, 3, 15, 5, 0.2, doc, pt(0, 0));
    for (let i = 1; i < tsShort.slots.length; i++) {
      const prevMaxX = Math.max(...tsShort.slots[i - 1].vertices.map((v) => v.x));
      const curMinX = Math.min(...tsShort.slots[i].vertices.map((v) => v.x));
      expect(curMinX).toBeGreaterThan(prevMaxX + 1e-3);
    }

    // 4. G-code: rejects >200 pass jobs cleanly (no hidden 2mm plunge), honors G20 inch safeZ/tabWidth, skips DEFPOINTS even without layer record, and crossing contour is NOT classified as inner hole!
    const gcDoc = createBlankDocument('GcodeSafety', 'mm');
    const plate = makeRectPoly(gcDoc, 0, 0, 100, 60, true);
    const crossingTri: PolylineEntity = {
      ...makeBaseProps(gcDoc),
      type: 'polyline',
      closed: true,
      vertices: [pt(20, 20), pt(80, 20), pt(50, 90)], // crosses top edge y=60!
    };
    const defptLine: LineEntity = { ...makeBaseProps(gcDoc), layer: 'DEFPOINTS', type: 'line', p1: pt(0, 0), p2: pt(10, 0) };
    gcDoc.entities.push(plate, crossingTri, defptLine);
    const gcOverCap = exportDocumentToGcode(gcDoc, [plate.id], { cutDepth: 12, stepDown: 0.05 });
    expect(gcOverCap.error).toBeTruthy();
    expect(gcOverCap.gcode).toBe('');

    const gcImperial = exportDocumentToGcode(gcDoc, [plate.id, defptLine.id], { units: 'in', cutDepth: 0.5, stepDown: 0.25 });
    expect(gcImperial.error).toBeUndefined();
    expect(gcImperial.gcode).toContain('G20');
    expect(gcImperial.gcode).toContain('G0 Z0.25'); // NOT clamped to 0.5!
    expect(gcImperial.pathCount).toBe(1); // DEFPOINTS excluded even without layer entry!

    const kerfCrossing = applyKerfCompensation(gcDoc, [plate.id, crossingTri.id], { kerfWidth: 2 });
    expect(kerfCrossing.outerCompensated).toBe(2); // crossing triangle NOT misclassified as inner hole!
    expect(kerfCrossing.innerCompensated).toBe(0);

    // 5. Nesting: exact-fit float precision packs onto 1 sheet + pairwise polygon clearance >= spacing & inside sheet bounds
    const nestDoc = createBlankDocument('NestExact', 'mm');
    const pA = makeRectPoly(nestDoc, 0, 0, 45.3333, 40, true);
    const pB = makeRectPoly(nestDoc, 0, 0, 45.3333, 40, true);
    nestDoc.entities.push(pA, pB);
    const nr = nestParts2D(nestDoc, [pA.id, pB.id], { sheetWidth: 100, sheetHeight: 60, spacing: 3.1111 });
    expect(nr.sheetsUsed).toBe(1);
    expect(nr.placedCount).toBe(2);
    const placedPolys = nr.addedEntities.filter((e): e is PolylineEntity => e.type === 'polyline' && e.layer !== 'DEFPOINTS');
    expect(placedPolys).toHaveLength(2);
    for (const pl of placedPolys) {
      for (const v of pl.vertices) {
        expect(v.x).toBeGreaterThanOrEqual(-1e-6);
        expect(v.x).toBeLessThanOrEqual(100 + 1e-6);
        expect(v.y).toBeGreaterThanOrEqual(-1e-6);
        expect(v.y).toBeLessThanOrEqual(60 + 1e-6);
      }
    }
    let minGap = Infinity;
    for (const va of placedPolys[0].vertices) {
      const vb = placedPolys[1].vertices;
      for (let k = 0; k < vb.length; k++) {
        minGap = Math.min(minGap, distPointToSegment(va, vb[k], vb[(k + 1) % vb.length]));
      }
    }
    expect(minGap).toBeGreaterThanOrEqual(3.1111 - 1e-3);

    // 6. UNITSWITCH world-space invariance: 254mm line in 1x block -> 10 in (NOT 0.3937 in!), expression constraint stays 3.937 in after solve!
    const uDoc = createBlankDocument('UnitInv', 'mm');
    uDoc.blocks.BAR = {
      name: 'BAR',
      basePoint: pt(0, 0),
      entities: [{ ...makeBaseProps(uDoc), type: 'line', p1: pt(0, 0), p2: pt(254, 0) }],
    };
    const barIns: CadEntity = {
      ...makeBaseProps(uDoc),
      type: 'insert',
      blockName: 'BAR',
      position: pt(25.4, 0),
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    const exprLine: LineEntity = { ...makeBaseProps(uDoc), type: 'line', p1: pt(0, 50.8), p2: pt(100, 50.8) };
    uDoc.entities.push(barIns, exprLine);
    uDoc.constraints = [{ id: 'c_expr', category: 'dimensional', kind: 'distance', entityIds: [exprLine.id], targetValue: 100, expression: '100' }];
    const converted = switchDocumentUnits(uDoc, 'in', true).doc;
    const resolvedBar = resolveDynamicInsertEntities(converted.entities[0] as any, converted)[0] as LineEntity;
    expect(dist(resolvedBar.p1, resolvedBar.p2)).toBeCloseTo(10, 4);
    expect(resolvedBar.p1.x).toBeCloseTo(1, 4);
    const afterSolve = solveConstraintsSafe(converted);
    expect(afterSolve.converged).toBe(true);
    const solvedExprLine = afterSolve.doc.entities.find((e) => e.id === exprLine.id) as LineEntity;
    expect(dist(solvedExprLine.p1, solvedExprLine.p2)).toBeCloseTo(100 / 25.4, 3);

    // 7. Custom .PAT extreme offset terminates immediately (no infinite float loop!)
    const extremePat = {
      name: 'EXTREME',
      description: 'extreme offset test',
      lines: [{ angleDeg: 0, originX: 1e18, originY: 1e18, deltaX: 0, deltaY: 1, dashes: [1, -1] }],
    };
    expect(generateCustomPatSegments([[pt(0, 0), pt(10, 0), pt(10, 10), pt(0, 10)]], extremePat, 1, 0, 500)).toHaveLength(0);

    // 8. JS Plugin sandbox bounds: rejects string bomb, array bomb, log flood, and applies delta cleanly
    expect(runSandboxedJsPlugin('var s="x"; for(var i=0;i<25;i++){s=s+s;}', doc).ok).toBe(false);
    expect(runSandboxedJsPlugin('var a=[]; for(var i=0;i<5000;i++){a.push(i);}', doc).ok).toBe(false);
    expect(runSandboxedJsPlugin('for(var i=0;i<250;i++){cad.log("spam");}', doc).ok).toBe(false);
    const okPlug = runSandboxedJsPlugin('cad.addLine(0,0,10,10);', doc);
    expect(okPlug.ok).toBe(true);
    const mergedLive = applyJsPluginDelta({ ...doc, entities: [plate] }, okPlug);
    expect(mergedLive.entities.some((e) => e.id === plate.id)).toBe(true);
    expect(mergedLive.entities.some((e) => e.id === okPlug.createdIds[0])).toBe(true);

    // 9. ProjectIO v4 strict validator rejects malformed palette block, connectionPins: [null], and schemaVersion > 4
    expect(() =>
      deserializeProject(JSON.stringify({ schemaVersion: 99, document: createBlankDocument('BadVer') })),
    ).toThrow();
    const badPinDoc = createBlankDocument('BadPin');
    (badPinDoc.blocks as any).B = { name: 'B', basePoint: pt(0, 0), entities: [], connectionPins: [null] };
    expect(() => deserializeProject(JSON.stringify({ schemaVersion: 4, document: badPinDoc }))).toThrow();
    const badPalDoc = createBlankDocument('BadPal');
    (badPalDoc as any).paletteFolders = [{ id: 'f1', name: 'F', blocks: { X: { entities: [] } } }];
    expect(() => deserializeProject(JSON.stringify({ schemaVersion: 4, document: badPalDoc }))).toThrow();

    // 10. Safe solver rollback on conflicting distances + DOF accuracy on FIX + parallel
    const dofDoc = createBlankDocument('DofR2', 'mm');
    const l1: LineEntity = { ...makeBaseProps(dofDoc), type: 'line', p1: pt(0, 0), p2: pt(10, 0) };
    const l2: LineEntity = { ...makeBaseProps(dofDoc), type: 'line', p1: pt(0, 10), p2: pt(10, 10) };
    dofDoc.entities.push(l1, l2);
    dofDoc.constraints = [
      { id: 'fx', category: 'geometric', kind: 'fix', entityIds: [l1.id] },
      { id: 'par', category: 'geometric', kind: 'parallel', entityIds: [l1.id, l2.id] },
    ];
    const dofRes = analyzeParametricDof(dofDoc);
    expect(dofRes.entities[l1.id].status).toBe('full');
    expect(dofRes.entities[l1.id].remainingDof).toBe(0);
    expect(dofRes.entities[l2.id].remainingDof).toBe(3); // full 1 DOF cost on free line, NOT 3.5!

    const conflictDoc = createBlankDocument('Conflict', 'mm');
    const cl: LineEntity = { ...makeBaseProps(conflictDoc), type: 'line', p1: pt(0, 0), p2: pt(15, 0) };
    conflictDoc.entities.push(cl);
    conflictDoc.constraints = [
      { id: 'd10', category: 'dimensional', kind: 'distance', entityIds: [cl.id], targetValue: 10 },
      { id: 'd20', category: 'dimensional', kind: 'distance', entityIds: [cl.id], targetValue: 20 },
    ];
    const safeRes = solveConstraintsSafe(conflictDoc);
    expect(safeRes.rolledBack).toBe(true);
    expect((safeRes.doc.entities[0] as LineEntity).p2.x).toBe(15); // unchanged!

    // 11. SVG preserveAspectRatio (xMidYMid meet preserves circle!) + Z followed by L segment preserved!
    const svgPar = `<svg width="200mm" height="100mm" viewBox="0 0 100 100"><circle cx="50" cy="50" r="10"/><path d="M 0 0 L 10 0 L 10 10 Z L 20 20"/></svg>`;
    const svgRes = importSvgToCadDocument(svgPar, 'ParTest', { targetUnits: 'mm' });
    const importedCircle = svgRes.doc.entities.find((e) => e.type === 'circle');
    expect(importedCircle).toBeTruthy();
    if (importedCircle && importedCircle.type === 'circle') {
      expect(importedCircle.radius).toBeCloseTo(10, 2); // NOT squashed into 20x10 ellipse!
    }
    const openAfterZ = svgRes.doc.entities.filter((e) => e.type === 'line');
    expect(openAfterZ.length).toBeGreaterThanOrEqual(1);

    // 12. GEOMDOCTOR respects locked layers & removes duplicate closed polylines
    const gdDoc = createBlankDocument('GdLock', 'mm');
    gdDoc.layers.push({ name: 'LOCKED', color: '#fff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: true, printable: true });
    const lk1: LineEntity = { ...makeBaseProps(gdDoc), layer: 'LOCKED', type: 'line', p1: pt(0, 0), p2: pt(10, 0) };
    const lk2: LineEntity = { ...makeBaseProps(gdDoc), layer: 'LOCKED', type: 'line', p1: pt(10.02, 0), p2: pt(20, 0) };
    const dupA = makeRectPoly(gdDoc, 50, 0, 20, 20, true);
    const dupB = makeRectPoly(gdDoc, 50, 0, 20, 20, true);
    gdDoc.entities.push(lk1, lk2, dupA, dupB);
    const gdRep = runGeometryDoctor(gdDoc, { gapTolerance: 0.05 });
    expect((gdRep.doc.entities.find((e) => e.id === lk1.id) as LineEntity).p2.x).toBe(10); // locked line NOT moved!
    expect(gdRep.doc.entities.filter((e) => e.type === 'polyline')).toHaveLength(1); // duplicate closed polyline removed!

    // 13. PDF decoded colors (white->black, TrueColor ACI 255->near-white 0.996, CTB rule on #e6edf3 applies!) + SectionStyle fill + Dim tickExtend & wrapDimLabel across SVG/PDF!
    const pdfDoc = createBlankDocument('PdfColor', 'mm');
    pdfDoc.ctbTable = [{ sourceColor: '#e6edf3', outputColor: '#dc2626', lineweightMm: 0.5, screening: 100 }];
    pdfDoc.sectionStyles = [{ id: 'sec1', name: 'Cut', strokeColor: '#000000', lineweight: 0.5, fillColor: '#94a3b8', fillOpacity: 0.5 }];
    pdfDoc.dimStyle = { ...pdfDoc.dimStyle, tickStyle: 'archtick', tickExtend: 3, multilineWrapWidth: 20 };
    const whiteLine: LineEntity = { ...makeBaseProps(pdfDoc), color: '#ffffff', type: 'line', p1: pt(0, 0), p2: pt(20, 0) };
    const tcWhiteLine: LineEntity = { ...makeBaseProps(pdfDoc), color: '#ffffff', colorTrueColor: true, colorAci: 255, type: 'line', p1: pt(0, 10), p2: pt(20, 10) };
    const ctbLine: LineEntity = { ...makeBaseProps(pdfDoc), color: '#e6edf3', type: 'line', p1: pt(0, 20), p2: pt(20, 20) };
    const secRect: PolylineEntity = { ...makeRectPoly(pdfDoc, 30, 0, 20, 20, true), sectionStyleId: 'sec1' };
    const wrappedDim: CadEntity = {
      ...makeBaseProps(pdfDoc),
      type: 'dimension',
      dimType: 'linear',
      p1: pt(0, 40),
      p2: pt(50, 40),
      textPos: pt(25, 50),
      textOverride: 'VERY LONG DIMENSION NOTE TEXT',
    };
    pdfDoc.entities.push(whiteLine, tcWhiteLine, ctbLine, secRect, wrappedDim);
    const pdfText = new TextDecoder('latin1').decode(exportDocumentToPdf(pdfDoc, pdfDoc.layouts[0]));
    expect(pdfText).toContain('0.996 0.996 0.996 RG'); // TrueColor white preserved!
    expect(pdfText).toContain('0.863 0.149 0.149 RG'); // CTB #e6edf3 -> #dc2626 applied!
    expect(pdfText).toContain('0 0 0 RG'); // Standard white -> pure black!
    const svgSec = exportDocumentToSvg(pdfDoc);
    expect(svgSec).toContain('fill="#94a3b8"');
    expect(svgSec).toContain('<tspan ');
    const dimTicks = computeDimensionTicks(wrappedDim as any, computeDimensionGeometry(wrappedDim as any, pdfDoc), pdfDoc);
    expect(dimTicks.every((t) => t.kind === 'archtick' && Boolean(t.ext))).toBe(true);
    expect(wrapDimLabel('VERY LONG DIMENSION NOTE TEXT', 20, 3.5).length).toBeGreaterThan(1);

    // 14. Worker pool async helpers + Electrical rotated/stretched pin direction + .LFF A<bulge> + ELEC-PLC-MODULE 8 pins + Custom category
    const gdAsync = await runGeometryDoctorAsync(doc);
    expect(gdAsync.result.doc).toBeDefined();
    const cmpAsync = await runCompareDrawingsAsync(doc, doc);
    expect(cmpAsync.result.onlyInB).toHaveLength(0);
    const customTask = await dispatchWorkerOrFallback({ kind: 'geomDoctor', doc }, () => runGeometryDoctor(doc));
    expect(customTask.result.doc).toBeDefined();
    terminateCadWorkerPool();

    const elecDoc = createBlankDocument('ElecRot', 'mm');
    const plc = getAllBuiltInSymbols().find((s) => s.id === 'ELEC-PLC-MODULE')!;
    expect(plc.block.connectionPins).toHaveLength(8);
    elecDoc.blocks[plc.id] = plc.block;
    const plcIns: CadEntity = {
      ...makeBaseProps(elecDoc),
      type: 'insert',
      blockName: plc.id,
      position: pt(0, 0),
      scaleX: 1,
      scaleY: 1,
      rotation: Math.PI / 2, // 90 deg CCW: 'left' -> 'down', 'right' -> 'up'!
    };
    elecDoc.entities.push(plcIns);
    const pIn = resolveBlockPinWorldPosition(elecDoc, { insertId: plcIns.id, pinId: 'I0' }, true);
    const pOut = resolveBlockPinWorldPosition(elecDoc, { insertId: plcIns.id, pinId: 'Q0' }, true);
    expect(pIn?.direction).toBe('down');
    expect(pOut?.direction).toBe('up');
    expect(resolveBlockPinWorldPosition(elecDoc, { insertId: plcIns.id, pinId: 'NONEXISTENT' }, true)).toBeNull();

    const lffBulge = parseLffFont('[0041]\n0,0;10,0,A1.0', 'ArcTest');
    expect(lffBulge.glyphs['A'].strokes[0].length).toBeGreaterThan(4); // bulge arc sampled into curve!

    const customFolderDoc = createBlankDocument('Cust', 'mm');
    customFolderDoc.paletteFolders = [{ id: 'cf1', name: 'CustomLib', blocks: { MY_PART: { name: 'MY_PART', basePoint: pt(0, 0), entities: [] } } }];
    expect(searchSymbolLibrary('', 'Custom', customFolderDoc.paletteFolders).some((s) => s.block.name === 'MY_PART')).toBe(true);

    // 15. DWGOUTMODERN labels companion DXF accurately as AC1015
    const dwgRes = await exportDocumentToDwgModern(doc, { version: 'AC1032', includeCompanionDxf: true });
    expect(dwgRes.companionDxfVersion).toBe('AC1015');
    expect(dwgRes.companionDxf).toContain('AC1015');
  });

  it('Council R3 Blockers & Invariants: full .f2d v4 round-trip, G-code 0.001 precision step cap, concave holes & neighbor lead-ins, infeasible tab-slot, KERFCOMP IDs, UNITSWITCH (W+10), PAT contract, DOF dedupe, GEOMDOCTOR arc-junction & cyclic dups, visibility-stretched pins, SVG truncation, PDF ExtGState alpha, WorkerAbortError, stale delta conflict, EXPLODE tickExtend', async () => {
    // 1. FULL POSITIVE .f2d ROUND-TRIP (all built-in deduplicated symbols with connectionPins, smart FILLET/CHAMFER, straight & arc SLOT, SectionStyle, CustomPat, WireNet, paletteFolders, layerOverrides, 25 paperEntities & 25 trace entities!)
    const rich = createBlankDocument('FullV4RoundTrip', 'mm');
    const builtInSymbols = getAllBuiltInSymbols();
    for (const sym of builtInSymbols) {
      rich.blocks[sym.id] = sym.block;
    }
    const fl1: LineEntity = { ...makeBaseProps(rich), type: 'line', p1: pt(0, 0), p2: pt(50, 0) };
    const fl2: LineEntity = { ...makeBaseProps(rich), type: 'line', p1: pt(50, 0), p2: pt(50, 50) };
    const smartFil = smartFilletTwoLines(fl1, fl2, 5, pt(25, 0), pt(50, 25), rich)!;
    const cl1: LineEntity = { ...makeBaseProps(rich), type: 'line', p1: pt(100, 0), p2: pt(150, 0) };
    const cl2: LineEntity = { ...makeBaseProps(rich), type: 'line', p1: pt(150, 0), p2: pt(150, 50) };
    const smartCh = smartChamferTwoLines(cl1, cl2, 4, 4, pt(125, 0), pt(150, 25), rich)!;
    const straightSlot = createSlotEntity({ kind: 'straight', center1: pt(0, 80), center2: pt(40, 80), width: 10 }, rich)!;
    const arcSlot = createSlotEntity({ kind: 'arc', arcCenter: pt(100, 80), midRadius: 20, startAngle: 0, endAngle: Math.PI / 2, width: 6 }, rich)!;
    rich.entities.push(smartFil.line1, smartFil.line2, ...(smartFil.arc ? [smartFil.arc] : []), smartCh.line1, smartCh.line2, ...(smartCh.chamferLine ? [smartCh.chamferLine] : []), straightSlot, arcSlot);
    rich.sectionStyles = [{ id: 's1', name: 'Steel', strokeColor: '#ffffff', lineweight: 0.35, fillColor: '#64748b', fillOpacity: 0.4 }];
    rich.customHatchPatterns = parsePatFile('*DIAG, 45deg\n45, 0,0, 0,10');
    rich.paletteFolders = [{ id: 'pf1', name: 'Elec', blocks: { PLC: rich.blocks['ELEC-PLC-MODULE'] } }];
    rich.wireNets = [{ id: 'wn1', wireNumber: 'W001', entityId: fl1.id, from: { insertId: 'i1', pinId: 'I0' }, to: { insertId: 'i2', pinId: 'Q0' } }];
    const twentyFiveLines: CadEntity[] = Array.from({ length: 25 }, (_, i) => ({
      ...makeBaseProps(rich),
      type: 'line' as const,
      p1: pt(i * 2, 0),
      p2: pt(i * 2 + 1, 1),
    }));
    rich.layouts[0].paperEntities = twentyFiveLines;
    rich.traces = [{ id: 'tr1', name: 'Redline', author: 'QA', createdAt: new Date().toISOString(), visible: true, entities: twentyFiveLines }];
    const rt1 = deserializeProject(serializeProject(rich));
    expect(rt1.entities.length).toBe(rich.entities.length);
    expect(Object.keys(rt1.blocks).length).toBe(builtInSymbols.length);
    expect(Object.keys(rt1.blocks).length).toBeGreaterThanOrEqual(55);
    expect(rt1.layouts[0].paperEntities).toHaveLength(25);
    expect(rt1.traces?.[0].entities).toHaveLength(25);
    const rt2 = deserializeProject(serializeProjectCanonical(rich));
    expect(rt2.entities.length).toBe(rich.entities.length);

    // 2. G-code 0.001 precision step-down invariant (0.101mm @ 0.0505mm -> every emitted Z step <= 0.0505!) + zero-path error
    const gDoc = createBlankDocument('GStep', 'mm');
    const sq = makeRectPoly(gDoc, 0, 0, 20, 20, true);
    gDoc.entities.push(sq);
    const gcPrec = exportDocumentToGcode(gDoc, [sq.id], { cutDepth: 0.101, stepDown: 0.0505 });
    expect(gcPrec.error).toBeUndefined();
    const zVals = [...gcPrec.gcode.matchAll(/G1 Z(-[\d.]+)/g)].map((m) => Math.abs(Number(m[1])));
    let prevZ = 0;
    for (const z of zVals) {
      expect(z - prevZ).toBeLessThanOrEqual(0.0505 + 1e-9);
      prevZ = z;
    }
    expect(prevZ).toBeCloseTo(0.101, 4);
    expect(exportDocumentToGcode(gDoc, [sq.id], { cutDepth: 1, stepDown: 0.0004 }).error).toBeTruthy();
    expect(exportDocumentToGcode(gDoc, ['nonexistent'], { cutDepth: 2, stepDown: 1 }).error).toBeTruthy();

    // 3. Concave U-shaped hole inside outer plate + lead-in never crosses neighboring contour!
    const holeDoc = createBlankDocument('ConcaveHole', 'mm');
    const outerPlate = makeRectPoly(holeDoc, 0, 0, 100, 100, true);
    const uShape: PolylineEntity = {
      ...makeBaseProps(holeDoc),
      type: 'polyline',
      closed: true,
      // U-shape whose vertex centroid falls in the open mouth (50, 55), STILL strictly inside outerPlate!
      vertices: [pt(20, 20), pt(80, 20), pt(80, 80), pt(65, 80), pt(65, 35), pt(35, 35), pt(35, 80), pt(20, 80)],
    };
    holeDoc.entities.push(outerPlate, uShape);
    const kConcave = applyKerfCompensation(holeDoc, [outerPlate.id, uShape.id], { kerfWidth: 2 });
    expect(kConcave.outerCompensated).toBe(1);
    expect(kConcave.innerCompensated).toBe(1);

    const nbrDoc = createBlankDocument('NeighborLead', 'mm');
    const p1 = makeRectPoly(nbrDoc, 0, 0, 20, 20, true);
    const p2 = makeRectPoly(nbrDoc, 0, -22, 20, 20, true); // 2mm gap below p1's start edge (0,0)->(20,0)
    nbrDoc.entities.push(p1, p2);
    const gcNbr = exportDocumentToGcode(nbrDoc, [p1.id, p2.id], { cutDepth: 2, stepDown: 2, leadInLength: 10 });
    expect(gcNbr.error).toBeUndefined();
    // p1's lead-in starts at (0,0) going outward in -Y; since p2 is at y=[-22,-2], lead-in MUST stay strictly above y=-2!
    const leadMove = gcNbr.gcode.match(/G0 X0 Y(-?[\d.]+)/);
    if (leadMove) expect(Number(leadMove[1])).toBeGreaterThan(-2);

    // 4. Infeasible Tab-and-Slot returns feasible: false, slots: []
    const badTs = generateTabAndSlotPair(10, 3, 5, 2, 20, gDoc, pt(0, 0));
    expect(badTs.feasible).toBe(false);
    expect(badTs.slots).toHaveLength(0);
    expect(badTs.error).toBeTruthy();

    // 5. KERFCOMP CLI single-computation IDs match committed drawing & export G-code cleanly!
    const kc0 = startCommand('KERFCOMP', gDoc, new Set([sq.id]));
    const kc1 = handleCommandInput(kc0.nextState!, '0.2', gDoc, null, 2);
    const committedKc = kc1.docPatch!(gDoc);
    const selKc = [...(kc1.selection ?? [])];
    expect(selKc.length).toBeGreaterThan(0);
    for (const sid of selKc) expect(committedKc.entities.some((e) => e.id === sid)).toBe(true);
    const gcFromSel = exportDocumentToGcode(committedKc, selKc, { cutDepth: 2, stepDown: 2 });
    expect(gcFromSel.pathCount).toBe(selKc.length);

    // 6. UNITSWITCH nested expression `(W + 10)` preserves 110mm = 4.3307 in after solve!
    const ueDoc = createBlankDocument('UnitNested', 'mm');
    const ueLine: LineEntity = { ...makeBaseProps(ueDoc), type: 'line', p1: pt(0, 0), p2: pt(110, 0) };
    ueDoc.entities.push(ueLine);
    ueDoc.parameters = [{ name: 'W', expression: '100', value: 100 }];
    ueDoc.constraints = [{ id: 'c_nest', category: 'dimensional', kind: 'distance', entityIds: [ueLine.id], targetValue: 110, expression: '(W + 10)' }];
    const ueConv = switchDocumentUnits(ueDoc, 'in', true).doc;
    const ueSolved = solveConstraintsSafe(ueConv);
    expect(ueSolved.converged).toBe(true);
    expect(dist((ueSolved.doc.entities[0] as LineEntity).p1, (ueSolved.doc.entities[0] as LineEntity).p2)).toBeCloseTo(110 / 25.4, 3);

    // 7. .PAT shared contract rejects deltaY = 0 at import time
    expect(parsePatFile('*BAD, zero dy\n0, 0,0, 0,0')).toHaveLength(0);

    // 8. DOF deduplicates 4 identical `horizontal` constraints on 1 free line
    const dupDofDoc = createBlankDocument('DupDof', 'mm');
    const dl: LineEntity = { ...makeBaseProps(dupDofDoc), type: 'line', p1: pt(0, 0), p2: pt(10, 0) };
    dupDofDoc.entities.push(dl);
    dupDofDoc.constraints = [
      { id: 'h1', category: 'geometric', kind: 'horizontal', entityIds: [dl.id] },
      { id: 'h2', category: 'geometric', kind: 'horizontal', entityIds: [dl.id] },
      { id: 'h3', category: 'geometric', kind: 'horizontal', entityIds: [dl.id] },
      { id: 'h4', category: 'geometric', kind: 'horizontal', entityIds: [dl.id] },
    ];
    const dupDof = analyzeParametricDof(dupDofDoc);
    expect(dupDof.entities[dl.id].remainingDof).toBe(3);
    expect(dupDof.entities[dl.id].status).toBe('under');
    expect(dupDof.redundantConstraintIds).toHaveLength(3);

    // 9. GEOMDOCTOR: preserves line endpoint resting on interior of an arc + detects cyclic/reversed duplicate closed polylines!
    const arcJDoc = createBlankDocument('ArcJunc', 'mm');
    const arcE: CadEntity = { ...makeBaseProps(arcJDoc), type: 'arc', center: pt(0, 0), radius: 10, startAngle: 0, endAngle: Math.PI };
    const lineOnArc: LineEntity = { ...makeBaseProps(arcJDoc), type: 'line', p1: pt(0, 10), p2: pt(0, 20) }; // touches arc midpoint (0,10)!
    const nearDangling: LineEntity = { ...makeBaseProps(arcJDoc), type: 'line', p1: pt(0.03, 10), p2: pt(5, 10) };
    const cyc1: PolylineEntity = { ...makeBaseProps(arcJDoc), type: 'polyline', closed: true, vertices: [pt(40, 0), pt(60, 0), pt(60, 20), pt(40, 20)] };
    const cyc2: PolylineEntity = { ...makeBaseProps(arcJDoc), type: 'polyline', closed: true, vertices: [pt(60, 20), pt(60, 0), pt(40, 0), pt(40, 20)] }; // shifted + reversed!
    arcJDoc.entities.push(arcE, lineOnArc, nearDangling, cyc1, cyc2);
    const gdArc = runGeometryDoctor(arcJDoc, { gapTolerance: 0.05 });
    const afterLine = gdArc.doc.entities.find((e) => e.id === lineOnArc.id) as LineEntity;
    expect(afterLine.p1.x).toBe(0);
    expect(afterLine.p1.y).toBe(10); // NOT pulled off the arc!
    expect(gdArc.doc.entities.filter((e) => e.type === 'polyline')).toHaveLength(1); // cyclic reversed duplicate removed!

    // 10. Visibility-filtered dynamic stretch keeps electrical pin aligned with visible block geometry!
    const visDoc = createBlankDocument('VisPin', 'mm');
    visDoc.blocks.VISBLK = {
      name: 'VISBLK',
      basePoint: pt(0, 0),
      entities: [
        { ...makeBaseProps(visDoc), type: 'line', p1: pt(0, 0), p2: pt(10, 0) }, // idx 0: visible in Compact
        { ...makeBaseProps(visDoc), type: 'line', p1: pt(0, 0), p2: pt(100, 0) }, // idx 1: hidden in Compact!
      ],
      dynamicParams: [{ id: 'vis', name: 'Vis', kind: 'visibility', position: pt(0, 0), states: { Compact: [0], Wide: [0, 1] } }],
      connectionPins: [{ id: 'P1', name: 'P1', position: pt(10, 0), direction: 'right' }],
    };
    const visIns: CadEntity = {
      ...makeBaseProps(visDoc),
      type: 'insert',
      blockName: 'VISBLK',
      position: pt(0, 0),
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      dynamicValues: { visibilityState: 'Compact', stretchX: 5 },
    };
    visDoc.entities.push(visIns);
    const resolvedVis = resolveDynamicInsertEntities(visIns as any, visDoc)[0] as LineEntity;
    const resolvedPin = resolveBlockPinWorldPosition(visDoc, { insertId: visIns.id, pinId: 'P1' }, true)!;
    expect(resolvedVis.p2.x).toBeCloseTo(15, 4);
    expect(resolvedPin.point.x).toBeCloseTo(15, 4);

    // 11. SVG path truncation warning propagated
    const hugePath = `<svg width="100mm" height="100mm" viewBox="0 0 100 100"><path d="M 0 0 ${'L 1 1 '.repeat(200010)}"/></svg>`;
    const truncSvg = importSvgToCadDocument(hugePath, 'Trunc', { targetUnits: 'mm' });
    expect(truncSvg.warnings.some((w) => w.toLowerCase().includes('truncat'))).toBe(true);

    // 12. PDF /ExtGState translucent section fill + CTB screening on light color + EXPLODE tickExtend
    const pdfAlphaDoc = createBlankDocument('PdfAlpha', 'mm');
    pdfAlphaDoc.ctbTable = [{ sourceColor: '#ffffff', outputColor: 'OBJECT', lineweightMm: 0.25, screening: 50 }];
    pdfAlphaDoc.sectionStyles = [{ id: 'st1', name: 'Glass', strokeColor: '#000000', lineweight: 0.25, fillColor: '#38bdf8', fillOpacity: 0.5 }];
    pdfAlphaDoc.dimStyle = { ...pdfAlphaDoc.dimStyle, tickStyle: 'archtick', tickExtend: 4 };
    const screenWhite: LineEntity = { ...makeBaseProps(pdfAlphaDoc), color: '#ffffff', type: 'line', p1: pt(0, 0), p2: pt(10, 0) };
    const alphaRect: PolylineEntity = { ...makeRectPoly(pdfAlphaDoc, 0, 10, 20, 20, true), sectionStyleId: 'st1' };
    const extDim: CadEntity = { ...makeBaseProps(pdfAlphaDoc), type: 'dimension', dimType: 'linear', p1: pt(0, 40), p2: pt(30, 40), textPos: pt(15, 50) };
    pdfAlphaDoc.entities.push(screenWhite, alphaRect, extDim);
    const pdfAlphaText = new TextDecoder('latin1').decode(exportDocumentToPdf(pdfAlphaDoc, pdfAlphaDoc.layouts[0]));
    expect(pdfAlphaText).toContain('/GS1 gs'); // True PDF ExtGState alpha!
    expect(pdfAlphaText).toContain('0.502 0.502 0.502 RG'); // 50% screened black ink!
    const explodedDim = explodeEntity(extDim, pdfAlphaDoc)!;
    // 1 dim line + 2 ext lines + 2 archtick slashes + 2 tickExtend extensions = 7 lines!
    expect(explodedDim.filter((e) => e.type === 'line').length).toBeGreaterThanOrEqual(7);

    // 13. WorkerAbortError: cancelled signal NEVER invokes synchronous fallback!
    let fallbackCalled = false;
    const ac = new AbortController();
    ac.abort();
    await expect(
      dispatchWorkerOrFallback(
        { kind: 'geomDoctor', doc: gDoc },
        () => {
          fallbackCalled = true;
          return runGeometryDoctor(gDoc);
        },
        { signal: ac.signal },
      ),
    ).rejects.toBeInstanceOf(WorkerAbortError);
    expect(fallbackCalled).toBe(false);

    // 14. Stale JS plugin delta conflict detection preserves newer user edits!
    const snapDoc = createBlankDocument('Snap', 'mm');
    const origLine: LineEntity = { ...makeBaseProps(snapDoc), type: 'line', p1: pt(0, 0), p2: pt(10, 0) };
    snapDoc.entities.push(origLine);
    const plugRes = runSandboxedJsPlugin(`cad.translate(["${origLine.id}"], 5, 0);`, snapDoc);
    expect(plugRes.ok).toBe(true);
    // Simulate a concurrent user edit changing origLine before worker finishes:
    const liveEditedDoc: CadDocument = {
      ...snapDoc,
      entities: [{ ...origLine, p2: pt(99, 0) }],
    };
    const mergedConflict = applyJsPluginDelta(liveEditedDoc, plugRes, snapDoc);
    expect((mergedConflict.entities[0] as LineEntity).p2.x).toBe(99); // newer edit NOT overwritten!
  });

  it('Council R4 Blockers & Invariants: worker-only never falls back on missing/throwing Worker, G-code tab exit & negative/sub-0.001 rejection & quantized lead-in, tab-slot max feasible count, DOF bound entity+point & parameterName, UNITSWITCH round(W), JS transient create+delete, SVG unified vertex cap, Booth O(n) closed-poly dedupe, PAT 1e-6 alignment, archtick tickExtend clip, PDF mid-luma grayscale', async () => {
    const baseDoc = createBlankDocument('R4Checks', 'mm');
    const sq = makeRectPoly(baseDoc, 0, 0, 40, 40, true);
    baseDoc.entities.push(sq);

    // 1. Worker-only (allowFallbackOnError: false) MUST reject with WorkerAbortError('worker_error') when Worker is absent OR throws!
    let fb1 = false;
    await expect(
      dispatchWorkerOrFallback(
        { kind: 'plugin', doc: baseDoc, sourceCode: 'cad.addLine(0,0,10,0);' },
        () => {
          fb1 = true;
          return runSandboxedJsPlugin('cad.addLine(0,0,10,0);', baseDoc);
        },
        { dedicatedWorker: true, allowFallbackOnError: false },
      ),
    ).rejects.toMatchObject({ name: 'WorkerAbortError', reason: 'worker_error' });
    expect(fb1).toBe(false);

    // Simulate a browser environment where window & Worker exist, but `new Worker(...)` throws (e.g. CSP/MIME error)
    const origWin = (globalThis as any).window;
    const origWorker = (globalThis as any).Worker;
    let fb2 = false;
    try {
      (globalThis as any).window = {};
      (globalThis as any).Worker = class ThrowingWorker {
        constructor() {
          throw new Error('Mock worker startup failure');
        }
      };
      await expect(
        dispatchWorkerOrFallback(
          { kind: 'plugin', doc: baseDoc, sourceCode: 'cad.addLine(0,0,10,0);' },
          () => {
            fb2 = true;
            return runSandboxedJsPlugin('cad.addLine(0,0,10,0);', baseDoc);
          },
          { dedicatedWorker: true, allowFallbackOnError: false },
        ),
      ).rejects.toMatchObject({ name: 'WorkerAbortError', reason: 'worker_error' });
      expect(fb2).toBe(false);
    } finally {
      if (origWin === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = origWin;
      if (origWorker === undefined) delete (globalThis as any).Worker;
      else (globalThis as any).Worker = origWorker;
    }

    // 2. G-code: negative cutDepth rejected, sub-0.001 stepDown (0.0009999999) rejected, and EVERY holding-tab exit descent <= stepDown!
    expect(exportDocumentToGcode(baseDoc, [sq.id], { cutDepth: -3, stepDown: 1 }).error).toBeTruthy();
    expect(exportDocumentToGcode(baseDoc, [sq.id], { cutDepth: 1, stepDown: 0.0009999999 }).error).toBeTruthy();
    const gcTabs = exportDocumentToGcode(baseDoc, [sq.id], {
      cutDepth: 3,
      stepDown: 0.5,
      holdingTabs: 2,
      tabWidth: 4,
      tabHeight: 1.5,
    });
    expect(gcTabs.error).toBeUndefined();
    let curZ = 5;
    let sawTabLift = false;
    for (const line of gcTabs.gcode.split('\n')) {
      const g0z = /^G0 Z(-?[\d.]+)/.exec(line);
      if (g0z) {
        curZ = Number(g0z[1]);
        continue;
      }
      const g1z = /^G1 Z(-?[\d.]+)/.exec(line);
      if (g1z) {
        const nextZ = Number(g1z[1]);
        if (nextZ > curZ && curZ < 0) sawTabLift = true;
        // When stepping down from an in-stock Z (e.g. exiting a holding tab), EVERY descent delta MUST be <= 0.5!
        if (curZ < 0 && nextZ < curZ) {
          expect(curZ - nextZ).toBeLessThanOrEqual(0.5 + 1e-9);
        }
        curZ = nextZ;
      }
    }
    expect(sawTabLift).toBe(true);

    // 3. G-code quantized lead-in check: two contours spaced 0.001 mm apart must NOT emit a lead-in touching the neighbor!
    const qNbrDoc = createBlankDocument('QNbr', 'mm');
    const qa = makeRectPoly(qNbrDoc, 0, 0, 20, 20, true);
    const qb = makeRectPoly(qNbrDoc, 0, -20.001, 20, 20, true); // top edge at y = -0.001!
    qNbrDoc.entities.push(qa, qb);
    const gcQNbr = exportDocumentToGcode(qNbrDoc, [qa.id, qb.id], { cutDepth: 1, stepDown: 1, leadInLength: 0.01 });
    expect(gcQNbr.error).toBeUndefined();
    // Should NOT emit G0 X0 Y-0.001 (which lands right on qb's quantized top edge!)
    expect(gcQNbr.gcode).not.toContain('G0 X0 Y-0.001');

    // 4. Tab-and-slot: 4.2 mm edge + 0.2 mm clearance + tabCount = 3 cleanly downgrades to max feasible count (>= 1) instead of failing!
    const tsTight = generateTabAndSlotPair(4.2, 3, 2, 3, 0.2, baseDoc, pt(0, 0));
    expect(tsTight.feasible).toBe(true);
    expect(tsTight.slots.length).toBeGreaterThanOrEqual(1);
    for (const s of tsTight.slots) {
      for (const v of s.vertices) {
        expect(v.x).toBeGreaterThan(0);
        expect(v.x).toBeLessThan(4.2);
      }
    }

    // 5. DOF: bound entity+point keys prevent false conflict between distance(A.p0, B.p1)=10 and distance(B.p0, A.p1)=20,
    // AND parameterName resolves identically to solver!
    const dofDoc = createBlankDocument('DofBound', 'mm');
    const la = makeLine(dofDoc, 0, 0, 10, 0);
    const lb = makeLine(dofDoc, 20, 0, 30, 0);
    dofDoc.entities.push(la, lb);
    dofDoc.parameters = [{ name: 'D1', expression: '10', value: 10 }];
    dofDoc.constraints = [
      { id: 'c1', category: 'dimensional', kind: 'distance', entityIds: [la.id, lb.id], pointIndices: [0, 1], parameterName: 'D1' },
      { id: 'c2', category: 'dimensional', kind: 'distance', entityIds: [lb.id, la.id], pointIndices: [0, 1], targetValue: 20 },
    ];
    const dofRes = analyzeParametricDof(dofDoc);
    expect(dofRes.conflictingConstraintIds).toHaveLength(0);
    // Reversed SAME point pair (A#0 <-> B#1) with different target IS a real conflict:
    dofDoc.constraints.push({
      id: 'c3',
      category: 'dimensional',
      kind: 'distance',
      entityIds: [lb.id, la.id],
      pointIndices: [1, 0],
      targetValue: 25,
    });
    const dofConf = analyzeParametricDof(dofDoc);
    expect(dofConf.conflictingConstraintIds).toContain('c1');
    expect(dofConf.conflictingConstraintIds).toContain('c3');

    // 6. UNITSWITCH with non-linear rounding call `round(W)` preserves physical length!
    const rndDoc = createBlankDocument('UnitRound', 'mm');
    const rLine = makeLine(rndDoc, 0, 0, 100, 0);
    rndDoc.entities.push(rLine);
    rndDoc.parameters = [{ name: 'W', expression: '100.2', value: 100.2 }];
    rndDoc.constraints = [
      { id: 'cr', category: 'dimensional', kind: 'distance', entityIds: [rLine.id], targetValue: 100, expression: 'round(W)' },
    ];
    const rndConv = switchDocumentUnits(rndDoc, 'in', true).doc;
    const rndSolved = solveConstraintsSafe(rndConv);
    expect(rndSolved.converged).toBe(true);
    expect(dist((rndSolved.doc.entities[0] as LineEntity).p1, (rndSolved.doc.entities[0] as LineEntity).p2)).toBeCloseTo(100 / 25.4, 3);

    // 7. JS plugin creating & deleting a transient entity commits cleanly without false conflict!
    const plugDoc = createBlankDocument('PlugTemp', 'mm');
    const tempRes = runSandboxedJsPlugin(
      'const tmp = cad.addLine(0, 0, 5, 0); cad.deleteEntities([tmp]); cad.addLine(10, 0, 20, 0);',
      plugDoc,
    );
    expect(tempRes.ok).toBe(true);
    expect(tempRes.deletedIds).toHaveLength(0);
    const appliedTemp = tryApplyJsPluginDelta(plugDoc, tempRes, plugDoc);
    expect(appliedTemp.applied).toBe(true);
    expect(appliedTemp.doc.entities).toHaveLength(1);

    // 8. SVG unified vertex cap enforces <= 250,000 vertices on sheared circles AND warns when geometry follows a full polyline!
    const shearedCircles = `<svg width="100mm" height="100mm" viewBox="0 0 100 100">${'<circle cx="10" cy="10" r="5" transform="skewX(20)"/>'.repeat(7000)}</svg>`;
    const shearedImp = importSvgToCadDocument(shearedCircles, 'ShearCap', { targetUnits: 'mm' });
    const totalImportedVerts = shearedImp.doc.entities.reduce(
      (s, e) => s + (e.type === 'polyline' ? e.vertices.length : 1),
      0,
    );
    expect(totalImportedVerts).toBeLessThanOrEqual(250_000);
    expect(shearedImp.warnings.some((w) => w.toLowerCase().includes('vertex'))).toBe(true);

    const exactPolyPlusRect = `<svg width="100mm" height="100mm" viewBox="0 0 100 100"><polyline points="${Array.from({ length: 250_000 }, (_, i) => `${i % 100},0`).join(' ')}"/><rect x="0" y="0" width="10" height="10"/></svg>`;
    const afterFullImp = importSvgToCadDocument(exactPolyPlusRect, 'AfterFull', { targetUnits: 'mm' });
    expect(afterFullImp.doc.entities).toHaveLength(1);
    expect(afterFullImp.warnings.some((w) => w.toLowerCase().includes('vertex'))).toBe(true);

    // 9. Booth's O(n) closed-polyline duplicate detection handles 4,000-vertex polygons cleanly & fast!
    const bigPolyDoc = createBlankDocument('BoothDup', 'mm');
    const nVerts = 4000;
    const ringPts = Array.from({ length: nVerts }, (_, i) => {
      const a = (i * Math.PI * 2) / nVerts;
      return pt(Math.cos(a) * 100, Math.sin(a) * 100);
    });
    const shiftedRev = Array.from({ length: nVerts }, (_, i) => ringPts[(nVerts - ((i + 1234) % nVerts)) % nVerts]);
    const bp1: PolylineEntity = { ...makeBaseProps(bigPolyDoc), type: 'polyline', closed: true, vertices: ringPts };
    const bp2: PolylineEntity = { ...makeBaseProps(bigPolyDoc), type: 'polyline', closed: true, vertices: shiftedRev };
    bigPolyDoc.entities.push(bp1, bp2);
    const t0 = performance.now();
    const bigDups = selectDuplicateEntities(bigPolyDoc);
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(bigDups).toEqual([bp2.id]);

    // 10. Custom .PAT deltaY = 0.000005 aligns with PAT_MIN_DELTA_Y = 1e-6 and renders subsampled segments!
    const finePats = parsePatFile('*FINE, very fine\n0, 0,0, 0,0.000005');
    expect(finePats).toHaveLength(1);
    const fineSegs = generateCustomPatSegments([[pt(0, 0), pt(10, 0), pt(10, 10), pt(0, 10)]], finePats[0], 1, 0, 500);
    expect(fineSegs.length).toBeGreaterThan(0);
    expect(fineSegs.length).toBeLessThanOrEqual(500);

    // 11. clipEntitiesToPolygon checks archtick tickExtend overhang!
    const clipDimDoc = createBlankDocument('ClipTickExt', 'mm');
    clipDimDoc.dimStyle = { ...clipDimDoc.dimStyle, tickStyle: 'archtick', tickExtend: 8, arrowSize: 2, textHeight: 2 };
    const dimClipE: CadEntity = {
      ...makeBaseProps(clipDimDoc),
      type: 'dimension',
      dimType: 'linear',
      p1: pt(10, 10),
      p2: pt(40, 10),
      textPos: pt(25, 20),
    };
    // Clip polygon tightly covers x in [8, 42] so dim line + ticks fit, EXCEPT tickExtend=8 sticks out to x=2 and x=48!
    const tightClip = [pt(8, 0), pt(42, 0), pt(42, 30), pt(8, 30)];
    const clippedDims = clipEntitiesToPolygon([dimClipE], tightClip, clipDimDoc);
    expect(clippedDims.some((e) => e.type === 'dimension')).toBe(false); // must be exploded & clipped, not kept whole!
    expect(clippedDims.length).toBeGreaterThan(0);

    // 12. PDF mid-luma (215 < luma <= 224.4) stays darkened (#111827) in normal mode and grayscaled when grayscale.ctb is active!
    const midLumaDoc = createBlankDocument('MidLuma', 'mm');
    const midLine: LineEntity = { ...makeBaseProps(midLumaDoc), color: '#e8e890', type: 'line', p1: pt(0, 0), p2: pt(20, 0) };
    const brightLine: LineEntity = { ...makeBaseProps(midLumaDoc), color: '#f5f5e8', type: 'line', p1: pt(0, 10), p2: pt(20, 10) };
    midLumaDoc.entities.push(midLine, brightLine);
    const bareLayout = { ...midLumaDoc.layouts[0], showTitleBlock: false };
    const pdfColorMid = new TextDecoder('latin1').decode(exportDocumentToPdf(midLumaDoc, bareLayout));
    expect(pdfColorMid).not.toContain('0.91 0.91 0.565 RG'); // must stay darkened, NOT overwritten with un-darkened #e8e890!
    const pdfGrayMid = new TextDecoder('latin1').decode(
      exportDocumentToPdf(midLumaDoc, { ...bareLayout, plotStyleName: 'grayscale.ctb' }),
    );
    // All model entity RG stroke commands (before the sheet border) in grayscale mode must have R === G === B!
    const modelSection = pdfGrayMid.split('0.122 0.141 0.18 RG')[0];
    const grayStrokes = [...modelSection.matchAll(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+RG/g)];
    expect(grayStrokes.length).toBeGreaterThanOrEqual(2);
    for (const m of grayStrokes) {
      expect(Number(m[1])).toBeCloseTo(Number(m[2]), 3);
      expect(Number(m[2])).toBeCloseTo(Number(m[3]), 3);
    }
  });

  it('Council R5 Blockers & Invariants: holding tabs capped <=50% perimeter, rounded lead-in incident edge check, O(N) tab subdivision, single-slot TABSLOT, polyline edge-scoped DOF, UNITSWITCH rounding boundaries (100.5/100/101), SVG Z/polygon budget topology, PDF uppercase mid-luma', () => {
    // 1. Holding tabs on a 2x2 mm rectangle (8 mm perimeter) with 2 default 4 mm tabs MUST still cut >=50% at full Z-3!
    const smallTabDoc = createBlankDocument('SmallTabs', 'mm');
    const sq2 = makeRectPoly(smallTabDoc, 0, 0, 2, 2, true);
    smallTabDoc.entities.push(sq2);
    const gcSmall = exportDocumentToGcode(smallTabDoc, [sq2.id], {
      cutDepth: 3,
      stepDown: 1,
      holdingTabs: 2,
      tabWidth: 4,
      tabHeight: 1.5,
    });
    expect(gcSmall.error).toBeUndefined();
    // Measure XY distance traveled at full depth Z-3 on the final pass
    let curZ = 5;
    let curX = 0, curY = 0;
    let fullDepthTravel = 0;
    let tabTravel = 0;
    for (const line of gcSmall.gcode.split('\n')) {
      const mz = /^G[01] Z(-?[\d.]+)/.exec(line);
      if (mz) {
        curZ = Number(mz[1]);
        continue;
      }
      const mxy = /^G([01]) X(-?[\d.]+) Y(-?[\d.]+)/.exec(line);
      if (mxy) {
        const nx = Number(mxy[2]), ny = Number(mxy[3]);
        if (mxy[1] === '1') {
          const d = Math.hypot(nx - curX, ny - curY);
          if (Math.abs(curZ - -3) < 1e-3) fullDepthTravel += d;
          else if (Math.abs(curZ - -1.5) < 1e-3 && fullDepthTravel > 0) tabTravel += d;
        }
        curX = nx;
        curY = ny;
      }
    }
    expect(fullDepthTravel).toBeGreaterThanOrEqual(4.0); // strictly >= 50% of 8 mm perimeter cut at full Z-3!
    expect(tabTravel).toBeGreaterThan(0);
    expect(tabTravel).toBeLessThanOrEqual(4.0);

    // 2. Rounded lead-in overlapping an incident closing edge on a CCW reflex polygon MUST be rejected!
    const incDoc = createBlankDocument('IncidentLead', 'mm');
    // CCW polygon where outwardN at edge (0,0)->(10,0) is (0,-1), pointing straight down the quantized closing edge (0,-2)->(0,0)!
    const incPoly: PolylineEntity = {
      ...makeBaseProps(incDoc),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(10, 0), pt(10, 10), pt(-5, 10), pt(-5, -2), pt(-0.0003, -2)],
    };
    incDoc.entities.push(incPoly);
    const gcInc = exportDocumentToGcode(incDoc, [incPoly.id], { cutDepth: 1, stepDown: 1, leadInLength: 1 });
    expect(gcInc.error).toBeUndefined();
    expect(gcInc.gcode).not.toContain('G0 X0 Y-1');
    expect(gcInc.gcode).not.toContain('G0 X0 Y-0.5');
    expect(gcInc.gcode).toContain('G0 X0 Y0'); // fell back cleanly to startPt!

    // 3. O(N + T) holding-tab subdivision handles a 16,384-vertex closed polygon rapidly (no quadratic slowdown!)
    const bigCamDoc = createBlankDocument('BigCam', 'mm');
    const bigN = 16384;
    const bigVerts = Array.from({ length: bigN }, (_, i) => {
      const a = (i * Math.PI * 2) / bigN;
      return pt(Math.cos(a) * 100, Math.sin(a) * 100);
    });
    const bigRing: PolylineEntity = { ...makeBaseProps(bigCamDoc), type: 'polyline', closed: true, vertices: bigVerts };
    bigCamDoc.entities.push(bigRing);
    const tCam = performance.now();
    const gcBig = exportDocumentToGcode(bigCamDoc, [bigRing.id], {
      cutDepth: 2,
      stepDown: 2,
      holdingTabs: 4,
      tabWidth: 5,
      tabHeight: 1,
    });
    expect(performance.now() - tCam).toBeLessThan(1000);
    expect(gcBig.error).toBeUndefined();

    // 4. Single-slot TABSLOT on 2 mm edge + 0.2 mm clearance is feasible!
    const singleSlot = generateTabAndSlotPair(2, 3, 0.5, 1, 0.2, smallTabDoc, pt(0, 0));
    expect(singleSlot.feasible).toBe(true);
    expect(singleSlot.slots).toHaveLength(1);
    for (const v of singleSlot.slots[0].vertices) {
      expect(v.x).toBeGreaterThanOrEqual(0.5 - 1e-6);
      expect(v.x).toBeLessThanOrEqual(1.5 + 1e-6);
    }

    // 5. Polyline edge-scoped horizontal/vertical DOF does NOT falsely conflict across distinct edges!
    const polyDofDoc = createBlankDocument('PolyHV', 'mm');
    const lPoly: PolylineEntity = {
      ...makeBaseProps(polyDofDoc),
      type: 'polyline',
      closed: false,
      vertices: [pt(0, 0), pt(10, 1), pt(11, 10)],
    };
    polyDofDoc.entities.push(lPoly);
    polyDofDoc.constraints = [
      { id: 'ph', category: 'geometric', kind: 'horizontal', entityIds: [lPoly.id], pointIndices: [0, 1] },
      { id: 'pv', category: 'geometric', kind: 'vertical', entityIds: [lPoly.id], pointIndices: [1, 2] },
    ];
    const polyDof = analyzeParametricDof(polyDofDoc);
    expect(polyDof.conflictingConstraintIds).toHaveLength(0);
    const polySolved = solveConstraintsSafe(polyDofDoc);
    expect(polySolved.converged).toBe(true);
    expect(polySolved.rolledBack).toBe(false);
    // Adding `vertical` on the SAME edge [0,1] DOES conflict:
    polyDofDoc.constraints.push({ id: 'pv_bad', category: 'geometric', kind: 'vertical', entityIds: [lPoly.id], pointIndices: [0, 1] });
    const polyDofBad = analyzeParametricDof(polyDofDoc);
    expect(polyDofBad.conflictingConstraintIds).toContain('ph');
    expect(polyDofBad.conflictingConstraintIds).toContain('pv_bad');

    // 6. UNITSWITCH rounding discontinuities: round(100.5)=101, floor(100)=100, ceil(101)=101 after mm->in!
    const ubDoc = createBlankDocument('UnitBounds', 'mm');
    const l1 = makeLine(ubDoc, 0, 0, 101, 0);
    const l2 = makeLine(ubDoc, 0, 10, 100, 10);
    const l3 = makeLine(ubDoc, 0, 20, 101, 20);
    ubDoc.entities.push(l1, l2, l3);
    ubDoc.parameters = [
      { name: 'A', expression: '100.5', value: 100.5 },
      { name: 'B', expression: '100', value: 100 },
      { name: 'C', expression: '101', value: 101 },
    ];
    ubDoc.constraints = [
      { id: 'ca', category: 'dimensional', kind: 'distance', entityIds: [l1.id], targetValue: 101, expression: 'round(A)' },
      { id: 'cb', category: 'dimensional', kind: 'distance', entityIds: [l2.id], targetValue: 100, expression: 'floor(B)' },
      { id: 'cc', category: 'dimensional', kind: 'distance', entityIds: [l3.id], targetValue: 101, expression: 'ceil(C)' },
    ];
    const ubIn = switchDocumentUnits(ubDoc, 'in', true).doc;
    const ubSolved = solveConstraintsSafe(ubIn);
    expect(ubSolved.converged).toBe(true);
    expect(dist((ubSolved.doc.entities[0] as LineEntity).p1, (ubSolved.doc.entities[0] as LineEntity).p2)).toBeCloseTo(101 / 25.4, 4);
    expect(dist((ubSolved.doc.entities[1] as LineEntity).p1, (ubSolved.doc.entities[1] as LineEntity).p2)).toBeCloseTo(100 / 25.4, 4);
    expect(dist((ubSolved.doc.entities[2] as LineEntity).p1, (ubSolved.doc.entities[2] as LineEntity).p2)).toBeCloseTo(101 / 25.4, 4);

    // 7. SVG budget boundary topology: 3-vertex closed path with 3 verts left stays closed; 4-vertex polygon with 3 verts left imports open!
    const fillerPts = Array.from({ length: 249_997 }, (_, i) => `${i % 100},0`).join(' ');
    const svgClosePath = `<svg width="100mm" height="100mm" viewBox="0 0 100 100"><polyline points="${fillerPts}"/><path d="M 0 0 L 10 0 L 10 10 Z"/></svg>`;
    const impClosePath = importSvgToCadDocument(svgClosePath, 'CloseZ', { targetUnits: 'mm' });
    expect(impClosePath.doc.entities).toHaveLength(2);
    expect((impClosePath.doc.entities[1] as PolylineEntity).closed).toBe(true);

    const svgTruncPoly = `<svg width="100mm" height="100mm" viewBox="0 0 100 100"><polyline points="${fillerPts}"/><polygon points="0,0 10,0 10,10 0,10"/></svg>`;
    const impTruncPoly = importSvgToCadDocument(svgTruncPoly, 'TruncPoly', { targetUnits: 'mm' });
    expect(impTruncPoly.doc.entities).toHaveLength(2);
    expect((impTruncPoly.doc.entities[1] as PolylineEntity).closed).toBe(false);
    expect(impTruncPoly.warnings.some((w) => w.toLowerCase().includes('vertex'))).toBe(true);

    // 8. PDF uppercase mid-luma `#E8E890` & 3-digit mid-luma `#ee6` (luma 222.5 <= 224.4) stay darkened (format-invariant)!
    const caseDoc = createBlankDocument('PdfCase', 'mm');
    caseDoc.entities.push(
      { ...makeBaseProps(caseDoc), color: '#E8E890', type: 'line', p1: pt(0, 0), p2: pt(20, 0) },
      { ...makeBaseProps(caseDoc), color: '#ee6', type: 'line', p1: pt(0, 10), p2: pt(20, 10) },
    );
    const casePdf = new TextDecoder('latin1').decode(
      exportDocumentToPdf(caseDoc, { ...caseDoc.layouts[0], showTitleBlock: false }),
    );
    expect(casePdf).not.toContain('0.91 0.91 0.565 RG');
    expect(casePdf).not.toContain('0.933 0.933 0.4 RG');
  });

  it('Council R6 Blockers & Invariants: unit-aware inch CAM defaults, UNITSWITCH near-discontinuity precision (unshared & shared), DOF arc point-pair scoping, lead-in clearance vs open paths, strict <=50% tab cap after rounding on 2.001mm', () => {
    // 1. Unit-aware inch CAM defaults: NEVER emit 6 in depth / 2 in step-down / 800 IPM feed on an inch drawing!
    const inDoc = createBlankDocument('InchCam', 'in');
    const inSq = makeRectPoly(inDoc, 0, 0, 2, 2, true);
    inDoc.entities.push(inSq);
    const inDefs = getDefaultCamParamsForUnits('in');
    expect(inDefs.gcodeUnits).toBe('in');
    expect(inDefs.cutDepth).toBeLessThanOrEqual(0.5);
    expect(inDefs.stepDown).toBeLessThanOrEqual(0.15);
    expect(inDefs.feedRate).toBeLessThanOrEqual(60);
    const inGc = exportDocumentToGcode(inDoc, [inSq.id], {
      cutDepth: inDefs.cutDepth,
      stepDown: inDefs.stepDown,
      feedRate: inDefs.feedRate,
      holdingTabs: 2,
      units: inDefs.gcodeUnits,
    });
    expect(inGc.error).toBeUndefined();
    expect(inGc.gcode).toContain('G20');
    expect(inGc.gcode).toContain(`F${inDefs.feedRate}`);
    const zMoves = [...inGc.gcode.matchAll(/G1 Z(-[\d.]+)/g)].map((m) => Math.abs(Number(m[1])));
    expect(Math.max(...zMoves)).toBeCloseTo(inDefs.cutDepth, 3);
    expect(zMoves[0]).toBeLessThanOrEqual(inDefs.stepDown + 1e-6);

    // 2. UNITSWITCH preserves near-discontinuity rounding boundaries BOTH unshared AND shared linearly!
    const nearDoc = createBlankDocument('NearDisc', 'mm');
    const nl1 = makeLine(nearDoc, 0, 0, 99, 0);
    const nl2 = makeLine(nearDoc, 0, 10, 101, 10);
    const nl3 = makeLine(nearDoc, 0, 20, 100, 20);
    const nl4 = makeLine(nearDoc, 0, 30, 0.5, 30);
    const nl5 = makeLine(nearDoc, 0, 40, 1, 40);
    nearDoc.entities.push(nl1, nl2, nl3, nl4, nl5);
    nearDoc.parameters = [
      { name: 'A', expression: '99.99999996', value: 99.99999996 },
      { name: 'B', expression: '100.00000004', value: 100.00000004 },
      { name: 'C', expression: '100.49999996', value: 100.49999996 },
      { name: 'H', expression: '0.5', value: 0.5 }, // shared linearly AND inside round(H)!
    ];
    nearDoc.constraints = [
      { id: 'c1', category: 'dimensional', kind: 'distance', entityIds: [nl1.id], targetValue: 99, expression: 'floor(A)' },
      { id: 'c2', category: 'dimensional', kind: 'distance', entityIds: [nl2.id], targetValue: 101, expression: 'ceil(B)' },
      { id: 'c3', category: 'dimensional', kind: 'distance', entityIds: [nl3.id], targetValue: 100, expression: 'round(C)' },
      { id: 'c4', category: 'dimensional', kind: 'distance', entityIds: [nl4.id], targetValue: 0.5, expression: 'H' },
      { id: 'c5', category: 'dimensional', kind: 'distance', entityIds: [nl5.id], targetValue: 1, expression: 'round(H)' },
    ];
    const nearIn = switchDocumentUnits(nearDoc, 'in', true).doc;
    const nearSolved = solveConstraintsSafe(nearIn);
    expect(nearSolved.converged).toBe(true);
    expect(dist((nearSolved.doc.entities[0] as LineEntity).p1, (nearSolved.doc.entities[0] as LineEntity).p2)).toBeCloseTo(99 / 25.4, 4);
    expect(dist((nearSolved.doc.entities[1] as LineEntity).p1, (nearSolved.doc.entities[1] as LineEntity).p2)).toBeCloseTo(101 / 25.4, 4);
    expect(dist((nearSolved.doc.entities[2] as LineEntity).p1, (nearSolved.doc.entities[2] as LineEntity).p2)).toBeCloseTo(100 / 25.4, 4);
    expect(dist((nearSolved.doc.entities[3] as LineEntity).p1, (nearSolved.doc.entities[3] as LineEntity).p2)).toBeCloseTo(0.5 / 25.4, 4);
    expect(dist((nearSolved.doc.entities[4] as LineEntity).p1, (nearSolved.doc.entities[4] as LineEntity).p2)).toBeCloseTo(1 / 25.4, 4);

    // 3. DOF arc point-pair scoping: quarter-circle arc with horizontal [0,2] & vertical [1,2] solves cleanly!
    const arcDofDoc = createBlankDocument('ArcHV', 'mm');
    const qArc: CadEntity = {
      ...makeBaseProps(arcDofDoc),
      type: 'arc',
      center: pt(0, 0),
      radius: 10,
      startAngle: 0,
      endAngle: Math.PI / 2,
    };
    arcDofDoc.entities.push(qArc);
    arcDofDoc.constraints = [
      { id: 'ah', category: 'geometric', kind: 'horizontal', entityIds: [qArc.id], pointIndices: [0, 2] },
      { id: 'av', category: 'geometric', kind: 'vertical', entityIds: [qArc.id], pointIndices: [1, 2] },
    ];
    const arcDof = analyzeParametricDof(arcDofDoc);
    expect(arcDof.conflictingConstraintIds).toHaveLength(0);
    const arcSolved = solveConstraintsSafe(arcDofDoc);
    expect(arcSolved.converged).toBe(true);
    expect(arcSolved.rolledBack).toBe(false);

    // 4. Lead-in clearance avoids crossing separate OPEN toolpaths!
    const openLeadDoc = createBlankDocument('OpenLeadClear', 'mm');
    const sqOpen = makeRectPoly(openLeadDoc, 0, 0, 20, 20, true);
    const openCut = makeLine(openLeadDoc, -2, -1, 2, -1); // horizontal open cut 1 mm below sqOpen's bottom edge!
    openLeadDoc.entities.push(sqOpen, openCut);
    const gcOpenLead = exportDocumentToGcode(openLeadDoc, [sqOpen.id, openCut.id], {
      cutDepth: 1,
      stepDown: 1,
      leadInLength: 2,
    });
    expect(gcOpenLead.error).toBeUndefined();
    // Square lead-in at (0,0) going outward in -Y MUST shrink strictly above y = -1!
    const sqLead = gcOpenLead.gcode.match(/G0 X0 Y(-[\d.]+)/);
    if (sqLead) expect(Number(sqLead[1])).toBeGreaterThan(-1);

    // 5. Strict <= 50% holding tab cap EVEN AFTER 0.001 rounding on 2.001 x 2.001 mm square!
    const sq2001Doc = createBlankDocument('Tab2001', 'mm');
    const sq2001 = makeRectPoly(sq2001Doc, 0, 0, 2.001, 2.001, true);
    sq2001Doc.entities.push(sq2001);
    const gc2001 = exportDocumentToGcode(sq2001Doc, [sq2001.id], {
      cutDepth: 3,
      stepDown: 1,
      holdingTabs: 2,
      tabWidth: 4,
      tabHeight: 1.5,
    });
    expect(gc2001.error).toBeUndefined();
    let cz = 5, cx = 0, cy = 0, fullDist = 0, tabDist = 0;
    for (const line of gc2001.gcode.split('\n')) {
      const mz = /^G[01] Z(-?[\d.]+)/.exec(line);
      if (mz) { cz = Number(mz[1]); continue; }
      const mxy = /^G([01]) X(-?[\d.]+) Y(-?[\d.]+)/.exec(line);
      if (mxy) {
        const nx = Number(mxy[2]), ny = Number(mxy[3]);
        if (mxy[1] === '1') {
          const d = Math.hypot(nx - cx, ny - cy);
          if (Math.abs(cz - -3) < 1e-3) fullDist += d;
          else if (Math.abs(cz - -1.5) < 1e-3 && fullDist > 0) tabDist += d;
        }
        cx = nx; cy = ny;
      }
    }
    expect(fullDist).toBeGreaterThanOrEqual(4.002); // >= 50% of 8.004 mm perimeter!
    expect(tabDist).toBeLessThanOrEqual(4.002); // strictly <= 50% after rounding!
  });

  it('Council R7 Blockers & Invariants: UNITSWITCH transitive param deps & trig rounding, unit-scaled CAM clamps across mm/cm/m/in/ft & CLI joinery, rounded <=50% tab cap on dense 65-vertex contour', () => {
    // 1. UNITSWITCH transitive parameter dependency (`B=100; A=B+0.5; round(A)` both unshared & shared B) + `1 + round(H + sin(0))`!
    const transDoc = createBlankDocument('TransUnits', 'mm');
    const tl1 = makeLine(transDoc, 0, 0, 101, 0);
    const tl2 = makeLine(transDoc, 0, 10, 0.5, 10);
    const tl3 = makeLine(transDoc, 0, 20, 2, 20);
    transDoc.entities.push(tl1, tl2, tl3);
    transDoc.parameters = [
      { name: 'B', expression: '100', value: 100 },
      { name: 'A', expression: 'B + 0.5', value: 100.5 },
      { name: 'H', expression: '0.5', value: 0.5 },
    ];
    transDoc.constraints = [
      { id: 't1', category: 'dimensional', kind: 'distance', entityIds: [tl1.id], targetValue: 101, expression: 'round(A)' },
      { id: 't2', category: 'dimensional', kind: 'distance', entityIds: [tl2.id], targetValue: 0.5, expression: 'H' },
      { id: 't3', category: 'dimensional', kind: 'distance', entityIds: [tl3.id], targetValue: 2, expression: '1 + round(H + sin(0))' },
    ];
    const transIn = switchDocumentUnits(transDoc, 'in', true).doc;
    const transSolved = solveConstraintsSafe(transIn);
    expect(transSolved.converged).toBe(true);
    expect(dist((transSolved.doc.entities[0] as LineEntity).p1, (transSolved.doc.entities[0] as LineEntity).p2)).toBeCloseTo(101 / 25.4, 4);
    expect(dist((transSolved.doc.entities[1] as LineEntity).p1, (transSolved.doc.entities[1] as LineEntity).p2)).toBeCloseTo(0.5 / 25.4, 4);
    expect(dist((transSolved.doc.entities[2] as LineEntity).p1, (transSolved.doc.entities[2] as LineEntity).p2)).toBeCloseTo(2 / 25.4, 4);

    // Also when B IS shared with a linear constraint while A = B + 0.5 feeds round(A):
    const sharedBDoc = createBlankDocument('SharedB', 'mm');
    const sb1 = makeLine(sharedBDoc, 0, 0, 100, 0);
    const sb2 = makeLine(sharedBDoc, 0, 10, 101, 10);
    sharedBDoc.entities.push(sb1, sb2);
    sharedBDoc.parameters = [
      { name: 'B', expression: '100', value: 100 },
      { name: 'A', expression: 'B + 0.5', value: 100.5 },
    ];
    sharedBDoc.constraints = [
      { id: 'sb_lin', category: 'dimensional', kind: 'distance', entityIds: [sb1.id], targetValue: 100, expression: 'B' },
      { id: 'sb_rnd', category: 'dimensional', kind: 'distance', entityIds: [sb2.id], targetValue: 101, expression: 'round(A)' },
    ];
    const sharedBIn = switchDocumentUnits(sharedBDoc, 'in', true).doc;
    const sharedBSolved = solveConstraintsSafe(sharedBIn);
    expect(sharedBSolved.converged).toBe(true);
    expect(dist((sharedBSolved.doc.entities[0] as LineEntity).p1, (sharedBSolved.doc.entities[0] as LineEntity).p2)).toBeCloseTo(100 / 25.4, 4);
    expect(dist((sharedBSolved.doc.entities[1] as LineEntity).p1, (sharedBSolved.doc.entities[1] as LineEntity).p2)).toBeCloseTo(101 / 25.4, 4);

    // 2. Unit-scaled CAM clamps: meters nesting does NOT clamp 0.6x0.4m sheet up to 1x1m; inches finger-joint preserves 0.125" thickness; all 5 units TABSLOT succeed!
    const mDoc = createBlankDocument('MetersCam', 'm');
    const bigPartM = makeRectPoly(mDoc, 0, 0, 0.8, 0.8, true);
    mDoc.entities.push(bigPartM);
    const mDefs = getDefaultCamParamsForUnits('m');
    const mNest = nestParts2D(mDoc, [bigPartM.id], {
      sheetWidth: mDefs.sheetW,
      sheetHeight: mDefs.sheetH,
      spacing: mDefs.partSpacing,
    });
    expect(mNest.placedCount).toBe(0);
    expect(mNest.unplacedIds).toContain(bigPartM.id);

    const inJoinDoc = createBlankDocument('InchJoin', 'in');
    const inDefs = getDefaultCamParamsForUnits('in');
    const inPanel = generateFingerJointPanel(inDefs.fingerW, inDefs.fingerH, inDefs.matThk, 7, inDefs.kerfW, inJoinDoc, pt(0, 0));
    const minY = Math.min(...inPanel.vertices.map((v) => v.y));
    expect(minY).toBeCloseTo(-0.125, 4); // preserved 0.125 in (NOT clamped to -0.5 in!)

    for (const u of ['mm', 'cm', 'm', 'in', 'ft'] as const) {
      const uDoc = createBlankDocument(`U_${u}`, u);
      const uDefs = getDefaultCamParamsForUnits(u);
      const uPair = generateTabAndSlotPair(uDefs.fingerW, uDefs.matThk, Math.max(uDefs.matThk * 3, uDefs.fingerW * 0.12), 3, uDefs.kerfW, uDoc, pt(0, 0));
      expect(uPair.feasible).toBe(true);
      expect(uPair.slots.length).toBeGreaterThanOrEqual(1);
    }
    const cliFj = startCommand('FINGERJOINT', inJoinDoc, new Set());
    const cliFjDoc = cliFj.docPatch!(inJoinDoc);
    const cliFjPanel = cliFjDoc.entities[0] as PolylineEntity;
    expect(Math.min(...cliFjPanel.vertices.map((v) => v.y))).toBeCloseTo(-0.125, 4);

    // 3. Dense 65-vertex 1 x 0.2 mm contour holding-tab travel MUST stay <= 50% on ACTUAL emitted rounded G-code coordinates!
    const denseDoc = createBlankDocument('DenseTabs', 'mm');
    const denseVerts = [
      ...Array.from({ length: 65 }, (_, i) => pt(i / 64, 0)),
      pt(1, 0.2),
      pt(0, 0.2),
    ];
    const densePoly: PolylineEntity = { ...makeBaseProps(denseDoc), type: 'polyline', closed: true, vertices: denseVerts };
    denseDoc.entities.push(densePoly);
    const gcDense = exportDocumentToGcode(denseDoc, [densePoly.id], {
      cutDepth: 3,
      stepDown: 1,
      holdingTabs: 2,
      tabWidth: 4,
      tabHeight: 1.5,
    });
    expect(gcDense.error).toBeUndefined();
    let dz = 5, dx = 0, dy = 0, dFull = 0, dTab = 0;
    for (const line of gcDense.gcode.split('\n')) {
      const mz = /^G[01] Z(-?[\d.]+)/.exec(line);
      if (mz) { dz = Number(mz[1]); continue; }
      const mxy = /^G([01]) X(-?[\d.]+) Y(-?[\d.]+)/.exec(line);
      if (mxy) {
        const nx = Number(mxy[2]), ny = Number(mxy[3]);
        if (mxy[1] === '1') {
          const d = Math.hypot(nx - dx, ny - dy);
          if (Math.abs(dz - -3) < 1e-3) dFull += d;
          else if (Math.abs(dz - -1.5) < 1e-3 && dFull > 0) dTab += d;
        }
        dx = nx; dy = ny;
      }
    }
    expect(dFull).toBeGreaterThan(0);
    expect(dTab).toBeLessThanOrEqual(dFull + 1e-6); // strictly <= 50% on emitted rounded coordinates!
  });

  it('Council R8 Blockers & Invariants: UNITSWITCH transitive alias `B=0.5; A=B; 1+round(A)` & ratio `100*W/H`, tiny-contour holding tabs refused instead of silently dropped, meters nesting utilization & small-part kerf compensation', () => {
    // 1. UNITSWITCH transitive alias (`B=0.5; A=B; dist=B; dist=1+round(A)`) + ratio (`W=10; H=20; 100*W/H`)!
    const uDoc = createBlankDocument('Homomorphism', 'mm');
    const ul1 = makeLine(uDoc, 0, 0, 0.5, 0);
    const ul2 = makeLine(uDoc, 0, 10, 2, 10);
    const ul3 = makeLine(uDoc, 0, 20, 50, 20);
    uDoc.entities.push(ul1, ul2, ul3);
    uDoc.parameters = [
      { name: 'B', expression: '0.5', value: 0.5 },
      { name: 'A', expression: 'B', value: 0.5 },
      { name: 'W', expression: '10', value: 10 },
      { name: 'H', expression: '20', value: 20 },
    ];
    uDoc.constraints = [
      { id: 'c_b', category: 'dimensional', kind: 'distance', entityIds: [ul1.id], targetValue: 0.5, expression: 'B' },
      { id: 'c_ra', category: 'dimensional', kind: 'distance', entityIds: [ul2.id], targetValue: 2, expression: '1 + round(A)' },
      { id: 'c_rat', category: 'dimensional', kind: 'distance', entityIds: [ul3.id], targetValue: 50, expression: '100 * W / H' },
    ];
    const uIn = switchDocumentUnits(uDoc, 'in', true).doc;
    const uSolved = solveConstraintsSafe(uIn);
    expect(uSolved.converged).toBe(true);
    expect(dist((uSolved.doc.entities[0] as LineEntity).p1, (uSolved.doc.entities[0] as LineEntity).p2)).toBeCloseTo(0.5 / 25.4, 4);
    expect(dist((uSolved.doc.entities[1] as LineEntity).p1, (uSolved.doc.entities[1] as LineEntity).p2)).toBeCloseTo(2 / 25.4, 4);
    expect(dist((uSolved.doc.entities[2] as LineEntity).p1, (uSolved.doc.entities[2] as LineEntity).p2)).toBeCloseTo(50 / 25.4, 4);

    // 2. Tiny contours with requested holding tabs NEVER silently drop workholding and succeed!
    const microDoc = createBlankDocument('MicroTabs', 'in');
    const micro1 = makeRectPoly(microDoc, 0, 0, 0.01, 0.002, true);
    const micro2 = makeRectPoly(microDoc, 1, 0, 0.002, 0.003, true);
    microDoc.entities.push(micro1, micro2);
    const inDefs = getDefaultCamParamsForUnits('in');
    const gcMicro1 = exportDocumentToGcode(microDoc, [micro1.id], {
      cutDepth: inDefs.cutDepth,
      stepDown: inDefs.stepDown,
      feedRate: inDefs.feedRate,
      holdingTabs: 4,
      units: 'in',
    });
    // Must either refuse with explicit error OR actually emit all 4 holding tabs (never 0 tabs with success!)
    if (!gcMicro1.error) {
      expect((gcMicro1.gcode.match(/; Holding tab/g) ?? []).length).toBeGreaterThanOrEqual(4);
    } else {
      expect(gcMicro1.gcode).toBe('');
    }
    const gcMicro2 = exportDocumentToGcode(microDoc, [micro2.id], {
      cutDepth: inDefs.cutDepth,
      stepDown: inDefs.stepDown,
      feedRate: inDefs.feedRate,
      holdingTabs: 2,
      units: 'in',
    });
    expect(gcMicro2.error).toBeTruthy();
    expect(gcMicro2.gcode).toBe('');

    // 3. Meters nesting utilizationPct is accurate on 0.6 x 0.4 m (0.24 m^2) sheet AND small 10x10 mm kerf works in meters!
    const mUtilDoc = createBlankDocument('MetersUtil', 'm');
    const mPart = makeRectPoly(mUtilDoc, 0, 0, 0.3, 0.2, true); // 0.06 m^2 = exactly 25% of 0.24 m^2 sheet!
    const mSmall = makeRectPoly(mUtilDoc, 1, 0, 0.01, 0.01, true); // 10 x 10 mm = 1e-4 m^2!
    mUtilDoc.entities.push(mPart, mSmall);
    const mNestUtil = nestParts2D(mUtilDoc, [mPart.id], { sheetWidth: 0.6, sheetHeight: 0.4, spacing: 0.005 });
    expect(mNestUtil.placedCount).toBe(1);
    expect(mNestUtil.utilizationPct).toBeCloseTo(25, 1);
    const mKerf = applyKerfCompensation(mUtilDoc, [mSmall.id], { kerfWidth: 0.00015 });
    expect(mKerf.outerCompensated).toBe(1);
    expect(mKerf.collapsedIds).toHaveLength(0);
  });

  it('Council R9 Blockers & Invariants: UNITSWITCH amplified floor((B-0.5)*200000) & sqrt(B-0.5) zero-drift, G-code zero-Z-lift tab refusal & zero-XY-gap tab span refusal, DOGBONE unit prompts & no-op KERFCOMP selection preservation', () => {
    // 1. UNITSWITCH with shared B = 0.5 mm feeding amplified floor((B - 0.5) * 200000) AND domain-boundary sqrt(B - 0.5)!
    const ampDoc = createBlankDocument('AmpDomain', 'mm');
    const al1 = makeLine(ampDoc, 0, 0, 0.5, 0);
    const al2 = makeLine(ampDoc, 0, 10, 2, 10);
    const al3 = makeLine(ampDoc, 0, 20, 1, 20);
    ampDoc.entities.push(al1, al2, al3);
    ampDoc.parameters = [{ name: 'B', expression: '0.5', value: 0.5 }];
    ampDoc.constraints = [
      { id: 'ab1', category: 'dimensional', kind: 'distance', entityIds: [al1.id], targetValue: 0.5, expression: 'B' },
      { id: 'ab2', category: 'dimensional', kind: 'distance', entityIds: [al2.id], targetValue: 2, expression: '2 + floor((B - 0.5) * 200000)' },
      { id: 'ab3', category: 'dimensional', kind: 'distance', entityIds: [al3.id], targetValue: 1, expression: '1 + sqrt(B - 0.5)' },
    ];
    const ampIn = switchDocumentUnits(ampDoc, 'in', true).doc;
    const ampSolved = solveConstraintsSafe(ampIn);
    expect(ampSolved.converged).toBe(true);
    expect(ampSolved.rolledBack).toBe(false);
    expect(dist((ampSolved.doc.entities[0] as LineEntity).p1, (ampSolved.doc.entities[0] as LineEntity).p2)).toBeCloseTo(0.5 / 25.4, 5);
    expect(dist((ampSolved.doc.entities[1] as LineEntity).p1, (ampSolved.doc.entities[1] as LineEntity).p2)).toBeCloseTo(2 / 25.4, 5);
    expect(dist((ampSolved.doc.entities[2] as LineEntity).p1, (ampSolved.doc.entities[2] as LineEntity).p2)).toBeCloseTo(1 / 25.4, 5);

    // 2. G-code holding tabs with zero emitted Z lift MUST refuse export with explicit error!
    const zLiftDoc = createBlankDocument('ZeroZLift', 'in');
    const r2x1 = makeRectPoly(zLiftDoc, 0, 0, 2, 1, true);
    zLiftDoc.entities.push(r2x1);
    const gcShallow = exportDocumentToGcode(zLiftDoc, [r2x1.id], {
      cutDepth: 0.0005,
      stepDown: 0.025,
      holdingTabs: 2,
      units: 'in',
    });
    expect(gcShallow.error).toBeTruthy();
    expect(gcShallow.gcode).toBe('');

    const gcTinyTabH = exportDocumentToGcode(zLiftDoc, [r2x1.id], {
      cutDepth: 0.1,
      stepDown: 0.05,
      holdingTabs: 2,
      tabHeight: 0.0004,
      units: 'in',
    });
    expect(gcTinyTabH.error).toBeTruthy();
    expect(gcTinyTabH.gcode).toBe('');

    // Disabling tabs (holdingTabs: 0) exports cleanly!
    const gcNoTabs = exportDocumentToGcode(zLiftDoc, [r2x1.id], {
      cutDepth: 0.1,
      stepDown: 0.05,
      holdingTabs: 0,
      units: 'in',
    });
    expect(gcNoTabs.error).toBeUndefined();

    // 3. Zero-XY full-depth separation between tabs MUST NOT count as distinct tabs!
    const sepDoc = createBlankDocument('TabSep', 'in');
    const tiny6 = makeRectPoly(sepDoc, 0.00054, 0.00011, 0.0022, 0.00382, true);
    sepDoc.entities.push(tiny6);
    const gcSixTabs = exportDocumentToGcode(sepDoc, [tiny6.id], {
      cutDepth: 0.1,
      stepDown: 0.05,
      holdingTabs: 6,
      units: 'in',
    });
    expect(gcSixTabs.error).toBeTruthy();
    expect(gcSixTabs.gcode).toBe('');

    // 4. DOGBONE follow-up prompt & completion log include document units; no-op KERFCOMP preserves selection!
    const db0 = startCommand('DOGBONE', zLiftDoc, new Set([r2x1.id]));
    const db1 = handleCommandInput(db0.nextState!, 'TBONE', zLiftDoc, null, 2);
    expect(db1.nextState?.prompt).toContain('(in)');
    const db2 = handleCommandInput(db1.nextState!, '0.125', zLiftDoc, null, 2);
    expect(db2.logs?.[0]).toContain('Ø0.125 in');

    const kcNoop0 = startCommand('KERFCOMP', zLiftDoc, new Set([r2x1.id]));
    const kcNoop1 = handleCommandInput(kcNoop0.nextState!, '100', zLiftDoc, null, 2);
    // 100 in kerf on outer profile still succeeds; test open line -> no-op preserves selection!
    const emptyKerfDoc = createBlankDocument('EmptyKerf', 'in');
    const openL = makeLine(emptyKerfDoc, 0, 0, 1, 0);
    emptyKerfDoc.entities.push(openL);
    const kcEmpty0 = startCommand('KERFCOMP', emptyKerfDoc, new Set([openL.id]));
    const kcEmpty1 = handleCommandInput(kcEmpty0.nextState!, '0.01', emptyKerfDoc, null, 2);
    expect(kcEmpty1.selection).toBeUndefined();
    expect(kcNoop1.logs?.[0]).toContain('(100 in)');
  });

  it('Council R10 Final Polish: normal circle/vertex-near-tab export succeeds, NaN tabHeight refused, coincident profiles cutting away tabs refused, UNITSWITCH angular parameterName & parameter named `floor` & missing parameterName fallback', () => {
    // 1. Normal 100x100 mm square with vertex 0.0002 mm after tab #1 end + standard circle r=10.191243 mm MUST export cleanly!
    const normalTabDoc = createBlankDocument('NormalTabStub', 'mm');
    const sqStub: PolylineEntity = {
      ...makeBaseProps(normalTabDoc),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(52.0002, 0), pt(100, 0), pt(100, 100), pt(0, 100)],
    };
    const circEdge: CadEntity = {
      ...makeBaseProps(normalTabDoc),
      type: 'circle',
      center: pt(250, 50),
      radius: 10.191243,
    };
    normalTabDoc.entities.push(sqStub, circEdge);
    const gcStub = exportDocumentToGcode(normalTabDoc, [sqStub.id], { cutDepth: 3, stepDown: 1, holdingTabs: 4, tabWidth: 4, tabHeight: 1.5 });
    expect(gcStub.error).toBeUndefined();
    const gcCirc = exportDocumentToGcode(normalTabDoc, [circEdge.id], { cutDepth: 3, stepDown: 1, holdingTabs: 4, tabWidth: 4, tabHeight: 1.5 });
    expect(gcCirc.error).toBeUndefined();

    // 2. NaN tabHeight refused when holdingTabs > 0
    const gcNanTab = exportDocumentToGcode(normalTabDoc, [sqStub.id], { cutDepth: 3, stepDown: 1, holdingTabs: 2, tabHeight: Number.NaN });
    expect(gcNanTab.error).toBeTruthy();

    // 3. Coincident closed profiles with offset start corners cutting away each other's holding tabs MUST be refused!
    const coinDoc = createBlankDocument('CoincidentTabs', 'in');
    const c1: PolylineEntity = { ...makeBaseProps(coinDoc), type: 'polyline', closed: true, vertices: [pt(0, 0), pt(1, 0), pt(1, 1), pt(0, 1)] };
    const c2: PolylineEntity = { ...makeBaseProps(coinDoc), type: 'polyline', closed: true, vertices: [pt(1, 0), pt(1, 1), pt(0, 1), pt(0, 0)] };
    coinDoc.entities.push(c1, c2);
    const gcCoin = exportDocumentToGcode(coinDoc, [c1.id, c2.id], { cutDepth: 0.1, stepDown: 0.05, holdingTabs: 2, units: 'in' });
    expect(gcCoin.error).toBeTruthy();
    expect(gcCoin.gcode).toBe('');

    // 4. UNITSWITCH: angular parameterName stays 45 deg, parameter named `floor` works, missing parameterName falls back to scaled targetValue!
    const u10Doc = createBlankDocument('U10Edge', 'mm');
    const angL1 = makeLine(u10Doc, 0, 0, 10, 0);
    const angL2 = makeLine(u10Doc, 0, 0, 10 * Math.cos(Math.PI / 4), 10 * Math.sin(Math.PI / 4));
    const flLine1 = makeLine(u10Doc, 0, 20, 2, 20);
    const flLine2 = makeLine(u10Doc, 0, 30, 1, 30);
    const missLine = makeLine(u10Doc, 0, 40, 25.4, 40);
    u10Doc.entities.push(angL1, angL2, flLine1, flLine2, missLine);
    u10Doc.parameters = [
      { name: 'A', expression: '45', value: 45 },
      { name: 'floor', expression: '0.5', value: 0.5 },
    ];
    u10Doc.constraints = [
      { id: 'fix_a', category: 'geometric', kind: 'fix', entityIds: [angL1.id] },
      { id: 'ang_p', category: 'dimensional', kind: 'angle', entityIds: [angL1.id, angL2.id], parameterName: 'A' },
      { id: 'fl_1', category: 'dimensional', kind: 'distance', entityIds: [flLine1.id], targetValue: 2, expression: '2 + floor((floor - 0.5) * 200000)' },
      { id: 'fl_2', category: 'dimensional', kind: 'distance', entityIds: [flLine2.id], targetValue: 1, expression: '1 + sqrt(floor - 0.5)' },
      { id: 'miss_p', category: 'dimensional', kind: 'distance', entityIds: [missLine.id], parameterName: 'MISSING_PARAM', targetValue: 25.4 },
    ];
    const u10In = switchDocumentUnits(u10Doc, 'in', true).doc;
    expect(u10In.parameters?.find((p) => p.name === 'A')?.value).toBe(45);
    const u10Solved = solveConstraintsSafe(u10In);
    expect(u10Solved.converged).toBe(true);
    expect(u10Solved.rolledBack).toBe(false);
    const resAngL2 = u10Solved.doc.entities[1] as LineEntity;
    const degAfter = (Math.atan2(resAngL2.p2.y - resAngL2.p1.y, resAngL2.p2.x - resAngL2.p1.x) * 180) / Math.PI;
    expect(degAfter).toBeCloseTo(45, 2);
    expect(dist((u10Solved.doc.entities[2] as LineEntity).p1, (u10Solved.doc.entities[2] as LineEntity).p2)).toBeCloseTo(2 / 25.4, 5);
    expect(dist((u10Solved.doc.entities[3] as LineEntity).p1, (u10Solved.doc.entities[3] as LineEntity).p2)).toBeCloseTo(1 / 25.4, 5);
    expect(dist((u10Solved.doc.entities[4] as LineEntity).p1, (u10Solved.doc.entities[4] as LineEntity).p2)).toBeCloseTo(1, 5);
  });
});
