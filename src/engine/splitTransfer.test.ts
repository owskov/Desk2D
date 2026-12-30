import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, powerTrimAlongStroke, translateEntity, type CadDocument, type CadEntity, type DimensionEntity, type LineEntity } from '@core/index';
import { bindDimensionAssociations, repairDimensionVertexRefs, syncAssociativeDimensions, syncAssociativeHatches, pruneOrphanedConstraints } from '@parametric/index';
import { serializeProject, deserializeProject } from '@export/projectIO';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { generateWoodworkingCutList } from '@niche/nicheOps';
import { handleCommandPoint, startCommand } from './commandRunner';

const p = (x: number, y = 0) => ({ x, y });
const base = makeBaseProps(createBlankDocument());
const bar: LineEntity = {
  ...base, id: 'bar', type: 'line', p1: p(0), p2: p(100), groupId: 'parts', url: 'https://example.org',
  cutListMeta: { partName: 'Rail', material: 'Steel', quantity: 3, thickness: 5 },
};
const dim: DimensionEntity = {
  ...base, id: 'dim', type: 'dimension', dimType: 'linear', p1: p(0), p2: p(100), textPos: p(50, -20),
  assocRef1: { entityId: bar.id, pointRole: 'p1' }, assocRef2: { entityId: bar.id, pointRole: 'p2' },
};
function drawing(source: CadEntity = bar, measure = dim) {
  const d = createBlankDocument('Split', 'mm');
  d.entities = [source, ...[30, 70].map((x): LineEntity => ({
    ...base, id: 'cut' + x, type: 'line', p1: p(x, -10), p2: p(x, 10),
  })), measure];
  return d;
}
function commit(d: CadDocument, next: CadDocument) {
  return syncAssociativeHatches(syncAssociativeDimensions(repairDimensionVertexRefs(d, pruneOrphanedConstraints(next))), d);
}
function run(d: CadDocument, cmd: string, ...points: ReturnType<typeof p>[]) {
  let state = startCommand(cmd, d, new Set(cmd === 'BREAKATPOINT' ? [d.entities[0].id] : [])).nextState!;
  for (const pt of points) {
    const res = handleCommandPoint(state, pt, d, 0.1);
    if (res.docPatch) {
      expect(res.pushUndo).toBe(true);
      return { next: commit(d, res.docPatch(d)), logs: res.logs };
    }
    state = res.nextState!;
  }
  throw Error(cmd + ' did not commit');
}
const measure = (d: CadDocument) => d.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
function move(d: CadDocument, id: string) {
  return commit(d, { ...d, entities: d.entities.map(e => e.id === id ? translateEntity(e, 15, 0) : e) });
}
function pdf(d: CadDocument) {
  return new TextDecoder('latin1').decode(exportDocumentToPdf(d, { ...d.layouts[0], paperSize: 'A3', scale: 1, viewports: [], showTitleBlock: false }));
}

describe('associations after a cut', () => {
  for (const [cmd, points] of [
    ['TRIM', [p(50)]], ['BREAK', [p(30), p(70)]], ['BREAK', [p(50), p(50)]], ['BREAKATPOINT', [p(50)]], ['stroke', []],
  ] as const) {
    it(cmd + ' keeps both outside ends connected, including after reload', () => {
      const d = drawing();
      if (cmd.startsWith('BREAK')) d.entities = [bar, dim];
      const next = cmd === 'stroke' ? commit(d, powerTrimAlongStroke(d, [p(50, -2), p(50, 2)]).doc) : run(d, cmd, ...points).next;
      const saved = deserializeProject(serializeProject(next));
      const right = saved.entities.find(e => e.type === 'line' && e.p2.x === 100)!;
      expect(measure(saved).p2).toEqual(p(100));
      expect(measure(move(saved, right.id)).p2).toEqual(p(115));
      expect(measure(move(saved, right.id)).p1).toEqual(p(0));
      expect(d.entities[0]).toBe(bar);
      expect(measure(d)).toBe(dim);
      for (const piece of [right, saved.entities.find(e => e.type === 'line' && e.p1.x === 0)]) {
        expect(piece).toMatchObject({ groupId: bar.groupId, url: bar.url, cutListMeta: bar.cutListMeta,
          layer: bar.layer, color: bar.color, linetype: bar.linetype });
      }
      const list = generateWoodworkingCutList(saved);
      expect(list.totalParts).toBe(6);
      expect(list.rows.reduce((sum, r) => sum + r.quantity * r.length, 0)).toBe(points[0]?.x === 50 && cmd !== 'TRIM' ? 300 : 180);
    });
  }
  it('shortens the span if the actual end was removed', () => {
    expect(measure(run(drawing(), 'TRIM', p(90)).next).p2).toEqual(p(70));
    expect(measure(run(drawing(), 'BREAK', p(0), p(30)).next).p1).toEqual(p(30));
  });
  it('transfers endpoint fixes and reports an invalidated length', () => {
    const d = drawing();
    d.entities = [bar, dim];
    d.constraints = [{ id: 'pin', category: 'geometric', kind: 'fix', entityIds: [bar.id], pointIndices: [1], anchorPoints: [bar.p2] },
      { id: 'len', category: 'dimensional', kind: 'distance', entityIds: [bar.id], targetValue: 100 }];
    const { next, logs } = run(d, 'BREAK', p(30), p(70));
    expect(next.constraints).toEqual([{ ...d.constraints![0], entityIds: [measure(next).assocRef2!.entityId] }]);
    expect(logs?.join(' ')).toMatch(/removed 1 invalidated constraint/);
  });
  it('keeps polyline vertices and the arrow tip on the far piece, and renumbers trimmed vertices', () => {
    const pl = { ...base, id: bar.id, type: 'polyline' as const, closed: false, vertices: [p(0), p(10), p(90), p(100)] };
    const d = drawing(pl, { ...dim, dimType: 'aligned', assocRef1: { entityId: bar.id, pointRole: 'vertex', vertexIndex: 0 },
      assocRef2: { entityId: bar.id, pointRole: 'vertex', vertexIndex: 3 } });
    d.entities.push({ ...base, id: 'arrow', type: 'leader', points: [p(100), p(120, 10)], text: 'End', textHeight: 2 });
    const cut = run(d, 'TRIM', p(50)).next;
    const r = measure(cut).assocRef2!;
    expect(r.vertexIndex).toBe(2);
    const moved = move(deserializeProject(serializeProject(cut)), r.entityId);
    expect(measure(moved).p2.x).toBeCloseTo(115);
    expect(moved.entities.find(e => e.id === 'arrow')).toMatchObject({ points: [p(115), p(120, 10)] });
    const end = run(d, 'TRIM', p(95)).next;
    expect(measure(end).p2.x).toBeCloseTo(70);
    expect(measure(move(end, pl.id)).p2.x).toBeCloseTo(85);
  });
  it('uses the path length of oblique stock even when its angle changes', () => {
    const d = drawing({ ...bar, p2: p(60, 80) });
    d.entities = [d.entities[0]];
    const { rows } = generateWoodworkingCutList(run(d, 'BREAKATPOINT', p(30, 40)).next);
    expect(rows.map(r => [r.length, r.quantity])).toEqual([[50, 3], [50, 3]]);
  });
  it('maps all three angle anchors independently, including a dimension on paper', () => {
    const d = drawing(bar, { ...dim, dimType: 'angular', p3: p(0, 60), assocRef3: { entityId: 'side', pointRole: 'p2' } });
    d.entities.push({ ...base, type: 'line', id: 'side', p1: p(0), p2: p(0, 60) });
    d.layouts[0].paperEntities = [{ ...dim, id: 'paper' }];
    const cut = run(d, 'TRIM', p(50)).next;
    const moved = move(cut, measure(cut).assocRef2!.entityId);
    expect(measure(moved)).toMatchObject({ p1: p(0), p2: p(115), p3: p(0, 60) });
    expect(moved.layouts[0].paperEntities![0]).toMatchObject({ p2: p(115) });
  });
  for (const clockwise of [false, true]) {
    it('keeps start, end and radial anchors on a split arc, clockwise=' + clockwise, () => {
      const arc = { ...base, type: 'arc' as const, id: 'arc', center: p(0), radius: 50, clockwise,
        startAngle: clockwise ? Math.PI : 0, endAngle: clockwise ? 0 : Math.PI };
      const d = drawing(arc);
      d.entities = [arc];
      const length = bindDimensionAssociations({ ...dim, dimType: 'arcLength', p1: p(0), p2: p(50), p3: p(-50) }, d, 1e-4, arc.id);
      const radial = bindDimensionAssociations({ ...dim, id: 'rad', dimType: 'radius', p1: p(0), p2: p(-40, 30) }, d, 1e-4, arc.id);
      d.entities.push(length, radial);
      const cut = run(d, 'BREAK', p(30, 40), p(-30, 40)).next;
      expect(measure(cut).p2.x).toBeCloseTo(length.p2.x);
      expect(measure(cut).p3!.x).toBeCloseTo(length.p3!.x);
      const left = cut.entities.find(e => e.type === 'arc' && (clockwise ? e.startAngle : e.endAngle) === Math.PI)!;
      const moved = move(cut, left.id);
      expect(moved.entities.find(e => e.id === 'rad')).toMatchObject({ p1: p(15), assocRef2: { entityId: left.id } });
      expect((clockwise ? measure(moved).p2 : measure(moved).p3)!.x).toBeCloseTo(-35);
    });
  }
  it('keeps the diameter and both arms of a centre mark on the surviving circle arc', () => {
    const circle = { ...base, id: 'disc', type: 'circle' as const, center: p(0), radius: 50 };
    const d = drawing(circle);
    d.entities = [circle];
    const marked = run(d, 'CENTERMARK', p(30, 40)).next;
    marked.entities.push(bindDimensionAssociations({ ...dim, dimType: 'diameter', p1: p(0), p2: p(-50) }, marked, 1e-4, circle.id));
    const moved = move(run(marked, 'BREAK', p(40, 30), p(-40, 30)).next, circle.id);
    expect(measure(moved).p1.x).toBeCloseTo(15);
    expect(measure(moved).p2.x).toBeCloseTo(-35);
    const arms = moved.entities.filter(e => e.type === 'line');
    expect(arms).toHaveLength(2);
    for (const arm of arms) expect((arm.p1.x + arm.p2.x) / 2).toBeCloseTo(15);
  });
  it('keeps a fill visible and reports when its closed boundary has been opened', () => {
    const d = drawing();
    d.entities = [{ ...base, id: 'loop', type: 'circle', center: p(0), radius: 50 },
      { ...base, id: 'fill', type: 'hatch', pattern: 'SOLID', angle: 0, scale: 1,
        loops: [[p(-10), p(10), p(0, 10)]], associativeIds: ['loop'] }];
    const { next, logs } = run(d, 'BREAK', p(40, 30), p(-40, 30));
    expect(logs?.join(' ')).toContain('no longer follows');
    expect(next.entities[1]).toMatchObject({ type: 'hatch', associativeIds: undefined });
  });
  it('binds and follows the endpoints of elliptical arcs', () => {
    const ellipse = { ...base, type: 'ellipse' as const, id: 'el', center: p(0), rx: 50, ry: 25, rotation: 0, startAngle: 0, endAngle: Math.PI };
    const d = drawing(ellipse);
    d.entities = [ellipse];
    d.entities.push(bindDimensionAssociations({ ...dim, p1: p(50), p2: p(-50) }, d));
    const cut = run(d, 'BREAKATPOINT', p(0, 25)).next;
    expect(measure(cut).p2.x).toBeCloseTo(-50);
    expect(measure(move(cut, measure(cut).assocRef2!.entityId)).p2.x).toBeCloseTo(-35);
  });
  it('remaps the arc segment of a bulged polyline, even when it stays on the first piece', () => {
    const pl = { ...base, id: bar.id, type: 'polyline' as const, closed: false,
      vertices: [p(-100), { ...p(-50), bulge: 1 }, p(50), p(100)] };
    const ref = { entityId: bar.id, vertexIndex: 1 };
    const d = drawing(pl, { ...dim, dimType: 'arcLength', p1: p(0), p2: p(-50), p3: p(50),
      assocRef1: { ...ref, pointRole: 'center' }, assocRef2: { ...ref, pointRole: 'start' }, assocRef3: { ...ref, pointRole: 'end' } });
    d.entities = [pl, measure(d)];
    const cut = run(d, 'BREAKATPOINT', p(0, -50)).next;
    expect(measure(cut).assocRef2?.entityId).toBe(pl.id);
    expect(measure(cut).assocRef3?.entityId).not.toBe(pl.id);
    expect(measure(move(cut, measure(cut).assocRef3!.entityId)).p3!.x).toBeCloseTo(65);
  });
  it('writes the same span to F2D, DXF, DWG and PDF', async () => {
    const noCutters = drawing();
    noCutters.entities = [bar, dim];
    for (const cut of [run(drawing(), 'TRIM', p(50)).next, run(noCutters, 'BREAK', p(30), p(70)).next]) {
      for (const d of [cut, move(cut, measure(cut).assocRef2!.entityId)]) {
        const value = d === cut ? 100 : 115;
        for (const loaded of [deserializeProject(serializeProject(d)), parseDxf(writeDxf(d)), (await parseDwg(writeDwgR2000(d))).doc]) {
          expect(measure(loaded).p2.x - measure(loaded).p1.x).toBeCloseTo(value);
          expect(pdf(loaded)).toContain('(' + value + '.00)');
        }
      }
    }
  });
});
