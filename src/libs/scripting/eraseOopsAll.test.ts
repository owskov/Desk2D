import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { runAutoLisp, runCadScript } from './index';
import { SCRIPT_OOPS_NOTHING } from './scriptOops';

// erase-oops-alt: OOPS brings back the whole latest ERASE, also when its objects were clicked one at a time, and it
// works (or says why not) in a .scr and in LISP.
const base = createBlankDocument('T');
const line = (id: string, y: number): CadEntity =>
  ({ ...makeBaseProps(base), id, type: 'line', p1: { x: 0, y }, p2: { x: 100, y } }) as CadEntity;
const twoLines = (): CadDocument => ({ ...createBlankDocument('T'), entities: [line('a', 0), line('b', 50)] });

describe('ERASE verb-first selection and OOPS (erase-oops-alt + erase-shift-01)', () => {
  it('collects clicked objects and deletes them together on Enter so OOPS restores all of them', () => {
    const doc = twoLines();
    const start = startCommand('ERASE', doc, new Set());
    expect(start.nextState?.name).toBe('ERASE');
    expect(start.nextState?.mode).toBe('SELECT');
    const first = handleCommandPoint(start.nextState!, { x: 50, y: 0 }, doc, 1);
    expect(first.docPatch).toBeUndefined();
    expect(first.nextState?.entityIds).toEqual(['a']);
    const second = handleCommandPoint(first.nextState!, { x: 50, y: 50 }, doc, 1);
    expect(second.docPatch).toBeUndefined();
    expect(second.nextState?.entityIds).toEqual(['a', 'b']);
    const done = handleCommandInput(second.nextState!, '', doc, null, 1);
    expect(done.erasedEntities?.map((e) => e.id)).toEqual(['a', 'b']);
    expect(done.appendErased).toBeFalsy();
    expect(done.docPatch!(doc).entities).toHaveLength(0);
  });

  it('starts again with a fresh selection on a new ERASE', () => {
    const doc = twoLines();
    const again = startCommand('ERASE', doc, new Set()).nextState!;
    expect(again.entityIds).toEqual([]);
    const picked = handleCommandPoint(again, { x: 50, y: 50 }, doc, 1);
    const done = handleCommandInput(picked.nextState!, '', doc, null, 1);
    expect(done.erasedEntities?.map((e) => e.id)).toEqual(['b']);
    expect(done.appendErased).toBeFalsy();
  });

  it('adds a window after clicks in the same ERASE and deletes all on Enter', () => {
    const doc: CadDocument = { ...twoLines(), entities: [line('a', 0), line('b', 50), line('c', 100)] };
    const first = handleCommandPoint(startCommand('ERASE', doc, new Set()).nextState!, { x: 50, y: 0 }, doc, 1);
    let state = handleCommandInput(first.nextState!, 'W', doc, null, 1).nextState!;
    state = handleCommandInput(state, '-10,40', doc, null, 1).nextState!;
    state = handleCommandInput(state, '110,110', doc, null, 1).nextState!;
    const done = handleCommandInput(state, '', doc, null, 1);
    expect(done.erasedEntities?.map((e) => e.id).sort()).toEqual(['a', 'b', 'c']);
    expect(done.docPatch!(doc).entities).toHaveLength(0);
  });
});

describe('OOPS in a script (erase-oops-alt)', () => {
  it('.scr: ERASE L, then OOPS brings the line back', () => {
    const res = runCadScript('LINE 0,0 100,0 \nLINE 0,50 100,50 \nERASE L \nOOPS\n', createBlankDocument('T'));
    expect(res.error).toBeFalsy();
    expect(res.doc.entities.filter((e) => e.type === 'line')).toHaveLength(2);
    expect(res.requestedActions ?? []).not.toContain('oops');
    expect(res.logs.some((l) => /^OOPS: Restored 1 erased object/.test(l))).toBe(true);
  });

  it('.scr: OOPS restores every object picked one at a time in the latest ERASE', () => {
    const res = runCadScript('LINE 0,0 100,0 \nLINE 0,50 100,50 \nLINE 0,100 100,100 \nERASE 50,0 50,50 \nOOPS\n', createBlankDocument('T'));
    expect(res.error).toBeFalsy();
    expect(res.doc.entities).toHaveLength(3);
    expect(res.logs.some((l) => /^OOPS: Restored 2 erased object/.test(l))).toBe(true);
  });

  it('.scr: OOPS with nothing erased in the script says so and changes nothing', () => {
    const doc = twoLines();
    const res = runCadScript('OOPS\n', doc);
    expect(res.error).toBeFalsy();
    expect(res.doc.entities).toHaveLength(2);
    expect(res.logs).toContain(SCRIPT_OOPS_NOTHING);
    expect(res.requestedActions ?? []).not.toContain('oops');
  });

  it('LISP: (command "ERASE" "L" "") then (command "OOPS") brings the line back', () => {
    const res = runAutoLisp('(command "LINE" "0,0" "100,0" "")(command "ERASE" "L" "")(command "OOPS")', createBlankDocument('T'), new Map());
    expect(res.error).toBeFalsy();
    expect(res.doc.entities).toHaveLength(1);
    expect(res.requestedActions ?? []).not.toContain('oops');
  });

  it('LISP: (command "OOPS") with nothing erased says so', () => {
    const res = runAutoLisp('(command "OOPS")', twoLines(), new Map());
    expect(res.error).toBeFalsy();
    expect(res.output).toContain(SCRIPT_OOPS_NOTHING);
  });
});
