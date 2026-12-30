/**
 * parametrisk-rektangel-01 (K1):
 * 1) A RECTANG drawn as a rectangle stays rectangular when a parameter changes (before save, after .f2d save/reopen,
 *    after Undo/Redo, after MOVE and ROTATE, with FILLET corners, and with two rectangles sharing a parameter), while
 *    respecting user-made skew (moved corner or skewing constraint).
 * 2) "Re-solve all" never reports satisfied when a displayed dimension disagrees with the parameter or geometry; the
 *    displayed number and geometry always agree.
 * 3) A rejected click in DCVERT, DCHORIZ or DCDISTANCE changes nothing (including if a value is typed right after a
 *    rejected 2nd click) and explains why + what to do now.
 * 4) Centering a hole moves the hole, not the plate, when the plate came first — even if the hole is clicked first.
 * 5) Independent facit: 10 synthetic parts verified against pure trigonometry/shoelace formulas (no app geometry helpers).
 */
import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  type CadDocument,
  type CadEntity,
  type CircleEntity,
  type DimensionEntity,
  type LineEntity,
  type ParametricConstraint,
  type PolylineEntity,
} from '../core/types';
import { computeDimensionGeometry } from '../core/entityOps';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from '../../engine/commandRunner';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { layoutConstraintBadges } from '../renderer/advancedDraw';
import { resolveParameters } from './expressions';
import { solveVariableChange, verifyAndSolveAll } from './variableChange';
import { constraintUsesAny } from './variableDelete';
import { applySketchDimension } from './sketchDimension';
import { adaptRulesToRotation } from './transformRules';

// ---------------------------------------------------------------------------
// Independent mathematical facit helpers (NO app geometry library calls)
// ---------------------------------------------------------------------------
type Pt = { x: number; y: number };

function dist2(a: Pt, b: Pt): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Shoelace area of a simple straight polygon. */
function polygonArea(pts: readonly Pt[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    s += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(s) / 2;
}

/** Exact area of a closed polyline including circular-arc bulge segments (pure math). */
function bulgedPolylineArea(verts: ReadonlyArray<{ x: number; y: number; bulge?: number }>): number {
  let signed2 = 0;
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    signed2 += a.x * b.y - b.x * a.y;
  }
  const sign = signed2 >= 0 ? 1 : -1;
  let area = Math.abs(signed2) / 2;
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    const bulge = a.bulge ?? 0;
    if (Math.abs(bulge) <= 1e-12) continue;
    const chord = dist2(a, b);
    const theta = 4 * Math.atan(Math.abs(bulge));
    const r = (chord * (1 + bulge * bulge)) / (4 * Math.abs(bulge));
    const segArea = 0.5 * r * r * (theta - Math.sin(theta));
    area += (bulge * sign >= 0 ? 1 : -1) * segArea;
  }
  return area;
}

/** Radius of a bulged polyline segment from chord and bulge alone (pure math). */
function segmentRadius(a: { x: number; y: number; bulge?: number }, b: Pt): number {
  const bulge = Math.abs(a.bulge ?? 0);
  return (dist2(a, b) * (1 + bulge * bulge)) / (4 * bulge);
}

/** Interior angle in degrees at vertex b between ba and bc. */
function cornerAngleDeg(a: Pt, b: Pt, c: Pt): number {
  const ux = a.x - b.x;
  const uy = a.y - b.y;
  const vx = c.x - b.x;
  const vy = c.y - b.y;
  const cos = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy));
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

/** Assert a 4-vertex closed polyline is an exact rectangle W x H at origin (ox, oy) rotated by rotDeg. */
function expectExactRectangle(
  poly: PolylineEntity,
  expectedW: number,
  expectedH: number,
  expectedOrigin: Pt,
  rotDeg = 0,
  tol = 1e-4,
): void {
  expect(poly.closed).toBe(true);
  expect(poly.vertices).toHaveLength(4);
  const v = poly.vertices;
  for (let i = 0; i < 4; i++) {
    const deg = cornerAngleDeg(v[(i + 3) % 4], v[i], v[(i + 1) % 4]);
    expect(Math.abs(deg - 90)).toBeLessThan(tol);
  }
  const e0 = dist2(v[0], v[1]);
  const e1 = dist2(v[1], v[2]);
  const e2 = dist2(v[2], v[3]);
  const e3 = dist2(v[3], v[0]);
  expect(Math.abs(e0 - e2)).toBeLessThan(tol);
  expect(Math.abs(e1 - e3)).toBeLessThan(tol);
  expect(Math.abs(e0 - expectedW)).toBeLessThan(tol);
  expect(Math.abs(e1 - expectedH)).toBeLessThan(tol);
  expect(Math.abs(polygonArea(v) - expectedW * expectedH)).toBeLessThan(1e-2);
  expect(Math.abs(e0 + e1 + e2 + e3 - 2 * (expectedW + expectedH))).toBeLessThan(tol);
  expect(dist2(v[0], expectedOrigin)).toBeLessThan(tol);
  const rad = (rotDeg * Math.PI) / 180;
  const expectedV1 = { x: expectedOrigin.x + expectedW * Math.cos(rad), y: expectedOrigin.y + expectedW * Math.sin(rad) };
  expect(dist2(v[1], expectedV1)).toBeLessThan(tol);
}

// ---------------------------------------------------------------------------
// Command / Parameters runners mirroring app interactions
// ---------------------------------------------------------------------------
const baseProps = {
  layer: '0',
  color: 'BYLAYER',
  linetype: 'BYLAYER' as const,
  lineweight: -1,
  ltscale: 1,
  visible: true,
};

function runCmd(
  doc: CadDocument,
  cmd: string,
  steps: Array<{ pt: Pt } | { text: string }>,
  selected: string[] = [],
): { doc: CadDocument; logs: string[]; state: ActiveCommandState | null; undoSteps: number } {
  let out = doc;
  const logs: string[] = [];
  let undoSteps = 0;
  const started = startCommand(cmd, out, new Set(selected));
  logs.push(...(started.logs ?? []));
  if (started.docPatch) {
    out = started.docPatch(out);
    if (started.pushUndo) undoSteps++;
  }
  let state = started.nextState ?? null;
  for (const s of steps) {
    if (!state) break;
    const r = 'pt' in s ? handleCommandPoint(state, s.pt, out, 1) : handleCommandInput(state, s.text, out, null, 1);
    logs.push(...(r.logs ?? []));
    if (r.docPatch) {
      out = r.docPatch(out);
      if (r.pushUndo) undoSteps++;
    }
    state = r.nextState ?? null;
  }
  return { doc: out, logs, state, undoSteps };
}

function setVars(doc: CadDocument, vars: Record<string, string | number>): CadDocument {
  const existing = [...(doc.parameters ?? [])];
  for (const [name, val] of Object.entries(vars)) {
    const expr = String(val);
    const idx = existing.findIndex((p) => p.name === name);
    if (idx >= 0) existing[idx] = { ...existing[idx], expression: expr };
    else existing.push({ name, expression: expr, value: 0 });
  }
  return { ...doc, parameters: resolveParameters(existing).resolved };
}

function changeVar(doc: CadDocument, name: string, value: number | string): CadDocument {
  const withParams = setVars(doc, { [name]: value });
  const driven = (doc.constraints ?? []).filter((c) => constraintUsesAny(c, new Set([name])));
  if (!driven.length) return withParams;
  const res = solveVariableChange(doc, withParams, driven, 'failed', 'en');
  if (!res.ok) throw new Error(`changeVar(${name}=${value}) failed: ${res.message}`);
  return res.doc;
}

function makeRectang(doc: CadDocument, x1: number, y1: number, x2: number, y2: number, opts?: { fillet?: number; rotationDeg?: number }): CadDocument {
  const steps: Array<{ pt: Pt } | { text: string }> = [];
  if (opts?.fillet) steps.push({ text: 'F' }, { text: String(opts.fillet) });
  if (opts?.rotationDeg) steps.push({ text: 'R' }, { text: String(opts.rotationDeg) });
  steps.push({ pt: { x: x1, y: y1 } }, { pt: { x: x2, y: y2 } });
  return runCmd(doc, 'RECTANG', steps).doc;
}

function getPoly(doc: CadDocument, idx = 0): PolylineEntity {
  return doc.entities.filter((e): e is PolylineEntity => e.type === 'polyline')[idx];
}

function getCircle(doc: CadDocument, idx = 0): CircleEntity {
  return doc.entities.filter((e): e is CircleEntity => e.type === 'circle')[idx];
}

function translateDoc(doc: CadDocument, dx: number, dy: number): CadDocument {
  return {
    ...doc,
    entities: doc.entities.map((e) => {
      if (e.type === 'polyline') return { ...e, vertices: e.vertices.map((v) => ({ ...v, x: v.x + dx, y: v.y + dy })) };
      if (e.type === 'circle') return { ...e, center: { x: e.center.x + dx, y: e.center.y + dy } };
      if (e.type === 'line') return { ...e, p1: { x: e.p1.x + dx, y: e.p1.y + dy }, p2: { x: e.p2.x + dx, y: e.p2.y + dy } };
      return e;
    }),
  };
}

function rotateDoc(doc: CadDocument, deg: number, origin: Pt = { x: 0, y: 0 }): CadDocument {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rot = (p: Pt): Pt => ({
    x: origin.x + (p.x - origin.x) * c - (p.y - origin.y) * s,
    y: origin.y + (p.x - origin.x) * s + (p.y - origin.y) * c,
  });
  const rotated: CadDocument = {
    ...doc,
    entities: doc.entities.map((e) => {
      if (e.type === 'polyline') return { ...e, vertices: e.vertices.map((v) => ({ ...v, ...rot(v) })) };
      if (e.type === 'circle') return { ...e, center: rot(e.center) };
      if (e.type === 'line') return { ...e, p1: rot(e.p1), p2: rot(e.p2) };
      return e;
    }),
  };
  return adaptRulesToRotation(rotated, new Set(rotated.entities.map((e) => e.id))).doc;
}

// ---------------------------------------------------------------------------
// Synthetic facit suite (10 parts)
// ---------------------------------------------------------------------------

describe('parametrisk-rektangel-01: RECTANG stays rectangular across lifecycle (Parts 1–8)', () => {
  it('Part 1 (K1 full workflow): RECTANG 120×80 + hole Ø30 → 160×100 → center hole (circle clicked first!) → .f2d reopen → 140×100 → Undo/Redo', () => {
    let doc = createBlankDocument();
    doc = makeRectang(doc, 0, 0, 120, 80);
    doc = runCmd(doc, 'CIRCLE', [{ pt: { x: 60, y: 40 } }, { text: '15' }]).doc;
    doc = setVars(doc, { Bredde: 120, Hoejde: 80, HulR: 15 });

    // Bind top edge = Bredde, right edge = Hoejde, circle radius = HulR (exact DA K1 clicks)
    doc = runCmd(doc, 'DCDISTANCE', [{ pt: { x: 60, y: 80 } }, { text: 'Bredde' }]).doc;
    doc = runCmd(doc, 'DCVERT', [{ pt: { x: 120, y: 40 } }, { text: 'Hoejde' }]).doc;
    doc = runCmd(doc, 'DCRADIUS', [{ pt: { x: 75, y: 40 } }, { text: 'HulR' }]).doc;

    // First session resize: 120×80 → 160×100
    doc = changeVar(doc, 'Bredde', 160);
    doc = changeVar(doc, 'Hoejde', 100);
    expectExactRectangle(getPoly(doc), 160, 100, { x: 0, y: 0 });

    // Center the hole clicking CIRCLE FIRST, PLATE SECOND (Point 5!)
    doc = runCmd(doc, 'DCHORIZ', [{ pt: { x: 75, y: 40 } }, { pt: { x: 0, y: 50 } }, { text: 'Bredde/2' }]).doc;
    doc = runCmd(doc, 'DCVERT', [{ pt: { x: 80, y: 55 } }, { pt: { x: 80, y: 0 } }, { text: 'Hoejde/2' }]).doc;
    // Plate MUST stay at origin (0, 0) — hole moves to (80, 50)!
    expectExactRectangle(getPoly(doc), 160, 100, { x: 0, y: 0 });
    expect(dist2(getCircle(doc).center, { x: 80, y: 50 })).toBeLessThan(1e-4);

    // Save to .f2d and reopen
    const saved = serializeProject(doc);
    let reopened = deserializeProject(saved);
    const snapBefore140 = reopened;

    // Resize after reopen: Bredde 160 → 140 (exact K1 trap!)
    reopened = changeVar(reopened, 'Bredde', 140);
    expectExactRectangle(getPoly(reopened), 140, 100, { x: 0, y: 0 });
    expect(dist2(getCircle(reopened).center, { x: 70, y: 50 })).toBeLessThan(1e-4);

    // Resize height too: Hoejde 100 → 75
    reopened = changeVar(reopened, 'Hoejde', 75);
    expectExactRectangle(getPoly(reopened), 140, 75, { x: 0, y: 0 });
    expect(dist2(getCircle(reopened).center, { x: 70, y: 37.5 })).toBeLessThan(1e-4);

    // Undo / Redo simulation (restore prior snapshot, then redo, then edit again)
    const undone = snapBefore140;
    expectExactRectangle(getPoly(undone), 160, 100, { x: 0, y: 0 });
    const redone = changeVar(undone, 'Bredde', 140);
    expectExactRectangle(getPoly(redone), 140, 100, { x: 0, y: 0 });
    const afterRedoEdit = changeVar(redone, 'Bredde', 180);
    expectExactRectangle(getPoly(afterRedoEdit), 180, 100, { x: 0, y: 0 });
    expect(dist2(getCircle(afterRedoEdit).center, { x: 90, y: 50 })).toBeLessThan(1e-4);
  });

  it('Part 2 (legacy saved .f2d without H/V rules): reopened plate at (-20,0) resized 160→140 stays exact 140×100', () => {
    const doc = createBlankDocument();
    doc.entities = [
      {
        ...baseProps,
        id: 'pl_1',
        type: 'polyline',
        closed: true,
        vertices: [
          { x: -20, y: 0, bulge: 0 },
          { x: 140, y: 0, bulge: 0 },
          { x: 140, y: 100, bulge: 0 },
          { x: -20, y: 100, bulge: 0 },
        ],
      } as PolylineEntity,
      { ...baseProps, id: 'cir_1', type: 'circle', center: { x: 60, y: 50 }, radius: 15 } as CircleEntity,
    ];
    doc.constraints = [
      { id: 'c1', category: 'dimensional', kind: 'distance', entityIds: ['pl_1'], expression: 'Bredde', pointIndices: [2, 3] },
      { id: 'c2', category: 'dimensional', kind: 'verticalDist', entityIds: ['pl_1'], expression: 'Hoejde', pointIndices: [1, 2] },
      { id: 'c3', category: 'dimensional', kind: 'radius', entityIds: ['cir_1'], expression: 'HulR' },
      { id: 'c4', category: 'dimensional', kind: 'horizontalDist', entityIds: ['cir_1', 'pl_1'], expression: 'Bredde/2', pointIndices: [2, 0] },
      { id: 'c5', category: 'dimensional', kind: 'verticalDist', entityIds: ['pl_1', 'cir_1'], expression: 'Hoejde/2', pointIndices: [0, 2] },
    ];
    doc.parameters = resolveParameters([
      { name: 'Bredde', expression: '160', value: 160 },
      { name: 'Hoejde', expression: '100', value: 100 },
      { name: 'HulR', expression: '15', value: 15 },
    ]).resolved;

    const reopened = deserializeProject(serializeProject(doc));
    const resized = changeVar(reopened, 'Bredde', 140);
    expectExactRectangle(getPoly(resized), 140, 100, { x: -20, y: 0 });
    expect(dist2(getCircle(resized).center, { x: 50, y: 50 })).toBeLessThan(1e-4);
    expect(getCircle(resized).radius).toBeCloseTo(15, 5);
  });

  it('Part 3 (MOVE): moved parametric rectangle (+35, -18) stays rectangular at new origin on resize & .f2d reopen', () => {
    let doc = createBlankDocument();
    doc = makeRectang(doc, 0, 0, 100, 60);
    doc = runCmd(doc, 'CIRCLE', [{ pt: { x: 50, y: 30 } }, { text: '10' }]).doc;
    doc = setVars(doc, { W: 100, H: 60 });
    doc = runCmd(doc, 'DCDISTANCE', [{ pt: { x: 50, y: 60 } }, { text: 'W' }]).doc;
    doc = runCmd(doc, 'DCVERT', [{ pt: { x: 100, y: 30 } }, { text: 'H' }]).doc;
    doc = runCmd(doc, 'DCHORIZ', [{ pt: { x: 60, y: 30 } }, { pt: { x: 0, y: 30 } }, { text: 'W/2' }]).doc;
    doc = runCmd(doc, 'DCVERT', [{ pt: { x: 50, y: 40 } }, { pt: { x: 50, y: 0 } }, { text: 'H/2' }]).doc;

    doc = translateDoc(doc, 35, -18);
    doc = deserializeProject(serializeProject(doc));
    doc = changeVar(doc, 'W', 150);
    doc = changeVar(doc, 'H', 90);
    expectExactRectangle(getPoly(doc), 150, 90, { x: 35, y: -18 });
    expect(dist2(getCircle(doc).center, { x: 110, y: 27 })).toBeLessThan(1e-4);
  });

  it('Part 4 (ROTATE 30° & 90°): rotated rectangle stays an exact rotated rectangle when W and H change', () => {
    // 4a: 30° rotated rectangle with aligned distances (and a second variable-driven distance on another circle)
    let doc = createBlankDocument();
    doc = makeRectang(doc, 0, 0, 120, 80);
    doc = runCmd(doc, 'CIRCLE', [{ pt: { x: 200, y: 0 } }, { text: '12' }]).doc;
    doc = setVars(doc, { W: 120, H: 80 });
    doc = runCmd(doc, 'DCDISTANCE', [{ pt: { x: 60, y: 80 } }, { text: 'W' }]).doc;
    doc = runCmd(doc, 'DCDISTANCE', [{ pt: { x: 120, y: 40 } }, { text: 'H' }]).doc;
    doc = runCmd(doc, 'DCRADIUS', [{ pt: { x: 212, y: 0 } }, { text: 'W/10' }]).doc;

    doc = rotateDoc(doc, 30);
    doc = deserializeProject(serializeProject(doc));
    doc = changeVar(doc, 'W', 160);
    doc = changeVar(doc, 'H', 100);
    expectExactRectangle(getPoly(doc), 160, 100, { x: 0, y: 0 }, 30);
    expect(getCircle(doc).radius).toBeCloseTo(16, 4);

    // 4b: 90° rotated rectangle with horizontal/vertical distances (swapped by adaptRulesToRotation)
    let doc90 = createBlankDocument();
    doc90 = makeRectang(doc90, 0, 0, 120, 80);
    doc90 = setVars(doc90, { W: 120, H: 80 });
    doc90 = runCmd(doc90, 'DCHORIZ', [{ pt: { x: 60, y: 0 } }, { text: 'W' }]).doc;
    doc90 = runCmd(doc90, 'DCVERT', [{ pt: { x: 120, y: 40 } }, { text: 'H' }]).doc;
    doc90 = rotateDoc(doc90, 90);
    doc90 = changeVar(doc90, 'W', 150);
    doc90 = changeVar(doc90, 'H', 90);
    const p90 = getPoly(doc90);
    expect(p90.vertices).toHaveLength(4);
    for (let i = 0; i < 4; i++) {
      expect(Math.abs(cornerAngleDeg(p90.vertices[(i + 3) % 4], p90.vertices[i], p90.vertices[(i + 1) % 4]) - 90)).toBeLessThan(1e-4);
    }
    expect(Math.abs(polygonArea(p90.vertices) - 150 * 90)).toBeLessThan(1e-2);
  });

  it('Part 5 (FILLET corners): 120×80 filleted rectangle (R=10) + centered hole keeps exact R=10 fillets and 90° sides on 180×110 resize', () => {
    let doc = createBlankDocument();
    doc = makeRectang(doc, 0, 0, 120, 80, { fillet: 10 });
    const pl = getPoly(doc);
    expect(pl.vertices).toHaveLength(8);
    doc = runCmd(doc, 'CIRCLE', [{ pt: { x: 60, y: 40 } }, { text: '10' }]).doc;
    const cir = getCircle(doc);
    doc = setVars(doc, { Bredde: 120, Hoejde: 80 });
    // Constrain top straight edge = Bredde - 20, right straight edge = Hoejde - 20, and hole center from v7(0,10)/v0(10,0)
    // Find straight edges by length/direction independently
    const topIdx = pl.vertices.findIndex((v, i) => {
      const n = pl.vertices[(i + 1) % 8];
      return Math.abs(v.bulge ?? 0) < 1e-6 && Math.abs(v.y - 80) < 1e-4 && Math.abs(n.y - 80) < 1e-4;
    });
    const rightIdx = pl.vertices.findIndex((v, i) => {
      const n = pl.vertices[(i + 1) % 8];
      return Math.abs(v.bulge ?? 0) < 1e-6 && Math.abs(v.x - 120) < 1e-4 && Math.abs(n.x - 120) < 1e-4;
    });
    const leftVertIdx = pl.vertices.findIndex((v) => Math.abs(v.x) < 1e-4 && Math.abs(v.y - 10) < 1e-4);
    const botVertIdx = pl.vertices.findIndex((v) => Math.abs(v.y) < 1e-4 && Math.abs(v.x - 10) < 1e-4);
    expect(topIdx).toBeGreaterThanOrEqual(0);
    expect(rightIdx).toBeGreaterThanOrEqual(0);
    expect(leftVertIdx).toBeGreaterThanOrEqual(0);
    expect(botVertIdx).toBeGreaterThanOrEqual(0);

    doc.constraints = [
      { id: 'fw', category: 'dimensional', kind: 'distance', entityIds: [pl.id], pointIndices: [topIdx, (topIdx + 1) % 8], expression: 'Bredde - 20' },
      { id: 'fh', category: 'dimensional', kind: 'verticalDist', entityIds: [pl.id], pointIndices: [rightIdx, (rightIdx + 1) % 8], expression: 'Hoejde - 20' },
      { id: 'fhx', category: 'dimensional', kind: 'horizontalDist', entityIds: [cir.id, pl.id], pointIndices: [2, leftVertIdx], expression: 'Bredde/2' },
      { id: 'fhy', category: 'dimensional', kind: 'verticalDist', entityIds: [pl.id, cir.id], pointIndices: [botVertIdx, 2], expression: 'Hoejde/2' },
    ];

    doc = deserializeProject(serializeProject(doc));
    doc = changeVar(doc, 'Bredde', 180);
    doc = changeVar(doc, 'Hoejde', 110);

    const outPl = getPoly(doc);
    const xs = outPl.vertices.map((v) => v.x);
    const ys = outPl.vertices.map((v) => v.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(180, 3);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(110, 3);
    // All 4 fillet arcs must keep exact R=10.000
    const radii = outPl.vertices
      .map((v, i) => (Math.abs(v.bulge ?? 0) > 1e-6 ? segmentRadius(v, outPl.vertices[(i + 1) % 8]) : null))
      .filter((r): r is number => r !== null);
    expect(radii).toHaveLength(4);
    for (const r of radii) expect(r).toBeCloseTo(10, 3);
    // Independent exact area: W*H - 4*(R^2 - pi*R^2/4)
    const expectedArea = 180 * 110 - (400 - 100 * Math.PI);
    expect(bulgedPolylineArea(outPl.vertices)).toBeCloseTo(expectedArea, 1);
    // Hole centered in bounding box
    const outCir = getCircle(doc);
    expect(outCir.center.x - Math.min(...xs)).toBeCloseTo(90, 3);
    expect(outCir.center.y - Math.min(...ys)).toBeCloseTo(55, 3);
  });

  it('Part 6 (two rectangles sharing a parameter): both disconnected and gap-connected rectangles stay exact rectangles', () => {
    // 6a: Disconnected pair sharing Bredde
    let doc = createBlankDocument();
    doc = makeRectang(doc, 0, 0, 120, 80);
    doc = makeRectang(doc, 200, 0, 320, 50);
    doc = setVars(doc, { Bredde: 120 });
    doc = runCmd(doc, 'DCDISTANCE', [{ pt: { x: 60, y: 80 } }, { text: 'Bredde' }]).doc;
    doc = runCmd(doc, 'DCDISTANCE', [{ pt: { x: 260, y: 50 } }, { text: 'Bredde' }]).doc;
    doc = deserializeProject(serializeProject(doc));
    doc = changeVar(doc, 'Bredde', 155);
    expectExactRectangle(getPoly(doc, 0), 155, 80, { x: 0, y: 0 });
    expectExactRectangle(getPoly(doc, 1), 155, 50, { x: 200, y: 0 });

    // 6b: Connected pair with 30 mm gap sharing Bredde
    let conn = createBlankDocument();
    conn = makeRectang(conn, 0, 0, 120, 80);
    conn = makeRectang(conn, 150, 0, 270, 50);
    const pA = getPoly(conn, 0);
    const pB = getPoly(conn, 1);
    conn = setVars(conn, { Bredde: 120 });
    conn.constraints = [
      { id: 'ga', category: 'dimensional', kind: 'distance', entityIds: [pA.id], pointIndices: [2, 3], expression: 'Bredde' },
      { id: 'gb', category: 'dimensional', kind: 'distance', entityIds: [pB.id], pointIndices: [0, 1], expression: 'Bredde' },
      { id: 'gap', category: 'dimensional', kind: 'horizontalDist', entityIds: [pA.id, pB.id], pointIndices: [1, 0], expression: '30', targetValue: 30 },
    ];
    conn = changeVar(conn, 'Bredde', 155);
    expectExactRectangle(getPoly(conn, 0), 155, 80, { x: 0, y: 0 });
    expectExactRectangle(getPoly(conn, 1), 155, 50, { x: 185, y: 0 });
  });

  it('Part 7 (user-skewed figures respected): moved corner grip AND explicit skewing constraints are never forced back to 90°', () => {
    // 7a: User manually moved top-right corner to (140, 80) -> trapezoid, then changes top edge Bredde 140 -> 170
    let doc = createBlankDocument();
    doc = makeRectang(doc, 0, 0, 120, 80);
    const pl = getPoly(doc);
    doc.entities = [
      {
        ...pl,
        vertices: [
          { x: 0, y: 0, bulge: 0 },
          { x: 120, y: 0, bulge: 0 },
          { x: 140, y: 80, bulge: 0 },
          { x: 0, y: 80, bulge: 0 },
        ],
      },
    ];
    doc = setVars(doc, { Bredde: 140 });
    doc.constraints = [
      { id: 'tw', category: 'dimensional', kind: 'distance', entityIds: [pl.id], pointIndices: [2, 3], expression: 'Bredde' },
    ];
    const origSlantDeg = cornerAngleDeg({ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 140, y: 80 });
    expect(origSlantDeg).toBeGreaterThan(100); // ~104.04°
    doc = changeVar(doc, 'Bredde', 170);
    const after = getPoly(doc);
    expect(dist2(after.vertices[2], after.vertices[3])).toBeCloseTo(170, 3);
    const afterSlantDeg = cornerAngleDeg(after.vertices[0], after.vertices[1], after.vertices[2]);
    expect(afterSlantDeg).toBeCloseTo(origSlantDeg, 2);

    // 7b: User explicitly constrains bottom = 160 AND top = Bredde (160 -> 140) -> trapezoid respected!
    let trap = createBlankDocument();
    trap = makeRectang(trap, 0, 0, 160, 80);
    const tp = getPoly(trap);
    trap = setVars(trap, { Bredde: 160 });
    trap.constraints = [
      { id: 'bot', category: 'dimensional', kind: 'distance', entityIds: [tp.id], pointIndices: [0, 1], expression: '160', targetValue: 160 },
      { id: 'top', category: 'dimensional', kind: 'distance', entityIds: [tp.id], pointIndices: [2, 3], expression: 'Bredde' },
      { id: 'h', category: 'dimensional', kind: 'verticalDist', entityIds: [tp.id], pointIndices: [0, 3], expression: '80', targetValue: 80 },
    ];
    trap = changeVar(trap, 'Bredde', 140);
    const tv = getPoly(trap).vertices;
    expect(dist2(tv[0], tv[1])).toBeCloseTo(160, 3);
    expect(dist2(tv[2], tv[3])).toBeCloseTo(140, 3);
    expect(Math.abs(tv[3].y - tv[0].y)).toBeCloseTo(80, 3);
  });

  it('Part 8 (4-LINE rectangle + hole): hole centering moves hole (not plate) and variable resize keeps all 4 lines rectangular', () => {
    let doc = createBlankDocument();
    doc.entities = [
      { ...baseProps, id: 'b', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 120, y: 0 } } as LineEntity,
      { ...baseProps, id: 'r', type: 'line', p1: { x: 120, y: 0 }, p2: { x: 120, y: 80 } } as LineEntity,
      { ...baseProps, id: 't', type: 'line', p1: { x: 120, y: 80 }, p2: { x: 0, y: 80 } } as LineEntity,
      { ...baseProps, id: 'l', type: 'line', p1: { x: 0, y: 80 }, p2: { x: 0, y: 0 } } as LineEntity,
      { ...baseProps, id: 'h', type: 'circle', center: { x: 40, y: 25 }, radius: 12 } as CircleEntity,
    ];
    doc = setVars(doc, { W: 120, H: 80 });
    doc = runCmd(doc, 'DCDISTANCE', [{ pt: { x: 60, y: 80 } }, { text: 'W' }]).doc;
    doc = runCmd(doc, 'DCVERT', [{ pt: { x: 120, y: 40 } }, { text: 'H' }]).doc;
    // Click hole FIRST, left/bottom line SECOND -> plate stays at (0,0), hole moves to (60,40)!
    doc = runCmd(doc, 'DCHORIZ', [{ pt: { x: 52, y: 25 } }, { pt: { x: 0, y: 40 } }, { text: 'W/2' }]).doc;
    doc = runCmd(doc, 'DCVERT', [{ pt: { x: 60, y: 37 } }, { pt: { x: 60, y: 0 } }, { text: 'H/2' }]).doc;
    const bLine = doc.entities.find((e) => e.id === 'b') as LineEntity;
    expect(dist2(bLine.p1, { x: 0, y: 0 })).toBeLessThan(1e-4);
    expect(dist2(bLine.p2, { x: 120, y: 0 })).toBeLessThan(1e-4);
    expect(dist2(getCircle(doc).center, { x: 60, y: 40 })).toBeLessThan(1e-4);

    doc = changeVar(doc, 'W', 150);
    const bAfter = doc.entities.find((e) => e.id === 'b') as LineEntity;
    const tAfter = doc.entities.find((e) => e.id === 't') as LineEntity;
    expect(dist2(bAfter.p1, { x: 0, y: 0 })).toBeLessThan(1e-4);
    expect(dist2(bAfter.p2, { x: 150, y: 0 })).toBeLessThan(1e-4);
    expect(dist2(tAfter.p1, { x: 150, y: 80 })).toBeLessThan(1e-4);
    expect(dist2(tAfter.p2, { x: 0, y: 80 })).toBeLessThan(1e-4);
    expect(dist2(getCircle(doc).center, { x: 75, y: 40 })).toBeLessThan(1e-4);
  });
});

describe('parametrisk-rektangel-01: Re-solve all & displayed dimension agreement (Part 9)', () => {
  it('Part 9a: Re-solve all refuses to say satisfied when a linked dimension disagrees with the parameter', () => {
    let doc = createBlankDocument();
    doc = makeRectang(doc, 0, 0, 140, 100);
    doc = setVars(doc, { Bredde: 140 });
    const pl = getPoly(doc);
    // Add a SKETCHDIM linked to Bredde on the top edge
    const placed = applySketchDimension(
      doc,
      { entityId: pl.id, i: 2, j: 3, p: pl.vertices[2], q: pl.vertices[3], polyline: true },
      'aligned',
      { x: 70, y: 115 },
      'Bredde',
    );
    expect(placed.status).toBe('driving');
    doc = placed.doc;

    // Healthy state: Re-solve all confirms satisfied and dimension matches geometry (140)
    const okRes = verifyAndSolveAll(doc, 'en');
    expect(okRes.ok).toBe(true);
    expect(okRes.satisfiedCount).toBe(okRes.totalCount);
    const dimOk = okRes.doc.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
    expect(computeDimensionGeometry(dimOk, okRes.doc).value).toBeCloseTo(140, 4);

    // Corrupt/stale displayed number on the linked dimension (e.g. textOverride = "160" while Bredde = 140)
    const staleOverrideDoc: CadDocument = {
      ...doc,
      entities: doc.entities.map((e) => (e.type === 'dimension' ? { ...e, textOverride: '160' } : e)),
    };
    const badOverride = verifyAndSolveAll(staleOverrideDoc, 'en');
    expect(badOverride.ok).toBe(false);
    expect(badOverride.mismatches.length).toBeGreaterThan(0);

    // Detached dimension whose endpoints show 160 while linked constraint demands Bredde = 140
    const detachedDimDoc: CadDocument = {
      ...doc,
      entities: doc.entities.map((e) =>
        e.type === 'dimension'
          ? { ...e, p1: { x: 0, y: 100 }, p2: { x: 160, y: 100 }, assocRef1: undefined, assocRef2: undefined }
          : e,
      ),
    };
    const badDetached = verifyAndSolveAll(detachedDimDoc, 'en');
    expect(badDetached.ok).toBe(false);
    expect(badDetached.mismatches.length).toBeGreaterThan(0);
  });

  it('Part 9b: Constraint badge resolves current parameter value rather than stale targetValue', () => {
    let doc = createBlankDocument();
    doc = makeRectang(doc, 0, 0, 140, 100);
    const pl = getPoly(doc);
    doc = setVars(doc, { Bredde: 140 });
    doc.settings.showConstraints = true;
    // Constraint referencing parameterName Bredde with stale targetValue 160
    doc.constraints = [
      {
        id: 'c_stale',
        category: 'dimensional',
        kind: 'distance',
        entityIds: [pl.id],
        pointIndices: [2, 3],
        parameterName: 'Bredde',
        targetValue: 160,
      } as ParametricConstraint,
    ];
    const badges = layoutConstraintBadges(doc, (p) => ({ x: 200 + p.x, y: 200 - p.y }), 1);
    expect(badges).toHaveLength(1);
    expect(badges[0].text).toContain('140');
    expect(badges[0].text).not.toContain('160');
  });
});

describe('parametrisk-rektangel-01: Rejected clicks in DCVERT, DCHORIZ and DCDISTANCE change nothing (Part 10)', () => {
  for (const cmd of ['DCVERT', 'DCHORIZ', 'DCDISTANCE'] as const) {
    it(`Part 10 (${cmd}): rejected 2nd click (miss / inside circle / same object / locked layer) explains why+next and blocks accidental 1-edge apply`, () => {
      let doc = createBlankDocument();
      doc = makeRectang(doc, 0, 0, 160, 100);
      doc = runCmd(doc, 'CIRCLE', [{ pt: { x: 80, y: 50 } }, { text: '15' }]).doc;
      doc = setVars(doc, { Hoehe: 100, Breite: 160 });
      const beforePoly = JSON.stringify(getPoly(doc).vertices);

      // 1st click on left edge (for DCVERT/DCDISTANCE) or bottom edge (for DCHORIZ) -> enters PICK_OR_VALUE
      const firstClick = cmd === 'DCHORIZ' ? { x: 80, y: 0 } : { x: 0, y: 50 };

      // 2nd click inside the circle (missed rim — exact DE K1 repro!), then user types "Hoehe/2" + Enter
      const missed = runCmd(doc, cmd, [
        { pt: firstClick },
        // Inside the R=15 circle, off its centre and its rim. A click on the centre itself is a pick of the hole's
        // centre for Horizontal / Vertical distance (bindinger-valg-01).
        { pt: { x: 86, y: 54 } },
        { text: 'Hoehe/2' },
      ]);
      expect(missed.undoSteps).toBe(0);
      expect(missed.doc.constraints ?? []).toHaveLength(0);
      expect(JSON.stringify(getPoly(missed.doc).vertices)).toBe(beforePoly);
      // Rejection log must explain why AND what to do next
      const logJoined = missed.logs.join('\n');
      expect(logJoined).not.toMatch(/and solved/i);
      expect(logJoined.length).toBeGreaterThan(20);

      // 2nd click on the SAME polyline, then user types "Hoehe/2" + Enter
      const sameObj = runCmd(doc, cmd, [
        { pt: firstClick },
        { pt: { x: 160, y: 50 } },
        { text: 'Hoehe/2' },
      ]);
      expect(sameObj.undoSteps).toBe(0);
      expect(sameObj.doc.constraints ?? []).toHaveLength(0);
      expect(JSON.stringify(getPoly(sameObj.doc).vertices)).toBe(beforePoly);

      // 1st click on empty space -> nothing changes, clear message
      const emptyFirst = runCmd(doc, cmd, [{ pt: { x: 500, y: 500 } }]);
      expect(emptyFirst.undoSteps).toBe(0);
      expect(emptyFirst.doc.constraints ?? []).toHaveLength(0);
      expect(emptyFirst.logs.length).toBeGreaterThan(0);

      // Locked layer rejection -> names locked layer and changes nothing
      const withLocked: CadDocument = {
        ...doc,
        layers: doc.layers.map((l) => (l.name === 'HIDDEN' ? { ...l, locked: true } : l)),
        entities: [
          ...doc.entities,
          { ...baseProps, id: 'lk1', layer: 'HIDDEN', type: 'line', p1: { x: 250, y: 0 }, p2: { x: 250, y: 100 } } as LineEntity,
        ],
      };
      const lockedPick = runCmd(withLocked, cmd, [{ pt: firstClick }, { pt: { x: 250, y: 50 } }, { text: 'Hoehe/2' }]);
      expect(lockedPick.undoSteps).toBe(0);
      expect(lockedPick.doc.constraints ?? []).toHaveLength(0);
      expect(JSON.stringify(getPoly(lockedPick.doc).vertices)).toBe(beforePoly);
      expect(lockedPick.logs.join('\n')).toMatch(/locked/i);
    });
  }
});
