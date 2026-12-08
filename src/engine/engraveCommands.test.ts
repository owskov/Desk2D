import { describe, expect, it } from 'vitest';
import { createBlankDocument, resolveCommandName, type CadDocument, type CadEntity } from '@core/index';
import { DEFAULT_ENGRAVE_PROFILE, planEngraving } from '@cam/engraveText';
import { startCommand, handleCommandInput, handleCommandPoint, computeCommandPreview } from './commandRunner';
import { createEngravePlaceState, takeLastEngravePlacement } from './engraveCommands';

const base = { layer: 'CUT', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };

function twoPlates(): CadDocument {
  const doc = createBlankDocument('two');
  const rect = (id: string, x0: number, w: number, h: number) =>
    ({ ...base, id, type: 'polyline', closed: true, vertices: [{ x: x0, y: 0 }, { x: x0 + w, y: 0 }, { x: x0 + w, y: h }, { x: x0, y: h }] }) as CadEntity;
  doc.entities = [rect('big', 0, 200, 100), rect('small', 300, 80, 30)];
  return doc;
}

describe('ENGRAVETEXT command', () => {
  it('verb-first opens the studio for the open drawing', () => {
    const res = startCommand('ENGRAVETEXT', twoPlates(), new Set());
    expect(res.openDialog).toBe('engrave');
    expect(res.dialogTab).toBeUndefined();
    expect(res.logs?.[0]).toMatch(/open drawing/);
  });
  it('noun-first passes the selection on', () => {
    const res = startCommand(resolveCommandName('ENGRAVE') ?? 'ENGRAVE', twoPlates(), new Set(['small']));
    expect(res.openDialog).toBe('engrave');
    expect(res.dialogTab).toBe('selection');
  });
  it('noun-first restricts placement to the selected part', () => {
    const doc = twoPlates();
    const all = planEngraving(doc, { fileName: 'X.dxf', index: 1 }, DEFAULT_ENGRAVE_PROFILE);
    expect(all.center.x).toBeLessThan(200); // largest part
    const sel = planEngraving(doc, { fileName: 'X.dxf', index: 1, entityIds: ['small'] }, DEFAULT_ENGRAVE_PROFILE);
    expect(sel.center.x).toBeGreaterThan(300);
    expect(sel.fits).toBe(true);
  });
});

describe('ENGRAVEPLACE canvas placement', () => {
  const payload = { fileName: 'P.dxf', text: 'P-17', subText: 'S235', profile: { ...DEFAULT_ENGRAVE_PROFILE } };

  it('shows a ghost in the pen colour and a green/red fit box', () => {
    const doc = twoPlates();
    const st = createEngravePlaceState(payload);
    const ok = computeCommandPreview(st, { x: 100, y: 50 }, doc);
    expect(ok.entities.length).toBeGreaterThan(3);
    expect(ok.rubberBands.every((r) => r.color === '#22c55e')).toBe(true);
    const bad = computeCommandPreview(st, { x: 1, y: 1 }, doc);
    expect(bad.rubberBands.every((r) => r.color === '#ef4444')).toBe(true);
  });

  it('rotates with R and places with one click as one undo step', () => {
    const doc = twoPlates();
    let st = createEngravePlaceState(payload);
    const r = handleCommandInput(st, 'R', doc, null, 1);
    st = r.nextState!;
    expect(st.numbers?.[0]).toBe(90);
    const click = handleCommandPoint(st, { x: 100, y: 50 }, doc, 1);
    expect(click.nextState).toBeNull();
    expect(click.pushUndo).toBe(true);
    const out = click.docPatch!(doc);
    const added = out.entities.filter((e) => e.layer === 'ENGRAVE');
    expect(added.map((e) => (e as { text: string }).text)).toEqual(['P-17', 'S235']);
    expect((added[0] as { rotation: number }).rotation).toBeCloseTo(Math.PI / 2, 6);
    expect(out.layers.some((l) => l.name === 'ENGRAVE')).toBe(true);
  });

  it('records the committed rotation for exploded lines (no TEXT to read it back from)', () => {
    const doc = twoPlates();
    const exploded = { ...payload, profile: { ...payload.profile, output: 'polylines' as const } };
    takeLastEngravePlacement();
    const st = handleCommandInput(createEngravePlaceState(exploded), 'R', doc, null, 1).nextState!;
    const click = handleCommandPoint(st, { x: 100, y: 50 }, doc, 1);
    expect(click.docPatch!(doc).entities.some((e) => e.layer === 'ENGRAVE' && e.type === 'text')).toBe(false);
    expect(takeLastEngravePlacement()?.rotationDeg).toBe(90);
    expect(takeLastEngravePlacement()).toBeNull();
  });

  it('never commits a red ghost: an edge click keeps the command active', () => {
    const doc = twoPlates();
    const st = createEngravePlaceState(payload);
    const click = handleCommandPoint(st, { x: 0, y: 0 }, doc, 1);
    expect(click.docPatch).toBeUndefined();
    expect(click.pushUndo).toBeFalsy();
    expect(click.nextState?.name).toBe('ENGRAVEPLACE');
    expect(click.logs?.join(' ')).toMatch(/Not placed/);
  });

  it('never commits the first click inside an unconfirmed "cut-out or frame?" ring; the confirmed frame places', () => {
    const doc = createBlankDocument('frame', 'mm');
    doc.layers.push({ name: 'REF', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    doc.entities = [
      { ...base, id: 'o', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 60 }, { x: 0, y: 60 }] } as CadEntity,
      { ...base, layer: 'REF', id: 'f', type: 'polyline', closed: true, vertices: [{ x: 2, y: 2 }, { x: 118, y: 2 }, { x: 118, y: 58 }, { x: 2, y: 58 }] } as CadEntity,
    ];
    const click = handleCommandPoint(createEngravePlaceState(payload), { x: 60, y: 30 }, doc, 1);
    expect(click.docPatch).toBeUndefined();
    expect(click.logs?.join(' ')).toMatch(/REF/);
    const center = { x: 60, y: 30 };
    const preview = planEngraving(doc, { fileName: payload.fileName, index: 1, manual: { center, rotationDeg: 0 } }, payload.profile);
    const frameOk = { layer: 'REF', ids: ['f'], signature: preview.frameSignature };
    const ok = handleCommandPoint(createEngravePlaceState({ ...payload, frameOk }), center, doc, 1);
    expect(ok.docPatch).toBeDefined();
  });

  it('places on the smaller part when clicked there and keeps the studio height', () => {
    const doc = twoPlates();
    const st = createEngravePlaceState({ ...payload, subText: '', height: 4 });
    const click = handleCommandPoint(st, { x: 340, y: 15 }, doc, 1);
    expect(click.docPatch).toBeDefined();
    const out = click.docPatch!(doc);
    const t = out.entities.find((e) => e.layer === 'ENGRAVE') as { height: number };
    expect(t.height).toBeCloseTo(4, 6);
  });

  it('starts the canvas ghost at the rotation shown in the studio', () => {
    expect(createEngravePlaceState({ ...payload, rotationDeg: 90 }).numbers?.[0]).toBe(90);
    expect(createEngravePlaceState({ ...payload, rotationDeg: 90 }).prompt).toMatch(/rot 90/);
  });

  it('cancels with C / Enter without changing the drawing', () => {
    const doc = twoPlates();
    const res = handleCommandInput(createEngravePlaceState(payload), 'C', doc, null, 1);
    expect(res.nextState).toBeNull();
    expect(res.docPatch).toBeUndefined();
    expect(res.logs?.[0]).toMatch(/Cancelled/);
  });
});
