import type { CadDocument } from '@core/types';
import { looksLikeCutWork } from '@core/compareDataQa';
import { historyJoin, historyLine, historyPart } from '@core/historyMessage';
import { checkCutPaths } from './cutPathCheck';

/** Input geometry, independent of what a particular cleanup profile will remove. */
export function cutPathCounts(doc: CadDocument, scopeIds: string[] | null) {
  const scope = scopeIds ? new Set(scopeIds) : null;
  const cut = checkCutPaths(doc, scope);
  return {
    doubles: cut.doublePoints.length,
    gaps: cut.smallGaps.length,
    open: cut.openEnds.length,
    cutWork: looksLikeCutWork(scope ? { ...doc, entities: doc.entities.filter(e => scope.has(e.id)) } : doc, cut),
  };
}

export interface AuditResult {
  errors: number;
  repaired: number;
  scopeIds: string[] | null;
  counts?: ReturnType<typeof cutPathCounts>;
  failed?: boolean;
}

export function cutPathSummary({ doubles, gaps, open }: ReturnType<typeof cutPathCounts>) {
  return historyPart('Double paths: {doubles} · Small gaps: {gaps} · Open ends: {open}', { doubles, gaps, open });
}

export function auditOutcome(audit: AuditResult) {
  const { counts, scopeIds, errors, repaired } = audit;
  const warn = !!counts?.cutWork && !!(counts.doubles || counts.gaps || counts.open);
  const paths = !counts
    ? historyPart(audit.failed ? 'Cut paths could not be checked.' : 'Checking cut paths…')
    : historyJoin([historyPart(scopeIds ? 'Laser (selection)' : 'Laser'), cutPathSummary(counts)], ' · ');
  return {
    cmd: 'AUDIT',
    audit,
    summary: historyLine('File structure · Errors: {errors} · Repaired: {repaired}. {paths}', { errors, repaired, paths }),
    tone: warn || audit.failed || errors > repaired ? 'warn' as const : 'info' as const,
    persistent: warn || !counts,
  };
}
