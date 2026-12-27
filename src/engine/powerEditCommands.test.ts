import { describe, expect, it } from 'vitest';
import { pt, sampleNurbsCurve, sampleSpline } from '@geom/index';
import {
  POWER_EDIT_RIBBON_GROUPS,
  POWER_EDIT_TOOLS,
  RIBBON_COMMAND_LOCATIONS,
  convertSplineMode,
  countDocumentZ,
  countZValues,
  formatPowerEditTooltip,
  updateAssociativeArray,
  createRectangularArray,
  createPolarArray,
  selectSimilarByCriteria,
  createBlankDocument,
  curveDeviation,
  entityBBox,
  explodeTextToPolylines,
  getFeatureSpec,
  makeBaseProps,
  missingStrokeGlyphs,
  normalizeHyperlinkUrl,
  type CadDocument,
  type CadEntity,
  type SplineEntity,
  type TextEntity,
} from '@core/index';
import {
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  isObjectPickStep,
  startCommand,
  type ActiveCommandState,
  type CommandActionResult,
} from './commandRunner';
import { cpuNow } from '../test-support/cpuTime';

function doc0(): CadDocument {
  return createBlankDocument('PowerEdit', 'mm');
}

function add(doc: CadDocument, e: Partial<CadEntity> & { id: string; type: CadEntity['type'] }): CadEntity {
  const ent = { ...makeBaseProps(doc), ...e } as CadEntity;
  doc.entities.push(ent);
  return ent;
}

function input(res: CommandActionResult, text: string, doc: CadDocument, cursor: { x: number; y: number } | null = null) {
  return handleCommandInput(res.nextState!, text, doc, cursor, 1);
}

function plate(): CadDocument {
  const doc = doc0();
  add(doc, { id: 'l1', type: 'line', p1: pt(0, 0), p2: pt(100, 0) });
  add(doc, { id: 'l2', type: 'line', p1: pt(100, 0), p2: pt(100, 50) });
  add(doc, { id: 'c1', type: 'circle', center: pt(50, 25), radius: 5 });
  add(doc, { id: 'c2', type: 'circle', center: pt(20, 25), radius: 10 });
  add(doc, { id: 't1', type: 'text', position: pt(10, 40), text: 'laser', height: 5, rotation: 0, align: 'left' } as never);
  return doc;
}

describe('Power Edit — CALIBRATE never scales the whole drawing silently (RAPPORT 2.7)', () => {
  it('asks for objects when nothing is selected and never produces a docPatch on start', () => {
    const doc = plate();
    const st = startCommand('CALIBRATE', doc, new Set());
    expect(st.docPatch).toBeUndefined();
    expect(st.nextState?.mode).toBe('SELECT');
    expect(st.nextState?.options.map((o) => o.keyword)).toContain('ALL');
    // Clicking two points while still selecting does NOT start scaling
    const click = handleCommandPoint(st.nextState!, pt(500, 500), doc, 1);
    expect(click.docPatch).toBeUndefined();
    expect(click.nextState?.mode).toBe('SELECT');
  });

  it('Whole drawing must be chosen explicitly and confirmed with a previewed result; Cancel leaves the drawing untouched', () => {
    const doc = plate();
    let res = startCommand('CALIBRATE', doc, new Set());
    res = input(res, 'ALL', doc); // explicit "Whole drawing" chip goes straight to the first point
    expect(res.nextState?.name).toBe('CALIBRATE');
    expect(res.nextState?.mode).toBe('ALL');
    expect(res.nextState?.step).toBe(0);
    expect(res.nextState?.prompt).toMatch(/WHOLE drawing, 5 objects/);
    res = handleCommandPoint(res.nextState!, pt(0, 0), doc, 1);
    res = handleCommandPoint(res.nextState!, pt(100, 0), doc, 1);
    expect(res.docPatch).toBeUndefined();
    res = input(res, '200', doc);
    expect(res.docPatch).toBeUndefined(); // still not scaled: confirmation step
    expect(res.nextState?.step).toBe(3);
    expect(res.nextState?.prompt).toMatch(/×2/);
    // Preview shows the scaled ghost
    const prev = computeCommandPreview(res.nextState, pt(0, 0), doc);
    const ghostLine = prev.entities.find((e) => e.type === 'line' && e.id === 'l1');
    expect(ghostLine && ghostLine.type === 'line' && ghostLine.p2.x).toBeCloseTo(200, 6);
    const cancelled = input(res, 'CANCEL', doc);
    expect(cancelled.docPatch).toBeUndefined();
    expect(cancelled.nextState).toBeNull();
    // A stray Enter never applies — only Apply / Y does.
    const enter = input(res, '', doc);
    expect(enter.docPatch).toBeUndefined();
    expect(enter.nextState?.step).toBe(3);
    // The confirm ghost stays visible while the mouse is on the Apply chip (cursor off the canvas).
    expect(computeCommandPreview(res.nextState, null, doc).entities.length).toBe(5);
    const applied = input(res, 'APPLY', doc);
    const after = applied.docPatch!(doc);
    const l1 = after.entities.find((e) => e.id === 'l1');
    expect(l1?.type === 'line' && l1.p2.x).toBeCloseTo(200, 6);
  });

  it('Whole drawing includes hidden layers, skips locked layers (like every modify command), and says so', () => {
    const doc = plate();
    doc.layers.push({ ...doc.layers[0], name: 'OFFLAYER', visible: false }, { ...doc.layers[0], name: 'LOCKED', locked: true });
    add(doc, { id: 'h1', type: 'line', layer: 'OFFLAYER', p1: pt(0, 10), p2: pt(10, 10) });
    add(doc, { id: 'k1', type: 'line', layer: 'LOCKED', p1: pt(0, 20), p2: pt(10, 20) });
    let res = input(startCommand('CALIBRATE', doc, new Set()), 'ALL', doc);
    expect(res.nextState?.entityIds).toHaveLength(6);
    expect(res.nextState?.prompt).toMatch(/WHOLE drawing, 6 objects/);
    expect(res.logs?.join(' ')).toMatch(/6 objects, incl\. 1 on hidden layers, 1 on a locked layer skipped/);
    res = handleCommandPoint(res.nextState!, pt(0, 0), doc, 1);
    res = handleCommandPoint(res.nextState!, pt(100, 0), doc, 1);
    res = input(res, '200', doc);
    const applied = input(res, 'Y', doc);
    const after = applied.docPatch!(doc);
    const h1 = after.entities.find((e) => e.id === 'h1');
    const k1 = after.entities.find((e) => e.id === 'k1');
    expect(h1?.type === 'line' && h1.p2.x).toBeCloseTo(20, 6);
    expect(k1?.type === 'line' && k1.p2.y).toBeCloseTo(20, 6); // locked: untouched
    expect(applied.selection?.has('h1')).toBe(false); // hidden objects are not left selected
  });

  it('refuses out-of-range factors instead of writing broken coordinates', () => {
    const doc = plate();
    let res = startCommand('CALIBRATE', doc, new Set(['l1']));
    res = handleCommandPoint(res.nextState!, pt(0, 0), doc, 1);
    res = handleCommandPoint(res.nextState!, pt(100, 0), doc, 1);
    const huge = input(res, '1e308', doc);
    expect(huge.nextState?.step).toBe(2);
    expect(huge.logs?.join(' ')).toMatch(/out of range/);
    expect(input(res, '1e-12', doc).nextState?.step).toBe(2);
  });

  it('noun-first scales only the selected objects', () => {
    const doc = plate();
    let res = startCommand('CALIBRATE', doc, new Set(['l1']));
    expect(res.nextState?.mode).toBe('SEL');
    res = handleCommandPoint(res.nextState!, pt(0, 0), doc, 1);
    res = handleCommandPoint(res.nextState!, pt(100, 0), doc, 1);
    res = input(res, '50', doc);
    const after = input(res, 'APPLY', doc).docPatch!(doc);
    const l1 = after.entities.find((e) => e.id === 'l1');
    const l2 = after.entities.find((e) => e.id === 'l2');
    expect(l1?.type === 'line' && l1.p2.x).toBeCloseTo(50, 6);
    expect(l2?.type === 'line' && l2.p2.y).toBeCloseTo(50, 6); // untouched
  });

  it('explains locked and fixed noun-first selections and keeps only eligible objects', () => {
    const doc = plate();
    doc.layers.push({ ...doc.layers[0], name: 'LOCKED', locked: true });
    add(doc, { id: 'locked', layer: 'LOCKED', type: 'line', p1: pt(0, -20), p2: pt(100, -20) });
    doc.constraints = [{ id: 'fx', kind: 'fix', entityIds: ['l1'] } as never];
    for (const [id, reason] of [['locked', /on (?:a )?locked layers?/], ['l1', /held by a Fix constraint/]] as const) {
      const rejected = startCommand('CALIBRATE', doc, new Set([id]));
      expect(rejected.logs?.join(' ')).toMatch(reason);
      expect(rejected.nextState?.mode).toBe('SELECT');
      expect(rejected.docPatch).toBeUndefined();
    }
    const mixed = startCommand('CALIBRATE', doc, new Set(['locked', 'l1', 'l2']));
    expect(mixed.logs?.join(' ')).toMatch(/1 on a locked layer and 1 held by a Fix constraint/);
    expect(mixed.selection).toEqual(new Set(['l2']));
    expect(mixed.nextState?.entityIds).toEqual(['l2']);
  });

  it('invalidates calibration when a target is protected, changed or added during confirmation', () => {
    const doc = plate();
    let active = input(startCommand('CALIBRATE', doc, new Set()), 'ALL', doc);
    active = input(input(active, '0,0', doc), '100,0', doc);
    const preview = input(active, '200', doc);
    const locked = { ...doc, layers: doc.layers.map((layer) => ({ ...layer, locked: true })) };
    const fixed = { ...doc, constraints: [{ id: 'fx', kind: 'fix', entityIds: ['l1'] } as never] };
    const added = { ...doc, entities: [...doc.entities, { ...doc.entities[0], id: 'new' }] };
    const moved = { ...doc, entities: [{ ...doc.entities[0], p1: pt(15, 20) }, ...doc.entities.slice(1)] };
    const delayed = input(preview, 'APPLY', doc).docPatch!;
    expect(input(active, '200', locked).logs?.join(' ')).toMatch(/on (?:a )?locked layers?/);
    for (const [drawing, reason] of [
      [locked, /on (?:a )?locked layers?/],
      [fixed, /held by a Fix constraint/],
      [added, /objects to scale have changed/],
      [moved, /objects to scale have changed/],
    ] as const) {
      const rejected = input(preview, 'APPLY', drawing);
      expect(rejected.logs?.join(' ')).toMatch(reason);
      expect(rejected.nextState).toBeNull();
      expect(rejected.docPatch).toBeUndefined();
      expect(delayed(drawing)).toBe(drawing);
    }
  });
});

describe('Power Edit — SPLINEDIT Fit/CV switch keeps the curve (RAPPORT 2.8)', () => {
  const fitSpline = (closed: boolean): SplineEntity => ({
    ...makeBaseProps(doc0()),
    id: 'sp',
    type: 'spline',
    mode: 'fit',
    closed,
    points: [pt(0, 0), pt(30, 40), pt(70, -10), pt(120, 30), pt(160, 0)],
  });

  it('explains why a locked spline cannot be edited in either selection order', () => {
    const doc = doc0();
    doc.layers.push({ ...doc.layers[0], name: 'LOCKED', locked: true });
    const curve = { ...fitSpline(false), layer: 'LOCKED' };
    doc.entities.push(curve);

    const verbFirst = startCommand('SPLINEDIT', doc, new Set());
    const clicked = handleCommandPoint(verbFirst.nextState!, pt(0, 0), doc, 2);
    const nounFirst = startCommand('SPLINEDIT', doc, new Set([curve.id]));
    for (const result of [clicked, nounFirst]) {
      expect(result.logs?.join(' ')).toMatch(/on a locked layer.*Unlock its layer or pick an unlocked spline/);
      expect(result.nextState?.mode).toBe('SELECT');
      expect(result.docPatch).toBeUndefined();
    }
  });

  it('invalidates the fit preview if a spline is locked, constrained, moved to another layer or deleted', () => {
    const doc = doc0();
    const layer = { ...doc.layers[0], name: 'SOURCE' };
    doc.layers.push(layer);
    const spline: SplineEntity = { ...fitSpline(false), mode: 'cv', degree: 3, layer: layer.name };
    doc.entities.push(spline);
    const edit = startCommand('SPLINEDIT', doc, new Set([spline.id]));
    const preview = input(edit, 'FIT', doc);
    expect(preview.nextState?.mode).toBe('CONFIRM_FIT');
    const locked = { ...doc, layers: [doc.layers[0], { ...layer, locked: true }] };
    const fixed = { ...doc, constraints: [{ id: 'fx', kind: 'fix', entityIds: [spline.id] } as never] };
    const reassigned = { ...doc, layers: [doc.layers[0]], entities: [{ ...spline, layer: doc.layers[0].name }] };
    const deleted = { ...doc, entities: [] };
    const delayed = input(preview, 'APPLY', doc).docPatch!;
    for (const [drawing, reason] of [
      [locked, /on a locked layer/],
      [fixed, /remove them first \(DELCONSTRAINT\)/],
      [reassigned, /spline changed after the preview/],
      [deleted, /spline no longer exists/],
    ] as const) {
      const rejected = input(preview, 'APPLY', drawing);
      expect(rejected.nextState).toBeNull();
      expect(rejected.docPatch).toBeUndefined();
      expect(rejected.logs?.join(' ')).toMatch(reason);
      expect(delayed(drawing)).toBe(drawing);
    }
    expect(input(edit, 'REVERSE', locked).logs?.join(' ')).toMatch(/on a locked layer/);
    expect(input(edit, 'CLOSE', locked).docPatch).toBeUndefined();
  });

  it('Fit -> Control points is exact (open and closed)', () => {
    for (const closed of [false, true]) {
      const sp = fitSpline(closed);
      const conv = convertSplineMode(sp, 'cv');
      expect(conv.entity.mode).toBe('cv');
      const before = sampleSpline(sp.points, closed, 32);
      const after = sampleNurbsCurve(conv.entity.points, 3, conv.entity.knots, undefined, closed, 32);
      expect(curveDeviation(before, after)).toBeLessThan(1e-6);
    }
  });

  it('Control points -> Fit stays within 0.01 % of the curve size, and Fit -> CV -> Fit round-trips', () => {
    const cv: SplineEntity = { ...fitSpline(false), mode: 'cv', degree: 3 };
    const conv = convertSplineMode(cv, 'fit');
    expect(conv.entity.mode).toBe('fit');
    expect(conv.maxDeviation).toBeLessThanOrEqual(conv.tolerance);
    const roundTrip = convertSplineMode(convertSplineMode(fitSpline(false), 'cv').entity, 'fit');
    expect(roundTrip.maxDeviation).toBeLessThan(1e-6);
    expect(roundTrip.entity.points).toHaveLength(5);
  });

  it('SPLINEDIT › Fit points via the command keeps the shape and asks for a spline verb-first', () => {
    const doc = doc0();
    doc.entities.push({ ...fitSpline(false), mode: 'cv', degree: 3 });
    const pick = startCommand('SPLINEDIT', doc, new Set());
    expect(pick.nextState?.mode).toBe('SELECT');
    const st = handleCommandPoint(pick.nextState!, pt(0, 0), doc, 2);
    expect(st.nextState?.name).toBe('SPLINEDIT');
    expect(st.nextState?.prompt).toMatch(/Choose how to edit the spline/);
    expect(st.logs?.join(' ')).toMatch(/curve passes through fit points/);
    const preview = input(st, 'FIT', doc);
    expect(preview.nextState?.prompt).toMatch(/5 control points → \d+ fit points/);
    expect(preview.docPatch).toBeUndefined();
    expect(input(preview, '', doc).docPatch).toBeUndefined();
    expect(input(preview, 'CANCEL', doc).docPatch).toBeUndefined();
    expect(computeCommandPreview(preview.nextState!, null, doc).entities).toHaveLength(1);
    const res = input(preview, 'APPLY', doc);
    const after = res.docPatch!(doc).entities.find((e) => e.id === 'sp') as SplineEntity;
    const before = sampleNurbsCurve(doc.entities[0].type === 'spline' ? doc.entities[0].points : [], 3, undefined, undefined, false, 128);
    const now = sampleSpline(after.points, false, 32);
    expect(curveDeviation(before, now)).toBeLessThan(0.02); // 0.01 % of a 170 mm curve
  });

  it('refines the ends of the five-control-point review curve with fewer grips', () => {
    const curve: SplineEntity = {
      ...fitSpline(false), mode: 'cv', degree: 3,
      points: [pt(400, 300), pt(450, 360), pt(520, 290), pt(580, 350), pt(640, 310)],
      knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
    };
    const result = convertSplineMode(curve, 'fit');
    expect(result.maxDeviation).toBeLessThanOrEqual(result.tolerance);
    expect(result.entity.points.length).toBeLessThan(65);
  });
});

describe('Power Edit — ISOPROJECT and NCOPY place results with a ghost (RAPPORT 2.9 / 2.10)', () => {
  it('ISOPROJECT asks for objects verb-first (no studio), previews a ghost and places it where clicked', () => {
    const doc = plate();
    const st = startCommand('ISOPROJECT', doc, new Set());
    expect(st.openDialog).toBeUndefined();
    expect(st.nextState?.mode).toBe('SELECT');
    let res = handleCommandPoint(st.nextState!, pt(50, 0), doc, 1);
    res = input(res, '', doc);
    expect(res.nextState?.mode).toBe('MODE');
    res = input(res, 'TOP', doc);
    expect(res.nextState?.mode).toBe('PLACE');
    expect(res.docPatch).toBeUndefined();
    const prev = computeCommandPreview(res.nextState, pt(500, 500), doc);
    expect(prev.entities.length).toBeGreaterThan(0);
    const placed = handleCommandPoint(res.nextState!, pt(500, 500), doc, 1);
    const after = placed.docPatch!(doc);
    const created = after.entities.filter((e) => placed.selection!.has(e.id));
    expect(created.length).toBeGreaterThan(0);
    const bb = entityBBox(created[0], after);
    expect((bb.minX + bb.maxX) / 2).toBeCloseTo(500, 0);
  });

  it('ISOPROJECT keeps the ghost until a point is chosen, even with the legacy Beside input', () => {
    const doc = plate();
    const st = startCommand('ISOPROJECT', doc, new Set(['l1', 'l2', 'c1', 'c2']));
    const place = input(st, '', doc);
    expect(place.nextState?.options.some((o) => o.keyword === 'BESIDE')).toBe(false);
    for (const key of ['', 'BESIDE', 'B']) {
      const result = input(place, key, doc);
      expect(result.docPatch).toBeUndefined();
      expect(result.nextState?.mode).toBe('PLACE');
    }
    expect(isObjectPickStep(place.nextState!)).toBe(false);
  });

  it('projects nested, transformed block geometry, preserves hidden geometry and uses the same preview for placement', () => {
    const doc = doc0();
    const base = makeBaseProps(doc);
    doc.blocks.Part = { name: 'Part', basePoint: pt(2, 0), entities: [
      { ...base, type: 'line', id: 'edge', p1: pt(2, 0), p2: pt(12, 0) },
      { ...base, type: 'circle', id: 'hole', center: pt(7, 0), radius: 1 },
      { ...base, type: 'circle', id: 'hidden', center: pt(100, 200), radius: 30, visible: false },
    ] };
    doc.blocks.Pair = { name: 'Pair', basePoint: pt(0, 0), entities: [
      { ...base, type: 'insert', id: 'inner', blockName: 'Part', position: pt(10, 5), scaleX: 2, scaleY: 2, rotation: Math.PI / 2 },
    ] };
    add(doc, { id: 'outer', type: 'insert', blockName: 'Pair', position: pt(50, 20), scaleX: 1, scaleY: 1, rotation: 0 });
    const place = input(startCommand('ISOPROJECT', doc, new Set(['outer'])), 'TOP', doc);
    expect(place.nextState?.ghostEntities?.map(e => e.type)).toEqual(['line', 'ellipse']);
    const target = pt(400, 200);
    const preview = computeCommandPreview(place.nextState!, target, doc).entities;
    const commit = handleCommandPoint(place.nextState!, target, doc, 1);
    expect(commit.pushUndo).toBe(true);
    const after = commit.docPatch!(doc);
    expect(after.entities[0]).toBe(doc.entities[0]);
    expect(after.entities.slice(1).map(e => entityBBox(e, after))).toEqual(preview.map(e => entityBBox(e, doc)));
    const [line, ellipse] = after.entities.slice(1);
    if (line.type !== 'line' || ellipse.type !== 'ellipse') throw Error('Wrong projection');
    expect(Math.abs(line.p2.x - line.p1.x)).toBeCloseTo(10 * Math.sqrt(3));
    expect(Math.abs(line.p2.y - line.p1.y)).toBeCloseTo(10);
    expect(ellipse.center.x).toBeCloseTo(400);
    expect(ellipse.center.y).toBeCloseTo(200);
    expect(input(place, 'REPLACE', doc).docPatch).toBeUndefined();
  });

  it('NCOPY: verb-first block pick, nested subset, base -> second point with ghost; block stays', () => {
    const doc = doc0();
    doc.blocks.BESLAG = {
      name: 'BESLAG',
      basePoint: pt(0, 0),
      entities: [
        { ...makeBaseProps(doc), id: 'b1', type: 'line', p1: pt(0, 0), p2: pt(10, 0) },
        { ...makeBaseProps(doc), id: 'b2', type: 'circle', center: pt(5, 5), radius: 2 },
      ],
    };
    add(doc, { id: 'ins', type: 'insert', blockName: 'BESLAG', position: pt(100, 100), scaleX: 1, scaleY: 1, rotation: 0 } as never);
    let res = startCommand('NCOPY', doc, new Set());
    expect(res.nextState?.mode).toBe('SELECT');
    res = handleCommandPoint(res.nextState!, pt(105, 100), doc, 1);
    expect(res.nextState?.mode).toBe('BASE');
    res = input(res, 'PICK', doc);
    expect(isObjectPickStep(res.nextState)).toBe(true);
    res = handleCommandPoint(res.nextState!, pt(107, 105), doc, 1); // the circle (rim)
    expect(res.nextState?.entityIds).toHaveLength(1);
    res = input(res, '', doc);
    expect(isObjectPickStep(res.nextState)).toBe(false); // base point: OSNAP on
    res = handleCommandPoint(res.nextState!, pt(100, 100), doc, 1);
    expect(res.nextState?.options).toEqual([]);
    const ghost = computeCommandPreview(res.nextState, pt(300, 100), doc);
    expect(ghost.entities).toHaveLength(1);
    const done = handleCommandPoint(res.nextState!, pt(300, 100), doc, 1);
    const after = done.docPatch!(doc);
    const circle = after.entities.find((e) => e.type === 'circle');
    expect(circle?.type === 'circle' && circle.center.x).toBeCloseTo(305, 6);
    expect(after.entities.some((e) => e.id === 'ins')).toBe(true);
  });
});

describe('Power Edit — verb-first selection for every object command (AGENTS §7.1)', () => {
  const cases: Array<[string, string, { x: number; y: number }]> = [
    ['SELECTSIMILAR', 'c1', { x: 55, y: 25 }],
    ['REVERSE', 'l1', { x: 50, y: 0 }],
    ['TCASE', 't1', { x: 12, y: 40 }],
    ['TXTEXP', 't1', { x: 12, y: 40 }],
    ['GOTOURL', 'l1', { x: 50, y: 0 }],
  ];
  for (const [cmd, id, at] of cases) {
    it(`${cmd} without selection asks to pick on the canvas and continues after the pick`, () => {
      const doc = plate();
      const st = startCommand(cmd, doc, new Set());
      expect(st.nextState?.mode).toBe('SELECT');
      expect(st.nextState?.prompt).toMatch(new RegExp(`^${cmd}:`));
      const picked = handleCommandPoint(st.nextState!, at, doc, 2);
      const next = picked.nextState?.mode === 'SELECT' ? input(picked, '', doc) : picked;
      expect(next.nextState?.mode).not.toBe('SELECT');
      expect(next.logs?.join(' ') ?? '').not.toMatch(/first\./);
      if (next.nextState?.entityIds) expect(next.nextState.entityIds).toContain(id);
    });
  }

  it('wrong object types are rejected with a clear message instead of ending the command', () => {
    const doc = plate();
    const st = startCommand('TCASE', doc, new Set());
    const miss = handleCommandPoint(st.nextState!, pt(50, 0), doc, 2); // a line
    expect(miss.nextState?.mode).toBe('SELECT');
    expect(miss.logs?.[0]).toMatch(/cannot be used here/);
  });

  it('BURST and SLOTEQUAL also ask instead of dead-ending', () => {
    const doc = plate();
    for (const cmd of ['BURST', 'SLOTEQUAL']) {
      const st = startCommand(cmd, doc, new Set());
      expect(st.nextState?.mode).toBe('SELECT');
    }
  });

  it('typed SELECT keywords never leak into the command (TCASE "ALL" is select-all, not a case mode)', () => {
    const doc = plate();
    let res = startCommand('TCASE', doc, new Set());
    res = input(res, 'ALL', doc);
    expect(res.nextState?.mode).toBe('SELECT');
    res = input(res, '', doc);
    expect(res.nextState?.name).toBe('TCASE');
    expect(res.nextState?.entityIds).toContain('t1');
  });
});

describe('Power Edit — selection helpers', () => {
  it('SELLAYER asks for a layer and selects the layer of the clicked object', () => {
    const doc = plate();
    doc.layers.push({ ...doc.layers[0], name: 'HOLES' });
    (doc.entities.find((e) => e.id === 'c1') as CadEntity).layer = 'HOLES';
    (doc.entities.find((e) => e.id === 'c2') as CadEntity).layer = 'HOLES';
    const st = startCommand('SELLAYER', doc, new Set());
    expect(st.nextState?.options.some((o) => o.keyword === 'HOLES')).toBe(true);
    expect(isObjectPickStep(st.nextState)).toBe(true);
    const res = handleCommandPoint(st.nextState!, pt(55, 25), doc, 1);
    expect([...res.selection!].sort()).toEqual(['c1', 'c2']);
    expect([...input(st, 'holes', doc).selection!].sort()).toEqual(['c1', 'c2']);
  });

  it('SELECTSIMILAR can be refined by size', () => {
    const doc = plate();
    const st = startCommand('SELECTSIMILAR', doc, new Set(['c1']));
    expect([...st.selection!].sort()).toEqual(['c1', 'c2']);
    const bySize = input(st, 'SIZE', doc);
    expect([...bySize.selection!]).toEqual(['c1']);
  });
});

describe('Power Edit — clear texts (RAPPORT §4)', () => {
  it('FLATTEN reports Z values removed, and says so when there is nothing to flatten', () => {
    const doc = plate();
    const none = startCommand('FLATTEN', doc, new Set());
    expect(none.docPatch).toBeUndefined();
    expect(none.logs?.[0]).toMatch(/Nothing to flatten/);
    const l1 = doc.entities[0] as CadEntity & { type: 'line' };
    (l1.p1 as { z?: number }).z = 5;
    (l1.p2 as { z?: number }).z = 7;
    expect(countZValues(doc.entities)).toEqual({ zValues: 2, objects: 1 });
    const res = startCommand('FLATTEN', doc, new Set());
    expect(res.logs?.[0]).toMatch(/Removed 2 Z values from 1 object/);
  });

  it('PURE2D flattens a block once without changing the source or opting into future imports', () => {
    const doc = doc0();
    doc.blocks.Part = { name: 'Part', basePoint: pt(0, 0), entities: [
      { ...makeBaseProps(doc), type: 'line', id: 'edge', p1: { ...pt(0, 0), z: 7 }, p2: pt(10, 0) } as CadEntity,
    ] };
    const once = input(startCommand('PURE2D', doc, new Set()), '', doc);
    const flat = once.docPatch!(doc);
    expect(countDocumentZ(doc).zValues).toBe(1);
    expect(countDocumentZ(flat).zValues).toBe(0);
    expect(flat.settings.enforcePure2D).toBeFalsy();
    expect(once.pushUndo).toBe(true);
    expect(once.logs?.join(' ')).not.toContain('now ON');
  });

  it('PURE2D logs its prefix, explains the setting, and can turn it off', () => {
    const doc = plate();
    const start = startCommand('PURE2D', doc, new Set());
    expect(start.docPatch).toBeUndefined();
    expect(start.nextState?.options.map(o => o.keyword)).toEqual(['ONCE', 'ON']);
    expect(input(start, '', doc).docPatch).toBeUndefined();
    const res = input(start, 'ON', doc);
    expect(res.logs?.every((l) => l.startsWith('PURE2D:'))).toBe(true);
    expect(res.logs?.join(' ')).toMatch(/Enforce pure 2D" is now ON/);
    expect(start.nextState?.prompt).toContain('DXF/DWG');
    expect(res.pure2DImports).toBe(true);
    expect(res.docPatch).toBeUndefined();
    expect(input(start, 'ONCE', doc).pure2DImports).toBeUndefined();
    // Opening an old project cannot opt this installation in.
    doc.settings.enforcePure2D = true;
    expect(startCommand('PURE2D', doc, new Set()).nextState?.options[0].keyword).toBe('ONCE');
  });

  it('GOTOURL normalizes, rejects unsafe schemes and can open an existing link', () => {
    expect(normalizeHyperlinkUrl('desk2d.com').url).toBe('https://desk2d.com');
    expect(normalizeHyperlinkUrl('http://x.dk').url).toBe('http://x.dk');
    expect(normalizeHyperlinkUrl('about:blank').url).toBeNull();
    expect(normalizeHyperlinkUrl('javascript:alert(1)').url).toBeNull();
    expect(normalizeHyperlinkUrl('localhost:8080/x').url).toBe('https://localhost:8080/x');
    const doc = plate();
    const st = startCommand('GOTOURL', doc, new Set(['l1']));
    const bad = input(st, 'about:blank', doc);
    expect(bad.nextState?.name).toBe('GOTOURL');
    const ok = input(st, 'example.com', doc);
    const linked = ok.docPatch!(doc);
    expect(linked.entities.find((e) => e.id === 'l1')?.url).toBe('https://example.com');
    expect(ok.logs?.[0]).toMatch(/To open it/);
    const st2 = startCommand('GOTOURL', linked, new Set(['l1']));
    expect(st2.nextState?.options.map((o) => o.keyword)).toEqual(['OPEN', 'REMOVE']);
    expect(input(st2, 'OPEN', linked).openUrl).toBe('https://example.com');
  });

  it('SYMOFFSET prompt follows the typed distance and says how to finish', () => {
    const doc = plate();
    const st = startCommand('SYMOFFSET', doc, new Set());
    const typed = input(st, '15', doc);
    expect(typed.nextState?.prompt).toMatch(/distance 15 to each side/);
    const done = handleCommandPoint(typed.nextState!, pt(50, 0), doc, 2);
    expect(done.nextState?.prompt).toMatch(/Enter \/ Esc to finish/);
  });

  it('SLOT shows the same width in prompt and log', () => {
    const doc = plate();
    const st = startCommand('SLOT', doc, new Set());
    const w = String(doc.settings.slotWidth);
    expect(doc.settings.slotWidth).toBe(20);
    expect(st.nextState?.prompt).toContain(`width ${w}`);
    expect(st.logs?.[0]).toContain(`Width is ${w}`);
  });

  it('SLOT width changes preserve straight and arc picks and block drawing until a valid width is entered', () => {
    const doc = doc0();
    const start = () => startCommand('SLOT', doc, new Set());
    const point = (res: CommandActionResult, x: number, y: number) => handleCommandPoint(res.nextState!, pt(x, y), doc, 1);
    const straight = input(point(start(), 0, 0), 'W', doc);
    expect(point(straight, 40, 0).docPatch).toBeUndefined();
    expect(computeCommandPreview(straight.nextState!, pt(40, 0), doc).entities).toHaveLength(0);
    const resized = input(straight, '16', doc);
    expect(resized.nextState?.prompt).toMatch(/width 16.*second slot center/);
    const straightSlot = point(resized, 40, 0).docPatch!(doc).entities[0];
    expect(straightSlot.type === 'polyline' && straightSlot.slotMeta?.width).toBe(16);

    const picking = point(point(input(start(), 'A', doc), 0, 0), 30, 0);
    const arc = input(picking, 'W', doc);
    expect(point(arc, 0, 30).nextState).toBe(arc.nextState);
    expect(input(arc, '80', doc).logs?.join(' ')).toMatch(/smaller width.*picked radius/);
    const resizedArc = input(arc, '12', doc);
    expect(resizedArc.nextState?.prompt).toMatch(/Arc, width 12.*arc slot end/);
    expect(resizedArc.nextState?.points).toEqual(picking.nextState?.points);
    const arcSlot = point(resizedArc, 0, 30).docPatch!(doc).entities[0];
    expect(arcSlot.type === 'polyline' && arcSlot.slotMeta).toMatchObject({
      kind: 'arc', width: 12, arcCenter: pt(0, 0), center1: pt(30, 0),
    });
  });

  it('ARRAYEDIT opens the Array dialog in edit mode instead of a comma-only prompt', () => {
    const doc = plate();
    (doc.entities[0] as CadEntity).arrayMeta = { arrayId: 'arr_x', kind: 'rect', rows: 2, cols: 3, rowSpacing: 10, colSpacing: 10 };
    const res = startCommand('ARRAYEDIT', doc, new Set(['l1']));
    expect(res.openDialog).toBe('array');
    expect(res.dialogTab).toBe('edit:arr_x');
    expect(res.logs?.join(' ')).not.toMatch(/arr_x/);
  });

  it('TXTEXP has Danish letters and warns about characters it cannot draw', () => {
    expect(missingStrokeGlyphs('æøa\u030a ÆØÅ ×²³µμ⌀')).toEqual([]);
    expect(missingStrokeGlyphs('A©B')).toEqual(['©']);
    const doc = doc0();
    const style = { type: 'text', position: pt(0, 0), height: 5, rotation: 0, align: 'left' } as const;
    add(doc, { ...style, id: 'supported', text: 'æøå ÆØÅ ×²³µ' });
    add(doc, { ...style, id: 'unsupported', text: 'A©B' });
    add(doc, { ...style, id: 'blank', text: '\t\n' });
    const res = startCommand('TXTEXP', doc, new Set(['supported', 'unsupported', 'blank']));
    const after = res.docPatch!(doc);
    expect(res.logs?.join(' ')).toMatch(/Kept text with unsupported characters \("©"\)/);
    expect(after.entities.filter((e) => e.type === 'text').map((e) => e.id)).toEqual(['unsupported', 'blank']);
    expect(after.entities.filter((e) => e.type === 'polyline').length).toBeGreaterThan(15);
    expect(startCommand('TXTEXP', doc, new Set(['unsupported'])).docPatch).toBeUndefined();
  });

  it('TXTEXP keeps Danish small letters small and recognises both micro symbols', () => {
    const doc = doc0();
    const strokes = (text: string) => explodeTextToPolylines({
      ...makeBaseProps(doc), id: 'to-engrave', type: 'text', text,
      position: pt(0, 0), height: 10, rotation: 0, align: 'left',
    }).map((stroke) => stroke.vertices);
    expect(strokes('blåbær kør')).not.toEqual(strokes('BLÅBÆR KØR'));
    for (const letter of 'BLÅBÆR') {
      const ys = strokes(letter).flat().map((p) => p.y);
      expect(Math.min(...ys)).toBe(0);
      expect(Math.max(...ys)).toBeGreaterThanOrEqual(10);
    }
    for (const letter of 'æøå') expect(Math.max(...strokes(letter).flat().map((p) => p.y))).toBeLessThan(10);
    expect(strokes('25 μm')).toEqual(strokes('25 µm'));
  });

  it('TXTEXP preserves the insertion alignment of older text without an align field', () => {
    const doc = doc0();
    const legacy = { ...makeBaseProps(doc), id: 'legacy', type: 'text', text: 'TEST', position: pt(30, 20), height: 10, rotation: 0 } as const;
    const vertices = (text: TextEntity) => explodeTextToPolylines(text).map((stroke) => stroke.vertices);
    const oldStrokes = vertices(legacy as TextEntity);
    expect(oldStrokes).toEqual(vertices({ ...legacy, align: 'left' }));
    expect(oldStrokes[0][0].x).toBeGreaterThanOrEqual(legacy.position.x);
    expect(vertices({ ...legacy, align: 'right' })[0][0].x).toBeLessThan(legacy.position.x);
  });
});

describe('Power Edit — Ribbon catalog (RAPPORT §3 7.4 / 2.11)', () => {
  it('every one of the 30 commands has exactly one Tools-tab button and columns hold at most 3 buttons', () => {
    const group = getFeatureSpec('power_edit_tools');
    const cmds = POWER_EDIT_TOOLS.map((t) => t.cmd);
    expect(new Set(cmds).size).toBe(cmds.length);
    expect([...cmds].sort()).toEqual([...group.commands].sort());
    for (const g of POWER_EDIT_RIBBON_GROUPS) for (const col of g.columns) expect(col.length).toBeLessThanOrEqual(3);
    for (const c of cmds) expect(RIBBON_COMMAND_LOCATIONS[c]?.[0]).toEqual({ location: 'poweredit', feature: 'power_edit_tools' });
  });

  it('labels are full words (no Break1Pt / TxtExp / SelSimilar abbreviations) and tooltips say when to use the tool', () => {
    for (const t of POWER_EDIT_TOOLS) {
      expect(t.label).not.toMatch(/1Pt|TxtExp|SelSimilar|NCopy|IsoProj/);
      expect(t.when.length).toBeGreaterThan(30);
    }
  });
});

describe('Power Edit — council round 10 fixes', () => {
  it('CALIBRATE never offers or counts objects held by a Fix constraint', () => {
    const doc = plate();
    doc.constraints = [{ id: 'fx', kind: 'fix', entityIds: [doc.entities[0].id] } as never];
    const res = startCommand('CALIBRATE', doc, new Set(doc.entities.map((e) => e.id)));
    expect(res.nextState?.entityIds).not.toContain(doc.entities[0].id);
    const all = input(startCommand('CALIBRATE', doc, new Set()), 'ALL', doc);
    expect(all.nextState?.entityIds).not.toContain(doc.entities[0].id);
    expect(all.logs?.join(' ')).toMatch(/1 held by a Fix constraint skipped/);
    doc.layers.push({ ...doc.layers[0], name: 'LOCKED', locked: true });
    add(doc, { id: 'locked', layer: 'LOCKED', type: 'line', p1: pt(0, -20), p2: pt(100, -20) });
    const select = startCommand('CALIBRATE', doc, new Set()).nextState!;
    const fixedPick = handleCommandPoint(select, pt(35, 0), doc, 1);
    const lockedPick = handleCommandPoint(select, pt(35, -20), doc, 1);
    expect(fixedPick.logs?.join(' ')).toMatch(/held by a Fix constraint/);
    expect(lockedPick.logs?.join(' ')).toMatch(/on a locked layer/);
    expect(fixedPick.nextState?.entityIds).toEqual([]);
    expect(lockedPick.nextState?.entityIds).toEqual([]);
  });

  it('ARRAYEDIT clears paper-space dimension links to removed copies and counts them', () => {
    const doc = doc0();
    const meta = { arrayId: 'arr_l', kind: 'rect' as const, rows: 1, cols: 3, rowSpacing: 10, colSpacing: 20, sourceIds: ['q0'] };
    for (let i = 0; i < 3; i++) add(doc, { id: `q${i}`, type: 'circle', center: pt(i * 20, 0), radius: 2, arrayMeta: meta } as never);
    const paperDim = { ...makeBaseProps(doc), id: 'pd', type: 'dimension', dimType: 'radius', p1: pt(40, 0), p2: pt(42, 0), textPos: pt(45, 5), assocRef1: { entityId: 'q2', pointRole: 'center' } } as unknown as CadEntity;
    doc.layouts = [{ ...(doc.layouts[0] ?? {}), paperEntities: [paperDim] } as never, ...doc.layouts.slice(1)];
    const out = updateAssociativeArray(doc, 'arr_l', { cols: 2 });
    expect(out.detached?.dimensions).toBe(1);
    const pd = out.doc.layouts[0].paperEntities?.[0];
    expect(pd && pd.type === 'dimension' ? pd.assocRef1 : 'x').toBeUndefined();
  });
});

describe('Power Edit — council round 7 fixes', () => {
  const build = (doc: CadDocument, src: CadEntity[], meta: Record<string, unknown>, copies: CadEntity[]) => {
    const m = { arrayId: 'arr_7', ...meta, sourceIds: src.map((e) => e.id) } as never;
    for (const e of [...src, ...copies]) add(doc, { ...e, arrayMeta: m } as never);
    return doc;
  };

  it('ARRAYEDIT accepts an untouched array of a line + its associative dimension (fresh copy ids are mapped)', () => {
    const doc = doc0();
    const line = { ...makeBaseProps(doc), id: 'L', type: 'line', p1: pt(0, 0), p2: pt(40, 0) } as CadEntity;
    const dim = { ...makeBaseProps(doc), id: 'D', type: 'dimension', dimType: 'aligned', p1: pt(0, 0), p2: pt(40, 0), textPos: pt(20, 10), assocRef1: { entityId: 'L', pointRole: 'p1' }, assocRef2: { entityId: 'L', pointRole: 'p2' } } as unknown as CadEntity;
    build(doc, [line, dim], { kind: 'rect', rows: 1, cols: 3, rowSpacing: 10, colSpacing: 60 }, createRectangularArray([line, dim], 1, 3, 10, 60));
    const out = updateAssociativeArray(doc, 'arr_7', { cols: 4 });
    expect(out.error).toBeUndefined();
    expect(out.itemCount).toBe(8);
  });

  it('ARRAYEDIT refuses a 0.5-unit move far from the origin and a copy moved into another group', () => {
    const doc = doc0();
    const c = { ...makeBaseProps(doc), id: 'c', type: 'circle', center: pt(1e9, 1e9), radius: 2 } as CadEntity;
    build(doc, [c], { kind: 'rect', rows: 2, cols: 2, rowSpacing: 10, colSpacing: 10 }, createRectangularArray([c], 2, 2, 10, 10));
    expect(updateAssociativeArray(doc, 'arr_7', {}).error).toBeUndefined();
    const moved = { ...doc, entities: doc.entities.map((e, i) => (i === 2 && e.type === 'circle' ? { ...e, center: pt(e.center.x + 0.5, e.center.y) } : e)) };
    expect(updateAssociativeArray(moved, 'arr_7', { rows: 3 }).error).toMatch(/moved or edited/);
    const grouped = { ...doc, entities: doc.entities.map((e, i) => (i === 3 ? { ...e, groupId: 'grp_user' } : e)) };
    expect(updateAssociativeArray(grouped, 'arr_7', { rows: 3 }).error).toMatch(/moved or edited/);
  });

  it('ARRAYEDIT finds the real center of a polar array that was moved as a whole', () => {
    const doc = doc0();
    const l = { ...makeBaseProps(doc), id: 'pl', type: 'line', p1: pt(40, 0), p2: pt(50, 0) } as CadEntity;
    build(doc, [l], { kind: 'polar', center: pt(0, 0), count: 6, fillAngleDeg: 360, rotateItems: true }, createPolarArray([l], pt(0, 0), 6, 360, true, doc));
    const moved = { ...doc, entities: doc.entities.map((e) => (e.type === 'line' ? { ...e, p1: pt(e.p1.x + 100, e.p1.y), p2: pt(e.p2.x + 100, e.p2.y) } : e)) };
    const out = updateAssociativeArray(moved, 'arr_7', { count: 8 });
    expect(out.error).toBeUndefined();
    expect(out.movedCenter?.x).toBeCloseTo(100, 6);
    expect(out.movedCenter?.y).toBeCloseTo(0, 6);
    const st = startCommand('ARRAYEDIT', moved, new Set(['pl']));
    expect(st.logs?.join(' ')).toMatch(/moved after it was made/);
  });

  it('ARRAYEDIT also finds the center of a moved partial polar array (arc)', () => {
    for (const [fill, count] of [[90, 4], [180, 3], [270, 5], [90, 2], [360, 3], [90, 3], [60, 3], [180, 4]]) {
      const doc = doc0();
      const l = { ...makeBaseProps(doc), id: 'pl', type: 'line', p1: pt(40, 0), p2: pt(50, 0) } as CadEntity;
      build(doc, [l], { kind: 'polar', center: pt(0, 0), count, fillAngleDeg: fill, rotateItems: true }, createPolarArray([l], pt(0, 0), count, fill, true, doc));
      const moved = { ...doc, entities: doc.entities.map((e) => (e.type === 'line' ? { ...e, p1: pt(e.p1.x + 100, e.p1.y - 30), p2: pt(e.p2.x + 100, e.p2.y - 30) } : e)) };
      const out = updateAssociativeArray(moved, 'arr_7', { count: count + 1 });
      expect(out.error, `${fill}°/${count}`).toBeUndefined();
      expect(out.movedCenter?.x).toBeCloseTo(100, 6);
      expect(out.movedCenter?.y).toBeCloseTo(-30, 6);
    }
  });

  it('ARRAYEDIT keeps the ids of copies that stay, so dimensions on them stay attached; warns when they are removed', () => {
    const doc = doc0();
    const c = { ...makeBaseProps(doc), id: 'c', type: 'circle', center: pt(0, 0), radius: 2 } as CadEntity;
    build(doc, [c], { kind: 'rect', rows: 1, cols: 3, rowSpacing: 10, colSpacing: 20 }, createRectangularArray([c], 1, 3, 10, 20));
    const lastCopy = doc.entities[2];
    add(doc, { id: 'dim', type: 'dimension', dimType: 'radius', p1: pt(40, 0), p2: pt(42, 0), textPos: pt(45, 5), assocRef1: { entityId: lastCopy.id, pointRole: 'center' } } as never);
    const same = updateAssociativeArray(doc, 'arr_7', {});
    expect(same.doc.entities.some((e) => e.id === lastCopy.id)).toBe(true);
    expect(same.detached).toBeUndefined();
    const grown = updateAssociativeArray(doc, 'arr_7', { cols: 5 });
    expect(grown.doc.entities.some((e) => e.id === lastCopy.id)).toBe(true);
    const shrunk = updateAssociativeArray(doc, 'arr_7', { cols: 2 });
    expect(shrunk.detached).toEqual({ dimensions: 1, hatches: 0, constraints: 0 });
    const dimAfter = shrunk.doc.entities.find((e) => e.id === 'dim');
    expect(dimAfter && dimAfter.type === 'dimension' ? dimAfter.assocRef1 : 'x').toBeUndefined();
  });

  it('ARRAYEDIT refuses a copy moved into the group of the original', () => {
    const doc = doc0();
    const c = { ...makeBaseProps(doc), id: 'g0', type: 'circle', center: pt(0, 0), radius: 2, groupId: 'grp_src' } as CadEntity;
    build(doc, [c], { kind: 'rect', rows: 1, cols: 3, rowSpacing: 10, colSpacing: 20 }, createRectangularArray([c], 1, 3, 10, 20));
    expect(updateAssociativeArray(doc, 'arr_7', {}).error).toBeUndefined();
    const merged = { ...doc, entities: doc.entities.map((e, i) => (i === 1 ? { ...e, groupId: 'grp_src' } : e)) };
    expect(updateAssociativeArray(merged, 'arr_7', {}).error).toMatch(/moved or edited/);
  });

  it('ARRAYEDIT keeps the draw order: an object drawn between array members stays between them', () => {
    const doc = doc0();
    const c = { ...makeBaseProps(doc), id: 'c', type: 'circle', center: pt(0, 0), radius: 2 } as CadEntity;
    build(doc, [c], { kind: 'rect', rows: 1, cols: 3, rowSpacing: 10, colSpacing: 20 }, createRectangularArray([c], 1, 3, 10, 20));
    add(doc, { id: 'wipe', type: 'line', p1: pt(-5, -5), p2: pt(5, 5) });
    doc.entities.push(doc.entities.splice(1, 1)[0]); // a copy drawn on top of the line
    const before = doc.entities.map((e) => e.id);
    const same = updateAssociativeArray(doc, 'arr_7', {});
    expect(same.doc.entities.map((e) => e.id)).toEqual(before);
    const grown = updateAssociativeArray(doc, 'arr_7', { cols: 4 }).doc.entities.map((e) => e.id);
    expect(grown.slice(0, before.length)).toEqual(before);
    expect(grown.length).toBe(before.length + 1);
  });

  it('SPLINEDIT keeps the 0.01 % promise on tiny curves (no absolute tolerance floor)', () => {
    const w = Math.SQRT1_2;
    const tiny = { ...(makeBaseProps(doc0()) as object), id: 't', type: 'spline', mode: 'cv', degree: 2, closed: false, points: [pt(0.001, 0), pt(0.001, 0.001), pt(0, 0.001)], knots: [0, 0, 0, 1, 1, 1], weights: [1, w, 1] } as unknown as SplineEntity;
    const conv = convertSplineMode(tiny, 'fit');
    expect(conv.tolerance).toBeLessThan(2e-7);
    if (conv.entity.mode === 'fit' && conv.maxDeviation <= conv.tolerance) expect(conv.maxDeviation / conv.tolerance).toBeLessThanOrEqual(1);
  });

  it('GOTOURL keeps tel: and mailto: links usable (digits only, spaces, subject)', () => {
    expect(normalizeHyperlinkUrl('tel:12345678').url).toBe('tel:12345678');
    expect(normalizeHyperlinkUrl('tel:+45 12 34 56 78').url).toBe('tel:+4512345678');
    expect(normalizeHyperlinkUrl('mailto:a@b.dk?subject=Tegning nr 4').url).toBe('mailto:a@b.dk?subject=Tegning%20nr%204');
    expect(normalizeHyperlinkUrl('localhost:8080').url).toBe('https://localhost:8080');
  });
});

describe('Power Edit — council round 6 fixes', () => {
  const rect = (cols: number, extra: Partial<{ sourceIds: string[] }> = {}, x0 = 0) => {
    const doc = doc0();
    const meta = { arrayId: 'arr_6', kind: 'rect' as const, rows: 1, cols, rowSpacing: 10, colSpacing: 50, ...extra };
    for (let i = 0; i < cols; i++) add(doc, { id: `m${i}`, type: 'line', p1: pt(x0 + i * 50, 0), p2: pt(x0 + i * 50 + 10, 10), arrayMeta: meta } as never);
    return doc;
  };

  it('ARRAYEDIT never overwrites an edited copy, also with stored source ids; an untouched array updates', () => {
    const ok = rect(3, { sourceIds: ['m0'] });
    expect(updateAssociativeArray(ok, 'arr_6', {}).error).toBeUndefined();
    const edited = rect(3, { sourceIds: ['m0'] });
    edited.entities[2] = { ...edited.entities[2], color: '#ff0000' } as CadEntity;
    const out = updateAssociativeArray(edited, 'arr_6', { cols: 4 });
    expect(out.error).toMatch(/moved or edited/);
    expect(out.doc).toBe(edited);
  });

  it('ARRAYEDIT tolerance follows the array size, not the distance from the origin', () => {
    const far = rect(3, {}, 10_000_000);
    expect(updateAssociativeArray(far, 'arr_6', {}).error).toBeUndefined();
    const edited = rect(3, {}, 10_000_000);
    const l = edited.entities[1] as CadEntity & { p2: { x: number; y: number } };
    edited.entities[1] = { ...l, p2: pt(l.p2.x + 5, l.p2.y) } as CadEntity;
    expect(updateAssociativeArray(edited, 'arr_6', {}).error).toMatch(/older version/);
  });

  it('ARRAYEDIT identifies the originals of an older multi-object array', () => {
    const doc = doc0();
    const meta = { arrayId: 'arr_2', kind: 'rect' as const, rows: 1, cols: 3, rowSpacing: 10, colSpacing: 50 };
    for (let i = 0; i < 3; i++) {
      add(doc, { id: `a${i}`, type: 'line', p1: pt(i * 50, 0), p2: pt(i * 50 + 10, 0), arrayMeta: meta } as never);
      add(doc, { id: `b${i}`, type: 'circle', center: pt(i * 50, 20), radius: 3, arrayMeta: meta } as never);
    }
    doc.entities.reverse();
    const out = updateAssociativeArray(doc, 'arr_2', { cols: 4 });
    expect(out.error).toBeUndefined();
    expect(out.itemCount).toBe(8);
    expect([...(out.doc.entities[0].arrayMeta?.sourceIds ?? [])].sort()).toEqual(['a0', 'b0']);
  });

  it('GOTOURL rejects incomplete web addresses', () => {
    expect(normalizeHyperlinkUrl('https://').url).toBeNull();
    expect(normalizeHyperlinkUrl('https://bad host').url).toBeNull();
    expect(normalizeHyperlinkUrl('mailto:').url).toBeNull();
    expect(normalizeHyperlinkUrl('example.com').url).toBe('https://example.com');
  });

  it('NCOPY leaves out xref children whose layer is off in this drawing (a copy would not show)', () => {
    const doc = doc0();
    doc.layers.push({ ...doc.layers[0], name: 'HOSTOFF', visible: false });
    const kid = { ...makeBaseProps(doc), id: 'k', type: 'circle', layer: 'HOSTOFF', center: pt(0, 0), radius: 5 } as CadEntity;
    const vis = { ...makeBaseProps(doc), id: 'v', type: 'circle', center: pt(20, 0), radius: 5 } as CadEntity;
    add(doc, { id: 'xr', type: 'xref', name: 'R', fileName: 'r.dxf', position: pt(0, 0), scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true, layerOverrides: { HOSTOFF: { visible: true } }, entities: [kid, vis] } as never);
    const res = startCommand('NCOPY', doc, new Set(['xr']));
    expect(res.nextState?.ghostEntities?.length).toBe(1);
    expect(res.logs?.join(' ')).toMatch(/off or frozen (?:are|is) left out/);
  });
});

describe('Power Edit — council round 5 fixes', () => {
  it('ARRAYEDIT on an older array refuses when a copy was edited (same extents, different geometry)', () => {
    const doc = doc0();
    const meta = { arrayId: 'arr_l', kind: 'rect' as const, rows: 1, cols: 3, rowSpacing: 10, colSpacing: 50 };
    add(doc, { id: 'd0', type: 'line', p1: pt(0, 0), p2: pt(10, 10), arrayMeta: meta } as never);
    add(doc, { id: 'd50', type: 'line', p1: pt(50, 10), p2: pt(60, 0), arrayMeta: meta } as never); // mirrored by the user
    add(doc, { id: 'd100', type: 'line', p1: pt(100, 0), p2: pt(110, 10), arrayMeta: meta } as never);
    const out = updateAssociativeArray(doc, 'arr_l', { cols: 4 });
    expect(out.error).toMatch(/older version/);
    expect(out.doc).toBe(doc);
  });

  it('NCOPY follows the canvas for xrefs: unloaded references and layers hidden by the xref copy nothing', () => {
    const doc = doc0();
    const child = { ...makeBaseProps(doc), id: 'xc', type: 'circle', center: pt(0, 0), radius: 5 } as CadEntity;
    const xref = { id: 'xr', type: 'xref', name: 'R', fileName: 'r.dxf', position: pt(0, 0), scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, entities: [child] };
    add(doc, { ...xref, loaded: false } as never);
    expect(startCommand('NCOPY', doc, new Set(['xr'])).logs?.join(' ')).toMatch(/is not loaded — load it first/);
    const doc2 = doc0();
    add(doc2, { ...xref, loaded: true, layerOverrides: { [child.layer]: { visible: false } } } as never);
    expect(startCommand('NCOPY', doc2, new Set(['xr'])).nextState).toBeNull();
    const doc3 = doc0();
    add(doc3, { ...xref, loaded: true } as never);
    expect(startCommand('NCOPY', doc3, new Set(['xr'])).nextState?.mode).toBe('BASE');
  });

  it('ARRAYEDIT edits an older full-circle polar array (any member regenerates the same set)', () => {
    const doc = doc0();
    const meta = { arrayId: 'arr_pc', kind: 'polar' as const, center: pt(0, 0), count: 6, fillAngleDeg: 360, rotateItems: true };
    add(doc, { id: 'p0', type: 'line', p1: pt(40, 0), p2: pt(50, 0), arrayMeta: meta } as never);
    const built = updateAssociativeArray(doc, 'arr_pc', {}).doc;
    expect(built.entities.length).toBe(6);
    for (const e of built.entities) e.arrayMeta = { ...e.arrayMeta!, sourceIds: undefined }; // as saved by the released app
    built.entities.reverse();
    const out = updateAssociativeArray(built, 'arr_pc', { count: 8 });
    expect(out.error).toBeUndefined();
    expect(out.itemCount).toBe(8);
  });

  it('ARRAYEDIT refuses an array on a locked layer before the dialog opens', () => {
    const doc = doc0();
    doc.layers.push({ ...doc.layers[0], name: 'LOCKED', locked: true });
    const meta = { arrayId: 'arr_k', kind: 'rect' as const, rows: 1, cols: 2, rowSpacing: 10, colSpacing: 50, sourceIds: ['k0'] };
    add(doc, { id: 'k0', type: 'circle', layer: 'LOCKED', center: pt(0, 0), radius: 1, arrayMeta: meta } as never);
    add(doc, { id: 'k1', type: 'circle', layer: 'LOCKED', center: pt(50, 0), radius: 1, arrayMeta: meta } as never);
    const out = updateAssociativeArray(doc, 'arr_k', { cols: 3 });
    expect(out.error).toMatch(/locked layer/);
    expect(out.doc).toBe(doc);
  });

  it('SPLINEDIT stays fast on long splines (384 fit points)', () => {
    const pts = Array.from({ length: 384 }, (_, i) => pt(i * 10, Math.sin(i * 0.7) * 30));
    const sp = { ...makeBaseProps(doc0()), id: 'long', type: 'spline', mode: 'fit', closed: false, points: pts } as unknown as SplineEntity;
    const t0 = cpuNow();
    const cv = convertSplineMode(sp, 'cv');
    const back = convertSplineMode(cv.entity, 'fit');
    expect(cpuNow() - t0).toBeLessThan(4000);
    expect(back.maxDeviation).toBeLessThanOrEqual(back.tolerance);
  });
});

describe('Power Edit — council round 4 fixes', () => {
  it('NCOPY ghost and copy leave out block children on hidden layers, and say so', () => {
    const doc = doc0();
    doc.layers.push({ ...doc.layers[0], name: 'OFFLAYER', visible: false });
    doc.blocks.HOLE = {
      name: 'HOLE',
      basePoint: pt(0, 0),
      entities: [
        { ...makeBaseProps(doc), id: 'bc', type: 'circle', center: pt(0, 0), radius: 5 } as CadEntity,
        { ...makeBaseProps(doc), id: 'bh', type: 'line', layer: 'OFFLAYER', p1: pt(-5, 0), p2: pt(5, 0) } as CadEntity,
      ],
    } as never;
    add(doc, { id: 'ins', type: 'insert', blockName: 'HOLE', position: pt(50, 25), scaleX: 1, scaleY: 1, rotation: 0 } as never);
    const res = startCommand('NCOPY', doc, new Set(['ins']));
    expect(res.nextState?.mode).toBe('BASE');
    expect(res.nextState?.ghostEntities?.map((e) => e.type)).toEqual(['circle']);
    expect(res.logs?.join(' ')).toMatch(/1 visible object.*1 object on layers that are off or frozen is left out/);
  });

  it('SPLINEDIT converts a 48-point spline quickly and exactly (Fit -> CV) without a quadratic check', () => {
    const pts = Array.from({ length: 48 }, (_, i) => pt(i * 10, Math.sin(i * 0.7) * 30));
    const doc = doc0();
    add(doc, { id: 'big', type: 'spline', mode: 'fit', closed: false, points: pts } as never);
    const t0 = cpuNow();
    const cv = convertSplineMode(doc.entities[0] as SplineEntity, 'cv');
    const back = convertSplineMode(cv.entity, 'fit');
    expect(cpuNow() - t0).toBeLessThan(2000);
    expect(cv.maxDeviation).toBeLessThan(1e-6);
    expect(back.maxDeviation).toBeLessThanOrEqual(back.tolerance);
  });
});

describe('Power Edit — council round 3 fixes', () => {
  it('SPLINEDIT measures densely: a rational arc and a tight S-curve convert to Fit points only within tolerance', () => {
    // Round 3: the arc used to pass on a coarse check while drifting 0.145 (> tol 0.141). Round 6: finer
    // fit-point levels now really reach the tolerance (measured on 256 samples/span), so the shape is kept.
    const w = Math.SQRT1_2;
    const doc = doc0();
    add(doc, { id: 'arc', type: 'spline', mode: 'cv', degree: 2, closed: false, points: [pt(1000, 0), pt(1000, 1000), pt(0, 1000)], knots: [0, 0, 0, 1, 1, 1], weights: [1, w, 1] } as never);
    const conv = convertSplineMode(doc.entities[0] as SplineEntity, 'fit');
    expect(conv.maxDeviation).toBeLessThanOrEqual(conv.tolerance);
    const s = { ...(doc.entities[0] as SplineEntity), degree: 3, points: [pt(0, 0), pt(33, 100), pt(66, -100), pt(100, 0)], knots: [0, 0, 0, 0, 1, 1, 1, 1], weights: undefined };
    const sc = convertSplineMode(s, 'fit');
    expect(sc.maxDeviation).toBeLessThanOrEqual(sc.tolerance);
    const st = startCommand('SPLINEDIT', doc, new Set(['arc']));
    expect(input(input(st, 'FIT', doc), 'APPLY', doc).docPatch).toBeDefined();
  });

  it('typing W keeps asking for the window corners (single-pick commands too)', () => {
    const doc = plate();
    let res = startCommand('SELECTSIMILAR', doc, new Set());
    res = input(res, 'W', doc);
    expect(res.nextState?.mode).toBe('SELECT_W');
    res = input(res, '44,19', doc);
    expect(res.nextState?.mode).toBe('SELECT_W');
    res = input(res, '56,31', doc);
    expect(res.nextState?.name).toBe('SELECTSIMILAR');
    expect(res.nextState?.mode).toBe('REFINE');
    let empty = input(startCommand('SPLINEDIT', doc, new Set()), 'W', doc);
    empty = input(empty, '500,500', doc);
    empty = input(empty, '510,510', doc);
    expect(empty.nextState?.mode).toBe('SELECT');
    expect(empty.logs?.join(' ')).toMatch(/The window caught nothing/);
  });

  it('a typo while picking keeps its own message; a broken array is explained before the dialog opens', () => {
    const doc = plate();
    const typo = input(startCommand('SPLINEDIT', doc, new Set()), 'xyz', doc);
    expect(typo.logs?.join(' ')).not.toMatch(/None of those objects/);
    const meta = { arrayId: 'arr_b', kind: 'rect' as const, rows: 1, cols: 3, rowSpacing: 10, colSpacing: 50, sourceIds: ['b0'] };
    add(doc, { id: 'b50', type: 'circle', center: pt(250, 0), radius: 1, arrayMeta: meta } as never);
    add(doc, { id: 'b100', type: 'circle', center: pt(300, 0), radius: 1, arrayMeta: meta } as never);
    const res = startCommand('ARRAYEDIT', doc, new Set(['b50']));
    expect(res.openDialog).toBeUndefined();
    expect(res.logs?.join(' ')).toMatch(/were erased/);
  });

  it('ARRAYEDIT refuses older path arrays whose spacing mode was never recorded', () => {
    const doc = doc0();
    add(doc, { id: 'path', type: 'line', p1: pt(0, 0), p2: pt(95, 0) });
    const meta = { arrayId: 'arr_o', kind: 'path' as const, pathEntityId: 'path', count: 4, rotateItems: false };
    for (const x of [0, 30, 60, 90]) add(doc, { id: `o${x}`, type: 'circle', center: pt(x, 0), radius: 1, arrayMeta: meta } as never);
    const out = updateAssociativeArray(doc, 'arr_o', {});
    expect(out.error).toMatch(/older version/);
    expect(out.doc).toBe(doc);
  });
});

describe('Power Edit — council round 2 fixes', () => {
  it('ARRAYEDIT refuses (and changes nothing) when an older multi-object array cannot be identified safely', () => {
    const doc = doc0();
    add(doc, { id: 'path', type: 'line', p1: pt(0, 0), p2: pt(100, 0) });
    // legacy path array: 2 sources, count stored the old way (copies of both + 1)
    const meta = { arrayId: 'arr_p', kind: 'path' as const, pathEntityId: 'path', count: 7, rotateItems: true };
    add(doc, { id: 's1', type: 'line', p1: pt(0, 5), p2: pt(2, 5), arrayMeta: meta } as never);
    add(doc, { id: 's2', type: 'circle', center: pt(0, 10), radius: 1, arrayMeta: meta } as never);
    for (let i = 1; i <= 3; i++) {
      add(doc, { id: `l${i}`, type: 'line', p1: pt(i * 33, 5), p2: pt(i * 33 + 2, 5), arrayMeta: meta } as never);
      add(doc, { id: `c${i}`, type: 'circle', center: pt(i * 33, 10), radius: 1, arrayMeta: meta } as never);
    }
    const out = updateAssociativeArray(doc, 'arr_p', {});
    expect(out.error).toMatch(/older version/);
    expect(out.doc).toBe(doc);
  });

  it('ARRAYEDIT with a stored source count rebuilds a Measure path array by its spacing', () => {
    const doc = doc0();
    add(doc, { id: 'path', type: 'line', p1: pt(0, 0), p2: pt(90, 0) });
    const meta = { arrayId: 'arr_d', kind: 'path' as const, pathEntityId: 'path', count: 4, rotateItems: false, sourceIds: ['s0'], pathMode: 'distance' as const, pathSpacing: 30 };
    for (const x of [0, 30, 60, 90]) add(doc, { id: `s${x}`, type: 'circle', center: pt(x, 0), radius: 1, arrayMeta: meta } as never);
    const out = updateAssociativeArray(doc, 'arr_d', { pathSpacing: 45 });
    expect(out.error).toBeUndefined();
    const xs = out.doc.entities.filter((e) => e.type === 'circle').map((e) => (e.type === 'circle' ? Math.round(e.center.x) : 0)).sort((a, b) => a - b);
    expect(xs).toEqual([0, 45, 90]);
  });

  it('ARRAYEDIT refuses when the original or a copy of a stored-layout array was erased', () => {
    const make = (skip: string) => {
      const doc = doc0();
      const meta = { arrayId: 'arr_r', kind: 'rect' as const, rows: 1, cols: 3, rowSpacing: 10, colSpacing: 50, sourceIds: ['x0'] };
      for (const x of [0, 50, 100]) if (`x${x}` !== skip) add(doc, { id: `x${x}`, type: 'circle', center: pt(x, 0), radius: 1, arrayMeta: meta } as never);
      return doc;
    };
    for (const skip of ['x0', 'x50']) {
      const doc = make(skip);
      const out = updateAssociativeArray(doc, 'arr_r', { cols: 4 });
      expect(out.error).toMatch(/were erased/);
      expect(out.doc).toBe(doc);
    }
    expect(updateAssociativeArray(make('none'), 'arr_r', { cols: 4 }).itemCount).toBe(4);
    // Draw order changed (original sent to front / moved last): unchanged fields keep every item in place.
    const moved = make('none');
    moved.entities.push(moved.entities.splice(moved.entities.findIndex((e) => e.id === 'x0'), 1)[0]);
    const same = updateAssociativeArray(moved, 'arr_r', {});
    const xs = same.doc.entities.filter((e) => e.type === 'circle').map((e) => (e.type === 'circle' ? e.center.x : 0)).sort((a, b) => a - b);
    expect(xs).toEqual([0, 50, 100]);
    // Older array without recorded originals (made by the released app): the source is found from the layout,
    // even when a copy is first in draw order, and the rebuilt array records it.
    const legacy = (skip: string) => {
      const d = make(skip);
      for (const e of d.entities) e.arrayMeta = { ...e.arrayMeta!, sourceIds: undefined };
      d.entities.reverse();
      return d;
    };
    const rebuilt = updateAssociativeArray(legacy('none'), 'arr_r', { cols: 4 });
    expect(rebuilt.error).toBeUndefined();
    const cx = rebuilt.doc.entities.map((e) => (e.type === 'circle' ? e.center.x : NaN)).sort((a, b) => a - b);
    expect(cx).toEqual([0, 50, 100, 150]);
    expect(rebuilt.doc.entities[0].arrayMeta?.sourceIds).toEqual(['x0']);
    // ...but an older array that lost a copy cannot be identified safely: refused, nothing changed
    const lost = legacy('x50');
    expect(updateAssociativeArray(lost, 'arr_r', {}).error).toMatch(/older version/);
    // An extra pasted copy is named as such
    const extra = make('none');
    extra.entities.push({ ...extra.entities[1], id: 'paste' });
    expect(updateAssociativeArray(extra, 'arr_r', {}).error).toMatch(/were added/);
  });

  it('ARRAYEDIT explains an erased path curve instead of claiming success', () => {
    const doc = doc0();
    const meta = { arrayId: 'arr_m', kind: 'path' as const, pathEntityId: 'gone', count: 3, sourceIds: ['s'], pathMode: 'count' as const };
    add(doc, { id: 's', type: 'circle', center: pt(0, 0), radius: 1, arrayMeta: meta } as never);
    expect(updateAssociativeArray(doc, 'arr_m', { count: 5 }).error).toMatch(/path curve .* erased/);
  });

  it('a click on a grouped object picks its whole group (filtered to usable objects)', () => {
    const doc = plate();
    for (const e of doc.entities) if (e.id === 'l1' || e.id === 'l2' || e.id === 'c1') (e as { groupId?: string }).groupId = 'g1';
    const st = startCommand('REVERSE', doc, new Set());
    const res = handleCommandPoint(st.nextState!, pt(30, 0), doc, 1);
    expect(res.nextState?.entityIds?.sort()).toEqual(['l1', 'l2']);
  });

  it('ISOPROJECT does not offer Replace for locked originals; NCOPY works on a locked block', () => {
    const doc = plate();
    doc.layers.push({ ...doc.layers[0], name: 'LOCKED', locked: true });
    add(doc, { id: 'k', type: 'line', layer: 'LOCKED', p1: pt(0, 70), p2: pt(10, 70) });
    let res = startCommand('ISOPROJECT', doc, new Set(['k']));
    res = input(res, 'TOP', doc);
    expect(res.nextState?.mode).toBe('PLACE');
    expect(res.nextState?.options.map((o) => o.keyword)).not.toContain('REPLACE');
    doc.blocks.HOLE = { name: 'HOLE', basePoint: pt(0, 0), entities: [{ ...makeBaseProps(doc), id: 'bc', type: 'circle', center: pt(0, 0), radius: 5 } as CadEntity] } as never;
    add(doc, { id: 'ins', type: 'insert', layer: 'LOCKED', blockName: 'HOLE', position: pt(80, 80), scaleX: 1, scaleY: 1, rotation: 0 } as never);
    expect(startCommand('NCOPY', doc, new Set(['ins'])).nextState?.mode).toBe('BASE');
  });

  it('PURE2D reports NaN repairs; tooltips never advertise a command name re-mapped by a custom alias', () => {
    const doc = doc0();
    add(doc, { id: 'bad', type: 'line', p1: pt(0, 0), p2: { x: Number.NaN, y: 0 } });
    const res = input(startCommand('PURE2D', doc, new Set()), 'ONCE', doc);
    expect(res.docPatch!(doc).settings.enforcePure2D).toBeFalsy();
    expect(res.logs?.join(' ')).toMatch(/repaired 1 invalid number/);
    const t = { label: 'Lasso', cmd: 'LASSO', when: 'Select with a free-form outline.' };
    expect(formatPowerEditTooltip(t, true, { LASSO: 'LINE' })).toBe('Lasso — Select with a free-form outline.');
    expect(formatPowerEditTooltip(t, true, { LASSO: 'LINE', LS: 'LASSO' })).toMatch(/\(Type LS\)$/);
  });
});

describe('Power Edit — council round 1 fixes', () => {
  it('NCOPY: Enter with nothing picked keeps asking; only "All objects" copies the whole block', () => {
    const doc = doc0();
    doc.blocks.HOLE = { name: 'HOLE', basePoint: pt(0, 0), entities: [{ ...makeBaseProps(doc), id: 'bc', type: 'circle', center: pt(0, 0), radius: 5 } as CadEntity] } as never;
    add(doc, { id: 'ins', type: 'insert', blockName: 'HOLE', position: pt(50, 25), scaleX: 1, scaleY: 1, rotation: 0 } as never);
    let res = startCommand('NCOPY', doc, new Set(['ins']));
    res = input(res, 'PICK', doc);
    expect(res.nextState?.mode).toBe('NESTED');
    const empty = input(res, '', doc);
    expect(empty.nextState?.mode).toBe('NESTED');
    expect(empty.logs?.join(' ')).toMatch(/No object chosen yet/);
    expect(input(res, 'ALL', doc).nextState?.mode).toBe('BASE');
  });

  it('SIMPLIFYCURVES asks verb-first and only acts on an explicit Whole drawing or a pick', () => {
    const doc = doc0();
    const verts = Array.from({ length: 41 }, (_, i) => pt(40 * Math.cos((Math.PI * i) / 40), 40 * Math.sin((Math.PI * i) / 40)));
    add(doc, { id: 'p1', type: 'polyline', vertices: verts, closed: false } as never);
    const st = startCommand('SIMPLIFYCURVES', doc, new Set());
    expect(st.docPatch).toBeUndefined();
    expect(st.nextState?.mode).toBe('SELECT');
    const all = input(st, 'ALL', doc);
    // simplify-tolerance-01: a preview with the tolerance first; Enter applies.
    expect(all.docPatch).toBeUndefined();
    expect(all.nextState?.mode).toBe('TOL');
    const done = input(all, '', doc);
    expect(done.nextState).toBeNull();
    expect(done.logs?.join(' ')).toMatch(/Simplified 1 polyline: 41 →/);
  });

  it('Window / Crossing picks keep only objects the command can use; single-pick commands go straight on', () => {
    const doc = plate();
    let res = startCommand('REVERSE', doc, new Set());
    res = input(res, 'C', doc);
    res = input(res, '-10,-10', doc);
    res = input(res, '120,60', doc);
    expect(res.nextState?.entityIds?.sort()).toEqual(['l1', 'l2']);
    expect(res.logs?.join(' ')).toMatch(/skipped/);
    // Corner clicks after W work like typed corners
    let w = startCommand('REVERSE', doc, new Set());
    w = input(w, 'W', doc);
    w = handleCommandPoint(w.nextState!, pt(-1, -1), doc, 1);
    w = handleCommandPoint(w.nextState!, pt(101, 1), doc, 1);
    expect(w.nextState?.entityIds).toEqual(['l1']);
    add(doc, { id: 's1', type: 'spline', points: [pt(0, 80), pt(50, 120), pt(100, 80)], closed: false, mode: 'fit' } as never);
    let sp = startCommand('SPLINEDIT', doc, new Set());
    sp = input(sp, 'L', doc);
    expect(sp.nextState?.name).toBe('SPLINEDIT');
    expect(sp.nextState?.mode).not.toBe('SELECT');
  });

  it('a mouse drag box from an empty spot selects by Window / Crossing instead of acting as a click', () => {
    // The canvas sends the drag start as the point and the release corner as selectBoxTo (crossing when dragged R→L).
    const doc = plate();
    const st = startCommand('REVERSE', doc, new Set()).nextState!;
    const win = handleCommandPoint(st, pt(-1, -1), doc, 1, { selectBoxTo: pt(101, 1), selectBoxCrossing: false });
    expect(win.logs?.join(' ') ?? '').not.toMatch(/No object there/);
    expect(win.nextState?.name).toBe('REVERSE');
    expect(win.nextState?.mode).toBe('SELECT');
    expect(win.nextState?.entityIds).toEqual(['l1']);
    const cross = handleCommandPoint(st, pt(120, 60), doc, 1, { selectBoxTo: pt(-10, -10), selectBoxCrossing: true });
    expect(cross.nextState?.entityIds?.sort()).toEqual(['l1', 'l2']);
    expect(cross.logs?.join(' ')).toMatch(/skipped/);
    // A drag adds to what is already picked; a plain click on an empty spot still explains itself.
    const more = handleCommandPoint(win.nextState!, pt(99, -1), doc, 1, { selectBoxTo: pt(101, 51), selectBoxCrossing: false });
    expect(more.nextState?.entityIds?.sort()).toEqual(['l1', 'l2']);
    expect(handleCommandPoint(st, pt(-1, -1), doc, 1).logs?.join(' ')).toMatch(/No object there/);
    // Single-pick commands take the first usable object from the box and go straight on.
    add(doc, { id: 's1', type: 'spline', points: [pt(0, 80), pt(50, 120), pt(100, 80)], closed: false, mode: 'fit' } as never);
    const sp = startCommand('SPLINEDIT', doc, new Set()).nextState!;
    const spBox = handleCommandPoint(sp, pt(-5, 75), doc, 1, { selectBoxTo: pt(105, 125), selectBoxCrossing: false });
    expect(spBox.nextState?.name).toBe('SPLINEDIT');
    expect(spBox.nextState?.mode).not.toBe('SELECT');
  });

  it('Same color compares the drawn colour (BYLAYER resolved), not the raw setting', () => {
    const doc = doc0();
    doc.layers.push({ ...doc.layers[0], name: 'RED', color: '#ff0000' }, { ...doc.layers[0], name: 'BLUE', color: '#0000ff' });
    add(doc, { id: 'r', type: 'circle', layer: 'RED', center: pt(0, 0), radius: 1 });
    add(doc, { id: 'b', type: 'circle', layer: 'BLUE', center: pt(5, 0), radius: 1 });
    add(doc, { id: 'r2', type: 'circle', layer: 'BLUE', color: '#ff0000', center: pt(9, 0), radius: 1 });
    const sel = selectSimilarByCriteria(doc, new Set(['r']), { layer: false, color: true, size: false });
    expect([...sel].sort()).toEqual(['r', 'r2']);
    // Same size is only offered where the type has a size
    const pts = startCommand('SELECTSIMILAR', doc, new Set(['r']));
    expect(pts.nextState?.options.some((o) => o.keyword === 'SIZE')).toBe(true);
  });

  it('FLATTEN counts and cleans Z inside block definitions too', () => {
    const doc = doc0();
    doc.blocks.B = { name: 'B', basePoint: pt(0, 0), entities: [{ ...makeBaseProps(doc), id: 'bl', type: 'line', p1: { x: 0, y: 0, z: 5 }, p2: pt(1, 0) } as never] } as never;
    expect(countDocumentZ(doc)).toMatchObject({ zValues: 1, inBlocks: 1 });
    const res = startCommand('FLATTEN', doc, new Set());
    expect(res.logs?.join(' ')).toMatch(/1 inside block definitions/);
    const flat = res.docPatch!(doc);
    expect(countDocumentZ(flat).zValues).toBe(0);
  });

  it('ARRAYEDIT keeps every source object of a multi-object array', () => {
    const doc = doc0();
    const meta = { arrayId: 'arr_x', kind: 'rect' as const, rows: 1, cols: 3, rowSpacing: 10, colSpacing: 20, sourceIds: ['a', 'b'] };
    add(doc, { id: 'a', type: 'circle', center: pt(0, 0), radius: 1, arrayMeta: meta } as never);
    add(doc, { id: 'b', type: 'line', p1: pt(0, 0), p2: pt(5, 0), arrayMeta: meta } as never);
    for (const dx of [20, 40]) {
      add(doc, { id: `a${dx}`, type: 'circle', center: pt(dx, 0), radius: 1, arrayMeta: meta } as never);
      add(doc, { id: `b${dx}`, type: 'line', p1: pt(dx, 0), p2: pt(dx + 5, 0), arrayMeta: meta } as never);
    }
    const out = updateAssociativeArray(doc, 'arr_x', { rows: 2 });
    expect(out.itemCount).toBe(12);
    expect(out.doc.entities.filter((e) => e.type === 'line')).toHaveLength(6);
    expect(out.doc.entities.filter((e) => e.type === 'circle')).toHaveLength(6);
  });

  it('tooltips follow the learning-hint setting and show the user\'s own aliases', () => {
    const t = { label: 'Lasso', cmd: 'LASSO', when: 'Select with a free-form outline.' };
    expect(formatPowerEditTooltip(t)).toBe('Lasso — Select with a free-form outline. (Type LASSO)');
    expect(formatPowerEditTooltip(t, false)).toBe('Lasso — Select with a free-form outline.');
    expect(formatPowerEditTooltip(t, true, { LS: 'lasso' })).toMatch(/Type LASSO or LS\)$/);
  });
});

// Keep a reference so the type import is used (ActiveCommandState shape is part of the contract above).
export type _State = ActiveCommandState;

it('AREA keeps points when Enter is too early and calculates after the third corner', () => {
  const d=doc0();
  let r=startCommand('AREA',d,new Set());
  for(const p of [pt(0,0),pt(100,0)]) {
    r=handleCommandPoint(r.nextState!,p,d,0.01);
    expect(r.nextState?.prompt).not.toContain('Enter to calculate');
    r=input(r,'',d);
    expect(r.logs?.join(' ')).toMatch(/three corners/);
  }
  r=handleCommandPoint(r.nextState!,pt(100,50),d,0.01);
  expect(input(r,'',d).logs?.join(' ')).toMatch(/2500.*mm²/);
});
