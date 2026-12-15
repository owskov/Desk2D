Var D2DStatus
Var D2DWebView
Var D2DProblem
Var D2DStore
Var D2DStoreClient

Function D2DSelectLanguage
  ${GetParameters} $0
  ${If} $0 == "/LANG=da"
    StrCpy $LANGUAGE 1030
  ${ElseIf} $0 == "/LANG=en"
    StrCpy $LANGUAGE 1033
  ${Else}
    ; Honour a Danish user locale on English-language RDS hosts too.
    System::Call 'kernel32::GetUserDefaultLangID() i .r0'
    ${IfThen} $0 = 1030 ${|} StrCpy $LANGUAGE 1030 ${|}
  ${EndIf}
FunctionEnd

; The registered package is for the current account, not all users of the host.
; Full package names start with Desk2D.Desk2D_<version>_...
Function D2DStoreVersion
  ; Presence of the Store client is only a hint. Policy may still restrict it.
  StrCpy $D2DStoreClient 0
  StrCpy $0 -1
  System::Call 'kernel32::GetPackagesByPackageFamily(w "Microsoft.WindowsStore_8wekyb3d8bbwe", *i 0r1, p 0, *i 0r2, p 0) i .r0'
  ${If} $0 = 122
  ${AndIf} $1 > 0
    StrCpy $D2DStoreClient 1
  ${EndIf}
  StrCpy $D2DStore ""
  StrCpy $0 -1
  System::Call 'kernel32::GetPackagesByPackageFamily(w "Desk2D.Desk2D_8fsas5bsn3k4t", *i 0r1, p 0, *i 0r2, p 0) i .r0'
  ${If} $0 = 122
  ${AndIf} $1 > 0
    StrCpy $D2DStore "installed"
    ${If} $1 = 1
    ${AndIf} $2 < ${NSIS_MAX_STRLEN}
      System::Call 'kernel32::GetPackagesByPackageFamily(w "Desk2D.Desk2D_8fsas5bsn3k4t", *i 1, *p .r3, *i r2, w .r4) i .r0'
      ${If} $0 = 0
        ${WordFind} "$4" "_" "+2" $D2DStore
      ${EndIf}
    ${EndIf}
  ${EndIf}
FunctionEnd

Function D2DSystemSummary
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion" "CurrentBuildNumber"
  ReadRegStr $1 HKLM "SYSTEM\CurrentControlSet\Control\ProductOptions" "ProductType"
  StrCpy $2 "Windows"
  ${If} $1 == "ServerNT"
  ${OrIf} $1 == "LanmanNT"
    StrCpy $2 "Windows Server"
    ${If} $0 == 20348
      StrCpy $2 "Windows Server 2022"
    ${EndIf}
  ${ElseIf} $1 == "WinNT"
    ${If} $0 >= 22000
      StrCpy $2 "Windows 11"
    ${ElseIf} $0 >= 10240
      StrCpy $2 "Windows 10"
    ${EndIf}
  ${EndIf}
  StrCpy $5 "x64"
  ${If} ${IsNativeARM64}
    StrCpy $5 "ARM64 (x64 setup)"
  ${EndIf}
  StrCpy $D2DStatus "$2  /  $5"
  ; Query this session's protocol directly. A stale GlassSessionId can
  ; otherwise make a disconnected or switched console look like RDP.
  System::Call 'wtsapi32::WTSQuerySessionInformationW(p 0, i -1, i 16, *p .r1, *i .r2) i .r3'
  ${If} $3 = 1
    StrCpy $0 0
    ${If} $2 >= 2
      System::Call '*$1(&i2 .r0)'
    ${EndIf}
    System::Call 'wtsapi32::WTSFreeMemory(p r1)'
  ${Else}
    System::Call 'user32::GetSystemMetrics(i 0x1000) i .r0'
  ${EndIf}
  ${If} $0 <> 0
    StrCpy $D2DStatus "$D2DStatus  /  $(D2DRemote)"
  ${EndIf}
  ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  ${If} $0 == ""
    ReadRegStr $0 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    StrCpy $D2DWebView 0
  ${Else}
    StrCpy $D2DWebView 1
  ${EndIf}
FunctionEnd

; Check the nearest existing parent without creating a test file or a folder.
; Request FILE_ADD_FILE for an existing target, FILE_ADD_SUBDIRECTORY otherwise.
Function D2DCheckDestination
  StrCpy $D2DProblem ""
  StrCpy $0 "$INSTDIR"
  StrCpy $1 2
  ${Do}
    System::Call 'kernel32::GetFileAttributesW(w r0) i .r2'
    ${If} $2 != -1
      IntOp $2 $2 & 0x10
      ${If} $2 = 0
        StrCpy $D2DProblem "$(D2DFile)"
        Return
      ${EndIf}
      ${ExitDo}
    ${EndIf}
    StrCpy $2 $0 1 -1
    ${If} $2 == "\"
      StrCpy $D2DProblem "$(D2DDrive)"
      Return
    ${EndIf}
    ${GetParent} "$0" $2
    ${If} $2 == ""
    ${OrIf} $2 == $0
      StrCpy $D2DProblem "$(D2DFolder)"
      Return
    ${EndIf}
    StrCpy $0 "$2"
    StrCpy $2 $0 1 -1
    ${If} $2 == ":"
      StrCpy $0 "$0\"
    ${EndIf}
    StrCpy $1 4
  ${Loop}
  System::Call 'kernel32::CreateFileW(w r0, i r1, i 7, p 0, i 3, i 0x02000000, p 0) p .r2'
  ${If} $2 = -1
    StrCpy $D2DProblem "$(D2DAccess)"
    Return
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r2)'
  ; Compare free bytes (including user quotas) at 64-bit precision.
  System::Int64Op ${ESTIMATEDSIZE} * 1024
  Pop $3
  System::Call 'kernel32::GetDiskFreeSpaceExW(w "$0\", *l .r1, p 0, p 0) i .r2'
  ${If} $2 <> 0
    System::Int64Op $1 < $3
    Pop $2
    ${If} $2 = 1
      StrCpy $D2DProblem "$(D2DSpace)"
      Return
    ${EndIf}
  ${EndIf}
  System::Call 'kernel32::GetDiskFreeSpaceExW(w "$TEMP\", *l .r1, p 0, p 0) i .r2'
  ${If} $2 <> 0
    System::Int64Op $1 < $3
    Pop $2
    ${If} $2 = 1
      StrCpy $D2DProblem "$(D2DTemp)"
    ${EndIf}
  ${EndIf}
FunctionEnd
