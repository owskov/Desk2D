import { describe, expect, it, vi } from 'vitest';
import {
  computeUnsavedCloseState,
  createWindowCloseController,
  type WindowClosePromptState,
} from './closeGuard';

function makeTab(overrides: {
  tabId?: string;
  index?: number;
  docName?: string;
  displayFileName?: string;
  entityCount?: number;
  layoutCount?: number;
  dirty?: boolean;
  beditBlockName?: string | null;
  beditDirty?: boolean;
} = {}) {
  return {
    tabId: overrides.tabId ?? 'tab-1',
    index: overrides.index ?? 0,
    docName: overrides.docName ?? 'Drawing1',
    displayFileName: overrides.displayFileName ?? 'Drawing1.f2d',
    entityCount: overrides.entityCount ?? 1,
    layoutCount: overrides.layoutCount ?? 1,
    dirty: overrides.dirty ?? false,
    beditBlockName: overrides.beditBlockName ?? null,
    beditDirty: overrides.beditDirty ?? false,
  };
}

describe('computeUnsavedCloseState', () => {
  it('returns clean when no tabs are dirty, no BEDIT is open, and no script is running', () => {
    const res = computeUnsavedCloseState([makeTab()], false);
    expect(res.hasUnsavedWork).toBe(false);
    expect(res.unsavedTabs).toEqual([]);
    expect(res.hasDirtyBedit).toBe(false);
    expect(res.scriptRunning).toBe(false);
  });

  it('counts multiple dirty tabs and preserves their names', () => {
    const res = computeUnsavedCloseState(
      [
        makeTab({ tabId: 't1', index: 0, displayFileName: 'Plan.dwg', dirty: true }),
        makeTab({ tabId: 't2', index: 1, displayFileName: 'Clean.dxf', dirty: false }),
        makeTab({ tabId: 't3', index: 2, displayFileName: 'Detail.f2d', dirty: true }),
      ],
      false,
    );
    expect(res.hasUnsavedWork).toBe(true);
    expect(res.unsavedTabs.map((t) => t.displayFileName)).toEqual(['Plan.dwg', 'Detail.f2d']);
  });

  it('counts an open BEDIT session (both clean and dirty)', () => {
    const cleanBedit = computeUnsavedCloseState(
      [makeTab({ displayFileName: 'BlockDoc.f2d', dirty: false, beditBlockName: 'TESTBLK', beditDirty: false })],
      false,
    );
    expect(cleanBedit.hasUnsavedWork).toBe(true);
    expect(cleanBedit.hasDirtyBedit).toBe(false);
    expect(cleanBedit.unsavedTabs).toHaveLength(1);
    expect(cleanBedit.unsavedTabs[0].beditBlockName).toBe('TESTBLK');

    const dirtyBedit = computeUnsavedCloseState(
      [makeTab({ displayFileName: 'BlockDoc.f2d', dirty: false, beditBlockName: 'TESTBLK', beditDirty: true })],
      false,
    );
    expect(dirtyBedit.hasUnsavedWork).toBe(true);
    expect(dirtyBedit.hasDirtyBedit).toBe(true);
  });

  it('counts a running script even when no tabs are dirty', () => {
    const res = computeUnsavedCloseState([makeTab()], true);
    expect(res.hasUnsavedWork).toBe(true);
    expect(res.unsavedTabs).toEqual([]);
    expect(res.scriptRunning).toBe(true);
  });
});

describe('createWindowCloseController', () => {
  function setup(opts: {
    tabs?: ReturnType<typeof makeTab>[];
    scriptRunning?: boolean;
    saveResult?: boolean | (() => Promise<boolean>);
    storeOutcome?: 'submitted' | 'noop' | 'blocked' | 'none';
    discardAllowed?: boolean;
  } = {}) {
    let tabs = opts.tabs ?? [makeTab({ dirty: true })];
    let scriptRunning = opts.scriptRunning ?? false;
    let prompt: WindowClosePromptState | null = null;
    const invoke = vi.fn(async () => undefined);
    const flushRecoveryCopy = vi.fn();
    const clearRecoveryCopy = vi.fn();
    const focusPrompt = vi.fn();
    const onStoreUpdateBlocked = vi.fn();
    const onAllowBrowserBeforeUnload = vi.fn();
    const onTabsChangedWhileOpen = vi.fn();
    const saveBeforeClose = vi.fn(async () => {
      const ok = typeof opts.saveResult === 'function' ? await opts.saveResult() : (opts.saveResult ?? true);
      if (ok) {
        tabs = tabs.map((t) => ({ ...t, dirty: false, beditBlockName: null, beditDirty: false }));
      }
      return ok;
    });
    const tryStoreUpdateOnClose = vi.fn(async () => opts.storeOutcome ?? 'none');
    const canDiscardPrompt = vi.fn(() => opts.discardAllowed ?? true);

    const controller = createWindowCloseController({
      invoke,
      getState: () => computeUnsavedCloseState(tabs, scriptRunning),
      flushRecoveryCopy,
      clearRecoveryCopy,
      openPrompt: (p) => {
        prompt = p;
      },
      closePrompt: () => {
        prompt = null;
      },
      focusPrompt,
      saveBeforeClose,
      canDiscardPrompt,
      onTabsChangedWhileOpen,
      tryStoreUpdateOnClose,
      onStoreUpdateBlocked,
      onAllowBrowserBeforeUnload,
    });

    return {
      controller,
      getPrompt: () => prompt,
      setTabs: (next: ReturnType<typeof makeTab>[]) => {
        tabs = next;
      },
      setScriptRunning: (v: boolean) => {
        scriptRunning = v;
      },
      invoke,
      flushRecoveryCopy,
      clearRecoveryCopy,
      focusPrompt,
      saveBeforeClose,
      tryStoreUpdateOnClose,
      onStoreUpdateBlocked,
      onAllowBrowserBeforeUnload,
      onTabsChangedWhileOpen,
    };
  }

  it('acks Rust, flushes recovery copy immediately, opens prompt, and asks again after Stay', async () => {
    const ctx = setup();
    await ctx.controller.handleCloseRequested(1);
    expect(ctx.invoke).toHaveBeenCalledWith('ack_window_close_prompt', { seq: 1 });
    expect(ctx.flushRecoveryCopy).toHaveBeenCalledTimes(1);
    expect(ctx.getPrompt()?.seq).toBe(1);
    expect(ctx.getPrompt()?.unsavedTabs[0].displayFileName).toBe('Drawing1.f2d');

    // Clicking Stay closes dialog and cancels prompt in Rust so next close asks again.
    await ctx.controller.handleStay();
    expect(ctx.getPrompt()).toBeNull();
    expect(ctx.invoke).toHaveBeenCalledWith('cancel_window_close_prompt', { seq: 1 });

    // Second close request shows dialog again!
    await ctx.controller.handleCloseRequested(2);
    expect(ctx.invoke).toHaveBeenCalledWith('ack_window_close_prompt', { seq: 2 });
    expect(ctx.getPrompt()?.seq).toBe(2);
  });

  it('keeps app open with all work when Save is cancelled or fails, and asks again on next close', async () => {
    const ctx = setup({ saveResult: false });
    await ctx.controller.handleCloseRequested(10);
    await ctx.controller.handleSaveAndClose();

    expect(ctx.saveBeforeClose).toHaveBeenCalledTimes(1);
    expect(ctx.invoke).toHaveBeenCalledWith('cancel_window_close_prompt', { seq: 10 });
    expect(ctx.invoke).not.toHaveBeenCalledWith('confirm_window_close', expect.anything());
    expect(ctx.clearRecoveryCopy).not.toHaveBeenCalled();

    // Next close asks again cleanly.
    await ctx.controller.handleCloseRequested(11);
    expect(ctx.getPrompt()?.seq).toBe(11);
  });

  it('closes cleanly after Save succeeds when no Store update is armed', async () => {
    const ctx = setup({ saveResult: true, storeOutcome: 'none' });
    await ctx.controller.handleCloseRequested(3);
    await ctx.controller.handleSaveAndClose();

    expect(ctx.saveBeforeClose).toHaveBeenCalledTimes(1);
    expect(ctx.onAllowBrowserBeforeUnload).toHaveBeenCalledWith(true);
    expect(ctx.invoke).toHaveBeenCalledWith('confirm_window_close', { seq: 3 });
  });

  it('does NOT trigger Store update until user answers Save, and still asks on 2nd close after Stay', async () => {
    const ctx = setup({ saveResult: true, storeOutcome: 'submitted' });
    // First close -> prompt opens, Store update NOT started yet.
    await ctx.controller.handleCloseRequested(1);
    expect(ctx.tryStoreUpdateOnClose).not.toHaveBeenCalled();

    // User clicks Stay -> Store update still NOT started.
    await ctx.controller.handleStay();
    expect(ctx.tryStoreUpdateOnClose).not.toHaveBeenCalled();

    // Second close -> prompt opens AGAIN, user clicks Save -> Store update runs AFTER save succeeds!
    await ctx.controller.handleCloseRequested(2);
    expect(ctx.getPrompt()?.seq).toBe(2);
    await ctx.controller.handleSaveAndClose();
    expect(ctx.saveBeforeClose).toHaveBeenCalledTimes(1);
    expect(ctx.tryStoreUpdateOnClose).toHaveBeenCalledTimes(1);
    // Store submitted the update, so confirm_window_close is not needed.
    expect(ctx.invoke).not.toHaveBeenCalledWith('confirm_window_close', expect.anything());
  });

  it('closes cleanly when Store update reports noop (already current) after Save or on clean close', async () => {
    const ctx = setup({ saveResult: true, storeOutcome: 'noop' });
    await ctx.controller.handleCloseRequested(5);
    await ctx.controller.handleSaveAndClose();
    expect(ctx.tryStoreUpdateOnClose).toHaveBeenCalledTimes(1);
    expect(ctx.invoke).toHaveBeenCalledWith('confirm_window_close', { seq: 5 });
  });

  it('clears live recovery copy and confirms window close on Discard (without blocking on Store update)', async () => {
    const ctx = setup({ storeOutcome: 'submitted' });
    await ctx.controller.handleCloseRequested(7);
    await ctx.controller.handleDiscardAndClose();

    expect(ctx.clearRecoveryCopy).toHaveBeenCalledTimes(1);
    expect(ctx.tryStoreUpdateOnClose).not.toHaveBeenCalled();
    expect(ctx.onAllowBrowserBeforeUnload).toHaveBeenCalledWith(true);
    expect(ctx.invoke).toHaveBeenCalledWith('confirm_window_close', { seq: 7 });
  });

  it('refuses Discard if tabs changed while the close dialog was open', async () => {
    const ctx = setup({ discardAllowed: false });
    await ctx.controller.handleCloseRequested(8);
    await ctx.controller.handleDiscardAndClose();

    expect(ctx.onTabsChangedWhileOpen).toHaveBeenCalledTimes(1);
    expect(ctx.clearRecoveryCopy).not.toHaveBeenCalled();
    expect(ctx.invoke).toHaveBeenCalledWith('cancel_window_close_prompt', { seq: 8 });
    expect(ctx.invoke).not.toHaveBeenCalledWith('confirm_window_close', expect.anything());
  });

  it('closes immediately without prompt if close-requested arrives after tabs became clean', async () => {
    const ctx = setup({ tabs: [makeTab({ dirty: false })] });
    await ctx.controller.handleCloseRequested(9);
    expect(ctx.getPrompt()).toBeNull();
    expect(ctx.invoke).toHaveBeenCalledWith('confirm_window_close', { seq: 9 });
  });

  it('keeps app open if Save returned true but dirty state remained (e.g. active dirty BEDIT)', async () => {
    const ctx = setup({
      tabs: [makeTab({ dirty: true, beditBlockName: 'BLK1', beditDirty: true })],
      saveResult: async () => true,
    });
    // Override saveBeforeClose so it returns true without clearing dirty BEDIT
    ctx.saveBeforeClose.mockImplementationOnce(async () => true);
    await ctx.controller.handleCloseRequested(12);
    await ctx.controller.handleSaveAndClose();

    expect(ctx.invoke).toHaveBeenCalledWith('cancel_window_close_prompt', { seq: 12 });
    expect(ctx.invoke).not.toHaveBeenCalledWith('confirm_window_close', expect.anything());
  });
});
