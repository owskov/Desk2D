import { describe, expect, it } from 'vitest';
import { arcEndpoints, booleanLoops2D, dist, polygonArea, sampleArc, type Point2D } from '@geom/index';
import {
  createBlankDocument,
  getEntityMetrics,
  makeBaseProps,
  type ArcEntity,
  type CadDocument,
  type CadEntity,
  type HatchEntity,
} from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { handleCommandPoint, startCommand, type ActiveCommandState } from '../../engine/commandRunner';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { expectGrowth } from '../../test-support/growth';
import { repairDimensionVertexRefs, syncAssociativeDimensions, syncAssociativeHatches } from './associative';

// straek-bue-skravering-01 point 3: a hatch whose boundary is exactly the stretched arc follows it, rebuilt from the
// same boundary objects as before. It never re-traces from an old centre or a loose point.

interface Commit {
  doc: CadDocument;
  kept: string[];
  logs: string[];
}

function commit(prev: CadDocument, next: CadDocument, logs: string[] = []): Commit {
  const kept: string[] = [];
  const repaired = repairDimensionVertexRefs(prev, next);
  const doc = syncAssociativeHatches(syncAssociativeDimensions(repaired), prev, undefined, (e) => kept.push(e.id));
  return { doc, kept, logs };
}

function plate(units: 'mm' | 'cm' | 'in', k: number, extra: (b: ReturnType<typeof makeBaseProps>, P: (x: number, y: number) => Point2D) => CadEntity[] = () => []): CadDocument {
  const doc = createBlankDocument(`plate-${units}`, units);
  const b = makeBaseProps(doc);
  const P = (x: number, y: number): Point2D => ({ x: x * k, y: y * k });
  doc.entities = [
    { ...b, id: 'bot', type: 'line', p1: P(0, 0), p2: P(100, 0) },
    { ...b, id: 'right', type: 'line', p1: P(100, 0), p2: P(100, 50) },
    { ...b, id: 'arc', type: 'arc', center: P(90, 50), radius: 10 * k, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
    { ...b, id: 'top', type: 'line', p1: P(90, 60), p2: P(0, 60) },
    { ...b, id: 'left', type: 'line', p1: P(0, 60), p2: P(0, 0) },
    ...extra(b, P),
  ];
  return doc;
}

function hatchAt(doc: CadDocument, seed: Point2D, px: number): CadDocument {
  const st = startCommand('HATCH', doc, new Set()).nextState!;
  const res = handleCommandPoint(st, seed, doc, px);
  expect(res.docPatch).toBeDefined();
  return commit(doc, res.docPatch!(doc)).doc;
}

function stretch(doc: CadDocument, c1: Point2D, c2: Point2D, from: Point2D, to: Point2D, px: number): Commit {
  let st: ActiveCommandState | null = startCommand('STRETCH', doc, new Set()).nextState!;
  st = handleCommandPoint(st!, c1, doc, px).nextState!;
  st = handleCommandPoint(st!, c2, doc, px).nextState!;
  st = handleCommandPoint(st!, from, doc, px).nextState!;
  const res = handleCommandPoint(st!, to, doc, px);
  expect(res.docPatch).toBeDefined();
  expect(res.pushUndo).toBe(true);
  return commit(doc, res.docPatch!(doc), res.logs ?? []);
}

const hatches = (d: CadDocument) => d.entities.filter((e): e is HatchEntity => e.type === 'hatch');
const area = (d: CadDocument, h: HatchEntity) => getEntityMetrics(h, d).area!;

/** Exact area between an arc and its chord. */
function segmentArea(a: ArcEntity): number {
  const { start, end } = arcEndpoints(a);
  const half = dist(start, end) / 2;
  const phi = 2 * Math.asin(Math.min(1, half / a.radius));
  return 0.5 * a.radius * a.radius * (phi - Math.sin(phi));
}

/**
 * Independent check of room A: its new outline (walls plus the stretched arc, finely sampled) clipped to the room's
 * own rectangle, so any part of the arc beyond a wall does not count.
 */
function roomAreaClipped(arc: ArcEntity): number {
  const pts = sampleArc(arc, undefined, 20000);
  const { start } = arcEndpoints(arc);
  const ordered = dist(pts[0], start) < 1e-9 ? pts : pts.slice().reverse();
  const outline: Point2D[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, ...ordered, { x: 0, y: 60 }];
  const room: Point2D[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }];
  return booleanLoops2D([outline], [room], 'intersect').reduce((s, l) => s + Math.abs(polygonArea(l)), 0);
}

const changedIds = (before: CadDocument, after: CadDocument): string[] => {
  const prev = new Map(before.entities.map((e) => [e.id, e]));
  return after.entities.filter((e) => JSON.stringify(e) !== JSON.stringify(prev.get(e.id))).map((e) => e.id).sort();
};

describe('STRETCH one arc end: a hatch bounded by that arc follows it (straek-bue-skravering-01)', () => {
  for (const { units, k } of [
    { units: 'mm' as const, k: 1 },
    { units: 'cm' as const, k: 0.1 },
    { units: 'in' as const, k: 1 / 25.4 },
  ]) {
    it(`rounded plate with a hole: outline follows, hole stays, exact area in ${units}`, () => {
      const px = 0.05 * k;
      const P = (x: number, y: number): Point2D => ({ x: x * k, y: y * k });
      let doc = plate(units, k, (b, Q) => [{ ...b, id: 'hole', type: 'circle', center: Q(30, 30), radius: 5 * k }]);
      doc = hatchAt(doc, P(60, 30), px);
      const [h0] = hatches(doc);
      expect(h0.loops).toHaveLength(2);
      expect(h0.associativeLoopGroups?.[0]?.slice().sort()).toEqual(['arc', 'bot', 'left', 'right', 'top']);
      const quarter = 6000 - 100 + Math.PI * 25;
      expect(area(doc, h0) / (k * k)).toBeCloseTo(quarter - Math.PI * 25, 6);

      const res = stretch(doc, P(95, -5), P(110, 55), P(100, 0), P(120, 0), px);
      const after = res.doc;
      const arc = after.entities.find((e): e is ArcEntity => e.id === 'arc')!;
      expect(dist(arcEndpoints(arc).start, P(120, 50))).toBeLessThan(1e-9 + 1e-6 * k);
      const [h1] = hatches(after);
      // Same boundary objects, same hole, still associative.
      expect(h1.associativeLoopGroups).toEqual(h0.associativeLoopGroups);
      expect(h1.associativeIds).toEqual(h0.associativeIds);
      expect(h1.loops).toHaveLength(2);
      expect(h1.loops[1]).toEqual(h0.loops[1]);
      const expected = (120 * 60 - 0.5 * 10 * 30) * k * k + segmentArea(arc) - Math.PI * 25 * k * k;
      expect(area(after, h1) / expected).toBeCloseTo(1, 6);
      const xs = h1.loops[0].map((p) => p.x);
      expect(Math.max(...xs)).toBeCloseTo(120 * k, 6);
      expect(Math.min(...xs)).toBeCloseTo(0, 6);
      expect(res.kept).toEqual([]);
      expect(changedIds(doc, after)).toEqual(['arc', 'bot', h1.id, 'right'].sort());
    });
  }

  function twoRooms(): { doc: CadDocument; hA: HatchEntity; hB: HatchEntity } {
    const doc0 = createBlankDocument('rooms', 'mm');
    const b = makeBaseProps(doc0);
    doc0.entities = [
      { ...b, id: 'bot', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 } },
      { ...b, id: 'top', type: 'line', p1: { x: 0, y: 60 }, p2: { x: 200, y: 60 } },
      { ...b, id: 'left', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: 60 } },
      { ...b, id: 'mid', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 60 } },
      { ...b, id: 'rightB', type: 'line', p1: { x: 200, y: 0 }, p2: { x: 200, y: 60 } },
      // Room A has a rounded corner at the shared wall (a sliver stays between the arc and the wall corner).
      { ...b, id: 'arcA', type: 'arc', center: { x: 90, y: 50 }, radius: 10, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
    ];
    let doc = hatchAt(doc0, { x: 40, y: 30 }, 0.05);
    doc = hatchAt(doc, { x: 150, y: 30 }, 0.05);
    const [hA, hB] = hatches(doc);
    expect(hA.associativeLoopGroups?.[0]).toContain('arcA');
    expect(hB.associativeLoopGroups?.[0]).not.toContain('arcA');
    expect(area(doc, hA)).toBeCloseTo(100 * 60 - 100 + Math.PI * 25, 6);
    expect(area(doc, hB)).toBeCloseTo(100 * 60, 6);
    return { doc, hA, hB };
  }

  it('room with an arc next to another hatched room: the room follows, the neighbour is untouched', () => {
    const { doc, hA, hB } = twoRooms();
    // Slide the arc's lower end up along the shared wall.
    const res = stretch(doc, { x: 97, y: 47 }, { x: 103, y: 53 }, { x: 100, y: 50 }, { x: 100, y: 55 }, 0.05);
    const after = res.doc;
    const a1 = after.entities.find((e) => e.id === hA.id) as HatchEntity;
    const b1 = after.entities.find((e) => e.id === hB.id) as HatchEntity;
    expect(JSON.stringify(b1)).toBe(JSON.stringify(hB));
    expect(a1.associativeLoopGroups).toEqual(hA.associativeLoopGroups);
    const xsA = a1.loops[0].map((p) => p.x);
    expect(Math.max(...xsA)).toBeLessThanOrEqual(100 + 1e-9);
    expect(Math.min(...xsA)).toBeCloseTo(0, 9);
    const arc = after.entities.find((e): e is ArcEntity => e.id === 'arcA')!;
    // The new arc bulges a little above the top wall: that part is outside the room and is not filled.
    expect(area(after, a1) / roomAreaClipped(arc)).toBeCloseTo(1, 6);
    expect(area(after, a1)).toBeLessThan(100 * 60 - 0.5 * 5 * 10 + segmentArea(arc));
    expect(res.kept).toEqual([]);
    expect(changedIds(doc, after)).toEqual(['arcA', hA.id].sort());
  });

  it('an arc stretched through the shared wall: the room keeps to its own side, the neighbour is untouched', () => {
    const { doc, hA, hB } = twoRooms();
    // Sliding the lower end down makes the arc bulge a little through the shared wall into room B.
    const res = stretch(doc, { x: 97, y: 47 }, { x: 103, y: 53 }, { x: 100, y: 50 }, { x: 100, y: 30 }, 0.05);
    const after = res.doc;
    const a1 = after.entities.find((e) => e.id === hA.id) as HatchEntity;
    const b1 = after.entities.find((e) => e.id === hB.id) as HatchEntity;
    expect(JSON.stringify(b1)).toBe(JSON.stringify(hB));
    const xsA = a1.loops[0].map((p) => p.x);
    expect(Math.max(...xsA)).toBeLessThanOrEqual(100 + 1e-9);
    const arc = after.entities.find((e): e is ArcEntity => e.id === 'arcA')!;
    expect(area(after, a1) / roomAreaClipped(arc)).toBeCloseTo(1, 6);
    expect(area(after, a1)).toBeLessThan(100 * 60 - 0.5 * 10 * 30 + segmentArea(arc));
    expect(res.kept).toEqual([]);
    expect(changedIds(doc, after)).toEqual(['arcA', hA.id].sort());
  });
});

describe('STRETCH one arc end: hatches that cannot follow stay as they were (straek-bue-skravering-01)', () => {
  it('boundary opens (the next wall is on a locked layer): hatch unchanged and reported', () => {
    let doc = plate('mm', 1);
    doc.layers.push({ name: 'LOCK', color: '#ffffff', colorAci: 7, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, locked: true, frozen: false, printable: true });
    doc.entities = doc.entities.map((e) => (e.id === 'right' ? { ...e, layer: 'LOCK' } : e));
    doc = hatchAt(doc, { x: 50, y: 30 }, 0.05);
    const [h0] = hatches(doc);
    expect(h0.associativeLoopGroups?.[0]).toContain('arc');
    const res = stretch(doc, { x: 95, y: 45 }, { x: 105, y: 55 }, { x: 100, y: 50 }, { x: 110, y: 50 }, 0.05);
    const h1 = hatches(res.doc)[0];
    expect(h1).toEqual(h0);
    expect(res.kept).toEqual([h0.id]);
    expect(changedIds(doc, res.doc)).toEqual(['arc']);
  });

  it('hatch on a hidden or locked layer is not touched', () => {
    for (const flags of [{ visible: false, locked: false }, { visible: true, locked: true }]) {
      let doc = plate('mm', 1);
      doc = hatchAt(doc, { x: 50, y: 30 }, 0.05);
      doc.layers.push({ name: 'HX', color: '#ffffff', colorAci: 7, linetype: 'CONTINUOUS', lineweight: 0.25, frozen: false, printable: true, ...flags });
      doc.entities = doc.entities.map((e) => (e.type === 'hatch' ? { ...e, layer: 'HX' } : e));
      const [h0] = hatches(doc);
      const res = stretch(doc, { x: 95, y: -5 }, { x: 110, y: 55 }, { x: 100, y: 0 }, { x: 120, y: 0 }, 0.05);
      expect(hatches(res.doc)[0]).toBe(h0);
    }
  });

  it('a stretched arc that crosses another boundary object leaves the hatch unchanged and reported', () => {
    let doc = plate('mm', 1);
    doc = hatchAt(doc, { x: 50, y: 30 }, 0.05);
    const [h0] = hatches(doc);
    // Drag the arc's lower end far left and up across the top line: the old outline no longer closes as one loop.
    const res = stretch(doc, { x: 97, y: 47 }, { x: 103, y: 53 }, { x: 100, y: 50 }, { x: 40, y: 80 }, 0.05);
    const h1 = hatches(res.doc)[0];
    expect(h1).toEqual(h0);
    expect(res.kept).toEqual([h0.id]);
  });

  it('an outline stretched across a hole leaves the hatch and its hole unchanged and reported', () => {
    let doc = plate('mm', 1, (b, P) => [{ ...b, id: 'hole', type: 'circle', center: P(90, 30), radius: 4 }]);
    doc = hatchAt(doc, { x: 50, y: 30 }, 0.05);
    const [h0] = hatches(doc);
    expect(h0.loops).toHaveLength(2);
    // Pull the right wall and the arc's lower end in to x = 90: the wall now runs through the hole.
    const res = stretch(doc, { x: 97, y: -5 }, { x: 105, y: 53 }, { x: 100, y: 0 }, { x: 90, y: 0 }, 0.05);
    const arc = res.doc.entities.find((e): e is ArcEntity => e.id === 'arc')!;
    expect(dist(arcEndpoints(arc).start, { x: 90, y: 50 })).toBeLessThan(1e-9);
    expect(hatches(res.doc)[0]).toEqual(h0);
    expect(res.kept).toEqual([h0.id]);
  });

  it('STRETCH of a drawing without arcs keeps every hatch as before (regression guard)', () => {
    const doc0 = createBlankDocument('walls', 'mm');
    const b = makeBaseProps(doc0);
    doc0.entities = [
      { ...b, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...b, id: 'l2', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 50 } },
      { ...b, id: 'l3', type: 'line', p1: { x: 100, y: 50 }, p2: { x: 0, y: 50 } },
      { ...b, id: 'l4', type: 'line', p1: { x: 0, y: 50 }, p2: { x: 0, y: 0 } },
      { ...b, id: 'm1', type: 'line', p1: { x: 200, y: 0 }, p2: { x: 300, y: 0 } },
      { ...b, id: 'm2', type: 'line', p1: { x: 300, y: 0 }, p2: { x: 300, y: 50 } },
      { ...b, id: 'm3', type: 'line', p1: { x: 300, y: 50 }, p2: { x: 200, y: 50 } },
      { ...b, id: 'm4', type: 'line', p1: { x: 200, y: 50 }, p2: { x: 200, y: 0 } },
    ];
    let doc = hatchAt(doc0, { x: 50, y: 25 }, 0.05);
    doc = hatchAt(doc, { x: 250, y: 25 }, 0.05);
    const [h1, h2] = hatches(doc);
    const res = stretch(doc, { x: 95, y: -5 }, { x: 110, y: 55 }, { x: 100, y: 0 }, { x: 130, y: 0 }, 0.05);
    const a1 = res.doc.entities.find((e) => e.id === h1.id) as HatchEntity;
    expect(area(res.doc, a1)).toBeCloseTo(130 * 50, 6);
    expect(res.doc.entities.find((e) => e.id === h2.id)).toBe(h2);
    expect(res.kept).toEqual([]);
  });
});

describe('STRETCH one arc end after save and open (straek-bue-skravering-01)', () => {
  it('F2D keeps the links: the reopened plate stretches with hatch and exact area', () => {
    let doc = plate('in', 1 / 25.4);
    doc = hatchAt(doc, { x: 50 / 25.4, y: 30 / 25.4 }, 0.002);
    const reopened = deserializeProject(serializeProject(doc));
    const [h0] = hatches(reopened);
    expect(h0.associativeLoopGroups).toEqual(hatches(doc)[0].associativeLoopGroups);
    const k = 1 / 25.4;
    const res = stretch(reopened, { x: 95 * k, y: -5 * k }, { x: 110 * k, y: 55 * k }, { x: 100 * k, y: 0 }, { x: 120 * k, y: 0 }, 0.002);
    const arc = res.doc.entities.find((e): e is ArcEntity => e.id === 'arc')!;
    const expected = (120 * 60 - 0.5 * 10 * 30) * k * k + segmentArea(arc);
    expect(area(res.doc, hatches(res.doc)[0]) / expected).toBeCloseTo(1, 6);
    // ... and the stretched result reads back unchanged.
    const again = deserializeProject(serializeProject(res.doc));
    expect(area(again, hatches(again)[0]) / expected).toBeCloseTo(1, 6);
  });

  it('DXF keeps the stretched arc and the hatch area', () => {
    let doc = plate('mm', 1);
    doc = hatchAt(doc, { x: 50, y: 30 }, 0.05);
    const res = stretch(doc, { x: 95, y: -5 }, { x: 110, y: 55 }, { x: 100, y: 0 }, { x: 120, y: 0 }, 0.05);
    const arc = res.doc.entities.find((e): e is ArcEntity => e.id === 'arc')!;
    const back = parseDxf(writeDxf(res.doc), 'plate.dxf');
    const arcBack = back.entities.find((e): e is ArcEntity => e.type === 'arc')!;
    expect(dist(arcBack.center, arc.center)).toBeLessThan(1e-6);
    expect(arcBack.radius).toBeCloseTo(arc.radius, 6);
    const hBack = back.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    // DXF stores a hatch outline as straight samples (no arc edges), so its area is the sampled one: within 0.01 %.
    expect(area(back, hBack) / area(res.doc, hatches(res.doc)[0])).toBeCloseTo(1, 4);
  });
});

describe('STRETCH one arc end on a large drawing (straek-bue-skravering-01)', () => {
  it('following the arc grows linearly with the number of plates', () => {
    const template = hatchAt(plate('mm', 1), { x: 50, y: 30 }, 0.05);
    const build = (n: number): { prev: CadDocument; next: CadDocument } => {
      const entities: CadEntity[] = [];
      for (let i = 0; i < n; i++) {
        const dx = i * 200;
        const id = (s: string) => (i === 0 ? s : `${s}_${i}`);
        for (const e of template.entities) {
          const c = structuredClone(e) as CadEntity;
          c.id = id(e.id);
          if (c.type === 'line') {
            c.p1 = { x: c.p1.x + dx, y: c.p1.y };
            c.p2 = { x: c.p2.x + dx, y: c.p2.y };
          } else if (c.type === 'arc') {
            c.center = { x: c.center.x + dx, y: c.center.y };
          } else if (c.type === 'hatch') {
            c.loops = c.loops.map((l) => l.map((p) => ({ x: p.x + dx, y: p.y })));
            c.associativeLoopGroups = c.associativeLoopGroups?.map((g) => g?.map(id) ?? null);
          }
          entities.push(c);
        }
      }
      const prev: CadDocument = { ...template, entities };
      let st: ActiveCommandState | null = startCommand('STRETCH', prev, new Set()).nextState!;
      for (const p of [{ x: 95, y: -5 }, { x: 110, y: 55 }, { x: 100, y: 0 }]) st = handleCommandPoint(st!, p, prev, 0.05).nextState!;
      const next = handleCommandPoint(st!, { x: 120, y: 0 }, prev, 0.05).docPatch!(prev);
      return { prev, next };
    };
    expectGrowth({
      label: 'STRETCH arc end: repair + dimension + hatch sync',
      sizes: [25, 100],
      prepare: build,
      measure: ({ prev, next }) => commit(prev, next).doc,
      check: (doc) => {
        const h = doc.entities.find((e): e is HatchEntity => e.type === 'hatch' && e.associativeLoopGroups?.[0]?.includes('arc') === true)!;
        expect(Math.max(...h.loops[0].map((p) => p.x))).toBeCloseTo(120, 6);
      },
    });
  });
});
