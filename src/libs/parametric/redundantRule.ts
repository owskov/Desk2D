/**
 * "Already determined by existing constraints" with the details a user needs to see that a pick went wrong
 * (greb-paa-bundet-01): which hole or edge the rule was for, and which holes are still not bound to the outline.
 */
import type { CadDocument, CadEntity, ParametricConstraint } from '../core/types';
import type { AppLanguage } from '../core/i18n';
import { isEntityVisible } from '../core/colors';
import { analyzeParametricDof } from './dofAnalyzer';
import { boundFigureOf, holdsClosedOutline } from './figureOrigin';
import { constraintKindName, describeEntity, paramLang, paramMsg } from './parametricText';
import { extractConstraintComponent, resolveSingleConstraintPointPair } from './solver';

export interface RedundantRuleFeedback {
  message: string;
  /** Objects to highlight: the object the rule was for, then the holes that are still free. */
  highlightIds: string[];
  /** The holes that are not bound to the outline yet. */
  unboundHoleIds: string[];
}

const fmt = (v: number, prec: number) => String(Number(v.toFixed(Math.max(0, Math.min(8, prec)))));

/** The object (or edge) a rule is about: the hole of an outline–hole rule, the measured edge of a length rule. */
function ruleTarget(doc: CadDocument, c: ParametricConstraint, lang: AppLanguage): { id: string; text: string } | null {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const ents = c.entityIds.map((id) => byId.get(id)).filter((e): e is CadEntity => Boolean(e));
  if (!ents.length) return null;
  const prec = doc.settings.precision ?? 2;
  // A hole (circle, arc) next to an outline is what the user picked the rule for.
  const round = ents.find((e) => e.type === 'circle' || e.type === 'arc');
  if (round && ents.length > 1) return { id: round.id, text: describeEntity(round, lang, prec) };
  const e = ents[0];
  if (ents.length === 1 && e.type === 'polyline' && c.pointIndices?.length === 2) {
    const pair = resolveSingleConstraintPointPair(e, c.pointIndices[0], c.pointIndices[1]);
    const a = pair && e.vertices[pair[0]];
    const b = pair && e.vertices[pair[1]];
    if (a && b) {
      return {
        id: e.id,
        text: paramMsg('edgeBetween', { a: `(${fmt(a.x, prec)}, ${fmt(a.y, prec)})`, b: `(${fmt(b.x, prec)}, ${fmt(b.y, prec)})` }, lang),
      };
    }
  }
  const last = ents[ents.length - 1];
  return { id: last.id, text: describeEntity(last, lang, prec) };
}

/**
 * The holes (circles inside the outline's extent) whose position is not bound to the outline of `outlineId`: with
 * the outline held, their centre could still move. Empty when `outlineId` is not part of a closed outline.
 */
export function unboundHoles(doc: CadDocument, outlineId: string): CadEntity[] {
  const outlineEnt = doc.entities.find((e) => e.id === outlineId);
  if (!outlineEnt) return [];
  const figure = boundFigureOf(doc, outlineId);
  const outline = (figure?.entities ?? [outlineEnt]).filter((e) => e.type === 'polyline' || e.type === 'line');
  if (!holdsClosedOutline(outline)) return [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of outline) {
    const pts = e.type === 'polyline' ? e.vertices : e.type === 'line' ? [e.p1, e.p2] : [];
    for (const p of pts) {
      minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
    }
  }
  const holes = doc.entities.filter((e): e is Extract<CadEntity, { type: 'circle' }> =>
    e.type === 'circle' && isEntityVisible(e, doc) &&
    e.center.x > minX && e.center.x < maxX && e.center.y > minY && e.center.y < maxY);
  if (!holes.length) return [];
  // The outline held and each radius kept: what is left of a hole's freedom is its position.
  const comp = extractConstraintComponent(doc, [outlineId, ...holes.map((h) => h.id)]);
  const ids = new Set([...comp.entityIds, ...outline.map((e) => e.id), ...holes.map((h) => h.id)]);
  const temp: ParametricConstraint[] = [
    ...outline.map((e, k): ParametricConstraint => ({ id: `__holdOutline${k}`, category: 'geometric', kind: 'fix', entityIds: [e.id] })),
    ...holes.map((h, k): ParametricConstraint => ({ id: `__holdRadius${k}`, category: 'dimensional', kind: 'radius', entityIds: [h.id], targetValue: h.radius })),
  ];
  const test: CadDocument = {
    ...doc,
    blocks: {},
    entities: doc.entities.filter((e) => ids.has(e.id)),
    constraints: [...comp.constraints, ...temp],
  };
  const dof = analyzeParametricDof(test);
  return holes.filter((h) => (dof.entities[h.id]?.remainingDof ?? 2) > 0);
}

/**
 * The message for a rule that existing rules already determine: names the hole or edge and lists the holes of the
 * same outline that are still free.
 */
export function redundantRuleFeedback(doc: CadDocument, c: ParametricConstraint, lang?: AppLanguage): RedundantRuleFeedback {
  const l = paramLang(lang);
  const target = ruleTarget(doc, c, l);
  const head = target
    ? paramMsg('redundantOn', { what: constraintKindName(c.kind, l), obj: target.text }, l)
    : paramMsg('redundantSkip', undefined, l);
  const outlineId = c.entityIds.find((id) => {
    const e = doc.entities.find((x) => x.id === id);
    return e?.type === 'polyline' || e?.type === 'line';
  });
  const free = outlineId ? unboundHoles(doc, outlineId) : [];
  const prec = doc.settings.precision ?? 2;
  let tail = '';
  if (free.length) {
    tail = ` ${paramMsg('holesUnbound', { n: free.length, list: free.slice(0, 4).map((h) => describeEntity(h, l, prec)).join('; ') }, l)}`;
  } else if (outlineId && target && target.id !== outlineId) {
    tail = ` ${paramMsg('holesAllBound', undefined, l)}`;
  }
  const highlightIds = [...new Set([...(target ? [target.id] : []), ...free.map((h) => h.id)])];
  return { message: head + tail, highlightIds, unboundHoleIds: free.map((h) => h.id) };
}
