; Desk2D process guard, derived from Tauri v2.13.0 process.nsh
; Copyright (c) 2017 - Present Tauri Apps Contributors -- MIT License
; See LICENSE-TAURI-MIT.txt. Never request shutdown, including silent maintenance.
Var RestartManagerSession

!macro CheckIfAppIsRunning executablePath productName releaseLockFn
  !define UniqueID ${__LINE__}
  IfFileExists "${executablePath}" 0 clear_${UniqueID}
  ; Query the exact file across sessions. A different user's private copy
  ; elsewhere on the host does not prevent this installation.
  !insertmacro RestartManager_StartSession $RestartManagerSession
  ${If} $RestartManagerSession != ""
    !insertmacro RestartManager_RegisterFile $RestartManagerSession "${executablePath}"
    ${If} $0 = 0
      System::Call 'rstrtmgr::RmGetList(i $RestartManagerSession, *i .r1, *i 0, p 0, *i .r3) i .r0'
    ${EndIf}
    !insertmacro RestartManager_EndSession $RestartManagerSession
    StrCmp $0 234 busy_${UniqueID}
  ${EndIf}
  ; Restart Manager can be unavailable on managed hosts. Also require an
  ; exclusive writable handle before changing any part of an existing copy.
  System::Call 'kernel32::CreateFileW(w "${executablePath}", i 0x40000000, i 0, p 0, i 3, i 0x00200000, p 0) p .r0'
  IntCmp $0 -1 busy_${UniqueID}
  IntCmp $0 0 busy_${UniqueID}
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto clear_${UniqueID}
busy_${UniqueID}:
  Call ${releaseLockFn}
  SetErrorLevel 2
  IfSilent 0 +2
    Quit
  ${If} $PassiveMode = 1
    Quit
  ${EndIf}
  MessageBox MB_ICONEXCLAMATION|MB_OK "This copy of ${productName} is in use or cannot be changed. Save work and close it in all sessions using this installation, then retry. If access is restricted, use the browser version or ask your administrator."
  Abort
clear_${UniqueID}:
  !undef UniqueID
!macroend
