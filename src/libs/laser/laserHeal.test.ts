import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, type CadDocument, type CadEntity, type CircleEntity, type PolylineEntity } from '@core/index';
import { applyAiLaserToDocument, getAiLaserPreset, prepareAiForLaser, type AiLaserOptions } from './aiToLaser';
import {
  applyLaserHealPlan,
  createLaserHealPlan,
  isLaserHealAllOn,
  laserHealFindings,
  laserHealRepaired,
  laserHealRecommended,
  LASER_HEAL_RULE_IDS,
  resetLaserHealValues,
  setLaserHealKerf,
  setLaserHealRuleOn,
  setLaserHealValue,
  syncLaserHealPlanToOptions,
} from './laserHeal';
import { closedDustRings, createParityIndex, detectStraightSlit, findDustItems, healPolygonNotchesAndCorners, insideByParity } from './laserHealGeometry';

// Synthetic fixtures only (no customer artwork).
const base = { color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true } as const;
function poly(pts: Array<[number, number]>, closed = true, layer = 'Art'): PolylineEntity {
  return { id: createId(), type: 'polyline', layer, ...base, closed, vertices: pts.map(([x, y]) => ({ x, y })) };
}
const rect = (x: number, y: number, w: number, h: number) =>
  poly([
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ]);
function line(x1: number, y1: number, x2: number, y2: number): CadEntity {
  return { id: createId(), type: 'line', layer: 'Art', ...base, p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } };
}
function circle(x: number, y: number, r: number): CircleEntity {
  return { id: createId(), type: 'circle', layer: 'Art', ...base, center: { x, y }, radius: r };
}
function docWith(entities: CadEntity[]): CadDocument {
  const doc = createBlankDocument('Heal', 'mm');
  doc.layers.push({ name: 'Art', color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
  doc.entities = entities;
  return doc;
}
/** Only the Laser-Heal rule under test on; everything else as in the Auto preset. */
function opts(patch: Partial<AiLaserOptions>): AiLaserOptions {
  return { ...getAiLaserPreset('auto'), ...patch };
}
const plate = () => rect(0, 0, 100, 60);

const runMark = (mark: CadEntity, outputFormat: AiLaserOptions['outputFormat'] = 'dxf-r12', hole: CadEntity = rect(40, 15, 20, 30)) => {
  const d = docWith([plate(), hole, { ...mark, layer: 'Logo' }]);
  d.layers.push({ ...d.layers[d.layers.length - 1], name: 'Logo' });
  return prepareAiForLaser(d, opts({ laserHeal: true, layerRoles: { Art: 'cut', Logo: 'engrave' }, outputFormat }));
};

describe('Laser Studio checks engraving independently of the plan and CUT crossings', () => {
  for (const laserHeal of [false, true]) {
    it(`checks the same engraving without moving paths (laserHeal=${laserHeal})`, () => {
      for (const [x1, x2, check] of [[32, 72, 'risk'], [45, 55, 'risk'], [32, 40, 'risk'], [12, 28, 'clear']] as const) {
        const d = docWith([plate(), rect(40, 15, 20, 30), { ...line(x1, 25, x2, 25), layer: 'Logo' }]);
        d.layers.push({ ...d.layers[d.layers.length - 1], name: 'Logo' });
        const r = prepareAiForLaser(d, opts({ laserHeal, layerRoles: { Art: 'cut', Logo: 'engrave' } }));
        expect(r.engravingCheck).toBe(check);
        expect(r.ready).toBe(check === 'clear');
        expect(Boolean(r.engravingSpot)).toBe(check === 'risk');
        expect(r.stats.crossingsAfter).toBe(0);
        expect(r.cutEntities).toHaveLength(2);
        expect(r.engraveEntities).toHaveLength(1);
        expect(r.engraveEntities[0]).toMatchObject({ type: 'line', p1: { x: x1, y: 25 }, p2: { x: x2, y: 25 } });
      }
    });
  }
  for (const fmt of ['dxf-r12', 'dxf-r2000', 'svg'] as const) {
    it(`keeps paths but withholds readiness for engraving across or within a window (${fmt})`, () => {
      for (const mark of [line(32, 30, 72, 30), line(45, 28, 55, 28), line(30, 32, 40, 32), line(40, 22, 40, 35)]) {
        const r = runMark(mark, fmt);
        expect(r.stats.crossingsAfter).toBe(0);
        expect(r.ready).toBe(false);
        expect(r.engravingCheck).toBe('risk');
        expect(r.engravingSpot?.kind).toBe('warning');
        expect(r.engravingSpot?.at.x).toBeGreaterThanOrEqual(40);
        expect(r.engravingSpot?.at.x).toBeLessThanOrEqual(60);
        expect(r.warnings.join(' ')).toMatch(/engraving/i);
        expect(r.cutEntities).toHaveLength(2);
        expect(r.engraveEntities).toHaveLength(1);
      }
    });
    it(`accepts an engraving clear of the window (${fmt})`, () => {
      const r = runMark(line(12, 21, 28, 21), fmt);
      expect(r.ready).toBe(true);
      expect(r.engravingCheck).toBe('clear');
      expect(r.engravingSpot).toBeUndefined();
    });
  }
  it('withholds readiness if the engraving is too close to a sampled curve to tell', () => {
    const r = runMark(line(25, 40.001, 75, 40.001), 'dxf-r12', circle(50, 30, 10));
    expect(r.engravingCheck).toBe('unchecked');
    expect(r.ready).toBe(false);
    expect(r.warnings.join(' ')).toMatch(/could not verify/i);
  });
  it('checks curved edges and the closing edge of a closed engraving', () => {
    expect(runMark(line(22, 39.999, 83, 39.999), 'svg', circle(50, 30, 10)).ready).toBe(false);
    expect(runMark(poly([[30, 30], [30, 55], [70, 55], [70, 30]])).ready).toBe(false);
    expect(runMark(circle(50, 30, 3)).ready).toBe(false);
  });
});

describe('Laser-Heal plan (kerf-based recommendations)', () => {
  it('derives recommendations from the kerf and equals the Auto preset at 0.15 mm', () => {
    const r = laserHealRecommended(0.15);
    expect(r).toEqual({ dust: 0.3, gaps: 0.5, microHoles: 0.45, duplicates: 0, corners: 0.3, smooth: 0.03, slits: 0.3, bridges: 2 });
    const auto = getAiLaserPreset('auto');
    expect(r.gaps).toBe(auto.closeMicroGapMm);
    expect(r.smooth).toBe(auto.curveToleranceMm);
    expect(r.bridges).toBe(auto.bridgeWidthMm);
    expect(laserHealRecommended(0.3)).toMatchObject({ dust: 0.6, gaps: 1, microHoles: 0.9, slits: 0.6, bridges: 3.5 });
    // Kerf is clamped to the supported range.
    expect(createLaserHealPlan(9).kerfMm).toBe(0.5);
    expect(createLaserHealPlan(Number.NaN).kerfMm).toBe(0.15);
  });

  it('keeps typed values when the kerf changes, and resets them on request', () => {
    let plan = createLaserHealPlan();
    expect(isLaserHealAllOn(plan)).toBe(true);
    plan = setLaserHealValue(plan, 'dust', 0.8);
    plan = setLaserHealKerf(plan, 0.2);
    expect(plan.values.dust).toBe(0.8);
    expect(plan.values.microHoles).toBe(0.6);
    // Typing the recommendation again clears the "edited" mark.
    plan = setLaserHealValue(plan, 'gaps', laserHealRecommended(0.2).gaps);
    expect(plan.edited.gaps).toBeUndefined();
    // Out-of-range values are clamped; NaN is ignored.
    expect(setLaserHealValue(plan, 'smooth', 9).values.smooth).toBe(0.25);
    expect(setLaserHealValue(plan, 'smooth', Number.NaN)).toBe(plan);
    plan = resetLaserHealValues(plan);
    expect(plan.values.dust).toBe(0.4);
    expect(plan.edited).toEqual({});
  });

  it('maps every rule to engine options, and the all-on analysis ignores the ticks', () => {
    const plan = LASER_HEAL_RULE_IDS.reduce((p, id) => setLaserHealRuleOn(p, id, false), createLaserHealPlan());
    const off = applyLaserHealPlan(getAiLaserPreset('auto'), plan);
    expect(off).toMatchObject({
      healDustMm: 0,
      closeMicroGapMm: 0,
      healMicroHoleMm: 0,
      removeDuplicates: false,
      mergeOverlappingCuts: 'off',
      healNotchMm: 0,
      healCornerFlatMm: 0,
      curveMode: 'exact',
      healThinSlitMm: 0,
      floatingIslands: 'warn',
    });
    const all = applyLaserHealPlan(getAiLaserPreset('auto'), plan, true);
    expect(all).toMatchObject({
      healDustMm: 0.3,
      closeMicroGapMm: 0.5,
      healMicroHoleMm: 0.45,
      removeDuplicates: true,
      mergeOverlappingCuts: 'all-cut',
      healNotchMm: 0.3,
      healCornerFlatMm: 0.15,
      curveMode: 'fit-arcs',
      curveToleranceMm: 0.03,
      healThinSlitMm: 0.3,
      floatingIslands: 'bridge',
      bridgeWidthMm: 2,
    });
  });

  it('follows a preset: ticks and preset values for the engine-mapped rules', () => {
    const plan = syncLaserHealPlanToOptions(createLaserHealPlan(), getAiLaserPreset('exact-curves'));
    expect(plan.on).toMatchObject({ smooth: false, duplicates: false, bridges: false, gaps: true, dust: true });
    expect(plan.values.smooth).toBe(0.02);
    expect(plan.edited.smooth).toBe(true);
  });
});

describe('Laser-Heal geometry rules (L1)', () => {
  it('dust: isolated tiny groups go, a chain of tiny segments that forms a big path stays', () => {
    const items = [
      { bbox: { minX: 0, minY: 0, maxX: 0.1, maxY: 0.1 }, ends: { start: { x: 0, y: 0 }, end: { x: 0.1, y: 0.1 } } },
      // A 20-segment chain of 0.1 mm pieces (2 mm long): never dust.
      ...Array.from({ length: 20 }, (_, i) => ({
        bbox: { minX: 10 + i * 0.1, minY: 0, maxX: 10.1 + i * 0.1, maxY: 0 },
        ends: { start: { x: 10 + i * 0.1, y: 0 }, end: { x: 10.1 + i * 0.1, y: 0 } },
      })),
      { bbox: { minX: 50, minY: 50, maxX: 50.2, maxY: 50.1 }, ends: null },
      { bbox: null, ends: null },
    ];
    expect(findDustItems(items, 0.3, 0.15)).toEqual([0, 21]);
    expect(findDustItems(items, 0, 0.15)).toEqual([]);
  });

  it('notches: a V notch and a square notch on a straight edge are flattened, a curve is not', () => {
    const vNotch = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10.1, y: -0.15 },
      { x: 10.2, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 10 },
      { x: 0, y: 10 },
    ];
    const h = healPolygonNotchesAndCorners(vNotch, 0.3, 0);
    expect(h.notchSpots).toHaveLength(1);
    expect(h.pts).toHaveLength(6);
    expect(h.pts.some((p) => p.y < 0)).toBe(false);
    const square = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 0.2 },
      { x: 10.3, y: 0.2 },
      { x: 10.3, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 10 },
      { x: 0, y: 10 },
    ];
    expect(healPolygonNotchesAndCorners(square, 0.3, 0).notchSpots).toHaveLength(1);
    // A notch deeper than the value stays.
    expect(healPolygonNotchesAndCorners(square, 0.15, 0).notchSpots).toHaveLength(0);
    // A polygonised circle (r = 3, 0.5 mm edges) has no notches.
    const n = Math.ceil((2 * Math.PI * 3) / 0.5);
    const ring = Array.from({ length: n }, (_, i) => ({ x: 3 * Math.cos((i / n) * 2 * Math.PI), y: 3 * Math.sin((i / n) * 2 * Math.PI) }));
    expect(healPolygonNotchesAndCorners(ring, 0.3, 0.15).notchSpots).toHaveLength(0);
    expect(healPolygonNotchesAndCorners(ring, 0.3, 0.15).cornerSpots).toHaveLength(0);
  });

  it('corners: a 10° tip gets a flat of the kerf width; a 90° corner is untouched', () => {
    const tip = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 0, y: 40 * Math.tan((10 * Math.PI) / 180) },
    ];
    const h = healPolygonNotchesAndCorners(tip, 0, 0.15);
    expect(h.cornerSpots).toEqual([{ x: 40, y: 0 }]);
    expect(h.pts).toHaveLength(4);
    const [p, q] = h.pts.slice(1, 3);
    expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeCloseTo(0.15, 6);
    const sq = healPolygonNotchesAndCorners(rect(0, 0, 10, 10).vertices, 0, 0.15);
    expect(sq.cornerSpots).toHaveLength(0);
  });

  it('slits: a thin bar and a round-ended slot are slits, a small circle and a wide bar are not', () => {
    const bar = rect(5, 5, 20, 0.2).vertices;
    const s = detectStraightSlit(bar, 0.3);
    expect(s).not.toBeNull();
    expect(s!.widthMm).toBeCloseTo(0.2, 6);
    expect(Math.hypot(s!.b.x - s!.a.x, s!.b.y - s!.a.y)).toBeCloseTo(19.8, 6);
    expect(s!.a.y).toBeCloseTo(5.1, 6);
    // Rotated 30°: same result, independent of orientation.
    const c = Math.cos(Math.PI / 6);
    const sn = Math.sin(Math.PI / 6);
    const rot = bar.map((p) => ({ x: p.x * c - p.y * sn, y: p.x * sn + p.y * c }));
    expect(detectStraightSlit(rot, 0.3)!.widthMm).toBeCloseTo(0.2, 6);
    // Stadium slot (dense round ends) — principal axis from area moments, not vertex density.
    const slot: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= 40; i++) slot.push({ x: 10 + 0.1 * Math.cos(-Math.PI / 2 + (i / 40) * Math.PI), y: 0.1 * Math.sin(-Math.PI / 2 + (i / 40) * Math.PI) });
    for (let i = 0; i <= 40; i++) slot.push({ x: 0.1 * Math.cos(Math.PI / 2 + (i / 40) * Math.PI), y: 0.1 * Math.sin(Math.PI / 2 + (i / 40) * Math.PI) });
    expect(detectStraightSlit(slot, 0.3)!.widthMm).toBeCloseTo(0.2, 3);
    const n = 64;
    const smallCircle = Array.from({ length: n }, (_, i) => ({ x: 0.1 * Math.cos((i / n) * 2 * Math.PI), y: 0.1 * Math.sin((i / n) * 2 * Math.PI) }));
    expect(detectStraightSlit(smallCircle, 0.3)).toBeNull();
    expect(detectStraightSlit(rect(0, 0, 20, 2).vertices, 0.3)).toBeNull();
  });
});

describe('Laser-Heal in prepareAiForLaser (deterministic, one rule at a time)', () => {
  it('dust: removes isolated specks and micro-strokes, keeps real paths, and links the note to the spots', () => {
    const doc = docWith([plate(), line(50, 30, 50.1, 30.05), circle(150, 30, 0.05), line(10, 30, 40, 30)]);
    const off = prepareAiForLaser(doc, opts({}));
    expect(off.stats.dustRemoved).toBe(0);
    const res = prepareAiForLaser(doc, opts({ healDustMm: 0.3 }));
    expect(res.stats.dustRemoved).toBe(2);
    expect(res.preview.changes.filter((c) => c.sub === 'dust')).toHaveLength(2);
    const i = res.notes.findIndex((n) => n.includes('dust'));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(res.noteLinks[i]).toEqual({ kind: 'removed', subs: ['dust'] });
    // The 30 mm detail line is still there (routed to SCORE by the Auto preset).
    expect(res.stats.scoreCount).toBe(1);
    // Determinism: same input → same output.
    const again = prepareAiForLaser(doc, opts({ healDustMm: 0.3 }));
    expect(again.stats).toEqual(res.stats);
  });

  it('a doubled outline is one wall: its hole is not a floating island, before or after (UX test R2)', () => {
    const doc = docWith([plate(), plate(), circle(70, 30, 5)]);
    const res = prepareAiForLaser(doc, opts({ laserHeal: true }));
    expect(res.stats.floatingIslandsBefore).toBe(0);
    expect(res.stats.floatingIslandsAfter).toBe(0);
    expect(res.stats.islandsBridged).toBe(0);
    expect(res.stats.duplicatesRemoved + res.stats.mergedOverlapGroups).toBeGreaterThan(0);
    // With the duplicates rule off the copy stays, but the hole still gets no bridges.
    const kept = prepareAiForLaser(doc, opts({ laserHeal: true, removeDuplicates: false, mergeOverlappingCuts: 'off' }));
    expect(kept.stats.floatingIslandsBefore).toBe(0);
    expect(kept.stats.floatingIslandsAfter).toBe(0);
    expect(kept.stats.islandsBridged).toBe(0);
    // A real island (a part inside a hole) is still found.
    const real = prepareAiForLaser(docWith([plate(), plate(), rect(20, 10, 40, 40), rect(30, 20, 10, 10)]), opts({ laserHeal: true }));
    expect(real.stats.floatingIslandsBefore).toBe(1);
    // Core (no Laser-Heal plan) keeps the plain count, exactly as before (director, bank-f-002-05).
    expect(prepareAiForLaser(doc, opts({})).stats.floatingIslandsBefore).toBe(1);
  });

  it('dust leaves a tiny hole inside a part to the micro-hole rule, so the plan matches what Apply does (council R1)', () => {
    const doc = docWith([plate(), circle(70, 30, 0.1)]);
    // Dust alone: a hole in a part is not dust.
    const dustOnly = prepareAiForLaser(doc, opts({ healDustMm: 0.3 }));
    expect(dustOnly.stats.dustRemoved).toBe(0);
    expect(dustOnly.stats.cutCount).toBe(2);
    // Micro-holes on: it goes, counted there.
    const both = prepareAiForLaser(doc, opts({ healDustMm: 0.3, healMicroHoleMm: 0.45 }));
    expect(both.stats.dustRemoved).toBe(0);
    expect(both.stats.microHolesRemoved).toBe(1);
    expect(both.stats.cutCount).toBe(1);
  });

  it('dust treats a tiny hole the same whether the plate is one entity or four LINEs (council R2)', () => {
    const arc = (cx: number, cy: number, r: number, a0: number, a1: number): CadEntity =>
      ({ id: createId(), type: 'arc', layer: 'Art', ...base, center: { x: cx, y: cy }, radius: r, startAngle: a0, endAngle: a1 }) as CadEntity;
    const linePlate = [line(0, 0, 100, 0), line(100, 0, 100, 60), line(100, 60, 0, 60), line(0, 60, 0, 0)];
    for (const hole of [[circle(70, 30, 0.1)], [arc(70, 30, 0.1, 0, Math.PI), arc(70, 30, 0.1, Math.PI, 2 * Math.PI)]]) {
      for (const plateParts of [[plate()], linePlate]) {
        const doc = docWith([...plateParts, ...hole]);
        // Dust on, micro-holes off (keep tiny holes): the hole stays.
        const keep = prepareAiForLaser(doc, opts({ healDustMm: 0.3 }));
        expect(keep.stats.dustRemoved).toBe(0);
        expect(keep.stats.cutCount).toBe(2);
        // Both on: it is counted once, as a micro-hole.
        const both = prepareAiForLaser(doc, opts({ healDustMm: 0.3, healMicroHoleMm: 0.45 }));
        expect(both.stats.dustRemoved).toBe(0);
        expect(both.stats.microHolesRemoved).toBe(1);
        expect(both.stats.cutCount).toBe(1);
      }
    }
    // A speck in the empty air of a big hole is dust, whatever the plate is drawn as (council R3).
    for (const plateParts of [[plate()], linePlate]) {
      const air = prepareAiForLaser(docWith([...plateParts, rect(10, 10, 80, 40), circle(50, 30, 0.1)]), opts({ healDustMm: 0.3 }));
      expect(air.stats.dustRemoved).toBe(1);
    }
    // A plate drawn twice (every edge doubled) is still one wall: its tiny hole stays a hole (council R3).
    const doubledPlate = prepareAiForLaser(docWith([...linePlate, ...linePlate.map((e) => ({ ...e, id: createId() }) as CadEntity), circle(70, 30, 0.1)]), opts({ healDustMm: 0.3 }));
    expect(doubledPlate.stats.dustRemoved).toBe(0);
    // A doubled micro-stroke inside the plate meets itself at both ends but encloses nothing: still dust.
    const doubled = prepareAiForLaser(docWith([...linePlate, line(50, 30, 50.1, 30.05), line(50.1, 30.05, 50, 30)]), opts({ healDustMm: 0.3 }));
    expect(doubled.stats.dustRemoved).toBe(2);
    // A speck beside one loose line, or outside the plate, is still dust.
    const beside = prepareAiForLaser(docWith([line(0, 0, 0, 60), circle(-5, 30, 0.1)]), opts({ healDustMm: 0.3 }));
    expect(beside.stats.dustRemoved).toBe(1);
    const outside = prepareAiForLaser(docWith([...linePlate, circle(150, 30, 0.1)]), opts({ healDustMm: 0.3 }));
    expect(outside.stats.dustRemoved).toBe(1);
  });

  it('an island the bridges cannot reach is counted once, as loose — never also as bridged (council R2)', () => {
    // Plate, a hole, four bars in the hole boxing in a small central island.
    const doc = docWith([rect(5, 5, 110, 70), rect(15, 15, 90, 50), rect(25, 20, 70, 5), rect(25, 55, 70, 5), rect(25, 26, 5, 28), rect(90, 26, 5, 28), rect(55, 37, 10, 6)]);
    const res = prepareAiForLaser(doc, opts({ floatingIslands: 'bridge' }));
    const s = res.stats;
    const f = laserHealFindings(res);
    const r = laserHealRepaired(res);
    expect(s.floatingIslandsBefore).toBe(5);
    expect(f.bridges).toBeLessThanOrEqual(5);
    expect(r.bridges + s.floatingIslandsAfter + s.islandsMovedToMark).toBe(f.bridges);
  });

  it('createParityIndex answers like insideByParity (deterministic grid of points)', () => {
    const shape = [
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 25, y: 30 }, { x: 25, y: 12 }, { x: 15, y: 12 }, { x: 15, y: 30 }, { x: 0, y: 30 }, { x: 0, y: 0 },
    ];
    const hole = [{ x: 30, y: 5 }, { x: 35, y: 5 }, { x: 35, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 5 }];
    const paths = [shape, hole];
    const edges: Array<[{ x: number; y: number }, { x: number; y: number }]> = [];
    for (const p of paths) for (let k = 0; k + 1 < p.length; k++) edges.push([p[k], p[k + 1]]);
    const inside = createParityIndex(edges);
    for (let x = -2.3; x < 43; x += 1.7) for (let y = -2.1; y < 33; y += 1.3) expect(inside({ x, y })).toBe(insideByParity({ x, y }, paths));
  });

  it('insideByParity needs an odd crossing count in all four directions', () => {
    const square = [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 0 }]];
    expect(insideByParity({ x: 5, y: 5 }, square)).toBe(true);
    expect(insideByParity({ x: 15, y: 5 }, square)).toBe(false);
    expect(insideByParity({ x: -5, y: 5 }, [[{ x: 0, y: 0 }, { x: 0, y: 10 }]])).toBe(false);
    const rings = closedDustRings(
      [
        { bbox: { minX: 0, minY: 0, maxX: 1, maxY: 1 }, ends: { start: { x: 0, y: 0 }, end: { x: 1, y: 1 } } },
        { bbox: { minX: 0, minY: 0, maxX: 1, maxY: 1 }, ends: { start: { x: 1, y: 1 }, end: { x: 0, y: 0 } } },
        { bbox: { minX: 5, minY: 5, maxX: 6, maxY: 6 }, ends: { start: { x: 5, y: 5 }, end: { x: 6, y: 6 } } },
        { bbox: { minX: 8, minY: 8, maxX: 9, maxY: 9 }, ends: null },
      ],
      [0, 1, 2, 3],
      0.01,
    );
    expect(rings).toEqual([[0, 1], [3]]);
  });

  it('micro-holes and slits drawn as separate lines/arcs, or with a micro-gap, are found like one entity (council R1)', () => {
    const arc = (cx: number, cy: number, r: number, a0: number, a1: number): CadEntity =>
      ({ id: createId(), type: 'arc', layer: 'Art', ...base, center: { x: cx, y: cy }, radius: r, startAngle: a0, endAngle: a1 }) as CadEntity;
    // Ø0.3 hole as two arcs, 0.35 mm square hole as 4 lines, 30 × 0.2 slit as 4 lines.
    const pieces = [
      plate(),
      arc(20, 20, 0.15, 0, Math.PI),
      arc(20, 20, 0.15, Math.PI, 2 * Math.PI),
      line(40, 20, 40.35, 20), line(40.35, 20, 40.35, 20.35), line(40.35, 20.35, 40, 20.35), line(40, 20.35, 40, 20),
      line(30, 40, 60, 40), line(60, 40, 60, 40.2), line(60, 40.2, 30, 40.2), line(30, 40.2, 30, 40),
    ];
    const res = prepareAiForLaser(docWith(pieces), opts({ healMicroHoleMm: 0.45, healThinSlitMm: 0.3 }));
    expect(res.stats.microHolesRemoved).toBe(2);
    expect(res.stats.slitsToScore).toBe(1);
    expect(res.stats.cutCount).toBe(1);
    // A slit with a 0.05 mm gap: closed by the gap rule, then moved to SCORE.
    const gapped = poly([[30, 40], [60, 40], [60, 40.2], [30, 40.2], [30, 40.05]], false);
    const g = prepareAiForLaser(docWith([plate(), gapped]), opts({ healThinSlitMm: 0.3 }));
    expect(g.stats.slitsToScore).toBe(1);
    expect(g.stats.cutCount).toBe(1);
    // A doubled slit counts once (after de-duplication).
    const slit = () => rect(30, 40, 30, 0.2);
    const d = prepareAiForLaser(docWith([plate(), slit(), slit()]), opts({ healThinSlitMm: 0.3 }));
    expect(d.stats.slitsToScore).toBe(1);
  });

  it('micro-holes: tiny holes and loose specks go, a real hole and a small real part stay', () => {
    const doc = docWith([plate(), circle(20, 20, 0.15), rect(40, 20, 0.3, 0.3), circle(70, 30, 5), circle(150, 30, 0.2), circle(160, 30, 1)]);
    const res = prepareAiForLaser(doc, opts({ healMicroHoleMm: 0.45 }));
    expect(res.stats.microHolesRemoved).toBe(3);
    // plate + Ø10 hole + the loose Ø2 part; the loose Ø0.4 speck cannot be cut either (UX test R1)
    expect(res.stats.cutCount).toBe(3);
    expect(res.preview.changes.filter((c) => c.sub === 'micro-hole')).toHaveLength(3);
    // Same specks without their outline (only part of a drawing selected): treated the same.
    const specks = prepareAiForLaser(docWith([circle(20, 20, 0.15), circle(30, 20, 0.15), circle(60, 20, 8)]), opts({ healMicroHoleMm: 0.45 }));
    expect(specks.stats.microHolesRemoved).toBe(2);
    expect(specks.stats.cutCount).toBe(1);
  });

  it('target width: the finished part has the typed width even when a sharp outer tip is blunted (UX test R1)', () => {
    // 14° outer tip at x = 140.
    const spike = poly([
      [0, 0],
      [100, 0],
      [100, 25],
      [140, 30],
      [100, 35],
      [100, 60],
      [0, 60],
    ]);
    const res = prepareAiForLaser(docWith([spike]), opts({ targetWidthMm: 200, healCornerFlatMm: 0.15 }));
    expect(res.stats.cornersBlunted).toBeGreaterThan(0);
    const box = res.preview.cutBBox!;
    expect(box.maxX - box.minX).toBeCloseTo(200, 2);
    expect(res.notes.some((n) => /target width 200 mm/.test(n))).toBe(true);
    expect(res.warnings.some((n) => /could not be met/.test(n))).toBe(false);
  });

  it('target width that a scale-dependent repair makes impossible is reported, never claimed (council R1)', () => {
    // A stray Ø0.5 dot far right: removed at the small scale, kept (and setting the width) at the large one.
    const doc = docWith([plate(), circle(500, 30, 0.25)]);
    const res = prepareAiForLaser(doc, opts({ targetWidthMm: 200, healMicroHoleMm: 0.45, healDustMm: 0.3 }));
    const box = res.preview.cutBBox!;
    const w = box.maxX - box.minX;
    expect(Math.abs(w - 200)).toBeGreaterThan(0.2);
    expect(res.warnings.some((n) => /could not be met/.test(n) && n.includes(`${Math.round(w * 10) / 10} mm wide`))).toBe(true);
    expect(res.notes.some((n) => /Scaled uniformly by .* to target width 200 mm/.test(n))).toBe(false);
    // Said once, as a warning — not also as a ✓ note.
    expect(res.notes.some((n) => /could not be met/.test(n))).toBe(false);
    expect(res.notes).toHaveLength(res.noteLinks.length);
  });

  it('corners and notches: a star tip is blunted, a notch on the edge is flattened', () => {
    const t = Math.tan((8 * Math.PI) / 180);
    const shape = poly([
      [0, 0],
      [30, 0],
      [30.1, -0.2],
      [30.2, 0],
      [60, 0],
      [60, 20],
      [100, 20 + 40 * t],
      [60, 20 + 80 * t],
      [60, 40],
      [0, 40],
    ]);
    const res = prepareAiForLaser(docWith([shape]), opts({ healNotchMm: 0.3, healCornerFlatMm: 0.15 }));
    expect(res.stats.notchesRemoved).toBe(1);
    expect(res.stats.cornersBlunted).toBe(1);
    expect(res.preview.changes.filter((c) => c.sub === 'corner')).toHaveLength(1);
    expect(res.preview.changes.filter((c) => c.sub === 'notch')).toHaveLength(1);
    // Circles (curved source) are never touched.
    const round = prepareAiForLaser(docWith([plate(), circle(30, 30, 10)]), opts({ healNotchMm: 0.3, healCornerFlatMm: 0.15 }));
    expect(round.stats.notchesRemoved + round.stats.cornersBlunted).toBe(0);
  });

  describe.each(['mm', 'in'] as const)('straight slit boundaries (%s)', (unit) => {
    const scale = unit === 'in' ? 25.4 : 1;
    const run = (points: number[][], angle = 0, healThinSlitMm = 0.3) => {
      const c = Math.cos(angle), s = Math.sin(angle);
      const slot = poly(points.map(([x, y]) => [(x * c - y * s) / scale, (x * s + y * c) / scale]));
      const doc = docWith([rect(-5 / scale, -5 / scale, 30 / scale, 30 / scale), slot]);
      doc.settings.units = unit;
      return prepareAiForLaser(doc, opts({ healThinSlitMm, curveMode: 'exact', floatingIslands: 'warn' }));
    };
    const step = (h: number, x = 9, end = 11) =>
      [[0, 0], [20, 0], [20, 0.2], [end, 0.2], [end, h], [x, h], [x, 0.2], [0, 0.2]];
    it.each([
      { shape: 'step through centre', points: step(0.05) },
      { shape: 'off-centre bite', points: step(0.05, 2.1, 2.15) },
      { shape: 'shallow step above centre', points: step(0.17) },
      { shape: 'wedge', points: [[0, 0], [20, 0], [20, 0.1], [0, 0.2]] },
      { shape: 'L', points: [[0, 0], [20, 0], [20, 0.18], [0.4, 0.18], [0.4, 0.26], [0, 0.26]] },
      { shape: 'curved', points: [[0, 0], [10, 0.05], [20, 0], [20, 0.2], [10, 0.25], [0, 0.2]] },
    ])('keeps the original CUT: $shape', ({ points }) => {
      const res = run(points);
      expect(res.stats.slitsToScore).toBe(0);
      expect(res.scoreEntities).toHaveLength(0);
      const cut = res.cutEntities.find(e => e.type === 'polyline' && e.vertices.length === points.length &&
        e.vertices.some(p => Math.abs(p.x) < 1e-8 && Math.abs(p.y) < 1e-8));
      expect(cut?.type).toBe('polyline');
      if (cut?.type === 'polyline') {
        for (const [x, y] of points) {
          expect(cut.vertices.some(p => Math.hypot(p.x - x, p.y - y) < 1e-8)).toBe(true);
        }
      }
    });

    it('does not score across even a 0.001 mm bite between sample positions', () => {
      const points = step(0.05, 2.101, 2.102);
      const res = run(points);
      expect(res.stats.slitsToScore).toBe(0);
      // Below the separate micro-segment and intersection tolerances, compare with the slit rule off.
      const outlines = (r: typeof res) => r.cutEntities.map(e => e.type === 'polyline' ? e.vertices : e.type);
      expect(outlines(res)).toEqual(outlines(run(points, 0, 0)));
    });

    it('keeps the centre line of a rotated, densely sampled slot with round ends', () => {
      const cap = (x: number, start: number) => Array.from({ length: 21 }, (_, i) => {
        const a = start + i * Math.PI / 20;
        return [x + 0.1 * Math.cos(a), 0.1 * Math.sin(a)];
      });
      const side = Array.from({ length: 99 }, (_, i) => [(i + 1) / 5, -0.1]);
      const points = [...side, ...cap(20, -Math.PI / 2), ...side.map(([x]) => [x, 0.1]).reverse(), ...cap(0, Math.PI / 2)];
      const a = 0.71;
      const res = run(points.reverse(), a);
      expect(res.stats.slitsToScore).toBe(1);
      const score = res.scoreEntities[0];
      expect(score.type).toBe('line');
      if (score.type === 'line') {
        expect(Math.hypot(score.p1.x, score.p1.y)).toBeCloseTo(0, 6);
        expect(score.p2.x).toBeCloseTo(20 * Math.cos(a), 6);
        expect(score.p2.y).toBeCloseTo(20 * Math.sin(a), 6);
      }
    });
  });

  it('thin slits: a 0.2 mm slit becomes one SCORE centre line; a 2 mm slot stays a CUT', () => {
    const doc = docWith([plate(), rect(20, 30, 30, 0.2), rect(20, 10, 30, 2)]);
    const off = prepareAiForLaser(doc, opts({}));
    expect(off.stats.slitsToScore).toBe(0);
    const res = prepareAiForLaser(doc, opts({ healThinSlitMm: 0.3 }));
    expect(res.stats.slitsToScore).toBe(1);
    expect(res.stats.cutCount).toBe(2);
    expect(res.scoreEntities).toHaveLength(1);
    const l = res.scoreEntities[0];
    expect(l.type).toBe('line');
    if (l.type === 'line') {
      expect(l.p1.y).toBeCloseTo(30.1, 6);
      expect(Math.abs(l.p2.x - l.p1.x)).toBeCloseTo(29.8, 6);
    }
    expect(res.preview.changes.filter((c) => c.kind === 'relayered' && c.sub === 'slit')).toHaveLength(1);
  });

  it('Cut Only keeps the closed slit even when automatic slit conversion is enabled', () => {
    for (const width of [0.2, 0.299, 0.3, 0.301]) {
      const doc = docWith([rect(0, 0, 40, width)]);
      const options = applyLaserHealPlan(getAiLaserPreset('cut-only'), createLaserHealPlan());
      const off = prepareAiForLaser(doc, { ...options, healThinSlitMm: 0 });
      const on = prepareAiForLaser(doc, { ...options, healThinSlitMm: 0.3 });
      expect(on.stats.slitsToScore).toBe(0);
      expect(on.scoreEntities).toHaveLength(0);
      expect(on.cutEntities).toHaveLength(1);
      expect(on.cutEntities[0]).toMatchObject({ type: 'polyline', closed: true });
      const vertices = (e: CadEntity) => e.type === 'polyline' ? e.vertices : [];
      expect(vertices(on.cutEntities[0])).toEqual(vertices(off.cutEntities[0]));
      expect(on.preview.changes.some(c => c.sub === 'slit')).toBe(false);
      const auto = prepareAiForLaser(doc, opts({ healThinSlitMm: 0.3 }));
      expect(auto.stats.slitsToScore).toBe(width <= 0.3 ? 1 : 0);
    }
  });

  it('Cut Only respects explicit layer roles and the independent micro-hole switch', () => {
    const doc = docWith([plate(), rect(20, 30, 40, 0.2), circle(30, 20, 0.12), { ...line(10, 5, 30, 5), layer: 'Mark' }]);
    doc.layers.push({ ...doc.layers[doc.layers.length - 1], name: 'Mark' });
    const base = getAiLaserPreset('cut-only');
    for (const enabled of [true, false]) {
      const plan = setLaserHealRuleOn(createLaserHealPlan(), 'microHoles', enabled);
      const options = applyLaserHealPlan({ ...base, layerRoles: { Art: 'cut', Mark: 'score' } }, plan);
      const result = prepareAiForLaser(doc, options);
      expect(result.scoreEntities).toHaveLength(1);
      expect(result.scoreEntities[0]).toMatchObject({ type: 'line', p1: { x: 10, y: 5 }, p2: { x: 30, y: 5 } });
      expect(result.stats.microHolesRemoved).toBe(enabled ? 1 : 0);
      expect(result.cutEntities.filter(e => e.type === 'circle')).toHaveLength(enabled ? 0 : 1);
      expect(result.cutEntities.filter(e => e.type === 'polyline' && e.closed)).toHaveLength(2);
    }
  });

  it('corners: an inward V-slot keeps its full depth; a sharp tip of material sticking into a hole is blunted (council R1)', () => {
    const t = Math.tan((2 * Math.PI) / 180);
    // 4° V-slot cut 20 mm down into the top edge of a plate.
    const vslot = poly([[0, 0], [100, 0], [100, 60], [50 + 20 * t, 60], [50, 40], [50 - 20 * t, 60], [0, 60]]);
    const r1 = prepareAiForLaser(docWith([vslot]), opts({ healCornerFlatMm: 0.15 }));
    expect(r1.stats.cornersBlunted).toBe(0);
    // A hole whose outline has a 4° material spike pointing into it (reflex vertex of the hole ring).
    const hole = poly([[20, 10], [80, 10], [80, 50], [50 + 20 * t, 50], [50, 30], [50 - 20 * t, 50], [20, 50]]);
    const r2 = prepareAiForLaser(docWith([plate(), hole]), opts({ healCornerFlatMm: 0.15 }));
    expect(r2.stats.cornersBlunted).toBe(1);
  });

  it('findings: the all-on analysis counts every rule; a clean file has zero findings', () => {
    const t = Math.tan((8 * Math.PI) / 180);
    const art = [
      poly([
        [0, 0],
        [100, 0],
        [100, 60],
        [60, 60],
        [80, 60 + 40 * t],
        [40, 60],
        [0, 60],
      ]),
      line(50, 30, 50.1, 30.05),
      circle(20, 20, 0.15),
      rect(20, 40, 30, 0.2),
      rect(10, 5, 20, 10),
      rect(10, 5, 20, 10),
    ];
    const plan = createLaserHealPlan();
    const res = prepareAiForLaser(docWith(art), applyLaserHealPlan(getAiLaserPreset('auto'), plan, true));
    const f = laserHealFindings(res);
    expect(f.dust).toBe(1);
    expect(f.microHoles).toBe(1);
    expect(f.slits).toBe(1);
    expect(f.duplicates).toBe(1);
    // The spike tip (< 20°, material). Its concave root is a pocket of void the beam reaches — left as drawn
    // (council R1).
    expect(f.corners).toBe(1);
    const clean = prepareAiForLaser(docWith([rect(0, 0, 50, 50), rect(10, 10, 10, 10)]), applyLaserHealPlan(getAiLaserPreset('auto'), plan, true));
    expect(Object.values(laserHealFindings(clean)).every((v) => v === 0)).toBe(true);
  });

  it('smooth: exact circles and engine-made bridge loops are not "over-detailed"; a dense polyline arc is (user test R1)', () => {
    const plan = createLaserHealPlan();
    const all = applyLaserHealPlan(getAiLaserPreset('auto'), plan, true);
    // Coaster: ring (two circles) with a loose square inside — the square needs bridges, nothing is over-detailed.
    const coaster = prepareAiForLaser(docWith([circle(50, 50, 40), circle(50, 50, 30), rect(35, 35, 30, 30)]), all);
    const fc = laserHealFindings(coaster);
    expect(fc.smooth).toBe(0);
    expect(fc.bridges).toBe(1);
    expect(coaster.stats.arcsFitted).toBeGreaterThan(0); // the bridged ring is still fitted to arcs for the output
    // A half circle drawn as 60 tiny straight segments: arc fitting removes most of the nodes → one finding.
    const dense: Array<[number, number]> = [];
    for (let i = 0; i <= 60; i++) dense.push([50 + 20 * Math.cos((Math.PI * i) / 60), 10 + 20 * Math.sin((Math.PI * i) / 60)]);
    const res = prepareAiForLaser(docWith([poly(dense, true)]), all);
    expect(laserHealFindings(res).smooth).toBe(1);
    expect(res.preview.changes.some((c) => c.kind === 'smoothed' && c.sub === 'simplified')).toBe(true);
  });
});

describe('Laser-Heal plan counts what the studio repairs (user test bank-f-002-05 R1)', () => {
  const plan = createLaserHealPlan();
  const all = applyLaserHealPlan(getAiLaserPreset('auto'), plan, true);

  it('smooth: a loose inner part drawn as many short straight lines is over-detailed, also after it gets bridges', () => {
    const ring: Array<[number, number]> = [];
    for (let i = 0; i < 120; i++) ring.push([50 + 12 * Math.cos((2 * Math.PI * i) / 120), 30 + 8 * Math.sin((2 * Math.PI * i) / 120)]);
    // Plate with an opening; the dense loose part inside it needs bridges.
    const res = prepareAiForLaser(docWith([plate(), rect(20, 10, 60, 40), poly(ring, true)]), all);
    expect(res.stats.islandsBridged).toBe(1);
    expect(res.stats.arcsFitted).toBeGreaterThan(0);
    // One part, counted once — even when its bridges split it into more than one loop (council R4).
    expect(laserHealFindings(res).smooth).toBe(1);
  });

  it('smooth: a dense straight-line part inside a round opening counts too; the exact circle does not (council R4)', () => {
    const ring: Array<[number, number]> = [];
    for (let i = 0; i < 120; i++) ring.push([50 + 12 * Math.cos((2 * Math.PI * i) / 120), 30 + 8 * Math.sin((2 * Math.PI * i) / 120)]);
    const res = prepareAiForLaser(docWith([plate(), circle(50, 30, 25), poly(ring, true)]), all);
    expect(res.stats.islandsBridged).toBe(1);
    expect(laserHealFindings(res).smooth).toBe(1);
    // Exact circles alone (coaster) stay at zero — see the smooth test above.
  });

  it('gaps: a corner gap that joining loose lines closes is a finding, and unticking the rule leaves it open', () => {
    // A 120 × 80 plate from four loose lines; the last line stops 0.05 mm short of the first corner.
    const loose = () => docWith([line(0, 0, 120, 0), line(120, 0, 120, 80), line(120, 80, 0, 80), line(0, 80, 0, 0.05)]);
    const found = prepareAiForLaser(loose(), all);
    expect(laserHealFindings(found).gaps).toBe(1);
    expect(found.stats.cutCount).toBe(1);
    const off = prepareAiForLaser(loose(), applyLaserHealPlan(getAiLaserPreset('auto'), setLaserHealRuleOn(plan, 'gaps', false)));
    // The gap stays open: no closed CUT outline. The open plate edge stays on CUT with the open-contour warning and
    // the result is not ready; it is never moved to SCORE without a word (laserstudio-gab-01).
    expect(off.cutEntities.filter((e) => e.type === 'polyline' && e.closed)).toHaveLength(0);
    expect(off.cutEntities.some((e) => e.type === 'polyline' && !e.closed)).toBe(true);
    expect(off.scoreEntities).toHaveLength(0);
    expect(off.ready).toBe(false);
    expect(laserHealRepaired(off).gaps).toBe(0);
    // Exact corners still join with the rule off: only the gap stays open.
    const exact = docWith([line(0, 0, 120, 0), line(120, 0, 120, 80), line(120, 80, 0, 80), line(0, 80, 0, 0)]);
    expect(prepareAiForLaser(exact, applyLaserHealPlan(getAiLaserPreset('auto'), setLaserHealRuleOn(plan, 'gaps', false))).stats.cutCount).toBe(1);
    // Core (no plan) joins the gap exactly as before.
    expect(prepareAiForLaser(loose(), getAiLaserPreset('auto')).stats.cutCount).toBe(1);
    // The plan can zoom to it: a located gap spot at the corner (council R4).
    const spots = found.preview.changes.filter((c) => c.kind === 'closed' && c.sub === 'gap-join');
    expect(spots).toHaveLength(1);
    expect(Math.hypot(spots[0].at.x, spots[0].at.y - 0.025)).toBeLessThan(0.01);
  });

  it('gaps: ends only rounding drift apart still join with the rule off, and are no finding (council R4)', () => {
    for (const drift of [0.0002, 0.0005, 0.003]) {
      const doc = docWith([line(0, 0, 120, 0), line(120, 0, 120, 80), line(120, 80, 0, 80), line(0, 80, 0, drift)]);
      expect(laserHealFindings(prepareAiForLaser(doc, all)).gaps).toBe(0);
      const off = prepareAiForLaser(doc, applyLaserHealPlan(getAiLaserPreset('auto'), setLaserHealRuleOn(plan, 'gaps', false)));
      expect(off.stats.cutCount).toBe(1);
    }
  });

  it('gaps: two loose lines meeting across a gap are joined and counted, not left out (council R4)', () => {
    const corner = () => docWith([line(0, 0, 50, 0), line(50, 0.05, 50, 30)]);
    const on = prepareAiForLaser(corner(), applyLaserHealPlan(getAiLaserPreset('auto'), plan));
    expect(laserHealFindings(prepareAiForLaser(corner(), all)).gaps).toBe(1);
    expect(on.allEntities.filter((e) => !('closed' in e) || !e.closed)).toHaveLength(1);
    const off = prepareAiForLaser(corner(), applyLaserHealPlan(getAiLaserPreset('auto'), setLaserHealRuleOn(plan, 'gaps', false)));
    expect(off.allEntities).toHaveLength(2);
  });

  it('gaps: two stray strokes a gap apart that are removed as dust are dust, not a closed gap (guard)', () => {
    // A clean plate plus two 0.1 mm strokes 0.05 mm apart: together smaller than the dust size.
    const doc = () => docWith([rect(0, 0, 120, 80), line(60, 40, 60.1, 40), line(60.15, 40, 60.25, 40)]);
    const res = prepareAiForLaser(doc(), all);
    expect(laserHealFindings(res).dust).toBeGreaterThan(0);
    expect(res.allEntities).toHaveLength(1);
    expect(laserHealFindings(res).gaps).toBe(0);
    expect(res.preview.changes.some((c) => c.sub === 'gap-join')).toBe(false);
  });

  it('gaps: loose strokes joined and then removed as a duplicate are a duplicate, not a closed gap (council R5 prep)', () => {
    // Two loose strokes 0.05 mm apart lying exactly on the plate's CUT edge: duplicates removal takes them away, so
    // nothing is left at the gap to zoom to.
    const doc = () => docWith([rect(0, 0, 120, 80), line(10, 0, 13, 0), line(13.05, 0, 16, 0)]);
    const res = prepareAiForLaser(doc(), all);
    expect(res.allEntities).toHaveLength(1);
    // Two drawn strokes removed as duplicates — the same count as with the gap rule off (council R5).
    expect(laserHealFindings(res).duplicates).toBe(2);
    const off = prepareAiForLaser(doc(), applyLaserHealPlan(getAiLaserPreset('auto'), setLaserHealRuleOn(createLaserHealPlan(), 'gaps', false)));
    expect(laserHealFindings(off).duplicates).toBe(2);
    expect(laserHealFindings(res).gaps).toBe(0);
    expect(res.preview.changes.some((c) => c.sub === 'gap-join')).toBe(false);
    // A stroke joined onto a kept path across the same gap still counts.
    const kept = prepareAiForLaser(docWith([rect(0, 0, 120, 80), line(30, 40, 50, 40), line(50.05, 40, 50.15, 40)]), all);
    expect(laserHealFindings(kept).gaps).toBe(1);
  });

  describe('gaps are counted by what the joiner built, not by position (council R5)', () => {
    const plateWithGap = () => [line(0, 0, 120, 0), line(120, 0, 120, 80), line(120, 80, 0, 80), line(0, 80, 0, 0.05)];
    const gapSpots = (r: ReturnType<typeof prepareAiForLaser>) => r.preview.changes.filter((c) => c.kind === 'closed' && c.sub === 'gap-join');

    it('a loose stroke ending right at the closed gap does not hide it', () => {
      const res = prepareAiForLaser(docWith([...plateWithGap(), line(0, 0.025, -10, 0.025)]), all);
      expect(res.stats.cutCount).toBe(1);
      expect(laserHealFindings(res).gaps).toBe(1);
      expect(gapSpots(res)).toHaveLength(1);
    });

    it('a removed duplicate stroke across the closed gap does not hide it', () => {
      const res = prepareAiForLaser(docWith([...plateWithGap(), line(-10, 0.025, 10, 0.025), line(-10, 0.025, 10, 0.025)]), all);
      expect(res.stats.cutCount).toBe(1);
      expect(res.stats.duplicatesRemoved).toBeGreaterThan(0);
      expect(laserHealFindings(res).gaps).toBe(1);
    });

    it('a removed duplicate edge next to the closed gap does not hide it', () => {
      const res = prepareAiForLaser(docWith([...plateWithGap(), line(0, 0.02, 120, 0.02)]), all);
      expect(res.stats.cutCount).toBe(1);
      expect(laserHealFindings(res).gaps).toBe(1);
    });

    it('a gap between doubled loose strokes is found, and the rule decides whether it closes', () => {
      const doubled = () => docWith([...plateWithGap(), ...plateWithGap()]);
      const on = prepareAiForLaser(doubled(), all);
      expect(on.stats.cutCount).toBe(1);
      expect(laserHealFindings(on).gaps).toBe(1);
      expect(gapSpots(on)).toHaveLength(1);
      const off = prepareAiForLaser(doubled(), applyLaserHealPlan(getAiLaserPreset('auto'), setLaserHealRuleOn(plan, 'gaps', false)));
      expect(off.cutEntities.filter((e) => e.type === 'polyline' && e.closed)).toHaveLength(0);
      expect(off.ready).toBe(false);
      // The duplicates count does not move with the gap rule: four drawn copies removed either way.
      const onPlan = prepareAiForLaser(doubled(), applyLaserHealPlan(getAiLaserPreset('auto'), plan));
      expect(laserHealFindings(onPlan).duplicates).toBe(4);
      expect(laserHealFindings(off).duplicates).toBe(4);
    });

    it('a gap wider than the join distance that slot expansion closes is not a gap the rule closed', () => {
      const slotted = { ...getAiLaserPreset('auto'), openInsideAction: 'expand-slot' as const, openOutsideAction: 'keep-cut' as const };
      for (const g of [0.25, 0.3, 0.45]) {
        const doc = () => docWith([rect(0, 0, 100, 40), line(20, 20, 50, 20), line(50 + g, 20, 80, 20)]);
        const on = prepareAiForLaser(doc(), applyLaserHealPlan(slotted, plan));
        const off = prepareAiForLaser(doc(), applyLaserHealPlan(slotted, setLaserHealRuleOn(plan, 'gaps', false)));
        expect(laserHealFindings(on).gaps).toBe(0);
        expect(gapSpots(on)).toHaveLength(0);
        expect(off.allEntities.length).toBe(on.allEntities.length);
      }
    });
  });

  it('the duplicates rule acts the same whether the gap rule is on or off (council R4)', () => {
    // A plate of loose lines plus a second copy of one edge lying 0.02 mm beside it.
    const doc = () => docWith([line(0, 0, 120, 0), line(120, 0, 120, 80), line(120, 80, 0, 80), line(0, 80, 0, 0), line(0, 0.02, 120, 0.02)]);
    const on = prepareAiForLaser(doc(), applyLaserHealPlan(getAiLaserPreset('auto'), plan));
    const off = prepareAiForLaser(doc(), applyLaserHealPlan(getAiLaserPreset('auto'), setLaserHealRuleOn(plan, 'gaps', false)));
    expect(laserHealRepaired(off).duplicates).toBe(laserHealRepaired(on).duplicates);
    expect(off.stats.cutCount).toBe(on.stats.cutCount);
  });
});

describe('Illustrator → Laser apply of an added file (UX test R1)', () => {
  it('places an added file beside existing geometry instead of on top of it; an empty drawing keeps its position', () => {
    const added = prepareAiForLaser(docWith([rect(0, 0, 80, 80)]), getAiLaserPreset('auto'));
    const existing = docWith([rect(0, 0, 140, 90)]);
    const out = applyAiLaserToDocument(existing, added, { append: true, placeBeside: true });
    const newOnes = out.entities.filter((e) => e.layer === 'CUT');
    expect(newOnes).toHaveLength(1);
    const xs = (newOnes[0] as PolylineEntity).vertices.map((v) => v.x);
    const ys = (newOnes[0] as PolylineEntity).vertices.map((v) => v.y);
    expect(Math.min(...xs)).toBeGreaterThan(140); // right of the existing 140 mm wide drawing
    expect(Math.min(...ys)).toBeCloseTo(0, 6); // bottoms aligned
    const blank = applyAiLaserToDocument(docWith([]), added, { append: true, placeBeside: true });
    expect(Math.min(...(blank.entities[0] as PolylineEntity).vertices.map((v) => v.x))).toBeCloseTo(0, 6);
  });
});
