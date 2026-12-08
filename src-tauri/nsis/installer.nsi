; Desk2D NSIS Installer Template
; Derived from Tauri v2.13.0 tauri-bundler installer.nsi
; Copyright (c) 2017 - Present Tauri Apps Contributors -- MIT License (full notice in src-tauri/nsis/LICENSE-TAURI-MIT.txt)
; Desk2D customizations:
;   1. Desk2DCheckPreUpdateGuards (.onInit) + SkipIfPassiveOrUpdate + Desk2DPageReinstall enforce
;      /DESK2D_TARGET binding and WiX/MSI guards across GUI, /P, and /S modes, and desk2d-reinstall.nsh
;      serializes post-uninstall cleanup of uninstall.exe under the directory lock.
;   2. Stages all compressed payloads and pre-extracts plugin DLLs into $PLUGINSDIR\stage BEFORE
;      acquiring desk2d.lck, then copies via reparse-safe CreateFileW(CREATE_NEW) + FlushFileBuffers
;      and atomically swaps uninstall.exe followed by DisplayVersion + desk2d.exe via single same-volume
;      MoveFileExW(..., 9) so desk2d.exe can never become absent.
;   3. Cleans up updater backup/staging/WAL files (.preupdate, .new, .d2dtmp, desk2d.txn, desk2d.lck) under lock on uninstall.
Target {{installer_target}}
Unicode {{unicode}}
ManifestDPIAware true
; Add in `dpiAwareness` `PerMonitorV2` to manifest for Windows 10 1607+ (note this should not affect lower versions since they should be able to ignore this and pick up `dpiAware` `true` set by `ManifestDPIAware true`)
; Currently undocumented on NSIS's website but is in the Docs folder of source tree, see
; https://github.com/kichik/nsis/blob/5fc0b87b819a9eec006df4967d08e522ddd651c9/Docs/src/attributes.but#L286-L300
; https://github.com/tauri-apps/tauri/pull/10106
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  ; Set the compression algorithm. We default to LZMA.
  SetCompressor /SOLID "{{compression}}"
!endif

; Keep above !include to stay ahead of any plugin command
; see https://github.com/tauri-apps/tauri/pull/15422#discussion_r3289239624
{{#if signed_plugins_path}}
!addplugindir "{{signed_plugins_path}}"
{{else}}
{{#each additional_plugins_paths}}
!addplugindir "{{this}}"
{{/each}}
{{/if}}

!include MUI2.nsh
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "Win\RestartManager.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}
${UnStrLoc}

; The tauri directory, i.e. the one holding `tauri.conf.json`. Defined here
; rather than with the other defines below because the installer hooks are
; included on the next line and a hook can only use what is already defined,
; and pointing at a file kept next to the config is what a hook needs it for:
;   !define MUI_UNICON "${TAURIDIR}\nsis\uninstall.ico"
{{#if tauri_dir}}
!define TAURIDIR "{{tauri_dir}}"
{{/if}}
!ifndef TAURIDIR
  !error "TAURIDIR must be defined by tauri-bundler to include Desk2D NSIS helpers."
!endif

{{#if installer_hooks}}
!include "{{installer_hooks}}"
{{/if}}

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!if "${PRODUCTNAME}" != "Desk2D"
  !error "installer-hooks.nsh hardcodes Uninstall\Desk2D before UNINSTKEY is defined; update both if productName changes."
!endif
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define LICENSE "{{license}}"
!define INSTALLERICON "{{installer_icon}}"
!define SIDEBARIMAGE "{{sidebar_image}}"
!define HEADERIMAGE "{{header_image}}"
!define UNINSTALLERICON "{{uninstaller_icon}}"
!define UNINSTALLERHEADERIMAGE "{{uninstaller_header_image}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!if "${MAINBINARYNAME}" != "desk2d"
  !error "installer-hooks.nsh hardcodes desk2d.exe; update hooks and Rust recovery if MAINBINARYNAME changes."
!endif
!define MAINBINARYSRCPATH "{{main_binary_path}}"
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define ALLOWDOWNGRADES "{{allow_downgrades}}"
!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"
!define INSTALLWEBVIEW2MODE "{{install_webview2_mode}}"
!define WEBVIEW2INSTALLERARGS "{{webview2_installer_args}}"
!define WEBVIEW2BOOTSTRAPPERPATH "{{webview2_bootstrapper_path}}"
!define WEBVIEW2INSTALLERPATH "{{webview2_installer_path}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define WINDOWSUNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall"
!define UNINSTKEY "${WINDOWSUNINSTKEY}\${PRODUCTNAME}"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"
!define STARTMENUFOLDER "{{start_menu_folder}}"

# additional plugins
;
; Keep above the includes below, they use plugin commands
!addplugindir "${ADDITIONALPLUGINSPATH}"

; Command line flags, set to 1 when the flag was passed to the installer
Var PassiveMode    ; /P
Var UpdateMode     ; /UPDATE
Var NoShortcutMode ; /NS

; Start menu folder picked in the start menu page,
; also used by the uninstaller to find the shortcut to delete
Var AppStartMenuFolder

; Uninstall registry key of a previous WiX installation,
; empty when we are not migrating away from WiX
Var WixUninstallKey

; Install directory of a previous installation, read from the registry
Var PreviousInstallDir

; Main binary name of a previous installation, read from the registry.
; We used to use the product name as main binary name,
; so this is not necessarily `${MAINBINARYNAME}.exe`
Var OldMainBinaryName

; Install directory passed with `/D=`, empty if there is none.
; Kept because `MULTIUSER_INIT` overwrites $INSTDIR when install mode is `both`
Var CmdLineInstallDir

; Version of a previous installation, empty if there is none
Var ExistingVersion

; How ${VERSION} compares to the version of a previous installation,
; 0 if equal, 1 if we are upgrading and -1 if we are downgrading
Var VersionCompareResult

; Macros and variables only, with no instructions and no dependency on installer
; state, so that they stay safe to include from anywhere in a template
!include "console.nsh"
!include "context.nsh"
!include "dpi.nsh"
!include "${TAURIDIR}\nsis\desk2d-process.nsh"
!include "shell.nsh"

; Functions built on top of the macros above
!include "shortcuts.nsh"

Name "${PRODUCTNAME}"
BrandingText "${COPYRIGHT}"
OutFile "${OUTFILE}"

; We don't actually use this value as default install path,
; it's just for nsis to append the product name folder in the directory selector
; https://nsis.sourceforge.io/Reference/InstallDir
!define PLACEHOLDER_INSTALL_DIR "placeholder\${PRODUCTNAME}"
InstallDir "${PLACEHOLDER_INSTALL_DIR}"

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

; Uninstaller signing command
!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

; Handle install mode, `perUser`, `perMachine` or `both`
!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
!endif

!if "${INSTALLMODE}" == "currentUser"
  RequestExecutionLevel user
!endif

!if "${INSTALLMODE}" == "both"
  !define MULTIUSER_MUI
  !define MULTIUSER_INSTALLMODE_INSTDIR "${PRODUCTNAME}"
  ; Deliberately omit MULTIUSER_INSTALLMODE_COMMANDLINE: MultiUser.nsh uses substring StrStr
  ; matching and pops a modal dialog on unprivileged /AllUsers even under /P. Instead, .onInit
  ; and un.onInit apply exact standalone CompareStringOrdinal token matching via
  ; [un.]Desk2DHasExactCmdSwitch right after MULTIUSER_INIT / MULTIUSER_UNINIT.
  !if "${ARCH}" == "x64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !else if "${ARCH}" == "arm64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !endif
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY "${UNINSTKEY}"
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "CurrentUser"
  !define MULTIUSER_INSTALLMODEPAGE_SHOWUSERNAME
  !define MULTIUSER_INSTALLMODE_FUNCTION SetMultiUserInstallLocation
  !define MULTIUSER_EXECUTIONLEVEL Highest
  !include MultiUser.nsh
!endif

; Installer icon, unless an installer hook already defined one
!if "${INSTALLERICON}" != ""
  !ifndef MUI_ICON
    !define MUI_ICON "${INSTALLERICON}"
  !endif
!endif

; Installer sidebar image
!if "${SIDEBARIMAGE}" != ""
  !define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!endif

; Enable header images for installer and uninstaller pages when either image is configured.
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!else if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!endif

; Installer header image
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_BITMAP "${HEADERIMAGE}"
!endif

; Uninstaller header image
!if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_UNBITMAP "${UNINSTALLERHEADERIMAGE}"
!endif

; Uninstaller icon, unless an installer hook already defined one
!if "${UNINSTALLERICON}" != ""
  !ifndef MUI_UNICON
    !define MUI_UNICON "${UNINSTALLERICON}"
  !endif
!endif

; Define registry key to store installer language
!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "${MANUPRODUCTKEY}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Installer Language"

; Installer pages, must be ordered as they appear
; 1. Welcome Page
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassiveOrUpdate
!insertmacro MUI_PAGE_WELCOME

; 2. License Page (if defined)
!if "${LICENSE}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassiveOrUpdate
  !insertmacro MUI_PAGE_LICENSE "${LICENSE}"
!endif

; 3. Install mode (if it is set to `both`)
!if "${INSTALLMODE}" == "both"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassiveOrUpdate
  !insertmacro MULTIUSER_PAGE_INSTALLMODE
!endif

; 4. Custom page to ask user if he wants to reinstall/uninstall
;    only if a previous installation was detected
!include "${TAURIDIR}\nsis\desk2d-reinstall.nsh"
Function Desk2DPageReinstall
  ; During in-app /UPDATE upgrades, never enter PageReinstall/PageLeaveReinstall
  ; (which could invoke msiexec if a WiX MSI entry appeared concurrently).
  ; Desk2DCheckPreUpdateGuards in .onInit already aborted safely if /DESK2D_TARGET mismatched
  ; or a WiX MSI / active Windows Installer mutex was present, and NSIS_HOOK_PREINSTALL
  ; re-validates target + strict SemVer anti-downgrade under the directory lock.
  ${If} $UpdateMode = 1
    Abort
  ${EndIf}
  Call PageReinstall
FunctionEnd
Page custom Desk2DPageReinstall PageLeaveReinstall

; 5. Choose install directory page (also skipped on /UPDATE and during WAL repair so $INSTDIR stays bound)
Function Desk2DSkipDirectoryPage
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
  ${OrIf} $Desk2DRepairTargetDir != ""
    Abort
  ${EndIf}
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_PRE Desk2DSkipDirectoryPage
!insertmacro MUI_PAGE_DIRECTORY

; 6. Start menu shortcut page
!if "${STARTMENUFOLDER}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassiveOrUpdate
  !define MUI_STARTMENUPAGE_DEFAULTFOLDER "${STARTMENUFOLDER}"
!else
  !define MUI_PAGE_CUSTOMFUNCTION_PRE Skip
!endif
!insertmacro MUI_PAGE_STARTMENU Application $AppStartMenuFolder

; 7. Installation page
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE Desk2DOnInstFilesLeave
!insertmacro MUI_PAGE_INSTFILES

; 8. Finish page
;
; Don't auto jump to finish page after installation page,
; because the installation page has useful info that can be used debug any issues with the installer.
!define MUI_FINISHPAGE_NOAUTOCLOSE
; Use show readme button in the finish page as a button create a desktop shortcut
!define MUI_FINISHPAGE_SHOWREADME
!define MUI_FINISHPAGE_SHOWREADME_TEXT "$(createDesktop)"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION CreateOrUpdateDesktopShortcut
; Show run app after installation.
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION RunMainBinary
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
; Allow hooks to `!undef` or redefine the finish page defines above
!ifmacrodef NSIS_HOOK_PREFINISHPAGE
  !insertmacro NSIS_HOOK_PREFINISHPAGE
!endif
!insertmacro MUI_PAGE_FINISH

Function RunMainBinary
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

; Uninstaller Pages
; 1. Confirm uninstall page
!include "pages\uninstall-confirm.nsh"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ConfirmShow
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.ConfirmLeave
!define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipIfPassive
!insertmacro MUI_UNPAGE_CONFIRM

; 2. Uninstalling Page
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.Desk2DOnUninstFilesLeave
!insertmacro MUI_UNPAGE_INSTFILES

;Languages
; PageReinstall reads the misspelled `choowHowToInstall` as a fallback, and makensis warns
; about a language string that is read but never set, so default it to an empty string for
; every language. This runs before the language files are included, so a custom language
; file that only defines the old spelling overrides the default and the fallback shows its
; text. `0` as the language id means the language inserted right above.
; TODO: remove the `choowHowToInstall` fallback in a future major version
{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
LangString choowHowToInstall 0 ""
{{/each}}
!insertmacro MUI_RESERVEFILE_LANGDLL
{{#each language_files}}
  !include "{{this}}"
{{/each}}

Function .onInit
  StrCpy $Desk2DOrigSilent "0"
  IfSilent 0 +2
    StrCpy $Desk2DOrigSilent "1"
  StrCpy $Desk2DIsPassive "0"
  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
    StrCpy $Desk2DIsPassive "1"
  ${EndIf}

  ; Pre-extract and verify runtime plugins BEFORE MULTIUSER_INIT or any other plugin call.
  ; SetErrorLevel 2 unconditionally across InitPluginsDir so even /S or /P /S exits with code 2
  ; (not 0) if NSIS's generated initializer (build.cpp:3860) calls Quit on failure. Under /P
  ; passive mode (not /S), also assert SetSilent silent to suppress native extraction modals.
  ; Check Errors BEFORE popping plugin results so failed DLL loads never consume pushed arguments.
  SetErrorLevel 2
  ${If} $PassiveMode = 1
  ${AndIf} $Desk2DOrigSilent != "1"
    SetSilent silent
  ${EndIf}
  InitPluginsDir
  ClearErrors
  UserInfo::GetAccountType
  ${If} ${Errors}
    Goto desk2d_oninit_plugin_fail
  ${EndIf}
  Pop $0
  ClearErrors
  System::Call 'kernel32::GetCurrentProcessId() i .r0'
  ${If} ${Errors}
    Goto desk2d_oninit_plugin_fail
  ${EndIf}
  ClearErrors
  nsis_tauri_utils::SemverCompare "0.0.0" "0.0.0"
  ${If} ${Errors}
    Goto desk2d_oninit_plugin_fail
  ${EndIf}
  Pop $0
  SetErrorLevel -1
  ${If} $PassiveMode = 1
  ${AndIf} $Desk2DOrigSilent != "1"
    SetSilent normal
  ${EndIf}
  Goto desk2d_oninit_plugins_ok

desk2d_oninit_plugin_fail:
  ${If} $PassiveMode <> 1
  ${AndIf} $Desk2DOrigSilent != "1"
    MessageBox MB_OK|MB_ICONSTOP "Setup could not initialize its required runtime plugin. Please check free disk space in %TEMP% and try again."
  ${EndIf}
  SetErrorLevel 2
  Quit

desk2d_oninit_plugins_ok:

  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    ${IfNot} ${Silent}
    ${AndIf} $PassiveMode <> 1
      !insertmacro MUI_LANGDLL_DISPLAY
    ${EndIf}
  !endif

  !insertmacro SetContext

  ${If} $INSTDIR != "${PLACEHOLDER_INSTALL_DIR}"
    ; Remember the install dir passed with `/D=`,
    ; `MULTIUSER_INIT` overwrites $INSTDIR when install mode is `both`
    StrCpy $CmdLineInstallDir $INSTDIR
  ${Else}
    ; Set default install location
    !if "${INSTALLMODE}" == "perMachine"
      ${If} ${RunningX64}
        !if "${ARCH}" == "x64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else if "${ARCH}" == "arm64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else
          StrCpy $INSTDIR "$PROGRAMFILES32\${PRODUCTNAME}"
        !endif
      ${Else}
        StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
      ${EndIf}
    !else if "${INSTALLMODE}" == "currentUser"
      StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
    !endif

    Call RestorePreviousInstallLocation
  ${EndIf}


  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_INIT
    ; Apply exact standalone /AllUsers and /CurrentUser switches via CompareStringOrdinal (never
    ; MultiUser.nsh's substring StrStr or modal unprivileged dialog under /P).
    Push "/AllUsers"
    Call Desk2DHasExactCmdSwitch
    Pop $0
    Push "/CurrentUser"
    Call Desk2DHasExactCmdSwitch
    Pop $1
    ${If} $0 == "1"
    ${AndIf} $1 == "1"
      System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: conflicting /AllUsers and /CurrentUser switches")'
      ${IfNot} ${Silent}
      ${AndIf} $PassiveMode <> 1
        MessageBox MB_OK|MB_ICONSTOP "Cannot specify both /AllUsers and /CurrentUser."
      ${EndIf}
      SetErrorLevel 1
      Quit
    ${ElseIf} $0 == "1"
      Call Desk2DIsElevatedProcess
      Pop $0
      ${If} $0 == "1"
      ${AndIf} $MultiUser.Privileges == "Admin"
        Call MultiUser.InstallMode.AllUsers
      ${Else}
        System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: /AllUsers rejected without elevation")'
        ${IfNot} ${Silent}
        ${AndIf} $PassiveMode <> 1
          MessageBox MB_OK|MB_ICONSTOP "${MULTIUSER_INIT_TEXT_ALLUSERSNOTPOSSIBLE}"
        ${EndIf}
        SetErrorLevel 1
        Quit
      ${EndIf}
    ${ElseIf} $1 == "1"
      Call MultiUser.InstallMode.CurrentUser
    ${EndIf}
  !endif

  StrCpy $Desk2DRepairTargetDir ""
  StrCpy $Desk2DApprovedDowngradeVer ""
  StrCpy $Desk2DMaintExpectedVer ""
  StrCpy $Desk2DMaintExpectedDir ""
  ; Supported synchronous uninstall entry point for unattended automation that needs exact worker
  ; exit codes (including 79 if AppData recovery diagnostics fail) without NSIS bootstrap detachment:
  ;   Desk2D-setup.exe /DESK2D_UNINSTALL [/AllUsers|/CurrentUser] [/S|/P] [/DELETEAPPDATA]
  Push "/DESK2D_UNINSTALL"
  Call Desk2DHasExactCmdSwitch
  Pop $0
  ${If} $0 == "1"
    !insertmacro Desk2DRunSyncUninstall
  ${EndIf}
  ; For in-app /UPDATE runs, validate /DESK2D_TARGET and WiX/MSI conflicts in .onInit
  ; (runs in GUI, /P passive, AND /S silent BEFORE any page or Section Install / SetOutPath).
  ${If} $UpdateMode = 1
    Call Desk2DCheckPreUpdateGuards
  ${EndIf}

  ; Abort downgrades if they are disabled, in the modes that skip the reinstall page choice:
  ; silent, passive and update
  !if "${ALLOWDOWNGRADES}" == "false"
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    ; Compare with the same installation the reinstall page would: a WiX one first
    Call FindWixInstall
    ${If} $WixSearchResult != ""
      ClearErrors
      ReadRegStr $ExistingVersion HKLM "$WixSearchResult" "DisplayVersion"
      ${If} ${Errors}
        StrCpy $ExistingVersion ""
      ${EndIf}
    ${Else}
      ClearErrors
      ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
      ${If} ${Errors}
        StrCpy $ExistingVersion ""
      ${EndIf}
    ${EndIf}
    nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
    Pop $VersionCompareResult
    ; If downgrading
    ${If} $VersionCompareResult = -1
      ${If} ${Silent}
        !insertmacro WriteErrorToConsole "$(silentDowngrades)"
      ${ElseIf} $PassiveMode = 1
        System::Call 'kernel32::OutputDebugStringW(w "Desk2D install: passive downgrade blocked ($ExistingVersion -> ${VERSION})")'
        SetErrorLevel 1
        Quit
      ${Else}
        MessageBox MB_ICONSTOP "$(silentDowngrades)"
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
  !endif
FunctionEnd

; Sections run in the order they are declared,
; so this has to stay above `Section Install`.
; Under /P passive mode (when not originally /S), assert SetSilent silent across Section WebView2
; so NSISdl.dll / bootstrapper File extraction never displays a native Retry/Cancel or Error dialog.
Section -Desk2DPreWebView2Passive
  ${If} $PassiveMode = 1
  ${AndIf} $Desk2DOrigSilent != "1"
    SetSilent silent
  ${EndIf}
SectionEnd

!include "webview2.nsh"

Section -Desk2DPostWebView2Passive
  ${If} $PassiveMode = 1
  ${AndIf} $Desk2DOrigSilent != "1"
    SetSilent normal
  ${EndIf}
  ; Guard against upstream webview2.nsh treating ExecWait CreateProcess failure
  ; ($Webview2InstallExitCode == "") as numeric 0 or accepting Microsoft's absent-runtime
  ; sentinel pv = "0.0.0.0": verify a valid dotted numeric version strictly > 0.0.0.0 exists
  ; in HKLM (falling back to HKCU when HKLM is absent, "0.0.0.0", or malformed) on non-/UPDATE
  ; installs whenever a WebView2 installation mode is active.
  !if "${INSTALLWEBVIEW2MODE}" != ""
    ${If} $UpdateMode <> 1
      StrCpy $0 ""
      ${If} ${RunningX64}
        ClearErrors
        ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
        ${If} ${Errors}
          StrCpy $0 ""
        ${EndIf}
      ${Else}
        ClearErrors
        ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
        ${If} ${Errors}
          StrCpy $0 ""
        ${EndIf}
      ${EndIf}
      Push $0
      Call Desk2DIsValidWebView2Version
      Pop $1
      ${If} $1 != "1"
        ClearErrors
        ReadRegStr $0 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
        ${If} ${Errors}
          StrCpy $0 ""
        ${EndIf}
        Push $0
        Call Desk2DIsValidWebView2Version
        Pop $1
      ${EndIf}
      ${If} $1 != "1"
        !insertmacro Desk2DPassiveOrAbort "WebView2 runtime installation failed"
      ${EndIf}
    ${EndIf}
  !endif
SectionEnd

; Size of the installation in KB and the amount of files and directories
; it contains, only the size is used but `${GetSize}` needs all three
Var InstalledSize
Var InstalledFileCount
Var InstalledDirCount

Section Install
  ; Phase 1: Stage ALL compressed payloads (main binary, resources, external binaries, and
  ; uninstall.exe) AND verify runtime plugin DLLs (nsis_tauri_utils.dll, UserInfo.dll, System.dll)
  ; in per-process $PLUGINSDIR BEFORE touching $INSTDIR or acquiring desk2d.lck.
  ; Under /P passive mode, temporarily assert `SetSilent silent` across NSIS's native
  ; EW_EXTRACTFILE / WriteUninstaller calls so open/write/decompression errors never pop a
  ; blocking Retry/Cancel or Error Decompressing dialog (any EXEC_ERROR abort is then caught by
  ; Desk2DOnInstFilesLeave and exits cleanly with code 2).
  StrCpy $R0 "0"
  ${If} $PassiveMode = 1
  ${AndIfNot} ${Silent}
    StrCpy $R0 "1"
    SetSilent silent
  ${EndIf}
  InitPluginsDir
  ClearErrors
  nsis_tauri_utils::SemverCompare "0.0.0" "0.0.0"
  ${If} ${Errors}
    !insertmacro Desk2DPassiveOrAbort "Failed to load nsis_tauri_utils plugin"
  ${EndIf}
  Pop $0
  ClearErrors
  UserInfo::GetAccountType
  ${If} ${Errors}
    !insertmacro Desk2DPassiveOrAbort "Failed to load UserInfo plugin"
  ${EndIf}
  Pop $0
  ClearErrors
  System::Call 'kernel32::GetCurrentProcessId() i .r0'
  ${If} ${Errors}
    ; Do not re-invoke System::Call when System.dll itself failed to load.
    ${If} $PassiveMode = 1
      SetErrorLevel 2
      Quit
    ${EndIf}
    Abort "Failed to load System plugin"
  ${EndIf}
  CreateDirectory "$PLUGINSDIR\stage"
  SetOutPath "$PLUGINSDIR\stage"
  AllowSkipFiles off
  ClearErrors
  {{#each resources_dirs}}
    CreateDirectory "$PLUGINSDIR\stage\\{{this}}"
  {{/each}}
  {{#each resources}}
    File /a "/oname={{this.[1]}}" "{{no-escape @key}}"
  {{/each}}
  {{#each binaries}}
    File /a "/oname={{this}}" "{{no-escape @key}}"
  {{/each}}
  File "/oname=${MAINBINARYNAME}.exe" "${MAINBINARYSRCPATH}"
  AllowSkipFiles on
  ${If} ${Errors}
    StrCpy $1 "1"
  ${Else}
    StrCpy $1 "0"
  ${EndIf}
  ${If} $1 == "1"
    ${If} $R0 == "1"
      SetSilent normal
    ${EndIf}
    !insertmacro Desk2DPassiveOrAbort "Failed to stage ${MAINBINARYNAME}.exe or bundled resources"
  ${EndIf}

  ClearErrors
  WriteUninstaller "$PLUGINSDIR\stage\uninstall.exe"
  ${If} ${Errors}
    StrCpy $1 "1"
  ${Else}
    StrCpy $1 "0"
  ${EndIf}
  ${If} $R0 == "1"
    SetSilent normal
  ${EndIf}
  ${If} $1 == "1"
    !insertmacro Desk2DPassiveOrAbort "Failed to stage uninstall.exe"
  ${EndIf}

  ; Phase 2: Switch working directory to $INSTDIR and acquire desk2d.lck (plus
  ; /UPDATE target revalidation, strict SemVer anti-downgrade, and running-exe check).
  SetOutPath $INSTDIR

  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  ; Phase 3: Copy staged files into $INSTDIR using reparse-safe CreateFileW(CREATE_NEW) +
  ; FlushFileBuffers (never displays a blocking NSIS modal dialog while holding the lock and never
  ; follows destination symlinks; on any write/disk-full failure, rolls back and releases
  ; desk2d.lck synchronously BEFORE Abort/Quit).
  ${If} $UpdateMode = 1
    ; Under in-app /UPDATE, NEVER call CheckIfAppIsRunning (which invokes RmForceShutdown).
    ; Verify desk2d.exe is not held open by a reopened window BEFORE copying any resources,
    ; external binaries, or staging files so a locked executable cancels with ZERO mutations.
    !insertmacro Desk2DPrecheckMainExeFree

    ; Copy resources, external binaries, uninstall.exe.new, and desk2d.exe.new while live
    ; desk2d.exe, uninstall.exe, and DisplayVersion remain untouched, then atomically swap!
    {{#each resources_dirs}}
      CreateDirectory "$INSTDIR\\{{this}}"
    {{/each}}
    {{#each resources}}
      Push "$PLUGINSDIR\stage\\{{this.[1]}}"
      Push "$INSTDIR\\{{this.[1]}}"
      Call Desk2DInstallFileAtomically
      Pop $0
      ${If} $0 != "1"
        Call Desk2DRollbackAndReleaseLock
        !insertmacro Desk2DPassiveOrAbort "Failed to copy bundled resource"
      ${EndIf}
    {{/each}}
    {{#each binaries}}
      Push "$PLUGINSDIR\stage\\{{this}}"
      Push "$INSTDIR\\{{this}}"
      Call Desk2DInstallFileAtomically
      Pop $0
      ${If} $0 != "1"
        Call Desk2DRollbackAndReleaseLock
        !insertmacro Desk2DPassiveOrAbort "Failed to copy external binary"
      ${EndIf}
    {{/each}}
    Push "$PLUGINSDIR\stage\uninstall.exe"
    Push "$INSTDIR\uninstall.exe.new"
    Call Desk2DCopyFileWithRetry
    Pop $0
    ${If} $0 != "1"
      Call Desk2DRollbackAndReleaseLock
      !insertmacro Desk2DPassiveOrAbort "Failed to stage uninstall.exe"
    ${EndIf}

    Push "$PLUGINSDIR\stage\${MAINBINARYNAME}.exe"
    Push "$INSTDIR\${MAINBINARYNAME}.exe.new"
    Call Desk2DCopyFileWithRetry
    Pop $0
    ${If} $0 != "1"
      Call Desk2DRollbackAndReleaseLock
      !insertmacro Desk2DPassiveOrAbort "Failed to stage ${MAINBINARYNAME}.exe"
    ${EndIf}

    !insertmacro Desk2DAtomicSwapMainBinary
  ${Else}
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}" Desk2DRollbackAndReleaseLock
    ; If an earlier interrupted WAL could not be reconciled in PREINSTALL, durably publish
    ; "REPAIR|<HKLM|HKCU>" ONLY NOW (after CheckIfAppIsRunning succeeded and right before modifying
    ; any binary) so cancelling earlier never clobbers a self-healable PENDING/COMMITTED WAL.
    !insertmacro Desk2DEnterRepairTxnIfNeeded

    ; Stage to sibling .d2dtmp files via reparse-safe CreateFileW(CREATE_NEW) + FlushFileBuffers
    ; and commit via atomic MoveFileExW so a failed manual repair never removes the live binary.
    Push "$PLUGINSDIR\stage\${MAINBINARYNAME}.exe"
    Push "$INSTDIR\${MAINBINARYNAME}.exe"
    Call Desk2DInstallFileAtomically
    Pop $0
    ${If} $0 != "1"
      Call Desk2DRollbackAndReleaseLock
      !insertmacro Desk2DPassiveOrAbort "Failed to copy ${MAINBINARYNAME}.exe"
    ${EndIf}

    {{#each resources_dirs}}
      CreateDirectory "$INSTDIR\\{{this}}"
    {{/each}}
    {{#each resources}}
      Push "$PLUGINSDIR\stage\\{{this.[1]}}"
      Push "$INSTDIR\\{{this.[1]}}"
      Call Desk2DInstallFileAtomically
      Pop $0
      ${If} $0 != "1"
        Call Desk2DRollbackAndReleaseLock
        !insertmacro Desk2DPassiveOrAbort "Failed to copy bundled resource"
      ${EndIf}
    {{/each}}
    {{#each binaries}}
      Push "$PLUGINSDIR\stage\\{{this}}"
      Push "$INSTDIR\\{{this}}"
      Call Desk2DInstallFileAtomically
      Pop $0
      ${If} $0 != "1"
        Call Desk2DRollbackAndReleaseLock
        !insertmacro Desk2DPassiveOrAbort "Failed to copy external binary"
      ${EndIf}
    {{/each}}

    Push "$PLUGINSDIR\stage\uninstall.exe"
    Push "$INSTDIR\uninstall.exe"
    Call Desk2DInstallFileAtomically
    Pop $0
    ${If} $0 != "1"
      Call Desk2DRollbackAndReleaseLock
      !insertmacro Desk2DPassiveOrAbort "Failed to copy uninstall.exe"
    ${EndIf}
  ${EndIf}

  ; Create file associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
       !insertmacro APP_ASSOCIATE "{{ext}}" "{{or association.name ext}}" "{{association-description association.description ext}}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0" "Open with ${PRODUCTNAME}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
    {{/each}}
  {{/each}}

  ; Register deep links
  {{#each deep_link_protocols as |protocol| ~}}
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "" "URL:${BUNDLEID} protocol"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  {{/each}}

  ; Save $INSTDIR in registry for future installations (uninstall.exe already staged & installed above)
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR

  !if "${INSTALLMODE}" == "both"
    ; Save install mode to be selected by default for the next installation such as updating
    ; or when uninstalling
    WriteRegStr SHCTX "${UNINSTKEY}" $MultiUser.InstallMode 1
  !endif

  ; Remove old main binary if it doesn't match new main binary name
  ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$OldMainBinaryName"
  ${EndIf}

  ; Save current MAINBINARYNAME for future updates
  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  ; Registry information for add/remove programs
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  !if "${INSTALLMODE}" == "both"
    ${If} $MultiUser.InstallMode == "AllUsers"
      WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\" /AllUsers"
    ${Else}
      WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\" /CurrentUser"
    ${EndIf}
  !else
    WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  !endif
  ; Maintenance protocol capability markers (2 + matching version = enforces /DESK2D_MAINT_UNINST
  ; exit 77 and /DESK2D_MAINT_VER exit 78 under lock before deleting any files or registry keys).
  WriteRegDWORD SHCTX "${UNINSTKEY}" "Desk2DMaintProto" 2
  WriteRegStr SHCTX "${UNINSTKEY}" "Desk2DMaintProtoVer" "${VERSION}"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"

  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $InstalledSize $InstalledFileCount $InstalledDirCount
  IntOp $InstalledSize $InstalledSize + ${ESTIMATEDSIZE}
  IntFmt $InstalledSize "0x%08X" $InstalledSize
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$InstalledSize"

  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  ; Create start menu shortcut
  !insertmacro MUI_STARTMENU_WRITE_BEGIN Application
    Call CreateOrUpdateStartMenuShortcut
  !insertmacro MUI_STARTMENU_WRITE_END

  ; Create desktop shortcut for silent and passive installers
  ; because finish page will be skipped
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif

  ; Auto close this page for passive mode
  ${If} $PassiveMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

; Arguments passed with the `/ARGS` flag,
; forwarded to the app when it is started by the installer
Var LaunchArgs

Function .onInstSuccess
  ; Check for `/R` flag only in silent and passive installers because
  ; GUI installer has a toggle for the user to (re)start the app
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/R" $LaunchArgs
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/ARGS" $LaunchArgs
      ; If a forwarded drawing path contained an unquoted apostrophe (e.g. C:\Bob's\plan.dwg),
      ; FileFunc's GetOptions could swallow our trailing /DESK2D_TARGET="..." into $LaunchArgs.
      ; Strip any /DESK2D_TARGET= suffix before relaunching Desk2D.
      Push $0
      ${StrLoc} $0 $LaunchArgs '/DESK2D_TARGET=' ">"
      StrCmp $0 "" +2
        StrCpy $LaunchArgs $LaunchArgs $0
      Pop $0
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$LaunchArgs"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  StrCpy $Desk2DOrigSilent "0"
  IfSilent 0 +2
    StrCpy $Desk2DOrigSilent "1"
  StrCpy $Desk2DUninstIsPassive "0"
  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
    StrCpy $Desk2DUninstIsPassive "1"
  ${EndIf}

  ; Pre-extract and verify runtime plugins BEFORE MULTIUSER_UNINIT or any other plugin call.
  ; SetErrorLevel 2 unconditionally across InitPluginsDir so even /S or /P /S exits with code 2
  ; (not 0) if NSIS's generated initializer (build.cpp:3860) calls Quit on failure. Under /P
  ; passive mode (not /S), also assert SetSilent silent to suppress native extraction modals.
  ; Check Errors BEFORE popping plugin results so failed DLL loads never consume pushed arguments.
  SetErrorLevel 2
  ${If} $PassiveMode = 1
  ${AndIf} $Desk2DOrigSilent != "1"
    SetSilent silent
  ${EndIf}
  InitPluginsDir
  ClearErrors
  UserInfo::GetAccountType
  ${If} ${Errors}
    Goto desk2d_unoninit_plugin_fail
  ${EndIf}
  Pop $0
  ClearErrors
  System::Call 'kernel32::GetCurrentProcessId() i .r0'
  ${If} ${Errors}
    Goto desk2d_unoninit_plugin_fail
  ${EndIf}
  ClearErrors
  nsis_tauri_utils::StrReplace "a" "b" "c"
  ${If} ${Errors}
    Goto desk2d_unoninit_plugin_fail
  ${EndIf}
  Pop $0
  SetErrorLevel -1
  ${If} $PassiveMode = 1
  ${AndIf} $Desk2DOrigSilent != "1"
    SetSilent normal
  ${EndIf}
  Goto desk2d_unoninit_plugins_ok

desk2d_unoninit_plugin_fail:
  ${If} $PassiveMode <> 1
  ${AndIf} $Desk2DOrigSilent != "1"
    MessageBox MB_OK|MB_ICONSTOP "Uninstall could not initialize its required runtime plugin. Please check free disk space in %TEMP% and try again."
  ${EndIf}
  SetErrorLevel 2
  Quit

desk2d_unoninit_plugins_ok:

  !insertmacro SetContext

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_UNINIT
    ; Apply exact standalone /AllUsers and /CurrentUser switches via CompareStringOrdinal (never
    ; MultiUser.nsh's substring StrStr or modal unprivileged dialog under /P).
    Push "/AllUsers"
    Call un.Desk2DHasExactCmdSwitch
    Pop $0
    Push "/CurrentUser"
    Call un.Desk2DHasExactCmdSwitch
    Pop $1
    ${If} $0 == "1"
    ${AndIf} $1 == "1"
      System::Call 'kernel32::OutputDebugStringW(w "Desk2D uninstall: conflicting /AllUsers and /CurrentUser switches")'
      ${IfNot} ${Silent}
      ${AndIf} $PassiveMode <> 1
        MessageBox MB_OK|MB_ICONSTOP "Cannot specify both /AllUsers and /CurrentUser."
      ${EndIf}
      SetErrorLevel 1
      Quit
    ${ElseIf} $0 == "1"
      Call un.Desk2DIsElevatedProcess
      Pop $0
      ${If} $0 == "1"
      ${AndIf} $MultiUser.Privileges == "Admin"
        Call un.MultiUser.InstallMode.AllUsers
      ${Else}
        System::Call 'kernel32::OutputDebugStringW(w "Desk2D uninstall: /AllUsers rejected without elevation")'
        ${IfNot} ${Silent}
        ${AndIf} $PassiveMode <> 1
          MessageBox MB_OK|MB_ICONSTOP "${MULTIUSER_INIT_TEXT_ALLUSERSNOTPOSSIBLE}"
        ${EndIf}
        SetErrorLevel 1
        Quit
      ${EndIf}
    ${ElseIf} $1 == "1"
      Call un.MultiUser.InstallMode.CurrentUser
    ${EndIf}
  !endif

  ; Skip MUI_UNGETLANGUAGE in silent or passive (/P) mode so missing HKCU language state never
  ; opens a blocking language selection dialog during unattended uninstall.
  ${IfNot} ${Silent}
  ${AndIf} $PassiveMode <> 1
    !insertmacro MUI_UNGETLANGUAGE
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  ; Delete app data without user interaction (e.g. in silent or passive mode),
  ; also pre-checks the `Delete app data` check box in interactive mode.
  ; Require exact standalone /DELETEAPPDATA switch (rejects /DELETEAPPDATA=false etc.).
  Push "/DELETEAPPDATA"
  Call un.Desk2DHasExactCmdSwitch
  Pop $0
  ${If} $0 == "1"
    StrCpy $DeleteAppDataCheckboxState 1
  ${EndIf}

  ; Set when launched by PageLeaveReinstall ("Uninstall before installing") so NSIS_HOOK_PREUNINSTALL
  ; re-checks desk2d.txn (exit 77) AND verifies live DisplayVersion + ownership match /DESK2D_MAINT_VER=
  ; (exit 78) under all locks before deleting any file or registry key.
  StrCpy $Desk2DMaintUninst ""
  StrCpy $Desk2DMaintExpectedVer ""
  ${GetOptions} $CMDLINE "/DESK2D_MAINT_UNINST" $0
  ${IfNot} ${Errors}
    StrCpy $Desk2DMaintUninst "1"
    ; Parse /DESK2D_MAINT_VER="<ver>" directly via UnStrLoc (19-char prefix) for quote-exact matching.
    ${UnStrLoc} $0 $CMDLINE '/DESK2D_MAINT_VER="' ">"
    ${If} $0 != ""
      IntOp $0 $0 + 19
      StrCpy $Desk2DMaintExpectedVer $CMDLINE "" $0
      ${UnStrLoc} $0 $Desk2DMaintExpectedVer '"' ">"
      ${If} $0 != ""
        StrCpy $Desk2DMaintExpectedVer $Desk2DMaintExpectedVer $0
      ${Else}
        StrCpy $Desk2DMaintExpectedVer ""
      ${EndIf}
    ${EndIf}
  ${EndIf}
FunctionEnd

{{#if deep_link_protocols}}
; Command a deep link protocol is registered to open,
; used to check whether the protocol belongs to this app
Var DeepLinkCommand
{{/if}}

Section Uninstall
  ; Verify runtime plugin DLLs (nsis_tauri_utils.dll, UserInfo.dll, System.dll) in $PLUGINSDIR
  ; BEFORE acquiring desk2d.lck so no implicit EW_EXTRACTFILE modal dialog can run under lock
  ; (and suppress native extraction dialogs under /P passive mode). Check Errors BEFORE popping
  ; plugin results so failed DLL loads never consume pushed arguments off the stack.
  StrCpy $R0 "0"
  ${If} $PassiveMode = 1
  ${AndIfNot} ${Silent}
    StrCpy $R0 "1"
    SetSilent silent
  ${EndIf}
  InitPluginsDir
  ClearErrors
  nsis_tauri_utils::StrReplace "a" "b" "c"
  ${If} ${Errors}
    !insertmacro Desk2DPassiveOrAbort "Failed to load nsis_tauri_utils plugin"
  ${EndIf}
  Pop $0
  ClearErrors
  UserInfo::GetAccountType
  ${If} ${Errors}
    !insertmacro Desk2DPassiveOrAbort "Failed to load UserInfo plugin"
  ${EndIf}
  Pop $0
  ClearErrors
  System::Call 'kernel32::GetCurrentProcessId() i .r0'
  ${If} ${Errors}
    ; Do not re-invoke System::Call when System.dll itself failed to load.
    ${If} $PassiveMode = 1
      SetErrorLevel 2
      Quit
    ${EndIf}
    Abort "Failed to load System plugin"
  ${EndIf}
  ${If} $R0 == "1"
    SetSilent normal
  ${EndIf}

  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif

  ; Only check running process and delete files in $INSTDIR when this uninstaller actually owns
  ; $INSTDIR\desk2d.lck ($Desk2DUninstLockHandle valid). If $INSTDIR was absent at preflight,
  ; never delete files that another user/account might subsequently install at that path.
  ${If} $Desk2DUninstLockHandle <> 0
  ${AndIf} $Desk2DUninstLockHandle <> -1
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}" un.Desk2DReleaseUninstLock
  ${EndIf}

  ; Clean up Desk2D file associations ONLY AFTER CheckIfAppIsRunning succeeds (still under lock),
  ; AND ONLY when this uninstaller's $INSTDIR owns the active registry installation (so uninstalling
  ; an old folder never strips associations belonging to a newer installation in another folder).
  ${If} $Desk2DUninstOwnsReg == "1"
    !ifmacrodef Desk2DCleanupFileAssociations
      !insertmacro Desk2DCleanupFileAssociations
    !endif
  ${EndIf}

  ; Delete the app directory and its content from disk ONLY while holding $INSTDIR\desk2d.lck.
  ${If} $Desk2DUninstLockHandle <> 0
  ${AndIf} $Desk2DUninstLockHandle <> -1
    ; Delete main executable
    Delete "$INSTDIR\${MAINBINARYNAME}.exe"

    ; Delete resources
    {{#each resources}}
      Delete "$INSTDIR\\{{this.[1]}}"
    {{/each}}

    ; Delete external binaries
    {{#each binaries}}
      Delete "$INSTDIR\\{{this}}"
    {{/each}}

    ; Delete uninstaller and leftover updater temp/backup files
    Delete "$INSTDIR\uninstall.exe"
    Delete "$INSTDIR\${MAINBINARYNAME}.exe.preupdate"
    Delete "$INSTDIR\${MAINBINARYNAME}.exe.preupdate.d2dtmp"
    Delete "$INSTDIR\${MAINBINARYNAME}.exe.d2dtmp"
    Delete "$INSTDIR\${MAINBINARYNAME}.exe.new"
    Delete "$INSTDIR\uninstall.exe.preupdate"
    Delete "$INSTDIR\uninstall.exe.preupdate.d2dtmp"
    Delete "$INSTDIR\uninstall.exe.d2dtmp"
    Delete "$INSTDIR\uninstall.exe.new"
    Delete "$INSTDIR\desk2d.txn"
    Delete "$INSTDIR\desk2d.txn.d2dtmp"

    {{#each resources_ancestors}}
    RMDir /REBOOTOK "$INSTDIR\\{{this}}"
    {{/each}}
  ${EndIf}

  ; Delete app associations only if this $INSTDIR owns the active installation registration.
  ${If} $Desk2DUninstOwnsReg == "1"
    {{#each file_associations as |association| ~}}
      {{#each association.ext as |ext| ~}}
        !insertmacro APP_UNASSOCIATE "{{ext}}" "{{or association.name ext}}"
      {{/each}}
    {{/each}}
  ${EndIf}

  ; Delete deep links
  {{#each deep_link_protocols as |protocol| ~}}
    ReadRegStr $DeepLinkCommand SHCTX "Software\Classes\\{{protocol}}\shell\open\command" ""
    ${If} $DeepLinkCommand == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey SHCTX "Software\Classes\\{{protocol}}"
    ${EndIf}
  {{/each}}

  ; Remove shortcuts if not updating
  ${If} $UpdateMode <> 1
    ${If} $Desk2DUninstOwnsReg == "1"
      !insertmacro DeleteAppUserModelId
    ${EndIf}

    ; Remove start menu shortcut
    !insertmacro MUI_STARTMENU_GETFOLDER Application $AppStartMenuFolder
    !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      RMDir "$SMPROGRAMS\$AppStartMenuFolder"
    ${EndIf}
    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}

    ; Remove desktop shortcuts
    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}

  ; Remove registry information for add/remove programs ONLY when this $INSTDIR still owns the
  ; active installation registration (prevents an old-folder uninstaller from erasing another
  ; active folder's Uninstall entry and breaking WAL ownership/recovery for that folder!).
  ${If} $Desk2DUninstOwnsReg == "1"
    !if "${INSTALLMODE}" == "both"
      DeleteRegKey SHCTX "${UNINSTKEY}"
    !else if "${INSTALLMODE}" == "perMachine"
      DeleteRegKey HKLM "${UNINSTKEY}"
    !else
      DeleteRegKey HKCU "${UNINSTKEY}"
    !endif

    ; Removes the Autostart entry for ${PRODUCTNAME} from the HKCU Run key if it exists.
    ; This ensures the program does not launch automatically after uninstallation if it exists.
    ; If it doesn't exist, it does nothing.
    ; We do this when not updating (to preserve the registry value on updates)
    ${If} $UpdateMode <> 1
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
    ${EndIf}
  ${EndIf}

  ; Delete app data if the checkbox is selected
  ; and if not updating
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ${If} $Desk2DUninstOwnsManu == "1"
      ; Clear the install location $INSTDIR from registry
      DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
      DeleteRegKey /ifempty SHCTX "${MANUKEY}"

      ; Clear the install language from registry
      DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
      DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
      DeleteRegKey /ifempty HKCU "${MANUKEY}"
    ${EndIf}

    ; Only delete shared AppData folders with positive ownership AND cross-account race-safe
    ; atomic stage-rename + post-rename opposite-scope verification (restores if another scope
    ; appears concurrently, never deleting AppData used by a surviving installation).
    ${If} $Desk2DUninstCanDeleteAppData == "1"
      SetShellVarContext current
      Push "$APPDATA\${BUNDLEID}"
      Call un.Desk2DSafeDeleteAppDataDir
      Push "$LOCALAPPDATA\${BUNDLEID}"
      Call un.Desk2DSafeDeleteAppDataDir
    ${EndIf}
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif

  ; Remove the now-empty installation directory after POSTUNINSTALL releases desk2d.lck,
  ; ONLY when this uninstaller actually locked $INSTDIR.
  ${If} $Desk2DUninstHadDirLock == "1"
    RMDir "$INSTDIR"
  ${EndIf}

  ; Auto close if passive mode or updating
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

!if "${INSTALLMODE}" == "both"
Function SetMultiUserInstallLocation
  ; MultiUser defaults to the installer's Program Files folder. Use the app's
  ; architecture when a native x64 installer contains a 32-bit application.
  !if "${ARCH}" == "x86"
    ${If} $MultiUser.InstallMode == "AllUsers"
      StrCpy $INSTDIR "$PROGRAMFILES32\${PRODUCTNAME}"
    ${EndIf}
  !endif

  Call RestorePreviousInstallLocation
FunctionEnd
!endif

Function RestorePreviousInstallLocation
  ; Install dir passed with `/D=` takes precedence
  ${If} $CmdLineInstallDir != ""
    StrCpy $INSTDIR $CmdLineInstallDir
    Return
  ${EndIf}

  ReadRegStr $PreviousInstallDir SHCTX "${MANUPRODUCTKEY}" ""
  StrCmp $PreviousInstallDir "" +2 0
    StrCpy $INSTDIR $PreviousInstallDir
FunctionEnd

Function Skip
  Abort
FunctionEnd

Function SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd
Function SkipIfPassiveOrUpdate
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    Abort
  ${EndIf}
FunctionEnd
Function un.SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd
