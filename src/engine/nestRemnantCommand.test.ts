import { describe, expect, it } from 'vitest';
import { CadDocument, createBlankDocument, createId, makeBaseProps, PolylineEntity } from '@core/index';
import { Point2D, pt } from '@geom/index';
import { NEST_REMNANT_PREVIEW_OFF_LOG, startNestRemnant } from './nestRemnantCommand';

function poly(doc: CadDocument, pts: Point2D[]): PolylineEntity {
  return { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: pts.map((p) => ({ ...p })) };
}

function fixture() {
  const doc = createBlankDocument();
  const remnant = poly(doc, [pt(0, 0), pt(300, 0), pt(300, 120), pt(140, 120), pt(140, 200), pt(0, 200)]);
  const part = poly(doc, [pt(400, 0), pt(440, 0), pt(440, 30), pt(400, 30)]);
  doc.entities.push(remnant, part);
  return { doc, remnant, part };
}

describe('NESTREMNANT command', () => {
  it('works with Preview off: it is a standard command since it graduated (typed command, noun-first or verb-first)', () => {
    const { doc, remnant, part } = fixture();
    const verb = startNestRemnant(doc, new Set(), false);
    expect(verb.nextState?.name).toBe('NESTREMNANT');
    expect(verb.logs).not.toEqual([NEST_REMNANT_PREVIEW_OFF_LOG]);
    const noun = startNestRemnant(doc, new Set([part.id, remnant.id]), false);
    expect(noun.openDialog).toBe('nesting');
    expect(noun.dialogTab).toBe(`remnant:${remnant.id}`);
  });

  it('verb-first with Preview on asks for the outline on the canvas', () => {
    const { doc } = fixture();
    const res = startNestRemnant(doc, new Set(), true);
    expect(res.openDialog).toBeUndefined();
    expect(res.nextState?.name).toBe('NESTREMNANT');
    expect(res.nextState?.mode).toBe('PICKOBJ');
    expect(res.logs?.[0]).toMatch(/Click the outline of the remnant/);
  });

  it('noun-first with Preview on opens the Studio on the largest selected outline', () => {
    const { doc, remnant, part } = fixture();
    const res = startNestRemnant(doc, new Set([part.id, remnant.id]), true);
    expect(res.nextState).toBeNull();
    expect(res.openDialog).toBe('nesting');
    expect(res.dialogTab).toBe(`remnant:${remnant.id}`);
  });
});
