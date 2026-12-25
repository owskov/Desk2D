import { describe, expect, it } from 'vitest';
import { applyEntityGripMove, createBlankDocument, getEntityGrips, makeBaseProps, resolveCommandName } from '@core/index';
import { polygonSignedArea } from '@geom/curves';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { handleCommandPoint, startCommand } from './commandRunner';

const corners = [{ x: 395, y: 30 }, { x: 495, y: 30 }, { x: 495, y: 90 }, { x: 395, y: 90 }];
const pick = { x: 445, y: 60 };

for (const name of ['BO', 'BOUNDARY']) {
  describe(name, () => {
    it.each([false, true])('keeps one grip per corner across repeated picks (reverse=%s)', (reverse) => {
      let doc = createBlankDocument();
      doc.entities = corners.map((p1, i) => ({
        ...makeBaseProps(doc), type: 'line', p1, p2: corners[(i + 1) % corners.length],
      }));
      if (reverse) doc.entities.reverse();
      const state = startCommand(resolveCommandName(name)!, doc, new Set()).nextState!;
      for (const y of [45, 65, 45]) {
        const before = structuredClone(doc);
        const result = handleCommandPoint(state, { x: pick.x, y }, doc, 0);
        expect(result.nextState).toMatchObject({ name: state.name, step: state.step, prompt: state.prompt });
        expect(result.pushUndo).toBe(true);
        expect(result.selection).toBeUndefined();
        doc = result.docPatch!(doc);
        expect(doc.entities.slice(0, -1)).toEqual(before.entities);
        const saved = deserializeProject(serializeProject(doc));
        const entity = saved.entities[saved.entities.length - 1];
        if (entity.type !== 'polyline') throw new Error('Expected boundary polyline');
        expect(entity.closed).toBe(true);
        expect(entity.vertices).toHaveLength(4);
        expect(entity.vertices).toEqual(expect.arrayContaining(corners));
        expect(result.logs).toEqual(['BOUNDARY: Created closed polyline boundary (4 vertices).']);
        const grips = getEntityGrips(entity);
        const y0 = reverse ? 90 : 30;
        const corner = grips.filter(({ point }) => point.x === 395 && point.y === y0);
        expect(corner).toHaveLength(1);
        const moved = applyEntityGripMove(entity, corner[0].gripId, { x: 405, y: reverse ? 80 : 40 });
        saved.entities[saved.entities.length - 1] = moved;
        const reopened = deserializeProject(serializeProject(saved));
        const edited = reopened.entities[reopened.entities.length - 1];
        if (edited.type !== 'polyline') throw new Error('Expected edited boundary polyline');
        expect(edited.vertices).not.toContainEqual({ x: 395, y: y0 });
        expect(Math.abs(polygonSignedArea(edited.vertices))).toBe(5200);
      }
    });

    it.each([
      { vertices: [...corners, corners[0]], expected: corners },
      { vertices: [...corners, { x: 395, y: 30.00001 }], expected: [...corners, { x: 395, y: 30.00001 }] },
      { vertices: corners.slice(0, 3), expected: corners.slice(0, 3) },
    ])('preserves the source and all distinct vertices ($vertices.length points)', ({ vertices, expected }) => {
      const doc = createBlankDocument();
      doc.entities = [{ ...makeBaseProps(doc), type: 'polyline', vertices, closed: true }];
      const original = structuredClone(doc.entities);
      const state = startCommand(resolveCommandName(name)!, doc, new Set()).nextState!;
      const result = handleCommandPoint(state, { x: 455, y: 45 }, doc, 0);
      const next = result.docPatch!(doc);
      expect(doc.entities).toEqual(original);
      expect(next.entities[0]).toEqual(original[0]);
      expect(next.entities[1]).toMatchObject({ type: 'polyline', closed: true, vertices: expected });
    });
  });
}
