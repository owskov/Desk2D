// gendan-fortrudt-01: unit tests for synchronous clean-clear guard, monotonic write timestamps after clear,
// desktop close-guard awaiting durable recovery copy deletion, and Quick setup Shift+Tab focus stepping.
import { describe, expect, it, vi } from 'vitest';
import {
  AUTOSAVE_INDEX_KEY,
  CLEARED_AUTOSAVES_KEY,
  clearInstanceAutosaveMarker,
  instanceAutosaveKey,
  isAutosaveClearedForRecord,
  markInstanceAutosaveCleared,
  readClearedAutosaveAt,
  writeInstanceAutosave,
  writeRecoveryCopy,
  type StorageLike,
} from './instanceAutosave';
import { computeUnsavedCloseState, createWindowCloseController } from './closeGuard';
import { nextQuickSetupFocusIndex } from '../../components/QuickSetup';

class MemStore implements StorageLike {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}

const sampleDoc = (name: string, n: number) => JSON.stringify({
  format: 'Free2dCad',
  schemaVersion: 4,
  document: { name, entities: Array.from({ length: n }, (_, i) => ({ id: `e${i}`, type: 'line' })), layers: [] },
});

describe('gendan-fortrudt-01 clean-clear guard and monotonic timestamps', () => {
  it('marks an instance cleared synchronously so an uncompleted IDB delete at that timestamp is not resurrected', () => {
    const store = new MemStore();
    expect(writeInstanceAutosave('inst_a', 'plan', sampleDoc('plan', 14), store, 5000)).toBe(true);
    markInstanceAutosaveCleared('inst_a', store, 6000);
    expect(readClearedAutosaveAt('inst_a', store)).toBe(6000);
    expect(isAutosaveClearedForRecord('inst_a', 5000, store)).toBe(true);
    expect(isAutosaveClearedForRecord('inst_a', 6000, store)).toBe(true);
    // A detached rec_ slot or another window's slot is never affected.
    expect(isAutosaveClearedForRecord('rec_prev', 5000, store)).toBe(false);
    expect(isAutosaveClearedForRecord('inst_other', 5000, store)).toBe(false);
  });

  it('guarantees a subsequent write (e.g. Redo) gets a timestamp strictly above clearedAt even if the clock moved backwards', () => {
    const store = new MemStore();
    markInstanceAutosaveCleared('inst_redo', store, 10_000);
    // Simulate clock jumping backwards to 8_000 when the user presses Redo.
    const w = writeRecoveryCopy('inst_redo', 'plan', sampleDoc('plan', 14), { localStore: store, nowMs: 8000 });
    expect(w.local).toBe(true);
    // Marker is cleared in localStorage immediately on new write.
    expect(readClearedAutosaveAt('inst_redo', store)).toBeNull();
    // And the written timestamp in the index is > 10_000, so even if a crash lost the localStorage marker removal
    // and kept the old clearedAt=10_000 on disk, the new durable IDB copy (updatedAt=10_001) STILL wins!
    const index = JSON.parse(store.getItem(AUTOSAVE_INDEX_KEY) || '[]');
    const writtenAt = index.find((e: { id: string }) => e.id === 'inst_redo')?.updatedAt;
    expect(writtenAt).toBeGreaterThan(10_000);

    // Simulate stale disk localStorage still containing clearedAt = 10_000 after a power cut:
    const staleDisk = new MemStore();
    staleDisk.setItem(CLEARED_AUTOSAVES_KEY, JSON.stringify({ inst_redo: 10_000 }));
    expect(isAutosaveClearedForRecord('inst_redo', writtenAt, staleDisk)).toBe(false);
  });

  it('never drops a previous localStorage copy if writing the new copy fails quota', () => {
    const base = new MemStore();
    const prevRaw = sampleDoc('plan', 14);
    expect(writeInstanceAutosave('inst_q', 'plan', prevRaw, base, 1000)).toBe(true);
    const fullStore: StorageLike = {
      get length() { return base.length; },
      key: (i) => base.key(i),
      getItem: (k) => base.getItem(k),
      removeItem: (k) => base.removeItem(k),
      setItem: (k, v) => {
        if (k === instanceAutosaveKey('inst_q') && v !== prevRaw) {
          throw new Error('QuotaExceededError');
        }
        base.setItem(k, v);
      },
    };
    expect(writeInstanceAutosave('inst_q', 'plan', sampleDoc('plan', 6), fullStore, 2000)).toBe(false);
    expect(base.getItem(instanceAutosaveKey('inst_q'))).toBe(prevRaw);
  });

  it('clearInstanceAutosaveMarker removes only the target window marker', () => {
    const store = new MemStore();
    markInstanceAutosaveCleared('inst_1', store, 1000);
    markInstanceAutosaveCleared('inst_2', store, 2000);
    clearInstanceAutosaveMarker('inst_1', store);
    expect(readClearedAutosaveAt('inst_1', store)).toBeNull();
    expect(readClearedAutosaveAt('inst_2', store)).toBe(2000);
  });
});

describe('gendan-fortrudt-01 desktop close guard awaits recovery copy deletion', () => {
  it('awaits async clearRecoveryCopy before invoking confirm_window_close on Discard & Close', async () => {
    const order: string[] = [];
    let releaseDelete!: () => void;
    const invoke = vi.fn(async (cmd: string) => {
      order.push(`invoke:${cmd}`);
    });
    const clearRecoveryCopy = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          order.push('clear:start');
          releaseDelete = () => {
            order.push('clear:done');
            resolve();
          };
        }),
    );
    const tab = {
      tabId: 't1',
      index: 0,
      docName: 'plan',
      displayFileName: 'plan.f2d',
      entityCount: 14,
      layoutCount: 1,
      dirty: true,
      beditBlockName: null,
      beditDirty: false,
    };
    const controller = createWindowCloseController({
      invoke,
      getState: () => computeUnsavedCloseState([tab], false),
      flushRecoveryCopy: vi.fn(),
      clearRecoveryCopy,
      openPrompt: vi.fn(),
      closePrompt: vi.fn(),
      focusPrompt: vi.fn(),
      saveBeforeClose: vi.fn(async () => true),
      canDiscardPrompt: vi.fn(() => true),
      onTabsChangedWhileOpen: vi.fn(),
      tryStoreUpdateOnClose: vi.fn(async () => 'none' as const),
      onStoreUpdateBlocked: vi.fn(),
      onAllowBrowserBeforeUnload: vi.fn(),
    });

    await controller.handleCloseRequested(1);
    const discardPromise = controller.handleDiscardAndClose();
    await Promise.resolve();
    // confirm_window_close MUST NOT fire before durable deletion finishes!
    expect(order).toContain('clear:start');
    expect(order).not.toContain('invoke:confirm_window_close');

    releaseDelete();
    await discardPromise;
    expect(order.indexOf('clear:done')).toBeLessThan(order.indexOf('invoke:confirm_window_close'));
  });
});

describe('gendan-fortrudt-01 Quick setup Shift+Tab focus stepping', () => {
  it('moves backward into the last control when Shift+Tab is pressed with focus outside (-1) or on first (0)', () => {
    expect(nextQuickSetupFocusIndex(-1, 5, true)).toBe(4);
    expect(nextQuickSetupFocusIndex(0, 5, true)).toBe(4);
    expect(nextQuickSetupFocusIndex(4, 5, true)).toBe(3);
    expect(nextQuickSetupFocusIndex(2, 5, true)).toBe(1);
  });

  it('moves forward into the first control when Tab is pressed with focus outside (-1) or on last', () => {
    expect(nextQuickSetupFocusIndex(-1, 5, false)).toBe(0);
    expect(nextQuickSetupFocusIndex(4, 5, false)).toBe(0);
    expect(nextQuickSetupFocusIndex(0, 5, false)).toBe(1);
  });
});
