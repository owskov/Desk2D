// Free2dCad Desktop Shell (GPL-3.0-or-later)
// Multi-instance Windows RDS-safe entrypoint (NO single-instance lock).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // On Windows RDS / Terminal Servers where the binary lives in read-only Program Files,
    // point WebView2 user-data storage to the current user's isolated %LOCALAPPDATA% folder
    // (unless an RDS administrator has already configured WEBVIEW2_USER_DATA_FOLDER).
    #[cfg(target_os = "windows")]
    {
        if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
            if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
                let mut dir = std::path::PathBuf::from(local_app_data);
                dir.push("Free2dCad");
                dir.push("WebView2");
                let _ = std::fs::create_dir_all(&dir);
                std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", dir);
            }
        }
    }

    free2dcad_lib::run();
}
