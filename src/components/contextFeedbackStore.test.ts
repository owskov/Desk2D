import { afterEach, describe, expect, it, vi } from 'vitest';

type FakeKey = { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean; preventDefault: () => void; stopImmediatePropagation: () => void };
type KeyListener = (e: FakeKey) => void;

/** Fresh module + a fake window that records capture keydown listeners in registration order. */
async function loadWithFakeWindow() {
  vi.resetModules();
  const listeners: KeyListener[] = [];
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: KeyListener, capture?: boolean) => {
      if (type === 'keydown' && capture) listeners.push(fn);
    },
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
  });
  const mod = await import('./contextFeedbackStore');
  return { mod, listeners };
}

function dispatchFull(listeners: KeyListener[], key: string, mods: Partial<FakeKey> = {}) {
  let stopped = false;
  let prevented = false;
  const ev: FakeKey = { key, ...mods, preventDefault: () => { prevented = true; }, stopImmediatePropagation: () => { stopped = true; } };
  for (const fn of listeners) {
    fn(ev);
    if (stopped) break;
  }
  return { stopped, prevented };
}

function dispatch(listeners: KeyListener[], key: string) {
  return dispatchFull(listeners, key).stopped;
}

describe('contextual feedback overlay store', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens once with a sanitized context, notifies subscribers and closes', async () => {
    const { mod } = await loadWithFakeWindow();
    const seen: Array<string | null> = [];
    const unsub = mod.subscribeContextFeedback(() => seen.push(mod.getContextFeedbackRequest()?.context.toolId ?? null));
    expect(mod.openContextFeedback({ toolId: 'split Parts', toolLabel: 'Split Parts' }, null)).toBe(true);
    expect(mod.getContextFeedbackRequest()?.context).toEqual({ toolId: 'splitParts', toolLabel: 'Split Parts' });
    // A second open while one is showing is ignored (no stacking of feedback on feedback).
    expect(mod.openContextFeedback({ toolId: 'nesting', toolLabel: 'Nesting Studio' }, null)).toBe(false);
    mod.closeContextFeedback();
    expect(mod.getContextFeedbackRequest()).toBeNull();
    expect(seen).toEqual(['splitParts', null]);
    unsub();
    expect(mod.openContextFeedback({ toolId: '', toolLabel: '' }, null)).toBe(false);
  });

  it('gives a new sequence number per open so the dialog starts empty each time', async () => {
    const { mod } = await loadWithFakeWindow();
    mod.openContextFeedback({ toolId: 'compare', toolLabel: 'DWG Compare' }, null);
    const first = mod.getContextFeedbackRequest()?.seq;
    mod.closeContextFeedback();
    mod.openContextFeedback({ toolId: 'compare', toolLabel: 'DWG Compare' }, null);
    expect(mod.getContextFeedbackRequest()?.seq).toBe((first ?? 0) + 1);
    mod.closeContextFeedback();
  });

  it('key guard runs before tool listeners and keeps Esc away from the tool while open', async () => {
    const { mod, listeners } = await loadWithFakeWindow();
    // The guard is installed at module load, i.e. before any tool dialog registers its own listener.
    expect(listeners).toHaveLength(1);
    const toolEsc = vi.fn();
    listeners.push((e) => {
      if (e.key === 'Escape') toolEsc();
    });

    // Closed: keys pass straight through to the tool.
    expect(dispatch(listeners, 'Escape')).toBe(false);
    expect(toolEsc).toHaveBeenCalledTimes(1);

    mod.openContextFeedback({ toolId: 'splitParts', toolLabel: 'Split Parts' }, null);
    const handler = vi.fn((e: KeyboardEvent) => {
      if (e.key === 'Escape') mod.closeContextFeedback();
    });
    mod.setContextFeedbackKeyHandler(handler);
    expect(dispatch(listeners, 'a')).toBe(true);
    expect(dispatch(listeners, 'Escape')).toBe(true);
    expect(handler).toHaveBeenCalledTimes(2);
    expect(toolEsc).toHaveBeenCalledTimes(1); // the tool never saw the overlay's Esc
    expect(mod.getContextFeedbackRequest()).toBeNull();

    // Ctrl/Cmd+W and +N keep App's standalone-window protection while the overlay is open (stopped AND prevented),
    // while plain typing keeps its default action.
    mod.openContextFeedback({ toolId: 'splitParts', toolLabel: 'Split Parts' }, null);
    expect(dispatchFull(listeners, 'w', { ctrlKey: true })).toEqual({ stopped: true, prevented: true });
    expect(dispatchFull(listeners, 'N', { metaKey: true })).toEqual({ stopped: true, prevented: true });
    expect(dispatchFull(listeners, 'w')).toEqual({ stopped: true, prevented: false });
    expect(dispatchFull(listeners, 'w', { ctrlKey: true, shiftKey: true })).toEqual({ stopped: true, prevented: false });
    mod.closeContextFeedback();

    // Next Esc (overlay closed) reaches the tool again.
    mod.setContextFeedbackKeyHandler(null);
    dispatch(listeners, 'Escape');
    expect(toolEsc).toHaveBeenCalledTimes(2);
  });
});
