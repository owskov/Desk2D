import { describe, expect, it } from 'vitest';
import {
  type ArcEntity,
  type CadDocument,
  type CircleEntity,
  type LineEntity,
  type PolylineEntity,
  createBlankDocument,
} from '@core/index';
import {
  handleCommandInput,
  handleCommandPoint,
  isObjectPickStep,
  startCommand,
} from './commandRunner';

function line(id: string, x1: number, y1: number, x2: number, y2: number, layer = '0'): LineEntity {
  return {
    id,
    type: 'line',
    layer,
    color: 'BYLAYER',
    linetype: 'BYLAYER',
    lineweight: -1,
    ltscale: 1,
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  };
}

function crossDoc(): CadDocument {
  const doc = createBlankDocument();
  // Same crossing geometry as K3: horizontal wall (0,2000)-(6000,2000), vertical wall (3000,0)-(3000,4000)
  doc.entities = [
    line('h1', 0, 2000, 6000, 2000),
    line('v1', 3000, 0, 3000, 4000),
  ];
  return doc;
}

describe('BREAKATPOINT object pick + OSNAP split point + preselection', () => {
  it('verb-first: picks object first without splitting, then enables OSNAP for exact split point', () => {
    const doc = crossDoc();
    const s0 = startCommand('BREAKATPOINT', doc, new Set());
    expect(s0.nextState?.name).toBe('BREAKATPOINT');
    expect(s0.nextState?.step).toBe(0);
    expect(isObjectPickStep(s0.nextState)).toBe(true);

    // Click horizontal line away from crossing: selects object ONLY, does not split yet
    const s1 = handleCommandPoint(s0.nextState!, { x: 1000, y: 2000 }, doc, 10);
    expect(s1.docPatch).toBeUndefined();
    expect(s1.nextState?.name).toBe('BREAKATPOINT');
    expect(s1.nextState?.step).toBe(1);
    expect(s1.nextState?.entityIds).toEqual(['h1']);
    expect(s1.selection).toEqual(new Set(['h1']));
    // Split point step must have OSNAP enabled!
    expect(isObjectPickStep(s1.nextState)).toBe(false);

    // Click at exact crossing (3000, 2000): splits ONLY horizontal line h1, leaving v1 intact
    const s2 = handleCommandPoint(s1.nextState!, { x: 3000, y: 2000 }, doc, 10);
    expect(s2.nextState).toBeNull();
    expect(s2.pushUndo).toBe(true);
    expect(s2.docPatch).toBeDefined();
    const next = s2.docPatch!(doc);
    const v = next.entities.find((e): e is LineEntity => e.id === 'v1');
    expect(v).toBeDefined();
    expect(v!.p1).toEqual({ x: 3000, y: 0 });
    expect(v!.p2).toEqual({ x: 3000, y: 4000 });
    const horizontals = next.entities
      .filter((e): e is LineEntity => e.type === 'line' && e.id !== 'v1')
      .sort((a, b) => Math.min(a.p1.x, a.p2.x) - Math.min(b.p1.x, b.p2.x));
    expect(horizontals).toHaveLength(2);
    expect(horizontals[0].p1).toEqual({ x: 0, y: 2000 });
    expect(horizontals[0].p2).toEqual({ x: 3000, y: 2000 });
    expect(horizontals[1].p1).toEqual({ x: 3000, y: 2000 });
    expect(horizontals[1].p2).toEqual({ x: 6000, y: 2000 });
  });

  it('noun-first: one preselected object skips object pick, enables OSNAP immediately, and splits only the preselected line at a crossing', () => {
    const doc = crossDoc();
    // Put vertical line first in entity list so naive nearest-hit at crossing would steal it
    doc.entities = [doc.entities[1], doc.entities[0]];
    const s0 = startCommand('BREAKATPOINT', doc, new Set(['h1']));
    expect(s0.nextState?.name).toBe('BREAKATPOINT');
    expect(s0.nextState?.step).toBe(1);
    expect(s0.nextState?.entityIds).toEqual(['h1']);
    expect(isObjectPickStep(s0.nextState)).toBe(false);

    const s1 = handleCommandPoint(s0.nextState!, { x: 3000, y: 2000 }, doc, 10);
    expect(s1.nextState).toBeNull();
    expect(s1.docPatch).toBeDefined();
    const next = s1.docPatch!(doc);
    expect(next.entities.find(e => e.id === 'v1')).toEqual(doc.entities.find(e => e.id === 'v1'));
    // The first piece keeps its id for associated dimensions.
    expect(next.entities.find(e => e.id === 'h1')).toMatchObject({ p1: { x: 0, y: 2000 }, p2: { x: 3000, y: 2000 } });
    expect(next.entities.find(e => e.id !== 'h1' && e.id !== 'v1')).toMatchObject({ p1: { x: 3000, y: 2000 }, p2: { x: 6000, y: 2000 } });
    expect(next.entities).toHaveLength(3);
  });

  it('gives a clear answer when multiple objects are preselected and falls back to object pick', () => {
    const doc = crossDoc();
    const s0 = startCommand('BREAKATPOINT', doc, new Set(['h1', 'v1']));
    expect(s0.nextState?.name).toBe('BREAKATPOINT');
    expect(s0.nextState?.step).toBe(0);
    expect(s0.nextState?.entityIds ?? []).toEqual([]);
    expect(isObjectPickStep(s0.nextState)).toBe(true);
    expect(s0.logs?.join(' ')).toMatch(/one object/i);
  });

  it('rejects a split point outside the selected object or at its endpoint with a clear message', () => {
    const doc = crossDoc();
    const s0 = startCommand('BREAKATPOINT', doc, new Set(['h1']));
    expect(s0.nextState?.step).toBe(1);

    // Click far off the horizontal line
    const offClick = handleCommandPoint(s0.nextState!, { x: 3000, y: 3500 }, doc, 10);
    expect(offClick.docPatch).toBeUndefined();
    expect(offClick.nextState?.step).toBe(1);
    expect(offClick.logs?.join(' ')).toMatch(/outside|on the/i);

    // Typed coordinate off the line even with a large pickTol
    const offTyped = handleCommandInput(s0.nextState!, '3000,2050', doc, null, 200);
    expect(offTyped.docPatch).toBeUndefined();
    expect(offTyped.nextState?.step).toBe(1);
    expect(offTyped.logs?.join(' ')).toMatch(/outside|on the/i);

    // Endpoint of the line (cannot split into two)
    const atEnd = handleCommandPoint(s0.nextState!, { x: 0, y: 2000 }, doc, 10);
    expect(atEnd.docPatch).toBeUndefined();
    expect(atEnd.nextState?.step).toBe(1);
    expect(atEnd.logs?.join(' ')).toMatch(/endpoint/i);
  });

  it('rejects closed circle at a single point with a clear answer pointing to BREAK', () => {
    const doc = createBlankDocument();
    const c: CircleEntity = {
      id: 'c1', type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
      center: { x: 0, y: 0 }, radius: 50,
    };
    doc.entities = [c];
    const s0 = startCommand('BREAKATPOINT', doc, new Set(['c1']));
    expect(s0.nextState?.step).toBe(0);
    expect(s0.logs?.join(' ')).toMatch(/BREAK/i);
  });

  it('supports typed coordinates in both verb-first and noun-first scripts, plus arcs and closed polylines', () => {
    const doc = crossDoc();
    // Scripted verb-first: type pick point then split point
    const s0 = startCommand('BREAKATPOINT', doc, new Set()).nextState!;
    const s1 = handleCommandInput(s0, '1000,2000', doc, null, 10);
    expect(s1.nextState?.step).toBe(1);
    const s2 = handleCommandInput(s1.nextState!, '3000,2000', doc, null, 10);
    expect(s2.nextState).toBeNull();
    expect(s2.docPatch!(doc).entities).toHaveLength(3);

    // Arc split
    const arcDoc = createBlankDocument();
    const a: ArcEntity = {
      id: 'a1', type: 'arc', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
      center: { x: 0, y: 0 }, radius: 100, startAngle: 0, endAngle: Math.PI,
    };
    arcDoc.entities = [a];
    const as0 = startCommand('BREAKATPOINT', arcDoc, new Set(['a1'])).nextState!;
    const as1 = handleCommandInput(as0, '0,100', arcDoc, null, 5);
    expect(as1.docPatch!(arcDoc).entities).toHaveLength(2);

    // Closed polyline opens into 1 open polyline at split point
    const plDoc = createBlankDocument();
    const pl: PolylineEntity = {
      id: 'p1', type: 'polyline', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }],
      closed: true,
    };
    plDoc.entities = [pl];
    const ps0 = startCommand('BREAKATPOINT', plDoc, new Set(['p1'])).nextState!;
    const ps1 = handleCommandInput(ps0, '50,0', plDoc, null, 5);
    const opened = ps1.docPatch!(plDoc).entities[0] as PolylineEntity;
    expect(opened.type).toBe('polyline');
    expect(opened.closed).toBe(false);
  });

  it('refuses locked layers with unlock guidance', () => {
    const doc = crossDoc();
    doc.layers[0].locked = true;
    const s0 = startCommand('BREAKATPOINT', doc, new Set()).nextState!;
    const pick = handleCommandPoint(s0, { x: 1000, y: 2000 }, doc, 10);
    expect(pick.docPatch).toBeUndefined();
    expect(pick.outcome?.lockedLayers).toEqual(['0']);
  });
});

describe('BREAK First point option and preselection with OSNAP', () => {
  it('offers [First point] (F) after picking object so both break points can use OSNAP', () => {
    const doc = crossDoc();
    const s0 = startCommand('BREAK', doc, new Set());
    expect(isObjectPickStep(s0.nextState)).toBe(true);

    const s1 = handleCommandPoint(s0.nextState!, { x: 500, y: 2000 }, doc, 10);
    expect(s1.nextState?.entityIds).toEqual(['h1']);
    expect(s1.nextState?.options?.some((o) => o.keyword === 'F')).toBe(true);
    expect(isObjectPickStep(s1.nextState)).toBe(false);

    // Choose First point (F) -> OSNAP stays ON for both points
    const sF = handleCommandInput(s1.nextState!, 'F', doc, null, 10);
    expect(sF.nextState?.mode).toBe('FIRST');
    expect(isObjectPickStep(sF.nextState)).toBe(false);

    const sP1 = handleCommandPoint(sF.nextState!, { x: 3000, y: 2000 }, doc, 10);
    expect(sP1.nextState?.points).toEqual([{ x: 3000, y: 2000 }]);
    expect(isObjectPickStep(sP1.nextState)).toBe(false);

    const sP2 = handleCommandPoint(sP1.nextState!, { x: 4000, y: 2000 }, doc, 10);
    expect(sP2.nextState).toBeNull();
    const next = sP2.docPatch!(doc);
    const horizontals = next.entities
      .filter((e): e is LineEntity => e.type === 'line' && e.id !== 'v1')
      .sort((a, b) => Math.min(a.p1.x, a.p2.x) - Math.min(b.p1.x, b.p2.x));
    expect(horizontals).toHaveLength(2);
    expect(horizontals[0].p2).toEqual({ x: 3000, y: 2000 });
    expect(horizontals[1].p1).toEqual({ x: 4000, y: 2000 });
  });

  it('supports one preselected object in BREAK directly into First point with OSNAP', () => {
    const doc = crossDoc();
    const s0 = startCommand('BREAK', doc, new Set(['h1']));
    expect(s0.nextState?.entityIds).toEqual(['h1']);
    expect(s0.nextState?.mode).toBe('FIRST');
    expect(isObjectPickStep(s0.nextState)).toBe(false);

    const s1 = handleCommandPoint(s0.nextState!, { x: 2000, y: 2000 }, doc, 10);
    const s2 = handleCommandPoint(s1.nextState!, { x: 4000, y: 2000 }, doc, 10);
    expect(s2.nextState).toBeNull();
    const next = s2.docPatch!(doc);
    const horizontals = next.entities
      .filter((e): e is LineEntity => e.type === 'line' && e.id !== 'v1')
      .sort((a, b) => Math.min(a.p1.x, a.p2.x) - Math.min(b.p1.x, b.p2.x));
    expect(horizontals).toHaveLength(2);
    expect(horizontals[0].p2).toEqual({ x: 2000, y: 2000 });
    expect(horizontals[1].p1).toEqual({ x: 4000, y: 2000 });
  });
});
