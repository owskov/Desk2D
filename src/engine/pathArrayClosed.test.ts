// ARRAYPATH on a closed path (arraypath-lukket-sti-02). Count n on a closed path must give n different places,
// L/n apart, with no copy on top of another or on top of the original (a hidden double contour is cut twice on a
// laser). Open paths keep both ends. Measure must not add a double at the closing point, and a polyline whose last
// point is its first counts as closed. The preview, the log count and the result agree; ARRAYEDIT, one undo and an
// .f2d round trip keep working, and an array saved by the older code is not changed by just opening it.
import { describe, expect, it } from 'vitest';
import { arcLength, arcSweepCCW, pt, type CurvePrimitive, type Point2D } from '@geom/index';
import {
  createBlankDocument,
  createPathArray,
  divideOrMeasureEntity,
  entityToPrimitives,
  makeBaseProps,
  translateEntity,
  updateAssociativeArray,
  type AssociativeArrayMeta,
  type CadDocument,
  type CadEntity,
} from '@core/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { parseDwg } from '@dwg/reader';
import { parseDxf, writeDxf } from '@dxf/index';
import { computeArrayGhostPreview } from '../components/Wave1ToolPanels';

const TAU = Math.PI * 2;

function doc0(): CadDocument {
  return createBlankDocument('PathArray', 'mm');
}

function add(doc: CadDocument, e: Partial<CadEntity> & { id: string; type: CadEntity['type'] }): CadEntity {
  const ent = { ...makeBaseProps(doc), ...e } as CadEntity;
  doc.entities.push(ent);
  return ent;
}

const dot = (doc: CadDocument, at: Point2D, id = 'src') => add(doc, { id, type: 'circle', center: at, radius: 2 });
const centers = (ents: readonly CadEntity[]) => ents.map((e) => (e.type === 'circle' ? e.center : pt(NaN, NaN)));
const same = (a: Point2D, b: Point2D, tol = 1e-6) => Math.hypot(a.x - b.x, a.y - b.y) <= tol;

/** Arc-length position of a point on the path (nearest primitive). */
function along(prims: readonly CurvePrimitive[], p: Point2D): number {
  let acc = 0;
  let best = { d: Infinity, s: NaN };
  for (const pr of prims) {
    if (pr.kind === 'segment') {
      const dx = pr.p2.x - pr.p1.x, dy = pr.p2.y - pr.p1.y;
      const len = Math.hypot(dx, dy);
      if (len < 1e-12) continue;
      const t = Math.max(0, Math.min(1, ((p.x - pr.p1.x) * dx + (p.y - pr.p1.y) * dy) / (len * len)));
      const d = Math.hypot(pr.p1.x + dx * t - p.x, pr.p1.y + dy * t - p.y);
      if (d < best.d) best = { d, s: acc + t * len };
      acc += len;
    } else if (pr.kind === 'arc') {
      const sweep = pr.clockwise ? -arcSweepCCW(pr.endAngle, pr.startAngle) : arcSweepCCW(pr.startAngle, pr.endAngle);
      const a = Math.atan2(p.y - pr.center.y, p.x - pr.center.x);
      let rel = pr.clockwise ? pr.startAngle - a : a - pr.startAngle;
      rel = ((rel % TAU) + TAU) % TAU;
      if (rel > Math.abs(sweep) + 1e-9) rel = rel - Math.abs(sweep) < TAU - rel ? Math.abs(sweep) : 0;
      const q = { x: pr.center.x + pr.radius * Math.cos(pr.startAngle + Math.sign(sweep) * rel), y: pr.center.y + pr.radius * Math.sin(pr.startAngle + Math.sign(sweep) * rel) };
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < best.d) best = { d, s: acc + rel * pr.radius };
      acc += arcLength(pr);
    } else if (pr.kind === 'circle') {
      const a = ((Math.atan2(p.y - pr.center.y, p.x - pr.center.x) % TAU) + TAU) % TAU;
      const d = Math.abs(Math.hypot(p.x - pr.center.x, p.y - pr.center.y) - pr.radius);
      if (d < best.d) best = { d, s: acc + a * pr.radius };
      acc += TAU * pr.radius;
    }
  }
  expect(best.d).toBeLessThan(1e-6);
  return best.s;
}

function length(prims: readonly CurvePrimitive[]): number {
  return prims.reduce((s, pr) => s + (pr.kind === 'segment' ? Math.hypot(pr.p2.x - pr.p1.x, pr.p2.y - pr.p1.y) : pr.kind === 'arc' ? arcLength(pr) : pr.kind === 'circle' ? TAU * pr.radius : 0), 0);
}

/** Every place (original + copies) is different, and they sit exactly i·L/n along a closed path. */
function expectEvenClosed(doc: CadDocument, path: CadEntity, original: Point2D, copies: readonly CadEntity[], n: number) {
  const prims = entityToPrimitives(path, doc);
  const L = length(prims);
  const places = [original, ...centers(copies)];
  expect(places).toHaveLength(n);
  for (let i = 0; i < places.length; i++) for (let j = i + 1; j < places.length; j++) expect(same(places[i], places[j], 1e-3)).toBe(false);
  const got = places.map((p) => along(prims, p)).map((s) => (s > L - 1e-6 ? s - L : s)).sort((a, b) => a - b);
  got.forEach((s, i) => expect(s).toBeCloseTo((L * i) / n, 5));
}

const rect200 = (doc: CadDocument, closed = true, repeatFirst = false) =>
  add(doc, {
    id: 'path',
    type: 'polyline',
    closed,
    vertices: [pt(0, 0), pt(200, 0), pt(200, 100), pt(0, 100), ...(repeatFirst ? [pt(0, 0)] : [])],
  });

describe('ARRAYPATH on closed paths: n items in n different places', () => {
  it('F1 circle, count 6: 5 copies at 60° steps, none on the original', () => {
    const doc = doc0();
    const path = add(doc, { id: 'path', type: 'circle', center: pt(0, 0), radius: 100 });
    const src = dot(doc, pt(100, 0));
    const copies = createPathArray([src], path, doc, 'count', 6, false);
    expect(copies).toHaveLength(5);
    const angles = centers(copies).map((c) => Math.round(((Math.atan2(c.y, c.x) * 180) / Math.PI + 360) % 360));
    expect(angles).toEqual([60, 120, 180, 240, 300]);
    expectEvenClosed(doc, path, pt(100, 0), copies, 6);
  });

  it('F2 closed rectangle 200×100, count 4: copies at 150, 300 and 450 along it', () => {
    const doc = doc0();
    const path = rect200(doc);
    const src = dot(doc, pt(0, 0));
    const copies = createPathArray([src], path, doc, 'count', 4, false);
    const got = centers(copies);
    expect(got).toHaveLength(3);
    [pt(150, 0), pt(200, 100), pt(50, 100)].forEach((p, i) => expect(same(got[i], p)).toBe(true));
    expectEvenClosed(doc, path, pt(0, 0), copies, 4);
  });

  it('F3 full ellipse, count 8: 8 places with equal length between them', () => {
    const doc = doc0();
    const path = add(doc, { id: 'path', type: 'ellipse', center: pt(0, 0), rx: 100, ry: 50, rotation: 0 } as never);
    const start = entityToPrimitives(path, doc)[0];
    const s0 = start.kind === 'segment' ? start.p1 : pt(NaN, NaN);
    const src = dot(doc, s0);
    const copies = createPathArray([src], path, doc, 'count', 8, false);
    expectEvenClosed(doc, path, s0, copies, 8);
  });

  it('F4 closed polyline with arcs (slot), count 6: 6 places L/6 apart', () => {
    const doc = doc0();
    const path = add(doc, {
      id: 'path',
      type: 'polyline',
      closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0, bulge: 1 }, { x: 100, y: 40 }, { x: 0, y: 40, bulge: 1 }],
    });
    const src = dot(doc, pt(0, 0));
    const copies = createPathArray([src], path, doc, 'count', 6, false);
    expectEvenClosed(doc, path, pt(0, 0), copies, 6);
  });

  it('F5 closed spline, count 5: 5 different places, none on the start', () => {
    const doc = doc0();
    const path = add(doc, { id: 'path', type: 'spline', closed: true, points: [pt(0, 0), pt(100, -20), pt(160, 60), pt(60, 120), pt(-30, 70)] } as never);
    const prims = entityToPrimitives(path, doc);
    const s0 = prims[0].kind === 'segment' ? prims[0].p1 : pt(NaN, NaN);
    const src = dot(doc, s0);
    const copies = createPathArray([src], path, doc, 'count', 5, false);
    expectEvenClosed(doc, path, s0, copies, 5);
  });

  it('F9 a polyline whose last point is its first, without the closed flag, counts as closed', () => {
    const doc = doc0();
    const path = rect200(doc, false, true);
    const src = dot(doc, pt(0, 0));
    const copies = createPathArray([src], path, doc, 'count', 4, false);
    expectEvenClosed(doc, path, pt(0, 0), copies, 4);
  });
});

describe('ARRAYPATH on open paths is unchanged (both ends used)', () => {
  it('F6 open line 0→200, count 5: x = 50, 100, 150, 200', () => {
    const doc = doc0();
    const path = add(doc, { id: 'path', type: 'line', p1: pt(0, 0), p2: pt(200, 0) });
    const copies = createPathArray([dot(doc, pt(0, 0))], path, doc, 'count', 5, false);
    expect(centers(copies).map((c) => Math.round(c.x * 1e6) / 1e6)).toEqual([50, 100, 150, 200]);
  });

  it.each([
    ['open polyline with an arc', { type: 'polyline', closed: false, vertices: [{ x: 0, y: 0 }, { x: 100, y: 0, bulge: 0.6 }, { x: 160, y: 50 }, { x: 160, y: 120 }] }],
    ['open arc', { type: 'arc', center: pt(0, 0), radius: 80, startAngle: 0.2, endAngle: 2.6 }],
    ['open spline', { type: 'spline', closed: false, points: [pt(0, 0), pt(60, 40), pt(120, -10), pt(200, 30)] }],
    ['open rectangle (no closing side)', { type: 'polyline', closed: false, vertices: [pt(0, 0), pt(200, 0), pt(200, 100), pt(0, 100)] }],
  ])('F7 %s, count 5: L/4 apart, the last copy on the end point', (_name, shape) => {
    const doc = doc0();
    const path = add(doc, { id: 'path', ...(shape as object) } as never);
    const prims = entityToPrimitives(path, doc);
    const L = length(prims);
    const first = prims[0];
    const start = first.kind === 'segment' ? first.p1 : first.kind === 'arc' ? pt(first.center.x + first.radius * Math.cos(first.startAngle), first.center.y + first.radius * Math.sin(first.startAngle)) : pt(NaN, NaN);
    expect(along(prims, start)).toBeCloseTo(0, 6);
    const copies = createPathArray([dot(doc, start)], path, doc, 'count', 5, false);
    expect(copies).toHaveLength(4);
    centers(copies).forEach((c, i) => expect(along(prims, c)).toBeCloseTo((L * (i + 1)) / 4, 5));
  });
});

describe('ARRAYPATH Measure (distance) on closed paths: no double at the closing point', () => {
  it.each([
    [150, [pt(150, 0), pt(200, 100), pt(50, 100)]],
    [100, [pt(100, 0), pt(200, 0), pt(200, 100), pt(100, 100), pt(0, 100)]],
    [250, [pt(200, 50), pt(0, 100)]],
  ])('F8 closed rectangle L=600, spacing %d', (spacing, expected) => {
    const doc = doc0();
    const path = rect200(doc);
    const copies = createPathArray([dot(doc, pt(0, 0))], path, doc, 'distance', spacing, false);
    const got = centers(copies);
    expect(got).toHaveLength(expected.length);
    expected.forEach((p, i) => expect(same(got[i], p)).toBe(true));
    for (const c of got) expect(same(c, pt(0, 0), 1e-3)).toBe(false);
  });

  it('F8 circle r=100, spacing L/6: 6 places, none twice', () => {
    const doc = doc0();
    const path = add(doc, { id: 'path', type: 'circle', center: pt(0, 0), radius: 100 });
    const copies = createPathArray([dot(doc, pt(100, 0))], path, doc, 'distance', (TAU * 100) / 6, false);
    expectEvenClosed(doc, path, pt(100, 0), copies, 6);
  });

  it('F8 a polyline closed by a repeated first point gets no double either', () => {
    const doc = doc0();
    const path = rect200(doc, false, true);
    const copies = createPathArray([dot(doc, pt(0, 0))], path, doc, 'distance', 150, false);
    expect(copies).toHaveLength(3);
  });
});

describe('ARRAYPATH direction (align) at the start and over corners', () => {
  const dirOf = (e: CadEntity) => (e.type === 'line' ? Math.round((((Math.atan2(e.p2.y - e.p1.y, e.p2.x - e.p1.x) * 180) / Math.PI) % 360 + 360) % 360) : NaN);

  it('F14 square 100, count 4: copies on the corners turned 90°, 180°, 270° (the way the path goes on)', () => {
    const doc = doc0();
    const path = add(doc, { id: 'path', type: 'polyline', closed: true, vertices: [pt(0, 0), pt(100, 0), pt(100, 100), pt(0, 100)] });
    const src = add(doc, { id: 'src', type: 'line', p1: pt(-5, 0), p2: pt(5, 0) });
    const copies = createPathArray([src], path, doc, 'count', 4, true);
    expect(copies.map(dirOf)).toEqual([90, 180, 270]);
    const mids = copies.map((e) => (e.type === 'line' ? pt((e.p1.x + e.p2.x) / 2, (e.p1.y + e.p2.y) / 2) : pt(NaN, NaN)));
    [pt(100, 0), pt(100, 100), pt(0, 100)].forEach((p, i) => expect(same(mids[i], p)).toBe(true));
  });

  it('F14 circle, count 6: each copy turned another 60°', () => {
    const doc = doc0();
    const path = add(doc, { id: 'path', type: 'circle', center: pt(0, 0), radius: 100 });
    const src = add(doc, { id: 'src', type: 'line', p1: pt(100, -5), p2: pt(100, 5) });
    const copies = createPathArray([src], path, doc, 'count', 6, true);
    expect(copies.map(dirOf)).toEqual([150, 210, 270, 330, 30]);
  });

  it('F14 open L-path: the copy on the corner follows the leg the path goes on along; the end keeps the last leg', () => {
    const doc = doc0();
    const path = add(doc, { id: 'path', type: 'polyline', closed: false, vertices: [pt(0, 0), pt(100, 0), pt(100, 100)] });
    const src = add(doc, { id: 'src', type: 'line', p1: pt(-5, 0), p2: pt(5, 0) });
    const copies = createPathArray([src], path, doc, 'count', 3, true);
    expect(copies.map(dirOf)).toEqual([90, 90]);
  });
});

/** Make a path array exactly as the Array dialog does (App.tsx onArrayPath). */
function makeArray(doc: CadDocument, pathId: string, srcIds: string[], mode: 'count' | 'distance', value: number, align: boolean): AssociativeArrayMeta {
  const path = doc.entities.find((e) => e.id === pathId)!;
  const src = doc.entities.filter((e) => srcIds.includes(e.id));
  const raw = createPathArray(src, path, doc, mode, value, align);
  const meta: AssociativeArrayMeta = {
    arrayId: 'arr1',
    kind: 'path',
    pathEntityId: pathId,
    count: Math.round(raw.length / src.length) + 1,
    rotateItems: align,
    sourceIds: src.map((e) => e.id),
    pathMode: mode,
    ...(mode === 'distance' ? { pathSpacing: value } : {}),
  };
  for (const e of doc.entities) if (srcIds.includes(e.id)) e.arrayMeta = meta;
  doc.entities.push(...raw.map((e) => ({ ...e, arrayMeta: meta })));
  return meta;
}

const members = (doc: CadDocument) => doc.entities.filter((e) => e.arrayMeta?.arrayId === 'arr1');
const angleSet = (doc: CadDocument) =>
  centers(members(doc)).map((c) => Math.round(((Math.atan2(c.y, c.x) * 180) / Math.PI + 360) % 360)).sort((a, b) => a - b);

describe('Preview, log count and result agree', () => {
  it('F10 circle, count 6: preview says 5 copies, the commit makes 5, all places different', () => {
    const doc = doc0();
    add(doc, { id: 'path', type: 'circle', center: pt(0, 0), radius: 100 });
    dot(doc, pt(100, 0));
    const preview = computeArrayGhostPreview(doc, new Set(['src']), { kind: 'path', pathId: 'path', pathMode: 'count', pathVal: 6, pathAlign: true });
    const made = createPathArray([doc.entities[1]], doc.entities[0], doc, 'count', 6, true);
    expect(preview.totalCopies).toBe(5);
    expect(made).toHaveLength(preview.totalCopies);
    makeArray(doc, 'path', ['src'], 'count', 6, true);
    expect(members(doc)).toHaveLength(6);
    expect(angleSet(doc)).toEqual([0, 60, 120, 180, 240, 300]);
    expect(members(doc)[0].arrayMeta?.count).toBe(6);
  });
});

describe('ARRAYEDIT, undo and .f2d on a closed path array', () => {
  it('F11 count 6 → 8 → 4 keeps even spacing; the .f2d round trip keeps geometry and stays editable', () => {
    const doc = doc0();
    add(doc, { id: 'path', type: 'circle', center: pt(0, 0), radius: 100 });
    dot(doc, pt(100, 0));
    makeArray(doc, 'path', ['src'], 'count', 6, true);

    const up = updateAssociativeArray(doc, 'arr1', { count: 8 });
    expect(up.error).toBeUndefined();
    expect(angleSet(up.doc)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);

    // The edit is one new document; the previous one (what one Ctrl+Z restores) is untouched.
    expect(angleSet(doc)).toEqual([0, 60, 120, 180, 240, 300]);

    const reopened = deserializeProject(serializeProject(up.doc), 'x');
    expect(angleSet(reopened)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
    const down = updateAssociativeArray(reopened, 'arr1', { count: 4 });
    expect(down.error).toBeUndefined();
    expect(angleSet(down.doc)).toEqual([0, 90, 180, 270]);
    // A no-change edit of a correct closed array changes nothing
    const again = updateAssociativeArray(down.doc, 'arr1', {});
    expect(again.error).toBeUndefined();
    expect(angleSet(again.doc)).toEqual([0, 90, 180, 270]);
  });

  it('F11 Measure on a closed rectangle: ARRAYEDIT spacing 150 → 100 gives 6 places, no double', () => {
    const doc = doc0();
    rect200(doc);
    dot(doc, pt(0, 0));
    makeArray(doc, 'path', ['src'], 'distance', 150, false);
    expect(members(doc)).toHaveLength(4);
    const up = updateAssociativeArray(doc, 'arr1', { pathSpacing: 100 });
    expect(up.error).toBeUndefined();
    const got = centers(members(up.doc));
    expect(got).toHaveLength(6);
    for (let i = 0; i < got.length; i++) for (let j = i + 1; j < got.length; j++) expect(same(got[i], got[j], 1e-3)).toBe(false);
  });

  it('F12 moving only the path is refused (nothing changed); moving path and array together still edits', () => {
    const doc = doc0();
    add(doc, { id: 'path', type: 'circle', center: pt(0, 0), radius: 100 });
    dot(doc, pt(100, 0));
    makeArray(doc, 'path', ['src'], 'count', 6, true);
    const onlyPath = { ...doc, entities: doc.entities.map((e) => (e.id === 'path' ? translateEntity(e, 50, 0) : e)) };
    const refused = updateAssociativeArray(onlyPath, 'arr1', { count: 8 });
    expect(refused.error).toMatch(/no longer matches its path/);
    expect(refused.doc).toBe(onlyPath);
    const all = { ...doc, entities: doc.entities.map((e) => ({ ...translateEntity(e, 50, 0), arrayMeta: e.arrayMeta })) };
    const ok = updateAssociativeArray(all, 'arr1', { count: 8 });
    expect(ok.error).toBeUndefined();
    expect(members(ok.doc)).toHaveLength(8);
  });

  it('F13 an array saved by the older code (5 copies at 72°, the last on the original) opens unchanged and ARRAYEDIT repairs it', () => {
    const doc = doc0();
    add(doc, { id: 'path', type: 'circle', center: pt(0, 0), radius: 100 });
    const meta: AssociativeArrayMeta = { arrayId: 'arr1', kind: 'path', pathEntityId: 'path', count: 6, rotateItems: false, sourceIds: ['src'], pathMode: 'count' };
    add(doc, { id: 'src', type: 'circle', center: pt(100, 0), radius: 2, arrayMeta: meta });
    // What the older code saved: 5 copies at 72°, 144°, 216°, 288° and 360° (= on the original)
    for (let i = 1; i <= 5; i++) {
      const a = (TAU * i) / 5;
      add(doc, { id: `old${i}`, type: 'circle', center: pt(100 * Math.cos(a), 100 * Math.sin(a)), radius: 2, arrayMeta: meta });
    }
    const text = serializeProject(doc);
    const reopened = deserializeProject(text, 'x');
    expect(JSON.stringify(reopened.entities)).toBe(JSON.stringify(doc.entities));

    const fixed = updateAssociativeArray(reopened, 'arr1', {});
    expect(fixed.error).toBeUndefined();
    expect(angleSet(fixed.doc)).toEqual([0, 60, 120, 180, 240, 300]);
    expect(angleSet(reopened)).toEqual([0, 0, 72, 144, 216, 288]); // one Ctrl+Z brings this back

    const more = updateAssociativeArray(reopened, 'arr1', { count: 8 });
    expect(more.error).toBeUndefined();
    expect(angleSet(more.doc)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
  });

  it('F13 an older Measure array on a closed rectangle (double at the closing point) is repaired by ARRAYEDIT', () => {
    const doc = doc0();
    rect200(doc);
    const meta: AssociativeArrayMeta = { arrayId: 'arr1', kind: 'path', pathEntityId: 'path', count: 5, rotateItems: false, sourceIds: ['src'], pathMode: 'distance', pathSpacing: 150 };
    add(doc, { id: 'src', type: 'circle', center: pt(0, 0), radius: 2, arrayMeta: meta });
    [pt(150, 0), pt(200, 100), pt(50, 100), pt(0, 0)].forEach((c, i) => add(doc, { id: `old${i}`, type: 'circle', center: c, radius: 2, arrayMeta: meta }));
    const fixed = updateAssociativeArray(doc, 'arr1', {});
    expect(fixed.error).toBeUndefined();
    expect(members(fixed.doc)).toHaveLength(4);
  });
});

describe('DIVIDE / MEASURE on closed curves place no point twice', () => {
  it.each([
    ['circle', { type: 'circle', center: pt(0, 0), radius: 100 }],
    ['closed polyline', { type: 'polyline', closed: true, vertices: [pt(0, 0), pt(200, 0), pt(200, 100), pt(0, 100)] }],
  ])('%s', (_name, shape) => {
    const doc = doc0();
    const e = add(doc, { id: 'p', ...(shape as object) } as never);
    for (const [mode, value] of [['divide', 6], ['measure', 150], ['measure', 100]] as const) {
      const pts = divideOrMeasureEntity(e, mode, value, '0').map((p) => p.position);
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) expect(same(pts[i], pts[j], 1e-3)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// arraypath-kilde-paa-sti-01: the places are counted from the source's own place on the path, not from the path's
// start. A source at 90° on a circle with count 6 gave 60/90/120/180/240/300° (only 30° either side of the source),
// and ARRAYEDIT 8 or 4 put a copy exactly on the source (a hidden double contour). The rule: the copies move with the
// path from the source's nearest place on it, s0 (AutoCAD's rigid rule, measured from the source instead of from the
// path start): closed path s0 + i·L/n, open path from the source to its farther end. Numbers: private FACIT.md.
// ---------------------------------------------------------------------------------------------------------------

const deg360 = (c: Point2D) => Math.round(((((Math.atan2(c.y, c.x) * 180) / Math.PI) % 360) + 360) % 360) % 360;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** Every place (original + copies) is different, and they sit exactly s0 + i·L/n along a closed path. */
function expectEvenFrom(doc: CadDocument, path: CadEntity, original: Point2D, copies: readonly CadEntity[], n: number, tol = 1e-3) {
  const prims = entityToPrimitives(path, doc);
  const L = length(prims);
  const places = [original, ...centers(copies)];
  expect(places).toHaveLength(n);
  for (let i = 0; i < places.length; i++) for (let j = i + 1; j < places.length; j++) expect(same(places[i], places[j], tol)).toBe(false);
  const s0 = along(prims, original);
  const rel = places.map((p) => (((along(prims, p) - s0) % L) + L) % L).map((s) => (s > L - 1e-6 ? s - L : s)).sort((a, b) => a - b);
  rel.forEach((s, i) => expect(s).toBeCloseTo((L * i) / n, 5));
}

/** The middle of an arc primitive, in its own direction of travel. */
function arcMid(pr: Extract<CurvePrimitive, { kind: 'arc' }>): Point2D {
  const sweep = pr.clockwise ? -arcSweepCCW(pr.endAngle, pr.startAngle) : arcSweepCCW(pr.startAngle, pr.endAngle);
  const a = pr.startAngle + sweep / 2;
  return pt(pr.center.x + pr.radius * Math.cos(a), pr.center.y + pr.radius * Math.sin(a));
}

const circle50 = (doc: CadDocument) => add(doc, { id: 'path', type: 'circle', center: pt(0, 0), radius: 50 });
const rect100x60 = (doc: CadDocument) =>
  add(doc, { id: 'path', type: 'polyline', closed: true, vertices: [pt(0, 0), pt(100, 0), pt(100, 60), pt(0, 60)] });

describe('ARRAYPATH counts from the source on a closed path (K1)', () => {
  it.each([true, false])('A1 circle r50, source at 90°, count 6 (align %s): 90 + i·60, none on the source', (align) => {
    const doc = doc0();
    const path = circle50(doc);
    const src = dot(doc, pt(0, 50));
    const copies = createPathArray([src], path, doc, 'count', 6, align);
    expect(copies).toHaveLength(5);
    expect(centers(copies).map(deg360)).toEqual([150, 210, 270, 330, 30]);
    expectEvenFrom(doc, path, pt(0, 50), copies, 6);
  });

  it('A3 closed rectangle 100×60, source in the middle of the top edge, count 4: (0,30), (50,0), (100,30)', () => {
    const doc = doc0();
    const path = rect100x60(doc);
    const copies = createPathArray([dot(doc, pt(50, 60))], path, doc, 'count', 4, true);
    const got = centers(copies);
    expect(got).toHaveLength(3);
    [pt(0, 30), pt(50, 0), pt(100, 30)].forEach((p, i) => expect(same(got[i], p)).toBe(true));
    expectEvenFrom(doc, path, pt(50, 60), copies, 4);
  });

  it('A4 closed polyline of two arcs (a circle r50), source at 90°, count 6: 180° is there, 90° only once', () => {
    const doc = doc0();
    const path = add(doc, { id: 'path', type: 'polyline', closed: true, vertices: [{ x: 50, y: 0, bulge: 1 }, { x: -50, y: 0, bulge: 1 }] });
    const copies = createPathArray([dot(doc, pt(0, 50))], path, doc, 'count', 6, false);
    expect(centers(copies).map(deg360).sort((a, b) => a - b)).toEqual([30, 150, 210, 270, 330]);
    expectEvenFrom(doc, path, pt(0, 50), copies, 6);
  });

  it('A5 full ellipse 100×50, source at the top, count 4: the other three quarter points', () => {
    const doc = doc0();
    const path = add(doc, { id: 'path', type: 'ellipse', center: pt(0, 0), rx: 100, ry: 50, rotation: 0 } as never);
    const copies = createPathArray([dot(doc, pt(0, 50))], path, doc, 'count', 4, false);
    const got = centers(copies);
    expect(got).toHaveLength(3);
    [pt(-100, 0), pt(0, -50), pt(100, 0)].forEach((p, i) => expect(same(got[i], p, 1e-3)).toBe(true));
    expectEvenFrom(doc, path, pt(0, 50), copies, 4);
  });

  it('A6 closed spline, source on the curve away from its start, count 5: L/5 steps from the source', () => {
    const doc = doc0();
    const path = add(doc, { id: 'path', type: 'spline', closed: true, points: [pt(0, 0), pt(100, -20), pt(160, 60), pt(60, 120), pt(-30, 70)] } as never);
    const prims = entityToPrimitives(path, doc);
    const k = Math.floor(prims.length * 0.37);
    const on = prims[k].kind === 'segment' ? prims[k].p1 : pt(NaN, NaN);
    expect(along(prims, on)).toBeGreaterThan(1);
    const copies = createPathArray([dot(doc, on)], path, doc, 'count', 5, true);
    expectEvenFrom(doc, path, on, copies, 5);
  });

  it('A7 Measure 100 on the 100×60 rectangle from the top middle: (0,10), (90,0), (70,60), none on the source', () => {
    const doc = doc0();
    const path = rect100x60(doc);
    const copies = createPathArray([dot(doc, pt(50, 60))], path, doc, 'distance', 100, false);
    const got = centers(copies);
    expect(got).toHaveLength(3);
    [pt(0, 10), pt(90, 0), pt(70, 60)].forEach((p, i) => expect(same(got[i], p)).toBe(true));
  });

  it('A9 a source on a corner that is not the start: the corner counts as its place', () => {
    const doc = doc0();
    const path = rect100x60(doc);
    const copies = createPathArray([dot(doc, pt(100, 60))], path, doc, 'count', 4, false);
    expectEvenFrom(doc, path, pt(100, 60), copies, 4);
  });

  it('A10 any source on any closed path: n different places, none on the source (sweep)', () => {
    const shapes: object[] = [
      { type: 'circle', center: pt(0, 0), radius: 50 },
      { type: 'polyline', closed: true, vertices: [pt(0, 0), pt(100, 0), pt(100, 60), pt(0, 60)] },
      { type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 100, y: 0, bulge: 1 }, { x: 100, y: 40 }, { x: 0, y: 40, bulge: 1 }] },
      { type: 'ellipse', center: pt(0, 0), rx: 100, ry: 50, rotation: 0.3 },
    ];
    for (const shape of shapes) {
      const doc = doc0();
      const path = add(doc, { id: 'path', ...shape } as never);
      const prims = entityToPrimitives(path, doc);
      for (const f of [0.13, 0.5, 0.77]) {
        const k = Math.floor(prims.length * f);
        const pr = prims[k];
        const on = pr.kind === 'segment' ? pt((pr.p1.x + pr.p2.x) / 2, (pr.p1.y + pr.p2.y) / 2) : pr.kind === 'circle' ? pt(pr.center.x + pr.radius * Math.cos(f * TAU), pr.center.y + pr.radius * Math.sin(f * TAU)) : pr.kind === 'arc' ? arcMid(pr) : pt(NaN, NaN);
        for (const n of [3, 4, 6, 8]) {
          for (const align of [true, false]) {
            const docN = { ...doc, entities: [path] };
            const src = dot(docN, on);
            expectEvenFrom(docN, path, on, createPathArray([src], path, docN, 'count', n, align), n);
          }
        }
      }
    }
  });
});

describe('ARRAYPATH from the source on an open path (K1)', () => {
  const line100 = (doc: CadDocument) => add(doc, { id: 'path', type: 'line', p1: pt(0, 0), p2: pt(100, 0) });
  const xs = (copies: readonly CadEntity[]) => centers(copies).map((c) => r6(c.x));
  const ys = (copies: readonly CadEntity[]) => centers(copies).map((c) => r6(c.y));

  it('B1 source in the middle, count 5: from the source to the end, x = 62.5, 75, 87.5, 100', () => {
    const doc = doc0();
    const copies = createPathArray([dot(doc, pt(50, 0))], line100(doc), doc, 'count', 5, true);
    expect(xs(copies)).toEqual([62.5, 75, 87.5, 100]);
    expect(ys(copies)).toEqual([0, 0, 0, 0]);
  });

  it('B2 source before the start, count 5: an even row from the source, x = 5, 30, 55, 80', () => {
    const doc = doc0();
    const copies = createPathArray([dot(doc, pt(-20, 0))], line100(doc), doc, 'count', 5, true);
    expect(xs(copies)).toEqual([5, 30, 55, 80]);
  });

  it('B3 source beside the path, count 5: the row keeps its distance, y = 20, x = 47.5 … 100', () => {
    const doc = doc0();
    const copies = createPathArray([dot(doc, pt(30, 20))], line100(doc), doc, 'count', 5, true);
    expect(xs(copies)).toEqual([47.5, 65, 82.5, 100]);
    expect(ys(copies)).toEqual([20, 20, 20, 20]);
  });

  it('B4 source at the end, count 5: back to the start, x = 75, 50, 25, 0 (none on the source)', () => {
    const doc = doc0();
    const copies = createPathArray([dot(doc, pt(100, 0))], line100(doc), doc, 'count', 5, true);
    expect(xs(copies)).toEqual([75, 50, 25, 0]);
  });

  it('B5 Measure 30 from the middle: x = 80', () => {
    const doc = doc0();
    const copies = createPathArray([dot(doc, pt(50, 0))], line100(doc), doc, 'distance', 30, true);
    expect(xs(copies)).toEqual([80]);
  });

  it('B7 open L-path, source on the second leg: copies stay on the path', () => {
    const doc = doc0();
    const path = add(doc, { id: 'path', type: 'polyline', closed: false, vertices: [pt(0, 0), pt(100, 0), pt(100, 100)] });
    const copies = createPathArray([dot(doc, pt(100, 25))], path, doc, 'count', 3, true);
    // From s0 = 125 back to the start (125 > 75): 62.5 and 0 along the path.
    const got = centers(copies);
    expect(got).toHaveLength(2);
    [pt(62.5, 0), pt(0, 0)].forEach((p, i) => expect(same(got[i], p)).toBe(true));
  });
});

describe('ARRAYPATH direction (align) from the source (K1)', () => {
  const dirOf = (e: CadEntity) => (e.type === 'line' ? Math.round((((Math.atan2(e.p2.y - e.p1.y, e.p2.x - e.p1.x) * 180) / Math.PI) % 360 + 360) % 360) : NaN);
  const mid = (e: CadEntity) => (e.type === 'line' ? pt((e.p1.x + e.p2.x) / 2, (e.p1.y + e.p2.y) / 2) : pt(NaN, NaN));

  it('C1 circle r50, a line tangent at 90°, count 4: turned 90°, 180°, 270° and on the circle', () => {
    const doc = doc0();
    const path = circle50(doc);
    const src = add(doc, { id: 'src', type: 'line', p1: pt(-5, 50), p2: pt(5, 50) });
    const copies = createPathArray([src], path, doc, 'count', 4, true);
    expect(copies.map(dirOf)).toEqual([90, 180, 270]);
    [pt(-50, 0), pt(0, -50), pt(50, 0)].forEach((p, i) => expect(same(mid(copies[i]), p)).toBe(true));
  });

  it('C2 rectangle 100×60, a line along the top edge, count 4: every copy lies along its edge', () => {
    const doc = doc0();
    const path = rect100x60(doc);
    const src = add(doc, { id: 'src', type: 'line', p1: pt(45, 60), p2: pt(55, 60) });
    const copies = createPathArray([src], path, doc, 'count', 4, true);
    expect(copies.map(dirOf)).toEqual([90, 180, 270]);
    [pt(0, 30), pt(50, 0), pt(100, 30)].forEach((p, i) => expect(same(mid(copies[i]), p)).toBe(true));
  });

  it('C3 a source in the centre of a circle path: never on top of itself (moved, not turned in place)', () => {
    const doc = doc0();
    const path = circle50(doc);
    const copies = createPathArray([dot(doc, pt(0, 0))], path, doc, 'count', 4, true);
    const places = [pt(0, 0), ...centers(copies)];
    expect(places).toHaveLength(4);
    for (let i = 0; i < places.length; i++) for (let j = i + 1; j < places.length; j++) expect(same(places[i], places[j], 1e-3)).toBe(false);
  });
});

describe('Preview = result from the source (K1)', () => {
  it('D3 the preview shows exactly the copies the commit makes', () => {
    const doc = doc0();
    rect100x60(doc);
    dot(doc, pt(50, 60));
    for (const [mode, val] of [['count', 4], ['distance', 100]] as const) {
      const preview = computeArrayGhostPreview(doc, new Set(['src']), { kind: 'path', pathId: 'path', pathMode: mode, pathVal: val, pathAlign: true });
      const made = createPathArray([doc.entities[1]], doc.entities[0], doc, mode, val, true);
      expect(preview.totalCopies).toBe(made.length);
      expect(JSON.stringify(preview.ghosts.map((g) => (g.type === 'circle' ? [r6(g.center.x), r6(g.center.y)] : g.type)))).toBe(
        JSON.stringify(made.map((g) => (g.type === 'circle' ? [r6(g.center.x), r6(g.center.y)] : g.type))),
      );
    }
  });
});

describe('ARRAYEDIT keeps counting from the source (K1)', () => {
  const setup = () => {
    const doc = doc0();
    circle50(doc);
    dot(doc, pt(0, 50));
    makeArray(doc, 'path', ['src'], 'count', 6, true);
    return doc;
  };
  const distinctMembers = (d: CadDocument) => {
    const cs = centers(members(d));
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) expect(same(cs[i], cs[j], 1e-3)).toBe(false);
  };

  it('A2 count 6 → 8 → 4: 90 + i·45, then 90 + i·90; never two circles at 90°', () => {
    const doc = setup();
    expect(angleSet(doc)).toEqual([30, 90, 150, 210, 270, 330]);
    const up = updateAssociativeArray(doc, 'arr1', { count: 8 });
    expect(up.error).toBeUndefined();
    expect(angleSet(up.doc)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
    distinctMembers(up.doc);
    const down = updateAssociativeArray(up.doc, 'arr1', { count: 4 });
    expect(down.error).toBeUndefined();
    expect(angleSet(down.doc)).toEqual([0, 90, 180, 270]);
    distinctMembers(down.doc);
  });

  it('D1 spacing and align edits on the rectangle from the top middle; .f2d round trip stays editable', () => {
    const doc = doc0();
    rect100x60(doc);
    dot(doc, pt(50, 60));
    makeArray(doc, 'path', ['src'], 'distance', 100, true);
    const spaced = updateAssociativeArray(doc, 'arr1', { pathSpacing: 80 });
    expect(spaced.error).toBeUndefined();
    const got = centers(members(spaced.doc)).filter((c) => !same(c, pt(50, 60)));
    // s0 = 210, L = 320: 290, 50, 130 → (0,30), (50,0), (100,30)
    expect(got).toHaveLength(3);
    [pt(0, 30), pt(50, 0), pt(100, 30)].forEach((p) => expect(got.some((c) => same(c, p))).toBe(true));
    const flat = updateAssociativeArray(spaced.doc, 'arr1', { rotateItems: false });
    expect(flat.error).toBeUndefined();
    const back = deserializeProject(serializeProject(flat.doc), 'x');
    const again = updateAssociativeArray(back, 'arr1', {});
    expect(again.error).toBeUndefined();
    expect(JSON.stringify(centers(members(again.doc)))).toBe(JSON.stringify(centers(members(back))));
  });

  it('D1 moving path and array together keeps the places from the source', () => {
    const doc = setup();
    const moved = { ...doc, entities: doc.entities.map((e) => ({ ...translateEntity(e, 30, -10), arrayMeta: e.arrayMeta })) };
    const ok = updateAssociativeArray(moved, 'arr1', { count: 4 });
    expect(ok.error).toBeUndefined();
    const angles = centers(members(ok.doc)).map((c) => deg360(pt(c.x - 30, c.y + 10))).sort((a, b) => a - b);
    expect(angles).toEqual([0, 90, 180, 270]);
  });

  it('D2 an array saved with the places from the path start (udvikling before this fix) opens unchanged and ARRAYEDIT repairs it', () => {
    const doc = doc0();
    circle50(doc);
    const meta: AssociativeArrayMeta = { arrayId: 'arr1', kind: 'path', pathEntityId: 'path', count: 6, rotateItems: true, sourceIds: ['src'], pathMode: 'count' };
    add(doc, { id: 'src', type: 'circle', center: pt(0, 50), radius: 2, arrayMeta: meta });
    // What that code made: copies at 60, 120, 180, 240, 300° (counted from the start, place 0 skipped).
    for (let i = 1; i <= 5; i++) {
      const a = (TAU * i) / 6;
      add(doc, { id: `old${i}`, type: 'circle', center: pt(50 * Math.cos(a), 50 * Math.sin(a)), radius: 2, arrayMeta: meta });
    }
    const reopened = deserializeProject(serializeProject(doc), 'x');
    expect(JSON.stringify(reopened.entities)).toBe(JSON.stringify(doc.entities));
    const fixed = updateAssociativeArray(reopened, 'arr1', {});
    expect(fixed.error).toBeUndefined();
    expect(angleSet(fixed.doc)).toEqual([30, 90, 150, 210, 270, 330]);
    expect(angleSet(reopened)).toEqual([60, 90, 120, 180, 240, 300]);
  });

  it('D2 a beta.38 array with the source away from the start (both ends, n−1 places) is still recognised', () => {
    const doc = doc0();
    circle50(doc);
    const meta: AssociativeArrayMeta = { arrayId: 'arr1', kind: 'path', pathEntityId: 'path', count: 6, rotateItems: false, sourceIds: ['src'], pathMode: 'count' };
    add(doc, { id: 'src', type: 'circle', center: pt(0, 50), radius: 2, arrayMeta: meta });
    for (let i = 1; i <= 5; i++) {
      const a = (TAU * i) / 5;
      add(doc, { id: `old${i}`, type: 'circle', center: pt(50 * Math.cos(a), 50 * Math.sin(a)), radius: 2, arrayMeta: meta });
    }
    const fixed = updateAssociativeArray(doc, 'arr1', {});
    expect(fixed.error).toBeUndefined();
    expect(angleSet(fixed.doc)).toEqual([30, 90, 150, 210, 270, 330]);
  });
});

describe.each([
  ['DWG', async (d: CadDocument) => (await parseDwg(serializeDrawingDwg(d).bytes, 'Sti.dwg')).doc],
  ['DXF', async (d: CadDocument) => parseDxf(writeDxf(d), 'Sti.dxf')],
] as const)('%s keeps a path array counted from the source (K1)', (_format, reopen) => {
  const arrayOf = (d: CadDocument) => d.entities.filter((e) => e.arrayMeta);
  const angles = (d: CadDocument) => centers(arrayOf(d).filter((e) => e.type === 'circle')).map(deg360).sort((a, b) => a - b);

  it('D1 opens as the same array; ARRAYEDIT 8 and 4 give the same places as before saving', async () => {
    const doc = doc0();
    circle50(doc);
    dot(doc, pt(0, 50));
    makeArray(doc, 'path', ['src'], 'count', 6, true);
    const back = await reopen(doc);
    expect(angles(back)).toEqual([30, 90, 150, 210, 270, 330]);
    const id = arrayOf(back)[0].arrayMeta!.arrayId;
    expect(new Set(arrayOf(back).map((e) => e.arrayMeta!.arrayId)).size).toBe(1);
    for (const count of [8, 4]) {
      const before = updateAssociativeArray(doc, 'arr1', { count });
      const after = updateAssociativeArray(back, id, { count });
      expect(after.error).toBeUndefined();
      expect(angles(after.doc)).toEqual(angles(before.doc));
    }
    expect(angles(updateAssociativeArray(back, id, { count: 8 }).doc)).toEqual([0, 45, 90, 135, 180, 225, 270, 315]);
  });

  it('D2 an array saved with the older places opens as an array, unchanged', async () => {
    const doc = doc0();
    circle50(doc);
    const meta: AssociativeArrayMeta = { arrayId: 'arr1', kind: 'path', pathEntityId: 'path', count: 6, rotateItems: true, sourceIds: ['src'], pathMode: 'count' };
    add(doc, { id: 'src', type: 'circle', center: pt(0, 50), radius: 2, arrayMeta: meta });
    for (let i = 1; i <= 5; i++) {
      const a = (TAU * i) / 6;
      add(doc, { id: `old${i}`, type: 'circle', center: pt(50 * Math.cos(a), 50 * Math.sin(a)), radius: 2, arrayMeta: meta });
    }
    const back = await reopen(doc);
    expect(arrayOf(back)).toHaveLength(6);
    expect(angles(back)).toEqual([60, 90, 120, 180, 240, 300]);
    const fixed = updateAssociativeArray(back, arrayOf(back)[0].arrayMeta!.arrayId, {});
    expect(fixed.error).toBeUndefined();
    expect(angles(fixed.doc)).toEqual([30, 90, 150, 210, 270, 330]);
  });
});

