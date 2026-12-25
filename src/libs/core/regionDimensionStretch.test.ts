import { describe, expect, it } from 'vitest';
import {
  applyEntityGripMove,
  clearDocumentSceneIndexCache,
  createBlankDocument,
  getDocumentSceneIndex,
  getEntityGrips,
  makeBaseProps,
  mirrorEntity,
  resolveInsertEntities,
  rotateEntity,
  scaleEntity,
  stretchEntity,
  translateEntity,
} from './index';
import { resolveSnap } from './snap';
import { parseDxf } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { dist, sampleArc, type Point2D } from '../geom/index';
import {
  bindDimensionAssociations,
  repairDimensionVertexRefs,
  syncAssociativeDimensions,
} from '../parametric/associative';
import { startCommand, handleCommandInput } from '../../engine/commandRunner';
import type {
  BlockDefinition,
  CadDocument,
  CadEntity,
  DimensionEntity,
  InsertEntity,
  RegionCurveSpan,
  RegionEntity,
} from './types';
import { expectGrowth } from '../../test-support/growth';

function makeDoc(): CadDocument {
  const doc = createBlankDocument('RegionDimStretchTest', 'mm');
  doc.settings.osnapEnabled = true;
  doc.settings.osnapModes = {
    ...doc.settings.osnapModes,
    endpoint: true,
    midpoint: true,
    center: true,
    intersection: true,
    perpendicular: true,
    tangent: true,
    nearest: true,
    quadrant: true,
    node: true,
    insertion: true,
    extension: false,
    parallel: false,
  };
  return doc;
}

function onlyMode(doc: CadDocument, mode: keyof CadDocument['settings']['osnapModes']): CadDocument {
  const modes = { ...doc.settings.osnapModes };
  for (const k of Object.keys(modes) as (keyof typeof modes)[]) modes[k] = false;
  modes[mode] = true;
  return { ...doc, settings: { ...doc.settings, osnapEnabled: true, osnapModes: modes } };
}

function makeCircleLoop(cx: number, cy: number, r: number, segs = 48): Point2D[] {
  return sampleArc(
    { center: { x: cx, y: cy }, radius: r, startAngle: 0, endAngle: Math.PI * 2, clockwise: true },
    undefined,
    segs,
  ).slice(0, -1);
}

function makeLinearDim(
  doc: CadDocument,
  id: string,
  p1: Point2D,
  p2: Point2D,
  textPos: Point2D,
  linearDir: 'horizontal' | 'vertical' | 'auto' = 'horizontal',
  layer = '0',
): DimensionEntity {
  const raw: DimensionEntity = {
    ...makeBaseProps(doc),
    id,
    layer,
    type: 'dimension',
    dimType: 'linear',
    linearDir,
    p1: { ...p1 },
    p2: { ...p2 },
    textPos: { ...textPos },
  };
  return bindDimensionAssociations(raw, doc, 1e-2);
}

function dimOf(doc: CadDocument, id: string): DimensionEntity {
  const d = doc.entities.find((e): e is DimensionEntity => e.type === 'dimension' && e.id === id);
  if (!d) throw new Error(`Missing dimension ${id}`);
  return d;
}

function runBool(
  cmd: 'UNION' | 'SUBTRACT',
  doc: CadDocument,
  ids: string[],
  keep = false,
): CadDocument {
  let res = startCommand(cmd, doc, new Set(ids));
  let state = res.nextState;
  if (keep && state) {
    res = handleCommandInput(state, 'KEEP', doc, { x: 0, y: 0 }, 2);
    state = res.nextState;
  }
  if (!res.docPatch && state) {
    res = handleCommandInput(state, '', doc, { x: 0, y: 0 }, 2);
  }
  if (!res.docPatch) throw new Error(`${cmd} did not produce docPatch: ${JSON.stringify(res.logs)}`);
  const next = res.docPatch(doc);
  return syncAssociativeDimensions(repairDimensionVertexRefs(doc, next));
}

describe('Region dimension stretch & dynamic block curves (region-maal-straek-01)', () => {
  it('1) STRETCH deforming one hole keeps all other corner/hole dims linked, never rebinds to a coinciding corner, and detaches only the deformed hole dim once', () => {
    const doc = makeDoc();
    // Stepped plate where corner v4 (160, 20) + 40 lands EXACTLY on corner v3 (200, 20) before stretch!
    const outer: Point2D[] = [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 20 },
      { x: 160, y: 20 },
      { x: 160, y: 100 },
      { x: 0, y: 100 },
    ];
    // Hole 1: left (untouched by stretch)
    const hole1 = makeCircleLoop(40, 50, 10);
    // Hole 2: right (fully inside stretch box -> moves intact by +40)
    const hole2 = makeCircleLoop(180, 10, 5);
    // Hole 3: straddles stretch box minX=130 -> partially stretched -> circle degrades to smooth!
    const hole3 = makeCircleLoop(130, 60, 12);

    const plate: RegionEntity = {
      ...makeBaseProps(doc),
      id: 'plate1',
      type: 'region',
      loops: [outer, hole1, hole2, hole3],
      curves: [
        { kind: 'circle', loopIndex: 1, center: { x: 40, y: 50 }, radius: 10 },
        { kind: 'circle', loopIndex: 2, center: { x: 180, y: 10 }, radius: 5 },
        { kind: 'circle', loopIndex: 3, center: { x: 130, y: 60 }, radius: 12 },
      ],
    };
    doc.entities.push(plate);

    const dimCorner = makeLinearDim(doc, 'dim_corner', { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 100, y: -20 }, 'horizontal');
    // dim_b points to v2 = (200, 20); during +40 stretch, v3 = (160, 20) lands on (200, 20)!
    const dimB = makeLinearDim(doc, 'dim_b', { x: 0, y: 20 }, { x: 200, y: 20 }, { x: 100, y: -35 }, 'horizontal');
    const dimHole1 = makeLinearDim(doc, 'dim_hole1', { x: 0, y: 0 }, { x: 40, y: 50 }, { x: 20, y: -50 }, 'horizontal');
    const dimHole2 = makeLinearDim(doc, 'dim_hole2', { x: 0, y: 0 }, { x: 180, y: 10 }, { x: 90, y: -65 }, 'horizontal');
    const dimHole3 = makeLinearDim(doc, 'dim_hole3', { x: 0, y: 0 }, { x: 130, y: 60 }, { x: 65, y: -80 }, 'horizontal');
    const dimHole3FromRight = makeLinearDim(
      doc,
      'dim_hole3_right',
      { x: 200, y: 0 },
      { x: 130, y: 60 },
      { x: 165, y: -95 },
      'horizontal',
    );

    expect(dimB.assocRef2).toEqual({ entityId: 'plate1', pointRole: 'vertex', loopIndex: 0, vertexIndex: 2 });
    expect(dimHole1.assocRef2).toEqual({ entityId: 'plate1', pointRole: 'center', vertexIndex: 0 });
    expect(dimHole2.assocRef2).toEqual({ entityId: 'plate1', pointRole: 'center', vertexIndex: 1 });
    expect(dimHole3.assocRef2).toEqual({ entityId: 'plate1', pointRole: 'center', vertexIndex: 2 });
    expect(dimHole3FromRight.assocRef1).toEqual({ entityId: 'plate1', pointRole: 'vertex', loopIndex: 0, vertexIndex: 1 });
    expect(dimHole3FromRight.assocRef2).toEqual({ entityId: 'plate1', pointRole: 'center', vertexIndex: 2 });

    const beforeDoc: CadDocument = {
      ...doc,
      entities: [...doc.entities, dimCorner, dimB, dimHole1, dimHole2, dimHole3, dimHole3FromRight],
    };

    // Stretch ONLY the region (x >= 130) by (+40, 0): v1(200,0)->(240,0), v2(200,20)->(240,20), v3(160,20)->(200,20),
    // v4(160,100)->(200,100), hole2 moves intact to (220,10), hole3 partially stretches -> smooth.
    const box = { minX: 130, minY: -5, maxX: 210, maxY: 110 };
    const rawAfter: CadDocument = {
      ...beforeDoc,
      entities: beforeDoc.entities.map((e) => (e.id === 'plate1' ? stretchEntity(e, box, { x: 40, y: 0 }) : e)),
    };

    const detached: string[] = [];
    const repaired = repairDimensionVertexRefs(beforeDoc, rawAfter, (d) => detached.push(d.id));
    const afterDoc = syncAssociativeDimensions(repaired);

    // Corner dims MUST stay linked to their original corners (200 -> 240), NEVER jump to v3!
    const afterCorner = dimOf(afterDoc, 'dim_corner');
    expect(afterCorner.assocRef2).toEqual({ entityId: 'plate1', pointRole: 'vertex', loopIndex: 0, vertexIndex: 1 });
    expect(afterCorner.p2.x).toBeCloseTo(240, 5);

    const afterB = dimOf(afterDoc, 'dim_b');
    expect(afterB.assocRef2).toEqual({ entityId: 'plate1', pointRole: 'vertex', loopIndex: 0, vertexIndex: 2 });
    expect(afterB.p2.x).toBeCloseTo(240, 5);
    expect(afterB.p2.y).toBeCloseTo(20, 5);

    // Intact holes keep their center links
    const afterH1 = dimOf(afterDoc, 'dim_hole1');
    expect(afterH1.assocRef2).toEqual({ entityId: 'plate1', pointRole: 'center', vertexIndex: 0 });
    expect(afterH1.p2.x).toBeCloseTo(40, 5);

    const afterH2 = dimOf(afterDoc, 'dim_hole2');
    expect(afterH2.assocRef2).toEqual({ entityId: 'plate1', pointRole: 'center', vertexIndex: 1 });
    expect(afterH2.p2.x).toBeCloseTo(220, 5);
    expect(afterH2.p2.y).toBeCloseTo(10, 5);

    // Deformed hole dims CANNOT keep their center link -> detached, keep exact old value & place, notified ONCE
    const afterH3 = dimOf(afterDoc, 'dim_hole3');
    expect(afterH3.assocRef1).toBeUndefined();
    expect(afterH3.assocRef2).toBeUndefined();
    expect(afterH3.p1).toEqual({ x: 0, y: 0 });
    expect(afterH3.p2).toEqual({ x: 130, y: 60 });

    const afterH3Right = dimOf(afterDoc, 'dim_hole3_right');
    expect(afterH3Right.assocRef1).toBeUndefined();
    expect(afterH3Right.assocRef2).toBeUndefined();
    expect(afterH3Right.p1).toEqual({ x: 200, y: 0 });
    expect(afterH3Right.p2).toEqual({ x: 130, y: 60 });

    expect(detached.sort()).toEqual(['dim_hole3', 'dim_hole3_right']);

    // A follow-up MOVE moves all still-linked dims, keeps detached dims in place, and does NOT notify again!
    const movedRaw: CadDocument = {
      ...afterDoc,
      entities: afterDoc.entities.map((e) => (e.id === 'plate1' ? translateEntity(e, 10, 5) : e)),
    };
    const detachedSecond: string[] = [];
    const movedDoc = syncAssociativeDimensions(
      repairDimensionVertexRefs(afterDoc, movedRaw, (d) => detachedSecond.push(d.id)),
    );
    expect(detachedSecond).toEqual([]);
    expect(dimOf(movedDoc, 'dim_b').p2).toEqual({ x: 250, y: 25 });
    expect(dimOf(movedDoc, 'dim_hole2').p2).toEqual({ x: 230, y: 15 });
    expect(dimOf(movedDoc, 'dim_hole3').p2).toEqual({ x: 130, y: 60 });
    expect(dimOf(movedDoc, 'dim_hole3_right').p1).toEqual({ x: 200, y: 0 });
  });

  it('1b) STRETCH selecting BOTH region and deformed-hole dim restores the detached dim to its pre-stretch value and place', () => {
    const doc = makeDoc();
    const plate: RegionEntity = {
      ...makeBaseProps(doc),
      id: 'plate_both',
      type: 'region',
      loops: [
        [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 80 }, { x: 0, y: 80 }],
        makeCircleLoop(60, 40, 15),
      ],
      curves: [{ kind: 'circle', loopIndex: 1, center: { x: 60, y: 40 }, radius: 15 }],
    };
    doc.entities.push(plate);
    const dimHole = makeLinearDim(doc, 'd_hole', { x: 0, y: 0 }, { x: 60, y: 40 }, { x: 30, y: -20 }, 'horizontal');
    const beforeDoc: CadDocument = { ...doc, entities: [...doc.entities, dimHole] };

    // Stretch box covers right half of hole AND dimHole.p2 (60, 40)!
    const box = { minX: 55, minY: -5, maxX: 130, maxY: 90 };
    const rawAfter: CadDocument = {
      ...beforeDoc,
      entities: beforeDoc.entities.map((e) => stretchEntity(e, box, { x: 25, y: 0 })),
    };

    const detached: string[] = [];
    const afterDoc = syncAssociativeDimensions(
      repairDimensionVertexRefs(beforeDoc, rawAfter, (d) => detached.push(d.id)),
    );
    expect(detached).toEqual(['d_hole']);
    const afterDim = dimOf(afterDoc, 'd_hole');
    expect(afterDim.assocRef1).toBeUndefined();
    expect(afterDim.assocRef2).toBeUndefined();
    expect(afterDim.p1).toEqual({ x: 0, y: 0 });
    expect(afterDim.p2).toEqual({ x: 60, y: 40 });
    expect(afterDim.textPos).toEqual({ x: 30, y: -20 });
  });

  it('2) Dynamic block with X and Y stretch grips shifts each hole center only along the axes that actually moved it, with exact Center and Quadrant OSNAP', () => {
    const buildDynDoc = (stretchX: number, stretchY: number): { doc: CadDocument; ins: InsertEntity } => {
      const doc = makeDoc();
      const base = makeBaseProps(doc);
      const plate: RegionEntity = {
        ...base,
        id: 'blk_plate',
        type: 'region',
        loops: [
          [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }],
          makeCircleLoop(50, 50, 10),   // H0: neither X nor Y moves
          makeCircleLoop(150, 50, 10),  // H1: only X moves (>= thresholdX=100, < thresholdY=100)
          makeCircleLoop(50, 150, 10),  // H2: only Y moves (< thresholdX=100, >= thresholdY=100)
          makeCircleLoop(150, 150, 10), // H3: both X and Y move
          makeCircleLoop(150, 100, 12), // H4: all X >= 100, but straddles thresholdY=100 -> deformed!
        ],
        curves: [
          { kind: 'circle', loopIndex: 1, center: { x: 50, y: 50 }, radius: 10 },
          { kind: 'circle', loopIndex: 2, center: { x: 150, y: 50 }, radius: 10 },
          { kind: 'circle', loopIndex: 3, center: { x: 50, y: 150 }, radius: 10 },
          { kind: 'circle', loopIndex: 4, center: { x: 150, y: 150 }, radius: 10 },
          { kind: 'circle', loopIndex: 5, center: { x: 150, y: 100 }, radius: 12 },
        ],
      };
      const block: BlockDefinition = {
        name: 'DYN_PLATE',
        basePoint: { x: 0, y: 0 },
        entities: [plate],
        dynamicParams: [
          { id: 'p_w', name: 'Width', kind: 'stretch', axis: 'x', position: { x: 100, y: 0 } },
          { id: 'p_h', name: 'Height', kind: 'stretch', axis: 'y', position: { x: 0, y: 100 } },
        ],
      };
      doc.blocks[block.name] = block;
      const ins: InsertEntity = {
        ...base,
        id: 'ins_dyn',
        type: 'insert',
        blockName: 'DYN_PLATE',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        dynamicValues: { stretchX, stretchY },
      };
      doc.entities.push(ins);
      clearDocumentSceneIndexCache();
      return { doc, ins };
    };

    // Case A: large dy = 25 (previously lost Center & Quadrant OSNAP completely on X-only hole!)
    for (const [sx, sy] of [
      [30, 25],
      [30, 0.2], // Case B: small dy = 0.2 (previously snapped to wrong center (180, 50.2)!)
    ]) {
      const { doc, ins } = buildDynDoc(sx, sy);
      const resolved = resolveInsertEntities(ins, doc);
      const reg = resolved.find((e): e is RegionEntity => e.type === 'region')!;
      expect(reg).toBeDefined();

      // Check Center & Quadrant OSNAP on all 4 intact holes
      const expectedCenters: Array<[number, number]> = [
        [50, 50],
        [150 + sx, 50],
        [50, 150 + sy],
        [150 + sx, 150 + sy],
      ];
      const cenDoc = onlyMode(doc, 'center');
      const quadDoc = onlyMode(doc, 'quadrant');

      for (const [ex, ey] of expectedCenters) {
        const cen = resolveSnap({ x: ex + 0.5, y: ey - 0.5 }, cenDoc, 3);
        expect(cen.kind).toBe('center');
        expect(cen.point.x).toBeCloseTo(ex, 5);
        expect(cen.point.y).toBeCloseTo(ey, 5);

        for (const [qx, qy] of [
          [ex + 10, ey],
          [ex - 10, ey],
          [ex, ey + 10],
          [ex, ey - 10],
        ]) {
          const q = resolveSnap({ x: qx + 0.4, y: qy - 0.4 }, quadDoc, 3);
          expect(q.kind).toBe('quadrant');
          expect(q.point.x).toBeCloseTo(qx, 5);
          expect(q.point.y).toBeCloseTo(qy, 5);
        }
      }

      // Hole H4 straddling thresholdY=100 was deformed -> must NOT report a fake center!
      const h4Curve = reg.curves?.[4];
      expect(h4Curve?.kind).toBe('smooth');
      const badCen = resolveSnap({ x: 150 + sx, y: 100 }, cenDoc, 3);
      expect(badCen.kind).toBeNull();
    }
  });

  it('3) MIRROR across horizontal midline of a rectangular region keeps corner & hole links exact (no false loop-reversal)', () => {
    const doc = makeDoc();
    const plate: RegionEntity = {
      ...makeBaseProps(doc),
      id: 'sym_plate',
      type: 'region',
      loops: [
        [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }],
        makeCircleLoop(30, 20, 8),
      ],
      curves: [{ kind: 'circle', loopIndex: 1, center: { x: 30, y: 20 }, radius: 8 }],
    };
    doc.entities.push(plate);
    const dimCorner = makeLinearDim(doc, 'd_sym_c', { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: -15 }, 'horizontal');
    const dimHole = makeLinearDim(doc, 'd_sym_h', { x: 0, y: 0 }, { x: 30, y: 20 }, { x: 15, y: -30 }, 'vertical');
    const beforeDoc: CadDocument = { ...doc, entities: [...doc.entities, dimCorner, dimHole] };

    // Mirror region in-place across y = 40: (0,0)->(0,80), (100,0)->(100,80), hole (30,20)->(30,60)
    const rawMirrored: CadDocument = {
      ...beforeDoc,
      entities: beforeDoc.entities.map((e) =>
        e.id === 'sym_plate' ? mirrorEntity(e, { x: 0, y: 40 }, { x: 100, y: 40 }) : e,
      ),
    };
    const detached: string[] = [];
    const afterDoc = syncAssociativeDimensions(
      repairDimensionVertexRefs(beforeDoc, rawMirrored, (d) => detached.push(d.id)),
    );
    expect(detached).toEqual([]);
    expect(dimOf(afterDoc, 'd_sym_c').p1).toEqual({ x: 0, y: 80 });
    expect(dimOf(afterDoc, 'd_sym_c').p2).toEqual({ x: 100, y: 80 });
    expect(dimOf(afterDoc, 'd_sym_h').p1).toEqual({ x: 0, y: 80 });
    expect(dimOf(afterDoc, 'd_sym_h').p2.x).toBeCloseTo(30, 5);
    expect(dimOf(afterDoc, 'd_sym_h').p2.y).toBeCloseTo(60, 5);
  });

  it('4) Other paths: GRIP, SCALE, ROTATE, UNION, SUBTRACT, locked dim layer, undo/redo, .f2d & DXF roundtrip', () => {
    const doc = makeDoc();
    doc.layers = [
      ...doc.layers,
      { ...doc.layers[0], name: 'DIMS', color: '#38bdf8', locked: false, frozen: false, visible: true },
    ];
    const plate: RegionEntity = {
      ...makeBaseProps(doc),
      id: 'plate_ops',
      type: 'region',
      loops: [
        [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }],
        makeCircleLoop(30, 40, 10),
        makeCircleLoop(70, 40, 10),
      ],
      curves: [
        { kind: 'circle', loopIndex: 1, center: { x: 30, y: 40 }, radius: 10 },
        { kind: 'circle', loopIndex: 2, center: { x: 70, y: 40 }, radius: 10 },
      ],
    };
    doc.entities.push(plate);
    const dimW = makeLinearDim(doc, 'd_w', { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: -15 }, 'horizontal', 'DIMS');
    const dimH1 = makeLinearDim(doc, 'd_h1', { x: 0, y: 0 }, { x: 30, y: 40 }, { x: 15, y: -30 }, 'horizontal', 'DIMS');
    const dimH2 = makeLinearDim(doc, 'd_h2', { x: 0, y: 0 }, { x: 70, y: 40 }, { x: 35, y: -45 }, 'horizontal', 'DIMS');
    const baseDoc: CadDocument = { ...doc, entities: [...doc.entities, dimW, dimH1, dimH2] };

    // 4a: GRIP move on region centroid
    const grips = getEntityGrips(plate);
    expect(grips).toHaveLength(1);
    const gripRaw: CadDocument = {
      ...baseDoc,
      entities: baseDoc.entities.map((e) =>
        e.id === 'plate_ops'
          ? applyEntityGripMove(e, grips[0].gripId, { x: grips[0].point.x + 20, y: grips[0].point.y + 10 })
          : e,
      ),
    };
    const afterGrip = syncAssociativeDimensions(repairDimensionVertexRefs(baseDoc, gripRaw));
    expect(dimOf(afterGrip, 'd_w').p2).toEqual({ x: 120, y: 10 });
    expect(dimOf(afterGrip, 'd_h1').p2.x).toBeCloseTo(50, 5);
    expect(dimOf(afterGrip, 'd_h1').p2.y).toBeCloseTo(50, 5);

    // 4b: SCALE (2x)
    const scaleRaw: CadDocument = {
      ...baseDoc,
      entities: baseDoc.entities.map((e) =>
        e.id === 'plate_ops' ? scaleEntity(e, { x: 0, y: 0 }, 2) : e,
      ),
    };
    const afterScale = syncAssociativeDimensions(repairDimensionVertexRefs(baseDoc, scaleRaw));
    expect(dimOf(afterScale, 'd_w').p2).toEqual({ x: 200, y: 0 });
    expect(dimOf(afterScale, 'd_h2').p2.x).toBeCloseTo(140, 5);
    expect(dimOf(afterScale, 'd_h2').p2.y).toBeCloseTo(80, 5);

    // 4c: ROTATE (90 deg CCW about origin)
    const rotRaw: CadDocument = {
      ...baseDoc,
      entities: baseDoc.entities.map((e) =>
        e.id === 'plate_ops' ? rotateEntity(e, { x: 0, y: 0 }, Math.PI / 2) : e,
      ),
    };
    const afterRot = syncAssociativeDimensions(repairDimensionVertexRefs(baseDoc, rotRaw));
    expect(dimOf(afterRot, 'd_w').p2.x).toBeCloseTo(0, 5);
    expect(dimOf(afterRot, 'd_w').p2.y).toBeCloseTo(100, 5);
    expect(dimOf(afterRot, 'd_h1').p2.x).toBeCloseTo(-40, 5);
    expect(dimOf(afterRot, 'd_h1').p2.y).toBeCloseTo(30, 5);

    // 4d: Locked dimension layer during STRETCH that deforms hole 2
    const lockedDoc: CadDocument = {
      ...baseDoc,
      layers: baseDoc.layers.map((l) => (l.name === 'DIMS' ? { ...l, locked: true } : l)),
    };
    const lockedStretchRaw: CadDocument = {
      ...lockedDoc,
      entities: lockedDoc.entities.map((e) =>
        e.id === 'plate_ops'
          ? stretchEntity(e, { minX: 70, minY: -5, maxX: 110, maxY: 90 }, { x: 30, y: 0 })
          : e,
      ),
    };
    const lockedDetached: string[] = [];
    const afterLocked = syncAssociativeDimensions(
      repairDimensionVertexRefs(lockedDoc, lockedStretchRaw, (d) => lockedDetached.push(d.id)),
    );
    // Locked dims do NOT move visually while locked
    expect(dimOf(afterLocked, 'd_w').p2).toEqual({ x: 100, y: 0 });
    expect(dimOf(afterLocked, 'd_h2').p2).toEqual({ x: 70, y: 40 });
    // Surviving corner & hole1 refs stay intact; deformed hole2 ref detached once
    expect(dimOf(afterLocked, 'd_w').assocRef2).toEqual({ entityId: 'plate_ops', pointRole: 'vertex', loopIndex: 0, vertexIndex: 1 });
    expect(dimOf(afterLocked, 'd_h1').assocRef2).toEqual({ entityId: 'plate_ops', pointRole: 'center', vertexIndex: 0 });
    expect(dimOf(afterLocked, 'd_h2').assocRef2).toBeUndefined();
    expect(lockedDetached).toEqual(['d_h2']);

    // Unlocking and moving plate -> d_w & d_h1 follow cleanly; detached d_h2 stays put!
    const unlockedDoc: CadDocument = {
      ...afterLocked,
      layers: afterLocked.layers.map((l) => (l.name === 'DIMS' ? { ...l, locked: false } : l)),
      entities: afterLocked.entities.map((e) => (e.id === 'plate_ops' ? translateEntity(e, 5, 0) : e)),
    };
    const afterUnlockMove = syncAssociativeDimensions(repairDimensionVertexRefs(afterLocked, unlockedDoc));
    expect(dimOf(afterUnlockMove, 'd_w').p1).toEqual({ x: 5, y: 0 });
    expect(dimOf(afterUnlockMove, 'd_w').p2).toEqual({ x: 135, y: 0 });
    expect(dimOf(afterUnlockMove, 'd_h1').p2.x).toBeCloseTo(35, 5);
    expect(dimOf(afterUnlockMove, 'd_h2').p2).toEqual({ x: 70, y: 40 });

    // 4e: UNION & SUBTRACT after dimensioning keep dim values & places (never jump)
    const addBox: CadEntity = {
      ...makeBaseProps(baseDoc),
      id: 'extra_tab',
      type: 'polyline',
      closed: true,
      vertices: [{ x: 90, y: 0 }, { x: 140, y: 0 }, { x: 140, y: 40 }, { x: 90, y: 40 }],
    };
    const unionInput: CadDocument = { ...baseDoc, entities: [...baseDoc.entities, addBox] };
    const afterUnion = runBool('UNION', unionInput, ['plate_ops', 'extra_tab']);
    expect(dimOf(afterUnion, 'd_w').p1).toEqual({ x: 0, y: 0 });
    expect(dimOf(afterUnion, 'd_w').p2).toEqual({ x: 100, y: 0 });
    expect(dimOf(afterUnion, 'd_h1').p2.x).toBeCloseTo(30, 5);

    const cutCircle: CadEntity = {
      ...makeBaseProps(baseDoc),
      id: 'cut_c',
      type: 'circle',
      center: { x: 50, y: 65 },
      radius: 6,
    };
    const subInput: CadDocument = { ...baseDoc, entities: [...baseDoc.entities, cutCircle] };
    const afterSub = runBool('SUBTRACT', subInput, ['plate_ops', 'cut_c']);
    expect(dimOf(afterSub, 'd_w').p2).toEqual({ x: 100, y: 0 });
    expect(dimOf(afterSub, 'd_h1').p2.x).toBeCloseTo(30, 5);

    // 4f: .f2d & DXF roundtrip preserve geometry, curves, and dimension values
    const f2dBack = deserializeProject(serializeProject(afterScale));
    expect(dimOf(f2dBack, 'd_w').p2).toEqual({ x: 200, y: 0 });
    expect(dimOf(f2dBack, 'd_w').assocRef2).toEqual({ entityId: 'plate_ops', pointRole: 'vertex', loopIndex: 0, vertexIndex: 1 });
    const f2dReg = f2dBack.entities.find((e): e is RegionEntity => e.id === 'plate_ops')!;
    expect(f2dReg.curves).toHaveLength(2);

    const dxfBack = parseDxf(writeDxf(afterScale));
    const dxfDims = dxfBack.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
    expect(dxfDims.length).toBe(3);
    const dxfWidth = dxfDims.find((d) => Math.abs(Math.abs(d.p2.x - d.p1.x) - 200) < 1e-2);
    expect(dxfWidth).toBeDefined();
    const dxfReg = dxfBack.entities.find((e): e is RegionEntity => e.type === 'region')!;
    expect(dxfReg.curves).toHaveLength(2);
    // 4g: Outer arc deformed by partial STRETCH keeps arc endpoint dims linked while detaching only the arc-center dim once
    const arcDoc = makeDoc();
    const arcPts = sampleArc(
      { center: { x: 100, y: 40 }, radius: 40, startAngle: -Math.PI / 2, endAngle: Math.PI / 2, clockwise: false },
      undefined,
      16,
    );
    // Outer loop: (0,0) -> (100,0) [v1 = arc start] -> ...16 arc edges... -> (100,80) [v17 = arc end] -> (0,80) [v18]
    const arcOuter: Point2D[] = [{ x: 0, y: 0 }, ...arcPts, { x: 0, y: 80 }];
    const arcPlate: RegionEntity = {
      ...makeBaseProps(arcDoc),
      id: 'arc_plate',
      type: 'region',
      loops: [arcOuter],
      curves: [
        {
          kind: 'arc',
          loopIndex: 0,
          startVertex: 1,
          edgeCount: arcPts.length - 1,
          center: { x: 100, y: 40 },
          radius: 40,
          startAngle: -Math.PI / 2,
          endAngle: Math.PI / 2,
          clockwise: false,
        },
      ],
    };
    arcDoc.entities.push(arcPlate);
    const dimArcStart = makeLinearDim(arcDoc, 'd_arc_start', { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: -15 }, 'horizontal');
    const dimArcEnd = makeLinearDim(arcDoc, 'd_arc_end', { x: 0, y: 80 }, { x: 100, y: 80 }, { x: 50, y: 95 }, 'horizontal');
    const dimArcCen = makeLinearDim(arcDoc, 'd_arc_cen', { x: 0, y: 0 }, { x: 100, y: 40 }, { x: 50, y: -30 }, 'horizontal');
    const arcBefore: CadDocument = { ...arcDoc, entities: [...arcDoc.entities, dimArcStart, dimArcEnd, dimArcCen] };
    // Stretch upper half (y >= 40) by (+20, 0): v17 moves to (120, 80), arc becomes smooth, v1 stays (100, 0)
    const arcRawAfter: CadDocument = {
      ...arcBefore,
      entities: arcBefore.entities.map((e) =>
        e.id === 'arc_plate' ? stretchEntity(e, { minX: 90, minY: 40, maxX: 150, maxY: 90 }, { x: 20, y: 0 }) : e,
      ),
    };
    const arcDetached: string[] = [];
    const arcAfter = syncAssociativeDimensions(
      repairDimensionVertexRefs(arcBefore, arcRawAfter, (d) => arcDetached.push(d.id)),
    );
    expect(arcDetached).toEqual(['d_arc_cen']);
    expect(dimOf(arcAfter, 'd_arc_start').p2).toEqual({ x: 100, y: 0 });
    expect(dimOf(arcAfter, 'd_arc_end').p2).toEqual({ x: 120, y: 80 });
    expect(dimOf(arcAfter, 'd_arc_cen').assocRef2).toBeUndefined();
    expect(dimOf(arcAfter, 'd_arc_cen').p2).toEqual({ x: 100, y: 40 });

    // 4h: SCALE shrinking one tiny hole below EPS detaches only the tiny hole dim while structurally remapping the surviving hole's curveIndex
    const tinyDoc = makeDoc();
    const tinyPlate: RegionEntity = {
      ...makeBaseProps(tinyDoc),
      id: 'tiny_plate',
      type: 'region',
      loops: [
        [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }],
        makeCircleLoop(100, 100, 1e-4, 16),
        makeCircleLoop(500, 500, 100, 24),
      ],
      curves: [
        { kind: 'circle', loopIndex: 1, center: { x: 100, y: 100 }, radius: 1e-4 },
        { kind: 'circle', loopIndex: 2, center: { x: 500, y: 500 }, radius: 100 },
      ],
    };
    tinyDoc.entities.push(tinyPlate);
    const dimTiny = makeLinearDim(tinyDoc, 'd_tiny', { x: 0, y: 0 }, { x: 100, y: 100 }, { x: 50, y: -15 }, 'horizontal');
    const dimBig = makeLinearDim(tinyDoc, 'd_big', { x: 0, y: 0 }, { x: 500, y: 500 }, { x: 250, y: -30 }, 'horizontal');
    const tinyBefore: CadDocument = { ...tinyDoc, entities: [...tinyDoc.entities, dimTiny, dimBig] };
    // Scale by 1e-5: hole 1 radius becomes 1e-9 (<= EPS, dropped), hole 2 radius becomes 1e-3 (> EPS, shifts from curveIndex 1 -> 0)
    const tinyScaledRaw: CadDocument = {
      ...tinyBefore,
      entities: tinyBefore.entities.map((e) => (e.id === 'tiny_plate' ? scaleEntity(e, { x: 0, y: 0 }, 1e-5) : e)),
    };
    const tinyDetached: string[] = [];
    const tinyAfter = syncAssociativeDimensions(
      repairDimensionVertexRefs(tinyBefore, tinyScaledRaw, (d) => tinyDetached.push(d.id)),
    );
    expect(tinyDetached).toEqual(['d_tiny']);
    expect(dimOf(tinyAfter, 'd_tiny').assocRef2).toBeUndefined();
    expect(dimOf(tinyAfter, 'd_tiny').p2).toEqual({ x: 100, y: 100 });
    expect(dimOf(tinyAfter, 'd_big').assocRef2).toEqual({ entityId: 'tiny_plate', pointRole: 'center', vertexIndex: 0 });
    expect(dimOf(tinyAfter, 'd_big').p2.x).toBeCloseTo(500 * 1e-5, 8);
    expect(dimOf(tinyAfter, 'd_big').p2.y).toBeCloseTo(500 * 1e-5, 8);
  });

  it('5) Scaling: associative repair + sync on perforated region with many holes/dims scales linearly (no O(H^2) blowup)', () => {
    const buildPerforated = (holes: number) => {
      const doc = makeDoc();
      const base = makeBaseProps(doc);
      const loops: Point2D[][] = [
        [{ x: 0, y: 0 }, { x: holes * 40 + 40, y: 0 }, { x: holes * 40 + 40, y: 120 }, { x: 0, y: 120 }],
      ];
      const curves: RegionCurveSpan[] = [];
      for (let i = 0; i < holes; i++) {
        const cx = 20 + i * 40;
        const cy = 60;
        loops.push(makeCircleLoop(cx, cy, 8, 24));
        curves.push({ kind: 'circle', loopIndex: i + 1, center: { x: cx, y: cy }, radius: 8 });
      }
      const plate: RegionEntity = { ...base, id: 'perf_plate', type: 'region', loops, curves };
      doc.entities.push(plate);
      for (let i = 0; i < holes; i++) {
        const cx = 20 + i * 40;
        doc.entities.push({
          ...base,
          id: `dim_${i}`,
          type: 'dimension',
          dimType: 'linear',
          linearDir: 'horizontal',
          p1: { x: 0, y: 0 },
          p2: { x: cx, y: 60 },
          textPos: { x: cx * 0.5, y: -15 },
          assocRef1: { entityId: 'perf_plate', pointRole: 'vertex', loopIndex: 0, vertexIndex: 0 },
          assocRef2: { entityId: 'perf_plate', pointRole: 'center', vertexIndex: i },
        });
      }
      // Stretch right half (deforming the middle hole and shifting all holes to its right)
      const midX = 20 + Math.floor(holes / 2) * 40;
      const box = { minX: midX, minY: -5, maxX: holes * 40 + 60, maxY: 130 };
      const nextDoc: CadDocument = {
        ...doc,
        entities: doc.entities.map((e) => (e.id === 'perf_plate' ? stretchEntity(e, box, { x: 15, y: 0 }) : e)),
      };
      return { prevDoc: doc, nextDoc, holes };
    };

    expectGrowth({
      label: 'region stretch repair + sync (60 -> 480 holes & dims)',
      sizes: [60, 480],
      maxRatio: 16,
      prepare: (n) => buildPerforated(n),
      measure: ({ prevDoc, nextDoc }) => {
        const synced = syncAssociativeDimensions(repairDimensionVertexRefs(prevDoc, nextDoc));
        return synced.entities.length;
      },
      check: (len, n) => {
        expect(len).toBe(n + 1);
      },
    });
  });

  it('6) Scaling: editing 1 curved region in a large drawing (2,000 -> 12,000 entities) stays O(N) without touching unchanged regions', () => {
    const buildLarge = (total: number) => {
      const doc = makeDoc();
      const base = makeBaseProps(doc);
      const hole = makeCircleLoop(0, 0, 10, 24);
      const regCount = Math.floor(total / 20);
      for (let r = 0; r < regCount; r++) {
        const ox = (r % 50) * 200;
        const oy = Math.floor(r / 50) * 200;
        doc.entities.push({
          ...base,
          id: `rg_${r}`,
          type: 'region',
          loops: [
            [{ x: ox, y: oy }, { x: ox + 100, y: oy }, { x: ox + 100, y: oy + 80 }, { x: ox, y: oy + 80 }],
            hole.map((p) => ({ x: p.x + ox + 50, y: p.y + oy + 40 })),
          ],
          curves: [{ kind: 'circle', loopIndex: 1, center: { x: ox + 50, y: oy + 40 }, radius: 10 }],
        });
      }
      for (let i = regCount; i < total - 2; i++) {
        const x = (i % 200) * 50;
        const y = Math.floor(i / 200) * 50;
        doc.entities.push({ ...base, id: `l_${i}`, type: 'line', p1: { x, y }, p2: { x: x + 30, y } });
      }
      doc.entities.push({
        ...base,
        id: 'dim_first_corner',
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 0, y: 0 },
        p2: { x: 100, y: 0 },
        textPos: { x: 50, y: -15 },
        assocRef1: { entityId: 'rg_0', pointRole: 'vertex', loopIndex: 0, vertexIndex: 0 },
        assocRef2: { entityId: 'rg_0', pointRole: 'vertex', loopIndex: 0, vertexIndex: 1 },
      });
      doc.entities.push({
        ...base,
        id: 'dim_first_hole',
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 0, y: 0 },
        p2: { x: 50, y: 40 },
        textPos: { x: 25, y: -30 },
        assocRef1: { entityId: 'rg_0', pointRole: 'vertex', loopIndex: 0, vertexIndex: 0 },
        assocRef2: { entityId: 'rg_0', pointRole: 'center', vertexIndex: 0 },
      });
      getDocumentSceneIndex(doc);
      const nextEntities = doc.entities.slice();
      nextEntities[0] = stretchEntity(nextEntities[0], { minX: 50, minY: -5, maxX: 110, maxY: 90 }, { x: 20, y: 0 });
      const nextDoc: CadDocument = { ...doc, entities: nextEntities };
      return { prevDoc: doc, nextDoc };
    };

    expectGrowth({
      label: 'large drawing 1-region stretch repair + sync (2k -> 12k entities)',
      sizes: [2_000, 12_000],
      maxRatio: 14,
      prepare: (n) => buildLarge(n),
      measure: ({ prevDoc, nextDoc }) => {
        const synced = syncAssociativeDimensions(repairDimensionVertexRefs(prevDoc, nextDoc));
        return synced.entities.length;
      },
    });
  });
});
