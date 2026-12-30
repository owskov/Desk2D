import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry,
  createBlankDocument,
  dimensionDisplayGeometry,
  makeBaseProps,
  type ArcEntity,
  type CadDocument,
  type DimensionEntity,
  type InsertEntity,
  type LineEntity,
  type PolylineEntity,
} from '@core/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { exportMultiLayoutPdf } from '../libs/export/multiPagePdf';
import { renderCadOverlay } from '../libs/renderer/canvasRenderer';
import {
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  isObjectPickStep,
  startCommand,
  type ActiveCommandState,
  type CommandPointMeta,
} from './commandRunner';
import { syncAssociativeDimensions } from '@parametric/index';
import { rotateEntity, stretchEntity, translateEntity } from '../libs/core/entityOps';

function mkLine(doc: CadDocument, id: string, x1: number, y1: number, x2: number, y2: number): LineEntity {
  return { ...makeBaseProps(doc), id, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } };
}

function mkArc(
  doc: CadDocument,
  id: string,
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  clockwise?: boolean,
): ArcEntity {
  return { ...makeBaseProps(doc), id, type: 'arc', center: { x: cx, y: cy }, radius, startAngle, endAngle, ...(clockwise ? { clockwise } : {}) };
}

function mkChamferPlateDoc(): CadDocument {
  // 100 x 80 plate with a 20 x 20 45° chamfer at bottom-right: (0,0)-(80,0)-(100,20)-(100,80)-(0,80)
  const doc = createBlankDocument();
  const poly: PolylineEntity = {
    ...makeBaseProps(doc),
    id: 'plate',
    type: 'polyline',
    closed: true,
    vertices: [
      { x: 0, y: 0 },
      { x: 80, y: 0 },
      { x: 100, y: 20 },
      { x: 100, y: 80 },
      { x: 0, y: 80 },
    ],
  };
  doc.entities = [poly];
  return doc;
}

function applyStep(
  doc: CadDocument,
  state: ActiveCommandState | null,
  action: { pt: { x: number; y: number }; tol?: number; meta?: CommandPointMeta } | string,
): { doc: CadDocument; state: ActiveCommandState | null; logs: string[] } {
  if (!state) return { doc, state: null, logs: [] };
  const res = typeof action === 'string'
    ? handleCommandInput(state, action, doc, null, 2)
    : handleCommandPoint(state, action.pt, doc, action.tol ?? 2, action.meta);
  const nextDoc = res.docPatch ? res.docPatch(doc) : doc;
  return { doc: nextDoc, state: res.nextState, logs: res.logs ?? [] };
}

function dims(doc: CadDocument): DimensionEntity[] {
  return doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
}

describe('DIMANGULAR: two lines, arc, corner snap rule, preview, associativity, round-trip', () => {
  it('measures 45° or 135° from two chamfer lines depending on cursor quadrant (never 225°)', () => {
    const doc = createBlankDocument();
    const bottom = mkLine(doc, 'l1', 0, 0, 80, 0);
    const chamfer = mkLine(doc, 'l2', 80, 0, 100, 20);
    doc.entities = [bottom, chamfer];

    // Quadrant outside under chamfer -> 45°
    let cur = doc;
    let st: ActiveCommandState | null = startCommand('DIMANGULAR', cur, new Set()).nextState;
    expect(isObjectPickStep(st)).toBe(false); // OSNAP stays on at step 0 so corner snap works
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 40, y: 0 } })); // click body of line 1
    expect(st).not.toBeNull();
    expect(isObjectPickStep(st)).toBe(true); // step 1 in 2-line mode is object-pick
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 90, y: 10 } })); // click body of line 2
    expect(st).not.toBeNull();

    // Preview in 45° quadrant (100, 8)
    const prev45 = computeCommandPreview(st!, { x: 100, y: 8 }, cur, 2);
    expect(prev45.entities).toHaveLength(1);
    expect(computeDimensionGeometry(prev45.entities[0] as DimensionEntity, cur).value).toBeCloseTo(45, 3);

    // Preview in 135° interior quadrant (75, 18)
    const prev135 = computeCommandPreview(st!, { x: 75, y: 18 }, cur, 2);
    expect(computeDimensionGeometry(prev135.entities[0] as DimensionEntity, cur).value).toBeCloseTo(135, 3);

    // Preview in opposite 45° quadrant (60, -10) -> still 45°, NEVER 225°!
    const prevOpp45 = computeCommandPreview(st!, { x: 60, y: -10 }, cur, 2);
    expect(computeDimensionGeometry(prevOpp45.entities[0] as DimensionEntity, cur).value).toBeCloseTo(45, 3);

    // Preview in opposite 135° quadrant (88, -18) -> 135°, NEVER 225°!
    const prevOpp135 = computeCommandPreview(st!, { x: 88, y: -18 }, cur, 2);
    expect(computeDimensionGeometry(prevOpp135.entities[0] as DimensionEntity, cur).value).toBeCloseTo(135, 3);

    // Place 45°
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 100, y: 8 } }));
    expect(st).toBeNull();
    expect(dims(cur)).toHaveLength(1);
    expect(computeDimensionGeometry(dims(cur)[0], cur).value).toBeCloseTo(45, 3);

    // Place 135° on the same two lines
    st = startCommand('DIMANGULAR', cur, new Set()).nextState!;
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 40, y: 0 } }));
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 90, y: 10 } }));
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 75, y: 18 } }));
    expect(dims(cur)).toHaveLength(2);
    expect(computeDimensionGeometry(dims(cur)[1], cur).value).toBeCloseTo(135, 3);
  });

  it('works on polyline segments, lines inside blocks, and non-touching lines', () => {
    // 1. Polyline segments (chamfered plate)
    let plateDoc = mkChamferPlateDoc();
    let st: ActiveCommandState | null = startCommand('DIMANGULAR', plateDoc, new Set()).nextState;
    ({ doc: plateDoc, state: st } = applyStep(plateDoc, st, { pt: { x: 40, y: 0 } }));
    ({ doc: plateDoc, state: st } = applyStep(plateDoc, st, { pt: { x: 90, y: 10 } }));
    ({ doc: plateDoc, state: st } = applyStep(plateDoc, st, { pt: { x: 100, y: 8 } }));
    expect(dims(plateDoc)).toHaveLength(1);
    expect(computeDimensionGeometry(dims(plateDoc)[0], plateDoc).value).toBeCloseTo(45, 3);

    // 2. Lines inside a block (INSERT)
    let blkDoc = createBlankDocument();
    blkDoc.blocks = {
      ...blkDoc.blocks,
      CHAMFER_BLK: {
        name: 'CHAMFER_BLK',
        basePoint: { x: 0, y: 0 },
        entities: [
          mkLine(blkDoc, 'bl1', 0, 0, 80, 0),
          mkLine(blkDoc, 'bl2', 80, 0, 100, 20),
        ],
      },
    };
    const ins: InsertEntity = {
      ...makeBaseProps(blkDoc),
      id: 'ins1',
      type: 'insert',
      blockName: 'CHAMFER_BLK',
      position: { x: 200, y: 50 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    blkDoc.entities = [ins];
    st = startCommand('DIMANGULAR', blkDoc, new Set()).nextState!;
    ({ doc: blkDoc, state: st } = applyStep(blkDoc, st, { pt: { x: 240, y: 50 } }));
    ({ doc: blkDoc, state: st } = applyStep(blkDoc, st, { pt: { x: 290, y: 60 } }));
    ({ doc: blkDoc, state: st } = applyStep(blkDoc, st, { pt: { x: 275, y: 68 } }));
    expect(dims(blkDoc)).toHaveLength(1);
    expect(computeDimensionGeometry(dims(blkDoc)[0], blkDoc).value).toBeCloseTo(135, 3);

    // 3. Non-touching lines whose extensions meet at (0, 0)
    let gapDoc = createBlankDocument();
    gapDoc.entities = [
      mkLine(gapDoc, 'g1', 30, 0, 100, 0),
      mkLine(gapDoc, 'g2', 30, 30, 100, 100),
    ];
    st = startCommand('DIMANGULAR', gapDoc, new Set()).nextState!;
    ({ doc: gapDoc, state: st } = applyStep(gapDoc, st, { pt: { x: 60, y: 0 } }));
    ({ doc: gapDoc, state: st } = applyStep(gapDoc, st, { pt: { x: 60, y: 60 } }));
    ({ doc: gapDoc, state: st } = applyStep(gapDoc, st, { pt: { x: 50, y: 20 } }));
    expect(dims(gapDoc)).toHaveLength(1);
    expect(computeDimensionGeometry(dims(gapDoc)[0], gapDoc).value).toBeCloseTo(45, 3);
  });

  it('rejects parallel lines with a clear message and changes nothing', () => {
    const doc = createBlankDocument();
    doc.entities = [
      mkLine(doc, 'p1', 0, 0, 100, 0),
      mkLine(doc, 'p2', 0, 30, 100, 30),
    ];
    let st: ActiveCommandState | null = startCommand('DIMANGULAR', doc, new Set()).nextState;
    let res = applyStep(doc, st, { pt: { x: 50, y: 0 } });
    st = res.state!;
    res = applyStep(res.doc, st, { pt: { x: 50, y: 30 } });
    expect(dims(res.doc)).toHaveLength(0);
    expect(res.logs.join(' ')).toMatch(/parallel/i);
    expect(res.state).not.toBeNull();
  });

  it('clicking an arc gives the arc angle in 2 clicks (including clockwise arcs and cursor drift)', () => {
    const doc = createBlankDocument();
    // 90° CCW arc from 0 to pi/2, radius 50
    const arc90 = mkArc(doc, 'a1', 0, 0, 50, 0, Math.PI / 2);
    // 120° clockwise arc from 120° to 0°
    const arcCw = mkArc(doc, 'a2', 200, 0, 40, (120 * Math.PI) / 180, 0, true);
    doc.entities = [arc90, arcCw];

    // Click on body of arc90 (even with indirect center snap pointing at (0,0)!)
    let cur = doc;
    let st: ActiveCommandState | null = startCommand('DIMANGULAR', cur, new Set()).nextState;
    ({ doc: cur, state: st } = applyStep(cur, st, {
      pt: { x: 0, y: 0 }, // hijacked by indirect center snap
      meta: {
        rawWorldPt: { x: 35.355, y: 35.355 },
        endSnap: { point: { x: 0, y: 0 }, kind: 'center', label: 'Center', guides: [] },
      },
    }));
    expect(st).not.toBeNull();
    // Even if cursor drifts outside the 90° wedge, arc angle stays 90° (never flips to 270°)
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: -40, y: -40 } }));
    expect(st).toBeNull();
    expect(dims(cur)).toHaveLength(1);
    expect(computeDimensionGeometry(dims(cur)[0], cur).value).toBeCloseTo(90, 3);

    // Click clockwise 120° arc
    st = startCommand('DIMANGULAR', cur, new Set()).nextState!;
    const midCw = { x: 200 + 40 * Math.cos(Math.PI / 3), y: 40 * Math.sin(Math.PI / 3) };
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: midCw }));
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 225, y: 45 } }));
    expect(dims(cur)).toHaveLength(2);
    expect(computeDimensionGeometry(dims(cur)[1], cur).value).toBeCloseTo(120, 3);
  });

  it('keeps 3-point flow with zero extra clicks on corner endpoint/intersection snaps, while midpoint snap picks the line', () => {
    const doc = createBlankDocument();
    doc.entities = [
      mkLine(doc, 'l1', 0, 0, 100, 0),
      mkLine(doc, 'l2', 0, 0, 0, 100),
      mkLine(doc, 'l3', 40, -30, 40, 30), // intersects l1 at (40, 0)
    ];

    // 1. Endpoint snap at corner (0,0) -> 3-point flow (4 clicks total, can create reflex 270°)
    let cur = doc;
    let st: ActiveCommandState | null = startCommand('DIMANGULAR', cur, new Set()).nextState;
    ({ doc: cur, state: st } = applyStep(cur, st, {
      pt: { x: 0, y: 0 },
      meta: { rawWorldPt: { x: 0.5, y: 0.5 }, endSnap: { point: { x: 0, y: 0 }, kind: 'endpoint', label: 'Endpoint', guides: [] } },
    }));
    expect(st?.points).toHaveLength(1);
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 100, y: 0 } }));
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 0, y: 100 } }));
    // Preview before clicking shows 270.00° clearly!
    const prev270 = computeCommandPreview(st!, { x: -30, y: -30 }, cur, 2);
    expect(computeDimensionGeometry(prev270.entities[0] as DimensionEntity, cur).label).toBe('270.00°');
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: -30, y: -30 } }));
    expect(st).toBeNull();
    expect(computeDimensionGeometry(dims(cur)[0], cur).value).toBeCloseTo(270, 3);

    // 2. Intersection snap at (40, 0) -> 3-point flow
    st = startCommand('DIMANGULAR', doc, new Set()).nextState!;
    ({ doc: cur, state: st } = applyStep(doc, st, {
      pt: { x: 40, y: 0 },
      meta: { rawWorldPt: { x: 40.3, y: 0.2 }, endSnap: { point: { x: 40, y: 0 }, kind: 'intersection', label: 'Intersection', guides: [] } },
    }));
    expect(st?.points).toHaveLength(1);
    expect(st?.points[0]).toEqual({ x: 40, y: 0 });

    // 3. Midpoint snap at (50, 0) -> picks line 1 (2-line flow!)
    st = startCommand('DIMANGULAR', doc, new Set()).nextState!;
    ({ doc: cur, state: st } = applyStep(doc, st, {
      pt: { x: 50, y: 0 },
      meta: { rawWorldPt: { x: 50, y: 0.2 }, endSnap: { point: { x: 50, y: 0 }, kind: 'midpoint', label: 'Midpoint', guides: [] } },
    }));
    expect(isObjectPickStep(st)).toBe(true); // entered SECOND_LINE!
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 0, y: 50 } }));
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 25, y: 25 } }));
    expect(computeDimensionGeometry(dims(cur)[0], cur).value).toBeCloseTo(90, 3);

    // 4. Typed 3-point coordinates (scripts) work identically to before
    st = startCommand('DIMANGULAR', doc, new Set()).nextState!;
    cur = doc;
    for (const c of ['0,0', '100,0', '100,100', '60,20']) ({ doc: cur, state: st } = applyStep(cur, st, c));
    expect(st).toBeNull();
    expect(computeDimensionGeometry(dims(cur)[0], cur).value).toBeCloseTo(45, 3);
  });

  it('follows MOVE, ROTATE (even > 90° without moving the dim), and STRETCH cleanly', () => {
    const doc = createBlankDocument();
    doc.entities = [
      mkLine(doc, 'l1', 0, 0, 80, 0),
      mkLine(doc, 'l2', 80, 0, 100, 20),
    ];
    let cur = doc;
    let st: ActiveCommandState | null = startCommand('DIMANGULAR', cur, new Set()).nextState;
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 40, y: 0 } }));
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 90, y: 10 } }));
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 100, y: 8 } })); // 45° outside chamfer
    expect(computeDimensionGeometry(dims(cur)[0], cur).value).toBeCloseTo(45, 3);

    // MOVE only the two lines by (+50, +30)
    const moved = syncAssociativeDimensions({
      ...cur,
      entities: cur.entities.map((e) => (e.type === 'line' ? translateEntity(e, 50, 30) : e)),
    });
    const movedDim = dims(moved)[0];
    expect(movedDim.p1.x).toBeCloseTo(130, 4);
    expect(movedDim.p1.y).toBeCloseTo(30, 4);
    expect(computeDimensionGeometry(movedDim, moved).value).toBeCloseTo(45, 3);

    // ROTATE only the two lines by 110° around (80, 0) -> angle stays 45° AND stays on the exact same side!
    const rotRad = (110 * Math.PI) / 180;
    const rotated = syncAssociativeDimensions({
      ...cur,
      entities: cur.entities.map((e) => (e.type === 'line' ? rotateEntity(e, { x: 80, y: 0 }, rotRad) : e)),
    });
    const rotDim = dims(rotated)[0];
    expect(computeDimensionGeometry(rotDim, rotated).value).toBeCloseTo(45, 3);
    // Verify arc bisector rotated by +110° (from 22.5° to 132.5°), NOT flipped to 312.5°!
    const gRot = computeDimensionGeometry(rotDim, rotated);
    const midAngDeg = (((Math.atan2(gRot.textPoint.y - rotDim.p1.y, gRot.textPoint.x - rotDim.p1.x) * 180) / Math.PI) + 360) % 360;
    expect(midAngDeg).toBeCloseTo(132.5, 1);

    // STRETCH the top of the chamfer (100, 20) -> (100, 20 + 14.641) so chamfer becomes 60°
    const dy = 20 * Math.tan(Math.PI / 3) - 20;
    const stretchBox = { minX: 95, minY: 15, maxX: 105, maxY: 25 };
    const stretched = syncAssociativeDimensions({
      ...cur,
      entities: cur.entities.map((e) => (e.id === 'l2' ? stretchEntity(e, stretchBox, { x: 0, y: dy }) : e)),
    });
    expect(computeDimensionGeometry(dims(stretched)[0], stretched).value).toBeCloseTo(60, 2);
  });

  it('keeps the exact same value across drawing, PDF, .f2d, DXF, and DWG save and reopen', async () => {
    let doc = mkChamferPlateDoc();
    let st: ActiveCommandState | null = startCommand('DIMANGULAR', doc, new Set()).nextState;
    ({ doc, state: st } = applyStep(doc, st, { pt: { x: 40, y: 0 } }));
    ({ doc, state: st } = applyStep(doc, st, { pt: { x: 90, y: 10 } }));
    ({ doc, state: st } = applyStep(doc, st, { pt: { x: 100, y: 8 } })); // 45°
    st = startCommand('DIMANGULAR', doc, new Set()).nextState!;
    ({ doc, state: st } = applyStep(doc, st, { pt: { x: 40, y: 0 } }));
    ({ doc, state: st } = applyStep(doc, st, { pt: { x: 90, y: 10 } }));
    ({ doc, state: st } = applyStep(doc, st, { pt: { x: 75, y: 18 } })); // 135°

    const labelsOf = (d: CadDocument) => dims(d).map((e) => dimensionDisplayGeometry(e, d).label);
    expect(labelsOf(doc)).toEqual(['45.00°', '135.00°']);

    // .f2d round-trip
    const f2dDoc = deserializeProject(serializeProject(doc));
    expect(labelsOf(f2dDoc)).toEqual(['45.00°', '135.00°']);

    // DXF round-trip
    const dxfDoc = parseDxf(writeDxf(doc));
    expect(labelsOf(dxfDoc)).toEqual(['45.00°', '135.00°']);

    // DWG round-trip
    const dwgDoc = (await parseDwg(writeDwgR2000(doc), 'chamfer.dwg')).doc;
    expect(labelsOf(dwgDoc)).toEqual(['45.00°', '135.00°']);

    // PDF export contains both 45.00° and 135.00°
    const pdfBytes = exportMultiLayoutPdf(doc);
    const pdfText = new TextDecoder('latin1').decode(pdfBytes);
    expect(pdfText).toContain('45.00');
    expect(pdfText).toContain('135.00');
  });

  it('arc angular dimension follows MOVE and ROTATE, and Enter/V or noun-first work cleanly', () => {
    const doc = createBlankDocument();
    const arc90 = mkArc(doc, 'a1', 0, 0, 50, 0, Math.PI / 2);
    const l1 = mkLine(doc, 'l1', 200, 0, 280, 0);
    const l2 = mkLine(doc, 'l2', 280, 0, 300, 20);
    doc.entities = [arc90, l1, l2];

    // Noun-first on 1 pre-selected arc
    let cur = doc;
    let st: ActiveCommandState | null = startCommand('DIMANGULAR', cur, new Set(['a1'])).nextState;
    expect(st?.mode).toBe('PLACE_ARC');
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 40, y: 40 } }));
    expect(st).toBeNull();
    expect(computeDimensionGeometry(dims(cur)[0], cur).value).toBeCloseTo(90, 3);

    // ROTATE only the arc by 120° around (0, 0) -> angular dim follows and stays 90° (never flips to 270°!)
    const rotArc = syncAssociativeDimensions({
      ...cur,
      entities: cur.entities.map((e) => (e.id === 'a1' ? rotateEntity(e, { x: 0, y: 0 }, (120 * Math.PI) / 180) : e)),
    });
    expect(computeDimensionGeometry(dims(rotArc)[0], rotArc).value).toBeCloseTo(90, 3);

    // Noun-first on 2 pre-selected non-parallel lines
    st = startCommand('DIMANGULAR', cur, new Set(['l1', 'l2'])).nextState;
    expect(st?.mode).toBe('PLACE_LINES');
    ({ doc: cur, state: st } = applyStep(cur, st, { pt: { x: 300, y: 8 } }));
    expect(computeDimensionGeometry(dims(cur)[1], cur).value).toBeCloseTo(45, 3);

    // Enter or V enters 3-point vertex mode explicitly
    st = startCommand('DIMANGULAR', cur, new Set()).nextState!;
    ({ state: st } = applyStep(cur, st, ''));
    expect(st?.mode).toBe('VERTEX');
    expect(st?.prompt).toBe('DIMANGULAR Specify angle vertex point:');
  });

  it('draws 3-point reflex preview number (225.00°) visibly on canvas even when zoomed out', () => {
    const doc = createBlankDocument();
    doc.camera = { x: 0, y: 0, zoom: 0.2 }; // tiny zoom where dimFontPx < 1.4!
    let st: ActiveCommandState | null = startCommand('DIMANGULAR', doc, new Set()).nextState;
    ({ state: st } = applyStep(doc, st, '80,0'));
    ({ state: st } = applyStep(doc, st, '0,0'));
    ({ state: st } = applyStep(doc, st, '100,20'));
    // Cursor on reflex side (90, -50) -> 225.00°
    const cursor = { x: 90, y: -50 };
    const prev = computeCommandPreview(st!, cursor, doc, doc.camera.zoom);
    expect(prev.entities).toHaveLength(1);
    expect(computeDimensionGeometry(prev.entities[0] as DimensionEntity, doc).label).toBe('225.00°');

    const drawnTexts: string[] = [];
    const ctx = {
      save: () => {}, restore: () => {}, beginPath: () => {}, moveTo: () => {}, lineTo: () => {},
      closePath: () => {}, arc: () => {}, rect: () => {}, roundRect: () => {}, stroke: () => {}, fill: () => {},
      translate: () => {}, rotate: () => {}, setLineDash: () => {}, clearRect: () => {},
      measureText: (t: string) => ({ width: t.length * 7 }),
      fillText: (t: string) => { drawnTexts.push(t); },
      strokeText: () => {},
      font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, textAlign: '', textBaseline: '',
    } as unknown as CanvasRenderingContext2D;

    renderCadOverlay(ctx, 1280, 800, doc, {
      theme: 'light',
      cursorWorld: cursor,
      snap: null,
      activeCommand: 'DIMANGULAR',
      previewEntities: prev.entities,
      rubberBands: prev.rubberBands,
      selectedIds: new Set(),
      hoveredId: null,
      activeGrip: null,
      grips: [],
      selectionBox: null,
      lassoOrFence: null,
      inferredConstraints: [],
      basePoint: { x: 80, y: 0 },
    } as never);
    expect(drawnTexts.some((t) => t.includes('225.00'))).toBe(true);
  });
});
