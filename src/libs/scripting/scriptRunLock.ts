/**
 * While a long .scr runs in slices (script-lang-koersel-01), the drawing it started from must stay as it is: the app
 * blocks keys, paste and drops, and Esc asks the run to stop. One run at a time.
 */
let activeStop: (() => void) | null = null;

/** Mark a long run as active. Returns the release function (safe to call more than once). */
export function beginScriptRunLock(stop: () => void): () => void {
  activeStop = stop;
  return () => {
    if (activeStop === stop) activeStop = null;
  };
}

export function isScriptRunLocked(): boolean {
  return activeStop !== null;
}

/** Esc or Stop: the run ends at the next point between two commands. */
export function requestScriptRunStop(): void {
  activeStop?.();
}

/** The Stop button of the run window: Enter or Space there stops the run like Esc. */
export const SCRIPT_RUN_STOP_TESTID = 'script-run-stop';

/**
 * Install once, before any other key handler (call it at module load), so a running script blocks every key, paste
 * and drop in the app: no edits, no Save, no tab switch and no second run. Esc asks the run to stop.
 */
export function installScriptRunInputGuard(target: Window): void {
  const guard = (e: Event) => {
    if (!isScriptRunLocked()) return;
    if (e.type === 'keydown') {
      const key = (e as KeyboardEvent).key;
      const onStop = e.target instanceof Element && e.target.closest(`[data-testid="${SCRIPT_RUN_STOP_TESTID}"]`);
      if (key === 'Escape' || (onStop && (key === 'Enter' || key === ' '))) requestScriptRunStop();
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const type of ['keydown', 'keypress', 'keyup', 'paste', 'cut', 'dragover', 'drop']) target.addEventListener(type, guard, true);
}
