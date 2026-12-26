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

describe('dimension text, dimension line, arc, arrow, and jog win over geometry behind them', () => {
  it('Case 1: DIMLINEAR text and dimension line win over lines crossing behind them (while extension legs still yield)', () => {
    const lin: DimensionEntity = {
      ...base,
      id: 'D1',
      type: 'dimension',
      dimType: 'linear',
      linearDir: 'horizontal',
      p1: { x: 0, y: 0 },
      p2: { x: 100, y: 0 },
      textPos: { x: 50, y: 20 },
    };
    const doc = drawing([
      line('edge_left', 0, 0, 0, 20),
      line('interior_line', 0, 20, 100, 20), // runs right through text and dim line
      line('cross_line', 25, 0, 25, 40), // crosses dim line at (25, 20)
      lin,
    ]);
    const g = computeDimensionGeometry(lin, doc);
    expect(pickBestEntity(doc, g.textPoint, tol)?.id).toBe('D1');
    expect(pickBestEntity(doc, { x: g.textPoint.x + 3, y: g.textPoint.y }, tol)?.id).toBe('D1');
    expect(pickBestEntity(doc, { x: 25, y: 20 }, tol)?.id).toBe('D1');
    // Arrow tip at (0, 20) also belongs to the dimension
    expect(pickBestEntity(doc, { x: 0, y: 20 }, tol)?.id).toBe('D1');
    // Clicking along the extension leg away from the dim line still picks the underlying edge
    expect(pickBestEntity(doc, { x: 0, y: 10 }, tol)?.id).toBe('edge_left');
  });

  it('Case 2: DIMANGULAR text and arc win over a diagonal line behind them (while extension legs still yield)', () => {
    const ang: DimensionEntity = {
      ...base,
      id: 'ANG1',
      type: 'dimension',
      dimType: 'angular',
      p1: { x: 0, y: 0 },
      p2: { x: 80, y: 0 },
      p3: { x: 0, y: 80 },
      textPos: { x: 40, y: 40 },
    };
    const doc = drawing([
      line('leg1', 0, 0, 80, 0),
      line('leg2', 0, 0, 0, 80),
      line('diag_line', 0, 0, 80, 80),
      ang,
    ]);
    const g = computeDimensionGeometry(ang, doc);
    expect(pickBestEntity(doc, g.textPoint, tol)?.id).toBe('ANG1');
    const midA = (g.arc!.startAngle + g.arc!.endAngle) / 2;
    expect(pickBestEntity(doc, { x: g.arc!.radius * Math.cos(midA), y: g.arc!.radius * Math.sin(midA) }, tol)?.id).toBe('ANG1');
    // Leg away from the arc still picks leg1
    expect(pickBestEntity(doc, { x: 25, y: 0 }, tol)?.id).toBe('leg1');
  });

  it('Case 3: DIMRADIUS and moved external text/leader win over a centerline behind them (and jogged path wins)', () => {
    const rad: DimensionEntity = {
      ...base,
      id: 'RAD1',
      type: 'dimension',
      dimType: 'radius',
      p1: { x: 0, y: 0 },
      p2: { x: 30, y: 0 },
      textPos: { x: 65, y: 0 },
      diameterLeader: true,
    };
    const doc = drawing([
      { ...base, id: 'c1', type: 'circle', center: { x: 0, y: 0 }, radius: 30 },
      line('cl_horiz', -40, 0, 90, 0),
      rad,
    ]);
    expect(pickBestEntity(doc, { x: 65, y: 0 }, tol)?.id).toBe('RAD1'); // text moved outside circle
    expect(pickBestEntity(doc, { x: 45, y: 0 }, tol)?.id).toBe('RAD1'); // external leader
    expect(pickBestEntity(doc, { x: 15, y: 0 }, tol)?.id).toBe('RAD1'); // radius line

    // Jogged radius wins on jog path over line behind it
    const jog: DimensionEntity = {
      ...base,
      id: 'JOG1',
      type: 'dimension',
      dimType: 'jogged',
      p1: { x: 0, y: 0 },
      p2: { x: 40, y: 0 },
      jogPoint: { x: 10, y: 10 },
      textPos: { x: 25, y: 0 },
    };
    const jDoc = drawing([line('bg', 0, 10, 40, 10), jog]);
    expect(pickBestEntity(jDoc, { x: 15, y: 10 }, tol)?.id).toBe('JOG1');
  });

  it('works with rotated UCS, scaled dimStyle, dimension inside a block, and large drawings', () => {
    // 1. Rotated UCS linear dimension (30°)
    const rot = Math.PI / 6;
    const ux = Math.cos(rot), uy = Math.sin(rot);
    const nx = -uy, ny = ux;
    const p1 = { x: 0, y: 0 };
    const p2 = { x: 100 * ux, y: 100 * uy };
    const mid = { x: 50 * ux + 25 * nx, y: 50 * uy + 25 * ny };
    const rotDim: DimensionEntity = {
      ...base,
      id: 'ROT_D',
      type: 'dimension',
      dimType: 'linear',
      rotation: rot,
      p1,
      p2,
      textPos: mid,
    };
    const rotDoc = {
      ...drawing([
        line('rot_edge', 0, 0, 25 * nx, 25 * ny),
        line('rot_cross', mid.x - 20 * nx, mid.y - 20 * ny, mid.x + 20 * nx, mid.y + 20 * ny),
        rotDim,
      ]),
      ucs: { origin: { x: 0, y: 0 }, rotation: rot },
    };
    expect(pickBestEntity(rotDoc, mid, tol)?.id).toBe('ROT_D');
    expect(pickBestEntity(rotDoc, { x: 12 * nx, y: 12 * ny }, tol)?.id).toBe('rot_edge');

    // 2. Scaled dimStyle (scale = 10 -> textHeight = 25)
    const scaledDim: DimensionEntity = {
      ...base,
      id: 'SC_D',
      type: 'dimension',
      dimType: 'linear',
      linearDir: 'horizontal',
      p1: { x: 0, y: 0 },
      p2: { x: 400, y: 0 },
      textPos: { x: 200, y: 150 },
    };
    const scDoc: CadDocument = {
      ...drawing([line('sc_line', 0, 160, 400, 160), line('sc_leg', 0, 0, 0, 150), scaledDim]),
      dimStyle: { ...drawing([]).dimStyle, textHeight: 2.5, scale: 10 },
    };
    // (200, 160) is inside the scaled label box (150 ± 25) over sc_line -> dimension wins
    expect(pickBestEntity(scDoc, { x: 200, y: 160 }, 2)?.id).toBe('SC_D');
    // (0, 60) is on the extension leg over sc_leg -> line wins
    expect(pickBestEntity(scDoc, { x: 0, y: 60 }, 2)?.id).toBe('sc_leg');

    // 3. Dimension inside a block INSERT over a loose line picks the block on text/dimLine
    const blkDoc = drawing([
      line('loose_under', 0, 20, 100, 20),
      { ...base, id: 'blk_ins', type: 'insert', blockName: 'DIM_BLK', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
    ]);
    blkDoc.blocks.DIM_BLK = {
      name: 'DIM_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...base,
          id: 'blk_dim',
          type: 'dimension',
          dimType: 'linear',
          linearDir: 'horizontal',
          p1: { x: 0, y: 0 },
          p2: { x: 100, y: 0 },
          textPos: { x: 50, y: 20 },
        },
      ],
    };
    expect(pickBestEntity(blkDoc, { x: 50, y: 20 }, tol)?.id).toBe('blk_ins');

    // 4. Large drawing pick speed remains fast
    const many: CadEntity[] = [];
    for (let i = 0; i < 3000; i++) {
      const x = 1000 + (i % 100) * 15;
      const y = Math.floor(i / 100) * 15;
      many.push(line(`m_${i}`, x, y, x + 10, y));
    }
    many.push(line('bg_cross', 0, 20, 100, 20), {
      ...base,
      id: 'big_dim',
      type: 'dimension',
      dimType: 'linear',
      linearDir: 'horizontal',
      p1: { x: 0, y: 0 },
      p2: { x: 100, y: 0 },
      textPos: { x: 50, y: 20 },
    });
    const bigDoc = drawing(many);
    const t0 = performance.now();
    expect(pickBestEntity(bigDoc, { x: 50, y: 20 }, tol)?.id).toBe('big_dim');
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
