//! Paths come only from the OS file activation queue or real WebView2 File objects.
//! An opaque hint is not a write capability. Bind it only after matching the opened bytes.
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Default)]
pub(crate) struct SaveOrigins(Mutex<VecDeque<(String, PathBuf)>>);

impl SaveOrigins {
    pub fn remember(&self, id: &str, file: &Path) {
        if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) || !file.is_absolute() {
            return;
        }
        if file.parent().is_none() {
            return;
        }
        let Ok(mut entries) = self.0.lock() else {
            return;
        };
        entries.retain(|(key, _)| key != id);
        if entries.len() >= 512 {
            entries.pop_front();
        }
        entries.push_back((id.to_owned(), file.to_owned()));
    }

    fn file(&self, id: &str) -> Option<PathBuf> {
        let path = self
            .0
            .lock()
            .ok()?
            .iter()
            .find(|(key, _)| key == id)?
            .1
            .clone();
        Some(path)
    }

    pub fn directory(&self, id: &str) -> Option<PathBuf> {
        let path = self.file(id)?.parent()?.to_owned();
        path.is_dir().then_some(path)
    }
}

// Keep HTML file drop enabled for individual tools. Only real File objects
// carry a native path. A synthetic File or older runtime simply has no hint.
#[cfg(windows)]
pub(crate) fn install(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
    };
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows_core::{Interface, PWSTR};

    let app = window.app_handle().clone();
    let _ = window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };
        let mut token = 0;
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let Ok(extra) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() else {
                return Ok(());
            };
            let Ok(objects) = extra.AdditionalObjects() else {
                return Ok(());
            };
            let mut count = 0;
            if objects.Count(&mut count).is_err() || count != 1 {
                return Ok(());
            }
            let mut message = PWSTR::null();
            if args.TryGetWebMessageAsString(&mut message).is_err() {
                return Ok(());
            }
            let message = take_pwstr(message);
            let Some(id) = message.strip_prefix("desk2d-origin:") else {
                return Ok(());
            };
            let Ok(file) = objects
                .GetValueAtIndex(0)
                .and_then(|v| v.cast::<ICoreWebView2File>())
            else {
                return Ok(());
            };
            let mut path = PWSTR::null();
            if file.Path(&mut path).is_ok() {
                app.state::<SaveOrigins>()
                    .remember(id, Path::new(&take_pwstr(path)));
            }
            Ok(())
        }));
        let _ = core.add_WebMessageReceived(&handler, &mut token);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn folders_are_per_file_and_removed_directories_are_ignored() {
        let dirs = SaveOrigins::default();
        let a = "a".repeat(32);
        let b = "b".repeat(32);
        let temp = std::env::temp_dir();
        let other = std::env::current_dir().unwrap();
        dirs.remember(&a, &temp.join("test.dxf"));
        dirs.remember(&b, &other.join("test.dxf"));
        assert_eq!(dirs.directory(&a), Some(temp.clone()));
        assert_eq!(dirs.directory(&b), Some(other));
        dirs.remember(
            &a,
            &temp
                .join(format!("desk2d-absent-{}", std::process::id()))
                .join("test.dxf"),
        );
        assert_eq!(dirs.directory(&a), None);
        assert!(dirs.directory("unknown").is_none());
    }
}

#[tauri::command]
pub async fn bind_open_drawing(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    id: String,
    name: String,
    hashes: Vec<String>,
) -> Result<bool, String> {
    use tauri::Manager;
    let Some(path) = app.state::<SaveOrigins>().file(&id) else {
        return Ok(false);
    };
    if path.file_name().and_then(|n| n.to_str()) != Some(name.as_str())
        || !super::history::is_drawing(&path)
        || hashes.is_empty()
        || hashes.len() > 512
    {
        return Ok(false);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let target = super::save_target::Target::from_open(path, &hashes)?;
        app.state::<super::SavedDrawings>()
            .remember(window.label(), Some(id), target);
        Ok(true)
    })
    .await
    .map_err(|_| "File verification interrupted".to_string())?
}
