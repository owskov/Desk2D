/**
 * Re-solve the drawing after a variable got a new value (Parameters panel). A bound figure keeps its origin: without a
 * Fix of the user's own its lower left corner stays where it is (greb-paa-bundet-01).
 */
import type { CadDocument, ParametricConstraint } from '../core/types';
import type { AppLanguage } from '../core/i18n';
import { explainConstraintFailure } from './constraintHelpers';
import { solveConstraintsSafe } from './dofAnalyzer';
import { variableChangeAnchors } from './figureOrigin';
import { paramMsg } from './parametricText';
import { cornersHold } from './sketchCorners';
import { updateRuleKeepingCorners } from './sketchDimension';

export type VariableChangeResult =
  | { ok: true; doc: CadDocument; note?: string }
  | { ok: false; message: string; removableId?: string };

/**
 * `baseDoc` is the drawing before the change, `withParams` the same drawing with the new variable values, `driven` the
 * rules that use the changed variable (directly or through other variables).
 */
export function solveVariableChange(
  baseDoc: CadDocument,
  withParams: CadDocument,
  driven: readonly ParametricConstraint[],
  fallbackMessage: string,
  lang?: AppLanguage,
): VariableChangeResult {
  const anchors = variableChangeAnchors(baseDoc, driven);
  if (driven.length === 1 && driven[0].category === 'dimensional') {
    // One dimension uses the variable: the same corner plan as placing or editing that dimension
    // (dc-maal-hjoerner-01), so ends that meet keep meeting and nothing changes when they cannot.
    const kept = updateRuleKeepingCorners(withParams, driven[0].id, {}, lang, anchors);
    if (!kept.ok) {
      return {
        ok: false,
        message: kept.message,
        ...(kept.reason === 'failed' && kept.removableIds?.[0] ? { removableId: kept.removableIds[0] } : {}),
      };
    }
    return { ok: true, doc: kept.doc, ...(kept.note ? { note: kept.note } : {}) };
  }
  const solved = solveConstraintsSafe(
    withParams,
    driven.length > 0 ? { minimalChange: anchors, scopeEntityIds: new Set(driven.flatMap((c) => c.entityIds)) } : undefined,
  );
  if (!solved.rolledBack && !cornersHold(baseDoc, solved.doc)) {
    // Several dimensions use the variable: their solve has no corner plan, so it is only accepted when every end that
    // met still meets; otherwise nothing changes and the user is told why.
    return { ok: false, message: paramMsg('dcCornerOpens', undefined, lang) };
  }
  if (solved.rolledBack || !Number.isFinite(solved.maxError) || (solved.totalCount > 0 && !solved.converged && solved.maxError > 0.5)) {
    // Name the rule that blocks the new value (e.g. a Fix or another dimension), like the DC commands do.
    const explained = explainConstraintFailure(withParams, driven.map((c) => c.id), lang);
    return {
      ok: false,
      message: explained.message || solved.warning || fallbackMessage,
      ...(explained.removableIds[0] ? { removableId: explained.removableIds[0] } : {}),
    };
  }
  return { ok: true, doc: solved.doc };
}
