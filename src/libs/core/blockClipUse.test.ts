import { describe, expect, it } from 'vitest';
import { createBlankDocument, documentBBox, makeBaseProps, pickBestEntity, type CadDocument, type CadEntity, type InsertEntity } from './index';
import { plotExtents } from './plotExtents';
import { resolveSnap } from './snap';
import { selectEntitiesByPolygon } from './precisionOps';
import { countDrawingObjects } from './analysisOps';
import { withInsertClip } from './blockClip';
import { parseDxf, writeDxf } from '@dxf/index';
import { exportDocumentToSvg } from '@export/svgExporter';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { checkCutPaths } from '../laser/cutPathCheck';

/**
 * blok-beskaering-01 point 5: a clipped block counts as what the clip leaves visible — on screen and in PDF and SVG,
 * in the plot extents, snap, selection and counts, and in a cut file only the visible part is cut.
 *
 * Block PLATE (base 0,0): an outline 0..100 × 0..20, a hole Ø4 at (80,10) and a copy of block BOLT at (90,10).
 * Copy A sits at (0,0) and is clipped to x −1..50 (the hole and the bolt are outside the clip).
 * Copy B sits at (300,0), turned 90° and scaled 2: the same part of the plate is clipped in the drawing.
 */
function drawing(): { doc: CadDocument; a: InsertEntity; b: InsertEntity } {
  const doc = createBlankDocument();
  const p = () => makeBaseProps(doc);
  const line = (x1: number, y1: number, x2: number, y2: number): CadEntity => ({ ...p(), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  doc.blocks.BOLT = { name: 'BOLT', basePoint: { x: 0, y: 0 }, entities: [{ ...p(), type: 'circle', center: { x: 0, y: 0 }, radius: 1 }] };
  doc.blocks.PLATE = {
    name: 'PLATE', basePoint: { x: 0, y: 0 },
    entities: [
      { ...p(), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 20 }, { x: 0, y: 20 }] },
      { ...p(), type: 'circle', center: { x: 80, y: 10 }, radius: 2 },
      { ...p(), type: 'insert', blockName: 'BOLT', position: { x: 90, y: 10 }, rotation: 0, scaleX: 1, scaleY: 1 },
      line(10, 0, 10, 20),
    ],
  };
  const ins = (x: number, rotation: number, s: number): InsertEntity =>
    ({ ...p(), type: 'insert', blockName: 'PLATE', position: { x, y: 0 }, rotation, scaleX: s, scaleY: s });
  const rect = (x1: number, y1: number, x2: number, y2: number) => [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }];
  const a = withInsertClip(ins(0, 0, 1), rect(-1, -1, 50, 21));
  // Turned 90° and scaled 2: block x 0..50 lies at drawing y 0..100, block y 0..20 at drawing x 260..300.
  const b = withInsertClip(ins(300, Math.PI / 2, 2), rect(259, -2, 302, 100));
  doc.entities = [a, b];
  return { doc, a, b };
}

const near = (v: number, w: number) => Math.abs(v - w) < 1e-6;

describe('a clipped block counts as what the clip leaves visible', () => {
  it('the extents and plot extents end at the clip', () => {
    const { doc, a } = drawing();
    doc.entities = [a];
    const bb = documentBBox(doc);
    expect([bb.minX, bb.maxX, bb.minY, bb.maxY].map((v) => +v.toFixed(6))).toEqual([0, 50, 0, 20]);
    const plot = plotExtents(doc)!;
    expect(plot.maxX).toBeLessThanOrEqual(50 + 1e-6);
  });

  it('snaps only to what is visible, also on a turned and scaled copy', () => {
    const { doc } = drawing();
    doc.settings = { ...doc.settings, osnapEnabled: true };
    // The plate's far corner (100,0) and the hole centre (80,10) are clipped away on copy A.
    const corner = resolveSnap({ x: 100, y: 0.2 }, doc, 10);
    expect(corner.kind !== null && near(corner.point.x, 100) && near(corner.point.y, 0)).toBe(false);
    const hole = resolveSnap({ x: 80, y: 10 }, doc, 10);
    expect(hole.kind !== null && near(hole.point.x, 80) && near(hole.point.y, 10)).toBe(false);
    // The visible line at x 10 still snaps (its end at (10,0)).
    const end = resolveSnap({ x: 10.2, y: 0.2 }, doc, 10);
    expect(end.kind !== null && near(end.point.x, 10) && near(end.point.y, 0)).toBe(true);
    // Copy B: block (100,0) lies at drawing (300,200), outside its clip.
    const farB = resolveSnap({ x: 300, y: 199.8 }, doc, 10);
    expect(farB.kind !== null && near(farB.point.x, 300) && near(farB.point.y, 200)).toBe(false);
  });

  it('a click or a window on the clipped-away part does not select the copy', () => {
    const { doc, a, b } = drawing();
    expect(pickBestEntity(doc, { x: 90, y: 0 }, 0.5)?.id).toBeUndefined();
    expect(pickBestEntity(doc, { x: 30, y: 0 }, 0.5)?.id).toBe(a.id);
    expect(pickBestEntity(doc, { x: 300, y: 150 }, 0.5)?.id).toBeUndefined();
    expect(pickBestEntity(doc, { x: 300, y: 50 }, 0.5)?.id).toBe(b.id);
    const window = (x1: number, y1: number, x2: number, y2: number) => [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }];
    // A window round only the visible part takes copy A; a crossing window over the hidden part only does not.
    expect(selectEntitiesByPolygon(doc, window(-5, -5, 55, 25), false).has(a.id)).toBe(true);
    expect(selectEntitiesByPolygon(doc, window(60, -5, 120, 25), true).has(a.id)).toBe(false);
  });

  it('counts only the bolts the clip leaves visible', () => {
    const { doc } = drawing();
    const bolt = countDrawingObjects(doc).items.find((i) => i.kind === 'block' && i.key === 'BOLT');
    expect(bolt?.count ?? 0).toBe(0);
    // Without the clip both bolts count; the same plate twice on one spot, one of them clipped, is no accidental copy.
    const { doc: two, a } = drawing();
    const whole = withInsertClip({ ...a, id: 'whole' }, undefined);
    two.entities = [a, whole];
    const res = countDrawingObjects(two);
    expect(res.items.find((i) => i.kind === 'block' && i.key === 'BOLT')?.count).toBe(1);
    expect(res.duplicates).toEqual([]);
  });

  it('the SVG clips the copy', () => {
    const { doc, a } = drawing();
    expect(exportDocumentToSvg(doc).match(/<clipPath /g)?.length).toBe(2);
    // The SVG frame ends at the clip, not at the whole plate (K1: the SVG went to x 100).
    doc.entities = [a];
    const vb = exportDocumentToSvg(doc).match(/viewBox="([^"]+)"/)?.[1].split(/\s+/).map(Number) ?? [];
    expect(vb[2]).toBeLessThan(60);
  });

  it('the PDF clips each copy', () => {
    const { doc } = drawing();
    const pdf = new TextDecoder().decode(exportDocumentToPdf(doc, { ...doc.layouts[0], showTitleBlock: false }));
    expect(pdf.match(/ h W n/g)?.length).toBe(2);
  });

  it('a cut file holds only the visible part', () => {
    const { doc } = drawing();
    const cut = parseDxf(writeDxf(doc));
    expect(cut.entities.some((e) => e.type === 'insert')).toBe(false);
    expect(cut.entities.some((e) => e.type === 'circle')).toBe(false);
    const xs = cut.entities.flatMap((e) => (e.type === 'line' ? [e.p1.x, e.p2.x] : e.type === 'polyline' ? e.vertices.map((v) => v.x) : []));
    expect(Math.max(...xs.filter((x) => x < 200))).toBeLessThanOrEqual(50 + 1e-6);
    // The cut-path check looks at the visible part too: the outline the clip cuts open at x 50 has two free ends.
    const { a } = drawing();
    const check = checkCutPaths({ ...doc, entities: [a] });
    expect(check.openEnds.map((q) => [+q.x.toFixed(6), +q.y.toFixed(6)]).sort()).toEqual([[50, 0], [50, 20]]);
    expect(check.openIds).toEqual([a.id]);
  });
});
