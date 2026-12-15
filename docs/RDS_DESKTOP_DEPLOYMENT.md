# Desk2D — Desktop App & Windows RDS Multi-Instance Deployment Guide

Desk2D is a **strictly 2D**, local-first, open-source (`GPL-3.0-or-later` source; combined distributions under `GPL-3.0`) 2D CAD drafting studio. It can be run as a standalone desktop application (without browser tabs or address bar) and supports **multiple simultaneous instances** — both multiple windows per user and many concurrent users on a **Windows Remote Desktop Services (RDS / Terminal Server)** host.

---

## Choosing an installation on a remote desktop

On Windows Server 2022, RDS or Citrix, check which installation methods are allowed for your account. Access to the Microsoft Store can vary by host. If the Store button does nothing, expand **Remote desktop, server or no Store?** on the download page. The site cannot confirm whether Store opened. Its help prompt never initiates another download.

- For one user, download the Windows x64 EXE if permitted. Choose **Just for me**. **Advanced options** lets you change the destination. The initial local checks cover Windows, the session, WebView2 and installed copies. Setup checks the selected folder and available space before proceeding. A missing WebView2 runtime may require an internet connection and additional space. Windows can still request elevation or restrict execution.
- Setup uses Danish on Danish Windows or with a Danish regional format. On an English RDS host, use **Dansk** on the first page to reopen setup in Danish. An ordinary interactive launch also accepts a single `/LANG=da` or `/LANG=en` argument. A language change restarts the guide before installation.
- **Open Desk2D** is available for a matching personal EXE when setup runs without elevation and detects WebView2. Setup compares the installed executable with its bundled copy and checks again when clicked. The match is local to this package. It does not check for a newer release online. If the shortcut is unavailable, you can still start an existing copy from Windows or continue to the repair options.
- Keep an existing installation on its original channel. Use the Store library for Store updates and the original deployment tool for MSI. For an EXE, keep the same scope and select the in-place update or repair option. A Store installation belongs to the current account and its package version can differ from the desktop version number.
- For a shared copy, schedule maintenance and have users save and close that copy in every session, including disconnected sessions. Use your organisation’s MSI deployment process or **Everyone on this computer** with administrator rights. The EXE setup and its uninstaller stop when the target is busy. They never ask Restart Manager to terminate an application. Another account’s separate install path is independent. Check the rules of your MSI management tool separately.
- If the EXE is blocked, keep Windows security protections enabled. Use [the browser edition](https://desk2d.com/app/) where permitted or ask the administrator for an approved package. An unsigned direct installer may trigger warnings. Compare the SHA-256 with the published checksum before running it.

The page recommends a platform locally when the browser supplies enough information. Server and remote-session checks run inside the Windows installer. They do not inspect drawings or send machine details to the website.

## 1. Three Ways to Run Desk2D as a Desktop App

| Mode | Best For | Multi-Instance on RDS | Build Requirements |
| --- | --- | --- | --- |
| **A. Zero-Dependency Windows RDS App Launcher (`desktop/`)** | Immediate RDS RemoteApp or desktop deployment today | Yes — isolated `%LOCALAPPDATA%\Desk2D` profile, deterministic per-SID fallback port, and same-session loopback verification | None beyond `npm run build` (uses built-in PowerShell + Microsoft Edge) |
| **B. Installable PWA (`public/manifest.webmanifest` + `public/sw.js`)** | Intranet/HTTPS deployment with full offline DWG/DXF/PDF support | Yes — each PWA window gets its own `sessionStorage` instance ID & autosave slot | Static HTTPS (or `localhost`) web server serving `dist/` |
| **C. Native Tauri 2 Desktop App (`src-tauri/`)** | Native `.exe` / `.msi` / `.nsis` installer with Windows Explorer `.dwg`/`.dxf`/`.f2d` file associations | Yes — no single-instance lock; per-user `%LOCALAPPDATA%\Desk2D\WebView2` profile | Rust toolchain (`rustup`), MSVC C++ Build Tools, WebView2 Runtime |

---

## 2. How Multi-Instance Autosave & RDS Security Work

Every Desk2D window (whether launched via RDS RemoteApp, Tauri 2, Edge `--app`, or PWA) uses the per-window autosave engine in `src/libs/core/instanceAutosave.ts`:

1. **Per-window `instanceId` (`sessionStorage`):** Every open window gets a unique instance ID that survives in-window reloads while staying completely distinct from every other open window.
2. **Per-window storage slot (`localStorage` / `IndexedDB`):** Dirty drawings are saved in per-instance slots (with automatic IndexedDB spill for heavy drawings), so two open Desk2D windows **never overwrite each other's drafts**.
3. **Live-window heartbeat & Web Locks reconciliation:** Active windows maintain a heartbeat and hold an exclusive `navigator.locks` lock so another open window will **never** mistakenly offer a live sibling window's work as a crash-recovery snapshot.
4. **Crash recovery (`Restore Autosave`):** If a window or RDS session disconnects unexpectedly, the next window opened by that user detects the stale/unlocked slot and offers **Restore Autosave**.
5. **Per-user RDS isolation & deterministic loopback ports:**
   - `desktop/Launch-Desk2D-App.ps1` stores all per-user data under `%LOCALAPPDATA%\Desk2D\EdgeApp` and `src-tauri/src/main.rs` stores WebView2 profiles under `%LOCALAPPDATA%\Desk2D\WebView2`, so read-only `C:\Program Files\Desk2D` installs work cleanly for non-admin RDS users.
   - If the default port (`42741` App / `42740` Web) is already occupied by another RDS user, `Launch-Desk2D-App.ps1` binds a **deterministic per-SID port** (`42800–47599`) so each RDS user retains a stable `127.0.0.1` origin and never loses `localStorage` autosaves across restarts.
   - Sensitive loopback endpoints (`/__file-associations`, `/__open-default-apps`, `/__open_file`) enforce Host, Origin, `Sec-Fetch-Site`, same-Windows-session TCP ownership verification (`GetExtendedTcpTable`), file-type/64 MiB size limits, and cryptographic instance-probe verification on server reuse.

---

## 3. Option A — Zero-Dependency Windows RDS App Launcher (`desktop/`)

Works immediately on any Windows 10/11 or Windows Server 2019/2022/2025 RDS host with Microsoft Edge installed (zero Rust/MSVC toolchain required).

### Build once & copy to the RDS host
```powershell
npm.cmd install
npm.cmd run build
```
Copy `dist/` and `desktop/` to a shared read-only folder on the RDS server, for example:
- `C:\Program Files\Desk2D\dist\`
- `C:\Program Files\Desk2D\desktop\Desk2D-App.cmd`
- `C:\Program Files\Desk2D\desktop\Desk2D-Web.cmd`
- `C:\Program Files\Desk2D\desktop\Launch-Desk2D-App.ps1`
- `C:\Program Files\Desk2D\desktop\Register-FileAssociations.ps1`
- `C:\Program Files\Desk2D\desktop\Install-StartMenu-Shortcuts.ps1`

### Windows File Associations (`.dwg`, `.dxf`, `.f2d`, `.dwt`)
- On startup (when launched via the Start Menu App or Web launcher), Desk2D offers to register itself as the per-user default app for `.dwg`, `.dxf`, `.f2d`, and `.dwt` files (no Administrator rights required) and keeps asking until you tick **Don't ask again**.
- You can manage file associations and toggle the startup prompt anytime under **Settings (`OPTIONS`) → Windows Default App & File Associations**, or run `DEFAULTAPPS` from the Command Line.
- For scripted/RDS login setup:
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\desktop\Register-FileAssociations.ps1 -Extensions .dwg,.dxf,.f2d,.dwt
  ```
  (Use `-Status` to inspect or `-UnregisterAll` to cleanly restore previous handlers.)

### Create Windows Start Menu shortcuts (App & Web editions)
Run once to add **Desk2D (App)** and **Desk2D (Web)** under **Start Menu → Desk2D**:
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\desktop\Install-StartMenu-Shortcuts.ps1
```
Optional flags:
- `-AllUsers` — install into `%ProgramData%\Microsoft\Windows\Start Menu\Programs\Desk2D` (requires Administrator)
- `-IncludeDesktop` — also create shortcuts on the Desktop
- `-WebUrl "https://..."` — point **Desk2D (Web)** to a hosted URL instead of the local `dist/` loopback server
- `-Uninstall` — remove the installed shortcuts

### Publish as a Windows RDS RemoteApp
1. Open **Server Manager → Remote Desktop Services → Collections → <Your Collection> → RemoteApp Programs → Publish RemoteApp Programs**.
2. Point the RemoteApp executable to:
   - **Path:** `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`
   - **Command-line parameters:** `-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\Program Files\Desk2D\desktop\Launch-Desk2D-App.ps1"`
   - (Or publish `C:\Program Files\Desk2D\desktop\Desk2D-App.cmd` directly.)
3. To open a drawing via file association or command line:
   ```cmd
   "C:\Program Files\Desk2D\desktop\Desk2D-App.cmd" "D:\Projects\FloorPlan.dwg"
   ```

### Smoke-test the launcher locally (without opening a window)
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\desktop\Launch-Desk2D-App.ps1 -SmokeTest
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\desktop\Launch-Desk2D-App.ps1 -Web -SmokeTest
```
This binds `127.0.0.1:0`, verifies HTTP 200 for `/`, `/manifest.webmanifest`, `/__health`, `/__file-associations`, and the LibreDWG `.wasm` asset (`application/wasm` + `\0asm` header), validates CSP, CSRF, Origin, and Host guards, and exits cleanly.

---

## 4. Option B — Installable Offline PWA (`public/manifest.webmanifest` + `public/sw.js`)

1. Host `dist/` over HTTPS (or `http://localhost:<port>`).
2. `vite.config.ts` stamps `dist/sw.js` with a deterministic build hash and precaches the app shell + GNU LibreDWG WebAssembly binary.
3. Users click **Install Desk2D** in Edge/Chrome to install a standalone desktop window with full offline `.f2d`, `.dxf`, `.dwg`, `.pdf`, and `.svg` support.

---

## 5. Option C — Native Tauri 2 Desktop App (`src-tauri/`)

The repository includes a `GPL-3.0-or-later` **Tauri 2** desktop configuration in `src-tauri/`:
- **Multi-instance enabled by design** (no single-instance plugin).
- **Per-user WebView2 storage** (`WEBVIEW2_USER_DATA_FOLDER=%LOCALAPPDATA%\Desk2D\WebView2`) configured in `src-tauri/src/main.rs` for read-only `Program Files` RDS installs.
- **Native file associations** for `.f2d`, `.dwt`, `.dxf`, and `.dwg` wired to `take_pending_open_files` in `src-tauri/src/lib.rs` and `src/App.tsx`.
  The native host streams associated DXFs above 12 MiB in 4 MiB binary chunks. File associations, File → Open and drag and drop ask before reading a DXF over 1 GiB. The reader needs one contiguous buffer, so files must be smaller than 2 GiB. Desk2D checks available Windows memory and renderer heap where supported. The estimate can stop an import earlier, and drawing complexity can still limit import. Streamed desktop DXF saves must be smaller than 2 GiB. Other desktop saves are limited to 1 GiB. Other native file types and the RDS loopback launcher retain the 64 MiB limit.
- **MSI (WiX) and NSIS (`installMode: "both"`)** bundle configuration in `src-tauri/tauri.conf.json`.

### Building native `.exe` / `.msi` / `.nsis` installers (on a machine with Rust + MSVC Build Tools)
1. Install prerequisites:
   - [Rustup](https://rustup.rs/) (Rust `>= 1.77.2`)
   - Visual Studio C++ Build Tools (Desktop development with C++)
   - Microsoft Edge WebView2 Runtime (verify availability on the target host)
2. Install the Tauri CLI once:
   ```powershell
   cargo install tauri-cli --version "^2"
   ```
3. Build the Windows installers:
   ```powershell
   cargo tauri build
   ```
   Output installers are generated under `src-tauri/target/release/bundle/msi/` and `src-tauri/target/release/bundle/nsis/`.
