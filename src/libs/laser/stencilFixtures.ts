/**
 * Synthetic "one big hole with many tight islands" stencil drawings (test and benchmark fixtures only).
 *
 * Everything here is generated from a seed: no customer artwork, no external data. The pattern reproduces the
 * shape class that made the AI → Laser stencil-bridge stage slow (F-031): one sheet outline, one large cut-out
 * hole and 60–400 dense, smooth, irregular islands inside it with 50 000–200 000 polyline vertices in total.
 * Not imported by the app.
 */
import { createBlankDocument, createId, type CadDocument, type CadEntity, type CircleEntity, type PolylineEntity } from '@core/index';
import type { PolylineVertex } from '@geom/types';

export interface StencilFixtureSpec {
  /** Short public name, e.g. `grid-400`. */
  name: string;
  seed: number;
  /** Islands per row and number of rows. */
  cols: number;
  rows: number;
  /** Vertices per island outline. */
  islandVertices: number;
  /** Centre-to-centre pitch (mm). */
  pitchMm: number;
  /** Clear gap between neighbouring islands (mm). */
  gapMm: number;
  /** Margin between the hole outline and the island field (mm). */
  marginMm: number;
  /** Vertices on each side of the hole outline (1 = plain rectangle). */
  holeSideVertices?: number;
  /** Mix shape types: every 3rd island a CIRCLE entity, every 5th a rounded rectangle with bulge arcs. */
  mixed?: boolean;
}

/** The four public heavy fixtures used by the F-031 timing budget and the output comparison. */
export const HEAVY_STENCIL_SPECS: readonly StencilFixtureSpec[] = [
  { name: 'rows-60', seed: 31, cols: 30, rows: 2, islandVertices: 900, pitchMm: 9, gapMm: 1.4, marginMm: 3 },
  { name: 'ring-150', seed: 32, cols: 50, rows: 3, islandVertices: 480, pitchMm: 7, gapMm: 1.2, marginMm: 2.5, holeSideVertices: 40 },
  { name: 'grid-260', seed: 33, cols: 20, rows: 13, islandVertices: 420, pitchMm: 8, gapMm: 1.5, marginMm: 3 },
  { name: 'grid-400', seed: 34, cols: 20, rows: 20, islandVertices: 500, pitchMm: 7.5, gapMm: 1.3, marginMm: 2.5 },
];

/** Small everyday stencils (one or a few islands): the engine output must stay byte-identical on these. */
export const ORDINARY_STENCIL_SPECS: readonly StencilFixtureSpec[] = [
  { name: 'single-1', seed: 1, cols: 1, rows: 1, islandVertices: 64, pitchMm: 30, gapMm: 6, marginMm: 6 },
  { name: 'pair-2', seed: 2, cols: 2, rows: 1, islandVertices: 48, pitchMm: 24, gapMm: 5, marginMm: 6 },
  { name: 'row-4', seed: 3, cols: 4, rows: 1, islandVertices: 96, pitchMm: 18, gapMm: 4, marginMm: 5 },
  { name: 'grid-6', seed: 4, cols: 3, rows: 2, islandVertices: 72, pitchMm: 16, gapMm: 3, marginMm: 5, holeSideVertices: 6 },
  { name: 'grid-12', seed: 5, cols: 4, rows: 3, islandVertices: 120, pitchMm: 14, gapMm: 2.5, marginMm: 4 },
];

/** Medium drawings (8–90 islands) for the step-by-step comparison against the original sequential subtraction. */
export const MEDIUM_STENCIL_SPECS: readonly StencilFixtureSpec[] = [
  { name: 'm-row-8', seed: 101, cols: 8, rows: 1, islandVertices: 160, pitchMm: 10, gapMm: 2, marginMm: 3 },
  { name: 'm-grid-16', seed: 102, cols: 4, rows: 4, islandVertices: 140, pitchMm: 9, gapMm: 1.5, marginMm: 3, mixed: true },
  { name: 'm-grid-24', seed: 103, cols: 6, rows: 4, islandVertices: 90, pitchMm: 7, gapMm: 1.1, marginMm: 2, holeSideVertices: 12 },
  { name: 'm-rows-30', seed: 104, cols: 15, rows: 2, islandVertices: 200, pitchMm: 8, gapMm: 1.3, marginMm: 2.5, mixed: true },
  { name: 'm-grid-36', seed: 105, cols: 6, rows: 6, islandVertices: 120, pitchMm: 8, gapMm: 1.5, marginMm: 3 },
  { name: 'm-tight-40', seed: 106, cols: 8, rows: 5, islandVertices: 100, pitchMm: 6, gapMm: 0.6, marginMm: 1.2, mixed: true },
  { name: 'm-wide-margin-20', seed: 107, cols: 5, rows: 4, islandVertices: 150, pitchMm: 9, gapMm: 2.5, marginMm: 9, holeSideVertices: 30 },
  { name: 'm-grid-64', seed: 108, cols: 8, rows: 8, islandVertices: 80, pitchMm: 7, gapMm: 1.2, marginMm: 2.5, mixed: true },
  { name: 'm-row-90', seed: 109, cols: 45, rows: 2, islandVertices: 60, pitchMm: 6, gapMm: 1, marginMm: 2 },
];

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function poly(vertices: PolylineVertex[]): PolylineEntity {
  return {
    id: createId(),
    type: 'polyline',
    layer: 'Art',
    color: '#e6edf3',
    linetype: 'CONTINUOUS',
    lineweight: 0.1,
    ltscale: 1,
    visible: true,
    closed: true,
    vertices,
  };
}

/** Axis-aligned rectangle outline with `perSide` vertices per side (counter-clockwise). */
function rectOutline(x0: number, y0: number, x1: number, y1: number, perSide: number): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  const n = Math.max(1, perSide);
  const corners = [
    [x0, y0, x1, y0],
    [x1, y0, x1, y1],
    [x1, y1, x0, y1],
    [x0, y1, x0, y0],
  ];
  for (const [ax, ay, bx, by] of corners) {
    for (let k = 0; k < n; k++) out.push({ x: ax + ((bx - ax) * k) / n, y: ay + ((by - ay) * k) / n });
  }
  return out;
}

export interface StencilFixture {
  spec: StencilFixtureSpec;
  doc: CadDocument;
  islands: number;
  points: number;
}

/** Build one synthetic stencil drawing. */
export function buildStencilFixture(spec: StencilFixtureSpec): StencilFixture {
  const rand = rng(spec.seed);
  const entities: CadEntity[] = [];
  const fieldW = spec.cols * spec.pitchMm;
  const fieldH = spec.rows * spec.pitchMm;
  const hx0 = 10;
  const hy0 = 10;
  const hx1 = hx0 + fieldW + spec.marginMm * 2;
  const hy1 = hy0 + fieldH + spec.marginMm * 2;
  const sheet = poly(rectOutline(0, 0, hx1 + 10, hy1 + 10, 1));
  const hole = poly(rectOutline(hx0, hy0, hx1, hy1, spec.holeSideVertices ?? 1));
  entities.push(sheet, hole);
  let points = sheet.vertices.length + hole.vertices.length;
  const radius = (spec.pitchMm - spec.gapMm) / 2;
  for (let r = 0; r < spec.rows; r++) {
    for (let c = 0; c < spec.cols; c++) {
      const cx = hx0 + spec.marginMm + (c + 0.5) * spec.pitchMm;
      const cy = hy0 + spec.marginMm + (r + 0.5) * spec.pitchMm;
      // Smooth irregular blob that stays inside its cell: r(θ) = R·(1 − a·(1 + sin(kθ + φ))/2).
      const lobes = 2 + Math.floor(rand() * 4);
      const amp = 0.08 + rand() * 0.18;
      const phase = rand() * Math.PI * 2;
      const rot = rand() * Math.PI * 2;
      const k = r * spec.cols + c;
      if (spec.mixed && k % 3 === 1) {
        const circle: CircleEntity = {
          id: createId(),
          type: 'circle',
          layer: 'Art',
          color: '#e6edf3',
          linetype: 'CONTINUOUS',
          lineweight: 0.1,
          ltscale: 1,
          visible: true,
          center: { x: cx, y: cy },
          radius: radius * (0.7 + amp),
        };
        entities.push(circle);
        points += 1;
        continue;
      }
      if (spec.mixed && k % 5 === 2) {
        // Rounded rectangle: straight sides joined by quarter-circle bulge arcs (bulge = tan(90°/4)).
        const hw = radius * 0.85;
        const rc = radius * (0.2 + amp);
        const b = Math.tan(Math.PI / 8);
        entities.push(
          poly([
            { x: cx - hw + rc, y: cy - hw },
            { x: cx + hw - rc, y: cy - hw, bulge: b },
            { x: cx + hw, y: cy - hw + rc },
            { x: cx + hw, y: cy + hw - rc, bulge: b },
            { x: cx + hw - rc, y: cy + hw },
            { x: cx - hw + rc, y: cy + hw, bulge: b },
            { x: cx - hw, y: cy + hw - rc },
            { x: cx - hw, y: cy - hw + rc, bulge: b },
          ]),
        );
        points += 8;
        continue;
      }
      const verts: Array<{ x: number; y: number }> = [];
      for (let i = 0; i < spec.islandVertices; i++) {
        const t = rot + (i / spec.islandVertices) * Math.PI * 2;
        const rr = radius * (1 - amp * (1 + Math.sin(lobes * t + phase)) * 0.5);
        verts.push({ x: cx + rr * Math.cos(t), y: cy + rr * Math.sin(t) });
      }
      entities.push(poly(verts));
      points += verts.length;
    }
  }
  const doc = createBlankDocument(`Synthetic stencil ${spec.name}`, 'mm');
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
  return { spec, doc, islands: spec.cols * spec.rows, points };
}
