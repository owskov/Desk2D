import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearCliHint,
  clearRibbonHighlight,
  getCommandLearningSnapshot,
  notifyActiveCommandChanged,
  notifyModalStateChanged,
  notifyRibbonToolActivated,
  resetCommandLearningStore,
  setCliPreviewCommand,
  setCommandLearningEnabled,
  subscribePreviewCancel,
  triggerCliRibbonSpotlight,
} from './commandLearningStore';

describe('commandLearningStore — timer, adopt-first & modal-hold lifecycle invariants', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetCommandLearningStore(true);
  });

  afterEach(() => {
    resetCommandLearningStore(true);
    vi.useRealTimers();
  });

  it('auto-clears spotlight, notifies preview cancel subscribers, and protects active spotlight from preview null', () => {
    let cancelCount = 0;
    const unsub = subscribePreviewCancel(() => cancelCount++);

    triggerCliRibbonSpotlight('LINE');
    expect(cancelCount).toBe(1);
    expect(getCommandLearningSnapshot().ribbonHighlight).toMatchObject({ cmd: 'LINE', phase: 'spotlight' });
    // Preview null must not clobber an active post-submit spotlight
    setCliPreviewCommand(null);
    expect(getCommandLearningSnapshot().ribbonHighlight).toMatchObject({ cmd: 'LINE', phase: 'spotlight' });
    vi.advanceTimersByTime(1500);
    expect(getCommandLearningSnapshot().ribbonHighlight).toBeNull();

    // External Escape / clearRibbonHighlight notifies debounce cancel subscribers
    clearRibbonHighlight();
    expect(cancelCount).toBe(2);
    unsub();
  });

  it('adopts mismatched engine active command names (ZW -> ZOOM) and preserves hold even when started from CLI first', () => {
    // Start ZW from CLI first (so activeCommand.name is already 'ZOOM' with no prior Ribbon hint)
    notifyActiveCommandChanged('ZOOM');
    // Clicking Ribbon Zoom Window while ZOOM is already running preserves hold past 4.5s!
    notifyRibbonToolActivated('ZW', { keepWhileActive: true });
    vi.advanceTimersByTime(10000);
    expect(getCommandLearningSnapshot().cliHint).toMatchObject({
      cmd: 'ZW',
      latchedActiveCmd: 'ZOOM',
    });

    // Finishing ZOOM lingers 2s then clears
    notifyActiveCommandChanged(null);
    vi.advanceTimersByTime(1500);
    expect(getCommandLearningSnapshot().cliHint?.cmd).toBe('ZW');
    vi.advanceTimersByTime(600);
    expect(getCommandLearningSnapshot().cliHint).toBeNull();

    // Ribbon-originated ZW -> ZOOM adoption + re-click after hint cleared
    notifyRibbonToolActivated('ZW', { keepWhileActive: true });
    notifyActiveCommandChanged('ZOOM');
    clearCliHint(); // e.g. user typed a point mid-ZOOM
    notifyRibbonToolActivated('ZW', { keepWhileActive: true });
    vi.advanceTimersByTime(10000);
    expect(getCommandLearningSnapshot().cliHint).toMatchObject({
      cmd: 'ZW',
      latchedActiveCmd: 'ZOOM',
    });
  });

  it('auto-holds GEOMCONSTRAINT dialog -> CONSTRAIN_PICK even when activated with custom onClick (keepWhileActive=false)', () => {
    notifyRibbonToolActivated('GEOMCONSTRAINT', { keepWhileActive: false });
    notifyModalStateChanged(true);
    vi.advanceTimersByTime(10000);
    expect(getCommandLearningSnapshot().cliHint).toMatchObject({ cmd: 'GEOMCONSTRAINT', modalHold: true });

    // Clicking "Pick on Canvas" closes modal and starts CONSTRAIN_PICK -> latches automatically!
    notifyActiveCommandChanged('CONSTRAIN_PICK');
    notifyModalStateChanged(false);
    vi.advanceTimersByTime(10000);
    expect(getCommandLearningSnapshot().cliHint).toMatchObject({
      cmd: 'GEOMCONSTRAINT',
      latchedActiveCmd: 'CONSTRAIN_PICK',
      modalHold: false,
    });
    notifyActiveCommandChanged(null);
    vi.advanceTimersByTime(2100);
    expect(getCommandLearningSnapshot().cliHint).toBeNull();
  });

  it('refuses to mis-adopt an unrelated command started while an instant hint is lingering', () => {
    notifyRibbonToolActivated('PURGE', { keepWhileActive: true });
    // Unrelated LINE starts while PURGE hint is lingering -> clear PURGE hint immediately
    notifyActiveCommandChanged('LINE');
    expect(getCommandLearningSnapshot().cliHint).toBeNull();
  });

  it('auto-holds engine-opened dialogs (INSERT -> modal -> PLACEBLOCK & QSELECT -> modal -> close) and instant commands', () => {
    // INSERT opens dialog via engine, then transitions to PLACEBLOCK when user clicks Place on Canvas
    notifyRibbonToolActivated('INSERT', { keepWhileActive: true });
    notifyModalStateChanged(true);
    vi.advanceTimersByTime(10000);
    expect(getCommandLearningSnapshot().cliHint).toMatchObject({ cmd: 'INSERT', modalHold: true });

    // Dialog closes and starts PLACEBLOCK -> hint latches PLACEBLOCK and stays visible!
    notifyActiveCommandChanged('PLACEBLOCK');
    notifyModalStateChanged(false);
    vi.advanceTimersByTime(10000);
    expect(getCommandLearningSnapshot().cliHint).toMatchObject({
      cmd: 'INSERT',
      latchedActiveCmd: 'PLACEBLOCK',
      modalHold: false,
    });
    notifyActiveCommandChanged(null);
    vi.advanceTimersByTime(2100);
    expect(getCommandLearningSnapshot().cliHint).toBeNull();

    // QSELECT opens modal via engine, then closes cleanly without starting an interactive command -> lingers 4s
    notifyRibbonToolActivated('QSELECT', { keepWhileActive: true });
    notifyModalStateChanged(true);
    vi.advanceTimersByTime(10000);
    expect(getCommandLearningSnapshot().cliHint?.cmd).toBe('QSELECT');
    notifyModalStateChanged(false);
    vi.advanceTimersByTime(3500);
    expect(getCommandLearningSnapshot().cliHint?.cmd).toBe('QSELECT');
    vi.advanceTimersByTime(600);
    expect(getCommandLearningSnapshot().cliHint).toBeNull();

    // Instant command (PURGE) never opens modal or active command -> falls back to 4.5s clear
    notifyRibbonToolActivated('PURGE', { keepWhileActive: true });
    vi.advanceTimersByTime(4600);
    expect(getCommandLearningSnapshot().cliHint).toBeNull();

    // Disabling immediately clears any active hint/highlight and ignores further events
    notifyRibbonToolActivated('CIRCLE', { keepWhileActive: true });
    setCliPreviewCommand('ARC');
    expect(getCommandLearningSnapshot().cliHint?.cmd).toBe('CIRCLE');
    expect(getCommandLearningSnapshot().ribbonHighlight?.cmd).toBe('ARC');
    setCommandLearningEnabled(false);
    expect(getCommandLearningSnapshot().cliHint).toBeNull();
    expect(getCommandLearningSnapshot().ribbonHighlight).toBeNull();
    notifyRibbonToolActivated('LINE', { keepWhileActive: true });
    triggerCliRibbonSpotlight('LINE');
    expect(getCommandLearningSnapshot().cliHint).toBeNull();
    expect(getCommandLearningSnapshot().ribbonHighlight).toBeNull();
    clearCliHint();
    clearRibbonHighlight();
  });
});
