/**
 * ROTATE and SCALE move bound objects as a whole. The rules that only depend on the shape (joins, parallel, equal,
 * angles …) still hold afterwards, but rules tied to the drawing's axes or to a size do not: without this step the
 * re-solve after the edit pulled the objects back toward the old rules and quietly distorted them (a rotated
 * rectangle came back unrotated and taller, a scaled one kept its old width).
 *
 * Only rules whose objects were all transformed are adapted; a rule that also touches an object that stayed in place
 * is left to the normal re-solve, as for MOVE.
 */
import type { CadDocument, ParametricConstraint } from '../core/types';
import { solveConstraints } from './solver';

const AXIS_SWAP: Partial<Record<ParametricConstraint['kind'], ParametricConstraint['kind']>> = {
  horizontal: 'vertical',
  vertical: 'horizontal',
  horizontalDist: 'verticalDist',
  verticalDist: 'horizontalDist',
};
const SIZE_KINDS = new Set<ParametricConstraint['kind']>(['distance', 'horizontalDist', 'verticalDist', 'radius', 'diameter']);
const HOLD_TOL = 1e-6;

/** True when `c` is already met by the geometry of `doc` (its residual only; nothing is moved). */
function holds(doc: CadDocument, c: ParametricConstraint): boolean {
  const res = solveConstraints({ ...doc, constraints: [c] }, 0, HOLD_TOL, { skipAssociativeSync: true });
  return res.converged;
}

const inside = (c: ParametricConstraint, ids: ReadonlySet<string>) => c.entityIds.length > 0 && c.entityIds.every((id) => ids.has(id));

export interface AdaptedRules {
  doc: CadDocument;
  /** Rules taken out because they no longer describe the transformed objects. */
  removed: number;
  /** Dimensions whose value was multiplied by the scale factor. */
  rescaled: number;
}

/**
 * After rotating the objects `ids` (already rotated in `doc`): keep Horizontal / Vertical rules (and horizontal /
 * vertical distances) that still hold, turn them into the other axis when a quarter turn made them fit it, and remove
 * the rest so the re-solve does not turn the objects back.
 */
export function adaptRulesToRotation(doc: CadDocument, ids: ReadonlySet<string>): AdaptedRules {
  const rules = doc.constraints ?? [];
  let removed = 0;
  let changed = false;
  const next: ParametricConstraint[] = [];
  for (const c of rules) {
    const swap = AXIS_SWAP[c.kind];
    if (!swap || !inside(c, ids) || holds(doc, c)) {
      next.push(c);
      continue;
    }
    changed = true;
    const swapped: ParametricConstraint = { ...c, kind: swap };
    if (holds(doc, swapped)) next.push(swapped);
    else removed++;
  }
  return { doc: changed ? { ...doc, constraints: next } : doc, removed, rescaled: 0 };
}

/** `value * factor` without binary noise such as 120.00000000000001. */
const scaled = (value: number, factor: number) => Number((value * factor).toPrecision(12));

/**
 * After scaling the objects `ids` by `factor` (already scaled in `doc`): multiply the lengths, distances, radii and
 * diameters that only measure those objects, so the rules keep the new size. A value from a variable or formula keeps
 * its link: `W` becomes `(W)*2`.
 */
export function adaptRulesToScale(doc: CadDocument, ids: ReadonlySet<string>, factor: number): AdaptedRules {
  const rules = doc.constraints ?? [];
  if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 1e-12) return { doc, removed: 0, rescaled: 0 };
  let rescaled = 0;
  const next = rules.map((c) => {
    if (c.category !== 'dimensional' || !SIZE_KINDS.has(c.kind) || !inside(c, ids) || holds(doc, c)) return c;
    const expr = c.expression?.trim() ?? '';
    const plain = expr !== '' && Number.isFinite(Number(expr));
    const updated: ParametricConstraint = { ...c };
    if (plain) {
      updated.expression = String(scaled(Number(expr), factor));
    } else if (expr) {
      updated.expression = `(${expr})*${factor}`;
    } else if (c.parameterName) {
      updated.expression = `(${c.parameterName})*${factor}`;
      delete updated.parameterName;
    }
    if (c.targetValue !== undefined && Number.isFinite(c.targetValue)) updated.targetValue = scaled(c.targetValue, factor);
    rescaled++;
    return updated;
  });
  return { doc: rescaled > 0 ? { ...doc, constraints: next } : doc, removed: 0, rescaled };
}

/** Arc point indices 0 / 1 (start / end) change places when MIRROR reverses the arc. */
function swapArcEnds(doc: CadDocument, c: ParametricConstraint): ParametricConstraint | null {
  if (!c.pointIndices?.length) return null;
  let changed = false;
  const pointIndices = c.pointIndices.map((i, k) => {
    const e = doc.entities.find((x) => x.id === c.entityIds[k]);
    if (e?.type !== 'arc' || (i !== 0 && i !== 1)) return i;
    changed = true;
    return 1 - i;
  });
  return changed ? { ...c, pointIndices } : null;
}

/**
 * MIRROR with "erase source" replaces the objects by mirrored copies (`newIds`: old id → copy id, copies already in
 * `doc`, originals gone). The rules of the originals move to the copies when they still hold there; the rest — and
 * rules that also bound an object that was not mirrored — are removed and counted, instead of vanishing unnoticed.
 */
export function adaptRulesToMirror(doc: CadDocument, newIds: ReadonlyMap<string, string>): AdaptedRules {
  const rules = doc.constraints ?? [];
  if (newIds.size === 0 || !rules.some((c) => c.entityIds.some((id) => newIds.has(id)))) return { doc, removed: 0, rescaled: 0 };
  let removed = 0;
  const next: ParametricConstraint[] = [];
  for (const c of rules) {
    if (!c.entityIds.some((id) => newIds.has(id))) {
      next.push(c);
      continue;
    }
    if (!c.entityIds.every((id) => newIds.has(id))) {
      removed++;
      continue;
    }
    const moved: ParametricConstraint = {
      ...c,
      entityIds: c.entityIds.map((id) => newIds.get(id)!),
      ...(c.dimensionId && newIds.has(c.dimensionId) ? { dimensionId: newIds.get(c.dimensionId) } : {}),
    };
    const swapped = swapArcEnds(doc, moved);
    // A mirror line at 45° turns Horizontal into Vertical (and back).
    const axis = AXIS_SWAP[moved.kind] ? { ...moved, kind: AXIS_SWAP[moved.kind]! } : null;
    const kept = [moved, swapped, axis].find((x): x is ParametricConstraint => Boolean(x) && holds(doc, x!));
    if (kept) next.push(kept);
    else removed++;
  }
  return { doc: { ...doc, constraints: next }, removed, rescaled: 0 };
}
