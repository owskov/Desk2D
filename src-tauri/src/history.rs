//! Per-user recovery copies. A caller can only select an entry listed by this host.
use crate::{pending_dxf, SaveTarget};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

pub fn is_drawing(p: &Path) -> bool {
    matches!(
        p.extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "dwg" | "dxf" | "f2d"
    )
}

pub fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("DrawingHistory-v1"))
}

#[derive(Serialize, Debug)]
pub struct Revision {
    id: String,
    name: String,
    time: u64,
    size: u64,
    original: bool,
    #[serde(skip)]
    path: PathBuf,
}

fn directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
}

fn list(dir: &Path) -> Result<Vec<Revision>, String> {
    let mut entries = vec![];
    if !dir.try_exists().map_err(|e| e.to_string())? {
        return Ok(entries);
    }
    if !directory(dir) {
        return Err("Invalid recovery folder".into());
    }
    for item in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let id = item.file_name().to_string_lossy().to_string();
        if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) || !directory(&item.path())
        {
            continue;
        }
        let Ok(files) = fs::read_dir(item.path()) else {
            continue;
        };
        for f in files.flatten() {
            if !is_drawing(&f.path()) {
                continue;
            }
            let Ok(m) = fs::symlink_metadata(f.path()) else {
                continue;
            };
            if !m.is_file() {
                continue;
            }
            let Ok(time) = u64::from_str_radix(&id[..16], 16) else {
                continue;
            };
            entries.push(Revision {
                id: id.clone(),
                name: f.file_name().to_string_lossy().into_owned(),
                time,
                size: m.len(),
                original: false,
                path: f.path(),
            });
            break;
        }
    }
    entries.sort_by(|a, b| b.id.cmp(&a.id));
    let mut seen = std::collections::HashSet::new();
    for e in entries.iter_mut().rev() {
        e.original = seen.insert(e.id[16..48].to_owned());
    }
    Ok(entries)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn prune(dir: &Path, current: &str, limit: u64) -> Result<(), String> {
    let mut entries = list(dir)?;
    // Reserve room for the first copy and the most recent copy of each file first.
    entries.sort_by_key(|e| {
        if e.id == current {
            0
        } else if e.original {
            1
        } else {
            2
        }
    });
    let mut left = limit;
    for e in entries {
        if e.id != current && (e.size > left || now().saturating_sub(e.time) > 30 * 86400000) {
            let _ = fs::remove_file(&e.path);
            let _ = fs::remove_dir(dir.join(e.id));
        } else {
            left = left.saturating_sub(e.size)
        }
    }
    Ok(())
}

pub fn protect(dir: &Path, target: &SaveTarget, limit: u64) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    let path = &target.path;
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.permissions().readonly() {
        return Err("Read-only drawing. Use Save As.".into());
    }
    if meta.len() > limit {
        return Err("Drawing exceeds the recovery limit. Increase the limit or use Save As.".into());
    }
    let stamp = now();
    let hash = Sha256::digest(path.as_os_str().as_encoded_bytes());
    let key = u128::from_le_bytes(hash[..16].try_into().unwrap());
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .subsec_nanos();
    let id = format!(
        "{stamp:016x}{key:032x}{:08x}{nonce:08x}",
        std::process::id()
    );
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    if !directory(dir) {
        return Err("Invalid recovery directory".into());
    }
    let folder = dir.join(format!(".pending-{id}"));
    fs::create_dir(&folder).map_err(|e| e.to_string())?;
    let backup = folder.join(path.file_name().ok_or("Missing drawing name")?);
    let result = (|| -> Result<(), String> {
        let mut src = fs::File::open(path).map_err(|e| e.to_string())?;
        let mut dest = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&backup)
            .map_err(|e| e.to_string())?;
        std::io::copy(&mut src, &mut dest).map_err(|e| e.to_string())?;
        dest.sync_all().map_err(|e| e.to_string())?;
        drop(dest);
        let mut expected = target.clone();
        expected.path = backup.clone();
        expected.verify()?;
        fs::rename(&folder, dir.join(&id)).map_err(|e| e.to_string())?;
        prune(dir, &id, limit)
    })();
    if result.is_err() {
        let _ = fs::remove_file(backup);
        let _ = fs::remove_dir(folder);
    }
    result
}

#[tauri::command]
pub async fn drawing_versions(app: tauri::AppHandle) -> Result<Vec<Revision>, String> {
    let dir = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || list(&dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn read_drawing_version(
    app: tauri::AppHandle,
    id: String,
) -> Result<pending_dxf::Entry, String> {
    let dir = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let v = list(&dir)?
            .into_iter()
            .find(|e| e.id == id)
            .ok_or("Version unavailable")?;
        Ok(app.state::<pending_dxf::Reads>().register_history(&v.path))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
#[path = "history_tests.rs"]
mod tests;
