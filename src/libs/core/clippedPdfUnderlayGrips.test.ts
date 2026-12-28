// billede-placering-01 point 3: PDFATTACH had the same two faults as IMAGEATTACH. After PDFCLIP its grip stayed at the
// corner of the whole page and OSNAP still found the page corners in empty space. They now follow the clipped edge.
// (Placing the underlay with the mouse is covered in engine/underlayPlacement.test.ts.)
import { describe, expect, it } from 'vitest';
import {
  applyEntityGripMove,
  CadDocument,
  createBlankDocument,
  entityBBox,
  entityDistanceToPoint,
  getEntityGrips,
  mirrorEntity,
  PdfUnderlayEntity,
  rotateEntity,
} from '@core/index';
import { resolveSnap } from '@core/snap';

const page = (over: Partial<PdfUnderlayEntity> = {}): PdfUnderlayEntity => ({
  id: 'pdf', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true,
  type: 'pdfunderlay', name: 'plan', fileName: 'plan.pdf', pageNumber: 1, pageCount: 1, position: { x: 0, y: 0 },
  scale: 1, rotation: 0, opacity: 0.8, width: 297, height: 210, pageDimensions: [{ width: 297, height: 210 }],
  showFrame: true, snapEnabled: true, pages: [[]],
  ...over,
});
const clip = [{ x: 50, y: 20 }, { x: 120, y: 20 }, { x: 120, y: 70 }, { x: 50, y: 70 }];
const docWith = (e: PdfUnderlayEntity): CadDocument => {
  const d = createBlankDocument();
  return { ...d, entities: [e], settings: { ...d.settings, osnapEnabled: true, osnapModes: { ...d.settings.osnapModes, endpoint: true } } };
};
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 9);
  expect(a.y).toBeCloseTo(b.y, 9);
};

describe('a clipped PDF underlay is handled at its visible edge (billede-placering-01)', () => {
  it('puts the grip on the clipped corner and moves page and clip by the drag', () => {
    const e = page({ clipPolygon: clip });
    near(getEntityGrips(e)[0].point, { x: 50, y: 20 });
    near(getEntityGrips(page())[0].point, { x: 0, y: 0 });
    const moved = applyEntityGripMove(e, 'pos', { x: 60, y: 25 }) as PdfUnderlayEntity;
    near(moved.position, { x: 10, y: 5 });
    near(getEntityGrips(moved)[0].point, { x: 60, y: 25 });
  });

  it('OSNAP finds the clipped corners, not the page corners', () => {
    const doc = docWith(page({ clipPolygon: clip }));
    const hit = resolveSnap({ x: 52, y: 22 }, doc, 1);
    expect(hit.kind).toBe('endpoint');
    near(hit.point, { x: 50, y: 20 });
    const old = resolveSnap({ x: 2, y: 2 }, doc, 1);
    expect(old.kind === 'endpoint' && old.point.x === 0 && old.point.y === 0).toBe(false);
  });

  it('a clip drawn past the page edge zooms and picks only the part that is shown', () => {
    const e = page({ clipPolygon: [{ x: 250, y: 150 }, { x: 400, y: 150 }, { x: 400, y: 300 }, { x: 250, y: 300 }] });
    const bb = entityBBox(e, docWith(e));
    expect([bb.minX, bb.minY, bb.maxX, bb.maxY]).toEqual([250, 150, 297, 210]);
    expect(entityDistanceToPoint(e, { x: 350, y: 250 }, docWith(e))).toBeGreaterThan(40);
  });

  it('works when the underlay is rotated or mirrored', () => {
    const turned = rotateEntity(page({ clipPolygon: clip }), { x: 0, y: 0 }, Math.PI / 2);
    near(getEntityGrips(turned)[0].point, { x: -20, y: 50 });
    const mirrored = mirrorEntity(page({ clipPolygon: clip }), { x: 0, y: 0 }, { x: 0, y: 1 });
    const g = getEntityGrips(mirrored)[0].point;
    expect([-120, -50].some((x) => Math.abs(g.x - x) < 1e-9)).toBe(true);
    expect([20, 70].some((y) => Math.abs(g.y - y) < 1e-9)).toBe(true);
  });
});
