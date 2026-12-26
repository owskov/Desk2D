import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, type CadDocument, type CadEntity, type PolylineEntity } from '@core/index';
import {
  AI_LASER_CHANGE_KINDS,
  AI_LASER_MAX_CHANGES_PER_SUB,
  AI_LASER_MAX_REMOVED_D_CHARS,
  AI_LASER_MAX_REMOVED_PATHS,
  entityToPreviewD,
  getAiLaserPreset,
  prepareAiForLaser,
  type AiLaserChange,
} from './aiToLaser';

// Synthetic fixtures only (no customer artwork).
function rect(x: number, y: number, w: number, h: number, layer = 'Art'): PolylineEntity {
  return {
    id: createId(),
    type: 'polyline',
    layer,
    color: '#e6edf3',
    linetype: 'CONTINUOUS',
    lineweight: 0.1,
    ltscale: 1,
    visible: true,
    closed: true,
    vertices: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  };
}

function line(x1: number, y1: number, x2: number, y2: number, layer = 'Art'): CadEntity {
  return {
    id: createId(),
    type: 'line',
    layer,
    color: '#e6edf3',
    linetype: 'CONTINUOUS',
    lineweight: 0.1,
    ltscale: 1,
    visible: true,
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  };
}

function docWith(entities: CadEntity[]): CadDocument {
  const doc = createBlankDocument('Changes', 'mm');
  doc.layers.push({
    name: 'Art',
    color: '#e6edf3',
    linetype: 'CONTINUOUS',
    lineweight: 0.25,
    visible: true,
    frozen: false,
    locked: false,
    printable: true,
  });
  doc.entities = entities;
  return doc;
}

const inside = (c: AiLaserChange, minX: number, minY: number, maxX: number, maxY: number) =>
  c.at.x >= minX && c.at.x <= maxX && c.at.y >= minY && c.at.y <= maxY;

describe('AI → Laser "Show changes" diff (D2D-20261211-D8798D)', () => {
  it('locates removed duplicates, closed gaps, joins and re-layered paths, and links each note to its spots', () => {
    const gapHole: PolylineEntity = {
      ...rect(10, 10, 20, 20),
      closed: false,
      vertices: [
        { x: 10, y: 10 },
        { x: 30, y: 10 },
        { x: 30, y: 30 },
        { x: 10, y: 30 },
        { x: 10, y: 10.25 },
      ],
    };
    const loose = [line(60, 10, 80, 10), line(80.04, 10, 80, 30), line(80, 30.03, 60, 30), line(60, 30, 60, 10.02)];
    const vein = line(15, 55, 85, 55);
    const doc = docWith([rect(0, 0, 100, 80), gapHole, ...loose, vein, rect(0, 0, 100, 80)]);

    const res = prepareAiForLaser(doc, getAiLaserPreset('auto'));
    const { changes, changeCounts } = res.preview;

    // Removed duplicate: located on the outer frame and carries its outline so it can be drawn dashed.
    const removed = changes.filter((c) => c.kind === 'removed');
    expect(changeCounts.removed).toBe(res.stats.duplicatesRemoved);
    expect(removed).toHaveLength(1);
    expect(removed[0].sub).toBe('duplicate');
    expect(removed[0].d).toMatch(/^M/);
    expect(removed[0].bbox.maxX - removed[0].bbox.minX).toBeCloseTo(100, 0);

    // Micro-gap: anchored at the gap itself (x=10, y≈10.1), with a small zoom box.
    const gap = changes.find((c) => c.sub === 'gap');
    expect(gap).toBeDefined();
    expect(gap!.at.x).toBeCloseTo(10, 1);
    expect(gap!.at.y).toBeCloseTo(10.125, 1);
    expect(gap!.bbox.maxX - gap!.bbox.minX).toBeLessThan(5);

    // Joined loose segments: one located item on the joined square.
    const joins = changes.filter((c) => c.sub === 'join');
    expect(joins.length).toBeGreaterThanOrEqual(1);
    expect(joins.every((c) => inside(c, 59, 9, 81, 31))).toBe(true);

    // Internal open vein moved to SCORE.
    const moved = changes.filter((c) => c.kind === 'relayered');
    expect(moved).toHaveLength(1);
    expect(moved[0].sub).toBe('open-in-score');

    // After-preview paths carry their change tag; the unchanged outer frame does not.
    const tagged = res.preview.after.filter((p) => p.chg);
    expect(tagged.some((p) => p.chg === 'relayered' && p.role === 'score')).toBe(true);
    expect(tagged.some((p) => p.chg === 'closed')).toBe(true);
    expect(res.preview.after.some((p) => !p.chg && p.role === 'cut')).toBe(true);

    // noteLinks parallels notes and points at the right kinds.
    expect(res.noteLinks).toHaveLength(res.notes.length);
    const dupIdx = res.notes.findIndex((n) => /drawn twice/i.test(n));
    expect(res.noteLinks[dupIdx]).toEqual({ kind: 'removed', subs: ['duplicate'] });
    const hiddenOrScale = res.notes.findIndex((n) => /Skipped|Scaled/.test(n));
    if (hiddenOrScale >= 0) expect(res.noteLinks[hiddenOrScale]).toBeNull();

    // Counts are complete and every kind is present in the record.
    for (const k of AI_LASER_CHANGE_KINDS) expect(typeof changeCounts[k]).toBe('number');
    expect(changeCounts.warning).toBe(0);
  });

  it('locates merges, self-intersection repairs and bridge tabs (one item per tab)', () => {
    const bowtie: PolylineEntity = {
      ...rect(0, 0, 1, 1),
      vertices: [
        { x: 180, y: 0 },
        { x: 220, y: 40 },
        { x: 220, y: 0 },
        { x: 180, y: 40 },
      ],
    };
    const res = prepareAiForLaser(docWith([rect(0, 0, 60, 60), rect(30, 0, 60, 60), bowtie]), getAiLaserPreset('auto'));
    const merge = res.preview.changes.filter((c) => c.sub === 'merge');
    expect(merge).toHaveLength(1);
    expect(merge[0].bbox.minX).toBeCloseTo(0, 1);
    expect(merge[0].bbox.maxX).toBeCloseTo(90, 1);
    const selfX = res.preview.changes.filter((c) => c.sub === 'self-x');
    expect(selfX).toHaveLength(1);
    expect(inside(selfX[0], 179, -1, 221, 41)).toBe(true);
    expect(res.preview.changeCounts.repaired).toBe(2);

    const stencil = docWith([rect(0, 0, 100, 100), rect(15, 15, 70, 70), rect(35, 35, 30, 30)]);
    const bridged = prepareAiForLaser(stencil, { ...getAiLaserPreset('auto'), floatingIslands: 'bridge', bridgeCount: 2, bridgeWidthMm: 3 });
    const tabs = bridged.preview.changes.filter((c) => c.kind === 'bridge');
    expect(tabs).toHaveLength(bridged.preview.bridgePoints.length);
    expect(bridged.preview.changeCounts.bridge).toBe(2);
    // User-test R4: the bridged outlines themselves are NOT painted (on a floor plan that was most of the drawing) —
    // the tabs are the change, located one per tab.
    expect(bridged.preview.after.filter((p) => p.chg === 'bridge')).toHaveLength(0);
  });

  it('keeps the merge spot when the merged contour is later rebuilt by stencil bridging', () => {
    // Plaque with a cut-out hole drawn as two overlapping rectangles (merged), holding a floating island (bridged).
    const doc = docWith([rect(0, 0, 100, 100), rect(15, 15, 40, 70), rect(45, 20, 40, 60), rect(20, 40, 20, 20)]);
    const res = prepareAiForLaser(doc, { ...getAiLaserPreset('auto'), floatingIslands: 'bridge', bridgeCount: 2, bridgeWidthMm: 3 });
    expect(res.stats.mergedOverlapGroups).toBe(1);
    expect(res.stats.islandsBridged).toBe(1);
    const merge = res.preview.changes.filter((c) => c.sub === 'merge');
    expect(merge).toHaveLength(1);
    expect(merge[0].bbox.minX).toBeCloseTo(15, 0);
    expect(merge[0].bbox.maxX).toBeCloseTo(85, 0);
    const mergeNote = res.notes.findIndex((n) => /Merged/.test(n));
    expect(res.noteLinks[mergeNote]).toEqual({ kind: 'repaired', subs: ['merge'] });
  });

  it('marks remaining problems as warnings and leaves an already-clean file with zero changes', () => {
    const stencil = docWith([rect(0, 0, 100, 100), rect(15, 15, 70, 70), rect(35, 35, 30, 30)]);
    const warn = prepareAiForLaser(stencil, { ...getAiLaserPreset('auto'), floatingIslands: 'warn' });
    const islands = warn.preview.changes.filter((c) => c.kind === 'warning' && c.sub === 'island');
    expect(islands).toHaveLength(1);
    expect(inside(islands[0], 34, 34, 66, 66)).toBe(true);
    expect(warn.preview.changeCounts.warning).toBeGreaterThanOrEqual(1);

    const openOut = prepareAiForLaser(docWith([line(0, 0, 50, 0)]), {
      ...getAiLaserPreset('auto'),
      openOutsideAction: 'keep-cut',
    });
    const openWarn = openOut.preview.changes.filter((c) => c.sub === 'open');
    expect(openWarn).toHaveLength(1);
    expect(openOut.preview.after[0].chg).toBe('warning');

    const clean = prepareAiForLaser(docWith([rect(0, 0, 50, 50), rect(10, 10, 10, 10)]), {
      ...getAiLaserPreset('auto'),
      curveMode: 'exact',
    });
    expect(clean.preview.changes).toHaveLength(0);
    expect(Object.values(clean.preview.changeCounts).every((n) => n === 0)).toBe(true);
  });

  it('keeps the join spot when the joined contour is then closed by the micro-gap step (council R1)', () => {
    // Loose segments that join into a NEARLY closed square (0.15 mm gap) — the common .ai case.
    const loose = [line(60, 10, 80, 10), line(80, 10, 80, 30), line(80, 30, 60, 30), line(60, 30, 60, 10.15)];
    const res = prepareAiForLaser(docWith([rect(0, 0, 100, 80), ...loose]), getAiLaserPreset('auto'));
    const joinIdx = res.notes.findIndex((n) => /Joined/i.test(n));
    const gapIdx = res.notes.findIndex((n) => /micro-gap/i.test(n));
    expect(joinIdx).toBeGreaterThanOrEqual(0);
    expect(gapIdx).toBeGreaterThanOrEqual(0);
    const subsOf = (i: number) => res.noteLinks[i]!.subs as string[];
    const joinSpots = res.preview.changes.filter((c) => subsOf(joinIdx).includes(c.sub));
    const gapSpots = res.preview.changes.filter((c) => subsOf(gapIdx).includes(c.sub));
    // Both summary lines stay clickable and point at the square.
    expect(joinSpots.length).toBeGreaterThanOrEqual(1);
    expect(gapSpots).toHaveLength(1);
    expect(joinSpots.every((c) => inside(c, 59, 9, 81, 31))).toBe(true);
    expect(inside(gapSpots[0], 59, 9, 61, 11)).toBe(true);
  });

  it('does not report a slightly offset double-cut segment as a join (council R2)', () => {
    const square = [line(0, 0, 50, 0), line(50, 0, 50, 30), line(50, 30, 0, 30), line(0, 30, 0, 0)];
    const doubleCut = line(0, 0.02, 50, 0.02);
    const res = prepareAiForLaser(docWith([...square, doubleCut]), getAiLaserPreset('auto'));
    const joins = res.preview.changes.filter((c) => c.sub === 'join');
    expect(joins).toHaveLength(1);
    expect(res.preview.changeCounts.closed).toBe(1);
    // The join spot sits on the outline (a junction vertex), not in the empty middle of the contour.
    const j = joins[0];
    const onEdge = Math.min(Math.abs(j.at.x), Math.abs(j.at.x - 50), Math.abs(j.at.y), Math.abs(j.at.y - 30)) < 0.1;
    expect(onEdge).toBe(true);
  });

  it('only marks contours that join 2+ originals, not a line re-assembled from its own overlap (council R3)', () => {
    // Group A: a line with an overlapping piece of itself (no real join). Group B: two touching lines (a real join).
    const doc = docWith([line(0, 0, 20, 0), line(5, 0, 15, 0), line(100, 0, 110, 0), line(110, 0, 120, 0)]);
    const res = prepareAiForLaser(doc, { ...getAiLaserPreset('auto'), openOutsideAction: 'score' });
    expect(res.stats.joinedSegments).toBe(2);
    const joins = res.preview.changes.filter((c) => c.sub === 'join');
    expect(joins).toHaveLength(1);
    expect(joins[0].at.x).toBeGreaterThanOrEqual(99);
  });

  it('does not mark a split + re-chained stray line as joined (council R3, Opus repros)', () => {
    const square = [line(200, 0, 220, 0), line(220, 0, 220, 20), line(220, 20, 200, 20), line(200, 20, 200, 0)];
    const a = prepareAiForLaser(docWith([rect(-10, -10, 300, 100), line(0, 50, 100, 50), line(20, 50, 60, 50), ...square]), getAiLaserPreset('auto'));
    const joinsA = a.preview.changes.filter((c) => c.sub === 'join');
    expect(joinsA).toHaveLength(1);
    expect(joinsA.every((c) => c.at.x >= 199)).toBe(true);
    const openPl: PolylineEntity = { ...rect(0, 0, 1, 1), closed: false, vertices: [{ x: 0, y: 70 }, { x: 50, y: 70 }, { x: 100, y: 70 }] };
    const b = prepareAiForLaser(docWith([rect(-10, -10, 300, 100), openPl, line(20, 70, 30, 70), ...square]), getAiLaserPreset('auto'));
    const joinsB = b.preview.changes.filter((c) => c.sub === 'join');
    expect(joinsB).toHaveLength(1);
    expect(joinsB.every((c) => Math.abs(c.at.y - 70) > 1)).toBe(true);
  });

  it('anchors needs-attention and bridge spots on the exact place, not the whole contour (user-test R3)', () => {
    // Self-intersection left in place: the spot is the crossing (18, 6), not the contour's centre (15, 5).
    const bow: PolylineEntity = { ...rect(0, 0, 1, 1), vertices: [{ x: 0, y: 0 }, { x: 30, y: 10 }, { x: 30, y: 0 }, { x: 10, y: 10 }] };
    const res = prepareAiForLaser(docWith([bow]), { ...getAiLaserPreset('auto'), repairSelfIntersections: false, curveMode: 'exact' });
    const sx = res.preview.changes.find((c) => c.sub === 'self-x-left');
    expect(sx).toBeDefined();
    expect(sx!.at.x).toBeCloseTo(18, 1);
    expect(sx!.at.y).toBeCloseTo(6, 1);
    expect(sx!.bbox.maxX - sx!.bbox.minX).toBeLessThan(10);
    // Bridge tabs: the zoom box hugs the tab (never a big square around it).
    const isl = prepareAiForLaser(docWith([rect(0, 0, 100, 100), rect(10, 10, 80, 80), rect(40, 40, 20, 20)]), {
      ...getAiLaserPreset('auto'),
      floatingIslands: 'bridge',
      bridgeCount: 2,
      bridgeWidthMm: 2,
    });
    const tabs = isl.preview.changes.filter((c) => c.kind === 'bridge');
    expect(tabs.length).toBeGreaterThanOrEqual(1);
    for (const t of tabs) expect(Math.min(t.bbox.maxX - t.bbox.minX, t.bbox.maxY - t.bbox.minY)).toBeLessThanOrEqual(6.01);
  });

  it('anchors the join spot of an open chain on a real junction, not a free end (council R4)', () => {
    const chain = [line(0, 0, 50, 0), line(50, 0, 50, 40), line(50, 40, 100, 40)];
    const res = prepareAiForLaser(docWith([rect(-10, -10, 130, 70), ...chain]), getAiLaserPreset('auto'));
    const joins = res.preview.changes.filter((c) => c.sub === 'join');
    expect(joins).toHaveLength(1);
    const j = joins[0];
    const atJunction = [{ x: 50, y: 0 }, { x: 50, y: 40 }].some((p) => Math.hypot(j.at.x - p.x, j.at.y - p.y) < 0.2);
    expect(atJunction).toBe(true);
    // Local zoom box around the junction (not the whole chain).
    expect(j.bbox.maxX - j.bbox.minX).toBeLessThan(60);
  });

  it('anchors a room join where two pieces met, not on a corner a stray stem merely touches (council R5)', () => {
    // Room = one open polyline (corner (0,0) is an interior vertex) + one closing line; a stray stem ends on (0,0).
    const roomPl: PolylineEntity = { ...rect(0, 0, 1, 1), closed: false, vertices: [{ x: 100, y: 60 }, { x: 0, y: 60 }, { x: 0, y: 0 }, { x: 100, y: 0 }] };
    const res = prepareAiForLaser(docWith([roomPl, line(100, 0, 100, 60), line(0, 0, -30, -30)]), getAiLaserPreset('auto'));
    const joins = res.preview.changes.filter((c) => c.sub === 'join');
    expect(joins).toHaveLength(1);
    const real = [{ x: 100, y: 0 }, { x: 100, y: 60 }];
    expect(real.some((p) => Math.hypot(joins[0].at.x - p.x, joins[0].at.y - p.y) < 0.2)).toBe(true);
    expect(joins[0].bbox.maxX - joins[0].bbox.minX).toBeLessThan(40);
  });

  it('holds the size limit for analytic primitives too (council R5)', () => {
    const circle: CadEntity = { ...line(0, 0, 1, 1), type: 'circle', center: { x: 12.345, y: 67.891 }, radius: 25.5 } as unknown as CadEntity;
    const ln = line(0.123, 4.567, 89.012, 34.567);
    // Open polylines need no closing "Z": a path that fits exactly is kept; a closed one needs room for the Z.
    const openPl: PolylineEntity = { ...rect(0, 0, 10, 10), closed: false };
    const openD = entityToPreviewD(openPl, 0.08);
    expect(entityToPreviewD(openPl, 0.08, openD.length)).toBe(openD);
    const closedPl = rect(0, 0, 10, 10);
    const closedD = entityToPreviewD(closedPl, 0.08);
    expect(closedD.endsWith('Z')).toBe(true);
    expect(entityToPreviewD(closedPl, 0.08, closedD.length)).toBe(closedD);
    expect(entityToPreviewD(closedPl, 0.08, closedD.length - 1)).toBe('');
    for (const e of [circle, ln]) {
      const full = entityToPreviewD(e, 0.08);
      expect(full.length).toBeGreaterThan(10);
      expect(entityToPreviewD(e, 0.08, full.length)).toBe(full);
      expect(entityToPreviewD(e, 0.08, full.length - 1)).toBe('');
    }
  });

  it('stops serialising a dense spline outline at the size limit (council R4)', () => {
    // Few control points, but a large sampled outline: the limit must hold inside the serialiser.
    const spline: CadEntity = {
      id: createId(),
      type: 'spline',
      layer: 'Art',
      color: '#e6edf3',
      linetype: 'CONTINUOUS',
      lineweight: 0.1,
      ltscale: 1,
      visible: true,
      closed: false,
      mode: 'fit',
      points: Array.from({ length: 200 }, (_, i) => ({ x: i * 0.4, y: i % 2 === 0 ? 0 : 30 })),
    };
    const full = entityToPreviewD(spline, 0.08);
    expect(full.length).toBeGreaterThan(5000);
    expect(entityToPreviewD(spline, 0.08, 5000)).toBe('');
    expect(entityToPreviewD(spline, 0.08, full.length)).toBe(full);
    // Polylines with bulges obey the same hard limit.
    const wavy: PolylineEntity = { ...rect(0, 0, 1, 1), vertices: Array.from({ length: 300 }, (_, i) => ({ x: i, y: i % 2, bulge: 2 })) };
    const fullW = entityToPreviewD(wavy, 0.08);
    expect(entityToPreviewD(wavy, 0.08, Math.floor(fullW.length / 2))).toBe('');
  });

  it('locates a narrowed stencil bridge as a "needs attention" spot (council R2)', () => {
    const needle: PolylineEntity = {
      ...rect(0, 0, 10, 10),
      vertices: [
        { x: 18, y: 0 },
        { x: 17.3, y: 0.2 },
        { x: 16.6, y: 0 },
        { x: 17.3, y: -0.2 },
      ],
    };
    const res = prepareAiForLaser(docWith([rect(-40, -40, 80, 80), rect(-30, -30, 60, 60), needle]), {
      ...getAiLaserPreset('exact-curves'),
      floatingIslands: 'bridge',
      bridgeCount: 1,
      bridgeWidthMm: 2.0,
    });
    expect(res.warnings.some((w) => /narrowed below requested/i.test(w))).toBe(true);
    const narrow = res.preview.changes.filter((c) => c.sub === 'narrow-bridge');
    expect(narrow).toHaveLength(1);
    expect(narrow[0].kind).toBe('warning');
    expect(inside(narrow[0], 10, -10, 31, 10)).toBe(true);
    // Small zoom box right at the neck (not the whole island).
    expect(narrow[0].bbox.maxX - narrow[0].bbox.minX).toBeLessThanOrEqual(12.01);
    expect(res.preview.changeCounts.warning).toBeGreaterThanOrEqual(1);
  });

  it('never serialises a removed outline that cannot fit the size budget (council R2)', () => {
    // A very dense duplicated contour (estimate > budget) followed by small duplicates.
    // Well above the budget (≥ 28 chars per vertex), so the outline cannot be kept.
    const n = Math.ceil(AI_LASER_MAX_REMOVED_D_CHARS / 28) + 50;
    const dense: PolylineEntity = {
      ...rect(0, 0, 1, 1),
      vertices: Array.from({ length: n }, (_, i) => {
        const a = (i / n) * Math.PI * 2;
        return { x: 300 + 200 * Math.cos(a), y: 300 + 200 * Math.sin(a) };
      }),
    };
    const res = prepareAiForLaser(docWith([dense, { ...dense, id: createId() }, rect(0, 0, 10, 10), rect(0, 0, 10, 10)]), {
      ...getAiLaserPreset('auto'),
      curveMode: 'exact',
    });
    const removed = res.preview.changes.filter((c) => c.kind === 'removed');
    expect(removed).toHaveLength(2);
    const big = removed.find((c) => c.bbox.maxX - c.bbox.minX > 300)!;
    const small = removed.find((c) => c.bbox.maxX - c.bbox.minX < 20)!;
    expect(big.d).toBeUndefined();
    expect(small.d).toMatch(/^M/);
    const total = removed.reduce((acc, c) => acc + (c.d?.length ?? 0), 0);
    expect(total).toBeLessThanOrEqual(AI_LASER_MAX_REMOVED_D_CHARS);
  }, 60_000);

  it('caps the size of a removed bulged outline inside the serialiser (council R3)', () => {
    // 4 000 strongly bulged edges (3 arcs each) serialise to ~700 k chars while the quick estimate says ~250 k,
    // so the estimate gate lets it through and the serialiser itself must stop at the budget.
    const n = 4000;
    const wavy: PolylineEntity = {
      ...rect(0, 0, 1, 1),
      vertices: Array.from({ length: n }, (_, i) => {
        const a = (i / n) * Math.PI * 2;
        return { x: 300 + 200 * Math.cos(a), y: 300 + 200 * Math.sin(a), bulge: 2 };
      }),
    };
    const res = prepareAiForLaser(docWith([wavy, { ...wavy, id: createId() }, rect(0, 0, 10, 10), rect(0, 0, 10, 10)]), {
      ...getAiLaserPreset('auto'),
      curveMode: 'exact',
    });
    const removed = res.preview.changes.filter((c) => c.kind === 'removed');
    const total = removed.reduce((acc, c) => acc + (c.d?.length ?? 0), 0);
    expect(total).toBeLessThanOrEqual(AI_LASER_MAX_REMOVED_D_CHARS);
    expect(removed.find((c) => c.bbox.maxX - c.bbox.minX > 300)?.d).toBeUndefined();
    expect(removed.some((c) => c.bbox.maxX - c.bbox.minX < 20 && c.d)).toBe(true);
  }, 60_000);

  it('caps per reason, so a busy reason never crowds out another line of the same kind', () => {
    const n = AI_LASER_MAX_CHANGES_PER_SUB + 30;
    const entities: CadEntity[] = [rect(-20, -20, 600, 200)];
    for (let i = 0; i < n; i++) {
      // Nearly closed small squares → one micro-gap ("closed:gap") each.
      const x = (i % 40) * 12;
      const y = Math.floor(i / 40) * 12;
      entities.push({
        ...rect(x, y, 8, 8),
        closed: false,
        vertices: [
          { x, y },
          { x: x + 8, y },
          { x: x + 8, y: y + 8 },
          { x, y: y + 8 },
          { x, y: y + 0.2 },
        ],
      } as PolylineEntity);
    }
    // One extra contour built from loose segments → a "closed:join" item of the same kind.
    entities.push(line(500, 150, 540, 150), line(540, 150, 540, 170), line(540, 170, 500, 170), line(500, 170, 500, 150));
    const res = prepareAiForLaser(docWith(entities), { ...getAiLaserPreset('auto'), curveMode: 'exact' });
    const gaps = res.preview.changes.filter((c) => c.sub === 'gap');
    const joins = res.preview.changes.filter((c) => c.sub === 'join');
    expect(gaps).toHaveLength(AI_LASER_MAX_CHANGES_PER_SUB);
    expect(joins.length).toBeGreaterThanOrEqual(1);
    expect(res.preview.cappedChanges).toContain('closed:gap');
    expect(res.preview.cappedChanges).not.toContain('closed:join');
    expect(res.preview.changeCounts.closed).toBeGreaterThanOrEqual(n + 1);
  });

  it('caps stored items per kind + reason on huge files while keeping exact counts', () => {
    const n = AI_LASER_MAX_CHANGES_PER_SUB + 60;
    const entities: CadEntity[] = [];
    for (let i = 0; i < n; i++) {
      const x = (i % 40) * 12;
      const y = Math.floor(i / 40) * 12;
      entities.push(rect(x, y, 8, 8), rect(x, y, 8, 8));
    }
    const res = prepareAiForLaser(docWith(entities), { ...getAiLaserPreset('auto'), curveMode: 'exact' });
    expect(res.stats.duplicatesRemoved).toBe(n);
    expect(res.preview.changeCounts.removed).toBe(n);
    const removed = res.preview.changes.filter((c) => c.kind === 'removed');
    expect(removed).toHaveLength(AI_LASER_MAX_CHANGES_PER_SUB);
    expect(removed.filter((c) => c.d).length).toBe(AI_LASER_MAX_REMOVED_PATHS);
    expect(res.preview.cappedChanges).toEqual(['removed:duplicate']);
  });
});
