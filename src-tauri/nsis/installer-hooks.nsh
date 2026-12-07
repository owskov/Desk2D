; Desk2D NSIS Installer Hooks (GPL-3.0-or-later)
; 1. Guards in-app /UPDATE upgrades in .onInit (covering GUI, /P, AND /S silent) against
;    /DESK2D_TARGET directory mismatches, WiX MSI coexistence, and active Windows Installer
;    sessions BEFORE PageReinstall or SetOutPath $INSTDIR can run.
; 2. Extracts all compressed payload files into per-process $PLUGINSDIR\stage BEFORE acquiring
;    $INSTDIR\desk2d.lck so no NSIS File decompression dialog can ever hold the
;    directory lock. Under the lock, revalidates the verified target directory and exact Rust
;    semver::Version anti-downgrade oracle, stages .new files via CopyFileW, verifies
;    DisplayVersion writes, atomically swaps uninstall.exe then desk2d.exe via CopyFileW ->
;    .preupdate + single atomic NTFS MoveFileExW(MOVEFILE_REPLACE_EXISTING=1),
;    retries POSTINSTALL binary+uninstaller verification, holds the lock across all registry
;    ProgID/Capabilities writes, and runs rollback + DisplayVersion restore + lock release
;    BEFORE any modal dialog or Abort.
; 3. Cleans up Desk2D ProgIDs/Capabilities on uninstall ONLY AFTER CheckIfAppIsRunning succeeds.

Var Desk2DIsUpdateRun
Var Desk2DPreupdateSwapped
Var Desk2DUninstSwapped
Var Desk2DUpdateLockHandle
Var Desk2DUninstLockHandle
Var Desk2DPrevDisplayVersion
Var Desk2DDisplayVersionUpdated
Var Desk2DMissingExeAbort
Var Desk2DRestoreSucceeded
Var Desk2DRollbackMsgKind
Var Desk2DVerRestoreFailed

; Normalizes a directory path on top of the stack by stripping surrounding quotes and trailing
; path separators ('\' and '/'). Preserves all registers.
Function Desk2DNormalizeDir
  Exch $0
  Push $1
desk2d_norm_strip_lead_quote:
  StrCpy $1 $0 1
  StrCmp $1 '"' 0 desk2d_norm_strip_tail
  StrCpy $0 $0 "" 1
  Goto desk2d_norm_strip_lead_quote
desk2d_norm_strip_tail:
  StrCpy $1 $0 1 -1
  StrCmp $1 '"' desk2d_norm_pop_tail
  StrCmp $1 '\' desk2d_norm_pop_tail
  StrCmp $1 '/' desk2d_norm_pop_tail
  Goto desk2d_norm_done
desk2d_norm_pop_tail:
  StrCpy $0 $0 -1
  Goto desk2d_norm_strip_tail
desk2d_norm_done:
  Pop $1
  Exch $0
FunctionEnd

; Extracts the Rust-verified /DESK2D_TARGET="<dir>" value from $CMDLINE using StrLoc
; (immune to apostrophes in forwarded /ARGS paths) and leaves the normalized path on top of
; the stack, or "" if missing/malformed. Preserves all registers.
Function Desk2DExtractTargetDir
  Push $0
  Push $1
  StrCpy $1 ""
  ${StrLoc} $0 $CMDLINE '/DESK2D_TARGET="' ">"
  StrCmp $0 "" desk2d_target_done
  IntOp $0 $0 + 16
  StrCpy $1 $CMDLINE "" $0
  ${StrLoc} $0 $1 '"' ">"
  StrCmp $0 "" desk2d_target_empty
  StrCmp $0 "0" desk2d_target_empty
  StrCpy $1 $1 $0
  Push $1
  Call Desk2DNormalizeDir
  Pop $1
  Goto desk2d_target_done
desk2d_target_empty:
  StrCpy $1 ""
desk2d_target_done:
  Exch $1
  Exch
  Pop $0
FunctionEnd

; Copies src -> dst via Win32 CopyFileW (clearing FILE_ATTRIBUTE_READONLY on existing dst),
; retrying up to 12 attempts (250ms apart) on transient AV/sharing locks. Never displays an
; NSIS modal dialog while holding the directory lock.
; Stack in:  Push src; Push dst; Call Desk2DCopyFileWithRetry; Pop $ok
; Stack out: "1" on success, "0" on failure. Preserves all registers ($0-$3).
Function Desk2DCopyFileWithRetry
  Exch $1 ; $1 = dst; stack: [orig_$1, src]
  Exch    ; stack: [src, orig_$1]
  Exch $0 ; $0 = src; stack: [orig_$0, orig_$1]
  Push $2 ; attempt counter
  Push $3 ; CopyFileW result
  StrCpy $2 0
desk2d_copy_retry:
  IfFileExists "$1" 0 desk2d_copy_do
  ; Clear FILE_ATTRIBUTE_READONLY (FILE_ATTRIBUTE_NORMAL = 0x80) so read-only targets succeed.
  System::Call 'kernel32::SetFileAttributesW(w r1, i 0x80)'
desk2d_copy_do:
  System::Call 'kernel32::CopyFileW(w r0, w r1, i 0) i .r3'
  IntCmp $3 0 desk2d_copy_next desk2d_copy_ok desk2d_copy_ok
desk2d_copy_next:
  IntOp $2 $2 + 1
  IntCmp $2 12 desk2d_copy_fail
  Sleep 250
  Goto desk2d_copy_retry
desk2d_copy_ok:
  StrCpy $0 "1"
  Goto desk2d_copy_done
desk2d_copy_fail:
  StrCpy $0 "0"
desk2d_copy_done:
  Pop $3
  Pop $2
  Exch $0 ; $0 = orig_$0; stack: [result, orig_$1]
  Exch    ; stack: [orig_$1, result]
  Pop $1  ; $1 = orig_$1; stack: [result]
FunctionEnd

; Checks for an active Windows Installer session (Global\_MSIExecute) both before and after
; scanning HKLM Uninstall (64-bit & 32-bit views) for a Desk2D WiX/MSI entry.
; Pushes:
;   "0" if clean,
;   "1" if an installed Desk2D WiX/MSI entry was found in HKLM Uninstall,
;   "2" if an active Windows Installer session (Global\_MSIExecute) was detected.
; Preserves all registers ($0-$4).
Function Desk2DHasWixOrMsiConflict
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4

  ; Check 1: Active Windows Installer session (SYNCHRONIZE = 0x00100000).
  ; Non-zero handle OR GetLastError()==5 (ERROR_ACCESS_DENIED) proves Global\_MSIExecute exists.
  System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "Global\_MSIExecute") p .r0 ?e'
  Pop $1
  IntCmp $0 0 desk2d_wixchk_mtx1_err
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_wixchk_msi_active
desk2d_wixchk_mtx1_err:
  IntCmp $1 5 desk2d_wixchk_msi_active

  ; Pass 1: native registry view (64-bit on x64 via context.nsh, 32-bit on x86)
  StrCpy $0 0
desk2d_wixchk_loop64:
  EnumRegKey $1 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall" $0
  StrCmp $1 "" desk2d_wixchk_try32
  IntOp $0 $0 + 1
  ReadRegStr $2 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
  StrCmp $2 "Desk2D" 0 desk2d_wixchk_loop64
  ReadRegStr $3 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
  ${StrCase} $3 $3 "L"
  ${StrLoc} $4 $3 "msiexec" ">"
  StrCmp $4 "" desk2d_wixchk_loop64
  Goto desk2d_wixchk_found

desk2d_wixchk_try32:
  ${If} ${RunningX64}
    SetRegView 32
    StrCpy $0 0
  desk2d_wixchk_loop32:
    EnumRegKey $1 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" desk2d_wixchk_restore_view
    IntOp $0 $0 + 1
    ReadRegStr $2 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    StrCmp $2 "Desk2D" 0 desk2d_wixchk_loop32
    ReadRegStr $3 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
    ${StrCase} $3 $3 "L"
    ${StrLoc} $4 $3 "msiexec" ">"
    StrCmp $4 "" desk2d_wixchk_loop32
    SetRegView lastused
    Goto desk2d_wixchk_found
  desk2d_wixchk_restore_view:
    SetRegView lastused
  ${EndIf}

  ; Check 2: Re-check Global\_MSIExecute after scanning Uninstall to catch an MSI that started mid-scan.
  System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "Global\_MSIExecute") p .r0 ?e'
  Pop $1
  IntCmp $0 0 desk2d_wixchk_mtx2_err
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_wixchk_msi_active
desk2d_wixchk_mtx2_err:
  IntCmp $1 5 desk2d_wixchk_msi_active

  StrCpy $0 "0"
  Goto desk2d_wixchk_done

desk2d_wixchk_found:
  StrCpy $0 "1"
  Goto desk2d_wixchk_done

desk2d_wixchk_msi_active:
  StrCpy $0 "2"

desk2d_wixchk_done:
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Called from .onInit right after MULTIUSER_INIT whenever /UPDATE is passed (runs in GUI, /P,
; AND /S silent mode BEFORE any page or Section Install / SetOutPath $INSTDIR can execute):
;   1. Verifies the Rust-bound /DESK2D_TARGET="<dir>" matches $INSTDIR so a rejected target
;      folder is never created, locked, or modified.
;   2. Checks for an active Windows Installer session or Desk2D WiX/MSI entry (also re-checked
;      under desk2d.lck in NSIS_HOOK_PREINSTALL and right before each atomic swap).
Function Desk2DCheckPreUpdateGuards
  Push $0
  Push $1

  ; Target-binding check: require /DESK2D_TARGET="<dir>" to match the resolved $INSTDIR.
  Call Desk2DExtractTargetDir
  Pop $0
  StrCmp $0 "" desk2d_preguard_target_mismatch
  Push $INSTDIR
  Call Desk2DNormalizeDir
  Pop $1
  StrCmp $0 $1 0 desk2d_preguard_target_mismatch

  Call Desk2DHasWixOrMsiConflict
  Pop $0
  StrCmp $0 "1" desk2d_preguard_wix_found
  StrCmp $0 "2" desk2d_preguard_msi_busy

  Pop $1
  Pop $0
  Return

desk2d_preguard_target_mismatch:
  Pop $1
  Pop $0
  IfSilent desk2d_preguard_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "The target Desk2D installation folder does not match the running application.$\r$\n$\r$\nDesk2D was not updated. Please reopen Desk2D and install the latest version manually."
  Goto desk2d_preguard_quit

desk2d_preguard_msi_busy:
  Pop $1
  Pop $0
  IfSilent desk2d_preguard_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Windows Installer session is currently running on this machine.$\r$\n$\r$\nDesk2D was not updated. Please wait for it to finish and try again."
  Goto desk2d_preguard_quit

desk2d_preguard_wix_found:
  Pop $1
  Pop $0
  IfSilent desk2d_preguard_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "A Desk2D MSI installation was detected on this machine.$\r$\n$\r$\nDesk2D was not updated. Please reopen Desk2D and install the latest version manually."
desk2d_preguard_quit:
  SetErrorLevel 1
  Quit
FunctionEnd

; Release-only helper for preflight rejections BEFORE this installer has staged or swapped
; any files in $INSTDIR: closes $Desk2DUpdateLockHandle without touching existing files.
Function Desk2DReleaseUpdateLockOnly
  IntCmp $Desk2DUpdateLockHandle 0 desk2d_relonly_done
  IntCmp $Desk2DUpdateLockHandle -1 desk2d_relonly_done
  System::Call 'kernel32::CloseHandle(p $Desk2DUpdateLockHandle)'
  StrCpy $Desk2DUpdateLockHandle 0
desk2d_relonly_done:
FunctionEnd

; Idempotent synchronous rollback + DisplayVersion restore + lock release helper.
; Completes ALL file rollback (desk2d.exe & uninstall.exe), DisplayVersion restoration, and
; lock handle closure BEFORE displaying any modal MessageBox so a waiting dialog never holds
; desk2d.lck or delays registry restoration.
Function Desk2DRollbackAndReleaseLock
  ; Never touch staging/backup files if this installer does not currently own the directory lock.
  IntCmp $Desk2DUpdateLockHandle 0 desk2d_rollback_done
  IntCmp $Desk2DUpdateLockHandle -1 desk2d_rollback_done

  StrCpy $Desk2DRestoreSucceeded ""
  StrCpy $Desk2DRollbackMsgKind ""
  StrCpy $Desk2DVerRestoreFailed ""

  ; Only delete desk2d.exe.new if desk2d.exe or desk2d.exe.preupdate exists (never destroy the
  ; last binary left in $INSTDIR if an external tool quarantined both desk2d.exe and .preupdate).
  IfFileExists "$INSTDIR\desk2d.exe" desk2d_rollback_del_new
  IfFileExists "$INSTDIR\desk2d.exe.preupdate" desk2d_rollback_del_new desk2d_rollback_del_uninst_new
desk2d_rollback_del_new:
  Delete "$INSTDIR\desk2d.exe.new"

desk2d_rollback_del_uninst_new:
  Delete "$INSTDIR\uninstall.exe.new"

  ; Restore uninstall.exe.preupdate if THIS /UPDATE swapped or removed uninstall.exe.
  StrCmp $Desk2DIsUpdateRun "1" 0 desk2d_rollback_check_outcome
  IfFileExists "$INSTDIR\uninstall.exe.preupdate" 0 desk2d_rollback_check_exe
  StrCmp $Desk2DUninstSwapped "1" desk2d_rollback_do_uninst
  IfFileExists "$INSTDIR\uninstall.exe" desk2d_rollback_check_exe desk2d_rollback_do_uninst

desk2d_rollback_do_uninst:
  Push $0
  Push $1
  StrCpy $0 0
desk2d_rollback_uninst_retry:
  ; Single atomic NTFS rename (MOVEFILE_REPLACE_EXISTING = 0x1) works whether uninstall.exe
  ; exists or not and can never produce ReplaceFileW error 1177.
  System::Call 'kernel32::SetFileAttributesW(w "$INSTDIR\uninstall.exe", i 0x80)'
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\uninstall.exe.preupdate", w "$INSTDIR\uninstall.exe", i 1) i .r1'
  IntCmp $1 0 desk2d_rollback_uninst_next desk2d_rollback_uninst_ok desk2d_rollback_uninst_ok
desk2d_rollback_uninst_next:
  IntOp $0 $0 + 1
  IntCmp $0 8 desk2d_rollback_uninst_pop
  Sleep 250
  Goto desk2d_rollback_uninst_retry
desk2d_rollback_uninst_ok:
  StrCpy $Desk2DUninstSwapped ""
desk2d_rollback_uninst_pop:
  Pop $1
  Pop $0

desk2d_rollback_check_exe:
  ; Only roll back desk2d.exe.preupdate during /UPDATE runs (never overwrite a manual install
  ; with a stale .preupdate from an older killed update).
  IfFileExists "$INSTDIR\desk2d.exe.preupdate" 0 desk2d_rollback_check_outcome
  StrCmp $Desk2DPreupdateSwapped "1" desk2d_rollback_do_restore
  IfFileExists "$INSTDIR\desk2d.exe" desk2d_rollback_check_outcome desk2d_rollback_do_restore

desk2d_rollback_do_restore:
  Push $0
  Push $1
  StrCpy $0 0
desk2d_rollback_retry:
  ; Single atomic NTFS rename (MOVEFILE_REPLACE_EXISTING = 0x1) restores desk2d.exe atomically.
  System::Call 'kernel32::SetFileAttributesW(w "$INSTDIR\desk2d.exe", i 0x80)'
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\desk2d.exe.preupdate", w "$INSTDIR\desk2d.exe", i 1) i .r1'
  IntCmp $1 0 desk2d_rollback_next desk2d_rollback_restored desk2d_rollback_restored

desk2d_rollback_next:
  IntOp $0 $0 + 1
  IntCmp $0 8 desk2d_rollback_pop
  Sleep 250
  Goto desk2d_rollback_retry

desk2d_rollback_restored:
  StrCpy $Desk2DPreupdateSwapped ""
  StrCpy $Desk2DRestoreSucceeded "1"
desk2d_rollback_pop:
  Pop $1
  Pop $0

desk2d_rollback_check_outcome:
  ; Capture outcome flags under the lock; show any modal dialog ONLY AFTER DisplayVersion
  ; restoration and lock release complete.
  StrCmp $Desk2DPreupdateSwapped "1" desk2d_rollback_mark_failed
  StrCmp $Desk2DUninstSwapped "1" desk2d_rollback_mark_failed
  ; Also fail-report if uninstall.exe is missing while .preupdate still sits unrecovered.
  StrCmp $Desk2DIsUpdateRun "1" 0 desk2d_rollback_check_missing_flag
  IfFileExists "$INSTDIR\uninstall.exe" desk2d_rollback_check_missing_flag
  IfFileExists "$INSTDIR\uninstall.exe.preupdate" desk2d_rollback_mark_failed
desk2d_rollback_check_missing_flag:
  StrCmp $Desk2DMissingExeAbort "1" 0 desk2d_rollback_restore_ver
  StrCpy $Desk2DMissingExeAbort ""
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_rollback_mark_failed
  StrCmp $Desk2DRestoreSucceeded "1" desk2d_rollback_mark_recovered desk2d_rollback_mark_failed

desk2d_rollback_mark_recovered:
  StrCpy $Desk2DRollbackMsgKind "recovered"
  Goto desk2d_rollback_restore_ver

desk2d_rollback_mark_failed:
  StrCpy $Desk2DMissingExeAbort ""
  StrCpy $Desk2DRollbackMsgKind "failed"

desk2d_rollback_restore_ver:
  ; Restore prior DisplayVersion while STILL holding the lock, ONLY if we pre-updated it and
  ; desk2d.exe is back on the old build.
  StrCmp $Desk2DDisplayVersionUpdated "1" 0 desk2d_rollback_release_lock
  StrCmp $Desk2DPreupdateSwapped "1" desk2d_rollback_release_lock
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_rollback_release_lock
  ClearErrors
  StrCmp $Desk2DPrevDisplayVersion "" desk2d_rollback_del_ver
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\Desk2D" "DisplayVersion" "$Desk2DPrevDisplayVersion"
  Goto desk2d_rollback_ver_check
desk2d_rollback_del_ver:
  DeleteRegValue SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\Desk2D" "DisplayVersion"
desk2d_rollback_ver_check:
  IfErrors desk2d_rollback_mark_ver_err
  StrCpy $Desk2DDisplayVersionUpdated ""
  Goto desk2d_rollback_release_lock

desk2d_rollback_mark_ver_err:
  StrCpy $Desk2DVerRestoreFailed "1"

desk2d_rollback_release_lock:
  System::Call 'kernel32::CloseHandle(p $Desk2DUpdateLockHandle)'
  StrCpy $Desk2DUpdateLockHandle 0

  ; Now that executable rollback, uninstaller rollback, DisplayVersion restoration, and lock
  ; release have all finished, display any captured recovery guidance to the user.
  IfSilent desk2d_rollback_done
  StrCmp $Desk2DRollbackMsgKind "failed" desk2d_rollback_show_failed
  StrCmp $Desk2DRollbackMsgKind "recovered" desk2d_rollback_show_recovered desk2d_rollback_show_ver_err

desk2d_rollback_show_recovered:
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not finish replacing or verifying its executable, so your previous version was restored safely.$\r$\n$\r$\nPlease try updating again or download and run the Desk2D installer manually."
  Goto desk2d_rollback_show_ver_err

desk2d_rollback_show_failed:
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not verify or restore its executable automatically after an interrupted installation or update.$\r$\n$\r$\nRecovery is required: please download and run the Desk2D installer manually to repair your installation."

desk2d_rollback_show_ver_err:
  StrCmp $Desk2DVerRestoreFailed "1" 0 desk2d_rollback_done
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D restored the previous executable, but could not restore its Windows version registry entry.$\r$\n$\r$\nPlease download and run the Desk2D installer manually to repair the version metadata."

desk2d_rollback_done:
FunctionEnd

; Runs immediately when MUI_PAGE_INSTFILES completes (before the user clicks Close/Cancel),
; ensuring any section abort triggers immediate rollback and lock release in GUI and /P mode.
Function Desk2DOnInstFilesLeave
  IfAbort 0 desk2d_instfiles_leave_done
  Call Desk2DRollbackAndReleaseLock
desk2d_instfiles_leave_done:
FunctionEnd

; Safety net for /S silent mode or any callback exit after Section Install aborts.
Function .onInstFailed
  Call Desk2DRollbackAndReleaseLock
FunctionEnd

; Idempotent uninstaller lock release helper (called in POSTUNINSTALL, UninstFiles Leave, and un.onUninstFailed).
Function un.Desk2DReleaseUninstLock
  IntCmp $Desk2DUninstLockHandle 0 desk2d_un_releaselock_done
  IntCmp $Desk2DUninstLockHandle -1 desk2d_un_releaselock_done
  System::Call 'kernel32::CloseHandle(p $Desk2DUninstLockHandle)'
  StrCpy $Desk2DUninstLockHandle 0
desk2d_un_releaselock_done:
FunctionEnd

Function un.Desk2DOnUninstFilesLeave
  IfAbort 0 desk2d_uninstfiles_leave_done
  Call un.Desk2DReleaseUninstLock
desk2d_uninstfiles_leave_done:
FunctionEnd

Function un.onUninstFailed
  Call un.Desk2DReleaseUninstLock
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ; For ALL installations (manual, silent, passive, and /UPDATE) — invoked AFTER all
  ; compressed payloads have been extracted into per-process $PLUGINSDIR\stage (so no NSIS
  ; File decompression modal dialog can ever run while holding desk2d.lck):
  ; 0. Acquire an exclusive cross-session directory lock file ($INSTDIR\desk2d.lck,
  ;    FILE_ATTRIBUTE_HIDDEN | FILE_FLAG_DELETE_ON_CLOSE; a power-loss leftover is reopened
  ;    cleanly via CREATE_ALWAYS on the next run and deleted on close/uninstall).
  ; 1. During /UPDATE: re-validate under the lock that /DESK2D_TARGET, MANUPRODUCTKEY, and
  ;    Uninstall\Desk2D\InstallLocation all still match $INSTDIR (preflight rejections call
  ;    Desk2DReleaseUpdateLockOnly so existing files are never touched).
  ; 2. Under the lock, enforce exact Rust semver::Version validation via
  ;    SemverCompare $0 "__INVALID__" == "1" followed by SemverCompare "${VERSION}" $0 in {"0","1"}
  ;    (failing closed on read errors, empty values, leading-zero or malformed SemVer strings).
  ; 3. During /UPDATE: self-heal if a prior crash left .preupdate without desk2d.exe, require an
  ;    existing desk2d.exe in $INSTDIR, and poll up to ~3s (12 attempts, 250ms apart) to confirm
  ;    no Desk2D window holds desk2d.exe locked.
  StrCpy $Desk2DIsUpdateRun ""
  StrCmp $UpdateMode 1 0 +2
    StrCpy $Desk2DIsUpdateRun "1"
  StrCpy $Desk2DPreupdateSwapped ""
  StrCpy $Desk2DUninstSwapped ""
  StrCpy $Desk2DUpdateLockHandle 0
  StrCpy $Desk2DPrevDisplayVersion ""
  StrCpy $Desk2DDisplayVersionUpdated ""
  StrCpy $Desk2DMissingExeAbort ""
  StrCpy $Desk2DRestoreSucceeded ""
  StrCpy $Desk2DRollbackMsgKind ""
  StrCpy $Desk2DVerRestoreFailed ""

  Push $0
  Push $1
  Push $2

  ; Acquire exclusive cross-session directory lock for EVERY install mode:
  ; GENERIC_WRITE (0x40000000), dwShareMode=0 (exclusive), CREATE_ALWAYS (2),
  ; FILE_ATTRIBUTE_HIDDEN (0x2) | FILE_FLAG_DELETE_ON_CLOSE (0x04000000) = 0x04000002
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.lck", i 0x40000000, i 0, p 0, i 2, i 0x04000002, p 0) p .r0 ?e'
  Pop $2
  IntCmp $0 -1 desk2d_preinstall_lockfile_err
  IntCmp $0 0 desk2d_preinstall_lockfile_err
  StrCpy $Desk2DUpdateLockHandle $0

  ; Under /UPDATE, re-validate under the lock:
  ;   a) No WiX MSI or active Windows Installer session started/finished during Phase 1 staging.
  ;   b) /DESK2D_TARGET, MANUPRODUCTKEY, and Uninstall\Desk2D\InstallLocation all still match $INSTDIR.
  StrCmp $UpdateMode 1 0 desk2d_preinstall_non_update_ver

  Call Desk2DHasWixOrMsiConflict
  Pop $0
  StrCmp $0 "1" desk2d_preinstall_wix_conflict
  StrCmp $0 "2" desk2d_preinstall_msi_busy

  Push $INSTDIR
  Call Desk2DNormalizeDir
  Pop $2

  Call Desk2DExtractTargetDir
  Pop $0
  StrCmp $0 "" desk2d_preinstall_target_mismatch
  StrCmp $0 $2 0 desk2d_preinstall_target_mismatch

  ClearErrors
  ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" ""
  IfErrors desk2d_preinstall_target_mismatch
  Push $0
  Call Desk2DNormalizeDir
  Pop $0
  StrCmp $0 "" desk2d_preinstall_target_mismatch
  StrCmp $0 $2 0 desk2d_preinstall_target_mismatch

  ClearErrors
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "InstallLocation"
  IfErrors desk2d_preinstall_target_mismatch
  Push $0
  Call Desk2DNormalizeDir
  Pop $0
  StrCmp $0 "" desk2d_preinstall_target_mismatch
  StrCmp $0 $2 0 desk2d_preinstall_target_mismatch

  ; Exact Rust semver::Version validation via nsis_tauri_utils::SemverCompare($0, "__INVALID__"):
  ; returns "1" iff Version::parse($0).is_ok() (rejecting empty, leading zeros, malformed prerelease/build).
  ClearErrors
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  IfErrors desk2d_preinstall_ver_read_err
  StrCmp $0 "" desk2d_preinstall_ver_read_err
  nsis_tauri_utils::SemverCompare $0 "__INVALID__"
  Pop $1
  StrCmp $1 "1" 0 desk2d_preinstall_ver_read_err
  StrCpy $Desk2DPrevDisplayVersion $0
  nsis_tauri_utils::SemverCompare "${VERSION}" $0
  Pop $1
  StrCmp $1 "-1" desk2d_preinstall_downgrade_abort
  StrCmp $1 "0" desk2d_preinstall_update_checks
  StrCmp $1 "1" desk2d_preinstall_update_checks desk2d_preinstall_ver_read_err

desk2d_preinstall_non_update_ver:
  ; For non-interactive (/S or /P) non-/UPDATE installs when ALLOWDOWNGRADES is false,
  ; also enforce serialized anti-downgrade under the lock (allowing fresh installs where no
  ; UninstallString is registered yet, but failing closed if an existing install's DisplayVersion
  ; is missing, unreadable, or fails exact semver::Version::parse).
  !if "${ALLOWDOWNGRADES}" == "false"
    IfSilent desk2d_preinstall_check_non_update_ver
    StrCmp $PassiveMode 1 desk2d_preinstall_check_non_update_ver
    Goto desk2d_preinstall_pop_done

  desk2d_preinstall_check_non_update_ver:
    ClearErrors
    ReadRegStr $1 SHCTX "${UNINSTKEY}" "UninstallString"
    ClearErrors
    ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayVersion"
    IfErrors desk2d_preinstall_non_update_ver_missing
    StrCmp $0 "" desk2d_preinstall_non_update_ver_missing
    nsis_tauri_utils::SemverCompare $0 "__INVALID__"
    Pop $2
    StrCmp $2 "1" 0 desk2d_preinstall_ver_read_err
    StrCpy $Desk2DPrevDisplayVersion $0
    nsis_tauri_utils::SemverCompare "${VERSION}" $0
    Pop $1
    StrCmp $1 "-1" desk2d_preinstall_downgrade_abort
    StrCmp $1 "0" desk2d_preinstall_pop_done
    StrCmp $1 "1" desk2d_preinstall_pop_done desk2d_preinstall_ver_read_err

  desk2d_preinstall_non_update_ver_missing:
    ; Existing installation registered without readable DisplayVersion -> fail closed.
    StrCmp $1 "" desk2d_preinstall_pop_done desk2d_preinstall_ver_read_err
  !else
    Goto desk2d_preinstall_pop_done
  !endif

desk2d_preinstall_update_checks:
  ; Self-heal if an earlier power loss or external interference left .preupdate without live binary.
  IfFileExists "$INSTDIR\uninstall.exe" desk2d_preinstall_check_main_exe
  IfFileExists "$INSTDIR\uninstall.exe.preupdate" 0 desk2d_preinstall_check_main_exe
  ClearErrors
  Rename "$INSTDIR\uninstall.exe.preupdate" "$INSTDIR\uninstall.exe"

desk2d_preinstall_check_main_exe:
  IfFileExists "$INSTDIR\desk2d.exe" desk2d_preinstall_has_exe
  IfFileExists "$INSTDIR\desk2d.exe.preupdate" 0 desk2d_preinstall_missing_exe
  ClearErrors
  Rename "$INSTDIR\desk2d.exe.preupdate" "$INSTDIR\desk2d.exe"
  IfErrors desk2d_preinstall_access_denied desk2d_preinstall_has_exe

desk2d_preinstall_wix_conflict:
  Call Desk2DReleaseUpdateLockOnly
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "A Desk2D MSI installation was detected on this machine.$\r$\n$\r$\nDesk2D was not updated. Please reopen Desk2D and install the latest version manually."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_msi_busy:
  Call Desk2DReleaseUpdateLockOnly
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Windows Installer session is currently running on this machine.$\r$\n$\r$\nDesk2D was not updated. Please wait for it to finish and try again."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_missing_exe:
  Call Desk2DReleaseUpdateLockOnly
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "No existing Desk2D installation was found in the target folder for this in-app update.$\r$\n$\r$\nDesk2D was not updated. Please download and run the installer directly."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_target_mismatch:
  Call Desk2DReleaseUpdateLockOnly
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "The Desk2D installation folder or Windows registration changed before this update began.$\r$\n$\r$\nDesk2D was not updated. Please reopen Desk2D and install the latest version manually."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_ver_read_err:
  Call Desk2DReleaseUpdateLockOnly
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not verify a valid installed version in the Windows registry.$\r$\n$\r$\nDesk2D was not updated. Please download and run the installer manually."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_has_exe:
  StrCpy $1 0
  StrCpy $2 0
desk2d_preinstall_wait_loop:
  ; GENERIC_WRITE (0x40000000), dwShareMode=0 (exclusive), OPEN_EXISTING (3); ?e pushes GetLastError()
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.exe", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p .r0 ?e'
  Pop $2
  IntCmp $0 -1 desk2d_preinstall_locked
  IntCmp $0 0 desk2d_preinstall_locked
  System::Call 'kernel32::CloseHandle(p r0)'
  ; Clear any leftover staged .new files from an earlier killed run; keep live binaries untouched!
  Delete "$INSTDIR\desk2d.exe.new"
  Delete "$INSTDIR\uninstall.exe.new"
  Goto desk2d_preinstall_pop_done

desk2d_preinstall_locked:
  IntOp $1 $1 + 1
  IntCmp $1 12 desk2d_preinstall_abort
  Sleep 250
  Goto desk2d_preinstall_wait_loop

desk2d_preinstall_lockfile_err:
  ; ERROR_SHARING_VIOLATION (32) = another installer/updater/uninstaller holds the lock.
  IntCmp $2 32 desk2d_preinstall_lock_busy
  Goto desk2d_preinstall_access_denied

desk2d_preinstall_lock_busy:
  Call Desk2DReleaseUpdateLockOnly
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D installer or updater is already running.$\r$\n$\r$\nPlease wait for it to finish before retrying."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_downgrade_abort:
  Call Desk2DReleaseUpdateLockOnly
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "A newer version of Desk2D ($0) is already installed.$\r$\n$\r$\nThis older update (${VERSION}) was cancelled safely."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_abort:
  IntCmp $2 5 desk2d_preinstall_access_denied
  Call Desk2DReleaseUpdateLockOnly
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D window or user session is still running.$\r$\n$\r$\nThe update was cancelled safely so no open CAD drawing is force-closed. Please close all other Desk2D windows and try again."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_access_denied:
  Call Desk2DReleaseUpdateLockOnly
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not lock its installation folder (access denied).$\r$\n$\r$\nThe operation was cancelled safely without closing any open drawings. Please re-run the installer with permission to modify this folder."

desk2d_preinstall_abort_pop:
  ; Preflight rejections release ONLY the lock without touching any existing .new or .preupdate.
  Call Desk2DReleaseUpdateLockOnly
  Pop $2
  Pop $1
  Pop $0
  Abort

desk2d_preinstall_pop_done:
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro Desk2DAtomicSwapMainBinary
  ; Atomically replace staged files in crash-safe order under desk2d.lck using
  ; CopyFileW -> .preupdate followed by a SINGLE atomic NTFS MoveFileExW(..., MOVEFILE_REPLACE_EXISTING=1).
  ; Unlike ReplaceFileW (which performs two separate renames and can fail with error 1177 leaving
  ; the target absent), MoveFileExW with MOVEFILE_REPLACE_EXISTING on the same directory is a single
  ; kernel FileRenameInformation transaction — desk2d.exe and uninstall.exe can NEVER become absent
  ; mid-swap even on TerminateProcess or sudden power loss!
  ; 1. Verify desk2d.exe is not held open by a reopened window BEFORE touching uninstall.exe.
  ; 2. Re-check WiX/MSI + Global\_MSIExecute immediately before each atomic MoveFileExW.
  ; 3. Backup uninstall.exe -> uninstall.exe.preupdate via CopyFileW, then atomically swap
  ;    uninstall.exe.new -> uninstall.exe (while desk2d.exe & DisplayVersion are still old, so
  ;    any interruption before Step 4 is benign and self-correcting on the next update check).
  ; 4. Backup desk2d.exe -> desk2d.exe.preupdate via CopyFileW, re-verify desk2d.exe exclusivity
  ;    and WiX/MSI state, pre-record DisplayVersion = ${VERSION} (checking IfErrors), and
  ;    atomically swap desk2d.exe.new -> desk2d.exe via MoveFileExW(..., 1).
  Push $0
  Push $1
  Push $2

  ; Step 0: Non-mutating exclusivity check on desk2d.exe BEFORE touching uninstall.exe so a
  ; Desk2D window reopened during staging cancels cleanly without mutating anything.
  StrCpy $1 0
  StrCpy $2 0
desk2d_swap_precheck_loop:
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_swap_missing_all
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.exe", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p .r0 ?e'
  Pop $2
  IntCmp $0 -1 desk2d_swap_precheck_retry
  IntCmp $0 0 desk2d_swap_precheck_retry
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_swap_uninst_begin

desk2d_swap_precheck_retry:
  IntOp $1 $1 + 1
  IntCmp $1 12 desk2d_swap_abort_has_exe
  Sleep 250
  Goto desk2d_swap_precheck_loop

  ; Step 1: Backup uninstall.exe -> uninstall.exe.preupdate, then atomically swap
  ; uninstall.exe.new -> uninstall.exe via MoveFileExW(..., MOVEFILE_REPLACE_EXISTING = 1).
desk2d_swap_uninst_begin:
  StrCpy $1 0
  StrCpy $2 0
desk2d_swap_uninst_loop:
  Call Desk2DHasWixOrMsiConflict
  Pop $0
  StrCmp $0 "1" desk2d_swap_wix_conflict
  StrCmp $0 "2" desk2d_swap_msi_busy

  IfFileExists "$INSTDIR\uninstall.exe" 0 desk2d_swap_uninst_move_fresh
  System::Call 'kernel32::SetFileAttributesW(w "$INSTDIR\uninstall.exe.preupdate", i 0x80)'
  System::Call 'kernel32::CopyFileW(w "$INSTDIR\uninstall.exe", w "$INSTDIR\uninstall.exe.preupdate", i 0) i .r0 ?e'
  Pop $2
  IntCmp $0 0 desk2d_swap_uninst_retry

  System::Call 'kernel32::SetFileAttributesW(w "$INSTDIR\uninstall.exe", i 0x80)'
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\uninstall.exe.new", w "$INSTDIR\uninstall.exe", i 1) i .r0 ?e'
  Pop $2
  IntCmp $0 0 desk2d_swap_uninst_retry desk2d_swap_uninst_ok desk2d_swap_uninst_ok

desk2d_swap_uninst_move_fresh:
  ; No prior uninstall.exe existed: move uninstall.exe.new directly without marking $Desk2DUninstSwapped.
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\uninstall.exe.new", w "$INSTDIR\uninstall.exe", i 1) i .r0 ?e'
  Pop $2
  IntCmp $0 0 desk2d_swap_uninst_retry desk2d_swap_main_begin desk2d_swap_main_begin

desk2d_swap_uninst_retry:
  IntOp $1 $1 + 1
  IntCmp $1 12 desk2d_swap_uninst_fail
  Sleep 250
  Goto desk2d_swap_uninst_loop

desk2d_swap_uninst_ok:
  StrCpy $Desk2DUninstSwapped "1"

  ; Step 2: Backup desk2d.exe -> desk2d.exe.preupdate via CopyFileW (desk2d.exe stays live!),
  ; then poll exclusivity + WiX/MSI check, write DisplayVersion, and execute a single atomic
  ; NTFS MoveFileExW(desk2d.exe.new -> desk2d.exe, MOVEFILE_REPLACE_EXISTING = 1).
desk2d_swap_main_begin:
  StrCpy $1 0
  StrCpy $2 0
desk2d_swap_backup_loop:
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_swap_missing_all
  System::Call 'kernel32::SetFileAttributesW(w "$INSTDIR\desk2d.exe.preupdate", i 0x80)'
  System::Call 'kernel32::CopyFileW(w "$INSTDIR\desk2d.exe", w "$INSTDIR\desk2d.exe.preupdate", i 0) i .r0 ?e'
  Pop $2
  IntCmp $0 0 desk2d_swap_backup_retry desk2d_swap_commit_begin desk2d_swap_commit_begin
desk2d_swap_backup_retry:
  IntOp $1 $1 + 1
  IntCmp $1 12 desk2d_swap_abort_has_exe
  Sleep 250
  Goto desk2d_swap_backup_loop

desk2d_swap_commit_begin:
  StrCpy $1 0
  StrCpy $2 0
desk2d_swap_loop:
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_swap_missing_all
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.exe", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p .r0 ?e'
  Pop $2
  IntCmp $0 -1 desk2d_swap_retry
  IntCmp $0 0 desk2d_swap_retry
  System::Call 'kernel32::CloseHandle(p r0)'

  ; Final WiX/MSI conflict check immediately (<1ms) before DisplayVersion + atomic MoveFileExW.
  Call Desk2DHasWixOrMsiConflict
  Pop $0
  StrCmp $0 "1" desk2d_swap_wix_conflict
  StrCmp $0 "2" desk2d_swap_msi_busy

  ; Advance DisplayVersion before atomic rename so a hard kill right after swap still blocks
  ; downgrades (retrying ${VERSION} remains allowed since SemverCompare returns 0).
  ; Abort BEFORE calling MoveFileExW if recording DisplayVersion fails!
  StrCmp $Desk2DDisplayVersionUpdated "1" desk2d_swap_ver_ready
  ClearErrors
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  IfErrors desk2d_swap_reg_error
  StrCpy $Desk2DDisplayVersionUpdated "1"
desk2d_swap_ver_ready:

  ; Single atomic NTFS rename (MOVEFILE_REPLACE_EXISTING = 0x1): desk2d.exe is NEVER absent!
  System::Call 'kernel32::SetFileAttributesW(w "$INSTDIR\desk2d.exe", i 0x80)'
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\desk2d.exe.new", w "$INSTDIR\desk2d.exe", i 1) i .r0 ?e'
  Pop $2
  IntCmp $0 0 desk2d_swap_retry desk2d_swap_ok desk2d_swap_ok

desk2d_swap_retry:
  IntOp $1 $1 + 1
  IntCmp $1 12 desk2d_swap_abort_has_exe
  Sleep 250
  Goto desk2d_swap_loop

desk2d_swap_ok:
  StrCpy $Desk2DPreupdateSwapped "1"
  Goto desk2d_swap_done

desk2d_swap_wix_conflict:
  Call Desk2DRollbackAndReleaseLock
  StrCmp $Desk2DRollbackMsgKind "failed" desk2d_swap_abort_pop
  IfSilent desk2d_swap_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "A Desk2D MSI installation was detected on this machine.$\r$\n$\r$\nDesk2D was not updated. Please reopen Desk2D and install the latest version manually."
  Goto desk2d_swap_abort_pop

desk2d_swap_msi_busy:
  Call Desk2DRollbackAndReleaseLock
  StrCmp $Desk2DRollbackMsgKind "failed" desk2d_swap_abort_pop
  IfSilent desk2d_swap_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Windows Installer session is currently running on this machine.$\r$\n$\r$\nDesk2D was not updated. Please wait for it to finish and try again."
  Goto desk2d_swap_abort_pop

desk2d_swap_uninst_fail:
  Call Desk2DRollbackAndReleaseLock
  StrCmp $Desk2DRollbackMsgKind "failed" desk2d_swap_abort_pop
  IfSilent desk2d_swap_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not update its uninstaller (Windows error $2).$\r$\n$\r$\nThe update was cancelled safely and your previous Desk2D installation remains intact."
  Goto desk2d_swap_abort_pop

desk2d_swap_reg_error:
  Call Desk2DRollbackAndReleaseLock
  StrCmp $Desk2DRollbackMsgKind "failed" desk2d_swap_abort_pop
  IfSilent desk2d_swap_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not update its Windows version registry entry (access denied or registry error).$\r$\n$\r$\nThe update was cancelled safely and your previous Desk2D executable remains intact."
  Goto desk2d_swap_abort_pop

desk2d_swap_missing_all:
  Call Desk2DRollbackAndReleaseLock
  StrCmp $Desk2DRollbackMsgKind "failed" desk2d_swap_abort_pop
  IfSilent desk2d_swap_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not locate its executable in the installation folder to finish updating.$\r$\n$\r$\nRecovery is required: please download and run the Desk2D installer manually to repair your installation."
  Goto desk2d_swap_abort_pop

desk2d_swap_abort_has_exe:
  ; Finish cleanup, DisplayVersion restoration, and lock release BEFORE showing any dialog.
  Call Desk2DRollbackAndReleaseLock
  StrCmp $Desk2DRollbackMsgKind "failed" desk2d_swap_abort_pop
  IntCmp $2 5 desk2d_swap_access_denied
  IntCmp $2 32 desk2d_swap_running_err
  IntCmp $2 33 desk2d_swap_running_err
  IfSilent desk2d_swap_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not replace its executable (Windows error $2).$\r$\n$\r$\nYour previous Desk2D executable remains intact. Please try again or download and run the Desk2D installer manually."
  Goto desk2d_swap_abort_pop

desk2d_swap_running_err:
  IfSilent desk2d_swap_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D window or user session is still running.$\r$\n$\r$\nThe update was cancelled safely so no open CAD drawing is force-closed. Please close all other Desk2D windows and try again."
  Goto desk2d_swap_abort_pop

desk2d_swap_access_denied:
  IfSilent desk2d_swap_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not replace its executable in the installation folder (access denied).$\r$\n$\r$\nThe update was cancelled safely and your previous Desk2D executable remains intact."

desk2d_swap_abort_pop:
  ; Idempotent fallback in case a future path reaches here without already rolling back.
  Call Desk2DRollbackAndReleaseLock
  Pop $2
  Pop $1
  Pop $0
  Abort

desk2d_swap_done:
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Verify BOTH the installed $INSTDIR\desk2d.exe AND $INSTDIR\uninstall.exe open cleanly
  ; (dwShareMode=7: READ|WRITE|DELETE) while THIS installer still owns $Desk2DUpdateLockHandle,
  ; polling up to 12 attempts (250ms apart, ~2.75s backoff) so brief AV scans do not cause
  ; false rollbacks. Keep $Desk2DUpdateLockHandle held across ALL Capabilities & ProgID
  ; registry writes below, releasing it only right before the interactive .DWG/.DXF prompt
  ; (or at the very end for /S, /P, and /UPDATE) so uninstall can never race registration writes.
  IntCmp $Desk2DUpdateLockHandle 0 desk2d_postinstall_register
  IntCmp $Desk2DUpdateLockHandle -1 desk2d_postinstall_register
  Push $0
  Push $1
  StrCpy $1 0
desk2d_postinstall_verify_loop:
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.exe", i 0x80000000, i 7, p 0, i 3, i 0, p 0) p .r0'
  IntCmp $0 -1 desk2d_postinstall_verify_retry
  IntCmp $0 0 desk2d_postinstall_verify_retry
  System::Call 'kernel32::CloseHandle(p r0)'

  System::Call 'kernel32::CreateFileW(w "$INSTDIR\uninstall.exe", i 0x80000000, i 7, p 0, i 3, i 0, p 0) p .r0'
  IntCmp $0 -1 desk2d_postinstall_verify_retry
  IntCmp $0 0 desk2d_postinstall_verify_retry
  System::Call 'kernel32::CloseHandle(p r0)'

  StrCpy $Desk2DPreupdateSwapped ""
  StrCpy $Desk2DUninstSwapped ""
  StrCpy $Desk2DDisplayVersionUpdated ""
  Delete "$INSTDIR\desk2d.exe.preupdate"
  Delete "$INSTDIR\desk2d.exe.new"
  Delete "$INSTDIR\uninstall.exe.preupdate"
  Delete "$INSTDIR\uninstall.exe.new"
  Pop $1
  Pop $0
  Goto desk2d_postinstall_register

desk2d_postinstall_verify_retry:
  IntOp $1 $1 + 1
  IntCmp $1 12 desk2d_postinstall_verify_failed
  Sleep 250
  Goto desk2d_postinstall_verify_loop

desk2d_postinstall_verify_failed:
  Pop $1
  Pop $0
  StrCpy $Desk2DMissingExeAbort "1"
  Call Desk2DRollbackAndReleaseLock
  Abort "Installed executable or uninstaller verification failed"

desk2d_postinstall_register:

  ; 1. Register Desk2D Windows Default Apps Capabilities & ProgIDs under SHCTX
  ;    (HKCU for per-user installs, HKLM for all-users installs).
  ;    This ensures "Open with -> Desk2D" and Windows Settings -> Default Apps
  ;    always list Desk2D for .dwg, .dxf, .f2d, and .dwt.
  WriteRegStr SHCTX "Software\Desk2D\Capabilities" "ApplicationName" "Desk2D"
  WriteRegStr SHCTX "Software\Desk2D\Capabilities" "ApplicationDescription" "Desk2D - Strictly 2D Open-Source CAD Studio (DWG, DXF, F2D, DWT)"
  WriteRegStr SHCTX "Software\Desk2D\Capabilities" "ApplicationIcon" '"$INSTDIR\desk2d.exe",0'
  WriteRegStr SHCTX "Software\Desk2D\Capabilities\FileAssociations" ".dwg" "Desk2D.dwg"
  WriteRegStr SHCTX "Software\Desk2D\Capabilities\FileAssociations" ".dxf" "Desk2D.dxf"
  WriteRegStr SHCTX "Software\Desk2D\Capabilities\FileAssociations" ".f2d" "Desk2D.f2d"
  WriteRegStr SHCTX "Software\Desk2D\Capabilities\FileAssociations" ".dwt" "Desk2D.dwt"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Desk2D" "Software\Desk2D\Capabilities"

  ; Desk2D.dwg ProgID
  WriteRegStr SHCTX "Software\Classes\Desk2D.dwg" "" "Binary 2D CAD Drawing (.dwg)"
  WriteRegStr SHCTX "Software\Classes\Desk2D.dwg" "FriendlyTypeName" "Binary 2D CAD Drawing (.dwg)"
  WriteRegStr SHCTX "Software\Classes\Desk2D.dwg\DefaultIcon" "" '"$INSTDIR\desk2d.exe",0'
  WriteRegStr SHCTX "Software\Classes\Desk2D.dwg\shell\open" "" "Open with Desk2D"
  WriteRegStr SHCTX "Software\Classes\Desk2D.dwg\shell\open" "Icon" '"$INSTDIR\desk2d.exe",0'
  WriteRegStr SHCTX "Software\Classes\Desk2D.dwg\shell\open\command" "" '"$INSTDIR\desk2d.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\.dwg\OpenWithProgids" "Desk2D.dwg" ""

  ; Desk2D.dxf ProgID
  WriteRegStr SHCTX "Software\Classes\Desk2D.dxf" "" "ASCII DXF 2D Drawing (.dxf)"
  WriteRegStr SHCTX "Software\Classes\Desk2D.dxf" "FriendlyTypeName" "ASCII DXF 2D Drawing (.dxf)"
  WriteRegStr SHCTX "Software\Classes\Desk2D.dxf\DefaultIcon" "" '"$INSTDIR\desk2d.exe",0'
  WriteRegStr SHCTX "Software\Classes\Desk2D.dxf\shell\open" "" "Open with Desk2D"
  WriteRegStr SHCTX "Software\Classes\Desk2D.dxf\shell\open" "Icon" '"$INSTDIR\desk2d.exe",0'
  WriteRegStr SHCTX "Software\Classes\Desk2D.dxf\shell\open\command" "" '"$INSTDIR\desk2d.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\.dxf\OpenWithProgids" "Desk2D.dxf" ""

  ; Desk2D.f2d ProgID
  WriteRegStr SHCTX "Software\Classes\Desk2D.f2d" "" "Desk2D Native Project (.f2d)"
  WriteRegStr SHCTX "Software\Classes\Desk2D.f2d" "FriendlyTypeName" "Desk2D Native Project (.f2d)"
  WriteRegStr SHCTX "Software\Classes\Desk2D.f2d\DefaultIcon" "" '"$INSTDIR\desk2d.exe",0'
  WriteRegStr SHCTX "Software\Classes\Desk2D.f2d\shell\open" "" "Open with Desk2D"
  WriteRegStr SHCTX "Software\Classes\Desk2D.f2d\shell\open" "Icon" '"$INSTDIR\desk2d.exe",0'
  WriteRegStr SHCTX "Software\Classes\Desk2D.f2d\shell\open\command" "" '"$INSTDIR\desk2d.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\.f2d\OpenWithProgids" "Desk2D.f2d" ""

  ; Desk2D.dwt ProgID
  WriteRegStr SHCTX "Software\Classes\Desk2D.dwt" "" "2D CAD Drawing Template (.dwt)"
  WriteRegStr SHCTX "Software\Classes\Desk2D.dwt" "FriendlyTypeName" "2D CAD Drawing Template (.dwt)"
  WriteRegStr SHCTX "Software\Classes\Desk2D.dwt\DefaultIcon" "" '"$INSTDIR\desk2d.exe",0'
  WriteRegStr SHCTX "Software\Classes\Desk2D.dwt\shell\open" "" "Open with Desk2D"
  WriteRegStr SHCTX "Software\Classes\Desk2D.dwt\shell\open" "Icon" '"$INSTDIR\desk2d.exe",0'
  WriteRegStr SHCTX "Software\Classes\Desk2D.dwt\shell\open\command" "" '"$INSTDIR\desk2d.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\.dwt\OpenWithProgids" "Desk2D.dwt" ""

  ; 2. Release the cross-session directory lock AFTER all Capabilities/ProgID registration
  ;    writes complete, BEFORE any interactive modal MessageBox (and after SHChangeNotify
  ;    for /S, /P, and /UPDATE installs). After the user answers the interactive prompt,
  ;    re-acquire the lock and confirm desk2d.exe still exists so a concurrent uninstaller
  ;    can never be raced with orphaned association writes.
  IfSilent desk2d_postinstall_notify_and_unlock
  StrCmp $PassiveMode 1 desk2d_postinstall_notify_and_unlock
  StrCmp $UpdateMode 1 desk2d_postinstall_notify_and_unlock
  Call Desk2DReleaseUpdateLockOnly
  MessageBox MB_YESNO|MB_ICONQUESTION \
    "Do you want to associate .DWG and .DXF drawing files with Desk2D?$\r$\n$\r$\nYes: Set Desk2D as the default app for .dwg and .dxf files.$\r$\nNo: Keep your current default app (Desk2D stays available under 'Open with' and in Settings)." \
    /SD IDNO IDYES desk2d_assoc_yes_relock

  ; User declined: re-acquire lock and verify installation still exists before writing preference.
  Push $0
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.lck", i 0x40000000, i 0, p 0, i 2, i 0x04000002, p 0) p .r0'
  IntCmp $0 -1 desk2d_assoc_relock_skip
  IntCmp $0 0 desk2d_assoc_relock_skip
  StrCpy $Desk2DUpdateLockHandle $0
  Pop $0
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_postinstall_unlock_only
  WriteRegStr HKCU "Software\Desk2D" "InstallerDeclinedAssoc" "1"
  WriteRegStr SHCTX "Software\Desk2D" "InstallerDeclinedAssoc" "1"
  Goto desk2d_postinstall_notify_and_unlock

desk2d_assoc_yes_relock:
  Push $0
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.lck", i 0x40000000, i 0, p 0, i 2, i 0x04000002, p 0) p .r0'
  IntCmp $0 -1 desk2d_assoc_relock_skip
  IntCmp $0 0 desk2d_assoc_relock_skip
  StrCpy $Desk2DUpdateLockHandle $0
  Pop $0
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_postinstall_unlock_only

  DeleteRegValue HKCU "Software\Desk2D" "InstallerDeclinedAssoc"
  DeleteRegValue SHCTX "Software\Desk2D" "InstallerDeclinedAssoc"

  ; Back up previous .dwg default handler once, then set Desk2D.dwg
  ReadRegStr $0 SHCTX "Software\Desk2D\PreviousHandlers" ".dwg"
  StrCmp $0 "" 0 desk2d_dwg_backed_up
  ReadRegStr $1 SHCTX "Software\Classes\.dwg" ""
  StrCmp $1 "Desk2D.dwg" desk2d_dwg_backed_up
  StrCmp $1 "" 0 desk2d_dwg_save_prev
  WriteRegStr SHCTX "Software\Desk2D\PreviousHandlers" ".dwg" "__NONE__"
  Goto desk2d_dwg_backed_up
desk2d_dwg_save_prev:
  WriteRegStr SHCTX "Software\Desk2D\PreviousHandlers" ".dwg" "$1"
desk2d_dwg_backed_up:
  WriteRegStr SHCTX "Software\Classes\.dwg" "" "Desk2D.dwg"
  WriteRegStr SHCTX "Software\Classes\.dwg" "Content Type" "image/vnd.dwg"

  ; Back up previous .dxf default handler once, then set Desk2D.dxf
  ReadRegStr $0 SHCTX "Software\Desk2D\PreviousHandlers" ".dxf"
  StrCmp $0 "" 0 desk2d_dxf_backed_up
  ReadRegStr $1 SHCTX "Software\Classes\.dxf" ""
  StrCmp $1 "Desk2D.dxf" desk2d_dxf_backed_up
  StrCmp $1 "" 0 desk2d_dxf_save_prev
  WriteRegStr SHCTX "Software\Desk2D\PreviousHandlers" ".dxf" "__NONE__"
  Goto desk2d_dxf_backed_up
desk2d_dxf_save_prev:
  WriteRegStr SHCTX "Software\Desk2D\PreviousHandlers" ".dxf" "$1"
desk2d_dxf_backed_up:
  WriteRegStr SHCTX "Software\Classes\.dxf" "" "Desk2D.dxf"
  WriteRegStr SHCTX "Software\Classes\.dxf" "Content Type" "image/vnd.dxf"
  Goto desk2d_postinstall_notify_and_unlock

desk2d_assoc_relock_skip:
  Pop $0
  Goto desk2d_postinstall_unlock_only

desk2d_postinstall_notify_and_unlock:
  ; SHCNE_ASSOCCHANGED = 0x08000000, SHCNF_IDLIST = 0x0000
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
desk2d_postinstall_unlock_only:
  Call Desk2DReleaseUpdateLockOnly
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Serialize uninstallation with any concurrent installer or /UPDATE using the same
  ; cross-session directory lock ($INSTDIR\desk2d.lck). Held until POSTUNINSTALL
  ; (after all file and registry deletions complete), UninstFiles Leave, or un.onUninstFailed.
  ; NOTE: File-association cleanup runs ONLY in Desk2DCleanupFileAssociations AFTER
  ; CheckIfAppIsRunning succeeds, so cancelling uninstall leaves all associations intact.
  StrCpy $Desk2DUninstLockHandle 0
  IfFileExists "$INSTDIR\*.*" 0 desk2d_preuninstall_lock_done
  Push $0
  Push $2
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.lck", i 0x40000000, i 0, p 0, i 2, i 0x04000002, p 0) p .r0 ?e'
  Pop $2
  IntCmp $0 -1 desk2d_preuninstall_lock_err
  IntCmp $0 0 desk2d_preuninstall_lock_err
  StrCpy $Desk2DUninstLockHandle $0
  Pop $2
  Pop $0
  Goto desk2d_preuninstall_lock_done

desk2d_preuninstall_lock_err:
  IntCmp $2 32 desk2d_preuninstall_lock_busy
  IfSilent desk2d_preuninstall_lock_abort
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not lock its installation folder for uninstalling (access denied).$\r$\n$\r$\nPlease re-run the uninstaller with permission to modify this folder."
  Goto desk2d_preuninstall_lock_abort

desk2d_preuninstall_lock_busy:
  IfSilent desk2d_preuninstall_lock_abort
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D installer or updater is currently running.$\r$\n$\r$\nPlease wait for it to finish before uninstalling."

desk2d_preuninstall_lock_abort:
  Pop $2
  Pop $0
  Abort

desk2d_preuninstall_lock_done:
!macroend

!macro Desk2DCleanupFileAssociations
  ; Invoked in Section Uninstall AFTER CheckIfAppIsRunning succeeds (still under
  ; $Desk2DUninstLockHandle), so cancelling uninstall never breaks file associations.
  ; Preserve existing file associations, PreviousHandlers & InstallerDeclinedAssoc during /UPDATE.
  StrCmp $UpdateMode 1 desk2d_cleanup_assoc_done

  ; Restore previous .dwg default handler if it currently points to Desk2D.dwg
  ReadRegStr $0 SHCTX "Software\Classes\.dwg" ""
  StrCmp $0 "Desk2D.dwg" 0 desk2d_uninst_dwg_done
  ReadRegStr $1 SHCTX "Software\Desk2D\PreviousHandlers" ".dwg"
  StrCmp $1 "" desk2d_uninst_dwg_clear
  StrCmp $1 "__NONE__" desk2d_uninst_dwg_clear
  WriteRegStr SHCTX "Software\Classes\.dwg" "" "$1"
  Goto desk2d_uninst_dwg_done
desk2d_uninst_dwg_clear:
  DeleteRegValue SHCTX "Software\Classes\.dwg" ""
desk2d_uninst_dwg_done:

  ; Restore previous .dxf default handler if it currently points to Desk2D.dxf
  ReadRegStr $0 SHCTX "Software\Classes\.dxf" ""
  StrCmp $0 "Desk2D.dxf" 0 desk2d_uninst_dxf_done
  ReadRegStr $1 SHCTX "Software\Desk2D\PreviousHandlers" ".dxf"
  StrCmp $1 "" desk2d_uninst_dxf_clear
  StrCmp $1 "__NONE__" desk2d_uninst_dxf_clear
  WriteRegStr SHCTX "Software\Classes\.dxf" "" "$1"
  Goto desk2d_uninst_dxf_done
desk2d_uninst_dxf_clear:
  DeleteRegValue SHCTX "Software\Classes\.dxf" ""
desk2d_uninst_dxf_done:

  ; Clean up Desk2D ProgIDs, OpenWithProgids entries, and Capabilities
  DeleteRegValue SHCTX "Software\Classes\.dwg\OpenWithProgids" "Desk2D.dwg"
  DeleteRegValue SHCTX "Software\Classes\.dxf\OpenWithProgids" "Desk2D.dxf"
  DeleteRegValue SHCTX "Software\Classes\.f2d\OpenWithProgids" "Desk2D.f2d"
  DeleteRegValue SHCTX "Software\Classes\.dwt\OpenWithProgids" "Desk2D.dwt"
  DeleteRegKey SHCTX "Software\Classes\Desk2D.dwg"
  DeleteRegKey SHCTX "Software\Classes\Desk2D.dxf"
  DeleteRegKey SHCTX "Software\Classes\Desk2D.f2d"
  DeleteRegKey SHCTX "Software\Classes\Desk2D.dwt"
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Desk2D"
  DeleteRegKey SHCTX "Software\Desk2D"
  DeleteRegValue HKCU "Software\Desk2D" "InstallerDeclinedAssoc"

  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'

desk2d_cleanup_assoc_done:
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Release the cross-session directory lock AFTER all file and registry uninstall mutations
  ; complete; FILE_FLAG_DELETE_ON_CLOSE deletes desk2d.lck so RMDir "$INSTDIR" succeeds.
  Call un.Desk2DReleaseUninstLock
  Delete "$INSTDIR\desk2d.lck"
!macroend
