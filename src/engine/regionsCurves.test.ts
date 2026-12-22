import { beforeEach, describe, expect, it } from 'vitest';
import { distPointToSegment, Point2D, polygonBooleanArea, sampleArc } from '@geom/index';
import {
  BlockDefinition,
  CadDocument,
  CadEntity,
  clipEntitiesToPolygon,
  createBlankDocument,
  DEFAULT_SUPERHATCH_OPTIONS,
  detectFillArea,
  fillAreaOfShape,
  groupSelectedFillAreas,
  hoverFillArea,
  InsertEntity,
  isEntityVisible,
  pointInLoops,
  countSelectedHoles,
  resetFillAreaHoverCache,
  resolveInsertEntities,
  sampleSplineEntity,
  SplineEntity,
} from '@core/index';
import {
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  handleCommandStroke,
  isObjectPickStep,
  startCommand,
} from './commandRunner';
import { applySuperHatchFill, createSuperHatchFillState, createSuperHatchItemPickState, refreshGradientState } from './v3Commands';
import { syncAssociativeHatches } from '@parametric/index';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };

function rect(id: string, x: number, y: number, w: number, h: number): CadEntity {
  return {
    ...base,
    id,
    type: 'polyline',
    closed: true,
    vertices: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  } as CadEntity;
}

function circle(id: string, x: number, y: number, r: number): CadEntity {
  return { ...base, id, type: 'circle', center: { x, y }, radius: r } as CadEntity;
}

function apply(doc: CadDocument, res: { docPatch?: (d: CadDocument) => CadDocument }): CadDocument {
  return res.docPatch ? res.docPatch(doc) : doc;
}

function tileBlock(name: string, w: number, h: number): BlockDefinition {
  return { name, basePoint: { x: 0, y: 0 }, entities: [rect(`${name}_r`, 0, 0, w, h)] };
}

function gardenDoc(): CadDocument {
  const doc = createBlankDocument('have', 'cm');
  return {
    ...doc,
    currentLayer: '0',
    blocks: { FLISE: tileBlock('FLISE', 50, 50) },
    entities: [rect('terrace', 0, 0, 400, 300), circle('tree', 200, 150, 40)],
  };
}

beforeEach(() => resetFillAreaHoverCache());

function finishPickedBoolean(cmd: string, doc: CadDocument, ids: string[], keep = false) {
  let state = startCommand(cmd, doc, new Set(ids)).nextState!;
  if (keep) state = handleCommandInput(state, 'KEEP', doc, null, 3).nextState!;
  return handleCommandInput(state, '', doc, null, 3);
}

describe('REGION & 2D booleans — verb-first, keep originals, clear messages', () => {
  it('improves circle area without counting a kept cutter again in selected fills', () => {
    const doc = gardenDoc();
    const result = finishPickedBoolean('SUBTRACT', doc, ['terrace', 'tree'], true);
    const cut = apply(doc, result);
    const region = cut.entities.find((e) => e.type === 'region')!;
    const hole = Math.PI * 40 ** 2;
    const expected = 120000 - hole;
    const error = Math.abs(polygonBooleanArea(region.loops) - expected);
    expect(error / hole).toBeLessThan(0.0002);
    expect(result.logs?.[0]).toContain('area ≈114970 cm²');
    for (const entities of [cut.entities, [...cut.entities].reverse()]) {
      const fills = groupSelectedFillAreas(entities);
      expect(fills).toHaveLength(1);
      expect(fills[0]).toHaveLength(2);
      expect(polygonBooleanArea(fills[0])).toBeCloseTo(polygonBooleanArea(region.loops), 5);
    }
  });

  it.each([
    { radius: 40, keep: false },
    { radius: 40, keep: true },
    { radius: 500, keep: true },
    { radius: 0.05, keep: false },
    { radius: 0.05, keep: true },
  ])('matches a legacy DXF hole with its finer REGION (radius $radius, keep originals $keep)', async ({ radius, keep }) => {
    const { writeDxf, parseDxf } = await import('@dxf/index');
    const inMetres = radius < 0.1;
    const doc = inMetres ? createBlankDocument('slab', 'm') : gardenDoc();
    doc.entities = inMetres
      ? [rect('slab', 0, 0, 2, 1.6), circle('cutter', 1.2, 0.8, radius)]
      : [rect('slab', 0, 0, radius * 10, radius * 8), circle('cutter', radius * 5, radius * 4, radius)];
    const slab = doc.entities.find((e) => e.type === 'polyline')!;
    const cutter = doc.entities.find((e) => e.type === 'circle')!;
    const startAngle = radius === 500 ? Math.PI / 66 : 0;
    const oldHole = sampleArc({ center: cutter.center, radius: cutter.radius, startAngle, endAngle: startAngle + 2 * Math.PI }, 48).slice(0, -1).reverse();
    doc.entities.push({ ...base, id: 'legacy-slab', type: 'region', loops: [slab.vertices, oldHole] });
    const legacy = parseDxf(writeDxf(doc), 'legacy.dxf');
    const source = legacy.entities.find((e) => e.type === 'circle')!;
    let mixed = apply(legacy, finishPickedBoolean('REGION', legacy, [source.id], keep));
    if (inMetres) mixed = parseDxf(writeDxf(mixed), 'mixed.dxf');
    const picked = new Set(mixed.entities.map((e) => e.id));
    const gradient = apply(mixed, startCommand('GRADIENT', mixed, picked)).entities.find((e) => e.type === 'gradient')!;
    expect(gradient.loops).toHaveLength(2);
    expect(pointInLoops(source.center, gradient.loops)).toBe(false);
    const fillAreas = groupSelectedFillAreas(mixed.entities);
    expect(fillAreas).toHaveLength(1);
    expect(fillAreas[0]).toHaveLength(2);
    expect(pointInLoops(source.center, fillAreas[0])).toBe(false);
    // A genuinely smaller concentric shape must still be a filled island.
    const island = circle('island', source.center.x, source.center.y, source.radius * 0.99);
    expect(groupSelectedFillAreas([...mixed.entities, island]).some((area) => pointInLoops(source.center, area))).toBe(true);
  });

  it.each([false, true])('does not count the retained outline of an island as a SuperHatch hole (metre DXF $0)', async (inMetres) => {
    const center = inMetres ? { x: 1.2, y: 0.8 } : { x: 200, y: 150 };
    const doc = inMetres ? {
      ...createBlankDocument('slab', 'm'),
      entities: [rect('terrace', 0, 0, 2, 1.6), circle('tree', center.x, center.y, 0.5)],
    } : gardenDoc();
    const cut = apply(doc, finishPickedBoolean('SUBTRACT', doc, ['terrace', 'tree']));
    const island = circle('island', center.x, center.y, inMetres ? 0.05 : 10);
    cut.entities.push(island);
    let mixed = apply(cut, finishPickedBoolean('REGION', cut, [island.id], true));
    if (inMetres) {
      const { writeDxf, parseDxf } = await import('@dxf/index');
      mixed = parseDxf(writeDxf(mixed), 'island.dxf');
    }
    const areas = groupSelectedFillAreas(mixed.entities);
    expect(areas).toHaveLength(2);
    expect(areas.filter((area) => pointInLoops(center, area))).toHaveLength(1);
    expect(countSelectedHoles(mixed.entities, areas)).toBe(0);
  });

  it.each([
    { radius: 39.95, offset: 0, keep: false, retainCutter: false, phase: 0, segments: 64 },
    { radius: 39.96, offset: 0, keep: false, retainCutter: false, phase: 0, segments: 64 },
    { radius: 39.96, offset: 0, keep: true, retainCutter: false, phase: 0, segments: 64 },
    { radius: 39.96, offset: 0, keep: false, retainCutter: true, phase: 0.031, segments: 64 },
    { radius: 39.99, offset: 0.005, keep: true, retainCutter: true, phase: 0.031, segments: 65 },
    { radius: 39.99, offset: 0, keep: false, retainCutter: true, phase: 0, segments: 64 },
    { radius: 39.99, offset: 0, keep: true, retainCutter: true, phase: 0, segments: 64 },
    { radius: 39.99, offset: 0.02, keep: false, retainCutter: true, phase: 0.031, segments: 64, crosses: true },
    { radius: 39.99, offset: 0.02, keep: true, retainCutter: true, phase: 0.031, segments: 65, crosses: true },
  ])('fills an island only when it fits inside the legacy hole (radius $radius, offset $offset, keep $keep, phase $phase, $segments edges)', async ({ radius, offset, keep, retainCutter, phase, segments, crosses }) => {
    const center = { x: 200, y: 150 };
    const doc = gardenDoc();
    const slab = doc.entities.find((e) => e.type === 'polyline')!;
    const hole = Array.from({ length: segments }, (_, i) => {
      const angle = phase + 2 * Math.PI * i / segments;
      return { x: center.x + 40 * Math.cos(angle), y: center.y + 40 * Math.sin(angle) };
    });
    const island = circle('island', center.x + offset, center.y, radius);
    doc.blocks = { T: tileBlock('T', 10, 10) };
    doc.entities = [{ ...base, id: 'legacy-slab', type: 'region', loops: [slab.vertices, hole] }, island];
    if (retainCutter) doc.entities.push(circle('original-cutter', center.x, center.y, 40));
    const mixedDoc = apply(doc, finishPickedBoolean('REGION', doc, [island.id], keep));
    const { writeDxf, parseDxf } = await import('@dxf/index');
    const mixed = phase ? parseDxf(writeDxf(mixedDoc), 'rotated-cutter.dxf') : mixedDoc;
    const selected = new Set(mixed.entities.map((e) => e.id));
    const filled = syncAssociativeHatches(apply(mixed, startCommand('GRADIENT', mixed, selected)));
    const gradient = filled.entities.find((e) => e.type === 'gradient')!;
    const areas = groupSelectedFillAreas(mixed.entities);
    expect(areas).toHaveLength(crosses ? 1 : 2);
    expect(pointInLoops(center, gradient.loops)).toBe(!crosses);
    if (crosses) return;
    const gap = { x: center.x + (40 + radius + offset) / 2, y: center.y };
    expect(pointInLoops(gap, gradient.loops)).toBe(false);
    const islandSource = mixed.entities.find((e) => e.type === 'circle' && Math.abs(e.radius - radius) < 1e-8);
    expect(gradient.associativeIds?.at(-1) ?? null).toBe(islandSource?.id ?? null);
    if (retainCutter) {
      const cutter = mixed.entities.find((e) => e.type === 'circle' && e.radius === 40)!;
      expect(gradient.associativeIds ?? []).not.toContain(cutter.id);
      const moved = { ...filled, entities: filled.entities.map((e) => e === cutter ? { ...e, center: { x: center.x + 50, y: center.y } } : e) };
      expect(syncAssociativeHatches(moved).entities.find((e) => e.type === 'gradient')?.loops).toEqual(gradient.loops);
    }
    expect(countSelectedHoles(mixed.entities, areas)).toBe(retainCutter ? 1 : 0);
    const islandArea = areas.find((area) => pointInLoops(center, area))!;
    const tiled = apply(mixed, applySuperHatchFill(mixed, islandArea, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['T'], spacingX: 5, spacingY: 5 }, {}));
    expect(tiled.entities.some((e) => e.type === 'insert' && !e.clipPolygon)).toBe(true);
    expect(mixed.entities.find((e) => e.type === 'region')?.loops[1]).toHaveLength(segments);
  });

  it.each([false, true])('preserves nesting between a native circle and a finer region (keep originals %s)', (keep) => {
    const doc = gardenDoc();
    const center = { x: 200, y: 150 };
    const island = circle('island', center.x, center.y, 39.96);
    doc.entities.push(island);
    const mixed = apply(doc, finishPickedBoolean('REGION', doc, [island.id], keep));
    const full = groupSelectedFillAreas(mixed.entities);
    expect(full).toHaveLength(2);
    expect(full.some((area) => pointInLoops(center, area))).toBe(true);
    const ring = groupSelectedFillAreas(mixed.entities.filter((e) => e.id !== 'terrace'));
    expect(ring).toHaveLength(1);
    expect(ring[0]).toHaveLength(2);
    expect(pointInLoops(center, ring[0])).toBe(false);
    const rim = mixed.entities.find((e) => e.id === 'tree')!;
    const byEdge = fillAreaOfShape(mixed, rim)!;
    expect(byEdge).toHaveLength(2);
    expect(pointInLoops(center, byEdge)).toBe(false);
  });

  it.each([false, true])('keeps the refined outer circle of a new ring linked (keep originals %s)', (keep) => {
    const doc = gardenDoc();
    const outer = circle('outer', 200, 150, 40);
    const inner = circle('inner', 200, 150, 39.96);
    doc.entities = [outer, inner];
    const mixed = apply(doc, finishPickedBoolean('REGION', doc, [inner.id], keep));
    const gradientDoc = apply(mixed, startCommand('GRADIENT', mixed, new Set(mixed.entities.map((e) => e.id))));
    const gradient = gradientDoc.entities.find((e) => e.type === 'gradient')!;
    expect(gradient.associativeIds?.[0]).toBe(outer.id);
    expect(gradient.loops[0].length).toBeGreaterThan(64);
    // Reloaded vertices have new identities, so the update cannot rely on the refinement cache.
    const reloaded = { ...gradientDoc, entities: gradientDoc.entities.map((e) => e.type === 'gradient'
      ? { ...e, loops: e.loops.map((loop) => loop.map((p) => ({ ...p }))) }
      : e) };
    const moved = { ...reloaded, entities: reloaded.entities.map((e) => e.id === outer.id ? { ...outer, center: { x: 200.01, y: 150 } } : e) };
    const updated = syncAssociativeHatches(moved).entities.find((e) => e.type === 'gradient')!;
    expect(updated.loops[0]).toHaveLength(gradient.loops[0].length);
    for (const [i, p] of updated.loops[0].entries()) {
      expect(p.x - gradient.loops[0][i].x).toBeCloseTo(0.01, 8);
      expect(p.y).toBeCloseTo(gradient.loops[0][i].y, 8);
    }
  });

  it.each([false, true])('keeps an edited ring fill inside its outer boundary (keep originals %s)', async (keep) => {
    const { serializeProject, deserializeProject } = await import('../libs/export/projectIO');
    const doc = gardenDoc();
    const outer = circle('outer', 200, 150, 40);
    const inner = circle('inner', 200, 150, 39.96);
    doc.entities = [outer, inner];
    const mixed = apply(doc, finishPickedBoolean('REGION', doc, [inner.id], keep));
    let active = apply(mixed, startCommand('GRADIENT', mixed, new Set(mixed.entities.map((e) => e.id))));
    const original = active.entities.find((e) => e.type === 'gradient')!;
    for (const x of [250, 310, 200]) {
      active = syncAssociativeHatches({ ...active, entities: active.entities.map((e) => e.id === outer.id ? { ...outer, center: { x, y: 150 } } : e) });
      const gradient = active.entities.find((e) => e.type === 'gradient')!;
      expect(pointInLoops({ x: 200, y: 150 }, gradient.loops)).toBe(false);
      expect(pointInLoops({ x: x + 20, y: 150 }, gradient.loops)).toBe(x !== 200);
      if (x === 250) {
        expect(pointInLoops({ x: 225, y: 150 }, gradient.loops)).toBe(false);
        active = deserializeProject(serializeProject(active));
      }
    }
    const restored = active.entities.find((e) => e.type === 'gradient')!;
    expect(restored.loops.map((loop) => loop.length)).toEqual(original.loops.map((loop) => loop.length));
    expect(restored.associativeIds).toEqual(original.associativeIds);
  });

  it.each([false, true])('selects a tight ring at either canvas point (keep originals %s)', (keep) => {
    const doc = gardenDoc();
    const inner = circle('inner', 200, 150, 39.96);
    doc.entities = [circle('outer', 200, 150, 40), inner];
    doc.blocks = { T: tileBlock('T', 4, 4) };
    const mixed = apply(doc, finishPickedBoolean('REGION', doc, [inner.id], keep));
    for (const point of [{ x: 239.98, y: 150 }, { x: 239.931842, y: 151.961726 }]) {
      const gradientState = startCommand('GRADIENT', mixed, new Set()).nextState!;
      const ghost = computeCommandPreview(gradientState, point, mixed).entities.find((e) => e.type === 'gradient');
      const filled = apply(mixed, handleCommandPoint(gradientState, point, mixed, 0.004));
      const gradient = filled.entities.find((e) => e.type === 'gradient')!;
      expect(gradient?.loops).toHaveLength(2);
      expect(pointInLoops(point, gradient.loops)).toBe(true);
      expect(pointInLoops({ x: 200, y: 150 }, gradient.loops)).toBe(false);
      expect(ghost?.loops).toEqual(gradient.loops);
      const hatchState = createSuperHatchFillState(mixed, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['T'] });
      const preview = computeCommandPreview(hatchState, point, mixed).entities.filter((e) => e.type === 'insert');
      const tiled = apply(mixed, handleCommandPoint(hatchState, point, mixed, 0.004));
      const inserts = tiled.entities.filter((e) => e.type === 'insert');
      expect(inserts.length).toBeGreaterThan(0);
      expect(inserts.some((e) => Math.hypot(e.position.x - 200, e.position.y - 150) < 30)).toBe(false);
      expect(preview.map((e) => e.clipPolygon)).toEqual(inserts.map((e) => e.clipPolygon));
    }
  });

  it.each([false, true])('previews the hole in a wide ring (enclosing frame %s)', (frame) => {
    const doc = gardenDoc();
    doc.entities = [circle('outer', 200, 150, 40), circle('inner', 200, 150, 20)];
    if (frame) doc.entities.push(rect('frame', 0, 0, 400, 300));
    doc.blocks = { T: tileBlock('T', 4, 4) };
    const mixed = apply(doc, finishPickedBoolean('REGION', doc, ['inner'], false));
    const point = { x: 230, y: 150 };
    const center = { x: 200, y: 150 };
    const gradientState = startCommand('GRADIENT', mixed, new Set()).nextState!;
    const ghost = computeCommandPreview(gradientState, point, mixed).entities.find((e) => e.type === 'gradient');
    const gradient = apply(mixed, handleCommandPoint(gradientState, point, mixed, 0.004)).entities.find((e) => e.type === 'gradient');
    expect(ghost?.loops).toHaveLength(2);
    expect(pointInLoops(center, ghost!.loops)).toBe(false);
    expect(ghost!.loops).toEqual(gradient?.loops);

    const hatchState = createSuperHatchFillState(mixed, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['T'] });
    const preview = computeCommandPreview(hatchState, point, mixed).entities.filter((e) => e.type === 'insert');
    const inserts = apply(mixed, handleCommandPoint(hatchState, point, mixed, 0.004)).entities.filter((e) => e.type === 'insert');
    expect(preview.length).toBeGreaterThan(0);
    expect(preview.map((e) => e.position)).toEqual(inserts.map((e) => e.position));
    expect(preview.some((e) => Math.hypot(e.position.x - center.x, e.position.y - center.y) < 14)).toBe(false);
  });

  it.each([
    { segments: 64, hole: 30 }, { segments: 65, hole: 30 },
    { segments: 256, hole: 30 }, { segments: 256, hole: 1 },
  ])('keeps the R$hole cutout of a $segments-point DXF ring with a retained outer circle', async ({ segments, hole }) => {
    const { writeDxf, parseDxf } = await import('@dxf/index');
    const doc = gardenDoc();
    const center = { x: 200, y: 150 };
    const sample = (radius: number) => Array.from({ length: segments }, (_, i) => ({
      x: center.x + radius * Math.cos(2 * Math.PI * i / segments),
      y: center.y + radius * Math.sin(2 * Math.PI * i / segments),
    }));
    doc.entities = [
      circle('original', center.x, center.y, 40),
      { ...base, id: 'ring', type: 'region', loops: [sample(40), sample(hole).reverse()] },
    ];
    doc.blocks = { T: tileBlock('T', 4, 4) };
    const reopened = parseDxf(writeDxf(doc), 'ring-with-original.dxf');
    for (const hatchIslandMode of ['normal', 'outer', 'ignore'] as const) {
      const mixed = { ...reopened, settings: { ...reopened.settings, hatchIslandMode } };
      for (const point of [{ x: 239.98, y: 150 }, { x: 239.931842, y: 151.961726 }]) {
        const area = detectFillArea(mixed, point);
        expect(area.loops).toHaveLength(2);
        expect(pointInLoops(center, area.loops!)).toBe(false);
        expect('fromRegion' in area && area.fromRegion).toBe(true);
        const gradientState = startCommand('GRADIENT', mixed, new Set()).nextState!;
        const ghost = computeCommandPreview(gradientState, point, mixed).entities.find((e) => e.type === 'gradient');
        const filled = apply(mixed, handleCommandPoint(gradientState, point, mixed, 0.004));
        expect(ghost?.loops).toEqual(area.loops);
        expect(filled.entities.find((e) => e.type === 'gradient')?.loops).toEqual(area.loops);

        const hatchState = createSuperHatchFillState(mixed, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['T'] });
        const preview = computeCommandPreview(hatchState, point, mixed).entities.filter((e) => e.type === 'insert');
        const tiled = apply(mixed, handleCommandPoint(hatchState, point, mixed, 0.004));
        const inserts = tiled.entities.filter((e) => e.type === 'insert');
        expect(inserts.length).toBeGreaterThan(0);
        expect(preview.map((e) => e.position)).toEqual(inserts.map((e) => e.position));
        for (const insert of inserts) {
          let tiles = resolveInsertEntities(insert, tiled);
          if (insert.clipPolygon) tiles = clipEntitiesToPolygon(tiles, insert.clipPolygon, tiled);
          for (const tile of tiles) {
            if (tile.type !== 'polyline') continue;
            expect(tile.vertices.every((p) => Math.hypot(p.x - center.x, p.y - center.y) > hole * 0.998)).toBe(true);
          }
        }
      }
      const edge = { x: center.x + 40.001, y: center.y };
      const original = mixed.entities.find((e) => e.type === 'circle')!;
      const edgeLoops = fillAreaOfShape(mixed, original, edge);
      expect(edgeLoops).toHaveLength(2);
      expect(pointInLoops(center, edgeLoops!)).toBe(false);
      const edgeState = createSuperHatchFillState(mixed, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['T'] });
      const tiled = apply(mixed, handleCommandPoint(edgeState, edge, mixed, 0.004));
      const onEdge = tiled.entities.filter((e) => e.type === 'insert');
      const inside = apply(mixed, handleCommandPoint(edgeState, { x: 239.98, y: 150 }, mixed, 0.004));
      expect(onEdge.map((e) => e.clipPolygon)).toEqual(inside.entities.filter((e) => e.type === 'insert').map((e) => e.clipPolygon));
    }
  });

  it.each([
    { radius: 40, pilot: 1, bolt: 5 }, { radius: 500, pilot: 15, bolt: 20 },
  ])('preserves both holes after SUBTRACT from a retained R$radius circle', ({ radius, pilot, bolt }) => {
    const doc = createBlankDocument('flange', 'mm');
    doc.entities = [circle('flange', 0, 0, radius), circle('pilot', 0, 0, pilot)];
    doc.blocks = { T: tileBlock('T', radius / 10, radius / 10) };
    const converted = apply(doc, finishPickedBoolean('REGION', doc, ['flange'], true));
    const ring = converted.entities.find((e) => e.type === 'region')!;
    const cut = apply(converted, finishPickedBoolean('SUBTRACT', converted, [ring.id, 'pilot']));
    const boltCenter = { x: radius / 2, y: 0 };
    const entities = [...cut.entities, circle('bolt', boltCenter.x, boltCenter.y, bolt)];
    for (const hatchIslandMode of ['normal', 'outer', 'ignore'] as const) {
      const current = { ...cut, entities, settings: { ...cut.settings, hatchIslandMode } };
      const angle = Math.PI / 64;
      for (const point of [{ x: -radius / 2, y: 0 }, { x: (radius - 0.02) * Math.cos(angle), y: (radius - 0.02) * Math.sin(angle) }]) {
        const area = detectFillArea(current, point);
        expect(area.loops).toHaveLength(hatchIslandMode === 'ignore' ? 2 : 3);
        expect(pointInLoops({ x: 0, y: 0 }, area.loops!)).toBe(false);
        expect(pointInLoops(boltCenter, area.loops!)).toBe(hatchIslandMode === 'ignore');
        const gradient = startCommand('GRADIENT', current, new Set()).nextState!;
        expect(computeCommandPreview(gradient, point, current).entities.find((e) => e.type === 'gradient')?.loops).toEqual(area.loops);
        const hatch = startCommand('HATCH', current, new Set()).nextState!;
        const hatched = apply(current, handleCommandPoint(hatch, point, current, 0.004));
        expect(hatched.entities.find((e) => e.type === 'hatch')?.loops).toEqual(area.loops);
        const superHatch = createSuperHatchFillState(current, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['T'] });
        const inside = apply(current, handleCommandPoint(superHatch, point, current, 0.004));
        const onEdge = apply(current, handleCommandPoint(superHatch, { x: radius + 0.001, y: 0 }, current, 0.004));
        const inserts = inside.entities.filter((e) => e.type === 'insert');
        expect(inserts.length).toBeGreaterThan(0);
        expect(inserts.map((e) => e.clipPolygon))
          .toEqual(onEdge.entities.filter((e) => e.type === 'insert').map((e) => e.clipPolygon));
      }
    }
  });

  it.each([65, 256])('keeps the larger cutout in a %i-point REGION in both selection orders', (segments) => {
    const doc = createBlankDocument('coincident circles', 'mm');
    doc.blocks = { T: tileBlock('T', 4, 4) };
    const outer = circle('outer', 0, 0, 40);
    const sample = (radius: number, phase = 0) => Array.from({ length: segments }, (_, i) => {
      const angle = phase + 2 * Math.PI * i / segments;
      return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
    });
    const small: CadEntity = { ...base, id: 'small', type: 'region', loops: [sample(40, 0.013), sample(1).reverse()] };
    const large: CadEntity = { ...base, id: 'large', type: 'region', loops: [sample(40, 0.015), sample(6).reverse()] };
    const options = { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['T'] };
    const edgePick = { x: 40.001, y: 0 };
    const cutout = { x: 3, y: 0 };
    const material = { x: 7, y: 0 };
    for (const entities of [[outer, small, large], [outer, large, small], [small, large], [large, small]]) {
      const current = { ...doc, entities };
      const pick = { x: entities.includes(outer) ? 39.999 : 30, y: 0 };
      const inside = detectFillArea(current, pick).loops!;
      for (const shape of entities) expect(fillAreaOfShape(current, shape, edgePick)).toEqual(inside);
      expect(pointInLoops(cutout, inside)).toBe(false);
      expect(pointInLoops(material, inside)).toBe(true);
      const selection = new Set(entities.map(({ id }) => id));
      for (const [command, type] of [['HATCH', 'hatch'], ['GRADIENT', 'gradient']] as const) {
        const selected = startCommand(command, current, selection);
        const started = startCommand(command, current, new Set()).nextState!;
        for (const result of [selected, handleCommandPoint(started, pick, current, 0.1)]) {
          const fill = apply(current, result).entities.find((e) => e.type === 'hatch' || e.type === 'gradient');
          expect(result.pushUndo).toBe(true);
          expect(fill?.type).toBe(type);
          expect(fill?.loops).toEqual(inside);
        }
      }
      const [area] = groupSelectedFillAreas(entities);
      const superHatch = createSuperHatchFillState(current, options);
      const inserts = apply(current, applySuperHatchFill(current, area, options, {})).entities.filter((e) => e.type === 'insert');
      expect(pointInLoops(cutout, area)).toBe(false);
      expect(inserts.length).toBeGreaterThan(0);
      for (const point of [pick, edgePick]) {
        const placed = apply(current, handleCommandPoint(superHatch, point, current, 0.1)).entities.filter((e) => e.type === 'insert');
        expect(placed.map((e) => e.clipPolygon)).toEqual(inserts.map((e) => e.clipPolygon));
      }
    }
  });

  it('uses the straight edges of a 64-sided REGION and its 64-sided cutout for point picks', async () => {
    const { parseDxf, writeDxf } = await import('@dxf/index');
    const at = (radius: number, angle: number) => ({ x: radius * Math.cos(angle), y: radius * Math.sin(angle) });
    const polygon = (id: string, radius: number): CadEntity => ({
      ...base, id, type: 'polyline', closed: true,
      vertices: Array.from({ length: 64 }, (_, i) => at(radius, i * Math.PI / 32)),
    });
    const doc = createBlankDocument('faceted region', 'mm');
    doc.entities = [polygon('outer', 5000)];
    const region = apply(doc, finishPickedBoolean('REGION', doc, ['outer']));
    const outside = at(4997, Math.PI / 64);
    const inside = at(4990, Math.PI / 64);
    const cutter = polygon('cutter', 4000);
    const plate = { ...region, entities: [...region.entities, cutter] };
    const cut = apply(plate, finishPickedBoolean('SUBTRACT', plate, plate.entities.map((e) => e.id)));
    const cases = [
      { source: region, point: outside, covered: false },
      { source: region, point: inside, covered: true },
      { source: cut, point: at(3997, Math.PI / 64), covered: true },
      { source: cut, point: at(3990, Math.PI / 64), covered: false },
      {
        source: { ...cut, entities: [...cut.entities, circle('bolt', 3830, 0, 20)] },
        point: at(3997, Math.PI / 64),
        covered: true,
      },
    ];
    for (const { source, point, covered } of cases) {
      const reopened = parseDxf(writeDxf(source), 'faceted.dxf');
      const outline = reopened.entities.find((e) => e.type === 'region')!;
      expect(pointInLoops(point, outline.loops)).toBe(covered);
      for (const command of ['HATCH', 'GRADIENT'] as const) {
        resetFillAreaHoverCache();
        const started = startCommand(command, reopened, new Set()).nextState!;
        const ghost = computeCommandPreview(started, point, reopened).entities.length > 0;
        const result = handleCommandPoint(started, point, reopened, 0.01);
        const fill = apply(reopened, result).entities.find((e) => e.type === 'hatch' || e.type === 'gradient');
        const label = `${command} at (${point.x.toFixed(3)}, ${point.y.toFixed(3)})`;
        expect(ghost, `${label} preview`).toBe(covered);
        expect(Boolean(fill), `${label} commit`).toBe(covered);
        if (fill) expect(pointInLoops(point, fill.loops)).toBe(true);
      }
    }
  });

  it('keeps both straight boundaries of a narrow REGION ring when filling or exporting it', async () => {
    const { parseDxf, writeDxf } = await import('@dxf/index');
    const pointAt = (radius: number, angle: number) => ({ x: radius * Math.cos(angle), y: radius * Math.sin(angle) });
    const polygon = (id: string, radius: number): CadEntity => ({
      ...base, id, type: 'polyline', closed: true,
      vertices: Array.from({ length: 64 }, (_, i) => pointAt(radius, i * Math.PI / 32)),
    });
    const doc = createBlankDocument('straight ring', 'mm');
    doc.entities = [polygon('outer', 5000)];
    const region = apply(doc, finishPickedBoolean('REGION', doc, ['outer']));
    const source = { ...region, entities: [...region.entities, polygon('cutout', 4995)] };
    const cut = apply(source, finishPickedBoolean('SUBTRACT', source, source.entities.map((e) => e.id)));
    const reopened = parseDxf(writeDxf(cut), 'straight-ring.dxf');
    const [outline] = reopened.entities.filter((e) => e.type === 'region');
    const material = pointAt(4991, Math.PI / 64);
    const outside = pointAt(4997, Math.PI / 64);
    expect(outline.loops.map((loop) => loop.length)).toEqual([64, 64]);
    expect(pointInLoops(material, outline.loops)).toBe(true);
    expect(pointInLoops(outside, outline.loops)).toBe(false);
    for (const hatchIslandMode of ['normal', 'outer', 'ignore'] as const) {
      const current = { ...reopened, settings: { ...reopened.settings, hatchIslandMode } };
      for (const command of ['HATCH', 'GRADIENT'] as const) {
        const started = startCommand(command, current, new Set()).nextState!;
        resetFillAreaHoverCache();
        expect(computeCommandPreview(started, material, current).entities.length).toBeGreaterThan(0);
        resetFillAreaHoverCache();
        expect(computeCommandPreview(started, outside, current).entities).toHaveLength(0);
        expect(handleCommandPoint(started, outside, current, 0.01).pushUndo).not.toBe(true);
        for (const result of [
          handleCommandPoint(started, material, current, 0.01),
          handleCommandPoint(started, pointAt(4997, 0), current, 0.01),
          startCommand(command, current, new Set([outline.id])),
        ]) {
          expect(result.pushUndo).toBe(true);
          const exported = parseDxf(writeDxf(apply(current, result)), 'straight-ring-fill.dxf');
          const fill = exported.entities.find((e) => e.type === 'hatch' || e.type === 'gradient')!;
          expect(fill.loops.map((loop) => loop.length)).toEqual([64, 64]);
          expect(pointInLoops(material, fill.loops)).toBe(true);
          expect(pointInLoops(outside, fill.loops)).toBe(false);
        }
      }
    }
    const [ringArea] = groupSelectedFillAreas([outline, circle('distant', 11000, 0, 40)]);
    expect(ringArea.map((loop) => loop.length)).toEqual([64, 64]);
  });

  it.each([
    { segments: 64, inner: 4995, islandCenter: { x: 0, y: 0 }, radius: 4803, gap: { x: 4900, y: 0 } },
    { segments: 64, inner: 4995, islandCenter: { x: 0, y: 0 }, radius: 4950, gap: { x: 4980, y: 0 } },
    { segments: 64, inner: 4995, islandCenter: { x: 4982.441193506692, y: 244.77163999860838 }, radius: 0.25, gap: { x: 0, y: 0 } },
    { segments: 256, inner: 4999.7, islandCenter: { x: 0, y: 0 }, radius: 4987.8, gap: { x: 4993, y: 0 } },
  ])('keeps the explicit $segments-point ring and the separate R$radius island', async ({ segments, inner, islandCenter, radius, gap }) => {
    const { parseDxf, writeDxf } = await import('@dxf/index');
    const at = (r: number, angle: number) => ({ x: r * Math.cos(angle), y: r * Math.sin(angle) });
    const polygon = (id: string, r: number): CadEntity => ({
      ...base, id, type: 'polyline', closed: true,
      vertices: Array.from({ length: segments }, (_, i) => at(r, i * 2 * Math.PI / segments)),
    });
    const doc = createBlankDocument('ring with separate island', 'mm');
    doc.entities = segments === 64
      ? [polygon('outer', 5000), polygon('inner', inner)]
      : [circle('outer', 0, 0, 5000), circle('inner', 0, 0, inner)];
    const cut = apply(doc, finishPickedBoolean('SUBTRACT', doc, ['outer', 'inner']));
    const reopened = parseDxf(writeDxf({ ...cut, entities: [...cut.entities, circle('island', islandCenter.x, islandCenter.y, radius)] }), 'ring-with-island.dxf');
    const angle = Math.PI / segments;
    const chordRadius = 5000 * Math.cos(angle);
    const material = at((5000 + inner) * Math.cos(angle) / 2, angle);
    const outside = at((chordRadius + 5000) / 2, angle);
    for (const command of ['HATCH', 'GRADIENT'] as const) {
      const started = startCommand(command, reopened, new Set()).nextState!;
      resetFillAreaHoverCache();
      expect(computeCommandPreview(started, material, reopened).entities.length).toBeGreaterThan(0);
      for (const result of [
        handleCommandPoint(started, material, reopened, 0.01),
        handleCommandPoint(started, at((5000 + inner) / 2, 0), reopened, 0.01),
        startCommand(command, reopened, new Set(reopened.entities.map((entity) => entity.id))),
      ]) {
        expect(result.pushUndo).toBe(true);
        const exported = parseDxf(writeDxf(apply(reopened, result)), 'ring-with-island-fill.dxf');
        const fill = exported.entities.find((e) => e.type === 'hatch' || e.type === 'gradient')!;
        expect(fill.loops.map((loop) => loop.length)).toEqual([segments, segments, 64]);
        expect(pointInLoops(material, fill.loops)).toBe(true);
        expect(pointInLoops(outside, fill.loops)).toBe(false);
        expect(pointInLoops(gap, fill.loops)).toBe(false);
        expect(pointInLoops(islandCenter, fill.loops)).toBe(true);
      }
    }
  });

  it('covers the pick between the retained native circle and the coincident REGION chords', async () => {
    const { parseDxf, writeDxf } = await import('@dxf/index');
    const doc = createBlankDocument('retained circle', 'mm');
    const retained = circle('outer', 200, 150, 40);
    const sample = (radius: number, phase = 0) => Array.from({ length: 65 }, (_, i) => {
      const a = phase + 2 * Math.PI * i / 65;
      return { x: 200 + radius * Math.cos(a), y: 150 + radius * Math.sin(a) };
    });
    const small = { ...base, id: 'small', type: 'region' as const, loops: [sample(40, 0.013), sample(1).reverse()] };
    const large = { ...base, id: 'large', type: 'region' as const, loops: [sample(40, 0.015), sample(6).reverse()] };
    const pick = { x: 239.921854, y: 151.961235 };
    const phasePick = { x: 239.9949882241621, y: 150.4908369883522 };
    const nearEdge = { x: 200 + 39.99995 * Math.cos(Math.PI / 256), y: 150 - 39.99995 * Math.sin(Math.PI / 256) };
    const cutout = { x: 203, y: 150 };
    expect(pointInLoops(pick, small.loops)).toBe(false);
    expect(pointInLoops(pick, large.loops)).toBe(false);
    for (const entities of [[retained, small, large], [retained, large, small]]) {
      const current = parseDxf(writeDxf({ ...doc, entities }), 'coincident-circles.dxf');
      for (const command of ['HATCH', 'GRADIENT'] as const) {
        for (const point of [pick, phasePick, nearEdge]) {
          const started = startCommand(command, current, new Set()).nextState!;
          resetFillAreaHoverCache();
          const preview = computeCommandPreview(started, point, current).entities;
          expect(preview.length).toBeGreaterThan(0);
          const result = handleCommandPoint(started, point, current, 0.01);
          expect(result.pushUndo).toBe(true);
          const exported = parseDxf(writeDxf(apply(current, result)), 'coincident-fill.dxf');
          const fill = exported.entities.find((e) => e.type === 'hatch' || e.type === 'gradient')!;
          expect(fill.loops).toHaveLength(2);
          expect(pointInLoops(point, fill.loops)).toBe(true);
          expect(pointInLoops({ x: 230, y: 150 }, fill.loops)).toBe(true);
          expect(pointInLoops(cutout, fill.loops)).toBe(false);
        }
      }
    }
  });

  it.each([false, true])('keeps a circle beyond a straight REGION edge separate (cutout %s)', async (cutout) => {
    const { parseDxf, writeDxf } = await import('@dxf/index');
    const at = (r: number, angle: number) => ({ x: r * Math.cos(angle), y: r * Math.sin(angle) });
    const sample = (r: number) => Array.from({ length: 64 }, (_, i) => at(r, i * Math.PI / 32));
    const doc = createBlankDocument('disjoint disk beyond straight edge', 'mm');
    const diskCenter = at(4997, Math.PI / 64);
    doc.entities = [
      { ...base, id: 'region', type: 'region', loops: cutout ? [sample(5000), sample(4995).reverse()] : [sample(5000)] },
      circle('disk', diskCenter.x, diskCenter.y, 0.25),
    ];
    const reopened = parseDxf(writeDxf(doc), 'disjoint-disk.dxf');
    const material = at(4991, Math.PI / 64);
    const gap = at(4997, Math.PI / 64 + 0.001);
    const areas = groupSelectedFillAreas(reopened.entities);
    expect(areas).toHaveLength(2);
    expect(areas.flat().every((loop) => loop.length === 64)).toBe(true);
    expect(areas.some((area) => pointInLoops(material, area) && !pointInLoops(diskCenter, area))).toBe(true);
    expect(areas.some((area) => pointInLoops(diskCenter, area) && !pointInLoops(material, area))).toBe(true);
    for (const command of ['HATCH', 'GRADIENT'] as const) {
      const result = startCommand(command, reopened, new Set(reopened.entities.map((entity) => entity.id)));
      expect(result.pushUndo).toBe(true);
      const exported = parseDxf(writeDxf(apply(reopened, result)), 'disjoint-disk-fill.dxf');
      const fill = exported.entities.find((e) => e.type === 'hatch' || e.type === 'gradient')!;
      expect(fill.loops).toHaveLength(cutout ? 3 : 2);
      expect(pointInLoops(material, fill.loops)).toBe(true);
      expect(pointInLoops(diskCenter, fill.loops)).toBe(true);
      expect(pointInLoops(gap, fill.loops)).toBe(false);
    }
  });

  it.each([4800, 3830])('preserves the straight REGION outline with an interior bolt at X=%i', async (boltX) => {
    const { parseDxf, writeDxf } = await import('@dxf/index');
    const at = (r: number, angle: number) => ({ x: r * Math.cos(angle), y: r * Math.sin(angle) });
    const doc = createBlankDocument('faceted plate with bolt', 'mm');
    const polygon: CadEntity = { ...base, id: 'plate', type: 'polyline', closed: true,
      vertices: Array.from({ length: 64 }, (_, i) => at(5000, i * Math.PI / 32)) };
    doc.entities = [polygon];
    const region = apply(doc, finishPickedBoolean('REGION', doc, [polygon.id]));
    const reopened = parseDxf(writeDxf({ ...region, entities: [...region.entities, circle('bolt', boltX, 0, 20)] }), 'faceted-plate.dxf');
    const material = at(4991, Math.PI / 64);
    const outside = at(4997, Math.PI / 64);
    const opposite = at(4997, Math.PI + Math.PI / 64);
    for (const command of ['HATCH', 'GRADIENT'] as const) {
      const started = startCommand(command, reopened, new Set()).nextState!;
      resetFillAreaHoverCache();
      expect(computeCommandPreview(started, outside, reopened).entities).toHaveLength(0);
      for (const result of [
        handleCommandPoint(started, material, reopened, 0.01),
        startCommand(command, reopened, new Set(reopened.entities.map((entity) => entity.id))),
      ]) {
        expect(result.pushUndo).toBe(true);
        const exported = parseDxf(writeDxf(apply(reopened, result)), 'faceted-plate-fill.dxf');
        const fill = exported.entities.find((e) => e.type === 'hatch' || e.type === 'gradient')!;
        expect(fill.loops.map((loop) => loop.length)).toEqual([64, 64]);
        expect(pointInLoops(material, fill.loops)).toBe(true);
        expect(pointInLoops(outside, fill.loops)).toBe(false);
        expect(pointInLoops(opposite, fill.loops)).toBe(false);
        expect(pointInLoops({ x: boltX, y: 0 }, fill.loops)).toBe(false);
      }
    }
  });

  it('keeps a bolt crossing one straight cutout edge from rounding the rest of the cutout', async () => {
    const { parseDxf, writeDxf } = await import('@dxf/index');
    const at = (r: number, angle: number) => ({ x: r * Math.cos(angle), y: r * Math.sin(angle) });
    const sample = (r: number) => Array.from({ length: 64 }, (_, i) => at(r, i * Math.PI / 32));
    const angle = Math.PI / 64;
    const bolt = at(3979, angle);
    const doc = createBlankDocument('faceted cutout with a nearby bolt', 'mm');
    doc.entities = [
      { ...base, id: 'plate', type: 'region', loops: [sample(5000), sample(4000).reverse()] },
      circle('bolt', bolt.x, bolt.y, 20),
    ];
    const reopened = parseDxf(writeDxf(doc), 'faceted-cutout.dxf');
    const material = at(3997, angle + 0.02);
    for (const command of ['HATCH', 'GRADIENT'] as const) {
      const started = startCommand(command, reopened, new Set()).nextState!;
      const click = handleCommandPoint(started, { x: 4500, y: 0 }, reopened, 0.01);
      for (const result of [
        click,
        startCommand(command, reopened, new Set(reopened.entities.map((entity) => entity.id))),
      ]) {
        expect(result.pushUndo).toBe(true);
        const exported = parseDxf(writeDxf(apply(reopened, result)), 'faceted-cutout-fill.dxf');
        const fill = exported.entities.find((e) => e.type === 'hatch' || e.type === 'gradient')!;
        expect(fill.loops).toHaveLength(2);
        if (result === click) expect(fill.loops.map((loop) => loop.length)).toEqual([64, 64]);
        expect(pointInLoops(material, fill.loops)).toBe(true);
        expect(pointInLoops({ x: 0, y: 0 }, fill.loops)).toBe(false);
        expect(pointInLoops(bolt, fill.loops)).toBe(false);
      }
    }
  });

  it.each([false, true])('keeps a disk crossing one straight REGION edge from becoming a hole (cutout %s)', async (cutout) => {
    const { parseDxf, writeDxf } = await import('@dxf/index');
    const at = (r: number, angle: number) => ({ x: r * Math.cos(angle), y: r * Math.sin(angle) });
    const sample = (r: number) => Array.from({ length: 64 }, (_, i) => at(r, i * Math.PI / 32));
    const angle = Math.PI / 64;
    const bolt = at(4994, angle);
    const doc = createBlankDocument('faceted plate with a disk crossing one edge', 'mm');
    doc.entities = [
      { ...base, id: 'plate', type: 'region', loops: cutout ? [sample(5000), sample(4995).reverse()] : [sample(5000)] },
      circle('bolt', bolt.x, bolt.y, 0.25),
    ];
    const reopened = parseDxf(writeDxf(doc), 'faceted-edge.dxf');
    const pick = at(4991, angle);
    const material = at(4993.9, angle);
    const overhang = at(4994.1, angle);
    const gap = at(4997, angle + 0.01);
    for (const command of ['HATCH', 'GRADIENT'] as const) {
      const started = startCommand(command, reopened, new Set()).nextState!;
      const click = handleCommandPoint(started, pick, reopened, 0.01);
      const selection = startCommand(command, reopened, new Set(reopened.entities.map((entity) => entity.id)));
      for (const result of [click, selection]) {
        expect(result.pushUndo).toBe(true);
        const exported = parseDxf(writeDxf(apply(reopened, result)), 'faceted-edge-fill.dxf');
        const fill = exported.entities.find((e) => e.type === 'hatch' || e.type === 'gradient')!;
        expect(fill.loops).toHaveLength(cutout ? 2 : 1);
        expect(pointInLoops(material, fill.loops)).toBe(true);
        expect(pointInLoops(overhang, fill.loops)).toBe(result === selection);
        expect(pointInLoops(gap, fill.loops)).toBe(false);
      }
    }
  });

  it.each([
    { tangentTo: 'solid outer', hasHole: false, chordRadius: 100, expectedCenter: false },
    { tangentTo: 'ring outer', hasHole: true, chordRadius: 100, expectedCenter: false },
    { tangentTo: 'ring cutout', hasHole: true, chordRadius: 70, expectedCenter: true },
  ])('keeps fill parity at internal tangency to the middle of a $tangentTo chord', async ({ hasHole, chordRadius, expectedCenter }) => {
    const { parseDxf, writeDxf } = await import('@dxf/index');
    const angle = Math.PI / 64;
    const sample = (radius: number) => Array.from({ length: 64 }, (_, i) => ({
      x: radius * Math.cos(angle + i * 2 * angle), y: radius * Math.sin(angle + i * 2 * angle),
    }));
    const doc = createBlankDocument('region tangent to a circle', 'mm');
    const region = { ...base, id: 'plate', type: 'region' as const, loops: hasHole ? [sample(100), sample(70).reverse()] : [sample(100)] };
    const radius = 1.25;
    const center = { x: chordRadius * Math.cos(angle) - radius, y: 0 };
    const tangent = circle('tangent', center.x, center.y, radius);
    const material = { x: 85, y: 0 };
    const outside = { x: 100 * Math.cos(angle) + 0.01, y: 2.5 };
    for (const entities of [[region, tangent], [tangent, region]]) {
      const current = parseDxf(writeDxf({ ...doc, entities }), 'tangent-chord.dxf');
      for (const command of ['HATCH', 'GRADIENT'] as const) {
        const started = startCommand(command, current, new Set()).nextState!;
        resetFillAreaHoverCache();
        for (const result of [
          handleCommandPoint(started, material, current, 0.01),
          startCommand(command, current, new Set(current.entities.map((entity) => entity.id))),
        ]) {
          expect(result.pushUndo).toBe(true);
          const exported = parseDxf(writeDxf(apply(current, result)), 'tangent-fill.dxf');
          const fill = exported.entities.find((e) => e.type === 'hatch' || e.type === 'gradient')!;
          expect(fill.loops.map((loop) => loop.length)).toEqual(hasHole ? [64, 64, 64] : [64, 64]);
          expect(pointInLoops(center, fill.loops)).toBe(expectedCenter);
          expect(pointInLoops(material, fill.loops)).toBe(true);
          expect(pointInLoops(outside, fill.loops)).toBe(false);
        }
      }
    }
  });

  it.each([
    { size: 0.3, centerX: 0.2, radius: 0.1 },
    { size: 199.759091241, centerX: 198.459091241, radius: 1.3 },
    { size: 100 / 3, centerX: 50 / 3, radius: 50 / 3 },
  ])('preserves a tangent hole when decimal addition exceeds its host bounds ($size, $radius)', async ({ size, centerX, radius }) => {
    const { parseDxf, writeDxf } = await import('@dxf/index');
    const doc = createBlankDocument('decimal tangent', 'mm');
    const region = { ...base, id: 'plate', type: 'region' as const, loops: [[
      { x: 0, y: 0 }, { x: size, y: 0 }, { x: size, y: size }, { x: 0, y: size },
    ]] };
    const center = { x: centerX, y: size / 2 };
    const tangent = circle('tangent', center.x, center.y, radius);
    const material = { x: size / 12, y: size / 12 };
    for (const entities of [[region, tangent], [tangent, region]]) {
      const documents = [{ ...doc, entities }, parseDxf(writeDxf({ ...doc, entities }), 'decimal-tangent.dxf')];
      const variants = documents.flatMap((current) => (['normal', 'outer'] as const).map((hatchIslandMode) => ({
        ...current, settings: { ...current.settings, hatchIslandMode },
      })));
      for (const current of variants) {
        const areas = groupSelectedFillAreas(current.entities);
        expect(areas).toHaveLength(1);
        expect(areas[0].map((loop) => loop.length)).toEqual([4, 64]);
        expect(countSelectedHoles(current.entities, areas)).toBe(1);
        resetFillAreaHoverCache();
        const hovered = hoverFillArea(current, material)!;
        expect(hovered).toHaveLength(2);
        expect(pointInLoops(center, hovered)).toBe(false);
        for (const command of ['HATCH', 'GRADIENT'] as const) {
          const started = startCommand(command, current, new Set()).nextState!;
          for (const result of [
            handleCommandPoint(started, material, current, 0.01),
            startCommand(command, current, new Set(current.entities.map((entity) => entity.id))),
          ]) {
            expect(result.pushUndo).toBe(true);
            const exported = parseDxf(writeDxf(apply(current, result)), 'decimal-tangent-fill.dxf');
            const fill = exported.entities.find((e) => e.type === 'hatch' || e.type === 'gradient')!;
            expect(fill.loops.map((loop) => loop.length)).toEqual([4, 64]);
            expect(pointInLoops(material, fill.loops)).toBe(true);
            expect(pointInLoops(center, fill.loops)).toBe(false);
          }
        }
      }
    }
  });

  it.each([false, true])('tiles a fraction-sized plate once around its tangent hole (island %s)', async (hasIsland) => {
    const { parseDxf, writeDxf } = await import('@dxf/index');
    const size = 100 / 3;
    const radius = size / 2;
    const center = { x: radius, y: radius };
    const doc = createBlankDocument('selected plate with a tangent hole', 'mm');
    doc.blocks = { TILE3: tileBlock('TILE3', 3, 3) };
    const plate = { ...base, id: 'plate', type: 'region' as const, loops: [[
      { x: 0, y: 0 }, { x: size, y: 0 }, { x: size, y: size }, { x: 0, y: size },
    ]] };
    const entities = [plate, circle('hole', center.x, center.y, radius)];
    if (hasIsland) entities.push(circle('island', center.x, center.y, 5));
    const options = { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['TILE3'], spacingX: 0, spacingY: 0 };
    for (const sources of [entities, [...entities].reverse()]) {
      const current = parseDxf(writeDxf({ ...doc, entities: sources }), 'fraction-plate.dxf');
      const areas = groupSelectedFillAreas(current.entities);
      expect(areas).toHaveLength(hasIsland ? 2 : 1);
      expect(countSelectedHoles(current.entities, areas)).toBe(1);
      let tiled = current;
      for (const area of areas) tiled = apply(tiled, applySuperHatchFill(tiled, area, options, {}));
      const inserts = tiled.entities.filter((e): e is InsertEntity => e.type === 'insert');
      expect(inserts.length).toBeGreaterThan(0);
      expect(new Set(inserts.map((insert) => insert.groupId)).size).toBe(hasIsland ? 2 : 1);
      // Disconnected clipped fragments can share a tile origin. Whole tiles must occur only once.
      const whole = inserts.filter((insert) => !insert.clipPolygon);
      expect(new Set(whole.map((insert) => `${insert.position.x},${insert.position.y}`)).size).toBe(whole.length);
      for (const insert of inserts) {
        let geometry = resolveInsertEntities(insert, tiled);
        if (insert.clipPolygon) geometry = clipEntitiesToPolygon(geometry, insert.clipPolygon, tiled);
        for (const entity of geometry) {
          const points = entity.type === 'polyline' ? entity.vertices : entity.type === 'line' ? [entity.p1, entity.p2] : [];
          for (let i = 0; i + 1 < points.length; i++) {
            const midpoint = { x: (points[i].x + points[i + 1].x) / 2, y: (points[i].y + points[i + 1].y) / 2 };
            const distance = Math.hypot(midpoint.x - center.x, midpoint.y - center.y);
            expect(distance >= radius * Math.cos(Math.PI / 64) - 1e-6 || hasIsland && distance <= 5 + 1e-6).toBe(true);
          }
        }
      }
    }
  });

  it.each([
    { boundary: 'outer', scale: 100, radius: 1.25, expectedCenter: false },
    { boundary: 'outer', scale: 5000, radius: 1.25, expectedCenter: false },
    { boundary: 'cutout island', scale: 100, radius: 1.25, expectedCenter: true },
    { boundary: 'cutout island', scale: 5000, radius: 2, expectedCenter: true },
    { boundary: 'cutout material', scale: 100, radius: 2, expectedCenter: false },
    { boundary: 'cutout material', scale: 5000, radius: 1.25, expectedCenter: false },
    { boundary: 'cutout material', scale: 200, radius: 0.3, expectedCenter: false },
    { boundary: 'cutout island', scale: 500, radius: 0.7, expectedCenter: true },
    { boundary: 'cutout material', scale: 100, radius: 7 / 9, expectedCenter: false },
    { boundary: 'cutout island', scale: 10, radius: 2 / 3, expectedCenter: true },
    { boundary: 'outer', scale: 100, radius: 7 / 9, expectedCenter: false },
  ].flatMap((testCase) => [0, 5e6, 1e7].map((offset) => ({ ...testCase, offset }))))('preserves rotated $boundary tangencies after DXF rounding (R$scale, r$radius, offset $offset)', async ({ boundary, scale, radius, expectedCenter, offset }) => {
    const { parseDxf, writeDxf } = await import('@dxf/index');
    const doc = createBlankDocument('rotated tangent', 'mm');
    for (const orientation of [0, 2, 8, 11, 16, 32]) {
      const angle = orientation * Math.PI / 32;
      const sample = (r: number) => Array.from({ length: 64 }, (_, i) => ({
        x: offset + r * Math.cos(angle - Math.PI / 64 + i * Math.PI / 32),
        y: -offset + r * Math.sin(angle - Math.PI / 64 + i * Math.PI / 32),
      }));
      const hasCutout = boundary !== 'outer';
      const region = { ...base, id: 'plate', type: 'region' as const,
        loops: hasCutout ? [sample(scale), sample(scale * 0.7).reverse()] : [sample(scale)] };
      const chordRadius = hasCutout ? scale * 0.7 : scale;
      const centerRadius = chordRadius * Math.cos(Math.PI / 64) + (boundary === 'cutout material' ? radius : -radius);
      const center = { x: offset + centerRadius * Math.cos(angle), y: -offset + centerRadius * Math.sin(angle) };
      const tangent = circle('tangent', center.x, center.y, radius);
      const material = { x: offset - 0.85 * scale * Math.cos(angle), y: -offset - 0.85 * scale * Math.sin(angle) };
      const outside = { x: offset + (scale + 0.01) * Math.cos(angle), y: -offset + (scale + 0.01) * Math.sin(angle) };
      for (const entities of [[region, tangent], [tangent, region]]) {
        const current = parseDxf(writeDxf({ ...doc, entities }), 'rotated-tangent.dxf');
        resetFillAreaHoverCache();
        const hovered = hoverFillArea(current, material)!;
        expect(hovered).toHaveLength(hasCutout ? 3 : 2);
        expect(pointInLoops(center, hovered)).toBe(expectedCenter);
        for (const command of ['HATCH', 'GRADIENT'] as const) {
          const started = startCommand(command, current, new Set()).nextState!;
          for (const result of [
            handleCommandPoint(started, material, current, 0.01),
            startCommand(command, current, new Set(current.entities.map((entity) => entity.id))),
          ]) {
            expect(result.pushUndo).toBe(true);
            const exported = parseDxf(writeDxf(apply(current, result)), 'rotated-tangent-fill.dxf');
            const fill = exported.entities.find((e) => e.type === 'hatch' || e.type === 'gradient')!;
            expect(fill.loops.map((loop) => loop.length)).toEqual(hasCutout ? [64, 64, 64] : [64, 64]);
            expect(pointInLoops(center, fill.loops)).toBe(expectedCenter);
            expect(pointInLoops(material, fill.loops)).toBe(true);
            expect(pointInLoops(outside, fill.loops)).toBe(false);
          }
        }
      }
    }
  });

  it('resolves equal-area cutouts on coincident regions consistently when the document order changes', () => {
    const doc = createBlankDocument('equal cutouts', 'mm');
    const sample = (x: number, radius: number) => Array.from({ length: 64 }, (_, i) => ({
      x: x + radius * Math.cos(i * Math.PI / 32),
      y: radius * Math.sin(i * Math.PI / 32),
    }));
    const left = { ...base, id: 'left', type: 'region' as const, loops: [sample(0, 40), sample(-7, 4)] };
    const right = { ...base, id: 'right', type: 'region' as const, loops: [sample(0, 40), sample(7, 4)] };
    for (const entities of [[left, right], [right, left]]) {
      const current = { ...doc, entities };
      const selected = groupSelectedFillAreas(entities)[0];
      const inside = detectFillArea(current, { x: 30, y: 0 }).loops;
      const edge = fillAreaOfShape(current, right, { x: 40.001, y: 0 });
      expect(selected).toEqual(inside);
      expect(edge).toEqual(inside);
      expect(pointInLoops({ x: -7, y: 0 }, selected)).toBe(false);
      expect(pointInLoops({ x: 7, y: 0 }, selected)).toBe(true);
    }
  });

  it.each([
    { excess: -0.001, keep: false }, { excess: -0.001, keep: true },
    { excess: 0.001, keep: false }, { excess: 0.001, keep: true },
  ])('distinguishes a $excess mm grazing crossing from clearance (keep originals $keep)', async ({ excess, keep }) => {
    const doc = gardenDoc();
    const plate = rect('plate', -100, -100, 200, 200);
    if (plate.type !== 'polyline') throw new Error('Expected plate polyline');
    const angle = Math.PI / 64;
    const center = { x: (35 + excess) * Math.cos(angle), y: (35 + excess) * Math.sin(angle) };
    const sample = (p: Point2D, r: number, n: number) => Array.from({ length: n }, (_, i) => ({
      x: p.x + r * Math.cos(2 * Math.PI * i / n), y: p.y + r * Math.sin(2 * Math.PI * i / n),
    }));
    doc.entities = [
      { ...base, id: 'legacy-plate', type: 'region', loops: [plate.vertices, sample({ x: 0, y: 0 }, 40, 256)] },
      { ...base, id: 'candidate-region', type: 'region', loops: [sample(center, 5, 64)] },
    ];
    if (keep) doc.entities.push(circle('candidate', center.x, center.y, 5));
    const { writeDxf, parseDxf } = await import('@dxf/index');
    const reopened = parseDxf(writeDxf(doc), 'grazing.dxf');
    const areas = groupSelectedFillAreas(reopened.entities);
    expect(areas).toHaveLength(excess > 0 ? 1 : 2);
    expect(areas.some((area) => pointInLoops(center, area))).toBe(excess < 0);
  });

  it('recognises a refined boundary with more than 512 samples on both canvas pick paths', () => {
    const doc = gardenDoc();
    const center = { x: 0, y: 0 };
    const angle = 0.031;
    const coarse = sampleArc({ center, radius: 2000, startAngle: angle, endAngle: angle + 2 * Math.PI }, 48).slice(0, -1);
    const outer = { ...base, id: 'old-outer', type: 'region' as const, loops: [coarse] };
    const inner = circle('inner', 0, 0, 1999.9);
    doc.entities = [outer, inner];
    const mixed = apply(doc, finishPickedBoolean('REGION', doc, [inner.id]));
    const pick = { x: 1999.95 * Math.cos(angle), y: 1999.95 * Math.sin(angle) };
    const edge = fillAreaOfShape(mixed, outer, pick);
    const inside = detectFillArea(mixed, pick).loops;
    for (const loops of [edge, inside]) {
      expect(loops).toHaveLength(2);
      expect(loops![0].length).toBeGreaterThan(512);
      expect(pointInLoops(center, loops!)).toBe(false);
    }
  });

  it('retains the fine gradient hole across repeated resizes after a metre DXF round-trip', async () => {
    const { writeDxf, parseDxf } = await import('@dxf/index');
    const doc = createBlankDocument('slab', 'm');
    doc.entities = [rect('plate', -20, -20, 40, 40), circle('cutter', 1.2, 0.8, 0.05)];
    const cut = apply(doc, finishPickedBoolean('SUBTRACT', doc, ['plate', 'cutter'], true));
    let active = parseDxf(writeDxf(cut), 'small.dxf');
    const cutter = active.entities.find((e) => e.type === 'circle')!;
    active = apply(active, startCommand('GRADIENT', active, new Set(active.entities.map((e) => e.id))));
    const gradient = active.entities.find((e) => e.type === 'gradient')!;
    const holeIndex = gradient.associativeIds!.indexOf(cutter.id);
    expect(holeIndex).toBeGreaterThanOrEqual(0);
    for (const radius of [0.5, 0.6, 5, 6]) {
      active = syncAssociativeHatches({ ...active, entities: active.entities.map((e) => e.id === cutter.id ? { ...cutter, radius } : e) });
      const updated = active.entities.find((e) => e.type === 'gradient')!.loops[holeIndex];
      expect(updated).toHaveLength(256);
      expect(Math.max(...updated.map((p) => Math.abs(Math.hypot(p.x - 1.2, p.y - 0.8) - radius)))).toBeLessThan(1e-10);
    }
  });

  it('updates a linked circle without replacing the finer gradient boundary with coarse chords', () => {
    const doc = gardenDoc();
    let cut = apply(doc, finishPickedBoolean('SUBTRACT', doc, ['terrace', 'tree'], true));
    const island = circle('island', 200, 150, 39.96);
    cut.entities.push(island);
    cut = apply(cut, finishPickedBoolean('REGION', cut, [island.id]));
    const picked = new Set(cut.entities.map((e) => e.id));
    const filled = apply(cut, startCommand('GRADIENT', cut, picked));
    const original = filled.entities.find((e) => e.type === 'gradient')!;
    const holeIndex = original.associativeIds!.indexOf('tree');
    expect(holeIndex).toBeGreaterThanOrEqual(0);
    const resized = { ...filled, entities: filled.entities.map((e) => e.id === 'tree' ? { ...e, radius: 44 } : e) };
    const updated = syncAssociativeHatches(resized).entities.find((e) => e.type === 'gradient')!;
    expect(updated.loops[holeIndex]).toHaveLength(original.loops[holeIndex].length);
    expect(Math.max(...updated.loops[holeIndex].map((p) => Math.hypot(p.x - 200, p.y - 150)))).toBeCloseTo(44, 8);
    const angle = Math.PI / 64;
    const rim = { x: 200 + 39.958 * Math.cos(angle), y: 150 + 39.958 * Math.sin(angle) };
    expect(pointInLoops(rim, updated.loops)).toBe(true);
  });

  it('REGION without a selection asks for shapes, then converts them on Enter', () => {
    let doc = gardenDoc();
    const start = startCommand('REGION', doc, new Set());
    expect(start.nextState?.mode).toBe('SELECT');
    expect(start.nextState?.prompt).toMatch(/Click closed shapes/);
    expect(start.nextState?.options.some((o) => o.keyword === 'KEEP')).toBe(true);
    let st = handleCommandPoint(start.nextState!, { x: 400, y: 100 }, doc, 3).nextState!;
    expect(st.entityIds).toEqual(['terrace']);
    const done = handleCommandInput(st, '', doc, null, 3);
    doc = apply(doc, done);
    expect(done.logs?.[0]).toMatch(/region is a filled, closed 2D area/);
    expect(doc.entities.some((e) => e.id === 'terrace')).toBe(false);
    expect(doc.entities.filter((e) => e.type === 'region')).toHaveLength(1);
    st = start.nextState!;
  });

  it('UNION/INTERSECT with "Keep originals" keep the picked shapes and add the result', () => {
    let doc: CadDocument = { ...gardenDoc(), entities: [rect('a', 0, 0, 100, 100), rect('b', 50, 0, 100, 100)] };
    let st = startCommand('UNION', doc, new Set()).nextState!;
    const keep = handleCommandInput(st, 'KEEP', doc, null, 3);
    doc = apply(doc, keep);
    expect(keep.docPatch).toBeUndefined();
    expect(keep.nextState?.options.find((o) => o.keyword === 'KEEP')?.label).toBe('Keep originals: On');
    st = keep.nextState!;
    st = handleCommandPoint(st, { x: 0, y: 50 }, doc, 3).nextState!;
    st = handleCommandPoint(st, { x: 150, y: 50 }, doc, 3).nextState!;
    const res = handleCommandInput(st, '', doc, null, 3);
    doc = apply(doc, res);
    expect(res.logs?.[0]).toContain('area ≈15000 cm²');
    expect(res.logs?.[0]).toMatch(/originals? shape\(s\) were kept/);
    expect(doc.entities.map((e) => e.id)).toEqual(expect.arrayContaining(['a', 'b']));
    expect(doc.entities.filter((e) => e.type === 'region')).toHaveLength(1);

    // Noun-first may opt in too, while the previous command and legacy settings do not carry over.
    const legacy = { ...doc, settings: { ...doc.settings, keepBooleanSources: true } };
    const next = startCommand('INTERSECT', legacy, new Set(['a', 'b'])).nextState!;
    expect(next.prompt).toContain('this run replaces originals');
    expect(next.options[0].label).toBe('Done · Replace originals');
    const inter = finishPickedBoolean('INTERSECT', doc, ['a', 'b'], true);
    const after = apply(doc, inter);
    expect(after.entities.filter((e) => e.id === 'a' || e.id === 'b')).toHaveLength(2);
  });

  it('without "Keep originals" the log says the originals were replaced', () => {
    const doc: CadDocument = { ...gardenDoc(), entities: [rect('a', 0, 0, 100, 100), rect('b', 50, 0, 100, 100)] };
    const res = finishPickedBoolean('UNION', doc, ['a', 'b']);
    expect(res.logs?.[0]).toMatch(/replaced \(Ctrl\+Z undoes; turn on "Keep originals"/);
    expect(apply(doc, res).entities.some((e) => e.id === 'a')).toBe(false);
  });

  it('SUBTRACT verb-first: step 1 picks the base, step 2 the holes', () => {
    let doc = gardenDoc();
    let st = startCommand('SUBTRACT', doc, new Set()).nextState!;
    expect(st.mode).toBe('PICK_BASE');
    expect(isObjectPickStep(st)).toBe(true);
    expect(st.prompt).toMatch(/step 1 of 2: Click the shape to cut FROM/);
    st = handleCommandPoint(st, { x: 0, y: 150 }, doc, 3).nextState!;
    expect(st.mode).toBe('SELECT');
    expect(st.entityIds).toEqual(['terrace']);
    expect(st.prompt).toMatch(/step 2 of 2/);
    st = handleCommandPoint(st, { x: 240, y: 150 }, doc, 3).nextState!;
    expect(st.entityIds).toEqual(['terrace', 'tree']);
    const res = handleCommandInput(st, '', doc, null, 3);
    doc = apply(doc, res);
    const reg = doc.entities.find((e) => e.type === 'region');
    expect(reg && reg.type === 'region' ? reg.loops.length : 0).toBe(2);
  });

  it('SUBTRACT step 2 never loses the base: click again, drag box, Window and ALL keep it first', () => {
    // Hole drawn before the base, so doc order differs from the pick order.
    const doc: CadDocument = { ...gardenDoc(), entities: [circle('tree', 200, 150, 40), rect('terrace', 0, 0, 400, 300)] };
    const baseStep = () => handleCommandPoint(startCommand('SUBTRACT', doc, new Set()).nextState!, { x: 0, y: 150 }, doc, 3).nextState!;
    expect(baseStep().entityIds).toEqual(['terrace']);
    // Clicking the base again does not toggle it off.
    const again = handleCommandPoint(baseStep(), { x: 0, y: 150 }, doc, 3);
    expect(again.nextState?.entityIds).toEqual(['terrace']);
    // Mouse drag box over everything (base included).
    const drag = handleCommandPoint(baseStep(), { x: -10, y: -10 }, doc, 3, { selectBoxTo: { x: 410, y: 310 }, selectBoxCrossing: false });
    expect(drag.nextState?.entityIds).toEqual(['terrace', 'tree']);
    // Typed Window.
    let w = handleCommandInput(baseStep(), 'W', doc, null, 3).nextState!;
    w = handleCommandInput(w, '-10,-10', doc, null, 3).nextState!;
    w = handleCommandInput(w, '410,310', doc, null, 3).nextState!;
    expect(w.entityIds).toEqual(['terrace', 'tree']);
    // Typed ALL: the base picked in step 1 stays the shape to cut FROM.
    const all = handleCommandInput(baseStep(), 'ALL', doc, null, 3);
    expect(all.nextState?.entityIds).toEqual(['terrace', 'tree']);
    const cut = apply(doc, handleCommandInput(all.nextState!, '', doc, null, 3));
    const reg = cut.entities.find((e) => e.type === 'region');
    expect(reg && reg.type === 'region' ? reg.loops.length : 0).toBe(2);
  });

  it('SUBTRACT in the wrong order explains the order and changes nothing', () => {
    const doc = gardenDoc();
    const res = finishPickedBoolean('SUBTRACT', doc, ['tree', 'terrace']);
    expect(res.docPatch).toBeUndefined();
    expect(res.logs?.[0]).toMatch(/Nothing would be left/);
    expect(res.logs?.[0]).toMatch(/Wrong order\? Pick the base shape first, then the hole/);
    expect(res.nextState?.mode).toBe('PICK_BASE');
    expect(res.selection?.size).toBe(0);
    const base = handleCommandPoint(res.nextState!, { x: 0, y: 150 }, doc, 3).nextState!;
    const cutters = handleCommandPoint(base, { x: 240, y: 150 }, doc, 3).nextState!;
    expect(handleCommandInput(cutters, '', doc, null, 3).docPatch).toBeDefined();
  });

  it('SUBTRACT with a cutter outside the base does not delete anything', () => {
    const doc: CadDocument = { ...gardenDoc(), entities: [rect('a', 0, 0, 100, 100), circle('far', 500, 500, 10)] };
    const res = finishPickedBoolean('SUBTRACT', doc, ['a', 'far']);
    expect(res.docPatch).toBeUndefined();
    expect(res.logs?.[0]).toMatch(/do not overlap/);
  });

  it('UNION/INTERSECT messages never mention SUBTRACT', () => {
    const doc = gardenDoc();
    const one = startCommand('UNION', doc, new Set(['terrace']));
    expect(one.nextState?.mode).toBe('SELECT');
    expect(one.nextState?.entityIds).toEqual(['terrace']);
    const enter = handleCommandInput(one.nextState!, '', doc, null, 3);
    expect(enter.logs?.join(' ')).not.toMatch(/SUBTRACT/);
    expect(enter.logs?.join(' ')).toMatch(/UNION: Needs at least 2 closed shapes/);
    const apart: CadDocument = { ...doc, entities: [circle('c1', 0, 0, 10), circle('c2', 100, 0, 10)] };
    const inter = finishPickedBoolean('INTERSECT', apart, ['c1', 'c2']);
    expect(inter.logs?.[0]).toMatch(/do not overlap, so they have nothing in common/);
    expect(inter.logs?.[0]).not.toMatch(/SUBTRACT/);
  });
});

describe('SUPERHATCH — holes, custom items, material list', () => {
  const opts = { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['FLISE'], spacingX: 0, spacingY: 0 };

  it('opens the SuperHatch dialog (never a dead end)', () => {
    const res = startCommand('SUPERHATCH', gardenDoc(), new Set());
    expect(res.openDialog).toBe('superhatch');
  });

  it('fills a terrace with a hole: no tile geometry inside the tree circle', () => {
    let doc = gardenDoc();
    const st = createSuperHatchFillState(doc, opts);
    // Live preview before the click.
    const prev = computeCommandPreview(st, { x: 20, y: 20 }, doc);
    expect(prev.entities.filter((e) => e.type === 'insert').length).toBeGreaterThan(40);
    const res = handleCommandPoint(st, { x: 20, y: 20 }, doc, 3);
    expect(res.logs?.[0]).toMatch(/× FLISE \(\d+ whole \+ \d+ cut\) · area 11\.\d\d m²/);
    expect(res.nextState?.mode).toBe('FILL'); // keeps filling more areas
    doc = apply(doc, res);
    const inserts = doc.entities.filter((e): e is InsertEntity => e.type === 'insert');
    expect(inserts.length).toBeGreaterThan(40);
    expect(new Set(inserts.map((i) => i.groupId)).size).toBe(1);
    expect(inserts[0].layer).not.toBe('0');
    for (const ins of inserts) {
      let kids = resolveInsertEntities(ins, doc);
      if (ins.clipPolygon) kids = clipEntitiesToPolygon(kids, ins.clipPolygon, doc);
      for (const k of kids) {
        const pts: Point2D[] = k.type === 'polyline' ? k.vertices : k.type === 'line' ? [k.p1, k.p2] : [];
        for (let i = 0; i + 1 < pts.length; i++) {
          const m = { x: (pts[i].x + pts[i + 1].x) / 2, y: (pts[i].y + pts[i + 1].y) / 2 };
          expect(Math.hypot(m.x - 200, m.y - 150)).toBeGreaterThan(38.5);
        }
      }
    }
  });

  it('custom item: picked geometry becomes a block and fills the area', () => {
    let doc: CadDocument = {
      ...gardenDoc(),
      entities: [rect('bed', 0, 0, 300, 200), circle('plant', 1000, 1000, 15), circle('plantCore', 1000, 1000, 3)],
    };
    let pick = createSuperHatchItemPickState();
    pick = handleCommandPoint(pick, { x: 1015, y: 1000 }, doc, 2).nextState!;
    pick = handleCommandPoint(pick, { x: 1003, y: 1000 }, doc, 2).nextState!;
    expect(pick.entityIds).toHaveLength(2);
    const made = handleCommandInput(pick, '', doc, null, 2);
    expect(made.openDialog).toBe('superhatch');
    expect(made.dialogTab).toBe('item:SH_ITEM_1');
    doc = apply(doc, made);
    expect(doc.blocks.SH_ITEM_1.entities).toHaveLength(2);
    expect(doc.entities.some((e) => e.id === 'plant')).toBe(true); // originals stay
    const fill = createSuperHatchFillState(doc, {
      ...DEFAULT_SUPERHATCH_OPTIONS,
      items: ['SH_ITEM_1'],
      spacingMode: 'center',
      spacingX: 50,
      spacingY: 50,
      pattern: 'running',
      edge: 'center',
    });
    const res = handleCommandPoint(fill, { x: 10, y: 10 }, doc, 2);
    doc = apply(doc, res);
    const plants = doc.entities.filter((e) => e.type === 'insert' && e.blockName === 'SH_ITEM_1');
    expect(plants.length).toBeGreaterThan(15);
    expect(plants.every((p) => p.type === 'insert' && !p.clipPolygon)).toBe(true);
    expect(res.logs?.[0]).toMatch(/× SH_ITEM_1/);
  });

  it('library symbols are registered with the first fill', () => {
    let doc = gardenDoc();
    const lib = tileBlock('LIB_STONE', 20, 10);
    const st = createSuperHatchFillState(doc, { ...opts, items: ['LIB_STONE'], pattern: 'running' }, { LIB_STONE: lib });
    doc = apply(doc, handleCommandPoint(st, { x: 20, y: 20 }, doc, 3));
    expect(doc.blocks.LIB_STONE).toBeDefined();
    expect(doc.entities.some((e) => e.type === 'insert' && e.blockName === 'LIB_STONE')).toBe(true);
  });
});

describe('Curves — ghosts, freehand, spiral, blend', () => {
  it('ELLIPSEARC shows a ghost in every step and the result matches the last ghost', () => {
    const doc = gardenDoc();
    let st = startCommand('ELLIPSEARC', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 1).nextState!;
    const clicks: Point2D[] = [{ x: 100, y: 0 }, { x: 0, y: 40 }, { x: 100, y: 10 }];
    for (const c of clicks) {
      const prev = computeCommandPreview(st, c, doc);
      expect(prev.entities.length + prev.rubberBands.length).toBeGreaterThan(0);
      expect(prev.entities.some((e) => e.type === 'ellipse')).toBe(true);
      st = handleCommandPoint(st, c, doc, 1).nextState!;
    }
    const endPt = { x: -10, y: 100 };
    const ghost = computeCommandPreview(st, endPt, doc).entities.find((e) => e.type === 'ellipse' && e.endAngle !== undefined);
    expect(ghost).toBeDefined();
    const res = handleCommandPoint(st, endPt, doc, 1);
    const made = apply(doc, res).entities.find((e) => e.type === 'ellipse');
    expect(made && made.type === 'ellipse' && ghost && ghost.type === 'ellipse').toBeTruthy();
    if (made?.type === 'ellipse' && ghost?.type === 'ellipse') {
      expect(made.rx).toBeCloseTo(100, 6);
      expect(made.ry).toBeCloseTo(40, 6);
      expect(made.startAngle).toBeCloseTo(ghost.startAngle!, 9);
      expect(made.endAngle).toBeCloseTo(ghost.endAngle!, 9);
      // The arc starts on the ray through the clicked start point.
      const t = made.startAngle!;
      const p = { x: made.rx * Math.cos(t), y: made.ry * Math.sin(t) };
      expect(Math.atan2(p.y, p.x)).toBeCloseTo(Math.atan2(10, 100), 6);
    }
  });

  it('BLEND previews the curve between the first and second click', () => {
    const doc: CadDocument = {
      ...gardenDoc(),
      currentLayer: '0',
      entities: [
        { ...base, layer: 'STI', id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity,
        { ...base, layer: 'STI', id: 'l2', type: 'line', p1: { x: 200, y: 100 }, p2: { x: 300, y: 100 } } as CadEntity,
      ],
    };
    let st = startCommand('BLEND', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 99, y: 0 }, doc, 2).nextState!;
    const free = computeCommandPreview(st, { x: 150, y: 300 }, doc);
    expect(free.entities.some((e) => e.type === 'spline')).toBe(true);
    const snapped = computeCommandPreview(st, { x: 201, y: 100 }, doc).entities.find((e) => e.type === 'spline');
    expect(snapped && snapped.type === 'spline' ? snapped.points[snapped.points.length - 1] : null).toEqual({ x: 200, y: 100 });
    const res = handleCommandPoint(st, { x: 201, y: 100 }, doc, 2);
    const blend = apply(doc, res).entities.find((e) => e.type === 'spline');
    expect(blend?.layer).toBe('STI');
  });

  it('BLEND explains a closed or non-curve pick immediately', () => {
    const doc = gardenDoc();
    const st = startCommand('BLEND', doc, new Set()).nextState!;
    const res = handleCommandPoint(st, { x: 0, y: 150 }, doc, 2);
    expect(res.nextState?.step).toBe(0);
    expect(res.logs?.[0]).toMatch(/closed|not an open curve/);
  });

  it('SKETCH turns a mouse drag into a smoothed polyline and keeps drawing', () => {
    const doc = gardenDoc();
    const st = startCommand('SKETCH', doc, new Set()).nextState!;
    expect(st.prompt).toMatch(/Hold the left mouse button and drag/);
    const stroke: Point2D[] = [];
    for (let i = 0; i <= 200; i++) stroke.push({ x: i, y: Math.sin(i / 20) * 30 });
    const res = handleCommandStroke(st, stroke, doc, 0.5)!;
    const pl = apply(doc, res).entities.find((e) => e.type === 'polyline' && !e.closed);
    expect(pl && pl.type === 'polyline' ? pl.vertices.length : 0).toBeGreaterThan(5);
    expect(pl && pl.type === 'polyline' ? pl.vertices.length : 999).toBeLessThan(80);
    expect(res.nextState?.name).toBe('SKETCH');
    expect(res.nextState?.step).toBe(1);
  });

  it('SPIRAL: turns and direction can be chosen', () => {
    let doc = gardenDoc();
    let st = startCommand('HELIX', doc, new Set()).nextState!;
    expect(st.name).toBe('SPIRAL');
    expect(st.prompt).toMatch(/^SPIRAL/);
    st = handleCommandInput(st, 'T', doc, null, 1).nextState!;
    st = handleCommandInput(st, '5', doc, null, 1).nextState!;
    st = handleCommandInput(st, 'D', doc, null, 1).nextState!;
    expect(st.prompt).toMatch(/5 turns, clockwise/);
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 1).nextState!;
    st = handleCommandInput(st, '10', doc, null, 1).nextState!;
    const res = handleCommandInput(st, '60', doc, null, 1);
    expect(res.logs?.[0]).toMatch(/5 turn\(s\) clockwise/);
    doc = apply(doc, res);
    const sp = doc.entities.find((e) => e.type === 'polyline' && !e.closed);
    expect(sp && sp.type === 'polyline' ? sp.vertices.length : 0).toBeGreaterThan(5 * 32 - 1);
    // Restore defaults for other tests.
    let r = startCommand('HELIX', doc, new Set()).nextState!;
    r = handleCommandInput(r, 'T', doc, null, 1).nextState!;
    r = handleCommandInput(r, '3', doc, null, 1).nextState!;
    handleCommandInput(r, 'CCW', doc, null, 1);
  });
});

describe('GRADIENT — shared area detection, preview and associativity', () => {
  it('shows the area before the click, keeps the hole and is associative', () => {
    let doc = gardenDoc();
    const st = startCommand('GRADIENT', doc, new Set()).nextState!;
    expect(st.prompt).toMatch(/Linear/);
    const prev = computeCommandPreview(st, { x: 20, y: 20 }, doc);
    expect(prev.entities.some((e) => e.type === 'gradient')).toBe(true);
    expect(prev.entities.filter((e) => e.type === 'polyline')).toHaveLength(2); // outer + hole outline
    const res = handleCommandPoint(st, { x: 20, y: 20 }, doc, 3);
    expect(res.nextState?.name).toBe('GRADIENT'); // like HATCH: keep filling
    doc = apply(doc, res);
    const g = doc.entities.find((e) => e.type === 'gradient');
    expect(g?.type === 'gradient' && g.loops.length).toBe(2);
    expect(g?.type === 'gradient' && g.associativeIds).toEqual(['terrace', 'tree']);
    expect(g?.layer).not.toBe('0');
    expect(handleCommandInput(st, 'S', doc, null, 3).openDialog).toBe('hatch');
  });

  it('HATCH pick step shows the same area outline', () => {
    const doc = gardenDoc();
    const st = startCommand('HATCH', doc, new Set()).nextState!;
    const prev = computeCommandPreview(st, { x: 20, y: 20 }, doc);
    expect(prev.entities.filter((e) => e.type === 'polyline')).toHaveLength(2);
  });
});

describe('DXF round trip — regions, gradient, SuperHatch result', () => {
  it('keeps regions (with holes), gradients and SuperHatch items', async () => {
    const { writeDxf, parseDxfWithStats } = await import('@dxf/index');
    let doc = gardenDoc();
    // Region with a hole (SUBTRACT) on its own layer.
    doc = apply(doc, finishPickedBoolean('SUBTRACT', doc, ['terrace', 'tree']));
    const region = doc.entities.find((e) => e.type === 'region')!;
    // Gradient + SuperHatch in a separate bed.
    doc = { ...doc, entities: [...doc.entities, rect('bed', 600, 0, 300, 200)] };
    const g = startCommand('GRADIENT', doc, new Set()).nextState!;
    const radial = handleCommandInput(g, 'RADIAL', doc, null, 3);
    doc = apply(doc, radial);
    doc = apply(doc, handleCommandPoint(radial.nextState!, { x: 650, y: 50 }, doc, 3));
    const st = createSuperHatchFillState(doc, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['FLISE'], pattern: 'running', spacingX: 2, spacingY: 2 });
    doc = apply(doc, handleCommandPoint(st, { x: 650, y: 50 }, doc, 3));
    const whole = doc.entities.filter((e) => e.type === 'insert' && !e.clipPolygon).length;
    expect(whole).toBeGreaterThan(10);

    const text = writeDxf(doc);
    expect(text).toContain('DESK2D');
    const { doc: back, skippedCount, skippedTypes } = parseDxfWithStats(text, 'rt.dxf');
    expect(skippedCount).toBe(0);
    expect(skippedTypes).toEqual([]);
    const regions = back.entities.filter((e) => e.type === 'region');
    expect(regions).toHaveLength(1);
    expect(regions[0].type === 'region' && regions[0].loops.length).toBe(2);
    expect(regions[0].layer).toBe(region.layer);
    // Region outlines are not duplicated as loose polylines.
    expect(back.entities.filter((e) => e.type === 'polyline' && e.closed && e.vertices.length > 40)).toHaveLength(0);
    const grads = back.entities.filter((e) => e.type === 'gradient');
    expect(grads).toHaveLength(1);
    if (grads[0].type === 'gradient') {
      expect(grads[0].gradientStyle).toBe('radial');
      expect(grads[0].color1.toLowerCase()).toBe('#0ea5e9');
      expect(grads[0].color2.toLowerCase()).toBe('#1e3a8a');
      expect(grads[0].angle).toBeCloseTo(45, 4);
    }
    // Whole items stay real block references (countable in any CAD); cut items are exported clipped.
    expect(back.entities.filter((e) => e.type === 'insert' && e.blockName === 'FLISE').length).toBe(whole);
    expect(back.blocks.FLISE).toBeDefined();
  });
});

describe('council round 1 regressions', () => {
  it('SUBTRACT step 2: clicking the base again keeps it as the base', () => {
    const doc: CadDocument = { ...gardenDoc(), entities: [...gardenDoc().entities, circle('tree2', 330, 60, 20)] };
    let st = startCommand('SUBTRACT', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 150 }, doc, 3).nextState!;
    st = handleCommandPoint(st, { x: 240, y: 150 }, doc, 3).nextState!;
    const again = handleCommandPoint(st, { x: 0, y: 150 }, doc, 3);
    expect(again.nextState!.entityIds).toEqual(['terrace', 'tree']);
    expect(again.logs?.[0]).toMatch(/shape you cut FROM/);
    st = handleCommandPoint(again.nextState!, { x: 350, y: 60 }, doc, 3).nextState!;
    expect(st.entityIds).toEqual(['terrace', 'tree', 'tree2']);
    const out = apply(doc, handleCommandInput(st, '', doc, null, 3));
    const reg = out.entities.find((e) => e.type === 'region');
    expect(reg && reg.type === 'region' ? reg.loops.length : 0).toBe(3);
  });

  it('BLEND refuses the same end twice and keeps waiting for the second curve', () => {
    const doc: CadDocument = {
      ...gardenDoc(),
      entities: [{ ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity],
    };
    let st = startCommand('BLEND', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 99, y: 0 }, doc, 2).nextState!;
    const res = handleCommandPoint(st, { x: 98, y: 0 }, doc, 2);
    expect(res.docPatch).toBeUndefined();
    expect(res.nextState?.step).toBe(1);
    expect(res.logs?.[0]).toMatch(/same end/);
  });

  it('HATCH, GRADIENT and SUPERHATCH fill a region with a hole by clicking inside it', () => {
    let doc = gardenDoc();
    doc = apply(doc, finishPickedBoolean('SUBTRACT', doc, ['terrace', 'tree']));
    const hatch = handleCommandPoint(startCommand('HATCH', doc, new Set()).nextState!, { x: 30, y: 30 }, doc, 3);
    const h = apply(doc, hatch).entities.find((e) => e.type === 'hatch');
    expect(h && h.type === 'hatch' ? h.loops.length : 0).toBe(2);
    const grad = handleCommandPoint(startCommand('GRADIENT', doc, new Set()).nextState!, { x: 30, y: 30 }, doc, 3);
    expect(apply(doc, grad).entities.some((e) => e.type === 'gradient')).toBe(true);
    const sh = createSuperHatchFillState(doc, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['FLISE'] });
    resetFillAreaHoverCache();
    expect(computeCommandPreview(sh, { x: 30, y: 30 }, doc).entities.filter((e) => e.type === 'insert').length).toBeGreaterThan(40);
  });

  it('library item ghost is drawn before the first click (not yet a drawing block)', () => {
    const doc = gardenDoc();
    const lib = tileBlock('LIB_STONE', 20, 10);
    const st = createSuperHatchFillState(doc, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['LIB_STONE'] }, { LIB_STONE: lib });
    const prev = computeCommandPreview(st, { x: 20, y: 20 }, doc);
    expect(prev.entities.filter((e) => e.type === 'polyline').length).toBeGreaterThan(100);
  });

  it('GRADIENT ghost uses the style saved in the dialog', () => {
    const doc = gardenDoc();
    const st = startCommand('GRADIENT', doc, new Set()).nextState!;
    const withRadial: CadDocument = { ...doc, settings: { ...doc.settings, gradientStyle: 'radial' } };
    const ghost = computeCommandPreview(st, { x: 20, y: 20 }, withRadial).entities.find((e) => e.type === 'gradient');
    expect(ghost && ghost.type === 'gradient' ? ghost.gradientStyle : null).toBe('radial');
  });

  it('DXF: AC1015 gets no native gradient records, R2010 does; Desk2D keeps exact settings either way', async () => {
    const { writeDxf, parseDxf } = await import('@dxf/index');
    let doc: CadDocument = { ...gardenDoc(), settings: { ...gardenDoc().settings, gradientOpacity: 0.05, gradientStyle: 'cylindrical' } };
    doc = apply(doc, handleCommandPoint(startCommand('GRADIENT', doc, new Set()).nextState!, { x: 30, y: 30 }, doc, 3));
    const r2000 = writeDxf(doc, { version: 'AC1015' });
    const r2010 = writeDxf(doc, { version: 'AC1024' });
    expect(/\n\s*450\r?\n\s*1\r?\n/.test(r2000)).toBe(false);
    expect(/\n\s*450\r?\n\s*1\r?\n/.test(r2010)).toBe(true);
    for (const text of [r2000, r2010]) {
      const g = parseDxf(text, 'g.dxf').entities.find((e) => e.type === 'gradient');
      expect(g && g.type === 'gradient' ? [g.gradientStyle, g.opacity] : null).toEqual(['cylindrical', 0.05]);
    }
  });
});

describe('council round 2 regressions', () => {
  it('SUPERHATCH click on the outline keeps the islands inside it empty', () => {
    const doc: CadDocument = {
      ...gardenDoc(),
      blocks: { T: tileBlock('T', 10, 10) },
      entities: [rect('outer', 0, 0, 100, 100), rect('hole', 30, 30, 40, 40)],
    };
    const st = createSuperHatchFillState(doc, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['T'] });
    const out = apply(doc, handleCommandPoint(st, { x: 100, y: 50 }, doc, 3));
    const tiles = out.entities.filter((e): e is InsertEntity => e.type === 'insert');
    expect(tiles.length).toBe(84);
    expect(tiles.filter((t) => t.position.x > 31 && t.position.x < 69 && t.position.y > 31 && t.position.y < 69)).toHaveLength(0);
  });

  it('GRADIENT noun-first on a region with a hole never claims associativity', () => {
    let doc = gardenDoc();
    doc = apply(doc, finishPickedBoolean('SUBTRACT', doc, ['terrace', 'tree']));
    const reg = doc.entities.find((e) => e.type === 'region')!;
    const res = startCommand('GRADIENT', doc, new Set([reg.id]));
    const g = apply(doc, res).entities.find((e) => e.type === 'gradient');
    expect(g && g.type === 'gradient' ? (g.associativeIds ?? []).filter(Boolean) : ['x']).toHaveLength(0);
    expect(res.logs?.join(' ')).not.toMatch(/follows its boundary/);
  });

  it('SPIRAL refuses fewer than 0.25 turns', () => {
    const doc = gardenDoc();
    let st = startCommand('HELIX', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'T', doc, null, 3).nextState!;
    const res = handleCommandInput(st, '0.001', doc, null, 3);
    expect(res.logs?.[0]).toMatch(/between 0.25 and 500/);
    expect(res.nextState?.mode).toBe('TURNS');
  });
});

describe('council round 3: AREA measures regions', () => {
  it('AREA › Object on a region reports the net area (hole subtracted) and every boundary', () => {
    let doc = gardenDoc();
    doc = apply(doc, finishPickedBoolean('SUBTRACT', doc, ['terrace', 'tree']));
    const reg = doc.entities.find((e) => e.type === 'region')!;
    let st = startCommand('AREA', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'O', doc, null, 3).nextState!;
    const res = handleCommandPoint(st, { x: 0, y: 150 }, doc, 3);
    expect(reg).toBeDefined();
    const m = /Area = ([\d.]+)/.exec(res.logs?.[0] ?? '');
    expect(res.logs?.[0]).toMatch(/AREA \(Region, 2 boundary loop/);
    const exact = 120000 - Math.PI * 1600; // the tree circle is a polygon inside the region
    expect(Math.abs(Number(m?.[1]) - exact) / exact).toBeLessThan(1e-3);
  });
});

describe('council round 3: smaller fixes', () => {
  it('BLEND takes the open line end even when a closed shape is a little nearer', () => {
    const doc: CadDocument = {
      ...gardenDoc(),
      entities: [
        { ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity,
        rect('box', 101, -10, 20, 20),
      ],
    };
    const st = startCommand('BLEND', doc, new Set()).nextState!;
    const res = handleCommandPoint(st, { x: 100.5, y: 0.4 }, doc, 3);
    expect(res.logs?.join(' ') ?? '').not.toMatch(/closed/);
    expect(res.nextState?.step).toBe(1);
    expect(res.nextState?.entityIds?.[0]).toBe('l1');
  });

  it('SUPERHATCH edge click honours island mode "Ignore" (the whole outline is filled)', () => {
    const doc0 = gardenDoc();
    const doc = { ...doc0, settings: { ...doc0.settings, hatchIslandMode: 'ignore' as const } };
    const st = createSuperHatchFillState(doc, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['FLISE'], spacingX: 0, spacingY: 0 });
    const res = handleCommandPoint(st, { x: 0.5, y: 150 }, doc, 3);
    const after = apply(doc, res);
    const ins = after.entities.filter((e) => e.type === 'insert');
    expect(ins.length).toBe(48); // 400 × 300 in 50 × 50 tiles, tree ignored
  });

  it('island mode Ignore still keeps the own hole of a region on an edge click', () => {
    let doc = gardenDoc();
    doc = apply(doc, finishPickedBoolean('SUBTRACT', doc, ['terrace', 'tree']));
    doc = { ...doc, settings: { ...doc.settings, hatchIslandMode: 'ignore' as const } };
    const st = createSuperHatchFillState(doc, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['FLISE'], spacingX: 0, spacingY: 0 });
    const res = handleCommandPoint(st, { x: 0.5, y: 150 }, doc, 3);
    const ins = apply(doc, res).entities.filter((e): e is InsertEntity => e.type === 'insert');
    expect(ins.length).toBeGreaterThan(30);
    // No whole tile covers the tree centre (200,150): tiles there are cut around the hole.
    expect(ins.some((e) => !e.clipPolygon && e.position.x <= 200 && e.position.x + 50 >= 200 && e.position.y <= 150 && e.position.y + 50 >= 150)).toBe(false);
  });

  it('GRADIENT swatches follow colours changed in the dialog while the command runs', () => {
    const doc = gardenDoc();
    const st = startCommand('GRADIENT', doc, new Set()).nextState!;
    const changed = { ...doc, settings: { ...doc.settings, gradientColor1: '#ff0000', gradientStyle: 'radial' as const } };
    const next = refreshGradientState(st, changed);
    expect(next.prompt).toMatch(/Radial/);
    expect(next.prompt).not.toContain('#');
    expect(next.options.find((option) => option.keyword === 'S')?.colorSwatches?.[0]).toBe('#ff0000');
    expect(refreshGradientState(next, changed)).toBe(next);
  });
});

describe('council round 4: honest gradient associativity', () => {
  it('a boundary traced from separate lines is reported as not following edits', () => {
    const doc0 = gardenDoc();
    const L = (id: string, x0: number, y0: number, x1: number, y1: number) => ({ ...base, id, type: 'line', p1: { x: x0, y: y0 }, p2: { x: x1, y: y1 } }) as CadEntity;
    const doc = { ...doc0, entities: [L('a', 0, 0, 100, 0), L('b', 100, 0, 100, 100), L('c', 100, 100, 0, 100), L('d', 0, 100, 0, 0), circle('hole', 50, 50, 10)] };
    const res = handleCommandPoint(startCommand('GRADIENT', doc, new Set()).nextState!, { x: 10, y: 10 }, doc, 3);
    const log = res.logs?.join(' ') ?? '';
    expect(log).toMatch(/only 1 of 2 boundary loops follow edits/);
    expect(log).not.toMatch(/follows its boundary when/);
  });
});

describe('council round 4: BLEND is tangent at both ends', () => {
  it('the drawn blend starts and ends exactly on the curve ends, along their directions', () => {
    const doc: CadDocument = {
      ...gardenDoc(),
      entities: [
        { ...base, id: 'a', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity,
        { ...base, id: 'b', type: 'line', p1: { x: 200, y: 100 }, p2: { x: 300, y: 100 } } as CadEntity,
      ],
    };
    let st = startCommand('BLEND', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 99, y: 0 }, doc, 3).nextState!;
    const sp = apply(doc, handleCommandPoint(st, { x: 201, y: 100 }, doc, 3)).entities.find((e) => e.type === 'spline') as SplineEntity;
    const pts = sampleSplineEntity(sp, 64);
    const n = pts.length;
    expect(Math.hypot(pts[0].x - 100, pts[0].y)).toBeLessThan(1e-6);
    expect(Math.hypot(pts[n - 1].x - 200, pts[n - 1].y - 100)).toBeLessThan(1e-6);
    const deg = (a: { x: number; y: number }, b: { x: number; y: number }) => (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    // A 4-vertex clamped cubic is a Bézier: its end tangents are exactly the first and last control legs.
    expect(sp.mode).toBe('cv');
    expect(sp.points).toHaveLength(4);
    expect(Math.abs(deg(sp.points[0], sp.points[1]))).toBeLessThan(1e-9);
    expect(Math.abs(deg(sp.points[2], sp.points[3]))).toBeLessThan(1e-9);
    expect(Math.abs(deg(pts[0], pts[1]))).toBeLessThan(3); // first sampled chord already bends slightly
  });
});

describe('council round 4: SUBTRACT keeps tiny holes', () => {
  it('a Ø10 bolt hole in a 10 m slab (mm) is cut, not refused as "no overlap"', () => {
    const doc: CadDocument = { ...gardenDoc(), entities: [rect('slab', 0, 0, 10000, 10000), circle('bolt', 5000, 5000, 5)] };
    const res = finishPickedBoolean('SUBTRACT', doc, ['slab', 'bolt']);
    expect(res.logs?.[0] ?? '').not.toMatch(/do not overlap/);
    const reg = apply(doc, res).entities.find((e) => e.type === 'region');
    expect(reg && reg.type === 'region' ? reg.loops.length : 0).toBe(2);
  });
});

describe('BLEND joined polyline', () => {
  it('keeps the end chords but removes most bridge vertices within the stated geometric tolerance', () => {
    const doc = gardenDoc();
    const start = { x: 1250, y: 200 };
    const end = { x: 1380, y: 400 };
    doc.entities = [
      { ...base, id: 'a', type: 'line', p1: { x: 1250, y: 0 }, p2: start },
      { ...base, id: 'b', type: 'line', p1: end, p2: { x: 1600, y: 400 } },
    ];
    const ready = startCommand('BLEND', doc, new Set()).nextState!;
    const picked = handleCommandPoint(ready, start, doc, 2).nextState!;
    const spline = apply(doc, handleCommandPoint(picked, end, doc, 2)).entities.find((e) => e.type === 'spline')!;
    const samples = sampleSplineEntity(spline, 128);
    const join = handleCommandInput(picked, 'JOIN', doc, null, 2).nextState!;
    const [path] = apply(doc, handleCommandPoint(join, end, doc, 2)).entities;
    expect(path.type).toBe('polyline');
    if (path.type !== 'polyline') return;
    const bridge = path.vertices.slice(1, -1);
    expect(bridge.length).toBeLessThan(24);
    expect(bridge.slice(0, 2)).toEqual(samples.slice(0, 2));
    expect(bridge.slice(-2)).toEqual(samples.slice(-2));
    const error = Math.max(...samples.map((sample) => Math.min(...bridge.slice(1).map((vertex, i) => distPointToSegment(sample, bridge[i], vertex)))));
    expect(error).toBeLessThanOrEqual(Math.hypot(end.x - start.x, end.y - start.y) * 0.001);
  });

  it.each([[12, true], [12 + 1e-12, true], [8, false], [0, false]])('preserves matching source widths and rejects a different width (%s)', (width, matches) => {
    const doc = gardenDoc();
    doc.entities = [
      { ...base, id: 'a', type: 'polyline', closed: false, width: 12, vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }] },
      { ...base, id: 'b', type: 'polyline', closed: false, width, vertices: [{ x: 200, y: 100 }, { x: 300, y: 100 }] },
    ];
    let state = startCommand('BLEND', doc, new Set()).nextState!;
    state = handleCommandInput(state, 'JOIN', doc, null, 2).nextState!;
    state = handleCommandPoint(state, { x: 100, y: 0 }, doc, 2).nextState!;
    const result = handleCommandPoint(state, { x: 200, y: 100 }, doc, 2);
    if (!matches) {
      expect(result.docPatch).toBeUndefined();
      expect(result.nextState).toBe(state);
      expect(result.logs?.[0]).toContain('same width');
      return;
    }
    const after = apply(doc, result);
    expect(result.pushUndo).toBe(true);
    expect(after.entities).toEqual([expect.objectContaining({ type: 'polyline', width: 12 })]);
  });

  it.each([false, true])('joins the picked ends when the source paths share another endpoint (reverse first: %s)', (reverseFirst) => {
    const doc = gardenDoc();
    const shared = { x: 100, y: 0 };
    const nearOrigin = { x: 0, y: 0 };
    const last = { x: 100, y: 100 };
    const style = { color: '#ffffff', colorAci: 255, transparency: 0.5, url: 'https://example.com/path', groupId: 'path' };
    doc.entities = [
      { ...base, ...style, id: 'a', type: 'line', p1: reverseFirst ? shared : nearOrigin, p2: reverseFirst ? nearOrigin : shared },
      { ...base, groupId: 'path', id: 'b', type: 'line', p1: shared, p2: last },
    ];
    let state = startCommand('BLEND', doc, new Set()).nextState!;
    state = handleCommandInput(state, 'JOIN', doc, null, 2).nextState!;
    state = handleCommandPoint(state, { x: 5, y: 0 }, doc, 2).nextState!;
    const result = handleCommandPoint(state, { x: 100, y: 10 }, doc, 2);
    const after = apply(doc, result);
    expect(result.pushUndo).toBe(true);
    expect(after.entities).toEqual([expect.objectContaining({ type: 'polyline', closed: false, ...style })]);
    const path = after.entities[0];
    if (path.type !== 'polyline') return;
    expect(path.vertices.slice(0, 2)).toEqual([shared, nearOrigin]);
    expect(path.vertices.slice(-2)).toEqual([shared, last]);
  });

  it('can close one open curve by blending its two ends', () => {
    const doc = gardenDoc();
    doc.entities = [
      { ...base, id: 'one', type: 'polyline', width: 5, closed: false, vertices: [{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 }] },
    ];
    let state = startCommand('BLEND', doc, new Set()).nextState!;
    state = handleCommandInput(state, 'JOIN', doc, null, 2).nextState!;
    state = handleCommandPoint(state, { x: 2, y: 2 }, doc, 2).nextState!;
    const result = handleCommandPoint(state, { x: 98, y: 2 }, doc, 2);
    expect(apply(doc, result).entities).toEqual([expect.objectContaining({ type: 'polyline', closed: true, width: 5 })]);
  });

  it('joins a spline to an arc in one editable polyline and preserves the arc bulge', () => {
    const doc = gardenDoc();
    const base = doc.entities[0];
    doc.entities = [
      { ...base, id: 'spline', type: 'spline', mode: 'cv', closed: false, points: [{ x: 0, y: 0 }, { x: 15, y: -10 }, { x: 50, y: 0 }, { x: 100, y: 0 }] },
      { ...base, id: 'arc', type: 'arc', center: { x: 200, y: 150 }, radius: 50, startAngle: -Math.PI / 2, endAngle: 0 },
    ];
    let state = startCommand('BLEND', doc, new Set()).nextState!;
    state = handleCommandInput(state, 'JOIN', doc, null, 2).nextState!;
    state = handleCommandPoint(state, { x: 100, y: 0 }, doc, 2).nextState!;
    const result = handleCommandPoint(state, { x: 200, y: 100 }, doc, 2);
    const after = apply(doc, result);
    expect(result.pushUndo).toBe(true);
    expect(after.entities).toHaveLength(1);
    const joined = after.entities[0];
    expect(joined.type).toBe('polyline');
    if (joined.type !== 'polyline') return;
    expect(joined.vertices.some((v) => Math.abs(Math.abs(v.bulge ?? 0) - Math.tan(Math.PI / 8)) < 1e-10)).toBe(true);
    expect(joined.vertices.some((v) => Math.hypot(v.x - 100, v.y) < 1e-8)).toBe(true);
    expect(joined.vertices.some((v) => Math.hypot(v.x - 200, v.y - 100) < 1e-8)).toBe(true);
  });
});

describe('Specialty curve layers', () => {
  it('creates a visible layer without changing hidden, frozen or locked layers', () => {
    const doc = gardenDoc();
    const layer0 = doc.layers[0];
    doc.layers = [
      ...doc.layers,
      { ...layer0, name: 'Curves', visible: false },
      { ...layer0, name: 'CURVES-2', frozen: true },
      { ...layer0, name: 'Curves-3', locked: true },
    ];
    let state = startCommand('SPIRAL', doc, new Set()).nextState!;
    state = handleCommandPoint(state, { x: 0, y: 0 }, doc, 2).nextState!;
    state = handleCommandInput(state, '20', doc, null, 2).nextState!;
    const after = apply(doc, handleCommandInput(state, '100', doc, null, 2));
    const curve = after.entities.at(-1)!;
    expect(curve.layer).toBe('CURVES-4');
    expect(isEntityVisible(curve, after)).toBe(true);
    expect(after.layers.slice(0, -1)).toEqual(doc.layers);
    expect(after.currentLayer).toBe(doc.currentLayer);
  });
});

describe('council round 5: noun-first GRADIENT', () => {
  it('Keep originals → select region + originals → GRADIENT fills a real area (duplicates count once)', () => {
    let doc = gardenDoc();
    doc = apply(doc, finishPickedBoolean('SUBTRACT', doc, ['terrace', 'tree'], true));
    const all = new Set(doc.entities.map((e) => e.id));
    const res = startCommand('GRADIENT', doc, all);
    const g = apply(doc, res).entities.find((e) => e.type === 'gradient');
    expect(g && g.type === 'gradient' ? polygonBooleanArea(g.loops) : 0).toBeGreaterThan(110000);
    expect(res.logs?.[0]).toMatch(/1 hole/);
  });

  it('two overlapping selected shapes give one gradient over their union', () => {
    const doc: CadDocument = { ...gardenDoc(), entities: [rect('a', 0, 0, 100, 100), rect('b', 50, 50, 100, 100)] };
    const g = apply(doc, startCommand('GRADIENT', doc, new Set(['a', 'b']))).entities.find((e) => e.type === 'gradient');
    expect(g && g.type === 'gradient' ? polygonBooleanArea(g.loops) : 0).toBeCloseTo(17500, 3);
  });

  it('a gradient in a region says regions are not linked', () => {
    let doc = gardenDoc();
    doc = apply(doc, finishPickedBoolean('SUBTRACT', doc, ['terrace', 'tree']));
    const res = handleCommandPoint(startCommand('GRADIENT', doc, new Set()).nextState!, { x: 30, y: 30 }, doc, 3);
    expect(res.logs?.join(' ')).toMatch(/regions are not linked/);
  });
});

describe('council round 5: close contours, links, island modes, curved BLEND ends', () => {
  it('core HATCH keeps a real island 2 mm inside a 1 m cutout (not merged as a duplicate)', () => {
    const doc: CadDocument = {
      ...gardenDoc(),
      entities: [rect('plate', 0, 0, 2000, 2000), rect('cut', 500, 500, 1000, 1000), rect('island', 502, 502, 996, 996)],
    };
    const res = handleCommandPoint(startCommand('HATCH', doc, new Set()).nextState!, { x: 100, y: 100 }, doc, 3);
    const h = apply(doc, res).entities.find((e) => e.type === 'hatch');
    expect(h && h.type === 'hatch' ? h.loops.length : 0).toBe(3);
    expect(h && h.type === 'hatch' ? polygonBooleanArea(h.loops) : 0).toBeCloseTo(4000000 - 1000000 + 996 * 996, 0);
  });

  it('a gradient in a narrow band between concentric circles (metres) keeps both loops after the link sync', () => {
    const doc0 = createBlankDocument('m', 'm');
    const doc: CadDocument = { ...doc0, currentLayer: '0', entities: [circle('out', 0, 0, 1), circle('in', 0, 0, 0.991)] };
    const res = handleCommandPoint(startCommand('GRADIENT', doc, new Set()).nextState!, { x: 0.995, y: 0 }, doc, 0.001);
    let after = apply(doc, res);
    const g0 = after.entities.find((e) => e.type === 'gradient');
    expect(g0 && g0.type === 'gradient' ? g0.associativeIds : null).not.toEqual(['out', 'out']);
    after = syncAssociativeHatches(after);
    const g = after.entities.find((e) => e.type === 'gradient');
    const area = g && g.type === 'gradient' ? polygonBooleanArea(g.loops) : 0;
    expect(area).toBeGreaterThan(Math.PI * (1 - 0.991 * 0.991) * 0.9);
  });

  for (const [mode, tiles] of [['normal', 68], ['outer', 64], ['ignore', 100]] as const) {
    it(`SUPERHATCH edge click = inside click in island mode ${mode} (${tiles} tiles)`, () => {
      const doc0 = gardenDoc();
      const doc: CadDocument = {
        ...doc0,
        blocks: { T: tileBlock('T', 10, 10) },
        settings: { ...doc0.settings, hatchIslandMode: mode },
        entities: [rect('a', 0, 0, 100, 100), rect('b', 20, 20, 60, 60), rect('c', 40, 40, 20, 20)],
      };
      const st = createSuperHatchFillState(doc, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['T'], spacingX: 0, spacingY: 0 });
      const count = (pt: Point2D) => apply(doc, handleCommandPoint(st, pt, doc, 3)).entities.filter((e) => e.type === 'insert').length;
      expect(count({ x: 5, y: 5 })).toBe(tiles);
      expect(count({ x: -0.5, y: 50 })).toBe(tiles);
    });
  }

  it('BLEND leaves a bulged (arc) polyline end along the arc, not along the chord', () => {
    const doc: CadDocument = {
      ...gardenDoc(),
      entities: [
        // Semicircle from (0,0) to (100,0), CCW (below the chord): it arrives at (100,0) going straight up.
        { ...base, id: 'semi', type: 'polyline', closed: false, vertices: [{ x: 0, y: 0, bulge: 1 }, { x: 100, y: 0 }] } as CadEntity,
        { ...base, id: 'l', type: 'line', p1: { x: 200, y: 200 }, p2: { x: 300, y: 200 } } as CadEntity,
      ],
    };
    let st = startCommand('BLEND', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 100, y: 0.5 }, doc, 3).nextState!;
    const sp = apply(doc, handleCommandPoint(st, { x: 201, y: 200 }, doc, 3)).entities.find((e) => e.type === 'spline') as SplineEntity;
    const leg = { x: sp.points[1].x - sp.points[0].x, y: sp.points[1].y - sp.points[0].y };
    expect(Math.abs(leg.x)).toBeLessThan(1e-6 * Math.hypot(leg.x, leg.y));
    expect(leg.y).toBeGreaterThan(0);
  });
});

describe('council round 6: rings, islands in regions, covered holes, unclamped splines', () => {
  it('core HATCH in a 0.5 mm ring between concentric circles fills the ring, not the disk', () => {
    const doc: CadDocument = { ...gardenDoc(), entities: [circle('o', 0, 0, 500), circle('i', 0, 0, 499.5)] };
    const res = handleCommandPoint(startCommand('HATCH', doc, new Set()).nextState!, { x: 499.75, y: 0 }, doc, 0.1);
    const h = apply(doc, res).entities.find((e) => e.type === 'hatch');
    expect(h && h.type === 'hatch' ? h.loops.length : 0).toBe(2);
    const area = h && h.type === 'hatch' ? polygonBooleanArea(h.loops) : 0;
    expect(area).toBeGreaterThan(1000);
    expect(area).toBeLessThan(2500);
  });

  it('a circle drawn inside a region stays empty when filling the region (SUPERHATCH, GRADIENT)', () => {
    let doc: CadDocument = { ...gardenDoc(), blocks: { T: tileBlock('T', 10, 10) }, entities: [rect('sq', 0, 0, 100, 100)] };
    doc = apply(doc, finishPickedBoolean('REGION', doc, ['sq']));
    doc = { ...doc, entities: [...doc.entities, circle('c', 50, 50, 20)] };
    const g = apply(doc, handleCommandPoint(startCommand('GRADIENT', doc, new Set()).nextState!, { x: 5, y: 5 }, doc, 1)).entities.find((e) => e.type === 'gradient');
    const ga = g && g.type === 'gradient' ? polygonBooleanArea(g.loops) : 0;
    expect(Math.abs(ga - (10000 - Math.PI * 400))).toBeLessThan(20);
    const st = createSuperHatchFillState(doc, { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['T'], spacingX: 0, spacingY: 0 });
    const ins = apply(doc, handleCommandPoint(st, { x: 5, y: 5 }, doc, 1)).entities.filter((e): e is InsertEntity => e.type === 'insert');
    expect(ins.some((e) => !e.clipPolygon && e.position.x === 40 && e.position.y === 40)).toBe(false);
  });

  it('a region hole covered by another selected shape is filled (union of the complete areas)', () => {
    let doc: CadDocument = { ...gardenDoc(), entities: [rect('sq', 0, 0, 100, 100), rect('hole', 40, 40, 20, 20)] };
    doc = apply(doc, finishPickedBoolean('SUBTRACT', doc, ['sq', 'hole']));
    doc = { ...doc, entities: [...doc.entities, rect('cover', 30, 30, 100, 40)] };
    const ids = new Set(doc.entities.filter((e) => e.type === 'region' || e.id === 'cover').map((e) => e.id));
    const g = apply(doc, startCommand('GRADIENT', doc, ids)).entities.find((e) => e.type === 'gradient');
    expect(g && g.type === 'gradient' ? polygonBooleanArea(g.loops) : 0).toBeCloseTo(11200, 3);
  });

  it('BLEND starts on the drawn end of an unclamped CV spline (not its last control vertex)', () => {
    const spl = {
      ...base,
      id: 's',
      type: 'spline',
      mode: 'cv',
      degree: 3,
      closed: false,
      points: [{ x: 0, y: 0 }, { x: 30, y: 40 }, { x: 60, y: 40 }, { x: 80, y: 0 }],
      knots: [0, 1, 2, 3, 4, 5, 6, 7],
    } as CadEntity;
    const doc: CadDocument = { ...gardenDoc(), entities: [spl, { ...base, id: 'l', type: 'line', p1: { x: 200, y: 100 }, p2: { x: 300, y: 100 } } as CadEntity] };
    const drawn = sampleSplineEntity(spl as SplineEntity, 64);
    const end = drawn[drawn.length - 1];
    let st = startCommand('BLEND', doc, new Set()).nextState!;
    st = handleCommandPoint(st, end, doc, 3).nextState!;
    const sp = apply(doc, handleCommandPoint(st, { x: 201, y: 100 }, doc, 3)).entities.find((e) => e.type === 'spline' && e.id !== 's') as SplineEntity;
    expect(Math.hypot(sp.points[0].x - end.x, sp.points[0].y - end.y)).toBeLessThan(1e-6);
  });
});

describe('council round 7 (Sol): BLEND on a sharply bent CV spline', () => {
  it('the blend leaves the spline along its real end tangent (no kink)', () => {
    const spl = { ...base, id: 's', type: 'spline', mode: 'cv', degree: 3, closed: false, points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }] } as CadEntity;
    const doc: CadDocument = { ...gardenDoc(), entities: [spl, { ...base, id: 'l', type: 'line', p1: { x: -100, y: -50 }, p2: { x: -200, y: -50 } } as CadEntity] };
    let st = startCommand('BLEND', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 3).nextState!;
    const sp = apply(doc, handleCommandPoint(st, { x: -101, y: -50 }, doc, 3)).entities.find((e) => e.type === 'spline' && e.id !== 's') as SplineEntity;
    // The spline starts heading +x (towards CV 1), so the blend must arrive heading +x too, i.e. its first
    // leg points along −x from (0,0) (or its last leg, whichever end sits on the spline).
    const atStart = Math.hypot(sp.points[0].x, sp.points[0].y) < 1e-6;
    const leg = atStart ? { x: sp.points[1].x - sp.points[0].x, y: sp.points[1].y - sp.points[0].y } : { x: sp.points[2].x - sp.points[3].x, y: sp.points[2].y - sp.points[3].y };
    const ang = (Math.atan2(leg.y, leg.x) * 180) / Math.PI;
    expect(Math.abs(Math.abs(ang) - 180)).toBeLessThan(1);
  });
});

describe('council round 8: BLEND on a spline with a doubled end control point', () => {
  it('leaves along the real end direction (straight down from the doubled CV)', () => {
    const spl = { ...base, id: 's', type: 'spline', mode: 'cv', degree: 3, closed: false, points: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }] } as CadEntity;
    const doc: CadDocument = { ...gardenDoc(), entities: [spl, { ...base, id: 'l', type: 'line', p1: { x: 50, y: -100 }, p2: { x: 50, y: -200 } } as CadEntity] };
    let st = startCommand('BLEND', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 3).nextState!;
    const sp = apply(doc, handleCommandPoint(st, { x: 50, y: -101 }, doc, 3)).entities.find((e) => e.type === 'spline' && e.id !== 's') as SplineEntity;
    const atStart = Math.hypot(sp.points[0].x, sp.points[0].y) < 1e-6;
    const leg = atStart ? { x: sp.points[1].x - sp.points[0].x, y: sp.points[1].y - sp.points[0].y } : { x: sp.points[2].x - sp.points[3].x, y: sp.points[2].y - sp.points[3].y };
    const ang = (Math.atan2(leg.y, leg.x) * 180) / Math.PI; // the spline heads +y, so the blend leg points −y
    expect(Math.abs(ang + 90)).toBeLessThan(1);
  });
});

describe('council round 8 (Sol): bridged HATCH links, concave outlines, ring cutters, short spline handles', () => {
  const line = (id: string, x1: number, y1: number, x2: number, y2: number) => ({ ...base, id, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;

  it('core HATCH with a bridged gap keeps the circular hole linked to its circle', () => {
    const d = gardenDoc();
    const doc: CadDocument = {
      ...d,
      settings: { ...d.settings, hatchGapTolerance: 0.02 },
      entities: [line('a', 0, 0, 3, 0), line('b', 3, 0, 3, 3), line('c', 3, 3, 0, 3), line('d', 0, 3, 0, 0.01), circle('hole', 1.5, 1.5, 0.4)],
    };
    const res = handleCommandPoint(startCommand('HATCH', doc, new Set()).nextState!, { x: 0.3, y: 0.3 }, doc, 0.01);
    const h = apply(doc, res).entities.find((e) => e.type === 'hatch');
    expect(h && h.type === 'hatch' ? h.associativeIds ?? [] : []).toContain('hole');
  });

  it('a region laid across the notch of a U does not replace the U (no fill across the notch)', () => {
    const u = { ...base, id: 'u', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 70, y: 100 }, { x: 70, y: 30 }, { x: 30, y: 30 }, { x: 30, y: 100 }, { x: 0, y: 100 }] } as CadEntity;
    const frame = { ...base, id: 'f', type: 'region', loops: [[{ x: 10, y: 60 }, { x: 90, y: 60 }, { x: 90, y: 80 }, { x: 10, y: 80 }], [{ x: 12, y: 62 }, { x: 12, y: 78 }, { x: 88, y: 78 }, { x: 88, y: 62 }]] } as CadEntity;
    const doc: CadDocument = { ...gardenDoc(), entities: [u, frame] };
    const res = handleCommandPoint(startCommand('GRADIENT', doc, new Set()).nextState!, { x: 11, y: 70 }, doc, 0.1);
    const g = apply(doc, res).entities.find((e) => e.type === 'gradient');
    expect(g).toBeTruthy();
    const loops = g && g.type === 'gradient' ? g.loops : [];
    const inside = (p: { x: number; y: number }) => loops.reduce((acc, l) => {
      let c = false;
      for (let i = 0, j = l.length - 1; i < l.length; j = i++) if ((l[i].y > p.y) !== (l[j].y > p.y) && p.x < ((l[j].x - l[i].x) * (p.y - l[i].y)) / (l[j].y - l[i].y) + l[i].x) c = !c;
      return c ? !acc : acc;
    }, false);
    expect(inside({ x: 50, y: 61 })).toBe(false); // the notch stays empty
  });

  it('a selected ring as cutter cuts a ring: its centre stays filled (6800, like SUBTRACT)', () => {
    const ring = { ...base, id: 'ring', type: 'region', loops: [[{ x: 20, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 80 }, { x: 20, y: 80 }], [{ x: 40, y: 40 }, { x: 40, y: 60 }, { x: 60, y: 60 }, { x: 60, y: 40 }]] } as CadEntity;
    const doc: CadDocument = { ...gardenDoc(), entities: [rect('r', 0, 0, 100, 100), ring] };
    const g = apply(doc, startCommand('GRADIENT', doc, new Set(['r', 'ring']))).entities.find((e) => e.type === 'gradient');
    expect(g && g.type === 'gradient' ? polygonBooleanArea(g.loops) : 0).toBeCloseTo(6800, 3);
  });

  for (const handle of [0.002, 0.1, 1]) {
    it(`BLEND follows a clamped CV spline with a ${handle}-unit end handle (no kink)`, () => {
      const spl = { ...base, id: 's', type: 'spline', mode: 'cv', degree: 3, closed: false, points: [{ x: 0, y: 0 }, { x: handle, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }] } as CadEntity;
      const doc: CadDocument = { ...gardenDoc(), entities: [spl, line('l', -100, -50, -200, -50)] };
      let st = startCommand('BLEND', doc, new Set()).nextState!;
      st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 3).nextState!;
      const sp = apply(doc, handleCommandPoint(st, { x: -101, y: -50 }, doc, 3)).entities.find((e) => e.type === 'spline' && e.id !== 's') as SplineEntity;
      const atStart = Math.hypot(sp.points[0].x, sp.points[0].y) < 1e-6;
      const leg = atStart ? { x: sp.points[1].x - sp.points[0].x, y: sp.points[1].y - sp.points[0].y } : { x: sp.points[2].x - sp.points[3].x, y: sp.points[2].y - sp.points[3].y };
      expect(Math.abs(Math.abs((Math.atan2(leg.y, leg.x) * 180) / Math.PI) - 180)).toBeLessThan(0.01);
    });
  }
});

describe('council round 9 (Sol): BLEND on an unclamped CV spline with a flat start', () => {
  it('leaves along the real end tangent (second-order estimate, not the first chord)', () => {
    const spl = { ...base, id: 's', type: 'spline', mode: 'cv', degree: 3, closed: false, knots: [0, 1, 2, 3, 4, 5, 6, 7], points: [{ x: 0, y: 0 }, { x: 0, y: -100 }, { x: 1, y: 0 }, { x: 100, y: 100 }] } as CadEntity;
    const drawn = sampleSplineEntity(spl as SplineEntity, 64);
    const start = drawn[0];
    const doc: CadDocument = { ...gardenDoc(), entities: [spl, { ...base, id: 'l', type: 'line', p1: { x: -100, y: start.y }, p2: { x: -200, y: start.y } } as CadEntity] };
    let st = startCommand('BLEND', doc, new Set()).nextState!;
    st = handleCommandPoint(st, start, doc, 3).nextState!;
    const sp = apply(doc, handleCommandPoint(st, { x: -101, y: start.y }, doc, 3)).entities.find((e) => e.type === 'spline' && e.id !== 's') as SplineEntity;
    const atStart = Math.hypot(sp.points[0].x - start.x, sp.points[0].y - start.y) < 1e-6;
    const leg = atStart ? { x: sp.points[1].x - sp.points[0].x, y: sp.points[1].y - sp.points[0].y } : { x: sp.points[2].x - sp.points[3].x, y: sp.points[2].y - sp.points[3].y };
    // Uniform cubic start derivative = (P2 − P0)/2 = (0.5, 0): the curve heads +x, the blend leg −x.
    expect(Math.abs(Math.abs((Math.atan2(leg.y, leg.x) * 180) / Math.PI) - 180)).toBeLessThan(0.5);
  });
});

describe('council round 6: gradient message counts pieces and holes', () => {
  it('two separate selected shapes are "2 separate areas", not "an area with 1 hole"', () => {
    const doc: CadDocument = { ...gardenDoc(), entities: [rect('a', 0, 0, 100, 100), rect('b', 300, 0, 100, 100)] };
    const res = startCommand('GRADIENT', doc, new Set(['a', 'b']));
    expect(res.logs?.[0]).toMatch(/2 separate areas/);
    expect(res.logs?.[0]).not.toMatch(/hole/);
  });
});
