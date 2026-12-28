/**
 * sammenlign-panel-01: the change clouds of DWG Compare. Changes far apart get a cloud each, no cloud runs through
 * the text of a changed text or dimension, and the clouds can be saved in the drawing as real revision clouds on
 * their own layer that survive F2D, DXF and DWG.
 *
 * Facit: the synthetic flange plate in test-lab/fixtures/comparePanelFixture.mjs (rev 1 older, rev 2 newer).
 */
import { describe, expect, it } from 'vitest';
import { bulgeToArc, type Point2D, type PolylineVertex } from '@geom/index';
import {
  REVISION_CLOUD_LAYER,
  addRevisionClouds,
  compareDrawings,
  entityBBox,
  type CadDocument,
  type DwgCompareResult,
  type PolylineEntity,
} from '@core/index';
import { dimensionLabelBox } from './partLayout';
import { filterCompareResult } from '@export/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { makeFlangeDxf } from '../../../test-lab/fixtures/comparePanelFixture.mjs';

const opts = { detectMoves: true, detectChanges: true, skipHiddenLayers: true } as const;
const rev1 = () => parseDxf(makeFlangeDxf(1), 'flange-rev1');
const rev2 = () => parseDxf(makeFlangeDxf(2), 'flange-rev2');
type Box = { minX: number; minY: number; maxX: number; maxY: number };
const strictlyInside = (b: Box, p: Point2D) => p.x > b.minX && p.x < b.maxX && p.y > b.minY && p.y < b.maxY;

/** Whether a point lies inside the outline the cloud's arcs stand on (its vertices). */
function inside(cloud: readonly Point2D[], p: Point2D): boolean {
  let hit = false;
  for (let i = 0, j = cloud.length - 1; i < cloud.length; j = i++) {
    const a = cloud[i], b = cloud[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}
/** The cloud holds the box whole: its corners and middle inside, and no corner of the cloud inside the box. */
const holds = (cloud: readonly Point2D[], b: Box) =>
  [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }, { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }]
    .every((p) => inside(cloud, p)) && !cloud.some((p) => strictlyInside(b, p));
/** Points along the drawn cloud: every arc sampled at 12 points. */
function outline(cloud: readonly PolylineVertex[]): Point2D[] {
  const out: Point2D[] = [];
  cloud.forEach((v, i) => {
    const next = cloud[(i + 1) % cloud.length];
    const arc = v.bulge ? bulgeToArc(v, next, v.bulge) : null;
    if (!arc) { out.push(v); return; }
    let sweep = arc.endAngle - arc.startAngle;
    while (sweep < 0) sweep += Math.PI * 2;
    for (let k = 0; k <= 12; k++) {
      const a = arc.startAngle + (sweep * k) / 12;
      out.push({ x: arc.center.x + arc.radius * Math.cos(a), y: arc.center.y + arc.radius * Math.sin(a) });
    }
  });
  return out;
}

/** The text boxes the clouds must go around: the changed text and the values of the changed dimension, both drawings. */
function changedTextBoxes(res: DwgCompareResult, a: CadDocument, b: CadDocument): Box[] {
  const boxes: Box[] = [];
  for (const c of res.changed ?? []) {
    if (c.kind === 'text') boxes.push(entityBBox(c.from, a), entityBBox(c.to, b));
    if (c.kind === 'dimension' && c.from.type === 'dimension' && c.to.type === 'dimension') {
      boxes.push(dimensionLabelBox(a, c.from), dimensionLabelBox(b, c.to));
    }
  }
  return boxes;
}

describe('DWG Compare change clouds (sammenlign-panel-01)', () => {
  it('changes far apart get a cloud each: the bore, the arc, the right edge and the far detail are not one cloud', () => {
    const res = compareDrawings(rev1(), rev2(), 1e-6, opts);
    const around = (p: Point2D) => res.revClouds.filter((c) => inside(c, p));
    const bore = around({ x: 100, y: 60 });
    expect(bore).toHaveLength(1);
    for (const far of [{ x: 215, y: 60 }, { x: 25, y: 105 }, { x: 2100, y: 60 }]) {
      expect(inside(bore[0], far), JSON.stringify(far)).toBe(false);
      expect(around(far), JSON.stringify(far)).toHaveLength(1);
    }
    expect(res.revClouds.length).toBeGreaterThanOrEqual(4);
  });

  it('no cloud runs through the text of a changed text or dimension, and one cloud holds each of them whole', () => {
    const a = rev1(), b = rev2();
    const res = compareDrawings(a, b, 1e-6, opts);
    const texts = changedTextBoxes(res, a, b);
    expect(texts.length).toBe(4);
    for (const t of texts) {
      expect(res.revClouds.some((c) => holds(c, t)), JSON.stringify(t)).toBe(true);
      for (const cloud of res.revClouds) {
        expect(outline(cloud as PolylineVertex[]).filter((p) => strictlyInside(t, p)), JSON.stringify(t)).toEqual([]);
      }
    }
  });

  it('the Text filter rebuilds the clouds around the changed text only, still around it whole', () => {
    const a = rev1(), b = rev2();
    const res = compareDrawings(a, b, 1e-6, opts);
    const shown = filterCompareResult(res, 'text');
    expect(shown.revClouds).toHaveLength(1);
    const text = (res.changed ?? []).find((c) => c.kind === 'text')!;
    expect(holds(shown.revClouds[0], entityBBox(text.to, b))).toBe(true);
    expect(holds(shown.revClouds[0], entityBBox(text.from, a))).toBe(true);
  });

  it('compare alone adds no layer: the drawing keeps its layers until the clouds are saved', () => {
    const a = rev1(), b = rev2();
    const layersA = a.layers.map((l) => l.name), layersB = b.layers.map((l) => l.name);
    compareDrawings(a, b, 1e-6, opts);
    expect(a.layers.map((l) => l.name)).toEqual(layersA);
    expect(b.layers.map((l) => l.name)).toEqual(layersB);
    expect(layersB).not.toContain(REVISION_CLOUD_LAYER);
  });

  it('saved clouds are left out when the drawings are compared again: not added objects, not clouded again', () => {
    const older = rev1();
    const first = compareDrawings(rev2(), older, 1e-6, opts);
    const { doc: withClouds, added } = addRevisionClouds(rev2(), filterCompareResult(first, 'all').revClouds);
    expect(added).toBe(5);
    for (const hidden of [true, false]) {
      const again = compareDrawings(withClouds, older, 1e-6, { ...opts, skipHiddenLayers: hidden });
      const before = compareDrawings(rev2(), older, 1e-6, { ...opts, skipHiddenLayers: hidden });
      expect(again.onlyInA.length).toBe(before.onlyInA.length);
      expect(again.onlyInB.length).toBe(before.onlyInB.length);
      expect(filterCompareResult(again, 'all').revClouds.length).toBe(filterCompareResult(before, 'all').revClouds.length);
    }
  });

  it('saved clouds are closed revision-cloud polylines on their own layer and survive F2D, DXF and DWG', async () => {
    const a = rev1(), b = rev2();
    const res = compareDrawings(a, b, 1e-6, opts);
    const saved = addRevisionClouds(b, res.revClouds);
    expect(saved.added).toBe(res.revClouds.length);
    const doc = saved.doc;
    expect(doc.layers.filter((l) => l.name === REVISION_CLOUD_LAYER)).toHaveLength(1);
    const clouds = (d: CadDocument) => d.entities.filter((e): e is PolylineEntity => e.type === 'polyline' && e.layer === REVISION_CLOUD_LAYER);
    expect(clouds(doc)).toHaveLength(res.revClouds.length);
    for (const c of clouds(doc)) {
      expect(c.closed).toBe(true);
      expect(c.vertices.every((v) => Math.abs((v.bulge ?? 0) - 0.52) < 1e-9)).toBe(true);
    }
    // Saving twice does not stack a second set of the same clouds.
    expect(addRevisionClouds(doc, res.revClouds).added).toBe(0);
    const reopen: Array<[string, () => Promise<CadDocument>]> = [
      ['F2D', async () => deserializeProject(serializeProject(doc))],
      ['DXF', async () => parseDxf(writeDxf(doc), 'clouds.dxf')],
      ['DWG', async () => (await parseDwg(writeDwgR2000(doc), 'clouds.dwg')).doc],
    ];
    for (const [format, open] of reopen) {
      const back = await open();
      expect(back.layers.some((l) => l.name === REVISION_CLOUD_LAYER), format).toBe(true);
      const got = clouds(back);
      expect(got, format).toHaveLength(res.revClouds.length);
      got.forEach((c, i) => {
        expect(c.closed, format).toBe(true);
        const want = clouds(doc)[i].vertices;
        expect(c.vertices, format).toHaveLength(want.length);
        c.vertices.forEach((v, k) => {
          expect(v.x, format).toBeCloseTo(want[k].x, 6);
          expect(v.y, format).toBeCloseTo(want[k].y, 6);
          expect(v.bulge ?? 0, format).toBeCloseTo(0.52, 6);
        });
      });
    }
  });
});
