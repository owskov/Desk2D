// komma-forvalg-tal-01: when Desk2D waits for one number, a comma must never become a wrong size, distance or click.
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  parseCadInput,
  suggestCommaHintExamples,
  withTypedCommaMode,
  type CadDocument,
  type CadEntity,
  type TypedCommaMode,
} from '@core/index';
import {
  decideTypedComma,
  promptExpectsNumber,
} from '../libs/core/commandComma';
import {
  createPlaceBlockCommandState,
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  type ActiveCommandState,
  type CommandActionResult,
} from './commandRunner';
import { createXrefPlaceState } from './blockXrefCommands';
import { commandStepCommaRole, resolveCommandComma } from './commandStepComma';

type Step = { pt: { x: number; y: number } } | { text: string; cursor?: { x: number; y: number } };

function apply(doc: CadDocument, r: CommandActionResult): { st: ActiveCommandState | null; doc: CadDocument } {
  return { st: r.nextState ?? null, doc: r.docPatch ? r.docPatch(doc) : doc };
}

function docWithLine(): CadDocument {
  const doc = createBlankDocument();
  const line = { ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity;
  doc.entities = [line];
  return doc;
}

function docWithRect(): CadDocument {
  const doc = createBlankDocument();
  const poly = {
    ...makeBaseProps(doc),
    type: 'polyline' as const,
    vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }],
    closed: true,
  } as CadEntity;
  doc.entities = [poly];
  return doc;
}

function docWithArc(): CadDocument {
  const doc = createBlankDocument();
  const arc = {
    ...makeBaseProps(doc),
    type: 'arc' as const,
    center: { x: 0, y: 0 },
    radius: 50,
    startAngle: 0,
    endAngle: Math.PI / 2,
    clockwise: false,
  } as CadEntity;
  doc.entities = [arc];
  return doc;
}

function docWithTwoLines(): CadDocument {
  const doc = createBlankDocument();
  const l1 = { ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity;
  const l2 = { ...makeBaseProps(doc), type: 'line' as const, p1: { x: 100, y: 0 }, p2: { x: 100, y: 100 } } as CadEntity;
  doc.entities = [l1, l2];
  return doc;
}

function docWithSlot(): CadDocument {
  let doc = createBlankDocument();
  let r = apply(doc, startCommand('SLOT', doc, new Set()));
  r = apply(r.doc, handleCommandPoint(r.st!, { x: 0, y: 0 }, r.doc, 2));
  r = apply(r.doc, handleCommandPoint(r.st!, { x: 50, y: 0 }, r.doc, 2));
  return r.doc;
}

function walkToState(doc: CadDocument, cmd: string, steps: Step[], preselectAll = false): { doc: CadDocument; state: ActiveCommandState } {
  const sel = new Set(preselectAll ? doc.entities.map((e) => e.id) : []);
  let r = apply(doc, startCommand(cmd, doc, sel));
  let cur = r.doc;
  for (const s of steps) {
    const st = r.st!;
    const res = 'pt' in s ? handleCommandPoint(st, s.pt, cur, 2) : handleCommandInput(st, s.text, cur, s.cursor ?? null, 2);
    r = apply(cur, res);
    cur = r.doc;
  }
  return { doc: cur, state: r.st! };
}

function runTyped(state: ActiveCommandState, doc: CadDocument, text: string, mode: TypedCommaMode) {
  return withTypedCommaMode(mode, () => handleCommandInput(state, text, doc, { x: 150, y: 0 }, 2));
}

describe('FILLET: only the first object prompt accepts both a radius and a point', () => {
  const corner = () => {
    const doc = docWithTwoLines();
    doc.entities = doc.entities.map(e => e.type === 'line'
      ? { ...e, p1: { ...e.p1, y: e.p1.y + 5 }, p2: { ...e.p2, y: e.p2.y + 5 } } : e);
    return walkToState(doc, 'FILLET', []);
  };
  function read(doc: CadDocument, state: ActiveCommandState, saved: TypedCommaMode | null, text = '12,5') {
    return resolveCommandComma(state, saved, mode => {
      const { result, readings } = runTyped(state, doc, text, mode);
      return { result, readings, refused: !!result.logs?.some(l => l.startsWith('Invalid input')) };
    });
  }

  it('asks before interpreting an ambiguous pair, including after a radius change', () => {
    const { doc, state } = corner();
    const changed = handleCommandInput(state, '8', doc, null, 2).nextState!;
    for (const prompt of [state, changed]) {
      expect(read(doc, prompt, null).decision.kind).toBe('ask');
      expect(commandStepCommaRole(prompt)).toBe('number-or-point');
      expect(read(doc, prompt, null, '12;5').decision.kind).toBe('submit');
      expect(read(doc, prompt, null, '12.5,5').decision.kind).toBe('submit');
    }
    expect(commandStepCommaRole(handleCommandInput(state, 'P', doc, null, 2).nextState!)).toBe('point');
    expect(commandStepCommaRole(handleCommandInput(state, 'R', doc, null, 2).nextState!)).toBe('number-only');
  });

  it('keeps script and separator picks, and uses the decimal radius after a refused second pick', () => {
    const { doc, state } = corner();
    for (const pick of [
      handleCommandInput(state, '12,5', doc, null, 2),
      read(doc, state, 'separator').trial.result,
      read(doc, state, 'decimal', '12;5').trial.result,
    ]) expect(pick.nextState).toMatchObject({ step: 1, entityIds: [doc.entities[0].id] });
    const radius = read(doc, state, 'decimal').trial.result;
    expect(radius.nextState).toMatchObject({ step: 0, numbers: [12.5], entityIds: [] });
    const updated = radius.docPatch!(doc);
    expect(updated.settings.filletRadius).toBe(12.5);
    const second = runTyped(radius.nextState!, updated, '100;50', 'decimal').result.nextState!;
    expect(second.entityIds).toEqual([doc.entities[1].id]);
    expect(commandStepCommaRole(second)).toBe('point');
    const rejected = read(updated, second, 'decimal');
    expect(rejected.decision.kind).toBe('refuse');
    expect(rejected.trial.result.docPatch).toBeUndefined();
    expect(second.entityIds).toEqual([doc.entities[1].id]);
    const finish = runTyped(second, updated, '12;5', 'decimal').result;
    expect(finish.pushUndo).toBe(true);
    expect(finish.docPatch!(updated).entities.find(e => e.type === 'arc')).toMatchObject({ radius: 12.5 });
  });
});

describe('komma-forvalg-tal-01: single-number steps never misread a comma-pair as a point or click', () => {
  it('RECTANG Dimensions (width & height): 80,5 in separator mode must NOT draw an 80x5 rectangle', () => {
    const { doc, state } = walkToState(createBlankDocument(), 'RECTANG', [{ pt: { x: 0, y: 0 } }, { text: 'D' }]);
    expect(commandStepCommaRole(state)).toBe('number-only');
    const sep = runTyped(state, doc, '80,5', 'separator');
    expect(sep.result.docPatch).toBeUndefined();
    expect(sep.result.nextState?.mode).toBe('DIM_W');
    expect(sep.readings[0]).toMatchObject({ raw: '80,5', as: 'point', ambiguous: true });

    const dec = runTyped(state, doc, '80,5', 'decimal');
    expect(dec.result.nextState?.mode).toBe('DIM_H');
    expect(dec.result.nextState?.numbers?.[3]).toBeCloseTo(80.5, 9);

    const hState = dec.result.nextState!;
    expect(commandStepCommaRole(hState)).toBe('number-only');
    const hSep = runTyped(hState, doc, '45,25', 'separator');
    expect(hSep.result.docPatch).toBeUndefined();
    expect(hSep.result.nextState?.mode).toBe('DIM_H');

    const hDec = runTyped(hState, doc, '45,25', 'decimal');
    const created = apply(doc, hDec.result).doc.entities[0] as Extract<CadEntity, { type: 'polyline' }>;
    expect(created.type).toBe('polyline');
    expect(created.vertices[2].x).toBeCloseTo(80.5, 9);
    expect(created.vertices[2].y).toBeCloseTo(45.25, 9);
  });

  it('OFFSET distance: 12,5 picks the object at (12,5) when the comma separates x and y, asks when unset, is 12.5 with the decimal mark', () => {
    const doc = createBlankDocument();
    // A line passing right through (12, 5). The step asks for a distance OR the object to offset, so a point typed
    // with the separator comma picks the object there, as a click would (tastatur-valg-01).
    doc.entities = [{ ...makeBaseProps(doc), type: 'line' as const, p1: { x: 0, y: 5 }, p2: { x: 50, y: 5 } } as CadEntity];
    const { state } = walkToState(doc, 'OFFSET', []);
    expect(commandStepCommaRole(state)).toBe('number-or-point');
    const sep = runTyped(state, doc, '12,5', 'separator');
    expect(sep.result.nextState?.step).toBe(1);
    expect(sep.result.nextState?.entityIds?.length).toBe(1);
    expect(sep.readings[0]).toMatchObject({ raw: '12,5', as: 'point', ambiguous: true });
    // Not chosen yet: the one-time question opens instead of guessing.
    expect(decideTypedComma(sep.readings, null, commandStepCommaRole(state))).toEqual({ kind: 'ask' });

    const dec = runTyped(state, doc, '12,5', 'decimal');
    expect(dec.result.nextState?.numbers?.[0]).toBeCloseTo(12.5, 9);

    // Outside typed mode (scripts/LISP): coordinate pick at (12,5) still picks the object as before!
    const scriptPick = handleCommandInput(state, '12,5', doc, null, 2);
    expect(scriptPick.nextState?.step).toBe(1);
    expect(scriptPick.nextState?.entityIds?.length).toBe(1);
  });

  it('95,5, 52,25 and 95,5, are NEVER parsed as point (95, 5) and produce clear hint examples', () => {
    expect(parseCadInput('95,5,').kind).not.toBe('point');
    expect(parseCadInput('95,5, 52,25').kind).not.toBe('point');
    for (const mode of ['separator', 'decimal'] as const) {
      const r1 = withTypedCommaMode(mode, () => parseCadInput('95,5,'));
      expect(r1.result.kind).not.toBe('point');
      expect(r1.readings.some((r) => r.as === 'rejected')).toBe(true);
      const r2 = withTypedCommaMode(mode, () => parseCadInput('95,5, 52,25'));
      expect(r2.result.kind).not.toBe('point');
      expect(r2.readings.some((r) => r.as === 'rejected')).toBe(true);
    }
    expect(suggestCommaHintExamples('95,5, 52,25')).toEqual({
      number: '95.5',
      semicolon: '95,5;52,25',
      dotCoord: '95.5,52.25',
    });
    expect(suggestCommaHintExamples('80,5').number).toBe('80.5');
    // Real 3D coordinate with valid z still works outside decimal mode:
    expect(parseCadInput('12,5,0')).toEqual({ kind: 'point', point: { x: 12, y: 5 } });
    expect(parseCadInput('12,5,3')).toEqual({ kind: 'point', point: { x: 12, y: 5 } });
  });

  it('all number-only steps across the engine refuse comma-pairs in separator mode and accept decimals in decimal mode', () => {
    const cases: Array<{ name: string; build: () => { doc: CadDocument; state: ActiveCommandState }; input: string }> = [
      { name: 'RECTANG chamfer', build: () => walkToState(createBlankDocument(), 'RECTANG', [{ text: 'C' }]), input: '2,5' },
      { name: 'RECTANG fillet', build: () => walkToState(createBlankDocument(), 'RECTANG', [{ text: 'F' }]), input: '2,5' },
      { name: 'RECTANG rotation', build: () => walkToState(createBlankDocument(), 'RECTANG', [{ text: 'R' }]), input: '12,5' },
      { name: 'CIRCLE TTR radius', build: () => walkToState(docWithTwoLines(), 'CIRCLE', [{ text: 'TTR' }, { pt: { x: 50, y: 0 } }, { pt: { x: 100, y: 50 } }]), input: '12,5' },
      { name: 'FILLET radius', build: () => walkToState(docWithTwoLines(), 'FILLET', [{ text: 'R' }]), input: '2,5' },
      { name: 'FILLETRAD radius', build: () => {
        const doc = docWithArc();
        (doc.entities[0] as unknown as { filletMemory?: unknown }).filletMemory = { line1Id: 'a', line2Id: 'b', corner: { x: 0, y: 0 }, radius: 10 };
        return { doc, state: { name: 'FILLETRAD', step: 1, entityIds: [doc.entities[0].id], prompt: 'FILLETRAD: Enter new fillet radius:', options: [], points: [] } };
      }, input: '5,5' },
      { name: 'CHAMFER D1', build: () => walkToState(docWithTwoLines(), 'CHAMFER', [{ text: 'D' }]), input: '2,5' },
      { name: 'CHAMFER D2', build: () => walkToState(docWithTwoLines(), 'CHAMFER', [{ text: 'D' }, { text: '3' }]), input: '2,5' },
      { name: 'ROTATE REF_BASE degrees', build: () => walkToState(docWithLine(), 'ROTATE', [{ pt: { x: 0, y: 0 } }, { text: 'R' }], true), input: '12,5' },
      { name: 'POLYGON sides', build: () => walkToState(createBlankDocument(), 'POLYGON', []), input: '6,5' },
      { name: 'LENGTHEN delta', build: () => walkToState(docWithLine(), 'LENGTHEN', [{ text: 'DE' }]), input: '12,5' },
      { name: 'LENGTHEN percent', build: () => walkToState(docWithLine(), 'LENGTHEN', [{ text: 'P' }]), input: '12,5' },
      { name: 'LENGTHEN total', build: () => walkToState(docWithLine(), 'LENGTHEN', [{ text: 'T' }]), input: '12,5' },
      { name: 'TEXT height', build: () => walkToState(createBlankDocument(), 'TEXT', [{ text: 'H' }]), input: '3,5' },
      { name: 'ARCTEXT height', build: () => walkToState(docWithArc(), 'ARCTEXT', [{ pt: { x: 50, y: 0 } }, { text: 'ABC' }]), input: '4,5' },
      { name: 'MLINE width', build: () => walkToState(createBlankDocument(), 'MLINE', [{ text: 'W' }]), input: '12,5' },
      { name: 'UCS angle', build: () => walkToState(createBlankDocument(), 'UCS', [{ text: 'A' }]), input: '12,5' },
      { name: 'XLINE angle', build: () => walkToState(createBlankDocument(), 'XLINE', [{ text: 'A' }]), input: '12,5' },
      { name: 'DONUT inside', build: () => walkToState(createBlankDocument(), 'DONUT', [{ text: 'D' }]), input: '12,5' },
      { name: 'DONUT outside', build: () => walkToState(createBlankDocument(), 'DONUT', [{ text: 'D' }, { text: '5' }]), input: '12,5' },
      { name: 'DIMLINEAR R_ANGLE', build: () => walkToState(createBlankDocument(), 'DIMLINEAR', [{ pt: { x: 0, y: 0 } }, { pt: { x: 100, y: 0 } }, { text: 'R' }]), input: '12,5' },
      { name: 'DIVIDE segments', build: () => walkToState(docWithLine(), 'DIVIDE', [{ pt: { x: 50, y: 0 } }]), input: '4,5' },
      { name: 'MEASURE interval', build: () => walkToState(docWithLine(), 'MEASURE', [{ pt: { x: 50, y: 0 } }]), input: '12,5' },
      { name: 'PEDIT width', build: () => walkToState(docWithRect(), 'PEDIT', [{ text: 'W' }], true), input: '2,5' },
      { name: '-ARRAY rows', build: () => walkToState(docWithLine(), '-ARRAY', [{ text: 'R' }], true), input: '2,5' },
      { name: '-ARRAY row spacing', build: () => walkToState(docWithLine(), '-ARRAY', [{ text: 'R' }, { text: '2' }, { text: '2' }], true), input: '12,5' },
      { name: '-ARRAY col spacing', build: () => walkToState(docWithLine(), '-ARRAY', [{ text: 'R' }, { text: '2' }, { text: '2' }, { text: '20' }], true), input: '12,5' },
      { name: '-ARRAY polar fill angle', build: () => walkToState(docWithLine(), '-ARRAY', [{ text: 'PO' }, { pt: { x: 0, y: 0 } }, { text: '4' }], true), input: '45,5' },
      { name: '-ARRAY path distance', build: () => {
        const doc = docWithTwoLines();
        const sel = new Set([doc.entities[0].id]);
        let r = apply(doc, startCommand('-ARRAY', doc, sel));
        r = apply(r.doc, handleCommandInput(r.st!, 'PA', r.doc, null, 2));
        r = apply(r.doc, handleCommandPoint(r.st!, { x: 100, y: 50 }, r.doc, 2));
        r = apply(r.doc, handleCommandInput(r.st!, 'D', r.doc, null, 2));
        return { doc: r.doc, state: r.st! };
      }, input: '12,5' },
      { name: 'PLACEBLOCK scale', build: () => {
        const doc = createBlankDocument();
        doc.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [] };
        const st0 = createPlaceBlockCommandState('B');
        return { doc, state: handleCommandInput(st0, 'S', doc, null, 2).nextState! };
      }, input: '2,5' },
      { name: 'PLACEBLOCK rotate', build: () => {
        const doc = createBlankDocument();
        doc.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [] };
        const st0 = createPlaceBlockCommandState('B');
        return { doc, state: handleCommandInput(st0, 'A', doc, null, 2).nextState! };
      }, input: '12,5' },
      { name: 'XATTACH scale', build: () => {
        const doc = createBlankDocument();
        const xref = { ...makeBaseProps(doc), type: 'xref' as const, name: 'X', fileName: 'x.dxf', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, entities: [] } as unknown as Parameters<typeof createXrefPlaceState>[0];
        const st0 = createXrefPlaceState(xref, 'x.dxf');
        return { doc, state: handleCommandInput(st0, 'S', doc, null, 2).nextState! };
      }, input: '2,5' },
      { name: 'XATTACH rotate', build: () => {
        const doc = createBlankDocument();
        const xref = { ...makeBaseProps(doc), type: 'xref' as const, name: 'X', fileName: 'x.dxf', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, entities: [] } as unknown as Parameters<typeof createXrefPlaceState>[0];
        const st0 = createXrefPlaceState(xref, 'x.dxf');
        return { doc, state: handleCommandInput(st0, 'R', doc, null, 2).nextState! };
      }, input: '12,5' },
      { name: 'SPIRAL turns', build: () => walkToState(createBlankDocument(), 'SPIRAL', [{ text: 'T' }]), input: '2,5' },
      { name: 'CETRANSPARENCY', build: () => walkToState(createBlankDocument(), 'CETRANSPARENCY', []), input: '12,5' },
      { name: 'SKETCH smooth', build: () => walkToState(createBlankDocument(), 'SKETCH', [{ text: 'TOL' }]), input: '2,5' },
      { name: 'SYMOFFSET distance', build: () => walkToState(docWithLine(), 'SYMOFFSET', []), input: '12,5' },
      { name: 'SLOT width', build: () => walkToState(createBlankDocument(), 'SLOT', [{ text: 'W' }]), input: '12,5' },
      { name: 'SLOTEQUAL width', build: () => walkToState(docWithSlot(), 'SLOTEQUAL', [], true), input: '12,5' },
      { name: 'HPGAPTOL tolerance', build: () => walkToState(createBlankDocument(), 'HPGAPTOL', []), input: '0,5' },
      { name: 'CALIBRATE true distance', build: () => walkToState(docWithLine(), 'CALIBRATE', [{ pt: { x: 0, y: 0 } }, { pt: { x: 100, y: 0 } }], true), input: '80,5' },
      { name: 'ISOPROJECT cylinder radius', build: () => walkToState(docWithRect(), 'ISOPROJECT', [{ text: 'CYLINDER' }], true), input: '25,5' },
      { name: 'DOGBONE bit diameter', build: () => walkToState(docWithRect(), 'DOGBONE', [], true), input: '6,5' },
      { name: 'KERFCOMP kerf width', build: () => walkToState(docWithRect(), 'KERFCOMP', [], true), input: '0,5' },
      { name: 'FINDBLOCKS tolerance', build: () => {
        const doc = docWithRect();
        return { doc, state: { name: 'FINDBLOCKS', step: 0, mode: 'TOL', entityIds: [doc.entities[0].id], numbers: [0.001, 0.001], prompt: 'FINDBLOCKS: Enter tolerance:', options: [], points: [] } };
      }, input: '0,5' },
      { name: 'CANNOSCALE', build: () => walkToState(createBlankDocument(), 'CANNOSCALE', []), input: '2,5' },
      { name: 'SIMPLIFYCURVES tolerance', build: () => walkToState(docWithRect(), 'SIMPLIFYCURVES', [], true), input: '0,5' },
    { name: 'DIMSCALE', build: () => walkToState(createBlankDocument(), 'DIMSCALE', []), input: '2,5' },
      { name: 'DCHORIZ value', build: () => walkToState(docWithLine(), 'DCHORIZ', [], true), input: '80,5' },
      { name: 'SKETCHDIM value', build: () => walkToState(docWithLine(), 'SKETCHDIM', [{ pt: { x: 50, y: 0 } }, { pt: { x: 50, y: 20 } }]), input: '80,5' },
    ];

    for (const c of cases) {
      const { doc, state } = c.build();
      expect([c.name, commandStepCommaRole(state)]).toEqual([c.name, 'number-only']);
      const sep = runTyped(state, doc, c.input, 'separator');
      // Never mutate doc or advance to next step on a comma-pair in separator mode!
      expect([c.name, 'sep-no-docPatch', sep.result.docPatch === undefined]).toEqual([c.name, 'sep-no-docPatch', true]);
      expect([c.name, 'sep-same-step', sep.result.nextState?.mode === state.mode && sep.result.nextState?.step === state.step]).toEqual([c.name, 'sep-same-step', true]);
      expect([c.name, 'sep-reading', sep.readings.some((r) => r.as === 'point' && r.ambiguous)]).toEqual([c.name, 'sep-reading', true]);
      expect([c.name, 'unset-asks', decideTypedComma(sep.readings, null, 'number-only').kind]).toEqual([c.name, 'unset-asks', 'ask']);
      expect([c.name, 'sep-refuses', decideTypedComma(sep.readings, 'separator', 'number-only')]).toEqual([c.name, 'sep-refuses', { kind: 'refuse', reason: 'separator-number-only' }]);

      const dec = runTyped(state, doc, c.input, 'decimal');
      expect([c.name, 'dec-reading', dec.readings.some((r) => r.as === 'number')]).toEqual([c.name, 'dec-reading', true]);
    }
  });

  it.each(['2,5:1', '1:2,5', '2,5/1'])('CANNOSCALE honours the comma setting in %s', (input) => {
    const { state, doc } = walkToState(createBlankDocument(), 'CANNOSCALE', []);
    expect(runTyped(state, doc, input, 'separator').result.docPatch).toBeUndefined();
    const decimal = runTyped(state, doc, input, 'decimal').result;
    expect(decimal.docPatch).toBeDefined();
    expect(decimal.logs?.[0]).toContain(input.startsWith('1:') ? '1:2.5' : '2.5:1');
  });

  it('point-capable number steps (CIRCLE, ELLIPSE, POLYGON, SCALE, ROTATE, ARC, SPIRAL) still accept real points in separator mode', () => {
    const cases: Array<{ name: string; build: () => { doc: CadDocument; state: ActiveCommandState } }> = [
      { name: 'CIRCLE radius', build: () => walkToState(createBlankDocument(), 'CIRCLE', [{ pt: { x: 100, y: 100 } }]) },
      { name: 'CIRCLE diameter', build: () => walkToState(createBlankDocument(), 'CIRCLE', [{ pt: { x: 100, y: 100 } }, { text: 'D' }]) },
      { name: 'ELLIPSE other axis', build: () => walkToState(createBlankDocument(), 'ELLIPSE', [{ pt: { x: 100, y: 100 } }, { pt: { x: 150, y: 100 } }]) },
      { name: 'POLYGON radius', build: () => walkToState(createBlankDocument(), 'POLYGON', [{ text: '6' }, { pt: { x: 100, y: 100 } }]) },
      { name: 'SCALE factor', build: () => walkToState(docWithLine(), 'SCALE', [{ pt: { x: 100, y: 100 } }], true) },
      { name: 'DIMEDIT angle', build: () => {
        const doc = createBlankDocument();
        doc.entities.push({ ...makeBaseProps(doc), type: 'dimension', dimType: 'aligned',
          p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 25 } });
        return walkToState(doc, 'DIMEDIT', [], true);
      } },
      { name: 'SCALE REF_BASE', build: () => walkToState(docWithLine(), 'SCALE', [{ pt: { x: 100, y: 100 } }, { text: 'R' }], true) },
      { name: 'SCALE REF_SECOND', build: () => walkToState(docWithLine(), 'SCALE', [{ pt: { x: 100, y: 100 } }, { text: 'R' }, { pt: { x: 0, y: 0 } }], true) },
      { name: 'SCALE REF_NEW', build: () => walkToState(docWithLine(), 'SCALE', [{ pt: { x: 100, y: 100 } }, { text: 'R' }, { text: '50' }], true) },
      { name: 'ROTATE angle', build: () => walkToState(docWithLine(), 'ROTATE', [{ pt: { x: 100, y: 100 } }], true) },
      { name: 'ROTATE REF_NEW', build: () => walkToState(docWithLine(), 'ROTATE', [{ pt: { x: 100, y: 100 } }, { text: 'R' }, { text: '30' }], true) },
      { name: 'ARC SER radius', build: () => walkToState(createBlankDocument(), 'ARC', [{ text: 'SER' }, { pt: { x: 0, y: 0 } }, { pt: { x: 10, y: 0 } }]) },
      { name: 'ARC SCA angle', build: () => walkToState(createBlankDocument(), 'ARC', [{ text: 'SCA' }, { pt: { x: 0, y: 0 } }, { pt: { x: 50, y: 0 } }]) },
      { name: 'SPIRAL inner radius', build: () => walkToState(createBlankDocument(), 'SPIRAL', [{ pt: { x: 100, y: 100 } }]) },
      { name: 'HATCH P scale', build: () => walkToState(createBlankDocument(), 'HATCH', [{ text: 'P' }, { text: 'ANSI31' }]) },
      { name: 'HATCH P angle', build: () => walkToState(createBlankDocument(), 'HATCH', [{ text: 'P' }, { text: 'ANSI31' }, { text: '2' }]) },
      { name: 'SPIRAL outer radius', build: () => walkToState(createBlankDocument(), 'SPIRAL', [{ pt: { x: 100, y: 100 } }, { text: '10' }]) },
    ];

    for (const c of cases) {
      const { doc, state } = c.build();
      expect([c.name, commandStepCommaRole(state)]).toEqual([c.name, 'number-or-point']);
      const sep = runTyped(state, doc, '12,5', 'separator');
      expect([c.name, 'unset-asks', decideTypedComma(sep.readings, null, 'number-or-point').kind]).toEqual([c.name, 'unset-asks', 'ask']);
      expect([c.name, 'sep-submits-point', decideTypedComma(sep.readings, 'separator', 'number-or-point')]).toEqual([c.name, 'sep-submits-point', { kind: 'submit', mode: 'separator' }]);
      const dec = runTyped(state, doc, '12,5', 'decimal');
      expect([c.name, 'dec-number', dec.readings.some((r) => r.as === 'number' && r.value === 12.5)]).toEqual([c.name, 'dec-number', true]);
    }
  });

  it('decideTypedComma refuses comma-pairs on number-only steps when separator is chosen, and refuses invalid 4-part coords', () => {
    const amb = [{ raw: '80,5', as: 'point' as const, point: { x: 80, y: 5 }, ambiguous: true }];
    expect(decideTypedComma(amb, null, 'number-only')).toEqual({ kind: 'ask' });
    expect(decideTypedComma(amb, 'separator', 'number-only')).toEqual({ kind: 'refuse', reason: 'separator-number-only' });
    expect(decideTypedComma(amb, null, 'number-or-point')).toEqual({ kind: 'ask' });
    expect(decideTypedComma(amb, 'separator', 'number-or-point')).toEqual({ kind: 'submit', mode: 'separator' });
    expect(decideTypedComma(amb, null, 'point')).toEqual({ kind: 'submit', mode: 'separator' });
    // Non-ambiguous point (@10,5) on number-only step is refused even when unset:
    const nonAmb = [{ raw: '@10,5', as: 'point' as const, point: { x: 10, y: 5 }, ambiguous: false }];
    expect(decideTypedComma(nonAmb, null, 'number-only')).toEqual({ kind: 'refuse', reason: 'separator-number-only' });
    // Invalid comma list like "95,5, 52,25": refused in every mode!
    const rej = [{ raw: '95,5, 52,25', as: 'rejected' as const }];
    expect(decideTypedComma(rej, null, 'point', false, false)).toEqual({ kind: 'refuse', reason: 'separator-invalid-coord' });
    expect(decideTypedComma(rej, 'separator', 'point', false, false)).toEqual({ kind: 'refuse', reason: 'separator-invalid-coord' });
    expect(decideTypedComma(rej, 'decimal', 'point', false, false)).toEqual({ kind: 'refuse' });
    expect(promptExpectsNumber('RECTANG Specify length (width X):')).toBe(true);
  });

  it('guard: every numeric prompt in src/engine/*.ts belongs to a classified command so a new single-number step cannot slip through', () => {
    const ENGINE_SOURCES = import.meta.glob<string>(['./**/*.ts', '!./**/*.test.ts'], { eager: true, query: '?raw', import: 'default' });
    // Every command that produces a prompt matching promptExpectsNumber must be explicitly accounted for here.
    const COVERED_COMMANDS = new Set([
      'RECTANG', 'OFFSET', 'CIRCLE', 'FILLET', 'FILLETRAD', 'CHAMFER', 'SCALE', 'ROTATE', 'ELLIPSE', 'POLYGON',
      'ARC', '-ARRAY', 'LENGTHEN', 'TEXT', 'ARCTEXT', 'DIMLINEAR', 'DIMEDIT', 'SKETCHDIM', 'DONUT', 'MLINE', 'UCS', 'XLINE',
      'DIVIDE', 'MEASURE', 'PEDIT', 'PLACEBLOCK', 'XATTACH', 'SPIRAL', 'CETRANSPARENCY', 'SKETCH', 'SYMOFFSET',
      'SLOT', 'SLOTEQUAL', 'HPGAPTOL', 'CALIBRATE', 'ISOPROJECT', 'DOGBONE', 'KERFCOMP', 'FINDBLOCKS', 'CANNOSCALE', 'DIMSCALE', 'SIMPLIFYCURVES',
      'DCHORIZ', 'DCVERT', 'DCALIGNED', 'DCDISTANCE', 'DCRADIUS', 'DCDIAMETER', 'DCANGLE',
      'HATCH',
    ]);
    // Prompt snippets that are NOT single-number steps (e.g. comma-list prompts or literal text prompts).
    const KNOWN_NON_SINGLE_NUMBER = /TCOUNT|WORKSHEET|VPLAYER|ARRAYEDIT|CUTLIST|MLEADERALIGN|DIMINSPECT/;
    const uncovered: string[] = [];

    for (const [file, code] of Object.entries(ENGINE_SOURCES)) {
      const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'prompt') {
          const rawText = node.initializer.getText(sf);
          // Replace ${...} interpolations with a neutral token so promptExpectsNumber can inspect the prompt wording.
          const plain = rawText.replace(/\$\{[^}]*\}/g, '10');
          if (promptExpectsNumber(plain) && !KNOWN_NON_SINGLE_NUMBER.test(plain)) {
            const headMatch = /[`'"]\s*(-?[A-Z]{2,})\b/.exec(plain);
            const cmd = headMatch?.[1];
            if (cmd && !COVERED_COMMANDS.has(cmd)) {
              const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
              uncovered.push(`${file}:${line} (${cmd}): ${plain.slice(0, 100)}`);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(uncovered).toEqual([]);
  });

  it('decimal mark: a point typed where one number is asked is refused, never a sum (startup-cleanup-sprog-01)', () => {
    const steps: Array<{ name: string; build: () => { doc: CadDocument; state: ActiveCommandState } }> = [
      { name: 'OFFSET distance', build: () => walkToState(docWithLine(), 'OFFSET', []) },
      { name: 'FILLET radius', build: () => walkToState(docWithTwoLines(), 'FILLET', [{ text: 'R' }]) },
      { name: 'LENGTHEN delta', build: () => walkToState(docWithLine(), 'LENGTHEN', [{ text: 'DE' }]) },
      { name: 'SCALE factor', build: () => walkToState(docWithLine(), 'SCALE', [{ pt: { x: 100, y: 100 } }], true) },
    ];
    for (const { name, build } of steps) {
      const { doc, state } = build();
      const role = commandStepCommaRole(state);
      expect(role, name).not.toBe('point');
      // Before, 50,-90 became 50.-90 = -40 here: a distance, radius, delta or factor of -40 the person never typed.
      for (const t of ['50,-90', '50,+90', '-5,-3', '@50,-90', '#50,-90', '50, -90', '10.5,-3', '12,5,-3', '50,(-90)']) {
        const run = runTyped(state, doc, t, 'decimal');
        expect(run.readings.some((r) => r.as === 'number'), `${name} ${t}`).toBe(false);
        expect(decideTypedComma(run.readings, 'decimal', role), `${name} ${t}`).toEqual({ kind: 'refuse' });
      }
      // Real arithmetic with decimal commas still gives its number.
      for (const [t, value] of [['12,5-3', 9.5], ['-(2,5+1)', -3.5]] as const) {
        const run = runTyped(state, doc, t, 'decimal');
        expect(run.readings, `${name} ${t}`).toEqual([{ raw: t, as: 'number', value }]);
      }
    }
    const { doc, state } = walkToState(docWithLine(), 'LENGTHEN', [{ text: 'DE' }]);
    expect(runTyped(state, doc, '-(2,5+1)', 'decimal').result.nextState?.numbers?.[0]).toBeCloseTo(-3.5, 9);
  });
});
