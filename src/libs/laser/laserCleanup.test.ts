import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import { aciToHex, type CadEntity, type CircleEntity, type PolylineEntity } from '@core/index';
import {
  applyLaserCleanupToDocument,
  classifyCadName,
  cleanDocumentForLaser,
  getDefaultLaserProfile,
  matchesLayerPatterns,
  parseDxfForLaser,
  sanitizeLaserProfile,
  writeLaserDxf,
  type LaserCleanupProfile,
} from './laserCleanup';
import { buildDxf, makeSheetMetalDrawing, makeSyntheticBatch } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';

function clean(dxf: string, profile: LaserCleanupProfile = getDefaultLaserProfile(), overrides?: Record<string, boolean>) {
  const { doc } = parseDxfForLaser(dxf, 'test.dxf');
  return { doc, res: cleanDocumentForLaser(doc, profile, { overrides }) };
}

const circlesOf = (ents: CadEntity[]) => ents.filter((e): e is CircleEntity => e.type === 'circle');
const polysOf = (ents: CadEntity[]) => ents.filter((e): e is PolylineEntity => e.type === 'polyline');

describe('layer / block name classification', () => {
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
      layers: [{ name: 'CENTER_PART', color: 7 }, { name: 'MARK', color: 1 }],
      entities: [
        { t: 'LWPOLYLINE', layer: 'CENTER_PART', closed: true, pts: [[0, 0], [50, 0], [50, 50], [0, 50]] },
        { t: 'LINE', layer: 'MARK', a: [10, 10], b: [20, 10] },
        { t: 'CIRCLE', layer: '0', color: 1, c: [25, 25], r: 3 },
      ],
    });
    const p = getDefaultLaserProfile();
    expect(clean(dxf, p).res.kept.length).toBe(2); // centre layer name removes the part!
    p.keepLayers = 'CENTER_PART';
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

  it('reports overlapping collinear lines', () => {
    const dxf = buildDxf({
      entities: [
        { t: 'LINE', layer: '0', a: [0, 0], b: [10, 0] },
        { t: 'LINE', layer: '0', a: [5, 0], b: [15, 0] },
      ],
    });
    const p = getDefaultLaserProfile();
    p.joinContours = false;
    const { res } = clean(dxf, p);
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
    const keptIds = doc.entities.filter((e) => e.layer === 'KONTUR').map((e) => e.id);
    for (const id of keptIds.slice(0, 4)) expect(next.entities.some((e) => e.id === id)).toBe(true);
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
    const t0 = Date.now();
    const batch = makeSyntheticBatch(100);
    for (const f of batch) {
      const { res } = clean(f.dxf);
      expect(res.closedContours, f.name).toBe(f.expect.closedContours);
      expect(res.openContours, f.name).toBe(f.expect.openContours);
      expect(circlesOf(res.kept), f.name).toHaveLength(3);
    }
    expect(Date.now() - t0).toBeLessThan(20000);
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
