import { describe, expect, it } from 'vitest';
import { pt, sampleNurbsCurve, sampleSpline } from '@geom/index';
import {
  POWER_EDIT_RIBBON_GROUPS,
  POWER_EDIT_TOOLS,
  RIBBON_COMMAND_LOCATIONS,
  convertSplineMode,
  countZValues,
  createBlankDocument,
  curveDeviation,
  entityBBox,
  getFeatureSpec,
  makeBaseProps,
  missingStrokeGlyphs,
  normalizeHyperlinkUrl,
  type CadDocument,
  type CadEntity,
  type SplineEntity,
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
    res = input(res, 'ALL', doc); // explicit "Whole drawing"
    res = input(res, '', doc); // Enter = done selecting
    expect(res.nextState?.name).toBe('CALIBRATE');
    expect(res.nextState?.mode).toBe('ALL');
    expect(res.nextState?.prompt).toMatch(/WHOLE DRAWING/);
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
    const applied = input(res, '', doc);
    const after = applied.docPatch!(doc);
    const l1 = after.entities.find((e) => e.id === 'l1');
    expect(l1?.type === 'line' && l1.p2.x).toBeCloseTo(200, 6);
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
    expect(st.nextState?.prompt).toMatch(/curve passes through/);
    const res = input(st, 'FIT', doc);
    const after = res.docPatch!(doc).entities.find((e) => e.id === 'sp') as SplineEntity;
    const before = sampleNurbsCurve(doc.entities[0].type === 'spline' ? doc.entities[0].points : [], 3, undefined, undefined, false, 128);
    const now = sampleSpline(after.points, false, 32);
    expect(curveDeviation(before, now)).toBeLessThan(0.02); // 0.01 % of a 170 mm curve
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

  it('ISOPROJECT Enter places the projection beside the original (no overlap)', () => {
    const doc = plate();
    let res = startCommand('ISOPROJECT', doc, new Set(['l1', 'l2', 'c1', 'c2']));
    res = input(res, '', doc); // Iso Top
    res = input(res, '', doc); // beside
    const after = res.docPatch!(doc);
    const created = after.entities.filter((e) => res.selection!.has(e.id));
    const minX = Math.min(...created.map((e) => entityBBox(e, after).minX));
    expect(minX).toBeGreaterThan(100);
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
    expect(res.logs?.[0]).toMatch(/Removed 2 Z value\(s\) from 1 object/);
  });

  it('PURE2D logs its prefix, explains the setting, and can turn it off', () => {
    const doc = plate();
    const res = startCommand('PURE2D', doc, new Set());
    expect(res.logs?.every((l) => l.startsWith('PURE2D:'))).toBe(true);
    expect(res.logs?.join(' ')).toMatch(/Enforce pure 2D" is now ON/);
    const on = res.docPatch!(doc);
    const again = startCommand('PURE2D', on, new Set());
    const off = input(again, 'OFF', on).docPatch!(on);
    expect(off.settings.enforcePure2D).toBe(false);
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
    const w = String(doc.settings.mlineWidth || 10);
    expect(st.nextState?.prompt).toContain(`width ${w}`);
    expect(st.logs?.[0]).toContain(`Width is ${w}`);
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
    expect(missingStrokeGlyphs('æøå ÆØÅ')).toEqual([]);
    expect(missingStrokeGlyphs('A©B')).toEqual(['©']);
  });
});

describe('Power Edit — Ribbon catalog (RAPPORT §3 7.4 / 2.11)', () => {
  it('every one of the 30 commands has exactly one Tools-tab button and columns hold at most 3 buttons', () => {
    const group = getFeatureSpec('power_edit_tools');
    const cmds = POWER_EDIT_TOOLS.map((t) => t.cmd);
    expect(new Set(cmds).size).toBe(cmds.length);
    expect([...cmds].sort()).toEqual([...group.commands].sort());
    for (const g of POWER_EDIT_RIBBON_GROUPS) for (const col of g.columns) expect(col.length).toBeLessThanOrEqual(3);
    for (const c of cmds) expect(RIBBON_COMMAND_LOCATIONS[c]?.[0]).toEqual({ location: 'tools', feature: 'power_edit_tools' });
  });

  it('labels are full words (no Break1Pt / TxtExp / SelSimilar abbreviations) and tooltips say when to use the tool', () => {
    for (const t of POWER_EDIT_TOOLS) {
      expect(t.label).not.toMatch(/1Pt|TxtExp|SelSimilar|NCopy|IsoProj/);
      expect(t.when.length).toBeGreaterThan(30);
    }
  });
});

// Keep a reference so the type import is used (ActiveCommandState shape is part of the contract above).
export type _State = ActiveCommandState;
