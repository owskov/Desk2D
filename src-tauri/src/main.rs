// Desk2D Desktop Shell (GPL-3.0-or-later)
// Multi-instance Windows RDS-safe entrypoint (NO single-instance lock).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `desk2d --mcp-connect <app>`: add Desk2D to an AI app's MCP settings. No window, no WebView.
    if let Some(cli) = desk2d_lib::mcp_connect::parse_connect_cli(std::env::args_os().skip(1)) {
        std::process::exit(desk2d_lib::mcp_connect::run_connect_cli(cli));
    }

    // `desk2d --mcp`: stdio front for AI apps (Model Context Protocol). No window, no WebView.
    if let desk2d_lib::mcp::McpCliMode::Front(opts) = desk2d_lib::mcp::parse_mcp_cli(std::env::args_os().skip(1)) {
        std::process::exit(desk2d_lib::mcp::run_front(opts));
    }

    // On Windows RDS / Terminal Servers where the binary lives in read-only Program Files,
    // point WebView2 user-data storage to the current user's isolated %LOCALAPPDATA% folder
    // (unless an RDS administrator has already configured WEBVIEW2_USER_DATA_FOLDER).
    #[cfg(target_os = "windows")]
    {
        if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
            if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
                let mut dir = std::path::PathBuf::from(local_app_data);
                dir.push("Desk2D");
                dir.push("WebView2");
                let _ = std::fs::create_dir_all(&dir);
                std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", dir);
            }
        }
    }

    desk2d_lib::run();
}
