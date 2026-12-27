import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument } from '@core/index';
import { extendEntityAtPoint, trimEntityAtPoint } from '@core/modifyOps';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { extendArcByAngles, trimArcByAngles } from '@geom/index';
import { curveEditPreview, handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

function quarterCircle(radius: number, edges: number[]) {
  const doc = createBlankDocument('Arc cuts', 'mm');
  const base = makeBaseProps(doc);
  doc.entities = [
    { ...base, type: 'arc', id: 'target', center: { x: 0, y: 0 }, radius,
      startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
    ...edges.map(y => ({ ...base, type: 'line' as const, id: String(y),
      p1: { x: radius - 300, y }, p2: { x: radius + 300, y } })),
  ];
  return doc;
}

function checkArcs(doc: CadDocument, radius: number, expected: number[][]) {
  const arcs = doc.entities.filter(e => e.type === 'arc').sort((a, b) => a.startAngle - b.startAngle);
  expect(arcs).toHaveLength(expected.length);
  arcs.forEach((arc, i) => {
    expect(arc.radius).toBe(radius);
    expect(arc.center).toEqual({ x: 0, y: 0 });
    expect(Math.cos(arc.startAngle)).toBeGreaterThan(0);
    expect(radius * Math.sin(arc.startAngle)).toBeCloseTo(expected[i][0], 3);
    expect(radius * Math.sin(arc.endAngle)).toBeCloseTo(expected[i][1], 3);
  });
}

describe.each([100_000, 1_000_000, 10_000_000])('arc edits at radius %i mm', radius => {
  const point = { x: Math.sqrt(radius ** 2 - 50 ** 2), y: 50 };
  it.each(['TRIM', 'EXTEND'] as const)('%s uses the nearest cut for pointer and typed points', cmd => {
    const trim = cmd === 'TRIM';
    const doc = quarterCircle(radius, trim ? [100, 5] : [-2000, -5]);
    const state = startCommand(cmd, doc, new Set()).nextState!;
    const preview = curveEditPreview(doc, state, 'target')?.(point);
    for (const edit of [
      handleCommandPoint(state, point, doc, 1),
      handleCommandInput(state, `${point.x},50`, doc, null, 1),
    ]) {
      const after = edit.docPatch!(doc);
      const expected = trim ? [[0, 5], [100, radius]] : [[-5, radius]];
      for (const result of [after, deserializeProject(serializeProject(after)), parseDxf(writeDxf(after))]) {
        checkArcs(result, radius, expected);
      }
    }
    expect(preview?.piece.type).toBe('arc');
    if (trim) checkArcs({ ...doc, entities: [preview!.piece] }, radius, [[5, 100]]);
    else expect(preview?.stop?.y).toBeCloseTo(-5, 5);
  });
});

describe('nearby cuts on large arcs', () => {
  const radius = 1_000_000;
  const arc = { center: { x: 0, y: 0 }, radius, startAngle: 0, endAngle: Math.PI / 2 };

  it.each([false, true])('edits the end at 0° across the seam (clockwise: %s)', clockwise => {
    const doc = quarterCircle(radius, [-100, -5, 2000, 5]);
    const target = doc.entities[0];
    if (target.type !== 'arc') throw Error('Expected arc');
    target.clockwise = clockwise;
    target.startAngle = clockwise ? 0 : -Math.PI / 2;
    target.endAngle = clockwise ? -Math.PI / 2 : 0;
    const p = { x: Math.sqrt(radius ** 2 - 50 ** 2), y: -50 };
    const trim = trimEntityAtPoint(doc, target, p)!;
    expect(trim.addEntities).toHaveLength(2);
    const tip = trim.addEntities[clockwise ? 0 : 1];
    if (tip.type !== 'arc') throw Error('Expected arc');
    expect(tip.clockwise).toBe(clockwise);
    expect(clockwise ? tip.startAngle : tip.endAngle).toBe(0);
    expect(radius * Math.sin(clockwise ? tip.endAngle : tip.startAngle)).toBeCloseTo(-5, 5);
    for (const limit of [undefined, new Set(['2000'])]) {
      const extended = extendEntityAtPoint(doc, target, p, limit);
      if (extended?.type !== 'arc') throw Error('Expected arc');
      expect(extended.clockwise).toBe(clockwise);
      expect(radius * Math.sin(clockwise ? extended.startAngle : extended.endAngle))
        .toBeCloseTo(limit ? 2000 : 5, 5);
    }
  });

  it('distinguishes cuts 2 mm apart and picks just beyond the first, ignoring duplicates', () => {
    const a = 100 / radius, b = 102 / radius;
    const cuts = [0, b, a, a + 1e-12, arc.endAngle];
    const removed = trimArcByAngles(arc, cuts, a + 0.1 / radius, true)!;
    expect(removed).toMatchObject([{ startAngle: a, endAngle: b }]);
    expect(trimArcByAngles(arc, [1e-12, arc.endAngle], a)).toBeNull();
  });

  it('allows an extension inside a narrow gap without closing the arc', () => {
    const almostFull = { ...arc, endAngle: -20 / radius };
    expect(extendArcByAngles(almostFull, true, [0, -20 / radius])).toBeNull();
    const result = extendArcByAngles(almostFull, true, [-15 / radius, -5 / radius])!;
    expect(radius * Math.sin(result.startAngle)).toBeCloseTo(-5, 5);
    expect(radius * Math.sin(result.endAngle)).toBeCloseTo(-20, 5);
  });

  it('does not round a distinct boundary just below zero onto the starting point', () => {
    const near = -0.0005 / radius;
    const result = extendArcByAngles(arc, true, [-2000 / radius, near])!;
    expect(radius * Math.sin(result.startAngle)).toBeCloseTo(-0.0005, 7);
    const doc = quarterCircle(radius, [-2000, -0.0005]);
    const state = startCommand('EXTEND', doc, new Set()).nextState!;
    const preview = curveEditPreview(doc, state, 'target')?.({ x: radius, y: 50 });
    expect(preview?.piece.type).toBe('line');
    expect(preview?.stop?.y).toBeCloseTo(-0.0005, 7);
  });

  it('refuses a sliver that the arc kernel would interpret as a full circle', () => {
    const endingAtZero = { ...arc, startAngle: -Math.PI / 2, endAngle: 0 };
    expect(trimArcByAngles(endingAtZero, [-100 / radius, -0.0005 / radius], -50 / radius)).toBeNull();
    expect(extendArcByAngles(endingAtZero, true, [-0.0005 / radius])).toBeNull();
  });
});
