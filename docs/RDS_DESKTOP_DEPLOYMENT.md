# Free2dCad v3.0.0 — Desktop App & Windows RDS Multi-Instance Deployment Guide

Free2dCad v3.0.0 is a **strictly 2D**, local-first, open-source (`GPL-3.0-or-later`) 2D CAD drafting studio. It can be run as a standalone desktop application (without browser tabs or address bar) and supports **multiple simultaneous instances** — both multiple windows per user and many concurrent users on a **Windows Remote Desktop Services (RDS / Terminal Server)** host.

---

## 1. Three Ways to Run Free2dCad as a Desktop App

| Mode | Best For | Multi-Instance on RDS | Build Requirements |
| --- | --- | --- | --- |
| **A. Zero-Dependency Windows RDS App Launcher (`desktop/`)** | Immediate RDS RemoteApp or desktop deployment today | Yes — isolated `%LOCALAPPDATA%` profile & OS-assigned ephemeral `127.0.0.1` port per RDS user | None beyond `npm run build` (uses built-in PowerShell + Microsoft Edge) |
| **B. Installable PWA (`public/manifest.webmanifest` + `public/sw.js`)** | Intranet/HTTPS deployment with full offline DWG/DXF/PDF support | Yes — each PWA window gets its own `sessionStorage` instance ID & autosave slot | Static HTTPS (or `localhost`) web server serving `dist/` |
| **C. Native Tauri 2 Desktop App (`src-tauri/`)** | Native `.exe` / `.msi` / `.nsis` installer with Windows Explorer `.dwg`/`.dxf`/`.f2d` file associations | Yes — no single-instance lock; per-user `%LOCALAPPDATA%\Free2dCad\WebView2` profile | Rust toolchain (`rustup`), MSVC C++ Build Tools, WebView2 Runtime |

---

## 2. How Multi-Instance Autosave Works on Windows RDS

Every Free2dCad window (whether launched via RDS RemoteApp, Tauri 2, Edge `--app`, or PWA) uses the per-window autosave engine in `src/libs/core/instanceAutosave.ts`:

1. **Per-window `instanceId` (`sessionStorage`):** Every open window gets a unique instance ID that survives in-window reloads while staying completely distinct from every other open window.
2. **Per-window storage slot (`localStorage`):** Dirty drawings are saved under `free2dcad_autosave_slot_<instanceId>` (single dirty tab as compact `.f2d`, multiple dirty tabs as a `Free2dCadAutosaveMultiTab` bundle), so two open Free2dCad windows **never overwrite each other's drafts**.
3. **Live-window heartbeat & Web Locks reconciliation:** Active windows maintain a heartbeat (`free2dcad_live_instances_v1`) and hold an exclusive `navigator.locks` lock (`free2dcad_lock_<instanceId>`). Another open window will **never** mistakenly offer a live sibling window's work as a crash-recovery snapshot.
4. **Crash recovery (`Restore Autosave`):** If a window or RDS session disconnects unexpectedly, the next window opened by that user detects the stale/unlocked slot and offers **Restore Autosave** — salvaging every valid dirty tab and preserving valid-JSON snapshots safely.
5. **Per-user RDS profile isolation:** Both `desktop/Launch-Free2dCad-App.ps1` (`%LOCALAPPDATA%\Free2dCad\EdgeApp`) and `src-tauri/src/main.rs` (`WEBVIEW2_USER_DATA_FOLDER=%LOCALAPPDATA%\Free2dCad\WebView2`) store all user data inside each Windows user's own `%LOCALAPPDATA%`, so read-only `C:\Program Files\Free2dCad` installs work cleanly for non-admin RDS users.

---

## 3. Option A — Zero-Dependency Windows RDS App Launcher (`desktop/`)

Works immediately on any Windows 10/11 or Windows Server 2019/2022/2025 RDS host with Microsoft Edge installed (zero Rust/MSVC toolchain required).

### Build once & copy to the RDS host
```powershell
npm.cmd install
npm.cmd run build
```
Copy `dist/` and `desktop/` to a shared read-only folder on the RDS server, for example:
- `C:\Program Files\Free2dCad\dist\`
- `C:\Program Files\Free2dCad\desktop\Free2dCad-App.cmd`
- `C:\Program Files\Free2dCad\desktop\Free2dCad-Web.cmd`
- `C:\Program Files\Free2dCad\desktop\Launch-Free2dCad-App.ps1`
- `C:\Program Files\Free2dCad\desktop\Register-FileAssociations.ps1`
- `C:\Program Files\Free2dCad\desktop\Install-StartMenu-Shortcuts.ps1`

### Windows File Associations (`.dwg`, `.dxf`, `.f2d`, `.dwt`)
- On startup (when launched via the Start Menu App or Web launcher), Free2dCad offers to register itself as the per-user default app for `.dwg`, `.dxf`, `.f2d`, and `.dwt` files (no Administrator rights required) and keeps asking until you tick **Don't ask again**.
- You can manage file associations and toggle the startup prompt anytime under **⚙ Settings (`OPTIONS`) → Windows Default App & File Associations**, or run `DEFAULTAPPS` from the Command Line.
- For scripted/RDS login setup:
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\desktop\Register-FileAssociations.ps1 -Extensions .dwg,.dxf,.f2d,.dwt
  ```
  (Use `-Status` to inspect or `-UnregisterAll` to cleanly restore previous handlers.)

### Create Windows Start Menu shortcuts (App & Web editions)
Run once to add **Free2dCad (App)** and **Free2dCad (Web)** under **Start Menu → Free2dCad**:
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\desktop\Install-StartMenu-Shortcuts.ps1
```
Optional flags:
- `-AllUsers` — install into `%ProgramData%\Microsoft\Windows\Start Menu\Programs\Free2dCad` (requires Administrator)
- `-IncludeDesktop` — also create shortcuts on the Desktop
- `-WebUrl "https://..."` — point **Free2dCad (Web)** to a hosted URL instead of the local `dist/` loopback server
- `-Uninstall` — remove the installed shortcuts

### Publish as a Windows RDS RemoteApp
1. Open **Server Manager → Remote Desktop Services → Collections → <Your Collection> → RemoteApp Programs → Publish RemoteApp Programs**.
2. Point the RemoteApp executable to:
   - **Path:** `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`
   - **Command-line parameters:** `-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\Program Files\Free2dCad\desktop\Launch-Free2dCad-App.ps1"`
   - (Or publish `C:\Program Files\Free2dCad\desktop\Free2dCad-App.cmd` directly.)
3. To open a drawing via file association or command line:
   ```cmd
   "C:\Program Files\Free2dCad\desktop\Free2dCad-App.cmd" "D:\Projects\FloorPlan.dwg"
   ```

### Smoke-test the launcher locally (without opening a window)
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\desktop\Launch-Free2dCad-App.ps1 -SmokeTest
```
This binds `127.0.0.1:0` (ephemeral loopback port), verifies HTTP 200 for `/`, `/manifest.webmanifest`, `/__health`, and the LibreDWG `.wasm` asset (`application/wasm` + `\0asm` header), and exits cleanly.

---

## 4. Option B — Installable Offline PWA (`public/manifest.webmanifest` + `public/sw.js`)

1. Host `dist/` over HTTPS (or `http://localhost:<port>`).
2. `vite.config.ts` automatically stamps `dist/sw.js` with a deterministic build hash (`v3-<12hex>`) and precaches the full app shell + GNU LibreDWG WebAssembly binary (`~7.5 MB`).
3. Users click **Install Free2dCad** in Edge/Chrome (or the address-bar install icon) to install a standalone desktop window with full offline `.f2d`, `.dxf`, `.dwg`, `.pdf`, and `.svg` support.

---

## 5. Option C — Native Tauri 2 Windows Desktop App (`src-tauri/`)

The repository includes a complete, `GPL-3.0-or-later` **Tauri 2** desktop configuration in `src-tauri/`:
- **Multi-instance enabled by design** (no single-instance plugin).
- **Per-user WebView2 storage** (`WEBVIEW2_USER_DATA_FOLDER=%LOCALAPPDATA%\Free2dCad\WebView2`) configured in `src-tauri/src/main.rs` for read-only `Program Files` RDS installs.
- **Native Windows file associations** for `.f2d`, `.dwt`, `.dxf`, and `.dwg` wired to `take_pending_open_files` in `src-tauri/src/lib.rs` and `src/App.tsx`.
- **MSI (WiX) and NSIS (`installMode: "both"`)** bundle configuration in `src-tauri/tauri.conf.json`.

### Building native `.exe` / `.msi` / `.nsis` installers (on a machine with Rust + MSVC Build Tools)
1. Install prerequisites:
   - [Rustup](https://rustup.rs/) (Rust `>= 1.77.2`)
   - Visual Studio C++ Build Tools (Desktop development with C++)
   - Microsoft Edge WebView2 Runtime (preinstalled on Windows 11 & Server 2022/2025)
2. Install the Tauri CLI once:
   ```powershell
   cargo install tauri-cli --version "^2"
   ```
3. Build the Windows installers:
   ```powershell
   cargo tauri build
   ```
   Output installers are generated under `src-tauri/target/release/bundle/msi/` and `src-tauri/target/release/bundle/nsis/`.
