// Desk2D Desktop Core (GPL-3.0-or-later)
// Multi-instance friendly: each launched process runs an independent CAD window
// with its own sessionStorage instanceId and isolated per-window autosave slot.

pub mod mcp;
pub mod mcp_connect;
mod mcp_worker;
mod local_agent;
#[cfg(windows)]
mod store_update;
mod save_origin;
mod history;
mod pending_dxf;
mod dwg_convert;
mod save_target;
mod video_window;
mod close_guard;
#[cfg(target_os = "macos")]
mod mac_quit;
use save_target::{SavedDrawings, Target as SaveTarget};
use std::hash::Hasher as _;

use serde::Serialize;
use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(desktop)]
use std::time::Duration;
use tauri::{AppHandle, Manager, State, WebviewWindow};
#[cfg(desktop)]
use tauri_plugin_dialog::DialogExt;
#[cfg(desktop)]
use tauri_plugin_updater::UpdaterExt;

/// Inline file associations. Large DXFs use the bounded binary reader instead.
const MAX_OPEN_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// Maximum file size (128 MiB) accepted for native Save As exports from the frontend.
const MAX_EXPORT_FILE_BYTES: usize = 128 * 1024 * 1024;
/// Only streamed DXF can use the larger input-buffer budget.
const MAX_STREAMED_EXPORT_FILE_BYTES: usize = 1024 * 1024 * 1024;
fn streamed_save_limit(path: &std::path::Path) -> usize {
    if path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("dxf")) {
        pending_dxf::DXF_BUFFER_LIMIT as usize - 1
    } else {
        MAX_STREAMED_EXPORT_FILE_BYTES
    }
}
/// Request header naming the streamed save that a raw-binary chunk belongs to.
const STREAMED_SAVE_TOKEN_HEADER: &str = "x-desk2d-save-token";

static SAVE_TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSaveFileResult {
    pub saved: bool,
    pub cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub bytes_written: usize,
}

#[derive(Serialize)]
pub struct PendingOpenFile {
    pub name: String,
    pub bytes: Vec<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileAssociationItem {
    pub ext: String,
    pub prog_id: String,
    pub label: String,
    pub description: String,
    pub registered: bool,
    pub is_default: bool,
    pub current_handler: String,
    pub user_choice_locked: bool,
    /// Friendly name of the program that currently opens this file type (e.g. "Desk2D",
    /// "DWG TrueView"), derived from the handler's ProgID. Empty when unknown.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub current_handler_name: String,
    /// `false` when this install type cannot offer Desk2D for this extension at all (e.g. an
    /// older Microsoft Store package whose AppxManifest does not declare the file type).
    pub available: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileAssociationStatus {
    pub supported: bool,
    pub platform: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub launcher_path: Option<String>,
    pub items: Vec<FileAssociationItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub locked_extensions: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opened_windows_settings: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installer_declined: Option<bool>,
    /// Install type: "msix" (Microsoft Store), "nsis", "msi", ... (Windows only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install_kind: Option<String>,
    /// `true` when Desk2D cannot register file types itself and the user must choose Desk2D in
    /// Windows Settings -> Default apps (Microsoft Store / MSIX packages: registry writes from
    /// inside the package container are virtualized and invisible to Windows).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings_only: Option<bool>,
    /// Selected extensions that this install type cannot offer (see `FileAssociationItem::available`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable_extensions: Option<Vec<String>>,
}

struct PendingFilesState(Mutex<Vec<PathBuf>>);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningInstanceProbe {
    pub total_count: u32,
    pub same_session_count: u32,
    pub other_session_count: u32,
    pub probe_failed: bool,
}

impl RunningInstanceProbe {
    fn blocks_in_app_install(&self) -> Option<&'static str> {
        if self.probe_failed {
            Some("INSTANCE_PROBE_FAILED")
        } else if self.other_session_count > 0 {
            Some("OTHER_SESSIONS_RUNNING")
        } else if self.total_count > 1 || self.same_session_count > 1 {
            Some("OTHER_INSTANCES_RUNNING")
        } else {
            None
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdaterCapabilities {
    pub configured: bool,
    pub in_app_supported: bool,
    pub platform: String,
    pub arch: String,
    pub bundle_kind: String,
    pub current_version: String,
    pub running_instance_count: u32,
    pub same_session_instance_count: u32,
    pub other_session_instance_count: u32,
    pub instance_probe_failed: bool,
    pub other_instances_running: bool,
    pub windows_build: Option<u16>,
    pub telemetry_disabled_by_env: bool,
}

fn is_telemetry_disabled_by_env_value(raw: Option<&str>) -> bool {
    match raw.map(|s| s.trim().to_ascii_lowercase()) {
        Some(v) if matches!(v.as_str(), "1" | "true" | "yes" | "on") => true,
        _ => false,
    }
}

fn is_telemetry_disabled_by_env() -> bool {
    is_telemetry_disabled_by_env_value(std::env::var("DESK2D_NO_TELEMETRY").ok().as_deref())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateCheckResult {
    pub available: bool,
    pub current_version: String,
    pub running_instance_count: u32,
    pub same_session_instance_count: u32,
    pub other_session_instance_count: u32,
    pub instance_probe_failed: bool,
    pub other_instances_running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateProgress {
    pub phase: String,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub version: Option<String>,
    pub error: Option<String>,
}

impl Default for DesktopUpdateProgress {
    fn default() -> Self {
        Self {
            phase: "idle".to_string(),
            downloaded: 0,
            total: None,
            version: None,
            error: None,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateDownloadResult {
    pub ok: bool,
    pub version: String,
    pub bytes: usize,
}

struct UpdaterOpGuard<'a> {
    flag: &'a AtomicBool,
}

impl<'a> UpdaterOpGuard<'a> {
    fn try_acquire(flag: &'a AtomicBool) -> Result<Self, String> {
        if flag
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
        {
            Ok(Self { flag })
        } else {
            Err("UPDATER_BUSY".to_string())
        }
    }
}

impl Drop for UpdaterOpGuard<'_> {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::SeqCst);
    }
}

struct DesktopUpdaterState {
    capabilities: DesktopUpdaterCapabilities,
    op_in_flight: AtomicBool,
    progress: Arc<Mutex<DesktopUpdateProgress>>,
    #[cfg(desktop)]
    pending_update: Mutex<Option<tauri_plugin_updater::Update>>,
    #[cfg(all(desktop, windows))]
    pending_target_dir: Mutex<Option<String>>,
    #[cfg(desktop)]
    downloaded_bytes: Mutex<Option<(String, Vec<u8>)>>,
    /// Version of a downloaded update to install when Desk2D exits (automatic update mode), if armed.
    install_on_exit_version: Mutex<Option<String>>,
}

#[cfg(any(windows, test))]
fn strip_windows_path_prefix(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('\0');
    let replaced = trimmed.replace('/', "\\");
    let lower = replaced.to_ascii_lowercase();
    if lower.starts_with(r"\\?\unc\") || lower.starts_with(r"\??\unc\") {
        format!(r"\\{}", &replaced[8..])
    } else if lower.starts_with(r"\\?\") || lower.starts_with(r"\??\") {
        replaced[4..].to_string()
    } else {
        replaced
    }
}

#[cfg(any(windows, test))]
fn normalize_windows_install_dir(exe_path: &str) -> Option<String> {
    let clean = strip_windows_path_prefix(exe_path);
    let sep_idx = clean.rfind('\\')?;
    let dir = clean[..sep_idx].trim_end_matches('\\');
    if dir.is_empty() {
        return None;
    }
    Some(dir.to_lowercase())
}

#[cfg(any(windows, test))]
fn is_local_drive_dir(dir: &str) -> bool {
    let bytes = dir.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

/// Compare two Windows executable paths by their installation directory.
/// Fail-closed: if either path cannot be resolved to a directory, returns `true`
/// (assume same installation so updates never risk interrupting an unverified instance).
#[cfg(any(windows, test))]
fn same_windows_install_dir(self_exe: &str, other_exe: &str) -> bool {
    let (Some(a), Some(b)) = (
        normalize_windows_install_dir(self_exe),
        normalize_windows_install_dir(other_exe),
    ) else {
        return true;
    };
    if a == b {
        return true;
    }
    // Resolve local junctions/symlinks when both directories exist locally (skip UNC to avoid SMB stalls).
    if is_local_drive_dir(&a) && is_local_drive_dir(&b) {
        if let (Ok(ca), Ok(cb)) = (std::fs::canonicalize(&a), std::fs::canonicalize(&b)) {
            let na = strip_windows_path_prefix(&ca.to_string_lossy())
                .trim_end_matches('\\')
                .to_lowercase();
            let nb = strip_windows_path_prefix(&cb.to_string_lossy())
                .trim_end_matches('\\')
                .to_lowercase();
            if !na.is_empty() && !nb.is_empty() {
                return na == nb;
            }
        }
    }
    false
}

#[cfg(windows)]
fn probe_running_desk2d_instances() -> RunningInstanceProbe {
    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const INVALID_HANDLE_VALUE: isize = -1;
    const MAX_PATH_LEN: usize = 260;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const ERROR_INVALID_PARAMETER: u32 = 87;
    const ERROR_INSUFFICIENT_BUFFER: u32 = 122;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; MAX_PATH_LEN],
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> isize;
        fn GetCurrentProcessId() -> u32;
        fn GetLastError() -> u32;
        fn OpenProcess(dwDesiredAccess: u32, bInheritHandle: i32, dwProcessId: u32) -> isize;
        fn QueryFullProcessImageNameW(
            hProcess: isize,
            dwFlags: u32,
            lpExeName: *mut u16,
            lpdwSize: *mut u32,
        ) -> i32;
        fn ProcessIdToSessionId(dwProcessId: u32, pSessionId: *mut u32) -> i32;
        fn CreateToolhelp32Snapshot(dwFlags: u32, th32ProcessID: u32) -> isize;
        fn Process32FirstW(hSnapshot: isize, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(hSnapshot: isize, lppe: *mut ProcessEntry32W) -> i32;
        fn CloseHandle(hObject: isize) -> i32;
    }

    unsafe fn query_process_image_path(h_process: isize) -> Option<String> {
        let mut cap: usize = 512;
        while cap <= 32_768 {
            let mut buf = vec![0u16; cap];
            let mut len = buf.len() as u32;
            if QueryFullProcessImageNameW(h_process, 0, buf.as_mut_ptr(), &mut len) != 0 {
                return Some(String::from_utf16_lossy(&buf[..len as usize]));
            }
            if GetLastError() == ERROR_INSUFFICIENT_BUFFER && cap < 32_768 {
                cap = (cap * 2).min(32_768);
                continue;
            }
            return None;
        }
        None
    }

    let current_exe_name = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()))
        .unwrap_or_else(|| "desk2d.exe".to_string());

    unsafe {
        let self_pid = GetCurrentProcessId();
        let self_exe_path = query_process_image_path(GetCurrentProcess()).or_else(|| {
            std::env::current_exe()
                .ok()
                .map(|p| p.to_string_lossy().into_owned())
        });
        let mut self_session: u32 = 0;
        let has_self_session = ProcessIdToSessionId(self_pid, &mut self_session) != 0;

        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE || snap == 0 {
            return RunningInstanceProbe {
                total_count: 0,
                same_session_count: 0,
                other_session_count: 0,
                probe_failed: true,
            };
        }
        let mut entry: ProcessEntry32W = std::mem::zeroed();
        entry.dw_size = std::mem::size_of::<ProcessEntry32W>() as u32;
        let mut total_count: u32 = 0;
        let mut same_session_count: u32 = 0;
        let mut other_session_count: u32 = 0;
        let first_ok = Process32FirstW(snap, &mut entry) != 0;
        if first_ok {
            loop {
                let nul_pos = entry
                    .sz_exe_file
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(MAX_PATH_LEN);
                let name = String::from_utf16_lossy(&entry.sz_exe_file[..nul_pos])
                    .to_ascii_lowercase();
                if name == current_exe_name || name == "desk2d.exe" {
                    if entry.th32_process_id == self_pid {
                        total_count = total_count.saturating_add(1);
                        same_session_count = same_session_count.saturating_add(1);
                    } else {
                        // Only count processes running from the SAME installation directory so
                        // unrelated builds (e.g. portable copies or dev worktrees) never block
                        // updates. Fail-closed on access-denied or unreadable image paths.
                        let mut skip_other_install = false;
                        let h_proc = OpenProcess(
                            PROCESS_QUERY_LIMITED_INFORMATION,
                            0,
                            entry.th32_process_id,
                        );
                        if h_proc == 0 {
                            if GetLastError() == ERROR_INVALID_PARAMETER {
                                // Process exited between snapshot and OpenProcess.
                                skip_other_install = true;
                            }
                        } else {
                            let other_exe_path = query_process_image_path(h_proc);
                            CloseHandle(h_proc);
                            if let (Some(ref self_path), Some(ref other_path)) =
                                (&self_exe_path, &other_exe_path)
                            {
                                if !same_windows_install_dir(self_path, other_path) {
                                    skip_other_install = true;
                                }
                            }
                        }

                        if !skip_other_install {
                            total_count = total_count.saturating_add(1);
                            if has_self_session {
                                let mut proc_session: u32 = 0;
                                if ProcessIdToSessionId(entry.th32_process_id, &mut proc_session)
                                    != 0
                                    && proc_session == self_session
                                {
                                    same_session_count = same_session_count.saturating_add(1);
                                } else {
                                    // Different RDS session or access-denied session query -> fail closed as other session.
                                    other_session_count = other_session_count.saturating_add(1);
                                }
                            } else {
                                other_session_count = other_session_count.saturating_add(1);
                            }
                        }
                    }
                }
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
        if !first_ok || total_count == 0 {
            return RunningInstanceProbe {
                total_count: 0,
                same_session_count: 0,
                other_session_count: 0,
                probe_failed: true,
            };
        }
        RunningInstanceProbe {
            total_count,
            same_session_count,
            other_session_count,
            probe_failed: false,
        }
    }
}

#[cfg(not(windows))]
fn probe_running_desk2d_instances() -> RunningInstanceProbe {
    RunningInstanceProbe {
        total_count: 1,
        same_session_count: 1,
        other_session_count: 0,
        probe_failed: false,
    }
}

#[cfg(any(target_os = "windows", test))]
fn is_msix_windows_apps_path(raw: &str) -> bool {
    let normalized = raw.replace('/', "\\").to_ascii_lowercase();
    normalized.contains("\\windowsapps\\")
}

#[cfg(target_os = "windows")]
fn is_running_as_msix_package() -> bool {
    // Official Windows 10/11 AppModel MSIX / Microsoft Store package identity probe:
    // GetCurrentPackageFullName returns ERROR_INSUFFICIENT_BUFFER (122) or ERROR_SUCCESS (0)
    // when running with MSIX package identity, and APPMODEL_ERROR_NO_PACKAGE (15700) otherwise.
    const ERROR_SUCCESS: i32 = 0;
    const ERROR_INSUFFICIENT_BUFFER: i32 = 122;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentPackageFullName(
            package_full_name_length: *mut u32,
            package_full_name: *mut u16,
        ) -> i32;
    }
    let mut len: u32 = 0;
    let rc = unsafe { GetCurrentPackageFullName(&mut len, std::ptr::null_mut()) };
    if rc == ERROR_INSUFFICIENT_BUFFER || (rc == ERROR_SUCCESS && len > 0) {
        return true;
    }
    std::env::current_exe()
        .ok()
        .map(|p| is_msix_windows_apps_path(&p.to_string_lossy()))
        .unwrap_or(false)
}

#[cfg(not(target_os = "windows"))]
fn is_running_as_msix_package() -> bool {
    false
}

/// Application Id declared in `src-tauri/msix/AppxManifest.xml.template` (`<Application Id="Desk2D">`).
#[cfg(any(target_os = "windows", test))]
const MSIX_APPLICATION_ID: &str = "Desk2D";

/// True when a rendered AppxManifest.xml declares `ext` (e.g. ".dxf") as a `uap:FileType`.
/// Pure string scan so it is unit-testable and needs no XML dependency.
#[cfg(any(target_os = "windows", test))]
fn manifest_declares_file_type(manifest_xml: &str, ext: &str) -> bool {
    let lower = manifest_xml.to_ascii_lowercase();
    let want = ext.trim().to_ascii_lowercase();
    if want.is_empty() {
        return false;
    }
    let mut rest = lower.as_str();
    while let Some(start) = rest.find("<uap:filetype") {
        rest = &rest[start..];
        let Some(gt) = rest.find('>') else { break };
        let after = &rest[gt + 1..];
        let Some(end) = after.find('<') else { break };
        if after[..end].trim() == want {
            return true;
        }
        rest = &after[end..];
    }
    false
}

/// True when an AppUserModelID (e.g. "Desk2D.Desk2D_8abc!Desk2D") belongs to this package family.
#[cfg(any(target_os = "windows", test))]
fn aumid_belongs_to_package(aumid: &str, package_family_name: &str) -> bool {
    let a = aumid.trim();
    let pfn = package_family_name.trim();
    if pfn.is_empty() || a.len() <= pfn.len() {
        return false;
    }
    a[..pfn.len()].eq_ignore_ascii_case(pfn) && a.as_bytes()[pfn.len()] == b'!'
}

/// Where a classic (non-MSIX) install has its `RegisteredApplications\Desk2D` entry.
#[cfg(any(target_os = "windows", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ClassicRegistration {
    /// HKCU (NSIS per-user install, or the in-app "Set as default").
    User,
    /// HKLM only (per-machine MSI / NSIS install that has not used the in-app registration yet).
    Machine,
    /// Not registered: only the generic Default apps page makes sense.
    None,
}

/// Page to open: `generic` (the user must pick ANOTHER program for a type Desk2D no longer lists) always
/// means the plain Default apps page, whatever the install type.
#[cfg(any(target_os = "windows", test))]
fn default_apps_target(
    generic: bool,
    package_family_name: Option<String>,
    classic: ClassicRegistration,
) -> (Option<String>, ClassicRegistration) {
    if generic {
        (None, ClassicRegistration::None)
    } else if package_family_name.is_some() {
        (package_family_name, ClassicRegistration::None)
    } else {
        (None, classic)
    }
}

/// Windows Settings URIs to try (in order) for "Default apps" of Desk2D.
/// Packaged (MSIX) apps are addressed by AUMID; classic installs by their RegisteredApplications
/// name in the hive where it actually exists (`registeredAppUser` = HKCU, `registeredAppMachine` = HKLM).
#[cfg(any(target_os = "windows", test))]
fn default_apps_settings_uris(
    package_family_name: Option<&str>,
    classic: ClassicRegistration,
) -> Vec<String> {
    let mut out = Vec::with_capacity(3);
    if let Some(pfn) = package_family_name.map(str::trim).filter(|p| !p.is_empty()) {
        out.push(format!(
            "ms-settings:defaultapps?registeredAUMID={}!{}",
            pfn, MSIX_APPLICATION_ID
        ));
    } else {
        match classic {
            ClassicRegistration::User => {
                out.push("ms-settings:defaultapps?registeredAppUser=Desk2D".to_string())
            }
            ClassicRegistration::Machine => {
                out.push("ms-settings:defaultapps?registeredAppMachine=Desk2D".to_string())
            }
            ClassicRegistration::None => {}
        }
    }
    out.push("ms-settings:defaultapps".to_string());
    out
}

/// Turn a shell open command (`"C:\Program Files\Autodesk\DWG TrueView 2026\dwgviewr.exe" "%1"`)
/// into a short program label (`dwgviewr`). Returns `None` when no executable can be found.
#[cfg(any(target_os = "windows", test))]
fn program_label_from_open_command(cmd: &str) -> Option<String> {
    let t = cmd.trim();
    let exe_path = if let Some(stripped) = t.strip_prefix('"') {
        stripped.split('"').next().unwrap_or("")
    } else {
        let lower = t.to_ascii_lowercase();
        match lower.find(".exe") {
            Some(i) => &t[..i + 4],
            None => t.split_whitespace().next().unwrap_or(""),
        }
    };
    let file = exe_path.rsplit(['\\', '/']).next().unwrap_or("").trim();
    if file.is_empty() {
        return None;
    }
    let stem = if file.to_ascii_lowercase().ends_with(".exe") {
        &file[..file.len() - 4]
    } else {
        file
    };
    if stem.is_empty() {
        None
    } else {
        Some(stem.to_string())
    }
}

fn detect_desktop_bundle_kind() -> (&'static str, bool) {
    // Check MSIX / Microsoft Store package identity BEFORE Tauri's compile-time bundle type,
    // because Store MSIX packages wrap the standard Windows binary and MUST update exclusively
    // through Microsoft Store (never running a GitHub NSIS installer side-by-side).
    bundle_kind_from_signals(
        is_running_as_msix_package(),
        tauri::utils::platform::bundle_type(),
        cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_some(),
    )
}

/// Map sure install signals to Desk2D's install kind and whether in-app updates may run.
///
/// The Tauri bundler patches a bundle-type marker into every NSIS, MSI, deb, rpm and AppImage
/// payload (the release workflow verifies the patch). Without that marker, e.g. `cargo run`,
/// `tauri dev` or a bare `target/release` exe, there is no sure signal, so the kind is
/// `unknown` and in-app updates stay off. It is never guessed from the operating system.
/// `appimage_env` is the `APPIMAGE` variable that the AppImage runtime sets on Linux.
fn bundle_kind_from_signals(
    msix: bool,
    bundle: Option<tauri::utils::config::BundleType>,
    appimage_env: bool,
) -> (&'static str, bool) {
    use tauri::utils::config::BundleType;
    if msix {
        return ("msix", false);
    }
    match bundle {
        Some(BundleType::Nsis) => ("nsis", true),
        Some(BundleType::Msi) => ("msi", false),
        Some(BundleType::App) | Some(BundleType::Dmg) => ("macos", true),
        Some(BundleType::AppImage) => ("appimage", true),
        Some(BundleType::Deb) | Some(BundleType::Rpm) => ("deb", false),
        Some(_) => ("unknown", false),
        None if appimage_env => ("appimage", true),
        None => ("unknown", false),
    }
}

fn has_unsafe_url_path_tokens(path_and_more: &str) -> bool {
    let lower = path_and_more.to_ascii_lowercase();
    lower.contains("..")
        || lower.contains("%2e")
        || lower.contains("%2f")
        || lower.contains("%5c")
        || lower.contains('\\')
}

fn is_allowed_update_download_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return false;
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '\\' | '"' | '\'' | '`' | '<' | '>'))
    {
        return false;
    }
    let rest = match trimmed.strip_prefix("https://") {
        Some(r) if !r.is_empty() => r,
        _ => return false,
    };
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let path_and_more = &rest[authority_end..];
    if authority.is_empty() || authority.contains('@') || authority.contains(':') {
        return false;
    }
    if has_unsafe_url_path_tokens(path_and_more) {
        return false;
    }
    let host_lower = authority.to_ascii_lowercase();
    if matches!(
        host_lower.as_str(),
        "desk2d.com"
            | "www.desk2d.com"
            | "objects.githubusercontent.com"
            | "release-assets.githubusercontent.com"
    ) {
        return true;
    }
    if host_lower == "github.com" && path_and_more.starts_with("/owskov/Desk2D/releases/download/") {
        return true;
    }
    false
}

fn is_valid_updater_plugin_config(cfg: &serde_json::Value) -> bool {
    let obj = match cfg.as_object() {
        Some(o) => o,
        None => return false,
    };
    let pubkey = match obj.get("pubkey").and_then(|v| v.as_str()) {
        Some(s) => s.trim(),
        None => return false,
    };
    if pubkey.len() < 20
        || pubkey.chars().any(|c| c.is_whitespace())
        || pubkey.to_ascii_lowercase().contains("placeholder")
        || pubkey.to_ascii_lowercase().contains("replace_me")
    {
        return false;
    }
    let endpoints = match obj.get("endpoints").and_then(|v| v.as_array()) {
        Some(arr) if !arr.is_empty() => arr,
        _ => return false,
    };
    endpoints.iter().all(|ep| {
        ep.as_str()
            .map(is_allowed_update_download_url)
            .unwrap_or(false)
    })
}

#[cfg(any(windows, test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WinTokenElevation {
    /// Already elevated OR UAC split-token administrator (TokenElevationTypeFull / Limited):
    /// a `highestAvailable` NSIS installer spawned via ShellExecute will elevate to Admin.
    AdminCapable,
    /// Standard non-admin user (TokenElevationTypeDefault with TokenElevation == 0):
    /// a `highestAvailable` NSIS installer runs unelevated as CurrentUser.
    StandardUser,
    /// Elevation query failed: fail closed.
    Unknown,
}

#[cfg(any(windows, test))]
fn has_forwarded_nsis_scope_override_arg<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    for arg in args {
        let lower = arg.as_ref().to_ascii_lowercase();
        if lower.contains("/currentuser")
            || lower.contains("/allusers")
            || lower.contains("/d=")
            || lower.contains("/desk2d_target=")
        {
            return true;
        }
    }
    false
}

#[cfg(any(windows, test))]
fn clean_win_dir_preserve_case(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .trim_matches('"')
        .trim_end_matches(['\\', '/']);
    let cleaned = if let Some(rest) = trimmed.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{rest}")
    } else {
        trimmed.trim_start_matches("\\\\?\\").to_string()
    };
    if cleaned.is_empty()
        || cleaned.contains('"')
        || cleaned.contains('\r')
        || cleaned.contains('\n')
    {
        return None;
    }
    // Require an absolute non-root Windows path (either "X:\..." drive path or "\\server\share\..." UNC,
    // excluding Win32 device namespaces "\\.\" / "\\?\" as well as relative paths and bare drives "C:").
    let b = cleaned.as_bytes();
    let is_abs_drive = b.len() >= 4 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\';
    let is_unc = cleaned.starts_with("\\\\")
        && !cleaned.starts_with("\\\\.\\")
        && !cleaned.starts_with("\\\\?\\")
        && cleaned.len() >= 5;
    if !is_abs_drive && !is_unc {
        return None;
    }
    Some(cleaned)
}

#[cfg(any(windows, test))]
fn evaluate_nsis_scope_match(
    elevation: WinTokenElevation,
    hklm_has_current_user_flag: bool,
    hkcu_has_current_user_flag: bool,
    exe_dir_norm: &str,
    hklm_manu_dir_norm: Option<&str>,
    hklm_uninst_dir_norm: Option<&str>,
    hkcu_manu_dir_norm: Option<&str>,
    hkcu_uninst_dir_norm: Option<&str>,
) -> bool {
    if exe_dir_norm.is_empty() {
        return false;
    }
    let will_elevate = match elevation {
        WinTokenElevation::AdminCapable => true,
        WinTokenElevation::StandardUser => false,
        WinTokenElevation::Unknown => return false,
    };
    // Exact mirror of NSIS 3.13 MultiUser.nsh (lines 274-280) with MULTIUSER_EXECUTIONLEVEL Highest
    // and MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "CurrentUser":
    // An elevated installer starts in AllUsers and switches to CurrentUser ONLY IF
    // HKLM\<UNINSTKEY>\CurrentUser is empty AND HKCU\<UNINSTKEY>\CurrentUser is non-empty.
    let switches_to_current_user = !hklm_has_current_user_flag && hkcu_has_current_user_flag;
    let target_is_all_users = will_elevate && !switches_to_current_user;
    let (manu_dir, uninst_dir) = if target_is_all_users {
        (hklm_manu_dir_norm, hklm_uninst_dir_norm)
    } else {
        (hkcu_manu_dir_norm, hkcu_uninst_dir_norm)
    };

    // Require BOTH explicit MANUPRODUCTKEY (used by RestorePreviousInstallLocation) AND
    // Uninstall\Desk2D\InstallLocation to match the running binary's directory (never guess
    // fallback folders like %LOCALAPPDATA%\Desk2D vs FOLDERID_UserProgramFiles\Desk2D).
    let registered_manu = manu_dir.filter(|s| !s.is_empty());
    let registered_uninst = uninst_dir.filter(|s| !s.is_empty());

    match (registered_manu, registered_uninst) {
        (Some(manu), Some(uninst)) => manu == exe_dir_norm && uninst == exe_dir_norm,
        _ => false,
    }
}

impl DesktopUpdaterState {
    fn new(configured: bool, current_version: String) -> Self {
        let (bundle_kind, bundle_supports_in_app) = detect_desktop_bundle_kind();
        let probe = probe_running_desk2d_instances();
        Self {
            capabilities: DesktopUpdaterCapabilities {
                configured,
                // Store static build/bundle capability here; transient host state (active MSI mutex,
                // WiX coexistence, NSIS MultiUser scope) is evaluated dynamically per check/install.
                in_app_supported: configured && bundle_supports_in_app,
                platform: std::env::consts::OS.to_string(),
                arch: std::env::consts::ARCH.to_string(),
                bundle_kind: bundle_kind.to_string(),
                current_version,
                running_instance_count: probe.total_count,
                same_session_instance_count: probe.same_session_count,
                other_session_instance_count: probe.other_session_count,
                instance_probe_failed: probe.probe_failed,
                other_instances_running: probe.blocks_in_app_install().is_some(),
                #[cfg(windows)]
                windows_build: windows::System::Profile::AnalyticsInfo::VersionInfo()
                    .and_then(|v| v.DeviceFamilyVersion()).ok()
                    .and_then(|v| v.to_string().parse::<u64>().ok()).map(|v| (v >> 16) as u16),
                #[cfg(not(windows))]
                windows_build: None,
                telemetry_disabled_by_env: is_telemetry_disabled_by_env(),
            },
            op_in_flight: AtomicBool::new(false),
            progress: Arc::new(Mutex::new(DesktopUpdateProgress::default())),
            #[cfg(desktop)]
            pending_update: Mutex::new(None),
            #[cfg(all(desktop, windows))]
            pending_target_dir: Mutex::new(None),
            #[cfg(desktop)]
            downloaded_bytes: Mutex::new(None),
            install_on_exit_version: Mutex::new(None),
        }
    }

    fn effective_in_app_supported(&self) -> bool {
        self.capabilities.configured
            && self.capabilities.in_app_supported
            && !win_assoc::has_conflicting_wix_msi_install()
            && !win_assoc::has_nsis_scope_mismatch()
    }
}

fn is_supported_cad_file(path: &std::path::Path) -> bool {
    let ext = match path.extension().and_then(|e| e.to_str()) {
        Some(s) => s.to_ascii_lowercase(),
        None => return false,
    };
    // Picture files too (billednavn-dxf-01): a DXF and its picture opened together show the picture in the drawing.
    matches!(
        ext.as_str(),
        "f2d" | "f2dt" | "dwt" | "dxf" | "dwg" | "pdf" | "svg" | "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp"
    )
}

/// Returns true if a Windows NTFS ACCESS_MASK grants any write, create, append, delete,
/// attribute/EA modification, DACL modification, or take-ownership right.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_write_access_mask(mask: u32) -> bool {
    // GENERIC_WRITE (0x4000_0000) | GENERIC_ALL (0x1000_0000) | DELETE (0x0001_0000) |
    // WRITE_DAC (0x0004_0000) | WRITE_OWNER (0x0008_0000) | FILE_WRITE_DATA (0x0002) |
    // FILE_APPEND_DATA (0x0004) | FILE_WRITE_EA (0x0010) | FILE_DELETE_CHILD (0x0040) |
    // FILE_WRITE_ATTRIBUTES (0x0100)
    const WRITE_MASK: u32 = 0x500D_0156;
    (mask & WRITE_MASK) != 0
}

/// Returns true if an effective (non-INHERIT_ONLY) ACE on a Windows volume root (e.g. `C:\`)
/// grants any permission that could delete/rename a protected first-level directory (such as
/// `C:\Program Files`) or tamper with root security metadata. Stock Windows grants
/// `Authenticated Users` only `FILE_APPEND_DATA` (0x04, CreateDirectories) on `C:\`, which
/// cannot delete or rename existing directories and is therefore excluded here.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_root_rename_or_acl_mask(mask: u32) -> bool {
    const ROOT_DANGEROUS_MASK: u32 = 0x500D_0152;
    (mask & ROOT_DANGEROUS_MASK) != 0
}

/// Validates a canonical 53-char 128-bit NTFS/ReFS File ID
/// (`"XXXXXXXX:XXXXXXXX:XXXXXXXX:XXXXXXXX:XXXXXXXX:XXXXXXXX"` with uppercase hex digits),
/// matching NSIS `Desk2DIsValidFileId` / `Desk2DGetFileId` (`GetFileInformationByHandleEx(FileIdInfo)`).
#[cfg_attr(not(windows), allow(dead_code))]
fn is_valid_file_id_128(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 53 {
        return false;
    }
    for (idx, &b) in bytes.iter().enumerate() {
        if idx % 9 == 8 {
            if b != b':' {
                return false;
            }
        } else if !(b.is_ascii_digit() || matches!(b, b'A'..=b'F')) {
            return false;
        }
    }
    true
}

/// Validates a canonical 64-char uppercase hex SHA-256 content digest, matching NSIS
/// `Desk2DIsValidSha256` / `Desk2DHashFileSha256`.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_valid_sha256_hex(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() == 64
        && bytes
            .iter()
            .all(|&b| b.is_ascii_digit() || matches!(b, b'A'..=b'F'))
}

/// Strict SemVer 2.0.0 validator (`MAJOR.MINOR.PATCH[-prerelease][+build]`) with no extra
/// runtime crates, matching `nsis_tauri_utils::SemverCompare($v, "__INVALID__") == "1"`.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_valid_semver_strict(s: &str) -> bool {
    if s.is_empty() || s.len() > 96 || !s.is_ascii() {
        return false;
    }
    let (without_build, build_opt) = match s.split_once('+') {
        Some((a, b)) => (a, Some(b)),
        None => (s, None),
    };
    if let Some(build) = build_opt {
        if build.is_empty()
            || build
                .split('.')
                .any(|id| id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        {
            return false;
        }
    }
    let (core, pre_opt) = match without_build.split_once('-') {
        Some((a, b)) => (a, Some(b)),
        None => (without_build, None),
    };
    let mut parts = core.split('.');
    for _ in 0..3 {
        let Some(p) = parts.next() else {
            return false;
        };
        if p.is_empty()
            || !p.bytes().all(|b| b.is_ascii_digit())
            || (p.len() > 1 && p.starts_with('0'))
        {
            return false;
        }
    }
    if parts.next().is_some() {
        return false;
    }
    if let Some(pre) = pre_opt {
        if pre.is_empty() {
            return false;
        }
        for id in pre.split('.') {
            if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
                return false;
            }
            if id.bytes().all(|b| b.is_ascii_digit()) && id.len() > 1 && id.starts_with('0') {
                return false;
            }
        }
    }
    true
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WalHive {
    Hklm,
    Hkcu,
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
enum TxnMarker {
    Absent,
    Pending {
        hive: WalHive,
        committed_id: String,
    },
    Committed {
        hive: WalHive,
        committed_main_sha256: String,
        committed_uninst_sha256: String,
    },
    Invalid,
}

impl TxnMarker {
    #[cfg_attr(not(windows), allow(dead_code))]
    fn hive(&self) -> Option<WalHive> {
        match self {
            TxnMarker::Pending { hive, .. } | TxnMarker::Committed { hive, .. } => Some(*hive),
            TxnMarker::Absent | TxnMarker::Invalid => None,
        }
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn parse_wal_hive(tag: &str) -> Option<WalHive> {
    match tag {
        "HKLM" => Some(WalHive::Hklm),
        "HKCU" => Some(WalHive::Hkcu),
        _ => None,
    }
}

/// Parses raw `desk2d.txn` bytes strictly, matching NSIS `Desk2DReconcilePriorTxn` byte-for-byte:
/// requires `68 <= len <= 163`, printable ASCII only (`0x20..=0x7E`, rejecting embedded NULs or
/// control characters), and either:
/// - `"COMMITTED|<HKLM|HKCU>|<64-hex-main-sha256>|<64-hex-uninst-sha256>"` (exact 144 bytes)
/// - `"PENDING|<HKLM|HKCU>|<53-char-main-ID>|<1..96-char-SemVer>"` (68..=163 bytes)
/// Any other payload (including manual-repair `"REPAIR|<HKLM|HKCU>"`) returns `TxnMarker::Invalid`.
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_txn_marker_bytes(raw: Option<&[u8]>) -> TxnMarker {
    let Some(bytes) = raw else {
        return TxnMarker::Absent;
    };
    if bytes.len() < 68 || bytes.len() > 163 {
        return TxnMarker::Invalid;
    }
    if !bytes.iter().all(|&b| (0x20..=0x7E).contains(&b)) {
        return TxnMarker::Invalid;
    }
    let Ok(s) = std::str::from_utf8(bytes) else {
        return TxnMarker::Invalid;
    };
    if let Some(rest) = s.strip_prefix("COMMITTED|") {
        // Exact "<HKLM|HKCU>|<64-hex-main-sha256>|<64-hex-uninst-sha256>" = 134 bytes (144 total).
        if rest.len() != 134 || rest.as_bytes()[4] != b'|' || rest.as_bytes()[69] != b'|' {
            return TxnMarker::Invalid;
        }
        let Some(hive) = parse_wal_hive(&rest[..4]) else {
            return TxnMarker::Invalid;
        };
        let main_sha256 = &rest[5..69];
        let uninst_sha256 = &rest[70..134];
        if !is_valid_sha256_hex(main_sha256) || !is_valid_sha256_hex(uninst_sha256) {
            return TxnMarker::Invalid;
        }
        return TxnMarker::Committed {
            hive,
            committed_main_sha256: main_sha256.to_string(),
            committed_uninst_sha256: uninst_sha256.to_string(),
        };
    }
    let Some(rest) = s.strip_prefix("PENDING|") else {
        return TxnMarker::Invalid;
    };
    // "<HKLM|HKCU>|<53-char-ID>|<1..96-char-SemVer>"
    if rest.len() < 60 || rest.as_bytes()[4] != b'|' || rest.as_bytes()[58] != b'|' {
        return TxnMarker::Invalid;
    }
    let Some(hive) = parse_wal_hive(&rest[..4]) else {
        return TxnMarker::Invalid;
    };
    let id = &rest[5..58];
    let prev_ver = &rest[59..];
    if !is_valid_file_id_128(id) || !is_valid_semver_strict(prev_ver) {
        return TxnMarker::Invalid;
    }
    TxnMarker::Pending {
        hive,
        committed_id: id.to_string(),
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StartupRecoveryAction {
    AbortPreserveArtifacts,
    CleanUpOnly,
    RestoreUninstOnly,
    /// Returned when a `PENDING` swap already replaced `desk2d.exe` and `desk2d.exe.preupdate`
    /// still exists. Startup recovery executes from the running `desk2d.exe` image, so it NEVER
    /// attempts to overwrite `desk2d.exe` in place and instead preserves all artifacts for
    /// elevated NSIS `Desk2DReconcilePriorTxn` to perform the two-binary rollback.
    RestoreBoth,
}

/// Decides how startup recovery should reconcile two-phase `desk2d.txn` and `.preupdate` backups:
/// - `Invalid`: fail closed (`AbortPreserveArtifacts`, including `"REPAIR|..."`).
/// - `Committed { committed_main_sha256, committed_uninst_sha256, .. }`: `NSIS_HOOK_POSTINSTALL`
///   verified both binaries byte-for-byte and durably persisted BOTH SHA-256 content digests
///   BEFORE touching any backups. Verify BOTH live binaries are non-empty regular files matching
///   BOTH SHA-256 content hashes (catching in-place truncation or tampering even when the file's
///   128-bit ID is unchanged!) before allowing `CleanUpOnly`; otherwise fail closed
///   (`AbortPreserveArtifacts`).
/// - `Pending { committed_id, .. }`: uncommitted!
///   * If `live_main_file_id` is unreadable/missing: fail closed (`AbortPreserveArtifacts`).
///   * If `live == committed_id`: POSTINSTALL never wrote `COMMITTED|` -> `RestoreBoth` when
///     `main_pre_exists` (handled exclusively by elevated NSIS `Desk2DReconcilePriorTxn`;
///     startup recovery preserves all artifacts), or `AbortPreserveArtifacts` if `main_pre` is
///     unexpectedly missing.
///   * If `live != committed_id`: `desk2d.exe` is STILL the old binary -> restore
///     `uninstall.exe.preupdate` if present (`RestoreUninstOnly`), else `CleanUpOnly`.
/// - `Absent`: heal missing `uninstall.exe` from `uninstall.exe.preupdate` if present; otherwise
///   `CleanUpOnly`.
#[cfg_attr(not(windows), allow(dead_code))]
fn decide_startup_recovery(
    marker: &TxnMarker,
    live_main_file_id: Option<&str>,
    live_main_sha256: Option<&str>,
    live_uninst_sha256: Option<&str>,
    uninst_exists: bool,
    uninst_pre_exists: bool,
    main_pre_exists: bool,
) -> StartupRecoveryAction {
    match marker {
        TxnMarker::Invalid => StartupRecoveryAction::AbortPreserveArtifacts,
        TxnMarker::Committed {
            committed_main_sha256,
            committed_uninst_sha256,
            ..
        } => {
            if live_main_sha256 == Some(committed_main_sha256.as_str())
                && uninst_exists
                && live_uninst_sha256 == Some(committed_uninst_sha256.as_str())
            {
                StartupRecoveryAction::CleanUpOnly
            } else {
                StartupRecoveryAction::AbortPreserveArtifacts
            }
        }
        TxnMarker::Pending { committed_id, .. } => {
            let Some(live) = live_main_file_id else {
                return StartupRecoveryAction::AbortPreserveArtifacts;
            };
            if live == committed_id.as_str() {
                if main_pre_exists {
                    StartupRecoveryAction::RestoreBoth
                } else {
                    StartupRecoveryAction::AbortPreserveArtifacts
                }
            } else if uninst_pre_exists {
                StartupRecoveryAction::RestoreUninstOnly
            } else {
                StartupRecoveryAction::CleanUpOnly
            }
        }
        TxnMarker::Absent => {
            if !uninst_exists && uninst_pre_exists {
                StartupRecoveryAction::RestoreUninstOnly
            } else {
                StartupRecoveryAction::CleanUpOnly
            }
        }
    }
}

#[cfg(windows)]
mod win_assoc {
    use super::{FileAssociationItem, FileAssociationStatus};
    use std::collections::HashSet;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    type HKEY = isize;
    type LSTATUS = i32;
    type DWORD = u32;
    type REGSAM = u32;

    // Predefined Win32 registry root handles must be sign-extended from 32-bit LONG on 64-bit Windows.
    const HKEY_CURRENT_USER: HKEY = (0x8000_0001u32 as i32) as isize;
    const HKEY_LOCAL_MACHINE: HKEY = (0x8000_0002u32 as i32) as isize;
    const KEY_READ: REGSAM = 0x0002_0019;
    const KEY_WRITE: REGSAM = 0x0002_0006;
    const KEY_QUERY_VALUE: REGSAM = 0x0001;
    const KEY_SET_VALUE: REGSAM = 0x0002;
    const KEY_WOW64_64KEY: REGSAM = 0x0100;
    const KEY_WOW64_32KEY: REGSAM = 0x0200;
    const REG_SZ: DWORD = 1;
    const REG_EXPAND_SZ: DWORD = 2;
    const ERROR_SUCCESS: LSTATUS = 0;
    const ERROR_FILE_NOT_FOUND: LSTATUS = 2;
    const ERROR_PATH_NOT_FOUND: DWORD = 3;
    const ERROR_NO_MORE_ITEMS: LSTATUS = 259;
    const TOKEN_QUERY: DWORD = 0x0008;
    const TOKEN_ELEVATION_TYPE_CLASS: DWORD = 18;
    const TOKEN_ELEVATION_CLASS: DWORD = 20;
    const TOKEN_ELEVATION_TYPE_DEFAULT: DWORD = 1;
    const TOKEN_ELEVATION_TYPE_FULL: DWORD = 2;
    const TOKEN_ELEVATION_TYPE_LIMITED: DWORD = 3;
    const SYNCHRONIZE: DWORD = 0x0010_0000;
    const SHCNE_ASSOCCHANGED: i32 = 0x0800_0000;
    const SHCNF_IDLIST: u32 = 0x0000;
    const SW_SHOWNORMAL: i32 = 1;

    struct AssocSpec {
        ext: &'static str,
        prog_id: &'static str,
        label: &'static str,
        description: &'static str,
        content_type: &'static str,
    }

    const ASSOC_CATALOG: &[AssocSpec] = &[
        AssocSpec {
            ext: ".dwg",
            prog_id: "Desk2D.dwg",
            label: "DWG Drawing",
            description: "Binary 2D CAD Drawing (.dwg)",
            content_type: "image/vnd.dwg",
        },
        AssocSpec {
            ext: ".dxf",
            prog_id: "Desk2D.dxf",
            label: "DXF Drawing",
            description: "ASCII DXF 2D Drawing (.dxf)",
            content_type: "image/vnd.dxf",
        },
        AssocSpec {
            ext: ".f2d",
            prog_id: "Desk2D.f2d",
            label: "Desk2D Project",
            description: "Desk2D Native Project (.f2d)",
            content_type: "application/vnd.free2dcad.project+json",
        },
        AssocSpec {
            ext: ".dwt",
            prog_id: "Desk2D.dwt",
            label: "CAD Template",
            description: "2D CAD Drawing Template (.dwt)",
            content_type: "application/vnd.free2dcad.template+json",
        },
    ];

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            hkey: HKEY,
            sub_key: *const u16,
            options: DWORD,
            sam_desired: REGSAM,
            phk_result: *mut HKEY,
        ) -> LSTATUS;

        fn RegCreateKeyExW(
            hkey: HKEY,
            sub_key: *const u16,
            reserved: DWORD,
            class: *mut u16,
            options: DWORD,
            sam_desired: REGSAM,
            security_attributes: *const core::ffi::c_void,
            phk_result: *mut HKEY,
            disposition: *mut DWORD,
        ) -> LSTATUS;

        fn RegQueryValueExW(
            hkey: HKEY,
            value_name: *const u16,
            reserved: *mut DWORD,
            value_type: *mut DWORD,
            data: *mut u8,
            cb_data: *mut DWORD,
        ) -> LSTATUS;

        fn RegSetValueExW(
            hkey: HKEY,
            value_name: *const u16,
            reserved: DWORD,
            value_type: DWORD,
            data: *const u8,
            cb_data: DWORD,
        ) -> LSTATUS;

        fn RegDeleteValueW(hkey: HKEY, value_name: *const u16) -> LSTATUS;

        fn RegEnumKeyExW(
            hkey: HKEY,
            dw_index: DWORD,
            lp_name: *mut u16,
            lpcch_name: *mut DWORD,
            lp_reserved: *mut DWORD,
            lp_class: *mut u16,
            lpcch_class: *mut DWORD,
            lpft_last_write_time: *mut core::ffi::c_void,
        ) -> LSTATUS;

        fn RegFlushKey(hkey: HKEY) -> LSTATUS;

        fn RegCloseKey(hkey: HKEY) -> LSTATUS;

        fn OpenProcessToken(
            process_handle: isize,
            desired_access: DWORD,
            token_handle: *mut isize,
        ) -> i32;

        fn GetTokenInformation(
            token_handle: isize,
            token_information_class: DWORD,
            token_information: *mut core::ffi::c_void,
            token_information_length: DWORD,
            return_length: *mut DWORD,
        ) -> i32;

        fn GetNamedSecurityInfoW(
            p_object_name: *const u16,
            object_type: DWORD,
            security_info: DWORD,
            ppsid_owner: *mut *mut core::ffi::c_void,
            ppsid_group: *mut *mut core::ffi::c_void,
            pp_dacl: *mut *mut core::ffi::c_void,
            pp_sacl: *mut *mut core::ffi::c_void,
            pp_security_descriptor: *mut *mut core::ffi::c_void,
        ) -> DWORD;

        fn GetAclInformation(
            p_acl: *mut core::ffi::c_void,
            p_acl_information: *mut core::ffi::c_void,
            n_acl_information_length: DWORD,
            dw_acl_information_class: DWORD,
        ) -> i32;

        fn GetAce(
            p_acl: *mut core::ffi::c_void,
            dw_ace_index: DWORD,
            p_ace: *mut *mut core::ffi::c_void,
        ) -> i32;

        fn ConvertStringSidToSidW(
            string_sid: *const u16,
            sid: *mut *mut core::ffi::c_void,
        ) -> i32;

        fn EqualSid(
            p_sid1: *mut core::ffi::c_void,
            p_sid2: *mut core::ffi::c_void,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> isize;
        fn OpenMutexW(
            dw_desired_access: DWORD,
            b_inherit_handle: i32,
            lp_name: *const u16,
        ) -> isize;
        fn GetLastError() -> DWORD;
        fn CloseHandle(h_object: isize) -> i32;
        fn GetFileAttributesW(lp_file_name: *const u16) -> DWORD;
        fn SetFileAttributesW(lp_file_name: *const u16, dw_file_attributes: DWORD) -> i32;
        fn MoveFileExW(
            lp_existing_file_name: *const u16,
            lp_new_file_name: *const u16,
            dw_flags: DWORD,
        ) -> i32;
        fn CreateFileW(
            lp_file_name: *const u16,
            dw_desired_access: DWORD,
            dw_share_mode: DWORD,
            lp_security_attributes: *const core::ffi::c_void,
            dw_creation_disposition: DWORD,
            dw_flags_and_attributes: DWORD,
            h_template_file: isize,
        ) -> isize;
        fn GetFileInformationByHandle(
            h_file: isize,
            lp_file_information: *mut core::ffi::c_void,
        ) -> i32;
        fn GetFileInformationByHandleEx(
            h_file: isize,
            file_information_class: DWORD,
            lp_file_information: *mut core::ffi::c_void,
            dw_buffer_size: DWORD,
        ) -> i32;
        fn GetVolumeInformationByHandleW(
            h_file: isize,
            lp_volume_name_buffer: *mut u16,
            n_volume_name_size: DWORD,
            lp_volume_serial_number: *mut DWORD,
            lp_maximum_component_length: *mut DWORD,
            lp_file_system_flags: *mut DWORD,
            lp_file_system_name_buffer: *mut u16,
            n_file_system_name_size: DWORD,
        ) -> i32;
        fn GetDriveTypeW(lp_root_path_name: *const u16) -> DWORD;
        fn LocalFree(h_mem: *mut core::ffi::c_void) -> *mut core::ffi::c_void;
    }

    #[link(name = "bcrypt")]
    extern "system" {
        fn BCryptOpenAlgorithmProvider(
            ph_algorithm: *mut isize,
            psz_alg_id: *const u16,
            psz_implementation: *const u16,
            dw_flags: DWORD,
        ) -> i32;
        fn BCryptCreateHash(
            h_algorithm: isize,
            ph_hash: *mut isize,
            pb_hash_object: *mut u8,
            cb_hash_object: DWORD,
            pb_secret: *const u8,
            cb_secret: DWORD,
            dw_flags: DWORD,
        ) -> i32;
        fn BCryptHashData(
            h_hash: isize,
            pb_input: *const u8,
            cb_input: DWORD,
            dw_flags: DWORD,
        ) -> i32;
        fn BCryptFinishHash(
            h_hash: isize,
            pb_output: *mut u8,
            cb_output: DWORD,
            dw_flags: DWORD,
        ) -> i32;
        fn BCryptDestroyHash(h_hash: isize) -> i32;
        fn BCryptCloseAlgorithmProvider(h_algorithm: isize, dw_flags: DWORD) -> i32;
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHChangeNotify(
            w_event_id: i32,
            u_flags: u32,
            dw_item1: *const core::ffi::c_void,
            dw_item2: *const core::ffi::c_void,
        );

        fn ShellExecuteW(
            hwnd: isize,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> isize;
    }

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn reg_key_exists(root: HKEY, subkey: &str) -> bool {
        let sub_w = to_wide(subkey);
        let mut hkey: HKEY = 0;
        let rc = unsafe { RegOpenKeyExW(root, sub_w.as_ptr(), 0, KEY_READ, &mut hkey) };
        if rc == ERROR_SUCCESS {
            unsafe {
                RegCloseKey(hkey);
            }
            true
        } else {
            false
        }
    }

    fn reg_read_string(root: HKEY, subkey: &str, value_name: Option<&str>) -> Option<String> {
        reg_read_string_with_sam(root, subkey, value_name, KEY_READ)
    }

    fn reg_read_string_with_sam(
        root: HKEY,
        subkey: &str,
        value_name: Option<&str>,
        sam: REGSAM,
    ) -> Option<String> {
        let sub_w = to_wide(subkey);
        let mut hkey: HKEY = 0;
        let rc = unsafe { RegOpenKeyExW(root, sub_w.as_ptr(), 0, sam, &mut hkey) };
        if rc != ERROR_SUCCESS {
            return None;
        }
        let val_w = value_name.map(to_wide);
        let val_ptr = val_w.as_ref().map_or(ptr::null(), |v| v.as_ptr());

        let mut val_type: DWORD = 0;
        let mut byte_len: DWORD = 0;
        let rc_size = unsafe {
            RegQueryValueExW(
                hkey,
                val_ptr,
                ptr::null_mut(),
                &mut val_type,
                ptr::null_mut(),
                &mut byte_len,
            )
        };
        if rc_size != ERROR_SUCCESS
            || (val_type != REG_SZ && val_type != REG_EXPAND_SZ)
            || byte_len == 0
        {
            unsafe {
                RegCloseKey(hkey);
            }
            return None;
        }

        let u16_len = ((byte_len as usize) + 1) / 2;
        let mut buf: Vec<u16> = vec![0u16; u16_len];
        let mut actual_bytes: DWORD = (buf.len() * 2) as DWORD;
        let rc_data = unsafe {
            RegQueryValueExW(
                hkey,
                val_ptr,
                ptr::null_mut(),
                &mut val_type,
                buf.as_mut_ptr() as *mut u8,
                &mut actual_bytes,
            )
        };
        unsafe {
            RegCloseKey(hkey);
        }
        if rc_data != ERROR_SUCCESS {
            return None;
        }
        let read_u16 = (actual_bytes as usize) / 2;
        buf.truncate(read_u16);
        while buf.last() == Some(&0) {
            buf.pop();
        }
        Some(String::from_utf16_lossy(&buf))
    }

    fn reg_write_string(root: HKEY, subkey: &str, value_name: Option<&str>, value: &str) -> bool {
        let sub_w = to_wide(subkey);
        let mut hkey: HKEY = 0;
        let mut disp: DWORD = 0;
        let rc = unsafe {
            RegCreateKeyExW(
                root,
                sub_w.as_ptr(),
                0,
                ptr::null_mut(),
                0,
                KEY_WRITE,
                ptr::null(),
                &mut hkey,
                &mut disp,
            )
        };
        if rc != ERROR_SUCCESS {
            return false;
        }
        let val_w = value_name.map(to_wide);
        let val_ptr = val_w.as_ref().map_or(ptr::null(), |v| v.as_ptr());
        let data_w = to_wide(value);
        let rc_set = unsafe {
            RegSetValueExW(
                hkey,
                val_ptr,
                0,
                REG_SZ,
                data_w.as_ptr() as *const u8,
                (data_w.len() * 2) as DWORD,
            )
        };
        unsafe {
            RegCloseKey(hkey);
        }
        rc_set == ERROR_SUCCESS
    }

    fn reg_delete_value(root: HKEY, subkey: &str, value_name: Option<&str>) {
        let sub_w = to_wide(subkey);
        let mut hkey: HKEY = 0;
        let rc = unsafe { RegOpenKeyExW(root, sub_w.as_ptr(), 0, KEY_SET_VALUE, &mut hkey) };
        if rc != ERROR_SUCCESS {
            return;
        }
        let val_w = value_name.map(to_wide);
        let val_ptr = val_w.as_ref().map_or(ptr::null(), |v| v.as_ptr());
        unsafe {
            RegDeleteValueW(hkey, val_ptr);
            RegCloseKey(hkey);
        }
    }

    fn notify_shell_assoc_changed() {
        unsafe {
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, ptr::null(), ptr::null());
        }
    }

    /// `generic`: open the plain Default apps page (with its "Set a default for a file type" search) instead
    /// of Desk2D's own page — needed when the user must pick ANOTHER program for a type Desk2D no longer lists.
    pub fn open_windows_default_apps(generic: bool) -> bool {
        // Microsoft Store (MSIX) builds are addressed by AUMID: `registeredAppUser=Desk2D` would point
        // at a RegisteredApplications entry that only exists inside the package's virtual registry.
        let pfn = if super::is_running_as_msix_package() {
            current_package_family_name()
        } else {
            None
        };
        let open_w = to_wide("open");
        let registered_in = |root: HKEY| {
            reg_read_string(root, "Software\\RegisteredApplications", Some("Desk2D"))
                .map(|v| !v.trim().is_empty())
                .unwrap_or(false)
        };
        // A per-user entry whose file types were all removed again (everything unticked) would open an
        // empty Desk2D page, so it only counts while it still lists at least one type.
        let user_lists_types = || {
            ASSOC_CATALOG.iter().any(|spec| {
                reg_read_string(
                    HKEY_CURRENT_USER,
                    "Software\\Desk2D\\Capabilities\\FileAssociations",
                    Some(spec.ext),
                )
                .map(|v| !v.trim().is_empty())
                .unwrap_or(false)
            })
        };
        let classic = if generic || pfn.is_some() {
            super::ClassicRegistration::None
        } else if registered_in(HKEY_CURRENT_USER) && user_lists_types() {
            super::ClassicRegistration::User
        } else if registered_in(HKEY_LOCAL_MACHINE) {
            super::ClassicRegistration::Machine
        } else {
            super::ClassicRegistration::None
        };
        let (pfn, classic) = super::default_apps_target(generic, pfn, classic);
        for uri in super::default_apps_settings_uris(pfn.as_deref(), classic) {
            let uri_w = to_wide(&uri);
            let rc = unsafe {
                ShellExecuteW(
                    0,
                    open_w.as_ptr(),
                    uri_w.as_ptr(),
                    ptr::null(),
                    ptr::null(),
                    SW_SHOWNORMAL,
                )
            };
            if rc > 32 {
                return true;
            }
        }
        false
    }

    /// Package family name of the running MSIX package (e.g. "Desk2D.Desk2D_8fsas5bsn3k4t").
    fn current_package_family_name() -> Option<String> {
        const ERROR_SUCCESS_I: i32 = 0;
        const ERROR_INSUFFICIENT_BUFFER_I: i32 = 122;
        #[link(name = "kernel32")]
        extern "system" {
            fn GetCurrentPackageFamilyName(
                package_family_name_length: *mut u32,
                package_family_name: *mut u16,
            ) -> i32;
        }
        let mut len: u32 = 0;
        let rc = unsafe { GetCurrentPackageFamilyName(&mut len, ptr::null_mut()) };
        if rc != ERROR_INSUFFICIENT_BUFFER_I || len == 0 || len > 512 {
            return None;
        }
        let mut buf = vec![0u16; len as usize];
        let rc2 = unsafe { GetCurrentPackageFamilyName(&mut len, buf.as_mut_ptr()) };
        if rc2 != ERROR_SUCCESS_I {
            return None;
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let name = String::from_utf16_lossy(&buf[..end]);
        if name.trim().is_empty() {
            None
        } else {
            Some(name)
        }
    }

    /// The running package's own AppxManifest.xml (lives next to desk2d.exe inside WindowsApps).
    fn read_own_package_manifest() -> Option<String> {
        let exe = std::env::current_exe().ok()?;
        let manifest = exe.parent()?.join("AppxManifest.xml");
        std::fs::read_to_string(manifest).ok()
    }

    /// AppUserModelID behind a packaged-app ProgID ("AppX…") — `HKCR\AppX…\Application\AppUserModelID`.
    fn appx_progid_aumid(prog_id: &str) -> Option<String> {
        let key = format!("Software\\Classes\\{}\\Application", prog_id.trim());
        reg_read_string(HKEY_CURRENT_USER, &key, Some("AppUserModelID"))
            .or_else(|| reg_read_string(HKEY_LOCAL_MACHINE, &key, Some("AppUserModelID")))
            .filter(|s| !s.trim().is_empty())
    }

    /// Short, human-readable name of the program behind a ProgID (best effort, never fails).
    fn handler_display_name(prog_id: &str) -> String {
        let trimmed = prog_id.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        let app_key = format!("Software\\Classes\\{}\\Application", trimmed);
        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            if let Some(name) = reg_read_string(root, &app_key, Some("ApplicationName")) {
                let n = name.trim();
                if !n.is_empty() && !n.starts_with('@') {
                    return n.to_string();
                }
            }
        }
        let cmd_key = format!("Software\\Classes\\{}\\shell\\open\\command", trimmed);
        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            if let Some(cmd) = reg_read_string(root, &cmd_key, None) {
                if cmd.to_ascii_lowercase().contains("desk2d.exe") {
                    return "Desk2D".to_string();
                }
                if let Some(label) = super::program_label_from_open_command(&cmd) {
                    return label;
                }
            }
        }
        trimmed.to_string()
    }

    fn is_windows_installer_active() -> bool {
        let mtx_w = to_wide("Global\\_MSIExecute");
        let h = unsafe { OpenMutexW(SYNCHRONIZE, 0, mtx_w.as_ptr()) };
        if h != 0 {
            unsafe {
                CloseHandle(h);
            }
            return true;
        }
        // Fail closed on ANY error other than ERROR_FILE_NOT_FOUND (2) (matches NSIS & WiX guards).
        unsafe { GetLastError() != (ERROR_FILE_NOT_FOUND as DWORD) }
    }

    fn query_token_elevation_capability() -> super::WinTokenElevation {
        use super::WinTokenElevation;
        let mut token: isize = 0;
        let ok_open = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
        if ok_open == 0 || token == 0 {
            return WinTokenElevation::Unknown;
        }
        let mut elev_type: DWORD = 0;
        let mut ret_len: DWORD = 0;
        let ok_type = unsafe {
            GetTokenInformation(
                token,
                TOKEN_ELEVATION_TYPE_CLASS,
                &mut elev_type as *mut DWORD as *mut core::ffi::c_void,
                std::mem::size_of::<DWORD>() as DWORD,
                &mut ret_len,
            )
        };
        if ok_type == 0 {
            unsafe {
                CloseHandle(token);
            }
            return WinTokenElevation::Unknown;
        }
        if elev_type == TOKEN_ELEVATION_TYPE_FULL || elev_type == TOKEN_ELEVATION_TYPE_LIMITED {
            unsafe {
                CloseHandle(token);
            }
            return WinTokenElevation::AdminCapable;
        }
        if elev_type == TOKEN_ELEVATION_TYPE_DEFAULT {
            let mut elevation: DWORD = 0;
            let mut ret_len2: DWORD = 0;
            let ok_elev = unsafe {
                GetTokenInformation(
                    token,
                    TOKEN_ELEVATION_CLASS,
                    &mut elevation as *mut DWORD as *mut core::ffi::c_void,
                    std::mem::size_of::<DWORD>() as DWORD,
                    &mut ret_len2,
                )
            };
            unsafe {
                CloseHandle(token);
            }
            if ok_elev == 0 {
                return WinTokenElevation::Unknown;
            }
            return if elevation != 0 {
                WinTokenElevation::AdminCapable
            } else {
                WinTokenElevation::StandardUser
            };
        }
        unsafe {
            CloseHandle(token);
        }
        WinTokenElevation::Unknown
    }

    fn canonicalize_win_dir(raw: &str) -> String {
        let trimmed = raw
            .trim()
            .trim_matches('"')
            .trim_end_matches(['\\', '/']);
        if trimmed.is_empty() {
            return String::new();
        }
        let resolved = std::fs::canonicalize(trimmed)
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|| trimmed.to_string());
        super::clean_win_dir_preserve_case(&resolved)
            .unwrap_or_default()
            .to_lowercase()
    }

    /// Resolves and returns the exact verified Windows installation directory (case-preserved,
    /// quote/separator-cleaned) when Tauri's passive NSIS MultiUser installer
    /// (`MULTIUSER_EXECUTIONLEVEL Highest`) is guaranteed to target the currently running
    /// `desk2d.exe` installation. Returns `None` on any scope mismatch, missing/divergent
    /// registry entry, forwarded scope override argument, or unsafe path character.
    pub fn resolve_verified_nsis_target_dir() -> Option<String> {
        const DESK2D_UNINST_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Desk2D";
        const DESK2D_MANU_KEY: &str = "Software\\desk2d\\Desk2D";

        // Tauri's passive updater forwards process launch args after /ARGS, and NSIS MultiUser.nsh
        // scans the entire $CMDLINE (including quoted paths) for /CurrentUser or /AllUsers (and NSIS
        // honors /D=, while our hook validates /DESK2D_TARGET=). Fail closed if any forwarded arg
        // could override or spoof the verified scope/target.
        let forwarded_args: Vec<String> = std::env::args_os()
            .skip(1)
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        if super::has_forwarded_nsis_scope_override_arg(&forwarded_args) {
            return None;
        }

        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_string_lossy().into_owned()))
            .filter(|d| !d.is_empty())
            .map(|d| canonicalize_win_dir(&d))
            .filter(|d| !d.is_empty())?;

        let elevation = query_token_elevation_capability();
        #[cfg(target_arch = "x86")]
        let view_flag = KEY_WOW64_32KEY;
        #[cfg(not(target_arch = "x86"))]
        let view_flag = KEY_WOW64_64KEY;
        let sam_read = KEY_READ | view_flag;
        let hklm_has_current_user_flag = reg_read_string_with_sam(
            HKEY_LOCAL_MACHINE,
            DESK2D_UNINST_KEY,
            Some("CurrentUser"),
            sam_read,
        )
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);
        let hkcu_has_current_user_flag = reg_read_string_with_sam(
            HKEY_CURRENT_USER,
            DESK2D_UNINST_KEY,
            Some("CurrentUser"),
            sam_read,
        )
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);

        let hklm_manu_raw = reg_read_string_with_sam(HKEY_LOCAL_MACHINE, DESK2D_MANU_KEY, None, sam_read);
        let hkcu_manu_raw = reg_read_string_with_sam(HKEY_CURRENT_USER, DESK2D_MANU_KEY, None, sam_read);
        let hklm_manu = hklm_manu_raw.as_deref().map(canonicalize_win_dir);
        let hklm_uninst = reg_read_string_with_sam(
            HKEY_LOCAL_MACHINE,
            DESK2D_UNINST_KEY,
            Some("InstallLocation"),
            sam_read,
        )
        .map(|s| canonicalize_win_dir(&s));
        let hkcu_manu = hkcu_manu_raw.as_deref().map(canonicalize_win_dir);
        let hkcu_uninst = reg_read_string_with_sam(
            HKEY_CURRENT_USER,
            DESK2D_UNINST_KEY,
            Some("InstallLocation"),
            sam_read,
        )
        .map(|s| canonicalize_win_dir(&s));

        if !super::evaluate_nsis_scope_match(
            elevation,
            hklm_has_current_user_flag,
            hkcu_has_current_user_flag,
            &exe_dir,
            hklm_manu.as_deref(),
            hklm_uninst.as_deref(),
            hkcu_manu.as_deref(),
            hkcu_uninst.as_deref(),
        ) {
            return None;
        }

        let switches_to_current_user = !hklm_has_current_user_flag && hkcu_has_current_user_flag;
        let target_is_all_users =
            elevation == super::WinTokenElevation::AdminCapable && !switches_to_current_user;
        let selected_raw = if target_is_all_users {
            hklm_manu_raw.as_deref()?
        } else {
            hkcu_manu_raw.as_deref()?
        };
        let cleaned = super::clean_win_dir_preserve_case(selected_raw)?;
        let cleaned_path = std::path::Path::new(&cleaned);
        if !is_local_drive_dir(&cleaned) || !has_no_reparse_points_in_path(cleaned_path) {
            return None;
        }
        // Any update run under an AdminCapable token elevates via MULTIUSER_EXECUTIONLEVEL Highest.
        // Refuse elevated in-app updates into directories writable by non-admin principals or
        // containing reparse points so a less-privileged account cannot redirect or tamper with
        // staged/backup binaries.
        if elevation == super::WinTokenElevation::AdminCapable
            && !is_trusted_elevated_install_dir(cleaned_path)
        {
            return None;
        }
        // Require a stable 128-bit NTFS/ReFS File ID on the running executable so installs on
        // FAT32/exFAT drives fall back to manual download up front instead of failing at NSIS swap.
        let cur_exe = std::env::current_exe().ok()?;
        if !matches!(get_file_id_128(&cur_exe), Ok(Some(_))) {
            return None;
        }
        Some(cleaned)
    }

    struct LocalFreeGuard(*mut core::ffi::c_void);
    impl Drop for LocalFreeGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    LocalFree(self.0);
                }
            }
        }
    }

    fn path_to_wide(p: &std::path::Path) -> Vec<u16> {
        p.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn has_no_reparse_points_in_path(dir: &std::path::Path) -> bool {
        const INVALID_FILE_ATTRIBUTES: DWORD = 0xFFFF_FFFF;
        const FILE_ATTRIBUTE_REPARSE_POINT: DWORD = 0x0400;

        let dir_attr = unsafe { GetFileAttributesW(path_to_wide(dir).as_ptr()) };
        if dir_attr == INVALID_FILE_ATTRIBUTES || (dir_attr & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return false;
        }
        for anc in dir.ancestors().skip(1) {
            if anc.as_os_str().is_empty() {
                continue;
            }
            let attr = unsafe { GetFileAttributesW(path_to_wide(anc).as_ptr()) };
            if attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
                return false;
            }
        }
        for file_name in ["desk2d.exe", "uninstall.exe"] {
            let candidate = dir.join(file_name);
            let attr = unsafe { GetFileAttributesW(path_to_wide(&candidate).as_ptr()) };
            if attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
                return false;
            }
        }
        true
    }

    fn sid_matches_str(sid: *mut core::ffi::c_void, sid_str: &str) -> bool {
        if sid.is_null() {
            return false;
        }
        let sid_w = to_wide(sid_str);
        let mut target_sid: *mut core::ffi::c_void = ptr::null_mut();
        let ok = unsafe { ConvertStringSidToSidW(sid_w.as_ptr(), &mut target_sid) };
        if ok == 0 || target_sid.is_null() {
            return false;
        }
        let _guard = LocalFreeGuard(target_sid);
        unsafe { EqualSid(sid, target_sid) != 0 }
    }

    fn is_trusted_admin_sid(sid: *mut core::ffi::c_void, allow_creator_owner: bool) -> bool {
        if sid_matches_str(sid, "S-1-5-18")
            || sid_matches_str(sid, "S-1-5-32-544")
            || sid_matches_str(
                sid,
                "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464",
            )
        {
            return true;
        }
        allow_creator_owner && sid_matches_str(sid, "S-1-3-0")
    }

    /// Verifies that an elevated update target directory (including every ancestor directory AND
    /// the volume root `X:\`):
    /// 1. Rejects UNC paths and has zero reparse points along the entire path.
    /// 2. Every non-root directory has an admin-only Owner (SYSTEM / Administrators / TrustedInstaller),
    ///    a non-null DACL, and zero write/modify/create/delete/DACL/owner permissions for non-admin SIDs.
    /// 3. The volume root has an admin-only Owner, a non-null DACL, and zero effective
    ///    (non-INHERIT_ONLY) rename/delete-child/DACL/owner/write permissions for non-admin SIDs.
    pub fn is_trusted_elevated_install_dir(dir: &std::path::Path) -> bool {
        const SE_FILE_OBJECT: DWORD = 1;
        const OWNER_AND_DACL_SECURITY_INFORMATION: DWORD = 0x0000_0005;
        const ACL_SIZE_INFORMATION_CLASS: DWORD = 2;
        const ACCESS_ALLOWED_ACE_TYPE: u8 = 0;
        const ACCESS_ALLOWED_OBJECT_ACE_TYPE: u8 = 5;
        const ACCESS_ALLOWED_CALLBACK_ACE_TYPE: u8 = 9;
        const ACCESS_ALLOWED_CALLBACK_OBJECT_ACE_TYPE: u8 = 11;
        const INHERIT_ONLY_ACE: u8 = 0x08;

        #[repr(C)]
        struct AclSizeInformation {
            ace_count: DWORD,
            acl_bytes_in_use: DWORD,
            acl_bytes_free: DWORD,
        }

        #[repr(C)]
        struct AccessAllowedAceHeader {
            ace_type: u8,
            ace_flags: u8,
            ace_size: u16,
            mask: DWORD,
        }

        // Reject UNC paths (\\server\share\...) consistently with NSIS Desk2DIsTrustedElevatedDir.
        let dir_str = dir.to_string_lossy();
        if dir_str.starts_with("\\\\") || dir_str.starts_with("//") {
            return false;
        }
        if !has_no_reparse_points_in_path(dir) {
            return false;
        }

        let mut checked_any_non_root = false;
        let mut checked_root = false;
        for anc in dir.ancestors() {
            if anc.as_os_str().is_empty() {
                continue;
            }
            let is_root = anc.parent().is_none();
            if is_root {
                checked_root = true;
            } else {
                checked_any_non_root = true;
            }

            let anc_w = path_to_wide(anc);
            let mut owner_sid: *mut core::ffi::c_void = ptr::null_mut();
            let mut dacl: *mut core::ffi::c_void = ptr::null_mut();
            let mut sd: *mut core::ffi::c_void = ptr::null_mut();
            let rc = unsafe {
                GetNamedSecurityInfoW(
                    anc_w.as_ptr(),
                    SE_FILE_OBJECT,
                    OWNER_AND_DACL_SECURITY_INFORMATION,
                    &mut owner_sid,
                    ptr::null_mut(),
                    &mut dacl,
                    ptr::null_mut(),
                    &mut sd,
                )
            };
            let _sd_guard = LocalFreeGuard(sd);
            if rc != 0 || owner_sid.is_null() || dacl.is_null() {
                return false;
            }
            if !is_trusted_admin_sid(owner_sid, false) {
                return false;
            }

            let mut info = AclSizeInformation {
                ace_count: 0,
                acl_bytes_in_use: 0,
                acl_bytes_free: 0,
            };
            let ok_info = unsafe {
                GetAclInformation(
                    dacl,
                    (&mut info as *mut AclSizeInformation) as *mut core::ffi::c_void,
                    std::mem::size_of::<AclSizeInformation>() as DWORD,
                    ACL_SIZE_INFORMATION_CLASS,
                )
            };
            if ok_info == 0 {
                return false;
            }

            for idx in 0..info.ace_count {
                let mut ace_ptr: *mut core::ffi::c_void = ptr::null_mut();
                let ok_ace = unsafe { GetAce(dacl, idx, &mut ace_ptr) };
                if ok_ace == 0 || ace_ptr.is_null() {
                    return false;
                }
                let hdr = unsafe { &*(ace_ptr as *const AccessAllowedAceHeader) };
                if matches!(
                    hdr.ace_type,
                    ACCESS_ALLOWED_OBJECT_ACE_TYPE
                        | ACCESS_ALLOWED_CALLBACK_ACE_TYPE
                        | ACCESS_ALLOWED_CALLBACK_OBJECT_ACE_TYPE
                ) {
                    return false;
                }
                if hdr.ace_type != ACCESS_ALLOWED_ACE_TYPE {
                    continue;
                }
                let is_inherit_only = (hdr.ace_flags & INHERIT_ONLY_ACE) != 0;
                if is_root {
                    // On the volume root (e.g. C:\), ignore INHERIT_ONLY ACEs (which do not apply
                    // to the root itself) and reject any non-admin SID with FILE_DELETE_CHILD,
                    // DELETE, WRITE_DAC, WRITE_OWNER, GENERIC_WRITE/ALL, etc.
                    if is_inherit_only || !super::is_root_rename_or_acl_mask(hdr.mask) {
                        continue;
                    }
                    let ace_sid = unsafe { (ace_ptr as *mut u8).add(8) as *mut core::ffi::c_void };
                    if !is_trusted_admin_sid(ace_sid, false) {
                        return false;
                    }
                } else {
                    if !super::is_write_access_mask(hdr.mask) {
                        continue;
                    }
                    let ace_sid = unsafe { (ace_ptr as *mut u8).add(8) as *mut core::ffi::c_void };
                    if !is_trusted_admin_sid(ace_sid, is_inherit_only) {
                        return false;
                    }
                }
            }
        }

        checked_any_non_root && checked_root
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum EntryState {
        Absent,
        PresentRegular,
        PresentReparse,
        Error,
    }

    /// Inspects the directory entry itself via `GetFileAttributesW` (never follows symlinks!).
    /// Distinguishes confirmed absence (`ERROR_FILE_NOT_FOUND` / `ERROR_PATH_NOT_FOUND`), regular
    /// non-directory/non-reparse files, reparse points (including dangling symlinks), and
    /// directories / transient errors (`STATUS_DELETE_PENDING`, `ERROR_ACCESS_DENIED`, etc.).
    fn probe_dir_entry(path: &std::path::Path) -> EntryState {
        const INVALID_FILE_ATTRIBUTES: DWORD = 0xFFFF_FFFF;
        const FILE_ATTRIBUTE_DIRECTORY: DWORD = 0x0010;
        const FILE_ATTRIBUTE_REPARSE_POINT: DWORD = 0x0400;

        // Bind path_w to a local so HeapFree cannot run before GetLastError() reads the error code.
        let path_w = path_to_wide(path);
        let attr = unsafe { GetFileAttributesW(path_w.as_ptr()) };
        if attr == INVALID_FILE_ATTRIBUTES {
            let err = unsafe { GetLastError() };
            if err == (ERROR_FILE_NOT_FOUND as DWORD) || err == ERROR_PATH_NOT_FOUND {
                EntryState::Absent
            } else {
                EntryState::Error
            }
        } else if (attr & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            EntryState::PresentReparse
        } else if (attr & FILE_ATTRIBUTE_DIRECTORY) != 0 {
            EntryState::Error
        } else {
            EntryState::PresentRegular
        }
    }

    fn move_file_replace(src: &std::path::Path, dst: &std::path::Path) -> bool {
        const INVALID_FILE_ATTRIBUTES: DWORD = 0xFFFF_FFFF;
        const FILE_ATTRIBUTE_DIRECTORY: DWORD = 0x0010;
        const FILE_ATTRIBUTE_REPARSE_POINT: DWORD = 0x0400;
        const FILE_ATTRIBUTE_NORMAL: DWORD = 0x80;
        // MOVEFILE_REPLACE_EXISTING (0x1) | MOVEFILE_WRITE_THROUGH (0x8) = 0x9 (matches NSIS)
        const MOVEFILE_REPLACE_WRITE_THROUGH: DWORD = 0x9;

        // Never move a reparse point, directory, or inaccessible source into a live binary slot.
        if probe_dir_entry(src) != EntryState::PresentRegular {
            return false;
        }
        let src_w = path_to_wide(src);
        let dst_w = path_to_wide(dst);
        let dst_attr = unsafe { GetFileAttributesW(dst_w.as_ptr()) };
        if dst_attr != INVALID_FILE_ATTRIBUTES {
            if (dst_attr & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) != 0 {
                return false;
            }
            unsafe {
                SetFileAttributesW(dst_w.as_ptr(), FILE_ATTRIBUTE_NORMAL);
            }
        }
        unsafe { MoveFileExW(src_w.as_ptr(), dst_w.as_ptr(), MOVEFILE_REPLACE_WRITE_THROUGH) != 0 }
    }

    /// Matches NSIS `Desk2DIsAbsoluteDriveDir`: requires an absolute non-root local drive path
    /// (`X:\...`) on `DRIVE_REMOVABLE (2)`, `DRIVE_FIXED (3)`, or `DRIVE_RAMDISK (6)` (rejecting
    /// UNC paths, device namespaces, relative paths, bare drives, and mapped network drives).
    fn is_local_drive_dir(cleaned: &str) -> bool {
        const DRIVE_REMOVABLE: DWORD = 2;
        const DRIVE_FIXED: DWORD = 3;
        const DRIVE_RAMDISK: DWORD = 6;

        let b = cleaned.as_bytes();
        if b.len() < 4 || !b[0].is_ascii_alphabetic() || b[1] != b':' || b[2] != b'\\' {
            return false;
        }
        let root_w = to_wide(&cleaned[..3]);
        matches!(
            unsafe { GetDriveTypeW(root_w.as_ptr()) },
            DRIVE_REMOVABLE | DRIVE_FIXED | DRIVE_RAMDISK
        )
    }

    fn same_ntfs_dir(a: &std::path::Path, b: &std::path::Path) -> bool {
        match (get_file_id_128(a), get_file_id_128(b)) {
            (Ok(Some(id_a)), Ok(Some(id_b))) => id_a == id_b,
            _ => false,
        }
    }

    fn verify_wal_hive_owns_dir(dir: &std::path::Path, hive: super::WalHive) -> bool {
        const DESK2D_UNINST_KEY: &str =
            "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Desk2D";
        #[cfg(target_arch = "x86")]
        let view_flag = KEY_WOW64_32KEY;
        #[cfg(not(target_arch = "x86"))]
        let view_flag = KEY_WOW64_64KEY;
        let root = match hive {
            super::WalHive::Hklm => HKEY_LOCAL_MACHINE,
            super::WalHive::Hkcu => HKEY_CURRENT_USER,
        };
        let Some(loc) = reg_read_string_with_sam(
            root,
            DESK2D_UNINST_KEY,
            Some("InstallLocation"),
            KEY_READ | view_flag,
        ) else {
            return false;
        };
        let Some(clean_loc) = super::clean_win_dir_preserve_case(&loc) else {
            return false;
        };
        if !is_local_drive_dir(&clean_loc) {
            return false;
        }
        same_ntfs_dir(std::path::Path::new(&clean_loc), dir)
    }

    fn reconcile_display_version_for_dir(
        dir: &std::path::Path,
        running_ver: &str,
        required_flush_hive: Option<super::WalHive>,
    ) -> bool {
        const DESK2D_UNINST_KEY: &str =
            "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Desk2D";
        #[cfg(target_arch = "x86")]
        let view_flag = KEY_WOW64_32KEY;
        #[cfg(not(target_arch = "x86"))]
        let view_flag = KEY_WOW64_64KEY;

        let sam_read = KEY_READ | view_flag;
        // Include KEY_QUERY_VALUE (0x0001) alongside KEY_SET_VALUE (0x0002) to satisfy the
        // documented Win32 RegFlushKey access-right contract.
        let sam_write_flush = KEY_QUERY_VALUE | KEY_SET_VALUE | view_flag;

        // When a WAL record names its owning hive (HKLM or HKCU), positively identify and flush
        // THAT EXACT hive + arch view by 128-bit NTFS/ReFS directory identity (immune to NTFS
        // per-directory case sensitivity, never returning true on zero matches or a sibling hive).
        if let Some(hive) = required_flush_hive {
            let root = match hive {
                super::WalHive::Hklm => HKEY_LOCAL_MACHINE,
                super::WalHive::Hkcu => HKEY_CURRENT_USER,
            };
            let Some(loc) = reg_read_string_with_sam(
                root,
                DESK2D_UNINST_KEY,
                Some("InstallLocation"),
                sam_read,
            ) else {
                return false;
            };
            let Some(clean_loc) = super::clean_win_dir_preserve_case(&loc) else {
                return false;
            };
            if !is_local_drive_dir(&clean_loc)
                || !same_ntfs_dir(std::path::Path::new(&clean_loc), dir)
            {
                return false;
            }
            let current_reg = reg_read_string_with_sam(
                root,
                DESK2D_UNINST_KEY,
                Some("DisplayVersion"),
                sam_read,
            );
            let already_matches = current_reg.as_deref() == Some(running_ver);
            let sub_w = to_wide(DESK2D_UNINST_KEY);
            let mut hkey: HKEY = 0;
            let rc = unsafe { RegOpenKeyExW(root, sub_w.as_ptr(), 0, sam_write_flush, &mut hkey) };
            if rc != ERROR_SUCCESS {
                return false;
            }
            let rc_set = if already_matches {
                ERROR_SUCCESS
            } else {
                let val_name_w = to_wide("DisplayVersion");
                let val_data_w = to_wide(running_ver);
                unsafe {
                    RegSetValueExW(
                        hkey,
                        val_name_w.as_ptr(),
                        0,
                        REG_SZ,
                        val_data_w.as_ptr() as *const u8,
                        (val_data_w.len() * 2) as DWORD,
                    )
                }
            };
            let rc_flush = if rc_set == ERROR_SUCCESS {
                unsafe { RegFlushKey(hkey) }
            } else {
                rc_set
            };
            unsafe {
                RegCloseKey(hkey);
            }
            return rc_set == ERROR_SUCCESS && rc_flush == ERROR_SUCCESS;
        }

        // Require a positive 128-bit NTFS/ReFS directory identity match even on no-WAL self-heal
        // (never fall back to case-folded path strings that can collide on NTFS case-sensitive dirs).
        let Some(target_id) = get_file_id_128(dir).ok().flatten() else {
            return true;
        };

        let mut all_ok = true;
        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            let Some(loc) = reg_read_string_with_sam(
                root,
                DESK2D_UNINST_KEY,
                Some("InstallLocation"),
                sam_read,
            ) else {
                continue;
            };
            let dir_matches = super::clean_win_dir_preserve_case(&loc)
                .filter(|c| is_local_drive_dir(c))
                .and_then(|c| get_file_id_128(std::path::Path::new(&c)).ok().flatten())
                .map(|loc_id| loc_id == target_id)
                .unwrap_or(false);
            if !dir_matches {
                continue;
            }
            let current_reg = reg_read_string_with_sam(
                root,
                DESK2D_UNINST_KEY,
                Some("DisplayVersion"),
                sam_read,
            );
            if current_reg.as_deref() == Some(running_ver) {
                continue;
            }
            let sub_w = to_wide(DESK2D_UNINST_KEY);
            let mut hkey: HKEY = 0;
            let rc = unsafe { RegOpenKeyExW(root, sub_w.as_ptr(), 0, sam_write_flush, &mut hkey) };
            if rc != ERROR_SUCCESS {
                all_ok = false;
                continue;
            }
            let val_name_w = to_wide("DisplayVersion");
            let val_data_w = to_wide(running_ver);
            let rc_set = unsafe {
                RegSetValueExW(
                    hkey,
                    val_name_w.as_ptr(),
                    0,
                    REG_SZ,
                    val_data_w.as_ptr() as *const u8,
                    (val_data_w.len() * 2) as DWORD,
                )
            };
            let rc_flush = if rc_set == ERROR_SUCCESS {
                unsafe { RegFlushKey(hkey) }
            } else {
                rc_set
            };
            unsafe {
                RegCloseKey(hkey);
            }
            if rc_set != ERROR_SUCCESS || rc_flush != ERROR_SUCCESS {
                all_ok = false;
            }
        }
        all_ok
    }

    fn clear_readonly_if_not_reparse(path: &std::path::Path) {
        const INVALID_FILE_ATTRIBUTES: DWORD = 0xFFFF_FFFF;
        const FILE_ATTRIBUTE_REPARSE_POINT: DWORD = 0x0400;
        const FILE_ATTRIBUTE_NORMAL: DWORD = 0x80;

        let path_w = path_to_wide(path);
        let attr = unsafe { GetFileAttributesW(path_w.as_ptr()) };
        if attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_REPARSE_POINT) == 0 {
            unsafe {
                SetFileAttributesW(path_w.as_ptr(), FILE_ATTRIBUTE_NORMAL);
            }
        }
    }

    /// Reads the canonical 128-bit NTFS/ReFS Volume Serial + File ID
    /// (`"XXXXXXXX:XXXXXXXX:XXXXXXXX:XXXXXXXX:XXXXXXXX:XXXXXXXX"`, 53 chars) via
    /// `GetFileInformationByHandleEx(FileIdInfo = 18)` for BOTH regular files and directories,
    /// matching NSIS `Desk2DGetFileId`.
    /// Fails closed (`Err(())`) on filesystems without stable 128-bit FileIdInfo (such as
    /// FAT32/exFAT, whose directory-offset file IDs mutate on rename) and distinguishes confirmed
    /// absence (`Ok(None)` on error 2/3) from other open/query errors (`Err(())`).
    fn get_file_id_128(path: &std::path::Path) -> Result<Option<String>, ()> {
        const FILE_READ_ATTRIBUTES: DWORD = 0x0080;
        const FILE_SHARE_ALL: DWORD = 7;
        const OPEN_EXISTING: DWORD = 3;
        // FILE_FLAG_BACKUP_SEMANTICS (0x0200_0000) | FILE_FLAG_OPEN_REPARSE_POINT (0x0020_0000)
        // works identically on regular files AND NTFS/ReFS directories without admin privileges.
        const FILE_FLAG_BACKUP_AND_OPEN_REPARSE: DWORD = 0x0220_0000;
        const INVALID_HANDLE_VALUE: isize = -1;
        const FILE_ID_INFO_CLASS: DWORD = 18;

        // 8-byte aligned to satisfy FILE_ID_INFO's leading ULONGLONG alignment requirement.
        #[repr(C, align(8))]
        struct FileIdInfoRaw {
            words: [u32; 6],
        }

        let path_w = path_to_wide(path);
        let h = unsafe {
            CreateFileW(
                path_w.as_ptr(),
                FILE_READ_ATTRIBUTES,
                FILE_SHARE_ALL,
                ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_AND_OPEN_REPARSE,
                0,
            )
        };
        if h == INVALID_HANDLE_VALUE || h == 0 {
            let err = unsafe { GetLastError() };
            return if err == (ERROR_FILE_NOT_FOUND as DWORD) || err == ERROR_PATH_NOT_FOUND {
                Ok(None)
            } else {
                Err(())
            };
        }
        // Explicitly allowlist NTFS and ReFS via GetVolumeInformationByHandleW on the opened handle
        // so FAT32/exFAT drivers (whose directory-offset file IDs mutate on rename) always fail closed.
        let mut fs_buf = [0u16; 32];
        let ok_fs = unsafe {
            GetVolumeInformationByHandleW(
                h,
                ptr::null_mut(),
                0,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                fs_buf.as_mut_ptr(),
                fs_buf.len() as DWORD,
            )
        };
        if ok_fs == 0 {
            unsafe {
                CloseHandle(h);
            }
            return Err(());
        }
        let fs_len = fs_buf.iter().position(|&c| c == 0).unwrap_or(fs_buf.len());
        let fs_name = String::from_utf16_lossy(&fs_buf[..fs_len]);
        if !fs_name.eq_ignore_ascii_case("NTFS") && !fs_name.eq_ignore_ascii_case("ReFS") {
            unsafe {
                CloseHandle(h);
            }
            return Err(());
        }

        let mut raw = FileIdInfoRaw { words: [0u32; 6] };
        let ok = unsafe {
            GetFileInformationByHandleEx(
                h,
                FILE_ID_INFO_CLASS,
                (&mut raw as *mut FileIdInfoRaw) as *mut core::ffi::c_void,
                std::mem::size_of::<FileIdInfoRaw>() as DWORD,
            )
        };
        unsafe {
            CloseHandle(h);
        }
        if ok == 0 {
            return Err(());
        }
        Ok(Some(format!(
            "{:08X}:{:08X}:{:08X}:{:08X}:{:08X}:{:08X}",
            raw.words[0], raw.words[1], raw.words[2], raw.words[3], raw.words[4], raw.words[5]
        )))
    }

    /// Computes the 64-char uppercase hex SHA-256 content digest of a non-empty regular file via
    /// Windows CNG (`bcrypt.dll`, zero external crates) AND returns the open `File` handle pinned
    /// with `FILE_SHARE_READ` (`1`, denying concurrent write, truncate, delete, and rename!),
    /// matching NSIS `Desk2DHashAndPinFileSha256`.
    /// Post-open verifies `meta.is_file()`, `meta.len() > 0`, and `GetFileInformationByHandle`
    /// `(dwFileAttributes & 0x0410) == 0` directly on the pinned handle (zero TOCTOU).
    /// Distinguishes confirmed absence / 0-byte files (`Ok(None)`) from reparse/dir/I/O errors (`Err(())`).
    pub(crate) fn sha256_and_pin_file_hex(
        path: &std::path::Path,
    ) -> Result<Option<(std::fs::File, String)>, ()> {
        use std::io::Read;
        use std::os::windows::fs::OpenOptionsExt;
        use std::os::windows::io::AsRawHandle;
        // FILE_FLAG_SEQUENTIAL_SCAN (0x0800_0000) | FILE_FLAG_OPEN_REPARSE_POINT (0x0020_0000)
        const OPEN_FLAGS: u32 = 0x0820_0000;
        const FILE_SHARE_READ: u32 = 1;
        const FILE_ATTR_REPARSE_OR_DIR: DWORD = 0x0410;

        #[repr(C)]
        struct ByHandleFileInformation {
            dw_file_attributes: DWORD,
            _rest: [DWORD; 12],
        }

        struct BcryptAlgGuard(isize);
        impl Drop for BcryptAlgGuard {
            fn drop(&mut self) {
                if self.0 != 0 {
                    unsafe {
                        BCryptCloseAlgorithmProvider(self.0, 0);
                    }
                }
            }
        }
        struct BcryptHashGuard(isize);
        impl Drop for BcryptHashGuard {
            fn drop(&mut self) {
                if self.0 != 0 {
                    unsafe {
                        BCryptDestroyHash(self.0);
                    }
                }
            }
        }

        match probe_dir_entry(path) {
            EntryState::Absent => return Ok(None),
            EntryState::PresentRegular => {}
            EntryState::PresentReparse | EntryState::Error => return Err(()),
        }

        let mut file = match std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(OPEN_FLAGS)
            .open(path)
        {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(()),
        };
        let mut info = ByHandleFileInformation {
            dw_file_attributes: 0,
            _rest: [0; 12],
        };
        let ok_info = unsafe {
            GetFileInformationByHandle(
                file.as_raw_handle() as isize,
                (&mut info as *mut ByHandleFileInformation) as *mut core::ffi::c_void,
            )
        };
        if ok_info == 0 || (info.dw_file_attributes & FILE_ATTR_REPARSE_OR_DIR) != 0 {
            return Err(());
        }
        let meta = file.metadata().map_err(|_| ())?;
        if !meta.is_file() || meta.len() == 0 {
            return Ok(None);
        }

        let alg_name = to_wide("SHA256");
        let mut h_alg: isize = 0;
        let rc_alg = unsafe {
            BCryptOpenAlgorithmProvider(&mut h_alg, alg_name.as_ptr(), ptr::null(), 0)
        };
        if rc_alg != 0 || h_alg == 0 {
            return Err(());
        }
        let _alg_guard = BcryptAlgGuard(h_alg);

        let mut h_hash: isize = 0;
        let rc_create = unsafe {
            BCryptCreateHash(h_alg, &mut h_hash, ptr::null_mut(), 0, ptr::null(), 0, 0)
        };
        if rc_create != 0 || h_hash == 0 {
            return Err(());
        }
        let _hash_guard = BcryptHashGuard(h_hash);

        let mut buf = vec![0u8; 65_536];
        let mut total_read: u64 = 0;
        loop {
            let n = file.read(&mut buf).map_err(|_| ())?;
            if n == 0 {
                break;
            }
            total_read = total_read.saturating_add(n as u64);
            let rc_data = unsafe { BCryptHashData(h_hash, buf.as_ptr(), n as DWORD, 0) };
            if rc_data != 0 {
                return Err(());
            }
        }
        if total_read == 0 {
            return Ok(None);
        }

        let mut digest = [0u8; 32];
        let rc_fin = unsafe { BCryptFinishHash(h_hash, digest.as_mut_ptr(), 32, 0) };
        if rc_fin != 0 {
            return Err(());
        }
        let mut hex = String::with_capacity(64);
        for b in digest {
            use std::fmt::Write;
            let _ = write!(&mut hex, "{b:02X}");
        }
        Ok(Some((file, hex)))
    }

    /// Best-effort startup recovery:
    /// - First verifies `dir` has zero reparse points along its path.
    /// - When no WAL/staging/backup directory entries exist (happy path), performs a fast unlocked
    ///   read-only `DisplayVersion` check (self-healing per-user installs if a prior power loss
    ///   dropped a lazy registry flush) without acquiring `desk2d.lck`.
    /// - When any recovery artifact entry is present, serializes via `desk2d.lck` (`share_mode(0)`;
    ///   for per-machine Program Files installs, non-elevated launches skip cleanly and elevated
    ///   NSIS `Desk2DReconcilePriorTxn` finishes recovery):
    ///   1. Inspects directory entries with non-symlink-following `probe_dir_entry` (`GetFileAttributesW`)
    ///      so dangling symlinks, reparse points, directories, and `STATUS_DELETE_PENDING` always
    ///      fail closed without mutating any file or `DisplayVersion`.
    ///   2. Reads at most 164 bytes from `desk2d.txn` with `FILE_FLAG_OPEN_REPARSE_POINT` (bounded
    ///      O(1) I/O; rejects reparse points, non-NotFound errors, embedded NULs, oversized >163 B
    ///      records, and any payload other than `"COMMITTED|<HKLM|HKCU>|<64-hex-main-sha256>|<64-hex-uninst-sha256>"`
    ///      or `"PENDING|<HKLM|HKCU>|<53-char-main-ID>|<prevSemVer>"`).
    ///   3. Positively verifies the WAL's owning hive + arch view has an absolute local `InstallLocation`
    ///      resolving to the exact same 128-bit NTFS/ReFS directory ID as `dir` BEFORE modifying any
    ///      file, backup, or registry entry!
    ///   4. Executes `decide_startup_recovery` (for `COMMITTED`, requires BOTH live `desk2d.exe`
    ///      AND live `uninstall.exe` non-empty regular files to match their recorded SHA-256 content
    ///      digests; for `PENDING`, `RestoreBoth` always defers to elevated NSIS without touching
    ///      `DisplayVersion`; `RestoreUninstOnly` restores verified regular `uninstall.exe.preupdate`).
    ///   5. Only after recovery succeeds, flushes (`RegFlushKey`) the owning Uninstall key, removes
    ///      stale files, confirms BOTH `.preupdate` backups are `EntryState::Absent`, and ONLY THEN
    ///      deletes `desk2d.txn`.
    pub fn reconcile_startup_recovery(dir: &std::path::Path, running_ver: &str) {
        use std::io::Read;
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_DELETE_ON_CLOSE (0x0400_0000) | FILE_FLAG_OPEN_REPARSE_POINT (0x0020_0000) |
        // FILE_ATTRIBUTE_HIDDEN (0x0000_0002)
        const LOCK_FLAGS: u32 = 0x0420_0002;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        const MAX_TXN_READ_BYTES: u64 = 164;

        if !has_no_reparse_points_in_path(dir) {
            return;
        }

        let lock_file = dir.join("desk2d.lck");
        let txn_file = dir.join("desk2d.txn");
        let txn_tmp = dir.join("desk2d.txn.d2dtmp");
        let uninst = dir.join("uninstall.exe");
        let uninst_pre = dir.join("uninstall.exe.preupdate");
        let uninst_pre_tmp = dir.join("uninstall.exe.preupdate.d2dtmp");
        let uninst_tmp = dir.join("uninstall.exe.d2dtmp");
        let main_exe = dir.join("desk2d.exe");
        let main_new = dir.join("desk2d.exe.new");
        let main_pre = dir.join("desk2d.exe.preupdate");
        let main_pre_tmp = dir.join("desk2d.exe.preupdate.d2dtmp");
        let main_tmp = dir.join("desk2d.exe.d2dtmp");
        let uninst_new = dir.join("uninstall.exe.new");

        let candidates = [
            &lock_file,
            &txn_file,
            &txn_tmp,
            &main_new,
            &main_tmp,
            &uninst_new,
            &uninst_tmp,
            &uninst_pre,
            &uninst_pre_tmp,
            &main_pre,
            &main_pre_tmp,
        ];
        let needs_cleanup = candidates
            .iter()
            .any(|p| probe_dir_entry(p) != EntryState::Absent);
        if !needs_cleanup {
            // Fast unlocked read-only DisplayVersion check on the happy path; writes + flushes
            // only if DisplayVersion drifted (e.g. lazy registry flush lost to power failure).
            let _ = reconcile_display_version_for_dir(dir, running_ver, None);
            return;
        }

        let Ok(_lock_guard) = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .share_mode(0)
            .custom_flags(LOCK_FLAGS)
            .open(&lock_file)
        else {
            return;
        };

        // Reject any reparse point, directory, or probe error on staging entries BEFORE mutating
        // DisplayVersion or any files so recovery fails closed uniformly across every entry.
        for staging in [
            &txn_tmp,
            &main_new,
            &main_tmp,
            &uninst_new,
            &uninst_tmp,
            &main_pre_tmp,
            &uninst_pre_tmp,
        ] {
            if matches!(
                probe_dir_entry(staging),
                EntryState::PresentReparse | EntryState::Error
            ) {
                return;
            }
        }

        // Inspect desk2d.txn without following symlinks; fail closed (without writing DisplayVersion!)
        // on any reparse point, directory, or read error.
        let txn_raw = match probe_dir_entry(&txn_file) {
            EntryState::Absent => None,
            EntryState::PresentRegular => {
                let Ok(f) = std::fs::OpenOptions::new()
                    .read(true)
                    .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                    .open(&txn_file)
                else {
                    return;
                };
                let mut buf = Vec::with_capacity(MAX_TXN_READ_BYTES as usize);
                if f.take(MAX_TXN_READ_BYTES).read_to_end(&mut buf).is_err() {
                    return;
                }
                Some(buf)
            }
            EntryState::PresentReparse | EntryState::Error => return,
        };
        let marker = super::parse_txn_marker_bytes(txn_raw.as_deref());

        // Positively confirm the WAL's owning hive + arch view resolves to the exact same 128-bit
        // NTFS/ReFS directory ID as `dir` BEFORE modifying ANY live binary, backup, or registry entry!
        if let Some(hive) = marker.hive() {
            if !verify_wal_hive_owns_dir(dir, hive) {
                return;
            }
        }

        if probe_dir_entry(&main_exe) != EntryState::PresentRegular {
            return;
        }
        let uninst_exists = match probe_dir_entry(&uninst) {
            EntryState::PresentRegular => true,
            EntryState::Absent => false,
            EntryState::PresentReparse | EntryState::Error => return,
        };
        let uninst_pre_exists = match probe_dir_entry(&uninst_pre) {
            EntryState::PresentRegular => true,
            EntryState::Absent => false,
            EntryState::PresentReparse | EntryState::Error => return,
        };
        let main_pre_exists = match probe_dir_entry(&main_pre) {
            EntryState::PresentRegular => true,
            EntryState::Absent => false,
            EntryState::PresentReparse | EntryState::Error => return,
        };

        let live_main_id = if matches!(marker, super::TxnMarker::Pending { .. }) {
            match get_file_id_128(&main_exe) {
                Ok(id_opt) => id_opt,
                Err(()) => return,
            }
        } else {
            None
        };
        // Pin BOTH verified live handles with FILE_SHARE_READ (denying write/truncate/delete/rename!)
        // and keep _pinned_main / _pinned_uninst alive through DisplayVersion flush, backup deletion,
        // and desk2d.txn deletion so no out-of-band writer can invalidate the verified binaries!
        let (_pinned_main, live_main_sha256, _pinned_uninst, live_uninst_sha256) =
            if matches!(marker, super::TxnMarker::Committed { .. }) {
                let Ok(main_res) = sha256_and_pin_file_hex(&main_exe) else {
                    return;
                };
                let (pin_m, sha_m) = match main_res {
                    Some((f, h)) => (Some(f), Some(h)),
                    None => (None, None),
                };
                let (pin_u, sha_u) = if uninst_exists {
                    match sha256_and_pin_file_hex(&uninst) {
                        Ok(Some((f, h))) => (Some(f), Some(h)),
                        Ok(None) => (None, None),
                        Err(()) => return,
                    }
                } else {
                    (None, None)
                };
                (pin_m, sha_m, pin_u, sha_u)
            } else {
                (None, None, None, None)
            };

        let restore_ok = match super::decide_startup_recovery(
            &marker,
            live_main_id.as_deref(),
            live_main_sha256.as_deref(),
            live_uninst_sha256.as_deref(),
            uninst_exists,
            uninst_pre_exists,
            main_pre_exists,
        ) {
            super::StartupRecoveryAction::AbortPreserveArtifacts
            | super::StartupRecoveryAction::RestoreBoth => {
                // Startup recovery executes from the running desk2d.exe image: never overwrite
                // desk2d.exe, mutate DisplayVersion, or clear backups on deferred/rejected recovery;
                // leave full two-binary rollback to elevated NSIS Desk2DReconcilePriorTxn.
                false
            }
            super::StartupRecoveryAction::RestoreUninstOnly => {
                move_file_replace(&uninst_pre, &uninst)
            }
            super::StartupRecoveryAction::CleanUpOnly => true,
        };
        if !restore_ok {
            return;
        }

        // Positively identify and flush the exact owning registry hive (HKLM or HKCU) recorded in
        // desk2d.txn BEFORE clearing the journal; never clear a WAL on zero hive matches.
        let ver_ok = reconcile_display_version_for_dir(dir, running_ver, marker.hive());
        if !ver_ok {
            return;
        }

        // Remove backups & transient staging files FIRST and confirm BOTH .preupdate backups are
        // genuinely EntryState::Absent (neither regular, reparse/dangling symlink, nor
        // STATUS_DELETE_PENDING) BEFORE removing desk2d.txn!
        for stale in [
            &txn_tmp,
            &main_new,
            &main_tmp,
            &uninst_new,
            &uninst_tmp,
            &main_pre,
            &main_pre_tmp,
            &uninst_pre,
            &uninst_pre_tmp,
        ] {
            match probe_dir_entry(stale) {
                EntryState::Absent => {}
                EntryState::PresentRegular => {
                    clear_readonly_if_not_reparse(stale);
                    let _ = std::fs::remove_file(stale);
                }
                EntryState::PresentReparse => {
                    let _ = std::fs::remove_file(stale);
                }
                EntryState::Error => {}
            }
        }
        if probe_dir_entry(&main_pre) == EntryState::Absent
            && probe_dir_entry(&uninst_pre) == EntryState::Absent
            && probe_dir_entry(&txn_file) == EntryState::PresentRegular
        {
            clear_readonly_if_not_reparse(&txn_file);
            let _ = std::fs::remove_file(&txn_file);
        }
    }

    /// Detects whether Tauri's passive NSIS MultiUser installer (`MULTIUSER_EXECUTIONLEVEL Highest`)
    /// would target a different install scope or directory than the currently running `desk2d.exe`.
    pub fn has_nsis_scope_mismatch() -> bool {
        resolve_verified_nsis_target_dir().is_none()
    }

    /// Detects whether a Desk2D WiX/MSI installation is registered under HKLM Uninstall
    /// (matching Tauri NSIS `reinstall.nsh`'s `FindWixInstall`) or an active Windows Installer
    /// session (`Global\_MSIExecute`) is running. When present, NSIS `/UPDATE` could invoke
    /// `msiexec` in `PageLeaveReinstall`, so we disable in-app NSIS upgrades and fall back
    /// cleanly to manual download.
    pub fn has_conflicting_wix_msi_install() -> bool {
        if is_windows_installer_active() {
            return true;
        }
        const UNINSTALL_ROOT: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
        const MAX_SCAN_KEYS: DWORD = 16_384;
        let root_w = to_wide(UNINSTALL_ROOT);

        for view_flag in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
            let sam = KEY_READ | view_flag;
            let mut hroot: HKEY = 0;
            let rc = unsafe { RegOpenKeyExW(HKEY_LOCAL_MACHINE, root_w.as_ptr(), 0, sam, &mut hroot) };
            if rc == ERROR_FILE_NOT_FOUND {
                continue;
            }
            if rc != ERROR_SUCCESS {
                // Fail closed if the HKLM Uninstall hive cannot be inspected.
                return true;
            }

            let mut found = false;
            let mut name_buf = [0u16; 512];
            for idx in 0..MAX_SCAN_KEYS {
                let mut name_len: DWORD = name_buf.len() as DWORD;
                let enum_rc = unsafe {
                    RegEnumKeyExW(
                        hroot,
                        idx,
                        name_buf.as_mut_ptr(),
                        &mut name_len,
                        ptr::null_mut(),
                        ptr::null_mut(),
                        ptr::null_mut(),
                        ptr::null_mut(),
                    )
                };
                if enum_rc == ERROR_NO_MORE_ITEMS {
                    break;
                }
                if enum_rc != ERROR_SUCCESS {
                    continue;
                }
                let sub_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
                let full_subkey = format!("{UNINSTALL_ROOT}\\{sub_name}");
                let display_name = reg_read_string_with_sam(
                    HKEY_LOCAL_MACHINE,
                    &full_subkey,
                    Some("DisplayName"),
                    sam,
                )
                .unwrap_or_default();
                if !display_name.trim().eq_ignore_ascii_case("Desk2D") {
                    continue;
                }
                let uninstall_str = reg_read_string_with_sam(
                    HKEY_LOCAL_MACHINE,
                    &full_subkey,
                    Some("UninstallString"),
                    sam,
                )
                .unwrap_or_default();
                if uninstall_str.to_ascii_lowercase().contains("msiexec") {
                    found = true;
                    break;
                }
            }
            unsafe {
                RegCloseKey(hroot);
            }
            if found {
                return true;
            }
        }
        is_windows_installer_active()
    }

    /// The `shell\open\command` of the browser the user chose for https links (Academy film windows, F-061).
    /// Windows 11 keeps the current choice in `UserChoiceLatest\ProgId`; older versions in `UserChoice`.
    pub fn default_https_open_command() -> Option<String> {
        const ASSOC: &str = "Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https";
        let prog_id = reg_read_string(HKEY_CURRENT_USER, &format!("{ASSOC}\\UserChoiceLatest\\ProgId"), Some("ProgId"))
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                reg_read_string(HKEY_CURRENT_USER, &format!("{ASSOC}\\UserChoice"), Some("ProgId"))
                    .filter(|s| !s.trim().is_empty())
            })?;
        let prog_id = prog_id.trim();
        if prog_id.contains('\\') || prog_id.len() > 128 {
            return None;
        }
        let cmd_key = format!("Software\\Classes\\{prog_id}\\shell\\open\\command");
        reg_read_string(HKEY_CURRENT_USER, &cmd_key, None)
            .filter(|s| !s.trim().is_empty())
            .or_else(|| reg_read_string(HKEY_LOCAL_MACHINE, &cmd_key, None).filter(|s| !s.trim().is_empty()))
    }

    pub fn open_external_url_shell(url: &str) -> bool {
        let open_w = to_wide("open");
        let url_w = to_wide(url);
        let rc = unsafe {
            ShellExecuteW(
                0,
                open_w.as_ptr(),
                url_w.as_ptr(),
                ptr::null(),
                ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        rc > 32
    }

    fn is_desk2d_handler(handler: &str, prog_id: &str, ext_no_dot: &str) -> bool {
        let trimmed = handler.trim();
        if trimmed.is_empty() {
            return false;
        }
        if trimmed.eq_ignore_ascii_case(prog_id) {
            return true;
        }
        let tauri_prog_id = format!("com.desk2d.app.{}", ext_no_dot);
        if trimmed.eq_ignore_ascii_case(&tauri_prog_id) {
            return true;
        }
        if trimmed.eq_ignore_ascii_case("Applications\\desk2d.exe") {
            return true;
        }
        // Also inspect the ProgID's open command in HKCU / HKLM so MSI/Explorer-generated ProgIDs match accurately.
        let cmd_subkey = format!("Software\\Classes\\{}\\shell\\open\\command", trimmed);
        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            if let Some(cmd) = reg_read_string(root, &cmd_subkey, None) {
                if cmd.to_ascii_lowercase().contains("desk2d.exe") {
                    return true;
                }
            }
        }
        false
    }

    fn read_installer_declined() -> bool {
        if let Some(v) = reg_read_string(
            HKEY_CURRENT_USER,
            "Software\\Desk2D",
            Some("InstallerDeclinedAssoc"),
        ) {
            return v.trim() == "1";
        }
        if let Some(v) = reg_read_string(
            HKEY_LOCAL_MACHINE,
            "Software\\Desk2D",
            Some("InstallerDeclinedAssoc"),
        ) {
            return v.trim() == "1";
        }
        false
    }

    pub fn get_status() -> FileAssociationStatus {
        let exe_path = std::env::current_exe()
            .ok()
            .map(|p| p.to_string_lossy().into_owned());
        let mut items = Vec::with_capacity(ASSOC_CATALOG.len());
        let install_kind = super::detect_desktop_bundle_kind().0;
        let packaged = install_kind == "msix";
        // MSIX: only extensions declared in the package manifest can ever be offered to Windows;
        // Desk2D.* ProgIDs seen through the package's virtual registry are invisible to Explorer.
        let package_family = if packaged {
            current_package_family_name()
        } else {
            None
        };
        let package_manifest = if packaged {
            read_own_package_manifest()
        } else {
            None
        };

        for spec in ASSOC_CATALOG {
            let ext_no_dot = spec.ext.trim_start_matches('.');
            let uc_latest_key = format!(
                "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\{}\\UserChoiceLatest\\ProgId",
                spec.ext
            );
            let uc_key = format!(
                "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\{}\\UserChoice",
                spec.ext
            );
            let ext_class_key = format!("Software\\Classes\\{}", spec.ext);
            let prog_cmd_key = format!("Software\\Classes\\{}\\shell\\open\\command", spec.prog_id);

            let uc_prog_id = reg_read_string(HKEY_CURRENT_USER, &uc_latest_key, Some("ProgId"))
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    reg_read_string(HKEY_CURRENT_USER, &uc_key, Some("ProgId"))
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or_default();

            let hkcu_prog_id =
                reg_read_string(HKEY_CURRENT_USER, &ext_class_key, None).unwrap_or_default();
            let hklm_prog_id =
                reg_read_string(HKEY_LOCAL_MACHINE, &ext_class_key, None).unwrap_or_default();

            let registered = reg_key_exists(HKEY_CURRENT_USER, &prog_cmd_key)
                || reg_key_exists(HKEY_LOCAL_MACHINE, &prog_cmd_key);

            if packaged {
                let available = match package_manifest.as_deref() {
                    Some(xml) => super::manifest_declares_file_type(xml, spec.ext),
                    // Manifest unreadable: trust the shipped template (declares all four types).
                    None => true,
                };
                // Ignore legacy Desk2D.* values: inside MSIX they live in the private package hive.
                let class_default = [hkcu_prog_id, hklm_prog_id]
                    .into_iter()
                    .find(|v| !v.trim().is_empty() && !v.trim().to_ascii_lowercase().starts_with("desk2d."))
                    .unwrap_or_default();
                let effective_handler = if !uc_prog_id.is_empty() {
                    uc_prog_id.clone()
                } else {
                    class_default
                };
                let is_ours = |prog: &str| -> bool {
                    match (appx_progid_aumid(prog), package_family.as_deref()) {
                        (Some(aumid), Some(pfn)) => super::aumid_belongs_to_package(&aumid, pfn),
                        (Some(aumid), None) => aumid
                            .split('!')
                            .next()
                            .map(|fam| fam.to_ascii_lowercase().starts_with("desk2d."))
                            .unwrap_or(false),
                        _ => false,
                    }
                };
                // Only claim "Opens in Desk2D" when Windows' recorded handler is provably ours. With no
                // recorded handler Windows may still show its "How do you want to open" picker, so the
                // type stays pending and the user confirms it once in Settings.
                let is_default =
                    available && !effective_handler.is_empty() && is_ours(&effective_handler);
                let current_handler_name = if is_default {
                    "Desk2D".to_string()
                } else {
                    handler_display_name(&effective_handler)
                };
                items.push(FileAssociationItem {
                    ext: spec.ext.to_string(),
                    prog_id: spec.prog_id.to_string(),
                    label: spec.label.to_string(),
                    description: spec.description.to_string(),
                    registered: available,
                    is_default,
                    current_handler: effective_handler,
                    // Store builds always need the user's confirmation in Windows Settings.
                    user_choice_locked: available && !is_default,
                    current_handler_name,
                    available,
                });
                continue;
            }

            let effective_handler = if !uc_prog_id.is_empty() {
                uc_prog_id.clone()
            } else if !hkcu_prog_id.is_empty() {
                hkcu_prog_id
            } else {
                hklm_prog_id
            };

            let is_default = is_desk2d_handler(&effective_handler, spec.prog_id, ext_no_dot);
            let user_choice_locked = !uc_prog_id.is_empty() && !is_default;
            let current_handler_name = if is_default {
                "Desk2D".to_string()
            } else {
                handler_display_name(&effective_handler)
            };

            items.push(FileAssociationItem {
                ext: spec.ext.to_string(),
                prog_id: spec.prog_id.to_string(),
                label: spec.label.to_string(),
                description: spec.description.to_string(),
                registered,
                is_default,
                current_handler: effective_handler,
                user_choice_locked,
                current_handler_name,
                available: true,
            });
        }

        let declined = read_installer_declined();

        FileAssociationStatus {
            supported: true,
            platform: "windows".to_string(),
            launcher_path: exe_path,
            items,
            locked_extensions: None,
            opened_windows_settings: None,
            installer_declined: if declined && !packaged { Some(true) } else { None },
            install_kind: Some(install_kind.to_string()),
            settings_only: if packaged { Some(true) } else { None },
            unavailable_extensions: None,
        }
    }

    pub fn set_associations(
        selected_exts: Vec<String>,
        open_windows_settings_on_lock: bool,
    ) -> FileAssociationStatus {
        let mut selected_set: HashSet<String> = HashSet::new();
        for raw in selected_exts {
            let trimmed = raw.trim().to_ascii_lowercase();
            if trimmed.is_empty() {
                continue;
            }
            let norm = if trimmed.starts_with('.') {
                trimmed
            } else {
                format!(".{}", trimmed)
            };
            if ASSOC_CATALOG.iter().any(|s| s.ext == norm) {
                selected_set.insert(norm);
            }
        }

        if super::detect_desktop_bundle_kind().0 == "msix" {
            // Microsoft Store (MSIX): HKCU\Software\Classes writes from inside the package are
            // virtualized and never reach Explorer, so Desk2D cannot register or select defaults
            // itself. File types come from the package manifest; the user confirms Desk2D in
            // Windows Settings -> Default apps (opened on Desk2D's own page via its AUMID).
            let mut status = get_status();
            let mut needs_settings: Vec<String> = Vec::new();
            let mut unavailable: Vec<String> = Vec::new();
            for it in &status.items {
                if !selected_set.contains(&it.ext) {
                    continue;
                }
                if !it.available {
                    unavailable.push(it.ext.clone());
                } else if !it.is_default {
                    needs_settings.push(it.ext.clone());
                }
            }
            let opened = if open_windows_settings_on_lock && !needs_settings.is_empty() {
                open_windows_default_apps(false)
            } else {
                false
            };
            status.locked_extensions = Some(needs_settings);
            status.unavailable_extensions = Some(unavailable);
            status.opened_windows_settings = Some(opened);
            return status;
        }

        // User explicitly acted on file associations in-app; override any installer-time decline flag (including HKLM).
        reg_write_string(
            HKEY_CURRENT_USER,
            "Software\\Desk2D",
            Some("InstallerDeclinedAssoc"),
            "0",
        );

        let exe_path = std::env::current_exe()
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        let open_command = format!("\"{}\" \"%1\"", exe_path);
        let icon_value = format!("\"{}\",0", exe_path);

        let cap_key = "Software\\Desk2D\\Capabilities";
        let cap_assoc_key = "Software\\Desk2D\\Capabilities\\FileAssociations";
        let prev_key = "Software\\Desk2D\\PreviousHandlers";
        let reg_apps_key = "Software\\RegisteredApplications";

        if !selected_set.is_empty() && !exe_path.is_empty() {
            reg_write_string(HKEY_CURRENT_USER, cap_key, Some("ApplicationName"), "Desk2D");
            reg_write_string(
                HKEY_CURRENT_USER,
                cap_key,
                Some("ApplicationDescription"),
                "Desk2D - Strictly 2D Open-Source CAD Studio (DWG, DXF, F2D, DWT)",
            );
            reg_write_string(
                HKEY_CURRENT_USER,
                cap_key,
                Some("ApplicationIcon"),
                &icon_value,
            );
            reg_write_string(HKEY_CURRENT_USER, reg_apps_key, Some("Desk2D"), cap_key);
        }

        for spec in ASSOC_CATALOG {
            let prog_key = format!("Software\\Classes\\{}", spec.prog_id);
            let ext_key = format!("Software\\Classes\\{}", spec.ext);
            let open_with_key = format!("{}\\OpenWithProgids", ext_key);
            let ext_no_dot = spec.ext.trim_start_matches('.');

            if selected_set.contains(spec.ext) && !exe_path.is_empty() {
                reg_write_string(HKEY_CURRENT_USER, &prog_key, None, spec.description);
                reg_write_string(
                    HKEY_CURRENT_USER,
                    &prog_key,
                    Some("FriendlyTypeName"),
                    spec.description,
                );
                reg_write_string(
                    HKEY_CURRENT_USER,
                    &format!("{}\\DefaultIcon", prog_key),
                    None,
                    &icon_value,
                );
                reg_write_string(
                    HKEY_CURRENT_USER,
                    &format!("{}\\shell\\open", prog_key),
                    None,
                    "Open with Desk2D",
                );
                reg_write_string(
                    HKEY_CURRENT_USER,
                    &format!("{}\\shell\\open", prog_key),
                    Some("Icon"),
                    &icon_value,
                );
                reg_write_string(
                    HKEY_CURRENT_USER,
                    &format!("{}\\shell\\open\\command", prog_key),
                    None,
                    &open_command,
                );

                reg_write_string(
                    HKEY_CURRENT_USER,
                    cap_assoc_key,
                    Some(spec.ext),
                    spec.prog_id,
                );

                // Backup previous HKCU default handler once so unchecking restores it cleanly.
                let already_backed_up =
                    reg_read_string(HKEY_CURRENT_USER, prev_key, Some(spec.ext)).is_some();
                if !already_backed_up {
                    let existing_hkcu =
                        reg_read_string(HKEY_CURRENT_USER, &ext_key, None).unwrap_or_default();
                    if !existing_hkcu.is_empty()
                        && !is_desk2d_handler(&existing_hkcu, spec.prog_id, ext_no_dot)
                    {
                        reg_write_string(
                            HKEY_CURRENT_USER,
                            prev_key,
                            Some(spec.ext),
                            &existing_hkcu,
                        );
                    } else if existing_hkcu.is_empty() {
                        reg_write_string(HKEY_CURRENT_USER, prev_key, Some(spec.ext), "__NONE__");
                    }
                }

                reg_write_string(HKEY_CURRENT_USER, &ext_key, None, spec.prog_id);
                reg_write_string(
                    HKEY_CURRENT_USER,
                    &ext_key,
                    Some("Content Type"),
                    spec.content_type,
                );
                reg_write_string(HKEY_CURRENT_USER, &open_with_key, Some(spec.prog_id), "");
            } else {
                // Unselected: if HKCU default currently points to Desk2D, cleanly restore previous handler.
                let existing_hkcu =
                    reg_read_string(HKEY_CURRENT_USER, &ext_key, None).unwrap_or_default();
                if is_desk2d_handler(&existing_hkcu, spec.prog_id, ext_no_dot) {
                    let backup = reg_read_string(HKEY_CURRENT_USER, prev_key, Some(spec.ext));
                    match backup {
                        Some(prev) if !prev.is_empty() && prev != "__NONE__" => {
                            reg_write_string(HKEY_CURRENT_USER, &ext_key, None, &prev);
                        }
                        _ => {
                            reg_delete_value(HKEY_CURRENT_USER, &ext_key, None);
                        }
                    }
                }
                reg_delete_value(HKEY_CURRENT_USER, cap_assoc_key, Some(spec.ext));
                reg_delete_value(HKEY_CURRENT_USER, &open_with_key, Some(spec.prog_id));
            }
        }

        notify_shell_assoc_changed();

        let mut status_after = get_status();
        let locked_selected: Vec<String> = status_after
            .items
            .iter()
            .filter(|it| selected_set.contains(&it.ext) && it.user_choice_locked)
            .map(|it| it.ext.clone())
            .collect();

        let opened_settings = if open_windows_settings_on_lock && !locked_selected.is_empty() {
            open_windows_default_apps(false)
        } else {
            false
        };

        status_after.locked_extensions = Some(locked_selected);
        status_after.opened_windows_settings = Some(opened_settings);
        status_after
    }
}

#[cfg(not(windows))]
mod win_assoc {
    use super::FileAssociationStatus;

    pub fn get_status() -> FileAssociationStatus {
        FileAssociationStatus {
            supported: false,
            platform: std::env::consts::OS.to_string(),
            launcher_path: None,
            items: Vec::new(),
            locked_extensions: None,
            opened_windows_settings: None,
            installer_declined: None,
            install_kind: None,
            settings_only: None,
            unavailable_extensions: None,
        }
    }

    pub fn set_associations(
        _selected_exts: Vec<String>,
        _open_windows_settings_on_lock: bool,
    ) -> FileAssociationStatus {
        get_status()
    }

    pub fn open_windows_default_apps(_generic: bool) -> bool {
        false
    }

    pub fn has_conflicting_wix_msi_install() -> bool {
        false
    }

    pub fn has_nsis_scope_mismatch() -> bool {
        false
    }

    #[allow(dead_code)]
    pub fn default_https_open_command() -> Option<String> {
        None
    }

    pub fn open_external_url_shell(url: &str) -> bool {
        #[cfg(target_os = "macos")]
        let cmd = "open";
        #[cfg(not(target_os = "macos"))]
        let cmd = "xdg-open";
        std::process::Command::new(cmd)
            .arg(url)
            .spawn()
            .is_ok()
    }
}

fn is_allowed_external_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 512 {
        return false;
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '\\' | '"' | '\'' | '`' | '<' | '>'))
    {
        return false;
    }
    // Exact Microsoft Store protocol deep link for Desk2D only (Store ID 9PDX50LBDZB5)
    if trimmed.eq_ignore_ascii_case("ms-windows-store://pdp/?productid=9PDX50LBDZB5") {
        return true;
    }
    let rest = match trimmed.strip_prefix("https://") {
        Some(r) if !r.is_empty() => r,
        _ => return false,
    };
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let path_and_more = &rest[authority_end..];
    if authority.is_empty() || authority.contains('@') || authority.contains(':') {
        return false;
    }
    if has_unsafe_url_path_tokens(path_and_more) {
        return false;
    }
    let host_lower = authority.to_ascii_lowercase();
    if matches!(
        host_lower.as_str(),
        "desk2d.com" | "www.desk2d.com" | "youtu.be" | "www.youtube.com" | "youtube.com"
    ) {
        return true;
    }
    if host_lower == "apps.microsoft.com" {
        let path_only = path_and_more
            .split(['?', '#'])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        if path_only == "/detail/9pdx50lbdzb5" {
            return true;
        }
    }
    if host_lower == "github.com"
        && (path_and_more == "/owskov/Desk2D/releases"
            || path_and_more.starts_with("/owskov/Desk2D/releases/"))
    {
        return true;
    }
    false
}

fn read_bounded_cad_file(path: &std::path::Path) -> Option<PendingOpenFile> {
    if !is_supported_cad_file(path) {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_OPEN_FILE_BYTES {
        return None;
    }
    let name = path.file_name().and_then(|n| n.to_str())?.to_string();
    if name.is_empty() {
        return None;
    }
    // Bounded single-handle read prevents TOCTOU growth past MAX_OPEN_FILE_BYTES
    let mut bytes = Vec::new();
    file.take(MAX_OPEN_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_OPEN_FILE_BYTES {
        return None;
    }
    Some(PendingOpenFile { name, bytes })
}

fn sanitize_export_filename(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.').trim();
    let bounded: String = trimmed.chars().take(180).collect();
    if bounded.is_empty() {
        "drawing.f2d".to_string()
    } else {
        bounded
    }
}

fn export_filter_for_filename(filename: &str) -> Option<(&'static str, &'static [&'static str])> {
    let ext = std::path::Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())?;
    match ext.as_str() {
        "f2d" => Some(("Desk2D Drawing", &["f2d"])),
        "dwt" => Some(("Desk2D Template", &["dwt"])),
        "dxf" => Some(("AutoCAD DXF", &["dxf"])),
        "dwg" => Some(("AutoCAD DWG", &["dwg"])),
        "pdf" => Some(("PDF Document", &["pdf"])),
        "svg" => Some(("SVG Vector Image", &["svg"])),
        "zip" => Some(("ZIP Archive", &["zip"])),
        "json" => Some(("JSON Data", &["json"])),
        "csv" => Some(("CSV Spreadsheet", &["csv"])),
        "html" | "htm" => Some(("HTML Document", &["html", "htm"])),
        "nc" | "gcode" => Some(("G-Code Toolpath", &["nc", "gcode"])),
        "lsp" => Some(("AutoLISP Script", &["lsp"])),
        "scr" => Some(("CAD Script", &["scr"])),
        "js" => Some(("JavaScript Macro", &["js"])),
        "png" => Some(("PNG Image", &["png"])),
        "ctb" => Some(("Color Plot Style", &["ctb"])),
        "stb" => Some(("Named Plot Style", &["stb"])),
        _ => None,
    }
}

fn b64_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn decode_base64_strict(input: &str, max_bytes: usize) -> Result<Vec<u8>, String> {
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if clean.is_empty() {
        return Ok(Vec::new());
    }
    if clean.len() % 4 != 0 {
        return Err("Invalid base64 payload length.".to_string());
    }
    let pad = if clean.ends_with(b"==") {
        2
    } else if clean.ends_with(b"=") {
        1
    } else {
        0
    };
    let expected_len = (clean.len() / 4) * 3 - pad;
    if expected_len > max_bytes {
        return Err(format!(
            "Export payload exceeds maximum size ({max_bytes} bytes)."
        ));
    }
    let mut out = Vec::with_capacity(expected_len);
    let chunks = clean.len() / 4;
    for (idx, quad) in clean.chunks_exact(4).enumerate() {
        let is_last = idx + 1 == chunks;
        let a = b64_val(quad[0]).ok_or_else(|| "Invalid base64 character.".to_string())?;
        let b = b64_val(quad[1]).ok_or_else(|| "Invalid base64 character.".to_string())?;
        if quad[2] == b'=' {
            if !is_last || quad[3] != b'=' {
                return Err("Invalid base64 padding.".to_string());
            }
            out.push((a << 2) | (b >> 4));
        } else {
            let c = b64_val(quad[2]).ok_or_else(|| "Invalid base64 character.".to_string())?;
            if quad[3] == b'=' {
                if !is_last {
                    return Err("Invalid base64 padding.".to_string());
                }
                out.push((a << 2) | (b >> 4));
                out.push((b << 4) | (c >> 2));
            } else {
                let d = b64_val(quad[3]).ok_or_else(|| "Invalid base64 character.".to_string())?;
                out.push((a << 2) | (b >> 4));
                out.push((b << 4) | (c >> 2));
                out.push((c << 6) | d);
            }
        }
    }
    Ok(out)
}

/// An export being written: a temporary file beside the destination (renamed over it on commit, so an
/// existing drawing is never left truncated), or the destination itself when the folder forbids
/// sibling temporary files and the destination does not exist yet.
struct SaveSink {
    file: std::fs::File,
    tmp: Option<PathBuf>,
    target: PathBuf,
    written: usize,
    hash: std::collections::hash_map::DefaultHasher,
    guard: Option<SaveTarget>,
    recovery: Option<(PathBuf,u64)>,
}

fn open_save_sink(target: &std::path::Path) -> Result<SaveSink, String> {
    use std::time::{SystemTime, UNIX_EPOCH};

    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "Invalid save destination directory.".to_string())?;

    #[cfg(unix)]
    let existing_perms = std::fs::metadata(target).ok().map(|m| m.permissions());

    let pid = std::process::id();
    let mut last_create_err: Option<std::io::Error> = None;

    for attempt in 0..16u32 {
        let seq = SAVE_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp_name = format!(".desk2d-save-{pid}-{seq}-{nanos:x}-{attempt}.tmp");
        let tmp_path = parent.join(tmp_name);

        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        if existing_perms.is_some() {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }

        match opts.open(&tmp_path) {
            Ok(file) => {
                #[cfg(unix)]
                if let Some(perms) = existing_perms {
                    if let Err(err) = file.set_permissions(perms) {
                        drop(file);
                        let _ = std::fs::remove_file(&tmp_path);
                        return Err(format!("Failed to preserve file permissions: {err}"));
                    }
                }
                return Ok(SaveSink {
                    file,
                    tmp: Some(tmp_path),
                    target: target.to_path_buf(),
                    written: 0,
                    hash: Default::default(),
                    guard: None,
                    recovery: None,
                });
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                last_create_err = Some(err);
                continue;
            }
            Err(err) => {
                last_create_err = Some(err);
                break;
            }
        }
    }

    // Only allow direct create_new write when the directory forbids sibling temp creation
    // AND the destination does not yet exist (never truncate an existing user drawing).
    if let Some(ref err) = last_create_err {
        if err.kind() == std::io::ErrorKind::PermissionDenied && !target.exists() {
            let file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(target)
                .map_err(|e| format!("Failed to create destination file: {e}"))?;
            return Ok(SaveSink {
                file,
                tmp: None,
                target: target.to_path_buf(),
                written: 0,
                hash: Default::default(),
                guard: None,
                recovery: None,
            });
        }
        return Err(format!("Failed to create temporary export file: {err}"));
    }

    Err("Failed to create unique temporary export file.".to_string())
}

fn write_save_sink(sink: &mut SaveSink, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    sink.file
        .write_all(bytes)
        .map_err(|e| format!("Failed to write export file: {e}"))?;
    sink.hash.write(bytes);
    sink.written += bytes.len();
    Ok(())
}

/// Remove whatever the unfinished export created; the destination's prior contents stay untouched.
fn abort_save_sink(sink: SaveSink) {
    let SaveSink { file, tmp, target, .. } = sink;
    drop(file);
    let _ = std::fs::remove_file(tmp.as_ref().unwrap_or(&target));
}

fn commit_save_sink(sink: SaveSink) -> Result<(), String> {
    if let Err(err) = sink.file.sync_all() {
        abort_save_sink(sink);
        return Err(format!("Failed to write export file: {err}"));
    }
    // Serialize the last revision check and replacement across windows.
    static COMMIT: Mutex<()> = Mutex::new(());
    let _commit = COMMIT.lock().unwrap_or_else(|e| e.into_inner());
    if let (Some(guard), Some(tmp)) = (&sink.guard, &sink.tmp) {
        let checked = (|| -> Result<(), String> {
            SaveTarget::written(tmp.clone(), sink.hash.finish()).verify()?;
            if let Some((dir, limit)) = &sink.recovery {
                if let Err(error) = history::protect(dir, guard, *limit) {
                    // A concurrent edit can also cause verification of the backup to fail.
                    guard.verify()?;
                    return Err(format!("Could not secure the previous version. Use Save As. {error}"));
                }
            }
            guard.verify()
        })();
        if let Err(err) = checked {
            abort_save_sink(sink);
            return Err(err);
        }
    }
    let SaveSink { file, tmp, target, .. } = sink;
    drop(file);
    if let Some(tmp_path) = tmp {
        if let Err(err) = std::fs::rename(&tmp_path, &target) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!(
                "Failed to replace destination file without losing prior contents: {err}"
            ));
        }
    }
    Ok(())
}

fn write_file_safe(target: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    let mut sink = open_save_sink(target)?;
    if let Err(err) = write_save_sink(&mut sink, bytes) {
        abort_save_sink(sink);
        return Err(err);
    }
    commit_save_sink(sink)
}

fn supported_paths(paths: impl IntoIterator<Item = PathBuf>) -> Vec<PathBuf> {
    paths
        .into_iter()
        .filter(|p| is_supported_cad_file(p) && p.is_file())
        .collect()
}

#[cfg(any(target_os = "macos", target_os = "ios", test))]
fn enqueue_opened_urls(state: &PendingFilesState, urls: Vec<tauri::Url>) -> usize {
    enqueue_opened_cad_paths(
        state,
        urls.into_iter().filter_map(|u| u.to_file_path().ok()),
    )
}

#[cfg(any(target_os = "macos", target_os = "ios", test))]
fn enqueue_opened_cad_paths(
    state: &PendingFilesState,
    paths: impl IntoIterator<Item = PathBuf>,
) -> usize {
    let valid = supported_paths(paths);
    let count = valid.len();
    if count > 0 {
        if let Ok(mut guard) = state.0.lock() {
            guard.extend(valid);
        }
    }
    count
}

#[tauri::command]
async fn save_exported_file(
    app: AppHandle,
    window: WebviewWindow,
    filename: String,
    data_base64: String,
    origin_id: Option<String>,
    save_copy: Option<bool>,
    direct_key: Option<String>,
    remember_key: Option<String>,
    history_gib: Option<u64>,
    new_file_only: Option<bool>,
) -> Result<DesktopSaveFileResult, String> {
    let bytes = decode_base64_strict(&data_base64, MAX_EXPORT_FILE_BYTES)?;
    save_bytes_with_dialog(app, window, filename, &bytes, origin_id, save_copy, direct_key, remember_key, history_gib, new_file_only)
}

/// Streamed native saves of large drawings: `begin` asks for the destination, raw-binary chunks are
/// appended (so the page never holds the file as one extra copy), and `finish` commits or discards.
#[derive(Default)]
struct StreamedSavesState {
    next_token: AtomicU64,
    saves: Mutex<std::collections::HashMap<u64, StreamedSave>>,
}

/// One streamed save: the sink, the window whose page drives it, and the size the page announced.
struct StreamedSave {
    sink: SaveSink,
    window: String,
    expected_bytes: usize,
    /// The drawing whose next save dialog should start where this one is saved (not for copies/exports).
    remember_origin: Option<String>,
    remember_key: Option<String>,
}

impl StreamedSavesState {
    /// Discard unfinished saves (all, or those of one window) and their temporary files. A page that reloads
    /// or crashes mid-save can never finish its save; the destination keeps its previous contents. Runs when
    /// a page starts loading in that window, when the window is destroyed, on exit, and before a new save.
    fn abort_unfinished(&self, window: Option<&str>) {
        let Ok(mut saves) = self.saves.lock() else {
            return;
        };
        let stale: Vec<u64> = saves
            .iter()
            .filter(|(_, save)| window.map_or(true, |label| save.window == label))
            .map(|(token, _)| *token)
            .collect();
        for token in stale {
            if let Some(save) = saves.remove(&token) {
                abort_save_sink(save.sink);
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamedSaveBegin {
    pub cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
}

/// Asks for the destination. The dialog starts in the folder of the drawing the save came from (`origin_id`,
/// see save_origin.rs) when that is known.
fn pick_save_destination(
    app: &AppHandle,
    window: &WebviewWindow,
    safe_name: &str,
    origin_id: Option<&str>,
) -> Result<Option<PathBuf>, String> {
    #[cfg(desktop)]
    {
        let mut dialog = app
            .dialog()
            .file()
            .set_parent(window)
            .set_file_name(safe_name);
        let origins = app.state::<save_origin::SaveOrigins>();
        if let Some(dir) = origin_id.and_then(|id| origins.directory(id)) {
            dialog = dialog.set_directory(dir);
        }
        if let Some((label, exts)) = export_filter_for_filename(safe_name) {
            dialog = dialog.add_filter(label, exts);
        }
        let Some(picked) = dialog.blocking_save_file() else {
            return Ok(None);
        };
        picked
            .into_path()
            .map(Some)
            .map_err(|e| format!("Unsupported save destination: {e}"))
    }

    #[cfg(not(desktop))]
    {
        let _ = (app, window, safe_name, origin_id);
        Err("Native file save dialog is only available on desktop.".to_string())
    }
}

fn drawing_sink(app: &AppHandle, window: &WebviewWindow, name: &str, origin: Option<&str>,
    direct: Option<&str>, copy: Option<bool>, history_gib: Option<u64>, new_file_only: Option<bool>) -> Result<Option<SaveSink>, String> {
    let guard = if let Some(key) = direct.filter(|_| copy != Some(true)) {
        app.state::<SavedDrawings>().resolve(window.label(), key, name)?
    } else {
        // Only a picker suggestion is sanitized. For a repeat write compare the exact
        // basename the user picked, including a leading dot or a name over 180 characters.
        let suggestion = sanitize_export_filename(name);
        let Some(dest) = pick_save_destination(app, window, &suggestion, origin)? else { return Ok(None) };
        SaveTarget::capture(dest)?
    };
    if direct.is_some() && !guard.path.is_file() {
        return Err("The file changed outside Desk2D. Use Save As to save a separate copy.".into());
    }
    let recovery = if guard.exists() && history::is_drawing(&guard.path) {
        if copy == Some(true) || new_file_only == Some(true) {
            return Err("Choose a new file name for the copy. Existing drawings are protected.".into());
        }
        let dir = history::root(app)?;
        if guard.path.starts_with(&dir) {
            return Err("Save the drawing outside the recovery folder.".into());
        }
        Some((dir, history_gib.unwrap_or(4).clamp(1,20) << 30))
    } else { None };
    let mut sink = open_save_sink(&guard.path)?;
    sink.recovery = recovery;
    sink.guard = Some(guard);
    Ok(Some(sink))
}

#[tauri::command]
async fn begin_streamed_export_save(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, StreamedSavesState>,
    filename: String,
    total_bytes: usize,
    origin_id: Option<String>,
    save_copy: Option<bool>,
    direct_key: Option<String>,
    remember_key: Option<String>,
    history_gib: Option<u64>,
    new_file_only: Option<bool>,
) -> Result<StreamedSaveBegin, String> {
    let limit = streamed_save_limit(std::path::Path::new(&filename));
    if total_bytes > limit {
        return Err(format!(
            "Export payload exceeds maximum size ({limit} bytes)."
        ));
    }
    let Some(sink) = drawing_sink(&app, &window, &filename, origin_id.as_deref(), direct_key.as_deref(), save_copy, history_gib, new_file_only)? else {
        return Ok(StreamedSaveBegin {
            cancelled: true,
            token: None,
        });
    };
    if total_bytes > streamed_save_limit(&sink.target) {
        abort_save_sink(sink);
        return Err("For files above 1 GiB, choose a .dxf destination.".into());
    }
    // The page runs one native save at a time, so anything this window still has open was abandoned
    // (page reloaded or crashed mid-save): drop it before starting the new one.
    state.abort_unfinished(Some(window.label()));
    let token = state.next_token.fetch_add(1, Ordering::Relaxed) + 1;
    state
        .saves
        .lock()
        .map_err(|_| "Save state is unavailable.".to_string())?
        .insert(
            token,
            StreamedSave {
                sink,
                window: window.label().to_string(),
                expected_bytes: total_bytes,
                remember_key: remember_key.filter(|_| save_copy != Some(true)),
                remember_origin: origin_id.filter(|_| save_copy != Some(true)),
            },
        );
    Ok(StreamedSaveBegin {
        cancelled: false,
        token: Some(token.to_string()),
    })
}

fn streamed_save_token(request: &tauri::ipc::Request<'_>) -> Result<u64, String> {
    request
        .headers()
        .get(STREAMED_SAVE_TOKEN_HEADER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .ok_or_else(|| "Missing or invalid save token.".to_string())
}

#[tauri::command]
async fn append_streamed_export_save(
    state: State<'_, StreamedSavesState>,
    request: tauri::ipc::Request<'_>,
) -> Result<usize, String> {
    let token = streamed_save_token(&request)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected a raw binary save chunk.".to_string());
    };
    let mut saves = state
        .saves
        .lock()
        .map_err(|_| "Save state is unavailable.".to_string())?;
    let save = saves
        .get_mut(&token)
        .ok_or_else(|| "Unknown or finished save.".to_string())?;
    let sink = &mut save.sink;
    let result = if bytes.len() > save.expected_bytes.saturating_sub(sink.written) {
        Err("Export payload exceeds declared size.".into())
    } else {
        write_save_sink(sink, bytes)
    };
    match result {
        Ok(()) => Ok(sink.written),
        Err(err) => {
            if let Some(failed) = saves.remove(&token) {
                abort_save_sink(failed.sink);
            }
            Err(err)
        }
    }
}

#[tauri::command]
async fn finish_streamed_export_save(
    app: AppHandle,
    state: State<'_, StreamedSavesState>,
    token: String,
    commit: bool,
) -> Result<DesktopSaveFileResult, String> {
    let token = token
        .parse::<u64>()
        .map_err(|_| "Missing or invalid save token.".to_string())?;
    let save = state
        .saves
        .lock()
        .map_err(|_| "Save state is unavailable.".to_string())?
        .remove(&token)
        .ok_or_else(|| "Unknown or finished save.".to_string())?;
    let remember = save.remember_origin.clone();
    let binding = (save.window.clone(), save.remember_key.clone(), SaveTarget::written(save.sink.target.clone(), save.sink.hash.finish()));
    let result = finish_streamed_save(save, commit)?;
    if let (true, Some(path)) = (result.saved, result.path.as_deref()) {
        app.state::<SavedDrawings>().remember(&binding.0, binding.1, binding.2);
        remember_save_origin(&app, remember.as_deref(), None, std::path::Path::new(path));
    }
    Ok(result)
}

/// Commit (only when every announced byte arrived) or discard one streamed save.
fn finish_streamed_save(save: StreamedSave, commit: bool) -> Result<DesktopSaveFileResult, String> {
    let StreamedSave {
        sink,
        expected_bytes,
        ..
    } = save;
    if commit && sink.written != expected_bytes {
        // Never replace a drawing with a file shorter (or longer) than the one the page meant to write.
        let written = sink.written;
        abort_save_sink(sink);
        return Err(format!(
            "Export was incomplete ({written} of {expected_bytes} bytes); nothing was changed."
        ));
    }
    if !commit {
        abort_save_sink(sink);
        return Ok(DesktopSaveFileResult {
            saved: false,
            cancelled: false,
            path: None,
            bytes_written: 0,
        });
    }
    let path = sink.target.to_string_lossy().into_owned();
    let written = sink.written;
    commit_save_sink(sink)?;
    Ok(DesktopSaveFileResult {
        saved: true,
        cancelled: false,
        path: Some(path),
        bytes_written: written,
    })
}

/// After a save of a drawing (not a copy or export), its next save dialog starts where it was saved.
fn remember_save_origin(app: &AppHandle, origin_id: Option<&str>, save_copy: Option<bool>, dest: &std::path::Path) {
    if let Some(id) = origin_id.filter(|_| save_copy != Some(true)) {
        app.state::<save_origin::SaveOrigins>().remember(id, dest);
    }
}

fn save_bytes_with_dialog(
    app: AppHandle,
    window: WebviewWindow,
    filename: String,
    bytes: &[u8],
    origin_id: Option<String>,
    save_copy: Option<bool>,
    direct_key: Option<String>,
    remember_key: Option<String>,
    history_gib: Option<u64>,
    new_file_only: Option<bool>,
) -> Result<DesktopSaveFileResult, String> {
    let Some(sink) = drawing_sink(&app, &window, &filename, origin_id.as_deref(), direct_key.as_deref(), save_copy, history_gib, new_file_only)? else {
        return Ok(DesktopSaveFileResult {
            saved: false,
            cancelled: true,
            path: None,
            bytes_written: 0,
        });
    };
    let mut sink = sink;
    if let Err(err) = write_save_sink(&mut sink, bytes) {
        abort_save_sink(sink);
        return Err(err);
    }
    let dest = sink.target.clone();
    let saved = SaveTarget::written(dest.clone(), sink.hash.finish());
    commit_save_sink(sink)?;
    app.state::<SavedDrawings>().remember(window.label(), remember_key.filter(|_| save_copy != Some(true)), saved);
    remember_save_origin(&app, origin_id.as_deref(), save_copy, &dest);
    Ok(DesktopSaveFileResult {
        saved: true,
        cancelled: false,
        path: Some(dest.to_string_lossy().into_owned()),
        bytes_written: bytes.len(),
    })
}

/// Asks the webview to run a full garbage collection now. A closed huge drawing leaves gigabytes of
/// unreachable objects that V8 only collects once it runs short or after a long idle period; until
/// then the import memory guard sees a nearly full heap and would refuse to open the next large file.
/// No-op where the webview offers no such call (macOS / Linux WebKit have no JS heap guard either).
#[tauri::command]
fn collect_garbage(window: tauri::WebviewWindow) -> bool {
    #[cfg(windows)]
    {
        window
            .with_webview(|webview| unsafe {
                use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2CallDevToolsProtocolMethodCompletedHandler;
                use windows_core::PCWSTR;
                if let Ok(core) = webview.controller().CoreWebView2() {
                    let method: Vec<u16> = "HeapProfiler.collectGarbage\0".encode_utf16().collect();
                    let params: Vec<u16> = "{}\0".encode_utf16().collect();
                    let _ = core.CallDevToolsProtocolMethod(
                        PCWSTR(method.as_ptr()),
                        PCWSTR(params.as_ptr()),
                        None::<&ICoreWebView2CallDevToolsProtocolMethodCompletedHandler>,
                    );
                }
            })
            .is_ok()
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        false
    }
}

#[derive(Serialize)]
struct OpenedDrawing {
    #[serde(flatten)]
    entry: pending_dxf::Entry,
    origin_id: String,
}

#[tauri::command]
async fn take_pending_open_files(
    app: AppHandle,
    state: State<'_, PendingFilesState>,
    reads: State<'_, pending_dxf::Reads>,
) -> Result<Vec<OpenedDrawing>, String> {
    let paths = {
        let mut guard = match state.0.lock() {
            Ok(g) => g,
            Err(_) => return Err("File queue unavailable".into()),
        };
        std::mem::take(&mut *guard)
    };

    let reads = reads.inner().clone();
    tauri::async_runtime::spawn_blocking(move || paths.iter().map(|p| {
        use std::hash::{BuildHasher, RandomState};
        let origin_id = format!("{:016x}{:016x}", RandomState::new().hash_one(p), RandomState::new().hash_one(p));
        app.state::<save_origin::SaveOrigins>().remember(&origin_id, p);
        OpenedDrawing { origin_id, entry: reads.register(p) }
    }).collect())
        .await
        .map_err(|_| "Could not read the file queue".into())
}

#[tauri::command]
fn get_file_association_status() -> FileAssociationStatus {
    win_assoc::get_status()
}

#[tauri::command]
fn set_file_associations(
    extensions: Vec<String>,
    open_windows_settings_on_lock: Option<bool>,
) -> FileAssociationStatus {
    win_assoc::set_associations(extensions, open_windows_settings_on_lock.unwrap_or(true))
}

#[tauri::command]
fn open_windows_default_apps(generic: Option<bool>) -> bool {
    win_assoc::open_windows_default_apps(generic.unwrap_or(false))
}

#[tauri::command]
fn open_external_url(url: String) -> bool {
    let trimmed = url.trim();
    if !is_allowed_external_url(trimmed) {
        return false;
    }
    win_assoc::open_external_url_shell(trimmed)
}

/// Academy film in a separate browser window (F-061): `window`, `browser` (the usual default-browser open, for an
/// unknown browser) or `failed`. Only Desk2D film addresses are accepted; see video_window.rs.
#[tauri::command]
async fn open_video_window(url: String) -> String {
    tauri::async_runtime::spawn_blocking(move || video_window::open(&url).to_string())
        .await
        .unwrap_or_else(|_| "failed".to_string())
}

#[tauri::command]
fn get_updater_capabilities(state: State<'_, DesktopUpdaterState>) -> DesktopUpdaterCapabilities {
    let mut caps = state.capabilities.clone();
    caps.in_app_supported = state.effective_in_app_supported();
    let probe = probe_running_desk2d_instances();
    caps.running_instance_count = probe.total_count;
    caps.same_session_instance_count = probe.same_session_count;
    caps.other_session_instance_count = probe.other_session_count;
    caps.instance_probe_failed = probe.probe_failed;
    caps.other_instances_running = probe.blocks_in_app_install().is_some();
    caps
}

#[tauri::command]
fn get_running_instance_count() -> RunningInstanceProbe {
    probe_running_desk2d_instances()
}

#[tauri::command]
fn get_desktop_update_progress(state: State<'_, DesktopUpdaterState>) -> DesktopUpdateProgress {
    state
        .progress
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

#[tauri::command]
async fn check_desktop_update(
    app: AppHandle,
    state: State<'_, DesktopUpdaterState>,
) -> Result<DesktopUpdateCheckResult, String> {
    let probe = probe_running_desk2d_instances();
    let _op = UpdaterOpGuard::try_acquire(&state.op_in_flight)?;

    if !state.effective_in_app_supported() {
        #[cfg(desktop)]
        if let Ok(mut guard) = state.pending_update.lock() {
            *guard = None;
        }
        #[cfg(desktop)]
        if let Ok(mut bytes_guard) = state.downloaded_bytes.lock() {
            *bytes_guard = None;
        }
        #[cfg(all(desktop, windows))]
        if let Ok(mut target_guard) = state.pending_target_dir.lock() {
            *target_guard = None;
        }
        return Ok(DesktopUpdateCheckResult {
            available: false,
            current_version: state.capabilities.current_version.clone(),
            running_instance_count: probe.total_count,
            same_session_instance_count: probe.same_session_count,
            other_session_instance_count: probe.other_session_count,
            instance_probe_failed: probe.probe_failed,
            other_instances_running: probe.blocks_in_app_install().is_some(),
            version: None,
            date: None,
            body: None,
        });
    }

    #[cfg(desktop)]
    {
        #[cfg_attr(not(windows), allow(unused_mut))]
        let mut updater_builder = app
            .updater_builder()
            .timeout(Duration::from_secs(20));
        #[cfg(windows)]
        let verified_target = {
            let Some(target) = win_assoc::resolve_verified_nsis_target_dir() else {
                if let Ok(mut guard) = state.pending_update.lock() {
                    *guard = None;
                }
                if let Ok(mut bytes_guard) = state.downloaded_bytes.lock() {
                    *bytes_guard = None;
                }
                if let Ok(mut target_guard) = state.pending_target_dir.lock() {
                    *target_guard = None;
                }
                return Ok(DesktopUpdateCheckResult {
                    available: false,
                    current_version: state.capabilities.current_version.clone(),
                    running_instance_count: probe.total_count,
                    same_session_instance_count: probe.same_session_count,
                    other_session_instance_count: probe.other_session_count,
                    instance_probe_failed: probe.probe_failed,
                    other_instances_running: probe.blocks_in_app_install().is_some(),
                    version: None,
                    date: None,
                    body: None,
                });
            };
            updater_builder = updater_builder
                .installer_arg(format!("/DESK2D_TARGET=\"{target}\""));
            target
        };
        let updater = updater_builder
            .build()
            .map_err(|e| format!("Updater is not initialized: {e}"))?;
        let found = updater
            .check()
            .await
            .map_err(|e| format!("Could not check for updates: {e}"))?;

        if let Some(mut update) = found {
            if !is_allowed_update_download_url(update.download_url.as_str()) {
                return Err(format!(
                    "Refused update artifact from non-allowlisted URL: {}",
                    update.download_url
                ));
            }
            // Enforce an explicit 300s (5 min) download deadline on the returned Update object
            // (upstream update_from_release initializes Update.timeout = None; 300s covers ~30 MB on 1 Mbit/s links).
            update.timeout = Some(Duration::from_secs(300));
            let version = update.version.clone();
            let current_version = state.capabilities.current_version.clone();
            let date = update.date.map(|d| d.to_string());
            let body = update.body.clone();
            if let Ok(mut guard) = state.pending_update.lock() {
                *guard = Some(update);
            }
            #[cfg(windows)]
            if let Ok(mut target_guard) = state.pending_target_dir.lock() {
                *target_guard = Some(verified_target);
            }
            if let Ok(mut bytes_guard) = state.downloaded_bytes.lock() {
                if bytes_guard.as_ref().map(|(v, _)| v != &version).unwrap_or(false) {
                    *bytes_guard = None;
                }
            }
            return Ok(DesktopUpdateCheckResult {
                available: true,
                current_version,
                running_instance_count: probe.total_count,
                same_session_instance_count: probe.same_session_count,
                other_session_instance_count: probe.other_session_count,
                instance_probe_failed: probe.probe_failed,
                other_instances_running: probe.blocks_in_app_install().is_some(),
                version: Some(version),
                date,
                body,
            });
        }

        if let Ok(mut guard) = state.pending_update.lock() {
            *guard = None;
        }
        if let Ok(mut bytes_guard) = state.downloaded_bytes.lock() {
            *bytes_guard = None;
        }
        #[cfg(windows)]
        if let Ok(mut target_guard) = state.pending_target_dir.lock() {
            *target_guard = None;
        }
        return Ok(DesktopUpdateCheckResult {
            available: false,
            current_version: state.capabilities.current_version.clone(),
            running_instance_count: probe.total_count,
            same_session_instance_count: probe.same_session_count,
            other_session_instance_count: probe.other_session_count,
            instance_probe_failed: probe.probe_failed,
            other_instances_running: probe.blocks_in_app_install().is_some(),
            version: None,
            date: None,
            body: None,
        });
    }

    #[cfg(not(desktop))]
    {
        let _ = app;
        Ok(DesktopUpdateCheckResult {
            available: false,
            current_version: state.capabilities.current_version.clone(),
            running_instance_count: probe.total_count,
            same_session_instance_count: probe.same_session_count,
            other_session_instance_count: probe.other_session_count,
            instance_probe_failed: probe.probe_failed,
            other_instances_running: probe.blocks_in_app_install().is_some(),
            version: None,
            date: None,
            body: None,
        })
    }
}

#[tauri::command]
async fn download_desktop_update(
    app: AppHandle,
    state: State<'_, DesktopUpdaterState>,
    expected_version: Option<String>,
) -> Result<DesktopUpdateDownloadResult, String> {
    if !state.effective_in_app_supported() {
        return Err("In-app updater is not enabled for this build.".to_string());
    }

    let _op = UpdaterOpGuard::try_acquire(&state.op_in_flight)?;

    #[cfg(desktop)]
    {
        let _ = app;
        let update = state
            .pending_update
            .lock()
            .map_err(|_| "Updater state lock poisoned".to_string())?
            .take()
            .ok_or_else(|| "No checked update is pending. Please check for updates first.".to_string())?;

        if let Some(ref expected) = expected_version {
            let expected_clean = expected.trim().trim_start_matches(['v', 'V']);
            let actual_clean = update.version.trim().trim_start_matches(['v', 'V']);
            if !expected_clean.is_empty() && expected_clean != actual_clean {
                let err_msg = format!(
                    "Pending update version mismatch (expected {expected_clean}, found {actual_clean}). Please check for updates again."
                );
                if let Ok(mut guard) = state.pending_update.lock() {
                    *guard = Some(update);
                }
                return Err(err_msg);
            }
        }

        if !is_allowed_update_download_url(update.download_url.as_str()) {
            return Err(format!(
                "Refused update artifact from non-allowlisted URL: {}",
                update.download_url
            ));
        }

        let version = update.version.clone();
        if let Ok(mut p) = state.progress.lock() {
            *p = DesktopUpdateProgress {
                phase: "downloading".to_string(),
                downloaded: 0,
                total: None,
                version: Some(version.clone()),
                error: None,
            };
        }

        let progress_chunk = Arc::clone(&state.progress);
        let progress_done = Arc::clone(&state.progress);

        let download_res = update
            .download(
                move |chunk_length, content_length| {
                    if let Ok(mut p) = progress_chunk.lock() {
                        p.downloaded = p.downloaded.saturating_add(chunk_length as u64);
                        if content_length.is_some() {
                            p.total = content_length;
                        }
                    }
                },
                move || {
                    if let Ok(mut p) = progress_done.lock() {
                        p.phase = "downloaded".to_string();
                    }
                },
            )
            .await;

        match download_res {
            Ok(bytes) => {
                let len = bytes.len();
                if let Ok(mut bytes_guard) = state.downloaded_bytes.lock() {
                    *bytes_guard = Some((version.clone(), bytes));
                }
                if let Ok(mut guard) = state.pending_update.lock() {
                    *guard = Some(update);
                }
                if let Ok(mut p) = state.progress.lock() {
                    p.phase = "downloaded".to_string();
                    p.downloaded = len as u64;
                    if p.total.is_none() {
                        p.total = Some(len as u64);
                    }
                    p.error = None;
                }
                Ok(DesktopUpdateDownloadResult {
                    ok: true,
                    version,
                    bytes: len,
                })
            }
            Err(err) => {
                let msg = format!("Update download or signature verification failed: {err}");
                if let Ok(mut guard) = state.pending_update.lock() {
                    *guard = Some(update);
                }
                if let Ok(mut p) = state.progress.lock() {
                    p.phase = "error".to_string();
                    p.error = Some(msg.clone());
                }
                Err(msg)
            }
        }
    }

    #[cfg(not(desktop))]
    {
        let _ = (app, expected_version);
        Err("In-app updater is only available on desktop.".to_string())
    }
}

#[tauri::command]
async fn install_desktop_update(
    app: AppHandle,
    state: State<'_, DesktopUpdaterState>,
    expected_version: Option<String>,
) -> Result<(), String> {
    if !state.capabilities.configured || !state.capabilities.in_app_supported {
        return Err("In-app updater is not enabled for this build.".to_string());
    }

    if win_assoc::has_conflicting_wix_msi_install() {
        return Err("WIX_INSTALL_CONFLICT".to_string());
    }

    if win_assoc::has_nsis_scope_mismatch() {
        return Err("INSTALL_SCOPE_MISMATCH".to_string());
    }

    if let Some(block_code) = probe_running_desk2d_instances().blocks_in_app_install() {
        return Err(block_code.to_string());
    }

    let _op = UpdaterOpGuard::try_acquire(&state.op_in_flight)?;

    #[cfg(desktop)]
    {
        let update = state
            .pending_update
            .lock()
            .map_err(|_| "Updater state lock poisoned".to_string())?
            .take()
            .ok_or_else(|| "No checked update is pending. Please check for updates first.".to_string())?;

        if let Some(ref expected) = expected_version {
            let expected_clean = expected.trim().trim_start_matches(['v', 'V']);
            let actual_clean = update.version.trim().trim_start_matches(['v', 'V']);
            if !expected_clean.is_empty() && expected_clean != actual_clean {
                let err_msg = format!(
                    "Pending update version mismatch (expected {expected_clean}, found {actual_clean}). Please check for updates again."
                );
                if let Ok(mut guard) = state.pending_update.lock() {
                    *guard = Some(update);
                }
                return Err(err_msg);
            }
        }

        if !is_allowed_update_download_url(update.download_url.as_str()) {
            return Err(format!(
                "Refused update artifact from non-allowlisted URL: {}",
                update.download_url
            ));
        }

        let staged_bytes = state
            .downloaded_bytes
            .lock()
            .map_err(|_| "Updater state lock poisoned".to_string())?
            .take()
            .and_then(|(v, b)| if v == update.version { Some(b) } else { None });

        let version = update.version.clone();
        let bytes = match staged_bytes {
            Some(b) => b,
            None => {
                if let Ok(mut p) = state.progress.lock() {
                    *p = DesktopUpdateProgress {
                        phase: "downloading".to_string(),
                        downloaded: 0,
                        total: None,
                        version: Some(version.clone()),
                        error: None,
                    };
                }
                let progress_chunk = Arc::clone(&state.progress);
                let progress_done = Arc::clone(&state.progress);
                match update
                    .download(
                        move |chunk_length, content_length| {
                            if let Ok(mut p) = progress_chunk.lock() {
                                p.phase = "downloading".to_string();
                                p.downloaded = p.downloaded.saturating_add(chunk_length as u64);
                                if content_length.is_some() {
                                    p.total = content_length;
                                }
                            }
                        },
                        move || {
                            if let Ok(mut p) = progress_done.lock() {
                                p.phase = "installing".to_string();
                            }
                        },
                    )
                    .await
                {
                    Ok(b) => b,
                    Err(err) => {
                        let msg = format!("Update download failed: {err}");
                        if let Ok(mut guard) = state.pending_update.lock() {
                            *guard = Some(update);
                        }
                        if let Ok(mut p) = state.progress.lock() {
                            p.phase = "error".to_string();
                            p.error = Some(msg.clone());
                        }
                        return Err(msg);
                    }
                }
            }
        };

        // Re-check WiX conflict, NSIS scope parity, and running Desk2D instances RIGHT BEFORE update.install()
        // (fail-closed if an MSI install, scope change, or another Desk2D window/RDS session appeared during download).
        if win_assoc::has_conflicting_wix_msi_install() {
            if let Ok(mut bytes_guard) = state.downloaded_bytes.lock() {
                *bytes_guard = Some((version, bytes));
            }
            if let Ok(mut guard) = state.pending_update.lock() {
                *guard = Some(update);
            }
            return Err("WIX_INSTALL_CONFLICT".to_string());
        }
        let scope_mismatch_now = {
            #[cfg(windows)]
            {
                let current_target = win_assoc::resolve_verified_nsis_target_dir();
                let bound_target = state
                    .pending_target_dir
                    .lock()
                    .ok()
                    .and_then(|g| g.clone());
                match (current_target, bound_target) {
                    (Some(cur), Some(bound)) => !cur.eq_ignore_ascii_case(&bound),
                    _ => true,
                }
            }
            #[cfg(not(windows))]
            {
                win_assoc::has_nsis_scope_mismatch()
            }
        };
        if scope_mismatch_now {
            if let Ok(mut bytes_guard) = state.downloaded_bytes.lock() {
                *bytes_guard = Some((version, bytes));
            }
            if let Ok(mut guard) = state.pending_update.lock() {
                *guard = Some(update);
            }
            return Err("INSTALL_SCOPE_MISMATCH".to_string());
        }
        if let Some(block_code) = probe_running_desk2d_instances().blocks_in_app_install() {
            if let Ok(mut bytes_guard) = state.downloaded_bytes.lock() {
                *bytes_guard = Some((version, bytes));
            }
            if let Ok(mut guard) = state.pending_update.lock() {
                *guard = Some(update);
            }
            return Err(block_code.to_string());
        }

        if let Ok(mut p) = state.progress.lock() {
            p.phase = "installing".to_string();
            p.version = Some(version.clone());
            p.error = None;
        }

        if let Err(err) = update.install(&bytes) {
            let msg = format!("Update installation failed: {err}");
            // Preserve BOTH the update handle and verified bytes so retries do not re-download.
            if let Ok(mut bytes_guard) = state.downloaded_bytes.lock() {
                *bytes_guard = Some((version, bytes));
            }
            if let Ok(mut guard) = state.pending_update.lock() {
                *guard = Some(update);
            }
            if let Ok(mut p) = state.progress.lock() {
                p.phase = "error".to_string();
                p.error = Some(msg.clone());
            }
            return Err(msg);
        }

        app.restart();
    }

    #[cfg(not(desktop))]
    {
        let _ = (app, expected_version);
        Err("In-app updater is only available on desktop.".to_string())
    }
}

/// Set the calling window's title (active drawing, unsaved marker and Desk2D version).
#[tauri::command]
fn set_window_title(window: WebviewWindow, title: String) -> Result<(), String> {
    let clean: String = title.chars().filter(|c| !c.is_control()).take(260).collect();
    window.set_title(&clean).map_err(|e| e.to_string())
}

/// Arm (or disarm) installing the already downloaded update when Desk2D exits.
/// Returns whether install-on-exit is armed after the call. Only builds that can install in-app arm it.
#[tauri::command]
fn set_desktop_update_install_on_exit(
    state: State<'_, DesktopUpdaterState>,
    enabled: bool,
    expected_version: Option<String>,
) -> bool {
    let version = expected_version
        .as_deref()
        .map(|v| v.trim().trim_start_matches(['v', 'V']).to_string())
        .filter(|v| !v.is_empty());
    let armed = enabled && version.is_some() && state.capabilities.configured && state.capabilities.in_app_supported;
    if let Ok(mut guard) = state.install_on_exit_version.lock() {
        *guard = if armed { version } else { None };
    }
    armed
}

/// Install a downloaded, signature-verified update while Desk2D exits, without restarting it.
/// Runs the same safety checks as `install_desktop_update` and never downloads anything: when the
/// update is not fully downloaded or any check fails, the exit simply continues (the next start
/// checks for the update again). On Windows the installer takes over and this process exits.
#[cfg(desktop)]
fn install_staged_update_on_exit(state: &DesktopUpdaterState) -> Result<(), String> {
    let armed_version = state
        .install_on_exit_version
        .lock()
        .map_err(|_| "Updater state lock poisoned".to_string())?
        .take()
        .ok_or_else(|| "not armed".to_string())?;
    if !state.capabilities.configured || !state.capabilities.in_app_supported {
        return Err("In-app updater is not enabled for this build.".to_string());
    }
    if win_assoc::has_conflicting_wix_msi_install() {
        return Err("WIX_INSTALL_CONFLICT".to_string());
    }
    let scope_mismatch_now = {
        #[cfg(windows)]
        {
            let current_target = win_assoc::resolve_verified_nsis_target_dir();
            let bound_target = state.pending_target_dir.lock().ok().and_then(|g| g.clone());
            match (current_target, bound_target) {
                (Some(cur), Some(bound)) => !cur.eq_ignore_ascii_case(&bound),
                _ => true,
            }
        }
        #[cfg(not(windows))]
        {
            win_assoc::has_nsis_scope_mismatch()
        }
    };
    if scope_mismatch_now {
        return Err("INSTALL_SCOPE_MISMATCH".to_string());
    }
    if let Some(block_code) = probe_running_desk2d_instances().blocks_in_app_install() {
        return Err(block_code.to_string());
    }
    let _op = UpdaterOpGuard::try_acquire(&state.op_in_flight)?;
    let update = state
        .pending_update
        .lock()
        .map_err(|_| "Updater state lock poisoned".to_string())?
        .take()
        .ok_or_else(|| "No update is pending.".to_string())?;
    let actual = update.version.trim().trim_start_matches(['v', 'V']).to_string();
    if actual != armed_version {
        return Err(format!("Pending update {actual} does not match armed {armed_version}."));
    }
    if !is_allowed_update_download_url(update.download_url.as_str()) {
        return Err("Refused update artifact from non-allowlisted URL.".to_string());
    }
    let bytes = state
        .downloaded_bytes
        .lock()
        .map_err(|_| "Updater state lock poisoned".to_string())?
        .take()
        .and_then(|(v, b)| if v == update.version { Some(b) } else { None })
        .ok_or_else(|| "Update is not fully downloaded.".to_string())?;
    update
        .restart_after_install(false)
        .install(&bytes)
        .map_err(|err| format!("Update installation failed: {err}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(dir) = exe_path.parent() {
            win_assoc::reconcile_startup_recovery(dir, env!("CARGO_PKG_VERSION"));
        }
    }

    let initial_files = supported_paths(std::env::args_os().skip(1).map(PathBuf::from));

    // `desk2d --mcp-worker`: this window is driven by an AI app through stdin/stdout (see `mcp.rs`).
    let mcp_mode = mcp::parse_mcp_cli(std::env::args_os().skip(1));
    let (mcp_state, mcp_tx) = match mcp_mode {
        // A build without the agent engine never becomes an agent window (and never opens its file commands).
        mcp::McpCliMode::Worker(opts) if mcp::mcp_compiled() => {
            let (state, tx) = mcp_worker::McpWorkerState::worker(opts);
            (state, Some(tx))
        }
        _ => (mcp_worker::McpWorkerState::inactive(), None),
    };
    let mcp_start_hidden = mcp_state.worker && mcp_state.opts.silent;

    let app = tauri::Builder::default()
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            {
                let handle = app.handle().clone();
                mac_quit::install(move || {
                    let Some(main) = handle.get_webview_window("main") else {
                        return false;
                    };
                    // This queues CloseRequested. Never authorize a native quit if dispatch fails.
                    if let Err(err) = main.close() {
                        eprintln!("[desk2d] could not request window close: {err}");
                    }
                    true
                })?;
            }
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_dialog::init())?;

            // The main window is declared with `"create": false` so a silent agent window can be born
            // hidden (no flash). Every other start creates it exactly as the configuration says.
            #[cfg(desktop)]
            {
                let main_cfg = app.config().app.windows.iter().find(|w| w.label == "main").cloned();
                if let Some(cfg) = main_cfg {
                    if app.get_webview_window("main").is_none() {
                        let builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &cfg)?;
                        let builder = if mcp_start_hidden { builder.visible(false) } else { builder };
                        let _main_window = builder.build()?;
                        #[cfg(windows)]
                        save_origin::install(&_main_window);
                    }
                }
            }
            if let Some(tx) = mcp_tx {
                mcp_worker::start_stdin_pump(app.handle().clone(), tx);
            }

            let mut updater_configured = app
                .config()
                .plugins
                .0
                .get("updater")
                .map(is_valid_updater_plugin_config)
                .unwrap_or(false);
            // Always use the exact Cargo SemVer (e.g. 1.0.0-beta.5), never the WiX-mangled numeric MSI version!
            let current_version = env!("CARGO_PKG_VERSION").to_string();

            #[cfg(desktop)]
            if updater_configured {
                let plugin_res = app.handle().plugin(tauri_plugin_updater::Builder::new().build());
                if let Err(err) = plugin_res {
                    eprintln!("[desk2d] updater plugin init failed, falling back to download mode: {err}");
                    updater_configured = false;
                }
            }

            app.manage(DesktopUpdaterState::new(updater_configured, current_version));
            Ok(())
        })
        .manage(PendingFilesState(Mutex::new(initial_files)))
        .manage(pending_dxf::Reads::default())
        .manage(StreamedSavesState::default())
        .manage(close_guard::WindowCloseGuardState::new(cfg!(target_os = "macos")))
        // A reloaded page cannot finish its predecessor's transfers. Release handles and temporary files.
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                if webview.label() == "main" {
                    if let Some(reads) = webview.try_state::<pending_dxf::Reads>() {
                        reads.clear();
                    }
                    if let Some(guard) = webview.try_state::<close_guard::WindowCloseGuardState>() {
                        guard.reset_on_page_reload();
                    }
                }
                if let Some(state) = webview.try_state::<StreamedSavesState>() {
                    state.abort_unfinished(Some(webview.label()));
                }
            }
        })
        .manage(SavedDrawings::default())
        .manage(save_origin::SaveOrigins::default())
        .manage(mcp_state)
        .manage(local_agent::LocalAgent::default())
        .invoke_handler(tauri::generate_handler![
            local_agent::local_start,
            local_agent::local_next,
            local_agent::local_reply,
            local_agent::local_end,
            local_agent::local_file,
            local_agent::local_folder,
            local_agent::local_clients,
            local_agent::local_prompt,
            local_agent::local_login,
            local_agent::local_confirm,
            local_agent::local_open_source,
            local_agent::local_reference,
            local_agent::local_permission,
            mcp_worker::mcp_host_info,
            mcp_worker::mcp_next_request,
            mcp_worker::mcp_finished,
            mcp_worker::mcp_send,
            mcp_worker::mcp_set_window_visible,
            mcp_worker::mcp_is_window_visible,
            mcp_worker::mcp_read_file,
            mcp_worker::mcp_write_file,
            mcp_worker::mcp_list_dir,
            mcp_worker::mcp_resolve_path,
            mcp_worker::mcp_real_path,
            mcp_connect::mcp_connect_status,
            mcp_connect::mcp_connect_client,
            mcp_connect::mcp_disconnect_client,
            take_pending_open_files,
            save_origin::bind_open_drawing,
            history::drawing_versions,
            history::read_drawing_version,
            pending_dxf::read_pending_dxf,
            pending_dxf::available_import_memory,
            pending_dxf::close_pending_dxf,
            dwg_convert::convert_dwg_2018,
            save_exported_file,
            begin_streamed_export_save,
            append_streamed_export_save,
            finish_streamed_export_save,
            collect_garbage,
            get_file_association_status,
            set_file_associations,
            open_windows_default_apps,
            open_external_url,
            open_video_window,
            #[cfg(windows)]
            store_update::store_update,
            #[cfg(windows)]
            store_update::store_install_on_close,
            get_updater_capabilities,
            get_running_instance_count,
            get_desktop_update_progress,
            check_desktop_update,
            download_desktop_update,
            install_desktop_update,
            set_desktop_update_install_on_exit,
            set_window_title,
            close_guard::set_window_close_dirty,
            close_guard::ack_window_close_prompt,
            close_guard::cancel_window_close_prompt,
            close_guard::confirm_window_close
        ])
        .build(tauri::generate_context!())
        .expect("error while building Desk2D desktop application");

    let disarm_updates_on_exit = |handle: &tauri::AppHandle| {
        #[cfg(desktop)]
        if let Some(updater) = handle.try_state::<DesktopUpdaterState>() {
            if let Ok(mut guard) = updater.install_on_exit_version.lock() {
                *guard = None;
            }
        }
        #[cfg(windows)]
        {
            let _ = store_update::take_close_request();
        }
    };

    let focus_if_visible = |window: &tauri::WebviewWindow| {
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
            let _ = window.set_focus();
        } else if window.is_visible().unwrap_or(false) {
            let _ = window.set_focus();
        }
    };

    app.run(move |app_handle, event| {
        // Saves a closing window (or the exiting app) can no longer finish: remove their temporary files.
        match &event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Focused(false),
                ..
            } if label == "main" => {
                if let Some(guard) = app_handle.try_state::<close_guard::WindowCloseGuardState>() {
                    if guard.has_unsaved() {
                        if let Some(window) = app_handle.get_webview_window(label) {
                            let _ = window.eval("window.dispatchEvent(new Event('desk2d:flush-autosave'))");
                        }
                    }
                }
            }
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } if label == "main" => {
                #[cfg(windows)]
                let store_armed = store_update::is_close_request_armed();
                #[cfg(not(windows))]
                let store_armed = false;

                if let Some(guard) = app_handle.try_state::<close_guard::WindowCloseGuardState>() {
                    match guard.evaluate_close_request(std::time::Instant::now(), store_armed) {
                        close_guard::CloseDecision::AllowClose { unresponsive_bypass } => {
                            if unresponsive_bypass {
                                disarm_updates_on_exit(app_handle);
                            }
                        }
                        close_guard::CloseDecision::StoreCloseOnly => {
                            #[cfg(windows)]
                            if store_update::take_close_request() {
                                if let Some(window) = app_handle.get_webview_window(label) {
                                    if window
                                        .eval("window.dispatchEvent(new Event('desk2d-store-close'))")
                                        .is_ok()
                                    {
                                        api.prevent_close();
                                    }
                                }
                            }
                        }
                        close_guard::CloseDecision::FocusExisting { seq } => {
                            api.prevent_close();
                            if let Some(window) = app_handle.get_webview_window(label) {
                                focus_if_visible(&window);
                                let _ = window.eval(&format!(
                                    "window.dispatchEvent(new CustomEvent('desk2d:close-requested', {{ detail: {{ seq: {seq}, focusOnly: true }} }}))"
                                ));
                            }
                        }
                        close_guard::CloseDecision::WaitPending { .. } => {
                            api.prevent_close();
                        }
                        close_guard::CloseDecision::RequestPrompt { seq } => {
                            let dispatched = app_handle
                                .get_webview_window(label)
                                .map(|window| {
                                    let ok = window
                                        .eval(&format!(
                                            "window.dispatchEvent(new CustomEvent('desk2d:close-requested', {{ detail: {{ seq: {seq} }} }}))"
                                        ))
                                        .is_ok();
                                    if ok {
                                        focus_if_visible(&window);
                                    }
                                    ok
                                })
                                .unwrap_or(false);

                            if dispatched {
                                api.prevent_close();
                                if cfg!(target_os = "macos") {
                                    return; // A missing acknowledgement is never consent to quit.
                                }
                                let handle = app_handle.clone();
                                std::thread::spawn(move || {
                                    std::thread::sleep(close_guard::CLOSE_PROMPT_WATCHDOG_TIMEOUT);
                                    let expired = handle
                                        .try_state::<close_guard::WindowCloseGuardState>()
                                        .is_some_and(|g| g.on_watchdog_expired(seq));
                                    if expired {
                                        #[cfg(desktop)]
                                        if let Some(updater) = handle.try_state::<DesktopUpdaterState>() {
                                            if let Ok(mut g) = updater.install_on_exit_version.lock() {
                                                *g = None;
                                            }
                                        }
                                        #[cfg(windows)]
                                        {
                                            let _ = store_update::take_close_request();
                                        }
                                        if let Some(win) = handle.get_webview_window("main") {
                                            if win.close().is_err() {
                                                let _ = win.destroy();
                                            }
                                        }
                                    }
                                });
                            } else if guard.on_eval_failed(seq) {
                                disarm_updates_on_exit(app_handle);
                            } else {
                                api.prevent_close();
                            }
                        }
                    }
                }
            }
            tauri::RunEvent::ExitRequested { api, code, .. } => {
                if let Some(guard) = app_handle.try_state::<close_guard::WindowCloseGuardState>() {
                    if guard.exit_needs_prompt(*code) {
                        if let Some(window) = app_handle.get_webview_window("main") {
                            api.prevent_exit();
                            let _ = window.close();
                        }
                    }
                }
            }
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } => {
                if let Some(state) = app_handle.try_state::<StreamedSavesState>() {
                    state.abort_unfinished(Some(label));
                }
            }
            tauri::RunEvent::Exit => {
                if let Some(state) = app_handle.try_state::<StreamedSavesState>() {
                    state.abort_unfinished(None);
                }
                let skip_update = app_handle
                    .try_state::<close_guard::WindowCloseGuardState>()
                    .is_some_and(|g| g.should_skip_update_on_exit());
                // Automatic updates: install a downloaded update now that the user has closed Desk2D.
                #[cfg(desktop)]
                if !skip_update {
                    if let Some(state) = app_handle.try_state::<DesktopUpdaterState>() {
                        if let Err(err) = install_staged_update_on_exit(&state) {
                            if err != "not armed" {
                                eprintln!("[desk2d] update not installed on exit: {err}");
                            }
                        }
                    }
                }
            }
            _ => {}
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = event {
            let added = app_handle
                .try_state::<PendingFilesState>()
                .map(|state| enqueue_opened_urls(&state, urls))
                .unwrap_or(0);
            if added > 0 {
                if let Some(win) = app_handle.get_webview_window("main") {
                    let _ = win.eval("window.dispatchEvent(new Event('desk2d:pending-open-files'))");
                }
            }
        }
        #[cfg(not(any(target_os = "macos", target_os = "ios")))]
        let _ = (app_handle, event);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn mac_open_with_is_alternate_and_does_not_change_windows() {
        use tauri::utils::{config, platform::Target};
        let associations = |target| {
            let (value, _) =
                config::parse::read_from(target, Path::new(env!("CARGO_MANIFEST_DIR"))).unwrap();
            let cfg: config::Config = serde_json::from_value(value).unwrap();
            cfg.bundle.file_associations.unwrap()
        };
        let windows = associations(Target::Windows);
        assert_eq!(
            windows
                .iter()
                .flat_map(|a| &a.ext)
                .map(|e| e.0.as_str())
                .collect::<Vec<_>>(),
            ["f2d", "dwt"]
        );
        let mac = associations(Target::MacOS);
        assert_eq!(&mac[..2], &windows);
        let plist = config::file_associations_plist(&mac).unwrap();
        let types = plist.as_dictionary().unwrap()["CFBundleDocumentTypes"]
            .as_array()
            .unwrap();
        assert_eq!(types.len(), 5);
        for ext in ["f2dt", "dxf", "dwg"] {
            let entry = types
                .iter()
                .map(|t| t.as_dictionary().unwrap())
                .find(|t| {
                    t["CFBundleTypeExtensions"].as_array().unwrap()[0].as_string() == Some(ext)
                })
                .unwrap();
            assert_eq!(entry["LSHandlerRank"].as_string(), Some("Alternate"));
        }
    }

    #[test]
    fn mac_open_cli_and_finder_deliver_the_same_bytes() {
        let dir = std::env::temp_dir().join(format!("desk2d-open-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let paths = ["A B.DXF", "B #.dwg", "C %.F2dt"].map(|name| dir.join(name));
        for path in &paths {
            std::fs::write(path, b"drawing").unwrap();
        }
        let urls = paths
            .iter()
            .map(|p| tauri::Url::from_file_path(p).unwrap())
            .chain([tauri::Url::parse("https://example.invalid/a.dxf").unwrap()]);
        let queue = PendingFilesState(Mutex::new(Vec::new()));
        assert_eq!(enqueue_opened_urls(&queue, urls.collect()), 3);
        let cli = supported_paths(paths.clone());
        assert_eq!(cli, paths);
        assert_eq!(*queue.0.lock().unwrap(), paths);
        let reads = pending_dxf::Reads::default();
        for path in paths {
            let item = serde_json::to_value(OpenedDrawing {
                entry: reads.register(&path),
                origin_id: "test".into(),
            })
            .unwrap();
            assert_eq!(item["name"], path.file_name().unwrap().to_str().unwrap());
            assert_eq!(item["bytes"], serde_json::json!(b"drawing"));
            std::fs::remove_file(path).unwrap();
        }
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn msix_manifest_file_type_scan_matches_declared_extensions_only() {
        let xml = r#"<Extensions>
          <uap:FileTypeAssociation Name="desk2d_f2d"><uap:SupportedFileTypes>
            <uap:FileType ContentType="application/vnd.free2dcad.project+json">.f2d</uap:FileType>
          </uap:SupportedFileTypes></uap:FileTypeAssociation>
          <uap:FileTypeAssociation Name="desk2d_dwt"><uap:SupportedFileTypes>
            <uap:FileType ContentType="application/vnd.free2dcad.template+json"> .DWT </uap:FileType>
          </uap:SupportedFileTypes></uap:FileTypeAssociation></Extensions>"#;
        assert!(manifest_declares_file_type(xml, ".f2d"));
        assert!(manifest_declares_file_type(xml, ".dwt"));
        assert!(!manifest_declares_file_type(xml, ".dxf"));
        assert!(!manifest_declares_file_type(xml, ".dwg"));
        assert!(!manifest_declares_file_type(xml, ""));
        assert!(!manifest_declares_file_type("", ".dxf"));
    }

    #[test]
    fn shipped_msix_manifest_template_declares_all_cad_file_types() {
        let tpl = include_str!("../msix/AppxManifest.xml.template");
        for ext in [".dwg", ".dxf", ".f2d", ".dwt"] {
            assert!(
                manifest_declares_file_type(tpl, ext),
                "AppxManifest template must declare {ext} so Windows lists Desk2D in Default apps"
            );
        }
    }

    #[test]
    fn aumid_package_family_match_is_exact_and_case_insensitive() {
        let pfn = "Desk2D.Desk2D_8fsas5bsn3k4t";
        assert!(aumid_belongs_to_package("Desk2D.Desk2D_8fsas5bsn3k4t!Desk2D", pfn));
        assert!(aumid_belongs_to_package("desk2d.desk2d_8FSAS5BSN3K4T!Desk2D", pfn));
        assert!(!aumid_belongs_to_package("Desk2D.Desk2D_8fsas5bsn3k4tX!Desk2D", pfn));
        assert!(!aumid_belongs_to_package("Other.App_123!App", pfn));
        assert!(!aumid_belongs_to_package(pfn, pfn));
        assert!(!aumid_belongs_to_package("Desk2D.Desk2D_8fsas5bsn3k4t!Desk2D", ""));
    }

    #[test]
    fn default_apps_uri_uses_aumid_for_store_and_registered_app_for_classic() {
        let store = default_apps_settings_uris(
            Some("Desk2D.Desk2D_8fsas5bsn3k4t"),
            ClassicRegistration::User,
        );
        assert_eq!(
            store[0],
            "ms-settings:defaultapps?registeredAUMID=Desk2D.Desk2D_8fsas5bsn3k4t!Desk2D"
        );
        assert_eq!(store.last().unwrap(), "ms-settings:defaultapps");
        let classic = default_apps_settings_uris(None, ClassicRegistration::User);
        assert_eq!(classic[0], "ms-settings:defaultapps?registeredAppUser=Desk2D");
        assert_eq!(
            default_apps_settings_uris(Some("  "), ClassicRegistration::User)[0],
            classic[0]
        );
        // Per-machine MSI registration lives in HKLM only.
        let machine = default_apps_settings_uris(None, ClassicRegistration::Machine);
        assert_eq!(machine[0], "ms-settings:defaultapps?registeredAppMachine=Desk2D");
        assert_eq!(machine.last().unwrap(), "ms-settings:defaultapps");
        // Not registered anywhere: generic page only.
        assert_eq!(
            default_apps_settings_uris(None, ClassicRegistration::None),
            vec!["ms-settings:defaultapps".to_string()]
        );
    }

    #[test]
    fn generic_default_apps_target_ignores_package_and_registration() {
        let pfn = Some("Desk2D.Desk2D_8fsas5bsn3k4t".to_string());
        let (p, c) = default_apps_target(true, pfn.clone(), ClassicRegistration::User);
        assert_eq!(
            default_apps_settings_uris(p.as_deref(), c),
            vec!["ms-settings:defaultapps".to_string()]
        );
        let (p, c) = default_apps_target(true, None, ClassicRegistration::Machine);
        assert_eq!(
            default_apps_settings_uris(p.as_deref(), c),
            vec!["ms-settings:defaultapps".to_string()]
        );
        // Not generic: Store keeps its AUMID page, classic keeps its hive.
        let (p, c) = default_apps_target(false, pfn, ClassicRegistration::User);
        assert!(default_apps_settings_uris(p.as_deref(), c)[0].contains("registeredAUMID="));
        let (p, c) = default_apps_target(false, None, ClassicRegistration::Machine);
        assert!(default_apps_settings_uris(p.as_deref(), c)[0].contains("registeredAppMachine=Desk2D"));
    }

    #[test]
    fn program_label_from_open_command_extracts_exe_stem() {
        assert_eq!(
            program_label_from_open_command(
                r#""C:\Program Files\Autodesk\DWG TrueView 2026 - English\dwgviewr.exe" "%1""#
            )
            .as_deref(),
            Some("dwgviewr")
        );
        assert_eq!(
            program_label_from_open_command(r#"C:\Windows\system32\NOTEPAD.EXE %1"#).as_deref(),
            Some("NOTEPAD")
        );
        assert_eq!(program_label_from_open_command("   "), None);
    }

    #[test]
    fn allowed_external_urls_match_strict_allowlist() {
        for ok in [
            "https://desk2d.com/v/tour",
            "https://desk2d.com/v/channel",
            "https://desk2d.com/dl/win-setup",
            "https://desk2d.com/changelog/",
            "https://www.desk2d.com/v/layers",
            "https://github.com/owskov/Desk2D/releases",
            "https://github.com/owskov/Desk2D/releases/tag/v1.0.0-beta.5",
            "https://youtu.be/t9zdJVr1UDM",
            "https://www.youtube.com/watch?v=t9zdJVr1UDM",
            "https://youtube.com/channel/UCePlCw9bOBNfLISWrZNSdoQ",
        ] {
            assert!(is_allowed_external_url(ok), "expected allowed: {ok}");
        }
        for bad in [
            "",
            "http://desk2d.com/v/tour",
            "javascript:alert(1)",
            "file:///C:/Windows/System32/calc.exe",
            "https://evil.example/v/tour",
            "https://github.com/other/repo",
            "https://github.com/owskov/Desk2D-evil/releases",
            "https://github.com/owskov/Desk2D/../../evil/repo",
            "https://github.com/owskov/Desk2D/releases/%2e%2e/%2e%2e/evil",
            "https://desk2d.com.evil.example/v/tour",
            "https://desk2d.com@evil.example/v/tour",
            "https://desk2d.com:8443/v/tour",
            "https://desk2d.com/v/tour next",
            "https://desk2d.com/v/tour\"bad",
            "https://desk2d.com\\v\\tour",
        ] {
            assert!(!is_allowed_external_url(bad), "expected rejected: {bad}");
        }
    }

    #[test]
    fn update_download_url_allowlist_blocks_traversal_and_untrusted_hosts() {
        for ok in [
            "https://desk2d.com/latest.json",
            "https://github.com/owskov/Desk2D/releases/download/updater-latest/latest.json",
            "https://github.com/owskov/Desk2D/releases/download/v1.0.0-beta.6/Desk2D-v1.0.0-beta.6-win-x64-setup.exe",
            "https://objects.githubusercontent.com/github-production-release-asset-123/asset",
            "https://release-assets.githubusercontent.com/github-production-release-asset-123/asset",
        ] {
            assert!(is_allowed_update_download_url(ok), "expected allowed: {ok}");
        }
        for bad in [
            "",
            "http://desk2d.com/latest.json",
            "https://evil.example/latest.json",
            "https://github.com/other/repo/releases/download/v1/a.exe",
            "https://github.com/owskov/Desk2D/releases/download/../../evil/a.exe",
            "https://github.com/owskov/Desk2D/releases/download/%2e%2e/evil.exe",
        ] {
            assert!(!is_allowed_update_download_url(bad), "expected rejected: {bad}");
        }
    }

    #[test]
    fn updater_plugin_config_validation_guards_startup() {
        let valid = serde_json::json!({
            "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkK",
            "endpoints": [
                "https://desk2d.com/latest.json",
                "https://github.com/owskov/Desk2D/releases/download/updater-latest/latest.json"
            ]
        });
        assert!(is_valid_updater_plugin_config(&valid));

        for invalid in [
            serde_json::json!({}),
            serde_json::json!({ "pubkey": "", "endpoints": ["https://desk2d.com/latest.json"] }),
            serde_json::json!({ "pubkey": "PLACEHOLDER_PUBKEY_VALUE_123456", "endpoints": ["https://desk2d.com/latest.json"] }),
            serde_json::json!({ "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkK", "endpoints": [] }),
            serde_json::json!({ "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkK", "endpoints": ["http://insecure.example/latest.json"] }),
            serde_json::json!({ "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkK", "endpoints": ["https://evil.example/latest.json"] }),
        ] {
            assert!(!is_valid_updater_plugin_config(&invalid), "expected invalid: {invalid}");
        }
    }

    #[test]
    fn supported_cad_extensions_match_allowlist() {
        for ok in ["plan.f2d", "tpl.DWT", "floor.dxf", "site.DWG", "sheet.pdf", "cut.svg", "scan.png", "Foto.JPG", "kort.jpeg"] {
            assert!(is_supported_cad_file(Path::new(ok)), "expected allowed: {ok}");
        }
        for bad in ["script.ps1", "app.exe", "notes.txt", "noext", ".hidden"] {
            assert!(!is_supported_cad_file(Path::new(bad)), "expected rejected: {bad}");
        }
    }

    #[test]
    fn bounded_read_rejects_disallowed_and_loads_valid_file() {
        let dir = std::env::temp_dir().join(format!("desk2d-tauri-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let good = dir.join("sample.dxf");
        let bad = dir.join("blocked.exe");
        std::fs::write(&good, b"0\nEOF\n").expect("write good");
        std::fs::write(&bad, b"MZ").expect("write bad");

        let loaded = read_bounded_cad_file(&good).expect("expected valid DXF");
        assert_eq!(loaded.name, "sample.dxf");
        assert_eq!(loaded.bytes, b"0\nEOF\n");
        assert!(read_bounded_cad_file(&bad).is_none());

        let _ = std::fs::remove_file(&good);
        let _ = std::fs::remove_file(&bad);
        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn running_instance_probe_fails_closed_for_multi_window_rds_and_probe_error() {
        let solo = RunningInstanceProbe {
            total_count: 1,
            same_session_count: 1,
            other_session_count: 0,
            probe_failed: false,
        };
        assert_eq!(solo.blocks_in_app_install(), None);

        let same_session_two = RunningInstanceProbe {
            total_count: 2,
            same_session_count: 2,
            other_session_count: 0,
            probe_failed: false,
        };
        assert_eq!(same_session_two.blocks_in_app_install(), Some("OTHER_INSTANCES_RUNNING"));

        let rds_other_session = RunningInstanceProbe {
            total_count: 2,
            same_session_count: 1,
            other_session_count: 1,
            probe_failed: false,
        };
        assert_eq!(rds_other_session.blocks_in_app_install(), Some("OTHER_SESSIONS_RUNNING"));

        let failed = RunningInstanceProbe {
            total_count: 0,
            same_session_count: 0,
            other_session_count: 0,
            probe_failed: true,
        };
        assert_eq!(failed.blocks_in_app_install(), Some("INSTANCE_PROBE_FAILED"));
    }

    #[test]
    fn nsis_scope_match_decision_table_covers_uac_and_diverged_registry() {
        let pf = "c:\\program files\\desk2d";
        let la = "c:\\users\\alice\\appdata\\local\\programs\\desk2d";
        let custom = "d:\\cad\\desk2d";

        // 1. Default Windows home/pro PC: UAC split-token admin running per-machine Program Files install -> MATCH
        assert!(evaluate_nsis_scope_match(
            WinTokenElevation::AdminCapable,
            false,
            false,
            pf,
            Some(pf),
            Some(pf),
            None,
            None,
        ));

        // 2. UAC split-token admin running per-user install WITH HKCU CurrentUser flag -> MATCH
        assert!(evaluate_nsis_scope_match(
            WinTokenElevation::AdminCapable,
            false,
            true,
            la,
            None,
            None,
            Some(la),
            Some(la),
        ));

        // 3. UAC split-token admin running per-user install WITHOUT HKLM/HKCU CurrentUser flag -> MISMATCH
        assert!(!evaluate_nsis_scope_match(
            WinTokenElevation::AdminCapable,
            false,
            false,
            la,
            Some(pf),
            Some(pf),
            Some(la),
            Some(la),
        ));

        // 4a. HKLM has CurrentUser set (HKCU unset) while elevated admin runs Program Files ->
        // MultiUser 3.13 sees HKLM non-empty, stays in AllUsers -> MATCH for Program Files!
        assert!(evaluate_nsis_scope_match(
            WinTokenElevation::AdminCapable,
            true,
            false,
            pf,
            Some(pf),
            Some(pf),
            Some(la),
            Some(la),
        ));

        // 4b. BOTH HKLM and HKCU have CurrentUser set while elevated admin runs HKCU copy ->
        // MultiUser 3.13 sees HKLM non-empty, stays in AllUsers (Program Files) -> MISMATCH for HKCU!
        assert!(!evaluate_nsis_scope_match(
            WinTokenElevation::AdminCapable,
            true,
            true,
            la,
            Some(pf),
            Some(pf),
            Some(la),
            Some(la),
        ));

        // 5. Standard non-admin user running per-machine Program Files install -> MISMATCH
        assert!(!evaluate_nsis_scope_match(
            WinTokenElevation::StandardUser,
            false,
            false,
            pf,
            Some(pf),
            Some(pf),
            None,
            None,
        ));

        // 6. Standard non-admin user running per-user install -> MATCH
        assert!(evaluate_nsis_scope_match(
            WinTokenElevation::StandardUser,
            false,
            true,
            la,
            None,
            None,
            Some(la),
            Some(la),
        ));

        // 7. Missing MANUPRODUCTKEY even when InstallLocation matches -> fail closed (MISMATCH, never guess default folder)
        assert!(!evaluate_nsis_scope_match(
            WinTokenElevation::StandardUser,
            false,
            true,
            la,
            None,
            None,
            None,
            Some(la),
        ));

        // 8. Diverged MANUPRODUCTKEY vs Uninstall InstallLocation -> MISMATCH
        assert!(!evaluate_nsis_scope_match(
            WinTokenElevation::AdminCapable,
            false,
            false,
            pf,
            Some(custom),
            Some(pf),
            None,
            None,
        ));

        // 9. Custom install folder where BOTH MANUPRODUCTKEY and InstallLocation match -> MATCH
        assert!(evaluate_nsis_scope_match(
            WinTokenElevation::AdminCapable,
            false,
            false,
            custom,
            Some(custom),
            Some(custom),
            None,
            None,
        ));

        // 10. Unknown elevation query -> fail closed (MISMATCH)
        assert!(!evaluate_nsis_scope_match(
            WinTokenElevation::Unknown,
            false,
            false,
            pf,
            Some(pf),
            Some(pf),
            None,
            None,
        ));

        // 11. Forwarded launch arguments containing /CurrentUser, /AllUsers, /D=, or /DESK2D_TARGET=
        // could override or spoof NSIS MultiUser.nsh scope/target even inside quoted file paths -> MUST block.
        assert!(has_forwarded_nsis_scope_override_arg(["C:\\drawings\\/CurrentUser\\plan.dwg"]));
        assert!(has_forwarded_nsis_scope_override_arg(["/AllUsers"]));
        assert!(has_forwarded_nsis_scope_override_arg(["/D=C:\\Other"]));
        assert!(has_forwarded_nsis_scope_override_arg(["/DESK2D_TARGET=\"C:\\Other\""]));
        assert!(!has_forwarded_nsis_scope_override_arg(["C:\\drawings\\house_plan.dwg"]));

        // 12. Target directory cleaning preserves case, strips outer quotes & trailing separators,
        // handles \\?\ and \\?\UNC\ prefixes, and rejects embedded quotes/newlines.
        assert_eq!(
            clean_win_dir_preserve_case("\"C:\\Program Files\\Desk2D\\\"").as_deref(),
            Some("C:\\Program Files\\Desk2D")
        );
        assert_eq!(
            clean_win_dir_preserve_case("\\\\?\\C:\\Program Files\\Desk2D\\").as_deref(),
            Some("C:\\Program Files\\Desk2D")
        );
        assert_eq!(
            clean_win_dir_preserve_case("\\\\?\\UNC\\server\\share\\Desk2D\\").as_deref(),
            Some("\\\\server\\share\\Desk2D")
        );
        assert_eq!(clean_win_dir_preserve_case("C:\\Bad\"Dir\\Desk2D"), None);
        assert_eq!(clean_win_dir_preserve_case("C:\\Bad\nDir\\Desk2D"), None);
        assert_eq!(clean_win_dir_preserve_case("."), None);
        assert_eq!(clean_win_dir_preserve_case("C:"), None);
        assert_eq!(clean_win_dir_preserve_case("C:\\"), None);
        assert_eq!(clean_win_dir_preserve_case("Desk2D"), None);
        assert_eq!(clean_win_dir_preserve_case("sub\\Desk2D"), None);
        assert_eq!(clean_win_dir_preserve_case("\\\\.\\C:\\Desk2D"), None);

        // 13. NTFS write-mask classification: Read&Execute / GENERIC_READ|EXECUTE must NOT be
        // flagged as write, while any write/create/delete/DACL/owner/generic-write bit MUST be.
        assert!(!is_write_access_mask(0x0012_00A9)); // FILE_GENERIC_READ | FILE_GENERIC_EXECUTE
        assert!(!is_write_access_mask(0xA000_0000)); // GENERIC_READ | GENERIC_EXECUTE
        assert!(is_write_access_mask(0x0000_0002));  // FILE_WRITE_DATA
        assert!(is_write_access_mask(0x0000_0004));  // FILE_APPEND_DATA
        assert!(is_write_access_mask(0x0000_0040));  // FILE_DELETE_CHILD
        assert!(is_write_access_mask(0x0001_0000));  // DELETE
        assert!(is_write_access_mask(0x0004_0000));  // WRITE_DAC
        assert!(is_write_access_mask(0x0008_0000));  // WRITE_OWNER
        assert!(is_write_access_mask(0x4000_0000));  // GENERIC_WRITE
        assert!(is_write_access_mask(0x1000_0000));  // GENERIC_ALL

        // 14. Volume-root rename/delete/ACL mask: stock C:\ FILE_APPEND_DATA (0x04) is excluded,
        // while FILE_DELETE_CHILD (0x40), DELETE, WRITE_DAC, WRITE_OWNER, GENERIC_WRITE/ALL MUST trigger.
        assert!(!is_root_rename_or_acl_mask(0x0000_0004)); // FILE_APPEND_DATA (stock C:\ Authenticated Users)
        assert!(!is_root_rename_or_acl_mask(0x0012_00A9)); // Read&Execute
        assert!(is_root_rename_or_acl_mask(0x0000_0040));  // FILE_DELETE_CHILD (could rename Program Files!)
        assert!(is_root_rename_or_acl_mask(0x0001_0000));  // DELETE
        assert!(is_root_rename_or_acl_mask(0x0004_0000));  // WRITE_DAC
        assert!(is_root_rename_or_acl_mask(0x0008_0000));  // WRITE_OWNER
        assert!(is_root_rename_or_acl_mask(0x4000_0000));  // GENERIC_WRITE
        assert!(is_root_rename_or_acl_mask(0x1000_0000));  // GENERIC_ALL

        // 15. 128-bit NTFS/ReFS File ID + SHA-256 content-digest validation & two-phase WAL recovery matrix:
        let id_old = "80D3DB94:5480D3F5:00398C5A:00020000:00000000:00000000";
        let id_new = "80D3DB94:5480D3F5:00398C5B:00020000:00000000:00000000";
        let id_alt = "80D3DB94:5480D3F5:00398C5C:00020000:00000000:00000000";
        let sha_main_new = "2D0B3948C1EDC5C6A1D1F3E3658613252CFBBFA1B98B46CB7CC8E5BF2EFB158F";
        let sha_main_tampered = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        let sha_uninst_new = "111122223333444455556666777788889999AAAABBBBCCCCDDDDEEEEFFFF0000";
        let sha_uninst_tampered = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
        assert!(is_valid_file_id_128(id_old));
        assert!(!is_valid_file_id_128(""));
        assert!(!is_valid_file_id_128("ABCD1234:00000001:00000002")); // old 64-bit format rejected
        assert!(!is_valid_file_id_128("80d3db94:5480d3f5:00398c5a:00020000:00000000:00000000")); // lowercase rejected
        assert!(!is_valid_file_id_128("80D3DB94-5480D3F5:00398C5A:00020000:00000000:00000000")); // wrong separator

        assert!(is_valid_sha256_hex(sha_main_new));
        assert!(!is_valid_sha256_hex(""));
        assert!(!is_valid_sha256_hex(&sha_main_new.to_ascii_lowercase())); // lowercase rejected
        assert!(!is_valid_sha256_hex(id_new)); // 53-char File ID rejected as SHA-256

        assert!(is_valid_semver_strict("1.0.0-beta.5"));
        assert!(is_valid_semver_strict("1.2.3+build.45"));
        assert!(!is_valid_semver_strict(""));
        assert!(!is_valid_semver_strict("01.0.0"));
        assert!(!is_valid_semver_strict("1.0"));
        assert!(!is_valid_semver_strict("1.0.0|extra"));

        let valid_pending = format!("PENDING|HKLM|{id_new}|1.0.0-beta.5");
        let valid_committed_hklm = format!("COMMITTED|HKLM|{sha_main_new}|{sha_uninst_new}");
        let valid_committed_hkcu = format!("COMMITTED|HKCU|{sha_main_new}|{sha_uninst_new}");
        let legacy_fileid_committed = format!("COMMITTED|HKLM|{id_new}|{id_alt}");
        let nul_injected = format!("PENDING|HKLM|{id_new}|1.0.0-beta.5\0junk");
        let ver_96 = format!("1.0.0-{}", "a".repeat(90)); // exact 96 chars -> 163 bytes total
        let ver_97 = format!("1.0.0-{}", "a".repeat(91)); // 97 chars -> 164 bytes total
        let pending_163 = format!("PENDING|HKCU|{id_new}|{ver_96}");
        let pending_164 = format!("PENDING|HKCU|{id_new}|{ver_97}");
        assert_eq!(ver_96.len(), 96);
        assert_eq!(valid_committed_hklm.len(), 144);
        assert_eq!(pending_163.len(), 163);
        assert_eq!(pending_164.len(), 164);
        assert_eq!(parse_txn_marker_bytes(None), TxnMarker::Absent);
        assert_eq!(
            parse_txn_marker_bytes(Some(valid_pending.as_bytes())),
            TxnMarker::Pending {
                hive: WalHive::Hklm,
                committed_id: id_new.to_string(),
            }
        );
        assert_eq!(
            parse_txn_marker_bytes(Some(valid_committed_hklm.as_bytes())),
            TxnMarker::Committed {
                hive: WalHive::Hklm,
                committed_main_sha256: sha_main_new.to_string(),
                committed_uninst_sha256: sha_uninst_new.to_string(),
            }
        );
        assert_eq!(
            parse_txn_marker_bytes(Some(valid_committed_hkcu.as_bytes())),
            TxnMarker::Committed {
                hive: WalHive::Hkcu,
                committed_main_sha256: sha_main_new.to_string(),
                committed_uninst_sha256: sha_uninst_new.to_string(),
            }
        );
        assert_eq!(
            parse_txn_marker_bytes(Some(pending_163.as_bytes())),
            TxnMarker::Pending {
                hive: WalHive::Hkcu,
                committed_id: id_new.to_string(),
            }
        );
        assert_eq!(parse_txn_marker_bytes(Some(legacy_fileid_committed.as_bytes())), TxnMarker::Invalid);
        assert_eq!(parse_txn_marker_bytes(Some(b"REPAIR|HKLM")), TxnMarker::Invalid);
        assert_eq!(parse_txn_marker_bytes(Some(pending_164.as_bytes())), TxnMarker::Invalid);
        assert_eq!(parse_txn_marker_bytes(Some(nul_injected.as_bytes())), TxnMarker::Invalid);
        assert_eq!(parse_txn_marker_bytes(Some(b"")), TxnMarker::Invalid);
        assert_eq!(parse_txn_marker_bytes(Some(b"ROLLBACK")), TxnMarker::Invalid);
        assert_eq!(parse_txn_marker_bytes(Some(format!("PENDING|BADH|{id_new}|1.0.0").as_bytes())), TxnMarker::Invalid);
        assert_eq!(parse_txn_marker_bytes(Some(format!("COMMITTED|BADH|{sha_main_new}|{sha_uninst_new}").as_bytes())), TxnMarker::Invalid);
        assert_eq!(parse_txn_marker_bytes(Some(format!("PENDING|HKLM|{id_new}|").as_bytes())), TxnMarker::Invalid);

        let pending_new = TxnMarker::Pending {
            hive: WalHive::Hklm,
            committed_id: id_new.to_string(),
        };
        let committed_hklm = TxnMarker::Committed {
            hive: WalHive::Hklm,
            committed_main_sha256: sha_main_new.to_string(),
            committed_uninst_sha256: sha_uninst_new.to_string(),
        };

        // a) Corrupt/empty/NUL-injected/REPAIR desk2d.txn -> MUST fail closed and preserve ALL artifacts!
        assert_eq!(
            decide_startup_recovery(&TxnMarker::Invalid, Some(id_old), Some(sha_main_new), Some(sha_uninst_new), true, true, true),
            StartupRecoveryAction::AbortPreserveArtifacts
        );
        // b1) Durably COMMITTED journal with BOTH live binaries matching committed SHA-256 content hashes -> CleanUpOnly.
        assert_eq!(
            decide_startup_recovery(&committed_hklm, None, Some(sha_main_new), Some(sha_uninst_new), true, true, true),
            StartupRecoveryAction::CleanUpOnly
        );
        // b2) COMMITTED journal with missing uninstall.exe -> MUST fail closed (preserve backups & WAL!).
        assert_eq!(
            decide_startup_recovery(&committed_hklm, None, Some(sha_main_new), None, false, true, true),
            StartupRecoveryAction::AbortPreserveArtifacts
        );
        // b3) COMMITTED journal with in-place 0-byte truncated uninstall.exe (uninst_exists=true, sha256=None)
        //     OR in-place tampered/unrelated uninstall.exe (wrong SHA-256 even if same File ID!) -> MUST fail closed!
        assert_eq!(
            decide_startup_recovery(&committed_hklm, None, Some(sha_main_new), None, true, true, true),
            StartupRecoveryAction::AbortPreserveArtifacts
        );
        assert_eq!(
            decide_startup_recovery(&committed_hklm, None, Some(sha_main_new), Some(sha_uninst_tampered), true, true, true),
            StartupRecoveryAction::AbortPreserveArtifacts
        );
        // b4) COMMITTED journal with in-place tampered or 0-byte desk2d.exe -> MUST fail closed!
        assert_eq!(
            decide_startup_recovery(&committed_hklm, None, Some(sha_main_tampered), Some(sha_uninst_new), true, true, true),
            StartupRecoveryAction::AbortPreserveArtifacts
        );
        assert_eq!(
            decide_startup_recovery(&committed_hklm, None, None, Some(sha_uninst_new), true, true, true),
            StartupRecoveryAction::AbortPreserveArtifacts
        );
        // c) Uncommitted post-swap crash (PENDING + live == new + main_pre exists) ->
        //    RestoreBoth (startup recovery explicitly refuses to overwrite running desk2d.exe and preserves all artifacts for NSIS!).
        assert_eq!(
            decide_startup_recovery(&pending_new, Some(id_new), None, None, true, true, true),
            StartupRecoveryAction::RestoreBoth
        );
        // d) Uncommitted post-swap with missing main_pre -> fail closed (AbortPreserveArtifacts)!
        assert_eq!(
            decide_startup_recovery(&pending_new, Some(id_new), None, None, true, true, false),
            StartupRecoveryAction::AbortPreserveArtifacts
        );
        // e) Pre-swap abort (PENDING + live == old != new, even when redundant main_pre copy exists!) ->
        //    RestoreUninstOnly (self-heals uninstall.exe + DisplayVersion immediately on launch!).
        assert_eq!(
            decide_startup_recovery(&pending_new, Some(id_old), None, None, true, true, true),
            StartupRecoveryAction::RestoreUninstOnly
        );
        // f) Interrupted rollback after Step 1 restored desk2d.exe (live == alt != new, main_pre gone) ->
        //    RestoreUninstOnly!
        assert_eq!(
            decide_startup_recovery(&pending_new, Some(id_alt), None, None, true, true, false),
            StartupRecoveryAction::RestoreUninstOnly
        );
        // g) Pending with missing/unreadable live desk2d.exe -> fail closed!
        assert_eq!(
            decide_startup_recovery(&pending_new, None, None, None, true, true, true),
            StartupRecoveryAction::AbortPreserveArtifacts
        );
        // h) No desk2d.txn + live uninstall.exe present + stale .preupdate -> CleanUpOnly (DO NOT overwrite!).
        assert_eq!(
            decide_startup_recovery(&TxnMarker::Absent, Some(id_old), None, None, true, true, true),
            StartupRecoveryAction::CleanUpOnly
        );
        // i) Missing uninstall.exe + .preupdate present -> RestoreUninstOnly even without desk2d.txn!
        assert_eq!(
            decide_startup_recovery(&TxnMarker::Absent, None, None, None, false, true, false),
            StartupRecoveryAction::RestoreUninstOnly
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_elevated_dir_trust_checks_standard_paths() {
        // %TEMP% is owned/writable by the current user, NOT admin-only -> MUST be rejected.
        let temp_dir = std::env::temp_dir();
        assert!(!win_assoc::is_trusted_elevated_install_dir(&temp_dir));
        // UNC paths -> MUST be rejected consistently with NSIS.
        assert!(!win_assoc::is_trusted_elevated_install_dir(
            std::path::Path::new("\\\\server\\share\\Desk2D")
        ));
        // %ProgramFiles% is owned by TrustedInstaller and writable only by SYSTEM/Admins -> MUST pass.
        if let Ok(pf) = std::env::var("ProgramFiles") {
            let pf_path = std::path::PathBuf::from(pf);
            if pf_path.is_dir() {
                assert!(win_assoc::is_trusted_elevated_install_dir(&pf_path));
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_cng_sha256_and_pin_verifies_known_vector_rejects_empty_and_blocks_writes() {
        let dir = std::env::temp_dir().join(format!("desk2d-sha256-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let abc_path = dir.join("abc.bin");
        let empty_path = dir.join("empty.bin");
        let missing_path = dir.join("missing.bin");

        std::fs::write(&abc_path, b"abc").expect("write abc");
        std::fs::write(&empty_path, b"").expect("write empty");

        let (pinned, digest) = win_assoc::sha256_and_pin_file_hex(&abc_path)
            .expect("CNG hash ok")
            .expect("non-empty file");
        assert_eq!(
            digest,
            "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD"
        );
        // While pinned with FILE_SHARE_READ, concurrent writers MUST be blocked!
        assert!(std::fs::OpenOptions::new().write(true).open(&abc_path).is_err());
        drop(pinned);

        // 0-byte truncated file and missing file MUST return Ok(None).
        assert!(win_assoc::sha256_and_pin_file_hex(&empty_path).expect("empty ok").is_none());
        assert!(win_assoc::sha256_and_pin_file_hex(&missing_path).expect("missing ok").is_none());

        let _ = std::fs::remove_file(&abc_path);
        let _ = std::fs::remove_file(&empty_path);
        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn export_filename_sanitization_and_filters_are_cross_platform_safe() {
        assert_eq!(sanitize_export_filename("floorplan.dxf"), "floorplan.dxf");
        assert_eq!(sanitize_export_filename("../../etc/passwd.f2d"), "passwd.f2d");
        assert_eq!(sanitize_export_filename("folder\\sub\\a:b*c?.pdf"), "a_b_c_.pdf");
        assert_eq!(sanitize_export_filename("...hidden"), "hidden");
        assert_eq!(sanitize_export_filename("   "), "drawing.f2d");
        // pdf-ark-filnavn-01: the save dialog suggests the very name the browser downloads (pdfFileName.ts).
        let long = format!("{}_Ark_A4.pdf", "长".repeat(169));
        for name in [
            "Beslag_Flange_A4.pdf",
            "Beslag_udsnit_1-2_A4.pdf",
            "Desenho1_A4_mono.pdf",
            "图纸1_局部_1-5_A3.pdf",
            "Çizim ğüşİı_Öğe_A4.pdf",
            "Tegning æøå_Ærø_A4_mono.pdf",
            "Snit A-B- 1-2_x-y_A4.pdf",
            long.as_str(),
        ] {
            assert_eq!(sanitize_export_filename(name), name);
        }
        assert_eq!(long.chars().count(), 180);
        assert_eq!(export_filter_for_filename("plan.DXF"), Some(("AutoCAD DXF", &["dxf"][..])));
        assert_eq!(export_filter_for_filename("sheet.pdf"), Some(("PDF Document", &["pdf"][..])));
        assert_eq!(export_filter_for_filename("pack.zip"), Some(("ZIP Archive", &["zip"][..])));
        assert_eq!(export_filter_for_filename("noext"), None);
    }

    #[test]
    #[ignore = "writes a full GiB, run explicitly for release verification"]
    fn streamed_dxf_crosses_one_gib_without_replacing_the_original_early() {
        use std::io::{Read, Seek, SeekFrom};
        let dest = std::env::temp_dir().join(format!("desk2d-large-save-{}.dxf", std::process::id()));
        std::fs::File::create_new(&dest).unwrap();
        std::fs::write(&dest, b"original").unwrap();
        let mut sink = open_save_sink(&dest).unwrap();
        let chunk = format!("999\n{}\n", "x".repeat(251)).repeat(16384);
        for _ in 0..256 {
            write_save_sink(&mut sink, chunk.as_bytes()).unwrap();
        }
        let end = b"0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n";
        write_save_sink(&mut sink, end).unwrap();
        let expected_bytes = (1 << 30) + end.len();
        assert!(expected_bytes <= streamed_save_limit(&dest));
        assert_eq!(std::fs::read(&dest).unwrap(), b"original");
        let save = StreamedSave { sink, window: "main".into(), expected_bytes,
            remember_origin: None, remember_key: None };
        assert!(finish_streamed_save(save, true).unwrap().saved);
        let mut file = std::fs::File::open(&dest).unwrap();
        assert_eq!(file.metadata().unwrap().len(), expected_bytes as u64);
        file.seek(SeekFrom::Start(1 << 30)).unwrap();
        let mut tail = Vec::new();
        file.read_to_end(&mut tail).unwrap();
        assert_eq!(tail, end);
        drop(file);
        std::fs::remove_file(dest).unwrap();
    }

    #[test]
    fn base64_decoder_and_safe_writer_roundtrip_and_reject_invalid_inputs() {
        assert_eq!(decode_base64_strict("", 1024).unwrap(), Vec::<u8>::new());
        assert_eq!(
            decode_base64_strict("RGVzazJEIENBRA==", 1024).unwrap(),
            b"Desk2D CAD"
        );
        assert_eq!(decode_base64_strict("YWI=", 1024).unwrap(), b"ab");
        assert_eq!(decode_base64_strict("YWJj", 1024).unwrap(), b"abc");
        assert!(decode_base64_strict("abc", 1024).is_err());
        assert!(decode_base64_strict("====", 1024).is_err());
        assert!(decode_base64_strict("YW=j", 1024).is_err());
        assert!(decode_base64_strict("RGVzazJEIENBRA==", 5).is_err());

        let dir = std::env::temp_dir().join(format!("desk2d-save-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let dest = dir.join("exported.dxf");
        write_file_safe(&dest, b"0\nEOF\n").expect("initial write");
        assert_eq!(std::fs::read(&dest).expect("read 1"), b"0\nEOF\n");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o600))
                .expect("set 0600");
        }

        write_file_safe(&dest, b"0\nSECTION\n0\nEOF\n").expect("overwrite");
        assert_eq!(std::fs::read(&dest).expect("read 2"), b"0\nSECTION\n0\nEOF\n");

        // Streamed save: chunks land in a temporary file; abort leaves the destination untouched,
        // commit replaces it with exactly the written bytes and removes the temporary file.
        let mut aborted = open_save_sink(&dest).expect("open sink");
        assert_eq!(streamed_save_limit(std::path::Path::new("big.DXF")), (2usize << 30) - 1);
        assert_eq!(streamed_save_limit(std::path::Path::new("big.dxf.f2d")), 1usize << 30);
        write_save_sink(&mut aborted, b"partial").expect("chunk");
        abort_save_sink(aborted);
        assert_eq!(std::fs::read(&dest).expect("read 3"), b"0\nSECTION\n0\nEOF\n");
        let mut streamed = open_save_sink(&dest).expect("open sink 2");
        for chunk in [&b"0\nSECTION\n"[..], &b"2\nENTITIES\n"[..], &b"0\nENDSEC\n0\nEOF\n"[..]] {
            write_save_sink(&mut streamed, chunk).expect("chunk");
        }
        assert_eq!(streamed.written, 36);
        let confirmed = SaveTarget::written(dest.clone(), streamed.hash.finish());
        commit_save_sink(streamed).expect("commit");
        confirmed.verify().expect("chunk boundaries must not change the fingerprint");
        let mut next = open_save_sink(&dest).unwrap();
        next.guard = Some(confirmed);
        write_save_sink(&mut next, b"old version").unwrap();
        std::fs::write(&dest, b"external revision").unwrap();
        assert!(commit_save_sink(next).is_err());
        assert_eq!(std::fs::read(&dest).unwrap(), b"external revision");
        write_file_safe(&dest, b"0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n").unwrap();
        assert_eq!(
            std::fs::read(&dest).expect("read 4"),
            b"0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n"
        );
        let leftovers = std::fs::read_dir(&dir)
            .expect("list")
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with(".desk2d-save-"))
            .count();
        assert_eq!(leftovers, 0, "streamed save must not leave temporary files behind");

        // A short streamed save is refused on commit and leaves the destination untouched.
        let mut short = open_save_sink(&dest).expect("open sink 3");
        write_save_sink(&mut short, b"0\nSECTION\n").expect("chunk");
        let refused = finish_streamed_save(
            StreamedSave { sink: short, window: "main".into(), expected_bytes: 36, remember_origin: None, remember_key: None },
            true,
        );
        assert!(refused.is_err(), "incomplete streamed save must not be committed");
        assert_eq!(
            std::fs::read(&dest).expect("read 5"),
            b"0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n"
        );

        // Saves abandoned by a reloaded/closed window are discarded per window, or all on exit.
        let saves = StreamedSavesState::default();
        for (token, window) in [(1u64, "main"), (2, "main"), (3, "other")] {
            let mut sink = open_save_sink(&dest).expect("open abandoned sink");
            write_save_sink(&mut sink, b"partial").expect("chunk");
            saves.saves.lock().unwrap().insert(
                token,
                StreamedSave { sink, window: window.into(), expected_bytes: 99, remember_origin: None, remember_key: None },
            );
        }
        saves.abort_unfinished(Some("main"));
        assert_eq!(saves.saves.lock().unwrap().keys().copied().collect::<Vec<_>>(), vec![3]);
        saves.abort_unfinished(None);
        assert!(saves.saves.lock().unwrap().is_empty());
        let leftovers = std::fs::read_dir(&dir)
            .expect("list")
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with(".desk2d-save-"))
            .count();
        assert_eq!(leftovers, 0, "abandoned streamed saves must not leave temporary files behind");
        assert_eq!(
            std::fs::read(&dest).expect("read 6"),
            b"0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n"
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&dest).expect("meta").permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "overwrite must preserve restrictive Unix mode");
        }

        // Verify enqueue_opened_cad_paths filters unsupported extensions & preserves FIFO order
        let txt_path = dir.join("ignore.txt");
        let second_dxf = dir.join("second.dxf");
        std::fs::write(&txt_path, b"not cad").expect("write txt");
        std::fs::write(&second_dxf, b"0\nEOF\n").expect("write second dxf");
        let pending = PendingFilesState(Mutex::new(Vec::new()));
        let added = enqueue_opened_cad_paths(
            &pending,
            vec![dest.clone(), txt_path.clone(), second_dxf.clone()],
        );
        assert_eq!(added, 2);
        let queued = pending.0.lock().unwrap();
        assert_eq!(*queued, vec![dest.clone(), second_dxf.clone()]);
        drop(queued);

        let _ = std::fs::remove_file(&txt_path);
        let _ = std::fs::remove_file(&second_dxf);
        let _ = std::fs::remove_file(&dest);
        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn msix_package_detection_and_store_url_allowlist_are_strict() {
        assert!(is_msix_windows_apps_path(
            r"C:\Program Files\WindowsApps\Desk2D.Desk2D_0.99.10.0_x64__abc123\desk2d.exe"
        ));
        assert!(is_msix_windows_apps_path(
            "C:/Program Files/WindowsApps/Desk2D.Desk2D_0.99.10.0_x64__abc123/desk2d.exe"
        ));
        assert!(!is_msix_windows_apps_path(r"C:\Program Files\Desk2D\desk2d.exe"));
        assert!(!is_msix_windows_apps_path(r"D:\Portable\Desk2D\desk2d.exe"));
        // Cargo test binary runs unpackaged
        assert!(!is_running_as_msix_package());

        // Microsoft Store allowlist: only Desk2D Store ID 9PDX50LBDZB5
        assert!(is_allowed_external_url(
            "ms-windows-store://pdp/?productid=9PDX50LBDZB5"
        ));
        assert!(is_allowed_external_url(
            "ms-windows-store://pdp/?productid=9pdx50lbdzb5"
        ));
        assert!(is_allowed_external_url(
            "https://apps.microsoft.com/detail/9PDX50LBDZB5"
        ));
        assert!(is_allowed_external_url(
            "https://apps.microsoft.com/detail/9pdx50lbdzb5?hl=en-US&gl=DK"
        ));

        // Reject other Store apps, arbitrary protocols, and traversal attempts
        assert!(!is_allowed_external_url(
            "ms-windows-store://pdp/?productid=9OTHERAPP000"
        ));
        assert!(!is_allowed_external_url(
            "ms-windows-store://pdp/?productid=9PDX50LBDZB5&extra=1"
        ));
        assert!(!is_allowed_external_url(
            "https://apps.microsoft.com/detail/9OTHERAPP000"
        ));
        assert!(!is_allowed_external_url(
            "https://apps.microsoft.com/detail/9PDX50LBDZB5/../other"
        ));
        assert!(!is_allowed_external_url("https://apps.microsoft.com/home"));
    }

    #[test]
    fn desk2d_no_telemetry_env_parser_handles_truthy_and_falsy_values() {
        assert!(is_telemetry_disabled_by_env_value(Some("1")));
        assert!(is_telemetry_disabled_by_env_value(Some("true")));
        assert!(is_telemetry_disabled_by_env_value(Some(" TRUE ")));
        assert!(is_telemetry_disabled_by_env_value(Some("yes")));
        assert!(is_telemetry_disabled_by_env_value(Some("on")));

        assert!(!is_telemetry_disabled_by_env_value(None));
        assert!(!is_telemetry_disabled_by_env_value(Some("")));
        assert!(!is_telemetry_disabled_by_env_value(Some("0")));
        assert!(!is_telemetry_disabled_by_env_value(Some("false")));
        assert!(!is_telemetry_disabled_by_env_value(Some("no")));
        assert!(!is_telemetry_disabled_by_env_value(Some("off")));
    }

    #[test]
    fn windows_install_dir_comparison_scopes_instance_probe_safely() {
        // Same installation directory (case, slash, and Win32 extended-length prefix variants)
        assert!(same_windows_install_dir(
            r"C:\Program Files\Desk2D\desk2d.exe",
            r"c:\program files\desk2d\desk2d.exe"
        ));
        assert!(same_windows_install_dir(
            r"\\?\C:\Program Files\Desk2D\desk2d.exe",
            r"C:\Program Files\Desk2D\desk2d.exe"
        ));
        assert!(same_windows_install_dir(
            r"\??\C:\Program Files\Desk2D\desk2d.exe",
            "C:/Program Files/Desk2D/desk2d.exe"
        ));
        assert!(same_windows_install_dir(
            r"\\?\UNC\fileserver\apps\Desk2D\desk2d.exe",
            r"\\fileserver\apps\Desk2D\desk2d.exe"
        ));

        // Different installation directories (e.g. Program Files vs per-user vs dev worktree) must NOT collide
        assert!(!same_windows_install_dir(
            r"C:\Program Files\Desk2D\desk2d.exe",
            r"D:\Builds\Desk2D\target\release\desk2d.exe"
        ));
        assert!(!same_windows_install_dir(
            r"C:\Program Files\Desk2D\desk2d.exe",
            r"D:\LocalApps\Desk2D\desk2d.exe"
        ));
        assert!(!same_windows_install_dir(
            r"C:\Program Files\Desk2D\desk2d.exe",
            r"C:\Program Files\Desk2D-Portable\desk2d.exe"
        ));

        // Fail-closed: missing or unresolvable directory treats the other process as same install
        assert!(same_windows_install_dir(
            r"C:\Program Files\Desk2D\desk2d.exe",
            "desk2d.exe"
        ));
        assert!(same_windows_install_dir(
            "",
            r"C:\Program Files\Desk2D\desk2d.exe"
        ));
        assert!(same_windows_install_dir(
            r"C:\Program Files\Desk2D\desk2d.exe",
            ""
        ));

        // Live probe on the test runner itself must succeed and never count unrelated desk2d.exe installs
        let live = probe_running_desk2d_instances();
        assert!(!live.probe_failed);
        assert_eq!(live.total_count, 1);
        assert_eq!(live.same_session_count, 1);
        assert_eq!(live.other_session_count, 0);
    }

    /// The test binary is never patched by the Tauri bundler, exactly like a dev build
    /// (`cargo run`, `tauri dev`, a bare target/release exe). Without a sure signal the
    /// install kind must be `unknown`, never a guess such as `nsis`. Not on macOS: there
    /// tauri-utils always reports `App` for the running binary, so it is always `macos`.
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn unpatched_binary_reports_unknown_bundle_kind() {
        if std::env::var_os("APPIMAGE").is_none() {
            assert_eq!(detect_desktop_bundle_kind(), ("unknown", false));
        }
    }

    #[test]
    fn sure_signals_keep_their_install_kind() {
        use tauri::utils::config::BundleType;
        // Store identity wins over any bundle marker.
        assert_eq!(bundle_kind_from_signals(true, Some(BundleType::Nsis), false), ("msix", false));
        assert_eq!(bundle_kind_from_signals(true, None, false), ("msix", false));
        assert_eq!(bundle_kind_from_signals(false, Some(BundleType::Nsis), false), ("nsis", true));
        assert_eq!(bundle_kind_from_signals(false, Some(BundleType::Msi), false), ("msi", false));
        assert_eq!(bundle_kind_from_signals(false, Some(BundleType::App), false), ("macos", true));
        assert_eq!(bundle_kind_from_signals(false, Some(BundleType::Dmg), false), ("macos", true));
        assert_eq!(bundle_kind_from_signals(false, Some(BundleType::AppImage), false), ("appimage", true));
        assert_eq!(bundle_kind_from_signals(false, Some(BundleType::Deb), false), ("deb", false));
        assert_eq!(bundle_kind_from_signals(false, Some(BundleType::Rpm), false), ("deb", false));
        assert_eq!(bundle_kind_from_signals(false, None, true), ("appimage", true));
    }

    #[test]
    fn missing_bundle_marker_is_unknown_not_nsis() {
        assert_eq!(bundle_kind_from_signals(false, None, false), ("unknown", false));
    }
}
