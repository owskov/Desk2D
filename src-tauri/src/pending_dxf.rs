//! File associations only. The webview can consume a queued file, never supply a path.
use serde::Serialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::State;

const INLINE_DXF: u64 = 12 * 1024 * 1024;
// Keep in sync with DXF_BUFFER_LIMIT in dxfPreflight.ts. Larger files never get a read token.
pub(super) const DXF_BUFFER_LIMIT: u64 = 2 * 1024 * 1024 * 1024;
const CHUNK: u64 = 4 * 1024 * 1024;
static NEXT: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize)]
#[serde(untagged)]
pub enum Entry {
    Inline(super::PendingOpenFile),
    Stream { name: String, size: u64, token: u64 },
    TooLarge { name: String, size: u64, error: &'static str },
    Failed { name: String, error: &'static str },
}

struct Source {
    file: File,
    remaining: u64,
}

#[derive(Clone, Default)]
pub struct Reads(Arc<Mutex<HashMap<u64, Source>>>);

impl Reads {
    pub fn register(&self, path: &Path) -> Entry {
        self.register_inner(path,false)
    }

    pub fn register_history(&self,path:&Path)->Entry {
        self.register_inner(path,true)
    }

    fn register_inner(&self,path:&Path,history:bool)->Entry {
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let failed = || Entry::Failed {
            name: name.clone(),
            error: "unreadable",
        };
        if !history && !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("dxf")) {
            return super::read_bounded_cad_file(path)
                .map(Entry::Inline)
                .unwrap_or_else(failed);
        }
        let Ok(mut file) = File::open(path) else { return failed() };
        let Ok(meta) = file.metadata() else { return failed() };
        let size = meta.len();
        if !meta.is_file() {
            return failed();
        }
        if size >= DXF_BUFFER_LIMIT {
            return Entry::TooLarge { name, size, error: "too-large" };
        }
        if !history && size <= INLINE_DXF {
            let mut bytes = vec![0; size as usize];
            if file.read_exact(&mut bytes).is_err()
                || file.metadata().map(|m| m.len()).ok() != Some(size)
            {
                return failed();
            }
            return Entry::Inline(super::PendingOpenFile { name, bytes });
        }
        let token = NEXT.fetch_add(1, Ordering::Relaxed);
        let Ok(mut sources) = self.0.lock() else { return failed() };
        sources.insert(token, Source { file, remaining: size });
        Entry::Stream { name, size, token }
    }

    pub fn clear(&self) {
        if let Ok(mut sources) = self.0.lock() {
            sources.clear();
        }
    }

    fn close(&self, token: u64) {
        if let Ok(mut sources) = self.0.lock() {
            sources.remove(&token);
        }
    }

    fn next(&self, token: u64) -> Result<Vec<u8>, String> {
        let mut sources = self.0.lock().map_err(|_| "File queue unavailable")?;
        let src = sources.get_mut(&token).ok_or("File is no longer queued")?;
        let mut bytes = vec![0; src.remaining.min(CHUNK) as usize];
        let result = src.file.read_exact(&mut bytes);
        src.remaining -= bytes.len() as u64;
        if result.is_err() || src.remaining == 0 {
            let mut src = sources.remove(&token).unwrap();
            if result.is_err() || src.file.read(&mut [0]).ok() != Some(0) {
                return Err("File changed or could not be read".into());
            }
        }
        Ok(bytes)
    }
}

/// A point-in-time budget, never a promise that a particular drawing will fit.
#[tauri::command]
pub fn available_import_memory() -> Option<u64> {
    #[cfg(windows)]
    {
        use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        let mut status = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        // SAFETY: status is writable and its length matches the Windows structure.
        unsafe { GlobalMemoryStatusEx(&mut status) }.ok()?;
        Some(status.ullAvailPhys.min(status.ullAvailPageFile))
    }
    #[cfg(not(windows))]
    None
}

#[tauri::command]
pub async fn read_pending_dxf(
    reads: State<'_, Reads>,
    token: u64,
) -> Result<tauri::ipc::Response, String> {
    let reads = reads.inner().clone();
    tauri::async_runtime::spawn_blocking(move || reads.next(token))
        .await
        .map_err(|_| "File read failed")?
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub fn close_pending_dxf(reads: State<'_, Reads>, token: u64) {
    reads.close(token);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn direct_dxf_is_bounded_and_cancel_is_per_file() {
        let queue = Reads::default();
        let path = std::env::temp_dir().join(format!("desk2d-stream-{}.DXF", std::process::id()));
        let file = File::create(&path).unwrap();
        let length = super::super::MAX_OPEN_FILE_BYTES + 7;
        file.set_len(length).unwrap();
        let Entry::Stream { token, size, .. } = queue.register(&path) else {
            panic!("expected stream")
        };
        assert_eq!(size, length);
        let Entry::Stream { token: other, .. } = queue.register(&path) else {
            panic!("expected second stream")
        };
        queue.close(other);
        assert!(queue.next(other).is_err());
        let mut read = 0;
        while read < size {
            let bytes = queue.next(token).unwrap();
            assert!(!bytes.is_empty() && bytes.len() <= CHUNK as usize);
            read += bytes.len() as u64;
        }
        assert_eq!(read, size);
        assert!(queue.next(token).is_err());
        let Entry::Stream { token, .. } = queue.register(&path) else {
            panic!("expected stream")
        };
        queue.clear();
        assert!(queue.next(token).is_err());
        let Entry::Stream { token, .. } = queue.register(&path) else {
            panic!("expected stream")
        };
        file.set_len(10).unwrap();
        assert!(queue.next(token).is_err());
        assert!(queue.next(token).is_err());
        assert!(matches!(queue.register(&path), Entry::Inline(_)));
        file.set_len(1024 * 1024 * 1024 + 1).unwrap();
        let Entry::Stream { token, .. } = queue.register(&path) else {
            panic!("a DXF over 1 GiB should await confirmation")
        };
        queue.close(token);
        assert!(queue.next(token).is_err());
        file.set_len(DXF_BUFFER_LIMIT).unwrap();
        assert!(matches!(queue.register(&path), Entry::TooLarge { size: DXF_BUFFER_LIMIT, .. }));
        assert!(queue.0.lock().unwrap().is_empty());
        drop(file);
        std::fs::remove_file(path).unwrap();
    }
}
