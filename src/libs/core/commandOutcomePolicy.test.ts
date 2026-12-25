import { describe, expect, it } from 'vitest';
import {
  isRefusedCommandOutcome,
  outcomeAfterActiveCommandChange,
  outcomeAfterCanvasClick,
  outcomeAfterCommandStart,
  outcomeAfterCommandStep,
  outcomeAfterCommandSuccess,
  outcomeAfterEscape,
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
