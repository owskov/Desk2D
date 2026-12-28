// billede-placering-01 (K5 of finde-ux-20261225-1015): after IMAGECLIP the two blue grips hung at the corners of the
// whole picture, out in empty space. Grips, the selection frame, clicks, OSNAP and Zoom Extents now follow the clipped
// edge; removing the clip brings the old grips back. Rotated and mirrored pictures too.
import { describe, expect, it } from 'vitest';
import {
  applyEntityGripMove,
  CadDocument,
  createBlankDocument,
  entityBBox,
  entityDistanceToPoint,
  getEntityGrips,
  ImageEntity,
  mirrorEntity,
  rotateEntity,
} from '@core/index';
import { clipImageEntity } from '@core/blockOps';
import { resolveSnap } from '@core/snap';

const photo = (over: Partial<ImageEntity> = {}): ImageEntity => ({
  id: 'img', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true,
  type: 'image', position: { x: 0, y: 0 }, width: 200, height: 100, rotation: 0, opacity: 0.85, dataUrl: 'data:image/png;base64,AAAA', name: 'foto.png',
  ...over,
});
const clip = [{ x: 50, y: 20 }, { x: 120, y: 20 }, { x: 120, y: 70 }, { x: 50, y: 70 }];
const docWith = (e: ImageEntity): CadDocument => ({ ...createBlankDocument(), entities: [e] });
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 9);
  expect(a.y).toBeCloseTo(b.y, 9);
};

describe('a clipped picture is handled at its visible edge (billede-placering-01)', () => {
  it('puts the grips on the clipped corners, and back on the picture corners when the clip is removed', () => {
    const e = photo({ clipPolygon: clip });
    const grips = getEntityGrips(e);
    near(grips.find((g) => g.gripId === 'pos')!.point, { x: 50, y: 20 });
    near(grips.find((g) => g.gripId === 'corner')!.point, { x: 120, y: 70 });
    const unclipped = getEntityGrips(photo());
    near(unclipped.find((g) => g.gripId === 'pos')!.point, { x: 0, y: 0 });
    near(unclipped.find((g) => g.gripId === 'corner')!.point, { x: 200, y: 100 });
    // IMAGECLIP Delete (setImageClip without a polygon) gives the full picture back.
    const back = clipImageEntity(e, undefined);
    near(getEntityGrips(back).find((g) => g.gripId === 'corner')!.point, { x: 200, y: 100 });
  });

  it('Zoom Extents, window selection and clicks use the visible part only', () => {
    const e = photo({ clipPolygon: clip });
    const doc = docWith(e);
    const bb = entityBBox(e, doc);
    expect([bb.minX, bb.minY, bb.maxX, bb.maxY]).toEqual([50, 20, 120, 70]);
    // A click on the cut-away part of the picture misses it; a click on the visible part hits it.
    expect(entityDistanceToPoint(e, { x: 10, y: 90 }, doc)).toBeGreaterThan(30);
    expect(entityDistanceToPoint(e, { x: 80, y: 40 }, doc)).toBeLessThan(1);
  });

  it('OSNAP finds the clipped corners, not the corners of the whole picture', () => {
    const e = photo({ clipPolygon: clip });
    const base = docWith(e);
    const doc = { ...base, settings: { ...base.settings, osnapEnabled: true, osnapModes: { ...base.settings.osnapModes, endpoint: true } } };
    const atClip = resolveSnap({ x: 52, y: 22 }, doc, 1);
    expect(atClip.kind).toBe('endpoint');
    near(atClip.point, { x: 50, y: 20 });
    const atOldCorner = resolveSnap({ x: 2, y: 2 }, doc, 1);
    expect(atOldCorner.kind === 'endpoint' && atOldCorner.point.x === 0 && atOldCorner.point.y === 0).toBe(false);
  });

  it('moving with the grip moves the picture and its clip by the drag, the visible corner lands on the cursor', () => {
    const e = photo({ clipPolygon: clip });
    const moved = applyEntityGripMove(e, 'pos', { x: 60, y: 25 }) as ImageEntity;
    near(moved.position, { x: 10, y: 5 });
    near(moved.clipPolygon![0], { x: 60, y: 25 });
    near(getEntityGrips(moved).find((g) => g.gripId === 'pos')!.point, { x: 60, y: 25 });
  });

  it('the far grip resizes the visible part: its corner lands on the cursor, the anchor stays', () => {
    const e = photo({ clipPolygon: clip });
    const big = applyEntityGripMove(e, 'corner', { x: 190, y: 120 }) as ImageEntity;
    const g = getEntityGrips(big);
    near(g.find((x) => x.gripId === 'pos')!.point, { x: 50, y: 20 });
    near(g.find((x) => x.gripId === 'corner')!.point, { x: 190, y: 120 });
    expect(big.width).toBeCloseTo(400, 9);
    expect(big.height).toBeCloseTo(200, 9);
  });

  it('works for rotated and mirrored pictures', () => {
    const turned = rotateEntity(photo({ clipPolygon: clip }), { x: 0, y: 0 }, Math.PI / 2);
    const g = getEntityGrips(turned);
    // Turned 90° about the origin: (50,20) → (-20,50) and (120,70) → (-70,120).
    near(g.find((x) => x.gripId === 'pos')!.point, { x: -20, y: 50 });
    near(g.find((x) => x.gripId === 'corner')!.point, { x: -70, y: 120 });
    const bb = entityBBox(turned, docWith(turned));
    expect(bb.minX).toBeCloseTo(-70, 9);
    expect(bb.maxY).toBeCloseTo(120, 9);

    const mirrored = mirrorEntity(photo({ clipPolygon: clip }), { x: 0, y: 0 }, { x: 0, y: 1 });
    const pts = getEntityGrips(mirrored).map((x) => x.point);
    // Mirrored in the Y axis the visible part is x = -120…-50, y = 20…70; both grips lie on its corners.
    for (const p of pts) {
      expect([-120, -50].some((x) => Math.abs(p.x - x) < 1e-9)).toBe(true);
      expect([20, 70].some((y) => Math.abs(p.y - y) < 1e-9)).toBe(true);
    }
    const mb = entityBBox(mirrored, docWith(mirrored));
    expect([mb.minX, mb.minY, mb.maxX, mb.maxY].map((v) => Math.round(v))).toEqual([-120, 20, -50, 70]);
  });
});
