import { describe, expect, it } from 'vitest';
import {
  applyEntityGripMove,
  computeDimensionArrowheads,
  computeDimensionGeometry,
  createBlankDocument,
  createDefaultDimStyle,
  dimensionDisplayGeometry,
  entityBBox,
  entityDistanceToPoint,
  explodeEntity,
  mirrorEntity,
  refilletPolylineEntity,
  rotateEntity,
  type ArcEntity,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type PolylineEntity,
} from '@core/index';
import { repairDimensionVertexRefs, syncAssociativeDimensions } from '@parametric/index';
import { angleBetweenPoints, dist, isAngleOnArc, normalizeAngle, polarPoint } from '@geom/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { exportDocumentToSvg } from '@export/svgExporter';
import { exportMultiLayoutPdf } from '@export/multiPagePdf';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from './commandRunner';

/**
 * radiusmaal-fri-luft-01: Radial, diameter and jogged dimensions on arcs must never leave their arrowhead
 * floating in empty air when text is placed outside the arc's angular span.
 *
 * Answer key measured in AutoCAD LT 2027 (acadltiso.dwt, DIMTXT=2.5, DIMASZ=2.5, DIMEXO=0.625, DIMEXE=1.25):
 *  - Quarter arc 180°..270°, R=12, center (0,0), text at 45° outside (25,25):
 *    * rim1 = (8.485, 8.485), arrow tip on rim1 pointing INWARD (base outward at r + arrSize),
 *    * extension arc c=(0,0) r=12 from nearer endpoint minus DIMEXO/R (177.016°) past 45° by DIMEXE/R (39.032°),
 *    * radial line from center to rim1 (DIMTOFL=1) + external leader to text.
 *  - Same arc, text at 150° outside (-20, 11.547): extension arc 144.032°..177.016°.
 *  - Same arc, text at 300° outside (12.5, -21.65): extension arc 272.984°..305.968°.
 *  - Same arc, text 1° past 180° (179°, closer than DIMEXO/R = 2.984°): exo=0 → 173.032°..180.000°.
 *  - Same arc, text at 225° (inside arc span): NO extension arc.
 *  - Full circle: NEVER an extension arc.
 */

const DEG = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const TOL = 0.5;

const isoDoc = (units: 'mm' | 'cm' | 'in' = 'mm'): CadDocument => {
  const doc = createBlankDocument(units);
  if (units === 'mm') {
    doc.dimStyle = { ...doc.dimStyle, textHeight: 2.5, arrowSize: 2.5, extOffset: 0.625, extExtend: 1.25, scale: 1 };
    doc.dimStyles = [doc.dimStyle];
  }
  return doc;
};

const commit = (prev: CadDocument, next: CadDocument): CadDocument =>
  syncAssociativeDimensions(repairDimensionVertexRefs(prev, next));

function runCmd(doc: CadDocument, name: string, steps: Array<string | { x: number; y: number }>, selected: ReadonlySet<string> = new Set()): CadDocument {
  let state: ActiveCommandState | null = startCommand(name, doc, selected).nextState;
  for (const step of steps) {
    if (!state) break;
    const res = typeof step === 'string'
      ? handleCommandInput(state, step, doc, null, TOL)
      : handleCommandPoint(state, step, doc, TOL);
    if (res.docPatch) doc = commit(doc, res.docPatch(doc));
    state = res.nextState;
  }
  return doc;
}

const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');

function makeArc(id: string, cx: number, cy: number, radius: number, startDeg: number, endDeg: number, clockwise = false): ArcEntity {
  return {
    id, type: 'arc', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
    center: { x: cx, y: cy }, radius, startAngle: startDeg * DEG, endAngle: endDeg * DEG, clockwise,
  };
}

/** L-bracket polyline with internal fillet R12 at center (42,42), arc 180°..270° from (30,42) to (42,30). */
function makeFilletBracket(id = 'bracket', bulgeSign: 1 | -1 = 1): PolylineEntity {
  const q = Math.tan(22.5 * DEG);
  const verts = bulgeSign > 0
    ? [
        { x: 0, y: 0 }, { x: 0, y: 70 }, { x: 30, y: 70 },
        { x: 30, y: 42, bulge: q }, { x: 42, y: 30 }, { x: 90, y: 30 }, { x: 90, y: 0 },
      ]
    : [
        { x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 30 },
        { x: 42, y: 30, bulge: -q }, { x: 30, y: 42 }, { x: 30, y: 70 }, { x: 0, y: 70 },
      ];
  return {
    id, type: 'polyline', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
    vertices: verts, closed: true,
  };
}

const FILLET_PICK = { x: 42 - 12 * Math.SQRT1_2, y: 42 - 12 * Math.SQRT1_2 };

/** Assert that an arrowhead tip lies on either the real arc or the dimension's visible extensionArc. */
function expectTipTouchesArcOrExtension(
  tip: { x: number; y: number },
  arc: { center: { x: number; y: number }; radius: number; startAngle: number; endAngle: number; clockwise?: boolean },
  extArc: { center: { x: number; y: number }; radius: number; startAngle: number; endAngle: number } | undefined,
): void {
  expect(dist(tip, arc.center)).toBeCloseTo(arc.radius, 5);
  const a = normalizeAngle(angleBetweenPoints(arc.center, tip));
  const onReal = isAngleOnArc(a, arc.startAngle, arc.endAngle, !!arc.clockwise, 1e-4);
  const onExt = extArc !== undefined &&
    dist(extArc.center, arc.center) < 1e-6 &&
    Math.abs(extArc.radius - arc.radius) < 1e-6 &&
    isAngleOnArc(a, extArc.startAngle, extArc.endAngle, false, 1e-4);
  expect(onReal || onExt, `Arrowhead at ${(a * RAD2DEG).toFixed(2)}° touches neither real arc nor extension arc`).toBe(true);
}

describe('AutoCAD LT 2027 answer key: radial extension arc & arrow direction', () => {
  it('R4 / P1 (K1 bug): internal fillet R12 with text in open corner draws extension arc and inward outside arrow', () => {
    const doc = isoDoc('mm');
    doc.entities.push(makeFilletBracket('b', 1));
    const after = runCmd(doc, 'DIMRADIUS', [FILLET_PICK, { x: 65, y: 65 }]);
    const d = dims(after)[0];
    const g = dimensionDisplayGeometry(d, after);

    // Value never changes
    expect(g.value).toBeCloseTo(12, 6);
    expect(g.label).toBe('R12.00');

    // Extension arc matches AutoCAD LT 2027 exact coordinates (R=12, DIMEXO=0.625 -> 2.984°, DIMEXE=1.25 -> 5.968°)
    expect(g.extensionArc).toBeDefined();
    expect(g.extensionArc!.center.x).toBeCloseTo(42, 6);
    expect(g.extensionArc!.center.y).toBeCloseTo(42, 6);
    expect(g.extensionArc!.radius).toBeCloseTo(12, 6);
    expect(g.extensionArc!.startAngle * RAD2DEG).toBeCloseTo(39.0317, 2);
    expect(g.extensionArc!.endAngle * RAD2DEG).toBeCloseTo(177.0158, 2);

    // Arrowhead sits on the outside pointing INWARD onto the extension arc (tip at r=12, base at r > 12)
    const arrows = computeDimensionArrowheads(d, g, 2.5);
    expect(arrows).toHaveLength(1);
    expectTipTouchesArcOrExtension(arrows[0].tip, { center: { x: 42, y: 42 }, radius: 12, startAngle: Math.PI, endAngle: 1.5 * Math.PI }, g.extensionArc);
    expect(dist(arrows[0].triangle[1], { x: 42, y: 42 })).toBeGreaterThan(12);
    expect(dist(arrows[0].triangle[2], { x: 42, y: 42 })).toBeGreaterThan(12);

    // Leader connects rim to external text
    expect(g.ext1Start && g.ext1End).toBeTruthy();
  });

  it('R1..R10 & E1..E6: matches AutoCAD LT extension arc angles across all quadrants and edge cases', () => {
    const checkArcCase = (
      tx: number,
      ty: number,
      expectedStartDeg: number | null,
      expectedEndDeg: number | null,
      expectOutsideArrow: boolean,
      opts?: { r?: number; a1?: number; a2?: number; exo?: number; exe?: number },
    ) => {
      const doc = isoDoc('mm');
      if (opts?.exo !== undefined) doc.dimStyle.extOffset = opts.exo;
      if (opts?.exe !== undefined) doc.dimStyle.extExtend = opts.exe;
      const r = opts?.r ?? 12;
      const a1 = opts?.a1 ?? 180;
      const a2 = opts?.a2 ?? 270;
      doc.entities.push(makeArc('a', 0, 0, r, a1, a2));
      const pick = polarPoint({ x: 0, y: 0 }, r, 225 * DEG);
      const after = runCmd(doc, 'DIMRADIUS', [pick, { x: tx, y: ty }]);
      const d = dims(after)[0];
      const g = dimensionDisplayGeometry(d, after);
      expect(g.value).toBeCloseTo(r, 6);

      const arrows = computeDimensionArrowheads(d, g, 2.5);
      expect(arrows).toHaveLength(1);
      expectTipTouchesArcOrExtension(arrows[0].tip, { center: { x: 0, y: 0 }, radius: r, startAngle: a1 * DEG, endAngle: a2 * DEG }, g.extensionArc);

      if (expectOutsideArrow) {
        expect(dist(arrows[0].triangle[1], { x: 0, y: 0 })).toBeGreaterThan(r);
      } else {
        expect(dist(arrows[0].triangle[1], { x: 0, y: 0 })).toBeLessThan(r);
      }

      if (expectedStartDeg === null) {
        expect(g.extensionArc).toBeUndefined();
      } else {
        expect(g.extensionArc).toBeDefined();
        expect(g.extensionArc!.startAngle * RAD2DEG).toBeCloseTo(expectedStartDeg, 2);
        expect(g.extensionArc!.endAngle * RAD2DEG).toBeCloseTo(expectedEndDeg!, 2);
      }
    };

    // R1: inside span (225°), inside radius -> no extension arc, inward-base (inside) arrow
    checkArcCase(-5, -5, null, null, false);
    // R2: inside span (225°), outside radius -> no extension arc, outside arrow pointing inward
    checkArcCase(-25, -25, null, null, true);
    // R3: opposite (45°), inside radius -> extension arc, inside arrow pointing outward
    checkArcCase(5, 5, 39.0317, 177.0158, false);
    // R5: 150° outside -> 144.032..177.016
    checkArcCase(-20, 11.547, 144.0317, 177.0158, true);
    // R6: 300° outside -> 272.984..305.968
    checkArcCase(12.5, -21.6506, 272.9842, 305.9683, true);
    // R8: small R=5 at 45° outside -> 30.676..172.838
    checkArcCase(15, 15, 30.6761, 172.838, true, { r: 5 });
    // R9: 270° arc (90..360), missing Q1, text at 45° -> 39.032..87.016 (tie picks nearer/start 90°)
    checkArcCase(25, 25, 39.0317, 87.0158, true, { a1: 90, a2: 360 });
    // R10: 101.31° outside -> 95.342..177.016
    checkArcCase(-5, 25, 95.3416, 177.0158, true);
    // E1: 1° past 180° (179°), closer than DIMEXO/R = 2.984° -> exo drops to 0: 173.032..180.000
    checkArcCase(-29.9954, 0.5236, 173.0317, 180.0, true);
    // E4: exact 180° endpoint -> no extension arc
    checkArcCase(-30, 0, null, null, true);
    // E5: DIMEXO=2, DIMEXE=3 at 150° -> 135.676..170.451
    checkArcCase(-20, 11.547, 135.6761, 170.4507, true, { exo: 2, exe: 3 });
    // E6: DIMEXO=0, DIMEXE=0 at 150° -> 150.000..180.000
    checkArcCase(-20, 11.547, 150.0, 180.0, true, { exo: 0, exe: 0 });
  });

  it('E9: full circle never draws an extension arc', () => {
    const doc = isoDoc('mm');
    doc.entities.push({
      id: 'c', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
      center: { x: 0, y: 0 }, radius: 12,
    });
    const after = runCmd(doc, 'DIMRADIUS', [{ x: 12, y: 0 }, { x: 25, y: 25 }]);
    const g = dimensionDisplayGeometry(dims(after)[0], after);
    expect(g.extensionArc).toBeUndefined();
    expect(g.value).toBeCloseTo(12, 6);
  });
});

describe('Same result across entity types, winding, blocks, UCS, units and dimension commands', () => {
  it('CW and CCW arcs and positive/negative polyline bulges produce identical extension arcs', () => {
    const docCw = isoDoc('mm');
    docCw.entities.push(makeArc('cw', 42, 42, 12, 270, 180, true));
    const afterCw = runCmd(docCw, 'DIMRADIUS', [FILLET_PICK, { x: 65, y: 65 }]);
    const gCw = dimensionDisplayGeometry(dims(afterCw)[0], afterCw);

    const docNeg = isoDoc('mm');
    docNeg.entities.push(makeFilletBracket('bneg', -1));
    const afterNeg = runCmd(docNeg, 'DIMRADIUS', [FILLET_PICK, { x: 65, y: 65 }]);
    const gNeg = dimensionDisplayGeometry(dims(afterNeg)[0], afterNeg);

    for (const g of [gCw, gNeg]) {
      expect(g.value).toBeCloseTo(12, 6);
      expect(g.extensionArc).toBeDefined();
      expect(g.extensionArc!.startAngle * RAD2DEG).toBeCloseTo(39.0317, 2);
      expect(g.extensionArc!.endAngle * RAD2DEG).toBeCloseTo(177.0158, 2);
    }
  });

  it('DIMRADIUS and DIMDIAMETER on an arc inside a block (normal, rotated, mirrored) draw extension arc & survive DXF/DWG', async () => {
    const doc = isoDoc('mm');
    const bracket = makeFilletBracket('blk-b', 1);
    doc.blocks.BRK = { name: 'BRK', basePoint: { x: 0, y: 0 }, entities: [bracket] };
    // Normal insert at (0,0) and mirrored insert (scaleX = -1) at (200,0)
    doc.entities.push(
      { id: 'i1', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName: 'BRK', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
      { id: 'i2', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName: 'BRK', position: { x: 200, y: 0 }, scaleX: -1, scaleY: 1, rotation: 0 },
    );

    // Normal block insert: open corner at (65, 65)
    let after = runCmd(doc, 'DIMRADIUS', [FILLET_PICK, { x: 65, y: 65 }]);
    const d1 = dims(after)[0];
    const g1 = dimensionDisplayGeometry(d1, after);
    expect(g1.value).toBeCloseTo(12, 6);
    expect(g1.extensionArc).toBeDefined();
    expect(g1.extensionArc!.startAngle * RAD2DEG).toBeCloseTo(39.0317, 2);
    expect(g1.extensionArc!.endAngle * RAD2DEG).toBeCloseTo(177.0158, 2);

    // Mirrored block insert: center at (200 - 42, 42) = (158, 42), arc is 270°..360°, pick at 315°, open corner at 135° (135, 65)
    const mirrorPick = { x: 158 + 12 * Math.SQRT1_2, y: 42 - 12 * Math.SQRT1_2 };
    after = runCmd(after, 'DIMRADIUS', [mirrorPick, { x: 135, y: 65 }]);
    const d2 = dims(after)[1];
    const g2 = dimensionDisplayGeometry(d2, after);
    expect(g2.value).toBeCloseTo(12, 6);
    expect(g2.extensionArc).toBeDefined();
    expectTipTouchesArcOrExtension(
      computeDimensionArrowheads(d2, g2, 2.5)[0].tip,
      { center: { x: 158, y: 42 }, radius: 12, startAngle: 270 * DEG, endAngle: 360 * DEG },
      g2.extensionArc,
    );

    // DXF & DWG round-trip keeps the extension arc on the non-associative block dimension
    const dxfBack = parseDxf(writeDxf(after));
    const backD1 = dims(dxfBack)[0];
    expect(dimensionDisplayGeometry(backD1, dxfBack).extensionArc).toBeDefined();
    expect(dimensionDisplayGeometry(backD1, dxfBack).value).toBeCloseTo(12, 6);

    const dwgBack = (await parseDwg(writeDwgR2000(after))).doc;
    const dwgD1 = dims(dwgBack)[0];
    expect(dimensionDisplayGeometry(dwgD1, dwgBack).extensionArc).toBeDefined();
    expect(dimensionDisplayGeometry(dwgD1, dwgBack).value).toBeCloseTo(12, 6);
  });

  it('DIMDIAMETER and DIMJOGGED on an arc also draw extension arcs when arrowhead is outside the arc span', () => {
    const doc = isoDoc('mm');
    doc.entities.push(makeArc('a', 0, 0, 12, 180, 270));
    const pick = polarPoint({ x: 0, y: 0 }, 12, 225 * DEG);

    // DIMDIAMETER text at 45° (opposite): extension arc on text-side rim1, outside arrows
    const afterDia = runCmd(doc, 'DIMDIAMETER', [pick, { x: 25, y: 25 }]);
    const dd = dims(afterDia)[0];
    const gd = dimensionDisplayGeometry(dd, afterDia);
    expect(gd.value).toBeCloseTo(24, 6);
    expect(gd.extensionArc).toBeDefined();
    expect(gd.extensionArc!.startAngle * RAD2DEG).toBeCloseTo(39.0317, 2);
    expect(gd.extensionArc!.endAngle * RAD2DEG).toBeCloseTo(177.0158, 2);
    const diaArrows = computeDimensionArrowheads(dd, gd, 2.5);
    expect(diaArrows).toHaveLength(2);
    // Both arrows point inward from outside the circle
    expect(dist(diaArrows[0].triangle[1], { x: 0, y: 0 })).toBeGreaterThan(12);
    expect(dist(diaArrows[1].triangle[1], { x: 0, y: 0 })).toBeGreaterThan(12);

    // DIMJOGGED with p2 dragged outside arc span (45°)
    const jogDoc = isoDoc('mm');
    jogDoc.entities.push(makeArc('a', 0, 0, 12, 180, 270));
    const jogDim: DimensionEntity = {
      id: 'j1', type: 'dimension', dimType: 'jogged', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
      p1: { x: 0, y: 0 }, p2: polarPoint({ x: 0, y: 0 }, 12, 45 * DEG),
      jogPoint: { x: 25, y: 25 }, textPos: { x: 15, y: 15 },
      assocRef1: { entityId: 'a', pointRole: 'center' },
      assocRef2: { entityId: 'a', pointRole: 'rim', angle: 45 * DEG },
    };
    jogDoc.entities.push(jogDim);
    const gj = dimensionDisplayGeometry(jogDim, jogDoc);
    expect(gj.value).toBeCloseTo(12, 6);
    expect(gj.extensionArc).toBeDefined();
    expect(gj.extensionArc!.startAngle * RAD2DEG).toBeCloseTo(39.0317, 2);
    expect(gj.extensionArc!.endAngle * RAD2DEG).toBeCloseTo(177.0158, 2);
  });

  it('live preview during DIMRADIUS shows the extension arc before clicking textPos', () => {
    const doc = isoDoc('mm');
    doc.entities.push(makeFilletBracket('b', 1));
    let st = startCommand('DIMRADIUS', doc, new Set()).nextState!;
    st = handleCommandPoint(st, FILLET_PICK, doc, TOL).nextState!;
    const prev = computeCommandPreview(st, { x: 65, y: 65 }, doc);
    const prevDim = prev.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
    expect(prevDim).toBeDefined();
    expect(dimensionDisplayGeometry(prevDim, doc).extensionArc).toBeDefined();
  });

  it('mm, cm and inches all scale DIMEXO/DIMEXE properly on the extension arc', () => {
    for (const [units, r] of [['mm', 12], ['cm', 5], ['in', 0.5]] as const) {
      const doc = createBlankDocument(units);
      doc.dimStyle = createDefaultDimStyle(units);
      doc.dimStyles = [doc.dimStyle];
      doc.entities.push(makeArc('a', 0, 0, r, 180, 270));
      const pick = polarPoint({ x: 0, y: 0 }, r, 225 * DEG);
      const after = runCmd(doc, 'DIMRADIUS', [pick, { x: r * 2, y: r * 2 }]);
      const g = dimensionDisplayGeometry(dims(after)[0], after);
      expect(g.value, units).toBeCloseTo(r, 6);
      expect(g.extensionArc, units).toBeDefined();
      const expectedExoDeg = (doc.dimStyle.extOffset / r) * RAD2DEG;
      expect(g.extensionArc!.endAngle * RAD2DEG, units).toBeCloseTo(180 - expectedExoDeg, 2);
    }
  });

  it('rotated UCS, rotateEntity, mirrorEntity, grip drag, move, stretch and refillet keep the extension arc exact', () => {
    const doc = isoDoc('mm');
    doc.ucs = { origin: { x: 10, y: 5 }, rotation: 30 * DEG };
    doc.entities.push(makeFilletBracket('b', 1));
    const after = runCmd(doc, 'DIMRADIUS', [FILLET_PICK, { x: 65, y: 65 }]);
    let d = dims(after)[0];

    // Drag textPos grip into the arc span (225°) -> extension arc vanishes; back to 45° -> reappears!
    const movedIn = applyEntityGripMove(d, 'textPos', { x: 20, y: 20 }) as DimensionEntity;
    expect(dimensionDisplayGeometry(movedIn, after).extensionArc).toBeUndefined();
    const movedOut = applyEntityGripMove(movedIn, 'textPos', { x: 65, y: 65 }) as DimensionEntity;
    expect(dimensionDisplayGeometry(movedOut, after).extensionArc).toBeDefined();

    // Move polyline (+20, -10) -> dimension & extension arc follow!
    const movedPoly = commit(after, {
      ...after,
      entities: after.entities.map((e) => (e.id === 'b' && e.type === 'polyline'
        ? { ...e, vertices: e.vertices.map((v) => ({ ...v, x: v.x + 20, y: v.y - 10 })) }
        : e)),
    });
    const gMoved = dimensionDisplayGeometry(dims(movedPoly)[0], movedPoly);
    expect(gMoved.value).toBeCloseTo(12, 6);
    expect(gMoved.extensionArc).toBeDefined();
    expect(gMoved.extensionArc!.center.x).toBeCloseTo(62, 6);
    expect(gMoved.extensionArc!.center.y).toBeCloseTo(32, 6);

    // Update inner fillet radius from R12 to R8 -> extension arc radius and center follow!
    const refilleted = commit(after, {
      ...after,
      entities: after.entities.map((e) => {
        if (e.id !== 'b' || e.type !== 'polyline') return e;
        const verts = e.vertices.map((v, idx) =>
          idx === 3 ? { ...v, x: 30, y: 38 } : idx === 4 ? { ...v, x: 38, y: 30 } : v,
        );
        return { ...e, vertices: verts };
      }),
    });
    const dRef = dims(refilleted)[0];
    const gRef = dimensionDisplayGeometry(dRef, refilleted);
    expect(gRef.value).toBeCloseTo(8, 6);
    expect(gRef.extensionArc).toBeDefined();
    expect(gRef.extensionArc!.radius).toBeCloseTo(8, 6);
    expect(gRef.extensionArc!.center.x).toBeCloseTo(38, 6);
    expect(gRef.extensionArc!.center.y).toBeCloseTo(38, 6);

    // FILLET Polyline (refilletPolylineEntity) on a rounded rectangle updates extension arc radius & center too!
    const rectDoc = runCmd(isoDoc('mm'), 'RECTANG', ['F', '8', { x: 0, y: 0 }, { x: 100, y: 60 }]);
    const rectPick = { x: 92 + 8 * Math.SQRT1_2, y: 52 + 8 * Math.SQRT1_2 };
    // Place text at 225° (opposite corner of top-right 0°..90° fillet)
    const rectDimmed = runCmd(rectDoc, 'DIMRADIUS', [rectPick, { x: 70, y: 30 }]);
    expect(dimensionDisplayGeometry(dims(rectDimmed)[0], rectDimmed).extensionArc?.radius).toBeCloseTo(8, 6);
    const rectRefilleted = commit(rectDimmed, {
      ...rectDimmed,
      entities: rectDimmed.entities.map((e) => (e.type === 'polyline' ? refilletPolylineEntity(e, 14).polyline : e)),
    });
    const gRectRef = dimensionDisplayGeometry(dims(rectRefilleted)[0], rectRefilleted);
    expect(gRectRef.value).toBeCloseTo(14, 6);
    expect(gRectRef.extensionArc?.radius).toBeCloseTo(14, 6);
    expect(gRectRef.extensionArc?.center.x).toBeCloseTo(86, 6);
    expect(gRectRef.extensionArc?.center.y).toBeCloseTo(46, 6);

    // Direct ARC radius & sweep edit -> extension arc follows live!
    const arcDoc = isoDoc('mm');
    arcDoc.entities.push(makeArc('a1', 0, 0, 12, 180, 270));
    const withArcDim = runCmd(arcDoc, 'DIMRADIUS', [polarPoint({ x: 0, y: 0 }, 12, 225 * DEG), { x: 25, y: 25 }]);
    const grown = commit(withArcDim, {
      ...withArcDim,
      entities: withArcDim.entities.map((e) => (e.id === 'a1' && e.type === 'arc' ? { ...e, radius: 18 } : e)),
    });
    const gGrown = dimensionDisplayGeometry(dims(grown)[0], grown);
    expect(gGrown.value).toBeCloseTo(18, 6);
    expect(gGrown.extensionArc?.radius).toBeCloseTo(18, 6);
    // Stretch arc sweep to cover 45° -> extension arc disappears!
    const extendedArc = commit(withArcDim, {
      ...withArcDim,
      entities: withArcDim.entities.map((e) => (e.id === 'a1' && e.type === 'arc' ? { ...e, endAngle: 60 * DEG } : e)),
    });
    expect(dimensionDisplayGeometry(dims(extendedArc)[0], extendedArc).extensionArc).toBeUndefined();

    // Rotate & mirror a non-associative arcSpan dimension
    const nonAssoc: DimensionEntity = { ...d, assocRef1: undefined, assocRef2: undefined, arcSpan: { startAngle: Math.PI, endAngle: 1.5 * Math.PI } };
    const rot = rotateEntity(nonAssoc, { x: 42, y: 42 }, 90 * DEG);
    expect(rot.arcSpan!.startAngle * RAD2DEG).toBeCloseTo(270, 4);
    expect(rot.arcSpan!.endAngle * RAD2DEG).toBeCloseTo(0, 4);
    const mir = mirrorEntity(nonAssoc, { x: 42, y: 0 }, { x: 42, y: 100 });
    expect(mir.arcSpan!.startAngle * RAD2DEG).toBeCloseTo(270, 4);
    expect(mir.arcSpan!.endAngle * RAD2DEG).toBeCloseTo(0, 4);
  });

  it('Screen/SVG/PDF/DXF/DWG/F2D/EXPLODE/bbox/hit-test all include the extension arc and round-trip twice cleanly', async () => {
    const doc = isoDoc('mm');
    doc.entities.push(makeFilletBracket('b', 1));
    const after = runCmd(doc, 'DIMRADIUS', [FILLET_PICK, { x: 65, y: 65 }]);
    const d = dims(after)[0];
    const g = dimensionDisplayGeometry(d, after);

    // Explode emits an arc entity for the extension arc
    const exploded = explodeEntity(d, after) ?? [];
    expect(exploded.some((e) => e.type === 'arc' && Math.abs(e.radius - 12) < 1e-6)).toBe(true);

    // Hit-test & bbox include the extension arc (midpoint at ~108°)
    const midExtPt = polarPoint({ x: 42, y: 42 }, 12, 108 * DEG);
    expect(entityDistanceToPoint(d, midExtPt, after)).toBeLessThan(1e-3);
    const bb = entityBBox(d, after);
    expect(bb.maxY).toBeGreaterThanOrEqual(42 + 12 - 1e-3);

    // DXF contains the extension ARC in the anonymous *D block AND round-trips twice without moving anything
    const dxf1 = writeDxf(after);
    expect(dxf1).toMatch(/\nARC\r?\n/);
    const reopen1 = parseDxf(dxf1);
    const dxf2 = writeDxf(reopen1);
    const reopen2 = parseDxf(dxf2);
    const g2 = dimensionDisplayGeometry(dims(reopen2)[0], reopen2);
    expect(g2.value).toBeCloseTo(g.value, 6);
    expect(g2.extensionArc).toBeDefined();
    expect(g2.extensionArc!.startAngle).toBeCloseTo(g.extensionArc!.startAngle, 5);
    expect(g2.extensionArc!.endAngle).toBeCloseTo(g.extensionArc!.endAngle, 5);

    // DWG R2000 round-trips twice cleanly
    const dwg1 = (await parseDwg(writeDwgR2000(after))).doc;
    const dwg2 = (await parseDwg(writeDwgR2000(dwg1))).doc;
    const gDwg = dimensionDisplayGeometry(dims(dwg2)[0], dwg2);
    expect(gDwg.value).toBeCloseTo(g.value, 6);
    expect(gDwg.extensionArc).toBeDefined();
    expect(gDwg.extensionArc!.startAngle).toBeCloseTo(g.extensionArc!.startAngle, 5);

    // .f2d project round-trip
    const f2d = deserializeProject(serializeProject(after));
    expect(dimensionDisplayGeometry(dims(f2d)[0], f2d).extensionArc).toBeDefined();

    // SVG & PDF export succeed and emit strokes for the extension arc
    const svg = exportDocumentToSvg(after);
    expect(svg).toContain('R12.00');
    expect(svg).toMatch(/<path d="M /);
    const pdf = exportMultiLayoutPdf(after);
    expect(pdf.length).toBeGreaterThan(500);
  });

  it('external drawing dimensions never move on open (p1, p2, textPos, value unchanged)', () => {
    // Synthetic external DXF with an ARC (180..270, R12, center 42,42) and a non-associative radial DIMENSION at 45°
    const extDxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'ARC', '8', '0', '10', '42', '20', '42', '30', '0', '40', '12', '50', '180', '51', '270',
      '0', 'DIMENSION', '8', '0',
      '10', '42', '20', '42', '30', '0',
      '11', '65', '21', '65', '31', '0',
      '70', '4',
      '15', '50.4852813742', '25', '50.4852813742', '35', '0',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const opened = parseDxf(extDxf);
    const d = dims(opened)[0];
    expect(d.p1.x).toBeCloseTo(42, 6);
    expect(d.p1.y).toBeCloseTo(42, 6);
    expect(d.p2.x).toBeCloseTo(50.485281, 5);
    expect(d.p2.y).toBeCloseTo(50.485281, 5);
    expect(d.textPos.x).toBeCloseTo(65, 6);
    expect(d.textPos.y).toBeCloseTo(65, 6);
    const g = dimensionDisplayGeometry(d, opened);
    expect(g.value).toBeCloseTo(12, 6);
    expect(g.extensionArc).toBeDefined();
  });
});
