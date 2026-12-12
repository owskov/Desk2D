//! One explicit, short-lived association per desktop window. All CAD calls still go through
//! the window's normal dispatcher. No persistent server, account, or global MCP registration.
use crate::{
    mcp,
    mcp_connect::{find_cli, run_cli, ConnectEnv},
};
use serde_json::{json, Value};
use std::io::{BufReader, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{
    mpsc::{sync_channel, Receiver, SyncSender},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tauri::State;
use tauri_plugin_dialog::DialogExt;

fn enabled() -> Result<(), String> {
    if !mcp::mcp_compiled() || crate::is_running_as_msix_package() {
        return Err("Use a desktop build with local AI enabled.".into());
    }
    Ok(())
}

#[derive(Default)]
pub struct LocalAgent(Mutex<Option<Arc<Session>>>);

struct Session {
    key: String,
    port: u16,
    opts: Mutex<mcp::McpCliOptions>,
    stopped: AtomicBool,
    socket: Mutex<Option<TcpStream>>,
    child: Mutex<Option<Child>>,
    tx: SyncSender<Value>,
    rx: Mutex<Receiver<Value>>,
    launched: AtomicBool,
    permission: Mutex<Option<SyncSender<bool>>>,
}

impl Session {
    fn stop(&self) {
        self.stopped.store(true, Ordering::Release);
        self.permission.lock().unwrap().take();
        if let Some(socket) = self.socket.lock().unwrap().take() {
            let _ = socket.shutdown(Shutdown::Both);
        }
        if let Some(mut child) = self.child.lock().unwrap().take() {
            let _ = child.kill();
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
        let _ = self.tx.try_send(json!({"kind":"closed"}));
    }
    fn event(&self, kind: &str, data: impl Into<Value>) -> bool {
        if self.stopped.load(Ordering::Acquire) {
            return false;
        }
        if self
            .tx
            .try_send(json!({"kind":kind, "data":data.into()}))
            .is_err()
        {
            self.stop();
            return false;
        }
        true
    }
    fn code(&self) -> String {
        format!("{}:{}", self.port, self.key)
    }
}

impl Drop for LocalAgent {
    fn drop(&mut self) {
        if let Some(s) = self.0.lock().unwrap().take() {
            s.stop();
        }
    }
}

impl LocalAgent {
    fn current(&self, key: &str) -> Result<Arc<Session>, String> {
        self.0
            .lock()
            .unwrap()
            .as_ref()
            .filter(|s| s.key == key && !s.stopped.load(Ordering::Acquire))
            .cloned()
            .ok_or_else(|| "Session ended.".into())
    }
}

fn accept(session: Arc<Session>, listener: TcpListener) {
    let start = Instant::now();
    while !session.stopped.load(Ordering::Acquire) {
        if start.elapsed() > Duration::from_secs(300) {
            session.event("error", "Pairing timed out. Try again.");
            return;
        }
        let Ok((mut socket, _)) = listener.accept() else {
            std::thread::sleep(Duration::from_millis(40));
            continue;
        };
        let _ = socket.set_nonblocking(false);
        let _ = socket.set_read_timeout(Some(Duration::from_secs(2)));
        let _ = socket.set_write_timeout(Some(Duration::from_secs(10)));
        let Ok(input) = socket.try_clone() else {
            continue;
        };
        let mut reader = BufReader::new(input);
        let Ok(Some(line)) = mcp::read_bounded_line(&mut reader) else {
            continue;
        };
        let Ok(hello) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if hello["key"].as_str() != Some(&session.key) {
            continue;
        }
        {
            let mut opts = session.opts.lock().unwrap();
            opts.read_only |= hello["readOnly"] == true;
            if let (Some(root), Some(limit)) = (&opts.workspace, hello["workspace"].as_str()) {
                if mcp::resolve_agent_path(
                    &root.to_string_lossy(),
                    Some(std::path::Path::new(limit)),
                )
                .is_err()
                {
                    session.event(
                        "error",
                        "The shared folder is outside this client's folder limit.",
                    );
                    return;
                }
            }
        }
        drop(listener);
        if reader.get_ref().set_read_timeout(None).is_err() {
            break;
        }
        if writeln!(socket, "ok").is_err() {
            break;
        }
        *session.socket.lock().unwrap() = Some(socket);
        if !session.event("paired", true) {
            return;
        }
        while let Ok(Some(line)) = mcp::read_bounded_line(&mut reader) {
            if !session.event("request", line) {
                break;
            }
        }
        break;
    }
    session.event("disconnected", true);
}

#[tauri::command]
pub fn local_start(
    state: State<'_, LocalAgent>,
    worker: State<'_, crate::mcp_worker::McpWorkerState>,
    key: String,
    folder: Option<String>,
    read_only: bool,
) -> Result<String, String> {
    enabled()?;
    if worker.worker {
        return Err("Use a normal Desk2D window for a second agent.".into());
    }
    if key.len() != 32 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid pairing key".into());
    }
    let workspace = folder.map(PathBuf::from);
    if workspace
        .as_ref()
        .is_some_and(|p| !p.is_absolute() || !p.is_dir())
    {
        return Err("Choose an existing folder.".into());
    }
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|e| e.to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (tx, rx) = sync_channel(256);
    let s = Arc::new(Session {
        key,
        port,
        permission: Mutex::new(None),
        opts: Mutex::new(mcp::McpCliOptions {
            workspace,
            read_only,
            silent: false,
        }),
        socket: Mutex::new(None),
        stopped: AtomicBool::new(false),
        child: Mutex::new(None),
        tx,
        rx: Mutex::new(rx),
        launched: AtomicBool::new(false),
    });
    let mut slot = state.0.lock().unwrap();
    if slot.is_some() {
        return Err("End the current agent first.".into());
    }
    *slot = Some(s.clone());
    let code = s.code();
    std::thread::spawn(move || accept(s, listener));
    Ok(code)
}

#[tauri::command]
pub async fn local_next(state: State<'_, LocalAgent>, key: String) -> Result<Value, String> {
    let s = state.current(&key)?;
    tauri::async_runtime::spawn_blocking(move || {
        s.rx.lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(5))
            .unwrap_or(Value::Null)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn local_reply(state: State<'_, LocalAgent>, key: String, line: String) -> Result<(), String> {
    let s = state.current(&key)?;
    if line.contains(['\n', '\r']) {
        return Err("Invalid reply".into());
    }
    let mut guard = s.socket.lock().unwrap();
    let socket = guard.as_mut().ok_or("Connection closed.")?;
    writeln!(socket, "{line}").map_err(|e| e.to_string())
}

#[tauri::command]
pub fn local_end(state: State<'_, LocalAgent>, key: String) {
    let mut slot = state.0.lock().unwrap();
    if slot.as_ref().is_some_and(|s| s.key == key) {
        if let Some(s) = slot.take() {
            s.stop();
        }
    }
}

#[tauri::command(async)]
pub fn local_confirm(app: tauri::AppHandle, name: String) -> Result<bool, String> {
    enabled()?;
    Ok(app
        .dialog()
        .message(format!("AI → {name}\nStart this command in Desk2D?"))
        .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
        .blocking_show())
}

#[tauri::command]
pub fn local_permission(
    state: State<'_, LocalAgent>,
    key: String,
    allow: bool,
) -> Result<(), String> {
    let s = state.current(&key)?;
    let tx = s
        .permission
        .lock()
        .unwrap()
        .take()
        .ok_or("Permission request expired")?;
    tx.send(allow)
        .map_err(|_| "Permission request expired".into())
}

#[tauri::command(async)]
pub fn local_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    enabled()?;
    app.dialog()
        .file()
        .blocking_pick_folder()
        .map(|p| {
            p.into_path()
                .map(|p| p.to_string_lossy().to_string())
                .map_err(|e| e.to_string())
        })
        .transpose()
}

#[tauri::command(async)]
pub fn local_file(
    state: State<'_, LocalAgent>,
    key: String,
    op: String,
    args: Value,
) -> Result<Value, String> {
    let s = state.current(&key)?;
    let opts = s.opts.lock().unwrap().clone();
    if opts.workspace.is_none() {
        return Err("No folder shared. Select a folder in the AI panel first.".into());
    }
    let path = args["path"].as_str().ok_or("Missing path")?;
    match op.as_str() {
        "mcp_list_dir" => Ok(json!(mcp::agent_list_dir(
            path,
            args["recursive"] == true,
            &opts
        )?)),
        "mcp_resolve_path" => Ok(json!(mcp::display_path(&mcp::resolve_agent_path(
            path,
            opts.workspace.as_deref()
        )?))),
        "mcp_real_path" => Ok(json!(mcp::agent_real_path(path, &opts)?)),
        "mcp_read_file" => Ok(json!(mcp::agent_read_file(path, &opts)?)),
        "mcp_write_file" => {
            if args["overwrite"] == true {
                return Err("Use a new output name.".into());
            }
            let bytes = crate::decode_base64_strict(
                args["base64"].as_str().ok_or("Missing content")?,
                crate::MAX_EXPORT_FILE_BYTES,
            )?;
            Ok(json!(mcp::agent_write_file(
                path,
                &bytes,
                false,
                &opts,
                crate::write_file_safe
            )?))
        }
        _ => Err("Unknown drawing file operation.".into()),
    }
}

fn program(id: &str) -> Result<PathBuf, String> {
    let base = match id {
        "codex" => "codex",
        "claude" => "claude",
        "antigravity" => "agy",
        _ => return Err("Unknown provider".into()),
    };
    let path = find_cli(&ConnectEnv::from_process(), base)
        .ok_or_else(|| format!("{base} not found on PATH."))?;
    #[cfg(windows)]
    if path.extension().is_some_and(|s| s == "cmd") {
        // Use the native Codex executable installed by npm. Never interpolate a prompt into a shell.
        if id == "codex" {
            let platform = if cfg!(target_arch = "aarch64") {
                "arm64"
            } else {
                "x64"
            };
            let arch = std::env::consts::ARCH;
            let modules = path.parent().unwrap().join("node_modules/@openai");
            for parent in [modules.join("codex/node_modules/@openai"), modules] {
                for sub in ["bin", "codex"] {
                    let exe = parent.join(format!(
                        "codex-win32-{platform}/vendor/{arch}-pc-windows-msvc/{sub}/codex.exe"
                    ));
                    if exe.is_file() {
                        return Ok(exe);
                    }
                }
            }
        }
        return Err(format!("Install the native {base} CLI."));
    }
    Ok(path)
}

#[tauri::command(async)]
pub fn local_clients(provider: String) -> Result<Value, String> {
    enabled()?;
    let Ok(path) = program(&provider) else {
        return Ok(json!({"installed":false}));
    };
    let env = ConnectEnv::from_process();
    let run = |args: &[&str]| {
        run_cli(
            &path,
            &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            &env,
        )
    };
    let status = match provider.as_str() {
        "claude" => run(&["auth", "status", "--json"])
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|s| s["loggedIn"].as_bool()),
        "codex" => Some(run(&["login", "status"]).is_ok()),
        _ => None,
    };
    let models: Vec<String> = match provider.as_str() {
        // Older versions may lack the catalog command. Manual IDs and CLI defaults still work.
        "codex" => run(&["debug", "models"])
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|catalog| {
                catalog["models"].as_array().map(|models| {
                    models
                        .iter()
                        .filter(|model| model["visibility"] == "list")
                        .filter_map(|model| model["slug"].as_str().map(str::to_owned))
                        .take(100)
                        .collect()
                })
            })
            .unwrap_or_default(),
        "claude" => vec!["opus".into(), "sonnet".into(), "haiku".into()],
        "antigravity" => run(&["models"])
            .unwrap_or_default()
            .lines()
            .filter_map(|line| line.split_once('\t'))
            .map(|(id, _)| id.trim().to_owned())
            .take(100)
            .collect(),
        _ => vec![],
    };
    Ok(json!({"installed":true,"loggedIn":status,"models":models}))
}

#[tauri::command]
pub fn local_login(provider: String) -> Result<(), String> {
    enabled()?;
    let mut cmd = Command::new(program(&provider)?);
    match provider.as_str() {
        "claude" => cmd.args(["auth", "login"]),
        "antigravity" => cmd.args(["acp", "--login"]),
        _ => cmd.arg("login"),
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x10); // Official interactive login in its own console
    }
    let mut login = cmd.spawn().map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        let _ = login.wait();
    });
    Ok(())
}

#[derive(serde::Deserialize)]
pub struct Turn {
    provider: String,
    model: String,
    effort: String,
    prompt: String,
    image: Option<String>,
}

#[tauri::command]
pub fn local_prompt(state: State<'_, LocalAgent>, key: String, turn: Turn) -> Result<(), String> {
    let s = state.current(&key)?;
    let exe = program(&turn.provider)?;
    if turn.prompt.trim().is_empty()
        || turn.prompt.len() > 128 * 1024
        || turn.model.len() > 100
        || turn.model.starts_with('-')
        || !turn
            .model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.:/".contains(&b))
        || !matches!(
            turn.effort.as_str(),
            "" | "low" | "medium" | "high" | "xhigh"
        )
    {
        return Err("Invalid message, model or effort.".into());
    }
    if s.launched.swap(true, Ordering::SeqCst) {
        return Err("Already running.".into());
    }
    std::thread::spawn(move || {
        // The CLI can show its current directory to the model. Never put the pairing key in it.
        let dir =
            std::env::temp_dir().join(format!("desk2d-turn-{}-{}", std::process::id(), s.port));
        let result = std::fs::create_dir(&dir)
            .map_err(|e| e.to_string())
            .and_then(|_| {
                let result = run_turn(&s, turn, exe, &dir);
                // ACP stays alive after its final response and holds the directory open on Windows.
                // Reap the per-turn process before removing our own attachment and empty directory.
                if let Some(mut child) = s.child.lock().unwrap().take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                let _ = std::fs::remove_file(dir.join("reference.png"));
                let _ = std::fs::remove_dir(&dir);
                result
            });
        if let Err(e) = result {
            s.event("error", e);
        } else {
            s.event("done", true);
        }
    });
    Ok(())
}

fn run_turn(s: &Session, t: Turn, exe: PathBuf, dir: &std::path::Path) -> Result<(), String> {
    let mut cmd = Command::new(exe);
    cmd.current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let app = std::env::current_exe().map_err(|e| e.to_string())?;
    let code = s.code();
    let mut content = vec![json!({"type":"text","text":t.prompt})];
    let mut input = t.prompt.clone();
    if let Some(ref data) = t.image {
        let bytes = crate::decode_base64_strict(data, 8 * 1024 * 1024)?;
        if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err("Use a PNG image.".into());
        }
        match t.provider.as_str() {
            "codex"=>{std::fs::write(dir.join("reference.png"),bytes).map_err(|e|e.to_string())?;},
            "claude"=>content.push(json!({"type":"image","source":{"type":"base64","media_type":"image/png","data":data}})),
            _=>content.push(json!({"type":"image","mimeType":"image/png","data":data})),
        }
    }
    match t.provider.as_str() {
        "codex" => {
            cmd.args([
                "exec",
                "--ephemeral",
                "--ignore-user-config",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "--json",
            ]);
            let server=format!("mcp_servers.drawing={{command={},args=[\"--mcp\"],env={{DESK2D_PAIR=\"{}\"}},tool_timeout_sec=600,default_tools_approval_mode=\"approve\"}}",json!(app),code);
            cmd.arg("-c").arg(server);
            if t.image.is_some() {
                cmd.args(["--image", "reference.png"]);
            }
            if !t.model.is_empty() {
                cmd.arg("--model").arg(&t.model);
            }
            if !t.effort.is_empty() {
                cmd.arg("-c")
                    .arg(format!("model_reasoning_effort=\"{}\"", t.effort));
            }
            cmd.arg("-");
        }
        "claude" => {
            let config = json!({"mcpServers":{"drawing":{"command":app,"args":["--mcp"],"env":{"DESK2D_PAIR":code}}}});
            cmd.args([
                "-p",
                "--no-session-persistence",
                "--verbose",
                "--output-format",
                "stream-json",
                "--input-format",
                "stream-json",
                "--strict-mcp-config",
                "--mcp-config",
            ])
            .arg(config.to_string())
            .args([
                "--tools",
                "",
                "--allowedTools",
                "mcp__drawing",
                "--permission-mode",
                "dontAsk",
            ]);
            if !t.model.is_empty() {
                cmd.arg("--model").arg(&t.model);
            }
            if !t.effort.is_empty() {
                cmd.arg("--effort").arg(&t.effort);
            }
            input = json!({"type":"user","message":{"role":"user","content":content}}).to_string();
        }
        _ => {
            cmd.args(["acp", "--disable-telemetry", "--sandbox"]);
            input=json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"Desk2D","version":env!("CARGO_PKG_VERSION")}}}).to_string();
        }
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let mut stderr = child.stderr.take().unwrap();
    // Never forward CLI diagnostics, config, account identifiers or hidden reasoning to the transcript.
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut stderr, &mut std::io::sink());
    });
    {
        let mut slot = s.child.lock().unwrap();
        if s.stopped.load(Ordering::Acquire) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Stopped.".into());
        }
        *slot = Some(child);
    }
    let write = |pipe: &mut Option<std::process::ChildStdin>, line: &str| -> Result<(), String> {
        writeln!(pipe.as_mut().ok_or("Input closed")?, "{line}").map_err(|e| e.to_string())
    };
    write(&mut stdin, &input)?;
    if t.provider != "antigravity" {
        stdin.take();
    }
    let mut replied = false;
    let mut completed = false;
    let mut session = String::new();
    while let Some(line) = mcp::read_bounded_line(&mut stdout).map_err(|e| e.to_string())? {
        if s.stopped.load(Ordering::Acquire) {
            return Err("Stopped.".into());
        }
        let Ok(m) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let answer = match t.provider.as_str() {
            "claude" => {
                if m["type"] == "result" {
                    completed = true;
                    if m["is_error"] == true {
                        return Err(
                            "Claude Code failed. Check sign-in, model and usage limits.".into()
                        );
                    }
                    if !replied {
                        m["result"].as_str().map(str::to_owned)
                    } else {
                        None
                    }
                } else if m["type"] == "assistant" {
                    m["message"]["content"].as_array().map(|blocks| {
                        blocks
                            .iter()
                            .filter(|v| v["type"] == "text")
                            .filter_map(|v| v["text"].as_str())
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                } else {
                    None
                }
            }
            "codex" => {
                if m["type"] == "turn.completed" {
                    completed = true;
                }
                if m["type"] == "turn.failed" {
                    return Err("Codex failed. Check sign-in, model and usage limits.".into());
                }
                if m["type"] == "item.completed" && m["item"]["type"] == "agent_message" {
                    m["item"]["text"].as_str().map(str::to_owned)
                } else {
                    None
                }
            }
            _ => {
                let send = |pipe: &mut Option<std::process::ChildStdin>, v: Value| {
                    write(pipe, &v.to_string())
                };
                if !m["method"].is_null() && !m["id"].is_null() {
                    // ACP tool titles are display text, never an authorization decision.
                    let tool = &m["params"]["toolCall"];
                    let title = tool["title"].as_str().unwrap_or("");
                    if m["method"] != "session/request_permission" {
                        send(
                            &mut stdin,
                            json!({"jsonrpc":"2.0","id":m["id"],"error":{"code":-32601,"message":"Unsupported client method"}}),
                        )?;
                        continue;
                    }
                    let option = m["params"]["options"]
                        .as_array()
                        .and_then(|opts| opts.iter().find(|o| o["kind"] == "allow_once"));
                    let outcome = match option {
                        Some(o) if !title.is_empty() => {
                            let (tx, rx) = sync_channel(1);
                            *s.permission.lock().unwrap() = Some(tx);
                            s.event(
                                "permission",
                                title
                                    .chars()
                                    .take(400)
                                    .collect::<String>()
                                    .replace(&code, "[Desk2D]"),
                            );
                            let allow = rx
                                .recv_timeout(Duration::from_secs(120))
                                .map_err(|_| "Permission request expired.")?;
                            if allow {
                                json!({"outcome":"selected","optionId":o["optionId"]})
                            } else {
                                json!({"outcome":"cancelled"})
                            }
                        }
                        _ => json!({"outcome":"cancelled"}),
                    };
                    send(
                        &mut stdin,
                        json!({"jsonrpc":"2.0","id":m["id"],"result":{"outcome":outcome}}),
                    )?;
                    continue;
                }
                if !m["error"].is_null() {
                    return Err(
                        "Antigravity rejected the session. Check login, model and quota.".into(),
                    );
                }
                let prompt = |session: &str| json!({"jsonrpc":"2.0","id":4,"method":"session/prompt","params":{"sessionId":session,"prompt":content}});
                match m["id"].as_u64() {
                    Some(1) => send(
                        &mut stdin,
                        json!({"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":dir,"mcpServers":[{"name":"drawing","command":app,"args":["--mcp"],"env":[{"name":"DESK2D_PAIR","value":code}]}]}}),
                    )?,
                    Some(2) => {
                        session = m["result"]["sessionId"]
                            .as_str()
                            .ok_or("No Antigravity session.")?
                            .to_owned();
                        if t.model.is_empty() {
                            send(&mut stdin, prompt(&session))?;
                        } else {
                            send(
                                &mut stdin,
                                json!({"jsonrpc":"2.0","id":3,"method":"session/set_model","params":{"sessionId":session,"modelId":t.model}}),
                            )?;
                        }
                    }
                    Some(3) => send(&mut stdin, prompt(&session))?,
                    Some(4) => {
                        completed = m["result"]["stopReason"] == "end_turn";
                        break;
                    }
                    _ => {}
                }
                let update = &m["params"]["update"];
                if update["sessionUpdate"] == "agent_message_chunk" {
                    update["content"]["text"].as_str().map(str::to_owned)
                } else {
                    None
                }
            }
        };
        if let Some(text) = answer.filter(|v| !v.is_empty()) {
            replied = true;
            s.event(
                "text",
                text.replace(&code, "[Desk2D]").replace(&s.key, "[Desk2D]"),
            );
        }
    }
    if replied && !completed {
        return Err(
            "The AI client stopped before finishing. Check the last CAD steps before retrying."
                .into(),
        );
    }
    if !replied {
        return Err(format!(
            "{} returned no answer. Check login, model, quota and CLI version.",
            t.provider
        ));
    }
    Ok(())
}
