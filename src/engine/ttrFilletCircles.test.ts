import { describe, expect, it } from 'vitest';
import { arcEndpoints, circleFromTTR, dist, polarPoint } from '@geom/index';
import { createBlankDocument, makeBaseProps } from '@core/index';
import type { ArcEntity, CadDocument, CircleEntity, LineEntity } from '@core/types';
import { deserializeProject, serializeProject } from '@export/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

function twoHubsDoc(units: CadDocument['settings']['units'] = 'mm', scale = 1, offset = { x: 0, y: 0 }): CadDocument {
  const doc = createBlankDocument();
  doc.settings.units = units;
  const b = () => makeBaseProps(doc);
  doc.entities = [
    {
      ...b(),
      id: 'hub1',
      type: 'circle',
      center: { x: offset.x + 0 * scale, y: offset.y + 0 * scale },
      radius: 20 * scale,
    },
    {
      ...b(),
      id: 'hub2',
      type: 'circle',
      center: { x: offset.x + 120 * scale, y: offset.y + 30 * scale },
      radius: 12 * scale,
    },
  ];
  return doc;
}

describe('Point A — CIRCLE Tan-Tan-Radius (tangent-point distance selection)', () => {
  it('picks the outer tangent circle over hubs (0,0) R20 and (120,30) R12 at R60 for clicks (0,20) and (120,42)', () => {
    const c1 = { kind: 'circle' as const, center: { x: 0, y: 0 }, radius: 20 };
    const c2 = { kind: 'circle' as const, center: { x: 120, y: 30 }, radius: 12 };
    const res = circleFromTTR(c1, c2, 60, { x: 0, y: 20 }, { x: 120, y: 42 });
    expect(res).not.toBeNull();
    expect(res!.radius).toBeCloseTo(60, 6);
    expect(res!.center.x).toBeCloseTo(54.078228, 4);
    expect(res!.center.y).toBeCloseTo(58.953755, 4);
    expect(dist(res!.center, c1.center)).toBeCloseTo(80, 5);
    expect(dist(res!.center, c2.center)).toBeCloseTo(72, 5);
  });

  it('picks the enclosing tangent circle at R100 when clicking the outer sides of both hubs', () => {
    const c1 = { kind: 'circle' as const, center: { x: 0, y: 0 }, radius: 20 };
    const c2 = { kind: 'circle' as const, center: { x: 120, y: 30 }, radius: 12 };
    const res = circleFromTTR(c1, c2, 100, { x: -16, y: 12 }, { x: 130, y: 37 });
    expect(res).not.toBeNull();
    expect(res!.radius).toBeCloseTo(100, 6);
    expect(dist(res!.center, c1.center)).toBeCloseTo(80, 4);
    expect(dist(res!.center, c2.center)).toBeCloseTo(88, 4);
    expect(res!.center.y).toBeLessThan(0);
  });

  it('picks internal tangency inside a larger circle when clicks lie on the internal tangent points', () => {
    const outer = { kind: 'circle' as const, center: { x: 0, y: 0 }, radius: 50 };
    const inner = { kind: 'circle' as const, center: { x: 20, y: 0 }, radius: 10 };
    const res = circleFromTTR(outer, inner, 15, { x: 35, y: 35 }, { x: 22, y: 10 });
    expect(res).not.toBeNull();
    expect(dist(res!.center, outer.center)).toBeCloseTo(35, 5);
    expect(dist(res!.center, inner.center)).toBeCloseTo(25, 5);
    expect(res!.center.y).toBeGreaterThan(0);
  });

  it('picks the matching line-circle tangent side symmetrically for either primitive order', () => {
    const seg = { kind: 'segment' as const, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
    const cir = { kind: 'circle' as const, center: { x: 50, y: 40 }, radius: 15 };
    const left1 = circleFromTTR(seg, cir, 20, { x: 10, y: 0 }, { x: 35, y: 40 });
    const left2 = circleFromTTR(cir, seg, 20, { x: 35, y: 40 }, { x: 10, y: 0 });
    expect(left1).not.toBeNull();
    expect(left2).not.toBeNull();
    expect(left1!.center.x).toBeLessThan(50);
    expect(left1!.center.y).toBeCloseTo(20, 5);
    expect(dist(left1!.center, cir.center)).toBeCloseTo(35, 5);
    expect(left2!.center.x).toBeCloseTo(left1!.center.x, 5);
    expect(left2!.center.y).toBeCloseTo(left1!.center.y, 5);

    const right = circleFromTTR(seg, cir, 20, { x: 90, y: 0 }, { x: 65, y: 40 });
    expect(right).not.toBeNull();
    expect(right!.center.x).toBeGreaterThan(50);
    expect(right!.center.y).toBeCloseTo(20, 5);
  });

  it('handles touching circles, overlapping circles, and impossible radii cleanly', () => {
    const touch1 = { kind: 'circle' as const, center: { x: 0, y: 0 }, radius: 20 };
    const touch2 = { kind: 'circle' as const, center: { x: 40, y: 0 }, radius: 20 };
    const touchRes = circleFromTTR(touch1, touch2, 10, { x: 13, y: 15 }, { x: 27, y: 15 });
    expect(touchRes).not.toBeNull();
    expect(touchRes!.center.x).toBeCloseTo(20, 5);
    expect(touchRes!.center.y).toBeCloseTo(Math.sqrt(500), 4);

    const ov1 = { kind: 'circle' as const, center: { x: 0, y: 0 }, radius: 20 };
    const ov2 = { kind: 'circle' as const, center: { x: 25, y: 0 }, radius: 20 };
    const ovRes = circleFromTTR(ov1, ov2, 10, { x: 8, y: 18 }, { x: 17, y: 18 });
    expect(ovRes).not.toBeNull();
    expect(ovRes!.center.x).toBeCloseTo(12.5, 5);
    expect(ovRes!.center.y).toBeCloseTo(Math.sqrt(900 - 156.25), 4);

    // Disjoint circles separated by 88 units cannot be bridged externally or internally by R=10
    const far1 = { kind: 'circle' as const, center: { x: 0, y: 0 }, radius: 20 };
    const far2 = { kind: 'circle' as const, center: { x: 120, y: 30 }, radius: 12 };
    expect(circleFromTTR(far1, far2, 10, { x: 0, y: 20 }, { x: 120, y: 42 })).toBeNull();
  });

  it.each([
    { label: 'mm', units: 'mm' as const, scale: 1, offset: { x: 0, y: 0 } },
    { label: 'cm', units: 'cm' as const, scale: 0.1, offset: { x: 0, y: 0 } },
    { label: 'm', units: 'm' as const, scale: 0.001, offset: { x: 0, y: 0 } },
    { label: 'in', units: 'in' as const, scale: 1 / 25.4, offset: { x: 0, y: 0 } },
    { label: 'negative coords', units: 'mm' as const, scale: 1, offset: { x: -5000, y: -3000 } },
    { label: 'large UTM coords', units: 'mm' as const, scale: 1, offset: { x: 500000, y: 6200000 } },
  ])('runs CIRCLE TTR via typed coordinates in $label', ({ units, scale, offset }) => {
    const doc = twoHubsDoc(units, scale, offset);
    const tol = 2 * scale;
    let st = startCommand('CIRCLE', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'TTR', doc, null, tol).nextState!;
    st = handleCommandInput(st, `${offset.x},${offset.y + 20 * scale}`, doc, null, tol).nextState!;
    st = handleCommandInput(st, `${offset.x + 120 * scale},${offset.y + 42 * scale}`, doc, null, tol).nextState!;
    const done = handleCommandInput(st, String(60 * scale), doc, null, tol);
    expect(done.pushUndo).toBe(true);
    expect(done.docPatch).toBeDefined();
    const after = done.docPatch!(doc);
    expect(after.entities).toHaveLength(3);
    const created = after.entities[2] as CircleEntity;
    expect(created.type).toBe('circle');
    expect(created.radius).toBeCloseTo(60 * scale, 4);
    expect(created.center.x).toBeCloseTo(offset.x + 54.078228 * scale, 2);
    expect(created.center.y).toBeCloseTo(offset.y + 58.953755 * scale, 2);
  });

  it('allows CIRCLE TTR against locked-layer reference circles and circles inside blocks', () => {
    // Locked layer reference
    const lockedDoc = twoHubsDoc('mm');
    lockedDoc.layers = [...lockedDoc.layers, { ...lockedDoc.layers[0], name: 'REF_LOCK', locked: true }];
    lockedDoc.entities = lockedDoc.entities.map((e) => ({ ...e, layer: 'REF_LOCK' }));
    let st = startCommand('CIRCLE', lockedDoc, new Set()).nextState!;
    st = handleCommandInput(st, 'TTR', lockedDoc, null, 2).nextState!;
    st = handleCommandInput(st, '0,20', lockedDoc, null, 2).nextState!;
    st = handleCommandInput(st, '120,42', lockedDoc, null, 2).nextState!;
    const resLocked = handleCommandInput(st, '60', lockedDoc, null, 2);
    expect(resLocked.docPatch).toBeDefined();
    const createdLocked = resLocked.docPatch!(lockedDoc).entities[2] as CircleEntity;
    expect(createdLocked.center.x).toBeCloseTo(54.078228, 3);
    expect(createdLocked.center.y).toBeCloseTo(58.953755, 3);

    // Block references
    const blkDoc = createBlankDocument();
    const b = () => makeBaseProps(blkDoc);
    blkDoc.blocks['HUB_PAIR'] = {
      name: 'HUB_PAIR',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...b(), id: 'bh1', type: 'circle', center: { x: 0, y: 0 }, radius: 20 },
        { ...b(), id: 'bh2', type: 'circle', center: { x: 120, y: 30 }, radius: 12 },
      ],
    };
    blkDoc.entities = [
      { ...b(), id: 'ins1', type: 'insert', blockName: 'HUB_PAIR', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    ];
    let bst = startCommand('CIRCLE', blkDoc, new Set()).nextState!;
    bst = handleCommandInput(bst, 'TTR', blkDoc, null, 2).nextState!;
    bst = handleCommandInput(bst, '0,20', blkDoc, null, 2).nextState!;
    bst = handleCommandInput(bst, '120,42', blkDoc, null, 2).nextState!;
    const resBlk = handleCommandInput(bst, '60', blkDoc, null, 2);
    expect(resBlk.docPatch).toBeDefined();
    const createdBlk = resBlk.docPatch!(blkDoc).entities[1] as CircleEntity;
    expect(createdBlk.center.x).toBeCloseTo(54.078228, 3);
    expect(createdBlk.center.y).toBeCloseTo(58.953755, 3);
  });
});

function runFilletPair(
  doc: CadDocument,
  radius: number,
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  tol = 2,
) {
  const d = { ...doc, settings: { ...doc.settings, filletRadius: radius } };
  const start = startCommand('FILLET', d, new Set()).nextState!;
  const first = handleCommandPoint(start, p1, d, tol);
  if (!first.nextState || first.nextState.step !== 1) {
    return { first, second: null, doc: d };
  }
  const second = handleCommandPoint(first.nextState, p2, d, tol);
  return { first, second, doc: second.docPatch ? second.docPatch(d) : d };
}

function assertArcEndpointsTangentToCircle(arc: ArcEntity, circle: CircleEntity, tol = 1e-2) {
  const { start, end } = arcEndpoints(arc);
  const dStart = Math.abs(dist(start, circle.center) - circle.radius);
  const dEnd = Math.abs(dist(end, circle.center) - circle.radius);
  expect(Math.min(dStart, dEnd)).toBeLessThan(tol);
}

describe('Point B — FILLET between line-circle, arc-arc, arc-circle, and circle-circle', () => {
  it('fillets two circles (0,0) R20 and (120,30) R12 with R60 without trimming either circle', () => {
    const doc = twoHubsDoc('mm');
    const beforeCircles = JSON.stringify(doc.entities);
    const { first, second, doc: after } = runFilletPair(doc, 60, { x: 0, y: 20 }, { x: 120, y: 42 });
    expect(first.nextState?.step).toBe(1);
    expect(second?.pushUndo).toBe(true);
    expect(second?.docPatch).toBeDefined();
    expect(after.entities).toHaveLength(3);
    // Both original circles remain completely unchanged
    expect(JSON.stringify(after.entities.slice(0, 2))).toBe(beforeCircles);
    const filletArc = after.entities[2] as ArcEntity;
    expect(filletArc.type).toBe('arc');
    expect(filletArc.radius).toBeCloseTo(60, 5);
    expect(filletArc.center.x).toBeCloseTo(54.078228, 3);
    expect(filletArc.center.y).toBeCloseTo(58.953755, 3);
    assertArcEndpointsTangentToCircle(filletArc, after.entities[0] as CircleEntity);
    assertArcEndpointsTangentToCircle(filletArc, after.entities[1] as CircleEntity);
  });

  it('fillets circles for enclosing, internal, touching, and overlapping configurations', () => {
    // Enclosing R100 over two hubs
    const enc = runFilletPair(twoHubsDoc('mm'), 100, { x: -16, y: 12 }, { x: 130, y: 37 });
    expect(enc.second?.pushUndo).toBe(true);
    const encArc = enc.doc.entities[2] as ArcEntity;
    expect(encArc.type).toBe('arc');
    expect(encArc.center.y).toBeLessThan(0);
    expect(encArc.radius).toBeCloseTo(100, 5);
    assertArcEndpointsTangentToCircle(encArc, enc.doc.entities[0] as CircleEntity);
    assertArcEndpointsTangentToCircle(encArc, enc.doc.entities[1] as CircleEntity);

    // Internal (circle inside circle)
    const intDoc = createBlankDocument();
    const bi = () => makeBaseProps(intDoc);
    intDoc.entities = [
      { ...bi(), id: 'outer', type: 'circle', center: { x: 0, y: 0 }, radius: 50 },
      { ...bi(), id: 'inner', type: 'circle', center: { x: 20, y: 0 }, radius: 10 },
    ];
    const intRes = runFilletPair(intDoc, 15, { x: 35, y: 35 }, { x: 22, y: 10 });
    expect(intRes.second?.pushUndo).toBe(true);
    expect(intRes.doc.entities).toHaveLength(3);
    assertArcEndpointsTangentToCircle(intRes.doc.entities[2] as ArcEntity, intRes.doc.entities[0] as CircleEntity);
    assertArcEndpointsTangentToCircle(intRes.doc.entities[2] as ArcEntity, intRes.doc.entities[1] as CircleEntity);

    // Touching circles
    const touchDoc = createBlankDocument();
    const bt = () => makeBaseProps(touchDoc);
    touchDoc.entities = [
      { ...bt(), id: 't1', type: 'circle', center: { x: 0, y: 0 }, radius: 20 },
      { ...bt(), id: 't2', type: 'circle', center: { x: 40, y: 0 }, radius: 20 },
    ];
    const touchRes = runFilletPair(touchDoc, 10, { x: 13, y: 15 }, { x: 27, y: 15 });
    expect(touchRes.second?.pushUndo).toBe(true);
    const touchArc = touchRes.doc.entities[2] as ArcEntity;
    expect(touchArc.center.x).toBeCloseTo(20, 4);
    expect(touchArc.center.y).toBeCloseTo(Math.sqrt(500), 3);

    // Overlapping circles
    const ovDoc = createBlankDocument();
    const bo = () => makeBaseProps(ovDoc);
    ovDoc.entities = [
      { ...bo(), id: 'o1', type: 'circle', center: { x: 0, y: 0 }, radius: 20 },
      { ...bo(), id: 'o2', type: 'circle', center: { x: 25, y: 0 }, radius: 20 },
    ];
    const ovRes = runFilletPair(ovDoc, 10, { x: 8, y: 18 }, { x: 17, y: 18 });
    expect(ovRes.second?.pushUndo).toBe(true);
    expect(ovRes.doc.entities).toHaveLength(3);
    assertArcEndpointsTangentToCircle(ovRes.doc.entities[2] as ArcEntity, ovRes.doc.entities[0] as CircleEntity);
    assertArcEndpointsTangentToCircle(ovRes.doc.entities[2] as ArcEntity, ovRes.doc.entities[1] as CircleEntity);
  });

  it('fillets line and circle in both pick orders, trimming or extending the line while keeping the circle intact', () => {
    // Trimming a long line
    const docTrim = createBlankDocument();
    const b1 = () => makeBaseProps(docTrim);
    docTrim.entities = [
      { ...b1(), id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...b1(), id: 'c1', type: 'circle', center: { x: 100, y: 30 }, radius: 20 },
    ];
    const resLC = runFilletPair(docTrim, 10, { x: 20, y: 0 }, { x: 80, y: 30 });
    const resCL = runFilletPair(docTrim, 10, { x: 80, y: 30 }, { x: 20, y: 0 });
    for (const res of [resLC, resCL]) {
      expect(res.second?.pushUndo).toBe(true);
      expect(res.doc.entities).toHaveLength(3);
      const ln = res.doc.entities.find((e): e is LineEntity => e.id === 'l1')!;
      const cir = res.doc.entities.find((e): e is CircleEntity => e.id === 'c1')!;
      const arc = res.doc.entities.find((e): e is ArcEntity => e.type === 'arc')!;
      // Circle untouched
      expect(cir.center).toEqual({ x: 100, y: 30 });
      expect(cir.radius).toBe(20);
      // Line trimmed to tangent point x = 100 - sqrt(30^2 - 20^2) = 100 - sqrt(500) ≈ 77.6393
      const expectedTx = 100 - Math.sqrt(500);
      expect(ln.p1).toEqual({ x: 0, y: 0 });
      expect(ln.p2.x).toBeCloseTo(expectedTx, 3);
      expect(ln.p2.y).toBeCloseTo(0, 5);
      expect(arc.radius).toBeCloseTo(10, 5);
      assertArcEndpointsTangentToCircle(arc, cir);
    }

    // Extending a short line to the tangent point
    const docExt = createBlankDocument();
    const b2 = () => makeBaseProps(docExt);
    docExt.entities = [
      { ...b2(), id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 } },
      { ...b2(), id: 'c1', type: 'circle', center: { x: 100, y: 30 }, radius: 20 },
    ];
    const resExt = runFilletPair(docExt, 10, { x: 20, y: 0 }, { x: 80, y: 30 });
    expect(resExt.second?.pushUndo).toBe(true);
    const extLn = resExt.doc.entities.find((e): e is LineEntity => e.id === 'l1')!;
    expect(extLn.p2.x).toBeCloseTo(100 - Math.sqrt(500), 3);
    expect(extLn.p2.y).toBeCloseTo(0, 5);
  });

  it('fillets arc and circle in both pick orders, trimming or extending the arc while keeping the circle intact', () => {
    const doc = createBlankDocument();
    const b = () => makeBaseProps(doc);
    // Arc on left hub (0,0) R20 spanning 0°..180° (top semicircle), circle on right hub (120,30) R12
    doc.entities = [
      { ...b(), id: 'a1', type: 'arc', center: { x: 0, y: 0 }, radius: 20, startAngle: 0, endAngle: Math.PI, clockwise: false },
      { ...b(), id: 'c2', type: 'circle', center: { x: 120, y: 30 }, radius: 12 },
    ];
    const resAC = runFilletPair(doc, 60, { x: 0, y: 20 }, { x: 120, y: 42 });
    const resCA = runFilletPair(doc, 60, { x: 120, y: 42 }, { x: 0, y: 20 });
    for (const res of [resAC, resCA]) {
      expect(res.second?.pushUndo).toBe(true);
      expect(res.doc.entities).toHaveLength(3);
      const updArc = res.doc.entities.find((e): e is ArcEntity => e.id === 'a1')!;
      const cir = res.doc.entities.find((e): e is CircleEntity => e.id === 'c2')!;
      const filletArc = res.doc.entities.find((e): e is ArcEntity => e.type === 'arc' && e.id !== 'a1')!;
      // Circle untouched
      expect(cir.center).toEqual({ x: 120, y: 30 });
      expect(cir.radius).toBe(12);
      // Fillet arc exact center
      expect(filletArc.center.x).toBeCloseTo(54.078228, 3);
      expect(filletArc.center.y).toBeCloseTo(58.953755, 3);
      // Original arc trimmed so one endpoint meets filletArc's tangent point on a1
      const uEnds = arcEndpoints(updArc);
      const fEnds = arcEndpoints(filletArc);
      const minJoin = Math.min(
        dist(uEnds.start, fEnds.start),
        dist(uEnds.start, fEnds.end),
        dist(uEnds.end, fEnds.start),
        dist(uEnds.end, fEnds.end),
      );
      expect(minJoin).toBeLessThan(1e-3);
      assertArcEndpointsTangentToCircle(filletArc, cir);
    }

    // Extending a shorter arc (100°..180°) to meet the tangent point near ~47.5°
    const docExt = createBlankDocument();
    const be = () => makeBaseProps(docExt);
    docExt.entities = [
      { ...be(), id: 'a1', type: 'arc', center: { x: 0, y: 0 }, radius: 20, startAngle: (100 * Math.PI) / 180, endAngle: Math.PI, clockwise: false },
      { ...be(), id: 'c2', type: 'circle', center: { x: 120, y: 30 }, radius: 12 },
    ];
    const resExt = runFilletPair(docExt, 60, polarPoint({ x: 0, y: 0 }, 20, (110 * Math.PI) / 180), { x: 120, y: 42 });
    expect(resExt.second?.pushUndo).toBe(true);
    const extArc = resExt.doc.entities.find((e): e is ArcEntity => e.id === 'a1')!;
    const fArc = resExt.doc.entities.find((e): e is ArcEntity => e.type === 'arc' && e.id !== 'a1')!;
    const uEnds = arcEndpoints(extArc);
    const fEnds = arcEndpoints(fArc);
    expect(Math.min(dist(uEnds.start, fEnds.start), dist(uEnds.start, fEnds.end), dist(uEnds.end, fEnds.start), dist(uEnds.end, fEnds.end))).toBeLessThan(1e-3);
  });

  it('fillets two arcs with R>0 and forms a sharp corner with R=0 (including already-meeting no-op)', () => {
    const doc = createBlankDocument();
    const b = () => makeBaseProps(doc);
    doc.entities = [
      { ...b(), id: 'a1', type: 'arc', center: { x: 0, y: 0 }, radius: 20, startAngle: 0, endAngle: Math.PI, clockwise: false },
      { ...b(), id: 'a2', type: 'arc', center: { x: 120, y: 30 }, radius: 12, startAngle: 0, endAngle: Math.PI, clockwise: false },
    ];
    const res = runFilletPair(doc, 60, { x: 0, y: 20 }, { x: 120, y: 42 });
    expect(res.second?.pushUndo).toBe(true);
    expect(res.doc.entities).toHaveLength(3);
    const a1 = res.doc.entities.find((e): e is ArcEntity => e.id === 'a1')!;
    const a2 = res.doc.entities.find((e): e is ArcEntity => e.id === 'a2')!;
    const filletArc = res.doc.entities.find((e): e is ArcEntity => e.type === 'arc' && e.id !== 'a1' && e.id !== 'a2')!;
    expect(filletArc.center.x).toBeCloseTo(54.078228, 3);
    expect(filletArc.center.y).toBeCloseTo(58.953755, 3);
    const fEnds = arcEndpoints(filletArc);
    const e1 = arcEndpoints(a1);
    const e2 = arcEndpoints(a2);
    expect(Math.min(dist(e1.start, fEnds.start), dist(e1.start, fEnds.end), dist(e1.end, fEnds.start), dist(e1.end, fEnds.end))).toBeLessThan(1e-3);
    expect(Math.min(dist(e2.start, fEnds.start), dist(e2.start, fEnds.end), dist(e2.end, fEnds.start), dist(e2.end, fEnds.end))).toBeLessThan(1e-3);

    // R=0 on two overlapping arcs trims them to a sharp intersection point without adding a fillet arc
    const sharpDoc = createBlankDocument();
    const bs = () => makeBaseProps(sharpDoc);
    sharpDoc.entities = [
      { ...bs(), id: 's1', type: 'arc', center: { x: 0, y: 0 }, radius: 20, startAngle: 0, endAngle: Math.PI, clockwise: false },
      { ...bs(), id: 's2', type: 'arc', center: { x: 20, y: 0 }, radius: 20, startAngle: 0, endAngle: Math.PI, clockwise: false },
    ];
    // Top intersection is at (10, sqrt(300)) ≈ (10, 17.3205)
    const sharp = runFilletPair(sharpDoc, 0, { x: -15, y: 13 }, { x: 35, y: 13 });
    expect(sharp.second?.pushUndo).toBe(true);
    expect(sharp.doc.entities).toHaveLength(2);
    const s1 = sharp.doc.entities.find((e): e is ArcEntity => e.id === 's1')!;
    const s2 = sharp.doc.entities.find((e): e is ArcEntity => e.id === 's2')!;
    const p1 = arcEndpoints(s1);
    const p2 = arcEndpoints(s2);
    expect(dist(p1.start, { x: 10, y: Math.sqrt(300) })).toBeLessThan(1e-3);
    expect(dist(p2.end, { x: 10, y: Math.sqrt(300) })).toBeLessThan(1e-3);

    // R=0 again on already-meeting arcs -> honest no-op, no undo step
    const again = runFilletPair(sharp.doc, 0, { x: -15, y: 13 }, { x: 35, y: 13 });
    expect(again.second?.docPatch).toBeUndefined();
    expect(again.second?.pushUndo).toBeFalsy();
    expect(again.second?.logs?.[0]).toMatch(/already meet/i);

    // Exact endpoint tangency: two semicircle arcs separated by exactly 2*R (gap=30, R=15)
    const grazeDoc = createBlankDocument();
    const bg = () => makeBaseProps(grazeDoc);
    grazeDoc.entities = [
      { ...bg(), id: 'g1', type: 'arc', center: { x: 0, y: 80 }, radius: 20, startAngle: 0, endAngle: Math.PI, clockwise: false },
      { ...bg(), id: 'g2', type: 'arc', center: { x: 70, y: 80 }, radius: 20, startAngle: 0, endAngle: Math.PI, clockwise: false },
    ];
    const graze = runFilletPair(grazeDoc, 15, { x: 0, y: 100 }, { x: 70, y: 100 });
    expect(graze.second?.pushUndo).toBe(true);
    expect(graze.doc.entities).toHaveLength(3);
    const grazeFillet = graze.doc.entities[2] as ArcEntity;
    expect(grazeFillet.radius).toBeCloseTo(15, 5);
    expect(grazeFillet.center.x).toBeCloseTo(35, 5);
    expect(grazeFillet.center.y).toBeCloseTo(80, 5);
  });

  it('refuses FILLET R=0 on a circle with a clear message and changes nothing', () => {
    // Circle-circle R=0
    const cc = runFilletPair(twoHubsDoc('mm'), 0, { x: 0, y: 20 }, { x: 120, y: 42 });
    expect(cc.second?.docPatch).toBeUndefined();
    expect(cc.second?.pushUndo).toBeFalsy();
    expect(cc.second?.logs?.[0]).toBe('FILLET: Radius 0 cannot make a sharp corner on a circle — set a radius greater than 0.');
    expect(cc.doc.entities).toHaveLength(2);

    // Line-circle R=0
    const lcDoc = createBlankDocument();
    const bl = () => makeBaseProps(lcDoc);
    lcDoc.entities = [
      { ...bl(), id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...bl(), id: 'c1', type: 'circle', center: { x: 50, y: 10 }, radius: 20 },
    ];
    const lc = runFilletPair(lcDoc, 0, { x: 10, y: 0 }, { x: 50, y: 30 });
    expect(lc.second?.docPatch).toBeUndefined();
    expect(lc.second?.pushUndo).toBeFalsy();
    expect(lc.second?.logs?.[0]).toBe('FILLET: Radius 0 cannot make a sharp corner on a circle — set a radius greater than 0.');

    // Arc-circle R=0
    const acDoc = createBlankDocument();
    const ba = () => makeBaseProps(acDoc);
    acDoc.entities = [
      { ...ba(), id: 'a1', type: 'arc', center: { x: 0, y: 0 }, radius: 20, startAngle: 0, endAngle: Math.PI, clockwise: false },
      { ...ba(), id: 'c2', type: 'circle', center: { x: 20, y: 0 }, radius: 20 },
    ];
    const ac = runFilletPair(acDoc, 0, { x: -15, y: 13 }, { x: 35, y: 13 });
    expect(ac.second?.docPatch).toBeUndefined();
    expect(ac.second?.pushUndo).toBeFalsy();
    expect(ac.second?.logs?.[0]).toBe('FILLET: Radius 0 cannot make a sharp corner on a circle — set a radius greater than 0.');
  });

  it('refuses impossible radii with clear messages and draws nothing', () => {
    const ccFail = runFilletPair(twoHubsDoc('mm'), 10, { x: 0, y: 20 }, { x: 120, y: 42 });
    expect(ccFail.second?.docPatch).toBeUndefined();
    expect(ccFail.second?.pushUndo).toBeFalsy();
    expect(ccFail.second?.logs?.[0]).toBe('FILLET: Cannot apply radius 10 between selected circles.');
    expect(ccFail.doc.entities).toHaveLength(2);

    const lcDoc = createBlankDocument();
    const bl = () => makeBaseProps(lcDoc);
    lcDoc.entities = [
      { ...bl(), id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...bl(), id: 'c1', type: 'circle', center: { x: 50, y: 100 }, radius: 10 },
    ];
    const lcFail = runFilletPair(lcDoc, 5, { x: 50, y: 0 }, { x: 50, y: 90 });
    expect(lcFail.second?.docPatch).toBeUndefined();
    expect(lcFail.second?.logs?.[0]).toBe('FILLET: Cannot apply radius 5 between selected line and circle.');

    const aaDoc = createBlankDocument();
    const ba = () => makeBaseProps(aaDoc);
    aaDoc.entities = [
      { ...ba(), id: 'a1', type: 'arc', center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI, clockwise: false },
      { ...ba(), id: 'a2', type: 'arc', center: { x: 200, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI, clockwise: false },
    ];
    const aaFail = runFilletPair(aaDoc, 5, { x: 0, y: 10 }, { x: 200, y: 10 });
    expect(aaFail.second?.docPatch).toBeUndefined();
    expect(aaFail.second?.logs?.[0]).toBe('FILLET: Cannot apply radius 5 between selected arcs.');
  });

  it.each([
    { label: 'mm', units: 'mm' as const, scale: 1, offset: { x: 0, y: 0 } },
    { label: 'cm', units: 'cm' as const, scale: 0.1, offset: { x: 0, y: 0 } },
    { label: 'm', units: 'm' as const, scale: 0.001, offset: { x: 0, y: 0 } },
    { label: 'in', units: 'in' as const, scale: 1 / 25.4, offset: { x: 0, y: 0 } },
    { label: 'negative coords', units: 'mm' as const, scale: 1, offset: { x: -5000, y: -3000 } },
    { label: 'large UTM coords', units: 'mm' as const, scale: 1, offset: { x: 500000, y: 6200000 } },
  ])('runs FILLET on circles via script typed points in $label', ({ units, scale, offset }) => {
    const doc = twoHubsDoc(units, scale, offset);
    const tol = 2 * scale;
    let st = startCommand('FILLET', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'R', doc, null, tol).nextState!;
    st = handleCommandInput(st, String(60 * scale), doc, null, tol).nextState!;
    st = handleCommandInput(st, `${offset.x},${offset.y + 20 * scale}`, doc, null, tol).nextState!;
    const done = handleCommandInput(st, `${offset.x + 120 * scale},${offset.y + 42 * scale}`, doc, null, tol);
    expect(done.pushUndo).toBe(true);
    const after = done.docPatch!(doc);
    expect(after.entities).toHaveLength(3);
    const arc = after.entities[2] as ArcEntity;
    expect(arc.type).toBe('arc');
    expect(arc.radius).toBeCloseTo(60 * scale, 4);
    expect(arc.center.x).toBeCloseTo(offset.x + 54.078228 * scale, 2);
    expect(arc.center.y).toBeCloseTo(offset.y + 58.953755 * scale, 2);
  });

  it('respects locked layers, FIX constraints, parametric inference, and blocks in FILLET', () => {
    // Locked layer refuses circle pick
    const locked = twoHubsDoc('mm');
    locked.layers = [...locked.layers, { ...locked.layers[0], name: 'LOCK', locked: true }];
    locked.entities[0] = { ...locked.entities[0], layer: 'LOCK' };
    const start = startCommand('FILLET', locked, new Set()).nextState!;
    const lockedRes = handleCommandPoint(start, { x: 0, y: 20 }, locked, 2);
    expect(lockedRes.logs?.[0]).toContain('LOCK');
    expect(lockedRes.docPatch).toBeUndefined();

    // FIX constraint on trimmed arc blocks FILLET
    const fixedArcDoc = createBlankDocument();
    const bf = () => makeBaseProps(fixedArcDoc);
    fixedArcDoc.entities = [
      { ...bf(), id: 'a1', type: 'arc', center: { x: 0, y: 0 }, radius: 20, startAngle: 0, endAngle: Math.PI, clockwise: false },
      { ...bf(), id: 'c2', type: 'circle', center: { x: 120, y: 30 }, radius: 12 },
    ];
    fixedArcDoc.constraints = [{ id: 'fix1', category: 'geometric', kind: 'fix', entityIds: ['a1'] }];
    const fixedArcRes = runFilletPair(fixedArcDoc, 60, { x: 0, y: 20 }, { x: 120, y: 42 });
    expect(fixedArcRes.second?.docPatch).toBeUndefined();
    expect(fixedArcRes.second?.logs?.[0]).toContain('FIX');

    // Parametric inference on circle-circle adds tangent constraints and never bogus coincident constraints on circles
    const infDoc = twoHubsDoc('mm');
    infDoc.settings.inferConstraints = true;
    infDoc.constraints = [
      { id: 'fixH1', category: 'geometric', kind: 'fix', entityIds: ['hub1'] },
      { id: 'fixH2', category: 'geometric', kind: 'fix', entityIds: ['hub2'] },
    ];
    const infRes = runFilletPair(infDoc, 60, { x: 0, y: 20 }, { x: 120, y: 42 });
    expect(infRes.second?.pushUndo).toBe(true);
    const filletArc = infRes.doc.entities[2] as ArcEntity;
    const cons = infRes.doc.constraints ?? [];
    expect(cons.some((c) => c.kind === 'tangent' && c.entityIds.includes(filletArc.id) && c.entityIds.includes('hub1'))).toBe(true);
    expect(cons.some((c) => c.kind === 'tangent' && c.entityIds.includes(filletArc.id) && c.entityIds.includes('hub2'))).toBe(true);
    expect(cons.some((c) => c.kind === 'coincident' && (c.entityIds.includes('hub1') || c.entityIds.includes('hub2')))).toBe(false);

    // Block is rejected cleanly by FILLET
    const blkDoc = createBlankDocument();
    const bb = () => makeBaseProps(blkDoc);
    blkDoc.blocks['B1'] = {
      name: 'B1',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...bb(), id: 'bc', type: 'circle', center: { x: 0, y: 0 }, radius: 20 }],
    };
    blkDoc.entities = [
      { ...bb(), id: 'ins1', type: 'insert', blockName: 'B1', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    ];
    const blkStart = startCommand('FILLET', blkDoc, new Set()).nextState!;
    const blkRes = handleCommandPoint(blkStart, { x: 0, y: 20 }, blkDoc, 2);
    expect(blkRes.docPatch).toBeUndefined();
    expect(blkRes.logs?.[0]).toContain('Circle');
  });

  it('round-trips TTR circle and circle-circle FILLET arc cleanly through f2d, DXF, and DWG', async () => {
    const doc = twoHubsDoc('mm');
    // Apply FILLET R60 on top and CIRCLE TTR R60 on bottom
    const filleted = runFilletPair(doc, 60, { x: 0, y: 20 }, { x: 120, y: 42 }).doc;
    let st = startCommand('CIRCLE', filleted, new Set()).nextState!;
    st = handleCommandInput(st, 'TTR', filleted, null, 2).nextState!;
    st = handleCommandInput(st, '0,-20', filleted, null, 2).nextState!;
    st = handleCommandInput(st, '120,18', filleted, null, 2).nextState!;
    const fullDoc = handleCommandInput(st, '60', filleted, null, 2).docPatch!(filleted);
    expect(fullDoc.entities).toHaveLength(4); // 2 hubs + 1 fillet arc + 1 bottom TTR circle

    const checkRoundTrip = (reopened: CadDocument, label: string) => {
      const circles = reopened.entities.filter((e): e is CircleEntity => e.type === 'circle');
      const arcs = reopened.entities.filter((e): e is ArcEntity => e.type === 'arc');
      expect(circles, `${label}: circles`).toHaveLength(3);
      expect(arcs, `${label}: arcs`).toHaveLength(1);
      expect(arcs[0].radius).toBeCloseTo(60, 2);
      expect(arcs[0].center.x).toBeCloseTo(54.078228, 2);
      expect(arcs[0].center.y).toBeCloseTo(58.953755, 2);
      const ttrBottom = circles.find((c) => Math.abs(c.radius - 60) < 0.1)!;
      expect(ttrBottom, `${label}: TTR circle`).toBeDefined();
      expect(ttrBottom.center.y).toBeLessThan(0);
    };

    // 1. f2d round-trip
    const f2dDoc = deserializeProject(serializeProject(fullDoc));
    checkRoundTrip(f2dDoc, 'f2d');

    // 2. DXF round-trip
    const dxfDoc = parseDxf(writeDxf(fullDoc));
    checkRoundTrip(dxfDoc, 'dxf');

    // 3. DWG R2000 round-trip
    const dwgBytes = writeDwgR2000(fullDoc);
    const dwgRes = await parseDwg(dwgBytes);
    checkRoundTrip(dwgRes.doc, 'dwg');
  });

  it('documents that CHAMFER still refuses circles and arcs (unchanged by design)', () => {
    const doc = twoHubsDoc('mm');
    const st = startCommand('CHAMFER', doc, new Set()).nextState!;
    const res = handleCommandPoint(st, { x: 0, y: 20 }, doc, 2);
    expect(res.docPatch).toBeUndefined();
    expect(res.logs?.[0]).toBe('CHAMFER: Please click a Line entity.');
  });
});
