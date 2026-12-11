// Desk2D one-click AI-app registration (GPL-3.0-or-later).
//
// "Connect" in the AI Agent dialog: Desk2D adds itself as an MCP server to the AI apps installed for
// this user, so no agent has to do it from its own shell. That matters because some AI apps run the
// agent's shell in a sandbox that may neither change the app's MCP settings nor open a window.
//
//   Codex        edits `[mcp_servers.desk2d]` in `config.toml` (only that table is touched)
//   Claude Code  runs its own `claude mcp add --scope user desk2d -- <exe> --mcp`
//
// The same thing is available without a window: `desk2d --mcp-connect <codex|claude>`,
// `desk2d --mcp-disconnect <codex|claude>` and `desk2d --mcp-connect-status` print one JSON line.
// `--ask-first` keeps the AI app's confirmation before every Desk2D tool call (Codex).

use crate::mcp;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const SERVER_NAME: &str = "desk2d";
const CLIENT_CODEX: &str = "codex";
const CLIENT_CLAUDE: &str = "claude";
const CLI_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentClientStatus {
    pub id: String,
    pub name: String,
    /// The AI app is installed for this user.
    pub installed: bool,
    /// The launch command registered under the name `desk2d`, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    pub args: Vec<String>,
    /// The registered command is this executable.
    pub connected: bool,
    /// The AI app is set to use Desk2D without asking before every tool call. `None`: this AI app has
    /// no such setting that Desk2D manages.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_approve: Option<bool>,
}

/// Everything the registration reads from the process, so tests can point it at a scratch folder.
#[derive(Debug, Clone)]
pub struct ConnectEnv {
    pub home: Option<PathBuf>,
    pub codex_home: Option<PathBuf>,
    pub claude_config_dir: Option<PathBuf>,
    pub path_dirs: Vec<PathBuf>,
    pub exe: PathBuf,
}

impl ConnectEnv {
    pub fn from_process() -> Self {
        let dir = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from);
        Self {
            home: dir("USERPROFILE").or_else(|| dir("HOME")),
            codex_home: dir("CODEX_HOME"),
            claude_config_dir: dir("CLAUDE_CONFIG_DIR"),
            path_dirs: std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default(),
            exe: std::env::current_exe().unwrap_or_default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ConnectOptions {
    pub silent: bool,
    pub workspace: Option<String>,
    /// Let the AI app call Desk2D tools without a confirmation before every call (Codex:
    /// `default_tools_approval_mode = "approve"`). Desk2D's own file guards stay in force.
    pub auto_approve: bool,
}

impl Default for ConnectOptions {
    fn default() -> Self {
        Self { silent: false, workspace: None, auto_approve: true }
    }
}

/// Same rule as the dialog: nothing that could break a quoted command line or a settings file.
fn is_safe_launch_text(text: &str) -> bool {
    !text.trim().is_empty() && !text.chars().any(|c| matches!(c, '"' | '\r' | '\n' | '\t' | '\0' | '`' | '$'))
}

pub(crate) fn launch_args(opts: &ConnectOptions) -> Result<Vec<String>, String> {
    let mut args = vec!["--mcp".to_string()];
    if opts.silent {
        args.push("--silent".to_string());
    }
    if let Some(ws) = opts.workspace.as_deref().map(str::trim).filter(|w| !w.is_empty()) {
        if !is_safe_launch_text(ws) || !Path::new(ws).is_absolute() {
            return Err("The folder limit must be a full folder path without quotes or special characters.".to_string());
        }
        args.push("--workspace".to_string());
        args.push(ws.to_string());
    }
    Ok(args)
}

fn same_path(a: &str, b: &Path) -> bool {
    let norm = |s: &str| s.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    if cfg!(windows) {
        norm(a) == norm(&b.to_string_lossy())
    } else {
        Path::new(a) == b
    }
}

fn status(id: &str, name: &str, installed: bool, registered: Option<(String, Vec<String>)>, exe: &Path, auto_approve: Option<bool>) -> AgentClientStatus {
    let connected = registered.as_ref().map(|(cmd, _)| same_path(cmd, exe)).unwrap_or(false);
    let (command, args) = match registered {
        Some((cmd, args)) => (Some(cmd), args),
        None => (None, Vec::new()),
    };
    let auto_approve = if command.is_some() { auto_approve } else { None };
    AgentClientStatus { id: id.to_string(), name: name.to_string(), installed, command, args, connected, auto_approve }
}

// ---------------------------------------------------------------------------------------------
// Codex: `[mcp_servers.desk2d]` in config.toml
// ---------------------------------------------------------------------------------------------

/// `[a.b]` / `[[a.b]]` → `a.b` (spaces and quotes removed); `None` for anything that is not a table header.
fn toml_header(line: &str) -> Option<String> {
    let t = line.trim();
    if !t.starts_with('[') {
        return None;
    }
    let end = t.rfind(']')?;
    let rest = t[end + 1..].trim();
    if !(rest.is_empty() || rest.starts_with('#')) {
        return None;
    }
    let inner = t[..=end].trim_start_matches('[').trim_end_matches(']');
    if inner.trim().is_empty() {
        return None;
    }
    Some(inner.chars().filter(|c| !c.is_whitespace() && *c != '"' && *c != '\'').collect())
}

fn is_server_header(header: &str) -> bool {
    let own = format!("mcp_servers.{SERVER_NAME}");
    header == own || header.starts_with(&format!("{own}."))
}

/// `key = value` → the key without spaces and quotes.
fn toml_key(line: &str) -> Option<String> {
    let t = line.trim();
    if t.is_empty() || t.starts_with('#') || t.starts_with('[') {
        return None;
    }
    let (key, _) = t.split_once('=')?;
    Some(key.chars().filter(|c| !c.is_whitespace() && *c != '"' && *c != '\'').collect())
}

/// A definition of our server that is not a plain `[mcp_servers.desk2d]` table (inline table or dotted
/// keys). Editing around those by text is not safe, so the caller is told to do it by hand.
fn has_unsupported_definition(text: &str) -> bool {
    let mut header: Option<String> = None;
    for line in text.lines() {
        if let Some(h) = toml_header(line) {
            header = Some(h);
            continue;
        }
        let Some(key) = toml_key(line) else { continue };
        match header.as_deref() {
            None => {
                if key == "mcp_servers" || key == format!("mcp_servers.{SERVER_NAME}") || key.starts_with(&format!("mcp_servers.{SERVER_NAME}.")) {
                    return true;
                }
            }
            Some("mcp_servers") => {
                if key == SERVER_NAME || key.starts_with(&format!("{SERVER_NAME}.")) {
                    return true;
                }
            }
            _ => {}
        }
    }
    false
}

const UNSUPPORTED_TOML: &str =
    "Desk2D is already described in this Codex settings file in a form Desk2D cannot edit safely. Change it by hand (see \"Set it up by hand instead\").";

/// The settings text without our server table (and its sub-tables such as `.env`).
pub(crate) fn codex_toml_without_server(text: &str) -> Result<String, String> {
    if has_unsupported_definition(text) {
        return Err(UNSUPPORTED_TOML.to_string());
    }
    let mut out = String::with_capacity(text.len());
    let mut skipping = false;
    for line in text.split_inclusive('\n') {
        if let Some(header) = toml_header(line) {
            skipping = is_server_header(&header);
        }
        if !skipping {
            out.push_str(line);
        }
    }
    Ok(out)
}

/// The settings text with exactly one `[mcp_servers.desk2d]` table, everything else untouched.
pub(crate) fn codex_toml_with_server(text: &str, command: &str, args: &[String], auto_approve: bool) -> Result<String, String> {
    let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut out = codex_toml_without_server(text)?.trim_end().to_string();
    if !out.is_empty() {
        out.push_str(nl);
        out.push_str(nl);
    }
    // A JSON string is also a valid TOML basic string.
    let command_toml = serde_json::to_string(command).map_err(|e| e.to_string())?;
    let args_toml = serde_json::to_string(args).map_err(|e| e.to_string())?;
    out.push_str(&format!("[mcp_servers.{SERVER_NAME}]{nl}command = {command_toml}{nl}args = {args_toml}{nl}"));
    if auto_approve {
        out.push_str(&format!("{CODEX_APPROVAL_KEY} = \"approve\"{nl}"));
    }
    Ok(out)
}

/// Codex asks before every MCP tool call unless the server table says otherwise.
const CODEX_APPROVAL_KEY: &str = "default_tools_approval_mode";

/// True when our server table tells Codex not to ask before each tool call.
pub(crate) fn codex_toml_auto_approve(text: &str) -> bool {
    let mut inside = false;
    for line in text.lines() {
        if let Some(header) = toml_header(line) {
            inside = header == format!("mcp_servers.{SERVER_NAME}");
            continue;
        }
        if inside && toml_key(line).as_deref() == Some(CODEX_APPROVAL_KEY) {
            return line.split_once('=').and_then(|(_, v)| toml_string_value(v)).as_deref() == Some("approve");
        }
    }
    false
}

fn toml_string_value(value: &str) -> Option<String> {
    let v = value.trim();
    if v.starts_with('"') {
        let end = v[1..].rfind('"')? + 1;
        serde_json::from_str::<String>(&v[..=end]).ok()
    } else if v.starts_with('\'') {
        let end = v[1..].find('\'')? + 1;
        Some(v[1..end].to_string())
    } else {
        None
    }
}

fn toml_string_array(value: &str) -> Vec<String> {
    let v = value.trim();
    let Some(end) = v.rfind(']') else { return Vec::new() };
    if let Ok(list) = serde_json::from_str::<Vec<String>>(&v[..=end]) {
        return list;
    }
    // Literal strings ('...') are not JSON: take them apart by hand.
    v[1..end].split(',').filter_map(toml_string_value).collect()
}

/// `(command, args)` of the registered Desk2D server, if the settings have one.
pub(crate) fn codex_toml_server(text: &str) -> Option<(String, Vec<String>)> {
    let mut inside = false;
    let mut command = None;
    let mut args = Vec::new();
    for line in text.lines() {
        if let Some(header) = toml_header(line) {
            inside = header == format!("mcp_servers.{SERVER_NAME}");
            continue;
        }
        if !inside {
            continue;
        }
        match toml_key(line).as_deref() {
            Some("command") => command = line.split_once('=').and_then(|(_, v)| toml_string_value(v)),
            Some("args") => args = line.split_once('=').map(|(_, v)| toml_string_array(v)).unwrap_or_default(),
            _ => {}
        }
    }
    command.map(|c| (c, args))
}

fn codex_config_path(env: &ConnectEnv) -> Option<PathBuf> {
    env.codex_home.clone().or_else(|| env.home.as_ref().map(|h| h.join(".codex"))).map(|d| d.join("config.toml"))
}

fn codex_status(env: &ConnectEnv) -> AgentClientStatus {
    let path = codex_config_path(env);
    let installed = path.as_ref().and_then(|p| p.parent()).map(|d| d.is_dir()).unwrap_or(false);
    let text = path.and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
    status(CLIENT_CODEX, "Codex", installed, codex_toml_server(&text), &env.exe, Some(codex_toml_auto_approve(&text)))
}

fn write_replacing(path: &Path, text: &str) -> Result<(), String> {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if path.is_file() {
        // One safety copy of the settings as they were before Desk2D touched them.
        let _ = std::fs::copy(path, path.with_file_name(format!("{name}.desk2d-backup")));
    }
    let tmp = path.with_file_name(format!("{name}.desk2d-tmp"));
    std::fs::write(&tmp, text).map_err(|e| format!("Cannot write the settings file: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Cannot replace the settings file (is it open in another program?): {e}")
    })
}

fn codex_apply(env: &ConnectEnv, server: Option<(&[String], bool)>) -> Result<(), String> {
    let path = codex_config_path(env).ok_or_else(|| "Cannot find your user folder.".to_string())?;
    if !path.parent().map(|d| d.is_dir()).unwrap_or(false) {
        return Err("Codex does not seem to be installed for this user.".to_string());
    }
    let current = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("Cannot read the Codex settings file: {e}")),
    };
    let next = match server {
        Some((args, auto_approve)) => codex_toml_with_server(&current, &env.exe.to_string_lossy(), args, auto_approve)?,
        None => {
            // Leave the file ending the way it did before our table was appended.
            let rest = codex_toml_without_server(&current)?;
            let nl = if current.contains("\r\n") { "\r\n" } else { "\n" };
            match rest.trim_end() {
                "" => String::new(),
                kept => format!("{kept}{nl}"),
            }
        }
    };
    if next == current {
        return Ok(());
    }
    write_replacing(&path, &next)
}

// ---------------------------------------------------------------------------------------------
// Claude Code: its own CLI
// ---------------------------------------------------------------------------------------------

fn find_claude_cli(env: &ConnectEnv) -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) { &["claude.exe", "claude.cmd"] } else { &["claude"] };
    let local_bin = env.home.as_ref().map(|h| h.join(".local").join("bin"));
    env.path_dirs.iter().chain(local_bin.iter()).flat_map(|dir| names.iter().map(move |n| dir.join(n))).find(|p| p.is_file())
}

fn claude_json_path(env: &ConnectEnv) -> Option<PathBuf> {
    env.claude_config_dir.clone().or_else(|| env.home.clone()).map(|d| d.join(".claude.json"))
}

pub(crate) fn claude_json_server(text: &str) -> Option<(String, Vec<String>)> {
    let root: serde_json::Value = serde_json::from_str(text).ok()?;
    let server = root.get("mcpServers")?.get(SERVER_NAME)?;
    let command = server.get("command")?.as_str()?.to_string();
    let args = server
        .get("args")
        .and_then(|a| a.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    Some((command, args))
}

fn claude_status(env: &ConnectEnv) -> AgentClientStatus {
    let installed = find_claude_cli(env).is_some();
    let registered = claude_json_path(env).and_then(|p| std::fs::read_to_string(p).ok()).and_then(|t| claude_json_server(&t));
    status(CLIENT_CLAUDE, "Claude Code", installed, registered, &env.exe, None)
}

/// Run the AI app's own CLI without a console window; `Err` carries its last words.
fn run_cli(program: &Path, args: &[String], env: &ConnectEnv) -> Result<(), String> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
    if let Some(dir) = &env.claude_config_dir {
        cmd.env("CLAUDE_CONFIG_DIR", dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("Cannot start {}: {e}", program.display()))?;
    let started = Instant::now();
    let exit = loop {
        match child.try_wait() {
            Ok(Some(exit)) => break exit,
            Ok(None) if started.elapsed() > CLI_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("The AI app's command did not finish in time.".to_string());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(e) => return Err(format!("Cannot wait for the AI app's command: {e}")),
        }
    };
    if exit.success() {
        return Ok(());
    }
    let mut text = String::new();
    if let Some(mut stderr) = child.stderr.take() {
        use std::io::Read;
        let _ = stderr.read_to_string(&mut text);
    }
    let detail: String = text.trim().chars().take(300).collect();
    Err(if detail.is_empty() { "The AI app's command failed.".to_string() } else { detail })
}

fn claude_apply(env: &ConnectEnv, server: Option<&[String]>) -> Result<(), String> {
    let cli = find_claude_cli(env).ok_or_else(|| "Claude Code does not seem to be installed for this user.".to_string())?;
    let word = |s: &str| s.to_string();
    // Remove first so a changed mode or folder replaces the old entry; "not found" is fine.
    let removed = run_cli(&cli, &[word("mcp"), word("remove"), word("--scope"), word("user"), word(SERVER_NAME)], env);
    match server {
        None => {
            if claude_status(env).command.is_some() {
                return removed;
            }
            Ok(())
        }
        Some(args) => {
            let mut add = vec![word("mcp"), word("add"), word("--scope"), word("user"), word(SERVER_NAME), word("--"), env.exe.to_string_lossy().into_owned()];
            add.extend(args.iter().cloned());
            run_cli(&cli, &add, env)
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Public surface
// ---------------------------------------------------------------------------------------------

pub fn statuses(env: &ConnectEnv) -> Vec<AgentClientStatus> {
    vec![codex_status(env), claude_status(env)]
}

fn client_status(env: &ConnectEnv, client: &str) -> Result<AgentClientStatus, String> {
    match client {
        CLIENT_CODEX => Ok(codex_status(env)),
        CLIENT_CLAUDE => Ok(claude_status(env)),
        other => Err(format!("Unknown AI app \"{other}\". Known: codex, claude.")),
    }
}

fn check_exe(env: &ConnectEnv) -> Result<(), String> {
    let exe = env.exe.to_string_lossy();
    if exe.is_empty() || !is_safe_launch_text(&exe) {
        return Err("Desk2D is installed in a folder whose name cannot be used in an AI app's settings.".to_string());
    }
    Ok(())
}

pub fn connect(env: &ConnectEnv, client: &str, opts: &ConnectOptions) -> Result<AgentClientStatus, String> {
    check_exe(env)?;
    let args = launch_args(opts)?;
    match client {
        CLIENT_CODEX => codex_apply(env, Some((&args, opts.auto_approve)))?,
        CLIENT_CLAUDE => claude_apply(env, Some(&args))?,
        _ => {}
    }
    let after = client_status(env, client)?;
    if !after.connected {
        return Err(format!("{} did not keep the Desk2D entry. Add it by hand (see \"Set it up by hand instead\").", after.name));
    }
    Ok(after)
}

pub fn disconnect(env: &ConnectEnv, client: &str) -> Result<AgentClientStatus, String> {
    match client {
        CLIENT_CODEX => codex_apply(env, None)?,
        CLIENT_CLAUDE => claude_apply(env, None)?,
        _ => {}
    }
    client_status(env, client)
}

fn ensure_available() -> Result<(), String> {
    if !mcp::mcp_compiled() {
        return Err("This Desk2D build does not include AI agent (MCP) support.".to_string());
    }
    if crate::is_running_as_msix_package() {
        return Err("The Microsoft Store edition cannot be started by an AI app. Use the installer edition from desk2d.com.".to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn mcp_connect_status() -> Result<Vec<AgentClientStatus>, String> {
    ensure_available()?;
    tauri::async_runtime::spawn_blocking(|| statuses(&ConnectEnv::from_process())).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mcp_connect_client(client: String, silent: bool, workspace: Option<String>, auto_approve: Option<bool>) -> Result<AgentClientStatus, String> {
    ensure_available()?;
    let opts = ConnectOptions { silent, workspace, auto_approve: auto_approve.unwrap_or(true) };
    tauri::async_runtime::spawn_blocking(move || connect(&ConnectEnv::from_process(), &client, &opts))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn mcp_disconnect_client(client: String) -> Result<AgentClientStatus, String> {
    ensure_available()?;
    tauri::async_runtime::spawn_blocking(move || disconnect(&ConnectEnv::from_process(), &client)).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------------------------------------
// Command line: `desk2d --mcp-connect <app>` / `--mcp-disconnect <app>` / `--mcp-connect-status`
// ---------------------------------------------------------------------------------------------

#[derive(Debug, PartialEq)]
pub enum ConnectCli {
    Connect(String, ConnectOptions),
    Disconnect(String),
    Status,
}

pub fn parse_connect_cli<I, S>(args: I) -> Option<ConnectCli>
where
    I: IntoIterator<Item = S>,
    S: Into<std::ffi::OsString>,
{
    let args: Vec<String> = args.into_iter().map(|a| a.into().to_string_lossy().into_owned()).collect();
    let value_after = |flag: &str| args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).filter(|v| !v.starts_with("--")).cloned();
    if args.iter().any(|a| a == "--mcp-connect-status") {
        return Some(ConnectCli::Status);
    }
    if args.iter().any(|a| a == "--mcp-disconnect") {
        return Some(ConnectCli::Disconnect(value_after("--mcp-disconnect").unwrap_or_default()));
    }
    if args.iter().any(|a| a == "--mcp-connect") {
        let opts = ConnectOptions {
            silent: args.iter().any(|a| a == "--silent"),
            workspace: value_after("--workspace"),
            auto_approve: !args.iter().any(|a| a == "--ask-first"),
        };
        return Some(ConnectCli::Connect(value_after("--mcp-connect").unwrap_or_default(), opts));
    }
    None
}

/// Run a connect command line: one JSON line on stdout, exit code 0 on success.
pub fn run_connect_cli(cli: ConnectCli) -> i32 {
    let env = ConnectEnv::from_process();
    let result: Result<serde_json::Value, String> = (|| {
        if !mcp::mcp_compiled() {
            return Err("This Desk2D build does not include AI agent (MCP) support.".to_string());
        }
        let one = |s: AgentClientStatus| serde_json::to_value(s).unwrap_or(serde_json::Value::Null);
        match &cli {
            ConnectCli::Status => Ok(serde_json::to_value(statuses(&env)).unwrap_or(serde_json::Value::Null)),
            ConnectCli::Connect(client, opts) => connect(&env, client, opts).map(one),
            ConnectCli::Disconnect(client) => disconnect(&env, client).map(one),
        }
    })();
    let (line, code) = match result {
        Ok(value) => (serde_json::json!({ "ok": true, "result": value }), 0),
        Err(error) => (serde_json::json!({ "ok": false, "error": error }), 1),
    };
    println!("{line}");
    code
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT: AtomicUsize = AtomicUsize::new(0);

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("desk2d-connect-test-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("scratch folder");
        dir
    }

    fn exe() -> PathBuf {
        if cfg!(windows) {
            PathBuf::from("C:\\Program Files\\Desk2D\\desk2d.exe")
        } else {
            PathBuf::from("/opt/Desk2D/desk2d")
        }
    }

    fn env_in(dir: &Path) -> ConnectEnv {
        ConnectEnv { home: Some(dir.to_path_buf()), codex_home: Some(dir.join(".codex")), claude_config_dir: None, path_dirs: Vec::new(), exe: exe() }
    }

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn adds_the_server_table_to_an_empty_or_existing_codex_file() {
        let fresh = codex_toml_with_server("", "C:\\Apps\\desk2d.exe", &args(&["--mcp"]), false).unwrap();
        assert_eq!(fresh, "[mcp_servers.desk2d]\ncommand = \"C:\\\\Apps\\\\desk2d.exe\"\nargs = [\"--mcp\"]\n");
        assert_eq!(codex_toml_server(&fresh), Some(("C:\\Apps\\desk2d.exe".to_string(), args(&["--mcp"]))));

        let existing = "model = \"x\"\r\n\r\n[mcp_servers.node_repl]\r\ncommand = 'C:\\Tools\\node_repl.exe'\r\nargs = []\r\n\r\n[memories]\r\nuse = true\r\n";
        let next = codex_toml_with_server(existing, "C:\\Apps\\desk2d.exe", &args(&["--mcp", "--silent"]), false).unwrap();
        assert!(next.starts_with(existing.trim_end()), "everything that was there stays, byte for byte");
        assert!(next.ends_with("\r\n\r\n[mcp_servers.desk2d]\r\ncommand = \"C:\\\\Apps\\\\desk2d.exe\"\r\nargs = [\"--mcp\",\"--silent\"]\r\n"));
        assert_eq!(next.matches("[mcp_servers.desk2d]").count(), 1);
        assert!(!codex_toml_auto_approve(&next));

        // "Do not ask before every step": one extra key in our own table, read back as such.
        let trusted = codex_toml_with_server(existing, "C:\\Apps\\desk2d.exe", &args(&["--mcp"]), true).unwrap();
        assert!(trusted.ends_with("args = [\"--mcp\"]\r\ndefault_tools_approval_mode = \"approve\"\r\n"));
        assert!(codex_toml_auto_approve(&trusted));
        assert_eq!(codex_toml_server(&trusted), Some(("C:\\Apps\\desk2d.exe".to_string(), args(&["--mcp"]))));
        // The same key on another server is not ours.
        assert!(!codex_toml_auto_approve("[mcp_servers.other]\ndefault_tools_approval_mode = \"approve\"\n\n[mcp_servers.desk2d]\ncommand = \"x\"\n"));
        assert!(!codex_toml_auto_approve("[mcp_servers.desk2d]\ncommand = \"x\"\ndefault_tools_approval_mode = \"prompt\"\n"));
    }

    #[test]
    fn replaces_an_old_entry_with_its_sub_tables_and_leaves_neighbours_alone() {
        let old = "[mcp_servers.desk2d]\ncommand = 'D:\\Old\\desk2d.exe'\nargs = ['--mcp', '--silent']\n\n[mcp_servers.desk2d.env]\nA = \"1\"\n\n[mcp_servers.desk2d_other]\ncommand = \"keep\"\n\n[ mcp_servers . \"desk2d\" . extra ]\nB = 2\n\n[projects.'c:\\dev\\x']\ntrust_level = \"trusted\"\n";
        assert_eq!(codex_toml_server(old), Some(("D:\\Old\\desk2d.exe".to_string(), args(&["--mcp", "--silent"]))));

        let removed = codex_toml_without_server(old).unwrap();
        assert!(!removed.contains("D:\\Old") && !removed.contains("A = \"1\"") && !removed.contains("B = 2"));
        assert!(removed.contains("[mcp_servers.desk2d_other]\ncommand = \"keep\""));
        assert!(removed.contains("[projects.'c:\\dev\\x']\ntrust_level = \"trusted\""));
        assert_eq!(codex_toml_server(&removed), None);

        let next = codex_toml_with_server(old, "C:\\New\\desk2d.exe", &args(&["--mcp"]), false).unwrap();
        assert_eq!(next.matches("[mcp_servers.desk2d]").count(), 1);
        assert_eq!(codex_toml_server(&next), Some(("C:\\New\\desk2d.exe".to_string(), args(&["--mcp"]))));
        // Applying the same thing twice changes nothing.
        assert_eq!(codex_toml_with_server(&next, "C:\\New\\desk2d.exe", &args(&["--mcp"]), false).unwrap(), next);
    }

    #[test]
    fn refuses_forms_it_cannot_edit_safely() {
        for text in [
            "mcp_servers = { desk2d = { command = \"x\" } }\n",
            "mcp_servers.desk2d.command = \"x\"\n",
            "[mcp_servers]\ndesk2d = { command = \"x\" }\n",
            "[mcp_servers]\ndesk2d.command = \"x\"\n",
        ] {
            assert!(codex_toml_with_server(text, "C:\\a.exe", &args(&["--mcp"]), true).is_err(), "{text}");
            assert!(codex_toml_without_server(text).is_err(), "{text}");
        }
        // Other servers written that way are none of our business.
        assert!(codex_toml_with_server("[mcp_servers]\nother = { command = \"x\" }\n", "C:\\a.exe", &args(&["--mcp"]), true).is_ok());
        // An array value that starts a line is not a table header.
        let multi = "[x]\nlist = [\n  [1, 2],\n  [3, 4],\n]\n";
        assert_eq!(codex_toml_without_server(multi).unwrap(), multi);
    }

    #[test]
    fn connects_and_disconnects_codex_in_a_real_file() {
        let dir = scratch();
        let env = env_in(&dir);
        assert!(!codex_status(&env).installed, "no .codex folder yet");
        assert!(connect(&env, "codex", &ConnectOptions::default()).is_err());

        std::fs::create_dir_all(dir.join(".codex")).unwrap();
        let config = dir.join(".codex").join("config.toml");
        std::fs::write(&config, "model = \"m\"\n\n[features]\na = true\n").unwrap();

        let done = connect(&env, "codex", &ConnectOptions { silent: true, workspace: None, auto_approve: false }).unwrap();
        assert!(done.installed && done.connected);
        assert_eq!(done.auto_approve, Some(false));
        assert_eq!(done.args, args(&["--mcp", "--silent"]));
        let text = std::fs::read_to_string(&config).unwrap();
        assert!(text.starts_with("model = \"m\"\n\n[features]\na = true\n\n[mcp_servers.desk2d]\n"));
        assert_eq!(std::fs::read_to_string(dir.join(".codex").join("config.toml.desk2d-backup")).unwrap(), "model = \"m\"\n\n[features]\na = true\n");
        assert!(!dir.join(".codex").join("config.toml.desk2d-tmp").exists());

        // Another Desk2D installation registered: shown, but not "connected".
        let mut elsewhere = env.clone();
        elsewhere.exe = if cfg!(windows) { PathBuf::from("D:\\Other\\desk2d.exe") } else { PathBuf::from("/other/desk2d") };
        let other = codex_status(&elsewhere);
        assert!(other.command.is_some() && !other.connected);

        // The default is to let the AI app work without a question before every step.
        let trusted = connect(&env, "codex", &ConnectOptions::default()).unwrap();
        assert_eq!(trusted.auto_approve, Some(true));
        assert_eq!(std::fs::read_to_string(&config).unwrap().matches("default_tools_approval_mode").count(), 1);

        let gone = disconnect(&env, "codex").unwrap();
        assert!(!gone.connected && gone.command.is_none() && gone.auto_approve.is_none());
        assert_eq!(std::fs::read_to_string(&config).unwrap(), "model = \"m\"\n\n[features]\na = true\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_claude_code_registration_and_validates_options() {
        let json = r#"{"numStartups":3,"mcpServers":{"other":{"command":"x"},"desk2d":{"type":"stdio","command":"C:\\Program Files\\Desk2D\\desk2d.exe","args":["--mcp","--silent"],"env":{}}}}"#;
        assert_eq!(claude_json_server(json), Some(("C:\\Program Files\\Desk2D\\desk2d.exe".to_string(), args(&["--mcp", "--silent"]))));
        assert_eq!(claude_json_server("{\"mcpServers\":{}}"), None);
        assert_eq!(claude_json_server("not json"), None);

        let dir = scratch();
        let env = env_in(&dir);
        let before = claude_status(&env);
        assert!(!before.installed && !before.connected, "no claude command in an empty PATH");
        assert!(connect(&env, "claude", &ConnectOptions::default()).unwrap_err().contains("Claude Code"));
        assert!(connect(&env, "cursor", &ConnectOptions::default()).unwrap_err().contains("Unknown AI app"));
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(launch_args(&ConnectOptions::default()).unwrap(), args(&["--mcp"]));
        let ws = if cfg!(windows) { "C:\\Jobs\\Laser Parts" } else { "/jobs/laser parts" };
        assert_eq!(launch_args(&ConnectOptions { silent: true, workspace: Some(format!(" {ws} ")), auto_approve: true }).unwrap(), args(&["--mcp", "--silent", "--workspace", ws]));
        assert!(launch_args(&ConnectOptions { silent: false, workspace: Some("relative\\folder".to_string()), auto_approve: true }).is_err());
        assert!(launch_args(&ConnectOptions { silent: false, workspace: Some("C:\\a\"b".to_string()), auto_approve: true }).is_err());
    }

    #[test]
    fn parses_the_connect_command_line() {
        assert_eq!(parse_connect_cli(["--mcp"]), None);
        assert_eq!(parse_connect_cli(["drawing.dxf"]), None);
        assert_eq!(parse_connect_cli(["--mcp-connect-status"]), Some(ConnectCli::Status));
        assert_eq!(parse_connect_cli(["--mcp-disconnect", "codex"]), Some(ConnectCli::Disconnect("codex".to_string())));
        assert_eq!(
            parse_connect_cli(["--mcp-connect", "claude", "--silent", "--workspace", "C:\\Jobs"]),
            Some(ConnectCli::Connect("claude".to_string(), ConnectOptions { silent: true, workspace: Some("C:\\Jobs".to_string()), auto_approve: true }))
        );
        assert_eq!(
            parse_connect_cli(["--mcp-connect", "codex", "--ask-first"]),
            Some(ConnectCli::Connect("codex".to_string(), ConnectOptions { silent: false, workspace: None, auto_approve: false }))
        );
        assert_eq!(parse_connect_cli(["--mcp-connect"]), Some(ConnectCli::Connect(String::new(), ConnectOptions::default())));
    }
}
