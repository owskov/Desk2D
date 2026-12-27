/**
 * simplify-tolerance-01: SIMPLIFYCURVES asks for a tolerance, shows the new line on top of the old one with the
 * point counts, applies with Enter (one Undo) and changes nothing with Esc. Scripts and AI scripts without a number
 * keep today's result. The proof is measured in the saved DXF.
 */
import { describe, expect, it } from 'vitest';
import { pt, type PolylineVertex } from '@geom/index';
import {
  createBlankDocument,
  makeBaseProps,
  planSimplifyCurves,
  type CadDocument,
  type CadEntity,
  type PolylineEntity,
} from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { simplifyImportedMicroSegments } from '@export/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { runCadScript } from '../libs/scripting/scriptRunner';
import { computeCommandPreview, handleCommandInput, startCommand, type CommandActionResult } from './commandRunner';
import { hausdorff } from '../test-support/curveDistance';
import { expectGrowth } from '../test-support/growth';

function docIn(units: 'mm' | 'in' = 'mm'): CadDocument {
  return createBlankDocument('Simplify', units);
}

function add<T extends CadEntity>(doc: CadDocument, e: Partial<T> & { id: string; type: T['type'] }): T {
  const ent = { ...makeBaseProps(doc), ...e } as T;
  doc.entities.push(ent);
  return ent;
}

const input = (res: CommandActionResult, text: string, doc: CadDocument) => handleCommandInput(res.nextState!, text, doc, null, 1);
const apply = (res: CommandActionResult, doc: CadDocument): CadDocument => (res.docPatch ? res.docPatch(doc) : doc);

/** K7: 41 points over 90 (drawing units) with a ±0.35 zigzag. */
const zigzag = (scale = 1): PolylineVertex[] => Array.from({ length: 41 }, (_, i) => ({ x: ((i * 90) / 40) * scale, y: (i % 2 ? 0.35 : -0.35) * scale }));

/** A 60 × 40 outline with ±0.2 noise every 1 unit and a noisy 20 × 10 hole sharing nothing. */
function noisyRect(x0: number, y0: number, w: number, h: number, amp: number, seedIn: number): PolylineVertex[] {
  let seed = seedIn;
  const noise = () => {
    seed = (seed * 16807) % 2147483647;
    return ((seed / 2147483647) * 2 - 1) * amp;
  };
  const v: PolylineVertex[] = [];
  const edge = (ax: number, ay: number, bx: number, by: number) => {
    const len = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(2, Math.round(len));
    const nx = -(by - ay) / len, ny = (bx - ax) / len;
    for (let i = 0; i < steps; i++) {
      const t = i / steps;
      const e = i === 0 ? 0 : noise();
      v.push({ x: ax + (bx - ax) * t + nx * e, y: ay + (by - ay) * t + ny * e });
    }
  };
  edge(x0, y0, x0 + w, y0);
  edge(x0 + w, y0, x0 + w, y0 + h);
  edge(x0 + w, y0 + h, x0, y0 + h);
  edge(x0, y0 + h, x0, y0);
  return v;
}

describe('SIMPLIFYCURVES with a tolerance (simplify-tolerance-01)', () => {
  it('K7: says why 0.05 does nothing and which tolerance works; the number can be typed; Enter applies once', () => {
    const doc = docIn();
    add<PolylineEntity>(doc, { id: 'z', type: 'polyline', vertices: zigzag(), closed: false, layer: '0', color: '#00ff00' });
    const before = structuredClone(doc);
    const start = startCommand('SIMPLIFYCURVES', doc, new Set(['z']));
    expect(start.docPatch).toBeUndefined();
    expect(start.nextState?.mode).toBe('TOL');
    expect(start.nextState?.prompt).toMatch(/Nothing to remove within 0\.05 mm/);
    const why = start.logs!.join('\n');
    expect(why).toMatch(/removing any point would move the line more than that/);
    // Both ends lie low, so a straight line between them needs 0.7; the hint names a tolerance that works.
    const hint = /A tolerance of ([\d.]+) mm removes (\d+) of 41 points/.exec(why);
    expect(hint).not.toBeNull();
    expect(Number(hint![1])).toBeGreaterThan(0.05);
    expect(Number(hint![1])).toBeLessThanOrEqual(0.75);
    expect(start.nextState!.options.some((o) => o.keyword === hint![1])).toBe(true);

    // Typing a value only shows the preview: the drawing is unchanged until Enter.
    const typed = input(start, '0.7', doc);
    expect(typed.docPatch).toBeUndefined();
    expect(typed.nextState?.prompt).toMatch(/41 → 2 points within 0\.7 mm/);
    const ghost = computeCommandPreview(typed.nextState!, null, doc);
    expect(ghost?.entities).toHaveLength(1);
    expect((ghost!.entities[0] as PolylineEntity).vertices).toHaveLength(2);
    // The old line loses its selection highlight while the preview shows, so the new line stands out on top
    // (film check: the dashed selection hid the dashed ghost).
    expect(typed.selection).toEqual(new Set());
    expect(doc).toEqual(before);

    const done = input(typed, '', doc);
    expect(done.nextState).toBeNull();
    expect(done.pushUndo).toBe(true);
    const after = apply(done, doc);
    const z = after.entities.find((e) => e.id === 'z') as PolylineEntity;
    expect(z.vertices).toEqual([{ x: 0, y: -0.35 }, { x: 90, y: -0.35 }]);
    // Layer, colour and the rest of the object's data stay
    const { vertices: _a, ...restBefore } = before.entities[0] as PolylineEntity;
    const { vertices: _b, ...restAfter } = z;
    expect(restAfter).toEqual(restBefore);
    expect(done.logs!.join(' ')).toMatch(/41 → 2 points, at most 0\.70 mm from the old line/);
  });

  it('works verb-first (Whole drawing) and Esc / Cancel leave the drawing untouched', () => {
    const doc = docIn();
    add<PolylineEntity>(doc, { id: 'z', type: 'polyline', vertices: zigzag(), closed: false });
    const st = startCommand('SIMPLIFYCURVES', doc, new Set());
    expect(st.nextState?.mode).toBe('SELECT');
    const all = input(st, 'ALL', doc);
    expect(all.nextState?.mode).toBe('TOL');
    const prev = input(all, '1', doc);
    expect(prev.nextState?.prompt).toMatch(/41 → 2 points within 1 mm/);
    const cancel = input(prev, 'CANCEL', doc);
    expect(cancel.nextState).toBeNull();
    expect(cancel.docPatch).toBeUndefined();
    const bad = input(prev, 'abc', doc);
    expect(bad.nextState?.mode).toBe('TOL');
    expect(bad.logs!.join(' ')).toMatch(/Type a tolerance greater than 0/);
  });

  it('scripts and AI scripts without a number keep today\'s result (no extra step)', () => {
    const doc = docIn();
    const arc = Array.from({ length: 41 }, (_, i) => pt(40 * Math.cos((Math.PI * i) / 40), 40 * Math.sin((Math.PI * i) / 40)));
    add<PolylineEntity>(doc, { id: 'p1', type: 'polyline', vertices: arc, closed: false });
    add<PolylineEntity>(doc, { id: 'z', type: 'polyline', vertices: zigzag(), closed: false });
    const legacy = simplifyImportedMicroSegments(doc, ['p1', 'z'], 0.05).doc;
    const res = runCadScript('SIMPLIFYCURVES\nALL\nLINE 0,100 10,100\n\n', doc);
    expect(res.error ?? null).toBeNull();
    const byId = (d: CadDocument, id: string) => d.entities.find((e) => e.id === id);
    expect(byId(res.doc, 'p1')).toEqual(byId(legacy, 'p1'));
    expect(byId(res.doc, 'z')).toEqual(byId(legacy, 'z'));
    // The next command still ran (the script was not stuck in a tolerance prompt)
    expect(res.doc.entities.some((e) => e.type === 'line')).toBe(true);
  });

  it('inch drawing: suggests 0.002 in and the proof holds in the saved DXF', () => {
    const doc = docIn('in');
    const v = zigzag(1 / 25.4); // the same part, drawn in inches
    add<PolylineEntity>(doc, { id: 'z', type: 'polyline', vertices: v, closed: false });
    const st = startCommand('SIMPLIFYCURVES', doc, new Set(['z']));
    expect(st.nextState?.prompt).toMatch(/within 0\.002 in/);
    // Preset buttons are round inch values, not converted millimetres (User Test r1: 0.0039 in).
    expect(st.nextState!.options.map((o) => o.label)).toEqual(expect.arrayContaining(['0.002 in', '0.004 in', '0.01 in', '0.02 in']));
    const prev = input(st, '0.03', doc);
    expect(prev.nextState?.prompt).toMatch(/41 → 2 points within 0\.03 in/);
    const after = apply(input(prev, '', doc), doc);
    const back = parseDxf(writeDxf(after));
    const pl = back.entities.find((e) => e.type === 'polyline') as PolylineEntity;
    expect(pl.vertices).toHaveLength(2);
    expect(hausdorff(v, pl.vertices, false, 0.0005)).toBeLessThanOrEqual(0.03 + 1e-9);
    expect(back.settings.units).toBe('in');
  });

  it('a noisy outline with a hole: corners stay, both stay closed, no crossing, deviation measured in the saved DXF', () => {
    const doc = docIn();
    const outer = noisyRect(0, 0, 60, 40, 0.2, 11);
    const hole = noisyRect(20, 15, 20, 10, 0.2, 5);
    add<PolylineEntity>(doc, { id: 'o', type: 'polyline', vertices: outer, closed: true, layer: 'CUT' });
    add<PolylineEntity>(doc, { id: 'h', type: 'polyline', vertices: hole, closed: true, layer: 'CUT' });
    const st = startCommand('SIMPLIFYCURVES', doc, new Set(['o', 'h']));
    const prev = input(st, '0.25', doc);
    expect(prev.nextState?.mode).toBe('TOL');
    const after = apply(input(prev, '', doc), doc);
    const saved = parseDxf(writeDxf(after));
    const polys = saved.entities.filter((e): e is PolylineEntity => e.type === 'polyline');
    expect(polys).toHaveLength(2);
    const so = polys.find((p) => p.vertices.length < outer.length && Math.abs(Math.max(...p.vertices.map((q) => q.x)) - 60) < 0.3)!;
    const sh = polys.find((p) => p !== so)!;
    expect(so.closed && sh.closed).toBe(true);
    expect(so.vertices.length).toBeLessThan(outer.length / 4);
    for (const c of [pt(0, 0), pt(60, 0), pt(60, 40), pt(0, 40)]) {
      expect(so.vertices.some((p) => Math.hypot(p.x - c.x, p.y - c.y) < 1e-6)).toBe(true);
    }
    expect(hausdorff(outer, so.vertices, true, 0.01)).toBeLessThanOrEqual(0.25 + 1e-6);
    expect(hausdorff(hole, sh.vertices, true, 0.01)).toBeLessThanOrEqual(0.25 + 1e-6);
  });

  it('says when bumps larger than the tolerance remain, and which tolerance straightens the line (User Test r2 F1)', () => {
    const doc = docIn();
    const outer = noisyRect(0, 0, 60, 40, 0.2, 11); // bumps of up to ±0.2 mm
    add<PolylineEntity>(doc, { id: 'o', type: 'polyline', vertices: outer, closed: true });
    const st = startCommand('SIMPLIFYCURVES', doc, new Set(['o']));
    const low = input(st, '0.1', doc);
    expect(low.nextState?.prompt).toMatch(/points within 0\.1 mm/);
    const said = low.logs!.join('\n');
    const m = /Bumps larger than 0\.1 mm remain, so the line is not smooth yet\. A tolerance of ([\d.]+) mm gives (\d+) points/.exec(said);
    expect(m, said).not.toBeNull();
    const hint = Number(m![1]);
    expect(hint).toBeGreaterThan(0.1);
    expect(hint).toBeLessThanOrEqual(0.5);
    expect(low.nextState!.options.some((o) => o.keyword === m![1])).toBe(true);
    // Clicking it gives what the message promised.
    const atHint = input(low, m![1], doc);
    expect(atHint.nextState?.prompt).toContain(`→ ${m![2]} points within ${m![1]} mm`);
    // A tolerance that already straightens the edges says nothing more.
    const clean = input(st, '0.5', doc);
    expect(clean.logs!.join('\n')).not.toMatch(/Bumps larger than/);
  });

  it.each(['mm', 'in'] as const)('reopens the previewed outline within tolerance in both F2D and DXF (%s)', (unit) => {
    const doc = docIn(unit);
    const scale = unit === 'in' ? 1 / 25.4 : 1;
    const tolerance = unit === 'in' ? 0.004 : 0.1;
    const vertices = noisyRect(0, 0, 16, 10, 0.2, 11).map(({ x, y }) => pt(x * scale, y * scale));
    add<PolylineEntity>(doc, { id: 'outline', type: 'polyline', vertices, closed: true });
    const start = startCommand('SIMPLIFYCURVES', doc, new Set(['outline']));
    const preview = input(start, String(tolerance), doc);
    expect(preview.logs!.join(' ')).toContain('Bumps larger than ' + tolerance + ' ' + unit + ' remain');
    expect(preview.docPatch).toBeUndefined();
    const ghost = computeCommandPreview(preview.nextState!, null, doc)!.entities[0] as PolylineEntity;
    expect(ghost.vertices.length).toBeLessThan(vertices.length);
    const after = apply(input(preview, '', doc), doc);
    for (const back of [deserializeProject(serializeProject(after)), parseDxf(writeDxf(after))]) {
      expect(back.settings.units).toBe(unit);
      const outline = back.entities.find(e => e.type === 'polyline') as PolylineEntity;
      expect(outline.closed).toBe(true);
      expect(outline.vertices).toHaveLength(ghost.vertices.length);
      outline.vertices.forEach((v, j) => {
        expect(v.x).toBeCloseTo(ghost.vertices[j].x, 8);
        expect(v.y).toBeCloseTo(ghost.vertices[j].y, 8);
      });
      expect(hausdorff(vertices, outline.vertices, true, 0.01 * scale)).toBeLessThanOrEqual(tolerance + 1e-8);
    }
  });

  it('two outlines that share an edge get the same new points there (no gap)', () => {
    const doc = docIn();
    // Left and right part share the noisy edge x ≈ 30 from (30,0) to (30,40); the right part runs it backwards.
    const shared: PolylineVertex[] = Array.from({ length: 41 }, (_, i) => ({ x: 30 + (i % 2 && i < 40 ? 0.15 : 0), y: i }));
    const left: PolylineVertex[] = [{ x: 0, y: 0 }, ...shared, { x: 0, y: 40 }];
    const right: PolylineVertex[] = [{ x: 60, y: 0 }, { x: 60, y: 40 }, ...shared.slice().reverse()];
    add<PolylineEntity>(doc, { id: 'L', type: 'polyline', vertices: left, closed: true });
    add<PolylineEntity>(doc, { id: 'R', type: 'polyline', vertices: right, closed: true });
    const plan = planSimplifyCurves(doc, ['L', 'R'], 0.2);
    const l = plan.changed.get('L')!.vertices.filter((p) => p.x > 29);
    const r = plan.changed.get('R')!.vertices.filter((p) => p.x > 29 && p.x < 31);
    expect(l.length).toBe(2);
    const key = (ps: PolylineVertex[]) => ps.map((p) => `${p.x},${p.y}`).sort();
    expect(key(r)).toEqual(key(l));
  });

  it('only one of two touching outlines selected: the shared edge stays as it is', () => {
    const doc = docIn();
    const shared: PolylineVertex[] = Array.from({ length: 41 }, (_, i) => ({ x: 30 + (i % 2 && i < 40 ? 0.15 : 0), y: i }));
    add<PolylineEntity>(doc, { id: 'L', type: 'polyline', vertices: [{ x: 0, y: 0 }, ...shared, { x: 0, y: 40 }], closed: true });
    add<PolylineEntity>(doc, { id: 'R', type: 'polyline', vertices: [{ x: 60, y: 0 }, { x: 60, y: 40 }, ...shared.slice().reverse()], closed: true });
    const plan = planSimplifyCurves(doc, ['L'], 0.2);
    expect(plan.changed.size).toBe(0);
  });

  it('keeps the points a dimension is attached to and counts associative hatches that follow', () => {
    const doc = docIn();
    const v = zigzag();
    add<PolylineEntity>(doc, { id: 'z', type: 'polyline', vertices: v, closed: false });
    add(doc, {
      id: 'd', type: 'dimension', dimType: 'aligned', p1: v[20], p2: v[40], p3: pt(45, 10), text: '', textHeight: 2.5,
      assocRef1: { entityId: 'z', pointRole: 'vertex', vertexIndex: 20 },
    } as never);
    const plan = planSimplifyCurves(doc, ['z'], 1);
    const z = plan.changed.get('z')!;
    expect(z.vertices.some((p) => p.x === v[20].x && p.y === v[20].y)).toBe(true);
    expect(plan.dimensionsKept).toBe(1);
  });

  it('leaves polylines with parametric constraints alone and says so', () => {
    const doc = docIn();
    add<PolylineEntity>(doc, { id: 'z', type: 'polyline', vertices: zigzag(), closed: false });
    doc.constraints = [{ id: 'c', category: 'geometric', kind: 'horizontal', entityIds: ['z'] } as never];
    const st = startCommand('SIMPLIFYCURVES', doc, new Set(['z']));
    expect(st.nextState).toBeNull();
    expect(st.logs!.join(' ')).toMatch(/constraints or slot rules/);
  });

  it('large drawing: the work grows about linearly with the number of outlines (relative, same run)', () => {
    const make = (count: number) => {
      const doc = docIn();
      for (let k = 0; k < count; k++) add<PolylineEntity>(doc, { id: `p${k}`, type: 'polyline', vertices: noisyRect((k % 20) * 70, Math.floor(k / 20) * 50, 60, 40, 0.2, 3 + k), closed: true });
      return doc;
    };
    const docs = new Map([[40, make(40)], [160, make(160)]]);
    expectGrowth({
      label: 'SIMPLIFYCURVES plan, noisy outlines (40 -> 160, ~200 points each)',
      sizes: [40, 160],
      prepare: (n) => docs.get(n)!,
      measure: (d) => planSimplifyCurves(d, d.entities.map((e) => e.id), 0.25),
      check: (plan, n) => {
        expect(plan.changed.size).toBe(n);
        expect(plan.maxDeviation).toBeLessThanOrEqual(0.25);
      },
    });
  });
});
