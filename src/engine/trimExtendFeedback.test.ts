import { beforeAll, describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  loadAppLanguage,
  makeBaseProps,
  SUPPORTED_APP_LANGUAGES,
  withTypedCommaMode,
  type AppLanguage,
  type CadDocument,
  type CadEntity,
} from '@core/index';
import { commandChoiceLabel, commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { commandOutcomeText } from '@core/commandOutcomeText';
import { layerWithArgumentHint } from '@core/commandWords';
import { outcomeAfterCanvasClick, outcomeAfterCommandStep } from '@core/commandOutcomePolicy';
import { runCadScript } from '@scripting/scriptRunner';
import {
  computeCommandPreview,
  curveEditPreview,
  handleCommandInput,
  handleCommandPoint,
  startCommand,
} from './commandRunner';

const NON_EN = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(NON_EN.map((l) => loadAppLanguage(l)));
});

function makeFixture(): CadDocument {
  const doc = createBlankDocument('TrimExtendFixture', 'mm');
  const base = makeBaseProps(doc);
  const entities: CadEntity[] = [
    // Two vertical boundary lines at x=50 and x=80
    { ...base, id: 'cut50', type: 'line', p1: { x: 50, y: -100 }, p2: { x: 50, y: 200 } },
    { ...base, id: 'cut80', type: 'line', p1: { x: 80, y: -100 }, p2: { x: 80, y: 200 } },
    // Horizontal line crossing both boundaries (y=0, x=0..110)
    { ...base, id: 'lineCross', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 110, y: 0 } },
    // Line with no intersections (y=10, x=-100..-20)
    { ...base, id: 'lineNoCut', type: 'line', p1: { x: -100, y: 10 }, p2: { x: -20, y: 10 } },
    // Short horizontal line that can extend to cut50 or cut80 (y=20, x=0..30)
    { ...base, id: 'lineShort', type: 'line', p1: { x: 0, y: 20 }, p2: { x: 30, y: 20 } },
    // Line with nothing ahead along extension path (y=250, x=0..30)
    { ...base, id: 'lineAway', type: 'line', p1: { x: 0, y: 250 }, p2: { x: 30, y: 250 } },
    // Circle with 2 intersections on cut50 and cut80
    { ...base, id: 'cir2', type: 'circle', center: { x: 65, y: 100 }, radius: 25 },
    // Circle tangent to cut50 only (1 touch point)
    { ...base, id: 'cir1', type: 'circle', center: { x: 30, y: 150 }, radius: 20 },
    // Full ellipse
    { ...base, id: 'ellFull', type: 'ellipse', center: { x: 65, y: -50 }, rx: 30, ry: 15, rotation: 0, startAngle: 0, endAngle: Math.PI * 2 },
    // Closed polyline
    {
      ...base,
      id: 'polyClosed',
      type: 'polyline',
      vertices: [{ x: 40, y: -90 }, { x: 90, y: -90 }, { x: 90, y: -70 }, { x: 40, y: -70 }],
      closed: true,
    },
    // Open spline
    {
      ...base,
      id: 'splOpen',
      type: 'spline',
      points: [{ x: 0, y: 120 }, { x: 15, y: 125 }, { x: 30, y: 120 }],
      closed: false,
      mode: 'fit',
      degree: 3,
    },
    // Closed spline
    {
      ...base,
      id: 'splClosed',
      type: 'spline',
      points: [{ x: 40, y: 180 }, { x: 65, y: 195 }, { x: 90, y: 180 }, { x: 65, y: 165 }],
      closed: true,
      mode: 'fit',
      degree: 3,
    },
    // Non-trimmable / non-extendable text
    { ...base, id: 'txt1', type: 'text', position: { x: -60, y: -50 }, text: 'NOTE', height: 10, rotation: 0, align: 'left' },
  ];
  return { ...doc, entities };
}

describe('TRIM and EXTEND feedback, Boundary option, coordinates, and LAYER hint', () => {
  it('1) emits warn outcomes with clear reasons on empty clicks and non-trimmable/non-extendable objects', () => {
    const doc = makeFixture();
    const trimSt = startCommand('TRIM', doc, new Set()).nextState!;
    const extendSt = startCommand('EXTEND', doc, new Set()).nextState!;

    // Empty space clicks
    const trimMiss = handleCommandPoint(trimSt, { x: -200, y: -200 }, doc, 4);
    expect(trimMiss.outcome?.cmd).toBe('TRIM');
    expect(trimMiss.outcome?.tone).toBe('warn');
    expect(trimMiss.outcome?.zero).toBe(true);
    expect(trimMiss.logs?.[0]).toContain('No object here');

    const extendMiss = handleCommandPoint(extendSt, { x: -200, y: -200 }, doc, 4);
    expect(extendMiss.outcome?.cmd).toBe('EXTEND');
    expect(extendMiss.outcome?.tone).toBe('warn');
    expect(extendMiss.outcome?.zero).toBe(true);
    expect(extendMiss.logs?.[0]).toContain('No object here');

    // Non-trimmable / non-extendable text object
    const trimText = handleCommandPoint(trimSt, { x: -55, y: -45 }, doc, 4);
    expect(trimText.outcome?.cmd).toBe('TRIM');
    expect(trimText.outcome?.tone).toBe('warn');
    expect(trimText.outcome?.zero).toBe(true);
    expect(trimText.logs?.[0]).toContain('cannot be trimmed');

    const extendText = handleCommandPoint(extendSt, { x: -55, y: -45 }, doc, 4);
    expect(extendText.outcome?.cmd).toBe('EXTEND');
    expect(extendText.outcome?.tone).toBe('warn');
    expect(extendText.outcome?.zero).toBe(true);
    expect(extendText.logs?.[0]).toContain('cannot be extended');

    // Closed curves cannot be extended
    for (const pt of [
      { x: 65, y: 125 }, // circle
      { x: 65, y: -35 }, // full ellipse
      { x: 65, y: -90 }, // closed polyline
      { x: 65, y: 195 }, // closed spline
    ]) {
      const r = handleCommandPoint(extendSt, pt, doc, 4);
      expect(r.outcome?.cmd).toBe('EXTEND');
      expect(r.outcome?.tone).toBe('warn');
      expect(r.outcome?.zero).toBe(true);
      expect(r.logs?.[0]).toContain('Closed objects have no open end');
    }

    // Circle with only 1 touch point (tangent) needs two cutting intersections
    const trimOneTouch = handleCommandPoint(trimSt, { x: 10, y: 150 }, doc, 4);
    expect(trimOneTouch.outcome?.cmd).toBe('TRIM');
    expect(trimOneTouch.outcome?.tone).toBe('warn');
    expect(trimOneTouch.logs?.[0]).toContain('two cutting intersections');

    // Open line with no boundary ahead in EXTEND
    const extendNone = handleCommandPoint(extendSt, { x: 28, y: 250 }, doc, 4);
    expect(extendNone.outcome?.cmd).toBe('EXTEND');
    expect(extendNone.outcome?.tone).toBe('warn');
    expect(extendNone.logs?.[0]).toContain('No boundary edge found');
  });

  it('2) gives EXTEND the same Boundary option as TRIM (button + keyboard across languages) while keeping default behavior', () => {
    const doc = makeFixture();
    const extStart = startCommand('EXTEND', doc, new Set()).nextState!;
    expect(extStart.options.some((o) => o.keyword === 'Boundary')).toBe(true);

    // Without picking Boundary, lineShort (0..30, y=20) extends to the nearest boundary cut50 (x=50)
    const defaultExt = handleCommandPoint(extStart, { x: 28, y: 20 }, doc, 4);
    expect(defaultExt.docPatch).toBeDefined();
    const afterDefault = defaultExt.docPatch!(doc).entities.find((e) => e.id === 'lineShort');
    expect(afterDefault?.type === 'line' && Math.abs(afterDefault.p2.x - 50) < 1e-3).toBe(true);

    // With Boundary option -> pick cut80 (x=80) -> lineShort extends past cut50 all the way to x=80!
    const bMode = handleCommandInput(extStart, 'B', doc, null, 4);
    expect(bMode.nextState?.mode).toBe('BOUNDARY');
    const pickedB = handleCommandPoint(bMode.nextState!, { x: 80, y: 20 }, doc, 4);
    expect(pickedB.nextState?.mode).toBe('LIMITED');
    expect(pickedB.nextState?.entityIds).toEqual(['cut80']);

    const limitedExt = handleCommandPoint(pickedB.nextState!, { x: 28, y: 20 }, doc, 4);
    expect(limitedExt.docPatch).toBeDefined();
    expect(limitedExt.nextState?.mode).toBeUndefined(); // returns to normal EXTEND after one limited extend
    const afterLimited = limitedExt.docPatch!(doc).entities.find((e) => e.id === 'lineShort');
    expect(afterLimited?.type === 'line' && Math.abs(afterLimited.p2.x - 80) < 1e-3).toBe(true);

    // Localized boundary keywords work from keyboard across languages
    for (const word of ['Boundary', 'b', 'Grænse', 'Begrenzung', 'Límite', 'Limite', 'Grens', 'Grense', 'Granica', 'Gräns', 'Sınır', '边界']) {
      const rExt = handleCommandInput(extStart, word, doc, null, 4);
      expect(rExt.nextState?.mode, `EXTEND keyword "${word}"`).toBe('BOUNDARY');
      const rTrim = handleCommandInput(startCommand('TRIM', doc, new Set()).nextState!, word, doc, null, 4);
      expect(rTrim.nextState?.mode, `TRIM keyword "${word}"`).toBe('BOUNDARY');
    }

    // Button label is translated on all 13 languages and differs from "cutting edge" wording in EXTEND
    for (const lang of NON_EN) {
      const opt = extStart.options[0];
      const lbl = commandChoiceLabel(opt, 'EXTEND', lang);
      expect(lbl, `EXTEND button label in ${lang}`).not.toBe(opt.label);
      const p = commandPrompt(extStart, lang);
      expect(p, `EXTEND prompt in ${lang}`).toContain('x,y');
    }
  });

  it('3) prompts mention x,y and comma-as-decimal works for typed coordinates in TRIM and EXTEND', () => {
    const doc = makeFixture();
    const trimSt = startCommand('TRIM', doc, new Set()).nextState!;
    const extSt = startCommand('EXTEND', doc, new Set()).nextState!;
    expect(trimSt.prompt).toContain('x,y');
    expect(extSt.prompt).toContain('x,y');

    // Typed decimal-comma semicolon point in TRIM
    const decTrim = withTypedCommaMode('decimal', () =>
      handleCommandInput(trimSt, '65,0;0', doc, null, 4),
    );
    expect(decTrim.result.docPatch).toBeDefined();
    const trimmedLines = decTrim.result.docPatch!(doc).entities.filter((e) => e.type === 'line' && Math.abs(e.p1.y) < 1e-3 && Math.abs(e.p2.y) < 1e-3);
    expect(trimmedLines.length).toBe(2); // middle [50..80] removed -> split into 2 pieces

    // Typed decimal-comma semicolon point in EXTEND
    const decExt = withTypedCommaMode('decimal', () =>
      handleCommandInput(extSt, '28,5;20', doc, null, 4),
    );
    expect(decExt.result.docPatch).toBeDefined();
    const extended = decExt.result.docPatch!(doc).entities.find((e) => e.id === 'lineShort');
    expect(extended?.type === 'line' && Math.abs(extended.p2.x - 50) < 1e-3).toBe(true);
  });

  it('4) reports concisely what was done (split into 2 pieces, opened closed curve, chosen boundary)', () => {
    const doc = makeFixture();
    const trimSt = startCommand('TRIM', doc, new Set()).nextState!;

    // Trimming middle of lineCross splits it into 2 pieces
    const splitRes = handleCommandPoint(trimSt, { x: 65, y: 0 }, doc, 4);
    expect(splitRes.logs?.[0]).toBe('TRIM: Split object into 2 pieces.');

    // Trimming circle opens closed curve
    const openCircle = handleCommandPoint(trimSt, { x: 65, y: 125 }, doc, 4);
    expect(openCircle.logs?.[0]).toBe('TRIM: Opened closed curve.');

    // Multi-segment PowerTrim toast translates cleanly across all languages
    for (const lang of NON_EN) {
      expect(commandOutcomeText('TRIM', 'Trimmed 3 segments.', lang)).not.toBe('Trimmed 3 segments.');
      expect(commandOutcomeText('EXTEND', 'Extended 2 segments.', lang)).not.toBe('Extended 2 segments.');
    }
  });

  it('5) LAYER followed by a name points to -LAYER across all languages', () => {
    const hint = layerWithArgumentHint('LAYER MATT');
    expect(hint).toBeTruthy();
    expect(hint).toContain('-LAYER');
    expect(layerWithArgumentHint('LA WALLS')).toBe(hint);
    expect(layerWithArgumentHint('LAYER')).toBeNull();
    expect(layerWithArgumentHint('LINE 0,0')).toBeNull();

    for (const lang of NON_EN) {
      const tr = commandHistoryLine(hint!, lang);
      expect(tr, `LAYER hint in ${lang}`).not.toBe(hint);
      expect(tr, `LAYER hint mentions -LAYER in ${lang}`).toContain('-LAYER');
    }
  });

  it('6) keeps scripts working as before and clears TRIM/EXTEND banners on next click', () => {
    const doc = createBlankDocument('ScriptCheck', 'mm');
    const res = runCadScript([
      'LINE 0,0 100,0',
      '',
      'LINE 50,-20 50,20',
      '',
      'TRIM 80,0',
      '',
      'LINE 0,40 25,40',
      '',
      'LINE 60,20 60,60',
      '',
      'EXTEND 22,40',
      '',
    ].join('\n'), doc);
    expect(res.error).toBeUndefined();
    const trimmed = res.doc.entities.find((e) => e.type === 'line' && Math.abs(e.p1.y) < 1e-3 && Math.abs(e.p2.y) < 1e-3);
    expect(trimmed?.type === 'line' && Math.abs(trimmed.p2.x - 50) < 1e-3).toBe(true);
    const extended = res.doc.entities.find((e) => e.type === 'line' && Math.abs(e.p1.y - 40) < 1e-3 && Math.abs(e.p2.y - 40) < 1e-3);
    expect(extended?.type === 'line' && Math.abs(extended.p2.x - 60) < 1e-3).toBe(true);

    // Outcome policy clears TRIM/EXTEND banners on next canvas click, while keeping OVERKILL Undo bar
    expect(outcomeAfterCanvasClick({ cmd: 'TRIM', tone: 'warn', zero: true })).toBeNull();
    expect(outcomeAfterCanvasClick({ cmd: 'TRIM', tone: 'success', undoDepth: 2 })).toBeNull();
    expect(outcomeAfterCanvasClick({ cmd: 'EXTEND', tone: 'warn', zero: true })).toBeNull();
    const overkill = { cmd: 'OVERKILL', tone: 'success' as const, undoDepth: 2 };
    expect(outcomeAfterCanvasClick(overkill)).toBe(overkill);
    expect(outcomeAfterCommandStep({ cmd: 'TRIM', tone: 'warn', zero: true }, 'TRIM')).toBeNull();
    expect(outcomeAfterCommandStep(overkill, 'TRIM')).toBe(overkill);
  });

  it('7) K6: prompt says click trims right away with all objects as cutting edges, and Enter at step 0 stays in TRIM/EXTEND until at least one edit', () => {
    const doc = makeFixture();
    const trimSt = startCommand('TRIM', doc, new Set()).nextState!;
    expect(trimSt.prompt).toMatch(/right away/i);
    expect(trimSt.prompt).toMatch(/all objects are cutting edges/i);

    // Enter at step 0 stays in TRIM and explains that all objects are already cutting edges
    const enter0 = handleCommandInput(trimSt, '', doc, null, 4);
    expect(enter0.nextState?.name).toBe('TRIM');
    expect(enter0.logs?.[0]).toContain('All objects are already cutting edges');
    expect(enter0.outcome?.cmd).toBe('TRIM');
    expect(enter0.outcome?.zero).toBe(true);

    // Clicking once trims right away (zero extra clicks) and increments step; Enter afterwards finishes TRIM
    const cut1 = handleCommandPoint(enter0.nextState!, { x: 65, y: 0 }, doc, 4);
    expect(cut1.docPatch).toBeDefined();
    expect(cut1.nextState?.name).toBe('TRIM');
    expect(cut1.nextState?.step).toBeGreaterThanOrEqual(1);
    const enterAfterCut = handleCommandInput(cut1.nextState!, '', cut1.docPatch!(doc), null, 4);
    expect(enterAfterCut.nextState).toBeNull();

    // Same for EXTEND: Enter at step 0 stays in EXTEND with short message; Enter after extending finishes EXTEND
    const extSt = startCommand('EXTEND', doc, new Set()).nextState!;
    expect(extSt.prompt).toMatch(/right away/i);
    expect(extSt.prompt).toMatch(/all objects are boundaries/i);
    const extEnter0 = handleCommandInput(extSt, '', doc, null, 4);
    expect(extEnter0.nextState?.name).toBe('EXTEND');
    expect(extEnter0.logs?.[0]).toContain('All objects are already boundaries');
    const ext1 = handleCommandPoint(extEnter0.nextState!, { x: 28, y: 20 }, doc, 4);
    expect(ext1.docPatch).toBeDefined();
    const extEnter1 = handleCommandInput(ext1.nextState!, '', ext1.docPatch!(doc), null, 4);
    expect(extEnter1.nextState).toBeNull();
  });
});

describe('Curve edits before and after the click', () => {
  it('previews just the cut interval and updates as the pointer crosses a cutter', () => {
    const doc = makeFixture();
    const st = startCommand('TRIM', doc, new Set()).nextState!;
    const preview = curveEditPreview(doc, st, 'lineCross');
    expect(preview?.({ x: 65, y: 0 })?.piece).toMatchObject({ type: 'line', p1: { x: 50 }, p2: { x: 80 } });
    expect(preview?.({ x: 10, y: 0 })?.piece).toMatchObject({ p1: { x: 0 }, p2: { x: 50 } });
    expect(doc.entities[2]).toMatchObject({ p1: { x: 0 }, p2: { x: 110 } });
  });

  it('shows the nearest stop and respects an explicit boundary beyond it', () => {
    const doc = makeFixture();
    const st = startCommand('EXTEND', doc, new Set()).nextState!;
    const at = { x: 29, y: 20 };
    const limited = handleCommandPoint(handleCommandInput(st, 'B', doc, null, 1).nextState!, { x: 80, y: 35 }, doc, 1).nextState!;
    for (const [state, x] of [[st, 50], [limited, 80]] as const) {
      const hover = curveEditPreview(doc, state, 'lineShort');
      expect(hover?.(at)).toMatchObject({ piece: { type: 'line', p1: { x: 30, y: 20 }, p2: { x, y: 20 } }, stop: { x, y: 20 } });
      expect(hover?.({ x: 1, y: 20 })).toBeNull();
      const after = handleCommandPoint(state, at, doc, 1).docPatch!(doc);
      expect(after.entities[4]).toMatchObject({ p2: { x, y: 20 } });
    }
  });

  it('preserves circular and elliptical arcs, polyline corners and spline geometry in the removed span', () => {
    const doc = makeFixture();
    const st = startCommand('TRIM', doc, new Set()).nextState!;
    const cuts = doc.entities.slice(0, 2);
    for (const [id, point, expected] of [
      ['cir2', { x: 65, y: 125 }, 'arc'],
      ['ellFull', { x: 65, y: -35 }, 'ellipse'],
      ['polyClosed', { x: 40, y: -80 }, 'polyline'],
      ['splClosed', { x: 40, y: 180 }, 'spline'],
    ] as const) {
      const fixture = { ...doc, entities: [...cuts, doc.entities.find(e => e.id === id)!] };
      const piece = curveEditPreview(fixture, st, id)?.(point)?.piece;
      expect(piece?.type, id).toBe(expected);
      if (piece?.type === 'arc' || piece?.type === 'ellipse') {
        expect(piece.startAngle!).toBeLessThan(Math.PI / 2);
        expect(piece.endAngle!).toBeGreaterThan(Math.PI / 2);
      }
      if (piece?.type === 'polyline') expect(piece.vertices.map(p => p.x)).toEqual([50, 40, 40, 50]);
    }
  });

  it('excludes text, the boundary itself and a boundary pick from the cut preview', () => {
    const doc = makeFixture();
    const st = startCommand('TRIM', doc, new Set()).nextState!;
    const pick = handleCommandInput(st, 'B', doc, null, 1).nextState!;
    expect(curveEditPreview(doc, pick, 'lineCross')).toBeNull();
    const limited = handleCommandPoint(pick, { x: 50, y: 35 }, doc, 1).nextState!;
    expect(curveEditPreview(doc, limited, 'cut50')).toBeNull();
    expect(curveEditPreview(doc, limited, 'lineCross')?.({ x: 65, y: 0 })?.piece).toMatchObject({ p1: { x: 50 }, p2: { x: 110 } });
    expect(curveEditPreview(doc, st, 'txt1')).toBeNull();
  });

  it.each(['TRIM', 'EXTEND'])('%s uses preselected edges for both preview and edit', cmd => {
    const doc = makeFixture();
    for (const ids of [['cut80'], ['cut50', 'cut80']]) {
      const result = startCommand(cmd, doc, new Set(ids));
      const st = result.nextState!;
      expect(st.mode).toBe('LIMITED');
      expect(st.entityIds).toEqual(ids);
      expect(result.selection?.size).toBe(0);
      const trim = cmd === 'TRIM';
      const at = trim ? { x: 65, y: 0 } : { x: 28, y: 20 };
      const target = trim ? 'lineCross' : 'lineShort';
      const expected = ids.length === 1 ? 80 : 50;
      const preview = curveEditPreview(doc, st, target)?.(at);
      if (trim) expect(preview?.piece).toMatchObject({ p1: { x: ids.length === 1 ? 0 : 50 }, p2: { x: 80 } });
      else expect(preview?.stop).toEqual({ x: expected, y: 20 });
      const edited = handleCommandPoint(st, at, doc, 1);
      expect(edited.docPatch!(doc).entities.find(e => e.id === target)).toMatchObject(
        trim && ids.length === 1 ? { p1: { x: 80 } } : { p2: { x: expected } });
      expect(edited.nextState?.mode).toBeUndefined();
      expect(edited.pushUndo).toBe(true);
    }
  });

  it.each(['TRIM', 'EXTEND'])('%s confirms existing boundaries on Enter and supports adding another', cmd => {
    const doc = makeFixture();
    const st = startCommand(cmd, doc, new Set()).nextState!;
    const picking = handleCommandInput(st, 'B', doc, null, 1).nextState!;
    expect(handleCommandInput(picking, '', doc, null, 1).nextState).toEqual(st);
    const first = handleCommandPoint(picking, { x: 80, y: 35 }, doc, 1).nextState!;
    const confirmed = handleCommandInput(first, '', doc, null, 1);
    expect(confirmed.nextState).toMatchObject({ mode: 'LIMITED', entityIds: ['cut80'] });
    expect(confirmed.outcome?.summary).toContain('confirmed');
    const add = first.options.find(o => o.label === 'Add boundary')!;
    const more = handleCommandInput(first, add.keyword, doc, null, 1).nextState!;
    expect(handleCommandInput(more, '', doc, null, 1).nextState?.entityIds).toEqual(['cut80']);
    const second = handleCommandPoint(more, { x: 50, y: 35 }, doc, 1).nextState!;
    expect(second.entityIds).toEqual(['cut80', 'cut50']);
    expect(handleCommandPoint(second, { x: 50, y: 35 }, doc, 1).docPatch).toBeUndefined();
    expect(handleCommandInput(second, 'All', doc, null, 1).nextState).toEqual(st);
    for (const lang of NON_EN) {
      expect(commandPrompt(second, lang)).not.toContain('Selected boundaries');
      expect(commandChoiceLabel(add, cmd, lang)).not.toBe(add.label);
      expect(commandHistoryLine(confirmed.logs![0], lang)).not.toBe(confirmed.logs![0]);
    }
  });

  it.each(['TRIM', 'EXTEND', 'OFFSET'])('%s explains a block pick in every language and waits for another pick', (cmd) => {
    const doc = makeFixture();
    doc.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [doc.entities[2]] };
    doc.entities.push({ ...makeBaseProps(doc), type: 'insert', id: 'block', blockName: 'B', position: { x: 0, y: 300 }, rotation: 0, scaleX: 1, scaleY: 1 });
    const st = startCommand(cmd, doc, new Set()).nextState!;
    const result = handleCommandPoint(st, { x: 12, y: 300 }, doc, 1);
    expect(result.outcome?.summary).toMatch(/block.*EXPLODE/i);
    expect(result.nextState).toEqual(st);
    expect(result.docPatch).toBeUndefined();
    for (const lang of NON_EN) expect(commandHistoryLine(result.logs![0], lang)).not.toBe(result.logs![0]);
  });

  it('keeps preselection through a layer change and rejects the whole batch when one copy cannot fit', () => {
    const doc = makeFixture();
    const st = startCommand('OFFSET', doc, new Set(['lineCross', 'cir2'])).nextState!;
    const layer = handleCommandInput(st, 'Source', doc, null, 1).nextState!;
    const side = handleCommandInput(layer, '30', doc, null, 1).nextState!;
    const center = { x: 65, y: 100 };
    expect(side.entityIds).toEqual(['lineCross', 'cir2']);
    expect(computeCommandPreview(side, center, doc).entities).toEqual([]);
    expect(handleCommandPoint(side, center, doc, 1).docPatch).toBeUndefined();
  });

  it.each([['5', 1], ['', 2]] as const)('offsets preselected curves together after distance "%s"', (input, count) => {
    const doc = makeFixture();
    const ids = ['lineCross', 'lineShort'].slice(0, count);
    const st = startCommand('OFFSET', doc, new Set(ids)).nextState!;
    for (const lang of NON_EN) {
      expect(commandPrompt(st, lang)).not.toContain('Specify distance');
    }
    const side = handleCommandInput(st, input, doc, null, 1).nextState!;
    expect(side.entityIds).toEqual(ids);
    expect(side.step).toBe(1);
    const at = { x: 10, y: 40 };
    expect(computeCommandPreview(side, at, doc).entities).toHaveLength(count);
    const result = handleCommandPoint(side, at, doc, 1);
    expect(result.pushUndo).toBe(true);
    expect(result.docPatch!(doc).entities).toHaveLength(doc.entities.length + count);
    expect(result.nextState?.entityIds).toEqual([]);
  });
});
