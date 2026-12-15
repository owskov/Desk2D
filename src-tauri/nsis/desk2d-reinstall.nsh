; Desk2D NSIS Reinstall Page
; Derived from Tauri v2.13.0 tauri-bundler pages/reinstall.nsh
; Copyright (c) 2017 - Present Tauri Apps Contributors -- MIT License (full notice in src-tauri/nsis/LICENSE-TAURI-MIT.txt)
; Desk2D customization:
;   In PageLeaveReinstall, acquire the cross-session directory lock ($PreviousInstallDir\desk2d.lck)
;   and re-verify under the lock that the main executable is still absent before deleting uninstall.exe,
;   preventing a race where a concurrent installer's newly written uninstall.exe could be deleted.

; Custom page asking the user whether to reinstall or uninstall,
; only shown if a previous installation was detected.
;
; The page itself is declared in `installer.nsi` with
; `Page custom Desk2DPageReinstall PageLeaveReinstall`.
;
; `installer.nsi` also calls `FindWixInstall` from `.onInit`, to compare
; against the same installation this page would when it is skipped.

; Which radio button was selected the last time the page was shown,
; 1 for the first option and 2 for the second one
Var ReinstallPageCheck

; Text of the page controls
Var ReinstallMessage
Var ReinstallFirstOptionText
Var ReinstallSecondOptionText

; Header subtext shown when upgrading or downgrading
Var ChooseHowToInstallText

; Window handles of the page controls
Var ReinstallDialog
Var ReinstallLabel
Var ReinstallFirstOption
Var ReinstallSecondOption

; State of the first radio button, `${BST_CHECKED}` when the user
; selected the first option and 0 when they selected the second one
Var ReinstallSelection

; Values read while looking for a previous WiX installation
Var WixSearchIndex
Var WixSearchKey
Var WixDisplayName
Var WixPublisher
Var WixUninstallString
Var WixMsiexecOffset

; Uninstall registry key of the previous WiX installation `FindWixInstall` found,
; empty if there is none
Var WixSearchResult

; Values of our own uninstall registry key, used to detect a previous
; installation and to compare its version with the one we are installing
Var ExistingUninstallKeyValue
Var ExistingUninstallString

; Whether the previous installation is an `$(older)` or an `$(unknown)` version,
; interpolated into the `olderOrUnknownVersionInstalled` language string
Var ExistingVersionKind

; Command used to uninstall the previous installation and its exit code
Var UninstallCommand
Var UninstallExitCode

; Looks for a previous WiX installation and sets `$WixSearchResult` to its
; uninstall registry key, or to an empty string if there is none.
;
; A WiX installer stores the installation info in registry
; using a UUID and so we have to loop through all keys under
; `HKLM\${WINDOWSUNINSTKEY}`
; and check if `DisplayName` and `Publisher` keys match ${PRODUCTNAME} and ${MANUFACTURER}
;
; This has a potential issue that there maybe another installation that matches
; our ${PRODUCTNAME} and ${MANUFACTURER} but wasn't installed by our WiX installer,
; however, this should be fine since the user will have to confirm the uninstallation
; and they can chose to abort it if doesn't make sense.
Function FindWixInstall
  StrCpy $WixSearchResult ""
  StrCpy $WixSearchIndex 0
  wix_loop:
    EnumRegKey $WixSearchKey HKLM "${WINDOWSUNINSTKEY}" $WixSearchIndex
    StrCmp $WixSearchKey "" wix_loop_done ; Exit loop if there is no more keys to loop on
    IntOp $WixSearchIndex $WixSearchIndex + 1
    ReadRegStr $WixDisplayName HKLM "${WINDOWSUNINSTKEY}\$WixSearchKey" "DisplayName"
    ReadRegStr $WixPublisher HKLM "${WINDOWSUNINSTKEY}\$WixSearchKey" "Publisher"
    StrCmp "$WixDisplayName$WixPublisher" "${PRODUCTNAME}${MANUFACTURER}" 0 wix_loop
    ; Only installations that are uninstalled through `msiexec` were installed by WiX
    ReadRegStr $WixUninstallString HKLM "${WINDOWSUNINSTKEY}\$WixSearchKey" "UninstallString"
    ${StrCase} $WixUninstallString $WixUninstallString "L"
    ${StrLoc} $WixMsiexecOffset $WixUninstallString "msiexec" ">"
    StrCmp $WixMsiexecOffset 0 0 wix_loop_done
    StrCpy $WixSearchResult "${WINDOWSUNINSTKEY}\$WixSearchKey"
  wix_loop_done:
FunctionEnd

; Re-reads current registered DisplayVersion and enforces the downgrade gate/warning before
; entering in-place repair (used by PageReinstall AND both late PageLeaveReinstall repair routes).
; When ALLOWDOWNGRADES == true, records the exact consented version in $Desk2DApprovedDowngradeVer
; so NSIS_HOOK_PREINSTALL can re-verify under lock that a newer build did not install mid-wizard.
!macro Desk2DCheckRepairDowngradeGate _uid
  StrCpy $Desk2DApprovedDowngradeVer ""
  ClearErrors
  ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
  IfErrors 0 +2
    StrCpy $ExistingVersion ""
  nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
  Pop $VersionCompareResult
  ${If} $VersionCompareResult = -1
    !if "${ALLOWDOWNGRADES}" == "false"
      IfSilent desk2d_rep_dg_quit_${_uid}
      StrCmp $PassiveMode 1 desk2d_rep_dg_quit_${_uid}
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(newerVersionInstalled)"
    desk2d_rep_dg_quit_${_uid}:
      SetErrorLevel 1
      Quit
    !else
      ; Under ALLOWDOWNGRADES == true: /S silent proceeds; /P passive aborts safely without
      ; setting approval; interactive GUI records approval ONLY after explicit IDYES confirmation.
      IfSilent desk2d_rep_dg_done_${_uid}
      ${If} $PassiveMode = 1
        SetErrorLevel 1
        Quit
      ${EndIf}
      MessageBox MB_YESNO|MB_ICONEXCLAMATION \
        "A newer version of ${PRODUCTNAME} ($ExistingVersion) is registered in $Desk2DRepairTargetDir alongside an unfinished update recovery file.$\r$\n$\r$\nDo you want to switch to an in-place repair using ${PRODUCTNAME} ${VERSION}?" \
        /SD IDNO IDYES desk2d_rep_dg_allow_${_uid}
      SetErrorLevel 1
      Quit
    desk2d_rep_dg_allow_${_uid}:
      StrCpy $Desk2DApprovedDowngradeVer $ExistingVersion
    desk2d_rep_dg_done_${_uid}:
    !endif
  ${EndIf}
  !if "${ALLOWDOWNGRADES}" == "true"
    ; Handle non-SemVer OR empty/unreadable (e.g. REG_DWORD) existing DisplayVersion in repair
    ; mode: block passive /P runs safely, and require interactive IDYES confirmation in GUI.
    ${If} $VersionCompareResult <> -1
      ClearErrors
      ReadRegStr $1 SHCTX "${UNINSTKEY}" "UninstallString"
      ClearErrors
      ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayVersion"
      IfErrors desk2d_rep_empty_ver_${_uid}
      StrCmp $0 "" desk2d_rep_empty_ver_${_uid}
      nsis_tauri_utils::SemverCompare $0 "__INVALID__"
      Pop $1
      StrCmp $1 "1" desk2d_rep_nsv_done_${_uid}
      IfSilent desk2d_rep_nsv_done_${_uid}
      ${If} $PassiveMode = 1
        SetErrorLevel 1
        Quit
      ${EndIf}
      MessageBox MB_YESNO|MB_ICONEXCLAMATION \
        "An unrecognized version of ${PRODUCTNAME} ($0) is registered in $Desk2DRepairTargetDir alongside an unfinished update recovery file.$\r$\n$\r$\nDo you want to repair it using ${PRODUCTNAME} ${VERSION}?" \
        /SD IDNO IDYES desk2d_rep_nsv_allow_${_uid}
      SetErrorLevel 1
      Quit
    desk2d_rep_nsv_allow_${_uid}:
      StrCpy $Desk2DApprovedDowngradeVer $0
      Goto desk2d_rep_nsv_done_${_uid}

    desk2d_rep_empty_ver_${_uid}:
      ; Existing installation registered without readable DisplayVersion (empty or wrong registry type).
      StrCmp $1 "" desk2d_rep_nsv_done_${_uid}
      IfSilent desk2d_rep_nsv_done_${_uid}
      ${If} $PassiveMode = 1
        SetErrorLevel 1
        Quit
      ${EndIf}
      MessageBox MB_YESNO|MB_ICONEXCLAMATION \
        "An existing ${PRODUCTNAME} installation without a readable version is registered in $Desk2DRepairTargetDir alongside an unfinished update recovery file.$\r$\n$\r$\nDo you want to repair it using ${PRODUCTNAME} ${VERSION}?" \
        /SD IDNO IDYES desk2d_rep_empty_allow_${_uid}
      SetErrorLevel 1
      Quit
    desk2d_rep_empty_allow_${_uid}:
      StrCpy $Desk2DApprovedDowngradeVer "__EMPTY__"
    desk2d_rep_nsv_done_${_uid}:
    ${EndIf}
  !endif
!macroend

Function PageReinstall
  StrCpy $WixUninstallKey ""
  ; Always clear any prior repair target binding, downgrade consent, & maintenance target binding
  ; first so navigating Back to install-mode and switching scope never leaves stale state.
  StrCpy $Desk2DRepairTargetDir ""
  StrCpy $Desk2DApprovedDowngradeVer ""
  StrCpy $Desk2DMaintExpectedVer ""
  StrCpy $Desk2DMaintExpectedDir ""

  ; Uninstall previous WiX installation if exists
  Call FindWixInstall
  ${If} $WixSearchResult != ""
    StrCpy $WixUninstallKey "$WixSearchResult"
    Goto compare_version
  ${EndIf}

  ; Check if there is an existing installation, if not, abort the reinstall page
  ReadRegStr $ExistingUninstallKeyValue SHCTX "${UNINSTKEY}" ""
  ReadRegStr $ExistingUninstallString SHCTX "${UNINSTKEY}" "UninstallString"
  ${IfThen} "$ExistingUninstallKeyValue$ExistingUninstallString" == "" ${|} Abort ${|}

  ; Compare this installar version with the existing installation
  ; and modify the messages presented to the user accordingly
  compare_version:
  StrCpy $ExistingVersionKind "$(older)"
  ${If} $WixUninstallKey != ""
    ClearErrors
    ReadRegStr $ExistingVersion HKLM "$WixUninstallKey" "DisplayVersion"
    IfErrors 0 +2
      StrCpy $ExistingVersion ""
  ${Else}
    ; Type-aware read: if DisplayVersion is missing or wrong registry type (e.g. REG_DWORD sets
    ; NSIS Error flag while returning numeric text), classify identically as "" ("__EMPTY__").
    ClearErrors
    ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
    IfErrors 0 +2
      StrCpy $ExistingVersion ""
    ; Bind maintenance uninstall consent to the exact displayed DisplayVersion and target directory
    ; so a newer version installed while PageReinstall sits open can never be silently removed.
    StrCpy $Desk2DMaintExpectedVer $ExistingVersion
    ReadRegStr $Desk2DMaintExpectedDir SHCTX "${UNINSTKEY}" "InstallLocation"
    ${If} $Desk2DMaintExpectedDir == ""
      ReadRegStr $Desk2DMaintExpectedDir SHCTX "${MANUPRODUCTKEY}" ""
    ${EndIf}
    ${If} $Desk2DMaintExpectedDir == ""
      Push $ExistingUninstallString
      Call Desk2DExtractParentDir
      Pop $Desk2DMaintExpectedDir
    ${EndIf}
    Push $Desk2DMaintExpectedDir
    Call Desk2DNormalizeDir
    Pop $Desk2DMaintExpectedDir
  ${EndIf}
  ${IfThen} $ExistingVersion == "" ${|} StrCpy $ExistingVersionKind "$(unknown)" ${|}
  ; TODO(v3): only kept for custom language files that interpolate `$R4`
  StrCpy $R4 "$ExistingVersionKind"

  nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
  Pop $VersionCompareResult

  ; If migrating from an existing NSIS install (not WiX) and an earlier interrupted /UPDATE or
  ; REPAIR transaction (desk2d.txn) exists on a local drive, bind repair directly to that exact
  ; directory and skip the maintenance/uninstall page so the old uninstaller can NEVER run before
  ; NSIS_HOOK_PREINSTALL and wipe backups/journal, while preserving downgrade protection/warnings.
  ${If} $WixUninstallKey == ""
    Push $0
    Push $1
    StrCpy $Desk2DRepairTargetDir ""
    ReadRegStr $1 SHCTX "${UNINSTKEY}" "InstallLocation"
    Push $1
    Call Desk2DHasTxnInDir
    Pop $0
    StrCmp $0 "1" desk2d_reinst_bind_r1
    ReadRegStr $1 SHCTX "${MANUPRODUCTKEY}" ""
    Push $1
    Call Desk2DHasTxnInDir
    Pop $0
    StrCmp $0 "1" desk2d_reinst_bind_r1
    StrCpy $1 $INSTDIR
    Push $1
    Call Desk2DHasTxnInDir
    Pop $0
    StrCmp $0 "1" desk2d_reinst_bind_r1
    Pop $1
    Pop $0
    Goto desk2d_reinst_no_txn

  desk2d_reinst_bind_r1:
    Push $1
    Call Desk2DNormalizeDir
    Pop $1
    StrCpy $Desk2DRepairTargetDir $1
    StrCpy $INSTDIR $1
    Pop $1
    Pop $0
    ; Preserve downgrade policy and interactive downgrade warning even when skipping PageReinstall.
    !insertmacro Desk2DCheckRepairDowngradeGate "page"
    IfSilent desk2d_reinst_page_skip
    ${If} $PassiveMode <> 1
    ${AndIf} $VersionCompareResult <> -1
    ${AndIf} $Desk2DApprovedDowngradeVer == ""
      MessageBox MB_OK|MB_ICONINFORMATION \
        "An unfinished update recovery file was detected in $Desk2DRepairTargetDir.$\r$\n$\r$\nSetup will perform an in-place repair in that folder to preserve your installation safely."
    ${EndIf}
  desk2d_reinst_page_skip:
    Abort
  desk2d_reinst_no_txn:
  ${EndIf}

  ; Read the install choice header through `$ChooseHowToInstallText` so a custom language
  ; file that only defines the misspelled `choowHowToInstall` still shows its own text
  ; TODO(v3): remove the `choowHowToInstall` fallback
  StrCpy $ChooseHowToInstallText "$(chooseHowToInstall)"
  ${IfThen} $ChooseHowToInstallText == "" ${|} StrCpy $ChooseHowToInstallText "$(choowHowToInstall)" ${|}

  ; Reinstalling the same version
  ${If} $VersionCompareResult = 0
    StrCpy $ReinstallMessage "$(alreadyInstalledLong)"
    StrCpy $ReinstallFirstOptionText "Repair this installation"
    StrCpy $ReinstallSecondOptionText "$(uninstallApp)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(chooseMaintenanceOption)"
  ; Upgrading
  ${ElseIf} $VersionCompareResult = 1
    StrCpy $ReinstallMessage "Keep your current installation and update it in place, or remove it first."
    StrCpy $ReinstallFirstOptionText "$(uninstallBeforeInstalling)"
    StrCpy $ReinstallSecondOptionText "Update this installation (recommended)"
    ${If} $WixUninstallKey == ""
    ${AndIf} $ReinstallPageCheck == ""
      StrCpy $ReinstallPageCheck 2
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$ChooseHowToInstallText"
  ; Downgrading
  ${ElseIf} $VersionCompareResult = -1
    StrCpy $ReinstallMessage "$(newerVersionInstalled)"
    StrCpy $ReinstallFirstOptionText "$(uninstallBeforeInstalling)"
    !if "${ALLOWDOWNGRADES}" == "true"
      StrCpy $ReinstallSecondOptionText "$(dontUninstall)"
    !else
      StrCpy $ReinstallSecondOptionText "$(dontUninstallDowngrade)"
    !endif
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$ChooseHowToInstallText"
  ${Else}
    Abort
  ${EndIf}

  ${If} $WixUninstallKey != ""
    StrCpy $ReinstallMessage "Continue to remove the MSI installation before installing this EXE. Cancel to keep using MSI."
  ${EndIf}

  ; Skip showing the page if passive
  ;
  ; Note that we don't call this earlier at the beginning
  ; of this function because we need to populate some variables
  ; related to current installed version if detected and whether
  ; we are downgrading or not.
  ${If} $PassiveMode = 1
    Call PageLeaveReinstall
  ${Else}
    nsDialogs::Create 1018
    Pop $ReinstallDialog
    ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

    ${NSD_CreateLabel} 0 0 100% 24u $ReinstallMessage
    Pop $ReinstallLabel

    ${NSD_CreateRadioButton} 30u 50u -30u 8u $ReinstallFirstOptionText
    Pop $ReinstallFirstOption
    ${NSD_OnClick} $ReinstallFirstOption PageReinstallUpdateSelection

    ${NSD_CreateRadioButton} 30u 70u -30u 8u $ReinstallSecondOptionText
    Pop $ReinstallSecondOption
    ; Disable this radio button if downgrading and downgrades are disabled
    !if "${ALLOWDOWNGRADES}" == "false"
      ${IfThen} $VersionCompareResult = -1 ${|} EnableWindow $ReinstallSecondOption 0 ${|}
    !endif
    ${NSD_OnClick} $ReinstallSecondOption PageReinstallUpdateSelection

    ; MSI migration always invokes Windows Installer. Never offer an
    ; in-place EXE update or repair that the next page cannot perform.
    ${If} $WixUninstallKey != ""
      ${NSD_SetText} $ReinstallFirstOption "Remove MSI and switch to the EXE installer"
      ShowWindow $ReinstallSecondOption ${SW_HIDE}
      StrCpy $ReinstallPageCheck 1
    ${EndIf}
    ${If} $ReinstallPageCheck <> 2
      SendMessage $ReinstallFirstOption ${BM_SETCHECK} ${BST_CHECKED} 0
    ${Else}
      SendMessage $ReinstallSecondOption ${BM_SETCHECK} ${BST_CHECKED} 0
    ${EndIf}

    ${If} $ReinstallPageCheck = 2
      ${NSD_SetFocus} $ReinstallSecondOption
    ${Else}
      ${NSD_SetFocus} $ReinstallFirstOption
    ${EndIf}
    nsDialogs::Show
  ${EndIf}
FunctionEnd

Function PageReinstallUpdateSelection
  ${NSD_GetState} $ReinstallFirstOption $ReinstallSelection
  ${If} $ReinstallSelection == ${BST_CHECKED}
    StrCpy $ReinstallPageCheck 1
  ${Else}
    StrCpy $ReinstallPageCheck 2
  ${EndIf}
FunctionEnd

Function PageLeaveReinstall
  ${NSD_GetState} $ReinstallFirstOption $ReinstallSelection

  ; If migrating from Wix, always uninstall
  ${If} $WixUninstallKey != ""
    Goto reinst_uninstall
  ${EndIf}

  ; In update mode, always proceeds without uninstalling
  ${If} $UpdateMode = 1
    Goto reinst_done
  ${EndIf}

  ${If} $VersionCompareResult = 0  ; Same version, proceed
    ${If} $ReinstallSelection = 1  ; User chose to add/reinstall
      Goto reinst_done
    ${Else}                        ; User chose to uninstall
      Goto reinst_uninstall
    ${EndIf}
  ${ElseIf} $VersionCompareResult = 1 ; Upgrading
    ${If} $ReinstallSelection = 1  ; User chose to uninstall
      Goto reinst_uninstall
    ${Else}
      ; If existing DisplayVersion was empty/unreadable or non-SemVer (treated as upgrade by
      ; SemverCompare) and the user interactively confirmed "Do not uninstall", record consent
      ; so PREINSTALL does not dead-end (passive /P never records consent).
      ${If} $PassiveMode <> 1
        ${If} $ExistingVersion == ""
          StrCpy $Desk2DApprovedDowngradeVer "__EMPTY__"
        ${Else}
          nsis_tauri_utils::SemverCompare $ExistingVersion "__INVALID__"
          Pop $0
          ${If} $0 != "1"
            StrCpy $Desk2DApprovedDowngradeVer $ExistingVersion
          ${EndIf}
        ${EndIf}
      ${EndIf}
      Goto reinst_done             ; User chose NOT to uninstall
    ${EndIf}
  ${ElseIf} $VersionCompareResult = -1 ; Downgrading
    ${If} $ReinstallSelection = 1  ; User chose to uninstall
      Goto reinst_uninstall
    ${Else}
      ; Record the exact newer version the user explicitly approved downgrading ONLY on an
      ; interactive GUI confirmation (never in /P passive mode where radio buttons are skipped).
      ${If} $PassiveMode <> 1
        StrCpy $Desk2DApprovedDowngradeVer $ExistingVersion
      ${EndIf}
      Goto reinst_done             ; User chose NOT to uninstall
    ${EndIf}
  ${EndIf}

  reinst_uninstall:
    ; An older uninstaller may try to close every session. Do not start it
    ; while the registered executable is in use, even for passive migration.
    StrCpy $0 "$Desk2DMaintExpectedDir"
    ${If} $WixUninstallKey != ""
      ReadRegStr $0 HKLM "$WixUninstallKey" "InstallLocation"
    ${EndIf}
    ${If} $0 != ""
    ${AndIf} ${FileExists} "$0\desk2d.exe"
      System::Call 'kernel32::CreateFileW(w "$0\desk2d.exe", i 0x40000000, i 0, p 0, i 3, i 0x00200000, p 0) p .r1'
      ${If} $1 = -1
        SetErrorLevel 2
        IfSilent 0 +2
          Quit
        ${If} $PassiveMode = 1
          Quit
        ${EndIf}
        MessageBox MB_ICONEXCLAMATION "Cannot change this copy. Save and close Desk2D in every session using it. Check folder permissions and try again."
        Abort
      ${EndIf}
      System::Call 'kernel32::CloseHandle(p r1)'
    ${EndIf}
    HideWindow
    ClearErrors

    ${If} $WixUninstallKey != ""
      ReadRegStr $UninstallCommand HKLM "$WixUninstallKey" "UninstallString"
      StrCpy $UninstallExitCode ""
      ClearErrors
      ExecWait '$UninstallCommand' $UninstallExitCode
    ${Else}
      ReadRegStr $UninstallCommand SHCTX "${UNINSTKEY}" "UninstallString"
      ; Align with NSIS_HOOK_PREUNINSTALL's primary owner: InstallLocation -> MANUPRODUCTKEY -> UninstallString parent dir.
      ReadRegStr $PreviousInstallDir SHCTX "${UNINSTKEY}" "InstallLocation"
      ${If} $PreviousInstallDir == ""
        ReadRegStr $PreviousInstallDir SHCTX "${MANUPRODUCTKEY}" ""
      ${EndIf}
      Push $UninstallCommand
      Call Desk2DExtractParentDir
      Pop $0
      ${If} $PreviousInstallDir == ""
        StrCpy $PreviousInstallDir $0
      ${EndIf}
      Push $PreviousInstallDir
      Call Desk2DNormalizeDir
      Pop $PreviousInstallDir
      ; Re-check for a desk2d.txn journal right before launching uninstall.exe in case an /UPDATE
      ; ran while PageReinstall stayed open; also pass /DESK2D_MAINT_UNINST so NSIS_HOOK_PREUNINSTALL
      ; re-checks desk2d.txn UNDER desk2d.lck and returns exit code 77 instead of wiping backups.
      Push $0
      Push $1
      StrCpy $1 $PreviousInstallDir
      Push $1
      Call Desk2DHasTxnInDir
      Pop $0
      StrCmp $0 "1" desk2d_leave_route_repair
      ReadRegStr $1 SHCTX "${MANUPRODUCTKEY}" ""
      Push $1
      Call Desk2DHasTxnInDir
      Pop $0
      StrCmp $0 "1" desk2d_leave_route_repair
      StrCpy $1 $INSTDIR
      Push $1
      Call Desk2DHasTxnInDir
      Pop $0
      StrCmp $0 "1" desk2d_leave_route_repair
      Pop $1
      Pop $0
      Goto desk2d_leave_exec_uninst

    desk2d_leave_route_repair:
      Push $1
      Call Desk2DNormalizeDir
      Pop $1
      StrCpy $Desk2DRepairTargetDir $1
      StrCpy $INSTDIR $1
      Pop $1
      Pop $0
      BringToFront
      ; Re-evaluate current registered DisplayVersion and enforce downgrade gate/warning before
      ; switching from maintenance uninstall to in-place repair.
      !insertmacro Desk2DCheckRepairDowngradeGate "leave_pre"
      IfSilent desk2d_leave_pre_go
      ${If} $PassiveMode <> 1
      ${AndIf} $VersionCompareResult <> -1
      ${AndIf} $Desk2DApprovedDowngradeVer == ""
        MessageBox MB_OK|MB_ICONINFORMATION \
          "An unfinished update recovery file was detected in $Desk2DRepairTargetDir.$\r$\n$\r$\nSetup will switch to an in-place repair to preserve your installation safely."
      ${EndIf}
    desk2d_leave_pre_go:
      Goto reinst_done

    desk2d_leave_exec_uninst:
      ; Validate that UninstallCommand, its executable parent directory ($0), $PreviousInstallDir,
      ; and the displayed $Desk2DMaintExpectedDir all resolve to the exact same absolute local drive
      ; directory BEFORE launching ExecWait. If the target cannot be established or changed mid-wizard,
      ; stop maintenance before spawning a detached or mismatched uninstaller!
      StrCmp $UninstallCommand "" desk2d_leave_invalid_uninst
      StrCmp $0 "" desk2d_leave_invalid_uninst
      StrCmp $PreviousInstallDir "" desk2d_leave_invalid_uninst
      Push $PreviousInstallDir
      Call Desk2DIsAbsoluteDriveDir
      Pop $1
      StrCmp $1 "1" 0 desk2d_leave_invalid_uninst
      Push $0
      Call Desk2DIsAbsoluteDriveDir
      Pop $1
      StrCmp $1 "1" 0 desk2d_leave_invalid_uninst
      IfFileExists "$PreviousInstallDir\*.*" 0 desk2d_leave_cmp_str
      IfFileExists "$0\*.*" 0 desk2d_leave_invalid_uninst
      Push $PreviousInstallDir
      Push $0
      Call Desk2DIsSameInstallDir
      Pop $1
      StrCmp $1 "1" desk2d_leave_chk_exp_dir desk2d_leave_invalid_uninst
    desk2d_leave_cmp_str:
      IfFileExists "$0\*.*" desk2d_leave_invalid_uninst
      StrCmp $PreviousInstallDir $0 desk2d_leave_chk_exp_dir desk2d_leave_invalid_uninst
    desk2d_leave_chk_exp_dir:
      ; Fail closed if PageReinstall could not bind a target directory (never launch unbound maintenance).
      StrCmp $Desk2DMaintExpectedDir "" desk2d_leave_invalid_uninst
      IfFileExists "$PreviousInstallDir\*.*" 0 desk2d_leave_exp_cmp_str
      IfFileExists "$Desk2DMaintExpectedDir\*.*" 0 desk2d_leave_invalid_uninst
      Push $PreviousInstallDir
      Push $Desk2DMaintExpectedDir
      Call Desk2DIsSameInstallDir
      Pop $1
      StrCmp $1 "1" desk2d_leave_chk_proto desk2d_leave_invalid_uninst
    desk2d_leave_exp_cmp_str:
      IfFileExists "$Desk2DMaintExpectedDir\*.*" desk2d_leave_invalid_uninst
      StrCmp $PreviousInstallDir $Desk2DMaintExpectedDir desk2d_leave_chk_proto desk2d_leave_invalid_uninst

    desk2d_leave_chk_proto:
      ; Reject any quote in $Desk2DMaintExpectedVer before command-line interpolation.
      ${StrLoc} $1 $Desk2DMaintExpectedVer '"' ">"
      StrCmp $1 "" 0 desk2d_leave_invalid_uninst

      ; First re-check live DisplayVersion (type-aware: IfErrors -> "") against $Desk2DMaintExpectedVer.
      ClearErrors
      ReadRegStr $1 SHCTX "${UNINSTKEY}" "DisplayVersion"
      IfErrors 0 +2
        StrCpy $1 ""
      StrCmpS $1 $Desk2DMaintExpectedVer 0 desk2d_leave_stale_cancel

      ; Explicit Win32 TokenElevation + UserInfo check (FAIL CLOSED on any token/account lookup error!):
      ; Never launch an HKCU-registered executable while elevated or when privilege state is uncertain.
      Call Desk2DIsElevatedProcess
      Pop $1
      StrCmp $1 "2" desk2d_leave_legacy_uninst ; token lookup error -> fail closed
      UserInfo::GetAccountType
      Pop $2
      StrCmp $2 "" desk2d_leave_legacy_uninst ; account lookup error -> fail closed
      StrCmp $1 "1" desk2d_leave_elevated_chk
      StrCmp $2 "Admin" desk2d_leave_elevated_chk desk2d_leave_chk_proto_dir

    desk2d_leave_elevated_chk:
      !if "${INSTALLMODE}" == "currentUser"
        Goto desk2d_leave_legacy_uninst
      !else if "${INSTALLMODE}" == "both"
        StrCmp $MultiUser.InstallMode "AllUsers" 0 desk2d_leave_legacy_uninst
      !endif
      ; Elevated AllUsers: verify target dir has an admin-only Owner + DACL along every ancestor.
      Push $PreviousInstallDir
      Call Desk2DIsTrustedElevatedDir
      Pop $1
      StrCmp $1 "1" 0 desk2d_leave_legacy_uninst

    desk2d_leave_chk_proto_dir:
      ; Reject any reparse point along $PreviousInstallDir before pinning uninstall.exe.
      Push $PreviousInstallDir
      Call Desk2DHasReparsePointInPath
      Pop $1
      StrCmp $1 "0" 0 desk2d_leave_legacy_uninst

      ; Require verified support for the locked maintenance protocol:
      ;   1. Desk2DMaintProto == 2
      ;   2. Desk2DMaintProtoVer == $Desk2DMaintExpectedVer
      ;   3. Desk2DMaintUninstSha256 is a valid 64-char SHA-256 hex digest matching the ACTUAL
      ;      live $PreviousInstallDir\uninstall.exe pinned with FILE_SHARE_READ (1) (denying
      ;      write, truncate, delete, and rename through process creation and ExecWait!).
      ; This defeats same-version legacy overwrites that replace uninstall.exe while leaving old markers!
      ClearErrors
      ReadRegDWORD $1 SHCTX "${UNINSTKEY}" "Desk2DMaintProto"
      IfErrors desk2d_leave_legacy_uninst
      IntCmp $1 2 0 desk2d_leave_legacy_uninst desk2d_leave_legacy_uninst
      ClearErrors
      ReadRegStr $1 SHCTX "${UNINSTKEY}" "Desk2DMaintProtoVer"
      IfErrors desk2d_leave_legacy_uninst
      StrCmp $1 "" desk2d_leave_legacy_uninst
      StrCmpS $1 $Desk2DMaintExpectedVer 0 desk2d_leave_legacy_uninst

      ClearErrors
      ReadRegStr $2 SHCTX "${UNINSTKEY}" "Desk2DMaintUninstSha256"
      IfErrors desk2d_leave_legacy_uninst
      Push $2
      Call Desk2DIsValidSha256
      Pop $1
      StrCmp $1 "1" 0 desk2d_leave_legacy_uninst

      StrCpy $Desk2DMaintPinHandle "0"
      Push "$PreviousInstallDir\uninstall.exe"
      Call Desk2DHashAndPinFileSha256
      Pop $1 ; actual SHA-256
      Pop $Desk2DMaintPinHandle ; FILE_SHARE_READ pin handle
      StrCmp $Desk2DMaintPinHandle "0" desk2d_leave_legacy_uninst
      StrCmp $Desk2DMaintPinHandle "-1" desk2d_leave_legacy_uninst
      StrCmpS $1 $2 desk2d_leave_target_ok
      ; SHA-256 mismatch (e.g. same-version legacy overwrite): release pin and NEVER spawn it!
      System::Call 'kernel32::CloseHandle(p $Desk2DMaintPinHandle)'
      StrCpy $Desk2DMaintPinHandle "0"

    desk2d_leave_legacy_uninst:
      ; Legacy, unverified, or elevated-HKCU uninstaller detected: NEVER spawn it destructively!
      ; - On same-version "Uninstall" ($VersionCompareResult = 0): stop and ask user to uninstall
      ;   the existing build via Windows Settings -> Apps.
      ; - On upgrade/downgrade: verify live DisplayVersion (type-aware) still matches
      ;   $Desk2DMaintExpectedVer (else cancel safely), then route into in-place installation so
      ;   NSIS_HOOK_PREINSTALL enforces the full under-lock downgrade/version gate!
      ${If} $VersionCompareResult = 0
        BringToFront
        IfSilent desk2d_leave_legacy_quit
        StrCmp $PassiveMode 1 desk2d_leave_legacy_quit
        MessageBox MB_OK|MB_ICONEXCLAMATION \
          "The existing ${PRODUCTNAME} installation cannot be automatically uninstalled in this mode (older or unverified uninstaller).$\r$\n$\r$\nPlease uninstall it from Windows Settings -> Apps, then re-run Setup." \
          /SD IDOK
      desk2d_leave_legacy_quit:
        SetErrorLevel 1
        Quit
      ${EndIf}
      ClearErrors
      ReadRegStr $1 SHCTX "${UNINSTKEY}" "DisplayVersion"
      IfErrors 0 +2
        StrCpy $1 ""
      StrCmpS $1 $Desk2DMaintExpectedVer 0 desk2d_leave_stale_cancel
      ${If} $PassiveMode <> 1
        ${If} $VersionCompareResult = -1
          StrCpy $Desk2DApprovedDowngradeVer $Desk2DMaintExpectedVer
        ${ElseIf} $Desk2DMaintExpectedVer == ""
          StrCpy $Desk2DApprovedDowngradeVer "__EMPTY__"
        ${Else}
          nsis_tauri_utils::SemverCompare $Desk2DMaintExpectedVer "__INVALID__"
          Pop $1
          ${If} $1 != "1"
            StrCpy $Desk2DApprovedDowngradeVer $Desk2DMaintExpectedVer
          ${EndIf}
        ${EndIf}
      ${EndIf}
      StrCpy $INSTDIR $PreviousInstallDir
      BringToFront
      Goto reinst_done

    desk2d_leave_stale_cancel:
      BringToFront
      IfSilent desk2d_leave_stale_quit
      StrCmp $PassiveMode 1 desk2d_leave_stale_quit
      MessageBox MB_OK|MB_ICONEXCLAMATION \
        "The existing ${PRODUCTNAME} installation changed while Setup was open.$\r$\n$\r$\nSetup was cancelled safely so the newer installation is not removed. Please re-run Setup." \
        /SD IDOK
      Goto desk2d_leave_stale_quit

    desk2d_leave_invalid_uninst:
      StrCpy $UninstallExitCode 2
      Goto desk2d_leave_after_uninst

    desk2d_leave_target_ok:
      ; Construct the child command PURELY from trusted inputs (verified & pinned
      ; $PreviousInstallDir\uninstall.exe + explicit scope/mode/protocol flags) rather than
      ; executing raw untrusted registry command strings.
      StrCpy $UninstallCommand '$\"$PreviousInstallDir\uninstall.exe$\"'
      !if "${INSTALLMODE}" == "both"
        ${If} $MultiUser.InstallMode == "AllUsers"
          StrCpy $UninstallCommand "$UninstallCommand /AllUsers"
        ${Else}
          StrCpy $UninstallCommand "$UninstallCommand /CurrentUser"
        ${EndIf}
      !endif
      ${IfThen} $UpdateMode = 1 ${|} StrCpy $UninstallCommand "$UninstallCommand /UPDATE" ${|} ; append /UPDATE
      ${IfThen} $PassiveMode = 1 ${|} StrCpy $UninstallCommand "$UninstallCommand /P" ${|} ; append /P
      ; Bind maintenance uninstall to the exact DisplayVersion shown on PageReinstall so the child
      ; aborts with exit 78 under lock if a newer version replaced it while the wizard stayed open.
      ${If} $Desk2DMaintExpectedVer == ""
        StrCpy $UninstallCommand '$UninstallCommand /DESK2D_MAINT_UNINST /DESK2D_MAINT_VER="__EMPTY__" _?=$PreviousInstallDir'
      ${Else}
        StrCpy $UninstallCommand '$UninstallCommand /DESK2D_MAINT_UNINST /DESK2D_MAINT_VER="$Desk2DMaintExpectedVer" _?=$PreviousInstallDir'
      ${EndIf}
      StrCpy $UninstallExitCode ""
      ClearErrors
      ExecWait '$UninstallCommand' $UninstallExitCode
      ; Release the FILE_SHARE_READ pin handle immediately after ExecWait returns (saving error flag!).
      ${If} ${Errors}
        StrCpy $1 "1"
      ${Else}
        StrCpy $1 "0"
      ${EndIf}
      StrCmp $Desk2DMaintPinHandle "0" desk2d_leave_pin_released
      StrCmp $Desk2DMaintPinHandle "-1" desk2d_leave_pin_released
      System::Call 'kernel32::CloseHandle(p $Desk2DMaintPinHandle)'
      StrCpy $Desk2DMaintPinHandle "0"
    desk2d_leave_pin_released:
      ${If} $1 == "1"
        StrCpy $UninstallExitCode 2
      ${ElseIf} $UninstallExitCode = 78
        BringToFront
        IfSilent desk2d_leave_stale_quit
        StrCmp $PassiveMode 1 desk2d_leave_stale_quit
        MessageBox MB_OK|MB_ICONEXCLAMATION \
          "The existing ${PRODUCTNAME} installation changed while Setup was open.$\r$\n$\r$\nSetup was cancelled safely so the newer installation is not removed. Please re-run Setup." \
          /SD IDOK
      desk2d_leave_stale_quit:
        SetErrorLevel 1
        Quit
      ${ElseIf} $UninstallExitCode = 77
        StrCpy $Desk2DRepairTargetDir $PreviousInstallDir
        ${If} $Desk2DRepairTargetDir != ""
          StrCpy $INSTDIR $Desk2DRepairTargetDir
        ${EndIf}
        BringToFront
        ; Re-evaluate current registered DisplayVersion and enforce downgrade gate/warning before
        ; switching from exit-77 guarded uninstall to in-place repair.
        !insertmacro Desk2DCheckRepairDowngradeGate "leave_77"
        IfSilent desk2d_leave_77_go
        ${If} $PassiveMode <> 1
        ${AndIf} $VersionCompareResult <> -1
        ${AndIf} $Desk2DApprovedDowngradeVer == ""
          MessageBox MB_OK|MB_ICONINFORMATION \
            "An unfinished update recovery file was detected in $Desk2DRepairTargetDir.$\r$\n$\r$\nSetup will switch to an in-place repair to preserve your installation safely."
        ${EndIf}
      desk2d_leave_77_go:
        Goto reinst_done
      ${EndIf}
    desk2d_leave_after_uninst:
    ${EndIf}

    BringToFront

    ${IfThen} ${Errors} ${|} StrCpy $UninstallExitCode 2 ${|} ; ExecWait failed, set fake exit code

    ${If} $UninstallExitCode <> 0
    ${OrIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      ${If} ${Silent}
      ${OrIf} $PassiveMode = 1
        System::Call 'kernel32::OutputDebugStringW(w "Desk2D passive/silent reinstall: previous uninstaller failed (exit=$UninstallExitCode)")'
        SetErrorLevel 1
        Quit
      ${EndIf}

      ; User cancelled wix uninstaller? return to select un/reinstall page
      ${If} $WixUninstallKey != ""
      ${AndIf} $UninstallExitCode = 1602
        Abort
      ${EndIf}

      ; User cancelled NSIS uninstaller? return to select un/reinstall page
      ${If} $UninstallExitCode = 1
        Abort
      ${EndIf}

      ; Other errors? show generic error message and return to select un/reinstall page
      MessageBox MB_ICONEXCLAMATION "$(unableToUninstall)"
      Abort
    ${EndIf}

    ; The NSIS uninstaller was run in place (`_?=`), so it cannot delete itself
    ; and the install directory. Acquire the cross-session directory lock before
    ; deleting uninstall.exe and re-verify under the lock that the main binary is
    ; still absent so a concurrent installer's newly written uninstall.exe can
    ; never be deleted.
    ${If} $WixUninstallKey == ""
    ${AndIf} $PreviousInstallDir != ""
      IfFileExists "$PreviousInstallDir\*.*" 0 desk2d_reinst_cleanup_done
      Push $0
      Push $1
      ; OPEN_ALWAYS (4) + FILE_FLAG_DELETE_ON_CLOSE | FILE_FLAG_OPEN_REPARSE_POINT | FILE_ATTRIBUTE_HIDDEN
      System::Call 'kernel32::CreateFileW(w "$PreviousInstallDir\desk2d.lck", i 0x40000000, i 0, p 0, i 4, i 0x04200002, p 0) p .r0 ?e'
      Pop $1
      IntCmp $0 -1 desk2d_reinst_cleanup_pop
      IntCmp $0 0 desk2d_reinst_cleanup_pop
      IfFileExists "$PreviousInstallDir\${MAINBINARYNAME}.exe" desk2d_reinst_cleanup_close
      Delete "$PreviousInstallDir\uninstall.exe"
    desk2d_reinst_cleanup_close:
      System::Call 'kernel32::CloseHandle(p r0)'
      RMDir "$PreviousInstallDir"
    desk2d_reinst_cleanup_pop:
      Pop $1
      Pop $0
    desk2d_reinst_cleanup_done:
    ${EndIf}
  reinst_done:
FunctionEnd
