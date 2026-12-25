import { cloneEntity, type CadDocument, type CadEntity } from '@core/index';
import { solveConstraintsSafe } from '@parametric/index';
import type { CommandActionResult } from '../../engine/commandRunner';

/**
 * OOPS in a .scr or LISP script (erase-oops-alt). A script works on its own copy of the drawing until it ends, so it
 * keeps its own OOPS buffer: what the latest ERASE in the same script took away. OOPS brings all of it back, the
 * same way as OOPS on the command line, and never answers with nothing.
 */
export interface ScriptEraseBuffer {
  entities: CadEntity[];
  constraints: NonNullable<CadDocument['constraints']>;
}

/** Said when a script types OOPS before it has erased anything itself. */
export const SCRIPT_OOPS_NOTHING =
  'OOPS: Nothing erased earlier in this script to restore. In a script, OOPS brings back only what the same script erased.';

/** The OOPS buffer after a command result: a new ERASE replaces it, a later pick in the same ERASE adds to it. */
export function nextScriptEraseBuffer(buffer: ScriptEraseBuffer | null, res: CommandActionResult): ScriptEraseBuffer | null {
  if (!res.erasedEntities?.length) return buffer;
  const now: ScriptEraseBuffer = { entities: res.erasedEntities, constraints: res.erasedConstraints ?? [] };
  if (!res.appendErased || !buffer) return now;
  const join = <T extends { id: string }>(earlier: readonly T[], later: readonly T[]): T[] => {
    const ids = new Set(later.map((x) => x.id));
    return [...earlier.filter((x) => !ids.has(x.id)), ...later];
  };
  return { entities: join(buffer.entities, now.entities), constraints: join(buffer.constraints, now.constraints) };
}

/**
 * The drawing with the erased objects back (their own ids when free, so dimensions, hatches and rules reconnect) and
 * each erased rule that still fits. Returns the history line OOPS on the command line gives.
 */
export function restoreScriptErased(doc: CadDocument, buffer: ScriptEraseBuffer): { doc: CadDocument; log: string } {
  const existingIds = new Set(doc.entities.map((e) => e.id));
  const restore = buffer.entities.map((e) => cloneEntity(e, existingIds.has(e.id)));
  let running: CadDocument = { ...doc, entities: [...doc.entities, ...restore] };
  const allIds = new Set(running.entities.map((e) => e.id));
  const existingConIds = new Set((doc.constraints ?? []).map((c) => c.id));
  let restoredCons = 0;
  for (const c of buffer.constraints) {
    if (existingConIds.has(c.id) || !c.entityIds.every((id) => allIds.has(id))) continue;
    const trial: CadDocument = { ...running, constraints: [...(running.constraints ?? []), c] };
    if (!solveConstraintsSafe(trial, { scopeEntityIds: new Set(c.entityIds) }).rolledBack) {
      running = trial;
      restoredCons++;
    }
  }
  return {
    doc: running,
    log: `OOPS: Restored ${restore.length} erased object(s)${restoredCons > 0 ? ` and ${restoredCons} constraint(s)` : ''}.`,
  };
}
