import { useEffect, useState } from 'react';

/**
 * In-memory values of a dialog that handed its object over to canvas placement (PLACEENTITIES).
 *
 * The dialog stashes its fields when the user clicks "Place on Canvas →". If placement is cancelled
 * with Esc or "‹ Back to dialog", the dialog reopens with the same values, so nothing typed is lost.
 * Placing the object or choosing Cancel clears the stash (`CommandActionResult.clearDialogDraft`), and a
 * dialog consumes it when it opens.
 * Session only: nothing is persisted.
 */
const drafts = new Map<string, Record<string, unknown>>();

export function stashDialogDraft(key: string, values: Record<string, unknown>): void {
  drafts.set(key, values);
}

export function clearDialogDraft(key: string): void {
  drafts.delete(key);
}

/**
 * Read the stashed values once, when the dialog mounts, then forget them: a later fresh dialog starts clean
 * (the Place button stashes again). Read in the state initializer, cleared in an effect (StrictMode-safe).
 */
export function useDialogDraft<T extends Record<string, unknown>>(key: string): Partial<T> {
  const [draft] = useState(() => (drafts.get(key) ?? {}) as Partial<T>);
  useEffect(() => {
    drafts.delete(key);
  }, [key]);
  return draft;
}
