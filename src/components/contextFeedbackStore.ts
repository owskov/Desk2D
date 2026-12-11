/**
 * Contextual feedback ("⚑ Feedback" inside a tool dialog) — tiny external store.
 *
 * Tool dialogs (Split Parts, Nesting, Batch File Studio, …) share App's single `dialog` slot, so opening the
 * normal FEEDBACK dialog would unmount the tool and lose the user's work. Instead the tool's button opens a
 * separate overlay that stacks on top of the still-mounted tool. This module holds that overlay's state and a
 * keyboard guard so Esc / Tab inside the overlay never reach the tool underneath.
 */
import { FeedbackToolContext, sanitizeFeedbackToolContext } from '@core/index';

export interface ContextFeedbackRequest {
  context: FeedbackToolContext;
  /** Increments per open so the dialog always starts fresh. */
  seq: number;
}

type Listener = () => void;

let current: ContextFeedbackRequest | null = null;
let seq = 0;
let opener: HTMLElement | null = null;
const listeners = new Set<Listener>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function getContextFeedbackRequest(): ContextFeedbackRequest | null {
  return current;
}

export function subscribeContextFeedback(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Open the stacked feedback overlay for a tool. `openerEl` gets focus back when the overlay closes. */
export function openContextFeedback(ctx: FeedbackToolContext, openerEl?: HTMLElement | null): boolean {
  const safe = sanitizeFeedbackToolContext(ctx);
  if (!safe || current) return false;
  installContextFeedbackKeyGuard();
  opener = openerEl ?? (typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null);
  seq += 1;
  current = { context: safe, seq };
  emit();
  return true;
}

/** Close the overlay and return focus to the tool's Feedback button (the tool itself is untouched). */
export function closeContextFeedback(): void {
  if (!current) return;
  current = null;
  const back = opener;
  opener = null;
  emit();
  if (back && typeof document !== 'undefined') {
    // After React has removed the overlay, so the tool's own focus trap sees focus inside its card.
    const restore = () => {
      if (document.contains(back)) back.focus();
    };
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(restore);
    } else {
      restore();
    }
  }
}

type KeyHandler = (e: KeyboardEvent) => void;
let keyHandler: KeyHandler | null = null;
let guardInstalled = false;

/** The overlay registers how it handles keys (Esc closes, Tab stays inside) while it is open. */
export function setContextFeedbackKeyHandler(fn: KeyHandler | null): void {
  keyHandler = fn;
}

/**
 * One window capture listener, installed before any tool dialog mounts (module load), so it runs before the
 * tools' own window capture listeners. While the overlay is open it handles the key and stops it there:
 * default actions (typing, button activation, form submit) still happen, but no tool or canvas shortcut fires.
 */
export function installContextFeedbackKeyGuard(): void {
  if (guardInstalled || typeof window === 'undefined') return;
  guardInstalled = true;
  window.addEventListener(
    'keydown',
    (e) => {
      if (!current) return;
      keyHandler?.(e);
      e.stopImmediatePropagation();
    },
    true,
  );
}

installContextFeedbackKeyGuard();

