<#
.SYNOPSIS
  Creates or removes Windows Start Menu (and optional Desktop) shortcuts for Desk2D v1.0.0
  App edition and Web edition (GPL-3.0-or-later).

.DESCRIPTION
  Installs two Start Menu shortcuts under "Desk2D":
  - "Desk2D (App)" : Launches Desk2D as a standalone frameless desktop app window via
                        Launch-Desk2D-App.ps1 (isolated per-user Edge/Chrome --app profile).
  - "Desk2D (Web)" : Launches Desk2D in your default web browser (either serving the local
                        dist/ build on loopback via Launch-Desk2D-App.ps1 -Web, or opening a
                        hosted URL when -WebUrl is supplied).

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\desktop\Install-StartMenu-Shortcuts.ps1

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\desktop\Install-StartMenu-Shortcuts.ps1 -IncludeDesktop

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\desktop\Install-StartMenu-Shortcuts.ps1 -WebUrl "https://cad.example.com/"

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\desktop\Install-StartMenu-Shortcuts.ps1 -Uninstall
#>
[CmdletBinding()]
param(
  [switch]$AllUsers,

  [switch]$IncludeDesktop,

  [string]$WebUrl = '',

  [string]$IconPath = '',

  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'

$scriptDir = $PSScriptRoot
if (-not $scriptDir) {
  $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
}
$repoRoot = Split-Path -Parent $scriptDir
$launcherScript = Join-Path $scriptDir 'Launch-Desk2D-App.ps1'

$startMenuBase = if ($AllUsers) {
  Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'
} else {
  Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
}
$startMenuDir = Join-Path $startMenuBase 'Desk2D'
$desktopDir = if ($AllUsers) {
  [Environment]::GetFolderPath('CommonDesktopDirectory')
} else {
  [Environment]::GetFolderPath('Desktop')
}

$appShortcutName = 'Desk2D (App).lnk'
$webShortcutName = 'Desk2D (Web).lnk'

if ($Uninstall) {
  $targets = @(
    (Join-Path $startMenuDir $appShortcutName),
    (Join-Path $startMenuDir $webShortcutName)
  )
  if ($IncludeDesktop) {
    $targets += @(
      (Join-Path $desktopDir $appShortcutName),
      (Join-Path $desktopDir $webShortcutName)
    )
  }
  foreach ($t in $targets) {
    if (Test-Path -LiteralPath $t -PathType Leaf) {
      Remove-Item -LiteralPath $t -Force
      Write-Output "REMOVED: $t"
    }
  }
  if (Test-Path -LiteralPath $startMenuDir -PathType Container) {
    $remaining = Get-ChildItem -LiteralPath $startMenuDir -Force -ErrorAction SilentlyContinue
    if (-not $remaining) {
      Remove-Item -LiteralPath $startMenuDir -Force
      Write-Output "REMOVED EMPTY FOLDER: $startMenuDir"
    }
  }
  exit 0
}

if (-not (Test-Path -LiteralPath $launcherScript -PathType Leaf)) {
  throw "Launcher script not found at '$launcherScript'."
}
$launcherScript = (Resolve-Path -LiteralPath $launcherScript).Path

$parsedWebUri = $null
if ($WebUrl) {
  if (-not [System.Uri]::TryCreate($WebUrl, [System.UriKind]::Absolute, [ref]$parsedWebUri) -or
      ($parsedWebUri.Scheme -ne 'http' -and $parsedWebUri.Scheme -ne 'https')) {
    throw "Invalid -WebUrl '$WebUrl'. Expected an absolute http:// or https:// URL."
  }
}

function Resolve-IconLocation([string]$explicitIcon) {
  $candidates = @()
  if ($explicitIcon) { $candidates += $explicitIcon }
  $candidates += @(
    (Join-Path $repoRoot 'src-tauri\icons\icon.ico'),
    (Join-Path $scriptDir 'icon.ico'),
    (Join-Path $repoRoot 'dist\favicon.ico')
  )
  foreach ($c in $candidates) {
    if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) {
      return "$((Resolve-Path -LiteralPath $c).Path),0"
    }
  }
  return "$env:SystemRoot\System32\shell32.dll,0"
}

function New-ShortcutFile(
  [object]$wsh,
  [string]$lnkPath,
  [string]$targetPath,
  [string]$arguments,
  [string]$workingDir,
  [string]$iconLocation,
  [string]$description,
  [int]$windowStyle = 7
) {
  $sc = $wsh.CreateShortcut($lnkPath)
  $sc.TargetPath = $targetPath
  $sc.Arguments = $arguments
  $sc.WorkingDirectory = $workingDir
  if ($iconLocation) {
    $sc.IconLocation = $iconLocation
  }
  $sc.Description = $description
  $sc.WindowStyle = $windowStyle
  $sc.Save()
}

$distIndex = Join-Path $repoRoot 'dist\index.html'
if (-not (Test-Path -LiteralPath $distIndex -PathType Leaf)) {
  Write-Warning "dist/index.html not found at '$distIndex'. Run 'npm.cmd run build' before launching."
}

$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$explorerExe = Join-Path $env:SystemRoot 'explorer.exe'
$iconLocation = Resolve-IconLocation $IconPath

$appTarget = $psExe
$appArgs = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launcherScript`""
$appDesc = 'Desk2D v1.0.0 - 2D CAD Desktop App (Standalone Window)'
$appWindowStyle = 7

if ($parsedWebUri) {
  $webTarget = $explorerExe
  $webArgs = "`"$($parsedWebUri.AbsoluteUri)`""
  $webDesc = "Desk2D v1.0.0 - 2D CAD Web Edition ($($parsedWebUri.AbsoluteUri))"
  $webWindowStyle = 1
} else {
  $webTarget = $psExe
  $webArgs = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launcherScript`" -Web"
  $webDesc = 'Desk2D v1.0.0 - 2D CAD Web Edition (Local Browser)'
  $webWindowStyle = 7
}

New-Item -ItemType Directory -Force -Path $startMenuDir | Out-Null

$wsh = New-Object -ComObject WScript.Shell

$created = @()

$startAppPath = Join-Path $startMenuDir $appShortcutName
New-ShortcutFile $wsh $startAppPath $appTarget $appArgs $scriptDir $iconLocation $appDesc $appWindowStyle
$created += $startAppPath

$startWebPath = Join-Path $startMenuDir $webShortcutName
New-ShortcutFile $wsh $startWebPath $webTarget $webArgs $scriptDir $iconLocation $webDesc $webWindowStyle
$created += $startWebPath

if ($IncludeDesktop) {
  $deskAppPath = Join-Path $desktopDir $appShortcutName
  New-ShortcutFile $wsh $deskAppPath $appTarget $appArgs $scriptDir $iconLocation $appDesc $appWindowStyle
  $created += $deskAppPath

  $deskWebPath = Join-Path $desktopDir $webShortcutName
  New-ShortcutFile $wsh $deskWebPath $webTarget $webArgs $scriptDir $iconLocation $webDesc $webWindowStyle
  $created += $deskWebPath
}

foreach ($c in $created) {
  Write-Output "CREATED: $c"
}
Write-Output "ICON: $iconLocation"
