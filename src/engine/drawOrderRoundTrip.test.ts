import { expect, it } from 'vitest';
import { createBlankDocument, withTypedCommaMode, type CadDocument } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from '../libs/export/projectIO';
import { handleCommandInput, startCommand, type ActiveCommandState } from './commandRunner';

it('keeps a tapered polyline in front of an elliptical arc after reopening DXF and F2D', () => {
  let doc = createBlankDocument();
  function typeCommand(name: string, inputs: string[], selected: string[] = []) {
    let state: ActiveCommandState | null = startCommand(name, doc, new Set(selected)).nextState;
    for (const text of inputs) {
      const step = state!;
      const { result } = withTypedCommaMode('decimal', () => handleCommandInput(step, text, doc, null, 0));
      if (result.docPatch) {
        expect(result.pushUndo).toBe(true);
        doc = result.docPatch(doc);
      }
      state = result.nextState;
    }
    expect(state).toBeNull();
  }
  typeCommand('PLINE', ['0;0', 'W', '2,5', '2,5', '40;0', 'W', '6,5', '0', '55;0', '']);
  typeCommand('ELLIPSE', ['A', 'E', '0;0', '40;0', '8,5', '0', '90']);
  const before = doc;
  typeCommand('DRAWORDER', ['F'], [doc.entities[0].id]);
  expect(before.entities.map(e => e.type)).toEqual(['polyline', 'ellipse']);

  function check({ entities }: Pick<CadDocument, 'entities'>) {
    expect(entities).toHaveLength(2);
    expect(entities[0]).toMatchObject({
      type: 'ellipse', center: { x: 20, y: 0 }, rx: 20, ry: 8.5,
      startAngle: 0, endAngle: expect.closeTo(Math.PI / 2, 6),
    });
    expect(entities[1]).toMatchObject({
      type: 'polyline', closed: false, vertices: [
        { x: 0, y: 0, startWidth: 2.5, endWidth: 2.5 },
        { x: 40, y: 0, startWidth: 6.5, endWidth: 0 },
        { x: 55, y: 0 },
      ],
    });
  }
  check(doc);
  check(deserializeProject(serializeProject(doc)));
  check(parseDxf(writeDxf(doc)));
});
