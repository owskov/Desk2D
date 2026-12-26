import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type LineEntity } from '@core/index';
import { startCommand, handleCommandInput, handleCommandPoint, type ActiveCommandState } from './commandRunner';
import { conflictResolveState } from './v3Commands';
import { classifyActiveCommandCtrlZ } from './commandUndoGuard';

function cmdState(partial: Partial<ActiveCommandState> & { name: string }): ActiveCommandState {
  return {
    step: 0,
    prompt: '',
    options: [],
    points: [],
    ...partial,
  };
}

function docWithLine(): CadDocument {
  const doc = createBlankDocument();
  const ln: LineEntity = {
    ...makeBaseProps(doc),
    id: 'l1',
    type: 'line',
    p1: { x: 0, y: 0 },
    p2: { x: 100, y: 0 },
  };
  return { ...doc, entities: [ln] };
}

describe('classifyActiveCommandCtrlZ — open CLI prompts vs drawing commands (K2)', () => {
  it('CONSTRAINT_RESOLVE only closes the conflict prompt and never undoes the previous drawing step', () => {
    const base = docWithLine();
    const doc: CadDocument = {
      ...base,
      constraints: [
        { id: 'c1', category: 'dimensional', kind: 'horizontalDist', entityIds: ['l1'], expression: '100', targetValue: 100 },
      ],
    };
    const resolve = conflictResolveState(
      'DCHORIZ',
      doc,
      { constraints: [{ id: 'c2', category: 'dimensional', kind: 'horizontalDist', entityIds: ['l1'], expression: '80', targetValue: 80 }] },
      ['c1'],
    );
    expect(resolve?.name).toBe('CONSTRAINT_RESOLVE');
    expect(classifyActiveCommandCtrlZ(resolve!)).toBe('cancel_only');
  });

  it('other open CLI confirmation, question, value, and preview prompts only close without undoing', () => {
    const openQuestionStates: Array<[string, ActiveCommandState]> = [
      ['DELCONSTRAINT CONFIRM (selected)', cmdState({ name: 'DELCONSTRAINT', step: 2, mode: 'CONFIRM', options: [{ label: 'Yes', keyword: 'YES' }, { label: 'Cancel', keyword: 'CANCEL' }], entityIds: ['l1'] })],
      ['DELCONSTRAINT CONFIRM (all)', cmdState({ name: 'DELCONSTRAINT', step: 1, mode: 'CONFIRM', options: [{ label: 'Yes', keyword: 'YES' }, { label: 'Cancel', keyword: 'CANCEL' }] })],
      ['DELCONSTRAINT PICK with Cancel', cmdState({ name: 'DELCONSTRAINT', step: 0, mode: 'PICK', options: [{ label: 'All 3…', keyword: 'ALL' }, { label: 'Cancel', keyword: 'CANCEL' }] })],
      ['AUDIT CONFIRM_DELETE', cmdState({ name: 'AUDIT', step: 0, mode: 'CONFIRM_DELETE', options: [{ label: 'Show', keyword: 'SHOW' }, { label: 'Delete', keyword: 'DELETE' }, { label: 'Keep', keyword: 'KEEP' }] })],
      ['GEOMDOCTOR CONFIRM', cmdState({ name: 'GEOMDOCTOR', step: 0, mode: 'CONFIRM', options: [{ label: 'Apply fixes', keyword: 'APPLY' }, { label: 'Cancel', keyword: 'CANCEL' }] })],
      ['CUTLIST FIXOPEN', cmdState({ name: 'CUTLIST', step: 0, mode: 'FIXOPEN', options: [{ label: 'Fix', keyword: 'FIX' }, { label: 'Cancel', keyword: 'CANCEL' }] })],
      ['CUTLIST MATERIAL', cmdState({ name: 'CUTLIST', step: 0, mode: 'MATERIAL' })],
      ['SPLINEDIT CONFIRM_FIT', cmdState({ name: 'SPLINEDIT', step: 0, mode: 'CONFIRM_FIT', options: [{ label: 'Apply', keyword: 'APPLY' }, { label: 'Cancel', keyword: 'CANCEL' }] })],
      ['SPLINEDIT options', cmdState({ name: 'SPLINEDIT', step: 0, options: [{ label: 'CV', keyword: 'CV' }, { label: 'Reverse', keyword: 'REVERSE' }] })],
      ['LAYMRG CONFIRM', cmdState({ name: 'LAYMRG', step: 2, mode: 'LAYMRG_CONFIRM', options: [{ label: 'Yes', keyword: 'Y' }, { label: 'No', keyword: 'N' }] })],
      ['LAYMRG TARGET', cmdState({ name: 'LAYMRG', step: 1, mode: 'LAYMRG_TARGET' })],
      ['DIMAUTOSPACE confirm', cmdState({ name: 'DIMAUTOSPACE', step: 0, options: [{ label: 'Move all 2', keyword: 'ALL' }, { label: 'Cancel', keyword: 'CANCEL' }] })],
      ['SMARTDIM preview', cmdState({ name: 'SMARTDIM', step: 0, mode: 'auto', options: [{ label: 'Apply', keyword: 'APPLY' }, { label: 'Cancel', keyword: 'CANCEL' }] })],
      ['BOLTHOLES preview', cmdState({ name: 'BOLTHOLES', step: 0, mode: 'PICKOBJ', options: [{ label: 'Apply', keyword: 'APPLY' }, { label: 'Cancel', keyword: 'CANCEL' }] })],
      ['DIMINSPECT options', cmdState({ name: 'DIMINSPECT', step: 1, options: [{ label: 'Apply', keyword: 'APPLY' }, { label: 'Remove', keyword: 'REMOVE' }] })],
      ['DIMBREAK choice', cmdState({ name: 'DIMBREAK', step: 0, options: [{ label: 'Automatic', keyword: 'AUTO' }, { label: 'Cancel', keyword: 'CANCEL' }] })],
      ['CONSTRAIN_PICK', cmdState({ name: 'CONSTRAIN_PICK', step: 0, options: [{ label: 'Apply', keyword: 'APPLY' }, { label: 'Cancel', keyword: 'CANCEL' }] })],
      ['DCHORIZ VALUE (noun-first)', cmdState({ name: 'DCHORIZ', step: 2, mode: 'VALUE', entityIds: ['l1'], numbers: [100] })],
      ['DCVERT VALUE', cmdState({ name: 'DCVERT', step: 2, mode: 'VALUE', entityIds: ['l1'], numbers: [60] })],
      ['DCDISTANCE VALUE', cmdState({ name: 'DCDISTANCE', step: 2, mode: 'VALUE', entityIds: ['l1'], numbers: [100] })],
      ['SKETCHDIM VALUE', cmdState({ name: 'SKETCHDIM', step: 2, mode: 'VALUE', entityIds: ['l1'], numbers: [100] })],
      ['DOFCHECK choice', cmdState({ name: 'DOFCHECK', step: 1, options: [{ label: 'Under', keyword: 'UNDER' }] })],
      ['PURE2D choice', cmdState({ name: 'PURE2D', step: 0, options: [{ label: 'Apply again', keyword: 'APPLY' }, { label: 'Turn Off', keyword: 'OFF' }] })],
      ['UNDO sub-prompt', cmdState({ name: 'UNDO', step: 0, options: [{ label: 'Control', keyword: 'C' }] })],
      ['UNDO CONTROL', cmdState({ name: 'UNDO', step: 1, mode: 'CONTROL', options: [{ label: 'All', keyword: 'ALL' }] })],
      ['UNITSWITCH', cmdState({ name: 'UNITSWITCH', step: 0, options: [{ label: 'mm', keyword: 'MM' }, { label: 'in', keyword: 'IN' }] })],
      ['TCOUNT', cmdState({ name: 'TCOUNT', step: 0, entityIds: ['t1'] })],
      ['STROKEFONT', cmdState({ name: 'STROKEFONT', step: 1, entityIds: ['t1'] })],
      ['TCASE', cmdState({ name: 'TCASE', step: 0, entityIds: ['t1'] })],
      ['GOTOURL', cmdState({ name: 'GOTOURL', step: 0, entityIds: ['l1'] })],
      ['ARCTEXT text entry', cmdState({ name: 'ARCTEXT', step: 0, entityIds: ['a1'] })],
      ['CANNOSCALE', cmdState({ name: 'CANNOSCALE', step: 0 })],
      ['CETRANSPARENCY', cmdState({ name: 'CETRANSPARENCY', step: 0 })],
      ['HPGAPTOL', cmdState({ name: 'HPGAPTOL', step: 0 })],
      ['SLOTEQUAL', cmdState({ name: 'SLOTEQUAL', step: 0, entityIds: ['s1'] })],
      ['FILLETRAD step 1', cmdState({ name: 'FILLETRAD', step: 1, entityIds: ['a1'] })],
      ['ARRAYEDIT step 1', cmdState({ name: 'ARRAYEDIT', step: 1, entityIds: ['a1'] })],
      ['DOGBONE options', cmdState({ name: 'DOGBONE', step: 0, mode: 'dogbone:auto', entityIds: ['p1'] })],
      ['KERFCOMP value', cmdState({ name: 'KERFCOMP', step: 0, entityIds: ['p1'] })],
      ['ISOPROJECT mode', cmdState({ name: 'ISOPROJECT', step: 0, mode: 'MODE', entityIds: ['l1'] })],
      ['XBIND choice', cmdState({ name: 'XBIND', step: 1, options: [{ label: 'Insert', keyword: 'INSERT' }, { label: 'Bind', keyword: 'BIND' }] })],
      ['VPLAYER', cmdState({ name: 'VPLAYER', step: 1, entityIds: ['lay1', 'vp1'] })],
      ['DRAWORDER', cmdState({ name: 'DRAWORDER', step: 0, entityIds: ['l1'] })],
      ['MLEADERALIGN', cmdState({ name: 'MLEADERALIGN', step: 1, mode: 'ALIGNX', entityIds: ['m1', 'm2'] })],
      ['WORKSHEET', cmdState({ name: 'WORKSHEET', step: 0, mode: 'geometry' })],
      ['ROOMTAG NAME', cmdState({ name: 'ROOMTAG', step: 0, mode: 'NAME' })],
      ['SPIRAL TURNS', cmdState({ name: 'SPIRAL', step: 0, mode: 'TURNS' })],
      ['SKETCH TOL', cmdState({ name: 'SKETCH', step: 0, mode: 'TOL' })],
      ['PEDIT options', cmdState({ name: 'PEDIT', step: 0, entityIds: ['p1'] })],
      ['-LAYER options', cmdState({ name: '-LAYER', step: 0 })],
      ['UCS options', cmdState({ name: 'UCS', step: 0 })],
      ['RENAME kind', cmdState({ name: 'RENAME', step: 0, mode: 'RENAME_KIND' })],
      ['FINDBLOCKS name', cmdState({ name: 'FINDBLOCKS', step: 1, mode: 'NAME' })],
      ['SELECTSIMILAR REFINE', cmdState({ name: 'SELECTSIMILAR', step: 0, mode: 'REFINE' })],
      ['SELLAYER', cmdState({ name: 'SELLAYER', step: 0 })],
      ['ATTDEF NEXT_TAG', cmdState({ name: 'ATTDEF', step: 0, mode: 'NEXT_TAG' })],
      ['PLACEENTS cancelable ghost', cmdState({ name: 'PLACEENTS', step: 0, mode: 'PLACE', options: [{ label: 'Cancel', keyword: 'CANCEL' }] })],
      ['PLACETABLE cancelable ghost', cmdState({ name: 'PLACETABLE', step: 0, options: [{ label: 'Cancel', keyword: 'CANCEL' }] })],
    ];

    for (const [label, state] of openQuestionStates) {
      expect(classifyActiveCommandCtrlZ(state), label).toBe('cancel_only');
    }
  });

  it('mid-drawing and step-0 drawing/editing commands classify accurately', () => {
    const doc = docWithLine();

    // Multi-step drawing/editing commands use step_undo even at step 0 (never silently undo prior drawing)
    for (const cmd of ['CIRCLE', 'ARC', 'RECTANG', 'MOVE', 'DCHORIZ', 'MIRROR', 'ROTATE', 'STRETCH', 'BREAK', 'DIMLINEAR']) {
      const started = startCommand(cmd, doc, new Set()).nextState!;
      expect(classifyActiveCommandCtrlZ(started), `step-0 ${cmd}`).toBe('step_undo');
    }

    // Repeating and point-by-point step-undo commands stay in command (step_undo) even at 0 steps
    for (const cmd of ['LINE', 'PLINE', 'SPLINE', 'SPLINECV', 'COPY', 'TRIM', 'EXTEND', 'FILLET', 'CHAMFER', 'OFFSET', 'LENGTHEN', 'HATCH', 'GCSMOOTH']) {
      const started = startCommand(cmd, doc, new Set()).nextState!;
      expect(classifyActiveCommandCtrlZ(started), `step-0 repeating ${cmd}`).toBe('step_undo');
    }

    // Mid-drawing LINE after placing 1st point -> step_undo
    const lineStart = startCommand('LINE', doc, new Set()).nextState!;
    const lineStep1 = handleCommandPoint(lineStart, { x: 0, y: 0 }, doc, 5).nextState!;
    expect(classifyActiveCommandCtrlZ(lineStep1)).toBe('step_undo');

    // Mid-drawing PLINE after placing 2 vertices -> step_undo
    const plStart = startCommand('PLINE', doc, new Set()).nextState!;
    const pl1 = handleCommandPoint(plStart, { x: 0, y: 0 }, doc, 5).nextState!;
    const pl2 = handleCommandPoint(pl1, { x: 20, y: 0 }, doc, 5).nextState!;
    expect(classifyActiveCommandCtrlZ(pl2)).toBe('step_undo');

    // Mid-command MOVE after placing base point -> step_undo (clears base point without cancelling MOVE)
    const mvStart = startCommand('MOVE', doc, new Set(['l1'])).nextState!;
    const mvBase = handleCommandPoint(mvStart, { x: 0, y: 0 }, doc, 5).nextState!;
    expect(classifyActiveCommandCtrlZ(mvBase)).toBe('step_undo');

    // Mid-command GCSMOOTH after clicking 1st object -> step_undo (clears first pick without leaving GCSMOOTH)
    const smStart = startCommand('GCSMOOTH', doc, new Set()).nextState!;
    const sm1 = handleCommandPoint(smStart, { x: 50, y: 0 }, doc, 5).nextState!;
    expect(classifyActiveCommandCtrlZ(sm1)).toBe('step_undo');

    // Real DELCONSTRAINT confirm generated by engine -> cancel_only
    const twoConsDoc: CadDocument = {
      ...doc,
      constraints: [
        { id: 'c1', category: 'geometric', kind: 'horizontal', entityIds: ['l1'] },
        { id: 'c2', category: 'dimensional', kind: 'horizontalDist', entityIds: ['l1'], expression: '100', targetValue: 100 },
      ],
    };
    const delRes = startCommand('DELCONSTRAINT', twoConsDoc, new Set(['l1']));
    expect(delRes.nextState?.mode).toBe('CONFIRM');
    expect(classifyActiveCommandCtrlZ(delRes.nextState!)).toBe('cancel_only');

    // Real DCHORIZ noun-first VALUE prompt -> cancel_only
    const dcVal = startCommand('DCHORIZ', doc, new Set(['l1'])).nextState!;
    expect(dcVal.mode).toBe('VALUE');
    expect(classifyActiveCommandCtrlZ(dcVal)).toBe('cancel_only');

    // Real UNITSWITCH -> cancel_only
    const unitSt = startCommand('UNITSWITCH', doc, new Set()).nextState!;
    expect(classifyActiveCommandCtrlZ(unitSt)).toBe('cancel_only');

    // Real PEDIT after picking polyline -> cancel_only
    const polyDoc: CadDocument = {
      ...doc,
      entities: [{ ...makeBaseProps(doc), id: 'p1', type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false }],
    };
    const peditSt = startCommand('PEDIT', polyDoc, new Set(['p1'])).nextState!;
    expect(classifyActiveCommandCtrlZ(peditSt)).toBe('cancel_only');

    // Real LEADER text mode after placing points -> step_undo (returns to leader points without cancelling or undoing earlier work)
    const ldr = startCommand('LEADER', doc, new Set()).nextState!;
    const ldr1 = handleCommandPoint(ldr, { x: 0, y: 0 }, doc, 5).nextState!;
    const ldr2 = handleCommandPoint(ldr1, { x: 20, y: 20 }, doc, 5).nextState!;
    const ldrText = handleCommandInput(ldr2, '', doc, null, 5).nextState!;
    expect(ldrText.mode).toBe('TEXT');
    expect(classifyActiveCommandCtrlZ(ldrText)).toBe('step_undo');
  });
});
