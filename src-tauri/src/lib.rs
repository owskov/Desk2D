// Free2dCad Desktop Core (GPL-3.0-or-later)
// Multi-instance friendly: each launched process runs an independent CAD window
// with its own sessionStorage instanceId and isolated per-window autosave slot.

use serde::Serialize;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::State;

/// Maximum file size (64 MiB) accepted from CLI file-association launch arguments.
const MAX_OPEN_FILE_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Serialize)]
pub struct PendingOpenFile {
    pub name: String,
    pub bytes: Vec<u8>,
}

struct PendingFilesState(Mutex<Vec<PathBuf>>);

fn is_supported_cad_file(path: &std::path::Path) -> bool {
    let ext = match path.extension().and_then(|e| e.to_str()) {
        Some(s) => s.to_ascii_lowercase(),
        None => return false,
    };
    matches!(ext.as_str(), "f2d" | "dwt" | "dxf" | "dwg" | "pdf")
}

#[tauri::command]
fn take_pending_open_files(state: State<'_, PendingFilesState>) -> Vec<PendingOpenFile> {
    let paths = {
        let mut guard = match state.0.lock() {
            Ok(g) => g,
            Err(_) => return Vec::new(),
        };
        std::mem::take(&mut *guard)
    };

    let mut out = Vec::new();
    for path in paths {
        let meta = match std::fs::metadata(&path) {
            Ok(m) if m.is_file() && m.len() <= MAX_OPEN_FILE_BYTES => m,
            _ => continue,
        };
        let _ = meta;
        let name = match path.file_name().and_then(|n| n.to_str()) {
            Some(s) if !s.is_empty() => s.to_string(),
            _ => continue,
        };
        if let Ok(bytes) = std::fs::read(&path) {
            out.push(PendingOpenFile { name, bytes });
        }
    }
    out
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_files: Vec<PathBuf> = std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .filter(|p| is_supported_cad_file(p) && p.is_file())
        .collect();

    tauri::Builder::default()
        .manage(PendingFilesState(Mutex::new(initial_files)))
        .invoke_handler(tauri::generate_handler![take_pending_open_files])
        .run(tauri::generate_context!())
        .expect("error while running Free2dCad desktop application");
}
