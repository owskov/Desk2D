//! Optional desktop export via the user's installed AutoCAD Core Console.
//! The caller supplies drawing data only. No path, script or command comes from IPC.

#[tauri::command]
pub async fn convert_dwg_2018(dxf: String) -> Result<tauri::ipc::Response, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || convert(&dxf))
            .await
            .map_err(|_| "DWG conversion interrupted".to_string())?
            .map(tauri::ipc::Response::new)
            .map_err(str::to_owned)
    }
    #[cfg(not(windows))]
    {
        let _ = dxf;
        Err("DWG 2018 conversion requires Windows".into())
    }
}

#[cfg(windows)]
fn convert(dxf: &str) -> Result<Vec<u8>, &'static str> {
    use std::{
        fs, os::windows::process::CommandExt, path::PathBuf,
        process::{Command, Stdio},
        time::{Duration, Instant},
    };
    const LIMIT: u64 = 128 * 1024 * 1024;
    if dxf.len() as u64 > LIMIT || !dxf.trim_end().ends_with("\nEOF") || dxf.contains('\0') {
        return Err("Invalid or oversized DXF");
    }
    let root = PathBuf::from(
        std::env::var_os("ProgramW6432")
            .or_else(|| std::env::var_os("ProgramFiles"))
            .ok_or("Missing Program Files")?,
    ).join("Autodesk");
    let exe = (2018..=2027).rev()
        .flat_map(|year| ["AutoCAD", "AutoCAD LT"].map(move |product| format!("{product} {year}")))
        .map(|dir| root.join(dir).join("accoreconsole.exe"))
        .find(|path| path.is_file())
        .ok_or("AutoCAD Core Console unavailable")?;
    let temp = tempfile::Builder::new()
        .prefix("desk2d-")
        .tempdir()
        .map_err(|_| "DWG temporary folder unavailable")?;
    let dir = temp.path();
    let input = dir.join("input.dxf");
    let script = dir.join("export.scr");
    let output = dir.join("result.dwg");
    fs::write(&input, dxf).map_err(|_| "Cannot stage DXF")?;
    fs::write(&script, b"_.SAVEAS\n2018\nresult.dwg\n_.QUIT\n_Y\n").map_err(|_| "Cannot stage conversion")?;
    let mut child = Command::new(exe).current_dir(dir)
        .arg("/i").arg(input).arg("/s").arg(script)
        .args(["/l", "en-US", "/isolate", "Desk2D"]).arg(dir.join("profile"))
        .creation_flags(0x08000000).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .spawn().map_err(|_| "Cannot start AutoCAD Core Console")?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return Err("DWG conversion failed"),
            Ok(None) if start.elapsed() < Duration::from_secs(90) => std::thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("DWG conversion interrupted");
            }
        }
    }
    let meta = fs::symlink_metadata(&output).map_err(|_| "Missing DWG output")?;
    if !meta.is_file() || !(128..=LIMIT).contains(&meta.len()) {
        return Err("Invalid DWG output");
    }
    let bytes = fs::read(output).map_err(|_| "Cannot read DWG")?;
    if !bytes.starts_with(b"AC1032") {
        return Err("Unexpected DWG version");
    }
    Ok(bytes)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn rejects_non_drawing_input() {
        assert!(convert("_.QUIT\n").is_err());
        assert!(convert("0\0\nEOF\n").is_err());
    }

    #[test]
    #[ignore = "Requires a licensed AutoCAD installation and a synthetic DXF fixture"]
    fn installed_console() {
        let path = std::path::PathBuf::from(std::env::var_os("DESK2D_DWG_FIXTURE").unwrap());
        let bytes = convert(&std::fs::read_to_string(&path).unwrap()).unwrap();
        std::fs::OpenOptions::new().write(true).create_new(true)
            .open(path.with_extension("dwg"))
            .and_then(|mut file| std::io::Write::write_all(&mut file, &bytes))
            .unwrap();
    }
}
