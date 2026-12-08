; Desk2D NSIS Process Check
; Derived from Tauri v2.13.0 tauri-bundler includes/process.nsh
; Copyright (c) 2017 - Present Tauri Apps Contributors -- MIT License (full notice in src-tauri/nsis/LICENSE-TAURI-MIT.txt)
; Desk2D customization:
;   Accepts a releaseLockFn argument and invokes it synchronously BEFORE Abort so passive/GUI
;   installer and uninstaller pages never pause on InstFiles while still holding desk2d.lck.

!define /ifndef ERROR_MORE_DATA 234

; Messages shown to the user, with the `{{product_name}}`
; placeholder of the language strings already replaced
Var AppRunningMessage
Var AppRunningPrompt
Var FailedToKillAppMessage

; Handle of the restart manager session, empty if it could not be started
Var RestartManagerSession

!macro CheckIfAppIsRunning executablePath productName releaseLockFn
  !define UniqueID ${__LINE__}

  ; Replace {{product_name}} placeholder in the messages with the passed product name
  nsis_tauri_utils::StrReplace "$(appRunning)" "{{product_name}}" "${productName}"
  Pop $AppRunningMessage
  nsis_tauri_utils::StrReplace "$(appRunningOkKill)" "{{product_name}}" "${productName}"
  Pop $AppRunningPrompt
  nsis_tauri_utils::StrReplace "$(failedToKillApp)" "{{product_name}}" "${productName}"
  Pop $FailedToKillAppMessage

  !insertmacro RestartManager_StartSession $RestartManagerSession
  ${If} $RestartManagerSession != ""
    ; The restart manager results have to stay in the registers,
    ; the System plugin can only write its output to one of them.
    ; `RestartManager_RegisterFile` writes its result to `$0`
    !insertmacro RestartManager_RegisterFile $RestartManagerSession "${executablePath}"
    ${If} $0 = 0
      System::Call 'RSTRTMGR::RmGetList(p $RestartManagerSession, *i .r1, *i .r2, p 0, *i .r3) i .r0'
      ; ERROR_SUCCESS means no running processes, ERROR_MORE_DATA means there're some
      ${If} $0 = ${ERROR_MORE_DATA}
        ; The installer doesn't have permission to shut down the app (for example when the app runs elevated),
        ; so RmShutdown would fail with ERROR_FAIL_SHUTDOWN. Ask the user to close it instead of offering to kill it.
        ; `RmGetList` writes the reboot reasons to `$3`
        IntOp $0 $3 & ${RmRebootReasonPermissionDenied}
        ${If} $0 <> 0
          nsis_tauri_utils::StrReplace "$(noPermissionToCloseApp)" "{{product_name}}" "${productName}"
          Pop $AppRunningMessage
          StrCpy $FailedToKillAppMessage $AppRunningMessage
          Goto kill_failed_${UniqueID}
        ${EndIf}
        IfSilent kill_${UniqueID} 0
        ${IfThen} $PassiveMode != 1 ${|} MessageBox MB_OKCANCEL $AppRunningPrompt IDOK kill_${UniqueID} IDCANCEL cancel_${UniqueID} ${|}
        kill_${UniqueID}:
          ; Call manually here to get the result
          ; !insertmacro RestartManager_Shutdown $RestartManagerSession
          System::Call 'RSTRTMGR::RmShutdown(p $RestartManagerSession, i ${RmForceShutdown}, p 0) i .r0'
          ${If} $0 = 0
            Goto app_check_done_${UniqueID}
          ${EndIf}
        kill_failed_${UniqueID}:
          IfSilent silent_${UniqueID} ui_${UniqueID}
          silent_${UniqueID}:
            !insertmacro WriteErrorToConsole "$AppRunningMessage$\n"
            !insertmacro RestartManager_EndSession $RestartManagerSession
            Call ${releaseLockFn}
            Abort
          ui_${UniqueID}:
            !insertmacro RestartManager_EndSession $RestartManagerSession
            Call ${releaseLockFn}
            ${If} $PassiveMode = 1
              System::Call 'kernel32::OutputDebugStringW(w "Desk2D passive: failed to close running app")'
              SetErrorLevel 2
              Quit
            ${EndIf}
            Abort $FailedToKillAppMessage
        cancel_${UniqueID}:
          !insertmacro RestartManager_EndSession $RestartManagerSession
          Call ${releaseLockFn}
          Abort $AppRunningMessage
        app_check_done_${UniqueID}:
      ${EndIf}
    ${EndIf}
    !insertmacro RestartManager_EndSession $RestartManagerSession
  ${EndIf}

  !undef UniqueID
!macroend
