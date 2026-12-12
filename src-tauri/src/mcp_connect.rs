// Desk2D one-click AI-app registration (GPL-3.0-or-later).
//
// "Connect" in the AI Agent dialog: Desk2D adds itself as an MCP server to the AI apps installed for
// this user, so no agent has to do it from its own shell. That matters because some AI apps run the
// agent's shell in a sandbox that may neither change the app's MCP settings nor open a window.
//
//   Claude Code     runs its own `claude mcp add --scope user desk2d -- <exe> --mcp`
//   Claude Desktop  adds `mcpServers.desk2d` to `claude_desktop_config.json`
//   Codex           edits `[mcp_servers.desk2d]` in `config.toml` (only that table is touched)
//   Antigravity     adds `mcpServers.desk2d` to `.gemini/config/mcp_config.json`
//   Cursor          adds `mcpServers.desk2d` to `.cursor/mcp.json`
//
// Settings files are edited as text: only Desk2D's own entry is added, replaced or removed, every
// other byte stays, and one `<file>.desk2d-backup` copy is kept. Where the AI app has its own command
// line (Codex, Antigravity), Desk2D asks it afterwards whether it sees the new entry (`verified`).
//
// "Do not ask before every step" (default on, `--ask-first` turns it off) sets the AI app's own
// permission for the Desk2D server and nothing else:
//   Codex        `default_tools_approval_mode = "approve"` in Desk2D's own table
//   Claude Code  the rule `mcp__desk2d` in `permissions.allow` of its user `settings.json`
//   Antigravity  the rule `mcp(desk2d/*)` in `permissions.allow` of `.gemini/antigravity-cli/settings.json`
//
// The same thing is available without a window: `desk2d --mcp-connect <app>`,
// `desk2d --mcp-disconnect <app>` and `desk2d --mcp-connect-status` print one JSON line
// (apps: claude, claude-desktop, codex, antigravity, cursor).

use crate::mcp;
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const SERVER_NAME: &str = "desk2d";
const CLIENT_CODEX: &str = "codex";
const CLIENT_CLAUDE: &str = "claude";
const CLIENT_CLAUDE_DESKTOP: &str = "claude-desktop";
const CLIENT_ANTIGRAVITY: &str = "antigravity";
const CLIENT_CURSOR: &str = "cursor";
/// The order of the rows in the dialog.
const CLIENTS: &[&str] = &[CLIENT_CLAUDE, CLIENT_CLAUDE_DESKTOP, CLIENT_CODEX, CLIENT_ANTIGRAVITY, CLIENT_CURSOR];
const CLI_TIMEOUT: Duration = Duration::from_secs(30);

/// Every failure the user can see starts with a stable code in brackets (`[settings-locked] Cannot…`),
/// so the dialog can show it in the user's language and the command line can report the code.
fn fail(code: &str, message: impl std::fmt::Display) -> String {
    format!("[{code}] {message}")
}

/// `[code] message` → `(Some(code), message)`.
pub(crate) fn split_error_code(error: &str) -> (Option<&str>, &str) {
    if let Some(rest) = error.strip_prefix('[') {
        if let Some((code, message)) = rest.split_once("] ") {
            if !code.is_empty() && code.chars().all(|c| c.is_ascii_lowercase() || c == '-') {
                return (Some(code), message);
            }
        }
    }
    (None, error)
}

fn client_name(client: &str) -> &'static str {
    match client {
        CLIENT_CODEX => "Codex",
        CLIENT_CLAUDE => "Claude Code",
        CLIENT_CLAUDE_DESKTOP => "Claude Desktop",
        CLIENT_ANTIGRAVITY => "Antigravity",
        CLIENT_CURSOR => "Cursor",
        _ => "The AI app",
    }
}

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
    /// Only right after "Connect": the AI app's own command line lists Desk2D (`true`) or does not
    /// (`false`). `None`: the AI app has no command line Desk2D can ask, or it was not found.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verified: Option<bool>,
    /// The entry is there but switched off in the AI app's settings (`enabled = false` / `"disabled": true`):
    /// the AI app does not start Desk2D until it is switched on again, which "Connect" does.
    #[serde(skip_serializing_if = "is_false")]
    pub disabled: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}

/// Everything the registration reads from the process, so tests can point it at a scratch folder.
#[derive(Debug, Clone)]
pub struct ConnectEnv {
    pub home: Option<PathBuf>,
    pub codex_home: Option<PathBuf>,
    pub claude_config_dir: Option<PathBuf>,
    /// `%APPDATA%` (Windows): where Claude Desktop keeps its settings.
    pub appdata: Option<PathBuf>,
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
            appdata: dir("APPDATA"),
            path_dirs: std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default(),
            exe: std::env::current_exe().unwrap_or_default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ConnectOptions {
    pub silent: bool,
    pub workspace: Option<String>,
    /// Let the AI app call Desk2D tools without a confirmation before every call (see the list at the
    /// top of this file). Desk2D's own file guards stay in force.
    pub auto_approve: bool,
    /// Start Desk2D with `--read-only`: the agent can open and look at files, but not write any.
    pub read_only: bool,
}

impl Default for ConnectOptions {
    fn default() -> Self {
        Self { silent: false, workspace: None, auto_approve: true, read_only: false }
    }
}

/// Same rule as the dialog: nothing that could break a quoted command line or a settings file.
fn is_safe_launch_text(text: &str) -> bool {
    !text.trim().is_empty() && !text.chars().any(|c| matches!(c, '"' | '\r' | '\n' | '\t' | '\0' | '`' | '$'))
}

/// The folder limit as it is stored: without the separators at its end (a root such as `C:\` or `/`
/// keeps its one). `C:\Jobs\` and `C:\Jobs` are then one stored value, whatever shell passed it on.
fn without_trailing_separators(folder: &str) -> &str {
    let cut = folder.trim_end_matches(['\\', '/']);
    if cut.len() == folder.len() {
        folder
    } else if cut.is_empty() || (cut.len() == 2 && cut.ends_with(':')) {
        &folder[..cut.len() + 1]
    } else {
        cut
    }
}

pub(crate) fn launch_args(opts: &ConnectOptions) -> Result<Vec<String>, String> {
    let mut args = vec!["--mcp".to_string()];
    if opts.silent {
        args.push("--silent".to_string());
    }
    if opts.read_only {
        args.push("--read-only".to_string());
    }
    if let Some(ws) = opts.workspace.as_deref().map(str::trim).filter(|w| !w.is_empty()).map(without_trailing_separators) {
        if !is_safe_launch_text(ws) || !Path::new(ws).is_absolute() {
            return Err(fail("folder-limit", "The folder limit must be a full folder path without quotes or special characters."));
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
    AgentClientStatus { id: id.to_string(), name: name.to_string(), installed, command, args, connected, auto_approve, verified: None, disabled: false }
}

// ---------------------------------------------------------------------------------------------
// Codex: `[mcp_servers.desk2d]` in config.toml
// ---------------------------------------------------------------------------------------------
//
// Like the JSON files, the file is edited as text: comments, order and the keys the user added to
// Desk2D's table stay. The line scanner below only finds where to edit. Every edit is then proven
// with a real TOML parser: the edited text must parse to exactly the settings that were intended,
// otherwise nothing is written. So a file the scanner misreads (a header-like line inside a
// multi-line string, a value spread over several lines, an inline table) is refused, never damaged.

const UNSUPPORTED_TOML: &str =
    "This Codex settings file is not in a form Desk2D can edit safely. Add or change Desk2D by hand (see \"Set it up by hand instead\").";

fn unsupported_toml() -> String {
    fail("settings-unsupported", UNSUPPORTED_TOML)
}

/// Codex asks before every MCP tool call unless the server table says otherwise.
const CODEX_APPROVAL_KEY: &str = "default_tools_approval_mode";
/// Codex gives up on a tool call after 60 seconds unless the server table says otherwise. A large
/// drawing can take longer to open or convert.
const CODEX_TIMEOUT_KEY: &str = "tool_timeout_sec";
pub(crate) const CODEX_TOOL_TIMEOUT_SECS: i64 = 600;
/// The keys Desk2D sets in its own table, in the order it writes them.
const CODEX_OWN_KEYS: &[&str] = &["command", "args", "enabled", CODEX_APPROVAL_KEY, CODEX_TIMEOUT_KEY];

/// The key path of a table header line: `[a."b.c".d]` → `["a", "b.c", "d"]`. `None` for any other line.
fn toml_header(line: &str) -> Option<Vec<String>> {
    let t = line.trim_start();
    let array = t.starts_with("[[");
    let body = if array { &t[2..] } else { t.strip_prefix('[')? };
    let mut keys: Vec<String> = Vec::new();
    let mut key = String::new();
    let mut has_key = false;
    let mut end = None;
    let mut chars = body.char_indices();
    while let Some((i, c)) = chars.next() {
        match c {
            '"' | '\'' => {
                // A quoted key part: dots inside it do not split the path.
                has_key = true;
                let mut closed = false;
                let mut escaped = false;
                for (_, q) in chars.by_ref() {
                    if escaped {
                        key.push(q);
                        escaped = false;
                    } else if c == '"' && q == '\\' {
                        escaped = true;
                    } else if q == c {
                        closed = true;
                        break;
                    } else {
                        key.push(q);
                    }
                }
                if !closed {
                    return None;
                }
            }
            '.' => {
                if !has_key {
                    return None;
                }
                keys.push(std::mem::take(&mut key));
                has_key = false;
            }
            ']' => {
                end = Some(i);
                break;
            }
            c if c.is_whitespace() => {}
            c if c.is_ascii_alphanumeric() || c == '_' || c == '-' => {
                key.push(c);
                has_key = true;
            }
            _ => return None,
        }
    }
    let end = end?;
    if !has_key {
        return None;
    }
    keys.push(key);
    let mut rest = &body[end + 1..];
    if array {
        rest = rest.strip_prefix(']')?;
    }
    let rest = rest.trim();
    (rest.is_empty() || rest.starts_with('#')).then_some(keys)
}

/// The table header of every line (`None` for other lines). Lines inside a multi-line string
/// (`"""…"""` or `'''…'''`) are text, whatever they look like.
fn toml_headers(text: &str) -> Vec<Option<Vec<String>>> {
    let mut inside: Option<&str> = None;
    text.split_inclusive('\n')
        .map(|line| {
            let header = if inside.is_none() { toml_header(line) } else { None };
            if header.is_none() {
                let mut rest = line;
                loop {
                    match inside {
                        Some(delim) => match rest.find(delim) {
                            Some(at) => {
                                rest = &rest[at + 3..];
                                inside = None;
                            }
                            None => break,
                        },
                        None => {
                            let open = [rest.find("\"\"\"").map(|at| (at, "\"\"\"")), rest.find("'''").map(|at| (at, "'''"))].into_iter().flatten().min();
                            match open {
                                Some((at, delim)) => {
                                    rest = &rest[at + 3..];
                                    inside = Some(delim);
                                }
                                None => break,
                            }
                        }
                    }
                }
            }
            header
        })
        .collect()
}

/// True for `[mcp_servers.desk2d]` and its sub-tables such as `[mcp_servers.desk2d.env]`.
fn is_server_header(keys: &[String]) -> bool {
    keys.len() >= 2 && keys[0] == "mcp_servers" && keys[1] == SERVER_NAME
}

/// `key = value` → the key, when it is a single plain or quoted key.
fn toml_key(line: &str) -> Option<String> {
    let t = line.trim();
    if t.is_empty() || t.starts_with('#') || t.starts_with('[') {
        return None;
    }
    let (key, _) = t.split_once('=')?;
    let key = key.trim();
    let plain = key.strip_prefix('"').and_then(|k| k.strip_suffix('"')).or_else(|| key.strip_prefix('\'').and_then(|k| k.strip_suffix('\''))).unwrap_or(key);
    Some(plain.to_string())
}

fn toml_parse(text: &str) -> Result<toml::Table, String> {
    text.trim_start_matches('\u{feff}').parse::<toml::Table>().map_err(|_| unsupported_toml())
}

fn toml_entry(root: &toml::Table) -> Option<&toml::Table> {
    root.get("mcp_servers")?.as_table()?.get(SERVER_NAME)?.as_table()
}

/// The settings without an empty `mcp_servers` table, which says the same as no table at all.
fn toml_without_empty_servers(mut root: toml::Table) -> toml::Table {
    if root.get("mcp_servers").and_then(toml::Value::as_table).map(|t| t.is_empty()).unwrap_or(false) {
        root.remove("mcp_servers");
    }
    root
}

/// The text of a TOML value Desk2D writes. A JSON string is also a valid TOML basic string.
fn toml_value_text(value: &toml::Value) -> Result<String, String> {
    match value {
        toml::Value::String(s) => serde_json::to_string(s).map_err(|e| fail("internal", e)),
        toml::Value::Array(items) => {
            let words: Vec<&str> = items.iter().filter_map(toml::Value::as_str).collect();
            serde_json::to_string(&words).map_err(|e| fail("internal", e))
        }
        toml::Value::Integer(n) => Ok(n.to_string()),
        toml::Value::Boolean(b) => Ok(b.to_string()),
        _ => Err(fail("internal", "unexpected TOML value")),
    }
}

/// The settings text without our server table (and its sub-tables such as `.env`).
pub(crate) fn codex_toml_without_server(text: &str) -> Result<String, String> {
    let before = toml_parse(text)?;
    let listed = before.get("mcp_servers").and_then(toml::Value::as_table).map(|s| s.contains_key(SERVER_NAME)).unwrap_or(false);
    if !listed {
        return Ok(text.to_string());
    }
    let mut want = before.clone();
    if let Some(servers) = want.get_mut("mcp_servers").and_then(toml::Value::as_table_mut) {
        servers.remove(SERVER_NAME);
    }
    let mut out = String::with_capacity(text.len());
    let mut skipping = false;
    let mut dropped: Vec<&str> = Vec::new();
    for (line, header) in text.split_inclusive('\n').zip(toml_headers(text)) {
        if let Some(header) = header {
            skipping = is_server_header(&header);
            if !skipping {
                // Comment lines right above the next table are about that table: they stay.
                let own = dropped.iter().rev().take_while(|l| l.trim_start().starts_with('#')).count();
                dropped[dropped.len() - own..].iter().for_each(|l| out.push_str(l));
            }
            dropped.clear();
        }
        if skipping {
            dropped.push(line);
        } else {
            out.push_str(line);
        }
    }
    if toml_without_empty_servers(toml_parse(&out)?) != toml_without_empty_servers(want) {
        return Err(unsupported_toml());
    }
    Ok(out)
}

/// The settings text with a `[mcp_servers.desk2d]` table started by `command args`. An existing table is
/// changed in place: only the keys Desk2D owns are touched, and a time limit the user set is kept.
pub(crate) fn codex_toml_with_server(text: &str, command: &str, args: &[String], auto_approve: bool) -> Result<String, String> {
    let before = toml_parse(text)?;
    let old = match before.get("mcp_servers") {
        None => toml::Table::new(),
        Some(toml::Value::Table(servers)) => match servers.get(SERVER_NAME) {
            None => toml::Table::new(),
            Some(toml::Value::Table(entry)) => entry.clone(),
            Some(_) => return Err(unsupported_toml()),
        },
        Some(_) => return Err(unsupported_toml()),
    };
    let mut entry = old.clone();
    entry.insert("command".to_string(), toml::Value::String(command.to_string()));
    entry.insert("args".to_string(), toml::Value::Array(args.iter().cloned().map(toml::Value::String).collect()));
    if entry.get("enabled") == Some(&toml::Value::Boolean(false)) {
        entry.insert("enabled".to_string(), toml::Value::Boolean(true));
    }
    if auto_approve {
        entry.insert(CODEX_APPROVAL_KEY.to_string(), toml::Value::String("approve".to_string()));
    } else if entry.get(CODEX_APPROVAL_KEY).and_then(toml::Value::as_str) == Some("approve") {
        entry.remove(CODEX_APPROVAL_KEY);
    }
    if !entry.contains_key(CODEX_TIMEOUT_KEY) {
        entry.insert(CODEX_TIMEOUT_KEY.to_string(), toml::Value::Integer(CODEX_TOOL_TIMEOUT_SECS));
    }
    let mut want = before.clone();
    let servers = want.entry("mcp_servers".to_string()).or_insert_with(|| toml::Value::Table(toml::Table::new()));
    let Some(servers) = servers.as_table_mut() else { return Err(unsupported_toml()) };
    servers.insert(SERVER_NAME.to_string(), toml::Value::Table(entry.clone()));

    let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<String> = text.split_inclusive('\n').map(str::to_string).collect();
    let headers = toml_headers(text);
    // Without an entry there is no table to change, whatever a line may look like.
    let start = if old.is_empty() { None } else { headers.iter().position(|h| h.as_ref().map(|keys| keys.len() == 2 && is_server_header(keys)).unwrap_or(false)) };
    let edited = match start {
        Some(start) => {
            let end = (start + 1..lines.len()).find(|i| headers[*i].is_some()).unwrap_or(lines.len());
            let mut added: Vec<String> = Vec::new();
            let mut anchor = start;
            for key in CODEX_OWN_KEYS {
                let at = (start + 1..end).find(|i| toml_key(&lines[*i]).as_deref() == Some(*key));
                if let Some(i) = at {
                    anchor = anchor.max(i);
                }
                if old.get(*key) == entry.get(*key) {
                    continue;
                }
                match (at, entry.get(*key)) {
                    (Some(i), Some(value)) => {
                        let indent: String = lines[i].chars().take_while(|c| *c == ' ' || *c == '\t').collect();
                        let ending = if lines[i].ends_with("\r\n") { "\r\n" } else if lines[i].ends_with('\n') { "\n" } else { "" };
                        lines[i] = format!("{indent}{key} = {}{ending}", toml_value_text(value)?);
                    }
                    (Some(i), None) => lines[i] = String::new(),
                    (None, Some(value)) => added.push(format!("{key} = {}{nl}", toml_value_text(value)?)),
                    (None, None) => {}
                }
            }
            if !added.is_empty() {
                if !lines[anchor].ends_with('\n') {
                    lines[anchor].push_str(nl);
                }
                lines.splice(anchor + 1..anchor + 1, added);
            }
            lines.concat()
        }
        None => {
            let mut out = text.trim_end().to_string();
            if !out.is_empty() {
                out.push_str(nl);
                out.push_str(nl);
            }
            out.push_str(&format!("[mcp_servers.{SERVER_NAME}]{nl}"));
            for key in CODEX_OWN_KEYS {
                if let Some(value) = entry.get(*key) {
                    out.push_str(&format!("{key} = {}{nl}", toml_value_text(value)?));
                }
            }
            out
        }
    };
    if toml_parse(&edited)? != want {
        return Err(unsupported_toml());
    }
    Ok(edited)
}

/// True when our server table tells Codex not to ask before each tool call.
pub(crate) fn codex_toml_auto_approve(text: &str) -> bool {
    toml_parse(text).ok().as_ref().and_then(toml_entry).and_then(|e| e.get(CODEX_APPROVAL_KEY)).and_then(toml::Value::as_str) == Some("approve")
}

/// True when our server table is switched off (`enabled = false`): Codex then does not start Desk2D.
pub(crate) fn codex_toml_disabled(text: &str) -> bool {
    toml_parse(text).ok().as_ref().and_then(toml_entry).and_then(|e| e.get("enabled")).and_then(toml::Value::as_bool) == Some(false)
}

/// `(command, args)` of the registered Desk2D server, if the settings have one.
pub(crate) fn codex_toml_server(text: &str) -> Option<(String, Vec<String>)> {
    let root = toml_parse(text).ok()?;
    let entry = toml_entry(&root)?;
    let command = entry.get("command")?.as_str()?.to_string();
    let args = entry.get("args").and_then(toml::Value::as_array).map(|list| list.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
    Some((command, args))
}

fn codex_config_path(env: &ConnectEnv) -> Option<PathBuf> {
    env.codex_home.clone().or_else(|| env.home.as_ref().map(|h| h.join(".codex"))).map(|d| d.join("config.toml"))
}

pub(crate) fn codex_status(env: &ConnectEnv) -> AgentClientStatus {
    let path = codex_config_path(env);
    let installed = path.as_ref().and_then(|p| p.parent()).map(|d| d.is_dir()).unwrap_or(false);
    let text = path.and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
    let mut found = status(CLIENT_CODEX, "Codex", installed, codex_toml_server(&text), &env.exe, Some(codex_toml_auto_approve(&text)));
    found.disabled = found.command.is_some() && codex_toml_disabled(&text);
    found
}

fn no_home() -> String {
    fail("no-home", "Cannot find your user folder.")
}

fn not_installed(client: &str) -> String {
    fail("not-installed", format!("{} does not seem to be installed for this user.", client_name(client)))
}

// ---------------------------------------------------------------------------------------------
// Changing a settings file on disk
// ---------------------------------------------------------------------------------------------

/// The settings file as text; a file that does not exist yet reads as empty.
fn read_settings(path: &Path) -> Result<String, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(fail("settings-read", format!("Cannot read the settings file: {e}"))),
    }
}

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    path.with_file_name(format!("{name}.{suffix}"))
}

/// How long one Desk2D waits for another Desk2D that is changing the same settings file.
const SETTINGS_LOCK_WAIT: Duration = Duration::from_secs(5);
/// A lock file this old was left behind by a Desk2D that was closed in the middle of a change.
const SETTINGS_LOCK_STALE: Duration = Duration::from_secs(60);

/// One Desk2D at a time changes a settings file (two windows, or a window and the command line).
struct SettingsLock {
    path: PathBuf,
}

impl SettingsLock {
    fn acquire(target: &Path, wait: Duration) -> Result<Self, String> {
        let path = sibling(target, "desk2d-lock");
        let started = Instant::now();
        loop {
            match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(_) => return Ok(Self { path }),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let age = std::fs::metadata(&path).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
                    if age.map(|a| a > SETTINGS_LOCK_STALE).unwrap_or(false) {
                        // Take the old lock away under a name of our own, so two waiters cannot both remove
                        // "the" lock (the second would remove the first one's new lock). If another Desk2D
                        // put a new lock there in that instant, it is handed back. Whatever happens here, a
                        // settings file is only replaced when it still reads as it did (`write_replacing`).
                        let n = SETTINGS_TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        let taken = sibling(target, &format!("desk2d-lock-old-{}-{n}", std::process::id()));
                        if std::fs::rename(&path, &taken).is_ok() {
                            let still_old = std::fs::metadata(&taken).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).map(|a| a > SETTINGS_LOCK_STALE);
                            if still_old == Some(false) {
                                let _ = std::fs::hard_link(&taken, &path);
                            }
                            let _ = std::fs::remove_file(&taken);
                            continue;
                        }
                        // The old lock cannot be moved (held open by another program, no right to):
                        // wait like for any other lock, and give up in time.
                    }
                    if started.elapsed() >= wait {
                        return Err(fail("settings-busy", "Another Desk2D is changing this settings file right now. Try again in a moment."));
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(e) => return Err(fail("settings-write", format!("Cannot write next to the settings file: {e}"))),
            }
        }
    }
}

impl Drop for SettingsLock {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

static SETTINGS_TMP_COUNTER: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Replace the settings file, which held `expected` when Desk2D read it, by `text`.
/// - The new text is written to its own temporary file first and then moved into place, so the settings
///   file is never half-written. The temporary file keeps the access rights of the settings file.
/// - `<file>.desk2d-backup` is the file as it was just before this change.
/// - If another program changed the file since Desk2D read it, nothing is replaced.
fn write_replacing(path: &Path, expected: &str, text: &str) -> Result<(), String> {
    use std::io::Write;
    let existed = path.is_file();
    let mut created = None;
    for _ in 0..16 {
        let n = SETTINGS_TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let tmp = sibling(path, &format!("desk2d-tmp-{}-{n}", std::process::id()));
        let mut open = std::fs::OpenOptions::new();
        open.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            // Settings files can hold keys: never wider than the owner unless the original was.
            open.mode(0o600);
        }
        match open.open(&tmp) {
            Ok(file) => {
                created = Some((tmp, file));
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(fail("settings-write", format!("Cannot write the settings file: {e}"))),
        }
    }
    let Some((tmp, mut file)) = created else {
        return Err(fail("settings-write", "Cannot write the settings file: no free temporary file name."));
    };
    let discard = |tmp: &Path, error: String| {
        let _ = std::fs::remove_file(tmp);
        error
    };
    #[cfg(unix)]
    if existed {
        if let Ok(meta) = std::fs::metadata(path) {
            if let Err(e) = file.set_permissions(meta.permissions()) {
                drop(file);
                return Err(discard(&tmp, fail("settings-write", format!("Cannot keep the access rights of the settings file: {e}"))));
            }
        }
    }
    if let Err(e) = file.write_all(text.as_bytes()).and_then(|_| file.sync_all()) {
        drop(file);
        return Err(discard(&tmp, fail("settings-write", format!("Cannot write the settings file: {e}"))));
    }
    drop(file);
    match read_settings(path) {
        Ok(now) if now == expected => {}
        Ok(_) => {
            return Err(discard(
                &tmp,
                fail("settings-changed", "Another program changed the settings file while Desk2D was working on it. Nothing was written. Try again."),
            ))
        }
        Err(e) => return Err(discard(&tmp, e)),
    }
    if existed {
        if let Err(e) = std::fs::copy(path, sibling(path, "desk2d-backup")) {
            return Err(discard(&tmp, fail("settings-write", format!("Cannot make the safety copy of the settings file: {e}"))));
        }
    }
    std::fs::rename(&tmp, path)
        .map_err(|e| discard(&tmp, fail("settings-locked", format!("Cannot replace the settings file (is it read-only or open in another program?): {e}"))))
}

/// Where a settings file really lives. A file that is a link (settings kept in a dotfiles folder) is
/// edited there, so the link stays a link; the safety copy and the lock then lie next to the real file.
fn settings_target(path: &Path) -> Result<PathBuf, String> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => std::fs::canonicalize(path)
            .map_err(|e| fail("settings-read", format!("The settings file is a link to a file that cannot be read: {e}"))),
        _ => Ok(path.to_path_buf()),
    }
}

/// Read a settings file, let `change` produce the new text and write it. Nothing is written (and no
/// folder is created) when the text stays the same.
fn edit_settings(path: &Path, change: impl Fn(&str) -> Result<String, String>) -> Result<(), String> {
    let target = settings_target(path)?;
    let path = target.as_path();
    let current = read_settings(path)?;
    if change(&current)? == current {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| fail("settings-write", format!("Cannot write the settings file: {e}")))?;
    }
    let _lock = SettingsLock::acquire(path, SETTINGS_LOCK_WAIT)?;
    // Read again now that no other Desk2D can be in the middle of a change.
    let current = read_settings(path)?;
    let next = change(&current)?;
    if next == current {
        return Ok(());
    }
    write_replacing(path, &current, &next)
}

fn codex_apply(env: &ConnectEnv, server: Option<(&[String], bool)>) -> Result<(), String> {
    let path = codex_config_path(env).ok_or_else(no_home)?;
    if !path.parent().map(|d| d.is_dir()).unwrap_or(false) {
        return Err(not_installed(CLIENT_CODEX));
    }
    let exe = env.exe.to_string_lossy().into_owned();
    edit_settings(&path, |current| match server {
        Some((args, auto_approve)) => codex_toml_with_server(current, &exe, args, auto_approve),
        None => {
            // Leave the file ending the way it did before our table was appended.
            let rest = codex_toml_without_server(current)?;
            if rest == current {
                return Ok(rest);
            }
            let nl = if current.contains("\r\n") { "\r\n" } else { "\n" };
            Ok(match rest.trim_end() {
                "" => String::new(),
                kept => format!("{kept}{nl}"),
            })
        }
    })
}

// ---------------------------------------------------------------------------------------------
// JSON settings files (Antigravity, Cursor, Claude Desktop, permission rules): text edits
// ---------------------------------------------------------------------------------------------
//
// The files belong to the AI app and its user, so Desk2D does not rewrite them: it finds the byte
// range of its own entry and changes only that. Every edit is then proven: the edited text must
// parse to exactly the document that was intended, otherwise nothing is written.

const UNSUPPORTED_JSON: &str =
    "This settings file is not in a form Desk2D can edit safely (it must be plain JSON). Add Desk2D by hand (see \"Set it up by hand instead\").";

fn unsupported_json() -> String {
    fail("settings-unsupported", UNSUPPORTED_JSON)
}

struct JsonMember {
    key: String,
    key_start: usize,
    value_start: usize,
    value_end: usize,
}

struct JsonStyle {
    indent: String,
    nl: &'static str,
}

fn json_style(text: &str) -> JsonStyle {
    let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
    // The indentation of the first member that starts a line is one level.
    let indent = text
        .lines()
        .find_map(|line| {
            let ws: String = line.chars().take_while(|c| *c == ' ' || *c == '\t').collect();
            (!ws.is_empty() && line[ws.len()..].starts_with('"')).then_some(ws)
        })
        .unwrap_or_else(|| "  ".to_string());
    JsonStyle { indent, nl }
}

fn json_skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && matches!(b[i], b' ' | b'\t' | b'\r' | b'\n') {
        i += 1;
    }
    i
}

/// Index after the closing quote of the string that opens at `start`.
fn json_string_end(b: &[u8], start: usize) -> Option<usize> {
    if b.get(start) != Some(&b'"') {
        return None;
    }
    let mut i = start + 1;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            b'"' => return Some(i + 1),
            _ => i += 1,
        }
    }
    None
}

/// Index after the value that starts at `start`.
fn json_value_end(b: &[u8], start: usize) -> Option<usize> {
    match *b.get(start)? {
        b'"' => json_string_end(b, start),
        b'{' | b'[' => {
            let mut depth = 0usize;
            let mut i = start;
            while i < b.len() {
                match b[i] {
                    b'"' => {
                        i = json_string_end(b, i)?;
                        continue;
                    }
                    b'{' | b'[' => depth += 1,
                    b'}' | b']' => {
                        depth = depth.checked_sub(1)?;
                        if depth == 0 {
                            return Some(i + 1);
                        }
                    }
                    _ => {}
                }
                i += 1;
            }
            None
        }
        _ => {
            let mut i = start;
            while i < b.len() && !matches!(b[i], b',' | b'}' | b']' | b' ' | b'\t' | b'\r' | b'\n') {
                i += 1;
            }
            (i > start).then_some(i)
        }
    }
}

/// The members of the object that opens at `open`, and the index of its closing brace.
fn json_members(text: &str, open: usize) -> Option<(Vec<JsonMember>, usize)> {
    let b = text.as_bytes();
    if b.get(open) != Some(&b'{') {
        return None;
    }
    let mut members = Vec::new();
    let mut i = json_skip_ws(b, open + 1);
    if b.get(i) == Some(&b'}') {
        return Some((members, i));
    }
    loop {
        let key_start = i;
        let key_end = json_string_end(b, i)?;
        let key: String = serde_json::from_str(text.get(key_start..key_end)?).ok()?;
        i = json_skip_ws(b, key_end);
        if b.get(i) != Some(&b':') {
            return None;
        }
        let value_start = json_skip_ws(b, i + 1);
        let value_end = json_value_end(b, value_start)?;
        members.push(JsonMember { key, key_start, value_start, value_end });
        i = json_skip_ws(b, value_end);
        match *b.get(i)? {
            b',' => i = json_skip_ws(b, i + 1),
            b'}' => return Some((members, i)),
            _ => return None,
        }
    }
}

/// The `(start, end)` of every item of the array that opens at `open`, and the index of its closing bracket.
fn json_items(text: &str, open: usize) -> Option<(Vec<(usize, usize)>, usize)> {
    let b = text.as_bytes();
    if b.get(open) != Some(&b'[') {
        return None;
    }
    let mut items = Vec::new();
    let mut i = json_skip_ws(b, open + 1);
    if b.get(i) == Some(&b']') {
        return Some((items, i));
    }
    loop {
        let end = json_value_end(b, i)?;
        items.push((i, end));
        i = json_skip_ws(b, end);
        match *b.get(i)? {
            b',' => i = json_skip_ws(b, i + 1),
            b']' => return Some((items, i)),
            _ => return None,
        }
    }
}

/// `value` as text for a place that is `depth` containers deep.
fn json_render(value: &Value, style: &JsonStyle, depth: usize) -> String {
    let mut out = Vec::new();
    let formatter = serde_json::ser::PrettyFormatter::with_indent(style.indent.as_bytes());
    let mut serializer = serde_json::Serializer::with_formatter(&mut out, formatter);
    if value.serialize(&mut serializer).is_err() {
        return "null".to_string();
    }
    String::from_utf8(out).unwrap_or_default().replace('\n', &format!("{}{}", style.nl, style.indent.repeat(depth)))
}

/// `item` added as the last entry of the container between `open` and `close` (`last_end`: end of its last entry).
fn json_insert(text: &str, open: usize, close: usize, last_end: Option<usize>, item: &str, style: &JsonStyle, depth: usize, inline: bool) -> String {
    let inner = format!("{}{}", style.nl, style.indent.repeat(depth + 1));
    match last_end {
        Some(end) if inline => format!("{}, {}{}", &text[..end], item, &text[end..]),
        Some(end) => format!("{},{}{}{}", &text[..end], inner, item, &text[end..]),
        None if inline => format!("{}{}{}", &text[..=open], item, &text[close..]),
        None => format!("{}{}{}{}{}{}", &text[..=open], inner, item, style.nl, style.indent.repeat(depth), &text[close..]),
    }
}

/// The text without entry `index` of a container (`spans`: start and end of each entry), commas kept right.
fn json_remove(text: &str, open: usize, close: usize, spans: &[(usize, usize)], index: usize) -> String {
    if index > 0 {
        format!("{}{}", &text[..spans[index - 1].1], &text[spans[index].1..])
    } else if spans.len() > 1 {
        format!("{}{}", &text[..spans[0].0], &text[spans[1].0..])
    } else {
        format!("{}{}", &text[..=open], &text[close..])
    }
}

/// The text an entry is added to. An empty file counts as an empty JSON object. A byte-order mark is
/// dropped: JSON must not start with one, and several AI apps (Antigravity among them) cannot read
/// their own settings file while it is there.
fn json_base(text: &str) -> String {
    let text = text.trim_start_matches('\u{feff}');
    if text.trim().is_empty() {
        "{}\n".to_string()
    } else {
        text.to_string()
    }
}

fn json_parse(text: &str) -> Result<Value, String> {
    match serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) {
        Ok(value) if value.is_object() => Ok(value),
        _ => Err(unsupported_json()),
    }
}

fn json_root(text: &str) -> usize {
    let bom = if text.starts_with('\u{feff}') { '\u{feff}'.len_utf8() } else { 0 };
    json_skip_ws(text.as_bytes(), bom)
}

/// The edit is only accepted when the new text is exactly the intended document.
fn json_proven(base: &str, edited: String, intend: impl FnOnce(&mut Value)) -> Result<String, String> {
    let mut want = json_parse(base)?;
    intend(&mut want);
    match json_parse(&edited) {
        Ok(got) if got == want => Ok(edited),
        _ => Err(unsupported_json()),
    }
}

/// Where a path of object keys ends in the text.
enum JsonSpot {
    /// The value exists: its byte range and how deep its container is.
    Found { start: usize, end: usize, depth: usize },
    /// Key number `at` of the path is missing in the object between `open` and `close`.
    Missing { at: usize, open: usize, close: usize, last_end: Option<usize>, depth: usize },
}

fn json_locate(text: &str, path: &[&str]) -> Result<JsonSpot, String> {
    let b = text.as_bytes();
    let mut open = json_root(text);
    for (at, key) in path.iter().enumerate() {
        let (members, close) = json_members(text, open).ok_or_else(unsupported_json)?;
        match members.iter().find(|m| m.key == *key) {
            Some(m) if at + 1 == path.len() => return Ok(JsonSpot::Found { start: m.value_start, end: m.value_end, depth: at }),
            Some(m) if b.get(m.value_start) == Some(&b'{') => open = m.value_start,
            Some(_) => return Err(unsupported_json()),
            None => return Ok(JsonSpot::Missing { at, open, close, last_end: members.last().map(|m| m.value_end), depth: at }),
        }
    }
    Err(unsupported_json())
}

/// The text with `value` at the object path (objects on the way are created), everything else untouched.
fn json_set(text: &str, path: &[&str], value: &Value) -> Result<String, String> {
    let style = json_style(text);
    match json_locate(text, path)? {
        JsonSpot::Found { start, end, depth } => Ok(format!("{}{}{}", &text[..start], json_render(value, &style, depth + 1), &text[end..])),
        JsonSpot::Missing { at, open, close, last_end, depth } => {
            let mut tail = value.clone();
            for key in path[at + 1..].iter().rev() {
                let mut object = serde_json::Map::new();
                object.insert((*key).to_string(), tail);
                tail = Value::Object(object);
            }
            let key = serde_json::to_string(path[at]).map_err(|e| fail("internal", e))?;
            let member = format!("{key}: {}", json_render(&tail, &style, depth + 1));
            Ok(json_insert(text, open, close, last_end, &member, &style, depth, false))
        }
    }
}

/// The text without the member at the object path; unchanged when it is not there.
fn json_unset(text: &str, path: &[&str]) -> Result<String, String> {
    let Some((key, parents)) = path.split_last() else { return Ok(text.to_string()) };
    let open = if parents.is_empty() {
        json_root(text)
    } else {
        match json_locate(text, parents)? {
            JsonSpot::Found { start, .. } if text.as_bytes().get(start) == Some(&b'{') => start,
            _ => return Ok(text.to_string()),
        }
    };
    let (members, close) = json_members(text, open).ok_or_else(unsupported_json)?;
    let Some(index) = members.iter().position(|m| m.key == *key) else { return Ok(text.to_string()) };
    let spans: Vec<(usize, usize)> = members.iter().map(|m| (m.key_start, m.value_end)).collect();
    Ok(json_remove(text, open, close, &spans, index))
}

fn json_mcp_entry(root: &Value) -> Option<&Value> {
    root.get("mcpServers")?.get(SERVER_NAME)
}

/// True when the Desk2D server in an `mcpServers` settings file is switched off (`"disabled": true`).
pub(crate) fn json_server_disabled(text: &str) -> bool {
    serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}'))
        .ok()
        .as_ref()
        .and_then(json_mcp_entry)
        .and_then(|server| server.get("disabled"))
        .and_then(Value::as_bool)
        == Some(true)
}

/// `(command, args)` of the Desk2D server in an `mcpServers` settings file, if it has one.
pub(crate) fn json_server(text: &str) -> Option<(String, Vec<String>)> {
    let root: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    let server = json_mcp_entry(&root)?;
    let command = server.get("command")?.as_str()?.to_string();
    let args = server
        .get("args")
        .and_then(|a| a.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    Some((command, args))
}

/// The settings text with `mcpServers.desk2d` started by `command args`. Other fields the user or the AI
/// app put on the entry (such as `env`) stay; an entry that was switched off is switched on again.
pub(crate) fn json_with_server(text: &str, command: &str, args: &[String]) -> Result<String, String> {
    let base = json_base(text);
    let root = json_parse(&base)?;
    if root.get("mcpServers").map(|s| !s.is_object()).unwrap_or(false) {
        return Err(unsupported_json());
    }
    let mut entry = match json_mcp_entry(&root) {
        Some(Value::Object(old)) => old.clone(),
        _ => serde_json::Map::new(),
    };
    entry.insert("args".to_string(), Value::Array(args.iter().cloned().map(Value::String).collect()));
    entry.insert("command".to_string(), Value::String(command.to_string()));
    if entry.get("disabled") == Some(&Value::Bool(true)) {
        entry.insert("disabled".to_string(), Value::Bool(false));
    }
    let entry = Value::Object(entry);
    let edited = json_set(&base, &["mcpServers", SERVER_NAME], &entry)?;
    json_proven(&base, edited, |want| want["mcpServers"][SERVER_NAME] = entry.clone())
}

/// The settings text without `mcpServers.desk2d`.
pub(crate) fn json_without_server(text: &str) -> Result<String, String> {
    if text.trim_start_matches('\u{feff}').trim().is_empty() {
        return Ok(text.to_string());
    }
    let edited = json_unset(text, &["mcpServers", SERVER_NAME])?;
    json_proven(text, edited, |want| {
        if let Some(servers) = want.get_mut("mcpServers").and_then(Value::as_object_mut) {
            servers.remove(SERVER_NAME);
        }
    })
}

fn json_allow_list(root: &Value) -> Vec<&str> {
    root.get("permissions")
        .and_then(|p| p.get("allow"))
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default()
}

/// True when `permissions.allow` of a settings file holds one of `rules`.
pub(crate) fn json_has_allow_rule(text: &str, rules: &[&str]) -> bool {
    serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')).map(|root| json_allow_list(&root).iter().any(|r| rules.contains(r))).unwrap_or(false)
}

/// The settings text with `rule` in `permissions.allow` (once).
pub(crate) fn json_with_allow_rule(text: &str, rule: &str) -> Result<String, String> {
    let base = json_base(text);
    let root = json_parse(&base)?;
    if json_allow_list(&root).contains(&rule) {
        return Ok(text.to_string());
    }
    let style = json_style(&base);
    let item = serde_json::to_string(rule).map_err(|e| fail("internal", e))?;
    let edited = match json_locate(&base, &["permissions", "allow"])? {
        JsonSpot::Found { start, end, depth } => {
            let (items, close) = json_items(&base, start).ok_or_else(unsupported_json)?;
            let inline = !base[start..end].contains('\n');
            json_insert(&base, start, close, items.last().map(|i| i.1), &item, &style, depth + 1, inline)
        }
        JsonSpot::Missing { .. } => json_set(&base, &["permissions", "allow"], &Value::Array(vec![Value::String(rule.to_string())]))?,
    };
    json_proven(&base, edited, |want| {
        let allow = &mut want["permissions"]["allow"];
        match allow.as_array_mut() {
            Some(list) => list.push(Value::String(rule.to_string())),
            None => *allow = Value::Array(vec![Value::String(rule.to_string())]),
        }
    })
}

/// The settings text without any of `rules` in `permissions.allow`.
pub(crate) fn json_without_allow_rules(text: &str, rules: &[&str]) -> Result<String, String> {
    let mut current = text.to_string();
    while json_has_allow_rule(&current, rules) {
        let JsonSpot::Found { start, .. } = json_locate(&current, &["permissions", "allow"])? else { return Err(unsupported_json()) };
        let (items, close) = json_items(&current, start).ok_or_else(unsupported_json)?;
        let is_rule = |span: &(usize, usize)| serde_json::from_str::<String>(&current[span.0..span.1]).map(|s| rules.contains(&s.as_str())).unwrap_or(false);
        let Some(index) = items.iter().position(is_rule) else { return Err(unsupported_json()) };
        let removed = items.get(index).and_then(|span| serde_json::from_str::<String>(&current[span.0..span.1]).ok()).unwrap_or_default();
        let edited = json_remove(&current, start, close, &items, index);
        current = json_proven(&current, edited, |want| {
            if let Some(list) = want["permissions"]["allow"].as_array_mut() {
                if let Some(at) = list.iter().position(|v| v.as_str() == Some(removed.as_str())) {
                    list.remove(at);
                }
            }
        })?;
    }
    Ok(current)
}

/// Where Claude Desktop keeps `claude_desktop_config.json`.
fn claude_desktop_dir(env: &ConnectEnv) -> Option<PathBuf> {
    if cfg!(windows) {
        env.appdata.as_ref().map(|d| d.join("Claude"))
    } else if cfg!(target_os = "macos") {
        env.home.as_ref().map(|h| h.join("Library").join("Application Support").join("Claude"))
    } else {
        env.home.as_ref().map(|h| h.join(".config").join("Claude"))
    }
}

fn gemini_dir(env: &ConnectEnv) -> Option<PathBuf> {
    env.home.as_ref().map(|h| h.join(".gemini"))
}

/// The `mcpServers` settings file of an AI app that is connected by editing that file.
fn json_client_path(env: &ConnectEnv, client: &str) -> Option<PathBuf> {
    match client {
        CLIENT_ANTIGRAVITY => gemini_dir(env).map(|d| d.join("config").join("mcp_config.json")),
        CLIENT_CURSOR => env.home.as_ref().map(|h| h.join(".cursor").join("mcp.json")),
        CLIENT_CLAUDE_DESKTOP => claude_desktop_dir(env).map(|d| d.join("claude_desktop_config.json")),
        _ => None,
    }
}

fn json_client_installed(env: &ConnectEnv, client: &str) -> bool {
    let is_dir = |dir: Option<PathBuf>| dir.map(|d| d.is_dir()).unwrap_or(false);
    match client {
        CLIENT_ANTIGRAVITY => {
            is_dir(gemini_dir(env).map(|d| d.join("config"))) || is_dir(gemini_dir(env).map(|d| d.join("antigravity-cli"))) || find_cli(env, "agy").is_some()
        }
        CLIENT_CURSOR => is_dir(env.home.as_ref().map(|h| h.join(".cursor"))),
        CLIENT_CLAUDE_DESKTOP => is_dir(claude_desktop_dir(env)),
        _ => false,
    }
}

fn json_client_status(env: &ConnectEnv, client: &str) -> AgentClientStatus {
    let text = json_client_path(env, client).and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
    let mut found = status(client, client_name(client), json_client_installed(env, client), json_server(&text), &env.exe, approval_read(env, client));
    found.disabled = found.command.is_some() && json_server_disabled(&text);
    found
}

fn json_client_apply(env: &ConnectEnv, client: &str, server: Option<&[String]>) -> Result<(), String> {
    let path = json_client_path(env, client).ok_or_else(no_home)?;
    if !json_client_installed(env, client) {
        return Err(not_installed(client));
    }
    let exe = env.exe.to_string_lossy().into_owned();
    edit_settings(&path, |current| match server {
        Some(args) => json_with_server(current, &exe, args),
        None => json_without_server(current),
    })
}

// ---------------------------------------------------------------------------------------------
// "Do not ask before every step": the AI app's own permission rule for the Desk2D server
// ---------------------------------------------------------------------------------------------

/// The settings file and the allow rules of an AI app whose permission Desk2D sets in a JSON file.
/// The first rule is the one Desk2D writes; all of them count as "set" and are removed again.
fn approval_rules(env: &ConnectEnv, client: &str) -> Option<(PathBuf, &'static [&'static str])> {
    match client {
        CLIENT_CLAUDE => {
            let dir = env.claude_config_dir.clone().or_else(|| env.home.as_ref().map(|h| h.join(".claude")))?;
            Some((dir.join("settings.json"), &["mcp__desk2d", "mcp__desk2d__*"]))
        }
        CLIENT_ANTIGRAVITY => Some((gemini_dir(env)?.join("antigravity-cli").join("settings.json"), &["mcp(desk2d/*)"])),
        _ => None,
    }
}

fn approval_read(env: &ConnectEnv, client: &str) -> Option<bool> {
    let (path, rules) = approval_rules(env, client)?;
    Some(std::fs::read_to_string(path).map(|text| json_has_allow_rule(&text, rules)).unwrap_or(false))
}

fn approval_apply(env: &ConnectEnv, client: &str, allow: bool) -> Result<(), String> {
    let Some((path, rules)) = approval_rules(env, client) else { return Ok(()) };
    edit_settings(&path, |current| {
        if !allow {
            // A file that is not plain JSON (comments) but names the rule: it cannot be taken out, and saying
            // nothing would leave the user believing it was.
            if json_parse(&json_base(current)).is_err() && rules.iter().any(|rule| current.contains(rule)) {
                return Err(unsupported_json());
            }
            json_without_allow_rules(current, rules)
        } else if json_has_allow_rule(current, rules) {
            Ok(current.to_string())
        } else {
            json_with_allow_rule(current, rules[0])
        }
    })
}

// ---------------------------------------------------------------------------------------------
// The AI apps' own command lines
// ---------------------------------------------------------------------------------------------

pub(crate) fn find_cli(env: &ConnectEnv, base: &str) -> Option<PathBuf> {
    let names: Vec<String> = if cfg!(windows) { vec![format!("{base}.exe"), format!("{base}.cmd")] } else { vec![base.to_string()] };
    let local_bin = env.home.as_ref().map(|h| h.join(".local").join("bin"));
    env.path_dirs.iter().chain(local_bin.iter()).flat_map(|dir| names.iter().map(move |n| dir.join(n))).find(|p| p.is_file())
}

fn claude_json_path(env: &ConnectEnv) -> Option<PathBuf> {
    env.claude_config_dir.clone().or_else(|| env.home.clone()).map(|d| d.join(".claude.json"))
}

fn claude_status(env: &ConnectEnv) -> AgentClientStatus {
    let installed = find_cli(env, "claude").is_some();
    let registered = claude_json_path(env).and_then(|p| std::fs::read_to_string(p).ok()).and_then(|t| json_server(&t));
    status(CLIENT_CLAUDE, client_name(CLIENT_CLAUDE), installed, registered, &env.exe, approval_read(env, CLIENT_CLAUDE))
}

/// Run the AI app's own command line without a console window. `Ok` carries what it printed, `Err` its last words.
pub(crate) fn run_cli(program: &Path, args: &[String], env: &ConnectEnv) -> Result<String, String> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // The same places this process reads, so a scratch profile is also the command line's profile.
    if let Some(dir) = &env.claude_config_dir {
        cmd.env("CLAUDE_CONFIG_DIR", dir);
    }
    if let Some(dir) = &env.codex_home {
        cmd.env("CODEX_HOME", dir);
    }
    if let Some(dir) = &env.home {
        cmd.env(if cfg!(windows) { "USERPROFILE" } else { "HOME" }, dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| fail("cli-start", format!("Cannot start {}: {e}", program.display())))?;
    // Read both pipes while the command runs, so a talkative command cannot block on a full pipe.
    fn drain(pipe: Option<impl std::io::Read + Send + 'static>) -> std::sync::mpsc::Receiver<String> {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut text = String::new();
            if let Some(mut pipe) = pipe {
                let mut bytes = Vec::new();
                let _ = pipe.read_to_end(&mut bytes);
                text = String::from_utf8_lossy(&bytes).into_owned();
            }
            let _ = tx.send(text);
        });
        rx
    }
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());
    let started = Instant::now();
    let exit = loop {
        match child.try_wait() {
            Ok(Some(exit)) => break exit,
            Ok(None) if started.elapsed() > CLI_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(fail("cli-timeout", "The AI app's command did not finish in time."));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(e) => return Err(fail("cli-wait", format!("Cannot wait for the AI app's command: {e}"))),
        }
    };
    let wait = Duration::from_secs(5);
    let out = stdout.recv_timeout(wait).unwrap_or_default();
    if exit.success() {
        return Ok(out);
    }
    let text = stderr.recv_timeout(wait).unwrap_or_default();
    let detail: String = text.trim().chars().take(300).collect();
    Err(fail("cli-failed", if detail.is_empty() { "The AI app's command failed.".to_string() } else { detail }))
}

/// The Desk2D entry Claude Code has now, with everything `claude mcp add` can write back.
#[derive(Debug, PartialEq)]
struct ClaudeEntry {
    command: String,
    args: Vec<String>,
    /// Environment variables the user put on the entry.
    env: Vec<(String, String)>,
}

/// Read the Desk2D entry of Claude Code. `Ok(None)` = there is none. An entry that holds something
/// Desk2D could not put back (another kind of server, settings it does not know, values that cannot be
/// passed on a command line) is an error, so that an update never silently drops it.
fn claude_entry(env: &ConnectEnv) -> Result<Option<ClaudeEntry>, String> {
    let custom = || {
        fail(
            "claude-entry-custom",
            "The Desk2D entry in Claude Code has settings of your own that Desk2D cannot carry over. Press Remove first (they are then gone), or change the entry with Claude Code's own \"claude mcp\" commands.",
        )
    };
    let Some(text) = claude_json_path(env).and_then(|p| std::fs::read_to_string(p).ok()) else { return Ok(None) };
    let Ok(root) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else { return Ok(None) };
    let Some(entry) = json_mcp_entry(&root) else { return Ok(None) };
    let fields = entry.as_object().ok_or_else(custom)?;
    let mut found = ClaudeEntry { command: String::new(), args: Vec::new(), env: Vec::new() };
    for (key, value) in fields {
        match key.as_str() {
            "type" if value.as_str() == Some("stdio") => {}
            "command" => found.command = value.as_str().filter(|c| is_safe_launch_text(c)).ok_or_else(custom)?.to_string(),
            "args" => {
                for arg in value.as_array().ok_or_else(custom)? {
                    found.args.push(arg.as_str().filter(|a| is_safe_launch_text(a)).ok_or_else(custom)?.to_string());
                }
            }
            "env" => {
                for (name, text) in value.as_object().ok_or_else(custom)? {
                    let plain_name = !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && !name.starts_with(|c: char| c.is_ascii_digit());
                    let text = text.as_str().filter(|t| is_safe_launch_text(t) && !t.contains('%')).ok_or_else(custom)?;
                    if !plain_name {
                        return Err(custom());
                    }
                    found.env.push((name.clone(), text.to_string()));
                }
            }
            _ => return Err(custom()),
        }
    }
    if found.command.is_empty() {
        return Err(custom());
    }
    Ok(Some(found))
}

fn claude_apply(env: &ConnectEnv, server: Option<&[String]>) -> Result<(), String> {
    let cli = find_cli(env, "claude").ok_or_else(|| not_installed(CLIENT_CLAUDE))?;
    let word = |s: &str| s.to_string();
    // `claude mcp add <name> -e KEY=value … -- <command> <args…>`: the variables come after the name
    // (before it, Claude Code takes the name for one more variable).
    let add_words = |command: &str, args: &[String], vars: &[(String, String)]| {
        let mut add = vec![word("mcp"), word("add"), word("--scope"), word("user"), word(SERVER_NAME)];
        for (name, text) in vars {
            add.push(word("-e"));
            add.push(format!("{name}={text}"));
        }
        add.push(word("--"));
        add.push(command.to_string());
        add.extend(args.iter().cloned());
        add
    };
    let remove_words = [word("mcp"), word("remove"), word("--scope"), word("user"), word(SERVER_NAME)];
    let Some(args) = server else {
        let removed = run_cli(&cli, &remove_words, env);
        // "Not found" is fine; a failure only counts when the entry is still there.
        return if claude_status(env).command.is_some() { removed.map(|_| ()) } else { Ok(()) };
    };
    // Nothing is touched when the entry holds something that could not be put back.
    let before = claude_entry(env)?;
    let kept_vars: &[(String, String)] = before.as_ref().map(|old| old.env.as_slice()).unwrap_or(&[]);
    // Remove first so a changed mode or folder replaces the old entry; "not found" is fine.
    let _ = run_cli(&cli, &remove_words, env);
    run_cli(&cli, &add_words(&env.exe.to_string_lossy(), args, kept_vars), env).map(|_| ()).map_err(|error| {
        // The new entry was refused: put back the one that worked, so the user is not left without Desk2D.
        let Some(old) = &before else { return error };
        match run_cli(&cli, &add_words(&old.command, &old.args, &old.env), env) {
            Ok(_) => error,
            // "Already exists": the remove never went through, so the old entry is still there.
            Err(_) if claude_status(env).command.is_some() => error,
            Err(_) => fail(
                "claude-restore-failed",
                format!(
                    "Claude Code refused the new Desk2D entry, and the entry that was there before could not be put back, so Desk2D is not connected to Claude Code now. Press Connect again, or add it by hand (see \"Set it up by hand instead\"). Claude Code said: {}",
                    split_error_code(&error).1
                ),
            ),
        }
    })
}

/// Ask the AI app's own command line whether it sees Desk2D. `None` when there is none to ask.
fn verify(env: &ConnectEnv, client: &str) -> Option<bool> {
    let word = |s: &str| s.to_string();
    match client {
        CLIENT_CODEX => {
            let cli = find_cli(env, "codex")?;
            Some(run_cli(&cli, &[word("mcp"), word("get"), word(SERVER_NAME)], env).is_ok())
        }
        CLIENT_ANTIGRAVITY => {
            let cli = find_cli(env, "agy")?;
            let listed = run_cli(&cli, &[word("mcp"), word("list")], env).map(|out| out.lines().any(|line| line.split_whitespace().next() == Some(SERVER_NAME)));
            Some(listed.unwrap_or(false))
        }
        _ => None,
    }
}

// ---------------------------------------------------------------------------------------------
// Public surface
// ---------------------------------------------------------------------------------------------

pub fn statuses(env: &ConnectEnv) -> Vec<AgentClientStatus> {
    CLIENTS.iter().filter_map(|client| client_status(env, client).ok()).collect()
}

fn client_status(env: &ConnectEnv, client: &str) -> Result<AgentClientStatus, String> {
    match client {
        CLIENT_CODEX => Ok(codex_status(env)),
        CLIENT_CLAUDE => Ok(claude_status(env)),
        CLIENT_CLAUDE_DESKTOP | CLIENT_ANTIGRAVITY | CLIENT_CURSOR => Ok(json_client_status(env, client)),
        other => Err(fail("unknown-app", format!("Unknown AI app \"{other}\". Known: {}.", CLIENTS.join(", ")))),
    }
}

fn check_exe(env: &ConnectEnv) -> Result<(), String> {
    let exe = env.exe.to_string_lossy();
    if exe.is_empty() || !is_safe_launch_text(&exe) {
        return Err(fail("exe-path", "Desk2D is installed in a folder whose name cannot be used in an AI app's settings."));
    }
    Ok(())
}

pub fn connect(env: &ConnectEnv, client: &str, opts: &ConnectOptions) -> Result<AgentClientStatus, String> {
    client_status(env, client)?;
    check_exe(env)?;
    let args = launch_args(opts)?;
    match client {
        CLIENT_CODEX => codex_apply(env, Some((&args, opts.auto_approve)))?,
        CLIENT_CLAUDE => claude_apply(env, Some(&args))?,
        _ => json_client_apply(env, client, Some(&args))?,
    }
    approval_apply(env, client, opts.auto_approve).map_err(|e| {
        let detail = split_error_code(&e).1.to_string();
        fail("approval-not-set", format!("Desk2D is connected, but the setting that stops {} asking before every step could not be changed: {detail}", client_name(client)))
    })?;
    let mut after = client_status(env, client)?;
    if !after.connected {
        return Err(fail("not-kept", format!("{} did not keep the Desk2D entry. Add it by hand (see \"Set it up by hand instead\").", after.name)));
    }
    after.verified = verify(env, client);
    Ok(after)
}

pub fn disconnect(env: &ConnectEnv, client: &str) -> Result<AgentClientStatus, String> {
    client_status(env, client)?;
    match client {
        CLIENT_CODEX => codex_apply(env, None)?,
        CLIENT_CLAUDE => claude_apply(env, None)?,
        _ => json_client_apply(env, client, None)?,
    }
    // Desk2D is out of the AI app at this point: a rule that cannot be taken out is said as exactly that.
    approval_apply(env, client, false).map_err(|e| {
        let detail = split_error_code(&e).1.to_string();
        fail(
            "approval-not-removed",
            format!("Desk2D was removed from {}, but the setting that let it work without asking is still there and could not be removed: {detail}", client_name(client)),
        )
    })?;
    client_status(env, client)
}

fn ensure_available() -> Result<(), String> {
    if !mcp::mcp_compiled() {
        return Err(fail("no-mcp", "This Desk2D build does not include AI agent (MCP) support."));
    }
    if crate::is_running_as_msix_package() {
        return Err(fail("store-edition", "The Microsoft Store edition cannot be started by an AI app. Use the installer edition from desk2d.com."));
    }
    Ok(())
}

#[tauri::command]
pub async fn mcp_connect_status() -> Result<Vec<AgentClientStatus>, String> {
    ensure_available()?;
    tauri::async_runtime::spawn_blocking(|| statuses(&ConnectEnv::from_process())).await.map_err(|e| fail("internal", e))
}

#[tauri::command]
pub async fn mcp_connect_client(
    client: String,
    silent: bool,
    workspace: Option<String>,
    auto_approve: Option<bool>,
    read_only: Option<bool>,
) -> Result<AgentClientStatus, String> {
    ensure_available()?;
    let opts = ConnectOptions { silent, workspace, auto_approve: auto_approve.unwrap_or(true), read_only: read_only.unwrap_or(false) };
    tauri::async_runtime::spawn_blocking(move || connect(&ConnectEnv::from_process(), &client, &opts))
        .await
        .map_err(|e| fail("internal", e))?
}

#[tauri::command]
pub async fn mcp_disconnect_client(client: String) -> Result<AgentClientStatus, String> {
    ensure_available()?;
    tauri::async_runtime::spawn_blocking(move || disconnect(&ConnectEnv::from_process(), &client)).await.map_err(|e| fail("internal", e))?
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
            read_only: args.iter().any(|a| a == "--read-only"),
        };
        return Some(ConnectCli::Connect(value_after("--mcp-connect").unwrap_or_default(), opts));
    }
    None
}

/// Run a connect command line: one JSON line on stdout, exit code 0 on success.
pub fn run_connect_cli(cli: ConnectCli) -> i32 {
    let env = ConnectEnv::from_process();
    let result: Result<Value, String> = (|| {
        if !mcp::mcp_compiled() {
            return Err(fail("no-mcp", "This Desk2D build does not include AI agent (MCP) support."));
        }
        let one = |s: AgentClientStatus| serde_json::to_value(s).unwrap_or(Value::Null);
        match &cli {
            ConnectCli::Status => Ok(serde_json::to_value(statuses(&env)).unwrap_or(Value::Null)),
            ConnectCli::Connect(client, opts) => connect(&env, client, opts).map(one),
            ConnectCli::Disconnect(client) => disconnect(&env, client).map(one),
        }
    })();
    let (line, code) = match result {
        Ok(value) => (serde_json::json!({ "ok": true, "result": value }), 0),
        Err(error) => {
            let (code, message) = split_error_code(&error);
            (serde_json::json!({ "ok": false, "code": code.unwrap_or("error"), "error": message }), 1)
        }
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
        ConnectEnv { home: Some(dir.to_path_buf()), codex_home: Some(dir.join(".codex")), claude_config_dir: None, appdata: None, path_dirs: Vec::new(), exe: exe() }
    }

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn adds_the_server_table_to_an_empty_or_existing_codex_file() {
        let fresh = codex_toml_with_server("", "C:\\Apps\\desk2d.exe", &args(&["--mcp"]), false).unwrap();
        assert_eq!(fresh, "[mcp_servers.desk2d]\ncommand = \"C:\\\\Apps\\\\desk2d.exe\"\nargs = [\"--mcp\"]\ntool_timeout_sec = 600\n");
        assert_eq!(codex_toml_server(&fresh), Some(("C:\\Apps\\desk2d.exe".to_string(), args(&["--mcp"]))));

        let existing = "model = \"x\"\r\n\r\n[mcp_servers.node_repl]\r\ncommand = 'C:\\Tools\\node_repl.exe'\r\nargs = []\r\n\r\n[memories]\r\nuse = true\r\n";
        let next = codex_toml_with_server(existing, "C:\\Apps\\desk2d.exe", &args(&["--mcp", "--silent"]), false).unwrap();
        assert!(next.starts_with(existing.trim_end()), "everything that was there stays, byte for byte");
        assert!(next.ends_with("\r\n\r\n[mcp_servers.desk2d]\r\ncommand = \"C:\\\\Apps\\\\desk2d.exe\"\r\nargs = [\"--mcp\",\"--silent\"]\r\ntool_timeout_sec = 600\r\n"));
        assert_eq!(next.matches("[mcp_servers.desk2d]").count(), 1);
        assert!(!codex_toml_auto_approve(&next));

        // "Do not ask before every step": one extra key in our own table, read back as such.
        let trusted = codex_toml_with_server(existing, "C:\\Apps\\desk2d.exe", &args(&["--mcp"]), true).unwrap();
        assert!(trusted.ends_with("args = [\"--mcp\"]\r\ndefault_tools_approval_mode = \"approve\"\r\ntool_timeout_sec = 600\r\n"));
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
        assert!(next.contains("[mcp_servers.desk2d.env]\nA = \"1\"") && next.contains("B = 2"), "what the user added to the entry stays");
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

        let done = connect(&env, "codex", &ConnectOptions { silent: true, workspace: None, auto_approve: false, read_only: false }).unwrap();
        assert!(done.installed && done.connected);
        assert_eq!(done.auto_approve, Some(false));
        assert_eq!(done.args, args(&["--mcp", "--silent"]));
        let text = std::fs::read_to_string(&config).unwrap();
        assert!(text.starts_with("model = \"m\"\n\n[features]\na = true\n\n[mcp_servers.desk2d]\n"));
        assert_eq!(std::fs::read_to_string(dir.join(".codex").join("config.toml.desk2d-backup")).unwrap(), "model = \"m\"\n\n[features]\na = true\n");
        let mut left: Vec<String> = std::fs::read_dir(dir.join(".codex")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, ["config.toml", "config.toml.desk2d-backup"], "no temporary or lock file stays behind");

        // Another Desk2D installation registered: shown, but not "connected".
        let mut elsewhere = env.clone();
        elsewhere.exe = if cfg!(windows) { PathBuf::from("D:\\Other\\desk2d.exe") } else { PathBuf::from("/other/desk2d") };
        let other = codex_status(&elsewhere);
        assert!(other.command.is_some() && !other.connected);

        // The default is to let the AI app work without a question before every step.
        let trusted = connect(&env, "codex", &ConnectOptions::default()).unwrap();
        assert_eq!(trusted.auto_approve, Some(true));
        assert_eq!(std::fs::read_to_string(&config).unwrap().matches("default_tools_approval_mode").count(), 1);

        // Switched off in Codex's own settings: still this Desk2D, but Codex does not start it. The status says so,
        // and connecting again switches it on.
        assert!(!trusted.disabled && !serde_json::to_string(&trusted).unwrap().contains("disabled"));
        let on = std::fs::read_to_string(&config).unwrap();
        std::fs::write(&config, on.replacen("[mcp_servers.desk2d]\n", "[mcp_servers.desk2d]\nenabled = false\n", 1)).unwrap();
        let off = codex_status(&env);
        assert!(off.connected && off.disabled);
        assert_eq!(serde_json::to_value(&off).unwrap()["disabled"], true);
        assert!(!codex_status(&elsewhere).connected && codex_status(&elsewhere).disabled, "also when it is another installation's entry");
        let back = connect(&env, "codex", &ConnectOptions::default()).unwrap();
        assert!(back.connected && !back.disabled);
        assert!(!std::fs::read_to_string(&config).unwrap().contains("enabled = false"));

        let gone = disconnect(&env, "codex").unwrap();
        assert!(!gone.connected && gone.command.is_none() && gone.auto_approve.is_none());
        assert_eq!(std::fs::read_to_string(&config).unwrap(), "model = \"m\"\n\n[features]\na = true\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_claude_code_registration_and_validates_options() {
        let json = r#"{"numStartups":3,"mcpServers":{"other":{"command":"x"},"desk2d":{"type":"stdio","command":"C:\\Program Files\\Desk2D\\desk2d.exe","args":["--mcp","--silent"],"env":{}}}}"#;
        assert_eq!(json_server(json), Some(("C:\\Program Files\\Desk2D\\desk2d.exe".to_string(), args(&["--mcp", "--silent"]))));
        assert_eq!(json_server("{\"mcpServers\":{}}"), None);
        assert_eq!(json_server("not json"), None);

        let dir = scratch();
        let env = env_in(&dir);
        let before = claude_status(&env);
        assert!(!before.installed && !before.connected, "no claude command in an empty PATH");
        assert!(connect(&env, "claude", &ConnectOptions::default()).unwrap_err().contains("Claude Code"));
        assert!(connect(&env, "notepad", &ConnectOptions::default()).unwrap_err().contains("Unknown AI app"));
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(launch_args(&ConnectOptions::default()).unwrap(), args(&["--mcp"]));
        let ws = if cfg!(windows) { "C:\\Jobs\\Laser Parts" } else { "/jobs/laser parts" };
        assert_eq!(
            launch_args(&ConnectOptions { silent: true, workspace: Some(format!(" {ws} ")), auto_approve: true, read_only: false }).unwrap(),
            args(&["--mcp", "--silent", "--workspace", ws])
        );
        assert_eq!(
            launch_args(&ConnectOptions { silent: true, workspace: Some(ws.to_string()), auto_approve: true, read_only: true }).unwrap(),
            args(&["--mcp", "--silent", "--read-only", "--workspace", ws])
        );
        assert_eq!(
            parse_connect_cli(["--mcp-connect", "cursor", "--read-only"]),
            Some(ConnectCli::Connect("cursor".to_string(), ConnectOptions { silent: false, workspace: None, auto_approve: true, read_only: true }))
        );
        assert!(launch_args(&ConnectOptions { silent: false, workspace: Some("relative\\folder".to_string()), auto_approve: true, read_only: false }).is_err());
        assert!(launch_args(&ConnectOptions { silent: false, workspace: Some("C:\\a\"b".to_string()), auto_approve: true, read_only: false }).is_err());
        // Separators at the end are not part of the folder (a shell may even double them); a root keeps its one.
        for (given, stored) in [("C:\\My Jobs\\", "C:\\My Jobs"), ("C:\\My Jobs\\\\", "C:\\My Jobs"), ("C:\\", "C:\\"), ("C:\\\\", "C:\\"), ("/jobs/x//", "/jobs/x"), ("/", "/"), ("C:\\Jobs", "C:\\Jobs")] {
            assert_eq!(without_trailing_separators(given), stored, "{given}");
        }
        let ended = if cfg!(windows) { "C:\\Jobs\\Laser Parts\\" } else { "/jobs/laser parts/" };
        assert_eq!(launch_args(&ConnectOptions { silent: false, workspace: Some(ended.to_string()), auto_approve: true, read_only: false }).unwrap(), args(&["--mcp", "--workspace", ws]));
    }

    #[test]
    fn parses_the_connect_command_line() {
        assert_eq!(parse_connect_cli(["--mcp"]), None);
        assert_eq!(parse_connect_cli(["drawing.dxf"]), None);
        assert_eq!(parse_connect_cli(["--mcp-connect-status"]), Some(ConnectCli::Status));
        assert_eq!(parse_connect_cli(["--mcp-disconnect", "codex"]), Some(ConnectCli::Disconnect("codex".to_string())));
        assert_eq!(
            parse_connect_cli(["--mcp-connect", "claude", "--silent", "--workspace", "C:\\Jobs"]),
            Some(ConnectCli::Connect("claude".to_string(), ConnectOptions { silent: true, workspace: Some("C:\\Jobs".to_string()), auto_approve: true, read_only: false }))
        );
        assert_eq!(
            parse_connect_cli(["--mcp-connect", "codex", "--ask-first"]),
            Some(ConnectCli::Connect("codex".to_string(), ConnectOptions { silent: false, workspace: None, auto_approve: false, read_only: false }))
        );
        assert_eq!(parse_connect_cli(["--mcp-connect"]), Some(ConnectCli::Connect(String::new(), ConnectOptions::default())));
    }

    #[test]
    fn adds_and_removes_the_server_in_a_json_settings_file_without_touching_the_rest() {
        let exe = "C:\\Apps\\desk2d.exe";
        // An empty file (Antigravity creates it that way) becomes a small, complete document.
        let fresh = json_with_server("", exe, &args(&["--mcp"])).unwrap();
        assert_eq!(fresh, "{\n  \"mcpServers\": {\n    \"desk2d\": {\n      \"args\": [\n        \"--mcp\"\n      ],\n      \"command\": \"C:\\\\Apps\\\\desk2d.exe\"\n    }\n  }\n}\n");
        assert_eq!(json_server(&fresh), Some((exe.to_string(), args(&["--mcp"]))));
        assert_eq!(json_without_server(&fresh).unwrap(), "{\n  \"mcpServers\": {}\n}\n");
        assert_eq!(json_without_server("").unwrap(), "");

        // A real-looking file: four-space indent, CRLF, an inline array, odd spacing, no final newline.
        let existing = "{\r\n    \"theme\" : \"dark\",\r\n    \"mcpServers\": {\r\n        \"files\": { \"command\": \"npx\", \"args\": [\"-y\", \"server-filesystem\", \"C:\\\\Work {a}\"] },\r\n        \"notes\": {\"command\": \"node\"}\r\n    },\r\n    \"numbers\": [1, 2.50, 1e3]\r\n}";
        let next = json_with_server(existing, exe, &args(&["--mcp", "--silent"])).unwrap();
        let ours = ",\r\n        \"desk2d\": {\r\n            \"args\": [\r\n                \"--mcp\",\r\n                \"--silent\"\r\n            ],\r\n            \"command\": \"C:\\\\Apps\\\\desk2d.exe\"\r\n        }";
        assert_eq!(next, existing.replacen("{\"command\": \"node\"}", &format!("{{\"command\": \"node\"}}{ours}"), 1), "only our member is added, in the file's own style");
        assert_eq!(json_server(&next), Some((exe.to_string(), args(&["--mcp", "--silent"]))));
        // Same request again: nothing changes. Removing gives the original back byte for byte.
        assert_eq!(json_with_server(&next, exe, &args(&["--mcp", "--silent"])).unwrap(), next);
        assert_eq!(json_without_server(&next).unwrap(), existing);

        // No `mcpServers` yet (Claude Desktop with only preferences), with a byte-order mark: the mark
        // is dropped, because the AI apps' own JSON readers reject a file that starts with one.
        let prefs = "\u{feff}{\n  \"preferences\": {\n    \"sidebar\": true\n  }\n}\n";
        let added = json_with_server(prefs, exe, &args(&["--mcp"])).unwrap();
        assert!(added.starts_with("{\n  \"preferences\": {\n    \"sidebar\": true\n  },\n  \"mcpServers\": {\n    \"desk2d\": {"));
        assert_eq!(json_without_server(&added).unwrap(), "{\n  \"preferences\": {\n    \"sidebar\": true\n  },\n  \"mcpServers\": {}\n}\n");
        // Connected already, but the file still starts with a mark: connecting again repairs it.
        let marked = format!("\u{feff}{added}");
        assert_eq!(json_with_server(&marked, exe, &args(&["--mcp"])).unwrap(), added);
        assert_eq!(json_with_allow_rule("\u{feff}{}\n", "mcp(desk2d/*)").unwrap().chars().next(), Some('{'));

        // An old entry is replaced in place; what the user added to it stays and "disabled" is lifted.
        let old = "{\n  \"mcpServers\": {\n    \"desk2d\": {\"command\": \"D:\\\\Old\\\\desk2d.exe\", \"args\": [\"--mcp\"], \"env\": {\"A\": \"1\"}, \"disabled\": true},\n    \"other\": {\"command\": \"x\"}\n  }\n}\n";
        let replaced = json_with_server(old, exe, &args(&["--mcp"])).unwrap();
        assert_eq!(json_server(&replaced), Some((exe.to_string(), args(&["--mcp"]))));
        let root: Value = serde_json::from_str(&replaced).unwrap();
        assert_eq!(root["mcpServers"]["desk2d"]["env"]["A"], "1");
        assert_eq!(root["mcpServers"]["desk2d"]["disabled"], false);
        assert!(replaced.ends_with(",\n    \"other\": {\"command\": \"x\"}\n  }\n}\n"), "the neighbour keeps its bytes");
        assert_eq!(json_without_server(&replaced).unwrap(), "{\n  \"mcpServers\": {\n    \"other\": {\"command\": \"x\"}\n  }\n}\n");
        // First of several members, and a one-line file.
        assert_eq!(json_without_server("{\"mcpServers\":{\"desk2d\":{\"command\":\"x\"},\"b\":{}}}").unwrap(), "{\"mcpServers\":{\"b\":{}}}");
        assert_eq!(json_server(&json_with_server("{\"mcpServers\":{\"b\":{}}}", exe, &args(&["--mcp"])).unwrap()), Some((exe.to_string(), args(&["--mcp"]))));
    }

    #[test]
    fn refuses_json_it_cannot_edit_safely() {
        for text in [
            "// my servers\n{ \"mcpServers\": {} }\n",
            "{ \"mcpServers\": { \"a\": {}, } }",
            "{ \"mcpServers\": [] }",
            "[]",
            "{ \"mcpServers\": \"none\" }",
            "{",
        ] {
            let error = json_with_server(text, "C:\\a.exe", &args(&["--mcp"])).unwrap_err();
            assert_eq!(split_error_code(&error).0, Some("settings-unsupported"), "{text}");
        }
        assert!(json_without_server("// comment\n{}").is_err());
        assert_eq!(json_server("// comment\n{}"), None);
    }

    #[test]
    fn adds_and_removes_an_allow_rule_in_a_settings_file() {
        let rule = "mcp__desk2d";
        let fresh = json_with_allow_rule("", rule).unwrap();
        assert_eq!(fresh, "{\n  \"permissions\": {\n    \"allow\": [\n      \"mcp__desk2d\"\n    ]\n  }\n}\n");
        assert!(json_has_allow_rule(&fresh, &[rule]));
        assert_eq!(json_with_allow_rule(&fresh, rule).unwrap(), fresh, "once is enough");
        assert_eq!(json_without_allow_rules(&fresh, &[rule]).unwrap(), "{\n  \"permissions\": {\n    \"allow\": []\n  }\n}\n");

        // An existing list on one line, and one over several lines: the file's own style is kept.
        let inline = "{\n  \"model\": \"x\",\n  \"permissions\": {\n    \"allow\": [\"Bash(npm run test:*)\", \"Read(~/.zshrc)\"],\n    \"deny\": []\n  }\n}\n";
        let added = json_with_allow_rule(inline, rule).unwrap();
        assert_eq!(added, inline.replace("\"Read(~/.zshrc)\"]", "\"Read(~/.zshrc)\", \"mcp__desk2d\"]"));
        assert_eq!(json_without_allow_rules(&added, &[rule, "mcp__desk2d__*"]).unwrap(), inline);
        let lines = "{\n  \"permissions\": {\n    \"allow\": [\n      \"a\",\n      \"b\"\n    ]\n  }\n}\n";
        let added = json_with_allow_rule(lines, "mcp(desk2d/*)").unwrap();
        assert_eq!(added, lines.replace("\"b\"\n", "\"b\",\n      \"mcp(desk2d/*)\"\n"));
        assert_eq!(json_without_allow_rules(&added, &["mcp(desk2d/*)"]).unwrap(), lines);

        // Both spellings of the Claude Code rule count, and both go away.
        let both = "{\"permissions\":{\"allow\":[\"mcp__desk2d__*\",\"x\",\"mcp__desk2d\"]}}";
        assert!(json_has_allow_rule(both, &["mcp__desk2d", "mcp__desk2d__*"]));
        assert_eq!(json_without_allow_rules(both, &["mcp__desk2d", "mcp__desk2d__*"]).unwrap(), "{\"permissions\":{\"allow\":[\"x\"]}}");
        // Other settings without a permissions block; a rule for another server is not ours.
        assert_eq!(json_with_allow_rule("{\n  \"theme\": \"dark\"\n}\n", rule).unwrap(), "{\n  \"theme\": \"dark\",\n  \"permissions\": {\n    \"allow\": [\n      \"mcp__desk2d\"\n    ]\n  }\n}\n");
        assert!(!json_has_allow_rule("{\"permissions\":{\"allow\":[\"mcp__other\"]}}", &[rule]));
        assert!(json_with_allow_rule("{\"permissions\":{\"allow\":\"all\"}}", rule).is_err());
    }

    #[test]
    fn connects_antigravity_cursor_and_claude_desktop_in_real_files() {
        let dir = scratch();
        let mut env = env_in(&dir);
        env.appdata = Some(dir.join("AppData"));
        for client in ["antigravity", "cursor", "claude-desktop"] {
            assert!(!client_status(&env, client).unwrap().installed, "{client}: nothing installed in an empty profile");
            let error = connect(&env, client, &ConnectOptions::default()).unwrap_err();
            assert_eq!(split_error_code(&error).0, Some("not-installed"), "{client}");
        }
        assert_eq!(statuses(&env).iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["claude", "claude-desktop", "codex", "antigravity", "cursor"]);

        // Antigravity: the server file and its permission rule; both go away again on "Remove".
        let gemini = dir.join(".gemini");
        std::fs::create_dir_all(gemini.join("config")).unwrap();
        std::fs::write(gemini.join("config").join("mcp_config.json"), "").unwrap();
        let done = connect(&env, "antigravity", &ConnectOptions::default()).unwrap();
        assert!(done.installed && done.connected && done.verified.is_none());
        assert_eq!(done.auto_approve, Some(true));
        assert_eq!(done.args, args(&["--mcp"]));
        let rules = gemini.join("antigravity-cli").join("settings.json");
        assert_eq!(std::fs::read_to_string(&rules).unwrap(), "{\n  \"permissions\": {\n    \"allow\": [\n      \"mcp(desk2d/*)\"\n    ]\n  }\n}\n");
        let asking = connect(&env, "antigravity", &ConnectOptions { silent: true, workspace: None, auto_approve: false, read_only: false }).unwrap();
        assert_eq!((asking.auto_approve, asking.args.clone()), (Some(false), args(&["--mcp", "--silent"])));
        assert!(!std::fs::read_to_string(&rules).unwrap().contains("desk2d"));
        let gone = disconnect(&env, "antigravity").unwrap();
        assert!(!gone.connected && gone.command.is_none() && gone.auto_approve.is_none());
        assert_eq!(std::fs::read_to_string(gemini.join("config").join("mcp_config.json")).unwrap(), "{\n  \"mcpServers\": {}\n}\n");
        // Remove with a rule file Desk2D cannot edit: Desk2D is out, and the message says what stayed behind.
        connect(&env, "antigravity", &ConnectOptions::default()).unwrap();
        let commented = "// my rules\n{ \"permissions\": { \"allow\": [\"mcp(desk2d/*)\"] } }\n";
        std::fs::write(&rules, commented).unwrap();
        let error = disconnect(&env, "antigravity").unwrap_err();
        assert_eq!(split_error_code(&error).0, Some("approval-not-removed"), "{error}");
        assert!(error.contains("Desk2D was removed from Antigravity"), "{error}");
        assert!(!client_status(&env, "antigravity").unwrap().connected);
        assert_eq!(std::fs::read_to_string(&rules).unwrap(), commented);
        std::fs::remove_file(&rules).unwrap();

        // Cursor: an existing file with another server keeps every byte of it.
        let cursor = dir.join(".cursor");
        std::fs::create_dir_all(&cursor).unwrap();
        let before = "{\n  \"mcpServers\": {\n    \"docs\": { \"url\": \"https://example.com/mcp\" }\n  }\n}\n";
        std::fs::write(cursor.join("mcp.json"), before).unwrap();
        let done = connect(&env, "cursor", &ConnectOptions::default()).unwrap();
        assert!(done.connected && done.auto_approve.is_none(), "Cursor has no permission setting Desk2D manages");
        assert_eq!(std::fs::read_to_string(cursor.join("mcp.json.desk2d-backup")).unwrap(), before);
        assert!(std::fs::read_to_string(cursor.join("mcp.json")).unwrap().starts_with("{\n  \"mcpServers\": {\n    \"docs\": { \"url\": \"https://example.com/mcp\" },\n    \"desk2d\": {"));
        // Switched off in the AI app (as Cursor and others write it): reported, and lifted by connecting again.
        assert!(!done.disabled);
        let on = std::fs::read_to_string(cursor.join("mcp.json")).unwrap();
        std::fs::write(cursor.join("mcp.json"), on.replacen("\"desk2d\": {", "\"desk2d\": {\n      \"disabled\": true,", 1)).unwrap();
        let off = client_status(&env, "cursor").unwrap();
        assert!(off.connected && off.disabled);
        assert_eq!(serde_json::to_value(&off).unwrap()["disabled"], true);
        let back = connect(&env, "cursor", &ConnectOptions::default()).unwrap();
        assert!(back.connected && !back.disabled);
        disconnect(&env, "cursor").unwrap();
        assert_eq!(std::fs::read_to_string(cursor.join("mcp.json")).unwrap(), before);

        // Claude Desktop: the settings folder decides; a broken file is left alone.
        let claude_dir = claude_desktop_dir(&env).unwrap();
        std::fs::create_dir_all(&claude_dir).unwrap();
        let config = claude_dir.join("claude_desktop_config.json");
        let done = connect(&env, "claude-desktop", &ConnectOptions::default()).unwrap();
        assert!(done.connected);
        assert_eq!(json_server(&std::fs::read_to_string(&config).unwrap()), Some((exe().to_string_lossy().into_owned(), args(&["--mcp"]))));
        std::fs::write(&config, "{ broken").unwrap();
        let error = connect(&env, "claude-desktop", &ConnectOptions::default()).unwrap_err();
        assert_eq!(split_error_code(&error).0, Some("settings-unsupported"));
        assert_eq!(std::fs::read_to_string(&config).unwrap(), "{ broken");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sets_the_claude_code_permission_rule_next_to_its_settings() {
        let dir = scratch();
        let mut env = env_in(&dir);
        env.claude_config_dir = Some(dir.join("claude"));
        std::fs::create_dir_all(dir.join("claude")).unwrap();
        let settings = dir.join("claude").join("settings.json");
        assert_eq!(approval_read(&env, "claude"), Some(false));
        approval_apply(&env, "claude", true).unwrap();
        assert_eq!(std::fs::read_to_string(&settings).unwrap(), "{\n  \"permissions\": {\n    \"allow\": [\n      \"mcp__desk2d\"\n    ]\n  }\n}\n");
        assert_eq!(approval_read(&env, "claude"), Some(true));
        approval_apply(&env, "claude", true).unwrap();
        assert_eq!(std::fs::read_to_string(&settings).unwrap().matches("mcp__desk2d").count(), 1);
        approval_apply(&env, "claude", false).unwrap();
        assert_eq!(approval_read(&env, "claude"), Some(false));
        // Apps without such a file: nothing to do, nothing written.
        assert_eq!(approval_read(&env, "cursor"), None);
        approval_apply(&env, "cursor", true).unwrap();
        approval_apply(&env, "codex", true).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_what_the_user_added_to_the_codex_table_and_proves_every_edit() {
        // Changed in place: the user's own keys, comments and sub-tables stay; a time limit they chose is kept.
        let mine = "[mcp_servers.desk2d] # old [v1]\n# my note\ncommand = 'D:\\Old\\desk2d.exe'\nargs = ['--mcp']\nstartup_timeout_sec = 30\ntool_timeout_sec = 120\n\n[mcp_servers.desk2d.env]\nA = \"1\"\n\n# about the next one\n[mcp_servers.other]\ncommand = \"x\"\n";
        let next = codex_toml_with_server(mine, "C:\\New\\desk2d.exe", &args(&["--mcp", "--silent"]), true).unwrap();
        assert_eq!(
            next,
            "[mcp_servers.desk2d] # old [v1]\n# my note\ncommand = \"C:\\\\New\\\\desk2d.exe\"\nargs = [\"--mcp\",\"--silent\"]\nstartup_timeout_sec = 30\ntool_timeout_sec = 120\ndefault_tools_approval_mode = \"approve\"\n\n[mcp_servers.desk2d.env]\nA = \"1\"\n\n# about the next one\n[mcp_servers.other]\ncommand = \"x\"\n"
        );
        // "Ask first" takes the approval line out again and nothing else.
        let asking = codex_toml_with_server(&next, "C:\\New\\desk2d.exe", &args(&["--mcp", "--silent"]), false).unwrap();
        assert_eq!(asking, next.replace("default_tools_approval_mode = \"approve\"\n", ""));
        // Removing takes the table, its sub-table and nothing else.
        assert_eq!(codex_toml_without_server(&next).unwrap(), "# about the next one\n[mcp_servers.other]\ncommand = \"x\"\n");
        // An entry that was switched off is switched on.
        let off = "[mcp_servers.desk2d]\ncommand = \"C:\\\\a.exe\"\nargs = [\"--mcp\"]\nenabled = false\ntool_timeout_sec = 600\n";
        assert_eq!(codex_toml_with_server(off, "C:\\a.exe", &args(&["--mcp"]), false).unwrap(), off.replace("enabled = false", "enabled = true"));

        // A line that looks like our table inside a multi-line text is text: Desk2D is added after it and
        // taken out again without touching the text.
        let inside = "developer_instructions = \"\"\"\nExample:\n[mcp_servers.desk2d]\ncommand = \"x\"\n\"\"\"\nmodel = \"m\"\n";
        let added = codex_toml_with_server(inside, "C:\\a.exe", &args(&["--mcp"]), false).unwrap();
        assert!(added.starts_with(inside) && added.ends_with("\n[mcp_servers.desk2d]\ncommand = \"C:\\\\a.exe\"\nargs = [\"--mcp\"]\ntool_timeout_sec = 600\n"));
        assert_eq!(codex_toml_without_server(&added).unwrap().trim_end(), inside.trim_end());
        assert_eq!(codex_toml_without_server(inside).unwrap(), inside);

        // Another server whose quoted name merely starts like ours is not ours.
        let quoted = "[mcp_servers.desk2d]\ncommand = \"C:\\\\a.exe\"\nargs = []\n\n[mcp_servers.\"desk2d.env\"]\ncommand = \"keep\"\n";
        assert_eq!(codex_toml_without_server(quoted).unwrap(), "[mcp_servers.\"desk2d.env\"]\ncommand = \"keep\"\n");

        // What cannot be changed line by line, or is not TOML at all, is refused and stays as it is.
        let spread = "[mcp_servers.desk2d]\ncommand = \"C:\\\\a.exe\"\nargs = [\n  \"--mcp\",\n]\n";
        for text in [spread, "model = \n", "[mcp_servers.desk2d]\ncommand = \"a\"\n[mcp_servers.desk2d]\ncommand = \"b\"\n"] {
            let error = codex_toml_with_server(text, "C:\\a.exe", &args(&["--mcp", "--silent"]), false).unwrap_err();
            assert_eq!(split_error_code(&error).0, Some("settings-unsupported"), "{text}");
        }
        assert_eq!(toml_header("[a.\"b.c\" . 'd'] # x [y]"), Some(vec!["a".to_string(), "b.c".to_string(), "d".to_string()]));
        assert_eq!(toml_header("[[a.b]]"), Some(vec!["a".to_string(), "b".to_string()]));
        for not_a_header in ["[1, 2],", "[a] b = 1", "[a.]", "[]", "x = [1]", "[\"open"] {
            assert_eq!(toml_header(not_a_header), None, "{not_a_header}");
        }
    }

    #[test]
    fn never_replaces_a_settings_file_it_did_not_read_and_takes_turns() {
        let dir = scratch();
        let file = dir.join("mcp.json");
        let names = |dir: &Path| {
            let mut names: Vec<String> = std::fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
            names.sort();
            names
        };
        std::fs::write(&file, "{\"a\": 1}\n").unwrap();
        // Another program saved the file after Desk2D read it: nothing is replaced and nothing is left behind.
        let error = write_replacing(&file, "{}\n", "{\"b\": 2}\n").unwrap_err();
        assert_eq!(split_error_code(&error).0, Some("settings-changed"));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{\"a\": 1}\n");
        assert_eq!(names(&dir), ["mcp.json"]);
        // The file Desk2D read is still there: replaced, with the previous text as the safety copy.
        write_replacing(&file, "{\"a\": 1}\n", "{\"b\": 2}\n").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{\"b\": 2}\n");
        assert_eq!(std::fs::read_to_string(dir.join("mcp.json.desk2d-backup")).unwrap(), "{\"a\": 1}\n");
        assert_eq!(names(&dir), ["mcp.json", "mcp.json.desk2d-backup"]);

        // Two Desk2D at once: the second waits, then says so; a lock left by a closed Desk2D does not block for ever.
        let held = SettingsLock::acquire(&file, Duration::from_millis(60)).ok().expect("first lock");
        let busy = SettingsLock::acquire(&file, Duration::from_millis(60)).err().expect("second lock is refused");
        assert_eq!(split_error_code(&busy).0, Some("settings-busy"));
        drop(held);
        assert!(!dir.join("mcp.json.desk2d-lock").exists());
        // A lock from a Desk2D that was closed mid-change (older than a minute) is taken over, without leftovers.
        let lock = dir.join("mcp.json.desk2d-lock");
        std::fs::write(&lock, "").unwrap();
        std::fs::OpenOptions::new().write(true).open(&lock).unwrap().set_modified(std::time::SystemTime::now() - Duration::from_secs(120)).unwrap();
        let taken = SettingsLock::acquire(&file, Duration::from_millis(60)).ok().expect("an old lock does not block");
        assert_eq!(names(&dir), ["mcp.json", "mcp.json.desk2d-backup", "mcp.json.desk2d-lock"]);
        drop(taken);
        edit_settings(&file, |text| Ok(text.replace("2", "3"))).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{\"b\": 3}\n");
        // No change: no write, no folder, no lock file.
        let absent = dir.join("not-there").join("settings.json");
        edit_settings(&absent, |text| Ok(text.to_string())).unwrap();
        assert!(!dir.join("not-there").exists());
        assert_eq!(names(&dir), ["mcp.json", "mcp.json.desk2d-backup"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn keeps_the_access_rights_of_a_settings_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch();
        let file = dir.join("config.toml");
        std::fs::write(&file, "a = 1\n").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o640)).unwrap();
        edit_settings(&file, |_| Ok("a = 2\n".to_string())).unwrap();
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o640, "the mode the user chose stays");
        // A settings file Desk2D creates is for its owner only.
        let fresh = dir.join("new").join("settings.json");
        edit_settings(&fresh, |_| Ok("{}\n".to_string())).unwrap();
        assert_eq!(std::fs::metadata(&fresh).unwrap().permissions().mode() & 0o777, 0o600);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_the_whole_claude_code_entry_through_an_update_and_puts_it_back_when_refused() {
        let dir = scratch();
        let bin = dir.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        // A stand-in for the `claude` command that behaves like it: it notes every call, "remove" takes the
        // entry out of .claude.json, "add" puts one in, and an "add" is refused once per fail-add-N file.
        if cfg!(windows) {
            std::fs::write(
                bin.join("claude.cmd"),
                "@echo off\r\necho %*>>\"%~dp0calls.log\"\r\nif \"%2\"==\"remove\" copy /y \"%~dp0without.json\" \"%~dp0..\\.claude.json\" >nul\r\nif not \"%2\"==\"add\" exit /b 0\r\nif exist \"%~dp0fail-add-1\" (\r\n  del \"%~dp0fail-add-1\"\r\n  echo refused 1>&2\r\n  exit /b 1\r\n)\r\nif exist \"%~dp0fail-add-2\" (\r\n  del \"%~dp0fail-add-2\"\r\n  echo refused 1>&2\r\n  exit /b 1\r\n)\r\ncopy /y \"%~dp0with.json\" \"%~dp0..\\.claude.json\" >nul\r\nexit /b 0\r\n",
            )
            .unwrap();
        } else {
            let script = bin.join("claude");
            std::fs::write(
                &script,
                "#!/bin/sh\nhere=$(dirname \"$0\")\necho \"$@\" >> \"$here/calls.log\"\nif [ \"$2\" = remove ]; then cp \"$here/without.json\" \"$here/../.claude.json\"; fi\n[ \"$2\" = add ] || exit 0\nfor n in 1 2; do if [ -e \"$here/fail-add-$n\" ]; then rm \"$here/fail-add-$n\"; echo refused >&2; exit 1; fi; done\ncp \"$here/with.json\" \"$here/../.claude.json\"\nexit 0\n",
            )
            .unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
        }
        let old_exe = if cfg!(windows) { "D:\\Old\\desk2d.exe" } else { "/old/desk2d" };
        let registered =
            serde_json::json!({ "mcpServers": { "desk2d": { "type": "stdio", "command": old_exe, "args": ["--mcp", "--silent"], "env": { "MY_FLAG": "1" } } } }).to_string();
        let settings = dir.join(".claude.json");
        let calls_log = bin.join("calls.log");
        let start = |fail_adds: usize| {
            std::fs::write(&settings, &registered).unwrap();
            std::fs::write(bin.join("with.json"), &registered).unwrap();
            std::fs::write(bin.join("without.json"), "{\"mcpServers\":{}}").unwrap();
            let _ = std::fs::remove_file(&calls_log);
            for n in 1..=fail_adds {
                std::fs::write(bin.join(format!("fail-add-{n}")), "").unwrap();
            }
        };
        let calls = || std::fs::read_to_string(&calls_log).unwrap_or_default().lines().map(str::to_string).collect::<Vec<_>>();
        let mut env = env_in(&dir);
        env.path_dirs = vec![bin.clone()];
        start(0);
        assert_eq!(
            claude_entry(&env).unwrap(),
            Some(ClaudeEntry { command: old_exe.to_string(), args: args(&["--mcp", "--silent"]), env: vec![("MY_FLAG".to_string(), "1".to_string())] })
        );

        // An update carries the user's own variable along, written the way Claude Code reads it: after the name.
        start(0);
        claude_apply(&env, Some(&args(&["--mcp"]))).unwrap();
        let done = calls();
        assert_eq!(done.len(), 2, "{done:?}");
        assert!(done[0].contains("remove") && done[1].contains("add") && !done[1].contains("--silent"), "{done:?}");
        let (name_at, var_at, dashes_at) = (done[1].find(SERVER_NAME).unwrap(), done[1].find("MY_FLAG=1").expect("the variable is passed on"), done[1].find(" -- ").unwrap());
        assert!(name_at < var_at && var_at < dashes_at, "{done:?}");

        // The new entry is refused: the old one is put back, whole.
        start(1);
        let error = claude_apply(&env, Some(&args(&["--mcp"]))).unwrap_err();
        assert_eq!(split_error_code(&error).0, Some("cli-failed"), "{error}");
        let done = calls();
        assert_eq!(done.len(), 3, "remove, the refused add, and the old entry again: {done:?}");
        assert!(done[2].contains("add") && done[2].contains(old_exe) && done[2].contains("--silent") && done[2].contains("MY_FLAG=1"), "{done:?}");
        assert_eq!(std::fs::read_to_string(&settings).unwrap(), registered, "the settings are as they were");

        // The old entry cannot be put back either: the user is told that Desk2D is no longer connected.
        start(2);
        let error = claude_apply(&env, Some(&args(&["--mcp"]))).unwrap_err();
        assert_eq!(split_error_code(&error).0, Some("claude-restore-failed"), "{error}");
        assert!(error.contains("refused"), "{error}");
        assert!(claude_status(&env).command.is_none());

        // An entry with something Desk2D could not put back is not touched at all; Remove still works.
        for custom in [
            serde_json::json!({ "type": "stdio", "command": old_exe, "args": ["--mcp"], "timeout": 5 }),
            serde_json::json!({ "type": "http", "url": "http://127.0.0.1:1/mcp" }),
            serde_json::json!({ "command": old_exe, "args": ["--mcp"], "env": { "KEY": "a \"quoted\" value" } }),
            serde_json::json!({ "command": old_exe, "args": ["--mcp"], "env": { "NOT A NAME": "1" } }),
        ] {
            start(0);
            let text = serde_json::json!({ "mcpServers": { "desk2d": custom } }).to_string();
            std::fs::write(&settings, &text).unwrap();
            let error = claude_apply(&env, Some(&args(&["--mcp"]))).unwrap_err();
            assert_eq!(split_error_code(&error).0, Some("claude-entry-custom"), "{error}");
            assert!(calls().is_empty(), "Claude Code's command is not run");
            assert_eq!(std::fs::read_to_string(&settings).unwrap(), text);
        }
        claude_apply(&env, None).unwrap();
        assert!(calls().len() == 1 && calls()[0].contains("remove"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn edits_a_linked_settings_file_where_it_really_lives() {
        let dir = scratch();
        let dotfiles = dir.join("dotfiles");
        std::fs::create_dir_all(&dotfiles).unwrap();
        let real = dotfiles.join("mcp.json");
        std::fs::write(&real, "{\"a\": 1}\n").unwrap();
        let link = dir.join("mcp.json");
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&real, &link);
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_file(&real, &link);
        if made.is_err() {
            // Windows without the right to create links: there is nothing to try here.
            eprintln!("SKIPPED edits_a_linked_settings_file_where_it_really_lives: this account cannot create links");
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
        edit_settings(&link, |text| Ok(text.replace('1', "2"))).unwrap();
        assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "the link is still a link");
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "{\"a\": 2}\n");
        assert_eq!(std::fs::read_to_string(&link).unwrap(), "{\"a\": 2}\n");
        assert_eq!(std::fs::read_to_string(dotfiles.join("mcp.json.desk2d-backup")).unwrap(), "{\"a\": 1}\n");
        assert!(!dir.join("mcp.json.desk2d-backup").exists() && !dotfiles.join("mcp.json.desk2d-lock").exists());

        // A link to nothing is refused; it is never replaced by a plain file.
        std::fs::remove_file(&real).unwrap();
        let error = edit_settings(&link, |_| Ok("{}\n".to_string())).unwrap_err();
        assert_eq!(split_error_code(&error).0, Some("settings-read"), "{error}");
        assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn failures_carry_a_code_for_the_dialog() {
        assert_eq!(split_error_code("[settings-locked] Cannot replace the settings file: denied"), (Some("settings-locked"), "Cannot replace the settings file: denied"));
        assert_eq!(split_error_code("plain text"), (None, "plain text"));
        assert_eq!(split_error_code("[Not A Code] text"), (None, "[Not A Code] text"));
        let dir = scratch();
        let env = env_in(&dir);
        for (client, code) in [("notepad", "unknown-app"), ("codex", "not-installed"), ("claude", "not-installed")] {
            let error = connect(&env, client, &ConnectOptions::default()).unwrap_err();
            assert_eq!(split_error_code(&error).0, Some(code), "{error}");
        }
        let error = launch_args(&ConnectOptions { silent: false, workspace: Some("relative".to_string()), auto_approve: true, read_only: false }).unwrap_err();
        assert_eq!(split_error_code(&error).0, Some("folder-limit"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
