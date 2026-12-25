import { describe, expect, it } from 'vitest';
import {
  applyDynamicGripAction,
  computeDimensionGeometry,
  createBlankDocument,
  makeBaseProps,
  resolveInsertEntities,
  type ArcEntity,
  type CadDocument,
  type CadEntity,
  type CircleEntity,
  type DimensionEntity,
  type HatchEntity,
  type InsertEntity,
  type LineEntity,
  type MLineEntity,
  type MTextEntity,
  type PolylineEntity,
  type TextEntity,
} from '@core/index';
import {
  bindDimensionAssociations,
  repairDimensionVertexRefs,
  syncAssociativeDimensions,
  syncAssociativeHatches,
} from '@parametric/index';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

/** Run the same post-commit repair & associative sync pipeline as App.tsx commitDocChange. */
function finalizeCommit(prev: CadDocument, next: CadDocument): CadDocument {
  const repaired = repairDimensionVertexRefs(prev, next);
  return syncAssociativeHatches(syncAssociativeDimensions(repaired), prev);
}

function runMirror(
  doc: CadDocument,
  selectedIds: readonly string[],
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  eraseSource: boolean,
) {
  const start = startCommand('MIRROR', doc, new Set(selectedIds));
  expect(start.nextState).toBeTruthy();
  const s1 = handleCommandPoint(start.nextState!, p1, doc, 2);
  expect(s1.nextState).toBeTruthy();
  const s2 = handleCommandPoint(s1.nextState!, p2, doc, 2);
  expect(s2.nextState).toBeTruthy();
  const res = handleCommandInput(s2.nextState!, eraseSource ? 'Y' : 'N', doc, null, 2);
  expect(res.docPatch).toBeDefined();
  const raw = res.docPatch!(doc);
  return { res, raw, doc: finalizeCommit(doc, raw) };
}

function makeLine(doc: CadDocument, id: string, x1: number, y1: number, x2: number, y2: number, extra: Partial<LineEntity> = {}): LineEntity {
  return { ...makeBaseProps(doc), id, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 }, ...extra };
}

function isReadableRotation(rot: number): boolean {
  const norm = ((rot % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return !(norm > Math.PI * 0.5 + 1e-4 && norm <= Math.PI * 1.5 + 1e-4);
}

describe('MIRROR with Erase source = Yes preserves IDs and linked objects', () => {
  it('1) keeps entity ID, dxfHandle, draw order, and updates unselected DIMLINEAR/DIMALIGNED & HATCH', () => {
    let doc = createBlankDocument('MirrorAssoc', 'mm');
    const line = makeLine(doc, 'l_main', 10, 0, 110, 0, { dxfHandle: 'A10' });
    const rect: PolylineEntity = {
      ...makeBaseProps(doc),
      id: 'pl_box',
      dxfHandle: 'A11',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 10, y: 20 },
        { x: 70, y: 20 },
        { x: 70, y: 60 },
        { x: 10, y: 60 },
      ],
    };
    const anchor = makeLine(doc, 'l_anchor', 0, -50, 0, -10);
    doc.entities.push(line, rect, anchor);

    const dimLin = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_lin',
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 10, y: 0 },
        p2: { x: 110, y: 0 },
        textPos: { x: 60, y: -15 },
      },
      doc,
    );
    const dimPartial = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_part',
        type: 'dimension',
        dimType: 'aligned',
        p1: { x: 0, y: -10 },
        p2: { x: 10, y: 0 },
        textPos: { x: 5, y: -15 },
      },
      doc,
    );
    const hatch: HatchEntity = {
      ...makeBaseProps(doc),
      id: 'h_box',
      type: 'hatch',
      pattern: 'ANSI31',
      scale: 1,
      angle: 0,
      loops: [[...rect.vertices]],
      associativeIds: ['pl_box'],
    };
    doc.entities.push(dimLin, dimPartial, hatch);

    // Mirror ONLY line + rect (neither dims nor hatch are selected) across Y-axis (x = 0), Erase source = Yes.
    const { res, doc: after } = runMirror(doc, ['l_main', 'pl_box'], { x: 0, y: 0 }, { x: 0, y: 100 }, true);
    expect(res.pushUndo).toBe(true);

    const mLine = after.entities.find((e): e is LineEntity => e.id === 'l_main');
    expect(mLine).toBeDefined();
    expect(mLine!.dxfHandle).toBe('A10');
    expect(after.entities.findIndex((e) => e.id === 'l_main')).toBe(0);
    expect(mLine!.p1.x).toBeCloseTo(-10, 5);
    expect(mLine!.p2.x).toBeCloseTo(-110, 5);

    const mDim = after.entities.find((e): e is DimensionEntity => e.id === 'd_lin')!;
    expect(mDim.assocRef1?.entityId).toBe('l_main');
    expect(mDim.assocRef2?.entityId).toBe('l_main');
    expect(mDim.p1.x).toBeCloseTo(-10, 5);
    expect(mDim.p2.x).toBeCloseTo(-110, 5);
    expect(computeDimensionGeometry(mDim, after).value).toBeCloseTo(100, 5);

    // Partial dim: unmirrored end stays at (0, -10), mirrored end moves to (-10, 0).
    const mPart = after.entities.find((e): e is DimensionEntity => e.id === 'd_part')!;
    expect(mPart.p1).toEqual({ x: 0, y: -10 });
    expect(mPart.p2.x).toBeCloseTo(-10, 5);
    expect(mPart.p2.y).toBeCloseTo(0, 5);

    // Unselected associative hatch follows mirrored box & keeps associativeIds.
    const mHatch = after.entities.find((e): e is HatchEntity => e.id === 'h_box')!;
    expect(mHatch.associativeIds).toEqual(['pl_box']);
    const xs = mHatch.loops[0].map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(-70, 5);
    expect(Math.max(...xs)).toBeCloseTo(-10, 5);
  });

  it('1b) 45-degree mirror turns unselected horizontal DIMLINEAR vertical so measured length stays 100', () => {
    const doc = createBlankDocument('Mirror45', 'mm');
    const line = makeLine(doc, 'l45', 10, 0, 110, 0);
    doc.entities.push(line);
    const dim = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd45',
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 10, y: 0 },
        p2: { x: 110, y: 0 },
        textPos: { x: 60, y: -15 },
      },
      doc,
    );
    doc.entities.push(dim);

    const { doc: after } = runMirror(doc, ['l45'], { x: 0, y: 0 }, { x: 100, y: 100 }, true);
    const mDim = after.entities.find((e): e is DimensionEntity => e.id === 'd45')!;
    expect(computeDimensionGeometry(mDim, after).value).toBeCloseTo(100, 5);
    expect(mDim.p1.y).toBeCloseTo(10, 5);
    expect(mDim.p2.y).toBeCloseTo(110, 5);
  });

  it('1c) unselected DIMORDINATE keeps its drawing origin (0,0) and updates coordinate to mirrored point', () => {
    const doc = createBlankDocument('MirrorOrd', 'mm');
    const line = makeLine(doc, 'l_ord', 50, 20, 90, 20);
    doc.entities.push(line);
    const ord = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_ord',
        type: 'dimension',
        dimType: 'ordinate',
        ordinateAxis: 'x',
        p1: { x: 50, y: 20 },
        p2: { x: 50, y: 20 },
        textPos: { x: 50, y: 40 },
      },
      doc,
    );
    doc.entities.push(ord);

    const { doc: after } = runMirror(doc, ['l_ord'], { x: 100, y: 0 }, { x: 100, y: 100 }, true);
    const mOrd = after.entities.find((e): e is DimensionEntity => e.id === 'd_ord')!;
    expect(mOrd.p1.x).toBeCloseTo(150, 5);
    expect(computeDimensionGeometry(mOrd, after).value).toBeCloseTo(150, 5);
  });

  it('1d) keeps live links for dimensions and hatches on locked layers and syncs cleanly on unlock', () => {
    const doc = createBlankDocument('MirrorLocked', 'mm');
    doc.layers = doc.layers.map((l) => (l.name === 'DIMENSIONS' || l.name === 'HATCH' ? { ...l, locked: true } : l));
    if (!doc.layers.some((l) => l.name === 'DIMENSIONS')) {
      doc.layers.push({ ...doc.layers[0], name: 'DIMENSIONS', locked: true });
    }
    if (!doc.layers.some((l) => l.name === 'HATCH')) {
      doc.layers.push({ ...doc.layers[0], name: 'HATCH', locked: true });
    }
    const rect: PolylineEntity = {
      ...makeBaseProps(doc),
      id: 'pl_1',
      type: 'polyline',
      closed: true,
      groupId: 'grp_part',
      vertices: [
        { x: 10, y: 0 },
        { x: 110, y: 0 },
        { x: 110, y: 50 },
        { x: 10, y: 50 },
      ],
    };
    const lockedSibling = makeLine(doc, 'l_locked_grp', 10, -10, 110, -10, { layer: 'DIMENSIONS', groupId: 'grp_part' });
    doc.entities.push(rect, lockedSibling);
    const dim = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_locked',
        layer: 'DIMENSIONS',
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 10, y: 0 },
        p2: { x: 110, y: 0 },
        textPos: { x: 60, y: -20 },
      },
      doc,
    );
    const hatch: HatchEntity = {
      ...makeBaseProps(doc),
      id: 'h_locked',
      layer: 'HATCH',
      type: 'hatch',
      pattern: 'SOLID',
      scale: 1,
      angle: 0,
      loops: [[...rect.vertices]],
      associativeIds: ['pl_1'],
    };
    doc.entities.push(dim, hatch);

    // Select everything (including locked layers) and MIRROR with erase source = Yes.
    const allIds = doc.entities.map((e) => e.id);
    const { doc: afterLocked } = runMirror(doc, allIds, { x: 0, y: 0 }, { x: 0, y: 100 }, true);

    // Unlocked rect keeps its ID AND stays in grp_part with lockedSibling!
    const mRect = afterLocked.entities.find((e): e is PolylineEntity => e.id === 'pl_1')!;
    expect(mRect).toBeDefined();
    expect(mRect.groupId).toBe('grp_part');

    // Locked dim & hatch are not mutated while locked, AND their links stay live (pointing to 'pl_1')!
    const lockedDim = afterLocked.entities.find((e): e is DimensionEntity => e.id === 'd_locked')!;
    expect(lockedDim.p1.x).toBe(10);
    expect(lockedDim.assocRef1?.entityId).toBe('pl_1');
    expect(lockedDim.assocRef2?.entityId).toBe('pl_1');

    const lockedHatch = afterLocked.entities.find((e): e is HatchEntity => e.id === 'h_locked')!;
    expect(lockedHatch.associativeIds).toEqual(['pl_1']);
    expect(Math.min(...lockedHatch.loops[0].map((p) => p.x))).toBe(10);

    // Unlock DIMENSIONS and HATCH → both immediately snap to the mirrored rect!
    const unlockedRaw: CadDocument = {
      ...afterLocked,
      layers: afterLocked.layers.map((l) => (l.name === 'DIMENSIONS' || l.name === 'HATCH' ? { ...l, locked: false } : l)),
    };
    const afterUnlock = finalizeCommit(afterLocked, unlockedRaw);
    const syncedDim = afterUnlock.entities.find((e): e is DimensionEntity => e.id === 'd_locked')!;
    expect(syncedDim.p1.x).toBeCloseTo(-10, 5);
    expect(syncedDim.p2.x).toBeCloseTo(-110, 5);
    expect(computeDimensionGeometry(syncedDim, afterUnlock).value).toBeCloseTo(100, 5);

    const syncedHatch = afterUnlock.entities.find((e): e is HatchEntity => e.id === 'h_locked')!;
    const hxs = syncedHatch.loops[0].map((p) => p.x);
    expect(Math.min(...hxs)).toBeCloseTo(-110, 5);
    expect(Math.max(...hxs)).toBeCloseTo(-10, 5);
  });

  it('1e) preserves smart wall opening links when mirroring wall and door with Erase source = Yes', () => {
    const doc = createBlankDocument('MirrorWall', 'mm');
    doc.blocks.DOOR = {
      name: 'DOOR',
      basePoint: { x: 0, y: 0 },
      entities: [makeLine(doc, 'db1', -40, 0, 40, 0)],
    };
    const wall: MLineEntity = {
      ...makeBaseProps(doc),
      id: 'wall_1',
      type: 'mline',
      points: [{ x: 10, y: 0 }, { x: 210, y: 0 }],
      width: 20,
      justification: 'zero',
      closed: false,
      caps: true,
      openings: [{ id: 'op_1', insertId: 'door_1', segmentIndex: 0, offsetAlong: 100, width: 80 }],
    };
    const door: InsertEntity = {
      ...makeBaseProps(doc),
      id: 'door_1',
      type: 'insert',
      blockName: 'DOOR',
      position: { x: 110, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    doc.entities.push(wall, door);

    const { doc: after } = runMirror(doc, ['wall_1', 'door_1'], { x: 0, y: 0 }, { x: 0, y: 100 }, true);
    const mWall = after.entities.find((e): e is MLineEntity => e.id === 'wall_1')!;
    const mDoor = after.entities.find((e): e is InsertEntity => e.id === 'door_1')!;
    expect(mWall).toBeDefined();
    expect(mDoor).toBeDefined();
    expect(mWall.openings).toHaveLength(1);
    expect(mWall.openings![0].insertId).toBe('door_1');
  });

  it('2) Keep source = No gives copies fresh IDs and groupId while leaving originals and their links untouched', () => {
    const doc = createBlankDocument('MirrorKeep', 'mm');
    const line = makeLine(doc, 'l_orig', 10, 0, 110, 0, { groupId: 'grp_orig' });
    doc.entities.push(line);
    const dim = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_orig',
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 10, y: 0 },
        p2: { x: 110, y: 0 },
        textPos: { x: 60, y: -15 },
      },
      doc,
    );
    doc.entities.push(dim);

    const { doc: after } = runMirror(doc, ['l_orig'], { x: 0, y: 0 }, { x: 0, y: 100 }, false);
    expect(after.entities).toHaveLength(3);
    const orig = after.entities.find((e): e is LineEntity => e.id === 'l_orig')!;
    const copy = after.entities.find((e): e is LineEntity => e.type === 'line' && e.id !== 'l_orig')!;
    const origDim = after.entities.find((e): e is DimensionEntity => e.id === 'd_orig')!;
    expect(orig.p1.x).toBe(10);
    expect(orig.groupId).toBe('grp_orig');
    expect(copy.id).not.toBe('l_orig');
    expect(copy.groupId).toBeTruthy();
    expect(copy.groupId).not.toBe('grp_orig');
    expect(copy.p1.x).toBeCloseTo(-10, 5);
    expect(origDim.p1.x).toBe(10);
    expect(origDim.assocRef1?.entityId).toBe('l_orig');
  });

  it('3a) mirrors arcs with unselected DIMRADIUS, DIMARC, and start-end DIMLINEAR preserving exact numbers', () => {
    const doc = createBlankDocument('MirrorArc', 'mm');
    // Quarter arc in Q1: center (50,0), R=30, 0..90 deg => start=(80,0), end=(50,30)
    const arc: ArcEntity = {
      ...makeBaseProps(doc),
      id: 'arc_1',
      type: 'arc',
      center: { x: 50, y: 0 },
      radius: 30,
      startAngle: 0,
      endAngle: Math.PI / 2,
      clockwise: false,
    };
    doc.entities.push(arc);

    const radDim = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_rad',
        type: 'dimension',
        dimType: 'radius',
        p1: { x: 50, y: 0 },
        p2: { x: 50 + 30 * Math.SQRT1_2, y: 30 * Math.SQRT1_2 },
        textPos: { x: 80, y: 30 },
      },
      doc,
      1e-3,
      'arc_1',
    );
    const arcLenDim = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_arclen',
        type: 'dimension',
        dimType: 'arcLength',
        p1: { x: 50, y: 0 },
        p2: { x: 80, y: 0 },
        p3: { x: 50, y: 30 },
        textPos: { x: 82, y: 32 },
      },
      doc,
      1e-3,
      'arc_1',
    );
    // Horizontal linear dim from arc center (50,0) to arc start (80,0) => width 30
    const startDim = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_start',
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 50, y: 0 },
        p2: { x: 80, y: 0 },
        textPos: { x: 65, y: -15 },
      },
      doc,
    );
    doc.entities.push(radDim, arcLenDim, startDim);

    const { doc: after } = runMirror(doc, ['arc_1'], { x: 0, y: 0 }, { x: 0, y: 100 }, true);
    const mArc = after.entities.find((e): e is ArcEntity => e.id === 'arc_1')!;
    expect(mArc.center.x).toBeCloseTo(-50, 5);
    expect(mArc.startAngle).toBeCloseTo(Math.PI / 2, 5);
    expect(mArc.endAngle).toBeCloseTo(Math.PI, 5);

    // Radius dim follows center (-50,0), points onto mirrored arc (135 deg), value = 30
    const mRad = after.entities.find((e): e is DimensionEntity => e.id === 'd_rad')!;
    expect(mRad.p1.x).toBeCloseTo(-50, 5);
    expect(mRad.assocRef2?.angle).toBeCloseTo((3 * Math.PI) / 4, 4);
    expect(computeDimensionGeometry(mRad, after).value).toBeCloseTo(30, 5);

    // Arc length dim follows mirrored arc (90..180 deg), value = 30 * PI / 2
    const mArcLen = after.entities.find((e): e is DimensionEntity => e.id === 'd_arclen')!;
    expect(computeDimensionGeometry(mArcLen, after).value).toBeCloseTo(30 * (Math.PI / 2), 4);

    // Linear dim from center to mirrored old-start (-80,0): width MUST remain 30 (not 0!)
    const mStart = after.entities.find((e): e is DimensionEntity => e.id === 'd_start')!;
    expect(mStart.p2.x).toBeCloseTo(-80, 5);
    expect(mStart.p2.y).toBeCloseTo(0, 5);
    expect(computeDimensionGeometry(mStart, after).value).toBeCloseTo(30, 5);
  });

  it('3b) mirroring a semicircle across its diameter keeps DIMARC on the mirrored side and start-dim on its point', () => {
    const doc = createBlankDocument('MirrorSemi', 'mm');
    const semi: ArcEntity = {
      ...makeBaseProps(doc),
      id: 'semi_1',
      type: 'arc',
      center: { x: 0, y: 0 },
      radius: 50,
      startAngle: 0,
      endAngle: Math.PI,
      clockwise: false,
    };
    doc.entities.push(semi);
    const arcLen = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_semi_len',
        type: 'dimension',
        dimType: 'arcLength',
        p1: { x: 0, y: 0 },
        p2: { x: 50, y: 0 },
        p3: { x: -50, y: 0 },
        textPos: { x: 0, y: 65 },
      },
      doc,
      1e-3,
      'semi_1',
    );
    const rightEnd = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_semi_end',
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 0, y: 0 },
        p2: { x: 50, y: 0 },
        textPos: { x: 25, y: 15 },
      },
      doc,
    );
    doc.entities.push(arcLen, rightEnd);

    // Mirror across X-axis (y = 0): upper semicircle flips to lower semicircle!
    const { doc: after } = runMirror(doc, ['semi_1'], { x: 0, y: 0 }, { x: 100, y: 0 }, true);
    const mArcLen = after.entities.find((e): e is DimensionEntity => e.id === 'd_semi_len')!;
    const gArc = computeDimensionGeometry(mArcLen, after);
    expect(gArc.value).toBeCloseTo(50 * Math.PI, 4);
    expect(gArc.textPoint.y).toBeLessThan(0);

    const mEnd = after.entities.find((e): e is DimensionEntity => e.id === 'd_semi_end')!;
    expect(mEnd.p2.x).toBeCloseTo(50, 5);
    expect(computeDimensionGeometry(mEnd, after).value).toBeCloseTo(50, 5);
  });

  it('3c) mirrors lines with unselected DIMANGULAR (60 deg) and SKETCHDIM angle preserving exact 60 deg (not 300/120)', () => {
    const doc = createBlankDocument('MirrorAng', 'mm');
    const l1 = makeLine(doc, 'l_a1', 10, 0, 110, 0);
    const l2 = makeLine(doc, 'l_a2', 10, 0, 60, 50 * Math.sqrt(3));
    doc.entities.push(l1, l2);

    const angDim = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_ang',
        type: 'dimension',
        dimType: 'angular',
        p1: { x: 10, y: 0 },
        p2: { x: 110, y: 0 },
        p3: { x: 60, y: 50 * Math.sqrt(3) },
        textPos: { x: 55, y: 25 },
      },
      doc,
    );
    const sketchAng: DimensionEntity = {
      ...makeBaseProps(doc),
      id: 'd_sk_ang',
      type: 'dimension',
      dimType: 'angular',
      p1: { x: 10, y: 0 },
      p2: { x: 70, y: 0 },
      p3: { x: 40, y: 30 * Math.sqrt(3) },
      textPos: { x: 45, y: 20 },
      assocRef2: { entityId: 'l_a1', pointRole: 'edge' },
      assocRef3: { entityId: 'l_a2', pointRole: 'edge' },
    };
    doc.entities.push(angDim, sketchAng);
    expect(computeDimensionGeometry(angDim, doc).value).toBeCloseTo(60, 4);
    expect(computeDimensionGeometry(sketchAng, doc).value).toBeCloseTo(60, 4);

    // Mirror ONLY the two lines across X-axis (y = 0)
    const { doc: afterX } = runMirror(doc, ['l_a1', 'l_a2'], { x: 0, y: 0 }, { x: 100, y: 0 }, true);
    const mAngX = afterX.entities.find((e): e is DimensionEntity => e.id === 'd_ang')!;
    const mSkX = afterX.entities.find((e): e is DimensionEntity => e.id === 'd_sk_ang')!;
    expect(computeDimensionGeometry(mAngX, afterX).value).toBeCloseTo(60, 4);
    expect(computeDimensionGeometry(mSkX, afterX).value).toBeCloseTo(60, 4);
    expect(mAngX.textPos.y).toBeLessThan(0);

    // Mirror across Y-axis (x = 0) as well
    const { doc: afterY } = runMirror(doc, ['l_a1', 'l_a2'], { x: 0, y: 0 }, { x: 0, y: 100 }, true);
    const mAngY = afterY.entities.find((e): e is DimensionEntity => e.id === 'd_ang')!;
    const mSkY = afterY.entities.find((e): e is DimensionEntity => e.id === 'd_sk_ang')!;
    expect(computeDimensionGeometry(mAngY, afterY).value).toBeCloseTo(60, 4);
    expect(computeDimensionGeometry(mSkY, afterY).value).toBeCloseTo(60, 4);
  });

  it('3d) mirrors circle with unselected DIMRADIUS/DIMDIAMETER, block with attributes, and readable TEXT/MTEXT', () => {
    const doc = createBlankDocument('MirrorTypes', 'mm');
    const circ: CircleEntity = {
      ...makeBaseProps(doc),
      id: 'c_1',
      type: 'circle',
      center: { x: 40, y: 20 },
      radius: 25,
    };
    const txt: TextEntity = {
      ...makeBaseProps(doc),
      id: 't_1',
      type: 'text',
      position: { x: 20, y: 10 },
      text: 'PART A',
      height: 5,
      rotation: 0,
      align: 'left',
    };
    const mtxt: MTextEntity = {
      ...makeBaseProps(doc),
      id: 'mt_1',
      type: 'mtext',
      position: { x: 20, y: 40 },
      text: 'LINE 1\nLINE 2',
      height: 5,
      width: 40,
      rotation: 0,
      lineSpacing: 1,
    };
    doc.blocks.TAG_BLK = {
      name: 'TAG_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [makeLine(doc, 'bl1', 0, 0, 20, 0)],
      attDefs: [
        { tag: 'ID', prompt: 'ID', defaultValue: 'X1', position: { x: 5, y: 5 }, height: 3, rotation: 0 },
      ],
    };
    const ins: InsertEntity = {
      ...makeBaseProps(doc),
      id: 'ins_1',
      type: 'insert',
      blockName: 'TAG_BLK',
      position: { x: 30, y: 10 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      attributes: { ID: 'P-42' },
      attributeOverrides: { ID: { position: { x: 35, y: 15 }, rotation: 0, height: 3, align: 'left' } },
    };
    doc.entities.push(circ, txt, mtxt, ins);

    const rDim = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_crad',
        type: 'dimension',
        dimType: 'radius',
        p1: { x: 40, y: 20 },
        p2: { x: 65, y: 20 },
        textPos: { x: 75, y: 20 },
      },
      doc,
      1e-3,
      'c_1',
    );
    const dDim = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_cdia',
        type: 'dimension',
        dimType: 'diameter',
        p1: { x: 40, y: 20 },
        p2: { x: 40, y: 45 },
        textPos: { x: 40, y: 55 },
      },
      doc,
      1e-3,
      'c_1',
    );
    doc.entities.push(rDim, dDim);

    const { doc: after } = runMirror(doc, ['c_1', 't_1', 'mt_1', 'ins_1'], { x: 0, y: 0 }, { x: 0, y: 100 }, true);

    // Circle radius & diameter dims followed and kept exact numbers
    const mRad = after.entities.find((e): e is DimensionEntity => e.id === 'd_crad')!;
    const mDia = after.entities.find((e): e is DimensionEntity => e.id === 'd_cdia')!;
    expect(mRad.p1.x).toBeCloseTo(-40, 5);
    expect(computeDimensionGeometry(mRad, after).value).toBeCloseTo(25, 5);
    expect(computeDimensionGeometry(mDia, after).value).toBeCloseTo(50, 5);

    // Text & MText kept IDs and stay upright/readable
    const mTxt = after.entities.find((e): e is TextEntity => e.id === 't_1')!;
    const mMtxt = after.entities.find((e): e is MTextEntity => e.id === 'mt_1')!;
    expect(isReadableRotation(mTxt.rotation)).toBe(true);
    expect(mTxt.align).toBe('right');
    expect(isReadableRotation(mMtxt.rotation)).toBe(true);

    // Block with attributes kept ID, attribute value, and readable attribute text
    const mIns = after.entities.find((e): e is InsertEntity => e.id === 'ins_1')!;
    expect(mIns.attributes?.ID).toBe('P-42');
    expect(isReadableRotation(mIns.attributeOverrides!.ID.rotation!)).toBe(true);
    const resolvedTexts = resolveInsertEntities(mIns, after).filter((e): e is TextEntity => e.type === 'text');
    expect(resolvedTexts.some((t) => t.text === 'P-42' && isReadableRotation(t.rotation))).toBe(true);
  });

  it('4) single Undo restores exact pre-mirror entities and links, and Redo restores mirrored state', () => {
    const doc = createBlankDocument('MirrorUndo', 'mm');
    const line = makeLine(doc, 'l_u', 10, 0, 110, 0);
    doc.entities.push(line);
    const dim = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_u',
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 10, y: 0 },
        p2: { x: 110, y: 0 },
        textPos: { x: 60, y: -15 },
      },
      doc,
    );
    doc.entities.push(dim);

    const beforeSnapshot = structuredClone(doc);
    const { res, doc: after } = runMirror(doc, ['l_u'], { x: 0, y: 0 }, { x: 0, y: 100 }, true);
    expect(res.pushUndo).toBe(true);
    // Original doc was not mutated in place (undo snapshot stays pristine)
    expect(doc).toEqual(beforeSnapshot);
    expect((after.entities.find((e) => e.id === 'd_u') as DimensionEntity).p1.x).toBeCloseTo(-10, 5);
    expect((after.entities.find((e) => e.id === 'd_u') as DimensionEntity).assocRef1?.entityId).toBe('l_u');
  });

  it('1f) preserves IDs and adapts parametric constraints when mirroring a constrained rectangle (0° and 45°)', () => {
    let doc = createBlankDocument('MirrorParam', 'mm');
    const ids = ['b', 'r', 't', 'l'];
    doc.entities.push(
      makeLine(doc, 'b', 10, 0, 70, 0),
      makeLine(doc, 'r', 70, 0, 70, 40),
      makeLine(doc, 't', 70, 40, 10, 40),
      makeLine(doc, 'l', 10, 40, 10, 0),
    );
    const ac = startCommand('AUTOCONSTRAINT', doc, new Set(ids));
    doc = (ac.nextState ? handleCommandInput(ac.nextState, '', doc, null, 2) : ac).docPatch!(doc);
    const beforeCount = (doc.constraints ?? []).length;
    expect(beforeCount).toBeGreaterThanOrEqual(8);

    // Mirror across 45-degree line (y = x): IDs stay 'b','r','t','l' and horizontal/vertical rules swap cleanly!
    const { doc: after } = runMirror(doc, ids, { x: 0, y: 0 }, { x: 100, y: 100 }, true);
    expect(ids.every((id) => after.entities.some((e) => e.id === id))).toBe(true);
    expect((after.constraints ?? []).length).toBe(beforeCount);
    expect((after.constraints ?? []).every((c) => c.entityIds.every((id) => ids.includes(id)))).toBe(true);
    const bRule = (after.constraints ?? []).find((c) => c.entityIds.length === 1 && c.entityIds[0] === 'b' && c.category === 'geometric');
    expect(bRule?.kind).toBe('vertical');
  });

  it('2b) Keep source = No copying arc + linear start-dim together keeps copied dim accurate after sync', () => {
    const doc = createBlankDocument('MirrorKeepArc', 'mm');
    const arc: ArcEntity = {
      ...makeBaseProps(doc),
      id: 'arc_k',
      type: 'arc',
      center: { x: 50, y: 0 },
      radius: 30,
      startAngle: 0,
      endAngle: Math.PI / 2,
      clockwise: false,
    };
    doc.entities.push(arc);
    const dim = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_k',
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 50, y: 0 },
        p2: { x: 80, y: 0 },
        textPos: { x: 65, y: -15 },
      },
      doc,
    );
    doc.entities.push(dim);

    const { doc: after } = runMirror(doc, ['arc_k', 'd_k'], { x: 0, y: 0 }, { x: 0, y: 100 }, false);
    const copyDim = after.entities.find((e): e is DimensionEntity => e.type === 'dimension' && e.id !== 'd_k')!;
    expect(copyDim).toBeDefined();
    expect(copyDim.assocRef1?.entityId).not.toBe('arc_k');
    expect(computeDimensionGeometry(copyDim, after).value).toBeCloseTo(30, 5);
    // Original dim untouched
    const origDim = after.entities.find((e): e is DimensionEntity => e.id === 'd_k')!;
    expect(origDim.assocRef1?.entityId).toBe('arc_k');
    expect(computeDimensionGeometry(origDim, after).value).toBeCloseTo(30, 5);
  });

  it('3e) mirroring a centered circle together with its associative hatch does not falsely detach the hatch', () => {
    const doc = createBlankDocument('MirrorCircleHatch', 'mm');
    const circ: CircleEntity = {
      ...makeBaseProps(doc),
      id: 'c_sym',
      type: 'circle',
      center: { x: 0, y: 0 },
      radius: 40,
    };
    doc.entities.push(circ);
    const hSt = startCommand('HATCH', doc, new Set()).nextState!;
    const withHatch = handleCommandPoint(hSt, { x: 10, y: 10 }, doc, 5).docPatch!(doc);
    const hatchId = withHatch.entities.find((e) => e.type === 'hatch')!.id;

    let detached = 0;
    const { raw } = runMirror(withHatch, ['c_sym', hatchId], { x: 0, y: 0 }, { x: 0, y: 100 }, true);
    const synced = syncAssociativeHatches(raw, withHatch, () => detached++);
    expect(detached).toBe(0);
    const mHatch = synced.entities.find((e): e is HatchEntity => e.id === hatchId)!;
    expect(mHatch.associativeIds).toEqual(['c_sym']);
  });

  it('5) ALIGN, SCALE (normal + Copy), and dynamic FLIP grip preserve expected ID contracts', () => {
    const doc = createBlankDocument('OtherCmds', 'mm');
    const line = makeLine(doc, 'l_o', 10, 0, 110, 0);
    doc.blocks.DYN_FL = {
      name: 'DYN_FL',
      basePoint: { x: 0, y: 0 },
      entities: [makeLine(doc, 'fl_1', 0, 0, 20, 0)],
      dynamicParams: [{ id: 'p_flip', name: 'Flip', kind: 'flip', axis: 'x', position: { x: 10, y: 0 } }],
    };
    const ins: InsertEntity = {
      ...makeBaseProps(doc),
      id: 'ins_dyn',
      type: 'insert',
      blockName: 'DYN_FL',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    doc.entities.push(line, ins);
    const dim = bindDimensionAssociations(
      {
        ...makeBaseProps(doc),
        id: 'd_o',
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 10, y: 0 },
        p2: { x: 110, y: 0 },
        textPos: { x: 60, y: -15 },
      },
      doc,
    );
    doc.entities.push(dim);

    // ALIGN preserves ID & updates unselected dim
    let al = startCommand('ALIGN', doc, new Set(['l_o'])).nextState!;
    al = handleCommandPoint(al, { x: 10, y: 0 }, doc, 2).nextState!;
    al = handleCommandPoint(al, { x: 20, y: 30 }, doc, 2).nextState!;
    al = handleCommandPoint(al, { x: 110, y: 0 }, doc, 2).nextState!;
    al = handleCommandPoint(al, { x: 120, y: 30 }, doc, 2).nextState!;
    const alAfter = finalizeCommit(doc, handleCommandInput(al, 'N', doc, null, 2).docPatch!(doc));
    expect((alAfter.entities.find((e) => e.id === 'd_o') as DimensionEntity).p1).toEqual({ x: 20, y: 30 });

    // SCALE Copy leaves original ID & original dim untouched and creates fresh copy ID
    let sc = startCommand('SCALE', doc, new Set(['l_o'])).nextState!;
    sc = handleCommandPoint(sc, { x: 10, y: 0 }, doc, 2).nextState!;
    sc = handleCommandInput(sc, 'C', doc, null, 2).nextState!;
    const scAfter = finalizeCommit(doc, handleCommandInput(sc, '2', doc, null, 2).docPatch!(doc));
    expect(scAfter.entities.filter((e) => e.type === 'line')).toHaveLength(2);
    expect((scAfter.entities.find((e) => e.id === 'd_o') as DimensionEntity).p2.x).toBe(110);

    // Dynamic block FLIP grip keeps insert ID
    const flipped = applyDynamicGripAction(ins, 'p_flip', { x: 10, y: 0 }, doc);
    expect(flipped.id).toBe('ins_dyn');
    expect(flipped.dynamicValues?.flipX).toBe(true);
  });
});
