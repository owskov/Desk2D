; Desk2D NSIS Installer Hooks (GPL-3.0-or-later)
; 1. Guards in-app /UPDATE upgrades in .onInit (covering GUI, /P, AND /S silent) against
;    /DESK2D_TARGET directory mismatches, WiX MSI coexistence, and active Windows Installer
;    sessions BEFORE PageReinstall or SetOutPath $INSTDIR can run.
; 2. Extracts all compressed payload files into per-process $PLUGINSDIR\stage BEFORE acquiring
;    $INSTDIR\desk2d.lck so no NSIS File decompression dialog can ever hold the
;    directory lock. Under the lock, revalidates the verified target directory and exact Rust
;    semver::Version anti-downgrade oracle, stages .new files via reparse-safe CreateFileW(CREATE_NEW)
;    + FlushFileBuffers, verifies DisplayVersion writes, atomically swaps uninstall.exe then
;    desk2d.exe via single same-volume MoveFileExW(..., 9), verifies & pins both live binaries
;    with FILE_SHARE_READ (denying write/delete) against $PLUGINSDIR\stage\ SHA-256 digests through
;    COMMITTED WAL publication and backup cleanup, holds the lock across all ProgID/Capabilities
;    writes, and runs rollback + DisplayVersion restore + lock release BEFORE any modal dialog or Abort.
; 3. Cleans up Desk2D ProgIDs/Capabilities on uninstall ONLY AFTER CheckIfAppIsRunning succeeds.

Var Desk2DIsUpdateRun
Var Desk2DRepairMode
Var Desk2DRepairTargetDir
Var Desk2DApprovedDowngradeVer
Var Desk2DMaintUninst
Var Desk2DMaintExpectedVer
Var Desk2DMaintExpectedDir
Var Desk2DMaintPinHandle
Var Desk2DPinMainHandle
Var Desk2DPinUninstHandle
Var Desk2DUserLockHandle
Var Desk2DUninstUserLockHandle
Var Desk2DUninstOwnsReg
Var Desk2DUninstOwnsManu
Var Desk2DUninstCanDeleteAppData
Var Desk2DUninstHadDirLock
Var Desk2DUninstSam
Var Desk2DUninstKeyPath
Var Desk2DManuKeyPath
Var Desk2DIsBothMode
Var Desk2DIsPassive
Var Desk2DOrigSilent
Var Desk2DUninstIsAllUsers
Var Desk2DUninstIsPassive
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
Var Desk2DLastCopyErr
Var Desk2DNsisAdminNs
Var Desk2DNsisGlobalMutex
Var Desk2DNsisLocalMutex
Var Desk2DUninstAdminNs
Var Desk2DUninstGlobalMutex
Var Desk2DUninstLocalMutex
Var Desk2DNsisRegRoot
Var Desk2DNsisRegPid
Var Desk2DUninstRegRoot
Var Desk2DUninstRegPid
Var Desk2DActiveRegRoot
Var Desk2DActiveRegSam
Var Desk2DActiveHiveTag
Var Desk2DCommittedFileId

; Normalizes a directory path on top of the stack by stripping surrounding quotes and trailing
; path separators ('\' and '/'). Preserves all registers.
!macro Desk2DNormalizeDirBody _uid
  Exch $0
  Push $1
desk2d_norm_lead_${_uid}:
  StrCpy $1 $0 1
  StrCmp $1 '"' 0 desk2d_norm_tail_${_uid}
  StrCpy $0 $0 "" 1
  Goto desk2d_norm_lead_${_uid}
desk2d_norm_tail_${_uid}:
  StrCpy $1 $0 1 -1
  StrCmp $1 '"' desk2d_norm_pop_${_uid}
  StrCmp $1 '\' desk2d_norm_pop_${_uid}
  StrCmp $1 '/' desk2d_norm_pop_${_uid}
  Goto desk2d_norm_done_${_uid}
desk2d_norm_pop_${_uid}:
  StrCpy $0 $0 -1
  Goto desk2d_norm_tail_${_uid}
desk2d_norm_done_${_uid}:
  Pop $1
  Exch $0
!macroend

Function Desk2DNormalizeDir
  !insertmacro Desk2DNormalizeDirBody "inst"
FunctionEnd

Function un.Desk2DNormalizeDir
  !insertmacro Desk2DNormalizeDirBody "un"
FunctionEnd

; Exact case-insensitive standalone command-line switch matcher backed by Win32 GetCommandLineW +
; CommandLineToArgvW (skips argv[0] executable path, avoids NSIS GetOptions prefix collisions such
; as "/DELETEAPPDATA=false" or "/DESK2D_UNINSTALL_FOO", and is immune to 1024-char $CMDLINE caps).
; Stack in:  Push "/SWITCH"; Call [un.]Desk2DHasExactCmdSwitch; Pop $found ("1" or "0")
; Preserves $0-$7.
!macro Desk2DHasExactCmdSwitchBody SFX
  Exch $0 ; $0 = target switch (e.g. "/DESK2D_UNINSTALL")
  Push $1 ; lpCmdLine
  Push $2 ; argc
  Push $3 ; argv
  Push $4 ; result ("0" or "1")
  Push $5 ; loop index
  Push $6 ; scratch addr / cmp
  Push $7 ; argv[i] pointer

  StrCpy $4 "0"
  StrCmp $0 "" desk2d_sw_done_${SFX}
  System::Call 'kernel32::GetCommandLineW() p .r1'
  StrCmp $1 "0" desk2d_sw_done_${SFX}
  StrCmp $1 "" desk2d_sw_done_${SFX}
  StrCpy $2 0
  System::Call 'shell32::CommandLineToArgvW(p r1, *i .r2) p .r3'
  StrCmp $3 "0" desk2d_sw_done_${SFX}
  StrCmp $3 "" desk2d_sw_done_${SFX}

  ; Start at index 1 (skip argv[0] = executable path).
  StrCpy $5 1
desk2d_sw_loop_${SFX}:
  IntCmp $5 $2 desk2d_sw_free_${SFX} 0 desk2d_sw_free_${SFX}
  System::Int64Op $5 * ${NSIS_PTR_SIZE}
  Pop $6
  System::Int64Op $3 + $6
  Pop $6
  System::Call '*$6(p .r7)'
  StrCmp $7 "0" desk2d_sw_next_${SFX}
  StrCmp $7 "" desk2d_sw_next_${SFX}
  ; Ordinal case-insensitive comparison (CSTR_EQUAL = 2; immune to thread locale rules).
  System::Call 'kernel32::CompareStringOrdinal(p r7, i -1, w r0, i -1, i 1) i .r6'
  IntCmp $6 2 desk2d_sw_found_${SFX}
desk2d_sw_next_${SFX}:
  IntOp $5 $5 + 1
  Goto desk2d_sw_loop_${SFX}

desk2d_sw_found_${SFX}:
  StrCpy $4 "1"
desk2d_sw_free_${SFX}:
  System::Call 'kernel32::LocalFree(p r3)'
desk2d_sw_done_${SFX}:
  StrCpy $0 $4
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
!macroend

Function Desk2DHasExactCmdSwitch
  !insertmacro Desk2DHasExactCmdSwitchBody "inst"
FunctionEnd

Function un.Desk2DHasExactCmdSwitch
  !insertmacro Desk2DHasExactCmdSwitchBody "un"
FunctionEnd

; Returns "1" iff the normalized path on top of the stack is an absolute non-root local drive path
; (e.g. "C:\Program Files\Desk2D", rejecting ".", relative paths, bare "C:", and network/UNC roots).
; Preserves $0-$2.
Function Desk2DIsAbsoluteDriveDir
  Exch $0
  Push $1
  Push $2
  StrLen $1 $0
  IntCmp $1 4 0 desk2d_abs_no 0
  StrCpy $1 $0 1 1
  StrCmp $1 ":" 0 desk2d_abs_no
  StrCpy $1 $0 1 2
  StrCmp $1 "\" 0 desk2d_abs_no
  StrCpy $1 $0 3
  System::Call 'kernel32::GetDriveTypeW(w r1) i .r2'
  IntCmp $2 2 desk2d_abs_yes ; DRIVE_REMOVABLE
  IntCmp $2 3 desk2d_abs_yes ; DRIVE_FIXED
  IntCmp $2 6 desk2d_abs_yes ; DRIVE_RAMDISK
desk2d_abs_no:
  StrCpy $0 "0"
  Goto desk2d_abs_done
desk2d_abs_yes:
  StrCpy $0 "1"
desk2d_abs_done:
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Returns "1" if dir is an absolute local drive path AND "$dir\desk2d.txn" exists or cannot be
; confirmed absent (fail-closed on any GetFileAttributesW error other than 2/3), or "0" if dir is
; empty, non-local/UNC, or desk2d.txn is confirmed absent. Used by PageReinstall, PageLeaveReinstall,
; and NSIS_HOOK_PREINSTALL so recovery never triggers SMB probes or runs the old uninstaller.
; Preserves $0-$2.
Function Desk2DHasTxnInDir
  Exch $0 ; dir
  Push $1
  Push $2
  Push $0
  Call Desk2DNormalizeDir
  Pop $0
  Push $0
  Call Desk2DIsAbsoluteDriveDir
  Pop $1
  StrCmp $1 "1" 0 desk2d_hastxn_no
  System::Call 'kernel32::GetFileAttributesW(w "$0\desk2d.txn") i .r1 ?e'
  Pop $2
  IntCmp $1 -1 0 desk2d_hastxn_yes desk2d_hastxn_yes
  IntCmp $2 2 desk2d_hastxn_no
  IntCmp $2 3 desk2d_hastxn_no desk2d_hastxn_yes desk2d_hastxn_yes
desk2d_hastxn_no:
  StrCpy $0 "0"
  Goto desk2d_hastxn_done
desk2d_hastxn_yes:
  StrCpy $0 "1"
desk2d_hastxn_done:
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Acquires a non-admin, process-owned, cross-session exclusive lock file under
; SHGetFolderPathW(0x801C /* CSIDL_LOCAL_APPDATA | CSIDL_FLAG_CREATE */)\Temp\desk2d-user.lck.
; Called ONLY by non-admin processes (never across a UAC boundary by Admin), uses the built-in
; per-user Temp folder (never creating %ProgramData%\Desk2D or %LOCALAPPDATA%\Desk2D), and
; remains exclusively held across NSIS worker-thread exit until CloseHandle or process exit.
; Stack out: open HANDLE on success, "0" on contention/error. Preserves $0-$4.
!macro Desk2DAcquireUserTempLockBody _uid
  Push $0 ; handle / result
  Push $1 ; scratch
  Push $2 ; LocalAppData path
  Push $3 ; attr / rc
  Push $4 ; scratch

  System::Call 'shell32::SHGetFolderPathW(p 0, i 0x801C, p 0, i 0, w .r2) i .r3'
  IntCmp $3 0 0 desk2d_ulck_fail_${_uid} desk2d_ulck_fail_${_uid}
  StrCmp $2 "" desk2d_ulck_fail_${_uid}
  StrCpy $4 $2 1 -1
  StrCmp $4 "\" 0 desk2d_ulck_mkdir_${_uid}
  StrCpy $2 $2 -1
desk2d_ulck_mkdir_${_uid}:
  CreateDirectory "$2\Temp"
  System::Call 'kernel32::GetFileAttributesW(w "$2\Temp") i .r3'
  IntCmp $3 -1 desk2d_ulck_fail_${_uid}
  ; Must be an existing directory (0x10) and NOT a reparse point (0x0400).
  IntOp $4 $3 & 0x0010
  IntCmp $4 0 desk2d_ulck_fail_${_uid}
  IntOp $4 $3 & 0x0400
  IntCmp $4 0 0 desk2d_ulck_fail_${_uid} desk2d_ulck_fail_${_uid}

  ; GENERIC_WRITE (0x40000000), dwShareMode=0 (exclusive), OPEN_ALWAYS (4),
  ; FILE_FLAG_DELETE_ON_CLOSE | FILE_FLAG_OPEN_REPARSE_POINT | FILE_ATTRIBUTE_HIDDEN = 0x04200002.
  System::Call 'kernel32::CreateFileW(w "$2\Temp\desk2d-user.lck", i 0x40000000, i 0, p 0, i 4, i 0x04200002, p 0) p .r0'
  StrCmp $0 "-1" desk2d_ulck_fail_${_uid}
  StrCmp $0 "0" desk2d_ulck_fail_${_uid}
  StrCmp $0 "" desk2d_ulck_fail_${_uid}
  Goto desk2d_ulck_done_${_uid}

desk2d_ulck_fail_${_uid}:
  StrCpy $0 "0"
desk2d_ulck_done_${_uid}:
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
!macroend

Function Desk2DAcquireUserTempLock
  !insertmacro Desk2DAcquireUserTempLockBody "inst"
FunctionEnd

Function un.Desk2DAcquireUserTempLock
  !insertmacro Desk2DAcquireUserTempLockBody "un"
FunctionEnd

; Acquires an Admin-only, process-owned Windows Private Object Namespace bound to
; BUILTIN\Administrators (S-1-5-32-544). Standard users CANNOT create, open, or squat on this
; namespace (CreatePrivateNamespaceW returns NULL + ERROR_ACCESS_DENIED), and a second elevated
; Admin receives NULL + ERROR_ALREADY_EXISTS while the first Admin holds the handle.
; Automatically destroyed by the kernel on ClosePrivateNamespace(..., 1) or process exit.
; Stack out: open HANDLE on success, "0" on contention/error. Preserves $0-$4.
!macro Desk2DAcquireAdminPrivateNsBody _uid
  Push $0 ; bd handle / result
  Push $1 ; ns handle
  Push $2 ; admin SID
  Push $3 ; scratch rc
  Push $4 ; 8-byte ptr slot for &bd

  StrCpy $0 "0"
  StrCpy $1 "0"
  StrCpy $2 "0"
  StrCpy $4 "0"

  System::Alloc 8
  Pop $4
  StrCmp $4 "0" desk2d_pns_fail_${_uid}
  StrCmp $4 "" desk2d_pns_fail_${_uid}

  System::Call 'kernel32::CreateBoundaryDescriptorW(w "Desk2D_AdminLock_BD", i 0) p .r0'
  StrCmp $0 "0" desk2d_pns_fail_${_uid}
  StrCmp $0 "-1" desk2d_pns_fail_${_uid}
  System::Call '*$4(p r0)'

  System::Call 'advapi32::ConvertStringSidToSidW(w "S-1-5-32-544", *p .r2) i .r3'
  IntCmp $3 0 desk2d_pns_fail_${_uid}
  StrCmp $2 "0" desk2d_pns_fail_${_uid}

  System::Call 'kernel32::AddSIDToBoundaryDescriptor(p r4, p r2) i .r3'
  System::Call '*$4(p .r0)'
  IntCmp $3 0 desk2d_pns_fail_${_uid}

  System::Call 'kernel32::CreatePrivateNamespaceW(p 0, p r0, w "Desk2DAdm") p .r1'
  StrCmp $1 "0" desk2d_pns_fail_${_uid}
  StrCmp $1 "-1" desk2d_pns_fail_${_uid}
  Goto desk2d_pns_cleanup_${_uid}

desk2d_pns_fail_${_uid}:
  StrCpy $1 "0"
desk2d_pns_cleanup_${_uid}:
  StrCmp $0 "0" desk2d_pns_cl_sid_${_uid}
  StrCmp $0 "-1" desk2d_pns_cl_sid_${_uid}
  System::Call 'kernel32::DeleteBoundaryDescriptor(p r0)'
desk2d_pns_cl_sid_${_uid}:
  StrCmp $2 "0" desk2d_pns_cl_mem_${_uid}
  System::Call 'kernel32::LocalFree(p r2)'
desk2d_pns_cl_mem_${_uid}:
  StrCmp $4 "0" desk2d_pns_pop_${_uid}
  StrCmp $4 "" desk2d_pns_pop_${_uid}
  System::Free $4
desk2d_pns_pop_${_uid}:
  StrCpy $0 $1
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
!macroend

Function Desk2DAcquireAdminPrivateNs
  !insertmacro Desk2DAcquireAdminPrivateNsBody "inst"
FunctionEnd

Function un.Desk2DAcquireAdminPrivateNs
  !insertmacro Desk2DAcquireAdminPrivateNsBody "un"
FunctionEnd

; Dekker cross-session mutual-exclusion check against volatile <root>\Software\Desk2D_NsisActive
; (64-bit view).
; - When scanning HKLM (-2147483646, Admin-only): fails closed on errors; skips stale dead PIDs (87)
;   or recycled PIDs with mismatched CreationTime.
; - When scanning HKCU (-2147483647, user-writable — ONLY invoked for CurrentUser scope or AppData
;   preservation, NEVER to veto machine-scope AllUsers operations): treats ERROR_MORE_DATA (234) and
;   non-REG_SZ/malformed entries as invalid (skipped) so a medium-integrity process cannot DoS Admin
;   via oversized junk values.
; Stack in:  Push regRoot (-2147483647 or -2147483646); Call [un.]Desk2DHasLiveNsisInRoot; Pop $live
; Preserves $0-$9.
!macro Desk2DHasLiveNsisInRootBody _uid
  Exch $0 ; regRoot -> becomes hKey / result
  Push $1 ; rc / scratch
  Push $2 ; enum index
  Push $3 ; buf (264 B: [0..127] name WCHAR[64], [128..255] data WCHAR[64], [256..259] cch, [260..263] cb)
  Push $4 ; ptr cchName
  Push $5 ; ptr cbData
  Push $6 ; regType / hProc
  Push $7 ; ptr data
  Push $8 ; rc / exitCode / pid
  Push $9 ; stored CreationTime
  Push $R0 ; saved regRoot ("-2147483647" HKCU vs "-2147483646" HKLM)

  StrCpy $R0 $0 ; save regRoot
  StrCpy $1 $0 ; $1 = regRoot
  StrCpy $0 "0"
  StrCpy $3 "0"
  ; KEY_QUERY_VALUE | KEY_WOW64_64KEY = 0x0101
  System::Call 'advapi32::RegOpenKeyExW(p r1, w "Software\Desk2D_NsisActive", i 0, i 0x0101, *p .r0) i .r1'
  IntCmp $1 2 desk2d_hroot_none_${_uid}
  IntCmp $1 0 0 desk2d_hroot_live_${_uid} desk2d_hroot_live_${_uid}
  StrCmp $0 "0" desk2d_hroot_live_${_uid}
  StrCmp $0 "-1" desk2d_hroot_live_${_uid}

  System::Alloc 264
  Pop $3
  StrCmp $3 "0" desk2d_hroot_live_${_uid}
  StrCmp $3 "" desk2d_hroot_live_${_uid}

  System::Int64Op $3 + 128
  Pop $7
  System::Int64Op $3 + 256
  Pop $4
  System::Int64Op $3 + 260
  Pop $5
  StrCpy $2 0

desk2d_hroot_loop_${_uid}:
  System::Call 'ntdll::RtlZeroMemory(p r3, p 256)'
  System::Call '*$4(i 64, i 128)'
  System::Call 'advapi32::RegEnumValueW(p r0, i r2, p r3, p r4, p 0, *i .r6, p r7, p r5) i .r8'
  IntCmp $8 259 desk2d_hroot_none_${_uid} ; ERROR_NO_MORE_ITEMS
  IntCmp $8 234 desk2d_hroot_more_data_${_uid} ; ERROR_MORE_DATA
  IntCmp $8 0 0 desk2d_hroot_live_${_uid} desk2d_hroot_live_${_uid}
  IntOp $2 $2 + 1
  IntCmp $6 1 0 desk2d_hroot_loop_${_uid} desk2d_hroot_loop_${_uid} ; REG_SZ only

  ; Read PID string ($8) and stored CreationTime FILETIME string ($9)
  System::Call '*$3(&w64 .r8)'
  System::Call '*$7(&w64 .r9)'
  StrCmp $8 "" desk2d_hroot_loop_${_uid}
  StrCmp $9 "" desk2d_hroot_loop_${_uid}

  ; OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, FALSE, pid)
  System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r8) p .r6 ?e'
  Pop $1
  StrCmp $6 "0" desk2d_hroot_open_err_${_uid}
  StrCmp $6 "-1" desk2d_hroot_open_err_${_uid}

  ; Check STILL_ACTIVE (259) and exact CreationTime FILETIME match
  System::Call 'kernel32::GetExitCodeProcess(p r6, *i .r1) i .r8'
  IntCmp $8 0 desk2d_hroot_close_live_${_uid}
  IntCmp $1 259 desk2d_hroot_chk_times_${_uid}
  System::Call 'kernel32::CloseHandle(p r6)'
  Goto desk2d_hroot_loop_${_uid}

desk2d_hroot_chk_times_${_uid}:
  Push $5
  System::Call 'kernel32::GetProcessTimes(p r6, *l .r1, *l .r5, *l .r5, *l .r5) i .r8'
  Pop $5
  System::Call 'kernel32::CloseHandle(p r6)'
  IntCmp $8 0 desk2d_hroot_live_${_uid}
  StrCmp $1 $9 desk2d_hroot_live_${_uid} desk2d_hroot_loop_${_uid}

desk2d_hroot_close_live_${_uid}:
  System::Call 'kernel32::CloseHandle(p r6)'
  Goto desk2d_hroot_live_${_uid}

desk2d_hroot_more_data_${_uid}:
  ; For user-writable HKCU (-2147483647), treat oversized entries as malformed/invalid and skip.
  ; For Admin-only HKLM (-2147483646), fail closed.
  StrCmp $R0 "-2147483647" 0 desk2d_hroot_live_${_uid}
  IntOp $2 $2 + 1
  Goto desk2d_hroot_loop_${_uid}

desk2d_hroot_open_err_${_uid}:
  ; ERROR_INVALID_PARAMETER (87) means PID does not exist (stale dead entry).
  ; For HKCU (-2147483647), malformed non-Desk2D PIDs that fail access check are not allowed to DoS;
  ; for HKLM (-2147483646), ERROR_ACCESS_DENIED (5) on an elevated Admin PID fails closed ("1").
  IntCmp $1 87 desk2d_hroot_loop_${_uid}
  StrCmp $R0 "-2147483647" desk2d_hroot_loop_${_uid} desk2d_hroot_live_${_uid}

desk2d_hroot_none_${_uid}:
  StrCpy $1 "0"
  Goto desk2d_hroot_cleanup_${_uid}
desk2d_hroot_live_${_uid}:
  StrCpy $1 "1"
desk2d_hroot_cleanup_${_uid}:
  StrCmp $3 "0" desk2d_hroot_cl_key_${_uid}
  StrCmp $3 "" desk2d_hroot_cl_key_${_uid}
  System::Free $3
desk2d_hroot_cl_key_${_uid}:
  StrCmp $0 "0" desk2d_hroot_pop_${_uid}
  StrCmp $0 "-1" desk2d_hroot_pop_${_uid}
  System::Call 'advapi32::RegCloseKey(p r0)'
desk2d_hroot_pop_${_uid}:
  StrCpy $0 $1
  Pop $R0
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
!macroend

Function Desk2DHasLiveNsisInRoot
  !insertmacro Desk2DHasLiveNsisInRootBody "inst"
FunctionEnd

Function un.Desk2DHasLiveNsisInRoot
  !insertmacro Desk2DHasLiveNsisInRootBody "un"
FunctionEnd

; Explicitly queries the current process token for TokenElevation (Win32 TokenInformationClass = 20).
; Stack out: "1" if elevated (TokenIsElevated != 0), "0" if confirmed not elevated, "2" on any
; token/API lookup failure (callers MUST fail closed when != "0"). Preserves $0-$3.
!macro Desk2DIsElevatedProcessBody SFX
  Push $0 ; hProc / result
  Push $1 ; hToken
  Push $2 ; TokenIsElevated / rc
  Push $3 ; retLen / rc

  StrCpy $1 "0"
  System::Call 'kernel32::GetCurrentProcess() p .r0'
  ; TOKEN_QUERY = 0x0008
  System::Call 'advapi32::OpenProcessToken(p r0, i 0x0008, *p .r1) i .r3'
  IntCmp $3 0 desk2d_elev_err_${SFX}
  StrCmp $1 "0" desk2d_elev_err_${SFX}
  StrCmp $1 "-1" desk2d_elev_err_${SFX}

  StrCpy $2 0
  StrCpy $3 0
  ; TokenElevation = 20, sizeof(TOKEN_ELEVATION) = 4
  System::Call 'advapi32::GetTokenInformation(p r1, i 20, *i .r2, i 4, *i .r3) i .r0'
  System::Call 'kernel32::CloseHandle(p r1)'
  IntCmp $0 0 desk2d_elev_err_${SFX}
  IntCmp $3 4 0 desk2d_elev_err_${SFX} desk2d_elev_err_${SFX}
  IntCmp $2 0 desk2d_elev_no_${SFX} desk2d_elev_yes_${SFX} desk2d_elev_yes_${SFX}

desk2d_elev_yes_${SFX}:
  StrCpy $0 "1"
  Goto desk2d_elev_done_${SFX}
desk2d_elev_no_${SFX}:
  StrCpy $0 "0"
  Goto desk2d_elev_done_${SFX}
desk2d_elev_err_${SFX}:
  StrCpy $0 "2"
desk2d_elev_done_${SFX}:
  Pop $3
  Pop $2
  Pop $1
  Exch $0
!macroend

Function Desk2DIsElevatedProcess
  !insertmacro Desk2DIsElevatedProcessBody "inst"
FunctionEnd

Function un.Desk2DIsElevatedProcess
  !insertmacro Desk2DIsElevatedProcessBody "un"
FunctionEnd

; Prunes stale dead/recycled/malformed PID values from <root>\Software\Desk2D_NsisActive while
; holding the scope's exclusive primary lock (Admin Private Namespace for HKLM, desk2d-user.lck
; for HKCU). Sizes the value-name buffer dynamically via RegQueryInfoKeyW (so even maximum-length
; 16,383-char Windows registry value names are enumerated cleanly), enumerates names independently
; of payload sizes (p 0, p 0), and prunes unnamed default values, oversized payloads (ERROR_MORE_DATA),
; non-REG_SZ values, dead/mismatched PIDs, and PPL-recycled PIDs (ERROR_ACCESS_DENIED).
; Stack in:  Push regRoot (-2147483647 or -2147483646); Call [un.]Desk2DPruneStaleNsisInRoot
; Preserves $0-$9, $R0-$R1.
!macro Desk2DPruneStaleNsisInRootBody _uid
  Exch $0 ; regRoot -> becomes hKey
  Push $1 ; rc / scratch
  Push $2 ; enum index
  Push $3 ; buf: [0..nameBytes-1] name, [nameBytes..nameBytes+127] data WCHAR[64], [+128..+131] cch, [+132..+135] cb
  Push $4 ; ptr cchName
  Push $5 ; ptr cbData
  Push $6 ; regType / hProc
  Push $7 ; ptr data
  Push $8 ; valueName (PID) / rc
  Push $9 ; valueData (CreationTime)
  Push $R0 ; scratch rc
  Push $R1 ; nameChars (allocated WCHAR capacity for value name)

  StrCpy $1 $0
  StrCpy $0 "0"
  StrCpy $3 "0"
  ; KEY_QUERY_VALUE | KEY_SET_VALUE | KEY_WOW64_64KEY = 0x0103
  System::Call 'advapi32::RegOpenKeyExW(p r1, w "Software\Desk2D_NsisActive", i 0, i 0x0103, *p .r0) i .r1'
  IntCmp $1 0 0 desk2d_prune_done_${_uid} desk2d_prune_done_${_uid}
  StrCmp $0 "0" desk2d_prune_done_${_uid}
  StrCmp $0 "-1" desk2d_prune_done_${_uid}

  ; Query lpcMaxValueNameLen via RegQueryInfoKeyW so even maximum-length value names fit cleanly.
  StrCpy $1 0
  System::Call 'advapi32::RegQueryInfoKeyW(p r0, p 0, p 0, p 0, p 0, p 0, p 0, p 0, *i .r1, p 0, p 0, p 0) i .r8'
  IntCmp $8 0 0 desk2d_prune_done_${_uid} desk2d_prune_done_${_uid}
  ; nameChars = max(64, maxValueNameLen + 1), rounded up to a multiple of 4 WCHARs (8-byte aligned!)
  IntOp $R1 $1 + 4
  IntOp $R1 $R1 & 0xFFFFFFFC
  IntCmp $R1 64 0 desk2d_prune_min_chars_${_uid} desk2d_prune_alloc_${_uid}
desk2d_prune_min_chars_${_uid}:
  StrCpy $R1 64
desk2d_prune_alloc_${_uid}:
  IntOp $8 $R1 * 2 ; nameBytes (multiple of 8)
  IntOp $9 $8 + 136 ; total alloc: nameBytes + 128 (data) + 4 (cch) + 4 (cb)
  System::Alloc $9
  Pop $3
  StrCmp $3 "0" desk2d_prune_done_${_uid}
  StrCmp $3 "" desk2d_prune_done_${_uid}

  System::Int64Op $3 + $8
  Pop $7 ; ptr data
  IntOp $9 $8 + 128
  System::Int64Op $3 + $9
  Pop $4 ; ptr cchName
  IntOp $9 $8 + 132
  System::Int64Op $3 + $9
  Pop $5 ; ptr cbData
  StrCpy $2 0

desk2d_prune_loop_${_uid}:
  ; Enumerate value name independently of payload size (lpData = NULL, lpcbData = NULL) so an
  ; oversized payload never causes RegEnumValueW to fail with ERROR_MORE_DATA!
  IntOp $9 $R1 * 2
  IntOp $9 $9 + 128
  System::Call 'ntdll::RtlZeroMemory(p r3, p r9)'
  System::Call '*$4(i R1, i 128)'
  System::Call 'advapi32::RegEnumValueW(p r0, i r2, p r3, p r4, p 0, *i .r6, p 0, p 0) i .r8'
  IntCmp $8 259 desk2d_prune_done_${_uid} ; ERROR_NO_MORE_ITEMS
  IntCmp $8 0 0 desk2d_prune_done_${_uid} desk2d_prune_done_${_uid}

  ; Delete non-REG_SZ, unnamed default values (cchName == 0), or oversized names (> 63 chars)
  ; directly by raw pointer $3.
  IntCmp $6 1 0 desk2d_prune_del_ptr_${_uid} desk2d_prune_del_ptr_${_uid}
  System::Call '*$4(&i4 .r1)'
  IntCmp $1 0 desk2d_prune_del_ptr_${_uid}
  IntCmp $1 63 0 0 desk2d_prune_del_ptr_${_uid}

  ; Query payload into 128-byte buffer ($7); ERROR_MORE_DATA (234) means oversized malformed payload -> delete!
  System::Call '*$5(i 128)'
  System::Call 'advapi32::RegQueryValueExW(p r0, p r3, p 0, *i .r6, p r7, p r5) i .r8'
  IntCmp $8 234 desk2d_prune_del_ptr_${_uid}
  IntCmp $8 0 0 desk2d_prune_skip_${_uid} desk2d_prune_skip_${_uid}
  IntCmp $6 1 0 desk2d_prune_del_ptr_${_uid} desk2d_prune_del_ptr_${_uid}

  System::Call '*$3(&w64 .r8)'
  System::Call '*$7(&w64 .r9)'
  StrCmp $8 "" desk2d_prune_del_ptr_${_uid}
  StrCmp $9 "" desk2d_prune_del_ptr_${_uid}

  System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r8) p .r6 ?e'
  Pop $1
  StrCmp $6 "0" desk2d_prune_open_err_${_uid}
  StrCmp $6 "-1" desk2d_prune_open_err_${_uid}

  System::Call 'kernel32::GetExitCodeProcess(p r6, *i .r1) i .R0'
  IntCmp $R0 0 desk2d_prune_close_skip_${_uid}
  IntCmp $1 259 desk2d_prune_chk_ct_${_uid}
  System::Call 'kernel32::CloseHandle(p r6)'
  Goto desk2d_prune_del_ptr_${_uid}

desk2d_prune_chk_ct_${_uid}:
  Push $5
  System::Call 'kernel32::GetProcessTimes(p r6, *l .r1, *l .r5, *l .r5, *l .r5) i .R0'
  Pop $5
  System::Call 'kernel32::CloseHandle(p r6)'
  IntCmp $R0 0 desk2d_prune_skip_${_uid}
  StrCmp $1 $9 desk2d_prune_skip_${_uid} desk2d_prune_del_ptr_${_uid}

desk2d_prune_close_skip_${_uid}:
  System::Call 'kernel32::CloseHandle(p r6)'
  Goto desk2d_prune_skip_${_uid}

desk2d_prune_open_err_${_uid}:
  ; Under the scope's exclusive primary lock, a Desk2D installer is never PPL; prune both
  ; non-existent PIDs (87) and PPL-recycled PIDs (ERROR_ACCESS_DENIED = 5).
  IntCmp $1 87 desk2d_prune_del_ptr_${_uid}
  IntCmp $1 5 desk2d_prune_del_ptr_${_uid} desk2d_prune_skip_${_uid} desk2d_prune_skip_${_uid}

desk2d_prune_del_ptr_${_uid}:
  System::Call 'advapi32::RegDeleteValueW(p r0, p r3) i .r1'
  IntCmp $1 0 desk2d_prune_loop_${_uid} desk2d_prune_skip_${_uid} desk2d_prune_skip_${_uid}

desk2d_prune_skip_${_uid}:
  IntOp $2 $2 + 1
  Goto desk2d_prune_loop_${_uid}

desk2d_prune_done_${_uid}:
  StrCmp $3 "0" desk2d_prune_cl_key_${_uid}
  StrCmp $3 "" desk2d_prune_cl_key_${_uid}
  System::Free $3
desk2d_prune_cl_key_${_uid}:
  StrCmp $0 "0" desk2d_prune_pop_${_uid}
  StrCmp $0 "-1" desk2d_prune_pop_${_uid}
  System::Call 'advapi32::RegCloseKey(p r0)'
desk2d_prune_pop_${_uid}:
  Pop $R1
  Pop $R0
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

Function Desk2DPruneStaleNsisInRoot
  !insertmacro Desk2DPruneStaleNsisInRootBody "inst"
FunctionEnd

Function un.Desk2DPruneStaleNsisInRoot
  !insertmacro Desk2DPruneStaleNsisInRootBody "un"
FunctionEnd

; Extracts and normalizes the parent directory of the executable referenced by an UninstallString
; (e.g. `"C:\Program Files\Desk2D\uninstall.exe" /AllUsers` -> `C:\Program Files\Desk2D`).
; Returns "" if no executable directory component can be extracted. Preserves $0-$3.
!macro Desk2DExtractParentDirBody _uid _normFn _strLocFn
  Exch $0 ; raw command line
  Push $1 ; scratch char / idx
  Push $2 ; exe path
  Push $3 ; len

  ; Trim leading spaces
desk2d_epd_ltrim_${_uid}:
  StrCpy $1 $0 1
  StrCmp $1 " " 0 desk2d_epd_parse_${_uid}
  StrCpy $0 $0 "" 1
  Goto desk2d_epd_ltrim_${_uid}

desk2d_epd_parse_${_uid}:
  StrCmp $0 "" desk2d_epd_empty_${_uid}
  StrCpy $1 $0 1
  StrCmp $1 '"' desk2d_epd_quoted_${_uid}

  ; Unquoted: read up to first space
  ${${_strLocFn}} $1 $0 " " ">"
  StrCmp $1 "" 0 desk2d_epd_unq_cut_${_uid}
  StrCpy $2 $0
  Goto desk2d_epd_find_sep_${_uid}
desk2d_epd_unq_cut_${_uid}:
  StrCpy $2 $0 $1
  Goto desk2d_epd_find_sep_${_uid}

desk2d_epd_quoted_${_uid}:
  StrCpy $0 $0 "" 1 ; skip opening quote
  ${${_strLocFn}} $1 $0 '"' ">"
  StrCmp $1 "" desk2d_epd_empty_${_uid}
  StrCpy $2 $0 $1

desk2d_epd_find_sep_${_uid}:
  StrLen $3 $2
  IntCmp $3 1 desk2d_epd_empty_${_uid} desk2d_epd_empty_${_uid}
desk2d_epd_walk_${_uid}:
  IntOp $3 $3 - 1
  IntCmp $3 0 desk2d_epd_empty_${_uid} desk2d_epd_empty_${_uid}
  StrCpy $1 $2 1 $3
  StrCmp $1 "\" desk2d_epd_found_${_uid}
  StrCmp $1 "/" desk2d_epd_found_${_uid}
  Goto desk2d_epd_walk_${_uid}

desk2d_epd_found_${_uid}:
  StrCpy $0 $2 $3
  Push $0
  Call ${_normFn}
  Pop $0
  Goto desk2d_epd_done_${_uid}

desk2d_epd_empty_${_uid}:
  StrCpy $0 ""
desk2d_epd_done_${_uid}:
  Pop $3
  Pop $2
  Pop $1
  Exch $0
!macroend

Function Desk2DExtractParentDir
  !insertmacro Desk2DExtractParentDirBody "inst" Desk2DNormalizeDir StrLoc
FunctionEnd

Function un.Desk2DExtractParentDir
  !insertmacro Desk2DExtractParentDirBody "un" un.Desk2DNormalizeDir UnStrLoc
FunctionEnd

; Returns "1" iff normalized dirA and dirB refer to the exact same non-reparse directory:
; - Rejects empty strings and bare drive roots (len <= 2 such as "C:").
; - Opens BOTH directories with FILE_READ_ATTRIBUTES | FILE_FLAG_BACKUP_SEMANTICS |
;   FILE_FLAG_OPEN_REPARSE_POINT (0x02200000).
; - Verifies via GetFileInformationByHandle that BOTH handles are existing directories (0x0010)
;   and NOT terminal reparse points / volume mount points / junctions (0x0400 clear).
; - Queries GetVolumeInformationByHandleW directly on each opened directory handle (handling
;   mounted FAT volumes beneath an NTFS drive accurately) and captures lpVolumeSerialNumber.
; - If BOTH mounted volumes are NTFS/ReFS: compares all 24 bytes of FileIdInfo (128-bit ID +
;   volume serial) via GetFileInformationByHandleEx(18) + ntdll::RtlCompareMemory (immune to NTFS
;   per-directory case sensitivity!).
; - ONLY if BOTH mounted volumes positively report a non-NTFS, non-ReFS filesystem (e.g. FAT32 /
;   exFAT) AND matching volume serial numbers, falls back to normalized case-insensitive StrCmp.
; - Any open/ID/reparse error or mixed filesystem fails closed ("0").
; Stack in:  Push dirA; Push dirB; Call [un.]Desk2DIsSameInstallDir; Pop $same
; Stack out: "1" if same directory, "0" otherwise. Preserves $0-$9.
!macro Desk2DIsSameInstallDirBody _uid
  Exch $1 ; dirB
  Exch
  Exch $0 ; dirA
  Push $2 ; hA
  Push $3 ; hB
  Push $4 ; buf (128 B: [0..63] BY_HANDLE_FILE_INFO/fsBuf, [64..87] volSerA/idA, [96..119] volSerB/idB)
  Push $5 ; isNtfsA ("1"/"0") / volSerA
  Push $6 ; isNtfsB ("1"/"0") / volSerB
  Push $7 ; ptrA ($4 + 64) / scratch
  Push $8 ; ptrB ($4 + 96) / scratch
  Push $9 ; scratch / fsName

  StrCpy $2 "-1"
  StrCpy $3 "-1"
  StrCpy $4 "0"
  ; Reject empty paths and bare drive roots ("C:" -> len 2).
  StrLen $7 $0
  IntCmp $7 2 desk2d_sd_no_${_uid} desk2d_sd_no_${_uid}
  StrLen $7 $1
  IntCmp $7 2 desk2d_sd_no_${_uid} desk2d_sd_no_${_uid}

  System::Call 'kernel32::CreateFileW(w r0, i 0x80, i 7, p 0, i 3, i 0x02200000, p 0) p .r2'
  StrCmp $2 "-1" desk2d_sd_no_${_uid}
  StrCmp $2 "0" desk2d_sd_no_${_uid}

  System::Call 'kernel32::CreateFileW(w r1, i 0x80, i 7, p 0, i 3, i 0x02200000, p 0) p .r3'
  StrCmp $3 "-1" desk2d_sd_no_${_uid}
  StrCmp $3 "0" desk2d_sd_no_${_uid}

  System::Alloc 128
  Pop $4
  StrCmp $4 "0" desk2d_sd_no_${_uid}
  StrCmp $4 "" desk2d_sd_no_${_uid}

  ; Reject non-directories AND terminal reparse points / volume mount points / junctions on BOTH handles.
  System::Call 'kernel32::GetFileInformationByHandle(p r2, p r4) i .r7'
  IntCmp $7 0 desk2d_sd_no_${_uid}
  System::Call '*$4(&i4 .r9)'
  IntOp $7 $9 & 0x0010
  IntCmp $7 0 desk2d_sd_no_${_uid}
  IntOp $7 $9 & 0x0400
  IntCmp $7 0 0 desk2d_sd_no_${_uid} desk2d_sd_no_${_uid}

  System::Call 'kernel32::GetFileInformationByHandle(p r3, p r4) i .r7'
  IntCmp $7 0 desk2d_sd_no_${_uid}
  System::Call '*$4(&i4 .r9)'
  IntOp $7 $9 & 0x0010
  IntCmp $7 0 desk2d_sd_no_${_uid}
  IntOp $7 $9 & 0x0400
  IntCmp $7 0 0 desk2d_sd_no_${_uid} desk2d_sd_no_${_uid}

  System::Int64Op $4 + 64
  Pop $7
  System::Int64Op $4 + 96
  Pop $8

  ; Query actual mounted volume filesystem + volume serial for dirA via GetVolumeInformationByHandleW.
  System::Call 'kernel32::GetVolumeInformationByHandleW(p r2, p 0, i 0, p r7, p 0, p 0, p r4, i 32) i .r9'
  IntCmp $9 0 desk2d_sd_no_${_uid}
  System::Call '*$4(&w32 .r9)'
  StrCpy $5 "0"
  StrCmp $9 "NTFS" 0 +2
    StrCpy $5 "1"
  StrCmp $9 "ReFS" 0 +2
    StrCpy $5 "1"

  ; Query actual mounted volume filesystem + volume serial for dirB via GetVolumeInformationByHandleW.
  System::Call 'kernel32::GetVolumeInformationByHandleW(p r3, p 0, i 0, p r8, p 0, p 0, p r4, i 32) i .r9'
  IntCmp $9 0 desk2d_sd_no_${_uid}
  System::Call '*$4(&w32 .r9)'
  StrCpy $6 "0"
  StrCmp $9 "NTFS" 0 +2
    StrCpy $6 "1"
  StrCmp $9 "ReFS" 0 +2
    StrCpy $6 "1"

  ; Mixed NTFS/ReFS vs non-NTFS/ReFS cannot be the same directory.
  StrCmp $5 $6 0 desk2d_sd_no_${_uid}
  StrCmp $5 "0" desk2d_sd_non_ntfs_${_uid}

  ; Both are NTFS/ReFS: compare exact 24-byte FileIdInfo (VolumeSerialNumber + 128-bit FileId).
  System::Call 'kernel32::GetFileInformationByHandleEx(p r2, i 18, p r7, i 24) i .r9'
  IntCmp $9 0 desk2d_sd_no_${_uid}
  System::Call 'kernel32::GetFileInformationByHandleEx(p r3, i 18, p r8, i 24) i .r9'
  IntCmp $9 0 desk2d_sd_no_${_uid}
  System::Call 'ntdll::RtlCompareMemory(p r7, p r8, p 24) p .r9'
  StrCmp $9 "24" desk2d_sd_yes_${_uid} desk2d_sd_no_${_uid}

desk2d_sd_non_ntfs_${_uid}:
  ; Both directories sit on positively confirmed non-NTFS, non-ReFS mounted volumes (e.g. FAT32/exFAT):
  ; require matching volume serial numbers before case-insensitive normalized path comparison.
  System::Call '*$7(&i4 .r5)'
  System::Call '*$8(&i4 .r6)'
  IntCmp $5 $6 0 desk2d_sd_no_${_uid} desk2d_sd_no_${_uid}
  StrCmp $0 $1 desk2d_sd_yes_${_uid} desk2d_sd_no_${_uid}

desk2d_sd_yes_${_uid}:
  StrCpy $0 "1"
  Goto desk2d_sd_cleanup_${_uid}
desk2d_sd_no_${_uid}:
  StrCpy $0 "0"
desk2d_sd_cleanup_${_uid}:
  StrCmp $4 "0" desk2d_sd_cl3_${_uid}
  StrCmp $4 "" desk2d_sd_cl3_${_uid}
  System::Free $4
desk2d_sd_cl3_${_uid}:
  StrCmp $3 "-1" desk2d_sd_cl2_${_uid}
  StrCmp $3 "0" desk2d_sd_cl2_${_uid}
  System::Call 'kernel32::CloseHandle(p r3)'
desk2d_sd_cl2_${_uid}:
  StrCmp $2 "-1" desk2d_sd_pop_${_uid}
  StrCmp $2 "0" desk2d_sd_pop_${_uid}
  System::Call 'kernel32::CloseHandle(p r2)'
desk2d_sd_pop_${_uid}:
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Exch $0
  Exch
  Pop $1
!macroend

Function Desk2DIsSameInstallDir
  !insertmacro Desk2DIsSameInstallDirBody "inst"
FunctionEnd

Function un.Desk2DIsSameInstallDir
  !insertmacro Desk2DIsSameInstallDirBody "un"
FunctionEnd

; Closes any pinned FILE_SHARE_READ handles held on verified live desk2d.exe / uninstall.exe.
; Idempotent; preserves all registers.
Function Desk2DReleasePinnedHandles
  StrCmp $Desk2DPinUninstHandle "" desk2d_relpin_main
  StrCmp $Desk2DPinUninstHandle "0" desk2d_relpin_main
  StrCmp $Desk2DPinUninstHandle "-1" desk2d_relpin_main
  System::Call 'kernel32::CloseHandle(p $Desk2DPinUninstHandle)'
desk2d_relpin_main:
  StrCpy $Desk2DPinUninstHandle "0"
  StrCmp $Desk2DPinMainHandle "" desk2d_relpin_done
  StrCmp $Desk2DPinMainHandle "0" desk2d_relpin_done
  StrCmp $Desk2DPinMainHandle "-1" desk2d_relpin_done
  System::Call 'kernel32::CloseHandle(p $Desk2DPinMainHandle)'
desk2d_relpin_done:
  StrCpy $Desk2DPinMainHandle "0"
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

; Checks whether the given path or ANY ancestor directory up to the drive root has
; FILE_ATTRIBUTE_REPARSE_POINT (0x0400).
; Stack in:  Push path; Call [un.]Desk2DHasReparsePointInPath; Pop $hasReparse
; Stack out: "1" if any reparse point is detected, "0" if clean. Preserves $0-$4.
!macro Desk2DHasReparsePointInPathBody SFX PFX
  Exch $0 ; $0 = current path
  Push $1
  Push $2
  Push $3
  Push $4

  Push $0
  Call ${PFX}Desk2DNormalizeDir
  Pop $0
  StrCmp $0 "" desk2d_rp_clean_${SFX}

desk2d_rp_loop_${SFX}:
  System::Call 'kernel32::GetFileAttributesW(w r0) i .r2'
  IntCmp $2 -1 desk2d_rp_parent_${SFX}
  IntOp $3 $2 & 0x0400
  IntCmp $3 0 desk2d_rp_parent_${SFX} desk2d_rp_found_${SFX} desk2d_rp_found_${SFX}

desk2d_rp_parent_${SFX}:
  StrLen $1 $0
  IntCmp $1 3 desk2d_rp_check_root_${SFX} desk2d_rp_check_root_${SFX}
  ; Scan backwards for last '\'
  StrCpy $2 $1
desk2d_rp_scan_${SFX}:
  IntOp $2 $2 - 1
  IntCmp $2 0 desk2d_rp_clean_${SFX} desk2d_rp_clean_${SFX}
  StrCpy $4 $0 1 $2
  StrCmp $4 "\" desk2d_rp_cut_${SFX}
  StrCmp $4 "/" desk2d_rp_cut_${SFX} desk2d_rp_scan_${SFX}
desk2d_rp_cut_${SFX}:
  StrCpy $0 $0 $2
  StrLen $1 $0
  IntCmp $1 2 0 desk2d_rp_loop_${SFX} desk2d_rp_loop_${SFX}
  ; Check drive root "X:\"
  StrCpy $0 "$0\"
  Goto desk2d_rp_loop_${SFX}

desk2d_rp_check_root_${SFX}:
  ; If $0 is "X:" (len 2), also inspect "X:\" once before finishing.
  StrLen $1 $0
  IntCmp $1 2 0 desk2d_rp_clean_${SFX} desk2d_rp_clean_${SFX}
  StrCpy $0 "$0\"
  System::Call 'kernel32::GetFileAttributesW(w r0) i .r2'
  IntCmp $2 -1 desk2d_rp_clean_${SFX}
  IntOp $3 $2 & 0x0400
  IntCmp $3 0 desk2d_rp_clean_${SFX} desk2d_rp_found_${SFX} desk2d_rp_found_${SFX}

desk2d_rp_found_${SFX}:
  StrCpy $0 "1"
  Goto desk2d_rp_done_${SFX}
desk2d_rp_clean_${SFX}:
  StrCpy $0 "0"
desk2d_rp_done_${SFX}:
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
!macroend

Function Desk2DHasReparsePointInPath
  !insertmacro Desk2DHasReparsePointInPathBody "inst" ""
FunctionEnd

Function un.Desk2DHasReparsePointInPath
  !insertmacro Desk2DHasReparsePointInPathBody "un" "un."
FunctionEnd

; Checks whether a Windows SID pointer matches a trusted administrative principal:
;   S-1-5-18 (SYSTEM), S-1-5-32-544 (BUILTIN\Administrators),
;   S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464 (TrustedInstaller),
;   or (only when allowCreatorOwner == "1") S-1-3-0 (CREATOR OWNER for INHERIT_ONLY ACEs).
; Stack in:  Push pSid; Push allowCreatorOwner; Call [un.]Desk2DIsTrustedAdminSid; Pop $ok
; Stack out: "1" if trusted, "0" otherwise. Preserves $0-$5.
!macro Desk2DIsTrustedAdminSidBody SFX
  Exch $1 ; allowCreatorOwner
  Exch
  Exch $0 ; pSid
  Push $2
  Push $3
  Push $4
  Push $5

  StrCmp $0 "" desk2d_tsid_no_${SFX}
  StrCmp $0 "0" desk2d_tsid_no_${SFX}

  ; 1. NT AUTHORITY\SYSTEM
  System::Call 'advapi32::ConvertStringSidToSidW(w "S-1-5-18", *p .r3) i .r4'
  IntCmp $4 0 desk2d_tsid_chk_admin_${SFX}
  System::Call 'advapi32::EqualSid(p r0, p r3) i .r5'
  System::Call 'kernel32::LocalFree(p r3)'
  IntCmp $5 0 desk2d_tsid_chk_admin_${SFX} desk2d_tsid_yes_${SFX} desk2d_tsid_yes_${SFX}

desk2d_tsid_chk_admin_${SFX}:
  ; 2. BUILTIN\Administrators
  System::Call 'advapi32::ConvertStringSidToSidW(w "S-1-5-32-544", *p .r3) i .r4'
  IntCmp $4 0 desk2d_tsid_chk_ti_${SFX}
  System::Call 'advapi32::EqualSid(p r0, p r3) i .r5'
  System::Call 'kernel32::LocalFree(p r3)'
  IntCmp $5 0 desk2d_tsid_chk_ti_${SFX} desk2d_tsid_yes_${SFX} desk2d_tsid_yes_${SFX}

desk2d_tsid_chk_ti_${SFX}:
  ; 3. NT SERVICE\TrustedInstaller
  System::Call 'advapi32::ConvertStringSidToSidW(w "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464", *p .r3) i .r4'
  IntCmp $4 0 desk2d_tsid_chk_co_${SFX}
  System::Call 'advapi32::EqualSid(p r0, p r3) i .r5'
  System::Call 'kernel32::LocalFree(p r3)'
  IntCmp $5 0 desk2d_tsid_chk_co_${SFX} desk2d_tsid_yes_${SFX} desk2d_tsid_yes_${SFX}

desk2d_tsid_chk_co_${SFX}:
  StrCmp $1 "1" 0 desk2d_tsid_no_${SFX}
  ; 4. CREATOR OWNER (permitted only on INHERIT_ONLY_ACE when owner and effective writers are admin-only)
  System::Call 'advapi32::ConvertStringSidToSidW(w "S-1-3-0", *p .r3) i .r4'
  IntCmp $4 0 desk2d_tsid_no_${SFX}
  System::Call 'advapi32::EqualSid(p r0, p r3) i .r5'
  System::Call 'kernel32::LocalFree(p r3)'
  IntCmp $5 0 desk2d_tsid_no_${SFX} desk2d_tsid_yes_${SFX} desk2d_tsid_yes_${SFX}

desk2d_tsid_yes_${SFX}:
  StrCpy $0 "1"
  Goto desk2d_tsid_done_${SFX}
desk2d_tsid_no_${SFX}:
  StrCpy $0 "0"
desk2d_tsid_done_${SFX}:
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Exch $0
  Exch
  Pop $1
!macroend

Function Desk2DIsTrustedAdminSid
  !insertmacro Desk2DIsTrustedAdminSidBody "inst"
FunctionEnd

Function un.Desk2DIsTrustedAdminSid
  !insertmacro Desk2DIsTrustedAdminSidBody "un"
FunctionEnd

; Verifies an elevated target directory (including every ancestor directory AND the volume root "X:\"):
;   1. Rejects UNC paths and any reparse point anywhere along the path (including drive root).
;   2. Every non-root directory has a trusted admin Owner (SYSTEM / Administrators / TrustedInstaller),
;      a non-null DACL, and ZERO write/modify/create/delete/DACL/owner bits (0x500D0156) granted to
;      any non-admin SID.
;   3. The volume root ("X:\") has a trusted admin Owner, a non-null DACL, and ZERO effective
;      (non-INHERIT_ONLY) rename/delete-child/DACL/owner/write bits (0x500D0152) granted to any
;      non-admin SID.
; Uses System::Int64Op for x64-safe pointer arithmetic (pAce + 8).
; Stack in:  Push dir; Call [un.]Desk2DIsTrustedElevatedDir; Pop $ok
; Stack out: "1" if trusted, "0" if untrusted or unreadable (fail-closed). Preserves $0-$9, $R0-$R5.
!macro Desk2DIsTrustedElevatedDirBody SFX PFX
  Exch $0 ; $0 = current directory
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5 ; "0" = non-root directory, "1" = volume root ("X:\")

  Push $0
  Call ${PFX}Desk2DNormalizeDir
  Pop $0
  StrLen $1 $0
  IntCmp $1 3 desk2d_tdir_fail_${SFX} desk2d_tdir_fail_${SFX}
  ; Reject UNC paths ("\\server\share\...") consistently with Rust.
  StrCpy $1 $0 2
  StrCmp $1 "\\" desk2d_tdir_fail_${SFX}
  StrCmp $1 "//" desk2d_tdir_fail_${SFX}

  ; 1. Reject any reparse point along the entire path.
  Push $0
  Call ${PFX}Desk2DHasReparsePointInPath
  Pop $1
  StrCmp $1 "0" 0 desk2d_tdir_fail_${SFX}

  ; 2. Walk every directory component from dir up to AND including the volume root ("X:\").
  StrCpy $R5 "0"
desk2d_tdir_walk_${SFX}:
  StrCpy $4 0
  ; SE_FILE_OBJECT = 1, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION = 5
  System::Call 'advapi32::GetNamedSecurityInfoW(w r0, i 1, i 5, *p .r2, p 0, *p .r3, p 0, *p .r4) i .r5'
  IntCmp $5 0 0 desk2d_tdir_free_fail_${SFX} desk2d_tdir_free_fail_${SFX}
  StrCmp $2 "0" desk2d_tdir_free_fail_${SFX}
  StrCmp $2 "" desk2d_tdir_free_fail_${SFX}
  ; NULL DACL grants Everyone Full Control -> fail closed.
  StrCmp $3 "0" desk2d_tdir_free_fail_${SFX}
  StrCmp $3 "" desk2d_tdir_free_fail_${SFX}

  ; Owner must be SYSTEM, BUILTIN\Administrators, or TrustedInstaller.
  Push $2
  Push "0"
  Call ${PFX}Desk2DIsTrustedAdminSid
  Pop $5
  StrCmp $5 "1" 0 desk2d_tdir_free_fail_${SFX}

  ; Read ACL_SIZE_INFORMATION (12 bytes: DWORD AceCount, AclBytesInUse, AclBytesFree)
  System::Alloc 12
  Pop $5
  StrCmp $5 "0" desk2d_tdir_free_fail_${SFX}
  StrCmp $5 "" desk2d_tdir_free_fail_${SFX}
  System::Call 'advapi32::GetAclInformation(p r3, p r5, i 12, i 2) i .r6'
  IntCmp $6 0 desk2d_tdir_freebuf_fail_${SFX}
  System::Call '*$5(i .r6)' ; $6 = AceCount
  System::Free $5

  StrCpy $7 0
desk2d_tdir_ace_loop_${SFX}:
  IntCmp $7 $6 desk2d_tdir_ace_done_${SFX} 0 desk2d_tdir_ace_done_${SFX}
  System::Call 'advapi32::GetAce(p r3, i r7, *p .r8) i .r9'
  IntCmp $9 0 desk2d_tdir_free_fail_${SFX}
  ; ACCESS_ALLOWED_ACE: BYTE AceType (+0), BYTE AceFlags (+1), WORD AceSize (+2), DWORD Mask (+4), SID (+8)
  System::Call '*$8(&i1 .r9, &i1 .R0, &i2, i .R1)'
  ; Fail closed on object/callback allow ACEs (5, 9, 11).
  IntCmp $9 5 desk2d_tdir_free_fail_${SFX}
  IntCmp $9 9 desk2d_tdir_free_fail_${SFX}
  IntCmp $9 11 desk2d_tdir_free_fail_${SFX}
  ; Only ACCESS_ALLOWED_ACE_TYPE (0) grants permissions.
  IntCmp $9 0 0 desk2d_tdir_ace_next_${SFX} desk2d_tdir_ace_next_${SFX}

  StrCmp $R5 "1" desk2d_tdir_ace_root_${SFX}
  ; Non-root directory write/modify/create/delete/DACL/owner bits: 0x500D0156
  IntOp $R2 $R1 & 0x500D0156
  IntCmp $R2 0 desk2d_tdir_ace_next_${SFX}

  ; Compute pSid = pAce + 8 using 64-bit-safe System::Int64Op (safe on x86 and x64).
  System::Int64Op $8 + 8
  Pop $R2
  ; Allow CREATOR OWNER only on INHERIT_ONLY_ACE (0x08).
  IntOp $R3 $R0 & 0x08
  StrCpy $R4 "0"
  IntCmp $R3 0 +2
    StrCpy $R4 "1"
  Push $R2
  Push $R4
  Call ${PFX}Desk2DIsTrustedAdminSid
  Pop $R3
  StrCmp $R3 "1" desk2d_tdir_ace_next_${SFX} desk2d_tdir_free_fail_${SFX}

desk2d_tdir_ace_root_${SFX}:
  ; Volume root ("X:\"): ignore INHERIT_ONLY_ACE (0x08), which does not apply to X:\ itself.
  IntOp $R3 $R0 & 0x08
  IntCmp $R3 0 0 desk2d_tdir_ace_next_${SFX} desk2d_tdir_ace_next_${SFX}
  ; Check root-rename/delete-child/DACL/owner/write bits: 0x500D0152
  IntOp $R2 $R1 & 0x500D0152
  IntCmp $R2 0 desk2d_tdir_ace_next_${SFX}
  System::Int64Op $8 + 8
  Pop $R2
  Push $R2
  Push "0"
  Call ${PFX}Desk2DIsTrustedAdminSid
  Pop $R3
  StrCmp $R3 "1" 0 desk2d_tdir_free_fail_${SFX}

desk2d_tdir_ace_next_${SFX}:
  IntOp $7 $7 + 1
  Goto desk2d_tdir_ace_loop_${SFX}

desk2d_tdir_ace_done_${SFX}:
  System::Call 'kernel32::LocalFree(p r4)'
  StrCmp $R5 "1" desk2d_tdir_ok_${SFX}

  ; Move up to parent directory component (and validate volume root "X:\" when len == 2).
  StrLen $1 $0
  StrCpy $2 $1
desk2d_tdir_parent_scan_${SFX}:
  IntOp $2 $2 - 1
  IntCmp $2 0 desk2d_tdir_fail_${SFX} desk2d_tdir_fail_${SFX}
  StrCpy $5 $0 1 $2
  StrCmp $5 "\" desk2d_tdir_parent_cut_${SFX}
  StrCmp $5 "/" desk2d_tdir_parent_cut_${SFX} desk2d_tdir_parent_scan_${SFX}
desk2d_tdir_parent_cut_${SFX}:
  StrCpy $0 $0 $2
  StrLen $1 $0
  IntCmp $1 2 desk2d_tdir_enter_root_${SFX} desk2d_tdir_fail_${SFX} desk2d_tdir_walk_${SFX}
desk2d_tdir_enter_root_${SFX}:
  StrCpy $0 "$0\"
  StrCpy $R5 "1"
  Goto desk2d_tdir_walk_${SFX}

desk2d_tdir_freebuf_fail_${SFX}:
  System::Free $5
desk2d_tdir_free_fail_${SFX}:
  StrCmp $4 "0" desk2d_tdir_fail_${SFX}
  StrCmp $4 "" desk2d_tdir_fail_${SFX}
  System::Call 'kernel32::LocalFree(p r4)'
desk2d_tdir_fail_${SFX}:
  StrCpy $0 "0"
  Goto desk2d_tdir_done_${SFX}
desk2d_tdir_ok_${SFX}:
  StrCpy $0 "1"
desk2d_tdir_done_${SFX}:
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
!macroend

Function Desk2DIsTrustedElevatedDir
  !insertmacro Desk2DIsTrustedElevatedDirBody "inst" ""
FunctionEnd

Function un.Desk2DIsTrustedElevatedDir
  !insertmacro Desk2DIsTrustedElevatedDirBody "un" "un."
FunctionEnd

; Reparse-safe, flushing file copy with retry:
;   1. Rejects if src is a reparse point (FILE_ATTRIBUTE_REPARSE_POINT = 0x0400).
;   2. Deletes any existing dst first (DeleteFileW deletes a symlink itself without following it).
;   3. Creates dst with CREATE_NEW (1) + dwShareMode=0 (exclusive) + FILE_FLAG_OPEN_REPARSE_POINT
;      so it can NEVER follow a destination symlink or overwrite an existing target.
;   4. Streams src -> dst in 64 KB chunks via ReadFile/WriteFile and calls FlushFileBuffers(dst)
;      before CloseHandle so payload bytes are durable on disk before any atomic MoveFileExW.
;   5. Retries up to 12 attempts (250ms apart) on transient AV/sharing locks and stores the last
;      Win32 error code in $Desk2DLastCopyErr. Never displays an NSIS modal dialog under lock.
; Stack in:  Push src; Push dst; Call Desk2DCopyFileWithRetry; Pop $ok
; Stack out: "1" on success, "0" on failure. Preserves $0-$9.
Function Desk2DCopyFileWithRetry
  Exch $1 ; $1 = dst; stack: [orig_$1, src]
  Exch    ; stack: [src, orig_$1]
  Exch $0 ; $0 = src; stack: [orig_$0, orig_$1]
  Push $2 ; attempt counter
  Push $3 ; attributes / scratch
  Push $4 ; hSrc
  Push $5 ; hDst
  Push $6 ; 64 KB buffer
  Push $7 ; bytesRead
  Push $8 ; ReadFile/WriteFile/FlushFileBuffers result
  Push $9 ; bytesWritten

  StrCpy $Desk2DLastCopyErr 0
  ; Reject if source is a reparse point.
  System::Call 'kernel32::GetFileAttributesW(w r0) i .r3 ?e'
  Pop $Desk2DLastCopyErr
  IntCmp $3 -1 desk2d_copy_fail
  IntOp $3 $3 & 0x0400
  IntCmp $3 0 desk2d_copy_begin
  StrCpy $Desk2DLastCopyErr 5
  Goto desk2d_copy_fail

desk2d_copy_begin:
  StrCpy $2 0
desk2d_copy_retry:
  StrCpy $4 -1
  StrCpy $5 -1
  StrCpy $6 0

  ; If destination exists: only clear read-only when NOT a reparse point, then DeleteFileW.
  System::Call 'kernel32::GetFileAttributesW(w r1) i .r3'
  IntCmp $3 -1 desk2d_copy_open_src
  IntOp $8 $3 & 0x0400
  IntCmp $8 0 0 desk2d_copy_del_dst desk2d_copy_del_dst
  System::Call 'kernel32::SetFileAttributesW(w r1, i 0x80)'
desk2d_copy_del_dst:
  System::Call 'kernel32::DeleteFileW(w r1) i .r8 ?e'
  Pop $Desk2DLastCopyErr

desk2d_copy_open_src:
  ; GENERIC_READ (0x80000000), FILE_SHARE_READ (1), OPEN_EXISTING (3),
  ; FILE_FLAG_SEQUENTIAL_SCAN (0x08000000) | FILE_FLAG_OPEN_REPARSE_POINT (0x00200000) = 0x08200000
  System::Call 'kernel32::CreateFileW(w r0, i 0x80000000, i 1, p 0, i 3, i 0x08200000, p 0) p .r4 ?e'
  Pop $Desk2DLastCopyErr
  StrCmp $4 "-1" desk2d_copy_attempt_fail
  StrCmp $4 "0" desk2d_copy_attempt_fail

  ; GENERIC_WRITE (0x40000000), dwShareMode=0 (exclusive), CREATE_NEW (1),
  ; FILE_ATTRIBUTE_NORMAL (0x80) | FILE_FLAG_OPEN_REPARSE_POINT (0x00200000) = 0x00200080
  System::Call 'kernel32::CreateFileW(w r1, i 0x40000000, i 0, p 0, i 1, i 0x00200080, p 0) p .r5 ?e'
  Pop $Desk2DLastCopyErr
  StrCmp $5 "-1" desk2d_copy_attempt_fail
  StrCmp $5 "0" desk2d_copy_attempt_fail

  System::Alloc 65536
  Pop $6
  StrCmp $6 "0" desk2d_copy_attempt_fail
  StrCmp $6 "" desk2d_copy_attempt_fail

desk2d_copy_chunk:
  System::Call 'kernel32::ReadFile(p r4, p r6, i 65536, *i .r7, p 0) i .r8 ?e'
  Pop $Desk2DLastCopyErr
  IntCmp $8 0 desk2d_copy_attempt_fail
  IntCmp $7 0 desk2d_copy_flush

  System::Call 'kernel32::WriteFile(p r5, p r6, i r7, *i .r9, p 0) i .r8 ?e'
  Pop $Desk2DLastCopyErr
  IntCmp $8 0 desk2d_copy_attempt_fail
  IntCmp $9 $7 desk2d_copy_chunk desk2d_copy_attempt_fail desk2d_copy_attempt_fail

desk2d_copy_flush:
  System::Call 'kernel32::FlushFileBuffers(p r5) i .r8 ?e'
  Pop $Desk2DLastCopyErr
  IntCmp $8 0 desk2d_copy_attempt_fail

  System::Call 'kernel32::CloseHandle(p r5)'
  System::Call 'kernel32::CloseHandle(p r4)'
  System::Free $6
  StrCpy $Desk2DLastCopyErr 0
  StrCpy $0 "1"
  Goto desk2d_copy_done

desk2d_copy_attempt_fail:
  StrCmp $5 "-1" desk2d_copy_close_src
  StrCmp $5 "0" desk2d_copy_close_src
  System::Call 'kernel32::CloseHandle(p r5)'
  System::Call 'kernel32::DeleteFileW(w r1)'
desk2d_copy_close_src:
  StrCmp $4 "-1" desk2d_copy_free_buf
  StrCmp $4 "0" desk2d_copy_free_buf
  System::Call 'kernel32::CloseHandle(p r4)'
desk2d_copy_free_buf:
  StrCmp $6 "0" desk2d_copy_next
  StrCmp $6 "" desk2d_copy_next
  System::Free $6
desk2d_copy_next:
  IntOp $2 $2 + 1
  IntCmp $2 12 desk2d_copy_fail
  Sleep 250
  Goto desk2d_copy_retry

desk2d_copy_fail:
  StrCpy $0 "0"
desk2d_copy_done:
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Exch $0 ; $0 = orig_$0; stack: [result, orig_$1]
  Exch    ; stack: [orig_$1, result]
  Pop $1  ; $1 = orig_$1; stack: [result]
FunctionEnd

; Clears FILE_ATTRIBUTE_READONLY on a target file ONLY if it exists and is NOT a reparse point.
; Stack in:  Push path; Call Desk2DClearReadOnlySafe
; Preserves $0-$2.
Function Desk2DClearReadOnlySafe
  Exch $0
  Push $1
  Push $2
  System::Call 'kernel32::GetFileAttributesW(w r0) i .r1'
  IntCmp $1 -1 desk2d_clro_done
  IntOp $2 $1 & 0x0400
  IntCmp $2 0 0 desk2d_clro_done desk2d_clro_done
  System::Call 'kernel32::SetFileAttributesW(w r0, i 0x80)'
desk2d_clro_done:
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Installs/publishes src -> dst atomically via a sibling "$dst.d2dtmp" file (distinct from
; /UPDATE's ".new" suffix so manual repairs never collide with /UPDATE transaction state):
;   1. Streams + FlushFileBuffers into "$dst.d2dtmp" via Desk2DCopyFileWithRetry (live dst untouched).
;   2. Atomically renames "$dst.d2dtmp" -> dst via MoveFileExW(..., 9) with retry.
;   3. On any failure, deletes "$dst.d2dtmp" and preserves the existing dst intact.
; Used for manual repairs/installs, /UPDATE resource copies, and atomic .preupdate publication.
; Stack in:  Push src; Push dst; Call Desk2DInstallFileAtomically; Pop $ok
; Stack out: "1" on success, "0" on failure (sets $Desk2DLastCopyErr). Preserves $0-$4.
Function Desk2DInstallFileAtomically
  Exch $1 ; $1 = dst
  Exch
  Exch $0 ; $0 = src
  Push $2 ; tmp path = "$1.d2dtmp"
  Push $3 ; attempt
  Push $4 ; MoveFileExW result

  StrCpy $2 "$1.d2dtmp"
  Push $0
  Push $2
  Call Desk2DCopyFileWithRetry
  Pop $4
  StrCmp $4 "1" 0 desk2d_atom_fail

  StrCpy $3 0
desk2d_atom_move_retry:
  Push $1
  Call Desk2DClearReadOnlySafe
  ; MOVEFILE_REPLACE_EXISTING (0x1) | MOVEFILE_WRITE_THROUGH (0x8) = 0x9
  System::Call 'kernel32::MoveFileExW(w r2, w r1, i 9) i .r4 ?e'
  Pop $Desk2DLastCopyErr
  IntCmp $4 0 desk2d_atom_move_next desk2d_atom_ok desk2d_atom_ok
desk2d_atom_move_next:
  IntOp $3 $3 + 1
  IntCmp $3 12 desk2d_atom_cleanup_fail
  Sleep 250
  Goto desk2d_atom_move_retry

desk2d_atom_ok:
  StrCpy $Desk2DLastCopyErr 0
  StrCpy $0 "1"
  Goto desk2d_atom_done

desk2d_atom_cleanup_fail:
  System::Call 'kernel32::DeleteFileW(w r2)'
desk2d_atom_fail:
  StrCpy $0 "0"

desk2d_atom_done:
  Pop $4
  Pop $3
  Pop $2
  Exch $0
  Exch
  Pop $1
FunctionEnd

; Reads the canonical 128-bit File ID ("<6x 8-hex-digit DWORDs separated by ':'>", 53 chars) via
; GetFileInformationByHandleEx(FileIdInfo = 18, 24 bytes: identical layout on x86/x64/arm64,
; stable across atomic MoveFileExW renames on BOTH NTFS and ReFS). Fails closed ("ERR") on
; filesystems that do not support stable 128-bit FileIdInfo (e.g. FAT32/exFAT, whose directory-
; offset file IDs mutate on rename) and distinguishes confirmed absence ("MISSING" on error 2/3).
; Stack in:  Push path; Call Desk2DGetFileId; Pop $id
; Stack out: 53-char hex ID, "MISSING", or "ERR". Preserves $0-$9.
Function Desk2DGetFileId
  Exch $0 ; $0 = path
  Push $1 ; hFile
  Push $2 ; 24-byte FILE_ID_INFO buffer
  Push $3 ; API result / GetLastError
  Push $4 ; DWORD 0 (VolSerial low)
  Push $5 ; DWORD 1 (VolSerial high)
  Push $6 ; DWORD 2 (Id[0..3])
  Push $7 ; DWORD 3 (Id[4..7])
  Push $8 ; DWORD 4 (Id[8..11])
  Push $9 ; DWORD 5 (Id[12..15])

  StrCpy $1 -1
  StrCpy $2 0
  ; FILE_READ_ATTRIBUTES (0x80), FILE_SHARE_READ|WRITE|DELETE (7), OPEN_EXISTING (3),
  ; FILE_FLAG_BACKUP_SEMANTICS (0x02000000) | FILE_FLAG_OPEN_REPARSE_POINT (0x00200000) = 0x02200000
  ; (works identically on regular files AND NTFS/ReFS directories without admin privileges!).
  System::Call 'kernel32::CreateFileW(w r0, i 0x80, i 7, p 0, i 3, i 0x02200000, p 0) p .r1 ?e'
  Pop $3
  StrCmp $1 "-1" desk2d_fid_open_err
  StrCmp $1 "0" desk2d_fid_open_err

  ; Allocate 64 bytes (fits both 32-wchar volume FS name AND 24-byte FILE_ID_INFO).
  System::Alloc 64
  Pop $2
  StrCmp $2 "0" desk2d_fid_io_err
  StrCmp $2 "" desk2d_fid_io_err

  ; Explicitly allowlist NTFS and ReFS via GetVolumeInformationByHandleW on the opened handle so
  ; FAT32/exFAT drivers (whose directory-offset file IDs mutate on rename) always fail closed.
  System::Call 'kernel32::GetVolumeInformationByHandleW(p r1, p 0, i 0, p 0, p 0, p 0, p r2, i 32) i .r3 ?e'
  Pop $Desk2DLastCopyErr
  IntCmp $3 0 desk2d_fid_err_keep
  System::Call '*$2(&w32 .r4)'
  StrCmp $4 "NTFS" desk2d_fid_fs_ok
  StrCmp $4 "ReFS" desk2d_fid_fs_ok
  StrCpy $Desk2DLastCopyErr 50 ; ERROR_NOT_SUPPORTED
  Goto desk2d_fid_err_keep

desk2d_fid_fs_ok:
  ; FileIdInfo = 18, sizeof(FILE_ID_INFO) = 24 bytes (6 DWORDs)
  System::Call 'kernel32::GetFileInformationByHandleEx(p r1, i 18, p r2, i 24) i .r3 ?e'
  Pop $Desk2DLastCopyErr
  IntCmp $3 0 desk2d_fid_err_keep
  System::Call '*$2(i .r4, i .r5, i .r6, i .r7, i .r8, i .r9)'
  IntFmt $4 "%08X" $4
  IntFmt $5 "%08X" $5
  IntFmt $6 "%08X" $6
  IntFmt $7 "%08X" $7
  IntFmt $8 "%08X" $8
  IntFmt $9 "%08X" $9
  StrCpy $0 "$4:$5:$6:$7:$8:$9"
  Goto desk2d_fid_cleanup

desk2d_fid_open_err:
  StrCpy $Desk2DLastCopyErr $3
  IntCmp $3 2 desk2d_fid_missing
  IntCmp $3 3 desk2d_fid_missing desk2d_fid_err_keep desk2d_fid_err_keep
desk2d_fid_missing:
  StrCpy $0 "MISSING"
  Goto desk2d_fid_cleanup
desk2d_fid_io_err:
  StrCpy $Desk2DLastCopyErr 14 ; ERROR_OUTOFMEMORY
desk2d_fid_err_keep:
  StrCpy $0 "ERR"

desk2d_fid_cleanup:
  StrCmp $2 "0" desk2d_fid_close
  StrCmp $2 "" desk2d_fid_close
  System::Free $2
desk2d_fid_close:
  StrCmp $1 "-1" desk2d_fid_pop
  StrCmp $1 "0" desk2d_fid_pop
  System::Call 'kernel32::CloseHandle(p r1)'
desk2d_fid_pop:
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Validates that the string on top of the stack is a canonical 53-char 128-bit File ID
; ("XXXXXXXX:XXXXXXXX:XXXXXXXX:XXXXXXXX:XXXXXXXX:XXXXXXXX" with uppercase hex digits).
; Stack in:  Push str; Call Desk2DIsValidFileId; Pop $ok
; Stack out: "1" if valid, "0" otherwise. Preserves $0-$3.
Function Desk2DIsValidFileId
  Exch $0
  Push $1
  Push $2
  Push $3

  StrLen $1 $0
  IntCmp $1 53 0 desk2d_vfid_no desk2d_vfid_no
  StrCpy $1 0
desk2d_vfid_loop:
  IntCmp $1 53 desk2d_vfid_yes 0 desk2d_vfid_yes
  StrCpy $2 $0 1 $1
  ; Colons required at indices 8, 17, 26, 35, 44 (pos % 9 == 8)
  IntOp $3 $1 % 9
  IntCmp $3 8 desk2d_vfid_colon
  StrCmpS $2 "0" desk2d_vfid_next
  StrCmpS $2 "1" desk2d_vfid_next
  StrCmpS $2 "2" desk2d_vfid_next
  StrCmpS $2 "3" desk2d_vfid_next
  StrCmpS $2 "4" desk2d_vfid_next
  StrCmpS $2 "5" desk2d_vfid_next
  StrCmpS $2 "6" desk2d_vfid_next
  StrCmpS $2 "7" desk2d_vfid_next
  StrCmpS $2 "8" desk2d_vfid_next
  StrCmpS $2 "9" desk2d_vfid_next
  StrCmpS $2 "A" desk2d_vfid_next
  StrCmpS $2 "B" desk2d_vfid_next
  StrCmpS $2 "C" desk2d_vfid_next
  StrCmpS $2 "D" desk2d_vfid_next
  StrCmpS $2 "E" desk2d_vfid_next
  StrCmpS $2 "F" desk2d_vfid_next desk2d_vfid_no
desk2d_vfid_colon:
  StrCmp $2 ":" desk2d_vfid_next desk2d_vfid_no
desk2d_vfid_next:
  IntOp $1 $1 + 1
  Goto desk2d_vfid_loop

desk2d_vfid_yes:
  StrCpy $0 "1"
  Goto desk2d_vfid_done
desk2d_vfid_no:
  StrCpy $0 "0"
desk2d_vfid_done:
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Validates that the string on top of the stack is a 64-char uppercase hex SHA-256 digest.
; Stack in:  Push str; Call Desk2DIsValidSha256; Pop $ok
; Stack out: "1" if valid, "0" otherwise. Preserves $0-$2.
Function Desk2DIsValidSha256
  Exch $0
  Push $1
  Push $2

  StrLen $1 $0
  IntCmp $1 64 0 desk2d_vsha_no desk2d_vsha_no
  StrCpy $1 0
desk2d_vsha_loop:
  IntCmp $1 64 desk2d_vsha_yes 0 desk2d_vsha_yes
  StrCpy $2 $0 1 $1
  StrCmpS $2 "0" desk2d_vsha_next
  StrCmpS $2 "1" desk2d_vsha_next
  StrCmpS $2 "2" desk2d_vsha_next
  StrCmpS $2 "3" desk2d_vsha_next
  StrCmpS $2 "4" desk2d_vsha_next
  StrCmpS $2 "5" desk2d_vsha_next
  StrCmpS $2 "6" desk2d_vsha_next
  StrCmpS $2 "7" desk2d_vsha_next
  StrCmpS $2 "8" desk2d_vsha_next
  StrCmpS $2 "9" desk2d_vsha_next
  StrCmpS $2 "A" desk2d_vsha_next
  StrCmpS $2 "B" desk2d_vsha_next
  StrCmpS $2 "C" desk2d_vsha_next
  StrCmpS $2 "D" desk2d_vsha_next
  StrCmpS $2 "E" desk2d_vsha_next
  StrCmpS $2 "F" desk2d_vsha_next desk2d_vsha_no
desk2d_vsha_next:
  IntOp $1 $1 + 1
  Goto desk2d_vsha_loop

desk2d_vsha_yes:
  StrCpy $0 "1"
  Goto desk2d_vsha_done
desk2d_vsha_no:
  StrCpy $0 "0"
desk2d_vsha_done:
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Validates a WebView2 Runtime `pv` registry string per Microsoft's WebView2 detection criteria:
; must be a non-empty dotted ASCII numeric version (digits '0'-'9' separated by single '.', no
; empty segments) whose numeric value is strictly greater than 0.0.0.0 (at least one digit '1'-'9').
; Rejects "", "0", "0.0.0.0", "00.00.00.00", ".1", "1.", "1..0", and non-numeric strings.
; Stack in:  Push pv; Call Desk2DIsValidWebView2Version; Pop $ok ("1" or "0"). Preserves $0-$5.
Function Desk2DIsValidWebView2Version
  Exch $0 ; pv string
  Push $1 ; index
  Push $2 ; total len
  Push $3 ; current char
  Push $4 ; hasNonZero ("0" or "1")
  Push $5 ; current segment digit count

  StrLen $2 $0
  IntCmp $2 0 desk2d_wv2v_no desk2d_wv2v_no
  StrCpy $1 0
  StrCpy $4 "0"
  StrCpy $5 0
desk2d_wv2v_loop:
  IntCmp $1 $2 desk2d_wv2v_end 0 desk2d_wv2v_end
  StrCpy $3 $0 1 $1
  StrCmpS $3 "." desk2d_wv2v_dot
  StrCmpS $3 "0" desk2d_wv2v_zero
  StrCmpS $3 "1" desk2d_wv2v_nz
  StrCmpS $3 "2" desk2d_wv2v_nz
  StrCmpS $3 "3" desk2d_wv2v_nz
  StrCmpS $3 "4" desk2d_wv2v_nz
  StrCmpS $3 "5" desk2d_wv2v_nz
  StrCmpS $3 "6" desk2d_wv2v_nz
  StrCmpS $3 "7" desk2d_wv2v_nz
  StrCmpS $3 "8" desk2d_wv2v_nz
  StrCmpS $3 "9" desk2d_wv2v_nz desk2d_wv2v_no
desk2d_wv2v_nz:
  StrCpy $4 "1"
desk2d_wv2v_zero:
  IntOp $5 $5 + 1
  IntOp $1 $1 + 1
  Goto desk2d_wv2v_loop
desk2d_wv2v_dot:
  IntCmp $5 0 desk2d_wv2v_no desk2d_wv2v_no
  StrCpy $5 0
  IntOp $1 $1 + 1
  Goto desk2d_wv2v_loop

desk2d_wv2v_end:
  IntCmp $5 0 desk2d_wv2v_no desk2d_wv2v_no
  StrCmp $4 "1" 0 desk2d_wv2v_no
  StrCpy $0 "1"
  Goto desk2d_wv2v_done
desk2d_wv2v_no:
  StrCpy $0 "0"
desk2d_wv2v_done:
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Computes the 64-char uppercase hex SHA-256 content digest of a non-empty regular file via
; Windows CNG (bcrypt.dll) AND keeps the open handle pinned with FILE_SHARE_READ (1, denying
; concurrent write, truncate, delete, and rename!) until the caller closes it. Re-verifies
; dwFileAttributes & 0x0410 == 0 via GetFileInformationByHandle on the opened handle (no TOCTOU)
; and requires strictly non-zero size & read byte count.
; Stack in:  Push path; Call Desk2DHashAndPinFileSha256; Pop $hex; Pop $hPinned
; Stack out: top = 64-char uppercase hex SHA-256 ("" on fail), second = open hFile ("0" on fail).
; Preserves $0-$9, $R0.
Function Desk2DHashAndPinFileSha256
  Exch $0 ; path
  Push $1 ; hFile (kept open on success, closed & set to "0" on fail)
  Push $2 ; hAlg
  Push $3 ; hHash
  Push $4 ; readBuf (65536 B, also used for 52-byte BY_HANDLE_FILE_INFORMATION)
  Push $5 ; digestBuf (32 B)
  Push $6 ; scratch / attr / status / fileSize
  Push $7 ; scratch / bytesRead / loop idx
  Push $8 ; scratch / byte ptr
  Push $9 ; hex accumulator
  Push $R0 ; 2-char hex pair

  StrCpy $1 "-1"
  StrCpy $2 "0"
  StrCpy $3 "0"
  StrCpy $4 "0"
  StrCpy $5 "0"

  ; Pre-open check: reject missing files, reparse points (0x0400), and directories (0x0010).
  System::Call 'kernel32::GetFileAttributesW(w r0) i .r6'
  IntCmp $6 -1 desk2d_sha_fail
  IntOp $7 $6 & 0x0410
  IntCmp $7 0 0 desk2d_sha_fail desk2d_sha_fail

  ; GENERIC_READ (0x80000000), FILE_SHARE_READ (1 -> denies write/truncate/delete/rename!),
  ; OPEN_EXISTING (3), FILE_FLAG_SEQUENTIAL_SCAN | FILE_FLAG_OPEN_REPARSE_POINT (0x08200000).
  System::Call 'kernel32::CreateFileW(w r0, i 0x80000000, i 1, p 0, i 3, i 0x08200000, p 0) p .r1'
  StrCmp $1 "-1" desk2d_sha_fail
  StrCmp $1 "0" desk2d_sha_fail

  System::Alloc 65536
  Pop $4
  StrCmp $4 "0" desk2d_sha_fail
  StrCmp $4 "" desk2d_sha_fail

  ; Post-open check on the pinned handle itself: verify neither reparse point nor directory.
  System::Call 'kernel32::GetFileInformationByHandle(p r1, p r4) i .r7'
  IntCmp $7 0 desk2d_sha_fail
  System::Call '*$4(&i4 .r6)'
  IntOp $7 $6 & 0x0410
  IntCmp $7 0 0 desk2d_sha_fail desk2d_sha_fail

  ; Require strictly non-zero 64-bit file size (explicitly rejects 0-byte truncated files).
  System::Call 'kernel32::GetFileSizeEx(p r1, *l .r6) i .r7'
  IntCmp $7 0 desk2d_sha_fail
  StrCmp $6 "0" desk2d_sha_fail

  System::Call 'bcrypt::BCryptOpenAlgorithmProvider(*p .r2, w "SHA256", p 0, i 0) i .r6'
  StrCmp $6 "0" 0 desk2d_sha_fail
  StrCmp $2 "0" desk2d_sha_fail
  StrCmp $2 "" desk2d_sha_fail

  System::Call 'bcrypt::BCryptCreateHash(p r2, *p .r3, p 0, i 0, p 0, i 0, i 0) i .r6'
  StrCmp $6 "0" 0 desk2d_sha_fail
  StrCmp $3 "0" desk2d_sha_fail
  StrCmp $3 "" desk2d_sha_fail

  System::Alloc 32
  Pop $5
  StrCmp $5 "0" desk2d_sha_fail
  StrCmp $5 "" desk2d_sha_fail

  StrCpy $9 "0" ; non-zero read sentinel ("1" once at least 1 byte has been hashed)
desk2d_sha_read_loop:
  System::Call 'kernel32::ReadFile(p r1, p r4, i 65536, *i .r7, p 0) i .r6'
  IntCmp $6 0 desk2d_sha_fail
  IntCmp $7 0 desk2d_sha_finish
  StrCpy $9 "1"
  System::Call 'bcrypt::BCryptHashData(p r3, p r4, i r7, i 0) i .r6'
  StrCmp $6 "0" desk2d_sha_read_loop desk2d_sha_fail

desk2d_sha_finish:
  StrCmp $9 "1" 0 desk2d_sha_fail
  System::Call 'bcrypt::BCryptFinishHash(p r3, p r5, i 32, i 0) i .r6'
  StrCmp $6 "0" 0 desk2d_sha_fail

  StrCpy $9 ""
  StrCpy $7 0
desk2d_sha_hex_loop:
  IntCmp $7 32 desk2d_sha_ok
  System::Int64Op $5 + $7
  Pop $8
  System::Call '*$8(&i1 .r6)'
  IntOp $6 $6 & 0xFF
  IntFmt $R0 "%02X" $6
  StrCpy $9 "$9$R0"
  IntOp $7 $7 + 1
  Goto desk2d_sha_hex_loop

desk2d_sha_ok:
  StrCpy $0 $9
  Goto desk2d_sha_cleanup

desk2d_sha_fail:
  StrCpy $0 ""
  StrCmp $1 "-1" desk2d_sha_fail_zero
  StrCmp $1 "0" desk2d_sha_fail_zero
  System::Call 'kernel32::CloseHandle(p r1)'
desk2d_sha_fail_zero:
  StrCpy $1 "0"

desk2d_sha_cleanup:
  StrCmp $5 "0" desk2d_sha_free4
  StrCmp $5 "" desk2d_sha_free4
  System::Free $5
desk2d_sha_free4:
  StrCmp $4 "0" desk2d_sha_dest_hash
  StrCmp $4 "" desk2d_sha_dest_hash
  System::Free $4
desk2d_sha_dest_hash:
  StrCmp $3 "0" desk2d_sha_close_alg
  StrCmp $3 "" desk2d_sha_close_alg
  System::Call 'bcrypt::BCryptDestroyHash(p r3)'
desk2d_sha_close_alg:
  StrCmp $2 "0" desk2d_sha_pop
  StrCmp $2 "" desk2d_sha_pop
  System::Call 'bcrypt::BCryptCloseAlgorithmProvider(p r2, i 0)'
desk2d_sha_pop:
  Pop $R0
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  ; Leave second = hPinned ($1_out), top = sha256 ($0_out), restoring saved $0 and $1.
  Exch $1
  Exch
  Exch $0
FunctionEnd

; Convenience wrapper over Desk2DHashAndPinFileSha256 that closes the handle immediately (for
; trusted per-process $PLUGINSDIR\stage files).
; Stack in:  Push path; Call Desk2DHashFileSha256; Pop $hex
; Stack out: 64-char uppercase hex SHA-256 string on success, "" on error. Preserves $0-$1.
Function Desk2DHashFileSha256
  Exch $0
  Push $1
  Push $0
  Call Desk2DHashAndPinFileSha256
  Pop $0 ; sha256
  Pop $1 ; hPinned
  StrCmp $1 "0" desk2d_hashonly_pop
  StrCmp $1 "" desk2d_hashonly_pop
  System::Call 'kernel32::CloseHandle(p r1)'
desk2d_hashonly_pop:
  Pop $1
  Exch $0
FunctionEnd

; Atomically writes and flushes an ASCII payload string to $INSTDIR\desk2d.txn via
; desk2d.txn.d2dtmp + FlushFileBuffers + MoveFileExW(..., MOVEFILE_REPLACE_EXISTING|WRITE_THROUGH=9)
; with 12x250ms retry on BOTH staging creation/write AND final atomic rename.
; Stack in:  Push payload; Call Desk2DWriteTxnString; Pop $ok
; Stack out: "1" on success, "0" on failure (sets $Desk2DLastCopyErr). Preserves $0-$6.
Function Desk2DWriteTxnString
  Exch $0 ; $0 = ASCII payload
  Push $1 ; hFile
  Push $2 ; byte len
  Push $3 ; bytesWritten
  Push $4 ; API result
  Push $5 ; tmp path
  Push $6 ; retry counter

  StrLen $2 $0
  IntCmp $2 0 desk2d_txns_fail desk2d_txns_fail

  StrCpy $5 "$INSTDIR\desk2d.txn.d2dtmp"
  StrCpy $6 0
desk2d_txns_write_retry:
  Push $5
  Call Desk2DClearReadOnlySafe
  System::Call 'kernel32::DeleteFileW(w r5)'

  ; GENERIC_WRITE (0x40000000), dwShareMode=0, CREATE_NEW (1),
  ; FILE_ATTRIBUTE_HIDDEN (0x2) | FILE_FLAG_OPEN_REPARSE_POINT (0x00200000) = 0x00200002
  System::Call 'kernel32::CreateFileW(w r5, i 0x40000000, i 0, p 0, i 1, i 0x00200002, p 0) p .r1 ?e'
  Pop $Desk2DLastCopyErr
  StrCmp $1 "-1" desk2d_txns_write_next
  StrCmp $1 "0" desk2d_txns_write_next

  System::Call 'kernel32::WriteFile(p r1, m r0, i r2, *i .r3, p 0) i .r4 ?e'
  Pop $Desk2DLastCopyErr
  IntCmp $4 0 desk2d_txns_write_close_next
  IntCmp $3 $2 0 desk2d_txns_write_close_next desk2d_txns_write_close_next

  System::Call 'kernel32::FlushFileBuffers(p r1) i .r4 ?e'
  Pop $Desk2DLastCopyErr
  IntCmp $4 0 desk2d_txns_write_close_next

  System::Call 'kernel32::CloseHandle(p r1)'
  Goto desk2d_txns_move_begin

desk2d_txns_write_close_next:
  System::Call 'kernel32::CloseHandle(p r1)'
desk2d_txns_write_next:
  System::Call 'kernel32::DeleteFileW(w r5)'
  IntOp $6 $6 + 1
  IntCmp $6 12 desk2d_txns_fail
  Sleep 250
  Goto desk2d_txns_write_retry

desk2d_txns_move_begin:
  StrCpy $6 0
desk2d_txns_move_retry:
  Push "$INSTDIR\desk2d.txn"
  Call Desk2DClearReadOnlySafe
  ; MOVEFILE_REPLACE_EXISTING (0x1) | MOVEFILE_WRITE_THROUGH (0x8) = 0x9
  System::Call 'kernel32::MoveFileExW(w r5, w "$INSTDIR\desk2d.txn", i 9) i .r4 ?e'
  Pop $Desk2DLastCopyErr
  IntCmp $4 0 desk2d_txns_move_next desk2d_txns_ok desk2d_txns_ok
desk2d_txns_move_next:
  IntOp $6 $6 + 1
  IntCmp $6 12 desk2d_txns_del_fail
  Sleep 250
  Goto desk2d_txns_move_retry

desk2d_txns_ok:
  StrCpy $Desk2DLastCopyErr 0
  StrCpy $0 "1"
  Goto desk2d_txns_done

desk2d_txns_del_fail:
  System::Call 'kernel32::DeleteFileW(w r5)'
desk2d_txns_fail:
  StrCpy $0 "0"
desk2d_txns_done:
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Flushes ONLY the active Uninstall\Desk2D hive & registry view ($Desk2DActiveRegRoot /
; $Desk2DActiveRegSam, set in NSIS_HOOK_PREINSTALL from $MultiUser.InstallMode and ${ARCH}) via
; advapi32::RegFlushKey using KEY_QUERY_VALUE | KEY_SET_VALUE | WOW64 view (0x0103 / 0x0203,
; satisfying the documented Win32 RegFlushKey KEY_QUERY_VALUE contract) BEFORE clearing desk2d.txn.
; Stack out: "1" iff opening and flushing the active Uninstall\Desk2D key both returned 0, else "0".
; Preserves $0-$1.
Function Desk2DFlushUninstallKey
  Push $0 ; hKey
  Push $1 ; API return code

  StrCmp $Desk2DActiveRegRoot "" desk2d_flush_fail
  StrCmp $Desk2DActiveRegRoot "0" desk2d_flush_fail
  StrCmp $Desk2DActiveRegSam "" desk2d_flush_fail
  StrCmp $Desk2DActiveRegSam "0" desk2d_flush_fail

  System::Call 'advapi32::RegOpenKeyExW(p $Desk2DActiveRegRoot, w "Software\Microsoft\Windows\CurrentVersion\Uninstall\Desk2D", i 0, i $Desk2DActiveRegSam, *p .r0) i .r1'
  IntCmp $1 0 0 desk2d_flush_fail desk2d_flush_fail
  System::Call 'advapi32::RegFlushKey(p r0) i .r1'
  System::Call 'advapi32::RegCloseKey(p r0)'
  IntCmp $1 0 0 desk2d_flush_fail desk2d_flush_fail
  StrCpy $0 "1"
  Goto desk2d_flush_done

desk2d_flush_fail:
  StrCpy $0 "0"
desk2d_flush_done:
  Pop $1
  Exch $0
FunctionEnd

; Deletes a file and independently confirms its absence from the directory namespace via
; GetFileAttributesW == INVALID_FILE_ATTRIBUTES && GetLastError() in {2, 3} (distinguishing true
; removal from STATUS_DELETE_PENDING where DeleteFileW returns nonzero while another handle keeps
; the file alive and GetFileAttributesW returns ERROR_ACCESS_DENIED). Retries up to 8x250ms.
; Stack in:  Push path; Call Desk2DDeleteFileConfirmed; Pop $ok
; Stack out: "1" iff confirmed absent (error 2/3), "0" otherwise. Preserves $0-$3.
Function Desk2DDeleteFileConfirmed
  Exch $0 ; $0 = path
  Push $1 ; retry counter
  Push $2 ; GetFileAttributesW result
  Push $3 ; GetLastError

  StrCpy $1 0
desk2d_delc_retry:
  Push $0
  Call Desk2DClearReadOnlySafe
  System::Call 'kernel32::DeleteFileW(w r0)'
  System::Call 'kernel32::GetFileAttributesW(w r0) i .r2 ?e'
  Pop $3
  IntCmp $2 -1 0 desk2d_delc_next desk2d_delc_next
  IntCmp $3 2 desk2d_delc_ok
  IntCmp $3 3 desk2d_delc_ok
desk2d_delc_next:
  IntOp $1 $1 + 1
  IntCmp $1 8 desk2d_delc_fail
  Sleep 250
  Goto desk2d_delc_retry

desk2d_delc_ok:
  StrCpy $0 "1"
  Goto desk2d_delc_done
desk2d_delc_fail:
  StrCpy $0 "0"
desk2d_delc_done:
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Publishes the two-phase WAL record "PENDING|<HKLM|HKCU>|<53-char-main-ID>|<prevDisplayVersion>"
; to $INSTDIR\desk2d.txn AFTER both .preupdate backups are flushed and BEFORE touching any live
; file. Saves the 53-char File ID in $Desk2DCommittedFileId so NSIS_HOOK_POSTINSTALL can verify the
; swapped binary and atomically write the durable 144-byte SHA-256
; "COMMITTED|<HKLM|HKCU>|<64-hex-main-sha256>|<64-hex-uninst-sha256>" decision BEFORE deleting backups.
; Enforces the exact 96-char SemVer cap matching Desk2DReconcilePriorTxn and Rust (total <= 163 B).
; Stack out: "1" on success, "0" on failure (sets $Desk2DLastCopyErr). Preserves $0-$1.
Function Desk2DWriteTxnMarker
  Push $0
  Push $1
  StrCpy $Desk2DCommittedFileId ""
  ; Require valid owning hive tag ("HKLM" or "HKCU") and valid pre-update DisplayVersion (<= 96 chars).
  StrCmpS $Desk2DActiveHiveTag "HKLM" desk2d_txn_hive_ok
  StrCmpS $Desk2DActiveHiveTag "HKCU" desk2d_txn_hive_ok desk2d_txn_bad_id
desk2d_txn_hive_ok:
  StrCmp $Desk2DPrevDisplayVersion "" desk2d_txn_bad_id
  StrLen $1 $Desk2DPrevDisplayVersion
  IntCmp $1 96 0 0 desk2d_txn_bad_id
  nsis_tauri_utils::SemverCompare $Desk2DPrevDisplayVersion "__INVALID__"
  Pop $1
  StrCmp $1 "1" 0 desk2d_txn_bad_id

  Push "$INSTDIR\desk2d.exe.new"
  Call Desk2DGetFileId
  Pop $0
  Push $0
  Call Desk2DIsValidFileId
  Pop $1
  StrCmp $1 "1" 0 desk2d_txn_bad_id
  Push "PENDING|$Desk2DActiveHiveTag|$0|$Desk2DPrevDisplayVersion"
  Call Desk2DWriteTxnString
  Pop $1
  StrCmp $1 "1" 0 desk2d_txn_write_fail
  StrCpy $Desk2DCommittedFileId $0
  StrCpy $0 "1"
  Goto desk2d_txn_done
desk2d_txn_write_fail:
  StrCpy $0 "0"
  Goto desk2d_txn_done
desk2d_txn_bad_id:
  IntCmp $Desk2DLastCopyErr 0 0 +2 +2
    StrCpy $Desk2DLastCopyErr 87 ; ERROR_INVALID_PARAMETER fallback so dialog never says error 0
  StrCpy $0 "0"
desk2d_txn_done:
  Pop $1
  Exch $0
FunctionEnd

; Reconciles any leftover two-phase WAL record in $INSTDIR\desk2d.txn under desk2d.lck BEFORE
; this installer stages or backs up any files:
;   - Accepts ONLY exact raw printable-ASCII bytes (68..=163 B, 0x20..=0x7E, zero embedded NULs)
;     in one of two strict formats whose owning hive tag MUST match $Desk2DActiveHiveTag:
;       1. "COMMITTED|<HKLM|HKCU>|<64-hex-main-sha256>|<64-hex-uninst-sha256>" (exact 144 B):
;          verify owning hive's absolute local InstallLocation matches $INSTDIR by 128-bit NTFS/ReFS
;          handle ID, verify BOTH live desk2d.exe AND live uninstall.exe are non-empty regular files
;          whose SHA-256 content hashes match BOTH recorded digests (catching in-place truncation or
;          tampering even if the file ID stayed identical!), flush the owning Uninstall key, confirm
;          BOTH .preupdate backups absent, and ONLY THEN confirm desk2d.txn absent.
;       2. "PENDING|<HKLM|HKCU>|<53-char-main-ID>|<prevSemVer>" (68..=163 B): verify owning hive's
;          absolute local InstallLocation matches $INSTDIR by 128-bit handle ID BEFORE mutating any file/registry:
;          * If live desk2d.exe == committed File ID: POSTINSTALL never committed -> require
;            desk2d.exe.preupdate and restore desk2d.exe FIRST, uninstall.exe SECOND,
;            DisplayVersion = <prevVer> + RegFlushKey THIRD, confirm both backups absent, then desk2d.txn.
;          * If live desk2d.exe != committed File ID: restore desk2d.exe only if missing, restore
;            uninstall.exe if present, restore DisplayVersion = <prevVer> + RegFlushKey, confirm
;            both .preupdate backups absent, then confirm desk2d.txn absence.
; Stack out: "1" on clean/reconciled, "0" on fail-closed error. Preserves $0-$7.
Function Desk2DReconcilePriorTxn
  Push $0 ; txn payload
  Push $1 ; committed 53-char File ID / hFile
  Push $2 ; buffer / retry counter
  Push $3 ; bytesRead / GetLastError
  Push $4 ; API result / scratch
  Push $5 ; fileSize / byte scan index
  Push $6 ; prevDisplayVersion / scratch byte
  Push $7 ; scratch pointer / live File ID

  ; Distinguish confirmed absence of desk2d.txn (error 2/3) from access/I/O errors (fail closed).
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\desk2d.txn") i .r4 ?e'
  Pop $3
  IntCmp $4 -1 0 desk2d_rec_read_txn desk2d_rec_read_txn
  IntCmp $3 2 desk2d_rec_ok
  IntCmp $3 3 desk2d_rec_ok desk2d_rec_fail desk2d_rec_fail

desk2d_rec_read_txn:
  ; Reject if desk2d.txn is a reparse point (0x0400) before reading.
  IntOp $5 $4 & 0x0400
  IntCmp $5 0 0 desk2d_rec_fail desk2d_rec_fail
  ; Read exact raw bytes from desk2d.txn (fail closed on read error so journal is never lost).
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.txn", i 0x80000000, i 1, p 0, i 3, i 0x00200000, p 0) p .r1'
  StrCmp $1 "-1" desk2d_rec_fail
  StrCmp $1 "0" desk2d_rec_fail

  ; Require 68 <= exact file size <= 163 ("COMMITTED|HKLM|<64>|<64>" = 144 B; "PENDING|HKLM|<53>|<1..96>" = 68..163 B).
  ; Check decimal string length <= 3 FIRST so 64-bit file sizes >= 4 GiB cannot wrap 32-bit IntCmp.
  System::Call 'kernel32::GetFileSizeEx(p r1, *l .r5) i .r4'
  IntCmp $4 0 desk2d_rec_close_fail
  StrLen $4 $5
  IntCmp $4 3 0 0 desk2d_rec_close_fail
  IntCmp $5 68 0 desk2d_rec_close_fail
  IntCmp $5 163 0 0 desk2d_rec_close_fail

  System::Alloc 165
  Pop $2
  StrCmp $2 "0" desk2d_rec_close_fail
  StrCmp $2 "" desk2d_rec_close_fail
  System::Call 'kernel32::ReadFile(p r1, p r2, i r5, *i .r3, p 0) i .r4'
  System::Call 'kernel32::CloseHandle(p r1)'
  IntCmp $4 0 desk2d_rec_free_fail
  IntCmp $3 $5 0 desk2d_rec_free_fail desk2d_rec_free_fail

  ; Validate every raw byte in [0..size-1] is printable ASCII (0x20..0x7E) so embedded NULs or
  ; trailing control bytes are rejected identically to Rust's bounded read check.
  StrCpy $4 0
desk2d_rec_byte_loop:
  IntCmp $4 $5 desk2d_rec_bytes_ok 0 desk2d_rec_bytes_ok
  System::Int64Op $2 + $4
  Pop $7
  System::Call '*$7(&i1 .r6)'
  IntCmp $6 32 0 desk2d_rec_free_fail
  IntCmp $6 126 0 0 desk2d_rec_free_fail
  IntOp $4 $4 + 1
  Goto desk2d_rec_byte_loop

desk2d_rec_bytes_ok:
  ; Null-terminate at $2 + $5 and read exact ASCII string into $0.
  System::Int64Op $2 + $5
  Pop $7
  System::Call '*$7(&i1 0)'
  System::Call '*$2(&m165 .r0)'
  System::Free $2

  ; Check for durable COMMITTED record: "COMMITTED|<HKLM|HKCU>|<64-hex-main-sha256>|<64-hex-uninst-sha256>" (exact 144 bytes).
  StrCpy $4 $0 10
  StrCmpS $4 "COMMITTED|" 0 desk2d_rec_parse_pending
  IntCmp $5 144 0 desk2d_rec_fail desk2d_rec_fail
  StrCpy $4 $0 4 10
  StrCmpS $4 $Desk2DActiveHiveTag 0 desk2d_rec_fail
  StrCpy $4 $0 1 14
  StrCmpS $4 "|" 0 desk2d_rec_fail
  StrCpy $1 $0 64 15
  Push $1
  Call Desk2DIsValidSha256
  Pop $4
  StrCmp $4 "1" 0 desk2d_rec_fail
  StrCpy $4 $0 1 79
  StrCmpS $4 "|" 0 desk2d_rec_fail
  StrCpy $6 $0 64 80
  Push $6
  Call Desk2DIsValidSha256
  Pop $4
  StrCmp $4 "1" 0 desk2d_rec_fail
  ; Positively confirm the owning hive's absolute local InstallLocation resolves to the EXACT same
  ; 128-bit NTFS/ReFS directory identity as $INSTDIR (immune to NTFS per-directory case sensitivity!).
  ClearErrors
  ReadRegStr $4 SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\Desk2D" "InstallLocation"
  IfErrors desk2d_rec_fail
  Push $4
  Call Desk2DNormalizeDir
  Pop $4
  Push $4
  Call Desk2DIsAbsoluteDriveDir
  Pop $3
  StrCmp $3 "1" 0 desk2d_rec_fail
  Push $4
  Call Desk2DGetFileId
  Pop $4
  Push $4
  Call Desk2DIsValidFileId
  Pop $3
  StrCmp $3 "1" 0 desk2d_rec_fail
  Push $INSTDIR
  Call Desk2DGetFileId
  Pop $7
  StrCmpS $4 $7 0 desk2d_rec_fail
  ; Verify AND pin BOTH live binaries with FILE_SHARE_READ (1, denying write/truncate/delete/rename!)
  ; matching their committed SHA-256 content digests, keeping BOTH handles open through Uninstall key
  ; flush, BOTH .preupdate deletions, and desk2d.txn deletion (released in desk2d_rec_done).
  Call Desk2DReleasePinnedHandles
  Push "$INSTDIR\desk2d.exe"
  Call Desk2DHashAndPinFileSha256
  Pop $7
  Pop $Desk2DPinMainHandle
  StrCmpS $1 $7 0 desk2d_rec_fail
  Push "$INSTDIR\uninstall.exe"
  Call Desk2DHashAndPinFileSha256
  Pop $7
  Pop $Desk2DPinUninstHandle
  StrCmpS $6 $7 desk2d_rec_committed desk2d_rec_fail

desk2d_rec_parse_pending:
  ; Strict parse: "PENDING|" + <HKLM|HKCU> + "|" + <53-char ID> + "|" + <valid <=96-char SemVer>.
  StrCpy $4 $0 8
  StrCmpS $4 "PENDING|" 0 desk2d_rec_fail
  StrCpy $4 $0 4 8
  StrCmpS $4 $Desk2DActiveHiveTag 0 desk2d_rec_fail
  StrCpy $4 $0 1 12
  StrCmpS $4 "|" 0 desk2d_rec_fail
  StrCpy $1 $0 53 13
  Push $1
  Call Desk2DIsValidFileId
  Pop $4
  StrCmp $4 "1" 0 desk2d_rec_fail
  StrCpy $4 $0 1 66
  StrCmpS $4 "|" 0 desk2d_rec_fail
  StrCpy $6 $0 "" 67
  StrCmp $6 "" desk2d_rec_fail
  StrLen $4 $6
  IntCmp $4 96 0 0 desk2d_rec_fail
  nsis_tauri_utils::SemverCompare $6 "__INVALID__"
  Pop $4
  StrCmp $4 "1" 0 desk2d_rec_fail

  ; Positively confirm the owning hive's absolute InstallLocation resolves to the EXACT same
  ; 128-bit NTFS/ReFS directory identity as $INSTDIR BEFORE mutating any file, backup, or registry entry!
  ClearErrors
  ReadRegStr $4 SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\Desk2D" "InstallLocation"
  IfErrors desk2d_rec_fail
  Push $4
  Call Desk2DNormalizeDir
  Pop $4
  Push $4
  Call Desk2DIsAbsoluteDriveDir
  Pop $3
  StrCmp $3 "1" 0 desk2d_rec_fail
  Push $4
  Call Desk2DGetFileId
  Pop $4
  Push $4
  Call Desk2DIsValidFileId
  Pop $3
  StrCmp $3 "1" 0 desk2d_rec_fail
  Push $INSTDIR
  Call Desk2DGetFileId
  Pop $7
  StrCmpS $4 $7 0 desk2d_rec_fail

  ; Inspect live desk2d.exe without treating directories or reparse points as regular files
  ; (confirmed absence error 2/3 goes to restore; any reparse/dir/lookup error fails closed!).
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\desk2d.exe") i .r4 ?e'
  Pop $3
  IntCmp $4 -1 0 desk2d_rec_check_main_attr desk2d_rec_check_main_attr
  IntCmp $3 2 desk2d_rec_restore_main_then_uninst
  IntCmp $3 3 desk2d_rec_restore_main_then_uninst desk2d_rec_fail desk2d_rec_fail
desk2d_rec_check_main_attr:
  IntOp $4 $4 & 0x0410
  IntCmp $4 0 0 desk2d_rec_fail desk2d_rec_fail
  Push "$INSTDIR\desk2d.exe"
  Call Desk2DGetFileId
  Pop $7
  StrCmp $7 "ERR" desk2d_rec_fail
  StrCmpS $1 $7 desk2d_rec_restore_main_then_uninst

  ; Live desk2d.exe != committed File ID: either never swapped, rolled back, or missing.
  StrCmp $7 "MISSING" desk2d_rec_restore_main_then_uninst desk2d_rec_restore_uninst_and_ver

desk2d_rec_restore_main_then_uninst:
  ; Uncommitted swap (live == new) OR live desk2d.exe is MISSING: require desk2d.exe.preupdate
  ; to exist as a regular file (not reparse point or directory) and restore it FIRST.
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\desk2d.exe.preupdate") i .r4 ?e'
  Pop $3
  IntCmp $4 -1 desk2d_rec_fail
  IntOp $4 $4 & 0x0410
  IntCmp $4 0 0 desk2d_rec_fail desk2d_rec_fail
desk2d_rec_do_main:
  StrCpy $2 0
desk2d_rec_main_retry:
  Push "$INSTDIR\desk2d.exe"
  Call Desk2DClearReadOnlySafe
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\desk2d.exe.preupdate", w "$INSTDIR\desk2d.exe", i 9) i .r4'
  IntCmp $4 0 desk2d_rec_main_next desk2d_rec_restore_uninst_and_ver desk2d_rec_restore_uninst_and_ver
desk2d_rec_main_next:
  IntOp $2 $2 + 1
  IntCmp $2 8 desk2d_rec_fail
  Sleep 250
  Goto desk2d_rec_main_retry

desk2d_rec_restore_uninst_and_ver:
  ; Restore uninstall.exe.preupdate if present as a regular file (distinguishing error 2/3 from lookup errors).
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\uninstall.exe.preupdate") i .r4 ?e'
  Pop $3
  IntCmp $4 -1 0 desk2d_rec_check_uninst_attr desk2d_rec_check_uninst_attr
  IntCmp $3 2 desk2d_rec_restore_ver
  IntCmp $3 3 desk2d_rec_restore_ver desk2d_rec_fail desk2d_rec_fail
desk2d_rec_check_uninst_attr:
  IntOp $4 $4 & 0x0410
  IntCmp $4 0 0 desk2d_rec_fail desk2d_rec_fail
desk2d_rec_do_uninst:
  StrCpy $2 0
desk2d_rec_restore_retry:
  Push "$INSTDIR\uninstall.exe"
  Call Desk2DClearReadOnlySafe
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\uninstall.exe.preupdate", w "$INSTDIR\uninstall.exe", i 9) i .r4'
  IntCmp $4 0 desk2d_rec_restore_next desk2d_rec_restore_ver desk2d_rec_restore_ver
desk2d_rec_restore_next:
  IntOp $2 $2 + 1
  IntCmp $2 8 desk2d_rec_fail
  Sleep 250
  Goto desk2d_rec_restore_retry

desk2d_rec_restore_ver:
  ; Restore persistent DisplayVersion = <prevVer> ($6) using the literal Uninstall\Desk2D path
  ; (UNINSTKEY is defined later in installer.nsi!) AND RegFlushKey BEFORE deleting desk2d.txn.
  ClearErrors
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\Desk2D" "DisplayVersion" "$6"
  IfErrors desk2d_rec_fail
  Call Desk2DFlushUninstallKey
  Pop $4
  StrCmp $4 "1" 0 desk2d_rec_fail
  ; Confirm redundant desk2d.exe.preupdate AND uninstall.exe.preupdate are absent BEFORE clearing desk2d.txn.
  Push "$INSTDIR\desk2d.exe.preupdate"
  Call Desk2DDeleteFileConfirmed
  Pop $4
  StrCmp $4 "1" 0 desk2d_rec_fail
  Push "$INSTDIR\uninstall.exe.preupdate"
  Call Desk2DDeleteFileConfirmed
  Pop $4
  StrCmp $4 "1" desk2d_rec_clear_txn desk2d_rec_fail

desk2d_rec_committed:
  ; Durably COMMITTED update: flush the owning Uninstall key, confirm BOTH .preupdate backups are
  ; absent, and ONLY THEN confirm desk2d.txn absence (keeping COMMITTED if any backup remains!).
  Call Desk2DFlushUninstallKey
  Pop $4
  StrCmp $4 "1" 0 desk2d_rec_fail
  Push "$INSTDIR\desk2d.exe.preupdate"
  Call Desk2DDeleteFileConfirmed
  Pop $4
  StrCmp $4 "1" 0 desk2d_rec_fail
  Push "$INSTDIR\uninstall.exe.preupdate"
  Call Desk2DDeleteFileConfirmed
  Pop $4
  StrCmp $4 "1" 0 desk2d_rec_fail

desk2d_rec_clear_txn:
  ; Delete desk2d.txn and independently confirm absence (not STATUS_DELETE_PENDING); fail closed if stuck.
  Push "$INSTDIR\desk2d.txn"
  Call Desk2DDeleteFileConfirmed
  Pop $4
  StrCmp $4 "1" 0 desk2d_rec_fail

desk2d_rec_del_done:
  Delete "$INSTDIR\desk2d.txn.d2dtmp"
desk2d_rec_ok:
  StrCpy $0 "1"
  Goto desk2d_rec_done

desk2d_rec_free_fail:
  System::Free $2
  Goto desk2d_rec_fail
desk2d_rec_close_fail:
  System::Call 'kernel32::CloseHandle(p r1)'
desk2d_rec_fail:
  StrCpy $0 "0"
desk2d_rec_done:
  Call Desk2DReleasePinnedHandles
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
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
  ; Fail closed on ANY error other than ERROR_FILE_NOT_FOUND (2) (matches WiX guard).
  System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "Global\_MSIExecute") p .r0 ?e'
  Pop $1
  IntCmp $0 0 desk2d_wixchk_mtx1_err
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_wixchk_msi_active
desk2d_wixchk_mtx1_err:
  IntCmp $1 2 0 desk2d_wixchk_msi_active desk2d_wixchk_msi_active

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

  ; Check 2: Re-check Global\_MSIExecute after scanning Uninstall (fail closed on any error != 2).
  System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "Global\_MSIExecute") p .r0 ?e'
  Pop $1
  IntCmp $0 0 desk2d_wixchk_mtx2_err
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_wixchk_msi_active
desk2d_wixchk_mtx2_err:
  IntCmp $1 2 0 desk2d_wixchk_msi_active desk2d_wixchk_msi_active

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
;   3. Verifies $INSTDIR has zero reparse points and (when running as Admin) an admin-only
;      Owner + DACL across every ancestor directory including the volume root.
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

  ; Path-trust check BEFORE SetOutPath $INSTDIR can create or touch the folder:
  ; reject any reparse point along $INSTDIR, and when running as Admin require admin-only
  ; Owner + DACL on every directory component including the volume root.
  Push $INSTDIR
  Call Desk2DHasReparsePointInPath
  Pop $0
  StrCmp $0 "0" 0 desk2d_preguard_untrusted_dir

  Call Desk2DIsElevatedProcess
  Pop $0
  StrCmp $0 "2" desk2d_preguard_untrusted_dir
  UserInfo::GetAccountType
  Pop $1
  StrCmp $1 "" desk2d_preguard_untrusted_dir
  StrCmp $0 "1" desk2d_preguard_chk_elev
  StrCmp $1 "Admin" desk2d_preguard_chk_elev desk2d_preguard_ok
desk2d_preguard_chk_elev:
  Push $INSTDIR
  Call Desk2DIsTrustedElevatedDir
  Pop $0
  StrCmp $0 "1" desk2d_preguard_ok desk2d_preguard_untrusted_dir

desk2d_preguard_ok:
  Pop $1
  Pop $0
  Return

desk2d_preguard_untrusted_dir:
  Pop $1
  Pop $0
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: rejected untrusted or reparse target directory")'
  IfSilent desk2d_preguard_quit
  StrCmp $Desk2DIsPassive "1" desk2d_preguard_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D refused an automatic update into a directory that contains a symbolic link/junction or is writable by non-administrator accounts during an elevated update.$\r$\n$\r$\nPlease download and run the Desk2D installer manually."
  Goto desk2d_preguard_quit

desk2d_preguard_target_mismatch:
  Pop $1
  Pop $0
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: rejected target directory mismatch")'
  IfSilent desk2d_preguard_quit
  StrCmp $Desk2DIsPassive "1" desk2d_preguard_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "The target Desk2D installation folder does not match the running application.$\r$\n$\r$\nDesk2D was not updated. Please reopen Desk2D and install the latest version manually."
  Goto desk2d_preguard_quit

desk2d_preguard_msi_busy:
  Pop $1
  Pop $0
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: deferred because Windows Installer is active")'
  IfSilent desk2d_preguard_quit
  StrCmp $Desk2DIsPassive "1" desk2d_preguard_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Windows Installer session is currently running on this machine.$\r$\n$\r$\nDesk2D was not updated. Please wait for it to finish and try again."
  Goto desk2d_preguard_quit

desk2d_preguard_wix_found:
  Pop $1
  Pop $0
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: rejected due to installed Desk2D MSI")'
  IfSilent desk2d_preguard_quit
  StrCmp $Desk2DIsPassive "1" desk2d_preguard_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "A Desk2D MSI installation was detected on this machine.$\r$\n$\r$\nDesk2D was not updated. Please reopen Desk2D and install the latest version manually."
desk2d_preguard_quit:
  SetErrorLevel 1
  Quit
FunctionEnd

; Acquires cross-installer & cross-session mutual exclusion BEFORE Global\_MSIExecute:
;   - Admin (ZERO filesystem locks; eliminates Desk2D-specific standard-user lock squatting, while
;     Global\_MSIExecute remains Windows Installer's own shared mutex):
;       1. Admin-only Private Object Namespace (CreatePrivateNamespaceW bound to S-1-5-32-544,
;          process-owned, cannot be created or squatted by any standard user).
;       2. Prunes stale dead/recycled PIDs and writes volatile HKLM\Software\Desk2D_NsisActive\<PID>
;          (under the Admin namespace so at most one Admin mutates HKLM at a time).
;       3. Best-effort Global\Desk2D_NsisActive & Local\Desk2D_NsisActive mutexes (WiX compat;
;          never blocks Admin if a standard user squatted \BaseNamedObjects).
;       4. ONLY when operating in CurrentUser (HKCU) scope (NEVER to veto machine-scope AllUsers
;          operations!): scans HKCU\Software\Desk2D_NsisActive (skipping malformed/ERROR_MORE_DATA
;          entries so medium-integrity junk cannot DoS Admin).
;   - Non-admin:
;       1. %LOCALAPPDATA%\Temp\desk2d-user.lck FIRST (process-owned, serializes same-user
;          non-admins across ALL sessions so at most one mutates HKCU at a time).
;       2. Prunes stale dead/recycled PIDs and writes volatile HKCU\Software\Desk2D_NsisActive\<PID>.
;       3. Best-effort Local\Desk2D_NsisActive mutex (WiX compat).
;       4. Dekker scan of Admin-only HKLM\Software\Desk2D_NsisActive for any live elevated Admin.
; Stack out: "1" on success, "0" on contention/error. Preserves $0-$5.
Function Desk2DAcquireNsisMutex
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5

  UserInfo::GetAccountType
  Pop $1

  ; Step 1: Acquire primary process-owned exclusive lock BEFORE mutating volatile registry keys.
  ; Treat both "" (uninitialized NSIS Var) and "0" as unacquired.
  StrCmp $1 "Admin" desk2d_acq_admin_primary

  ; Non-admin primary lock: per-user Temp lock file
  StrCmp $Desk2DUserLockHandle "" desk2d_acq_user_do
  StrCmp $Desk2DUserLockHandle "0" desk2d_acq_user_do desk2d_acq_reg_write
desk2d_acq_user_do:
  Call Desk2DAcquireUserTempLock
  Pop $0
  StrCmp $0 "0" desk2d_acq_fail
  StrCpy $Desk2DUserLockHandle $0
  Goto desk2d_acq_reg_write

desk2d_acq_admin_primary:
  ; Admin primary lock: BUILTIN\Administrators-only Private Object Namespace
  StrCmp $Desk2DNsisAdminNs "" desk2d_acq_admin_do
  StrCmp $Desk2DNsisAdminNs "0" desk2d_acq_admin_do desk2d_acq_reg_write
desk2d_acq_admin_do:
  Call Desk2DAcquireAdminPrivateNs
  Pop $0
  StrCmp $0 "0" desk2d_acq_fail
  StrCpy $Desk2DNsisAdminNs $0

desk2d_acq_reg_write:
  ; Step 2: Prune stale dead/recycled PIDs in our own hive under the primary lock, then register our PID.
  StrCpy $3 "-2147483647" ; HKEY_CURRENT_USER
  StrCmp $1 "Admin" 0 desk2d_acq_prune_own
  StrCpy $3 "-2147483646" ; HKEY_LOCAL_MACHINE
desk2d_acq_prune_own:
  Push $3
  Call Desk2DPruneStaleNsisInRoot

  System::Call 'kernel32::GetCurrentProcessId() i .r2'
  System::Call 'kernel32::GetCurrentProcess() p .r4'
  System::Call 'kernel32::GetProcessTimes(p r4, *l .r0, *l .r5, *l .r5, *l .r5) i .r4'
  IntCmp $4 0 desk2d_acq_fail
  StrCmp $0 "" desk2d_acq_fail
  StrCpy $5 $0 ; $5 = 64-bit CreationTime FILETIME string

  System::Call 'advapi32::RegCreateKeyExW(p r3, w "Software\Desk2D_NsisActive", i 0, p 0, i 1, i 0x0102, p 0, *p .r4, p 0) i .r0'
  IntCmp $0 0 0 desk2d_acq_fail desk2d_acq_fail
  StrLen $0 $5
  IntOp $0 $0 + 1
  IntOp $0 $0 * 2
  System::Call 'advapi32::RegSetValueExW(p r4, w r2, i 0, i 1, w r5, i r0) i .r0'
  System::Call 'advapi32::RegCloseKey(p r4)'
  IntCmp $0 0 0 desk2d_acq_fail desk2d_acq_fail
  StrCpy $Desk2DNsisRegRoot $3
  StrCpy $Desk2DNsisRegPid $2

  ; Step 3: Best-effort WiX compatibility mutexes + Step 4: Scope-appropriate Dekker scan.
  StrCmp $1 "Admin" desk2d_acq_admin_post

  ; Non-admin: best-effort Local\Desk2D_NsisActive mutex (WiX compat) + scan Admin-only HKLM.
  StrCmp $Desk2DNsisLocalMutex "" desk2d_acq_na_local_do
  StrCmp $Desk2DNsisLocalMutex "0" desk2d_acq_na_local_do desk2d_acq_na_chk_hklm
desk2d_acq_na_local_do:
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\Desk2D_NsisActive") p .r0'
  StrCmp $0 "0" desk2d_acq_na_chk_hklm
  StrCmp $0 "-1" desk2d_acq_na_chk_hklm
  System::Call 'kernel32::WaitForSingleObject(p r0, i 0) i .r4'
  IntCmp $4 0 desk2d_acq_na_local_owned
  IntCmp $4 128 desk2d_acq_na_local_owned
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_acq_na_chk_hklm
desk2d_acq_na_local_owned:
  StrCpy $Desk2DNsisLocalMutex $0
desk2d_acq_na_chk_hklm:
  Push "-2147483646" ; HKLM
  Call Desk2DHasLiveNsisInRoot
  Pop $0
  StrCmp $0 "0" desk2d_acq_ok desk2d_acq_fail

desk2d_acq_admin_post:
  ; Admin: best-effort Global + Local mutexes (WiX compat, never blocks Admin on squat).
  StrCmp $Desk2DNsisGlobalMutex "" desk2d_acq_adm_global_do
  StrCmp $Desk2DNsisGlobalMutex "0" desk2d_acq_adm_global_do desk2d_acq_adm_try_local
desk2d_acq_adm_global_do:
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Global\Desk2D_NsisActive") p .r0'
  StrCmp $0 "0" desk2d_acq_adm_try_local
  StrCmp $0 "-1" desk2d_acq_adm_try_local
  System::Call 'kernel32::WaitForSingleObject(p r0, i 0) i .r4'
  IntCmp $4 0 desk2d_acq_adm_global_owned
  IntCmp $4 128 desk2d_acq_adm_global_owned
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_acq_adm_try_local
desk2d_acq_adm_global_owned:
  StrCpy $Desk2DNsisGlobalMutex $0
desk2d_acq_adm_try_local:
  StrCmp $Desk2DNsisLocalMutex "" desk2d_acq_adm_local_do
  StrCmp $Desk2DNsisLocalMutex "0" desk2d_acq_adm_local_do desk2d_acq_adm_chk_hkcu
desk2d_acq_adm_local_do:
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\Desk2D_NsisActive") p .r0'
  StrCmp $0 "0" desk2d_acq_adm_chk_hkcu
  StrCmp $0 "-1" desk2d_acq_adm_chk_hkcu
  System::Call 'kernel32::WaitForSingleObject(p r0, i 0) i .r4'
  IntCmp $4 0 desk2d_acq_adm_local_owned
  IntCmp $4 128 desk2d_acq_adm_local_owned
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_acq_adm_chk_hkcu
desk2d_acq_adm_local_owned:
  StrCpy $Desk2DNsisLocalMutex $0
desk2d_acq_adm_chk_hkcu:
  ; NEVER let user-writable HKCU veto a machine-scope (AllUsers/HKLM) operation!
  ; $Desk2DActiveHiveTag is set to "HKLM" or "HKCU" in NSIS_HOOK_PREINSTALL before calling us.
  ; Scan HKCU ONLY when this elevated install is targeting CurrentUser (HKCU).
  StrCmp $Desk2DActiveHiveTag "HKLM" desk2d_acq_ok
  Push "-2147483647" ; HKCU (malformed/ERROR_MORE_DATA entries skipped)
  Call Desk2DHasLiveNsisInRoot
  Pop $0
  StrCmp $0 "0" desk2d_acq_ok desk2d_acq_fail

desk2d_acq_fail:
  Call Desk2DReleaseNsisMutex
  StrCpy $0 "0"
  Goto desk2d_acq_done
desk2d_acq_ok:
  StrCpy $0 "1"
desk2d_acq_done:
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

Function Desk2DReleaseNsisMutex
  Push $0
  Push $1
  ; Delete volatile registry registration WHILE still holding the primary lock (Admin Private Namespace
  ; or Non-admin desk2d-user.lck) so no concurrent same-scope writer can race on the registry key.
  StrCmp $Desk2DNsisRegPid "" desk2d_rel_local_mtx
  StrCmp $Desk2DNsisRegRoot "" desk2d_rel_local_mtx
  StrCmp $Desk2DNsisRegRoot "0" desk2d_rel_local_mtx
  System::Call 'advapi32::RegOpenKeyExW(p $Desk2DNsisRegRoot, w "Software\Desk2D_NsisActive", i 0, i 0x0102, *p .r0) i .r1'
  IntCmp $1 0 0 desk2d_rel_clear_reg desk2d_rel_clear_reg
  System::Call 'advapi32::RegDeleteValueW(p r0, w "$Desk2DNsisRegPid")'
  System::Call 'advapi32::RegCloseKey(p r0)'
desk2d_rel_clear_reg:
  StrCpy $Desk2DNsisRegRoot 0
  StrCpy $Desk2DNsisRegPid ""
desk2d_rel_local_mtx:
  StrCmp $Desk2DNsisLocalMutex "" desk2d_rel_global_mtx
  StrCmp $Desk2DNsisLocalMutex "0" desk2d_rel_global_mtx
  StrCmp $Desk2DNsisLocalMutex "-1" desk2d_rel_global_mtx
  System::Call 'kernel32::ReleaseMutex(p $Desk2DNsisLocalMutex)'
  System::Call 'kernel32::CloseHandle(p $Desk2DNsisLocalMutex)'
  StrCpy $Desk2DNsisLocalMutex 0
desk2d_rel_global_mtx:
  StrCmp $Desk2DNsisGlobalMutex "" desk2d_rel_user_lck
  StrCmp $Desk2DNsisGlobalMutex "0" desk2d_rel_user_lck
  StrCmp $Desk2DNsisGlobalMutex "-1" desk2d_rel_user_lck
  System::Call 'kernel32::ReleaseMutex(p $Desk2DNsisGlobalMutex)'
  System::Call 'kernel32::CloseHandle(p $Desk2DNsisGlobalMutex)'
  StrCpy $Desk2DNsisGlobalMutex 0
desk2d_rel_user_lck:
  StrCmp $Desk2DUserLockHandle "" desk2d_rel_admin_pns
  StrCmp $Desk2DUserLockHandle "0" desk2d_rel_admin_pns
  StrCmp $Desk2DUserLockHandle "-1" desk2d_rel_admin_pns
  System::Call 'kernel32::CloseHandle(p $Desk2DUserLockHandle)'
  StrCpy $Desk2DUserLockHandle 0
desk2d_rel_admin_pns:
  StrCmp $Desk2DNsisAdminNs "" desk2d_rel_mtx_done
  StrCmp $Desk2DNsisAdminNs "0" desk2d_rel_mtx_done
  StrCmp $Desk2DNsisAdminNs "-1" desk2d_rel_mtx_done
  System::Call 'kernel32::ClosePrivateNamespace(p $Desk2DNsisAdminNs, i 1)'
  StrCpy $Desk2DNsisAdminNs 0
desk2d_rel_mtx_done:
  Pop $1
  Pop $0
FunctionEnd

; Release-only helper for preflight rejections BEFORE this installer has staged or swapped
; any files in $INSTDIR: strict LIFO release ($INSTDIR\desk2d.lck first, then scope locks).
Function Desk2DReleaseUpdateLockOnly
  IntCmp $Desk2DUpdateLockHandle 0 desk2d_relonly_scope
  IntCmp $Desk2DUpdateLockHandle -1 desk2d_relonly_scope
  System::Call 'kernel32::CloseHandle(p $Desk2DUpdateLockHandle)'
  StrCpy $Desk2DUpdateLockHandle 0
desk2d_relonly_scope:
  Call Desk2DReleaseNsisMutex
FunctionEnd

; Idempotent synchronous rollback + DisplayVersion restore + lock release helper.
; Because desk2d.txn already persists "PENDING|<HKLM|HKCU>|<53-char-FileID>|<prevDisplayVersion>"
; before any live binary is modified (and COMMITTED is only written after POSTINSTALL verification
; succeeds), no fragile journal rewrite is required on rollback:
; 1. Restores desk2d.exe.preupdate FIRST (or deletes the redundant backup copy if desk2d.exe was
;    never swapped and is still present on disk).
; 2. Restores uninstall.exe.preupdate SECOND (only if desk2d.exe is not stuck on the new build).
; 3. Restores DisplayVersion BEFORE removing desk2d.txn.
; 4. Confirms BOTH .preupdate backups are absent and deletes desk2d.txn (via Desk2DDeleteFileConfirmed)
;    ONLY for /UPDATE runs AND ONLY when BOTH live binaries AND DisplayVersion converged cleanly;
;    releases desk2d.lck + mutexes/volatile reg BEFORE dialogs.
Function Desk2DRollbackAndReleaseLock
  ; Always release any pinned read handles FIRST so rollback MoveFileExW never hits a self-held pin.
  Call Desk2DReleasePinnedHandles
  ; Never touch staging/backup files if this installer does not currently own the directory lock.
  IntCmp $Desk2DUpdateLockHandle 0 desk2d_rollback_done
  IntCmp $Desk2DUpdateLockHandle -1 desk2d_rollback_done

  StrCpy $Desk2DRestoreSucceeded ""
  StrCpy $Desk2DRollbackMsgKind ""
  StrCpy $Desk2DVerRestoreFailed ""

  StrCmp $Desk2DIsUpdateRun "1" 0 desk2d_rollback_cleanup_staging

desk2d_rollback_check_exe:
  ; 1. Restore desk2d.exe.preupdate FIRST during /UPDATE runs if swapped or missing.
  IfFileExists "$INSTDIR\desk2d.exe.preupdate" 0 desk2d_rollback_check_uninst
  StrCmp $Desk2DPreupdateSwapped "1" desk2d_rollback_do_restore
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_rollback_do_restore
  ; desk2d.exe was never swapped and is still present: remove redundant pre-swap backup via confirmed delete.
  Push $0
  Push "$INSTDIR\desk2d.exe.preupdate"
  Call Desk2DDeleteFileConfirmed
  Pop $0
  Pop $0
  Goto desk2d_rollback_check_uninst

desk2d_rollback_do_restore:
  Push $0
  Push $1
  StrCpy $0 0
desk2d_rollback_retry:
  Push "$INSTDIR\desk2d.exe"
  Call Desk2DClearReadOnlySafe
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\desk2d.exe.preupdate", w "$INSTDIR\desk2d.exe", i 9) i .r1'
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

desk2d_rollback_check_uninst:
  ; 2. Restore uninstall.exe.preupdate SECOND during /UPDATE runs — ONLY if desk2d.exe is NOT
  ;    still stuck on the new build (if desk2d.exe restore failed, keep uninstall.exe paired with
  ;    desk2d.exe and preserve desk2d.txn + both .preupdate backups for next retry).
  StrCmp $Desk2DPreupdateSwapped "1" desk2d_rollback_cleanup_staging
  IfFileExists "$INSTDIR\uninstall.exe.preupdate" 0 desk2d_rollback_cleanup_staging
  StrCmp $Desk2DUninstSwapped "1" desk2d_rollback_do_uninst
  IfFileExists "$INSTDIR\uninstall.exe" 0 desk2d_rollback_do_uninst
  ; uninstall.exe was never swapped and is still present: remove redundant pre-swap backup via confirmed delete.
  Push $0
  Push "$INSTDIR\uninstall.exe.preupdate"
  Call Desk2DDeleteFileConfirmed
  Pop $0
  Pop $0
  Goto desk2d_rollback_cleanup_staging

desk2d_rollback_do_uninst:
  Push $0
  Push $1
  StrCpy $0 0
desk2d_rollback_uninst_retry:
  Push "$INSTDIR\uninstall.exe"
  Call Desk2DClearReadOnlySafe
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\uninstall.exe.preupdate", w "$INSTDIR\uninstall.exe", i 9) i .r1'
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

desk2d_rollback_cleanup_staging:
  ; Clean up transient staging files (desk2d.txn is deleted ONLY AFTER DisplayVersion check below!).
  Delete "$INSTDIR\desk2d.txn.d2dtmp"
  Delete "$INSTDIR\desk2d.exe.preupdate.d2dtmp"
  Delete "$INSTDIR\uninstall.exe.preupdate.d2dtmp"
  Delete "$INSTDIR\desk2d.exe.d2dtmp"
  Delete "$INSTDIR\uninstall.exe.d2dtmp"
  Delete "$INSTDIR\uninstall.exe.new"
  ; Only delete desk2d.exe.new if desk2d.exe or desk2d.exe.preupdate exists.
  IfFileExists "$INSTDIR\desk2d.exe" desk2d_rollback_del_new
  IfFileExists "$INSTDIR\desk2d.exe.preupdate" desk2d_rollback_del_new desk2d_rollback_check_outcome
desk2d_rollback_del_new:
  Delete "$INSTDIR\desk2d.exe.new"

desk2d_rollback_check_outcome:
  ; Capture outcome flags under the lock; show any modal dialog ONLY AFTER DisplayVersion
  ; restoration, conditional WAL cleanup, and lock release complete.
  StrCmp $Desk2DPreupdateSwapped "1" desk2d_rollback_mark_failed
  StrCmp $Desk2DUninstSwapped "1" desk2d_rollback_mark_failed
  StrCmp $Desk2DIsUpdateRun "1" 0 desk2d_rollback_check_missing_flag
  Push $0
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\desk2d.exe") i .r0'
  IntCmp $0 -1 desk2d_rollback_chk_main_pre
  IntOp $0 $0 & 0x0410
  IntCmp $0 0 desk2d_rollback_chk_uninst_live desk2d_rollback_chk_main_pre desk2d_rollback_chk_main_pre
desk2d_rollback_chk_main_pre:
  Pop $0
  IfFileExists "$INSTDIR\desk2d.exe.preupdate" desk2d_rollback_mark_failed desk2d_rollback_chk_uninst_entry
desk2d_rollback_chk_uninst_live:
  Pop $0
desk2d_rollback_chk_uninst_entry:
  Push $0
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\uninstall.exe") i .r0'
  IntCmp $0 -1 desk2d_rollback_chk_uninst_pre
  IntOp $0 $0 & 0x0410
  IntCmp $0 0 desk2d_rollback_chk_uninst_ok desk2d_rollback_chk_uninst_pre desk2d_rollback_chk_uninst_pre
desk2d_rollback_chk_uninst_pre:
  Pop $0
  IfFileExists "$INSTDIR\uninstall.exe.preupdate" desk2d_rollback_mark_failed desk2d_rollback_check_missing_flag
desk2d_rollback_chk_uninst_ok:
  Pop $0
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
  ; 3. Restore prior DisplayVersion while STILL holding the lock, ONLY if we pre-updated it and
  ;    desk2d.exe is back on the old build.
  StrCmp $Desk2DDisplayVersionUpdated "1" 0 desk2d_rollback_maybe_del_txn
  StrCmp $Desk2DPreupdateSwapped "1" desk2d_rollback_maybe_del_txn
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_rollback_maybe_del_txn
  ClearErrors
  StrCmp $Desk2DPrevDisplayVersion "" desk2d_rollback_del_ver
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\Desk2D" "DisplayVersion" "$Desk2DPrevDisplayVersion"
  Goto desk2d_rollback_ver_check
desk2d_rollback_del_ver:
  DeleteRegValue SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\Desk2D" "DisplayVersion"
desk2d_rollback_ver_check:
  IfErrors desk2d_rollback_mark_ver_err
  Push $0
  Call Desk2DFlushUninstallKey
  Pop $0
  StrCmp $0 "1" desk2d_rollback_ver_flushed
  Pop $0
  Goto desk2d_rollback_mark_ver_err
desk2d_rollback_ver_flushed:
  Pop $0
  StrCpy $Desk2DDisplayVersionUpdated ""
  Goto desk2d_rollback_maybe_del_txn

desk2d_rollback_mark_ver_err:
  StrCpy $Desk2DVerRestoreFailed "1"

desk2d_rollback_maybe_del_txn:
  ; 4. Confirm BOTH .preupdate backups are absent AND delete desk2d.txn (via Desk2DDeleteFileConfirmed)
  ;    ONLY for /UPDATE runs when BOTH binaries AND DisplayVersion fully converged.
  StrCmp $Desk2DIsUpdateRun "1" 0 desk2d_rollback_release_lock
  StrCmp $Desk2DPreupdateSwapped "1" desk2d_rollback_release_lock
  StrCmp $Desk2DUninstSwapped "1" desk2d_rollback_release_lock
  StrCmp $Desk2DDisplayVersionUpdated "1" desk2d_rollback_release_lock
  StrCmp $Desk2DVerRestoreFailed "1" desk2d_rollback_release_lock
  StrCmp $Desk2DRollbackMsgKind "failed" desk2d_rollback_release_lock
  Push $0
  Push "$INSTDIR\desk2d.exe.preupdate"
  Call Desk2DDeleteFileConfirmed
  Pop $0
  StrCmp $0 "1" 0 desk2d_rollback_del_txn_pop
  Push "$INSTDIR\uninstall.exe.preupdate"
  Call Desk2DDeleteFileConfirmed
  Pop $0
  StrCmp $0 "1" 0 desk2d_rollback_del_txn_pop
  Push "$INSTDIR\desk2d.txn"
  Call Desk2DDeleteFileConfirmed
  Pop $0
desk2d_rollback_del_txn_pop:
  Pop $0

desk2d_rollback_release_lock:
  ; Strict LIFO release: close $INSTDIR\desk2d.lck before releasing scope locks/namespace.
  System::Call 'kernel32::CloseHandle(p $Desk2DUpdateLockHandle)'
  StrCpy $Desk2DUpdateLockHandle 0
  Call Desk2DReleaseNsisMutex

  ; Now that executable rollback, uninstaller rollback, DisplayVersion restoration, and lock
  ; release have all finished, display any captured recovery guidance to the user.
  IfSilent desk2d_rollback_done
  StrCmp $Desk2DIsPassive "1" 0 desk2d_rollback_interactive
  StrCmp $Desk2DRollbackMsgKind "" 0 desk2d_rollback_passive_log
  StrCmp $Desk2DVerRestoreFailed "1" desk2d_rollback_passive_log desk2d_rollback_done
desk2d_rollback_passive_log:
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D rollback ($Desk2DRollbackMsgKind, verRestoreFailed=$Desk2DVerRestoreFailed)")'
  Goto desk2d_rollback_done
desk2d_rollback_interactive:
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

; Runs immediately when MUI_PAGE_INSTFILES completes (before PWP_COMPLETED / Close button),
; ensuring any section abort (including Section WebView2 or native File extraction errors) triggers
; immediate rollback, lock release, and non-blocking nonzero exit under /P passive mode.
Function Desk2DOnInstFilesLeave
  IfAbort 0 desk2d_instfiles_leave_done
  Call Desk2DRollbackAndReleaseLock
  StrCmp $Desk2DIsPassive "1" 0 desk2d_instfiles_leave_done
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D passive install: section aborted, exiting with code 2")'
  SetErrorLevel 2
  Quit
desk2d_instfiles_leave_done:
FunctionEnd

; Safety net for /S silent mode or any callback exit after Section Install aborts.
Function .onInstFailed
  Call Desk2DRollbackAndReleaseLock
FunctionEnd

; Idempotent uninstaller lock + mutex + volatile registry release helper (strict LIFO order:
; $INSTDIR\desk2d.lck first, then volatile PID, WiX mutexes, and primary scope lock last).
Function un.Desk2DReleaseUninstLock
  Push $0
  Push $1
  IntCmp $Desk2DUninstLockHandle 0 desk2d_un_rel_reg
  IntCmp $Desk2DUninstLockHandle -1 desk2d_un_rel_reg
  System::Call 'kernel32::CloseHandle(p $Desk2DUninstLockHandle)'
  StrCpy $Desk2DUninstLockHandle 0
desk2d_un_rel_reg:
  StrCmp $Desk2DUninstRegPid "" desk2d_un_rel_local_mtx
  StrCmp $Desk2DUninstRegRoot "" desk2d_un_rel_local_mtx
  StrCmp $Desk2DUninstRegRoot "0" desk2d_un_rel_local_mtx
  System::Call 'advapi32::RegOpenKeyExW(p $Desk2DUninstRegRoot, w "Software\Desk2D_NsisActive", i 0, i 0x0102, *p .r0) i .r1'
  IntCmp $1 0 0 desk2d_un_rel_clear_reg desk2d_un_rel_clear_reg
  System::Call 'advapi32::RegDeleteValueW(p r0, w "$Desk2DUninstRegPid")'
  System::Call 'advapi32::RegCloseKey(p r0)'
desk2d_un_rel_clear_reg:
  StrCpy $Desk2DUninstRegRoot 0
  StrCpy $Desk2DUninstRegPid ""
desk2d_un_rel_local_mtx:
  StrCmp $Desk2DUninstLocalMutex "" desk2d_un_rel_global_mtx
  StrCmp $Desk2DUninstLocalMutex "0" desk2d_un_rel_global_mtx
  StrCmp $Desk2DUninstLocalMutex "-1" desk2d_un_rel_global_mtx
  System::Call 'kernel32::ReleaseMutex(p $Desk2DUninstLocalMutex)'
  System::Call 'kernel32::CloseHandle(p $Desk2DUninstLocalMutex)'
  StrCpy $Desk2DUninstLocalMutex 0
desk2d_un_rel_global_mtx:
  StrCmp $Desk2DUninstGlobalMutex "" desk2d_un_rel_user_lck
  StrCmp $Desk2DUninstGlobalMutex "0" desk2d_un_rel_user_lck
  StrCmp $Desk2DUninstGlobalMutex "-1" desk2d_un_rel_user_lck
  System::Call 'kernel32::ReleaseMutex(p $Desk2DUninstGlobalMutex)'
  System::Call 'kernel32::CloseHandle(p $Desk2DUninstGlobalMutex)'
  StrCpy $Desk2DUninstGlobalMutex 0
desk2d_un_rel_user_lck:
  StrCmp $Desk2DUninstUserLockHandle "" desk2d_un_rel_admin_pns
  StrCmp $Desk2DUninstUserLockHandle "0" desk2d_un_rel_admin_pns
  StrCmp $Desk2DUninstUserLockHandle "-1" desk2d_un_rel_admin_pns
  System::Call 'kernel32::CloseHandle(p $Desk2DUninstUserLockHandle)'
  StrCpy $Desk2DUninstUserLockHandle 0
desk2d_un_rel_admin_pns:
  StrCmp $Desk2DUninstAdminNs "" desk2d_un_releaselock_done
  StrCmp $Desk2DUninstAdminNs "0" desk2d_un_releaselock_done
  StrCmp $Desk2DUninstAdminNs "-1" desk2d_un_releaselock_done
  System::Call 'kernel32::ClosePrivateNamespace(p $Desk2DUninstAdminNs, i 1)'
  StrCpy $Desk2DUninstAdminNs 0
desk2d_un_releaselock_done:
  Pop $1
  Pop $0
FunctionEnd

Function un.Desk2DOnUninstFilesLeave
  IfAbort 0 desk2d_uninstfiles_leave_done
  Call un.Desk2DReleaseUninstLock
  StrCmp $Desk2DUninstIsPassive "1" 0 desk2d_uninstfiles_leave_done
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D passive uninstall: section aborted, exiting with code 2")'
  SetErrorLevel 2
  Quit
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
  ;    cleanly via OPEN_ALWAYS on the next run and deleted on close/uninstall).
  ; 1. During /UPDATE: re-validate under the lock that /DESK2D_TARGET, MANUPRODUCTKEY, and
  ;    Uninstall\Desk2D\InstallLocation all still match $INSTDIR (preflight rejections call
  ;    Desk2DReleaseUpdateLockOnly so existing files are never touched).
  ; 2. Under the lock, enforce exact Rust semver::Version validation via
  ;    SemverCompare $0 "__INVALID__" == "1" followed by SemverCompare "${VERSION}" $0 in {"0","1"}
  ;    (failing closed on read errors, empty values, leading-zero or malformed SemVer strings).
  ; 3. During /UPDATE: self-heal if a prior crash left .preupdate without desk2d.exe, require an
  ;    existing desk2d.exe in $INSTDIR, and poll up to ~3s (12 attempts, 250ms apart) to confirm
  ;    no Desk2D window holds desk2d.exe locked.
  !if "${INSTALLMODE}" == "perMachine"
    StrCpy $Desk2DActiveRegRoot "-2147483646" ; HKEY_LOCAL_MACHINE
    StrCpy $Desk2DActiveHiveTag "HKLM"
  !else if "${INSTALLMODE}" == "both"
    StrCpy $Desk2DActiveRegRoot "-2147483647" ; HKEY_CURRENT_USER
    StrCpy $Desk2DActiveHiveTag "HKCU"
    StrCmp $MultiUser.InstallMode "AllUsers" 0 +3
      StrCpy $Desk2DActiveRegRoot "-2147483646" ; HKEY_LOCAL_MACHINE
      StrCpy $Desk2DActiveHiveTag "HKLM"
  !else
    StrCpy $Desk2DActiveRegRoot "-2147483647" ; HKEY_CURRENT_USER
    StrCpy $Desk2DActiveHiveTag "HKCU"
  !endif
  !if "${ARCH}" == "x86"
    ; KEY_QUERY_VALUE (0x0001) | KEY_SET_VALUE (0x0002) | KEY_WOW64_32KEY (0x0200)
    StrCpy $Desk2DActiveRegSam 0x0203
  !else
    ; KEY_QUERY_VALUE (0x0001) | KEY_SET_VALUE (0x0002) | KEY_WOW64_64KEY (0x0100)
    StrCpy $Desk2DActiveRegSam 0x0103
  !endif
  StrCpy $Desk2DCommittedFileId ""
  StrCpy $Desk2DRepairMode ""
  StrCpy $Desk2DPinMainHandle "0"
  StrCpy $Desk2DPinUninstHandle "0"
  StrCpy $Desk2DIsUpdateRun ""
  StrCmp $UpdateMode 1 0 +2
    StrCpy $Desk2DIsUpdateRun "1"
  StrCpy $Desk2DPreupdateSwapped ""
  StrCpy $Desk2DUninstSwapped ""
  StrCpy $Desk2DUpdateLockHandle 0
  StrCpy $Desk2DUserLockHandle 0
  StrCpy $Desk2DNsisAdminNs 0
  StrCpy $Desk2DNsisGlobalMutex 0
  StrCpy $Desk2DNsisLocalMutex 0
  StrCpy $Desk2DNsisRegRoot 0
  StrCpy $Desk2DNsisRegPid ""
  StrCpy $Desk2DPrevDisplayVersion ""
  StrCpy $Desk2DDisplayVersionUpdated ""
  StrCpy $Desk2DMissingExeAbort ""
  StrCpy $Desk2DRestoreSucceeded ""
  StrCpy $Desk2DRollbackMsgKind ""
  StrCpy $Desk2DVerRestoreFailed ""

  Push $0
  Push $1
  Push $2

  ; Before touching or locking $INSTDIR:
  ; During /UPDATE, reject any reparse point along $INSTDIR, and when running as Admin
  ; verify every directory component along $INSTDIR (including the volume root) has an admin-only
  ; Owner and DACL so a less-privileged account can never redirect or tamper with staged files.
  StrCmp $UpdateMode 1 0 desk2d_preinstall_acquire_lock
  Push $INSTDIR
  Call Desk2DHasReparsePointInPath
  Pop $0
  StrCmp $0 "0" 0 desk2d_preinstall_untrusted_dir

  Call Desk2DIsElevatedProcess
  Pop $0
  StrCmp $0 "2" desk2d_preinstall_untrusted_dir
  UserInfo::GetAccountType
  Pop $1
  StrCmp $1 "" desk2d_preinstall_untrusted_dir
  StrCmp $0 "1" desk2d_preinstall_chk_elev
  StrCmp $1 "Admin" desk2d_preinstall_chk_elev desk2d_preinstall_acquire_lock
desk2d_preinstall_chk_elev:
  Push $INSTDIR
  Call Desk2DIsTrustedElevatedDir
  Pop $0
  StrCmp $0 "1" desk2d_preinstall_acquire_lock desk2d_preinstall_untrusted_dir

desk2d_preinstall_acquire_lock:
  ; Acquire cross-installer scope/event/mutex locks FIRST (matching NSIS_HOOK_PREUNINSTALL order),
  ; then $INSTDIR\desk2d.lck SECOND, then verify no WiX/MSI conflict.
  Call Desk2DAcquireNsisMutex
  Pop $0
  StrCmp $0 "1" 0 desk2d_preinstall_mutex_err

  ; Acquire exclusive cross-session directory lock for EVERY install mode:
  ; GENERIC_WRITE (0x40000000), dwShareMode=0 (exclusive), OPEN_ALWAYS (4, compliant with
  ; FILE_FLAG_OPEN_REPARSE_POINT and matching Rust OpenOptions::create(true)),
  ; FILE_ATTRIBUTE_HIDDEN (0x2) | FILE_FLAG_OPEN_REPARSE_POINT (0x00200000) |
  ; FILE_FLAG_DELETE_ON_CLOSE (0x04000000) = 0x04200002
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.lck", i 0x40000000, i 0, p 0, i 4, i 0x04200002, p 0) p .r0 ?e'
  Pop $2
  IntCmp $0 -1 desk2d_preinstall_lockfile_err
  IntCmp $0 0 desk2d_preinstall_lockfile_err
  StrCpy $Desk2DUpdateLockHandle $0

  ; Bidirectional mutual exclusion with WiX MSI for ALL install modes (manual AND /UPDATE):
  ; AFTER acquiring desk2d.lck and Desk2D_NsisActive mutexes, verify no Desk2D MSI is installed
  ; and Global\_MSIExecute is not held.
  Call Desk2DHasWixOrMsiConflict
  Pop $0
  StrCmp $0 "1" desk2d_preinstall_wix_conflict
  StrCmp $0 "2" desk2d_preinstall_msi_busy

  ; Cross-directory WAL binding guard (for manual / non-/UPDATE runs, including /S /D=...):
  ; 1. If PageReinstall/PageLeaveReinstall bound repair to $Desk2DRepairTargetDir, confirm $INSTDIR
  ;    still matches it under lock (never let an alternate folder silently orphan a WAL!).
  ; 2. If SHCTX InstallLocation or MANUPRODUCTKEY already holds an unresolved desk2d.txn on a local
  ;    drive in a DIFFERENT directory than $INSTDIR, fail closed BEFORE overwriting InstallLocation!
  StrCmp $UpdateMode 1 desk2d_preinstall_reconcile_txn
  Push $INSTDIR
  Call Desk2DNormalizeDir
  Pop $2
  StrCmp $Desk2DRepairTargetDir "" desk2d_preinstall_chk_reg_wal
  StrCmpS $2 $Desk2DRepairTargetDir desk2d_preinstall_chk_reg_wal desk2d_preinstall_other_dir_txn_err

desk2d_preinstall_chk_reg_wal:
  ClearErrors
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "InstallLocation"
  IfErrors desk2d_preinstall_chk_manu_wal
  Push $0
  Call Desk2DHasTxnInDir
  Pop $1
  StrCmp $1 "1" 0 desk2d_preinstall_chk_manu_wal
  Push $0
  Call Desk2DNormalizeDir
  Pop $0
  Push $0
  Push $2
  Call Desk2DIsSameInstallDir
  Pop $1
  StrCmp $1 "1" desk2d_preinstall_chk_manu_wal desk2d_preinstall_other_dir_txn_err

desk2d_preinstall_chk_manu_wal:
  ClearErrors
  ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" ""
  IfErrors desk2d_preinstall_reconcile_txn
  Push $0
  Call Desk2DHasTxnInDir
  Pop $1
  StrCmp $1 "1" 0 desk2d_preinstall_reconcile_txn
  Push $0
  Call Desk2DNormalizeDir
  Pop $0
  Push $0
  Push $2
  Call Desk2DIsSameInstallDir
  Pop $1
  StrCmp $1 "1" desk2d_preinstall_reconcile_txn desk2d_preinstall_other_dir_txn_err

desk2d_preinstall_reconcile_txn:
  ; Reconcile any leftover WAL transaction (desk2d.txn) from an earlier interrupted /UPDATE
  ; under desk2d.lck BEFORE staging or backing up any new files.
  Call Desk2DReconcilePriorTxn
  Pop $0
  StrCmp $0 "1" desk2d_preinstall_txn_ok
  ; On /UPDATE runs, NEVER proceed past an unreconciled WAL (fail closed, preserving all backups & WAL).
  StrCmp $UpdateMode 1 desk2d_preinstall_txn_err
  ; On manual (non-/UPDATE) setup runs, verify desk2d.txn is a regular file (neither reparse point
  ; nor directory) and arm $Desk2DRepairMode = "1". We defer writing "REPAIR|<HKLM|HKCU>" until
  ; Desk2DEnterRepairTxnIfNeeded (AFTER non-update version checks and CheckIfAppIsRunning succeed)
  ; so cancelling or declining a downgrade never clobbers a self-healable PENDING/COMMITTED WAL!
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\desk2d.txn") i .r0'
  IntCmp $0 -1 desk2d_preinstall_txn_err
  IntOp $0 $0 & 0x0410
  IntCmp $0 0 0 desk2d_preinstall_txn_err desk2d_preinstall_txn_err
  StrCpy $Desk2DRepairMode "1"
desk2d_preinstall_txn_ok:

  ; Under /UPDATE, re-validate under the lock:
  ;   /DESK2D_TARGET, MANUPRODUCTKEY, and Uninstall\Desk2D\InstallLocation all still match $INSTDIR.
  StrCmp $UpdateMode 1 0 desk2d_preinstall_non_update_ver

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
  ; Under lock (AFTER Desk2DReconcilePriorTxn so we inspect the reconciled DisplayVersion)
  ; for EVERY non-/UPDATE install (ordinary GUI reinstall, GUI repair, /P, and /S):
  ; - When ALLOWDOWNGRADES == false: reject any reconciled DisplayVersion newer than ${VERSION}
  ;   (and fail closed if UninstallString exists without a valid SemVer DisplayVersion).
  ; - When ALLOWDOWNGRADES == true: for interactive GUI AND /P passive runs (only /S silent skips
  ;   interactive confirmation), require an exact match against $Desk2DApprovedDowngradeVer
  ;   whenever reconciled DisplayVersion is newer than ${VERSION}, non-SemVer, OR missing/unreadable
  ;   (empty or wrong-type such as REG_DWORD) on an existing registered installation.
  !if "${ALLOWDOWNGRADES}" == "false"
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
    ; Under ALLOWDOWNGRADES == true, enforce exact interactive confirmation for BOTH interactive
    ; GUI AND /P passive runs (passive runs never set $Desk2DApprovedDowngradeVer, so manual /P
    ; can never overwrite a newer, unrecognized, empty, or wrong-type existing registration).
    IfSilent desk2d_preinstall_pop_done
    ClearErrors
    ReadRegStr $1 SHCTX "${UNINSTKEY}" "UninstallString"
    ClearErrors
    ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayVersion"
    IfErrors desk2d_preinstall_else_ver_missing
    StrCmp $0 "" desk2d_preinstall_else_ver_missing
    nsis_tauri_utils::SemverCompare $0 "__INVALID__"
    Pop $2
    StrCmp $2 "1" 0 desk2d_preinstall_chk_approved_ver
    nsis_tauri_utils::SemverCompare "${VERSION}" $0
    Pop $1
    StrCmp $1 "-1" 0 desk2d_preinstall_pop_done
  desk2d_preinstall_chk_approved_ver:
    StrCmpS $0 $Desk2DApprovedDowngradeVer desk2d_preinstall_pop_done
    Call Desk2DReleaseUpdateLockOnly
    System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: rejected newer/unrecognized existing version ($0)")'
    StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
    MessageBox MB_OK|MB_ICONEXCLAMATION /SD IDOK \
      "A newer or unrecognized version of ${PRODUCTNAME} ($0) is now registered in this install scope.$\r$\n$\r$\nSetup was cancelled so the existing installation is not overwritten without confirmation. Please re-run Setup interactively if you intend to replace it."
    Goto desk2d_preinstall_abort_pop

  desk2d_preinstall_else_ver_missing:
    ; Distinguish a fresh install (no UninstallString) from an existing registration with an
    ; empty or wrong-type (e.g. REG_DWORD) DisplayVersion!
    StrCmp $1 "" desk2d_preinstall_pop_done
    StrCmpS "__EMPTY__" $Desk2DApprovedDowngradeVer desk2d_preinstall_pop_done
    Call Desk2DReleaseUpdateLockOnly
    System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: rejected existing registration with unreadable version")'
    StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
    MessageBox MB_OK|MB_ICONEXCLAMATION /SD IDOK \
      "An existing ${PRODUCTNAME} installation is registered without a readable version.$\r$\n$\r$\nSetup was cancelled so it is not overwritten without confirmation. Please re-run Setup interactively if you intend to replace it."
    Goto desk2d_preinstall_abort_pop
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

desk2d_preinstall_mutex_err:
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: cross-installer mutex busy or unavailable")'
  IfSilent desk2d_preinstall_abort_pop
  StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D installer, updater, or uninstaller is already running (or the cross-installer synchronization lock could not be acquired).$\r$\n$\r$\nThe operation was cancelled safely without modifying your installation. Please wait for it to finish and try again."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_other_dir_txn_err:
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: pending desk2d.txn in previous install directory")'
  IfSilent desk2d_preinstall_abort_pop
  StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "An earlier interrupted Desk2D update transaction (desk2d.txn) is pending in — or could not be verified in — the previously registered installation folder.$\r$\n$\r$\nPlease run the Desk2D setup installer into that original installation folder to complete repair before moving Desk2D to a different folder."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_txn_err:
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: could not reconcile desk2d.txn")'
  IfSilent desk2d_preinstall_abort_pop
  StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
  StrCmp $UpdateMode 1 0 desk2d_preinstall_txn_err_manual
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not reconcile an earlier interrupted update transaction in the installation folder.$\r$\n$\r$\nPlease close all Desk2D windows and run the full Desk2D setup installer manually to repair your installation (do not delete recovery files manually)."
  Goto desk2d_preinstall_abort_pop
desk2d_preinstall_txn_err_manual:
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not access or update the recovery transaction state in the installation folder (the file may be locked, a link/folder, or lack permissions).$\r$\n$\r$\nPlease close all Desk2D windows, restart Windows if needed, or uninstall Desk2D via Windows Settings -> Apps before reinstalling."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_untrusted_dir:
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: rejected untrusted or reparse target directory in PREINSTALL")'
  IfSilent desk2d_preinstall_abort_pop
  StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D refused an automatic update into a directory that contains a symbolic link/junction or is writable by non-administrator accounts during an elevated update.$\r$\n$\r$\nPlease download and run the Desk2D installer manually."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_passive_quit:
  Pop $2
  Pop $1
  Pop $0
  SetErrorLevel 1
  Quit

desk2d_preinstall_wix_conflict:
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: rejected due to installed Desk2D MSI")'
  IfSilent desk2d_preinstall_abort_pop
  StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "A Desk2D MSI installation was detected on this machine.$\r$\n$\r$\nPlease uninstall the Desk2D MSI edition before installing or updating the Desk2D Setup (.exe) edition."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_msi_busy:
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: deferred because Windows Installer is active")'
  IfSilent desk2d_preinstall_abort_pop
  StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Windows Installer session is currently running on this machine.$\r$\n$\r$\nDesk2D was not updated. Please wait for it to finish and try again."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_missing_exe:
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: missing existing executable in target folder")'
  IfSilent desk2d_preinstall_abort_pop
  StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "No existing Desk2D installation was found in the target folder for this in-app update.$\r$\n$\r$\nDesk2D was not updated. Please download and run the installer directly."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_target_mismatch:
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: target folder or registration changed before update")'
  IfSilent desk2d_preinstall_abort_pop
  StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "The Desk2D installation folder or Windows registration changed before this update began.$\r$\n$\r$\nDesk2D was not updated. Please reopen Desk2D and install the latest version manually."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_ver_read_err:
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: could not verify installed version in registry")'
  IfSilent desk2d_preinstall_abort_pop
  StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not verify a valid installed version in the Windows registry.$\r$\n$\r$\nDesk2D was not updated. Please download and run the installer manually."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_has_exe:
  StrCpy $1 0
  StrCpy $2 0
desk2d_preinstall_wait_loop:
  ; GENERIC_WRITE (0x40000000), dwShareMode=0 (exclusive), OPEN_EXISTING (3),
  ; FILE_FLAG_OPEN_REPARSE_POINT (0x00200000); ?e pushes GetLastError()
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.exe", i 0x40000000, i 0, p 0, i 3, i 0x00200000, p 0) p .r0 ?e'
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
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: folder lock busy")'
  IfSilent desk2d_preinstall_abort_pop
  StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D installer or updater is already running.$\r$\n$\r$\nPlease wait for it to finish before retrying."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_downgrade_abort:
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: rejected downgrade ($0 -> ${VERSION})")'
  IfSilent desk2d_preinstall_abort_pop
  StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "A newer version of Desk2D ($0) is already installed.$\r$\n$\r$\nThis older update (${VERSION}) was cancelled safely."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_abort:
  IntCmp $2 5 desk2d_preinstall_access_denied
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: desk2d.exe remained locked by a running window")'
  IfSilent desk2d_preinstall_abort_pop
  StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D window or user session is still running.$\r$\n$\r$\nThe update was cancelled safely so no open CAD drawing is force-closed. Please close all other Desk2D windows and try again."
  Goto desk2d_preinstall_abort_pop

desk2d_preinstall_access_denied:
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: access denied locking installation folder")'
  IfSilent desk2d_preinstall_abort_pop
  StrCmp $PassiveMode 1 desk2d_preinstall_passive_quit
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

; Under /P (passive mode), never call Abort inside Section Install (which leaves MUI_PAGE_INSTFILES
; open waiting for a user click because MUI_FINISHPAGE_NOAUTOCLOSE is enabled): emit a debug
; diagnostic and exit immediately with error level 1.
!macro Desk2DPassiveOrAbort MSG
  ${If} $PassiveMode = 1
    System::Call 'kernel32::OutputDebugStringW(w "Desk2D passive abort: ${MSG}")'
    SetErrorLevel 1
    Quit
  ${EndIf}
  Abort "${MSG}"
!macroend

!macro Desk2DPrecheckMainExeFree
  ; Step 0: Non-mutating exclusivity check on desk2d.exe BEFORE copying any resources,
  ; external binaries, or staging files so a Desk2D window reopened during Phase 1 cancels
  ; cleanly with ZERO mutations to $INSTDIR.
  Push $0
  Push $1
  Push $2
  StrCpy $1 0
  StrCpy $2 0
desk2d_prechk_loop:
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_prechk_missing
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.exe", i 0x40000000, i 0, p 0, i 3, i 0x00200000, p 0) p .r0 ?e'
  Pop $2
  IntCmp $0 -1 desk2d_prechk_retry
  IntCmp $0 0 desk2d_prechk_retry
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_prechk_done

desk2d_prechk_retry:
  IntOp $1 $1 + 1
  IntCmp $1 12 desk2d_prechk_abort
  Sleep 250
  Goto desk2d_prechk_loop

desk2d_prechk_missing:
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: desk2d.exe missing in precheck")'
  IfSilent desk2d_prechk_abort_pop
  StrCmp $PassiveMode 1 desk2d_prechk_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not locate its executable in the installation folder to finish updating.$\r$\n$\r$\nRecovery is required: please download and run the Desk2D installer manually to repair your installation."
  Goto desk2d_prechk_abort_pop

desk2d_prechk_abort:
  Call Desk2DReleaseUpdateLockOnly
  IntCmp $2 5 desk2d_prechk_access_denied
  IntCmp $2 32 desk2d_prechk_running_err
  IntCmp $2 33 desk2d_prechk_running_err
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: exclusive precheck failed (err=$2)")'
  IfSilent desk2d_prechk_abort_pop
  StrCmp $PassiveMode 1 desk2d_prechk_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not open its executable exclusively before updating (Windows error $2).$\r$\n$\r$\nYour previous Desk2D installation remains untouched. Please try again."
  Goto desk2d_prechk_abort_pop

desk2d_prechk_running_err:
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: desk2d.exe held open by running window")'
  IfSilent desk2d_prechk_abort_pop
  StrCmp $PassiveMode 1 desk2d_prechk_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D window or user session is still running.$\r$\n$\r$\nThe update was cancelled safely so no open CAD drawing is force-closed. Please close all other Desk2D windows and try again."
  Goto desk2d_prechk_abort_pop

desk2d_prechk_access_denied:
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: access denied in executable precheck")'
  IfSilent desk2d_prechk_abort_pop
  StrCmp $PassiveMode 1 desk2d_prechk_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not access its executable in the installation folder (access denied).$\r$\n$\r$\nThe update was cancelled safely and your previous Desk2D installation remains untouched."

desk2d_prechk_abort_pop:
  Pop $2
  Pop $1
  Pop $0
  Abort

desk2d_prechk_passive_quit:
  Pop $2
  Pop $1
  Pop $0
  SetErrorLevel 1
  Quit

desk2d_prechk_done:
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro Desk2DAtomicSwapMainBinary
  ; Atomically replace staged files in crash-safe two-phase order under desk2d.lck using
  ; Desk2DInstallFileAtomically (reparse-safe CREATE_NEW + FlushFileBuffers via .d2dtmp ->
  ; .preupdate) + persistent two-phase WAL (desk2d.txn) + single atomic NTFS/ReFS MoveFileExW:
  ; 1. Atomically publish BOTH backups (desk2d.exe -> desk2d.exe.preupdate and, if present,
  ;    uninstall.exe -> uninstall.exe.preupdate) AND flush desk2d.txn
  ;    ("PENDING|<HKLM|HKCU>|<53-char-FileID>|<prevDisplayVersion>") BEFORE modifying either live binary,
  ;    re-check WiX/MSI + Global\_MSIExecute, then swap uninstall.exe.new -> uninstall.exe.
  ; 2. Re-verify desk2d.exe exclusivity and WiX/MSI state, pre-record DisplayVersion = ${VERSION}
  ;    (checking IfErrors), and atomically swap desk2d.exe.new -> desk2d.exe. Both desk2d.txn and
  ;    desk2d.exe.preupdate remain intact until NSIS_HOOK_POSTINSTALL byte-verifies & writes COMMITTED.
  Push $0
  Push $1
  Push $2

  ; Step 1: Atomically publish BOTH backups (desk2d.exe -> desk2d.exe.preupdate and, if present,
  ; uninstall.exe -> uninstall.exe.preupdate) AND flush the two-phase WAL record desk2d.txn
  ; ("PENDING|<HKLM|HKCU>|<53-char-FileID>|<prevDisplayVersion>") BEFORE modifying either live binary.
desk2d_swap_uninst_begin:
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_swap_missing_all
  Push "$INSTDIR\desk2d.exe"
  Push "$INSTDIR\desk2d.exe.preupdate"
  Call Desk2DInstallFileAtomically
  Pop $0
  StrCpy $2 $Desk2DLastCopyErr
  StrCmp $0 "1" 0 desk2d_swap_abort_has_exe

  IfFileExists "$INSTDIR\uninstall.exe" 0 desk2d_swap_uninst_fresh_init
  Push "$INSTDIR\uninstall.exe"
  Push "$INSTDIR\uninstall.exe.preupdate"
  Call Desk2DInstallFileAtomically
  Pop $0
  StrCpy $2 $Desk2DLastCopyErr
  StrCmp $0 "1" 0 desk2d_swap_uninst_fail

  Call Desk2DWriteTxnMarker
  Pop $0
  StrCpy $2 $Desk2DLastCopyErr
  StrCmp $0 "1" 0 desk2d_swap_uninst_fail

  StrCpy $1 0
  StrCpy $2 0
desk2d_swap_uninst_loop:
  ; Check WiX/MSI + Global\_MSIExecute AFTER backups & WAL flush, right before MoveFileExW.
  Call Desk2DHasWixOrMsiConflict
  Pop $0
  StrCmp $0 "1" desk2d_swap_wix_conflict
  StrCmp $0 "2" desk2d_swap_msi_busy

  Push "$INSTDIR\uninstall.exe"
  Call Desk2DClearReadOnlySafe
  ; MOVEFILE_REPLACE_EXISTING (0x1) | MOVEFILE_WRITE_THROUGH (0x8) = 0x9
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\uninstall.exe.new", w "$INSTDIR\uninstall.exe", i 9) i .r0 ?e'
  Pop $2
  IntCmp $0 0 desk2d_swap_uninst_retry desk2d_swap_uninst_ok desk2d_swap_uninst_ok

desk2d_swap_uninst_retry:
  IntOp $1 $1 + 1
  IntCmp $1 12 desk2d_swap_uninst_fail
  Sleep 250
  Goto desk2d_swap_uninst_loop

desk2d_swap_uninst_fresh_init:
  ; Even when uninstall.exe was absent, publish the WAL record before modifying live files so
  ; desk2d.exe + DisplayVersion are protected by the exact same two-phase commit protocol.
  Call Desk2DWriteTxnMarker
  Pop $0
  StrCpy $2 $Desk2DLastCopyErr
  StrCmp $0 "1" 0 desk2d_swap_uninst_fail

  StrCpy $1 0
  StrCpy $2 0
desk2d_swap_uninst_move_fresh:
  Call Desk2DHasWixOrMsiConflict
  Pop $0
  StrCmp $0 "1" desk2d_swap_wix_conflict
  StrCmp $0 "2" desk2d_swap_msi_busy

  ; No prior uninstall.exe existed: move uninstall.exe.new directly without marking $Desk2DUninstSwapped.
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\uninstall.exe.new", w "$INSTDIR\uninstall.exe", i 9) i .r0 ?e'
  Pop $2
  IntCmp $0 0 desk2d_swap_uninst_fresh_retry desk2d_swap_main_begin desk2d_swap_main_begin

desk2d_swap_uninst_fresh_retry:
  IntOp $1 $1 + 1
  IntCmp $1 12 desk2d_swap_uninst_fail
  Sleep 250
  Goto desk2d_swap_uninst_move_fresh

desk2d_swap_uninst_ok:
  StrCpy $Desk2DUninstSwapped "1"

  ; Step 2: Poll exclusivity + WiX/MSI check, write DisplayVersion, and execute a single same-volume
  ; MoveFileExW(desk2d.exe.new -> desk2d.exe, 9). desk2d.exe.preupdate and desk2d.txn
  ; remain intact until NSIS_HOOK_POSTINSTALL byte-for-byte verification succeeds!
desk2d_swap_main_begin:
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_swap_missing_after_backup

desk2d_swap_commit_begin:
  StrCpy $1 0
  StrCpy $2 0
desk2d_swap_loop:
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_swap_missing_after_backup
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.exe", i 0x40000000, i 0, p 0, i 3, i 0x00200000, p 0) p .r0 ?e'
  Pop $2
  IntCmp $0 -1 desk2d_swap_retry
  IntCmp $0 0 desk2d_swap_retry
  System::Call 'kernel32::CloseHandle(p r0)'

  ; Final WiX/MSI conflict check AFTER backup & FlushFileBuffers, right before DisplayVersion + MoveFileExW.
  Call Desk2DHasWixOrMsiConflict
  Pop $0
  StrCmp $0 "1" desk2d_swap_wix_conflict
  StrCmp $0 "2" desk2d_swap_msi_busy

  ; Advance DisplayVersion before atomic rename so a hard kill right after swap still blocks
  ; downgrades (retrying ${VERSION} remains allowed since SemverCompare returns 0, and Rust
  ; startup recovery reconciles uninstall.exe + DisplayVersion via desk2d.txn if killed first).
  ; Abort BEFORE calling MoveFileExW if recording DisplayVersion fails!
  StrCmp $Desk2DDisplayVersionUpdated "1" desk2d_swap_ver_ready
  ClearErrors
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  IfErrors desk2d_swap_reg_error
  StrCpy $Desk2DDisplayVersionUpdated "1"
desk2d_swap_ver_ready:

  ; Single same-volume atomic rename (MOVEFILE_REPLACE_EXISTING|WRITE_THROUGH = 0x9): desk2d.exe is NEVER absent!
  Push "$INSTDIR\desk2d.exe"
  Call Desk2DClearReadOnlySafe
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\desk2d.exe.new", w "$INSTDIR\desk2d.exe", i 9) i .r0 ?e'
  Pop $2
  IntCmp $0 0 desk2d_swap_retry desk2d_swap_ok desk2d_swap_ok

desk2d_swap_retry:
  IntOp $1 $1 + 1
  IntCmp $1 12 desk2d_swap_abort_has_exe
  Sleep 250
  Goto desk2d_swap_loop

desk2d_swap_ok:
  StrCpy $Desk2DPreupdateSwapped "1"
  ; Keep BOTH desk2d.txn AND desk2d.exe.preupdate intact until NSIS_HOOK_POSTINSTALL verifies
  ; both binaries byte-for-byte and flushes DisplayVersion (so any crash or verification failure
  ; before POSTINSTALL commit rolls back both binaries + DisplayVersion cleanly).
  Goto desk2d_swap_done

desk2d_swap_wix_conflict:
  Call Desk2DRollbackAndReleaseLock
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update swap: rejected due to Desk2D MSI")'
  StrCmp $Desk2DRollbackMsgKind "failed" desk2d_swap_abort_pop
  IfSilent desk2d_swap_abort_pop
  StrCmp $PassiveMode 1 desk2d_swap_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "A Desk2D MSI installation was detected on this machine.$\r$\n$\r$\nDesk2D was not updated. Please reopen Desk2D and install the latest version manually."
  Goto desk2d_swap_abort_pop

desk2d_swap_msi_busy:
  Call Desk2DRollbackAndReleaseLock
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update swap: deferred because Windows Installer is active")'
  StrCmp $Desk2DRollbackMsgKind "failed" desk2d_swap_abort_pop
  IfSilent desk2d_swap_abort_pop
  StrCmp $PassiveMode 1 desk2d_swap_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Windows Installer session is currently running on this machine.$\r$\n$\r$\nDesk2D was not updated. Please wait for it to finish and try again."
  Goto desk2d_swap_abort_pop

desk2d_swap_uninst_fail:
  Call Desk2DRollbackAndReleaseLock
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update swap: failed to replace uninstall.exe (err=$2)")'
  StrCmp $Desk2DRollbackMsgKind "failed" desk2d_swap_abort_pop
  IfSilent desk2d_swap_abort_pop
  StrCmp $PassiveMode 1 desk2d_swap_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not update its uninstaller (Windows error $2).$\r$\n$\r$\nThe update was cancelled safely and your previous Desk2D installation remains intact."
  Goto desk2d_swap_abort_pop

desk2d_swap_reg_error:
  Call Desk2DRollbackAndReleaseLock
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update swap: failed to update DisplayVersion")'
  StrCmp $Desk2DRollbackMsgKind "failed" desk2d_swap_abort_pop
  IfSilent desk2d_swap_abort_pop
  StrCmp $PassiveMode 1 desk2d_swap_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not update its Windows version registry entry (access denied or registry error).$\r$\n$\r$\nThe update was cancelled safely and your previous Desk2D executable remains intact."
  Goto desk2d_swap_abort_pop

desk2d_swap_missing_after_backup:
  StrCpy $Desk2DMissingExeAbort "1"
  Call Desk2DRollbackAndReleaseLock
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update swap: executable missing after backup")'
  Goto desk2d_swap_abort_pop

desk2d_swap_missing_all:
  Call Desk2DRollbackAndReleaseLock
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update swap: executable missing in installation folder")'
  StrCmp $Desk2DRollbackMsgKind "failed" desk2d_swap_abort_pop
  IfSilent desk2d_swap_abort_pop
  StrCmp $PassiveMode 1 desk2d_swap_passive_quit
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
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update swap: failed to replace desk2d.exe (err=$2)")'
  IfSilent desk2d_swap_abort_pop
  StrCmp $PassiveMode 1 desk2d_swap_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not replace its executable (Windows error $2).$\r$\n$\r$\nYour previous Desk2D executable remains intact. Please try again or download and run the Desk2D installer manually."
  Goto desk2d_swap_abort_pop

desk2d_swap_running_err:
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update swap: desk2d.exe held open by running window")'
  IfSilent desk2d_swap_abort_pop
  StrCmp $PassiveMode 1 desk2d_swap_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D window or user session is still running.$\r$\n$\r$\nThe update was cancelled safely so no open CAD drawing is force-closed. Please close all other Desk2D windows and try again."
  Goto desk2d_swap_abort_pop

desk2d_swap_access_denied:
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update swap: access denied replacing desk2d.exe")'
  IfSilent desk2d_swap_abort_pop
  StrCmp $PassiveMode 1 desk2d_swap_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not replace its executable in the installation folder (access denied).$\r$\n$\r$\nThe update was cancelled safely and your previous Desk2D executable remains intact."

desk2d_swap_abort_pop:
  ; Idempotent fallback in case a future path reaches here without already rolling back.
  Call Desk2DRollbackAndReleaseLock
  StrCmp $PassiveMode 1 desk2d_swap_passive_quit
  Pop $2
  Pop $1
  Pop $0
  Abort

desk2d_swap_passive_quit:
  Pop $2
  Pop $1
  Pop $0
  SetErrorLevel 1
  Quit

desk2d_swap_done:
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro Desk2DEnterRepairTxnIfNeeded
  ; Invoked in the manual (non-/UPDATE) install branch AFTER CheckIfAppIsRunning succeeds and
  ; immediately BEFORE replacing any live binary. When PREINSTALL armed $Desk2DRepairMode = "1",
  ; atomically publish the fail-closed "REPAIR|<HKLM|HKCU>" marker so Rust startup recovery can
  ; NEVER mis-restore a stale backup if this manual repair is interrupted partway through.
  StrCmp $Desk2DRepairMode "1" 0 desk2d_enter_repair_done
  Push $0
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\desk2d.txn") i .r0'
  IntCmp $0 -1 desk2d_enter_repair_fail
  IntOp $0 $0 & 0x0410
  IntCmp $0 0 0 desk2d_enter_repair_fail desk2d_enter_repair_fail
  Push "REPAIR|$Desk2DActiveHiveTag"
  Call Desk2DWriteTxnString
  Pop $0
  StrCmp $0 "1" desk2d_enter_repair_pop
desk2d_enter_repair_fail:
  Pop $0
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: failed to enter manual repair transaction")'
  IfSilent desk2d_enter_repair_abort
  StrCmp $PassiveMode 1 desk2d_enter_repair_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not update the recovery transaction state in the installation folder (the file may be locked, a link/folder, or lack permissions).$\r$\n$\r$\nPlease close all Desk2D windows, restart Windows if needed, or uninstall Desk2D via Windows Settings -> Apps before reinstalling."
desk2d_enter_repair_abort:
  Abort "Failed to enter manual repair transaction"
desk2d_enter_repair_passive_quit:
  SetErrorLevel 1
  Quit
desk2d_enter_repair_pop:
  Pop $0
desk2d_enter_repair_done:
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Verify AND pin BOTH installed $INSTDIR\desk2d.exe AND $INSTDIR\uninstall.exe with FILE_SHARE_READ
  ; (denying concurrent write/truncate/delete/rename!) against the trusted SHA-256 digests of
  ; $PLUGINSDIR\stage\ while THIS installer owns $Desk2DUpdateLockHandle, polling up to 12 attempts
  ; (250ms apart, ~2.75s backoff) so brief AV scans do not cause false rollbacks. Keep BOTH pinned
  ; handles open through Uninstall key flush, COMMITTED WAL publication (writing the trusted staged
  ; digests!), BOTH .preupdate backup deletions, and desk2d.txn deletion so no out-of-band writer
  ; can tamper with or truncate either live binary between verification and backup cleanup.
  IntCmp $Desk2DUpdateLockHandle 0 desk2d_postinstall_register
  IntCmp $Desk2DUpdateLockHandle -1 desk2d_postinstall_register
  Push $0
  Push $1
  Push $2
  Push $3 ; trusted staged SHA-256 of desk2d.exe
  Push $4 ; trusted staged SHA-256 of uninstall.exe

  Push "$PLUGINSDIR\stage\desk2d.exe"
  Call Desk2DHashFileSha256
  Pop $3
  Push $3
  Call Desk2DIsValidSha256
  Pop $0
  StrCmp $0 "1" 0 desk2d_postinstall_verify_failed

  Push "$PLUGINSDIR\stage\uninstall.exe"
  Call Desk2DHashFileSha256
  Pop $4
  Push $4
  Call Desk2DIsValidSha256
  Pop $0
  StrCmp $0 "1" 0 desk2d_postinstall_verify_failed

  StrCpy $1 0
desk2d_postinstall_verify_loop:
  Call Desk2DReleasePinnedHandles
  Push "$INSTDIR\desk2d.exe"
  Call Desk2DHashAndPinFileSha256
  Pop $0
  Pop $Desk2DPinMainHandle
  StrCmpS $0 $3 0 desk2d_postinstall_verify_retry

  Push "$INSTDIR\uninstall.exe"
  Call Desk2DHashAndPinFileSha256
  Pop $0
  Pop $Desk2DPinUninstHandle
  StrCmpS $0 $4 0 desk2d_postinstall_verify_retry

  ; Bind the maintenance protocol capability to the EXACT SHA-256 digest of this verified, pinned
  ; uninstall.exe so a same-version legacy overwrite can never spoof Desk2DMaintProto!
  ; Verify WriteRegStr succeeded BEFORE committing/flushing so a failed write never silently degrades.
  ClearErrors
  WriteRegStr SHCTX "${UNINSTKEY}" "Desk2DMaintUninstSha256" "$4"
  IfErrors desk2d_postinstall_verify_failed

  ; Two-phase durable commit point (WHILE BOTH live binaries are pinned with FILE_SHARE_READ=1 and
  ; match the trusted staged SHA-256 digests $3/$4, BEFORE any DeleteFileW call is ever issued!):
  ; 1. For /UPDATE runs: flush the active Uninstall\Desk2D registry key (RegFlushKey with
  ;    KEY_QUERY_VALUE|KEY_SET_VALUE), confirm live desk2d.exe 128-bit ID == $Desk2DCommittedFileId,
  ;    and atomically overwrite & flush desk2d.txn with the exact 144-byte
  ;    "COMMITTED|<HKLM|HKCU>|<64-hex-staged-main-sha256>|<64-hex-staged-uninst-sha256>" record.
  ;    - If flush, ID check, or COMMITTED write fails: release pins and roll back cleanly!
  ; 2. For manual repair runs ($Desk2DRepairMode == "1"): flush the active Uninstall\Desk2D key and
  ;    atomically upgrade REPAIR|<hive> to the 144-byte SHA-256 COMMITTED record (hashing works on
  ;    all filesystems; note that automatic post-crash WAL reconciliation in NSIS/Rust requires an
  ;    NTFS/ReFS volume for 128-bit directory ownership verification, whereas on FAT32/exFAT an
  ;    interrupted repair completes by re-running the manual setup installer).
  StrCmp $Desk2DIsUpdateRun "1" 0 desk2d_postinstall_non_update
  Call Desk2DFlushUninstallKey
  Pop $0
  StrCmp $0 "1" 0 desk2d_postinstall_verify_failed
  StrCmp $Desk2DCommittedFileId "" desk2d_postinstall_verify_failed
  Push "$INSTDIR\desk2d.exe"
  Call Desk2DGetFileId
  Pop $0
  StrCmpS $0 $Desk2DCommittedFileId desk2d_postinstall_write_committed desk2d_postinstall_verify_failed

desk2d_postinstall_non_update:
  StrCmp $Desk2DRepairMode "1" 0 desk2d_postinstall_cleanup_only
  Call Desk2DFlushUninstallKey
  Pop $0
  StrCmp $0 "1" 0 desk2d_postinstall_verify_failed

desk2d_postinstall_write_committed:
  ; Persist the trusted staged SHA-256 digests ($3, $4) that BOTH pinned live handles just matched!
  Push "COMMITTED|$Desk2DActiveHiveTag|$3|$4"
  Call Desk2DWriteTxnString
  Pop $2
  StrCmp $2 "1" 0 desk2d_postinstall_verify_failed

desk2d_postinstall_cleanup_only:
  ; Durably committed (or non-/UPDATE manual install): clear rollback flags and clean up WHILE
  ; BOTH verified live handles remain pinned with FILE_SHARE_READ (denying write/delete).
  ; Keep desk2d.txn on disk until BOTH .preupdate backups are confirmed absent!
  StrCpy $Desk2DPreupdateSwapped ""
  StrCpy $Desk2DUninstSwapped ""
  StrCpy $Desk2DDisplayVersionUpdated ""
  StrCpy $Desk2DCommittedFileId ""
  StrCpy $Desk2DRepairMode ""
  StrCpy $Desk2DRepairTargetDir ""
  Push "$INSTDIR\desk2d.exe.preupdate"
  Call Desk2DDeleteFileConfirmed
  Pop $0
  Push "$INSTDIR\uninstall.exe.preupdate"
  Call Desk2DDeleteFileConfirmed
  Pop $1
  StrCmp $0 "1" 0 desk2d_postinstall_keep_committed_wal
  StrCmp $1 "1" 0 desk2d_postinstall_keep_committed_wal
  Push "$INSTDIR\desk2d.txn"
  Call Desk2DDeleteFileConfirmed
  Pop $0
desk2d_postinstall_keep_committed_wal:
  Delete "$INSTDIR\desk2d.txn.d2dtmp"
  Delete "$INSTDIR\desk2d.exe.preupdate.d2dtmp"
  Delete "$INSTDIR\desk2d.exe.d2dtmp"
  Delete "$INSTDIR\desk2d.exe.new"
  Delete "$INSTDIR\uninstall.exe.preupdate.d2dtmp"
  Delete "$INSTDIR\uninstall.exe.d2dtmp"
  Delete "$INSTDIR\uninstall.exe.new"
  Call Desk2DReleasePinnedHandles
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  Goto desk2d_postinstall_register

desk2d_postinstall_verify_retry:
  Call Desk2DReleasePinnedHandles
  IntOp $1 $1 + 1
  IntCmp $1 12 desk2d_postinstall_verify_failed
  Sleep 250
  Goto desk2d_postinstall_verify_loop

desk2d_postinstall_verify_failed:
  ; Release pinned live handles FIRST so rollback MoveFileExW can replace files if needed.
  Call Desk2DReleasePinnedHandles
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  StrCmp $Desk2DIsUpdateRun "1" 0 desk2d_postinstall_verify_failed_manual
  StrCpy $Desk2DMissingExeAbort "1"
  Call Desk2DRollbackAndReleaseLock
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D update: post-install verification failed")'
  StrCmp $PassiveMode 1 desk2d_postinstall_verify_failed_passive
  Abort "Installed executable or uninstaller verification failed"

desk2d_postinstall_verify_failed_manual:
  Call Desk2DReleaseUpdateLockOnly
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: post-install verification or Desk2DMaintUninstSha256 registry write failed")'
  IfSilent desk2d_postinstall_verify_failed_abort
  StrCmp $PassiveMode 1 desk2d_postinstall_verify_failed_passive
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not verify or commit the installed files in the installation folder (a file may be locked by antivirus or another process).$\r$\n$\r$\nPlease close all Desk2D windows, restart Windows if needed, or uninstall Desk2D via Windows Settings -> Apps before reinstalling."
desk2d_postinstall_verify_failed_abort:
  Abort "Installed executable or uninstaller verification failed"
desk2d_postinstall_verify_failed_passive:
  SetErrorLevel 1
  Quit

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

  ; User declined: re-acquire locks in unified order (Desk2DAcquireNsisMutex -> $INSTDIR\desk2d.lck)
  ; and verify installation still exists before writing preference.
  Push $0
  Call Desk2DAcquireNsisMutex
  Pop $0
  StrCmp $0 "1" 0 desk2d_assoc_relock_skip
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.lck", i 0x40000000, i 0, p 0, i 4, i 0x04200002, p 0) p .r0'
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
  Call Desk2DAcquireNsisMutex
  Pop $0
  StrCmp $0 "1" 0 desk2d_assoc_relock_skip
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.lck", i 0x40000000, i 0, p 0, i 4, i 0x04200002, p 0) p .r0'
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
  Call Desk2DReleaseUpdateLockOnly
  MessageBox MB_OK|MB_ICONINFORMATION \
    "Desk2D was installed, but file-association settings could not be updated because another Desk2D installer or uninstaller is currently active.$\r$\n$\r$\nYou can change .DWG/.DXF defaults anytime in Windows Settings -> Default apps."
  Goto desk2d_postinstall_unlock_only

desk2d_postinstall_notify_and_unlock:
  ; SHCNE_ASSOCCHANGED = 0x08000000, SHCNF_IDLIST = 0x0000
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
desk2d_postinstall_unlock_only:
  Call Desk2DReleaseUpdateLockOnly
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Serialize uninstallation with any concurrent installer, updater, MSI, or uninstaller —
  ; EVEN when $INSTDIR has already been removed — using the exact same un-squattable hierarchy
  ; as Desk2DAcquireNsisMutex:
  ;   - Admin: BUILTIN\Administrators-only Private Namespace -> volatile HKLM\Software\Desk2D_NsisActive
  ;     -> best-effort WiX mutexes -> Dekker scan of HKCU\Software\Desk2D_NsisActive.
  ;   - Non-admin: %LOCALAPPDATA%\Temp\desk2d-user.lck FIRST -> volatile HKCU\Software\Desk2D_NsisActive
  ;     -> best-effort Local mutex -> Dekker scan of Admin-only HKLM\Software\Desk2D_NsisActive.
  ;   - Then Global\_MSIExecute check, then (when $INSTDIR exists) $INSTDIR\desk2d.lck.
  ; Under ALL locks: resolves legacy unqualified UninstallString hive for INSTALLMODE=="both",
  ; requires positive registry ownership ($Desk2DUninstOwnsReg, $Desk2DUninstOwnsManu), preserves
  ; shared AppData while another scope survives ($Desk2DUninstCanDeleteAppData), and for
  ; /DESK2D_MAINT_UNINST verifies live DisplayVersion & ownership still match the page consent
  ; (exiting 78 before any deletion if a newer build was installed mid-wizard).
  StrCpy $Desk2DUninstLockHandle 0
  StrCpy $Desk2DUninstUserLockHandle 0
  StrCpy $Desk2DUninstAdminNs 0
  StrCpy $Desk2DUninstGlobalMutex 0
  StrCpy $Desk2DUninstLocalMutex 0
  StrCpy $Desk2DUninstRegRoot 0
  StrCpy $Desk2DUninstRegPid ""
  StrCpy $Desk2DUninstOwnsReg "0"
  StrCpy $Desk2DUninstOwnsManu "0"
  StrCpy $Desk2DUninstCanDeleteAppData "0"
  StrCpy $Desk2DUninstHadDirLock "0"
  StrCpy $Desk2DUninstKeyPath "${UNINSTKEY}"
  StrCpy $Desk2DManuKeyPath "${MANUPRODUCTKEY}"
  !if "${ARCH}" == "x86"
    StrCpy $Desk2DUninstSam 0x0201 ; KEY_QUERY_VALUE | KEY_WOW64_32KEY
  !else
    StrCpy $Desk2DUninstSam 0x0101 ; KEY_QUERY_VALUE | KEY_WOW64_64KEY
  !endif
  !if "${INSTALLMODE}" == "both"
    StrCpy $Desk2DIsBothMode "1"
    StrCpy $Desk2DUninstIsAllUsers "0"
    StrCmp $MultiUser.InstallMode "AllUsers" 0 +2
      StrCpy $Desk2DUninstIsAllUsers "1"
  !else if "${INSTALLMODE}" == "perMachine"
    StrCpy $Desk2DIsBothMode "0"
    StrCpy $Desk2DUninstIsAllUsers "1"
  !else
    StrCpy $Desk2DIsBothMode "0"
    StrCpy $Desk2DUninstIsAllUsers "0"
  !endif

  Push $0
  Push $1
  Push $2
  Push $3

  ; Step 1 (UNCONDITIONAL — runs even when $INSTDIR is already absent):
  ; Acquire primary process-owned exclusive lock FIRST (Admin Private Namespace or Non-admin
  ; user Temp lock), then publish volatile Software\Desk2D_NsisActive\<PID>, then run Dekker scan.
  UserInfo::GetAccountType
  Pop $1
  StrCmp $1 "Admin" desk2d_preuninstall_adm_primary

  ; Non-admin primary lock: per-user Temp lock file FIRST (prevents concurrent HKCU mutations)
  Call un.Desk2DAcquireUserTempLock
  Pop $0
  StrCmp $0 "0" desk2d_preuninstall_mtx_err
  StrCpy $Desk2DUninstUserLockHandle $0
  Goto desk2d_preuninstall_reg_write

desk2d_preuninstall_adm_primary:
  ; Admin primary lock: BUILTIN\Administrators-only Private Object Namespace (zero standard-user DoS)
  Call un.Desk2DAcquireAdminPrivateNs
  Pop $0
  StrCmp $0 "0" desk2d_preuninstall_mtx_err
  StrCpy $Desk2DUninstAdminNs $0

desk2d_preuninstall_reg_write:
  ; Prune stale dead/recycled PIDs in our own hive under the primary lock, then write our PID.
  Push $4
  Push $5
  StrCpy $3 "-2147483647"
  StrCmp $1 "Admin" 0 desk2d_un_reg_prune
  StrCpy $3 "-2147483646"
desk2d_un_reg_prune:
  Push $3
  Call un.Desk2DPruneStaleNsisInRoot

  System::Call 'kernel32::GetCurrentProcess() p .r4'
  System::Call 'kernel32::GetProcessTimes(p r4, *l .r2, *l .r5, *l .r5, *l .r5) i .r4'
  IntCmp $4 0 desk2d_preuninstall_reg_fail
  StrCmp $2 "" desk2d_preuninstall_reg_fail
  StrCpy $5 $2 ; $5 = 64-bit CreationTime FILETIME string
  System::Call 'advapi32::RegCreateKeyExW(p r3, w "Software\Desk2D_NsisActive", i 0, p 0, i 1, i 0x0102, p 0, *p .r0, p 0) i .r2'
  IntCmp $2 0 0 desk2d_preuninstall_reg_fail desk2d_preuninstall_reg_fail
  System::Call 'kernel32::GetCurrentProcessId() i .r2'
  StrLen $4 $5
  IntOp $4 $4 + 1
  IntOp $4 $4 * 2
  System::Call 'advapi32::RegSetValueExW(p r0, w r2, i 0, i 1, w r5, i r4) i .r4'
  System::Call 'advapi32::RegCloseKey(p r0)'
  IntCmp $4 0 0 desk2d_preuninstall_reg_fail desk2d_preuninstall_reg_fail
  Pop $5
  Pop $4
  StrCpy $Desk2DUninstRegRoot $3
  StrCpy $Desk2DUninstRegPid $2

  ; Best-effort WiX compatibility mutexes + Non-admin HKLM Dekker scan (Admin HKCU scan is deferred
  ; until AFTER Step 3 resolves the active hive, and ONLY runs for CurrentUser scope — NEVER to veto
  ; machine-scope AllUsers uninstalls!).
  StrCmp $1 "Admin" desk2d_preuninstall_admin_post

  ; Non-admin: best-effort Local mutex + scan Admin-only HKLM\Software\Desk2D_NsisActive.
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\Desk2D_NsisActive") p .r0'
  StrCmp $0 "0" desk2d_preuninstall_na_chk_hklm
  StrCmp $0 "-1" desk2d_preuninstall_na_chk_hklm
  System::Call 'kernel32::WaitForSingleObject(p r0, i 0) i .r2'
  IntCmp $2 0 desk2d_preuninstall_na_local_ok
  IntCmp $2 128 desk2d_preuninstall_na_local_ok
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_preuninstall_na_chk_hklm
desk2d_preuninstall_na_local_ok:
  StrCpy $Desk2DUninstLocalMutex $0
desk2d_preuninstall_na_chk_hklm:
  Push "-2147483646" ; HKLM
  Call un.Desk2DHasLiveNsisInRoot
  Pop $0
  StrCmp $0 "0" desk2d_preuninstall_chk_msi desk2d_preuninstall_mtx_err

desk2d_preuninstall_admin_post:
  ; Admin: best-effort Global + Local mutexes (never blocks Admin on squat).
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Global\Desk2D_NsisActive") p .r0'
  StrCmp $0 "0" desk2d_preuninstall_adm_try_local
  StrCmp $0 "-1" desk2d_preuninstall_adm_try_local
  System::Call 'kernel32::WaitForSingleObject(p r0, i 0) i .r2'
  IntCmp $2 0 desk2d_preuninstall_adm_global_ok
  IntCmp $2 128 desk2d_preuninstall_adm_global_ok
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_preuninstall_adm_try_local
desk2d_preuninstall_adm_global_ok:
  StrCpy $Desk2DUninstGlobalMutex $0
desk2d_preuninstall_adm_try_local:
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\Desk2D_NsisActive") p .r0'
  StrCmp $0 "0" desk2d_preuninstall_chk_msi
  StrCmp $0 "-1" desk2d_preuninstall_chk_msi
  System::Call 'kernel32::WaitForSingleObject(p r0, i 0) i .r2'
  IntCmp $2 0 desk2d_preuninstall_adm_local_ok
  IntCmp $2 128 desk2d_preuninstall_adm_local_ok
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_preuninstall_chk_msi
desk2d_preuninstall_adm_local_ok:
  StrCpy $Desk2DUninstLocalMutex $0

desk2d_preuninstall_chk_msi:
  ; Bidirectional mutual exclusion with Windows Installer (Global\_MSIExecute):
  ; AFTER acquiring primary lock, volatile registration, and Dekker check, fail closed on error != 2.
  System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "Global\_MSIExecute") p .r0 ?e'
  Pop $2
  IntCmp $0 0 desk2d_preuninstall_msi_err
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_preuninstall_msi_busy
desk2d_preuninstall_msi_err:
  IntCmp $2 2 0 desk2d_preuninstall_msi_busy desk2d_preuninstall_msi_busy

  ; Step 2 (only when $INSTDIR exists on disk):
  ; Acquire $INSTDIR\desk2d.lck (OPEN_ALWAYS = 4, compliant with FILE_FLAG_OPEN_REPARSE_POINT).
  ; Section Uninstall gates ALL $INSTDIR file deletions and RMDir "$INSTDIR" behind holding this
  ; handle ($Desk2DUninstHadDirLock == "1"), so if $INSTDIR was absent at preflight this uninstaller
  ; can NEVER delete files subsequently installed into $INSTDIR by another account.
  IfFileExists "$INSTDIR\*.*" 0 desk2d_preuninst_resolve_hive
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.lck", i 0x40000000, i 0, p 0, i 4, i 0x04200002, p 0) p .r0 ?e'
  Pop $2
  IntCmp $0 -1 desk2d_preuninstall_lock_err
  IntCmp $0 0 desk2d_preuninstall_lock_err
  StrCpy $Desk2DUninstLockHandle $0
  StrCpy $Desk2DUninstHadDirLock "1"

  StrCmp $Desk2DMaintUninst "1" 0 desk2d_preuninst_resolve_hive
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\desk2d.txn") i .r0 ?e'
  Pop $1
  IntCmp $0 -1 0 desk2d_preuninst_txn_abort desk2d_preuninst_txn_abort
  IntCmp $1 2 desk2d_preuninst_resolve_hive
  IntCmp $1 3 desk2d_preuninst_resolve_hive
desk2d_preuninst_txn_abort:
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  Call un.Desk2DReleaseUninstLock
  SetErrorLevel 77
  Quit

desk2d_preuninst_resolve_hive:
  ; Step 3 (INSTALLMODE == "both" legacy fallback):
  ; New installs persist explicit `/AllUsers` or `/CurrentUser` in UninstallString. If an older
  ; unqualified UninstallString is invoked by an Admin when both per-machine and per-user installs
  ; exist, resolve the owning hive (HKLM vs HKCU) from $INSTDIR under all locks before cleanup!
  !if "${INSTALLMODE}" == "both"
    UserInfo::GetAccountType
    Pop $1
    StrCmp $1 "Admin" 0 desk2d_preuninst_hive_done
    Push "/AllUsers"
    Call un.Desk2DHasExactCmdSwitch
    Pop $0
    StrCmp $0 "1" desk2d_preuninst_hive_done
    Push "/CurrentUser"
    Call un.Desk2DHasExactCmdSwitch
    Pop $0
    StrCmp $0 "1" desk2d_preuninst_hive_done
    Push $INSTDIR
    Call un.Desk2DNormalizeDir
    Pop $2
    StrCpy $3 "0"
    ClearErrors
    ReadRegStr $0 HKLM "${UNINSTKEY}" "InstallLocation"
    IfErrors desk2d_preuninst_hive_hklm_manu
    StrCmp $0 "" desk2d_preuninst_hive_hklm_manu desk2d_preuninst_hive_hklm_cmp
  desk2d_preuninst_hive_hklm_manu:
    ClearErrors
    ReadRegStr $0 HKLM "${MANUPRODUCTKEY}" ""
    IfErrors desk2d_preuninst_hive_hklm_ustr
    StrCmp $0 "" desk2d_preuninst_hive_hklm_ustr desk2d_preuninst_hive_hklm_cmp
  desk2d_preuninst_hive_hklm_ustr:
    ClearErrors
    ReadRegStr $0 HKLM "${UNINSTKEY}" "UninstallString"
    IfErrors desk2d_preuninst_hive_chk_hkcu
    StrCmp $0 "" desk2d_preuninst_hive_chk_hkcu
    Push $0
    Call un.Desk2DExtractParentDir
    Pop $0
    StrCmp $0 "" desk2d_preuninst_hive_chk_hkcu
  desk2d_preuninst_hive_hklm_cmp:
    Push $0
    Call un.Desk2DNormalizeDir
    Pop $0
    StrCmp $0 "" desk2d_preuninst_hive_chk_hkcu
    IfFileExists "$INSTDIR\*.*" desk2d_preuninst_hive_hklm_ex
    IfFileExists "$0\*.*" desk2d_preuninst_hive_chk_hkcu
    StrCmp $0 $2 0 desk2d_preuninst_hive_chk_hkcu
    StrCpy $3 "1"
    Goto desk2d_preuninst_hive_chk_hkcu
  desk2d_preuninst_hive_hklm_ex:
    Push $0
    Push $2
    Call un.Desk2DIsSameInstallDir
    Pop $0
    StrCmp $0 "1" 0 desk2d_preuninst_hive_chk_hkcu
    StrCpy $3 "1"

  desk2d_preuninst_hive_chk_hkcu:
    ClearErrors
    ReadRegStr $0 HKCU "${UNINSTKEY}" "InstallLocation"
    IfErrors desk2d_preuninst_hive_hkcu_manu
    StrCmp $0 "" desk2d_preuninst_hive_hkcu_manu desk2d_preuninst_hive_hkcu_cmp
  desk2d_preuninst_hive_hkcu_manu:
    ClearErrors
    ReadRegStr $0 HKCU "${MANUPRODUCTKEY}" ""
    IfErrors desk2d_preuninst_hive_hkcu_ustr
    StrCmp $0 "" desk2d_preuninst_hive_hkcu_ustr desk2d_preuninst_hive_hkcu_cmp
  desk2d_preuninst_hive_hkcu_ustr:
    ClearErrors
    ReadRegStr $0 HKCU "${UNINSTKEY}" "UninstallString"
    IfErrors desk2d_preuninst_hive_hkcu_no
    StrCmp $0 "" desk2d_preuninst_hive_hkcu_no
    Push $0
    Call un.Desk2DExtractParentDir
    Pop $0
    StrCmp $0 "" desk2d_preuninst_hive_hkcu_no
  desk2d_preuninst_hive_hkcu_cmp:
    Push $0
    Call un.Desk2DNormalizeDir
    Pop $0
    StrCmp $0 "" desk2d_preuninst_hive_hkcu_no
    IfFileExists "$INSTDIR\*.*" desk2d_preuninst_hive_hkcu_ex
    IfFileExists "$0\*.*" desk2d_preuninst_hive_hkcu_no
    StrCmp $0 $2 0 desk2d_preuninst_hive_hkcu_no
    StrCpy $0 "1"
    Goto desk2d_preuninst_hive_apply
  desk2d_preuninst_hive_hkcu_ex:
    Push $0
    Push $2
    Call un.Desk2DIsSameInstallDir
    Pop $0
    Goto desk2d_preuninst_hive_apply
  desk2d_preuninst_hive_hkcu_no:
    StrCpy $0 "0"

  desk2d_preuninst_hive_apply:
    StrCmp $3 "1" 0 desk2d_preuninst_hive_maybe_cu
    StrCmp $0 "1" desk2d_preuninst_hive_done
    SetShellVarContext all
    StrCpy $MultiUser.InstallMode "AllUsers"
    Goto desk2d_preuninst_hive_done
  desk2d_preuninst_hive_maybe_cu:
    StrCmp $0 "1" 0 desk2d_preuninst_hive_done
    SetShellVarContext current
    StrCpy $MultiUser.InstallMode "CurrentUser"
  desk2d_preuninst_hive_done:
    ; Keep $Desk2DUninstIsAllUsers synchronized after Step 3 hive resolution.
    StrCpy $Desk2DUninstIsAllUsers "0"
    StrCmp $MultiUser.InstallMode "AllUsers" 0 +2
      StrCpy $Desk2DUninstIsAllUsers "1"
    ; If Admin is uninstalling a CurrentUser (HKCU) scope, run the HKCU Dekker check now that
    ; scope is resolved (malformed/ERROR_MORE_DATA entries skipped). NEVER let HKCU veto AllUsers!
    StrCmp $1 "Admin" 0 desk2d_preuninst_hive_cu_ok
    StrCmp $MultiUser.InstallMode "AllUsers" desk2d_preuninst_hive_cu_ok
    Push "-2147483647" ; HKCU
    Call un.Desk2DHasLiveNsisInRoot
    Pop $0
    StrCmp $0 "0" desk2d_preuninst_hive_cu_ok desk2d_preuninstall_mtx_err
  desk2d_preuninst_hive_cu_ok:
  !else if "${INSTALLMODE}" == "currentUser"
    UserInfo::GetAccountType
    Pop $1
    StrCmp $1 "Admin" 0 desk2d_preuninst_cu_single_ok
    Push "-2147483647" ; HKCU
    Call un.Desk2DHasLiveNsisInRoot
    Pop $0
    StrCmp $0 "0" desk2d_preuninst_cu_single_ok desk2d_preuninstall_mtx_err
  desk2d_preuninst_cu_single_ok:
  !endif

  ; Step 4 (under ALL locks): require POSITIVE per-key ownership in the active SHCTX hive
  ; (defaults to "0" so a stale uninstaller in an empty scope NEVER deletes registry keys or AppData):
  ; - $Desk2DUninstOwnsReg: "1" iff SHCTX UNINSTKEY\InstallLocation (or, when empty, MANUPRODUCTKEY,
  ;   or, when both are empty, UninstallString's parent dir) positively matches $INSTDIR.
  ; - $Desk2DUninstOwnsManu: "1" iff SHCTX MANUPRODUCTKEY is non-empty and positively matches $INSTDIR.
  ; - $Desk2DUninstCanDeleteAppData: "1" iff $Desk2DUninstOwnsReg == "1" AND (for INSTALLMODE=="both")
  ;   no surviving Desk2D installation exists in the opposite hive (HKLM vs HKCU).
  Push $INSTDIR
  Call un.Desk2DNormalizeDir
  Pop $1

  StrCpy $Desk2DUninstOwnsReg "0"
  StrCpy $Desk2DUninstOwnsManu "0"
  StrCpy $Desk2DUninstCanDeleteAppData "0"
  StrCpy $3 "0" ; $3 = "1" once InstallLocation was found non-empty

  ; 4a. Primary check: SHCTX UNINSTKEY\InstallLocation
  ClearErrors
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "InstallLocation"
  IfErrors desk2d_preuninst_eval_manu
  StrCmp $0 "" desk2d_preuninst_eval_manu
  Push $0
  Call un.Desk2DNormalizeDir
  Pop $0
  StrCmp $0 "" desk2d_preuninst_eval_manu
  StrCpy $3 "1"
  IfFileExists "$INSTDIR\*.*" desk2d_preuninst_uninst_exists
  IfFileExists "$0\*.*" desk2d_preuninst_eval_manu
  StrCmp $0 $1 0 desk2d_preuninst_eval_manu
  StrCpy $Desk2DUninstOwnsReg "1"
  Goto desk2d_preuninst_eval_manu
desk2d_preuninst_uninst_exists:
  Push $0
  Push $1
  Call un.Desk2DIsSameInstallDir
  Pop $2
  StrCmp $2 "1" 0 desk2d_preuninst_eval_manu
  StrCpy $Desk2DUninstOwnsReg "1"

desk2d_preuninst_eval_manu:
  ; 4b. Evaluate SHCTX MANUPRODUCTKEY -> $Desk2DUninstOwnsManu (and fallback for OwnsReg if $3=="0")
  ClearErrors
  ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" ""
  IfErrors desk2d_preuninst_eval_ustr
  StrCmp $0 "" desk2d_preuninst_eval_ustr
  Push $0
  Call un.Desk2DNormalizeDir
  Pop $0
  StrCmp $0 "" desk2d_preuninst_eval_ustr
  IfFileExists "$INSTDIR\*.*" desk2d_preuninst_manu_exists
  IfFileExists "$0\*.*" desk2d_preuninst_manu_done
  StrCmp $0 $1 desk2d_preuninst_manu_yes desk2d_preuninst_manu_done
desk2d_preuninst_manu_exists:
  Push $0
  Push $1
  Call un.Desk2DIsSameInstallDir
  Pop $2
  StrCmp $2 "1" desk2d_preuninst_manu_yes desk2d_preuninst_manu_done
desk2d_preuninst_manu_yes:
  StrCpy $Desk2DUninstOwnsManu "1"
  StrCmp $3 "0" 0 desk2d_preuninst_manu_done
  StrCpy $Desk2DUninstOwnsReg "1"
desk2d_preuninst_manu_done:
  ; MANUPRODUCTKEY was non-empty -> do not fall through to UninstallString fallback
  StrCpy $3 "1"

desk2d_preuninst_eval_ustr:
  ; 4c. Only if BOTH InstallLocation and MANUPRODUCTKEY were empty ($3 == "0"), check UninstallString parent dir
  StrCmp $3 "0" 0 desk2d_preuninst_eval_appdata
  ClearErrors
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "UninstallString"
  IfErrors desk2d_preuninst_eval_appdata
  StrCmp $0 "" desk2d_preuninst_eval_appdata
  Push $0
  Call un.Desk2DExtractParentDir
  Pop $0
  StrCmp $0 "" desk2d_preuninst_eval_appdata
  IfFileExists "$INSTDIR\*.*" desk2d_preuninst_ustr_exists
  IfFileExists "$0\*.*" desk2d_preuninst_eval_appdata
  StrCmp $0 $1 0 desk2d_preuninst_eval_appdata
  StrCpy $Desk2DUninstOwnsReg "1"
  Goto desk2d_preuninst_eval_appdata
desk2d_preuninst_ustr_exists:
  Push $0
  Push $1
  Call un.Desk2DIsSameInstallDir
  Pop $2
  StrCmp $2 "1" 0 desk2d_preuninst_eval_appdata
  StrCpy $Desk2DUninstOwnsReg "1"

desk2d_preuninst_eval_appdata:
  ; 4d. Allow shared AppData deletion ONLY with positive ownership AND strict opposite-scope
  ; absence (via un.Desk2DIsOtherScopeClear, which fails closed on ANY unreadable registry error
  ; != ERROR_FILE_NOT_FOUND AND is re-verified again before & after atomic stage-rename inside
  ; un.Desk2DSafeDeleteAppDataDir for cross-account race safety!).
  StrCmp $Desk2DUninstOwnsReg "1" 0 desk2d_preuninst_maint_ver_chk
  Call un.Desk2DIsOtherScopeClear
  Pop $0
  StrCmp $0 "1" 0 desk2d_preuninst_maint_ver_chk
  StrCpy $Desk2DUninstCanDeleteAppData "1"

desk2d_preuninst_maint_ver_chk:
  ; Step 5 (under ALL locks, BEFORE any file or registry deletion):
  ; When launched by PageLeaveReinstall (/DESK2D_MAINT_UNINST), verify that this $INSTDIR STILL
  ; owns the active registry entry AND that live DisplayVersion STILL matches /DESK2D_MAINT_VER=.
  ; If a newer version replaced the installation while PageReinstall sat open, exit 78 BEFORE
  ; deleting a single file or registry key!
  StrCmp $Desk2DMaintUninst "1" 0 desk2d_preuninst_owns_done
  StrCmp $Desk2DUninstOwnsReg "1" 0 desk2d_preuninst_maint_stale
  StrCmp $Desk2DMaintExpectedVer "" desk2d_preuninst_maint_stale
  ClearErrors
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  IfErrors desk2d_preuninst_maint_empty_live
  StrCmp $0 "" desk2d_preuninst_maint_empty_live
  StrCmp $Desk2DMaintExpectedVer "__EMPTY__" desk2d_preuninst_maint_stale
  StrCmpS $0 $Desk2DMaintExpectedVer desk2d_preuninst_owns_done desk2d_preuninst_maint_stale
desk2d_preuninst_maint_empty_live:
  StrCmp $Desk2DMaintExpectedVer "__EMPTY__" desk2d_preuninst_owns_done desk2d_preuninst_maint_stale
desk2d_preuninst_maint_stale:
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  Call un.Desk2DReleaseUninstLock
  SetErrorLevel 78
  Quit

desk2d_preuninst_owns_done:
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  Goto desk2d_preuninstall_lock_done

desk2d_preuninstall_reg_fail:
  Pop $5
  Pop $4
desk2d_preuninstall_mtx_err:
  Call un.Desk2DReleaseUninstLock
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D uninstall: cross-installer mutex busy or unavailable")'
  IfSilent desk2d_preuninstall_lock_abort
  StrCmp $Desk2DUninstIsPassive "1" desk2d_preuninstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D installer, updater, or uninstaller is already running (or the synchronization lock could not be acquired).$\r$\n$\r$\nPlease wait for it to finish before uninstalling Desk2D."
  Goto desk2d_preuninstall_lock_abort

desk2d_preuninstall_msi_busy:
  Call un.Desk2DReleaseUninstLock
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D uninstall: deferred because Windows Installer is active")'
  IfSilent desk2d_preuninstall_lock_abort
  StrCmp $Desk2DUninstIsPassive "1" desk2d_preuninstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Windows Installer session is currently running on this machine.$\r$\n$\r$\nPlease wait for it to finish before uninstalling Desk2D."
  Goto desk2d_preuninstall_lock_abort

desk2d_preuninstall_lock_err:
  Call un.Desk2DReleaseUninstLock
  IntCmp $2 32 desk2d_preuninstall_lock_busy
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D uninstall: access denied locking installation folder")'
  IfSilent desk2d_preuninstall_lock_abort
  StrCmp $Desk2DUninstIsPassive "1" desk2d_preuninstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Desk2D could not lock its installation folder for uninstalling (access denied).$\r$\n$\r$\nPlease re-run the uninstaller with permission to modify this folder."
  Goto desk2d_preuninstall_lock_abort

desk2d_preuninstall_lock_busy:
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D uninstall: installation folder lock busy")'
  IfSilent desk2d_preuninstall_lock_abort
  StrCmp $Desk2DUninstIsPassive "1" desk2d_preuninstall_passive_quit
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D installer or updater is currently running.$\r$\n$\r$\nPlease wait for it to finish before uninstalling."
  Goto desk2d_preuninstall_lock_abort

desk2d_preuninstall_passive_quit:
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  SetErrorLevel 2
  Quit

desk2d_preuninstall_lock_abort:
  Pop $3
  Pop $2
  Pop $1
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

; Strictly checks that NO Desk2D installation exists in the specified hive root (-2147483646 HKLM
; or -2147483647 HKCU). Uses explicit RegOpenKeyExW + RegQueryValueExW and returns "1" ONLY when
; UninstallString, InstallLocation, and MANUPRODUCTKEY are positively confirmed absent with
; ERROR_FILE_NOT_FOUND (2). Any unreadable key/value (e.g. ERROR_ACCESS_DENIED) fails closed ("0").
; Stack in:  Push regRoot; Call un.Desk2DIsOppositeHiveAbsent; Pop $absent
; Preserves $0-$4.
Function un.Desk2DIsOppositeHiveAbsent
  Exch $0 ; regRoot
  Push $1 ; hKey
  Push $2 ; rc
  Push $3 ; sam
  Push $4 ; root saved

  StrCpy $4 $0
  StrCpy $3 $Desk2DUninstSam

  ; 1. Check $Desk2DUninstKeyPath (UninstallString & InstallLocation)
  StrCpy $1 "0"
  System::Call 'advapi32::RegOpenKeyExW(p r4, w "$Desk2DUninstKeyPath", i 0, i r3, *p .r1) i .r2'
  IntCmp $2 2 desk2d_opp_chk_manu ; ERROR_FILE_NOT_FOUND -> positively absent
  IntCmp $2 0 0 desk2d_opp_present desk2d_opp_present ; unreadable -> fail closed
  System::Call 'advapi32::RegQueryValueExW(p r1, w "UninstallString", p 0, p 0, p 0, *i .r0) i .r2'
  IntCmp $2 2 0 desk2d_opp_close_present desk2d_opp_close_present
  System::Call 'advapi32::RegQueryValueExW(p r1, w "InstallLocation", p 0, p 0, p 0, *i .r0) i .r2'
  IntCmp $2 2 0 desk2d_opp_close_present desk2d_opp_close_present
  System::Call 'advapi32::RegCloseKey(p r1)'
  StrCpy $1 "0"

desk2d_opp_chk_manu:
  ; 2. Check $Desk2DManuKeyPath default value ""
  System::Call 'advapi32::RegOpenKeyExW(p r4, w "$Desk2DManuKeyPath", i 0, i r3, *p .r1) i .r2'
  IntCmp $2 2 desk2d_opp_absent ; ERROR_FILE_NOT_FOUND -> positively absent
  IntCmp $2 0 0 desk2d_opp_present desk2d_opp_present
  System::Call 'advapi32::RegQueryValueExW(p r1, w "", p 0, p 0, p 0, *i .r0) i .r2'
  System::Call 'advapi32::RegCloseKey(p r1)'
  StrCpy $1 "0"
  IntCmp $2 2 desk2d_opp_absent desk2d_opp_present desk2d_opp_present

desk2d_opp_close_present:
  System::Call 'advapi32::RegCloseKey(p r1)'
desk2d_opp_present:
  StrCpy $0 "0"
  Goto desk2d_opp_done
desk2d_opp_absent:
  StrCpy $0 "1"
desk2d_opp_done:
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Returns "1" iff (for INSTALLMODE=="both") the opposite scope (HKLM vs HKCU) has BOTH no live
; Desk2D installer/uninstaller (checked FIRST) AND no Desk2D installation (checked SECOND via
; un.Desk2DIsOppositeHiveAbsent). Because an installer always writes UNINSTKEY BEFORE deleting
; its live PID from Desk2D_NsisActive, checking HasLiveNsisInRoot FIRST (at t1) followed by
; IsOppositeHiveAbsent SECOND (at t2 > t1) prevents missing an install that completes between the
; two reads. Note: Section Uninstall sets SetShellVarContext current before AppData cleanup, so
; $APPDATA/$LOCALAPPDATA belong exclusively to the running account's own user profile (exact HKCU).
; Stack out: "1" if clear, "0" if surviving/active/uncertain. Preserves $0-$1.
Function un.Desk2DIsOtherScopeClear
  Push $0
  Push $1
  StrCmp $Desk2DIsBothMode "1" 0 desk2d_osc_yes
  StrCmp $Desk2DUninstIsAllUsers "1" desk2d_osc_chk_hkcu
  ; Active scope is CurrentUser -> require no live HKLM installer FIRST, then HKLM positively absent
  Push "-2147483646" ; HKLM
  Call un.Desk2DHasLiveNsisInRoot
  Pop $0
  StrCmp $0 "0" 0 desk2d_osc_no
  Push "-2147483646" ; HKLM
  Call un.Desk2DIsOppositeHiveAbsent
  Pop $0
  StrCmp $0 "1" desk2d_osc_yes desk2d_osc_no
desk2d_osc_chk_hkcu:
  ; Active scope is AllUsers -> require no live HKCU installer FIRST, then HKCU positively absent
  Push "-2147483647" ; HKCU
  Call un.Desk2DHasLiveNsisInRoot
  Pop $0
  StrCmp $0 "0" 0 desk2d_osc_no
  Push "-2147483647" ; HKCU
  Call un.Desk2DIsOppositeHiveAbsent
  Pop $0
  StrCmp $0 "1" desk2d_osc_yes desk2d_osc_no
desk2d_osc_no:
  StrCpy $0 "0"
  Goto desk2d_osc_done
desk2d_osc_yes:
  StrCpy $0 "1"
desk2d_osc_done:
  Pop $1
  Exch $0
FunctionEnd

; Cross-account race-safe AppData directory deletion using atomic stage-rename + post-rename
; linearization re-verification:
;   1. Verify un.Desk2DIsOtherScopeClear == "1" BEFORE touching the directory.
;   2. Atomically rename <dir> -> <dir>.d2ddel_<PID> (MoveFileExW, flags=0). If rename fails
;      (e.g. another process holds a file open), abort deletion safely without removing anything.
;   3. Re-verify un.Desk2DIsOtherScopeClear == "1" AFTER the rename (live-check FIRST, then
;      absent-check SECOND):
;      - If an opposite-scope install (even under a different Windows account!) started or finished
;        before or during the rename, atomically restore <dir>.d2ddel_<PID> -> <dir>; if restore
;        fails (e.g. a concurrent launch recreated <dir>), keep <dir>.d2ddel_<PID> intact and
;        surface the recovery path to the user (never silently drop or delete it!).
;      - Only if the opposite scope is STILL positively absent does RmDir /r delete the staged path
;        (which can never collide with a new <dir> created by a subsequent install).
; Stack in: Push dirPath; Call un.Desk2DSafeDeleteAppDataDir. Preserves $0-$3.
Function un.Desk2DSafeDeleteAppDataDir
  Exch $0 ; dirPath
  Push $1 ; stagedPath
  Push $2 ; pid / rc
  Push $3 ; scratch

  StrCmp $0 "" desk2d_sdel_done
  IfFileExists "$0\*.*" 0 desk2d_sdel_done

  ; Step 1: Pre-check opposite scope clear
  Call un.Desk2DIsOtherScopeClear
  Pop $3
  StrCmp $3 "1" 0 desk2d_sdel_done

  ; Step 2: Atomic single-volume stage rename to per-PID path
  System::Call 'kernel32::GetCurrentProcessId() i .r2'
  StrCpy $1 "$0.d2ddel_$2"
  System::Call 'kernel32::MoveFileExW(w r0, w r1, i 0) i .r3'
  IntCmp $3 0 desk2d_sdel_done

  ; Step 3: Post-rename linearization re-check (HasLiveNsisInRoot FIRST, then IsOppositeHiveAbsent)
  Call un.Desk2DIsOtherScopeClear
  Pop $3
  StrCmp $3 "1" desk2d_sdel_commit

  ; Opposite-scope install appeared concurrently -> restore original directory safely!
  System::Call 'kernel32::MoveFileExW(w r1, w r0, i 0) i .r3'
  IntCmp $3 0 0 desk2d_sdel_done desk2d_sdel_done
  ; Restore rename failed (e.g. concurrent launch recreated $0): preserve $1 on disk, persist a
  ; durable recovery record (HKCU registry preserving prior entries; only ERROR_FILE_NOT_FOUND
  ; takes the fresh-write path, while unreadable/non-REG_SZ/over-cap entries stay untouched and
  ; route to a UTF-16LE BOM-verified recovery log opened via ntdll::NtCreateFile anchored to a
  ; verified directory handle — $WINDIR\Logs\Desk2D when elevated, $TEMP when non-elevated; if
  ; BOTH fail, set exit code 79!), and inform interactive users without blocking /S or /P runs.
  Push $4 ; hKey
  Push $5 ; rc / regType
  Push $6 ; cbData
  StrCpy $4 "0"
  ; HKEY_CURRENT_USER = -2147483647, SAM = $Desk2DUninstSam (KEY_QUERY_VALUE | WOW64 view)
  System::Call 'advapi32::RegOpenKeyExW(p -2147483647, w "Software\Desk2D", i 0, i $Desk2DUninstSam, *p .r4) i .r5'
  IntCmp $5 2 desk2d_sdel_reg_pop_fresh
  IntCmp $5 0 0 desk2d_sdel_reg_pop_fb desk2d_sdel_reg_pop_fb
  StrCpy $5 0
  StrCpy $6 0
  System::Call 'advapi32::RegQueryValueExW(p r4, w "LastAppDataRecoveryPath", p 0, *i .r5, p 0, *i .r6) i .r2'
  System::Call 'advapi32::RegCloseKey(p r4)'
  IntCmp $2 2 desk2d_sdel_reg_pop_fresh
  IntCmp $2 0 0 desk2d_sdel_reg_pop_fb desk2d_sdel_reg_pop_fb
  ; Require REG_SZ (1) and byte length <= 2002 (<= 1000 WCHARs + NUL) before reading into NSIS var.
  IntCmp $5 1 0 desk2d_sdel_reg_pop_fb desk2d_sdel_reg_pop_fb
  IntCmp $6 2002 0 0 desk2d_sdel_reg_pop_fb
  Pop $6
  Pop $5
  Pop $4

  ClearErrors
  ReadRegStr $3 HKCU "Software\Desk2D" "LastAppDataRecoveryPath"
  IfErrors desk2d_sdel_fallback_file
  StrCmp $3 "" desk2d_sdel_reg_fresh
  StrCmp $3 $1 desk2d_sdel_reg_write
  Push $4
  StrLen $2 $3
  StrLen $4 $1
  IntOp $2 $2 + 1
  IntOp $2 $2 + $4
  Pop $4
  ; Preserve existing registry value intact and route to UTF-16LE fallback log if combined > 1000 chars.
  IntCmp $2 1000 0 0 desk2d_sdel_fallback_file
  StrCpy $3 "$3;$1"
  Goto desk2d_sdel_reg_write
desk2d_sdel_reg_pop_fresh:
  Pop $6
  Pop $5
  Pop $4
desk2d_sdel_reg_fresh:
  StrCpy $3 $1
desk2d_sdel_reg_write:
  ClearErrors
  WriteRegStr HKCU "Software\Desk2D" "LastAppDataRecoveryPath" "$3"
  IfErrors desk2d_sdel_fallback_file desk2d_sdel_diag_done

desk2d_sdel_reg_pop_fb:
  Pop $6
  Pop $5
  Pop $4

desk2d_sdel_fallback_file:
  ; Reparse-safe, directory-handle-anchored UTF-16LE fallback log (lossless for non-ACP Unicode
  ; paths; elevated runs write ONLY to trusted admin-owned $WINDIR\Logs\Desk2D, never user $TEMP;
  ; non-elevated runs write to $TEMP; dedicated filename avoids mixing with legacy ANSI logs).
  Push $4 ; pBuf (64-byte scratch for BY_HANDLE_FILE_INFORMATION / BOM)
  Push $5 ; rc / byte length / size
  Push $6 ; bytes transferred / err
  Push $7 ; hDir
  Push $8 ; pName (UTF-16LE "desk2d-appdata-recovery-u16.log")
  Push $9 ; pUs (UNICODE_STRING)
  Push $R0 ; pOa (OBJECT_ATTRIBUTES)
  Push $R1 ; pIosb (IO_STATUS_BLOCK)
  Push $R2 ; verified target recovery directory
  StrCpy $2 "-1"
  StrCpy $7 "-1"
  StrCpy $4 "0"
  StrCpy $8 "0"
  StrCpy $9 "0"
  StrCpy $R0 "0"
  StrCpy $R1 "0"
  StrCpy $R2 ""

  ; Fail closed on elevation/account lookup errors -> require trusted elevated dir unless confirmed non-elevated.
  Call un.Desk2DIsElevatedProcess
  Pop $5
  UserInfo::GetAccountType
  Pop $6
  StrCmp $5 "0" 0 desk2d_sdel_fb_elev_dir
  StrCmp $6 "Admin" desk2d_sdel_fb_elev_dir
  StrCmp $6 "" desk2d_sdel_fb_elev_dir
  ; Confirmed non-elevated standard user -> use $TEMP after verifying zero reparse points.
  StrCpy $R2 "$TEMP"
  Push $R2
  Call un.Desk2DHasReparsePointInPath
  Pop $5
  StrCmp $5 "0" desk2d_sdel_fb_open_dir desk2d_sdel_file_fail

desk2d_sdel_fb_elev_dir:
  ; Elevated/Admin: require admin-only $WINDIR\Logs\Desk2D (zero non-admin write/reparse bits along chain).
  Push "$WINDIR\Logs"
  Call un.Desk2DIsTrustedElevatedDir
  Pop $5
  StrCmp $5 "1" 0 desk2d_sdel_file_fail
  System::Call 'kernel32::CreateDirectoryW(w "$WINDIR\Logs\Desk2D", p 0) i .r5 ?e'
  Pop $6
  IntCmp $5 0 0 desk2d_sdel_fb_chk_sub desk2d_sdel_fb_chk_sub
  IntCmp $6 183 desk2d_sdel_fb_chk_sub desk2d_sdel_file_fail desk2d_sdel_file_fail
desk2d_sdel_fb_chk_sub:
  StrCpy $R2 "$WINDIR\Logs\Desk2D"
  Push $R2
  Call un.Desk2DIsTrustedElevatedDir
  Pop $5
  StrCmp $5 "1" 0 desk2d_sdel_file_fail

desk2d_sdel_fb_open_dir:
  ; Open verified directory handle hDir with FILE_LIST_DIRECTORY(1)|FILE_READ_ATTRIBUTES(0x80)=0x81,
  ; share=R|W|D (7), OPEN_EXISTING (3), FILE_FLAG_BACKUP_SEMANTICS|FILE_FLAG_OPEN_REPARSE_POINT (0x02200000).
  System::Call 'kernel32::CreateFileW(w R2, i 0x00000081, i 7, p 0, i 3, i 0x02200000, p 0) p .r7'
  StrCmp $7 "-1" desk2d_sdel_file_fail
  StrCmp $7 "0" desk2d_sdel_file_fail

  System::Alloc 64
  Pop $4
  StrCmp $4 "0" desk2d_sdel_file_fail
  StrCmp $4 "" desk2d_sdel_file_fail

  ; Verify hDir itself is a directory (0x0010) and NOT a reparse point (0x0400).
  System::Call 'kernel32::GetFileInformationByHandle(p r7, p r4) i .r6'
  IntCmp $6 0 desk2d_sdel_file_fail
  System::Call '*$4(&i4 .r5)'
  IntOp $6 $5 & 0x0010
  IntCmp $6 0 desk2d_sdel_file_fail
  IntOp $6 $5 & 0x0400
  IntCmp $6 0 0 desk2d_sdel_file_fail desk2d_sdel_file_fail

  ; Anchor the file open directly to RootDirectory = hDir via ntdll::NtCreateFile so parent path
  ; resolution is never re-traversed after hDir validation.
  ; Allocate inline 64-WCHAR (128-byte) null-terminated UTF-16LE buffer (&w64) so $8 is a real PCWSTR.
  System::Call '*(&w64 "desk2d-appdata-recovery-u16.log") p .r8'
  StrCmp $8 "0" desk2d_sdel_file_fail
  StrCmp $8 "" desk2d_sdel_file_fail
  System::Alloc 16
  Pop $9
  StrCmp $9 "0" desk2d_sdel_file_fail
  StrCmp $9 "" desk2d_sdel_file_fail
  System::Call 'ntdll::RtlInitUnicodeString(p r9, p r8)'
  !if ${NSIS_PTR_SIZE} == 8
    System::Call '*(i 48, i 0, p r7, p r9, i 0x40, i 0, p 0, p 0) p .R0'
  !else
    System::Call '*(i 24, p r7, p r9, i 0x40, p 0, p 0) p .R0'
  !endif
  StrCmp $R0 "0" desk2d_sdel_file_fail
  StrCmp $R0 "" desk2d_sdel_file_fail
  System::Alloc 32
  Pop $R1
  StrCmp $R1 "0" desk2d_sdel_file_fail
  StrCmp $R1 "" desk2d_sdel_file_fail

  ; DesiredAccess: GENERIC_READ(0x80000000)|GENERIC_WRITE(0x40000000)|SYNCHRONIZE(0x100000) = 0xC0100000
  ; (satisfies ReadFile BOM check, SetFilePointerEx+WriteFile, and Microsoft's documented GENERIC_WRITE
  ; requirement for FlushFileBuffers).
  ; ShareAccess: FILE_SHARE_READ (1), CreateDisposition: FILE_OPEN_IF (3),
  ; CreateOptions: FILE_SYNCHRONOUS_IO_NONALERT(0x20)|FILE_NON_DIRECTORY_FILE(0x40)|FILE_OPEN_REPARSE_POINT(0x200000) = 0x00200060.
  StrCpy $2 "0"
  System::Call 'ntdll::NtCreateFile(*p .r2, i 0xC0100000, p R0, p R1, p 0, i 0x80, i 1, i 3, i 0x00200060, p 0, i 0) i .r5'
  IntCmp $5 0 0 desk2d_sdel_file_fail desk2d_sdel_file_fail
  StrCmp $2 "-1" desk2d_sdel_file_fail
  StrCmp $2 "0" desk2d_sdel_file_fail

  ; Verify opened handle is a regular file (NOT directory 0x0010, NOT reparse point 0x0400).
  System::Call 'kernel32::GetFileInformationByHandle(p r2, p r4) i .r6'
  IntCmp $6 0 desk2d_sdel_file_fail
  System::Call '*$4(&i4 .r5)'
  IntOp $6 $5 & 0x0410
  IntCmp $6 0 0 desk2d_sdel_file_fail desk2d_sdel_file_fail

  ; On empty file write UTF-16LE BOM (0xFEFF); on non-empty file verify even size >= 2 and BOM == 0xFEFF
  ; so we never silently produce a mixed-encoding recovery log.
  System::Call 'kernel32::GetFileSizeEx(p r2, *l .r5) i .r6'
  IntCmp $6 0 desk2d_sdel_file_fail
  StrCmp $5 "0" desk2d_sdel_write_bom
  System::Int64Op $5 & 1
  Pop $6
  StrCmp $6 "0" 0 desk2d_sdel_file_fail
  System::Int64Op $5 < 2
  Pop $6
  StrCmp $6 "0" 0 desk2d_sdel_file_fail
  System::Call 'kernel32::ReadFile(p r2, p r4, i 2, *i .r6, p 0) i .r5'
  IntCmp $5 0 desk2d_sdel_file_fail
  IntCmp $6 2 0 desk2d_sdel_file_fail desk2d_sdel_file_fail
  System::Call '*$4(&i2 .r5)'
  IntOp $5 $5 & 0xFFFF
  IntCmp $5 0xFEFF desk2d_sdel_write_line desk2d_sdel_file_fail desk2d_sdel_file_fail

desk2d_sdel_write_bom:
  System::Call '*$4(&i2 0xFEFF)'
  System::Call 'kernel32::WriteFile(p r2, p r4, i 2, *i .r6, p 0) i .r5'
  IntCmp $5 0 desk2d_sdel_file_fail
  IntCmp $6 2 0 desk2d_sdel_file_fail desk2d_sdel_file_fail

desk2d_sdel_write_line:
  ; Seek explicitly to EOF (FILE_END = 2) before appending $1 + CRLF in UTF-16LE, then FlushFileBuffers.
  System::Call 'kernel32::SetFilePointerEx(p r2, l 0, p 0, i 2) i .r3'
  IntCmp $3 0 desk2d_sdel_file_fail
  StrLen $5 $1
  IntOp $5 $5 * 2 ; UTF-16LE byte length of $1
  System::Call 'kernel32::WriteFile(p r2, w r1, i r5, *i .r6, p 0) i .r3'
  IntCmp $3 0 desk2d_sdel_file_fail
  IntCmp $6 $5 0 desk2d_sdel_file_fail desk2d_sdel_file_fail
  System::Call 'kernel32::WriteFile(p r2, w "$\r$\n", i 4, *i .r6, p 0) i .r3'
  IntCmp $3 0 desk2d_sdel_file_fail
  IntCmp $6 4 0 desk2d_sdel_file_fail desk2d_sdel_file_fail
  System::Call 'kernel32::FlushFileBuffers(p r2) i .r3'
  IntCmp $3 0 desk2d_sdel_file_fail

  System::Free $R1
  System::Free $R0
  System::Free $9
  System::Free $8
  System::Free $4
  System::Call 'kernel32::CloseHandle(p r2)'
  System::Call 'kernel32::CloseHandle(p r7)'
  Pop $R2
  Pop $R1
  Pop $R0
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Goto desk2d_sdel_diag_done

desk2d_sdel_file_fail:
  StrCmp $R1 "0" desk2d_sdel_ff_oa
  StrCmp $R1 "" desk2d_sdel_ff_oa
  System::Free $R1
desk2d_sdel_ff_oa:
  StrCmp $R0 "0" desk2d_sdel_ff_us
  StrCmp $R0 "" desk2d_sdel_ff_us
  System::Free $R0
desk2d_sdel_ff_us:
  StrCmp $9 "0" desk2d_sdel_ff_nm
  StrCmp $9 "" desk2d_sdel_ff_nm
  System::Free $9
desk2d_sdel_ff_nm:
  StrCmp $8 "0" desk2d_sdel_ff_buf
  StrCmp $8 "" desk2d_sdel_ff_buf
  System::Free $8
desk2d_sdel_ff_buf:
  StrCmp $4 "0" desk2d_sdel_ff_cl
  StrCmp $4 "" desk2d_sdel_ff_cl
  System::Free $4
desk2d_sdel_ff_cl:
  StrCmp $2 "-1" desk2d_sdel_ff_dir
  StrCmp $2 "0" desk2d_sdel_ff_dir
  System::Call 'kernel32::CloseHandle(p r2)'
desk2d_sdel_ff_dir:
  StrCmp $7 "-1" desk2d_sdel_ff_pop
  StrCmp $7 "0" desk2d_sdel_ff_pop
  System::Call 'kernel32::CloseHandle(p r7)'
desk2d_sdel_ff_pop:
  Pop $R2
  Pop $R1
  Pop $R0
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  ; Neither HKCU registry nor UTF-16LE fallback log could record the preserved path -> nonzero exit!
  SetErrorLevel 79

desk2d_sdel_diag_done:
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D uninstall: preserved AppData at $1")'
  IfSilent desk2d_sdel_done
  StrCmp $Desk2DUninstIsPassive "1" desk2d_sdel_done
  MessageBox MB_OK|MB_ICONINFORMATION /SD IDOK \
    "Another Desk2D installation became active while cleaning up app data.$\r$\n$\r$\nYour previous app data was preserved safely at:$\r$\n$1"
  Goto desk2d_sdel_done

desk2d_sdel_commit:
  RmDir /r "$1"

desk2d_sdel_done:
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Supported synchronous uninstall entry point for unattended automation:
;   Desk2D-setup.exe /DESK2D_UNINSTALL [/AllUsers|/CurrentUser] [/S|/P] [/DELETEAPPDATA]
; Unlike running uninstall.exe without `_?=` (which detaches via NSIS's %TEMP% bootstrap and returns
; 0 before the worker finishes), this macro verifies & FILE_SHARE_READ-pins the registered
; uninstall.exe against Desk2DMaintUninstSha256, runs it synchronously with `_?=$0`, cleans up the
; leftover uninstall.exe + empty install folder on success/79, and forwards the worker's exact exit
; code (including 79 if AppData recovery diagnostics failed) directly to the caller.
!macro Desk2DRunSyncUninstall
  InitPluginsDir
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4 ; $4 = "1" if elevated/Admin, else "0"

  ; Fail closed on elevation/account lookup errors; never spawn an HKCU uninstaller while elevated.
  StrCpy $4 "0"
  Call Desk2DIsElevatedProcess
  Pop $1
  StrCmp $1 "2" desk2d_syncun_fail
  UserInfo::GetAccountType
  Pop $2
  StrCmp $2 "" desk2d_syncun_fail

  ; In `both` mode, enforce that an explicitly requested exact standalone /AllUsers or /CurrentUser
  ; switch matches $MultiUser.InstallMode (never silently fall back to the opposite scope).
  !if "${INSTALLMODE}" == "both"
    Push "/AllUsers"
    Call Desk2DHasExactCmdSwitch
    Pop $3
    StrCmp $3 "1" 0 desk2d_syncun_chk_cu_arg
    StrCmp $MultiUser.InstallMode "AllUsers" 0 desk2d_syncun_fail
  desk2d_syncun_chk_cu_arg:
    Push "/CurrentUser"
    Call Desk2DHasExactCmdSwitch
    Pop $3
    StrCmp $3 "1" 0 desk2d_syncun_after_scope_args
    StrCmp $MultiUser.InstallMode "CurrentUser" 0 desk2d_syncun_fail
  desk2d_syncun_after_scope_args:
  !endif

  StrCmp $1 "1" desk2d_syncun_chk_elev
  StrCmp $2 "Admin" desk2d_syncun_chk_elev desk2d_syncun_resolve

desk2d_syncun_chk_elev:
  StrCpy $4 "1"
  !if "${INSTALLMODE}" == "currentUser"
    Goto desk2d_syncun_fail
  !else if "${INSTALLMODE}" == "both"
    StrCmp $MultiUser.InstallMode "AllUsers" 0 desk2d_syncun_fail
  !endif

desk2d_syncun_resolve:
  ClearErrors
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "InstallLocation"
  IfErrors desk2d_syncun_try_manu
  StrCmp $0 "" desk2d_syncun_try_manu desk2d_syncun_norm
desk2d_syncun_try_manu:
  ClearErrors
  ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" ""
  IfErrors desk2d_syncun_try_ustr
  StrCmp $0 "" desk2d_syncun_try_ustr desk2d_syncun_norm
desk2d_syncun_try_ustr:
  ClearErrors
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "UninstallString"
  IfErrors desk2d_syncun_fail
  StrCmp $0 "" desk2d_syncun_fail
  Push $0
  Call Desk2DExtractParentDir
  Pop $0
desk2d_syncun_norm:
  Push $0
  Call Desk2DNormalizeDir
  Pop $0
  StrCmp $0 "" desk2d_syncun_fail
  Push $0
  Call Desk2DIsAbsoluteDriveDir
  Pop $3
  StrCmp $3 "1" 0 desk2d_syncun_fail
  Push $0
  Call Desk2DHasReparsePointInPath
  Pop $3
  StrCmp $3 "0" 0 desk2d_syncun_fail
  StrCmp $4 "1" 0 desk2d_syncun_verify_exe
  Push $0
  Call Desk2DIsTrustedElevatedDir
  Pop $3
  StrCmp $3 "1" 0 desk2d_syncun_fail

desk2d_syncun_verify_exe:
  ClearErrors
  ReadRegDWORD $3 SHCTX "${UNINSTKEY}" "Desk2DMaintProto"
  IfErrors desk2d_syncun_fail
  IntCmp $3 2 0 desk2d_syncun_fail desk2d_syncun_fail
  ; Require Desk2DMaintProtoVer == live DisplayVersion (consistent with PageLeaveReinstall).
  ClearErrors
  ReadRegStr $2 SHCTX "${UNINSTKEY}" "DisplayVersion"
  IfErrors desk2d_syncun_fail
  StrCmp $2 "" desk2d_syncun_fail
  ClearErrors
  ReadRegStr $3 SHCTX "${UNINSTKEY}" "Desk2DMaintProtoVer"
  IfErrors desk2d_syncun_fail
  StrCmpS $3 $2 0 desk2d_syncun_fail
  ClearErrors
  ReadRegStr $3 SHCTX "${UNINSTKEY}" "Desk2DMaintUninstSha256"
  IfErrors desk2d_syncun_fail
  Push $3
  Call Desk2DIsValidSha256
  Pop $2
  StrCmp $2 "1" 0 desk2d_syncun_fail

  StrCpy $Desk2DMaintPinHandle "0"
  Push "$0\uninstall.exe"
  Call Desk2DHashAndPinFileSha256
  Pop $2 ; actual SHA-256
  Pop $Desk2DMaintPinHandle
  StrCmp $Desk2DMaintPinHandle "0" desk2d_syncun_fail
  StrCmp $Desk2DMaintPinHandle "-1" desk2d_syncun_fail
  StrCmpS $2 $3 desk2d_syncun_build_cmd
  System::Call 'kernel32::CloseHandle(p $Desk2DMaintPinHandle)'
  StrCpy $Desk2DMaintPinHandle "0"
  Goto desk2d_syncun_fail

desk2d_syncun_build_cmd:
  StrCpy $1 '$\"$0\uninstall.exe$\"'
  !if "${INSTALLMODE}" == "both"
    ${If} $MultiUser.InstallMode == "AllUsers"
      StrCpy $1 "$1 /AllUsers"
    ${Else}
      StrCpy $1 "$1 /CurrentUser"
    ${EndIf}
  !endif
  IfSilent desk2d_syncun_add_s
  StrCmp $PassiveMode 1 0 desk2d_syncun_chk_appdata
  StrCpy $1 "$1 /P"
  Goto desk2d_syncun_chk_appdata
desk2d_syncun_add_s:
  StrCpy $1 "$1 /S"
desk2d_syncun_chk_appdata:
  ; Require exact standalone /DELETEAPPDATA switch (rejects /DELETEAPPDATA=false etc.).
  Push "/DELETEAPPDATA"
  Call Desk2DHasExactCmdSwitch
  Pop $2
  StrCmp $2 "1" 0 +2
    StrCpy $1 "$1 /DELETEAPPDATA"
  StrCpy $1 "$1 _?=$0"

  StrCpy $2 ""
  ClearErrors
  ExecWait '$1' $2
  ${If} ${Errors}
    StrCpy $3 "1"
  ${Else}
    StrCpy $3 "0"
  ${EndIf}
  StrCmp $Desk2DMaintPinHandle "0" desk2d_syncun_pin_closed
  StrCmp $Desk2DMaintPinHandle "-1" desk2d_syncun_pin_closed
  System::Call 'kernel32::CloseHandle(p $Desk2DMaintPinHandle)'
  StrCpy $Desk2DMaintPinHandle "0"
desk2d_syncun_pin_closed:
  StrCmp $3 "1" desk2d_syncun_exec_err
  IntCmp $2 0 desk2d_syncun_cleanup
  IntCmp $2 79 desk2d_syncun_cleanup desk2d_syncun_exit desk2d_syncun_exit

desk2d_syncun_cleanup:
  ; Lock-guarded post-uninstall cleanup of leftover $0\uninstall.exe + empty $0 (when using _?=).
  ; Explicitly initialize all cross-installer lock vars because .onInit runs before Section Install.
  StrCpy $Desk2DUserLockHandle "0"
  StrCpy $Desk2DNsisAdminNs "0"
  StrCpy $Desk2DNsisGlobalMutex "0"
  StrCpy $Desk2DNsisLocalMutex "0"
  StrCpy $Desk2DNsisRegRoot ""
  StrCpy $Desk2DNsisRegPid ""
  !if "${INSTALLMODE}" == "perMachine"
    StrCpy $Desk2DActiveHiveTag "HKLM"
  !else if "${INSTALLMODE}" == "both"
    ${If} $MultiUser.InstallMode == "AllUsers"
      StrCpy $Desk2DActiveHiveTag "HKLM"
    ${Else}
      StrCpy $Desk2DActiveHiveTag "HKCU"
    ${EndIf}
  !else
    StrCpy $Desk2DActiveHiveTag "HKCU"
  !endif
  Call Desk2DAcquireNsisMutex
  Pop $3
  StrCmp $3 "1" 0 desk2d_syncun_exit

  ; Bail if Windows Installer / WiX is active or installed.
  Call Desk2DHasWixOrMsiConflict
  Pop $3
  StrCmp $3 "0" 0 desk2d_syncun_cln_unlock

  ; Require CONFIRMED Win32 ERROR_FILE_NOT_FOUND (2) absence of UninstallString in our scope hive
  ; (never treat ERROR_ACCESS_DENIED or wrong-type errors as absence!).
  Push $5 ; hKey / hDirLock
  Push $6 ; sam / scratch
  Push $7 ; regRoot / pBuf
  StrCpy $5 "0"
  StrCpy $7 "-2147483647" ; HKEY_CURRENT_USER
  StrCmp $Desk2DActiveHiveTag "HKLM" 0 +2
    StrCpy $7 "-2147483646" ; HKEY_LOCAL_MACHINE
  !if "${ARCH}" == "x86"
    StrCpy $6 0x0201 ; KEY_QUERY_VALUE | KEY_WOW64_32KEY
  !else
    StrCpy $6 0x0101 ; KEY_QUERY_VALUE | KEY_WOW64_64KEY
  !endif
  System::Call 'advapi32::RegOpenKeyExW(p r7, w "${UNINSTKEY}", i 0, i r6, *p .r5) i .r3'
  IntCmp $3 2 desk2d_syncun_cln_reg_absent
  IntCmp $3 0 0 desk2d_syncun_cln_pop_unlock desk2d_syncun_cln_pop_unlock
  System::Call 'advapi32::RegQueryValueExW(p r5, w "UninstallString", p 0, p 0, p 0, p 0) i .r3'
  System::Call 'advapi32::RegCloseKey(p r5)'
  IntCmp $3 2 desk2d_syncun_cln_reg_absent desk2d_syncun_cln_pop_unlock desk2d_syncun_cln_pop_unlock

desk2d_syncun_cln_reg_absent:
  IfFileExists "$0\${MAINBINARYNAME}.exe" desk2d_syncun_cln_pop_unlock
  Push $0
  Call Desk2DHasReparsePointInPath
  Pop $3
  StrCmp $3 "0" 0 desk2d_syncun_cln_pop_unlock
  StrCmp $4 "1" 0 desk2d_syncun_cln_dirlock
  Push $0
  Call Desk2DIsTrustedElevatedDir
  Pop $3
  StrCmp $3 "1" 0 desk2d_syncun_cln_pop_unlock

desk2d_syncun_cln_dirlock:
  ; Acquire exclusive $0\desk2d.lck (FILE_FLAG_DELETE_ON_CLOSE | FILE_FLAG_OPEN_REPARSE_POINT | HIDDEN)
  ; so cleanup is serialized with PageLeaveReinstall and Rust recovery before deleting uninstall.exe.
  StrCpy $5 "-1"
  StrCpy $7 "0"
  System::Call 'kernel32::CreateFileW(w "$0\desk2d.lck", i 0x40010080, i 0, p 0, i 4, i 0x04200002, p 0) p .r5'
  StrCmp $5 "-1" desk2d_syncun_cln_pop_unlock
  StrCmp $5 "0" desk2d_syncun_cln_pop_unlock
  System::Alloc 64
  Pop $7
  StrCmp $7 "0" desk2d_syncun_cln_close_dl
  StrCmp $7 "" desk2d_syncun_cln_close_dl
  System::Call 'kernel32::GetFileInformationByHandle(p r5, p r7) i .r6'
  IntCmp $6 0 desk2d_syncun_cln_close_dl
  System::Call '*$7(&i4 .r3)'
  IntOp $6 $3 & 0x0410
  IntCmp $6 0 0 desk2d_syncun_cln_close_dl desk2d_syncun_cln_close_dl

  ; Under both scope lock and $0\desk2d.lck, re-verify app binary is absent and uninstall.exe is regular.
  IfFileExists "$0\${MAINBINARYNAME}.exe" desk2d_syncun_cln_close_dl
  System::Call 'kernel32::GetFileAttributesW(w "$0\uninstall.exe") i .r3'
  IntCmp $3 -1 desk2d_syncun_cln_rel_dl_rmdir
  IntOp $1 $3 & 0x0410
  IntCmp $1 0 0 desk2d_syncun_cln_close_dl desk2d_syncun_cln_close_dl
  Delete "$0\uninstall.exe"

desk2d_syncun_cln_rel_dl_rmdir:
  System::Free $7
  StrCpy $7 "0"
  ; Close $0\desk2d.lck (FILE_FLAG_DELETE_ON_CLOSE removes it atomically) BEFORE RMDir "$0".
  System::Call 'kernel32::CloseHandle(p r5)'
  StrCpy $5 "-1"
  RMDir "$0"
  Goto desk2d_syncun_cln_pop_unlock

desk2d_syncun_cln_close_dl:
  StrCmp $7 "0" desk2d_syncun_cln_cl_h
  StrCmp $7 "" desk2d_syncun_cln_cl_h
  System::Free $7
desk2d_syncun_cln_cl_h:
  StrCmp $5 "-1" desk2d_syncun_cln_pop_unlock
  StrCmp $5 "0" desk2d_syncun_cln_pop_unlock
  System::Call 'kernel32::CloseHandle(p r5)'
desk2d_syncun_cln_pop_unlock:
  Pop $7
  Pop $6
  Pop $5
desk2d_syncun_cln_unlock:
  Call Desk2DReleaseNsisMutex

desk2d_syncun_exit:
  Pop $4
  Pop $3
  StrCpy $0 $2
  Pop $2
  Pop $1
  SetErrorLevel $0
  Pop $0
  Quit

desk2d_syncun_exec_err:
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D sync-uninstall: ExecWait failed to launch uninstall.exe")'
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  SetErrorLevel 2
  Quit

desk2d_syncun_fail:
  System::Call 'kernel32::OutputDebugStringW(w "Desk2D sync-uninstall: preflight verification failed")'
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  SetErrorLevel 1
  Quit
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Release the cross-session directory lock AFTER all file and registry uninstall mutations
  ; complete; FILE_FLAG_DELETE_ON_CLOSE removes desk2d.lck atomically on CloseHandle so no
  ; explicit post-unlock Delete "$INSTDIR\desk2d.lck" ever touches $INSTDIR outside the lock.
  Call un.Desk2DReleaseUninstLock
!macroend
