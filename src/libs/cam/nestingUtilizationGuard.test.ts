import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type PolylineEntity } from '@core/index';
import { pt } from '@geom/index';
import { assertValidNestUtilization, nestParts2D } from './nestingEngine';

describe('A.4 · Utilization over 100% is stopped as an error, never shown', () => {
  it('accepts exact 100.00% utilization (e.g., exact grid fill at gap 0)', () => {
    expect(() =>
      assertValidNestUtilization([{ sheetIndex: 0, utilizationPct: 100 }], 100),
    ).not.toThrow();

    const doc = createBlankDocument('exact-100', 'mm');
    const r: PolylineEntity = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(100, 0), pt(100, 50), pt(0, 50)],
    };
    doc.entities.push(r);
    const res = nestParts2D(doc, [r.id], {
      sheetWidth: 200,
      sheetHeight: 100,
      spacing: 0,
      sheetMargin: 0,
      kerfAllowance: 0,
      allowedRotationsDeg: [0],
      quantities: { [r.id]: 4 },
      quality: 'fast',
    });
    expect(res.utilizationPct).toBe(100);
    expect(res.sheets[0].utilizationPct).toBe(100);
  });

  it('throws when overall utilization exceeds 100%', () => {
    expect(() =>
      assertValidNestUtilization([{ sheetIndex: 0, utilizationPct: 99.5 }], 100.01),
    ).toThrow(/100%/);
  });

  it('throws when any single sheet utilization exceeds 100% (even if overall average is below 100%)', () => {
    expect(() =>
      assertValidNestUtilization(
        [
          { sheetIndex: 0, utilizationPct: 114.56 },
          { sheetIndex: 1, utilizationPct: 20 },
        ],
        67.28,
      ),
    ).toThrow(/sheet 1.*114\.56%.*100%/i);
  });
});
