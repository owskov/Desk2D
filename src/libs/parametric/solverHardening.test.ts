import { describe, expect, it } from 'vitest';
import { expectGrowth } from '../../test-support/growth';
import {
  createBlankDocument,
  type ArcEntity,
  type CircleEntity,
  type EllipseEntity,
  type LineEntity,
  type ParametricConstraint,
} from '../core/types';
import { dist, pt } from '../geom/index';
import { analyzeParametricDof, solveConstraintsSafe } from './dofAnalyzer';
import { solveConstraints } from './solver';

const base = {
  layer: '0',
  color: 'BYLAYER',
  linetype: 'BYLAYER' as const,
  lineweight: -1,
  ltscale: 1,
};

function makeLine(id: string, x1: number, y1: number, x2: number, y2: number): LineEntity {
  return { ...base, id, type: 'line', p1: pt(x1, y1), p2: pt(x2, y2) };
}

describe('Parametric solver & Jacobian DOF hardening', () => {
  it('solves concentric & distance constraints involving ellipse centers and rolls back exploding ellipses safely', () => {
    const c: CircleEntity = { ...base, id: 'c1', type: 'circle', center: pt(10, 20), radius: 5 };
    const el: EllipseEntity = {
      ...base,
      id: 'e1',
      type: 'ellipse',
      center: pt(40, 50),
      rx: 12,
      ry: 6,
      rotation: 0.3,
    };
    const res = solveConstraints({
      ...createBlankDocument(),
      entities: [c, el],
      constraints: [
        { id: 'f1', category: 'geometric', kind: 'fix', entityIds: ['c1'] },
        { id: 'con1', category: 'geometric', kind: 'concentric', entityIds: ['c1', 'e1'] },
      ],
    });
    expect(res.converged).toBe(true);
    const solvedEl = res.doc.entities.find((e) => e.id === 'e1') as EllipseEntity;
    expect(dist(solvedEl.center, c.center)).toBeLessThan(1e-6);
    expect(solvedEl.rx).toBe(12);
    expect(solvedEl.ry).toBe(6);

    // Distance between fixed circle center and ellipse center
    const resDist = solveConstraints({
      ...createBlankDocument(),
      entities: [c, el],
      constraints: [
        { id: 'f1', category: 'geometric', kind: 'fix', entityIds: ['c1'] },
        { id: 'd1', category: 'dimensional', kind: 'distance', entityIds: ['c1', 'e1'], targetValue: 25 },
      ],
    });
    expect(resDist.converged).toBe(true);
    const movedEl = resDist.doc.entities.find((e) => e.id === 'e1') as EllipseEntity;
    expect(dist(movedEl.center, c.center)).toBeCloseTo(25, 5);

    // solveConstraintsSafe must detect displacement explosion on ellipse (maxDisplacement = 10)
    const safeRes = solveConstraintsSafe(
      {
        ...createBlankDocument(),
        entities: [c, el],
        constraints: [
          { id: 'f1', category: 'geometric', kind: 'fix', entityIds: ['c1'] },
          { id: 'con1', category: 'geometric', kind: 'concentric', entityIds: ['c1', 'e1'] },
        ],
      },
      { maxDisplacement: 10 },
    );
    expect(safeRes.rolledBack).toBe(true);
    const rolledEl = safeRes.doc.entities.find((e) => e.id === 'e1') as EllipseEntity;
    expect(dist(rolledEl.center, el.center)).toBe(0);
  });

  it('detects transitively redundant constraints via connected-component Jacobian rank', () => {
    const l1 = makeLine('l1', 0, 0, 10, 0);
    const l2 = makeLine('l2', 0, 5, 10, 5);
    const l3 = makeLine('l3', 0, 10, 10, 10);
    const constraints: ParametricConstraint[] = [
      { id: 'p12', category: 'geometric', kind: 'parallel', entityIds: ['l1', 'l2'] },
      { id: 'p23', category: 'geometric', kind: 'parallel', entityIds: ['l2', 'l3'] },
      { id: 'p13', category: 'geometric', kind: 'parallel', entityIds: ['l1', 'l3'] },
    ];
    const doc = { ...createBlankDocument(), entities: [l1, l2, l3], constraints };
    const analysis = analyzeParametricDof(doc);
    expect(analysis.jacobianRank).toBe(2);
    expect(analysis.redundantConstraintIds).toContain('p13');
    expect(analysis.conflictingConstraintIds).toEqual([]);
  });

  it('does not falsely flag singular-configuration constraints (distance=10 + horizontalDist=10) as redundant', () => {
    const l1 = makeLine('l1', 0, 0, 10, 0);
    const doc = {
      ...createBlankDocument(),
      entities: [l1],
      constraints: [
        { id: 'd1', category: 'dimensional' as const, kind: 'distance' as const, entityIds: ['l1'], targetValue: 10 },
        { id: 'hd1', category: 'dimensional' as const, kind: 'horizontalDist' as const, entityIds: ['l1'], targetValue: 10 },
      ],
    };
    const analysis = analyzeParametricDof(doc);
    expect(analysis.redundantConstraintIds).not.toContain('hd1');
    expect(analysis.conflictingConstraintIds).toEqual([]);
  });

  it('uses arc center (index 2) consistently with solver.ts when pointIndices are omitted', () => {
    const arc: ArcEntity = {
      ...base,
      id: 'a1',
      type: 'arc',
      center: pt(10, 20),
      radius: 5,
      startAngle: 0,
      endAngle: Math.PI / 2,
      clockwise: false,
    };
    const c: CircleEntity = { ...base, id: 'c1', type: 'circle', center: pt(10, 20), radius: 8 };
    const doc = {
      ...createBlankDocument(),
      entities: [arc, c],
      constraints: [
        { id: 'co1', category: 'geometric' as const, kind: 'coincident' as const, entityIds: ['a1', 'c1'] },
        { id: 'con1', category: 'geometric' as const, kind: 'concentric' as const, entityIds: ['a1', 'c1'] },
      ],
    };
    const analysis = analyzeParametricDof(doc);
    // Both coincident (defaulting arc to center index 2) and concentric constrain the same 2 center DOF
    expect(analysis.jacobianRank).toBe(2);
    expect(analysis.redundantConstraintIds).toContain('con1');
  });

  it('handles 200 small components with full Jacobian analysis and falls back cleanly on oversized single components', () => {
    // 1. n small independent 1-line sketches + 1 redundant parallel triangle -> full Jacobian catches redundancy fast
    const sketches = (n: number) => {
      const entities: LineEntity[] = [];
      const constraints: ParametricConstraint[] = [];
      for (let i = 0; i < n; i++) {
        const id = `L${i}`;
        entities.push(makeLine(id, i * 10, 0, i * 10 + 8, 0));
        constraints.push({ id: `H${i}`, category: 'geometric', kind: 'horizontal', entityIds: [id] });
      }
      entities.push(makeLine('TA', 0, 50, 10, 50), makeLine('TB', 0, 60, 10, 60), makeLine('TC', 0, 70, 10, 70));
      constraints.push(
        { id: 'TP1', category: 'geometric', kind: 'parallel', entityIds: ['TA', 'TB'] },
        { id: 'TP2', category: 'geometric', kind: 'parallel', entityIds: ['TB', 'TC'] },
        { id: 'TP3', category: 'geometric', kind: 'parallel', entityIds: ['TA', 'TC'] },
      );
      return { ...createBlankDocument(), entities, constraints };
    };
    const checkAnalysis = (analysis: ReturnType<typeof analyzeParametricDof>) => {
      expect(analysis.analysisMode).toBe('full-jacobian');
      expect(analysis.skippedComponentCount).toBe(0);
      expect(analysis.redundantConstraintIds).toContain('TP3');
    };
    checkAnalysis(analyzeParametricDof(sketches(200)));
    // One Jacobian per component grows linearly with the components; one Jacobian over all of them would grow with
    // the cube of the variables (#203: a ratio, not a time limit). Sizes are components (50 and 200).
    expectGrowth({
      label: 'DOF analysis over many small components',
      sizes: [50, 200],
      prepare: sketches,
      measure: (doc) => analyzeParametricDof(doc),
      check: checkAnalysis,
    });

    // 2. Single oversized connected chain (80 lines = 320 vars > MAX_COMPONENT_JACOBIAN_VARS=256) -> structural fallback
    const bigEnts: LineEntity[] = [];
    const bigCons: ParametricConstraint[] = [];
    for (let i = 0; i < 80; i++) {
      bigEnts.push(makeLine(`C${i}`, i * 10, 0, (i + 1) * 10, 0));
      if (i > 0) {
        bigCons.push({
          id: `CO${i}`,
          category: 'geometric',
          kind: 'coincident',
          entityIds: [`C${i - 1}`, `C${i}`],
          pointIndices: [1, 0],
        });
      }
    }
    const bigAnalysis = analyzeParametricDof({ ...createBlankDocument(), entities: bigEnts, constraints: bigCons });
    expect(bigAnalysis.analysisMode).toBe('structural-fallback');
    expect(bigAnalysis.skippedComponentCount).toBe(1);
    expect(bigAnalysis.jacobianRank).toBeUndefined();
    expect(bigAnalysis.summary).toMatch(/structural fallback/i);
  });

  it('keeps DOF analysis scale-invariant at 10,000 mm origin scale and 1e-2 UTM scale', () => {
    // Opus P1-2 Probe 1: 10 m line in mm (10,000) with 5 um tilt, distance=10000 and horizontalDist=8000 -> MUST solve cleanly!
    const lBig = makeLine('lbig', 0, 0, 10_000, 0.005);
    const bigDoc = {
      ...createBlankDocument(),
      entities: [lBig],
      constraints: [
        { id: 'd_big', category: 'dimensional' as const, kind: 'distance' as const, entityIds: ['lbig'], targetValue: 10_000 },
        { id: 'h_big', category: 'dimensional' as const, kind: 'horizontalDist' as const, entityIds: ['lbig'], targetValue: 8_000 },
      ],
    };
    const bigSafe = solveConstraintsSafe(bigDoc);
    expect(bigSafe.rolledBack).toBe(false);
    expect(bigSafe.converged).toBe(true);
    const solvedLine = bigSafe.doc.entities[0] as LineEntity;
    expect(Math.abs(solvedLine.p2.x - solvedLine.p1.x)).toBeCloseTo(8000, 1);

    // Opus P1-2 Probe 2: 1e-2 scale sketch at UTM (500,000, 6,100,000)
    const ox = 500_000;
    const oy = 6_100_000;
    const utmDoc = {
      ...createBlankDocument(),
      entities: [
        makeLine('u1', ox, oy, ox + 1e-2, oy),
        makeLine('u2', ox, oy + 1e-2, ox + 1e-2, oy + 1e-2),
        makeLine('u3', ox, oy + 2e-2, ox + 1e-2, oy + 2e-2),
      ],
      constraints: [
        { id: 'up1', category: 'geometric' as const, kind: 'parallel' as const, entityIds: ['u1', 'u2'] },
        { id: 'up2', category: 'geometric' as const, kind: 'parallel' as const, entityIds: ['u2', 'u3'] },
        { id: 'up3', category: 'geometric' as const, kind: 'parallel' as const, entityIds: ['u1', 'u3'] },
      ],
    };
    const utmDof = analyzeParametricDof(utmDoc);
    expect(utmDof.redundantConstraintIds).toContain('up3');
    expect(utmDof.conflictingConstraintIds).toEqual([]);
  });

  it('solves valid consistent unsolved sketches containing redundant constraints without false rollback (Gemini P1-1)', () => {
    // Scenario A: Parameter edit R: 5 -> 10 on radius(c1)=R, equal(c1,c2), radius(c2)=R
    const c1: CircleEntity = { ...base, id: 'c1', type: 'circle', center: pt(0, 0), radius: 5 };
    const c2: CircleEntity = { ...base, id: 'c2', type: 'circle', center: pt(30, 0), radius: 5 };
    const paramDoc = {
      ...createBlankDocument(),
      entities: [c1, c2],
      parameters: [{ name: 'R', expression: '10', value: 10 }],
      constraints: [
        { id: 'r1', category: 'dimensional' as const, kind: 'radius' as const, entityIds: ['c1'], expression: 'R' },
        { id: 'eq12', category: 'geometric' as const, kind: 'equal' as const, entityIds: ['c1', 'c2'] },
        { id: 'r2', category: 'dimensional' as const, kind: 'radius' as const, entityIds: ['c2'], expression: 'R' },
      ],
    };
    const paramRes = solveConstraintsSafe(paramDoc);
    expect(paramRes.rolledBack).toBe(false);
    expect(paramRes.converged).toBe(true);
    expect((paramRes.doc.entities[0] as CircleEntity).radius).toBeCloseTo(10, 3);
    expect((paramRes.doc.entities[1] as CircleEntity).radius).toBeCloseTo(10, 3);

    // Scenario B: Unsolved 3-circle equal cycle starting at r=5, 5, 8
    const c3: CircleEntity = { ...base, id: 'c3', type: 'circle', center: pt(60, 0), radius: 8 };
    const cycleDoc = {
      ...createBlankDocument(),
      entities: [c1, c2, c3],
      constraints: [
        { id: 'e12', category: 'geometric' as const, kind: 'equal' as const, entityIds: ['c1', 'c2'] },
        { id: 'e23', category: 'geometric' as const, kind: 'equal' as const, entityIds: ['c2', 'c3'] },
        { id: 'e13', category: 'geometric' as const, kind: 'equal' as const, entityIds: ['c1', 'c3'] },
      ],
    };
    const cycleRes = solveConstraintsSafe(cycleDoc);
    expect(cycleRes.rolledBack).toBe(false);
    expect(cycleRes.converged).toBe(true);
    const rA = (cycleRes.doc.entities[0] as CircleEntity).radius;
    const rB = (cycleRes.doc.entities[1] as CircleEntity).radius;
    const rC = (cycleRes.doc.entities[2] as CircleEntity).radius;
    expect(rA).toBeCloseTo(rB, 3);
    expect(rB).toBeCloseTo(rC, 3);
  });

  it('reports contradictory constraints consistently regardless of constraint order (Opus R3 P2-1)', () => {
    const h1: ParametricConstraint = { id: 'h1', category: 'geometric', kind: 'horizontal', entityIds: ['l1'] };
    const hd: ParametricConstraint = { id: 'hd', category: 'dimensional', kind: 'horizontalDist', entityIds: ['l1'], targetValue: 10 };
    const dd: ParametricConstraint = { id: 'dd', category: 'dimensional', kind: 'distance', entityIds: ['l1'], targetValue: 12 };

    for (const order of [
      [h1, hd, dd],
      [dd, h1, hd],
      [h1, dd, hd],
      [hd, h1, dd],
      [hd, dd, h1],
      [dd, hd, h1],
    ]) {
      const doc = {
        ...createBlankDocument(),
        entities: [makeLine('l1', 0, 0, 10, 0)],
        constraints: order,
      };
      const res = solveConstraintsSafe(doc);
      expect(res.rolledBack).toBe(true);
      expect(res.converged).toBe(false);
      expect(res.dof.conflictingConstraintIds.length).toBeGreaterThan(0);
      expect(res.warning).toMatch(/contradict each other/i);
      expect(res.warning).not.toMatch(/con_|constraint_/);
    }
  });
});
