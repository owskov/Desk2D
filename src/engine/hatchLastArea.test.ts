import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, resolveCommandName, type CadDocument, type CadEntity } from '@core/index';
import { hatchAreaOf, suggestHatchScale } from '@core/hatchSize';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from './commandRunner';

// skravering-maal-i-mm-01: HATCH remembers the hatch it made last, so HATCH › Settings can suggest a scale for that
// area. The hatch itself is made exactly as before (the settings' scale, no change by the suggestion).
function roomsDoc(): CadDocument {
  const doc = createBlankDocument('rooms', 'mm');
  const rect = (x: number, y: number, w: number, h: number): CadEntity => ({
    ...makeBaseProps(doc),
    type: 'polyline',
    closed: true,
    vertices: [
      { x, y, bulge: 0 },
      { x: x + w, y, bulge: 0 },
      { x: x + w, y: y + h, bulge: 0 },
      { x, y: y + h, bulge: 0 },
    ],
  });
  doc.entities = [rect(0, 0, 4000, 3000), rect(5000, 0, 2000, 1500)];
  return doc;
}

describe('HATCH remembers the hatch it made last (skravering-maal-i-mm-01)', () => {
  it('records each new hatch, keeps it through Settings, and makes the hatch with the scale as before', () => {
    let doc = roomsDoc();
    let state: ActiveCommandState = startCommand(resolveCommandName('HATCH')!, doc, new Set()).nextState!;
    expect(state.lastHatchId).toBeUndefined();

    const first = handleCommandPoint(state, { x: 2000, y: 1500 }, doc, 0);
    doc = first.docPatch!(doc);
    const hatch1 = doc.entities.find((e) => e.type === 'hatch')!;
    expect(hatch1.type === 'hatch' && hatch1.scale).toBe(doc.settings.hatchScale);
    expect(first.nextState!.lastHatchId).toBe(hatch1.id);
    expect(first.nextState!.name).toBe('HATCH');
    state = first.nextState!;

    const settings = handleCommandInput(state, 'S', doc, null, 0);
    expect(settings.openDialog).toBe('hatch');
    expect(settings.nextState!.lastHatchId).toBe(hatch1.id);

    // The area of that hatch gets a readable suggestion; the default scale 1 is 600 lines across 3 m.
    const area = hatchAreaOf(doc.entities.filter((e) => e.id === hatch1.id) as Array<Extract<CadEntity, { type: 'hatch' }>>)!;
    expect(area).toEqual({ w: 4000, h: 3000 });
    expect(suggestHatchScale(doc.settings.hatchPattern, area, doc.settings.hatchScale)).toBe(25);

    const second = handleCommandPoint(settings.nextState!, { x: 6000, y: 700 }, doc, 0);
    doc = second.docPatch!(doc);
    const hatch2 = doc.entities.filter((e) => e.type === 'hatch').find((e) => e.id !== hatch1.id)!;
    expect(second.nextState!.lastHatchId).toBe(hatch2.id);
  });
});
