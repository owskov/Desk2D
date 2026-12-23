import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadEntity } from '@core/index';
import { curveSegmentsPerTurn, ellipseScreenSteps, renderCadScene, splineScreenSegmentsPerSpan, worldToScreen } from './canvasRenderer';

// Circles from other CAD programs often arrive as bulge polylines, ELLIPSE or NURBS SPLINE entities. Drawn with a fixed
// number of straight segments they look jagged once zoomed in. Every drawn curve must stay within half a screen pixel
// of the true curve at any zoom, and must cover all of it (an arc drawn the wrong way round misses half of it).
const W = 1920;
const H = 1080;
const TOL_PX = 0.5;
const INK = '#12ab34';
const SELECTED_INK = '#60a5fa';
const base = { layer: '0', color: INK, linetype: 'BYLAYER', lineweight: -1, ltscale: 1 } as const;
type P = { x: number; y: number };

/** Everything the renderer strokes, densely sampled in screen space (canvas arc semantics included). */
function drawnPoints(entity: CadEntity, zoom: number, center: P, selected: boolean, large: boolean): P[] {
  const doc = createBlankDocument();
  // Over 128 objects the renderer switches to its scene index, which passes precomputed bounds to the batcher.
  const filler = large
    ? Array.from({ length: 200 }, (_, i) => ({ ...base, color: '#000001', id: `f${i}`, type: 'line', p1: { x: center.x + 1e5 + i, y: center.y }, p2: { x: center.x + 1e5 + i, y: center.y + 1 } }) as CadEntity)
    : [];
  doc.entities = [entity, ...filler];
  doc.camera = { x: center.x, y: center.y, zoom };
  doc.settings.gridVisible = false;
  const out: P[] = [];
  let path: P[] = [];
  let filled = false;
  let cur: P | null = null;
  const seg = (a: P, b: P) => {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2));
    for (let i = 0; i <= n; i++) path.push({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n });
  };
  // Keep only the entity's own strokes (its colour, or the selection colour), not axes, grips or control polygons.
  const target: Record<string, unknown> = {
    beginPath() { cur = null; path = []; filled = false; },
    // Grip squares are filled; the curves under test never are.
    fill() { filled = true; },
    stroke() {
      if (target.strokeStyle === (selected ? SELECTED_INK : INK) && (selected || !(target.lineDashSet as boolean)) && !filled) out.push(...path);
      path = [];
    },
    setLineDash(d: number[]) { target.lineDashSet = d.length > 0; },
    save() { saved.push(target.lineDashSet as boolean); },
    restore() { target.lineDashSet = saved.pop() ?? false; },
    moveTo(x: number, y: number) { cur = { x, y }; },
    lineTo(x: number, y: number) { if (cur) seg(cur, { x, y }); cur = { x, y }; },
    closePath() { /* closing segment is covered by the caller's own last piece in these shapes */ },
    arc(cx: number, cy: number, r: number, sa: number, ea: number, ccw = false) {
      let sweep = ccw ? sa - ea : ea - sa;
      const full = Math.PI * 2;
      if (sweep >= full) sweep = full;
      else { sweep = ((sweep % full) + full) % full; if (sweep === 0 && sa !== ea) sweep = full; }
      const start = { x: cx + r * Math.cos(sa), y: cy + r * Math.sin(sa) };
      if (cur) seg(cur, start);
      const n = Math.max(8, Math.ceil((r * sweep) / 2));
      for (let i = 0; i <= n; i++) {
        const a = sa + (ccw ? -1 : 1) * sweep * (i / n);
        path.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
      }
      const a = sa + (ccw ? -1 : 1) * sweep;
      cur = { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
    },
    measureText() { return { width: 0 }; },
  };
  const saved: boolean[] = [];
  const ctx = new Proxy(target, {
    get: (t, k) => (k in t ? t[k as string] : () => {}),
    set: (t, k, v) => { t[k as string] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  renderCadScene(ctx, W, H, doc, {
    selectedIds: new Set(selected ? [entity.id] : []), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
    rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
    basePoint: null, activeCommand: null, theme: 'dark', showCrosshair: false,
  });
  return out;
}

/** Largest distance from any point in `a` to the nearest point of `b` (grid-bucketed for speed). */
function oneWay(a: P[], b: P[]): number {
  const cell = 4;
  const grid = new Map<string, P[]>();
  for (const p of b) {
    const k = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(p);
  }
  let worst = 0;
  for (const p of a) {
    const gx = Math.floor(p.x / cell);
    const gy = Math.floor(p.y / cell);
    let best = Infinity;
    // Cells in ring r are at least (r - 1) cells away, so stop once nothing nearer can remain.
    for (let r = 0; r < 64 && best > (r - 1) * cell; r++) {
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        for (const q of grid.get(`${gx + dx},${gy + dy}`) ?? []) best = Math.min(best, Math.hypot(p.x - q.x, p.y - q.y));
      }
    }
    worst = Math.max(worst, best);
  }
  return worst;
}

function check(entity: CadEntity, truth: (t: number) => P, center: P, zoom: number) {
  const ref: P[] = [];
  for (let i = 0; i <= 20000; i++) ref.push(worldToScreen(truth(i / 20000), { x: center.x, y: center.y, zoom }, W, H));
  // Only the part on screen matters; keep a margin so clipping by the viewport never counts.
  const onScreen = (p: P) => p.x > -50 && p.x < W + 50 && p.y > -50 && p.y < H + 50;
  for (const [selected, large] of [[false, false], [true, false], [false, true], [true, true]]) {
    const visibleRef = ref.filter(onScreen);
    const drawn = drawnPoints(entity, zoom, center, selected, large).filter(onScreen);
    const tag = `${entity.type} selected=${selected} large=${large}`;
    expect(drawn.length, `${tag}: nothing drawn`).toBeGreaterThan(100);
    const off = oneWay(drawn, ref);
    const missing = oneWay(visibleRef, drawn);
    expect(off, `${tag}: strays ${off.toFixed(2)} px from the curve`).toBeLessThan(TOL_PX);
    expect(missing, `${tag}: misses part of the curve by ${missing.toFixed(2)} px`).toBeLessThan(TOL_PX + 1.5);
  }
}

const R = 50;
const TAU = Math.PI * 2;
// Radius about 1300 px: corners of a 64- or 72-gon are clearly visible here.
const ZOOM = 26;

describe('curves from other CAD programs stay smooth when zoomed in', () => {
  for (const [label, c] of [['near the origin', { x: 0, y: 0 }], ['at survey coordinates', { x: 512050, y: 6200040 }]] as const) {
    const circle = (t: number) => ({ x: c.x + R * Math.cos(t * TAU), y: c.y + R * Math.sin(t * TAU) });

    it(`bulge-polyline circle ${label}`, () => {
      check({
        ...base, id: 'pl', type: 'polyline', closed: true,
        vertices: [{ x: c.x - R, y: c.y, bulge: 1 }, { x: c.x + R, y: c.y, bulge: 1 }],
      } as CadEntity, circle, { x: c.x, y: c.y + R }, ZOOM);
    });

    it(`ELLIPSE with ratio 1 ${label}`, () => {
      check({ ...base, id: 'el', type: 'ellipse', center: { ...c }, rx: R, ry: R, rotation: 0 } as CadEntity,
        circle, { x: c.x, y: c.y + R }, ZOOM);
    });

    it(`exact NURBS SPLINE circle (9 control points) ${label}`, () => {
      const w = Math.SQRT1_2;
      const cp = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]]
        .map(([x, y]) => ({ x: c.x + R * x, y: c.y + R * y }));
      check({
        ...base, id: 'sp', type: 'spline', mode: 'cv', degree: 2, closed: false, points: cp,
        knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1], weights: [1, w, 1, w, 1, w, 1, w, 1],
      } as CadEntity, circle, { x: c.x, y: c.y + R }, ZOOM);
    });
  }

  it('a rounded slot (straight sides, a convex and a concave bulge) keeps its shape', () => {
    // 0,0 → 100,0 → half circle (bulge 1) up to 100,40 → 0,40 → inward half circle (bulge 1 drawn clockwise: -1) back.
    const slot = {
      ...base, id: 'slot', type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0, bulge: 1 }, { x: 100, y: 40 }, { x: 0, y: 40, bulge: -1 }],
    } as CadEntity;
    const path = (t: number): P => {
      const s = t * 4;
      if (s < 1) return { x: 100 * s, y: 0 };
      if (s < 2) { const a = -Math.PI / 2 + Math.PI * (s - 1); return { x: 100 + 20 * Math.cos(a), y: 20 + 20 * Math.sin(a) }; }
      if (s < 3) return { x: 100 - 100 * (s - 2), y: 40 };
      const a = Math.PI / 2 - Math.PI * (s - 3); return { x: 0 + 20 * Math.cos(a), y: 20 + 20 * Math.sin(a) };
    };
    check(slot, path, { x: 50, y: 20 }, 9);
  });

  it('a rotated half ellipse at high zoom', () => {
    const rot = 0.6;
    const e = { ...base, id: 'he', type: 'ellipse', center: { x: 10, y: 5 }, rx: 60, ry: 30, rotation: rot, startAngle: 0, endAngle: Math.PI } as CadEntity;
    const truth = (t: number): P => {
      const a = Math.PI * t;
      const x = 60 * Math.cos(a);
      const y = 30 * Math.sin(a);
      return { x: 10 + x * Math.cos(rot) - y * Math.sin(rot), y: 5 + x * Math.sin(rot) + y * Math.cos(rot) };
    };
    check(e, truth, { x: 10, y: 5 }, 20);
  });

  it('keeps the earlier light sampling for small curves and bounds the work for huge ones', () => {
    expect(ellipseScreenSteps(10)).toBe(12);
    expect(ellipseScreenSteps(100)).toBe(48);
    expect(ellipseScreenSteps(200)).toBe(72);
    expect(ellipseScreenSteps(1e9)).toBe(4608);
    expect(splineScreenSegmentsPerSpan(30, { points: new Array(9), closed: false, mode: 'cv', degree: 2 })).toBe(6);
    expect(splineScreenSegmentsPerSpan(1e9, { points: new Array(9), closed: false })).toBe(448);
    for (const r of [1, 10, 100, 1000, 10000]) {
      const n = curveSegmentsPerTurn(r);
      expect(r * (1 - Math.cos(Math.PI / n))).toBeLessThanOrEqual(0.25 + 1e-9);
    }
  });
});
