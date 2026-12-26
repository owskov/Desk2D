/**
 * Puts the cursor in a field that has just opened, with its value selected so typing replaces it.
 *
 * It focuses at once. It tries once more after the current event, but only when something else took the focus
 * meanwhile (the press that opened the field, for example) and nothing has been typed yet. It never selects text the
 * user has already typed, and it never pulls the cursor out of a field the user is typing in. A plain timer did both
 * when it fired late (the same fix as SAVEAS). Returns a cancel for effect cleanup.
 * `later`: from an event handler whose state change has not drawn the field yet, so only the second try runs.
 */
export function focusNewField(getInput: () => HTMLInputElement | null, later = false): () => void {
  const now = later ? null : getInput();
  const initial = now?.value;
  if (now) {
    now.focus();
    now.select();
  }
  const id = window.setTimeout(() => {
    const input = getInput();
    if (!input || !input.isConnected || document.activeElement === input) return;
    if (initial !== undefined && input.value !== initial) return;
    const active = document.activeElement as HTMLInputElement | null;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
      // The user is in another field; leave the cursor there unless it is the empty command line, which only had it first.
      if (active.getAttribute('data-testid') !== 'cli-input' || active.value !== '') return;
    }
    input.focus();
    input.select();
  }, 0);
  return () => window.clearTimeout(id);
}
