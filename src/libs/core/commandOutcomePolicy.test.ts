import { describe, expect, it } from 'vitest';
import {
  computeOutcomeBarBottom,
  hasOutcomeDetailsTextSelection,
  isRefusedCommandOutcome,
  outcomeAfterActiveCommandChange,
  outcomeAfterCanvasClick,
  outcomeAfterCommandStart,
  outcomeAfterCommandStep,
  outcomeAfterCommandSuccess,
  outcomeAfterEscape,
  outcomeAutoDismissDelayMs,
  type OutcomeLifecycleInfo,
} from './commandOutcomePolicy';

describe('commandOutcomePolicy — refused command dismissal vs important-button preservation', () => {
  const hatchRefusal: OutcomeLifecycleInfo = { cmd: 'HATCH', tone: 'warn', zero: true };
  const gradientRefusal: OutcomeLifecycleInfo = { cmd: 'GRADIENT', tone: 'warn', zero: true };
  const roomTagRefusal: OutcomeLifecycleInfo = { cmd: 'ROOMTAG', tone: 'warn', zero: true };
  const lockedRefusal: OutcomeLifecycleInfo = { cmd: 'MOVE', tone: 'warn', zero: true };
  const paperRefusal: OutcomeLifecycleInfo = { cmd: 'LINE', tone: 'warn', zero: true };
  const previewGate: OutcomeLifecycleInfo = { cmd: 'TABLE', tone: 'info', zero: true };
  const gripHeld: OutcomeLifecycleInfo = { cmd: 'GRIP', tone: 'warn' };

  const overkillUndo: OutcomeLifecycleInfo = { cmd: 'OVERKILL', tone: 'success', undoDepth: 4 };
  const dimLayerMove: OutcomeLifecycleInfo = { cmd: 'DIMLINEAR', tone: 'info', undoDepth: 3 };
  const dimLayerWarnMove: OutcomeLifecycleInfo = { cmd: 'DIMLINEAR', tone: 'warn', undoDepth: 3 };
  const laserLeftovers: OutcomeLifecycleInfo = { cmd: 'LASERCLEAN', tone: 'warn', undoDepth: 5 };
  const dimMovedSuccess: OutcomeLifecycleInfo = { cmd: 'DIMLINEAR', tone: 'success' };

  it('keeps the DIST reading after the second point until dismissed or work resumes', () => {
    const reading = { cmd: 'DIST', tone: 'info' } as const;
    expect(outcomeAfterActiveCommandChange(reading, 'DIST', undefined)).toBe(reading);
    expect(outcomeAfterEscape(reading)).toBeNull();
    expect(outcomeAfterCommandStart(reading)).toBeNull();
    expect(outcomeAfterCanvasClick(reading)).toBeNull();
  });

  it('classifies refused/no-op outcomes separately from committed results with Undo or Move buttons', () => {
    for (const refused of [hatchRefusal, gradientRefusal, roomTagRefusal, lockedRefusal, paperRefusal, previewGate, gripHeld]) {
      expect(isRefusedCommandOutcome(refused)).toBe(true);
    }
    for (const kept of [overkillUndo, dimLayerMove, dimLayerWarnMove, laserLeftovers, dimMovedSuccess]) {
      expect(isRefusedCommandOutcome(kept)).toBe(false);
    }
    expect(isRefusedCommandOutcome(null)).toBe(false);
  });

  it('clears refused notices on Esc while preserving committed results with important buttons', () => {
    expect(outcomeAfterEscape(hatchRefusal)).toBeNull();
    expect(outcomeAfterEscape(gradientRefusal)).toBeNull();
    expect(outcomeAfterEscape(roomTagRefusal)).toBeNull();
    expect(outcomeAfterEscape(lockedRefusal)).toBeNull();
    expect(outcomeAfterEscape(paperRefusal)).toBeNull();
    expect(outcomeAfterEscape(previewGate)).toBeNull();
    expect(outcomeAfterEscape(gripHeld)).toBeNull();

    expect(outcomeAfterEscape(overkillUndo)).toBe(overkillUndo);
    expect(outcomeAfterEscape(dimLayerMove)).toBe(dimLayerMove);
    expect(outcomeAfterEscape(dimLayerWarnMove)).toBe(dimLayerWarnMove);
    expect(outcomeAfterEscape(laserLeftovers)).toBe(laserLeftovers);
  });

  it('clears refused notices when another command starts or the refused command ends, without dropping in-command updates', () => {
    // HATCH refusal clears when switching to DIMLINEAR or when HATCH ends (Enter/Esc)
    expect(outcomeAfterActiveCommandChange(hatchRefusal, 'HATCH', 'DIMLINEAR')).toBeNull();
    expect(outcomeAfterActiveCommandChange(hatchRefusal, 'HATCH', undefined)).toBeNull();

    // ROOMTAG updating its own state stays visible while ROOMTAG is still active
    expect(outcomeAfterActiveCommandChange(roomTagRefusal, 'ROOMTAG', 'ROOMTAG')).toBe(roomTagRefusal);
    expect(outcomeAfterActiveCommandChange(roomTagRefusal, 'ROOMTAG', 'LINE')).toBeNull();
    expect(outcomeAfterActiveCommandChange(roomTagRefusal, 'ROOMTAG', undefined)).toBeNull();

    // Preview notice while LINE keeps running stays visible; clears when a new command starts
    expect(outcomeAfterActiveCommandChange(previewGate, 'LINE', 'LINE')).toBe(previewGate);
    expect(outcomeAfterActiveCommandChange(previewGate, undefined, 'RECTANG')).toBeNull();

    // Committed results with Undo / Move stay visible when another command starts
    expect(outcomeAfterActiveCommandChange(overkillUndo, undefined, 'LINE')).toBe(overkillUndo);
    expect(outcomeAfterActiveCommandChange(dimLayerMove, 'DIMLINEAR', 'LINE')).toBe(dimLayerMove);
    expect(outcomeAfterActiveCommandChange(laserLeftovers, undefined, 'DIMLINEAR')).toBe(laserLeftovers);
  });

  it('clears refused notices on non-transparent command start and on same-command success', () => {
    expect(outcomeAfterCommandStart(hatchRefusal)).toBeNull();
    expect(outcomeAfterCommandStart(lockedRefusal)).toBeNull();
    expect(outcomeAfterCommandStart(overkillUndo)).toBe(overkillUndo);
    expect(outcomeAfterCommandStart(dimLayerMove)).toBe(dimLayerMove);

    expect(outcomeAfterCommandSuccess(hatchRefusal, 'HATCH')).toBeNull();
    expect(outcomeAfterCommandSuccess(hatchRefusal, 'DIMLINEAR')).toBe(hatchRefusal);
    expect(outcomeAfterCommandSuccess(overkillUndo, 'OVERKILL')).toBe(overkillUndo);

    // TRIM/EXTEND notices clear on next command step or next canvas click, while OVERKILL Undo stays
    const trimWarn: OutcomeLifecycleInfo = { cmd: 'TRIM', tone: 'warn', zero: true };
    const extendSuccess: OutcomeLifecycleInfo = { cmd: 'EXTEND', tone: 'success', undoDepth: 2 };
    expect(outcomeAfterCommandStep(trimWarn, 'TRIM')).toBeNull();
    expect(outcomeAfterCommandStep(trimWarn, 'EXTEND')).toBe(trimWarn);
    expect(outcomeAfterCanvasClick(trimWarn)).toBeNull();
    expect(outcomeAfterCanvasClick(extendSuccess)).toBeNull();
    expect(outcomeAfterCanvasClick(overkillUndo)).toBe(overkillUndo);
  });
});

describe('commandOutcomePolicy — details auto-dismiss, Ctrl+C text selection, and save-banner clearance', () => {
  it('pauses auto-dismiss while details are open, hovered, keyboard-focused, or persistent, and restarts full duration on close', () => {
    expect(outcomeAutoDismissDelayMs({ hasOutcome: false, showDetails: false, hovered: false, keyboardFocused: false })).toBeNull();
    expect(outcomeAutoDismissDelayMs({ hasOutcome: true, persistent: true, showDetails: false, hovered: false, keyboardFocused: false })).toBeNull();
    expect(outcomeAutoDismissDelayMs({ hasOutcome: true, showDetails: true, hovered: false, keyboardFocused: false })).toBeNull();
    expect(outcomeAutoDismissDelayMs({ hasOutcome: true, showDetails: false, hovered: true, keyboardFocused: false })).toBeNull();
    expect(outcomeAutoDismissDelayMs({ hasOutcome: true, showDetails: false, hovered: false, keyboardFocused: true })).toBeNull();

    // Closing details with pointer away returns the normal full duration (8000 ms, or 5500 ms for zero-result).
    expect(outcomeAutoDismissDelayMs({ hasOutcome: true, showDetails: false, hovered: false, keyboardFocused: false })).toBe(8000);
    expect(outcomeAutoDismissDelayMs({ hasOutcome: true, zero: true, showDetails: false, hovered: false, keyboardFocused: false })).toBe(5500);
  });

  it('detects active non-empty text selections inside connected .command-outcome-details for Ctrl+C protection', () => {
    const detailsEl = {
      nodeType: 1,
      isConnected: true,
      closest: (sel: string) => (sel === '.command-outcome-details' ? detailsEl : null),
    } as unknown as Element;
    const textInDetails = { nodeType: 3, parentElement: detailsEl } as unknown as Node;
    const detachedDetailsEl = {
      nodeType: 1,
      isConnected: false,
      closest: (sel: string) => (sel === '.command-outcome-details' ? detachedDetailsEl : null),
    } as unknown as Element;
    const detachedText = { nodeType: 3, parentElement: detachedDetailsEl } as unknown as Node;
    const outsideEl = {
      nodeType: 1,
      isConnected: true,
      closest: () => null,
    } as unknown as Element;
    const outsideText = { nodeType: 3, parentElement: outsideEl } as unknown as Node;

    expect(hasOutcomeDetailsTextSelection({ isCollapsed: false, anchorNode: textInDetails, focusNode: textInDetails, toString: () => 'Layer: UNUSED_01' })).toBe(true);
    expect(hasOutcomeDetailsTextSelection({ isCollapsed: false, anchorNode: outsideText, focusNode: textInDetails, toString: () => 'UNUSED_01' })).toBe(true);
    expect(hasOutcomeDetailsTextSelection({ isCollapsed: true, anchorNode: textInDetails, focusNode: textInDetails, toString: () => '' })).toBe(false);
    expect(hasOutcomeDetailsTextSelection({ isCollapsed: false, anchorNode: detachedText, focusNode: detachedText, toString: () => 'Layer: OLD' })).toBe(false);
    expect(hasOutcomeDetailsTextSelection({ isCollapsed: false, anchorNode: outsideText, focusNode: outsideText, toString: () => 'Canvas text' })).toBe(false);
    expect(hasOutcomeDetailsTextSelection(null)).toBe(false);
  });

  it('lifts the outcome bar above tall bottom notices rising into the viewport and clamps details height on short viewports', () => {
    const viewport = { left: 0, top: 100, right: 720, bottom: 540 };
    // Save banner sitting completely below the viewport: keep default 12 px offset.
    expect(
      computeOutcomeBarBottom({
        viewport,
        barLeft: 40,
        barRight: 680,
        notices: [{ left: 180, top: 544, right: 720, bottom: 598 }],
      }),
    ).toEqual({ bottom: 12, maxDetailsHeight: 96 });

    // Tall save banner rising 52 px upward into the bottom of the viewport: lift above it with 8 px gap.
    expect(
      computeOutcomeBarBottom({
        viewport,
        barLeft: 40,
        barRight: 680,
        notices: [{ left: 180, top: 488, right: 720, bottom: 598 }],
      }),
    ).toEqual({ bottom: 60, maxDetailsHeight: 96 });

    // Non-overlapping notice horizontally: do not shift.
    expect(
      computeOutcomeBarBottom({
        viewport: { left: 0, top: 100, right: 1600, bottom: 900 },
        barLeft: 420,
        barRight: 780,
        notices: [{ left: 900, top: 820, right: 1580, bottom: 940 }],
      }),
    ).toEqual({ bottom: 12, maxDetailsHeight: 96 });

    // Very short viewport with tall notice: clamp bottom & shrink details max height so nothing clips.
    const tight = computeOutcomeBarBottom({
      viewport: { left: 0, top: 100, right: 640, bottom: 300 },
      barLeft: 20,
      barRight: 620,
      notices: [{ left: 120, top: 230, right: 640, bottom: 340 }],
    });
    expect(tight.bottom).toBe(78);
    expect(tight.maxDetailsHeight).toBeLessThan(96);
    expect(tight.maxDetailsHeight).toBeGreaterThanOrEqual(48);
  });
});
