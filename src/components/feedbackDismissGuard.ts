/**
 * Discard guard for the Feedback dialog (global FEEDBACK dialog and the in-tool contextual layer).
 *
 * The open FeedbackDialog registers a guard. Hosts call `interceptFeedbackDismiss()` before closing on a dismiss
 * gesture (Esc, backdrop click): when the user has typed something the dialog shows "Discard your feedback?"
 * instead and the host must not close. Esc while that confirmation is showing means "Keep editing".
 */
type DismissGuard = () => boolean;

let guard: DismissGuard | null = null;

/** Register the open dialog's guard; returns an unregister function (only removes its own guard). */
export function registerFeedbackDismissGuard(fn: DismissGuard): () => void {
  guard = fn;
  return () => {
    if (guard === fn) guard = null;
  };
}

/** Returns true when the dismiss was intercepted (confirmation shown or closed) and the caller must NOT close. */
export function interceptFeedbackDismiss(): boolean {
  return guard ? guard() : false;
}
