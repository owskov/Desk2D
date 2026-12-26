import { describe, expect, it } from 'vitest';
import type { Point2D, PolylineVertex } from '@geom/index';
import { createBlankDocument, type ArcEntity, type CadDocument, type CadEntity, type EllipseEntity, type HatchEntity, type LineEntity, type SplineEntity } from './types';
import { applyEntityGripMove, getEntityMetrics, makeBaseProps, translateEntity } from './entityOps';
import { detectFillArea } from './fillArea';
import { syncAssociativeHatches } from '../parametric/associative';
import { handleCommandPoint, startCommand } from '../../engine/commandRunner';

const PI = Math.PI;
const PLATE: PolylineVertex[] = [
  { x: 0, y: 0 },
  { x: 200, y: 0 },
  { x: 200, y: 100 },
  { x: 0, y: 100 },
];

const REL = 1e-6;
const close = (got: number | undefined, want: number, rel = REL) => {
  expect(got).toBeDefined();
  expect(Math.abs(got! - want) / Math.max(Math.abs(want), 1e-9)).toBeLessThan(rel);
};

function docWith(entities: CadEntity[]): CadDocument {
  const doc = createBlankDocument('LooseIslands', 'mm');
  doc.entities = entities;
  return doc;
}

const base = () => makeBaseProps(createBlankDocument());

const pline = (vertices: readonly PolylineVertex[], id: string, closed = true): CadEntity => ({
  ...base(), id, type: 'polyline', closed, vertices: vertices.map((v) => ({ ...v })),
});

const arc = (id: string, cx: number, cy: number, radius: number, startAngle: number, endAngle: number, clockwise = false): ArcEntity => ({
  ...base(), id, type: 'arc', center: { x: cx, y: cy }, radius, startAngle, endAngle, clockwise,
});

const line = (id: string, x1: number, y1: number, x2: number, y2: number): LineEntity => ({
  ...base(), id, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
});

const ellipseArc = (id: string, cx: number, cy: number, rx: number, ry: number, startAngle: number, endAngle: number, rotation = 0): EllipseEntity => ({
  ...base(), id, type: 'ellipse', center: { x: cx, y: cy }, rx, ry, rotation, startAngle, endAngle,
});

const openSpline = (id: string, points: Point2D[]): SplineEntity => ({
  ...base(), id, type: 'spline', closed: false, points,
});

const twoLooseArcs = (prefix: string, cx: number, cy: number, r: number): [ArcEntity, ArcEntity] => [
  arc(`${prefix}1`, cx, cy, r, 0, PI),
  arc(`${prefix}2`, cx, cy, r, PI, 2 * PI),
];

function hatchAt(doc: CadDocument, pick: Point2D): { hatch: HatchEntity; doc: CadDocument; logs: string } {
  const state = startCommand('HATCH', doc, new Set()).nextState!;
  const res = handleCommandPoint(state, pick, doc, 1);
  const next = res.docPatch?.(doc);
  const hatch = next?.entities.find((e): e is HatchEntity => e.type === 'hatch');
  if (!next || !hatch) throw new Error(`no hatch: ${res.logs?.join(' ')}`);
  return { hatch, doc: next, logs: res.logs?.join('\n') ?? '' };
}

function hatchSelected(doc: CadDocument, ids: readonly string[]): { hatch: HatchEntity; doc: CadDocument; logs: string } {
  const res = startCommand('HATCH', doc, new Set(ids));
  const next = res.docPatch?.(doc);
  const hatch = next?.entities.find((e): e is HatchEntity => e.type === 'hatch');
  if (!next || !hatch) throw new Error(`no hatch: ${res.logs?.join(' ')}`);
  return { hatch, doc: next, logs: res.logs?.join('\n') ?? '' };
}

const areaOf = (r: { hatch: HatchEntity; doc: CadDocument }) => getEntityMetrics(r.hatch, r.doc).area;

describe('hatch-halvbuer-01: Fund 5 & Requirement 1 — loose-piece islands (click + selected)', () => {
  const WANT_CIRCLE_R30 = 20000 - 900 * PI;
  const WANT_SLOT = 20000 - 2400 - 225 * PI;
  const WANT_SQUARE_40 = 20000 - 1600;

  it('two loose ARC half-arcs form an island on click-inside AND selected objects', () => {
    const ents: CadEntity[] = [pline(PLATE, 'p0'), ...twoLooseArcs('a', 100, 50, 30)];
    const byClick = hatchAt(docWith(ents), { x: 10, y: 10 });
    expect(byClick.hatch.loops).toHaveLength(2);
    close(areaOf(byClick), WANT_CIRCLE_R30, 1e-9);

    const bySelect = hatchSelected(docWith(ents), ents.map((e) => e.id));
    expect(bySelect.hatch.loops).toHaveLength(2);
    close(areaOf(bySelect), WANT_CIRCLE_R30, 1e-9);
    expect(bySelect.logs).not.toContain('not a closed boundary');
    expect(bySelect.logs).not.toContain('not closed boundaries');
  });

  it('four loose quarter-arcs form a circular island (click + selected)', () => {
    const ents: CadEntity[] = [
      pline(PLATE, 'p0'),
      arc('q1', 100, 50, 30, 0, PI / 2),
      arc('q2', 100, 50, 30, PI / 2, PI),
      arc('q3', 100, 50, 30, PI, 1.5 * PI),
      arc('q4', 100, 50, 30, 1.5 * PI, 2 * PI),
    ];
    const byClick = hatchAt(docWith(ents), { x: 10, y: 10 });
    expect(byClick.hatch.loops).toHaveLength(2);
    close(areaOf(byClick), WANT_CIRCLE_R30, 1e-9);

    const bySelect = hatchSelected(docWith(ents), ents.map((e) => e.id));
    expect(bySelect.hatch.loops).toHaveLength(2);
    close(areaOf(bySelect), WANT_CIRCLE_R30, 1e-9);
  });

  it('slot (langhul) of two loose arcs + two loose lines forms an island (click + selected)', () => {
    const ents: CadEntity[] = [
      pline(PLATE, 'p0'),
      line('s1', 60, 35, 140, 35),
      arc('s2', 140, 50, 15, -PI / 2, PI / 2),
      line('s3', 140, 65, 60, 65),
      arc('s4', 60, 50, 15, PI / 2, 1.5 * PI),
    ];
    const byClick = hatchAt(docWith(ents), { x: 10, y: 10 });
    expect(byClick.hatch.loops).toHaveLength(2);
    close(areaOf(byClick), WANT_SLOT, 1e-9);

    const bySelect = hatchSelected(docWith(ents), ents.map((e) => e.id));
    expect(bySelect.hatch.loops).toHaveLength(2);
    close(areaOf(bySelect), WANT_SLOT, 1e-9);
  });

  it('four loose lines form a square island (click + selected)', () => {
    const ents: CadEntity[] = [
      pline(PLATE, 'p0'),
      line('l1', 80, 30, 120, 30),
      line('l2', 120, 30, 120, 70),
      line('l3', 120, 70, 80, 70),
      line('l4', 80, 70, 80, 30),
    ];
    const byClick = hatchAt(docWith(ents), { x: 10, y: 10 });
    expect(byClick.hatch.loops).toHaveLength(2);
    close(areaOf(byClick), WANT_SQUARE_40, 1e-9);

    const bySelect = hatchSelected(docWith(ents), ents.map((e) => e.id));
    expect(bySelect.hatch.loops).toHaveLength(2);
    close(areaOf(bySelect), WANT_SQUARE_40, 1e-9);
  });

  it('two open spline arcs meeting at endpoints form an island (click + selected)', () => {
    const sp1 = openSpline('sp1', [{ x: 70, y: 50 }, { x: 100, y: 75 }, { x: 130, y: 50 }]);
    const sp2 = openSpline('sp2', [{ x: 130, y: 50 }, { x: 100, y: 25 }, { x: 70, y: 50 }]);
    const ents: CadEntity[] = [pline(PLATE, 'p0'), sp1, sp2];

    const byClick = hatchAt(docWith(ents), { x: 10, y: 10 });
    expect(byClick.hatch.loops).toHaveLength(2);
    const clickArea = areaOf(byClick)!;
    expect(clickArea).toBeGreaterThan(17000);
    expect(clickArea).toBeLessThan(19500);

    const bySelect = hatchSelected(docWith(ents), ents.map((e) => e.id));
    expect(bySelect.hatch.loops).toHaveLength(2);
    close(areaOf(bySelect), clickArea, 1e-6);
  });

  it('two elliptical arcs meeting at endpoints form an island (click + selected)', () => {
    const e1 = ellipseArc('e1', 100, 50, 35, 20, 0, PI);
    const e2 = ellipseArc('e2', 100, 50, 35, 20, PI, 2 * PI);
    const ents: CadEntity[] = [pline(PLATE, 'p0'), e1, e2];
    const want = 20000 - PI * 35 * 20;

    const byClick = hatchAt(docWith(ents), { x: 10, y: 10 });
    expect(byClick.hatch.loops).toHaveLength(2);
    close(areaOf(byClick), want, 5e-3);

    const bySelect = hatchSelected(docWith(ents), ents.map((e) => e.id));
    expect(bySelect.hatch.loops).toHaveLength(2);
    close(areaOf(bySelect), want, 5e-3);
  });

  it('loose outer contour (4 lines) with loose 2-arc hole works on click + selected', () => {
    const ents: CadEntity[] = [
      line('o1', 0, 0, 200, 0),
      line('o2', 200, 0, 200, 100),
      line('o3', 200, 100, 0, 100),
      line('o4', 0, 100, 0, 0),
      ...twoLooseArcs('a', 100, 50, 30),
    ];
    const byClick = hatchAt(docWith(ents), { x: 10, y: 10 });
    expect(byClick.hatch.loops).toHaveLength(2);
    close(areaOf(byClick), WANT_CIRCLE_R30, 1e-9);

    const bySelect = hatchSelected(docWith(ents), ents.map((e) => e.id));
    expect(bySelect.hatch.loops).toHaveLength(2);
    close(areaOf(bySelect), WANT_CIRCLE_R30, 1e-9);
  });

  it('loose 2-arc hole inside a block insert is detected on click-inside', () => {
    const doc = docWith([]);
    doc.blocks.LOOSE_PLATE = {
      name: 'LOOSE_PLATE',
      basePoint: { x: 0, y: 0 },
      entities: [pline(PLATE, 'bp0'), ...twoLooseArcs('ba', 100, 50, 30)],
    };
    doc.entities = [{
      ...base(), id: 'ins1', type: 'insert', blockName: 'LOOSE_PLATE',
      position: { x: 500, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
    }];
    const r = hatchAt(doc, { x: 510, y: 10 });
    expect(r.hatch.loops).toHaveLength(2);
    close(areaOf(r), WANT_CIRCLE_R30, 1e-9);
  });

  it('selected objects with closed 2-arc hole + 1 truly open dangling line reports only the 1 open line', () => {
    const ents: CadEntity[] = [
      pline(PLATE, 'p0'),
      ...twoLooseArcs('a', 100, 50, 30),
      line('dangling', 0, -20, 100, -20),
    ];
    const r = hatchSelected(docWith(ents), ents.map((e) => e.id));
    expect(r.hatch.loops).toHaveLength(2);
    close(areaOf(r), WANT_CIRCLE_R30, 1e-9);
    expect(r.logs).toContain('1 picked object is not a closed boundary and was not filled');
  });
});

describe('hatch-halvbuer-01: Requirement 2 — tolerance & gap behavior', () => {
  it('closes endpoints within outer contour tolerance (5e-4), rejects a real gap (1.0 mm) when HPGAPTOL=0', () => {
    // Within tolerance (5e-4 < tol=1e-3)
    const tight: CadEntity[] = [
      pline(PLATE, 'p0'),
      arc('a1', 100, 50, 30, 0, PI),
      arc('a2', 100, 50.0005, 30, PI, 2 * PI),
    ];
    const rTight = hatchAt(docWith(tight), { x: 10, y: 10 });
    expect(rTight.hatch.loops).toHaveLength(2);

    // Real gap (2 mm > tol=1e-3, HPGAPTOL=0)
    const gapped: CadEntity[] = [
      pline(PLATE, 'p0'),
      arc('a1', 100, 50, 30, 0, PI - 0.1),
      arc('a2', 100, 50, 30, PI + 0.1, 2 * PI),
    ];
    const rGapped = hatchAt(docWith(gapped), { x: 10, y: 10 });
    expect(rGapped.hatch.loops).toHaveLength(1);
    close(areaOf(rGapped), 20000, 1e-9);

    const rGappedSel = hatchSelected(docWith(gapped), gapped.map((e) => e.id));
    expect(rGappedSel.hatch.loops).toHaveLength(1);
    expect(rGappedSel.logs).toContain('2 picked objects are not closed boundaries and was not filled'.replace('was', 'were'));
  });

  it('keeps existing open-outer gap message and hatchGapRepair unchanged', () => {
    const doc = docWith([
      line('l1', 0, 0, 100, 0),
      line('l2', 100, 0, 100, 80),
      line('l3', 100, 80, 0, 80),
      line('l4', 0, 80, 0, 0.8),
    ]);
    const state = startCommand('HATCH', doc, new Set()).nextState!;
    const res = handleCommandPoint(state, { x: 50, y: 40 }, doc, 1);
    expect(res.docPatch).toBeUndefined();
    expect(res.outcome?.persistent).toBe(true);
    expect(res.outcome?.summary).toContain('Boundary is open');
    expect(res.outcome?.hatchGapRepair?.canAutoBridge).toBe(true);
  });

  it('finds a loose 2-arc island inside a gap-bridged outer boundary when HPGAPTOL bridges the outer gap', () => {
    const doc = docWith([
      line('l1', 0, 0, 200, 0),
      line('l2', 200, 0, 200, 100),
      line('l3', 200, 100, 0, 100),
      line('l4', 0, 100, 0, 1.0),
      ...twoLooseArcs('a', 100, 50, 30),
    ]);
    doc.settings.hatchGapTolerance = 2.0;
    const r = hatchAt(doc, { x: 10, y: 10 });
    expect(r.hatch.loops).toHaveLength(2);
    expect(r.logs).toContain('gap-bridged');
  });

  it('applies the same HPGAPTOL to an inner loose chain inside a closed outer contour', () => {
    // Small gap (~1 mm) within HPGAPTOL=2.0 closes into an island; large gap (~12 mm) does not.
    const doc = docWith([
      pline(PLATE, 'p0'),
      arc('a1', 60, 50, 20, 0, PI),
      arc('a2', 60, 50, 20, PI + 0.04, 2 * PI), // gap ~0.8 mm <= 2.0 mm
      arc('b1', 140, 50, 20, 0, PI - 0.3),
      arc('b2', 140, 50, 20, PI + 0.3, 2 * PI), // gap ~11.8 mm > 2.0 mm
    ]);
    doc.settings.hatchGapTolerance = 2.0;
    const r = hatchAt(doc, { x: 10, y: 10 });
    expect(r.hatch.loops).toHaveLength(2);
  });
});

describe('hatch-halvbuer-01: Requirement 3 — islands in islands, touching, duplicates, outside', () => {
  it('island in island of loose half-arcs respects normal, outer, ignore and ring/core picks', () => {
    const ents: CadEntity[] = [
      pline(PLATE, 'p0'),
      ...twoLooseArcs('big', 100, 50, 40),
      ...twoLooseArcs('small', 100, 50, 20),
    ];
    // Normal mode
    const normal = hatchAt(docWith(ents), { x: 10, y: 10 });
    expect(normal.hatch.loops).toHaveLength(3);
    close(areaOf(normal), 20000 - 1600 * PI + 400 * PI, 1e-9);

    // Outer mode
    const docOuter = docWith(ents);
    docOuter.settings.hatchIslandMode = 'outer';
    const outer = hatchAt(docOuter, { x: 10, y: 10 });
    expect(outer.hatch.loops).toHaveLength(2);
    close(areaOf(outer), 20000 - 1600 * PI, 1e-9);

    // Ignore mode
    const docIgnore = docWith(ents);
    docIgnore.settings.hatchIslandMode = 'ignore';
    const ignore = hatchAt(docIgnore, { x: 10, y: 10 });
    expect(ignore.hatch.loops).toHaveLength(1);
    close(areaOf(ignore), 20000, 1e-9);

    // Pick in ring between R40 and R20
    const ring = hatchAt(docWith(ents), { x: 100, y: 15 });
    expect(ring.hatch.loops).toHaveLength(2);
    close(areaOf(ring), 1200 * PI, 1e-9);

    // Pick in core inside R20
    const core = hatchAt(docWith(ents), { x: 100, y: 50 });
    expect(core.hatch.loops).toHaveLength(1);
    close(areaOf(core), 400 * PI, 1e-9);

    // Selected objects
    const sel = hatchSelected(docWith(ents), ents.map((e) => e.id));
    expect(sel.hatch.loops).toHaveLength(3);
    close(areaOf(sel), 20000 - 1200 * PI, 1e-9);
  });

  it('two touching 2-arc holes (horizontal and vertical tangency) both stay empty', () => {
    // Horizontally tangent at (90, 50)
    const hEnts: CadEntity[] = [
      pline(PLATE, 'p0'),
      ...twoLooseArcs('left', 70, 50, 20),
      ...twoLooseArcs('right', 110, 50, 20),
    ];
    const hClick = hatchAt(docWith(hEnts), { x: 10, y: 10 });
    expect(hClick.hatch.loops).toHaveLength(3);
    // Touching loops fall back to polygonBooleanArea on the 96-gon samples (same as touching CIRCLE entities).
    close(areaOf(hClick), 20000 - 800 * PI, 5e-4);

    const hSel = hatchSelected(docWith(hEnts), hEnts.map((e) => e.id));
    expect(hSel.hatch.loops).toHaveLength(3);
    close(areaOf(hSel), 20000 - 800 * PI, 5e-4);

    // Vertically tangent at (100, 50) (tangents at 0 / 2π!)
    const vEnts: CadEntity[] = [
      pline(PLATE, 'p0'),
      ...twoLooseArcs('bot', 100, 30, 20),
      ...twoLooseArcs('top', 100, 70, 20),
    ];
    const vClick = hatchAt(docWith(vEnts), { x: 10, y: 10 });
    expect(vClick.hatch.loops).toHaveLength(3);
    close(areaOf(vClick), 20000 - 800 * PI, 5e-4);
  });

  it('two loose-line holes sharing an edge both stay excluded', () => {
    const ents: CadEntity[] = [
      pline(PLATE, 'p0'),
      line('l1', 40, 30, 80, 30),
      line('l2', 80, 30, 80, 70),
      line('l3', 80, 70, 40, 70),
      line('l4', 40, 70, 40, 30),
      line('r1', 80, 30, 120, 30),
      line('r2', 120, 30, 120, 70),
      line('r3', 120, 70, 80, 70),
    ];
    const r = hatchAt(docWith(ents), { x: 10, y: 10 });
    expect(r.hatch.loops.length).toBeGreaterThanOrEqual(2);
    close(areaOf(r), 20000 - 3200, 1e-9);
  });

  it('duplicate arcs on top of each other produce a single hole (never cancel out)', () => {
    const ents: CadEntity[] = [
      pline(PLATE, 'p0'),
      ...twoLooseArcs('a', 100, 50, 30),
      arc('a1_dup', 100, 50, 30, 0, PI),
      arc('a2_dup', 100, 50, 30, PI, 2 * PI),
    ];
    const byClick = hatchAt(docWith(ents), { x: 10, y: 10 });
    expect(byClick.hatch.loops).toHaveLength(2);
    close(areaOf(byClick), 20000 - 900 * PI, 1e-9);

    const bySelect = hatchSelected(docWith(ents), ents.map((e) => e.id));
    expect(bySelect.hatch.loops).toHaveLength(2);
    close(areaOf(bySelect), 20000 - 900 * PI, 1e-9);
  });

  it('an arc outside the surface does not disturb the hatch', () => {
    const ents: CadEntity[] = [
      pline(PLATE, 'p0'),
      ...twoLooseArcs('a', 100, 50, 30),
      arc('outside_open', 300, 50, 20, 0, PI),
      ...twoLooseArcs('outside_closed', 350, 50, 20),
    ];
    const byClick = hatchAt(docWith(ents), { x: 10, y: 10 });
    expect(byClick.hatch.loops).toHaveLength(2);
    close(areaOf(byClick), 20000 - 900 * PI, 1e-9);
  });

  it('a chord line across a single-entity circle hole does not invert the hole', () => {
    const ents: CadEntity[] = [
      pline(PLATE, 'p0'),
      { ...base(), id: 'c1', type: 'circle', center: { x: 100, y: 50 }, radius: 30 },
      line('chord', 70, 50, 130, 50),
    ];
    const byClick = hatchAt(docWith(ents), { x: 10, y: 10 });
    expect(byClick.hatch.loops).toHaveLength(2);
    close(areaOf(byClick), 20000 - 900 * PI, 1e-9);
  });
});

describe('hatch-halvbuer-01: Requirement 4 — associative sync (move, grip drag, delete) & exports', () => {
  it('follows when both half-arcs are moved together', () => {
    const ents: CadEntity[] = [pline(PLATE, 'p0'), ...twoLooseArcs('a', 100, 50, 30)];
    const r = hatchAt(docWith(ents), { x: 10, y: 10 });
    const prev = r.doc;
    const moved: CadDocument = {
      ...prev,
      entities: prev.entities.map((e) => (e.id === 'a1' || e.id === 'a2' ? translateEntity(e, 30, 0) : e)),
    };
    const synced = syncAssociativeHatches(moved, prev);
    const h = synced.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(h.loops).toHaveLength(2);
    const xs = h.loops[1].map((p) => p.x);
    close(Math.min(...xs), 100, 1e-4);
    close(Math.max(...xs), 160, 1e-4);
    close(getEntityMetrics(h, synced).area, 20000 - 900 * PI, 1e-6);
  });

  it('follows when one half-arc is moved to overlap the other (smaller closed lens) or moved away (hole opens)', () => {
    const ents: CadEntity[] = [pline(PLATE, 'p0'), ...twoLooseArcs('a', 100, 50, 30)];
    const r = hatchAt(docWith(ents), { x: 10, y: 10 });
    const prev = r.doc;

    // Move top half-arc DOWN 10mm so the two arcs intersect at 2 points -> smaller closed lens
    const overlapped: CadDocument = {
      ...prev,
      entities: prev.entities.map((e) => (e.id === 'a1' ? translateEntity(e, 0, -10) : e)),
    };
    const syncedOverlap = syncAssociativeHatches(overlapped, prev);
    const hOverlap = syncedOverlap.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(hOverlap.loops).toHaveLength(2);
    const overlapArea = getEntityMetrics(hOverlap, syncedOverlap).area!;
    expect(overlapArea).toBeGreaterThan(20000 - 900 * PI + 100);
    expect(overlapArea).toBeLessThan(20000 - 100);

    // Move top half-arc UP 20mm so the two arcs no longer meet -> hole opens, hatch fills plate
    const opened: CadDocument = {
      ...prev,
      entities: prev.entities.map((e) => (e.id === 'a1' ? translateEntity(e, 0, 20) : e)),
    };
    const syncedOpen = syncAssociativeHatches(opened, prev);
    const hOpen = syncedOpen.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(hOpen.loops).toHaveLength(1);
    close(getEntityMetrics(hOpen, syncedOpen).area, 20000, 1e-6);
  });

  it('follows grip drag on a spline piece (stays closed, reshapes) and grip drag on an arc (opens hole)', () => {
    // 1. Spline interior grip drag -> stays closed and reshapes hole
    const sp1 = openSpline('sp1', [{ x: 70, y: 50 }, { x: 100, y: 70 }, { x: 130, y: 50 }]);
    const sp2 = openSpline('sp2', [{ x: 130, y: 50 }, { x: 100, y: 30 }, { x: 70, y: 50 }]);
    const rSp = hatchAt(docWith([pline(PLATE, 'p0'), sp1, sp2]), { x: 10, y: 10 });
    const areaBefore = areaOf(rSp)!;
    const draggedSp: CadDocument = {
      ...rSp.doc,
      entities: rSp.doc.entities.map((e) => (e.id === 'sp1' ? applyEntityGripMove(e, 'p1', { x: 100, y: 90 }) : e)),
    };
    const syncedSp = syncAssociativeHatches(draggedSp, rSp.doc);
    const hSp = syncedSp.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(hSp.loops).toHaveLength(2);
    // Bigger hole -> smaller hatched plate area
    expect(getEntityMetrics(hSp, syncedSp).area!).toBeLessThan(areaBefore - 200);

    // 2. Arc mid grip drag (changes radius -> opens gap) -> hatch heals over opened hole
    const rArc = hatchAt(docWith([pline(PLATE, 'p0'), ...twoLooseArcs('a', 100, 50, 30)]), { x: 10, y: 10 });
    const draggedArc: CadDocument = {
      ...rArc.doc,
      entities: rArc.doc.entities.map((e) => (e.id === 'a1' ? applyEntityGripMove(e, 'mid', { x: 100, y: 95 }) : e)),
    };
    const syncedArc = syncAssociativeHatches(draggedArc, rArc.doc);
    const hArc = syncedArc.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(hArc.loops).toHaveLength(1);
    close(getEntityMetrics(hArc, syncedArc).area, 20000, 1e-6);
  });

  it('keeps the hole when one piece or a duplicate arc is deleted', () => {
    const ents: CadEntity[] = [pline(PLATE, 'p0'), ...twoLooseArcs('a', 100, 50, 30)];
    const r = hatchAt(docWith(ents), { x: 10, y: 10 });
    const deleted: CadDocument = { ...r.doc, entities: r.doc.entities.filter((e) => e.id !== 'a1') };
    const synced = syncAssociativeHatches(deleted, r.doc);
    const h = synced.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(h.loops).toHaveLength(2);
    expect(h.associativeLoopGroups?.[1]).toBeFalsy();
    close(getEntityMetrics(h, synced).area, 20000 - 900 * PI, 1e-6);

    // With duplicate arc: deleting one copy leaves the hole closed!
    const dupEnts: CadEntity[] = [pline(PLATE, 'p0'), ...twoLooseArcs('a', 100, 50, 30), arc('a1_dup', 100, 50, 30, 0, PI)];
    const rDup = hatchAt(docWith(dupEnts), { x: 10, y: 10 });
    const delDup: CadDocument = { ...rDup.doc, entities: rDup.doc.entities.filter((e) => e.id !== 'a1_dup') };
    const syncedDup = syncAssociativeHatches(delDup, rDup.doc);
    const hDup = syncedDup.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(hDup.loops).toHaveLength(2);
    close(getEntityMetrics(hDup, syncedDup).area, 20000 - 900 * PI, 1e-6);
  });

  it('detaches associativity and keeps hole shape when the hatch itself moves away from locked half-arcs', () => {
    const doc = docWith([pline(PLATE, 'p0'), ...twoLooseArcs('a', 100, 50, 30)]);
    doc.layers = [...doc.layers, { ...doc.layers[0], name: 'L', locked: false, frozen: false, visible: true }];
    doc.entities = doc.entities.map((e) => (e.id === 'a1' || e.id === 'a2' ? { ...e, layer: 'L' } : e));
    const r = hatchAt(doc, { x: 10, y: 10 });
    const lockedDoc: CadDocument = {
      ...r.doc,
      layers: r.doc.layers.map((l) => (l.name === 'L' ? { ...l, locked: true } : l)),
    };
    const movedDoc: CadDocument = {
      ...lockedDoc,
      entities: lockedDoc.entities.map((e) => (e.id === 'p0' || e.type === 'hatch' ? translateEntity(e, 0, 200) : e)),
    };
    const detached: string[] = [];
    const synced = syncAssociativeHatches(movedDoc, lockedDoc, (e) => detached.push(e.id));
    const h = synced.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(h.loops).toHaveLength(2);
    expect(h.associativeIds).toBeUndefined();
    expect(h.associativeLoopGroups).toBeUndefined();
    expect(detached).toEqual([h.id]);
    close(getEntityMetrics(h, synced).area, 20000 - 900 * PI, 1e-6);
  });

  it('associative sync also works on a hatch created by selected objects', () => {
    const ents: CadEntity[] = [pline(PLATE, 'p0'), ...twoLooseArcs('a', 100, 50, 30)];
    const r = hatchSelected(docWith(ents), ents.map((e) => e.id));
    const moved: CadDocument = {
      ...r.doc,
      entities: r.doc.entities.map((e) => (e.id === 'a1' || e.id === 'a2' ? translateEntity(e, 25, 0) : e)),
    };
    const synced = syncAssociativeHatches(moved, r.doc);
    const h = synced.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(h.loops).toHaveLength(2);
    const xs = h.loops[1].map((p) => p.x);
    close(Math.min(...xs), 95, 1e-4);
    close(Math.max(...xs), 155, 1e-4);
  });

  it('PDF, SVG, .f2d, DXF and DWG all show the same two-arc hole', async () => {
    const HOLE = { x: 100, y: 50, r: 30 };
    const inHole = (p: Point2D) => Math.hypot(p.x - HOLE.x, p.y - HOLE.y) < HOLE.r - 0.5;
    const filled = hatchAt(docWith([pline(PLATE, 'p0'), ...twoLooseArcs('a', 100, 50, 30)]), { x: 10, y: 10 }).doc;
    const circleDoc = hatchAt(
      docWith([pline(PLATE, 'p0'), { ...base(), id: 'c1', type: 'circle', center: { x: 100, y: 50 }, radius: 30 }]),
      { x: 10, y: 10 },
    ).doc;
    const hatchOf = (d: CadDocument) => d.entities.find((e): e is HatchEntity => e.type === 'hatch')!;

    // SVG
    const { exportDocumentToSvg } = await import('../export/svgExporter');
    const svg = exportDocumentToSvg(filled);
    const paths = [...svg.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
    const dPath = paths.sort((a, b) => (b.match(/M /g)?.length ?? 0) - (a.match(/M /g)?.length ?? 0))[0];
    const strokes: [Point2D, Point2D][] = [...dPath.matchAll(/M (-?[\d.]+) (-?[\d.]+) L (-?[\d.]+) (-?[\d.]+)/g)].map((m) => [
      { x: Number(m[1]), y: -Number(m[2]) }, { x: Number(m[3]), y: -Number(m[4]) },
    ]);
    expect(strokes.length).toBeGreaterThan(20);
    expect(strokes.filter((s) => inHole({ x: (s[0].x + s[1].x) / 2, y: (s[0].y + s[1].y) / 2 }))).toEqual([]);

    // PDF
    const { exportDocumentToPdf } = await import('../export/pdfExporter');
    const { generateHatchSegments } = await import('@geom/index');
    const pdfOps = (d: CadDocument) => new TextDecoder('latin1').decode(exportDocumentToPdf(d, d.layouts[0])).match(/-?[\d.]+ -?[\d.]+ l\b/g)?.length ?? 0;
    const overHole: CadDocument = {
      ...filled,
      entities: filled.entities.map((e) => (e.type === 'hatch' ? { ...e, loops: [e.loops[0]], exactLoops: undefined } : e)),
    };
    const segs = (d: CadDocument) => { const h = hatchOf(d); return generateHatchSegments(h.loops, h.pattern, h.angle, h.scale).length; };
    expect(pdfOps(overHole) - pdfOps(filled)).toBe(segs(overHole) - segs(filled));

    // .f2d round-trip preserves loops, exact area, AND associativity!
    const { serializeProject, deserializeProject } = await import('../export/projectIO');
    const backF2d = deserializeProject(serializeProject(filled), 'loose-arc-hole');
    const hF2d = hatchOf(backF2d);
    expect(hF2d.loops).toHaveLength(2);
    close(getEntityMetrics(hF2d, backF2d).area, 20000 - 900 * PI, 1e-9);
    // Associativity still works after .f2d reopen!
    const deletedAfterReopen: CadDocument = { ...backF2d, entities: backF2d.entities.filter((e) => e.id !== 'a1') };
    const syncedAfterReopen = syncAssociativeHatches(deletedAfterReopen, backF2d);
    expect(hatchOf(backF2d).associativeLoopGroups?.[1]).toContain('a1');
    expect(hatchOf(syncedAfterReopen).loops).toHaveLength(2);
    expect(hatchOf(syncedAfterReopen).associativeLoopGroups?.[1]).toBeFalsy();

    // DXF round-trip
    const { writeDxf, parseDxf } = await import('@dxf/index');
    const backDxf = parseDxf(writeDxf(filled), 'loose-arc-hole.dxf');
    const backCircleDxf = parseDxf(writeDxf(circleDoc), 'circle-hole.dxf');
    expect(hatchOf(backDxf).loops).toHaveLength(2);
    close(getEntityMetrics(hatchOf(backDxf), backDxf).area, getEntityMetrics(hatchOf(backCircleDxf), backCircleDxf).area!, 1e-3);

    // DWG round-trip
    const { serializeDrawingDwg } = await import('../export/drawingDwg');
    const { parseDwg } = await import('@dwg/reader');
    const dwgLines = (await parseDwg(serializeDrawingDwg(filled).bytes, 'loose-arc-hole.dwg')).doc.entities
      .filter((e): e is LineEntity => e.type === 'line');
    expect(dwgLines.length).toBeGreaterThan(20);
    expect(dwgLines.filter((l) => inHole({ x: (l.p1.x + l.p2.x) / 2, y: (l.p1.y + l.p2.y) / 2 }))).toEqual([]);
  });
});

describe('hatch-halvbuer-01: Requirement 5 — large drawing (>= 10,000 objects)', () => {
  it('detectFillArea scales sub-quadratically up to 10,000+ objects and still finds a loose 2-arc hole', () => {
    const build = (n: number) => {
      const ents: CadEntity[] = [pline(PLATE, 'p0'), ...twoLooseArcs('a', 100, 50, 30)];
      for (let i = 0; i < n; i++) {
        const gx = 500 + (i % 100) * 20;
        const gy = Math.floor(i / 100) * 20;
        ents.push(line(`bg_${i}`, gx, gy, gx + 10, gy));
      }
      return docWith(ents);
    };
    const small = build(2500);
    const large = build(10000);
    // Warm up
    const res = detectFillArea(large, { x: 10, y: 10 });
    expect(res.loops).not.toBeNull();
    expect(res.loops).toHaveLength(2);

    const measure = (d: CadDocument) => {
      const times: number[] = [];
      for (let k = 0; k < 5; k++) {
        const t0 = performance.now();
        detectFillArea(d, { x: 10, y: 10 });
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      return times[2];
    };
    const tSmall = Math.max(measure(small), 1);
    const tLarge = measure(large);
    // 4x entities must stay well under quadratic (16x) scaling — relative check immune to CPU load.
    expect(tLarge / tSmall).toBeLessThan(8);
  });
});
