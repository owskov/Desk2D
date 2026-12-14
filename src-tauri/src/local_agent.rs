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
    // Chat pairs with the current executable for this turn only. Persistent external
    // registration still requires a stable install path (see mcp_connect).
    if !mcp::mcp_compiled() {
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

#[derive(Clone, Copy, Default, PartialEq, Debug, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Access {
    #[default]
    Drawing,
    Web,
    Full,
}

#[derive(serde::Deserialize)]
pub struct Turn {
    #[serde(default)]
    access: Access,
    #[serde(default)]
    guide: bool,
    #[serde(default, rename = "nativeFolder")]
    native_folder: bool,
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
    if turn.guide && turn.access == Access::Full {
        return Err("Choose Desk2D Only or Web for guided help.".into());
    }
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

#[tauri::command(async)]
pub fn local_open_source(app: tauri::AppHandle, url: String) -> Result<bool, String> {
    enabled()?;
    let parsed = tauri::Url::parse(&url).map_err(|_| "Invalid link")?;
    if url.len() > 4096 || !matches!(parsed.scheme(), "https" | "http") || parsed.host_str().is_none()
        || !parsed.username().is_empty() || parsed.password().is_some() || url.chars().any(char::is_control) {
        return Err("Only web links without embedded login details can be opened.".into());
    }
    if !app.dialog().message(format!("Open in your browser?\n{}",parsed.as_str()))
        .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel).blocking_show() {
        return Ok(false);
    }
    if !crate::win_assoc::open_external_url_shell(parsed.as_str()) { return Err("Could not open browser.".into()); }
    Ok(true)
}

fn public_reference(addr: std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match addr {
        IpAddr::V4(v) => {
            let [a,b,c,_] = v.octets();
            !v.is_private() && !v.is_loopback() && !v.is_link_local() && !v.is_documentation()
                && a > 0 && a < 224 && !(a == 100 && (64..128).contains(&b))
                && !(a == 198 && (b == 18 || b == 19)) && !(a == 192 && b == 0 && c == 0)
        }
        IpAddr::V6(v) => (v.segments()[0] & 0xe000) == 0x2000
            && !matches!(v.segments()[0..2], [0x2001, 0x0db8] | [0x2001, 0] | [0x2002, _]),
    }
}

fn reference_url(raw: &str) -> Result<tauri::Url, String> {
    let url = tauri::Url::parse(raw).map_err(|_| "Invalid reference URL.")?;
    if raw.len() > 4096 || url.scheme() != "https" || url.port().is_some() ||
        !url.username().is_empty() || url.password().is_some() || !url.domain().is_some_and(|s| s.contains('.'))
        || raw.chars().any(char::is_control) {
        return Err("Use a direct public HTTPS link without login details.".into());
    }
    Ok(url)
}

#[tauri::command]
pub async fn local_reference(app: tauri::AppHandle, url: String) -> Result<tauri::ipc::Response, String> {
    enabled()?;
    let parsed = reference_url(&url)?;
    let domain = parsed.domain().ok_or("Missing domain.")?.to_owned();
    let addresses = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<std::net::SocketAddr>,String> {
        use std::net::ToSocketAddrs;
        if !app.dialog().message(format!("Download a reference from {domain}?\n{url}\nReview it before sending to the AI provider."))
            .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel).blocking_show() { return Ok(vec![]); }
        let addrs: Vec<_> = (domain.as_str(),443).to_socket_addrs().map_err(|_| "Cannot resolve source.")?.collect();
        if addrs.is_empty() || !addrs.iter().all(|a| public_reference(a.ip())) { return Err("Only public sources can be downloaded.".into()); }
        Ok(addrs)
    }).await.map_err(|_| "Reference dialog closed.")??;
    if addresses.is_empty() { return Ok(tauri::ipc::Response::new(Vec::<u8>::new())); }
    fetch_reference(parsed, &addresses).await.map(tauri::ipc::Response::new)
}

async fn fetch_reference(parsed: tauri::Url, addresses: &[std::net::SocketAddr]) -> Result<Vec<u8>, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
        .resolve_to_addrs(parsed.domain().ok_or("Missing domain.")?, addresses).timeout(Duration::from_secs(25))
        .build().map_err(|_| "Cannot start download.")?;
    let mut res = client.get(parsed).send().await.map_err(|_| "Download failed. Use a public direct link.")?;
    const MAX: usize = 12 * 1024 * 1024;
    if !res.status().is_success() || res.content_length().is_some_and(|n| n > MAX as u64) {
        return Err("Use a direct file link under 12 MB. Redirects and login pages are unsupported.".into());
    }
    let mut data = Vec::new();
    while let Some(bytes) = res.chunk().await.map_err(|_| "Download interrupted.")? {
        if data.len() + bytes.len() > MAX { return Err("Reference exceeds 12 MB.".into()); }
        data.extend_from_slice(&bytes);
    }
    if !(data.starts_with(b"%PDF-") || data.starts_with(b"\x89PNG\r\n\x1a\n") || data.starts_with(b"\xff\xd8\xff")
        || data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP")) {
        return Err("Use a PDF, PNG, JPEG or WebP link.".into());
    }
    Ok(data)
}

fn access_args(cmd: &mut Command, provider: &str, access: Access) {
    let full = access == Access::Full;
    let web = access != Access::Drawing;
    match provider {
        "codex" => {
            cmd.args(["exec", "--ephemeral", "--skip-git-repo-check", "--json"]);
            if !full {
                cmd.args(["--ignore-user-config", "--sandbox", "read-only", "-c", "features.shell_tool=false",
                    "-c", "features.unified_exec=false"]);
            } else {
                cmd.args(["--sandbox", "workspace-write"]);
            }
            cmd.args(["-c", if web { "web_search=\"live\"" } else { "web_search=\"disabled\"" }]);
        }
        "claude" => {
            if full {
                cmd.args(["--permission-mode", "default", "--permission-prompt-tool", "stdio"]);
            } else {
                cmd.args(["--strict-mcp-config", "--tools", if web { "WebSearch,WebFetch" } else { "" },
                    "--permission-mode", "dontAsk"]);
            }
            cmd.args(["--allowedTools", if access == Access::Web { "mcp__drawing,WebSearch,WebFetch" } else { "mcp__drawing" }]);
        }
        _ => {
            if !full {
                let mut deny = vec!["command(*)","write_file(*)","read_file(*)","execute_url(*)","download_url(*)"];
                if !web { deny.push("read_url(*)"); }
                cmd.arg("--settings").arg(json!({"permissions":{"deny":deny}}).to_string());
            }
            cmd.args(["acp", "--disable-telemetry", "--sandbox"]);
            if !full { cmd.arg("--include-default-customizations=false"); }
        }
    }
}

fn acp_permitted(tool: &Value, access: Access) -> bool {
    if access == Access::Full { return true; }
    match tool["name"].as_str() {
        Some("call_mcp_tool") => {
            let input = &tool["rawInput"];
            input["ServerName"] == "drawing" && input["ToolName"].as_str().is_some_and(|n| n.starts_with("cad_"))
        }
        Some("search_web" | "read_url_content" | "view_content_chunk") => access == Access::Web,
        _ => false,
    }
}

fn ask_once(s: &Session, detail: &str) -> Result<bool, String> {
    let (tx, rx) = sync_channel(1);
    *s.permission.lock().unwrap() = Some(tx);
    if s.stopped.load(Ordering::Acquire) { return Ok(false); }
    s.event("permission", detail.replace(&s.code(), "[Desk2D]").replace(&s.key, "[Desk2D]").chars().take(2000).collect::<String>());
    rx.recv_timeout(Duration::from_secs(120)).map_err(|_| "Permission request expired.".into())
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
    access_args(&mut cmd, &t.provider, t.access);
    if t.native_folder {
        let options = s.opts.lock().unwrap();
        if t.access != Access::Full || options.read_only {
            return Err("Direct workspace access requires Full Agent and a writable folder.".into());
        }
        cmd.arg("--add-dir").arg(options.workspace.as_ref().ok_or("Select a folder first.")?);
    }
    match t.provider.as_str() {
        "codex" => {
            // Full Agent also loads the user's standalone Desk2D server. It opens a
            // different window. Disable only that registration for this child process.
            if t.access == Access::Full {
                let standalone = crate::mcp_connect::codex_status(&crate::mcp_connect::ConnectEnv::from_process());
                if standalone.command.is_some() && standalone.args.iter().any(|a| a == "--mcp") && !standalone.disabled {
                    cmd.args(["-c", "mcp_servers.desk2d.enabled=false"]);
                }
            }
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
                "--mcp-config",
            ])
            .arg(config.to_string());
            if !t.model.is_empty() {
                cmd.arg("--model").arg(&t.model);
            }
            if !t.effort.is_empty() {
                cmd.arg("--effort").arg(&t.effort);
            }
            input = json!({"type":"user","message":{"role":"user","content":content}}).to_string();
        }
        _ => {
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
    let interactive_claude = t.provider == "claude" && t.access == Access::Full;
    if t.provider != "antigravity" && !interactive_claude {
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
                if interactive_claude && m["type"] == "control_request" {
                    let request = &m["request"];
                    let tool = request["tool_name"].as_str().unwrap_or("");
                    let detail = format!("{}\n{}", tool, request["input"]);
                    let allow = request["subtype"] == "can_use_tool" && !tool.is_empty() && detail.len() <= 2000 && ask_once(s, &detail)?;
                    let answer = if allow { json!({"behavior":"allow","updatedInput":request["input"]}) }
                        else { json!({"behavior":"deny","message":"Permission not granted."}) };
                    write(&mut stdin, &json!({"type":"control_response","response":{"subtype":"success",
                        "request_id":m["request_id"], "response":answer}}).to_string())?;
                    continue;
                }
                if m["type"] == "result" {
                    stdin.take();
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
                    if m["message"]["content"].as_array().is_some_and(|blocks| blocks.iter().any(|b| b["type"] == "tool_use" && matches!(b["name"].as_str(), Some("WebSearch" | "WebFetch")))) {
                        s.event("action", "Claude · Web search");
                    }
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
                if m["type"] == "item.completed" && m["item"]["type"] == "web_search" {
                    s.event("action", "Codex · Web search");
                }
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
                            let allow = acp_permitted(tool, t.access) && ask_once(s, title)?;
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
                if update["sessionUpdate"] == "tool_call" && matches!(update["name"].as_str(), Some("search_web" | "read_url_content")) {
                    s.event("action", "Antigravity · Web / search");
                }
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

#[cfg(test)]
mod tests {
    use super::*;
    fn flags(provider: &str, level: Access) -> Vec<String> {
        let mut cmd = Command::new("client");
        access_args(&mut cmd,provider,level);
        cmd.get_args().map(|a| a.to_string_lossy().to_string()).collect()
    }
    #[test]
    fn default_scope_is_restricted_and_invalid_levels_do_not_run() {
        let mut turn = json!({"provider":"codex","model":"","effort":"","prompt":"Hello"});
        assert_eq!(serde_json::from_value::<Turn>(turn.clone()).unwrap().access,Access::Drawing);
        turn["access"] = json!("anything");
        assert!(serde_json::from_value::<Turn>(turn).is_err());
        for level in [Access::Drawing,Access::Web,Access::Full] {
            let codex = flags("codex",level);
            let claude = flags("claude",level);
            let agy = flags("antigravity",level);
            let restricted = level != Access::Full;
            assert_eq!(codex.contains(&"--ignore-user-config".into()),restricted);
            assert_eq!(codex.contains(&"features.shell_tool=false".into()),restricted);
            assert_eq!(codex.contains(&"web_search=\"disabled\"".into()),level == Access::Drawing);
            assert_eq!(claude.contains(&"--strict-mcp-config".into()),restricted);
            assert_eq!(claude.contains(&"WebSearch,WebFetch".into()),level == Access::Web);
            assert_eq!(claude.contains(&"--permission-prompt-tool".into()),!restricted);
            assert!(agy.contains(&"--sandbox".into()));
            assert_eq!(agy.contains(&"--include-default-customizations=false".into()),restricted);
        }
    }

    #[test]
    fn acp_permissions_follow_structured_tool_and_server_names() {
        let mut tool = json!({"name":"call_mcp_tool","kind":"execute","title":"cad_add_entities","rawInput":{"ServerName":"drawing","ToolName":"cad_add_entities"}});
        assert!(acp_permitted(&tool, Access::Drawing));
        tool["rawInput"]["ServerName"] = json!("another");
        assert!(!acp_permitted(&tool, Access::Web));
        assert!(acp_permitted(&tool, Access::Full));
        tool["name"] = json!("search_web");
        assert!(!acp_permitted(&tool, Access::Drawing));
        assert!(acp_permitted(&tool, Access::Web));
        tool["name"] = json!("run_command");
        assert!(!acp_permitted(&tool, Access::Web));
    }

    #[test]
    #[ignore = "Opt-in network check against the public W3C test PDF"]
    fn fetch_public_test_pdf() {
        use std::net::ToSocketAddrs;
        let url = reference_url("https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf").unwrap();
        let addrs: Vec<_> = (url.domain().unwrap(),443).to_socket_addrs().unwrap().collect();
        assert!(!addrs.is_empty() && addrs.iter().all(|a| public_reference(a.ip())));
        let bytes = tauri::async_runtime::block_on(fetch_reference(url, &addrs)).unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
    }

    #[test]
    fn references_use_public_https_only() {
        for url in ["file:///tmp/file", "https://localhost/a.pdf","https://127.0.0.1/a.pdf","http://example.org/a.pdf","https://example.org:8080/a.pdf"] {
            assert!(reference_url(url).is_err());
        }
        assert!(reference_url("https://example.org/file.pdf").is_ok());
        for addr in ["127.0.0.1","10.0.0.1","172.16.0.1","169.254.1.1","::1","fc00::1","::ffff:127.0.0.1"] {
            assert!(!public_reference(addr.parse().unwrap()));
        }
    }
}
