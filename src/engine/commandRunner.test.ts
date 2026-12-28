import { describe, expect, it } from 'vitest';
import { collectStretchPointsInBoxes, createBlankDocument, findStretchAffectedIds, getEntityMetrics, makeBaseProps, pointInLoops, resolveCommandName } from '@core/index';
import { syncAssociativeHatches } from '@parametric/index';
import { commandPrompt } from '../libs/core/commandDisplay';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, isObjectPickStep, PLACEBLOCK_OPTIONS, startCommand } from './commandRunner';

describe('Command Engine — Interactive AutoCAD Workflows', () => {
  it('previews the same rotation as a direction click, including Reference and Copy', () => {
    const doc = createBlankDocument();
    const rad = Math.PI / 180;
    const point = (a: number) => ({ x: 100 * Math.cos(a * rad), y: 100 * Math.sin(a * rad) });
    const line = { ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y: 0 }, p2: point(23) };
    const guide = { ...makeBaseProps(doc), type: 'line' as const, p1: line.p1, p2: { x: 150, y: 0 } };
    doc.entities = [line, guide];
    const original = structuredClone(doc.entities);
    for (const [ref, direction] of [[23, 90], [0, 0], [-32, 45], [350, 14], [23, -61.5], [null, 90]] as const) {
      for (const center of [line.p1, { x: 150, y: -7 }]) {
        for (const copy of [false, true]) {
          const start = startCommand('ROTATE', doc, new Set([line.id])).nextState!;
          let state = handleCommandPoint(start, center, doc, 0).nextState!;
          if (copy) state = handleCommandInput(state, 'C', doc, null, 0).nextState!;
          if (ref !== null) {
            state = handleCommandInput(state, 'R', doc, null, 0).nextState!;
            state = handleCommandInput(state, String(ref), doc, null, 0).nextState!;
            expect(state.mode).toBe('REF_NEW');
          }
          const cursor = { x: center.x + point(direction).x, y: center.y + point(direction).y };
          const before = structuredClone(state);
          const preview = computeCommandPreview(state, cursor, doc);
          expect(preview.entities).toHaveLength(1);
          expect(state).toEqual(before);
          expect(doc.entities).toEqual(original);
          const angle = (direction - (ref ?? 0)) * rad;
          const c = Math.cos(angle), s = Math.sin(angle);
          const expected = [line.p1, line.p2].map(p => ({
            x: center.x + (p.x - center.x) * c - (p.y - center.y) * s,
            y: center.y + (p.x - center.x) * s + (p.y - center.y) * c,
          }));
          const check = (entity: typeof preview.entities[number]) => {
            if (entity.type !== 'line') throw new Error('Expected line');
            for (const [i, p] of [entity.p1, entity.p2].entries()) {
              expect(p.x).toBeCloseTo(expected[i].x, 9);
              expect(p.y).toBeCloseTo(expected[i].y, 9);
            }
          };
          check(preview.entities[0]);
          for (const edit of [handleCommandPoint(state, cursor, doc, 0),
            handleCommandInput(state, String(direction), doc, null, 0)]) {
            expect(edit.pushUndo).toBe(true);
            expect(edit.nextState).toBeNull();
            const result = edit.docPatch!(doc).entities;
            expect(result).toHaveLength(copy ? 3 : 2);
            expect(result[1]).toEqual(guide);
            if (copy) expect(result[0]).toEqual(line);
            check(result[copy ? 2 : 0]);
          }
        }
      }
    }
  });

  it('keeps the active ROTATE step on empty Enter and accepts the next explicit input', () => {
    const doc = createBlankDocument();
    const origin = { x: 0, y: 0 };
    const line = { ...makeBaseProps(doc), type: 'line' as const, p1: origin, p2: { x: 4, y: 3 } };
    doc.entities = [line];
    const start = startCommand('ROTATE', doc, new Set([line.id])).nextState!;
    const angle = handleCommandPoint(start, origin, doc, 0).nextState!;
    const copy = handleCommandInput(angle, 'C', doc, null, 0).nextState!;
    const ref = handleCommandInput(copy, 'r', doc, null, 0).nextState!;
    const target = handleCommandInput(ref, '23', doc, null, 0).nextState!;
    for (const [step, hint] of [[start, 'base point'], [angle, 'relative angle'], [copy, 'relative angle'], [target, 'absolute angle']] as const) {
      for (const raw of ['', '  ', '']) {
        const res = handleCommandInput(step, raw, doc, line.p2, 0);
        expect(res.nextState).toBe(step);
        expect(res.logs?.[0]).toContain(hint);
        expect(res.docPatch).toBeUndefined();
        expect(res.pushUndo).toBeFalsy();
      }
    }
    expect(target.numbers).toEqual([23]);
    expect(target.pendingText).toBe('COPY');
    for (const keyword of ['r', 'R', 'Reference']) {
      expect(handleCommandInput(angle, keyword, doc, null, 0).nextState?.mode).toBe('REF_BASE');
    }
    const result = handleCommandInput(target, '0', doc, null, 0);
    expect(result.nextState).toBeNull();
    expect(result.pushUndo).toBe(true);
    expect(result.logs?.[0]).toContain('-23.00°');
  });

  it('uses the single selected line direction only on request, without rounding the rotation', () => {
    const doc = createBlankDocument();
    doc.settings.precision = 0;
    const origin = { x: 0, y: 0 };
    const line = { ...makeBaseProps(doc), type: 'line' as const, p1: origin, p2: { x: 0, y: 0 } };
    const guide = { ...makeBaseProps(doc), type: 'line' as const, p1: origin, p2: { x: 150, y: 0 } };
    doc.entities = [line, guide];
    const start = startCommand('ROTATE', doc, new Set([line.id])).nextState!;
    const base = handleCommandPoint(start, origin, doc, 0).nextState!;
    const reference = (ids: string[]) => handleCommandInput({ ...base, entityIds: ids }, 'R', doc, null, 0).nextState!;
    for (const ids of [[line.id], [guide.id, line.id], ['missing']]) {
      const state = reference(ids);
      expect(state.options).toEqual([]);
      expect(handleCommandInput(state, 'LINEANGLE', doc, null, 0).nextState).toBe(state);
    }
    for (const degrees of [0, 23, 23.4567, 203, 359.999]) {
      const a = degrees * Math.PI / 180;
      line.p2 = { x: 100 * Math.cos(a), y: 100 * Math.sin(a) };
      const ref = reference([line.id]);
      expect(ref.options).toHaveLength(1);
      expect(ref.options[0].label).toMatch(/^Use line /);
      expect(ref.options[0].labelDa).toMatch(/^Brug linje/);
      const first = handleCommandPoint(ref, line.p2, doc, 0).nextState!;
      expect(first.mode).toBe('REF_SECOND');
      expect(handleCommandInput(first, 'LINEANGLE', doc, null, 0).nextState?.numbers?.[0]).toBeCloseTo(degrees, 9);
      const choice = handleCommandInput(ref, ref.options[0].keyword, doc, null, 0);
      expect(choice.pushUndo).toBeFalsy();
      expect(choice.docPatch).toBeUndefined();
      const target = choice.nextState!;
      expect(target.mode).toBe('REF_NEW');
      expect(target.options).toEqual([]);
      expect(target.numbers?.[0]).toBeCloseTo(degrees, 10);
      const up = { x: 0, y: 42 };
      const preview = computeCommandPreview(target, up, doc).entities[0];
      const result = handleCommandPoint(target, up, doc, 0).docPatch!(doc);
      expect(result.entities[1]).toEqual(guide);
      for (const edge of [preview, result.entities[0]]) {
        if (edge.type !== 'line') throw new Error('Expected line');
        expect(edge.p2.x).toBeCloseTo(0, 9);
        expect(edge.p2.y).toBeCloseTo(100, 9);
      }
    }
  });

  it('measures two snapped points independently of the ROTATE pivot, without editing until the target', () => {
    const doc = createBlankDocument();
    doc.settings.precision = 0;
    const pivot = { x: 25, y: 7 };
    const first = { x: -40, y: 8 };
    const second = { x: -36, y: 11 };
    const line = { ...makeBaseProps(doc), type: 'line' as const, p1: pivot, p2: { x: 29, y: 10 } };
    const other = { ...makeBaseProps(doc), type: 'line' as const, p1: first, p2: second };
    doc.entities = [line, other];
    const ids = new Set([line.id, other.id]);
    const start = startCommand('ROTATE', doc, ids).nextState!;
    const base = handleCommandPoint(start, pivot, doc, 0).nextState!;
    const copy = handleCommandInput(base, 'C', doc, null, 0).nextState!;
    const ref = handleCommandInput(copy, 'R', doc, null, 0).nextState!;
    expect(ref.options).toEqual([]);
    expect(ref.basePoint).toBeNull();
    const pick = handleCommandPoint(ref, first, doc, 0);
    const measuring = pick.nextState!;
    expect(measuring.basePoint).toEqual(first);
    expect(measuring.points).toEqual([pivot]);
    expect(computeCommandPreview(measuring, second, doc)).toMatchObject({
      entities: [], rubberBands: [{ p1: first, p2: second }],
    });
    const repeated = handleCommandPoint(measuring, first, doc, 0);
    expect(repeated.nextState).toBe(measuring);
    expect(handleCommandInput(measuring, '', doc, second, 0).nextState).toBe(measuring);
    const measured = handleCommandPoint(measuring, second, doc, 0);
    for (const step of [pick, repeated, measured]) {
      expect(step.docPatch).toBeUndefined();
      expect(step.pushUndo).toBeFalsy();
    }
    const target = measured.nextState!;
    expect(target.mode).toBe('REF_NEW');
    expect(target.basePoint).toEqual(pivot);
    expect(target.numbers?.[0]).toBeCloseTo(Math.atan2(3, 4) * 180 / Math.PI, 10);
    expect(handleCommandInput(measuring, '23.125', doc, null, 0).nextState?.numbers).toEqual([23.125]);
    expect(handleCommandPoint(target, pivot, doc, 0).nextState).toBe(target);
    const cursor = { x: pivot.x, y: pivot.y + 5 };
    const preview = computeCommandPreview(target, cursor, doc);
    expect(preview.entities).toHaveLength(2);
    for (const edit of [handleCommandPoint(target, cursor, doc, 0), handleCommandInput(target, '90', doc, null, 0)]) {
      const result = edit.docPatch!(doc).entities;
      expect(edit.pushUndo).toBe(true);
      expect(result).toHaveLength(4);
      expect(result.slice(0, 2)).toEqual([line, other]);
      for (const edge of [preview.entities[0], result[2]]) {
        if (edge.type !== 'line') throw new Error('Expected line');
        expect(edge.p1).toEqual(pivot);
        expect(edge.p2.x).toBeCloseTo(25, 9);
        expect(edge.p2.y).toBeCloseTo(12, 9);
      }
    }
  });

  it('keeps ROTATE in reference entry until the user supplies an angle or two points', () => {
    const doc = createBlankDocument();
    const origin = { x: 0, y: 0 };
    const a = 23 * Math.PI / 180;
    const end = { x: 100 * Math.cos(a), y: 100 * Math.sin(a) };
    const line = { ...makeBaseProps(doc), type: 'line' as const, p1: origin, p2: end };
    const guide = { ...makeBaseProps(doc), type: 'line' as const, p1: origin, p2: { x: 150, y: 0 } };
    doc.entities = [line, guide];
    const start = startCommand('ROTATE', doc, new Set([line.id])).nextState!;
    const base = handleCommandPoint(start, origin, doc, 0).nextState!;
    const ref = handleCommandInput(base, 'R', doc, null, 0).nextState!;
    expect(ref.mode).toBe('REF_BASE');
    expect(ref.prompt).toContain('Use line 23°');
    expect(ref.promptDa).toContain('Brug linje 23°');
    expect(handleCommandInput({ ...base, entityIds: [line.id, guide.id] }, 'R', doc, null, 0).nextState?.prompt).not.toContain('Use line');
    expect(handleCommandInput({ ...base, entityIds: [guide.id] }, 'R', doc, null, 0).nextState?.prompt).toContain('Use line 0°');
    for (const result of [
      ...['', '  ', 'invalid', '@10<45', 'FROM'].map(input => handleCommandInput(ref, input, doc, end, 0)),
    ]) {
      expect(result.nextState?.mode).toBe('REF_BASE');
      expect(result.nextState?.points).toEqual([origin]);
      expect(result.nextState?.entityIds).toEqual([line.id]);
      expect(result.nextState?.prompt).toMatch(/degrees.*Enter/i);
      expect(result.pushUndo).toBeFalsy();
      expect(result.docPatch).toBeUndefined();
    }
    expect(computeCommandPreview(ref, end, doc)).toEqual({ entities: [], rubberBands: [] });
    const angle = handleCommandInput(ref, '23', doc, end, 0);
    expect(angle.nextState?.mode).toBe('REF_NEW');
    expect(angle.nextState?.prompt).toMatch(/2\/2.*Click.*absolute angle.*Enter/);
    expect(angle.nextState?.promptDa).toMatch(/Klik.*absolut vinkel/);
    expect(angle.pushUndo).toBeFalsy();
    expect(angle.docPatch).toBeUndefined();
    expect(handleCommandInput(ref, '0', doc, end, 0).nextState?.numbers).toEqual([0]);
    for (const result of [
      handleCommandInput(angle.nextState!, '0', doc, null, 0),
      handleCommandPoint(angle.nextState!, guide.p2, doc, 0),
    ]) {
      expect(result.pushUndo).toBe(true);
      expect(result.nextState).toBeNull();
      const [moved, other] = result.docPatch!(doc).entities;
      expect(other).toEqual(guide);
      if (moved.type !== 'line') throw new Error('Expected rotated line');
      expect(moved.p1).toEqual(origin);
      expect(moved.p2.x).toBeCloseTo(100, 9);
      expect(moved.p2.y).toBeCloseTo(0, 9);
    }
    expect(handleCommandPoint(base, end, doc, 0).pushUndo).toBe(true);
  });

  it.each([
    [3, 10, 0], [5, 50, 0], [7, 45, 28], [8, -20, -35], [128, 0, 40],
  ])('previews exactly the committed %i-sided polygon on edge (%i,%i)', (n, dx, dy) => {
    const doc = createBlankDocument();
    const initial = startCommand('POLYGON', doc, new Set()).nextState!;
    const sized = handleCommandInput(initial, String(n), doc, null, 0).nextState!;
    const edge = handleCommandInput(sized, 'E', doc, null, 0).nextState!;
    const a = { x: 10, y: -4 };
    const b = { x: a.x + dx, y: a.y + dy };
    const first = handleCommandPoint(edge, a, doc, 0).nextState!;
    expect(computeCommandPreview(first, a, doc).entities).toHaveLength(0);
    const ghost = computeCommandPreview(first, b, doc).entities[0];
    const drawn = handleCommandPoint(first, b, doc, 0).docPatch!(doc).entities[0];
    if (ghost.type !== 'polyline' || drawn.type !== 'polyline') throw new Error('Expected polygon outlines');
    expect(ghost.closed).toBe(true);
    expect(ghost.vertices).toHaveLength(n);
    expect(ghost.vertices.slice(0, 2)).toEqual([a, b]);
    expect(ghost.vertices).toEqual(drawn.vertices);
  });

  it('keeps invalid side counts editable and uses typed distances along an edge', () => {
    const doc = createBlankDocument();
    const initial = startCommand('POLYGON', doc, new Set()).nextState!;
    for (const invalid of ['2', 'abc', '3.5', '129']) {
      const result = handleCommandInput(initial, invalid, doc, null, 0);
      expect(result.nextState).toEqual(initial);
      expect(result.logs?.[0]).toContain('3 to 128');
      expect(result.docPatch).toBeUndefined();
    }
    const edge = handleCommandInput(initial, 'E', doc, null, 0).nextState!;
    const sized = handleCommandInput(edge, '5', doc, null, 0).nextState!;
    expect(sized.mode).toBe('EDGE');
    const first = handleCommandPoint(sized, { x: 0, y: 0 }, doc, 0).nextState!;
    const result = handleCommandInput(first, '20', doc, { x: 10, y: 0 }, 0).docPatch!(doc).entities[0];
    if (result.type !== 'polyline') throw new Error('Expected a polygon');
    expect(result.vertices).toHaveLength(5);
    expect(result.vertices.slice(0, 2)).toEqual([{ x: 0, y: 0 }, { x: 20, y: 0 }]);
  });

  it.each([64, 65, 256])('hatches a preselected REGION with its hole at %i vertices', (segments) => {
    const doc = createBlankDocument();
    const ring = (radius: number) => Array.from({ length: segments }, (_, i) => ({
      x: radius * Math.cos(i * 2 * Math.PI / segments),
      y: radius * Math.sin(i * 2 * Math.PI / segments),
    }));
    const region = { ...makeBaseProps(doc), type: 'region' as const, loops: [ring(20), ring(5)] };
    doc.entities = [region];
    const result = startCommand('HATCH', doc, new Set([region.id]));
    expect(result.nextState).toBeNull();
    expect(result.pushUndo).toBe(true);
    const filled = syncAssociativeHatches(result.docPatch!(doc));
    const hatch = filled.entities.find((e) => e.type === 'hatch');
    expect(hatch?.type).toBe('hatch');
    if (hatch?.type !== 'hatch') throw new Error('Missing hatch');
    expect(hatch.loops).toEqual(region.loops);
    expect(hatch.loops[0]).not.toBe(region.loops[0]);
    expect(hatch.associativeIds).toBeUndefined();
    expect(doc.entities).toEqual([region]);
    expect(result.logs?.join(' ')).not.toContain('associative');
  });

  it('keeps REGION holes aligned with an associative circle in a mixed HATCH selection', () => {
    const doc = createBlankDocument();
    const region = { ...makeBaseProps(doc), type: 'region' as const, loops: [
      [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }],
      [{ x: 5, y: 5 }, { x: 10, y: 5 }, { x: 10, y: 10 }, { x: 5, y: 10 }],
    ] };
    const circle = { ...makeBaseProps(doc), type: 'circle' as const, center: { x: 50, y: 0 }, radius: 5 };
    doc.entities = [region, circle];
    const result = startCommand('HATCH', doc, new Set([region.id, circle.id]));
    expect(result.nextState).toBeNull();
    const changed = result.docPatch!(doc);
    changed.entities = changed.entities.map((e) => e.id === circle.id && e.type === 'circle' ? { ...e, radius: 8 } : e);
    const hatch = syncAssociativeHatches(changed).entities.find((e) => e.type === 'hatch');
    if (hatch?.type !== 'hatch') throw new Error('Missing mixed-selection hatch');
    expect(hatch.associativeIds).toEqual([null, null, circle.id]);
    expect(hatch.loops.slice(0, 2)).toEqual(region.loops);
    expect(Math.max(...hatch.loops[2].map((p) => p.x))).toBeCloseTo(58);
    expect(doc.entities).toEqual([region, circle]);
  });

  it.each([false, true])('hatches a REGION and its retained circle contours once (reverse=%s)', (reverse) => {
    const doc = createBlankDocument();
    const ring = (radius: number) => Array.from({ length: 256 }, (_, i) => ({
      x: radius * Math.cos(i * 2 * Math.PI / 256),
      y: radius * Math.sin(i * 2 * Math.PI / 256),
    }));
    const region = { ...makeBaseProps(doc), type: 'region' as const, loops: [ring(500), ring(15)] };
    const outer = { ...makeBaseProps(doc), type: 'circle' as const, center: { x: 0, y: 0 }, radius: 500 };
    const inner = { ...makeBaseProps(doc), type: 'circle' as const, center: { x: 0, y: 0 }, radius: 15 };
    doc.entities = reverse ? [outer, inner, region] : [region, outer, inner];
    const nounFirst = startCommand('HATCH', doc, new Set(doc.entities.map((e) => e.id)));
    const started = startCommand('HATCH', doc, new Set());
    const verbFirst = handleCommandPoint(started.nextState!, { x: -250, y: 0 }, doc, 0.01);
    for (const result of [nounFirst, verbFirst]) {
      const hatch = result.docPatch!(doc).entities.find((e) => e.type === 'hatch');
      if (hatch?.type !== 'hatch') throw new Error('Missing flange hatch');
      expect(hatch.loops).toHaveLength(2);
      expect(pointInLoops({ x: -250, y: 0 }, hatch.loops)).toBe(true);
      expect(pointInLoops({ x: 0, y: 0 }, hatch.loops)).toBe(false);
      expect(hatch.associativeIds).toBeUndefined();
    }
  });

  it.each([
    [64, 0], [65, 0], [256, 0],
    [64, 0.005], [65, 0.005], [256, 0.005],
  ])('keeps thin ring coverage and the live circle for a %i-point REGION offset by %f', async (segments, offset) => {
    const { parseDxf, writeDxf } = await import('@dxf/index');
    const doc = createBlankDocument();
    const innerRadius = 39.96;
    const outer = { ...makeBaseProps(doc), type: 'circle' as const, center: { x: 0, y: 0 }, radius: 40 };
    const at = (radius: number, angle: number) => ({ x: radius * Math.cos(angle), y: radius * Math.sin(angle) });
    const inner = { ...makeBaseProps(doc), type: 'region' as const, loops: [
      Array.from({ length: segments }, (_, i) => {
        const { x, y } = at(innerRadius, i * 2 * Math.PI / segments);
        return { x: x + offset, y };
      }),
    ] };
    doc.entities = [outer, inner];
    const band = at(39.98, Math.PI / 64);
    const nounFirst = startCommand('HATCH', doc, new Set(doc.entities.map((e) => e.id)));
    const started = startCommand('HATCH', doc, new Set());
    const verbFirst = handleCommandPoint(started.nextState!, band, doc, 0.01);
    for (const result of [nounFirst, verbFirst]) {
      const hatch = result.docPatch!(doc).entities.find((e) => e.type === 'hatch');
      if (hatch?.type !== 'hatch') throw new Error('Missing thin ring hatch');
      expect(hatch.loops).toHaveLength(2);
      expect(hatch.associativeIds).toEqual([outer.id, null]);
      const exported = parseDxf(writeDxf(result.docPatch!(doc)), 'thin-ring.dxf').entities.find((e) => e.type === 'hatch');
      expect(exported?.loops).toHaveLength(2);
      for (const phase of [Math.PI / 64, Math.PI / 256, Math.PI / 512]) {
        const innerEdge = offset * Math.cos(phase) + Math.sqrt(innerRadius ** 2 - (offset * Math.sin(phase)) ** 2);
        expect(pointInLoops(at((innerEdge + 40) / 2, phase), exported!.loops)).toBe(true);
        expect(pointInLoops(at(innerEdge - 0.002, phase), exported!.loops)).toBe(false);
      }
    }
  });

  it('draws a closed triangle with LINE + @polar + Close', () => {
    let doc = createBlankDocument();
    let res = startCommand('LINE', doc, new Set());
    expect(res.nextState?.name).toBe('LINE');

    res = handleCommandInput(res.nextState!, '0,0', doc, null, 5);
    res = handleCommandInput(res.nextState!, '@100,0', doc, null, 5);
    if (res.docPatch) doc = res.docPatch(doc);
    res = handleCommandInput(res.nextState!, '@100<90', doc, null, 5);
    if (res.docPatch) doc = res.docPatch(doc);
    res = handleCommandInput(res.nextState!, 'C', doc, null, 5);
    if (res.docPatch) doc = res.docPatch(doc);

    expect(res.nextState).toBeNull();
    expect(doc.entities).toHaveLength(3);
  });

  it.each(['5', ''])('gives center guidance after selecting polygon sides with "%s"', choice => {
    const doc = createBlankDocument();
    const initial = startCommand('POLYGON', doc, new Set()).nextState!;
    const center = handleCommandInput(initial, choice, doc, null, 0).nextState!;
    const invalid = handleCommandInput(center, 'abc', doc, null, 0);
    expect(invalid.nextState).toEqual(center);
    expect(invalid.logs?.[0]).toContain('center');
    expect(invalid.logs?.[0]).toContain('Edge');
    const radius = handleCommandPoint(center, { x: 0, y: 0 }, doc, 0).nextState!;
    expect(handleCommandInput(radius, '-1', doc, { x: 1, y: 1 }, 0).logs?.[0]).toContain('Radius');
    expect(handleCommandInput(radius, 'abc', doc, null, 0).logs?.[0]).toContain('radius');
  });

  it('keeps only the placed PLINE segments visible off canvas, including after arc undo', () => {
    const doc = createBlankDocument();
    const initial = startCommand('PLINE', doc, new Set()).nextState!;
    const one = handleCommandPoint(initial, { x: 0, y: 0 }, doc, 0).nextState!;
    expect(computeCommandPreview(one, null, doc).entities).toHaveLength(0);
    const two = handleCommandPoint(one, { x: 20, y: 0 }, doc, 0).nextState!;
    const arc = handleCommandInput(two, 'A', doc, null, 0).nextState!;
    const three = handleCommandPoint(arc, { x: 25, y: 10 }, doc, 0).nextState!;
    const preview = computeCommandPreview(three, null, doc);
    expect(preview.entities).toMatchObject([{ type: 'polyline', vertices: three.polyVerts, closed: false }]);
    expect(preview.rubberBands).toEqual([]);
    const undo = handleCommandInput(three, 'U', doc, null, 0).nextState!;
    expect(undo.polyVerts).toEqual(two.polyVerts);
    expect(computeCommandPreview(undo, null, doc).entities[0]).toMatchObject({ vertices: two.polyVerts });
    expect(three.polyVerts![1].bulge).toBeTruthy();
    expect(doc.entities).toHaveLength(0);
  });

  it.each(['L', 'A'])('synchronizes PLINE %s prompts, actions and undo with the placed vertices', mode => {
    const doc = createBlankDocument();
    let state = startCommand('PLINE', doc, new Set()).nextState!;
    const input = (value: string) => handleCommandInput(state, value, doc, null, 0);
    const check = (count: number) => {
      expect(state.step).toBe(count);
      expect(state.options.some(o => o.keyword === 'C')).toBe(count >= 3);
      expect(state.prompt.includes('Close')).toBe(count >= 3);
      expect(commandPrompt(state, 'da').includes('Luk (C)')).toBe(count >= 3);
      expect(state.prompt.includes('Enter')).toBe(count >= 2);
      expect(commandPrompt(state, 'da').includes('Enter')).toBe(count >= 2);
      expect(input('abc').logs?.[0]).toContain('10,20');
    };
    expect(input('abc').logs?.[0]).toContain('10,20');
    state = input('0,0').nextState!;
    state = input(mode).nextState!;
    check(1);
    state = input('20,0').nextState!;
    check(2);
    expect(input('C').logs?.[0]).toContain('3 points');
    state = input('25,10').nextState!;
    check(3);
    expect(input('C').docPatch!(doc).entities[0]).toMatchObject({ closed: true });
    state = input('U').nextState!;
    check(2);
    expect(input('').docPatch!(doc).entities[0]).toMatchObject({ closed: false });
    state = input('U').nextState!;
    check(1);
  });

  it('draws a PLINE with Line + Arc + Close', () => {
    let doc = createBlankDocument();
    let st = startCommand('PLINE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 5).nextState!;
    st = handleCommandPoint(st, { x: 100, y: 0 }, doc, 5).nextState!;
    st = handleCommandInput(st, 'A', doc, null, 5).nextState!;
    st = handleCommandPoint(st, { x: 100, y: 50 }, doc, 5).nextState!;
    const done = handleCommandInput(st, 'C', doc, null, 5);
    if (done.docPatch) doc = done.docPatch(doc);

    expect(done.nextState).toBeNull();
    expect(doc.entities).toHaveLength(1);
    const pl = doc.entities[0];
    expect(pl.type).toBe('polyline');
    if (pl.type === 'polyline') {
      expect(pl.closed).toBe(true);
      expect(pl.vertices[1].bulge).toBeTruthy();
    }
  });

  it.each([6, 8, 12.5, 40])('measures a picked circle of radius %s analytically at drawing precision', (radius) => {
    const doc = createBlankDocument();
    const center = radius === 40 ? { x: 0, y: 0 } : { x: 117, y: -36 };
    const circle = { ...makeBaseProps(doc), type: 'circle' as const, center, radius };
    doc.entities = [circle];
    const pick = { x: center.x + radius, y: center.y };
    for (const units of ['mm', 'in'] as const) {
      for (const precision of [2, 4]) {
        doc.settings = { ...doc.settings, units, precision };
        const before = structuredClone(doc);
        const area = (Math.PI * radius ** 2).toFixed(precision);
        const perimeter = (2 * Math.PI * radius).toFixed(precision);
        const metrics = getEntityMetrics(circle, doc);
        expect(metrics.area?.toFixed(precision)).toBe(area);
        expect(metrics.perimeter?.toFixed(precision)).toBe(perimeter);
        for (const command of ['AREA', 'AA']) {
          for (const option of ['O', 'OBJECT']) {
            const start = startCommand(resolveCommandName(command)!, doc, new Set()).nextState!;
            const object = handleCommandInput(start, option, doc, null, 0).nextState!;
            const result = handleCommandPoint(object, pick, doc, 0.01);
            expect(result.logs).toEqual([
              `AREA (Object): Area = ${area} ${units}² | Perimeter = ${perimeter} ${units}`,
            ]);
            expect(result.nextState).toBeNull();
            expect(result.docPatch).toBeUndefined();
          }
        }
        expect(doc).toEqual(before);
      }
    }
  });

  it('keeps AREA object measurements for polylines and a region with a hole', () => {
    const doc = createBlankDocument();
    const vertices = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 20 }, { x: 0, y: 20 }];
    const hole = [{ x: 5, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 10 }, { x: 5, y: 10 }];
    const start = startCommand('AREA', doc, new Set()).nextState!;
    const object = handleCommandInput(start, 'O', doc, null, 0).nextState!;
    const measure = () => handleCommandPoint(object, { x: 10, y: 0 }, doc, 0.01);
    const polyline = { ...makeBaseProps(doc), type: 'polyline' as const, vertices, closed: true };
    doc.entities = [polyline];
    expect(measure().logs).toEqual(['AREA (Object): Area = 600.00 mm² | Perimeter = 100.00 mm']);
    doc.entities = [{ ...polyline, closed: false }];
    expect(measure().nextState).toBe(object);
    expect(measure().logs).toEqual(['AREA: Object is not a closed boundary.']);
    doc.entities = [{ ...makeBaseProps(doc), type: 'region', loops: [vertices, hole] }];
    expect(measure().logs).toEqual(['AREA (Region, 2 boundary loop(s)): Area = 550.00 mm² | Perimeter = 130.00 mm']);
  });

  it('draws CIRCLE by diameter and RECTANG + HATCH + DIST + AREA', () => {
    let doc = createBlankDocument();

    // Circle center (0,0) Diameter 50 -> Radius 25
    let st = startCommand('CIRCLE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 5).nextState!;
    st = handleCommandInput(st, 'D', doc, null, 5).nextState!;
    const cDone = handleCommandInput(st, '50', doc, null, 5);
    doc = cDone.docPatch!(doc);
    expect(doc.entities[0].type).toBe('circle');
    if (doc.entities[0].type === 'circle') {
      expect(doc.entities[0].radius).toBeCloseTo(25, 5);
    }

    // Hatch click inside circle!
    let hSt = startCommand('HATCH', doc, new Set()).nextState!;
    const hRes = handleCommandPoint(hSt, { x: 0, y: 0 }, doc, 5);
    doc = hRes.docPatch!(doc);
    expect(doc.entities.some((e) => e.type === 'hatch')).toBe(true);

    // DIST inquiry
    let dSt = startCommand('DIST', doc, new Set()).nextState!;
    dSt = handleCommandPoint(dSt, { x: 0, y: 0 }, doc, 5).nextState!;
    const dDone = handleCommandPoint(dSt, { x: 30, y: 40 }, doc, 5);
    expect(dDone.logs?.[0]).toContain('50.00');
    expect(dDone.outcome).toMatchObject({ cmd: 'DIST', summary: dDone.logs![0], persistent: true });
    expect(dDone.docPatch).toBeUndefined();
  });

  it('executes MOVE, MIRROR, and DIMLINEAR accurately', () => {
    let doc = createBlankDocument();
    let rSt = startCommand('RECTANG', doc, new Set()).nextState!;
    rSt = handleCommandPoint(rSt, { x: 0, y: 0 }, doc, 5).nextState!;
    doc = handleCommandPoint(rSt, { x: 100, y: 50 }, doc, 5).docPatch!(doc);

    const rectId = doc.entities[0].id;
    let mSt = startCommand('MOVE', doc, new Set([rectId])).nextState!;
    mSt = handleCommandPoint(mSt, { x: 0, y: 0 }, doc, 5).nextState!;
    doc = handleCommandPoint(mSt, { x: 50, y: 25 }, doc, 5).docPatch!(doc);
    const moved = doc.entities[0];
    if (moved.type === 'polyline') {
      expect(moved.vertices[0].x).toBeCloseTo(50, 5);
      expect(moved.vertices[0].y).toBeCloseTo(25, 5);
    }

    // Mirror keep original
    let miSt = startCommand('MIRROR', doc, new Set([rectId])).nextState!;
    miSt = handleCommandPoint(miSt, { x: 0, y: 0 }, doc, 5).nextState!;
    miSt = handleCommandPoint(miSt, { x: 0, y: 100 }, doc, 5).nextState!;
    doc = handleCommandInput(miSt, 'N', doc, null, 5).docPatch!(doc);
    expect(doc.entities).toHaveLength(2);

    // Linear Dimension
    let dimSt = startCommand('DIMLINEAR', doc, new Set()).nextState!;
    dimSt = handleCommandPoint(dimSt, { x: 50, y: 25 }, doc, 5).nextState!;
    dimSt = handleCommandPoint(dimSt, { x: 150, y: 25 }, doc, 5).nextState!;
    doc = handleCommandPoint(dimSt, { x: 100, y: 10 }, doc, 5).docPatch!(doc);
    expect(doc.entities.some((e) => e.type === 'dimension')).toBe(true);
  });

  it('executes v2.0 BOUNDARY, MLINE, WIPEOUT, RECTANG Dimensions, CIRCLE TTR, GROUP & UCS workflows', () => {
    let doc = createBlankDocument();

    // 4 separate overlapping lines forming a 100x100 enclosed region -> BOUNDARY creates closed PLINE!
    doc.entities.push(
      { id: 'b1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: -10, y: 0 }, p2: { x: 110, y: 0 } },
      { id: 'b2', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: -10, y: 100 }, p2: { x: 110, y: 100 } },
      { id: 'b3', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: -10 }, p2: { x: 0, y: 110 } },
      { id: 'b4', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 100, y: -10 }, p2: { x: 100, y: 110 } },
    );
    const boSt = startCommand('BOUNDARY', doc, new Set()).nextState!;
    const boRes = handleCommandPoint(boSt, { x: 50, y: 50 }, doc, 5);
    doc = boRes.docPatch!(doc);
    expect(doc.entities.some((e) => e.type === 'polyline' && e.closed)).toBe(true);

    // MLINE double-line wall (including S/Scale alias for Width, J/Justify shortcuts, mid-drawing chip restoration, and WAIT_W safety)
    let mlSt = startCommand('MLINE', doc, new Set()).nextState!;
    mlSt = handleCommandInput(mlSt, 'S', doc, null, 5).nextState!;
    expect(mlSt.mode).toBe('WAIT_W');
    for (const invalid of ['-10', '0']) {
      const badW = handleCommandInput(mlSt, invalid, doc, null, 5);
      expect(badW.nextState?.mode).toBe('WAIT_W');
      expect(badW.logs?.[0]).toContain('positive');
    }
    const mlWidthRes = handleCommandInput(mlSt, '250', doc, null, 5);
    doc = mlWidthRes.docPatch!(doc);
    mlSt = mlWidthRes.nextState!;
    expect(mlSt.numbers?.[0]).toBe(250);
    expect(mlSt.options?.some((o) => o.keyword === 'W')).toBe(true);
    mlSt = handleCommandInput(mlSt, 'J', doc, null, 5).nextState!;
    const mlJustRes = handleCommandInput(mlSt, 'T', doc, null, 5);
    doc = mlJustRes.docPatch!(doc);
    mlSt = mlJustRes.nextState!;
    expect(mlSt.mode).toBe('top');
    mlSt = handleCommandPoint(mlSt, { x: 200, y: 0 }, doc, 5).nextState!;
    mlSt = handleCommandPoint(mlSt, { x: 350, y: 0 }, doc, 5).nextState!;
    // Mid-drawing J -> B after 2 points restores Finish/Undo (no Close yet)
    mlSt = handleCommandInput(mlSt, 'J', doc, null, 5).nextState!;
    const mlJust2 = handleCommandInput(mlSt, 'B', doc, null, 5);
    doc = mlJust2.docPatch!(doc);
    mlSt = mlJust2.nextState!;
    expect(mlSt.mode).toBe('bottom');
    expect(mlSt.options?.map((o) => o.keyword)).toEqual(['DONE', 'U']);
    // Mid-drawing J -> T after 3 points restores Close/Finish/Undo
    mlSt = handleCommandPoint(mlSt, { x: 350, y: 120 }, doc, 5).nextState!;
    mlSt = handleCommandInput(mlSt, 'J', doc, null, 5).nextState!;
    const mlJust3 = handleCommandInput(mlSt, 'T', doc, null, 5);
    doc = mlJust3.docPatch!(doc);
    mlSt = mlJust3.nextState!;
    expect(mlSt.mode).toBe('top');
    expect(mlSt.options?.map((o) => o.keyword)).toEqual(['C', 'DONE', 'U']);
    // Entering WAIT_W via S then clicking/finishing must never leak 'WAIT_W' into justification
    mlSt = handleCommandInput(mlSt, 'S', doc, null, 5).nextState!;
    expect(mlSt.mode).toBe('WAIT_W');
    const mlDone = handleCommandInput(mlSt, '', doc, null, 5);
    doc = mlDone.docPatch!(doc);
    const createdMline = doc.entities.find((e) => e.type === 'mline');
    expect(createdMline).toBeDefined();
    if (createdMline?.type === 'mline') {
      expect(createdMline.width).toBe(250);
      expect(createdMline.justification).toBe('top');
    }
    // Also verify S -> canvas click exits WAIT_W cleanly with valid justification, and U updates prompt cleanly
    let mlWaitClick = startCommand('MLINE', doc, new Set()).nextState!;
    mlWaitClick = handleCommandInput(mlWaitClick, 'S', doc, null, 5).nextState!;
    mlWaitClick = handleCommandPoint(mlWaitClick, { x: 0, y: 0 }, doc, 5).nextState!;
    expect(mlWaitClick.mode).toBe('top');
    const mlAfterUndo = handleCommandInput(mlWaitClick, 'U', doc, null, 5).nextState!;
    expect(mlAfterUndo.points).toHaveLength(0);
    expect(mlAfterUndo.prompt).toContain('Specify start point');
    expect(mlAfterUndo.options?.some((o) => o.keyword === 'W')).toBe(true);
    mlWaitClick = handleCommandPoint(mlWaitClick, { x: 100, y: 0 }, doc, 5).nextState!;
    const mlWaitDone = handleCommandInput(mlWaitClick, 'DONE', doc, null, 5);
    const mlWaitEnt = mlWaitDone.docPatch!(doc).entities.filter((e) => e.type === 'mline').at(-1);
    expect(mlWaitEnt?.type === 'mline' && mlWaitEnt.justification).toBe('top');

    // WIPEOUT polygon mask
    let wiSt = startCommand('WIPEOUT', doc, new Set()).nextState!;
    wiSt = handleCommandPoint(wiSt, { x: 10, y: 10 }, doc, 5).nextState!;
    wiSt = handleCommandPoint(wiSt, { x: 40, y: 10 }, doc, 5).nextState!;
    wiSt = handleCommandPoint(wiSt, { x: 40, y: 40 }, doc, 5).nextState!;
    const wiDone = handleCommandInput(wiSt, '', doc, null, 5);
    doc = wiDone.docPatch!(doc);
    expect(doc.entities.some((e) => e.type === 'wipeout')).toBe(true);

    // RECTANG by Dimensions (D)
    let rcSt = startCommand('RECTANG', doc, new Set()).nextState!;
    rcSt = handleCommandPoint(rcSt, { x: 500, y: 500 }, doc, 5).nextState!;
    rcSt = handleCommandInput(rcSt, 'D', doc, null, 5).nextState!;
    rcSt = handleCommandInput(rcSt, '80', doc, null, 5).nextState!;
    const rcDone = handleCommandInput(rcSt, '40', doc, null, 5);
    doc = rcDone.docPatch!(doc);
    const rect = doc.entities[doc.entities.length - 1];
    expect(rect.type).toBe('polyline');
    if (rect.type === 'polyline') {
      expect(rect.vertices[2].x).toBeCloseTo(580, 4);
      expect(rect.vertices[2].y).toBeCloseTo(540, 4);
    }

    // CIRCLE TTR between b1 (y=0) and b3 (x=0) with radius 15
    let ctSt = startCommand('CIRCLE', doc, new Set()).nextState!;
    ctSt = handleCommandInput(ctSt, 'TTR', doc, null, 5).nextState!;
    ctSt = handleCommandPoint(ctSt, { x: 25, y: 0 }, doc, 5).nextState!;
    ctSt = handleCommandPoint(ctSt, { x: 0, y: 25 }, doc, 5).nextState!;
    const ctDone = handleCommandInput(ctSt, '15', doc, null, 5);
    doc = ctDone.docPatch!(doc);
    const ttrCirc = doc.entities[doc.entities.length - 1];
    expect(ttrCirc.type).toBe('circle');
    if (ttrCirc.type === 'circle') {
      expect(ttrCirc.radius).toBeCloseTo(15, 4);
      expect(ttrCirc.center.x).toBeCloseTo(15, 4);
      expect(ttrCirc.center.y).toBeCloseTo(15, 4);
    }

    // GROUP & UNGROUP
    const grpRes = startCommand('GROUP', doc, new Set(['b1', 'b2']));
    doc = grpRes.docPatch!(doc);
    const g1 = doc.entities.find((e) => e.id === 'b1')?.groupId;
    expect(g1).toBeTruthy();
    expect(doc.entities.find((e) => e.id === 'b2')?.groupId).toBe(g1);

    const ungrpRes = startCommand('UNGROUP', doc, new Set(['b1']));
    doc = ungrpRes.docPatch!(doc);
    expect(doc.entities.find((e) => e.id === 'b1')?.groupId).toBeUndefined();

    // UCS Origin + Rotation + World reset
    let ucsSt = startCommand('UCS', doc, new Set()).nextState!;
    ucsSt = handleCommandPoint(ucsSt, { x: 50, y: 50 }, doc, 5).nextState!;
    const ucsDone = handleCommandPoint(ucsSt, { x: 50, y: 100 }, doc, 5);
    doc = ucsDone.docPatch!(doc);
    expect(doc.ucs.origin).toEqual({ x: 50, y: 50 });
    expect(doc.ucs.rotation).toBeCloseTo(Math.PI / 2, 4);

    let ucsW = startCommand('UCS', doc, new Set()).nextState!;
    const ucsWRes = handleCommandInput(ucsW, 'W', doc, null, 5);
    doc = ucsWRes.docPatch!(doc);
    expect(doc.ucs.origin).toEqual({ x: 0, y: 0 });
    expect(doc.ucs.rotation).toBe(0);
  });

  it('executes v3.0 REGION + UNION/SUBTRACT, HELIX, SPLINECV, GRADIENT, AUTOCONSTRAINT, Express Tools & Settings', () => {
    let doc = createBlankDocument();

    // Two overlapping 100x100 rectangles -> REGION -> UNION (area = 10000 + 10000 - 50*100 = 15000)
    doc.entities.push(
      {
        id: 'r1', type: 'polyline', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, closed: true,
        vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
      },
      {
        id: 'r2', type: 'polyline', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, closed: true,
        vertices: [{ x: 50, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 100 }, { x: 50, y: 100 }],
      },
    );
    const region = startCommand('REGION', doc, new Set(['r1', 'r2'])).nextState!;
    const regRes = handleCommandInput(region, '', doc, null, 5);
    doc = regRes.docPatch!(doc);
    expect(doc.entities.filter((e) => e.type === 'region')).toHaveLength(2);
    const regIds = new Set(doc.entities.filter((e) => e.type === 'region').map((e) => e.id));

    const union = startCommand('UNION', doc, regIds).nextState!;
    const unionRes = handleCommandInput(union, '', doc, null, 5);
    doc = unionRes.docPatch!(doc);
    expect(doc.entities.filter((e) => e.type === 'region')).toHaveLength(1);
    expect(unionRes.logs?.[0]).toContain('area ≈15000 mm²');

    // HELIX (center 0,0 -> base R=20 -> top R=60)
    let hx = startCommand('HELIX', doc, new Set()).nextState!;
    hx = handleCommandPoint(hx, { x: 0, y: 0 }, doc, 5).nextState!;
    hx = handleCommandInput(hx, '20', doc, null, 5).nextState!;
    const hxDone = handleCommandInput(hx, '60', doc, null, 5);
    doc = hxDone.docPatch!(doc);
    expect(doc.entities.some((e) => e.type === 'polyline' && e.vertices.length > 30)).toBe(true);

    // SPLINECV (NURBS control vertices)
    let cv = startCommand('SPLINECV', doc, new Set()).nextState!;
    cv = handleCommandPoint(cv, { x: 0, y: 0 }, doc, 5).nextState!;
    cv = handleCommandPoint(cv, { x: 40, y: 60 }, doc, 5).nextState!;
    cv = handleCommandPoint(cv, { x: 80, y: 0 }, doc, 5).nextState!;
    const cvDone = handleCommandInput(cv, '', doc, null, 5);
    doc = cvDone.docPatch!(doc);
    expect(doc.entities.some((e) => e.type === 'spline' && e.mode === 'cv')).toBe(true);

    // GRADIENT inside closed rectangle
    doc.entities.push({
      id: 'gbox', type: 'polyline', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, closed: true,
      vertices: [{ x: 300, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 100 }, { x: 300, y: 100 }],
    });
    let gr = startCommand('GRADIENT', doc, new Set()).nextState!;
    gr = handleCommandInput(gr, 'RADIAL', doc, null, 5).nextState!;
    const grDone = handleCommandPoint(gr, { x: 350, y: 50 }, doc, 5);
    doc = grDone.docPatch!(doc);
    expect(doc.entities.some((e) => e.type === 'gradient' && e.gradientStyle === 'radial')).toBe(true);

    // AUTOCONSTRAINT + DELCONSTRAINT on perpendicular horizontal & vertical lines
    doc.entities.push(
      { id: 'hl1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 200 }, p2: { x: 80, y: 200.01 } },
      { id: 'vl1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 200 }, p2: { x: 0.01, y: 280 } },
    );
    const acRes = startCommand('AUTOCONSTRAINT', doc, new Set(['hl1', 'vl1']));
    doc = acRes.docPatch!(doc);
    expect((doc.constraints ?? []).length).toBeGreaterThan(0);

    // Several preselected objects: DELCONSTRAINT asks first (owner review), YES deletes.
    const dcRes = startCommand('DELCONSTRAINT', doc, new Set(['hl1', 'vl1']));
    expect(dcRes.docPatch).toBeUndefined();
    doc = handleCommandInput(dcRes.nextState!, 'YES', doc, null, 5).docPatch!(doc);
    expect(doc.constraints ?? []).toHaveLength(0);

    // Express Tools: TCASE + TXTEXP + REVERSE + QDIM
    doc.entities.push({
      id: 'txt1', type: 'text', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
      position: { x: 10, y: 350 }, text: 'hello cad', height: 10, rotation: 0, align: 'left',
    });
    let tc = startCommand('TCASE', doc, new Set(['txt1'])).nextState!;
    const tcDone = handleCommandInput(tc, 'UPPER', doc, null, 5);
    doc = tcDone.docPatch!(doc);
    const txtEnt = doc.entities.find((e) => e.id === 'txt1');
    expect(txtEnt?.type === 'text' && txtEnt.text).toBe('HELLO CAD');

    const txRes = startCommand('TXTEXP', doc, new Set(['txt1']));
    doc = txRes.docPatch!(doc);
    expect(doc.entities.find((e) => e.id === 'txt1')).toBeUndefined();
    expect(txRes.selection && txRes.selection.size).toBeGreaterThan(5);

    const revRes = startCommand('REVERSE', doc, new Set(['hl1']));
    doc = revRes.docPatch!(doc);
    const revLine = doc.entities.find((e) => e.id === 'hl1');
    if (revLine?.type === 'line') {
      expect(revLine.p1.x).toBeGreaterThan(revLine.p2.x);
    }

    // QDIM now asks where the dimension line goes (ghost preview) before adding the chain.
    const qdRes = startCommand('QDIM', doc, new Set(['hl1', 'gbox']));
    expect(qdRes.nextState?.name).toBe('QDIM');
    const qdPlaced = handleCommandPoint(qdRes.nextState!, { x: 0, y: -500 }, doc, 5);
    doc = qdPlaced.docPatch!(doc);
    expect(doc.entities.some((e) => e.type === 'dimension')).toBe(true);

    // ISOPLANE, VPORTS, CANNOSCALE, AUDIT
    const isoRes = startCommand('ISOPLANE', doc, new Set());
    doc = isoRes.docPatch!(doc);
    expect(doc.settings.isometricSnap).toBe(true);
    expect(doc.settings.isoplane).toBe('top');

    const vpRes = startCommand('VPORTS', doc, new Set());
    doc = vpRes.docPatch!(doc);
    expect(doc.tiledVports).toBe('2v');

    const scRes = startCommand('CANNOSCALE', doc, new Set());
    expect(scRes.nextState?.options.some((o) => o.keyword === '1:10')).toBe(true);
    doc = handleCommandInput(scRes.nextState!, '1:10', doc, null, 5).docPatch!(doc);
    expect(doc.settings.annotativeScale).toBe(10);

    const audRes = startCommand('AUDIT', doc, new Set());
    expect(audRes.logs?.[0]).toContain('AUDIT: Checked');

    // TEXTSCR / GRAPHSCR (F2 expanded command history window)
    const textScrRes = startCommand('TEXTSCR', doc, new Set());
    expect(textScrRes.nextState).toBeNull();
    expect(textScrRes.textScreenAction).toBe('open');
    expect(textScrRes.logs?.[0]).toContain('TEXTSCR');

    const graphScrRes = startCommand('GRAPHSCR', doc, new Set());
    expect(graphScrRes.nextState).toBeNull();
    expect(graphScrRes.textScreenAction).toBe('close');
    expect(graphScrRes.logs?.[0]).toContain('GRAPHSCR');
  });

  it('STRETCH marks selected entities & vertices across click-click, click-drag, empty window, and persistentSelection', () => {
    let doc = createBlankDocument();
    const base = makeBaseProps(doc);
    doc.layers.push({ name: 'LOCKED_L', color: '#888888', visible: true, frozen: false, locked: true, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 });
    doc.entities.push(
      // Bench top (0..1600, 0..800): right 2 vertices caught
      { ...base, id: 'bench', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 1600, y: 0 }, { x: 1600, y: 800 }, { x: 0, y: 800 }] },
      // Right leg (1500..1560, 40..100): all 4 vertices caught
      { ...base, id: 'leg_r', type: 'polyline', closed: true, vertices: [{ x: 1500, y: 40 }, { x: 1560, y: 40 }, { x: 1560, y: 100 }, { x: 1500, y: 100 }] },
      // Left drawer bay (120..580, 60..740): outside window
      { ...base, id: 'drawer', type: 'polyline', closed: true, vertices: [{ x: 120, y: 60 }, { x: 580, y: 60 }, { x: 580, y: 740 }, { x: 120, y: 740 }] },
      // Locked entity inside window: must NOT be marked or stretched
      { ...base, id: 'locked_line', layer: 'LOCKED_L', type: 'line', p1: { x: 1450, y: 200 }, p2: { x: 1550, y: 200 } },
    );

    // Start STRETCH clears any stale pre-selection
    const startRes = startCommand('STRETCH', doc, new Set(['drawer']));
    expect(startRes.selection?.size).toBe(0);
    let st = startRes.nextState!;
    expect(isObjectPickStep(st)).toBe(true);

    // Empty crossing window retries cleanly without marking anything
    const empty1 = handleCommandPoint(st, { x: 2000, y: 2000 }, doc, 5);
    expect(isObjectPickStep(empty1.nextState!)).toBe(true);
    const empty2 = handleCommandPoint(empty1.nextState!, { x: 2200, y: 2200 }, doc, 5);
    expect(empty2.nextState?.step).toBe(0);
    expect(empty2.nextState?.points).toHaveLength(0);
    expect(empty2.selection?.size).toBe(0);

    // Click-click crossing window around right end (1680, 840) -> (1320, -40)
    const c1 = handleCommandPoint(st, { x: 1680, y: 840 }, doc, 5);
    expect(isObjectPickStep(c1.nextState!)).toBe(true);
    const c2 = handleCommandPoint(c1.nextState!, { x: 1320, y: -40 }, doc, 5);
    expect(c2.selection).toEqual(new Set(['bench', 'leg_r']));
    expect(c2.nextState?.entityIds).toEqual(['bench', 'leg_r']);
    expect(c2.nextState?.step).toBe(2);
    expect(isObjectPickStep(c2.nextState!)).toBe(false);

    // Vertex collector returns the exact 2 bench corners + 4 right-leg corners
    const pts: Array<{ x: number; y: number }> = [];
    const box = { minX: 1320, minY: -40, maxX: 1680, maxY: 840 };
    for (const e of doc.entities) {
      if (c2.selection!.has(e.id)) collectStretchPointsInBoxes(e, [box], pts);
    }
    expect(pts).toHaveLength(6);

    // Base point -> live preview stretches ONLY affected entities
    const baseRes = handleCommandPoint(c2.nextState!, { x: 0, y: 0 }, doc, 5);
    expect(baseRes.nextState?.step).toBe(3);
    const prev = computeCommandPreview(baseRes.nextState!, { x: 400, y: 0 }, doc);
    expect(prev.entities.map((e) => e.id)).toEqual(['bench', 'leg_r']);
    expect(prev.rubberBands).toHaveLength(1);

    // Commit stretches +400 mm and clears selection by default
    const done = handleCommandPoint(baseRes.nextState!, { x: 400, y: 0 }, doc, 5);
    expect(done.nextState).toBeNull();
    expect(done.selection?.size).toBe(0);
    const stretchedDoc = done.docPatch!(doc);
    const bench = stretchedDoc.entities.find((e) => e.id === 'bench');
    const legR = stretchedDoc.entities.find((e) => e.id === 'leg_r');
    const drawer = stretchedDoc.entities.find((e) => e.id === 'drawer');
    const locked = stretchedDoc.entities.find((e) => e.id === 'locked_line');
    expect(bench?.type === 'polyline' && bench.vertices[1].x).toBeCloseTo(2000, 5);
    expect(bench?.type === 'polyline' && bench.vertices[0].x).toBeCloseTo(0, 5);
    expect(legR?.type === 'polyline' && legR.vertices[0].x).toBeCloseTo(1900, 5);
    expect(drawer?.type === 'polyline' && drawer.vertices[0].x).toBeCloseTo(120, 5);
    expect(locked?.type === 'line' && locked.p1.x).toBeCloseTo(1450, 5);

    // Click-drag crossing window + persistentSelection keeps affected elements selected after commit
    const persistDoc = { ...doc, settings: { ...doc.settings, persistentSelection: true } };
    const dragStart = startCommand('STRETCH', persistDoc, new Set()).nextState!;
    const dragPicked = handleCommandPoint(dragStart, { x: 1680, y: 840 }, persistDoc, 5, {
      selectBoxTo: { x: 1320, y: -40 },
      selectBoxCrossing: true,
    });
    expect(dragPicked.selection).toEqual(new Set(['bench', 'leg_r']));
    expect(dragPicked.nextState?.step).toBe(2);
    const dragBase = handleCommandPoint(dragPicked.nextState!, { x: 0, y: 0 }, persistDoc, 5).nextState!;
    const dragDone = handleCommandPoint(dragBase, { x: 100, y: 0 }, persistDoc, 5);
    expect(dragDone.selection).toEqual(new Set(['bench', 'leg_r']));
  });

  it('MSTRETCH marks affected entities across windows, updates selection on Undo, and previews stretched ghosts', () => {
    const doc = createBlankDocument();
    const base = makeBaseProps(doc);
    doc.entities.push(
      { ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...base, id: 'l2', type: 'line', p1: { x: 200, y: 0 }, p2: { x: 300, y: 0 } },
      { ...base, id: 'c_out', type: 'circle', center: { x: 500, y: 500 }, radius: 10 },
    );

    const start = startCommand('MSTRETCH', doc, new Set(['c_out']));
    expect(start.selection?.size).toBe(0);
    let st = start.nextState!;
    expect(isObjectPickStep(st)).toBe(true);

    // Window 1 catches l1 right endpoint
    st = handleCommandPoint(st, { x: 90, y: -10 }, doc, 5).nextState!;
    const w1 = handleCommandPoint(st, { x: 110, y: 10 }, doc, 5);
    expect(w1.selection).toEqual(new Set(['l1']));
    st = w1.nextState!;

    // Window 2 via click-drag catches l2 right endpoint too
    const w2 = handleCommandPoint(st, { x: 290, y: -10 }, doc, 5, { selectBoxTo: { x: 310, y: 10 }, selectBoxCrossing: true });
    expect(w2.selection).toEqual(new Set(['l1', 'l2']));
    st = w2.nextState!;

    // Undo last corner removes window 2 from selection
    const und = handleCommandInput(st, 'U', doc, null, 5);
    expect(und.selection).toEqual(new Set(['l1']));
    st = handleCommandPoint(und.nextState!, { x: 310, y: 10 }, doc, 5).nextState!;
    expect(findStretchAffectedIds(doc, [{ minX: 90, minY: -10, maxX: 110, maxY: 10 }, { minX: 290, minY: -10, maxX: 310, maxY: 10 }])).toEqual(['l1', 'l2']);

    // Enter -> MOVE mode keeps both marked, disables object-pick mode
    const moveRes = handleCommandInput(st, '', doc, null, 5);
    expect(moveRes.selection).toEqual(new Set(['l1', 'l2']));
    expect(isObjectPickStep(moveRes.nextState!)).toBe(false);

    // Base point -> live stretched preview includes l1 & l2 only
    const baseRes = handleCommandPoint(moveRes.nextState!, { x: 0, y: 0 }, doc, 5);
    const prev = computeCommandPreview(baseRes.nextState!, { x: 50, y: 0 }, doc);
    expect(prev.entities.map((e) => e.id)).toEqual(['l1', 'l2']);
    expect(prev.rubberBands).toHaveLength(1);

    // Commit stretches both and clears selection
    const done = handleCommandPoint(baseRes.nextState!, { x: 50, y: 0 }, doc, 5);
    expect(done.selection?.size).toBe(0);
    const nextDoc = done.docPatch!(doc);
    const nl1 = nextDoc.entities.find((e) => e.id === 'l1');
    const nl2 = nextDoc.entities.find((e) => e.id === 'l2');
    expect(nl1?.type === 'line' && nl1.p2.x).toBeCloseTo(150, 5);
    expect(nl2?.type === 'line' && nl2.p2.x).toBeCloseTo(350, 5);
  });
});

describe('LIST selection', () => {
  it('explains empty picks without starting a window or losing an existing selection', () => {
    const doc = createBlankDocument();
    const line = { ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 30, y: 0 } };
    doc.entities = [line];
    const start = startCommand('LIST', doc, new Set()).nextState!;
    expect(start.prompt).toContain('drag a box');
    const first = handleCommandPoint(start, { x: -5, y: 5 }, doc, 0.1);
    const second = handleCommandPoint(first.nextState!, { x: 35, y: -5 }, doc, 0.1);
    for (const miss of [first, second]) {
      expect(miss.nextState).toEqual(start);
      expect(miss.logs?.[0]).toContain('type W');
      expect(miss.docPatch).toBeUndefined();
      expect(miss.pushUndo).toBeFalsy();
    }
    const picked = handleCommandPoint(start, { x: 10, y: 0 }, doc, 0.1);
    const miss = handleCommandPoint(picked.nextState!, { x: 10, y: 5 }, doc, 0.1);
    expect(handleCommandInput(miss.nextState!, '', doc, null, 0))
      .toEqual(startCommand('LIST', doc, new Set([line.id])));
  });

  it.each(['W', 'C'])('matches explicit %s corners and dragging across a partially enclosed line', keyword => {
    const doc = createBlankDocument();
    doc.entities = [10, 30].map(x => ({
      ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y: x / 10 }, p2: { x, y: x / 10 },
    }));
    const start = startCommand('LIST', doc, new Set()).nextState!;
    const crossing = keyword === 'C';
    const a = { x: crossing ? 20 : -5, y: 8 };
    const b = { x: crossing ? -5 : 20, y: -5 };
    const box = handleCommandInput(start, keyword, doc, null, 0).nextState!;
    const corner = handleCommandPoint(box, a, doc, 0.1).nextState!;
    expect(corner.points).toEqual([a]);
    const ids = new Set(doc.entities.slice(0, crossing ? 2 : 1).map(e => e.id));
    for (const result of [
      handleCommandPoint(corner, b, doc, 0.1),
      handleCommandPoint(start, a, doc, 0.1, { selectBoxTo: b, selectBoxCrossing: crossing }),
    ]) {
      expect(result.selection).toEqual(ids);
      expect(result.nextState?.mode).toBe('SELECT');
      expect(handleCommandInput(result.nextState!, 'DONE', doc, null, 0)).toEqual(startCommand('LIST', doc, ids));
    }
  });

  it('keeps waiting on empty Enter and reports the same objects once in either order', () => {
    const doc = createBlankDocument();
    doc.entities = [0, 10, 20].map(y => ({
      ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y }, p2: { x: 30, y },
    }));
    const original = structuredClone(doc.entities);
    const start = startCommand('LIST', doc, new Set());
    expect(start.nextState?.mode).toBe('SELECT');
    const empty = handleCommandInput(start.nextState!, '', doc, null, 0);
    expect(empty.nextState?.mode).toBe('SELECT');
    expect(empty.nextState?.prompt).toContain('Esc');
    expect(empty.logs?.[0]).toContain('at least one object');
    const one = handleCommandPoint(empty.nextState!, { x: 12, y: 0 }, doc, 0.1);
    const two = handleCommandPoint(one.nextState!, { x: 12, y: 10 }, doc, 0.1);
    for (const step of [start, empty, one, two]) {
      expect(step.docPatch).toBeUndefined();
      expect(step.pushUndo).toBeFalsy();
      expect(step.executed).toBeFalsy();
    }
    for (const [index, picked] of [one, two].entries()) {
      const ids = new Set(doc.entities.slice(0, index + 1).map(e => e.id));
      expect(picked.selection).toEqual(ids);
      const direct = startCommand('LIST', doc, ids);
      for (const input of ['', 'DONE']) {
        const report = handleCommandInput(picked.nextState!, input, doc, null, 0);
        expect(report).toEqual(direct);
        expect(report.nextState).toBeNull();
        expect(report.executed).toBe(true);
        expect(report.logs?.filter(row => row === '--- LIST REPORT ---')).toHaveLength(1);
        expect(report.logs?.filter(row => row.includes('Length='))).toHaveLength(ids.size);
        expect(report.docPatch).toBeUndefined();
        expect(report.pushUndo).toBeFalsy();
      }
    }
    expect(doc.entities).toEqual(original);
  });
});

describe('GROUP selection', () => {
  it('UNGROUP uses the same group members in either order and leaves other groups intact', () => {
    const doc = createBlankDocument();
    doc.entities = [0, 10, 20, 30, 40].map(y => ({
      ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y }, p2: { x: 30, y },
      groupId: y < 20 ? 'a' : y < 40 ? 'b' : undefined,
    }));
    const first = startCommand('UNGROUP', doc, new Set());
    expect(first.nextState?.mode).toBe('SELECT');
    expect(first.pushUndo).toBeFalsy();
    const picked = handleCommandPoint(first.nextState!, { x: 12, y: 10 }, doc, 0.1);
    expect(picked.pushUndo).toBeFalsy();
    for (const result of [
      handleCommandInput(picked.nextState!, 'DONE', doc, null, 0),
      startCommand('UNGROUP', doc, new Set([doc.entities[1].id])),
    ]) {
      expect(result.nextState).toBeNull();
      expect(result.pushUndo).toBe(true);
      expect(result.docPatch!(doc).entities.map(e => e.groupId)).toEqual([undefined, undefined, 'b', 'b', undefined]);
      expect(doc.entities[0].groupId).toBe('a');
    }
    const invalid = startCommand('UNGROUP', doc, new Set([doc.entities[4].id]));
    expect(invalid.docPatch).toBeUndefined();
    expect(invalid.pushUndo).toBeFalsy();
    expect(invalid.logs?.join(' ')).toContain('not in a group');
  });

  it('accepts both orders and keeps a partial selection until Done', () => {
    const doc = createBlankDocument();
    const lines = [0, 20].map(y => ({ ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y }, p2: { x: 60, y } }));
    doc.entities = lines;
    for (const n of [0, 1, 2]) {
      let result = startCommand('GROUP', doc, new Set(lines.slice(0, n).map(e => e.id)));
      for (const line of lines.slice(n)) {
        const partial = handleCommandInput(result.nextState!, '', doc, null, 0);
        expect(partial.nextState?.mode).toBe('SELECT');
        expect(partial.pushUndo).toBeFalsy();
        result = handleCommandPoint(partial.nextState!, line.p1, doc, 0.1);
      }
      if (n < 2) result = handleCommandInput(result.nextState!, 'DONE', doc, null, 0);
      expect(result.nextState).toBeNull();
      expect(result.pushUndo).toBe(true);
      const grouped = result.docPatch!(doc);
      expect(grouped.entities[0].groupId).toBeTruthy();
      expect(grouped.entities[0].groupId).toBe(grouped.entities[1].groupId);
      expect(result.logs?.join(' ')).not.toContain('grp_');
      expect(doc.entities[0].groupId).toBeUndefined();
    }
  });
});

it('labels every block placement option in Danish', () => {
  const danish = PLACEBLOCK_OPTIONS.map((o) => o.labelDa);
  expect(danish).toEqual(['Drej +90° (R)', 'Vend (F)', 'Vinkel…', 'Skala…', 'Afslut (Enter)']);
  for (const label of danish) expect(label).not.toMatch(/Rotate|Flip|Angle|Scale|Done/);
  expect(PLACEBLOCK_OPTIONS.map((o) => o.keyword)).toEqual(['R90', 'F', 'A', 'S', 'DONE']);
});
