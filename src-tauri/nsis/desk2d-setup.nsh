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

!include "${TAURIDIR}\nsis\desk2d-open.nsh"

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

; NSIS picks the language table when .onInit returns. Only offer to reopen
; a plain interactive setup, never drop or forward deployment arguments.
Function D2DSwitchLanguage
  Pop $0
  ClearErrors
  ${If} $LANGUAGE = 1030
    Exec '"$EXEPATH" /LANG=en'
  ${Else}
    Exec '"$EXEPATH" /LANG=da'
  ${EndIf}
  ${If} ${Errors}
    MessageBox MB_ICONEXCLAMATION "$(D2DLanguageError)"
    Return
  ${EndIf}
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x10, p 0, p 0)'
  Quit
FunctionEnd

Function D2DSetupPage
  Call SkipIfPassiveOrUpdate
  !insertmacro MUI_HEADER_TEXT "$(D2DHeader)" "$(D2DChecks)"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    MessageBox MB_ICONSTOP "$(D2DSetupError)"
    Quit
  ${EndIf}
  Call D2DSystemSummary
  ${NSD_CreateLabel} 0 0 -45u 13u "✓  $D2DStatus"
  Pop $0
  SetCtlColors $0 167044 transparent
  ${GetParameters} $0
  ${If} $CmdLineInstallDir != ""
    StrCpy $0 "/D"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "/LANG=da"
  ${OrIf} $0 == "/LANG=en"
    ${NSD_CreateLink} -40u 0 40u 13u "$(D2DSwitch)"
    Pop $0
    ${NSD_OnClick} $0 D2DSwitchLanguage
  ${EndIf}
  ${If} $D2DWebView = 1
    ${NSD_CreateLabel} 0 14u 100% 14u "✓  $(D2DReady)"
    Pop $0
    SetCtlColors $0 167044 transparent
  ${Else}
    ${NSD_CreateLabel} 0 14u 100% 14u "$(D2DDownload)"
    Pop $0
  ${EndIf}

  Call D2DStoreVersion
  Call FindWixInstall
  ReadRegStr $D2DUserVersion HKCU "${UNINSTKEY}" "DisplayVersion"
  ReadRegStr $D2DSharedVersion HKLM "${UNINSTKEY}" "DisplayVersion"
  StrCpy $D2DRecommendation "$(D2DPersonal)"
  StrCpy $R0 65u
  ${If} $WixSearchResult != ""
    StrCpy $D2DRecommendation "$(D2DMSI)"
  ${ElseIf} $D2DUserVersion != ""
    StrCpy $D2DRecommendation "$(D2DExisting)"
    ${If} $D2DUserVersion == "${VERSION}"
    ${AndIf} $MultiUser.InstallMode == "CurrentUser"
    ${AndIf} $D2DWebView = 1
      Call D2DVerifyCopy
      ${If} $D2DOpenPin != 0
        Call D2DReleaseOpenPin
        StrCpy $D2DRecommendation "$(D2DSame)"
        ${NSD_CreateButton} 0 56u 100u 19u "$(D2DOpen)"
        Pop $0
        ${NSD_OnClick} $0 D2DOpenExisting
        StrCpy $R0 80u
      ${EndIf}
    ${EndIf}
  ${ElseIf} $D2DSharedVersion != ""
    StrCpy $D2DRecommendation "$(D2DShared)"
  ${ElseIf} $D2DStore != ""
    StrCpy $D2DRecommendation "$(D2DStoreCopy)"
    ${NSD_CreateLink} 0 58u 100% 15u "$(D2DOpenStore)"
    Pop $0
    ${NSD_OnClick} $0 D2DOpenStore
    StrCpy $R0 80u
  ${EndIf}
  ${NSD_CreateLabel} 0 32u 100% 25u "$D2DRecommendation"
  Pop $0
  ${NSD_CreateRadioButton} 0 $R0 100% 13u "$(D2DMe)"
  Pop $D2DUserOption
  ${NSD_CreateRadioButton} 0 95u 100% 13u "$(D2DAll)"
  Pop $D2DSharedOption
  Call Desk2DIsElevatedProcess
  Pop $0
  StrCpy $R0 111u
  ${If} $0 != 1
  ${OrIf} $MultiUser.Privileges != "Admin"
  ${OrIf} $D2DExplicitScope == "CurrentUser"
    EnableWindow $D2DSharedOption 0
    ShowWindow $D2DSharedOption ${SW_HIDE}
    StrCpy $R0 97u
  ${EndIf}
  ${If} $D2DExplicitScope == "AllUsers"
    EnableWindow $D2DUserOption 0
    ShowWindow $D2DUserOption ${SW_HIDE}
  ${EndIf}
  ${If} $MultiUser.InstallMode == "AllUsers"
    ${NSD_Check} $D2DSharedOption
  ${Else}
    ${NSD_Check} $D2DUserOption
  ${EndIf}
  ${NSD_CreateCheckbox} 0 $R0 100% 14u "$(D2DAdvanced)"
  Pop $D2DAdvanced
  ${If} $D2DChooseFolder = 1
    ${NSD_Check} $D2DAdvanced
  ${EndIf}
  ${NSD_CreateLink} 0 130u 100% 13u "$(D2DBrowser)"
  Pop $0
  ${NSD_OnClick} $0 D2DBrowser
  GetDlgItem $0 $HWNDPARENT 1
  ${If} $WixSearchResult == ""
  ${AndIf} $D2DUserVersion == ""
  ${AndIf} $D2DSharedVersion == ""
    ${NSD_SetText} $0 "$(^InstallBtn)"
  ${Else}
    ${NSD_SetText} $0 "$(^NextBtn)"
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
      MessageBox MB_ICONEXCLAMATION "$(D2DAdmin)"
      Abort
    ${EndIf}
    ${If} $D2DUserVersion != ""
    ${AndIf} $D2DSharedVersion == ""
      MessageBox MB_YESNO|MB_DEFBUTTON2 "$(D2DExtraShared)" IDYES +2
      Abort
    ${EndIf}
    Call MultiUser.InstallMode.AllUsers
  ${Else}
    ${If} $D2DExplicitScope == "AllUsers"
      Abort
    ${EndIf}
    ${If} $D2DSharedVersion != ""
    ${AndIf} $D2DUserVersion == ""
      MessageBox MB_YESNO|MB_DEFBUTTON2 "$(D2DExtraPersonal)" IDYES +2
      Abort
    ${EndIf}
    Call MultiUser.InstallMode.CurrentUser
  ${EndIf}
  ${If} $D2DStore != ""
  ${AndIf} $D2DUserVersion == ""
  ${AndIf} $D2DSharedVersion == ""
    MessageBox MB_YESNO|MB_DEFBUTTON2 "$(D2DExtraStore)" IDYES +2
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
