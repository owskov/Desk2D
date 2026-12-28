import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import type { CadDocument, PolylineEntity } from '@core/types';
import { commandEscapeSummary, handleCommandInput, handleCommandPoint, startCommand, undoActiveCommand } from './commandRunner';

/** A closed 100×60 rectangle with four sharp corners. */
function rectDoc(radius: number): CadDocument {
  const doc = createBlankDocument();
  const rect: PolylineEntity = {
    ...makeBaseProps(doc),
    id: 'rect',
    type: 'polyline',
    closed: true,
    vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }],
  };
  doc.entities = [rect];
  return { ...doc, settings: { ...doc.settings, filletRadius: radius } };
}

describe('FILLET done line counts the corners rounded, not the steps', () => {
  it('a polyline FILLET that rounds four corners says »4 corners rounded«', () => {
    const doc = rectDoc(5);
    const start = startCommand('FILLET', doc, new Set()).nextState!;
    const poly = handleCommandInput(start, 'P', doc, null, 0.1).nextState!;
    const res = handleCommandPoint(poly, { x: 50, y: 0 }, doc, 0.1);
    expect(res.pushUndo).toBe(true);
    expect(commandEscapeSummary(res.nextState)).toBe('FILLET: Done (4 corners rounded).');
  });

  it('a second polyline adds its own corners, and an in-command undo takes them away again', () => {
    const doc = rectDoc(5);
    const start = startCommand('FILLET', doc, new Set()).nextState!;
    const poly = handleCommandInput(start, 'P', doc, null, 0.1).nextState!;
    const first = handleCommandPoint(poly, { x: 50, y: 0 }, doc, 0.1);
    const d1 = first.docPatch!(doc);
    // A triangle drawn next to it: three more corners.
    const tri: PolylineEntity = {
      ...makeBaseProps(d1),
      id: 'tri',
      type: 'polyline',
      closed: true,
      vertices: [{ x: 200, y: 0 }, { x: 300, y: 0 }, { x: 250, y: 80 }],
    };
    const d2 = { ...d1, entities: [...d1.entities, tri] };
    const again = handleCommandInput(first.nextState!, 'P', d2, null, 0.1).nextState!;
    const second = handleCommandPoint(again, { x: 250, y: 0 }, d2, 0.1);
    expect(commandEscapeSummary(second.nextState)).toBe('FILLET: Done (7 corners rounded).');
    const undone = undoActiveCommand(second.nextState!, second.docPatch!(d2), null, 0.1);
    expect(undone.undoRedo).toBe('undo');
    expect(commandEscapeSummary(undone.nextState)).toBe('FILLET: Done (4 corners rounded).');
  });
});
