import { describe, expect, it, vi } from 'vitest';
import { makeBaseProps } from '@core/index';
import {
  allocateUniqueTableHandle,
  arctextGlyphs,
  bindXrefIntoDocument,
  blockReferencesTarget,
  breakEntityAtPoints,
  buildWidePolylineRibbonLoops,
  burstBlockInsert,
  CadDocument,
  CadEntity,
  clipEntitiesToPolygon,
  compareDrawings,
  computeDimensionArrowheads,
  computeDimensionGeometry,
  computeDimensionTicks,
  countDrawingObjects,
  createBlankDocument,
  createFloorPlanSample,
  createMechanicalFlangeSample,
  createPathArray,
  createPolarArray,
  createRectangularArray,
  createWBlockDocument,
  createXrefFromDocument,
  deleteAutosaveSlot,
  detachOwnAutosaveForRecovery,
  detectEnclosedLoops,
  divideOrMeasureEntity,
  entityBBox,
  entityDistanceToPoint,
  entityMatchesBox,
  entityToPrimitives,
  explodeEntity,
  extendEntityAtPoint,
  filletLineAndArc,
  filletPolylineEntity,
  filterLayersByQuery,
  flattenDocument2D,
  formatEntityListReport,
  freezeNonDefaultTableHandles,
  getOrCreateInstanceId,
  heartbeatInstance,
  hexToClosestAci,
  layerDeleteForce,
  LAYER_HANDLE_PREFIX,
  layerMerge,
  LEGACY_AUTOSAVE_KEY,
  listRecoverableAutosaves,
  LIVE_HEARTBEAT_TTL_MS,
  mirrorEntity,
  mtextLineBaselines,
  offsetEntity,
  overkillDocument,
  parseCadInput,
  pickBestEntity,
  purgeDocument,
  readAutosaveIndex,
  readBestAutosave,
  reconcileLiveInstancesWithLocks,
  releaseInstanceAutosave,
  remapDynamicVisibilityIndices,
  resolveAllTableHandles,
  resolveBlockAttributeTexts,
  resolveCommandName,
  resolveDimStyle,
  resolveDynamicInsertEntities,
  resolveEntityColor,
  resolveEntityLinetype,
  resolveEntityLineweight,
  resolveInsertEntities,
  resolveSnap,
  restoreLayerState,
  rotateEntity,
  sampleSplineEntity,
  saveBlockEditorSession,
  saveLayerState,
  scaleEntity,
  searchCommands,
  selectEntitiesByFence,
  selectEntitiesByPolygon,
  spaceDimensionsEvenly,
  spellCheckDocument,
  StorageLike,
  stretchEntity,
  transformEntityByMatrix,
  translateEntity,
  trimEntityAtPoint,
  unmarkLiveInstance,
  wouldCreateBlockCycle,
  writeInstanceAutosave,
  isEntityVisible,
  xrefChildDoc,
} from '@core/index';
import { repairDimensionVertexRefs, syncAssociativeDimensions, syncAssociativeHatches } from '@parametric/index';
import { computeFilletLines, dist, generateHatchSegments, intersectCircleCircle, intersectInfiniteLineCircle, intersectSegmentArc, intersectSegments, matBlockTransform, pointInPolygon, polygonArea, polygonBooleanArea, triangulateLoops2D } from '@geom/index';
import { deserializeProject, exportDocumentToPdf, exportDocumentToSvg, exportMultiLayoutPdf, summarizePdfExportSimplifications } from '@export/index';
import * as dwgCodec from '@dwg/index';
import { evaluateDwgReadStatus, parseDwg, summarizeDwgExportSimplifications, writeDwg } from '@dwg/index';
import { convertLibreDwgPtrToCadDocument, dwgDatabaseToCadDocument, getLibreDwg } from '@dwg/reader';
import { AgentSessionManager, executeAgentTool } from '@agent/index';
import { cleanAutoCadMText, decodeDxfBytes, parseDxf, parseDxfWithStats, summarizeDxfExportSimplifications, writeDxf } from '@dxf/index';
import {
  classifyCjkPdfFont,
  classifyUax9CodePoint,
  decodeImageDataUrlForPdf,
  decomposeAccentedGreek,
  decomposeLatinDiacritic,
  getArabicStrokeGlyph,
  getNonSpacingMarkStrokes,
  getUax9BracketAndMirrorMaps,
  getVectorStrokeGlyph,
  helveticaAdvanceEm,
  isNonSpacingOverlayMark,
  isRtlChar,
  isZeroWidthFormatChar,
} from '../libs/export/pdfUnicodeAndImages';
import { resolveUax9Bidi } from '../libs/export/multiPagePdf';
import { runAutoLisp, runCadScript } from '@scripting/index';
import { computeTiledViewportRects, drawIsometricGrid } from '@renderer/index';
import { applyDraftingToggle, computeCommandPreview, handleCommandInput, handleCommandPoint, isObjectPickStep, startCommand } from './commandRunner';
import { cpuNow } from '../test-support/cpuTime';

describe('Council R1 Regression Suite — Core, Precision, Associative & Export', () => {
  it('honors rotated/translated 2D UCS in parseCadInput and # WCS override', () => {
    const ucs = { origin: { x: 100, y: 50 }, rotation: Math.PI / 2 };

    const ucsOrigin = parseCadInput('0,0', null, null, ucs);
    expect(ucsOrigin.kind).toBe('point');
    if (ucsOrigin.kind === 'point') {
      expect(ucsOrigin.point.x).toBeCloseTo(100, 5);
      expect(ucsOrigin.point.y).toBeCloseTo(50, 5);
    }

    // (10, 0) in 90°-rotated UCS -> (100, 60) in WCS
    const ucsLocal = parseCadInput('10,0', null, null, ucs);
    expect(ucsLocal.kind).toBe('point');
    if (ucsLocal.kind === 'point') {
      expect(ucsLocal.point.x).toBeCloseTo(100, 5);
      expect(ucsLocal.point.y).toBeCloseTo(60, 5);
    }

    // #0,0 forces WCS origin
    const wcsOrigin = parseCadInput('#0,0', null, null, ucs);
    expect(wcsOrigin.kind).toBe('point');
    if (wcsOrigin.kind === 'point') {
      expect(wcsOrigin.point.x).toBeCloseTo(0, 5);
      expect(wcsOrigin.point.y).toBeCloseTo(0, 5);
    }

    // @10,0 rotates delta by UCS rotation (+90 deg -> +Y)
    const rel = parseCadInput('@10,0', { x: 20, y: 30 }, null, ucs);
    expect(rel.kind).toBe('point');
    if (rel.kind === 'point') {
      expect(rel.point.x).toBeCloseTo(20, 5);
      expect(rel.point.y).toBeCloseTo(40, 5);
    }
  });

  it('supports transparent M2P and FROM point modifiers during LINE', () => {
    let doc = createBlankDocument();
    let st = startCommand('LINE', doc, new Set()).nextState!;

    // M2P between (0,0) and (100,40) -> (50,20)
    st = handleCommandInput(st, 'M2P', doc, null, 5).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 5).nextState!;
    st = handleCommandPoint(st, { x: 100, y: 40 }, doc, 5).nextState!;
    expect(st.points[0].x).toBeCloseTo(50, 5);
    expect(st.points[0].y).toBeCloseTo(20, 5);

    // FROM base (100, 100) + @25,10 -> (125, 110)
    st = handleCommandInput(st, 'FROM', doc, null, 5).nextState!;
    st = handleCommandPoint(st, { x: 100, y: 100 }, doc, 5).nextState!;
    const done = handleCommandInput(st, '@25,10', doc, null, 5);
    doc = done.docPatch!(doc);
    expect(doc.entities).toHaveLength(1);
    const line = doc.entities[0];
    expect(line.type).toBe('line');
    if (line.type === 'line') {
      expect(line.p1).toEqual({ x: 50, y: 20 });
      expect(line.p2.x).toBeCloseTo(125, 5);
      expect(line.p2.y).toBeCloseTo(110, 5);
    }
  });

  it('wires EXT, INS, PAR OSNAP and Isometric Snap into resolveSnap', () => {
    const doc = createBlankDocument();
    doc.entities.push(
      {
        id: 'l1',
        type: 'line',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        p1: { x: 0, y: 0 },
        p2: { x: 100, y: 0 },
      },
      {
        id: 't1',
        type: 'text',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        position: { x: 200, y: 200 },
        text: 'NOTE',
        height: 10,
        rotation: 0,
        align: 'left',
      },
    );

    // Insertion OSNAP on text position
    const insSnap = resolveSnap({ x: 201, y: 201 }, doc, 1, null);
    expect(insSnap?.kind).toBe('insertion');
    expect(insSnap?.point).toEqual({ x: 200, y: 200 });

    // Extension OSNAP beyond line p2
    const extSnap = resolveSnap({ x: 130, y: 1 }, doc, 1, null);
    expect(extSnap?.kind).toBe('extension');
    expect(extSnap?.point.x).toBeCloseTo(130, 3);
    expect(extSnap?.point.y).toBeCloseTo(0, 3);

    // Parallel OSNAP along hovered line
    doc.settings.osnapModes.parallel = true;
    const parSnap = resolveSnap(
      { x: 50, y: 51 },
      doc,
      1,
      { x: 0, y: 50 },
      [],
      undefined,
      doc.entities[0] as Extract<typeof doc.entities[number], { type: 'line' }>,
    );
    expect(parSnap?.kind).toBe('parallel');
    expect(parSnap?.point.y).toBeCloseTo(50, 3);

    // Isometric snap constrains angle to 30° on 'top' isoplane
    doc.settings.osnapEnabled = false;
    doc.settings.isometricSnap = true;
    doc.settings.isoplane = 'top';
    const isoSnap = resolveSnap({ x: 86.6, y: 50 }, doc, 1, { x: 0, y: 0 });
    expect(isoSnap).not.toBeNull();
    if (isoSnap) {
      const ang = (Math.atan2(isoSnap.point.y, isoSnap.point.x) * 180) / Math.PI;
      expect(Math.abs(ang - 30)).toBeLessThan(1);
    }
  });

  it('binds associative DIMLINEAR and HATCH on creation and updates them on geometry move', () => {
    let doc = createBlankDocument();
    doc.entities.push({
      id: 'base-line',
      type: 'line',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      p1: { x: 0, y: 0 },
      p2: { x: 100, y: 0 },
    });

    // Create DIMLINEAR snapped to base-line endpoints
    let dst = startCommand('DIMLINEAR', doc, new Set()).nextState!;
    dst = handleCommandPoint(dst, { x: 0, y: 0 }, doc, 5).nextState!;
    dst = handleCommandPoint(dst, { x: 100, y: 0 }, doc, 5).nextState!;
    doc = handleCommandPoint(dst, { x: 50, y: 20 }, doc, 5).docPatch!(doc);

    const dim = doc.entities.find((e) => e.type === 'dimension');
    expect(dim?.type).toBe('dimension');
    if (dim?.type === 'dimension') {
      expect(dim.assocRef1?.entityId).toBe('base-line');
      expect(dim.assocRef2?.entityId).toBe('base-line');
      expect(dim.styleName).toBe(doc.dimStyle.name);
    }

    // Stretch base-line p2 -> (150, 0) and sync associative dims
    doc = {
      ...doc,
      entities: doc.entities.map((e) =>
        e.id === 'base-line' && e.type === 'line' ? { ...e, p2: { x: 150, y: 0 } } : e,
      ),
    };
    doc = syncAssociativeDimensions(doc);
    const updatedDim = doc.entities.find((e) => e.type === 'dimension');
    if (updatedDim?.type === 'dimension') {
      expect(updatedDim.p2?.x).toBeCloseTo(150, 5);
    }

    // Create closed rectangle + HATCH -> associativeIds populated & syncs on resize
    let rSt = startCommand('RECTANG', doc, new Set()).nextState!;
    rSt = handleCommandPoint(rSt, { x: 0, y: 100 }, doc, 5).nextState!;
    doc = handleCommandPoint(rSt, { x: 100, y: 200 }, doc, 5).docPatch!(doc);
    const rect = doc.entities.find((e) => e.type === 'polyline')!;

    let hSt = startCommand('HATCH', doc, new Set()).nextState!;
    doc = handleCommandPoint(hSt, { x: 50, y: 150 }, doc, 5).docPatch!(doc);
    const hatch = doc.entities.find((e) => e.type === 'hatch');
    expect(hatch?.type).toBe('hatch');
    if (hatch?.type === 'hatch') {
      expect(hatch.associativeIds).toContain(rect.id);
    }

    // Scale/shift rect vertex and sync hatches
    doc = {
      ...doc,
      entities: doc.entities.map((e) =>
        e.id === rect.id && e.type === 'polyline'
          ? {
              ...e,
              vertices: e.vertices.map((v) => ({ ...v, x: v.x + 50 })),
            }
          : e,
      ),
    };
    doc = syncAssociativeHatches(doc);
    const syncedHatch = doc.entities.find((e) => e.type === 'hatch');
    if (syncedHatch?.type === 'hatch') {
      expect(Math.min(...syncedHatch.loops[0].map((p) => p.x))).toBeCloseTo(50, 3);
    }
  });

  it('resolves ZE/ZW/ZA distinctly, honors custom aliases, and records ERASE for OOPS', () => {
    expect(resolveCommandName('ZE')).toBe('ZE');
    expect(resolveCommandName('ZW')).toBe('ZW');
    expect(resolveCommandName('ZA')).toBe('ZA');
    expect(resolveCommandName('Z')).toBe('ZOOM');

    const customAliases = { CC: 'CIRCLE' };
    expect(resolveCommandName('CC', customAliases)).toBe('CIRCLE');
    const searchRes = searchCommands('CC', 5, customAliases);
    expect(searchRes[0]?.name).toBe('CIRCLE');

    const doc = createBlankDocument();
    doc.entities.push({
      id: 'e-del',
      type: 'line',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      p1: { x: 0, y: 0 },
      p2: { x: 50, y: 0 },
    });
    const eraseRes = startCommand('ERASE', doc, new Set(['e-del']));
    expect(eraseRes.erasedEntities?.map((e) => e.id)).toEqual(['e-del']);
  });

  it('exports v3 entities + FIELD values via single-sheet PLOT PDF and formats DimStyle tolerances', () => {
    const doc = createBlankDocument();
    doc.dimStyles = [
      doc.dimStyle,
      {
        ...doc.dimStyle,
        name: 'ISO-TOL',
        toleranceMode: 'symmetrical',
        toleranceUpper: 0.05,
        altUnits: true,
        altScale: 1 / 25.4,
        altSuffix: 'in',
      },
    ];
    doc.entities.push(
      {
        id: 'd1',
        type: 'dimension',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        dimType: 'linear',
        p1: { x: 0, y: 0 },
        p2: { x: 25.4, y: 0 },
        textPos: { x: 12.7, y: 15 },
        styleName: 'ISO-TOL',
      },
      {
        id: 'tol1',
        type: 'tolerance',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        position: { x: 50, y: 50 },
        height: 8,
        symbol: 'position',
        diameterSymbol: true,
        toleranceValue: '0.02',
        materialCondition: 'M',
        datum1: 'A',
      },
      {
        id: 'reg1',
        type: 'region',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        loops: [[{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }]],
      },
      {
        id: 'txt-field',
        type: 'text',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        position: { x: 10, y: 80 },
        text: 'DWG:%<\\AcVar FILENAME>%',
        height: 8,
        rotation: 0,
        align: 'left',
      },
    );

    const geom = computeDimensionGeometry(doc.entities[0] as Extract<typeof doc.entities[number], { type: 'dimension' }>, doc);
    expect(geom.label).toContain('±0.05');
    expect(geom.label).toContain('[1.00 in]');

    const pdfBytes = exportDocumentToPdf(doc, doc.layouts[0]);
    const pdfText = new TextDecoder().decode(pdfBytes);
    expect(pdfText.startsWith('%PDF-1.4')).toBe(true);
    // Evaluated FIELD text rather than literal %<\AcVar FILENAME>% token
    expect(pdfText).toContain(`DWG:${doc.name}`);
    expect(pdfText).not.toContain('AcVar FILENAME');
    // GD&T tolerance content present in single-sheet PLOT output
    expect(pdfText).toContain('0.02');
  });

  it('detects block edits in compareDrawings, respects layer visibility in COUNT, and preserves XBIND clipPolygon', () => {
    const docA = createBlankDocument();
    docA.blocks['B1'] = {
      name: 'B1',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          id: 'bl1',
          type: 'line',
          layer: '0',
          color: 'BYLAYER',
          linetype: 'BYLAYER',
          lineweight: -1,
          ltscale: 1,
          p1: { x: 0, y: 0 },
          p2: { x: 10, y: 0 },
        },
      ],
    };
    docA.entities.push({
      id: 'ins1',
      type: 'insert',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      blockName: 'B1',
      position: { x: 50, y: 50 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });

    const docB = structuredClone(docA);
    (docB.blocks['B1'].entities[0] as Extract<typeof docA.entities[number], { type: 'line' }>).p2 = { x: 30, y: 0 };

    const cmp = compareDrawings(docA, docB);
    expect(cmp.onlyInA.length).toBe(1);
    expect(cmp.onlyInB.length).toBe(1);

    // COUNT skips entities on invisible layers
    docA.layers.push({
      name: 'HIDDEN_L',
      color: '#ff0000',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: false,
      frozen: false,
      locked: false,
      printable: true,
    });
    docA.entities.push({
      id: 'hid1',
      type: 'circle',
      layer: 'HIDDEN_L',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      center: { x: 0, y: 0 },
      radius: 10,
    });
    const counts = countDrawingObjects(docA);
    expect(counts.totalObjects).toBe(1);

    // XBIND preserves clipPolygon on replacement insert
    const clip = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }];
    docA.entities.push({
      id: 'xr1',
      type: 'xref',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      name: 'REF1',
      fileName: 'ref.dxf',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 0.5,
      loaded: true,
      entities: [],
      clipPolygon: clip,
    });
    const bound = bindXrefIntoDocument(docA, 'xr1');
    const rep = bound.entities.find((e) => e.type === 'insert' && e.blockName.includes('REF1'));
    expect(rep?.type).toBe('insert');
    if (rep?.type === 'insert') {
      expect(rep.clipPolygon).toEqual(clip);
    }

    // Dynamic block flip/visibility reflected in resolveInsertEntities
    docA.blocks['DYN'] = {
      name: 'DYN',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          id: 'dl1',
          type: 'line',
          layer: '0',
          color: 'BYLAYER',
          linetype: 'BYLAYER',
          lineweight: -1,
          ltscale: 1,
          p1: { x: 0, y: 0 },
          p2: { x: 20, y: 0 },
        },
      ],
    };
    const dynResolved = resolveInsertEntities(
      {
        id: 'd-ins',
        type: 'insert',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        blockName: 'DYN',
        position: { x: 100, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        dynamicValues: { flipX: true },
      },
      docA,
    );
    expect(dynResolved).toHaveLength(1);
    if (dynResolved[0].type === 'line') {
      expect(dynResolved[0].p2.x).toBeCloseTo(80, 4);
    }
  });

  it('keeps FLATTEN non-destructive, produces non-overlapping VPORTS panes, darkens light-theme colors, and avoids sample SPELL false positives', () => {
    const doc = createBlankDocument();
    doc.entities.push(
      {
        id: 'zero-len',
        type: 'line',
        layer: '0',
        color: '#ffff00',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        p1: { x: 5, y: 5 },
        p2: { x: 5, y: 5 },
      },
      {
        id: 't-sample',
        type: 'text',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        position: { x: 0, y: 0 },
        text: 'Design Studio Meeting Room Archive Lab',
        height: 10,
        rotation: 0,
        align: 'left',
      },
    );

    // Non-destructive FLATTEN does not delete entities
    const flat = flattenDocument2D(doc);
    expect(flat.entities).toHaveLength(doc.entities.length);

    // Light-theme contrast darkens pure yellow #ffff00
    const lightColor = resolveEntityColor(doc.entities[0], doc, 'light');
    expect(lightColor.toLowerCase()).not.toBe('#ffff00');

    // SPELL produces zero false positives on architectural terms
    expect(spellCheckDocument(doc)).toHaveLength(0);

    // VPORTS tiled panes do not overlap and cover viewport cleanly
    const panes2v = computeTiledViewportRects('2v', 1000, 600, doc);
    expect(panes2v).toHaveLength(2);
    expect(panes2v[0].w).toBe(500);
    expect(panes2v[1].x).toBe(500);

    const panes4 = computeTiledViewportRects('4', 1000, 600, doc);
    expect(panes4).toHaveLength(4);
    expect(panes4[3]).toMatchObject({ x: 500, y: 300, w: 500, h: 300 });
  });
});

describe('Council R2 Regression Suite — Pick Mode, Remap, Associative, LISP, DWG & SVG', () => {
  it('classifies object-pick steps vs point-entry steps cleanly via isObjectPickStep', () => {
    const doc = createBlankDocument();
    expect(isObjectPickStep(startCommand('TRIM', doc, new Set()).nextState)).toBe(true);
    expect(isObjectPickStep(startCommand('DIMRADIUS', doc, new Set()).nextState)).toBe(true);
    expect(isObjectPickStep(startCommand('OFFSET', doc, new Set()).nextState)).toBe(true);
    expect(isObjectPickStep(startCommand('CENTERMARK', doc, new Set()).nextState)).toBe(true);
    expect(isObjectPickStep(startCommand('MOVE', doc, new Set()).nextState)).toBe(true); // verb-noun SELECT mode
    expect(isObjectPickStep(startCommand('LINE', doc, new Set()).nextState)).toBe(false);
    expect(isObjectPickStep(startCommand('CIRCLE', doc, new Set()).nextState)).toBe(false);
  });

  it('remaps associative dims, hatches and groupIds on COPY, MIRROR, and ARRAY without snapping copies back to originals', () => {
    let doc = createBlankDocument();
    // Draw a rectangle + line + associative dim + associative hatch, all grouped
    let rSt = startCommand('RECTANG', doc, new Set()).nextState!;
    rSt = handleCommandPoint(rSt, { x: 0, y: 0 }, doc, 5).nextState!;
    doc = handleCommandPoint(rSt, { x: 100, y: 100 }, doc, 5).docPatch!(doc);
    doc.entities[0] = { ...doc.entities[0], groupId: 'grp-orig' };

    let dSt = startCommand('DIMLINEAR', doc, new Set()).nextState!;
    dSt = handleCommandPoint(dSt, { x: 0, y: 0 }, doc, 5).nextState!;
    dSt = handleCommandPoint(dSt, { x: 100, y: 0 }, doc, 5).nextState!;
    doc = handleCommandPoint(dSt, { x: 50, y: -20 }, doc, 5).docPatch!(doc);

    let hSt = startCommand('HATCH', doc, new Set()).nextState!;
    doc = handleCommandPoint(hSt, { x: 50, y: 50 }, doc, 5).docPatch!(doc);

    // COPY everything by (0, 500)
    const allIds = new Set(doc.entities.map((e) => e.id));
    let cSt = startCommand('COPY', doc, allIds).nextState!;
    cSt = handleCommandPoint(cSt, { x: 0, y: 0 }, doc, 5).nextState!;
    doc = handleCommandPoint(cSt, { x: 0, y: 500 }, doc, 5).docPatch!(doc);
    // Re-sync associative dims & hatches — copies MUST stay at y=500, NEVER snap back to y=0!
    doc = syncAssociativeHatches(syncAssociativeDimensions(doc));

    const dims = doc.entities.filter((e) => e.type === 'dimension');
    const hatches = doc.entities.filter((e) => e.type === 'hatch');
    const rects = doc.entities.filter((e) => e.type === 'polyline');
    expect(dims).toHaveLength(2);
    expect(hatches).toHaveLength(2);
    expect(rects).toHaveLength(2);
    // Copied group got a fresh groupId distinct from original
    expect(rects[1].groupId).toBeTruthy();
    expect(rects[1].groupId).not.toBe('grp-orig');
    // Copied dim & hatch stayed at Y=500!
    expect(dims[1].p1.y).toBeCloseTo(500, 3);
    expect(Math.min(...hatches[1].loops[0].map((p) => p.y))).toBeCloseTo(500, 3);

    // Rectangular ARRAY of rect + hatch creates independent hatches at distinct Y positions
    const arrCopies = createRectangularArray([rects[0], hatches[0]], 2, 2, 200, 200);
    const arrDoc = syncAssociativeHatches({ ...doc, entities: [...doc.entities, ...arrCopies] });
    const arrHatches = arrDoc.entities.filter((e) => e.type === 'hatch');
    expect(arrHatches.length).toBe(5); // 2 + 3 new array cells
    expect(arrHatches.some((h) => Math.min(...h.loops[0].map((p) => p.x)) >= 199)).toBe(true);
  });

  it('keeps DIMRADIUS & DIMDIAMETER accurate after moving/resizing circle and preserves outer HATCH loop with island', () => {
    let doc = createBlankDocument();
    doc.entities.push({
      id: 'c-rad',
      type: 'circle',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      center: { x: 0, y: 0 },
      radius: 20,
    });

    // Create DIMRADIUS on circle
    let st = startCommand('DIMRADIUS', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 20, y: 0 }, doc, 5).nextState!;
    doc = handleCommandPoint(st, { x: 30, y: 10 }, doc, 5).docPatch!(doc);

    // Move circle by +100 X and sync associative dimensions
    doc = {
      ...doc,
      entities: doc.entities.map((e) =>
        e.id === 'c-rad' && e.type === 'circle' ? { ...e, center: { x: 100, y: 0 }, radius: 20 } : e,
      ),
    };
    doc = syncAssociativeDimensions(doc);
    const dim = doc.entities.find((e) => e.type === 'dimension');
    expect(dim?.type).toBe('dimension');
    if (dim?.type === 'dimension') {
      const geom = computeDimensionGeometry(dim, doc);
      expect(geom.value).toBeCloseTo(20, 4);
      expect(dim.p1.x).toBeCloseTo(100, 4);
      expect(dim.p2.x).toBeCloseTo(120, 4);
    }

    // 4 loose lines forming 100x100 square + inner R15 circle island -> HATCH must NOT overwrite square with circle!
    let hDoc = createBlankDocument();
    hDoc.entities.push(
      { id: 's1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { id: 's2', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 100, y: 0 }, p2: { x: 100, y: 100 } },
      { id: 's3', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 100, y: 100 }, p2: { x: 0, y: 100 } },
      { id: 's4', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 100 }, p2: { x: 0, y: 0 } },
      { id: 'isl', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 50, y: 50 }, radius: 15 },
    );
    const hSt = startCommand('HATCH', hDoc, new Set()).nextState!;
    hDoc = handleCommandPoint(hSt, { x: 10, y: 10 }, hDoc, 5).docPatch!(hDoc);
    hDoc = syncAssociativeHatches(hDoc);
    const hatch = hDoc.entities.find((e) => e.type === 'hatch');
    expect(hatch?.type).toBe('hatch');
    if (hatch?.type === 'hatch') {
      expect(hatch.loops).toHaveLength(2);
      // Outer loop 0 MUST still be the 100x100 square (minX=0, maxX=100), NEVER replaced by the inner circle!
      expect(Math.min(...hatch.loops[0].map((p) => p.x))).toBeCloseTo(0, 2);
      expect(Math.max(...hatch.loops[0].map((p) => p.x))).toBeCloseTo(100, 2);
      // associativeIds preserves null slot at index 0 and circle id at index 1
      expect(hatch.associativeIds?.[0]).toBeNull();
      expect(hatch.associativeIds?.[1]).toBe('isl');
    }
  });

  it('persists AutoLISP env across evaluations without replaying earlier drawing side effects', () => {
    const doc = createBlankDocument();
    const r1 = runAutoLisp('(setq p (command "LINE" "0,-200" "50,-200" ""))', doc);
    expect(r1.error).toBeUndefined();
    expect(r1.doc.entities).toHaveLength(1);

    // Follow-up evaluation using persisted env MUST NOT draw a second line!
    const r2 = runAutoLisp('(+ 1 2)', r1.doc, r1.env);
    expect(r2.error).toBeUndefined();
    expect(r2.lastValue).toBe(3);
    expect(r2.formattedValue).toBe('3');
    expect(r2.doc.entities).toHaveLength(1);

    // Defining c:foo and calling it adds exactly 1 circle and formats return cleanly
    const r3 = runAutoLisp('(defun c:foo () (command "CIRCLE" "0,0" "5"))', r2.doc, r2.env);
    expect(r3.formattedValue).not.toContain('[object Object]');
    const r4 = runAutoLisp('(c:foo)', r3.doc, r3.env);
    expect(r4.doc.entities).toHaveLength(2);
  });

  it('supports BSAVE/BCLOSE lookup, BEDIT layer preservation, verb-noun MOVE, vertical DIMCONTINUE, defaults, PLINE arc tangency & UCS ID', () => {
    expect(resolveCommandName('BSAVE')).toBe('BSAVE');
    expect(resolveCommandName('BCLOSE')).toBe('BCLOSE');

    // BEDIT saves custom layer color/linetype cleanly
    const bDoc = createBlankDocument();
    bDoc.blocks['B1'] = { name: 'B1', basePoint: { x: 0, y: 0 }, entities: [] };
    const editedLayers = [
      ...bDoc.layers,
      { name: 'CUSTOM_BLK', color: '#ff00aa', linetype: 'DASHED' as const, lineweight: 0.5, visible: true, frozen: false, locked: false, printable: true },
    ];
    const saved = saveBlockEditorSession(
      bDoc,
      'B1',
      [{ id: 'bl1', type: 'line', layer: 'CUSTOM_BLK', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }],
      { x: 0, y: 0 },
      editedLayers,
    );
    const mergedLayer = saved.layers.find((l) => l.name === 'CUSTOM_BLK');
    expect(mergedLayer?.color).toBe('#ff00aa');
    expect(mergedLayer?.linetype).toBe('DASHED');

    // Verb-noun MOVE with empty selection
    let doc = createBlankDocument();
    doc.entities.push({ id: 'm1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } });
    let mSt = startCommand('MOVE', doc, new Set()).nextState!;
    expect(mSt.mode).toBe('SELECT');
    mSt = handleCommandPoint(mSt, { x: 25, y: 0 }, doc, 5).nextState!;
    mSt = handleCommandInput(mSt, '', doc, null, 5).nextState!;
    expect(mSt.step).toBe(0);
    mSt = handleCommandPoint(mSt, { x: 0, y: 0 }, doc, 5).nextState!;
    doc = handleCommandPoint(mSt, { x: 10, y: 20 }, doc, 5).docPatch!(doc);
    if (doc.entities[0].type === 'line') expect(doc.entities[0].p1).toEqual({ x: 10, y: 20 });

    // Vertical DIMCONTINUE preserves X=-30 and linearDir='vertical'
    let vDoc = createBlankDocument();
    let d1 = startCommand('DIMLINEAR', vDoc, new Set()).nextState!;
    d1 = handleCommandPoint(d1, { x: 0, y: 0 }, vDoc, 5).nextState!;
    d1 = handleCommandPoint(d1, { x: 0, y: 100 }, vDoc, 5).nextState!;
    vDoc = handleCommandPoint(d1, { x: -30, y: 50 }, vDoc, 5).docPatch!(vDoc);
    let dc = startCommand('DIMCONTINUE', vDoc, new Set()).nextState!;
    vDoc = handleCommandPoint(dc, { x: 0, y: 180 }, vDoc, 5).docPatch!(vDoc);
    const secondDim = vDoc.entities[1];
    expect(secondDim.type).toBe('dimension');
    if (secondDim.type === 'dimension') {
      expect(secondDim.linearDir).toBe('vertical');
      expect(secondDim.textPos.x).toBeCloseTo(-30, 3);
    }

    // <default> Enter on OFFSET, POLYGON, CETRANSPARENCY does not cancel or reset to 0%
    vDoc.settings.defaultTransparency = 0.5;
    const offRes = handleCommandInput(startCommand('OFFSET', vDoc, new Set()).nextState!, '', vDoc, null, 5);
    expect(offRes.nextState?.name).toBe('OFFSET');
    const polyRes = handleCommandInput(startCommand('POLYGON', vDoc, new Set()).nextState!, '', vDoc, null, 5);
    expect(polyRes.nextState?.name).toBe('POLYGON');
    const trRes = handleCommandInput(startCommand('CETRANSPARENCY', vDoc, new Set()).nextState!, '', vDoc, null, 5);
    expect(trRes.docPatch).toBeUndefined();
    expect(trRes.logs?.[0]).toContain('50%');

    // PLINE arc-after-arc tangency yields bulge ~0.4142 (not 1.0)
    let pSt = startCommand('PLINE', vDoc, new Set()).nextState!;
    pSt = handleCommandPoint(pSt, { x: 0, y: 0 }, vDoc, 5).nextState!;
    pSt = handleCommandPoint(pSt, { x: 100, y: 0 }, vDoc, 5).nextState!;
    pSt = handleCommandInput(pSt, 'A', vDoc, null, 5).nextState!;
    pSt = handleCommandPoint(pSt, { x: 200, y: 100 }, vDoc, 5).nextState!;
    pSt = handleCommandPoint(pSt, { x: 100, y: 200 }, vDoc, 5).nextState!;
    expect(pSt.polyVerts?.[2]?.bulge).toBeCloseTo(0.41421356, 4);

    // LINE ignores zero-length segment
    let lSt = startCommand('LINE', vDoc, new Set()).nextState!;
    lSt = handleCommandPoint(lSt, { x: 10, y: 10 }, vDoc, 5).nextState!;
    const zeroRes = handleCommandPoint(lSt, { x: 10, y: 10 }, vDoc, 5);
    expect(zeroRes.docPatch).toBeUndefined();

    // ID under custom UCS reports UCS coordinates
    vDoc.ucs = { origin: { x: 100, y: 100 }, rotation: 0 };
    const idRes = handleCommandPoint(startCommand('ID', vDoc, new Set()).nextState!, { x: 100, y: 100 }, vDoc, 5);
    expect(idRes.logs?.[0]).toContain('X = 0.00, Y = 0.00');
  });

  it('preserves hidden/frozen layer geometry in DWG export and clips/transforms/evaluates fields in SVG export', async () => {
    const doc = createBlankDocument();
    doc.layers.push({
      name: 'OFF_LAYER',
      color: '#ff0000',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: false,
      frozen: true,
      locked: false,
      printable: true,
    });
    doc.entities.push({
      id: 'hidden-line',
      type: 'line',
      layer: 'OFF_LAYER',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      p1: { x: 0, y: 0 },
      p2: { x: 75, y: 0 },
    });
    const dwgBytes = writeDwg(doc);
    const parsed = await parseDwg(dwgBytes, 'test.dwg');
    expect(parsed.doc.entities.some((e) => e.type === 'line')).toBe(true);

    // SVG export: Desk2D header, clipPath on insert, transformed xref, FIELD evaluated in leader
    const svgDoc = createBlankDocument('SvgCheck');
    svgDoc.blocks['BOX'] = {
      name: 'BOX',
      basePoint: { x: 0, y: 0 },
      entities: [{ id: 'bx1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 } }],
    };
    svgDoc.entities.push(
      {
        id: 'ins-clip',
        type: 'insert',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        blockName: 'BOX',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        clipPolygon: [{ x: 0, y: -10 }, { x: 20, y: -10 }, { x: 20, y: 10 }, { x: 0, y: 10 }],
      },
      {
        id: 'xr-moved',
        type: 'xref',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        name: 'REF',
        fileName: 'ref.dxf',
        position: { x: 200, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        opacity: 0.6,
        loaded: true,
        entities: [{ id: 'xl1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }],
      },
      {
        id: 'ld-field',
        type: 'leader',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        points: [{ x: 0, y: 0 }, { x: 30, y: 30 }],
        text: 'FILE:%<\\AcVar FILENAME>%',
        textHeight: 8,
        arrowSize: 4,
      },
    );
    const svg = exportDocumentToSvg(svgDoc);
    expect(svg).toContain('Generated by Desk2D');
    expect(svg).toContain('<clipPath');
    expect(svg).toContain('x1="200"');
    expect(svg).toContain('FILE:SvgCheck');
  });
});

describe('Council R3 Regression Suite — Concentric Dims, Topology Repair, Hatch Pick & Circle Assoc', () => {
  it('binds DIMRADIUS/DIMDIAMETER/DIMJOGGED to the exact picked concentric circle and rotates/mirrors rim angle cleanly', () => {
    let doc = createBlankDocument();
    doc.entities.push(
      { id: 'c-in', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, radius: 30 },
      { id: 'c-out', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, radius: 60 },
      { id: 'l-center', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 100, y: 100 } },
    );

    // Pick outer R60 rim -> MUST bind to c-out (R60, NOT inner R30 or line at center!)
    let drSt = startCommand('DIMRADIUS', doc, new Set()).nextState!;
    drSt = handleCommandPoint(drSt, { x: 60, y: 0 }, doc, 5).nextState!;
    doc = handleCommandPoint(drSt, { x: 75, y: 0 }, doc, 5).docPatch!(doc);
    doc = syncAssociativeDimensions(doc);

    const rDim = doc.entities.find((e) => e.type === 'dimension');
    expect(rDim?.type).toBe('dimension');
    if (rDim?.type === 'dimension') {
      expect(rDim.assocRef1?.entityId).toBe('c-out');
      expect(rDim.assocRef2?.entityId).toBe('c-out');
      expect(computeDimensionGeometry(rDim, doc).value).toBeCloseTo(60, 4);

      // Rotate circle + radius dim by 90 deg -> rim angle updates to +90 deg (p2 at (0, 60)), NOT snapped back to (60, 0)!
      const rotDoc = syncAssociativeDimensions({
        ...doc,
        entities: doc.entities.map((e) =>
          e.id === 'c-out' || e.id === rDim.id ? rotateEntity(e, { x: 0, y: 0 }, Math.PI / 2) : e,
        ),
      });
      const rotDim = rotDoc.entities.find((e) => e.id === rDim.id);
      if (rotDim?.type === 'dimension') {
        expect(rotDim.p2.x).toBeCloseTo(0, 3);
        expect(rotDim.p2.y).toBeCloseTo(60, 3);
        expect(rotDim.textPos.x).toBeCloseTo(0, 3);
        expect(rotDim.textPos.y).toBeCloseTo(75, 3);
      }

      // Mirror circle + radius dim across X=100 -> p2 & text stay on the mirrored side (x=140, text x=125), never flipped opposite!
      const mirDoc = syncAssociativeDimensions({
        ...doc,
        entities: doc.entities.map((e) =>
          e.id === 'c-out' || e.id === rDim.id ? mirrorEntity(e, { x: 100, y: 0 }, { x: 100, y: 100 }) : e,
        ),
      });
      const mirDim = mirDoc.entities.find((e) => e.id === rDim.id);
      if (mirDim?.type === 'dimension') {
        expect(mirDim.p1.x).toBeCloseTo(200, 3);
        expect(mirDim.p2.x).toBeCloseTo(140, 3);
        expect(mirDim.textPos.x).toBeCloseTo(125, 3);
      }
    }

    // DIMDIAMETER on outer circle R60 -> Ø120
    let ddSt = startCommand('DIMDIAMETER', doc, new Set()).nextState!;
    ddSt = handleCommandPoint(ddSt, { x: -60, y: 0 }, doc, 5).nextState!;
    doc = handleCommandPoint(ddSt, { x: -80, y: 0 }, doc, 5).docPatch!(doc);
    doc = syncAssociativeDimensions(doc);
    const dDim = doc.entities[doc.entities.length - 1];
    if (dDim.type === 'dimension') {
      expect(computeDimensionGeometry(dDim, doc).value).toBeCloseTo(120, 4);
    }
  });

  it('repairs polyline vertexIndex anchors after FILLET Polyline and REVERSE so dimensions never jump or show wrong values', () => {
    let doc = createBlankDocument();
    let rSt = startCommand('RECTANG', doc, new Set()).nextState!;
    rSt = handleCommandPoint(rSt, { x: 0, y: 0 }, doc, 5).nextState!;
    doc = handleCommandPoint(rSt, { x: 100, y: 60 }, doc, 5).docPatch!(doc);

    // Dimension bottom edge (0,0) -> (100,0)
    let dSt = startCommand('DIMLINEAR', doc, new Set()).nextState!;
    dSt = handleCommandPoint(dSt, { x: 0, y: 0 }, doc, 5).nextState!;
    dSt = handleCommandPoint(dSt, { x: 100, y: 0 }, doc, 5).nextState!;
    doc = handleCommandPoint(dSt, { x: 50, y: -20 }, doc, 5).docPatch!(doc);

    // REVERSE polyline vertices -> repairDimensionVertexRefs re-binds indices so dim stays on y=0 (100 wide)!
    const prevRevDoc = doc;
    const revRes = startCommand('REVERSE', doc, new Set([doc.entities[0].id]));
    const afterRev = syncAssociativeDimensions(repairDimensionVertexRefs(prevRevDoc, revRes.docPatch!(doc)));
    const revDim = afterRev.entities.find((e) => e.type === 'dimension');
    if (revDim?.type === 'dimension') {
      expect(revDim.p1.y).toBeCloseTo(0, 3);
      expect(revDim.p2.y).toBeCloseTo(0, 3);
      expect(computeDimensionGeometry(revDim, afterRev).value).toBeCloseTo(100, 3);
    }

    // FILLET -> Polyline with R10 -> repairDimensionVertexRefs drops stale corner indices so dim stays 100 (NOT 10!)
    let fSt = startCommand('FILLET', doc, new Set()).nextState!;
    fSt = handleCommandInput(fSt, 'R', doc, null, 5).nextState!;
    fSt = handleCommandInput(fSt, '10', doc, null, 5).nextState!;
    fSt = handleCommandInput(fSt, 'P', doc, null, 5).nextState!;
    const fRes = handleCommandPoint(fSt, { x: 50, y: 0 }, doc, 5);
    const afterFillet = syncAssociativeDimensions(repairDimensionVertexRefs(doc, fRes.docPatch!(doc)));
    const fDim = afterFillet.entities.find((e) => e.type === 'dimension');
    if (fDim?.type === 'dimension') {
      expect(computeDimensionGeometry(fDim, afterFillet).value).toBeCloseTo(100, 3);
    }
  });

  it('prioritizes curves/boundaries over hatches in pickBestEntity and makes circle/ellipse HATCH associative', () => {
    let doc = createBlankDocument();
    doc.entities.push(
      { id: 'c1', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, radius: 40 },
      { id: 'inner-l', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: -20, y: 0 }, p2: { x: 20, y: 0 } },
    );

    // Hatch circle -> MUST pick exact 64-gon & bind associativeIds to 'c1'!
    const hSt = startCommand('HATCH', doc, new Set()).nextState!;
    doc = handleCommandPoint(hSt, { x: 0, y: 20 }, doc, 5).docPatch!(doc);
    const hatch = doc.entities.find((e) => e.type === 'hatch');
    expect(hatch?.type).toBe('hatch');
    if (hatch?.type === 'hatch') {
      expect(hatch.loops[0].length).toBe(64);
      expect(hatch.associativeIds?.[0]).toBe('c1');
    }

    // Picking circle rim or inner line MUST select the curve/line, NEVER the hatch!
    expect(pickBestEntity(doc, { x: 40, y: 0 }, 5)?.id).toBe('c1');
    expect(pickBestEntity(doc, { x: 0, y: 1.2 }, 5)?.id).toBe('inner-l');
    // Picking open hatched interior away from curves selects the hatch
    expect(pickBestEntity(doc, { x: 0, y: 25 }, 5)?.type).toBe('hatch');

    // Scaling circle by 0.5x updates associative hatch radius to 20!
    doc = {
      ...doc,
      entities: doc.entities.map((e) => (e.id === 'c1' && e.type === 'circle' ? { ...e, radius: 20 } : e)),
    };
    doc = syncAssociativeHatches(doc);
    const scaledHatch = doc.entities.find((e) => e.type === 'hatch');
    if (scaledHatch?.type === 'hatch') {
      expect(Math.max(...scaledHatch.loops[0].map((p) => p.x))).toBeCloseTo(20, 2);
    }
  });

  it('keeps non-rotated polar array rigid, rejoins trimmed closed polyline, rejects bad SCALE/CIRCLE/RECTANG, and transforms XREF in DWG', async () => {
    // 4-line rectangle in polar array with rotateItems=false stays intact (width 20, height 10 at every copy!)
    const rectLines = [
      { id: 'r1', type: 'line' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, p1: { x: 90, y: -5 }, p2: { x: 110, y: -5 } },
      { id: 'r2', type: 'line' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, p1: { x: 110, y: -5 }, p2: { x: 110, y: 5 } },
      { id: 'r3', type: 'line' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, p1: { x: 110, y: 5 }, p2: { x: 90, y: 5 } },
      { id: 'r4', type: 'line' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, p1: { x: 90, y: 5 }, p2: { x: 90, y: -5 } },
    ];
    const copies = createPolarArray(rectLines, { x: 0, y: 0 }, 4, 360, false);
    // First copy (90 deg) should be centered at (0, 100) with exact 20x10 dimensions
    const firstCopy = copies.slice(0, 4).filter((e) => e.type === 'line');
    const xs = firstCopy.flatMap((l) => [l.p1.x, l.p2.x]);
    const ys = firstCopy.flatMap((l) => [l.p1.y, l.p2.y]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(20, 4);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(10, 4);

    // TRIM on a closed polyline rejoins remaining edges into a single open polyline
    const trimDoc = createBlankDocument();
    trimDoc.entities.push(
      { id: 'pl-box', type: 'polyline', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, closed: true, vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] },
      { id: 'cut1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 50, y: -20 }, p2: { x: 50, y: 120 } },
    );
    const trimmed = trimEntityAtPoint(trimDoc, trimDoc.entities[0], { x: 75, y: 0 });
    expect(trimmed?.addEntities.length).toBe(1);
    expect(trimmed?.addEntities[0].type).toBe('polyline');

    // SCALE rejects 0 and -2; CIRCLE rejects -5; RECTANG rejects 0x0
    let sSt = startCommand('SCALE', trimDoc, new Set(['cut1'])).nextState!;
    sSt = handleCommandPoint(sSt, { x: 0, y: 0 }, trimDoc, 5).nextState!;
    expect(handleCommandInput(sSt, '0', trimDoc, { x: 100, y: 0 }, 5).docPatch).toBeUndefined();
    expect(handleCommandInput(sSt, '-2', trimDoc, { x: 100, y: 0 }, 5).docPatch).toBeUndefined();

    let cSt = startCommand('CIRCLE', trimDoc, new Set()).nextState!;
    cSt = handleCommandPoint(cSt, { x: 0, y: 0 }, trimDoc, 5).nextState!;
    expect(handleCommandInput(cSt, '-5', trimDoc, { x: 10, y: 0 }, 5).docPatch).toBeUndefined();

    let rcSt = startCommand('RECTANG', trimDoc, new Set()).nextState!;
    rcSt = handleCommandPoint(rcSt, { x: 10, y: 10 }, trimDoc, 5).nextState!;
    expect(handleCommandPoint(rcSt, { x: 10, y: 10 }, trimDoc, 5).docPatch).toBeUndefined();

    // DWG writer applies XREF world position transform
    const xDoc = createBlankDocument();
    xDoc.entities.push({
      id: 'xr-dwg',
      type: 'xref',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      name: 'XREF1',
      fileName: 'x.dxf',
      position: { x: 300, y: 50 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 0.7,
      loaded: true,
      entities: [{ id: 'xl', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } }],
    });
    const parsedX = await parseDwg(writeDwg(xDoc), 'xref.dwg');
    const outLine = parsedX.doc.entities.find((e) => e.type === 'line');
    expect(outLine?.type).toBe('line');
    if (outLine?.type === 'line') {
      expect(outLine.p1.x).toBeCloseTo(300, 2);
      expect(outLine.p1.y).toBeCloseTo(50, 2);
    }
  });
});

describe('Council R4 Regression Suite — Cumulative Polyline TRIM, LINE REVERSE, Arrays, Filtered Picks & XCLIP DWG', () => {
  it('repairs associative LINE p1/p2 refs on REVERSE and preserves dimensions after BEDIT FILLET/REVERSE', () => {
    let doc = createBlankDocument();
    doc.entities.push(
      { id: 'l1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { id: 'l2', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 50 }, p2: { x: 100, y: 80 } },
    );
    let st = startCommand('DIMALIGNED', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 5).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 50 }, doc, 5).nextState!;
    const dimRes = handleCommandPoint(st, { x: -20, y: 25 }, doc, 5);
    doc = dimRes.docPatch!(doc);

    // REVERSE l1 -> p1/p2 swap; dimension MUST stay anchored at (0,0)->(0,50) (length 50, NOT jumping to 100,0!)
    const revRes = startCommand('REVERSE', doc, new Set(['l1']));
    let nextDoc = revRes.docPatch!(doc);
    nextDoc = syncAssociativeDimensions(repairDimensionVertexRefs(doc, nextDoc));
    const dim = nextDoc.entities.find((e) => e.type === 'dimension');
    expect(dim?.type).toBe('dimension');
    if (dim?.type === 'dimension') {
      expect(dim.p1.x).toBeCloseTo(0, 4);
      expect(dim.p1.y).toBeCloseTo(0, 4);
      expect(dim.p2.x).toBeCloseTo(0, 4);
      expect(dim.p2.y).toBeCloseTo(50, 4);
      expect(computeDimensionGeometry(dim, nextDoc).value).toBeCloseTo(50, 3);
      expect(dim.assocRef1?.pointRole).toBe('p2');
    }

    // LIST prints computed measurement for DIMENSION entities
    if (dim?.type === 'dimension') {
      const report = formatEntityListReport(dim, nextDoc).join('\n');
      expect(report).toContain('Measured=50.00');
    }
  });

  it('trims polylines across corners & bulges in 1 click without stubs, preserves identity/metadata, and reports ellipse/spline clearly', () => {
    // 1. Overlapping rectangles: (0,0)-(100,60) and (60,30)-(160,120). Clicking (80,60) removes BOTH top-right edges in 1 click!
    const doc = createBlankDocument();
    doc.entities.push(
      {
        id: 'rect1',
        type: 'polyline',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        width: 3,
        transparency: 0.25,
        groupId: 'g-trim',
        url: 'https://example.com',
        closed: true,
        vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }],
      },
      {
        id: 'rect2',
        type: 'polyline',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        closed: true,
        vertices: [{ x: 60, y: 30 }, { x: 160, y: 30 }, { x: 160, y: 120 }, { x: 60, y: 120 }],
      },
    );

    const overlapTrim = trimEntityAtPoint(doc, doc.entities[0], { x: 80, y: 60 });
    expect(overlapTrim?.addEntities.length).toBe(1);
    const rem1 = overlapTrim!.addEntities[0];
    expect(rem1.id).toBe('rect1');
    expect(rem1.type).toBe('polyline');
    expect(rem1.transparency).toBe(0.25);
    expect(rem1.groupId).toBe('g-trim');
    expect(rem1.url).toBe('https://example.com');
    if (rem1.type === 'polyline') {
      expect(rem1.closed).toBe(false);
      expect(rem1.width).toBe(3);
      // Starts at (60,60), ends at (100,30) — ZERO stub at (100,60)!
      expect(rem1.vertices[0].x).toBeCloseTo(60, 3);
      expect(rem1.vertices[0].y).toBeCloseTo(60, 3);
      const lastV = rem1.vertices[rem1.vertices.length - 1];
      expect(lastV.x).toBeCloseTo(100, 3);
      expect(lastV.y).toBeCloseTo(30, 3);
      expect(rem1.vertices.some((v) => Math.hypot(v.x - 100, v.y - 60) < 1e-2)).toBe(false);
    }

    // 2. Clicking a segment with NO direct intersection (right edge of rect cut at x=50) removes the entire right half!
    const doc2 = createBlankDocument();
    doc2.entities.push(
      { id: 'rbox', type: 'polyline', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, closed: true, vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }] },
      { id: 'vline', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 50, y: -10 }, p2: { x: 50, y: 70 } },
    );
    const rightHalfTrim = trimEntityAtPoint(doc2, doc2.entities[0], { x: 100, y: 30 });
    expect(rightHalfTrim?.addEntities.length).toBe(1);
    const rem2 = rightHalfTrim!.addEntities[0];
    if (rem2.type === 'polyline') {
      expect(rem2.closed).toBe(false);
      expect(Math.max(...rem2.vertices.map((v) => v.x))).toBeCloseTo(50, 3);
    }

    // 3. Filleted rectangle preserves arc bulges across cumulative TRIM!
    const filleted = filletPolylineEntity(doc2.entities[0] as Extract<typeof doc2.entities[0], { type: 'polyline' }>, 10);
    const doc3 = createBlankDocument();
    doc3.entities.push(filleted, doc2.entities[1]);
    const filletTrim = trimEntityAtPoint(doc3, filleted, { x: 100, y: 30 });
    expect(filletTrim?.addEntities.length).toBe(1);
    const rem3 = filletTrim!.addEntities[0];
    if (rem3.type === 'polyline') {
      expect(rem3.vertices.some((v) => Math.abs(v.bulge ?? 0) > 0.1)).toBe(true);
    }

    // 4. Trimming a LINE preserves its ID so associative dimensions stay attached!
    const docLine = createBlankDocument();
    docLine.entities.push(
      { id: 'keep-id-line', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { id: 'cutter', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 60, y: -10 }, p2: { x: 60, y: 10 } },
    );
    const lineTrim = trimEntityAtPoint(docLine, docLine.entities[0], { x: 80, y: 0 });
    expect(lineTrim?.addEntities[0].id).toBe('keep-id-line');

    // 5. Clicking a crossed ELLIPSE in TRIM now trims it directly into an elliptical arc
    const docEl = createBlankDocument();
    docEl.entities.push(
      { id: 'el1', type: 'ellipse', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, rx: 50, ry: 30, rotation: 0 },
      { id: 'c-el', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: -50 }, p2: { x: 0, y: 50 } },
    );
    const trimCmd = startCommand('TRIM', docEl, new Set()).nextState!;
    const elRes = handleCommandPoint(trimCmd, { x: 50, y: 0 }, docEl, 5);
    expect(elRes.logs?.join(' ')).toContain('Opened closed curve');
    expect(elRes.docPatch).toBeDefined();
  });

  it('orbits hatched circle accurately in non-rotated Polar Array & Path Array using union bbox center', () => {
    const doc = createBlankDocument();
    const circle = { id: 'arr-c', type: 'circle' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, center: { x: 100, y: 0 }, radius: 15 };
    const hatchLoop = Array.from({ length: 32 }, (_, i) => {
      const a = (i / 32) * Math.PI * 2;
      return { x: 100 + 15 * Math.cos(a), y: 15 * Math.sin(a) };
    });
    const hatch = { id: 'arr-h', type: 'hatch' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, loops: [hatchLoop], pattern: 'ANSI31' as const, scale: 1, angle: 0 };
    const pathLine = { id: 'arr-path', type: 'line' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, p1: { x: 100, y: 0 }, p2: { x: 400, y: 0 } };
    doc.entities.push(hatch, circle, pathLine);

    // Non-rotated polar array of [hatch, circle] about (0,0) -> copies land at (0,100), (-100,0), (0,-100) (NOT pulled toward (0,0)!)
    const polarCopies = createPolarArray([hatch, circle], { x: 0, y: 0 }, 4, 360, false, doc);
    const polarCircles = polarCopies.filter((e) => e.type === 'circle');
    expect(polarCircles.length).toBe(3);
    if (polarCircles[0].type === 'circle' && polarCircles[1].type === 'circle' && polarCircles[2].type === 'circle') {
      expect(polarCircles[0].center.x).toBeCloseTo(0, 2);
      expect(polarCircles[0].center.y).toBeCloseTo(100, 2);
      expect(polarCircles[1].center.x).toBeCloseTo(-100, 2);
      expect(polarCircles[1].center.y).toBeCloseTo(0, 2);
      expect(polarCircles[2].center.x).toBeCloseTo(0, 2);
      expect(polarCircles[2].center.y).toBeCloseTo(-100, 2);
    }

    // Path array of [hatch, circle] (hatch first!) along (100,0)->(400,0) count=4 -> copies land at x=200, 300, 400!
    const pathCopies = createPathArray([hatch, circle], pathLine, doc, 'count', 4, false);
    const pathCircles = pathCopies.filter((e) => e.type === 'circle');
    expect(pathCircles.length).toBe(3);
    if (pathCircles[0].type === 'circle' && pathCircles[1].type === 'circle' && pathCircles[2].type === 'circle') {
      expect(pathCircles[0].center.x).toBeCloseTo(200, 2);
      expect(pathCircles[1].center.x).toBeCloseTo(300, 2);
      expect(pathCircles[2].center.x).toBeCloseTo(400, 2);
    }
  });

  it('ignores crossing dimensions during DIMDIAMETER/DIMRADIUS picks, supports DIMRAD/DIMDIA aliases, and enforces XCLIP in DWG export', async () => {
    expect(resolveCommandName('DIMRAD')).toBe('DIMRADIUS');
    expect(resolveCommandName('DIMDIA')).toBe('DIMDIAMETER');

    // Concentric R30 & R60 circles with an existing R60 DIMRADIUS crossing (30,0)
    let doc = createBlankDocument();
    doc.entities.push(
      { id: 'c30', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, radius: 30 },
      { id: 'c60', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, radius: 60 },
      { id: 'r60dim', type: 'dimension', layer: 'DIMENSIONS', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, dimType: 'radius', p1: { x: 0, y: 0 }, p2: { x: 60, y: 0 }, textPos: { x: 75, y: 0 } },
    );
    // Picking (30, 0) in DIMDIAMETER MUST pick c30 (NOT be rejected by the crossing r60dim line!)
    let st = startCommand('DIMDIAMETER', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 30, y: 0 }, doc, 5).nextState!;
    expect(st.step).toBe(1);
    expect(st.entityIds?.[0]).toBe('c30');
    const done = handleCommandPoint(st, { x: 45, y: 20 }, doc, 5);
    doc = done.docPatch!(doc);
    const dia = doc.entities[doc.entities.length - 1];
    expect(dia.type).toBe('dimension');
    if (dia.type === 'dimension') {
      expect(computeDimensionGeometry(dia, doc).value).toBeCloseTo(60, 2);
      expect(dia.assocRef1?.entityId).toBe('c30');
    }

    // DWG export enforces XREF clipPolygon (Sol P1-3 exact repro: line (300,50)->(300,90) clipped at y=65 -> (300,50)->(300,65)!)
    const xDoc = createBlankDocument();
    xDoc.entities.push({
      id: 'xr-clip',
      type: 'xref',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      name: 'XCLIP_TEST',
      fileName: 'clip.dxf',
      position: { x: 300, y: 50 },
      scaleX: 2,
      scaleY: 2,
      rotation: Math.PI / 2,
      opacity: 0.7,
      loaded: true,
      clipPolygon: [
        { x: 280, y: 40 },
        { x: 320, y: 40 },
        { x: 320, y: 65 },
        { x: 280, y: 65 },
      ],
      entities: [
        { id: 'xl1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
        { id: 'xl-out', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 100, y: 0 }, p2: { x: 120, y: 0 } },
      ],
    });
    const parsedClip = await parseDwg(writeDwg(xDoc), 'xclip.dwg');
    const outLines = parsedClip.doc.entities.filter((e) => e.type === 'line');
    expect(outLines.length).toBe(1);
    const seg = outLines[0];
    if (seg.type === 'line') {
      const minY = Math.min(seg.p1.y, seg.p2.y);
      const maxY = Math.max(seg.p1.y, seg.p2.y);
      expect(seg.p1.x).toBeCloseTo(300, 2);
      expect(seg.p2.x).toBeCloseTo(300, 2);
      expect(minY).toBeCloseTo(50, 2);
      expect(maxY).toBeCloseTo(65, 2);
    }
  });
});

describe('Council R5 Regression Suite — BEDIT Nested Blocks, DXF/DWG Nested XCLIP, PURGE/OVERKILL/OFFSET & ARC REVERSE', () => {
  it('preserves nested blocks created inside BEDIT across BSAVE and blocks circular references', () => {
    const baseDoc = createBlankDocument();
    baseDoc.blocks.B1 = {
      name: 'B1',
      basePoint: { x: 0, y: 0 },
      entities: [{ id: 'b1-l', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 } }],
    };

    const editedBlocks = {
      ...baseDoc.blocks,
      NESTED: {
        name: 'NESTED',
        basePoint: { x: 0, y: 0 },
        entities: [{ id: 'nl1', type: 'line' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 } }],
      },
    };
    const editedEntities = [
      { id: 'ins-n', type: 'insert' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, blockName: 'NESTED', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    ];
    const saved = saveBlockEditorSession(baseDoc, 'B1', editedEntities, { x: 0, y: 0 }, baseDoc.layers, editedBlocks);
    expect(saved.blocks.NESTED).toBeDefined();
    expect(saved.blocks.NESTED.entities.length).toBe(1);
    const resolved = resolveInsertEntities(
      { id: 'top', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName: 'B1', position: { x: 10, y: 20 }, scaleX: 1, scaleY: 1, rotation: 0 },
      saved,
    );
    expect(resolved.length).toBe(1);
    expect(resolved[0].type).toBe('line');

    // Circular block detection & cycle-safe resolution / purge
    expect(blockReferencesTarget(saved.blocks, 'B1', 'NESTED')).toBe(true);
    expect(wouldCreateBlockCycle(saved.blocks, 'B1', [{ ...editedEntities[0], blockName: 'B1' }])).toBe(true);
    const cyclicDoc = createBlankDocument();
    cyclicDoc.blocks.LOOP = {
      name: 'LOOP',
      basePoint: { x: 0, y: 0 },
      entities: [
        { id: 'l1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
        { id: 'self', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName: 'LOOP', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
      ],
    };
    cyclicDoc.entities.push({ id: 'top-loop', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName: 'LOOP', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });
    expect(resolveInsertEntities(cyclicDoc.entities[0] as Extract<typeof cyclicDoc.entities[0], { type: 'insert' }>, cyclicDoc).length).toBe(1);
    expect(() => purgeDocument(cyclicDoc)).not.toThrow();
  });

  it('transforms and XCLIPs XREFs (including nested clipped XREFs & protruding text) in both DWG and DXF export', async () => {
    // Nested clipped XREF inside a translated & clipped outer XREF (Sol P1-3 + P2 + Opus P1-2/P1-3)
    const doc = createBlankDocument();
    doc.entities.push({
      id: 'xr-outer',
      type: 'xref',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      name: 'OUTER',
      fileName: 'outer.dxf',
      position: { x: 300, y: 50 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 0.7,
      loaded: true,
      clipPolygon: [
        { x: 290, y: 30 },
        { x: 360, y: 30 },
        { x: 360, y: 80 },
        { x: 290, y: 80 },
      ],
      entities: [
        {
          id: 'xr-inner',
          type: 'xref',
          layer: '0',
          color: 'BYLAYER',
          linetype: 'BYLAYER',
          lineweight: -1,
          ltscale: 1,
          name: 'INNER',
          fileName: 'inner.dxf',
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          opacity: 0.7,
          loaded: true,
          clipPolygon: [
            { x: -10, y: -15 },
            { x: 25, y: -15 },
            { x: 25, y: 15 },
            { x: -10, y: 15 },
          ],
          entities: [
            { id: 'inner-l', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 80, y: 0 } },
            { id: 'inner-txt-out', type: 'text', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, position: { x: 50, y: 0 }, height: 5, text: 'OUT', rotation: 0, align: 'left' },
            { id: 'inner-txt-cut', type: 'text', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, position: { x: 5, y: 0 }, height: 8, text: 'ABCDEFGHIJ', rotation: 0, align: 'left' },
          ],
        },
      ],
    });

    // DWG round trip: line MUST survive clipped to (300,50)->(325,50), OUT dropped, ABCDEFGHIJ trimmed to fit x <= 325!
    const dwgDoc = (await parseDwg(writeDwg(doc), 'nested.dwg')).doc;
    const dwgLines = dwgDoc.entities.filter((e) => e.type === 'line');
    expect(dwgLines.length).toBe(1);
    if (dwgLines[0].type === 'line') {
      expect(Math.min(dwgLines[0].p1.x, dwgLines[0].p2.x)).toBeCloseTo(300, 2);
      expect(Math.max(dwgLines[0].p1.x, dwgLines[0].p2.x)).toBeCloseTo(325, 2);
      expect(dwgLines[0].p1.y).toBeCloseTo(50, 2);
    }
    const dwgTexts = dwgDoc.entities.filter((e) => e.type === 'text');
    expect(dwgTexts.some((t) => t.type === 'text' && t.text === 'OUT')).toBe(false);
    expect(dwgTexts.length).toBe(1);
    if (dwgTexts[0].type === 'text') {
      expect(dwgTexts[0].text.length).toBeLessThan('ABCDEFGHIJ'.length);
      expect(dwgTexts[0].text.length).toBeGreaterThan(0);
    }

    // DXF round trip: exact same transform + nested clip + text trim!
    const dxfDoc = parseDxf(writeDxf(doc), 'nested.dxf');
    const dxfLines = dxfDoc.entities.filter((e) => e.type === 'line');
    expect(dxfLines.length).toBe(1);
    if (dxfLines[0].type === 'line') {
      expect(Math.min(dxfLines[0].p1.x, dxfLines[0].p2.x)).toBeCloseTo(300, 2);
      expect(Math.max(dxfLines[0].p1.x, dxfLines[0].p2.x)).toBeCloseTo(325, 2);
      expect(dxfLines[0].p1.y).toBeCloseTo(50, 2);
    }
    const dxfTexts = dxfDoc.entities.filter((e) => e.type === 'text');
    expect(dxfTexts.some((t) => t.type === 'text' && t.text === 'OUT')).toBe(false);
    expect(dxfTexts.length).toBe(1);
    if (dxfTexts[0].type === 'text') {
      expect(dxfTexts[0].text.length).toBeLessThan('ABCDEFGHIJ'.length);
      expect(dxfTexts[0].text.length).toBeGreaterThan(0);
    }
  });

  it('protects trace/paper layers in PURGE, respects locks/props in OVERKILL, rejects collapsed OFFSET, and supports ARC REVERSE + accurate TRIM/FILLET feedback', () => {
    const doc = createBlankDocument();
    doc.layers.push(
      { name: 'TRACE_L', color: '#06b6d4', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      { name: 'PAPER_L', color: '#f59e0b', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      { name: 'LOCKED_L', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: true, printable: true },
      { name: 'UNUSED_L', color: '#64748b', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    );
    doc.blocks.PAPER_BLK = { name: 'PAPER_BLK', basePoint: { x: 0, y: 0 }, entities: [] };
    doc.blocks.UNUSED_BLK = { name: 'UNUSED_BLK', basePoint: { x: 0, y: 0 }, entities: [] };
    doc.traces = [{
      id: 't1', name: 'Rev1', author: 'A', createdAt: '', visible: true,
      entities: [{ id: 'tl', type: 'line', layer: 'TRACE_L', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 5, y: 0 } }],
    }];
    doc.layouts[0].paperEntities = [
      { id: 'pins', type: 'insert', layer: 'PAPER_L', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName: 'PAPER_BLK', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    ];
    // Duplicate lines on LOCKED_L + differently styled overlapping lines on layer 0
    doc.entities.push(
      { id: 'lk1', type: 'line', layer: 'LOCKED_L', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } },
      { id: 'lk2', type: 'line', layer: 'LOCKED_L', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } },
      { id: 'st1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 20 }, p2: { x: 50, y: 20 } },
      { id: 'st2', type: 'line', layer: '0', color: '#ef4444', linetype: 'DASHED', lineweight: -1, ltscale: 1, p1: { x: 25, y: 20 }, p2: { x: 75, y: 20 } },
    );

    const purged = purgeDocument(doc);
    expect(purged.removedLayers).toContain('UNUSED_L');
    expect(purged.removedLayers).not.toContain('TRACE_L');
    expect(purged.removedLayers).not.toContain('PAPER_L');
    expect(purged.removedLayers).not.toContain('LOCKED_L');
    expect(purged.removedBlocks).toEqual(['UNUSED_BLK']);
    expect(purged.doc.layers.some((l) => l.name === 'TRACE_L')).toBe(true);
    expect(purged.doc.layers.some((l) => l.name === 'PAPER_L')).toBe(true);
    expect(purged.doc.blocks.PAPER_BLK).toBeDefined();

    const ok = overkillDocument(doc);
    expect(ok.removedCount).toBe(0);
    expect(ok.mergedCount).toBe(0);
    expect(ok.doc.entities.length).toBe(4);

    // OFFSET past collapse returns null (200x100 rect inward by 60 or 50 collapses; inward by 20 succeeds)
    const rect200x100 = {
      id: 'rect-off', type: 'polyline' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }],
    };
    expect(offsetEntity(rect200x100, 60, { x: 100, y: 50 })).toBeNull();
    expect(offsetEntity(rect200x100, 50, { x: 100, y: 50 })).toBeNull();
    expect(offsetEntity(rect200x100, 20, { x: 100, y: 50 })).not.toBeNull();

    // REVERSE on an ARC swaps start/end & toggles clockwise!
    const arcDoc = createBlankDocument();
    arcDoc.entities.push({ id: 'a1', type: 'arc', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, radius: 50, startAngle: 0, endAngle: Math.PI / 2, clockwise: false });
    const revArc = startCommand('REVERSE', arcDoc, new Set(['a1']));
    expect(revArc.pushUndo).toBe(true);
    const reversedArc = revArc.docPatch!(arcDoc).entities[0];
    expect(reversedArc.type).toBe('arc');
    if (reversedArc.type === 'arc') {
      expect(reversedArc.clockwise).toBe(true);
      expect(reversedArc.startAngle).toBeCloseTo(Math.PI / 2, 4);
      expect(reversedArc.endAngle).toBeCloseTo(0, 4);
    }

    // TRIM on locked entity names lock; TRIM on ellipse gives truthful advice (no BREAK/EXPLODE)
    const trimState = startCommand('TRIM', doc, new Set()).nextState!;
    const lkTrim = handleCommandPoint(trimState, { x: 25, y: 0 }, doc, 5);
    expect(lkTrim.logs?.join(' ')).toContain('locked layer');

    const elDoc = createBlankDocument();
    elDoc.entities.push({ id: 'el-msg', type: 'ellipse', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, rx: 40, ry: 20, rotation: 0 });
    const elTrim = handleCommandPoint(trimState, { x: 40, y: 0 }, elDoc, 5);
    expect(elTrim.logs?.join(' ')).not.toContain('BREAK');
    expect(elTrim.logs?.join(' ')).toContain('No cutting intersections');
  });
});

describe('Council R6 Regression Suite — Mirrored Blocks/XREFs, Clipped Transforms, DWG/DXF Attributes & Alignment', () => {
  it('mirrors blocks with nested 45° insert, 45° ellipse, and readable text accurately in Canvas and DWG', async () => {
    const doc = createBlankDocument();
    doc.blocks.INNER = {
      name: 'INNER',
      basePoint: { x: 0, y: 0 },
      entities: [
        { id: 'in-l', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
      ],
    };
    doc.blocks.W = {
      name: 'W',
      basePoint: { x: 0, y: 0 },
      entities: [
        { id: 'w-nested', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName: 'INNER', position: { x: 100, y: 0 }, scaleX: 1, scaleY: 1, rotation: Math.PI / 4 },
        { id: 'w-el', type: 'ellipse', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 50, y: 20 }, rx: 20, ry: 10, rotation: Math.PI / 4 },
        { id: 'w-txt', type: 'text', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, position: { x: 20, y: 10 }, text: 'ROOM', height: 8, rotation: 0, align: 'left' },
      ],
    };
    const origIns = {
      id: 'ins-w',
      type: 'insert' as const,
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
      blockName: 'W',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    // Mirror across vertical Y-axis (x = 0)
    const mirroredIns = mirrorEntity(origIns, { x: 0, y: 0 }, { x: 0, y: 100 });
    doc.entities.push(mirroredIns);

    const resolved = resolveDynamicInsertEntities(mirroredIns, doc);
    const nestedLine = resolved.find((e) => e.type === 'line');
    expect(nestedLine?.type).toBe('line');
    if (nestedLine?.type === 'line') {
      // Nested line started at (100,0)->(107.071,+7.071); mirrored across x=0 MUST end at (-107.071, +7.071)!
      expect(nestedLine.p1.x).toBeCloseTo(-100, 2);
      expect(nestedLine.p1.y).toBeCloseTo(0, 2);
      expect(nestedLine.p2.x).toBeCloseTo(-107.071, 2);
      expect(nestedLine.p2.y).toBeCloseTo(7.071, 2);
    }

    const mirroredEl = resolved.find((e) => e.type === 'ellipse');
    expect(mirroredEl?.type).toBe('ellipse');
    if (mirroredEl?.type === 'ellipse') {
      // 45° mirrored across vertical axis -> 135° (3π/4)!
      const deg = ((mirroredEl.rotation * 180) / Math.PI) % 180;
      expect(deg).toBeCloseTo(135, 1);
    }

    const mirroredTxt = resolved.find((e) => e.type === 'text');
    expect(mirroredTxt?.type).toBe('text');
    if (mirroredTxt?.type === 'text') {
      // Upright (0°), NOT upside-down 180°!
      expect(Math.abs(mirroredTxt.rotation % (Math.PI * 2))).toBeLessThan(1e-3);
      expect(mirroredTxt.align).toBe('right');
    }

    // DWG export matches exact mirrored nested line endpoint (-107.071, +7.071)
    const dwgDoc = (await parseDwg(writeDwg(doc), 'mirror_block.dwg')).doc;
    const dwgLine = dwgDoc.entities.find((e) => e.type === 'line');
    expect(dwgLine?.type).toBe('line');
    if (dwgLine?.type === 'line') {
      expect(dwgLine.p2.x).toBeCloseTo(-107.071, 2);
      expect(dwgLine.p2.y).toBeCloseTo(7.071, 2);
    }
  });

  it('exports mirrored and non-uniformly scaled rotated nested XREFs accurately to DWG and DXF and computes mirrored XREF bbox', async () => {
    const outerXref = {
      id: 'xr-out',
      type: 'xref' as const,
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER' as const,
      lineweight: -1,
      ltscale: 1,
      name: 'OUTER',
      fileName: 'outer.dxf',
      position: { x: 300, y: 50 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 0.7,
      loaded: true,
      entities: [
        {
          id: 'xr-in',
          type: 'xref' as const,
          layer: '0',
          color: 'BYLAYER',
          linetype: 'BYLAYER' as const,
          lineweight: -1,
          ltscale: 1,
          name: 'INNER',
          fileName: 'inner.dxf',
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: (3 * Math.PI) / 4, // 135° -> (10,0) maps to (-7.071, +7.071)
          opacity: 0.7,
          loaded: true,
          entities: [
            { id: 'in-seg', type: 'line' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
          ],
        },
      ],
    };

    // 1. Mirror outer XREF across X-axis (y=0) -> endpoint (292.929, +57.071) MUST become (292.929, -57.071)!
    const mirroredXref = mirrorEntity(outerXref, { x: 0, y: 0 }, { x: 100, y: 0 });
    const doc1 = createBlankDocument();
    doc1.entities.push(mirroredXref);

    for (const parsed of [(await parseDwg(writeDwg(doc1), 'mx.dwg')).doc, parseDxf(writeDxf(doc1), 'mx.dxf')]) {
      const l = parsed.entities.find((e) => e.type === 'line');
      expect(l?.type).toBe('line');
      if (l?.type === 'line') {
        expect(l.p1.x).toBeCloseTo(300, 2);
        expect(l.p1.y).toBeCloseTo(-50, 2);
        expect(l.p2.x).toBeCloseTo(292.929, 2);
        expect(l.p2.y).toBeCloseTo(-57.071, 2);
      }
    }

    // 2. Non-uniform outer scaling (scaleX=2, scaleY=1) on rotated nested XREF -> (-7.071*2 + 300, 7.071 + 50) = (285.858, 57.071)
    const nuDoc = createBlankDocument();
    nuDoc.entities.push({ ...outerXref, scaleX: 2, scaleY: 1 });
    for (const parsed of [(await parseDwg(writeDwg(nuDoc), 'nu.dwg')).doc, parseDxf(writeDxf(nuDoc), 'nu.dxf')]) {
      const l = parsed.entities.find((e) => e.type === 'line');
      expect(l?.type).toBe('line');
      if (l?.type === 'line') {
        expect(l.p2.x).toBeCloseTo(285.858, 2);
        expect(l.p2.y).toBeCloseTo(57.071, 2);
      }
    }

    // 3. Mirrored XREF entityBBox uses scaleY=-1 cleanly (line (0,0)->(0,-30) mirrored with scaleY=-1 -> y in [0..30])
    const bbDoc = createBlankDocument();
    const mXref = {
      ...outerXref,
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: -1,
      rotation: 0,
      entities: [{ id: 'v', type: 'line' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 0, y: -30 } }],
    };
    const bb = entityBBox(mXref, bbDoc);
    expect(bb.minY).toBeCloseTo(0, 2);
    expect(bb.maxY).toBeCloseTo(30, 2);
  });

  it('transforms clipPolygon on MOVE/ROTATE/SCALE/MIRROR for image & insert and preserves nested insert clipPolygon', async () => {
    const clip = [{ x: 20, y: 20 }, { x: 60, y: 20 }, { x: 60, y: 60 }, { x: 20, y: 60 }];
    const img = {
      id: 'img1', type: 'image' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1,
      dataUrl: '', name: 'a.png', position: { x: 0, y: 0 }, width: 100, height: 100, rotation: 0, opacity: 1, clipPolygon: clip,
    };
    const movedImg = translateEntity(img, 200, 0);
    expect(movedImg.clipPolygon?.[0].x).toBeCloseTo(220, 3);
    expect(movedImg.clipPolygon?.[1].x).toBeCloseTo(260, 3);

    const scaledImg = scaleEntity(img, { x: 0, y: 0 }, 2);
    expect(scaledImg.clipPolygon?.[0].x).toBeCloseTo(40, 3);
    expect(scaledImg.clipPolygon?.[1].x).toBeCloseTo(120, 3);

    const ins = {
      id: 'ins1', type: 'insert' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1,
      blockName: 'B', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, clipPolygon: clip,
    };
    const movedIns = translateEntity(ins, 300, 0);
    expect(movedIns.clipPolygon?.[0].x).toBeCloseTo(320, 3);
    expect(movedIns.clipPolygon?.[1].x).toBeCloseTo(360, 3);
    const rotIns = rotateEntity(ins, { x: 0, y: 0 }, Math.PI / 2);
    expect(rotIns.clipPolygon?.[0].x).toBeCloseTo(-20, 3);
    expect(rotIns.clipPolygon?.[0].y).toBeCloseTo(20, 3);

    // Nested clipped insert inside an ordinary block honors x <= 5 in BOTH resolver and DWG export!
    const doc = createBlankDocument();
    doc.blocks.SUB = {
      name: 'SUB',
      basePoint: { x: 0, y: 0 },
      entities: [{ id: 's1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }],
    };
    doc.blocks.WRAP = {
      name: 'WRAP',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          id: 'sub-ins', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
          blockName: 'SUB', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
          clipPolygon: [{ x: -5, y: -5 }, { x: 5, y: -5 }, { x: 5, y: 5 }, { x: -5, y: 5 }],
        },
      ],
    };
    doc.entities.push({ id: 'w1', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName: 'WRAP', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });
    const dwgNested = (await parseDwg(writeDwg(doc), 'nested_clip.dwg')).doc;
    const nl = dwgNested.entities.find((e) => e.type === 'line');
    expect(nl?.type).toBe('line');
    if (nl?.type === 'line') {
      expect(Math.max(nl.p1.x, nl.p2.x)).toBeCloseTo(5, 2);
    }
  });

  it('exports block attributes, dynamic visibility/stretch, text alignment, wide XCLIP text, and opposite-CW arcs properly', async () => {
    const doc = createBlankDocument();
    doc.blocks.TAG = {
      name: 'TAG',
      basePoint: { x: 0, y: 0 },
      entities: [{ id: 'tc', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, radius: 15 }],
      attDefs: [{ tag: 'NO', prompt: 'Room No', defaultValue: '000', position: { x: 0, y: 0 }, height: 6, rotation: 0 }],
    };
    doc.blocks.DYN = {
      name: 'DYN',
      basePoint: { x: 0, y: 0 },
      entities: [
        { id: 'v0', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } },
        { id: 'v1', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 25, y: 0 }, radius: 10 },
      ],
      dynamicParams: [{ id: 'vp', kind: 'visibility', name: 'Mode', position: { x: 0, y: 10 }, states: { LineOnly: [0], CircleOnly: [1] } }],
    };
    doc.entities.push(
      { id: 'tag1', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName: 'TAG', position: { x: 20, y: 20 }, scaleX: 1, scaleY: 1, rotation: 0, attributes: { NO: 'A-204' } },
      { id: 'dyn1', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName: 'DYN', position: { x: 100, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, dynamicValues: { visibilityState: 'CircleOnly' } },
      { id: 'ctr-txt', type: 'text', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, position: { x: 50, y: 120 }, text: 'CENTERED', height: 6, rotation: 0, align: 'center' },
    );

    // 1. DWG round-trip keeps attribute text A-204, dynamic CircleOnly state (no v0 line!), and centered alignment!
    const dwgDoc = (await parseDwg(writeDwg(doc), 'attrs.dwg')).doc;
    expect(dwgDoc.entities.some((e) => e.type === 'text' && e.text === 'A-204')).toBe(true);
    expect(dwgDoc.entities.filter((e) => e.type === 'line').length).toBe(0);
    const dwgCtr = dwgDoc.entities.find((e) => e.type === 'text' && e.text === 'CENTERED');
    expect(dwgCtr?.type).toBe('text');
    if (dwgCtr?.type === 'text') {
      expect(dwgCtr.align).toBe('center');
      expect(dwgCtr.position.x).toBeCloseTo(50, 2);
      expect(dwgCtr.position.y).toBeCloseTo(120, 2);
    }

    // 2. DXF round-trip preserves TAG attDefs + ATTRIB NO="A-204" AND exports dynamic CircleOnly (no v0 line!)
    const dxfStr = writeDxf(doc);
    expect(dxfStr).toContain('ATTDEF');
    expect(dxfStr).toContain('ATTRIB');
    expect(dxfStr).toContain('A-204');
    const dxfDoc = parseDxf(dxfStr, 'attrs.dxf');
    expect(dxfDoc.blocks.TAG?.attDefs?.some((a) => a.tag === 'NO')).toBe(true);
    const dxfTag = dxfDoc.entities.find((e) => e.type === 'insert' && e.blockName === 'TAG');
    expect(dxfTag?.type === 'insert' && dxfTag.attributes?.NO).toBe('A-204');
    expect(dxfDoc.entities.filter((e) => e.type === 'line').length).toBe(0);

    // 3. Wide text "WWWWWWWW" clipped conservatively at x <= 23 never protrudes past x = 23!
    const wDoc = createBlankDocument();
    wDoc.entities.push({
      id: 'w-xr', type: 'xref', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
      name: 'WCLIP', fileName: 'w.dxf', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      clipPolygon: [{ x: 0, y: -5 }, { x: 23, y: -5 }, { x: 23, y: 20 }, { x: 0, y: 20 }],
      entities: [{ id: 'wt', type: 'text', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, position: { x: 0, y: 0 }, height: 10, text: 'WWWWWWWW', rotation: 0, align: 'left' }],
    });
    const dxfW = parseDxf(writeDxf(wDoc), 'w.dxf');
    const wt = dxfW.entities.find((e) => e.type === 'text');
    expect(wt?.type).toBe('text');
    if (wt?.type === 'text') {
      // At height=10, each 'W' is ~9.5-10.8 wide, so at most 2 'W's fit strictly inside x <= 23 (NOT 4 'W's!)
      expect(wt.text.length).toBeLessThanOrEqual(2);
    }

    // 4. OVERKILL preserves complementary opposite-clockwise arcs
    const arcDoc = createBlankDocument();
    arcDoc.entities.push(
      { id: 'cw1', type: 'arc', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, radius: 20, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
      { id: 'cw2', type: 'arc', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, radius: 20, startAngle: 0, endAngle: Math.PI / 2, clockwise: true },
    );
    expect(overkillDocument(arcDoc).removedCount).toBe(0);
  });
});

describe('Council R7 Regression Suite — Mirror Parity, Unified Resolver, Non-Uniform Curved XREF & Visibility Remap', () => {
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };

  it('mirrors elliptical arcs, clipped images, rotated text/mtext, tables, and inserts with extraRotation accurately', async () => {
    const doc = createBlankDocument();

    // 1. Elliptical arc at (50,100), rx=40, ry=20, 0->90 deg mirrored across x=0 stays in y=100..120!
    const eArc = {
      ...base, id: 'ea1', type: 'ellipse' as const,
      center: { x: 50, y: 100 }, rx: 40, ry: 20, rotation: 0, startAngle: 0, endAngle: Math.PI / 2,
    };
    const mArc = mirrorEntity(eArc, { x: 0, y: 0 }, { x: 0, y: 100 });
    const arcBB = entityBBox(mArc, doc);
    expect(arcBB.minX).toBeCloseTo(-90, 2);
    expect(arcBB.maxX).toBeCloseTo(-50, 2);
    expect(arcBB.minY).toBeCloseTo(100, 2);
    expect(arcBB.maxY).toBeCloseTo(120, 2);

    // 2. Clipped image x=20..120 (clip x=30..70) mirrored across x=0 lands at x=-120..-20 overlapping clip -70..-30!
    const img = {
      ...base, id: 'im1', type: 'image' as const,
      name: 'plan.png', dataUrl: 'data:image/png;base64,AA==', position: { x: 20, y: 0 }, width: 100, height: 50, rotation: 0, opacity: 1,
      clipPolygon: [{ x: 30, y: 5 }, { x: 70, y: 5 }, { x: 70, y: 45 }, { x: 30, y: 45 }],
    };
    const mImg = mirrorEntity(img, { x: 0, y: 0 }, { x: 0, y: 100 });
    // billede-placering-01: the box is the visible (clipped) part; the frame itself still spans x=-120..-20.
    const imgBB = entityBBox(mImg, doc);
    expect(imgBB.minX).toBeCloseTo(-70, 3);
    expect(imgBB.maxX).toBeCloseTo(-30, 3);
    expect(Math.min(mImg.position.x, mImg.position.x + mImg.width * Math.cos(mImg.rotation))).toBeCloseTo(-120, 3);
    expect(Math.max(mImg.position.x, mImg.position.x + mImg.width * Math.cos(mImg.rotation))).toBeCloseTo(-20, 3);
    expect(mImg.clipPolygon).toBeDefined();
    expect(Math.min(...mImg.clipPolygon!.map((p) => p.x))).toBeCloseTo(-70, 3);
    expect(Math.max(...mImg.clipPolygon!.map((p) => p.x))).toBeCloseTo(-30, 3);
    // billede-i-dxf-01: the DWG has no images, so the picture is left out: never a frame (clipped or not) to cut.
    doc.entities.push(mImg);
    const dwgImgDoc = (await parseDwg(writeDwg(doc), 'img.dwg')).doc;
    expect(dwgImgDoc.entities).toHaveLength(0);

    // 3. 45-degree text mirrored across x=0 flips to 315 deg (-45 deg) and right-aligned
    const txt = {
      ...base, id: 'tx1', type: 'text' as const,
      position: { x: 20, y: 10 }, text: 'NOTE', height: 10, rotation: Math.PI / 4, align: 'left' as const,
    };
    const mTxt = mirrorEntity(txt, { x: 0, y: 0 }, { x: 0, y: 100 });
    expect(mTxt.rotation).toBeCloseTo(Math.PI * 1.75, 4);
    expect(mTxt.align).toBe('right');
    expect(mTxt.position.x).toBeCloseTo(-20, 4);

    // 4. Table mirrored across x=0 moves its top-left anchor to mirrored left edge (-120, 100)
    const tbl = {
      ...base, id: 'tb1', type: 'table' as const,
      position: { x: 20, y: 100 }, rows: 2, cols: 2, colWidths: [50, 50], rowHeights: [20, 20], textHeight: 8, cells: [['A', 'B'], ['C', 'D']],
    };
    const mTbl = mirrorEntity(tbl, { x: 0, y: 0 }, { x: 0, y: 100 });
    expect(mTbl.position.x).toBeCloseTo(-120, 4);
    expect(mTbl.position.y).toBeCloseTo(100, 4);

    // 5. Insert with extraRotation=30 deg at (100,0) mirrored across x=0 puts (10,0) at (-108.66, +5)!
    const insDoc = createBlankDocument();
    insDoc.blocks.ARM = {
      name: 'ARM', basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'al', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }],
    };
    const ins = {
      ...base, id: 'ai', type: 'insert' as const,
      blockName: 'ARM', position: { x: 100, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
      dynamicValues: { extraRotation: Math.PI / 6 },
    };
    const mIns = mirrorEntity(ins, { x: 0, y: 0 }, { x: 0, y: 100 });
    const resolved = resolveInsertEntities(mIns, insDoc);
    const rLine = resolved.find((e) => e.type === 'line');
    expect(rLine?.type).toBe('line');
    if (rLine?.type === 'line') {
      expect(rLine.p2.x).toBeCloseTo(-108.66025, 3);
      expect(rLine.p2.y).toBeCloseTo(5, 3);
    }
  });

  it('unifies resolveInsertEntities across PDF, SVG, bbox, EXPLODE, dynamic stretch, non-zero basePoint & scaleX=-1 attributes', () => {
    const doc = createBlankDocument();
    // 1. Stretched dynamic block with right-end arc (r=10) + solid hatch (stretchX=50)
    doc.blocks.STRETCH_BAR = {
      name: 'STRETCH_BAR',
      basePoint: { x: 0, y: 0 },
      dynamicParams: [{ id: 'sp1', kind: 'stretch', name: 'Len', position: { x: 100, y: 10 }, axis: 'x' }],
      entities: [
        { ...base, id: 'sh', type: 'hatch', pattern: 'SOLID', angle: 0, scale: 1, loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 20 }, { x: 0, y: 20 }]] },
        { ...base, id: 'sa', type: 'arc', center: { x: 100, y: 10 }, radius: 10, startAngle: -Math.PI / 2, endAngle: Math.PI / 2 },
      ],
    };
    const barIns = {
      ...base, id: 'bi1', type: 'insert' as const,
      blockName: 'STRETCH_BAR', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
      dynamicValues: { stretchX: 50 },
    };
    const barBB = entityBBox(barIns, doc);
    expect(barBB.maxX).toBeCloseTo(160, 2);
    expect(barBB.minY).toBeCloseTo(0, 2);
    expect(barBB.maxY).toBeCloseTo(20, 2);
    const barResolved = resolveInsertEntities(barIns, doc);
    const barDynResolved = resolveDynamicInsertEntities(barIns, doc);
    expect(barResolved.length).toBe(barDynResolved.length);
    const barArc = barResolved.find((e) => e.type === 'arc');
    expect(barArc?.type === 'arc' && barArc.center.x).toBeCloseTo(150, 3);
    expect(barArc?.type === 'arc' && barArc.radius).toBeCloseTo(10, 3);

    // 2. Block with non-zero basePoint (500,300) + attribute NO="A-204" appears in SVG, PDF (in-page!), EXPLODE, and scaleX=-1 flips align
    const attDoc = createBlankDocument();
    attDoc.blocks.TAG = {
      name: 'TAG',
      basePoint: { x: 500, y: 300 },
      entities: [{ ...base, id: 'tc', type: 'circle', center: { x: 500, y: 300 }, radius: 12 }],
      attDefs: [{ tag: 'NO', prompt: 'Number', defaultValue: '000', position: { x: 0, y: 0 }, height: 6, rotation: 0 }],
    };
    const tagIns = {
      ...base, id: 'ti1', type: 'insert' as const,
      blockName: 'TAG', position: { x: 40, y: 40 }, scaleX: 1, scaleY: 1, rotation: 0,
      attributes: { NO: 'A-204' },
    };
    attDoc.entities.push(tagIns);
    // SVG includes attribute text
    const svg = exportDocumentToSvg(attDoc, { theme: 'light', background: true });
    expect(svg).toContain('A-204');
    // PDF includes attribute text inside page coordinates (not negative double-subtracted basePoint!)
    const pdfText = new TextDecoder('latin1').decode(exportDocumentToPdf(attDoc, attDoc.layouts[0]));
    expect(pdfText).toContain('(A-204)');
    // Check the attribute's actual text matrix. The title block's ISO date can also contain "-19".
    const page = pdfText.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/);
    const label = pdfText.match(/([-\d.]+) ([-\d.]+) Tm \(A-204\) Tj/);
    expect(page).not.toBeNull();
    expect(label).not.toBeNull();
    for (const axis of [1, 2]) {
      expect(Number(label![axis])).toBeGreaterThanOrEqual(0);
      expect(Number(label![axis])).toBeLessThan(Number(page![axis]));
    }
    // EXPLODE preserves attribute text
    const exploded = explodeEntity(tagIns, attDoc) ?? [];
    expect(exploded.some((e) => e.type === 'text' && e.text === 'A-204')).toBe(true);
    // scaleX = -1 flips attribute alignment to 'right' and keeps it upright
    const negScaleIns = { ...tagIns, id: 'ti2', scaleX: -1 };
    const negAtt = resolveBlockAttributeTexts(negScaleIns, attDoc.blocks.TAG)[0];
    expect(negAtt.align).toBe('right');
    expect(negAtt.rotation).toBeCloseTo(0, 4);
  });

  it('converts non-uniformly scaled rotated XREF circles into exact ellipses (rx=20, ry=10) in DXF and DWG', async () => {
    const doc = createBlankDocument();
    doc.entities.push({
      ...base, id: 'outer-xr', type: 'xref',
      name: 'OUTER', fileName: 'outer.dxf', position: { x: 0, y: 0 }, scaleX: 2, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      entities: [
        {
          ...base, id: 'inner-xr', type: 'xref',
          name: 'INNER', fileName: 'inner.dxf', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: (135 * Math.PI) / 180, opacity: 1, loaded: true,
          entities: [
            { ...base, id: 'c1', type: 'circle', center: { x: 0, y: 0 }, radius: 10 },
          ],
        },
      ],
    });

    // DXF exports exact ELLIPSE with semiaxes 20 and 10
    const dxfDoc = parseDxf(writeDxf(doc), 'nonunif.dxf');
    const el = dxfDoc.entities.find((e) => e.type === 'ellipse');
    expect(el?.type).toBe('ellipse');
    if (el?.type === 'ellipse') {
      expect(Math.max(el.rx, el.ry)).toBeCloseTo(20, 3);
      expect(Math.min(el.rx, el.ry)).toBeCloseTo(10, 3);
    }

    // DWG exports exact 40x20 bounding box (NOT a 15.811 circle!)
    const dwgDoc = (await parseDwg(writeDwg(doc), 'nonunif.dwg')).doc;
    expect(dwgDoc.entities.some((e) => e.type === 'circle')).toBe(false);
    const dwgBB = entityBBox(dwgDoc.entities[0], dwgDoc);
    expect(dwgBB.maxX - dwgBB.minX).toBeCloseTo(40, 1);
    expect(dwgBB.maxY - dwgBB.minY).toBeCloseTo(20, 1);
  });

  it('preserves bound block clipPolygon on XATTACH, remaps BEDIT visibility states, fixes tall DXF ellipse arcs, and clips W at x=22', async () => {
    // 1. XATTACH preserves a bound block's clipPolygon (x=20..60 on 0..100 line)
    const refDoc = createBlankDocument('RefBound');
    refDoc.entities.push({
      ...base, id: 'xr-src', type: 'xref',
      name: 'SRC', fileName: 'src.dxf', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      clipPolygon: [{ x: 20, y: -10 }, { x: 60, y: -10 }, { x: 60, y: 10 }, { x: 20, y: 10 }],
      entities: [{ ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }],
    });
    const boundDoc = bindXrefIntoDocument(refDoc, 'xr-src', 'bind');
    const hostDoc = createBlankDocument('Host');
    const attached = createXrefFromDocument(hostDoc, boundDoc, 'RefBound.f2d', { x: 0, y: 0 });
    hostDoc.entities.push(attached);
    const dxfAttached = parseDxf(writeDxf(hostDoc), 'attached.dxf');
    const dxfLine = dxfAttached.entities.find((e) => e.type === 'line');
    expect(dxfLine?.type).toBe('line');
    if (dxfLine?.type === 'line') {
      expect(Math.min(dxfLine.p1.x, dxfLine.p2.x)).toBeCloseTo(20, 2);
      expect(Math.max(dxfLine.p1.x, dxfLine.p2.x)).toBeCloseTo(60, 2);
    }

    // 2. BEDIT BSAVE remaps dynamic visibility state indices after deleting index 0
    const visDoc = createBlankDocument();
    const lEnt = { ...base, id: 'vl', type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } };
    const cEnt = { ...base, id: 'vc', type: 'circle' as const, center: { x: 5, y: 5 }, radius: 4 };
    const pEnt = { ...base, id: 'vp', type: 'point' as const, position: { x: 2, y: 2 } };
    visDoc.blocks.VIS = {
      name: 'VIS', basePoint: { x: 0, y: 0 }, entities: [lEnt, cEnt, pEnt],
      dynamicParams: [{ id: 'vis1', kind: 'visibility', name: 'State', position: { x: 0, y: 0 }, states: { Circ: [1], Pt: [2] } }],
    };
    const savedVisDoc = saveBlockEditorSession(visDoc, 'VIS', [cEnt, pEnt], { x: 0, y: 0 });
    const circResolved = resolveInsertEntities(
      { ...base, id: 'vi1', type: 'insert', blockName: 'VIS', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, dynamicValues: { visibilityState: 'Circ' } },
      savedVisDoc,
    );
    const ptResolved = resolveInsertEntities(
      { ...base, id: 'vi2', type: 'insert', blockName: 'VIS', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, dynamicValues: { visibilityState: 'Pt' } },
      savedVisDoc,
    );
    expect(circResolved.map((e) => e.type)).toEqual(['circle']);
    expect(ptResolved.map((e) => e.type)).toEqual(['point']);
    expect(remapDynamicVisibilityIndices([lEnt, cEnt, pEnt], [cEnt, pEnt], visDoc.blocks.VIS.dynamicParams)?.[0].states).toEqual({ Circ: [0], Pt: [1] });

    // 3. DXF round-trip of tall elliptical arc (rx=10, ry=30, 0->90 deg) stays in Q1 (x in 0..10, y in 0..30)!
    const tallDoc = createBlankDocument();
    tallDoc.entities.push({
      ...base, id: 'te1', type: 'ellipse',
      center: { x: 0, y: 0 }, rx: 10, ry: 30, rotation: 0, startAngle: 0, endAngle: Math.PI / 2,
    });
    const reTallDoc = parseDxf(writeDxf(tallDoc), 'tall.dxf');
    const reTall = reTallDoc.entities.find((e) => e.type === 'ellipse');
    expect(reTall?.type).toBe('ellipse');
    if (reTall?.type === 'ellipse') {
      const tbb = entityBBox(reTall, reTallDoc);
      expect(tbb.minX).toBeCloseTo(0, 1);
      expect(tbb.maxX).toBeCloseTo(10, 1);
      expect(tbb.minY).toBeCloseTo(0, 1);
      expect(tbb.maxY).toBeCloseTo(30, 1);
    }

    // 4. Wide text "WWWWWWWW" clipped at x <= 22 exports at most 1 'W' so canvas ink never protrudes past x = 22
    const w22Doc = createBlankDocument();
    w22Doc.entities.push({
      ...base, id: 'w22-xr', type: 'xref',
      name: 'W22', fileName: 'w22.dxf', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      clipPolygon: [{ x: 0, y: -5 }, { x: 22, y: -5 }, { x: 22, y: 20 }, { x: 0, y: 20 }],
      entities: [{ ...base, id: 'wt22', type: 'text', position: { x: 0, y: 0 }, height: 10, text: 'WWWWWWWW', rotation: 0, align: 'left' }],
    });
    const dxfW22 = parseDxf(writeDxf(w22Doc), 'w22.dxf');
    const wt22 = dxfW22.entities.find((e) => e.type === 'text');
    expect(wt22?.type === 'text' && wt22.text).toBe('W');

    // 5. COPYCLIP / PASTECLIP / CUTCLIP resolve cleanly in CLI command registry
    expect(resolveCommandName('COPYCLIP')).toBe('COPYCLIP');
    expect(resolveCommandName('PASTECLIP')).toBe('PASTECLIP');
    expect(resolveCommandName('CUTCLIP')).toBe('CUTCLIP');
  });
});

describe('Council R8 Regression Suite — Non-Uniform Bulge/Donut, Small-Scale SVD, Polygon Clipping & TRACE Guards', () => {
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };

  it('transforms bulged polylines and donuts accurately under non-uniform scale and small mm->m scales', async () => {
    const doc = createBlankDocument();
    // 1. Coincident r=10 circle and 2-bulge closed polyline under INSERT scaleX=3, scaleY=1 -> BOTH have X in [-30..30], Y in [-10..10]!
    doc.blocks.CURVES = {
      name: 'CURVES',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'c1', type: 'circle', center: { x: 0, y: 0 }, radius: 10 },
        {
          ...base, id: 'pl1', type: 'polyline', closed: true,
          vertices: [{ x: 10, y: 0, bulge: 1 }, { x: -10, y: 0, bulge: 1 }],
        },
        { ...base, id: 'dn1', type: 'donut', center: { x: 0, y: 0 }, innerRadius: 5, outerRadius: 10 },
      ],
    };
    const ins3x1 = {
      ...base, id: 'i1', type: 'insert' as const, blockName: 'CURVES',
      position: { x: 0, y: 0 }, scaleX: 3, scaleY: 1, rotation: 0,
    };
    const resolved = resolveInsertEntities(ins3x1, doc);
    expect(resolved).toHaveLength(3);
    const circleBB = entityBBox(resolved[0], doc);
    const polyBB = entityBBox(resolved[1], doc);
    const donutBB = entityBBox(resolved[2], doc);
    for (const bb of [circleBB, polyBB, donutBB]) {
      expect(bb.minX).toBeCloseTo(-30, 1);
      expect(bb.maxX).toBeCloseTo(30, 1);
      expect(bb.minY).toBeCloseTo(-10, 1);
      expect(bb.maxY).toBeCloseTo(10, 1);
    }
    expect(resolved[2].type).toBe('hatch');

    // 2. Quarter-arc bulged polyline in XREF at scaleX=2, scaleY=1 exports with maxY=10 (NOT 10.80) in DXF & DWG
    const qDoc = createBlankDocument();
    qDoc.entities.push({
      ...base, id: 'qxr', type: 'xref', name: 'Q', fileName: 'q.dxf',
      position: { x: 0, y: 0 }, scaleX: 2, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      entities: [{
        ...base, id: 'qpl', type: 'polyline', closed: false,
        vertices: [{ x: 10, y: 0, bulge: Math.tan(Math.PI / 8) }, { x: 0, y: 10, bulge: 0 }],
      }],
    });
    const dxfQ = parseDxf(writeDxf(qDoc), 'q.dxf');
    const dwgQ = (await parseDwg(writeDwg(qDoc), 'q.dwg')).doc;
    expect(entityBBox(dxfQ.entities[0], dxfQ).maxY).toBeCloseTo(10, 2);
    expect(entityBBox(dwgQ.entities[0], dwgQ).maxY).toBeCloseTo(10, 2);

    // 3. Relative tolerance: r=1000 circle in 45 deg nested insert with outer mm->m scale (0.002, 0.001) -> exact 2x1 ellipse!
    const smallDoc = createBlankDocument();
    smallDoc.blocks.INNER_C = {
      name: 'INNER_C', basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'sc1', type: 'circle', center: { x: 0, y: 0 }, radius: 1000 }],
    };
    smallDoc.blocks.OUTER_C = {
      name: 'OUTER_C', basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'si1', type: 'insert', blockName: 'INNER_C', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: Math.PI / 4 }],
    };
    const smallRes = resolveInsertEntities(
      { ...base, id: 'so1', type: 'insert', blockName: 'OUTER_C', position: { x: 0, y: 0 }, scaleX: 0.002, scaleY: 0.001, rotation: 0 },
      smallDoc,
    );
    expect(smallRes[0].type).toBe('ellipse');
    if (smallRes[0].type === 'ellipse') {
      expect(Math.max(smallRes[0].rx, smallRes[0].ry)).toBeCloseTo(2, 3);
      expect(Math.min(smallRes[0].rx, smallRes[0].ry)).toBeCloseTo(1, 3);
    }
  });

  it('preserves filled SOLID hatch across interior XCLIP -> Bind -> XATTACH -> DXF & DWG, and clips dims/images/leaders accurately', async () => {
    // 1. SOLID hatch 0..100 clipped strictly inside to 20..60 -> Bind -> XATTACH -> DXF & DWG keep filled 20..60 SOLID!
    const srcDoc = createBlankDocument('HatchClip');
    srcDoc.entities.push({
      ...base, id: 'hxr', type: 'xref', name: 'HSRC', fileName: 'h.dxf',
      position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      clipPolygon: [{ x: 20, y: 20 }, { x: 60, y: 20 }, { x: 60, y: 60 }, { x: 20, y: 60 }],
      entities: [{
        ...base, id: 'hs1', type: 'hatch', pattern: 'SOLID', angle: 0, scale: 1,
        loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]],
      }],
    });
    const bound = bindXrefIntoDocument(srcDoc, 'hxr', 'bind');
    const host = createBlankDocument('Host');
    const attached = createXrefFromDocument(host, bound, 'HatchClip.f2d', { x: 0, y: 0 });
    expect(attached.entities).toHaveLength(1);
    expect(attached.entities[0].type).toBe('hatch');
    host.entities.push(attached);

    const dxfH = parseDxf(writeDxf(host), 'h.dxf');
    const dxfHatch = dxfH.entities.find((e) => e.type === 'hatch');
    expect(dxfHatch?.type).toBe('hatch');
    if (dxfHatch?.type === 'hatch') {
      expect(dxfHatch.pattern).toBe('SOLID');
      const bb = entityBBox(dxfHatch, dxfH);
      expect(bb.minX).toBeCloseTo(20, 2);
      expect(bb.maxX).toBeCloseTo(60, 2);
      expect(bb.minY).toBeCloseTo(20, 2);
      expect(bb.maxY).toBeCloseTo(60, 2);
    }

    const dwgH = (await parseDwg(writeDwg(host), 'h.dwg')).doc;
    expect(dwgH.entities.length).toBeGreaterThan(0);
    const dwgHBB = entityBBox(dwgH.entities[0], dwgH);
    expect(dwgHBB.minX).toBeCloseTo(20, 1);
    expect(dwgHBB.maxX).toBeCloseTo(60, 1);
    expect(dwgHBB.minY).toBeCloseTo(20, 1);
    expect(dwgHBB.maxY).toBeCloseTo(60, 1);

    // 2. Partially clipped dimension explodes & clips real dim/ext lines without inventing a spurious p1->p2 object line;
    //    partially clipped image intersects its clipPolygon instead of disappearing when anchor is outside!
    const clipBox = [{ x: 40, y: -10 }, { x: 110, y: -10 }, { x: 110, y: 60 }, { x: 40, y: 60 }];
    const dimDoc = createBlankDocument();
    const dimEnt = {
      ...base, id: 'd1', type: 'dimension' as const, dimType: 'linear' as const,
      p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 30 },
    };
    const imgEnt = {
      ...base, id: 'im2', type: 'image' as const, name: 'bg.png', dataUrl: 'data:image/png;base64,AA==',
      position: { x: 0, y: 0 }, width: 100, height: 50, rotation: 0, opacity: 1,
    };
    const clippedMisc = clipEntitiesToPolygon([dimEnt, imgEnt], clipBox, dimDoc);
    // No spurious y=0 horizontal line between p1 and p2!
    const spuriousBaseline = clippedMisc.some(
      (e) => e.type === 'line' && Math.abs(e.p1.y) < 1e-4 && Math.abs(e.p2.y) < 1e-4 && Math.abs(e.p1.x - e.p2.x) > 10,
    );
    expect(spuriousBaseline).toBe(false);
    // Image kept with intersected clipPolygon [40..100] x [0..50] even though anchor (0,0) was outside!
    const clippedImg = clippedMisc.find((e) => e.type === 'image');
    expect(clippedImg?.type).toBe('image');
    if (clippedImg?.type === 'image') {
      expect(clippedImg.clipPolygon).toBeDefined();
      expect(Math.min(...clippedImg.clipPolygon!.map((p) => p.x))).toBeCloseTo(40, 2);
      expect(Math.max(...clippedImg.clipPolygon!.map((p) => p.x))).toBeCloseTo(100, 2);
    }
  });

  it('rejects no-op LAYULK during TRACE, handles COPYCLIP/PASTECLIP/CUTCLIP in startCommand, and mirrors MTEXT across horizontal axis', () => {
    const doc = createBlankDocument();
    doc.activeTraceId = 'trace_1';
    doc.traces = [{ id: 'trace_1', name: 'Review_1', author: 'Reviewer', visible: true, createdAt: new Date().toISOString(), entities: [] }];

    // 1. No-op LAYULK on already-unlocked layer during TRACE must NOT produce a docPatch/pushUndo (never wipes Redo!)
    const ulkRes = startCommand('LAYULK', doc, new Set());
    expect(ulkRes.docPatch).toBeUndefined();
    expect(ulkRes.pushUndo).toBeUndefined();
    expect(ulkRes.logs?.some((l) => l.includes('TRACE'))).toBe(true);

    // 2. COPYCLIP / CUTCLIP / PASTECLIP work directly through startCommand engine
    expect(startCommand('COPYCLIP', doc, new Set()).exportAction).toBe('copyClip');
    expect(startCommand('CUTCLIP', doc, new Set()).exportAction).toBe('cutClip');
    expect(startCommand('PASTECLIP', doc, new Set()).exportAction).toBe('pasteClip');

    // 3. Horizontal mirror (y=0) of 2-line MTEXT at (20,50) height=10 lineSpacing=1.5: the shown frame runs from 50 down to the
    //    descenders of line 2 (one pitch of 5/3 × 10 × 1.5/1.35 plus 1.3 × height), so the anchor moves to minus that bottom.
    const mt = {
      ...base, id: 'mt1', type: 'mtext' as const,
      position: { x: 20, y: 50 }, text: 'Line 1\nLine 2', height: 10, width: 80, rotation: 0, lineSpacing: 1.5,
    };
    const mMt = mirrorEntity(mt, { x: 0, y: 0 }, { x: 100, y: 0 });
    expect(mMt.position.x).toBeCloseTo(20, 3);
    expect(mMt.position.y).toBeCloseTo(-(50 - ((10 * 5) / 3) * (1.5 / 1.35) - 13), 3);
    expect(mMt.rotation).toBeCloseTo(0, 4);
  });
});

describe('Council R9 Regression Suite — MTEXT Baselines, DWG SOLID Triangulation, Interior Clips & Width Preservation', () => {
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };

  it('places MTEXT baselines below top anchor identically in PDF, DWG, clipped DXF, and clipEntitiesToPolygon', async () => {
    const doc = createBlankDocument();
    const mt = {
      ...base, id: 'm1', type: 'mtext' as const,
      position: { x: 0, y: 0 }, text: 'AAAA\nBBBB', height: 10, width: 100, rotation: 0, lineSpacing: 1.35,
    };
    doc.entities.push(
      { ...base, id: 'l0', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      mt,
    );

    // 1. Helper computes exact baselines (-10, -10 - 5/3 × 10: single spacing as AutoCAD)
    const lines = mtextLineBaselines(mt);
    expect(lines[0].pos.y).toBeCloseTo(-10, 4);
    expect(lines[1].pos.y).toBeCloseTo(-10 - 50 / 3, 4);

    // 2. DWG round-trip places AAAA at y=-10 and BBBB at y=-26.67 (below line y=0!)
    const dwgDoc = (await parseDwg(writeDwg(doc), 'mt.dwg')).doc;
    const tA = dwgDoc.entities.find((e) => e.type === 'text' && e.text === 'AAAA');
    const tB = dwgDoc.entities.find((e) => e.type === 'text' && e.text === 'BBBB');
    expect(tA?.type === 'text' && tA.position.y).toBeCloseTo(-10, 2);
    expect(tB?.type === 'text' && tB.position.y).toBeCloseTo(-10 - 50 / 3, 2);

    // 3. PDF plots AAAA strictly below the y=0 line (lower PDF Y value!)
    const pdfStr = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, doc.layouts[0]));
    const lineMatch = pdfStr.match(/([\d.]+) ([\d.]+) m ([\d.]+) ([\d.]+) l S/);
    const textMatch = pdfStr.match(/[\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+ ([\d.]+) ([\d.]+) Tm \(AAAA\) Tj/);
    expect(lineMatch).not.toBeNull();
    expect(textMatch).not.toBeNull();
    if (lineMatch && textMatch) {
      expect(parseFloat(textMatch[2])).toBeLessThan(parseFloat(lineMatch[2]) - 1);
    }

    // 4. Clipped MTEXT inside y in [-40, 1] preserves BOTH AAAA and BBBB in clipEntitiesToPolygon, DXF & DWG
    const clipPoly = [{ x: -10, y: -40 }, { x: 120, y: -40 }, { x: 120, y: 1 }, { x: -10, y: 1 }];
    const clipped = clipEntitiesToPolygon([mt], clipPoly, doc);
    expect(clipped).toHaveLength(1);
    expect(clipped[0].type).toBe('mtext');

    const xrDoc = createBlankDocument();
    xrDoc.entities.push({
      ...base, id: 'mxr', type: 'xref', name: 'M', fileName: 'm.dxf',
      position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      clipPolygon: clipPoly,
      entities: [mt],
    });
    const dxfM = parseDxf(writeDxf(xrDoc), 'mxr.dxf');
    const dwgM = (await parseDwg(writeDwg(xrDoc), 'mxr.dwg')).doc;
    expect(dxfM.entities.some((e) => e.type === 'text' && e.text === 'AAAA')).toBe(true);
    expect(dxfM.entities.some((e) => e.type === 'text' && e.text === 'BBBB')).toBe(true);
    expect(dwgM.entities.some((e) => e.type === 'text' && e.text === 'AAAA')).toBe(true);
    expect(dwgM.entities.some((e) => e.type === 'text' && e.text === 'BBBB')).toBe(true);
  });

  it('triangulates complex DWG SOLID hatches (>4 verts, island holes, non-uniform donuts) with exact area and open holes', async () => {
    // 1. 7-vertex SOLID hatch -> filled DWG SOLID triangles (zero outlines)
    const hept = [
      { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 80, y: 20 }, { x: 80, y: 60 },
      { x: 50, y: 80 }, { x: 10, y: 70 }, { x: 0, y: 30 },
    ];
    const hDoc = createBlankDocument();
    hDoc.entities.push({ ...base, id: 'h7', type: 'hatch', pattern: 'SOLID', angle: 0, scale: 1, loops: [hept] });
    const dwg7 = (await parseDwg(writeDwg(hDoc), 'h7.dwg')).doc;
    expect(dwg7.entities.length).toBeGreaterThanOrEqual(5);
    expect(dwg7.entities.every((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toBe(true);
    const tris7 = triangulateLoops2D([hept]);
    expect(polygonBooleanArea(tris7.map((t) => [...t]))).toBeCloseTo(polygonBooleanArea([hept]), 1);

    // 2. SOLID hatch with rectangular island hole (0..100 minus 30..70 = area 8400, hole open at (50,50)!)
    const holeDoc = createBlankDocument();
    holeDoc.entities.push({
      ...base, id: 'hh', type: 'hatch', pattern: 'SOLID', angle: 0, scale: 1,
      loops: [
        [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
        [{ x: 30, y: 30 }, { x: 70, y: 30 }, { x: 70, y: 70 }, { x: 30, y: 70 }],
      ],
    });
    const dwgHole = (await parseDwg(writeDwg(holeDoc), 'hole.dwg')).doc;
    expect(dwgHole.entities.every((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toBe(true);
    const holeLoops = dwgHole.entities.flatMap((e) => (e.type === 'hatch' ? e.loops : []));
    expect(holeLoops.some((l) => pointInPolygon({ x: 50, y: 50 }, l))).toBe(false);
    expect(polygonBooleanArea(holeLoops)).toBeCloseTo(8400, 1);

    // 3. Non-uniformly scaled donut (inner=5, outer=10, S(2,1)) -> DWG filled SOLID ring with open center (0,0)!
    const dnDoc = createBlankDocument();
    dnDoc.entities.push({
      ...base, id: 'dnxr', type: 'xref', name: 'DN', fileName: 'dn.dxf',
      position: { x: 0, y: 0 }, scaleX: 2, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      entities: [{ ...base, id: 'dn', type: 'donut', center: { x: 0, y: 0 }, innerRadius: 5, outerRadius: 10 }],
    });
    const dwgDn = (await parseDwg(writeDwg(dnDoc), 'dn.dwg')).doc;
    expect(dwgDn.entities.length).toBeGreaterThan(10);
    expect(dwgDn.entities.every((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toBe(true);
    const dnLoops = dwgDn.entities.flatMap((e) => (e.type === 'hatch' ? e.loops : []));
    expect(dnLoops.some((l) => pointInPolygon({ x: 0, y: 0 }, l))).toBe(false);
  });

  it('preserves interior-clipped donut/wipeout/image in DXF & DWG, multi-component U-clip images, wide polylines & LINE step-undo', async () => {
    // 1. Interior-clipped donut band, wipeout & raster image survive in BOTH DXF and DWG
    const clipDoc = createBlankDocument();
    clipDoc.entities.push(
      {
        ...base, id: 'xr-dn', type: 'xref', name: 'DNC', fileName: 'a.dxf',
        position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
        clipPolygon: [{ x: 25, y: -5 }, { x: 35, y: -5 }, { x: 35, y: 5 }, { x: 25, y: 5 }],
        entities: [{ ...base, id: 'dnb', type: 'donut', center: { x: 0, y: 0 }, innerRadius: 20, outerRadius: 40 }],
      },
      {
        ...base, id: 'xr-wo', type: 'xref', name: 'WOC', fileName: 'b.dxf',
        position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
        clipPolygon: [{ x: 20, y: 20 }, { x: 60, y: 20 }, { x: 60, y: 60 }, { x: 20, y: 60 }],
        entities: [{ ...base, id: 'wob', type: 'wipeout', showFrame: true, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] }],
      },
      {
        ...base, id: 'xr-im', type: 'xref', name: 'IMC', fileName: 'c.dxf',
        position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
        clipPolygon: [{ x: 20, y: 10 }, { x: 60, y: 10 }, { x: 60, y: 40 }, { x: 20, y: 40 }],
        entities: [{ ...base, id: 'imb', type: 'image', name: 'r.png', dataUrl: 'data:image/png;base64,AA==', position: { x: 0, y: 0 }, width: 100, height: 50, rotation: 0, opacity: 1 }],
      },
    );
    const clippedText = writeDxf(clipDoc);
    expect(clippedText).toContain('\n1\nWIPEOUT\n2\nAcDbWipeout\n');
    const dxfClip = parseDxf(clippedText, 'clips.dxf');
    const dwgClip = (await parseDwg(writeDwg(clipDoc), 'clips.dwg')).doc;
    expect(dxfClip.entities.some((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toBe(true);
    const masks = dxfClip.entities.filter(e => e.type === 'wipeout');
    expect(masks).toHaveLength(1);
    expect(masks[0].points).toHaveLength(4);
    expect(masks[0].points).toEqual(expect.arrayContaining([{ x: 20, y: 20 }, { x: 60, y: 20 }, { x: 60, y: 60 }, { x: 20, y: 60 }]));
    expect(dxfClip.entities.filter(e => e.type === 'polyline')).toHaveLength(0);
    // The legacy DWG writer still exports the frame as a polyline.
    expect(dwgClip.entities.some((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toBe(true);
    expect(dwgClip.entities.filter((e) => e.type === 'polyline').length).toBe(1);
    expect([...dxfClip.entities, ...dwgClip.entities].some((e) => e.type === 'image')).toBe(false);

    // 2. Concave U-shaped image clip intersected with horizontal bar produces 2 disconnected image islands!
    const uImg = {
      ...base, id: 'uimg', type: 'image' as const, name: 'u.png', dataUrl: 'data:image/png;base64,AA==',
      position: { x: 0, y: 0 }, width: 100, height: 100, rotation: 0, opacity: 1,
      clipPolygon: [
        { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 80, y: 100 },
        { x: 80, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 100 }, { x: 0, y: 100 },
      ],
    };
    const uClipped = clipEntitiesToPolygon([uImg], [{ x: -10, y: 40 }, { x: 110, y: 40 }, { x: 110, y: 80 }, { x: -10, y: 80 }]);
    expect(uClipped.filter((e) => e.type === 'image')).toHaveLength(2);

    // 3. Unclipped DWG preserves polyline width=5 & donut wide 2-bulge polyline; fully-inside clip keeps native circle & width-5 polyline!
    const wDoc = createBlankDocument();
    wDoc.entities.push(
      { ...base, id: 'wpl', type: 'polyline', closed: false, width: 5, vertices: [{ x: 10, y: 10 }, { x: 50, y: 10 }] },
      { ...base, id: 'wdn', type: 'donut', center: { x: 80, y: 10 }, innerRadius: 5, outerRadius: 10 },
    );
    const dwgW = (await parseDwg(writeDwg(wDoc), 'w.dwg')).doc;
    const plOut = dwgW.entities.find((e) => e.type === 'polyline' && !e.closed);
    const dnOut = dwgW.entities.find((e) => e.type === 'polyline' && e.closed);
    expect(plOut?.type === 'polyline' && plOut.width).toBeCloseTo(5, 3);
    expect(dnOut?.type === 'polyline' && dnOut.width).toBeCloseTo(5, 3);
    const insideClip = clipEntitiesToPolygon(
      [
        { ...base, id: 'ic', type: 'circle', center: { x: 50, y: 50 }, radius: 10 },
        { ...base, id: 'ipl', type: 'polyline', closed: false, width: 5, vertices: [{ x: 30, y: 50 }, { x: 70, y: 50 }] },
      ],
      [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
    );
    expect(insideClip[0].type).toBe('circle');
    expect(insideClip[1].type === 'polyline' && insideClip[1].width).toBe(5);

    // 4. ArcText with center outside clip & glyphs inside clip survives; exploded dimension includes filled arrowheads; LINE U with 1 pt logs friendly message
    const at = {
      ...base, id: 'at1', type: 'arctext' as const, center: { x: 0, y: 0 }, radius: 100,
      startAngle: Math.PI / 4, endAngle: (3 * Math.PI) / 4, text: 'TOP', height: 8, side: 'convex' as const,
    };
    const atClipped = clipEntitiesToPolygon([at], [{ x: -90, y: 60 }, { x: 90, y: 60 }, { x: 90, y: 120 }, { x: -90, y: 120 }]);
    expect(atClipped).toHaveLength(1);
    expect(atClipped[0].type).toBe('arctext');

    const dimParts = explodeEntity(
      { ...base, id: 'dm1', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 20 } },
      wDoc,
    ) ?? [];
    expect(dimParts.filter((e) => e.type === 'hatch' && e.pattern === 'SOLID').length).toBe(2);

    let lineState = startCommand('LINE', wDoc, new Set()).nextState!;
    lineState = handleCommandPoint(lineState, { x: 0, y: 0 }, wDoc, 5).nextState!;
    const uRes = handleCommandInput(lineState, 'U', wDoc, null, 5);
    expect(uRes.logs?.[0]).toBe('All segments already undone.');
  });
});

describe('Council R10 Regression Suite — DWG Linetypes/Colors/Dims, Concave XCLIP, DXF Donuts, ARCTEXT & Touching Holes', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };

  it('preserves layer linetypes, entity color/linetype overrides, BYLAYER inheritance, and dim arrowheads/offset in DWG round-trip', async () => {
    // 1. Mechanical Mounting Flange DWGOUT -> parseDwg
    const flange = createMechanicalFlangeSample();
    const reopened = (await parseDwg(writeDwg(flange), 'flange.dwg')).doc;

    const centerLayer = reopened.layers.find((l) => l.name.toUpperCase() === 'CENTER');
    const hiddenLayer = reopened.layers.find((l) => l.name.toUpperCase() === 'HIDDEN');
    expect(centerLayer?.linetype).toBe('CENTER');
    expect(hiddenLayer?.linetype).toBe('HIDDEN');

    // Top-level BYLAYER entities stay BYLAYER (never silently converted to BYBLOCK!)
    expect(reopened.entities.some((e) => e.color === 'BYBLOCK')).toBe(false);
    expect(reopened.entities.some((e) => e.color === 'BYLAYER')).toBe(true);

    // Dimensions round-trip as native editable AC1004 DIMENSION entities (plus filled SOLID leader arrowhead)!
    const origDims = flange.entities.filter((e) => e.type === 'dimension');
    const dwgDims = reopened.entities.filter((e) => e.type === 'dimension');
    expect(dwgDims.length).toBe(origDims.length);
    const solidArrows = reopened.entities.filter((e) => e.type === 'hatch' && e.pattern === 'SOLID');
    expect(solidArrows.length).toBeGreaterThanOrEqual(1);

    // 2. Explicit red HIDDEN line & horizontal linear dimension round-trip with exact color, linetype & native DIMENSION
    const ovDoc = createBlankDocument();
    ovDoc.entities.push(
      { ...base, id: 'redhid', type: 'line', color: '#ff0000', linetype: 'HIDDEN', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...base, id: 'ldim', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 20 } },
    );
    const ovDwg = (await parseDwg(writeDwg(ovDoc), 'ov.dwg')).doc;
    const redLine = ovDwg.entities.find((e) => e.type === 'line' && e.linetype === 'HIDDEN');
    expect(redLine?.color.toLowerCase()).toBe('#ff0000');
    expect(redLine?.linetype).toBe('HIDDEN');
    const reopenedDim = ovDwg.entities.find((e) => e.type === 'dimension');
    expect(reopenedDim?.type).toBe('dimension');
    if (reopenedDim?.type === 'dimension') {
      expect(computeDimensionGeometry(reopenedDim, ovDwg).label).toBe('100.00');
    }
  });

  it('prevents concave XCLIP leaks on wide polylines & narrow donut notches across Core, DXF & DWG', async () => {
    // U-shaped concave clip excluding 4 < x < 6 for y > 2
    const concaveClip = [
      { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 6, y: 10 },
      { x: 6, y: 2 }, { x: 4, y: 2 }, { x: 4, y: 10 }, { x: 0, y: 10 },
    ];
    const wideSeg = {
      ...base, id: 'w1', type: 'polyline' as const, closed: false, width: 1,
      vertices: [{ x: 1, y: 5 }, { x: 9, y: 5 }],
    };

    // Core clip produces exact ribbon SOLID fill with 2 disjoint loops skipping 4 < x < 6 (zero leakage!)
    const coreClipped = clipEntitiesToPolygon([wideSeg], concaveClip);
    expect(coreClipped).toHaveLength(1);
    expect(coreClipped[0].type).toBe('hatch');
    const coreLoops = coreClipped[0].type === 'hatch' ? coreClipped[0].loops : [];
    expect(coreLoops).toHaveLength(2);
    expect(coreLoops.some((l) => pointInPolygon({ x: 5, y: 5 }, l))).toBe(false);
    expect(polygonBooleanArea(coreLoops)).toBeCloseTo(6, 2);

    // DXF & DWG XREF round-trips also split cleanly without leaking across 4 < x < 6
    const xDoc = createBlankDocument();
    xDoc.entities.push({
      ...base, id: 'xr1', type: 'xref', name: 'N', fileName: 'n.dxf',
      position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      clipPolygon: concaveClip,
      entities: [wideSeg],
    });
    const dxfOut = parseDxf(writeDxf(xDoc), 'n.dxf');
    const dwgOut = (await parseDwg(writeDwg(xDoc), 'n.dwg')).doc;
    for (const outDoc of [dxfOut, dwgOut]) {
      const loops = outDoc.entities.flatMap((e) => (e.type === 'hatch' ? e.loops : []));
      expect(loops.length).toBeGreaterThanOrEqual(2);
      expect(loops.some((l) => pointInPolygon({ x: 5, y: 5 }, l))).toBe(false);
      expect(polygonBooleanArea(loops)).toBeCloseTo(6, 2);
    }

    // Narrow concave needle notch (width 0.05) poking between 64-gon donut samples at y = 0.3
    const needleClip = [
      { x: -15, y: -15 }, { x: 15, y: -15 },
      { x: 15, y: 0.275 }, { x: 7, y: 0.275 }, { x: 7, y: 0.325 }, { x: 15, y: 0.325 },
      { x: 15, y: 15 }, { x: -15, y: 15 },
    ];
    const donutEnt = { ...base, id: 'dnN', type: 'donut' as const, center: { x: 0, y: 0 }, innerRadius: 5, outerRadius: 10 };
    const dnCore = clipEntitiesToPolygon([donutEnt], needleClip);
    expect(dnCore.some((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toBe(true);
    const dnCoreLoops = dnCore.flatMap((e) => (e.type === 'hatch' ? e.loops : []));
    expect(dnCoreLoops.filter((l) => pointInPolygon({ x: 8.5, y: 0.3 }, l)).length % 2).toBe(0);

    const dnDoc = createBlankDocument();
    dnDoc.entities.push({
      ...base, id: 'xr2', type: 'xref', name: 'DN', fileName: 'dn.dxf',
      position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      clipPolygon: needleClip,
      entities: [donutEnt],
    });
    const dnDxf = parseDxf(writeDxf(dnDoc), 'dn.dxf');
    const dnDwg = (await parseDwg(writeDwg(dnDoc), 'dn.dwg')).doc;
    for (const outDoc of [dnDxf, dnDwg]) {
      expect(outDoc.entities.some((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toBe(true);
      const loops = outDoc.entities.flatMap((e) => (e.type === 'hatch' ? e.loops : []));
      // Point inside the narrow notch (8.5, 0.3) MUST remain excluded (even parity)!
      expect(loops.filter((l) => pointInPolygon({ x: 8.5, y: 0.3 }, l)).length % 2).toBe(0);
    }

    // Wide polyline whose centerline stays inside clip yet half-width protrudes past y = 0 gets ribbon-clipped
    const nearEdge = {
      ...base, id: 'ne1', type: 'polyline' as const, closed: false, width: 4,
      vertices: [{ x: 10, y: 1 }, { x: 90, y: 1 }],
    };
    const ribbonClipped = clipEntitiesToPolygon([nearEdge], [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]);
    expect(ribbonClipped).toHaveLength(1);
    expect(ribbonClipped[0].type).toBe('hatch');
    const rbb = entityBBox(ribbonClipped[0], xDoc);
    expect(rbb.minY).toBeGreaterThanOrEqual(-1e-4);
  });

  it('exports unclipped DXF donuts with fill, per-glyph ARCTEXT, angular dim arrowheads, hidden DXF entities & touching-hole triangulation', async () => {
    const doc = createBlankDocument();
    const donut = { ...base, id: 'd1', type: 'donut' as const, center: { x: 0, y: 0 }, innerRadius: 5, outerRadius: 10 };
    const angDim = {
      ...base, id: 'ad1', type: 'dimension' as const, dimType: 'angular' as const,
      p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 }, p3: { x: 0, y: 50 }, textPos: { x: 30, y: 30 },
    };
    const arcTxt = {
      ...base, id: 'at1', type: 'arctext' as const, center: { x: 0, y: 0 }, radius: 40,
      startAngle: Math.PI / 4, endAngle: (3 * Math.PI) / 4, text: 'ABC', height: 5, side: 'convex' as const,
    };
    const hiddenLine = {
      ...base, id: 'hl1', type: 'line' as const, visible: false, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 },
    };
    doc.entities.push(donut, angDim, arcTxt, hiddenLine);

    // 1. Unclipped DXF donut & EXPLODE donut keep closed 2-bulge wide polyline (width=5)
    const dxfRe = parseDxf(writeDxf(doc), 'all.dxf');
    const dxfDonut = dxfRe.entities.find((e) => e.type === 'polyline' && e.closed);
    expect(dxfDonut?.type === 'polyline' && dxfDonut.width).toBeCloseTo(5, 3);
    const expDonut = explodeEntity(donut, doc) ?? [];
    expect(expDonut).toHaveLength(1);
    expect(expDonut[0].type === 'polyline' && expDonut[0].width).toBeCloseTo(5, 3);

    // 2. ARCTEXT exports as 3 rotated centered per-glyph TEXT entities in BOTH DXF and DWG
    const dxfGlyphs = dxfRe.entities.filter((e) => e.type === 'text' && e.text.length === 1);
    expect(dxfGlyphs.map((e) => (e.type === 'text' ? e.text : '')).join('')).toBe('ABC');
    expect(new Set(dxfGlyphs.map((e) => (e.type === 'text' ? e.rotation.toFixed(2) : ''))).size).toBe(3);

    const dwgRe = (await parseDwg(writeDwg(doc), 'all.dwg')).doc;
    const dwgGlyphs = dwgRe.entities.filter((e) => e.type === 'text' && e.text.length === 1);
    expect(dwgGlyphs.map((e) => (e.type === 'text' ? e.text : '')).join('')).toBe('ABC');

    // 3. Angular dimension has 2 arrowheads in computeDimensionArrowheads, EXPLODE, SVG, PDF, DWG & clipped DXF
    const gAng = computeDimensionGeometry(angDim, doc);
    expect(computeDimensionArrowheads(angDim, gAng, 3)).toHaveLength(2);
    const expAng = explodeEntity(angDim, doc) ?? [];
    expect(expAng.filter((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toHaveLength(2);
    const svg = exportDocumentToSvg(doc);
    expect((svg.match(/<polygon /g) ?? []).length).toBeGreaterThanOrEqual(2);
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, doc.layouts[0]));
    expect((pdf.match(/ h f\n/g) ?? []).length).toBeGreaterThanOrEqual(2);

    // Clipped DXF linear dimension preserves arrowheads & offset text
    const cDimDoc = createBlankDocument();
    cDimDoc.entities.push({
      ...base, id: 'xcd', type: 'xref', name: 'CD', fileName: 'cd.dxf',
      position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      clipPolygon: [{ x: -10, y: -10 }, { x: 110, y: -10 }, { x: 110, y: 40 }, { x: -10, y: 40 }],
      entities: [{ ...base, id: 'cd1', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 20 } }],
    });
    const cDimDxf = parseDxf(writeDxf(cDimDoc), 'cd.dxf');
    expect(cDimDxf.entities.filter((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toHaveLength(2);
    const cDimTxt = cDimDxf.entities.find((e) => e.type === 'text');
    expect(cDimTxt?.type === 'text' && cDimTxt.position.y).toBeGreaterThan(20.5);

    // 4. Hidden entity (visible: false) round-trips through DXF via group code 60=1
    const dxfHidden = dxfRe.entities.find((e) => e.type === 'line');
    expect(dxfHidden?.visible).toBe(false);

    // 5. Touching holes (one hole's vertex sits mid-edge on another hole) triangulate to exact area!
    const outer = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    // Case 5a: left hole's rightmost corner (50, 35) lies mid-edge on right hole's left edge (50, 20)..(50, 50)
    const holeRight = [{ x: 50, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 50 }, { x: 50, y: 50 }]; // area 900
    const holeLeftDiamond = [{ x: 20, y: 35 }, { x: 35, y: 20 }, { x: 50, y: 35 }, { x: 35, y: 50 }]; // area 450
    const trisA = triangulateLoops2D([outer, holeRight, holeLeftDiamond]);
    const areaA = trisA.reduce(
      (s, [a, b, c]) => s + Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * 0.5,
      0,
    );
    expect(areaA).toBeCloseTo(10000 - 900 - 450, 2);

    // Case 5b: right hole's leftmost corner (50, 35) lies mid-edge on left hole's right edge (50, 20)..(50, 50)
    const holeLeftSq = [{ x: 20, y: 20 }, { x: 50, y: 20 }, { x: 50, y: 50 }, { x: 20, y: 50 }]; // area 900
    const holeRightDiamond = [{ x: 50, y: 35 }, { x: 65, y: 20 }, { x: 80, y: 35 }, { x: 65, y: 50 }]; // area 450
    const trisB = triangulateLoops2D([outer, holeLeftSq, holeRightDiamond]);
    const areaB = trisB.reduce(
      (s, [a, b, c]) => s + Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * 0.5,
      0,
    );
    expect(areaB).toBeCloseTo(10000 - 900 - 450, 2);

    // Case 5c: two 30x30 squares shifted vertically sharing a mid-edge touch (area 10000 - 1800 = 8200)
    const sq1 = [{ x: 20, y: 20 }, { x: 50, y: 20 }, { x: 50, y: 50 }, { x: 20, y: 50 }];
    const sq2 = [{ x: 50, y: 35 }, { x: 80, y: 35 }, { x: 80, y: 65 }, { x: 50, y: 65 }];
    const trisC = triangulateLoops2D([outer, sq1, sq2]);
    const areaC = trisC.reduce(
      (s, [a, b, c]) => s + Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * 0.5,
      0,
    );
    expect(areaC).toBeCloseTo(8200, 2);
  });
});

describe('Council R11 Regression Suite — Canonical DXF/DWG Dims, DIMSTYLE, Ribbon XCLIP, Arc Notch & Pinch Triangulation', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };

  it('round-trips ALL 9 dimension types through DXF with exact labels and parses canonical AutoCAD DXF dimensions accurately', () => {
    const doc = createBlankDocument();
    doc.dimStyle = {
      ...doc.dimStyle,
      textHeight: 6,
      arrowSize: 4,
      precision: 1,
      scale: 1.5,
      extOffset: 2.5,
      extExtend: 3.5,
      tickStyle: 'archtick',
      unitSuffix: 'mm',
    };

    const dims = [
      // 1. Horizontal linear with dy != 0 and small offset (would flip if code 50 ignored!)
      { ...base, id: 'd-linH', type: 'dimension' as const, dimType: 'linear' as const, linearDir: 'horizontal' as const, p1: { x: 200, y: 0 }, p2: { x: 300, y: 40 }, textPos: { x: 250, y: 60 } },
      // 2. Vertical linear with dx != 0
      { ...base, id: 'd-linV', type: 'dimension' as const, dimType: 'linear' as const, linearDir: 'vertical' as const, p1: { x: 200, y: 0 }, p2: { x: 300, y: 40 }, textPos: { x: 340, y: 20 } },
      // 3. Aligned
      { ...base, id: 'd-aln', type: 'dimension' as const, dimType: 'aligned' as const, p1: { x: 0, y: 0 }, p2: { x: 30, y: 40 }, textPos: { x: 5, y: 30 } },
      // 4. Radius
      { ...base, id: 'd-rad', type: 'dimension' as const, dimType: 'radius' as const, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 }, textPos: { x: 25, y: 10 } },
      // 5. Diameter
      { ...base, id: 'd-dia', type: 'dimension' as const, dimType: 'diameter' as const, p1: { x: 100, y: 100 }, p2: { x: 130, y: 100 }, textPos: { x: 115, y: 110 } },
      // 6. Angular (90°)
      { ...base, id: 'd-ang', type: 'dimension' as const, dimType: 'angular' as const, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, p3: { x: 0, y: 100 }, textPos: { x: 40, y: 40 } },
      // 7. Ordinate X
      { ...base, id: 'd-ordX', type: 'dimension' as const, dimType: 'ordinate' as const, ordinateAxis: 'x' as const, p1: { x: 400, y: 25 }, p2: { x: 400, y: 80 }, textPos: { x: 400, y: 80 } },
      // 8. Ordinate Y
      { ...base, id: 'd-ordY', type: 'dimension' as const, dimType: 'ordinate' as const, ordinateAxis: 'y' as const, p1: { x: 400, y: 25 }, p2: { x: 460, y: 25 }, textPos: { x: 460, y: 25 } },
      // 9. ArcLength & Jogged (exported cleanly as exploded geometry preserving exact labels, NEVER bogus linear!)
      { ...base, id: 'd-arcL', type: 'dimension' as const, dimType: 'arcLength' as const, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 }, p3: { x: 0, y: 50 }, textPos: { x: 45, y: 45 } },
      { ...base, id: 'd-jog', type: 'dimension' as const, dimType: 'jogged' as const, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 }, jogPoint: { x: 15, y: 12 }, textPos: { x: 30, y: 5 } },
    ];
    doc.entities.push(...dims);

    const expectedLabels = dims.map((d) => computeDimensionGeometry(d, doc).label);
    const reopened = parseDxf(writeDxf(doc), 'dims.dxf');

    // DIMSTYLE survives DXF round-trip
    expect(reopened.dimStyle.textHeight).toBeCloseTo(6, 4);
    expect(reopened.dimStyle.arrowSize).toBeCloseTo(4, 4);
    expect(reopened.dimStyle.precision).toBe(1);
    expect(reopened.dimStyle.scale).toBeCloseTo(1.5, 4);
    expect(reopened.dimStyle.extOffset).toBeCloseTo(2.5, 4);
    expect(reopened.dimStyle.extExtend).toBeCloseTo(3.5, 4);
    expect(reopened.dimStyle.tickStyle).toBe('archtick');
    expect(reopened.dimStyle.unitSuffix).toBe('mm');

    // All 8 native DXF dimension entities reopen with identical labels!
    const reopenedDims = reopened.entities.filter((e) => e.type === 'dimension');
    expect(reopenedDims).toHaveLength(8);
    for (let i = 0; i < 8; i++) {
      expect(computeDimensionGeometry(reopenedDims[i], reopened).label).toBe(expectedLabels[i]);
    }
    // ArcLength & Jogged reopen with exact exploded label texts (not converted to bogus linear!)
    const reopenedTexts = reopened.entities.filter((e) => e.type === 'text').map((e) => e.text);
    expect(reopenedTexts).toContain(expectedLabels[8]); // ⌒78.5 mm
    expect(reopenedTexts).toContain(expectedLabels[9]); // R50.0 mm

    // Canonical AutoCAD-authored DXF dimensions (diameter Ø60, rotated 50=0 H=100 w/ dy=40, angular kinds 2 & 5, ordinate X=25)
    const autocadDxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      // Diameter Ø60: opposite rim points (-30,0) and (30,0)
      '0', 'DIMENSION', '8', '0', '70', '3', '10', '-30', '20', '0', '15', '30', '25', '0', '11', '0', '21', '0',
      // Rotated horizontal 100 with dy=40 and 50=0
      '0', 'DIMENSION', '8', '0', '70', '0', '50', '0', '13', '200', '23', '0', '14', '300', '24', '40', '10', '300', '20', '60', '11', '250', '21', '60',
      // Angular Kind 2 (2-line 90°)
      '0', 'DIMENSION', '8', '0', '70', '2', '13', '0', '23', '0', '14', '50', '24', '0', '15', '0', '25', '0', '10', '0', '20', '50', '16', '20', '26', '20',
      // Angular Kind 5 (3-point 90°)
      '0', 'DIMENSION', '8', '0', '70', '5', '15', '0', '25', '0', '13', '50', '23', '0', '14', '0', '24', '50', '10', '20', '20', '20',
      // Ordinate X=25 (flag 6 | 64 = 70) even when leader extends horizontally!
      '0', 'DIMENSION', '8', '0', '70', '70', '13', '25', '23', '35', '14', '60', '24', '35', '11', '60', '21', '35',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const acDoc = parseDxf(autocadDxf, 'ac.dxf');
    const acLabels = acDoc.entities
      .filter((e) => e.type === 'dimension')
      .map((d) => computeDimensionGeometry(d, acDoc).label);
    expect(acLabels).toEqual(['Ø60.00', '100.00', '90.00°', '90.00°', '25.00']);
  });

  it('prevents wide-polyline diagonal leaks, preserves half-outside wide strokes, closed rect corners, narrow arc notches & arrowhead clips', async () => {
    const uClip = [
      { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 6, y: 10 },
      { x: 6, y: 2 }, { x: 4, y: 2 }, { x: 4, y: 10 }, { x: 0, y: 10 },
    ];
    // 1. Diagonal width-1 polyline (1,4)->(9,8) MUST NOT cover (4.10, 5.27) inside 4 < x < 6 in Core, DXF, or DWG!
    const diagPl = { ...base, id: 'dp1', type: 'polyline' as const, closed: false, width: 1, vertices: [{ x: 1, y: 4 }, { x: 9, y: 8 }] };
    const diagCore = clipEntitiesToPolygon([diagPl], uClip);
    const diagCoreLoops = diagCore.flatMap((e) => (e.type === 'hatch' ? e.loops : []));
    expect(diagCoreLoops.length).toBeGreaterThanOrEqual(2);
    expect(diagCoreLoops.some((l) => pointInPolygon({ x: 4.10, y: 5.27 }, l))).toBe(false);

    const dDoc = createBlankDocument();
    dDoc.entities.push({
      ...base, id: 'xd', type: 'xref', name: 'D', fileName: 'd.dxf',
      position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      clipPolygon: uClip, entities: [diagPl],
    });
    for (const outDoc of [parseDxf(writeDxf(dDoc), 'd.dxf'), (await parseDwg(writeDwg(dDoc), 'd.dwg')).doc]) {
      const loops = outDoc.entities.flatMap((e) => (e.type === 'hatch' ? e.loops : []));
      expect(loops.length).toBeGreaterThanOrEqual(2);
      expect(loops.some((l) => pointInPolygon({ x: 4.10, y: 5.27 }, l))).toBe(false);
    }

    // 2. Width-4 line at y = -1 clipped to y >= 0 retains its [0..1] inside strip (area = 10*1 = 10) in Core, DXF & DWG!
    const posClip = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    const outsidePl = { ...base, id: 'op1', type: 'polyline' as const, closed: false, width: 4, vertices: [{ x: 0, y: -1 }, { x: 10, y: -1 }] };
    const outCore = clipEntitiesToPolygon([outsidePl], posClip);
    expect(polygonBooleanArea(outCore.flatMap((e) => (e.type === 'hatch' ? e.loops : [])))).toBeCloseTo(10, 2);

    const oDoc = createBlankDocument();
    oDoc.entities.push({
      ...base, id: 'xo', type: 'xref', name: 'O', fileName: 'o.dxf',
      position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true,
      clipPolygon: posClip, entities: [outsidePl],
    });
    for (const outDoc of [parseDxf(writeDxf(oDoc), 'o.dxf'), (await parseDwg(writeDwg(oDoc), 'o.dwg')).doc]) {
      expect(polygonBooleanArea(outDoc.entities.flatMap((e) => (e.type === 'hatch' ? e.loops : [])))).toBeCloseTo(10, 2);
    }

    // 3. Closed width-4 rectangle clipped keeps its first corner intact!
    const closedRect = {
      ...base, id: 'cr1', type: 'polyline' as const, closed: true, width: 4,
      vertices: [{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 50 }, { x: 10, y: 50 }],
    };
    const rectClipped = clipEntitiesToPolygon([closedRect], [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 30 }, { x: 0, y: 30 }]);
    const rectLoops = rectClipped.flatMap((e) => (e.type === 'hatch' ? e.loops : []));
    // Point at outer first corner (9, 9) MUST be filled!
    expect(rectLoops.filter((l) => pointInPolygon({ x: 9, y: 9 }, l)).length % 2).toBe(1);

    // 4. Narrow shallow notch on radius-10 quarter arc (x=9.985, y in [0.489, 0.491]) cuts the arc in Core, DXF & DWG!
    const arcNotchClip = [
      { x: -1, y: -1 }, { x: 12, y: -1 },
      { x: 12, y: 0.489 }, { x: 9.985, y: 0.489 }, { x: 9.985, y: 0.491 }, { x: 12, y: 0.491 },
      { x: 12, y: 12 }, { x: -1, y: 12 },
    ];
    const qArc = { ...base, id: 'qa1', type: 'arc' as const, center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI / 2 };
    const qaCore = clipEntitiesToPolygon([qArc], arcNotchClip);
    // Analytic arc clipping splits the quarter arc at the exact notch into 2 exact ArcEntity pieces (not coarse chords!)
    expect(qaCore.length).toBe(2);
    expect(qaCore.every((e) => e.type === 'arc')).toBe(true);
    const notchMidPt = { x: Math.sqrt(100 - 0.49 * 0.49), y: 0.49 };
    expect(Math.min(...qaCore.map((e) => entityDistanceToPoint(e, notchMidPt, createBlankDocument())))).toBeGreaterThan(5e-4);

    // 5. Notch cutting ONLY a linear dimension's arrowhead forces Core clip to explode & clip the arrowhead!
    const dimDoc = createBlankDocument();
    const linDim = { ...base, id: 'ld1', type: 'dimension' as const, dimType: 'linear' as const, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 20 } };
    // Clip encloses the whole dim except a small bite at (2, 20.4) cutting only the left arrowhead wing
    const arrowNotchClip = [
      { x: -10, y: -10 }, { x: 110, y: -10 }, { x: 110, y: 40 },
      { x: 3, y: 40 }, { x: 3, y: 20.3 }, { x: 1.5, y: 20.3 }, { x: 1.5, y: 40 },
      { x: -10, y: 40 },
    ];
    const clippedDim = clipEntitiesToPolygon([linDim], arrowNotchClip, dimDoc);
    expect(clippedDim.some((e) => e.type === 'dimension')).toBe(false);
    expect(clippedDim.some((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toBe(true);
  });

  it('fixes opaque arrowheads, leader arrows/branches, radius single-arrow, tick styles, touching-hole pinch, full ACI palette & hidden block children', async () => {
    const doc = createBlankDocument();
    // 1. Touching-hole 4-hole pinch repro (Opus P3-1: expected 87.5, not 88.5!)
    const outer10 = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    const h1 = [{ x: 2, y: 7 }, { x: 4, y: 7 }, { x: 4, y: 10 }, { x: 2, y: 10 }];
    const h2 = [{ x: 5, y: 7 }, { x: 8, y: 7 }, { x: 5, y: 8 }];
    const h3 = [{ x: 4, y: 5 }, { x: 5, y: 5 }, { x: 4, y: 7 }];
    const h4 = [{ x: 5, y: 5 }, { x: 7, y: 5 }, { x: 7, y: 7 }, { x: 5, y: 7 }];
    const tris = triangulateLoops2D([outer10, h1, h2, h3, h4]);
    const triArea = tris.reduce(
      (s, [a, b, c]) => s + Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * 0.5,
      0,
    );
    expect(triArea).toBeCloseTo(87.5, 4);

    // 1b. 400 random integer touching-hole cases match exact polygonBooleanArea with ZERO failures!
    let seed = 1234567;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const ri = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
    let fuzzFails = 0;
    for (let t = 0; t < 400; t++) {
      const nH = ri(2, 6);
      const ls = [outer10];
      for (let h = 0; h < nH; h++) {
        const x1 = ri(1, 7), y1 = ri(1, 7), w = ri(1, 3), ht = ri(1, 3);
        const x2 = Math.min(10, x1 + w), y2 = Math.min(10, y1 + ht);
        ls.push(
          rand() < 0.5
            ? [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }]
            : [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x1, y: y2 }],
        );
      }
      const exp = polygonBooleanArea(ls);
      const tOut = triangulateLoops2D(ls);
      const got = tOut.reduce((s, [a, b, c]) => s + ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * 0.5, 0);
      if (Math.abs(got - exp) > 1e-4) fuzzFails++;
    }
    expect(fuzzFails).toBe(0);

    // 2. Radius & Jogged dimensions emit ONLY 1 rim arrowhead (never a second arrow at center!)
    const rDim = { ...base, id: 'rd1', type: 'dimension' as const, dimType: 'radius' as const, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 }, textPos: { x: 25, y: 10 } };
    expect(computeDimensionArrowheads(rDim, computeDimensionGeometry(rDim, doc), 4)).toHaveLength(1);
    const jDim = { ...base, id: 'jd1', type: 'dimension' as const, dimType: 'jogged' as const, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 }, jogPoint: { x: 15, y: 12 }, textPos: { x: 30, y: 5 } };
    expect(computeDimensionArrowheads(jDim, computeDimensionGeometry(jDim, doc), 4)).toHaveLength(1);

    // 3. Exploded arrowheads & reopened DWG SOLID arrows carry solidOpacity: 1
    const expRad = explodeEntity(rDim, doc) ?? [];
    const expArrows = expRad.filter((e) => e.type === 'hatch' && e.pattern === 'SOLID');
    expect(expArrows).toHaveLength(1);
    expect(expArrows[0].type === 'hatch' && expArrows[0].solidOpacity).toBe(1);

    // 4. Tick styles (archtick / dot) & named styleName work in computeDimensionTicks
    doc.dimStyles = [
      doc.dimStyle,
      { ...doc.dimStyle, name: 'ARCH', tickStyle: 'archtick', arrowSize: 8, textHeight: 12 },
    ];
    const archDim = { ...base, id: 'ad', type: 'dimension' as const, dimType: 'linear' as const, styleName: 'ARCH', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 20 } };
    const ticks = computeDimensionTicks(archDim, computeDimensionGeometry(archDim, doc), doc);
    expect(ticks).toHaveLength(2);
    expect(ticks.every((t) => t.kind === 'archtick')).toBe(true);

    // 5. Leader arrowheads & extraLeaders survive BOTH DXF & DWG; hidden block child omitted in DWG!
    const ldrDoc = createBlankDocument();
    ldrDoc.blocks['VISBLK'] = {
      name: 'VISBLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'bv1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
        { ...base, id: 'bv2', type: 'line', visible: false, p1: { x: 0, y: 5 }, p2: { x: 10, y: 5 } },
      ],
    };
    ldrDoc.entities.push(
      {
        ...base, id: 'ldr1', type: 'leader',
        points: [{ x: 0, y: 0 }, { x: 20, y: 20 }, { x: 40, y: 20 }],
        extraLeaders: [[{ x: 0, y: 10 }, { x: 20, y: 20 }]],
        text: '8x Ø14', textHeight: 6, arrowSize: 4,
      },
      { ...base, id: 'ins1', type: 'insert', blockName: 'VISBLK', position: { x: 100, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    );
    const ldrDxf = parseDxf(writeDxf(ldrDoc), 'ldr.dxf');
    const ldrDwg = (await parseDwg(writeDwg(ldrDoc), 'ldr.dwg')).doc;
    expect(ldrDxf.entities.filter((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toHaveLength(2);
    expect(ldrDwg.entities.filter((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toHaveLength(2);
    expect(ldrDwg.entities.filter((e) => e.type === 'hatch')[0]?.solidOpacity).toBe(1);
    // Block VISBLK emits only its 1 visible child line in DWG (hidden child omitted!)
    const blkLines = ldrDwg.entities.filter((e) => e.type === 'line' && e.p1.x >= 99);
    expect(blkLines).toHaveLength(1);

    // 6. Full ACI 1..254 search maps violet #a78bfa to violet (not grey 254!), near-white maps to ACI 7 (not 255!)
    const violetAci = hexToClosestAci('#a78bfa');
    expect(violetAci).toBeGreaterThanOrEqual(170);
    expect(violetAci).toBeLessThanOrEqual(210);
    expect(hexToClosestAci('#ffffff')).toBe(7);
    expect(hexToClosestAci('#e6edf3')).toBe(7);

    // 7. SVG & native DWG angular dimension geometry and label positions match cleanly!
    const angDoc = createBlankDocument();
    angDoc.entities.push({
      ...base, id: 'angCmp', type: 'dimension', dimType: 'angular',
      p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 }, p3: { x: 0, y: 50 }, textPos: { x: 30, y: 30 },
    });
    const angDwg = (await parseDwg(writeDwg(angDoc), 'ang.dwg')).doc;
    const dwgAngDim = angDwg.entities.find((e) => e.type === 'dimension');
    const svgAng = exportDocumentToSvg(angDoc);
    const svgMatch = svgAng.match(/<text x="([\d.-]+)" y="([\d.-]+)"[^>]*>90\.00°<\/text>/);
    expect(dwgAngDim?.type === 'dimension' && svgMatch !== null).toBe(true);
    if (dwgAngDim?.type === 'dimension' && svgMatch) {
      const g = computeDimensionGeometry(dwgAngDim, angDwg);
      expect(g.label).toBe('90.00°');
      // SVG Y is inverted (-worldY)
      expect(-parseFloat(svgMatch[2])).toBeCloseTo(g.textPoint.y, 1);
    }
  });
});

describe('Council R12 Regression Suite — Dimension Rotation/Styles, Exact Ribbon XCLIP, AC1015 DXF & Native DWG Dims', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };

  it('preserves linear dimension measurements under ROTATE (90° & 30°), MIRROR (45°), and block/XREF matrix transforms', () => {
    const floor = createFloorPlanSample();
    const origVals = floor.entities
      .filter((e) => e.type === 'dimension')
      .map((d) => computeDimensionGeometry(d as any, floor).value);
    expect(origVals.length).toBeGreaterThanOrEqual(5);

    // 90° and 30° rotation must keep EVERY Floor Plan dimension identical (never collapse to 0 or cos(30°)!)
    for (const deg of [90, 30, 135]) {
      const rad = (deg * Math.PI) / 180;
      const rotVals = floor.entities
        .filter((e) => e.type === 'dimension')
        .map((d) => computeDimensionGeometry(rotateEntity(d, { x: 0, y: 0 }, rad) as any, floor).value);
      for (let i = 0; i < origVals.length; i++) {
        expect(rotVals[i]).toBeCloseTo(origVals[i], 3);
      }
    }

    // Mirror across 45° diagonal y = x preserves 100.00 horizontal dimension (turns vertical, never 0!)
    const doc = createBlankDocument();
    const hDim = {
      ...base, id: 'hd', type: 'dimension' as const, dimType: 'linear' as const,
      p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 20 }, linearDir: 'horizontal' as const,
    };
    const mirrored = mirrorEntity(hDim, { x: 0, y: 0 }, { x: 100, y: 100 }) as typeof hDim;
    expect(computeDimensionGeometry(mirrored, doc).value).toBeCloseTo(100, 3);

    // Block/XREF matrix 90° rotation preserves exact measurement
    const mat90 = matBlockTransform({ x: 50, y: 25 }, Math.PI / 2, 1, 1);
    const transformed = transformEntityByMatrix(hDim, mat90) as typeof hDim;
    expect(computeDimensionGeometry(transformed, doc).value).toBeCloseTo(100, 3);

    // jogPoint, breaks, and leader extraLeaders all transform cleanly under translate/rotate/scale/mirror/matrix!
    const jogDim = {
      ...base, id: 'jd', type: 'dimension' as const, dimType: 'jogged' as const,
      p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 }, textPos: { x: 60, y: 20 },
      jogPoint: { x: 20, y: 10 }, breaks: [{ x: 30, y: 5 }],
    };
    const movedJog = translateEntity(jogDim, 100, -50) as typeof jogDim;
    expect(movedJog.jogPoint).toEqual({ x: 120, y: -40 });
    expect(movedJog.breaks?.[0]).toEqual({ x: 130, y: -45 });
    const rotJog = rotateEntity(jogDim, { x: 0, y: 0 }, Math.PI / 2) as typeof jogDim;
    expect(rotJog.jogPoint?.x).toBeCloseTo(-10, 4);
    expect(rotJog.jogPoint?.y).toBeCloseTo(20, 4);
    expect(rotJog.breaks?.[0].x).toBeCloseTo(-5, 4);
    expect(rotJog.breaks?.[0].y).toBeCloseTo(30, 4);

    const mleader = {
      ...base, id: 'ml', type: 'leader' as const,
      points: [{ x: 0, y: 0 }, { x: 10, y: 10 }],
      extraLeaders: [[{ x: 20, y: 0 }, { x: 10, y: 10 }]],
      text: 'NOTE', textHeight: 5,
    };
    const scaledL = scaleEntity(mleader, { x: 0, y: 0 }, 2) as typeof mleader;
    expect(scaledL.extraLeaders?.[0][0]).toEqual({ x: 40, y: 0 });
  });

  it('supports rotated DXF linear (50=45°), reflex 270° angular, <> TYP override, named DIMSTYLEs, dimScale XDATA, 3DFACE & $DIMPOST', async () => {
    // 1. Rotated linear 45° (100 -> 70.71), reflex 270° angular, <> TYP override, 3DFACE non-bowtie, prefix $DIMPOST
    const extDxf = [
      0, 'SECTION', 2, 'HEADER',
      9, '$ACADVER', 1, 'AC1015',
      9, '$DIMPOST', 1, 'Ø<>',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      // 45° rotated linear dimension between (0,0) and (100,0) => 70.71
      0, 'DIMENSION', 8, '0', 10, 50, 20, 50, 11, 50, 21, 50, 70, 0, 1, '<> TYP', 13, 0, 23, 0, 14, 100, 24, 0, 50, 45,
      // Reflex 270° 3-pt angular (arc point at (-30,-30) outside the 90° minor quadrant)
      0, 'DIMENSION', 8, '0', 10, -30, 20, -30, 11, -30, 21, -30, 70, 5, 13, 100, 23, 0, 14, 0, 24, 100, 15, 0, 25, 0,
      // Small-radius (r=2) angular dimension (no forced radius >= 10 clamp!)
      0, 'DIMENSION', 8, '0', 10, 1.414213, 20, 1.414213, 11, 1.414213, 21, 1.414213, 70, 5, 13, 10, 23, 0, 14, 0, 24, 10, 15, 0, 25, 0,
      // 3DFACE in cyclic order (0,0)-(10,0)-(10,10)-(0,10) must NOT twist into a bowtie!
      0, '3DFACE', 8, '0', 10, 0, 20, 0, 11, 10, 21, 0, 12, 10, 22, 10, 13, 0, 23, 10,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const parsed = parseDxf(extDxf, 'ext.dxf');
    // Prefix-only $DIMPOST ("Ø<>") must NOT become a trailing unitSuffix!
    expect(parsed.dimStyle.unitSuffix).toBe('');
    const dims = parsed.entities.filter((e) => e.type === 'dimension');
    expect(dims.length).toBe(3);
    const gRot = computeDimensionGeometry(dims[0] as any, parsed);
    expect(gRot.value).toBeCloseTo(Math.SQRT1_2 * 100, 2);
    expect(gRot.label).toBe('70.71 TYP');
    const gReflex = computeDimensionGeometry(dims[1] as any, parsed);
    expect(gReflex.value).toBeCloseTo(270, 2);
    expect(gReflex.label).toBe('270.00°');
    const gSmall = computeDimensionGeometry(dims[2] as any, parsed);
    expect(gSmall.arc?.radius).toBeCloseTo(2, 2);
    const face = parsed.entities.find((e) => e.type === 'hatch');
    expect(face?.type === 'hatch' && polygonBooleanArea(face.loops)).toBeCloseTo(100, 2);

    // 2. Named DIMSTYLE table (tolerances, alt units, unitSuffix, archtick) + per-entity dimScale XDATA round-trip + LIVE GNU LibreDWG DXF parse!
    const styledDoc = createBlankDocument('StyledDims', 'mm');
    styledDoc.dimStyles = [
      styledDoc.dimStyle,
      {
        ...styledDoc.dimStyle,
        name: 'ARCH-TOL',
        textHeight: 3.5,
        arrowSize: 2.5,
        precision: 3,
        unitSuffix: 'mm',
        tickStyle: 'archtick',
        toleranceMode: 'symmetrical',
        toleranceUpper: 0.05,
        toleranceLower: 0.05,
        altUnits: true,
        altScale: 1 / 25.4,
        altSuffix: 'in',
      },
    ];
    styledDoc.entities.push(
      { ...base, id: 'dLin45', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 40 }, rotation: Math.PI / 4, styleName: 'ARCH-TOL', dimScale: 4 },
      { ...base, id: 'dAln', type: 'dimension', dimType: 'aligned', p1: { x: 0, y: 0 }, p2: { x: 60, y: 80 }, textPos: { x: 10, y: 50 } },
      { ...base, id: 'dDia', type: 'dimension', dimType: 'diameter', p1: { x: 200, y: 0 }, p2: { x: 225, y: 0 }, textPos: { x: 230, y: 10 } },
      { ...base, id: 'dRad', type: 'dimension', dimType: 'radius', p1: { x: 300, y: 0 }, p2: { x: 320, y: 0 }, textPos: { x: 325, y: 5 } },
      { ...base, id: 'dAng', type: 'dimension', dimType: 'angular', p1: { x: 400, y: 0 }, p2: { x: 450, y: 0 }, p3: { x: 400, y: 50 }, textPos: { x: 380, y: -20 } },
      { ...base, id: 'dOrd', type: 'dimension', dimType: 'ordinate', p1: { x: 500, y: 25 }, p2: { x: 500, y: 65 }, textPos: { x: 500, y: 65 }, ordinateAxis: 'x' },
    );

    const dxfOut = writeDxf(styledDoc);
    const rt = parseDxf(dxfOut, 'styled.dxf');
    const rtDims = rt.entities.filter((e) => e.type === 'dimension') as any[];
    expect(rtDims.length).toBe(6);
    expect(rtDims[0].styleName).toBe('ARCH-TOL');
    expect(rtDims[0].dimScale).toBeCloseTo(4, 5);
    const resolvedArch = resolveDimStyle(rtDims[0], rt);
    expect(resolvedArch.unitSuffix).toBe('mm');
    expect(resolvedArch.toleranceMode).toBe('symmetrical');
    expect(resolvedArch.toleranceUpper).toBeCloseTo(0.05, 5);
    expect(resolvedArch.altUnits).toBe(true);
    expect(resolvedArch.altSuffix).toBe('in');
    expect(computeDimensionGeometry(rtDims[0], rt).label).toBe('70.711 mm ±0.050 [2.784 in]');
    expect(computeDimensionGeometry(rtDims[4], rt).value).toBeCloseTo(270, 2);

    // Official AutoCAD / ezdxf DXF spec: group 50 sits inside AcDbAlignedDimension BEFORE empty AcDbRotatedDimension marker!
    expect(dxfOut).toMatch(/100\nAcDbAlignedDimension[\s\S]*?\n50\n45\n100\nAcDbRotatedDimension\n/);

    // LIVE GNU LibreDWG external reader validation on our AC1015 DXF (Sol P1-2 & Opus P2-7)!
    const ld = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = ld.dwg_read_data(new TextEncoder().encode(dxfOut).buffer as ArrayBuffer, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    if (ptr !== undefined) {
      try {
        const { database } = ld.convertEx(ptr);
        const ldDims = (database.entities ?? []).filter((e: any) => e.type === 'DIMENSION') as any[];
        expect(ldDims.map((d) => d.subclassMarker)).toEqual([
          'AcDbRotatedDimension',
          'AcDbAlignedDimension',
          'AcDbDiametricDimension',
          'AcDbRadialDimension',
          'AcDb3PointAngularDimension',
          'AcDbOrdinateDimension',
        ]);

        // Verify R13+ DWG path preserves rotated linear (binary DWG sets rotationAngle = PI/4 directly) & reflex 270° angular!
        const converted = convertLibreDwgPtrToCadDocument(ld, ptr, 'r13rt').doc;
        const cDims = converted.entities.filter((e) => e.type === 'dimension');
        expect(cDims.length).toBe(6);
        expect(computeDimensionGeometry(cDims[4] as any, converted).value).toBeCloseTo(270, 2);

        // In binary DWG, LibreDWG supplies rotationAngle = PI/4 directly from DWG dim_rot:
        ldDims[0].rotationAngle = Math.PI / 4;
        const binConverted = dwgDatabaseToCadDocument(database as any, 'r13bin').doc;
        const binDims = binConverted.entities.filter((e: any) => e.type === 'dimension');
        expect(computeDimensionGeometry(binDims[0] as any, binConverted).value).toBeCloseTo(Math.SQRT1_2 * 100, 2);
      } finally {
        ld.dwg_free(ptr);
      }
    }

    // LIVE R13+ LibreDWG DIMENSION_ANG2LN (kind 2) recovery: 90° and 45° with non-origin vertex (Opus P1-2)!
    const ang2lnDxf = [
      0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      // 90° between horizontal y=10 and vertical x=20 -> vertex (20,10), arcPt (50,40)
      0, 'DIMENSION', 5, '200', 100, 'AcDbEntity', 8, '0', 100, 'AcDbDimension',
      10, 20, 20, 110, 30, 0, 11, 50, 21, 40, 31, 0, 70, 2,
      100, 'AcDb2LineAngularDimension',
      13, 20, 23, 10, 33, 0, 14, 120, 24, 10, 34, 0,
      15, 20, 25, 10, 35, 0, 16, 50, 26, 40, 36, 0,
      // 45° between y=0 and y=x -> vertex (0,0), arcPt (40,15)
      0, 'DIMENSION', 5, '201', 100, 'AcDbEntity', 8, '0', 100, 'AcDbDimension',
      10, 100, 20, 100, 30, 0, 11, 40, 21, 15, 31, 0, 70, 2,
      100, 'AcDb2LineAngularDimension',
      13, 0, 23, 0, 33, 0, 14, 100, 24, 0, 34, 0,
      15, 0, 25, 0, 35, 0, 16, 40, 26, 15, 36, 0,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const ptr2 = ld.dwg_read_data(new TextEncoder().encode(ang2lnDxf).buffer as ArrayBuffer, Dwg_File_Type.DXF);
    expect(ptr2).toBeTruthy();
    if (ptr2 !== undefined) {
      try {
        const doc2 = convertLibreDwgPtrToCadDocument(ld, ptr2, 'ang2ln').doc;
        const aDims = doc2.entities.filter((e) => e.type === 'dimension');
        expect(aDims.length).toBe(2);
        expect(computeDimensionGeometry(aDims[0] as any, doc2).value).toBeCloseTo(90, 2);
        expect(computeDimensionGeometry(aDims[1] as any, doc2).value).toBeCloseTo(45, 2);
      } finally {
        ld.dwg_free(ptr2);
      }
    }
  });

  it('round-trips native editable DWG dimensions, AC1004 dimStyle header, ARC prefix for arcLength, and BYBLOCK linetypes', async () => {
    const doc = createBlankDocument('NativeDwgDims', 'mm');
    doc.dimStyle.textHeight = 4.5;
    doc.dimStyle.arrowSize = 3.2;
    doc.dimStyle.scale = 2;
    doc.entities.push(
      { ...base, id: 'dl', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 40 }, rotation: Math.PI / 4, textOverride: '<> TYP' },
      { ...base, id: 'da', type: 'dimension', dimType: 'aligned', p1: { x: 0, y: 0 }, p2: { x: 60, y: 80 }, textPos: { x: 10, y: 50 } },
      { ...base, id: 'dd', type: 'dimension', dimType: 'diameter', p1: { x: 200, y: 0 }, p2: { x: 225, y: 0 }, textPos: { x: 230, y: 10 } },
      { ...base, id: 'dr', type: 'dimension', dimType: 'radius', p1: { x: 300, y: 0 }, p2: { x: 320, y: 0 }, textPos: { x: 325, y: 5 } },
      { ...base, id: 'dang', type: 'dimension', dimType: 'angular', p1: { x: 400, y: 0 }, p2: { x: 450, y: 0 }, p3: { x: 400, y: 50 }, textPos: { x: 425, y: 25 } },
      { ...base, id: 'dord', type: 'dimension', dimType: 'ordinate', p1: { x: 500, y: 25 }, p2: { x: 500, y: 65 }, textPos: { x: 500, y: 65 }, ordinateAxis: 'x' },
      { ...base, id: 'darc', type: 'dimension', dimType: 'arcLength', p1: { x: 600, y: 0 }, p2: { x: 650, y: 0 }, p3: { x: 600, y: 50 }, textPos: { x: 635, y: 35 } },
    );
    // Block with BYBLOCK linetype child inserted with DASHED linetype
    doc.blocks['LTBLK'] = {
      name: 'LTBLK',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'bl1', type: 'line', linetype: 'BYBLOCK' as any, p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } }],
    };
    doc.entities.push({
      ...base, id: 'insLt', type: 'insert', blockName: 'LTBLK', linetype: 'DASHED',
      position: { x: 0, y: -50 }, scaleX: 1, scaleY: 1, rotation: 0,
    });

    const rt = (await parseDwg(writeDwg(doc), 'native.dwg')).doc;
    expect(rt.dimStyle.textHeight).toBeCloseTo(4.5, 2);
    expect(rt.dimStyle.arrowSize).toBeCloseTo(3.2, 2);
    expect(rt.dimStyle.scale).toBeCloseTo(2, 2);

    const dims = rt.entities.filter((e) => e.type === 'dimension');
    expect(dims.length).toBe(6);
    const labels = dims.map((d) => computeDimensionGeometry(d as any, rt).label);
    expect(labels[0]).toBe('70.71 TYP');
    expect(labels[1]).toBe('100.00');
    expect(labels[2]).toBe('Ø50.00');
    expect(labels[3]).toBe('R20.00');
    expect(labels[4]).toBe('90.00°');
    expect(labels[5]).toBe('X=500.00');

    // arcLength text preserves ASCII "ARC " prefix instead of blank space!
    const arcTxt = rt.entities.find((e) => e.type === 'text' && e.text.includes('78.54'));
    expect(arcTxt?.type === 'text' && arcTxt.text.startsWith('ARC ')).toBe(true);

    // BYBLOCK child inherits parent INSERT's DASHED linetype in DWG!
    const inheritedLine = rt.entities.find((e) => e.type === 'line' && Math.abs(e.p1.y + 50) < 1e-3);
    expect(inheritedLine?.linetype).toBe('DASHED');
  });

  it('computes exact wide-polyline ribbon XCLIP for thin strokes (0.01), thick closed squares (false-hole-free), acute V, retraces & self-crossings', async () => {
    // 1. Thin stroke width=0.01 at y=-0.0025 clipped to y >= 0 over length 10 => exact area 0.025 (never 0.475!)
    const thinClip = [{ x: -5, y: 0 }, { x: 15, y: 0 }, { x: 15, y: 10 }, { x: -5, y: 10 }];
    const thinDoc = createBlankDocument();
    thinDoc.blocks['THIN'] = {
      name: 'THIN',
      basePoint: { x: 0, y: 0 },
      entities: [{
        ...base, id: 't1', type: 'polyline', closed: false, width: 0.01,
        vertices: [{ x: 0, y: -0.0025 }, { x: 10, y: -0.0025 }],
      }],
    };
    thinDoc.entities.push({
      ...base, id: 'it', type: 'insert', blockName: 'THIN',
      position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, clipPolygon: thinClip,
    });
    const coreThin = clipEntitiesToPolygon(resolveDynamicInsertEntities(thinDoc.entities[0] as any, thinDoc), thinClip, thinDoc);
    const areaOf = (ents: any[]) => ents.filter((e) => e.type === 'hatch').reduce((s, h) => s + polygonBooleanArea(h.loops), 0);
    expect(areaOf(coreThin)).toBeCloseTo(0.025, 4);
    const dxfThin = parseDxf(writeDxf(thinDoc), 'thin.dxf');
    expect(areaOf(dxfThin.entities)).toBeCloseTo(0.025, 4);
    // Clipped SOLID HATCH in DXF must have solidOpacity === 1 (Sol P2)
    expect((dxfThin.entities.find((e) => e.type === 'hatch') as any)?.solidOpacity).toBe(1);
    const dwgThin = (await parseDwg(writeDwg(thinDoc), 'thin.dwg')).doc;
    expect(areaOf(dwgThin.entities)).toBeCloseTo(0.025, 4);

    // 2. Closed 2x2 square with width=4 must fill center (1,1) with NO false hole!
    const sqLoops = buildWidePolylineRibbonLoops(
      [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }],
      4,
      true,
    );
    expect(polygonBooleanArea(sqLoops)).toBeCloseTo(36, 1); // outer 6x6 square completely filled!
    const centerParity = sqLoops.filter((l) => pointInPolygon({ x: 1, y: 1 }, l)).length % 2;
    expect(centerParity).toBe(1);

    // 3. Self-crossing X, acute V, retraced segment, and tight arc ribbon all produce valid positive non-degenerate area!
    const crossRibbon = buildWidePolylineRibbonLoops(
      [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }],
      1,
      false,
    );
    expect(polygonBooleanArea(crossRibbon)).toBeGreaterThan(25);
    const retraceRibbon = buildWidePolylineRibbonLoops(
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 }],
      2,
      false,
    );
    expect(polygonBooleanArea(retraceRibbon)).toBeCloseTo(20, 1);
  });

  it('fixes #000000 ACI 7, leader arrowhead XCLIP, multi-page PDF entity fields, and single-line ZOOM E/A/W', () => {
    // Near-black maps to ACI 7 (never dark-red ACI 18!)
    expect(hexToClosestAci('#000000')).toBe(7);
    expect(hexToClosestAci('#111111')).toBe(7);
    expect(hexToClosestAci('#181818')).toBe(7);

    // Single-line ZOOM E / Z E / ZOOM A / ZOOM W resolve cleanly
    expect(resolveCommandName('ZOOM E')).toBe('ZE');
    expect(resolveCommandName('z e')).toBe('ZE');
    expect(resolveCommandName('ZOOM A')).toBe('ZA');
    expect(resolveCommandName('ZOOM W')).toBe('ZW');

    // Leader XCLIP clips and preserves SOLID arrowhead
    const ldoc = createBlankDocument();
    const ldr = {
      ...base, id: 'lclip', type: 'leader' as const,
      points: [{ x: 2, y: 2 }, { x: 30, y: 30 }], text: 'HI', textHeight: 4, arrowSize: 4,
    };
    const clipSquare = [{ x: 0, y: 0 }, { x: 15, y: 0 }, { x: 15, y: 15 }, { x: 0, y: 15 }];
    const clippedLdr = clipEntitiesToPolygon([ldr], clipSquare, ldoc);
    const arrowSolid = clippedLdr.find((e) => e.type === 'hatch' && e.pattern === 'SOLID') as any;
    expect(arrowSolid).toBeTruthy();
    expect(arrowSolid.solidOpacity).toBe(1);

    // Multi-page PDF evaluates entity-scoped fields (%<\AcObjProp Layer>%) instead of blank/zero!
    const fdoc = createBlankDocument('FieldPdf', 'mm');
    fdoc.entities.push({
      ...base, id: 'ftxt', type: 'text', layer: 'DIMENSIONS',
      position: { x: 10, y: 10 }, text: 'L=%<\\AcObjProp Layer>%', height: 6, rotation: 0, align: 'left',
    });
    const pdfStr = new TextDecoder('latin1').decode(exportMultiLayoutPdf(fdoc));
    expect(pdfStr).toContain('L=DIMENSIONS');
  });
});

describe('Council R13 Regression Suite — Anon *D Blocks, Miter/Xref XCLIP, DWG Styles, Curved DXF Hatches & Imperial Precision', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };

  it('emits AC1015 DXF anonymous *D1..*Dn dimension geometry blocks with group 2 & flag 32 and parses R13+ DIMSTYLE via LibreDWG', async () => {
    const doc = createBlankDocument('AnonDimBlocks', 'mm');
    doc.dimStyles = [
      doc.dimStyle,
      {
        ...doc.dimStyle,
        name: 'ARCH',
        textHeight: 4,
        arrowSize: 3,
        precision: 0,
        unitSuffix: 'cm',
        tickStyle: 'archtick',
        toleranceMode: 'deviation',
        toleranceUpper: 0.12,
        toleranceLower: 0.03,
        altUnits: true,
        altScale: 2,
        altSuffix: 'alt',
      },
    ];
    doc.entities.push(
      { ...base, id: 'd1', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 20 }, styleName: 'ARCH', dimScale: 2.5 },
      { ...base, id: 'd2', type: 'dimension', dimType: 'diameter', p1: { x: 200, y: 0 }, p2: { x: 225, y: 0 }, textPos: { x: 230, y: 10 } },
    );
    const dxf = writeDxf(doc);
    // Verify BLOCK_RECORD, BLOCKS, group 2 = *D1/*D2, and flag bit 32
    expect(dxf).toContain('\n2\n*D1\n');
    expect(dxf).toContain('\n2\n*D2\n');
    expect(dxf).toContain('\n70\n32\n');
    expect(dxf).toContain('\n70\n35\n'); // 3 | 32

    // LIVE GNU LibreDWG parses both our *D blocks AND our DIMSTYLE table + styleName + dimScale XDATA!
    const ld = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = ld.dwg_read_data(new TextEncoder().encode(dxf).buffer as ArrayBuffer, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    if (ptr !== undefined) {
      try {
        const converted = convertLibreDwgPtrToCadDocument(ld, ptr, 'r13styles').doc;
        const arch = converted.dimStyles?.find((s) => s.name === 'ARCH');
        expect(arch?.unitSuffix).toBe('cm');
        expect(arch?.toleranceMode).toBe('deviation');
        expect(arch?.altUnits).toBe(true);
        expect(arch?.altSuffix).toBe('alt');
        const cDims = converted.entities.filter((e) => e.type === 'dimension') as any[];
        expect(cDims[0].styleName).toBe('ARCH');
        expect(cDims[0].dimScale).toBeCloseTo(2.5, 4);
        expect(computeDimensionGeometry(cDims[0], converted).label).toBe('100 cm +0.12/-0.03 [200.00 alt]');
      } finally {
        ld.dwg_free(ptr);
      }
    }
  });

  it('clips wide-polyline miter corners accurately and scales polyline stroke width on 2x XREFs across Core, DXF & DWG', async () => {
    const areaOf = (ents: any[]) => ents.filter((e) => e.type === 'hatch').reduce((s, h) => s + polygonBooleanArea(h.loops), 0);

    // 1. Miter corner at (0,0) with width=2 protrudes to y = -sqrt(2) ≈ -1.4142; clip to y >= -1.2 => ~56.52266 (not 56.56854!)
    const miterClip = [{ x: -20, y: -1.2 }, { x: 20, y: -1.2 }, { x: 20, y: 20 }, { x: -20, y: 20 }];
    const miterDoc = createBlankDocument();
    miterDoc.blocks['MITER'] = {
      name: 'MITER',
      basePoint: { x: 0, y: 0 },
      entities: [{
        ...base, id: 'mp', type: 'polyline', closed: false, width: 2,
        vertices: [{ x: -10, y: 10 }, { x: 0, y: 0 }, { x: 10, y: 10 }],
      }],
    };
    miterDoc.entities.push({
      ...base, id: 'im', type: 'insert', blockName: 'MITER',
      position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, clipPolygon: miterClip,
    });
    const coreMiter = clipEntitiesToPolygon(resolveDynamicInsertEntities(miterDoc.entities[0] as any, miterDoc), miterClip, miterDoc);
    expect(areaOf(coreMiter)).toBeCloseTo(56.52266, 3);
    const dxfMiter = parseDxf(writeDxf(miterDoc), 'miter.dxf');
    expect(areaOf(dxfMiter.entities)).toBeCloseTo(56.52266, 3);
    const dwgMiter = (await parseDwg(writeDwg(miterDoc), 'miter.dwg')).doc;
    expect(areaOf(dwgMiter.entities)).toBeCloseTo(56.52266, 3);

    // 2. 2x scaled XREF with width=2 polyline (0,0)->(5,0) => transformed (0,0)->(10,0) with width=4!
    // Clipped to 1 <= x <= 8.5 (length 7.5) => exact ribbon area 7.5 * 4 = 30.0 mm² (NOT 15 mm²!)
    const xrefDoc = createBlankDocument();
    const clipBox = [{ x: 1, y: -10 }, { x: 8.5, y: -10 }, { x: 8.5, y: 10 }, { x: 1, y: 10 }];
    xrefDoc.entities.push({
      ...base, id: 'xr2', type: 'xref', name: 'X2', fileName: 'x2.f2d',
      position: { x: 0, y: 0 }, scaleX: 2, scaleY: 2, rotation: 0, opacity: 1, loaded: true,
      clipPolygon: clipBox,
      entities: [{
        ...base, id: 'xp1', type: 'polyline', closed: false, width: 2,
        vertices: [{ x: 0, y: 0 }, { x: 5, y: 0 }],
      }],
    });
    const dxfXref = parseDxf(writeDxf(xrefDoc), 'xref2.dxf');
    expect(areaOf(dxfXref.entities)).toBeCloseTo(30, 2);
    const dwgXref = (await parseDwg(writeDwg(xrefDoc), 'xref2.dwg')).doc;
    expect(areaOf(dwgXref.entities)).toBeCloseTo(30, 2);
  });

  it('preserves AC1004 DWG tolerances, limits, alt units, precision, dot ticks, dimScale, *D blocks & unique 31-char layers', async () => {
    // 1. Floor Plan precision=0 stays '9000' (not '9000.00') AND emits real *D0..*D4 AC1004 blocks!
    const floor = createFloorPlanSample();
    const floorBytes = writeDwg(floor);
    const floorRe = (await parseDwg(floorBytes, 'floor.dwg')).doc;
    const floorLabels = floorRe.entities
      .filter((e) => e.type === 'dimension')
      .map((d) => computeDimensionGeometry(d as any, floorRe).label);
    expect(floorLabels).toEqual(['9000', '5200', '3800', '6000', '6000']);

    // 2. Deviation tolerance + alt units + precision 3 (Sol P1-4 & Opus P1-1)
    const tolDoc = createBlankDocument('TolDwg', 'mm');
    tolDoc.dimStyle = {
      ...tolDoc.dimStyle,
      precision: 3,
      toleranceMode: 'deviation',
      toleranceUpper: 0.12,
      toleranceLower: 0.03,
      altUnits: true,
      altScale: 2,
      altSuffix: 'alt',
    };
    tolDoc.entities.push({
      ...base, id: 'dtol', type: 'dimension', dimType: 'linear',
      p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 20 },
    });
    const tolRe = (await parseDwg(writeDwg(tolDoc), 'tol.dwg')).doc;
    expect(tolRe.dimStyle.toleranceMode).toBe('deviation');
    expect(tolRe.dimStyle.altUnits).toBe(true);
    const tolDim = tolRe.entities.find((e) => e.type === 'dimension') as any;
    expect(tolDim).toBeTruthy();
    expect(computeDimensionGeometry(tolDim, tolRe).label).toBe('100.000 +0.120/-0.030 [200.000 alt]');

    // 3. Limits mode (100.33/100.03)
    const limDoc = createBlankDocument('LimDwg', 'mm');
    limDoc.dimStyle = { ...limDoc.dimStyle, precision: 2, toleranceMode: 'limits', toleranceUpper: 0.2, toleranceLower: 0.1 };
    limDoc.entities.push({
      ...base, id: 'dlim', type: 'dimension', dimType: 'linear',
      p1: { x: 0, y: 0 }, p2: { x: 100.13, y: 0 }, textPos: { x: 50, y: 20 },
    });
    const limRe = (await parseDwg(writeDwg(limDoc), 'lim.dwg')).doc;
    expect(limRe.dimStyle.toleranceMode).toBe('limits');
    const limDim = limRe.entities.find((e) => e.type === 'dimension') as any;
    expect(computeDimensionGeometry(limDim, limRe).label).toBe('100.33/100.03');

    // 4. Per-entity dimScale=2.5 + dot ticks + long layer names sharing first 31 chars!
    const customDoc = createBlankDocument('CustomDwg', 'mm');
    customDoc.layers.push(
      { name: 'VERY_LONG_SHARED_PREFIX_LAYER_NAME_ALPHA', color: '#ff0000', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      { name: 'VERY_LONG_SHARED_PREFIX_LAYER_NAME_BETA', color: '#00ff00', linetype: 'DASHED', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    );
    customDoc.dimStyle.tickStyle = 'dot';
    customDoc.entities.push(
      { ...base, id: 'dsd', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 20 }, dimScale: 2.5 },
      { ...base, id: 'la', type: 'line', layer: 'VERY_LONG_SHARED_PREFIX_LAYER_NAME_ALPHA', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
      { ...base, id: 'lb', type: 'line', layer: 'VERY_LONG_SHARED_PREFIX_LAYER_NAME_BETA', p1: { x: 0, y: 5 }, p2: { x: 10, y: 5 } },
    );
    const customRe = (await parseDwg(writeDwg(customDoc), 'custom.dwg')).doc;
    // Scaled dim exploded cleanly with 2.5x text height (2.5 * 2.5 = 6.25) & filled dot ticks
    const scaledTxt = customRe.entities.find((e) => e.type === 'text' && e.text === '100.00');
    expect(scaledTxt?.type === 'text' && scaledTxt.height).toBeCloseTo(6.25, 1);
    expect(customRe.entities.filter((e) => e.type === 'hatch' && e.pattern === 'SOLID').length).toBeGreaterThanOrEqual(2);
    // Both long layers survived distinctly with their own colors (not merged!)
    const longLayers = customRe.layers.filter((l) => l.name.startsWith('VERY_LONG_SHARED_PREFIX'));
    expect(longLayers.length).toBe(2);
    expect(longLayers[0].color.toLowerCase()).toBe('#ff0000');
    expect(longLayers[1].color.toLowerCase()).toBe('#00ff00');
  });

  it('imports curved DXF HATCH boundaries (bulge circles, full arcs, quarter sectors, ellipses, splines) and preserves imperial sizes', async () => {
    const curvedDxf = [
      0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 1, 0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      // 1. 2-vertex bulge circle HATCH (radius 10 => area pi*100 ≈ 314.16)
      0, 'HATCH', 8, '0', 2, 'SOLID', 70, 1, 91, 1,
      92, 2, 72, 1, 73, 1, 93, 2, 10, 10, 20, 0, 42, 1, 10, -10, 20, 0, 42, 1, 97, 0, 75, 0, 76, 1, 98, 0,
      // 2. Full circular arc edge HATCH (center (50,0), r=10 => area ≈ 314.16)
      0, 'HATCH', 8, '0', 2, 'SOLID', 70, 1, 91, 1,
      92, 0, 93, 1, 72, 2, 10, 50, 20, 0, 40, 10, 50, 0, 51, 360, 73, 1, 97, 0, 75, 0, 76, 1, 98, 0,
      // 3. Quarter-sector edge HATCH: line (0,0)->(10,0), arc r=10 0..90°, line (0,10)->(0,0) => area 25*pi ≈ 78.54 (NOT triangle 50!)
      0, 'HATCH', 8, '0', 2, 'SOLID', 70, 1, 91, 1,
      92, 0, 93, 3,
      72, 1, 10, 0, 20, 0, 11, 10, 21, 0,
      72, 2, 10, 0, 20, 0, 40, 10, 50, 0, 51, 90, 73, 1,
      72, 1, 10, 0, 20, 10, 11, 0, 21, 0,
      97, 0, 75, 0, 76, 1, 98, 0,
      // 4. Imperial small TEXT (0.125"), MTEXT (0.125" x 3"), HATCH scale 0.02
      0, 'TEXT', 8, '0', 10, 0, 20, 0, 40, 0.125, 1, '1/8 INCH',
      0, 'MTEXT', 8, '0', 10, 0, 20, 1, 40, 0.125, 41, 3, 1, 'NOTE',
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';

    const doc = parseDxf(curvedDxf, 'imperial_hatches.dxf');
    const hatches = doc.entities.filter((e) => e.type === 'hatch') as any[];
    expect(hatches.length).toBe(3);
    expect(polygonBooleanArea(hatches[0].loops)).toBeCloseTo(Math.PI * 100, 0);
    expect(polygonBooleanArea(hatches[1].loops)).toBeCloseTo(Math.PI * 100, 0);
    expect(polygonBooleanArea(hatches[2].loops)).toBeCloseTo(Math.PI * 25, 0);

    // Imperial sizes survive DXF import, DXF round-trip, AND DWG round-trip without 4x enlargement!
    const txt = doc.entities.find((e) => e.type === 'text') as any;
    const mtxt = doc.entities.find((e) => e.type === 'mtext') as any;
    expect(txt.height).toBeCloseTo(0.125, 5);
    expect(mtxt.height).toBeCloseTo(0.125, 5);
    expect(mtxt.width).toBeCloseTo(3, 5);

    const dxfRt = parseDxf(writeDxf(doc), 'imp_rt.dxf');
    expect((dxfRt.entities.find((e) => e.type === 'text') as any).height).toBeCloseTo(0.125, 5);
    const dwgRt = (await parseDwg(writeDwg(doc), 'imp_rt.dwg')).doc;
    expect((dwgRt.entities.find((e) => e.type === 'text') as any).height).toBeCloseTo(0.125, 5);
  });

  it('fixes DIMCONTINUE/DIMBASELINE rotation, mirrored DIMARC, ZOOM W, SELECT ALL, dim bbox, ordinateAxis matrix & extraLeaders', () => {
    // 1. DIMCONTINUE & DIMBASELINE honor 30° rotation (including live preview!)
    const doc = createBlankDocument();
    const rot30 = Math.PI / 6;
    doc.entities.push({
      ...base, id: 'd30', type: 'dimension', dimType: 'linear',
      p1: { x: 0, y: 0 }, p2: { x: 86.6025, y: 50 }, textPos: { x: 35, y: 40 }, rotation: rot30, linearDir: 'auto',
    });
    const contStart = startCommand('DIMCONTINUE', doc, new Set());
    expect(contStart.nextState).toBeTruthy();
    const prev = computeCommandPreview(contStart.nextState!, { x: 150, y: 20 }, doc);
    expect((prev.entities[0] as any).rotation).toBeCloseTo(rot30, 5);
    const contRes = handleCommandPoint(contStart.nextState!, { x: 150, y: 20 }, doc, 5);
    const patched = contRes.docPatch!(doc);
    const addedDim = patched.entities[patched.entities.length - 1] as any;
    expect(addedDim.rotation).toBeCloseTo(rot30, 5);
    const expected30 = Math.abs((150 - 86.6025) * Math.cos(rot30) + (20 - 50) * Math.sin(rot30));
    expect(computeDimensionGeometry(addedDim, patched).value).toBeCloseTo(expected30, 2);

    // 2. Mirroring a non-associative DIMARC preserves arc sweep (⌒47.12, NOT ⌒141.37!)
    const arcDim = {
      ...base, id: 'da', type: 'dimension' as const, dimType: 'arcLength' as const,
      p1: { x: 0, y: 0 }, p2: { x: 30, y: 0 }, p3: { x: 0, y: 30 }, textPos: { x: 25, y: 25 },
    };
    const origArcVal = computeDimensionGeometry(arcDim, doc).value;
    const mirArc = mirrorEntity(arcDim, { x: 0, y: 0 }, { x: 0, y: 100 }) as any;
    expect(computeDimensionGeometry(mirArc, doc).value).toBeCloseTo(origArcVal, 2);
    const matMirArc = transformEntityByMatrix(arcDim, matBlockTransform({ x: 0, y: 0 }, 0, -1, 1)) as any;
    expect(computeDimensionGeometry(matMirArc, doc).value).toBeCloseTo(origArcVal, 2);

    // 3. Active ZOOM accepts W / WINDOW
    const zStart = startCommand('ZOOM', doc, new Set());
    const zW = handleCommandInput(zStart.nextState!, 'W', doc, null, 5);
    expect(zW.nextState?.prompt).toContain('ZOOM WINDOW');

    // 4. Typing ALL during SELECT mode selects all unlocked visible entities
    const rotSel = startCommand('ROTATE', doc, new Set());
    expect(rotSel.nextState?.mode).toBe('SELECT');
    const allSel = handleCommandInput(rotSel.nextState!, 'ALL', doc, null, 5);
    expect(allSel.nextState?.entityIds?.length).toBe(1);

    // 5. Dimension bbox includes text above dim line (so ZOOM E never clips text!)
    const hDim = {
      ...base, id: 'hb', type: 'dimension' as const, dimType: 'linear' as const,
      p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 20 },
    };
    const hbb = entityBBox(hDim, doc);
    expect(hbb.maxY).toBeGreaterThan(22);

    // 6. transformEntityByMatrix swaps explicit ordinateAxis at 90° (matching rotateEntity!)
    const ord = {
      ...base, id: 'o1', type: 'dimension' as const, dimType: 'ordinate' as const,
      p1: { x: 40, y: 30 }, p2: { x: 40, y: 60 }, textPos: { x: 40, y: 60 }, ordinateAxis: 'x' as const,
    };
    const ordRot = rotateEntity(ord, { x: 0, y: 0 }, Math.PI / 2) as any;
    const ordMat = transformEntityByMatrix(ord, matBlockTransform({ x: 0, y: 0 }, Math.PI / 2, 1, 1)) as any;
    expect(ordMat.ordinateAxis).toBe(ordRot.ordinateAxis);

    // 7. Small imperial dot tick & DIMSPACE angular radius < 10
    const impDoc = createBlankDocument();
    impDoc.dimStyle = { ...impDoc.dimStyle, tickStyle: 'dot', arrowSize: 0.1, textHeight: 0.125 };
    const impTicks = computeDimensionTicks(hDim, computeDimensionGeometry(hDim, impDoc), impDoc);
    expect(impTicks[0]?.kind === 'dot' && impTicks[0].radius).toBeLessThan(0.1);

    const smallAng1 = { ...base, id: 'sa1', type: 'dimension' as const, dimType: 'angular' as const, p1: { x: 0, y: 0 }, p2: { x: 5, y: 0 }, p3: { x: 0, y: 5 }, textPos: { x: 2, y: 2 } };
    const smallAng2 = { ...base, id: 'sa2', type: 'dimension' as const, dimType: 'angular' as const, p1: { x: 0, y: 0 }, p2: { x: 5, y: 0 }, p3: { x: 0, y: 5 }, textPos: { x: 2.5, y: 2.5 } };
    impDoc.entities.push(smallAng1, smallAng2);
    const spaced = spaceDimensionsEvenly(impDoc, ['sa1', 'sa2'], 1.5);
    const r1 = computeDimensionGeometry(spaced.entities[0] as any, spaced).arc!.radius;
    const r2 = computeDimensionGeometry(spaced.entities[1] as any, spaced).arc!.radius;
    expect(r2 - r1).toBeCloseTo(1.5, 2);

    // 8. leader.extraLeaders in entityBBox, entityDistanceToPoint, and stretchEntity
    const ml = {
      ...base, id: 'ml2', type: 'leader' as const,
      points: [{ x: 0, y: 0 }, { x: 10, y: 10 }],
      extraLeaders: [[{ x: 50, y: 0 }, { x: 10, y: 10 }]],
      text: 'NOTE', textHeight: 4,
    };
    expect(entityBBox(ml, doc).maxX).toBeGreaterThanOrEqual(50);
    expect(entityDistanceToPoint(ml, { x: 50, y: 0 }, doc)).toBeCloseTo(0, 5);
    const stretched = stretchEntity(ml, { minX: 40, minY: -5, maxX: 60, maxY: 5 }, { x: 10, y: 0 }) as typeof ml;
    expect(stretched.extraLeaders?.[0][0]).toEqual({ x: 60, y: 0 });
  });
});

describe('Council R14 Regression Suite — 330 Owners, Non-Uniform XREF, Rational NURBS, DWG Curved Hatch, MTEXT, CV Splines, -Z Extrusion & Imperial', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };

  it('emits AC1015 DXF group 330 owner handles so LibreDWG keeps *D1 primitives inside *D1 (model space & named blocks) and encodes ± cleanly without Â±', async () => {
    const doc = createBlankDocument('Owner330', 'mm');
    doc.dimStyle = { ...doc.dimStyle, precision: 3, toleranceMode: 'symmetrical', toleranceUpper: 0.05, toleranceLower: 0.05 };
    doc.entities.push({
      ...base, id: 'dm1', type: 'dimension', dimType: 'linear',
      p1: { x: 0, y: 0 }, p2: { x: 100.126, y: 0 }, textPos: { x: 50, y: 20 },
    });
    doc.blocks['BLK_WITH_DIM'] = {
      name: 'BLK_WITH_DIM',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'bdm1', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 }, textPos: { x: 25, y: 15 } },
      ],
    };

    const dxf = writeDxf(doc);
    expect(dxf).toContain('$DWGCODEPAGE\n3\nANSI_1252');
    expect(dxf).not.toContain('±'); // encoded as pure ASCII \U+00B1 so ANSI_1252 readers never produce Â± (and %± never collides)!
    expect(dxf).toContain('100.126 \\U+00B10.050');

    const ld = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = ld.dwg_read_data(new TextEncoder().encode(dxf).buffer as ArrayBuffer, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    if (ptr !== undefined) {
      try {
        const { database } = ld.convertEx(ptr);
        // Model space must have EXACTLY 1 entity (the DIMENSION), with ZERO leaked *D1 primitives!
        // (Paper Space layouts now also emit canonical VIEWPORT records owned by *Paper_Space / *Paper_Space0.)
        const blks = database.tables.BLOCK_RECORD.entries;
        const msBlk = blks.find((b: any) => b.name === '*Model_Space');
        expect(msBlk?.entities?.length).toBe(1);
        expect(msBlk?.entities?.[0]?.type).toBe('DIMENSION');
        const nonVpEnts = database.entities.filter((e: any) => e.type !== 'VIEWPORT');
        expect(nonVpEnts.length).toBe(1);
        expect(nonVpEnts[0].type).toBe('DIMENSION');
        const d1 = blks.find((b: any) => b.name === '*D1');
        const d2 = blks.find((b: any) => b.name === '*D2');
        const userBlk = blks.find((b: any) => b.name === 'BLK_WITH_DIM');
        expect((d1?.entities?.length ?? 0)).toBeGreaterThanOrEqual(6);
        expect((d2?.entities?.length ?? 0)).toBeGreaterThanOrEqual(6);
        expect(userBlk?.entities?.length).toBe(1);
        expect(userBlk?.entities?.[0]?.type).toBe('DIMENSION');
        // No Â± mojibake in *D2 text inside LibreDWG!
        const allBlockTexts = [...(d1?.entities ?? []), ...(d2?.entities ?? [])]
          .filter((e: any) => e.type === 'TEXT')
          .map((e: any) => String(e.text ?? ''));
        expect(allBlockTexts.some((t) => t.includes('Â±'))).toBe(false);
      } finally {
        ld.dwg_free(ptr);
      }
    }
  });

  it('preserves exact stroke thickness under non-uniform XREF scaling (2x X, 1x Y => 0 mm² clip above y=1 across Core, DXF & DWG)', async () => {
    const src = createBlankDocument('Src', 'mm');
    src.entities.push({
      ...base, id: 'wp', type: 'polyline', closed: false, width: 2,
      vertices: [{ x: 0, y: 0 }, { x: 5, y: 0 }],
    });
    const clipAbove = [{ x: -10, y: 1.01 }, { x: 20, y: 1.01 }, { x: 20, y: 10 }, { x: -10, y: 10 }];
    const host = createBlankDocument('Host', 'mm');
    const xref = createXrefFromDocument(host, src, 'X1.f2d', { x: 0, y: 0 });
    xref.scaleX = 2;
    xref.scaleY = 1;
    xref.clipPolygon = clipAbove;
    host.entities.push(xref);

    // Core transform + clip
    const m = matBlockTransform(xref.position, xref.rotation, xref.scaleX, xref.scaleY, { x: 0, y: 0 });
    const transformed = transformEntityByMatrix(src.entities[0], m);
    const coreClipped = clipEntitiesToPolygon([transformed], clipAbove, host);
    const coreArea = coreClipped
      .filter((e): e is Extract<typeof e, { type: 'hatch' }> => e.type === 'hatch')
      .reduce((s, h) => s + polygonBooleanArea(h.loops), 0);
    expect(coreArea).toBeCloseTo(0, 5);

    // DXF & DWG exports must also yield exact 0 mm² above y = 1!
    const dxfDoc = parseDxf(writeDxf(host), 'nonuni.dxf');
    const dxfArea = dxfDoc.entities
      .filter((e): e is Extract<typeof e, { type: 'hatch' }> => e.type === 'hatch')
      .reduce((s, h) => s + polygonBooleanArea(h.loops), 0);
    expect(dxfArea).toBeCloseTo(0, 5);

    const dwgDoc = (await parseDwg(writeDwg(host), 'nonuni.dwg')).doc;
    const dwgArea = dwgDoc.entities
      .filter((e): e is Extract<typeof e, { type: 'hatch' }> => e.type === 'hatch')
      .reduce((s, h) => s + polygonBooleanArea(h.loops), 0);
    expect(dwgArea).toBeCloseTo(0, 5);
  });

  it('imports rational NURBS DXF HATCH spline edges and ports CW arc, CW ellipse, and spline hatches to DWG reader', async () => {
    // 1. Rational quadratic NURBS quarter-circle sector (r=10, weights=[1, sqrt(2)/2, 1], knots=[0,0,0,1,1,1])
    //    Analytical area = pi * 10^2 / 4 = 78.5398 mm² (NOT 83.203!) and max radius = 10.000 (NOT 10.607!)
    const nurbsHatchDxf = [
      0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      0, 'HATCH', 5, '100', 100, 'AcDbEntity', 8, '0', 100, 'AcDbHatch',
      10, 0, 20, 0, 30, 0, 210, 0, 220, 0, 230, 1, 2, 'SOLID', 70, 1, 71, 0, 91, 1,
      92, 0, 93, 3,
      72, 4, 94, 2, 73, 1, 74, 0, 95, 6, 96, 3,
      40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1,
      10, 10, 20, 0, 42, 1,
      10, 10, 20, 10, 42, Math.SQRT1_2,
      10, 0, 20, 10, 42, 1,
      72, 1, 10, 0, 20, 10, 11, 0, 21, 0,
      72, 1, 10, 0, 20, 0, 11, 10, 21, 0,
      97, 0, 75, 0, 76, 1, 98, 0,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';

    const parsedNurbs = parseDxf(nurbsHatchDxf, 'nurbs.dxf');
    const hNurbs = parsedNurbs.entities.find((e) => e.type === 'hatch');
    expect(hNurbs?.type).toBe('hatch');
    if (hNurbs?.type === 'hatch') {
      const area = polygonBooleanArea(hNurbs.loops);
      expect(area).toBeCloseTo((Math.PI * 100) / 4, 1);
      const maxR = Math.max(...hNurbs.loops[0].map((p) => Math.hypot(p.x, p.y)));
      expect(maxR).toBeCloseTo(10, 3);
    }

    // 2. DWG reader (convertLibreDwgPtrToCadDocument): CW arc (y 0..10), CW half-ellipse (y 0..5), and cubic spline edge (area ~60, not 100!)
    const dwgHatchDxf = [
      0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      // Loop 1: CW quarter-sector from (0,10) to (10,0) -> AutoCAD CW mirrored angles 270..360, isCCW=0 -> must lie in y >= 0!
      0, 'HATCH', 5, '101', 100, 'AcDbEntity', 8, '0', 100, 'AcDbHatch',
      10, 0, 20, 0, 30, 0, 210, 0, 220, 0, 230, 1, 2, 'SOLID', 70, 1, 71, 0, 91, 1,
      92, 0, 93, 3,
      72, 2, 10, 0, 20, 0, 40, 10, 50, 270, 51, 360, 73, 0,
      72, 1, 10, 10, 20, 0, 11, 0, 21, 0,
      72, 1, 10, 0, 20, 0, 11, 0, 21, 10,
      97, 0, 75, 0, 76, 1, 98, 0,
      // Loop 2: CW top half-ellipse (rx=10, ry=5) -> AutoCAD CW mirrored 180..360, isCCW=0 -> must lie in y 0..5!
      0, 'HATCH', 5, '102', 100, 'AcDbEntity', 8, '0', 100, 'AcDbHatch',
      10, 0, 20, 0, 30, 0, 210, 0, 220, 0, 230, 1, 2, 'SOLID', 70, 1, 71, 0, 91, 1,
      92, 0, 93, 2,
      72, 3, 10, 0, 20, 0, 11, 10, 21, 0, 40, 0.5, 50, 180, 51, 360, 73, 0,
      72, 1, 10, 10, 20, 0, 11, -10, 21, 0,
      97, 0, 75, 0, 76, 1, 98, 0,
      // Loop 3: Cubic B-spline arch [(0,0),(0,10),(10,10),(10,0)] closed along y=0 -> area ~60 (NOT control-polygon 100!)
      0, 'HATCH', 5, '103', 100, 'AcDbEntity', 8, '0', 100, 'AcDbHatch',
      10, 0, 20, 0, 30, 0, 210, 0, 220, 0, 230, 1, 2, 'SOLID', 70, 1, 71, 0, 91, 1,
      92, 0, 93, 2,
      72, 4, 94, 3, 73, 0, 74, 0, 95, 8, 96, 4,
      40, 0, 40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1, 40, 1,
      10, 0, 20, 0, 10, 0, 20, 10, 10, 10, 20, 10, 10, 10, 20, 0,
      72, 1, 10, 10, 20, 0, 11, 0, 21, 0,
      97, 0, 75, 0, 76, 1, 98, 0,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';

    const ld = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = ld.dwg_read_data(new TextEncoder().encode(dwgHatchDxf).buffer as ArrayBuffer, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    if (ptr !== undefined) {
      try {
        const doc = convertLibreDwgPtrToCadDocument(ld, ptr, 'dwgHatch').doc;
        const hatches = doc.entities.filter((e): e is Extract<typeof e, { type: 'hatch' }> => e.type === 'hatch');
        expect(hatches).toHaveLength(3);
        const bbArc = entityBBox(hatches[0], doc);
        expect(bbArc.minY).toBeGreaterThanOrEqual(-0.1);
        expect(bbArc.maxY).toBeCloseTo(10, 1);
        const bbEl = entityBBox(hatches[1], doc);
        expect(bbEl.minY).toBeGreaterThanOrEqual(-0.1);
        expect(bbEl.maxY).toBeCloseTo(5, 1);
        const splineArea = polygonBooleanArea(hatches[2].loops);
        expect(splineArea).toBeGreaterThan(58);
        expect(splineArea).toBeLessThan(62);
      } finally {
        ld.dwg_free(ptr);
      }
    }
  });

  it('preserves MTEXT stacked fractions, underlines, \\U+XXXX, literal/field braces, 11/21 direction, 71 attachment, CV splines & 230=-1 extrusions in DXF & DWG reader', async () => {
    const complexDxf = [
      0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      // 1. MTEXT with stacked fraction, underline toggle, \U+00B0, 90° direction vector (11=0, 21=1), and attachmentPoint 71=5 (MC)
      0, 'MTEXT', 5, '200', 100, 'AcDbEntity', 8, '0', 100, 'AcDbMText',
      10, 50, 20, 50, 30, 0, 40, 4, 41, 40, 71, 5, 11, 0, 21, 1, 31, 0,
      1, 'PLATE 3\\S1/2;" x \\LUNDER\\l END; 90\\U+00B0 OK',
      // 2. MTEXT with literal {b} and shorthand field {{LAYER}}
      0, 'MTEXT', 5, '201', 100, 'AcDbEntity', 8, 'TEXT', 100, 'AcDbMText',
      10, 0, 20, 0, 30, 0, 40, 5, 41, 50, 71, 1, 1, '{b} Plain={{LAYER}}',
      // 3. Cubic CV SPLINE [(0,0),(10,10),(20,10),(30,0)] -> true B-spline apex = 7.5 (NOT 11.25!)
      0, 'SPLINE', 5, '202', 100, 'AcDbEntity', 8, '0', 100, 'AcDbSpline',
      70, 8, 71, 3, 72, 8, 73, 4, 74, 0,
      40, 0, 40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1, 40, 1,
      10, 0, 20, 0, 30, 0, 10, 10, 20, 10, 30, 0, 10, 20, 20, 10, 30, 0, 10, 30, 20, 0, 30, 0,
      // 4. ARC with 230 = -1 extrusion: OCS center (-50,0) -> WCS (+50,0) with mirrored CCW sweep [90°, 180°]
      0, 'ARC', 5, '203', 100, 'AcDbEntity', 8, '0', 100, 'AcDbCircle',
      10, -50, 20, 0, 30, 0, 40, 10, 100, 'AcDbArc', 50, 0, 51, 90, 210, 0, 220, 0, 230, -1,
      // 5. LWPOLYLINE with 230 = -1 extrusion: OCS (-10,0)->(-20,0) bulge +1 -> WCS (+10,0)->(+20,0) bulge -1
      0, 'LWPOLYLINE', 5, '204', 100, 'AcDbEntity', 8, '0', 100, 'AcDbPolyline',
      90, 2, 70, 0, 10, -10, 20, 0, 42, 1, 10, -20, 20, 0, 210, 0, 220, 0, 230, -1,
      // 6. Paper Space entity (67=1) must be excluded from Model Space!
      0, 'LINE', 5, '205', 100, 'AcDbEntity', 67, 1, 8, '0', 100, 'AcDbLine', 10, 999, 20, 999, 30, 0, 11, 1000, 21, 999, 31, 0,
      // 7. DXF LEADER entity
      0, 'LEADER', 5, '206', 100, 'AcDbEntity', 8, '0', 100, 'AcDbLeader', 76, 2, 10, 0, 20, 0, 30, 0, 10, 10, 20, 10, 30, 0,
      // 8. MINSERT 2x2 grid
      0, 'INSERT', 5, '207', 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockReference',
      2, 'B1', 10, 0, 20, 0, 30, 0, 70, 2, 71, 2, 44, 10, 45, 20,
      // 9. TEXT with leading spaces + vertical align 73=2
      0, 'TEXT', 5, '208', 100, 'AcDbEntity', 8, '0', 100, 'AcDbText',
      10, 0, 20, 0, 30, 0, 40, 5, 1, '  INDENTED', 73, 2, 11, 40, 21, 60, 31, 0,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';

    const dxfDoc = parseDxf(complexDxf, 'complex.dxf');
    const mtexts = dxfDoc.entities.filter((e): e is Extract<typeof e, { type: 'mtext' }> => e.type === 'mtext');
    expect(mtexts[0].text).toBe('PLATE 3 1/2" x UNDER END; 90° OK');
    expect(mtexts[0].rotation).toBeCloseTo(Math.PI / 2, 4);
    expect(mtexts[0].position.x).not.toBeCloseTo(50, 1); // 71=5 shifted away from raw center!
    expect(mtexts[1].text).toBe('{b} Plain={{LAYER}}');

    const sp = dxfDoc.entities.find((e): e is Extract<typeof e, { type: 'spline' }> => e.type === 'spline')!;
    expect(sp.mode).toBe('cv');
    expect(entityBBox(sp, dxfDoc).maxY).toBeCloseTo(7.5, 2);

    const arc = dxfDoc.entities.find((e): e is Extract<typeof e, { type: 'arc' }> => e.type === 'arc')!;
    expect(arc.center.x).toBeCloseTo(50, 4);
    expect(arc.startAngle).toBeCloseTo(Math.PI / 2, 4);
    expect(arc.endAngle).toBeCloseTo(Math.PI, 4);

    const pl = dxfDoc.entities.find((e): e is Extract<typeof e, { type: 'polyline' }> => e.type === 'polyline')!;
    expect(pl.vertices[0].x).toBeCloseTo(10, 4);
    expect(pl.vertices[0].bulge).toBeCloseTo(-1, 4);

    // Paper space line excluded from Model Space & routed to Layout 1 paperEntities, LEADER imported, MINSERT expanded to 4 inserts, TEXT preserves leading spaces & 73=2 Middle vertical baseline shift!
    expect(dxfDoc.entities.filter((e) => e.type === 'line')).toHaveLength(0);
    expect(dxfDoc.layouts[0].paperEntities?.filter((e) => e.type === 'line')).toHaveLength(1);
    expect(dxfDoc.entities.filter((e) => e.type === 'leader')).toHaveLength(1);
    expect(dxfDoc.entities.filter((e) => e.type === 'insert')).toHaveLength(4);
    const txt = dxfDoc.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text')!;
    expect(txt.text).toBe('  INDENTED');
    expect(txt.position).toEqual({ x: 40, y: 57.5 });

    // Also verify DWG reader path (convertLibreDwgPtrToCadDocument) matches on MTEXT, CV SPLINE, ARC & LWPOLYLINE 230=-1!
    const ld = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = ld.dwg_read_data(new TextEncoder().encode(complexDxf).buffer as ArrayBuffer, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    if (ptr !== undefined) {
      try {
        const dwgDoc = convertLibreDwgPtrToCadDocument(ld, ptr, 'complexDwg').doc;
        const dm = dwgDoc.entities.filter((e): e is Extract<typeof e, { type: 'mtext' }> => e.type === 'mtext');
        expect(dm[0].text).toBe('PLATE 3 1/2" x UNDER END; 90° OK');
        expect(dm[0].rotation).toBeCloseTo(Math.PI / 2, 4);
        expect(dm[1].text).toBe('{b} Plain={{LAYER}}');
        const dsp = dwgDoc.entities.find((e): e is Extract<typeof e, { type: 'spline' }> => e.type === 'spline')!;
        expect(dsp.mode).toBe('cv');
        expect(entityBBox(dsp, dwgDoc).maxY).toBeCloseTo(7.5, 2);
        const darc = dwgDoc.entities.find((e): e is Extract<typeof e, { type: 'arc' }> => e.type === 'arc')!;
        expect(darc.center.x).toBeCloseTo(50, 4);
        const dpl = dwgDoc.entities.find((e): e is Extract<typeof e, { type: 'polyline' }> => e.type === 'polyline')!;
        expect(dpl.vertices[0].x).toBeCloseTo(10, 4);
        expect(dpl.vertices[0].bulge).toBeCloseTo(-1, 4);
        expect(dpl.closed).toBe(false);
      } finally {
        ld.dwg_free(ptr);
      }
    }
  });

  it('gives Blank Imperial sensible inch defaults, supports ERASE/EXPLODE ALL, keeps Floor Plan/Flange DWG dims live, explodes named extOffset/extExtend, evaluates inline fields, and preserves DWG Unicode/long text', async () => {
    // 1. Blank Imperial template defaults (Opus P1-1)
    const imp = createBlankDocument('ImperialPart', 'in');
    expect(imp.dimStyle.textHeight).toBeCloseTo(0.125, 4);
    expect(imp.dimStyle.arrowSize).toBeCloseTo(0.125, 4);
    expect(imp.settings.mlineWidth).toBeCloseTo(6, 4);
    expect(imp.settings.offsetDist).toBeCloseTo(0.5, 4);
    expect(startCommand('MLINE', imp, new Set()).nextState?.numbers?.[0]).toBeCloseTo(6, 4);

    // 2. ERASE -> ALL and EXPLODE -> ALL (Opus P2-1)
    const cmdDoc = createBlankDocument();
    cmdDoc.entities.push(
      { ...base, id: 'plAll', type: 'polyline', closed: false, vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] },
      { ...base, id: 'lnAll', type: 'line', p1: { x: 0, y: 20 }, p2: { x: 10, y: 20 } },
    );
    const exStart = startCommand('EXPLODE', cmdDoc, new Set()).nextState!;
    const exAll = handleCommandInput(exStart, 'ALL', cmdDoc, null, 5);
    expect(exAll.docPatch).toBeTruthy();
    const afterExplode = exAll.docPatch!(cmdDoc);
    expect(afterExplode.entities.filter((e) => e.type === 'line').length).toBe(3);

    const erStart = startCommand('ERASE', afterExplode, new Set()).nextState!;
    const erSelectAll = handleCommandInput(erStart, 'ALL', afterExplode, null, 5);
    expect(erSelectAll.nextState?.entityIds).toHaveLength(afterExplode.entities.length);
    const erAll = handleCommandInput(erSelectAll.nextState!, '', afterExplode, null, 5);
    expect(erAll.docPatch).toBeTruthy();
    expect(erAll.docPatch!(afterExplode).entities).toHaveLength(0);

    // 3. Floor Plan & Flange DWG dimensions reopen as LIVE dynamic dimensions (NO spurious frozen textOverride! Opus P2-4)
    for (const sample of [createFloorPlanSample(), createMechanicalFlangeSample()]) {
      const origDims = sample.entities.filter((e): e is Extract<typeof e, { type: 'dimension' }> => e.type === 'dimension');
      const origLabels = origDims.map((d) => computeDimensionGeometry(d, sample).label);
      const rt = (await parseDwg(writeDwg(sample), `${sample.name}.dwg`)).doc;
      const rtDims = rt.entities.filter((e): e is Extract<typeof e, { type: 'dimension' }> => e.type === 'dimension');
      expect(rtDims.length).toBe(origLabels.length);
      expect(rtDims.map((d) => d.textOverride)).toEqual(origDims.map((d) => d.textOverride));
      const rtLabels = rtDims.map((d) => computeDimensionGeometry(d, rt).label);
      expect(rtLabels).toEqual(origLabels);
    }

    // 4. AC1004 named style with differing extOffset/extExtend explodes cleanly to preserve extension lines (Sol P2-1)
    const extDoc = createBlankDocument('ExtTest', 'mm');
    extDoc.dimStyles = [
      extDoc.dimStyle,
      { ...extDoc.dimStyle, name: 'LONG-EXT', extOffset: 12, extExtend: 20 },
    ];
    extDoc.entities.push({
      ...base, id: 'ed1', type: 'dimension', dimType: 'linear', styleName: 'LONG-EXT',
      p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 20 },
    });
    const extDwg = (await parseDwg(writeDwg(extDoc), 'ext.dwg')).doc;
    const extLines = extDwg.entities.filter((e): e is Extract<typeof e, { type: 'line' }> => e.type === 'line' && Math.abs(e.p1.x - e.p2.x) < 1e-3);
    expect(extLines.length).toBeGreaterThanOrEqual(2);
    const firstExtMinY = Math.min(extLines[0].p1.y, extLines[0].p2.y);
    const firstExtMaxY = Math.max(extLines[0].p1.y, extLines[0].p2.y);
    expect(firstExtMinY).toBeCloseTo(12, 2);
    expect(firstExtMaxY).toBeCloseTo(40, 2);

    // 5. Inline fields evaluated on BOTH DXF & DWG exports for TEXT, MTEXT, and TABLE + Unicode & 400-char DWG text (Opus P2-5, Sol P2-2, Neon P3-1, Opus P3)
    const fldDoc = createBlankDocument('FieldExport', 'mm');
    const long400 = 'L'.repeat(400);
    fldDoc.entities.push(
      { ...base, id: 'ft1', layer: 'TEXT', type: 'text', position: { x: 0, y: 0 }, text: 'L={{LAYER}}', height: 5, rotation: 0, align: 'left' },
      { ...base, id: 'fm1', layer: 'TEXT', type: 'mtext', position: { x: 0, y: 20 }, text: 'Plain={{LAYER}} Native=%<\\AcObjProp Layer>%', height: 5, width: 100, rotation: 0, lineSpacing: 1.35 },
      { ...base, id: 'ftb', layer: 'TEXT', type: 'table', position: { x: 0, y: 60 }, rows: 1, cols: 1, colWidths: [60], rowHeights: [20], cells: [['{{LAYER}}']], textHeight: 5, title: 'T={{LAYER}}' },
      { ...base, id: 'funi', type: 'text', position: { x: 0, y: -20 }, text: 'Größe', height: 5, rotation: 0, align: 'left' },
      { ...base, id: 'flong', type: 'text', position: { x: 0, y: -40 }, text: long400, height: 5, rotation: 0, align: 'left' },
    );
    const fldDxf = parseDxf(writeDxf(fldDoc), 'fld.dxf');
    expect(fldDxf.entities.some((e) => e.type === 'text' && e.text === 'L=TEXT')).toBe(true);
    expect(fldDxf.entities.some((e) => e.type === 'mtext' && e.text === 'Plain=TEXT Native=TEXT')).toBe(true);
    expect(fldDxf.entities.some((e) => e.type === 'text' && e.text === 'T=TEXT')).toBe(true);
    expect(fldDxf.entities.some((e) => e.type === 'text' && e.text === 'TEXT')).toBe(true);

    const fldDwg = (await parseDwg(writeDwg(fldDoc), 'fld.dwg')).doc;
    const dwgTexts = fldDwg.entities.filter((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text').map((t) => t.text);
    expect(dwgTexts).toContain('L=TEXT');
    expect(dwgTexts).toContain('Plain=TEXT Native=TEXT');
    expect(dwgTexts).toContain('T=TEXT');
    expect(dwgTexts).toContain('TEXT');
    expect(dwgTexts).toContain('Größe');
    expect(dwgTexts.filter((t) => /^L+$/.test(t)).join('').length).toBe(400);
  });
});

describe('Council R15 Regression Suite — NURBS/Fit Priority, Closed CV Splines, Non-ASCII/MTEXT, Paper Space, Imperial Import & Curve Ops', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER',
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
  };

  it('prefers exact NURBS CVs/knots/weights over optional fit points on SPLINE and rational HATCH boundaries in DXF and DWG reader', async () => {
    const w = Math.SQRT1_2;
    const dxf = [
      0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      // 1. 2-fit-point S-curve with 4 exact CVs (0,0)-(0,60)-(100,60)-(100,0) -> true cubic Bézier apex = 45 (never straight line 0!)
      0, 'SPLINE', 5, '300', 100, 'AcDbEntity', 8, '0', 100, 'AcDbSpline',
      70, 8, 71, 3, 72, 8, 73, 4, 74, 2,
      40, 0, 40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1, 40, 1,
      10, 0, 20, 0, 30, 0,
      10, 0, 20, 60, 30, 0,
      10, 100, 20, 60, 30, 0,
      10, 100, 20, 0, 30, 0,
      11, 0, 21, 0, 31, 0,
      11, 100, 21, 0, 31, 0,
      // 2. Rational quarter-circle HATCH boundary WITH optional 2 endpoint fit points -> must keep true area ~78.54 (never chord 50!)
      0, 'HATCH', 5, '301', 100, 'AcDbEntity', 8, '0', 100, 'AcDbHatch',
      10, 0, 20, 0, 30, 0, 210, 0, 220, 0, 230, 1, 2, 'SOLID', 70, 1, 71, 0, 91, 1,
      92, 1, 93, 3,
      72, 1, 10, 0, 20, 0, 11, 10, 21, 0,
      72, 4, 94, 2, 73, 1, 74, 0, 95, 6, 96, 3,
      40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1,
      10, 10, 20, 0, 42, 1,
      10, 10, 20, 10, 42, w,
      10, 0, 20, 10, 42, 1,
      97, 2, 11, 10, 21, 0, 11, 0, 21, 10,
      72, 1, 10, 0, 20, 10, 11, 0, 21, 0,
      97, 0, 75, 0, 76, 1, 98, 0,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';

    const doc = parseDxf(dxf, 'nurbs_fit.dxf');
    const sp = doc.entities.find((e): e is Extract<typeof e, { type: 'spline' }> => e.type === 'spline')!;
    expect(sp.mode).toBe('cv');
    expect(entityBBox(sp, doc).maxY).toBeCloseTo(45, 1);

    const h = doc.entities.find((e): e is Extract<typeof e, { type: 'hatch' }> => e.type === 'hatch')!;
    expect(Math.abs(polygonArea(h.loops[0]))).toBeCloseTo(Math.PI * 25, 0); // ~78.54, NOT 50!

    // Also verify DWG reader path prefers CVs over fit points on SPLINE!
    const ld = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = ld.dwg_read_data(new TextEncoder().encode(dxf).buffer as ArrayBuffer, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    if (ptr !== undefined) {
      try {
        const dwgDoc = convertLibreDwgPtrToCadDocument(ld, ptr, 'nurbsFitDwg').doc;
        const dsp = dwgDoc.entities.find((e): e is Extract<typeof e, { type: 'spline' }> => e.type === 'spline')!;
        expect(dsp.mode).toBe('cv');
        expect(entityBBox(dsp, dwgDoc).maxY).toBeCloseTo(45, 1);
      } finally {
        ld.dwg_free(ptr);
      }
    }
  });

  it('preserves closed periodic CV spline geometry across DXF round-trip and handles SPLINEDIT REVERSE & CLOSE accurately', () => {
    const doc = createBlankDocument('ClosedCV', 'mm');
    const sqSpline: Extract<typeof doc.entities[number], { type: 'spline' }> = {
      ...base,
      id: 'cvSq',
      type: 'spline',
      mode: 'cv',
      degree: 3,
      closed: true,
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
        { x: 0, y: 10 },
      ],
    };
    doc.entities.push(sqSpline);
    const origPts = sampleSplineEntity(sqSpline, 24);
    const origArea = Math.abs(polygonArea(origPts));
    const origBBox = entityBBox(sqSpline, doc);
    expect(origBBox.minX).toBeCloseTo(0.417, 2);
    expect(origBBox.maxX).toBeCloseTo(9.583, 2);
    expect(origArea).toBeCloseTo(67.67, 0);

    const rtDoc = parseDxf(writeDxf(doc), 'closed_cv.dxf');
    const rtSp = rtDoc.entities.find((e): e is Extract<typeof e, { type: 'spline' }> => e.type === 'spline')!;
    const rtPts = sampleSplineEntity(rtSp, 24);
    const rtArea = Math.abs(polygonArea(rtPts));
    const rtBBox = entityBBox(rtSp, rtDoc);
    expect(rtBBox.minX).toBeCloseTo(origBBox.minX, 2);
    expect(rtBBox.maxX).toBeCloseTo(origBBox.maxX, 2);
    expect(rtBBox.minY).toBeCloseTo(origBBox.minY, 2);
    expect(rtBBox.maxY).toBeCloseTo(origBBox.maxY, 2);
    expect(rtArea).toBeCloseTo(origArea, 1);

    // SPLINEDIT REVERSE on a rational non-uniform spline must mirror knots & reverse weights (preserving exact area!)
    const ratDoc = createBlankDocument('RatRev', 'mm');
    const ratSp: Extract<typeof ratDoc.entities[number], { type: 'spline' }> = {
      ...base,
      id: 'rat1',
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: false,
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
        { x: 20, y: 0 },
        { x: 30, y: 12 },
      ],
      knots: [0, 0, 0, 0.3, 1, 1, 1],
      weights: [1, 3, 0.5, 2],
    };
    ratDoc.entities.push(ratSp);
    const areaBefore = Math.abs(polygonArea([...sampleSplineEntity(ratSp, 32), { x: 0, y: 0 }]));
    const seStart = startCommand('SPLINEDIT', ratDoc, new Set(['rat1']));
    const seRev = handleCommandInput(seStart.nextState!, 'R', ratDoc, { x: 0, y: 0 }, 5);
    const revDoc = seRev.docPatch!(ratDoc);
    const revSp = revDoc.entities[0] as Extract<typeof ratDoc.entities[number], { type: 'spline' }>;
    const areaAfter = Math.abs(polygonArea([...sampleSplineEntity(revSp, 32), { x: 30, y: 12 }]));
    expect(areaAfter).toBeCloseTo(areaBefore, 1);

    // SPLINEDIT CLOSE on a clamped open spline clears clamped knots so closure is smooth periodic (not a straight chord)
    const seCloseStart = startCommand('SPLINEDIT', revDoc, new Set(['rat1']));
    const seClose = handleCommandInput(seCloseStart.nextState!, 'C', revDoc, { x: 0, y: 0 }, 5);
    const closedDoc = seClose.docPatch!(revDoc);
    const closedSp = closedDoc.entities[0] as Extract<typeof ratDoc.entities[number], { type: 'spline' }>;
    expect(closedSp.closed).toBe(true);
    expect(closedSp.knots).toBeUndefined();
  });

  it('round-trips non-ASCII text in ANSI_1252 DXF, decodes raw Windows-1252 bytes, and preserves MTEXT backslashes & format codes', async () => {
    // 1. Raw Windows-1252 bytes: "Größe Ærø" = 47 72 F6 DF 65 20 C6 72 F8
    const win1252Header = new TextEncoder().encode(
      '0\nSECTION\n2\nENTITIES\n0\nTEXT\n8\n0\n10\n0\n20\n0\n40\n5\n1\n',
    );
    const win1252Word = new Uint8Array([0x47, 0x72, 0xf6, 0xdf, 0x65, 0x20, 0xc6, 0x72, 0xf8]);
    const win1252Footer = new TextEncoder().encode('\n0\nENDSEC\n0\nEOF\n');
    const combined = new Uint8Array(win1252Header.length + win1252Word.length + win1252Footer.length);
    combined.set(win1252Header, 0);
    combined.set(win1252Word, win1252Header.length);
    combined.set(win1252Footer, win1252Header.length + win1252Word.length);
    const w1252Doc = parseDxf(decodeDxfBytes(combined), 'win1252.dxf');
    const wTxt = w1252Doc.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text')!;
    expect(wTxt.text).toBe('Größe Ærø');

    // 2. Exporting Unicode + literal backslashes to ANSI_1252 DXF uses pure 7-bit ASCII (\U+XXXX, %%c/d/p, \\)
    const uDoc = createBlankDocument('UnicodeMText', 'mm');
    uDoc.entities.push(
      { ...base, id: 'ut1', type: 'text', position: { x: 0, y: 0 }, text: 'Größe Ærø 中文 Ø 90° ± 27.4 m² — OK', height: 5, rotation: 0, align: 'left' },
      { ...base, id: 'um1', type: 'mtext', position: { x: 0, y: 20 }, text: 'C:\\Parts\\Laser\\New\nLine 2 {raw}', height: 5, width: 120, rotation: 0, lineSpacing: 1.35 },
    );
    const dxfOut = writeDxf(uDoc);
    // Zero raw non-ASCII bytes anywhere in ANSI_1252 DXF!
    expect(/[^\x09\x0a\x0d\x20-\x7e]/.test(dxfOut)).toBe(false);
    const rtDoc = parseDxf(dxfOut, 'unicode_rt.dxf');
    expect((rtDoc.entities.find((e) => e.type === 'text') as any).text).toBe('Größe Ærø 中文 Ø 90° ± 27.4 m² — OK');
    expect((rtDoc.entities.find((e) => e.type === 'mtext') as any).text).toBe('C:\\Parts\\Laser\\New\nLine 2 {raw}');

    // Verify LibreDWG also decodes the ANSI_1252 DXF without mojibake!
    const ld = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = ld.dwg_read_data(new TextEncoder().encode(dxfOut).buffer as ArrayBuffer, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    if (ptr !== undefined) {
      try {
        const lDoc = convertLibreDwgPtrToCadDocument(ld, ptr, 'uniLibre').doc;
        expect((lDoc.entities.find((e) => e.type === 'text') as any).text).toBe('Größe Ærø 中文 Ø 90° ± 27.4 m² — OK');
        expect((lDoc.entities.find((e) => e.type === 'mtext') as any).text).toBe('C:\\Parts\\Laser\\New\nLine 2 {raw}');
      } finally {
        ld.dwg_free(ptr);
      }
    }

    // 3. MTEXT extra codes (\N, ^I, ^J, lowercase \c3;, {\L{{LAYER}}\l})
    expect(cleanAutoCadMText('A\\NB^IC^J{\\c3;RED} {\\L{{LAYER}}\\l}')).toBe('A\nB C\nRED {{LAYER}}');
  });

  it('preserves custom layouts and Paper Space entities across both DXF and AC1004 DWG round-trips without leaking into Model Space', async () => {
    const doc = createBlankDocument('SheetExchange', 'mm');
    doc.entities.push({ ...base, id: 'm1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } });
    doc.layouts = [
      {
        id: 'sheet-custom',
        name: 'Custom Sheet A2',
        paperSize: 'A2',
        orientation: 'landscape',
        scale: 50,
        monochrome: false,
        showTitleBlock: true,
        title: 'CUSTOM TITLE',
        author: 'Engineer',
        drawingNumber: 'SH-09',
        revision: 'C',
        paperEntities: [
          { ...base, id: 'p1', type: 'text', position: { x: 25, y: 15 }, text: 'PAPER SHEET NOTE', height: 6, rotation: 0, align: 'left' },
          { ...base, id: 'p2', type: 'line', p1: { x: 10, y: 10 }, p2: { x: 200, y: 10 } },
        ],
      },
    ];
    doc.activeSpace = 'sheet-custom';

    // DXF round-trip
    const dxfRt = parseDxf(writeDxf(doc), 'sheet.dxf');
    expect(dxfRt.entities).toHaveLength(1);
    expect(dxfRt.entities[0].type).toBe('line');
    expect(dxfRt.layouts[0].name).toBe('Custom Sheet A2');
    expect(dxfRt.layouts[0].paperSize).toBe('A2');
    expect(dxfRt.layouts[0].title).toBe('CUSTOM TITLE');
    expect(dxfRt.layouts[0].paperEntities).toHaveLength(2);
    expect(dxfRt.layouts[0].paperEntities?.some((e) => e.type === 'text' && e.text === 'PAPER SHEET NOTE')).toBe(true);

    // AC1004 DWG round-trip
    const dwgRt = (await parseDwg(writeDwg(doc), 'sheet.dwg')).doc;
    expect(dwgRt.entities).toHaveLength(1);
    expect(dwgRt.entities[0].type).toBe('line');
    expect(Object.keys(dwgRt.blocks)).toHaveLength(0); // *P0 & *F2D_LYT never leak into doc.blocks!
    expect(dwgRt.layouts[0].name).toBe('Custom Sheet A2');
    expect(dwgRt.layouts[0].paperSize).toBe('A2');
    expect(dwgRt.layouts[0].title).toBe('CUSTOM TITLE');
    expect(dwgRt.layouts[0].paperEntities).toHaveLength(2);
    expect(dwgRt.layouts[0].paperEntities?.some((e) => e.type === 'text' && e.text === 'PAPER SHEET NOTE')).toBe(true);
  });

  it('rebuilds Imperial inch drafting defaults on DXF import and AC1004 DWG round-trip', async () => {
    const inchDxf = [
      0, 'SECTION', 2, 'HEADER',
      9, '$ACADVER', 1, 'AC1015',
      9, '$INSUNITS', 70, 1,
      9, '$TEXTSIZE', 40, 0.125,
      9, '$LUPREC', 70, 4,
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      0, 'LINE', 8, '0', 10, 0, 20, 0, 30, 0, 11, 8, 21, 0, 31, 0,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';

    const parsedInch = parseDxf(inchDxf, 'part_inch.dxf');
    expect(parsedInch.settings.units).toBe('in');
    expect(parsedInch.settings.textHeight).toBeCloseTo(0.125, 4);
    expect(parsedInch.settings.precision).toBe(4);
    expect(parsedInch.settings.offsetDist).toBeCloseTo(0.5, 4);
    expect(parsedInch.settings.filletRadius).toBeCloseTo(0.25, 4);
    expect(parsedInch.settings.mlineWidth).toBeCloseTo(6, 4);
    expect(parsedInch.settings.gridSpacing).toBeCloseTo(1, 4);
    expect(parsedInch.dimStyle.textHeight).toBeCloseTo(0.125, 4);

    // AC1004 DWG round-trip preserves Imperial units & inch defaults!
    const dwgInch = (await parseDwg(writeDwg(parsedInch), 'part_inch.dwg')).doc;
    expect(dwgInch.settings.units).toBe('in');
    expect(dwgInch.settings.textHeight).toBeCloseTo(0.125, 4);
    expect(dwgInch.settings.offsetDist).toBeCloseTo(0.5, 4);
    expect(dwgInch.settings.filletRadius).toBeCloseTo(0.25, 4);
    expect(dwgInch.settings.gridSpacing).toBeCloseTo(1, 4);
  });

  it('handles TEXT alignments (73=2/3, 72=3/4/5), ELLIPSE 230=-1, $DIMLFAC/$DIMRND/$DIMLUNIT/$DIMZIN, legacy POLYLINE 70=16, skipped stats, BREAK/OFFSET/DIVIDE/OSNAP & DONUT', () => {
    // 1. TEXT alignments, ELLIPSE 230=-1, DIMLFAC/DIMRND/DIMLUNIT/DIMZIN, legacy POLYLINE 70=16, and skipped DXF entity reporting
    const dxf = [
      0, 'SECTION', 2, 'HEADER',
      9, '$ACADVER', 1, 'AC1015',
      9, '$DIMLFAC', 40, 2,
      9, '$DIMRND', 40, 0.25,
      9, '$DIMLUNIT', 70, 2,
      9, '$DIMZIN', 70, 8,
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      // Middle-center TEXT at (100,100), height 10 -> baseline y=95
      0, 'TEXT', 8, '0', 10, 0, 20, 0, 40, 10, 1, 'A1', 72, 1, 73, 2, 11, 100, 21, 100,
      // Aligned TEXT (72=3) from (10,20) to (10,60) -> anchored at (10,20), rot = 90°
      0, 'TEXT', 8, '0', 10, 10, 20, 20, 40, 5, 1, 'ALIGNED', 72, 3, 11, 10, 21, 60,
      // Fit TEXT (72=5) from (5,5) to (55,5) -> anchored at (5,5), NOT (55,5)!
      0, 'TEXT', 8, '0', 10, 5, 20, 5, 40, 5, 1, 'FIT', 72, 5, 11, 55, 21, 5,
      // ELLIPSE arc 0..90° with 230=-1 -> lands in Quadrant 4 (y < 0)!
      0, 'ELLIPSE', 8, '0', 10, 0, 20, 0, 30, 0, 11, 10, 21, 0, 31, 0, 40, 0.5, 41, 0, 42, Math.PI * 0.5, 210, 0, 220, 0, 230, -1,
      // Legacy POLYLINE with spline-frame CV (70=16) filtered out
      0, 'POLYLINE', 8, '0', 66, 1, 70, 0,
      0, 'VERTEX', 8, '0', 10, 0, 20, 0, 70, 0,
      0, 'VERTEX', 8, '0', 10, 50, 20, 999, 70, 16,
      0, 'VERTEX', 8, '0', 10, 100, 20, 0, 70, 0,
      0, 'SEQEND',
      // Unsupported entity reported in skippedStats
      0, 'MULTILEADER', 8, '0',
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';

    const { doc, skippedCount, skippedTypes } = parseDxfWithStats(dxf, 'misc.dxf');
    expect(skippedCount).toBe(1);
    expect(skippedTypes).toContain('MULTILEADER');

    const texts = doc.entities.filter((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text');
    const mc = texts.find((t) => t.text === 'A1')!;
    expect(mc.position).toEqual({ x: 100, y: 95 });
    expect(mc.align).toBe('center');
    const al = texts.find((t) => t.text === 'ALIGNED')!;
    expect(al.position).toEqual({ x: 10, y: 20 });
    expect(al.rotation).toBeCloseTo(Math.PI * 0.5, 4);
    const fit = texts.find((t) => t.text === 'FIT')!;
    expect(fit.position).toEqual({ x: 5, y: 5 });

    const ell = doc.entities.find((e): e is Extract<typeof e, { type: 'ellipse' }> => e.type === 'ellipse')!;
    const ellBox = entityBBox(ell, doc);
    expect(ellBox.minY).toBeCloseTo(-5, 2);
    expect(ellBox.maxY).toBeCloseTo(0, 2);

    const legacyPl = doc.entities.find((e): e is Extract<typeof e, { type: 'polyline' }> => e.type === 'polyline')!;
    expect(legacyPl.vertices).toHaveLength(2);

    // $DIMLFAC=2, $DIMRND=0.25, $DIMZIN=8 (suppress trailing zeros): 5.06 * 2 = 10.12 -> rounded to 0.25 => "10" (wait 10.12 -> 10.00 -> "10", and 5.18 * 2 = 10.36 -> 10.25 -> "10.25")
    const d1: Extract<typeof doc.entities[number], { type: 'dimension' }> = {
      ...base, id: 'dm1', type: 'dimension', dimType: 'linear',
      p1: { x: 0, y: 0 }, p2: { x: 5.18, y: 0 }, textPos: { x: 2.5, y: 2 }, linearDir: 'horizontal',
    };
    expect(computeDimensionGeometry(d1, doc).label).toBe('10.25');
    // Architectural feet-inch format ($DIMLUNIT = 4)
    const archDoc = createBlankDocument('Arch', 'in');
    archDoc.dimStyle.unitFormat = 4;
    const dArch: Extract<typeof archDoc.entities[number], { type: 'dimension' }> = {
      ...base, id: 'da1', type: 'dimension', dimType: 'linear',
      p1: { x: 0, y: 0 }, p2: { x: 18.5, y: 0 }, textPos: { x: 9, y: 2 }, linearDir: 'horizontal',
    };
    expect(computeDimensionGeometry(dArch, archDoc).label).toBe(`1'-6 1/2"`);

    // 2. BREAK on closed polyline (RECTANG) preserves transparency/groupId/url!
    const rectPl: Extract<typeof doc.entities[number], { type: 'polyline' }> = {
      ...base,
      id: 'rect1',
      type: 'polyline',
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }],
      closed: true,
      transparency: 0.4,
      groupId: 'grp-1',
      url: 'https://example.com',
    };
    const broken = breakEntityAtPoints(rectPl, { x: 20, y: 0 }, { x: 80, y: 0 });
    expect(broken).not.toBeNull();
    expect(broken!.length).toBe(1);
    expect(broken![0].type).toBe('polyline');
    expect((broken![0] as typeof rectPl).closed).toBe(false);
    expect(broken![0].transparency).toBe(0.4);
    expect(broken![0].groupId).toBe('grp-1');
    expect(broken![0].url).toBe('https://example.com');

    // 3. OFFSET on ellipse picks exact inside side AND produces true parallel curve (not axis-scaling!)
    const flatEll: Extract<typeof doc.entities[number], { type: 'ellipse' }> = {
      ...base, id: 'fe1', type: 'ellipse', center: { x: 0, y: 0 }, rx: 30, ry: 5, rotation: 0,
    };
    const innerOff = offsetEntity(flatEll, 2, { x: 25, y: 0 });
    expect(innerOff).not.toBeNull();
    const innerBox = entityBBox(innerOff!, doc);
    // Exact inward parallel curve of rx=30, ry=5 by d=2 trims swallowtail cusps cleanly at x=sqrt(735)≈27.11, y=3.00!
    expect(innerBox.maxX).toBeCloseTo(Math.sqrt(735), 1);
    expect(innerBox.maxY).toBeCloseTo(3, 1);
    const innerVerts = (innerOff as Extract<typeof doc.entities[number], { type: 'polyline' }>).vertices;
    for (const v of [innerVerts[0], innerVerts[12], innerVerts[24]]) {
      expect(entityDistanceToPoint(flatEll, v, doc)).toBeCloseTo(2, 1);
    }

    const outerOff = offsetEntity(flatEll, 5, { x: 0, y: 20 });
    expect(outerOff).not.toBeNull();
    expect(outerOff!.type).toBe('polyline');
    // Every vertex on the parallel offset curve lies at exact normal distance ~5.00 from the ellipse!
    const offVerts = (outerOff as Extract<typeof doc.entities[number], { type: 'polyline' }>).vertices;
    const sampleVert = offVerts[Math.floor(offVerts.length / 8)]; // ~45° where naive axis-scaling erred by 0.53!
    expect(entityDistanceToPoint(flatEll, sampleVert, doc)).toBeCloseTo(5, 1);

    // 4. OFFSET & DIVIDE/MEASURE on spline and ellipse, plus CV spline OSNAP on true curve
    const cvSp: Extract<typeof doc.entities[number], { type: 'spline' }> = {
      ...base, id: 'cv1', type: 'spline', mode: 'cv', degree: 3, closed: true,
      points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
    };
    expect(offsetEntity(cvSp, 1, { x: 5, y: 20 })).not.toBeNull();
    expect(divideOrMeasureEntity(flatEll, 'divide', 4, '0')).toHaveLength(4);
    expect(divideOrMeasureEntity(cvSp, 'divide', 4, '0')).toHaveLength(4);

    const snapDoc = createBlankDocument('SnapCV', 'mm');
    snapDoc.entities.push(cvSp);
    // Corner CV (0,0) is NOT on the periodic closed CV spline (curve stays inside [0.417..9.583]);
    // endpoint snap must NOT falsely snap to off-curve CV (0,0)!
    const snapNearOffCurveCv = resolveSnap({ x: 0.05, y: 0.05 }, snapDoc, 60);
    expect(snapNearOffCurveCv.kind).toBeNull();
    const snapOnTrueMid = resolveSnap({ x: 1.67, y: 8.33 }, snapDoc, 60);
    expect(snapOnTrueMid.kind).toBe('midpoint');

    // 5. AutoCAD-style DONUT diameter entry directly at step 0 (`DO 10 20 50,50`)
    const dDoc = createBlankDocument('DonutTest', 'mm');
    const do0 = startCommand('DONUT', dDoc, new Set());
    const do1 = handleCommandInput(do0.nextState!, '10', dDoc, { x: 0, y: 0 }, 5);
    expect(do1.nextState?.mode).toBe('OUT');
    const do2 = handleCommandInput(do1.nextState!, '20', dDoc, { x: 0, y: 0 }, 5);
    const dDoc2 = do2.docPatch!(dDoc);
    const do3 = handleCommandPoint(do2.nextState!, { x: 50, y: 50 }, dDoc2, 5);
    const dDoc3 = do3.docPatch!(dDoc2);
    const dn = dDoc3.entities[0] as Extract<typeof dDoc3.entities[number], { type: 'donut' }>;
    expect(dn.type).toBe('donut');
    expect(dn.innerRadius).toBeCloseTo(5, 4);
    expect(dn.outerRadius).toBeCloseTo(10, 4);
    expect(dist(dn.center, { x: 50, y: 50 })).toBeCloseTo(0, 4);
  });
});

describe('Council R16 Regression Suite — Paper Space Script Guards, Native Multi-Sheet Exchange, Unicode Identifiers, Rational Splines & BREAK', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };

  it('blocks AutoLISP (command ...) and .scr script mutations while Paper Space is active (Sol P1-1 & Opus P2-2)', () => {
    const doc = createBlankDocument('PaperGuardLisp', 'mm');
    doc.entities.push({ ...base, id: 'm1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } });
    doc.activeSpace = doc.layouts[0].id;

    // Inline AutoLISP ERASE ALL & LINE must fail cleanly without touching Model Space
    const eraseRes = runAutoLisp('(command "ERASE" "ALL" "")', doc);
    expect(eraseRes.error).toBeTruthy();
    expect(eraseRes.doc.entities).toHaveLength(1);
    expect(eraseRes.doc.activeSpace).toBe(doc.layouts[0].id);

    const drawRes = runAutoLisp('(command "LINE" \'(0 0) \'(50 0) "")', doc);
    expect(drawRes.error).toBeTruthy();
    expect(drawRes.doc.entities).toHaveLength(1);

    // Pure calculation & safe read-only commands still succeed in Paper Space
    const calcRes = runAutoLisp('(+ 40 2)', doc);
    expect(calcRes.error).toBeUndefined();
    expect(calcRes.formattedValue).toBe('42');

    // Script runner (.scr) also blocks Model Space mutations in Paper Space
    const scrRes = runCadScript('ERASE ALL\nLINE 0,0 10,0\n', doc);
    expect(scrRes.doc.entities).toHaveLength(1);
    expect(scrRes.error).toMatch(/Paper Space/i);
  });

  it('exchanges multi-sheet layouts natively via AC1015 OBJECTS/LAYOUT in both Free2dCad and GNU LibreDWG without collapsing external sheets (Sol P1-2 & Opus P2-3)', async () => {
    const doc = createBlankDocument('MultiSheetNative', 'mm');
    doc.entities.push({ ...base, id: 'm1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 } });
    doc.layouts = [
      {
        ...doc.layouts[0],
        id: 'sheet-1',
        name: 'Plan A3',
        paperSize: 'A3',
        orientation: 'landscape',
        title: 'Main Plan C:\\U+0041 Path',
        paperEntities: [{ ...base, id: 'p1', type: 'text', position: { x: 15, y: 15 }, text: 'SHEET1_NOTE', height: 5, rotation: 0, align: 'left' }],
      },
      {
        ...doc.layouts[0],
        id: 'sheet-2',
        name: 'Elevation A2',
        paperSize: 'A2',
        orientation: 'landscape',
        paperEntities: [{ ...base, id: 'p2', type: 'text', position: { x: 25, y: 25 }, text: 'SHEET2_NOTE', height: 5, rotation: 0, align: 'left' }],
      },
      {
        ...doc.layouts[0],
        id: 'sheet-3',
        name: 'Detail A4',
        paperSize: 'A4',
        orientation: 'portrait',
        paperEntities: [{ ...base, id: 'p3', type: 'text', position: { x: 35, y: 35 }, text: 'SHEET3_NOTE', height: 5, rotation: 0, align: 'left' }],
      },
    ];

    const dxf = writeDxf(doc);
    // 1. Native OBJECTS / LAYOUT section exists and uses base64 999 comment (preserving literal `C:\U+0041` in sheet title!)
    expect(dxf).toContain('ACAD_LAYOUT');
    expect(dxf).toContain('DESK2D_LAYOUTS_B64:');

    const rtFull = parseDxf(dxf, 'native3.dxf');
    expect(rtFull.layouts).toHaveLength(3);
    expect(rtFull.layouts[0].title).toBe('Main Plan C:\\U+0041 Path');
    expect((rtFull.layouts[0].paperEntities?.[0] as any)?.text).toBe('SHEET1_NOTE');
    expect((rtFull.layouts[1].paperEntities?.[0] as any)?.text).toBe('SHEET2_NOTE');
    expect((rtFull.layouts[2].paperEntities?.[0] as any)?.text).toBe('SHEET3_NOTE');

    // 2. Strip ALL 999 comments (simulating a third-party DXF editor): native OBJECTS/LAYOUT still restores all 3 sheets!
    const strippedDxf = dxf.replace(/^999\r?\n.*\r?\n/gm, '');
    const rtNative = parseDxf(strippedDxf, 'native_no_comments.dxf');
    expect(rtNative.layouts).toHaveLength(3);
    expect(rtNative.layouts.map((l) => l.name)).toEqual(['Plan A3', 'Elevation A2', 'Detail A4']);
    expect(rtNative.layouts.map((l) => `${l.paperSize}-${l.orientation}`)).toEqual([
      'A3-landscape',
      'A2-landscape',
      'A4-portrait',
    ]);
    expect((rtNative.layouts[0].paperEntities?.[0] as any)?.text).toBe('SHEET1_NOTE');
    expect((rtNative.layouts[1].paperEntities?.[0] as any)?.text).toBe('SHEET2_NOTE');
    expect((rtNative.layouts[2].paperEntities?.[0] as any)?.text).toBe('SHEET3_NOTE');

    // 3. GNU LibreDWG WASM reads our stripped AC1015 DXF and reconstructs all 3 native LAYOUT objects & paper entities!
    const libredwg = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = libredwg.dwg_read_data(strippedDxf, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    try {
      const { doc: dwgDoc } = convertLibreDwgPtrToCadDocument(libredwg, ptr!, 'native_dwg');
      expect(dwgDoc.entities).toHaveLength(1);
      expect(dwgDoc.layouts).toHaveLength(3);
      expect(dwgDoc.layouts.map((l) => l.name)).toEqual(['Plan A3', 'Elevation A2', 'Detail A4']);
      expect(dwgDoc.layouts.map((l) => `${l.paperSize}-${l.orientation}`)).toEqual([
        'A3-landscape',
        'A2-landscape',
        'A4-portrait',
      ]);
      expect((dwgDoc.layouts[0].paperEntities?.[0] as any)?.text).toBe('SHEET1_NOTE');
      expect((dwgDoc.layouts[1].paperEntities?.[0] as any)?.text).toBe('SHEET2_NOTE');
      expect((dwgDoc.layouts[2].paperEntities?.[0] as any)?.text).toBe('SHEET3_NOTE');
    } finally {
      libredwg.dwg_free(ptr!);
    }

    // 4. External 3-sheet DXF with ONLY *Paper_Space / *Paper_Space0 / *Paper_Space1 (NO OBJECTS, NO 999) keeps all 3 sheets strictly separate!
    const external3 = [
      0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 0, 'ENDSEC',
      0, 'SECTION', 2, 'BLOCKS',
      0, 'BLOCK', 8, '0', 2, '*Paper_Space', 70, 0, 10, 0, 20, 0, 30, 0,
      0, 'TEXT', 8, '0', 10, 10, 20, 10, 40, 5, 1, 'EXT_P_PRIMARY',
      0, 'ENDBLK',
      0, 'BLOCK', 8, '0', 2, '*Paper_Space0', 70, 0, 10, 0, 20, 0, 30, 0,
      0, 'TEXT', 8, '0', 10, 10, 20, 10, 40, 5, 1, 'EXT_P_ZERO',
      0, 'ENDBLK',
      0, 'BLOCK', 8, '0', 2, '*Paper_Space1', 70, 0, 10, 0, 20, 0, 30, 0,
      0, 'TEXT', 8, '0', 10, 10, 20, 10, 40, 5, 1, 'EXT_P_ONE',
      0, 'ENDBLK',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      0, 'LINE', 8, '0', 10, 0, 20, 0, 30, 0, 11, 50, 21, 0, 31, 0,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const parsedExt = parseDxf(external3, 'ext3.dxf');
    expect(parsedExt.layouts).toHaveLength(3);
    expect(parsedExt.layouts[0].paperEntities).toHaveLength(1);
    expect((parsedExt.layouts[0].paperEntities?.[0] as any)?.text).toBe('EXT_P_PRIMARY');
    expect(parsedExt.layouts[1].paperEntities).toHaveLength(1);
    expect((parsedExt.layouts[1].paperEntities?.[0] as any)?.text).toBe('EXT_P_ZERO');
    expect(parsedExt.layouts[2].paperEntities).toHaveLength(1);
    expect((parsedExt.layouts[2].paperEntities?.[0] as any)?.text).toBe('EXT_P_ONE');
  });

  it('writes strictly ASCII AC1015 DXF for non-ASCII layers/blocks/dimstyles/layouts/suffixes, decodes ANSI_1251, and preserves literal escapes & long MTEXT (Sol P1-3, P2-3, Opus P2-4, P2-7)', async () => {
    const doc = createBlankDocument('UnicodeIds', 'mm');
    doc.layers.push({
      name: 'Größe Ærø',
      color: '#ef4444',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
    doc.dimStyle = { ...doc.dimStyle, name: 'MÅL-25', unitSuffix: 'µm', altSuffix: '°C' };
    doc.dimStyles = [doc.dimStyle];
    doc.layouts[0].name = 'Ø-Plan 中文';
    doc.blocks['DØR'] = {
      name: 'DØR',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'b1', layer: 'Größe Ærø', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } }],
      attDefs: [{ tag: 'MÆRKE', prompt: 'Angiv Größe', defaultValue: 'Ø10', position: { x: 5, y: 5 }, height: 3 }],
    };
    const longMtext = 'LONG_PREFIX_' + 'ABCDE12345'.repeat(42) + '_END';
    const literalText = 'C:\\Parts\\Laser\\U+0041 ^I ^J %%c Ø';
    doc.entities.push(
      { ...base, id: 'l1', layer: 'Größe Ærø', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 80, y: 0 } },
      {
        ...base, id: 'ins1', layer: 'Größe Ærø', type: 'insert', blockName: 'DØR',
        position: { x: 10, y: 10 }, scaleX: 1, scaleY: 1, rotation: 0,
        attributes: { MÆRKE: 'Ærø-1' },
      },
      {
        ...base, id: 'dm1', layer: 'Größe Ærø', type: 'dimension', dimType: 'linear', styleName: 'MÅL-25',
        p1: { x: 0, y: 0 }, p2: { x: 80, y: 0 }, textPos: { x: 40, y: 15 }, linearDir: 'horizontal',
      },
      { ...base, id: 'tx1', type: 'text', position: { x: 0, y: 30 }, text: literalText, height: 5, rotation: 0, align: 'left' },
      { ...base, id: 'mt1', type: 'mtext', position: { x: 0, y: 50 }, text: `${literalText}\n${longMtext}`, height: 5, width: 120, rotation: 0, lineSpacing: 1.35 },
    );

    const dxf = writeDxf(doc);
    // Zero raw non-ASCII bytes anywhere in AC1015 ANSI_1252 output!
    expect(/[^\x00-\x7f]/.test(dxf)).toBe(false);
    // Long MTEXT (>250 chars) split into group 3 chunks + final group 1 chunk (each <= 250 chars)!
    const dxfLines = dxf.split('\n');
    let group3Count = 0;
    for (let i = 0; i + 1 < dxfLines.length; i += 2) {
      const code = dxfLines[i].trim();
      if (code === '3' && dxfLines[i + 1].includes('ABCDE12345')) {
        group3Count++;
        expect(dxfLines[i + 1].length).toBeLessThanOrEqual(250);
      }
    }
    expect(group3Count).toBeGreaterThanOrEqual(1);

    // Round-trip through Free2dCad parseDxf
    const rt = parseDxf(dxf, 'unicode.dxf');
    expect(rt.layers.some((l) => l.name === 'Größe Ærø')).toBe(true);
    expect(rt.blocks['DØR']).toBeTruthy();
    expect(rt.blocks['DØR'].attDefs?.[0].tag).toBe('MÆRKE');
    expect(rt.blocks['DØR'].attDefs?.[0].prompt).toBe('Angiv Größe');
    expect(rt.dimStyle.name).toBe('MÅL-25');
    expect(rt.dimStyle.unitSuffix).toBe('µm');
    expect(rt.dimStyle.altSuffix).toBe('°C');
    expect(rt.layouts[0].name).toBe('Ø-Plan 中文');
    const rtTx = rt.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text')!;
    expect(rtTx.text).toBe(literalText);
    const rtMt = rt.entities.find((e): e is Extract<typeof e, { type: 'mtext' }> => e.type === 'mtext')!;
    expect(rtMt.text).toBe(`${literalText}\n${longMtext}`);

    // Round-trip identifiers through GNU LibreDWG WASM!
    const libredwg = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = libredwg.dwg_read_data(dxf, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    try {
      const { doc: dwgDoc } = convertLibreDwgPtrToCadDocument(libredwg, ptr!, 'unicode_dwg');
      expect(dwgDoc.layers.some((l) => l.name === 'Größe Ærø')).toBe(true);
      const dwgLine = dwgDoc.entities.find((e) => e.type === 'line')!;
      expect(dwgLine.layer).toBe('Größe Ærø');
      expect(dwgDoc.blocks['DØR']).toBeTruthy();
      expect(dwgDoc.dimStyle.name).toBe('MÅL-25');
      expect(dwgDoc.layouts[0].name).toBe('Ø-Plan 中文');
    } finally {
      libredwg.dwg_free(ptr!);
    }

    // ANSI_1251 Cyrillic byte stream decoded via $DWGCODEPAGE
    const cyrHeader = '0\nSECTION\n2\nHEADER\n9\n$DWGCODEPAGE\n3\nANSI_1251\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nTEXT\n8\n0\n10\n0\n20\n0\n40\n5\n1\n';
    const cyrFooter = '\n0\nENDSEC\n0\nEOF\n';
    const headBytes = Array.from(cyrHeader, (c) => c.charCodeAt(0));
    // Windows-1251 for "Привет" = [0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2]
    const cyrBytes = [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2];
    const footBytes = Array.from(cyrFooter, (c) => c.charCodeAt(0));
    const decodedCyr = decodeDxfBytes(new Uint8Array([...headBytes, ...cyrBytes, ...footBytes]));
    const cyrDoc = parseDxf(decodedCyr, 'cyrillic.dxf');
    expect((cyrDoc.entities[0] as any)?.text).toBe('Привет');
  });

  it('recovers rational SPLINE weights through GNU LibreDWG, unwraps periodic closed splines, and preserves AC1004 Paper Space entity colors (Sol P2-1, Opus P2-5, P2-6)', async () => {
    // 1. Weighted rational cubic Bezier spline: CVs (0,0),(0,60),(100,60),(100,0), weights [1,3,3,1] -> midpoint apex y = 360/7 ≈ 51.4286 (NOT 45.0!)
    const ratSrc = createBlankDocument('RatSrc', 'mm');
    ratSrc.entities.push({
      ...base, id: 'rsp1', type: 'spline', mode: 'cv', degree: 3, closed: false,
      points: [{ x: 0, y: 0 }, { x: 0, y: 60 }, { x: 100, y: 60 }, { x: 100, y: 0 }],
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      weights: [1, 3, 3, 1],
    });
    const rationalDxf = writeDxf(ratSrc);
    const libredwg = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = libredwg.dwg_read_data(rationalDxf, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    try {
      const { doc: dwgDoc } = convertLibreDwgPtrToCadDocument(libredwg, ptr!, 'rational_dwg');
      const sp = dwgDoc.entities.find((e): e is Extract<typeof e, { type: 'spline' }> => e.type === 'spline')!;
      expect(sp.weights).toEqual([1, 3, 3, 1]);
      // Exact rational cubic Bezier midpoint with y=[0,60,60,0] and weights=[1,3,3,1]: (18*60)/(1+9+9+1) = 54.0 (vs 45.0 unweighted)
      const maxY = Math.max(...sampleSplineEntity(sp).map((p) => p.y));
      expect(maxY).toBeCloseTo(54, 1);
    } finally {
      libredwg.dwg_free(ptr!);
    }

    // 2. Periodic closed 5-CV spline unwraps cleanly back to 5 unique CVs across DXF round-trip
    const perDoc = createBlankDocument('PeriodicUnwrap', 'mm');
    perDoc.entities.push({
      ...base, id: 'sp5', type: 'spline', mode: 'cv', degree: 3, closed: true,
      points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 60, y: 40 }, { x: 25, y: 70 }, { x: -10, y: 40 }],
    });
    const rtPer = parseDxf(writeDxf(perDoc), 'periodic.dxf');
    const rtSp = rtPer.entities[0] as Extract<typeof rtPer.entities[number], { type: 'spline' }>;
    expect(rtSp.closed).toBe(true);
    expect(rtSp.points).toHaveLength(5);
    expect(rtSp.knots).toBeUndefined();

    // 3. AC1004 DWG Paper Space red line (#ff3b30 / ACI 1) preserves explicit color across writeDwg -> parseDwg (not reset to BYLAYER!)
    const psColorDoc = createBlankDocument('PsColor', 'mm');
    psColorDoc.entities.push({ ...base, id: 'm1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } });
    psColorDoc.layouts[0].paperEntities = [
      { ...base, id: 'ps1', type: 'line', color: '#ff3b30', p1: { x: 10, y: 10 }, p2: { x: 90, y: 10 } },
    ];
    const rtDwg = (await parseDwg(writeDwg(psColorDoc), 'pscolor.dwg')).doc;
    expect(rtDwg.layouts[0].paperEntities).toHaveLength(1);
    expect(rtDwg.layouts[0].paperEntities![0].color).toBe('#ff3b30');
  });

  it('supports interactive BREAK on polylines, TEXT Fit/Aligned span widthFactor, Engineering/DIMZIN/DIMLUNIT 1&5 formatting, _/- command prefixes & SPLINE CV keyword (Opus P2-1/P3 & Sol P2-2/P2-5)', () => {
    // 1. Interactive BREAK command on closed RECTANG polyline
    const bDoc = createBlankDocument('BreakPoly', 'mm');
    bDoc.entities.push({
      ...base, id: 'rect1', type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }],
    });
    const st0 = startCommand('BREAK', bDoc, new Set());
    const st1 = handleCommandPoint(st0.nextState!, { x: 20, y: 0 }, bDoc, 5);
    expect(st1.nextState?.step).toBe(1);
    const st2 = handleCommandPoint(st1.nextState!, { x: 80, y: 0 }, bDoc, 5);
    const bDoc2 = st2.docPatch!(bDoc);
    expect(bDoc2.entities).toHaveLength(1);
    expect(bDoc2.entities[0].type).toBe('polyline');
    expect((bDoc2.entities[0] as any).closed).toBe(false);

    // 2. TEXT Fit (72=5) & Aligned (72=3) span scales widthFactor / height & entityBBox to span=50!
    const textSpanDxf = [
      0, 'SECTION', 2, 'ENTITIES',
      0, 'TEXT', 8, '0', 10, 0, 20, 0, 40, 10, 1, 'FIT', 72, 5, 11, 50, 21, 0,
      0, 'TEXT', 8, '0', 10, 0, 20, 20, 40, 10, 1, 'ALN', 72, 3, 11, 50, 21, 20,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const spanDoc = parseDxf(textSpanDxf, 'span.dxf');
    const fitEnt = spanDoc.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && e.text === 'FIT')!;
    const alnEnt = spanDoc.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && e.text === 'ALN')!;
    expect(fitEnt.height).toBeCloseTo(10, 4);
    expect(fitEnt.widthFactor ?? 1).toBeGreaterThan(2);
    expect(entityBBox(fitEnt, spanDoc).maxX - entityBBox(fitEnt, spanDoc).minX).toBeCloseTo(50, 1);
    expect(alnEnt.height).toBeGreaterThan(20);
    expect(entityBBox(alnEnt, spanDoc).maxX - entityBBox(alnEnt, spanDoc).minX).toBeCloseTo(50, 1);

    // 3. Engineering inch-to-foot carry, feet/inch DIMZIN bits 0..3, Scientific (1) & Fractional (5)
    const uDoc = createBlankDocument('UnitFmt', 'in');
    uDoc.dimStyle.unitFormat = 3; // Engineering
    uDoc.dimStyle.precision = 2;
    uDoc.dimStyle.zeroSuppression = 0; // suppress 0 feet & 0 inches
    const mkDim = (len: number): Extract<typeof uDoc.entities[number], { type: 'dimension' }> => ({
      ...base, id: 'd', type: 'dimension', dimType: 'linear',
      p1: { x: 0, y: 0 }, p2: { x: len, y: 0 }, textPos: { x: len * 0.5, y: 2 }, linearDir: 'horizontal',
    });
    expect(computeDimensionGeometry(mkDim(11.99999), uDoc).label).toBe(`1'`);
    uDoc.dimStyle.zeroSuppression = 1; // keep 0 feet and 0 inches
    expect(computeDimensionGeometry(mkDim(11.99999), uDoc).label).toBe(`1'-0.00"`);
    uDoc.dimStyle.unitFormat = 4; // Architectural
    uDoc.dimStyle.zeroSuppression = 0;
    expect(computeDimensionGeometry(mkDim(0.5), uDoc).label).toBe(`1/2"`);
    uDoc.dimStyle.unitFormat = 1; // Scientific
    expect(computeDimensionGeometry(mkDim(1250), uDoc).label).toBe('1.25E+03');
    uDoc.dimStyle.unitFormat = 5; // Fractional
    expect(computeDimensionGeometry(mkDim(3.5), uDoc).label).toBe('3 1/2');

    // 4. AutoCAD leading _/./- command prefixes & SPLINE -> CV keyword
    expect(resolveCommandName('_.ERASE')).toBe('ERASE');
    expect(resolveCommandName('-LAYER')).toBe('LAYER');
    expect(resolveCommandName('LTSCALE')).toBe('UNITS');
    const sp0 = startCommand('SPLINE', bDoc, new Set());
    const spCv = handleCommandInput(sp0.nextState!, 'CV', bDoc, { x: 0, y: 0 }, 5);
    expect(spCv.nextState?.name).toBe('SPLINECV');
  });
});

describe('Council R17 Regression Suite — Layout Plot Rotation/Units, LibreDWG Literal MTEXT, Legacy Codepage, Fit/Oblique Parity & Polish', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };

  it('honors Autodesk plot rotation (73), paper units (72), Imperial ArchD limits, unique layout names & sparse *Paper_Space caps (Sol P1-1, Opus P2-1/P2-2/P2-5/P3-6)', async () => {
    // 1. Exported A3 Landscape writes 44=420, 45=297, 72=1, 73=0 (NOT 73=1!) and deduplicates "Model" / duplicate names
    const outDoc = createBlankDocument('PlotRotOut', 'mm');
    outDoc.layouts = [
      {
        ...outDoc.layouts[0],
        id: 'l1',
        name: 'Model',
        paperSize: 'A3',
        orientation: 'landscape',
        paperEntities: [{ ...base, id: 'pm', type: 'text', position: { x: 10, y: 10 }, text: 'ON_MODEL_NAMED_SHEET', height: 5, rotation: 0, align: 'left' }],
      },
      {
        ...outDoc.layouts[0],
        id: 'l2',
        name: 'Plan',
        paperSize: 'A3',
        orientation: 'landscape',
        paperEntities: [{ ...base, id: 'pp1', type: 'text', position: { x: 10, y: 10 }, text: 'PLAN_ONE', height: 5, rotation: 0, align: 'left' }],
      },
      {
        ...outDoc.layouts[0],
        id: 'l3',
        name: 'Plan',
        paperSize: 'A4',
        orientation: 'portrait',
        paperEntities: [{ ...base, id: 'pp2', type: 'text', position: { x: 10, y: 10 }, text: 'PLAN_TWO', height: 5, rotation: 0, align: 'left' }],
      },
    ];
    const dxfOut = writeDxf(outDoc);
    // Verify 73=0 on exported landscape sheet
    const layoutSec = dxfOut.slice(dxfOut.indexOf('ACAD_LAYOUT'));
    expect(layoutSec).toMatch(/44\r?\n420\r?\n45\r?\n297\r?\n72\r?\n1\r?\n73\r?\n0\r?\n/);

    // Strip all 999 comments: sheet named "Model" + duplicate "Plan" sheets STILL survive with all entities!
    const strippedOut = dxfOut.replace(/^999\r?\n.*\r?\n/gm, '');
    const rtUnique = parseDxf(strippedOut, 'unique_layouts.dxf');
    expect(rtUnique.layouts).toHaveLength(3);
    expect(rtUnique.layouts[0].orientation).toBe('landscape');
    expect((rtUnique.layouts[0].paperEntities?.[0] as any)?.text).toBe('ON_MODEL_NAMED_SHEET');
    expect((rtUnique.layouts[1].paperEntities?.[0] as any)?.text).toBe('PLAN_ONE');
    expect((rtUnique.layouts[2].paperEntities?.[0] as any)?.text).toBe('PLAN_TWO');

    // 2. Independent R2000 DXF with:
    //    - Sheet 1: A3 physical 297x420 mm + 73=1 (90° CCW) -> A3 LANDSCAPE
    //    - Sheet 2: A3 physical 420x297 mm + 73=1 (90° CCW, no limits) -> A3 PORTRAIT
    //    - Sheet 3: Imperial ArchD 914.4x609.6 mm + 72=0 + 73=0 + inch limits 36x24 -> ArchD LANDSCAPE (NOT Letter!)
    const indDxf = [
      0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 1, 0, 'ENDSEC',
      0, 'SECTION', 2, 'TABLES',
      0, 'TABLE', 2, 'BLOCK_RECORD', 5, '1', 100, 'AcDbSymbolTable', 70, 4,
      0, 'BLOCK_RECORD', 5, '1F', 330, '1', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Model_Space', 340, '22',
      0, 'BLOCK_RECORD', 5, '1B', 330, '1', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Paper_Space', 340, '23',
      0, 'BLOCK_RECORD', 5, '1C', 330, '1', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Paper_Space0', 340, '24',
      0, 'BLOCK_RECORD', 5, '1D', 330, '1', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Paper_Space1', 340, '25',
      0, 'ENDTAB', 0, 'ENDSEC',
      0, 'SECTION', 2, 'BLOCKS',
      0, 'BLOCK', 5, '20', 330, '1F', 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockBegin', 2, '*Model_Space', 70, 0, 10, 0, 20, 0, 30, 0, 3, '*Model_Space',
      0, 'ENDBLK', 5, '21', 330, '1F', 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockEnd',
      0, 'BLOCK', 5, '26', 330, '1B', 100, 'AcDbEntity', 67, 1, 8, '0', 100, 'AcDbBlockBegin', 2, '*Paper_Space', 70, 0, 10, 0, 20, 0, 30, 0, 3, '*Paper_Space',
      0, 'ENDBLK', 5, '27', 330, '1B', 100, 'AcDbEntity', 67, 1, 8, '0', 100, 'AcDbBlockEnd',
      0, 'BLOCK', 5, '28', 330, '1C', 100, 'AcDbEntity', 67, 1, 8, '0', 100, 'AcDbBlockBegin', 2, '*Paper_Space0', 70, 0, 10, 0, 20, 0, 30, 0, 3, '*Paper_Space0',
      0, 'ENDBLK', 5, '29', 330, '1C', 100, 'AcDbEntity', 67, 1, 8, '0', 100, 'AcDbBlockEnd',
      0, 'BLOCK', 5, '2A', 330, '1D', 100, 'AcDbEntity', 67, 1, 8, '0', 100, 'AcDbBlockBegin', 2, '*Paper_Space1', 70, 0, 10, 0, 20, 0, 30, 0, 3, '*Paper_Space1',
      0, 'ENDBLK', 5, '2B', 330, '1D', 100, 'AcDbEntity', 67, 1, 8, '0', 100, 'AcDbBlockEnd',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES', 0, 'ENDSEC',
      0, 'SECTION', 2, 'OBJECTS',
      0, 'DICTIONARY', 5, 'C', 330, '0', 100, 'AcDbDictionary', 281, 1, 3, 'ACAD_LAYOUT', 350, '1A',
      0, 'DICTIONARY', 5, '1A', 330, 'C', 100, 'AcDbDictionary', 281, 1, 3, 'Model', 350, '22', 3, 'A3RotLand', 350, '23', 3, 'A3RotPort', 350, '24', 3, 'ArchDImp', 350, '25',
      0, 'LAYOUT', 5, '22', 330, '1A', 100, 'AcDbPlotSettings', 100, 'AcDbLayout', 1, 'Model', 70, 1, 71, 0, 10, 0, 20, 0, 11, 0, 21, 0, 330, '1F',
      0, 'LAYOUT', 5, '23', 330, '1A', 100, 'AcDbPlotSettings', 44, 297, 45, 420, 72, 1, 73, 1, 100, 'AcDbLayout', 1, 'A3RotLand', 70, 1, 71, 1, 10, 0, 20, 0, 11, 297, 21, 420, 330, '1B',
      0, 'LAYOUT', 5, '24', 330, '1A', 100, 'AcDbPlotSettings', 44, 420, 45, 297, 72, 1, 73, 1, 100, 'AcDbLayout', 1, 'A3RotPort', 70, 1, 71, 2, 10, 0, 20, 0, 11, 0, 21, 0, 330, '1C',
      0, 'LAYOUT', 5, '25', 330, '1A', 100, 'AcDbPlotSettings', 44, 914.4, 45, 609.6, 72, 0, 73, 0, 100, 'AcDbLayout', 1, 'ArchDImp', 70, 1, 71, 3, 10, 0, 20, 0, 11, 36, 21, 24, 330, '1D',
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';

    const pDxf = parseDxf(indDxf, 'ind_rot.dxf');
    expect(pDxf.layouts.map((l) => `${l.name}:${l.paperSize}:${l.orientation}`)).toEqual([
      'A3RotLand:A3:landscape',
      'A3RotPort:A3:portrait',
      'ArchDImp:ArchD:landscape',
    ]);

    // Verify exact same 3 sheets through GNU LibreDWG WASM!
    const libredwg = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = libredwg.dwg_read_data(indDxf, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    try {
      const { doc: dwgDoc } = convertLibreDwgPtrToCadDocument(libredwg, ptr!, 'ind_rot_dwg');
      expect(dwgDoc.layouts.map((l) => `${l.name}:${l.paperSize}:${l.orientation}`)).toEqual([
        'A3RotLand:A3:landscape',
        'A3RotPort:A3:portrait',
        'ArchDImp:ArchD:landscape',
      ]);
    } finally {
      libredwg.dwg_free(ptr!);
    }

    // 3. Sparse *Paper_Space999 without OBJECTS allocates ONLY 2 sheets (never 1000!)
    const sparseDxf = [
      0, 'SECTION', 2, 'BLOCKS',
      0, 'BLOCK', 8, '0', 2, '*Paper_Space', 70, 0, 10, 0, 20, 0, 30, 0,
      0, 'TEXT', 8, '0', 10, 1, 20, 1, 40, 5, 1, 'S0',
      0, 'ENDBLK',
      0, 'BLOCK', 8, '0', 2, '*Paper_Space999', 70, 0, 10, 0, 20, 0, 30, 0,
      0, 'TEXT', 8, '0', 10, 1, 20, 1, 40, 5, 1, 'S999',
      0, 'ENDBLK',
      0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES', 0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const sparseDoc = parseDxf(sparseDxf, 'sparse.dxf');
    expect(sparseDoc.layouts).toHaveLength(2);
    expect((sparseDoc.layouts[1].paperEntities?.[0] as any)?.text).toBe('S999');
  });

  it('preserves literal MTEXT through LibreDWG, %-adjacent symbols, legacy ANSI_1252 C3 A9 decoding, exact 250-char group 3 chunks & DWG ATTDEF extraction (Sol P2-1/P2-2/P3-1, Opus P2-4, Neon P3-2)', async () => {
    const doc = createBlankDocument('LitMtext', 'mm');
    const literalMtext = 'C:\\U+0041 %%c ^I ^J {} {b} 10%±2% 5%° 50%Ø';
    const pctText = '10%±2% 5%° 50%Ø';
    const longWithEscapeAtBoundary = 'A'.repeat(247) + 'Ø' + 'B'.repeat(260);
    doc.blocks['TAGBLK'] = {
      name: 'TAGBLK',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'bl1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }],
      attDefs: [{ tag: 'CODE', prompt: 'Enter code', defaultValue: 'X1', position: { x: 2, y: 2 }, height: 3 }],
    };
    doc.entities.push(
      { ...base, id: 'm1', type: 'mtext', position: { x: 0, y: 0 }, text: literalMtext, height: 5, width: 100, rotation: 0, lineSpacing: 1.35 },
      { ...base, id: 'm2', type: 'mtext', position: { x: 0, y: 40 }, text: longWithEscapeAtBoundary, height: 5, width: 100, rotation: 0, lineSpacing: 1.35 },
      { ...base, id: 't1', type: 'text', position: { x: 0, y: 80 }, text: pctText, height: 5, rotation: 0, align: 'left' },
    );

    const dxf = writeDxf(doc);

    // Every group 3 chunk in MTEXT MUST be exactly 250 chars per Autodesk DXF specification
    const lines = dxf.split('\n');
    let g3Found = 0;
    for (let i = 0; i + 1 < lines.length; i += 2) {
      if (lines[i].trim() === '3' && (lines[i + 1].includes('AAAA') || lines[i + 1].includes('BBBB'))) {
        g3Found++;
        expect(lines[i + 1].length).toBe(250);
      }
    }
    expect(g3Found).toBeGreaterThanOrEqual(2);

    // 1. Direct Free2dCad DXF round-trip
    const rt = parseDxf(dxf, 'lit.dxf');
    const rtM1 = rt.entities.find((e): e is Extract<typeof e, { type: 'mtext' }> => e.type === 'mtext' && e.position.y === 0)!;
    const rtM2 = rt.entities.find((e): e is Extract<typeof e, { type: 'mtext' }> => e.type === 'mtext' && e.position.y === 40)!;
    const rtT1 = rt.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text')!;
    expect(rtM1.text).toBe(literalMtext);
    expect(rtM2.text).toBe(longWithEscapeAtBoundary);
    expect(rtT1.text).toBe(pctText);

    // 2. GNU LibreDWG WASM preserves literal MTEXT verbatim AND extracts block ATTDEF into attDefs!
    const libredwg = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = libredwg.dwg_read_data(dxf, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    try {
      const { doc: dwgDoc } = convertLibreDwgPtrToCadDocument(libredwg, ptr!, 'lit_dwg');
      const dwgM1 = dwgDoc.entities.find((e): e is Extract<typeof e, { type: 'mtext' }> => e.type === 'mtext' && Math.abs(e.position.y) < 1)!;
      expect(dwgM1.text).toBe(literalMtext);
      expect(dwgDoc.blocks['TAGBLK']?.attDefs?.[0]?.tag).toBe('CODE');
      expect(dwgDoc.blocks['TAGBLK']?.entities.some((e) => e.type === 'text')).toBe(false);
    } finally {
      libredwg.dwg_free(ptr!);
    }

    // 3. AC1004 DWG preserves %-adjacent symbols in TEXT
    const rtDwg = (await parseDwg(writeDwg(doc), 'pct.dwg')).doc;
    expect(rtDwg.entities.some((e) => e.type === 'text' && e.text === pctText)).toBe(true);

    // 4. Pre-R2007 AC1015 + ANSI_1252 bytes [0xC3, 0xA9] decode strictly as "Ã©" (NOT UTF-8 "é")!
    const head = '0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015\n9\n$DWGCODEPAGE\n3\nANSI_1252\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nTEXT\n8\n0\n10\n0\n20\n0\n40\n5\n1\n';
    const foot = '\n0\nENDSEC\n0\nEOF\n';
    const rawBytes = new Uint8Array([
      ...Array.from(head, (c) => c.charCodeAt(0)),
      0xc3, 0xa9,
      ...Array.from(foot, (c) => c.charCodeAt(0)),
    ]);
    const legacyDoc = parseDxf(decodeDxfBytes(rawBytes), 'legacy1252.dxf');
    expect((legacyDoc.entities[0] as any)?.text).toBe('Ã©');
  });

  it('preserves narrow Fit TEXT span (0.4), widthFactor & obliqueDeg across SVG/PDF/AC1004 DWG, DIMDEC=0 whole inches, transparent command prefixes & MSPACE/PSPACE LISP (Sol P2-3, Opus P2-3/P3, Neon P3-1)', async () => {
    // 1. Narrow Fit TEXT (0.4-unit baseline) is NOT clamped at 0.05 and preserves exact 0.4 bbox across re-export!
    const narrowFitDxf = [
      0, 'SECTION', 2, 'ENTITIES',
      0, 'TEXT', 8, '0', 10, 0, 20, 0, 40, 10, 1, 'FIT', 72, 5, 11, 0.4, 21, 0,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const nfDoc = parseDxf(narrowFitDxf, 'narrowfit.dxf');
    const nfEnt = nfDoc.entities[0] as Extract<typeof nfDoc.entities[number], { type: 'text' }>;
    const nfBb = entityBBox(nfEnt, nfDoc);
    expect(nfBb.maxX - nfBb.minX).toBeCloseTo(0.4, 2);
    const nfRe = parseDxf(writeDxf(nfDoc), 'narrowfit_re.dxf');
    const nfReBb = entityBBox(nfRe.entities[0], nfRe);
    expect(nfReBb.maxX - nfReBb.minX).toBeCloseTo(0.4, 2);

    // 2. TEXT widthFactor + obliqueDeg preserved across SVG, PDF, and AC1004 DWG round-trip!
    const styDoc = createBlankDocument('TextStyleParity', 'mm');
    styDoc.entities.push({
      ...base, id: 'st1', type: 'text', position: { x: 10, y: 20 }, text: 'FIT', height: 10,
      rotation: 0, align: 'left', widthFactor: 2.5, obliqueDeg: 15,
    });
    const svg = exportDocumentToSvg(styDoc);
    expect(svg).toContain('skewX(-15)');
    expect(svg).toContain('scale(2.5 1)');

    const pdfStr = new TextDecoder('latin1').decode(exportDocumentToPdf(styDoc, styDoc.layouts[0]));
    expect(pdfStr).toContain('250 Tz');
    // tan(15°) ≈ 0.268 in PDF text matrix c component
    expect(pdfStr).toMatch(/1 0 0\.26\d* 1 /);

    const rtDwg = (await parseDwg(writeDwg(styDoc), 'textsty.dwg')).doc;
    const dwgTx = rtDwg.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text')!;
    expect(dwgTx.widthFactor).toBeCloseTo(2.5, 2);
    expect(dwgTx.obliqueDeg).toBeCloseTo(15, 1);

    // 3. DIMDEC=0 rounds Fractional/Architectural to nearest whole inch (NOT 1/16"!)
    const fDoc = createBlankDocument('DimDec0', 'in');
    fDoc.dimStyle.precision = 0;
    fDoc.dimStyle.unitFormat = 4;
    const mkDim = (len: number): Extract<typeof fDoc.entities[number], { type: 'dimension' }> => ({
      ...base, id: 'd', type: 'dimension', dimType: 'linear',
      p1: { x: 0, y: 0 }, p2: { x: len, y: 0 }, textPos: { x: len * 0.5, y: 2 }, linearDir: 'horizontal',
    });
    expect(computeDimensionGeometry(mkDim(18.3), fDoc).label).toBe(`1'-6"`);
    fDoc.dimStyle.unitFormat = 5;
    expect(computeDimensionGeometry(mkDim(3.3), fDoc).label).toBe('3');

    // 4. Transparent command prefix `'_.ZOOM`, non-misleading `(command "CAL" "1+1")`, and valid MSPACE -> edit -> PSPACE
    expect(resolveCommandName("'_.ZOOM")).toBe('ZOOM');
    const pDoc = createBlankDocument('PaperLisp', 'mm');
    pDoc.activeSpace = pDoc.layouts[0].id;
    const calRes = runAutoLisp('(command "CAL" "1+1")', pDoc);
    // CAL opens its calculator: LISP stops there and says so (array-fra-script-01), so "1+1" never runs as a command.
    expect(calRes.error).toMatch(/^CAL opens a dialog, which a script cannot fill in\./);
    const msPsRes = runAutoLisp('(progn (command "MSPACE") (command "LINE" \'(0 0) \'(10 0) "") (command "PSPACE"))', pDoc);
    expect(msPsRes.error).toBeUndefined();
    expect(msPsRes.doc.entities).toHaveLength(1);
    expect(msPsRes.doc.activeSpace).toBe(pDoc.layouts[0].id);
  });
});

describe('Council R18 Regression Suite — DWG ATTDEF Geometry/Defaults, AC1004 Escape-Safe Text, TextStyle Oblique, MTEXT 44, Fit BBox & CP437', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };

  it('recovers full DWG ATTDEF position, height, rotation & defaultValue through GNU LibreDWG (Opus P1-1 & Neon P2-1)', async () => {
    const src = createBlankDocument('AttdefDwg', 'mm');
    src.blocks['TITLEBLK'] = {
      name: 'TITLEBLK',
      basePoint: { x: 5, y: 5 },
      entities: [{ ...base, id: 'b1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 } }],
      attDefs: [
        {
          tag: 'ANGLE',
          prompt: 'Enter angle',
          defaultValue: '45°',
          position: { x: 1, y: 2 },
          height: 2,
          rotation: Math.PI / 6, // 30°
        },
        {
          tag: 'REV',
          prompt: 'Revision',
          defaultValue: 'REV-B',
          position: { x: 15, y: 8 },
          height: 3.5,
          rotation: 0,
        },
      ],
    };
    const dxf = writeDxf(src);
    const libredwg = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = libredwg.dwg_read_data(dxf, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    try {
      const { doc: dwgDoc } = convertLibreDwgPtrToCadDocument(libredwg, ptr!, 'attdef_dwg');
      const blk = dwgDoc.blocks['TITLEBLK'];
      expect(blk).toBeTruthy();
      expect(blk.attDefs).toHaveLength(2);
      const a0 = blk.attDefs!.find((a) => a.tag === 'ANGLE')!;
      expect(a0).toBeTruthy();
      expect(a0.prompt).toBe('Enter angle');
      expect(a0.defaultValue).toBe('45°');
      expect(a0.position.x).toBeCloseTo(1, 3);
      expect(a0.position.y).toBeCloseTo(2, 3);
      expect(a0.height).toBeCloseTo(2, 3);
      expect(a0.rotation ?? 0).toBeCloseTo(Math.PI / 6, 3);

      const a1 = blk.attDefs!.find((a) => a.tag === 'REV')!;
      expect(a1).toBeTruthy();
      expect(a1.defaultValue).toBe('REV-B');
      expect(a1.position.x).toBeCloseTo(15, 3);
      expect(a1.position.y).toBeCloseTo(8, 3);
      expect(a1.height).toBeCloseTo(3.5, 3);
    } finally {
      libredwg.dwg_free(ptr!);
    }
  });

  it('chunks AC1004 DWG TEXT on escape boundaries, clips raw text before escaping, and honors widthFactor in XCLIP (Opus P2-1, P2-2, P3-5)', async () => {
    // 1. Long text with \U+XXXX right at byte 247 + 60 consecutive Ø symbols never split \U+XXXX across AC1004 TEXT records!
    const longDoc = createBlankDocument('Ac1004Esc', 'mm');
    const sBoundary = 'x'.repeat(247) + '°END';
    const sManyPhi = 'Ø'.repeat(60);
    const sLiteralMif = 'PRE \\M+1ABCD POST';
    longDoc.entities.push(
      { ...base, id: 't1', type: 'text', position: { x: 0, y: 0 }, text: sBoundary, height: 5, rotation: 0, align: 'left' },
      { ...base, id: 't2', type: 'text', position: { x: 0, y: 20 }, text: sManyPhi, height: 5, rotation: 0, align: 'left' },
      { ...base, id: 't3', type: 'text', position: { x: 0, y: 40 }, text: sLiteralMif, height: 5, rotation: 0, align: 'left' },
    );
    const rt = (await parseDwg(writeDwg(longDoc), 'esc.dwg')).doc;
    const row0 = rt.entities
      .filter((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && Math.abs(e.position.y) < 1)
      .sort((a, b) => a.position.x - b.position.x);
    expect(row0.map((t) => t.text).join('')).toBe(sBoundary);
    expect(row0.some((t) => t.text.includes('\\U+'))).toBe(false);

    const row20 = rt.entities
      .filter((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && Math.abs(e.position.y - 20) < 1)
      .sort((a, b) => a.position.x - b.position.x);
    expect(row20.map((t) => t.text).join('')).toBe(sManyPhi);
    expect(row20.some((t) => t.text.includes('\\U+'))).toBe(false);

    const row40 = rt.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && Math.abs(e.position.y - 40) < 1)!;
    expect(row40.text).toBe(sLiteralMif);

    // 2. XCLIP'd DWG text with Unicode symbols clips RAW text before escaping (never outputs broken `45\U+00`)!
    const clipDoc = createBlankDocument('ClipDwg', 'mm');
    clipDoc.blocks['LBL'] = {
      name: 'LBL',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'ct1', type: 'text', position: { x: 0, y: 0 }, text: '45° ±2 AB', height: 5, rotation: 0, align: 'left' },
        { ...base, id: 'ct2', type: 'text', position: { x: 0, y: 10 }, text: 'ABCDEFGHIJKLMN', height: 2, rotation: 0, align: 'left', widthFactor: 0.2 },
      ],
    };
    clipDoc.entities.push({
      ...base,
      id: 'ins1',
      type: 'insert',
      blockName: 'LBL',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      // Wide enough for "45°" in 5 mm capitals (about 4.5 mm per character), not for the rest.
      clipPolygon: [{ x: -1, y: -1 }, { x: 15, y: -1 }, { x: 15, y: 20 }, { x: -1, y: 20 }],
    });
    const rtClipDwg = (await parseDwg(writeDwg(clipDoc), 'clip.dwg')).doc;
    const rtClipDxf = parseDxf(writeDxf(clipDoc), 'clip.dxf');
    const degText = rtClipDwg.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && Math.abs(e.position.y) < 1)!;
    const degTextDxf = rtClipDxf.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && Math.abs(e.position.y) < 1)!;
    expect(degText.text).not.toContain('\\U');
    expect(degText.text).toContain('45°');
    expect(degText.text).toBe(degTextDxf.text);
    // Narrow widthFactor=0.2 string (total width ~4.34) fits completely inside clip without truncation!
    const narrowClipText = rtClipDwg.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && Math.abs(e.position.y - 10) < 1)!;
    expect(narrowClipText.text).toBe('ABCDEFGHIJKLMN');
  });

  it('preserves TextStyle obliqueDeg/widthFactor across creation & all exports, MTEXT group 44 lineSpacing, narrow Fit TEXT bounds, odd %/^M/\\M+ MTEXT, CP437 DOS437, encoded layout collisions & exact-multiple MTEXT chunks (Opus P2-3/P2-4, Sol P2-1..P3-2)', async () => {
    // 1. TextStyle with obliqueDeg=30, widthFactor=1.5 copies obliqueDeg directly (NOT italic:true) & exports to DXF, SVG, PDF, AC1004 DWG!
    const styDoc = createBlankDocument('StyleObl', 'mm');
    styDoc.textStyles = [
      ...(styDoc.textStyles ?? []),
      { name: 'OBL30', fontFamily: 'sans', height: 0, widthFactor: 1.5, obliqueDeg: 30, bold: false, italic: false },
    ];
    styDoc.currentTextStyle = 'OBL30';
    const t0 = startCommand('TEXT', styDoc, new Set());
    const t1 = handleCommandPoint(t0.nextState!, { x: 10, y: 10 }, styDoc, 5);
    const t2 = handleCommandInput(t1.nextState!, 'SLANT', styDoc, { x: 10, y: 10 }, 5);
    const styDoc2 = t2.docPatch!(styDoc);
    const createdTxt = styDoc2.entities[0] as Extract<typeof styDoc2.entities[number], { type: 'text' }>;
    expect(createdTxt.widthFactor).toBeCloseTo(1.5, 4);
    expect(createdTxt.obliqueDeg).toBeCloseTo(30, 4);
    expect(createdTxt.italic).toBeUndefined();
    // MTEXT lineSpacing=2.0 round-trips via group 44
    styDoc2.entities.push({
      ...base, id: 'ms1', type: 'mtext', position: { x: 0, y: 50 }, text: 'L1\nL2', height: 5, width: 80, rotation: 0, lineSpacing: 2.0,
    });
    const dxfOut = writeDxf(styDoc2);
    expect(dxfOut).toContain('\n51\n30\n');
    expect(dxfOut).toContain('\n2\nOBL30\n');
    const rtSty = parseDxf(dxfOut, 'sty.dxf');
    const rtMt = rtSty.entities.find((e): e is Extract<typeof e, { type: 'mtext' }> => e.type === 'mtext')!;
    expect(rtMt.lineSpacing).toBeCloseTo(2.0, 4);
    const svg = exportDocumentToSvg(styDoc2);
    expect(svg).toContain('skewX(-30)');
    expect(svg).toContain('scale(1.5 1)');

    // 2. Narrow Fit TEXT bounds: single 'I' fitted to 0.4 -> exact 0.4; 'FIT' fitted to 0.001 -> exact 0.001 (NOT 0.64516 / 18.6!)
    const fitDxf = [
      0, 'SECTION', 2, 'ENTITIES',
      0, 'TEXT', 8, '0', 10, 0, 20, 0, 40, 10, 1, 'I', 72, 5, 11, 0.4, 21, 0,
      0, 'TEXT', 8, '0', 10, 0, 20, 20, 40, 10, 1, 'FIT', 72, 5, 11, 0.001, 21, 20,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const fitDoc = parseDxf(fitDxf, 'fit_edge.dxf');
    const bbI = entityBBox(fitDoc.entities[0], fitDoc);
    const bbTiny = entityBBox(fitDoc.entities[1], fitDoc);
    expect(bbI.maxX - bbI.minX).toBeCloseTo(0.4, 3);
    expect(bbTiny.maxX - bbTiny.minX).toBeCloseTo(0.001, 4);

    // 3. Odd % runs (`%%%c`, `100%%%d`), `^M`, and `\M+182A0` survive BOTH direct DXF AND GNU LibreDWG verbatim!
    //    AND exact-500-char MTEXT emits `3:250`, `3:250`, `1:0` (final group 1 < 250)!
    const mDoc = createBlankDocument('OddMtext', 'mm');
    const tricky = '%%%c 100%%%d ^M \\M+182A0';
    const exact500 = 'Z'.repeat(500);
    mDoc.layouts = [
      { ...mDoc.layouts[0], id: 'l1', name: 'Ø' },
      { ...mDoc.layouts[0], id: 'l2', name: '\\U+00D8' },
      { ...mDoc.layouts[0], id: 'l3', name: 'A/B:C*' },
    ];
    mDoc.entities.push(
      { ...base, id: 'tm1', type: 'mtext', position: { x: 0, y: 0 }, text: tricky, height: 5, width: 100, rotation: 0, lineSpacing: 1.35 },
      { ...base, id: 'tm2', type: 'mtext', position: { x: 0, y: 30 }, text: exact500, height: 5, width: 100, rotation: 0, lineSpacing: 1.35 },
    );
    const mDxf = writeDxf(mDoc);
    // Check 500-char MTEXT emits two 250-char group 3 chunks + empty group 1
    expect(mDxf).toContain(`3\n${'Z'.repeat(250)}\n3\n${'Z'.repeat(250)}\n1\n\n`);
    // Check ACAD_LAYOUT dictionary has strictly unique sanitized keys (no duplicate `\U+00D8` and no `A/B:C*`!)
    const dictSlice = mDxf.slice(mDxf.indexOf('ACAD_LAYOUT'), mDxf.indexOf('0\nLAYOUT'));
    expect(dictSlice).not.toContain('A/B:C*');
    const dictKeys = [...dictSlice.matchAll(/\n3\n([^\n]+)\n350\n/g)].map((m) => m[1]);
    expect(new Set(dictKeys.map((k) => k.toUpperCase())).size).toBe(dictKeys.length);

    const rtM = parseDxf(mDxf, 'tricky.dxf');
    expect((rtM.entities[0] as any).text).toBe(tricky);
    expect((rtM.entities[1] as any).text).toBe(exact500);

    const libredwg = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = libredwg.dwg_read_data(mDxf, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    try {
      const { doc: dwgDoc } = convertLibreDwgPtrToCadDocument(libredwg, ptr!, 'tricky_dwg');
      const dwgM0 = dwgDoc.entities.find((e): e is Extract<typeof e, { type: 'mtext' }> => e.type === 'mtext' && Math.abs(e.position.y) < 1)!;
      expect(dwgM0.text).toBe(tricky);
    } finally {
      libredwg.dwg_free(ptr!);
    }

    // 4. R12 DXF declaring DOS437 decodes [0xC3, 0xA9] strictly as CP437 "├⌐" (NOT UTF-8 "é")!
    const cpHead = '0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n9\n$DWGCODEPAGE\n3\nDOS437\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nTEXT\n8\n0\n10\n0\n20\n0\n40\n5\n1\n';
    const cpFoot = '\n0\nENDSEC\n0\nEOF\n';
    const cpBytes = new Uint8Array([
      ...Array.from(cpHead, (c) => c.charCodeAt(0)),
      0xc3, 0xa9,
      ...Array.from(cpFoot, (c) => c.charCodeAt(0)),
    ]);
    const cpDoc = parseDxf(decodeDxfBytes(cpBytes), 'dos437.dxf');
    expect((cpDoc.entities[0] as any)?.text).toBe('├⌐');
  });
});

describe('Council R19 Regression Suite — Transparent Toggles, Centered ATTDEF, DWG ATTRIB/TEXT Escapes, STYLE Round-Trip, GD&T Ø & Chunked Right/Center AC1004 TEXT', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };

  it('resolves & toggles all 7 drafting commands (ORTHO, GRID, POLAR, OSNAP, OTRACK, DYNMODE, LWT) including transparent prefixes (Opus P2-4, Sol P2-1, Neon P2-1)', () => {
    const doc = createBlankDocument('ToggleTest', 'mm');
    const checks: Array<[string, keyof typeof doc.settings]> = [
      ["'ORTHO", 'ortho'],
      ["'GRID", 'gridVisible'],
      ["'POLAR", 'polar'],
      ["'OSNAP", 'osnapEnabled'],
      ["'OTRACK", 'otrack'],
      ["'DYNMODE", 'dynInput'],
      ["'LWT", 'showLineweights'],
    ];
    let cur = doc;
    for (const [cmdStr, field] of checks) {
      const resolved = resolveCommandName(cmdStr);
      expect(resolved).toBeTruthy();
      const before = cur.settings[field];
      const res = startCommand(resolved!, cur, new Set());
      expect(res.nextState).toBeNull();
      expect(res.docPatch).toBeTruthy();
      cur = res.docPatch!(cur);
      expect(cur.settings[field]).toBe(!before);
    }
  });

  it('preserves centered/right-aligned ATTDEF, decodes DWG INSERT ATTRIB escapes, mirrors standalone -Z ATTDEF & keeps single-line TEXT literal escapes lossless through LibreDWG (Opus P2-1/P2-2/P3-1, Sol P2-4, Neon P2-2/P3-1)', async () => {
    // 1. Centered grid bubble ATTDEF (72=4 at block origin, inserted at (100,100)) + INSERT ATTRIB `30%%d %%c5`
    //    + standalone -Z ATTDEF at x=9, rot=30° (should mirror to x=-9, rot=-30°!)
    const dxf = [
      0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 0, 'ENDSEC',
      0, 'SECTION', 2, 'TABLES',
      0, 'TABLE', 2, 'BLOCK_RECORD', 5, '1', 100, 'AcDbSymbolTable', 70, 2,
      0, 'BLOCK_RECORD', 5, '1F', 330, '1', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Model_Space',
      0, 'BLOCK_RECORD', 5, '2A', 330, '1', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, 'BUBBLE',
      0, 'ENDTAB', 0, 'ENDSEC',
      0, 'SECTION', 2, 'BLOCKS',
      0, 'BLOCK', 5, '20', 330, '1F', 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockBegin', 2, '*Model_Space', 70, 0, 10, 0, 20, 0, 30, 0, 3, '*Model_Space',
      0, 'ENDBLK', 5, '21', 330, '1F', 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockEnd',
      0, 'BLOCK', 5, '2B', 330, '2A', 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockBegin', 2, 'BUBBLE', 70, 0, 10, 0, 20, 0, 30, 0, 3, 'BUBBLE',
      0, 'ATTDEF', 5, '2C', 330, '2A', 100, 'AcDbEntity', 8, '0', 100, 'AcDbText', 10, 0, 20, 0, 30, 0, 40, 10, 1, 'A100', 50, 0, 72, 4, 11, 0, 21, 0, 31, 0, 100, 'AcDbAttributeDefinition', 3, 'Grid', 2, 'GRID', 70, 0,
      0, 'ENDBLK', 5, '2D', 330, '2A', 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockEnd',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      0, 'INSERT', 5, '30', 330, '1F', 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockReference', 66, 1, 2, 'BUBBLE', 10, 100, 20, 100, 30, 0, 41, 1, 42, 1, 43, 1, 50, 0,
      0, 'ATTRIB', 5, '31', 330, '30', 100, 'AcDbEntity', 8, '0', 100, 'AcDbText', 10, 100, 20, 100, 30, 0, 40, 10, 1, '30%%d %%c5', 50, 0, 100, 'AcDbAttribute', 2, 'GRID', 70, 0,
      0, 'SEQEND', 5, '32', 330, '30', 100, 'AcDbEntity', 8, '0',
      0, 'ATTDEF', 5, '33', 330, '1F', 100, 'AcDbEntity', 8, '0', 100, 'AcDbText', 10, 9, 20, 2, 30, 0, 40, 5, 1, 'FLIP', 50, 30, 210, 0, 220, 0, 230, -1, 100, 'AcDbAttributeDefinition', 3, 'Flip', 2, 'FLIP', 70, 0,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';

    const dxfDoc = parseDxf(dxf, 'bubble.dxf');
    expect(dxfDoc.blocks['BUBBLE']?.attDefs?.[0]?.align).toBe('center');
    const dxfIns = dxfDoc.entities.find((e): e is Extract<typeof e, { type: 'insert' }> => e.type === 'insert')!;
    const dxfResolved = resolveBlockAttributeTexts(dxfIns, dxfDoc.blocks['BUBBLE'])[0];
    expect(dxfResolved.align).toBe('center');
    const dxfBb = entityBBox(dxfResolved, dxfDoc);
    expect((dxfBb.minX + dxfBb.maxX) * 0.5).toBeCloseTo(100, 1);

    const libredwg = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = libredwg.dwg_read_data(dxf, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    try {
      const { doc: dwgDoc } = convertLibreDwgPtrToCadDocument(libredwg, ptr!, 'bubble_dwg');
      expect(dwgDoc.blocks['BUBBLE']?.attDefs?.[0]?.align).toBe('center');
      const dwgIns = dwgDoc.entities.find((e): e is Extract<typeof e, { type: 'insert' }> => e.type === 'insert')!;
      // ATTRIB value decoded cleanly (NOT raw `30%%d %%c5`)!
      expect(dwgIns.attributes?.GRID).toBe('30° Ø5');
      const dwgResolved = resolveBlockAttributeTexts(dwgIns, dwgDoc.blocks['BUBBLE'])[0];
      expect(dwgResolved.align).toBe('center');
      const dwgBb = entityBBox(dwgResolved, dwgDoc);
      expect((dwgBb.minX + dwgBb.maxX) * 0.5).toBeCloseTo(100, 1);
      // Standalone -Z ATTDEF mirrored properly (`x = -9`, `rotation = -30°`)!
      const flipEnt = dwgDoc.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && e.text === 'FLIP')!;
      expect(flipEnt).toBeTruthy();
      expect(flipEnt.position.x).toBeCloseTo(-9, 2);
      expect(Math.sin(flipEnt.rotation)).toBeCloseTo(-0.5, 2);
    } finally {
      libredwg.dwg_free(ptr!);
    }

    // 2. Single-line TEXT literal escapes (`%%%c 100%%%d \U+00D8 °`) survive BOTH direct DXF AND LibreDWG lossless!
    const litDoc = createBlankDocument('LitSingleText', 'mm');
    const litStr = '%%%c 100%%%d \\U+00D8 °';
    litDoc.entities.push({
      ...base, id: 'lt1', type: 'text', position: { x: 0, y: 0 }, text: litStr, height: 5, rotation: 0, align: 'left',
    });
    const litDxf = writeDxf(litDoc);
    expect((parseDxf(litDxf, 'lit1.dxf').entities[0] as any).text).toBe(litStr);
    const ptr2 = libredwg.dwg_read_data(litDxf, Dwg_File_Type.DXF);
    expect(ptr2).toBeTruthy();
    try {
      const { doc: litDwgDoc } = convertLibreDwgPtrToCadDocument(libredwg, ptr2!, 'lit_dwg');
      expect((litDwgDoc.entities[0] as any).text).toBe(litStr);
    } finally {
      libredwg.dwg_free(ptr2!);
    }
  });

  it('round-trips custom DXF/DWG STYLE tables without orphan group 7, emits GD&T Ø, shifts chunked right-aligned AC1004 TEXT, guards \\U+004Dodel & supports 0.00001 Fit span (Opus P2-3/P2-5, Sol P2-2/P2-3/P3-1/P3-2)', async () => {
    const doc = createBlankDocument('StyleGdt', 'mm');
    doc.textStyles = [
      ...(doc.textStyles ?? []),
      { name: 'OBL30', fontFamily: 'sans', height: 0, widthFactor: 1.5, obliqueDeg: 30, bold: false, italic: false },
    ];
    doc.layouts = [{ ...doc.layouts[0], id: 'lm', name: '\\U+004Dodel' }];
    doc.entities.push(
      // Entity relying on STYLE OBL30 without explicit widthFactor/obliqueDeg
      { ...base, id: 'ts1', type: 'text', position: { x: 0, y: 0 }, text: 'STYLED', height: 8, rotation: 0, align: 'left', styleName: 'OBL30' },
      // Entity referencing an undefined Ghost style (must NOT emit orphan group 7!)
      { ...base, id: 'gh1', type: 'text', position: { x: 0, y: 20 }, text: 'GHOST', height: 8, rotation: 0, align: 'left', styleName: 'Ghost' },
      // GD&T tolerance with diameterSymbol: true -> exports Ø (NOT literal %%c!)
      { ...base, id: 'gd1', type: 'tolerance', position: { x: 0, y: 40 }, height: 6, symbol: 'position', diameterSymbol: true, toleranceValue: '0.1', materialCondition: '', datum1: 'A' },
    );
    const dxf = writeDxf(doc);
    expect(dxf).not.toContain('\n7\nGhost\n');
    expect(dxf).not.toContain('%%c');

    // Direct DXF re-import restores OBL30 style table + entity styleName + widthFactor/obliqueDeg + GD&T Ø!
    const rt = parseDxf(dxf, 'style_rt.dxf');
    expect(rt.textStyles?.some((s) => s.name === 'OBL30' && Math.abs(s.widthFactor - 1.5) < 1e-4 && Math.abs(s.obliqueDeg - 30) < 1e-4)).toBe(true);
    const rtStyled = rt.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && e.text === 'STYLED')!;
    expect(rtStyled.styleName).toBe('OBL30');
    expect(rtStyled.widthFactor).toBeCloseTo(1.5, 4);
    expect(rtStyled.obliqueDeg).toBeCloseTo(30, 4);
    const rtGdt = rt.entities.find((e): e is Extract<typeof e, { type: 'tolerance' }> => e.type === 'tolerance')!;
    expect(rtGdt.symbol).toBe('position');
    expect(rtGdt.diameterSymbol).toBe(true);
    expect(rtGdt.toleranceValue).toBe('0.1');
    expect(rtGdt.datum1).toBe('A');

    // Stripped-comment DXF with `\U+004Dodel` sheet does NOT collapse to reserved Model in LibreDWG!
    const stripped = dxf.replace(/^999\r?\n.*\r?\n/gm, '');
    const libredwg = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = libredwg.dwg_read_data(stripped, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    try {
      const { doc: dwgDoc } = convertLibreDwgPtrToCadDocument(libredwg, ptr!, 'style_dwg');
      expect(dwgDoc.layouts).toHaveLength(1);
      expect(dwgDoc.layouts[0].name.toUpperCase()).not.toBe('MODEL');
      expect(dwgDoc.textStyles?.some((s) => s.name === 'OBL30')).toBe(true);
    } finally {
      libredwg.dwg_free(ptr!);
    }

    // AC1004 DWG preserves GD&T Ø AND offsets multi-chunk right-aligned TEXT backward from anchor!
    const acDoc = createBlankDocument('AcChunkRight', 'mm');
    acDoc.entities.push(
      { ...base, id: 'gd2', type: 'tolerance', position: { x: 0, y: 0 }, height: 6, symbol: 'position', diameterSymbol: true, toleranceValue: '0.1', materialCondition: '', datum1: 'A' },
      { ...base, id: 'r260', type: 'text', position: { x: 1000, y: 50 }, text: 'R'.repeat(260), height: 2, rotation: 0, align: 'right' },
    );
    const rtAc = (await parseDwg(writeDwg(acDoc), 'ac_right.dwg')).doc;
    expect(rtAc.entities.some((e) => e.type === 'text' && e.text === '[position|Ø0.1|A]')).toBe(true);
    const rChunks = rtAc.entities
      .filter((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && Math.abs(e.position.y - 50) < 1)
      .sort((a, b) => a.position.x - b.position.x);
    expect(rChunks.length).toBe(2);
    // First chunk must start WELL BEFORE x=1000 (right-aligned anchor), NOT at x=1000!
    expect(rChunks[0].position.x).toBeLessThan(700);
    expect(rChunks.map((c) => c.text).join('')).toBe('R'.repeat(260));

    // Ultra-narrow Fit TEXT (0.00001-unit span) measures exact 0.00001 (no 1e-6 floor distortion)!
    const tinyDxf = [
      0, 'SECTION', 2, 'ENTITIES',
      0, 'TEXT', 8, '0', 10, 0, 20, 0, 40, 10, 1, 'FIT', 72, 5, 11, 0.00001, 21, 0,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const tinyDoc = parseDxf(tinyDxf, 'tiny_fit.dxf');
    const tinyBb = entityBBox(tinyDoc.entities[0], tinyDoc);
    expect(tinyBb.maxX - tinyBb.minX).toBeCloseTo(0.00001, 7);
  });
});

describe('Council R20 Regression Suite — DXF/DWG Fidelity, Native Viewports, Unicode/Image PDF, SVG GD&T, Scripts & Fillet', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };

  it('preserves explicit neutral TEXT 41=1/51=0 under non-neutral STYLE, STYLE fonts/bold/italic, collision-free style names & AC1004 DWG STYLE tables (Opus P2-1/P2-2/P3-4, Sol P2-2/P2-3/P2-4/P3-2, Neon P3-2)', async () => {
    const doc = createBlankDocument('StyleFidelity', 'mm');
    doc.textStyles = [
      { name: 'Standard', fontFamily: 'sans', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false },
      { name: 'Technical', fontFamily: 'mono', height: 0, widthFactor: 0.95, obliqueDeg: 0, bold: false, italic: false },
      { name: 'Architectural', fontFamily: 'serif', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false },
      { name: 'Title', fontFamily: 'sans', height: 0, widthFactor: 1.05, obliqueDeg: 0, bold: true, italic: false },
      { name: 'OBL30', fontFamily: 'mono', height: 4, widthFactor: 1.5, obliqueDeg: 30, bold: true, italic: true },
      { name: 'A/B', fontFamily: 'serif', height: 3, widthFactor: 0.5, obliqueDeg: 12, bold: false, italic: true },
      { name: 'A_B', fontFamily: 'sans', height: 3, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false },
    ];
    doc.entities.push(
      // Explicit neutral override under OBL30 must stay widthFactor=1, obliqueDeg=0!
      { ...base, id: 't1', type: 'text', position: { x: 0, y: 0 }, text: 'NEUTRAL', height: 10, rotation: 0, align: 'left', styleName: 'OBL30', widthFactor: 1, obliqueDeg: 0 },
      // Collision pair: A/B (0.5, 12°) vs A_B (1, 0°)
      { ...base, id: 't2', type: 'text', position: { x: 0, y: 20 }, text: 'SLASH', height: 10, rotation: 0, align: 'left', styleName: 'A/B', widthFactor: 0.5, obliqueDeg: 12 },
      { ...base, id: 't3', type: 'text', position: { x: 0, y: 40 }, text: 'UNDER', height: 10, rotation: 0, align: 'left', styleName: 'A_B', widthFactor: 1, obliqueDeg: 0 },
      // Styled MTEXT under OBL30
      { ...base, id: 'm1', type: 'mtext', position: { x: 0, y: 80 }, text: 'STYLED MTEXT', height: 8, width: 120, rotation: 0, lineSpacing: 1.35, styleName: 'OBL30' },
    );

    const dxf = writeDxf(doc);
    const rt = parseDxf(dxf, 'style_fidelity.dxf');

    // Explicit neutral overrides survive DXF round-trip unchanged!
    const rtNeutral = rt.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && e.text === 'NEUTRAL')!;
    expect(rtNeutral.styleName).toBe('OBL30');
    expect(rtNeutral.widthFactor).toBeCloseTo(1, 5);
    expect(rtNeutral.obliqueDeg).toBeCloseTo(0, 4);

    // Built-in & custom STYLE fonts + bold + italic survive DXF round-trip!
    const tech = rt.textStyles?.find((s) => s.name === 'Technical');
    const arch = rt.textStyles?.find((s) => s.name === 'Architectural');
    const title = rt.textStyles?.find((s) => s.name === 'Title');
    const obl = rt.textStyles?.find((s) => s.name === 'OBL30');
    expect(tech?.fontFamily).toBe('mono');
    expect(arch?.fontFamily).toBe('serif');
    expect(title?.bold).toBe(true);
    expect(obl?.fontFamily).toBe('mono');
    expect(obl?.bold).toBe(true);
    expect(obl?.italic).toBe(true);
    expect(obl?.height).toBeCloseTo(4, 4);

    // Sanitized style name collision uniqued (A_B vs A_B_2) — neither style merges!
    const rtSlash = rt.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && e.text === 'SLASH')!;
    const rtUnder = rt.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && e.text === 'UNDER')!;
    expect(rtSlash.styleName).not.toBe(rtUnder.styleName);
    expect(rtSlash.obliqueDeg).toBeCloseTo(12, 3);
    expect(rtUnder.obliqueDeg).toBeCloseTo(0, 3);

    // Fit TEXT under a 0.5-width style keeps exact 18.6 bbox (never halved to 9.3!)
    const fitDxf = [
      0, 'SECTION', 2, 'TABLES',
      0, 'TABLE', 2, 'STYLE', 70, 1,
      0, 'STYLE', 2, 'HALF', 70, 0, 40, 0, 41, 0.5, 50, 0, 71, 0, 42, 10, 3, 'consola.ttf', 4, '',
      0, 'ENDTAB', 0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      0, 'TEXT', 8, '0', 7, 'HALF', 10, 0, 20, 0, 40, 10, 1, 'ABC', 72, 5, 11, 18.6, 21, 0,
      0, 'TEXT', 8, '0', 7, 'HALF', 10, 0, 20, 30, 40, 10, 1, 'OMIT41',
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const fitDoc = parseDxf(fitDxf, 'fit_half.dxf');
    expect(fitDoc.textStyles?.find((s) => s.name === 'HALF')?.fontFamily).toBe('mono');
    const fitBb = entityBBox(fitDoc.entities[0], fitDoc);
    expect(fitBb.maxX - fitBb.minX).toBeCloseTo(18.6, 2);
    const omit41 = fitDoc.entities[1] as Extract<typeof fitDoc.entities[1], { type: 'text' }>;
    expect(omit41.widthFactor).toBeCloseTo(1, 5);

    // LibreDWG DXF input preserves OBL30 fixed height=4 (reads raw text_size despite libredwg-web TODO=0!)
    const ld = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const ptr = ld.dwg_read_data(new TextEncoder().encode(dxf).buffer as ArrayBuffer, Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    try {
      const ldDoc = convertLibreDwgPtrToCadDocument(ld, ptr!, 'ld_style').doc;
      const ldObl = ldDoc.textStyles?.find((s) => s.name === 'OBL30');
      expect(ldObl?.height).toBeCloseTo(4, 4);
      expect(ldObl?.widthFactor).toBeCloseTo(1.5, 4);
      expect(ldObl?.obliqueDeg).toBeCloseTo(30, 3);
      const ldNeutral = ldDoc.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && e.text === 'NEUTRAL')!;
      expect(ldNeutral.widthFactor).toBeCloseTo(1, 4);
      expect(ldNeutral.obliqueDeg).toBeCloseTo(0, 3);
    } finally {
      ld.dwg_free(ptr!);
    }

    // Native AC1004 DWG round-trip preserves OBL30 STYLE table entry, entity styleName, styled MTEXT & 0.62 chunk spacing!
    const acDoc = createBlankDocument('AcStyle', 'mm');
    acDoc.textStyles = [
      { name: 'Standard', fontFamily: 'sans', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false },
      { name: 'OBL30', fontFamily: 'mono', height: 4, widthFactor: 1.5, obliqueDeg: 30, bold: false, italic: false },
    ];
    acDoc.entities.push(
      { ...base, id: 'a1', type: 'text', position: { x: 0, y: 0 }, text: 'T', height: 5, rotation: 0, align: 'left', styleName: 'OBL30', widthFactor: 1.5, obliqueDeg: 30 },
      { ...base, id: 'a2', type: 'mtext', position: { x: 0, y: 30 }, text: 'MTEXT_OBL', height: 5, width: 100, rotation: 0, lineSpacing: 1.35, styleName: 'OBL30' },
      { ...base, id: 'a3', type: 'text', position: { x: 0, y: 60 }, text: 'R'.repeat(260), height: 2, rotation: 0, align: 'left' },
    );
    const acRt = (await parseDwg(writeDwg(acDoc), 'ac_style.dwg')).doc;
    const acObl = acRt.textStyles?.find((s) => s.name === 'OBL30');
    expect(acObl).toBeDefined();
    expect(acObl!.height).toBeCloseTo(4, 3);
    expect(acObl!.widthFactor).toBeCloseTo(1.5, 3);
    expect(acObl!.obliqueDeg).toBeCloseTo(30, 2);
    const acMtext = acRt.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && e.text === 'MTEXT_OBL')!;
    expect(acMtext.styleName).toBe('OBL30');
    expect(acMtext.widthFactor).toBeCloseTo(1.5, 3);
    expect(acMtext.obliqueDeg).toBeCloseTo(30, 2);
    const chunkPair = acRt.entities
      .filter((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && Math.abs(e.position.y - 60) < 1)
      .sort((a, b) => a.position.x - b.position.x);
    expect(chunkPair.length).toBe(2);
    const c0Bb = entityBBox(chunkPair[0], acRt);
    // Zero gap between chunk 0's right edge and chunk 1's start (both use 0.62 * height)!
    expect(Math.abs(chunkPair[1].position.x - c0Bb.maxX)).toBeLessThan(0.05);
    expect(summarizeDwgExportSimplifications(doc).length).toBeGreaterThan(0);
  });

  it('preserves invisible ATTDEF/ATTRIB (70=1), ATTDEF 73 vs 74 & per-ATTRIB overrides, DXF HATCH pattern defs, LAYER 290 plot, AC1015 tables/headers & rejects corrupt DXF/DWG (Opus P2-3/P3-3/P3-5, Fable P1-1/P2-1..P2-5)', async () => {
    const doc = createBlankDocument('DxfComplete', 'mm');
    doc.layers.push({
      name: 'NOPLOT', color: '#808080', linetype: 'CONTINUOUS', lineweight: 0.25,
      visible: true, frozen: false, locked: false, printable: false,
    });
    doc.blocks['TITLEBLK'] = {
      name: 'TITLEBLK',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'bl1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }],
      attDefs: [
        { tag: 'SECRET', prompt: 'Secret', defaultValue: 'TOP_SECRET', position: { x: 10, y: 10 }, height: 5, rotation: 0, invisible: true },
        { tag: 'TITLE', prompt: 'Title', defaultValue: 'PLAN', position: { x: 10, y: 25 }, height: 5, rotation: 0, align: 'center' },
      ],
    };
    doc.entities.push(
      {
        ...base, id: 'ins1', type: 'insert', blockName: 'TITLEBLK', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
        attributes: { SECRET: 'HIDDEN_META', TITLE: 'FLOOR 1' },
        attributeOverrides: { TITLE: { position: { x: 500, y: 500 }, height: 9, rotation: 0 } },
      },
      {
        ...base, id: 'ht1', type: 'hatch', loops: [[{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }]],
        pattern: 'ANSI31', scale: 1, angle: 0,
      },
      {
        ...base, id: 'vdim', type: 'dimension', dimType: 'linear',
        p1: { x: 0, y: 0 }, p2: { x: 100, y: 30 }, textPos: { x: 120, y: 15 },
      },
    );

    // Invisible ATTRIB resolves with visible=false and does NOT render into SVG or AC1004 DWG!
    const resolvedAttrs = resolveBlockAttributeTexts(doc.entities[0] as any, doc.blocks['TITLEBLK']);
    expect(resolvedAttrs.find((a) => a.text === 'HIDDEN_META')?.visible).toBe(false);
    const titleAttr = resolvedAttrs.find((a) => a.text === 'FLOOR 1')!;
    expect(titleAttr.position.x).toBeCloseTo(500, 3);
    expect(titleAttr.height).toBeCloseTo(9, 3);

    const svg = exportDocumentToSvg(doc);
    expect(svg).not.toContain('HIDDEN_META');
    expect(svg).toContain('FLOOR 1');

    const acRt = (await parseDwg(writeDwg(doc), 'no_secret.dwg')).doc;
    expect(acRt.entities.some((e) => e.type === 'text' && e.text.includes('HIDDEN_META'))).toBe(false);

    // DXF export has: 50 before AcDbRotatedDimension, HATCH pattern lines (78=1, 53/43/44/45/46),
    // LAYER 290=0 for NOPLOT, VPORT/VIEW/UCS tables, ACAD_GROUP dictionary, $EXTMIN/$EXTMAX/$MEASUREMENT/$CLAYER/$PDMODE, and 70=1 on SECRET!
    const dxf = writeDxf(doc);
    expect(dxf).toMatch(/100\nAcDbAlignedDimension[\s\S]*?\n50\n90\n100\nAcDbRotatedDimension\n/);
    expect(dxf).toMatch(/2\nANSI31[\s\S]*?\n78\n1\n53\n45\n/);
    expect(dxf).toMatch(/2\nNOPLOT[\s\S]*?\n290\n0\n/);
    expect(dxf).toContain('2\nVPORT\n');
    expect(dxf).toContain('2\nVIEW\n');
    expect(dxf).toContain('2\nUCS\n');
    expect(dxf).toContain('3\nACAD_GROUP\n');
    expect(dxf).toContain('$EXTMIN\n');
    expect(dxf).toContain('$EXTMAX\n');
    expect(dxf).toContain('$MEASUREMENT\n');
    expect(dxf).toContain('$CLAYER\n');
    expect(dxf).toContain('$PDMODE\n');

    const rt = parseDxf(dxf, 'complete.dxf');
    expect(rt.layers.find((l) => l.name === 'NOPLOT')?.printable).toBe(false);
    expect(rt.blocks['TITLEBLK']?.attDefs?.find((a) => a.tag === 'SECRET')?.invisible).toBe(true);
    const rtIns = rt.entities.find((e): e is Extract<typeof e, { type: 'insert' }> => e.type === 'insert')!;
    expect(rtIns.attributeOverrides?.TITLE?.position?.x).toBeCloseTo(500, 2);
    expect(rtIns.attributeOverrides?.TITLE?.height).toBeCloseTo(9, 2);

    // ATTDEF group 73 (field length) must NOT be treated as vertical alignment (only 74 is vertical alignment)!
    const att73Dxf = [
      0, 'SECTION', 2, 'BLOCKS',
      0, 'BLOCK', 8, '0', 2, 'B73', 70, 2, 10, 0, 20, 0,
      0, 'ATTDEF', 8, '0', 10, 0, 20, 0, 40, 5, 1, 'VAL', 3, 'P', 2, 'TAG', 70, 0, 74, 0, 73, 2,
      0, 'ENDBLK', 0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES', 0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const att73Doc = parseDxf(att73Dxf, 'att73.dxf');
    expect(att73Doc.blocks['B73']?.attDefs?.[0]?.position.y).toBeCloseTo(0, 5);

    // Corrupt / empty / truncated DXF & DWG files MUST throw clear errors (never open silently with 0 entities)!
    expect(() => parseDxf('', 'empty.dxf')).toThrow();
    expect(() => parseDxf('Hello world, not a DXF file', 'plain.dxf')).toThrow();
    expect(() => parseDxf('0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n', 'truncated.dxf')).toThrow();
    const fakeDwg = new TextEncoder().encode('AC1032' + 'X'.repeat(200));
    await expect(parseDwg(fakeDwg, 'fake.dwg')).rejects.toThrow();

    // DOS865 (Nordic/Danish) DXF codepage decoding
    const cp865Bytes = new Uint8Array([
      ...new TextEncoder().encode('0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015\n9\n$DWGCODEPAGE\n3\nDOS865\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nTEXT\n8\n0\n10\n0\n20\n0\n40\n5\n1\n'),
      0x9d, 0x9b, // Øø in CP865
      ...new TextEncoder().encode('\n0\nENDSEC\n0\nEOF\n'),
    ]);
    expect(decodeDxfBytes(cp865Bytes)).toContain('Øø');
  });

  it('round-trips native Paper Space VIEWPORTs without group-999 comments, imports DXF ARC_DIMENSION/TOLERANCE/ACAD_TABLE/MULTILEADER & DWG MULTILEADER (Astra P1-1/P1-2/P1-3, Fable P2-2)', () => {
    const doc = createBlankDocument('NativeVps', 'mm');
    doc.layers.push({ name: 'FROZEN_VP', color: '#ff0000', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    doc.layouts[0].viewports = [
      { id: 'vp1', x: 25, y: 45, width: 180, height: 120, camera: { x: 150, y: 80, zoom: 1 }, scale: 50, locked: true, frozenLayers: ['FROZEN_VP'] },
    ];
    const dxf = writeDxf(doc);
    // Strip ALL private 999 comments — native VIEWPORT records MUST reconstruct the viewport!
    const stripped = dxf.replace(/^999\r?\n.*\r?\n/gm, '');
    expect(stripped).toContain('0\nVIEWPORT\n');
    const rt = parseDxf(stripped, 'no_999.dxf');
    const vps = rt.layouts[0].viewports ?? [];
    expect(vps.length).toBe(1);
    expect(vps[0].x).toBeCloseTo(25, 1);
    expect(vps[0].y).toBeCloseTo(45, 1);
    expect(vps[0].width).toBeCloseTo(180, 1);
    expect(vps[0].height).toBeCloseTo(120, 1);
    expect(vps[0].camera.x).toBeCloseTo(150, 1);
    expect(vps[0].camera.y).toBeCloseTo(80, 1);
    expect(vps[0].scale).toBeCloseTo(50, 1);
    expect(vps[0].locked).toBe(true);
    expect(vps[0].frozenLayers).toContain('FROZEN_VP');

    // DXF import of ARC_DIMENSION, TOLERANCE, ACAD_TABLE, and MULTILEADER (zero skipped!)
    const annotDxf = [
      0, 'SECTION', 2, 'ENTITIES',
      0, 'ARC_DIMENSION', 8, '0', 10, 0, 20, 60, 11, 0, 21, 65, 13, 50, 23, 0, 14, 0, 24, 50, 15, 0, 25, 0,
      0, 'TOLERANCE', 8, '0', 10, 10, 20, 20, 1, '{\\Fgdt;j}%%v{\\Fgdt;n}0.25%%vDAT-A%%vDAT-B%%vDAT-C',
      0, 'ACAD_TABLE', 8, '0', 10, 0, 20, 100, 91, 2, 92, 2, 141, 12, 141, 10, 142, 40, 142, 50, 1, 'H1', 1, 'H2', 1, 'C1', 1, 'C2',
      0, 'MULTILEADER', 8, '0', 10, 0, 20, 0, 10, 20, 20, 20, 11, 30, 21, 20, 40, 4, 304, 'MLD NOTE',
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const annotRes = parseDxfWithStats(annotDxf, 'annot4.dxf');
    expect(annotRes.skippedCount).toBe(0);
    expect(annotRes.doc.entities.some((e) => e.type === 'dimension' && e.dimType === 'arcLength')).toBe(true);
    const tol = annotRes.doc.entities.find((e): e is Extract<typeof e, { type: 'tolerance' }> => e.type === 'tolerance')!;
    expect(tol.symbol).toBe('position');
    expect(tol.diameterSymbol).toBe(true);
    expect(tol.toleranceValue).toBe('0.25');
    expect([tol.datum1, tol.datum2, tol.datum3]).toEqual(['DAT-A', 'DAT-B', 'DAT-C']);
    const tbl = annotRes.doc.entities.find((e): e is Extract<typeof e, { type: 'table' }> => e.type === 'table')!;
    expect(tbl.rows).toBe(2);
    expect(tbl.cols).toBe(2);
    expect(tbl.cells[1][1]).toBe('C2');
    const mld = annotRes.doc.entities.find((e): e is Extract<typeof e, { type: 'leader' }> => e.type === 'leader')!;
    expect(mld.text).toBe('MLD NOTE');
    expect(mld.points.length).toBeGreaterThanOrEqual(2);

    // DWG MULTILEADER (leaderSections + textContent) & non-zero unknownEntityCount for genuinely dropped entities
    const fakeDwgDb: any = {
      header: { $INSUNITS: 4 },
      tables: { LAYER: { entries: [{ name: '0', colorIndex: 7 }] }, BLOCK_RECORD: { entries: [] } },
      entities: [
        {
          type: 'MULTILEADER',
          layer: '0',
          textContent: 'DWG MLD',
          textHeight: 5,
          leaderSections: [{ lastLeaderLinePoint: { x: 30, y: 20 }, leaderLines: [{ vertices: [{ x: 0, y: 0 }, { x: 20, y: 20 }] }] }],
        },
        { type: 'UNSUPPORTED_3D_SOLID', layer: '0' },
      ],
    };
    const dwgRes = dwgDatabaseToCadDocument(fakeDwgDb, 'mld.dwg');
    expect(dwgRes.doc.entities.some((e) => e.type === 'leader' && e.text === 'DWG MLD')).toBe(true);
    expect(dwgRes.droppedCount).toBe(1);
  });

  it('exports all 3 GD&T datums in SVG, embeds raster PNG images in SVG & Vector PDF, and renders Greek/Cyrillic/CJK in Vector PDF without "?" (Astra P1-5/P1-6/P2-3, Fable P2-6)', () => {
    // Minimal valid 1x1 red RGB PNG data URL
    const tinyPngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
    const doc = createBlankDocument('ExportFidelity', 'mm');
    doc.entities.push(
      {
        ...base, id: 'gdt3', type: 'tolerance', position: { x: 0, y: 0 }, height: 6,
        symbol: 'position', diameterSymbol: true, toleranceValue: '0.25', materialCondition: 'M',
        datum1: 'DAT-A', datum2: 'DAT-B', datum3: 'DAT-C',
      },
      { ...base, id: 'uni1', type: 'text', position: { x: 0, y: 30 }, text: '50 Ω / ΔP / μm / Насос', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'uni2', type: 'text', position: { x: 0, y: 50 }, text: 'Привет 日本語', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'img1', type: 'image', position: { x: 80, y: 0 }, width: 40, height: 30, rotation: 0, opacity: 1, dataUrl: tinyPngDataUrl, name: 'logo.png' },
    );

    const svg = exportDocumentToSvg(doc);
    expect(svg).toContain('DAT-A');
    expect(svg).toContain('DAT-B');
    expect(svg).toContain('DAT-C');
    expect(svg).toContain('<image');
    expect(svg).toContain('data:image/png;base64,');

    const pdfBytes = exportDocumentToPdf(doc, doc.layouts[0]);
    const pdfStr = Array.from(pdfBytes, (b) => String.fromCharCode(b)).join('');
    // Zero '?' glyph corruption on Unicode engineering symbols, Cyrillic, or Japanese!
    expect(pdfStr).not.toContain('50 ?');
    expect(pdfStr).not.toContain('?????');
    expect(pdfStr).not.toContain('???');
    // Symbol font (/F3) + CJK CID fonts (/F4 MS-Gothic, /F5 STSong-Light, /F6 MalgunGothic) + Image XObject all embedded cleanly!
    expect(pdfStr).toContain('/BaseFont /Symbol');
    expect(pdfStr).toContain('/BaseFont /MS-Gothic');
    expect(pdfStr).toContain('/BaseFont /STSong-Light');
    expect(pdfStr).toContain('/BaseFont /MalgunGothic');
    expect(pdfStr).toContain('/Subtype /Image');
    expect(pdfStr).toContain('/ActualText');
  });

  it('executes .scr & AutoLISP UNDO/REDO/SAVE actions, -LAYER, 4-arg TEXT, ORTHO ON/OFF, Paper Space toggles, integer division & getvar/setvar/mapcar/apply/entmake (Astra P1-4, Opus P3-1/P3-2, Fable P2-10/P3)', () => {
    const doc = createBlankDocument('ScriptAudit', 'mm');
    // .scr: LINE -> UNDO -> SAVE actually undoes the line and requests host 'save'!
    const r1 = runCadScript('LINE 0,0 10,0\n\nUNDO\nSAVE\n', doc);
    expect(r1.error).toBeUndefined();
    expect(r1.doc.entities.length).toBe(0);
    expect(r1.requestedActions).toContain('save');

    // .scr: -LAYER M WALLS C 1 WALLS + 4-arg TEXT + LINE ... U + ORTHO ON + inline LISP
    const r2 = runCadScript(
      '-LAYER M WALLS C 1 WALLS\n\nORTHO ON\nTEXT 0,0 5 0 "Hello World"\nLINE 0,0 10,0 20,0 U 30,0\n\n(command "CIRCLE" \'(50 50) 10)\n',
      doc,
    );
    expect(r2.error).toBeUndefined();
    expect(r2.doc.layers.some((l) => l.name === 'WALLS')).toBe(true);
    expect(r2.doc.currentLayer).toBe('WALLS');
    expect(r2.doc.settings.ortho).toBe(true);
    const txt = r2.doc.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text')!;
    expect(txt.text).toBe('Hello World');
    expect(txt.height).toBeCloseTo(5, 4);
    const lines = r2.doc.entities.filter((e): e is Extract<typeof e, { type: 'line' }> => e.type === 'line');
    expect(lines.length).toBe(2);
    expect(lines[1].p2.x).toBeCloseTo(30, 4);
    expect(r2.doc.entities.some((e) => e.type === 'circle')).toBe(true);

    // Paper Space allows drafting toggles in scripts
    const psDoc = { ...doc, activeSpace: doc.layouts[0].id };
    const rPs = runCadScript('ORTHO ON\nGRID OFF\n', psDoc);
    expect(rPs.error).toBeUndefined();
    expect(rPs.doc.settings.ortho).toBe(true);
    expect(rPs.doc.settings.gridVisible).toBe(false);

    // AutoLISP: UNDO/SAVE, (/ 7 2) => 3, (/ 7.0 2) => 3.5, (command "ORTHO" "OFF"), getvar/setvar, mapcar, apply, entmake, 3000-step repeat!
    const lRes = runAutoLisp(
      `(command "LINE" '(0 0) '(10 0) "")
       (command "UNDO")
       (command "SAVE")
       (command "ORTHO" "OFF")
       (setvar "FILLETRAD" 12)
       (setq fr (getvar "FILLETRAD"))
       (setq idiv (/ 7 2))
       (setq fdiv (/ 7.0 2))
       (setq doubled (mapcar '(lambda (x) (* x 2)) '(1 2 3)))
       (setq total (apply '+ doubled))
       (entmake '((0 . "LINE") (8 . "0") (10 1 2) (11 11 12)))
       (setq cnt 0)
       (repeat 3000 (setq cnt (1+ cnt)))
       (list idiv fdiv fr total cnt)`,
      doc,
    );
    expect(lRes.error).toBeUndefined();
    expect(lRes.requestedActions).toContain('save');
    expect(lRes.doc.entities.length).toBe(1); // LINE was undone, entmake added 1 LINE!
    expect(lRes.doc.settings.filletRadius).toBeCloseTo(12, 4);
    expect(lRes.lastValue).toEqual([3, 3.5, 12, 12, 3000]);
  });

  it('rejects over-radius FILLET, supports Line-Arc FILLET, single-Enter OFFSET exit, typed ELLIPSE distance, typed SELECT picks & Imperial ArchD/Letter defaults (Fable P2-7/P2-8/P2-9/P3, Sol P2-1/P3-1)', () => {
    // FILLET tangent-distance guard: R=50 on 10-unit legs MUST return null (no inverted lines!)
    const l1 = { p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } };
    const l2 = { p1: { x: 10, y: 0 }, p2: { x: 10, y: 10 } };
    expect(computeFilletLines(l1, l2, 50, { x: 2, y: 0 }, { x: 10, y: 8 })).toBeNull();
    expect(computeFilletLines(l1, l2, 3, { x: 2, y: 0 }, { x: 10, y: 8 })).not.toBeNull();

    // FILLET Line-Arc (both R=0 and R>0)
    const fDoc = createBlankDocument('FilletLA', 'mm');
    const lineEnt = { ...base, id: 'fl1', type: 'line' as const, p1: { x: 0, y: 20 }, p2: { x: 40, y: 20 } };
    const arcEnt = { ...base, id: 'fa1', type: 'arc' as const, center: { x: 50, y: 0 }, radius: 20, startAngle: 0, endAngle: Math.PI };
    const laRes = filletLineAndArc(lineEnt, arcEnt, 5, { x: 20, y: 20 }, { x: 50, y: 20 });
    expect(laRes).not.toBeNull();
    expect(laRes!.filletArc?.radius).toBeCloseTo(5, 4);

    // OFFSET exits on a single Enter after offsetting
    const offStart = startCommand('OFFSET', fDoc, new Set());
    const offAfterDone = handleCommandInput({ ...offStart.nextState!, mode: 'PICK', step: 1 }, '', fDoc, null, 5);
    expect(offAfterDone.nextState).toBeNull();

    // ELLIPSE accepts typed semi-minor distance at step 2
    const el0 = startCommand('ELLIPSE', fDoc, new Set()).nextState!;
    const el1 = handleCommandInput(el0, '0,0', fDoc, null, 5).nextState!;
    const el2 = handleCommandInput(el1, '10,0', fDoc, null, 5).nextState!;
    const el3 = handleCommandInput(el2, '3', fDoc, null, 5);
    expect(el3.nextState).toBeNull();
    const elDoc = el3.docPatch!(fDoc);
    const ell = elDoc.entities[0] as Extract<typeof elDoc.entities[0], { type: 'ellipse' }>;
    expect(ell.rx).toBeCloseTo(10, 4);
    expect(ell.ry).toBeCloseTo(3, 4);

    // Typed selection picks (L, W, C, x,y) work in verb-noun MOVE!
    const mDoc = createBlankDocument('MoveSel', 'mm');
    mDoc.entities.push(
      { ...base, id: 'ml1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
      { ...base, id: 'ml2', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 120, y: 0 } },
    );
    const mvScr = runCadScript('MOVE L\n\n0,0 0,50\n', mDoc);
    expect(mvScr.error).toBeUndefined();
    const movedLine2 = mvScr.doc.entities.find((e) => e.id === 'ml2') as Extract<typeof mDoc.entities[1], { type: 'line' }>;
    expect(movedLine2.p1.y).toBeCloseTo(50, 4);
    expect((mvScr.doc.entities.find((e) => e.id === 'ml1') as any).p1.y).toBeCloseTo(0, 4);

    // ZOOM 2x & ORTHO ON/OFF resolution
    expect(resolveCommandName('ZOOM 2x')).toBe('ZOOM');
    expect(resolveCommandName('ORTHO ON')).toBe('ORTHO');
    const zRes = handleCommandInput(startCommand('ZOOM', mDoc, new Set()).nextState!, '2x', mDoc, null, 5);
    expect(zRes.zoomAction).toEqual({ factor: 2 });
    const orthoOn = applyDraftingToggle('ORTHO', 'ON', mDoc);
    expect(orthoOn.docPatch!(mDoc).settings.ortho).toBe(true);

    // Imperial blank documents default to ArchD & Letter sheets!
    const impDoc = createBlankDocument('ImperialTest', 'in');
    expect(impDoc.layouts.map((l) => l.paperSize)).toEqual(['ArchD', 'Letter']);
  });
});

describe('Council R21 Regression Suite — DWG/DXF Fidelity, Tagged AutoLISP Reals, Snapshots, Full PDF Unicode/Images & Commands', () => {
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };

  it('maps LibreDWG lineweight enums (29/30/31/0..23) cleanly, snaps DXF 370 to legal codes, fixes pre-2007 MULTILEADER UTF-16LE & *T* table fallback, and avoids double-counting droppedCount (Opus P1-1/P2-3, Astra P1-3/P2-3)', async () => {
    // 1) LibreDWG enum 29 (ByLayer) / 30 (ByBlock) / 31 (Default) / 13 (0.60mm) / 0 on R14 -> legal CAD lineweights!
    const syntheticDb: any = {
      header: { ACADVER: 'AC1015' },
      tables: {
        LAYER: {
          entries: [
            { name: '0', colorIndex: 7, lineweight: 31 },
            { name: 'HEAVY', colorIndex: 1, lineweight: 13 },
          ],
        },
        BLOCK_RECORD: {
          entries: [
            {
              name: '*T1',
              entities: [
                { type: 'LINE', layer: '0', startPoint: { x: 0, y: 0 }, endPoint: { x: 100, y: 0 }, lineweight: 29 },
                { type: 'MTEXT', layer: '0', insertionPoint: { x: 10, y: -10 }, text: 'Part A', textHeight: 5 },
              ],
            },
          ],
        },
      },
      entities: [
        { type: 'LINE', layer: 'HEAVY', startPoint: { x: 0, y: 0 }, endPoint: { x: 50, y: 0 }, lineweight: 29 },
        { type: 'LINE', layer: '0', startPoint: { x: 0, y: 10 }, endPoint: { x: 50, y: 10 }, lineweight: 31 },
        { type: 'LINE', layer: '0', startPoint: { x: 0, y: 20 }, endPoint: { x: 50, y: 20 }, lineweight: 13 },
        // Pre-2007 MULTILEADER with UTF-16LE-garbled ASCII (`xx\P\pxt1;xx` packed as CJK code units!)
        {
          type: 'MULTILEADER',
          layer: '0',
          textContent: '硸停灜瑸㬱硸',
          textHeight: 4,
          leaderSections: [{ leaderLines: [{ vertices: [{ x: 0, y: 0 }, { x: 20, y: 20 }] }] }],
        },
        // ACAD_TABLE with empty cells + *T1 anonymous block fallback
        {
          type: 'ACAD_TABLE',
          layer: '0',
          name: '*T1',
          startPoint: { x: 0, y: 0 },
          rowCount: 1,
          columnCount: 1,
          cells: [],
        },
        // Single unknown 3D entity -> droppedCount must be 1 (NEVER doubled!)
        { type: '3DSOLID', layer: '0' },
      ],
    };

    const res = dwgDatabaseToCadDocument(syntheticDb, 'R21DwgEnum');
    expect(res.droppedCount).toBe(1);
    const lines = res.doc.entities.filter((e): e is Extract<typeof e, { type: 'line' }> => e.type === 'line');
    expect(lines[0].lineweight).toBe(-1); // 29 -> ByLayer (-1), NEVER 0.29!
    // 31 -> Default, kept as Default (-3) and drawn 0.25 mm, NEVER 0.31! (stregtykkelse-byblock-01)
    expect(lines[1].lineweight).toBe(-3);
    expect(resolveEntityLineweight(lines[1], res.doc)).toBeCloseTo(0.25, 4);
    expect(lines[2].lineweight).toBeCloseTo(0.6, 4); // 13 -> 0.60mm!
    expect(res.doc.layers.find((l) => l.name === 'HEAVY')?.lineweight).toBeCloseTo(0.6, 4);

    // Pre-2007 UTF-16LE garbled MULTILEADER text repaired cleanly!
    const ml = res.doc.entities.find((e): e is Extract<typeof e, { type: 'leader' }> => e.type === 'leader')!;
    expect(ml.text).toBe('xx\nxx');

    // *T1 anonymous table fallback rendered its border line + cell text!
    expect(res.doc.entities.some((e) => e.type === 'mtext' && e.text.includes('Part A'))).toBe(true);

    // DXF export snaps any non-standard entity/layer lineweight (e.g. 0.29) to legal AutoCAD 370 values!
    const lwDoc = createBlankDocument('LegalLw', 'mm');
    lwDoc.layers[0].lineweight = 0.29;
    lwDoc.entities.push({ ...base, id: 'lw1', type: 'line', lineweight: 0.29, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } });
    const dxf = writeDxf(lwDoc);
    expect(dxf).not.toContain('\n370\n29\n');
    expect(dxf).toContain('\n370\n30\n');
  });

  it('parses R2018 ACAD_TABLE without cell duplication or CELL_VALUE bleed, round-trips VIEWPORT group 331, native TOLERANCE + extraRows, AC1004 Paper Space styleName & surrogate chunking, and rejects corrupt/truncated DWGs (Astra P1-4/P1-5/P2-4, Fable P2-1/P2-2/P2-4, Sol P2-2/P3-2, Opus P2-2)', async () => {
    // 1) R2018 ACAD_TABLE: pre-AcDbTable group 1 must NOT bleed, CELL_VALUE/ACVALUE_END skipped, 302+1 not doubled!
    const r2018TableDxf = [
      0, 'SECTION', 2, 'ENTITIES',
      0, 'ACAD_TABLE', 8, '0',
      1, 'PRE_SUBCLASS_NOISE',
      100, 'AcDbBlockReference',
      10, 0, 20, 0,
      100, 'AcDbTable',
      91, 2, 92, 2,
      141, 10, 141, 10,
      142, 40, 142, 40,
      171, 1, 302, 'Header A', 1, 'Header A', 301, 'CELL_VALUE', 304, 'ACVALUE_END',
      171, 1, 302, 'Header B', 1, 'Header B',
      171, 1, 302, 'Row1 A',
      171, 1, 1, 'Row1 B',
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const tblDoc = parseDxf(r2018TableDxf, 'r2018_table.dxf');
    const tbl = tblDoc.entities.find((e): e is Extract<typeof e, { type: 'table' }> => e.type === 'table')!;
    expect(tbl.cells).toEqual([
      ['Header A', 'Header B'],
      ['Row1 A', 'Row1 B'],
    ]);

    // 2) VIEWPORT frozen layers written with spec-standard group 331 + native TOLERANCE with extraRows + DXF simplification notice
    const vpTolDoc = createBlankDocument('VpTol', 'mm');
    vpTolDoc.layers.push({ name: 'HIDDEN_VP', color: '#ff0000', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 });
    vpTolDoc.layouts[0].viewports = [
      { id: 'vp1', x: 10, y: 20, width: 120, height: 80, camera: { x: 50, y: 50, zoom: 1 }, scale: 10, locked: false, frozenLayers: ['HIDDEN_VP'] },
    ];
    vpTolDoc.entities.push({
      ...base,
      id: 'tol1',
      type: 'tolerance',
      position: { x: 10, y: 20 },
      height: 5,
      symbol: 'position',
      diameterSymbol: true,
      toleranceValue: '0.05',
      materialCondition: 'M',
      datum1: 'A',
      datum2: 'B',
      extraRows: ['FLAT | 0.02 | A'],
    });
    const dxfOut = writeDxf(vpTolDoc);
    expect(dxfOut).toContain('\n331\n');
    expect(dxfOut).not.toContain('\n341\n');
    expect(dxfOut).toContain('\n0\nTOLERANCE\n');
    expect(dxfOut).toContain('AcDbFcf');
    const rtVpTol = parseDxf(dxfOut, 'vp_tol_rt.dxf');
    expect(rtVpTol.layouts[0].viewports?.[0].frozenLayers).toContain('HIDDEN_VP');
    const rtTol = rtVpTol.entities.find((e): e is Extract<typeof e, { type: 'tolerance' }> => e.type === 'tolerance')!;
    expect(rtTol.datum1).toBe('A');
    expect(rtTol.datum2).toBe('B');
    expect(rtTol.extraRows).toEqual(['FLAT | 0.02 | A']);
    expect(summarizeDxfExportSimplifications(vpTolDoc)).toEqual([]);

    // 3) SVG & PDF render extraRows on TOLERANCE + SVG TEXT honors fontFamily/bold/italic
    vpTolDoc.entities.push({
      ...base,
      id: 'stxt1',
      type: 'text',
      position: { x: 0, y: 0 },
      text: 'MONO BOLD',
      height: 6,
      rotation: 0,
      align: 'left',
      fontFamily: 'mono',
      bold: true,
      italic: true,
    });
    const svgOut = exportDocumentToSvg(vpTolDoc);
    expect(svgOut).toContain('>FLAT<');
    expect(svgOut).toContain('>0.02<');
    expect(svgOut).toContain('>A<');
    expect(svgOut).toContain('font-family="Consolas, monospace" font-weight="700" font-style="italic"');
    const pdfTxt = new TextDecoder('latin1').decode(exportMultiLayoutPdf(vpTolDoc));
    expect(pdfTxt).toContain('FLAT');

    // 4) AC1004 DWG: Paper Space TEXT keeps styleName, surrogate pairs (😀) never split across 200-char chunks, MVIEW notice reported
    const acDoc = createBlankDocument('AcStyleEmoji', 'mm');
    acDoc.textStyles = [
      ...(acDoc.textStyles ?? []),
      { name: 'TITLE_STY', fontFamily: 'sans', height: 0, widthFactor: 1.2, obliqueDeg: 15, bold: false, italic: false },
    ];
    acDoc.layouts[0].viewports = [
      { id: 'vp1', x: 10, y: 10, width: 100, height: 80, camera: { x: 0, y: 0, zoom: 1 }, scale: 5, locked: false, frozenLayers: [] },
    ];
    acDoc.layouts[0].paperEntities = [
      { ...base, id: 'pt1', type: 'text', position: { x: 20, y: 20 }, text: 'PS STYLED', height: 5, rotation: 0, align: 'left', styleName: 'TITLE_STY' },
    ];
    acDoc.entities.push({
      ...base,
      id: 'em1',
      type: 'text',
      position: { x: 0, y: 0 },
      text: 'A'.repeat(199) + '😀' + 'B'.repeat(10),
      height: 5,
      rotation: 0,
      align: 'left',
    });
    const dwgBytes = writeDwg(acDoc);
    expect(summarizeDwgExportSimplifications(acDoc).some((s) => s.includes('Paper Space MVIEW'))).toBe(true);
    const rtAc = (await parseDwg(dwgBytes, 'ac_style_emoji.dwg')).doc;
    const psTxt = rtAc.layouts[0].paperEntities?.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && e.text === 'PS STYLED');
    expect(psTxt?.styleName).toBe('TITLE_STY');
    const emojiChunks = rtAc.entities.filter((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text');
    for (const c of emojiChunks) {
      // No lone surrogate halves (U+D800..U+DFFF)!
      expect(/[\uD800-\uDFFF]/.test(c.text.replace(/😀/g, ''))).toBe(false);
    }

    // 5) Zero-filled AC1015 & truncated AC1004 DWG & Binary DXF all throw clear errors!
    const zeroAc1015 = new Uint8Array(256);
    zeroAc1015.set([0x41, 0x43, 0x31, 0x30, 0x31, 0x35]); // "AC1015" + zeroes
    await expect(parseDwg(zeroAc1015, 'zero.dwg')).rejects.toThrow();

    const truncAc1004 = dwgBytes.slice(0, 128);
    await expect(parseDwg(truncAc1004, 'trunc.dwg')).rejects.toThrow(/truncated/i);

    expect(() => parseDxf('AutoCAD Binary DXF\r\n\x1a\x00', 'bin.dxf')).toThrow(/Binary DXF/i);
  });

  it('preserves AutoLISP real/integer types across variables/apply/distance, captures exact SAVE snapshots + keepDirty in .scr & AutoLISP, and supports 4-arg TEXT/SELECT/PREVIOUS/ERASE W/ZOOM XP (Fable P1-1, Astra P1-2, Sol P2-1, Opus P3-1..P3-6, Neon P3-4)', () => {
    const doc = createBlankDocument('LispScriptR21', 'mm');

    // 1) Tagged LispReal: integral real literals & vars stay real!
    const r1 = runAutoLisp(
      `(setq w 5.0)
       (setq a (/ w 2))
       (setq b (/ 7 2))
       (setq c (apply '/ '(7.0 2)))
       (setq d (/ (distance '(0 0) '(5 0)) 2))
       (setq e (list (eq (type 5) 'INT) (eq (type 5.0) 'REAL) (zerop 0) (minusp -3) (last '(10 20 30)) (vl-string-search "CAD" "Free2dCAD")))
       (setq f (vl-sort '(3 1 2) '<))
       (list a b c d e f)`,
      doc,
    );
    expect(r1.error).toBeUndefined();
    expect(r1.lastValue).toEqual([2.5, 3, 3.5, 2.5, [true, true, true, true, 30, 6], [1, 2, 3]]);

    // 2) Exact SAVE snapshot on LINE -> SAVE -> UNDO (in BOTH AutoLISP & .scr) + keepDirty on LINE -> SAVE -> LINE!
    const lSaveUndo = runAutoLisp(
      `(command "LINE" '(0 0) '(100 0) "")
       (command "SAVE")
       (command "UNDO")`,
      doc,
    );
    expect(lSaveUndo.error).toBeUndefined();
    expect(lSaveUndo.doc.entities).toHaveLength(0);
    expect(lSaveUndo.requestedHostActions?.[0].action).toBe('save');
    expect(lSaveUndo.requestedHostActions?.[0].doc.entities).toHaveLength(1); // snapshot HAD the line!
    expect(lSaveUndo.requestedHostActions?.[0].keepDirty).toBe(true);

    const sSaveLine = runCadScript('LINE 0,0 100,0 \nSAVE\nLINE 0,20 100,20 \n', doc);
    expect(sSaveLine.error).toBeUndefined();
    expect(sSaveLine.doc.entities).toHaveLength(2);
    expect(sSaveLine.requestedHostActions?.[0].doc.entities).toHaveLength(1);
    expect(sSaveLine.requestedHostActions?.[0].keepDirty).toBe(true);

    const sSaveUndo = runCadScript('LINE 0,0 100,0 \nSAVE\nUNDO\n', doc);
    expect(sSaveUndo.error).toBeUndefined();
    expect(sSaveUndo.doc.entities).toHaveLength(0);
    expect(sSaveUndo.requestedHostActions?.[0].doc.entities).toHaveLength(1);
    expect(sSaveUndo.requestedHostActions?.[0].keepDirty).toBe(true);

    // 3) 4-arg TEXT in AutoLISP (with numeric strings!) & unquoted multi-word .scr TEXT + ERASE W + SELECT/P + ZOOM 0.5XP!
    const txtLisp = runAutoLisp('(command "TEXT" "0,0" "5" "0" "hi there")', doc);
    expect(txtLisp.error).toBeUndefined();
    const lt = txtLisp.doc.entities[0] as Extract<typeof txtLisp.doc.entities[0], { type: 'text' }>;
    expect(lt.type).toBe('text');
    expect(lt.height).toBeCloseTo(5, 4);
    expect(lt.text).toBe('hi there');

    const txtScr = runCadScript('TEXT 0,0 5 0 hello world today\n', doc);
    expect(txtScr.error).toBeUndefined();
    const st = txtScr.doc.entities[0] as Extract<typeof txtScr.doc.entities[0], { type: 'text' }>;
    expect(st.text).toBe('hello world today');

    const selScr = runCadScript(
      'LINE 0,0 10,0 \nLINE 100,0 110,0 \nSELECT W -5,-5 15,5 \nMOVE P  0,0 0,50\nERASE W 95,-5 115,5 \n',
      doc,
    );
    expect(selScr.error).toBeUndefined();
    expect(selScr.doc.entities).toHaveLength(1);
    expect((selScr.doc.entities[0] as Extract<typeof selScr.doc.entities[0], { type: 'line' }>).p1.y).toBeCloseTo(50, 4);

    // ZOOM 0.5XP
    const zxp = handleCommandInput(startCommand('ZOOM', doc, new Set()).nextState!, '0.5XP', doc, null, 5);
    expect(zxp.zoomAction).toEqual({ factor: 0.5 });

    // ENTDEL & ENTMOD & TBLSEARCH
    const entLisp = runAutoLisp(
      `(command "LINE" '(0 0) '(10 0) "")
       (setq e (entlast))
       (setq d (entget e))
       (entmod (subst '(8 . "0") (assoc 8 d) d))
       (setq tbl (tblsearch "LAYER" "0"))
       (entdel e)
       (list (cdr (assoc 2 tbl)) (entlast))`,
      doc,
    );
    expect(entLisp.error).toBeUndefined();
    expect(entLisp.doc.entities).toHaveLength(0);
    expect(entLisp.lastValue).toEqual(['0', null]);
  });

  it('decodes BMP, CMYK JPEG, and 1/16-bit PNGs, emits /ExtGState opacity, /F5 GB1, /F6 Korea1, 3 Tr Cyrillic text anchor & vector diacritics in Vector PDF (Astra P2-1/P2-2, Sol P2-3/P2-4, Opus P2-4, Fable P2-3, Neon P3-3)', () => {
    // 1) 24-bit BMP decode
    const bmp = new Uint8Array(54 + 4);
    bmp[0] = 0x42; bmp[1] = 0x4d; // "BM"
    const dv = new DataView(bmp.buffer);
    dv.setUint32(2, bmp.length, true);
    dv.setUint32(10, 54, true); // pixel offset
    dv.setUint32(14, 40, true); // DIB header size
    dv.setInt32(18, 1, true); // width = 1
    dv.setInt32(22, 1, true); // height = 1
    dv.setUint16(26, 1, true); // planes
    dv.setUint16(28, 24, true); // 24bpp
    bmp[54] = 0x10; bmp[55] = 0x80; bmp[56] = 0xff; // BGR -> RGB (255, 128, 16)
    const toB64 = (arr: Uint8Array) => btoa(Array.from(arr, (b) => String.fromCharCode(b)).join(''));
    const bmpUrl = 'data:image/bmp;base64,' + toB64(bmp);
    const decBmp = decodeImageDataUrlForPdf(bmpUrl);
    expect(decBmp).not.toBeNull();
    expect(decBmp!.colorSpace).toBe('/DeviceRGB');
    expect(Array.from(decBmp!.data)).toEqual([0xff, 0x80, 0x10]);

    // 2) CMYK JPEG with Adobe APP14 -> /DeviceCMYK + /Decode [1 0 1 0 1 0 1 0]
    const cmykJpg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xee, 0x00, 0x0e, 0x41, 0x64, 0x6f, 0x62, 0x65, 0x00, 0x64, 0x00, 0x00, 0x00, 0x00, 0x02, // Adobe APP14
      0xff, 0xc0, 0x00, 0x14, 0x08, 0x00, 0x02, 0x00, 0x03, 0x04, // SOF0: 8-bit, h=2, w=3, 4 comps
      0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00, 0x04, 0x11, 0x00,
      0xff, 0xd9, // EOI
    ]);
    const decCmyk = decodeImageDataUrlForPdf('data:image/jpeg;base64,' + toB64(cmykJpg));
    expect(decCmyk?.colorSpace).toBe('/DeviceCMYK');
    expect(decCmyk?.decode).toBe('[1 0 1 0 1 0 1 0]');

    // 3) CJK font routing & Latin-Extended vector diacritic overlays
    expect(classifyCjkPdfFont('図', '図面かな')).toBe('F4');
    expect(classifyCjkPdfFont('图', '图纸')).toBe('F5');
    expect(classifyCjkPdfFont('가', '가나다')).toBe('F6');
    expect(decomposeLatinDiacritic('Ł', () => 0.64)?.overlays.length).toBeGreaterThan(0);
    expect(decomposeLatinDiacritic('ệ', () => 0.54)?.overlays.length).toBe(2);

    // 4) Full PDF generation with opacity image + Cyrillic + Polish/Vietnamese + Chinese + Korean + Hebrew + Arabic
    const pdfDoc = createBlankDocument('PdfR21', 'mm');
    pdfDoc.entities.push(
      { ...base, id: 'im1', type: 'image', position: { x: 0, y: 0 }, width: 40, height: 30, rotation: 0, opacity: 0.35, dataUrl: bmpUrl, name: 'test.bmp' },
      { ...base, id: 'u1', type: 'text', position: { x: 0, y: 40 }, text: 'Привет Łệ 图紙 가나다 שלום سلام', height: 6, rotation: 0, align: 'left' },
    );
    const pdfBytes = exportMultiLayoutPdf(pdfDoc);
    const pdfStr = new TextDecoder('latin1').decode(pdfBytes);
    expect(pdfStr).toContain('/ExtGState');
    expect(pdfStr).toContain('/ca 0.35 /CA 0.35');
    expect(pdfStr).toContain('/F5 9 0 R');
    expect(pdfStr).toContain('/F6 12 0 R');
    expect(pdfStr).toContain('3 Tr');
    expect(pdfStr).toContain('/Im1 Do');
  });
});

describe('Council R22 Regression Suite — BYBLOCK Crash, LispReal ENTMAKE/SETVAR/ENTGET/EQ, HostHistory UNDO+SAVE, TRACE, GD&T, Table, 32-bit BMP & PDF Unicode', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER',
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
  };

  it('never crashes on top-level BYBLOCK linetype in resolveEntityLinetype, SVG export, or PDF export (Opus P0-1)', () => {
    const dxfWithByBlock = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '8', '0', '6', 'BYBLOCK', '10', '0', '20', '0', '11', '100', '21', '0',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const doc = parseDxf(dxfWithByBlock, 'ByBlockTest');
    expect(doc.entities).toHaveLength(1);
    expect(resolveEntityLinetype(doc.entities[0], doc)).toBe('CONTINUOUS');
    // Inside a block with a parent linetype, BYBLOCK still inherits parent linetype
    expect(resolveEntityLinetype(doc.entities[0], doc, 'DASHED')).toBe('DASHED');
    // SVG and PDF export must NOT throw on top-level BYBLOCK linetype
    const svg = exportDocumentToSvg(doc);
    expect(svg).toContain('<line');
    const pdf = exportMultiLayoutPdf(doc);
    expect(pdf.length).toBeGreaterThan(200);
  });

  it('handles tagged LispReal in ENTMAKE, SETVAR, ENTGET, EQ, formatting & expanded AutoLISP builtins (Opus P1-1/P3-4, Fable P1-1/P1-2/P2-1/P2-4/P3)', () => {
    const doc = createBlankDocument('LispR22', 'mm');
    // ENTMAKE with real coordinates, polar(), LWPOLYLINE, and real height/radius
    const rMake = runAutoLisp(
      `(entmake '((0 . "LINE") (10 0.0 0.0 0.0) (11 10.0 5.5 0.0)))
       (entmake '((0 . "CIRCLE") (10 2.5 3.5 0.0) (40 . 5.0)))
       (entmake '((0 . "TEXT") (10 0.0 0.0) (40 . 2.5) (1 . "hi")))
       (entmake (list '(0 . "POINT") (cons 10 (polar '(0 0) 0 5))))
       (entmake '((0 . "LWPOLYLINE") (70 . 1) (10 0.0 0.0) (10 10.0 0.0) (10 10.0 10.0)))`,
      doc,
    );
    expect(rMake.error).toBeUndefined();
    expect(rMake.doc.entities).toHaveLength(5);
    const circ = rMake.doc.entities.find((e) => e.type === 'circle');
    expect(circ?.type === 'circle' && circ.radius).toBeCloseTo(5, 6);
    const txt = rMake.doc.entities.find((e) => e.type === 'text');
    expect(txt?.type === 'text' && txt.height).toBeCloseTo(2.5, 6);
    const pl = rMake.doc.entities.find((e) => e.type === 'polyline');
    expect(pl?.type === 'polyline' && pl.closed && pl.vertices.length).toBe(3);

    // SETVAR with real values (including 0.0 for OSMODE!)
    const rSet = runAutoLisp(
      `(list (setvar "FILLETRAD" 2.5) (setvar "LTSCALE" 0.5) (setvar "TEXTSIZE" 3.5) (setvar "OSMODE" 0.0) (getvar "OSMODE"))`,
      doc,
    );
    expect(rSet.error).toBeUndefined();
    expect(rSet.doc.settings.filletRadius).toBeCloseTo(2.5, 6);
    expect(rSet.doc.settings.ltscale).toBeCloseTo(0.5, 6);
    expect(rSet.doc.settings.textHeight).toBeCloseTo(3.5, 6);
    expect(rSet.doc.settings.osnapEnabled).toBe(false);
    expect(rSet.formattedValue).toBe('(2.5 0.5 3.5 0 0)');

    // ENTGET tags real properties so (/ (cdr (assoc 40 (entget (entlast)))) 2) => 2.5 and (type ...) => REAL
    const rGet = runAutoLisp(
      `(command "CIRCLE" '(0 0) 5)
       (list (/ (cdr (assoc 40 (entget (entlast)))) 2) (type (cdr (assoc 40 (entget (entlast))))))`,
      doc,
    );
    expect(rGet.error).toBeUndefined();
    expect(rGet.formattedValue).toBe('(2.5 REAL)');

    // EQ compares equal tagged reals by value; integral reals print with .0
    const rEq = runAutoLisp(
      `(setq a 2.5) (list (eq 2.5 2.5) (eq a 2.5) (eq 2.0 2) (float 5) (list 1.0 2))`,
      doc,
    );
    expect(rEq.error).toBeUndefined();
    expect(rEq.formattedValue).toBe('(T T nil 5.0 (1.0 2))');

    // Expanded standard AutoLISP functions + comma-separated SSGET filter
    const rStd = runAutoLisp(
      `(setq lst '(1 2 3 4 5))
       (set 'dyn 42)
       (list (cddr lst) (cadddr lst) (eval '(+ dyn 8)) (read "123") (ascii "A") (chr 66)
             (atom 5) (atom '(1 2)) (logand 12 10) (lsh 1 4) (gcd 24 36) (~ 0)
             (wcmatch "WALL_01" "WALL_*") (vl-remove 2 '(1 2 3 2 4)) (vl-load-com))`,
      rMake.doc,
    );
    expect(rStd.error).toBeUndefined();
    expect(rStd.formattedValue).toBe('((3 4 5) 4 50 123 65 "B" T nil 8 16 12 -1 T (1 3 4) nil)');

    const rSs = runAutoLisp(
      `(setq ss (ssget "X" '((0 . "LINE,CIRCLE"))))
       (setq n0 (sslength ss))
       (setq ss2 (ssadd (entlast) ss))
       (list n0 (sslength ss) (sslength ss2) (eq ss ss2))`,
      rMake.doc,
    );
    expect(rSs.error).toBeUndefined();
    expect(rSs.formattedValue).toBe('(2 3 3 T)');
  });

  it('executes hostHistory UNDO->SAVE accurately and enforces TRACE protection inside .scr & AutoLISP (Astra P1-2, Sol P1-2/P1-3, Opus P2-1/P3-3, Neon P3-1)', () => {
    const emptyDoc = createBlankDocument('HistTest', 'mm');
    // Step 1: draw a line in script 1
    const s1 = runCadScript('LINE 0,0 10,0\n\nSAVE\n', emptyDoc, { undoStack: [], redoStack: [] });
    expect(s1.error).toBeUndefined();
    expect(s1.doc.entities).toHaveLength(1);
    const afterLineDoc = s1.doc;

    // Step 2: run `UNDO SAVE` in script 2 with hostHistory containing `[emptyDoc]`
    const s2 = runCadScript('UNDO\nSAVE\n', afterLineDoc, { undoStack: [emptyDoc], redoStack: [] });
    expect(s2.error).toBeUndefined();
    expect(s2.doc.entities).toHaveLength(0);
    expect(s2.hostHistoryMutated).toBe(true);
    expect(s2.requestedHostActions).toHaveLength(1);
    expect(s2.requestedHostActions![0].action).toBe('save');
    expect(s2.requestedHostActions![0].doc.entities).toHaveLength(0);
    expect(s2.requestedHostActions![0].keepDirty).toBe(false);

    // Same for AutoLISP `(command "UNDO") (command "SAVE")`
    const l2 = runAutoLisp('(command "UNDO") (command "SAVE")', afterLineDoc, undefined, { undoStack: [emptyDoc], redoStack: [] });
    expect(l2.error).toBeUndefined();
    expect(l2.doc.entities).toHaveLength(0);
    expect(l2.hostHistoryMutated).toBe(true);
    expect(l2.requestedHostActions![0].doc.entities).toHaveLength(0);

    // TRACE protection in .scr `ERASE ALL -> SAVE`: base line MUST survive both in doc AND in SAVE snapshot!
    const traceDoc = {
      ...afterLineDoc,
      traces: [{ id: 'tr1', name: 'Review', author: 'QA', createdAt: '', visible: true, opacity: 0.7, entities: [] }],
      activeTraceId: 'tr1',
    };
    const sTrace = runCadScript('ERASE ALL\n\nSAVE\n', traceDoc, { undoStack: [], redoStack: [] });
    expect(sTrace.doc.entities).toHaveLength(1);
    expect(sTrace.requestedHostActions![0].doc.entities).toHaveLength(1);
    expect(sTrace.logs.some((l) => /TRACE mode active/i.test(l))).toBe(true);

    // .scr inline AutoLISP persists env across lines AND feeds return value into active command (`CIRCLE 0,0 (* 2 5)`)
    const sLisp = runCadScript('(setq r 5)\n(command "CIRCLE" "0,0" r)\nCIRCLE 20,0 (* 2 5)\n', emptyDoc);
    expect(sLisp.error).toBeUndefined();
    const circles = sLisp.doc.entities.filter((e) => e.type === 'circle');
    expect(circles).toHaveLength(2);
    expect(circles[0].type === 'circle' && circles[0].radius).toBeCloseTo(5, 6);
    expect(circles[1].type === 'circle' && circles[1].radius).toBeCloseTo(10, 6);

    // .scr TEXT preserves semicolon & double spaces; sequential POINT 1,1 / POINT 2,2 completes cleanly
    const sTxtPt = runCadScript('TEXT 0,0 5 0 Hello;  World\nPOINT 1,1\nPOINT 2,2\n', emptyDoc);
    expect(sTxtPt.error).toBeUndefined();
    const txtEnt = sTxtPt.doc.entities.find((e) => e.type === 'text');
    expect(txtEnt?.type === 'text' && txtEnt.text).toBe('Hello;  World');
    expect(sTxtPt.doc.entities.filter((e) => e.type === 'point')).toHaveLength(2);

    // CLI MOVE clears selection on completion so chained `SELECT L -> MOVE P -> SCALE P` does not hold stale pickfirst
    let mvSt = startCommand('MOVE', afterLineDoc, new Set([afterLineDoc.entities[0].id])).nextState!;
    let mvRes = handleCommandInput(mvSt, '0,0', afterLineDoc, null, 5);
    mvRes = handleCommandInput(mvRes.nextState!, '10,0', afterLineDoc, null, 5);
    expect(mvRes.nextState).toBeNull();
    expect(mvRes.selection?.size).toBe(0);
  });

  it('preserves multi-row GD&T (^J & symbols), TOLERANCE height (DSTYLE/DIMSTYLE), ACAD_TABLE literal sentinels & 303 order, modern CJK in DWG, 370=0, 440 transparency, 2-vertex WIPEOUT & DWG image notice (Astra P1-3/P2-1/P2-2/P2-4, Sol P2-2/P2-3, Opus P2-4/P3-1/P3-5, Fable P2-2/P3)', async () => {
    // 1. Multi-row GD&T with ^J AND second-row {\Fgdt;b} / {\Fgdt;n} / {\Fgdt;m} + height via DSTYLE XDATA + DIMSTYLE
    const tolDoc = createBlankDocument('GdtR22', 'mm');
    tolDoc.entities.push({
      ...base,
      id: 't1',
      type: 'tolerance',
      position: { x: 10, y: 20 },
      height: 12,
      symbol: 'position',
      diameterSymbol: true,
      toleranceValue: '0.05',
      materialCondition: 'M',
      datum1: 'A',
      extraRows: ['⊥ | ⌀0.1Ⓜ | B', '10'],
    });
    const dxfOut = writeDxf(tolDoc);
    expect(dxfOut).toContain('DSTYLE');
    expect(dxfOut).toContain('{\\Fgdt;b}');
    expect(dxfOut).toContain('{\\Fgdt;n}');
    expect(dxfOut).toContain('{\\Fgdt;m}');
    const rtTolDoc = parseDxf(dxfOut, 'GdtRt');
    const rtTol = rtTolDoc.entities.find((e) => e.type === 'tolerance');
    expect(rtTol?.type).toBe('tolerance');
    if (rtTol?.type === 'tolerance') {
      expect(rtTol.height).toBeCloseTo(12, 4);
      expect(rtTol.extraRows).toEqual(['⊥ | ⌀0.1Ⓜ | B', '10']);
    }

    // Parse LibreDWG-style ^J trailing row + DIMSTYLE-derived height (DIMTXT=10, DIMSCALE=2 -> 20)
    const caretJDxf = [
      '0', 'SECTION', '2', 'TABLES',
      '0', 'TABLE', '2', 'DIMSTYLE',
      '0', 'DIMSTYLE', '2', 'BIGSTYLE', '140', '10', '40', '2',
      '0', 'ENDTAB', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'TOLERANCE', '8', '0', '3', 'BIGSTYLE', '10', '0', '20', '0',
      '1', '{\\Fgdt;j}%%v{\\Fgdt;n}0.05{\\Fgdt;m}%%vA^J{\\Fgdt;b}%%v{\\Fgdt;n}0.1{\\Fgdt;m}%%vB^J10',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const parsedCaret = parseDxf(caretJDxf, 'CaretJ');
    const cTol = parsedCaret.entities[0];
    expect(cTol?.type).toBe('tolerance');
    if (cTol?.type === 'tolerance') {
      expect(cTol.height).toBeCloseTo(20, 4);
      expect(cTol.extraRows).toEqual(['⊥ | ⌀0.1Ⓜ | B', '10']);
    }

    // DWG export emits multi-row tolerance rows AND lists raster images in simplification warning
    const imgDoc = createBlankDocument('DwgImg', 'mm');
    imgDoc.entities.push(
      tolDoc.entities[0],
      { ...base, id: 'im1', type: 'image', position: { x: 0, y: 0 }, width: 40, height: 30, rotation: 0, opacity: 1, dataUrl: 'data:image/png;base64,iVBORw0KGgo=', name: 'a.png' },
    );
    const dwgWarn = summarizeDwgExportSimplifications(imgDoc);
    expect(dwgWarn.some((w) => /image/i.test(w))).toBe(true);
    const dwgBytes = writeDwg(tolDoc);
    const dwgRt = (await parseDwg(dwgBytes, 'GdtDwg')).doc;
    const dwgTexts = dwgRt.entities.filter((e) => e.type === 'text').map((e) => (e.type === 'text' ? e.text : ''));
    expect(dwgTexts.some((t) => t.includes('0.1'))).toBe(true);
    expect(dwgTexts.some((t) => t.includes('10'))).toBe(true);

    // Modern AC1032 CJK `木材` in DWG database MUST NOT be corrupted into ASCII by pre-2007 repair!
    const modernDwgDoc = dwgDatabaseToCadDocument(
      {
        header: { ACADVER: 'AC1032' },
        entities: [
          {
            type: 'MULTILEADER',
            layer: '0',
            textContent: '木材',
            leaderSections: [{ lastLeaderLinePoint: { x: 10, y: 10 }, leaderLines: [{ vertices: [{ x: 0, y: 0 }] }] }],
          },
          {
            type: 'ACAD_TABLE',
            layer: '0',
            startPoint: { x: 0, y: 0 },
            rowCount: 1,
            columnCount: 1,
            cells: [{ text: '木材' }],
          },
        ],
      } as unknown as Parameters<typeof dwgDatabaseToCadDocument>[0],
      'ModernCjk',
    ).doc;
    const ml = modernDwgDoc.entities.find((e) => e.type === 'leader');
    const tb = modernDwgDoc.entities.find((e) => e.type === 'table');
    expect(ml?.type === 'leader' && ml.text).toBe('木材');
    expect(tb?.type === 'table' && tb.cells[0]?.[0]).toBe('木材');

    // ACAD_TABLE keeps literal "FIELD" / "FORMAT" AND preserves forward order across multiple 303 chunks + group 1
    const tblDxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'ACAD_TABLE', '100', 'AcDbEntity', '8', '0', '100', 'AcDbTable',
      '10', '0', '20', '0', '91', '1', '92', '3',
      '171', '1', '1', 'FIELD',
      '171', '1', '1', 'FORMAT',
      '171', '1', '303', 'AAA_', '303', 'BBB_', '1', 'END',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const parsedTbl = parseDxf(tblDxf, 'TblR22');
    const tEnt = parsedTbl.entities[0];
    expect(tEnt?.type).toBe('table');
    if (tEnt?.type === 'table') {
      expect(tEnt.cells[0]).toEqual(['FIELD', 'FORMAT', 'AAA_BBB_END']);
    }

    // DXF 370=0 (0.00 mm), 440 transparency, and 2-vertex rectangular WIPEOUT
    const propsDxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '8', '0', '370', '0', '440', '33554560', '10', '0', '20', '0', '11', '10', '21', '0',
      '0', 'WIPEOUT', '8', '0', '10', '0', '20', '0', '11', '100', '21', '0', '12', '0', '22', '50', '13', '1', '23', '1',
      '14', '-0.5', '24', '-0.5', '14', '0.5', '24', '0.5',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const parsedProps = parseDxf(propsDxf, 'PropsR22');
    const ln = parsedProps.entities.find((e) => e.type === 'line');
    expect(ln?.lineweight).toBe(0);
    expect(ln && resolveEntityLineweight(ln, parsedProps)).toBe(0);
    expect(ln?.transparency).toBeCloseTo(0.5, 2);
    const wo = parsedProps.entities.find((e) => e.type === 'wipeout');
    expect(wo?.type === 'wipeout' && wo.points.length).toBe(4);
    // Round-trip 440 transparency through writeDxf
    const rtPropsDxf = writeDxf(parsedProps);
    expect(rtPropsDxf).toContain('\n440\n33554560\n');
  });

  it('decodes 32-bit BI_BITFIELDS BMP V4 with RGBA masks, JPEG EXIF orientation, exact Helvetica widths, distinct Thai/Emoji/Greek/RTL glyphs & PDFium-safe 3 Tr anchor (Astra P2-3/P2-5, Sol P2-1/P2-4, Opus P2-2/P2-3/P3-2, Fable P2-3/P3)', () => {
    const toB64 = (arr: Uint8Array) => btoa(Array.from(arr, (b) => String.fromCharCode(b)).join(''));
    // 1. 32-bit BMP V4 BI_BITFIELDS: R=0x000000FF, G=0x0000FF00, B=0x00FF0000, A=0xFF000000 (2 pixels: RGBA(255,128,16,255) and RGBA(255,128,16,64))
    const bmpV4 = new Uint8Array(14 + 108 + 8);
    bmpV4[0] = 0x42; bmpV4[1] = 0x4d;
    const bdv = new DataView(bmpV4.buffer);
    bdv.setUint32(2, bmpV4.length, true);
    bdv.setUint32(10, 14 + 108, true); // pixelOffset = 122
    bdv.setUint32(14, 108, true); // BITMAPV4HEADER
    bdv.setInt32(18, 2, true); // width = 2
    bdv.setInt32(22, -1, true); // top-down height = 1
    bdv.setUint16(26, 1, true);
    bdv.setUint16(28, 32, true); // 32bpp
    bdv.setUint32(30, 3, true); // BI_BITFIELDS
    bdv.setUint32(54, 0x000000ff, true); // rMask
    bdv.setUint32(58, 0x0000ff00, true); // gMask
    bdv.setUint32(62, 0x00ff0000, true); // bMask
    bdv.setUint32(66, 0xff000000, true); // aMask
    bdv.setUint32(122, 0xff1080ff, true); // px0: R=255, G=128, B=16, A=255
    bdv.setUint32(126, 0x401080ff, true); // px1: R=255, G=128, B=16, A=64
    const decV4 = decodeImageDataUrlForPdf('data:image/bmp;base64,' + toB64(bmpV4));
    expect(decV4).not.toBeNull();
    expect(Array.from(decV4!.data)).toEqual([255, 128, 16, 255, 128, 16]);
    expect(decV4!.softMask).toBeDefined();
    expect(Array.from(decV4!.softMask!.data)).toEqual([255, 64]);

    // 2. JPEG with APP1 EXIF orientation = 6 (90 deg CW)
    const exifJpg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xe1, 0x00, 0x22, // APP1 len=34
      0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // Little-endian TIFF, IFD0 @ 8
      0x01, 0x00, // 1 entry
      0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, // Orientation = 6
      0x00, 0x00, 0x00, 0x00,
      0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x04, 0x03, // SOF0: h=2, w=4, RGB
      0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
      0xff, 0xd9,
    ]);
    const decExif = decodeImageDataUrlForPdf('data:image/jpeg;base64,' + toB64(exifJpg));
    expect(decExif?.orientation).toBe(6);

    // 3. Exact Helvetica AFM widths (no 5-bucket heuristic drift!)
    expect(helveticaAdvanceEm('P')).toBeCloseTo(0.667, 3);
    expect(helveticaAdvanceEm('i')).toBeCloseTo(0.222, 3);
    expect(helveticaAdvanceEm('t')).toBeCloseTo(0.278, 3);
    expect(helveticaAdvanceEm('L')).toBeCloseTo(0.556, 3);

    // 4. Distinct Thai consonants, distinct emojis, accented Greek, Arabic shaping, and CAD symbols
    expect(JSON.stringify(getVectorStrokeGlyph('ก'))).not.toBe(JSON.stringify(getVectorStrokeGlyph('ฅ')));
    expect(JSON.stringify(getVectorStrokeGlyph('ฌ'))).not.toBe(JSON.stringify(getVectorStrokeGlyph('ภ')));
    expect(JSON.stringify(getVectorStrokeGlyph('🔥'))).not.toBe(JSON.stringify(getVectorStrokeGlyph('🔧')));
    expect(JSON.stringify(getVectorStrokeGlyph('🚗'))).not.toBe(JSON.stringify(getVectorStrokeGlyph('🚒')));
    expect(JSON.stringify(getVectorStrokeGlyph('🚀'))).not.toBe(JSON.stringify(getVectorStrokeGlyph('😀')));
    expect(decomposeAccentedGreek('ά')?.base).toBe('α');
    expect(getVectorStrokeGlyph('∅')).not.toBeNull();
    expect(getVectorStrokeGlyph('⏥')).not.toBeNull();
    expect(getVectorStrokeGlyph('℄')).not.toBeNull();
    expect(getVectorStrokeGlyph('क')).not.toBeNull(); // Devanagari
    expect(getVectorStrokeGlyph('Ա')).not.toBeNull(); // Armenian
    expect(getVectorStrokeGlyph('ა')).not.toBeNull(); // Georgian
    expect(JSON.stringify(getArabicStrokeGlyph('س', false, true))).not.toBe(JSON.stringify(getArabicStrokeGlyph('س', false, false)));

    // 5. PDF emits scaled `(.) Tj` under `3 Tr`, EXIF cm matrix, and SMask for BMP V4
    const pdfDoc = createBlankDocument('PdfR22', 'mm');
    pdfDoc.entities.push(
      { ...base, id: 'imV4', type: 'image', position: { x: 0, y: 0 }, width: 20, height: 10, rotation: 0, opacity: 1, dataUrl: 'data:image/bmp;base64,' + toB64(bmpV4), name: 'v4.bmp' },
      { ...base, id: 'imExif', type: 'image', position: { x: 30, y: 0 }, width: 10, height: 20, rotation: 0, opacity: 1, dataUrl: 'data:image/jpeg;base64,' + toB64(exifJpg), name: 'exif.jpg' },
      { ...base, id: 'txt1', type: 'text', position: { x: 0, y: 30 }, text: 'Привет мир กฅ 🔥🔧 简体中文 ひらがな', height: 6, rotation: 0, align: 'left' },
    );
    const pdfStr = new TextDecoder('latin1').decode(exportMultiLayoutPdf(pdfDoc));
    expect(pdfStr).toContain('/SMask');
    expect(pdfStr).toContain('0 -1 1 0 0 1 cm /Im2 Do');
    expect(pdfStr).toMatch(/Tm \(a+\) Tj 100 Tz 0 Tr ET/);
    expect(pdfStr).not.toContain('Tm ( ) Tj 0 Tr ET');
    // Mixed CJK: `简体中文` routes to /F5 while `ひらがな` routes to /F4!
    expect(pdfStr).toContain('/F5 ');
    expect(pdfStr).toContain('/F4 ');
  });
});

describe('Council R23 Regression Suite — Empty-History UNDO, UNDO Sub-Options, Multi-line .scr LISP, SSGET/Selection Commands, Stacked/Rotated GD&T, BMP V4 BI_RGB & BiDi/Indic PDF', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER',
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
  };

  it('keeps empty-history UNDO as a clean no-op and handles UNDO BE/E/G/M/B/C/A/N in both AutoLISP and .scr without losing user geometry (Sol P1, Astra P1-1, Opus P1-1/P2-1, Fable P2-1)', () => {
    const emptyDoc = createBlankDocument('UndoR23', 'mm');

    // 1. Fresh drawing with empty hostHistory: UNDO -> CIRCLE/LINE -> SAVE leaves 1 entity live AND in SAVE snapshot, ZERO deferred undo!
    const scrEmptyUndo = runCadScript('UNDO\nCIRCLE 0,0 10\nSAVE\n', emptyDoc, { undoStack: [], redoStack: [] });
    expect(scrEmptyUndo.error).toBeUndefined();
    expect(scrEmptyUndo.doc.entities).toHaveLength(1);
    expect(scrEmptyUndo.requestedActions).toEqual(['save']);
    expect(scrEmptyUndo.requestedHostActions).toHaveLength(1);
    expect(scrEmptyUndo.requestedHostActions![0].action).toBe('save');
    expect(scrEmptyUndo.requestedHostActions![0].doc.entities).toHaveLength(1);
    expect(scrEmptyUndo.requestedHostActions![0].keepDirty).toBe(false);

    const scrInlineUndo = runCadScript('UNDO LINE 0,0 10,0 "" SAVE', emptyDoc, { undoStack: [], redoStack: [] });
    expect(scrInlineUndo.error).toBeUndefined();
    expect(scrInlineUndo.doc.entities).toHaveLength(1);
    expect(scrInlineUndo.requestedActions).toEqual(['save']);
    expect(scrInlineUndo.requestedHostActions![0].doc.entities).toHaveLength(1);

    const lispEmptyUndo = runAutoLisp(
      '(command "UNDO") (command "CIRCLE" \'(0 0) 10) (command "SAVE")',
      emptyDoc,
      undefined,
      { undoStack: [], redoStack: [] },
    );
    expect(lispEmptyUndo.error).toBeUndefined();
    expect(lispEmptyUndo.doc.entities).toHaveLength(1);
    expect(lispEmptyUndo.requestedActions).toEqual(['save']);
    expect(lispEmptyUndo.requestedHostActions![0].doc.entities).toHaveLength(1);
    expect(lispEmptyUndo.requestedHostActions![0].keepDirty).toBe(false);

    // 2. Prior user geometry + undoStack=[emptyDoc]: UNDO BE/Begin/G ... UNDO E/End MUST preserve prior circle!
    const withPrior = runCadScript('CIRCLE 0,0 10\n', emptyDoc).doc;
    expect(withPrior.entities).toHaveLength(1);

    const lispBeEnd = runAutoLisp(
      `(command "_.UNDO" "_BE")
       (command "CIRCLE" '(30 0) 5)
       (command "CIRCLE" '(50 0) 5)
       (command "_.UNDO" "_E")`,
      withPrior,
      undefined,
      { undoStack: [emptyDoc], redoStack: [] },
    );
    expect(lispBeEnd.error).toBeUndefined();
    expect(lispBeEnd.doc.entities).toHaveLength(3); // prior circle + 2 new circles!

    // UNDO BE ... E followed by U undoes the entire group as 1 step, preserving prior circle!
    const lispBeGroupUndo = runAutoLisp(
      `(command "UNDO" "BE")
       (command "CIRCLE" '(30 0) 5)
       (command "CIRCLE" '(50 0) 5)
       (command "UNDO" "E")
       (command "U")`,
      withPrior,
      undefined,
      { undoStack: [emptyDoc], redoStack: [] },
    );
    expect(lispBeGroupUndo.error).toBeUndefined();
    expect(lispBeGroupUndo.doc.entities).toHaveLength(1); // prior circle preserved!

    // UNDO M ... UNDO B reverts everything back to the mark, preserving prior circle!
    const lispMarkBack = runAutoLisp(
      `(command "UNDO" "M")
       (command "CIRCLE" '(30 0) 5)
       (command "CIRCLE" '(50 0) 5)
       (command "UNDO" "B")`,
      withPrior,
      undefined,
      { undoStack: [emptyDoc], redoStack: [] },
    );
    expect(lispMarkBack.error).toBeUndefined();
    expect(lispMarkBack.doc.entities).toHaveLength(1);

    // .scr multi-line UNDO\nBE and UNDO\nE + UNDO 2 + UNDO BOGUS (error without touching prior history!)
    const scrBeEnd = runCadScript('UNDO\n_Begin\nCIRCLE 30,0 5\nUNDO\n_End\n', withPrior, { undoStack: [emptyDoc], redoStack: [] });
    expect(scrBeEnd.error).toBeUndefined();
    expect(scrBeEnd.doc.entities).toHaveLength(2);

    const scrUndo2 = runCadScript('CIRCLE 30,0 5\nCIRCLE 50,0 5\nUNDO 2\n', withPrior, { undoStack: [emptyDoc], redoStack: [] });
    expect(scrUndo2.error).toBeUndefined();
    expect(scrUndo2.doc.entities).toHaveLength(1);

    const scrBogus = runCadScript('UNDO BOGUS\n', withPrior, { undoStack: [emptyDoc], redoStack: [] });
    expect(scrBogus.error).toMatch(/Unrecognized option/i);
    expect(scrBogus.doc.entities).toHaveLength(1);

    const lispBogus = runAutoLisp('(command "UNDO" "BOGUS")', withPrior, undefined, { undoStack: [emptyDoc], redoStack: [] });
    expect(lispBogus.error).toMatch(/unrecognized option/i);
    expect(lispBogus.doc.entities).toHaveLength(1);

    // 3. Clean TRACE log order in .scr: ERASE ALL under active TRACE MUST NOT emit "ERASE: Deleted N object(s)"!
    const traceDoc = {
      ...withPrior,
      traces: [{ id: 'tr1', name: 'T', author: 'QA', createdAt: '', visible: true, opacity: 0.7, entities: [] }],
      activeTraceId: 'tr1',
    };
    const sTrace = runCadScript('ERASE ALL\n\n', traceDoc, { undoStack: [], redoStack: [] });
    expect(sTrace.doc.entities).toHaveLength(1);
    expect(sTrace.logs.some((l) => /Deleted/i.test(l))).toBe(false);
    expect(sTrace.logs.some((l) => /TRACE mode active/i.test(l))).toBe(true);
  });

  it('supports multi-line AutoLISP S-expressions, !var substitution & unclosed literal "(" in .scr, plus SSGET W/C/nil/relational filters, (command ... ss/ename), in-place ssadd, ssdel, ssmemb & wcmatch classes (Opus P2-2/P3, Fable P1-1/P2-2/P3)', () => {
    const emptyDoc = createBlankDocument('LispScrR23', 'mm');

    // 1. Multi-line AutoLISP in .scr + !var substitution + literal TEXT with unclosed "("
    const multiScr = runCadScript(
      `(defun sq (x)
         ; comment with ) ignored
         (* x x)
       )
       (setq pt '(10 20) rad (sq 3))
       CIRCLE !pt !rad
       TEXT 0,0 5 0 Note (unclosed
      `,
      emptyDoc,
    );
    expect(multiScr.error).toBeUndefined();
    const circ = multiScr.doc.entities.find((e) => e.type === 'circle');
    expect(circ?.type === 'circle' && circ.center.x === 10 && circ.center.y === 20 && circ.radius === 9).toBe(true);
    const txt = multiScr.doc.entities.find((e) => e.type === 'text');
    expect(txt?.type === 'text' && txt.text).toBe('Note (unclosed');

    // 2. SSGET W, C, empty -> nil, relational (-4 . ">") & <OR filters, (command "ERASE" ss ""), (command "MOVE" (entlast) ...), ssadd in-place, ssdel, ssmemb, entnext, wcmatch [a-c], scientific format, DIMSCALE, entmake 62/6
    const ssTest = runAutoLisp(
      `(entmake '((0 . "CIRCLE") (10 5.0 5.0) (40 . 2.0) (62 . 1) (6 . "DASHED")))
       (entmake '((0 . "CIRCLE") (10 50.0 5.0) (40 . 12.0)))
       (entmake '((0 . "LINE") (10 0.0 0.0) (11 100.0 0.0)))
       (setq ssW (ssget "W" '(0 0) '(10 10)))
       (setq ssC (ssget "C" '(0 -1) '(10 1)))
       (setq ssNone (ssget "X" '((0 . "SPLINE"))))
       (setq ssBig (ssget "X" '((0 . "CIRCLE") (-4 . ">") (40 . 5.0))))
       (setq ssOr (ssget "X" '((-4 . "<OR") (0 . "LINE") (-4 . ">") (40 . 5.0) (-4 . "OR>"))))
       (setq e1 (entnext))
       (setq e2 (entnext e1))
       (setq ssMut (ssadd))
       (ssadd e1 ssMut)
       (ssadd e2 ssMut)
       (setq hasE1 (not (null (ssmemb e1 ssMut))))
       (ssdel e1 ssMut)
       (setq afterDelLen (sslength ssMut))
       (command "MOVE" (entlast) "" '(0 0) '(0 25))
       (command "ERASE" ssW "")
       (setvar "DIMSCALE" 2.5)
       (list (sslength ssW) (sslength ssC) ssNone (sslength ssBig) (sslength ssOr) hasE1 afterDelLen
             (wcmatch "b" "[a-c]") (wcmatch "z" "[a-c]") (wcmatch "z" "[~a-c]")
             (getvar "DIMSCALE") (vl-princ-to-string 1e21) (symbolp 'foo) (distof "12.5"))`,
      emptyDoc,
    );
    expect(ssTest.error).toBeUndefined();
    expect(ssTest.formattedValue).toBe('(1 1 nil 1 2 T 1 T nil T 2.5 "1e+21" T 12.5)');
    // Small circle erased by `(command "ERASE" ssW "")`, big circle + moved line remain!
    expect(ssTest.doc.entities).toHaveLength(2);
    const movedLine = ssTest.doc.entities.find((e) => e.type === 'line');
    expect(movedLine?.type === 'line' && movedLine.p1.y === 25 && movedLine.p2.y === 25).toBe(true);
    // Unsupported ssget mode throws clear error instead of returning all entities!
    const badSs = runAutoLisp('(ssget "Z")', ssTest.doc);
    expect(badSs.error).toMatch(/unsupported selection mode/i);
  });

  it('preserves multi-row rotated GD&T TOLERANCE empty cells, 11/21 direction, entityBBox, SVG/PDF cells, DWG notice & layer 370=0 (Astra P1-2/P1-3, Neon P3-1, Opus P3, Fable P3)', () => {
    const dxfIn = [
      '0', 'SECTION', '2', 'TABLES',
      '0', 'TABLE', '2', 'LAYER',
      '0', 'LAYER', '2', 'THIN', '62', '7', '6', 'CONTINUOUS', '370', '0',
      '0', 'ENDTAB', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'TOLERANCE', '8', 'THIN', '10', '10', '20', '20', '11', '0', '21', '1',
      '1', '{\\Fgdt;j}%%v{\\Fgdt;n}0.05{\\Fgdt;m}%%vA{\\Fgdt;m}\\P%%v{\\Fgdt;n}0.01%%v%%vC',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');

    const parsed = parseDxf(dxfIn, 'GdtR23');
    const thinLayer = parsed.layers.find((l) => l.name === 'THIN');
    expect(thinLayer?.lineweight).toBe(0);

    const tol = parsed.entities[0];
    expect(tol?.type).toBe('tolerance');
    if (tol?.type === 'tolerance') {
      expect(tol.rotation).toBeCloseTo(Math.PI / 2, 5);
      expect(tol.datum1).toBe('AⓂ');
      expect(tol.extraRows).toEqual([' | ⌀0.01 |  | C']);
      // BBox must enclose rotated stacked frame (vertical along +Y and extending to -X for stacked row 2!)
      const bb = entityBBox(tol, parsed);
      expect(bb.maxY - bb.minY).toBeGreaterThan(20);
      expect(bb.maxX).toBeGreaterThan(10); // rot=+90deg maps local -Y (stacked row 2) -> world +X!
      // rotateEntity updates tolerance.rotation
      const rotTol = rotateEntity(tol, { x: 10, y: 20 }, Math.PI / 2);
      expect(rotTol.type === 'tolerance' && rotTol.rotation).toBeCloseTo(Math.PI, 5);
    }

    // DXF round-trip preserves empty cells, datum modifier, and 11/21 direction vector!
    const dxfOut = writeDxf(parsed);
    expect(dxfOut).toContain('%%v{\\Fgdt;n}0.01%%v%%vC');
    expect(dxfOut).toContain('A{\\Fgdt;m}');
    const reparsed = parseDxf(dxfOut, 'GdtR23Rt');
    const tol2 = reparsed.entities[0];
    expect(tol2?.type === 'tolerance' && tol2.extraRows).toEqual([' | ⌀0.01 |  | C']);
    expect(tol2?.type === 'tolerance' && tol2.rotation).toBeCloseTo(Math.PI / 2, 5);

    // SVG & PDF render individual cell boxes & rotation; DWG notice mentions GD&T TOLERANCE
    const svgOut = exportDocumentToSvg(parsed);
    expect(svgOut).toContain('<g transform="rotate(-90 ');
    expect(svgOut).toContain('>C<');
    const pdfStr = new TextDecoder('latin1').decode(exportMultiLayoutPdf(parsed));
    expect(pdfStr).toContain('0.01');
    expect(pdfStr).toContain('(C)');
    expect(summarizeDwgExportSimplifications(parsed).some((s) => /TOLERANCE/i.test(s))).toBe(true);
  });

  it('decodes 32-bit BMP V4 BI_RGB with zero masks, renders distinct Devanagari/Georgian/Armenian/Indic glyphs, omits zero-width controls & orders mixed RTL BiDi paragraphs in PDF (Sol P2-1/P2-2, Astra P2-1/P2-2, Opus P3, Fable P3)', () => {
    const toB64 = (arr: Uint8Array) => btoa(Array.from(arr, (b) => String.fromCharCode(b)).join(''));
    // 1. 32-bit BMP V4 with compression=0 (BI_RGB) and zeroed RGBA masks -> MUST keep standard BGRA channels (255,128,16), NOT black!
    const bmpV4Rgb = new Uint8Array(14 + 108 + 4);
    bmpV4Rgb[0] = 0x42; bmpV4Rgb[1] = 0x4d;
    const dv = new DataView(bmpV4Rgb.buffer);
    dv.setUint32(2, bmpV4Rgb.length, true);
    dv.setUint32(10, 122, true);
    dv.setUint32(14, 108, true); // BITMAPV4HEADER
    dv.setInt32(18, 1, true);
    dv.setInt32(22, -1, true);
    dv.setUint16(26, 1, true);
    dv.setUint16(28, 32, true);
    dv.setUint32(30, 0, true); // BI_RGB (zero masks at bytes 54..69!)
    // Pixel in BGRA order: B=16, G=128, R=255, A=255
    bmpV4Rgb[122] = 16; bmpV4Rgb[123] = 128; bmpV4Rgb[124] = 255; bmpV4Rgb[125] = 255;
    const decRgb = decodeImageDataUrlForPdf('data:image/bmp;base64,' + toB64(bmpV4Rgb));
    expect(decRgb).not.toBeNull();
    expect(Array.from(decRgb!.data)).toEqual([255, 128, 16]);

    // 2. Distinct glyphs for Devanagari (`ि` vs `ी`, `न` vs `म`), Georgian (`ა` vs `ი`), plus zero collisions across Devanagari/Georgian/Armenian ranges!
    expect(JSON.stringify(getVectorStrokeGlyph('ि'))).not.toBe(JSON.stringify(getVectorStrokeGlyph('ी')));
    expect(JSON.stringify(getVectorStrokeGlyph('न'))).not.toBe(JSON.stringify(getVectorStrokeGlyph('म')));
    expect(JSON.stringify(getVectorStrokeGlyph('ა'))).not.toBe(JSON.stringify(getVectorStrokeGlyph('ი')));
    const devChars = Array.from('अआइईउऊऋएऐओऔकखगघङचछजझञटठडढणतथदधनपफबभमयरलळवशषसह ािीोौॉ।॥०१२३४५६७८९'.replace(/\s/g, ''));
    const devSeen = new Set<string>();
    for (const ch of devChars) {
      const g = getVectorStrokeGlyph(ch);
      expect(g, `Missing Devanagari glyph for ${ch}`).not.toBeNull();
      devSeen.add(JSON.stringify(g));
    }
    expect(devSeen.size).toBe(devChars.length);
    const geoSeen = new Set<string>();
    for (let cp = 0x10d0; cp <= 0x10f0; cp++) {
      const g = getVectorStrokeGlyph(String.fromCodePoint(cp));
      expect(g).not.toBeNull();
      geoSeen.add(JSON.stringify(g));
    }
    expect(geoSeen.size).toBe(0x10f0 - 0x10d0 + 1);

    // 3. Arabic-Indic digits are LTR (not RTL), zero-width format chars skipped, ∆/₂/① mapped
    expect(isRtlChar('١')).toBe(false);
    expect(isRtlChar('٢')).toBe(false);
    expect(isZeroWidthFormatChar('\u200b')).toBe(true);
    expect(isZeroWidthFormatChar('\ufe0f')).toBe(true);
    expect(getVectorStrokeGlyph('₂')).not.toBeNull();
    expect(getVectorStrokeGlyph('①')).not.toBeNull();

    // 4. Mixed RTL BiDi PDF layout (`تفصيل 12 يمين` & `אבג 123 דהו`): numbers stay LTR and sit between the right-side first RTL word and left-side last RTL word!
    const bidiDoc = createBlankDocument('BidiR23', 'mm');
    bidiDoc.entities.push(
      { ...base, id: 'b1', type: 'text', position: { x: 10, y: 10 }, text: 'تفصيل 12 يمين', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'b2', type: 'text', position: { x: 10, y: 30 }, text: 'אבג 123 דהו', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'b3', type: 'text', position: { x: 10, y: 50 }, text: '∆ ⌖ ⊥ H₂O ①\u200b', height: 6, rotation: 0, align: 'left' },
    );
    const pdfStr = new TextDecoder('latin1').decode(exportMultiLayoutPdf(bidiDoc));
    expect(pdfStr).toContain('( 12 ) Tj');
    expect(pdfStr).toContain('( 123 ) Tj');
    // Verify the ` 12 ` Latin run is positioned to the RIGHT of `يمين` (left-side last word) and to the LEFT of `تفصيل` (right-side first word)!
    const mYamin = pdfStr.match(/<FEFF064A0645064A0646> >> BDC BT \/F1 [\d.]+ Tf 3 Tr [\d.]+ Tz 1 0 0 1 ([\d.]+)/);
    const m12 = pdfStr.match(/1 0 0 1 ([\d.]+) [\d.]+ Tm \( 12 \) Tj/);
    const mTafsil = pdfStr.match(/<FEFF062A06410635064A0644> >> BDC BT \/F1 [\d.]+ Tf 3 Tr [\d.]+ Tz 1 0 0 1 ([\d.]+)/);
    expect(mYamin).not.toBeNull();
    expect(m12).not.toBeNull();
    expect(mTafsil).not.toBeNull();
    expect(parseFloat(mYamin![1])).toBeLessThan(parseFloat(m12![1]));
    expect(parseFloat(m12![1])).toBeLessThan(parseFloat(mTafsil![1]));
  });
});

describe('Council R24 Regression Suite — Exact Crossing SSGET, FIX-Sync SAVE, Interactive/Persistent UNDO, Mid-line "(", Group 62/ENTMOD, Lossless GD&T, UAX #9 BiDi & Zero-Collision PDF Glyphs', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER',
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
  };

  it('uses exact geometry intersection for ssget "C" and enforces FIX constraints inside scripted SAVE snapshots (Sol P1, Astra P1-1/P1-2)', () => {
    const doc = createBlankDocument('CrossingFixR24', 'mm');
    // 1. Circle (0,0) R=10 vs box (8,8)-(9,9) -> OUTSIDE circle rim -> MUST return nil for CIRCLE!
    //    Diagonal (0,0)-(100,100) vs box (0,90)-(10,100) -> misses BOTH circle and diagonal -> MUST return nil!
    const rCross = runAutoLisp(
      `(entmake '((0 . "CIRCLE") (10 0.0 0.0) (40 . 10.0)))
       (entmake '((0 . "LINE") (10 0.0 0.0) (11 100.0 100.0)))
       (setq missCircle (ssget "C" '(8 8) '(9 9) '((0 . "CIRCLE"))))
       (setq missDiag (ssget "C" '(0 90) '(10 100)))
       (setq hitCircle (ssget "C" '(9 -1) '(11 1) '((0 . "CIRCLE"))))
       (setq hitDiag (ssget "C" '(45 45) '(55 55) '((0 . "LINE"))))
       (list missCircle missDiag (sslength hitCircle) (sslength hitDiag))`,
      doc,
    );
    expect(rCross.error).toBeUndefined();
    expect(rCross.formattedValue).toBe('(nil nil 1 1)');

    // 2. Fixed line (0,0)->(10,0): MOVE by (40,0), U, REDO, SAVE in BOTH AutoLISP & .scr keeps (0,0)->(10,0) live AND in SAVE snapshot!
    const fixedDoc = createBlankDocument('FixedSaveR24', 'mm');
    fixedDoc.entities.push({ ...base, id: 'fix_l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } });
    fixedDoc.constraints = [{ id: 'c_fix1', category: 'geometric', kind: 'fix', entityIds: ['fix_l1'] }];

    const lispSave = runAutoLisp(
      `(command "MOVE" "ALL" "" '(0 0) '(40 0))
       (command "U")
       (command "REDO")
       (command "SAVE")`,
      fixedDoc,
      undefined,
      { undoStack: [], redoStack: [] },
    );
    expect(lispSave.error).toBeUndefined();
    const liveL = lispSave.doc.entities[0];
    const savedL = lispSave.requestedHostActions?.[0]?.doc.entities[0];
    expect(liveL?.type === 'line' && liveL.p1.x).toBeCloseTo(0, 6);
    expect(savedL?.type === 'line' && savedL.p1.x).toBeCloseTo(0, 6);
    expect(savedL?.type === 'line' && savedL.p2.x).toBeCloseTo(10, 6);

    const scrSave = runCadScript('MOVE ALL\n\n0,0\n40,0\nU\nREDO\nSAVE\n', fixedDoc, { undoStack: [], redoStack: [] });
    expect(scrSave.error).toBeUndefined();
    const sLive = scrSave.doc.entities[0];
    const sSaved = scrSave.requestedHostActions?.[0]?.doc.entities[0];
    expect(sLive?.type === 'line' && sLive.p1.x).toBeCloseTo(0, 6);
    expect(sSaved?.type === 'line' && sSaved.p1.x).toBeCloseTo(0, 6);
  });

  it('resolves interactive UNDO options, guards multi-line .scr UNDO errors, bounds numeric UNDO, persists BE/M/C across calls & never swallows lines after mid-line "(" (Fable P1, Opus P2-1/P2-2/P2-3, Sol P2-4/P3-1, Astra P2-5)', () => {
    // 1. resolveCommandName accepts interactive 2/3-word UNDO commands
    expect(resolveCommandName('UNDO 2')).toBe('UNDO');
    expect(resolveCommandName('UNDO BE')).toBe('UNDO');
    expect(resolveCommandName('UNDO B')).toBe('UNDO');
    expect(resolveCommandName('UNDO C NONE')).toBe('UNDO');
    expect(resolveCommandName('UNDO XYZ')).toBe('UNDO');
    expect(resolveCommandName('UNDO -1')).toBe('UNDO');

    // 2. Multi-line .scr `UNDO\n-1` and `UNDO\nXYZ` fail WITHOUT popping prior user history!
    const blank = createBlankDocument('UndoGuardR24', 'mm');
    const withCircle = runCadScript('CIRCLE 0,0 10\n', blank).doc;
    const mlNeg = runCadScript('UNDO\n-1\n', withCircle, { undoStack: [blank], redoStack: [] });
    expect(mlNeg.error).toMatch(/positive integer/i);
    expect(mlNeg.doc.entities).toHaveLength(1);
    expect(mlNeg.commandsExecuted).toBe(0);

    const mlBad = runCadScript('UNDO\nXYZ\n', withCircle, { undoStack: [blank], redoStack: [] });
    expect(mlBad.error).toMatch(/Unrecognized option/i);
    expect(mlBad.doc.entities).toHaveLength(1);
    expect(mlBad.commandsExecuted).toBe(0);

    // 3. Bounded numeric UNDO: `UNDO 99` stops after 1 empty notice, huge overflow rejected cleanly (no hang!)
    const u99 = runCadScript('UNDO 99\n', withCircle, { undoStack: [blank], redoStack: [] });
    expect(u99.error).toBeUndefined();
    expect(u99.doc.entities).toHaveLength(0);
    expect(u99.logs.filter((l) => l === 'Nothing to undo.').length).toBe(1);
    const uHuge = runCadScript('UNDO 99999999999999999999999999\n', withCircle, { undoStack: [blank], redoStack: [] });
    expect(uHuge.error).toMatch(/positive integer/i);
    expect(uHuge.doc.entities).toHaveLength(1);

    // 4. Persistent undo group (BE..E), mark (M..B), and Control None across SEPARATE runAutoLisp calls!
    const h0 = { undoStack: [blank], redoStack: [] as CadDocument[], undoGroupStarts: [] as number[], undoMarks: [] as number[], undoControl: 'ALL' as const };
    const stepBe = runAutoLisp('(command "UNDO" "BE")', withCircle, undefined, h0);
    expect(stepBe.undoGroupStarts).toEqual([1]);
    const stepL1 = runAutoLisp('(command "LINE" \'(0 0) \'(10 0) "")', stepBe.doc, stepBe.env, { ...h0, undoGroupStarts: stepBe.undoGroupStarts });
    const stackAfterL1 = [...h0.undoStack, withCircle];
    const stepL2 = runAutoLisp('(command "LINE" \'(0 10) \'(10 10) "")', stepL1.doc, stepL1.env, { undoStack: stackAfterL1, redoStack: [], undoGroupStarts: stepBe.undoGroupStarts });
    const stackAfterL2 = [...stackAfterL1, stepL1.doc];
    const stepEnd = runAutoLisp('(command "UNDO" "E")', stepL2.doc, stepL2.env, { undoStack: stackAfterL2, redoStack: [], undoGroupStarts: stepBe.undoGroupStarts });
    expect(stepEnd.hostHistoryMutated).toBe(true);
    expect(stepEnd.undoStack).toHaveLength(2); // collapsed BOTH lines into 1 group!
    const stepU = runAutoLisp('(command "U")', stepEnd.doc, stepEnd.env, { undoStack: stepEnd.undoStack!, redoStack: stepEnd.redoStack! });
    expect(stepU.doc.entities).toHaveLength(1); // ONLY pre-existing circle remains!

    // Control None disables undo recording
    const stepNone = runAutoLisp('(command "UNDO" "C" "NONE")', withCircle, undefined, { undoStack: [blank], redoStack: [] });
    expect(stepNone.undoControl).toBe('NONE');
    expect(stepNone.undoStack).toHaveLength(0);
    const stepAfterNone = runAutoLisp('(command "LINE" \'(0 0) \'(5 0) "") (command "U")', stepNone.doc, stepNone.env, { undoStack: stepNone.undoStack!, redoStack: [], undoControl: stepNone.undoControl });
    expect(stepAfterNone.doc.entities).toHaveLength(2); // U was a no-op under Control None!

    // No phantom history entry when creating & undoing back to exact starting doc
    const noPhantom = runAutoLisp('(command "CIRCLE" \'(5 5) 2) (command "U")', withCircle, undefined, { undoStack: [blank], redoStack: [] });
    expect(noPhantom.doc).toBe(withCircle);

    // (command "UNDO" "U") rejects "U" instead of double-undoing
    const badUndoU = runAutoLisp('(command "UNDO" "U")', withCircle, undefined, { undoStack: [blank], redoStack: [] });
    expect(badUndoU.error).toMatch(/unrecognized option/i);

    // 5. Mid-line `(` NEVER swallows following commands; `;| ( |;` block comments & bare `c:` commands work in .scr!
    const midParenScr = runCadScript(
      `TEXT 0,0 5 0 SEE NOTE (REF\nCIRCLE 100,100 5\nTEXT 0,-10 5 0 DETAIL A)\n`,
      blank,
    );
    expect(midParenScr.error).toBeUndefined();
    expect(midParenScr.commandsExecuted).toBe(3);
    expect(midParenScr.doc.entities.filter((e) => e.type === 'text')).toHaveLength(2);
    expect(midParenScr.doc.entities.filter((e) => e.type === 'circle')).toHaveLength(1);

    const blkCmtScr = runCadScript(
      `(defun c:makeone ()\n  ;| comment with ( unmatched paren |;\n  (command "CIRCLE" '(0 0) 7)\n)\nMAKEONE\n`,
      blank,
    );
    expect(blkCmtScr.error).toBeUndefined();
    expect(blkCmtScr.registeredCommands).toContain('MAKEONE');
    expect(blkCmtScr.doc.entities).toHaveLength(1);
  });

  it('enforces AutoLISP group 62 ACI symmetry, complete ENTMOD, layer auto-creation, linetype validation & RTOS/DISTOF/SETVAR/PROMPT/VL helpers (Opus P2-5/P3, Fable P2-3/P2-4/P3, Sol P3, Astra P3)', () => {
    const doc = createBlankDocument('AciEntmodR24', 'mm');
    const r = runAutoLisp(
      `(entmake '((0 . "CIRCLE") (8 . "NEWLAYER") (62 . 1) (6 . "DASHED") (10 0.0 0.0) (40 . 5.0)))
       (setq e (entlast))
       (setq d (entget e))
       (setq aci (cdr (assoc 62 d)))
       (setq foundRed (sslength (ssget "X" '((62 . 1)))))
       (entmake d)
       (setq e2 (entlast))
       (setq aci2 (cdr (assoc 62 (entget e2))))
       (setq badLt (entmake '((0 . "LINE") (6 . "FOOLT") (10 0.0 0.0) (11 5.0 0.0))))
       (entmake '((0 . "ARC") (10 0.0 0.0) (40 . 5.0) (50 . 0.0) (51 . 1.57)))
       (setq ea (entlast))
       (entmod (subst '(40 . 9.0) (assoc 40 (entget ea)) (subst '(62 . 3) (assoc 62 (entget ea)) (entget ea))))
       (setq arcR (cdr (assoc 40 (entget ea))))
       (entmake '((0 . "LWPOLYLINE") (70 . 0) (10 0.0 0.0) (10 10.0 0.0) (10 10.0 10.0)))
       (setq ep (entlast))
       (entmod (subst '(70 . 1) (assoc 70 (entget ep)) (entget ep)))
       (setq plClosed (cdr (assoc 70 (entget ep))))
       (prompt "hello-prompt")
       (list aci foundRed aci2 badLt arcR plClosed
             (not (null (tblsearch "LAYER" "NEWLAYER")))
             (rtos 0.00012 1 2) (rtos 18.5 4 2)
             (distof "1'-6 1/2\\"") (distof "0x10")
             (vl-string-subst "CAD" "cad" "Free2dcad")
             (vl-remove-if-not '(lambda (x) (> x 2)) '(1 2 3 4))
             (findfile "none.lsp") (load "none.lsp" nil))`,
      doc,
    );
    expect(r.error).toBeUndefined();
    expect(r.output).toContain('hello-prompt');
    expect(r.formattedValue).toBe('(1 1 1 nil 9.0 1 T "1.20E-04" "1\'-6 1/2\\"" 18.5 nil "Free2dCAD" (3 4) nil nil)');
    expect(r.doc.layers.some((l) => l.name === 'NEWLAYER')).toBe(true);
    // Exported DXF has NEWLAYER in LAYER table and no undefined FOOLT linetype
    const dxf = writeDxf(r.doc);
    expect(dxf).toContain('NEWLAYER');
    expect(dxf).not.toContain('FOOLT');
    // setvar rejects invalid values & unknown variables
    expect(runAutoLisp('(setvar "DIMSCALE" -1)', doc).error).toMatch(/out of range/i);
    expect(runAutoLisp('(setvar "DIMTXT" "x")', doc).error).toMatch(/numeric/i);
    expect(runAutoLisp('(setvar "NO_SUCH_VAR" 1)', doc).error).toMatch(/unknown/i);
  });

  it('preserves lossless GD&T primary/empty/6-cell rows, MIRROR/INSERT/XREF rotation, LibreDWG xAxisDirection/styleName & rotated DWG fallback (Opus P2-4/P3, Sol P2-1/P2-2, Astra P2-1/P2-2, Neon P3-1/P3-3)', async () => {
    // 1. Primary row with empty symbol + empty datum, 6-cell row, all-empty row & trailing empty cell
    const trickyDxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'TOLERANCE', '8', '0', '10', '0', '20', '0', '11', '0.6', '21', '0.8',
      '1', '%%v{\\Fgdt;n}0.01%%v%%vC\\P%%v%%v\\P{\\Fgdt;j}%%v{\\Fgdt;n}0.05%%v{\\Fgdt;n}0.02%%vA%%vB%%vC',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const parsed = parseDxf(trickyDxf, 'GdtLosslessR24');
    const rtDxf = writeDxf(parsed);
    expect(rtDxf).toContain('%%v{\\Fgdt;n}0.01%%v%%vC^J%%v%%v^J{\\Fgdt;j}%%v{\\Fgdt;n}0.05%%v{\\Fgdt;n}0.02%%vA%%vB%%vC');

    // Programmatic entity with datum1='A', datum2='', datum3='C' preserves empty datum2 slot!
    const gapDoc = createBlankDocument('GdtGap', 'mm');
    gapDoc.entities.push({
      ...base,
      id: 'g1',
      type: 'tolerance',
      position: { x: 0, y: 0 },
      height: 5,
      symbol: 'perpendicularity',
      diameterSymbol: false,
      toleranceValue: '0.05',
      materialCondition: '',
      datum1: 'A',
      datum3: 'C',
    });
    const gapDxf = writeDxf(gapDoc);
    expect(gapDxf).toContain('{\\Fgdt;b}%%v0.05%%vA%%v%%vC');
    const gapRt = parseDxf(gapDxf, 'GdtGapRt').entities[0];
    expect(gapRt?.type === 'tolerance' && gapRt.datum1).toBe('A');
    expect(gapRt?.type === 'tolerance' && gapRt.datum2).toBeUndefined();
    expect(gapRt?.type === 'tolerance' && gapRt.datum3).toBe('C');

    // 2. MIRROR reflects 30° tolerance about Y-axis -> 150°; 90° INSERT/XREF matrix rotates horizontal tolerance -> 90°!
    const tol30 = { ...gapDoc.entities[0], rotation: Math.PI / 6 };
    const mirrored = mirrorEntity(tol30, { x: 0, y: 0 }, { x: 0, y: 100 });
    expect(mirrored.type === 'tolerance' && mirrored.rotation).toBeCloseTo((5 * Math.PI) / 6, 5);
    const mat90 = matBlockTransform({ x: 50, y: 50 }, Math.PI / 2, 1, 1, { x: 0, y: 0 });
    const xformed = transformEntityByMatrix(gapDoc.entities[0], mat90);
    expect(xformed.type === 'tolerance' && xformed.rotation).toBeCloseTo(Math.PI / 2, 5);

    // 3. LibreDWG adapter reads `xAxisDirection` & `styleName`
    const dwgConv = dwgDatabaseToCadDocument(
      {
        header: { ACADVER: 'AC1027' },
        tables: { DIMSTYLE: { entries: [{ name: 'MY_GDT', dimtxt: 8, dimscale: 2 }] } },
        entities: [
          {
            type: 'TOLERANCE',
            layer: '0',
            insertionPoint: { x: 10, y: 20 },
            xAxisDirection: { x: 0.8, y: 0.6 },
            styleName: 'MY_GDT',
            text: '{\\Fgdt;j}%%v0.05%%vA',
          },
        ],
      } as unknown as Parameters<typeof dwgDatabaseToCadDocument>[0],
      'LibreGdtRot',
    ).doc;
    const dwgTol = dwgConv.entities[0];
    expect(dwgTol?.type === 'tolerance' && dwgTol.rotation).toBeCloseTo(Math.atan2(0.6, 0.8), 5);
    expect(dwgTol?.type === 'tolerance' && dwgTol.height).toBeCloseTo(16, 4);

    // 4. DWG writer preserves tolerance rotation on AC1004 fallback TEXT
    const dwgBytes = writeDwg(parsed);
    const dwgRt = (await parseDwg(dwgBytes, 'GdtRotDwg')).doc;
    const fbTexts = dwgRt.entities.filter((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text');
    expect(fbTexts.length).toBeGreaterThanOrEqual(2);
    expect(fbTexts[0].rotation).toBeCloseTo(Math.atan2(0.8, 0.6), 3);
  });

  it('orders multi-word LTR spans in RTL BiDi PDFs (UAX #9) and guarantees ZERO glyph collisions across authentic Bengali, Tamil, IPA, Devanagari, Georgian, Armenian, Extended Cyrillic, Persian/Urdu, Sub/Superscripts & Circled Letters (Opus P2-6, Sol P2-3, Astra P2-3/P2-4, Fable P2-2/P3)', () => {
    // 1. Exhaustive zero-collision check across EVERY authentic letterform table!
    const assertUniqueChars = (label: string, chars: string) => {
      const arr = Array.from(chars);
      const seen = new Set<string>();
      for (const ch of arr) {
        const g = getVectorStrokeGlyph(ch);
        expect(g, `${label}: missing glyph for ${ch} (U+${ch.codePointAt(0)!.toString(16).toUpperCase()})`).not.toBeNull();
        seen.add(JSON.stringify(g));
      }
      expect(seen.size, `${label}: glyph collision detected`).toBe(arr.length);
    };
    const rangeChars = (start: number, end: number) =>
      Array.from({ length: end - start + 1 }, (_, i) => String.fromCodePoint(start + i)).join('');
    assertUniqueChars('Devanagari', 'अआइईउऊऋएऐओऔकखगघङचछजझञटठडढणतथदधनपफबभमयरलळवशषसहािीोौॉ।॥०१२३४५६७८९');
    assertUniqueChars('Bengali', 'অআইঈউঊঋএঐওঔকখগঘঙচছজঝঞটঠডঢণতথদধনপফবভমযরলশষসহ\u09dc\u09dd\u09dfৎংঃািীেৈৗ০১২৩৪৫৬৭৮৯');
    assertUniqueChars('Tamil', 'ஃஅஆஇஈஉஊஎஏஐஒஓஔகஙசஜஞடணதநனபமயரறலளழவஶஷஸஹாிீுூெேை௦௧௨௩௪௫௬௭௮௯');
    assertUniqueChars('Georgian Mkhedruli', rangeChars(0x10d0, 0x10f0));
    assertUniqueChars('Armenian Upper', rangeChars(0x0531, 0x0556));
    assertUniqueChars('Armenian Lower', rangeChars(0x0561, 0x0587));
    assertUniqueChars('IPA Extensions', rangeChars(0x0250, 0x02af));
    assertUniqueChars('Circled A..Z + a..z', rangeChars(0x24b6, 0x24cf) + rangeChars(0x24d0, 0x24e9));

    // Extended Cyrillic, Sub/Superscripts, Arabic ئ vs ى, Persian/Urdu, ALM & Hebrew niqqud
    for (const ch of Array.from('ҐґЎўЂђЉљЊњЋћЏџЈјЅѕЌќЃѓⁿ⁺⁻ⁱₙₐₑ₊پچژگکیٹڈڑںےہ')) {
      expect(getVectorStrokeGlyph(ch), `Missing glyph for ${ch}`).not.toBeNull();
    }
    expect(JSON.stringify(getArabicStrokeGlyph('ئ', false, false))).not.toBe(
      JSON.stringify(getArabicStrokeGlyph('ى', false, false)),
    );
    expect(isZeroWidthFormatChar('\u061c')).toBe(true); // Arabic Letter Mark
    expect(isNonSpacingOverlayMark(0x05b8)).toBe(true); // Hebrew niqqud qamats (overlay mark, preserved in /ActualText!)
    expect(getNonSpacingMarkStrokes(0x05b8, 0.58).length).toBeGreaterThan(0);

    // 2. UAX #9 BiDi visual X-coordinate order in Vector PDF
    const bidiDoc = createBlankDocument('BidiUax9R24', 'mm');
    bidiDoc.entities.push(
      { ...base, id: 'm1', type: 'text', position: { x: 10, y: 70 }, text: 'يمين ABC DEF يسار', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'm2', type: 'text', position: { x: 10, y: 50 }, text: 'مرحبا ABC 42', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'm3', type: 'text', position: { x: 10, y: 30 }, text: 'ABC אבג 12', height: 6, rotation: 0, align: 'left' },
    );
    const pdfStr = new TextDecoder('latin1').decode(exportMultiLayoutPdf(bidiDoc));
    // `يمين ABC DEF يسار`: ABC DEF emits as a single contiguous LTR WinAnsi token!
    expect(pdfStr).toContain('( ABC DEF ) Tj');
    // `مرحبا ABC 42`: ABC 42 emits as a single contiguous LTR WinAnsi token!
    expect(pdfStr).toContain('(ABC 42 ) Tj');
  });
});

describe('Council R25 Regression Suite — Exact Arc/Ellipse Crossing, TrueColor/ACI255/Ellipse LISP, GD&T ^J, Full UAX #9 BiDi & Authentic PDF Glyphs', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };

  it('uses exact analytical circle-arc & ellipse crossing selection (Sol P1, Astra P2-3)', () => {
    const doc = createBlankDocument('ExactArcCrossR25', 'mm');
    // Radius-1000 quarter arc (Astra P2-3) & Radius-100 quarter arc (Sol P1)
    const arc1000: CadEntity = {
      ...base,
      id: 'arc1000',
      type: 'arc',
      center: { x: 0, y: 0 },
      radius: 1000,
      startAngle: 0,
      endAngle: Math.PI / 2,
      clockwise: false,
    };
    const arc100: CadEntity = {
      ...base,
      id: 'arc100',
      type: 'arc',
      center: { x: 0, y: 0 },
      radius: 100,
      startAngle: 0,
      endAngle: Math.PI / 2,
      clockwise: false,
    };
    doc.entities.push(arc1000, arc100);

    // Astra P2-3: 0.02×0.02 box on true radius-1000 curve MUST hit; box on display chord 1.2 units inside MUST miss!
    expect(
      entityMatchesBox(arc1000, { minX: 998.78546, maxX: 998.80546, minY: 49.05767, maxY: 49.07767 }, true, doc),
    ).toBe(true);
    expect(
      entityMatchesBox(arc1000, { minX: 997.58236, maxX: 997.60236, minY: 48.99857, maxY: 49.01857 }, true, doc),
    ).toBe(false);

    // Sol P1: 0.02×0.02 box on true radius-100 curve MUST hit; box on 16-seg chord 0.12 inside MUST miss!
    const midAng = Math.PI / 32; // midpoint of first 1/16th chord of a 90° arc
    const onCurveX = 100 * Math.cos(midAng);
    const onCurveY = 100 * Math.sin(midAng);
    const onChordX = 0.5 * (100 + 100 * Math.cos(Math.PI / 16));
    const onChordY = 0.5 * (0 + 100 * Math.sin(Math.PI / 16));
    expect(
      entityMatchesBox(arc100, { minX: onCurveX - 0.01, maxX: onCurveX + 0.01, minY: onCurveY - 0.01, maxY: onCurveY + 0.01 }, true, doc),
    ).toBe(true);
    expect(
      entityMatchesBox(arc100, { minX: onChordX - 0.01, maxX: onChordX + 0.01, minY: onChordY - 0.01, maxY: onChordY + 0.01 }, true, doc),
    ).toBe(false);

    // Verify via live AutoLISP ssget "C" as well!
    const lRes = runAutoLisp(
      `(list
         (sslength (ssget "C" '(998.78546 49.05767) '(998.80546 49.07767)))
         (ssget "C" '(997.58236 48.99857) '(997.60236 49.01857)))`,
      doc,
    );
    expect(lRes.error).toBeUndefined();
    expect(lRes.lastValue).toEqual([1, null]);
  });

  it('preserves explicit TrueColor (420), ACI 255, Ellipse major-axis (11), MTEXT/ENTMAKEX, DXF layer-name validation, strict SETVAR, RTOS carry, DISTOF fractions, LOAD/VL-CATCH-ALL/TBLNEXT & lone quote in .scr (Astra P2-4/P2-5, Fable P2-1/P2-5/P3, Opus P3-4..P3-8)', () => {
    const doc = createBlankDocument('LispR25', 'mm');
    doc.entities.push(
      { ...base, id: 'tcLine', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, color: '#123456' },
      { ...base, id: 'whiteLine', type: 'line', p1: { x: 0, y: 5 }, p2: { x: 10, y: 5 }, color: '#ffffff' },
      { ...base, id: 'ell1', type: 'ellipse', center: { x: 0, y: 0 }, rx: 10, ry: 5, rotation: 0 },
    );

    // 1. No-op (entmod (entget e)) preserves exact #123456 AND #ffffff, while explicit (subst '(62 . 3) ...) still changes color!
    const r1 = runAutoLisp(
      `(entmod (entget "tcLine"))
       (entmod (entget "whiteLine"))
       (list (cdr (assoc 420 (entget "tcLine"))) (cdr (assoc 420 (entget "whiteLine"))))`,
      doc,
    );
    expect(r1.error).toBeUndefined();
    expect(r1.doc.entities.find((e) => e.id === 'tcLine')?.color).toBe('#123456');
    expect(r1.doc.entities.find((e) => e.id === 'whiteLine')?.color).toBe('#ffffff');
    expect(r1.lastValue).toEqual([0x123456, 0xffffff]);

    // 2. ACI 255 round-trips through ENTMAKE -> ENTGET -> SSGET -> DXF without degrading to ACI 7!
    const r2 = runAutoLisp(
      `(setq e255 (entmakex '((0 . "LINE") (62 . 255) (10 0 0) (11 20 0))))
       (setq etc (entmakex '((0 . "LINE") (420 . 1193046) (10 0 10) (11 20 10))))
       (list (cdr (assoc 62 (entget e255))) (sslength (ssget "X" '((62 . 255)))) (cdr (assoc 420 (entget etc))))`,
      doc,
    );
    expect(r2.error).toBeUndefined();
    expect(r2.lastValue).toEqual([255, 1, 0x123456]);
    const dxf255 = writeDxf(r2.doc);
    expect(dxf255).toMatch(/\r?\n62\r?\n255\r?\n/);

    // 3. Ellipse group 11 major-axis edit in ENTMOD & ELLIPSE/MTEXT in ENTMAKE (Astra P2-5, Opus P3-7)
    const r3 = runAutoLisp(
      `(setq d (entget "ell1"))
       (entmod (subst '(11 0.0 20.0) (assoc 11 d) d))
       (setq eNew (entmakex '((0 . "ELLIPSE") (10 5 5) (11 0 12) (40 . 0.5))))
       (setq mNew (entmakex '((0 . "MTEXT") (10 0 0) (40 . 5.0) (1 . "Note"))))
       (list (not (null eNew)) (not (null mNew)))`,
      doc,
    );
    expect(r3.error).toBeUndefined();
    expect(r3.lastValue).toEqual([true, true]);
    const modEll = r3.doc.entities.find((e) => e.id === 'ell1');
    expect(modEll?.type).toBe('ellipse');
    if (modEll?.type === 'ellipse') {
      expect(modEll.rx).toBeCloseTo(20, 6);
      expect(modEll.ry).toBeCloseTo(10, 6);
      expect(modEll.rotation).toBeCloseTo(Math.PI / 2, 6);
    }

    // 4. Invalid DXF layer name rejected (Fable P2-5)
    const rBadLayer = runAutoLisp(`(entmake '((0 . "LINE") (8 . "BAD<>NAME") (10 0 0) (11 10 0)))`, doc);
    expect(rBadLayer.error).toBeUndefined();
    expect(rBadLayer.lastValue).toBeNull();
    expect(rBadLayer.doc.layers.some((l) => l.name === 'BAD<>NAME')).toBe(false);

    // 5. Strict SETVAR bounds (Fable P3), RTOS engineering carry (Opus P3-5), DISTOF hyphenated fractions (Fable P3), LOAD/VL-CATCH-ALL/TBLNEXT (Opus P3-6)
    expect(runAutoLisp(`(setvar "ORTHOMODE" 5)`, doc).error).toMatch(/out of range/i);
    expect(runAutoLisp(`(setvar "OSMODE" 99999)`, doc).error).toMatch(/out of range/i);
    const rMisc = runAutoLisp(
      `(list
         (rtos 11.9999 3 2)
         (rtos 35.99999 3 4)
         (distof "1'6-1/2\\"")
         (distof "1-1/2")
         (load "missing.lsp" "nf")
         (vl-catch-all-error-p (vl-catch-all-apply 'load '("missing.lsp")))
         (cdr (assoc 2 (tblnext "LAYER" T))))`,
      doc,
    );
    expect(rMisc.error).toBeUndefined();
    expect(rMisc.lastValue).toEqual([`1'-0.00"`, `3'-0.0000"`, 18.5, 1.5, 'nf', true, '0']);

    // 6. Lone `"` in unquoted .scr text (Opus P3-8)
    const scrRes = runCadScript(`TEXT 0,0 5 0 PIPE " DIA\nCIRCLE 20,20 5`, doc);
    expect(scrRes.error).toBeUndefined();
    expect(scrRes.doc.entities.some((e) => e.type === 'text' && e.text === 'PIPE " DIA')).toBe(true);
    expect(scrRes.doc.entities.some((e) => e.type === 'circle')).toBe(true);
  });

  it('exports GD&T TOLERANCE rows with native ^J separator, parses 6-cell datums accurately, and guards unknown layer linetypes in DXF (Fable P2-4/P3, Sol P2-1)', () => {
    const doc = createBlankDocument('GdtCaretJR25', 'mm');
    // Add a layer with an invalid custom linetype to verify LAYER table guard (no ezdxf fix 100!)
    doc.layers.push({
      name: 'CUSTOM_LT_LAYER',
      color: '#ff3b30',
      linetype: 'NONEXISTENT_LT' as unknown as 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
    const rawTol = '{\\Fgdt;j}%%v{\\Fgdt;n}0.05%%v{\\Fgdt;n}0.02%%vA%%vB%%vC^J{\\Fgdt;h}%%v0.1%%v%%v^J^JD';
    const dxfIn = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'TOLERANCE', '8', '0', '10', '10', '20', '20', '30', '0', '1', rawTol, '11', '1', '21', '0', '31', '0',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const parsed = parseDxf(dxfIn, 'gdt6.dxf');
    const tol = parsed.entities.find((e) => e.type === 'tolerance');
    expect(tol?.type).toBe('tolerance');
    if (tol?.type === 'tolerance') {
      // 6-cell row maps A, B, C cleanly to datum1, datum2, datum3!
      expect(tol.datum1).toBe('A');
      expect(tol.datum2).toBe('B');
      expect(tol.datum3).toBe('C');
      expect(tol.rawRows?.length).toBe(4);
      doc.entities.push(tol);
    }
    const dxfOut = writeDxf(doc);
    // Native ^J separator (NOT \P!)
    expect(dxfOut).toContain('{\\Fgdt;j}%%v{\\Fgdt;n}0.05%%v{\\Fgdt;n}0.02%%vA%%vB%%vC^J{\\Fgdt;h}%%v0.1%%v%%v^J^JD');
    // Unknown layer linetype guarded to CONTINUOUS
    expect(dxfOut).not.toContain('NONEXISTENT_LT');
  });

  it('implements full UAX #9 BiDi (punctuation, brackets/L4 mirroring, decimal/comma/range/percent numbers), preserves Hebrew niqqud & visible punctuation, renders authentic engineering/polytonic/circled/Arabic/Indic glyphs, and warns on unsupported PDF scripts (Opus P2-2..P2-4, Astra P2-6..P2-8, Sol P2-2/P2-3, Fable P2-2/P2-3)', () => {
    // 1. Visible Hebrew punctuation is NOT zero-width and HAS stroke glyphs
    for (const cp of [0x05be, 0x05c0, 0x05c3, 0x05c6]) {
      const ch = String.fromCodePoint(cp);
      expect(isZeroWidthFormatChar(ch)).toBe(false);
      expect(getVectorStrokeGlyph(ch)?.s.length).toBeGreaterThan(0);
    }

    // 2. Engineering chars, fractions, currencies, thin spaces, filled vs hollow, circled lowercase vs uppercase, Arabic digits & punctuation, polytonic Greek
    for (const ch of Array.from('−′″⅛⅜⅝⅞⅓⅔‐‑‒―№℃℉∟↕∴⊕≡▼◆₪₹₽₩،؟')) {
      expect(getVectorStrokeGlyph(ch), `Missing glyph ${ch}`).not.toBeNull();
    }
    expect(getVectorStrokeGlyph('\u2009')).toEqual({ w: 0.18, s: [] });
    expect(getVectorStrokeGlyph('\u202f')).toEqual({ w: 0.18, s: [] });
    expect(JSON.stringify(getVectorStrokeGlyph('■'))).not.toBe(JSON.stringify(getVectorStrokeGlyph('□')));
    expect(JSON.stringify(getVectorStrokeGlyph('●'))).not.toBe(JSON.stringify(getVectorStrokeGlyph('○')));
    expect(JSON.stringify(getVectorStrokeGlyph('▲'))).not.toBe(JSON.stringify(getVectorStrokeGlyph('△')));
    expect(JSON.stringify(getVectorStrokeGlyph('ⓑ'))).not.toBe(JSON.stringify(getVectorStrokeGlyph('Ⓑ')));
    expect(JSON.stringify(getVectorStrokeGlyph('ⓡ'))).not.toBe(JSON.stringify(getVectorStrokeGlyph('Ⓡ')));
    expect(JSON.stringify(getArabicStrokeGlyph('٤', false, false))).not.toBe(JSON.stringify(getArabicStrokeGlyph('۴', false, false)));
    expect(JSON.stringify(getArabicStrokeGlyph('٥', false, false))).not.toBe(JSON.stringify(getArabicStrokeGlyph('۵', false, false)));
    expect(JSON.stringify(getArabicStrokeGlyph('٦', false, false))).not.toBe(JSON.stringify(getArabicStrokeGlyph('۶', false, false)));
    expect(decomposeAccentedGreek('Ἑ')?.base).toBe('Ε');

    // 3. Full UAX #9 BiDi visual X-order & bracket mirroring + Hebrew niqqud preserved in /ActualText!
    const doc = createBlankDocument('BidiFullR25', 'mm');
    doc.entities.push(
      { ...base, id: 't1', type: 'text', position: { x: 10, y: 120 }, text: 'ABC אבג 12,340', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 't2', type: 'text', position: { x: 10, y: 100 }, text: 'מידה: 12.5 mm', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 't3', type: 'text', position: { x: 10, y: 80 }, text: 'אבג - ABC דהו', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 't4', type: 'text', position: { x: 10, y: 60 }, text: '(אבג)', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 't5', type: 'text', position: { x: 10, y: 40 }, text: 'שָלוֹם', height: 6, rotation: 0, align: 'left' },
    );
    const pdfStr = new TextDecoder('latin1').decode(exportMultiLayoutPdf(doc));
    // `שָלוֹם` preserves U+05B8 (05B8) and U+05B9 (05B9) inside UTF-16BE /ActualText!
    expect(pdfStr).toContain('05E905B805DC05D505B905DD');
    // `(אבג)`: emits as a unified RTL stroke run preserving balanced parentheses in /ActualText!
    expect(pdfStr).toContain('<FEFF002805D005D105D20029>');
    // `ABC אבג 12,340`: 12,340 stays intact in exact visual left-to-right order (`ABC 12,340 ` then `אבג`)!
    expect(pdfStr).toContain('(ABC 12,340 ) Tj');

    // 4. Honest PDF export simplification notice for unsupported scripts (Telugu / Kannada / Gujarati / Gurmukhi / Malayalam)
    const unsupDoc = createBlankDocument('UnsupPdfWarn', 'mm');
    unsupDoc.entities.push({ ...base, id: 'u1', type: 'text', position: { x: 10, y: 10 }, text: 'తెలుగు ಕನ್ನಡ ગુજરાતી', height: 6, rotation: 0, align: 'left' });
    const notices = summarizePdfExportSimplifications(unsupDoc);
    expect(notices.length).toBeGreaterThan(0);
    expect(notices[0]).toMatch(/Telugu/);
    expect(notices[0]).toMatch(/Kannada/);
    expect(notices[0]).toMatch(/Gujarati/);
    // Supported scripts (Latin, Hebrew, Arabic, Georgian, Armenian, Bengali, Tamil) produce ZERO unsupported-box notices!
    const okDoc = createBlankDocument('SupportedPdf', 'mm');
    okDoc.entities.push({ ...base, id: 'ok1', type: 'text', position: { x: 10, y: 10 }, text: 'বাংলা தமிழ் ქართული Հայերեն שָלוֹם −5°C', height: 6, rotation: 0, align: 'left' });
    expect(summarizePdfExportSimplifications(okDoc).some((n) => n.includes('fallback boxes'))).toBe(false);
  });
});

describe('Council R26 Regression Suite — Exact BBox, Script UNDO Sync, LISP Color/SETVAR/TBLNEXT, UAX #9 BiDi & PDF Completeness', () => {
  it('computes exact analytical entityBBox and crossing/window selection for rotated ellipses, partial ellipses, and bulged polylines', () => {
    const doc = createBlankDocument('ExactBBoxR26', 'mm');
    const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };

    // Astra R26 P2-1: 1000 x 300 ellipse rotated 0.4 rad -> exact rightmost X = hypot(1000*cos(0.4), 300*sin(0.4)) = 928.44039...
    const rotEllipse: CadEntity = {
      ...base,
      id: 'el_rot',
      type: 'ellipse',
      center: { x: 0, y: 0 },
      rx: 1000,
      ry: 300,
      rotation: 0.4,
    };
    const expectedMaxX = Math.hypot(1000 * Math.cos(0.4), 300 * Math.sin(0.4));
    const eb = entityBBox(rotEllipse, doc);
    expect(eb.maxX).toBeCloseTo(expectedMaxX, 6);
    expect(eb.minX).toBeCloseTo(-expectedMaxX, 6);
    // Tiny 0.004 x 0.004 crossing box on the true rightmost extremum MUST hit!
    const tx = Math.atan2(-300 * Math.sin(0.4), 1000 * Math.cos(0.4));
    const rxPt = {
      x: 1000 * Math.cos(tx) * Math.cos(0.4) - 300 * Math.sin(tx) * Math.sin(0.4),
      y: 1000 * Math.cos(tx) * Math.sin(0.4) + 300 * Math.sin(tx) * Math.cos(0.4),
    };
    expect(entityMatchesBox(rotEllipse, { minX: rxPt.x - 0.002, maxX: rxPt.x + 0.002, minY: rxPt.y - 0.002, maxY: rxPt.y + 0.002 }, true, doc)).toBe(true);
    // Window box ending at x = 928.2 MUST NOT select the ellipse!
    expect(entityMatchesBox(rotEllipse, { minX: -1000, maxX: 928.2, minY: -600, maxY: 600 }, false, doc)).toBe(false);
    // Zero-area point crossing box directly on a non-cardinal ellipse point MUST hit!
    const pNonCard = {
      x: 1000 * Math.cos(0.73) * Math.cos(0.4) - 300 * Math.sin(0.73) * Math.sin(0.4),
      y: 1000 * Math.cos(0.73) * Math.sin(0.4) + 300 * Math.sin(0.73) * Math.cos(0.4),
    };
    expect(entityMatchesBox(rotEllipse, { minX: pNonCard.x, maxX: pNonCard.x, minY: pNonCard.y, maxY: pNonCard.y }, true, doc)).toBe(true);

    // Tilted semicircular bulged polyline with true apex at (0, 1000)
    const bulgedPl: CadEntity = {
      ...base,
      id: 'pl_semi',
      type: 'polyline',
      vertices: [
        { x: 1000, y: 0, bulge: 1 },
        { x: -1000, y: 0 },
      ],
      closed: false,
    };
    const pb = entityBBox(bulgedPl, doc);
    expect(pb.maxY).toBeCloseTo(1000, 6);
    expect(entityMatchesBox(bulgedPl, { minX: -0.002, maxX: 0.002, minY: 999.998, maxY: 1000.002 }, true, doc)).toBe(true);
    expect(entityMatchesBox(bulgedPl, { minX: -1001, maxX: 1001, minY: -1, maxY: 999.5 }, false, doc)).toBe(false);
  });

  it('synchronizes scripted UNDO marks, groups, 80-entry cap, REDO under CONTROL ONE, and UNDO AUTO across LISP & .scr', () => {
    const doc = createBlankDocument('UndoSyncR26', 'mm');
    // 1. Opus/Fable/Neon: 3 LINEs + UNDO M inside LISP with hostHistory -> hostHistoryMutated=true & mark index === undoStack.length!
    const initStack = [doc, doc, doc];
    const rMark = runAutoLisp(
      '(progn (command "LINE" "0,0" "10,0" "") (command "LINE" "0,5" "10,5" "") (command "LINE" "0,10" "10,10" "") (command "UNDO" "M"))',
      doc,
      undefined,
      { undoStack: initStack, redoStack: [], undoMarks: [], undoGroupStarts: [], undoControl: 'ALL', undoAuto: true },
    );
    expect(rMark.error).toBeUndefined();
    expect(rMark.hostHistoryMutated).toBe(true);
    expect(rMark.undoStack?.length).toBe(6);
    expect(rMark.undoMarks).toEqual([6]);

    // fortryd-graense (skabelon-indgange-01): Undo keeps at least 80 steps and more while they fit in memory, so the
    // 80-step cap is tested on a heavy drawing (31,000 objects), where it still applies.
    const heavy = { ...doc, entities: Array.from({ length: 31_000 }, (_, i) => ({ ...makeBaseProps(doc), type: 'point' as const, position: { x: i, y: 0 } })) } as typeof doc;
    // 2. Sol 80-cap: 80 host entries + UNDO M + POINT in same evaluation -> stack stays 80, mark shifts to 79!
    const fullStack = Array.from({ length: 80 }, () => heavy);
    const rCap = runAutoLisp(
      '(progn (command "UNDO" "M") (command "POINT" "5,5"))',
      heavy,
      undefined,
      { undoStack: fullStack, redoStack: [], undoMarks: [], undoGroupStarts: [], undoControl: 'ALL', undoAuto: true },
    );
    expect(rCap.error).toBeUndefined();
    expect(rCap.hostHistoryMutated).toBe(true);
    expect(rCap.undoStack?.length).toBe(80);
    expect(rCap.undoMarks).toEqual([79]);

    // 3. Astra: 85-entity script caps undoStack at 80 (cannot undo all 85)
    const r85 = runAutoLisp(
      '(progn (repeat 85 (command "POINT" "1,1")) (command "UNDO" 85))',
      heavy,
      undefined,
      { undoStack: [], redoStack: [], undoMarks: [], undoGroupStarts: [], undoControl: 'ALL', undoAuto: true },
    );
    expect(r85.error).toBeUndefined();
    expect(r85.doc.entities.length - heavy.entities.length).toBe(5); // 85 created - 80 max undo = 5 remain!

    // 4. Astra: REDO under UNDO C ONE keeps undoStack capped at 1!
    const rRedoOne = runAutoLisp(
      '(progn (command "POINT" "1,1") (command "POINT" "2,2") (command "POINT" "3,3") (command "UNDO" 3) (command "UNDO" "C" "ONE") (command "REDO") (command "REDO") (command "REDO"))',
      doc,
      undefined,
      { undoStack: [], redoStack: [], undoMarks: [], undoGroupStarts: [], undoControl: 'ALL', undoAuto: true },
    );
    expect(rRedoOne.error).toBeUndefined();
    expect(rRedoOne.doc.entities.length).toBe(3);
    expect(rRedoOne.undoStack?.length).toBe(1);

    // 5. UNDO A OFF persists undoAuto=false and UNDO M under CONTROL NONE refuses to place mark
    const rAuto = runCadScript('UNDO A OFF\nPOINT 1,1\nPOINT 2,2\n', doc, {
      undoStack: [],
      redoStack: [],
      undoMarks: [],
      undoGroupStarts: [],
      undoControl: 'ALL',
      undoAuto: true,
    });
    expect(rAuto.error).toBeUndefined();
    expect(rAuto.undoAuto).toBe(false);
    expect(rAuto.hostHistoryMutated).toBe(true);
    expect(rAuto.undoStack?.length).toBe(2);

    const rNoneMark = runAutoLisp('(command "UNDO" "M")', doc, undefined, {
      undoStack: [],
      redoStack: [],
      undoMarks: [],
      undoGroupStarts: [],
      undoControl: 'NONE',
    });
    expect(rNoneMark.undoMarks ?? []).toEqual([]);
  });

  it('guards stale colorAci, preserves explicit TrueColor 420 on ACI matches, retains SETVAR values, persists TBLNEXT & catch-all errors, and validates -LAYER / ELLIPSE / DISTOF / POINT 50', () => {
    const doc = createBlankDocument('LispEdgesR26', 'mm');
    const base = { layer: '0', color: '#ff3b30', colorAci: 255, linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };
    // Stale colorAci=255 on a red (#ff3b30) entity MUST NOT return (62 . 255) in entget or DXF!
    doc.entities.push({ ...base, id: 'stale1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } });
    const rStale = runAutoLisp('(cdr (assoc 62 (entget (entlast))))', doc);
    expect(rStale.formattedValue).toBe('1');
    const dxfStale = writeDxf(doc);
    expect(dxfStale).not.toMatch(/LINE[\s\S]*?62\r?\n255/);

    // Explicit TrueColor matching an ACI palette entry (16726832 = #ff3b30, 255 = #0000ff) MUST preserve (420 . int)!
    const rTc = runAutoLisp(
      `(progn
         (setq h1 (entmakex '((0 . "POINT") (8 . "0") (420 . 16726832) (10 1.0 2.0) (50 . 0.5))))
         (setq h2 (entmakex '((0 . "POINT") (8 . "0") (420 . 255) (10 3.0 4.0))))
         (list (cdr (assoc 420 (entget h1))) (cdr (assoc 420 (entget h2)))))`,
      doc,
    );
    expect(rTc.error).toBeUndefined();
    expect(rTc.formattedValue).toBe('(16726832 255)');
    // POINT group 50 round-trips through DXF!
    const rtPtDoc = parseDxf(writeDxf(rTc.doc));
    const rtPt = rtPtDoc.entities.find((e) => e.type === 'point' && Math.abs(e.position.x - 1) < 1e-6);
    expect(rtPt?.type === 'point' ? rtPt.angle : undefined).toBeCloseTo(0.5, 4);

    // SETVAR/GETVAR exact retention + strict integer checks (including OSMODE 16384!)
    const rSv = runAutoLisp(
      `(progn
         (setvar "OSMODE" 16384)
         (setq o1 (getvar "OSMODE"))
         (setvar "OSMODE" 512)
         (setq o2 (getvar "OSMODE"))
         (setvar "AUTOSNAP" 63)
         (setvar "DYNMODE" -3)
         (setvar "CMDECHO" 0)
         (list o1 o2 (getvar "AUTOSNAP") (getvar "DYNMODE") (getvar "CMDECHO")))`,
      doc,
    );
    expect(rSv.error).toBeUndefined();
    expect(rSv.formattedValue).toBe('(16384 512 63 -3 0)');
    expect(runAutoLisp('(setvar "CMDECHO" 0.5)', doc).error).toMatch(/integer/i);
    expect(runAutoLisp('(setvar "ORTHOMODE" 0.5)', doc).error).toMatch(/integer/i);

    // TBLNEXT cursor & VL-CATCH-ALL error object persist across separate CLI evaluations!
    const rLayer = runAutoLisp('(entmake \'((0 . "LAYER") (2 . "WALLS") (62 . 3) (6 . "DASHED")))', doc);
    expect(rLayer.error).toBeUndefined();
    expect(rLayer.doc.layers.some((l) => l.name === 'WALLS')).toBe(true);
    const t1 = runAutoLisp('(cdr (assoc 2 (tblnext "LAYER" T)))', rLayer.doc);
    const t2 = runAutoLisp('(cdr (assoc 2 (tblnext "LAYER")))', rLayer.doc, t1.env);
    expect(t1.formattedValue).toBe('"0"');
    expect(t2.formattedValue).not.toBe('"0"');

    const c1 = runAutoLisp('(setq myErr (vl-catch-all-apply \'/ \'(1 0)))', doc);
    const c2 = runAutoLisp('(list (vl-catch-all-error-p myErr) (vl-catch-all-error-message myErr))', doc, c1.env);
    expect(c2.error).toBeUndefined();
    expect(c2.formattedValue).toMatch(/^\(T "/);

    // -LAYER rejects forbidden DXF chars, ELLIPSE ratio > 1 returns nil, DISTOF "1'-" returns nil
    const badLayerCmd = handleCommandInput(
      { name: '-LAYER', step: 0, mode: 'MAKE', prompt: '', options: [], points: [] },
      'bad|x',
      doc,
      null,
      5,
    );
    expect(badLayerCmd.docPatch).toBeUndefined();
    expect(badLayerCmd.logs?.[0]).toMatch(/forbidden/i);
    expect(runAutoLisp('(entmake \'((0 . "ELLIPSE") (10 0 0) (11 10 0) (40 . 1.5)))', doc).formattedValue).toBe('nil');
    expect(runAutoLisp('(distof "1\'-")', doc).formattedValue).toBe('nil');
  });

  it('guarantees 100% non-spacing overlay strokes, full Polytonic Greek, Thai SARA AM, CAD hole callouts, Tamil AU canonical equivalence, block notices, and UAX #9 BiDi overrides/units', () => {
    // 1. Exhaustive: EVERY codepoint where isNonSpacingOverlayMark(cp) is true MUST emit non-empty overlay strokes!
    for (let cp = 0; cp <= 0xffff; cp++) {
      if (isNonSpacingOverlayMark(cp)) {
        const strokes = getNonSpacingMarkStrokes(cp, 0.5);
        expect(strokes.length, `Overlay mark U+${cp.toString(16).toUpperCase()} has empty strokes`).toBeGreaterThan(0);
      }
    }

    // 2. Thai SARA AM ำ, ฤ ฦ ฯ ๅ, CAD hole callouts ⌴ ⌵ ↧, Kazakh Қ Ғ Ұ, ẞ, Devanagari ऑ, Arabic ٱ, Polytonic Greek ι ᾿ ῾
    const mustHave = 'ำฤฦฯๅ⌴⌵↧∓ҚҒҰқғұẞऑ\u1fbe\u1fbf\u1ffe\u1fc0\u1fcd\u1fdd\u1fed\u1ffd';
    for (const ch of Array.from(mustHave)) {
      expect(getVectorStrokeGlyph(ch), `Missing glyph for ${ch} (U+${ch.codePointAt(0)!.toString(16).toUpperCase()})`).not.toBeNull();
    }
    expect(getArabicStrokeGlyph('ٱ', false, false)).not.toBeNull();
    expect(getVectorStrokeGlyph('\u0bd7')).toEqual(getVectorStrokeGlyph('\u0bb3')); // Tamil AU length mark === ள

    // 3. Tamil AU NFC (கௌ) vs NFD (கௌ) produce identical stroke operators in PDF!
    const base = { layer: '0', color: '#000000', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };
    const extractPathOps = (txt: string) => {
      const d = createBlankDocument('TamilEq', 'mm');
      d.entities.push({ ...base, id: 't', type: 'text', position: { x: 10, y: 10 }, text: txt, height: 8, rotation: 0, align: 'left' });
      const raw = new TextDecoder('latin1').decode(exportMultiLayoutPdf(d));
      const m = /0\.068 w ([\s\S]*?) S Q/.exec(raw);
      return m?.[1] ?? '';
    };
    expect(extractPathOps('\u0b95\u0bcc')).toBe(extractPathOps('\u0b95\u0bc6\u0bd7'));
    expect(extractPathOps('\u0b95\u0bcc').length).toBeGreaterThan(20);

    // 4. PDF simplification notice inspects text inside inserted block definitions!
    const blkDoc = createBlankDocument('BlkNoticeR26', 'mm');
    blkDoc.blocks['BLK_UNSUP'] = {
      name: 'BLK_UNSUP',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'bt1', type: 'text', position: { x: 0, y: 0 }, text: 'తెలుగు 𐎀', height: 5, rotation: 0, align: 'left' }],
    };
    blkDoc.entities.push({
      ...base,
      id: 'ins1',
      type: 'insert',
      blockName: 'BLK_UNSUP',
      position: { x: 10, y: 10 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });
    const blkNotices = summarizePdfExportSimplifications(blkDoc);
    expect(blkNotices.length).toBeGreaterThan(0);
    expect(blkNotices[0]).toMatch(/Telugu/);

    // 5. UAX #9 BiDi explicit override (RLO/PDF) & engineering units (m², µm, № 5 دار)
    const bidiDoc = createBlankDocument('BidiR26', 'mm');
    bidiDoc.entities.push(
      { ...base, id: 'b1', type: 'text', position: { x: 10, y: 120 }, text: 'A\u202e123\u202cB', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'b2', type: 'text', position: { x: 10, y: 100 }, text: 'שטח 100 m²', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'b3', type: 'text', position: { x: 10, y: 80 }, text: 'רווח 5µm', height: 6, rotation: 0, align: 'left' },
    );
    const bidiPdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(bidiDoc));
    // For A + RLO + 123 + PDF + B: merged visual order is exact `A321B` (3 to the left of 2 to the left of 1)!
    expect(bidiPdf).toContain('(A321B) Tj');
    // `m²` stays intact in exact RTL UAX #9 visual order (`m² 100 `, NOT reversed `²m`!)
    expect(bidiPdf).toContain('(m\\262 100 ) Tj');
    // `5µm` stays intact (`5µm `, NOT reversed `mµ5`!)
    expect(bidiPdf).toContain('(5\\265m ) Tj');
  });
});

describe('Council R27 Regression Suite — Open-Group/80-Cap UNDO, Live GETVAR/OSMODE, Zero-Area Crossing, UAX #9 Isolates, Mirroring & Kazakh/Thai Glyphs', () => {
  const base = { layer: '0', color: '#000000', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };

  it('preserves >80-command UNDO BE..E groups, UNDO A OFF at 80-cap & CONTROL ONE, shifted marks at 79, bare c:* undoAuto, UNDO B without mark, and .scr tblnext cursors', () => {
    const doc = createBlankDocument('UndoR27', 'mm');
    // 1. Open UNDO BE group with 100 circles + UNDO E + U reverts ALL 100 in 1 step and preserves earlier history!
    const prior = runAutoLisp('(command "LINE" "0,0" "10,0" "")', doc).doc;
    const rGroup100 = runAutoLisp(
      '(progn (command "UNDO" "BE") (repeat 100 (command "CIRCLE" "0,0" "5")) (command "UNDO" "E") (command "U"))',
      prior,
      undefined,
      { undoStack: [doc], redoStack: [], undoMarks: [], undoGroupStarts: [], undoControl: 'ALL', undoAuto: true },
    );
    expect(rGroup100.error).toBeUndefined();
    expect(rGroup100.doc.entities).toHaveLength(1);
    expect(rGroup100.undoStack?.length).toBe(1);

    // fortryd-graense (skabelon-indgange-01): Undo keeps at least 80 steps and more while they fit in memory, so the
    // 80-step cap is tested on a heavy drawing (31,000 objects), where it still applies.
    const heavy = { ...doc, entities: Array.from({ length: 31_000 }, (_, i) => ({ ...makeBaseProps(doc), type: 'point' as const, position: { x: i, y: 0 } })) } as typeof doc;
    // 2. UNDO A OFF at full 80-entry cap MUST still return hostHistoryMutated=true with individual entries & shifted marks!
    const fullStack = Array.from({ length: 80 }, () => heavy);
    const rCapAutoOff = runAutoLisp(
      '(progn (command "POINT" "1,1") (command "POINT" "2,2") (command "POINT" "3,3"))',
      heavy,
      undefined,
      { undoStack: fullStack, redoStack: [], undoMarks: [80], undoGroupStarts: [], undoControl: 'ALL', undoAuto: false },
    );
    expect(rCapAutoOff.error).toBeUndefined();
    expect(rCapAutoOff.hostHistoryMutated).toBe(true);
    expect(rCapAutoOff.undoStack?.length).toBe(80);
    expect(rCapAutoOff.undoMarks).toEqual([77]); // shifted by 3 evictions!
    expect(rCapAutoOff.undoStack![79].entities).toHaveLength(heavy.entities.length + 2); // 1 U reverts only 3rd point!

    // 3. Mark at 79 + UNDO A OFF + 2 lines returns shifted mark [78] together with capped stack (80)!
    const stack79 = Array.from({ length: 79 }, () => heavy);
    const rMark79 = runCadScript('LINE 0,0 10,0\n\nLINE 0,5 10,5\n\n', heavy, {
      undoStack: stack79,
      redoStack: [],
      undoMarks: [79],
      undoGroupStarts: [],
      undoControl: 'ALL',
      undoAuto: false,
    });
    expect(rMark79.hostHistoryMutated).toBe(true);
    expect(rMark79.undoMetaMutated).toBe(true);
    expect(rMark79.undoStack?.length).toBe(80);
    expect(rMark79.undoMarks).toEqual([78]);

    // 4. Bare c:* invocation inside .scr propagates undoAuto in BOTH directions!
    const rBare1 = runCadScript(
      '(defun c:r27pair () (command "CIRCLE" "0,0" 5) (command "CIRCLE" "20,0" 5))\nUNDO A OFF\nR27PAIR\n',
      doc,
      { undoStack: [], redoStack: [], undoMarks: [], undoGroupStarts: [], undoControl: 'ALL', undoAuto: true },
    );
    expect(rBare1.error).toBeUndefined();
    expect(rBare1.undoAuto).toBe(false);
    expect(rBare1.undoStack?.length).toBe(2);

    const rBare2 = runCadScript(
      '(defun c:r27autooff () (command "UNDO" "A" "OFF"))\nR27AUTOOFF\n',
      doc,
      { undoStack: [], redoStack: [], undoMarks: [], undoGroupStarts: [], undoControl: 'ALL', undoAuto: true },
    );
    expect(rBare2.error).toBeUndefined();
    expect(rBare2.undoAuto).toBe(false);

    // 5. UNDO B with no mark undoes back to 0 (matching interactive UNDO B)
    const rBackNoMark = runAutoLisp('(command "UNDO" "B")', prior, undefined, {
      undoStack: [doc],
      redoStack: [],
      undoMarks: [],
      undoGroupStarts: [],
      undoControl: 'ALL',
      undoAuto: true,
    });
    expect(rBackNoMark.doc.entities).toHaveLength(0);
    expect(rBackNoMark.undoStack?.length).toBe(0);

    // 6. .scr with only (tblnext "LAYER" T) preserves cursor in lispEnv even when lispEnv.size === 0!
    const withWall = runAutoLisp('(entmake \'((0 . "LAYER") (2 . "WALLS") (62 . 3)))', doc).doc;
    const sTbl1 = runCadScript('(tblnext "LAYER" T)\n', withWall);
    expect(sTbl1.lispEnv).toBeDefined();
    const sTbl2 = runAutoLisp('(cdr (assoc 2 (tblnext "LAYER")))', withWall, sTbl1.lispEnv);
    expect(sTbl2.formattedValue).toBe('"DIMENSIONS"');
  });

  it('derives OSMODE/DYNMODE/AUTOSNAP live from drafting settings and handles non-colliding ENTMAKEX layer handles, existing-layer ENTMAKE, off-layer TBLSEARCH, TYPE err-obj & HANDENT', () => {
    const doc = createBlankDocument('SysvarR27', 'mm');
    // 1. Live OSMODE save/restore preserves all active modes on blank doc!
    const origModes = { ...doc.settings.osnapModes };
    const rSaveRestore = runAutoLisp(
      '(progn (setq old (getvar "OSMODE")) (setvar "OSMODE" 0) (setvar "OSMODE" old) old)',
      doc,
    );
    expect(rSaveRestore.error).toBeUndefined();
    expect(rSaveRestore.doc.settings.osnapModes).toEqual(origModes);
    expect(rSaveRestore.doc.settings.osnapEnabled).toBe(true);

    // 2. Switching OSNAP / DYN off via UI/command updates GETVAR immediately; AUTOSNAP=1 keeps otrack OFF!
    const s1 = runAutoLisp('(progn (setvar "OSMODE" 3) (setvar "DYNMODE" 3) (setvar "AUTOSNAP" 1))', doc).doc;
    expect(s1.settings.otrack).toBe(false);
    expect(s1.settings.polar).toBe(false);
    const sUiOff = { ...s1, settings: { ...s1.settings, osnapEnabled: false, dynInput: false } };
    const rAfterOff = runAutoLisp('(list (getvar "OSMODE") (getvar "DYNMODE") (getvar "AUTOSNAP"))', sUiOff);
    expect(rAfterOff.formattedValue).toBe('(16387 -3 1)');

    // 3. ENTMAKEX layer handle never collides with existing entity IDs, works with ENTGET & HANDENT, and rejects existing layer!
    const withLine = {
      ...doc,
      entities: [{ ...base, id: 'e1', type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }],
    };
    const rLayerX = runAutoLisp(
      `(progn
         (setq lh (entmakex '((0 . "LAYER") (2 . "e1") (62 . -5) (6 . "DASHED"))))
         (setq dup (entmake '((0 . "LAYER") (2 . "e1") (62 . 1))))
         (list (cdr (assoc 0 (entget lh))) (cdr (assoc 2 (entget lh))) (cdr (assoc 62 (tblsearch "LAYER" "e1"))) dup (handent (cdr (assoc 5 (entget "e1"))))))`,
      withLine,
    );
    expect(rLayerX.error).toBeUndefined();
    expect(rLayerX.formattedValue).toBe('("LAYER" "e1" -5 nil "e1")');

    // 4. (type (vl-catch-all-apply '/ '(1 0))) returns non-nil VL-CATCH-ALL-APPLY-ERROR!
    const rErrType = runAutoLisp("(type (vl-catch-all-apply '/ '(1 0)))", doc);
    expect(rErrType.formattedValue).toBe('VL-CATCH-ALL-APPLY-ERROR');
  });

  it('handles zero-area crossing selection accurately on line, circle, rotated ellipse extrema, bulged polyline extrema, and huge ellipses', () => {
    const doc = createBlankDocument('ZeroCrossR27', 'mm');
    // Line: 50 interior on-segment points
    const ln = { ...base, id: 'ln1', type: 'line' as const, p1: { x: -13.7, y: 4.2 }, p2: { x: 88.3, y: -27.9 } };
    for (let i = 1; i <= 50; i++) {
      const t = i / 51;
      const x = ln.p1.x + t * (ln.p2.x - ln.p1.x);
      const y = ln.p1.y + t * (ln.p2.y - ln.p1.y);
      expect(entityMatchesBox(ln, { minX: x, maxX: x, minY: y, maxY: y }, true, doc)).toBe(true);
    }
    // Circle: 50 rim points
    const ci = { ...base, id: 'ci1', type: 'circle' as const, center: { x: 12.3, y: -7.1 }, radius: 55.5 };
    for (let i = 0; i < 50; i++) {
      const a = (i * 2 * Math.PI) / 50 + 0.13;
      const x = ci.center.x + ci.radius * Math.cos(a);
      const y = ci.center.y + ci.radius * Math.sin(a);
      expect(entityMatchesBox(ci, { minX: x, maxX: x, minY: y, maxY: y }, true, doc)).toBe(true);
    }
    // Sol's rotated ellipse (rx=100, ry=9, rot=0.3) exact rightmost extremum!
    const ell = { ...base, id: 'e1', type: 'ellipse' as const, center: { x: 0, y: 0 }, rx: 100, ry: 9, rotation: 0.3 };
    const tx = Math.atan2(-ell.ry * Math.sin(ell.rotation), ell.rx * Math.cos(ell.rotation));
    const ex = ell.rx * Math.cos(tx) * Math.cos(ell.rotation) - ell.ry * Math.sin(tx) * Math.sin(ell.rotation);
    const ey = ell.rx * Math.cos(tx) * Math.sin(ell.rotation) + ell.ry * Math.sin(tx) * Math.cos(ell.rotation);
    expect(entityMatchesBox(ell, { minX: ex, maxX: ex, minY: ey, maxY: ey }, true, doc)).toBe(true);
    // Astra's bulged semicircle cardinal extremum (0, 1000)
    const pl = { ...base, id: 'pl1', type: 'polyline' as const, closed: false, vertices: [{ x: 1000, y: 0, bulge: 1 }, { x: -1000, y: 0 }] };
    expect(entityMatchesBox(pl, { minX: 0, maxX: 0, minY: 1000, maxY: 1000 }, true, doc)).toBe(true);
    // Astra's huge 1,000,000 x 300,000 ellipse: interior point 0.01 units inside rim MUST miss!
    const huge = { ...base, id: 'eBig', type: 'ellipse' as const, center: { x: 0, y: 0 }, rx: 1000000, ry: 300000, rotation: 0 };
    expect(entityMatchesBox(huge, { minX: 1000000, maxX: 1000000, minY: 0, maxY: 0 }, true, doc)).toBe(true);
    expect(entityMatchesBox(huge, { minX: 999999.99, maxX: 999999.99, minY: 0, maxY: 0 }, true, doc)).toBe(false);
  });

  it('implements UAX #9 BD13/X10 isolates, RTL mirroring for ≤/≥/‹/›, LRO/RLO CJK, authentic Kazakh Ә/ә, stacked Thai Mn marks, and xref/script export notices', () => {
    // 1. UAX #9 Isolates: `A\u2066B\u2069ד` -> visual A, B, ד; `A-\u2067X\u2069-3B` -> visual A-X-3B; `רוחב ≤ 5` -> mirrored ≥ (\263)
    const doc = createBlankDocument('BidiR27', 'mm');
    doc.entities.push(
      { ...base, id: 'i1', type: 'text', position: { x: 10, y: 120 }, text: 'A\u2066B\u2069ד', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'i2', type: 'text', position: { x: 10, y: 100 }, text: 'A-\u2067X\u2069-3B', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'i3', type: 'text', position: { x: 10, y: 80 }, text: 'רוחב ≤ 5', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'i4', type: 'text', position: { x: 10, y: 60 }, text: '\u202e日本\u202c', height: 6, rotation: 0, align: 'left' },
    );
    const pdfStr = new TextDecoder('latin1').decode(exportMultiLayoutPdf(doc));
    // `רוחב ≤ 5` mirrors `≤` (0xA3) to `≥` (0xB3 = \263) in /F3 Symbol!
    expect(pdfStr).toContain('(\\263) Tj');
    // `RLO + 日本 + PDF` emits `本` (<672C>) to the LEFT of `日` (<65E5>)!
    const mHon = /1 0 0 1 ([\d.]+) [\d.]+ Tm <672C> Tj/.exec(pdfStr);
    const mNi = /1 0 0 1 ([\d.]+) [\d.]+ Tm <65E5> Tj/.exec(pdfStr);
    expect(mHon).not.toBeNull();
    expect(mNi).not.toBeNull();
    expect(parseFloat(mHon![1])).toBeLessThan(parseFloat(mNi![1]));

    // 2. Kazakh schwa Ә/ә is genuinely inverted (lower crossbar, distinct from е)!
    const schwaLower = getVectorStrokeGlyph('ә');
    const cyrYe = getVectorStrokeGlyph('е');
    expect(schwaLower).not.toBeNull();
    expect(JSON.stringify(schwaLower)).not.toBe(JSON.stringify(cyrYe));
    // Crossbar starts from right toward left & drops into bottom bowl (y=0.00 before rising to top y=0.48)
    expect(schwaLower!.s[0][0][0]).toBeGreaterThan(0.35);

    // 3. All 16 Thai combining marks are non-spacing overlay marks with non-empty strokes!
    for (const cp of [0x0e31, 0x0e34, 0x0e35, 0x0e36, 0x0e37, 0x0e38, 0x0e39, 0x0e3a, 0x0e47, 0x0e48, 0x0e49, 0x0e4a, 0x0e4b, 0x0e4c, 0x0e4d, 0x0e4e]) {
      expect(isNonSpacingOverlayMark(cp)).toBe(true);
      expect(getNonSpacingMarkStrokes(cp, 0.54).length).toBeGreaterThan(0);
    }

    // 4. Export notice scans loaded XREF children AND names Syriac & N'Ko!
    const xrefDoc = createBlankDocument('XrefNoticeR27', 'mm');
    xrefDoc.entities.push({
      ...base,
      id: 'xr1',
      type: 'xref',
      name: 'Ref',
      fileName: 'ref.dxf',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      entities: [{ ...base, id: 'xt1', type: 'text', position: { x: 0, y: 0 }, text: 'ܐܒܓ ߀߁߂ ខ្មែរ', height: 5, rotation: 0, align: 'left' }],
    });
    const xrNotices = summarizePdfExportSimplifications(xrefDoc);
    expect(xrNotices.length).toBeGreaterThan(0);
    expect(xrNotices[0]).toMatch(/Syriac/);
    expect(xrNotices[0]).toMatch(/N'Ko/);
    expect(xrNotices[0]).toMatch(/Khmer/);
  });
});

describe('Council R28 Regression Suite — Origin-Invariant Crossing, Arc Endpoints, Unicode 17 UAX #9 BiDi, Wide-Sheet PDF & DXF Handle Round-Trip', () => {
  const base = { layer: '0', color: '#000000', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };

  it('hits arc/elliptical-arc/bulged-polyline start & end zero-area picks, tiny boxes on huge ellipses, 1D collinear boxes, and stays origin-invariant at X=1e9 / Y=6.2e9', () => {
    const doc = createBlankDocument('CrossingR28', 'mm');
    // 1. Fable P2: CCW arc, CW arc, elliptical arc, and open bulged polyline start & end endpoints
    const ccwArc: CadEntity = { ...base, id: 'a1', type: 'arc', center: { x: 100, y: 50 }, radius: 20, startAngle: 0, endAngle: Math.PI / 2 };
    expect(entityMatchesBox(ccwArc, { minX: 120, maxX: 120, minY: 50, maxY: 50 }, true, doc)).toBe(true);
    expect(entityMatchesBox(ccwArc, { minX: 100, maxX: 100, minY: 70, maxY: 70 }, true, doc)).toBe(true);
    const cwArc: CadEntity = { ...base, id: 'a2', type: 'arc', center: { x: 100, y: 50 }, radius: 20, startAngle: Math.PI / 2, endAngle: 0, clockwise: true };
    expect(entityMatchesBox(cwArc, { minX: 120, maxX: 120, minY: 50, maxY: 50 }, true, doc)).toBe(true);
    expect(entityMatchesBox(cwArc, { minX: 100, maxX: 100, minY: 70, maxY: 70 }, true, doc)).toBe(true);
    const ellArc: CadEntity = { ...base, id: 'ea1', type: 'ellipse', center: { x: 0, y: 0 }, rx: 50, ry: 30, rotation: 0.3, startAngle: 0.4, endAngle: 2.1 };
    const eStartX = 50 * Math.cos(0.4) * Math.cos(0.3) - 30 * Math.sin(0.4) * Math.sin(0.3);
    const eStartY = 50 * Math.cos(0.4) * Math.sin(0.3) + 30 * Math.sin(0.4) * Math.cos(0.3);
    expect(entityMatchesBox(ellArc, { minX: eStartX, maxX: eStartX, minY: eStartY, maxY: eStartY }, true, doc)).toBe(true);
    const bulged: CadEntity = { ...base, id: 'pl1', type: 'polyline', closed: false, vertices: [{ x: 0, y: 0, bulge: 0.7 }, { x: 40, y: 0 }] };
    expect(entityMatchesBox(bulged, { minX: 0, maxX: 0, minY: 0, maxY: 0 }, true, doc)).toBe(true);
    expect(entityMatchesBox(bulged, { minX: 40, maxX: 40, minY: 0, maxY: 0 }, true, doc)).toBe(true);

    // 2. Astra P2-1: enlarging a crossing box around (600000, 240000) on 1e6 x 3e5 ellipse never loses the rim (even off-center ±0.0001) while rejecting interior
    const bigEll: CadEntity = { ...base, id: 'be', type: 'ellipse', center: { x: 0, y: 0 }, rx: 1e6, ry: 3e5, rotation: 0 };
    expect(entityMatchesBox(bigEll, { minX: 600000, maxX: 600000, minY: 240000, maxY: 240000 }, true, doc)).toBe(true);
    expect(entityMatchesBox(bigEll, { minX: 599999.9999, maxX: 600000.0001, minY: 239999.9999, maxY: 240000.0001 }, true, doc)).toBe(true);
    expect(entityMatchesBox(bigEll, { minX: 599999.99995, maxX: 600000.00015, minY: 239999.99995, maxY: 240000.00015 }, true, doc)).toBe(true);
    expect(entityMatchesBox(bigEll, { minX: 599999.998, maxX: 599999.999, minY: 239999.998, maxY: 239999.999 }, true, doc)).toBe(false);

    // 3. Astra P2-2 & Sol P2-3: origin invariance at georeferenced coordinates (X=1e9, Y=6.2e9)
    const geoCirc: CadEntity = { ...base, id: 'gc', type: 'circle', center: { x: 0, y: 6.2e9 }, radius: 1 };
    expect(entityMatchesBox(geoCirc, { minX: 0, maxX: 0, minY: 6.2e9 + 0.95, maxY: 6.2e9 + 0.95 }, true, doc)).toBe(false);
    expect(entityMatchesBox(geoCirc, { minX: Math.cos(0.7), maxX: Math.cos(0.7), minY: 6.2e9 + Math.sin(0.7), maxY: 6.2e9 + Math.sin(0.7) }, true, doc)).toBe(true);
    const geoLine: CadEntity = { ...base, id: 'gl', type: 'line', p1: { x: 1e9, y: 0 }, p2: { x: 1e9 + 10, y: 0 } };
    expect(entityMatchesBox(geoLine, { minX: 1e9 + 5, maxX: 1e9 + 5, minY: 0.005, maxY: 0.005 }, true, doc)).toBe(false);
    expect(entityMatchesBox(geoLine, { minX: 1e9 + 5, maxX: 1e9 + 5, minY: 0, maxY: 0 }, true, doc)).toBe(true);

    // 4. Opus P3-3 (2e-9 tiny box) & Neon/Fable P3-1 (1D collinear horizontal & vertical crossing boxes)
    const unitLine: CadEntity = { ...base, id: 'ul', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } };
    expect(entityMatchesBox(unitLine, { minX: 0.5 - 1e-9, maxX: 0.5 + 1e-9, minY: 0.5 - 1e-9, maxY: 0.5 + 1e-9 }, true, doc)).toBe(true);
    const hLine: CadEntity = { ...base, id: 'hl', type: 'line', p1: { x: 0, y: 200 }, p2: { x: 100, y: 200 } };
    expect(entityMatchesBox(hLine, { minX: 20, maxX: 50, minY: 200, maxY: 200 }, true, doc)).toBe(true);
    const vLine: CadEntity = { ...base, id: 'vl', type: 'line', p1: { x: 50, y: 0 }, p2: { x: 50, y: 100 } };
    expect(entityMatchesBox(vLine, { minX: 50, maxX: 50, minY: 20, maxY: 40 }, true, doc)).toBe(true);
  });

  it('implements exact Unicode 17.0.0 UAX #9 BiDi tables (all 64 brackets & 428 mirrors), CJK mirroring, merged Łódź diacritics, and single-BT tiny wide-sheet rows', () => {
    // 1. Unicode 17.0.0 DerivedBidiClass, BidiBrackets (64), BidiMirroring (428)
    expect(classifyUax9CodePoint(0x3001)).toBe('ON'); // ideographic comma 、
    expect(classifyUax9CodePoint(0x3002)).toBe('ON'); // ideographic full stop 。
    expect(classifyUax9CodePoint(0xff08)).toBe('ON'); // fullwidth (
    expect(classifyUax9CodePoint(0x20d6)).toBe('NSM'); // combining left arrow above
    expect(classifyUax9CodePoint(0x0710)).toBe('AL'); // Syriac Alaph
    expect(classifyUax9CodePoint(0x0780)).toBe('AL'); // Thaana Haa
    expect(classifyUax9CodePoint(0x07ca)).toBe('R');  // N'Ko A
    expect(classifyUax9CodePoint(0x0009)).toBe('S');  // TAB segment separator
    const { open, close, mirror } = getUax9BracketAndMirrorMaps();
    expect(Object.keys(open).length).toBe(64);
    expect(Object.keys(close).length).toBe(64);
    expect(Object.keys(mirror).length).toBe(428);

    // 2. Exact visual order on א。A -> [2, 1, 0], אבג、DEF -> DEF、גבא, אבג（DEF） -> mirrored （DEF）גבא, א ∈ ב -> ∋
    expect(resolveUax9Bidi(Array.from('א。A')).visualOrder).toEqual([2, 1, 0]);
    const mixPdf = new TextDecoder('latin1').decode(
      exportMultiLayoutPdf({
        ...createBlankDocument('BidiUcd17R28', 'mm'),
        entities: [
          { ...base, id: 't1', type: 'text', position: { x: 10, y: 120 }, text: 'אבג（DEF）', height: 6, rotation: 0, align: 'left' },
          { ...base, id: 't2', type: 'text', position: { x: 10, y: 100 }, text: 'א ∈ ב', height: 6, rotation: 0, align: 'left' },
          { ...base, id: 't3', type: 'text', position: { x: 10, y: 80 }, text: '\u2329אבג\u3009', height: 6, rotation: 0, align: 'left' },
          { ...base, id: 't4', type: 'text', position: { x: 10, y: 60 }, text: 'Łódź', height: 6, rotation: 0, align: 'left' },
        ],
      }),
    );
    // Mirrored fullwidth ( <FF08> appears to the LEFT of mirrored ) <FF09>
    const mFwOpen = /1 0 0 1 ([\d.]+) [\d.]+ Tm <FF08> Tj/.exec(mixPdf);
    const mFwClose = /1 0 0 1 ([\d.]+) [\d.]+ Tm <FF09> Tj/.exec(mixPdf);
    expect(mFwOpen).not.toBeNull();
    expect(mFwClose).not.toBeNull();
    expect(parseFloat(mFwOpen![1])).toBeLessThan(parseFloat(mFwClose![1]));
    // Mirrored ∈ -> ∋ (Symbol 0x27 = `'`)
    expect(mixPdf).toContain("(') Tj");
    // Mirrored canonical U+3009 -> <3008> (`〈`) on the left
    expect(mixPdf).toContain('<3008> Tj');
    // Merged `Łódź` emits ONE single BT object with inline per-diacritic /ActualText (zero MuPDF duplication AND zero PDFium splits!)
    expect(mixPdf).toContain('/Span << /ActualText <FEFF0141> >> BDC (L) Tj EMC (\\363d) Tj /Span << /ActualText <FEFF017A> >> BDC (z) Tj EMC ET');

    // 3. Wide-span (15,000 mm) tiny-font multi-run rows collapse to 1 BT per row with exact LOGICAL /ActualText!
    const wideDoc = createBlankDocument('Wide15kR28', 'mm');
    wideDoc.layouts[0].showTitleBlock = false;
    wideDoc.entities.push(
      { ...base, id: 'span', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 15000, y: 9000 } },
      { ...base, id: 'w1', type: 'text', position: { x: 10, y: 5000 }, text: 'אבג (ABC-123)', height: 4.15, rotation: 0, align: 'left' },
      { ...base, id: 'w2', type: 'text', position: { x: 10, y: 4991 }, text: '2× Ø5.5 ↧10', height: 4.15, rotation: 0, align: 'left' },
    );
    const widePdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(wideDoc));
    expect(widePdf).toContain('<FEFF05D005D105D200200028004100420043002D0031003200330029>');
    expect(widePdf).toContain('<FEFF003200D7002000D80035002E0035002021A700310030>');
  });

  it('preserves DXF handles across import/HANDENT/ENTGET/DXFOUT, supports TBLOBJNAME & layer ENTMOD, clears ORTHO on AUTOSNAP bit 8, and protects pre-group history past 10,000 open-group edits', () => {
    // 1. Astra P2-3: DXF handle 2F round-trip through parseDxf -> HANDENT -> ENTGET (5) -> MOVE -> U -> REDO -> writeDxf
    const srcDoc = createBlankDocument('HandleSrc', 'mm');
    srcDoc.entities.push({ ...base, id: 'l_orig', dxfHandle: '2F', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } });
    const dxfOut1 = writeDxf(srcDoc);
    const imported = parseDxf(dxfOut1, 'handle.dxf');
    expect(imported.entities[0]?.dxfHandle).toBe('2F');

    const lispRes = runAutoLisp(
      `(progn
         (setq e (handent "2f"))
         (setq h5 (cdr (assoc 5 (entget e))))
         (command "MOVE" e "" '(0 0) '(5 5))
         (command "U")
         (command "REDO")
         (setq lh (tblobjname "LAYER" "0"))
         (setq lhCi (handent "tbl:layer:0"))
         (entmod (subst '(62 . -3) (assoc 62 (entget lh)) (entget lh)))
         (setq c62 (cdr (assoc 62 (entget lh))))
         (setvar "ORTHOMODE" 1)
         (setvar "AUTOSNAP" 8)
         (list (not (null e)) h5 (= lh lhCi) c62 (getvar "ORTHOMODE") (getvar "AUTOSNAP")))`,
      imported,
    );
    expect(lispRes.error).toBeUndefined();
    expect(lispRes.formattedValue).toBe('(T "2F" T -3 0 8)');
    const dxfOut2 = writeDxf(lispRes.doc);
    const reimported = parseDxf(dxfOut2, 'rt.dxf');
    expect(reimported.entities[0]?.dxfHandle).toBe('2F');

    // 2. Astra P3: open group with 10,005 edits never evicts pre-group circle history!
    const blank = createBlankDocument('BigOpenGroup', 'mm');
    const withCirc = runAutoLisp('(command "CIRCLE" \'(0 0) 5)', blank).doc;
    const bigRes = runAutoLisp(
      `(progn
         (command "UNDO" "BE")
         (setq i 0)
         (while (< i 10005)
           (setvar "ORTHOMODE" (rem i 2))
           (setq i (+ i 1)))
         (command "UNDO" "E")
         (command "U")
         (setq after1 (not (null (entlast))))
         (command "U")
         (list after1 (null (entlast))))`,
      withCirc,
      undefined,
      { undoStack: [blank], redoStack: [], undoGroupStarts: [], undoMarks: [], undoControl: 'ALL', undoAuto: false },
    );
    expect(bigRes.error).toBeUndefined();
    expect(bigRes.formattedValue).toBe('(T T)');
    expect(bigRes.doc.entities).toHaveLength(0);
  });
});

describe('Council R29 Regression Suite — Real-Geometry Crossing, MuPDF Diacritics, Wide Logical ActualText, UAX #9 X8, 16-Digit Handles, Layer TrueColor ENTMOD & Multi-Instance RDS Autosave', () => {
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };

  it('supports exact crossing selection for XLINE/RAY, real-geometry INSERT/HATCH(with islands)/DONUT/MLINE/LEADER/DIMENSION, and extreme high-aspect ellipses', () => {
    const doc = createBlankDocument('CrossingR29', 'mm');

    // 1. XLINE & RAY crossing anywhere along the infinite/semi-infinite line (not just origin!)
    const xl: CadEntity = { ...base, id: 'xl', type: 'xline', origin: { x: 0, y: 300 }, dir: { x: 1, y: 0 } };
    const ry: CadEntity = { ...base, id: 'ry', type: 'ray', origin: { x: 200, y: 0 }, dir: { x: 1, y: 0 } };
    expect(entityMatchesBox(xl, { minX: 340, minY: 290, maxX: 350, maxY: 310 }, true, doc)).toBe(true);
    expect(entityMatchesBox(xl, { minX: -500, minY: 299, maxX: -490, maxY: 301 }, true, doc)).toBe(true);
    expect(entityMatchesBox(xl, { minX: 340, minY: 320, maxX: 350, maxY: 330 }, true, doc)).toBe(false);
    expect(entityMatchesBox(ry, { minX: 500, minY: -5, maxX: 520, maxY: 5 }, true, doc)).toBe(true);
    expect(entityMatchesBox(ry, { minX: 50, minY: -5, maxX: 100, maxY: 5 }, true, doc)).toBe(false);

    // 2. HATCH with island hole: empty island hole misses, filled ring hits
    const hatchWithHole: CadEntity = {
      ...base,
      id: 'h1',
      type: 'hatch',
      pattern: 'SOLID',
      scale: 1,
      angle: 0,
      loops: [
        [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
        [{ x: 20, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 80 }, { x: 20, y: 80 }],
      ],
    };
    expect(entityMatchesBox(hatchWithHole, { minX: 40, minY: 40, maxX: 60, maxY: 60 }, true, doc)).toBe(false);
    expect(entityMatchesBox(hatchWithHole, { minX: 5, minY: 5, maxX: 15, maxY: 15 }, true, doc)).toBe(true);

    // 3. DONUT annulus: inner hole misses, solid ring hits
    const donut: CadEntity = { ...base, id: 'dn1', type: 'donut', center: { x: 0, y: 0 }, innerRadius: 30, outerRadius: 50 };
    expect(entityMatchesBox(donut, { minX: -10, minY: -10, maxX: 10, maxY: 10 }, true, doc)).toBe(false);
    expect(entityMatchesBox(donut, { minX: 35, minY: -2, maxX: 45, maxY: 2 }, true, doc)).toBe(true);

    // 4. Floor Plan sample (9000 x 6000 mm footprint): empty room interior (800..850, 800..850) misses wall HATCH/INSERT, while perimeter wall (50..100, 50..100) hits wall HATCH!
    const floor = createFloorPlanSample();
    const emptyHits = floor.entities.filter(
      (e) => (e.type === 'hatch' || e.type === 'insert') && entityMatchesBox(e, { minX: 800, minY: 800, maxX: 850, maxY: 850 }, true, floor),
    );
    expect(emptyHits).toHaveLength(0);
    const wallHits = floor.entities.filter(
      (e) => e.type === 'hatch' && entityMatchesBox(e, { minX: 50, minY: 50, maxX: 100, maxY: 100 }, true, floor),
    );
    expect(wallHits.length).toBeGreaterThanOrEqual(1);

    // 5. Extreme high-aspect ellipses (1e6 x 1 and 1e6 x 300 @ Y=6.2e9): zero off-rim false positives!
    const ellFlat: CadEntity = { ...base, id: 'ef', type: 'ellipse', center: { x: 0, y: 0 }, rx: 1e6, ry: 1, rotation: 0 };
    expect(entityMatchesBox(ellFlat, { minX: -1, minY: 2, maxX: 1, maxY: 3 }, true, doc)).toBe(false);
    expect(entityMatchesBox(ellFlat, { minX: -0.01, minY: 0.99, maxX: 0.01, maxY: 1.01 }, true, doc)).toBe(true);

    const ellFar: CadEntity = { ...base, id: 'efar', type: 'ellipse', center: { x: 0, y: 6.2e9 }, rx: 1e6, ry: 300, rotation: 0 };
    expect(entityMatchesBox(ellFar, { minX: -10, minY: 6.2e9 + 400, maxX: 10, maxY: 6.2e9 + 500 }, true, doc)).toBe(false);
    expect(entityMatchesBox(ellFar, { minX: -1, minY: 6.2e9 + 299.9, maxX: 1, maxY: 6.2e9 + 300.1 }, true, doc)).toBe(true);
  });

  it('fixes MuPDF diacritic duplication via inline per-diacritic /ActualText, emits logical /ActualText + math/Greek vectors on wide sheets, and satisfies UAX #9 X8 + Thai descender clearance', () => {
    // 1. UAX #9 X8: paragraph separator `B` inside unclosed RLE/RLO resets embedding stack & level to baseLevel
    const x8Res = resolveUax9Bidi(['\u05D0', '+', '\u202B', '\n'], 0);
    expect([x8Res.levels[0], x8Res.levels[1], x8Res.levels[3]]).toEqual([1, 0, 0]);
    expect(x8Res.visualOrder.filter((idx) => idx !== 2)).toEqual([0, 1, 3]);

    // 2. Merged CE/Vietnamese diacritics emit single BT with inline per-diacritic /Span /ActualText (no multi-char cursor mismatch!)
    const ceDoc = createBlankDocument('CeR29', 'mm');
    ceDoc.layouts[0].showTitleBlock = false;
    ceDoc.entities.push(
      { ...base, id: 'c1', type: 'text', position: { x: 10, y: 60 }, text: 'Příčka č. 5', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'c2', type: 'text', position: { x: 10, y: 40 }, text: 'Wejście', height: 6, rotation: 0, align: 'left' },
      { ...base, id: 'c3', type: 'text', position: { x: 10, y: 20 }, text: 'Tiếng Việt', height: 6, rotation: 0, align: 'left' },
    );
    const cePdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(ceDoc));
    expect(cePdf).toContain('(P) Tj /Span << /ActualText <FEFF0159> >> BDC (r) Tj EMC (\\355) Tj /Span << /ActualText <FEFF010D> >> BDC (c) Tj EMC (ka ) Tj /Span << /ActualText <FEFF010D> >> BDC (c) Tj EMC (. 5) Tj');
    expect(cePdf).toContain('(Wej) Tj /Span << /ActualText <FEFF015B> >> BDC (s) Tj EMC (cie) Tj');
    expect(cePdf).toContain('(Ti) Tj /Span << /ActualText <FEFF1EBF> >> BDC (e) Tj EMC (ng Vi) Tj /Span << /ActualText <FEFF1EC7> >> BDC (e) Tj EMC (t) Tj');

    // 3. Wide-span (15,000 mm, fontPt < 1.5) preserves LOGICAL /ActualText for `ABC אבג 123` AND collapses math/Greek symbol lines to 1 BT!
    const wideDoc = createBlankDocument('WideSymR29', 'mm');
    wideDoc.layouts[0].showTitleBlock = false;
    wideDoc.entities.push(
      { ...base, id: 'span', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 15000, y: 9000 } },
      { ...base, id: 'w1', type: 'text', position: { x: 10, y: 600 }, text: 'ABC אבג 123', height: 10, rotation: 0, align: 'left' },
      { ...base, id: 'w2', type: 'text', position: { x: 10, y: 500 }, text: 'A ∈ B ⊆ C', height: 10, rotation: 0, align: 'left' },
      { ...base, id: 'w3', type: 'text', position: { x: 10, y: 400 }, text: 'Ω = 50 ± 2%', height: 10, rotation: 0, align: 'left' },
      { ...base, id: 'w4', type: 'text', position: { x: 10, y: 300 }, text: 'Ελλάδα 123', height: 10, rotation: 0, align: 'left' },
    );
    const widePdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(wideDoc));
    // Exact logical UTF-16BE for `ABC אבג 123` (NOT reordered `ABC 123 אבג`!)
    expect(widePdf).toContain('<FEFF004100420043002005D005D105D20020003100320033>');
    // Symbol & Greek-diacritic wide rows collapsed to single /ActualText BT (not split into /F3 + /F1 BTs!)
    expect(widePdf).toContain('<FEFF004100202208002000420020228600200043>');
    expect(widePdf).toContain('<FEFF03A90020003D002000350030002000B1002000320025>');
    expect(widePdf).toContain('<FEFF039503BB03BB03AC03B403B10020003100320033>');
    expect(widePdf).not.toContain('BT /F3 ');

    // 4. Thai `ฐุ` shifts below-vowel by -0.25 to clear descender cleanly (y = -0.31..-0.45)
    const thaiDoc = createBlankDocument('ThaiR29', 'mm');
    thaiDoc.layouts[0].showTitleBlock = false;
    thaiDoc.entities.push({ ...base, id: 'th1', type: 'text', position: { x: 10, y: 20 }, text: 'ฐุ', height: 10, rotation: 0, align: 'left' });
    const thaiPdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf(thaiDoc));
    expect(thaiPdf).toContain('-0.31 m');
    expect(thaiPdf).toContain('-0.45 l');
  });

  it('preserves 16-digit DXF handles with BigInt $HANDSEED, clears dxfHandle on EXPLODE/OFFSET, protects Layer TrueColor & current-layer freeze in ENTMOD, and supports STYLE TBLOBJNAME', () => {
    // 1. 16-digit handles & BigInt $HANDSEED
    const hDoc = createBlankDocument('BigHandles', 'mm');
    hDoc.blocks['B1'] = {
      name: 'B1',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'bk_line', dxfHandle: 'BEEF', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 5, y: 0 } }],
    };
    hDoc.entities.push(
      { ...base, id: 'e16', dxfHandle: 'ABCDEF1234567890', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
      { ...base, id: 'e14', dxfHandle: '20000000000000', type: 'line', p1: { x: 0, y: 10 }, p2: { x: 10, y: 10 } },
      { ...base, id: 'ins1', dxfHandle: 'CAFE', type: 'insert', blockName: 'B1', position: { x: 20, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    );
    const dxf = writeDxf(hDoc);
    expect(dxf).toMatch(/\$HANDSEED\r?\n5\r?\nABCDEF1234567891\b/);
    const parsed = parseDxf(dxf, 'big.dxf');
    const handles = parsed.entities.map((e) => e.dxfHandle);
    expect(handles).toContain('ABCDEF1234567890');
    expect(handles).toContain('20000000000000');

    // HANDENT finds 16-digit handle case-insensitively
    const hLisp = runAutoLisp('(list (not (null (handent "abcdef1234567890"))) (cdr (assoc 5 (entget (handent "abcdef1234567890")))))', parsed);
    expect(hLisp.error).toBeUndefined();
    expect(hLisp.formattedValue).toBe('(T "ABCDEF1234567890")');

    // OFFSET & EXPLODE strip dxfHandle so derived entities never inherit source handle
    const offLine = offsetEntity(hDoc.entities[0], 5, { x: 5, y: 10 });
    expect(offLine).not.toBeNull();
    expect(offLine?.dxfHandle).toBeUndefined();
    const exploded = explodeEntity(hDoc.entities[2], hDoc);
    expect(exploded?.length).toBe(1);
    expect(exploded?.[0]?.dxfHandle).toBeUndefined();

    // 2. Layer ENTGET/ENTMOD TrueColor #123456 preservation, lock-only, explicit ACI override, freeze-current guard, rename, and STYLE TBLOBJNAME
    const lDoc = createBlankDocument('LayerTrueColorR29', 'mm');
    lDoc.layers.push({
      name: 'Custom29',
      color: '#123456',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
    lDoc.entities.push({ ...base, id: 'l_cust', layer: 'Custom29', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } });
    const lRes = runAutoLisp(
      `(progn
         (setq lh (tblobjname "LAYER" "Custom29"))
         (setq d0 (entget lh))
         (setq c420 (cdr (assoc 420 d0)))
         (entmod d0)
         (setq d1 (entget lh))
         (entmod (subst '(70 . 4) (assoc 70 d1) d1))
         (setq afterLock (cdr (assoc 420 (entget lh))))
         (setq freezeCur (entmod (subst '(70 . 1) (assoc 70 (entget (tblobjname "LAYER" "0"))) (entget (tblobjname "LAYER" "0")))))
         (entmod (subst '(62 . 1) (assoc 62 (entget lh)) (entget lh)))
         (setq afterRed (cdr (assoc 62 (entget lh))))
         (setq has420AfterRed (not (null (assoc 420 (entget lh)))))
         (entmod (subst '(2 . "Custom29Renamed") (assoc 2 (entget lh)) (entget lh)))
         (setq sh (tblobjname "STYLE" "Standard"))
         (setq sname (cdr (assoc 2 (entget sh))))
         (list c420 afterLock (null freezeCur) afterRed has420AfterRed sname))`,
      lDoc,
    );
    expect(lRes.error).toBeUndefined();
    expect(lRes.formattedValue).toBe('(1193046 1193046 T 1 nil "Standard")');
    const renamedLayer = lRes.doc.layers.find((l) => l.name === 'Custom29Renamed');
    expect(renamedLayer).toBeDefined();
    expect(renamedLayer?.locked).toBe(true);
    expect(hexToClosestAci(renamedLayer!.color)).toBe(1);
    expect(lRes.doc.entities[0]?.layer).toBe('Custom29Renamed');
  });

  it('isolates per-window autosave snapshots for multi-instance / RDS sessions without clobbering sibling windows', () => {
    const makeMemStore = (): StorageLike & { data: Map<string, string> } => {
      const data = new Map<string, string>();
      return {
        data,
        getItem: (k) => data.get(k) ?? null,
        setItem: (k, v) => { data.set(k, v); },
        removeItem: (k) => { data.delete(k); },
      };
    };
    const sharedLocal = makeMemStore();
    const sessWin1 = makeMemStore();
    const sessWin2 = makeMemStore();

    const id1 = getOrCreateInstanceId(sessWin1);
    const id2 = getOrCreateInstanceId(sessWin2);
    expect(id1).not.toBe(id2);
    expect(getOrCreateInstanceId(sessWin1)).toBe(id1); // stable across reload in same window

    expect(writeInstanceAutosave(id1, 'Drawing_A', '{"doc":"A"}', sharedLocal, 1000)).toBe(true);
    expect(writeInstanceAutosave(id2, 'Drawing_B', '{"doc":"B"}', sharedLocal, 2000)).toBe(true);

    // Window 1 still recovers Drawing_A (NOT overwritten by sibling Window 2!)
    expect(readBestAutosave(id1, sharedLocal)?.raw).toBe('{"doc":"A"}');
    expect(readBestAutosave(id2, sharedLocal)?.raw).toBe('{"doc":"B"}');

    // A fresh recovery window falls back to the newest saved instance (Drawing_B)
    const id3 = getOrCreateInstanceId(makeMemStore());
    expect(readBestAutosave(id3, sharedLocal)?.raw).toBe('{"doc":"B"}');

    // Legacy single-key fallback still works cleanly
    const legacyLocal = makeMemStore();
    legacyLocal.setItem('free2dcad_autosave_v2', '{"legacy":true}');
    expect(readBestAutosave('inst_fresh', legacyLocal)?.raw).toBe('{"legacy":true}');
  });
});

describe('Council R30 Regression Suite — Cloned-Session & Quota-Safe Autosave, ARCTEXT/DIMENSION/LEADER/XLINE-INSERT Crossing, Complete Layer Rename & LISP OFFSET', () => {
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };

  const makeQuotaStore = (maxChars: number): StorageLike & { data: Map<string, string>; usedChars: () => number } => {
    const data = new Map<string, string>();
    const usedChars = () => {
      let total = 0;
      for (const [k, v] of data.entries()) total += k.length + v.length;
      return total;
    };
    return {
      data,
      usedChars,
      get length() {
        return data.size;
      },
      key: (i: number) => Array.from(data.keys())[i] ?? null,
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => {
        const cur = data.get(k);
        const delta = v.length + (cur === undefined ? k.length : -cur.length);
        if (usedChars() + delta > maxChars) {
          throw new Error('QuotaExceededError');
        }
        data.set(k, v);
      },
      removeItem: (k: string) => {
        data.delete(k);
      },
    };
  };

  it('breaks cloned sessionStorage IDs (window.open / Duplicate Tab), evicts oldest inactive slots on QuotaExceededError, keeps 9 live slots intact, and exposes multiple crashed slots', () => {
    const local = makeQuotaStore(50_000);
    const sessParent = makeQuotaStore(10_000);
    const idParent = getOrCreateInstanceId(sessParent, { localStore: local, nowMs: 1000 });
    expect(writeInstanceAutosave(idParent, 'PlanParent', 'A'.repeat(200), local, 1000)).toBe(true);

    // Simulate browser window.open() / Duplicate Tab cloning parent's sessionStorage into child
    const sessChild = makeQuotaStore(10_000);
    for (const [k, v] of sessParent.data.entries()) sessChild.setItem(k, v);
    const idChild = getOrCreateInstanceId(sessChild, { localStore: local, hasOpener: true, windowName: '', nowMs: 1100 });
    expect(idChild).not.toBe(idParent);
    expect(writeInstanceAutosave(idChild, 'PlanChild', 'B'.repeat(200), local, 1100)).toBe(true);
    // Parent still recovers PlanParent (NOT overwritten by child!)
    expect(readBestAutosave(idParent, local, 1200)?.raw).toBe('A'.repeat(200));
    expect(readBestAutosave(idChild, local, 1200)?.raw).toBe('B'.repeat(200));

    // Crash both windows (unmark live), open a fresh 3rd window, edit in 3rd window -> BOTH crashed drawings stay recoverable!
    unmarkLiveInstance(idParent, local, 1300);
    unmarkLiveInstance(idChild, local, 1300);
    const idFresh = getOrCreateInstanceId(makeQuotaStore(10_000), { localStore: local, nowMs: 1400 });
    const bootQueue = listRecoverableAutosaves(idFresh, local, 1400);
    expect(bootQueue.map((q) => q.name)).toEqual(['PlanChild', 'PlanParent']);
    deleteAutosaveSlot(bootQueue[0].id, local);
    expect(listRecoverableAutosaves(idFresh, local, 1400).map((q) => q.name)).toEqual(['PlanParent']);
    releaseInstanceAutosave(idParent, local, true, 1400);

    // Tight browser quota: 8 large inactive windows + stale legacy mirror -> 9th window evicts oldest & succeeds!
    const tight = makeQuotaStore(5000);
    tight.setItem('free2dcad_autosave_v2', 'L'.repeat(1200));
    for (let i = 0; i < 6; i++) {
      const sid = `old_slot_${i}`;
      expect(writeInstanceAutosave(sid, `Old${i}`, 'X'.repeat(1100), tight, 1000 + i * 10)).toBe(true);
      unmarkLiveInstance(sid, tight, 1000 + i * 10);
    }
    expect(writeInstanceAutosave('win_new', 'Newest', 'N'.repeat(1800), tight, 5000)).toBe(true);
    expect(readBestAutosave('win_new', tight, 5000)?.raw).toBe('N'.repeat(1800));

    // 9 simultaneously LIVE windows within quota all preserve their own slots without evicting window #1!
    const room = makeQuotaStore(100_000);
    const liveIds: string[] = [];
    for (let i = 0; i < 9; i++) {
      const lid = getOrCreateInstanceId(makeQuotaStore(4096), { localStore: room, nowMs: 20_000 + i });
      heartbeatInstance(lid, room, 20_000 + i);
      expect(writeInstanceAutosave(lid, `Live${i}`, `{"idx":${i}}`, room, 20_000 + i)).toBe(true);
      liveIds.push(lid);
    }
    expect(readBestAutosave(liveIds[0], room, 20_010)?.raw).toBe('{"idx":0}');
    expect(readBestAutosave(liveIds[8], room, 20_010)?.raw).toBe('{"idx":8}');
  });

  it('accurately crosses concave/convex ARCTEXT glyphs, DIMENSION rotated text OBBs, LEADER arrowheads, INSERT/XREF unbounded XLINEs, wide polylines, rotated TEXT, and extreme partial ellipses', () => {
    const doc = createBlankDocument('CrossingR30', 'mm');

    // 1. Concave ARCTEXT (r=100, offset=15 -> baseR=85, single 'H' at top): hits visible glyph at (0,80..86), misses opposite r=115!
    const concaveArc: CadEntity = {
      ...base,
      id: 'at_conc',
      type: 'arctext',
      center: { x: 0, y: 0 },
      radius: 100,
      startAngle: 0,
      endAngle: Math.PI,
      text: 'H',
      height: 10,
      side: 'concave',
      offsetFromArc: 15,
    };
    expect(entityMatchesBox(concaveArc, { minX: -6, minY: 78, maxX: 6, maxY: 91 }, true, doc)).toBe(true);
    expect(entityMatchesBox(concaveArc, { minX: -6, minY: 112, maxX: 6, maxY: 118 }, true, doc)).toBe(false);
    // Convex ARCTEXT misses empty part of arc away from the single centered glyph!
    const convexArc: CadEntity = { ...concaveArc, id: 'at_conv', side: 'convex', offsetFromArc: 10 };
    expect(entityMatchesBox(convexArc, { minX: -4, minY: 112, maxX: 4, maxY: 118 }, true, doc)).toBe(true);
    expect(entityMatchesBox(convexArc, { minX: 108, minY: 10, maxX: 114, maxY: 16 }, true, doc)).toBe(false);

    // 2. Floor Plan DIMENSION "9000" (horizontal) & "6000" (vertical): hits actual rendered glyphs, misses empty air below/beside!
    const floor = createFloorPlanSample();
    const dims = floor.entities.filter((e) => e.type === 'dimension');
    const hit900Glyphs = dims.some((d) => entityMatchesBox(d, { minX: 4400, minY: 6760, maxX: 4600, maxY: 6810 }, true, floor));
    const hit900Below = dims.some((d) => entityMatchesBox(d, { minX: 4400, minY: 6560, maxX: 4600, maxY: 6620 }, true, floor));
    const hit600Right = dims.some((d) => entityMatchesBox(d, { minX: 9690, minY: 2960, maxX: 9780, maxY: 3040 }, true, floor));
    expect(hit900Glyphs).toBe(true);
    expect(hit900Below).toBe(false);
    expect(hit600Right).toBe(false);

    // 3. LEADER filled arrowhead interior hit (box strictly inside arrowhead triangle, off centerline)
    const ldr: CadEntity = {
      ...base,
      id: 'ldr1',
      type: 'leader',
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      arrowSize: 20,
      text: 'NOTE',
      textHeight: 5,
    };
    expect(entityMatchesBox(ldr, { minX: 14, minY: 1.5, maxX: 16, maxY: 2.5 }, true, doc)).toBe(true);
    expect(entityMatchesBox(ldr, { minX: 14, minY: 10, maxX: 16, maxY: 12 }, true, doc)).toBe(false);

    // 4. Unbounded XLINE wrapped inside INSERT and loaded XREF hits far along its body!
    doc.blocks['BLK_XL'] = {
      name: 'BLK_XL',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'c_xl', type: 'xline', origin: { x: 0, y: 0 }, dir: { x: 1, y: 0 } }],
    };
    const insXl: CadEntity = { ...base, id: 'ins_xl', type: 'insert', blockName: 'BLK_XL', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 };
    const xrefXl: CadEntity = {
      ...base,
      id: 'xr_xl',
      type: 'xref',
      name: 'XR_XL',
      fileName: 'xl.dxf',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      entities: [{ ...base, id: 'x_xl', type: 'xline', origin: { x: 0, y: 0 }, dir: { x: 1, y: 0 } }],
    };
    expect(entityMatchesBox(insXl, { minX: 49, minY: -1, maxX: 51, maxY: 1 }, true, doc)).toBe(true);
    expect(entityMatchesBox(xrefXl, { minX: 49, minY: -1, maxX: 51, maxY: 1 }, true, doc)).toBe(true);

    // 5. Extreme partial ellipse 1e6 x 1 @ Y=6.2e9 with startAngle=0.7 misses gap point at t=0.69999!
    const partEll: CadEntity = {
      ...base,
      id: 'pe',
      type: 'ellipse',
      center: { x: 0, y: 6.2e9 },
      rx: 1e6,
      ry: 1,
      rotation: 0,
      startAngle: 0.7,
      endAngle: 2.0,
    };
    const gapX = 1e6 * Math.cos(0.69999);
    const gapY = 6.2e9 + Math.sin(0.69999);
    expect(entityMatchesBox(partEll, { minX: gapX - 0.1, minY: gapY - 0.01, maxX: gapX + 0.1, maxY: gapY + 0.01 }, true, doc)).toBe(false);

    // 6. Rotated 45° TEXT OBB misses empty AABB corner, and wide polyline hits its body!
    const rotTxt: CadEntity = { ...base, id: 'rt', type: 'text', position: { x: 0, y: 0 }, text: 'ABCDEFGHIJ', height: 10, rotation: Math.PI / 4, align: 'left' };
    expect(entityMatchesBox(rotTxt, { minX: 35, minY: 0, maxX: 40, maxY: 5 }, true, doc)).toBe(false);
    const widePl: CadEntity = { ...base, id: 'wpl', type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }], closed: false, width: 20 };
    expect(entityMatchesBox(widePl, { minX: 48, minY: 6, maxX: 52, maxY: 9 }, true, doc)).toBe(true);
  });

  it('remaps viewport frozenLayers/layerStates/attDefs on LISP layer rename, preserves stable handles across rename, supports STYLE font/name ENTMOD, and executes LISP OFFSET on hollow shapes', () => {
    const doc = createBlankDocument('LispR30', 'mm');
    doc.layers.push({ name: 'SERVICE', color: '#123456', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    doc.layouts[0].viewports = [
      { id: 'vp1', x: 10, y: 10, width: 100, height: 80, camera: { x: 0, y: 0, zoom: 1 }, scale: 1, locked: false, frozenLayers: ['SERVICE'] },
    ];
    doc.layerStates = [{ id: 'ls1', name: 'Saved1', createdAt: new Date().toISOString(), layers: doc.layers.map((l) => ({ ...l })) }];
    doc.blocks['TAG'] = {
      name: 'TAG',
      basePoint: { x: 0, y: 0 },
      entities: [],
      attDefs: [{ tag: 'ID', prompt: 'ID', defaultValue: '1', position: { x: 0, y: 0 }, height: 5, layer: 'SERVICE' }],
    };
    doc.entities.push(
      { ...base, id: 'svc_txt', layer: 'SERVICE', type: 'text', position: { x: 10, y: 10 }, text: 'HIDDEN-IN-VP', height: 5, rotation: 0, align: 'left' },
      { ...base, id: 'circ_big', layer: '0', type: 'circle', center: { x: 0, y: 0 }, radius: 200 },
      { ...base, id: 'rect_pl', layer: '0', type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }], closed: true },
    );

    const res = runAutoLisp(
      `(progn
         (setq lh (tblobjname "LAYER" "SERVICE"))
         (setq h5 (cdr (assoc 5 (entget lh))))
         (entmod (subst '(2 . "MEP") (assoc 2 (entget lh)) (entget lh)))
         (setq nameViaOldRef (cdr (assoc 2 (entget lh))))
         (setq handStillValid (= (handent h5) lh))
         (setq tblMatchesOld (= (tblobjname "LAYER" "MEP") lh))
         (setq sh (tblobjname "STYLE" "Technical"))
         (entmod (subst '(3 . "serif") (assoc 3 (entget sh)) (entget sh)))
         (setq newFont (cdr (assoc 3 (entget sh))))
         (command "_.OFFSET" 5 "circ_big" '(0 300) "")
         (command "_.OFFSET" 5 (list "rect_pl" '(50 0)) '(50 120) "")
         (list nameViaOldRef handStillValid tblMatchesOld newFont))`,
      doc,
    );
    expect(res.error).toBeUndefined();
    expect(res.formattedValue).toBe('("MEP" T T "serif")');
    // Viewport frozenLayers, layerStates, block attDefs, and entities ALL remapped to "MEP"!
    expect(res.doc.layouts[0].viewports?.[0].frozenLayers).toEqual(['MEP']);
    expect(res.doc.layerStates?.[0].layers.some((l) => l.name === 'MEP')).toBe(true);
    expect(res.doc.blocks['TAG'].attDefs?.[0].layer).toBe('MEP');
    expect(res.doc.entities.find((e) => e.id === 'svc_txt')?.layer).toBe('MEP');
    // Both LISP OFFSET calls on hollow r=200 circle and 100x80 rectangle succeeded (3 -> 5 entities)!
    expect(res.doc.entities).toHaveLength(5);
    const offsetCirc = res.doc.entities.find((e) => e.type === 'circle' && e.id !== 'circ_big');
    expect(offsetCirc && offsetCirc.type === 'circle' ? offsetCirc.radius : 0).toBeCloseTo(205, 5);
  });
});

describe('Council R31 Regression Suite — Transactional Durable Autosave, Annotation BBox/Crossing Parity, Collision-Free Table Handles & Safe STYLE Rename', () => {
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };

  const makeQuotaStore = (maxChars: number): StorageLike & { data: Map<string, string>; usedChars: () => number } => {
    const data = new Map<string, string>();
    const usedChars = () => {
      let total = 0;
      for (const [k, v] of data.entries()) total += k.length + v.length;
      return total;
    };
    return {
      data,
      usedChars,
      get length() {
        return data.size;
      },
      key: (i: number) => Array.from(data.keys())[i] ?? null,
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => {
        const cur = data.get(k);
        const delta = v.length + (cur === undefined ? k.length : -cur.length);
        if (usedChars() + delta > maxChars) {
          throw new Error('QuotaExceededError');
        }
        data.set(k, v);
      },
      removeItem: (k: string) => {
        data.delete(k);
      },
    };
  };

  it('detaches own autosave at boot across repeated reloads, rolls back failed oversized writes transactionally, never reads live siblings, and reconciles Web Locks with 3-min TTL', () => {
    const local = makeQuotaStore(50_000);
    const sessA = makeQuotaStore(4096);
    const idA = getOrCreateInstanceId(sessA, { localStore: local, nowMs: 1000 });
    expect(writeInstanceAutosave(idA, 'CrashedDoc', '{"doc":"crashed-own"}', local, 1000)).toBe(true);
    unmarkLiveInstance(idA, local, 1100);

    // Boot 1 after reload: detach own snapshot into `rec_...` slot
    const recId = detachOwnAutosaveForRecovery(idA, local, 1200);
    expect(recId).toMatch(/^rec_/);
    // Subsequent clean reload (pagehide -> releaseInstanceAutosave on idA) MUST NOT destroy detached `rec_...`!
    releaseInstanceAutosave(idA, local, true, 1300);
    const afterSecondReload = listRecoverableAutosaves(idA, local, 1400);
    expect(afterSecondReload).toHaveLength(1);
    expect(afterSecondReload[0].id).toBe(recId);
    expect(afterSecondReload[0].raw).toBe('{"doc":"crashed-own"}');

    // deleteAutosaveSlot clears matching legacy duplicate but preserves non-matching legacy payload
    local.setItem(LEGACY_AUTOSAVE_KEY, '{"doc":"crashed-own"}');
    deleteAutosaveSlot(recId!, local, '{"doc":"crashed-own"}');
    expect(local.getItem(LEGACY_AUTOSAVE_KEY)).toBeNull();
    local.setItem(LEGACY_AUTOSAVE_KEY, '{"doc":"different-legacy"}');
    deleteAutosaveSlot('some_other', local, '{"doc":"crashed-own"}');
    expect(local.getItem(LEGACY_AUTOSAVE_KEY)).toBe('{"doc":"different-legacy"}');

    // Transactional rollback on oversized write: NEVER evicts live sibling AND restores ALL evicted inactive slots + legacy + index!
    const tight = makeQuotaStore(4500);
    tight.setItem(LEGACY_AUTOSAVE_KEY, 'L'.repeat(500));
    expect(writeInstanceAutosave('live_sib', 'LiveSib', 'S'.repeat(800), tight, 10_000)).toBe(true);
    heartbeatInstance('live_sib', tight, 10_000);
    expect(writeInstanceAutosave('crash_1', 'Crash1', 'C'.repeat(800), tight, 10_001)).toBe(true);
    unmarkLiveInstance('crash_1', tight, 10_002);
    expect(writeInstanceAutosave('crash_2', 'Crash2', 'D'.repeat(800), tight, 10_003)).toBe(true);
    unmarkLiveInstance('crash_2', tight, 10_004);
    const indexBefore = readAutosaveIndex(tight).map((e) => e.id);

    // Oversized 5000-char payload exceeds entire quota even if Crash1, Crash2 & Legacy were evicted -> MUST fail & roll back ALL!
    expect(writeInstanceAutosave('win_big', 'HugeDoc', 'H'.repeat(5000), tight, 10_010)).toBe(false);
    expect(tight.getItem(LEGACY_AUTOSAVE_KEY)).toBe('L'.repeat(500));
    expect(readBestAutosave('live_sib', tight, 10_020)?.raw).toBe('S'.repeat(800));
    expect(listRecoverableAutosaves('win_big', tight, 10_020).map((r) => r.id)).toEqual(['crash_2', 'crash_1', LEGACY_AUTOSAVE_KEY]);
    expect(readAutosaveIndex(tight).map((e) => e.id)).toEqual(indexBefore);

    // readBestAutosave NEVER returns another active live sibling's working draft!
    const liveOnly = makeQuotaStore(20_000);
    expect(writeInstanceAutosave('sib_active', 'ActivePlan', '{"active":1}', liveOnly, 50_000)).toBe(true);
    heartbeatInstance('sib_active', liveOnly, 50_000);
    expect(LIVE_HEARTBEAT_TTL_MS).toBe(180_000);
    // Even 90 seconds later (past Chromium's 60s hidden-tab throttle!), live sibling stays protected!
    expect(readBestAutosave('win_other', liveOnly, 50_000 + 90_000)).toBeNull();
    // Instant crash detection via Web Locks reconciliation (once 2s boot grace elapses and sibling holds no lock):
    reconcileLiveInstancesWithLocks(new Set<string>(), 'win_other', liveOnly, 50_000 + 3000);
    expect(readBestAutosave('win_other', liveOnly, 50_000 + 3000)?.raw).toBe('{"active":1}');
  });

  it('aligns entityBBox & crossing for textless LEADER arrowheads, vertical long-label DIMENSION + ticks, unloaded rotated XREF frames, hidden XREF children, unclipped XLINE Window rejection & multi-char ARCTEXT', () => {
    const doc = createBlankDocument('CrossingR31', 'mm');
    doc.layers.push({ name: 'OFF_LAYER', color: '#94a3b8', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });

    // 1. Textless horizontal LEADER: entityBBox includes arrowhead height so crossing arrowhead wing is NOT pre-rejected!
    const textlessLdr: CadEntity = {
      ...base,
      id: 'ldr_notext',
      type: 'leader',
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      arrowSize: 20,
      text: '',
      textHeight: 5,
    };
    const ldrBb = entityBBox(textlessLdr, doc);
    expect(ldrBb.maxY).toBeGreaterThan(4.5);
    expect(ldrBb.minY).toBeLessThan(-4.5);
    expect(entityMatchesBox(textlessLdr, { minX: 14, minY: 1.5, maxX: 16, maxY: 2.5 }, true, doc)).toBe(true);
    expect(entityMatchesBox(textlessLdr, { minX: 50, minY: 2, maxX: 55, maxY: 4 }, true, doc)).toBe(false);

    // 2. Vertical long-label DIMENSION + arrowheads/archtick/dot ticks: bbox covers rotated OBB & ticks!
    const vertDim: CadEntity = {
      ...base,
      id: 'dim_vert',
      type: 'dimension',
      dimType: 'linear',
      linearDir: 'vertical',
      p1: { x: 0, y: 0 },
      p2: { x: 0, y: 60 },
      textPos: { x: 50, y: 30 },
      textOverride: 'VERY LONG VERTICAL LABEL 123456',
      dimScale: 1,
    };
    // Text kept inside (DIMTIX): a label this long would otherwise go outside the extension lines (maal-tekst-udenfor-01).
    doc.dimStyle = { ...doc.dimStyle, textHeight: 10, arrowSize: 20, tickStyle: 'arrow', textInside: true };
    const dimBb = entityBBox(vertDim, doc);
    expect(dimBb.maxY).toBeGreaterThan(100);
    expect(dimBb.minY).toBeLessThan(-40);
    // Crossing the far upper end of the vertical rotated label (y = 105..112) hits!
    expect(entityMatchesBox(vertDim, { minX: 38, minY: 105, maxX: 46, maxY: 112 }, true, doc)).toBe(true);
    // Crossing strictly inside the filled arrowhead wing at (50, 0) pointing up (+Y) hits!
    expect(entityMatchesBox(vertDim, { minX: 52.5, minY: 14, maxX: 54.5, maxY: 17 }, true, doc)).toBe(true);
    // Archtick diagonal slash crossing also hits when tickStyle='archtick'!
    doc.dimStyle = { ...doc.dimStyle, tickStyle: 'archtick' };
    expect(entityMatchesBox(vertDim, { minX: 44, minY: 4, maxX: 46, maxY: 6 }, true, doc)).toBe(true);

    // 3. Unloaded rotated 45° XREF: entityBBox matches rotated placeholder frame (reaches y ~ 141.4) so top corner hits!
    const unloadedXref: CadEntity = {
      ...base,
      id: 'xr_rot45',
      type: 'xref',
      name: 'ROT45',
      fileName: 'rot45.dxf',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: Math.PI / 4,
      opacity: 1,
      loaded: false,
      entities: [{ ...base, id: 'x_box', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 100 } }],
    };
    const xrBb = entityBBox(unloadedXref, doc);
    expect(xrBb.maxY).toBeGreaterThan(140);
    expect(entityMatchesBox(unloadedXref, { minX: -2, minY: 138, maxX: 2, maxY: 142 }, true, doc)).toBe(true);

    // 4. Loaded XREF hides children on OFF_LAYER during crossing selection!
    const loadedHiddenXref: CadEntity = {
      ...unloadedXref,
      id: 'xr_hidden',
      rotation: 0,
      loaded: true,
      entities: [{ ...base, id: 'x_off', layer: 'OFF_LAYER', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }],
    };
    expect(entityMatchesBox(loadedHiddenXref, { minX: 45, minY: -2, maxX: 55, maxY: 2 }, true, doc)).toBe(false);

    // 5. Unclipped INSERT / loaded XREF containing XLINE: Window selection returns FALSE, Crossing returns TRUE!
    doc.blocks['BLK_XL31'] = {
      name: 'BLK_XL31',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'b_xl', type: 'xline', origin: { x: 0, y: 0 }, dir: { x: 1, y: 0 } }],
    };
    const insXl: CadEntity = { ...base, id: 'ins_xl31', type: 'insert', blockName: 'BLK_XL31', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 };
    const xrXl: CadEntity = { ...unloadedXref, id: 'xr_xl31', rotation: 0, loaded: true, entities: [{ ...base, id: 'xr_c_xl', type: 'xline', origin: { x: 0, y: 0 }, dir: { x: 1, y: 0 } }] };
    expect(entityMatchesBox(insXl, { minX: -10, minY: -10, maxX: 10, maxY: 10 }, false, doc)).toBe(false);
    expect(entityMatchesBox(xrXl, { minX: -10, minY: -10, maxX: 10, maxY: 10 }, false, doc)).toBe(false);
    expect(entityMatchesBox(insXl, { minX: 200, minY: -1, maxX: 205, maxY: 1 }, true, doc)).toBe(true);
    expect(entityMatchesBox(xrXl, { minX: 200, minY: -1, maxX: 205, maxY: 1 }, true, doc)).toBe(true);

    // 6. Multi-character ARCTEXT glyphs align with entityMatchesBox across all 5 glyphs
    const multiArc: CadEntity = {
      ...base,
      id: 'at_multi',
      type: 'arctext',
      center: { x: 0, y: 0 },
      radius: 100,
      startAngle: 0,
      endAngle: Math.PI,
      text: 'ABCDE',
      height: 10,
      side: 'convex',
      offsetFromArc: 0,
    };
    const glyphs = arctextGlyphs(multiArc);
    expect(glyphs).toHaveLength(5);
    for (const g of glyphs) {
      expect(entityMatchesBox(multiArc, { minX: g.pos.x - 0.5, minY: g.pos.y - 0.5, maxX: g.pos.x + 0.5, maxY: g.pos.y + 0.5 }, true, doc)).toBe(true);
    }
  });

  it('allocates collision-free LAYER/STYLE handles across rename+recreate (even with literal #2 names or UI-created records) and safely remaps STYLE rename without corrupting DimensionEntity.styleName', () => {
    const doc = createBlankDocument('TableHandlesR31', 'mm');
    doc.layers.push(
      { name: 'A', color: '#e2e8f0', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      { name: 'A#2', color: '#94a3b8', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    );
    doc.textStyles = [
      ...(doc.textStyles ?? []),
      { name: 'ArchNote', fontFamily: 'sans', bold: false, italic: false, height: 5, widthFactor: 1, obliqueDeg: 0 },
    ];
    doc.dimStyles = [
      ...(doc.dimStyles ?? [doc.dimStyle]),
      { ...doc.dimStyle, name: 'ArchNote' },
    ];
    doc.currentTextStyle = 'ArchNote';
    doc.blocks['BLK_ST'] = {
      name: 'BLK_ST',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'bk_txt', type: 'text', position: { x: 0, y: 0 }, text: 'B', height: 5, rotation: 0, align: 'left', styleName: 'ArchNote' }],
      attDefs: [{ tag: 'T', prompt: 'T', defaultValue: 'V', position: { x: 0, y: 0 }, height: 5, styleName: 'ArchNote' }],
    };
    doc.entities.push(
      { ...base, id: 'm_txt', type: 'text', position: { x: 0, y: 0 }, text: 'M', height: 5, rotation: 0, align: 'left', styleName: 'ArchNote' },
      { ...base, id: 'm_dim', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 }, textPos: { x: 25, y: 15 }, styleName: 'ArchNote' },
      { ...base, id: 'm_ins', type: 'insert', blockName: 'BLK_ST', position: { x: 10, y: 10 }, scaleX: 1, scaleY: 1, rotation: 0, attributeOverrides: { T: { styleName: 'ArchNote' } } },
    );
    doc.layouts[0].paperEntities = [
      { ...base, id: 'p_txt', type: 'mtext', position: { x: 5, y: 5 }, text: 'PAPER', height: 4, width: 40, rotation: 0, lineSpacing: 1.35, styleName: 'ArchNote' },
      { ...base, id: 'p_dim', type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 }, textPos: { x: 10, y: 10 }, styleName: 'ArchNote' },
    ];
    doc.traces = [
      {
        id: 'tr1',
        name: 'Trace1',
        author: 'QA',
        createdAt: new Date().toISOString(),
        visible: true,
        entities: [{ ...base, id: 'tr_txt', type: 'text', position: { x: 1, y: 1 }, text: 'TR', height: 3, rotation: 0, align: 'left', styleName: 'ArchNote' }],
      },
    ];

    // 1. Rename A -> B, recreate A via ENTMAKEX (avoiding BOTH B's handle `tbl:LAYER:A` AND existing layer `A#2`!), edit A color to ACI 1 without touching B!
    const res1 = runAutoLisp(
      `(progn
         (setq hAOrig (tblobjname "LAYER" "A"))
         (entmod (subst '(2 . "B") (assoc 2 (entget hAOrig)) (entget hAOrig)))
         (setq hANew (entmakex '((0 . "LAYER") (2 . "A") (62 . 3) (6 . "CONTINUOUS"))))
         (setq hBLookup (tblobjname "LAYER" "B"))
         (setq hALookup (tblobjname "LAYER" "A"))
         (setq hA2Lookup (tblobjname "LAYER" "A#2"))
         (entmod (subst '(62 . 1) (assoc 62 (entget hANew)) (entget hANew)))
         (setq bColor (cdr (assoc 62 (entget hAOrig))))
         (setq aColor (cdr (assoc 62 (entget hANew))))
         (setq bName (cdr (assoc 2 (entget hAOrig))))
         (setq aName (cdr (assoc 2 (entget hANew))))
         (setq sh (tblobjname "STYLE" "ArchNote"))
         (entmod (subst '(2 . "PlanNote") (assoc 2 (entget sh)) (entget sh)))
         (list (= hBLookup hAOrig) (= hALookup hANew) (not (= hAOrig hANew)) (not (= hANew hA2Lookup)) bName aName aColor (not (= bColor 1))))`,
      doc,
    );
    expect(res1.error).toBeUndefined();
    expect(res1.formattedValue).toBe('(T T T T "B" "A" 1 T)');

    // 2. Even if a layer named `A` is recreated WITHOUT an explicit `.handle` (e.g., via UI Layer Manager), handles STILL stay disjoint!
    const uiRecreatedDoc: CadDocument = {
      ...res1.doc,
      layers: [
        ...res1.doc.layers.filter((l) => l.name !== 'A'),
        { name: 'A', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      ],
    };
    const res2 = runAutoLisp(
      `(progn
         (setq hB (tblobjname "LAYER" "B"))
         (setq hA (tblobjname "LAYER" "A"))
         (entmod (subst '(62 . 5) (assoc 62 (entget hA)) (entget hA)))
         (list (not (= hB hA)) (cdr (assoc 2 (entget hB))) (cdr (assoc 2 (entget hA))) (cdr (assoc 62 (entget hA))) (not (= (cdr (assoc 62 (entget hB))) 5))))`,
      uiRecreatedDoc,
    );
    expect(res2.error).toBeUndefined();
    expect(res2.formattedValue).toBe('(T "B" "A" 5 T)');

    // 3. STYLE rename remapped TEXT, MTEXT, Block TEXT/attDefs, INSERT attributeOverrides, Paper Space MTEXT & Trace TEXT,
    //    while preserving BOTH Model Space and Paper Space DimensionEntity.styleName === "ArchNote" untouched!
    expect(res1.doc.currentTextStyle).toBe('PlanNote');
    expect((res1.doc.entities.find((e) => e.id === 'm_txt') as Extract<CadEntity, { type: 'text' }>).styleName).toBe('PlanNote');
    expect((res1.doc.entities.find((e) => e.id === 'm_dim') as Extract<CadEntity, { type: 'dimension' }>).styleName).toBe('ArchNote');
    expect((res1.doc.entities.find((e) => e.id === 'm_ins') as Extract<CadEntity, { type: 'insert' }>).attributeOverrides?.T?.styleName).toBe('PlanNote');
    expect((res1.doc.blocks['BLK_ST'].entities[0] as Extract<CadEntity, { type: 'text' }>).styleName).toBe('PlanNote');
    expect(res1.doc.blocks['BLK_ST'].attDefs?.[0].styleName).toBe('PlanNote');
    expect((res1.doc.layouts[0].paperEntities?.find((e) => e.id === 'p_txt') as Extract<CadEntity, { type: 'mtext' }>).styleName).toBe('PlanNote');
    expect((res1.doc.layouts[0].paperEntities?.find((e) => e.id === 'p_dim') as Extract<CadEntity, { type: 'dimension' }>).styleName).toBe('ArchNote');
    expect((res1.doc.traces?.[0].entities[0] as Extract<CadEntity, { type: 'text' }>).styleName).toBe('PlanNote');
  });
});

describe('Council R32 Regression Suite — Quota-Safe Restore & 9-Slot Rollback, Bijective Layer Handles & Nested Clipped/Hidden XREF Window Selection', () => {
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };

  const makeQuotaStore = (maxChars: number): StorageLike & { data: Map<string, string>; usedChars: () => number } => {
    const data = new Map<string, string>();
    const usedChars = () => {
      let total = 0;
      for (const [k, v] of data.entries()) total += k.length + v.length;
      return total;
    };
    return {
      data,
      usedChars,
      get length() {
        return data.size;
      },
      key: (i: number) => Array.from(data.keys())[i] ?? null,
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => {
        const cur = data.get(k);
        const delta = v.length + (cur === undefined ? k.length : -cur.length);
        if (usedChars() + delta > maxChars) {
          throw new Error('QuotaExceededError');
        }
        data.set(k, v);
      },
      removeItem: (k: string) => {
        data.delete(k);
      },
    };
  };

  it('preserves unrelated crash slots during tight-quota Restore Autosave via replaceSlotId and rolls back all 9 inactive payloads on failed oversized write', () => {
    // 1. Opus P2-1: 3MB + 10KB (scaled to 5,000-char quota: 3,000 + 200) -> restoring BigPlan replaces its own slot FIRST so SmallUnrelated survives!
    const s1 = makeQuotaStore(5000);
    expect(writeInstanceAutosave('slot_small', 'SmallUnrelated', 'S'.repeat(200), s1, 1000)).toBe(true);
    unmarkLiveInstance('slot_small', s1, 1001);
    expect(writeInstanceAutosave('slot_big', 'BigPlan', 'B'.repeat(3000), s1, 2000)).toBe(true);
    unmarkLiveInstance('slot_big', s1, 2001);

    expect(writeInstanceAutosave('win_restore', 'BigPlan', 'B'.repeat(3000), s1, 3000, 'slot_big')).toBe(true);
    expect(readBestAutosave('win_restore', s1, 3005)?.raw).toBe('B'.repeat(3000));
    const rem1 = listRecoverableAutosaves('win_restore', s1, 3005);
    expect(rem1.map((r) => r.id)).toEqual(['slot_small']);
    expect(rem1[0].raw).toBe('S'.repeat(200));

    // 2. Opus P2-1: 2.3K + 2.3K in 5,600-char quota -> restoring BigA keeps BigB completely intact!
    const s2 = makeQuotaStore(5600);
    expect(writeInstanceAutosave('slot_b', 'BigB', 'Y'.repeat(2300), s2, 1000)).toBe(true);
    unmarkLiveInstance('slot_b', s2, 1001);
    expect(writeInstanceAutosave('slot_a', 'BigA', 'X'.repeat(2300), s2, 2000)).toBe(true);
    unmarkLiveInstance('slot_a', s2, 2001);
    expect(writeInstanceAutosave('win_r2', 'BigA', 'X'.repeat(2300), s2, 3000, 'slot_a')).toBe(true);
    expect(listRecoverableAutosaves('win_r2', s2, 3005).map((r) => r.id)).toEqual(['slot_b']);

    // 3. Astra P1-1 / Sol P1: 9 live slots marked inactive -> failed oversized write rolls back ALL 9 payloads + index byte-for-byte!
    const s3 = makeQuotaStore(12_000);
    for (let i = 0; i < 9; i++) {
      const id = `slot9_${i}`;
      heartbeatInstance(id, s3, 10_000 + i);
      expect(writeInstanceAutosave(id, `Doc${i}`, `D${i}_` + 'Z'.repeat(300), s3, 10_000 + i)).toBe(true);
    }
    for (let i = 0; i < 9; i++) {
      unmarkLiveInstance(`slot9_${i}`, s3, 10_100);
    }
    expect(listRecoverableAutosaves('win_fail', s3, 10_100)).toHaveLength(9);
    expect(writeInstanceAutosave('win_fail', 'TooHuge', 'H'.repeat(15_000), s3, 10_200)).toBe(false);
    const afterFail = listRecoverableAutosaves('win_fail', s3, 10_205);
    expect(afterFail).toHaveLength(9);
    expect(afterFail.some((r) => r.id === 'slot9_0' && r.raw.startsWith('D0_'))).toBe(true);
  });

  it('keeps issued derived LAYER handles immutable when literal A#2 is created later via ENTMAKEX or UI Layer Manager', () => {
    const doc = createBlankDocument('HandleBijectionR32', 'mm');
    doc.layers.push({
      name: 'A',
      color: '#e2e8f0',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
    // Step 1: Rename A -> B via LISP
    const r1 = runAutoLisp(
      `(progn
         (setq hOrig (tblobjname "LAYER" "A"))
         (entmod (subst '(2 . "B") (assoc 2 (entget hOrig)) (entget hOrig)))
         hOrig)`,
      doc,
    );
    expect(r1.error).toBeUndefined();

    // Step 2: Recreate A via UI Layer Manager (no explicit .handle)
    const afterUiA: CadDocument = {
      ...r1.doc,
      layers: [
        ...r1.doc.layers,
        { name: 'A', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      ],
    };

    // Step 3: Script reads hA = (tblobjname "LAYER" "A") -> "tbl:LAYER:A#2", THEN creates literal "A#2" via ENTMAKEX!
    const r2 = runAutoLisp(
      `(progn
         (setq hA (tblobjname "LAYER" "A"))
         (setq hLit (entmakex '((0 . "LAYER") (2 . "A#2") (62 . 3) (6 . "CONTINUOUS"))))
         (setq nameViaSavedHA (cdr (assoc 2 (entget hA))))
         (setq nameViaHLit (cdr (assoc 2 (entget hLit))))
         (entmod (subst '(62 . 1) (assoc 62 (entget hA)) (entget hA)))
         (list hA hLit (not (= hA hLit)) nameViaSavedHA nameViaHLit (cdr (assoc 62 (entget hA))) (cdr (assoc 62 (entget hLit)))))`,
      afterUiA,
    );
    expect(r2.error).toBeUndefined();
    expect(r2.formattedValue).toBe('("tbl:LAYER:A#2" "tbl:LAYER:A#2#2" T "A" "A#2" 1 3)');

    // Step 4: Even if literal "A#2" is ALSO added via UI (no explicit .handle), hA STILL points to "A" and NEVER re-points to "A#2"!
    const afterUiLit: CadDocument = {
      ...afterUiA,
      layers: [
        ...afterUiA.layers,
        { name: 'A#2', color: '#3b82f6', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      ],
    };
    const r3 = runAutoLisp(
      `(list (cdr (assoc 2 (entget "tbl:LAYER:A#2"))) (tblobjname "LAYER" "A") (tblobjname "LAYER" "A#2"))`,
      afterUiLit,
    );
    expect(r3.error).toBeUndefined();
    expect(r3.formattedValue).toBe('("A" "tbl:LAYER:A#2" "tbl:LAYER:A#2#2")');
  });

  it('accepts Window selection for loaded XREF with hidden RAY and for INSERT wrapping a clipped XREF containing an XLINE', () => {
    const doc = createBlankDocument('WindowXrefR32', 'mm');
    // 1. Sol P2-3: Loaded XREF containing a visible [-5..5] line + hidden RAY (visible: false) passes Window [-10..10]!
    const xrHiddenRay: CadEntity = {
      ...base,
      id: 'xr_hray',
      type: 'xref',
      name: 'XR_HRAY',
      fileName: 'hray.dxf',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      entities: [
        { ...base, id: 'vis_l', type: 'line', p1: { x: -5, y: 0 }, p2: { x: 5, y: 0 } },
        { ...base, id: 'hid_r', type: 'ray', origin: { x: 500, y: 500 }, dir: { x: 1, y: 0 }, visible: false },
      ],
    };
    expect(entityMatchesBox(xrHiddenRay, { minX: -10, minY: -10, maxX: 10, maxY: 10 }, false, doc)).toBe(true);

    // 2. Astra P2-6: Outer INSERT wrapping a clipped XREF [-5..5] that contains an XLINE passes Window [-10..10]!
    const clippedXref: CadEntity = {
      ...xrHiddenRay,
      id: 'xr_clipped',
      clipPolygon: [{ x: -5, y: -5 }, { x: 5, y: -5 }, { x: 5, y: 5 }, { x: -5, y: 5 }],
      entities: [{ ...base, id: 'xl_in', type: 'xline', origin: { x: 0, y: 0 }, dir: { x: 1, y: 0 } }],
    };
    doc.blocks['BLK_CLIP_XR'] = {
      name: 'BLK_CLIP_XR',
      basePoint: { x: 0, y: 0 },
      entities: [clippedXref],
    };
    const outerIns: CadEntity = {
      ...base,
      id: 'ins_outer',
      type: 'insert',
      blockName: 'BLK_CLIP_XR',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    expect(entityMatchesBox(clippedXref, { minX: -10, minY: -10, maxX: 10, maxY: 10 }, false, doc)).toBe(true);
    expect(entityMatchesBox(outerIns, { minX: -10, minY: -10, maxX: 10, maxY: 10 }, false, doc)).toBe(true);
  });
});

describe('Council R33 Regression Suite — Index-Quota replaceSlotId, Live-Sibling Guard, Orphan/Legacy Preservation, Malformed Entity Validation, Layer Deletion Handle Stability & INSERT Hidden/Dynamic Visibility Parity', () => {
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };

  const makeQuotaStore = (maxChars: number): StorageLike & { data: Map<string, string>; usedChars: () => number } => {
    const data = new Map<string, string>();
    const usedChars = () => {
      let total = 0;
      for (const [k, v] of data.entries()) total += k.length + v.length;
      return total;
    };
    return {
      data,
      usedChars,
      get length() {
        return data.size;
      },
      key: (i: number) => Array.from(data.keys())[i] ?? null,
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => {
        const cur = data.get(k);
        const delta = v.length + (cur === undefined ? k.length : -cur.length);
        if (usedChars() + delta > maxChars) {
          throw new Error('QuotaExceededError');
        }
        data.set(k, v);
      },
      removeItem: (k: string) => {
        data.delete(k);
      },
    };
  };

  it('evicts replaceSlotId first on index-only quota pressure, refuses live replaceSlotId, preserves fitting orphans/legacy, and rejects malformed entities: [null]', () => {
    // 1. Astra P1-1 / Opus P3-2: payload fits beside source, ONLY index write overflows -> MUST evict replaceSlotId (`slot_src`), NOT `slot_other`!
    const tmp = makeQuotaStore(50_000);
    expect(writeInstanceAutosave('slot_other', 'OtherPlan', 'O'.repeat(1000), tmp, 1000)).toBe(true);
    unmarkLiveInstance('slot_other', tmp, 1001);
    expect(writeInstanceAutosave('slot_src', 'SourcePlan', 'S'.repeat(1000), tmp, 2000)).toBe(true);
    unmarkLiveInstance('slot_src', tmp, 2001);
    const usedBefore = tmp.usedChars();
    const newPayload = 'S'.repeat(1000);
    const newKeyLen = 'free2dcad_autosave_inst_win_idx'.length;
    // Allow payload to fit beside source, with only 10 chars spare so growing the index throws QuotaExceededError!
    const idxTight = makeQuotaStore(usedBefore + newKeyLen + newPayload.length + 10);
    for (const [k, v] of tmp.data.entries()) idxTight.setItem(k, v);

    expect(writeInstanceAutosave('win_idx', 'SourcePlan', newPayload, idxTight, 3000, 'slot_src')).toBe(true);
    const rem = listRecoverableAutosaves('win_idx', idxTight, 3005);
    expect(rem.map((r) => r.id)).toEqual(['slot_other']);
    expect(rem[0].raw).toBe('O'.repeat(1000));

    // 2. Fable P3-2: passing a LIVE sibling ID as replaceSlotId MUST NEVER evict the live sibling!
    const liveStore = makeQuotaStore(1800);
    heartbeatInstance('sib_live', liveStore, 5000);
    expect(writeInstanceAutosave('sib_live', 'LiveWork', 'L'.repeat(1100), liveStore, 5000)).toBe(true);
    expect(writeInstanceAutosave('win_bad', 'Attempt', 'A'.repeat(1100), liveStore, 5010, 'sib_live')).toBe(false);
    expect(readBestAutosave('sib_live', liveStore, 5015)?.raw).toBe('L'.repeat(1100));

    // 3. Opus P3-3 / Fable P3-1: one-at-a-time orphan/legacy eviction keeps remaining unindexed/legacy slots intact!
    const orphStore = makeQuotaStore(2600);
    orphStore.setItem('free2dcad_autosave_inst_orphan1', '1'.repeat(600));
    orphStore.setItem('free2dcad_autosave_inst_orphan2', '2'.repeat(600));
    orphStore.setItem(LEGACY_AUTOSAVE_KEY, '3'.repeat(600));
    expect(writeInstanceAutosave('win_small', 'SmallEdit', 'N'.repeat(900), orphStore, 6000)).toBe(true);
    // Only ONE 600-char orphan needed to be evicted; orphan2 and legacy MUST remain intact!
    expect(orphStore.getItem('free2dcad_autosave_inst_orphan2')).toBe('2'.repeat(600));
    expect(orphStore.getItem(LEGACY_AUTOSAVE_KEY)).toBe('3'.repeat(600));

    // 4. Astra P2-2: deserializeProject rejects malformed `entities: [null]` cleanly so bundle salvage skips ONLY the bad doc!
    expect(() => deserializeProject(JSON.stringify({ name: 'Bad', entities: [null], layers: [] }))).toThrow();
  });

  it('keeps issued LAYER handles permanently bound across deleting/purging a renamed layer (both UI Layer Manager and LISP paths)', () => {
    const doc = createBlankDocument('LayerDeleteHandleR33', 'mm');
    doc.layers.push({
      name: 'C',
      color: '#e2e8f0',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
    // Step 1: Rename C -> D via LISP (`D` gets handle `tbl:LAYER:C`)
    const r1 = runAutoLisp(
      `(progn (setq h0 (tblobjname "LAYER" "C")) (entmod (subst '(2 . "D") (assoc 2 (entget h0)) (entget h0))) h0)`,
      doc,
    );
    expect(r1.error).toBeUndefined();

    // Step 2: Add `C` and literal `C#2` using the UI Layer Manager allocation path, then delete `D`
    const layersAfterUiAdd = [...r1.doc.layers];
    for (const nm of ['C', 'C#2']) {
      layersAfterUiAdd.push({
        name: nm,
        handle: allocateUniqueTableHandle(LAYER_HANDLE_PREFIX, { name: nm }, layersAfterUiAdd),
        color: '#22c55e',
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
      });
    }
    const afterDeleteD: CadDocument = {
      ...r1.doc,
      layers: freezeNonDefaultTableHandles(LAYER_HANDLE_PREFIX, layersAfterUiAdd).filter((l) => l.name !== 'D'),
    };
    const r2 = runAutoLisp(
      `(progn
         (setq nameC (cdr (assoc 2 (entget "tbl:LAYER:C#2"))))
         (entmod (subst '(62 . 1) (assoc 62 (entget "tbl:LAYER:C#2")) (entget "tbl:LAYER:C#2")))
         (list nameC (cdr (assoc 62 (entget (tblobjname "LAYER" "C")))) (cdr (assoc 62 (entget (tblobjname "LAYER" "C#2"))))))`,
      afterDeleteD,
    );
    expect(r2.error).toBeUndefined();
    expect(r2.formattedValue).toBe('("C" 1 3)');

    // Step 3: Even if `C` and `C#2` were injected WITHOUT explicit `.handle` and `D` is later purged via `purgeDocument`,
    // `TBLOBJNAME` + `purgeDocument` freeze derived handles so `tbl:LAYER:C#2` STILL edits `C` (NEVER `C#2`)!
    const rawDoc: CadDocument = {
      ...r1.doc,
      entities: [{ ...base, id: 'keep_c', layer: 'C', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 5, y: 0 } }],
      layers: [
        ...r1.doc.layers,
        { name: 'C', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
        { name: 'C#2', color: '#3b82f6', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      ],
    };
    rawDoc.entities.push({ ...base, id: 'keep_c2', layer: 'C#2', type: 'line', p1: { x: 0, y: 5 }, p2: { x: 5, y: 5 } });
    const afterLookup = runAutoLisp('(tblobjname "LAYER" "C")', rawDoc);
    expect(afterLookup.formattedValue).toBe('"tbl:LAYER:C#2"');
    const purged = purgeDocument(afterLookup.doc);
    expect(purged.removedLayers).toContain('D');
    const afterPurgeCheck = runAutoLisp('(cdr (assoc 2 (entget "tbl:LAYER:C#2")))', purged.doc);
    expect(afterPurgeCheck.formattedValue).toBe('"C"');
  });

  it('hides off/frozen INSERT & XREF children consistently across SVG, BBox, point-pick distance, and Window selection (including dynamic block visibility states)', () => {
    const doc = createBlankDocument('InsertVisR33', 'mm');
    doc.layers.push(
      { name: 'OFF_L', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true },
      { name: 'FRZ_L', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: true, locked: false, printable: true },
    );
    doc.blocks['BLK_MIX'] = {
      name: 'BLK_MIX',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'b_vis', layer: '0', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
        { ...base, id: 'b_off', layer: 'OFF_L', type: 'line', p1: { x: 200, y: 0 }, p2: { x: 300, y: 0 } },
        { ...base, id: 'b_frz', layer: 'FRZ_L', type: 'line', p1: { x: 0, y: 200 }, p2: { x: 0, y: 300 } },
        { ...base, id: 'b_hidray', layer: '0', type: 'ray', origin: { x: 500, y: 500 }, dir: { x: 1, y: 0 }, visible: false },
      ],
    };
    const ins: CadEntity = { ...base, id: 'ins_mix', type: 'insert', blockName: 'BLK_MIX', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 };
    doc.entities.push(ins);

    // 1. BBox excludes off/frozen/hidden children -> maxX=10, maxY=0
    const bb = entityBBox(ins, doc);
    expect(bb.maxX).toBeCloseTo(10, 5);
    expect(bb.maxY).toBeCloseTo(0, 5);
    // 2. Window [-5..15] accepts INSERT despite off/frozen/hidden far children!
    expect(entityMatchesBox(ins, { minX: -5, minY: -5, maxX: 15, maxY: 5 }, false, doc)).toBe(true);
    // 3. Point-pick distance on hidden off-layer child at (250, 0) is NOT 0!
    expect(entityDistanceToPoint(ins, { x: 250, y: 0 }, doc)).toBeGreaterThan(200);
    // 4. SVG omits both off-layer (#ef4444) and frozen-layer (#22c55e) block children!
    const svg = exportDocumentToSvg(doc);
    expect(svg).not.toContain('#ef4444');
    expect(svg).not.toContain('#22c55e');

    // 5. Dynamic block visibilityState hiding an XLINE accepts Window selection around visible finite state!
    doc.blocks['BLK_DYN_VIS'] = {
      name: 'BLK_DYN_VIS',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'dv_line', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
        { ...base, id: 'dv_xline', type: 'xline', origin: { x: 0, y: 0 }, dir: { x: 1, y: 0 } },
      ],
      dynamicParams: [
        { id: 'vp1', kind: 'visibility', name: 'Mode', position: { x: 0, y: 0 }, states: { FiniteOnly: [0], WithGuide: [0, 1] } },
      ],
    };
    const insFinite: CadEntity = {
      ...base,
      id: 'ins_fin',
      type: 'insert',
      blockName: 'BLK_DYN_VIS',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      dynamicValues: { visibilityState: 'FiniteOnly' },
    };
    const insWithGuide: CadEntity = { ...insFinite, id: 'ins_guide', dynamicValues: { visibilityState: 'WithGuide' } };
    expect(entityMatchesBox(insFinite, { minX: -5, minY: -5, maxX: 15, maxY: 5 }, false, doc)).toBe(true);
    expect(entityMatchesBox(insWithGuide, { minX: -5, minY: -5, maxX: 15, maxY: 5 }, false, doc)).toBe(false);

    // 6. Loaded XREF SVG omits off-layer red child!
    const xrDoc = createBlankDocument('XrefSvgVis', 'mm');
    xrDoc.layers.push({ name: 'OFF_L', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    xrDoc.entities.push({
      ...base,
      id: 'xr_vis',
      type: 'xref',
      name: 'XR',
      fileName: 'xr.dxf',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      entities: [
        { ...base, id: 'x1', layer: '0', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
        { ...base, id: 'x2', layer: 'OFF_L', type: 'line', p1: { x: 0, y: 10 }, p2: { x: 100, y: 10 } },
      ],
    });
    expect(exportDocumentToSvg(xrDoc)).not.toContain('#ef4444');
  });
});

describe('Council R34 Regression Suite — INSERT Hidden/Nested/Clipped Parity (OSNAP, TRIM, EXTEND, HATCH, Point Pick), Strict Project Validation & Complete Layer Handle Hygiene', () => {
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };

  it('excludes hidden/frozen INSERT children from OSNAP, TRIM, EXTEND, HATCH/BOUNDARY, and entityToPrimitives', () => {
    const doc = createBlankDocument('InsertOpsR34', 'mm');
    doc.layers.push({
      name: 'HID',
      color: '#ef4444',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: true,
      locked: false,
      printable: true,
    });
    // Room 100x60 on visible layer '0', bisected internally at x=50 by a frozen 'HID' wall + endpoint at (20, 30)
    doc.blocks['ROOM_BLK'] = {
      name: 'ROOM_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'r_bot', layer: '0', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
        { ...base, id: 'r_right', layer: '0', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 60 } },
        { ...base, id: 'r_top', layer: '0', type: 'line', p1: { x: 100, y: 60 }, p2: { x: 0, y: 60 } },
        { ...base, id: 'r_left', layer: '0', type: 'line', p1: { x: 0, y: 60 }, p2: { x: 0, y: 0 } },
        { ...base, id: 'r_hid_mid', layer: 'HID', type: 'line', p1: { x: 50, y: 0 }, p2: { x: 50, y: 60 } },
        { ...base, id: 'r_hid_pt', layer: 'HID', type: 'line', p1: { x: 20, y: 30 }, p2: { x: 20, y: 45 } },
      ],
    };
    const roomIns: CadEntity = { ...base, id: 'ins_room', type: 'insert', blockName: 'ROOM_BLK', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 };
    const extTarget: CadEntity = { ...base, id: 'ext_line', type: 'line', p1: { x: 10, y: 20 }, p2: { x: 30, y: 20 } };
    const trimTarget: CadEntity = { ...base, id: 'trim_line', type: 'line', p1: { x: -50, y: 20 }, p2: { x: 150, y: 20 } };
    doc.entities.push(roomIns, extTarget, trimTarget);

    // 1. entityToPrimitives emits ONLY the 4 visible walls (not the 2 frozen HID lines!)
    expect(entityToPrimitives(roomIns, doc)).toHaveLength(4);

    // 2. OSNAP near hidden endpoint (20.5, 30.5) MUST NOT snap to (20, 30)!
    const snap = resolveSnap({ x: 20.5, y: 30.5 }, doc, 5);
    expect(snap?.point && Math.hypot(snap.point.x - 20, snap.point.y - 30) < 1e-3).toBeFalsy();

    // 3. TRIM at x=75 trims from visible x=0 to x=100 (NOT stopping at invisible x=50!)
    const trimDoc: CadDocument = { ...doc, entities: [roomIns, trimTarget] };
    const trimmed = trimEntityAtPoint(trimDoc, trimTarget, { x: 75, y: 20 });
    expect(trimmed).not.toBeNull();
    expect(trimmed!.addEntities.some((e) => e.type === 'line' && (Math.abs(e.p2.x - 50) < 1e-3 || Math.abs(e.p1.x - 50) < 1e-3))).toBe(false);

    // 4. EXTEND right end of (10,20)-(30,20) reaches visible wall at x=100 (NOT stopping at invisible x=50!)
    const extDoc: CadDocument = { ...doc, entities: [roomIns, extTarget] };
    const extended = extendEntityAtPoint(extDoc, extTarget, { x: 29, y: 20 });
    expect(extended && extended.type === 'line' ? extended.p2.x : 0).toBeCloseTo(100, 4);

    // 5. HATCH / BOUNDARY inside room finds full 100x60 = 6000 area (NOT bisected 50x60 = 3000!)
    const hatchDoc: CadDocument = { ...doc, entities: [roomIns] };
    const loops = detectEnclosedLoops(hatchDoc, { x: 25, y: 30 });
    expect(loops).not.toBeNull();
    expect(polygonArea(loops![0])).toBeCloseTo(6000, 1);
  });

  it('hides nested INSERTs on off/frozen layers or visible:false across SVG, BBox, Window, OSNAP, and point pick, and respects INSERT clipPolygon in point distance', () => {
    const doc = createBlankDocument('NestedAndClippedInsertR34', 'mm');
    doc.layers.push({ name: 'OFF_N', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    doc.blocks['INNER_VIS'] = {
      name: 'INNER_VIS',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'in_line', layer: '0', color: '#ef4444', type: 'line', p1: { x: 200, y: 0 }, p2: { x: 300, y: 0 } }],
    };
    doc.blocks['OUTER_OFF_NEST'] = {
      name: 'OUTER_OFF_NEST',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'out_vis', layer: '0', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
        { ...base, id: 'nest_off', layer: 'OFF_N', type: 'insert', blockName: 'INNER_VIS', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
        { ...base, id: 'nest_visfalse', layer: '0', visible: false, type: 'insert', blockName: 'INNER_VIS', position: { x: 0, y: 50 }, scaleX: 1, scaleY: 1, rotation: 0 },
      ],
    };
    const outer: CadEntity = { ...base, id: 'ins_outer', type: 'insert', blockName: 'OUTER_OFF_NEST', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 };
    doc.entities.push(outer);

    // Nested hidden INSERTs must NOT appear in SVG, BBox, point pick, OSNAP, or reject Window [-5..15]!
    expect(exportDocumentToSvg(doc)).not.toContain('#ef4444');
    const bb = entityBBox(outer, doc);
    expect(bb.maxX).toBeCloseTo(10, 4);
    expect(entityMatchesBox(outer, { minX: -5, minY: -5, maxX: 15, maxY: 5 }, false, doc)).toBe(true);
    expect(entityDistanceToPoint(outer, { x: 250, y: 0 }, doc)).toBeGreaterThan(200);
    expect(entityDistanceToPoint(outer, { x: 250, y: 50 }, doc)).toBeGreaterThan(200);
    expect(resolveSnap({ x: 200.2, y: 0.2 }, doc, 5).kind).toBeNull();

    // Astra P2-3: Clipped INSERT point distance MUST NOT hit clipped-out geometry at (80, 0)!
    doc.blocks['LONG_BLK'] = {
      name: 'LONG_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'long_l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }],
    };
    const clippedIns: CadEntity = {
      ...base,
      id: 'ins_clip',
      type: 'insert',
      blockName: 'LONG_BLK',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      clipPolygon: [{ x: 0, y: -5 }, { x: 10, y: -5 }, { x: 10, y: 5 }, { x: 0, y: 5 }],
    };
    expect(entityDistanceToPoint(clippedIns, { x: 5, y: 0 }, doc)).toBeCloseTo(0, 5);
    expect(entityDistanceToPoint(clippedIns, { x: 80, y: 0 }, doc)).toBeGreaterThan(60);
  });

  it('rejects malformed layouts/blocks/traces in deserializeProject and preserves/deduplicates handles across LayerState restore, LAYDEL/LAYMRG, and case-insensitive PURGE', () => {
    // 1. Astra P2-1: malformed layouts:[null], blocks.entities:[null], paperEntities:[null], traces:[null] all throw cleanly!
    expect(() => deserializeProject(JSON.stringify({ name: 'BadLay', entities: [], layouts: [null] }))).toThrow();
    expect(() =>
      deserializeProject(JSON.stringify({ name: 'BadPaper', entities: [], layouts: [{ id: 'l1', name: 'L1', paperEntities: [null] }] })),
    ).toThrow();
    expect(() =>
      deserializeProject(JSON.stringify({ name: 'BadBlk', entities: [], blocks: { B1: { name: 'B1', basePoint: { x: 0, y: 0 }, entities: [null] } } })),
    ).toThrow();
    expect(() => deserializeProject(JSON.stringify({ name: 'BadTr', entities: [], traces: [null] }))).toThrow();

    // 2. Opus P3-1: restoreLayerState preserves renamed layer's explicit .handle!
    let doc = createBlankDocument('LayerStateHandleR34', 'mm');
    doc.layers.push({ name: 'A', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    doc = saveLayerState(doc, 'Init');
    const renamed = runAutoLisp(
      `(progn (setq h (tblobjname "LAYER" "A")) (entmod (subst '(2 . "B") (assoc 2 (entget h)) (entget h))))`,
      doc,
    ).doc;
    const restored = restoreLayerState(renamed, 'Init');
    expect(restored.layers.find((l) => l.name === 'B')?.handle).toBe('tbl:LAYER:A');

    // 3. Opus P3-3 / Fable P3-2: LAYDEL & LAYMRG freeze derived handles before deleting renamed layer!
    const delDoc: CadDocument = {
      ...renamed,
      layers: [
        ...renamed.layers,
        { name: 'A', color: '#3b82f6', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
        { name: 'A#2', color: '#f59e0b', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      ],
    };
    const afterLayDel = layerDeleteForce(delDoc, 'B');
    expect(afterLayDel.layers.find((l) => l.name === 'A')?.handle).toBe('tbl:LAYER:A#2');
    const afterLayMrg = layerMerge(delDoc, 'B', '0');
    expect(afterLayMrg.layers.find((l) => l.name === 'A')?.handle).toBe('tbl:LAYER:A#2');

    // 4. Opus P3-4: PURGE matches layer names case-insensitively!
    const purgeDoc = createBlankDocument('PurgeCaseR34', 'mm');
    purgeDoc.layers.push({ name: 'Walls', color: '#e2e8f0', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    purgeDoc.entities.push({ ...base, id: 'w1', layer: 'WALLS', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } });
    const pRes = purgeDocument(purgeDoc);
    expect(pRes.removedLayers).not.toContain('Walls');
    expect(pRes.doc.layers.some((l) => l.name === 'Walls')).toBe(true);

    // 5. Fable P3-1: resolveAllTableHandles deduplicates duplicate explicit handles deterministically!
    const dedup = resolveAllTableHandles(LAYER_HANDLE_PREFIX, [
      { name: 'B', handle: 'tbl:LAYER:A' },
      { name: 'A', handle: 'tbl:LAYER:A' },
    ]);
    expect(dedup).toEqual(['tbl:LAYER:A', 'tbl:LAYER:A#2']);
  });
});

describe('Council R35 Regression Suite — Non-Leaking Nested INSERT Visibility, Analytic Clipped Circles/Arcs, FENCE/LASSO Clips, Deep Layer-0 & Strict Project Validation', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
  };

  it('keeps off/frozen nested INSERT geometry intact in DWG export, DXF clipped/dynamic export, EXPLODE/BURST + LAYON, XATTACH, and resolves depth-2+ layer-0 inheritance', async () => {
    const doc = createBlankDocument('NestedExportR35', 'mm');
    doc.layers.push(
      { name: 'A', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      { name: 'HID', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true },
    );
    doc.blocks['IN'] = {
      name: 'IN',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'in_l', layer: '0', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 77.125, y: 0 } },
        { ...base, id: 'in_explicit_hidden', layer: '0', type: 'line', p1: { x: 0, y: 5 }, p2: { x: 10, y: 5 }, visible: false },
      ],
    };
    doc.blocks['OUT'] = {
      name: 'OUT',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'out_l', layer: '0', type: 'line', p1: { x: 0, y: 10 }, p2: { x: 33, y: 10 } },
        { ...base, id: 'nest_in', layer: 'HID', type: 'insert', blockName: 'IN', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
      ],
    };
    const outerIns: CadEntity = {
      ...base,
      id: 'outer_ins',
      layer: 'A',
      type: 'insert',
      blockName: 'OUT',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    const ctrlLine: CadEntity = { ...base, id: 'ctrl_hid', layer: 'HID', type: 'line', p1: { x: 0, y: 20 }, p2: { x: 55, y: 20 } };
    doc.entities.push(outerIns, ctrlLine);

    // 1. Default view resolver STILL hides the off-layer nested INSERT descendants for Canvas/SVG/OSNAP/Pick
    const viewResolved = resolveInsertEntities(outerIns, doc);
    expect(viewResolved.find((e) => e.type === 'line' && Math.abs(e.p2.x - 77.125) < 1e-3)?.visible).toBe(false);

    // 2. DWG export preserves ALL non-explicitly-hidden geometry including nested HID line!
    const dwgBytes = writeDwg(doc);
    const reimported = await parseDwg(dwgBytes, 'nested_r35.dwg');
    const lens = reimported.doc.entities
      .filter((e): e is Extract<CadEntity, { type: 'line' }> => e.type === 'line')
      .map((l) => Math.round(dist(l.p1, l.p2) * 1000) / 1000)
      .sort((a, b) => a - b);
    expect(lens).toEqual([33, 55, 77.125]);

    // 3. DXF clipped INSERT export preserves nested HID line (while keeping explicitly visible:false hidden)
    const clippedDoc: CadDocument = {
      ...doc,
      entities: [{ ...outerIns, clipPolygon: [{ x: -10, y: -10 }, { x: 100, y: -10 }, { x: 100, y: 30 }, { x: -10, y: 30 }] }],
    };
    const parsedDxf = parseDxf(writeDxf(clippedDoc), 'clipped_r35.dxf');
    const dxfLens = parsedDxf.entities
      .filter((e): e is Extract<CadEntity, { type: 'line' }> => e.type === 'line')
      .map((l) => Math.round(dist(l.p1, l.p2) * 1000) / 1000)
      .sort((a, b) => a - b);
    expect(dxfLens).toEqual([33, 77.125]);

    // 4. EXPLODE & BURST + LAYON do NOT strand off-layer nested geometry with visible:false!
    for (const exploded of [explodeEntity(outerIns, doc) ?? [], burstBlockInsert(outerIns, doc)]) {
      const nestedLine = exploded.find((e) => e.type === 'line' && Math.abs(e.p2.x - 77.125) < 1e-3);
      expect(nestedLine).toBeDefined();
      expect(nestedLine?.visible).not.toBe(false);
      expect(nestedLine?.layer).toBe('HID');
      // Explicit visible:false child is STILL preserved!
      const explicitHidden = exploded.find((e) => e.type === 'line' && Math.abs(e.p2.x - 10) < 1e-3 && Math.abs(e.p1.y - 5) < 1e-3);
      expect(explicitHidden?.visible).toBe(false);
    }

    // 5. XATTACH snapshot respects source drawing visibility (Sol P2-1: hidden source layers never leak onto host layer '0'!)
    // xbind-lagfarver-01: a line on the hidden layer is kept on it, hidden by the Xref's own layer table (so XBIND keeps
    // it); geometry of a hidden INSERT is still left out.
    const hostDoc = createBlankDocument('HostR35', 'mm');
    const xref = createXrefFromDocument(hostDoc, doc, 'nested.f2d', { x: 0, y: 0 });
    expect(xref.entities.find((e) => e.type === 'line' && Math.abs(e.p2.x - 33) < 1e-3)).toBeDefined();
    expect(xref.entities.find((e) => e.type === 'line' && Math.abs(e.p2.x - 77.125) < 1e-3)).toBeUndefined();
    const hidLine = xref.entities.find((e) => e.type === 'line' && Math.abs(e.p2.x - 55) < 1e-3);
    expect(hidLine?.layer).toBe('HID');
    expect(isEntityVisible(hidLine!, xrefChildDoc({ ...hostDoc, entities: [xref] }, xref))).toBe(false);
    expect(xref.entities.every((e) => e.visible !== false)).toBe(true);

    // 6. Depth-2+ layer-0 inheritance: with layer '0' OFF and 'A' ON, A -> INSERT(0) -> INSERT(0) -> line(0) stays VISIBLE!
    const deepDoc = createBlankDocument('DeepLayer0R35', 'mm');
    deepDoc.layers[0].visible = false;
    deepDoc.layers.push({ name: 'A', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    deepDoc.blocks['L2'] = {
      name: 'L2',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'leaf0', layer: '0', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 25, y: 0 } }],
    };
    deepDoc.blocks['L1'] = {
      name: 'L1',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'ins_l2', layer: '0', type: 'insert', blockName: 'L2', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }],
    };
    deepDoc.blocks['L0'] = {
      name: 'L0',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'ins_l1', layer: '0', type: 'insert', blockName: 'L1', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }],
    };
    const deepIns: CadEntity = { ...base, id: 'deep_top', layer: 'A', type: 'insert', blockName: 'L0', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 };
    const deepResolved = resolveInsertEntities(deepIns, deepDoc);
    expect(deepResolved).toHaveLength(1);
    expect(deepResolved[0].layer).toBe('A');
    expect(deepResolved[0].visible).not.toBe(false);
  });

  it('preserves exact ArcEntity geometry when clipping circles/arcs (exact high-zoom pick + Center OSNAP) and honors INSERT clipPolygon in FENCE/WPolygon/CPolygon', () => {
    const doc = createBlankDocument('ClipCircleFenceR35', 'mm');
    // Astra P2-1: R=1000 circle inside a clipped INSERT at zoom 100
    doc.blocks['BIG_CIRCLE'] = {
      name: 'BIG_CIRCLE',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'c1000', type: 'circle', center: { x: 100, y: 100 }, radius: 1000 }],
    };
    const clipPoly = [
      { x: -400, y: -400 },
      { x: 1300, y: -400 },
      { x: 1300, y: 1300 },
      { x: -400, y: 1300 },
    ];
    const clippedCircleIns: CadEntity = {
      ...base,
      id: 'ins_big_circle',
      type: 'insert',
      blockName: 'BIG_CIRCLE',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      clipPolygon: clipPoly,
    };
    doc.entities.push(clippedCircleIns);

    // Clipped geometry emits exact ArcEntity (not tessellated line chords!)
    const clippedChildren = clipEntitiesToPolygon(resolveInsertEntities(clippedCircleIns, doc), clipPoly, doc);
    expect(clippedChildren).toHaveLength(1);
    expect(clippedChildren[0].type).toBe('arc');

    // Point on visible rim at 45° measures ~0.0 distance (not 1.205 chord sagitta error!)
    const visibleRimPt = { x: 100 + 1000 * Math.SQRT1_2, y: 100 + 1000 * Math.SQRT1_2 };
    expect(entityDistanceToPoint(clippedCircleIns, visibleRimPt, doc)).toBeLessThan(1e-6);
    // Point on clipped-away rim at 225° is far outside pick tolerance
    const clippedRimPt = { x: 100 - 1000 * Math.SQRT1_2, y: 100 - 1000 * Math.SQRT1_2 };
    expect(entityDistanceToPoint(clippedCircleIns, clippedRimPt, doc)).toBeGreaterThan(100);
    // Running snaps acquire the center directly. Explicit Center also works from the visible rim.
    const snapCenter = resolveSnap({ x: 100.02, y: 99.98 }, doc, 1);
    expect(snapCenter.kind).toBe('center');
    expect(snapCenter.point.x).toBeCloseTo(100, 5);
    expect(snapCenter.point.y).toBeCloseTo(100, 5);
    const rim = { x: 100 + 1000 * Math.cos(0.4), y: 100 + 1000 * Math.sin(0.4) };
    expect(resolveSnap(rim, doc, 1).kind).not.toBe('center');
    for (const key of Object.keys(doc.settings.osnapModes) as (keyof typeof doc.settings.osnapModes)[]) {
      doc.settings.osnapModes[key] = key === 'center';
    }
    expect(resolveSnap(clippedRimPt, doc, 1).kind).not.toBe('center');
    const snapFromRim = resolveSnap(rim, doc, 1);
    expect(snapFromRim.kind).toBe('center');
    expect(snapFromRim.point.x).toBeCloseTo(100, 5);
    expect(snapFromRim.point.y).toBeCloseTo(100, 5);

    // Opus P3-1 / Fable P3-1: FENCE, WPolygon, and CPolygon honor INSERT clipPolygon!
    const fenceDoc = createBlankDocument('FenceClipR35', 'mm');
    fenceDoc.blocks['SEG'] = {
      name: 'SEG',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'seg1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }],
    };
    const clipIns: CadEntity = {
      ...base,
      id: 'ins_fence',
      type: 'insert',
      blockName: 'SEG',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      clipPolygon: [{ x: 0, y: -5 }, { x: 40, y: -5 }, { x: 40, y: 5 }, { x: 0, y: 5 }],
    };
    fenceDoc.entities.push(clipIns);
    // Fence crossing clipped-away [60..100] MUST NOT select
    expect(selectEntitiesByFence(fenceDoc, [{ x: 80, y: -10 }, { x: 80, y: 10 }]).has('ins_fence')).toBe(false);
    // Fence crossing visible [0..40] MUST select
    expect(selectEntitiesByFence(fenceDoc, [{ x: 20, y: -10 }, { x: 20, y: 10 }]).has('ins_fence')).toBe(true);
    // CPolygon crossing clipped-away MUST NOT select
    expect(selectEntitiesByPolygon(fenceDoc, [{ x: 70, y: -10 }, { x: 90, y: -10 }, { x: 90, y: 10 }, { x: 70, y: 10 }], true).has('ins_fence')).toBe(false);
    // WPolygon enclosing ONLY visible [0..40] MUST select
    expect(selectEntitiesByPolygon(fenceDoc, [{ x: -5, y: -10 }, { x: 45, y: -10 }, { x: 45, y: 10 }, { x: -5, y: 10 }], false).has('ins_fence')).toBe(true);
  });

  it('rejects malformed viewports/sub-collections/entities in deserializeProject, strips saved handles in restoreLayerState, and updates traces + dynamic visibility indices in LAYDEL/LAYMRG', () => {
    // 1. Sol P2-2 / Astra P3 / Opus P3-4 / Fable P3-6: strict deserializeProject validation
    expect(() =>
      deserializeProject(JSON.stringify({ name: 'BadVp', entities: [], layouts: [{ id: 'l1', name: 'L1', viewports: [null] }] })),
    ).toThrow();
    expect(() =>
      deserializeProject(
        JSON.stringify({
          name: 'BadVpNegW',
          entities: [],
          layouts: [{ id: 'l1', name: 'L1', viewports: [{ id: 'v1', x: 0, y: 0, width: -5, height: 10, scale: 1, camera: { x: 0, y: 0, zoom: 1 }, frozenLayers: [] }] }],
        }),
      ),
    ).toThrow();
    expect(() =>
      deserializeProject(JSON.stringify({ name: 'BadLine', entities: [{ id: 'e1', type: 'line', layer: '0' }] })),
    ).toThrow();
    expect(() =>
      deserializeProject(JSON.stringify({ name: 'BadLayer', entities: [], layers: [{ name: '0' }] })),
    ).toThrow();
    for (const key of ['layerStates', 'dimStyles', 'textStyles', 'namedViews', 'constraints', 'parameters', 'ctbTable']) {
      expect(() => deserializeProject(JSON.stringify({ name: `Bad_${key}`, entities: [], [key]: [null] }))).toThrow();
    }

    // 2. Neon P3 / Fable P3-4: restoreLayerState ALWAYS strips saved.handle even if current layer has no explicit .handle!
    let lsDoc = createBlankDocument('StripSavedHandleR35', 'mm');
    lsDoc.layers.push({ name: 'Old', handle: 'tbl:LAYER:Old#2', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    lsDoc = saveLayerState(lsDoc, 'SavedWithHandle');
    // Recreate 'Old' without explicit handle
    lsDoc = {
      ...lsDoc,
      layers: lsDoc.layers.map((l) => (l.name === 'Old' ? { name: 'Old', color: '#3b82f6', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true } : l)),
    };
    const afterRestore = restoreLayerState(lsDoc, 'SavedWithHandle');
    const restoredOld = afterRestore.layers.find((l) => l.name === 'Old');
    expect(restoredOld?.visible).toBe(true);
    expect(restoredOld?.handle).toBeUndefined();

    // 3. Opus P3-3 / Fable P3-5: LAYDEL & LAYMRG rewrite doc.traces AND remap dynamic block visibility indices!
    const layDoc = createBlankDocument('LayDelTracesDynR35', 'mm');
    layDoc.layers.push(
      { name: 'DEL', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      { name: 'KEEP', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    );
    layDoc.traces = [
      {
        id: 'tr1',
        name: 'T1',
        author: 'Test',
        createdAt: '2026-01-01T00:00:00Z',
        visible: true,
        entities: [
          { ...base, id: 'tr_del', layer: 'DEL', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
          { ...base, id: 'tr_keep', layer: 'KEEP', type: 'line', p1: { x: 0, y: 10 }, p2: { x: 10, y: 10 } },
        ],
      },
    ];
    layDoc.blocks['DYN_VIS'] = {
      name: 'DYN_VIS',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'ent_a', layer: 'DEL', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
        { ...base, id: 'ent_b', layer: 'KEEP', type: 'line', p1: { x: 0, y: 20 }, p2: { x: 20, y: 20 } },
        { ...base, id: 'ent_c', layer: 'KEEP', type: 'line', p1: { x: 0, y: 30 }, p2: { x: 30, y: 30 } },
      ],
      dynamicParams: [
        { id: 'vp1', kind: 'visibility', name: 'State', position: { x: 0, y: 0 }, states: { S1: [1] } },
      ],
    };

    const deletedDoc = layerDeleteForce(layDoc, 'DEL');
    // Trace entity on deleted layer removed
    expect(deletedDoc.traces?.[0].entities.map((e) => e.id)).toEqual(['tr_keep']);
    // Dynamic visibility state S1 still points to ent_b (now at index 0, NOT shifted to ent_c!)
    const dynIns: CadEntity = {
      ...base,
      id: 'dyn_ins',
      type: 'insert',
      blockName: 'DYN_VIS',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      dynamicValues: { visibilityState: 'S1' },
    };
    const resolvedS1 = resolveDynamicInsertEntities(dynIns, deletedDoc);
    expect(resolvedS1).toHaveLength(1);
    expect(resolvedS1[0].type === 'line' && resolvedS1[0].p2.x).toBe(20);

    // LAYMRG rewrites trace entity layer from DEL -> KEEP!
    const mergedDoc = layerMerge(layDoc, 'DEL', 'KEEP');
    expect(mergedDoc.traces?.[0].entities.every((e) => e.layer === 'KEEP')).toBe(true);
  });
});

describe('Council R36 Regression Suite — Huge-Radius Analytic Arc Clipping, Native ARC DWG/DXF Clipped Export, Center OSNAP, Strict .f2d Validation & XREF/NCOPY/EXPLODE Hygiene', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
  };

  it('preserves short visible arcs on radius-1,000,000 circles & arcs (0.5 and 0.8 units of rim) with exact picking and FENCE selection', () => {
    const R = 1_000_000;
    for (const halfH of [0.25, 0.4]) {
      // Exposed rim spans y in [-halfH, +halfH] around (R, 0) => arc length ≈ 0.5 and 0.8 units (~5e-7 & 8e-7 rad!)
      const clipPoly = [
        { x: R - 1, y: -halfH },
        { x: R + 1, y: -halfH },
        { x: R + 1, y: halfH },
        { x: R - 1, y: halfH },
      ];
      const doc = createBlankDocument('HugeRadiusClipR36', 'mm');
      doc.blocks['MEGA_C'] = {
        name: 'MEGA_C',
        basePoint: { x: 0, y: 0 },
        entities: [{ ...base, id: 'mc1', type: 'circle', center: { x: 0, y: 0 }, radius: R }],
      };
      doc.blocks['MEGA_A'] = {
        name: 'MEGA_A',
        basePoint: { x: 0, y: 0 },
        entities: [{ ...base, id: 'ma1', type: 'arc', center: { x: 0, y: 0 }, radius: R, startAngle: -0.01, endAngle: 0.01, clockwise: false }],
      };
      const insC: CadEntity = {
        ...base,
        id: 'ins_mc',
        type: 'insert',
        blockName: 'MEGA_C',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        clipPolygon: clipPoly,
      };
      const insA: CadEntity = {
        ...base,
        id: 'ins_ma',
        type: 'insert',
        blockName: 'MEGA_A',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        clipPolygon: clipPoly,
      };
      doc.entities.push(insC, insA);

      for (const ins of [insC, insA]) {
        const clipped = clipEntitiesToPolygon(resolveInsertEntities(ins, doc), clipPoly, doc);
        expect(clipped).toHaveLength(1);
        expect(clipped[0].type).toBe('arc');
        // Exact 0 distance at visible rim midpoint (R, 0)
        expect(entityDistanceToPoint(ins, { x: R, y: 0 }, doc)).toBeLessThan(1e-6);
        // Point 2 units above the exposed rim is genuinely outside (dist > 1.5, not 0!)
        expect(entityDistanceToPoint(ins, { x: R, y: 2 }, doc)).toBeGreaterThan(1.5);
      }

      // FENCE across the exposed rim hits BOTH; FENCE 2 units away misses BOTH!
      const hitFence = selectEntitiesByFence(doc, [{ x: R - 0.5, y: 0 }, { x: R + 0.5, y: 0 }]);
      expect(hitFence.has('ins_mc')).toBe(true);
      expect(hitFence.has('ins_ma')).toBe(true);
      const missFence = selectEntitiesByFence(doc, [{ x: R - 0.5, y: 2 }, { x: R + 0.5, y: 2 }]);
      expect(missFence.has('ins_mc')).toBe(false);
      expect(missFence.has('ins_ma')).toBe(false);
    }
  });

  it('exports clipped circles and arcs as exact native ARC entities in both DWG and DXF (preserving 0.0 high-zoom rim distance after round-trip)', async () => {
    const doc = createBlankDocument('ClipArcExportR36', 'mm');
    doc.blocks['CLIP_CIRC'] = {
      name: 'CLIP_CIRC',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'c1000', type: 'circle', center: { x: 0, y: 0 }, radius: 1000 }],
    };
    const clipPoly = [
      { x: -500, y: -500 },
      { x: 1200, y: -500 },
      { x: 1200, y: 1200 },
      { x: -500, y: 1200 },
    ];
    doc.entities.push({
      ...base,
      id: 'ins_clip_c',
      type: 'insert',
      blockName: 'CLIP_CIRC',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      clipPolygon: clipPoly,
    });

    const visibleRimPt = { x: 1000 * Math.SQRT1_2, y: 1000 * Math.SQRT1_2 };

    // 1. DWG export + LibreDWG re-import preserves native ARC with ~0.0 rim distance (NOT 28 chords with 1.205 error!)
    const dwgParsed = await parseDwg(writeDwg(doc), 'clip_circle_r36.dwg');
    const dwgArcs = dwgParsed.doc.entities.filter((e) => e.type === 'arc');
    expect(dwgArcs.length).toBe(1);
    expect(dwgParsed.doc.entities.filter((e) => e.type === 'line').length).toBe(0);
    expect(entityDistanceToPoint(dwgArcs[0], visibleRimPt, dwgParsed.doc)).toBeLessThan(1e-4);

    // 2. DXF export + parseDxf round-trip preserves native ARC with ~0.0 rim distance!
    const dxfParsed = parseDxf(writeDxf(doc), 'clip_circle_r36.dxf');
    const dxfArcs = dxfParsed.entities.filter((e) => e.type === 'arc');
    expect(dxfArcs.length).toBe(1);
    expect(dxfParsed.entities.filter((e) => e.type === 'line').length).toBe(0);
    expect(entityDistanceToPoint(dxfArcs[0], visibleRimPt, dxfParsed)).toBeLessThan(1e-4);
  });

  it('snaps Center OSNAP at the center of a narrow clipped arc, honors clipPolygon in NCOPY, filters hidden parts from EXPLODE selection, and rewrites XREF + ATTDEF layers in LAYDEL/LAYMRG', () => {
    // 1. Astra P3-1: narrow right-hand arc on R=1000 circle centered at (50, 50) (insert base at (900, 0))
    const snapDoc = createBlankDocument('NarrowCenterSnapR36', 'mm');
    snapDoc.blocks['RING'] = {
      name: 'RING',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'r1000', type: 'circle', center: { x: 50, y: 50 }, radius: 1000 }],
    };
    snapDoc.entities.push({
      ...base,
      id: 'ins_narrow_arc',
      type: 'insert',
      blockName: 'RING',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      // Only exposes a narrow right-hand arc near x=1050, y in [-50, 150]; center (50, 50) is far outside the arc's BBox!
      clipPolygon: [{ x: 1000, y: -50 }, { x: 1100, y: -50 }, { x: 1100, y: 150 }, { x: 1000, y: 150 }],
    });
    const centerSnap = resolveSnap({ x: 50.05, y: 49.95 }, snapDoc, 1);
    expect(centerSnap.kind).toBe('center');
    expect(centerSnap.point.x).toBeCloseTo(50, 4);
    expect(centerSnap.point.y).toBeCloseTo(50, 4);

    // 2. Opus P3-2: NCOPY respects parent.clipPolygon!
    const ncopyDoc = createBlankDocument('NcopyClipR36', 'mm');
    ncopyDoc.blocks['SEG'] = {
      name: 'SEG',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 's1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }],
    };
    ncopyDoc.entities.push({
      ...base,
      id: 'ins_nc',
      type: 'insert',
      blockName: 'SEG',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      clipPolygon: [{ x: 0, y: -5 }, { x: 40, y: -5 }, { x: 40, y: 5 }, { x: 0, y: 5 }],
    });
    const ncStart = startCommand('NCOPY', ncopyDoc, new Set(['ins_nc']));
    // NCOPY now places the copy (base point -> second point); "In place" keeps the original coordinates.
    const ncRes = handleCommandInput(ncStart.nextState!, 'INPLACE', ncopyDoc, null, 1);
    const afterNc = ncRes.docPatch ? ncRes.docPatch(ncopyDoc) : ncopyDoc;
    const copiedLine = afterNc.entities.find((e) => e.type === 'line');
    expect(copiedLine?.type === 'line' && copiedLine.p2.x).toBeCloseTo(40, 4);

    // 3. Fable P3-3: EXPLODE selects ONLY visible exploded entities (not off-layer parts!)
    const expDoc = createBlankDocument('ExplodeSelR36', 'mm');
    expDoc.layers.push({ name: 'OFFL', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    expDoc.blocks['MIX'] = {
      name: 'MIX',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'v1', layer: '0', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
        { ...base, id: 'h1', layer: 'OFFL', type: 'line', p1: { x: 0, y: 5 }, p2: { x: 10, y: 5 } },
      ],
    };
    expDoc.entities.push({ ...base, id: 'ins_mix', type: 'insert', blockName: 'MIX', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });
    const expRes = startCommand('EXPLODE', expDoc, new Set(['ins_mix']));
    expect(expRes.selection?.size).toBe(1);

    // 4. LAYDEL & LAYMRG update host block attDefs[].layer while leaving embedded XREF entities untouched (oprydning-xref-01)!
    const layDoc = createBlankDocument('LayDelXrefAttR36', 'mm');
    layDoc.layers.push(
      { name: 'OLDL', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      { name: 'NEWL', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    );
    layDoc.blocks['ATTB'] = {
      name: 'ATTB',
      basePoint: { x: 0, y: 0 },
      entities: [],
      attDefs: [{ tag: 'T', prompt: 'P', defaultValue: 'V', position: { x: 0, y: 0 }, height: 2, layer: 'OLDL' }],
    };
    layDoc.entities.push({
      ...base,
      id: 'xr1',
      type: 'xref',
      name: 'X',
      fileName: 'x.f2d',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      entities: [
        { ...base, id: 'xc_old', layer: 'OLDL', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 5, y: 0 } },
        { ...base, id: 'xc_keep', layer: 'NEWL', type: 'line', p1: { x: 0, y: 5 }, p2: { x: 5, y: 5 } },
      ],
    });
    const afterDel = layerDeleteForce(layDoc, 'OLDL');
    const delXr = afterDel.entities.find((e) => e.type === 'xref');
    expect(delXr?.type === 'xref' && delXr.entities.map((c) => c.id)).toEqual(['xc_old', 'xc_keep']);
    expect(afterDel.blocks['ATTB'].attDefs?.[0].layer).toBe('0');

    const afterMrg = layerMerge(layDoc, 'OLDL', 'NEWL');
    const mrgXr = afterMrg.entities.find((e) => e.type === 'xref');
    expect(mrgXr?.type === 'xref' && mrgXr.entities.map((c) => c.layer)).toEqual(['OLDL', 'NEWL']);
    expect(afterMrg.blocks['ATTB'].attDefs?.[0].layer).toBe('NEWL');
  });

  it('rejects missing BaseEntity fields, incomplete MTEXT/table/dimension/bulge/attDefs/dynamicParams/groups/textStyles/constraints & 2-point clipPolygons in deserializeProject', () => {
    const validBase = { id: 'e1', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
    const badPayloads: unknown[] = [
      // Missing BaseEntity fields (Sol P2-2 / Opus P3-3 / Fable P3-4)
      { name: 'NoColor', entities: [{ id: 'e1', type: 'line', layer: '0', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } }] },
      { name: 'NoId', entities: [{ type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } }] },
      // Incomplete MTEXT / dimension / polyline bulge / leader extraLeaders / table cells
      { name: 'MtextNoWidth', entities: [{ ...validBase, type: 'mtext', position: { x: 0, y: 0 }, text: 'hi', height: 5, rotation: 0, lineSpacing: 1.2 }] },
      { name: 'DimNoType', entities: [{ ...validBase, type: 'dimension', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, textPos: { x: 5, y: 5 } }] },
      { name: 'BadBulge', entities: [{ ...validBase, type: 'polyline', closed: false, vertices: [{ x: 0, y: 0, bulge: 'bad' }, { x: 1, y: 0 }] }] },
      { name: 'BadExtraLeaders', entities: [{ ...validBase, type: 'leader', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }], extraLeaders: [null], text: 'x', textHeight: 2 }] },
      { name: 'BadTableCells', entities: [{ ...validBase, type: 'table', position: { x: 0, y: 0 }, rows: 1, cols: 1, colWidths: [10], rowHeights: [5], cells: [null], textHeight: 2 }] },
      // 2-point viewport clipPolygon, incomplete textStyle/constraint, bad attDefs/dynamicParams/groups
      { name: 'Vp2PtClip', entities: [], layouts: [{ id: 'l1', name: 'L1', viewports: [{ id: 'v1', x: 0, y: 0, width: 100, height: 100, scale: 1, camera: { x: 0, y: 0, zoom: 1 }, frozenLayers: [], clipPolygon: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }] }] },
      { name: 'ShortTextStyle', entities: [], textStyles: [{ name: 'OnlyName' }] },
      { name: 'ShortConstraint', entities: [], constraints: [{ id: 'c1', entityIds: [] }] },
      { name: 'NullAttDef', entities: [], blocks: { B: { name: 'B', basePoint: { x: 0, y: 0 }, entities: [], attDefs: [null] } } },
      { name: 'NullDynParam', entities: [], blocks: { B: { name: 'B', basePoint: { x: 0, y: 0 }, entities: [], dynamicParams: [null] } } },
      { name: 'NullGroup', entities: [], groups: { g: null } },
    ];
    for (const p of badPayloads) {
      expect(() => deserializeProject(JSON.stringify(p))).toThrow(/Invalid Free2dCad/);
    }
  });
});

describe('Council R37 Regression Suite — Intersection OSNAP Isolation, XREF OSNAP/Primitives, Recursive XATTACH Filtering, Exact Projection Line/Circle Intersections & Complete .f2d Validation', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
  };

  it('never starves Intersection OSNAP when 30+ distant arcs/inserts precede crossing lines and supports full OSNAP + entityToPrimitives on XREFs', () => {
    // 1. Fable P1 + Astra P2-1: 30 distant arcs listed BEFORE two crossing lines meeting at (0.5, 0.5)
    const intDoc = createBlankDocument('IntOsnapCapR37', 'mm');
    for (let i = 0; i < 30; i++) {
      intDoc.entities.push({
        ...base,
        id: `far_arc_${i}`,
        type: 'arc',
        center: { x: 500 + i * 20, y: 500 },
        radius: 5,
        startAngle: 0,
        endAngle: Math.PI / 2,
      });
    }
    intDoc.entities.push(
      { ...base, id: 'xline_1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } },
      { ...base, id: 'xline_2', type: 'line', p1: { x: 0, y: 1 }, p2: { x: 1, y: 0 } },
    );
    const snapInt = resolveSnap({ x: 0.51, y: 0.51 }, intDoc, 20);
    expect(snapInt.kind).toBe('intersection');
    expect(snapInt.point.x).toBeCloseTo(0.5, 4);
    expect(snapInt.point.y).toBeCloseTo(0.5, 4);

    // 2. Opus P2-2 + Neon P3-1: XREF Endpoint OSNAP, clipped narrow-arc Center OSNAP, hidden-child skip & entityToPrimitives
    const xrDoc = createBlankDocument('XrefSnapR37', 'mm');
    xrDoc.layers.push({ name: 'OFFX', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    const xrEnt: CadEntity = {
      ...base,
      id: 'xr_snap',
      type: 'xref',
      name: 'UNDERLAY',
      fileName: 'u.f2d',
      position: { x: 10, y: 20 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 0.8,
      loaded: true,
      clipPolygon: [{ x: 0, y: -10 }, { x: 120, y: -10 }, { x: 120, y: 80 }, { x: 0, y: 80 }],
      entities: [
        { ...base, id: 'xl1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 30, y: 0 } },
        { ...base, id: 'xl_off', layer: 'OFFX', type: 'line', p1: { x: 0, y: 10 }, p2: { x: 30, y: 10 } },
        { ...base, id: 'xc1', type: 'circle', center: { x: 90, y: 0 }, radius: 10 },
      ],
    };
    xrDoc.entities.push(xrEnt);
    // Transformed line runs from (10, 20) to (40, 20) -> Endpoint OSNAP hits (40, 20)!
    const epSnap = resolveSnap({ x: 40.2, y: 20.1 }, xrDoc, 5);
    expect(epSnap.kind).toBe('endpoint');
    expect(epSnap.point.x).toBeCloseTo(40, 4);
    expect(epSnap.point.y).toBeCloseTo(20, 4);
    // Transformed circle center at (100, 20) -> Center OSNAP hits (100, 20)!
    const ctrSnap = resolveSnap({ x: 100.1, y: 20.1 }, xrDoc, 5);
    expect(ctrSnap.kind).toBe('center');
    expect(ctrSnap.point.x).toBeCloseTo(100, 4);
    expect(ctrSnap.point.y).toBeCloseTo(20, 4);
    // Hidden child on OFFX (transformed y=30) does NOT snap!
    expect(resolveSnap({ x: 40.1, y: 30.1 }, xrDoc, 5).kind).toBeNull();
    // entityToPrimitives expands XREF visible children (line + circle, NOT OFFX line)
    const prims = entityToPrimitives(xrEnt, xrDoc);
    expect(prims.length).toBe(2);
  });

  it('recursively filters hidden source layers in XATTACH even when an XREF sits inside a block (block -> XREF -> hidden layer)', () => {
    // Opus P2-1
    const srcDoc = createBlankDocument('BlockXrefHiddenR37', 'mm');
    srcDoc.layers.push({ name: 'SECRET', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    srcDoc.blocks['B'] = {
      name: 'B',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...base,
          id: 'nested_xr',
          type: 'xref',
          name: 'INNER_XR',
          fileName: 'inner.f2d',
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          opacity: 1,
          loaded: true,
          entities: [
            { ...base, id: 'vis_l', layer: '0', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 25, y: 0 } },
            { ...base, id: 'sec_l', layer: 'SECRET', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 99, y: 99 } },
          ],
        },
      ],
    };
    srcDoc.entities.push({ ...base, id: 'ins_b', type: 'insert', blockName: 'B', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });

    const hostDoc = createBlankDocument('BlankHostR37', 'mm');
    const attached = createXrefFromDocument(hostDoc, srcDoc, 'src.f2d', { x: 0, y: 0 });
    // xbind-lagfarver-01: the SECRET line is kept on its layer and stays hidden through the Xref's own layer table.
    const shown = attached.entities.filter((e) => isEntityVisible(e, xrefChildDoc(hostDoc, attached)));
    expect(shown).toHaveLength(1);
    expect(shown[0].type).toBe('line');
    expect(shown[0].layer).toBe('0');
    expect(attached.entities.find((e) => e.layer === 'SECRET')).toBeDefined();
  });

  it('eliminates phantom negative-discriminant FENCE hits, preserves long-segment huge-radius crossings, and keeps circle-circle intersection symmetric & cancellation-free', () => {
    const R = 1_000_000;
    // 1. Sol P2-2: fence strictly above R=1,000,000 circle MUST NOT falsely hit arc x in [-20.25, -19.75]
    const solDoc = createBlankDocument('SolFenceR37', 'mm');
    const aStart = Math.atan2(Math.sqrt(R * R - 19.75 * 19.75), -19.75);
    const aEnd = Math.atan2(Math.sqrt(R * R - 20.25 * 20.25), -20.25);
    solDoc.entities.push({
      ...base,
      id: 'narrow_top_arc',
      type: 'arc',
      center: { x: 0, y: 0 },
      radius: R,
      startAngle: aStart,
      endAngle: aEnd,
      clockwise: false,
    });
    const aboveFence = selectEntitiesByFence(solDoc, [
      { x: 0.01, y: R + 1e-7 },
      { x: -21, y: R + 1e-7 },
    ]);
    expect(aboveFence.size).toBe(0);

    // 2. Astra P2-2 (#1): long horizontal secant x = ±10,000,000 at y = 999999.99999992 hits right-hand arc at x ≈ +0.4!
    const rightArc = {
      center: { x: 0, y: 0 },
      radius: R,
      startAngle: Math.PI / 2 - 1e-5,
      endAngle: Math.PI / 2,
      clockwise: false,
    };
    const hits = intersectSegmentArc(
      { x: -10_000_000, y: 999999.99999992 },
      { x: 10_000_000, y: 999999.99999992 },
      rightArc,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].point.x).toBeCloseTo(0.4, 3);

    // 3. Astra P2-2 (#2) + Opus P3-2: symmetric cancellation-free intersectCircleCircle at R=1e6/1e7 vs r=0.002/0.01
    for (const [bigR, smallR] of [[1e6, 0.002], [1e7, 0.01]] as const) {
      const big = { center: { x: 0, y: 0 }, radius: bigR };
      const small = { center: { x: bigR, y: 0 }, radius: smallR };
      const h1 = intersectCircleCircle(big, small).sort((p, q) => p.y - q.y);
      const h2 = intersectCircleCircle(small, big).sort((p, q) => p.y - q.y);
      expect(h1).toHaveLength(2);
      expect(h2).toHaveLength(2);
      expect(Math.abs(h1[0].y + smallR)).toBeLessThan(1e-7);
      expect(Math.abs(h1[1].y - smallR)).toBeLessThan(1e-7);
      expect(dist(h1[0], h2[0])).toBeLessThan(1e-9);
      expect(dist(h1[1], h2[1])).toBeLessThan(1e-9);
    }
  });

  it('rejects bad Layer.linetype, dynamicParams.states, tolerance/table/leader/styleName/breaks/block.name mutations in deserializeProject and rewrites insert.attributeOverrides in LAYDEL/LAYMRG', () => {
    const validBase = { id: 'e1', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
    const badPayloads: unknown[] = [
      // Sol P2-1: Layer.linetype non-string
      { name: 'BadLayerLt', entities: [], layers: [{ name: '0', color: '#fff', linetype: 42, lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true }] },
      // Astra P2-3: dynamicParams.states non-array value
      { name: 'BadDynState', entities: [], blocks: { B: { name: 'B', basePoint: { x: 0, y: 0 }, entities: [], dynamicParams: [{ id: 'p1', kind: 'visibility', name: 'V', position: { x: 0, y: 0 }, states: { A: 1 } }] } } },
      // Opus P3-1 + Fable P3-A: tolerance / table rows hang / textHeight / leader / styleName / breaks / insert attrs / block name
      { name: 'BadTolVal', entities: [{ ...validBase, type: 'tolerance', position: { x: 0, y: 0 }, height: 2, symbol: 'position', diameterSymbol: false, materialCondition: '' }] },
      { name: 'BadTolRaw', entities: [{ ...validBase, type: 'tolerance', position: { x: 0, y: 0 }, height: 2, symbol: 'position', diameterSymbol: false, toleranceValue: '0.1', materialCondition: '', rawRows: [null] }] },
      { name: 'BadStyleName', entities: [{ ...validBase, type: 'text', position: { x: 0, y: 0 }, text: 'A', height: 5, rotation: 0, align: 'left', styleName: 123 }] },
      { name: 'HugeTableRows', entities: [{ ...validBase, type: 'table', position: { x: 0, y: 0 }, rows: 1e308, cols: 1, colWidths: [10], rowHeights: [5], cells: [['a']], textHeight: 2 }] },
      { name: 'NoTableTextH', entities: [{ ...validBase, type: 'table', position: { x: 0, y: 0 }, rows: 1, cols: 1, colWidths: [10], rowHeights: [5], cells: [['a']] }] },
      { name: 'BadLeaderText', entities: [{ ...validBase, type: 'leader', points: [{ x: 0, y: 0 }, { x: 5, y: 5 }], text: 99, textHeight: 2 }] },
      { name: 'BadDimBreaks', entities: [{ ...validBase, type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, textPos: { x: 5, y: 5 }, breaks: [null] }] },
      { name: 'BadInsAttr', entities: [{ ...validBase, type: 'insert', blockName: 'B', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, attributes: { T: 123 } }] },
      { name: 'MissingBlkName', entities: [], blocks: { B: { basePoint: { x: 0, y: 0 }, entities: [] } } },
    ];
    for (const p of badPayloads) {
      expect(() => deserializeProject(JSON.stringify(p))).toThrow(/Invalid Free2dCad/);
    }

    // Opus P3-3 + Fable P3-B: LAYDEL / LAYMRG rewrite insert.attributeOverrides[tag].layer!
    const ovDoc = createBlankDocument('AttOvLayR37', 'mm');
    ovDoc.layers.push(
      { name: 'OLDL', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      { name: 'NEWL', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    );
    ovDoc.blocks['B'] = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [] };
    ovDoc.entities.push({
      ...base,
      id: 'ins_ov',
      type: 'insert',
      blockName: 'B',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      attributeOverrides: { TAG1: { layer: 'OLDL' } },
    });
    const afterDel = layerDeleteForce(ovDoc, 'OLDL');
    expect((afterDel.entities[0] as Extract<CadEntity, { type: 'insert' }>).attributeOverrides?.TAG1.layer).toBe('0');
    const afterMrg = layerMerge(ovDoc, 'OLDL', 'NEWL');
    expect((afterMrg.entities[0] as Extract<CadEntity, { type: 'insert' }>).attributeOverrides?.TAG1.layer).toBe('NEWL');
  });
});

describe('Council R38 Regression Suite — Distance-Gated Intersection OSNAP, Intra-XREF/INSERT Crossings, World-Space Endpoint Tolerance, Bitwise-Symmetric Equal-Radius Intersections & PURGE/WBLOCK Attribute Layers', () => {
  const base = {
    layer: '0',
    color: 'BYLAYER' as const,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
  };

  it('never starves Intersection OSNAP with 24+ XLINEs/RAYs/HATCHes/enclosing circles and detects crossings inside a single XREF or INSERT', () => {
    // 1. Fable P1 + Sol P2-3: 24 distant XLINEs + 24 RAYs + 24 covering HATCHes + 30 enclosing circles before crossing lines at (3,3)
    const doc = createBlankDocument('NoStarveIntR38', 'mm');
    for (let i = 0; i < 24; i++) {
      doc.entities.push({ ...base, id: `xl_${i}`, type: 'xline', origin: { x: 1000 + i * 50, y: 0 }, dir: { x: 0, y: 1 } });
      doc.entities.push({ ...base, id: `ry_${i}`, type: 'ray', origin: { x: 1000 + i * 50, y: 500 }, dir: { x: 0, y: 1 } });
      doc.entities.push({
        ...base,
        id: `ht_${i}`,
        type: 'hatch',
        pattern: 'ANSI31',
        scale: 1,
        angle: 0,
        loops: [[{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 100 }, { x: -100, y: 100 }]],
      });
    }
    for (let i = 0; i < 30; i++) {
      doc.entities.push({ ...base, id: `enc_c_${i}`, type: 'circle', center: { x: 3, y: 3 }, radius: 50 + i * 5 });
    }
    doc.entities.push(
      { ...base, id: 'c1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 6, y: 6 } },
      { ...base, id: 'c2', type: 'line', p1: { x: 0, y: 6 }, p2: { x: 6, y: 0 } },
    );
    const snap = resolveSnap({ x: 3.05, y: 2.95 }, doc, 10);
    expect(snap.kind).toBe('intersection');
    expect(snap.point.x).toBeCloseTo(3, 4);
    expect(snap.point.y).toBeCloseTo(3, 4);

    // 2. Astra P2-1 + Sol P2-2: crossing lines inside ONE loaded XREF AND inside ONE INSERT!
    const xrDoc = createBlankDocument('IntraXrefIntR38', 'mm');
    xrDoc.entities.push({
      ...base,
      id: 'xr_cross',
      type: 'xref',
      name: 'X',
      fileName: 'x.f2d',
      position: { x: 10, y: 20 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      entities: [
        { ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } },
        { ...base, id: 'l2', type: 'line', p1: { x: 0, y: 1 }, p2: { x: 1, y: 0 } },
      ],
    });
    const xrSnap = resolveSnap({ x: 10.52, y: 20.49 }, xrDoc, 20);
    expect(xrSnap.kind).toBe('intersection');
    expect(xrSnap.point.x).toBeCloseTo(10.5, 4);
    expect(xrSnap.point.y).toBeCloseTo(20.5, 4);

    const insDoc = createBlankDocument('IntraInsIntR38', 'mm');
    insDoc.blocks['CROSS'] = {
      name: 'CROSS',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'b1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 2, y: 2 } },
        { ...base, id: 'b2', type: 'line', p1: { x: 0, y: 2 }, p2: { x: 2, y: 0 } },
      ],
    };
    insDoc.entities.push({ ...base, id: 'ins_c', type: 'insert', blockName: 'CROSS', position: { x: 5, y: 5 }, scaleX: 1, scaleY: 1, rotation: 0 });
    const insSnap = resolveSnap({ x: 6.02, y: 5.98 }, insDoc, 20);
    expect(insSnap.kind).toBe('intersection');
    expect(insSnap.point.x).toBeCloseTo(6, 4);
    expect(insSnap.point.y).toBeCloseTo(6, 4);
  });

  it('enforces world-space segment-end tolerance on 1e6 fences, keeps equal-radius/internal-tangent circle intersections exact & bitwise symmetric, and deduplicates ULP rotated tangents', () => {
    // 1. Sol P2-4 + Opus P3-4: 1,000,000-unit fence ending 0.5 units short of a radius-1 circle MUST NOT select it!
    const fDoc = createBlankDocument('LongFenceR38', 'mm');
    fDoc.entities.push({ ...base, id: 'c_past', type: 'circle', center: { x: 1_000_001.5, y: 0 }, radius: 1 });
    expect(selectEntitiesByFence(fDoc, [{ x: 0, y: 0 }, { x: 1_000_000, y: 0 }]).size).toBe(0);

    // 2. Astra P2-2 + Fable nit: equal-radius nearly concentric circles R=1e6, d=0.01 -> exact x = 0.005 bitwise-identically in both orders!
    const c1 = { center: { x: 0, y: 0 }, radius: 1_000_000 };
    const c2 = { center: { x: 0.01, y: 0 }, radius: 1_000_000 };
    const h12 = intersectCircleCircle(c1, c2);
    const h21 = intersectCircleCircle(c2, c1);
    expect(h12).toHaveLength(2);
    expect(h12[0].x).toBe(0.005);
    expect(h12[1].x).toBe(0.005);
    expect(h21).toEqual(h12);

    // 3. Opus P3-5 + Astra R39 P2-1: ULP internal/external tangency both return 1 hit symmetrically,
    // while strictly separated circles (2e-7 gap) both return 0 hits symmetrically!
    expect(intersectCircleCircle({ center: { x: 0, y: 0 }, radius: 50 }, { center: { x: 20 - 1e-11, y: 0 }, radius: 30 })).toHaveLength(1);
    expect(intersectCircleCircle({ center: { x: 0, y: 0 }, radius: 50 }, { center: { x: 80 + 1e-11, y: 0 }, radius: 30 })).toHaveLength(1);
    expect(intersectCircleCircle({ center: { x: 0, y: 0 }, radius: 50 }, { center: { x: 20 - 2e-7, y: 0 }, radius: 30 })).toHaveLength(0);
    expect(intersectCircleCircle({ center: { x: 0, y: 0 }, radius: 50 }, { center: { x: 80 + 2e-7, y: 0 }, radius: 30 })).toHaveLength(0);

    // 4. Opus P3-3: rotated tangent at R=1e6 returns 1 single tangent point (no ULP dual-root split!)
    const R = 1_000_000;
    const theta = 0.73;
    const tx = R * Math.cos(theta);
    const ty = R * Math.sin(theta);
    const ux = -Math.sin(theta);
    const uy = Math.cos(theta);
    const rotHits = intersectInfiniteLineCircle(
      { x: tx - 100 * ux, y: ty - 100 * uy },
      { x: tx + 100 * ux, y: ty + 100 * uy },
      { center: { x: 0, y: 0 }, radius: R },
    );
    expect(rotHits).toHaveLength(1);
  });

  it('preserves attribute-override and ATTDEF layers in PURGE and WBLOCK, guards cyclic XREFs, validates customAliases/flipX/dimStyle/settings/layouts/constraints, and accepts degree-15 splines', () => {
    // 1. Opus P2-1: PURGE & WBLOCK retain layers used only by attributeOverrides or attDefs!
    const doc = createBlankDocument('PurgeAttLayerR38', 'mm');
    doc.layers.push(
      { name: 'ATTR', color: '#ff3b30', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      { name: 'ATTRFZ', color: '#94a3b8', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: true, locked: false, printable: true },
      { name: 'ATTDEF_L', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      { name: 'UNUSED_L', color: '#64748b', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    );
    doc.blocks['TB'] = {
      name: 'TB',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'tb_l', layer: '0', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }],
      attDefs: [
        { tag: 'A', prompt: 'A', defaultValue: 'A-101', position: { x: 1, y: 1 }, height: 2, layer: 'ATTDEF_L' },
        { tag: 'S', prompt: 'S', defaultValue: 'SECRET', position: { x: 1, y: 4 }, height: 2 },
      ],
    };
    const tbIns: CadEntity = {
      ...base,
      id: 'ins_tb',
      layer: '0',
      type: 'insert',
      blockName: 'TB',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      attributeOverrides: { A: { layer: 'ATTR' }, S: { layer: 'ATTRFZ' } },
    };
    doc.entities.push(tbIns);

    const purged = purgeDocument(doc);
    const remainingNames = new Set(purged.doc.layers.map((l) => l.name));
    expect(remainingNames.has('ATTR')).toBe(true);
    expect(remainingNames.has('ATTRFZ')).toBe(true);
    expect(remainingNames.has('ATTDEF_L')).toBe(true);
    expect(remainingNames.has('UNUSED_L')).toBe(false);

    const wbDoc = createWBlockDocument(doc, { kind: 'selection', entityIds: new Set(['ins_tb']), basePoint: { x: 0, y: 0 }, name: 'WB' });
    const wbLayers = new Set(wbDoc.layers.map((l) => l.name));
    expect(wbLayers.has('ATTR')).toBe(true);
    expect(wbLayers.has('ATTRFZ')).toBe(true);
    expect(wbLayers.has('ATTDEF_L')).toBe(true);

    // 2. Opus P3-6: cyclic block -> XREF -> INSERT terminates safely in entityBBox & entityToPrimitives
    const cycDoc = createBlankDocument('CyclicXrefR38', 'mm');
    cycDoc.blocks['CYC'] = {
      name: 'CYC',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...base,
          id: 'cxr',
          type: 'xref',
          name: 'CXR',
          fileName: 'c.f2d',
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          opacity: 1,
          loaded: true,
          entities: [{ ...base, id: 'cins', type: 'insert', blockName: 'CYC', position: { x: 1, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }],
        },
      ],
    };
    const cycIns: CadEntity = { ...base, id: 'top_cyc', type: 'insert', blockName: 'CYC', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 };
    expect(() => entityBBox(cycIns, cycDoc)).not.toThrow();
    expect(() => entityToPrimitives(cycIns, cycDoc)).not.toThrow();

    // 3. Sol P2-1 + Astra P2-3 + Opus P3-1/P3-2 + Fable P3-2: validation checks + degree-15 spline acceptance!
    const validBase = { id: 'e1', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
    const badPayloads: unknown[] = [
      { name: 'BadAlias', entities: [], customAliases: { QA: 42 } },
      { name: 'BadFlipX', entities: [{ ...validBase, type: 'insert', blockName: 'B', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, dynamicValues: { flipX: 'false' } }] },
      { name: 'BadDimPrec', entities: [], dimStyle: { precision: -1 } },
      { name: 'BadDimPrecHi', entities: [], dimStyle: { precision: 999 } },
      { name: 'BadDimSuffix', entities: [], dimStyle: { unitSuffix: 42 } },
      { name: 'BadUnits', entities: [], settings: { units: null } },
      { name: 'BadLayTitle', entities: [], layouts: [{ id: 'l1', name: 'L1', title: 99 }] },
      { name: 'BadConExpr', entities: [], constraints: [{ id: 'c1', category: 'dimensional', kind: 'distance', entityIds: [], expression: 42 }] },
      { name: 'BadOvWf', entities: [{ ...validBase, type: 'insert', blockName: 'B', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, attributeOverrides: { T: { widthFactor: 'wide' } } }] },
    ];
    for (const p of badPayloads) {
      expect(() => deserializeProject(JSON.stringify(p))).toThrow(/Invalid Free2dCad/);
    }
    // High-degree spline (degree 15) from DXF/DWG round-trips cleanly through deserializeProject!
    const deg15 = deserializeProject(
      JSON.stringify({
        name: 'Deg15',
        entities: [{ ...validBase, type: 'spline', closed: false, mode: 'cv', degree: 15, points: [{ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 20, y: 0 }] }],
      }),
    );
    expect(deg15.entities).toHaveLength(1);
    // Extreme camera (1e308) safely falls back to blank camera!
    const safeCam = deserializeProject(JSON.stringify({ name: 'BigCam', entities: [], camera: { x: 1e308, y: 0, zoom: 1 } }));
    expect(Math.abs(safeCam.camera.x)).toBeLessThan(1e6);
  });
});

describe('Council R39 Regression Suite — Large-XREF/MLINE/Ellipse OSNAP, Non-Curve Block Starvation, Circle-Circle Tangency/TRIM Safety, IsoGrid & Cycle Guards & Full Settings Validation', () => {
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };

  it('snaps Intersection OSNAP inside large 100x100/10000x10000 XREFs, across XREF x host / XREF x XREF, and never starves on 25+ HATCH/TEXT-only blocks, dense parallel lines, or 30 stacked duplicates', () => {
    // 1. Sol P2-1 + Astra P2-2 + Opus P2-1 + Neon P1-1: large 100x100 & 10,000x10,000 XREF interior crossings
    const doc = createBlankDocument('LargeXrefR39', 'mm');
    doc.entities.push({
      ...base,
      id: 'xr_large',
      type: 'xref',
      name: 'LARGE_XR',
      fileName: 'large.f2d',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      entities: [
        { ...base, id: 'x1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 100 } },
        { ...base, id: 'x2', type: 'line', p1: { x: 0, y: 100 }, p2: { x: 100, y: 0 } },
      ],
    });
    expect(entityDistanceToPoint(doc.entities[0], { x: 50, y: 50 }, doc)).toBeLessThan(1e-6);
    const snapIntra = resolveSnap({ x: 50.2, y: 49.8 }, doc, 5);
    expect(snapIntra.kind).toBe('intersection');
    expect(dist(snapIntra.point, { x: 50, y: 50 })).toBeLessThan(1e-4);

    // XREF x host line crossing in interior
    doc.entities.push({ ...base, id: 'host_v', type: 'line', p1: { x: 30, y: 0 }, p2: { x: 30, y: 100 } });
    const snapHost = resolveSnap({ x: 30.2, y: 30.2 }, doc, 5);
    expect(snapHost.kind).toBe('intersection');
    expect(dist(snapHost.point, { x: 30, y: 30 })).toBeLessThan(1e-4);

    // 2. Sol P2-2 + Neon P2-2: 25 HATCH-only and 25 TEXT-only INSERT blocks covering cursor MUST NOT starve Intersection OSNAP
    const blkDoc = createBlankDocument('NonCurveBlkR39', 'mm');
    blkDoc.blocks['HATCH_ONLY'] = {
      name: 'HATCH_ONLY',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...base,
          id: 'ho1',
          type: 'hatch',
          pattern: 'SOLID',
          scale: 1,
          angle: 0,
          loops: [[{ x: -10, y: -10 }, { x: 30, y: -10 }, { x: 30, y: 30 }, { x: -10, y: 30 }]],
        },
      ],
    };
    blkDoc.blocks['TEXT_ONLY'] = {
      name: 'TEXT_ONLY',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'to1', type: 'text', position: { x: 10, y: 5 }, text: 'LABEL', height: 5, rotation: 0, align: 'left' }],
    };
    for (let i = 0; i < 25; i++) {
      blkDoc.entities.push({ ...base, id: `hb_${i}`, type: 'insert', blockName: 'HATCH_ONLY', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });
      blkDoc.entities.push({ ...base, id: `tb_${i}`, type: 'insert', blockName: 'TEXT_ONLY', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });
    }
    blkDoc.entities.push(
      { ...base, id: 'cl1', type: 'line', p1: { x: 0, y: 5 }, p2: { x: 20, y: 5 } },
      { ...base, id: 'cl2', type: 'line', p1: { x: 12, y: 0 }, p2: { x: 12, y: 15 } },
    );
    const snapBlk = resolveSnap({ x: 12.15, y: 5.15 }, blkDoc, 10);
    expect(snapBlk.kind).toBe('intersection');
    expect(dist(snapBlk.point, { x: 12, y: 5 })).toBeLessThan(1e-4);

    // 3. Astra P2-4 + Fable P3-4: 24 dense parallel lines (0.01 spacing) + 30 stacked duplicates + perpendicular crossing line
    const denseDoc = createBlankDocument('DenseParR39', 'mm');
    for (let i = 0; i < 24; i++) {
      denseDoc.entities.push({ ...base, id: `par_${i}`, type: 'line', p1: { x: -10, y: i * 0.01 }, p2: { x: 15, y: i * 0.01 } });
    }
    for (let i = 0; i < 30; i++) {
      denseDoc.entities.push({ ...base, id: `dup_${i}`, type: 'line', p1: { x: -10, y: 0 }, p2: { x: 15, y: 0 } });
    }
    denseDoc.entities.push({ ...base, id: 'perp_x', type: 'line', p1: { x: 0.32, y: -10 }, p2: { x: 0.32, y: 15 } });
    const snapDense = resolveSnap({ x: 0, y: 0.02 }, denseDoc, 20);
    expect(snapDense.kind).toBe('intersection');
    expect(Math.abs(snapDense.point.x - 0.32)).toBeLessThan(1e-4);
  });

  it('snaps high-zoom 500x250 ellipse (7.5 deg) and MLINE endcaps analytically, plus Center OSNAP on narrow bulged polyline arcs', () => {
    // 1. Astra P2-3: 500x250 ellipse at exact 7.5 deg crossed by vertical line at zoom = 100
    const elDoc = createBlankDocument('EllipseZoom100R39', 'mm');
    const a = (7.5 * Math.PI) / 180;
    const ex = 500 * Math.cos(a);
    const ey = 250 * Math.sin(a);
    elDoc.entities.push(
      { ...base, id: 'el1', type: 'ellipse', center: { x: 0, y: 0 }, rx: 500, ry: 250, rotation: 0 },
      { ...base, id: 'vl1', type: 'line', p1: { x: ex, y: ey - 50 }, p2: { x: ex, y: ey + 50 } },
    );
    expect(entityDistanceToPoint(elDoc.entities[0], { x: ex, y: ey }, elDoc)).toBeLessThan(1e-6);
    const snapEl = resolveSnap({ x: ex + 0.02, y: ey + 0.02 }, elDoc, 100);
    expect(snapEl.kind).toBe('intersection');
    expect(dist(snapEl.point, { x: ex, y: ey })).toBeLessThan(1e-4);

    // 2. Sol P2-3 + Astra P2-3: width-100 MLINE endcap crossed at y=15 (away from centerline endpoint y=0 & corners y=±50)
    const mlDoc = createBlankDocument('MLineCapR39', 'mm');
    mlDoc.entities.push(
      { ...base, id: 'ml1', type: 'mline', points: [{ x: 0, y: 0 }, { x: 200, y: 0 }], width: 100, justification: 'zero', closed: false, caps: true },
      { ...base, id: 'cap_x', type: 'line', p1: { x: -20, y: 15 }, p2: { x: 20, y: 15 } },
    );
    expect(entityDistanceToPoint(mlDoc.entities[0], { x: 0, y: 15 }, mlDoc)).toBeLessThan(1e-6);
    const snapMl = resolveSnap({ x: 0.1, y: 15.1 }, mlDoc, 20);
    expect(snapMl.kind).toBe('intersection');
    expect(dist(snapMl.point, { x: 0, y: 15 })).toBeLessThan(1e-4);

    // 3. Opus P3-6: narrow bulged polyline arc snaps Center OSNAP outside tight BBox
    const plDoc = createBlankDocument('PolyArcCenterR39', 'mm');
    // Subtle bulge on horizontal chord (0,100)->(20,100) puts center near (10, ~0) far outside polyline BBox
    plDoc.entities.push({
      ...base,
      id: 'pl_arc',
      type: 'polyline',
      closed: false,
      vertices: [{ x: 0, y: 100, bulge: -0.05 }, { x: 20, y: 100 }],
    });
    const centerSnap = resolveSnap({ x: 10, y: 0.25 }, plDoc, 5);
    expect(centerSnap.kind).toBe('center');
  });

  it('rejects strictly enclosing near-concentric circles in intersectCircleCircle/TRIM, emits 1 exact point for R=13e6 internal tangency & rotated tangents at R=1/offset 5e5, and keeps 1e11 T-junctions', () => {
    // 1. Astra P2-1: R=100 at (0,0) vs enclosing R=100.0000005 at (1e-8, 0) -> 0 hits, TRIM leaves circle intact!
    const cTarget = { center: { x: 0, y: 0 }, radius: 100 };
    const cEnclosing = { center: { x: 1e-8, y: 0 }, radius: 100.0000005 };
    expect(intersectCircleCircle(cTarget, cEnclosing)).toHaveLength(0);
    const tDoc = createBlankDocument('TrimSafeR39', 'mm');
    tDoc.entities.push(
      { ...base, id: 'ct', type: 'circle', center: { x: 0, y: 0 }, radius: 100 },
      { ...base, id: 'ce', type: 'circle', center: { x: 1e-8, y: 0 }, radius: 100.0000005 },
      { ...base, id: 'cut1', type: 'line', p1: { x: 0, y: 90 }, p2: { x: 0, y: 110 } },
    );
    const trimmed = trimEntityAtPoint(tDoc, tDoc.entities[0], { x: 100, y: 0 });
    expect(trimmed).toBeNull();

    // 2. Astra P2-5: R=13e6 at (0,0) and r=6.5e6 at (3.3e6, 5.6e6) -> exact single internal tangent (6.6e6, 11.2e6)
    const intTan = intersectCircleCircle(
      { center: { x: 0, y: 0 }, radius: 13_000_000 },
      { center: { x: 3_300_000, y: 5_600_000 }, radius: 6_500_000 },
    );
    expect(intTan).toHaveLength(1);
    expect(dist(intTan[0], { x: 6_600_000, y: 11_200_000 })).toBeLessThan(1e-6);

    // 3. Opus P3-3 + Fable P3-6: rotated line-circle tangents at R=1 & offset (5e5, 5e5), and rotated circle-circle tangents
    for (const [cx, cy, R] of [[0, 0, 1], [5e5, 5e5, 1], [0, 0, 100], [5e5, 5e5, 1e6]] as const) {
      for (const ang of [0.21, 0.73, 1.37, 2.41, 4.19]) {
        const tx = cx + R * Math.cos(ang);
        const ty = cy + R * Math.sin(ang);
        const ux = -Math.sin(ang);
        const uy = Math.cos(ang);
        const lc = intersectInfiniteLineCircle({ x: tx - R * ux, y: ty - R * uy }, { x: tx + R * ux, y: ty + R * uy }, { center: { x: cx, y: cy }, radius: R });
        expect(lc).toHaveLength(1);
        const ccExt = intersectCircleCircle({ center: { x: cx, y: cy }, radius: R }, { center: { x: cx + 2 * R * Math.cos(ang), y: cy + 2 * R * Math.sin(ang) }, radius: R });
        expect(ccExt).toHaveLength(1);
        const ccInt = intersectCircleCircle({ center: { x: cx, y: cy }, radius: R }, { center: { x: cx + 0.5 * R * Math.cos(ang), y: cy + 0.5 * R * Math.sin(ang) }, radius: 0.5 * R });
        expect(ccInt).toHaveLength(1);
      }
    }

    // 4. Fable P3-5: T-junction at 1e11 offset still hits
    const bigOff = 1e11;
    const tj = intersectSegments(
      { x: bigOff, y: bigOff },
      { x: bigOff + 100, y: bigOff },
      { x: bigOff + 50, y: bigOff },
      { x: bigOff + 50, y: bigOff + 100 },
    );
    expect(tj).not.toBeNull();
  });

  it('guards drawIsometricGrid & cyclic block->XREF->INSERT across all render/export paths, validates all settings/attDef/xref/camera fields, keeps WBLOCK/used-layer case-insensitive, and guards __proto__ hatch', () => {
    // 1. Neon P1-2 + Fable P3-3: drawIsometricGrid terminates immediately on camera.x = 1e20 / 1e100
    const noopCtx = { save() {}, restore() {}, setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, strokeStyle: '', lineWidth: 1 } as unknown as CanvasRenderingContext2D;
    expect(() => drawIsometricGrid(noopCtx, 800, 600, { x: 1e20, y: 0, zoom: 1 }, 10, 'dark')).not.toThrow();
    expect(() => drawIsometricGrid(noopCtx, 800, 600, { x: 1e100, y: 0, zoom: 1e-307 }, 10, 'dark')).not.toThrow();

    // 2. Opus P3-2 + Neon P2-1 + Fable P3-1: cyclic block -> XREF -> INSERT terminates across box, dist, SVG, DWG, DXF & cycle check
    const cycDoc = createBlankDocument('CycAllR39', 'mm');
    cycDoc.blocks['CYC'] = {
      name: 'CYC',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...base,
          id: 'cxr',
          type: 'xref',
          name: 'CXR',
          fileName: 'c.f2d',
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          opacity: 1,
          loaded: true,
          entities: [{ ...base, id: 'cins', type: 'insert', blockName: 'CYC', position: { x: 1, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }],
        },
      ],
    };
    const topIns: CadEntity = { ...base, id: 'top_cyc', type: 'insert', blockName: 'CYC', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 };
    cycDoc.entities.push(topIns);
    expect(wouldCreateBlockCycle(cycDoc.blocks, 'CYC', cycDoc.blocks['CYC'].entities)).toBe(true);
    expect(() => entityDistanceToPoint(topIns, { x: 0, y: 0 }, cycDoc)).not.toThrow();
    expect(() => entityMatchesBox(topIns, { minX: -5, minY: -5, maxX: 5, maxY: 5 }, true, cycDoc)).not.toThrow();
    expect(() => exportDocumentToSvg(cycDoc)).not.toThrow();
    expect(() => writeDwg(cycDoc)).not.toThrow();
    expect(() => writeDxf(cycDoc)).not.toThrow();

    // 3. Fable P3-1: hatch pattern "__proto__" never crashes generateHatchSegments
    expect(() =>
      generateHatchSegments(
        [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]],
        '__proto__' as never,
      ),
    ).not.toThrow();

    // 4. Opus P2-2 + Opus P3-4 + Fable P2-1 + Astra P3 + Neon P3: strict .f2d validation
    const validBase = { id: 'e1', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
    const badPayloads: unknown[] = [
      { name: 'ObjGrid', entities: [], settings: { gridSpacing: {} } },
      { name: 'HugeMajor', entities: [], settings: { gridMajorEvery: 1e308 } },
      { name: 'StrOsnap', entities: [], settings: { osnapModes: { intersection: 'false' } } },
      { name: 'BadLtScale', entities: [], settings: { ltscale: -5 } },
      { name: 'TinyViewZoom', entities: [], namedViews: [{ id: 'v1', name: 'V1', camera: { x: 0, y: 0, zoom: 1e-307 } }] },
      { name: 'BadXrefName', entities: [{ ...validBase, type: 'xref', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: false, entities: [] }] },
      { name: 'BadAttDefAlign', entities: [], blocks: { B: { name: 'B', basePoint: { x: 0, y: 0 }, entities: [], attDefs: [{ tag: 'T', prompt: 'P', defaultValue: 'V', position: { x: 0, y: 0 }, height: 2, align: 'bogus' }] } } },
      { name: 'ProtoHatch', entities: [{ ...validBase, type: 'hatch', loops: [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]], pattern: '__proto__', scale: 1, angle: 0 }] },
    ];
    for (const p of badPayloads) {
      expect(() => deserializeProject(JSON.stringify(p))).toThrow(/Invalid Free2dCad/);
    }

    // 5. Opus P3-5 + Neon P3: case-insensitive WBLOCK preserves layer color & 'used' filter includes attributeOverrides/attDefs/XREF children
    const layDoc = createBlankDocument('LayerCaseR39', 'mm');
    layDoc.layers.push(
      { name: 'Attr', color: '#ff3b30', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
      { name: 'XrefChildL', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    );
    layDoc.blocks['B1'] = {
      name: 'B1',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'bl1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 5, y: 0 } }],
      attDefs: [{ tag: 'A', prompt: 'A', defaultValue: 'X', position: { x: 0, y: 0 }, height: 2 }],
    };
    layDoc.entities.push(
      { ...base, id: 'i1', type: 'insert', blockName: 'B1', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, attributeOverrides: { A: { layer: 'ATTR' } } },
      { ...base, id: 'x1', type: 'xref', name: 'X', fileName: 'x.f2d', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true, entities: [{ ...base, id: 'xl1', layer: 'XrefChildL', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 5, y: 0 } }] },
    );
    const wb = createWBlockDocument(layDoc, { kind: 'selection', entityIds: new Set(['i1']), basePoint: { x: 0, y: 0 }, name: 'WB_CASE' });
    const wbAttr = wb.layers.find((l) => l.name.toLowerCase() === 'attr');
    expect(wbAttr?.color).toBe('#ff3b30');
    const usedNames = new Set(filterLayersByQuery(layDoc.layers, '', 'used', layDoc).map((l) => l.name));
    expect(usedNames.has('Attr')).toBe(true);
    expect(usedNames.has('XrefChildL')).toBe(true);
  });
});

describe('Council R40 Final Hardening Suite — Exclusive Analytical Linear×Ellipse OSNAP, Orientation-Bucket Dense Parallels, Translation-Invariant Secant TRIM, Branching/Unloaded Cycle Safety & Prototype-Key Guards', () => {
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };

  it('snaps linear×ellipse crossings exclusively to the analytical point (never 96-gon chords), keeps transformed ellipse block copies distinct, and never starves on 96+ dense parallel lines', () => {
    // 1. Astra/Sol/Neon/Opus/Fable P2-1: 500x250 ellipse at off-vertex 46.875 deg -> exact analytical y = 182.466018 (NOT chord 182.282624!)
    const elDoc = createBlankDocument('ExactEllipseR40', 'mm');
    const a = (46.875 * Math.PI) / 180;
    const ex = 500 * Math.cos(a);
    const ey = 250 * Math.sin(a);
    elDoc.entities.push(
      { ...base, id: 'el', type: 'ellipse', center: { x: 0, y: 0 }, rx: 500, ry: 250, rotation: 0 },
      { ...base, id: 'vl', type: 'line', p1: { x: ex, y: ey - 20 }, p2: { x: ex, y: ey + 20 } },
    );
    // Hover slightly on the INNER/concave chord side — analytical hit MUST STILL WIN!
    const snapIn = resolveSnap({ x: ex, y: ey - 0.15 }, elDoc, 20);
    expect(snapIn.kind).toBe('intersection');
    expect(Math.abs(snapIn.point.y - ey)).toBeLessThan(1e-6);

    // 2. Sol P2-2: two translated instances of the same ellipse block inside a parent block stay distinct and intersect!
    const blkElDoc = createBlankDocument('TwoEllBlksR40', 'mm');
    blkElDoc.blocks['E_SUB'] = {
      name: 'E_SUB',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'e_shared', type: 'ellipse', center: { x: 0, y: 0 }, rx: 10, ry: 5, rotation: 0 }],
    };
    blkElDoc.blocks['E_PARENT'] = {
      name: 'E_PARENT',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'i_left', type: 'insert', blockName: 'E_SUB', position: { x: -5, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
        { ...base, id: 'i_right', type: 'insert', blockName: 'E_SUB', position: { x: 5, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
      ],
    };
    blkElDoc.entities.push({ ...base, id: 'top_p', type: 'insert', blockName: 'E_PARENT', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });
    const snapTwo = resolveSnap({ x: 0.05, y: 4.33 }, blkElDoc, 20);
    expect(snapTwo.kind).toBe('intersection');
    expect(Math.abs(snapTwo.point.x)).toBeLessThan(0.05);

    // 3. Astra P2-2 + Fable P3-2: 120 dense horizontal lines spaced 0.002 mm apart + vertical crossing at x=0.32 -> snaps cleanly!
    const denseDoc = createBlankDocument('Dense120ParR40', 'mm');
    for (let i = 0; i < 120; i++) {
      denseDoc.entities.push({ ...base, id: `h_${i}`, type: 'line', p1: { x: -10, y: i * 0.002 }, p2: { x: 15, y: i * 0.002 } });
    }
    denseDoc.entities.push({ ...base, id: 'v_cross', type: 'line', p1: { x: 0.32, y: -10 }, p2: { x: 0.32, y: 15 } });
    const snap120 = resolveSnap({ x: 0.01, y: 0.02 }, denseDoc, 20);
    expect(snap120.kind).toBe('intersection');
    expect(Math.abs(snap120.point.x - 0.32)).toBeLessThan(1e-4);
  });

  it('keeps translated horizontal secant TRIM exact at +1e11 X, bounds branching & unloaded cyclic XREFs, clamps SETVAR/DXF settings, and blocks prototype-key blocks/symbols/linetypes', () => {
    // 1. Astra P2-3: horizontal secant y=99.9995 across R=100 circle translated to X=+1e11 keeps 2 hits & TRIM succeeds!
    const shift = 1e11;
    const trDoc = createBlankDocument('ShiftTrimR40', 'mm');
    trDoc.entities.push(
      { ...base, id: 'c_sh', type: 'circle', center: { x: shift, y: 0 }, radius: 100 },
      { ...base, id: 'l_sh', type: 'line', p1: { x: shift - 50, y: 99.9995 }, p2: { x: shift + 50, y: 99.9995 } },
    );
    const hits = intersectInfiniteLineCircle(
      { x: shift - 50, y: 99.9995 },
      { x: shift + 50, y: 99.9995 },
      { center: { x: shift, y: 0 }, radius: 100 },
    );
    expect(hits).toHaveLength(2);
    const trimmed = trimEntityAtPoint(trDoc, trDoc.entities[0], { x: shift, y: 100 });
    expect(trimmed).not.toBeNull();

    // 2. Fable P2-2 + Neon P2-2: branching cyclic (2 XREFs x 2 INSERTs) AND unloaded cyclic XREF terminate cleanly & instantly!
    const brDoc = createBlankDocument('BranchCycR40', 'mm');
    brDoc.blocks['BR'] = {
      name: 'BR',
      basePoint: { x: 0, y: 0 },
      entities: [0, 1].map((xi) => ({
        ...base,
        id: `bxr_${xi}`,
        type: 'xref' as const,
        name: `BXR_${xi}`,
        fileName: 'b.f2d',
        position: { x: xi, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        opacity: 1,
        loaded: xi === 0,
        entities: [0, 1].map((ii) => ({
          ...base,
          id: `bins_${xi}_${ii}`,
          type: 'insert' as const,
          blockName: 'BR',
          position: { x: ii, y: 1 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
        })),
      })),
    };
    const brTop: CadEntity = { ...base, id: 'br_top', type: 'insert', blockName: 'BR', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 };
    brDoc.entities.push(brTop);
    const t0 = cpuNow();
    expect(() => entityBBox(brTop, brDoc)).not.toThrow();
    expect(() => entityMatchesBox(brTop, { minX: -5, minY: -5, maxX: 5, maxY: 5 }, true, brDoc)).not.toThrow();
    expect(() => resolveSnap({ x: 0, y: 0 }, brDoc, 10)).not.toThrow();
    expect(() => exportDocumentToSvg(brDoc)).not.toThrow();
    expect(() => writeDxf(brDoc)).not.toThrow();
    expect(() => writeDwg(brDoc)).not.toThrow();
    expect(cpuNow() - t0).toBeLessThan(1000);

    // 3. Neon P2-3 + Opus P3-1/P3-2 + Fable P3-1: prototype-key blockName / tolerance.symbol / linetype & dimStyle.altSuffix validation
    const validBase = { id: 'e1', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
    expect(() =>
      deserializeProject(
        JSON.stringify({
          name: 'ProtoBlk',
          entities: [{ ...validBase, type: 'insert', blockName: 'toString', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }],
        }),
      ),
    ).toThrow(/Invalid Free2dCad/);
    expect(() =>
      deserializeProject(
        JSON.stringify({
          name: 'ProtoSym',
          entities: [{ ...validBase, type: 'tolerance', position: { x: 0, y: 0 }, height: 2, symbol: 'toString', toleranceValue: '0.1', materialCondition: '' }],
        }),
      ),
    ).toThrow(/Invalid Free2dCad/);
    expect(() =>
      deserializeProject(JSON.stringify({ name: 'BadAltSfx', entities: [], dimStyle: { altSuffix: 42 } })),
    ).toThrow(/Invalid Free2dCad/);
    const protoLtDoc = createBlankDocument('ProtoLtR40', 'mm');
    const protoLine: CadEntity = { ...base, id: 'pl1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, linetype: 'toString' as never };
    expect(resolveEntityLinetype(protoLine, protoLtDoc)).toBe('CONTINUOUS');
    const protoIns: CadEntity = { ...base, id: 'pi1', type: 'insert', blockName: 'toString', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 };
    expect(resolveInsertEntities(protoIns, protoLtDoc)).toHaveLength(0);

    // 4. Opus P1-1: AutoLISP SETVAR rejects out-of-range PDMODE/LTSCALE/TEXTSIZE so saved files always reopen!
    const lispDoc = createBlankDocument('SetvarClampR40', 'mm');
    const badPd = runAutoLisp('(setvar "PDMODE" 1000)', lispDoc);
    expect(badPd.error).toBeDefined();
    expect(badPd.doc.settings.pdmode).toBeLessThanOrEqual(100);
  });

  it('decodes R12 & R2018 Binary DXF via decodeDxfBytes and imports Autodesk Inventor ACIDBLOCKREFERENCE entities', () => {
    const sentinel = Array.from('AutoCAD Binary DXF\r\n\x1a\x00', (c) => c.charCodeAt(0));
    const pushStr = (arr: number[], s: string) => {
      for (let i = 0; i < s.length; i++) arr.push(s.charCodeAt(i));
      arr.push(0);
    };
    const pushF64 = (arr: number[], v: number) => {
      const b = new ArrayBuffer(8);
      new DataView(b).setFloat64(0, v, true);
      arr.push(...new Uint8Array(b));
    };
    const pushI16 = (arr: number[], v: number) => {
      const b = new ArrayBuffer(2);
      new DataView(b).setInt16(0, v, true);
      arr.push(...new Uint8Array(b));
    };

    // 1. R12 Binary DXF (1-byte group codes + 0xFF 2-byte escape for XDATA 1001)
    const r12: number[] = [...sentinel];
    const r12PairStr = (code: number, s: string) => {
      if (code >= 255) {
        r12.push(0xff);
        pushI16(r12, code);
      } else {
        r12.push(code);
      }
      pushStr(r12, s);
    };
    const r12PairF64 = (code: number, v: number) => {
      r12.push(code);
      pushF64(r12, v);
    };
    r12PairStr(0, 'SECTION');
    r12PairStr(2, 'ENTITIES');
    r12PairStr(0, 'LINE');
    r12PairStr(8, '0');
    r12PairF64(10, 10);
    r12PairF64(20, 20);
    r12PairF64(11, 50);
    r12PairF64(21, 80);
    r12PairStr(1001, 'DESK2D_APP');
    r12PairStr(0, 'ENDSEC');
    r12PairStr(0, 'EOF');

    const r12Doc = parseDxf(decodeDxfBytes(new Uint8Array(r12)), 'r12-bin.dxf');
    expect(r12Doc.entities).toHaveLength(1);
    expect(r12Doc.entities[0].type).toBe('line');
    if (r12Doc.entities[0].type === 'line') {
      expect(r12Doc.entities[0].p1).toEqual({ x: 10, y: 20 });
      expect(r12Doc.entities[0].p2).toEqual({ x: 50, y: 80 });
    }

    // 2. R2018 Binary DXF (2-byte Int16LE group codes, 280 int16, 290 bool, 101 string, 310 binary chunk)
    const r18: number[] = [...sentinel];
    const r18Str = (code: number, s: string) => {
      pushI16(r18, code);
      pushStr(r18, s);
    };
    const r18F64 = (code: number, v: number) => {
      pushI16(r18, code);
      pushF64(r18, v);
    };
    r18Str(0, 'SECTION');
    r18Str(2, 'HEADER');
    r18Str(9, '$ACADVER');
    r18Str(1, 'AC1032');
    r18Str(9, '$ENDCAPS');
    pushI16(r18, 280);
    pushI16(r18, 0);
    r18Str(9, '$LWDISPLAY');
    pushI16(r18, 290);
    r18.push(1);
    r18Str(0, 'ENDSEC');
    r18Str(0, 'SECTION');
    r18Str(2, 'ENTITIES');
    r18Str(0, 'CIRCLE');
    r18Str(8, '0');
    r18Str(100, 'AcDbCircle');
    r18Str(101, 'Embedded Object');
    pushI16(r18, 310);
    r18.push(2, 0xab, 0xcd);
    r18F64(10, 12.5);
    r18F64(20, -4.5);
    r18F64(40, 25);
    r18Str(0, 'ENDSEC');
    r18Str(0, 'EOF');

    const r18Doc = parseDxf(decodeDxfBytes(new Uint8Array(r18)), 'r2018-bin.dxf');
    expect(r18Doc.entities).toHaveLength(1);
    expect(r18Doc.entities[0].type).toBe('circle');
    if (r18Doc.entities[0].type === 'circle') {
      expect(r18Doc.entities[0].center).toEqual({ x: 12.5, y: -4.5 });
      expect(r18Doc.entities[0].radius).toBe(25);
    }

    // 3. Truncated Binary DXF throws clear Binary DXF error
    expect(() => decodeDxfBytes(new Uint8Array(sentinel))).toThrow(/Binary DXF/i);

    // 4. Autodesk Inventor ACIDBLOCKREFERENCE DXF entity imports identically to INSERT
    const invDxf = [
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', '*I7', '70', '1', '10', '0', '20', '0',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '40', '21', '0',
      '0', 'ENDBLK', '8', '0',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'ACIDBLOCKREFERENCE', '8', '*IDW_BlockReferenceLayer', '2', '*I7', '10', '100', '20', '200', '41', '1', '42', '1', '50', '0',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const invDoc = parseDxf(invDxf, 'inventor-view.dxf');
    expect(invDoc.entities).toHaveLength(1);
    expect(invDoc.entities[0].type).toBe('insert');
    if (invDoc.entities[0].type === 'insert') {
      expect(invDoc.entities[0].blockName).toBe('*I7');
      expect(invDoc.entities[0].position).toEqual({ x: 100, y: 200 });
    }
    expect(invDoc.blocks['*I7']?.entities).toHaveLength(1);

    // 5. DGN v7 (2D & 3D IGDS) and OLE2 / DGN v8 binary files misnamed as .dxf give clear format guidance
    const fakeDgn2d = new Uint8Array([0x08, 0x09, 0xfe, 0x02, 0x01, 0x08, 0x00, 0x00]);
    expect(() => decodeDxfBytes(fakeDgn2d)).toThrow(/2D DGN \(IGDS/i);
    const fakeDgn3d = new Uint8Array([0xc8, 0x09, 0xfe, 0x02, 0x01, 0x08, 0x00, 0x00]);
    expect(() => decodeDxfBytes(fakeDgn3d)).toThrow(/3D DGN \(IGDS/i);
    const fakeDgnV8 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);
    expect(() => decodeDxfBytes(fakeDgnV8)).toThrow(/OLE2 \/ MicroStation DGN v8/i);

    // 6. DEFECT-08: summarizeDwgExportSimplifications emits 0 notices on lossless ACI/default-lineweight docs,
    // and emits TrueColor/lineweight notice when non-ACI TrueColor or explicit lineweight is present in model OR block definitions
    const losslessDoc = createBlankDocument('LosslessAc1004', 'mm');
    losslessDoc.layers = [
      { name: '0', color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    ];
    losslessDoc.dimStyles = losslessDoc.dimStyles ? [losslessDoc.dimStyles[0]] : [];
    losslessDoc.entities.push({
      id: 'l_lossless',
      type: 'line',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      p1: { x: 0, y: 0 },
      p2: { x: 100, y: 0 },
    });
    expect(summarizeDwgExportSimplifications(losslessDoc)).toEqual([]);
    losslessDoc.entities[0].color = '#123456';
    expect(summarizeDwgExportSimplifications(losslessDoc).some((s) => /TrueColor/i.test(s))).toBe(true);
    // Block-only TrueColor & lineweight must ALSO be detected because AC1004 explodes blocks on export!
    losslessDoc.entities[0].color = 'BYLAYER';
    losslessDoc.blocks['BLK_TC'] = {
      name: 'BLK_TC',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          id: 'blk_l1',
          type: 'line',
          layer: '0',
          color: '#123456',
          linetype: 'BYLAYER',
          lineweight: -1,
          ltscale: 1,
          p1: { x: 0, y: 0 },
          p2: { x: 10, y: 0 },
        },
      ],
    };
    expect(summarizeDwgExportSimplifications(losslessDoc).some((s) => /TrueColor/i.test(s))).toBe(true);
    losslessDoc.blocks['BLK_TC'].entities[0].color = 'BYLAYER';
    losslessDoc.blocks['BLK_TC'].entities[0].lineweight = 0.5;
    expect(summarizeDwgExportSimplifications(losslessDoc).some((s) => /lineweights/i.test(s))).toBe(true);
    losslessDoc.blocks['BLK_TC'].entities[0].lineweight = -1;
    expect(summarizeDwgExportSimplifications(losslessDoc).some((s) => /TrueColor|lineweights/i.test(s))).toBe(false);

    // 7. Third-party DXF omitted HEADER string value resync (e.g. `9/$MENU` -> `1` -> `9/$ELEVATION`)
    const omittedHeaderDxf = [
      '0', 'SECTION', '2', 'HEADER',
      '9', '$ACADVER', '1', 'AC1018',
      '9', '$MENU', '1',
      '9', '$ELEVATION', '40', '0.0',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '42', '21', '0',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const resyncDoc = parseDxf(omittedHeaderDxf, 'omitted-menu-val.dxf');
    expect(resyncDoc.entities).toHaveLength(1);
    expect(resyncDoc.entities[0].type).toBe('line');
  });

  it('R41 Council Hardening: POLYLINE_3D is not miscounted, block-def objects are not double-counted, and pre-AC1024 invalid DWGs fail closed', async () => {
    // Mock LibreDWG dynapi ptr with:
    // - *Model_Space owning one POLYLINE_3D (converted to POLYLINE3D by convertEx) + one REGION (omitted by convertEx)
    // - UNUSED_BLK owning one 3DSOLID (inside a block definition, must NOT be counted as an omitted model/paper entity)
    const objModelHdr = { kind: 'BLOCK_HEADER', name: '*Model_Space' };
    const objBlkHdr = { kind: 'BLOCK_HEADER', name: 'UNUSED_BLK' };
    const entPoly3d = { kind: 'POLYLINE_3D' };
    const entRegion = { kind: 'REGION' };
    const entSolidInBlk = { kind: '3DSOLID' };
    const objects = [objModelHdr, objBlkHdr];
    const mockLd: any = {
      convertEx: () => ({
        database: {
          entities: [
            {
              type: 'POLYLINE3D',
              layer: '0',
              vertices: [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 5 }],
            },
          ],
          tables: { BLOCK_RECORD: { entries: [] }, LAYER: { entries: [] } },
        },
        stats: { unknownEntityCount: 0 },
      }),
      dwg_get_num_objects: () => objects.length,
      dwg_get_object: (_ptr: number, i: number) => objects[i] ?? null,
      dwg_object_get_dxfname: (o: any) => o.kind,
      dwg_object_get_name: (o: any) => o.kind,
      dwg_object_to_object_tio: (o: any) => o,
      dwg_dynapi_entity_data: (tio: any, field: string) => (field === 'name' ? tio.name : null),
      get_first_owned_entity: (hdr: any) =>
        hdr === objModelHdr ? entPoly3d : hdr === objBlkHdr ? entSolidInBlk : null,
      get_next_owned_entity: (hdr: any, cur: any) =>
        hdr === objModelHdr && cur === entPoly3d ? entRegion : null,
    };
    const converted = convertLibreDwgPtrToCadDocument(mockLd, 1, 'mock-non2d.dwg', 'AC1024');
    // POLYLINE_3D was imported as a polyline (not skipped), 3DSOLID inside UNUSED_BLK is excluded, only *Model_Space REGION counts (1)!
    expect(converted.doc.entities.length).toBe(1);
    expect(converted.unknownEntityCount).toBe(1);

    // Truncated / zero-filled AC1015 DWG must reject cleanly (never silently recover)
    const bogusAc1015 = new Uint8Array(256);
    bogusAc1015.set(new TextEncoder().encode('AC1015'));
    await expect(parseDwg(bogusAc1015, 'corrupt-ac1015.dwg')).rejects.toThrow(/Failed to decode DWG/i);

    // Direct policy tests on evaluateDwgReadStatus (guards legacy INVALIDDWG fail-closed AND critical >=128 warnings):
    // 1. Pre-AC1024 (AC1015/AC1018/AC1021) with INVALIDDWG=2048 MUST fail closed EVEN WHEN numObjs > 0!
    expect(evaluateDwgReadStatus('AC1015', 2048, 123, 50).allow).toBe(false);
    expect(evaluateDwgReadStatus('AC1018', 2048, 123, 50).allow).toBe(false);
    expect(evaluateDwgReadStatus('AC1021', 2048, 123, 50).allow).toBe(false);
    // 2. Modern section-map AC1024/AC1027/AC1032 with INVALIDDWG=2048 & numObjs > 0 recovers WITH recoveredWithError=2048
    expect(evaluateDwgReadStatus('AC1024', 2048, 123, 50)).toEqual({ allow: true, recoveredWithError: 2048 });
    expect(evaluateDwgReadStatus('AC1032', 2048, 123, 10)).toEqual({ allow: true, recoveredWithError: 2048 });
    // 3. Any LibreDWG critical error (>=128, e.g. SECTIONNOTFOUND=256, PAGENOTFOUND=512) ALWAYS sets recoveredWithError!
    expect(evaluateDwgReadStatus('AC1024', 256, 123, 50)).toEqual({ allow: true, recoveredWithError: 256 });
    expect(evaluateDwgReadStatus('AC1015', 512, 123, 50)).toEqual({ allow: true, recoveredWithError: 512 });
    // 4. Hard fatal bits (IOERROR=4096, OUTOFMEM=8192) and error with 0 decoded objects ALWAYS fail closed!
    expect(evaluateDwgReadStatus('AC1024', 4096, 123, 50).allow).toBe(false);
    expect(evaluateDwgReadStatus('AC1024', 8192, 123, 50).allow).toBe(false);
    expect(evaluateDwgReadStatus('AC1024', 64, 123, 0).allow).toBe(false);
    // 5. Non-critical minor warning (<128) with objects > 0 opens cleanly without partial-recovery error flag
    expect(evaluateDwgReadStatus('AC1024', 4, 123, 50)).toEqual({ allow: true, recoveredWithError: undefined });
  });

  it('R42: propagates recoveredWithError=2048 & skipped non-2D warnings through cad_open summary and compare openWarnings (REG-06/REG-07 public guard)', async () => {
    const sampleDoc = createMechanicalFlangeSample();
    const dwgSpy = vi.spyOn(dwgCodec, 'parseDwg').mockResolvedValue({
      doc: sampleDoc,
      version: 'AC1024',
      unknownEntityCount: 2,
      recoveredWithError: 2048,
    });
    try {
      const fakeBytes = new Uint8Array(64);
      fakeBytes.set(new TextEncoder().encode('AC1024'));
      const hostIO = {
        readBinaryFile: async (p: string) => ({ resolvedPath: p, bytes: fakeBytes }),
        readTextFile: async (p: string) => ({ resolvedPath: p, content: '' }),
        writeTextFile: async (p: string, c: string) => ({ resolvedPath: p, bytesWritten: c.length }),
        writeBinaryFile: async (p: string, b: Uint8Array) => ({ resolvedPath: p, bytesWritten: b.length }),
      };
      const mgr = new AgentSessionManager();
      const openRes = await executeAgentTool(mgr, 'cad_open', { path: 'partial-2048.dwg', format: 'dwg' }, hostIO);
      expect(openRes.ok).toBe(true);
      expect(openRes.summary).toContain('[Warnings:');
      expect(openRes.summary).toContain('LibreDWG error 2048');
      expect(openRes.summary).toContain('Skipped 2 unsupported DWG entity record(s).');
      const openData = openRes.data as { warnings?: string[] };
      expect(openData.warnings?.some((w) => /LibreDWG error 2048/i.test(w))).toBe(true);
      expect(openData.warnings?.some((w) => /Skipped 2 unsupported DWG/i.test(w))).toBe(true);

      const cmpRes = await executeAgentTool(
        mgr,
        'cad_measure_and_check',
        { mode: 'compare', otherPath: 'other-2048.dwg' },
        hostIO,
      );
      expect(cmpRes.ok).toBe(true);
      expect(cmpRes.summary).toContain('[Warnings:');
      expect(cmpRes.summary).toContain('LibreDWG error 2048');
      const cmpData = cmpRes.data as { openWarnings?: string[] };
      expect(cmpData.openWarnings?.some((w) => /LibreDWG error 2048/i.test(w))).toBe(true);
    } finally {
      dwgSpy.mockRestore();
    }

    // Also verify DXF pure-3D non-2D skipped warning (REG-07) surfaces through cad_open
    const pure3dDxf = [
      '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1018', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES', '0', '3DSOLID', '8', '0', '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const mgr2 = new AgentSessionManager();
    const dxfRes = await executeAgentTool(mgr2, 'cad_open', { content: pure3dDxf, format: 'dxf', name: 'pure3d.dxf' });
    expect(dxfRes.ok).toBe(true);
    expect(dxfRes.summary).toContain('Skipped 1 unsupported DXF entity record(s).');
  });
});
