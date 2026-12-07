; Desk2D NSIS Installer Hooks (GPL-3.0-or-later)
; 1. Guards in-app /UPDATE upgrades against WiX MSI coexistence and active Windows Installer
;    sessions BEFORE PageReinstall runs.
; 2. Serializes ALL install and uninstall paths mutating $INSTDIR via a cross-session
;    directory lock ($INSTDIR\.desk2d-update.lock), enforces anti-downgrade under the lock,
;    extracts /UPDATE to desk2d.exe.new while desk2d.exe stays launchable, verifies the
;    pre-swap DisplayVersion write, swaps via ReplaceFileW (handling error 1177 recovery),
;    and rolls back under the lock in .onInstFailed on failure.
; 3. Registers Desk2D ProgIDs + Windows Default Apps Capabilities and interactively
;    asks the user whether to associate .DWG and .DXF drawing files with Desk2D.

Var Desk2DPreupdateSwapped
Var Desk2DUpdateLockHandle
Var Desk2DUninstLockHandle
Var Desk2DPrevDisplayVersion
Var Desk2DDisplayVersionUpdated
Var Desk2DMissingExeAbort

; Runs BEFORE MUI_PAGE_WELCOME and BEFORE Tauri's PageReinstall/PageLeaveReinstall.
; On normal installs (without /UPDATE), aborts immediately to skip this page with zero UI.
; On /UPDATE launches, checks for an active Windows Installer mutex (Global\_MSIExecute)
; both before and after scanning HKLM Uninstall (64-bit & 32-bit views) for a Desk2D
; WiX/MSI entry, and terminates safely with Quit BEFORE PageLeaveReinstall can invoke msiexec.
Function Desk2DPreUpdateWixGuard
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4

  ; Strip executable path first so apostrophes in paths (e.g. C:\Users\O'Brien\setup.exe)
  ; cannot confuse FileFunc's GetOptions quote scanner.
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/UPDATE" $1
  IfErrors desk2d_wixguard_skip

  ; Check 1: Active Windows Installer session (SYNCHRONIZE = 0x00100000).
  ; Non-zero handle OR GetLastError()==5 (ERROR_ACCESS_DENIED) proves Global\_MSIExecute exists.
  System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "Global\_MSIExecute") p .r0 ?e'
  Pop $1
  IntCmp $0 0 desk2d_wixguard_mtx1_err
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_wixguard_found
desk2d_wixguard_mtx1_err:
  IntCmp $1 5 desk2d_wixguard_found

  ; Pass 1: native registry view (64-bit on x64 via context.nsh, 32-bit on x86)
  StrCpy $0 0
desk2d_wixguard_loop64:
  EnumRegKey $1 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall" $0
  StrCmp $1 "" desk2d_wixguard_try32
  IntOp $0 $0 + 1
  ReadRegStr $2 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
  StrCmp $2 "Desk2D" 0 desk2d_wixguard_loop64
  ReadRegStr $3 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
  ${StrCase} $3 $3 "L"
  ${StrLoc} $4 $3 "msiexec" ">"
  StrCmp $4 "" desk2d_wixguard_loop64
  Goto desk2d_wixguard_found

desk2d_wixguard_try32:
  ${If} ${RunningX64}
    SetRegView 32
    StrCpy $0 0
  desk2d_wixguard_loop32:
    EnumRegKey $1 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" desk2d_wixguard_restore_view
    IntOp $0 $0 + 1
    ReadRegStr $2 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    StrCmp $2 "Desk2D" 0 desk2d_wixguard_loop32
    ReadRegStr $3 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
    ${StrCase} $3 $3 "L"
    ${StrLoc} $4 $3 "msiexec" ">"
    StrCmp $4 "" desk2d_wixguard_loop32
    SetRegView lastused
    Goto desk2d_wixguard_found
  desk2d_wixguard_restore_view:
    SetRegView lastused
  ${EndIf}

  ; Check 2: Re-check Global\_MSIExecute after scanning Uninstall to catch an MSI that started mid-scan.
  System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "Global\_MSIExecute") p .r0 ?e'
  Pop $1
  IntCmp $0 0 desk2d_wixguard_mtx2_err
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_wixguard_found
desk2d_wixguard_mtx2_err:
  IntCmp $1 5 desk2d_wixguard_found

desk2d_wixguard_skip:
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  Abort

desk2d_wixguard_found:
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  IfSilent desk2d_wixguard_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "A Desk2D MSI installation or active Windows Installer session was detected on this machine.$\r$\n$\r$\nDesk2D was not updated. Please reopen Desk2D and install the latest version manually."
desk2d_wixguard_quit:
  SetErrorLevel 1
  Quit
FunctionEnd

Page custom Desk2DPreUpdateWixGuard

; Safety net: ONLY when THIS installer owns $Desk2DUpdateLockHandle, clean up staged
; desk2d.exe.new (only when another executable/backup exists), restore desk2d.exe.preupdate
; (both post-swap and partial-move error 1177), restore DisplayVersion with explicit error
; checking if it was pre-updated, report accurate recovery guidance if needed, and ONLY THEN
; release the lock handle.
Function .onInstFailed
  ; Never touch staging/backup files if this installer never acquired the directory lock
  ; (e.g. second concurrent installer that hit lock_busy).
  IntCmp $Desk2DUpdateLockHandle 0 desk2d_oninstfailed_done
  IntCmp $Desk2DUpdateLockHandle -1 desk2d_oninstfailed_done

  ; Only delete desk2d.exe.new if desk2d.exe or desk2d.exe.preupdate exists (never destroy the
  ; last binary left in $INSTDIR if an external tool quarantined both desk2d.exe and .preupdate).
  IfFileExists "$INSTDIR\desk2d.exe" desk2d_oninstfailed_del_new
  IfFileExists "$INSTDIR\desk2d.exe.preupdate" desk2d_oninstfailed_del_new desk2d_oninstfailed_check_restore
desk2d_oninstfailed_del_new:
  Delete "$INSTDIR\desk2d.exe.new"

desk2d_oninstfailed_check_restore:
  ; Case 1: Swap succeeded ($Desk2DPreupdateSwapped=="1") -> swap .preupdate back over desk2d.exe.
  ; Case 2: ReplaceFileW hit error 1177 (desk2d.exe missing, .preupdate present) -> Rename back.
  IfFileExists "$INSTDIR\desk2d.exe.preupdate" 0 desk2d_oninstfailed_check_outcome
  StrCmp $Desk2DPreupdateSwapped "1" desk2d_oninstfailed_do_restore
  IfFileExists "$INSTDIR\desk2d.exe" desk2d_oninstfailed_check_outcome desk2d_oninstfailed_do_restore

desk2d_oninstfailed_do_restore:
  Push $0
  Push $1
  StrCpy $0 0
desk2d_oninstfailed_retry:
  IfFileExists "$INSTDIR\desk2d.exe" desk2d_oninstfailed_replace_back
  ; desk2d.exe is absent (error 1177 partial-move recovery) -> Rename .preupdate directly.
  ClearErrors
  Rename "$INSTDIR\desk2d.exe.preupdate" "$INSTDIR\desk2d.exe"
  IfErrors desk2d_oninstfailed_next desk2d_oninstfailed_restored

desk2d_oninstfailed_replace_back:
  ; REPLACEFILE_IGNORE_MERGE_ERRORS = 0x00000002
  System::Call 'kernel32::ReplaceFileW(w "$INSTDIR\desk2d.exe", w "$INSTDIR\desk2d.exe.preupdate", p 0, i 2, p 0, p 0) i .r1'
  IntCmp $1 0 desk2d_oninstfailed_next desk2d_oninstfailed_restored desk2d_oninstfailed_restored

desk2d_oninstfailed_next:
  IntOp $0 $0 + 1
  IntCmp $0 8 desk2d_oninstfailed_pop
  Sleep 250
  Goto desk2d_oninstfailed_retry

desk2d_oninstfailed_restored:
  StrCpy $Desk2DPreupdateSwapped ""
desk2d_oninstfailed_pop:
  Pop $1
  Pop $0

desk2d_oninstfailed_check_outcome:
  ; Report accurate post-rollback guidance if recovery failed or if we deferred the abort dialog
  ; because desk2d.exe was absent during error 1177 recovery.
  StrCmp $Desk2DPreupdateSwapped "1" desk2d_oninstfailed_rollback_failed
  StrCmp $Desk2DMissingExeAbort "1" 0 desk2d_oninstfailed_restore_ver
  IfFileExists "$INSTDIR\desk2d.exe" desk2d_oninstfailed_recovered_msg desk2d_oninstfailed_rollback_failed

desk2d_oninstfailed_recovered_msg:
  IfSilent desk2d_oninstfailed_restore_ver
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not finish replacing its executable, so your previous version was restored safely.$\r$\n$\r$\nPlease try updating again or download and run the Desk2D installer manually."
  Goto desk2d_oninstfailed_restore_ver

desk2d_oninstfailed_rollback_failed:
  IfSilent desk2d_oninstfailed_restore_ver
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not restore its executable automatically after an interrupted update.$\r$\n$\r$\nRecovery is required: please download and run the Desk2D installer manually to repair your installation."

desk2d_oninstfailed_restore_ver:
  ; Restore prior DisplayVersion ONLY if we pre-updated it and desk2d.exe is back on the old build.
  StrCmp $Desk2DDisplayVersionUpdated "1" 0 desk2d_oninstfailed_release_lock
  StrCmp $Desk2DPreupdateSwapped "1" desk2d_oninstfailed_release_lock
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_oninstfailed_release_lock
  ClearErrors
  StrCmp $Desk2DPrevDisplayVersion "" desk2d_oninstfailed_del_ver
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\Desk2D" "DisplayVersion" "$Desk2DPrevDisplayVersion"
  Goto desk2d_oninstfailed_ver_check
desk2d_oninstfailed_del_ver:
  DeleteRegValue SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\Desk2D" "DisplayVersion"
desk2d_oninstfailed_ver_check:
  IfErrors desk2d_oninstfailed_ver_err
  StrCpy $Desk2DDisplayVersionUpdated ""
  Goto desk2d_oninstfailed_release_lock

desk2d_oninstfailed_ver_err:
  IfSilent desk2d_oninstfailed_release_lock
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D restored the previous executable, but could not restore its Windows version registry entry.$\r$\n$\r$\nPlease download and run the Desk2D installer manually to repair the version metadata."

desk2d_oninstfailed_release_lock:
  System::Call 'kernel32::CloseHandle(p $Desk2DUpdateLockHandle)'
  StrCpy $Desk2DUpdateLockHandle 0
desk2d_oninstfailed_done:
FunctionEnd

; Uninstaller failure safety net: release $Desk2DUninstLockHandle if Section Uninstall aborts.
Function un.onUninstFailed
  IntCmp $Desk2DUninstLockHandle 0 desk2d_ununinstfailed_done
  IntCmp $Desk2DUninstLockHandle -1 desk2d_ununinstfailed_done
  System::Call 'kernel32::CloseHandle(p $Desk2DUninstLockHandle)'
  StrCpy $Desk2DUninstLockHandle 0
desk2d_ununinstfailed_done:
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ; For ALL installations (manual, silent, passive, and /UPDATE):
  ; 0. Acquire an exclusive cross-session directory lock file ($INSTDIR\.desk2d-update.lock,
  ;    FILE_ATTRIBUTE_HIDDEN | FILE_FLAG_DELETE_ON_CLOSE; a power-loss leftover is reopened
  ;    cleanly via CREATE_ALWAYS on the next run and deleted on close/uninstall).
  ;    The lock stays held until NSIS_HOOK_POSTINSTALL (commit) or .onInstFailed (rollback),
  ;    serializing manual installs, /UPDATE upgrades, and uninstalls targeting the same folder.
  ; 1. Under the lock, enforce SemVer anti-downgrade against SHCTX "${UNINSTKEY}\DisplayVersion"
  ;    for /UPDATE (and for silent/passive installs when ALLOWDOWNGRADES is false) so a delayed
  ;    older installer can never race and overwrite a newer installed version.
  ; 2. During /UPDATE: self-heal if a prior crash left .preupdate without desk2d.exe, require an
  ;    existing desk2d.exe in $INSTDIR, and poll up to 3s (12x250ms) to confirm no Desk2D window
  ;    holds desk2d.exe locked while leaving desk2d.exe untouched during desk2d.exe.new extraction.
  StrCpy $Desk2DPreupdateSwapped ""
  StrCpy $Desk2DUpdateLockHandle 0
  StrCpy $Desk2DPrevDisplayVersion ""
  StrCpy $Desk2DDisplayVersionUpdated ""
  StrCpy $Desk2DMissingExeAbort ""

  Push $0
  Push $1
  Push $2

  ; Acquire exclusive cross-session directory lock for EVERY install mode:
  ; GENERIC_WRITE (0x40000000), dwShareMode=0 (exclusive), CREATE_ALWAYS (2),
  ; FILE_ATTRIBUTE_HIDDEN (0x2) | FILE_FLAG_DELETE_ON_CLOSE (0x04000000) = 0x04000002
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\.desk2d-update.lock", i 0x40000000, i 0, p 0, i 2, i 0x04000002, p 0) p .r0 ?e'
  Pop $2
  IntCmp $0 -1 desk2d_preinstall_lockfile_err
  IntCmp $0 0 desk2d_preinstall_lockfile_err
  StrCpy $Desk2DUpdateLockHandle $0

  ; Anti-downgrade guard under the serialized directory lock:
  ; always active for /UPDATE, and also active for non-interactive (/S or /P) installs when
  ; ALLOWDOWNGRADES is false.
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  StrCpy $Desk2DPrevDisplayVersion $0
  StrCmp $UpdateMode 1 desk2d_preinstall_check_ver
  !if "${ALLOWDOWNGRADES}" == "false"
    IfSilent desk2d_preinstall_check_ver
    StrCmp $PassiveMode 1 desk2d_preinstall_check_ver
  !endif
  Goto desk2d_preinstall_ver_ok

desk2d_preinstall_check_ver:
  StrCmp $0 "" desk2d_preinstall_ver_ok
  nsis_tauri_utils::SemverCompare "${VERSION}" $0
  Pop $1
  IntCmp $1 -1 desk2d_preinstall_downgrade_abort
desk2d_preinstall_ver_ok:

  ; Non-/UPDATE installs keep holding $Desk2DUpdateLockHandle through Section Install -> POSTINSTALL.
  StrCmp $UpdateMode 1 0 desk2d_preinstall_pop_done

  ; Self-heal if an earlier power loss or ReplaceFileW error 1177 left .preupdate without desk2d.exe.
  IfFileExists "$INSTDIR\desk2d.exe" desk2d_preinstall_has_exe
  IfFileExists "$INSTDIR\desk2d.exe.preupdate" 0 desk2d_preinstall_missing_exe
  ClearErrors
  Rename "$INSTDIR\desk2d.exe.preupdate" "$INSTDIR\desk2d.exe"
  IfErrors desk2d_preinstall_access_denied desk2d_preinstall_has_exe

desk2d_preinstall_missing_exe:
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "No existing Desk2D installation was found in the target folder for this in-app update.$\r$\n$\r$\nDesk2D was not updated. Please download and run the installer directly."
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
  ; Clear any leftover staged .new file from an earlier killed run; keep desk2d.exe untouched!
  Delete "$INSTDIR\desk2d.exe.new"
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
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D installer or updater is already running.$\r$\n$\r$\nPlease wait for it to finish before retrying."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_downgrade_abort:
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "A newer version of Desk2D ($0) is already installed.$\r$\n$\r$\nThis older update (${VERSION}) was cancelled safely."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_abort:
  IntCmp $2 5 desk2d_preinstall_access_denied
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D window or user session is still running.$\r$\n$\r$\nThe update was cancelled safely so no open CAD drawing is force-closed. Please close all other Desk2D windows and try again."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_access_denied:
  IfSilent desk2d_preinstall_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not lock its installation folder for updating (access denied).$\r$\n$\r$\nThe update was cancelled safely without closing any open drawings. Please re-run the installer with permission to update this folder."

desk2d_preinstall_abort_pop:
  ; Keep $Desk2DUpdateLockHandle open across Abort so .onInstFailed releases it cleanly.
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
  ; Swap the fully extracted $INSTDIR\desk2d.exe.new over $INSTDIR\desk2d.exe via
  ; ReplaceFileW (REPLACEFILE_IGNORE_MERGE_ERRORS = 2), saving the previous working binary
  ; to $INSTDIR\desk2d.exe.preupdate.
  ; 1. Poll exclusive CreateFileW on desk2d.exe first so we abort cleanly without killing
  ;    any Desk2D window that opened during extraction.
  ; 2. Pre-record DisplayVersion = ${VERSION} right before ReplaceFileW and check IfErrors
  ;    (aborting BEFORE mutating desk2d.exe if the registry write fails; restored on rollback
  ;    in .onInstFailed) so a kill immediately after ReplaceFileW can never leave DisplayVersion
  ;    behind the newer on-disk binary.
  ; 3. If ReplaceFileW returns ERROR_UNABLE_TO_MOVE_REPLACEMENT_2 (1177) leaving desk2d.exe
  ;    absent while .preupdate exists, immediately restore desk2d.exe via Rename before retry/abort.
  Push $0
  Push $1
  Push $2
  StrCpy $1 0
  StrCpy $2 0
desk2d_swap_loop:
  ; Recover immediately if a prior ReplaceFileW attempt left desk2d.exe missing (error 1177).
  IfFileExists "$INSTDIR\desk2d.exe" desk2d_swap_probe
  IfFileExists "$INSTDIR\desk2d.exe.preupdate" 0 desk2d_swap_abort
  ClearErrors
  Rename "$INSTDIR\desk2d.exe.preupdate" "$INSTDIR\desk2d.exe"
  IfErrors desk2d_swap_retry

desk2d_swap_probe:
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.exe", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p .r0 ?e'
  Pop $2
  IntCmp $0 -1 desk2d_swap_retry
  IntCmp $0 0 desk2d_swap_retry
  System::Call 'kernel32::CloseHandle(p r0)'

  ; Advance DisplayVersion before swap so a hard kill right after swap still blocks downgrades
  ; (retrying ${VERSION} remains allowed since SemverCompare returns 0; .onInstFailed restores on abort).
  ; Abort BEFORE calling ReplaceFileW if recording DisplayVersion fails!
  StrCmp $Desk2DDisplayVersionUpdated "1" desk2d_swap_ver_ready
  ClearErrors
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  IfErrors desk2d_swap_reg_error
  StrCpy $Desk2DDisplayVersionUpdated "1"
desk2d_swap_ver_ready:

  ; REPLACEFILE_IGNORE_MERGE_ERRORS = 0x00000002
  System::Call 'kernel32::ReplaceFileW(w "$INSTDIR\desk2d.exe", w "$INSTDIR\desk2d.exe.new", w "$INSTDIR\desk2d.exe.preupdate", i 2, p 0, p 0) i .r0 ?e'
  Pop $2
  IntCmp $0 0 desk2d_swap_check_1177 desk2d_swap_ok desk2d_swap_ok

desk2d_swap_check_1177:
  ; If ReplaceFileW moved desk2d.exe to .preupdate and failed to move .new (error 1177),
  ; restore desk2d.exe immediately so retries and abort never leave the folder without an exe.
  IfFileExists "$INSTDIR\desk2d.exe" desk2d_swap_retry
  IfFileExists "$INSTDIR\desk2d.exe.preupdate" 0 desk2d_swap_retry
  ClearErrors
  Rename "$INSTDIR\desk2d.exe.preupdate" "$INSTDIR\desk2d.exe"

desk2d_swap_retry:
  IntOp $1 $1 + 1
  IntCmp $1 12 desk2d_swap_abort
  Sleep 250
  Goto desk2d_swap_loop

desk2d_swap_ok:
  StrCpy $Desk2DPreupdateSwapped "1"
  Goto desk2d_swap_done

desk2d_swap_reg_error:
  IfFileExists "$INSTDIR\desk2d.exe" 0 +2
    Delete "$INSTDIR\desk2d.exe.new"
  IfSilent desk2d_swap_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not update its Windows version registry entry (access denied or registry error).$\r$\n$\r$\nThe update was cancelled safely and your previous Desk2D executable remains intact."
  Goto desk2d_swap_abort_pop

desk2d_swap_abort:
  IfFileExists "$INSTDIR\desk2d.exe" desk2d_swap_abort_has_exe
  ; desk2d.exe is currently missing (error 1177 recovery failed or external removal).
  ; Never delete desk2d.exe.new if .preupdate is also absent.
  IfFileExists "$INSTDIR\desk2d.exe.preupdate" 0 desk2d_swap_missing_all
  Delete "$INSTDIR\desk2d.exe.new"
  ; Defer the user dialog to .onInstFailed so it reports the exact post-rollback outcome.
  StrCpy $Desk2DMissingExeAbort "1"
  Goto desk2d_swap_abort_pop

desk2d_swap_missing_all:
  IfSilent desk2d_swap_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not locate its executable in the installation folder to finish updating.$\r$\n$\r$\nRecovery is required: please download and run the Desk2D installer manually to repair your installation."
  Goto desk2d_swap_abort_pop

desk2d_swap_abort_has_exe:
  Delete "$INSTDIR\desk2d.exe.new"
  IntCmp $2 5 desk2d_swap_access_denied
  IntCmp $2 1177 desk2d_swap_replace_err
  IfSilent desk2d_swap_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D window or user session is still running.$\r$\n$\r$\nThe update was cancelled safely so no open CAD drawing is force-closed. Please close all other Desk2D windows and try again."
  Goto desk2d_swap_abort_pop

desk2d_swap_replace_err:
  IfSilent desk2d_swap_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not replace its executable (Windows file replacement error 1177).$\r$\n$\r$\nYour previous Desk2D executable was restored safely. Please try again or download and run the Desk2D installer manually."
  Goto desk2d_swap_abort_pop

desk2d_swap_access_denied:
  IfSilent desk2d_swap_abort_pop
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not replace its executable in the installation folder (access denied).$\r$\n$\r$\nThe update was cancelled safely and your previous Desk2D executable remains intact."

desk2d_swap_abort_pop:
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
  ; Only clean up updater staging/backup files while THIS installer owns $Desk2DUpdateLockHandle,
  ; after verifying the new $INSTDIR\desk2d.exe opens cleanly (dwShareMode=7: READ|WRITE|DELETE),
  ; then release the cross-session directory lock.
  IntCmp $Desk2DUpdateLockHandle 0 desk2d_postinstall_no_lock
  IntCmp $Desk2DUpdateLockHandle -1 desk2d_postinstall_no_lock
  Push $0
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.exe", i 0x80000000, i 7, p 0, i 3, i 0, p 0) p .r0'
  IntCmp $0 -1 desk2d_postinstall_keep_backup
  IntCmp $0 0 desk2d_postinstall_keep_backup
  System::Call 'kernel32::CloseHandle(p r0)'
  StrCpy $Desk2DPreupdateSwapped ""
  StrCpy $Desk2DDisplayVersionUpdated ""
  Delete "$INSTDIR\desk2d.exe.preupdate"
  Delete "$INSTDIR\desk2d.exe.new"
desk2d_postinstall_keep_backup:
  Pop $0
  System::Call 'kernel32::CloseHandle(p $Desk2DUpdateLockHandle)'
  StrCpy $Desk2DUpdateLockHandle 0
desk2d_postinstall_no_lock:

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

  ; 2. Interactively ask the user whether to associate .DWG and .DXF files with Desk2D
  ;    (skipped cleanly in silent /S, passive /P, and in-place /UPDATE installs).
  IfSilent desk2d_postinstall_notify
  StrCmp $PassiveMode 1 desk2d_postinstall_notify
  StrCmp $UpdateMode 1 desk2d_postinstall_notify
  MessageBox MB_YESNO|MB_ICONQUESTION \
    "Do you want to associate .DWG and .DXF drawing files with Desk2D?$\r$\n$\r$\nYes: Set Desk2D as the default app for .dwg and .dxf files.$\r$\nNo: Keep your current default app (Desk2D stays available under 'Open with' and in Settings)." \
    /SD IDNO IDYES desk2d_assoc_yes

  ; User declined: record preference so Desk2D does not immediately re-prompt on first launch
  WriteRegStr HKCU "Software\Desk2D" "InstallerDeclinedAssoc" "1"
  WriteRegStr SHCTX "Software\Desk2D" "InstallerDeclinedAssoc" "1"
  Goto desk2d_postinstall_notify

desk2d_assoc_yes:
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

desk2d_postinstall_notify:
  ; SHCNE_ASSOCCHANGED = 0x08000000, SHCNF_IDLIST = 0x0000
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Serialize uninstallation with any concurrent installer or /UPDATE using the same
  ; cross-session directory lock ($INSTDIR\.desk2d-update.lock). Held until POSTUNINSTALL
  ; (after all file and registry deletions complete) or un.onUninstFailed on abort.
  StrCpy $Desk2DUninstLockHandle 0
  IfFileExists "$INSTDIR\*.*" 0 desk2d_preuninstall_lock_done
  Push $0
  Push $2
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\.desk2d-update.lock", i 0x40000000, i 0, p 0, i 2, i 0x04000002, p 0) p .r0 ?e'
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
  ; Preserve existing file associations, PreviousHandlers & InstallerDeclinedAssoc during /UPDATE upgrades.
  StrCmp $UpdateMode 1 desk2d_preuninstall_done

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

desk2d_preuninstall_done:
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Release the cross-session directory lock AFTER all file and registry uninstall mutations
  ; complete; FILE_FLAG_DELETE_ON_CLOSE deletes .desk2d-update.lock so RMDir "$INSTDIR" succeeds.
  IntCmp $Desk2DUninstLockHandle 0 desk2d_postuninstall_cleanup
  IntCmp $Desk2DUninstLockHandle -1 desk2d_postuninstall_cleanup
  System::Call 'kernel32::CloseHandle(p $Desk2DUninstLockHandle)'
  StrCpy $Desk2DUninstLockHandle 0
desk2d_postuninstall_cleanup:
  Delete "$INSTDIR\.desk2d-update.lock"
!macroend
