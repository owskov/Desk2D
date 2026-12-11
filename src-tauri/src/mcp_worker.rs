// Desk2D AI-agent worker window (GPL-3.0-or-later).
//
// Tauri side of `desk2d.exe --mcp-worker`: hands JSON-RPC lines from stdin to the drawing engine in the
// window, writes its answers to stdout, and gives the engine guarded file access. See `mcp.rs`.

use crate::mcp::{self, AgentDirListing, AgentFileRead, AgentFileWrite, McpCliOptions};
use serde::Serialize;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

pub struct McpWorkerState {
    /// True only when this process was started as `--mcp-worker`.
    pub worker: bool,
    pub opts: McpCliOptions,
    rx: Arc<Mutex<Option<Receiver<String>>>>,
    out: Mutex<std::io::Stdout>,
    /// False once the AI app that started us has gone away.
    connected: AtomicBool,
}

impl McpWorkerState {
    pub fn inactive() -> Self {
        Self {
            worker: false,
            opts: McpCliOptions::default(),
            rx: Arc::new(Mutex::new(None)),
            out: Mutex::new(std::io::stdout()),
            connected: AtomicBool::new(false),
        }
    }

    /// Worker state plus the sender the stdin pump feeds.
    pub fn worker(opts: McpCliOptions) -> (Self, SyncSender<String>) {
        let (tx, rx) = std::sync::mpsc::sync_channel::<String>(256);
        (
            Self {
                worker: true,
                opts,
                rx: Arc::new(Mutex::new(Some(rx))),
                out: Mutex::new(std::io::stdout()),
                connected: AtomicBool::new(true),
            },
            tx,
        )
    }
}

/// Read JSON-RPC lines from stdin on a background thread. When the AI app closes the pipe, a hidden
/// (silent) worker exits; a visible window stays open as a normal Desk2D window so nothing the user
/// sees is ever closed under them.
pub fn start_stdin_pump(app: AppHandle, tx: SyncSender<String>) {
    std::thread::spawn(move || {
        let stdin = std::io::stdin();
        let mut reader = stdin.lock();
        while let Ok(Some(line)) = mcp::read_bounded_line(&mut reader) {
            if line.trim().is_empty() {
                continue;
            }
            if tx.send(line).is_err() {
                break;
            }
        }
        drop(tx);
        if let Some(state) = app.try_state::<McpWorkerState>() {
            state.connected.store(false, Ordering::SeqCst);
        }
        let visible = app
            .get_webview_window("main")
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        if !visible {
            app.exit(0);
            return;
        }
        // Tell the front that this window is on purpose still here, so it is not closed as "stuck".
        if let Some(state) = app.try_state::<McpWorkerState>() {
            if let Ok(mut out) = state.out.lock() {
                let line = format!("{{\"jsonrpc\":\"2.0\",\"method\":\"{}\"}}\n", mcp::WINDOW_STAYS_OPEN_METHOD);
                let _ = out.write_all(line.as_bytes()).and_then(|_| out.flush());
            }
        }
    });
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpHostInfo {
    /// The web bundle in this executable contains the agent engine.
    pub supported: bool,
    /// This window was started by an AI app (`--mcp-worker`).
    pub worker: bool,
    pub connected: bool,
    pub silent: bool,
    pub read_only: bool,
    pub exe_path: String,
    pub is_store_package: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    pub version: String,
}

#[tauri::command]
pub fn mcp_host_info(state: State<'_, McpWorkerState>) -> McpHostInfo {
    McpHostInfo {
        supported: mcp::mcp_compiled(),
        worker: state.worker,
        connected: state.worker && state.connected.load(Ordering::SeqCst),
        silent: state.opts.silent,
        read_only: state.opts.read_only,
        exe_path: std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
        is_store_package: crate::is_running_as_msix_package(),
        workspace: state.opts.workspace.as_ref().map(|p| p.to_string_lossy().into_owned()),
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

/// Long-poll for the next JSON-RPC line. `Ok(None)` after 20 s without work (the window asks again);
/// an error once the AI app has disconnected.
#[tauri::command]
pub async fn mcp_next_request(state: State<'_, McpWorkerState>) -> Result<Option<String>, String> {
    if !state.worker {
        return Err("Not an AI-agent window.".to_string());
    }
    let rx = state.rx.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = rx.lock().map_err(|_| "Agent channel is unavailable.".to_string())?;
        let Some(receiver) = guard.as_ref() else {
            return Err("Agent channel is closed.".to_string());
        };
        match receiver.recv_timeout(Duration::from_secs(20)) {
            Ok(line) => Ok(Some(line)),
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => Err("The AI app disconnected.".to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn mcp_send(state: State<'_, McpWorkerState>, line: String) -> Result<(), String> {
    if !state.worker {
        return Err("Not an AI-agent window.".to_string());
    }
    if line.contains('\n') || line.contains('\r') {
        return Err("A JSON-RPC message must be a single line.".to_string());
    }
    let mut out = state.out.lock().map_err(|_| "Output is unavailable.".to_string())?;
    out.write_all(line.as_bytes())
        .and_then(|_| out.write_all(b"\n"))
        .and_then(|_| out.flush())
        .map_err(|e| format!("The AI app is no longer listening: {e}"))
}

/// Show or hide the agent window ("watch along" versus silent mode). Returns the new visibility.
#[tauri::command]
pub fn mcp_set_window_visible(app: AppHandle, state: State<'_, McpWorkerState>, visible: bool) -> Result<bool, String> {
    if !state.worker {
        return Err("Not an AI-agent window.".to_string());
    }
    let win = app.get_webview_window("main").ok_or_else(|| "Desk2D window is not available.".to_string())?;
    if visible {
        win.show().map_err(|e| e.to_string())?;
        let _ = win.unminimize();
        let _ = win.set_focus();
    } else {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(win.is_visible().unwrap_or(visible))
}

#[tauri::command]
pub fn mcp_is_window_visible(app: AppHandle) -> bool {
    app.get_webview_window("main").and_then(|w| w.is_visible().ok()).unwrap_or(false)
}

#[tauri::command(async)]
pub fn mcp_read_file(state: State<'_, McpWorkerState>, path: String) -> Result<AgentFileRead, String> {
    if !state.worker {
        return Err("Not an AI-agent window.".to_string());
    }
    mcp::agent_read_file(&path, &state.opts)
}

#[tauri::command(async)]
pub fn mcp_write_file(
    state: State<'_, McpWorkerState>,
    path: String,
    base64: String,
    overwrite: bool,
) -> Result<AgentFileWrite, String> {
    if !state.worker {
        return Err("Not an AI-agent window.".to_string());
    }
    let bytes = crate::decode_base64_strict(&base64, crate::MAX_EXPORT_FILE_BYTES)?;
    mcp::agent_write_file(&path, &bytes, overwrite, &state.opts, crate::write_file_safe)
}

#[tauri::command(async)]
pub fn mcp_list_dir(state: State<'_, McpWorkerState>, path: String, recursive: bool) -> Result<AgentDirListing, String> {
    if !state.worker {
        return Err("Not an AI-agent window.".to_string());
    }
    mcp::agent_list_dir(&path, recursive, &state.opts)
}
