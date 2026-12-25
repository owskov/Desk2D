// vinkel-broek-og-valg-01 (K2): a click on a line that a dimension's extension line runs along selects the line.
// The dimension is still picked on its arc, arrows, text and on extension lines with nothing under them.
import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry,
  createBlankDocument,
  entityMatchesBox,
  pickBestEntity,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
} from './index';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true } as const;
const line = (id: string, x1: number, y1: number, x2: number, y2: number): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;

const N_END = { x: 30, y: 60 + 30 * Math.sqrt(3) }; // 30,111.962: 60° from the vertex, 60 long
const angular = (id = 'A'): DimensionEntity =>
  ({
    ...base,
    id,
    type: 'dimension',
    dimType: 'angular',
    p1: { x: 0, y: 60 },
    p2: { x: 60, y: 60 },
    p3: N_END,
    // Arc at radius 50 inside the 60° sector.
    textPos: { x: 50 * Math.cos(Math.PI / 6), y: 60 + 50 * Math.sin(Math.PI / 6) },
  }) as DimensionEntity;

function drawing(entities: CadEntity[]): CadDocument {
  const doc = createBlankDocument('Drawing1', 'mm');
  // Small lettering, so a label box does not cover the strokes these tests click on.
  return { ...doc, dimStyle: { ...doc.dimStyle, textHeight: 2.5 }, entities };
}

/** M and N first, the dimension on top: the order the finder used (K2). */
const withLines = () => drawing([line('M', 0, 60, 60, 60), line('N', 0, 60, N_END.x, N_END.y), angular()]);
const onN = (r: number, off = 0) => ({ x: r * Math.cos(Math.PI / 3) - off * Math.sin(Math.PI / 3), y: 60 + r * Math.sin(Math.PI / 3) + off * Math.cos(Math.PI / 3) });
const tol = 1;

describe('angular dimension on two lines (K2)', () => {
  it('a click on a leg inside the arc selects the line, on or just beside it', () => {
    const doc = withLines();
    for (const r of [20, 40]) {
      expect(pickBestEntity(doc, { x: r, y: 60 }, tol)?.id).toBe('M');
      expect(pickBestEntity(doc, { x: r, y: 60.4 }, tol)?.id).toBe('M');
      expect(pickBestEntity(doc, onN(r), tol)?.id).toBe('N');
      expect(pickBestEntity(doc, onN(r, -0.3), tol)?.id).toBe('N');
    }
  });

  it('a click on a leg outside the arc still selects the line', () => {
    const doc = withLines();
    for (const r of [55, 58]) {
      expect(pickBestEntity(doc, { x: r, y: 60 }, tol)?.id).toBe('M');
      expect(pickBestEntity(doc, onN(r), tol)?.id).toBe('N');
    }
  });

  it('the arc, its ends at the arrows and the text select the dimension', () => {
    const doc = withLines();
    const g = computeDimensionGeometry(doc.entities[2] as DimensionEntity, doc);
    const mid = (g.arc!.startAngle + g.arc!.endAngle) / 2;
    expect(pickBestEntity(doc, { x: 50 * Math.cos(mid), y: 60 + 50 * Math.sin(mid) }, tol)?.id).toBe('A');
    // Just inside each arrow, on the arc.
    for (const a of [g.arc!.startAngle + 0.03, g.arc!.endAngle - 0.03]) {
      expect(pickBestEntity(doc, { x: 50 * Math.cos(a), y: 60 + 50 * Math.sin(a) }, tol)?.id).toBe('A');
    }
    expect(pickBestEntity(doc, g.textPoint, tol)?.id).toBe('A');
  });

  it('is the same when the lines are drawn after the dimension', () => {
    const doc = drawing([angular(), line('M', 0, 60, 60, 60), line('N', 0, 60, N_END.x, N_END.y)]);
    expect(pickBestEntity(doc, { x: 20, y: 60 }, tol)?.id).toBe('M');
    expect(pickBestEntity(doc, onN(40), tol)?.id).toBe('N');
  });

  it('a visible extension line with no line under it selects the dimension', () => {
    // The same dimension without the lines: its legs are the only strokes there.
    const doc = drawing([angular()]);
    expect(pickBestEntity(doc, { x: 20, y: 60 }, tol)?.id).toBe('A');
    expect(pickBestEntity(doc, onN(40), tol)?.id).toBe('A');
    // Short lines: the extension line beyond their end is visible and picks the dimension.
    const short = drawing([line('M', 0, 60, 30, 60), line('N', 0, 60, 15, 60 + 15 * Math.sqrt(3)), angular()]);
    expect(pickBestEntity(short, { x: 20, y: 60 }, tol)?.id).toBe('M');
    expect(pickBestEntity(short, { x: 40, y: 60 }, tol)?.id).toBe('A');
  });

  it('a window or crossing around the dimension still takes it, and a crossing over a leg takes both', () => {
    const doc = withLines();
    const dim = doc.entities[2];
    expect(entityMatchesBox(dim, { minX: -5, minY: 50, maxX: 70, maxY: 120 }, false, doc)).toBe(true);
    expect(entityMatchesBox(dim, { minX: 15, minY: 58, maxX: 25, maxY: 62 }, true, doc)).toBe(true);
    expect(entityMatchesBox(doc.entities[0], { minX: 15, minY: 58, maxX: 25, maxY: 62 }, true, doc)).toBe(true);
  });
});

describe('other dimension types along drawn geometry', () => {
  it('a linear dimension whose extension lines run along the edges of a part: the edge is selected', () => {
    // A 40 × 20 plate; the width is dimensioned from the top corners with the dimension line below the plate,
    // so both extension lines run down along the vertical edges.
    const lin = {
      ...base, id: 'D', type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
      p1: { x: 0, y: 20 }, p2: { x: 40, y: 20 }, textPos: { x: 20, y: -10 },
    } as DimensionEntity;
    const doc = drawing([line('L', 0, 0, 0, 20), line('R', 40, 0, 40, 20), line('B', 0, 0, 40, 0), line('T', 0, 20, 40, 20), lin]);
    expect(pickBestEntity(doc, { x: 0, y: 10 }, tol)?.id).toBe('L');
    expect(pickBestEntity(doc, { x: 40.2, y: 5 }, tol)?.id).toBe('R');
    // Below the plate the extension line is visible on its own and selects the dimension, as does its line.
    expect(pickBestEntity(doc, { x: 0, y: -6 }, tol)?.id).toBe('D');
    expect(pickBestEntity(doc, { x: 30, y: -10 }, tol)?.id).toBe('D');
  });

  it('the straight chord between the ends of an angular arc is never drawn and selects nothing', () => {
    const doc = drawing([angular()]);
    const g = computeDimensionGeometry(doc.entities[0] as DimensionEntity, doc);
    for (const t of [0.1, 0.5, 0.9]) {
      const onChord = { x: g.dimLineStart.x + (g.dimLineEnd.x - g.dimLineStart.x) * t, y: g.dimLineStart.y + (g.dimLineEnd.y - g.dimLineStart.y) * t };
      expect(pickBestEntity(doc, onChord, tol)).toBeNull();
    }
  });

  it('a jogged radius is picked on its drawn jog path, not on a straight line from the jog point to the rim', () => {
    const jog = {
      ...base, id: 'J', type: 'dimension', dimType: 'jogged',
      p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 }, jogPoint: { x: 10, y: 10 }, textPos: { x: 25, y: 0 },
    } as DimensionEntity;
    const doc = drawing([jog]);
    const g = computeDimensionGeometry(jog, doc);
    expect(g.jogPath?.length).toBeGreaterThan(2);
    expect(pickBestEntity(doc, { x: 17.5, y: 7.5 }, tol)).toBeNull();
    expect(pickBestEntity(doc, { x: 15, y: 10 }, tol)?.id).toBe('J');
    expect(pickBestEntity(doc, { x: 35, y: 0.2 }, tol)?.id).toBe('J');
  });

  it('an arc length dimension next to its arc keeps the arc and the dimension apart', () => {
    const arc = { ...base, id: 'C', type: 'arc', center: { x: 0, y: 0 }, radius: 30, startAngle: 0, endAngle: Math.PI / 2 } as CadEntity;
    const dim = {
      ...base, id: 'D', type: 'dimension', dimType: 'arcLength',
      p1: { x: 0, y: 0 }, p2: { x: 30, y: 0 }, p3: { x: 0, y: 30 }, textPos: { x: 30, y: 30 },
    } as DimensionEntity;
    const doc = drawing([arc, dim]);
    expect(pickBestEntity(doc, { x: 30 * Math.SQRT1_2, y: 30 * Math.SQRT1_2 }, tol)?.id).toBe('C');
    const g = computeDimensionGeometry(dim, doc);
    expect(pickBestEntity(doc, { x: g.arc!.radius * Math.SQRT1_2, y: g.arc!.radius * Math.SQRT1_2 }, tol)?.id).toBe('D');
  });
});
