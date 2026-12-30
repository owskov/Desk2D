// rektangel-dyn-felter-01 (K2): Dynamic Input fields at the cursor for RECTANG and 2-corner box commands
// must be Width and Height in drawing units (no angle sign), following cursor direction when unsigned
// and obeying explicit minus signs, comma choice, rotated RECTANG, rotated UCS, imperial feet-inches, and extremes.
import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  parseCadInput,
  parseNumberExpr,
  withInputUnits,
  type CadDocument,
  type CadUnit,
  type PolylineEntity,
} from '@core/index';
import {
  handleCommandInput,
  handleCommandPoint,
  isRectSizeStep,
  rectSizeRotationRad,
  startCommand,
  type ActiveCommandState,
} from './commandRunner';
import {
  inspectRectCursorComma,
  placeRectHud,
  rectLocalDelta,
  resolveCursorEntry,
  type CursorEntryContext,
} from './cursorEntry';

function rectBounds(ent: PolylineEntity) {
  const xs = ent.vertices.map((v) => v.x);
  const ys = ent.vertices.map((v) => v.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY };
}

function rectEdges(ent: PolylineEntity) {
  const [v0, v1, v2] = ent.vertices;
  const e1 = Math.hypot(v1.x - v0.x, v1.y - v0.y);
  const e2 = Math.hypot(v2.x - v1.x, v2.y - v1.y);
  const angleDeg = ((Math.atan2(v1.y - v0.y, v1.x - v0.x) * 180) / Math.PI + 360) % 360;
  return { e1, e2, angleDeg, v0 };
}

function commitRectDyn(
  state: ActiveCommandState,
  doc: CadDocument,
  cursor: { x: number; y: number },
  wText: string,
  hText: string,
  opts: Partial<CursorEntryContext> = {},
) {
  const base = state.basePoint!;
  const rotRad = rectSizeRotationRad(state, doc.ucs);
  const { dx, dy } = rectLocalDelta(base, cursor, rotRad);
  const entry = resolveCursorEntry(state, wText, hText, {
    liveDist: Math.hypot(cursor.x - base.x, cursor.y - base.y),
    liveAngleUcs: ((Math.atan2(cursor.y - base.y, cursor.x - base.x) * 180) / Math.PI + 360) % 360,
    inferConstraints: false,
    liveDx: dx,
    liveDy: dy,
    units: doc.settings.units,
    commaMode: opts.commaMode ?? 'separator',
    ucs: doc.ucs,
    ...opts,
  });
  if (entry.kind === 'click') {
    return { entry, res: handleCommandPoint(state, cursor, doc, 0.5) };
  }
  if (entry.kind === 'text') {
    return { entry, res: handleCommandInput(state, entry.input, doc, cursor, 0.5) };
  }
  return { entry, res: null };
}

function startRectAfterFirstCorner(doc: CadDocument, p1 = { x: 0, y: 0 }, preInputs: string[] = []): ActiveCommandState {
  let state = startCommand('RECTANG', doc, new Set()).nextState!;
  for (const inp of preInputs) {
    state = handleCommandInput(state, inp, doc, null, 0.5).nextState!;
  }
  return handleCommandPoint(state, p1, doc, 0.5).nextState!;
}

describe('isRectSizeStep classification', () => {
  it('enables Width/Height cursor mode for RECTANG and 2-corner box steps, not LINE/PLINE/WIPEOUT or sub-prompts', () => {
    const doc = createBlankDocument('Rect', 'mm');
    const r0 = startCommand('RECTANG', doc, new Set()).nextState!;
    expect(isRectSizeStep(r0)).toBe(false);

    const r1 = handleCommandPoint(r0, { x: 0, y: 0 }, doc, 0.5).nextState!;
    expect(isRectSizeStep(r1)).toBe(true);

    // Sub-options inside RECTANG are single-value steps, not 2-corner Width/Height.
    const rDimW = handleCommandInput(r1, 'D', doc, null, 0.5).nextState!;
    expect(isRectSizeStep(rDimW)).toBe(false);
    const rDimH = handleCommandInput(rDimW, '500', doc, null, 0.5).nextState!;
    expect(isRectSizeStep(rDimH)).toBe(false);
    const rRotWait = handleCommandInput(r1, 'R', doc, null, 0.5).nextState!;
    expect(isRectSizeStep(rRotWait)).toBe(false);
    const rRotDone = handleCommandInput(rRotWait, '30', doc, null, 0.5).nextState!;
    expect(isRectSizeStep(rRotDone)).toBe(true);

    // Same-pattern 2-corner boxes: ZOOM, PDFCLIP, XCLIP, IMAGECLIP
    const z0 = startCommand('ZOOM', doc, new Set()).nextState!;
    const z1 = handleCommandPoint(z0, { x: 0, y: 0 }, doc, 0.5).nextState!;
    expect(isRectSizeStep(z1)).toBe(true);

    const pdfClip1: ActiveCommandState = {
      name: 'PDFCLIP',
      step: 1,
      prompt: 'PDFCLIP: Pick opposite corner:',
      options: [],
      points: [{ x: 0, y: 0 }],
      basePoint: { x: 0, y: 0 },
      entityIds: ['pdf-1'],
    };
    expect(isRectSizeStep(pdfClip1)).toBe(true);

    for (const clipCmd of ['XCLIP', 'IMAGECLIP'] as const) {
      expect(
        isRectSizeStep({
          name: clipCmd,
          step: 1,
          prompt: `${clipCmd}: Pick opposite corner of rectangular clip boundary:`,
          options: [],
          points: [{ x: 0, y: 0 }],
          basePoint: { x: 0, y: 0 },
          entityIds: ['e-1'],
        }),
      ).toBe(true);
    }

    // LINE, PLINE, WIPEOUT (multi-vertex polygon), CIRCLE must keep polar / single-value behavior.
    for (const cmd of ['LINE', 'PLINE', 'WIPEOUT', 'CIRCLE'] as const) {
      const s0 = startCommand(cmd, doc, new Set()).nextState!;
      const s1 = handleCommandPoint(s0, { x: 0, y: 0 }, doc, 0.5).nextState!;
      expect(isRectSizeStep(s1), cmd).toBe(false);
    }
  });
});

describe('RECTANG dynamic Width/Height entry (K2)', () => {
  it('500 Tab 200 creates an exact 500 x 200 rectangle, not 469.85 x 171.01', () => {
    const doc = createBlankDocument('Shelf', 'mm');
    const state = startRectAfterFirstCorner(doc, { x: 10, y: 20 });
    const { res } = commitRectDyn(state, doc, { x: 180, y: 95 }, '500', '200');
    expect(res?.nextState).toBeNull();
    const after = res!.docPatch!(doc);
    const rect = after.entities[0] as PolylineEntity;
    const b = rectBounds(rect);
    expect(b.minX).toBeCloseTo(10, 9);
    expect(b.maxX).toBeCloseTo(510, 9);
    expect(b.minY).toBeCloseTo(20, 9);
    expect(b.maxY).toBeCloseTo(220, 9);
    expect(b.w).toBeCloseTo(500, 9);
    expect(b.h).toBeCloseTo(200, 9);
  });

  it('unsigned numbers follow cursor quadrant, while explicit minus sets its own direction', () => {
    const doc = createBlankDocument('Dir', 'mm');
    const state = startRectAfterFirstCorner(doc, { x: 100, y: 100 });

    // Cursor in bottom-left (-x, -y): unsigned 500, 200 goes left-down.
    const bl = commitRectDyn(state, doc, { x: 40, y: 30 }, '500', '200').res!.docPatch!(doc).entities[0] as PolylineEntity;
    expect(rectBounds(bl)).toMatchObject({ minX: -400, maxX: 100, minY: -100, maxY: 100, w: 500, h: 200 });

    // Cursor in top-right (+x, +y), explicit -500 and unsigned 200: goes left-up.
    const lu = commitRectDyn(state, doc, { x: 250, y: 180 }, '-500', '200').res!.docPatch!(doc).entities[0] as PolylineEntity;
    expect(rectBounds(lu)).toMatchObject({ minX: -400, maxX: 100, minY: 100, maxY: 300, w: 500, h: 200 });

    // Cursor in bottom-left (-x, -y), explicit -500 and -200: must NOT double-negate! Still left-down.
    const blMinus = commitRectDyn(state, doc, { x: 40, y: 30 }, '-500', '-200').res!.docPatch!(doc).entities[0] as PolylineEntity;
    expect(rectBounds(blMinus)).toMatchObject({ minX: -400, maxX: 100, minY: -100, maxY: 100, w: 500, h: 200 });

    // Cursor right on first corner (0, 0 delta): defaults cleanly to +x, +y.
    const atOrigin = commitRectDyn(state, doc, { x: 100, y: 100 }, '500', '200').res!.docPatch!(doc).entities[0] as PolylineEntity;
    expect(rectBounds(atOrigin)).toMatchObject({ minX: 100, maxX: 600, minY: 100, maxY: 300, w: 500, h: 200 });
  });

  it('supports typing only Width or only Height while keeping the other from the cursor', () => {
    const doc = createBlankDocument('Single', 'mm');
    const state = startRectAfterFirstCorner(doc, { x: 0, y: 0 });
    const onlyW = commitRectDyn(state, doc, { x: 120, y: -75 }, '500', '').res!.docPatch!(doc).entities[0] as PolylineEntity;
    expect(rectBounds(onlyW)).toMatchObject({ minX: 0, maxX: 500, minY: -75, maxY: 0, w: 500, h: 75 });

    const onlyH = commitRectDyn(state, doc, { x: -120, y: 75 }, '', '200').res!.docPatch!(doc).entities[0] as PolylineEntity;
    expect(rectBounds(onlyH)).toMatchObject({ minX: -120, maxX: 0, minY: 0, maxY: 200, w: 120, h: 200 });
  });

  it('keeps rotated RECTANG, Fillet, Chamfer, @-coords, and rotated UCS exact', () => {
    // Rotated RECTANG (30 deg)
    const doc = createBlankDocument('Rot', 'mm');
    const rotState = startRectAfterFirstCorner(doc, { x: 0, y: 0 }, ['R', '30']);
    const rotCursor = { x: 100, y: 120 };
    const rotRes = commitRectDyn(rotState, doc, rotCursor, '500', '200').res!;
    expect(rotRes.logs?.[0]).toContain('500.00 x 200.00');
    expect(rotRes.logs?.[0]).toContain('Rot=30°');

    // Fillet & Chamfer
    const filState = startRectAfterFirstCorner(doc, { x: 0, y: 0 }, ['F', '10']);
    const filRes = commitRectDyn(filState, doc, { x: 100, y: 100 }, '500', '200').res!;
    expect(filRes.logs?.[0]).toContain('500.00 x 200.00, F=10');

    const chState = startRectAfterFirstCorner(doc, { x: 0, y: 0 }, ['C', '10']);
    const chRes = commitRectDyn(chState, doc, { x: 100, y: 100 }, '500', '200').res!;
    expect(chRes.logs?.[0]).toContain('500.00 x 200.00, C=10');

    // @-coordinates still work as before
    const plainState = startRectAfterFirstCorner(doc, { x: 10, y: 20 });
    const atRes = commitRectDyn(plainState, doc, { x: 100, y: 100 }, '@500,200', '').res!;
    expect(rectBounds(atRes.docPatch!(doc).entities[0] as PolylineEntity)).toMatchObject({
      minX: 10, maxX: 510, minY: 20, maxY: 220, w: 500, h: 200,
    });

    // Rotated UCS (30 deg, shifted origin): RECTANG aligns with the 30° UCS axes and 500 Tab 200 yields exact 500 x 200!
    const ucsDoc = createBlankDocument('Ucs', 'mm');
    ucsDoc.ucs = { origin: { x: 50, y: 25 }, rotation: Math.PI / 6 };
    const ucsState = startRectAfterFirstCorner(ucsDoc, { x: 10, y: 20 });
    const ucsRes = commitRectDyn(ucsState, ucsDoc, { x: 200, y: 150 }, '500', '200').res!;
    const ucsRect = ucsRes.docPatch!(ucsDoc).entities[0] as PolylineEntity;
    const ucsE = rectEdges(ucsRect);
    expect(ucsE.v0.x).toBeCloseTo(10, 6);
    expect(ucsE.v0.y).toBeCloseTo(20, 6);
    expect(ucsE.e1).toBeCloseTo(500, 6);
    expect(ucsE.e2).toBeCloseTo(200, 6);
    expect(ucsE.angleDeg).toBeCloseTo(30, 6);

    // Dimensions (D) option still works as before
    const dStep1 = handleCommandInput(plainState, 'D', doc, null, 0.5).nextState!;
    const dStep2 = handleCommandInput(dStep1, '500', doc, null, 0.5).nextState!;
    const dDone = handleCommandInput(dStep2, '200', doc, null, 0.5);
    expect(rectBounds(dDone.docPatch!(doc).entities[0] as PolylineEntity)).toMatchObject({ w: 500, h: 200 });
  });

  it('keeps RECTANG scripts and AREA object measurement unchanged', async () => {
    const { runCadScript } = await import('@scripting/index');
    const scr = runCadScript('RECTANG\n0,0\n500,200\n', createBlankDocument('Scr', 'mm'));
    const rect = scr.doc.entities[0] as PolylineEntity;
    expect(rectBounds(rect)).toMatchObject({ minX: 0, maxX: 500, minY: 0, maxY: 200, w: 500, h: 200 });

    const area0 = startCommand('AREA', scr.doc, new Set()).nextState!;
    const areaObj = handleCommandInput(area0, 'O', scr.doc, null, 5).nextState!;
    const areaRes = handleCommandPoint(areaObj, { x: 0, y: 100 }, scr.doc, 5);
    expect(areaRes.logs?.[0]).toContain('Area = 100000.00');
  });

  it('supports imperial inches (including 6\'2"), feet, very small, and very large numbers', () => {
    expect(withInputUnits('in', () => parseNumberExpr(`6'2"`)).result).toBeCloseTo(74, 9);
    expect(withInputUnits('in', () => parseNumberExpr(`6'-2-1/2"`)).result).toBeCloseTo(74.5, 9);
    expect(withInputUnits('in', () => parseNumberExpr(`-6'2"`)).result).toBeCloseTo(-74, 9);
    expect(withInputUnits('ft', () => parseNumberExpr(`6'2"`)).result).toBeCloseTo(6 + 2 / 12, 9);
    expect(withInputUnits('mm', () => parseNumberExpr(`6'2"`)).result).toBeNull();

    const inDoc = createBlankDocument('Inch', 'in');
    const inState = startRectAfterFirstCorner(inDoc, { x: 0, y: 0 });
    const inRect = commitRectDyn(inState, inDoc, { x: 20, y: 10 }, `6'2"`, `3'4"`).res!.docPatch!(inDoc).entities[0] as PolylineEntity;
    expect(rectBounds(inRect).w).toBeCloseTo(74, 9);
    expect(rectBounds(inRect).h).toBeCloseTo(40, 9);

    const ftDoc = createBlankDocument('Feet', 'ft');
    const ftState = startRectAfterFirstCorner(ftDoc, { x: 0, y: 0 });
    const ftRect = commitRectDyn(ftState, ftDoc, { x: 5, y: 5 }, `6'2"`, `3'6"`).res!.docPatch!(ftDoc).entities[0] as PolylineEntity;
    expect(rectBounds(ftRect).w).toBeCloseTo(6 + 2 / 12, 9);
    expect(rectBounds(ftRect).h).toBeCloseTo(3.5, 9);

    // Very small and very large numbers
    const mmDoc = createBlankDocument('Scale', 'mm');
    const smallState = startRectAfterFirstCorner(mmDoc, { x: 0, y: 0 });
    const tiny = commitRectDyn(smallState, mmDoc, { x: 1, y: 1 }, '0.001', '0.002').res!.docPatch!(mmDoc).entities[0] as PolylineEntity;
    expect(rectBounds(tiny).w).toBeCloseTo(0.001, 9);
    expect(rectBounds(tiny).h).toBeCloseTo(0.002, 9);

    const huge = commitRectDyn(smallState, mmDoc, { x: 1000, y: 1000 }, '1000000', '500000').res!.docPatch!(mmDoc).entities[0] as PolylineEntity;
    expect(rectBounds(huge).w).toBeCloseTo(1000000, 6);
    expect(rectBounds(huge).h).toBeCloseTo(500000, 6);

    // Also verify parseCadInput with feet-inches coordinates in inch drawings
    const pt = withInputUnits('in', () => parseCadInput(`@6'2",3'4"`, { x: 0, y: 0 })).result;
    expect(pt).toEqual({ kind: 'point', point: { x: 74, y: 40 } });
  });

  it('checks a marked decimal comma using the rectangle document even when another document is active', () => {
    const state = startRectAfterFirstCorner(createBlankDocument('Frame', 'in'), { x: 0, y: 0 });
    const width = "1'-4,5\"";
    withInputUnits('mm', () => {
      expect(inspectRectCursorComma(state, width, '8', null, 'in').action).toBe('ask');
      expect(inspectRectCursorComma(state, width, '8', null, 'ft').action).toBe('ask');
    });
    withInputUnits('in', () => expect(inspectRectCursorComma(state, width, '8', null, 'mm').action).toBe('refuse'));
  });

  it('respects user comma choice and shared decimal-comma rule (500,5 / 200,25 / 500,200 / 50,-90)', () => {
    const doc = createBlankDocument('Comma', 'mm');
    const state = startRectAfterFirstCorner(doc, { x: 0, y: 0 });

    // Decimal mode: 500,5 Tab 200,25 -> 500.5 x 200.25
    expect(inspectRectCursorComma(state, '500,5', '200,25', 'decimal', 'mm')).toEqual({
      action: 'none',
      readings: [
        { raw: '500,5', as: 'number', value: 500.5 },
        { raw: '200,25', as: 'number', value: 200.25 },
      ],
    });
    const decRect = commitRectDyn(state, doc, { x: 100, y: 100 }, '500,5', '200,25', { commaMode: 'decimal' })
      .res!.docPatch!(doc).entities[0] as PolylineEntity;
    expect(rectBounds(decRect).w).toBeCloseTo(500.5, 9);
    expect(rectBounds(decRect).h).toBeCloseTo(200.25, 9);

    // Decimal mode with only Width "500,200": decimal number 500.2 x live Height 80
    expect(inspectRectCursorComma(state, '500,200', '', 'decimal', 'mm')).toEqual({
      action: 'none',
      readings: [{ raw: '500,200', as: 'number', value: 500.2 }],
    });
    const decOne = commitRectDyn(state, doc, { x: 100, y: 80 }, '500,200', '', { commaMode: 'decimal' })
      .res!.docPatch!(doc).entities[0] as PolylineEntity;
    expect(rectBounds(decOne).w).toBeCloseTo(500.2, 9);
    expect(rectBounds(decOne).h).toBeCloseTo(80, 9);

    // Decimal mode with comma NOT followed by a digit (0d15c072c): "50,-90" is never read as 50.-90 = -40.
    expect(inspectRectCursorComma(state, '50,-90', '', 'decimal', 'mm')).toEqual({ action: 'cli', raw: '50,-90' });
    expect(inspectRectCursorComma(state, '50,-90', '200', 'decimal', 'mm')).toEqual({ action: 'refuse', raw: '50,-90' });
    expect(inspectRectCursorComma(state, '500', '50,-90', 'decimal', 'mm')).toEqual({ action: 'refuse', raw: '50,-90' });

    // Unset (null): asks the one-time comma dialog for ambiguous comma numbers; acceptsPoint reflects single vs two-field
    expect(inspectRectCursorComma(state, '500,5', '200,25', null, 'mm')).toEqual({
      action: 'ask',
      sampleRaw: '500,5',
      acceptsPoint: false,
    });
    expect(inspectRectCursorComma(state, '500,200', '', null, 'mm')).toEqual({
      action: 'ask',
      sampleRaw: '500,200',
      acceptsPoint: true,
    });
    expect(inspectRectCursorComma(state, '', '200,25', null, 'mm')).toEqual({
      action: 'ask',
      sampleRaw: '200,25',
      acceptsPoint: false,
    });
    // Non-ambiguous comma inputs when unset never open the dialog with NaN
    expect(inspectRectCursorComma(state, '50,-90', '', null, 'mm')).toEqual({ action: 'cli', raw: '50,-90' });
    expect(inspectRectCursorComma(state, '12,5+3', '200', null, 'mm')).toEqual({
      action: 'refuse',
      raw: '12,5+3',
      reason: 'separator-number-only',
    });

    // Separator mode: single Width "500,200" is classic x,y point via CLI; two-field or Height comma uses shared refusal reason
    expect(inspectRectCursorComma(state, '500,200', '', 'separator', 'mm')).toEqual({ action: 'cli', raw: '500,200' });
    expect(inspectRectCursorComma(state, '500,5', '200,25', 'separator', 'mm')).toEqual({
      action: 'refuse',
      raw: '500,5',
      reason: 'separator-number-only',
    });
    expect(inspectRectCursorComma(state, '500', '200,25', 'separator', 'mm')).toEqual({
      action: 'refuse',
      raw: '200,25',
      reason: 'separator-number-only',
    });
  });

  it('applies the same Width/Height behavior to ZOOM window while keeping LINE/PLINE polar', () => {
    const doc = createBlankDocument('Box', 'mm');
    const z1 = handleCommandPoint(startCommand('ZOOM', doc, new Set()).nextState!, { x: 10, y: 20 }, doc, 0.5).nextState!;
    const zRes = commitRectDyn(z1, doc, { x: 50, y: 60 }, '500', '200').res!;
    expect(zRes.zoomAction).toEqual({ window: [{ x: 10, y: 20 }, { x: 510, y: 220 }] });

    const l1 = handleCommandPoint(startCommand('LINE', doc, new Set()).nextState!, { x: 0, y: 0 }, doc, 0.5).nextState!;
    const lEntry = resolveCursorEntry(l1, '500', '200', { liveDist: 100, liveAngleUcs: 30, inferConstraints: false });
    expect(lEntry).toMatchObject({ kind: 'text', input: '@500<200', meta: 'polar' });
  });
});

describe('placeRectHud non-overlapping placement on 1280x720', () => {
  it('never covers the drawn corner or the first corner and stays inside the viewport', () => {
    const vw = 1280;
    const vh = 720;
    const hudW = 300;
    const hudH = 34;
    const cases = [
      { base: { x: 400, y: 400 }, cursor: { x: 600, y: 500 } }, // down-right
      { base: { x: 400, y: 400 }, cursor: { x: 600, y: 250 } }, // up-right
      { base: { x: 400, y: 400 }, cursor: { x: 200, y: 500 } }, // down-left
      { base: { x: 400, y: 400 }, cursor: { x: 200, y: 250 } }, // up-left
      { base: { x: 1000, y: 600 }, cursor: { x: 1265, y: 705 } }, // bottom-right edge
      { base: { x: 200, y: 100 }, cursor: { x: 15, y: 15 } }, // top-left edge
    ];
    for (const { base, cursor } of cases) {
      const pos = placeRectHud(cursor, base, hudW, hudH, vw, vh, 20, 8);
      expect(pos.left).toBeGreaterThanOrEqual(8);
      expect(pos.top).toBeGreaterThanOrEqual(8);
      expect(pos.left + hudW).toBeLessThanOrEqual(vw - 8);
      expect(pos.top + hudH).toBeLessThanOrEqual(vh - 8);
      const coversCursor =
        cursor.x >= pos.left - 4 && cursor.x <= pos.left + hudW + 4 &&
        cursor.y >= pos.top - 4 && cursor.y <= pos.top + hudH + 4;
      expect(coversCursor, JSON.stringify({ base, cursor, pos })).toBe(false);
    }
  });
});
