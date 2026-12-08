import type { CadDocument, CadEntity, ParametricConstraint } from '../core/types';
import { autoConstrainEntities } from './solver';
import { filterIndependentConstraints } from './dofAnalyzer';

export interface MinimalAutoConstrainPlan {
  /** Non-redundant candidates in apply order. */
  candidates: ParametricConstraint[];
  /** Raw candidates found before removing implied/unrelated ones. */
  rawCount: number;
  /** Circles/arcs in the target set that end up with no positional relation to other geometry. */
  floatingRoundIds: string[];
}

const KIND_ORDER: Record<string, number> = {
  coincident: 0,
  horizontal: 1,
  vertical: 2,
  concentric: 3,
  parallel: 4,
  perpendicular: 5,
  equal: 6,
};

const isRound = (e: CadEntity | undefined) => e?.type === 'circle' || e?.type === 'arc';

/**
 * AUTOCONSTRAINT without noise: one shared code path for the Ribbon button and the command line.
 * 1. Detect candidates (`autoConstrainEntities`).
 * 2. Only relate edges (parallel / perpendicular / equal length) inside the same connected outline — two separate
 *    parts that happen to be parallel should not become linked.
 * 3. Apply in a stable, intuitive order (corners first, then H/V, then relations) and drop every candidate that is
 *    implied by the existing + earlier ones (e.g. a rectangle gets 4 corners + 2 H + 2 V, not also ⊥ ∥ =).
 */
export function planMinimalAutoConstraints(doc: CadDocument, entityIds: readonly string[]): MinimalAutoConstrainPlan {
  const raw = autoConstrainEntities(doc, entityIds);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const base = doc.constraints ?? [];

  // Union-find over outlines connected by (existing or proposed) coincident corners
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const union = (a: string, b: string) => {
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const c of [...base, ...raw]) {
    if (c.kind !== 'coincident' && c.kind !== 'collinear' && c.kind !== 'tangent' && c.kind !== 'smooth') continue;
    if (c.entityIds.length >= 2) union(c.entityIds[0], c.entityIds[1]);
  }
  const sameOutline = (a: string, b: string) => {
    if (!parent.has(a) || !parent.has(b)) return false;
    return find(a) === find(b);
  };

  const filtered = raw.filter((c) => {
    if (c.entityIds.length < 2) return true;
    const [a, b] = c.entityIds;
    if (c.kind === 'parallel' || c.kind === 'perpendicular') return sameOutline(a, b);
    if (c.kind === 'equal') {
      // Equal circles (e.g. matching screw holes) are deliberate design intent; equal edges only within an outline.
      if (isRound(byId.get(a)) && isRound(byId.get(b))) return true;
      return sameOutline(a, b);
    }
    return true;
  });
  filtered.sort((x, y) => (KIND_ORDER[x.kind] ?? 9) - (KIND_ORDER[y.kind] ?? 9));
  const candidates = filterIndependentConstraints(doc, base, filtered);

  // Circles without any positional tie (only "equal" or nothing) — explain instead of guessing a dimension.
  const positional = new Set<string>();
  for (const c of [...base, ...candidates]) {
    if (c.kind === 'equal' || c.kind === 'radius' || c.kind === 'diameter') continue;
    if (c.entityIds.length >= 2 || c.kind === 'fix') for (const id of c.entityIds) positional.add(id);
  }
  const floatingRoundIds = entityIds.filter((id) => isRound(byId.get(id)) && !positional.has(id));
  return { candidates, rawCount: raw.length, floatingRoundIds };
}
