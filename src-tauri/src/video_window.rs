//! Academy films in a separate browser window (F-061).
//!
//! Only a Desk2D film address may be opened here: `https://desk2d.com/v/<slug>` (or `www.`), where the slug is
//! lowercase letters, digits and dashes and never starts with a dash. Such an address holds no space, quote,
//! `$`, `;`, `&`, `|`, `%`, backslash or option prefix, so it can never become a command or an option.
//! The browser is always started directly with a list of arguments, never through a shell
//! (`cmd`, `sh`, AppleScript …). When the default browser is unknown, the film opens the usual way
//! (Windows ShellExecuteW, macOS `open`, Linux `xdg-open`), which is what Desk2D did before.

// The parsers for every platform are compiled everywhere, so their unit tests run on any machine.
#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// The new-window option a browser family understands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NewWindowFlag {
    /// Chrome, Edge, Brave, Chromium, Opera, Vivaldi.
    Chromium,
    /// Firefox.
    Firefox,
}

impl NewWindowFlag {
    pub fn arg(self) -> &'static str {
        match self {
            NewWindowFlag::Chromium => "--new-window",
            NewWindowFlag::Firefox => "-new-window",
        }
    }
}

const MAX_SLUG_LEN: usize = 64;

/// True only for `https://desk2d.com/v/<slug>` and `https://www.desk2d.com/v/<slug>` (same rule as the web app).
pub fn is_video_window_url(url: &str) -> bool {
    let rest = match url
        .strip_prefix("https://desk2d.com/v/")
        .or_else(|| url.strip_prefix("https://www.desk2d.com/v/"))
    {
        Some(r) => r,
        None => return false,
    };
    let bytes = rest.as_bytes();
    if bytes.is_empty() || bytes.len() > MAX_SLUG_LEN {
        return false;
    }
    if !(bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

/// Windows: the program path at the start of a `shell\open\command` value, for example
/// `"C:\Program Files\Google\Chrome\Application\chrome.exe" --single-argument %1`. Only a full path to an
/// `.exe` is accepted; the rest of the value (its own arguments and `%1`) is ignored.
pub fn exe_from_open_command(command: &str) -> Option<String> {
    let trimmed = command.trim();
    let exe = if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        &rest[..end]
    } else {
        let lower = trimmed.to_ascii_lowercase();
        let end = lower.find(".exe")? + 4;
        if end < trimmed.len() && !trimmed[end..].starts_with(' ') {
            return None;
        }
        &trimmed[..end]
    };
    let exe = exe.trim();
    let lower = exe.to_ascii_lowercase();
    let drive_path = exe.len() > 3 && exe.as_bytes()[0].is_ascii_alphabetic() && &exe[1..3] == ":\\";
    if !drive_path || !lower.ends_with(".exe") || exe.contains('%') {
        return None;
    }
    Some(exe.to_string())
}

/// Windows: the new-window option for a browser, recognised by its program file name.
pub fn windows_browser_flag(exe_path: &str) -> Option<NewWindowFlag> {
    let lower = exe_path.to_ascii_lowercase().replace('/', "\\");
    let mut parts = lower.rsplit('\\');
    let file = parts.next()?;
    let folder = parts.next().unwrap_or("");
    let parent = parts.next().unwrap_or("");
    match file {
        "chrome.exe" | "msedge.exe" | "brave.exe" | "vivaldi.exe" | "chromium.exe" | "opera.exe" => {
            Some(NewWindowFlag::Chromium)
        }
        // Opera registers its launcher (…\Opera\launcher.exe, …\Opera GX\launcher.exe).
        "launcher.exe" if folder.starts_with("opera") || parent.starts_with("opera") => Some(NewWindowFlag::Chromium),
        "firefox.exe" => Some(NewWindowFlag::Firefox),
        _ => None,
    }
}

/// Linux: program names to look for in PATH and the option to use, from the desktop id that
/// `xdg-settings get default-web-browser` prints (for example `firefox.desktop` or `firefox_firefox.desktop`).
pub fn linux_browser_for_desktop_id(id: &str) -> Option<(&'static [&'static str], NewWindowFlag)> {
    let id = id.trim().to_ascii_lowercase();
    let id = id.strip_suffix(".desktop").unwrap_or(&id);
    let chromium = NewWindowFlag::Chromium;
    Some(match id {
        "google-chrome" | "google-chrome-stable" => (&["google-chrome-stable", "google-chrome"][..], chromium),
        "chromium" | "chromium-browser" | "chromium_chromium" => (&["chromium", "chromium-browser"][..], chromium),
        "brave-browser" | "brave-browser-stable" | "brave_brave" => (&["brave-browser", "brave-browser-stable", "brave"][..], chromium),
        "microsoft-edge" | "microsoft-edge-stable" => (&["microsoft-edge-stable", "microsoft-edge"][..], chromium),
        "vivaldi" | "vivaldi-stable" => (&["vivaldi-stable", "vivaldi"][..], chromium),
        "opera" => (&["opera"][..], chromium),
        "firefox" | "firefox-esr" | "firefox_firefox" => (&["firefox", "firefox-esr"][..], NewWindowFlag::Firefox),
        _ => return None,
    })
}

/// macOS: the app that handles `https` links, from the text of
/// `defaults read com.apple.LaunchServices/com.apple.launchservices.secure LSHandlers`.
/// Only the top level of each handler entry is read, never its nested `LSHandlerPreferredVersions`.
pub fn macos_https_handler(defaults_output: &str) -> Option<String> {
    let mut depth = 0usize;
    let mut entry = String::new();
    let mut found: Option<String> = None;
    let finish = |entry: &str| -> Option<String> {
        let mut scheme = None;
        let mut role = None;
        for raw in entry.split(';') {
            let Some((key, value)) = raw.split_once('=') else { continue };
            let value = value.trim().trim_matches('"').to_string();
            match key.trim() {
                "LSHandlerURLScheme" => scheme = Some(value.to_ascii_lowercase()),
                "LSHandlerRoleAll" => role = Some(value),
                _ => {}
            }
        }
        match (scheme.as_deref(), role) {
            (Some("https"), Some(role)) if !role.is_empty() && role != "-" => Some(role),
            _ => None,
        }
    };
    for ch in defaults_output.chars() {
        match ch {
            '{' => {
                depth += 1;
                if depth == 1 {
                    entry.clear();
                }
            }
            '}' => {
                if depth == 1 {
                    if let Some(role) = finish(&entry) {
                        found = Some(role);
                    }
                }
                depth = depth.saturating_sub(1);
            }
            _ if depth == 1 => entry.push(ch),
            _ => {}
        }
    }
    found
}

/// macOS: the bundle id to start with `open -n -b` and its option. Only these fixed ids are ever passed on.
pub fn macos_browser_for_bundle(id: &str) -> Option<(&'static str, NewWindowFlag)> {
    let chromium = NewWindowFlag::Chromium;
    Some(match id.trim().to_ascii_lowercase().as_str() {
        "com.google.chrome" => ("com.google.Chrome", chromium),
        "org.chromium.chromium" => ("org.chromium.Chromium", chromium),
        "com.brave.browser" => ("com.brave.Browser", chromium),
        "com.microsoft.edgemac" => ("com.microsoft.edgemac", chromium),
        "com.vivaldi.vivaldi" => ("com.vivaldi.Vivaldi", chromium),
        "com.operasoftware.opera" => ("com.operasoftware.Opera", chromium),
        "org.mozilla.firefox" => ("org.mozilla.firefox", NewWindowFlag::Firefox),
        _ => return None,
    })
}

fn quiet(cmd: &mut Command) -> &mut Command {
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
}

/// Start `program` with exactly two arguments: the new-window option and the film address.
pub fn spawn_new_window(program: &Path, flag: NewWindowFlag, url: &str) -> bool {
    if !is_video_window_url(url) {
        return false;
    }
    quiet(Command::new(program).arg(flag.arg()).arg(url)).spawn().is_ok()
}

#[cfg(windows)]
fn new_window_program() -> Option<(PathBuf, NewWindowFlag)> {
    let command = crate::win_assoc::default_https_open_command()?;
    let exe = exe_from_open_command(&command)?;
    let flag = windows_browser_flag(&exe)?;
    let path = PathBuf::from(exe);
    if path.is_absolute() && path.is_file() {
        Some((path, flag))
    } else {
        None
    }
}

#[cfg(target_os = "linux")]
fn new_window_program() -> Option<(PathBuf, NewWindowFlag)> {
    let out = quiet(Command::new("xdg-settings").args(["get", "default-web-browser"]))
        .stdout(Stdio::piped())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let id = String::from_utf8_lossy(&out.stdout).to_string();
    let (names, flag) = linux_browser_for_desktop_id(&id)?;
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        if !dir.is_absolute() {
            continue;
        }
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some((candidate, flag));
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn open_macos_new_window(url: &str) -> bool {
    let Ok(out) = quiet(Command::new("/usr/bin/defaults").args([
        "read",
        "com.apple.LaunchServices/com.apple.launchservices.secure",
        "LSHandlers",
    ]))
    .stdout(Stdio::piped())
    .output() else {
        return false;
    };
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let Some((bundle, flag)) = macos_https_handler(&text).and_then(|id| macos_browser_for_bundle(&id)) else {
        return false;
    };
    // `-n` starts a second copy that hands the address to the running browser, which opens a new window.
    quiet(Command::new("/usr/bin/open").args(["-n", "-b", bundle, "--args", flag.arg(), url]))
        .spawn()
        .is_ok()
}

/// Open the film. Returns `window` (own window), `browser` (the usual default-browser open) or `failed`.
pub fn open(url: &str) -> &'static str {
    let url = url.trim();
    if !is_video_window_url(url) {
        return "failed";
    }
    #[cfg(any(windows, target_os = "linux"))]
    if let Some((program, flag)) = new_window_program() {
        if spawn_new_window(&program, flag, url) {
            return "window";
        }
    }
    #[cfg(target_os = "macos")]
    if open_macos_new_window(url) {
        return "window";
    }
    if crate::win_assoc::open_external_url_shell(url) {
        "browser"
    } else {
        "failed"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_desk2d_film_addresses() {
        assert!(is_video_window_url("https://desk2d.com/v/cmd-line"));
        assert!(is_video_window_url("https://www.desk2d.com/v/tour"));
        assert!(is_video_window_url("https://desk2d.com/v/2d-nesting"));
        for bad in [
            "",
            "http://desk2d.com/v/cmd-line",
            "https://desk2d.com/v/",
            "https://desk2d.com/v/-flag",
            "https://desk2d.com/v/Cmd-Line",
            "https://desk2d.com/v/a/b",
            "https://desk2d.com/v/a?x=1",
            "https://desk2d.com/v/a#t",
            "https://desk2d.com/v/a b",
            "https://desk2d.com/v/a\"b",
            "https://desk2d.com/v/a'b",
            "https://desk2d.com/v/a;calc",
            "https://desk2d.com/v/a&calc",
            "https://desk2d.com/v/a|calc",
            "https://desk2d.com/v/$(calc)",
            "https://desk2d.com/v/`calc`",
            "https://desk2d.com/v/a%20b",
            "https://desk2d.com/v/a^b",
            "https://desk2d.com/v/a\\b",
            "https://desk2d.com/v/a\nb",
            "https://desk2d.com.evil.example/v/a",
            "https://desk2d.com@evil.example/v/a",
            "https://desk2d.com:8443/v/a",
            "https://evil.example/v/a",
            "https://youtu.be/t9zdJVr1UDM",
            "file:///C:/Windows/System32/calc.exe",
            "ms-windows-store://pdp/?productid=9PDX50LBDZB5",
        ] {
            assert!(!is_video_window_url(bad), "expected rejected: {bad:?}");
        }
        let long = format!("https://desk2d.com/v/{}", "a".repeat(65));
        assert!(!is_video_window_url(&long));
        let max = format!("https://desk2d.com/v/{}", "a".repeat(64));
        assert!(is_video_window_url(&max));
    }

    #[test]
    fn reads_the_program_from_a_windows_open_command() {
        assert_eq!(
            exe_from_open_command(r#""C:\Apps\Google\Chrome\Application\chrome.exe" --single-argument %1"#).as_deref(),
            Some(r"C:\Apps\Google\Chrome\Application\chrome.exe")
        );
        assert_eq!(
            exe_from_open_command(r#""C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --single-argument %1"#).as_deref(),
            Some(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
        );
        assert_eq!(
            exe_from_open_command(r#""C:\Program Files\Mozilla Firefox\firefox.exe" -osint -url "%1""#).as_deref(),
            Some(r"C:\Program Files\Mozilla Firefox\firefox.exe")
        );
        assert_eq!(
            exe_from_open_command(r"C:\Browsers\brave.exe --single-argument %1").as_deref(),
            Some(r"C:\Browsers\brave.exe")
        );
        for bad in [
            "",
            r#""chrome.exe" %1"#,
            r#""\\server\share\chrome.exe" %1"#,
            r#""C:\Tools\open.bat" %1"#,
            r#""C:\Tools\open.cmd" %1"#,
            r#"cmd.exe /c start %1"#,
            r#""%ProgramFiles%\Google\chrome.exe" %1"#,
            r"C:\Tools\chrome.exeX %1",
            r#""C:\unterminated\chrome.exe %1"#,
        ] {
            assert_eq!(exe_from_open_command(bad), None, "expected rejected: {bad:?}");
        }
    }

    #[test]
    fn knows_the_new_window_option_of_each_browser() {
        let chromium = Some(NewWindowFlag::Chromium);
        assert_eq!(windows_browser_flag(r"C:\Apps\Google\Chrome\Application\chrome.exe"), chromium);
        assert_eq!(windows_browser_flag(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"), chromium);
        assert_eq!(windows_browser_flag(r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe"), chromium);
        assert_eq!(windows_browser_flag(r"C:\Apps\Vivaldi\Application\vivaldi.exe"), chromium);
        assert_eq!(windows_browser_flag(r"C:\Apps\Programs\Opera\launcher.exe"), chromium);
        assert_eq!(windows_browser_flag(r"C:\Apps\Programs\Opera GX\launcher.exe"), chromium);
        assert_eq!(windows_browser_flag(r"C:\Program Files\Mozilla Firefox\firefox.exe"), Some(NewWindowFlag::Firefox));
        assert_eq!(windows_browser_flag(r"C:\Program Files\Other\launcher.exe"), None);
        assert_eq!(windows_browser_flag(r"C:\Program Files\Some Browser\browser.exe"), None);
        assert_eq!(NewWindowFlag::Chromium.arg(), "--new-window");
        assert_eq!(NewWindowFlag::Firefox.arg(), "-new-window");
    }

    #[test]
    fn maps_linux_desktop_ids_to_fixed_program_names() {
        let (names, flag) = linux_browser_for_desktop_id("firefox.desktop\n").unwrap();
        assert_eq!((names, flag), (&["firefox", "firefox-esr"][..], NewWindowFlag::Firefox));
        assert_eq!(linux_browser_for_desktop_id("firefox_firefox.desktop").unwrap().1, NewWindowFlag::Firefox);
        assert_eq!(linux_browser_for_desktop_id("google-chrome.desktop").unwrap().0[0], "google-chrome-stable");
        assert_eq!(linux_browser_for_desktop_id("brave-browser.desktop").unwrap().1, NewWindowFlag::Chromium);
        assert_eq!(linux_browser_for_desktop_id("microsoft-edge.desktop").unwrap().0[0], "microsoft-edge-stable");
        assert_eq!(linux_browser_for_desktop_id("org.mozilla.firefox.desktop"), None);
        assert_eq!(linux_browser_for_desktop_id("evil;rm -rf ~.desktop"), None);
        assert_eq!(linux_browser_for_desktop_id(""), None);
    }

    #[test]
    fn reads_the_macos_https_handler_and_skips_preferred_versions() {
        let text = r#"(
        {
        LSHandlerContentType = "public.html";
        LSHandlerRoleAll = "com.apple.safari";
    },
        {
        LSHandlerPreferredVersions =         {
            LSHandlerRoleAll = "-";
        };
        LSHandlerRoleAll = "com.google.chrome";
        LSHandlerURLScheme = https;
    },
        {
        LSHandlerRoleAll = "org.mozilla.firefox";
        LSHandlerURLScheme = http;
    }
)"#;
        assert_eq!(macos_https_handler(text).as_deref(), Some("com.google.chrome"));
        assert_eq!(macos_browser_for_bundle("com.google.chrome"), Some(("com.google.Chrome", NewWindowFlag::Chromium)));
        assert_eq!(macos_browser_for_bundle("org.mozilla.firefox"), Some(("org.mozilla.firefox", NewWindowFlag::Firefox)));
        assert_eq!(macos_browser_for_bundle("com.apple.safari"), None);
        assert_eq!(macos_https_handler("( { LSHandlerURLScheme = mailto; LSHandlerRoleAll = x; } )"), None);
        assert_eq!(macos_https_handler(""), None);
    }

    #[test]
    fn refuses_to_start_anything_for_a_bad_address() {
        assert_eq!(open("https://desk2d.com/v/a;calc"), "failed");
        assert_eq!(open("https://evil.example/v/a"), "failed");
        assert!(!spawn_new_window(Path::new("C:\\does-not-matter.exe"), NewWindowFlag::Chromium, "https://desk2d.com/v/a&calc"));
    }

    /// Windows proof that the address reaches the browser as one plain argument, with no shell in between.
    /// Run with `DESK2D_ARGDUMP_EXE=<path to a program that writes its arguments to DESK2D_ARGDUMP_OUT>`
    /// and `cargo test video_window -- --ignored`.
    #[test]
    #[ignore]
    fn passes_the_address_as_one_argument_to_the_real_program() {
        let exe = std::env::var("DESK2D_ARGDUMP_EXE").expect("DESK2D_ARGDUMP_EXE");
        let out = std::env::var("DESK2D_ARGDUMP_OUT").expect("DESK2D_ARGDUMP_OUT");
        let _ = std::fs::remove_file(&out);
        assert!(spawn_new_window(Path::new(&exe), NewWindowFlag::Chromium, "https://desk2d.com/v/cmd-line"));
        let started = std::time::Instant::now();
        let text = loop {
            if let Ok(t) = std::fs::read_to_string(&out) {
                if t.ends_with('\n') {
                    break t;
                }
            }
            assert!(started.elapsed() < std::time::Duration::from_secs(10), "argdump did not write");
            std::thread::sleep(std::time::Duration::from_millis(50));
        };
        assert_eq!(text, "--new-window\nhttps://desk2d.com/v/cmd-line\n");
    }

    /// Read-only look at this PC's default browser (no browser is started).
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn finds_this_pcs_default_browser() {
        let found = new_window_program();
        eprintln!("default browser for a new window: {found:?}");
        assert!(found.is_some(), "no known default browser on this PC");
    }
}
