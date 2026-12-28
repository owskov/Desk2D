import { describe, expect, it } from 'vitest';
import { arcSweepCCW, dist, normalizeAngle, polarPoint, type Point2D } from '@geom/index';
import {
  computeDimensionGeometry,
  createBlankDocument,
  entityDistanceToPoint,
  explodeEntity,
  entityBBox,
  makeBaseProps,
  mirrorEntity,
  resolveDimStyle,
  resolveInsertEntities,
  applyEntityGripMove,
  rotateEntity,
  scaleEntity,
  translateEntity,
  type ArcEntity,
  type BlockDefinition,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type InsertEntity,
} from '@core/index';
import { computeCommandPreview, handleCommandPoint, startCommand, type ActiveCommandState } from '../../engine/commandRunner';
import { repairDimensionVertexRefs, syncAssociativeDimensions, syncAssociativeHatches } from '../parametric/associative';
import { dimensionStrokeSegments } from './dimensionBreaks';
import { withMeasuredArcExtents } from './radialArcExtent';
import { parseDxf } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { exportDocumentToSvg } from '../export/svgExporter';
import { exportDocumentToPdf } from '../export/pdfExporter';
import { parseDwg } from '../dwg/reader';
import { renderCadScene } from '../renderer/canvasRenderer';
import { writeDwgR2000WithReport } from '../dwg/r2000Writer';
import { planAudit } from './compareDataQa';

// maal-hjaelpebue-01: a radius or diameter whose arrow lies beyond the arc it measures gets a thin extension arc on
// the same circle, from the arc's nearer end to the arrow and a little past it, drawn as an extension line.

const DEG = Math.PI / 180;

function commit(prev: CadDocument, next: CadDocument): CadDocument {
  return syncAssociativeHatches(syncAssociativeDimensions(repairDimensionVertexRefs(prev, next)), prev);
}

function addCurveDim(doc: CadDocument, cmd: 'DIMRADIUS' | 'DIMDIAMETER', pick: Point2D, at: Point2D, px: number): CadDocument {
  let st = startCommand(cmd, doc, new Set()).nextState!;
  st = handleCommandPoint(st, pick, doc, px).nextState!;
  return commit(doc, handleCommandPoint(st, at, doc, px).docPatch!(doc));
}

function stretchBy(doc: CadDocument, c1: Point2D, c2: Point2D, base: Point2D, to: Point2D, px: number): CadDocument {
  let st: ActiveCommandState | null = startCommand('STRETCH', doc, new Set()).nextState!;
  st = handleCommandPoint(st!, c1, doc, px).nextState!;
  st = handleCommandPoint(st!, c2, doc, px).nextState!;
  st = handleCommandPoint(st!, base, doc, px).nextState!;
  return commit(doc, handleCommandPoint(st!, to, doc, px).docPatch!(doc));
}

const UNITS = [
  { units: 'mm' as const, k: 1 },
  { units: 'cm' as const, k: 0.1 },
  { units: 'm' as const, k: 0.001 },
  { units: 'in' as const, k: 1 / 25.4 },
];

/** A plate with a loose 90° arc at the top-right corner (centre 90,50, R10, 0°..90°) and a full circle. */
function arcPlate(units: 'mm' | 'cm' | 'm' | 'in', k: number): CadDocument {
  const doc = createBlankDocument(`arc-${units}`, units);
  const b = makeBaseProps(doc);
  const P = (x: number, y: number): Point2D => ({ x: x * k, y: y * k });
  doc.entities = [
    { ...b, id: 'bot', type: 'line', p1: P(0, 0), p2: P(100, 0) },
    { ...b, id: 'right', type: 'line', p1: P(100, 0), p2: P(100, 50) },
    { ...b, id: 'arc', type: 'arc', center: P(90, 50), radius: 10 * k, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
    { ...b, id: 'top', type: 'line', p1: P(90, 60), p2: P(0, 60) },
    { ...b, id: 'hole', type: 'circle', center: P(40, 30), radius: 8 * k },
  ];
  return doc;
}

/** REC 200 × 100 + FILLET R15: one closed polyline whose corners are bulge segments (CCW, 90° each). */
function filletedPlate(units: 'mm' | 'cm' | 'm' | 'in', k: number): CadDocument {
  const doc = createBlankDocument(`pline-${units}`, units);
  const b = makeBaseProps(doc);
  const t = Math.tan(Math.PI / 8);
  const V = (x: number, y: number, bulge?: number) => (bulge ? { x: x * k, y: y * k, bulge } : { x: x * k, y: y * k });
  doc.entities = [{
    ...b, id: 'plate', type: 'polyline', closed: true,
    vertices: [V(15, 0), V(185, 0, t), V(200, 15), V(200, 85, t), V(185, 100), V(15, 100, t), V(0, 85), V(0, 15, t)],
  }];
  return doc;
}

const RIM: Point2D = { x: 90 + 10 * Math.SQRT1_2, y: 50 + 10 * Math.SQRT1_2 };
const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');

/** The extension arcs expected by the rule, from the measured arc [from, from+sweep] and the arrow angle. */
function expectedExtension(center: Point2D, r: number, from: number, sweep: number, arrow: number, gap: number, over: number) {
  const rel = normalizeAngle(arrow - from);
  const past = rel - sweep;
  const before = Math.PI * 2 - rel;
  if (past <= 0) return null;
  const reach = Math.min(past, before);
  const g = Math.min(gap / r, reach / 2);
  const tail = Math.min(over / r, Math.PI * 2 - sweep - reach - g);
  return past <= before
    ? { center, radius: r, startAngle: normalizeAngle(from + sweep + g), endAngle: normalizeAngle(from + sweep + past + tail) }
    : { center, radius: r, startAngle: normalizeAngle(from - before - tail), endAngle: normalizeAngle(from - g) };
}

function expectArcClose(
  got: { center: Point2D; radius: number; startAngle: number; endAngle: number } | undefined,
  want: { center: Point2D; radius: number; startAngle: number; endAngle: number },
  tol: number,
) {
  expect(got).toBeDefined();
  expect(dist(got!.center, want.center)).toBeLessThan(tol);
  expect(Math.abs(got!.radius - want.radius)).toBeLessThan(tol);
  const angTol = 1e-7;
  expect(Math.abs(normalizeAngle(got!.startAngle - want.startAngle + Math.PI) - Math.PI)).toBeLessThan(angTol);
  expect(Math.abs(normalizeAngle(got!.endAngle - want.endAngle + Math.PI) - Math.PI)).toBeLessThan(angTol);
}

describe('extension arc of a radius or diameter beyond its arc (maal-hjaelpebue-01)', () => {
  for (const { units, k } of UNITS) {
    it(`loose arc: radius beside the corner, diameter with both arrows off the arc, none on the arc or a circle (${units})`, () => {
      const px = 0.05 * k;
      const P = (x: number, y: number): Point2D => ({ x: x * k, y: y * k });
      let doc = arcPlate(units, k);
      const rim = P(90 + 10 * Math.SQRT1_2, 50 + 10 * Math.SQRT1_2);
      doc = addCurveDim(doc, 'DIMRADIUS', rim, P(115, 40), px); // beside the corner, below the arc's start
      doc = addCurveDim(doc, 'DIMDIAMETER', rim, P(110, 30), px); // through 315° and 135°
      doc = addCurveDim(doc, 'DIMRADIUS', rim, P(112, 72), px); // 45°: on the arc
      doc = addCurveDim(doc, 'DIMRADIUS', P(48, 30), P(70, 20), px); // a circle has no arc ends
      const [beside, dia, onArc, circ] = dims(doc);
      expect(beside.arcExtent).toEqual({ start: 0, end: Math.PI / 2 });
      expect(circ.arcExtent).toBeUndefined();

      const ds = resolveDimStyle(beside, doc);
      const gap = ds.extOffset * (beside.dimScale ?? ds.scale ?? 1);
      const over = ds.extExtend * (beside.dimScale ?? ds.scale ?? 1);
      const c = P(90, 50);
      const r = 10 * k;
      const tol = 1e-9 + 1e-9 * k;

      const g = computeDimensionGeometry(beside, doc);
      const arrowAng = Math.atan2(g.dimLineEnd.y - c.y, g.dimLineEnd.x - c.x);
      expect(g.arcExtensions).toHaveLength(1);
      expectArcClose(g.arcExtensions![0], expectedExtension(c, r, 0, Math.PI / 2, arrowAng, gap, over)!, tol);
      // Below the arc's start: it runs from past the arrow up to DIMEXO (at most half the way) before the arc's start.
      const extA = g.arcExtensions![0];
      expect(normalizeAngle(arrowAng - extA.startAngle)).toBeGreaterThan(0);
      expect(normalizeAngle(arrowAng - extA.startAngle)).toBeLessThanOrEqual(over / r + 1e-12);
      expect(normalizeAngle(-g.arcExtensions![0].endAngle)).toBeCloseTo(Math.min(gap / r, normalizeAngle(-arrowAng) / 2), 9);

      const gd = computeDimensionGeometry(dia, doc);
      expect(gd.arcExtensions).toHaveLength(2);
      expectArcClose(gd.arcExtensions![0], expectedExtension(c, r, 0, Math.PI / 2, 315 * DEG, gap, over)!, tol);
      expectArcClose(gd.arcExtensions![1], expectedExtension(c, r, 0, Math.PI / 2, 135 * DEG, gap, over)!, tol);

      expect(computeDimensionGeometry(onArc, doc).arcExtensions).toBeUndefined();
      expect(computeDimensionGeometry(circ, doc).arcExtensions).toBeUndefined();
    });

    it(`rounded polyline corner: radius and diameter with the value beside the corner, after stretching one side (${units})`, () => {
      const px = 0.05 * k;
      const P = (x: number, y: number): Point2D => ({ x: x * k, y: y * k });
      let doc = filletedPlate(units, k);
      const rim = P(185 + 15 * Math.SQRT1_2, 85 + 15 * Math.SQRT1_2);
      doc = addCurveDim(doc, 'DIMRADIUS', rim, P(225, 75), px);
      doc = addCurveDim(doc, 'DIMDIAMETER', rim, P(225, 70), px);
      const [rad, dia] = dims(doc);
      // The corner arc runs 0°..90° around (185,85).
      expect(rad.arcExtent!.start).toBeCloseTo(0, 9);
      expect(rad.arcExtent!.end).toBeCloseTo(Math.PI / 2, 9);
      expect(dia.arcExtent).toEqual(rad.arcExtent);

      const after = stretchBy(doc, P(180, 95), P(190, 105), P(185, 100), P(225, 100), px);
      const pl = after.entities.find((e) => e.id === 'plate')!;
      expect(pl.type).toBe('polyline');
      for (const d of dims(after)) {
        const g = computeDimensionGeometry(d, after);
        // The measured arc and the stored one agree after the stretch.
        const ext = d.arcExtent!;
        const sweep = arcSweepCCW(ext.start, ext.end);
        expect(sweep).toBeGreaterThan(0);
        expect(sweep).toBeLessThan(Math.PI);
        const arrows = d.dimType === 'diameter' ? [g.dimLineEnd, g.dimLineStart] : [g.dimLineEnd];
        // Every arrow either touches the measured arc, or an extension arc reaches past it.
        for (const a of arrows) {
          const rel = normalizeAngle(Math.atan2(a.y - d.p1.y, a.x - d.p1.x) - ext.start);
          if (rel <= sweep + 1e-9) continue;
          const reach = (g.arcExtensions ?? []).some((arc) => {
            const at = normalizeAngle(Math.atan2(a.y - arc.center.y, a.x - arc.center.x) - arc.startAngle);
            return Math.abs(arc.radius - dist(d.p1, a)) < 1e-9 * Math.max(1, k) && at < arcSweepCCW(arc.startAngle, arc.endAngle);
          });
          expect(reach).toBe(true);
        }
      }
      expect(dims(after).some((d) => computeDimensionGeometry(d, after).arcExtensions?.length)).toBe(true);
    });
  }

  it('inner fillet of the bracket: the value in the open corner, the arrow on the extension arc, never in the air (maal-hjaelpebue-02)', () => {
    // The L bracket of radiusmaal-fri-luft: base 100 × 30, upright 34 wide and 80 high, inner fillet R12 (centre 46,42,
    // 180°..270°), outer fillet R10 at the top of the upright, two holes in the base.
    const doc = createBlankDocument('bracket', 'mm');
    const b = makeBaseProps(doc);
    const t = Math.tan(Math.PI / 8);
    doc.entities = [
      {
        ...b, id: 'bracket', type: 'polyline', closed: true,
        vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 30 }, { x: 46, y: 30, bulge: -t }, { x: 34, y: 42 }, { x: 34, y: 70, bulge: t }, { x: 24, y: 80 }, { x: 0, y: 80 }],
      },
      { ...b, id: 'hole1', type: 'circle', center: { x: 17, y: 15 }, radius: 5 },
      { ...b, id: 'hole2', type: 'circle', center: { x: 83, y: 15 }, radius: 5 },
    ];
    const rim = { x: 46 - 12 * Math.SQRT1_2, y: 42 - 12 * Math.SQRT1_2 };
    let after = addCurveDim(doc, 'DIMRADIUS', rim, { x: 62, y: 58 }, 0.05);
    after = addCurveDim(after, 'DIMDIAMETER', rim, { x: 64, y: 50 }, 0.05);
    for (const d of dims(after)) {
      expect(d.arcExtent!.start).toBeCloseTo(Math.PI, 9);
      expect(d.arcExtent!.end).toBeCloseTo(1.5 * Math.PI, 9);
      const g = computeDimensionGeometry(d, after, true);
      const arrows = d.dimType === 'diameter' ? [g.dimLineEnd, g.dimLineStart] : [g.dimLineEnd];
      let offArc = 0;
      for (const a of arrows) {
        const ang = Math.atan2(a.y - 42, a.x - 46);
        expect(dist(a, { x: 46, y: 42 })).toBeCloseTo(12, 9);
        if (normalizeAngle(ang - Math.PI) <= Math.PI / 2 + 1e-9) continue; // on the fillet itself
        offArc++;
        // The arrow in the open corner sits on an extension arc of the fillet's circle, a little before its end.
        const on = (g.arcExtensions ?? []).some((arc) => {
          const sweep = arcSweepCCW(arc.startAngle, arc.endAngle);
          const at = normalizeAngle(ang - arc.startAngle);
          return Math.abs(arc.radius - 12) < 1e-9 && dist(arc.center, { x: 46, y: 42 }) < 1e-9 && at > 1e-9 && at < sweep - 1e-9;
        });
        expect(on).toBe(true);
      }
      expect(offArc).toBeGreaterThan(0);
    }
  });

  it('turns and mirrors with the dimension, also inside a mirrored and turned block', () => {
    let doc = arcPlate('mm', 1);
    doc = addCurveDim(doc, 'DIMRADIUS', RIM, { x: 115, y: 40 }, 0.05);
    const d = dims(doc)[0];
    const g0 = computeDimensionGeometry(d, doc).arcExtensions![0];
    const map = (p: Point2D, f: (q: Point2D) => Point2D) => f(p);
    const check = (moved: DimensionEntity, f: (p: Point2D) => Point2D) => {
      const g1 = computeDimensionGeometry(moved, doc).arcExtensions;
      expect(g1).toHaveLength(1);
      // Same piece of circle: both ends land on the moved ends (in either order for a mirror).
      const ends0 = [polarPoint(g0.center, g0.radius, g0.startAngle), polarPoint(g0.center, g0.radius, g0.endAngle)].map((p) => map(p, f));
      const ends1 = [polarPoint(g1![0].center, g1![0].radius, g1![0].startAngle), polarPoint(g1![0].center, g1![0].radius, g1![0].endAngle)];
      const same = (a: Point2D[], b: Point2D[]) => dist(a[0], b[0]) < 1e-7 && dist(a[1], b[1]) < 1e-7;
      expect(same(ends0, ends1) || same(ends0, [ends1[1], ends1[0]])).toBe(true);
    };
    const rot = (p: Point2D) => ({ x: 10 + (p.x - 10) * Math.cos(0.7) - (p.y - 20) * Math.sin(0.7), y: 20 + (p.x - 10) * Math.sin(0.7) + (p.y - 20) * Math.cos(0.7) });
    check(rotateEntity({ ...d, assocRef1: undefined, assocRef2: undefined }, { x: 10, y: 20 }, 0.7) as DimensionEntity, rot);
    const mir = (p: Point2D) => ({ x: 2 * 150 - p.x, y: p.y });
    check(mirrorEntity({ ...d, assocRef1: undefined, assocRef2: undefined }, { x: 150, y: 0 }, { x: 150, y: 10 }) as DimensionEntity, mir);

    // In a block inserted mirrored and turned: the same picture as the dimension drawn there by itself.
    const b = makeBaseProps(doc);
    const block: BlockDefinition = { name: 'CORNER', basePoint: { x: 0, y: 0 }, entities: [{ ...d, id: 'bd' }] } as BlockDefinition;
    const ins: InsertEntity = { ...b, id: 'ins', type: 'insert', blockName: 'CORNER', position: { x: 500, y: 100 }, scaleX: -1, scaleY: 1, rotation: 0.4 } as InsertEntity;
    const withBlock: CadDocument = { ...doc, blocks: { ...doc.blocks, CORNER: block }, entities: [...doc.entities, ins] };
    const child = resolveInsertEntities(ins, withBlock).find((e): e is DimensionEntity => e.type === 'dimension')!;
    const tr = (p: Point2D) => {
      const x = -p.x;
      const y = p.y;
      return { x: 500 + x * Math.cos(0.4) - y * Math.sin(0.4), y: 100 + x * Math.sin(0.4) + y * Math.cos(0.4) };
    };
    check(child, tr);
  });

  it('is not drawn when the dimension style turns its extension line off (DIMSE1 / DIMSE2)', () => {
    let doc = arcPlate('mm', 1);
    doc = addCurveDim(doc, 'DIMDIAMETER', RIM, { x: 110, y: 30 }, 0.05);
    const d = dims(doc)[0];
    expect(computeDimensionGeometry(d, doc).arcExtensions).toHaveLength(2);
    const one = computeDimensionGeometry({ ...d, styleOverrides: { suppressExt1: true } }, doc).arcExtensions;
    expect(one).toHaveLength(1);
    expect(computeDimensionGeometry({ ...d, styleOverrides: { suppressExt1: true, suppressExt2: true } }, doc).arcExtensions).toBeUndefined();
    const off: CadDocument = {
      ...doc,
      dimStyle: { ...doc.dimStyle, suppressExt1: true, suppressExt2: true },
      dimStyles: doc.dimStyles?.map((s) => ({ ...s, suppressExt1: true, suppressExt2: true })),
    };
    expect(computeDimensionGeometry(d, off).arcExtensions).toBeUndefined();
    // The style setting survives a DXF save.
    const back = parseDxf(writeDxf(off), 'off.dxf');
    expect(back.dimStyle.suppressExt1 || Object.values(back.dimStyles ?? []).some((s) => s.suppressExt1)).toBe(true);
    expect(computeDimensionGeometry(dims(back)[0], back).arcExtensions).toBeUndefined();
  });

  it('click, box select, zoom extents and the stroke list for dimension breaks know it; EXPLODE gives a real arc', () => {
    let doc = arcPlate('mm', 1);
    doc = addCurveDim(doc, 'DIMRADIUS', RIM, { x: 115, y: 40 }, 0.05);
    const d = dims(doc)[0];
    const arc = computeDimensionGeometry(d, doc).arcExtensions![0];
    const mid = polarPoint(arc.center, arc.radius, arc.startAngle + arcSweepCCW(arc.startAngle, arc.endAngle) / 2);
    expect(entityDistanceToPoint(d, mid, doc)).toBeLessThan(1e-9);
    const bounds = entityBBox(d, doc);
    expect(bounds.minY).toBeLessThanOrEqual(mid.y + 1e-9);
    const broken = dimensionStrokeSegments({ ...d, breaks: [{ x: 0, y: 0 }] }, computeDimensionGeometry(d, doc), doc);
    expect(broken.some(([a]) => Math.abs(dist(a, arc.center) - arc.radius) < 1e-9 && dist(a, mid) < 2)).toBe(true);
    const parts = explodeEntity(d, doc)!;
    const arcs = parts.filter((e): e is ArcEntity => e.type === 'arc');
    expect(arcs).toHaveLength(1);
    expect(arcs[0].radius).toBeCloseTo(arc.radius, 12);
  });

  it('DXF and DWG: one real dimension, the arc in its own block for other programs, and one arc after reopening', async () => {
    let doc = arcPlate('mm', 1);
    doc = addCurveDim(doc, 'DIMRADIUS', RIM, { x: 115, y: 40 }, 0.05);
    doc = addCurveDim(doc, 'DIMDIAMETER', RIM, { x: 110, y: 30 }, 0.05);
    const before = dims(doc).map((d) => computeDimensionGeometry(d, doc));
    const dxf = writeDxf(doc);
    // Two DIMENSION records, each with its *D block holding exactly its extension arcs (1 + 2) as ARC.
    expect(dxf.match(/\n0\r?\nDIMENSION\r?\n/g)).toHaveLength(2);
    const blocks = dxf.split(/\n0\r?\nBLOCK\r?\n/).slice(1).filter((s) => /\n2\r?\n\*D\d+\r?\n/.test(s));
    expect(blocks).toHaveLength(2);
    const arcCount = (s: string) => (s.split(/\n0\r?\nENDBLK\r?\n/)[0].match(/\n0\r?\nARC\r?\n/g) ?? []).length;
    expect(blocks.map(arcCount).sort()).toEqual([1, 2]);
    const back = parseDxf(dxf, 'arc.dxf');
    expect(dims(back)).toHaveLength(2);
    expect(back.entities.filter((e) => e.type === 'arc')).toHaveLength(1); // only the plate's own arc
    const after = dims(back).map((d) => computeDimensionGeometry(d, back));
    expect(after.map((g) => g.label)).toEqual(before.map((g) => g.label));
    expect(after.map((g) => g.arcExtensions?.length)).toEqual([1, 2]);
    // AUDIT on the reopened drawing: nothing to repair or delete.
    const auditDxf = planAudit(back);
    expect([auditDxf.repairs.length, auditDxf.deletions.length, auditDxf.locked?.length ?? 0]).toEqual([0, 0, 0]);
    for (let i = 0; i < 2; i++) {
      expect(dist(after[i].textPoint, before[i].textPoint)).toBeLessThan(1e-9);
      after[i].arcExtensions!.forEach((a, j) => expectArcClose(a, before[i].arcExtensions![j], 1e-9));
    }

    const report = writeDwgR2000WithReport(doc);
    const dwg = (await parseDwg(report.bytes, 'arc.dwg')).doc;
    expect(dims(dwg)).toHaveLength(2);
    expect(dwg.entities.filter((e) => e.type === 'arc')).toHaveLength(1);
    expect(dims(dwg).map((d) => computeDimensionGeometry(d, dwg).arcExtensions?.length)).toEqual([1, 2]);
    const auditDwg = planAudit(dwg);
    expect([auditDwg.repairs.length, auditDwg.deletions.length, auditDwg.locked?.length ?? 0]).toEqual([0, 0, 0]);
  });

  it('a received dimension without the Desk2D arc data gets none; an old Desk2D drawing learns it only for linked dimensions', () => {
    let doc = arcPlate('mm', 1);
    doc = addCurveDim(doc, 'DIMRADIUS', RIM, { x: 115, y: 40 }, 0.05);
    const linked = dims(doc)[0];
    const loose: DimensionEntity = { ...linked, id: 'loose', assocRef1: undefined, assocRef2: undefined, arcExtent: undefined };
    const { arcExtent: _drop, ...oldLinked } = linked;
    const old: CadDocument = { ...doc, entities: [...doc.entities.filter((e) => e.type !== 'dimension'), oldLinked as CadEntity, loose] };
    const reopened = deserializeProject(serializeProject(old));
    const [a, b] = dims(reopened);
    expect(a.arcExtent).toEqual(linked.arcExtent);
    expect(b.arcExtent).toBeUndefined();
    // Nothing else changes: value, text place and links.
    expect({ ...a, arcExtent: undefined }).toEqual({ ...oldLinked, arcExtent: undefined });
    expect(b).toEqual(loose.arcExtent === undefined ? (({ arcExtent: _x, ...r }) => r)(loose) : loose);
    expect(withMeasuredArcExtents(reopened)).toBe(reopened);
  });

  it('SVG draws it; an arrow on its arc draws the same SVG as before', () => {
    let doc = arcPlate('mm', 1);
    doc = addCurveDim(doc, 'DIMRADIUS', RIM, { x: 115, y: 40 }, 0.05);
    const d = dims(doc)[0];
    const plain: CadDocument = { ...doc, entities: doc.entities.map((e) => (e.id === d.id ? { ...d, arcExtent: undefined } : e)) };
    const paths = (svg: string) => (svg.match(/<path /g) ?? []).length;
    expect(paths(exportDocumentToSvg(doc))).toBe(paths(exportDocumentToSvg(plain)) + 1);
  });

  it('costs no noticeable drawing time for thousands of dimensions', () => {
    let doc = arcPlate('mm', 1);
    doc = addCurveDim(doc, 'DIMRADIUS', RIM, { x: 115, y: 40 }, 0.05);
    const d = dims(doc)[0];
    // 3000 radius dimensions, every one with an extension arc, against the same 3000 without: the whole drawing
    // (geometry, lines, arrows and values), measured in the same run.
    const many = (ext: boolean): CadDocument => ({
      ...doc,
      entities: Array.from({ length: 3000 }, (_, i) => ({ ...d, id: `d${i}`, arcExtent: ext ? d.arcExtent : undefined })),
    });
    const withArc = many(true);
    const without = many(false);
    // The screen: the whole scene drawn on a canvas whose calls do nothing.
    const noop = () => undefined;
    const ctx = new Proxy({}, {
      get(_t, key: string) {
        if (key === 'canvas') return { width: 1200, height: 800 };
        if (key === 'measureText') return (t: string) => ({ width: String(t).length * 6, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2 });
        if (key === 'getLineDash') return () => [];
        if (key === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
        if (key === 'createLinearGradient' || key === 'createRadialGradient' || key === 'createPattern') return () => ({ addColorStop: noop });
        if (key === 'globalAlpha' || key === 'lineWidth') return 1;
        if (key === 'font') return '10px sans-serif';
        return noop;
      },
      set: () => true,
    }) as unknown as CanvasRenderingContext2D;
    const view = {
      theme: 'dark' as const, selectedIds: new Set<string>(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
      rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
      basePoint: null, activeCommand: null, showCrosshair: false,
    };
    const time = (x: CadDocument) => {
      const t = performance.now();
      renderCadScene(ctx, 1200, 800, { ...x, camera: { x: 95, y: 45, zoom: 8 } }, view);
      return performance.now() - t;
    };
    time(withArc);
    time(without);
    let best = Infinity;
    for (let i = 0; i < 3; i++) best = Math.min(best, time(withArc) / Math.max(1e-3, time(without)));
    expect(best).toBeLessThan(1.25);
  });
});

describe('STRETCH carries the value with its rounded corner', () => {
  const corner = (units: 'mm' | 'in' = 'mm', k = 1) => {
    const doc = filletedPlate(units, k);
    const pick = polarPoint({ x: 185 * k, y: 85 * k }, 15 * k, Math.PI / 4);
    const r = addCurveDim(doc, 'DIMRADIUS', pick, { x: 225 * k, y: 65 * k }, 0.05 * k);
    return addCurveDim(r, 'DIMDIAMETER', pick, { x: 220 * k, y: 55 * k }, 0.05 * k);
  };
  const pull = (doc: CadDocument, k = 1) =>
    stretchBy(doc, { x: 210 * k, y: 110 * k }, { x: 180 * k, y: 70 * k },
      { x: 0, y: 0 }, { x: 40 * k, y: 7 * k }, 0.05 * k);
  const check = (doc: CadDocument, k = 1) => {
    expect(dims(doc)).toHaveLength(2);
    for (const d of dims(doc)) {
      const r = d.dimType === 'radius';
      const g = computeDimensionGeometry(d, doc);
      expect(g.value).toBeCloseTo((r ? 15 : 30) * k, 7);
      expect(dist(g.textPoint, { x: (r ? 265 : 260) * k, y: (r ? 72 : 62) * k })).toBeLessThan(1e-7);
      expect(g.arcExtensions).toHaveLength(r ? 1 : 2);
    }
  };

  for (const { units, k } of UNITS) {
    if (units !== 'mm' && units !== 'in') continue;
    it('moves both values by the corner displacement, units ' + units, () => check(pull(corner(units, k), k), k));
  }

  it('previews and commits the same displacement in one undoable step', () => {
    const doc = corner();
    const snapshot = structuredClone(doc);
    let st = startCommand('STRETCH', doc, new Set()).nextState!;
    for (const pt of [{ x: 210, y: 110 }, { x: 180, y: 70 }, { x: 0, y: 0 }]) {
      st = handleCommandPoint(st, pt, doc, 0.05).nextState!;
    }
    const to = { x: 40, y: 7 };
    const preview = computeCommandPreview(st, to, doc);
    const result = handleCommandPoint(st, to, doc, 0.05);
    expect(result.pushUndo).toBe(true);
    const after = commit(doc, result.docPatch!(doc));
    expect(doc).toEqual(snapshot);
    check({ ...doc, entities: preview.entities });
    check(after);
  });

  it('moves a loose arc and value together when only the centre is in the window', () => {
    const doc = addCurveDim(arcPlate('mm', 1), 'DIMRADIUS', RIM, { x: 115, y: 40 }, 0.05);
    const moved = stretchBy(doc, { x: 92, y: 52 }, { x: 88, y: 48 }, { x: 0, y: 0 }, { x: 30, y: 5 }, 0.05);
    expect(dims(moved)[0].textPos).toEqual({ x: 145, y: 45 });
  });

  it('keeps a manually placed value at its offset, even with its base point inside the window', () => {
    const doc = corner();
    const r = dims(doc)[0];
    r.textPos = { x: 195, y: 93 };
    r.userTextPos = { x: 231, y: 60 };
    const [after] = dims(pull(doc));
    expect(after.textPos).toEqual({ x: 235, y: 100 });
    expect(after.userTextPos).toEqual({ x: 271, y: 67 });
  });

  it('keeps each extension arc at the same angles relative to the moved arrows', () => {
    const doc = corner();
    const after = pull(doc);
    dims(doc).forEach((d, i) => {
      const prev = computeDimensionGeometry(d, doc);
      const next = computeDimensionGeometry(dims(after)[i], after);
      expect(next.arcExtensions).toHaveLength(i ? 2 : 1);
      prev.arcExtensions!.forEach((a, j) => expectArcClose(next.arcExtensions![j],
        { ...a, center: { x: 225, y: 92 } }, 1e-8));
    });
  });

  for (const format of ['F2D', 'DXF', 'DWG']) {
    it('reopens the displaced values and extension arcs in ' + format, async () => {
      const doc = pull(corner());
      check(format === 'F2D' ? deserializeProject(serializeProject(doc)) : format === 'DXF' ? parseDxf(writeDxf(doc))
        : (await parseDwg(writeDwgR2000WithReport(doc).bytes, 'plate.dwg')).doc);
    });
  }

  it('plots the same PDF strokes and lettering as placing both values at their new coordinates', () => {
    const doc = pull(corner());
    const ref = structuredClone(doc);
    const [r, d] = dims(ref);
    r.textPos = { x: 265, y: 72 };
    d.textPos = { x: 260, y: 62 };
    const ink = (drawing: CadDocument) => {
      const raw = new TextDecoder('latin1').decode(exportDocumentToPdf(drawing, drawing.layouts[0]));
      return [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(m => m[1]).filter(s => s.includes(' Tj'));
    };
    expect(ink(ref).length).toBeGreaterThan(0);
    expect(ink(doc)).toEqual(ink(ref));
  });

  it('leaves an unlinked value and the other corners alone', () => {
    const doc = corner();
    const loose = { ...dims(doc)[0], id: 'loose', assocRef1: undefined, assocRef2: undefined };
    doc.entities.push(loose);
    expect(dims(pull(doc))[2].textPos).toEqual(loose.textPos);
    const left = stretchBy(doc, { x: 25, y: 110 }, { x: -5, y: -10 }, { x: 0, y: 0 }, { x: -30, y: 0 }, 0.05);
    expect(dims(left)).toEqual(dims(doc));
  });

  it('does not pull a value when the window covers only the virtual centre of a stationary corner', () => {
    const doc = corner();
    const after = stretchBy(doc, { x: 187, y: 87 }, { x: 183, y: 83 }, { x: 0, y: 0 }, { x: 30, y: 5 }, 0.05);
    expect(dims(after)).toEqual(dims(doc));
  });

  it('keeps the distance to the rim when a vertex grip reshapes the same corner', () => {
    const doc = corner();
    const after = commit(doc, { ...doc, entities: doc.entities.map(e =>
      e.id === 'plate' ? applyEntityGripMove(e, 'v4', { x: 190, y: 100 }, doc) : e) });
    const clearance = (d: DimensionEntity) => dist(d.p1, d.textPos) - dist(d.p1, d.p2);
    dims(after).forEach((d, i) => {
      expect(dist(d.p1, dims(doc)[i].p1)).toBeGreaterThan(1);
      expect(clearance(d)).toBeCloseTo(clearance(dims(doc)[i]), 8);
    });
  });

  it('moves a loose arc by its centre grip and keeps the value clear', () => {
    const doc = addCurveDim(arcPlate('mm', 1), 'DIMRADIUS', RIM, { x: 115, y: 40 }, 0.05);
    const after = commit(doc, { ...doc, entities: doc.entities.map(e =>
      e.id === 'arc' ? applyEntityGripMove(e, 'center', { x: 120, y: 55 }, doc) : e) });
    expect(dims(after)[0].textPos).toEqual({ x: 145, y: 45 });
  });

  it('does not apply MOVE, ROTATE or SCALE twice to a selected value', () => {
    const doc = corner();
    const origin = { x: 0, y: 0 };
    for (const transform of [(e: CadEntity) => translateEntity(e, 40, 7),
      (e: CadEntity) => rotateEntity(e, origin, 0.5), (e: CadEntity) => scaleEntity(e, origin, 2)]) {
      const next = { ...doc, entities: doc.entities.map(transform) };
      dims(commit(doc, next)).forEach((d, i) => expect(dist(d.textPos, dims(next)[i].textPos)).toBeLessThan(1e-8));
    }
  });
});
