import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  decideTypedComma,
  extractTrackingGuideAnchor,
  resolveSnap,
  withTypedCommaMode,
} from '@core/index';
import { handleCommandInput, inspectCommandDraft, startCommand } from './commandRunner';
import { commandStepCommaRole } from './commandStepComma';

function docWithPlate() {
  const doc = createBlankDocument();
  doc.settings = {
    ...doc.settings,
    osnapEnabled: true,
    otrack: true,
    polar: true,
    polarAngleDeg: 45,
    ortho: false,
  };
  doc.entities = [
    {
      id: 'plate',
      type: 'polyline',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      ltscale: 1,
      lineweight: -1,
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 600, y: 0 },
        { x: 600, y: 220 },
        { x: 0, y: 220 },
      ],
    },
  ];
  return doc;
}

describe('Direct distance entry along OTRACK and POLAR tracking lines (requirement E)', () => {
  it('places CIRCLE center along an OTRACK alignment guide even without a prior basePoint', () => {
    const doc = docWithPlate();
    const start = startCommand('CIRCLE', doc, new Set());
    const state0 = start.nextState!;
    expect(state0.basePoint ?? null).toBeNull();

    // Acquired left-edge midpoint (0, 110), cursor moved right along horizontal OTrack ray to (160, 111)
    const snap = resolveSnap({ x: 160, y: 111 }, doc, 1, null, [{ x: 0, y: 110 }]);
    expect(snap.kind).toBe('otrack');
    const anchor = extractTrackingGuideAnchor(snap);
    expect(anchor).not.toBeNull();
    expect(anchor!.origin).toEqual({ x: 0, y: 110 });
    expect(anchor!.dir.x).toBeCloseTo(1, 6);
    expect(anchor!.dir.y).toBeCloseTo(0, 6);

    const step1 = handleCommandInput(state0, '60', doc, snap.point, 5, undefined, { trackingAnchor: anchor });
    expect(inspectCommandDraft(state0, '60', doc, snap.point, null, anchor)?.point).toEqual(step1.nextState?.points[0]);
    expect(step1.nextState?.step).toBe(1);
    expect(step1.nextState?.points[0].x).toBeCloseTo(60, 6);
    expect(step1.nextState?.points[0].y).toBeCloseTo(110, 6);

    // Radius 5 creates the circle centered at (60, 110)
    const done = handleCommandInput(step1.nextState!, '5', doc, snap.point, 5);
    expect(done.nextState).toBeNull();
    const nextDoc = done.docPatch!(doc);
    const circle = nextDoc.entities.find((e) => e.type === 'circle');
    expect(circle && circle.type === 'circle' ? circle.center : null).toEqual({ x: 60, y: 110 });
    expect(circle && circle.type === 'circle' ? circle.radius : null).toBeCloseTo(5, 6);
  });

  it('places the first point of LINE, RECTANG, and PLINE along OTRACK (including negative direction & polar OTrack)', () => {
    const doc = docWithPlate();

    // LINE first point 40 mm UP from (0, 0) via OTrack
    const lineStart = startCommand('LINE', doc, new Set()).nextState!;
    const snapUp = resolveSnap({ x: 1, y: 95 }, doc, 1, null, [{ x: 0, y: 0 }]);
    const anchorUp = extractTrackingGuideAnchor(snapUp);
    expect(anchorUp?.origin).toEqual({ x: 0, y: 0 });
    expect(anchorUp?.dir.y).toBeCloseTo(1, 6);
    const line1 = handleCommandInput(lineStart, '40', doc, snapUp.point, 5, undefined, { trackingAnchor: anchorUp });
    expect(line1.nextState?.points[0].x).toBeCloseTo(0, 6);
    expect(line1.nextState?.points[0].y).toBeCloseTo(40, 6);

    // Second point along 45° POLAR guide from (0, 40) at distance 100
    const snap45 = resolveSnap({ x: 99, y: 141 }, doc, 1, line1.nextState!.basePoint ?? null, []);
    expect(snap45.kind).toBe('polar');
    const anchor45 = extractTrackingGuideAnchor(snap45);
    expect(anchor45?.kind).toBe('polar');
    const line2 = handleCommandInput(line1.nextState!, '100', doc, snap45.point, 5, undefined, { trackingAnchor: anchor45 });
    expect(inspectCommandDraft(line1.nextState!, '100', doc, snap45.point, null, anchor45)?.point).toEqual(line2.nextState?.basePoint);
    const nextDoc = line2.docPatch!(doc);
    const seg = nextDoc.entities.find((e) => e.type === 'line');
    expect(seg && seg.type === 'line' ? seg.p1 : null).toEqual({ x: 0, y: 40 });
    expect(seg && seg.type === 'line' ? seg.p2.x : 0).toBeCloseTo(100 * Math.SQRT1_2, 4);
    expect(seg && seg.type === 'line' ? seg.p2.y : 0).toBeCloseTo(40 + 100 * Math.SQRT1_2, 4);

    // RECTANG first corner along 45° OTrack (POLAR + OTRACK) from (0, 0) at distance 50
    const rectStart = startCommand('RECTANG', doc, new Set()).nextState!;
    const snapOtrack45 = resolveSnap({ x: 80, y: 81 }, doc, 1, null, [{ x: 0, y: 0 }]);
    expect(snapOtrack45.kind).toBe('otrack');
    const anchorOtrack45 = extractTrackingGuideAnchor(snapOtrack45);
    expect(anchorOtrack45?.kind).toBe('otrack');
    const rect1 = handleCommandInput(rectStart, '50', doc, snapOtrack45.point, 5, undefined, { trackingAnchor: anchorOtrack45 });
    expect(rect1.nextState?.points[0].x).toBeCloseTo(50 * Math.SQRT1_2, 4);
    expect(rect1.nextState?.points[0].y).toBeCloseTo(50 * Math.SQRT1_2, 4);

    // PLINE first point 35 mm LEFT of (600, 110) via OTrack
    const plineStart = startCommand('PLINE', doc, new Set()).nextState!;
    const snapLeft = resolveSnap({ x: 480, y: 111 }, doc, 1, null, [{ x: 600, y: 110 }]);
    const anchorLeft = extractTrackingGuideAnchor(snapLeft);
    const pline1 = handleCommandInput(plineStart, '35', doc, snapLeft.point, 5, undefined, { trackingAnchor: anchorLeft });
    expect(pline1.nextState?.polyVerts?.[0].x).toBeCloseTo(565, 6);
    expect(pline1.nextState?.polyVerts?.[0].y).toBeCloseTo(110, 6);
    expect(pline1.nextState?.basePoint?.x).toBeCloseTo(565, 6);
    expect(pline1.nextState?.basePoint?.y).toBeCloseTo(110, 6);
  });

  it('honors the user comma mode (#252) on OTRACK direct distance (decimal vs separator)', () => {
    const doc = docWithPlate();
    const state0 = startCommand('CIRCLE', doc, new Set()).nextState!;
    const snap = resolveSnap({ x: 160, y: 110 }, doc, 1, null, [{ x: 0, y: 110 }]);
    const anchor = extractTrackingGuideAnchor(snap);
    const role = commandStepCommaRole(state0);
    expect(role).toBe('point');

    // Decimal mark mode: "60,5" reads as number 60.5 -> direct distance (60.5, 110)
    const decRun = withTypedCommaMode('decimal', () =>
      handleCommandInput(state0, '60,5', doc, snap.point, 5, undefined, { trackingAnchor: anchor }),
    );
    const decRefused = (decRun.result.logs ?? []).some((l) => l.startsWith('Invalid input'));
    expect(decRefused).toBe(false);
    expect(decideTypedComma(decRun.readings, 'decimal', role, decRefused)).toEqual({ kind: 'submit', mode: 'decimal' });
    expect(decRun.result.nextState?.points[0].x).toBeCloseTo(60.5, 6);
    expect(decRun.result.nextState?.points[0].y).toBeCloseTo(110, 6);

    // Separator mode: "60,5" is the point (60, 5), whereas "60.5" is direct distance (60.5, 110)
    const sepPoint = withTypedCommaMode('separator', () =>
      handleCommandInput(state0, '60,5', doc, snap.point, 5, undefined, { trackingAnchor: anchor }),
    );
    for (const [mode, run] of [['decimal', decRun], ['separator', sepPoint]] as const) {
      expect(inspectCommandDraft(state0, '60,5', doc, snap.point, mode, anchor)?.point).toEqual(run.result.nextState?.points[0]);
    }
    expect(sepPoint.result.nextState?.points[0]).toEqual({ x: 60, y: 5 });

    const sepDot = withTypedCommaMode('separator', () =>
      handleCommandInput(state0, '60.5', doc, snap.point, 5, undefined, { trackingAnchor: anchor }),
    );
    expect(sepDot.result.nextState?.points[0].x).toBeCloseTo(60.5, 6);
    expect(sepDot.result.nextState?.points[0].y).toBeCloseTo(110, 6);
  });

  it('never turns a typed number into a direct-distance click on object-pick or number-only steps', () => {
    const doc = docWithPlate();
    const anchor = { origin: { x: 0, y: 110 }, dir: { x: 1, y: 0 }, kind: 'otrack' as const };
    // CIRCLE TTR step 0 picks an entity, never a coordinate
    const ttrStart = handleCommandInput(startCommand('CIRCLE', doc, new Set()).nextState!, 'TTR', doc, null, 5).nextState!;
    const ttrNum = handleCommandInput(ttrStart, '60', doc, { x: 60, y: 110 }, 5, undefined, { trackingAnchor: anchor });
    expect(ttrNum.nextState?.step).toBe(0);
    expect((ttrNum.logs ?? []).some((l) => l.includes('Invalid input'))).toBe(true);
  });
});
