import { useSyncExternalStore } from 'react';
import type { RibbonTabId } from '@core/index';

/**
 * F1 Help → »Show on the Ribbon«: a one-shot request that the Ribbon switches to a tab, opens the
 * slide-out or File menu that holds a button, scrolls the button into view and lights it up.
 */
export type RibbonRevealPlace = 'ribbon' | 'qat' | 'file' | 'status';

export interface RibbonRevealRequest {
  cmd: string;
  place: RibbonRevealPlace;
  tab?: RibbonTabId;
  /** `data-testid` of the RibbonSlideOut that holds the button. */
  slideout?: string;
  seq: number;
}

let current: RibbonRevealRequest | null = null;
let seqCounter = 0;
let inventoryMode = false;
let inventoryNarrow = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getRibbonReveal(): RibbonRevealRequest | null {
  return current;
}

export function useRibbonReveal(): RibbonRevealRequest | null {
  return useSyncExternalStore(subscribe, getRibbonReveal, getRibbonReveal);
}

/** Seconds the revealed button stays lit. */
export const RIBBON_REVEAL_MS = 3500;

const REVEAL_CLASS = 'help-reveal-flash';

function findTarget(req: RibbonRevealRequest): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const cmd = CSS.escape(req.cmd);
  const scopes: Record<RibbonRevealPlace, string[]> = {
    ribbon: [
      req.slideout ? `[data-testid="${req.slideout}-panel"] [data-ribbon-cmd="${cmd}"]` : '',
      `.cad-ribbon-strip [data-ribbon-cmd="${cmd}"]`,
      `.ribbon-slideout [data-ribbon-cmd="${cmd}"]`,
    ],
    qat: [`.cad-topbar [data-ribbon-cmd="${cmd}"]`, `.cad-topbar [data-help-cmd="${cmd}"]`],
    file: [`[data-testid="file-menu-dropdown"] [data-help-cmd="${cmd}"]`],
    status: [`.cad-statusbar [data-help-cmd="${cmd}"]`],
  };
  for (const sel of scopes[req.place]) {
    if (!sel) continue;
    const hit = document.querySelector<HTMLElement>(sel);
    if (hit && hit.getClientRects().length > 0) return hit;
  }
  return null;
}

/** Ask the Ribbon to show a button. Resolves with the lit element, or null if it never appeared. */
export function requestRibbonReveal(req: Omit<RibbonRevealRequest, 'seq'>): Promise<HTMLElement | null> {
  const seq = ++seqCounter;
  current = { ...req, cmd: req.cmd.toUpperCase(), seq };
  emit();
  if (typeof window === 'undefined') return Promise.resolve(null);
  const mine = current;
  return new Promise((resolve) => {
    const started = performance.now();
    const tick = () => {
      if (current?.seq !== seq) return resolve(null);
      const el = findTarget(mine);
      if (!el) {
        if (performance.now() - started > 1500) return resolve(null);
        requestAnimationFrame(tick);
        return;
      }
      el.scrollIntoView({ block: 'nearest', inline: 'center' });
      el.classList.add(REVEAL_CLASS);
      window.setTimeout(() => {
        el.classList.remove(REVEAL_CLASS);
        if (current?.seq === seq) {
          current = null;
          emit();
        }
      }, RIBBON_REVEAL_MS);
      resolve(el);
    };
    requestAnimationFrame(tick);
  });
}

/**
 * Inventory mode (tests and the place generator only): slide-outs render their tools inline so a
 * server render lists every button. Never set in the app.
 */
export function setRibbonInventoryMode(on: boolean, tab?: RibbonTabId, narrow = false): void {
  inventoryMode = on;
  inventoryNarrow = narrow;
  current = on && tab ? { cmd: '', place: 'ribbon', tab, seq: ++seqCounter } : null;
}

export function isRibbonInventoryMode(): boolean {
  return inventoryMode;
}

/** In inventory mode: render the Ribbon as below 1400 px wide. Otherwise null (use the window). */
export function isRibbonInventoryNarrow(): boolean | null {
  return inventoryMode ? inventoryNarrow : null;
}
