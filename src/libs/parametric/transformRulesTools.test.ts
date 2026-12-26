/**
 * parametrik-rest-01: the AI tools (cad_modify_entities) and JS macros (cad.rotate / cad.scale) follow the same rules as
 * the user's ROTATE, SCALE and MIRROR (transformRules.ts). Before, they turned or scaled bound objects without adapting
 * the rules, so the next re-solve pulled them back: a 60 × 40 rectangle rotated 30° came back unrotated.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity } from '../core/types';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { AgentSessionManager, executeAgentTool } from '../agent/index';
import { applyMacroOps, tryApplyJsPluginDelta } from '../scripting/jsMacroSandbox';
import { computeSolveScope, solveConstraintsSafe } from './dofAnalyzer';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
const L = (id: string, a: [number, number], b: [number, number]): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
type Line = Extract<CadEntity, { type: 'line' }>;
const line = (doc: CadDocument, id: string) => doc.entities.find((e) => e.id === id) as Line;
const len = (doc: CadDocument, id: string) => Math.hypot(line(doc, id).p2.x - line(doc, id).p1.x, line(doc, id).p2.y - line(doc, id).p1.y);
const angle = (doc: CadDocument, id: string) => (Math.atan2(line(doc, id).p2.y - line(doc, id).p1.y, line(doc, id).p2.x - line(doc, id).p1.x) * 180) / Math.PI;
const IDS = ['b', 'r', 't', 'l'];

/** The commit's re-solve after an edit `prev → next` (App commitDocChange step 3). */
function resolve(prev: CadDocument, next: CadDocument): CadDocument {
  if ((next.constraints?.length ?? 0) === 0) return next;
  const scope = computeSolveScope(prev, next);
  const solved = solveConstraintsSafe(next, scope.priorityEntityIds || scope.scopeEntityIds ? scope : undefined);
  return solved.rolledBack ? prev : solved.doc;
}

function run(doc: CadDocument, cmd: string, opts: { selected?: string[]; clicks?: Array<[number, number]>; inputs?: string[] } = {}) {
  let cur = doc;
  const apply = (r: ReturnType<typeof startCommand>) => {
    if (r.docPatch) cur = r.preSolved ? r.docPatch(cur) : resolve(cur, r.docPatch(cur));
    return r.nextState ?? null;
  };
  let state = apply(startCommand(cmd, cur, new Set(opts.selected ?? [])));
  for (const [x, y] of opts.clicks ?? []) if (state) state = apply(handleCommandPoint(state, { x, y }, cur, 1));
  for (const v of opts.inputs ?? []) if (state) state = apply(handleCommandInput(state, v, cur, null, 1));
  return cur;
}

function boundRect(value = '60', parameters?: CadDocument['parameters']): CadDocument {
  let doc = createBlankDocument();
  doc.entities = [L('b', [0, 0], [60, 0]), L('r', [60, 0], [60, 40]), L('t', [60, 40], [0, 40]), L('l', [0, 40], [0, 0])];
  if (parameters) doc = { ...doc, parameters };
  doc = run(doc, 'AUTOCONSTRAINT', { selected: IDS, inputs: [''] });
  doc = run(doc, 'DCDISTANCE', { clicks: [[30, 0]], inputs: [value] });
  expect(doc.constraints).toHaveLength(9);
  return doc;
}

/** One AI tool call on `doc`, then the app's re-solve of the session's result. */
async function agent(doc: CadDocument, args: Record<string, unknown>) {
  const mgr = new AgentSessionManager(doc);
  const res = await executeAgentTool(mgr, 'cad_modify_entities', { ids: IDS, ...args });
  expect(res.ok).toBe(true);
  return { res, doc: resolve(doc, mgr.getDocument()) };
}

/** One JS macro run (its operations), merged like the script console and re-solved like the commit. */
function macro(doc: CadDocument, ops: unknown[]) {
  const logs: string[] = [];
  const res = applyMacroOps(doc, ops, logs);
  expect(res.ok).toBe(true);
  const merged = tryApplyJsPluginDelta(doc, res, doc);
  expect(merged.applied).toBe(true);
  return { logs, doc: resolve(doc, merged.doc) };
}

describe('AI tools follow the rules of ROTATE / SCALE / MIRROR (A1–A3, A5)', () => {
  it('A1 rotate 30° keeps the turned 60 × 40 rectangle, removes the Horizontal / Vertical rules and says so', async () => {
    const { res, doc } = await agent(boundRect(), { action: 'rotate', angleDeg: 30, center: { x: 0, y: 0 } });
    expect(angle(doc, 'b')).toBeCloseTo(30, 6);
    expect(len(doc, 'b')).toBeCloseTo(60, 6);
    expect(len(doc, 'r')).toBeCloseTo(40, 6);
    expect((doc.constraints ?? []).filter((c) => c.kind === 'horizontal' || c.kind === 'vertical')).toHaveLength(0);
    expect(res.summary).toMatch(/4 Horizontal\/Vertical rule\(s\) no longer fit the turned objects and were removed/);
    expect(res.data?.rulesRemoved).toBe(4);
  });

  it('A2 scale 2 gives 120 × 80; a variable keeps its link', async () => {
    const { res, doc } = await agent(boundRect(), { action: 'scale', factor: 2, center: { x: 0, y: 0 } });
    expect(len(doc, 'b')).toBeCloseTo(120, 6);
    expect(len(doc, 'r')).toBeCloseTo(80, 6);
    expect((doc.constraints ?? []).find((c) => c.kind === 'distance')!.targetValue).toBe(120);
    expect(res.summary).toMatch(/1 dimension\(s\) on the scaled objects were multiplied by 2/);
    const w = await agent(boundRect('W', [{ name: 'W', expression: '60', value: 60 }]), { action: 'scale', factor: 0.5, center: { x: 0, y: 0 } });
    expect(len(w.doc, 'b')).toBeCloseTo(30, 6);
    expect((w.doc.constraints ?? []).find((c) => c.kind === 'distance')!.expression).toBe('(W)*0.5');
  });

  it('A3 mirror about a 45° line keeps every rule (Horizontal and Vertical change places)', async () => {
    const { doc } = await agent(boundRect(), { action: 'mirror', axisP1: { x: 0, y: 0 }, axisP2: { x: 10, y: 10 } });
    expect(doc.constraints).toHaveLength(9);
    expect(len(doc, 'b')).toBeCloseTo(60, 6);
    expect(len(doc, 'r')).toBeCloseTo(40, 6);
    const kindOf = (id: string) => (doc.constraints ?? []).find((c) => c.entityIds.length === 1 && c.entityIds[0] === id && c.category === 'geometric')?.kind;
    expect(kindOf('b')).toBe('vertical');
    expect(line(doc, 'b').p2.y).toBeCloseTo(60, 6);
  });

  it('A3b mirror of part of the figure: rules that also bind an object left in place are removed and counted', async () => {
    const doc = boundRect();
    const mgr = new AgentSessionManager(doc);
    const res = await executeAgentTool(mgr, 'cad_modify_entities', { ids: ['r'], action: 'mirror', axisP1: { x: 80, y: 0 }, axisP2: { x: 80, y: 10 } });
    expect(res.ok).toBe(true);
    expect(res.summary).toMatch(/2 rule\(s\) did not fit the mirrored objects and were removed/);
    const after = resolve(doc, mgr.getDocument());
    expect(line(after, 'r').p1.x).toBeCloseTo(100, 6);
  });

  it('A5 copy variants leave the original rules alone and adapt copied rules to the turned copy', async () => {
    const before = boundRect();
    const { doc } = await agent(before, { action: 'rotate', angleDeg: 30, center: { x: 0, y: 0 }, copy: true });
    expect(doc.constraints!.slice(0, before.constraints!.length)).toEqual(before.constraints);
    const copyIds = new Set(doc.entities.slice(4).map((e) => e.id));
    const copiedRules = doc.constraints!.slice(before.constraints!.length);
    // 4 joins + 1 distance fit the 30° rotated copy; the 4 Horizontal/Vertical rules are dropped on the copy.
    expect(copiedRules.map((c) => c.kind).sort()).toEqual(['coincident', 'coincident', 'coincident', 'coincident', 'distance']);
    expect(copiedRules.every((c) => c.entityIds.every((id) => copyIds.has(id)))).toBe(true);
    expect(angle(doc, 'b')).toBeCloseTo(0, 9);
    expect(doc.entities).toHaveLength(8);
  });
});

describe('JS macros follow the rules of ROTATE / SCALE (A4)', () => {
  it('cad.rotate 30° keeps the turned rectangle and the console says which rules went', () => {
    const { logs, doc } = macro(boundRect(), [{ op: 'rotate', ids: IDS, cx: 0, cy: 0, angleDeg: 30 }]);
    expect(angle(doc, 'b')).toBeCloseTo(30, 6);
    expect(len(doc, 'r')).toBeCloseTo(40, 6);
    expect((doc.constraints ?? []).filter((c) => c.kind === 'horizontal' || c.kind === 'vertical')).toHaveLength(0);
    expect(logs.join(' ')).toMatch(/cad\.rotate: 4 Horizontal\/Vertical rule\(s\)|cad\.rotate: 4 regel\(er\)/);
  });

  it('cad.scale 2 gives 120 × 80 with the length rule 120', () => {
    const { logs, doc } = macro(boundRect(), [{ op: 'scale', ids: IDS, cx: 0, cy: 0, factor: 2 }]);
    expect(len(doc, 'b')).toBeCloseTo(120, 6);
    expect(len(doc, 'r')).toBeCloseTo(80, 6);
    expect((doc.constraints ?? []).find((c) => c.kind === 'distance')!.targetValue).toBe(120);
    expect(logs.join(' ')).toMatch(/cad\.scale: 1 (dimension|mål)/);
  });

  it('two steps (rotate 90°, then scale 2) adapt the rules after each step', () => {
    const { doc } = macro(boundRect(), [
      { op: 'rotate', ids: IDS, cx: 0, cy: 0, angleDeg: 90 },
      { op: 'scale', ids: IDS, cx: 0, cy: 0, factor: 2 },
    ]);
    expect(angle(doc, 'b')).toBeCloseTo(90, 6);
    expect(len(doc, 'b')).toBeCloseTo(120, 6);
    expect(len(doc, 'r')).toBeCloseTo(80, 6);
    expect(doc.constraints).toHaveLength(9);
  });
});
