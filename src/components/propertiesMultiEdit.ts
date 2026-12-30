/**
 * Properties with several objects selected: the fields that make sense for all of them together (Radius of six holes,
 * Height of sixteen texts), their shared value, and one edit applied to every selected object as one Undo step.
 *
 * One selected object uses the same fields, so a value behaves the same whether one or many objects are selected.
 */
import { mapSpaceEntities } from '@core/spaceEntities';
import type { CadDocument, CadEntity, LineEntity, ParametricConstraint } from '@core/index';

/** Shown when the selected objects hold different values. */
export const VARIES = '*VARIES*' as const;
export type Shared<T> = T | typeof VARIES;

/** The group of objects that share editable size fields, or null when the selection mixes unrelated types. */
export type SharedKind = 'round' | 'text' | 'dimension' | 'insert' | 'polyline' | 'hatch' | 'leader';

const KIND_OF: Record<string, SharedKind> = {
  circle: 'round',
  arc: 'round',
  text: 'text',
  mtext: 'text',
  dimension: 'dimension',
  insert: 'insert',
  polyline: 'polyline',
  hatch: 'hatch',
  leader: 'leader',
};

export function sharedKindOf(types: Iterable<string>): SharedKind | null {
  let kind: SharedKind | null = null;
  for (const t of types) {
    const k = KIND_OF[t];
    if (!k || (kind && k !== kind)) return null;
    kind = k;
  }
  return kind;
}

const sameNumber = (a: number, b: number) => a === b || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** The value all `items` share, or VARIES. Numbers that differ only by floating-point noise count as the same. */
export function sharedValue<E, T>(items: readonly E[], get: (e: E) => T): Shared<T> | undefined {
  if (items.length === 0) return undefined;
  const first = get(items[0]);
  for (let i = 1; i < items.length; i++) {
    const v = get(items[i]);
    if (typeof v === 'number' && typeof first === 'number' ? !sameNumber(v, first) : v !== first) return VARIES;
  }
  return first;
}

/** A value equal to the stored one within floating-point noise (no change, no Undo step). */
export const unchangedNumber = sameNumber;

export type NumberRule = 'positive' | 'nonNegative' | 'nonZero' | 'any' | 'precision';

/** The English message key for a typed value the field does not accept, or null when it is valid. */
export function numberRuleError(rule: NumberRule, v: number): string | null {
  if (!Number.isFinite(v)) return '{field} must be a number.';
  switch (rule) {
    case 'positive':
      return v > 0 ? null : '{field} must be greater than 0.';
    case 'nonNegative':
      return v >= 0 ? null : '{field} cannot be negative.';
    case 'nonZero':
      return v !== 0 ? null : '{field} cannot be 0.';
    case 'precision':
      return Number.isInteger(v) && v >= 0 && v <= 8 ? null : 'Precision must be a whole number from 0 to 8.';
    default:
      return null;
  }
}

export interface MultiEditOptions {
  isLocked: (e: CadEntity) => boolean;
  /**
   * For size edits of circles and arcs: the new radius of the edited object. A radius or diameter rule with a plain
   * number then takes the new value (it would otherwise pull the object back); an object whose rule is set by a
   * variable or formula is left unchanged and counted as `driven`.
   */
  radiusOf?: (next: CadEntity) => number | undefined;
}

export interface MultiEditResult {
  /** The edited drawing, or null when nothing changed. */
  doc: CadDocument | null;
  changed: number;
  /** Already had the value. */
  unchanged: number;
  locked: number;
  driven: number;
  /** Changed objects whose radius / diameter constraint took the new value. */
  rulesUpdated: number;
  /** Ids of the objects that were changed. */
  changedIds: Set<string>;
}

const SIZE_RULES = new Set<ParametricConstraint['kind']>(['radius', 'diameter']);

/** A dimensional rule whose value is a variable or formula: changing the size here would break that link. */
function isDrivenRule(c: ParametricConstraint): boolean {
  const expr = c.expression?.trim() ?? '';
  if (expr) return !Number.isFinite(Number(expr));
  return Boolean(c.parameterName);
}

/**
 * Apply `patch` to every object in `ids` of the space the user works in. `patch` returns the same object when it
 * already has the value. Objects on locked layers are skipped. One new drawing (one Undo step) or null.
 */
export function applyMultiEdit(
  doc: CadDocument,
  ids: ReadonlySet<string>,
  patch: (e: CadEntity) => CadEntity,
  opts: MultiEditOptions,
): MultiEditResult {
  const result: MultiEditResult = { doc: null, changed: 0, unchanged: 0, locked: 0, driven: 0, rulesUpdated: 0, changedIds: new Set() };
  const next = new Map<string, CadEntity>();
  // Size rules per object, only looked up when the edit changes a radius and the drawing has rules.
  const rules = opts.radiusOf && (doc.constraints?.length ?? 0) > 0 ? doc.constraints! : null;
  let rulesById: Map<string, ParametricConstraint[]> | null = null;
  if (rules) {
    rulesById = new Map();
    for (const c of rules) {
      if (c.category !== 'dimensional' || !SIZE_RULES.has(c.kind) || c.entityIds.length !== 1) continue;
      const list = rulesById.get(c.entityIds[0]);
      if (list) list.push(c);
      else rulesById.set(c.entityIds[0], [c]);
    }
  }
  const ruleUpdates = new Map<string, ParametricConstraint>();
  const space = doc.activeSpace === 'model' ? doc.entities : (doc.layouts?.find((l) => l.id === doc.activeSpace)?.paperEntities ?? []);
  for (const e of space) {
    if (!ids.has(e.id)) continue;
    if (opts.isLocked(e)) {
      result.locked++;
      continue;
    }
    const n = patch(e);
    if (n === e) {
      result.unchanged++;
      continue;
    }
    const own = rulesById?.get(e.id);
    if (own) {
      const r = opts.radiusOf!(n);
      if (r !== undefined) {
        if (own.some(isDrivenRule)) {
          result.driven++;
          continue;
        }
        for (const c of own) {
          const value = Number((c.kind === 'diameter' ? r * 2 : r).toPrecision(12));
          ruleUpdates.set(c.id, { ...c, ...(c.expression?.trim() ? { expression: String(value) } : {}), targetValue: value });
        }
        result.rulesUpdated++;
      }
    }
    next.set(e.id, n);
    result.changed++;
    result.changedIds.add(e.id);
  }
  if (next.size === 0) return result;
  let out = mapSpaceEntities(doc, (e) => next.get(e.id) ?? e);
  if (ruleUpdates.size > 0) out = { ...out, constraints: out.constraints!.map((c) => ruleUpdates.get(c.id) ?? c) };
  result.doc = out;
  return result;
}

/**
 * After the commit: how many of the changed objects do not hold the new value (a constraint changed them back),
 * so the panel never reports a change that did not stick.
 */
export function countReverted(finalDoc: CadDocument, changedIds: ReadonlySet<string>, patch: (e: CadEntity) => CadEntity): number {
  let reverted = 0;
  const space = finalDoc.activeSpace === 'model' ? finalDoc.entities : (finalDoc.layouts?.find((l) => l.id === finalDoc.activeSpace)?.paperEntities ?? []);
  for (const e of space) if (changedIds.has(e.id) && patch(e) !== e) reverted++;
  return reverted;
}

/** Resize from the first point, preserving direction even for a vertical or reversed line. */
export function lineEndAtLength({ p1, p2 }: Pick<LineEntity, 'p1' | 'p2'>, length: number) {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const current = Math.hypot(dx, dy);
  if (!(current > 0 && length > 0 && Number.isFinite(length))) return null;
  if (length === current) return p2;
  const x = p1.x + (dx / current) * length;
  const y = p1.y + (dy / current) * length;
  return Number.isFinite(x) && Number.isFinite(y) && (x !== p1.x || y !== p1.y) ? { x, y } : null;
}
