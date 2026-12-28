import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { handleCommandInput, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';
import { resolveInterruptingCommand } from './symbolDomainCommands';
import { pickPointsOn, readPickWord } from './pickWords';

// tastatur-valg-01: L, P, ALL and x,y at every step that picks one object, in one place.
function corner(extra: Partial<CadDocument['settings']> = {}): CadDocument {
  const doc = createBlankDocument('PickWords', 'mm');
  doc.settings = { ...doc.settings, filletRadius: 5, chamferDist1: 5, chamferDist2: 5, offsetDist: 10, ...extra };
  doc.layers = [
    ...doc.layers,
    { ...doc.layers[0], name: 'LOCKED', locked: true },
    { ...doc.layers[0], name: 'OFF_LAYER', visible: false },
  ];
  const base = makeBaseProps(doc);
  doc.entities = [
    { ...base, id: 'h', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...base, id: 'v', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: 100 } },
  ] as CadEntity[];
  return doc;
}

const apply = (doc: CadDocument, res: CommandActionResult) => (res.docPatch ? res.docPatch(doc) : doc);
const type = (state: ActiveCommandState, text: string, doc: CadDocument, prev?: Set<string>) =>
  handleCommandInput(state, text, doc, null, 2, prev);
const begin = (cmd: string, doc: CadDocument) => startCommand(cmd, doc, new Set()).nextState!;

describe('L / P / ALL at one-object pick steps (tastatur-valg-01)', () => {
  it('reads only the selection words', () => {
    expect(['L', 'last', 'P', 'Previous', 'ALL'].map(readPickWord)).toEqual(['LAST', 'LAST', 'PREVIOUS', 'PREVIOUS', 'ALL']);
    expect(['LA', 'A', 'PR', 'LINE', ''].map(readPickWord)).toEqual([null, null, null, null, null]);
  });

  it('FILLET: L takes the last object and a typed point the other; the corner is rounded as by two clicks', () => {
    const doc = corner();
    const first = type(begin('FILLET', doc), 'L', doc);
    expect(first.nextState?.name).toBe('FILLET');
    expect(first.nextState?.entityIds).toEqual(['v']);
    expect(first.logs?.[0]).toBe('FILLET: Took the last object (line) at 0,50.');
    const done = type(first.nextState!, '50,0', doc);
    expect(apply(doc, done).entities.some((e) => e.type === 'arc')).toBe(true);
  });

  it('FILLET: typing L is never LINE any more, and P stays Polyline (the command option wins)', () => {
    const doc = corner();
    const state = begin('FILLET', doc);
    for (const word of ['L', 'LAST', 'PREVIOUS', 'ALL']) expect(resolveInterruptingCommand(state, word)).toBeNull();
    expect(resolveInterruptingCommand(state, 'LINE')).toBe('LINE');
    expect(type(state, 'P', doc).nextState?.mode).toBe('P');
  });

  it('ALL explains that the step needs one object, and keeps waiting', () => {
    const doc = corner();
    for (const cmd of ['FILLET', 'CHAMFER', 'OFFSET', 'TRIM', 'EXTEND']) {
      const state = begin(cmd, doc);
      const res = type(state, 'ALL', doc);
      expect(res.nextState, cmd).toMatchObject({ name: state.name, step: state.step });
      expect(res.nextState?.entityIds ?? [], cmd).toEqual(state.entityIds ?? []);
      expect(res.logs?.[0], cmd).toBe(`${cmd}: ALL takes every object, but this step needs one. Type L for the last object, P for the previous selection, or x,y, or click the object.`);
      expect(res.docPatch, cmd).toBeUndefined();
    }
  });

  it('CHAMFER: L then P (previous selection) bevels the corner', () => {
    const doc = corner();
    const first = type(begin('CHAMFER', doc), 'L', doc);
    const done = type(first.nextState!, 'P', doc, new Set(['h']));
    expect(done.logs?.[0]).toBe('CHAMFER: Took the previous selection (line) at 50,0.');
    const lines = apply(doc, done).entities.filter((e) => e.type === 'line');
    expect(lines.length).toBe(3);
  });

  it('OFFSET: P picks the object, L keeps the Layer option, and a typed point picks like a click', () => {
    const doc = corner();
    const state = begin('OFFSET', doc);
    expect(type(state, 'L', doc).nextState?.mode).toBe('LAYER');
    const picked = type(state, 'P', doc, new Set(['h']));
    expect(picked.nextState?.entityIds).toEqual(['h']);
    expect(picked.nextState?.step).toBe(1);
    const byLast = type(state, 'LAST', doc);
    expect(byLast.nextState?.entityIds).toEqual(['v']);
  });

  it('TRIM and EXTEND take the last object at its middle', () => {
    const doc = corner();
    const base = makeBaseProps(doc);
    // A line crossing h at x=50 and v is the boundary: TRIM L cuts the middle of the newest line.
    doc.entities = [
      { ...base, id: 'a', type: 'line', p1: { x: 30, y: -10 }, p2: { x: 30, y: 10 } },
      { ...base, id: 'b', type: 'line', p1: { x: 70, y: -10 }, p2: { x: 70, y: 10 } },
      { ...base, id: 'c', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    ] as CadEntity[];
    const trim = type(begin('TRIM', doc), 'L', doc);
    const trimmed = apply(doc, trim).entities.filter((e) => e.type === 'line' && e.p1.y === 0 && e.p2.y === 0);
    expect(trimmed.length).toBe(2);
    expect(trimmed.every((e) => e.type === 'line' && (Math.max(e.p1.x, e.p2.x) <= 30 + 1e-6 || Math.min(e.p1.x, e.p2.x) >= 70 - 1e-6))).toBe(true);

    const ext = corner();
    ext.entities = [
      { ...base, id: 'wall', type: 'line', p1: { x: 100, y: -50 }, p2: { x: 100, y: 50 } },
      { ...base, id: 'short', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 60, y: 0 } },
    ] as CadEntity[];
    const extended = apply(ext, type(begin('EXTEND', ext), 'L', ext)).entities.find((e) => e.id === 'short');
    expect(extended?.type === 'line' && Math.max(extended.p1.x, extended.p2.x)).toBeCloseTo(100, 6);
  });

  it('locked and hidden layers are respected as with a click', () => {
    const doc = corner();
    const base = makeBaseProps(doc);
    doc.entities = [
      ...doc.entities,
      { ...base, id: 'lockedLine', layer: 'LOCKED', type: 'line', p1: { x: 0, y: 200 }, p2: { x: 100, y: 200 } },
      { ...base, id: 'hiddenLine', layer: 'OFF_LAYER', type: 'line', p1: { x: 0, y: 300 }, p2: { x: 100, y: 300 } },
    ] as CadEntity[];
    // The newest objects are locked or hidden: L takes the newest one that a click could take.
    const offset = type(begin('OFFSET', doc), 'LAST', doc);
    expect(offset.nextState?.entityIds).toEqual(['v']);
    // A previous selection on a locked layer names the layer, with the unlock button.
    const refused = type(begin('OFFSET', doc), 'P', doc, new Set(['lockedLine']));
    expect(refused.outcome?.lockedLayers).toEqual(['LOCKED']);
    expect(refused.nextState?.entityIds ?? []).toEqual([]);
    // Only locked objects left: L refuses with the layer name.
    doc.entities = doc.entities.filter((e) => e.layer !== '0');
    expect(type(begin('OFFSET', doc), 'LAST', doc).outcome?.lockedLayers).toEqual(['LOCKED']);
  });

  it('P with several objects, or none, says why and keeps waiting', () => {
    const doc = corner();
    const state = begin('FILLET', doc);
    expect(type(state, 'P', doc, new Set(['h', 'v'])).logs).toBeUndefined(); // FILLET P = Polyline: own option
    const off = begin('OFFSET', doc);
    expect(type(off, 'P', doc, new Set(['h', 'v'])).logs?.[0]).toBe('OFFSET: The previous selection has 2 objects, but this step needs one. Click the object, or type L or x,y.');
    expect(type(off, 'P', doc, new Set()).logs?.[0]).toBe('OFFSET: There is no previous selection. Click the object, or type L or x,y.');
  });

  it('LENGTHEN keeps P = Percent', () => {
    const doc = corner();
    expect(type(begin('LENGTHEN', doc), 'P', doc).nextState?.mode).toBe('WAIT_PERCENT');
  });

  it('a point that stands in for the click lies on the object', () => {
    const doc = corner();
    const base = makeBaseProps(doc);
    const arc = { ...base, id: 'a', type: 'arc', center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI / 2 } as CadEntity;
    const [p] = pickPointsOn(arc);
    expect(Math.hypot(p.x, p.y)).toBeCloseTo(10, 9);
    const pl = { ...base, id: 'p', type: 'polyline', closed: false, vertices: [{ x: 0, y: 0 }, { x: 10, y: 0, bulge: 1 }, { x: 10, y: 10 }] } as CadEntity;
    expect(pickPointsOn(pl)[0]).toEqual({ x: 5, y: 0 });
  });
});
