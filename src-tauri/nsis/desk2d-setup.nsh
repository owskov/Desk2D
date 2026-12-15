; Interactive setup only. These local checks guide the user. The transactional
; installer hooks remain authoritative for permissions, locks and maintenance.
Var D2DUserOption
Var D2DSharedOption
Var D2DAdvanced
Var D2DChooseFolder
Var D2DRecommendation
Var D2DUserVersion
Var D2DSharedVersion
Var D2DExplicitScope

!include "${TAURIDIR}\nsis\desk2d-checks.nsh"

Function D2DBrowser
  Pop $0
  ExecShell "open" "https://desk2d.com/app/"
FunctionEnd

Function D2DOpenStore
  Pop $0
  ${If} $D2DStoreClient = 1
    ClearErrors
    ExecShell "open" "ms-windows-store://pdp/?ProductId=9PDX50LBDZB5"
    ${IfNot} ${Errors}
      Return
    ${EndIf}
  ${EndIf}
  ExecShell "open" "https://apps.microsoft.com/detail/9PDX50LBDZB5"
FunctionEnd

Function D2DSetupPage
  Call SkipIfPassiveOrUpdate
  !insertmacro MUI_HEADER_TEXT "Set up Desk2D ${VERSION}" "Local checks for this Windows account"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    MessageBox MB_ICONSTOP "Setup could not open. Try again or use https://desk2d.com/app/"
    Quit
  ${EndIf}
  Call D2DSystemSummary
  ${NSD_CreateLabel} 0 0 100% 20u "$D2DStatus"
  Pop $0
  Call D2DStoreVersion
  Call FindWixInstall
  ReadRegStr $D2DUserVersion HKCU "${UNINSTKEY}" "DisplayVersion"
  ReadRegStr $D2DSharedVersion HKLM "${UNINSTKEY}" "DisplayVersion"
  StrCpy $D2DRecommendation "Choose Just for me for a personal installation, including on a shared server. Only install where permitted."
  ${If} $D2DUserVersion != ""
    StrCpy $D2DRecommendation "Your copy ($D2DUserVersion) was found. Keep Just for me to update or repair it."
  ${ElseIf} $D2DSharedVersion != ""
    StrCpy $D2DRecommendation "Shared copy found ($D2DSharedVersion). Update it as administrator after everyone has saved and closed Desk2D."
  ${EndIf}
  ${If} $D2DStore != ""
  ${AndIf} $D2DUserVersion == ""
  ${AndIf} $D2DSharedVersion == ""
    StrCpy $D2DRecommendation "Microsoft Store copy found ($D2DStore). Update in Store to avoid a second copy."
  ${EndIf}
  ${If} $WixSearchResult != ""
    ReadRegStr $0 HKLM "$WixSearchResult" "DisplayVersion"
    StrCpy $D2DRecommendation "MSI installation found ($0). Update with MSI. Cancel to keep it, or continue to review replacement options."
  ${EndIf}
  ${NSD_CreateLabel} 0 22u 100% 28u "$D2DRecommendation"
  Pop $0
  ${NSD_CreateRadioButton} 0 54u 100% 13u "Just for me"
  Pop $D2DUserOption
  ${NSD_CreateRadioButton} 0 71u 100% 13u "Everyone on this computer (administrator)"
  Pop $D2DSharedOption
  Call Desk2DIsElevatedProcess
  Pop $0
  ${If} $0 != 1
  ${OrIf} $MultiUser.Privileges != "Admin"
  ${OrIf} $D2DExplicitScope == "CurrentUser"
    EnableWindow $D2DSharedOption 0
  ${EndIf}
  ${If} $D2DExplicitScope == "AllUsers"
    EnableWindow $D2DUserOption 0
  ${EndIf}
  ${If} $MultiUser.InstallMode == "AllUsers"
    ${NSD_Check} $D2DSharedOption
  ${Else}
    ${NSD_Check} $D2DUserOption
  ${EndIf}
  ${NSD_CreateCheckbox} 0 92u 100% 14u "Advanced options (installation folder)"
  Pop $D2DAdvanced
  ${If} $D2DChooseFolder = 1
    ${NSD_Check} $D2DAdvanced
  ${EndIf}
  ${If} $D2DStore != ""
    ${NSD_CreateLink} 0 110u 100% 13u "Open Desk2D in Microsoft Store"
    Pop $0
    ${NSD_OnClick} $0 D2DOpenStore
  ${EndIf}
  ${NSD_CreateLink} 0 128u 100% 13u "Use Desk2D in the browser without installing"
  Pop $0
  ${NSD_OnClick} $0 D2DBrowser
  ${If} $WixSearchResult == ""
  ${AndIf} $D2DUserVersion == ""
  ${AndIf} $D2DSharedVersion == ""
    GetDlgItem $0 $HWNDPARENT 1
    ${NSD_SetText} $0 "Install"
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function D2DLeaveSetup
  StrCpy $ReinstallPageCheck ""
  ${NSD_GetState} $D2DAdvanced $D2DChooseFolder
  ${NSD_GetState} $D2DSharedOption $0
  ${If} $0 = 1
    Call Desk2DIsElevatedProcess
    Pop $0
    ${If} $0 != 1
    ${OrIf} $MultiUser.Privileges != "Admin"
    ${OrIf} $D2DExplicitScope == "CurrentUser"
      MessageBox MB_ICONEXCLAMATION "Choose Just for me or run setup as an administrator for a shared installation."
      Abort
    ${EndIf}
    ${If} $D2DUserVersion != ""
    ${AndIf} $D2DSharedVersion == ""
      MessageBox MB_YESNO|MB_DEFBUTTON2 "A personal copy already exists. Install a separate shared copy?" IDYES +2
      Abort
    ${EndIf}
    Call MultiUser.InstallMode.AllUsers
  ${Else}
    ${If} $D2DExplicitScope == "AllUsers"
      Abort
    ${EndIf}
    ${If} $D2DSharedVersion != ""
    ${AndIf} $D2DUserVersion == ""
      MessageBox MB_YESNO|MB_DEFBUTTON2 "A shared copy already exists. Install a separate personal copy?" IDYES +2
      Abort
    ${EndIf}
    Call MultiUser.InstallMode.CurrentUser
  ${EndIf}
  ${If} $D2DStore != ""
  ${AndIf} $D2DUserVersion == ""
  ${AndIf} $D2DSharedVersion == ""
    MessageBox MB_YESNO|MB_DEFBUTTON2 "Desk2D is already installed via Microsoft Store. Continue with a separate installation?" IDYES +2
    Abort
  ${EndIf}
  ${If} $D2DChooseFolder != 1
    Call D2DCheckDestination
    ${If} $D2DProblem != ""
      MessageBox MB_ICONEXCLAMATION "$D2DProblem"
      ${NSD_Check} $D2DAdvanced
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

Function D2DLeaveDirectory
  Call D2DCheckDestination
  ${If} $D2DProblem != ""
    MessageBox MB_ICONEXCLAMATION "$D2DProblem"
    Abort
  ${EndIf}
FunctionEnd
