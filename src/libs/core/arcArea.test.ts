import { describe, expect, it } from 'vitest';
import type { Point2D, PolylineVertex } from '@geom/index';
import { parseDxf } from '@dxf/index';
import { createBlankDocument, type CadDocument, type CadEntity } from './types';
import {
  formatEntityListReport,
  getEntityMetrics,
  makeBaseProps,
  mirrorEntity,
  rotateEntity,
  scaleEntity,
  translateEntity,
} from './entityOps';
import { computeQuickMeasure, extractDrawingData } from './analysisOps';
import { offsetEntity } from './modifyOps';
import { evaluateFieldText } from '../scripting/fieldsAndFormulas';
import { measureArea } from '../agent/inspect';
import { createOutlineRoomTag, createRoomAreaTag } from '../niche/nicheOps';
import { extractNestableParts } from '../cam/nestingEngine';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { ARC_AREA_FACIT, ELLIPSE_FACIT, arcAreaDxf, nurbsCircle } from '../../../test-lab/fixtures/arc-area-facit.mjs';

// area-polylinjebuer-01: every reader of an area or perimeter uses the exact formula for bulge arcs.
// Expected values: test-lab/fixtures/arc-area-facit.mjs (closed formulas, written before the fix).

const REL = 1e-9;
const close = (got: number | undefined, want: number, rel = REL) => {
  expect(got).toBeDefined();
  expect(Math.abs(got! - want) / Math.abs(want)).toBeLessThan(rel);
};

function docWith(...entities: CadEntity[]): CadDocument {
  const doc = createBlankDocument('Arcs', 'mm');
  doc.entities = entities;
  return doc;
}
const pline = (vertices: PolylineVertex[], id = 'p'): CadEntity => ({
  ...makeBaseProps(createBlankDocument()), id, type: 'polyline', closed: true, vertices: vertices.map((v) => ({ ...v })),
});

function areaObject(doc: CadDocument, pick: Point2D): string {
  let state = startCommand('AREA', doc, new Set()).nextState!;
  state = handleCommandInput(state, 'O', doc, null, 0).nextState!;
  return handleCommandPoint(state, pick, doc, 1).logs?.join('\n') ?? '';
}

function hatchAt(doc: CadDocument, pick: Point2D): CadEntity {
  const state = startCommand('HATCH', doc, new Set()).nextState!;
  const res = handleCommandPoint(state, pick, doc, 1);
  const next = res.docPatch!(doc);
  const h = next.entities.find((e) => e.type === 'hatch');
  if (!h) throw new Error(`no hatch: ${res.logs?.join(' ')}`);
  return h;
}

describe('the answer list: polyline area and perimeter (Properties, LIST)', () => {
  it.each(Object.entries(ARC_AREA_FACIT))('%s', (_name, c) => {
    const e = pline(c.vertices);
    const m = getEntityMetrics(e, docWith(e));
    close(m.area, c.area);
    close(m.perimeter, c.perimeter);
  });

  it('CIRCLE and a polyline circle of two half arcs agree to 1e-9', () => {
    const circle: CadEntity = { ...makeBaseProps(createBlankDocument()), id: 'c', type: 'circle', center: { x: 0, y: 0 }, radius: 1000 };
    const poly = pline(ARC_AREA_FACIT.halfCircles.vertices);
    const doc = docWith(circle, poly);
    close(getEntityMetrics(poly, doc).area, getEntityMetrics(circle, doc).area!);
    close(getEntityMetrics(poly, doc).perimeter, getEntityMetrics(circle, doc).perimeter!);
  });

  it('LIST shows the exact area (slot: 2785398.16, not 2784137)', () => {
    const e = pline(ARC_AREA_FACIT.slot.vertices);
    expect(formatEntityListReport(e, docWith(e)).join('\n')).toContain('Area=2785398.16');
  });
});

describe('AREA › Object', () => {
  it('slot: area 2785398.16 and perimeter 7141.59 (was 2784137 / 7140.33)', () => {
    const e = pline(ARC_AREA_FACIT.slot.vertices);
    const log = areaObject(docWith(e), { x: 1000, y: 0 });
    expect(log).toContain('Area = 2785398.16 mm²');
    expect(log).toContain('Perimeter = 7141.59 mm');
  });

  it('a circle of two half arcs: π·10⁶ like CIRCLE', () => {
    const e = pline(ARC_AREA_FACIT.halfCircles.vertices);
    expect(areaObject(docWith(e), { x: 0, y: 1000 })).toContain('Area = 3141592.65 mm² | Perimeter = 6283.19 mm');
  });

  it('a closed polyline of only two arcs (circle r50, common in DXF) is a closed boundary: 7853.98', () => {
    const e = pline([{ x: -50, y: 0, bulge: 1 }, { x: 50, y: 0, bulge: 1 }]);
    expect(areaObject(docWith(e), { x: 0, y: 50 })).toContain('Area = 7853.98 mm² | Perimeter = 314.16 mm');
  });

  it('100 × 50 with a half circle r50 on top: 8926.99 / 357.08 in AREA and LIST, 10801.66 after OFFSET 5', () => {
    const e = pline([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50, bulge: 1 }, { x: 0, y: 50 }]);
    const doc = docWith(e);
    expect(areaObject(doc, { x: 50, y: 0 })).toContain('Area = 8926.99 mm² | Perimeter = 357.08 mm');
    const list = formatEntityListReport(e, doc).join('\n');
    expect(list).toContain('Area=8926.99');
    expect(list).toContain('357.08');
    const out = offsetEntity(e, 5, { x: 50, y: -100 })!;
    expect(out.type).toBe('polyline');
    expect(getEntityMetrics(out, docWith(out)).area!.toFixed(2)).toBe('10801.66');
  });

  it('ellipse: exact πab and the exact perimeter', () => {
    const el: CadEntity = { ...makeBaseProps(createBlankDocument()), id: 'el', type: 'ellipse', center: { x: 0, y: 0 }, rx: ELLIPSE_FACIT.rx, ry: ELLIPSE_FACIT.ry, rotation: 0 };
    const log = areaObject(docWith(el), { x: ELLIPSE_FACIT.rx, y: 0 });
    expect(log).toContain(`Area = ${ELLIPSE_FACIT.area.toFixed(2)} mm² | Perimeter = ${ELLIPSE_FACIT.perimeter.toFixed(2)} mm`);
  });
});

describe('the same object gives the same number everywhere', () => {
  const e = pline(ARC_AREA_FACIT.slot.vertices, 'slot');
  const doc = docWith(e);
  const want = ARC_AREA_FACIT.slot.area;

  it('fields, data extraction (BOM / worksheet rows) and the agent', () => {
    expect(evaluateFieldText('%<\\AcObjProp Area>%', doc, e)).toBe(want.toFixed(2));
    close(extractDrawingData(doc)[0].area, want);
    const m = measureArea(doc, { entityId: 'slot' });
    expect(m.ok).toBe(true);
    if (m.ok) {
      // The agent rounds to 4 decimals.
      expect(m.data.area).toBe(Number(want.toFixed(4)));
      expect(m.data.perimeter).toBe(Number(ARC_AREA_FACIT.slot.perimeter.toFixed(4)));
    }
  });

  it('quick measure inside the slot', () => {
    close(computeQuickMeasure({ x: 1000, y: 500 }, doc).enclosedArea, want);
  });

  it('room tag: on the outline and by a click inside (m², 2.79 not 2.78)', () => {
    const outline = createOutlineRoomTag(doc, 'slot', 'Room', { useOutlineArea: true });
    close(outline.area, want / 1e6);
    expect(outline.formattedArea).toBe('2.79 m²');
    close(createRoomAreaTag(doc, { x: 1000, y: 500 }, 'Room').area, want / 1e6);
  });

  it('HATCH inside the slot, with a circular island', () => {
    const island: CadEntity = { ...makeBaseProps(createBlankDocument()), id: 'hole', type: 'circle', center: { x: 1000, y: 500 }, radius: 200 };
    const d = docWith(e, island);
    const h = hatchAt(d, { x: 300, y: 500 });
    const area = getEntityMetrics(h, d).area;
    close(area, want - Math.PI * 200 * 200);
    // AREA on the hatch: same number; perimeter of both loops
    const log = areaObject({ ...d, entities: [h] }, { x: 0, y: 500 });
    expect(log).toContain(`Area = ${(want - Math.PI * 40000).toFixed(2)} mm²`);
    expect(log).toContain(`Perimeter = ${(ARC_AREA_FACIT.slot.perimeter + 2 * Math.PI * 200).toFixed(2)} mm`);
  });

  it('a hatch keeps its exact area when moved, rotated, mirrored or scaled', () => {
    const d = docWith(e);
    const h = hatchAt(d, { x: 1000, y: 500 });
    const moved = translateEntity(h, 1e6, -2e5);
    const turned = rotateEntity(moved, { x: 3, y: 7 }, 0.7);
    const mirrored = mirrorEntity(turned, { x: 0, y: 0 }, { x: 1, y: 2 });
    const scaled = scaleEntity(mirrored, { x: 0, y: 0 }, 2.5);
    close(getEntityMetrics(moved, d).area, want);
    close(getEntityMetrics(turned, d).area, want);
    close(getEntityMetrics(mirrored, d).area, want);
    close(getEntityMetrics(scaled, d).area, want * 6.25);
  });

  it('nesting part area (utilization)', () => {
    const { parts } = extractNestableParts(doc, ['slot'], {});
    expect(parts).toHaveLength(1);
    close(parts[0].grossArea, want);
    close(parts[0].netArea, want);
  });
});

describe('DXF import keeps the exact numbers', () => {
  const { dxf, hatchArea } = arcAreaDxf();
  const doc = parseDxf(dxf, 'arcs.dxf');

  it('polylines with bulges', () => {
    const slot = doc.entities.find((x) => x.layer === 'SLOT')!;
    close(getEntityMetrics(slot, doc).area, ARC_AREA_FACIT.slot.area);
    const round = doc.entities.find((x) => x.layer === 'ROUND')!;
    close(getEntityMetrics(round, doc).area, ARC_AREA_FACIT.roundedRect.area);
  });

  it('a hatch with a bulge loop and an arc-edge hole', () => {
    const h = doc.entities.find((x) => x.type === 'hatch')!;
    close(getEntityMetrics(h, doc).area, hatchArea);
  });
});

describe('ellipses and splines', () => {
  const base = makeBaseProps(createBlankDocument());

  it('ellipse: exact perimeter (was Ramanujan)', () => {
    const el: CadEntity = { ...base, id: 'el', type: 'ellipse', center: { x: 5, y: 5 }, rx: ELLIPSE_FACIT.rx, ry: ELLIPSE_FACIT.ry, rotation: 0.3 };
    const m = getEntityMetrics(el, docWith(el));
    close(m.area, ELLIPSE_FACIT.area);
    close(m.perimeter, ELLIPSE_FACIT.perimeter, 1e-12);
  });

  it('an elliptical arc reports its own length, not the full ellipse', () => {
    const el: CadEntity = { ...base, id: 'ea', type: 'ellipse', center: { x: 0, y: 0 }, rx: 2000, ry: 1000, rotation: 0, startAngle: 0, endAngle: Math.PI / 2 };
    const m = getEntityMetrics(el, docWith(el));
    expect(m.area).toBeUndefined();
    close(m.length, ELLIPSE_FACIT.perimeter / 4, 1e-12);
  });

  it('a NURBS circle: area and length within the stated spline tolerance', () => {
    const c = nurbsCircle(1000);
    const sp: CadEntity = { ...base, id: 's', type: 'spline', mode: 'cv', closed: false, points: c.points, weights: c.weights, knots: c.knots, degree: c.degree };
    const m = getEntityMetrics(sp, docWith(sp));
    close(m.area, c.area, 1e-9);
    close(m.length, c.perimeter, 1e-9);
  });
});
