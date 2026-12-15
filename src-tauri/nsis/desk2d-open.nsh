; A matching version string alone is not enough. Compare the registered EXE
; with this package and keep its read-only handle pinned through process creation.
Var D2DOpenPath
Var D2DOpenPin
Var D2DExpectedHash

Function D2DReleaseOpenPin
  ${If} $D2DOpenPin != 0
    System::Call 'kernel32::CloseHandle(p $D2DOpenPin)'
    StrCpy $D2DOpenPin 0
  ${EndIf}
FunctionEnd

Function D2DVerifyCopy
  StrCpy $D2DOpenPin 0
  ; Never launch an existing user-controlled installation from an elevated process.
  Call Desk2DIsElevatedProcess
  Pop $0
  ${If} $0 != 0
    Return
  ${EndIf}
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  ReadRegStr $1 SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $0 != "${VERSION}"
  ${OrIf} $1 != "${MAINBINARYNAME}.exe"
    Return
  ${EndIf}
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "InstallLocation"
  Push $0
  Call Desk2DNormalizeDir
  Pop $0
  ReadRegStr $1 SHCTX "${MANUPRODUCTKEY}" ""
  ${If} $0 != $1
    Return
  ${EndIf}
  Push $0
  Call Desk2DIsAbsoluteDriveDir
  Pop $1
  ${If} $1 != 1
    Return
  ${EndIf}
  Push $0
  Call Desk2DHasReparsePointInPath
  Pop $1
  Push $0
  Call Desk2DHasTxnInDir
  Pop $2
  ${If} $1 != 0
  ${OrIf} $2 != 0
    Return
  ${EndIf}
  StrCpy $D2DOpenPath "$0\${MAINBINARYNAME}.exe"
  ${If} $D2DExpectedHash == ""
    InitPluginsDir
    ClearErrors
    File "/oname=$PLUGINSDIR\desk2d-reference.bin" "${MAINBINARYSRCPATH}"
    IfErrors done
    Push "$PLUGINSDIR\desk2d-reference.bin"
    Call Desk2DHashAndPinFileSha256
    Pop $D2DExpectedHash
    Pop $D2DOpenPin
    Call D2DReleaseOpenPin
    Delete "$PLUGINSDIR\desk2d-reference.bin"
  ${EndIf}
  ${If} $D2DExpectedHash != ""
    Push $D2DOpenPath
    Call Desk2DHashAndPinFileSha256
    Pop $0
    Pop $D2DOpenPin
    ${If} $0 != $D2DExpectedHash
      Call D2DReleaseOpenPin
    ${EndIf}
  ${EndIf}
done:
FunctionEnd

Function D2DOpenExisting
  Pop $0
  Call D2DVerifyCopy
  ${If} $D2DOpenPin != 0
    ClearErrors
    Exec '"$D2DOpenPath"'
    IfErrors failed
    Call D2DReleaseOpenPin
    System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x10, p 0, p 0)'
    SetErrorLevel 0
    Quit
  ${EndIf}
failed:
  Call D2DReleaseOpenPin
  MessageBox MB_ICONEXCLAMATION "$(D2DOpenFailed)"
FunctionEnd
