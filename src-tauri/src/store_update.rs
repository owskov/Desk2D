//! The Store owns the package. Never accept package IDs, URLs or installers from the WebView.
use super::{probe_running_desk2d_instances, DesktopUpdaterState, UpdaterOpGuard};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{State, WebviewWindow};
use windows::{
    ApplicationModel::Package,
    Services::Store::{
        StoreContext, StorePackageUpdate, StorePackageUpdateResult,
        StorePackageUpdateState as Phase, StorePackageUpdateStatus,
    },
    Win32::UI::Shell::IInitializeWithWindow,
    Win32::System::Recovery::{
        RegisterApplicationRestart, UnregisterApplicationRestart,
        RESTART_NO_CRASH, RESTART_NO_HANG, RESTART_NO_REBOOT,
    },
};
use windows_collections::IIterable;
use windows_core::Interface;
use windows_future::AsyncOperationProgressHandler;

#[derive(Clone, Copy, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Check,
    Prefetch,
    Download,
    Install,
    InstallOnClose,
}

// Register only the interactive Store process, without replaying command-line files or
// launching an agent. Windows owns the restart after a package update (not a reboot).
fn request_patch_restart(reopen: bool) -> windows_core::Result<()> {
    // SAFETY: null means no command-line arguments. Both calls affect this process only.
    unsafe {
        if reopen {
            RegisterApplicationRestart(windows_core::PCWSTR::null(),
                RESTART_NO_CRASH | RESTART_NO_HANG | RESTART_NO_REBOOT)
        } else {
            UnregisterApplicationRestart()
        }
    }
}

fn code(e: windows_core::Error) -> String {
    format!("0x{:08X}", e.code().0 as u32)
}

// Start WinRT operations on the owning STA. Never wait for completion on that thread.
async fn on_ui<T: Send + 'static>(
    window: &WebviewWindow,
    f: impl FnOnce(WebviewWindow) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tx.try_send(f(owner));
        })
        .map_err(|_| "STORE_WINDOW")?;
    rx.recv().await.ok_or("STORE_WINDOW")?
}

fn outcome(phase: Phase, installing: bool) -> Result<&'static str, String> {
    match phase {
        Phase::Completed => Ok(if installing { "submitted" } else { "ready" }),
        Phase::Canceled => Err("STORE_CANCELED".into()),
        Phase::ErrorLowBattery => Err("STORE_BATTERY".into()),
        Phase::ErrorWiFiRecommended | Phase::ErrorWiFiRequired => Err("STORE_WIFI".into()),
        _ => Err("STORE_INCOMPLETE".into()),
    }
}

static ON_CLOSE: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn store_install_on_close(
    state: State<'_, DesktopUpdaterState>,
    armed: bool,
) -> Result<(), String> {
    if state.capabilities.bundle_kind != "msix" {
        return Err("STORE_UNAVAILABLE".into());
    }
    ON_CLOSE.store(armed, Ordering::SeqCst);
    Ok(())
}

// Peek whether a Store update-on-close is armed without consuming it, so unsaved-work prompts
// can ask the user first and keep Store update armed if the user chooses Stay.
pub fn is_close_request_armed() -> bool {
    ON_CLOSE.load(Ordering::SeqCst)
}

// The first close asks the editor to recheck unsaved drawings and other processes.
// Disarm before delivery so a cancelled prompt or failed WebView can never trap the user.
pub fn take_close_request() -> bool {
    ON_CLOSE.swap(false, Ordering::SeqCst)
}

#[tauri::command]
pub async fn store_update(
    window: WebviewWindow,
    state: State<'_, DesktopUpdaterState>,
    action: Action,
) -> Result<&'static str, String> {
    if state.capabilities.bundle_kind != "msix" || window.label() != "main" {
        return Err("STORE_UNAVAILABLE".into());
    }
    let _guard = UpdaterOpGuard::try_acquire(&state.op_in_flight)?;
    let (context, family, query) = on_ui(&window, |owner| {
        let family = Package::Current()
            .and_then(|p| p.Id())
            .and_then(|id| id.FamilyName())
            .map_err(code)?;
        let context = StoreContext::GetDefault().map_err(code)?;
        let hwnd = owner.hwnd().map_err(|_| "STORE_WINDOW")?;
        // SAFETY: hwnd belongs to the live WebView on this UI thread.
        unsafe {
            context.cast::<IInitializeWithWindow>().map_err(code)?
                .Initialize(hwnd).map_err(code)?;
        }
        let query = context.GetAppAndOptionalStorePackageUpdatesAsync().map_err(code)?;
        Ok((context, family, query))
    })
    .await?;
    // Keep the non-agile collection local. Only the agile StorePackageUpdate crosses threads.
    let update = {
        let updates = query.await.map_err(code)?;
        match updates.Size().map_err(code)? {
            0 => return Ok("current"),
            1 => updates.GetAt(0).map_err(code)?,
            _ => return Err("STORE_PACKAGE".into()),
        }
    };
    let candidate = update.Package()
        .and_then(|p| p.Id())
        .and_then(|id| id.FamilyName())
        .map_err(code)?;
    if candidate != family {
        return Err("STORE_PACKAGE".into());
    }
    if action == Action::Check {
        return Ok("available");
    }
    if action == Action::Prefetch && !context.CanSilentlyDownloadStorePackageUpdates().unwrap_or(false) {
        return Ok("interactive");
    }
    let progress = state.progress.clone();
    *progress.lock().map_err(|_| "UPDATER_BUSY")? = Default::default();
    let op = on_ui(&window, move |_| {
        let updates = IIterable::<StorePackageUpdate>::from(vec![Some(update)]);
        let op = match action {
            Action::Install | Action::InstallOnClose => {
                if let Some(reason) = probe_running_desk2d_instances().blocks_in_app_install() {
                    return Err(reason.into());
                }
                // A failed restart registration must not prevent a Store update.
                let _ = request_patch_restart(action == Action::Install);
                let result = context.RequestDownloadAndInstallStorePackageUpdatesAsync(&updates);
                if result.is_err() {
                    let _ = request_patch_restart(false);
                }
                result
            }
            Action::Prefetch => context.TrySilentDownloadStorePackageUpdatesAsync(&updates),
            Action::Download => context.RequestDownloadStorePackageUpdatesAsync(&updates),
            Action::Check => unreachable!(),
        }.map_err(code)?;
        let handler = AsyncOperationProgressHandler::<StorePackageUpdateResult, StorePackageUpdateStatus>::new(move |_, status| {
            if let Ok(mut p) = progress.lock() {
                p.phase = "downloading".into();
                p.downloaded = status.PackageBytesDownloaded;
                p.total = (status.PackageDownloadSizeInBytes > 0).then_some(status.PackageDownloadSizeInBytes);
            }
            Ok(())
        });
        // Progress is optional. Still await the operation if it has already finished.
        let _ = op.SetProgress(&handler);
        Ok(op)
    })
    .await?;
    let installing = matches!(action, Action::Install | Action::InstallOnClose);
    let result = op.await.and_then(|r| r.OverallState()).map_err(code)
        .and_then(|phase| outcome(phase, installing));
    if installing && result.is_err() {
        let _ = request_patch_restart(false);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_registers_for_patches_only_and_close_disarms_it() {
        use windows::Win32::{Foundation::HANDLE, System::Recovery::GetApplicationRestartSettings};
        let read = || {
            let mut flags = 0;
            let mut length = 64;
            let mut args = [0u16; 64];
            // SAFETY: -1 is the current-process pseudo handle, args has length UTF-16 slots.
            unsafe {
                GetApplicationRestartSettings(HANDLE(-1isize as _),
                    Some(windows_core::PWSTR(args.as_mut_ptr())), &mut length, Some(&mut flags))?;
            }
            Ok::<_, windows_core::Error>((flags, args[0]))
        };
        request_patch_restart(true).unwrap();
        let registered = read();
        request_patch_restart(false).unwrap();
        assert_eq!(registered.unwrap(), (11, 0));
        assert!(read().is_err());
    }
    #[test]
    fn only_complete_is_ready_and_install_needs_relaunch_verification() {
        assert_eq!(outcome(Phase::Completed, false).unwrap(), "ready");
        assert_eq!(outcome(Phase::Completed, true).unwrap(), "submitted");
        for phase in [
            Phase::Pending, Phase::Downloading, Phase::Deploying, Phase::Canceled,
            Phase::OtherError, Phase::ErrorLowBattery, Phase::ErrorWiFiRequired,
            Phase::ErrorWiFiRecommended,
        ] {
            assert!(outcome(phase, true).is_err());
            assert!(outcome(phase, false).is_err());
        }
    }
}
