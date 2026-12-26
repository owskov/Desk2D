/**
 * laserclean-rester-01 (A): LASERCLEAN cuts a line or arc that lies partly on top of an edge once, and removes loose
 * stubs within the tolerance — without changing a contour, opening a closed one, losing a small hole or merging cut,
 * engraving, bend and note layers. Apply is one undo step, and the Pre-Export Check (PREEXPORTAUDIT and the PDF
 * dialog) agrees with the cleaned drawing. Synthetic drawings only.
 */
import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import type { CadDocument, CadEntity } from '@core/index';
import { getPreExportCheck, isPlotPrecheckIssue, plotPrecheckQuietLaser } from '../core/compareDataQa';
import {
  applyLaserCleanupToDocument,
  cleanDocumentForLaser,
  getDefaultLaserProfile,
  parseDxfForLaser,
  writeLaserDxf,
  type LaserCleanupProfile,
} from './laserCleanup';
import { buildDxf } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';

type E = Record<string, unknown>;
const RECT = { t: 'LWPOLYLINE', layer: 'CUT', closed: true, pts: [[0, 0], [100, 0], [100, 60], [0, 60]] };
const rectLines = (layer = 'CUT'): E[] => [
  { t: 'LINE', layer, a: [0, 0], b: [100, 0] },
  { t: 'LINE', layer, a: [100, 0], b: [100, 60] },
  { t: 'LINE', layer, a: [100, 60], b: [0, 60] },
  { t: 'LINE', layer, a: [0, 60], b: [0, 0] },
];
const doc = (entities: E[], layers: string[] = ['CUT']): CadDocument =>
  parseDxfForLaser(buildDxf({ layers: layers.map((name) => ({ name })), entities }), 'rester.dxf').doc;
const profile = (tolMm = 0.001, patch: Partial<LaserCleanupProfile> = {}): LaserCleanupProfile => ({ ...getDefaultLaserProfile(), joinToleranceMm: tolMm, ...patch });
const run = (entities: E[], tolMm = 0.001, overrides?: Record<string, boolean>, layers?: string[]) => {
  const d = doc(entities, layers);
  return { d, r: cleanDocumentForLaser(d, profile(tolMm), { overrides }) };
};

/** Cut length of lines, arcs, circles and polylines (bulges as arcs). */
function cutLength(entities: readonly CadEntity[]): number {
  let sum = 0;
  for (const e of entities) {
    if (e.type === 'line') sum += Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y);
    else if (e.type === 'circle') sum += 2 * Math.PI * e.radius;
    else if (e.type === 'arc') {
      let sw = (e.clockwise ? e.startAngle - e.endAngle : e.endAngle - e.startAngle) % (2 * Math.PI);
      if (sw <= 1e-12) sw += 2 * Math.PI;
      sum += e.radius * sw;
    } else if (e.type === 'polyline') {
      const v = e.vertices;
      const n = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < n; i++) {
        const p = v[i];
        const q = v[(i + 1) % v.length];
        const chord = Math.hypot(q.x - p.x, q.y - p.y);
        const th = 4 * Math.atan(p.bulge ?? 0);
        sum += th ? (chord / (2 * Math.sin(Math.abs(th) / 2))) * Math.abs(th) : chord;
      }
    }
  }
  return sum;
}

describe('LASERCLEAN: partial overlaps are cut once', () => {
  it('red: a line on top of part of an edge leaves no double cut and the part keeps its shape', () => {
    const { r } = run([RECT, { t: 'LINE', layer: 'CUT', a: [20, 0], b: [70, 0] }]);
    expect(r.overlaps).toBe(0);
    expect(r.counts.duplicates).toBe(1);
    expect(r.closedContours).toBe(1);
    expect(r.openContours).toBe(0);
    expect(cutLength(r.kept)).toBeCloseTo(320, 6);
    expect(r.preview.cutBBox).toEqual({ minX: 0, minY: 0, maxX: 100, maxY: 60 });
  });

  it('a line partly on the edge and partly beyond keeps only the part beyond', () => {
    const { r } = run([RECT, { t: 'LINE', layer: 'CUT', a: [80, 0], b: [130, 0] }]);
    expect(r.overlaps).toBe(0);
    expect(r.closedContours).toBe(1);
    expect(cutLength(r.kept)).toBeCloseTo(320 + 30, 6);
    const lines = r.kept.filter((e) => e.type === 'line');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ p1: { x: 100, y: 0 }, p2: { x: 130, y: 0 } });
  });

  it('two collinear lines overlapping each other become one cut', () => {
    const { r } = run([{ t: 'LINE', layer: 'CUT', a: [0, 0], b: [10, 0] }, { t: 'LINE', layer: 'CUT', a: [5, 0], b: [15, 0] }]);
    expect(r.overlaps).toBe(0);
    expect(r.kept).toHaveLength(1);
    expect(cutLength(r.kept)).toBeCloseTo(15, 9);
  });

  it('a part drawn as loose lines stays closed when a longer line lies over a whole edge', () => {
    const { r } = run([...rectLines(), { t: 'LINE', layer: 'CUT', a: [0, 0], b: [150, 0] }]);
    expect(r.overlaps).toBe(0);
    expect(r.closedContours).toBe(1);
    expect(cutLength(r.kept)).toBeCloseTo(320 + 50, 6);
  });

  it('arcs: an arc on a circle goes, and overlapping arcs of one circle are cut once and close', () => {
    const onCircle = run([{ t: 'CIRCLE', layer: 'CUT', c: [0, 0], r: 10 }, { t: 'ARC', layer: 'CUT', c: [0, 0], r: 10, s: 30, e: 120 }]).r;
    expect(onCircle.overlaps).toBe(0);
    expect(onCircle.counts.duplicates).toBe(1);
    expect(cutLength(onCircle.kept)).toBeCloseTo(20 * Math.PI, 6);
    const arcs = run([
      { t: 'ARC', layer: 'CUT', c: [0, 0], r: 10, s: 0, e: 180 },
      { t: 'ARC', layer: 'CUT', c: [0, 0], r: 10, s: 90, e: 270 },
      { t: 'ARC', layer: 'CUT', c: [0, 0], r: 10, s: 270, e: 360 },
    ]).r;
    expect(arcs.overlaps).toBe(0);
    expect(arcs.closedContours).toBe(1);
    expect(arcs.openContours).toBe(0);
    expect(cutLength(arcs.kept)).toBeCloseTo(20 * Math.PI, 6);
  });

  it('polylines: an open polyline along an edge keeps only what is off the edge; a bulge on a hole goes', () => {
    const { r } = run([RECT, { t: 'LWPOLYLINE', layer: 'CUT', pts: [[20, 0], [70, 0], [70, -20]] }]);
    expect(r.overlaps).toBe(0);
    expect(r.closedContours).toBe(1);
    expect(cutLength(r.kept)).toBeCloseTo(320 + 20, 6);
    const hole = run([RECT, { t: 'CIRCLE', layer: 'CUT', c: [50, 30], r: 5 }, { t: 'LWPOLYLINE', layer: 'CUT', pts: [[55, 30, 1], [45, 30]] }]).r;
    expect(hole.overlaps).toBe(0);
    expect(hole.closedContours).toBe(2);
    expect(cutLength(hole.kept)).toBeCloseTo(320 + 10 * Math.PI, 6);
  });

  it('cut, engraving and bend layers are never merged across: the marks stay on their own layer', () => {
    const { r } = run(
      [RECT, { t: 'LINE', layer: 'ENGRAVE', a: [20, 0], b: [70, 0] }, { t: 'LINE', layer: 'BEND', a: [0, 30], b: [100, 30] }, { t: 'LINE', layer: 'BEND', a: [0, 30], b: [40, 30] }],
      0.001,
      { bend: false },
      ['CUT', 'ENGRAVE', 'BEND'],
    );
    expect(r.engraveItems.map((b) => b.entity.type)).toEqual(['line']);
    expect(r.bendLines).toHaveLength(2);
    expect(cutLength(r.kept)).toBeCloseTo(320, 6);
    expect(r.counts.duplicates).toBe(0);
  });

  it('with Duplicates off the overlap is still reported, not trimmed', () => {
    const { r } = run([RECT, { t: 'LINE', layer: 'CUT', a: [20, 0], b: [70, 0] }], 0.001, { duplicates: false });
    expect(r.overlaps).toBe(1);
    expect(r.warnings.some((w) => w.includes('cut twice'))).toBe(true);
  });
});

describe('LASERCLEAN: loose stubs within the tolerance', () => {
  const stubs: E[] = [
    RECT,
    { t: 'LINE', layer: 'CUT', a: [100, 30], b: [100.03, 30] },
    { t: 'LINE', layer: 'CUT', a: [50, 30], b: [50.03, 30] },
  ];

  it('red: a 0.03 mm stub on an edge and a loose 0.03 mm speck go when the tolerance covers them', () => {
    const { r } = run(stubs, 0.05);
    expect(r.counts.tiny).toBe(2);
    expect(r.openContours).toBe(0);
    expect(r.closedContours).toBe(1);
    expect(cutLength(r.kept)).toBeCloseTo(320, 6);
  });

  it('they stay when the tolerance is smaller than they are', () => {
    const { r } = run(stubs, 0.001);
    expect(r.counts.tiny).toBe(0);
    expect(r.openContours).toBe(2);
  });

  it('a short piece that is part of the contour stays: a 0.03 mm chamfer between two edges', () => {
    const { r } = run([
      { t: 'LINE', layer: 'CUT', a: [0, 0], b: [99.97, 0] },
      { t: 'LINE', layer: 'CUT', a: [99.97, 0], b: [100, 0.03] },
      { t: 'LINE', layer: 'CUT', a: [100, 0.03], b: [100, 60] },
      { t: 'LINE', layer: 'CUT', a: [100, 60], b: [0, 60] },
      { t: 'LINE', layer: 'CUT', a: [0, 60], b: [0, 0] },
    ], 0.05);
    expect(r.counts.tiny).toBe(0);
    expect(r.closedContours).toBe(1);
    expect(r.openContours).toBe(0);
  });

  it('small holes never go: a 0.02 mm circle and a 0.02 mm square', () => {
    const { r } = run([
      RECT,
      { t: 'CIRCLE', layer: 'CUT', c: [30, 30], r: 0.01 },
      { t: 'LWPOLYLINE', layer: 'CUT', closed: true, pts: [[60, 30], [60.02, 30], [60.02, 30.02], [60, 30.02]] },
    ], 0.05);
    expect(r.counts.tiny).toBe(0);
    expect(r.closedContours).toBe(3);
  });
});

describe('LASERCLEAN: Apply, undo and the Pre-Export Check after cleaning', () => {
  const messy: E[] = [
    RECT,
    { t: 'CIRCLE', layer: 'CUT', c: [50, 30], r: 8 },
    { t: 'LINE', layer: 'CUT', a: [20, 0], b: [70, 0] },
    { t: 'LINE', layer: 'CUT', a: [100, 30], b: [100.03, 30] },
    { t: 'ARC', layer: 'CUT', c: [50, 30], r: 8, s: 0, e: 90 },
  ];

  it('one undo brings everything back (Apply makes a new drawing and leaves the old one untouched)', () => {
    const d = doc(messy);
    const before = structuredClone(d);
    const r = cleanDocumentForLaser(d, profile(0.05));
    const applied = applyLaserCleanupToDocument(d, r);
    expect(d).toEqual(before);
    expect(applied.entities.length).toBeLessThan(d.entities.length);
    const again = cleanDocumentForLaser(applied, profile(0.05));
    expect(again.overlaps).toBe(0);
    expect(again.openContours).toBe(0);
    expect(again.removedTotal).toBe(0);
  });

  it('PREEXPORTAUDIT and the PDF dialog say the same: before cleaning both flag it, after cleaning neither does', () => {
    const d = doc(messy);
    const state = (x: CadDocument) => {
      const cats = getPreExportCheck(x);
      const n = (k: string) => cats.find((c) => c.key === k)?.count ?? 0;
      const issues = cats.filter((c) => isPlotPrecheckIssue(c, x)).length;
      const quiet = plotPrecheckQuietLaser(cats, x).length;
      return { audit: n('openEnds') + n('doublePaths'), pdfGreen: issues === 0 && quiet === 0 };
    };
    const dirty = state(d);
    expect(dirty.audit).toBeGreaterThan(0);
    expect(dirty.pdfGreen).toBe(false);
    const clean = state(applyLaserCleanupToDocument(d, cleanDocumentForLaser(d, profile(0.05))));
    expect(clean.audit).toBe(0);
    expect(clean.pdfGreen).toBe(true);
  });

  it('measured in the saved DXF: the cut length drops by the double and loose parts, the part size stays', () => {
    const d = doc(messy);
    const lengthOf = (r: ReturnType<typeof cleanDocumentForLaser>) => {
      const saved = parseDxf(writeLaserDxf(r, profile().output).text, 'laser.dxf');
      return { len: cutLength(saved.entities), box: r.preview.cutBBox };
    };
    const old = lengthOf(cleanDocumentForLaser(d, profile(0.05), { overrides: { duplicates: false, tiny: false } }));
    const now = lengthOf(cleanDocumentForLaser(d, profile(0.05)));
    expect(old.len).toBeCloseTo(320 + 16 * Math.PI + 50 + 0.03 + 4 * Math.PI, 3);
    expect(now.len).toBeCloseTo(320 + 16 * Math.PI, 3);
    expect(now.box).toEqual({ minX: 0, minY: 0, maxX: 100, maxY: 60 });
  });
});
