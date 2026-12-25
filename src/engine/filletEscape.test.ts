// bank-f-049 #5 (Esc after the first pick only undoes that pick) and the one-corner polyline geometry behind #1.
import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import type { CadDocument, PolylineEntity } from '@core/types';
import type { PolylineVertex } from '@geom/index';
import { chamferPolylineCorner, filletPolylineCorner } from '@geom/index';
import { escapeFirstPick, handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from './commandRunner';

function rectDoc(): CadDocument {
  const doc = createBlankDocument();
  doc.entities = [{
    ...makeBaseProps(doc), id: 'rect', type: 'polyline', closed: true,
    vertices: [{ x: 0, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 100 }, { x: 0, y: 100 }],
  } as PolylineEntity];
  return doc;
}
const BOTTOM = { x: 75, y: 0 };
const withRadius = (doc: CadDocument, r: number) => ({ ...doc, settings: { ...doc.settings, filletRadius: r } });

describe('bank-f-049 #5: Esc after the first pick only undoes that pick', () => {
  it('returns FILLET to its first pick with the radius kept, and a hint to press Esc again', () => {
    const doc = withRadius(rectDoc(), 12);
    const start = startCommand('FILLET', doc, new Set()).nextState!;
    expect(escapeFirstPick(start, doc)).toBeNull(); // nothing picked: Esc leaves FILLET as before
    const picked = handleCommandPoint(start, BOTTOM, doc, 0.5).nextState!;
    const back = escapeFirstPick(picked, doc)!;
    expect(back.name).toBe('FILLET');
    expect(back.step).toBe(0);
    expect(back.entityIds).toEqual([]);
    expect(back.prompt).toBe('FILLET (R=12) Select first line, arc, or circle [Radius/Polyline/R=0]:');
    expect(back.notice).toBe('FILLET: First pick cleared. Press Esc again to leave FILLET.');
    expect(escapeFirstPick(back, doc)).toBeNull(); // the second Esc leaves the tool
  });

  it('leaves a typed option (Radius) with one Esc, as before', () => {
    const doc = withRadius(rectDoc(), 12);
    const start = startCommand('FILLET', doc, new Set()).nextState!;
    const picked = handleCommandPoint(start, BOTTOM, doc, 0.5).nextState!;
    const radius = handleCommandInput(picked, 'R', doc, null, 0.5).nextState!;
    expect(escapeFirstPick(radius, doc)).toBeNull();
  });

  it('works the same in CHAMFER', () => {
    const doc = rectDoc();
    const start = startCommand('CHAMFER', doc, new Set()).nextState!;
    const picked = handleCommandPoint(start, BOTTOM, doc, 0.5).nextState!;
    const back = escapeFirstPick(picked, doc) as ActiveCommandState;
    expect(back.step).toBe(0);
    expect(back.prompt).toMatch(/^CHAMFER \(D1=.*\) Select first line or \[Distance\]:$/);
    expect(back.notice).toBe('CHAMFER: First pick cleared. Press Esc again to leave CHAMFER.');
  });
});

describe('one polyline corner (geometry)', () => {
  const open: PolylineVertex[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }];
  it('rounds the inner corner of an open polyline and refuses its ends and arcs', () => {
    const r = filletPolylineCorner(open, false, 0, 1, 10);
    expect(typeof r).toBe('object');
    expect((r as { vertices: PolylineVertex[] }).vertices).toHaveLength(4);
    expect(filletPolylineCorner([...open, { x: 0, y: 80 }], false, 0, 2, 10)).toBe('not-corner');
    expect(filletPolylineCorner([{ x: 0, y: 0, bulge: 0.5 }, ...open.slice(1)], false, 0, 1, 10)).toBe('arc-edge');
    expect(filletPolylineCorner([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }], false, 0, 1, 10)).toBe('not-corner');
  });
  it('chamfers along the first edge with D1 whichever way round the polyline runs', () => {
    const a = chamferPolylineCorner(open, false, 0, 1, 10, 30) as { vertices: PolylineVertex[] };
    expect(a.vertices.slice(1, 3)).toEqual([{ x: 90, y: 0, bulge: 0 }, { x: 100, y: 30, bulge: 0 }]);
    const b = chamferPolylineCorner(open, false, 1, 0, 10, 30) as { vertices: PolylineVertex[] };
    expect(b.vertices.slice(1, 3)).toEqual([{ x: 70, y: 0, bulge: 0 }, { x: 100, y: 10, bulge: 0 }]);
  });
});
