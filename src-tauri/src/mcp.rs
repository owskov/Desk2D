// Desk2D local AI-agent integration (Model Context Protocol) — GPL-3.0-or-later.
//
// One executable, two extra roles (no Node.js, no network port, no token):
//
//   desk2d.exe --mcp          "front": a tiny stdio JSON-RPC process that an AI app (T3 Code, Claude Code,
//                              Antigravity, Cursor, Codex, ...) starts as an MCP server. It answers the
//                              handshake and the tool list itself and starts NO window.
//   desk2d.exe --mcp-worker   "worker": a normal Desk2D window started by the front on the first real tool
//                              call. The drawing engine in the window executes the tools, so the user can
//                              watch the agent work. With --silent the window stays hidden.
//
// The front and the worker talk over the worker's stdin/stdout pipes (one JSON message per line).

use serde::Serialize;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Tool list, prompts and handshake text, generated from the TypeScript tool definitions
/// (`npm run build:mcp-manifest`; `src/libs/agent/mcpManifest.test.ts` fails when it is stale).
pub const MCP_MANIFEST_JSON: &str = include_str!("../mcp-manifest.json");

/// True when the web bundle inside this executable was built with the agent engine
/// (`VITE_ENABLE_MCP=true` or `VITE_ENABLE_AI=true`). Clean v1 builds answer every call with a clear error.
pub fn mcp_compiled() -> bool {
    matches!(option_env!("VITE_ENABLE_MCP"), Some("true")) || matches!(option_env!("VITE_ENABLE_AI"), Some("true"))
}

/// Longest accepted JSON-RPC line (64 MiB): inline drawings can be large, runaway input must not exhaust memory.
const MAX_LINE_BYTES: usize = 64 * 1024 * 1024;
/// Largest file the agent may read (64 MiB) or write (128 MiB).
const MAX_AGENT_READ_BYTES: u64 = 64 * 1024 * 1024;
const MAX_AGENT_WRITE_BYTES: usize = 128 * 1024 * 1024;
const MAX_LIST_ENTRIES: usize = 5000;
const MAX_LIST_DEPTH: usize = 8;
/// How many unreadable folders a listing names (it is incomplete from the first one).
const MAX_UNREADABLE_NOTED: usize = 20;

const READ_EXTENSIONS: &[&str] = &[
    "f2d", "dwt", "dxf", "dwg", "pdf", "svg", "ai", "png", "jpg", "jpeg", "webp", "bmp", "gif", "scr", "lsp",
    "txt", "csv", "json",
];
/// Drawings, exports and reports. Not `.json`: AI apps and other programs keep their settings in JSON
/// files, and an agent that works without a question before every step must not be able to replace those.
const WRITE_EXTENSIONS: &[&str] = &["f2d", "dxf", "dwg", "pdf", "svg", "png", "csv", "txt"];

#[derive(Clone, Debug, Default, PartialEq)]
pub struct McpCliOptions {
    /// Start the worker window hidden ("silent mode").
    pub silent: bool,
    /// Optional folder the agent is limited to. Without it, absolute paths anywhere are allowed.
    pub workspace: Option<PathBuf>,
    /// Forbid every disk write.
    pub read_only: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum McpCliMode {
    None,
    Front(McpCliOptions),
    Worker(McpCliOptions),
}

/// Parse the command line (without the program name). Only `--mcp` / `--mcp-worker` switch a mode on;
/// every other argument keeps its normal meaning (e.g. a drawing path to open).
pub fn parse_mcp_cli<I, S>(args: I) -> McpCliMode
where
    I: IntoIterator<Item = S>,
    S: Into<std::ffi::OsString>,
{
    let args: Vec<std::ffi::OsString> = args.into_iter().map(Into::into).collect();
    let mut front = false;
    let mut worker = false;
    let mut opts = McpCliOptions::default();
    let mut i = 0;
    while i < args.len() {
        match args[i].to_string_lossy().as_ref() {
            "--mcp" => front = true,
            "--mcp-worker" => worker = true,
            "--silent" | "--mcp-silent" => opts.silent = true,
            "--read-only" => opts.read_only = true,
            "--workspace" => {
                if let Some(dir) = args.get(i + 1) {
                    if !dir.to_string_lossy().starts_with("--") {
                        opts.workspace = Some(PathBuf::from(dir));
                        i += 1;
                    }
                }
            }
            _ => {}
        }
        i += 1;
    }
    if worker {
        McpCliMode::Worker(opts)
    } else if front {
        McpCliMode::Front(opts)
    } else {
        McpCliMode::None
    }
}

// ---------------------------------------------------------------------------------------------
// Front: stdio JSON-RPC proxy
// ---------------------------------------------------------------------------------------------

#[derive(Debug, PartialEq)]
pub enum LocalOutcome {
    /// Answer directly, the worker is not needed.
    Reply(Value),
    /// A notification: nothing is sent back and nothing is forwarded.
    NoReply,
    /// A notification the window acts on (the AI app gave up on a request): passed on when a window
    /// runs, never answered, and never a reason to start a window.
    NotifyIfRunning,
    /// Needs the drawing engine: forward to the worker (starting it if necessary).
    Forward,
    /// Forward when a worker already runs; otherwise answer with this (never start a window for it).
    ForwardIfRunning(Value),
}

/// The AI app's "I no longer wait for request N" (it timed out or the user stopped it).
const CANCELLED_METHOD: &str = "notifications/cancelled";

fn rpc_ok(id: &Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn rpc_err(id: &Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

const NOT_COMPILED_MESSAGE: &str =
    "This Desk2D build does not include AI agent (MCP) support. Install a Desk2D version with AI agent support from https://desk2d.com.";

/// Decide what the front does with one incoming JSON-RPC message.
pub fn front_local_outcome(msg: &Value, manifest: &Value, compiled: bool) -> LocalOutcome {
    if msg.is_array() {
        return LocalOutcome::Forward;
    }
    let Some(obj) = msg.as_object() else {
        return LocalOutcome::Reply(rpc_err(&Value::Null, -32600, "Invalid JSON-RPC request object."));
    };
    let id = obj.get("id").cloned();
    let method = obj.get("method").and_then(Value::as_str).unwrap_or("");
    if method.is_empty() {
        // A response from the client (e.g. to a server request we never send) or garbage: ignore quietly.
        return match id {
            Some(id) if obj.get("result").is_none() && obj.get("error").is_none() => {
                LocalOutcome::Reply(rpc_err(&id, -32600, "Missing JSON-RPC method."))
            }
            _ => LocalOutcome::NoReply,
        };
    }
    let Some(id) = id else {
        return if method == CANCELLED_METHOD { LocalOutcome::NotifyIfRunning } else { LocalOutcome::NoReply };
    };
    if method.starts_with("notifications/") {
        return LocalOutcome::Reply(rpc_err(&id, -32601, "Notifications must not include a request id."));
    }
    match method {
        "initialize" => {
            let requested = obj
                .get("params")
                .and_then(|p| p.get("protocolVersion"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let supported = manifest.get("protocolVersions").and_then(Value::as_array);
            let is_supported = supported
                .map(|list| list.iter().any(|v| v.as_str() == Some(requested)))
                .unwrap_or(false);
            // An unknown version is answered with the newest one this server speaks (dates sort as text).
            let newest = supported.and_then(|list| list.iter().filter_map(Value::as_str).max());
            let version = if is_supported {
                requested.to_string()
            } else {
                newest.or_else(|| manifest.get("defaultProtocolVersion").and_then(Value::as_str)).unwrap_or("2025-03-26").to_string()
            };
            LocalOutcome::Reply(rpc_ok(
                &id,
                json!({
                    "protocolVersion": version,
                    // The manifest carries a placeholder version; the app reports its own.
                    "serverInfo": { "name": "desk2d", "version": env!("CARGO_PKG_VERSION") },
                    "capabilities": manifest.get("capabilities").cloned().unwrap_or_else(|| json!({ "tools": { "listChanged": false } })),
                    "instructions": if compiled {
                        manifest.get("instructions").cloned().unwrap_or(Value::Null)
                    } else {
                        Value::String(NOT_COMPILED_MESSAGE.to_string())
                    },
                }),
            ))
        }
        "ping" => LocalOutcome::Reply(rpc_ok(&id, json!({}))),
        "tools/list" => LocalOutcome::Reply(rpc_ok(
            &id,
            json!({ "tools": if compiled { manifest.get("tools").cloned().unwrap_or_else(|| json!([])) } else { json!([]) } }),
        )),
        "prompts/list" => LocalOutcome::Reply(rpc_ok(
            &id,
            json!({ "prompts": if compiled { manifest.get("prompts").cloned().unwrap_or_else(|| json!([])) } else { json!([]) } }),
        )),
        "resources/templates/list" => LocalOutcome::Reply(rpc_ok(&id, json!({ "resourceTemplates": [] }))),
        _ if !compiled => LocalOutcome::Reply(rpc_err(&id, -32601, NOT_COMPILED_MESSAGE)),
        "resources/list" => LocalOutcome::ForwardIfRunning(rpc_ok(&id, json!({ "resources": [] }))),
        // The only requests that need the drawing engine, and so a window.
        "tools/call" | "resources/read" | "prompts/get" => LocalOutcome::Forward,
        // A method the engine does not know either is answered here. AI apps probe with new methods when they
        // start (Codex sends "server/discover" before "initialize"); that must never open a Desk2D window.
        _ => LocalOutcome::Reply(rpc_err(&id, -32601, &format!("Method not found: \"{method}\"."))),
    }
}

/// Request ids inside one message (single request or batch) that expect an answer.
fn collect_request_ids(msg: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    let mut push = |v: &Value| {
        if let Some(obj) = v.as_object() {
            if obj.get("method").is_some() {
                if let Some(id) = obj.get("id") {
                    out.push(id.clone());
                }
            }
        }
    };
    match msg {
        Value::Array(items) => items.iter().for_each(&mut push),
        other => push(other),
    }
    out
}

/// Ids answered by one worker output line (single response or batch).
fn collect_response_ids(msg: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    let mut push = |v: &Value| {
        if let Some(obj) = v.as_object() {
            if obj.get("method").is_none() {
                if let Some(id) = obj.get("id") {
                    out.push(id.clone());
                }
            }
        }
    };
    match msg {
        Value::Array(items) => items.iter().for_each(&mut push),
        other => push(other),
    }
    out
}

type SharedOut = Arc<Mutex<std::io::Stdout>>;

fn write_line(out: &SharedOut, line: &str) {
    if let Ok(mut guard) = out.lock() {
        let _ = guard.write_all(line.as_bytes());
        let _ = guard.write_all(b"\n");
        let _ = guard.flush();
    }
}

fn write_value(out: &SharedOut, value: &Value) {
    if let Ok(text) = serde_json::to_string(value) {
        write_line(out, &text);
    }
}

struct FrontWorker {
    child: Child,
    stdin: ChildStdin,
    alive: Arc<AtomicBool>,
    /// The window said it stays open as a normal Desk2D window after the AI app went away.
    stays: Arc<AtomicBool>,
    /// The requests this window still owes an answer.
    waiting: Arc<WaitingCalls>,
}

/// The requests ONE window still owes an answer. Every window has its own list, so a window that
/// dies can only fail its own calls, never those a window started after it is working on. Once the
/// list is closed (the window is gone and its calls were failed) nothing can be added: the caller
/// then knows the request never reached a live window.
pub(crate) struct WaitingCalls {
    ids: Mutex<Option<Vec<Value>>>,
}

impl WaitingCalls {
    pub(crate) fn new() -> Self {
        WaitingCalls { ids: Mutex::new(Some(Vec::new())) }
    }

    /// False when the window is already gone: nothing was added.
    pub(crate) fn add(&self, ids: &[Value]) -> bool {
        match self.ids.lock() {
            Ok(mut guard) => match guard.as_mut() {
                Some(list) => {
                    list.extend(ids.iter().cloned());
                    true
                }
                None => false,
            },
            Err(_) => false,
        }
    }

    /// Answered, cancelled or failed: these ids no longer wait.
    pub(crate) fn forget(&self, ids: &[Value]) {
        if let Ok(mut guard) = self.ids.lock() {
            if let Some(list) = guard.as_mut() {
                list.retain(|id| !ids.contains(id));
            }
        }
    }

    /// The window is gone: hand out what still waited and take nothing more.
    pub(crate) fn close(&self) -> Vec<Value> {
        self.ids.lock().ok().and_then(|mut guard| guard.take()).unwrap_or_default()
    }
}

/// What the window writes when the AI app is gone and the user can see it: it stays open, so nothing
/// the user sees is closed under them. A hidden window exits instead.
pub(crate) const WINDOW_STAYS_OPEN_METHOD: &str = "desk2d/windowStaysOpen";
/// How long the front waits for the window to exit or to say that it stays, before it is treated as stuck.
const WORKER_RELEASE_WAIT: Duration = Duration::from_secs(10);

/// True for the window's private "I stay open" line, which is never passed on to the AI app.
pub(crate) fn is_window_stays_open(message: &Value) -> bool {
    message.get("method").and_then(Value::as_str) == Some(WINDOW_STAYS_OPEN_METHOD)
}

/// The window's private "I am up and take requests" line. Without it, a window that is closed (or
/// crashes) during its very first request would look like one that never opened, and the AI app
/// would be told about a sandbox instead of being asked to call again.
pub(crate) const WINDOW_READY_METHOD: &str = "desk2d/windowReady";

/// True for the window's private "I am up" line, which is never passed on to the AI app.
pub(crate) fn is_window_ready(message: &Value) -> bool {
    message.get("method").and_then(Value::as_str) == Some(WINDOW_READY_METHOD)
}

// A paired session stays on this connection, even if its window goes away.
struct PairedWindow {
    socket: std::net::TcpStream,
    waiting: Arc<WaitingCalls>,
}

impl PairedWindow {
    fn connect(code: &str, opts: &McpCliOptions, out: SharedOut) -> Result<Self, &'static str> {
        let error = "Pairing failed. Open the AI panel and request a new code.";
        let (port, key) = code.trim().split_once(':').ok_or(error)?;
        let port = port.parse::<u16>().map_err(|_| error)?;
        if port < 1024 || key.len() != 32 || !key.bytes().all(|v| v.is_ascii_hexdigit()) {
            return Err(error);
        }
        let mut socket = std::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).map_err(|_| error)?;
        socket
            .set_read_timeout(Some(std::time::Duration::from_secs(8)))
            .map_err(|_| error)?;
        socket
            .set_write_timeout(Some(std::time::Duration::from_secs(10)))
            .map_err(|_| error)?;
        let hello = json!({"key":key, "readOnly":opts.read_only, "workspace":opts.workspace});
        writeln!(socket, "{hello}").map_err(|_| error)?;
        let mut reader = std::io::BufReader::new(socket.try_clone().map_err(|_| error)?);
        if read_bounded_line(&mut reader).ok().flatten().as_deref().map(str::trim) != Some("ok") {
            return Err(error);
        }
        // On Windows a cloned socket can retain its original timeout. The reader,
        // not the writer, may be idle for minutes while the model thinks.
        reader.get_ref().set_read_timeout(None).map_err(|_| error)?;
        let waiting = Arc::new(WaitingCalls::new());
        let replies = waiting.clone();
        std::thread::spawn(move || {
            while let Ok(Some(line)) = read_bounded_line(&mut reader) {
                let Ok(response) = serde_json::from_str::<Value>(&line) else {
                    break;
                };
                let ids = collect_response_ids(&response);
                if ids.is_empty() {
                    break;
                }
                replies.forget(&ids);
                write_line(&out, line.trim());
            }
            for id in replies.close() {
                write_value(
                    &out,
                    &rpc_err(
                        &id,
                        -32000,
                        "The paired drawing disconnected. No other drawing will be used.",
                    ),
                );
            }
        });
        Ok(Self { socket, waiting })
    }

    fn forward(&mut self, line: &str, msg: &Value, out: &SharedOut) {
        let ids = collect_request_ids(msg);
        if msg["method"] == CANCELLED_METHOD {
            self.waiting.forget(&[msg["params"]["requestId"].clone()]);
        }
        if !self.waiting.add(&ids) {
            for id in ids {
                write_value(out, &rpc_err(&id, -32000, "The paired drawing is no longer available."));
            }
        } else if writeln!(self.socket, "{line}").is_err() {
            let _ = self.socket.shutdown(std::net::Shutdown::Both);
            for id in still_waiting(&self.waiting, &ids) {
                write_value(out, &rpc_err(&id, -32000, "The paired drawing is no longer available."));
            }
        }
    }
}

impl Drop for PairedWindow {
    fn drop(&mut self) {
        let _ = self.socket.shutdown(std::net::Shutdown::Both);
    }
}

struct Front {
    opts: McpCliOptions,
    manifest: Value,
    out: SharedOut,
    worker: Option<FrontWorker>,
    paired: Option<PairedWindow>,
    require_pair: bool,
    pairing_failed: bool,
}

const WORKER_GONE_MESSAGE: &str =
    "The Desk2D window was closed before the request finished. Call the tool again to open a new Desk2D window.";

/// The window never came up. Seen when an agent runs `desk2d.exe --mcp` from a sandboxed shell
/// (another Windows account without a desktop or a writable profile) instead of letting the AI app start it.
const WORKER_START_FAILED_MESSAGE: &str = "Desk2D could not open its window, so no Desk2D tool can run. This happens when desk2d.exe is started inside a sandbox or as another Windows user, for example from an AI app's own shell tool. Do not start desk2d.exe yourself and do not retry. Desk2D has to be added to the AI app's MCP settings so that the app itself starts it; the user then starts a new chat. Tell the user exactly this.";

/// A worker that exits this soon without ever answering never got its window up.
const WORKER_START_GRACE_SECS: u64 = 30;
const WORKER_STDERR_TAIL_BYTES: usize = 4096;

/// The one useful line of a failed worker start (the panic text), without the source-location lines around it.
pub(crate) fn worker_failure_detail(stderr: &str) -> Option<String> {
    stderr
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("thread ") && !l.starts_with("note:"))
        .last()
        .map(|l| l.chars().take(300).collect())
}

/// What to tell the AI app when the worker is gone: a failed start needs different advice than a closed window.
pub(crate) fn worker_gone_message(answered: bool, lived_secs: u64, stderr: &str) -> String {
    if answered || lived_secs >= WORKER_START_GRACE_SECS {
        return WORKER_GONE_MESSAGE.to_string();
    }
    match worker_failure_detail(stderr) {
        Some(detail) => format!("{WORKER_START_FAILED_MESSAGE} Details: {detail}"),
        None => WORKER_START_FAILED_MESSAGE.to_string(),
    }
}

/// Of `ids`, those the window's list still holds; they are taken off it, so only the caller answers them.
fn still_waiting(waiting: &WaitingCalls, ids: &[Value]) -> Vec<Value> {
    let Ok(mut guard) = waiting.ids.lock() else { return Vec::new() };
    let Some(list) = guard.as_mut() else { return Vec::new() };
    let ours: Vec<Value> = ids.iter().filter(|id| list.contains(id)).cloned().collect();
    list.retain(|id| !ours.contains(id));
    ours
}

impl Front {
    fn worker_alive(&self) -> bool {
        self.worker.as_ref().map(|w| w.alive.load(Ordering::SeqCst)).unwrap_or(false)
    }

    fn reap_worker(&mut self) {
        if let Some(mut w) = self.worker.take() {
            drop(w.stdin);
            let _ = w.child.kill();
            let _ = w.child.wait();
        }
    }

    /// The AI app went away. Closing the window's input lets it decide: a hidden window exits, a visible
    /// one says that it stays open and is left alone. A window that does neither in time is stuck and is closed.
    fn release_worker(&mut self) {
        let Some(mut w) = self.worker.take() else { return };
        drop(w.stdin);
        let deadline = Instant::now() + WORKER_RELEASE_WAIT;
        while Instant::now() < deadline {
            if w.stays.load(Ordering::SeqCst) {
                return;
            }
            match w.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => std::thread::sleep(Duration::from_millis(40)),
                Err(_) => break,
            }
        }
        let _ = w.child.kill();
        let _ = w.child.wait();
    }

    fn ensure_worker(&mut self) -> Result<(), String> {
        if self.worker_alive() {
            return Ok(());
        }
        self.reap_worker();
        let exe = std::env::current_exe().map_err(|e| format!("Cannot locate the Desk2D executable: {e}"))?;
        let mut cmd = Command::new(exe);
        cmd.arg("--mcp-worker");
        if self.opts.silent {
            cmd.arg("--silent");
        }
        if self.opts.read_only {
            cmd.arg("--read-only");
        }
        if let Some(ws) = &self.opts.workspace {
            cmd.arg("--workspace").arg(ws);
        }
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let started = Instant::now();
        let mut child = cmd.spawn().map_err(|e| format!("Cannot start the Desk2D window: {e}"))?;
        let stdin = child.stdin.take().ok_or_else(|| "Cannot open the Desk2D window input pipe.".to_string())?;
        let stdout = child.stdout.take().ok_or_else(|| "Cannot open the Desk2D window output pipe.".to_string())?;
        let alive = Arc::new(AtomicBool::new(true));

        // Keep the tail of the worker's stderr: it is the only place a failed start explains itself.
        let stderr_tail: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
        if let Some(mut stderr) = child.stderr.take() {
            let tail = stderr_tail.clone();
            std::thread::spawn(move || {
                let mut chunk = [0u8; 1024];
                loop {
                    match stderr.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if let Ok(mut t) = tail.lock() {
                                t.extend_from_slice(&chunk[..n]);
                                if t.len() > WORKER_STDERR_TAIL_BYTES {
                                    let cut = t.len() - WORKER_STDERR_TAIL_BYTES;
                                    t.drain(..cut);
                                }
                            }
                        }
                    }
                }
            });
        }

        let out = self.out.clone();
        let waiting = Arc::new(WaitingCalls::new());
        let pending = waiting.clone();
        let alive_flag = alive.clone();
        let stays = Arc::new(AtomicBool::new(false));
        let stays_flag = stays.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut answered = false;
            loop {
                match read_bounded_line(&mut reader) {
                    Ok(Some(line)) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        answered = true;
                        if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
                            if is_window_stays_open(&v) {
                                stays_flag.store(true, Ordering::SeqCst);
                                continue;
                            }
                            if is_window_ready(&v) {
                                // Counted above as "the window came up"; nothing for the AI app.
                                continue;
                            }
                            let done = collect_response_ids(&v);
                            if !done.is_empty() {
                                pending.forget(&done);
                            }
                        }
                        write_line(&out, trimmed);
                    }
                    Ok(None) | Err(_) => break,
                }
            }
            alive_flag.store(false, Ordering::SeqCst);
            let lived_secs = started.elapsed().as_secs();
            if !answered {
                // Let the stderr reader pick up the last words of a worker that died while starting.
                std::thread::sleep(Duration::from_millis(150));
            }
            let stderr_text = stderr_tail.lock().map(|t| String::from_utf8_lossy(&t).into_owned()).unwrap_or_default();
            let message = worker_gone_message(answered, lived_secs, &stderr_text);
            // Only this window's own calls: a window started meanwhile keeps its list.
            for id in pending.close() {
                write_value(&out, &rpc_err(&id, -32000, &message));
            }
        });

        self.worker = Some(FrontWorker { child, stdin, alive, stays, waiting });
        Ok(())
    }

    fn fail_ids(&self, ids: &[Value], message: &str) {
        for id in ids {
            write_value(&self.out, &rpc_err(id, -32000, message));
        }
    }

    fn forward(&mut self, raw: &str, msg: &Value) {
        let ids = collect_request_ids(msg);
        // The window can close between "is it alive?" and handing it the request; one fresh window is tried then.
        for _attempt in 0..2 {
            if let Err(err) = self.ensure_worker() {
                self.fail_ids(&ids, &err);
                return;
            }
            let Some(w) = self.worker.as_mut() else { continue };
            if !w.waiting.add(&ids) {
                // That window just went away and has already failed the calls it had: ours was not among them.
                self.reap_worker();
                continue;
            }
            let sent = w.stdin.write_all(raw.as_bytes()).and_then(|_| w.stdin.write_all(b"\n")).and_then(|_| w.stdin.flush()).is_ok();
            if !sent {
                // Still on the list: we fail the call here. Already taken off it: the window's own
                // clean-up has answered, and a second answer must not follow.
                let still_ours = still_waiting(&w.waiting, &ids);
                self.reap_worker();
                self.fail_ids(&still_ours, WORKER_GONE_MESSAGE);
            }
            return;
        }
        self.fail_ids(&ids, WORKER_GONE_MESSAGE);
    }

    fn handle_line(&mut self, raw: &str) {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return;
        }
        let msg: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => {
                write_value(&self.out, &rpc_err(&Value::Null, -32700, &format!("JSON parse error: {err}")));
                return;
            }
        };
        let attaching = |item: &Value| item["method"] == "tools/call" && item["params"]["name"] == "cad_attach_window";
        if mcp_compiled() && msg.as_array().is_some_and(|batch| batch.iter().any(attaching)) {
            self.require_pair = true;
            self.pairing_failed = true;
            self.fail_ids(
                &collect_request_ids(&msg),
                "Send cad_attach_window by itself before other drawing calls.",
            );
            return;
        }
        if mcp_compiled() && attaching(&msg) {
            if msg.get("id").is_none() {
                return;
            }
            let code = msg["params"]["arguments"]["code"].as_str().unwrap_or("");
            let id = &msg["id"];
            self.require_pair = true;
            let busy = self.worker.as_ref().is_some_and(|worker| {
                worker
                    .waiting
                    .ids
                    .lock()
                    .unwrap()
                    .as_ref()
                    .is_some_and(|ids| !ids.is_empty())
            });
            let live = self
                .paired
                .as_ref()
                .is_some_and(|link| link.waiting.ids.lock().unwrap().is_some());
            let result = if live || busy {
                Err("Stop the previous share or wait for the pending operation before pairing.")
            } else {
                PairedWindow::connect(code, &self.opts, self.out.clone()).map(|link| {
                    self.release_worker();
                    self.paired = Some(link);
                })
            };
            self.pairing_failed = result.is_err();
            let summary = result
                .as_ref()
                .err()
                .copied()
                .unwrap_or("Paired. Call cad_get_ui_context to check the selected drawing.");
            let text = json!({"ok":result.is_ok(),"summary":summary}).to_string();
            write_value(
                &self.out,
                &rpc_ok(
                    id,
                    json!({"content":[{"type":"text","text":text}],"isError":result.is_err()}),
                ),
            );
            return;
        }
        let action = front_local_outcome(&msg, &self.manifest, mcp_compiled());
        if self.require_pair
            && matches!(
                action,
                LocalOutcome::Forward | LocalOutcome::NotifyIfRunning | LocalOutcome::ForwardIfRunning(_)
            )
        {
            if let Some(link) = self.paired.as_mut().filter(|_| !self.pairing_failed) {
                link.forward(trimmed, &msg, &self.out);
            } else {
                self.fail_ids(
                    &collect_request_ids(&msg),
                    "No paired drawing. Pair again before using tools.",
                );
            }
            return;
        }
        match action {
            LocalOutcome::Reply(v) => write_value(&self.out, &v),
            LocalOutcome::NoReply => {}
            LocalOutcome::NotifyIfRunning => {
                // The AI app no longer waits for this request: it gets no answer, also not "the window closed".
                if let (Some(id), Some(w)) = (msg.get("params").and_then(|p| p.get("requestId")), self.worker.as_ref()) {
                    w.waiting.forget(std::slice::from_ref(id));
                }
                if self.worker_alive() {
                    if let Some(w) = self.worker.as_mut() {
                        let _ = w.stdin.write_all(trimmed.as_bytes()).and_then(|_| w.stdin.write_all(b"\n")).and_then(|_| w.stdin.flush());
                    }
                }
            }
            LocalOutcome::Forward => self.forward(trimmed, &msg),
            LocalOutcome::ForwardIfRunning(fallback) => {
                if self.worker_alive() {
                    self.forward(trimmed, &msg);
                } else {
                    write_value(&self.out, &fallback);
                }
            }
        }
    }
}

/// Read one `\n`-terminated line (lossy UTF-8). `Ok(None)` = end of input.
pub(crate) fn read_bounded_line<R: BufRead>(reader: &mut R) -> std::io::Result<Option<String>> {
    let mut buf: Vec<u8> = Vec::new();
    let n = reader.by_ref().take(MAX_LINE_BYTES as u64 + 1).read_until(b'\n', &mut buf)?;
    if n == 0 {
        return Ok(None);
    }
    if buf.len() > MAX_LINE_BYTES {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "JSON-RPC line exceeds 64 MiB."));
    }
    Ok(Some(String::from_utf8_lossy(&buf).into_owned()))
}

/// Run the stdio front until the AI app closes our stdin. Returns the process exit code.
pub fn run_front(opts: McpCliOptions) -> i32 {
    let manifest: Value = serde_json::from_str(MCP_MANIFEST_JSON).unwrap_or_else(|_| json!({}));
    let mut front = Front {
        opts,
        manifest,
        out: Arc::new(Mutex::new(std::io::stdout())),
        worker: None,
        paired: None,
        require_pair: false,
        pairing_failed: false,
    };
    if let Some(code) = std::env::var_os("DESK2D_PAIR") {
        front.require_pair = true;
        if !mcp_compiled() {
            return 1;
        }
        match PairedWindow::connect(&code.to_string_lossy(), &front.opts, front.out.clone()) {
            Ok(link) => front.paired = Some(link),
            Err(_) => return 1,
        }
    }
    let stdin = std::io::stdin();
    let mut reader = stdin.lock();
    loop {
        match read_bounded_line(&mut reader) {
            Ok(Some(line)) => front.handle_line(&line),
            Ok(None) => break,
            Err(_) => {
                write_value(&front.out, &rpc_err(&Value::Null, -32600, "JSON-RPC line exceeds 64 MiB."));
                break;
            }
        }
    }
    front.release_worker();
    0
}

// ---------------------------------------------------------------------------------------------
// Worker: file access for the agent (the drawing engine itself runs in the window)
// ---------------------------------------------------------------------------------------------

fn has_reserved_windows_name(component: &str) -> bool {
    let stem = component.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit()
            && stem.as_bytes()[3] != b'0')
}

/// Remove `.` and resolve `..` without touching the disk. `None` when `..` climbs above the root.
fn normalize_lexical(path: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    let mut depth: usize = 0;
    for comp in path.components() {
        match comp {
            Component::Prefix(_) | Component::RootDir => out.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if depth == 0 {
                    return None;
                }
                out.pop();
                depth -= 1;
            }
            Component::Normal(part) => {
                out.push(part);
                depth += 1;
            }
        }
    }
    Some(out)
}

/// Canonical form of the deepest existing ancestor joined with the not-yet-existing rest.
fn canonicalize_allow_missing(path: &Path) -> std::io::Result<PathBuf> {
    let mut existing = path.to_path_buf();
    let mut rest: Vec<std::ffi::OsString> = Vec::new();
    loop {
        match std::fs::canonicalize(&existing) {
            Ok(canon) => {
                let mut out = canon;
                for part in rest.iter().rev() {
                    out.push(part);
                }
                return Ok(out);
            }
            Err(err) => {
                let Some(name) = existing.file_name().map(|n| n.to_os_string()) else {
                    return Err(err);
                };
                rest.push(name);
                if !existing.pop() {
                    return Err(err);
                }
            }
        }
    }
}

fn extension_lower(path: &Path) -> String {
    path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default()
}

/// Validate a path given by the agent. Absolute paths only (relative ones resolve inside `workspace`).
pub fn resolve_agent_path(raw: &str, workspace: Option<&Path>) -> Result<PathBuf, String> {
    let trimmed = raw.trim().trim_matches('"');
    if trimmed.is_empty() {
        return Err("Path is empty.".to_string());
    }
    if trimmed.contains('\0') {
        return Err("Path contains an invalid character.".to_string());
    }
    if trimmed.starts_with("\\\\.\\") || trimmed.starts_with("\\\\?\\") || trimmed.starts_with("//./") || trimmed.starts_with("//?/") {
        return Err("Device paths are not allowed.".to_string());
    }
    let given = PathBuf::from(trimmed);
    let joined = if given.is_absolute() {
        given
    } else if let Some(ws) = workspace {
        ws.join(given)
    } else {
        return Err(format!("\"{trimmed}\" is a relative path. Give the full path (for example C:\\Drawings\\part.dxf)."));
    };
    let normalized = normalize_lexical(&joined).ok_or_else(|| "Path climbs above the drive root.".to_string())?;
    for comp in normalized.components() {
        if let Component::Normal(part) = comp {
            let text = part.to_string_lossy();
            if has_reserved_windows_name(&text) {
                return Err(format!("\"{text}\" is a reserved device name."));
            }
            if cfg!(windows) && (text.ends_with('.') || text.ends_with(' ')) {
                return Err(format!("\"{text}\" ends with a dot or space, which Windows does not store reliably."));
            }
        }
    }
    if let Some(ws) = workspace {
        let ws_canon = std::fs::canonicalize(ws).map_err(|_| "The --workspace folder does not exist.".to_string())?;
        let target_canon = canonicalize_allow_missing(&normalized).map_err(|e| format!("Cannot resolve path: {e}"))?;
        if !target_canon.starts_with(&ws_canon) {
            return Err(format!(
                "\"{}\" is outside the folder this agent connection is limited to ({}).",
                normalized.display(),
                ws.display()
            ));
        }
    }
    Ok(normalized)
}

pub(crate) fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy().into_owned();
    // `canonicalize` on Windows yields verbatim paths; agents and users expect the plain form.
    text.strip_prefix("\\\\?\\UNC\\")
        .map(|rest| format!("\\\\{rest}"))
        .or_else(|| text.strip_prefix("\\\\?\\").map(str::to_string))
        .unwrap_or(text)
}

const B64_ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn encode_base64(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_ALPHABET[((n >> 18) & 63) as usize] as char);
        out.push(B64_ALPHABET[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { B64_ALPHABET[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64_ALPHABET[(n & 63) as usize] as char } else { '=' });
    }
    out
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFileRead {
    pub path: String,
    pub base64: String,
    pub bytes: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFileWrite {
    pub path: String,
    pub bytes_written: usize,
    pub replaced: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDirEntry {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDirListing {
    pub path: String,
    pub entries: Vec<AgentDirEntry>,
    pub truncated: bool,
    /// Folders (or single entries) below `path` that could not be read: what is in them is missing
    /// from `entries`, so the listing must not be taken for all files.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unreadable: Vec<String>,
    /// Links (symbolic links, Windows junctions) below `path` that were not followed: a link can
    /// point outside the folder limit. What they lead to is not in `entries`.
    #[serde(skip_serializing_if = "is_zero")]
    pub skipped_links: usize,
}

fn is_zero(n: &usize) -> bool {
    *n == 0
}

pub fn agent_read_file(raw: &str, opts: &McpCliOptions) -> Result<AgentFileRead, String> {
    let path = resolve_agent_path(raw, opts.workspace.as_deref())?;
    let ext = extension_lower(&path);
    if !READ_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!("Files of type \".{ext}\" cannot be read by the agent."));
    }
    let meta = std::fs::metadata(&path).map_err(|_| format!("File not found: {}", display_path(&path)))?;
    if !meta.is_file() {
        return Err(format!("Not a file: {}", display_path(&path)));
    }
    if meta.len() > MAX_AGENT_READ_BYTES {
        return Err(format!("File is larger than 64 MiB: {}", display_path(&path)));
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    std::fs::File::open(&path)
        .and_then(|f| f.take(MAX_AGENT_READ_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("Cannot read {}: {e}", display_path(&path)))?;
    if bytes.len() as u64 > MAX_AGENT_READ_BYTES {
        return Err(format!("File is larger than 64 MiB: {}", display_path(&path)));
    }
    Ok(AgentFileRead { path: display_path(&path), base64: encode_base64(&bytes), bytes: bytes.len() })
}

pub fn agent_write_file(
    raw: &str,
    bytes: &[u8],
    overwrite: bool,
    opts: &McpCliOptions,
    write_file: impl Fn(&Path, &[u8]) -> Result<(), String>,
) -> Result<AgentFileWrite, String> {
    if opts.read_only {
        return Err("This agent connection is read-only (--read-only): nothing is written to disk.".to_string());
    }
    if bytes.len() > MAX_AGENT_WRITE_BYTES {
        return Err("Output is larger than 128 MiB.".to_string());
    }
    let path = resolve_agent_path(raw, opts.workspace.as_deref())?;
    let ext = extension_lower(&path);
    if !WRITE_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!("Files of type \".{ext}\" cannot be written by the agent."));
    }
    let existing = std::fs::symlink_metadata(&path).ok();
    if let Some(meta) = &existing {
        if !meta.is_file() {
            return Err(format!("{} exists and is not a regular file.", display_path(&path)));
        }
        if !overwrite {
            return Err(already_exists(&path));
        }
    }
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent).map_err(|e| format!("Cannot create folder {}: {e}", display_path(parent)))?;
    }
    if overwrite {
        write_file(&path, bytes)?;
    } else {
        write_new_file(&path, bytes)?;
    }
    Ok(AgentFileWrite { path: display_path(&path), bytes_written: bytes.len(), replaced: existing.is_some() })
}

fn already_exists(path: &Path) -> String {
    format!(
        "{} already exists. Choose another file name or folder, or pass overwrite=true when the user asked to replace this file.",
        display_path(path)
    )
}

/// Write a file that must not exist yet: it appears complete or not at all, and a file that another
/// program (or a second agent) saved a moment ago is never replaced, however close the two writes are.
///
/// The bytes go to a private file next to the target, which is then given the target's name with a
/// hard link: one step that fails when the name is taken. So a Desk2D that is stopped in the middle
/// (the AI app closed, the PC lost power) leaves no half result under the real name. Where the disk
/// has no hard links (FAT/exFAT sticks, some network shares) the file is claimed by creating it.
pub(crate) fn write_new_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        sweep_stale_new_files(parent);
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let seq = NEW_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let tmp = parent.join(format!("{NEW_FILE_PREFIX}{}-{seq}-{name}.tmp", std::process::id()));
        if let Ok(mut file) = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp) {
            let written = file.write_all(bytes).and_then(|_| file.sync_all());
            drop(file);
            if let Err(e) = written {
                let _ = std::fs::remove_file(&tmp);
                return Err(format!("Cannot write {}: {e}", display_path(path)));
            }
            let linked = std::fs::hard_link(&tmp, path);
            let _ = std::fs::remove_file(&tmp);
            match linked {
                Ok(()) => return Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Err(already_exists(path)),
                // No hard links here: fall through to claiming the name directly.
                Err(_) => {}
            }
        }
    }
    write_new_file_in_place(path, bytes)
}

static NEW_FILE_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

const NEW_FILE_PREFIX: &str = ".desk2d-new-";
/// A private file this old belongs to a Desk2D that was stopped in the middle of a write.
const STALE_NEW_FILE_AGE: Duration = Duration::from_secs(600);

/// Remove private files a stopped Desk2D left in `folder` (once per folder and run): they are
/// never a result, and nothing else would ever clean them up.
fn sweep_stale_new_files(folder: &Path) {
    static SWEPT: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());
    if let Ok(mut swept) = SWEPT.lock() {
        if swept.iter().any(|done| done == folder) {
            return;
        }
        swept.push(folder.to_path_buf());
    }
    remove_stale_new_files(folder, STALE_NEW_FILE_AGE);
}

fn remove_stale_new_files(folder: &Path, older_than: Duration) {
    let Ok(read) = std::fs::read_dir(folder) else { return };
    for entry in read.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with(NEW_FILE_PREFIX) || !name.ends_with(".tmp") {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let age = meta.modified().ok().and_then(|at| at.elapsed().ok());
        if meta.is_file() && age.map(|a| a >= older_than).unwrap_or(false) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// The file is claimed by creating it, in one step that fails when it is already there.
fn write_new_file_in_place(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = match std::fs::OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Err(already_exists(path)),
        Err(e) => return Err(format!("Cannot create {}: {e}", display_path(path))),
    };
    if let Err(e) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        drop(file);
        // The file is ours (it did not exist a moment ago): do not leave half of it behind.
        let _ = std::fs::remove_file(path);
        return Err(format!("Cannot write {}: {e}", display_path(path)));
    }
    Ok(())
}

/// Where `raw` really leads: the path Desk2D would use for it, with folder links (junctions, symbolic
/// links) and short names resolved as far as the path exists. Two ways into one folder give the same
/// text, also for a folder that is not made yet.
pub fn agent_real_path(raw: &str, opts: &McpCliOptions) -> Result<String, String> {
    let resolved = resolve_agent_path(raw, opts.workspace.as_deref())?;
    canonicalize_allow_missing(&resolved).map(|p| display_path(&p)).map_err(|e| format!("Cannot resolve path: {e}"))
}

pub fn agent_list_dir(raw: &str, recursive: bool, opts: &McpCliOptions) -> Result<AgentDirListing, String> {
    let root = resolve_agent_path(raw, opts.workspace.as_deref())?;
    let meta = std::fs::metadata(&root).map_err(|_| format!("Folder not found: {}", display_path(&root)))?;
    if !meta.is_dir() {
        return Err(format!("Not a folder: {}", display_path(&root)));
    }
    let mut entries: Vec<AgentDirEntry> = Vec::new();
    let mut truncated = false;
    let mut skipped_links = 0usize;
    let mut unreadable: Vec<String> = Vec::new();
    let mut note_unreadable = |path: &Path| {
        let shown = display_path(path);
        if unreadable.len() < MAX_UNREADABLE_NOTED && !unreadable.contains(&shown) {
            unreadable.push(shown);
        }
    };
    let mut stack: Vec<(PathBuf, usize)> = vec![(root.clone(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        let read = match std::fs::read_dir(&dir) {
            Ok(read) => read,
            // The folder that was asked for cannot be read at all: that is an error, not an empty folder.
            Err(e) if dir == root => return Err(format!("Cannot read the folder {}: {e}", display_path(&root))),
            Err(_) => {
                note_unreadable(&dir);
                continue;
            }
        };
        let mut children: Vec<std::fs::DirEntry> = Vec::new();
        for child in read {
            match child {
                Ok(child) => children.push(child),
                Err(_) => note_unreadable(&dir),
            }
        }
        children.sort_by_key(|e| e.file_name().to_string_lossy().to_lowercase());
        for child in children {
            let Ok(file_type) = child.file_type() else {
                note_unreadable(&child.path());
                continue;
            };
            if file_type.is_symlink() {
                // Never followed. Counted when it could hide drawings: a link to a folder in a listing
                // that goes into sub-folders, or a link to a file Desk2D would have listed.
                let leads_to_folder = std::fs::metadata(child.path()).map(|m| m.is_dir()).unwrap_or(false);
                if (leads_to_folder && recursive) || (!leads_to_folder && READ_EXTENSIONS.contains(&extension_lower(&child.path()).as_str())) {
                    skipped_links += 1;
                }
                continue;
            }
            let path = child.path();
            let name = child.file_name().to_string_lossy().into_owned();
            if file_type.is_dir() {
                if recursive {
                    if depth + 1 < MAX_LIST_DEPTH {
                        stack.push((path, depth + 1));
                    } else {
                        truncated = true;
                    }
                } else {
                    entries.push(AgentDirEntry { path: display_path(&path), name, is_dir: true, size: 0, modified_ms: None });
                }
                continue;
            }
            if !READ_EXTENSIONS.contains(&extension_lower(&path).as_str()) {
                continue;
            }
            if entries.len() >= MAX_LIST_ENTRIES {
                truncated = true;
                break;
            }
            let child_meta = child.metadata().ok();
            let modified_ms = child_meta
                .as_ref()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64);
            entries.push(AgentDirEntry {
                path: display_path(&path),
                name,
                is_dir: false,
                size: child_meta.map(|m| m.len()).unwrap_or(0),
                modified_ms,
            });
        }
        if entries.len() >= MAX_LIST_ENTRIES {
            truncated = true;
            break;
        }
    }
    entries.sort_by(|a, b| a.path.to_lowercase().cmp(&b.path.to_lowercase()));
    Ok(AgentDirListing { path: display_path(&root), entries, truncated, unreadable, skipped_links })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_worker_that_never_started_gets_sandbox_advice_not_window_closed() {
        let stderr = "thread 'main' (1) panicked at some\\path\\app.rs:1534:11:\nFailed to setup app: failed to create webview: WebView2 error\nnote: run with `RUST_BACKTRACE=1` environment variable to display a backtrace\n";
        let msg = worker_gone_message(false, 0, stderr);
        assert!(msg.starts_with(WORKER_START_FAILED_MESSAGE));
        assert!(msg.contains("sandbox"));
        assert!(msg.contains("Do not start desk2d.exe yourself"));
        assert!(msg.ends_with("Details: Failed to setup app: failed to create webview: WebView2 error"));
        // No source locations or backtrace hints leak into the message.
        assert!(!msg.contains("panicked") && !msg.contains("RUST_BACKTRACE"));

        assert_eq!(worker_gone_message(false, 1, ""), WORKER_START_FAILED_MESSAGE);
        // A window that worked, or lived long enough to be closed by the user, keeps the old advice.
        assert_eq!(worker_gone_message(true, 0, stderr), WORKER_GONE_MESSAGE);
        assert_eq!(worker_gone_message(false, WORKER_START_GRACE_SECS, stderr), WORKER_GONE_MESSAGE);
        assert_eq!(worker_failure_detail("\n  \n"), None);
        assert_eq!(worker_failure_detail(&"x".repeat(900)).map(|d| d.len()), Some(300));
    }

    fn manifest() -> Value {
        serde_json::from_str(MCP_MANIFEST_JSON).expect("mcp-manifest.json must be valid JSON")
    }

    #[test]
    fn embedded_manifest_lists_tools_and_handshake() {
        let m = manifest();
        let tools = m.get("tools").and_then(Value::as_array).expect("tools array");
        assert!(tools.len() >= 14, "expected the full tool list, got {}", tools.len());
        for name in ["cad_open", "cad_save_or_export", "cad_laser_cleanup", "cad_batch", "cad_app_window"] {
            assert!(tools.iter().any(|t| t.get("name").and_then(Value::as_str) == Some(name)), "missing tool {name}");
        }
        assert!(m.get("instructions").and_then(Value::as_str).map(|s| s.len() > 40).unwrap_or(false));
        assert_eq!(m.get("serverInfo").and_then(|s| s.get("name")).and_then(Value::as_str), Some("desk2d"));
    }

    #[test]
    fn cli_modes_are_detected() {
        assert_eq!(parse_mcp_cli(Vec::<String>::new()), McpCliMode::None);
        assert_eq!(parse_mcp_cli(["C:\\part.dxf"]), McpCliMode::None);
        assert_eq!(parse_mcp_cli(["--silent"]), McpCliMode::None);
        assert_eq!(parse_mcp_cli(["--mcp"]), McpCliMode::Front(McpCliOptions::default()));
        assert_eq!(
            parse_mcp_cli(["--mcp", "--silent", "--workspace", "C:\\Jobs", "--read-only"]),
            McpCliMode::Front(McpCliOptions { silent: true, workspace: Some(PathBuf::from("C:\\Jobs")), read_only: true })
        );
        assert_eq!(
            parse_mcp_cli(["--mcp-worker", "--mcp"]),
            McpCliMode::Worker(McpCliOptions::default())
        );
        // A missing folder value never swallows the next flag.
        assert_eq!(
            parse_mcp_cli(["--mcp", "--workspace", "--silent"]),
            McpCliMode::Front(McpCliOptions { silent: true, workspace: None, read_only: false })
        );
    }

    #[test]
    fn the_stays_open_line_is_recognised_and_nothing_else_is() {
        assert!(is_window_stays_open(&json!({ "jsonrpc": "2.0", "method": WINDOW_STAYS_OPEN_METHOD })));
        assert!(!is_window_stays_open(&json!({ "jsonrpc": "2.0", "id": 1, "result": {} })));
        assert!(!is_window_stays_open(&json!({ "jsonrpc": "2.0", "method": "notifications/progress" })));
        // The "I am up" line is a line of its own kind, and neither is taken for the other.
        assert!(is_window_ready(&json!({ "jsonrpc": "2.0", "method": WINDOW_READY_METHOD })));
        assert!(!is_window_ready(&json!({ "jsonrpc": "2.0", "method": WINDOW_STAYS_OPEN_METHOD })));
        assert!(!is_window_stays_open(&json!({ "jsonrpc": "2.0", "method": WINDOW_READY_METHOD })));
        assert!(!is_window_ready(&json!({ "jsonrpc": "2.0", "id": 1, "result": {} })));
    }

    #[test]
    fn front_answers_handshake_without_a_window() {
        let m = manifest();
        let init = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18" } });
        match front_local_outcome(&init, &m, true) {
            LocalOutcome::Reply(v) => {
                assert_eq!(v["id"], json!(1));
                assert_eq!(v["result"]["protocolVersion"], json!("2025-06-18"));
                assert_eq!(v["result"]["serverInfo"]["name"], json!("desk2d"));
            }
            other => panic!("unexpected {other:?}"),
        }
        let unknown_version = json!({ "jsonrpc": "2.0", "id": "a", "method": "initialize", "params": { "protocolVersion": "1999-01-01" } });
        match front_local_outcome(&unknown_version, &m, true) {
            LocalOutcome::Reply(v) => assert_eq!(v["result"]["protocolVersion"], json!("2025-06-18"), "an unknown version gets the newest one"),
            other => panic!("unexpected {other:?}"),
        }
        let list = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" });
        match front_local_outcome(&list, &m, true) {
            LocalOutcome::Reply(v) => assert!(v["result"]["tools"].as_array().unwrap().len() >= 14),
            other => panic!("unexpected {other:?}"),
        }
        assert_eq!(
            front_local_outcome(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), &m, true),
            LocalOutcome::NoReply
        );
        assert_eq!(
            front_local_outcome(&json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "cad_open" } }), &m, true),
            LocalOutcome::Forward
        );
        assert!(matches!(
            front_local_outcome(&json!({ "jsonrpc": "2.0", "id": 4, "method": "resources/list" }), &m, true),
            LocalOutcome::ForwardIfRunning(_)
        ));
        for method in ["resources/read", "prompts/get"] {
            assert_eq!(front_local_outcome(&json!({ "jsonrpc": "2.0", "id": 5, "method": method, "params": {} }), &m, true), LocalOutcome::Forward);
        }
        // A method nobody here knows is answered at once and never starts a window: Codex asks "server/discover"
        // before "initialize" in every session, also sessions that have nothing to do with Desk2D.
        for method in ["server/discover", "logging/setLevel", "completion/complete", "no/such/method"] {
            match front_local_outcome(&json!({ "jsonrpc": "2.0", "id": 0, "method": method, "params": {} }), &m, true) {
                LocalOutcome::Reply(v) => {
                    assert_eq!(v["id"], json!(0));
                    assert_eq!(v["error"]["code"], json!(-32601));
                    assert!(v["error"]["message"].as_str().unwrap().contains(method));
                }
                other => panic!("{method}: unexpected {other:?}"),
            }
        }
        // A client response to nothing we asked is ignored, never answered.
        assert_eq!(front_local_outcome(&json!({ "jsonrpc": "2.0", "id": 9, "result": {} }), &m, true), LocalOutcome::NoReply);
        // "I no longer wait for request 3" goes to a running window (so a long job can stop), never anywhere else.
        assert_eq!(
            front_local_outcome(&json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": 3 } }), &m, true),
            LocalOutcome::NotifyIfRunning
        );
    }

    #[test]
    fn build_without_agent_engine_explains_itself() {
        let m = manifest();
        match front_local_outcome(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }), &m, false) {
            LocalOutcome::Reply(v) => assert_eq!(v["result"]["tools"], json!([])),
            other => panic!("unexpected {other:?}"),
        }
        match front_local_outcome(&json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {} }), &m, false) {
            LocalOutcome::Reply(v) => assert!(v["error"]["message"].as_str().unwrap().contains("does not include")),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn request_and_response_ids_are_tracked_for_batches() {
        let batch = json!([
            { "jsonrpc": "2.0", "id": 1, "method": "tools/call" },
            { "jsonrpc": "2.0", "method": "notifications/progress" },
            { "jsonrpc": "2.0", "id": "x", "method": "resources/read" }
        ]);
        assert_eq!(collect_request_ids(&batch), vec![json!(1), json!("x")]);
        let responses = json!([{ "jsonrpc": "2.0", "id": 1, "result": {} }, { "jsonrpc": "2.0", "id": "x", "error": {} }]);
        assert_eq!(collect_response_ids(&responses), vec![json!(1), json!("x")]);
    }

    #[test]
    fn base64_matches_reference_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(encode_base64(&[0xff, 0xfe, 0xfd]), "//79");
    }

    #[test]
    fn agent_paths_are_validated() {
        assert!(resolve_agent_path("", None).is_err());
        assert!(resolve_agent_path("part.dxf", None).unwrap_err().contains("relative"));
        assert!(resolve_agent_path("\\\\.\\PhysicalDrive0", None).is_err());
        #[cfg(windows)]
        {
            assert_eq!(resolve_agent_path("C:\\Jobs\\.\\a\\..\\part.dxf", None).unwrap(), PathBuf::from("C:\\Jobs\\part.dxf"));
            assert!(resolve_agent_path("C:\\Jobs\\NUL.dxf", None).is_err());
            assert!(resolve_agent_path("C:\\Jobs\\com1", None).is_err());
            assert!(resolve_agent_path("C:\\..\\..\\part.dxf", None).is_err());
            assert!(resolve_agent_path("\"C:\\Jobs\\part.dxf\"", None).is_ok());
        }
    }

    #[test]
    fn workspace_limit_and_overwrite_guard_hold() {
        let base = std::env::temp_dir().join(format!("desk2d-mcp-test-{}", std::process::id()));
        let ws = base.join("ws");
        let outside = base.join("outside");
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(ws.join("a.dxf"), b"0\nEOF\n").unwrap();
        std::fs::write(ws.join("notes.exe"), b"x").unwrap();
        std::fs::write(outside.join("b.dxf"), b"0\nEOF\n").unwrap();
        let opts = McpCliOptions { silent: false, workspace: Some(ws.clone()), read_only: false };
        let plain_write = |p: &Path, b: &[u8]| std::fs::write(p, b).map_err(|e| e.to_string());

        let read = agent_read_file("a.dxf", &opts).expect("relative path resolves inside the workspace");
        assert_eq!(read.bytes, 6);
        assert_eq!(read.base64, encode_base64(b"0\nEOF\n"));
        assert!(agent_read_file(outside.join("b.dxf").to_str().unwrap(), &opts).unwrap_err().contains("outside"));
        // Relative paths are written with the platform's own separator so the test holds on every OS.
        let climb_out = Path::new("..").join("outside").join("b.dxf");
        assert!(agent_read_file(climb_out.to_str().unwrap(), &opts).unwrap_err().contains("outside"));
        assert!(agent_read_file("notes.exe", &opts).unwrap_err().contains("cannot be read"));

        let listing = agent_list_dir(ws.to_str().unwrap(), true, &opts).unwrap();
        assert_eq!(listing.entries.len(), 1, "only CAD-readable files are listed");
        assert_eq!(listing.entries[0].name, "a.dxf");

        let nested = Path::new("out").join("clean.dxf");
        let new_file = agent_write_file(nested.to_str().unwrap(), b"new", false, &opts, plain_write).unwrap();
        assert!(!new_file.replaced);
        assert_eq!(std::fs::read(ws.join("out").join("clean.dxf")).unwrap(), b"new");
        assert!(agent_write_file("a.dxf", b"x", false, &opts, plain_write).unwrap_err().contains("already exists"));
        assert_eq!(std::fs::read(ws.join("a.dxf")).unwrap(), b"0\nEOF\n", "the original is untouched without overwrite");
        assert!(agent_write_file("a.dxf", b"x", true, &opts, plain_write).unwrap().replaced);
        assert!(agent_write_file("evil.exe", b"x", true, &opts, plain_write).unwrap_err().contains("cannot be written"));
        // Settings of other programs are JSON files: an agent never writes those.
        assert!(agent_write_file("mcp.json", b"{}", true, &opts, plain_write).unwrap_err().contains("cannot be written"));
        // The file appeared after the "does it exist" check (another agent saved it): the write itself refuses.
        let late = ws.join("late.dxf");
        std::fs::write(&late, b"first").unwrap();
        assert!(write_new_file(&late, b"second").unwrap_err().contains("already exists"));
        assert_eq!(std::fs::read(&late).unwrap(), b"first", "the file that was saved first stays");
        // A new file arrives whole under its name, and nothing of the way there is left behind.
        let whole = ws.join("whole.dxf");
        write_new_file(&whole, b"0\nSECTION\n0\nEOF\n").unwrap();
        assert_eq!(std::fs::read(&whole).unwrap(), b"0\nSECTION\n0\nEOF\n");
        let leftovers: Vec<String> = std::fs::read_dir(&ws)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with(".desk2d-new-"))
            .collect();
        assert!(leftovers.is_empty(), "temporary files left behind: {leftovers:?}");
        // A private file a stopped Desk2D left behind is removed once it is old; a fresh one (a write that
        // may be going on in another window) and the user's own files are not touched.
        let stale = ws.join(".desk2d-new-1-0-old.dxf.tmp");
        let users_own = ws.join("my-notes.tmp");
        std::fs::write(&stale, b"half").unwrap();
        std::fs::write(&users_own, b"mine").unwrap();
        remove_stale_new_files(&ws, Duration::from_secs(3600));
        assert!(stale.exists(), "a fresh private file is left alone");
        remove_stale_new_files(&ws, Duration::ZERO);
        assert!(!stale.exists(), "an old private file is removed");
        assert!(users_own.exists());
        std::fs::remove_file(&users_own).unwrap();
        // Where the folder cannot take the private file first, the name is still claimed in one step.
        let direct = ws.join("direct.dxf");
        write_new_file_in_place(&direct, b"a").unwrap();
        assert!(write_new_file_in_place(&direct, b"b").unwrap_err().contains("already exists"));
        assert_eq!(std::fs::read(&direct).unwrap(), b"a");
        // Without overwrite the replacing writer is never used at all.
        let never = |_: &Path, _: &[u8]| -> Result<(), String> { panic!("a new file must not go through the replacing writer") };
        assert!(!agent_write_file("fresh.dxf", b"new", false, &opts, never).unwrap().replaced);
        assert_eq!(std::fs::read(ws.join("fresh.dxf")).unwrap(), b"new");

        let read_only = McpCliOptions { read_only: true, ..opts.clone() };
        assert!(agent_write_file("ro.dxf", b"x", true, &read_only, plain_write).unwrap_err().contains("read-only"));
        assert!(!ws.join("ro.dxf").exists());

        let _ = std::fs::remove_dir_all(&base);
    }

    /// Take away (or give back) the right to list a folder. False when this account or disk cannot do that.
    fn set_listable(dir: &Path, listable: bool) -> bool {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(if listable { 0o755 } else { 0o000 })).is_ok()
        }
        #[cfg(windows)]
        {
            // "Everyone" by its well-known id, so the test does not depend on the Windows language.
            let rule = if listable { vec!["/remove:d", "*S-1-1-0"] } else { vec!["/deny", "*S-1-1-0:(RD)"] };
            Command::new("icacls")
                .arg(dir)
                .args(rule)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
        }
    }

    #[test]
    fn a_folder_that_cannot_be_read_is_reported_not_skipped() {
        let base = std::env::temp_dir().join(format!("desk2d-mcp-nolist-{}", std::process::id()));
        let open = base.join("open");
        let locked = base.join("locked");
        std::fs::create_dir_all(&open).unwrap();
        std::fs::create_dir_all(&locked).unwrap();
        std::fs::write(open.join("a.dxf"), b"0\nEOF\n").unwrap();
        std::fs::write(locked.join("b.dxf"), b"0\nEOF\n").unwrap();
        let opts = McpCliOptions { silent: false, workspace: None, read_only: false };

        let all = agent_list_dir(base.to_str().unwrap(), true, &opts).unwrap();
        assert_eq!(all.entries.len(), 2);
        assert!(all.unreadable.is_empty());
        assert!(serde_json::to_value(&all).unwrap().get("unreadable").is_none(), "a complete listing does not mention it");

        if !set_listable(&locked, false) || std::fs::read_dir(&locked).is_ok() {
            // An administrator (or root) may read it anyway; the rule cannot be shown on this account.
            let _ = set_listable(&locked, true);
            let _ = std::fs::remove_dir_all(&base);
            eprintln!("SKIPPED a_folder_that_cannot_be_read_is_reported_not_skipped: cannot make a folder unreadable here");
            return;
        }
        let partly = agent_list_dir(base.to_str().unwrap(), true, &opts);
        let alone = agent_list_dir(locked.to_str().unwrap(), true, &opts);
        let _ = set_listable(&locked, true);
        let _ = std::fs::remove_dir_all(&base);

        let partly = partly.unwrap();
        assert_eq!(partly.entries.len(), 1, "the readable part is listed");
        assert_eq!(partly.unreadable, vec![display_path(&locked)], "and the part that is missing is named");
        assert!(serde_json::to_value(&partly).unwrap()["unreadable"].is_array());
        // Asked for directly, it is an error instead of an empty folder.
        assert!(alone.unwrap_err().contains("Cannot read the folder"));
    }

    /// A link to a folder that needs no special rights: a junction on Windows, a symbolic link elsewhere.
    fn link_folder(link: &Path, target: &Path) -> bool {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(target, link).is_ok()
        }
        #[cfg(windows)]
        {
            Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
        }
    }

    #[test]
    fn links_are_not_followed_but_counted() {
        let base = std::env::temp_dir().join(format!("desk2d-mcp-links-{}", std::process::id()));
        let jobs = base.join("jobs");
        let elsewhere = base.join("elsewhere");
        std::fs::create_dir_all(&jobs).unwrap();
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(jobs.join("a.dxf"), b"0\nEOF\n").unwrap();
        std::fs::write(elsewhere.join("b.dxf"), b"0\nEOF\n").unwrap();
        let opts = McpCliOptions { silent: false, workspace: Some(jobs.clone()), read_only: false };
        let link = jobs.join("shared");
        if !link_folder(&link, &elsewhere) {
            let _ = std::fs::remove_dir_all(&base);
            eprintln!("SKIPPED links_are_not_followed_but_counted: cannot create a folder link here");
            return;
        }
        let deep = agent_list_dir(jobs.to_str().unwrap(), true, &opts);
        let flat = agent_list_dir(jobs.to_str().unwrap(), false, &opts);
        // Remove the link itself first, so cleaning up can never reach through it.
        let _ = std::fs::remove_dir(&link).or_else(|_| std::fs::remove_file(&link));
        let _ = std::fs::remove_dir_all(&base);

        let deep = deep.unwrap();
        assert_eq!(deep.entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), vec!["a.dxf"], "the link is not followed");
        assert_eq!(deep.skipped_links, 1, "but the listing says that it left one out");
        assert_eq!(serde_json::to_value(&deep).unwrap()["skippedLinks"], json!(1));
        // Without sub-folders nothing of the link would have been listed anyway.
        let flat = flat.unwrap();
        assert_eq!(flat.skipped_links, 0);
        assert!(serde_json::to_value(&flat).unwrap().get("skippedLinks").is_none());
    }

    #[test]
    fn two_ways_into_one_folder_have_the_same_real_path() {
        let base = std::env::temp_dir().join(format!("desk2d-mcp-alias-{}", std::process::id()));
        let results = base.join("jobs").join("Laser");
        std::fs::create_dir_all(&results).unwrap();
        let opts = McpCliOptions { silent: false, workspace: Some(base.clone()), read_only: false };
        let link = base.join("LaserResults");
        if !link_folder(&link, &results) {
            let _ = std::fs::remove_dir_all(&base);
            eprintln!("SKIPPED two_ways_into_one_folder_have_the_same_real_path: cannot create a folder link here");
            return;
        }
        let real = |p: &Path| agent_real_path(p.to_str().unwrap(), &opts);
        let seen = (real(&link), real(&results), real(&link.join("new").join("deeper")), real(&results.join("new").join("deeper")), real(&base.join("jobs")));
        let plain = resolve_agent_path(link.to_str().unwrap(), opts.workspace.as_deref()).map(|p| display_path(&p));
        let _ = std::fs::remove_dir(&link).or_else(|_| std::fs::remove_file(&link));
        let _ = std::fs::remove_dir_all(&base);

        let (through_link, direct, new_through_link, new_direct, jobs) = seen;
        assert_eq!(through_link.as_ref().unwrap(), direct.as_ref().unwrap(), "the link and its target are one folder");
        assert_eq!(new_through_link.unwrap(), new_direct.unwrap(), "also for a folder below it that is not made yet");
        assert!(direct.unwrap().starts_with(&format!("{}{}", jobs.unwrap(), std::path::MAIN_SEPARATOR)), "and it lies inside the folder it is in");
        // The path used for writing and for answers keeps the name the agent gave.
        assert!(plain.unwrap().ends_with("LaserResults"));
        // Outside the folder limit it is refused like every other path.
        assert!(agent_real_path(std::env::temp_dir().to_str().unwrap(), &opts).is_err());
    }

    #[test]
    fn a_window_that_dies_only_fails_its_own_calls() {
        let first = WaitingCalls::new();
        assert!(first.add(&[json!(1), json!("a")]));
        first.forget(&[json!(1)]);
        // The first window dies while a second one already has a call of its own.
        let second = WaitingCalls::new();
        assert!(second.add(&[json!(2)]));
        assert_eq!(first.close(), vec![json!("a")], "only what the dead window still owed");
        assert_eq!(still_waiting(&second, &[json!(2)]), vec![json!(2)], "the new window's call still waits");
        // Nothing can be handed to a window that is gone, and it never answers twice.
        assert!(!first.add(&[json!(3)]));
        assert!(first.close().is_empty());
        assert!(still_waiting(&first, &[json!("a")]).is_empty());
        // A failed hand-over takes the call off the list, so the window's own clean-up does not answer it again.
        assert!(second.add(&[json!(4)]));
        assert_eq!(still_waiting(&second, &[json!(4)]), vec![json!(4)]);
        assert!(second.close().is_empty());
    }
}
