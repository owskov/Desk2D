# Windows-only checks for the local installer probes. Does not install Desk2D.
param([string]$MakeNsis = "$env:LOCALAPPDATA\tauri\NSIS-3.13\makensis.exe")
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\src-tauri\nsis").Path
$dir = Join-Path ([IO.Path]::GetTempPath()) ("desk2d-setup-test-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir | Out-Null
$exe = Join-Path $dir 'probe.exe'
$source = Join-Path $dir 'probe.nsi'
$file = Join-Path $dir 'target.bin'
$log = Join-Path $dir 'checks.txt'
try {
    @'
Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "probe.exe"
!include LogicLib.nsh
!include FileFunc.nsh
!include WordFunc.nsh
!include x64.nsh
!include "Win\RestartManager.nsh"
!include "${PROBES}\desk2d-process.nsh"
Var RequiredKB
!define ESTIMATEDSIZE $RequiredKB
Var PassiveMode
!include "${PROBES}\desk2d-checks.nsh"
!define VERSION "0.0.0"
Var D2DUserVersion
Var D2DSharedVersion
LoadLanguageFile "${NSISDIR}\Contrib\Language files\English.nlf"
LoadLanguageFile "${NSISDIR}\Contrib\Language files\Danish.nlf"
!include "${PROBES}\desk2d-text.nsh"
Function ReleaseProbe
  FileOpen $0 "$EXEDIR\release.txt" w
  FileWrite $0 "released"
  FileClose $0
FunctionEnd
Function .onInit
  Call D2DSelectLanguage
FunctionEnd
Section
  StrCpy $D2DUserVersion "0.0.0"
  StrCpy $D2DSharedVersion ""
  StrCpy $PassiveMode 0
  StrCpy $RequiredKB 9000
  SetRegView 64
  Call D2DSystemSummary
  Call D2DStoreVersion
  StrCpy $INSTDIR "$EXEDIR\missing\Desk2D"
  Call D2DCheckDestination
  StrCpy $4 $D2DProblem
  StrCpy $INSTDIR "$EXEDIR\probe.exe"
  Call D2DCheckDestination
  StrCpy $5 $D2DProblem
  StrCpy $INSTDIR "$EXEDIR"
  StrCpy $RequiredKB "9000000000000"
  Call D2DCheckDestination
  FileOpen $0 "$EXEDIR\checks.txt" w
  FileWrite $0 "$D2DStatus / WebView2=$D2DWebView$\r$\nStore=$D2DStore$\r$\nProblem=$4$\r$\nInvalid=$5$\r$\nSpace=$D2DProblem$\r$\nClient=$D2DStoreClient$\r$\n"
  FileWrite $0 "Personal=$(D2DMe)$\r$\nLanguage=$(D2DSwitch)$\r$\n"
  FileClose $0
  !insertmacro CheckIfAppIsRunning "$EXEDIR\target.bin" "Desk2D" ReleaseProbe
  SetErrorLevel 0
SectionEnd
'@ | Set-Content -LiteralPath $source -Encoding UTF8
    & $MakeNsis /V2 "/DPROBES=$root" $source
    if ($LASTEXITCODE) { throw 'NSIS probe build failed' }
    function Invoke-SetupProbe([int]$Expected) {
        $p = Start-Process -FilePath $exe -ArgumentList '/LANG=en' -Wait -WindowStyle Hidden -PassThru
        if ($p.ExitCode -ne $Expected) { throw "Probe exit $($p.ExitCode), expected $Expected" }
    }
    Invoke-SetupProbe 0
    $lines = Get-Content -LiteralPath $log
    $lines
    if ($lines[0] -notmatch 'Windows.*(x64|ARM64).*WebView2' -or $lines[2] -ne 'Problem=') { throw 'Unexpected environment or access result' }
    if ($lines[3] -notlike 'Invalid=*file*') { throw 'Existing file was treated as a folder' }
    if ($lines[4] -notlike 'Space=*space*') { throw 'Did not detect insufficient space' }
    if (Test-Path -LiteralPath "$dir\missing") { throw 'Probe created a folder' }
    if (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue) {
        $client = [int][bool](Get-AppxPackage Microsoft.WindowsStore)
        if ($lines[5] -ne "Client=$client") { throw 'Incorrect Store client detection' }
        $store = Get-AppxPackage Desk2D.Desk2D | Select-Object -First 1
        if ($lines[1] -ne "Store=$($store.Version)") { throw 'Incorrect installed Store version' }
    }
    if ($lines[6] -ne 'Personal=Just for me' -or $lines[7] -ne 'Language=Dansk') { throw 'Incorrect English setup' }
    $danish = Start-Process -FilePath $exe -ArgumentList '/LANG=da' -Wait -WindowStyle Hidden -PassThru
    $translated = Get-Content -LiteralPath $log
    if ($danish.ExitCode -ne 0 -or $translated[6] -ne 'Personal=Kun for mig' -or $translated[7] -ne 'Language=English' -or $translated[4] -notlike 'Space=*plads*') { throw 'Incorrect Danish setup' }
    Set-Content -LiteralPath $file -Value 'unchanged'
    Invoke-SetupProbe 0
    $lock = [IO.File]::Open($file, 'Open', 'Read', 'None')
    try { Invoke-SetupProbe 2 } finally { $lock.Dispose() }
    if ((Get-Content "$dir\release.txt") -ne 'released') { throw 'Did not release lock' }
    Invoke-SetupProbe 0
    if ((Get-Content $file) -ne 'unchanged') { throw 'Modified file during preflight' }
    Write-Output 'PASS English and Danish setup, Windows checks, missing file, available file, busy file, release and retry'
} finally {
    foreach ($item in @($source, $exe, $file, $log, "$dir\release.txt")) {
        if (Test-Path -LiteralPath $item) { Remove-Item -LiteralPath $item }
    }
    [IO.Directory]::Delete($dir)
}
