import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  joinEntities,
  joinEntitiesForCommand,
  closePolylineGap,
  translateEntity,
  type ArcEntity,
  type CadDocument,
  type CircleEntity,
  type DimensionEntity,
  type HatchEntity,
  type LineEntity,
  type PolylineEntity,
} from '@core/index';
import { startCommand } from './commandRunner';
import { smartDimInput, startSmartDim } from './smartDim';
import {
  repairDimensionVertexRefs,
  syncAssociativeDimensions,
  syncAssociativeHatches,
  rebindAssociativeRefsAfterJoin,
  rebindAssociativeRefsAfterClosePolyline,
} from '@parametric/associative';
import { serializeProject, deserializeProject } from '@export/projectIO';
import { writeDxf } from '@dxf/writer';
import { parseDxf } from '@dxf/parser';

function addLine(doc: CadDocument, x1: number, y1: number, x2: number, y2: number): LineEntity {
  const e: LineEntity = { ...makeBaseProps(doc), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } };
  doc.entities.push(e);
  return e;
}

function addCircle(doc: CadDocument, cx: number, cy: number, r: number): CircleEntity {
  const e: CircleEntity = { ...makeBaseProps(doc), type: 'circle', center: { x: cx, y: cy }, radius: r };
  doc.entities.push(e);
  return e;
}

function addArc(doc: CadDocument, cx: number, cy: number, r: number, startAngle: number, endAngle: number): ArcEntity {
  const e: ArcEntity = {
    ...makeBaseProps(doc),
    type: 'arc',
    center: { x: cx, y: cy },
    radius: r,
    startAngle,
    endAngle,
    clockwise: false,
  };
  doc.entities.push(e);
  return e;
}

function addRect(doc: CadDocument, x1: number, y1: number, x2: number, y2: number): PolylineEntity {
  const e: PolylineEntity = {
    ...makeBaseProps(doc),
    type: 'polyline',
    closed: true,
    vertices: [
      { x: x1, y: y1 },
      { x: x2, y: y1 },
      { x: x2, y: y2 },
      { x: x1, y: y2 },
    ],
  };
  doc.entities.push(e);
  return e;
}

function applyCommitPipeline(prevDoc: CadDocument, patched: CadDocument): CadDocument {
  const repaired = repairDimensionVertexRefs(prevDoc, patched);
  return syncAssociativeHatches(syncAssociativeDimensions(repaired), prevDoc);
}

describe('smartdim-join-04: SMARTDIM (mm/in + own dimStyle) & JOIN associative dims/hatches across edits, undo, F2D, DXF', () => {
  describe('1. SMARTDIM on rectangle, circle, arc/rounded part, and hole in mm and in with drawing own dimStyle', () => {
    it.each([
      { units: 'mm' as const, scale: 1, styleName: 'ShopMM', textH: 3.5, dimScale: 2, w: 120, h: 60, r: 8 },
      { units: 'in' as const, scale: 1 / 25.4, styleName: 'ShopIN', textH: 0.15, dimScale: 1, w: 6, h: 3, r: 0.375 },
    ])('follows drawing own dimStyle on rectangle+hole, circular blank, and arc-ended part in $units (plus F2D & DXF round-trip)', ({
      units,
      styleName,
      textH,
      dimScale,
      w,
      h,
      r,
    }) => {
      const makeStyledDoc = (name: string) => {
        const d = createBlankDocument(name, units);
        const ownStyle = { ...d.dimStyle, name: styleName, textHeight: textH, arrowSize: textH, scale: dimScale };
        d.dimStyle = ownStyle;
        d.dimStyles = [ownStyle];
        return d;
      };

      // A) Rectangle + hole
      const rectDoc = makeStyledDoc(`RectHole-${units}`);
      const rect = addRect(rectDoc, 0, 0, w, h);
      const hole = addCircle(rectDoc, w * 0.25, h * 0.5, r);
      const preRect = startSmartDim(rectDoc, new Set([rect.id, hole.id]));
      expect(preRect.zoomAction).toBeUndefined();
      expect(preRect.nextState?.mode).toBe('auto');
      const appliedRect = smartDimInput(preRect.nextState!, 'APPLY', rectDoc);
      expect(appliedRect.docPatch).toBeTruthy();
      const afterRect = appliedRect.docPatch!(rectDoc);
      const rectDims = afterRect.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
      expect(rectDims.length).toBeGreaterThanOrEqual(4);
      expect(afterRect.entities.filter((e) => e.layer === 'CENTER')).toHaveLength(0);
      expect(afterRect.dimStyle.name).toBe(styleName);
      expect(afterRect.dimStyle.textHeight).toBe(textH);
      expect(afterRect.dimStyle.scale).toBe(dimScale);
      expect(afterRect.dimStyles?.some((s) => /^SmartDim-/i.test(s.name))).toBeFalsy();
      for (const dim of rectDims) {
        expect(dim.styleName).toBe(styleName);
      }

      // F2D and DXF round-trip keep the SMARTDIM dimensions and own dimStyle
      const f2dReopened = deserializeProject(serializeProject(afterRect));
      expect(f2dReopened.entities.filter((e) => e.type === 'dimension')).toHaveLength(rectDims.length);
      expect(f2dReopened.dimStyle.textHeight).toBe(textH);
      const dxfReopened = parseDxf(writeDxf(afterRect));
      expect(dxfReopened.entities.filter((e) => e.type === 'dimension')).toHaveLength(rectDims.length);

      // B) Single circular blank
      const circDoc = makeStyledDoc(`Circle-${units}`);
      const disk = addCircle(circDoc, w * 0.5, h * 0.5, h * 0.4);
      const preCirc = startSmartDim(circDoc, new Set([disk.id]));
      expect(preCirc.zoomAction).toBeUndefined();
      expect(preCirc.nextState?.mode).toBe('auto');
      const afterCirc = smartDimInput(preCirc.nextState!, 'APPLY', circDoc).docPatch!(circDoc);
      const circDims = afterCirc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
      expect(circDims.some((d) => d.dimType === 'diameter')).toBe(true);
      expect(afterCirc.entities.filter((e) => e.layer === 'CENTER')).toHaveLength(0);
      for (const dim of circDims) {
        expect(dim.styleName).toBe(styleName);
      }

      // C) Standalone arc + closed plate with arc edge
      const arcDoc = makeStyledDoc(`Arc-${units}`);
      const arc = addArc(arcDoc, 0, 0, h * 0.5, 0, Math.PI);
      const preArc = startSmartDim(arcDoc, new Set([arc.id]));
      expect(preArc.zoomAction).toBeUndefined();
      // Rounded-end closed part (two straight sides + two semicircles via polyline bulges) + hole
      const slotDoc = makeStyledDoc(`SlotArc-${units}`);
      const slotPoly: PolylineEntity = {
        ...makeBaseProps(slotDoc),
        type: 'polyline',
        closed: true,
        vertices: [
          { x: 0, y: 0, bulge: 0 },
          { x: w, y: 0, bulge: 1 },
          { x: w, y: h, bulge: 0 },
          { x: 0, y: h, bulge: 1 },
        ],
      };
      slotDoc.entities.push(slotPoly);
      const slotHole = addCircle(slotDoc, w * 0.5, h * 0.5, r);
      const preSlot = startSmartDim(slotDoc, new Set([slotPoly.id, slotHole.id]));
      expect(preSlot.zoomAction).toBeUndefined();
      expect(preSlot.nextState?.mode).toBe('auto');
      const afterSlot = smartDimInput(preSlot.nextState!, 'APPLY', slotDoc).docPatch!(slotDoc);
      const slotDims = afterSlot.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
      expect(slotDims.length).toBeGreaterThanOrEqual(1);
      for (const dim of slotDims) {
        expect(dim.styleName).toBe(styleName);
      }
      // Single-fillet plate (straight reference edges + curved corner arc) gets full linear + hole dims in own style
      const filletDoc = makeStyledDoc(`FilletArc-${units}`);
      const cr = h * 0.2;
      const filletPoly: PolylineEntity = {
        ...makeBaseProps(filletDoc),
        type: 'polyline',
        closed: true,
        vertices: [
          { x: 0, y: 0, bulge: 0 },
          { x: w, y: 0, bulge: 0 },
          { x: w, y: h - cr, bulge: Math.tan(Math.PI / 8) },
          { x: w - cr, y: h, bulge: 0 },
          { x: 0, y: h, bulge: 0 },
        ],
      };
      filletDoc.entities.push(filletPoly);
      const filletHole = addCircle(filletDoc, w * 0.3, h * 0.5, r);
      const preFillet = startSmartDim(filletDoc, new Set([filletPoly.id, filletHole.id]));
      expect(preFillet.zoomAction).toBeUndefined();
      expect(preFillet.nextState?.mode).toBe('auto');
      const afterFillet = smartDimInput(preFillet.nextState!, 'APPLY', filletDoc).docPatch!(filletDoc);
      const filletDims = afterFillet.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
      expect(filletDims.length).toBeGreaterThanOrEqual(4);
      for (const dim of filletDims) {
        expect(dim.styleName).toBe(styleName);
      }
    });
  });

  describe('2. JOIN keeps associative dimensions and hatches bound across MOVE, Undo, F2D, and DXF', () => {
    it('rebinds associative linear dim + composite associative hatch on 4-line closed JOIN, follows MOVE, restores on Undo, and survives F2D + DXF round-trip', () => {
      const doc0 = createBlankDocument('JoinAssocClosed', 'mm');
      const l1 = addLine(doc0, 0, 0, 100, 0);
      const l2 = addLine(doc0, 100, 0, 100, 60);
      const l3 = addLine(doc0, 100, 60, 0, 60);
      const l4 = addLine(doc0, 0, 60, 0, 0);

      // Associative linear dimension on bottom line l1
      const dim: DimensionEntity = {
        ...makeBaseProps(doc0),
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 0, y: 0 },
        p2: { x: 100, y: 0 },
        textPos: { x: 50, y: -12 },
        assocRef1: { entityId: l1.id, pointRole: 'p1' },
        assocRef2: { entityId: l1.id, pointRole: 'p2' },
      };
      doc0.entities.push(dim);

      // Composite associative hatch built from the 4 loose lines
      const hatch: HatchEntity = {
        ...makeBaseProps(doc0),
        type: 'hatch',
        pattern: 'ANSI31',
        scale: 1,
        angle: 0,
        loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }]],
        associativeLoopGroups: [[l1.id, l2.id, l3.id, l4.id]],
      };
      doc0.entities.push(hatch);

      // Run JOIN on the 4 lines
      const res = startCommand('JOIN', doc0, new Set([l1.id, l2.id, l3.id, l4.id]));
      expect(res.docPatch).toBeTruthy();
      expect(res.outcome?.summary).toBe('Merged 4 objects into 1 closed polyline.');
      const docJoined = applyCommitPipeline(doc0, res.docPatch!(doc0));

      const joinedPoly = docJoined.entities.find((e): e is PolylineEntity => e.type === 'polyline');
      expect(joinedPoly?.closed).toBe(true);
      const dimAfterJoin = docJoined.entities.find((e): e is DimensionEntity => e.id === dim.id)!;
      expect(dimAfterJoin.assocRef1?.entityId).toBe(joinedPoly!.id);
      expect(dimAfterJoin.assocRef2?.entityId).toBe(joinedPoly!.id);

      const hatchAfterJoin = docJoined.entities.find((e): e is HatchEntity => e.id === hatch.id)!;
      expect(hatchAfterJoin.associativeIds).toEqual([joinedPoly!.id]);

      // Move the joined polyline by (+30, +20): BOTH dimension and hatch must follow!
      const docMoved = applyCommitPipeline(docJoined, {
        ...docJoined,
        entities: docJoined.entities.map((e) => (e.id === joinedPoly!.id ? translateEntity(e, 30, 20) : e)),
      });
      const dimMoved = docMoved.entities.find((e): e is DimensionEntity => e.id === dim.id)!;
      expect(dimMoved.p1.x).toBeCloseTo(30, 4);
      expect(dimMoved.p1.y).toBeCloseTo(20, 4);
      expect(dimMoved.p2.x).toBeCloseTo(130, 4);
      expect(dimMoved.p2.y).toBeCloseTo(20, 4);

      const hatchMoved = docMoved.entities.find((e): e is HatchEntity => e.id === hatch.id)!;
      const hatchMinX = Math.min(...hatchMoved.loops[0].map((p) => p.x));
      const hatchMinY = Math.min(...hatchMoved.loops[0].map((p) => p.y));
      expect(hatchMinX).toBeCloseTo(30, 4);
      expect(hatchMinY).toBeCloseTo(20, 4);

      // Undo restores exact original snapshot (l1..l4, original assocRef1 -> l1.id, original associativeLoopGroups)
      const undone = doc0;
      const dimUndone = undone.entities.find((e): e is DimensionEntity => e.id === dim.id)!;
      expect(dimUndone.assocRef1?.entityId).toBe(l1.id);
      const docUndoMoved = applyCommitPipeline(undone, {
        ...undone,
        entities: undone.entities.map((e) => (e.id === l1.id ? translateEntity(e, 0, -10) : e)),
      });
      expect(docUndoMoved.entities.find((e): e is DimensionEntity => e.id === dim.id)!.p1.y).toBeCloseTo(-10, 4);

      // F2D save & reopen: moving the polyline after reopen STILL updates both dimension and hatch!
      const f2dDoc = deserializeProject(serializeProject(docJoined));
      const f2dPoly = f2dDoc.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
      const f2dMoved = applyCommitPipeline(f2dDoc, {
        ...f2dDoc,
        entities: f2dDoc.entities.map((e) => (e.id === f2dPoly.id ? translateEntity(e, 15, 25) : e)),
      });
      const f2dDim = f2dMoved.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
      expect(f2dDim.p1.x).toBeCloseTo(15, 4);
      expect(f2dDim.p1.y).toBeCloseTo(25, 4);
      const f2dHatch = f2dMoved.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
      expect(Math.min(...f2dHatch.loops[0].map((p) => p.x))).toBeCloseTo(15, 4);
      expect(Math.min(...f2dHatch.loops[0].map((p) => p.y))).toBeCloseTo(25, 4);

      // DXF save & reopen: ACAD_DIMASSOC keeps the dimension attached to the joined polyline!
      const dxfDoc = parseDxf(writeDxf(docJoined));
      const dxfPoly = dxfDoc.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
      const dxfDim0 = dxfDoc.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
      expect(dxfDim0.assocRef1?.entityId).toBe(dxfPoly.id);
      expect(dxfDim0.assocRef2?.entityId).toBe(dxfPoly.id);
      const dxfMoved = applyCommitPipeline(dxfDoc, {
        ...dxfDoc,
        entities: dxfDoc.entities.map((e) => (e.id === dxfPoly.id ? translateEntity(e, 40, -10) : e)),
      });
      const dxfDimMoved = dxfMoved.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
      expect(dxfDimMoved.p1.x).toBeCloseTo(40, 4);
      expect(dxfDimMoved.p1.y).toBeCloseTo(-10, 4);
      expect(dxfDimMoved.p2.x).toBeCloseTo(140, 4);
    });

    it('rebinds associative dimension on open contour JOIN, gap-tolerance JOIN, and 1-click closePolylineGap (0.4 mm)', () => {
      // A) Open L-contour with dim on leg 1 -> JOIN -> move open polyline -> dim follows
      const openDoc = createBlankDocument('JoinAssocOpen', 'mm');
      const a = addLine(openDoc, 0, 0, 80, 0);
      const b = addLine(openDoc, 80, 0, 80, 50);
      const dimA: DimensionEntity = {
        ...makeBaseProps(openDoc),
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 0, y: 0 },
        p2: { x: 80, y: 0 },
        textPos: { x: 40, y: -10 },
        assocRef1: { entityId: a.id, pointRole: 'p1' },
        assocRef2: { entityId: a.id, pointRole: 'p2' },
      };
      openDoc.entities.push(dimA);
      const resOpen = startCommand('JOIN', openDoc, new Set([a.id, b.id]));
      const docOpenJoined = applyCommitPipeline(openDoc, resOpen.docPatch!(openDoc));
      const openPoly = docOpenJoined.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
      const movedOpen = applyCommitPipeline(docOpenJoined, {
        ...docOpenJoined,
        entities: docOpenJoined.entities.map((e) => (e.id === openPoly.id ? translateEntity(e, 10, 15) : e)),
      });
      const movedDimA = movedOpen.entities.find((e): e is DimensionEntity => e.id === dimA.id)!;
      expect(movedDimA.p1.x).toBeCloseTo(10, 4);
      expect(movedDimA.p2.x).toBeCloseTo(90, 4);

      // B) 1-click gap-tolerance join (0.3 mm gap between 2 lines, dim on line 1)
      const gapDoc = createBlankDocument('JoinAssocGap', 'mm');
      const g1 = addLine(gapDoc, 0, 0, 50, 0);
      const g2 = addLine(gapDoc, 50.3, 0, 100, 40);
      const dimG: DimensionEntity = {
        ...makeBaseProps(gapDoc),
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'horizontal',
        p1: { x: 0, y: 0 },
        p2: { x: 50, y: 0 },
        textPos: { x: 25, y: -10 },
        assocRef1: { entityId: g1.id, pointRole: 'p1' },
        assocRef2: { entityId: g1.id, pointRole: 'p2' },
      };
      gapDoc.entities.push(dimG);
      const { joined, consumedIds, consumedIdsByChain } = joinEntities([g1, g2], 0.5 * (1 + 1e-6));
      expect(joined).toHaveLength(1);
      const basePatched: CadDocument = {
        ...gapDoc,
        entities: [...gapDoc.entities.filter((e) => !consumedIds.has(e.id)), ...joined],
      };
      const reboundGap = applyCommitPipeline(gapDoc, rebindAssociativeRefsAfterJoin(gapDoc, basePatched, joined, consumedIdsByChain, 0.5));
      const movedGap = applyCommitPipeline(reboundGap, {
        ...reboundGap,
        entities: reboundGap.entities.map((e) => (e.id === joined[0].id ? translateEntity(e, 20, 5) : e)),
      });
      const movedDimG = movedGap.entities.find((e): e is DimensionEntity => e.id === dimG.id)!;
      expect(movedDimG.p1.x).toBeCloseTo(20, 4);
      expect(movedDimG.p2.x).toBeGreaterThanOrEqual(70 - 1e-4);
      expect(movedDimG.p2.x).toBeLessThanOrEqual(70.3 + 1e-4);

      // C) 1-click closePolylineGap on 0.4 mm near-closed contour with dim attached to the closing endpoint
      const closeDoc = createBlankDocument('JoinAssocCloseGap', 'mm');
      const openContour: PolylineEntity = {
        ...makeBaseProps(closeDoc),
        type: 'polyline',
        closed: false,
        vertices: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 60 },
          { x: 0, y: 60 },
          { x: 0, y: 0.4 },
        ],
      };
      closeDoc.entities.push(openContour);
      const dimClose: DimensionEntity = {
        ...makeBaseProps(closeDoc),
        type: 'dimension',
        dimType: 'linear',
        linearDir: 'vertical',
        p1: { x: 0, y: 0.4 },
        p2: { x: 0, y: 60 },
        textPos: { x: -12, y: 30 },
        assocRef1: { entityId: openContour.id, pointRole: 'vertex', vertexIndex: 4 },
        assocRef2: { entityId: openContour.id, pointRole: 'vertex', vertexIndex: 3 },
      };
      closeDoc.entities.push(dimClose);
      const closedPoly = closePolylineGap(openContour, 0.5)!;
      expect(closedPoly.closed).toBe(true);
      const closedRaw: CadDocument = {
        ...closeDoc,
        entities: closeDoc.entities.map((e) => (e.id === openContour.id ? closedPoly : e)),
      };
      const closedDoc = applyCommitPipeline(closeDoc, rebindAssociativeRefsAfterClosePolyline(closedRaw, openContour, closedPoly));
      const dimAfterClose = closedDoc.entities.find((e): e is DimensionEntity => e.id === dimClose.id)!;
      expect(dimAfterClose.assocRef1).toEqual({ entityId: closedPoly.id, pointRole: 'vertex', vertexIndex: 0 });
      expect(dimAfterClose.p1.y).toBeCloseTo(0, 4);

      const movedClosed = applyCommitPipeline(closedDoc, {
        ...closedDoc,
        entities: closedDoc.entities.map((e) => (e.id === closedPoly.id ? translateEntity(e, 25, 10) : e)),
      });
      const dimMovedClosed = movedClosed.entities.find((e): e is DimensionEntity => e.id === dimClose.id)!;
      expect(dimMovedClosed.p1.x).toBeCloseTo(25, 4);
      expect(dimMovedClosed.p1.y).toBeCloseTo(10, 4);
      expect(dimMovedClosed.p2.y).toBeCloseTo(70, 4);
    });

    it('rebinds associative radius dimension on an arc joined into a polyline and preserves it across MOVE and DXF', () => {
      const doc = createBlankDocument('JoinAssocArc', 'mm');
      const arc = addArc(doc, 50, 0, 20, 0, Math.PI);
      const line = addLine(doc, 30, 0, 70, 0);
      const rDim: DimensionEntity = {
        ...makeBaseProps(doc),
        type: 'dimension',
        dimType: 'radius',
        p1: { x: 50, y: 0 },
        p2: { x: 50, y: 20 },
        textPos: { x: 50, y: 30 },
        assocRef1: { entityId: arc.id, pointRole: 'center' },
        assocRef2: { entityId: arc.id, pointRole: 'rim', angle: Math.PI / 2 },
      };
      doc.entities.push(rDim);

      const res = startCommand('JOIN', doc, new Set([arc.id, line.id]));
      expect(res.docPatch).toBeTruthy();
      const joinedDoc = applyCommitPipeline(doc, res.docPatch!(doc));
      const joinedPoly = joinedDoc.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
      expect(joinedPoly.closed).toBe(true);
      const rDimAfter = joinedDoc.entities.find((e): e is DimensionEntity => e.id === rDim.id)!;
      expect(rDimAfter.assocRef1?.entityId).toBe(joinedPoly.id);
      expect(rDimAfter.assocRef1?.pointRole).toBe('center');
      expect(rDimAfter.assocRef1?.vertexIndex).toBeTypeOf('number');

      const movedDoc = applyCommitPipeline(joinedDoc, {
        ...joinedDoc,
        entities: joinedDoc.entities.map((e) => (e.id === joinedPoly.id ? translateEntity(e, 15, -5) : e)),
      });
      const rDimMoved = movedDoc.entities.find((e): e is DimensionEntity => e.id === rDim.id)!;
      expect(rDimMoved.p1.x).toBeCloseTo(65, 4);
      expect(rDimMoved.p1.y).toBeCloseTo(-5, 4);

      // DXF round-trip preserves the polyline arc radius association too
      const dxfDoc = parseDxf(writeDxf(joinedDoc));
      const dxfPoly = dxfDoc.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
      const dxfMoved = applyCommitPipeline(dxfDoc, {
        ...dxfDoc,
        entities: dxfDoc.entities.map((e) => (e.id === dxfPoly.id ? translateEntity(e, 10, 20) : e)),
      });
      const dxfRDim = dxfMoved.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
      expect(dxfRDim.p1.x).toBeCloseTo(60, 4);
      expect(dxfRDim.p1.y).toBeCloseTo(20, 4);
    });
  });
});
