import { describe, expect, it } from 'vitest';
import {
  applyEntityGripMove,
  cloneEntitySetWithRemap,
  computeDimensionGeometry,
  createBlankDocument,
  createPathArray,
  createPolarArray,
  createRectangularArray,
  explodeEntity,
  getEntityGrips,
  makeBaseProps,
  mirrorEntity,
  resolveInsertEntities,
  rotateEntity,
  scaleEntity,
  setDimPropertyOverride,
  setDimScaleOverride,
  stretchEntity,
  translateEntity,
  type CadDocument,
  type CadEntity,
  type CircleEntity,
  type DimensionEntity,
  type InsertEntity,
  type LineEntity,
} from '@core/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { writeDwg } from '@dwg/writer';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { exportMultiLayoutPdf } from '@export/multiPagePdf';
import { verifyDrawingSave } from '@export/verifyDrawingSave';
import { handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { repairDimensionVertexRefs, syncAssociativeDimensions } from '../parametric/associative';
import { AgentSessionManager, executeAgentTool } from '../agent/index';

const DEG = Math.PI / 180;

const ordinatesOf = (doc: CadDocument): DimensionEntity[] =>
  [...doc.entities, ...Object.values(doc.blocks).flatMap((b) => b.entities), ...doc.layouts.flatMap((l) => l.paperEntities ?? [])]
    .filter((e): e is DimensionEntity => e.type === 'dimension' && e.dimType === 'ordinate');

const labelOf = (dim: DimensionEntity, doc: CadDocument) => computeDimensionGeometry(dim, doc).label;
const pdfText = (doc: CadDocument) => Array.from(exportMultiLayoutPdf(doc), (b) => String.fromCharCode(b)).join('');

function makeOrdinate(doc: CadDocument, feature: { x: number; y: number }, leader: { x: number; y: number }) {
  let st = startCommand('DIMORDINATE', doc, new Set()).nextState!;
  st = handleCommandPoint(st, feature, doc, 1).nextState!;
  const res = handleCommandPoint(st, leader, doc, 1);
  expect(res.pushUndo).toBe(true);
  const next = res.docPatch!(doc);
  return { doc: next, dim: ordinatesOf(next).at(-1)! };
}

function runStretch(doc: CadDocument, p1: { x: number; y: number }, p2: { x: number; y: number }, base: { x: number; y: number }, to: { x: number; y: number }) {
  let st = startCommand('STRETCH', doc, new Set()).nextState!;
  st = handleCommandPoint(st, p1, doc, 1).nextState!;
  st = handleCommandPoint(st, p2, doc, 1).nextState!;
  st = handleCommandPoint(st, base, doc, 1).nextState!;
  const res = handleCommandPoint(st, to, doc, 1);
  expect(res.pushUndo).toBe(true);
  const raw = res.docPatch!(doc);
  return syncAssociativeDimensions(repairDimensionVertexRefs(doc, raw));
}

function circleDoc(): CadDocument {
  const doc = createBlankDocument('OrdCircle');
  doc.entities.push({
    ...makeBaseProps(doc),
    id: 'C',
    type: 'circle',
    center: { x: 50, y: 20 },
    radius: 5,
  } as CircleEntity);
  return doc;
}

function lineDoc(): CadDocument {
  const doc = createBlankDocument('OrdLine');
  doc.entities.push({
    ...makeBaseProps(doc),
    id: 'L',
    type: 'line',
    p1: { x: 10, y: 20 },
    p2: { x: 50, y: 20 },
  } as LineEntity);
  return doc;
}

async function expectAllFormats(doc: CadDocument, wantAxis: 'x' | 'y', wantLabel: string) {
  const ord = ordinatesOf(doc)[0];
  expect(ord.ordinateAxis).toBe(wantAxis);
  expect(labelOf(ord, doc)).toBe(wantLabel);

  // .f2d
  const f2dText = serializeProject(doc);
  const f2dDoc = deserializeProject(f2dText, 'test.f2d');
  expect(ordinatesOf(f2dDoc)[0].ordinateAxis).toBe(wantAxis);
  expect(labelOf(ordinatesOf(f2dDoc)[0], f2dDoc)).toBe(wantLabel);
  expect(await verifyDrawingSave(doc, new Blob([f2dText]), 'test.f2d')).toBe(true);

  // DXF
  const dxfText = writeDxf(doc);
  const dxfDoc = parseDxf(dxfText, 'test.dxf');
  expect(ordinatesOf(dxfDoc)[0].ordinateAxis).toBe(wantAxis);
  expect(labelOf(ordinatesOf(dxfDoc)[0], dxfDoc)).toBe(wantLabel);
  expect(await verifyDrawingSave(doc, new Blob([dxfText]), 'test.dxf')).toBe(true);

  // DWG R2000
  const dwgBytes = writeDwgR2000(doc);
  const dwgDoc = (await parseDwg(dwgBytes, 'test.dwg')).doc;
  expect(ordinatesOf(dwgDoc)[0].ordinateAxis).toBe(wantAxis);
  expect(labelOf(ordinatesOf(dwgDoc)[0], dwgDoc)).toBe(wantLabel);
  expect(await verifyDrawingSave(doc, new Blob([dwgBytes as BlobPart]), 'test.dwg')).toBe(true);

  // PDF
  expect(pdfText(doc)).toContain(`(${wantLabel})`);
  expect(pdfText(f2dDoc)).toContain(`(${wantLabel})`);
  expect(pdfText(dxfDoc)).toContain(`(${wantLabel})`);
  expect(pdfText(dwgDoc)).toContain(`(${wantLabel})`);
}

describe('DIMORDINATE keeps its original axis (koordinatmaal-akse-01)', () => {
  it('stores ordinateAxis on creation and keeps X=85.00 after STRETCH of circle feature without text across screen, F2D, DXF, DWG and PDF', async () => {
    const { doc, dim } = makeOrdinate(circleDoc(), { x: 50, y: 20 }, { x: 50, y: 40 });
    expect(dim.ordinateAxis).toBe('x');
    expect(labelOf(dim, doc)).toBe('X=50.00');

    const stretched = runStretch(doc, { x: 40, y: 10 }, { x: 60, y: 30 }, { x: 0, y: 0 }, { x: 35, y: 0 });
    await expectAllFormats(stretched, 'x', 'X=85.00');
  });

  it('keeps X=85.00 after STRETCH of line endpoint without text across all formats', async () => {
    const { doc, dim } = makeOrdinate(lineDoc(), { x: 50, y: 20 }, { x: 50, y: 40 });
    expect(dim.ordinateAxis).toBe('x');
    const stretched = runStretch(doc, { x: 40, y: 10 }, { x: 60, y: 30 }, { x: 0, y: 0 }, { x: 35, y: 0 });
    await expectAllFormats(stretched, 'x', 'X=85.00');
  });

  it('keeps Y axis after vertical STRETCH without text and X axis after horizontal STRETCH of text only', async () => {
    const { doc: docY, dim: dimY } = makeOrdinate(circleDoc(), { x: 50, y: 20 }, { x: 90, y: 20 });
    expect(dimY.ordinateAxis).toBe('y');
    expect(labelOf(dimY, docY)).toBe('Y=20.00');
    const stretchedY = runStretch(docY, { x: 40, y: 10 }, { x: 60, y: 30 }, { x: 0, y: 0 }, { x: 0, y: 60 });
    await expectAllFormats(stretchedY, 'y', 'Y=80.00');

    const { doc: docX } = makeOrdinate(circleDoc(), { x: 50, y: 20 }, { x: 50, y: 40 });
    const stretchedText = runStretch(docX, { x: 45, y: 35 }, { x: 55, y: 45 }, { x: 0, y: 0 }, { x: 100, y: 0 });
    await expectAllFormats(stretchedText, 'x', 'X=50.00');
  });

  it('keeps axis and updates value after MOVE of hole alone and MOVE of hole + dimension', () => {
    const { doc } = makeOrdinate(circleDoc(), { x: 50, y: 20 }, { x: 50, y: 40 });
    const movedHole = syncAssociativeDimensions(
      repairDimensionVertexRefs(doc, {
        ...doc,
        entities: doc.entities.map((e) => (e.id === 'C' ? translateEntity(e, 35, 0) : e)),
      }),
    );
    expect(ordinatesOf(movedHole)[0].ordinateAxis).toBe('x');
    expect(labelOf(ordinatesOf(movedHole)[0], movedHole)).toBe('X=85.00');

    const movedBoth = syncAssociativeDimensions(
      repairDimensionVertexRefs(doc, {
        ...doc,
        entities: doc.entities.map((e) => translateEntity(e, 35, 0)),
      }),
    );
    expect(ordinatesOf(movedBoth)[0].ordinateAxis).toBe('x');
    expect(labelOf(ordinatesOf(movedBoth)[0], movedBoth)).toBe('X=50.00');
  });

  it('grips expose only p1 and textPos and keep axis when dragging either feature point or text', () => {
    const { doc, dim } = makeOrdinate(circleDoc(), { x: 50, y: 20 }, { x: 50, y: 40 });
    const grips = getEntityGrips(dim, doc);
    expect(grips.map((g) => g.gripId)).toEqual(['p1', 'textPos']);

    // Drag text grip far horizontally: keeps X=50.00 AND stays associative to circle C
    const textDragged = applyEntityGripMove(dim, 'textPos', { x: 150, y: 40 }, doc) as DimensionEntity;
    const afterTextDrag = syncAssociativeDimensions({
      ...doc,
      entities: doc.entities.map((e) => (e.id === dim.id ? textDragged : e)),
    });
    expect(ordinatesOf(afterTextDrag)[0].ordinateAxis).toBe('x');
    expect(labelOf(ordinatesOf(afterTextDrag)[0], afterTextDrag)).toBe('X=50.00');
    expect(ordinatesOf(afterTextDrag)[0].assocRef1?.entityId).toBe('C');

    // Drag feature grip p1 to (85, 20) while textPos stays at (50, 40): updates to X=85.00 and does not snap back
    const p1Dragged = applyEntityGripMove(dim, 'p1', { x: 85, y: 20 }, doc) as DimensionEntity;
    const afterP1Drag = syncAssociativeDimensions({
      ...doc,
      entities: doc.entities.map((e) => (e.id === dim.id ? p1Dragged : e)),
    });
    expect(ordinatesOf(afterP1Drag)[0].ordinateAxis).toBe('x');
    expect(labelOf(ordinatesOf(afterP1Drag)[0], afterP1Drag)).toBe('X=85.00');
  });

  it('keeps axis and value across ROTATE (90° & 30°, WCS & rotated UCS), MIRROR, SCALE, COPY, ARRAY, BLOCK/INSERT and Properties edits', () => {
    const { doc, dim } = makeOrdinate(circleDoc(), { x: 50, y: 20 }, { x: 50, y: 40 });

    // ROTATE 90° and 30° in WCS: axis stays 'x', frame rotates with dimension, value stays 50.00
    for (const deg of [90, 30, -90]) {
      const r = rotateEntity(dim, { x: 0, y: 0 }, deg * DEG) as DimensionEntity;
      expect(r.ordinateAxis).toBe('x');
      expect(labelOf(r, doc)).toBe('X=50.00');
    }

    // Rotated UCS (30° around 10,10) + ROTATE 90°
    const ucsDoc = { ...createBlankDocument('UcsOrd'), ucs: { origin: { x: 10, y: 10 }, rotation: 30 * DEG } };
    const f = { x: 10 + 40 * Math.cos(30 * DEG) - 25 * Math.sin(30 * DEG), y: 10 + 40 * Math.sin(30 * DEG) + 25 * Math.cos(30 * DEG) };
    const l = { x: 10 + 40 * Math.cos(30 * DEG) - 45 * Math.sin(30 * DEG), y: 10 + 40 * Math.sin(30 * DEG) + 45 * Math.cos(30 * DEG) };
    const { doc: madeUcs, dim: ucsDim } = makeOrdinate(ucsDoc, f, l);
    expect(ucsDim.ordinateAxis).toBe('x');
    expect(labelOf(ucsDim, madeUcs)).toBe('X=40.00');
    const rotUcs = rotateEntity(ucsDim, { x: 0, y: 0 }, 90 * DEG) as DimensionEntity;
    expect(rotUcs.ordinateAxis).toBe('x');
    expect(labelOf(rotUcs, madeUcs)).toBe('X=40.00');

    // MIRROR (vertical, horizontal, 45° diagonal)
    for (const [a, b] of [
      [{ x: 0, y: 0 }, { x: 0, y: 100 }],
      [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      [{ x: 0, y: 0 }, { x: 100, y: 100 }],
    ] as const) {
      const m = mirrorEntity(dim, a, b) as DimensionEntity;
      expect(m.ordinateAxis).toBe('x');
      expect(labelOf(m, doc)).toBe('X=50.00');
    }

    // SCALE 2x
    const sc = scaleEntity(dim, { x: 0, y: 0 }, 2) as DimensionEntity;
    expect(sc.ordinateAxis).toBe('x');
    expect(labelOf(sc, doc)).toBe('X=100.00');

    // COPY
    const copied = cloneEntitySetWithRemap(doc.entities, (e) => translateEntity(e, 100, 0));
    const copiedDim = copied.find((e): e is DimensionEntity => e.type === 'dimension')!;
    expect(copiedDim.ordinateAxis).toBe('x');
    expect(labelOf(copiedDim, doc)).toBe('X=50.00');

    // ARRAY (rectangular, polar rotated, polar unrotated, path)
    const rectArr = createRectangularArray([dim], 2, 2, 30, 40) as DimensionEntity[];
    const polarRot = createPolarArray([dim], { x: 0, y: 0 }, 4, 360, true, doc) as DimensionEntity[];
    const polarFlat = createPolarArray([dim], { x: 0, y: 0 }, 4, 360, false, doc) as DimensionEntity[];
    const pathLine = { ...makeBaseProps(doc), id: 'P', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 } } as LineEntity;
    const pathArr = createPathArray([dim], pathLine, doc, 'count', 3, true) as DimensionEntity[];
    for (const d of [...rectArr, ...polarRot, ...polarFlat, ...pathArr]) {
      expect(d.ordinateAxis).toBe('x');
      expect(labelOf(d, doc)).toBe('X=50.00');
    }

    // BLOCK / INSERT (normal, rotated 90°, mirrored) + EXPLODE
    const blkDoc = createBlankDocument('BlkOrd');
    blkDoc.blocks.ORD_BLK = { name: 'ORD_BLK', basePoint: { x: 0, y: 0 }, entities: [dim] };
    const inserts: InsertEntity[] = [
      { ...makeBaseProps(blkDoc), id: 'i1', type: 'insert', blockName: 'ORD_BLK', position: { x: 20, y: 30 }, scaleX: 1, scaleY: 1, rotation: 0 },
      { ...makeBaseProps(blkDoc), id: 'i2', type: 'insert', blockName: 'ORD_BLK', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 90 * DEG },
      { ...makeBaseProps(blkDoc), id: 'i3', type: 'insert', blockName: 'ORD_BLK', position: { x: 0, y: 0 }, scaleX: -1, scaleY: 1, rotation: 0 },
    ];
    for (const ins of inserts) {
      const resolved = resolveInsertEntities(ins, blkDoc).find((e): e is DimensionEntity => e.type === 'dimension')!;
      expect(resolved.ordinateAxis).toBe('x');
      expect(labelOf(resolved, blkDoc)).toBe('X=50.00');
      const exploded = explodeEntity(ins, blkDoc)?.find((e): e is DimensionEntity => e.type === 'dimension')!;
      expect(exploded.ordinateAxis).toBe('x');
      expect(labelOf(exploded, blkDoc)).toBe('X=50.00');
    }

    // Properties edits on ordinate (textHeight, precision, dimScale, textOverride) and on bound circle (center X)
    const stretched = runStretch(doc, { x: 40, y: 10 }, { x: 60, y: 30 }, { x: 0, y: 0 }, { x: 35, y: 0 });
    const sDim = ordinatesOf(stretched)[0];
    const p1 = setDimPropertyOverride(sDim, stretched, 'precision', 1);
    const p2 = setDimPropertyOverride(p1, stretched, 'textHeight', 5);
    const p3 = setDimScaleOverride(p2, stretched, 2);
    const p4: DimensionEntity = { ...p3, textOverride: '<> MM' };
    expect(p4.ordinateAxis).toBe('x');
    expect(labelOf(p4, stretched)).toBe('X=85.0 MM');

    // Editing bound circle center X in Properties (50 -> 140) on a DXF-reopened associative ordinate
    const dxfReopened = parseDxf(writeDxf(doc), 'assoc.dxf');
    const cReopened = dxfReopened.entities.find((e): e is CircleEntity => e.type === 'circle')!;
    const propMoved = syncAssociativeDimensions({
      ...dxfReopened,
      entities: dxfReopened.entities.map((e) => (e.id === cReopened.id ? { ...e, center: { x: 140, y: 20 } } : e)),
    });
    expect(ordinatesOf(propMoved)[0].ordinateAxis).toBe('x');
    expect(labelOf(ordinatesOf(propMoved)[0], propMoved)).toBe('X=140.00');
  });

  it('old .f2d files without ordinateAxis open with the same value and lock the axis for later edits', () => {
    const doc = createBlankDocument('Legacy');
    const legacyX = {
      ...makeBaseProps(doc),
      id: 'legX',
      type: 'dimension',
      dimType: 'ordinate',
      p1: { x: 50, y: 20 },
      p2: { x: 50, y: 20 },
      textPos: { x: 50, y: 40 },
    } as DimensionEntity;
    const legacyY = {
      ...makeBaseProps(doc),
      id: 'legY',
      type: 'dimension',
      dimType: 'ordinate',
      p1: { x: 50, y: 20 },
      p2: { x: 50, y: 20 },
      textPos: { x: 90, y: 20 },
    } as DimensionEntity;
    doc.entities = [legacyX];
    doc.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [legacyY] };
    doc.layouts[0].paperEntities = [{ ...legacyX, id: 'paperLegX' }];

    const json = serializeProject(doc);
    expect(json).not.toContain('ordinateAxis');

    const opened = deserializeProject(json, 'legacy.f2d');
    const modelOrd = opened.entities[0] as DimensionEntity;
    const blkOrd = opened.blocks.B.entities[0] as DimensionEntity;
    const paperOrd = opened.layouts[0].paperEntities![0] as DimensionEntity;
    expect(modelOrd.ordinateAxis).toBe('x');
    expect(labelOf(modelOrd, opened)).toBe('X=50.00');
    expect(blkOrd.ordinateAxis).toBe('y');
    expect(labelOf(blkOrd, opened)).toBe('Y=20.00');
    expect(paperOrd.ordinateAxis).toBe('x');
    expect(labelOf(paperOrd, opened)).toBe('X=50.00');

    // Stretching after opening keeps X=85.00 instead of flipping to Y=20.00
    const stretched = stretchEntity(modelOrd, { minX: 40, minY: 10, maxX: 60, maxY: 30 }, { x: 35, y: 0 }) as DimensionEntity;
    expect(stretched.ordinateAxis).toBe('x');
    expect(labelOf(stretched, opened)).toBe('X=85.00');

    // Invalid ordinateAxis in .f2d is rejected
    const bad = JSON.parse(serializeProject(opened));
    bad.document.entities[0].ordinateAxis = 'z';
    expect(() => deserializeProject(JSON.stringify(bad), 'bad.f2d')).toThrow();
  });

  it('preserves explicit axis from external DXF files even when leader geometry favors the other axis', async () => {
    const extDxf = [
      0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      // X ordinate (bit 64 set: 6 | 32 | 64 = 102) with a mostly horizontal leader (85,20)->(50,40)
      0, 'DIMENSION', 5, '1A', 100, 'AcDbEntity', 8, '0', 100, 'AcDbDimension',
      10, 0, 20, 0, 30, 0, 11, 50, 21, 40, 31, 0, 70, 102, 3, 'Standard',
      100, 'AcDbOrdinateDimension', 13, 85, 23, 20, 33, 0, 14, 50, 24, 40, 34, 0,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';
    const doc = parseDxf(extDxf, 'ext.dxf');
    await expectAllFormats(doc, 'x', '85.00');

    // Legacy AC1004 DWG writer also keeps the axis and value
    const legacyDwgDoc = (await parseDwg(writeDwg(doc), 'legacy.dwg')).doc;
    expect(ordinatesOf(legacyDwgDoc)[0].ordinateAxis).toBe('x');
    expect(labelOf(ordinatesOf(legacyDwgDoc)[0], legacyDwgDoc)).toBe('85.00');
  });

  it('keeps moved ordinate origin (ordinate_origin) and axis after STRETCH without text', async () => {
    const base = { ...circleDoc(), ucs: { origin: { x: 100, y: 50 }, rotation: 0 } };
    base.entities[0] = { ...(base.entities[0] as CircleEntity), center: { x: 130, y: 80 } };
    const { doc, dim } = makeOrdinate(base, { x: 130, y: 80 }, { x: 130, y: 120 });
    expect(dim.ordinateAxis).toBe('x');
    expect(dim.ordinateOrigin).toEqual({ x: 100, y: 50 });
    expect(labelOf(dim, doc)).toBe('X=30.00');

    const stretched = runStretch(doc, { x: 120, y: 70 }, { x: 140, y: 90 }, { x: 0, y: 0 }, { x: 50, y: 0 });
    expect(ordinatesOf(stretched)[0].ordinateOrigin).toEqual({ x: 100, y: 50 });
    await expectAllFormats(stretched, 'x', 'X=80.00');
  });

  it('AI add_entities stores ordinateAxis at creation time so later STRETCH keeps the axis', async () => {
    const mgr = new AgentSessionManager();
    await executeAgentTool(mgr, 'cad_new_drawing', { name: 'AiOrd', units: 'mm', template: 'blank' });
    const res = await executeAgentTool(mgr, 'cad_add_entities', {
      entities: [{ type: 'dimension', dimType: 'ordinate', p1: [50, 20], p2: [50, 20], textPos: [50, 40] }],
    });
    expect(res.ok).toBe(true);
    const activeDoc = mgr.getDocument();
    const created = ordinatesOf(activeDoc)[0];
    expect(created.ordinateAxis).toBe('x');
    const stretched = stretchEntity(created, { minX: 40, minY: 10, maxX: 60, maxY: 30 }, { x: 35, y: 0 }) as DimensionEntity;
    expect(stretched.ordinateAxis).toBe('x');
    expect(labelOf(stretched, activeDoc)).toBe('X=85.00');
  });

  it('verifyDrawingSave detects a flipped ordinateAxis', async () => {
    const { doc } = makeOrdinate(circleDoc(), { x: 50, y: 20 }, { x: 50, y: 40 });
    const flipped: CadDocument = {
      ...doc,
      entities: doc.entities.map((e) => (e.type === 'dimension' ? { ...e, ordinateAxis: 'y' } : e)),
    };
    const dxfText = writeDxf(flipped);
    expect(await verifyDrawingSave(doc, new Blob([dxfText]), 'flipped.dxf')).toBe(false);
  });
});
