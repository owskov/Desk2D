import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  resolveSnap,
  type CadDocument,
  type LineEntity,
} from '@core/index';
import {
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  isObjectPickStep,
  isRectSizeStep,
  snapDocForCommandStep,
  startCommand,
  type ActiveCommandState,
} from './commandRunner';
import { rectLocalDelta, resolveCursorEntry } from './cursorEntry';

function makePlotWindowState(step: 0 | 1, first = { x: 0, y: 0 }): ActiveCommandState {
  return step === 0
    ? {
        name: 'UX_PICK',
        mode: 'plot-window',
        step: 0,
        points: [],
        options: [],
        prompt: 'PLOT WINDOW: Click first corner of the area to plot (Esc to cancel):',
      }
    : {
        name: 'UX_PICK',
        mode: 'plot-window',
        step: 1,
        points: [first],
        basePoint: first,
        options: [],
        prompt: 'PLOT WINDOW: Click opposite corner (Esc to cancel):',
      };
}

describe('pdf-vindue-polar-01: two-corner rectangular steps never lock to POLAR/ORTHO/ISO', () => {
  it('suppresses POLAR 45° (default), ORTHO and Isometric Snap for plot-window, RECTANG, PDFCLIP, XCLIP, IMAGECLIP and ZOOM', () => {
    const baseDoc = createBlankDocument('TwoCornerSnap', 'mm');
    const polarDoc: CadDocument = { ...baseDoc, settings: { ...baseDoc.settings, polar: true, polarAngleDeg: 45, ortho: false } };
    const orthoDoc: CadDocument = { ...baseDoc, settings: { ...baseDoc.settings, polar: false, ortho: true } };
    const isoDoc: CadDocument = { ...baseDoc, settings: { ...baseDoc.settings, polar: false, ortho: false, isometricSnap: true, isoplane: 'top' } };

    // Build genuine step-1 opposite-corner states for every two-corner box command
    const rectPlain = handleCommandPoint(startCommand('RECTANG', baseDoc, new Set()).nextState!, { x: 0, y: 0 }, baseDoc, 0.5).nextState!;
    const rectRot = handleCommandPoint(
      handleCommandInput(handleCommandInput(startCommand('RECTANG', baseDoc, new Set()).nextState!, 'R', baseDoc, null, 0.5).nextState!, '30', baseDoc, null, 0.5).nextState!,
      { x: 0, y: 0 },
      baseDoc,
      0.5,
    ).nextState!;
    const rectFillet = handleCommandPoint(
      handleCommandInput(handleCommandInput(startCommand('RECTANG', baseDoc, new Set()).nextState!, 'F', baseDoc, null, 0.5).nextState!, '5', baseDoc, null, 0.5).nextState!,
      { x: 0, y: 0 },
      baseDoc,
      0.5,
    ).nextState!;
    const rectChamfer = handleCommandPoint(
      handleCommandInput(handleCommandInput(startCommand('RECTANG', baseDoc, new Set()).nextState!, 'C', baseDoc, null, 0.5).nextState!, '5', baseDoc, null, 0.5).nextState!,
      { x: 0, y: 0 },
      baseDoc,
      0.5,
    ).nextState!;
    const zoomWin = handleCommandPoint(startCommand('ZOOM', baseDoc, new Set()).nextState!, { x: 0, y: 0 }, baseDoc, 0.5).nextState!;
    const pdfClip: ActiveCommandState = {
      name: 'PDFCLIP',
      step: 1,
      points: [{ x: 0, y: 0 }],
      basePoint: { x: 0, y: 0 },
      entityIds: ['pdf-1'],
      options: [],
      prompt: 'PDFCLIP: Pick opposite corner:',
    };
    const xClipRect: ActiveCommandState = {
      name: 'XCLIP',
      step: 1,
      points: [{ x: 0, y: 0 }],
      basePoint: { x: 0, y: 0 },
      entityIds: ['xr-1'],
      options: [],
      prompt: 'XCLIP: Pick opposite corner of rectangular clip boundary:',
    };
    const imgClipRect: ActiveCommandState = {
      name: 'IMAGECLIP',
      step: 1,
      points: [{ x: 0, y: 0 }],
      basePoint: { x: 0, y: 0 },
      entityIds: ['img-1'],
      options: [],
      prompt: 'IMAGECLIP: Pick opposite corner of rectangular clip boundary:',
    };
    const plotWin = makePlotWindowState(1, { x: 0, y: 0 });

    const twoCornerStates: Array<[string, ActiveCommandState]> = [
      ['UX_PICK plot-window', plotWin],
      ['RECTANG plain', rectPlain],
      ['RECTANG rotated 30°', rectRot],
      ['RECTANG fillet', rectFillet],
      ['RECTANG chamfer', rectChamfer],
      ['PDFCLIP rect', pdfClip],
      ['XCLIP rect', xClipRect],
      ['IMAGECLIP rect', imgClipRect],
      ['ZOOM window', zoomWin],
    ];

    // Cursor (127, 136) has angle 46.96° — within 4.5° of 45°, the exact trigger from the UX report
    const cursor = { x: 127, y: 136 };

    for (const [label, st] of twoCornerStates) {
      expect(isRectSizeStep(st), `${label} must be isRectSizeStep`).toBe(true);

      for (const [modeLabel, d] of [
        ['POLAR 45°', polarDoc],
        ['ORTHO', orthoDoc],
        ['ISO', isoDoc],
      ] as const) {
        const snapDoc = snapDocForCommandStep(d, st);
        const snap = resolveSnap(cursor, snapDoc, 1, st.basePoint ?? null);
        expect(snap.point.x, `${label} under ${modeLabel} X`).toBeCloseTo(127, 6);
        expect(snap.point.y, `${label} under ${modeLabel} Y`).toBeCloseTo(136, 6);
        expect(snap.kind, `${label} under ${modeLabel} kind`).toBeNull();
        expect(snap.guides, `${label} under ${modeLabel} guides`).toHaveLength(0);
      }
    }
  });

  it('keeps OSNAP on corners, Grid Snap, and OTrack working during plot-window and RECTANG', () => {
    const doc = createBlankDocument('OsnapKeep', 'mm');
    const edge: LineEntity = {
      ...makeBaseProps(doc),
      type: 'line',
      p1: { x: 10, y: 10 },
      p2: { x: 130, y: 144 },
    };
    doc.entities = [edge];
    doc.settings.polar = true;
    doc.settings.polarAngleDeg = 45;
    doc.settings.osnapEnabled = true;

    const plotWin = makePlotWindowState(1, { x: 10, y: 10 });
    const snapDoc = snapDocForCommandStep(doc, plotWin);

    // Near endpoint (130, 144) — OSNAP endpoint must snap cleanly!
    const epSnap = resolveSnap({ x: 129, y: 143 }, snapDoc, 1, plotWin.basePoint ?? null);
    expect(epSnap.kind).toBe('endpoint');
    expect(epSnap.point).toEqual({ x: 130, y: 144 });

    // Free space near -45° well away from the line and its extension ray — follows cursor without POLAR square-lock
    const freeSnap = resolveSnap({ x: 137, y: -126 }, snapDoc, 1, plotWin.basePoint ?? null);
    expect(freeSnap.kind).toBeNull();
    expect(freeSnap.point).toEqual({ x: 137, y: -126 });

    // Grid Snap (F9) still snaps X and Y independently when enabled
    const gridDoc: CadDocument = {
      ...doc,
      entities: [],
      settings: { ...doc.settings, polar: false, ortho: true, snapEnabled: true, snapSpacing: 10 },
    };
    const gridSnap = resolveSnap({ x: 127, y: 136 }, snapDocForCommandStep(gridDoc, plotWin), 1, plotWin.basePoint ?? null);
    expect(gridSnap.kind).toBe('grid');
    expect(gridSnap.point).toEqual({ x: 130, y: 140 });

    // OTrack still aligns when a tracked point is acquired
    const otDoc: CadDocument = {
      ...doc,
      entities: [],
      settings: { ...doc.settings, polar: true, otrack: true },
    };
    const otSnap = resolveSnap({ x: 127, y: 136 }, snapDocForCommandStep(otDoc, plotWin), 1, plotWin.basePoint ?? null, [{ x: 125, y: 20 }]);
    expect(otSnap.kind).toBe('otrack');
    expect(otSnap.point.x).toBeCloseTo(125, 6);
    expect(otSnap.point.y).toBeCloseTo(136, 6);
  });

  it('works identically under rotated UCS and keeps preview and final box equal', () => {
    const doc = createBlankDocument('UcsPlotWin', 'mm');
    doc.ucs = { origin: { x: 20, y: 15 }, rotation: Math.PI / 6 }; // 30° rotated UCS
    doc.settings.polar = true;
    doc.settings.polarAngleDeg = 45;

    const plotWin = makePlotWindowState(1, { x: 0, y: 0 });
    // Angle 75° world = 45° in 30° UCS — would trigger POLAR 45° in rotated UCS!
    const angle75 = (75 * Math.PI) / 180;
    const rawPt = { x: Math.cos(angle75) * 140 + 4, y: Math.sin(angle75) * 140 };
    const snapped = resolveSnap(rawPt, snapDocForCommandStep(doc, plotWin), 1, plotWin.basePoint ?? null);
    expect(snapped.point.x).toBeCloseTo(rawPt.x, 6);
    expect(snapped.point.y).toBeCloseTo(rawPt.y, 6);

    // Preview box corners match the exact opposite corner
    const preview = computeCommandPreview(plotWin, snapped.point, doc);
    expect(preview.rubberBands).toHaveLength(4);
    const xs = preview.rubberBands.flatMap((rb) => [rb.p1.x, rb.p2.x]);
    const ys = preview.rubberBands.flatMap((rb) => [rb.p1.y, rb.p2.y]);
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.max(...xs)).toBeCloseTo(snapped.point.x, 6);
    expect(Math.min(...ys)).toBeCloseTo(0, 6);
    expect(Math.max(...ys)).toBeCloseTo(snapped.point.y, 6);
  });

  it('supports typed coordinates and Width/Height Dynamic Input on UX_PICK plot-window', () => {
    const doc = createBlankDocument('TypedPlotWin', 'mm');
    // Step 0: type first corner
    const step0 = makePlotWindowState(0);
    expect(isRectSizeStep(step0)).toBe(false);
    const r0 = handleCommandInput(step0, '10,20', doc, null, 1);
    expect(r0.uxPickPoint).toEqual({ x: 10, y: 20 });

    // Step 1: type relative coordinate @80,150
    const step1 = makePlotWindowState(1, { x: 10, y: 20 });
    expect(isRectSizeStep(step1)).toBe(true);
    const r1 = handleCommandInput(step1, '@80,150', doc, null, 1);
    expect(r1.uxPickPoint).toEqual({ x: 90, y: 170 });

    // Dynamic Input Width Tab Height -> produces exact opposite corner #90;170 -> routed to uxPickPoint
    const delta = rectLocalDelta({ x: 10, y: 20 }, { x: 60, y: 100 }, 0);
    const dyn = resolveCursorEntry(step1, '80', '150', {
      liveDist: Math.hypot(delta.dx, delta.dy),
      liveAngleUcs: 58,
      inferConstraints: false,
      liveDx: delta.dx,
      liveDy: delta.dy,
      units: 'mm',
      commaMode: 'separator',
      ucs: doc.ucs,
    });
    expect(dyn.kind).toBe('text');
    if (dyn.kind === 'text') {
      const rDyn = handleCommandInput(step1, dyn.input, doc, null, 1);
      expect(rDyn.uxPickPoint?.x).toBeCloseTo(90, 6);
      expect(rDyn.uxPickPoint?.y).toBeCloseTo(170, 6);
    }

    // Invalid text reports error cleanly and keeps waiting
    const bad = handleCommandInput(step1, 'abc', doc, null, 1);
    expect(bad.uxPickPoint).toBeUndefined();
    expect(bad.nextState).toBe(step1);
    expect(bad.logs?.[0]).toBe('Invalid input "abc" for PLOT.');
  });

  it('preserves POLAR and ORTHO on directional steps, polygonal XCLIP/IMAGECLIP, STRETCH displacement, and other UX_PICK modes', () => {
    const doc = createBlankDocument('KeepPolar', 'mm');
    const lineEnt: LineEntity = {
      ...makeBaseProps(doc),
      type: 'line',
      p1: { x: 0, y: 0 },
      p2: { x: 100, y: 0 },
    };
    doc.entities = [lineEnt];
    const polarDoc: CadDocument = { ...doc, settings: { ...doc.settings, polar: true, polarAngleDeg: 45, ortho: false } };
    const orthoDoc: CadDocument = { ...doc, settings: { ...doc.settings, polar: false, ortho: true } };

    // Directional drawing & modify commands MUST keep POLAR & ORTHO!
    const line1 = handleCommandPoint(startCommand('LINE', doc, new Set()).nextState!, { x: 0, y: 0 }, doc, 0.5).nextState!;
    const pline1 = handleCommandPoint(startCommand('PLINE', doc, new Set()).nextState!, { x: 0, y: 0 }, doc, 0.5).nextState!;
    const wipeout1 = handleCommandPoint(startCommand('WIPEOUT', doc, new Set()).nextState!, { x: 0, y: 0 }, doc, 0.5).nextState!;
    const move1 = handleCommandPoint(startCommand('MOVE', doc, new Set([lineEnt.id])).nextState!, { x: 0, y: 0 }, doc, 0.5).nextState!;
    const copy1 = handleCommandPoint(startCommand('COPY', doc, new Set([lineEnt.id])).nextState!, { x: 0, y: 0 }, doc, 0.5).nextState!;
    // STRETCH displacement step (after crossing window + base point) MUST keep POLAR & ORTHO!
    let stretch = startCommand('STRETCH', doc, new Set()).nextState!;
    expect(isObjectPickStep(stretch)).toBe(true); // window corner 1
    stretch = handleCommandPoint(stretch, { x: 80, y: -20 }, doc, 0.5).nextState!;
    expect(isObjectPickStep(stretch)).toBe(true); // window corner 2 bypasses resolveSnap
    stretch = handleCommandPoint(stretch, { x: 120, y: 20 }, doc, 0.5).nextState!;
    expect(isObjectPickStep(stretch)).toBe(false); // base point
    const stretchDisp = handleCommandPoint(stretch, { x: 0, y: 0 }, doc, 0.5).nextState!;

    // Polygonal XCLIP / IMAGECLIP (mode === 'POLY') MUST keep POLAR & ORTHO!
    const xclipPoly: ActiveCommandState = {
      name: 'XCLIP',
      mode: 'POLY',
      step: 1,
      points: [{ x: 0, y: 0 }],
      basePoint: { x: 0, y: 0 },
      entityIds: ['xr-1'],
      options: [],
      prompt: 'XCLIP: Click next corner of the clip polygon:',
    };

    // Other UX_PICK modes are NOT two-corner boxes
    const uxArrayCenter: ActiveCommandState = {
      name: 'UX_PICK',
      mode: 'array-center',
      step: 0,
      points: [],
      basePoint: { x: 0, y: 0 },
      options: [],
      prompt: 'ARRAY: Click center:',
    };
    const uxBlockBase: ActiveCommandState = {
      name: 'UX_PICK',
      mode: 'block-base',
      step: 0,
      points: [],
      basePoint: { x: 0, y: 0 },
      options: [],
      prompt: 'BLOCK: Click base point:',
    };

    // RECTANG sub-options (DIM_W, DIM_H, WAIT_R) are NOT two-corner cursor steps
    const r1 = handleCommandPoint(startCommand('RECTANG', doc, new Set()).nextState!, { x: 0, y: 0 }, doc, 0.5).nextState!;
    const rWaitR = handleCommandInput(r1, 'R', doc, null, 0.5).nextState!;
    const rDimW = handleCommandInput(r1, 'D', doc, null, 0.5).nextState!;

    for (const [label, st] of [
      ['LINE', line1],
      ['PLINE', pline1],
      ['WIPEOUT', wipeout1],
      ['MOVE', move1],
      ['COPY', copy1],
      ['STRETCH displacement', stretchDisp],
      ['XCLIP POLY', xclipPoly],
      ['UX_PICK array-center', uxArrayCenter],
      ['UX_PICK block-base', uxBlockBase],
      ['RECTANG WAIT_R', rWaitR],
      ['RECTANG DIM_W', rDimW],
    ] as const) {
      expect(isRectSizeStep(st), `${label} must NOT be isRectSizeStep`).toBe(false);
      expect(snapDocForCommandStep(polarDoc, st)).toBe(polarDoc);
      expect(snapDocForCommandStep(orthoDoc, st)).toBe(orthoDoc);

      // Verify POLAR 45° actually snaps (127, 136) onto 45° diagonal and ORTHO snaps onto Y axis
      const pSnap = resolveSnap({ x: 127, y: 136 }, snapDocForCommandStep(polarDoc, st), 1, st.basePoint ?? null);
      expect(pSnap.kind, `${label} keeps POLAR`).toBe('polar');
      expect(pSnap.point.x).toBeCloseTo(pSnap.point.y, 4);

      const oSnap = resolveSnap({ x: 127, y: 136 }, snapDocForCommandStep(orthoDoc, st), 1, st.basePoint ?? null);
      expect(oSnap.kind, `${label} keeps ORTHO`).toBe('polar');
      expect(oSnap.point.x).toBeCloseTo(0, 4);
      expect(oSnap.point.y).toBeCloseTo(136, 4);
    }
  });

  it('keeps selection windows (SELECT_W/C) and MSTRETCH windows classified as object-pick steps (no POLAR/ORTHO)', () => {
    const doc = createBlankDocument('SelWin', 'mm');
    const moveSel = startCommand('MOVE', doc, new Set()).nextState!;
    const win0 = handleCommandInput(moveSel, 'W', doc, null, 1).nextState!;
    expect(win0.mode).toBe('SELECT_W');
    expect(isObjectPickStep(win0)).toBe(true);
    const win1 = handleCommandPoint(win0, { x: 0, y: 0 }, doc, 1).nextState!;
    expect(win1.mode).toBe('SELECT_W');
    expect(isObjectPickStep(win1)).toBe(true);

    const cross0 = handleCommandInput(moveSel, 'C', doc, null, 1).nextState!;
    expect(cross0.mode).toBe('SELECT_C');
    expect(isObjectPickStep(cross0)).toBe(true);

    const mstretch0 = startCommand('MSTRETCH', doc, new Set()).nextState!;
    expect(mstretch0.mode).toBe('WINDOWS');
    expect(isObjectPickStep(mstretch0)).toBe(true);
    const mstretch1 = handleCommandPoint(mstretch0, { x: 0, y: 0 }, doc, 1).nextState!;
    expect(isObjectPickStep(mstretch1)).toBe(true);
  });
});
