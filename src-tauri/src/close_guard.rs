//! Cross-platform desktop window-close guard (Windows, macOS, Linux).
//!
//! Ensures closing the main window (X, Alt+F4, taskbar Close all windows, macOS windowShouldClose /
//! Cmd+Q, Linux delete-event) checks for unsaved work. On macOS a slow WebView must never
//! turn a normal Quit into permission to discard changes.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{State, WebviewWindow};

/// On desktops that allow the unresponsive bypass, the watchdog closes the window
/// after this timeout. macOS keeps the drawing open and allows a retry instead.
pub const CLOSE_PROMPT_WATCHDOG_TIMEOUT: Duration = Duration::from_millis(2500);

/// If the user clicks close a second time while an unacknowledged prompt has already been waiting
/// at least this long, retry on macOS or allow the unresponsive bypass elsewhere.
pub const UNRESPONSIVE_REPEAT_CLICK_TIMEOUT: Duration = Duration::from_millis(1500);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseDecision {
    /// Let the window close right now.
    AllowClose { unresponsive_bypass: bool },
    /// Clean state, but a Microsoft Store update is armed on close.
    StoreCloseOnly,
    /// Prompt is already open and acknowledged by the page: keep window open and focus dialog.
    FocusExisting { seq: u64 },
    /// Prompt was just dispatched and we are still waiting for the page to acknowledge it.
    WaitPending { seq: u64 },
    /// Prevent close, dispatch `desk2d:close-requested` with `seq`, and start the watchdog.
    RequestPrompt { seq: u64 },
}

#[derive(Debug, Clone)]
struct PendingClosePrompt {
    seq: u64,
    requested_at: Instant,
    acked: bool,
}

#[derive(Default)]
pub struct WindowCloseGuardState {
    require_confirmation: bool,
    has_unsaved: AtomicBool,
    allow_next_close: AtomicBool,
    unresponsive_bypass: AtomicBool,
    main_close_allowed: AtomicBool,
    next_seq: AtomicU64,
    pending_prompt: Mutex<Option<PendingClosePrompt>>,
}

impl WindowCloseGuardState {
    pub fn new(require_confirmation: bool) -> Self {
        Self {
            require_confirmation,
            ..Self::default()
        }
    }

    pub fn exit_needs_prompt(&self, code: Option<i32>) -> bool {
        // Explicit exits (e.g. the hidden MCP worker) have their own shutdown protocol.
        code.is_none() && self.has_unsaved() && !self.is_main_close_allowed()
    }

    pub fn set_dirty(&self, dirty: bool) {
        self.has_unsaved.store(dirty, Ordering::SeqCst);
        if dirty {
            if self.require_confirmation {
                self.allow_next_close.store(false, Ordering::SeqCst);
            }
            self.unresponsive_bypass.store(false, Ordering::SeqCst);
            self.main_close_allowed.store(false, Ordering::SeqCst);
        }
    }

    pub fn has_unsaved(&self) -> bool {
        self.has_unsaved.load(Ordering::SeqCst)
    }

    pub fn is_main_close_allowed(&self) -> bool {
        self.main_close_allowed.load(Ordering::SeqCst)
    }

    pub fn should_skip_update_on_exit(&self) -> bool {
        self.unresponsive_bypass.load(Ordering::SeqCst)
    }

    pub fn evaluate_close_request(&self, now: Instant, store_armed: bool) -> CloseDecision {
        if self.allow_next_close.swap(false, Ordering::SeqCst) {
            if let Ok(mut pending) = self.pending_prompt.lock() {
                *pending = None;
            }
            self.main_close_allowed.store(true, Ordering::SeqCst);
            return CloseDecision::AllowClose {
                unresponsive_bypass: self.unresponsive_bypass.load(Ordering::SeqCst),
            };
        }

        if !self.has_unsaved.load(Ordering::SeqCst) {
            if let Ok(mut pending) = self.pending_prompt.lock() {
                *pending = None;
            }
            if store_armed {
                return CloseDecision::StoreCloseOnly;
            }
            self.unresponsive_bypass.store(false, Ordering::SeqCst);
            self.main_close_allowed.store(true, Ordering::SeqCst);
            return CloseDecision::AllowClose {
                unresponsive_bypass: false,
            };
        }

        let Ok(mut pending) = self.pending_prompt.lock() else {
            if self.require_confirmation {
                return CloseDecision::WaitPending { seq: 0 };
            }
            // Never trap the user on a poisoned lock.
            self.unresponsive_bypass.store(true, Ordering::SeqCst);
            self.main_close_allowed.store(true, Ordering::SeqCst);
            return CloseDecision::AllowClose {
                unresponsive_bypass: true,
            };
        };

        if let Some(existing) = pending.as_mut() {
            if existing.acked {
                return CloseDecision::FocusExisting { seq: existing.seq };
            }
            if now.saturating_duration_since(existing.requested_at)
                >= UNRESPONSIVE_REPEAT_CLICK_TIMEOUT
            {
                if self.require_confirmation {
                    existing.requested_at = now;
                    return CloseDecision::RequestPrompt { seq: existing.seq };
                }
                *pending = None;
                self.unresponsive_bypass.store(true, Ordering::SeqCst);
                self.main_close_allowed.store(true, Ordering::SeqCst);
                return CloseDecision::AllowClose {
                    unresponsive_bypass: true,
                };
            }
            return CloseDecision::WaitPending { seq: existing.seq };
        }

        let seq = self.next_seq.fetch_add(1, Ordering::SeqCst) + 1;
        *pending = Some(PendingClosePrompt {
            seq,
            requested_at: now,
            acked: false,
        });
        CloseDecision::RequestPrompt { seq }
    }

    pub fn ack_prompt(&self, seq: u64) -> bool {
        let Ok(mut pending) = self.pending_prompt.lock() else {
            return false;
        };
        if let Some(existing) = pending.as_mut() {
            if seq == 0 || existing.seq == seq {
                existing.acked = true;
                return true;
            }
        }
        false
    }

    pub fn cancel_prompt(&self, seq: u64) -> bool {
        let Ok(mut pending) = self.pending_prompt.lock() else {
            return false;
        };
        if let Some(existing) = pending.as_ref() {
            if seq == 0 || existing.seq == seq {
                *pending = None;
                return true;
            }
        }
        false
    }

    pub fn confirm_close(&self, seq: u64) -> bool {
        if let Ok(mut pending) = self.pending_prompt.lock() {
            if self.require_confirmation && !pending.as_ref().is_some_and(|p| p.seq == seq) {
                return false;
            }
            *pending = None;
        } else if self.require_confirmation {
            return false;
        }
        self.unresponsive_bypass.store(false, Ordering::SeqCst);
        self.allow_next_close.store(true, Ordering::SeqCst);
        true
    }

    pub fn on_eval_failed(&self, seq: u64) -> bool {
        if let Ok(mut pending) = self.pending_prompt.lock() {
            if pending.as_ref().is_some_and(|p| p.seq == seq) {
                *pending = None;
            }
        }
        if self.require_confirmation {
            return false;
        }
        self.unresponsive_bypass.store(true, Ordering::SeqCst);
        self.main_close_allowed.store(true, Ordering::SeqCst);
        true
    }

    pub fn on_watchdog_expired(&self, seq: u64) -> bool {
        if self.require_confirmation {
            return false;
        }
        let Ok(mut pending) = self.pending_prompt.lock() else {
            return false;
        };
        if pending.as_ref().is_some_and(|p| p.seq == seq && !p.acked) {
            *pending = None;
            self.unresponsive_bypass.store(true, Ordering::SeqCst);
            self.allow_next_close.store(true, Ordering::SeqCst);
            return true;
        }
        false
    }

    pub fn reset_on_page_reload(&self) {
        self.has_unsaved.store(false, Ordering::SeqCst);
        self.allow_next_close.store(false, Ordering::SeqCst);
        self.unresponsive_bypass.store(false, Ordering::SeqCst);
        self.main_close_allowed.store(false, Ordering::SeqCst);
        if let Ok(mut pending) = self.pending_prompt.lock() {
            *pending = None;
        }
    }
}

#[tauri::command]
pub fn set_window_close_dirty(state: State<'_, WindowCloseGuardState>, dirty: bool) {
    state.set_dirty(dirty);
}

#[tauri::command]
pub fn ack_window_close_prompt(state: State<'_, WindowCloseGuardState>, seq: u64) {
    let _ = state.ack_prompt(seq);
}

#[tauri::command]
pub fn cancel_window_close_prompt(state: State<'_, WindowCloseGuardState>, seq: u64) {
    let _ = state.cancel_prompt(seq);
}

#[tauri::command]
pub fn confirm_window_close(
    window: WebviewWindow,
    state: State<'_, WindowCloseGuardState>,
    seq: Option<u64>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the main window can confirm close.".into());
    }
    if !state.confirm_close(seq.unwrap_or(0)) {
        return Err("The close request is no longer active.".into());
    }
    if window.close().is_err() {
        let _ = window.destroy();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mac_exit_requires_consent_even_if_the_renderer_is_slow() {
        let guard = WindowCloseGuardState::new(true);
        let now = Instant::now();
        assert!(!guard.exit_needs_prompt(None));
        assert_eq!(
            guard.evaluate_close_request(now, false),
            CloseDecision::AllowClose {
                unresponsive_bypass: false
            }
        );
        guard.set_dirty(true);
        assert!(guard.exit_needs_prompt(None));
        assert!(!guard.is_main_close_allowed());
        let CloseDecision::RequestPrompt { seq } = guard.evaluate_close_request(now, false) else {
            panic!("expected prompt");
        };
        assert!(!guard.on_watchdog_expired(seq));
        assert_eq!(
            guard.evaluate_close_request(now + CLOSE_PROMPT_WATCHDOG_TIMEOUT, false),
            CloseDecision::RequestPrompt { seq }
        );
        assert!(guard.ack_prompt(seq));
        assert_eq!(
            guard.evaluate_close_request(now, false),
            CloseDecision::FocusExisting { seq }
        );
        assert!(guard.exit_needs_prompt(None));
        assert!(guard.confirm_close(seq));
        assert_eq!(
            guard.evaluate_close_request(now, false),
            CloseDecision::AllowClose {
                unresponsive_bypass: false
            }
        );
        assert!(!guard.exit_needs_prompt(None));
    }

    #[test]
    fn mac_exit_failed_dispatch_or_later_edits_do_not_allow_close() {
        let guard = WindowCloseGuardState::new(true);
        let now = Instant::now();
        let prompt = || match guard.evaluate_close_request(now, false) {
            CloseDecision::RequestPrompt { seq } => seq,
            other => panic!("expected prompt, got {other:?}"),
        };
        guard.set_dirty(true);
        let first = prompt();
        assert!(!guard.on_eval_failed(first));
        assert!(guard.exit_needs_prompt(None));
        let second = prompt();
        assert!(!guard.confirm_close(first));
        assert!(guard.confirm_close(second));
        guard.set_dirty(true);
        assert!(prompt() > second);
        guard.set_dirty(false);
        assert!(!guard.exit_needs_prompt(None));
    }

    #[test]
    fn mac_exit_does_not_accept_a_cancelled_prompt() {
        let guard = WindowCloseGuardState::new(true);
        assert!(!guard.has_unsaved());
        guard.set_dirty(true);
        let now = Instant::now();
        let CloseDecision::RequestPrompt { seq } = guard.evaluate_close_request(now, false) else {
            panic!("expected prompt");
        };
        assert!(guard.cancel_prompt(seq));
        assert!(!guard.confirm_close(seq));
        assert!(matches!(
            guard.evaluate_close_request(now, false),
            CloseDecision::RequestPrompt { .. }
        ));
        assert!(!guard.is_main_close_allowed());
    }

    #[test]
    fn clean_window_closes_immediately_without_prompt() {
        let guard = WindowCloseGuardState::default();
        let now = Instant::now();
        assert_eq!(
            guard.evaluate_close_request(now, false),
            CloseDecision::AllowClose {
                unresponsive_bypass: false
            }
        );
        assert!(guard.is_main_close_allowed());
        assert!(!guard.should_skip_update_on_exit());
    }

    #[test]
    fn clean_window_with_armed_store_update_delegates_to_store() {
        let guard = WindowCloseGuardState::default();
        let now = Instant::now();
        assert_eq!(
            guard.evaluate_close_request(now, true),
            CloseDecision::StoreCloseOnly
        );
    }

    #[test]
    fn dirty_window_prompts_every_time_after_stay_even_with_store_armed() {
        let guard = WindowCloseGuardState::default();
        guard.set_dirty(true);
        let t0 = Instant::now();

        // 1st close with Store update armed MUST show unsaved prompt first (not StoreCloseOnly).
        let d1 = guard.evaluate_close_request(t0, true);
        let seq1 = match d1 {
            CloseDecision::RequestPrompt { seq } => seq,
            other => panic!("expected RequestPrompt, got {other:?}"),
        };
        assert!(guard.ack_prompt(seq1));

        // Repeat click while dialog is open & acked focuses dialog without closing.
        assert_eq!(
            guard.evaluate_close_request(t0 + Duration::from_secs(10), true),
            CloseDecision::FocusExisting { seq: seq1 }
        );
        // Watchdog does NOT fire after ack.
        assert!(!guard.on_watchdog_expired(seq1));

        // User clicks Stay -> cancel prompt -> 2nd and 3rd close ask again!
        assert!(guard.cancel_prompt(seq1));
        let d2 = guard.evaluate_close_request(t0 + Duration::from_secs(12), true);
        let seq2 = match d2 {
            CloseDecision::RequestPrompt { seq } => seq,
            other => panic!("expected 2nd RequestPrompt, got {other:?}"),
        };
        assert!(seq2 > seq1);
        assert!(guard.ack_prompt(seq2));
        assert!(guard.cancel_prompt(seq2));

        let d3 = guard.evaluate_close_request(t0 + Duration::from_secs(15), false);
        assert!(matches!(d3, CloseDecision::RequestPrompt { seq } if seq > seq2));
    }

    #[test]
    fn confirm_close_allows_exactly_one_close_without_skipping_exit_update() {
        let guard = WindowCloseGuardState::default();
        guard.set_dirty(true);
        let t0 = Instant::now();

        let seq = match guard.evaluate_close_request(t0, false) {
            CloseDecision::RequestPrompt { seq } => seq,
            other => panic!("expected RequestPrompt, got {other:?}"),
        };
        assert!(guard.ack_prompt(seq));
        guard.confirm_close(seq);

        assert_eq!(
            guard.evaluate_close_request(t0 + Duration::from_millis(50), true),
            CloseDecision::AllowClose {
                unresponsive_bypass: false
            }
        );
        assert!(!guard.should_skip_update_on_exit());
    }

    #[test]
    fn frozen_page_watchdog_unblocks_close_and_skips_exit_update() {
        let guard = WindowCloseGuardState::default();
        guard.set_dirty(true);
        let t0 = Instant::now();

        let seq = match guard.evaluate_close_request(t0, false) {
            CloseDecision::RequestPrompt { seq } => seq,
            other => panic!("expected RequestPrompt, got {other:?}"),
        };

        // Page never calls ack_prompt -> watchdog fires.
        assert!(guard.on_watchdog_expired(seq));
        assert!(guard.should_skip_update_on_exit());
        assert_eq!(
            guard.evaluate_close_request(t0 + CLOSE_PROMPT_WATCHDOG_TIMEOUT, false),
            CloseDecision::AllowClose {
                unresponsive_bypass: true
            }
        );
    }

    #[test]
    fn repeat_close_on_unresponsive_page_after_timeout_closes_immediately() {
        let guard = WindowCloseGuardState::default();
        guard.set_dirty(true);
        let t0 = Instant::now();

        let seq = match guard.evaluate_close_request(t0, false) {
            CloseDecision::RequestPrompt { seq } => seq,
            other => panic!("expected RequestPrompt, got {other:?}"),
        };

        // Rapid double click (< 1500 ms) waits for the pending prompt.
        assert_eq!(
            guard.evaluate_close_request(t0 + Duration::from_millis(200), false),
            CloseDecision::WaitPending { seq }
        );

        // Repeat click after >= 1500 ms without ack lets the user close immediately.
        assert_eq!(
            guard.evaluate_close_request(t0 + UNRESPONSIVE_REPEAT_CLICK_TIMEOUT, false),
            CloseDecision::AllowClose {
                unresponsive_bypass: true
            }
        );
        assert!(guard.should_skip_update_on_exit());
    }

    #[test]
    fn eval_failure_does_not_trap_user_and_skips_exit_update() {
        let guard = WindowCloseGuardState::default();
        guard.set_dirty(true);
        let t0 = Instant::now();

        let seq = match guard.evaluate_close_request(t0, false) {
            CloseDecision::RequestPrompt { seq } => seq,
            other => panic!("expected RequestPrompt, got {other:?}"),
        };
        guard.on_eval_failed(seq);
        assert!(guard.should_skip_update_on_exit());
        assert!(guard.is_main_close_allowed());
    }

    #[test]
    fn page_reload_resets_stale_dirty_and_pending_prompt() {
        let guard = WindowCloseGuardState::default();
        guard.set_dirty(true);
        let t0 = Instant::now();
        assert!(matches!(
            guard.evaluate_close_request(t0, false),
            CloseDecision::RequestPrompt { .. }
        ));
        guard.reset_on_page_reload();
        assert!(!guard.has_unsaved());
        assert_eq!(
            guard.evaluate_close_request(t0 + Duration::from_millis(10), false),
            CloseDecision::AllowClose {
                unresponsive_bypass: false
            }
        );
    }
}
