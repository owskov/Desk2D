import { describe, expect, it } from 'vitest';
import {
  ArcEntity,
  CadDocument,
  CircleEntity,
  createBlankDocument,
  createId,
  createMechanicalFlangeSample,
  InsertEntity,
  LineEntity,
  makeBaseProps,
  PolylineEntity,
  sampleSplineEntity,
  SplineEntity,
} from '@core/index';
import { dist, distPointToSegment, pointInPolygon, Point2D, pt, sampleEllipticalArc } from '@geom/index';
import {
  buildSheetLocalExportDocument,
  extractNestableParts,
  getSheetPresetsForUnits,
  nestParts2D,
  type NestResult,
} from './nestingEngine';
import { exportDocumentToGcode } from './camOps';
import { writeDxf } from '@dxf/index';
import { startCommand } from '../../engine/commandRunner';
import { expectGrowth } from '../../test-support/growth';

/**
 * Growth check for one extraction (#203): the same fixture built at two sizes 4x apart, interleaved, fastest run of
 * each. Fails only when extraction grows faster than about n^1.5, never because the PC is busy. Each run gets its own
 * freshly built document (built untimed), so no cache can remember the input.
 */
function expectExtractGrowth(
  label: string,
  sizes: readonly [number, number],
  build: (n: number) => { doc: CadDocument; ids: string[] },
  check: (ext: ReturnType<typeof extractNestableParts>, n: number) => void,
  options?: Parameters<typeof extractNestableParts>[2],
  maxRatio?: number,
): void {
  expectGrowth({
    label,
    sizes,
    prepare: build,
    measure: ({ doc, ids }) => extractNestableParts(doc, ids, options),
    check,
    maxRatio,
  });
}

function makeRect(doc: CadDocument, x: number, y: number, w: number, h: number, layer = '0'): PolylineEntity {
  return {
    ...makeBaseProps(doc),
    id: createId(),
    layer,
    type: 'polyline',
    closed: true,
    vertices: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  };
}

function makeCircle(doc: CadDocument, cx: number, cy: number, r: number, layer = '0'): CircleEntity {
  return {
    ...makeBaseProps(doc),
    id: createId(),
    layer,
    type: 'circle',
    center: { x: cx, y: cy },
    radius: r,
  };
}

function minPolygonDistance(a: readonly Point2D[], b: readonly Point2D[]): number {
  let minD = Infinity;
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      const d = distPointToSegment(a[i], b[j], b[(j + 1) % b.length]);
      if (d < minD) minD = d;
    }
  }
  for (let j = 0; j < b.length; j++) {
    for (let i = 0; i < a.length; i++) {
      const d = distPointToSegment(b[j], a[i], a[(i + 1) % a.length]);
      if (d < minD) minD = d;
    }
  }
  return minD;
}

function assertSheetInvariants(
  res: NestResult,
  sheetW: number,
  sheetH: number,
  expectedSpacing: number,
  expectedMargin: number,
): void {
  for (let s = 0; s < res.sheetsUsed; s++) {
    const shPl = res.placements.filter((p) => p.sheetIndex === s);
    for (const pl of shPl) {
      for (const v of pl.previewOuter) {
        expect(v.x).toBeGreaterThanOrEqual(expectedMargin - 1e-3);
        expect(v.x).toBeLessThanOrEqual(sheetW - expectedMargin + 1e-3);
        expect(v.y).toBeGreaterThanOrEqual(expectedMargin - 1e-3);
        expect(v.y).toBeLessThanOrEqual(sheetH - expectedMargin + 1e-3);
      }
    }
    for (let i = 0; i < shPl.length; i++) {
      for (let j = i + 1; j < shPl.length; j++) {
        const a = shPl[i];
        const b = shPl[j];
        // If one is nested inside a hole of the other, verify hole containment & clearance instead!
        if (a.nestedInHole || b.nestedInHole) {
          const inner = a.nestedInHole ? a : b;
          const outer = a.nestedInHole ? b : a;
          const insideAnyHole = outer.previewHoles.some((hl) => pointInPolygon(inner.previewOuter[0], hl));
          if (insideAnyHole) {
            const hostHole = outer.previewHoles.find((hl) => pointInPolygon(inner.previewOuter[0], hl))!;
            expect(minPolygonDistance(inner.previewOuter, hostHole)).toBeGreaterThanOrEqual(expectedSpacing - 1e-2);
            continue;
          }
        }
        expect(pointInPolygon(a.previewOuter[0], b.previewOuter)).toBe(false);
        expect(pointInPolygon(b.previewOuter[0], a.previewOuter)).toBe(false);
        expect(minPolygonDistance(a.previewOuter, b.previewOuter)).toBeGreaterThanOrEqual(expectedSpacing - 1e-2);
      }
    }
  }
}

describe('True-Shape 2D Nesting Engine (nestingEngine.ts)', () => {
  it('packs 20+ mixed parts cleanly onto 1 standard sheet with verified clearances (no premature 2-3 part cutoff)', () => {
    const doc = createBlankDocument('ManyParts', 'mm');
    const parts: PolylineEntity[] = [];
    // 10 medium rectangles (300x180) + 10 smaller rectangles (200x140) on 2500x1250 sheet
    for (let i = 0; i < 10; i++) parts.push(makeRect(doc, i * 320, 0, 300, 180));
    for (let i = 0; i < 10; i++) parts.push(makeRect(doc, i * 220, 250, 200, 140));
    doc.entities.push(...parts);

    const res = nestParts2D(
      doc,
      parts.map((p) => p.id),
      { sheetWidth: 2500, sheetHeight: 1250, spacing: 5, sheetMargin: 10 },
    );

    expect(res.placedCount).toBe(20);
    expect(res.sheetsUsed).toBe(1);
    expect(res.unplacedIds).toHaveLength(0);
    assertSheetInvariants(res, 2500, 1250, 5, 10);
  });

  it('interlocks 2 right triangles onto a single 120x120 sheet via 0°/180° true-shape slide compaction', () => {
    const doc = createBlankDocument('Triangles', 'mm');
    const tri1: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(100, 0), pt(0, 100)],
    };
    const tri2: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(150, 0), pt(250, 0), pt(150, 100)],
    };
    doc.entities.push(tri1, tri2);

    const res = nestParts2D(doc, [tri1.id, tri2.id], {
      sheetWidth: 120,
      sheetHeight: 120,
      spacing: 5,
    });

    // Old bbox-grid engine put these on 2 sheets; true-shape interlocks them on 1 sheet!
    expect(res.placedCount).toBe(2);
    expect(res.sheetsUsed).toBe(1);
    assertSheetInvariants(res, 120, 120, 5, 5);
  });

  it('interlocks 2 L-brackets into each others concave cutouts on a single sheet', () => {
    const doc = createBlankDocument('LBrackets', 'mm');
    const makeL = (ox: number): PolylineEntity => ({
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [
        pt(ox, 0),
        pt(ox + 120, 0),
        pt(ox + 120, 40),
        pt(ox + 40, 40),
        pt(ox + 40, 120),
        pt(ox, 120),
      ],
    });
    const l1 = makeL(0);
    const l2 = makeL(200);
    doc.entities.push(l1, l2);

    // Total bbox of two non-interlocked L-brackets side-by-side is 245x120; interlocked fits in 175x175!
    const res = nestParts2D(doc, [l1.id, l2.id], {
      sheetWidth: 180,
      sheetHeight: 180,
      spacing: 5,
    });

    expect(res.placedCount).toBe(2);
    expect(res.sheetsUsed).toBe(1);
    assertSheetInvariants(res, 180, 180, 5, 5);
  });

  it('achieves hexagonal staggered circle packing that beats rectangular bounding-box grids', () => {
    const doc = createBlankDocument('CirclesHex', 'mm');
    const c = makeCircle(doc, 0, 0, 50); // Ø100 mm disc
    doc.entities.push(c);

    // On 325x205 with spacing=5 & margin=5:
    // Rectangular grid fits only 1 row of 3 circles (2*100 + 3*5 = 215 > 205).
    // Hexagonal staggered packing fits 5 circles (row 1: 3 circles, row 2: 2 circles nestled in valleys at y = 5 + 105*sqrt(3)/2 ≈ 95.9 -> maxY = 195.9 <= 200)!
    const res = nestParts2D(doc, [c.id], {
      sheetWidth: 325,
      sheetHeight: 205,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [c.id]: 5 },
      quality: 'balanced',
    });

    expect(res.placedCount).toBe(5);
    expect(res.sheetsUsed).toBe(1);
    assertSheetInvariants(res, 325, 205, 5, 5);
    // Preserves true CircleEntity output instead of flattening into faceted polylines!
    const placedCircles = res.addedEntities.filter((e) => e.type === 'circle');
    expect(placedCircles).toHaveLength(5);
  });

  it('auto-chains parts drawn from individual LINE and ARC segments into closed nestable contours', () => {
    const doc = createBlankDocument('LineArcParts', 'mm');
    // Build 4 parts purely from LINE + ARC segments (no closed polylines!)
    for (let i = 0; i < 4; i++) {
      const ox = i * 150;
      const lines: LineEntity[] = [
        { ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(ox, 0), p2: pt(ox + 80, 0) },
        { ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(ox + 80, 50), p2: pt(ox, 50) },
        { ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(ox, 50), p2: pt(ox, 0) },
      ];
      const endArc: ArcEntity = {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'arc',
        center: pt(ox + 80, 25),
        radius: 25,
        startAngle: -Math.PI / 2,
        endAngle: Math.PI / 2,
        clockwise: false,
      };
      doc.entities.push(...lines, endArc);
    }
    // Add one stray open line that should be skipped & reported
    const stray: LineEntity = { ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(0, 200), p2: pt(50, 200) };
    doc.entities.push(stray);

    const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
    expect(extracted.parts).toHaveLength(4);
    expect(extracted.parts.every((p) => p.sourceKind === 'chained')).toBe(true);
    expect(extracted.skipped.some((s) => s.entityId === stray.id)).toBe(true);

    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 500,
      sheetHeight: 300,
      spacing: 5,
    });
    expect(res.placedCount).toBe(4);
    expect(res.sheetsUsed).toBe(1);
    assertSheetInvariants(res, 500, 300, 5, 5);
  });

  it('groups interior holes with their parent part AND nests small parts inside large cutouts (part-in-hole)', () => {
    const doc = createBlankDocument('FrameWithHole', 'mm');
    const bigFrameOuter = makeRect(doc, 0, 0, 300, 300);
    const bigFrameCutout = makeRect(doc, 40, 40, 220, 220);
    const smallPart = makeRect(doc, 400, 0, 60, 60);
    doc.entities.push(bigFrameOuter, bigFrameCutout, smallPart);

    const extracted = extractNestableParts(doc, [bigFrameOuter.id, bigFrameCutout.id, smallPart.id], { groupHoles: true });
    expect(extracted.parts).toHaveLength(2);
    const framePart = extracted.parts.find((p) => p.id === bigFrameOuter.id)!;
    expect(framePart.holes).toHaveLength(1);
    expect(framePart.netArea).toBeCloseTo(300 * 300 - 220 * 220, 1);

    // Sheet is 320x320 — only 1 big frame fits on the sheet, so 4 copies of smallPart MUST nest inside the frame's cutout!
    const res = nestParts2D(doc, [bigFrameOuter.id, bigFrameCutout.id, smallPart.id], {
      sheetWidth: 320,
      sheetHeight: 320,
      spacing: 5,
      sheetMargin: 5,
      allowPartInHole: true,
      quantities: { [bigFrameOuter.id]: 1, [smallPart.id]: 4 },
    });

    expect(res.sheetsUsed).toBe(1);
    expect(res.placedCount).toBe(5);
    const inHolePlacements = res.placements.filter((p) => p.nestedInHole);
    expect(inHolePlacements).toHaveLength(4);
    assertSheetInvariants(res, 320, 320, 5, 5);
  });

  it('resolves INSERT block references and excludes non-cutting layers when requested', () => {
    const doc = createBlankDocument('BlockParts', 'mm');
    doc.blocks.BRACKET = {
      name: 'BRACKET',
      basePoint: pt(0, 0),
      entities: [makeRect(doc, 0, 0, 80, 40)],
    };
    const ins1: InsertEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'insert',
      blockName: 'BRACKET',
      position: pt(0, 0),
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    const ins2: InsertEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'insert',
      blockName: 'BRACKET',
      position: pt(120, 0),
      scaleX: 1,
      scaleY: 1,
      rotation: Math.PI / 4,
    };
    const defFrame = makeRect(doc, 0, 0, 1000, 1000, 'DEFPOINTS');
    const centerCircle = makeCircle(doc, 50, 50, 30, 'CENTER');
    doc.entities.push(ins1, ins2, defFrame, centerCircle);

    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 300,
      sheetHeight: 200,
      spacing: 5,
      resolveBlocks: true,
      excludeNonCuttingLayers: true,
    });

    expect(res.placedCount).toBe(2);
    expect(res.sheetsUsed).toBe(1);
    expect(res.skippedEntities.some((s) => s.layer === 'DEFPOINTS')).toBe(true);
    expect(res.skippedEntities.some((s) => s.layer === 'CENTER')).toBe(true);
  });

  it('handles 2-vertex closed bulge polylines (capsules/slots) without dropping them', () => {
    const doc = createBlankDocument('BulgeCapsule', 'mm');
    const capsule: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 0, y: 0, bulge: 1 },
        { x: 60, y: 0, bulge: 1 },
      ],
    };
    doc.entities.push(capsule);

    const res = nestParts2D(doc, [capsule.id], {
      sheetWidth: 200,
      sheetHeight: 200,
      spacing: 5,
      quantities: { [capsule.id]: 4 },
    });

    expect(res.placedCount).toBe(4);
    expect(res.sheetsUsed).toBe(1);
    assertSheetInvariants(res, 200, 200, 5, 5);
  });

  it('supports Auto-Fill Sheet mode, custom placement origin, dedicated outputLayer, and sheet labels', () => {
    const doc = createBlankDocument('FillTest', 'mm');
    const plate = makeRect(doc, 0, 0, 100, 80);
    doc.entities.push(plate);

    const res = nestParts2D(doc, [plate.id], {
      sheetWidth: 500,
      sheetHeight: 400,
      spacing: 5,
      sheetMargin: 5,
      origin: pt(1000, 200),
      outputLayer: 'NESTED',
      drawSheetLabels: true,
      fillSheet: true,
    });

    // On 500x400 with 100x80 parts & 5mm spacing/margin, 4x4 = 16+ copies fit cleanly on 1 sheet!
    expect(res.sheetsUsed).toBe(1);
    expect(res.placedCount).toBeGreaterThanOrEqual(16);
    expect(res.doc.layers.some((l) => l.name === 'NESTED')).toBe(true);
    expect(res.addedEntities.some((e) => e.type === 'text' && e.layer === 'DEFPOINTS')).toBe(true);
    expect(res.placements.every((p) => p.x >= 1000 && p.y >= 200)).toBe(true);
    assertSheetInvariants(res, 500, 400, 5, 5);
  });

  it('cleanly extracts and nests the built-in Mechanical Flange sample without centerlines/dimensions', () => {
    const flange = createMechanicalFlangeSample();
    const extracted = extractNestableParts(flange, flange.entities.map((e) => e.id), {
      excludeNonCuttingLayers: true,
      groupHoles: true,
    });

    expect(extracted.parts.length).toBeGreaterThanOrEqual(3);
    // Flange outer circle should have holes grouped with it!
    const flangeDisc = extracted.parts.find((p) => p.sourceKind === 'circle' && p.holes.length >= 8);
    expect(flangeDisc).toBeDefined();
    expect(extracted.skipped.some((s) => s.layer === 'CENTER')).toBe(true);
    expect(extracted.skipped.some((s) => s.layer === 'DIMENSIONS')).toBe(true);

    const res = nestParts2D(flange, flange.entities.map((e) => e.id), {
      sheetWidth: 1250,
      sheetHeight: 600,
      spacing: 5,
      excludeNonCuttingLayers: true,
      groupHoles: true,
    });
    expect(res.placedCount).toBe(extracted.parts.length);
    expect(res.sheetsUsed).toBe(1);
    assertSheetInvariants(res, 1250, 600, 5, 5);
  });

  it('provides unit-aware sheet presets and routes NEST command directly to the dedicated Nesting Studio dialog', () => {
    const mmPresets = getSheetPresetsForUnits('mm');
    const inPresets = getSheetPresetsForUnits('in');
    expect(mmPresets.some((p) => p.width === 2500 && p.height === 1250)).toBe(true);
    expect(inPresets.some((p) => p.width === 96 && p.height === 48)).toBe(true);

    const doc = createBlankDocument('CmdTest', 'mm');
    const cmdRes = startCommand('NEST', doc, new Set());
    expect(cmdRes.openDialog).toBe('nesting');
  });

  // ============================================================================
  // Council Round 1 Regression Suite (True Curve Bounds, Time Budget, Chaining, Export)
  // ============================================================================

  it('Council R1-B3: emitted true circles NEVER overlap or cross sheet edges even at spacing=0, margin=0 and margin=5', () => {
    // 1. Eight R=500mm circles on 2500x2000 at spacing=0, sheetMargin=0 (Claude B3 exact probe!)
    const doc1 = createBlankDocument('BigCirclesZeroGap', 'mm');
    const c500 = makeCircle(doc1, 0, 0, 500);
    doc1.entities.push(c500);
    const res1 = nestParts2D(doc1, [c500.id], {
      sheetWidth: 2500,
      sheetHeight: 2000,
      spacing: 0,
      sheetMargin: 0,
      quantities: { [c500.id]: 8 },
    });
    expect(res1.placedCount).toBe(8);
    const emitted1 = res1.addedEntities.filter((e): e is CircleEntity => e.type === 'circle');
    expect(emitted1).toHaveLength(8);
    for (const pl of res1.placements) {
      const sh = res1.sheets[pl.sheetIndex];
      const circ = emitted1.find((c) => c.id === pl.placedEntityId)!;
      const lx = circ.center.x - sh.originX;
      const ly = circ.center.y - sh.originY;
      expect(lx - circ.radius).toBeGreaterThanOrEqual(-1e-4);
      expect(lx + circ.radius).toBeLessThanOrEqual(2500 + 1e-4);
      expect(ly - circ.radius).toBeGreaterThanOrEqual(-1e-4);
      expect(ly + circ.radius).toBeLessThanOrEqual(2000 + 1e-4);
    }
    for (let s = 0; s < res1.sheetsUsed; s++) {
      const shCircs = res1.placements
        .filter((p) => p.sheetIndex === s)
        .map((p) => emitted1.find((c) => c.id === p.placedEntityId)!);
      for (let i = 0; i < shCircs.length; i++) {
        for (let j = i + 1; j < shCircs.length; j++) {
          const trueGap = dist(shCircs[i].center, shCircs[j].center) - (shCircs[i].radius + shCircs[j].radius);
          expect(trueGap).toBeGreaterThanOrEqual(-1e-4);
        }
      }
    }

    // 2. Two R=410mm circles at spacing=0, sheetMargin=5 (GPT #1 exact probe!)
    const doc2 = createBlankDocument('CirclesMargin5', 'mm');
    const c410 = makeCircle(doc2, 0, 0, 410);
    doc2.entities.push(c410);
    const res2 = nestParts2D(doc2, [c410.id], {
      sheetWidth: 1800,
      sheetHeight: 1000,
      spacing: 0,
      sheetMargin: 5,
      quantities: { [c410.id]: 2 },
    });
    expect(res2.placedCount).toBe(2);
    expect(res2.sheetsUsed).toBe(1);
    const emitted2 = res2.addedEntities.filter((e): e is CircleEntity => e.type === 'circle');
    expect(emitted2).toHaveLength(2);
    for (const c of emitted2) {
      expect(c.center.x - c.radius).toBeGreaterThanOrEqual(5 - 1e-4);
      expect(c.center.y - c.radius).toBeGreaterThanOrEqual(5 - 1e-4);
      expect(c.center.x + c.radius).toBeLessThanOrEqual(1800 - 5 + 1e-4);
      expect(c.center.y + c.radius).toBeLessThanOrEqual(1000 - 5 + 1e-4);
    }
    expect(dist(emitted2[0].center, emitted2[1].center) - 820).toBeGreaterThanOrEqual(-1e-4);
  });

  it('Council R1-B1/B2: high-volume deadline jobs pack densely without 1-part sheet explosion and respect time budget', () => {
    // Deterministic work clock (1 ms per 200 budget checks) so deadline enforcement is tested by engine work,
    // never wall-clock jitter on a busy PC.
    const makeWorkClock = (msPerCheck = 1 / 200) => {
      let checks = 0;
      return {
        clock: () => checks++ * msPerCheck,
        elapsedMs: () => checks * msPerCheck,
      };
    };

    // 1. Claude B1 exact probe: 500x (37x23) + 40x (120x80) on 1000x500 with tight budget
    const doc = createBlankDocument('HighVolumeDeadline', 'mm');
    const small = makeRect(doc, 0, 0, 37, 23);
    const med = makeRect(doc, 100, 0, 120, 80);
    doc.entities.push(small, med);

    const b1Clock = makeWorkClock(1 / 200);
    const res = nestParts2D(doc, [small.id, med.id], {
      sheetWidth: 1000,
      sheetHeight: 500,
      spacing: 2,
      sheetMargin: 2,
      quality: 'balanced',
      timeBudgetMs: 600,
      quantities: { [small.id]: 500, [med.id]: 40 },
      clock: b1Clock.clock,
    });

    expect(res.placedCount).toBe(540);
    // Area lower bound = (500*851 + 40*9600)/500000 = 1.62 sheets -> MUST pack into <= 4 sheets (NEVER 278 sheets!)
    expect(res.sheetsUsed).toBeLessThanOrEqual(4);
    expect(b1Clock.elapsedMs()).toBeLessThan(1800);
    assertSheetInvariants(res, 1000, 500, 2, 2);

    // 2. GPT High #3 probe: 32 copies with 72 rotation steps (5°) and 500ms budget finishes cleanly near budget!
    const docRot = createBlankDocument('FineRotBudget', 'mm');
    const lPart: PolylineEntity = {
      ...makeBaseProps(docRot),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(80, 0), pt(80, 25), pt(25, 25), pt(25, 70), pt(0, 70)],
    };
    docRot.entities.push(lPart);
    const angles5 = Array.from({ length: 72 }, (_, i) => i * 5);
    const b2Clock = makeWorkClock(1 / 200);
    const resRot = nestParts2D(docRot, [lPart.id], {
      sheetWidth: 1000,
      sheetHeight: 600,
      spacing: 3,
      allowedRotationsDeg: angles5,
      quality: 'balanced',
      timeBudgetMs: 500,
      quantities: { [lPart.id]: 32 },
      clock: b2Clock.clock,
    });
    expect(resRot.placedCount).toBe(32);
    expect(b2Clock.elapsedMs()).toBeLessThan(1500);
  });

  it('Council R1-B4: multi-loop INSERT blocks drawn from lines get globally unique part IDs', () => {
    const doc = createBlankDocument('MultiLoopBlock', 'mm');
    const mkLines = (ox: number, oy: number, w: number, h: number): LineEntity[] => [
      { ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(ox, oy), p2: pt(ox + w, oy) },
      { ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(ox + w, oy), p2: pt(ox + w, oy + h) },
      { ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(ox + w, oy + h), p2: pt(ox, oy + h) },
      { ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(ox, oy + h), p2: pt(ox, oy) },
    ];
    doc.blocks.TWO_PARTS = {
      name: 'TWO_PARTS',
      basePoint: pt(0, 0),
      entities: [...mkLines(0, 0, 50, 30), ...mkLines(100, 0, 60, 40)],
    };
    const ins: InsertEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'insert',
      blockName: 'TWO_PARTS',
      position: pt(0, 0),
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    doc.entities.push(ins);

    const extracted = extractNestableParts(doc, [ins.id], { resolveBlocks: true, autoChainOpenContours: true });
    expect(extracted.parts).toHaveLength(2);
    expect(extracted.parts[0].id).not.toBe(extracted.parts[1].id);
  });

  it('Council R1-Chaining & Topology: shared divider lines, edge reversal invariance, duplicate lines, near-closed polylines, self-crossing rejection & overlapping holes', () => {
    // 1. Shared divider line in 200x50 rectangle -> extracts BOTH 100x50 parts!
    const docDiv = createBlankDocument('SharedDivider', 'mm');
    docDiv.entities.push(
      { ...makeBaseProps(docDiv), id: createId(), type: 'line', p1: pt(0, 0), p2: pt(100, 0) },
      { ...makeBaseProps(docDiv), id: createId(), type: 'line', p1: pt(100, 0), p2: pt(200, 0) },
      { ...makeBaseProps(docDiv), id: createId(), type: 'line', p1: pt(200, 0), p2: pt(200, 50) },
      { ...makeBaseProps(docDiv), id: createId(), type: 'line', p1: pt(200, 50), p2: pt(100, 50) },
      { ...makeBaseProps(docDiv), id: createId(), type: 'line', p1: pt(100, 50), p2: pt(0, 50) },
      { ...makeBaseProps(docDiv), id: createId(), type: 'line', p1: pt(0, 50), p2: pt(0, 0) },
      { ...makeBaseProps(docDiv), id: createId(), type: 'line', p1: pt(100, 0), p2: pt(100, 50) },
    );
    const extDiv = extractNestableParts(docDiv, docDiv.entities.map((e) => e.id), { autoChainOpenContours: true });
    expect(extDiv.parts).toHaveLength(2);
    expect(extDiv.parts.map((p) => Math.round(p.grossArea)).sort((a, b) => a - b)).toEqual([5000, 5000]);

    // 2. Square with diagonal: reversing any edge yields the exact same 2 triangles (area 450 each)!
    const makeDiagDoc = (reverseDiag: boolean) => {
      const d = createBlankDocument('DiagInv', 'mm');
      d.entities.push(
        { ...makeBaseProps(d), id: createId(), type: 'line', p1: pt(0, 0), p2: pt(30, 0) },
        { ...makeBaseProps(d), id: createId(), type: 'line', p1: pt(30, 0), p2: pt(30, 30) },
        { ...makeBaseProps(d), id: createId(), type: 'line', p1: pt(30, 30), p2: pt(0, 30) },
        { ...makeBaseProps(d), id: createId(), type: 'line', p1: pt(0, 30), p2: pt(0, 0) },
        {
          ...makeBaseProps(d),
          id: createId(),
          type: 'line',
          p1: reverseDiag ? pt(30, 30) : pt(0, 0),
          p2: reverseDiag ? pt(0, 0) : pt(30, 30),
        },
      );
      return extractNestableParts(d, d.entities.map((e) => e.id), { autoChainOpenContours: true });
    };
    const a1 = makeDiagDoc(false).parts.map((p) => Math.round(p.grossArea)).sort((x, y) => x - y);
    const a2 = makeDiagDoc(true).parts.map((p) => Math.round(p.grossArea)).sort((x, y) => x - y);
    expect(a1).toEqual([450, 450]);
    expect(a2).toEqual(a1);

    // 3. Duplicate overlapping edge on rectangle does NOT destroy the rectangle!
    const docDup = createBlankDocument('DupEdge', 'mm');
    docDup.entities.push(
      { ...makeBaseProps(docDup), id: createId(), type: 'line', p1: pt(0, 0), p2: pt(40, 0) },
      { ...makeBaseProps(docDup), id: createId(), type: 'line', p1: pt(40, 0), p2: pt(0, 0) }, // duplicate reversed!
      { ...makeBaseProps(docDup), id: createId(), type: 'line', p1: pt(40, 0), p2: pt(40, 20) },
      { ...makeBaseProps(docDup), id: createId(), type: 'line', p1: pt(40, 20), p2: pt(0, 20) },
      { ...makeBaseProps(docDup), id: createId(), type: 'line', p1: pt(0, 20), p2: pt(0, 0) },
    );
    const extDup = extractNestableParts(docDup, docDup.entities.map((e) => e.id), { autoChainOpenContours: true });
    expect(extDup.parts).toHaveLength(1);
    expect(extDup.parts[0].grossArea).toBeCloseTo(800, 1);

    // 4. Near-closed polyline emitted with closed: true; self-crossing bow-tie rejected; overlapping sibling holes netArea!
    const docTopo = createBlankDocument('Topo', 'mm');
    const nearClosed: PolylineEntity = {
      ...makeBaseProps(docTopo),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [pt(0, 0), pt(50, 0), pt(50, 30), pt(0, 30), pt(0.01, 0.01)],
    };
    const bowtie: PolylineEntity = {
      ...makeBaseProps(docTopo),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(100, 0), pt(140, 40), pt(140, 0), pt(100, 40)],
    };
    const plate = makeRect(docTopo, 200, 0, 100, 100);
    const h1 = makeRect(docTopo, 220, 20, 40, 40);
    const h2 = makeRect(docTopo, 240, 20, 40, 40); // overlaps h1 by 20x40 -> union area = 60x40 = 2400 (NOT 3200!)
    docTopo.entities.push(nearClosed, bowtie, plate, h1, h2);

    const resTopo = nestParts2D(docTopo, [nearClosed.id, bowtie.id, plate.id, h1.id, h2.id], {
      sheetWidth: 300,
      sheetHeight: 200,
      spacing: 5,
    });
    expect(resTopo.skippedEntities.some((s) => s.entityId === bowtie.id && /self-intersect/i.test(s.reason))).toBe(true);
    const nearPl = resTopo.placements.find((p) => p.partId === nearClosed.id)!;
    const emittedNear = resTopo.addedEntities.find((e) => e.id === nearPl.placedEntityId) as PolylineEntity;
    expect(emittedNear.closed).toBe(true);
    const platePart = resTopo.extractedParts.find((p) => p.id === plate.id)!;
    expect(platePart.netArea).toBeCloseTo(10000 - 2400, 1);
  });

  it('Council R1-Notch: packs a narrow rectangle into an off-center concave notch via vertex-derived candidates', () => {
    const doc = createBlankDocument('ConcaveNotch', 'mm');
    // 100x100 plate with an off-center 10.2mm-wide x 25mm-deep notch from x=63..73.2, y=75..100
    const notched: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [
        pt(0, 0),
        pt(100, 0),
        pt(100, 100),
        pt(73.2, 100),
        pt(73.2, 75),
        pt(63, 75),
        pt(63, 100),
        pt(0, 100),
      ],
    };
    const plug = makeRect(doc, 200, 0, 10, 20);
    doc.entities.push(notched, plug);

    const res = nestParts2D(doc, [notched.id, plug.id], {
      sheetWidth: 100,
      sheetHeight: 100,
      spacing: 0.1,
      sheetMargin: 0,
      quality: 'balanced',
    });

    expect(res.sheetsUsed).toBe(1);
    expect(res.placedCount).toBe(2);
    assertSheetInvariants(res, 100, 100, 0.1, 0);
  });

  it('Council R1-B5/Export: bed-zeroed (0,0) clean sheet DXF (no leaked blocks/paper space) AND innermost-first G-code for part-in-hole', () => {
    const doc = createBlankDocument('ExportVerify', 'mm');
    // Add unrelated block & paper-space entity that MUST NOT leak into exported sheet DXF!
    doc.blocks.SECRET_BLOCK = {
      name: 'SECRET_BLOCK',
      basePoint: pt(0, 0),
      entities: [makeRect(doc, 0, 0, 50, 50)],
    };
    if (doc.layouts.length > 0) {
      doc.layouts[0].paperEntities = [makeRect(doc, 0, 0, 297, 210)];
    }

    const frameOuter = makeRect(doc, 0, 0, 200, 200);
    const frameHole = makeRect(doc, 30, 30, 140, 140);
    const guest = makeRect(doc, 300, 0, 50, 50);
    doc.entities.push(frameOuter, frameHole, guest);

    // Nest placed far away at world origin (2500, -300) like "Next to Drawing" mode!
    const res = nestParts2D(doc, [frameOuter.id, frameHole.id, guest.id], {
      sheetWidth: 220,
      sheetHeight: 220,
      spacing: 5,
      sheetMargin: 5,
      origin: pt(2500, -300),
      allowPartInHole: true,
      drawSheetFrames: true,
      drawSheetLabels: true,
    });
    expect(res.sheetsUsed).toBe(1);
    expect(res.placedCount).toBe(2);
    expect(res.placements.some((p) => p.nestedInHole)).toBe(true);

    // Build clean bed-zeroed sheet export document
    const built = buildSheetLocalExportDocument(doc, res, 0, { includeFrames: false, includeLabels: false });
    expect(built).not.toBeNull();
    expect(Object.keys(built!.exportDoc.blocks)).toHaveLength(0);
    expect(built!.exportDoc.layouts).toHaveLength(0);
    // All exported entities must be zeroed inside [0, 220] x [0, 220] (NOT around x=2500!)
    for (const ent of built!.exportDoc.entities) {
      expect(ent.layer).not.toBe('DEFPOINTS');
      if (ent.type === 'polyline') {
        for (const v of ent.vertices) {
          expect(v.x).toBeGreaterThanOrEqual(0);
          expect(v.x).toBeLessThanOrEqual(220);
          expect(v.y).toBeGreaterThanOrEqual(0);
          expect(v.y).toBeLessThanOrEqual(220);
        }
      }
    }

    const dxf = writeDxf(built!.exportDoc);
    expect(dxf).not.toContain('SECRET_BLOCK');

    // G-code MUST cut the guest part (50x50, depth=2) BEFORE the host hole (140x140, depth=1) BEFORE outer (200x200, depth=0)!
    const gc = exportDocumentToGcode(built!.exportDoc, built!.partEntityIds, {
      cutDepth: 3,
      stepDown: 3,
      feedRate: 800,
      holdingTabs: 0,
      units: 'mm',
    });
    expect(gc.error).toBeUndefined();
    expect(gc.pathCount).toBe(3);
    // Parse the 3 path sections from G-code comments "; Path 1", "; Path 2", "; Path 3" and inspect XY spans
    const sections = gc.gcode.split(/; Path \d+/).slice(1);
    expect(sections).toHaveLength(3);
    const spanOf = (sec: string) => {
      const xs: number[] = [];
      const ys: number[] = [];
      for (const m of sec.matchAll(/X(-?[\d.]+) Y(-?[\d.]+)/g)) {
        xs.push(Number(m[1]));
        ys.push(Number(m[2]));
      }
      return Math.max(...xs) - Math.min(...xs);
    };
    const [s1, s2, s3] = sections.map(spanOf);
    // Path 1 = guest (~50mm), Path 2 = host hole (~140mm), Path 3 = host outer (~200mm)
    expect(s1).toBeLessThan(80);
    expect(s2).toBeGreaterThan(120);
    expect(s2).toBeLessThan(170);
    expect(s3).toBeGreaterThan(180);
  });

  // ============================================================================
  // Council Round 2 Regression Suite (2-Vertex Bulge G-Code, Spiky Spline Bounds,
  // Sweep-Line Self-Intersection, Triangle Timeout Fallback, Curve Dedupe & Hole Fingerprints)
  // ============================================================================

  it('Council R2-1: 2-vertex closed bulge hole exports as FULL closed 40x40 contour cut AFTER nested 14x14 guest part', () => {
    const doc = createBlankDocument('BulgeHoleGcode', 'mm');
    const outer = makeRect(doc, 0, 0, 80, 80);
    // 2-vertex closed circular bulge polyline (diameter 40mm centered at (40,40))
    const bulgeHole: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 20, y: 40, bulge: 1 },
        { x: 60, y: 40, bulge: 1 },
      ],
    };
    const guest = makeRect(doc, 120, 0, 14, 14);
    doc.entities.push(outer, bulgeHole, guest);

    const res = nestParts2D(doc, [outer.id, bulgeHole.id, guest.id], {
      sheetWidth: 100,
      sheetHeight: 100,
      spacing: 2,
      sheetMargin: 2,
      allowPartInHole: true,
    });
    expect(res.sheetsUsed).toBe(1);
    expect(res.placedCount).toBe(2);
    expect(res.placements.some((p) => p.nestedInHole)).toBe(true);

    const built = buildSheetLocalExportDocument(doc, res, 0, { includeFrames: false, includeLabels: false })!;
    const gc = exportDocumentToGcode(built.exportDoc, built.partEntityIds, {
      cutDepth: 2,
      stepDown: 2,
      feedRate: 600,
      holdingTabs: 0,
      units: 'mm',
      arcs: false, // the bbox check below reads G1 end points only
    });
    expect(gc.error).toBeUndefined();
    expect(gc.pathCount).toBe(3);

    const sections = gc.gcode
      .split('; End of program')[0]
      .split(/; Path \d+/)
      .slice(1);
    expect(sections).toHaveLength(3);
    const bboxSpan = (sec: string) => {
      const xs: number[] = [];
      const ys: number[] = [];
      for (const m of sec.matchAll(/X(-?[\d.]+) Y(-?[\d.]+)/g)) {
        xs.push(Number(m[1]));
        ys.push(Number(m[2]));
      }
      return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    };
    const [b1, b2, b3] = sections.map(bboxSpan);
    // Path 1 = 14x14 guest, Path 2 = FULL 40x40 closed bulge hole (NOT 40x20 half!), Path 3 = 80x80 outer
    expect(b1.w).toBeGreaterThanOrEqual(13.5);
    expect(b1.w).toBeLessThanOrEqual(18);
    expect(b2.w).toBeGreaterThan(38);
    expect(b2.h).toBeGreaterThan(38);
    expect(b3.w).toBeGreaterThanOrEqual(79);
    expect(b3.w).toBeLessThanOrEqual(84);
  });

  it('Council R2-2: sharp 16-point closed spline NEVER crosses sheet edge on actual densely evaluated emitted spline at margin=0', () => {
    const doc = createBlankDocument('SpikySpline', 'mm');
    const pts16: Point2D[] = [];
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI * 2) / 16;
      const r = i % 2 === 0 ? 60 : 28;
      pts16.push(pt(Math.cos(a) * r, Math.sin(a) * r));
    }
    const spline: SplineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'spline',
      closed: true,
      points: pts16,
    };
    doc.entities.push(spline);

    const res = nestParts2D(doc, [spline.id], {
      sheetWidth: 300,
      sheetHeight: 300,
      spacing: 0,
      sheetMargin: 0,
      quantities: { [spline.id]: 4 },
    });
    expect(res.placedCount).toBe(4);
    const emittedSplines = res.addedEntities.filter((e): e is SplineEntity => e.type === 'spline');
    expect(emittedSplines).toHaveLength(4);
    for (const sp of emittedSplines) {
      const dense = sampleSplineEntity(sp, 48);
      for (const p of dense) {
        expect(p.x).toBeGreaterThanOrEqual(-1e-3);
        expect(p.x).toBeLessThanOrEqual(300 + 1e-3);
        expect(p.y).toBeGreaterThanOrEqual(-1e-3);
        expect(p.y).toBeLessThanOrEqual(300 + 1e-3);
      }
    }
  });

  it('Council R2-3: 500 right triangles under tight 200ms budget still interlock densely AND 12k-vertex polygon extracts fast via sweep-line', () => {
    // 1. 500 right triangles (100x100) on 120x120 sheet with 200ms budget -> interlocks ~2/sheet (~250 sheets, NEVER 378!)
    const docTri = createBlankDocument('Tri500Budget', 'mm');
    const tri: PolylineEntity = {
      ...makeBaseProps(docTri),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(100, 0), pt(0, 100)],
    };
    docTri.entities.push(tri);

    const resTri = nestParts2D(docTri, [tri.id], {
      sheetWidth: 120,
      sheetHeight: 120,
      spacing: 5,
      sheetMargin: 5,
      timeBudgetMs: 200,
      quantities: { [tri.id]: 500 },
      // The budget counts the engine's own checks (1 ms per 250, about an idle PC's rate for this part), so the
      // result does not depend on how busy the PC is.
      clock: ((checks = 0) => () => checks++ / 250)(),
    });
    expect(resTri.placedCount).toBe(500);
    expect(resTri.sheetsUsed).toBeLessThanOrEqual(265);

    // 2. 12,000-vertex circle-like polyline completes O(N log N) sweep-line validation quickly
    const docBig = createBlankDocument('HugePoly', 'mm');
    const verts12k: Point2D[] = [];
    for (let i = 0; i < 12000; i++) {
      const a = (i * Math.PI * 2) / 12000;
      verts12k.push(pt(Math.cos(a) * 100, Math.sin(a) * 100));
    }
    const bigPoly: PolylineEntity = {
      ...makeBaseProps(docBig),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: verts12k,
    };
    docBig.entities.push(bigPoly);
    const ext = extractNestableParts(docBig, [bigPoly.id]);
    expect(ext.parts).toHaveLength(1);
    // As growth (3,000 -> 12,000 vertices under the same load), not as "under 400 ms", which a busy PC missed.
    const ring = (n: number) => {
      const doc = createBlankDocument('HugePoly', 'mm');
      const vertices = Array.from({ length: n }, (_, i) => pt(Math.cos((i * Math.PI * 2) / n) * 100, Math.sin((i * Math.PI * 2) / n) * 100));
      const e: PolylineEntity = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices };
      doc.entities.push(e);
      return { doc, ids: [e.id] };
    };
    expectExtractGrowth('n-vertex ring validation', [3_000, 12_000], ring, (x) => expect(x.parts).toHaveLength(1));
  });

  it('Council R2-4: distinct open polylines sharing endpoints & quantized midpoint are NOT falsely collapsed during chaining', () => {
    const doc = createBlankDocument('SharedMidCurves', 'mm');
    // Two non-crossing open polylines sharing endpoints (0,0)-(100,0) AND the exact same quantized midpoint cell (50, 30),
    // but completely different 25% & 75% paths enclosing a clean non-self-intersecting crescent!
    const outerArch: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [pt(0, 0), pt(10, 30), pt(90, 30), pt(100, 0)],
    };
    const innerArch: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [pt(0, 0), pt(48, 29.98), pt(52, 29.98), pt(100, 0)],
    };
    doc.entities.push(outerArch, innerArch);

    const ext = extractNestableParts(doc, [outerArch.id, innerArch.id], { autoChainOpenContours: true });
    expect(ext.parts).toHaveLength(1);
    expect(ext.parts[0].grossArea).toBeGreaterThan(1000);
  });

  // ============================================================================
  // Council Round 3 Regression Suite (Weighted NURBS Convex-Hull Bound,
  // 5° Preset Timeout Interlocking, Bidirectional Hausdorff Dedupe & Hole Verts,
  // 40k Vertically-Subdivided Rectangle 2D Spatial-Grid Self-Intersection)
  // ============================================================================

  it('Council R3-1: weighted rational NURBS spline with extreme spike weight NEVER crosses sheet bounds in dense eval or G-code', () => {
    const doc = createBlankDocument('WeightedNurbs', 'mm');
    const nurbs: SplineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 3,
      closed: true,
      points: [
        pt(0, 0),
        pt(50, -45),
        pt(100, 0),
        pt(100, 80),
        pt(50, 100),
        pt(0, 80),
      ],
      weights: [1, 250, 1, 1, 1, 1],
    };
    doc.entities.push(nurbs);

    const res = nestParts2D(doc, [nurbs.id], {
      sheetWidth: 250,
      sheetHeight: 250,
      spacing: 0,
      sheetMargin: 0,
    });
    expect(res.placedCount).toBe(1);
    const emitted = res.addedEntities.find((e): e is SplineEntity => e.type === 'spline')!;
    const ultraDense = sampleSplineEntity(emitted, 128);
    for (const p of ultraDense) {
      expect(p.x).toBeGreaterThanOrEqual(-1e-3);
      expect(p.x).toBeLessThanOrEqual(250 + 1e-3);
      expect(p.y).toBeGreaterThanOrEqual(-1e-3);
      expect(p.y).toBeLessThanOrEqual(250 + 1e-3);
    }

    const built = buildSheetLocalExportDocument(doc, res, 0, { includeFrames: false, includeLabels: false })!;
    const gc = exportDocumentToGcode(built.exportDoc, built.partEntityIds, {
      cutDepth: 2,
      stepDown: 2,
      feedRate: 600,
      holdingTabs: 0,
      leadInLength: 0,
      units: 'mm',
    });
    expect(gc.error).toBeUndefined();
    for (const m of gc.gcode.matchAll(/G[01] X(-?[\d.]+) Y(-?[\d.]+)/g)) {
      const gx = Number(m[1]);
      const gy = Number(m[2]);
      expect(gx).toBeGreaterThanOrEqual(-1e-3);
      expect(gx).toBeLessThanOrEqual(250 + 1e-3);
      expect(gy).toBeGreaterThanOrEqual(-1e-3);
      expect(gy).toBeLessThanOrEqual(250 + 1e-3);
    }
  });

  it('Council R3-2: 500 right triangles with 5° (72-angle) preset under tight budget still interlock into ~250 sheets (NOT 500)', () => {
    const doc = createBlankDocument('Tri500FiveDeg', 'mm');
    const tri: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(100, 0), pt(0, 100)],
    };
    doc.entities.push(tri);
    const angles5 = Array.from({ length: 72 }, (_, i) => i * 5);

    const res = nestParts2D(doc, [tri.id], {
      sheetWidth: 120,
      sheetHeight: 120,
      spacing: 5,
      sheetMargin: 5,
      allowedRotationsDeg: angles5,
      quality: 'balanced',
      timeBudgetMs: 250,
      quantities: { [tri.id]: 500 },
    });
    expect(res.placedCount).toBe(500);
    expect(res.sheetsUsed).toBeLessThanOrEqual(265);
  });

  it('Council R3-3: exact Hausdorff edge dedupe preserves distinct curves sharing 25/50/75% points AND square with triangular hole retains distinct rotations', () => {
    // 1. Two open polylines sharing endpoints (0,0)-(100,0) AND identical 25/50/75% points, differing at 12.5%/62.5%!
    const doc = createBlankDocument('ExactHausdorff', 'mm');
    const polyA: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [
        pt(0, 0),
        pt(12.5, 25),
        pt(25, 10),
        pt(50, 10),
        pt(62.5, 25),
        pt(75, 10),
        pt(100, 0),
      ],
    };
    const polyB: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [
        pt(0, 0),
        pt(12.5, 5),
        pt(25, 10),
        pt(50, 10),
        pt(62.5, 5),
        pt(75, 10),
        pt(100, 0),
      ],
    };
    // Make non-touching pair sharing exact 25%, 50%, 75% fractional vertices at (25,10),(50,10),(75,10) shifted slightly by 0.01?
    // Even cleaner: two 9-vertex arches where vertices 2,4,6 coincide within tol at (25,10.02)/(50,10.02)/(75,10.02) without touching:
    const archHi: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [pt(0, 0), pt(12.5, 35), pt(25, 10.02), pt(37.5, 35), pt(50, 10.02), pt(62.5, 35), pt(75, 10.02), pt(87.5, 35), pt(100, 0)],
    };
    const archLo: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [pt(0, 0), pt(12.5, 5), pt(25, 9.99), pt(37.5, 5), pt(50, 9.99), pt(62.5, 5), pt(75, 9.99), pt(87.5, 5), pt(100, 0)],
    };
    doc.entities.push(polyA, polyB, archHi, archLo);
    const ext = extractNestableParts(doc, [archHi.id, archLo.id], { autoChainOpenContours: true });
    expect(ext.parts).toHaveLength(1);
    expect(ext.parts[0].grossArea).toBeGreaterThan(1000);

    // 2. Square (100x100) with a centered right-triangle hole (bbox 20..80 x 20..80):
    // When allowed rotations are [180, 0, 90, 270] vs [0, 90, 180, 270], the hole vertices are genuinely different
    // at every rotation (even though the hole bbox is identical in all 4!), so ALL 4 rotations are preserved.
    // Putting 180° first proves 180° is NOT falsely collapsed onto 0°, allowing the grain-locked guest triangle to nest inside!
    const docHole = createBlankDocument('SquareTriHole', 'mm');
    const sq = makeRect(docHole, 0, 0, 100, 100);
    const triHole: PolylineEntity = {
      ...makeBaseProps(docHole),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(20, 20), pt(80, 20), pt(20, 80)],
    };
    const guestTri: PolylineEntity = {
      ...makeBaseProps(docHole),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(200, 36), pt(236, 36), pt(236, 0)],
    };
    docHole.entities.push(sq, triHole, guestTri);
    const resHole = nestParts2D(docHole, [sq.id, triHole.id, guestTri.id], {
      sheetWidth: 110,
      sheetHeight: 110,
      spacing: 2,
      sheetMargin: 2,
      allowPartInHole: true,
      allowedRotationsDeg: [180, 0, 90, 270],
      partRotationsDeg: { [guestTri.id]: [0] },
    });
    expect(resHole.sheetsUsed).toBe(1);
    expect(resHole.placedCount).toBe(2);
    expect(resHole.placements.find((p) => p.partId === sq.id)?.rotationDeg).toBe(180);
    expect(resHole.placements.some((p) => p.nestedInHole)).toBe(true);
  });

  it('Council R3-4: 40,000-vertex vertically subdivided rectangle extracts in near-linear O(N) time via 2D spatial grid', () => {
    const build = (vertexCount: number) => {
      const doc = createBlankDocument('VertSubdiv40k', 'mm');
      const verts: Point2D[] = [];
      const perSide = vertexCount / 2;
      // Left vertical edge subdivided into tiny segments all at x=0!
      for (let i = 0; i < perSide; i++) verts.push(pt(0, (i / perSide) * 100));
      // Right vertical edge subdivided into tiny segments all at x=100!
      for (let i = 0; i < perSide; i++) verts.push(pt(100, 100 - (i / perSide) * 100));
      const poly: PolylineEntity = {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'polyline',
        closed: true,
        vertices: verts,
      };
      doc.entities.push(poly);
      return { doc, ids: [poly.id] };
    };
    // Previously quadratic on the X-sweep (770ms+ at 40,000 vertices); the 2D spatial grid is near-linear.
    expectExtractGrowth('R3-4 subdivided rectangle', [10_000, 40_000], build, (ext) => expect(ext.parts).toHaveLength(1));
  });

  // ============================================================================
  // Council Round 4 Regression Suite (DXF Rational Circle Tight Pad, Concave
  // Extreme-Weight NURBS Zero-Overlap, Synchronized Arc-Length Edge Dedupe,
  // Cyclic Ordered Ring Fingerprints, -45° Triangle Timeout Orientation,
  // and 24k-Vertex Long-Fin Comb Sweep)
  // ============================================================================

  it('Council R4-1a: standard DXF rational circle NURBS (w=√2/2) keeps tight <1mm padding and packs densely (>=80 on 1000x1000)', () => {
    const doc = createBlankDocument('DxfRationalCircle', 'mm');
    const r = 50;
    const w = Math.SQRT1_2;
    const nurbsCircle: SplineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [
        pt(r, 0),
        pt(r, r),
        pt(0, r),
        pt(-r, r),
        pt(-r, 0),
        pt(-r, -r),
        pt(0, -r),
        pt(r, -r),
      ],
      weights: [1, w, 1, w, 1, w, 1, w],
    };
    doc.entities.push(nurbsCircle);

    const ext = extractNestableParts(doc, [nurbsCircle.id]);
    expect(ext.parts).toHaveLength(1);
    expect(ext.parts[0].curvePad).toBeLessThan(1.0);

    const res = nestParts2D(doc, [nurbsCircle.id], {
      sheetWidth: 1000,
      sheetHeight: 1000,
      spacing: 0,
      sheetMargin: 0,
      allowedRotationsDeg: [0],
      quantities: { [nurbsCircle.id]: 90 },
    });
    const sheet0Placements = res.placements.filter((pl) => pl.sheetIndex === 0);
    expect(sheet0Placements.length).toBeGreaterThanOrEqual(80);
    // Verify zero sheet-edge overrun on ultra-dense emitted splines
    const sheet0Ids = new Set(sheet0Placements.flatMap((pl) => pl.placedEntityIds));
    const sheet0Splines = res.addedEntities.filter(
      (e): e is SplineEntity => e.type === 'spline' && sheet0Ids.has(e.id),
    );
    for (const sp of sheet0Splines.slice(0, 12)) {
      for (const p of sampleSplineEntity(sp, 64)) {
        expect(p.x).toBeGreaterThanOrEqual(-1e-3);
        expect(p.x).toBeLessThanOrEqual(1000 + 1e-3);
        expect(p.y).toBeGreaterThanOrEqual(-1e-3);
        expect(p.y).toBeLessThanOrEqual(1000 + 1e-3);
      }
    }
  });

  it('Council R4-1b: concave quadratic NURBS with extreme weights [1, 1e4, 1e9] has ZERO overlap with packed rectangles and ZERO sheet overrun', () => {
    const doc = createBlankDocument('ConcaveExtremeNurbs', 'mm');
    // Concave closed quadratic NURBS where huge weight difference pulls curve tightly along concave control hull
    const concaveNurbs: SplineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [
        pt(0, 0),
        pt(50, 20),
        pt(100, 0),
        pt(100, 80),
        pt(50, 80),
        pt(0, 80),
      ],
      weights: [1, 10000, 1000000000, 1, 1, 1],
    };
    const r1 = makeRect(doc, 200, 0, 28, 12);
    const r2 = makeRect(doc, 240, 0, 20, 14);
    const r3 = makeRect(doc, 270, 0, 18, 18);
    doc.entities.push(concaveNurbs, r1, r2, r3);

    const res = nestParts2D(doc, [concaveNurbs.id, r1.id, r2.id, r3.id], {
      sheetWidth: 160,
      sheetHeight: 160,
      spacing: 0,
      sheetMargin: 0,
      allowedRotationsDeg: [0, 90, 180, 270],
    });
    expect(res.placedCount).toBe(4);
    expect(res.sheetsUsed).toBe(1);

    const emittedSpline = res.addedEntities.find((e): e is SplineEntity => e.type === 'spline')!;
    const emittedRects = res.addedEntities.filter(
      (e): e is PolylineEntity => e.type === 'polyline' && e.layer !== 'DEFPOINTS',
    );
    expect(emittedRects).toHaveLength(3);

    const ultraDense = sampleSplineEntity(emittedSpline, 256);
    for (const p of ultraDense) {
      expect(p.x).toBeGreaterThanOrEqual(-1e-3);
      expect(p.x).toBeLessThanOrEqual(160 + 1e-3);
      expect(p.y).toBeGreaterThanOrEqual(-1e-3);
      expect(p.y).toBeLessThanOrEqual(160 + 1e-3);
      for (const rect of emittedRects) {
        const rv = rect.vertices.map((v) => pt(v.x, v.y));
        // Point must NEVER penetrate inside any emitted rectangle!
        if (pointInPolygon(p, rv)) {
          // Only allow exact boundary touch within 1e-3mm tolerance
          let minEdgeDist = Infinity;
          for (let k = 0; k < rv.length; k++) {
            const d = distPointToSegment(p, rv[k], rv[(k + 1) % rv.length]);
            if (d < minEdgeDist) minEdgeDist = d;
          }
          expect(minEdgeDist).toBeLessThan(1e-2);
        }
      }
    }
  });

  it('Council R4-2a: synchronized arc-length edge dedupe preserves valid contour whose vertices all lie on sibling segments while interiors diverge', () => {
    const doc = createBlankDocument('VertexOnSiblingSegment', 'mm');
    // Poly A has a wide 2mm belly at (50, 2) via intermediate vertices, while Poly B is a 2-point chord (0,0)-(100,0)
    // whose vertices (0,0) and (100,0) BOTH lie strictly on Poly A (dist = 0), and add an extra interior vertex on A's edge?
    // Even sharper: Poly A = (0,0) -> (50, 2) -> (100, 0), Poly B = (0,0) -> (100, 0), plus a third variant where every
    // vertex of A lies on B's segments while B's vertex diverges, or two polylines sharing endpoints with offset midpoints:
    const polyA: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [pt(0, 0), pt(100, 0)],
    };
    const polyB: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [pt(0, 0), pt(25, 0.01), pt(50, 2.0), pt(75, 0.01), pt(100, 0)],
    };
    // And a symmetric case where EVERY vertex of A lies within 0.01mm of B's segments AND every vertex of B lies within
    // 0.01mm of A's segments, EXCEPT A visits (0,0)->(50,2)->(50,0)->(100,0) vs (0,0)->(50,0)->(50,2)->(100,0)!
    // Better non-crossing case: A = (0,0)->(0,10)->(100,10)->(100,0) (vertices on outer rect) vs B = (0,0)->(100,0)
    // Wait: test GPT's exact case where every vertex of poly1 is within tol of poly2's segments & vice versa (two distinct diagonals)!
    const edge1: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [pt(0, 0), pt(50, 2), pt(100, 0)],
    };
    const edge2: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [pt(0, 0), pt(100, 0)],
    };
    doc.entities.push(polyA, polyB, edge1, edge2);

    const ext1 = extractNestableParts(doc, [polyA.id, polyB.id], { autoChainOpenContours: true });
    expect(ext1.parts).toHaveLength(1);
    expect(ext1.parts[0].grossArea).toBeGreaterThan(40);

    const ext2 = extractNestableParts(doc, [edge1.id, edge2.id], { autoChainOpenContours: true });
    expect(ext2.parts).toHaveLength(1);
    expect(ext2.parts[0].grossArea).toBeCloseTo(100, 1);

    // Also test non-crossing open polylines where EVERY vertex of C lies within 0.02mm of D's segments AND vice versa,
    // yet segment midpoints diverge by ~2mm!
    const docSubtle = createBlankDocument('MidpointDiverge', 'mm');
    const cPoly: PolylineEntity = {
      ...makeBaseProps(docSubtle),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [pt(0, 0), pt(25, 2.0), pt(75, 2.0), pt(100, 0)],
    };
    const dPoly: PolylineEntity = {
      ...makeBaseProps(docSubtle),
      id: createId(),
      type: 'polyline',
      closed: false,
      vertices: [pt(0, 0), pt(25, 1.98), pt(50, 0.0), pt(75, 1.98), pt(100, 0)],
    };
    docSubtle.entities.push(cPoly, dPoly);
    const extSubtle = extractNestableParts(docSubtle, [cPoly.id, dPoly.id], { autoChainOpenContours: true });
    expect(extSubtle.parts).toHaveLength(1);
    expect(extSubtle.parts[0].grossArea).toBeGreaterThan(40);
  });

  it('Council R4-2b: cyclic ordered ring fingerprint distinguishes polygons with identical sorted vertex sets at 0° vs 180°', () => {
    const doc = createBlankDocument('IdenticalVertexSet', 'mm');
    // Larger base plate with upward V-tooth (bbox 50x42, area 1524) is placed FIRST at 0° (y = 1..43).
    const pegPlate: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(50, 0), pt(50, 24), pt(43, 24), pt(25, 42), pt(7, 24), pt(0, 24)],
    };
    // Quarter-notched 40x40 square (area 1200) whose 5 vertices {(0,0),(40,0),(40,40),(20,20),(0,40)} are IDENTICAL
    // as an unordered set at 0°, 90°, 180°, 270°! Placed SECOND on a 54x68 sheet, it CANNOT fit at 0° (notch faces UP)
    // and MUST rotate to 180° (notch faces DOWN) to interlock over pegPlate's upward V-tooth!
    const notched: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(100, 0), pt(140, 0), pt(140, 40), pt(120, 20), pt(100, 40)],
    };
    doc.entities.push(pegPlate, notched);

    const res = nestParts2D(doc, [pegPlate.id, notched.id], {
      sheetWidth: 54,
      sheetHeight: 68,
      spacing: 1,
      sheetMargin: 1,
      allowedRotationsDeg: [0, 90, 180, 270],
      partRotationsDeg: { [pegPlate.id]: [0] },
    });
    expect(res.sheetsUsed).toBe(1);
    expect(res.placedCount).toBe(2);
    expect(res.placements.find((p) => p.partId === notched.id)?.rotationDeg).toBe(180);
    assertSheetInvariants(res, 54, 68, 1, 1);
  });

  it('Council R4-3: -45°-drawn right triangles under 5° preset with forced timeout still interlock 2 per sheet via 45°/225°', () => {
    const doc = createBlankDocument('TiltedTri5Deg', 'mm');
    // 100x100 right triangle drawn pre-rotated by -45° so its axis-aligned minimum bbox occurs at +45° and +225°!
    const s = Math.SQRT1_2;
    const rotNeg45 = (x: number, y: number) => pt(x * s + y * s, -x * s + y * s);
    const tri: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [rotNeg45(0, 0), rotNeg45(100, 0), rotNeg45(0, 100)],
    };
    doc.entities.push(tri);
    const angles5 = Array.from({ length: 72 }, (_, i) => i * 5);

    const res = nestParts2D(doc, [tri.id], {
      sheetWidth: 120,
      sheetHeight: 120,
      spacing: 5,
      sheetMargin: 5,
      allowedRotationsDeg: angles5,
      timeBudgetMs: 1, // Force immediate fast-fallback path!
      quantities: { [tri.id]: 4 },
    });
    expect(res.placedCount).toBe(4);
    expect(res.sheetsUsed).toBe(2);
    assertSheetInvariants(res, 120, 120, 5, 5);
  });

  it('Council R4-4: 24,000-vertex comb contour with thousands of long vertical teeth extracts fast via narrow-axis sweep', () => {
    const build = (teeth: number) => {
      const doc = createBlankDocument('Comb24k', 'mm');
      const verts: Point2D[] = [pt(0, 0)];
      // 6000 teeth * 4 verts = 24,000 vertices + 2 base corners
      const pitch = 200 / teeth;
      for (let i = 0; i < teeth; i++) {
        const x0 = i * pitch;
        const x1 = x0 + pitch * 0.45;
        const x2 = x0 + pitch * 0.55;
        const x3 = (i + 1) * pitch;
        verts.push(pt(x0, 100), pt(x1, 100), pt(x2, 10), pt(x3, 10));
      }
      verts.push(pt(200, 0));

      const comb: PolylineEntity = {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'polyline',
        closed: true,
        vertices: verts,
      };
      doc.entities.push(comb);
      return { doc, ids: [comb.id] };
    };
    expectExtractGrowth('R4-4 long-tooth comb', [1_500, 6_000], build, (ext) => expect(ext.parts).toHaveLength(1));
  });

  // ============================================================================
  // Council Round 5 Regression Suite (Self-Crossing NURBS Rejection, True-Contour
  // Parent-Hole Ownership, 2000-CP Extreme NURBS Speed, 48k Vertical & Horizontal
  // Comb O(N log N) Shamos-Hoey Timing, and 9-CP Clamped-Knot DXF Rational Circle)
  // ============================================================================

  it('Council R5-1: self-crossing extreme-weight NURBS is rejected during extraction (never hidden by collision hull)', () => {
    const doc = createBlankDocument('SelfCrossingNurbs', 'mm');
    const bowtieNurbs: SplineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [pt(0, 0), pt(120, 100), pt(0, 100), pt(100, 20)],
      weights: [1, 16, 16, 1],
    };
    doc.entities.push(bowtieNurbs);

    const ext = extractNestableParts(doc, [bowtieNurbs.id]);
    expect(ext.parts).toHaveLength(0);
    expect(ext.skipped.some((s) => s.reason.toLowerCase().includes('self-intersect'))).toBe(true);
  });

  it('Council R5-2: extreme-weight NURBS collision hull preserves true parent-hole ownership in both directions', () => {
    // (a) Separate 2x2 rect sitting in the concave recess of an extreme-weight spline stays a SEPARATE part (2 parts total!)
    const docRecess = createBlankDocument('RecessSeparatePart', 'mm');
    const concaveNurbs: SplineEntity = {
      ...makeBaseProps(docRecess),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [pt(0, 0), pt(50, 20), pt(100, 0), pt(100, 80), pt(50, 80), pt(0, 80)],
      weights: [1, 10000, 1000000000, 1, 1, 1],
    };
    const recessRect = makeRect(docRecess, 15, 15, 2, 2);
    docRecess.entities.push(concaveNurbs, recessRect);

    const extRecess = extractNestableParts(docRecess, [concaveNurbs.id, recessRect.id], { groupHoles: true });
    expect(extRecess.parts).toHaveLength(2);
    expect(extRecess.parts.every((p) => p.holes.length === 0)).toBe(true);

    // (b) Extreme-weight NURBS hole whose curve stays strictly inside 100x100 plate while one light CP sits at x=130
    // MUST remain grouped as 1 part with 1 hole (NOT split into 2 separate parts!)
    const docHole = createBlankDocument('ExtremeNurbsHole', 'mm');
    const plate = makeRect(docHole, 0, 0, 100, 100);
    const nurbsHole: SplineEntity = {
      ...makeBaseProps(docHole),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [pt(20, 20), pt(70, 20), pt(130, 50), pt(70, 80), pt(20, 80)],
      weights: [1000, 1000, 1, 1000, 1000],
    };
    docHole.entities.push(plate, nurbsHole);

    const extHole = extractNestableParts(docHole, [plate.id, nurbsHole.id], { groupHoles: true });
    expect(extHole.parts).toHaveLength(1);
    expect(extHole.parts[0].holes).toHaveLength(1);
  });

  it('Council R5-3: 2,000-control-point extreme-weight closed clamped NURBS extracts quickly without freezing', () => {
    const build = (n: number) => {
      const doc = createBlankDocument('HugeWeightedNurbs', 'mm');
      const pts: Point2D[] = [];
      const weights: number[] = [];
      for (let i = 0; i < n; i++) {
        const a = (i * Math.PI * 2) / (n - 1);
        const r = 100 + (i % 2 === 0 ? 5 : -5);
        pts.push(pt(Math.cos(a) * r, Math.sin(a) * r));
        weights.push(i % 2 === 0 ? 20 : 1);
      }
      pts[n - 1] = { ...pts[0] };
      const p = 3;
      const knots: number[] = [];
      for (let i = 0; i <= p; i++) knots.push(0);
      const interior = n - p;
      for (let i = 1; i < interior; i++) knots.push(i / interior);
      for (let i = 0; i <= p; i++) knots.push(1);

      const hugeNurbs: SplineEntity = {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'spline',
        mode: 'cv',
        degree: p,
        closed: true,
        points: pts,
        weights,
        knots,
      };
      doc.entities.push(hugeNurbs);
      return { doc, ids: [hugeNurbs.id] };
    };
    // "Freezing" was a sample count that grew with the square of the control points; 500 -> 2,000 must stay near-linear.
    expectExtractGrowth('R5-3 extreme-weight NURBS', [500, 2_000], build, (ext) => expect(ext.parts).toHaveLength(1));
  });

  it('Council R5-4: 48,002-vertex vertical & transposed horizontal combs extract in O(N log N) and catch injected crossings', () => {
    const makeComb = (doc: CadDocument, teeth: number, transpose: boolean, injectCrossing: boolean): PolylineEntity => {
      const verts: Point2D[] = [transpose ? pt(0, 0) : pt(0, 0)];
      const pitch = 200 / teeth;
      for (let i = 0; i < teeth; i++) {
        const x0 = i * pitch;
        const x1 = x0 + pitch * 0.45;
        const x2 = x0 + pitch * 0.55;
        const x3 = (i + 1) * pitch;
        const pts4 =
          injectCrossing && i === Math.floor(teeth / 2)
            ? [pt(x0, 100), pt(x1 + pitch * 2.5, 100), pt(x2, 10), pt(x3, 10)]
            : [pt(x0, 100), pt(x1, 100), pt(x2, 10), pt(x3, 10)];
        for (const p of pts4) {
          verts.push(transpose ? pt(p.y, p.x) : p);
        }
      }
      verts.push(transpose ? pt(0, 200) : pt(200, 0));
      return {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'polyline',
        closed: true,
        vertices: verts,
      };
    };

    for (const transpose of [false, true]) {
      const build = (teeth: number) => {
        const doc = createBlankDocument(transpose ? 'Comb48kHoriz' : 'Comb48kVert', 'mm');
        const comb = makeComb(doc, teeth, transpose, false);
        doc.entities.push(comb);
        return { doc, ids: [comb.id] };
      };
      const label = `R5-4 ${transpose ? 'horizontal' : 'vertical'} comb`;
      expectExtractGrowth(label, [3_000, 12_000], build, (ext) => expect(ext.parts).toHaveLength(1));
    }

    const docBad = createBlankDocument('Comb48kCross', 'mm');
    const combBad = makeComb(docBad, 12000, false, true);
    docBad.entities.push(combBad);
    const extBad = extractNestableParts(docBad, [combBad.id]);
    expect(extBad.parts).toHaveLength(0);
    expect(extBad.skipped.some((s) => s.reason.toLowerCase().includes('self-intersect'))).toBe(true);
  });

  it('Council R5-5: 9-CP clamped-knot DXF rational circle keeps tight <0.5mm pad both as part and as host hole', () => {
    const doc = createBlankDocument('DxfKnottedCircle', 'mm');
    const r = 50;
    const w = Math.SQRT1_2;
    const dxfCircle: SplineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [
        pt(r, 0),
        pt(r, r),
        pt(0, r),
        pt(-r, r),
        pt(-r, 0),
        pt(-r, -r),
        pt(0, -r),
        pt(r, -r),
        pt(r, 0),
      ],
      weights: [1, w, 1, w, 1, w, 1, w, 1],
      knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    };
    const outerPlate = makeRect(doc, -60, -60, 120, 120);
    const guestSquare = makeRect(doc, 200, 0, 68, 68);
    doc.entities.push(outerPlate, dxfCircle, guestSquare);

    const ext = extractNestableParts(doc, [outerPlate.id, dxfCircle.id, guestSquare.id]);
    expect(ext.parts).toHaveLength(2);
    const platePart = ext.parts.find((p) => p.holes.length === 1)!;
    expect(platePart.holes[0].curvePad).toBeLessThan(0.5);

    const res = nestParts2D(doc, [outerPlate.id, dxfCircle.id, guestSquare.id], {
      sheetWidth: 130,
      sheetHeight: 130,
      spacing: 0.5,
      sheetMargin: 2,
      allowPartInHole: true,
      allowedRotationsDeg: [0, 45, 90, 135],
    });
    expect(res.sheetsUsed).toBe(1);
    expect(res.placedCount).toBe(2);
    expect(res.placements.some((p) => p.nestedInHole)).toBe(true);
  });

  // ============================================================================
  // Council Round 6 Regression Suite (Adaptive NURBS Self-Crossing Detection,
  // Rotated NURBS Hole Plate-Protrusion Guard, Tight Light-CP Hole Nesting,
  // and 48k Sub-Nanometer Drifting Vertical-Edge O(V log V) Sweep)
  // ============================================================================

  it('Council R6-1: adaptive NURBS sampling catches fine-scale self-crossing missed by 65 coarse points', () => {
    const doc = createBlankDocument('FineCrossingNurbs', 'mm');
    const crossingNurbs: SplineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [pt(80, 45), pt(50, 55), pt(60, 50), pt(90, 90), pt(60, 55)],
      weights: [10000, 100, 1, 100, 100],
    };
    doc.entities.push(crossingNurbs);

    const ext = extractNestableParts(doc, [crossingNurbs.id]);
    expect(ext.parts).toHaveLength(0);
    expect(ext.skipped.some((s) => s.reason.toLowerCase().includes('self-intersect'))).toBe(true);
  });

  it('Council R6-2: rotated extreme-weight NURBS protruding past parent plate is NOT grouped as hole, while true interior light-CP hole nests parts tightly', () => {
    // (a) 112°-rotated concave [1, 1e4, 1e9, 1, 1, 1] spline whose coarse points stay left of x=-36.87
    // while true NURBS curve pokes 0.2175mm past x=-36.87 MUST NOT be grouped as a hole!
    const docRot = createBlankDocument('RotatedProtrudingHole', 'mm');
    const rad = (112 * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rot112 = (x: number, y: number) => pt(x * cos - y * sin, x * sin + y * cos);
    const rotSpline: SplineEntity = {
      ...makeBaseProps(docRot),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [
        rot112(0, 0),
        rot112(50, 20),
        rot112(100, 0),
        rot112(100, 80),
        rot112(50, 80),
        rot112(0, 80),
      ],
      weights: [1, 10000, 1000000000, 1, 1, 1],
    };
    // Plate with right edge at x = -36.87 enclosing the coarse points (minX ~ -113, maxY ~ 95, minY ~ -32)
    const plate = makeRect(docRot, -150, -60, -36.87 - -150, 190);
    docRot.entities.push(plate, rotSpline);

    const extRot = extractNestableParts(docRot, [plate.id, rotSpline.id], { groupHoles: true });
    expect(extRot.parts).toHaveLength(2);
    expect(extRot.parts.every((p) => p.holes.length === 0)).toBe(true);

    // (b) True interior NURBS hole with light outside CP at x=130 keeps tight padding (<2mm) and accepts a 15x15 guest!
    const docLight = createBlankDocument('LightCpUsableHole', 'mm');
    const hostPlate = makeRect(docLight, 0, 0, 100, 100);
    const nurbsHole: SplineEntity = {
      ...makeBaseProps(docLight),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [pt(20, 20), pt(70, 20), pt(130, 50), pt(70, 80), pt(20, 80)],
      weights: [1000, 1000, 1, 1000, 1000],
    };
    const guest = makeRect(docLight, 150, 0, 15, 15);
    docLight.entities.push(hostPlate, nurbsHole, guest);

    const extLight = extractNestableParts(docLight, [hostPlate.id, nurbsHole.id, guest.id], { groupHoles: true });
    expect(extLight.parts).toHaveLength(2);
    const hostPart = extLight.parts.find((p) => p.holes.length === 1)!;
    expect(hostPart.holes[0].curvePad).toBeLessThan(2.0);

    const resLight = nestParts2D(docLight, [hostPlate.id, nurbsHole.id, guest.id], {
      sheetWidth: 110,
      sheetHeight: 110,
      spacing: 2,
      sheetMargin: 2,
      allowPartInHole: true,
    });
    expect(resLight.sheetsUsed).toBe(1);
    expect(resLight.placedCount).toBe(2);
    expect(resLight.placements.some((p) => p.nestedInHole)).toBe(true);
  });

  it('Council R6-3: 48,002-vertex rectangle with sub-nanometer drifting vertical left edge extracts in O(V log V)', () => {
    const build = (segs: number) => {
      const doc = createBlankDocument('DriftingVert48k', 'mm');
      const verts: Point2D[] = [];
      // Left edge subdivided into segments descending in Y while X drifts monotonically by 9e-10 mm total!
      for (let i = 0; i <= segs; i++) {
        verts.push(pt((9e-10 * i) / segs, 200 - (200 * i) / segs));
      }
      verts.push(pt(100, 0), pt(100, 200));

      const rect: PolylineEntity = {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'polyline',
        closed: true,
        vertices: verts,
      };
      doc.entities.push(rect);
      return { doc, ids: [rect.id] };
    };
    expectExtractGrowth('R6-3 drifting left edge', [12_000, 48_000], build, (ext) => expect(ext.parts).toHaveLength(1));
  });

  // ============================================================================
  // Council Round 7 Regression Suite (Certified Rational Bézier / de Casteljau
  // Peak Capture, Analytical Circle Hole Containment, and 60-CP Non-Uniform
  // Knotted Spline Full-Scan Deviation)
  // ============================================================================

  it('Council R7-1: certified rational de Casteljau catches [1,100,1e9] excursion for both self-crossing and plate-edge hole containment', () => {
    // (a) Clamped quadratic NURBS whose first span (0,0)-(400,300)-(1,0) with weights [1,100,1e9] peaks at (1.855, 0.946),
    // closed across y = 0.3 so the peak crosses the closing edge TWICE -> MUST be rejected as self-intersecting!
    const docCross = createBlankDocument('NurbsExcursionCross', 'mm');
    const crossSpline: SplineEntity = {
      ...makeBaseProps(docCross),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [pt(0, 0), pt(400, 300), pt(1, 0), pt(1, 0.3), pt(0, 0.3), pt(0, 0)],
      weights: [1, 100, 1e9, 1, 1, 1],
      knots: [0, 0, 0, 1, 1, 2, 3, 4, 4],
    };
    docCross.entities.push(crossSpline);
    const extCross = extractNestableParts(docCross, [crossSpline.id]);
    expect(extCross.parts).toHaveLength(0);
    expect(extCross.skipped.some((s) => s.reason.toLowerCase().includes('self-intersect'))).toBe(true);

    // (b) Clean non-crossing closure below y=0 whose [1,100,1e9] span reaches x=1.855 -> MUST NOT be grouped as a hole
    // inside a plate whose right edge sits at x = 1.4!
    const docHole = createBlankDocument('NurbsExcursionHole', 'mm');
    const cleanSpline: SplineEntity = {
      ...makeBaseProps(docHole),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [pt(0, 0), pt(400, 300), pt(1, 0), pt(1, -1), pt(0, -1), pt(0, 0)],
      weights: [1, 100, 1e9, 1, 1, 1],
      knots: [0, 0, 0, 1, 1, 2, 3, 4, 4],
    };
    const plate = makeRect(docHole, -1, -2, 2.4, 5); // x in [-1, 1.4], y in [-2, 3]
    docHole.entities.push(plate, cleanSpline);
    const extHole = extractNestableParts(docHole, [plate.id, cleanSpline.id], { groupHoles: true });
    expect(extHole.parts).toHaveLength(2);
    expect(extHole.parts.every((p) => p.holes.length === 0)).toBe(true);
  });

  it('Council R7-2: analytical circle containment rejects R=50 circle crossing a plate edge at 49.975mm between sample directions', () => {
    const makeRotatedPlate = (doc: CadDocument, halfDist: number): PolylineEntity => {
      // Rotate square by half a 64-gon sector (pi/64 = 2.8125°) so its closest edge sits midway between circle sample rays!
      const theta = Math.PI / 64;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      const rot = (x: number, y: number) => pt(x * cos - y * sin, x * sin + y * cos);
      return {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'polyline',
        closed: true,
        vertices: [
          rot(-80, -80),
          rot(halfDist, -80),
          rot(halfDist, 80),
          rot(-80, 80),
        ],
      };
    };

    // Edge at 49.975mm (< R=50): circle protrudes by 0.025mm -> MUST stay 2 separate parts!
    const docOut = createBlankDocument('CircleCrossPlate', 'mm');
    const plateOut = makeRotatedPlate(docOut, 49.975);
    const circleOut = makeCircle(docOut, 0, 0, 50);
    docOut.entities.push(plateOut, circleOut);
    const extOut = extractNestableParts(docOut, [plateOut.id, circleOut.id], { groupHoles: true });
    expect(extOut.parts).toHaveLength(2);
    expect(extOut.parts.every((p) => p.holes.length === 0)).toBe(true);

    // Edge at 50.02mm (> R=50): circle is genuinely strictly inside -> grouped cleanly as 1 part with 1 hole!
    const docIn = createBlankDocument('CircleInsidePlate', 'mm');
    const plateIn = makeRotatedPlate(docIn, 50.02);
    const circleIn = makeCircle(docIn, 0, 0, 50);
    docIn.entities.push(plateIn, circleIn);
    const extIn = extractNestableParts(docIn, [plateIn.id, circleIn.id], { groupHoles: true });
    expect(extIn.parts).toHaveLength(1);
    expect(extIn.parts[0].holes).toHaveLength(1);
  });

  it('Council R7-3: 60-CP non-uniform-span knotted B-spline keeps tight <1mm padding (no index desync) and nests on 150x150 sheet', () => {
    const doc = createBlankDocument('NonUniform60Cp', 'mm');
    // 60 control points: 55 tightly spaced along the flat bottom (0..100, y=0) + 4 forming a 100mm tall upper arch + closing point
    const pts: Point2D[] = [];
    for (let i = 0; i <= 54; i++) {
      pts.push(pt((100 * i) / 54, 0));
    }
    pts.push(pt(100, 50), pt(100, 100), pt(0, 100), pt(0, 50), pt(0, 0));
    const n = pts.length; // 60
    const p = 2;
    const knots: number[] = [0, 0, 0];
    const interior = n - p;
    for (let i = 1; i < interior; i++) knots.push(i / interior);
    knots.push(1, 1, 1);

    const spline60: SplineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: p,
      closed: true,
      points: pts,
      knots,
    };
    doc.entities.push(spline60);

    const ext = extractNestableParts(doc, [spline60.id]);
    expect(ext.parts).toHaveLength(1);
    // Exact 4-seg/span chord sagitta on the 100mm arch is ~0.86mm (1.35x ~= 1.16mm), NOT 148mm from index desync!
    expect(ext.parts[0].curvePad).toBeLessThan(2.0);

    const res = nestParts2D(doc, [spline60.id], {
      sheetWidth: 150,
      sheetHeight: 150,
      spacing: 5,
      sheetMargin: 5,
    });
    expect(res.placedCount).toBe(1);
    expect(res.sheetsUsed).toBe(1);
  });

  // ============================================================================
  // Council Round 8 Regression Suite (w=1e16 Cancellation-Free Blossom,
  // 1000x0.008 High-Aspect Near-Touch Self-Crossing, and 76-CP / 300-CP
  // Extreme-Weight NURBS Parent-Hole Containment)
  // ============================================================================

  it('Council R8-1: w=1e16 quadratic span does NOT cancel to 0 at alpha=1 and is NOT falsely grouped inside x=10 plate', () => {
    const doc = createBlankDocument('Weight1e16NoCancel', 'mm');
    // Span (0,0)-(50,5)-(0,10) with weights [1, 1e16, 1] reaches x = 50mm; closed along x = 0 back to (0,0)
    const spikeSpline: SplineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [pt(0, 0), pt(50, 5), pt(0, 10), pt(-2, 10), pt(-2, 0), pt(0, 0)],
      weights: [1, 1e16, 1, 1, 1, 1],
      knots: [0, 0, 0, 1, 1, 2, 3, 4, 4],
    };
    // Plate with right edge at x = 10mm (well left of the x = 50mm spike!)
    const plate = makeRect(doc, -10, -5, 20, 20);
    doc.entities.push(plate, spikeSpline);

    const ext = extractNestableParts(doc, [plate.id, spikeSpline.id], { groupHoles: true });
    expect(ext.parts).toHaveLength(2);
    expect(ext.parts.every((p) => p.holes.length === 0)).toBe(true);
  });

  it('Council R8-2: 1000x0.008 high-aspect NURBS crossing y=0.002 twice is rejected as self-intersecting', () => {
    const doc = createBlankDocument('HighAspectCrossing', 'mm');
    const thinCross: SplineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [pt(0, 0), pt(500, 0.008), pt(1000, 0), pt(1000, 0.002), pt(0, 0.002), pt(0, 0)],
      weights: [1, 100, 10000, 1, 1, 1],
      knots: [0, 0, 0, 1, 1, 2, 3, 4, 4],
    };
    doc.entities.push(thinCross);

    const ext = extractNestableParts(doc, [thinCross.id]);
    expect(ext.parts).toHaveLength(0);
    expect(ext.skipped.some((s) => s.reason.toLowerCase().includes('self-intersect'))).toBe(true);
  });

  it('Council R8-3: 76-CP (>64) and 300-CP (>256) extreme-weight NURBS protruding past x=1.4 are NOT grouped as holes', () => {
    const makeSubdividedSpike = (doc: CadDocument, extraBottomPts: number): SplineEntity => {
      const pts: Point2D[] = [pt(0, 0), pt(400, 300), pt(1, 0), pt(1, -1)];
      const weights: number[] = [1, 100, 1e9, 1];
      for (let i = 1; i <= extraBottomPts; i++) {
        pts.push(pt(1 - i / (extraBottomPts + 1), -1));
        weights.push(1);
      }
      pts.push(pt(0, -1), pt(0, 0));
      weights.push(1, 1);
      const n = pts.length;
      const p = 2;
      const knots: number[] = [0, 0, 0, 1, 1];
      const rem = n + p + 1 - knots.length - 2; // interior knots after the clamped [0,0,0,1,1] first span
      for (let i = 1; i <= rem; i++) knots.push(1 + i);
      const lastK = knots[knots.length - 1] + 1;
      knots.push(lastK, lastK);
      return {
        ...makeBaseProps(doc),
        id: createId(),
        type: 'spline',
        mode: 'cv',
        degree: p,
        closed: true,
        points: pts,
        weights,
        knots,
      };
    };

    for (const extra of [70, 294]) {
      // 76 CPs (>64) and 300 CPs (>256)
      const doc = createBlankDocument(`Spike_${extra + 6}`, 'mm');
      const spline = makeSubdividedSpike(doc, extra);
      const plate = makeRect(doc, -1, -2, 2.4, 5); // right edge at x = 1.4 (< peak x = 1.855!)
      doc.entities.push(plate, spline);
      const ext = extractNestableParts(doc, [plate.id, spline.id], { groupHoles: true });
      expect(ext.parts).toHaveLength(2);
      expect(ext.parts.every((p) => p.holes.length === 0)).toBe(true);
    }
  });

  // ============================================================================
  // Council Round 9 Regression Suite (Uncapped Certified Adaptive NURBS for
  // n > 256: Concave U-Shape Notch Part Ownership, 301-CP Self-Crossing
  // Rejection, Legitimate 300-CP Spike Hole Grouping & w=1e307 Span Stability)
  // ============================================================================

  it('Council R9-1: 257-CP degree-1 and 321-CP weighted U-shaped splines do NOT swallow exterior notch parts as holes', () => {
    const subdividePolygon = (corners: Point2D[], segsPerEdge: number): Point2D[] => {
      const pts: Point2D[] = [];
      for (let i = 0; i < corners.length; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % corners.length];
        for (let s = 0; s < segsPerEdge; s++) {
          const t = s / segsPerEdge;
          pts.push(pt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t));
        }
      }
      pts.push({ ...corners[0] });
      return pts;
    };

    const uCorners = [
      pt(0, 0),
      pt(100, 0),
      pt(100, 100),
      pt(70, 100),
      pt(70, 40),
      pt(30, 40),
      pt(30, 100),
      pt(0, 100),
    ];

    // (a) 257-CP degree-1 U-shaped clamped spline + 20x20 rect sitting inside its open notch (x=40..60, y=60..80)
    const doc1 = createBlankDocument('U257Deg1', 'mm');
    const uPts1 = subdividePolygon(uCorners, 32); // 8 * 32 + 1 = 257 CPs
    const knots1: number[] = [0, 0];
    for (let i = 1; i < uPts1.length - 1; i++) knots1.push(i);
    knots1.push(uPts1.length - 1, uPts1.length - 1);
    const uSpline1: SplineEntity = {
      ...makeBaseProps(doc1),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 1,
      closed: true,
      points: uPts1,
      knots: knots1,
    };
    const notchRect = makeRect(doc1, 40, 60, 20, 20);
    doc1.entities.push(uSpline1, notchRect);
    const ext1 = extractNestableParts(doc1, [uSpline1.id, notchRect.id], { groupHoles: true });
    expect(ext1.parts).toHaveLength(2);
    expect(ext1.parts.every((p) => p.holes.length === 0)).toBe(true);

    // (b) 321-CP degree-2 extreme-weight U-shaped clamped spline + notch circle (50,80,r=5) + real hole circle (50,20,r=5)
    const doc2 = createBlankDocument('U321Weighted', 'mm');
    const uPts2 = subdividePolygon(uCorners, 40); // 8 * 40 + 1 = 321 CPs
    const weights2 = uPts2.map((_, idx) => (idx === 10 ? 50 : 1));
    const knots2: number[] = [0, 0, 0];
    for (let i = 1; i < uPts2.length - 2; i++) knots2.push(i);
    knots2.push(uPts2.length - 2, uPts2.length - 2, uPts2.length - 2);
    const uSpline2: SplineEntity = {
      ...makeBaseProps(doc2),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: uPts2,
      weights: weights2,
      knots: knots2,
    };
    const notchCircle = makeCircle(doc2, 50, 80, 5);
    const realHole = makeCircle(doc2, 50, 20, 5);
    doc2.entities.push(uSpline2, notchCircle, realHole);
    const ext2 = extractNestableParts(doc2, [uSpline2.id, notchCircle.id, realHole.id], { groupHoles: true });
    expect(ext2.parts).toHaveLength(2);
    const holeCounts = ext2.parts.map((p) => p.holes.length).sort((a, b) => a - b);
    expect(holeCounts).toEqual([0, 1]);
  });

  it('Council R9-2: 301-CP (>256) subdivided [1,100,10000] high-aspect crossing NURBS is still rejected as self-intersecting', () => {
    const doc = createBlankDocument('Cross301', 'mm');
    const pts: Point2D[] = [pt(0, 0), pt(500, 0.008), pt(1000, 0), pt(1000, 0.002)];
    const weights: number[] = [1, 100, 10000, 1];
    const extra = 295; // 4 + 295 + 2 = 301 CPs
    for (let i = 1; i <= extra; i++) {
      pts.push(pt(1000 - (1000 * i) / (extra + 1), 0.002));
      weights.push(1);
    }
    pts.push(pt(0, 0.002), pt(0, 0));
    weights.push(1, 1);

    const n = pts.length;
    const p = 2;
    const knots: number[] = [0, 0, 0, 1, 1];
    const rem = n + p + 1 - knots.length - 2;
    for (let i = 1; i <= rem; i++) knots.push(1 + i);
    const lastK = knots[knots.length - 1] + 1;
    knots.push(lastK, lastK);

    const cross301: SplineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: p,
      closed: true,
      points: pts,
      weights,
      knots,
    };
    doc.entities.push(cross301);
    const ext = extractNestableParts(doc, [cross301.id]);
    expect(ext.parts).toHaveLength(0);
    expect(ext.skipped.some((s) => s.reason.toLowerCase().includes('self-intersect'))).toBe(true);
  });

  it('Council R9-3: 300-CP legitimate spike hole groups inside 12x12 plate AND w=1e307 spline evaluates without overflow', () => {
    // (a) 300-CP spike spline (true peak x ~= 1.855, light CP at (400, 300)) inside a 12x12 plate -> 1 part with 1 hole!
    const doc1 = createBlankDocument('LegitHole300', 'mm');
    const pts: Point2D[] = [pt(0, 0), pt(400, 300), pt(1, 0), pt(1, -1)];
    const weights: number[] = [1, 100, 1e9, 1];
    for (let i = 1; i <= 294; i++) {
      pts.push(pt(1 - i / 295, -1));
      weights.push(1);
    }
    pts.push(pt(0, -1), pt(0, 0));
    weights.push(1, 1);
    const n = pts.length; // 300
    const knots: number[] = [0, 0, 0, 1, 1];
    const rem = n + 3 - knots.length - 2;
    for (let i = 1; i <= rem; i++) knots.push(1 + i);
    const lastK = knots[knots.length - 1] + 1;
    knots.push(lastK, lastK);

    const spike300: SplineEntity = {
      ...makeBaseProps(doc1),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: pts,
      weights,
      knots,
    };
    const bigPlate = makeRect(doc1, -4, -4, 12, 12); // x in [-4, 8], y in [-4, 8] >> peak (1.855, 0.946)!
    doc1.entities.push(bigPlate, spike300);
    const ext1 = extractNestableParts(doc1, [bigPlate.id, spike300.id], { groupHoles: true });
    expect(ext1.parts).toHaveLength(1);
    expect(ext1.parts[0].holes).toHaveLength(1);

    // (b) w = 1e307 does NOT overflow x * w in sampleNurbsCurve or sampleNurbsAdaptive!
    const doc2 = createBlankDocument('Weight1e307', 'mm');
    const hugeW: SplineEntity = {
      ...makeBaseProps(doc2),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [pt(0, 0), pt(50, 5), pt(0, 10), pt(-2, 10), pt(-2, 0), pt(0, 0)],
      weights: [1, 1e307, 1, 1, 1, 1],
      knots: [0, 0, 0, 1, 1, 2, 3, 4, 4],
    };
    const smallPlate = makeRect(doc2, -10, -5, 20, 20); // right edge x = 10 (< x = 50 spike)
    doc2.entities.push(smallPlate, hugeW);
    const ext2 = extractNestableParts(doc2, [smallPlate.id, hugeW.id], { groupHoles: true });
    expect(ext2.parts).toHaveLength(2);
    expect(ext2.parts.every((p) => p.holes.length === 0)).toBe(true);
  });

  // ============================================================================
  // Council Round 10 Regression Suite (Non-Origin w=1e16/1e307 Translation
  // Invariance, Part-in-Hole Bounds, Open Chaining, and No Control-Polygon
  // False Self-Intersection Rejection)
  // ============================================================================

  it('Council R10-1: non-origin (+100,+100) w=1e16 and w=1e307 NURBS stay translation-invariant across extraction, chaining, and part-in-hole', () => {
    // (a) 10x10 degree-1 square translated to (100,100) with w=1e16 and w=1e307 stays 10x10 and nests on 20x20 sheet
    for (const wBig of [1e16, 1e307]) {
      const docSq = createBlankDocument(`TransSq_${wBig}`, 'mm');
      const sq: SplineEntity = {
        ...makeBaseProps(docSq),
        id: createId(),
        type: 'spline',
        mode: 'cv',
        degree: 1,
        closed: true,
        points: [pt(100, 100), pt(110, 100), pt(110, 110), pt(100, 110), pt(100, 100)],
        weights: [1, wBig, 1, 1, 1],
        knots: [0, 0, 1, 2, 3, 4, 4],
      };
      docSq.entities.push(sq);
      const resSq = nestParts2D(docSq, [sq.id], {
        sheetWidth: 20,
        sheetHeight: 20,
        spacing: 2,
        sheetMargin: 2,
      });
      expect(resSq.placedCount).toBe(1);
      expect(resSq.extractedParts[0].width).toBeCloseTo(10, 1);
      expect(resSq.extractedParts[0].height).toBeCloseTo(10, 1);
    }

    // (b) Non-origin [110..390] w=1e16 hole inside [100..400] plate nests 10x10 guest strictly inside sheet & hole
    const docHole = createBlankDocument('TransHole1e16', 'mm');
    const plate = makeRect(docHole, 100, 100, 300, 300);
    const holeSpline: SplineEntity = {
      ...makeBaseProps(docHole),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [pt(110, 110), pt(390, 110), pt(390, 390), pt(110, 390), pt(110, 250), pt(110, 110)],
      weights: [1, 1e16, 1, 1, 1, 1],
      knots: [0, 0, 0, 1, 1, 2, 3, 4, 4],
    };
    const guest = makeRect(docHole, 500, 100, 10, 10);
    docHole.entities.push(plate, holeSpline, guest);
    const resHole = nestParts2D(docHole, [plate.id, holeSpline.id, guest.id], {
      sheetWidth: 306,
      sheetHeight: 306,
      spacing: 1,
      sheetMargin: 2,
      allowPartInHole: true,
    });
    expect(resHole.placedCount).toBe(2);
    expect(resHole.sheetsUsed).toBe(1);
    for (const pl of resHole.placements) {
      expect(pl.localX).toBeGreaterThanOrEqual(2 - 1e-3);
      expect(pl.localY).toBeGreaterThanOrEqual(2 - 1e-3);
    }

    // (c) Open w=1e16 spline from (100,100) to (100,110) closed by 3 lines chains cleanly into 1 part
    const docChain = createBlankDocument('OpenChain1e16', 'mm');
    const openSp: SplineEntity = {
      ...makeBaseProps(docChain),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: false,
      points: [pt(100, 100), pt(150, 105), pt(100, 110)],
      weights: [1, 1e16, 1],
      knots: [0, 0, 0, 1, 1, 1],
    };
    const l1: LineEntity = { ...makeBaseProps(docChain), id: createId(), type: 'line', p1: pt(100, 110), p2: pt(80, 110) };
    const l2: LineEntity = { ...makeBaseProps(docChain), id: createId(), type: 'line', p1: pt(80, 110), p2: pt(80, 100) };
    const l3: LineEntity = { ...makeBaseProps(docChain), id: createId(), type: 'line', p1: pt(80, 100), p2: pt(100, 100) };
    docChain.entities.push(openSp, l1, l2, l3);
    const extChain = extractNestableParts(docChain, [openSp.id, l1.id, l2.id, l3.id], { autoChainOpenContours: true });
    expect(extChain.parts).toHaveLength(1);
  });

  it('Council R10-2: valid w=1e307 spline whose outer control point crosses y=100 while curve stays below y=10 is NOT falsely rejected', () => {
    const doc = createBlankDocument('ValidControlCross1e307', 'mm');
    // Light middle CP sits at (50, 100) (above the y=20 top edge), while heavy endpoint weights [1e307, 1, 1e307]
    // keep the actual quadratic curve strictly along y=0 (well below y=10)!
    const validSp: SplineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'spline',
      mode: 'cv',
      degree: 2,
      closed: true,
      points: [pt(0, 0), pt(50, 100), pt(100, 0), pt(100, 20), pt(0, 20), pt(0, 0)],
      weights: [1e307, 1, 1e307, 1, 1, 1],
      knots: [0, 0, 0, 1, 1, 2, 3, 4, 4],
    };
    doc.entities.push(validSp);
    const ext = extractNestableParts(doc, [validSp.id]);
    expect(ext.parts).toHaveLength(1);
  });

  it('closes an outline whose edge overshoots a T-junction corner, without reporting it as an open curve', () => {
    const doc = createBlankDocument('OvershootCorner', 'mm');
    const line = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({
      ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(x1, y1), p2: pt(x2, y2),
    });
    // Stepped plate: the top and bottom edges run 12 mm past the step at x = 160.
    const outline = [
      line(0, 100, 172, 100), line(160, 100, 160, 80), line(160, 80, 220, 80), line(220, 80, 220, 20),
      line(220, 20, 160, 20), line(160, 20, 160, 0), line(172, 0, 0, 0), line(0, 0, 0, 100),
    ];
    // A closed part whose bend line ends on two edges must stay one part.
    const bent = [line(300, 0, 400, 0), line(400, 0, 400, 100), line(400, 100, 300, 100), line(300, 100, 300, 0)];
    const bend = line(350, 0, 350, 100);
    doc.entities.push(...outline, ...bent, bend);

    const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
    expect(extracted.parts).toHaveLength(2);
    const stepped = extracted.parts.find((p) => p.sourceEntityIds.includes(outline[0].id))!;
    expect(new Set(stepped.sourceEntityIds)).toEqual(new Set(outline.map((e) => e.id)));
    expect(stepped.grossArea).toBeCloseTo(160 * 100 + 60 * 60, 6);
    const bentPart = extracted.parts.find((p) => p.sourceEntityIds.includes(bent[0].id))!;
    expect(bentPart.grossArea).toBeCloseTo(100 * 100, 6);
    expect(extracted.skipped.map((s) => s.entityId)).toEqual([bend.id]);
  });

  describe('T-junction overshoot repair stays narrow', () => {
    const steppedPlate = (doc: CadDocument) => {
      const line = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({
        ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(x1, y1), p2: pt(x2, y2),
      });
      const outline = [
        line(0, 100, 172, 100), line(160, 100, 160, 80), line(160, 80, 220, 80), line(220, 80, 220, 20),
        line(220, 20, 160, 20), line(160, 20, 160, 0), line(172, 0, 0, 0), line(0, 0, 0, 100),
      ];
      doc.entities.push(...outline);
      return { line, outline };
    };

    it('does not cut an overshooting outline at a bend line that ends on the overshooting edges', () => {
      const doc = createBlankDocument('OvershootWithBend', 'mm');
      const { line } = steppedPlate(doc);
      const bend = line(80, 0, 80, 100);
      doc.entities.push(bend);
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      expect(extracted.parts).toHaveLength(1);
      expect(extracted.parts[0].grossArea).toBeCloseTo(160 * 100 + 60 * 60, 6);
      expect(extracted.skipped.map((s) => s.entityId)).toEqual([bend.id]);
    });

    it('does not cut an overshooting outline at exploded hatch lines that end on its edges', () => {
      const doc = createBlankDocument('OvershootWithHatch', 'mm');
      const { line } = steppedPlate(doc);
      const hatch = Array.from({ length: 10 }, (_, i) => line(10 + i * 14, 0, 10 + i * 14, 100));
      doc.entities.push(...hatch);
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      expect(extracted.parts).toHaveLength(1);
      expect(extracted.parts[0].grossArea).toBeCloseTo(160 * 100 + 60 * 60, 6);
    });

    it('ignores a loose stray line touching the overshoot and still closes the outline at the real corner', () => {
      const doc = createBlankDocument('OvershootWithStray', 'mm');
      const { line } = steppedPlate(doc);
      doc.entities.push(line(166, 100, 180, 110), line(180, 110, 190, 112));
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      expect(extracted.parts).toHaveLength(1);
      expect(extracted.parts[0].grossArea).toBeCloseTo(160 * 100 + 60 * 60, 6);
    });

    it('ignores a stray line from the overshoot to a separate closed shape and keeps both parts', () => {
      const doc = createBlankDocument('OvershootStrayToTriangle', 'mm');
      const { line } = steppedPlate(doc);
      doc.entities.push(line(166, 100, 180, 110), line(180, 110, 190, 110), line(190, 110, 185, 120), line(185, 120, 180, 110));
      doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'circle', center: pt(50, 50), radius: 5 });
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      const areas = extracted.parts.map((p) => p.grossArea).sort((a, b) => b - a);
      expect(areas).toHaveLength(2);
      expect(areas[0]).toBeCloseTo(160 * 100 + 60 * 60, 6);
      expect(areas[1]).toBeCloseTo(50, 6);
      expect(extracted.parts.find((p) => p.grossArea > 1000)!.holes).toHaveLength(1);
    });

    it.each(['DIM', '0'])('does not close a phantom face from an exploded dimension on a closed part (layer %s)', (layer) => {
      const doc = createBlankDocument('ExplodedDim', 'mm');
      const line = (x1: number, y1: number, x2: number, y2: number, lyr = '0'): LineEntity => ({
        ...makeBaseProps(doc), id: createId(), type: 'line', layer: lyr, p1: pt(x1, y1), p2: pt(x2, y2),
      });
      doc.entities.push(line(0, 0, 200, 0), line(200, 0, 200, 100), line(200, 100, 0, 100), line(0, 100, 0, 0));
      doc.entities.push(line(0, 100, 0, 130, layer), line(200, 100, 200, 130, layer), line(0, 120, 200, 120, layer));
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      if (layer === 'DIM') {
        expect(extracted.parts).toHaveLength(1);
        expect(extracted.parts[0].grossArea).toBeCloseTo(200 * 100, 6);
      } else {
        // Known ambiguity: on a cutting layer this is topologically the same as an overshooting outline.
        expect(extracted.parts.map((p) => p.grossArea).sort((a, b) => b - a)[0]).toBeCloseTo(200 * 100, 6);
      }
    });

    it.each([false, true])('does not cut a part at a bend line when the side edge overshoots and the top/bottom end on it (mirrored: %s)', (mirror) => {
      const doc = createBlankDocument('SideOvershootWithBend', 'mm');
      const m = (x: number) => (mirror ? -x : x);
      const line = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({
        ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(m(x1), y1), p2: pt(m(x2), y2),
      });
      doc.entities.push(line(0, 100, 200, 100), line(200, 100, 200, 0), line(200, 0, 0, 0), line(0, -10, 0, 110), line(80, 0, 80, 100));
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      expect(extracted.parts.map((p) => Math.round(p.grossArea))).toEqual([20000]);
    });

    it('does not cut the stepped plate at a bend line when its left side overshoots too', () => {
      const doc = createBlankDocument('SteppedSideOvershootWithBend', 'mm');
      const { line, outline } = steppedPlate(doc);
      doc.entities.splice(doc.entities.indexOf(outline[7]), 1);
      doc.entities.push(line(0, -10, 0, 110), line(80, 0, 80, 100));
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      expect(extracted.parts.map((p) => Math.round(p.grossArea))).toEqual([160 * 100 + 60 * 60]);
    });

    it('never lets a non-cutting-layer line validate a stray detour or block the real corner', () => {
      const detour = createBlankDocument('DimDetour', 'mm');
      const a = steppedPlate(detour);
      detour.entities.push(a.line(166, 100, 180, 110), { ...a.line(180, 110, 160, 80), layer: 'DIM' });
      const detourParts = extractNestableParts(detour, detour.entities.map((e) => e.id), { autoChainOpenContours: true }).parts;
      expect(detourParts.map((p) => Math.round(p.grossArea))).toEqual([160 * 100 + 60 * 60]);

      const blocker = createBlankDocument('DimAtCorner', 'mm');
      const b = steppedPlate(blocker);
      blocker.entities.push({ ...b.line(160, 100, 160, 120), layer: 'DIM' });
      blocker.entities.push({ ...makeBaseProps(blocker), id: createId(), type: 'circle', center: pt(50, 50), radius: 5 });
      const blockerParts = extractNestableParts(blocker, blocker.entities.map((e) => e.id), { autoChainOpenContours: true }).parts;
      expect(blockerParts.map((p) => Math.round(p.grossArea))).toEqual([160 * 100 + 60 * 60]);
      expect(blockerParts[0].holes).toHaveLength(1);
    });

    it.each(['DIM', 'CENTER'])('never closes a phantom face through the cut-off overshoot with a %s line', (layer) => {
      const doc = createBlankDocument('NonCuttingAtOvershootTip', 'mm');
      const { line } = steppedPlate(doc);
      doc.entities.push({ ...line(172, 100, 160, 80), layer });
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      expect(extracted.parts.map((p) => Math.round(p.grossArea))).toEqual([160 * 100 + 60 * 60]);
    });

    it('never separates parts sharing one long overshooting base line into wrong shapes (known limit)', () => {
      const doc = createBlankDocument('SharedOvershootingBase', 'mm');
      const line = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({
        ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(x1, y1), p2: pt(x2, y2),
      });
      doc.entities.push(line(-10, 0, 210, 0), line(0, 0, 0, 100), line(0, 100, 90, 100), line(90, 100, 90, 0));
      doc.entities.push(line(110, 0, 110, 100), line(110, 100, 200, 100), line(200, 100, 200, 0));
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      for (const part of extracted.parts) expect(Math.round(part.grossArea)).toBe(90 * 100);
    });

    const linesDoc = (name: string, lines: (doc: CadDocument) => LineEntity[]) => {
      const doc = createBlankDocument(name, 'mm');
      doc.entities.push(...lines(doc));
      return { doc, ids: doc.entities.map((e) => e.id) };
    };
    const chainOpen = { autoChainOpenContours: true };

    it.each([0, 1e-5])('stays fast when thousands of lines share one joint (endpoint jitter %s)', (jitter) => {
      const build = (count: number) =>
        linesDoc('SharedJoint', (doc) =>
          Array.from({ length: count }, (_, i) => {
            const a = (i / count) * Math.PI * 2;
            const p1 = pt(jitter * Math.cos(a), jitter * Math.sin(a));
            return { ...makeBaseProps(doc), id: createId(), type: 'line', p1, p2: pt(1000 * Math.cos(a), 1000 * Math.sin(a)) } as LineEntity;
          }),
        );
      // The full 20,000-line joint still extracts to no parts.
      const full = build(20_000);
      expect(extractNestableParts(full.doc, full.ids, chainOpen).parts).toHaveLength(0);
      expectExtractGrowth(`shared joint (jitter ${jitter})`, [2_500, 10_000], build, (ext) => expect(ext.parts).toHaveLength(0), chainOpen);
    });

    it('never hangs on lines with non-finite coordinates next to an overshooting outline', () => {
      const doc = createBlankDocument('NonFiniteLines', 'mm');
      const { line } = steppedPlate(doc);
      doc.entities.push(line(Number.NaN, 0, 50, Number.NaN), line(10, 10, Number.POSITIVE_INFINITY, 10), line(166, 100, Number.NaN, 120));
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      expect(extracted.parts.map((p) => Math.round(p.grossArea))).toEqual([160 * 100 + 60 * 60]);
    });

    it('stays fast for long, densely spaced parallel lines', () => {
      // Lines keep the 0.1 mm spacing and the 20,000 mm length of the original 20,000-line fixture at every size.
      const build = (count: number) =>
        linesDoc('LongDenseHatch', (doc) =>
          Array.from({ length: count }, (_, i) => ({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(i * 0.1, 0), p2: pt(i * 0.1, 20000) }) as LineEntity),
        );
      const full = build(20_000);
      expect(extractNestableParts(full.doc, full.ids, chainOpen).parts).toHaveLength(0);
      // A fixed cost of about 55 ms (the 20,000 mm extent) dominates up to 10,000 lines, so linear code gives only
      // about 2 here and a quadratic regression about 8. The limit 4^1.25 (5.7) lies between the two.
      expectExtractGrowth('long dense parallel lines', [2_500, 10_000], build, (ext) => expect(ext.parts).toHaveLength(0), chainOpen, 4 ** 1.25);
    });

    const hatchWithOutlier = (name: string, far: number, farLength: number) => (count: number) =>
      linesDoc(name, (doc) => [
        ...Array.from({ length: count }, (_, i) => ({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(i * 0.5, 0), p2: pt(i * 0.5, 100) }) as LineEntity),
        { ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(far, far), p2: pt(far + farLength, far) } as LineEntity,
      ]);

    it('stays fast for exploded hatch lines plus one extremely far-away junk line', () => {
      const build = hatchWithOutlier('HatchWithJunkOutlier', 1e15, 1e3);
      const full = build(10_000);
      extractNestableParts(full.doc, full.ids, chainOpen);
      expectExtractGrowth('hatch + junk line at 1e15', [625, 2_500], build, () => undefined, chainOpen);
    });

    it.each([1e17, 1e20])('terminates for dense lines plus one line at %d, where cell indices stop incrementing', (far) => {
      const doc = createBlankDocument('HatchWithHugeOutlier', 'mm');
      for (let i = 0; i < 1000; i++) {
        doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(i * 0.5, 0), p2: pt(i * 0.5, 100) } as LineEntity);
      }
      doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(far, far), p2: pt(far + 1e3, far) } as LineEntity);
      extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      // Ends, and grows with the dense lines (250 -> 1,000), not with the outlier's distance: no time limit.
      const dense = (n: number) => {
        const d = createBlankDocument('HatchWithHugeOutlier', 'mm');
        for (let i = 0; i < n; i++) d.entities.push({ ...makeBaseProps(d), id: createId(), type: 'line', p1: pt(i * 0.5, 0), p2: pt(i * 0.5, 100) } as LineEntity);
        d.entities.push({ ...makeBaseProps(d), id: createId(), type: 'line', p1: pt(far, far), p2: pt(far + 1e3, far) } as LineEntity);
        return { doc: d, ids: d.entities.map((e) => e.id) };
      };
      expectExtractGrowth(`dense lines + one line at ${far}`, [250, 1_000], dense, () => undefined, { autoChainOpenContours: true });
    });

    it('does not report trimmed spans for lines inside a resolved block (they share the INSERT id)', () => {
      const doc = createBlankDocument('BlockOvershoot', 'mm');
      const line = (x1: number, y1: number, x2: number, y2: number): LineEntity =>
        ({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(x1, y1), p2: pt(x2, y2) } as LineEntity);
      doc.blocks.OVERSHOOT = {
        name: 'OVERSHOOT',
        basePoint: pt(0, 0),
        entities: [line(0, 100, 210, 100), line(200, 100, 200, 0), line(200, 0, 0, 0), line(0, -10, 0, 100)],
      };
      const ins: InsertEntity = {
        ...makeBaseProps(doc), id: createId(), type: 'insert', blockName: 'OVERSHOOT',
        position: pt(1000, 500), scaleX: 1, scaleY: 1, rotation: 0.5,
      };
      doc.entities.push(ins);
      const extracted = extractNestableParts(doc, [ins.id], { resolveBlocks: true, autoChainOpenContours: true });
      expect(extracted.parts).toHaveLength(1);
      expect(extracted.parts[0].trimmedSourceGeometry).toBeUndefined();
    });

    it('reports the kept span of each source line whose overshoot was cut off', () => {
      const doc = createBlankDocument('TrimmedSources', 'mm');
      const { outline } = steppedPlate(doc);
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      expect(extracted.parts).toHaveLength(1);
      expect(extracted.parts[0].trimmedSourceGeometry).toEqual({
        [outline[0].id]: [pt(0, 100), pt(160, 100)],
        [outline[6].id]: [pt(160, 0), pt(0, 0)],
      });
    });

    it('stays fast for exploded hatch lines plus one far-away line', () => {
      const build = hatchWithOutlier('HatchWithFarOutlier', 1e6, 10);
      const full = build(10_000);
      extractNestableParts(full.doc, full.ids, chainOpen);
      expectExtractGrowth('hatch + far line at 1e6', [625, 2_500], build, () => undefined, chainOpen);
    });

    it('never closes the plate into a wrong shape when two lines form a small closed shape on the overshoot (known limit)', () => {
      const doc = createBlankDocument('VOnOvershoot', 'mm');
      const { line } = steppedPlate(doc);
      doc.entities.push(line(164, 100, 167, 106), line(170, 100, 167, 106));
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      // Either the correct plate or an open outline (reported as unused edges), never a mis-shaped plate.
      for (const part of extracted.parts) expect([160 * 100 + 60 * 60, 18].includes(Math.round(part.grossArea))).toBe(true);
    });

    it('closes an overshooting outline that carries thousands of comb lines on its overshooting edge', () => {
      const doc = createBlankDocument('OvershootComb', 'mm');
      const { line } = steppedPlate(doc);
      for (let i = 0; i < 3000; i++) doc.entities.push(line(1 + i * 0.05, 0, 1 + i * 0.05, -5));
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      expect(extracted.parts).toHaveLength(1);
      expect(extracted.parts[0].grossArea).toBeCloseTo(160 * 100 + 60 * 60, 6);
    });

    it('closes a corner gap bridged by a diagonal line into a chamfered part (intended: same as an overshooting chamfer)', () => {
      const doc = createBlankDocument('ChamferBridge', 'mm');
      const line = (x1: number, y1: number, x2: number, y2: number): LineEntity => ({
        ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(x1, y1), p2: pt(x2, y2),
      });
      doc.entities.push(line(0, 0, 200, 0), line(200, 0, 200, 98), line(198, 100, 0, 100), line(0, 100, 0, 0), line(180, 100, 200, 80));
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      expect(extracted.parts).toHaveLength(1);
      expect(extracted.parts[0].grossArea).toBeCloseTo(200 * 100 - 200, 6);
    });

    it('never treats the sampling chords of an open ellipse as straight edges', () => {
      const doc = createBlankDocument('EllipseChord', 'mm');
      const ellipse = {
        ...makeBaseProps(doc), id: createId(), type: 'ellipse' as const,
        center: pt(0, 0), rx: 1000, ry: 500, rotation: 0, startAngle: 0, endAngle: Math.PI,
      };
      const sampled = sampleEllipticalArc(ellipse, 32);
      // Midpoint of one sampling chord: on the polyline approximation but far off the real ellipse.
      const chordMid = pt((sampled[3].x + sampled[4].x) / 2, (sampled[3].y + sampled[4].y) / 2);
      const line: LineEntity = { ...makeBaseProps(doc), id: createId(), type: 'line', p1: sampled[0], p2: chordMid };
      doc.entities.push(ellipse, line);
      const extracted = extractNestableParts(doc, doc.entities.map((e) => e.id), { autoChainOpenContours: true });
      expect(extracted.parts).toHaveLength(0);
    });
  });
});
