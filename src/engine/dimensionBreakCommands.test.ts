import { describe, expect, it, vi } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type DimensionEntity } from '@core/index';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1 };

function crossingDrawing(): CadDocument {
  const doc = createBlankDocument();
  doc.entities = [
    { ...base, id: 'd1', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -10 } },
    { ...base, id: 'd2', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 40 }, p2: { x: 100, y: 40 }, textPos: { x: 50, y: 60 } },
    { ...base, id: 'crossing', type: 'line', p1: { x: 25, y: -20 }, p2: { x: 25, y: 70 } },
  ];
  return doc;
}

function dimension(doc: CadDocument, id: string): DimensionEntity {
  return doc.entities.find((e) => e.id === id) as DimensionEntity;
}

describe('DIMBREAK automatic command', () => {
  it('verb-first offers one automatic operation for all visible dimensions, preserving manual input', () => {
    const doc = crossingDrawing();
    const started = startCommand('DIMBREAK', doc, new Set());
    expect(started.docPatch).toBeUndefined();
    expect(started.nextState?.options?.find((o) => o.keyword === 'AUTO')?.label).toMatch(/all visible/);
    const result = handleCommandInput(started.nextState!, 'AUTO', doc, null, 1);
    expect(result.pushUndo).toBe(true);
    expect(result.nextState).toBeNull();
    const after = result.docPatch!(doc);
    expect(dimension(after, 'd1').breaks).toEqual([{ x: 25, y: -10 }]);
    expect(dimension(after, 'd2').breaks).toEqual([{ x: 25, y: 60 }]);
    expect(result.selection).toEqual(new Set(['d1', 'd2']));
    expect(doc.entities[2]).toBe(after.entities[2]);
    const manual = handleCommandPoint(started.nextState!, { x: 70, y: -10 }, doc, 0.1);
    expect(dimension(manual.docPatch!(doc), 'd1').breaks).toEqual([{ x: 70, y: -10 }]);
  });

  it('noun-first automatic mode uses all selected dimensions and leaves unselected dimensions unchanged', () => {
    const doc = crossingDrawing();
    const both = startCommand('DIMBREAK', doc, new Set(['d1', 'd2']));
    expect(both.nextState?.entityIds).toEqual(['d1', 'd2']);
    const result = handleCommandInput(both.nextState!, 'AUTO', doc, null, 1);
    expect(dimension(result.docPatch!(doc), 'd2').breaks).toHaveLength(1);
    const single = startCommand('DIMBREAK', doc, new Set(['d2']));
    expect(single.nextState?.options?.find((o) => o.keyword === 'AUTO')?.label).toBe('Automatic · 1 selected dimension');
    const selectedOnly = handleCommandInput(single.nextState!, 'AUTO', doc, null, 1).docPatch!(doc);
    expect(dimension(selectedOnly, 'd1')).toBe(dimension(doc, 'd1'));
    expect(dimension(selectedOnly, 'd2').breaks).toHaveLength(1);
  });

  it('repeating automatic mode preserves existing gaps and creates no empty undo step', () => {
    const doc = crossingDrawing();
    const started = startCommand('DIMBREAK', doc, new Set());
    const once = handleCommandInput(started.nextState!, 'AUTO', doc, null, 1).docPatch!(doc);
    const repeated = handleCommandInput(started.nextState!, 'AUTO', once, null, 1);
    expect(repeated.docPatch).toBeUndefined();
    expect(repeated.pushUndo).not.toBe(true);
    expect(repeated.logs?.join(' ')).toMatch(/No new crossings/);
    const cancel = handleCommandInput(started.nextState!, 'CANCEL', doc, null, 1);
    expect(cancel.docPatch).toBeUndefined();
    expect(cancel.pushUndo).not.toBe(true);
    expect(cancel.nextState).toBeNull();
  });

  it.each(['50,-10', '#50,-10'])('preserves typed absolute point input %s for a manual gap', (input) => {
    const doc = crossingDrawing();
    const state = startCommand('DIMBREAK', doc, new Set(['d1'])).nextState!;
    const result = handleCommandInput(state, input, doc, null, 0.1);
    expect(result.pushUndo).toBe(true);
    expect(result.nextState).toBeNull();
    expect(dimension(result.docPatch!(doc), 'd1').breaks).toEqual([{ x: 50, y: -10 }]);
  });

  it('preserves typed relative points using the command base point', () => {
    const doc = crossingDrawing();
    const state = { ...startCommand('DIMBREAK', doc, new Set(['d1'])).nextState!, basePoint: { x: 20, y: 5 } };
    const result = handleCommandInput(state, '@30,-15', doc, null, 0.1);
    expect(dimension(result.docPatch!(doc), 'd1').breaks).toEqual([{ x: 50, y: -10 }]);
    expect(result.pushUndo).toBe(true);
  });

  it('supports M2P with two typed points before making the manual gap', () => {
    const doc = crossingDrawing();
    let state = startCommand('DIMBREAK', doc, new Set(['d1'])).nextState!;
    state = handleCommandInput(state, 'M2P', doc, null, 0.1).nextState!;
    expect(state.pointModifier?.kind).toBe('m2p');
    const first = handleCommandInput(state, '30,-20', doc, null, 0.1);
    expect(first.docPatch).toBeUndefined();
    state = first.nextState!;
    expect(state.pointModifier?.firstPoint).toEqual({ x: 30, y: -20 });
    const result = handleCommandInput(state, '70,0', doc, null, 0.1);
    expect(dimension(result.docPatch!(doc), 'd1').breaks).toEqual([{ x: 50, y: -10 }]);
    expect(result.nextState).toBeNull();
  });

  it('supports FROM with a typed base point and relative offset', () => {
    const doc = crossingDrawing();
    let state = startCommand('DIMBREAK', doc, new Set(['d1'])).nextState!;
    state = handleCommandInput(state, 'FROM', doc, null, 0.1).nextState!;
    expect(state.pointModifier?.kind).toBe('from');
    const basePoint = handleCommandInput(state, '20,10', doc, null, 0.1);
    expect(basePoint.docPatch).toBeUndefined();
    state = basePoint.nextState!;
    const result = handleCommandInput(state, '@30,-20', doc, null, 0.1);
    expect(dimension(result.docPatch!(doc), 'd1').breaks).toEqual([{ x: 50, y: -10 }]);
    expect(result.nextState).toBeNull();
  });

  it('creates no new gap or undo step when a projected manual gap already covers the crossing', () => {
    const doc = createBlankDocument();
    doc.entities = [
      { ...base, id: 'h', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -10 } },
      { ...base, id: 'v', type: 'dimension', dimType: 'linear', linearDir: 'vertical', p1: { x: 0, y: -50 }, p2: { x: 0, y: 50 }, textPos: { x: 50, y: 0 } },
    ];
    const manualState = startCommand('DIMBREAK', doc, new Set(['v'])).nextState!;
    const manual = handleCommandInput(manualState, '50.4,-9.5', doc, null, 1);
    expect(manual.pushUndo).toBe(true);
    const afterManual = manual.docPatch!(doc);
    for (const selection of [new Set<string>(), new Set(['h'])]) {
      const state = startCommand('DIMBREAK', afterManual, selection).nextState!;
      const automatic = handleCommandInput(state, 'AUTO', afterManual, null, 1);
      expect(automatic.docPatch).toBeUndefined();
      expect(automatic.pushUndo).not.toBe(true);
      expect(automatic.logs?.join(' ')).toMatch(/No new crossings/);
    }
    expect(dimension(afterManual, 'v').breaks).toEqual([{ x: 50.4, y: -9.5 }]);
    expect(dimension(afterManual, 'h').breaks).toBeUndefined();
  });

  it('uses Danish singular for one selected dimension and plural for several', () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => 'da' } });
    try {
      const doc = crossingDrawing();
      const single = startCommand('DIMBREAK', doc, new Set(['d1'])).nextState!;
      expect(single.options?.find((o) => o.keyword === 'AUTO')?.label).toBe('Automatisk · 1 valgt mål');
      expect(single.prompt).toContain('1 valgt mål');
      const multiple = startCommand('DIMBREAK', doc, new Set(['d1', 'd2'])).nextState!;
      expect(multiple.options?.find((o) => o.keyword === 'AUTO')?.label).toBe('Automatisk · 2 valgte mål');
      expect(multiple.prompt).toContain('2 valgte mål');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('automatic and manual gaps cannot change locked or hidden dimensions', () => {
    const doc = crossingDrawing();
    doc.layers.push({ name: 'LOCKED', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: true, printable: true });
    doc.entities = doc.entities.map((e): CadEntity => e.id === 'd1' ? { ...e, layer: 'LOCKED' } : e.id === 'd2' ? { ...e, visible: false } : e);
    const started = startCommand('DIMBREAK', doc, new Set());
    const auto = handleCommandInput(started.nextState!, 'AUTO', doc, null, 1);
    expect(auto.docPatch).toBeUndefined();
    expect(auto.pushUndo).not.toBe(true);
    const manual = handleCommandPoint(started.nextState!, { x: 70, y: -10 }, doc, 0.1);
    expect(manual.docPatch).toBeUndefined();
    expect(manual.nextState).not.toBeNull();
    const selected = startCommand('DIMBREAK', doc, new Set(['d1']));
    expect(selected.nextState).toBeNull();
    expect(selected.docPatch).toBeUndefined();
    expect(selected.logs?.join(' ')).toMatch(/Show or unlock/);
  });
});
