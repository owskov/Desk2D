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

describe('ERASE clicked one object at a time (erase-oops-alt)', () => {
  it('marks every later click of the same ERASE as part of it, so OOPS restores all of them', () => {
    let doc = twoLines();
    const start = startCommand('ERASE', doc, new Set());
    expect(start.nextState?.name).toBe('ERASE');
    const first = handleCommandPoint(start.nextState!, { x: 50, y: 0 }, doc, 1);
    expect(first.erasedEntities?.map((e) => e.id)).toEqual(['a']);
    expect(first.appendErased).toBeFalsy();
    doc = first.docPatch!(doc);
    const second = handleCommandPoint(first.nextState!, { x: 50, y: 50 }, doc, 1);
    expect(second.erasedEntities?.map((e) => e.id)).toEqual(['b']);
    expect(second.appendErased).toBe(true);
    expect(second.nextState?.erasedInCommand).toBe(2);
  });

  it('starts again with a new ERASE', () => {
    const doc = twoLines();
    const again = startCommand('ERASE', doc, new Set()).nextState!;
    expect(handleCommandPoint(again, { x: 50, y: 50 }, doc, 1).appendErased).toBeFalsy();
  });

  it('adds a window after some clicks to the same ERASE', () => {
    let doc: CadDocument = { ...twoLines(), entities: [line('a', 0), line('b', 50), line('c', 100)] };
    const first = handleCommandPoint(startCommand('ERASE', doc, new Set()).nextState!, { x: 50, y: 0 }, doc, 1);
    doc = first.docPatch!(doc);
    let state = handleCommandInput(first.nextState!, 'W', doc, null, 1).nextState!;
    state = handleCommandInput(state, '-10,40', doc, null, 1).nextState!;
    state = handleCommandInput(state, '110,110', doc, null, 1).nextState!;
    const done = handleCommandInput(state, '', doc, null, 1);
    expect(done.erasedEntities?.map((e) => e.id).sort()).toEqual(['b', 'c']);
    expect(done.appendErased).toBe(true);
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
