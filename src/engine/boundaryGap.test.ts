import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, resolveCommandName } from '@core/index';
import { handleCommandPoint, startCommand } from './commandRunner';

type Line = [number, number, number, number];
const room: Line[] = [
  [395, 30, 495, 30], [495, 30, 495, 81], [495, 90, 395, 90], [395, 90, 395, 30],
];
const neighbor: Line[] = [
  [445, 95, 465, 95], [465, 95, 465, 115], [465, 115, 445, 115], [445, 115, 445, 104],
];
const inside = { x: 445, y: 60 };
const miss = 'BOUNDARY: No enclosed region found at click point.';

function click(name: string, lines: Line[], point = inside, tolerance = 0) {
  const doc = createBlankDocument();
  doc.settings.hatchGapTolerance = tolerance;
  doc.entities = lines.map(([x, y, x2, y2]) => ({
    ...makeBaseProps(doc), type: 'line', p1: { x, y }, p2: { x: x2, y: y2 },
  }));
  const before = structuredClone(doc);
  const selection = new Set([doc.entities[0].id]);
  const state = startCommand(resolveCommandName(name)!, doc, selection).nextState!;
  const result = handleCommandPoint(state, point, doc, 0);
  expect(result.nextState).toMatchObject({ name: state.name, step: state.step, prompt: state.prompt });
  expect(result.selection).toBeUndefined();
  expect(selection).toEqual(new Set([before.entities[0].id]));
  expect(doc).toEqual(before);
  return { doc, result };
}

for (const name of ['BOUNDARY', 'BO']) {
  describe(name, () => {
    function checkMiss(lines: Line[], point = inside, hint = '') {
      for (const order of [lines, [...lines].reverse()]) {
        const { result } = click(name, order, point);
        expect(result.docPatch).toBeUndefined();
        expect(result.pushUndo).toBeFalsy();
        expect(result.logs).toEqual([miss + hint]);
        expect(result.outcome).toMatchObject({ cmd: 'BOUNDARY', summary: miss + hint, zero: true, tone: 'warn' });
        if (hint) {
          expect(result.outcome?.gapPoints).toHaveLength(1);
          const [point] = result.outcome!.gapPoints!;
          expect(hint).toBe(` Open gap near (${point.x.toFixed(2)}, ${point.y.toFixed(2)}).`);
        } else {
          expect(result.outcome?.gapPoints).toBeUndefined();
        }
      }
    }

    it('BOUNDARY identifies the clicked chain even when both neighboring ends are closer', () => {
      for (const lines of [[...neighbor, ...room], [...room, ...neighbor]]) {
        checkMiss(lines, inside, ' Open gap near (495.00, 81.00).');
        checkMiss(lines, { x: 455, y: 105 }, ' Open gap near (445.00, 104.00).');
      }
    });

    it('BOUNDARY ignores distant crossing lines and invisible branches', () => {
      checkMiss([[15, 30, 145, 30], [125, 16, 125, 110], ...room], inside, ' Open gap near (495.00, 81.00).');
      const doc = createBlankDocument();
      doc.entities = [
        { ...makeBaseProps(doc), type: 'polyline', closed: false, vertices: [
          { x: 495, y: 81 }, { x: 495, y: 30 }, { x: 395, y: 30 }, { x: 395, y: 90 }, { x: 495, y: 90 },
        ] },
        { ...makeBaseProps(doc), type: 'line', visible: false, p1: { x: 395, y: 30 }, p2: inside },
      ];
      const state = startCommand(resolveCommandName(name)!, doc, new Set()).nextState!;
      expect(handleCommandPoint(state, inside, doc, 0).logs).toEqual([miss + ' Open gap near (495.00, 81.00).']);
    });

    it('BOUNDARY breaks equal distances by coordinates, independent of edge direction', () => {
      checkMiss(room.map(([a, b, c, d]) => [c, d, a, b]), { x: 445, y: 85.5 }, ' Open gap near (495.00, 81.00).');
    });

    it('BOUNDARY omits the coordinate for two gaps, branches, crossings and nested open chains', () => {
      checkMiss([...room.slice(0, 3), [395, 81, 395, 30]]);
      checkMiss([...room, [395, 30, 385, 20]]);
      checkMiss([...room, [450, 30, 450, 50]]);
      checkMiss([...room, [480, 85, 510, 85]]);
      checkMiss([...room, [496, 89, 520, 89]]);
      checkMiss([...room, ...neighbor.map<Line>(([a, b, c, d]) => [a - 10, b - 45, c - 10, d - 45])]);
    });

    it('BOUNDARY rejects a self-crossing hypothetical closure and a click in a concave notch', () => {
      checkMiss([[0, 0, 10, 0], [10, 0, 10, 8], [10, 10, 0, 10],
        [0, 10, 12, 9], [12, 9, 0, 7], [0, 7, 0, 0]], { x: 4, y: 3 });
      checkMiss([[0, 0, 10, 0], [10, 0, 10, 8], [10, 10, 7, 10], [7, 10, 7, 3],
        [7, 3, 3, 3], [3, 3, 3, 10], [3, 10, 0, 10], [0, 10, 0, 0]], { x: 5, y: 6 });
    });

    it('BOUNDARY omits the coordinate outside the chain and on real or imagined edges', () => {
      checkMiss(room, { x: 445, y: 92 });
      checkMiss(room, { x: 445, y: 30 });
      checkMiss(room, { x: 495, y: 85 });
    });

    it('BOUNDARY preserves successful closed and gap-bridged results and the tolerance threshold', () => {
      const closed: Line[] = [...room];
      closed[1] = [495, 30, 495, 90];
      const below = click(name, room, inside, 8.99).result;
      expect(below.docPatch).toBeUndefined();
      expect(below.pushUndo).toBeFalsy();
      for (const tolerance of [0, 9]) {
        const { doc, result } = click(name, tolerance ? room : closed, inside, tolerance);
        expect(result.pushUndo).toBe(true);
        expect(result.logs![0].includes('gap-bridged')).toBe(tolerance > 0);
        const after = result.docPatch!(doc);
        expect(after.entities).toHaveLength(5);
        expect(after.entities[4]).toMatchObject({ type: 'polyline', closed: true });
        expect(result.outcome).toEqual({ cmd: 'BOUNDARY', summary: result.logs![0], changedIds: [after.entities[4].id] });
        expect(after.settings.hatchGapTolerance).toBe(tolerance);
      }
    });
  });
}
