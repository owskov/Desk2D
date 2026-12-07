; Desk2D NSIS Installer Hooks (GPL-3.0-or-later)
; Registers Desk2D ProgIDs + Windows Default Apps Capabilities and interactively
; asks the user whether to associate .DWG and .DXF drawing files with Desk2D.

!macro NSIS_HOOK_PREINSTALL
  ; During in-app /UPDATE upgrades, NEVER let Tauri's CheckIfAppIsRunning invoke
  ; Restart Manager RmForceShutdown on a sibling Desk2D window or RDS session that
  ; opened after Desk2D's pre-install process snapshot. Wait briefly (up to 3s) for
  ; the exiting parent desk2d.exe to release its kernel image lock, then ABORT safely
  ; if $INSTDIR\desk2d.exe is still locked by any running process in any session.
  StrCmp $UpdateMode 1 0 desk2d_preinstall_done
  IfFileExists "$INSTDIR\desk2d.exe" 0 desk2d_preinstall_done

  StrCpy $1 0
desk2d_preinstall_wait_loop:
  ; GENERIC_WRITE (0x40000000), dwShareMode=0 (exclusive), OPEN_EXISTING (3)
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\desk2d.exe", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p .r0'
  IntCmp $0 -1 desk2d_preinstall_locked
  IntCmp $0 0 desk2d_preinstall_locked
  System::Call 'kernel32::CloseHandle(p r0)'
  Goto desk2d_preinstall_done

desk2d_preinstall_locked:
  IntOp $1 $1 + 1
  IntCmp $1 12 desk2d_preinstall_abort
  Sleep 250
  Goto desk2d_preinstall_wait_loop

desk2d_preinstall_abort:
  IfSilent +2
  MessageBox MB_OK|MB_ICONEXCLAMATION \
    "Another Desk2D window or user session is still running.$\r$\n$\r$\nThe update was cancelled safely so no open CAD drawing is force-closed. Please close all other Desk2D windows and try again."
  Abort

desk2d_preinstall_done:
!macroend

!macro NSIS_HOOK_POSTINSTALL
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
