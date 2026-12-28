import { describe, expect, it } from 'vitest';
import {
  CadDocument,
  CadEntity,
  createBlankDocument,
  createId,
  createWBlockDocument,
  makeBaseProps,
  switchDocumentUnits,
  translateEntity,
  type BlockDefinition,
  type DimensionEntity,
  type EntityType,
  type HatchEntity,
  type InsertEntity,
  type LineEntity,
  type MLineEntity,
  type PolylineEntity,
} from '@core/index';
import { scalePayloadForUnits } from '@core/pasteUnits';
import { pt } from '@geom/index';
import { writeDxf, parseDxf } from '@dxf/index';
import { writeDwgR2000, parseDwg } from '@dwg/index';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';
import { startCommand, handleCommandInput, handleCommandPoint } from '../../engine/commandRunner';
import { createRectangularArray } from '@core/modifyOps';
import { nestParts2D, buildSheetLocalExportDocument, NEST_SHEET_LABEL_LAYER, type NestOptions } from './nestingEngine';
import {
  applyKerfToolpathPlan,
  CAM_TOOL_LIBRARY,
  camSkippedScopeReasons,
  checkNestGap,
  exportDocumentToGcode,
  getContourDepths,
  getDefaultCamParamsForUnits,
  isCamPartCandidate,
  planKerfToolpaths,
  referenceLayerOutlines,
  selectionIsMarkingOnly,
  simulateGcodeToolpath,
} from './camOps';
import { nestAgainRequest } from './nestAgain';
import { inspectNestExport } from './nestExport';
import {
  camSheetSafetyBlockedText,
  camSkippedBlocksText,
  camSkippedMarkingNoteText,
  camUseDrawingCoordsButtonText,
  camUsedDrawingCoordsText,
} from '../../components/camStudioText';
import {
  checkCamExportSafety,
  checkNestStudioExportSafety,
  cutExtent,
  sheetLocalCutDoc,
  splitCutByNestSheet,
} from './nestSheetCut';

/** Independent G-code reader: cut move extent & units directly from `.nc` text. */
function readGcodeBounds(gcode: string) {
  let x = 0, y = 0, z = 0, mode = 'G0';
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const g20 = /^G20\b/m.test(gcode);
  const g21 = /^G21\b/m.test(gcode);
  const add = (px: number, py: number) => {
    minX = Math.min(minX, px); maxX = Math.max(maxX, px);
    minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  };
  for (const raw of gcode.split(/\r?\n/)) {
    const line = raw.replace(/\(.*?\)/g, '').replace(/;.*$/, '').trim().toUpperCase();
    if (!line) continue;
    const w: Record<string, number> = {};
    for (const m of line.matchAll(/([A-Z])\s*(-?\d*\.?\d+)/g)) {
      if (m[1] === 'G') {
        const g = Number(m[2]);
        if (g >= 0 && g <= 3) mode = `G${g}`;
      } else w[m[1]] = Number(m[2]);
    }
    const nx = w.X ?? x, ny = w.Y ?? y, nz = w.Z ?? z;
    if (Math.min(z, nz) < 0 && mode !== 'G0') {
      add(x, y);
      add(nx, ny);
    }
    x = nx; y = ny; z = nz;
  }
  return { g20, g21, box: { minX, minY, maxX, maxY } };
}

/** Independent DXF ENTITIES bbox reader (LWPOLYLINE vertices & CIRCLEs). */
function readDxfBounds(dxf: string) {
  const lines = dxf.split(/\r?\n/).map((l) => l.trim());
  const start = lines.findIndex((l, i) => l === 'ENTITIES' && lines[i - 1] === '2');
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let type = '', xs: number[] = [], ys: number[] = [], r: number | undefined;
  const flush = () => {
    if (type === 'CIRCLE' && r !== undefined && xs.length > 0) {
      minX = Math.min(minX, xs[0] - r); maxX = Math.max(maxX, xs[0] + r);
      minY = Math.min(minY, ys[0] - r); maxY = Math.max(maxY, ys[0] + r);
    } else if (type === 'LWPOLYLINE' && xs.length >= 2) {
      minX = Math.min(minX, ...xs); maxX = Math.max(maxX, ...xs);
      minY = Math.min(minY, ...ys); maxY = Math.max(maxY, ...ys);
    }
  };
  for (let i = start + 1; start >= 0 && i + 1 < lines.length; i += 2) {
    const [c, v] = [lines[i], lines[i + 1]];
    if (c === '0') {
      flush();
      if (v === 'ENDSEC') break;
      type = v; xs = []; ys = []; r = undefined;
    } else if (c === '10') xs.push(Number(v));
    else if (c === '20') ys.push(Number(v));
    else if (c === '40' && type === 'CIRCLE') r = Number(v);
  }
  flush();
  return { minX, minY, maxX, maxY };
}

function makeNestedDoc(
  units: CadDocument['settings']['units'] = 'mm',
  extra: Partial<NestOptions> = {},
  qty = 1,
) {
  const k = units === 'in' ? 1 / 25.4 : 1;
  const doc = createBlankDocument('NestOrigin', units);
  const base = makeBaseProps(doc);
  const plate: PolylineEntity = {
    ...base,
    id: createId(),
    type: 'polyline',
    closed: true,
    vertices: [pt(0, 0), pt(160 * k, 0), pt(160 * k, 80 * k), pt(0, 80 * k)],
  };
  doc.entities.push(plate);
  const res = nestParts2D(doc, [plate.id], {
    sheetWidth: 300 * k,
    sheetHeight: 250 * k,
    spacing: 5 * k,
    sheetMargin: 5 * k,
    quantities: { [plate.id]: qty },
    origin: { x: 508 * k, y: 254 * k },
    timeBudgetMs: 1500,
    ...extra,
  });
  return { doc: res.doc, res, plate };
}

function packedCutIds(doc: CadDocument): string[] {
  const depths = getContourDepths(doc);
  return doc.entities.filter((e) => e.nestCopy?.role === 'part' && depths.has(e.id)).map((e) => e.id);
}

describe('Nest sheet origin across unit changes, transforms without frame, and export safety net', () => {
  it('keeps the NC zero at the exported corner even when a stale box would still contain the part', () => {
    const { doc, res } = makeNestedDoc('mm', { origin: pt(2, 3), allowedRotationsDeg: [0] });
    for (const includeFrames of [false, true]) {
      const { exportDoc } = buildSheetLocalExportDocument(doc, res, 0, { includeFrames })!;
      const reopened = parseDxf(writeDxf(exportDoc));
      const ids = packedCutIds(reopened);
      expect(ids).toHaveLength(1);
      const [sheet] = splitCutByNestSheet(reopened, ids).sheets;
      expect(sheet.origin).toEqual(pt(0, 0));
      expect(sheet.size).toEqual({ w: 300, h: 250 });
      const nc = exportDocumentToGcode(sheetLocalCutDoc(reopened, ids, sheet.origin), ids, { cutDepth: 3 });
      expect(readGcodeBounds(nc.gcode).box).toEqual({ minX: 5, minY: 5, maxX: 165, maxY: 85 });
    }
  });

  it('shifts each DXF sheet box by the same offset as its parts, preserving drawing coordinates and the source', () => {
    const { doc, res } = makeNestedDoc('mm', {
      sheetWidth: 180, sheetHeight: 100, sheetGap: 20, allowedRotationsDeg: [0],
    }, 3);
    expect(res.sheetsUsed).toBe(3);
    const original = structuredClone(res.addedEntities);
    for (const filter of [1, [1, 2], 'all'] as const) {
      const first = filter === 'all' ? 0 : 1;
      for (const useDrawingCoords of [false, true]) {
        const { exportDoc } = buildSheetLocalExportDocument(doc, res, filter, { useDrawingCoords })!;
        const reopened = parseDxf(writeDxf(exportDoc));
        const parts = reopened.entities.filter(e => e.nestCopy?.role === 'part');
        expect(parts).toHaveLength(filter === 'all' ? 3 : filter === 1 ? 1 : 2);
        for (const part of parts) {
          const sheet = part.nestCopy!.sheet!;
          const x = useDrawingCoords ? 508 + sheet * 200 : (sheet - first) * 200;
          const y = useDrawingCoords ? 254 : 0;
          expect(part.nestCopy!.sheetBox).toEqual({ x, y, w: 180, h: 100 });
          expect(part).toMatchObject({ type: 'polyline', vertices: expect.arrayContaining([expect.objectContaining(pt(x + 5, y + 5))]) });
        }
      }
    }
    expect(res.addedEntities).toEqual(original);
  });

  it('repro b39-nestUnits: copying a mm nested part without frame into an inch drawing keeps G20 & DXF at X0.1969 Y0.1969 (not -487.803)', () => {
    const { doc: mmDoc } = makeNestedDoc('mm');
    const mmPart = mmDoc.entities.find((e) => e.nestCopy?.role === 'part')!;
    expect(mmPart.nestCopy?.sheetBox).toEqual({ x: 508, y: 254, w: 300, h: 250 });

    // Paste WITHOUT frame into an inch drawing via PASTEORIG (scalePayloadForUnits by 1/25.4).
    const scaled = scalePayloadForUnits(
      { entities: [mmPart], blocks: {}, textStyles: [], dimStyles: [] },
      1 / 25.4,
    );
    const inDoc = createBlankDocument('TargetInch', 'in');
    inDoc.entities = scaled.entities;

    const inPart = inDoc.entities[0];
    expect(inPart.nestCopy?.sheetBox?.x).toBeCloseTo(20, 6);
    expect(inPart.nestCopy?.sheetBox?.y).toBeCloseTo(10, 6);
    expect(inPart.nestCopy?.sheetBox?.w).toBeCloseTo(300 / 25.4, 6);
    expect(inPart.nestCopy?.sheetBox?.h).toBeCloseTo(250 / 25.4, 6);

    const ids = packedCutIds(inDoc);
    const split = splitCutByNestSheet(inDoc, ids);
    expect(split.sheets).toHaveLength(1);
    const s = split.sheets[0];
    expect(s.origin?.x).toBeCloseTo(20, 6);
    expect(s.origin?.y).toBeCloseTo(10, 6);

    // Measure directly in the generated G20 .nc file:
    const gcodeRes = exportDocumentToGcode(sheetLocalCutDoc(inDoc, s.ids, s.origin), s.ids, {
      cutDepth: 0.125,
      units: 'in',
      depthById: getContourDepths(inDoc),
    });
    expect(gcodeRes.error).toBeUndefined();
    const g = readGcodeBounds(gcodeRes.gcode);
    expect(g.g20).toBe(true);
    expect(g.box.minX).toBeCloseTo(5 / 25.4, 3);
    expect(g.box.minY).toBeCloseTo(5 / 25.4, 3);
    expect(g.box.maxX).toBeCloseTo(165 / 25.4, 3);
    expect(g.box.maxY).toBeCloseTo(85 / 25.4, 3);

    // Measure directly in the generated cut DXF file:
    const dxf = writeDxf(sheetLocalCutDoc(inDoc, s.ids, s.origin));
    const db = readDxfBounds(dxf);
    expect(db.minX).toBeCloseTo(5 / 25.4, 4);
    expect(db.minY).toBeCloseTo(5 / 25.4, 4);
    expect(db.maxX).toBeCloseTo(165 / 25.4, 4);
    expect(db.maxY).toBeCloseTo(85 / 25.4, 4);

    // Reverse direction: inch nested part without frame → mm drawing
    const { doc: srcInDoc } = makeNestedDoc('in', { drawSheetFrames: false, drawSheetLabels: false });
    const srcInPart = srcInDoc.entities.find((e) => e.nestCopy?.role === 'part')!;
    const scaledToMm = scalePayloadForUnits(
      { entities: [srcInPart], blocks: {}, textStyles: [], dimStyles: [] },
      25.4,
    );
    const dstMmDoc = createBlankDocument('TargetMm', 'mm');
    dstMmDoc.entities = scaledToMm.entities;
    const splitMm = splitCutByNestSheet(dstMmDoc, packedCutIds(dstMmDoc));
    expect(splitMm.sheets[0].origin?.x).toBeCloseTo(508, 4);
    expect(splitMm.sheets[0].origin?.y).toBeCloseTo(254, 4);
    const gMm = readGcodeBounds(
      exportDocumentToGcode(sheetLocalCutDoc(dstMmDoc, splitMm.sheets[0].ids, splitMm.sheets[0].origin), splitMm.sheets[0].ids, {
        cutDepth: 3,
        units: 'mm',
        depthById: getContourDepths(dstMmDoc),
      }).gcode,
    );
    expect(gMm.g21).toBe(true);
    expect(gMm.box.minX).toBeCloseTo(5, 2);
    expect(gMm.box.minY).toBeCloseTo(5, 2);
  });

  it('converts ALL entity & block extra-length metadata on both paste unit scaling and UNITSWITCH', () => {
    const doc = createBlankDocument('Meta', 'mm');
    const base = makeBaseProps(doc);
    const line: LineEntity = {
      ...base,
      id: 'l1',
      type: 'line',
      p1: pt(513, 259),
      p2: pt(673, 259),
      importedZ: 25.4,
      arrayMeta: { arrayId: 'a1', kind: 'rect', rows: 2, cols: 2, rowSpacing: 50.8, colSpacing: 25.4, center: pt(127, 254), pathSpacing: 12.7 },
      camKerf: { sourceId: 'src1', width: 6.35, sourceSig: 's', pathSig: 'p', outer: true },
      nestCopy: { run: 'r1', role: 'part', sheet: 0, place: 0, sheetBox: { x: 508, y: 254, w: 300, h: 250 } },
      cutListMeta: { partName: 'Side', thickness: 19.05 },
      filletMemory: { kind: 'fillet', line1Id: 'a', line2Id: 'b', corner: pt(25.4, 50.8), line1End: 0, line2End: 1, value1: 12.7, value2: 6.35 },
    };
    const hatch: HatchEntity = {
      ...base,
      id: 'h1',
      type: 'hatch',
      loops: [[pt(0, 0), pt(25.4, 0), pt(25.4, 25.4), pt(0, 25.4)]],
      pattern: 'ANSI31',
      scale: 1,
      angle: 0,
      gapTolerance: 2.54,
    };
    const dim: DimensionEntity = {
      ...base,
      id: 'd1',
      type: 'dimension',
      dimType: 'linear',
      p1: pt(0, 0),
      p2: pt(254, 0),
      textPos: pt(127, 25.4),
      styleOverrides: { textHeight: 2.54, arrowSize: 2.54, extOffset: 1.27, extExtend: 2.54 },
    };
    const mline: MLineEntity = {
      ...base,
      id: 'm1',
      type: 'mline',
      points: [pt(0, 0), pt(254, 0)],
      width: 25.4,
      justification: 'zero',
      closed: false,
      caps: false,
      openings: [{ id: 'op1', insertId: 'ins1', segmentIndex: 0, offsetAlong: 50.8, width: 25.4 }],
    };
    const blk: BlockDefinition = {
      name: 'B1',
      basePoint: pt(25.4, 50.8),
      entities: [{ ...base, id: 'bl1', type: 'line', p1: pt(0, 0), p2: pt(25.4, 0) } as CadEntity],
      attDefs: [{ tag: 'W', prompt: 'Width', defaultValue: '100', position: pt(25.4, 0), height: 2.54, width: 50.8 }],
      attrParamLinks: [{ tag: 'W', paramId: 'p1', prop: 'stretchX', baseValue: 254 }],
      wipeoutPadding: 12.7,
      wallCenterY: 25.4,
    };
    const ins: InsertEntity = {
      ...base,
      id: 'ins1',
      type: 'insert',
      blockName: 'B1',
      position: pt(254, 127),
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      importedZ: 50.8,
      cutListMeta: { thickness: 25.4 },
      nestCopy: { run: 'r1', role: 'part', sheet: 0, place: 1, sheetBox: { x: 508, y: 254, w: 300, h: 250 } },
    };
    doc.blocks.B1 = blk;
    doc.entities.push(line, hatch, dim, mline, ins);

    const checkScaled = (ents: CadEntity[], scaledBlk: BlockDefinition) => {
      const sl = ents.find((e) => e.id === 'l1') as LineEntity;
      expect(sl.importedZ).toBeCloseTo(1, 6);
      expect(sl.arrayMeta?.rowSpacing).toBeCloseTo(2, 6);
      expect(sl.arrayMeta?.colSpacing).toBeCloseTo(1, 6);
      expect(sl.arrayMeta?.center?.x).toBeCloseTo(5, 6);
      expect(sl.arrayMeta?.pathSpacing).toBeCloseTo(0.5, 6);
      expect(sl.camKerf?.width).toBeCloseTo(0.25, 6);
      expect(sl.nestCopy?.sheetBox?.x).toBeCloseTo(20, 6);
      expect(sl.nestCopy?.sheetBox?.y).toBeCloseTo(10, 6);
      expect(sl.nestCopy?.sheetBox?.w).toBeCloseTo(300 / 25.4, 6);
      expect(sl.nestCopy?.sheetBox?.h).toBeCloseTo(250 / 25.4, 6);
      expect(sl.cutListMeta?.thickness).toBeCloseTo(0.75, 6);
      expect(sl.filletMemory?.value1).toBeCloseTo(0.5, 6);
      const sh = ents.find((e) => e.id === 'h1') as HatchEntity;
      expect(sh.gapTolerance).toBeCloseTo(0.1, 6);
      const sd = ents.find((e) => e.id === 'd1') as DimensionEntity;
      expect(sd.styleOverrides?.textHeight).toBeCloseTo(0.1, 6);
      const sm = ents.find((e) => e.id === 'm1') as MLineEntity;
      expect(sm.openings?.[0].offsetAlong).toBeCloseTo(2, 6);
      expect(sm.openings?.[0].width).toBeCloseTo(1, 6);
      const si = ents.find((e) => e.id === 'ins1') as InsertEntity;
      expect(si.importedZ).toBeCloseTo(2, 6);
      expect(si.cutListMeta?.thickness).toBeCloseTo(1, 6);
      expect(si.nestCopy?.sheetBox?.x).toBeCloseTo(20, 6);
      expect(scaledBlk.attDefs?.[0].width).toBeCloseTo(2, 6);
      expect(scaledBlk.attrParamLinks?.[0].baseValue).toBeCloseTo(10, 6);
      expect(scaledBlk.wipeoutPadding).toBeCloseTo(0.5, 6);
      expect(scaledBlk.wallCenterY).toBeCloseTo(1, 6);
    };

    // Path 1: scalePayloadForUnits (cross-tab paste / PASTEORIG / XATTACH)
    const pasted = scalePayloadForUnits(
      { entities: doc.entities, blocks: doc.blocks, textStyles: [], dimStyles: [] },
      1 / 25.4,
    );
    checkScaled(pasted.entities, pasted.blocks.B1);

    // Path 2: UNITSWITCH (switchDocumentUnits)
    const switched = switchDocumentUnits(doc, 'in', true);
    checkScaled(switched.doc.entities, switched.doc.blocks.B1);
  });

  it('UNITSWITCH on a frameless nested mm drawing produces valid G20 X0.1969 Y0.1969 G-code', () => {
    const { doc: mmDoc } = makeNestedDoc('mm', { drawSheetFrames: false, drawSheetLabels: false });
    const { doc: inDoc } = switchDocumentUnits(mmDoc, 'in', true);
    const ids = packedCutIds(inDoc);
    const split = splitCutByNestSheet(inDoc, ids);
    expect(split.sheets).toHaveLength(1);
    expect(split.sheets[0].origin?.x).toBeCloseTo(20, 6);
    expect(split.sheets[0].origin?.y).toBeCloseTo(10, 6);
    const g = readGcodeBounds(
      exportDocumentToGcode(sheetLocalCutDoc(inDoc, split.sheets[0].ids, split.sheets[0].origin), split.sheets[0].ids, {
        cutDepth: 0.125,
        units: 'in',
        depthById: getContourDepths(inDoc),
      }).gcode,
    );
    expect(g.g20).toBe(true);
    expect(g.box.minX).toBeCloseTo(5 / 25.4, 3);
    expect(g.box.minY).toBeCloseTo(5 / 25.4, 3);
  });

  it('WBLOCK without frame clears stale sheetBox; DXF/DWG round-trip stays clean', async () => {
    const { doc: mmDoc } = makeNestedDoc('mm', { drawSheetFrames: false, drawSheetLabels: false });
    const part = mmDoc.entities.find((e) => e.nestCopy?.role === 'part')!;
    const wdoc = createWBlockDocument(mmDoc, {
      kind: 'selection',
      entityIds: new Set([part.id]),
      basePoint: pt(513, 259),
      name: 'WPart',
    });
    expect(wdoc.entities[0].nestCopy?.sheetBox).toBeUndefined();

    // DXF and DWG round-trip preserve geometry cleanly without stale sheetBox
    const rtDxf = parseDxf(writeDxf(wdoc));
    expect(rtDxf.entities.length).toBeGreaterThan(0);
    expect(rtDxf.entities[0].nestCopy).toBeUndefined();
    const rtDwg = (await parseDwg(writeDwgR2000(wdoc))).doc;
    expect(rtDwg.entities.length).toBeGreaterThan(0);
    expect(rtDwg.entities[0].nestCopy).toBeUndefined();
  });

  it('MOVE, ROTATE, MIRROR, SCALE, COPY and ARRAY on frameless nested parts invalidate stale sheetBox', () => {
    const { doc: baseDoc } = makeNestedDoc('mm', { drawSheetFrames: false, drawSheetLabels: false });
    const part = baseDoc.entities.find((e) => e.nestCopy?.role === 'part')!;
    const sel = new Set([part.id]);

    // 1) MOVE without frame. Moving every part of a sheet moves its corner too (udvikling 030b41774: complete sheets keep
    // their own origin even with no frames); moving one part off a sheet that keeps other parts leaves no trusted corner.
    let st = startCommand('MOVE', baseDoc, sel).nextState!;
    let r = handleCommandPoint(st, pt(513, 259), baseDoc, 1);
    r = handleCommandPoint(r.nextState!, pt(1013, 259), baseDoc, 1);
    const movedDoc = r.docPatch!(baseDoc);
    expect(splitCutByNestSheet(movedDoc, packedCutIds(movedDoc)).sheets[0].origin).toEqual({ x: 1008, y: 254 });
    const { doc: pairDoc } = makeNestedDoc('mm', { drawSheetFrames: false, drawSheetLabels: false }, 2);
    const pairParts = pairDoc.entities.filter((e) => e.nestCopy?.role === 'part');
    expect(new Set(pairParts.map((e) => e.nestCopy?.sheet)).size).toBe(1);
    const pairSel = new Set([pairParts[0].id]);
    st = startCommand('MOVE', pairDoc, pairSel).nextState!;
    r = handleCommandPoint(st, pt(513, 259), pairDoc, 1);
    r = handleCommandPoint(r.nextState!, pt(1013, 259), pairDoc, 1);
    const pairMoved = r.docPatch!(pairDoc);
    expect(pairMoved.entities.find((e) => e.id === pairParts[0].id)?.nestCopy?.sheetBox).toBeUndefined();
    expect(splitCutByNestSheet(pairMoved, packedCutIds(pairMoved)).sheets.some((s) => s.origin === null)).toBe(true);

    // 2) ROTATE without frame
    st = startCommand('ROTATE', baseDoc, sel).nextState!;
    r = handleCommandPoint(st, pt(0, 0), baseDoc, 1);
    r = handleCommandInput(r.nextState!, '90', baseDoc, null, 1);
    const rotDoc = r.docPatch!(baseDoc);
    expect(splitCutByNestSheet(rotDoc, packedCutIds(rotDoc)).sheets[0].origin).toBeNull();

    // 3) MIRROR without frame (erase source = Yes)
    st = startCommand('MIRROR', baseDoc, sel).nextState!;
    r = handleCommandPoint(st, pt(0, 0), baseDoc, 1);
    r = handleCommandPoint(r.nextState!, pt(0, 100), baseDoc, 1);
    r = handleCommandInput(r.nextState!, 'Y', baseDoc, null, 1);
    const mirDoc = r.docPatch!(baseDoc);
    expect(splitCutByNestSheet(mirDoc, packedCutIds(mirDoc)).sheets[0].origin).toBeNull();

    // 4) SCALE without frame
    st = startCommand('SCALE', baseDoc, sel).nextState!;
    r = handleCommandPoint(st, pt(0, 0), baseDoc, 1);
    r = handleCommandInput(r.nextState!, '2', baseDoc, null, 1);
    const scaledDoc = r.docPatch!(baseDoc);
    expect(splitCutByNestSheet(scaledDoc, packedCutIds(scaledDoc)).sheets[0].origin).toBeNull();

    // 5) COPY without frame: a copied part of a sheet that keeps other parts carries no stale corner.
    st = startCommand('COPY', pairDoc, pairSel).nextState!;
    r = handleCommandPoint(st, pt(513, 259), pairDoc, 1);
    r = handleCommandPoint(r.nextState!, pt(900, 259), pairDoc, 1);
    const copiedDoc = r.docPatch!(pairDoc);
    const copy = copiedDoc.entities.find((e) => e.nestCopy?.role === 'part' && !pairDoc.entities.some((o) => o.id === e.id));
    expect(copy).toBeDefined();
    expect(copy!.nestCopy?.sheetBox).toBeUndefined();
    expect(splitCutByNestSheet(copiedDoc, packedCutIds(copiedDoc)).sheets.some((s) => s.origin === null)).toBe(true);

    // 6) ARRAY without frame
    const arrCopies = createRectangularArray([part], 1, 2, 0, 400);
    const arrDoc: CadDocument = { ...baseDoc, entities: [...baseDoc.entities, ...arrCopies] };
    expect(splitCutByNestSheet(arrDoc, packedCutIds(arrDoc)).sheets[0].origin).toBeNull();

    // 7) Direct translateEntity bypassing commands (e.g. saved corrupted .f2d) — splitCutByNestSheet still catches it!
    const rawMoved: CadDocument = {
      ...baseDoc,
      entities: baseDoc.entities.map((e) => (e.id === part.id ? { ...translateEntity(e, 500, 0), id: e.id } : e)),
    };
    const rawSplit = splitCutByNestSheet(rawMoved, packedCutIds(rawMoved));
    expect(rawSplit.sheets[0].origin).toBeNull();
  });

  it('export safety net blocks off-sheet cuts and unsafe origins across CAM, Nesting Studio and multi-sheet ZIP, with drawing-coords override', () => {
    // 1) Framed 2-sheet nest: move one part on sheet 2 off its sheet → multi-sheet ZIP must be BLOCKED!
    const { doc: twoSheetDoc, res: twoSheetRes } = makeNestedDoc('mm', {
      quantities: {}, // overridden below
    });
    void twoSheetDoc;
    void twoSheetRes;

    const doc2 = createBlankDocument('TwoSheets', 'mm');
    const b2 = makeBaseProps(doc2);
    const p2: PolylineEntity = {
      ...b2,
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(200, 0), pt(200, 110), pt(0, 110)],
    };
    doc2.entities.push(p2);
    const res2 = nestParts2D(doc2, [p2.id], {
      sheetWidth: 300,
      sheetHeight: 250,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [p2.id]: 3 },
      origin: { x: 500, y: 0 },
      timeBudgetMs: 1500,
    });
    expect(res2.sheetsUsed).toBe(2);

    // Byte-for-byte check: untouched normal nest passes safety check cleanly!
    const cleanIds = packedCutIds(res2.doc);
    const cleanSplit = splitCutByNestSheet(res2.doc, cleanIds);
    const cleanChecks = checkCamExportSafety(
      cleanSplit.sheets.map((s) => {
        const g = exportDocumentToGcode(sheetLocalCutDoc(res2.doc, s.ids, s.origin), s.ids, {
          cutDepth: 3,
          depthById: getContourDepths(res2.doc),
        });
        return {
          sheet: s.sheet + 1,
          origin: s.origin,
          size: s.size,
          extent: cutExtent(simulateGcodeToolpath(g.gcode).segments),
          unitScale: 1,
          cutterRadius: 1.5,
          roundingTol: 0.01,
        };
      }),
    );
    expect(cleanChecks.ok).toBe(true);
    expect(cleanChecks.issues).toEqual([]);

    // Move the part on sheet 2 off the sheet by +200 in Y → multi-sheet export MUST block!
    const s2Part = res2.doc.entities.find((e) => e.nestCopy?.role === 'part' && e.nestCopy.sheet === 1)!;
    const offDoc: CadDocument = {
      ...res2.doc,
      entities: res2.doc.entities.map((e) => (e.id === s2Part.id ? { ...translateEntity(e, 0, 200), id: e.id } : e)),
    };
    const offSplit = splitCutByNestSheet(offDoc, packedCutIds(offDoc));
    const offCheck = checkCamExportSafety(
      offSplit.sheets.map((s) => {
        const g = exportDocumentToGcode(sheetLocalCutDoc(offDoc, s.ids, s.origin), s.ids, {
          cutDepth: 3,
          depthById: getContourDepths(offDoc),
        });
        return {
          sheet: s.sheet + 1,
          origin: s.origin,
          size: s.size,
          extent: cutExtent(simulateGcodeToolpath(g.gcode).segments),
          unitScale: 1,
          cutterRadius: 1.5,
          roundingTol: 0.01,
        };
      }),
    );
    expect(offCheck.ok).toBe(false);
    expect(offCheck.issues.map((i) => [i.sheet, i.reason])).toEqual([[2, 'outside-sheet']]);

    // Unsafe / missing origin (e.g. frameless part moved) → blocked with 'unsafe-origin'!
    const { doc: frameless } = makeNestedDoc('mm', { drawSheetFrames: false, drawSheetLabels: false });
    const fPart = frameless.entities.find((e) => e.nestCopy?.role === 'part')!;
    const brokenFrameless: CadDocument = {
      ...frameless,
      entities: frameless.entities.map((e) => (e.id === fPart.id ? { ...translateEntity(e, 600, 0), id: e.id } : e)),
    };
    const brokenSplit = splitCutByNestSheet(brokenFrameless, packedCutIds(brokenFrameless));
    const unsafeCheck = checkCamExportSafety(
      brokenSplit.sheets.map((s) => ({
        sheet: s.sheet + 1,
        origin: s.origin,
        size: s.size,
        extent: null,
        unitScale: 1,
        cutterRadius: 1.5,
        roundingTol: 0.01,
      })),
    );
    expect(unsafeCheck.ok).toBe(false);
    expect(unsafeCheck.issues.map((i) => [i.sheet, i.reason])).toEqual([[1, 'unsafe-origin']]);

    // Nesting Studio export safety net: normal nest passes; shifted/corrupted sheet blocks; drawing-coords override succeeds!
    const builtOk = [0, 1].map((i) => buildSheetLocalExportDocument(res2.doc, res2, i)!);
    expect(checkNestStudioExportSafety(res2, [0, 1], builtOk, 0).ok).toBe(true);
    // Sheet titles sit above each sheet on NEST_LABELS and frames on NEST_SHEET: neither is cut geometry, also in one file.
    const labelled = { includeFrames: true, includeLabels: true };
    const builtAll = buildSheetLocalExportDocument(res2.doc, res2, 'all', labelled)!;
    expect(builtAll.exportDoc.entities.some((e) => e.layer === NEST_SHEET_LABEL_LAYER)).toBe(true);
    expect(checkNestStudioExportSafety(res2, ['all'], [builtAll], 0).ok).toBe(true);
    const builtLabelled = [0, 1].map((i) => buildSheetLocalExportDocument(res2.doc, res2, i, labelled)!);
    expect(checkNestStudioExportSafety(res2, [0, 1], builtLabelled, 0).ok).toBe(true);

    // Corrupt a sheet's exported entity off the sheet to verify Nesting Studio's independent export safety net blocks it:
    const badBuilt = [
      builtOk[0],
      {
        ...builtOk[1],
        exportDoc: {
          ...builtOk[1].exportDoc,
          entities: builtOk[1].exportDoc.entities.map((e) => translateEntity(e, 500, 0)),
        },
      },
    ];
    const nestBad = checkNestStudioExportSafety(res2, [0, 1], badBuilt, 0);
    expect(nestBad.ok).toBe(false);
    expect(nestBad.issues.map((i) => [i.sheet, i.reason])).toEqual([[2, 'outside-sheet']]);

    // Drawing-coordinates fallback produces unshifted coordinates in Nesting Studio too:
    const drawingCoordsExport = buildSheetLocalExportDocument(res2.doc, res2, 0, { useDrawingCoords: true })!;
    const dcBounds = readDxfBounds(writeDxf(drawingCoordsExport.exportDoc));
    expect(dcBounds.minX).toBeCloseTo(505, 2);
  });

  it('missing or non-string nestCopy.run never throws in CAM, nestSheetCut, nestAgain, inspectNestExport, or checkNestGap', () => {
    const { doc: mmDoc } = makeNestedDoc('mm');
    // Old/corrupted nest part with sheet=0 but missing run (repro of t48-runs-1-mixedOld.f2d & t48-oldRun.log):
    const oldPart: PolylineEntity = {
      ...makeBaseProps(mmDoc),
      id: 'old-part-1',
      type: 'polyline',
      closed: true,
      vertices: [pt(10, 10), pt(90, 10), pt(90, 60), pt(10, 60)],
      nestCopy: { role: 'part', sheet: 0 } as unknown as NonNullable<CadEntity['nestCopy']>,
    };

    // Alone: must never throw in nestAgainRequest, splitCutByNestSheet, inspectNestExport, or checkNestGap
    const aloneDoc = createBlankDocument('OldAlone', 'mm');
    aloneDoc.entities.push(
      { ...makeBaseProps(aloneDoc), id: 'plain-line', type: 'line', p1: pt(0, 0), p2: pt(10, 0) } as CadEntity,
      oldPart,
    );
    expect(() => nestAgainRequest(aloneDoc, [oldPart.id], 5)).not.toThrow();
    expect(nestAgainRequest(aloneDoc, [oldPart.id], 5)).toBeNull();
    const aloneSplit = splitCutByNestSheet(aloneDoc, [oldPart.id]);
    expect(aloneSplit.sheets).toEqual([]);
    expect(aloneSplit.rest).toEqual([oldPart.id]);
    expect(() => inspectNestExport(aloneDoc)).not.toThrow();
    expect(() => checkNestGap(aloneDoc, [oldPart.id], 5)).not.toThrow();

    // Mixed with a valid new NEST: must never throw TypeError in compareNaturalCodeUnits; old part falls into rest
    const mixedDoc: CadDocument = { ...mmDoc, entities: [oldPart, ...mmDoc.entities] };
    const ids = packedCutIds(mixedDoc);
    const mixedSplit = splitCutByNestSheet(mixedDoc, ids);
    expect(mixedSplit.sheets).toHaveLength(1);
    expect(mixedSplit.rest).toContain(oldPart.id);
    expect(() => nestAgainRequest(mixedDoc, ids, 5)).not.toThrow();
    expect(() => inspectNestExport(mixedDoc)).not.toThrow();
    expect(() => checkNestGap(mixedDoc, ids, 5)).not.toThrow();
  });

  it('ENGRAVE and BEND marking strokes (DXF, DWG, mirrored, blocks) are never auto-cut through in CNC G-code, are listed as skipped by layer, and can still be selected explicitly', async () => {
    const doc = createBlankDocument('EngraveStrokes', 'mm');
    doc.layers.push(
      { name: 'ENGRAVE', color: '#00cc00', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true },
      { name: 'BEND', color: '#ffaa00', linetype: 'DASHED', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true },
    );
    const base = makeBaseProps(doc);
    const plate: PolylineEntity = {
      ...base,
      id: createId(),
      type: 'polyline',
      layer: '0',
      closed: true,
      vertices: [pt(0, 0), pt(160, 0), pt(160, 80), pt(0, 80)],
    };
    const markText = {
      ...base,
      id: createId(),
      type: 'text' as const,
      layer: 'ENGRAVE',
      position: pt(30, 30),
      text: 'O80',
      height: 16,
      rotation: 0,
      align: 'left' as const,
    };
    doc.entities.push(plate, markText);

    // Nest with "Marking text as lines" -> export sheet DXF -> reopen DXF and DWG
    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 300,
      sheetHeight: 250,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [plate.id]: 1 },
      origin: { x: 500, y: 0 },
      markTextAs: 'strokes',
      timeBudgetMs: 1500,
    });
    const built = buildSheetLocalExportDocument(doc, res, 0)!;
    const dxfReopen = parseDxf(writeDxf(built.exportDoc), 'sheet1.dxf');
    const dwgReopen = (await parseDwg(writeDwgR2000(built.exportDoc), 'sheet1.dwg')).doc;

    for (const reopened of [dxfReopen, dwgReopen]) {
      // Closed loops of O, 8, 0 on ENGRAVE must NOT become CAM part candidates or Inner Cutouts!
      const engraveEnts = reopened.entities.filter((e) => e.layer.toUpperCase() === 'ENGRAVE');
      expect(engraveEnts.length).toBeGreaterThan(0);
      expect(engraveEnts.every((e) => !isCamPartCandidate(reopened, e))).toBe(true);
      const depths = getContourDepths(reopened);
      expect([...depths.keys()]).toHaveLength(1); // ONLY the outer plate!

      // Whole-drawing G-code without explicit selection: 1 Outer Profile, 0 Inner Cutout!
      const autoGcode = exportDocumentToGcode(reopened, undefined, { cutDepth: 6 });
      expect(autoGcode.pathCount).toBe(1);
      expect(autoGcode.gcode).not.toContain('Inner Cutout');

      // Reported in referenceLayerOutlines with count and layer ENGRAVE
      const refs = referenceLayerOutlines(reopened);
      const engRef = refs.find((r) => r.layer.toUpperCase() === 'ENGRAVE');
      expect(engRef).toBeDefined();
      expect(engRef!.count).toBeGreaterThanOrEqual(4); // O, 8 (2 loops), 0

      // Explicit user selection of ENGRAVE entities CAN still cut/engrave them!
      const explicitIds = engraveEnts.map((e) => e.id);
      expect(engraveEnts.every((e) => isCamPartCandidate(reopened, e, true))).toBe(true);
      const explicitGcode = exportDocumentToGcode(reopened, explicitIds, { cutDepth: 1 });
      expect(explicitGcode.pathCount).toBeGreaterThan(0);
    }

    // Mirrored part on BEND + closed marking inside a Block: neither auto-cut, and block marking counted in referenceLayerOutlines
    const blkDoc = createBlankDocument('BlockMark', 'mm');
    blkDoc.layers.push(
      { name: 'ENGRAVE', color: '#00cc00', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true },
      { name: 'BEND', color: '#ffaa00', linetype: 'DASHED', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true },
    );
    const bb = makeBaseProps(blkDoc);
    const outer: PolylineEntity = { ...bb, id: 'outer', type: 'polyline', layer: '0', closed: true, vertices: [pt(0, 0), pt(100, 0), pt(100, 80), pt(0, 80)] };
    const bendLoop: PolylineEntity = { ...bb, id: 'bend1', type: 'polyline', layer: 'BEND', closed: true, vertices: [pt(-80, 10), pt(-60, 10), pt(-60, 30), pt(-80, 30)] };
    blkDoc.blocks.MARK_BLK = {
      name: 'MARK_BLK',
      basePoint: pt(0, 0),
      entities: [{ ...bb, id: 'bm1', type: 'circle', layer: 'ENGRAVE', center: pt(20, 20), radius: 5 } as CadEntity],
    };
    const blkIns: InsertEntity = { ...bb, id: 'insM', type: 'insert', layer: '0', blockName: 'MARK_BLK', position: pt(10, 10), scaleX: 1, scaleY: 1, rotation: 0 };
    blkDoc.entities.push(outer, bendLoop, blkIns);
    expect(exportDocumentToGcode(blkDoc, undefined, { cutDepth: 6 }).pathCount).toBe(1);
    const blkRefs = referenceLayerOutlines(blkDoc);
    expect(blkRefs.find((r) => r.layer === 'BEND')?.count).toBe(1);
    expect(blkRefs.find((r) => r.layer === 'ENGRAVE')?.count).toBe(1);

    // Byte-for-byte parity: a drawing without any engraving/marking layer produces identical G-code
    const plainDoc = createBlankDocument('Plain', 'mm');
    const pb = makeBaseProps(plainDoc);
    const plainOuter: PolylineEntity = { ...pb, id: 'po', type: 'polyline', layer: '0', closed: true, vertices: [pt(0, 0), pt(100, 0), pt(100, 60), pt(0, 60)] };
    const plainHole = { ...pb, id: 'ph', type: 'circle' as const, layer: '0', center: pt(50, 30), radius: 10 };
    plainDoc.entities.push(plainOuter, plainHole);
    const g1 = exportDocumentToGcode(plainDoc, undefined, { cutDepth: 3 }).gcode;
    const g2 = exportDocumentToGcode(plainDoc, [plainOuter.id, plainHole.id], { cutDepth: 3 }).gcode;
    expect(g1).toBe(g2);
  });

  it('export safety net messages are translated in all 13 UI languages', async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const m1 = camSheetSafetyBlockedText([{ sheet: 1, reason: 'unsafe-origin' }], 'mm', lang);
      const m2 = camSheetSafetyBlockedText([{ sheet: 0, reason: 'unsafe-origin' }], 'mm', lang);
      const m3 = camSheetSafetyBlockedText(
        [{ sheet: 2, reason: 'outside-sheet', size: { w: 300, h: 250 }, extent: { minX: -5, maxX: 200, minY: 5, maxY: 100 } }],
        'mm',
        lang,
      );
      const m4 = camSheetSafetyBlockedText(
        [{ sheet: 0, reason: 'outside-sheet', size: { w: 600, h: 250 }, extent: { minX: -5, maxX: 610, minY: 5, maxY: 100 } }],
        'mm',
        lang,
      );
      const btn = camUseDrawingCoordsButtonText(lang);
      const used = camUsedDrawingCoordsText(lang);
      for (const s of [m1, m2, m3, m4, btn, used]) {
        expect(s.length).toBeGreaterThan(5);
        expect(s).not.toContain('{v');
      }
      if (lang !== 'en') {
        expect(btn).not.toBe("Use the drawing's own coordinates");
      }
    }
  });

  it('repro t48-repeat: copying a whole sheet creates a separate zeroed sheet; duplicate saved (run,sheet) blocks export; Nest Again never loses copied parts', () => {
    const doc = createBlankDocument('Repeat', 'mm');
    const b = makeBaseProps(doc);
    const plate: PolylineEntity = {
      ...b,
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(80, 0), pt(80, 60), pt(0, 60)],
    };
    doc.entities.push(plate);
    const res = nestParts2D(doc, [plate.id], {
      sheetWidth: 300,
      sheetHeight: 250,
      spacing: 1,
      sheetMargin: 8,
      quantities: { [plate.id]: 2 },
      origin: { x: 500, y: 100 },
      timeBudgetMs: 1500,
    });
    const baseDoc = res.doc;

    // 1) Live COPY of the entire sheet (frame + parts) 500 mm to the right -> 2 distinct sheets, each zeroed at its own corner!
    const sheetAllIds = new Set(baseDoc.entities.filter((e) => e.nestCopy).map((e) => e.id));
    let st = startCommand('COPY', baseDoc, sheetAllIds).nextState!;
    let step = handleCommandPoint(st, pt(500, 100), baseDoc, 1);
    step = handleCommandPoint(step.nextState!, pt(1000, 100), baseDoc, 1);
    const twoSheetsDoc = step.docPatch!(baseDoc);
    const splitTwo = splitCutByNestSheet(twoSheetsDoc, packedCutIds(twoSheetsDoc));
    expect(splitTwo.sheets).toHaveLength(2);
    expect(splitTwo.sheets[0].origin).toEqual({ x: 500, y: 100 });
    expect(splitTwo.sheets[1].origin).toEqual({ x: 1000, y: 100 });
    for (const s of splitTwo.sheets) {
      const g = readGcodeBounds(
        exportDocumentToGcode(sheetLocalCutDoc(twoSheetsDoc, s.ids, s.origin), s.ids, {
          cutDepth: 3,
          depthById: getContourDepths(twoSheetsDoc),
        }).gcode,
      );
      expect(g.box.minX).toBeCloseTo(8, 2);
      expect(g.box.maxX).toBeLessThan(300);
    }

    // 2) Already-saved file where two copied sheets share the SAME (run, sheet) -> split refuses origin & safety net BLOCKS export!
    const rawSheetEnts = baseDoc.entities.filter((e) => e.nestCopy);
    const dupRaw = rawSheetEnts.map((e) => ({ ...translateEntity(e, 500, 0), id: createId() }));
    const dupSavedDoc: CadDocument = { ...baseDoc, entities: [...baseDoc.entities, ...dupRaw] };
    const dupSplit = splitCutByNestSheet(dupSavedDoc, packedCutIds(dupSavedDoc));
    expect(dupSplit.sheets).toHaveLength(1);
    expect(dupSplit.sheets[0].origin).toBeNull();
    const dupSafety = checkCamExportSafety(
      dupSplit.sheets.map((s) => ({
        sheet: s.sheet + 1,
        origin: s.origin,
        size: s.size,
        extent: null,
        unitScale: 1,
        cutterRadius: 1.5,
        roundingTol: 0.01,
      })),
    );
    expect(dupSafety.ok).toBe(false);
    expect(dupSafety.issues).toEqual([{ sheet: 1, reason: 'unsafe-origin' }]);

    // 3) Nest Again with a 3rd pasted copy on the same sheet (same run & place) counts ALL 3 parts (never drops to 2)!
    const secondPart = baseDoc.entities.find((e) => e.nestCopy?.role === 'part' && e.nestCopy.place === 1)!;
    const thirdCopy: CadEntity = { ...translateEntity(secondPart, 81, 0), id: createId() };
    const threePartsDoc: CadDocument = { ...baseDoc, entities: [...baseDoc.entities, thirdCopy] };
    const req = nestAgainRequest(threePartsDoc, packedCutIds(threePartsDoc), 10);
    expect(req).not.toBeNull();
    expect(req!.quantities).toEqual([{ sourceIds: [plate.id], count: 3 }]);

    // And Nest Again on the duplicated 4-part saved doc counts ALL 4 parts (never drops to 2)!
    const req4 = nestAgainRequest(dupSavedDoc, packedCutIds(dupSavedDoc), 10);
    expect(req4).not.toBeNull();
    expect(req4!.quantities).toEqual([{ sourceIds: [plate.id], count: 4 }]);
  });

  it('Point 1: marking (ENGRAVE/BEND closed, open line, strokes) is cut ONLY when the ENTIRE selection is marking — never on NEST Apply, window select, or Ctrl+A', () => {
    const doc = createBlankDocument('ApplyMark', 'mm');
    doc.layers.push(
      { name: 'ENGRAVE', color: '#00cc00', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true },
      { name: 'BEND', color: '#ffaa00', linetype: 'DASHED', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true },
    );
    const b = makeBaseProps(doc);
    const plate: PolylineEntity = {
      ...b, id: createId(), type: 'polyline', layer: '0', closed: true,
      vertices: [pt(0, 0), pt(160, 0), pt(160, 80), pt(0, 80)],
    };
    const bendLine: LineEntity = {
      ...b, id: createId(), type: 'line', layer: 'BEND', p1: pt(25, 30), p2: pt(125, 30),
    };
    const engraveLoop: PolylineEntity = {
      ...b, id: createId(), type: 'polyline', layer: 'ENGRAVE', closed: true,
      vertices: [pt(20, 45), pt(40, 45), pt(40, 65), pt(20, 65)],
    };
    const engraveText = {
      ...b, id: createId(), type: 'text' as const, layer: 'ENGRAVE',
      position: pt(60, 50), text: 'O8', height: 12, rotation: 0, align: 'left' as const,
    };
    doc.entities.push(plate, bendLine, engraveLoop, engraveText);

    // A) NEST -> Apply leaves ALL placed entities selected (plate + ENGRAVE + BEND).
    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 300, sheetHeight: 250, spacing: 5, sheetMargin: 5,
      quantities: { [plate.id]: 1 }, origin: { x: 500, y: 0 }, markTextAs: 'strokes', timeBudgetMs: 1500,
    });
    const placedIds = res.addedEntities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id);
    const placedMarks = res.addedEntities.filter((e) => e.nestCopy?.role === 'part' && (e.nestCopy.mark || e.layer === 'ENGRAVE' || e.layer === 'BEND'));
    expect(placedMarks.length).toBeGreaterThanOrEqual(3);

    // Passing the full Apply selection into CAM must NOT cut any ENGRAVE or BEND entity!
    expect(selectionIsMarkingOnly(res.doc, placedIds)).toBe(false);
    const applyGcode = exportDocumentToGcode(res.doc, placedIds, { cutDepth: 6 });
    expect(applyGcode.pathCount).toBe(1);
    expect(applyGcode.gcode).not.toContain('Inner Cutout');

    // Reference/skipped list names both ENGRAVE and BEND with counts (including open bend line!).
    const refs = referenceLayerOutlines(res.doc);
    expect(refs.find((r) => r.layer === 'BEND')?.count).toBeGreaterThanOrEqual(1);
    expect(refs.find((r) => r.layer === 'ENGRAVE')?.count).toBeGreaterThanOrEqual(1);

    // B) Without nesting: window-select / Ctrl+A selects plate + ENGRAVE + BEND -> still cuts ONLY the plate!
    const allIds = doc.entities.map((e) => e.id);
    expect(selectionIsMarkingOnly(doc, allIds)).toBe(false);
    const winGcode = exportDocumentToGcode(doc, allIds, { cutDepth: 6 });
    expect(winGcode.pathCount).toBe(1);

    // C) Selecting ONLY marking entities -> cuts them deliberately!
    const markOnlyIds = [bendLine.id, engraveLoop.id];
    expect(selectionIsMarkingOnly(doc, markOnlyIds)).toBe(true);
    const markGcode = exportDocumentToGcode(doc, markOnlyIds, { cutDepth: 0.5 });
    expect(markGcode.pathCount).toBe(2);

    // D) Repro t484-mixed-1-mm-block-ENGRAVE: Ctrl+A on an INSERT (80x40 with 3 holes on layer 0) + loose ENGRAVE/BEND line
    // must NOT treat the selection as marking-only and must NEVER cut the marking line down to Z-6!
    const insDoc = createBlankDocument('BlockPlusEngrave', 'mm');
    insDoc.layers.push(
      { name: 'ENGRAVE', color: '#00cc00', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true },
      { name: 'BEND', color: '#ffaa00', linetype: 'DASHED', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true },
    );
    const ib = makeBaseProps(insDoc);
    insDoc.blocks.PART80 = {
      name: 'PART80',
      basePoint: pt(0, 0),
      entities: [
        { ...ib, id: createId(), type: 'polyline', layer: '0', closed: true, vertices: [pt(0, 0), pt(80, 0), pt(80, 40), pt(0, 40)] } as CadEntity,
        { ...ib, id: createId(), type: 'circle', layer: '0', center: pt(20, 20), radius: 4 } as CadEntity,
        { ...ib, id: createId(), type: 'circle', layer: '0', center: pt(40, 20), radius: 4 } as CadEntity,
        { ...ib, id: createId(), type: 'circle', layer: '0', center: pt(60, 20), radius: 4 } as CadEntity,
      ],
    };
    const partIns: InsertEntity = { ...ib, id: createId(), type: 'insert', layer: '0', blockName: 'PART80', position: pt(0, 0), scaleX: 1, scaleY: 1, rotation: 0 };
    const looseEng: LineEntity = { ...ib, id: createId(), type: 'line', layer: 'ENGRAVE', p1: pt(10, 10), p2: pt(70, 10) };
    const looseBend: LineEntity = { ...ib, id: createId(), type: 'line', layer: 'BEND', p1: pt(10, 30), p2: pt(70, 30) };
    insDoc.entities.push(partIns, looseEng, looseBend);
    expect(selectionIsMarkingOnly(insDoc, [partIns.id, looseEng.id])).toBe(false);
    expect(selectionIsMarkingOnly(insDoc, [partIns.id, looseBend.id])).toBe(false);
    expect(exportDocumentToGcode(insDoc, [partIns.id, looseEng.id], { cutDepth: 6 }).pathCount).toBe(0);
    expect(exportDocumentToGcode(insDoc, [partIns.id, looseBend.id], { cutDepth: 6 }).pathCount).toBe(0);
    // Nothing-to-cut explanation names BOTH the block (EXPLODE) and the left-out marking with count + layer
    const skippedMixed = camSkippedScopeReasons(insDoc, [partIns.id, looseEng.id]);
    expect(skippedMixed).toEqual({ blocks: 1, markingLayers: [{ layer: 'ENGRAVE', count: 1 }], markingTexts: 0 });
    expect(camSkippedBlocksText(skippedMixed.blocks, 'en')).toContain('EXPLODE');
    expect(camSkippedBlocksText(skippedMixed.blocks, 'da')).toContain('EXPLODE');
    expect(camSkippedMarkingNoteText(skippedMixed.markingLayers, 'en')).toContain('ENGRAVE');
    expect(camSkippedMarkingNoteText(skippedMixed.markingLayers, 'da')).toContain('ENGRAVE');
    // When ONLY marking is selected, nothing is skipped
    expect(camSkippedScopeReasons(insDoc, [looseEng.id])).toEqual({ blocks: 0, markingLayers: [], markingTexts: 0 });
  });

  it('Strict selectionIsMarkingOnly: rejects EVERY non-marking CadEntity type (+ solid & unknown), non-printable/locked layers, and mixed/empty INSERTs', () => {
    // Exhaustive compile-time map of ALL EntityType variants so a newly added entity type can never slip through untested.
    const makeByType: Record<EntityType, (b: ReturnType<typeof makeBaseProps>, doc: CadDocument) => CadEntity> = {
      line: (b) => ({ ...b, id: createId(), type: 'line', p1: pt(0, 0), p2: pt(40, 0) }),
      polyline: (b) => ({ ...b, id: createId(), type: 'polyline', closed: true, vertices: [pt(0, 0), pt(40, 0), pt(40, 20), pt(0, 20)] }),
      circle: (b) => ({ ...b, id: createId(), type: 'circle', center: pt(20, 20), radius: 10 }),
      arc: (b) => ({ ...b, id: createId(), type: 'arc', center: pt(20, 20), radius: 10, startAngle: 0, endAngle: Math.PI / 2 }),
      ellipse: (b) => ({ ...b, id: createId(), type: 'ellipse', center: pt(20, 20), rx: 15, ry: 8, rotation: 0 }),
      spline: (b) => ({ ...b, id: createId(), type: 'spline', points: [pt(0, 0), pt(10, 10), pt(20, 0)], closed: false }),
      xline: (b) => ({ ...b, id: createId(), type: 'xline', origin: pt(0, 0), dir: pt(1, 0) }),
      ray: (b) => ({ ...b, id: createId(), type: 'ray', origin: pt(0, 0), dir: pt(1, 0) }),
      point: (b) => ({ ...b, id: createId(), type: 'point', position: pt(10, 10) }),
      text: (b) => ({ ...b, id: createId(), type: 'text', position: pt(5, 5), text: 'NOTE', height: 5, rotation: 0, align: 'left' }),
      mtext: (b) => ({ ...b, id: createId(), type: 'mtext', position: pt(5, 5), text: 'MULTI', height: 5, width: 40, rotation: 0, lineSpacing: 1.2 }),
      hatch: (b) => ({ ...b, id: createId(), type: 'hatch', pattern: 'SOLID', scale: 1, angle: 0, loops: [[pt(0, 0), pt(20, 0), pt(20, 20), pt(0, 20)]] }),
      gradient: (b) => ({ ...b, id: createId(), type: 'gradient', gradientStyle: 'linear', color1: '#ff0000', color2: '#0000ff', angle: 0, loops: [[pt(0, 0), pt(20, 0), pt(20, 20), pt(0, 20)]] }),
      region: (b) => ({ ...b, id: createId(), type: 'region', loops: [[pt(0, 0), pt(20, 0), pt(20, 20), pt(0, 20)]] }),
      dimension: (b) => ({ ...b, id: createId(), type: 'dimension', dimType: 'linear', p1: pt(0, 0), p2: pt(40, 0), textPos: pt(20, 10) }),
      tolerance: (b) => ({ ...b, id: createId(), type: 'tolerance', position: pt(10, 10), height: 4, symbol: 'flatness', diameterSymbol: false, toleranceValue: '0.1', materialCondition: '' }),
      arctext: (b) => ({ ...b, id: createId(), type: 'arctext', center: pt(20, 20), radius: 15, startAngle: 0, endAngle: Math.PI / 2, text: 'ARC', height: 3, side: 'convex' }),
      leader: (b) => ({ ...b, id: createId(), type: 'leader', points: [pt(0, 0), pt(10, 10), pt(20, 10)], text: 'L', textHeight: 3 }),
      insert: (b, doc) => {
        doc.blocks.PART_BLK = {
          name: 'PART_BLK',
          basePoint: pt(0, 0),
          entities: [{ ...b, id: createId(), type: 'polyline', layer: '0', closed: true, vertices: [pt(0, 0), pt(40, 0), pt(40, 20), pt(0, 20)] }],
        };
        return { ...b, id: createId(), type: 'insert', blockName: 'PART_BLK', position: pt(0, 0), scaleX: 1, scaleY: 1, rotation: 0 };
      },
      donut: (b) => ({ ...b, id: createId(), type: 'donut', center: pt(20, 20), innerRadius: 5, outerRadius: 10 }),
      wipeout: (b) => ({ ...b, id: createId(), type: 'wipeout', points: [pt(0, 0), pt(20, 0), pt(20, 20), pt(0, 20)], showFrame: true }),
      table: (b) => ({ ...b, id: createId(), type: 'table', position: pt(0, 0), rows: 2, cols: 2, colWidths: [20, 20], rowHeights: [8, 8], cells: [['A', 'B'], ['1', '2']], textHeight: 3 }),
      mline: (b) => ({ ...b, id: createId(), type: 'mline', points: [pt(0, 0), pt(40, 0)], width: 4, justification: 'zero', closed: false, caps: true }),
      image: (b) => ({ ...b, id: createId(), type: 'image', position: pt(0, 0), width: 40, height: 30, rotation: 0, opacity: 1, name: 'scan.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }),
      xref: (b) => ({ ...b, id: createId(), type: 'xref', name: 'ext', fileName: 'ext.dxf', position: pt(0, 0), scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true, entities: [] }),
      pdfunderlay: (b) => ({ ...b, id: createId(), type: 'pdfunderlay', name: 'plan', fileName: 'plan.pdf', pageNumber: 1, pageCount: 1, position: pt(0, 0), scale: 1, rotation: 0, opacity: 1, width: 100, height: 70, showFrame: true, snapEnabled: true, pages: [[]] }),
    };

    const allTypes = Object.keys(makeByType) as EntityType[];
    for (const typeName of allTypes) {
      const doc = createBlankDocument(`Type_${typeName}`, 'mm');
      doc.layers.push({ name: 'ENGRAVE', color: '#00cc00', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true });
      const b = makeBaseProps(doc);
      const nonMark = makeByType[typeName](b, doc);
      const eng: LineEntity = { ...b, id: createId(), type: 'line', layer: 'ENGRAVE', p1: pt(5, 5), p2: pt(35, 5) };
      doc.entities.push(nonMark, eng);
      expect(selectionIsMarkingOnly(doc, [nonMark.id, eng.id]), `type ${typeName} + ENGRAVE must be false`).toBe(false);
    }

    // Synthetic 'solid' and unknown future entity types must also return false
    for (const extraType of ['solid', 'unknown_future_type']) {
      const doc = createBlankDocument(`Extra_${extraType}`, 'mm');
      doc.layers.push({ name: 'ENGRAVE', color: '#00cc00', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true });
      const b = makeBaseProps(doc);
      const weird = { ...b, id: createId(), type: extraType } as unknown as CadEntity;
      const eng: LineEntity = { ...b, id: createId(), type: 'line', layer: 'ENGRAVE', p1: pt(5, 5), p2: pt(35, 5) };
      doc.entities.push(weird, eng);
      expect(selectionIsMarkingOnly(doc, [weird.id, eng.id]), `extra type ${extraType} + ENGRAVE must be false`).toBe(false);
    }

    // Layer states: non-printable normal contour -> false; locked normal contour -> false; hidden normal contour -> true;
    // DEFPOINTS / reference layers alone -> false, alongside ENGRAVE -> true; non-printable ENGRAVE -> false.
    const layDoc = createBlankDocument('LayerStates', 'mm');
    layDoc.layers.push(
      { name: 'ENGRAVE', color: '#00cc00', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true },
      { name: 'ENGRAVE_NOPRINT', color: '#00cc00', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: false },
      { name: 'NO_PRINT_PART', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: false },
      { name: 'LOCKED_PART', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: true, printable: true },
      { name: 'HIDDEN_PART', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true },
      { name: 'DIM', color: '#00ffff', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true },
    );
    const lb = makeBaseProps(layDoc);
    const engOk: LineEntity = { ...lb, id: createId(), type: 'line', layer: 'ENGRAVE', p1: pt(0, 0), p2: pt(30, 0) };
    const engNoPrint: LineEntity = { ...lb, id: createId(), type: 'line', layer: 'ENGRAVE_NOPRINT', p1: pt(0, 5), p2: pt(30, 5) };
    const noPrintRect: PolylineEntity = { ...lb, id: createId(), type: 'polyline', layer: 'NO_PRINT_PART', closed: true, vertices: [pt(0, 0), pt(50, 0), pt(50, 50), pt(0, 50)] };
    const lockedRect: PolylineEntity = { ...lb, id: createId(), type: 'polyline', layer: 'LOCKED_PART', closed: true, vertices: [pt(0, 0), pt(50, 0), pt(50, 50), pt(0, 50)] };
    const hiddenRect: PolylineEntity = { ...lb, id: createId(), type: 'polyline', layer: 'HIDDEN_PART', closed: true, vertices: [pt(0, 0), pt(50, 0), pt(50, 50), pt(0, 50)] };
    const defPt: CadEntity = { ...lb, id: createId(), type: 'point', layer: 'DEFPOINTS', position: pt(0, 0) };
    const dimOnDims: DimensionEntity = { ...lb, id: createId(), type: 'dimension', layer: 'DIMENSIONS', dimType: 'linear', p1: pt(0, 0), p2: pt(80, 0), textPos: pt(40, 20) };
    const textOnText: CadEntity = { ...lb, id: createId(), type: 'text', layer: 'TEXT', position: pt(5, 5), text: 'Label', height: 5, rotation: 0, align: 'left' };
    const hatchOnHatch: HatchEntity = { ...lb, id: createId(), type: 'hatch', layer: 'HATCH', pattern: 'SOLID', scale: 1, angle: 0, loops: [[pt(0, 0), pt(20, 0), pt(20, 20), pt(0, 20)]] };
    layDoc.entities.push(engOk, engNoPrint, noPrintRect, lockedRect, hiddenRect, defPt, dimOnDims, textOnText, hatchOnHatch);

    expect(selectionIsMarkingOnly(layDoc, [noPrintRect.id, engOk.id]), 'visible contour on non-printable layer -> false').toBe(false);
    expect(selectionIsMarkingOnly(layDoc, [lockedRect.id, engOk.id]), 'visible contour on locked layer -> false').toBe(false);
    expect(selectionIsMarkingOnly(layDoc, [hiddenRect.id, engOk.id]), 'hidden contour ignored -> true').toBe(true);
    expect(selectionIsMarkingOnly(layDoc, [defPt.id]), 'DEFPOINTS alone -> false').toBe(false);
    expect(selectionIsMarkingOnly(layDoc, [defPt.id, engOk.id]), 'DEFPOINTS + ENGRAVE -> false').toBe(false);
    expect(selectionIsMarkingOnly(layDoc, [dimOnDims.id, engOk.id]), 'DIMENSION on default DIMENSIONS layer + ENGRAVE -> false').toBe(false);
    expect(selectionIsMarkingOnly(layDoc, [textOnText.id, engOk.id]), 'TEXT on default TEXT layer + ENGRAVE -> false').toBe(false);
    expect(selectionIsMarkingOnly(layDoc, [hatchOnHatch.id, engOk.id]), 'HATCH on default HATCH layer + ENGRAVE -> false').toBe(false);
    expect(selectionIsMarkingOnly(layDoc, [engNoPrint.id]), 'non-printable ENGRAVE -> false').toBe(false);
    expect(exportDocumentToGcode(layDoc, [noPrintRect.id, engOk.id], { cutDepth: 6 }).pathCount).toBe(0);
    expect(exportDocumentToGcode(layDoc, [dimOnDims.id, engOk.id], { cutDepth: 6 }).pathCount).toBe(0);
    expect(exportDocumentToGcode(layDoc, [textOnText.id, engOk.id], { cutDepth: 6 }).pathCount).toBe(0);
    expect(exportDocumentToGcode(layDoc, [hatchOnHatch.id, engOk.id], { cutDepth: 6 }).pathCount).toBe(0);

    // INSERT variations: marking-only block vs mixed block vs empty block vs nested block
    const bDoc = createBlankDocument('InsertCases', 'mm');
    bDoc.layers.push({ name: 'ENGRAVE', color: '#00cc00', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true });
    const bb = makeBaseProps(bDoc);
    bDoc.blocks.MARK_ONLY = {
      name: 'MARK_ONLY',
      basePoint: pt(0, 0),
      entities: [{ ...bb, id: createId(), type: 'line', layer: 'ENGRAVE', p1: pt(0, 0), p2: pt(20, 0) }],
    };
    bDoc.blocks.MIXED_BLK = {
      name: 'MIXED_BLK',
      basePoint: pt(0, 0),
      entities: [
        { ...bb, id: createId(), type: 'line', layer: 'ENGRAVE', p1: pt(0, 0), p2: pt(20, 0) },
        { ...bb, id: createId(), type: 'circle', layer: '0', center: pt(10, 10), radius: 5 },
      ],
    };
    bDoc.blocks.EMPTY_BLK = { name: 'EMPTY_BLK', basePoint: pt(0, 0), entities: [] };
    bDoc.blocks.NESTED_MIXED = {
      name: 'NESTED_MIXED',
      basePoint: pt(0, 0),
      entities: [{ ...bb, id: createId(), type: 'insert', layer: '0', blockName: 'MIXED_BLK', position: pt(0, 0), scaleX: 1, scaleY: 1, rotation: 0 }],
    };
    const insMark: InsertEntity = { ...bb, id: createId(), type: 'insert', layer: '0', blockName: 'MARK_ONLY', position: pt(0, 0), scaleX: 1, scaleY: 1, rotation: 0 };
    const insMarkOnEng: InsertEntity = { ...bb, id: createId(), type: 'insert', layer: 'ENGRAVE', blockName: 'MARK_ONLY', position: pt(0, 10), scaleX: 1, scaleY: 1, rotation: 0 };
    const insMixed: InsertEntity = { ...bb, id: createId(), type: 'insert', layer: '0', blockName: 'MIXED_BLK', position: pt(50, 0), scaleX: 1, scaleY: 1, rotation: 0 };
    const insEmpty: InsertEntity = { ...bb, id: createId(), type: 'insert', layer: '0', blockName: 'EMPTY_BLK', position: pt(100, 0), scaleX: 1, scaleY: 1, rotation: 0 };
    const insNested: InsertEntity = { ...bb, id: createId(), type: 'insert', layer: '0', blockName: 'NESTED_MIXED', position: pt(150, 0), scaleX: 1, scaleY: 1, rotation: 0 };
    const looseE: LineEntity = { ...bb, id: createId(), type: 'line', layer: 'ENGRAVE', p1: pt(0, 30), p2: pt(20, 30) };
    const looseRect: PolylineEntity = { ...bb, id: createId(), type: 'polyline', layer: '0', closed: true, vertices: [pt(0, 50), pt(60, 50), pt(60, 90), pt(0, 90)] };
    bDoc.layers.push({ name: 'TITLEBLOCK', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true });
    bDoc.blocks.TITLE_BLK = {
      name: 'TITLE_BLK',
      basePoint: pt(0, 0),
      entities: [{ ...bb, id: createId(), type: 'polyline', layer: 'TITLEBLOCK', closed: true, vertices: [pt(0, 0), pt(200, 0), pt(200, 30), pt(0, 30)] }],
    };
    const insTitle: InsertEntity = { ...bb, id: createId(), type: 'insert', layer: 'TITLEBLOCK', blockName: 'TITLE_BLK', position: pt(0, 120), scaleX: 1, scaleY: 1, rotation: 0 };
    bDoc.entities.push(insMark, insMarkOnEng, insMixed, insEmpty, insNested, looseE, looseRect, insTitle);

    // 1) Repro p17-bml: ANY visible INSERT (even marking-only, on layer 0 OR ENGRAVE) + loose ENGRAVE -> false, no half file, EXPLODE advice
    expect(selectionIsMarkingOnly(bDoc, [insMark.id, looseE.id]), 'marking-only INSERT + loose ENGRAVE -> false').toBe(false);
    expect(selectionIsMarkingOnly(bDoc, [insMarkOnEng.id, looseE.id]), 'marking-only INSERT on ENGRAVE + loose ENGRAVE -> false').toBe(false);
    expect(exportDocumentToGcode(bDoc, [insMark.id, looseE.id], { cutDepth: 6 }).pathCount).toBe(0);
    expect(camSkippedScopeReasons(bDoc, [insMark.id, looseE.id])).toEqual({ blocks: 1, markingLayers: [{ layer: 'ENGRAVE', count: 2 }], markingTexts: 0 });
    expect(selectionIsMarkingOnly(bDoc, [insMixed.id, looseE.id]), 'mixed INSERT + loose ENGRAVE -> false').toBe(false);
    expect(selectionIsMarkingOnly(bDoc, [insEmpty.id, looseE.id]), 'empty INSERT + loose ENGRAVE -> false').toBe(false);
    expect(selectionIsMarkingOnly(bDoc, [insNested.id, looseE.id]), 'nested mixed INSERT + loose ENGRAVE -> false').toBe(false);

    // 2) Block with part + loose contour: loose contour IS still cut (no block), AND skipped block is reported for UI/receipt notice
    expect(exportDocumentToGcode(bDoc, [insMixed.id, looseRect.id], { cutDepth: 6 }).pathCount).toBe(1);
    expect(camSkippedScopeReasons(bDoc, [insMixed.id, looseRect.id]).blocks).toBe(1);

    // 3) Title block + loose part: loose part IS cut as before, AND skipped block is reported for notice (never blocks the job)
    expect(exportDocumentToGcode(bDoc, [insTitle.id, looseRect.id], { cutDepth: 6 }).pathCount).toBe(1);
    expect(camSkippedScopeReasons(bDoc, [insTitle.id, looseRect.id]).blocks).toBe(1);
  });

  it('Point 2: nestAgainRequest counts real outer contours accurately for engraved part, 4-line contour, block with 3 holes, and part with hole (with and without a copy)', () => {
    const checkCase = (label: string, setup: (doc: CadDocument) => { partSourceKeyCount: number }) => {
      const doc = createBlankDocument(label, 'mm');
      doc.layers.push({ name: 'ENGRAVE', color: '#00cc00', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true });
      setup(doc);
      const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
        sheetWidth: 400, sheetHeight: 300, spacing: 2, sheetMargin: 5,
        origin: { x: 500, y: 0 }, timeBudgetMs: 1500,
      });
      expect(res.placedCount, `${label}: placedCount`).toBe(1);
      const req1 = nestAgainRequest(res.doc, packedCutIds(res.doc), 10);
      expect(req1, `${label}: req1 must not be null`).not.toBeNull();
      expect(req1!.quantities.reduce((a, q) => a + q.count, 0), `${label}: count=1`).toBe(1);

      // Copy the single placed part (all its packed entities) to +180 in X: must count 2 parts!
      const partEnts = res.doc.entities.filter((e) => e.nestCopy?.role === 'part');
      const dupEnts = partEnts.map((e) => ({ ...translateEntity(e, 180, 0), id: createId() }));
      const withCopy: CadDocument = { ...res.doc, entities: [...res.doc.entities, ...dupEnts] };
      const req2 = nestAgainRequest(withCopy, packedCutIds(withCopy), 10);
      expect(req2, `${label}: req2 must not be null`).not.toBeNull();
      expect(req2!.quantities.reduce((a, q) => a + q.count, 0), `${label}: count=2`).toBe(2);
    };

    // 1) Part with engraving (sourceIds includes the engraving entity!)
    checkCase('engraved-part', (doc) => {
      const b = makeBaseProps(doc);
      doc.entities.push(
        { ...b, id: createId(), type: 'polyline', closed: true, vertices: [pt(0, 0), pt(120, 0), pt(120, 80), pt(0, 80)] } as CadEntity,
        { ...b, id: createId(), type: 'line', layer: 'ENGRAVE', p1: pt(20, 40), p2: pt(100, 40) } as CadEntity,
      );
      return { partSourceKeyCount: 1 };
    });

    // 2) Contour built from 4 loose lines (4 sourceIds -> 1 placed polyline)
    checkCase('4-line-contour', (doc) => {
      const b = makeBaseProps(doc);
      doc.entities.push(
        { ...b, id: createId(), type: 'line', p1: pt(0, 0), p2: pt(120, 0) } as CadEntity,
        { ...b, id: createId(), type: 'line', p1: pt(120, 0), p2: pt(120, 80) } as CadEntity,
        { ...b, id: createId(), type: 'line', p1: pt(120, 80), p2: pt(0, 80) } as CadEntity,
        { ...b, id: createId(), type: 'line', p1: pt(0, 80), p2: pt(0, 0) } as CadEntity,
      );
      return { partSourceKeyCount: 1 };
    });

    // 3) Block with 1 outer + 3 holes (1 insert sourceId -> 4 placed contours!)
    checkCase('block-3-holes', (doc) => {
      const b = makeBaseProps(doc);
      doc.blocks.PLATE3 = {
        name: 'PLATE3',
        basePoint: pt(0, 0),
        entities: [
          { ...b, id: createId(), type: 'polyline', closed: true, vertices: [pt(0, 0), pt(120, 0), pt(120, 80), pt(0, 80)] } as CadEntity,
          { ...b, id: createId(), type: 'circle', center: pt(30, 40), radius: 8 } as CadEntity,
          { ...b, id: createId(), type: 'circle', center: pt(60, 40), radius: 8 } as CadEntity,
          { ...b, id: createId(), type: 'circle', center: pt(90, 40), radius: 8 } as CadEntity,
        ],
      };
      doc.entities.push({
        ...b, id: createId(), type: 'insert', blockName: 'PLATE3', position: pt(0, 0), scaleX: 1, scaleY: 1, rotation: 0,
      } as CadEntity);
      return { partSourceKeyCount: 1 };
    });

    // 4) Part with 1 hole + check broken multiplicity (copy only the hole -> must return null!)
    checkCase('part-with-hole', (doc) => {
      const b = makeBaseProps(doc);
      doc.entities.push(
        { ...b, id: createId(), type: 'polyline', closed: true, vertices: [pt(0, 0), pt(120, 0), pt(120, 80), pt(0, 80)] } as CadEntity,
        { ...b, id: createId(), type: 'circle', center: pt(60, 40), radius: 10 } as CadEntity,
      );
      return { partSourceKeyCount: 1 };
    });

    const holeDoc = createBlankDocument('BrokenCopy', 'mm');
    const hb = makeBaseProps(holeDoc);
    holeDoc.entities.push(
      { ...hb, id: createId(), type: 'polyline', closed: true, vertices: [pt(0, 0), pt(120, 0), pt(120, 80), pt(0, 80)] } as CadEntity,
      { ...hb, id: createId(), type: 'circle', center: pt(60, 40), radius: 10 } as CadEntity,
    );
    const holeRes = nestParts2D(holeDoc, holeDoc.entities.map((e) => e.id), {
      sheetWidth: 400, sheetHeight: 300, spacing: 2, sheetMargin: 5, origin: { x: 500, y: 0 }, timeBudgetMs: 1500,
    });
    const placedHole = holeRes.doc.entities.find((e) => e.nestCopy?.role === 'part' && e.type === 'circle')!;
    const brokenHoleDoc: CadDocument = {
      ...holeRes.doc,
      entities: [...holeRes.doc.entities, { ...translateEntity(placedHole, 180, 0), id: createId() }],
    };
    expect(nestAgainRequest(brokenHoleDoc, packedCutIds(brokenHoleDoc), 10)).toBeNull();
  });

  it('Point 3: normal CAM jobs (standard margin, lead-in, G41/G42, largest router bit, mm & in) are NOT falsely blocked', () => {
    const routerTools = CAM_TOOL_LIBRARY.filter((t) => t.kind === 'endmill');
    const largest = routerTools.reduce((a, b) => (b.diameterMm > a.diameterMm ? b : a), routerTools[0]);
    const reports: string[] = [];

    for (const units of ['mm', 'in'] as const) {
      const defaults = getDefaultCamParamsForUnits(units);
      const k = units === 'in' ? 1 / 25.4 : 1;
      const toolDiaOut = units === 'in' ? largest.diameterMm / 25.4 : largest.diameterMm;
      const tol = units === 'in' ? 0.0005 : 0.01;
      const doc = createBlankDocument(`Normal_${units}`, units);
      const b = makeBaseProps(doc);
      const plate: PolylineEntity = {
        ...b, id: createId(), type: 'polyline', closed: true,
        vertices: [pt(0, 0), pt(120 * k, 0), pt(120 * k, 80 * k), pt(0, 80 * k)],
      };
      const hole = { ...b, id: createId(), type: 'circle' as const, center: pt(60 * k, 40 * k), radius: 15 * k };
      doc.entities.push(plate, hole);
      const res = nestParts2D(doc, [plate.id, hole.id], {
        sheetWidth: defaults.sheetW,
        sheetHeight: defaults.sheetH,
        spacing: defaults.partSpacing,
        sheetMargin: defaults.partSpacing,
        quantities: { [plate.id]: 1 },
        origin: { x: 500 * k, y: 100 * k },
        timeBudgetMs: 1500,
      });

      // Mode A: Kerf toolpaths for largest bit + GRBL
      const ids = packedCutIds(res.doc);
      const plan = planKerfToolpaths(res.doc, ids, toolDiaOut);
      const withKerf = applyKerfToolpathPlan(res.doc, plan);
      const kerfOf = new Map(withKerf.entities.filter((e) => e.camKerf).map((e) => [e.camKerf!.sourceId, e.id]));
      const kerfCut = ids.map((id) => kerfOf.get(id) ?? id);
      const depthById = new Map<string, number>();
      const depths = getContourDepths(withKerf);
      for (const id of ids) {
        depthById.set(id, depths.get(id) ?? 0);
        if (kerfOf.has(id)) depthById.set(kerfOf.get(id)!, depths.get(id) ?? 0);
      }
      const splitKerf = splitCutByNestSheet(withKerf, kerfCut);
      const gKerf = exportDocumentToGcode(sheetLocalCutDoc(withKerf, splitKerf.sheets[0].ids, splitKerf.sheets[0].origin), splitKerf.sheets[0].ids, {
        cutDepth: defaults.cutDepth, units, toolDiameter: toolDiaOut, postProcessor: 'grbl', cutterComp: 'none', depthById,
      });
      const extKerf = cutExtent(simulateGcodeToolpath(gKerf.gcode).segments);
      const safeKerf = checkCamExportSafety([{
        sheet: 1, origin: splitKerf.sheets[0].origin, size: splitKerf.sheets[0].size,
        extent: extKerf, unitScale: 1, cutterRadius: toolDiaOut * 0.5, roundingTol: tol,
      }]);
      if (!safeKerf.ok) reports.push(`${units} kerf(${largest.name}): ${JSON.stringify({ margin: defaults.partSpacing, r: toolDiaOut / 2, ext: extKerf, issues: safeKerf.issues })}`);

      // Mode B: G41 and G42 on LinuxCNC with largest bit
      const splitPlain = splitCutByNestSheet(res.doc, ids);
      for (const comp of ['G41', 'G42'] as const) {
        const gComp = exportDocumentToGcode(sheetLocalCutDoc(res.doc, splitPlain.sheets[0].ids, splitPlain.sheets[0].origin), splitPlain.sheets[0].ids, {
          cutDepth: defaults.cutDepth, units, toolDiameter: toolDiaOut, postProcessor: 'linuxcnc', cutterComp: comp, depthById: getContourDepths(res.doc),
        });
        const extComp = cutExtent(simulateGcodeToolpath(gComp.gcode).segments);
        const safeComp = checkCamExportSafety([{
          sheet: 1, origin: splitPlain.sheets[0].origin, size: splitPlain.sheets[0].size,
          extent: extComp, unitScale: 1, cutterRadius: toolDiaOut * 0.5, roundingTol: tol,
        }]);
        if (!safeComp.ok) reports.push(`${units} ${comp}(${largest.name}): ${JSON.stringify({ margin: defaults.partSpacing, r: toolDiaOut / 2, ext: extComp, issues: safeComp.issues })}`);
      }
    }
    expect(reports).toEqual([]);
  });
});
