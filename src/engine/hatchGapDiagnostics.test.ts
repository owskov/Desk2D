import { describe, expect, it } from 'vitest';
import {
  buildOneShotGapFill,
  createBlankDocument,
  createId,
  detectFillArea,
  diagnoseHatchBoundaryGaps,
  diagnoseHatchBoundaryLeaks,
  formatGapDistance,
  makeBaseProps,
  type CadDocument,
  type CadEntity,
} from '@core/index';
import { placeClampedMarkerLabel } from '@renderer/index';
import { commandPrompt, commandChoiceLabel } from '@core/commandDisplay';
import { loadAppLanguage, type AppLanguage } from '@core/i18n';
import { commandEscapeSummary, handleCommandPoint, recordRepeatingCommandStep, redoInActiveCommand, startCommand, undoActiveCommand } from './commandRunner';
import { gapMarksStale, withoutGapMarks } from './hatchGapMarks';

/**
 * Reproduces the K3 scenario (finde-ux-20261225-1235):
 * - Left room [10..105] x [100..145] with a 0.9 mm gap on the bottom edge
 * - Right room [150..240] x [85..145] with two gaps: 1.5 mm on right edge, 2.2 mm at top-left corner
 * - Lower-left closed rectangle [0..120] x [0..80] with circle + 2 AUX crossing centerlines + 3 zero-length AUX lines
 */
function makeK3Drawing(): CadDocument {
  const doc = createBlankDocument('K3Repro', 'mm');
  const addLayer = (name: string, extra: Partial<CadDocument['layers'][number]> = {}) => {
    doc.layers.push({
      name,
      color: '#ffffff',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
      ...extra,
    });
  };
  addLayer('CUT');
  addLayer('AUX', { color: '#3b82f6' });
  addLayer('ROOMS', { color: '#22c55e' });

  const line = (layer: string, x1: number, y1: number, x2: number, y2: number, id?: string): CadEntity => ({
    ...makeBaseProps(doc),
    id: id ?? createId('l'),
    layer,
    type: 'line',
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  });

  doc.entities = [
    // Closed CUT rectangle + circle
    line('CUT', 0, 0, 120, 0),
    line('CUT', 120, 0, 120, 80),
    line('CUT', 120, 80, 0, 80),
    line('CUT', 0, 80, 0, 0),
    { ...makeBaseProps(doc), id: createId('c'), layer: 'CUT', type: 'circle', center: { x: 60, y: 40 }, radius: 14 },
    // Zero-length lines on AUX
    line('AUX', 20, 20, 20, 20),
    line('AUX', 45, 60, 45, 60),
    line('AUX', 95, 25, 95, 25),
    // Crossing AUX centerlines (free ends extending 10 mm outside CUT rectangle)
    line('AUX', -10, 40, 130, 40),
    line('AUX', 60, -10, 60, 90),
    // Right room [150..240] x [85..145] with 1.5 mm and 2.2 mm gaps
    line('ROOMS', 150, 85, 240, 85, 'r2_bot'),
    line('ROOMS', 240, 85, 240, 112, 'r2_r1'),
    line('ROOMS', 240, 113.5, 240, 145, 'r2_r2'),
    line('ROOMS', 240, 145, 152.2, 145, 'r2_top'),
    line('ROOMS', 150, 145, 150, 85, 'r2_left'),
    // Left room [10..105] x [100..145] with 0.9 mm gap
    line('ROOMS', 10, 100, 55, 100, 'r1_b1'),
    line('ROOMS', 55.9, 100, 105, 100, 'r1_b2'),
    line('ROOMS', 105, 100, 105, 145, 'r1_r'),
    line('ROOMS', 105, 145, 10, 145, 'r1_t'),
    line('ROOMS', 10, 145, 10, 100, 'r1_l'),
  ];
  return doc;
}

describe('skraver-gab-01: HATCHLEAKS, room-scoped HATCH gaps & single-room close', () => {
  it('A: HATCHLEAKS emits canvas gap markers with sizes, excludes AUX centerlines & zero-length lines, and respects selection', () => {
    const doc = makeK3Drawing();
    const res = startCommand('HATCHLEAKS', doc, new Set());
    expect(res.nextState).toBeNull();
    expect(res.docPatch).toBeUndefined();
    expect(res.pushUndo).toBeFalsy();
    // Must emit outcome with exactly 3 gap markers (0.9, 1.5, 2.2 mm) — NOT 13 raw endpoints including AUX centerlines!
    expect(res.outcome).toBeDefined();
    expect(res.outcome!.gapPoints).toHaveLength(3);
    expect(res.outcome!.persistent).toBe(true);

    // Selection scope: selecting only Left Room (r1_*) inspects only Left Room (1 gap: 0.9 mm)
    const leftIds = new Set(['r1_b1', 'r1_b2', 'r1_r', 'r1_t', 'r1_l']);
    const resSel = startCommand('HATCHLEAKS', doc, leftIds);
    expect(resSel.outcome?.scope).toBe('selection');
    expect(resSel.outcome?.gapPoints).toHaveLength(1);
    expect(resSel.outcome?.summary).toContain('0.9');
  });

  it('A: HATCHLEAKS ignores free ends (centerlines, helper lines) and detects gaps in m, in, large coords, overlapping lines', () => {
    // Meter drawing with 0.0009 m (0.9 mm) gap
    const mDoc = createBlankDocument('Meters', 'm');
    const b = makeBaseProps(mDoc);
    mDoc.entities = [
      { ...b, id: 'm1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 2, y: 0 } },
      { ...b, id: 'm2', type: 'line', p1: { x: 2, y: 0 }, p2: { x: 2, y: 2 } },
      { ...b, id: 'm3', type: 'line', p1: { x: 2, y: 2 }, p2: { x: 0, y: 2 } },
      { ...b, id: 'm4', type: 'line', p1: { x: 0, y: 2 }, p2: { x: 0, y: 0.0009 } },
    ];
    expect(diagnoseHatchBoundaryLeaks(mDoc)).toHaveLength(1);
    const mRes = startCommand('HATCHLEAKS', mDoc, new Set());
    expect(mRes.outcome?.gapPoints).toHaveLength(1);
    expect(mRes.outcome?.summary).toContain('0.0009 m');

    // Inch drawing with 0.035 in gap
    const inDoc = createBlankDocument('Inches', 'in');
    const ib = makeBaseProps(inDoc);
    inDoc.entities = [
      { ...ib, id: 'i1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 4, y: 0 } },
      { ...ib, id: 'i2', type: 'line', p1: { x: 4, y: 0 }, p2: { x: 4, y: 3 } },
      { ...ib, id: 'i3', type: 'line', p1: { x: 4, y: 3 }, p2: { x: 0, y: 3 } },
      { ...ib, id: 'i4', type: 'line', p1: { x: 0, y: 3 }, p2: { x: 0, y: 0.035 } },
    ];
    const inGaps = diagnoseHatchBoundaryGaps(inDoc);
    expect(inGaps).toHaveLength(1);
    expect(inGaps[0].size).toBeCloseTo(0.035, 3);
    expect(formatGapDistance(inGaps[0].size, 'in')).toBe('0.035 in');

    // Large survey coordinates (1,000,000+)
    const bigDoc = createBlankDocument('LargeCoords', 'mm');
    const bb = makeBaseProps(bigDoc);
    const ox = 1_234_567;
    const oy = 5_678_901;
    bigDoc.entities = [
      { ...bb, id: 'b1', type: 'line', p1: { x: ox, y: oy }, p2: { x: ox + 100, y: oy } },
      { ...bb, id: 'b2', type: 'line', p1: { x: ox + 100, y: oy }, p2: { x: ox + 100, y: oy + 80 } },
      { ...bb, id: 'b3', type: 'line', p1: { x: ox + 100, y: oy + 80 }, p2: { x: ox, y: oy + 80 } },
      { ...bb, id: 'b4', type: 'line', p1: { x: ox, y: oy + 80 }, p2: { x: ox, y: oy + 1.5 } },
    ];
    const bigGaps = diagnoseHatchBoundaryGaps(bigDoc);
    expect(bigGaps).toHaveLength(1);
    expect(bigGaps[0].size).toBeCloseTo(1.5, 2);

    // Overlapping duplicate lines at a gap must NOT hide the gap; shorter interior overlap must NOT cause a false gap
    const ovDoc = createBlankDocument('Overlaps', 'mm');
    const ob = makeBaseProps(ovDoc);
    ovDoc.entities = [
      { ...ob, id: 'o1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 49, y: 0 } },
      { ...ob, id: 'o1_dup', type: 'line', p1: { x: 10, y: 0 }, p2: { x: 49, y: 0 } }, // partial overlap ending at gap!
      { ...ob, id: 'o2', type: 'line', p1: { x: 50.5, y: 0 }, p2: { x: 100, y: 0 } }, // 1.5 mm gap
      { ...ob, id: 'o3', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 80 } },
      { ...ob, id: 'o4', type: 'line', p1: { x: 100, y: 80 }, p2: { x: 0, y: 80 } },
      { ...ob, id: 'o4_dup', type: 'line', p1: { x: 100, y: 80 }, p2: { x: 0, y: 80 } }, // full duplicate on closed wall
      { ...ob, id: 'o5', type: 'line', p1: { x: 0, y: 80 }, p2: { x: 0, y: 0 } },
    ];
    const ovGaps = diagnoseHatchBoundaryGaps(ovDoc);
    expect(ovGaps).toHaveLength(1);
    expect(ovGaps[0].size).toBeCloseTo(1.5, 2);
  });

  it('A: handles arcs, splines, blocks, Xrefs, hidden/locked layers, standalone helper lines, 60 gaps, and idle mark lifecycle', () => {
    const doc = createBlankDocument('ComplexBoundary', 'mm');
    const b = makeBaseProps(doc);
    doc.layers.push(
      { name: 'HIDDEN_L', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true },
      { name: 'LOCKED_L', color: '#f59e0b', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: true, printable: true },
    );

    // 1. Arc + lines with a 1.2 mm gap
    const arcRoom: CadEntity[] = [
      { ...b, id: 'a1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } },
      { ...b, id: 'a2', type: 'arc', center: { x: 50, y: 20 }, radius: 20, startAngle: -Math.PI / 2, endAngle: Math.PI / 2 },
      { ...b, id: 'a3', type: 'line', p1: { x: 50, y: 40 }, p2: { x: 0, y: 40 } },
      { ...b, id: 'a4', type: 'line', p1: { x: 0, y: 40 }, p2: { x: 0, y: 1.2 } },
    ];
    // 2. Spline + lines with a 1.8 mm gap
    const splineRoom: CadEntity[] = [
      { ...b, id: 's1', type: 'spline', closed: false, points: [{ x: 100, y: 0 }, { x: 130, y: 10 }, { x: 160, y: 0 }] },
      { ...b, id: 's2', type: 'line', p1: { x: 160, y: 0 }, p2: { x: 160, y: 40 } },
      { ...b, id: 's3', type: 'line', p1: { x: 160, y: 40 }, p2: { x: 100, y: 40 } },
      { ...b, id: 's4', type: 'line', p1: { x: 100, y: 40 }, p2: { x: 100, y: 1.8 } },
    ];
    // 3. Closed spline (must report 0 gaps!)
    const closedSpline: CadEntity = {
      ...b, id: 'cs1', type: 'spline', closed: true,
      points: [{ x: 200, y: 0 }, { x: 240, y: 0 }, { x: 240, y: 40 }, { x: 200, y: 40 }],
    };
    // 4. Hidden layer leaky box (must be ignored!)
    const hiddenBox: CadEntity[] = [
      { ...b, id: 'h1', layer: 'HIDDEN_L', type: 'line', p1: { x: 300, y: 0 }, p2: { x: 340, y: 0 } },
      { ...b, id: 'h2', layer: 'HIDDEN_L', type: 'line', p1: { x: 340, y: 0 }, p2: { x: 340, y: 40 } },
      { ...b, id: 'h3', layer: 'HIDDEN_L', type: 'line', p1: { x: 340, y: 40 }, p2: { x: 300, y: 40 } },
      { ...b, id: 'h4', layer: 'HIDDEN_L', type: 'line', p1: { x: 300, y: 40 }, p2: { x: 300, y: 2.0 } },
    ];
    // 5. Locked layer leaky box (visible -> MUST be detected, with editable: false)
    const lockedBox: CadEntity[] = [
      { ...b, id: 'lk1', layer: 'LOCKED_L', type: 'line', p1: { x: 400, y: 0 }, p2: { x: 440, y: 0 } },
      { ...b, id: 'lk2', layer: 'LOCKED_L', type: 'line', p1: { x: 440, y: 0 }, p2: { x: 440, y: 40 } },
      { ...b, id: 'lk3', layer: 'LOCKED_L', type: 'line', p1: { x: 440, y: 40 }, p2: { x: 400, y: 40 } },
      { ...b, id: 'lk4', layer: 'LOCKED_L', type: 'line', p1: { x: 400, y: 40 }, p2: { x: 400, y: 1.1 } },
    ];
    // 6. Block with leaky contour (1.4 mm gap)
    doc.blocks['LEAK_BLK'] = {
      name: 'LEAK_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...b, id: 'bl1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 30, y: 0 } },
        { ...b, id: 'bl2', type: 'line', p1: { x: 30, y: 0 }, p2: { x: 30, y: 30 } },
        { ...b, id: 'bl3', type: 'line', p1: { x: 30, y: 30 }, p2: { x: 0, y: 30 } },
        { ...b, id: 'bl4', type: 'line', p1: { x: 0, y: 30 }, p2: { x: 0, y: 1.4 } },
      ],
    };
    const blkInsert: CadEntity = {
      ...b, id: 'ins1', type: 'insert', blockName: 'LEAK_BLK',
      position: { x: 500, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
    };
    // 7. Loaded Xref with leaky contour (1.6 mm gap)
    const xrefEnt: CadEntity = {
      ...b, id: 'xr1', type: 'xref', name: 'EXT_ROOM', fileName: 'ext.dxf', loaded: true, opacity: 1,
      position: { x: 600, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
      entities: [
        { ...b, id: 'xl1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 30, y: 0 } },
        { ...b, id: 'xl2', type: 'line', p1: { x: 30, y: 0 }, p2: { x: 30, y: 30 } },
        { ...b, id: 'xl3', type: 'line', p1: { x: 30, y: 30 }, p2: { x: 0, y: 30 } },
        { ...b, id: 'xl4', type: 'line', p1: { x: 0, y: 30 }, p2: { x: 0, y: 1.6 } },
      ],
    };
    // 8. Standalone helper lines & dashed ticks (free ends -> MUST NOT count as gaps!)
    const helpers: CadEntity[] = [
      { ...b, id: 'hl1', type: 'line', p1: { x: -50, y: 20 }, p2: { x: -40, y: 20 } },
      { ...b, id: 'hl2', type: 'line', p1: { x: -38, y: 20 }, p2: { x: -28, y: 20 } },
      { ...b, id: 'xl_inf', type: 'xline', origin: { x: 0, y: 20 }, dir: { x: 1, y: 0 } },
      { ...b, id: 'ray_inf', type: 'ray', origin: { x: 20, y: -20 }, dir: { x: 0, y: 1 } },
    ];

    doc.entities = [...arcRoom, ...splineRoom, closedSpline, ...hiddenBox, ...lockedBox, blkInsert, xrefEnt, ...helpers];
    const gaps = diagnoseHatchBoundaryGaps(doc);
    // Expected exactly 5 gaps: 1.8 (spline), 1.6 (xref), 1.4 (block), 1.2 (arc), 1.1 (locked)
    expect(gaps.map((g) => Number(g.size.toFixed(1)))).toEqual([1.8, 1.6, 1.4, 1.2, 1.1]);
    expect(gaps.find((g) => Math.abs(g.size - 1.1) < 0.05)?.editable).toBe(false);
    expect(gaps.find((g) => Math.abs(g.size - 1.4) < 0.05)?.editable).toBe(false);
    expect(gaps.find((g) => Math.abs(g.size - 1.6) < 0.05)?.editable).toBe(false);
    expect(gaps.find((g) => Math.abs(g.size - 1.2) < 0.05)?.editable).toBe(true);

    // Idle HATCHLEAKS gap mark lifecycle
    const gapFor = { command: 'HATCHLEAKS', tabId: 'tab-1', persistWhileIdle: true, entitiesRef: doc.entities };
    expect(gapMarksStale(gapFor, undefined, 'tab-1', doc.entities)).toBe(false); // stays while idle / zooming
    expect(gapMarksStale(gapFor, 'LINE', 'tab-1', doc.entities)).toBe(true); // clears on new command
    expect(gapMarksStale(gapFor, undefined, 'tab-2', doc.entities)).toBe(true); // clears on tab switch
    expect(gapMarksStale(gapFor, undefined, 'tab-1', [...doc.entities])).toBe(true); // clears on drawing edit
    expect(withoutGapMarks({ gapFor, markers: [{ kind: 'gap', point: { x: 0, y: 0 } }], activeIndex: 0 })).toBeNull();
  });

  it('A: scales cleanly to 30,000 entities and 60 open gaps without sluggishness', () => {
    const doc = createBlankDocument('Perf30k', 'mm');
    const b = makeBaseProps(doc);
    const ents: CadEntity[] = [];
    // 7,500 rectangles = 30,000 line entities; 60 of them have a 1.0 mm gap
    for (let r = 0; r < 7500; r++) {
      const col = r % 100;
      const row = Math.floor(r / 100);
      const x0 = col * 50;
      const y0 = row * 50;
      const gap = r < 60 ? 1.0 : 0;
      ents.push(
        { ...b, id: `p${r}_1`, type: 'line', p1: { x: x0, y: y0 }, p2: { x: x0 + 40, y: y0 } },
        { ...b, id: `p${r}_2`, type: 'line', p1: { x: x0 + 40, y: y0 }, p2: { x: x0 + 40, y: y0 + 30 } },
        { ...b, id: `p${r}_3`, type: 'line', p1: { x: x0 + 40, y: y0 + 30 }, p2: { x: x0, y: y0 + 30 } },
        { ...b, id: `p${r}_4`, type: 'line', p1: { x: x0, y: y0 + 30 }, p2: { x: x0, y: y0 + gap } },
      );
    }
    doc.entities = ents;
    expect(doc.entities).toHaveLength(30_000);

    const t0 = performance.now();
    const gaps = diagnoseHatchBoundaryGaps(doc);
    const elapsedMs = performance.now() - t0;
    expect(gaps).toHaveLength(60);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it('retains the open room after hatching its neighbour, then clears it when that room is filled', () => {
    const doc = makeK3Drawing();
    const pick = startCommand('HATCH', doc, new Set()).nextState!;
    const open = handleCommandPoint(pick, { x: 195, y: 115 }, doc, 5);
    const neighbour = handleCommandPoint(open.nextState!, { x: 25, y: 20 }, doc, 5);
    expect(neighbour.docPatch).toBeDefined();
    expect(neighbour.nextState?.pendingHatchGap).toEqual(open.outcome?.hatchGapRepair);
    const next = neighbour.docPatch!(doc);
    next.settings = { ...next.settings, hatchGapTolerance: 3 };
    const filled = handleCommandPoint(neighbour.nextState!, { x: 180, y: 125 }, next, 5);
    expect(filled.docPatch).toBeDefined();
    expect(filled.nextState?.pendingHatchGap).toBeUndefined();
    expect(startCommand('HATCH', doc, new Set()).nextState?.pendingHatchGap).toBeUndefined();
  });

  it('counts the repair as a separate fill and restores the offer on in-command Undo only', () => {
    const doc = makeK3Drawing();
    const pick = startCommand('HATCH', doc, new Set()).nextState!;
    const open = handleCommandPoint(pick, { x: 195, y: 115 }, doc, 5);
    const neighbour = handleCommandPoint(open.nextState!, { x: 25, y: 20 }, doc, 5);
    const repaired = recordRepeatingCommandStep(neighbour.nextState, 'repaired')!;
    expect(commandEscapeSummary(repaired)).toBe('HATCH: Done (2 fills created).');
    expect(repaired.pendingHatchGap).toBeUndefined();
    const undo = undoActiveCommand(repaired, neighbour.docPatch!(doc), null, 5);
    expect(undo.undoRedo).toBe('undo');
    expect(undo.nextState?.pendingHatchGap).toEqual(open.outcome?.hatchGapRepair);
    expect(undo.nextState?.lastHatchId).toBe(neighbour.nextState?.lastHatchId);
    const redo = redoInActiveCommand(undo.nextState);
    expect(redo?.pendingHatchGap).toBeUndefined();
    expect(redo?.lastHatchId).toBe('repaired');
  });

  it('translates real HPGAPTOL numeric defaults and the strict option', async () => {
    const doc = createBlankDocument();
    for (const lang of ['da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'] as AppLanguage[]) {
      await loadAppLanguage(lang);
      for (const value of [0, 0.5, 12]) {
        doc.settings.hatchGapTolerance = value;
        const state = startCommand('HPGAPTOL', doc, new Set()).nextState!;
        const prompt = commandPrompt(state, lang);
        expect(prompt, lang).not.toContain('Enter hatch');
        expect(prompt, lang).toContain('<' + value + '>');
        expect(commandChoiceLabel(state.options[0], state.name, lang), lang).not.toContain('Strict');
      }
    }
  });

  it('B: HATCH reports the clicked room gap size (2.2 mm, NOT neighbor 0.9 mm) and a tight suggested tolerance', () => {
    const doc = makeK3Drawing();
    const missRight = detectFillArea(doc, { x: 195, y: 115 });
    expect(missRight.loops).toBeNull();
    if (missRight.loops !== null) throw new Error('expected miss');
    expect(missRight.measuredGap).toBeCloseTo(2.2, 2);
    expect(missRight.roomGaps).toHaveLength(2);
    expect(missRight.canAutoBridge).toBe(true);
    // Tight tolerance must fit 2.2 mm (not jump to 5 mm!)
    expect(missRight.suggestedTol!).toBeGreaterThanOrEqual(2.2);
    expect(missRight.suggestedTol!).toBeLessThan(2.6);

    const missLeft = detectFillArea(doc, { x: 55, y: 120 });
    expect(missLeft.loops).toBeNull();
    if (missLeft.loops !== null) throw new Error('expected miss');
    expect(missLeft.measuredGap).toBeCloseTo(0.9, 2);
    expect(missLeft.roomGaps).toHaveLength(1);
    expect(missLeft.suggestedTol!).toBeGreaterThanOrEqual(0.9);
    expect(missLeft.suggestedTol!).toBeLessThan(1.1);

    // Command outcome for Right Room must report 2.2 mm and NOT 0.9 mm
    const hState = startCommand('HATCH', doc, new Set()).nextState!;
    const hRes = handleCommandPoint(hState, { x: 195, y: 115 }, doc, 5);
    expect(hRes.outcome?.summary).not.toContain('0.9');
    expect(hRes.outcome?.summary).toContain('2.2');
    expect(hRes.outcome?.gapPoints).toHaveLength(2);
    expect(hRes.outcome?.hatchGapRepair?.gaps).toHaveLength(2);
  });

  it('B: HATCH distinguishes adjacent rooms sharing a wall across mm, m, and inches, and clamps marker labels inside panels & edges', () => {
    // Two adjacent rooms sharing x = 100 wall: Left [0..100] has 0.9 mm gap, Right [100..200] has 1.5 mm + 2.2 mm gaps
    const adj = createBlankDocument('AdjacentRooms', 'mm');
    const b = makeBaseProps(adj);
    adj.entities = [
      // Left room
      { ...b, id: 'a1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...b, id: 'a2', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 80 } }, // shared wall
      { ...b, id: 'a3', type: 'line', p1: { x: 100, y: 80 }, p2: { x: 0, y: 80 } },
      { ...b, id: 'a4', type: 'line', p1: { x: 0, y: 80 }, p2: { x: 0, y: 0.9 } }, // 0.9 mm gap
      // Right room
      { ...b, id: 'b1', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 200, y: 0 } },
      { ...b, id: 'b2', type: 'line', p1: { x: 200, y: 0 }, p2: { x: 200, y: 39 } },
      { ...b, id: 'b3', type: 'line', p1: { x: 200, y: 40.5 }, p2: { x: 200, y: 80 } }, // 1.5 mm gap
      { ...b, id: 'b4', type: 'line', p1: { x: 200, y: 80 }, p2: { x: 102.2, y: 80 } }, // 2.2 mm gap
    ];
    const rightMiss = detectFillArea(adj, { x: 150, y: 40 });
    expect(rightMiss.loops).toBeNull();
    if (rightMiss.loops !== null) throw new Error('expected miss');
    expect(rightMiss.measuredGap).toBeCloseTo(2.2, 2);
    expect(rightMiss.roomGaps).toHaveLength(2);
    expect(rightMiss.suggestedTol!).toBeLessThan(2.6);

    const leftMiss = detectFillArea(adj, { x: 50, y: 40 });
    expect(leftMiss.loops).toBeNull();
    if (leftMiss.loops !== null) throw new Error('expected miss');
    expect(leftMiss.measuredGap).toBeCloseTo(0.9, 2);
    expect(leftMiss.roomGaps).toHaveLength(1);
    expect(leftMiss.suggestedTol!).toBeLessThan(1.1);

    // Meters: 0.0009 m left, 0.0022 m right
    const mDoc = createBlankDocument('AdjacentMeters', 'm');
    const mb = makeBaseProps(mDoc);
    mDoc.entities = adj.entities.map((e) =>
      e.type === 'line'
        ? { ...mb, id: `m_${e.id}`, type: 'line' as const, p1: { x: e.p1.x / 1000, y: e.p1.y / 1000 }, p2: { x: e.p2.x / 1000, y: e.p2.y / 1000 } }
        : e,
    );
    const mRight = detectFillArea(mDoc, { x: 0.15, y: 0.04 });
    expect(mRight.loops).toBeNull();
    if (mRight.loops === null) {
      expect(mRight.measuredGap).toBeCloseTo(0.0022, 5);
      expect(mRight.canAutoBridge).toBe(true);
      expect(mRight.suggestedTol!).toBeGreaterThanOrEqual(0.0022);
      expect(mRight.suggestedTol!).toBeLessThan(0.0026);
    }

    // Label clamping: near right canvas edge / pinned panel & near floating right panel at 1280x720
    const nearRightEdge = placeClampedMarkerLabel({ x: 750, y: 300 }, 11, 90, 18, 780, 620);
    expect(nearRightEdge.x + nearRightEdge.width).toBeLessThanOrEqual(780 - 8);
    expect(nearRightEdge.x).toBeGreaterThanOrEqual(8);

    const nearFlyoutPanel = placeClampedMarkerLabel(
      { x: 960, y: 300 },
      11,
      90,
      18,
      1280,
      720,
      { left: 0, right: 300, top: 52, bottom: 64 },
    );
    expect(nearFlyoutPanel.x + nearFlyoutPanel.width).toBeLessThanOrEqual(1280 - 300 - 8);
    expect(nearFlyoutPanel.y).toBeGreaterThanOrEqual(52 + 8);
    expect(nearFlyoutPanel.y + nearFlyoutPanel.height).toBeLessThanOrEqual(720 - 64 - 8);

    const nearTopBottom = placeClampedMarkerLabel(
      { x: 20, y: 10 },
      11,
      90,
      18,
      1280,
      720,
      { left: 300, right: 0, top: 52, bottom: 64 },
    );
    expect(nearTopBottom.x).toBeGreaterThanOrEqual(300 + 8);
    expect(nearTopBottom.y).toBeGreaterThanOrEqual(52 + 8);
  });

  it('C: Close gap & hatch closes ONLY the clicked room gap(s), leaves neighbor rooms open, and respects locked/block/Xref boundaries', () => {
    const doc = makeK3Drawing();
    const missRight = detectFillArea(doc, { x: 195, y: 115 });
    expect(missRight.loops).toBeNull();
    if (missRight.loops !== null) throw new Error('expected miss');

    const built = buildOneShotGapFill(doc, {
      command: 'HATCH',
      point: { x: 195, y: 115 },
      gapTolerance: missRight.suggestedTol!,
      gaps: missRight.roomGaps,
    });
    expect(built).not.toBeNull();
    expect(built!.closingEntities).toHaveLength(2);
    expect(built!.closingEntities.every((c) => c.type === 'line' && c.layer === 'ROOMS')).toBe(true);

    const afterDoc: CadDocument = { ...doc, entities: [...doc.entities, ...built!.closingEntities, built!.entity] };
    // Right room is now tightly closed at tol=0
    expect(detectFillArea(afterDoc, { x: 195, y: 115 }).loops).not.toBeNull();
    // Neighbor (Left Room) STILL has its 0.9 mm gap open!
    const leftAfter = detectFillArea(afterDoc, { x: 55, y: 120 });
    expect(leftAfter.loops).toBeNull();
    if (leftAfter.loops === null) {
      expect(leftAfter.measuredGap).toBeCloseTo(0.9, 2);
    }
    expect(diagnoseHatchBoundaryGaps(afterDoc)).toHaveLength(1);
    expect(doc.settings.hatchGapTolerance ?? 0).toBe(0);

    // Adjacent shared-wall rooms: closing Left Room (0.9 mm) leaves Right Room (1.5 + 2.2 mm) untouched
    const adj = createBlankDocument('AdjacentClose', 'mm');
    const b = makeBaseProps(adj);
    adj.entities = [
      { ...b, id: 'a1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...b, id: 'a2', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 80 } },
      { ...b, id: 'a3', type: 'line', p1: { x: 100, y: 80 }, p2: { x: 0, y: 80 } },
      { ...b, id: 'a4', type: 'line', p1: { x: 0, y: 80 }, p2: { x: 0, y: 0.9 } },
      { ...b, id: 'b1', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 200, y: 0 } },
      { ...b, id: 'b2', type: 'line', p1: { x: 200, y: 0 }, p2: { x: 200, y: 39 } },
      { ...b, id: 'b3', type: 'line', p1: { x: 200, y: 40.5 }, p2: { x: 200, y: 80 } },
      { ...b, id: 'b4', type: 'line', p1: { x: 200, y: 80 }, p2: { x: 102.2, y: 80 } },
    ];
    const adjLeft = detectFillArea(adj, { x: 50, y: 40 });
    expect(adjLeft.loops).toBeNull();
    if (adjLeft.loops !== null) throw new Error('expected miss');
    const builtLeft = buildOneShotGapFill(adj, {
      command: 'HATCH',
      point: { x: 50, y: 40 },
      gapTolerance: adjLeft.suggestedTol!,
      gaps: adjLeft.roomGaps,
    });
    expect(builtLeft).not.toBeNull();
    expect(builtLeft!.closingEntities).toHaveLength(1);
    const adjAfter: CadDocument = { ...adj, entities: [...adj.entities, ...builtLeft!.closingEntities, builtLeft!.entity] };
    expect(detectFillArea(adjAfter, { x: 50, y: 40 }).loops).not.toBeNull();
    const adjRightAfter = detectFillArea(adjAfter, { x: 150, y: 40 });
    expect(adjRightAfter.loops).toBeNull();
    if (adjRightAfter.loops === null) expect(adjRightAfter.measuredGap).toBeCloseTo(2.2, 2);

    // Locked layer boundary: never adds lines onto a locked layer, still hatches cleanly via virtual bridge
    const lkDoc = createBlankDocument('LockedClose', 'mm');
    lkDoc.layers.push({
      name: 'LOCKED_WALLS', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.25,
      visible: true, frozen: false, locked: true, printable: true,
    });
    const lb = makeBaseProps(lkDoc);
    lkDoc.entities = [
      { ...lb, id: 'lk1', layer: 'LOCKED_WALLS', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 80, y: 0 } },
      { ...lb, id: 'lk2', layer: 'LOCKED_WALLS', type: 'line', p1: { x: 80, y: 0 }, p2: { x: 80, y: 60 } },
      { ...lb, id: 'lk3', layer: 'LOCKED_WALLS', type: 'line', p1: { x: 80, y: 60 }, p2: { x: 0, y: 60 } },
      { ...lb, id: 'lk4', layer: 'LOCKED_WALLS', type: 'line', p1: { x: 0, y: 60 }, p2: { x: 0, y: 1.2 } },
    ];
    const lkMiss = detectFillArea(lkDoc, { x: 40, y: 30 });
    expect(lkMiss.loops).toBeNull();
    if (lkMiss.loops !== null) throw new Error('expected miss');
    const lkBuilt = buildOneShotGapFill(lkDoc, {
      command: 'HATCH',
      point: { x: 40, y: 30 },
      gapTolerance: lkMiss.suggestedTol!,
      gaps: lkMiss.roomGaps,
    });
    expect(lkBuilt).not.toBeNull();
    expect(lkBuilt!.closingEntities).toHaveLength(0);
    expect(lkBuilt!.entity.type).toBe('hatch');
  });
});
