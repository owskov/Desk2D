/**
 * Nothing may change in silence (parametrik-rest-01, items 4 and 5):
 * M1–M3 a preselected or clicked ellipse, and Join points at a circle's centre, give a clear message;
 * H1–H3 ERASE and BLOCK say how many rules went with the removed objects.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type ParametricConstraint } from '../core/types';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { countRulesUsing, rulesRemovedLogs } from './solver';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };
const L = (id: string, a: [number, number], b: [number, number]): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
const C = (id: string, c: [number, number], r: number): CadEntity =>
  ({ ...base, id, type: 'circle', center: { x: c[0], y: c[1] }, radius: r }) as CadEntity;
const P = (id: string, x: number, y: number): CadEntity => ({ ...base, id, type: 'point', position: { x, y } }) as CadEntity;
const E = (id: string, c: [number, number], rx: number, ry: number): CadEntity =>
  ({ ...base, id, type: 'ellipse', center: { x: c[0], y: c[1] }, rx, ry, rotation: 0 }) as CadEntity;
const docOf = (...entities: CadEntity[]): CadDocument => ({ ...createBlankDocument(), entities });

const SKIPPED_ONE = /the selected ellipse was skipped, because an ellipse cannot take rules yet/;
const SKIPPED_N = /2 selected ellipses were skipped/;
const CLICKED = /an ellipse cannot take rules yet\. Click a line, circle, arc, polyline or point\./;
const CENTRE = /joined to the centre of the circle, not to its edge/;

/** The bound 60 × 40 rectangle of the facit: 4 Join points, 2 Horizontal, 2 Vertical and length 60 on the bottom. */
function boundRect(): CadDocument {
  const doc = docOf(L('b', [0, 0], [60, 0]), L('r', [60, 0], [60, 40]), L('t', [60, 40], [0, 40]), L('l', [0, 40], [0, 0]));
  const join = (id: string, a: string, i: number, b: string, j: number): ParametricConstraint =>
    ({ id, category: 'geometric', kind: 'coincident', entityIds: [a, b], pointIndices: [i, j] }) as ParametricConstraint;
  const one = (id: string, kind: string, e: string): ParametricConstraint =>
    ({ id, category: 'geometric', kind, entityIds: [e] }) as ParametricConstraint;
  doc.constraints = [
    join('j1', 'b', 1, 'r', 0), join('j2', 'r', 1, 't', 0), join('j3', 't', 1, 'l', 0), join('j4', 'l', 1, 'b', 0),
    one('h1', 'horizontal', 'b'), one('h2', 'horizontal', 't'), one('v1', 'vertical', 'r'), one('v2', 'vertical', 'l'),
    { id: 'd1', category: 'dimensional', kind: 'distance', entityIds: ['b'], value: 60 } as ParametricConstraint,
  ];
  return doc;
}

describe('M1 a preselected ellipse is never skipped in silence', () => {
  it('GCHORIZONTAL on [ellipse, line] binds the line and says the ellipse was skipped', () => {
    const doc = docOf(E('e', [0, 20], 10, 5), L('a', [0, 0], [50, 1]));
    const r = startCommand('GCHORIZONTAL', doc, new Set(['e', 'a']));
    expect(r.logs?.join('\n')).toMatch(SKIPPED_ONE);
    const after = r.docPatch!(doc);
    expect(after.constraints?.map((c) => [c.kind, c.entityIds])).toEqual([['horizontal', ['a']]]);
  });

  it('GCHORIZONTAL on two ellipses only asks for a click and says why', () => {
    const doc = docOf(E('e1', [0, 20], 10, 5), E('e2', [40, 20], 10, 5));
    const r = startCommand('GCHORIZONTAL', doc, new Set(['e1', 'e2']));
    expect(r.nextState?.mode).toBe('PICK');
    expect(r.logs?.join('\n')).toMatch(SKIPPED_N);
  });

  it('Join points and Radius with an ellipse preselected ask for a click and say why', () => {
    const doc = docOf(E('e', [0, 20], 10, 5), L('a', [0, 0], [50, 0]));
    const join = startCommand('GCCOINCIDENT', doc, new Set(['e', 'a']));
    expect(join.nextState?.mode).toBe('PICK');
    expect(join.logs?.join('\n')).toMatch(SKIPPED_ONE);
    const radius = startCommand('DCRADIUS', doc, new Set(['e']));
    expect(radius.nextState?.mode).toBe('PICK');
    expect(radius.logs?.join('\n')).toMatch(SKIPPED_ONE);
  });

  it('no ellipse selected: no extra line', () => {
    const doc = docOf(L('a', [0, 0], [50, 1]));
    expect(startCommand('GCHORIZONTAL', doc, new Set(['a'])).logs?.join('\n')).not.toMatch(/ellipse/);
    expect(startCommand('GCHORIZONTAL', doc, new Set()).logs ?? []).toEqual([]);
  });
});

describe('M2 Join points at the centre of a circle says so', () => {
  it('click path: a point joined with a circle moves to its centre, and the history says it is the centre', () => {
    const doc = docOf(P('p', 6, 1), C('c', [0, 0], 5));
    const s0 = startCommand('GCCOINCIDENT', doc, new Set()).nextState!;
    const s1 = handleCommandPoint(s0, { x: 6, y: 1 }, doc, 0.5).nextState!;
    const r = handleCommandPoint(s1, { x: 5, y: 0 }, doc, 0.5);
    expect(r.logs?.join('\n')).toMatch(CENTRE);
    expect(r.logs?.join('\n')).toMatch(/Ctrl\+Z/);
  });

  it('preselection path: point + circle says so too', () => {
    const doc = docOf(P('p', 6, 1), C('c', [0, 0], 5));
    const r = startCommand('GCCOINCIDENT', doc, new Set(['p', 'c']));
    expect(r.docPatch).toBeDefined();
    expect(r.logs?.join('\n')).toMatch(CENTRE);
  });

  it('two line ends, or two circle centres: no centre note', () => {
    const lines = docOf(L('a', [0, 0], [10, 0]), L('b', [10.2, 0.1], [20, 5]));
    const s0 = startCommand('GCCOINCIDENT', lines, new Set()).nextState!;
    const s1 = handleCommandPoint(s0, { x: 10, y: 0 }, lines, 0.5).nextState!;
    const r = handleCommandPoint(s1, { x: 10.2, y: 0.1 }, lines, 0.5);
    expect(r.logs?.join('\n')).toMatch(/Join points/);
    expect(r.logs?.join('\n')).not.toMatch(CENTRE);
    const circles = docOf(C('c1', [0, 0], 5), C('c2', [1, 1], 3));
    expect(startCommand('GCCOINCIDENT', circles, new Set(['c1', 'c2'])).logs?.join('\n')).not.toMatch(CENTRE);
  });
});

describe('M3 a click on an ellipse names the ellipse', () => {
  it('GCHORIZONTAL: a click on an ellipse says an ellipse cannot take rules yet', () => {
    const doc = docOf(E('e', [0, 0], 10, 5));
    const s0 = startCommand('GCHORIZONTAL', doc, new Set()).nextState!;
    const r = handleCommandPoint(s0, { x: 10, y: 0 }, doc, 0.5);
    expect(r.logs?.join('\n')).toMatch(CLICKED);
  });

  it('Join points: a second click on an ellipse beside the first point names the ellipse, not "a different object"', () => {
    const doc = docOf(E('e', [0, 0], 10, 5), P('p', 10.4, 0));
    const s0 = startCommand('GCCOINCIDENT', doc, new Set()).nextState!;
    const s1 = handleCommandPoint(s0, { x: 10.4, y: 0 }, doc, 0.5).nextState!;
    expect(s1.entityIds).toEqual(['p']);
    const r = handleCommandPoint(s1, { x: 10, y: 0 }, doc, 0.5);
    expect(r.logs?.join('\n')).toMatch(CLICKED);
    expect(r.logs?.join('\n')).not.toMatch(/different object/);
  });

  it('DCRADIUS: a click on an ellipse names the ellipse', () => {
    const doc = docOf(E('e', [0, 0], 10, 5));
    const s0 = startCommand('DCRADIUS', doc, new Set()).nextState!;
    const r = handleCommandPoint(s0, { x: 10, y: 0 }, doc, 0.5);
    expect(r.logs?.join('\n')).toMatch(CLICKED);
  });
});

describe('H1–H3 ERASE and BLOCK say how many rules were removed', () => {
  it('H1 ERASE of a selected bound edge: 3 rules went (2 Join points, Vertical), and the history says 3', () => {
    const doc = boundRect();
    const r = startCommand('ERASE', doc, new Set(['r']));
    const after = r.docPatch!(doc);
    const gone = doc.constraints!.length - (after.constraints?.length ?? 0);
    expect(gone).toBe(3);
    expect(r.logs?.join('\n')).toMatch(/ERASE: 3 rules on these objects were removed as well\. Press Ctrl\+Z to undo\./);
  });

  it('H2 ERASE by clicking: the bottom edge takes 4 rules (2 Join points, Horizontal, length)', () => {
    const doc = boundRect();
    const s0 = startCommand('ERASE', doc, new Set()).nextState!;
    const picked = handleCommandPoint(s0, { x: 30, y: 0 }, doc, 0.5);
    const r = handleCommandInput(picked.nextState!, '', doc, null, 0.5);
    const after = r.docPatch!(doc);
    expect(doc.constraints!.length - (after.constraints?.length ?? 0)).toBe(4);
    expect(r.logs?.join('\n')).toMatch(/ERASE: 4 rules on these objects were removed as well/);
  });

  it('H2b one rule reads as one rule; no rules gives no extra line', () => {
    const doc = docOf(L('a', [0, 0], [10, 1]), L('z', [0, 20], [10, 20]));
    doc.constraints = [{ id: 'h', category: 'geometric', kind: 'horizontal', entityIds: ['a'] } as ParametricConstraint];
    expect(startCommand('ERASE', doc, new Set(['a'])).logs?.join('\n')).toMatch(/ERASE: 1 rule on these objects was removed as well/);
    const r = startCommand('ERASE', doc, new Set(['z']));
    expect(r.logs).toEqual(['ERASE: Deleted 1 object. (Type OOPS to restore.)']);
  });

  it('H3 the count BLOCK uses matches what pruning removes, also a rule driven by a removed dimension', () => {
    const doc = boundRect();
    const all = new Set(doc.entities.map((e) => e.id));
    expect(countRulesUsing(doc, all)).toBe(9);
    expect(rulesRemovedLogs('BLOCK', 9)).toEqual(['BLOCK: 9 rules on these objects were removed as well. Press Ctrl+Z to undo.']);
    expect(rulesRemovedLogs('BLOCK', 0)).toEqual([]);
    const withDim: CadDocument = {
      ...doc,
      constraints: [{ id: 'dd', category: 'dimensional', kind: 'distance', entityIds: ['b'], value: 60, dimensionId: 'dim1' } as ParametricConstraint],
    };
    expect(countRulesUsing(withDim, new Set(['dim1']))).toBe(1);
    expect(countRulesUsing(withDim, new Set(['t']))).toBe(0);
  });
});
