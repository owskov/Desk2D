import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument } from '@core/index';
import { runCadScript } from './scriptRunner';
import { runAutoLisp } from './lisp';

// Objects selected before a run act as PICKFIRST. Code that names its own selection right after the
// command (the usual way scripts are written) must still work instead of hitting "Base point:".
function twoCircles(): CadDocument {
  const doc = createBlankDocument('Pickfirst');
  return {
    ...doc,
    entities: [
      { id: 'c1', type: 'circle', layer: '0', center: { x: 0, y: 0 }, radius: 5 },
      { id: 'c2', type: 'circle', layer: '0', center: { x: 100, y: 0 }, radius: 5 },
    ] as CadDocument['entities'],
  };
}
const cx = (d: CadDocument, id: string) => (d.entities.find((e) => e.id === id) as unknown as { center: { x: number } }).center.x;

describe('scripts with objects selected before the run', () => {
  it('LISP: (command "MOVE" (ssget "I") "" p1 p2) moves the selected objects', () => {
    const res = runAutoLisp('(command "MOVE" (ssget "I") "" (list 0 0) (list 50 0))', twoCircles(), undefined, undefined, { selection: ['c1'] });
    expect(res.error).toBeFalsy();
    expect(cx(res.doc, 'c1')).toBe(50);
    expect(cx(res.doc, 'c2')).toBe(100);
  });

  it('LISP: (command "MOVE" (ssget "P") ...) and an entity name also work; the pickfirst form still works', () => {
    const p = runAutoLisp('(command "MOVE" (ssget "P") "" (list 0 0) (list 50 0))', twoCircles(), undefined, undefined, { selection: ['c1'] });
    expect(p.error).toBeFalsy();
    expect(cx(p.doc, 'c1')).toBe(50);
    const e = runAutoLisp('(command "MOVE" "c2" "" (list 0 0) (list 0 0) )', twoCircles(), undefined, undefined, { selection: ['c1'] });
    expect(e.error).toBeFalsy();
    const pick = runAutoLisp('(command "MOVE" (list 0 0) (list 50 0))', twoCircles(), undefined, undefined, { selection: ['c1'] });
    expect(pick.error).toBeFalsy();
    expect(cx(pick.doc, 'c1')).toBe(50);
  });

  it('.scr: MOVE P <Enter> base second moves the selected objects; MOVE base second still uses pickfirst', () => {
    const p = runCadScript('MOVE P\n\n0,0\n50,0\n', twoCircles(), undefined, undefined, ['c1']);
    expect(p.error).toBeFalsy();
    expect(cx(p.doc, 'c1')).toBe(50);
    expect(cx(p.doc, 'c2')).toBe(100);
    const direct = runCadScript('MOVE 0,0 50,0\n', twoCircles(), undefined, undefined, ['c1']);
    expect(direct.error).toBeFalsy();
    expect(cx(direct.doc, 'c1')).toBe(50);
    const all = runCadScript('MOVE ALL\n\n0,0\n10,0\n', twoCircles(), undefined, undefined, ['c1']);
    expect(all.error).toBeFalsy();
    expect(cx(all.doc, 'c2')).toBe(110);
  });
});
