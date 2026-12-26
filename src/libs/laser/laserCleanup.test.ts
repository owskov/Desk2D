import { describe, expect, it } from 'vitest';
import { isFullEllipseSweep, parseDxf, parseDxfWithStats, unsupportedDxfUnitsReason, writeDxf } from '@dxf/index';
import { sampleEllipse } from '@geom/index';
import { aciToHex, type CadEntity, type CircleEntity, type PolylineEntity } from '@core/index';
import {
  applyLaserCleanupToDocument,
  classifyCadName,
  cleanDocumentForLaser,
  collectLaserSourceLayers,
  getDefaultLaserProfile,
  matchesLayerPatterns,
  parseDxfForLaser,
  sanitizeLaserProfile,
  writeLaserDxf,
  type LaserCleanupProfile,
} from './laserCleanup';
import { buildDxf, makeSheetMetalDrawing, makeSyntheticBatch } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';
import { cpuNow } from '../../test-support/cpuTime';

function clean(dxf: string, profile: LaserCleanupProfile = getDefaultLaserProfile(), overrides?: Record<string, boolean>) {
  const { doc } = parseDxfForLaser(dxf, 'test.dxf');
  return { doc, res: cleanDocumentForLaser(doc, profile, { overrides }) };
}

const circlesOf = (ents: CadEntity[]) => ents.filter((e): e is CircleEntity => e.type === 'circle');
const polysOf = (ents: CadEntity[]) => ents.filter((e): e is PolylineEntity => e.type === 'polyline');

describe('layer / block name classification', () => {
  it('only removes effective layer 0 geometry, not explicit layers inside neutral block references', () => {
    const { doc } = parseDxfForLaser(buildDxf({
      layers: [{ name: 'CUT' }, { name: 'SHOP_A' }],
      blocks: [
        { name: 'INNER', entities: [{ t: 'CIRCLE', layer: '0', c: [5, 5], r: 1 }] },
        { name: 'OUTER', entities: [{ t: 'INSERT', name: 'INNER', layer: '0', p: [0, 0] }] },
        { name: 'CUT_PART', entities: [{ t: 'CIRCLE', layer: 'CUT', c: [20, 20], r: 4 }] },
      ],
      entities: [
        { t: 'INSERT', name: 'OUTER', layer: 'SHOP_A', p: [0, 0] },
        { t: 'INSERT', name: 'CUT_PART', layer: '0', p: [0, 0] },
        { t: 'CIRCLE', layer: '0', c: [35, 35], r: 6 },
      ],
    }), 'neutral.dxf');
    expect([...collectLaserSourceLayers(doc, new Set(doc.entities.slice(0, 2).map((e) => e.id))).keys()].sort()).toEqual(['cut', 'shop_a']);
    const profile = { ...getDefaultLaserProfile(), useGeometry: false };
    const result = cleanDocumentForLaser(doc, profile, { removedLayerKeys: new Set(['0']) });
    expect(circlesOf(result.kept).map((circle) => circle.radius)).toEqual([1, 4]);
    expect(result.preview.layers.get('0')?.path).toContain('41');
    expect(result.preview.layers.get('0')?.path).not.toContain('24');
    expect(result.counts.custom).toBe(1);
  });
  it('indexes used layers and removes the exact selected batch layer, even inside blocks', () => {
    const { doc } = parseDxfForLaser(buildDxf({
      layers: ['CUT', 'SHOP_A', 'SHOP_AB', 'UNUSED'].map((name) => ({ name })),
      blocks: [{ name: 'PART_MARKS', entities: [{ t: 'CIRCLE', layer: '0', c: [5, 5], r: 1 }] }],
      entities: [
        { t: 'INSERT', name: 'PART_MARKS', layer: 'SHOP_A', p: [0, 0] },
        { t: 'CIRCLE', layer: 'SHOP_AB', c: [20, 20], r: 4 },
        { t: 'CIRCLE', layer: 'CUT', c: [35, 35], r: 6 },
      ],
    }), 'batch.dxf');
    const profile = { ...getDefaultLaserProfile(), keepLayers: 'SHOP*', useGeometry: false };
    const original = cleanDocumentForLaser(doc, profile);
    const cleaned = cleanDocumentForLaser(doc, profile, { removedLayerKeys: new Set(['shop_a']) });
    expect([...cleaned.preview.layers.keys()].sort()).toEqual(['cut', 'shop_a', 'shop_ab']);
    expect(cleaned.preview.layers.get('shop_a')?.path).toBeTruthy();
    expect(circlesOf(original.kept).map((circle) => circle.radius)).toEqual([1, 4, 6]);
    expect(circlesOf(cleaned.kept).map((circle) => circle.radius)).toEqual([4, 6]);
    expect(cleaned.counts.custom).toBe(1);
  });
  it('recognises EN/DA/DE names and ignores cut layers', () => {
    expect(classifyCadName('TITLEBLOCK')).toBe('titleblock');
    expect(classifyCadName('A3_RAMME')).toBe('titleblock');
    expect(classifyCadName('Tegningshoved')).toBe('titleblock');
    expect(classifyCadName('BEMAALING')).toBe('dimension');
    expect(classifyCadName('AM_7_DIM')).toBe('dimension');
    expect(classifyCadName('Bemaßung')).toBe('dimension');
    expect(classifyCadName('TEKST')).toBe('text');
    expect(classifyCadName('BUKKELINJER')).toBe('bend');
    expect(classifyCadName('BendLines')).toBe('bend');
    expect(classifyCadName('Gevind')).toBe('thread');
    expect(classifyCadName('CSK')).toBe('countersink');
    expect(classifyCadName('Undersænkning')).toBe('countersink');
    expect(classifyCadName('CENTER')).toBe('centerline');
    expect(classifyCadName('Defpoints')).toBe('construction');
    expect(classifyCadName('HJAELP')).toBe('construction');
    for (const cut of ['0', 'KONTUR', 'CUT', 'Outline', 'Part1', 'LASER', 'Kant', 'Sheet', 'Plate']) expect(classifyCadName(cut)).toBeNull();
  });

  it('matches wildcard layer patterns', () => {
    expect(matchesLayerPatterns('MARK_01', 'mark*, engrave')).toBe(true);
    expect(matchesLayerPatterns('ENGRAVE', 'mark*, engrave')).toBe(true);
    expect(matchesLayerPatterns('CUT', 'mark*, engrave')).toBe(false);
    expect(matchesLayerPatterns('x', '')).toBe(false);
  });
});

describe('cleanDocumentForLaser — synthetic sheet-metal drawing', () => {
  for (const frame of ['geometry', 'block', 'layer', 'none'] as const) {
    it(`removes all noise and keeps exact cut geometry (frame: ${frame})`, () => {
      const { dxf, expect: ex } = makeSheetMetalDrawing({ frame });
      const { res } = clean(dxf);
      // The countersink has a "CSK 90°" callout next to it → confident, no review needed.
      expect(res.warnings.filter((w) => !w.startsWith('1 duplicate'))).toEqual([]);
      expect(res.closedContours).toBe(ex.closedContours);
      expect(res.openContours).toBe(0);
      // Kept circles: hole Ø10, drill Ø6.8, Ø12 — the countersink circle Ø20 is gone.
      const circles = circlesOf(res.kept)
        .map((c) => `${c.center.x},${c.center.y},${c.radius}`)
        .sort();
      expect(circles).toEqual(ex.circles.map((c) => `${c.c[0]},${c.c[1]},${c.r}`).sort());
      // Outline joined into one closed 4-vertex polyline with the exact corners.
      const outline = polysOf(res.kept).find((p) => p.vertices.length === 4 && p.vertices.every((v) => !v.bulge));
      expect(outline?.closed).toBe(true);
      const corners = outline!.vertices.map((v) => `${v.x},${v.y}`).sort();
      expect(corners).toEqual(['0,0', `${ex.outline.w},0`, `${ex.outline.w},${ex.outline.h}`, `0,${ex.outline.h}`].sort());
      // Slot polyline kept untouched (vertices + bulges).
      const slot = polysOf(res.kept).find((p) => p.vertices.some((v) => v.bulge));
      expect(slot?.vertices.map((v) => [v.x, v.y, v.bulge ?? 0])).toEqual(ex.slot);
      expect(res.kept).toHaveLength(5);
      // Counts per category.
      expect(res.counts.dimension).toBeGreaterThanOrEqual(4);
      expect(res.counts.text).toBeGreaterThanOrEqual(3);
      expect(res.counts.bend).toBe(2);
      expect(res.counts.countersink).toBe(1);
      expect(res.counts.thread).toBe(1);
      expect(res.counts.centerline).toBe(3);
      expect(res.counts.hatch).toBe(1);
      expect(res.counts.construction).toBe(2);
      expect(res.counts.duplicates).toBe(1);
      expect(res.counts.tiny).toBe(1);
      if (frame !== 'none') expect(res.counts.titleblock).toBeGreaterThanOrEqual(6);
      else expect(res.counts.titleblock).toBe(0);
    });
  }

  it('warns about open contours with the gap location', () => {
    const { dxf } = makeSheetMetalDrawing({ openGap: true });
    const { res } = clean(dxf);
    expect(res.openContours).toBe(1);
    expect(res.closedContours).toBe(4);
    expect(res.warnings.some((w) => w.includes('open contour'))).toBe(true);
    expect(res.preview.openEnds.length).toBe(2);
  });

  it('warns about an open contour when the whole plate is drawn on layer 0, without a cut layer (gns-pdf-plot-02)', () => {
    const dxf = buildDxf({
      units: 4,
      entities: [
        { t: 'LINE', layer: '0', a: [0, 0], b: [200, 0] },
        { t: 'LINE', layer: '0', a: [200, 0], b: [200, 100] },
        { t: 'LINE', layer: '0', a: [200, 100], b: [0, 100] },
        { t: 'LINE', layer: '0', a: [0, 100], b: [0, 0.5] },
        { t: 'CIRCLE', layer: '0', c: [40, 30], r: 5 },
      ],
    });
    const { res } = clean(dxf);
    expect(res.openContours).toBe(1);
    expect(res.closedContours).toBe(1);
    expect(res.warnings.some((w) => w.includes('open contour'))).toBe(true);
    expect(res.preview.openEnds.length).toBe(2);
  });

  it('each rule can be switched off, globally and per file', () => {
    const { dxf } = makeSheetMetalDrawing({ frame: 'none' });
    const p = getDefaultLaserProfile();
    p.rules.countersink = false;
    const a = clean(dxf, p).res;
    expect(circlesOf(a.kept)).toHaveLength(4);
    expect(a.counts.countersink).toBe(0);
    // Per-file override switches the thread rule off for this file only.
    const b = clean(dxf, getDefaultLaserProfile(), { thread: false }).res;
    expect(b.counts.thread).toBe(0);
    expect(b.kept.some((e) => e.type === 'arc')).toBe(true);
    // Override can also force a profile-off rule on.
    const c = clean(dxf, p, { countersink: true }).res;
    expect(c.counts.countersink).toBe(1);
  });

  it('keep-layers protect cut geometry, custom layer/colour rules remove marking', () => {
    const dxf = buildDxf({
      layers: [{ name: 'CENTER', color: 7 }, { name: 'MARK', color: 1 }],
      entities: [
        { t: 'LWPOLYLINE', layer: 'CENTER', closed: true, pts: [[0, 0], [50, 0], [50, 50], [0, 50]] },
        { t: 'LINE', layer: 'MARK', a: [10, 10], b: [20, 10] },
        { t: 'CIRCLE', layer: '0', color: 1, c: [25, 25], r: 3 },
      ],
    });
    const p = getDefaultLaserProfile();
    expect(clean(dxf, p).res.kept.length).toBe(2); // centre layer name removes the part!
    p.keepLayers = 'CENTER';
    p.removeLayers = 'mark*';
    p.removeColors = [1];
    const r = clean(dxf, p).res;
    expect(r.kept).toHaveLength(1);
    expect(r.counts.custom).toBe(2);
  });

  it('does not mistake a plain rectangular plate or a washer for frame/countersink', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[0, 0], [420, 0], [420, 297], [0, 297]] },
        { t: 'CIRCLE', layer: '0', c: [100, 100], r: 10 },
        { t: 'CIRCLE', layer: '0', c: [300, 100], r: 10 },
        // washer drawn outside the plate: outer Ø40 / inner Ø20 — both cut
        { t: 'CIRCLE', layer: '0', c: [600, 100], r: 20 },
        { t: 'CIRCLE', layer: '0', c: [600, 100], r: 10 },
      ],
    });
    const { res } = clean(dxf);
    expect(res.removedTotal).toBe(0);
    expect(res.kept).toHaveLength(5);
  });

  it('never removes everything silently — explains how to fix it', () => {
    const dxf = buildDxf({ layers: [{ name: 'DIM', color: 3 }], entities: [{ t: 'LINE', layer: 'DIM', a: [0, 0], b: [10, 0] }] });
    const { res } = clean(dxf);
    expect(res.kept).toHaveLength(0);
    expect(res.warnings[0]).toMatch(/No cut geometry left.*Exceptions.*Keep layers/);
  });

  it('reports overlapping collinear lines (Duplicates off; with it on they are cut once)', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LINE', layer: '0', a: [0, 0], b: [10, 0] },
        { t: 'LINE', layer: '0', a: [5, 0], b: [15, 0] },
      ],
    });
    const p = getDefaultLaserProfile();
    p.joinContours = false;
    expect(clean(dxf, p).res.overlaps).toBe(0);
    const { res } = clean(dxf, p, { duplicates: false });
    expect(res.overlaps).toBe(1);
    expect(res.warnings.some((w) => w.includes('overlapping'))).toBe(true);
  });
});

describe('laser DXF output', () => {
  for (const format of ['R12', 'R2000'] as const) {
    it(`writes ${format} on one layer/colour and round-trips the exact geometry`, () => {
      const { dxf, expect: ex } = makeSheetMetalDrawing({ frame: 'block', w: 187.25, h: 93.125 });
      const { res } = clean(dxf);
      const { text } = writeLaserDxf(res, { format, layerName: 'LASER_CUT', colorAci: 3 });
      expect(text).toContain(format === 'R12' ? 'AC1009' : 'AC1015');
      const back = parseDxf(text, 'out.dxf');
      const ents = back.entities;
      expect(ents.length).toBe(5);
      expect(new Set(ents.map((e) => e.layer))).toEqual(new Set(['LASER_CUT']));
      expect(back.layers.find((l) => l.name === 'LASER_CUT')?.color.toLowerCase()).toBe(aciToHex(3).toLowerCase());
      expect(back.settings.units).toBe('mm');
      const circles = circlesOf(ents).map((c) => `${c.center.x},${c.center.y},${c.radius}`).sort();
      expect(circles).toEqual(ex.circles.map((c) => `${c.c[0]},${c.c[1]},${c.r}`).sort());
      const outline = polysOf(ents).find((p) => p.vertices.length === 4 && p.vertices.every((v) => !v.bulge));
      expect(outline?.closed).toBe(true);
      expect(outline!.vertices.map((v) => `${v.x},${v.y}`).sort()).toEqual(['0,0', '187.25,0', '187.25,93.125', '0,93.125'].sort());
      expect(text).not.toMatch(/SYNTHETIC BRACKET|BEMAALING|DIMENSION|HATCH/);
    });
  }
});

describe('in-drawing apply and batch', () => {
  it('apply removes only the removed objects and keeps cut ids', () => {
    const { dxf } = makeSheetMetalDrawing({ frame: 'block' });
    const { doc, res } = clean(dxf);
    const next = applyLaserCleanupToDocument(doc, res);
    expect(next.entities.some((e) => e.type === 'dimension' || e.type === 'text' || e.type === 'insert' || e.type === 'hatch')).toBe(false);
    // Untouched cut objects keep their ids (circles, slot)…
    const resultIds = new Set(res.kept.map((e) => e.id));
    const keptIds = doc.entities.filter((e) => e.layer === 'KONTUR' && resultIds.has(e.id)).map((e) => e.id);
    expect(keptIds.length).toBeGreaterThanOrEqual(4);
    for (const id of keptIds) expect(next.entities.some((e) => e.id === id)).toBe(true);
    // …and the loose outline lines become the same closed polyline as in the "After" preview.
    expect(next.entities.some((e) => e.type === 'line')).toBe(false);
    const outline = polysOf(next.entities).find((p) => p.closed && p.vertices.length === 4 && p.vertices.every((v) => !v.bulge));
    expect(outline).toBeDefined();
    const again = cleanDocumentForLaser(next, getDefaultLaserProfile());
    expect(again.removedTotal).toBe(0);
    expect(again.joinedSegments).toBe(0);
  });

  it('noun-first scope only touches the selection', () => {
    const { dxf } = makeSheetMetalDrawing({ frame: 'none' });
    const { doc } = clean(dxf);
    const texts = doc.entities.filter((e) => e.type === 'text');
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile(), { scopeIds: new Set([texts[0].id]) });
    expect(res.removedTopLevelIds).toEqual([texts[0].id]);
    expect(applyLaserCleanupToDocument(doc, res).entities).toHaveLength(doc.entities.length - 1);
  });

  it('cleans a batch of 100 synthetic files quickly and consistently', () => {
    const t0 = cpuNow();
    const batch = makeSyntheticBatch(100);
    for (const f of batch) {
      const { res } = clean(f.dxf);
      expect(res.closedContours, f.name).toBe(f.expect.closedContours);
      expect(res.openContours, f.name).toBe(f.expect.openContours);
      expect(circlesOf(res.kept), f.name).toHaveLength(3);
    }
    expect(cpuNow() - t0).toBeLessThan(20000);
  });

  it('sanitizes stored profiles', () => {
    expect(sanitizeLaserProfile(null)).toBeNull();
    const p = sanitizeLaserProfile({ id: 'x', name: 'Mine', rules: { text: false, bogus: true }, removeColors: [1, 999, 'a'], output: { format: 'R2000', layerName: 'a/b', colorAci: 3 } });
    expect(p?.rules.text).toBe(false);
    expect(p?.rules.dimension).toBe(true);
    expect(p?.removeColors).toEqual([1]);
    expect(p?.output).toEqual({ format: 'R2000', layerName: 'a_b', colorAci: 3 });
  });
});

/** Council probe cases — geometry that LOOKS like markings but is real cut geometry. */
describe('heuristics never delete real cut geometry', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number, layer = '0') => ({
    t: 'LWPOLYLINE', layer, closed: true, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
  });

  it('keeps the diameter edge of a half-round part (not a centre mark)', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'ARC', layer: '0', c: [0, 0], r: 20, s: 0, e: 180 },
        { t: 'LINE', layer: '0', a: [-20, 0], b: [20, 0] },
        { t: 'CIRCLE', layer: '0', c: [0, 0], r: 15 },
      ],
    });
    const { res } = clean(dxf);
    expect(res.counts.centerline).toBe(0);
    expect(res.closedContours).toBe(2);
    expect(res.openContours).toBe(0);
  });

  it('keeps a slot edge passing through a hole centre', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'CIRCLE', layer: '0', c: [0, 0], r: 30 },
        { t: 'CIRCLE', layer: '0', c: [0, 0], r: 12 },
        // slot from the centre outwards: two lines + two arcs, one line on the centre axis
        { t: 'LINE', layer: '0', a: [-5, 0], b: [10, 0] },
        { t: 'ARC', layer: '0', c: [10, 2], r: 2, s: 270, e: 90 },
        { t: 'LINE', layer: '0', a: [10, 4], b: [-5, 4] },
        { t: 'ARC', layer: '0', c: [-5, 2], r: 2, s: 90, e: 270 },
      ],
    });
    const { res } = clean(dxf);
    expect(res.counts.centerline).toBe(0);
    expect(res.openContours).toBe(0);
    expect(res.closedContours).toBe(3);
  });

  it('keeps a connected 270° lug arc around a bolt hole and a lone C-cut arc', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'ARC', layer: '0', c: [0, 0], r: 10, s: 0, e: 270 },
        { t: 'LINE', layer: '0', a: [10, 0], b: [30, 0] },
        { t: 'LINE', layer: '0', a: [30, 0], b: [30, -10] },
        { t: 'LINE', layer: '0', a: [30, -10], b: [0, -10] },
        { t: 'CIRCLE', layer: '0', c: [0, 0], r: 7 },
        // lone C-shaped cut (no concentric circle) → open contour, not "thread"
        { t: 'ARC', layer: '0', c: [100, 0], r: 8, s: 0, e: 270 },
      ],
    });
    const { res } = clean(dxf);
    expect(res.counts.thread).toBe(0);
    expect(res.kept.filter((e) => e.type === 'arc' || e.type === 'polyline')).toHaveLength(2);
    expect(res.openContours).toBe(1);
  });

  it('keeps a washer nested in a plate cut-out and a large flange ring (no countersink)', () => {
    const dxf = buildDxf({
      entities: [
        rect(0, 0, 400, 200),
        // cut-out Ø100 with a washer Ø40/Ø20 cut from the scrap
        { t: 'CIRCLE', layer: '0', c: [100, 100], r: 50 },
        { t: 'CIRCLE', layer: '0', c: [100, 100], r: 20 },
        { t: 'CIRCLE', layer: '0', c: [100, 100], r: 10 },
        // flange ring Ø150/Ø100 in the plate — too large for a countersink
        { t: 'CIRCLE', layer: '0', c: [290, 100], r: 75 },
        { t: 'CIRCLE', layer: '0', c: [290, 100], r: 50 },
      ],
    });
    const { res } = clean(dxf);
    expect(res.counts.countersink).toBe(0);
    expect(res.removedTotal).toBe(0);
  });

  it('does not take a 297×210 bezel with a window and notes for a drawing frame', () => {
    const dxf = buildDxf({
      entities: [
        rect(0, 0, 297, 210),
        rect(15, 15, 282, 195),
        { t: 'TEXT', layer: '0', p: [200, 20], h: 3, text: 'NOTE 1' },
        { t: 'TEXT', layer: '0', p: [200, 30], h: 3, text: 'NOTE 2' },
        { t: 'TEXT', layer: '0', p: [200, 40], h: 3, text: 'NOTE 3' },
      ],
    });
    const { res } = clean(dxf);
    expect(res.counts.titleblock).toBe(0);
    expect(res.closedContours).toBe(2);
  });

  it('a nested title block only removes its own children, not the parent part', () => {
    const dxf = buildDxf({
      blocks: [
        { name: 'TITLEBLOCK', entities: [rect(0, 0, 420, 297), { t: 'LINE', layer: '0', a: [240, 0], b: [240, 40] }] },
        {
          name: 'SHEET_1',
          entities: [
            { t: 'INSERT', name: 'TITLEBLOCK', layer: '0', p: [-50, -50] },
            rect(0, 0, 120, 60),
            { t: 'CIRCLE', layer: '0', c: [30, 30], r: 5 },
          ],
        },
      ],
      entities: [{ t: 'INSERT', name: 'SHEET_1', layer: '0', p: [0, 0] }],
    });
    const { doc, res } = clean(dxf);
    expect(res.counts.titleblock).toBe(2);
    expect(res.kept).toHaveLength(2);
    // Apply replaces the block reference by its kept children only.
    const next = applyLaserCleanupToDocument(doc, res);
    expect(next.entities.map((e) => e.type).sort()).toEqual(['circle', 'polyline']);
  });

  it('keeps the drill circle on a thread / countersink layer', () => {
    const dxf = buildDxf({
      layers: [{ name: 'GEVIND', color: 2 }, { name: 'CSK', color: 3 }],
      entities: [
        rect(0, 0, 100, 50),
        // drill + thread circle both on GEVIND → innermost (the hole) kept
        { t: 'CIRCLE', layer: 'GEVIND', c: [20, 25], r: 3.4 },
        { t: 'CIRCLE', layer: 'GEVIND', c: [20, 25], r: 4 },
        // lone hole on the CSK layer → kept
        { t: 'CIRCLE', layer: 'CSK', c: [60, 25], r: 5 },
      ],
    });
    const { res } = clean(dxf);
    expect(circlesOf(res.kept).map((c) => c.radius).sort()).toEqual([3.4, 5]);
    expect(res.counts.thread).toBe(1);
    expect(res.notes.some((n) => n.includes('hole circle'))).toBe(true);
  });

  it('ambiguous part-like names are not treated as markings', () => {
    for (const n of ['POS1', 'POS_12', 'POSITIONING', 'DOOR_FRAME', 'RAMME_3MM', 'CENTER_PLATE', 'CENTERHOLES', 'GUIDE_BAR', 'REFERENCE_EDGE', 'GEVINDHUL', 'TAPPED_PLATE', 'MASS_PART']) {
      expect(classifyCadName(n), n).toBeNull();
    }
    for (const [n, cat] of [['FRAME', 'titleblock'], ['BORDER', 'titleblock'], ['CENTER', 'centerline'], ['TAP', 'thread'], ['AM_0_DIM', 'dimension']] as const) {
      expect(classifyCadName(n), n).toBe(cat);
    }
  });

  it('keeps a dashed edge-to-edge line when the bend rule is off — as a bend line, not a cut', () => {
    const dxf = buildDxf({
      ltypes: ['DASHED'],
      entities: [rect(0, 0, 100, 50), { t: 'LINE', layer: '0', ltype: 'DASHED', a: [50, 0], b: [50, 50] }],
    });
    expect(clean(dxf).res.counts.bend).toBe(1);
    const off = clean(dxf, getDefaultLaserProfile(), { bend: false }).res;
    expect(off.counts.bend + off.counts.construction).toBe(0);
    expect(off.kept).toHaveLength(1);
    expect(off.bendLines.map((b) => [b.entity.type, b.layer])).toEqual([['line', 'BEND']]);
  });

  it('removes objects on switched-off layers', () => {
    const dxf = buildDxf({ layers: [{ name: 'OLD', color: -7 }], entities: [rect(0, 0, 10, 10), { t: 'LINE', layer: 'OLD', a: [20, 0], b: [30, 0] }] });
    const { res } = clean(dxf);
    expect(res.kept).toHaveLength(1);
    expect(res.counts.construction).toBe(1);
  });

  it('the conservative profile skips geometry guessing but still uses linetypes', () => {
    const { dxf } = makeSheetMetalDrawing({ frame: 'geometry' });
    const p = sanitizeLaserProfile({ id: 'names-only', name: 'x', useGeometry: false })!;
    const { res } = clean(dxf, p);
    expect(res.counts.thread + res.counts.countersink + res.counts.titleblock).toBe(0);
    // BUKKELINJER layer + the DASHED line on layer 0 (linetype, no edge-to-edge test needed)
    expect(res.counts.bend).toBe(2);
    // CENTER layer line is removed; the centre-mark cross (solid, geometry rule) stays
    expect(res.counts.centerline).toBe(1);
    expect(res.notes.some((n) => n.includes('Geometry rules are off'))).toBe(true);
  });
});

describe('joining, overlaps and output details', () => {
  it('finds overlaps that end up inside a joined polyline (Duplicates off)', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LINE', layer: '0', a: [0, 0], b: [10, 0] },
        { t: 'LINE', layer: '0', a: [10, 0], b: [20, 0] },
        { t: 'LINE', layer: '0', a: [5, 0], b: [15, 0] },
      ],
    });
    expect(clean(dxf).res.overlaps).toBe(0);
    const { res } = clean(dxf, getDefaultLaserProfile(), { duplicates: false });
    expect(res.overlaps).toBeGreaterThanOrEqual(1);
  });

  it('a stub at the start vertex does not break a closed loop open', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LINE', layer: '0', a: [0, 0], b: [10, 0] },
        { t: 'LINE', layer: '0', a: [10, 0], b: [10, 10] },
        { t: 'LINE', layer: '0', a: [10, 10], b: [0, 10] },
        { t: 'LINE', layer: '0', a: [0, 10], b: [0, 0] },
        { t: 'LINE', layer: '0', a: [0, 0], b: [-5, -5] },
      ],
    });
    const { res } = clean(dxf);
    expect(res.closedContours).toBe(1);
    expect(res.openContours).toBe(1);
  });

  it('writes an open polyline that returns to its start as a closed polyline', () => {
    const dxf = buildDxf({ entities: [{ t: 'LWPOLYLINE', layer: '0', closed: false, pts: [[0, 0], [10, 0], [10, 10], [0, 0]] }] });
    const { res } = clean(dxf);
    expect(res.closedContours).toBe(1);
    const back = parseDxf(writeLaserDxf(res, { format: 'R12', layerName: 'CUT', colorAci: 7 }).text, 'o.dxf');
    const poly = polysOf(back.entities)[0];
    expect(poly.closed).toBe(true);
    expect(poly.vertices).toHaveLength(3);
  });

  it('output layer "0" is written once (R12 and R2000)', () => {
    const { dxf } = makeSheetMetalDrawing({ frame: 'none' });
    const { res } = clean(dxf);
    for (const format of ['R12', 'R2000'] as const) {
      const { text } = writeLaserDxf(res, { format, layerName: '0', colorAci: 1 });
      const back = parseDxf(text, 'o.dxf');
      expect(back.layers.filter((l) => l.name === '0'), format).toHaveLength(1);
      expect(back.layers.find((l) => l.name === '0')?.color.toLowerCase(), format).toBe(aciToHex(1).toLowerCase());
      expect(new Set(back.entities.map((e) => e.layer)), format).toEqual(new Set(['0']));
    }
  });
});

describe('council round 2 regressions', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number, layer = '0') => ({
    t: 'LWPOLYLINE', layer, closed: true, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
  });

  it('apply keeps an untouched block reference without duplicating its geometry', () => {
    const dxf = buildDxf({
      blocks: [{ name: 'BRACKET', entities: [rect(0, 0, 50, 20), { t: 'CIRCLE', layer: '0', c: [10, 10], r: 3 }] }],
      entities: [{ t: 'INSERT', name: 'BRACKET', layer: '0', p: [0, 0] }, { t: 'TEXT', layer: '0', p: [0, 30], text: 'NOTE' }],
    });
    const { doc, res } = clean(dxf);
    const next = applyLaserCleanupToDocument(doc, res);
    expect(next.entities.map((e) => e.type)).toEqual(['insert']);
  });

  it('finds duplicates of closed polylines drawn from another start point / direction, and polyline circles', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[0, 0], [10, 0], [10, 10], [0, 10]] },
        { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[10, 10], [10, 0], [0, 0], [0, 10]] },
        { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[25, 5, 1], [35, 5, 1]] },
        { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[35, 5, 1], [25, 5, 1]] },
        { t: 'CIRCLE', layer: '0', c: [30, 5], r: 5 },
      ],
    });
    const { res } = clean(dxf);
    expect(res.counts.duplicates).toBe(3);
    expect(res.kept).toHaveLength(2);
  });

  it('a front plate with a window and joined bottom lines but no title text is not a frame', () => {
    const dxf = buildDxf({
      entities: [
        rect(0, 0, 420, 297),
        rect(20, 10, 410, 287),
        { t: 'LINE', layer: '0', a: [230, 10], b: [230, 50] },
        { t: 'LINE', layer: '0', a: [230, 50], b: [410, 50] },
        { t: 'LINE', layer: '0', a: [320, 10], b: [320, 50] },
      ],
    });
    expect(clean(dxf).res.counts.titleblock).toBe(0);
  });

  it('countersink needs a closed part outline and exactly hole + ring', () => {
    const dxf = buildDxf({
      entities: [
        // open U-shape: no material can be inferred
        { t: 'LWPOLYLINE', layer: '0', closed: false, pts: [[0, 100], [0, 0], [100, 0], [100, 100]] },
        { t: 'CIRCLE', layer: '0', c: [50, 50], r: 10 },
        { t: 'CIRCLE', layer: '0', c: [50, 50], r: 5 },
        // plate with a Ø50 hole and a washer Ø40/Ø20 cut inside it
        rect(200, 0, 400, 100),
        { t: 'CIRCLE', layer: '0', c: [300, 50], r: 25 },
        { t: 'CIRCLE', layer: '0', c: [300, 50], r: 20 },
        { t: 'CIRCLE', layer: '0', c: [300, 50], r: 10 },
      ],
    });
    expect(clean(dxf).res.counts.countersink).toBe(0);
  });

  it('flags countersink rings removed by geometry without a CSK callout (could be washers on a sheet)', () => {
    const dxf = buildDxf({
      entities: [rect(0, 0, 200, 100), { t: 'CIRCLE', layer: '0', c: [50, 50], r: 10 }, { t: 'CIRCLE', layer: '0', c: [50, 50], r: 5.25 }],
    });
    const { res } = clean(dxf);
    expect(res.counts.countersink).toBe(1);
    expect(res.warnings.some((w) => w.includes('washers'))).toBe(true);
    // An unrelated hole elsewhere is no evidence either way: still flagged.
    const withHole = buildDxf({
      entities: [rect(0, 0, 200, 100), { t: 'CIRCLE', layer: '0', c: [50, 50], r: 10 }, { t: 'CIRCLE', layer: '0', c: [50, 50], r: 5 }, { t: 'CIRCLE', layer: '0', c: [150, 50], r: 2 }],
    });
    expect(clean(withHole).res.warnings.some((w) => w.includes('washers'))).toBe(true);
    // A countersink callout next to the hole is the drawing's own evidence: no review flag.
    const withCallout = buildDxf({
      entities: [rect(0, 0, 200, 100), { t: 'CIRCLE', layer: '0', c: [50, 50], r: 10 }, { t: 'CIRCLE', layer: '0', c: [50, 50], r: 5 }, { t: 'TEXT', layer: '0', p: [62, 62], text: '⌵ Ø20 x 90°' }],
    });
    const cal = clean(withCallout).res;
    expect(cal.counts.countersink).toBe(1);
    expect(cal.warnings).toEqual([]);
  });

  it('a large join tolerance never turns small holes or chamfers into debris/duplicates', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LINE', layer: '0', a: [0, 0], b: [50, 0] },
        { t: 'LINE', layer: '0', a: [50, 0], b: [50.5, 0.5] },
        { t: 'LINE', layer: '0', a: [50.5, 0.5], b: [50.5, 30] },
        { t: 'LINE', layer: '0', a: [50.5, 30], b: [0, 30] },
        { t: 'LINE', layer: '0', a: [0, 30], b: [0, 0] },
        { t: 'CIRCLE', layer: '0', c: [10, 10], r: 0.9 },
        { t: 'CIRCLE', layer: '0', c: [10, 10.5], r: 0.9 },
      ],
    });
    const p = getDefaultLaserProfile();
    p.joinToleranceMm = 1;
    const { res } = clean(dxf, p);
    expect(res.counts.tiny + res.counts.duplicates).toBe(0);
    expect(circlesOf(res.kept)).toHaveLength(2);
  });

  it('keep layers still count as reference outlines for the heuristics', () => {
    const dxf = buildDxf({
      layers: [{ name: 'KONTUR', color: 7 }],
      entities: [
        rect(0, 0, 200, 100, 'KONTUR'),
        { t: 'CIRCLE', layer: 'KONTUR', c: [60, 50], r: 30 },
        // washer cut from the scrap of the Ø60 cut-out, on layer 0
        { t: 'CIRCLE', layer: '0', c: [60, 50], r: 20 },
        { t: 'CIRCLE', layer: '0', c: [60, 50], r: 10 },
        // lug: arc on layer 0 joined to KONTUR lines
        { t: 'ARC', layer: '0', c: [300, 0], r: 10, s: 0, e: 270 },
        { t: 'LINE', layer: 'KONTUR', a: [310, 0], b: [330, 0] },
        { t: 'LINE', layer: 'KONTUR', a: [330, 0], b: [330, -10] },
        { t: 'LINE', layer: 'KONTUR', a: [330, -10], b: [300, -10] },
        { t: 'CIRCLE', layer: '0', c: [300, 0], r: 7 },
      ],
    });
    const p = getDefaultLaserProfile();
    p.keepLayers = 'KONTUR';
    const { res } = clean(dxf, p);
    expect(res.counts.countersink + res.counts.thread).toBe(0);
  });

  it('keeps texts in R12 when the text rule is off, and R2000 has no paper space', () => {
    const dxf = buildDxf({ entities: [rect(0, 0, 50, 20), { t: 'TEXT', layer: '0', p: [5, 5], h: 3, text: 'P-001' }] });
    const { res } = clean(dxf, getDefaultLaserProfile(), { text: false });
    expect(res.warnings).toEqual([]);
    const r12 = writeLaserDxf(res, { format: 'R12', layerName: 'CUT', colorAci: 7 }).text;
    expect(parseDxf(r12, 'o.dxf').entities.some((e) => e.type === 'text')).toBe(true);
    const r2000 = writeLaserDxf(res, { format: 'R2000', layerName: 'CUT', colorAci: 7 }).text;
    expect(r2000).not.toMatch(/VIEWPORT|DESK2D_LAYOUTS|FREE2DCAD_LAYOUTS/);
  });

  it('with joining off nothing is closed or moved', () => {
    const dxf = buildDxf({ entities: [{ t: 'LWPOLYLINE', layer: '0', closed: false, pts: [[0, 0], [10, 0], [10, 10], [0.0008, 0]] }] });
    const p = getDefaultLaserProfile();
    p.joinContours = false;
    const { res } = clean(dxf, p);
    expect(res.openContours).toBe(1);
    expect(res.closedContours).toBe(0);
  });

  it('a stub drawn first does not decide how the loop is traversed', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LINE', layer: '0', a: [-5, -5], b: [0, 0] },
        { t: 'LINE', layer: '0', a: [0, 0], b: [10, 0] },
        { t: 'LINE', layer: '0', a: [10, 0], b: [10, 10] },
        { t: 'LINE', layer: '0', a: [10, 10], b: [0, 10] },
        { t: 'LINE', layer: '0', a: [0, 10], b: [0, 0] },
      ],
    });
    const { res } = clean(dxf);
    expect(res.closedContours).toBe(1);
    expect(res.openContours).toBe(1);
  });

  it('a block reference on a switched-off layer hides its children', () => {
    const dxf = buildDxf({
      layers: [{ name: 'OFF', color: -7 }, { name: 'CUT', color: 7 }],
      blocks: [
        { name: 'HOLE', entities: [{ t: 'CIRCLE', layer: 'CUT', c: [0, 0], r: 5 }] },
        { name: 'PART', entities: [rect(0, 0, 50, 50, 'CUT'), { t: 'INSERT', name: 'HOLE', layer: 'OFF', p: [25, 25] }] },
      ],
      entities: [{ t: 'INSERT', name: 'PART', layer: '0', p: [0, 0] }],
    });
    const { res } = clean(dxf);
    expect(circlesOf(res.kept)).toHaveLength(0);
    expect(res.counts.construction).toBe(1);
  });

  it('reports curves in non-uniformly scaled blocks — nested too — only for kept geometry', () => {
    const stretch = (d: string) => d.replace(/ 41\n1\n 42\n1/g, ' 41\n2\n 42\n1').replace(/41\n1\n42\n1/g, '41\n2\n42\n1');
    // A circle becomes an exact ellipse: a note, not a warning.
    const circle = clean(
      stretch(
        buildDxf({
          blocks: [{ name: 'RND', entities: [{ t: 'CIRCLE', layer: '0', c: [0, 0], r: 5 }] }],
          entities: [{ t: 'INSERT', name: 'RND', layer: '0', p: [0, 0], scale: 1 }],
        }),
      ),
    ).res;
    expect(circle.kept.some((e) => e.type === 'ellipse')).toBe(true);
    expect(circle.notes.some((n) => n.includes('exact ellipses'))).toBe(true);
    // A bulged polyline one level down is tessellated: warning.
    const nested = clean(
      stretch(
        buildDxf({
          blocks: [
            { name: 'INNER', entities: [{ t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[-5, 0, 1], [5, 0, 1]] }] },
            { name: 'OUTER', entities: [{ t: 'INSERT', name: 'INNER', layer: '0', p: [0, 0], scale: 1 }] },
          ],
          entities: [{ t: 'INSERT', name: 'OUTER', layer: '0', p: [0, 0], scale: 1 }],
        }),
      ),
    ).res;
    expect(nested.warnings.some((w) => w.includes('non-uniformly scaled'))).toBe(true);
    // A stretched title block that is removed anyway: no warning.
    const tb = clean(
      stretch(
        buildDxf({
          blocks: [{ name: 'TITLEBLOCK', entities: [{ t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[-5, 0, 1], [5, 0, 1]] }] }],
          entities: [{ t: 'INSERT', name: 'TITLEBLOCK', layer: '0', p: [0, 0], scale: 1 }, rect(100, 0, 150, 50)],
        }),
      ),
    ).res;
    expect(tb.counts.titleblock).toBeGreaterThan(0);
    expect(tb.warnings.some((w) => w.includes('non-uniformly scaled'))).toBe(false);
  });

  it('never writes numbers in exponent notation', () => {
    const dxf = buildDxf({ entities: [{ t: 'ARC', layer: '0', c: [0, 0], r: 5, s: 90, e: 270 }, { t: 'LINE', layer: '0', a: [0, 5], b: [0, -5] }] });
    const { res } = clean(dxf);
    const { text } = writeLaserDxf(res, { format: 'R12', layerName: 'CUT', colorAci: 7 });
    expect(text).not.toMatch(/\d[eE][-+]?\d/);
  });

  it('cut words win and block names must match as a whole', () => {
    expect(classifyCadName('CUT_DIMENSIONED_COMPONENT')).toBeNull();
    expect(classifyCadName('KONTUR_TEKST')).toBeNull();
    for (const n of ['BOM_ARM', 'TITLE_PLATE', 'DIM_PLATE', 'ConstructionPlate']) expect(classifyCadName(n, true), n).toBeNull();
    expect(classifyCadName('TITLEBLOCK', true)).toBe('titleblock');
    expect(classifyCadName('A3_RAMME', true)).toBe('titleblock');
  });

  it('a short slit through the centre of a large disc is not a centre mark', () => {
    const dxf = buildDxf({
      entities: [{ t: 'CIRCLE', layer: '0', c: [0, 0], r: 100 }, { t: 'LINE', layer: '0', a: [-10, 0], b: [10, 0] }],
    });
    expect(clean(dxf).res.counts.centerline).toBe(0);
  });
});

describe('council round 3 regressions', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number, layer = '0') => ({
    t: 'LWPOLYLINE', layer, closed: true, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
  });
  const tol1 = () => {
    const p = getDefaultLaserProfile();
    p.joinToleranceMm = 1;
    return p;
  };
  const degenerate = (ents: CadEntity[]) => polysOf(ents).filter((p) => p.closed && (p.vertices.length < 2 || (p.vertices.length === 2 && !p.vertices.some((v) => v.bulge))));

  it('a nearly closed single arc closes with a bridge — exact arc kept, never a 1-vertex polyline', () => {
    const { res } = clean(buildDxf({ entities: [{ t: 'ARC', layer: '0', c: [0, 0], r: 10, s: 0, e: 359.9999 }] }));
    expect(degenerate(res.kept)).toEqual([]);
    expect(res.closedContours).toBe(1);
    expect(res.openContours).toBe(0);
    const poly = polysOf(res.kept)[0];
    expect(poly.closed).toBe(true);
    expect(poly.vertices).toHaveLength(2);
    expect(poly.vertices[0]).toMatchObject({ x: 10, y: 0 });
    // The arc keeps its exact radius (bulge of the original 359.9999° sweep).
    expect(poly.vertices[0].bulge).toBeCloseTo(Math.tan((359.9999 * Math.PI) / 180 / 4), 9);
    // A lone 210° arc whose ends happen to be close (tolerance 1 mm) stays an open arc.
    const p = getDefaultLaserProfile();
    p.joinToleranceMm = 1;
    const lone = clean(buildDxf({ entities: [{ t: 'ARC', layer: '0', c: [0, 0], r: 0.5, s: 0, e: 210 }] }), p).res;
    expect(lone.kept.map((e) => e.type)).toEqual(['arc']);
    expect(lone.openContours).toBe(1);
  });

  it('closing a gap never moves an endpoint or changes an arc radius (bridge segment)', () => {
    const ents = [
      { t: 'LINE', layer: '0', a: [0, 0], b: [20, 0] },
      { t: 'ARC', layer: '0', c: [20, 10], r: 10, s: 270, e: 90 },
      { t: 'LINE', layer: '0', a: [20.0008, 20], b: [0, 20] },
      { t: 'LINE', layer: '0', a: [0, 20], b: [0, 0] },
    ];
    for (const order of [ents, [...ents].reverse()]) {
      const { res } = clean(buildDxf({ entities: order }));
      const poly = polysOf(res.kept).find((q) => q.closed)!;
      expect(poly).toBeDefined();
      const keys = poly.vertices.map((v) => `${Math.round(v.x * 1e6) / 1e6},${Math.round(v.y * 1e6) / 1e6}`);
      // Both the arc end (20,20) and the line start (20.0008,20) are still there.
      expect(keys).toContain('20,20');
      expect(keys).toContain('20.0008,20');
      const arcV = poly.vertices.find((v) => Math.abs(Math.abs(v.bulge ?? 0) - 1) < 1e-9);
      expect(arcV).toBeDefined();
      for (const format of ['R12', 'R2000'] as const) {
        const back = parseDxf(writeLaserDxf(res, { format, layerName: 'CUT', colorAci: 7 }).text, 'o.dxf');
        const bp = back.entities.find((e) => e.type === 'polyline') as PolylineEntity;
        expect(bp.vertices.some((v) => Math.abs(Math.abs(v.bulge ?? 0) - 1) < 1e-9), format).toBe(true);
      }
    }
  });

  it('a short chamfer inside the join tolerance stays exact (no vertex dropped, no edge tilted)', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LINE', layer: '0', a: [0, 0], b: [50, 0] },
        { t: 'LINE', layer: '0', a: [50, 0], b: [50.5, 0.5] },
        { t: 'LINE', layer: '0', a: [50.5, 0.5], b: [50.5, 30] },
        { t: 'LINE', layer: '0', a: [50.5, 30], b: [0, 30] },
        { t: 'LINE', layer: '0', a: [0, 30], b: [0, 0] },
        { t: 'LINE', layer: '0', a: [100, 0], b: [100.7, 0] },
      ],
    });
    const { res } = clean(dxf, tol1());
    const outline = polysOf(res.kept).find((p) => p.closed)!;
    expect(outline.vertices.map((v) => `${v.x},${v.y}`).sort()).toEqual(['0,0', '0,30', '50,0', '50.5,0.5', '50.5,30'].sort());
    // A lone 0.7 mm stroke inside the 1 mm tolerance is a loose stub: removed as debris, never a closed blob.
    expect(res.counts.tiny).toBe(1);
    expect(degenerate(res.kept)).toEqual([]);
    expect(res.closedContours).toBe(1);
    expect(res.openContours).toBe(0);
    // With the debris rule off it stays a line (reported open).
    const kept = clean(dxf, tol1(), { tiny: false }).res;
    expect(kept.kept.some((e) => e.type === 'line')).toBe(true);
    expect(kept.openContours).toBe(1);
  });

  it('ambiguous gaps are left open — the result does not depend on entity order', () => {
    const ents = [
      { t: 'LINE', layer: '0', a: [-10, 0], b: [0, 0] },
      { t: 'LINE', layer: '0', a: [0.75, 0], b: [0.75, 10] },
      { t: 'LINE', layer: '0', a: [1.5, 0], b: [11.5, 0] },
    ];
    const a = clean(buildDxf({ entities: ents }), tol1()).res;
    const b = clean(buildDxf({ entities: [...ents].reverse() }), tol1()).res;
    expect([a.openContours, a.kept.length, a.joinedSegments]).toEqual([b.openContours, b.kept.length, b.joinedSegments]);
    expect(a.joinedSegments).toBe(0);
  });

  it('with Join off nothing is rewritten, but exact loops still count as closed', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LWPOLYLINE', layer: '0', closed: false, pts: [[0, 0], [10, 0], [10, 10], [0, 0]] },
        { t: 'LINE', layer: '0', a: [20, 0], b: [30, 0] },
        { t: 'LINE', layer: '0', a: [30, 0], b: [30, 10] },
        { t: 'LINE', layer: '0', a: [30, 10], b: [20, 10] },
        { t: 'LINE', layer: '0', a: [20, 10], b: [20, 0] },
      ],
    });
    const p = getDefaultLaserProfile();
    p.joinContours = false;
    const { doc, res } = clean(dxf, p);
    expect(res.closedContours).toBe(2);
    expect(res.openContours).toBe(0);
    expect(res.joinedCreated).toEqual([]);
    expect(res.kept.map((e) => e.id).sort()).toEqual(doc.entities.map((e) => e.id).sort());
  });

  it('writes tiny coordinates without losing digits', () => {
    const res = clean(buildDxf({ entities: [{ t: 'LINE', layer: '0', a: [0.0000001, 0], b: [10, 0.00000015] }] })).res;
    const { text } = writeLaserDxf(res, { format: 'R12', layerName: 'CUT', colorAci: 7 });
    expect(text).toContain('\n0.0000001\r');
    expect(text).toContain('\n0.00000015\r');
  });

  it('single-letter part prefixes are not frames / folds / stamps; Inventor tangent lines are bends', () => {
    for (const n of ['H_FRAME', 'C_FRAME', 'U_FOLD', 'T_STAMP']) {
      expect(classifyCadName(n), n).toBeNull();
      expect(classifyCadName(n, true), n).toBeNull();
    }
    expect(classifyCadName('A3_RAMME', true)).toBe('titleblock');
    expect(classifyCadName('IV_TANGENT')).toBe('bend');
  });

  it('a duplicate keeps the solid (or keep-layer) copy, never the dashed one', () => {
    const dxf = buildDxf({
      layers: [{ name: 'KONTUR', color: 7 }],
      entities: [
        { t: 'LINE', layer: '0', ltype: 'HIDDEN', a: [0, 0], b: [50, 0] },
        { t: 'LINE', layer: '0', a: [0, 0], b: [50, 0] },
        { t: 'LINE', layer: '0', a: [50, 0], b: [50, 30] },
        { t: 'LINE', layer: '0', a: [50, 30], b: [0, 30] },
        { t: 'LINE', layer: '0', a: [0, 30], b: [0, 0] },
        { t: 'CIRCLE', layer: '0', ltype: 'HIDDEN', c: [20, 15], r: 3 },
        { t: 'CIRCLE', layer: '0', c: [20, 15], r: 3 },
        { t: 'CIRCLE', layer: '0', c: [100, 15], r: 10 },
        { t: 'CIRCLE', layer: 'KONTUR', c: [100, 15], r: 10 },
      ],
    });
    const p = getDefaultLaserProfile();
    p.keepLayers = 'KONTUR';
    const { res } = clean(dxf, p);
    expect(res.closedContours).toBe(3);
    expect(res.openContours).toBe(0);
    expect(circlesOf(res.kept)).toHaveLength(2);
    expect(res.counts.duplicates).toBe(3);
  });

  it('flags a part perimeter drawn as separate dashed lines', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LINE', layer: '0', ltype: 'DASHED', a: [0, 0], b: [50, 0] },
        { t: 'LINE', layer: '0', ltype: 'DASHED', a: [50, 0], b: [50, 30] },
        { t: 'LINE', layer: '0', ltype: 'DASHED', a: [50, 30], b: [0, 30] },
        { t: 'LINE', layer: '0', ltype: 'DASHED', a: [0, 30], b: [0, 0] },
        { t: 'CIRCLE', layer: '0', c: [25, 15], r: 5 },
      ],
    });
    expect(clean(dxf).res.warnings.some((w) => w.includes('dashed/centre linetype'))).toBe(true);
  });

  it('a concentric slit well outside a hole is not a thread mark', () => {
    const dxf = buildDxf({ entities: [rect(-50, -50, 50, 50), { t: 'CIRCLE', layer: '0', c: [0, 0], r: 5 }, { t: 'ARC', layer: '0', c: [0, 0], r: 8, s: 0, e: 270 }] });
    expect(clean(dxf).res.counts.thread).toBe(0);
  });

  it('a circle and the same circle drawn as four arcs are one cut (duplicate) or reported (overlap)', () => {
    const quarters = { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[10, 0, Math.tan(Math.PI / 8)], [0, 10, Math.tan(Math.PI / 8)], [-10, 0, Math.tan(Math.PI / 8)], [0, -10, Math.tan(Math.PI / 8)]] };
    const dxf = buildDxf({ entities: [{ t: 'CIRCLE', layer: '0', c: [0, 0], r: 10 }, quarters] });
    expect(clean(dxf).res.counts.duplicates).toBe(1);
    const noDup = clean(dxf, getDefaultLaserProfile(), { duplicates: false }).res;
    expect(noDup.overlaps).toBeGreaterThan(0);
    expect(noDup.warnings.some((w) => w.includes('cut twice'))).toBe(true);
  });

  it('the part bounds include bulge arcs (Fit part / thumbnails never crop a joined circle)', () => {
    const dxf = buildDxf({ entities: [{ t: 'ARC', layer: '0', c: [0, 50], r: 10, s: 0, e: 180 }, { t: 'ARC', layer: '0', c: [0, 50], r: 10, s: 180, e: 360 }] });
    const bb = clean(dxf).res.preview.cutBBox!;
    expect(bb.minY).toBeLessThan(40.5);
    expect(bb.maxY).toBeGreaterThan(59.5);
  });

  it('a slit through a hole centre is not a centre mark because a long rib crosses it', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'CIRCLE', layer: '0', c: [0, 0], r: 100 },
        { t: 'LINE', layer: '0', a: [-10, 0], b: [10, 0] },
        { t: 'LINE', layer: '0', a: [0, -100], b: [0, 100] },
      ],
    });
    expect(clean(dxf).res.counts.centerline).toBe(0);
  });

  it('Conservative profile keeps dashed bend lines when the bend rule is off', () => {
    const p = cloneConservative();
    const dxf = buildDxf({ entities: [rect(0, 0, 100, 50), { t: 'LINE', layer: '0', ltype: 'PHANTOM', a: [50, 0], b: [50, 50] }] });
    const { res } = clean(dxf, p, { bend: false });
    expect(res.counts.bend + res.counts.construction).toBe(0);
    expect(res.kept.some((e) => e.type === 'line')).toBe(false);
    expect(res.bendLines.map((b) => b.entity.type)).toEqual(['line']);
  });

  it('a dashed circle on a countersink layer is never rescued as the hole', () => {
    const dxf = buildDxf({
      layers: [{ name: 'CSK', color: 7 }],
      entities: [rect(0, 0, 100, 50), { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[45, 25, 1], [55, 25, 1]] }, { t: 'CIRCLE', layer: 'CSK', ltype: 'DASHED', c: [50, 25], r: 9 }],
    });
    const { res } = clean(dxf);
    expect(res.counts.countersink).toBe(1);
    expect(circlesOf(res.kept)).toHaveLength(0);
  });

  it('a labelled front panel (START / STOP) is not a drawing frame', () => {
    const dxf = buildDxf({
      entities: [
        rect(0, 0, 420, 297),
        rect(20, 10, 410, 287),
        { t: 'LINE', layer: '0', a: [230, 10], b: [230, 50] },
        { t: 'LINE', layer: '0', a: [230, 50], b: [410, 50] },
        { t: 'LINE', layer: '0', a: [320, 10], b: [320, 50] },
        { t: 'TEXT', layer: '0', p: [240, 30], text: 'START' },
        { t: 'TEXT', layer: '0', p: [330, 30], text: 'STOP' },
        { t: 'CIRCLE', layer: '0', c: [100, 150], r: 5 },
      ],
    });
    const { res } = clean(dxf);
    expect(res.counts.titleblock).toBe(0);
    expect(polysOf(res.kept).filter((p) => p.closed)).toHaveLength(2);
  });

  it('R12 keeps text alignment and width factor', () => {
    const base = clean(buildDxf({ entities: [rect(0, 0, 50, 20)] })).res;
    const text = { id: 't1', type: 'text', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, position: { x: 40, y: 5 }, text: 'P-1', height: 3, rotation: 0, align: 'right', widthFactor: 2 } as unknown as CadEntity;
    const r12 = writeLaserDxf({ ...base, kept: [...base.kept, text] }, { format: 'R12', layerName: 'CUT', colorAci: 7 }).text;
    const back = parseDxf(r12, 'o.dxf').entities.find((e) => e.type === 'text') as unknown as { align: string; widthFactor?: number; position: { x: number } };
    expect(back.align).toBe('right');
    expect(back.widthFactor).toBe(2);
    expect(back.position.x).toBeCloseTo(40, 9);
  });
});

function cloneConservative(): LaserCleanupProfile {
  const p = sanitizeLaserProfile({ ...getDefaultLaserProfile(), id: 'c', name: 'c' })!;
  p.useGeometry = false;
  return p;
}

describe('council round 4 regressions', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number, layer = '0') => ({
    t: 'LWPOLYLINE', layer, closed: true, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
  });
  const tol = (mm: number) => {
    const p = getDefaultLaserProfile();
    p.joinToleranceMm = mm;
    return p;
  };

  it('a narrow slot drawn as an open polyline + closing line is never collapsed by the tolerance', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LWPOLYLINE', layer: '0', closed: false, pts: [[0, 0], [10, 0], [10, 0.8], [0, 0.8]] },
        { t: 'LINE', layer: '0', a: [0, 0.8], b: [0, 0] },
      ],
    });
    const { res } = clean(dxf, tol(1));
    expect(res.closedContours).toBe(1);
    expect(res.openContours).toBe(0);
    const poly = polysOf(res.kept).find((p) => p.closed)!;
    expect(poly.vertices.map((v) => `${v.x},${v.y}`).sort()).toEqual(['0,0', '0,0.8', '10,0', '10,0.8'].sort());
  });

  it('a nearly closed polyline does not close onto itself when another end competes', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LWPOLYLINE', layer: '0', closed: false, pts: [[0, 0], [10, 0], [10, 10], [0.0007, 0]] },
        { t: 'LINE', layer: '0', a: [0.0008, 0], b: [0.0008, -5] },
      ],
    });
    const { res } = clean(dxf);
    expect(res.joinedSegments).toBe(0);
    expect(res.closedContours).toBe(0);
  });

  it('a CSK callout only vouches for its own hole, not for a washer next door', () => {
    const dxf = buildDxf({
      entities: [
        rect(0, 0, 200, 100),
        { t: 'CIRCLE', layer: '0', c: [50, 50], r: 10 },
        { t: 'CIRCLE', layer: '0', c: [50, 50], r: 5 },
        { t: 'CIRCLE', layer: '0', c: [80, 50], r: 10 },
        { t: 'CIRCLE', layer: '0', c: [80, 50], r: 5 },
        { t: 'TEXT', layer: '0', p: [58, 60], text: 'CSK 90°' },
      ],
    });
    const { res } = clean(dxf);
    expect(res.counts.countersink).toBe(2);
    expect(res.warnings.some((w) => w.startsWith('1 countersink ring(s)'))).toBe(true);
  });

  it('a free ¾ arc without a thread callout is flagged; with "M20" at that hole it is not', () => {
    const base = [rect(-50, -50, 50, 50), { t: 'CIRCLE', layer: '0', c: [0, 0], r: 9 }, { t: 'ARC', layer: '0', c: [0, 0], r: 10.5, s: 0, e: 270 }];
    const bare = clean(buildDxf({ entities: base })).res;
    expect(bare.counts.thread).toBe(1);
    expect(bare.warnings.some((w) => w.includes('thread callout'))).toBe(true);
    const named = clean(buildDxf({ entities: [...base, { t: 'TEXT', layer: '0', p: [12, 12], text: 'M20' }] })).res;
    expect(named.warnings.some((w) => w.includes('thread callout'))).toBe(false);
  });

  it('a single line across a hole is removed but flagged; a "+" is confident', () => {
    const single = clean(buildDxf({ entities: [rect(-50, -50, 50, 50), { t: 'CIRCLE', layer: '0', c: [0, 0], r: 5 }, { t: 'LINE', layer: '0', a: [-7, 0], b: [7, 0] }] })).res;
    expect(single.counts.centerline).toBe(1);
    expect(single.warnings.some((w) => w.includes('single line'))).toBe(true);
    const plus = clean(
      buildDxf({
        entities: [rect(-50, -50, 50, 50), { t: 'CIRCLE', layer: '0', c: [0, 0], r: 5 }, { t: 'LINE', layer: '0', a: [-7, 0], b: [7, 0] }, { t: 'LINE', layer: '0', a: [0, -7], b: [0, 7] }],
      }),
    ).res;
    expect(plus.counts.centerline).toBe(2);
    expect(plus.warnings).toEqual([]);
  });

  it('a lone circle on a CENTER linetype is flagged; a pitch circle through hole centres is not', () => {
    const lone = clean(buildDxf({ entities: [rect(0, 0, 100, 100), { t: 'CIRCLE', layer: '0', ltype: 'CENTER', c: [50, 50], r: 20 }] })).res;
    expect(lone.warnings.some((w) => w.includes('dashed/centre linetype'))).toBe(true);
    const pcd = clean(
      buildDxf({
        entities: [
          rect(0, 0, 100, 100),
          { t: 'CIRCLE', layer: '0', ltype: 'CENTER', c: [50, 50], r: 20 },
          { t: 'CIRCLE', layer: '0', c: [70, 50], r: 3 },
          { t: 'CIRCLE', layer: '0', c: [30, 50], r: 3 },
        ],
      }),
    ).res;
    expect(pcd.warnings).toEqual([]);
  });

  it('four panel labels are still not a title block', () => {
    const dxf = buildDxf({
      entities: [
        rect(0, 0, 420, 297),
        rect(20, 10, 410, 287),
        { t: 'LINE', layer: '0', a: [230, 10], b: [230, 50] },
        { t: 'LINE', layer: '0', a: [230, 50], b: [410, 50] },
        { t: 'LINE', layer: '0', a: [320, 10], b: [320, 50] },
        { t: 'TEXT', layer: '0', p: [240, 30], text: 'START' },
        { t: 'TEXT', layer: '0', p: [330, 30], text: 'STOP' },
        { t: 'TEXT', layer: '0', p: [240, 15], text: 'RESET' },
        { t: 'TEXT', layer: '0', p: [330, 15], text: 'STATUS' },
      ],
    });
    expect(clean(dxf).res.counts.titleblock).toBe(0);
  });

  it('hole protection on thread/CSK layers is exact and knows polyline holes', () => {
    const m6 = clean(
      buildDxf({
        layers: [{ name: 'GEVIND', color: 7 }],
        entities: [rect(0, 0, 50, 50), { t: 'CIRCLE', layer: 'GEVIND', c: [25, 25], r: 2.5 }, { t: 'CIRCLE', layer: 'GEVIND', c: [25, 25], r: 3 }],
      }),
      tol(0.5),
    ).res;
    expect(circlesOf(m6.kept).map((c) => c.radius)).toEqual([2.5]);
    const polyHole = clean(
      buildDxf({
        layers: [{ name: 'CSK', color: 7 }],
        entities: [rect(0, 0, 50, 50), { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[20, 25, 1], [30, 25, 1]] }, { t: 'CIRCLE', layer: 'CSK', c: [25, 25], r: 9 }],
      }),
    ).res;
    expect(circlesOf(polyHole.kept)).toHaveLength(0);
  });

  it('closed shapes on a frozen layer are removed with a warning', () => {
    const dxf = buildDxf({
      layers: [{ name: 'HOLES', color: -7 }],
      entities: [rect(0, 0, 50, 50), { t: 'CIRCLE', layer: 'HOLES', c: [25, 25], r: 5 }],
    });
    const { res } = clean(dxf);
    expect(res.counts.construction).toBe(1);
    expect(res.warnings.some((w) => w.includes('switched-off/frozen'))).toBe(true);
  });

  it('an open ellipse closing a contour counts as closed (no false open ends)', () => {
    const { doc } = parseDxfForLaser(buildDxf({ entities: [{ t: 'LINE', layer: '0', a: [-10, 0], b: [10, 0] }] }), 't.dxf');
    doc.entities.push({ ...doc.entities[0], id: 'ell', type: 'ellipse', center: { x: 0, y: 0 }, rx: 10, ry: 5, rotation: 0, startAngle: 0, endAngle: Math.PI } as unknown as CadEntity);
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.openContours).toBe(0);
    expect(res.closedContours).toBe(1);
    expect(res.kept.some((e) => e.type === 'ellipse')).toBe(true);
  });

  it('parallel cuts closer than the join tolerance are not "cut twice"', () => {
    const dxf = buildDxf({ entities: [{ t: 'LINE', layer: '0', a: [0, 0], b: [50, 0] }, { t: 'LINE', layer: '0', a: [0, 0.2], b: [50, 0.2] }] });
    expect(clean(dxf, tol(0.5)).res.overlaps).toBe(0);
  });

  it('applying the same result twice adds nothing the second time', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LINE', layer: '0', a: [0, 0], b: [50, 0] },
        { t: 'LINE', layer: '0', a: [50, 0], b: [50, 30] },
        { t: 'LINE', layer: '0', a: [50, 30], b: [0, 30] },
        { t: 'LINE', layer: '0', a: [0, 30], b: [0, 0] },
        { t: 'TEXT', layer: '0', p: [5, 5], text: 'X' },
      ],
    });
    const { doc, res } = clean(dxf);
    const once = applyLaserCleanupToDocument(doc, res);
    const twice = applyLaserCleanupToDocument(once, res);
    expect(once.entities.map((e) => e.type)).toEqual(['polyline']);
    expect(twice.entities.map((e) => e.type)).toEqual(['polyline']);
  });

  it('writers: polyline width is reported, ACI 255 survives R2000', () => {
    const { doc } = parseDxfForLaser(buildDxf({ entities: [rect(0, 0, 50, 20)] }), 't.dxf');
    (doc.entities[0] as PolylineEntity).width = 2;
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.warnings.some((w) => w.includes('line width'))).toBe(true);
    const r2000 = writeLaserDxf(res, { format: 'R2000', layerName: 'CUT', colorAci: 255 }).text;
    const back = parseDxf(r2000, 'o.dxf');
    const poly = back.entities.find((e) => e.type === 'polyline') as PolylineEntity & { colorAci?: number };
    expect(poly.width ?? 0).toBe(0);
    expect(/\n\s*62\r?\n\s*255\r?\n/.test(r2000)).toBe(true);
  });
});

describe('council round 5 regressions', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number, layer = '0') => ({
    t: 'LWPOLYLINE', layer, closed: true, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
  });
  const tol = (mm: number) => {
    const p = getDefaultLaserProfile();
    p.joinToleranceMm = mm;
    return p;
  };
  const ellipse = (id: string, extra: Record<string, unknown>) =>
    ({ id, type: 'ellipse', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: { x: 0, y: 0 }, rx: 20, ry: 10, rotation: 0, ...extra }) as unknown as CadEntity;

  it('ISO linetypes from metric templates are not read as solid lines', () => {
    const dxf = buildDxf({
      ltypes: ['ACAD_ISO04W100', 'ACAD_ISO02W100', 'DASHDOT2'],
      entities: [rect(0, 0, 100, 50), { t: 'LINE', layer: '0', ltype: 'ACAD_ISO04W100', a: [50, 0], b: [50, 50] }],
    });
    const { doc, res } = clean(dxf);
    expect(res.counts.centerline).toBe(1);
    expect(res.kept).toHaveLength(1);
    const types = parseDxf(buildDxf({ ltypes: ['ACAD_ISO02W100', 'DASHDOT2'], entities: [
      { t: 'LINE', layer: '0', ltype: 'ACAD_ISO02W100', a: [0, 0], b: [1, 0] },
      { t: 'LINE', layer: '0', ltype: 'DASHDOT2', a: [0, 1], b: [1, 1] },
    ] }), 't.dxf').entities.map((e) => e.linetype);
    expect(types).toEqual(['DASHED', 'DASHDOT']);
    expect(doc.entities.length).toBeGreaterThan(0);
  });

  const titleFrame = (grid: Array<Record<string, unknown>>, extra: Array<Record<string, unknown>> = []) =>
    buildDxf({
      entities: [
        rect(0, 0, 420, 297),
        rect(20, 10, 410, 287),
        ...grid,
        { t: 'TEXT', layer: '0', p: [240, 30], text: 'SCALE 1:1' },
        { t: 'TEXT', layer: '0', p: [330, 30], text: 'MATERIAL S235' },
        rect(100, 100, 200, 200),
        ...extra,
      ],
    });
  const lineGrid = [
    { t: 'LINE', layer: '0', a: [230, 10], b: [230, 50] },
    { t: 'LINE', layer: '0', a: [230, 50], b: [410, 50] },
    { t: 'LINE', layer: '0', a: [320, 10], b: [320, 50] },
  ];

  it('a plot stamp outside the border does not hide the title block', () => {
    const { res } = clean(titleFrame(lineGrid, [{ t: 'TEXT', layer: '0', p: [200, 300], text: 'Rev A plotted' }]));
    expect(res.counts.titleblock).toBeGreaterThan(0);
    expect(res.kept).toHaveLength(1);
  });

  it('a title grid drawn as rectangle cells is recognised', () => {
    const { res } = clean(titleFrame([rect(230, 10, 320, 50), rect(320, 10, 410, 50)]));
    expect(res.counts.titleblock).toBeGreaterThan(0);
    expect(res.kept).toHaveLength(1);
  });

  it('a drill hole drawn as a bulged polyline on a CSK layer is kept', () => {
    const dxf = buildDxf({
      layers: [{ name: 'CSK', color: 7 }],
      entities: [
        rect(0, 0, 50, 50),
        { t: 'LWPOLYLINE', layer: 'CSK', closed: true, pts: [[20, 25, 1], [30, 25, 1]] },
        { t: 'LWPOLYLINE', layer: 'CSK', closed: true, pts: [[15, 25, 1], [35, 25, 1]] },
      ],
    });
    const { res } = clean(dxf);
    const holes = polysOf(res.kept).filter((p) => p.vertices.length === 2);
    expect(holes).toHaveLength(1);
    expect(holes[0].vertices.map((v) => v.x).sort((a, b) => a - b)).toEqual([20, 30]);
  });

  it('a leader moves its CSK text to the hole it points at', () => {
    const dxf = buildDxf({
      entities: [
        rect(0, 0, 200, 100),
        { t: 'CIRCLE', layer: '0', c: [50, 50], r: 10 },
        { t: 'CIRCLE', layer: '0', c: [50, 50], r: 5 },
        { t: 'CIRCLE', layer: '0', c: [120, 50], r: 10 },
        { t: 'CIRCLE', layer: '0', c: [120, 50], r: 5 },
        { t: 'TEXT', layer: '0', p: [60, 62], text: 'CSK 90°' },
        { t: 'LEADER', layer: '0', pts: [[127, 57], [62, 62]] },
      ],
    });
    const { res } = clean(dxf);
    expect(res.counts.countersink).toBe(2);
    expect(res.warnings.some((w) => w.startsWith('1 countersink ring(s)'))).toBe(true);
  });

  it('a block reference on a frozen layer warns and can be kept with Construction off', () => {
    const dxf = buildDxf({
      layers: [{ name: 'OFF', color: -7 }],
      blocks: [{ name: 'HOLE', entities: [{ t: 'CIRCLE', layer: '0', c: [0, 0], r: 3 }] }],
      entities: [rect(0, 0, 50, 50), { t: 'INSERT', name: 'HOLE', layer: 'OFF', p: [25, 25] }],
    });
    const off = clean(dxf).res;
    expect(circlesOf(off.kept)).toHaveLength(0);
    expect(off.warnings.some((w) => w.includes('switched-off/frozen'))).toBe(true);
    const keep = clean(dxf, getDefaultLaserProfile(), { construction: false }).res;
    expect(circlesOf(keep.kept)).toHaveLength(1);
  });

  it('a frozen part outline drawn as loose lines is warned about', () => {
    const dxf = buildDxf({
      layers: [{ name: 'OFF', color: -7 }],
      entities: [
        rect(100, 0, 150, 50),
        { t: 'LINE', layer: 'OFF', a: [0, 0], b: [50, 0] },
        { t: 'LINE', layer: 'OFF', a: [50, 0], b: [50, 50] },
        { t: 'LINE', layer: 'OFF', a: [50, 50], b: [0, 50] },
        { t: 'LINE', layer: 'OFF', a: [0, 50], b: [0, 0] },
      ],
    });
    expect(clean(dxf).res.warnings.some((w) => w.startsWith('1 closed shape(s) on switched-off/frozen'))).toBe(true);
  });

  it('identical ellipses are duplicates', () => {
    const { doc } = parseDxfForLaser(buildDxf({ entities: [rect(-50, -50, 50, 50)] }), 't.dxf');
    doc.entities.push(ellipse('e1', {}), ellipse('e2', {}), ellipse('e3', { rotation: Math.PI }));
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.counts.duplicates).toBe(2);
    expect(res.kept.filter((e) => e.type === 'ellipse')).toHaveLength(1);
  });

  it('a near-full ellipse with a visible gap stays open (not silently closed by the writer)', () => {
    const { doc } = parseDxfForLaser(buildDxf({ entities: [] }), 't.dxf');
    doc.entities.push(ellipse('e1', { startAngle: 0, endAngle: 2 * Math.PI - 0.025 }));
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.openContours).toBe(1);
    const out = writeLaserDxf(res, { format: 'R2000', layerName: 'CUT', colorAci: 7 }).text;
    const back = parseDxf(out, 'o.dxf').entities.find((e) => e.type === 'ellipse') as unknown as { startAngle?: number; endAngle?: number };
    expect(back.endAngle! - back.startAngle!).toBeLessThan(2 * Math.PI - 0.02);
    // With a join tolerance that covers the 0.5 mm gap, a real bridge line closes it.
    const { doc: d2 } = parseDxfForLaser(buildDxf({ entities: [] }), 't.dxf');
    d2.entities.push(ellipse('e1', { startAngle: 0, endAngle: 2 * Math.PI - 0.025 }));
    const joined = cleanDocumentForLaser(d2, tol(1));
    expect(joined.closedContours).toBe(1);
    expect(joined.kept.filter((e) => e.type === 'line')).toHaveLength(1);
  });

  it('gaps around an open ellipse are bridged in the output, not only in the report', () => {
    const { doc } = parseDxfForLaser(buildDxf({ entities: [{ t: 'LINE', layer: '0', a: [-10.05, 0], b: [10.05, 0] }] }), 't.dxf');
    doc.entities.push(ellipse('half', { rx: 10, ry: 5, startAngle: 0, endAngle: Math.PI }));
    const res = cleanDocumentForLaser(doc, tol(0.1));
    expect(res.closedContours).toBe(1);
    expect(res.openContours).toBe(0);
    const bridges = res.kept.filter((e) => e.type === 'line' && Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y) < 0.1);
    expect(bridges).toHaveLength(2);
    const once = applyLaserCleanupToDocument(doc, res);
    expect(applyLaserCleanupToDocument(once, res).entities).toHaveLength(once.entities.length);
  });

  it('sub-micron mismatches join without nano bridge segments', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LINE', layer: '0', a: [0, 0], b: [10.000002, 0] },
        { t: 'ARC', layer: '0', c: [10, 5], r: 5, s: -90, e: 90 },
        { t: 'LINE', layer: '0', a: [10, 10], b: [0, 10] },
        { t: 'LINE', layer: '0', a: [0, 10], b: [0, 0] },
      ],
    });
    const { res } = clean(dxf, tol(0.1));
    expect(res.closedContours).toBe(1);
    expect(polysOf(res.kept)[0].vertices).toHaveLength(4);
    expect(res.notes.some((n) => n.startsWith('Closed gap'))).toBe(false);
  });

  it('a wide polyline merged into a joined contour still reports its width', () => {
    const { doc } = parseDxfForLaser(
      buildDxf({ entities: [{ t: 'LWPOLYLINE', layer: '0', closed: false, pts: [[0, 0], [50, 0], [50, 20], [0, 20]] }, { t: 'LINE', layer: '0', a: [0, 20], b: [0, 0] }] }),
      't.dxf',
    );
    (doc.entities[0] as PolylineEntity).width = 1;
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.closedContours).toBe(1);
    expect(res.warnings.some((w) => w.includes('line width'))).toBe(true);
  });

  it('R12 text keeps æ/ø/Ø readable via \\U+ escapes', () => {
    const { res } = clean(buildDxf({ entities: [rect(0, 0, 50, 20), { t: 'TEXT', layer: '0', p: [5, 5], text: 'Ø10 bøjle' }] }), getDefaultLaserProfile(), { text: false });
    const out = writeLaserDxf(res, { format: 'R12', layerName: 'CUT', colorAci: 7 }).text;
    expect(out).toContain('\\U+00D810 b\\U+00F8jle');
    expect(/[^\x00-\x7f]/.test(out)).toBe(false);
    const back = parseDxf(out, 'o.dxf').entities.find((e) => e.type === 'text') as unknown as { text: string };
    expect(back.text).toBe('Ø10 bøjle');
  });

  it('a centre circle through one countersunk hole is not a pitch circle', () => {
    const dxf = buildDxf({
      ltypes: ['CENTER'],
      entities: [
        rect(0, 0, 100, 100),
        { t: 'CIRCLE', layer: '0', ltype: 'CENTER', c: [50, 50], r: 20 },
        { t: 'CIRCLE', layer: '0', c: [70, 50], r: 3 },
        { t: 'CIRCLE', layer: '0', c: [70, 50], r: 6 },
      ],
    });
    expect(clean(dxf).res.warnings.some((w) => w.includes('dashed/centre linetype'))).toBe(true);
  });
});

describe('council round 6 regressions', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number, layer = '0') => ({
    t: 'LWPOLYLINE', layer, closed: true, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
  });
  const tol = (mm: number) => {
    const p = getDefaultLaserProfile();
    p.joinToleranceMm = mm;
    return p;
  };
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
  const ellipse = (id: string, extra: Record<string, unknown>) =>
    ({ id, type: 'ellipse', ...base, center: { x: 0, y: 0 }, rx: 20, ry: 10, rotation: 0, ...extra }) as unknown as CadEntity;
  const spline = (id: string) =>
    ({ id, type: 'spline', ...base, mode: 'cv', degree: 3, closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 50, y: 10 }, { x: 60, y: 0 }], knots: [0, 1, 2, 3, 4, 5, 6, 7] }) as unknown as CadEntity;
  const emptyDoc = () => parseDxfForLaser(buildDxf({ entities: [] }), 't.dxf').doc;
  const ellipseDxf = (start: number, end: number) =>
    ['0', 'SECTION', '2', 'ENTITIES', '0', 'ELLIPSE', '8', '0', '10', '0', '20', '0', '30', '0', '11', '1000', '21', '0', '31', '0', '40', '0.5', '41', String(start), '42', String(end), '0', 'ENDSEC', '0', 'EOF', ''].join('\n');

  it('DXF import keeps a near-full ellipse open (0.05 mm gap on a 1000 mm ellipse)', () => {
    const gap = 0.05 / 1000;
    const { doc } = parseDxfForLaser(ellipseDxf(0, 2 * Math.PI - gap), 't.dxf');
    const e = doc.entities[0] as unknown as { startAngle?: number; endAngle?: number };
    expect(e.endAngle).toBeDefined();
    const p = getDefaultLaserProfile();
    p.joinContours = false;
    expect(cleanDocumentForLaser(doc, p).openContours).toBe(1);
  });

  it('a wrapped 359.4° elliptical arc (start 3.0, end 2.99 rad) closes with one bridge', () => {
    const doc = emptyDoc();
    doc.entities.push(ellipse('w', { startAngle: 3.0, endAngle: 2.99 }));
    const res = cleanDocumentForLaser(doc, tol(1));
    expect(res.closedContours).toBe(1);
    expect(res.kept.filter((e) => e.type === 'line')).toHaveLength(1);
  });

  it('spline ends are the evaluated curve ends, not the control vertices', () => {
    const doc = emptyDoc();
    doc.entities.push(spline('s'));
    doc.entities.push({ id: 'l', type: 'line', ...base, p1: { x: 0, y: 0 }, p2: { x: 60, y: 0 } } as unknown as CadEntity);
    const res = cleanDocumentForLaser(doc, tol(1));
    expect(res.closedContours).toBe(0);
    expect(res.openContours).toBe(2);
  });

  it('identical splines with knot vectors are duplicates', () => {
    const doc = emptyDoc();
    doc.entities.push(spline('a'), spline('b'));
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.counts.duplicates).toBe(1);
  });

  const titleFrame = (grid: Array<Record<string, unknown>>, extra: Array<Record<string, unknown>> = [], layers: Array<{ name: string; color: number }> = []) =>
    buildDxf({
      layers,
      entities: [
        rect(0, 0, 420, 297),
        rect(20, 10, 410, 287),
        ...grid,
        { t: 'TEXT', layer: '0', p: [240, 30], text: 'SCALE 1:1' },
        { t: 'TEXT', layer: '0', p: [330, 30], text: 'MATERIAL S235' },
        rect(100, 100, 200, 200),
        ...extra,
      ],
    });
  const lineGrid = [
    { t: 'LINE', layer: '0', a: [230, 10], b: [230, 50] },
    { t: 'LINE', layer: '0', a: [230, 50], b: [410, 50] },
    { t: 'LINE', layer: '0', a: [320, 10], b: [320, 50] },
  ];

  it('removed construction lines / frozen geometry outside the border do not hide the title block', () => {
    const constr = clean(titleFrame(lineGrid, [{ t: 'LINE', layer: 'CONSTRUCTION', a: [-30, 150], b: [450, 150] }])).res;
    expect(constr.counts.titleblock).toBeGreaterThan(0);
    expect(constr.kept).toHaveLength(1);
    const frozen = clean(titleFrame(lineGrid, [rect(500, 0, 600, 50, 'OLD')], [{ name: 'OLD', color: -7 }])).res;
    expect(frozen.counts.titleblock).toBeGreaterThan(0);
    expect(frozen.kept).toHaveLength(1);
  });

  it('one title box on the frame, subdivided by a line, is a title block', () => {
    const { res } = clean(titleFrame([rect(230, 10, 410, 50), { t: 'LINE', layer: '0', a: [320, 10], b: [320, 50] }]));
    expect(res.counts.titleblock).toBeGreaterThan(0);
    expect(res.kept).toHaveLength(1);
  });

  it('a frozen TITLEBLOCK layer is a title block, not a "frozen part" warning', () => {
    const dxf = buildDxf({
      layers: [{ name: 'TITLEBLOCK', color: -7 }],
      entities: [rect(0, 0, 50, 50), rect(-100, -100, 200, 200, 'TITLEBLOCK')],
    });
    const { res } = clean(dxf);
    expect(res.counts.titleblock).toBe(1);
    expect(res.warnings.some((w) => w.includes('switched-off/frozen'))).toBe(false);
  });

  it('the frozen-layer warning names the layer of the frozen block reference', () => {
    const dxf = buildDxf({
      layers: [{ name: 'OFF', color: -7 }, { name: 'CUT', color: 7 }],
      blocks: [{ name: 'HOLE', entities: [{ t: 'CIRCLE', layer: 'CUT', c: [0, 0], r: 3 }] }],
      entities: [rect(0, 0, 50, 50), { t: 'INSERT', name: 'HOLE', layer: 'OFF', p: [25, 25] }],
    });
    const w = clean(dxf).res.warnings.find((x) => x.includes('switched-off/frozen'));
    expect(w).toContain('(OFF)');
  });

  it('curve chains: no sub-micron bridge lines, and no bridges with Join off', () => {
    const doc = emptyDoc();
    doc.entities.push({ id: 'l', type: 'line', ...base, p1: { x: -10.00005, y: 0 }, p2: { x: 10.00005, y: 0 } } as unknown as CadEntity);
    doc.entities.push(ellipse('half', { rx: 10, ry: 5, startAngle: 0, endAngle: Math.PI }));
    const res = cleanDocumentForLaser(doc, tol(0.1));
    expect(res.closedContours).toBe(1);
    expect(res.kept.filter((e) => e.type === 'line')).toHaveLength(1);
    expect(res.notes.some((n) => n.includes('sub-micron'))).toBe(true);
    const doc2 = emptyDoc();
    doc2.entities.push({ id: 'l', type: 'line', ...base, p1: { x: -10.05, y: 0 }, p2: { x: 10.05, y: 0 } } as unknown as CadEntity);
    doc2.entities.push(ellipse('half', { rx: 10, ry: 5, startAngle: 0, endAngle: Math.PI }));
    const off = getDefaultLaserProfile();
    off.joinContours = false;
    off.joinToleranceMm = 0.1;
    const r2 = cleanDocumentForLaser(doc2, off);
    expect(r2.joinedCreated).toHaveLength(0);
  });

  it('an MLEADER text vouches for the hole its arrow points at', () => {
    const { doc } = parseDxfForLaser(
      buildDxf({ entities: [rect(0, 0, 200, 100), { t: 'CIRCLE', layer: '0', c: [50, 50], r: 10 }, { t: 'CIRCLE', layer: '0', c: [50, 50], r: 5 }] }),
      't.dxf',
    );
    doc.entities.push({ id: 'ml', type: 'leader', ...base, points: [{ x: 57, y: 57 }, { x: 90, y: 80 }], text: 'CSK 90°', textHeight: 3 } as unknown as CadEntity);
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.counts.countersink).toBe(1);
    expect(res.warnings.some((w) => w.includes('countersink'))).toBe(false);
  });

  it('more linetype names: BORDER2, DIVIDEX2, CENTRE, JIS_08_11, JIS_02_0.7', () => {
    const names = ['BORDER2', 'DIVIDEX2', 'CENTRE', 'JIS_08_11', 'JIS_02_0.7'];
    const doc = parseDxf(
      buildDxf({ ltypes: names, entities: names.map((n, i) => ({ t: 'LINE', layer: '0', ltype: n, a: [0, i], b: [1, i] })) }),
      't.dxf',
    );
    expect(doc.entities.map((e) => e.linetype)).toEqual(['BORDER', 'DIVIDE', 'CENTER', 'CENTER', 'DASHED']);
  });

  it('R12 text keeps literal %% and survives characters outside the BMP', () => {
    const { res } = clean(buildDxf({ entities: [rect(0, 0, 50, 20), { t: 'TEXT', layer: '0', p: [5, 5], text: '50%% Ø' }] }), getDefaultLaserProfile(), { text: false });
    (res.kept.find((e) => e.type === 'text') as unknown as { text: string }).text = '50%% Ø 😀';
    const out = writeLaserDxf(res, { format: 'R12', layerName: 'CUT', colorAci: 7 }).text;
    expect(/[^\x00-\x7f]/.test(out)).toBe(false);
    expect(out).not.toContain('U+1F6');
  });
});

describe('council round 7 regressions', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number, layer = '0') => ({
    t: 'LWPOLYLINE', layer, closed: true, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
  });
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
  const ellipse = (id: string, extra: Record<string, unknown>) =>
    ({ id, type: 'ellipse', ...base, center: { x: 0, y: 0 }, rx: 20, ry: 10, rotation: 0, ...extra }) as unknown as CadEntity;
  const emptyDoc = () => parseDxfForLaser(buildDxf({ entities: [] }), 't.dxf').doc;
  const ellipseDxf = (ratio: number, start: number, end: number, header = '') =>
    [...(header ? ['0', 'SECTION', '2', 'HEADER', ...header.split('|'), '0', 'ENDSEC'] : []),
      '0', 'SECTION', '2', 'ENTITIES', '0', 'ELLIPSE', '8', '0', '10', '0', '20', '0', '30', '0', '11', '1000', '21', '0', '31', '0', '40', String(ratio), '41', String(start), '42', String(end), '0', 'ENDSEC', '0', 'EOF', ''].join('\n');

  it('a narrow ellipse (1000 × 1 mm) keeps its minor axis', () => {
    const { doc } = parseDxfForLaser(ellipseDxf(0.001, 0, 2 * Math.PI), 't.dxf');
    const e = doc.entities[0] as unknown as { rx: number; ry: number };
    expect(e.rx).toBeCloseTo(1000, 9);
    expect(e.ry).toBeCloseTo(1, 9);
  });

  it('a 7-digit full ellipse (42 = 6.283185) is full — no open arc, no bridge line', () => {
    const { doc } = parseDxfForLaser(ellipseDxf(0.5, 0, 6.283185), 't.dxf');
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.closedContours).toBe(1);
    expect(res.kept.map((e) => e.type)).toEqual(['ellipse']);
  });

  it('declared units Desk2D cannot convert are refused, never relabelled as mm', () => {
    const dxf = ellipseDxf(0.5, 0, 2 * Math.PI, '9|$INSUNITS|70|10');
    expect(unsupportedDxfUnitsReason(dxf)).toContain('yards');
    expect(() => parseDxfForLaser(dxf, 't.dxf')).toThrow(/yards/);
    expect(unsupportedDxfUnitsReason(ellipseDxf(0.5, 0, 2 * Math.PI, '9|$INSUNITS|70|4'))).toBeNull();
  });

  it('a generic block inserted on a TITLEBLOCK layer is removed as title block', () => {
    const dxf = buildDxf({
      blocks: [{ name: 'SHEET', entities: [rect(0, 0, 420, 297, 'A-GEN')] }],
      entities: [{ t: 'INSERT', name: 'SHEET', layer: 'TITLEBLOCK', p: [-10, -10] }, rect(100, 100, 200, 200)],
    });
    const { res } = clean(dxf);
    expect(res.counts.titleblock).toBe(1);
    expect(res.kept).toHaveLength(1);
  });

  it('a nested block reference on a frozen layer is named in the warning', () => {
    const dxf = buildDxf({
      layers: [{ name: 'OFF', color: -7 }, { name: 'CUT', color: 7 }],
      blocks: [
        { name: 'HOLE', entities: [{ t: 'CIRCLE', layer: 'CUT', c: [0, 0], r: 3 }] },
        { name: 'PART', entities: [rect(0, 0, 50, 50, 'CUT'), { t: 'INSERT', name: 'HOLE', layer: 'OFF', p: [25, 25] }] },
      ],
      entities: [{ t: 'INSERT', name: 'PART', layer: '0', p: [0, 0] }],
    });
    const w = clean(dxf).res.warnings.find((x) => x.includes('switched-off/frozen'));
    expect(w).toContain('(OFF)');
  });

  it('overlapping spans on the same ellipse are reported (also identical ellipses with Duplicates off)', () => {
    const doc = emptyDoc();
    doc.entities.push(ellipse('a', { startAngle: 0, endAngle: Math.PI }), ellipse('b', { startAngle: Math.PI / 2, endAngle: 1.5 * Math.PI }));
    expect(cleanDocumentForLaser(doc, getDefaultLaserProfile()).overlaps).toBeGreaterThan(0);
    const doc2 = emptyDoc();
    doc2.entities.push(ellipse('a', {}), ellipse('b', { rotation: Math.PI }));
    const r2 = cleanDocumentForLaser(doc2, getDefaultLaserProfile(), { overrides: { duplicates: false } });
    expect(r2.overlaps).toBeGreaterThan(0);
    // Same ellipse drawn with swapped axes: a 0–90° span at rotation 0 = a −90…0° span at rotation 90°.
    const doc3 = emptyDoc();
    doc3.entities.push(ellipse('a', { startAngle: 0, endAngle: Math.PI / 2 }), ellipse('b', { rx: 10, ry: 20, rotation: -Math.PI / 2, startAngle: Math.PI / 2, endAngle: Math.PI }));
    expect(cleanDocumentForLaser(doc3, getDefaultLaserProfile(), { overrides: { duplicates: false } }).overlaps).toBeGreaterThan(0);
  });

  it('"2x CSK" with two converging leaders vouches for both holes', () => {
    const dxf = buildDxf({
      entities: [
        rect(0, 0, 200, 120),
        { t: 'CIRCLE', layer: '0', c: [50, 50], r: 10 },
        { t: 'CIRCLE', layer: '0', c: [50, 50], r: 5 },
        { t: 'CIRCLE', layer: '0', c: [150, 50], r: 10 },
        { t: 'CIRCLE', layer: '0', c: [150, 50], r: 5 },
        { t: 'TEXT', layer: '0', p: [95, 100], text: '2x CSK 90°' },
        { t: 'LEADER', layer: '0', pts: [[57, 57], [100, 98]] },
        { t: 'LEADER', layer: '0', pts: [[143, 57], [100.4, 98]] },
      ],
    });
    const { res } = clean(dxf);
    expect(res.counts.countersink).toBe(2);
    expect(res.warnings.some((w) => w.includes('countersink'))).toBe(false);
  });

  it('an MLEADER with its own text never takes a free label from its hole', () => {
    const { doc } = parseDxfForLaser(
      buildDxf({
        entities: [rect(0, 0, 200, 100), { t: 'CIRCLE', layer: '0', c: [50, 50], r: 10 }, { t: 'CIRCLE', layer: '0', c: [50, 50], r: 5 }, { t: 'TEXT', layer: '0', p: [58, 60], text: 'CSK 90°' }],
      }),
      't.dxf',
    );
    doc.entities.push({ id: 'ml', type: 'leader', ...base, points: [{ x: 150, y: 50 }, { x: 60, y: 62 }], text: 'see note', textHeight: 3 } as unknown as CadEntity);
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.counts.countersink).toBe(1);
    expect(res.warnings.some((w) => w.includes('countersink'))).toBe(false);
  });

  const sheet = (grid: Array<Record<string, unknown>>, texts = true) =>
    buildDxf({
      entities: [
        rect(0, 0, 420, 297),
        rect(20, 10, 410, 287),
        ...grid,
        ...(texts ? [{ t: 'TEXT', layer: '0', p: [240, 30], text: 'SCALE 1:1' }, { t: 'TEXT', layer: '0', p: [330, 30], text: 'MATERIAL S235' }] : []),
        rect(100, 150, 200, 250),
      ],
    });

  it('a plain title cell next to a subdivided title box is removed too', () => {
    const { res } = clean(sheet([rect(230, 10, 320, 50), { t: 'LINE', layer: '0', a: [275, 10], b: [275, 50] }, rect(320, 10, 410, 50)]));
    expect(res.counts.titleblock).toBeGreaterThan(0);
    expect(res.kept).toHaveLength(1);
  });

  it('a nesting sheet with a slotted part on the margin is not a title block (no title texts)', () => {
    const { res } = clean(sheet([rect(20, 10, 120, 60), { t: 'LINE', layer: '0', a: [70, 10], b: [70, 60] }], false));
    expect(res.counts.titleblock).toBe(0);
  });
});

describe('council round 8 regressions', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number, layer = '0') => ({
    t: 'LWPOLYLINE', layer, closed: true, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
  });
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
  const emptyDoc = () => parseDxfForLaser(buildDxf({ entities: [] }), 't.dxf').doc;
  const header = (vars: string) =>
    ['0', 'SECTION', '2', 'HEADER', ...vars.split('|'), '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '8', '0', '10', '0', '20', '0', '30', '0', '11', '10', '21', '0', '31', '0', '0', 'ENDSEC', '0', 'EOF', ''].join('\n');

  it('a text whose own rule is off still obeys the name dictionary (TITLEBLOCK layer)', () => {
    const dxf = buildDxf({ entities: [rect(0, 0, 100, 100), { t: 'TEXT', layer: 'TITLEBLOCK', p: [10, 10], text: 'DRAWN BY' }] });
    const { res } = clean(dxf, getDefaultLaserProfile(), { text: false });
    expect(res.counts.titleblock).toBe(1);
    expect(res.kept.some((e) => e.type === 'text')).toBe(false);
  });

  it('an explicit cut word on the object layer wins over the insert layer', () => {
    const dxf = buildDxf({
      blocks: [{ name: 'SHEET', entities: [rect(0, 0, 100, 100, 'CUT')] }],
      entities: [{ t: 'INSERT', name: 'SHEET', layer: 'TITLEBLOCK', p: [0, 0] }],
    });
    const { res } = clean(dxf);
    expect(res.counts.titleblock).toBe(0);
    expect(res.kept).toHaveLength(1);
  });

  it('Keep and Remove layer patterns also match the layer of the enclosing block reference', () => {
    const dxf = buildDxf({
      blocks: [{ name: 'P', entities: [rect(0, 0, 50, 50, 'DIM')] }],
      entities: [{ t: 'INSERT', name: 'P', layer: 'KEEPME', p: [0, 0] }, { t: 'INSERT', name: 'P', layer: 'JIG1', p: [100, 0] }],
    });
    const profile = { ...getDefaultLaserProfile(), keepLayers: 'KEEPME', removeLayers: 'JIG*' };
    const { res } = clean(dxf, profile);
    expect(res.kept).toHaveLength(1);
    expect(res.counts.custom).toBe(1);
  });

  it('$INSUNITS is read case-insensitively and across 999 comments; inferred units are flagged', () => {
    expect(unsupportedDxfUnitsReason(header('9|$insunits|999|exported by X|70|10'))).toContain('yards');
    const parsed = parseDxfWithStats(header('9|$INSUNITS|999|note|70|13'), 't.dxf');
    expect(parsed.insunitsCode).toBe(13);
    expect(parsed.doc.settings.unsupportedSourceUnits).toContain('micrometres');
    expect(parseDxfWithStats(header('9|$MEASUREMENT|70|1'), 't.dxf').unitsInferred).toBe(true);
    expect(parseDxfWithStats(header('9|$INSUNITS|70|4'), 't.dxf').unitsInferred).toBe(false);
  });

  it('the full-ellipse test is counter-clockwise: a wrapped sliver is not a full ellipse', () => {
    expect(isFullEllipseSweep(2 * Math.PI - 5e-7, 1e-7)).toBe(false);
    expect(isFullEllipseSweep(0, 6.283185)).toBe(true);
    expect(isFullEllipseSweep(3, 2.99)).toBe(false);
    expect(isFullEllipseSweep(0, 2 * Math.PI)).toBe(true);
    const dxf = ['0', 'SECTION', '2', 'ENTITIES', '0', 'ELLIPSE', '8', '0', '10', '0', '20', '0', '30', '0', '11', '100', '21', '0', '31', '0', '40', '0.5', '41', String(2 * Math.PI - 5e-7), '42', '1e-7', '0', 'ENDSEC', '0', 'EOF', ''].join('\n');
    const e = parseDxf(dxf, 't.dxf').entities[0] as unknown as { startAngle?: number };
    expect(e.startAngle).toBeDefined();
  });

  it('a near-full arc (within 1e-6 rad) is a closed contour and is written as a CIRCLE', () => {
    const doc = emptyDoc();
    doc.entities.push({ id: 'a', type: 'arc', ...base, center: { x: 0, y: 0 }, radius: 25, startAngle: 0, endAngle: 2 * Math.PI - 5e-7 } as unknown as CadEntity);
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.closedContours).toBe(1);
    expect(res.warnings.some((w) => w.includes('open contour'))).toBe(false);
    const { text } = writeLaserDxf(res, { ...getDefaultLaserProfile().output, format: 'R2000' });
    expect(text).toMatch(/\n\s*CIRCLE\r?\n/);
    expect(text).not.toMatch(/\n\s*ARC\r?\n/);
  });

  it('a REGION is cut along its loops (outline + hole), and removed with its layer', () => {
    const doc = emptyDoc();
    const loops = [
      [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }],
      [{ x: 40, y: 20 }, { x: 60, y: 20 }, { x: 60, y: 40 }, { x: 40, y: 40 }],
    ];
    doc.entities.push({ id: 'r', type: 'region', ...base, loops } as unknown as CadEntity);
    doc.entities.push({ id: 't', type: 'region', ...base, layer: 'TITLEBLOCK', loops: [loops[0].map((q) => ({ x: q.x + 300, y: q.y }))] } as unknown as CadEntity);
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.closedContours).toBe(2);
    expect(polysOf(res.kept)).toHaveLength(2);
    expect(res.counts.unsupported).toBe(0);
    expect(res.removedTopLevelIds).toContain('t');
    // Fully kept: the region stays a region on apply.
    expect(applyLaserCleanupToDocument(doc, res).entities.map((e) => e.id)).toEqual(['r']);
  });

  it('paths that only meet at T/X junctions are reported, never "0 closed / 0 open" in silence', () => {
    const L = (a: number[], b: number[]) => ({ t: 'LINE', layer: '0', a, b });
    const dxf = buildDxf({
      entities: [L([0, 0], [50, 0]), L([50, 0], [100, 0]), L([100, 0], [100, 100]), L([100, 100], [50, 100]), L([50, 100], [0, 100]), L([0, 100], [0, 0]), L([50, 0], [50, 100])],
    });
    const { res } = clean(dxf);
    expect(res.warnings.some((w) => w.includes('T/X junctions'))).toBe(true);
  });

  it('an ellipse rotated a hair below 2π overlaps the same ellipse at rotation 0', () => {
    const doc = emptyDoc();
    const el = (id: string, rotation: number) =>
      ({ id, type: 'ellipse', ...base, center: { x: 0, y: 0 }, rx: 20, ry: 10, rotation, startAngle: 0, endAngle: Math.PI / 2 }) as unknown as CadEntity;
    doc.entities.push(el('a', 0), el('b', 2 * Math.PI - 1e-10));
    expect(cleanDocumentForLaser(doc, getDefaultLaserProfile(), { overrides: { duplicates: false } }).overlaps).toBeGreaterThan(0);
  });
});

describe('council round 9 regressions', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number, layer = '0') => ({
    t: 'LWPOLYLINE', layer, closed: true, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
  });
  const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 };
  const emptyDoc = () => parseDxfForLaser(buildDxf({ entities: [] }), 't.dxf').doc;

  it('a SCHRIFTFELD block drawn on a "Kontur" layer is still a title block', () => {
    const dxf = buildDxf({
      blocks: [{ name: 'SCHRIFTFELD', entities: [rect(0, 0, 180, 50, 'Kontur'), { t: 'LINE', layer: 'Kontur', a: [90, 0], b: [90, 50] }] }],
      entities: [{ t: 'INSERT', name: 'SCHRIFTFELD', layer: '0', p: [300, 0] }, rect(0, 0, 100, 100, 'Kontur')],
    });
    const { res } = clean(dxf);
    expect(res.counts.titleblock).toBe(2);
    expect(res.kept).toHaveLength(1);
  });

  it('Remove / Keep layer patterns see the insert layer even when the child layer has a cut word', () => {
    const dxf = buildDxf({
      blocks: [{ name: 'LOGO', entities: [rect(0, 0, 20, 20, 'LASER')] }],
      entities: [{ t: 'INSERT', name: 'LOGO', layer: 'GRAVUR', p: [200, 0] }, rect(0, 0, 100, 100, 'LASER')],
    });
    const { res } = clean(dxf, { ...getDefaultLaserProfile(), removeLayers: 'GRAVUR' });
    expect(res.counts.custom).toBe(1);
    expect(res.kept).toHaveLength(1);
  });

  it('Keep on the insert layer protects the part while still removing centre and dashed marks', () => {
    const dxf = buildDxf({
      blocks: [{ name: 'P', entities: [
        rect(0, 0, 80, 80, 'DETAIL'),
        { t: 'CIRCLE', layer: 'DETAIL', c: [40, 40], r: 10, ltype: 'DASHED' },
        { t: 'LINE', layer: '0', a: [20, 40], b: [60, 40], ltype: 'CENTER' },
      ] }],
      entities: [{ t: 'INSERT', name: 'P', layer: 'KEEPME', p: [0, 0] }],
    });
    const kept = clean(dxf, { ...getDefaultLaserProfile(), keepLayers: 'KEEPME' }).res;
    expect(kept.kept.map((e) => e.type)).toEqual(['polyline']);
    expect(kept.counts.construction).toBe(1);
    expect(kept.counts.centerline).toBe(1);
    const explicit = clean(dxf, { ...getDefaultLaserProfile(), keepLayers: 'DETAIL' }).res;
    expect(circlesOf(explicit.kept)).toHaveLength(1);
  });

  it.each([1, 255])('inherits the BYLAYER linetype and exact ACI %i through nested BYBLOCK references', (color) => {
    const dxf = buildDxf({
      layers: [{ name: 'PARENT', color, ltype: 'CENTER' }, { name: 'DETAIL', color: 3 }],
      blocks: [
        { name: 'INNER', entities: [
          { t: 'LINE', layer: 'DETAIL', a: [0, 0], b: [10, 0], ltype: 'BYBLOCK', color: 0 },
          { t: 'CIRCLE', layer: 'DETAIL', c: [40, 0], r: 5, ltype: 'CONTINUOUS', color: 0 },
          { t: 'CIRCLE', layer: 'DETAIL', c: [60, 0], r: 5 },
        ] },
        { name: 'OUTER', entities: [{ t: 'INSERT', name: 'INNER', layer: 'DETAIL', p: [0, 0], ltype: 'BYBLOCK', color: 0 }] },
      ],
      entities: [{ t: 'INSERT', name: 'OUTER', layer: 'PARENT', p: [0, 0] }],
    });
    const byStyle = clean(dxf).res;
    expect(byStyle.counts.centerline).toBe(1);
    expect(circlesOf(byStyle.kept)).toHaveLength(2);
    const profile = { ...getDefaultLaserProfile(), removeColors: [color] };
    const rewritten = writeDxf(parseDxf(dxf, 't.dxf'), { version: 'AC1015' });
    for (const source of [dxf, rewritten]) {
      const byColor = clean(source, profile).res;
      expect(byColor.counts.custom).toBe(2);
      expect(circlesOf(byColor.kept).map((e) => e.center.x)).toEqual([60]);
    }
  });

  it.each([
    { angle: 0, position: { x: 112, y: 14 } },
    { angle: 90, position: { x: 86, y: 12 } },
  ])('writes the actual attribute once under $angle° of parent rotation and warns for missing blocks', ({ angle, position }) => {
    const dxf = buildDxf({
      blocks: [
        { name: 'LABEL', entities: [], attdefs: [{ tag: 'PART', p: [1, 2], def: 'DEFAULT' }] },
        { name: 'OUTER', entities: [
          rect(0, 0, 80, 80, 'CUT'),
          { t: 'INSERT', name: 'LABEL', p: [10, 10], attribs: [{ tag: 'PART', p: [12, 14], value: 'ACTUAL', rot: 0 }] },
          { t: 'INSERT', name: 'MISSING', p: [20, 20] },
        ] },
      ],
      entities: [{ t: 'INSERT', name: 'OUTER', p: [100, 0], rot: angle }],
    });
    expect(clean(dxf).res.counts.text).toBe(1);
    const profile = getDefaultLaserProfile();
    profile.rules.text = false;
    const { res } = clean(dxf, profile);
    expect(res.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/OUTER → MISSING.*Cut geometry may be missing/)]));
    const saved = parseDxf(writeLaserDxf(res, profile.output).text, 'out.dxf');
    const labels = saved.entities.filter((e) => e.type === 'text');
    expect(labels).toEqual([expect.objectContaining({ text: 'ACTUAL', position })]);
    expect(labels[0].rotation).toBeCloseTo(angle * Math.PI / 180);
  });

  it('the units probe ignores a 999 comment outside HEADER; units provenance travels with the drawing', () => {
    const body = ['0', 'SECTION', '2', 'ENTITIES', '0', 'LWPOLYLINE', '8', '0', '999', '$INSUNITS', '70', '129', '90', '0', '0', 'ENDSEC', '0', 'EOF', ''].join('\n');
    expect(unsupportedDxfUnitsReason(body)).toBeNull();
    const assumed = parseDxfForLaser(buildDxf({ units: 0, entities: [rect(0, 0, 10, 10)] }), 't.dxf');
    expect(assumed.doc.settings.importUnitsNote ?? '').toMatch(/does not declare units/);
  });

  it('a DXF saved from a drawing with unsupported source units keeps the original $INSUNITS code', () => {
    const doc = emptyDoc();
    doc.settings = { ...doc.settings, unsupportedSourceUnits: 'yards', unsupportedSourceUnitsCode: 10 };
    const text = writeDxf(doc, { version: 'AC1015' });
    expect(unsupportedDxfUnitsReason(text)).toContain('yards');
  });

  it('a wrapped elliptical sliver is sampled as a sliver, not a full ellipse', () => {
    const pts = sampleEllipse({ center: { x: 0, y: 0 }, rx: 100, ry: 50, rotation: 0, startAngle: 2 * Math.PI - 5e-7, endAngle: 1e-7 } as never);
    const span = Math.max(...pts.map((p) => p.y)) - Math.min(...pts.map((p) => p.y));
    expect(span).toBeLessThan(1e-3);
  });

  it('a near-full arc with a real (8 µm) gap stays open; rounding noise still closes', () => {
    const doc = emptyDoc();
    doc.entities.push({ id: 'big', type: 'arc', ...base, center: { x: 0, y: 0 }, radius: 10000, startAngle: 0, endAngle: 2 * Math.PI - 8e-7 } as unknown as CadEntity);
    const res = cleanDocumentForLaser(doc, { ...getDefaultLaserProfile(), joinContours: false });
    expect(res.closedContours).toBe(0);
    const { text } = writeLaserDxf(res, { ...getDefaultLaserProfile().output, format: 'R2000' });
    expect(text).not.toMatch(/\n\s*CIRCLE\r?\n/);
  });

  it('identical splines kept with Duplicates off are reported as overlaps; XLINEs never reach the file', () => {
    const doc = emptyDoc();
    const sp = (id: string) =>
      ({ id, type: 'spline', ...base, mode: 'cv', degree: 3, closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 50, y: 10 }, { x: 60, y: 0 }], knots: [0, 0, 0, 0, 1, 1, 1, 1] }) as unknown as CadEntity;
    doc.entities.push(sp('a'), sp('b'));
    doc.entities.push({ id: 'x', type: 'xline', ...base, base: { x: 0, y: 0 }, direction: { x: 1, y: 0 } } as unknown as CadEntity);
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile(), { overrides: { duplicates: false, construction: false } });
    expect(res.overlaps).toBeGreaterThan(0);
    const { text } = writeLaserDxf(res, { ...getDefaultLaserProfile().output, format: 'R2000' });
    expect(text).not.toMatch(/\n\s*XLINE\r?\n/);
  });
});

describe('DWG units provenance (council R9)', () => {
  it('flags unsupported DWG units after the settings are rebuilt, and notes inferred units', async () => {
    const { dwgDatabaseToCadDocument } = await import('../dwg/reader');
    const db = (header: Record<string, unknown>) => ({ header, tables: {}, entities: [], objects: {} }) as never;
    const yards = dwgDatabaseToCadDocument(db({ INSUNITS: 10 }), 'y').doc;
    expect(yards.settings.unsupportedSourceUnits).toContain('yards');
    expect(yards.settings.unsupportedSourceUnitsCode).toBe(10);
    const inferred = dwgDatabaseToCadDocument(db({ INSUNITS: 0, LUNITS: 4 }), 'i').doc;
    expect(inferred.settings.unsupportedSourceUnits).toBeUndefined();
    expect(inferred.settings.importUnitsNote).toMatch(/inches from LUNITS/);
    expect(dwgDatabaseToCadDocument(db({ INSUNITS: 4 }), 'm').doc.settings.importUnitsNote).toBeUndefined();
  });
});

describe('council round 10 regressions', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number, layer = '0') => ({
    t: 'LWPOLYLINE', layer, closed: true, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
  });

  it('multi-word title-block block names (TITLE_BLOCK, ISO_TitleBlock) are title blocks, TITLE_PLATE is not', () => {
    const dxf = buildDxf({
      blocks: [
        { name: 'TITLE_BLOCK', entities: [rect(0, 0, 180, 50, 'Kontur')] },
        { name: 'ISO_TitleBlock', entities: [rect(0, 0, 180, 50)] },
        { name: 'TITLE_PLATE', entities: [rect(0, 0, 60, 30)] },
      ],
      entities: [
        { t: 'INSERT', name: 'TITLE_BLOCK', layer: '0', p: [300, 0] },
        { t: 'INSERT', name: 'ISO_TitleBlock', layer: '0', p: [300, 100] },
        { t: 'INSERT', name: 'TITLE_PLATE', layer: '0', p: [0, 200] },
        rect(0, 0, 100, 100),
      ],
    });
    const { res } = clean(dxf);
    expect(res.counts.titleblock).toBe(2);
    expect(res.kept).toHaveLength(2);
  });

  it('$INSUNITS 0 does not hide an unsupported Desk2D $USERI5 code', () => {
    const text = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '0', '9', '$USERI4', '70', String(0x4632), '9', '$USERI5', '70', '10', '0', 'ENDSEC', '0', 'EOF', ''].join('\n');
    expect(parseDxfWithStats(text, 't.dxf').doc.settings.unsupportedSourceUnits).toContain('yards');
  });

  it('a countersink ring around a drill hole drawn as two half arcs is removed (the arcs are the hole)', () => {
    const dxf = buildDxf({
      layers: [{ name: 'CSK', color: 3 }],
      entities: [
        rect(0, 0, 100, 100),
        { t: 'ARC', layer: '0', c: [50, 50], r: 3.4, s: 0, e: 180 },
        { t: 'ARC', layer: '0', c: [50, 50], r: 3.4, s: 180, e: 360 },
        { t: 'CIRCLE', layer: 'CSK', c: [50, 50], r: 6 },
      ],
    });
    const { res } = clean(dxf);
    expect(circlesOf(res.kept).some((c) => Math.abs(c.radius - 6) < 1e-9)).toBe(false);
  });
});
