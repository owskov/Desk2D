<#
.SYNOPSIS
  Manages per-user Windows file associations (HKCU, zero Admin rights required) for Desk2D v1.0.0
  (.dwg, .dxf, .f2d, .dwt) — GPL-3.0-or-later.

.DESCRIPTION
  Can be dot-sourced by Launch-Desk2D-App.ps1 to provide in-process functions, or run directly
  from PowerShell:
    -Status                   Show current Windows default handler status for .dwg, .dxf, .f2d, .dwt
    -Extensions .dwg,.dxf     Register selected extensions as Desk2D defaults (and restore unchecked ones previously set by Desk2D)
    -UnregisterAll            Restore previous handlers for all extensions previously set by Desk2D
    -OpenWindowsSettings      Open Windows Settings -> Default Apps for Desk2D
    -AsJson                   Emit JSON output (useful for scripts/diagnostics)
#>
[CmdletBinding()]
param(
  [switch]$Status,

  [string[]]$Extensions = @(),

  [switch]$UnregisterAll,

  [switch]$OpenWindowsSettings,

  [switch]$AsJson,

  [string]$LauncherPath = '',

  [string]$IconPath = ''
)

$ErrorActionPreference = 'Stop'

$script:Free2dCadAssocCatalog = @(
  [ordered]@{
    ext         = '.dwg'
    progId      = 'Desk2D.dwg'
    label       = 'DWG Drawing'
    description = 'Binary 2D CAD Drawing (.dwg)'
    contentType = 'image/vnd.dwg'
  },
  [ordered]@{
    ext         = '.dxf'
    progId      = 'Desk2D.dxf'
    label       = 'DXF Drawing'
    description = 'ASCII DXF 2D Drawing (.dxf)'
    contentType = 'image/vnd.dxf'
  },
  [ordered]@{
    ext         = '.f2d'
    progId      = 'Desk2D.f2d'
    label       = 'Desk2D Project'
    description = 'Desk2D Native Project (.f2d)'
    contentType = 'application/vnd.free2dcad.project+json'
  },
  [ordered]@{
    ext         = '.dwt'
    progId      = 'Desk2D.dwt'
    label       = 'CAD Template'
    description = '2D CAD Drawing Template (.dwt)'
    contentType = 'application/vnd.free2dcad.template+json'
  }
)

function Resolve-Free2dCadLauncherPath([string]$explicitLauncher = '') {
  if ($explicitLauncher -and (Test-Path -LiteralPath $explicitLauncher -PathType Leaf)) {
    return (Resolve-Path -LiteralPath $explicitLauncher).Path
  }
  $baseDir = $PSScriptRoot
  if (-not $baseDir) { $baseDir = Split-Path -Parent $MyInvocation.ScriptName }
  $candidate = Join-Path $baseDir 'Launch-Desk2D-App.ps1'
  if (Test-Path -LiteralPath $candidate -PathType Leaf) {
    return (Resolve-Path -LiteralPath $candidate).Path
  }
  return $candidate
}

function Resolve-Free2dCadIconPath([string]$explicitIcon = '', [string]$resolvedLauncher = '') {
  $candidates = @()
  if ($explicitIcon) { $candidates += $explicitIcon }
  $desktopDir = if ($resolvedLauncher) { Split-Path -Parent $resolvedLauncher } else { $PSScriptRoot }
  $repoRoot = Split-Path -Parent $desktopDir
  $candidates += @(
    (Join-Path $repoRoot 'src-tauri\icons\icon.ico'),
    (Join-Path $desktopDir 'icon.ico'),
    (Join-Path $repoRoot 'dist\favicon.ico')
  )
  foreach ($c in $candidates) {
    if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) {
      return (Resolve-Path -LiteralPath $c).Path
    }
  }
  return "$env:SystemRoot\System32\shell32.dll"
}

function Invoke-Free2dCadShellNotify {
  try {
    if (-not ('Free2dCadShell.NativeMethods' -as [type])) {
      Add-Type -Namespace Free2dCadShell -Name NativeMethods -MemberDefinition @'
        [System.Runtime.InteropServices.DllImport("shell32.dll", CharSet = System.Runtime.InteropServices.CharSet.Auto, SetLastError = true)]
        public static extern void SHChangeNotify(uint wEventId, uint uFlags, System.IntPtr dwItem1, System.IntPtr dwItem2);
'@ -ErrorAction Stop
    }
    # SHCNE_ASSOCCHANGED = 0x08000000, SHCNF_IDLIST = 0x0000
    [Free2dCadShell.NativeMethods]::SHChangeNotify(0x08000000, 0x0000, [System.IntPtr]::Zero, [System.IntPtr]::Zero)
  } catch {
    # Non-fatal: Explorer will still refresh associations on next lookup
  }
}

function Get-RegistryDefaultValue([string]$path) {
  try {
    if (Test-Path -LiteralPath $path) {
      $val = (Get-ItemProperty -LiteralPath $path -Name '(default)' -ErrorAction SilentlyContinue).'(default)'
      if ($null -ne $val -and [string]$val -ne '') {
        return [string]$val
      }
    }
  } catch {}
  return ''
}

function Get-Free2dCadFileAssociationStatus([string]$explicitLauncher = '') {
  $resolvedLauncher = Resolve-Free2dCadLauncherPath $explicitLauncher
  $items = @()

  foreach ($entry in $script:Free2dCadAssocCatalog) {
    $ext = $entry.ext
    $progId = $entry.progId

    $ucLatestPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\$ext\UserChoiceLatest\ProgId"
    $ucPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\$ext\UserChoice"
    $hkcuExtPath = "HKCU:\Software\Classes\$ext"
    $hklmExtPath = "HKLM:\Software\Classes\$ext"
    $progIdCmdPath = "HKCU:\Software\Classes\$progId\shell\open\command"

    $ucProgId = ''
    try {
      if (Test-Path -LiteralPath $ucLatestPath) {
        $v = (Get-ItemProperty -LiteralPath $ucLatestPath -Name 'ProgId' -ErrorAction SilentlyContinue).ProgId
        if ($v) { $ucProgId = [string]$v }
      }
      if (-not $ucProgId -and (Test-Path -LiteralPath $ucPath)) {
        $v = (Get-ItemProperty -LiteralPath $ucPath -Name 'ProgId' -ErrorAction SilentlyContinue).ProgId
        if ($v) { $ucProgId = [string]$v }
      }
    } catch {}

    $hkcuProgId = Get-RegistryDefaultValue $hkcuExtPath
    $hklmProgId = Get-RegistryDefaultValue $hklmExtPath
    $registered = (Test-Path -LiteralPath $progIdCmdPath)

    $effectiveHandler = if ($ucProgId) {
      $ucProgId
    } elseif ($hkcuProgId) {
      $hkcuProgId
    } elseif ($hklmProgId) {
      $hklmProgId
    } else {
      ''
    }

    $isDefault = $effectiveHandler.Equals($progId, [System.StringComparison]::OrdinalIgnoreCase)
    $userChoiceLocked = ($ucProgId -ne '') -and (-not $isDefault)

    $items += [ordered]@{
      ext              = $ext
      progId           = $progId
      label            = $entry.label
      description      = $entry.description
      registered       = [bool]$registered
      isDefault        = [bool]$isDefault
      currentHandler   = $effectiveHandler
      userChoiceLocked = [bool]$userChoiceLocked
    }
  }

  return [ordered]@{
    supported    = $true
    platform     = 'windows'
    launcherPath = $resolvedLauncher
    items        = $items
  }
}

function Open-Free2dCadWindowsDefaultApps {
  try {
    Start-Process -FilePath 'ms-settings:defaultapps?registeredAppUser=Desk2D' | Out-Null
    return $true
  } catch {
    try {
      Start-Process -FilePath 'ms-settings:defaultapps' | Out-Null
      return $true
    } catch {
      return $false
    }
  }
}

function Set-Free2dCadFileAssociations(
  [string[]]$selectedExts,
  [string]$explicitLauncher = '',
  [string]$explicitIcon = '',
  [switch]$OpenWindowsSettingsOnLock
) {
  $resolvedLauncher = Resolve-Free2dCadLauncherPath $explicitLauncher
  $resolvedIcon = Resolve-Free2dCadIconPath $explicitIcon $resolvedLauncher
  $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $openCommand = "`"$psExe`" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$resolvedLauncher`" -FilePath `"%1`""

  # Normalize allowlisted extensions
  $selectedSet = @{}
  foreach ($raw in $selectedExts) {
    if (-not $raw) { continue }
    $norm = $raw.Trim().ToLowerInvariant()
    if (-not $norm.StartsWith('.')) { $norm = ".$norm" }
    foreach ($entry in $script:Free2dCadAssocCatalog) {
      if ($entry.ext -eq $norm) {
        $selectedSet[$norm] = $true
      }
    }
  }

  $capPath = 'HKCU:\Software\Desk2D\Capabilities'
  $capAssocPath = 'HKCU:\Software\Desk2D\Capabilities\FileAssociations'
  $prevPath = 'HKCU:\Software\Desk2D\PreviousHandlers'
  $regAppsPath = 'HKCU:\Software\RegisteredApplications'

  # Always ensure Free2dCad Capabilities + ProgIDs exist when at least one extension is selected
  if ($selectedSet.Count -gt 0) {
    New-Item -Path $capPath -Force | Out-Null
    New-Item -Path $capAssocPath -Force | Out-Null
    New-Item -Path $prevPath -Force | Out-Null
    New-Item -Path $regAppsPath -Force | Out-Null

    Set-ItemProperty -LiteralPath $capPath -Name 'ApplicationName' -Value 'Desk2D'
    Set-ItemProperty -LiteralPath $capPath -Name 'ApplicationDescription' -Value 'Desk2D v1.0.0 - Strictly 2D Open-Source CAD Studio (DWG, DXF, F2D, DWT)'
    Set-ItemProperty -LiteralPath $capPath -Name 'ApplicationIcon' -Value "`"$resolvedIcon`",0"
    Set-ItemProperty -LiteralPath $regAppsPath -Name 'Desk2D' -Value 'Software\Desk2D\Capabilities'
  }

  foreach ($entry in $script:Free2dCadAssocCatalog) {
    $ext = $entry.ext
    $progId = $entry.progId
    $progIdKey = "HKCU:\Software\Classes\$progId"
    $hkcuExtPath = "HKCU:\Software\Classes\$ext"
    $openWithPath = "$hkcuExtPath\OpenWithProgids"

    if ($selectedSet.ContainsKey($ext)) {
      # Register ProgID
      New-Item -Path "$progIdKey\DefaultIcon" -Force | Out-Null
      New-Item -Path "$progIdKey\shell\open\command" -Force | Out-Null
      Set-ItemProperty -LiteralPath $progIdKey -Name '(default)' -Value $entry.description
      Set-ItemProperty -LiteralPath $progIdKey -Name 'FriendlyTypeName' -Value $entry.description
      Set-ItemProperty -LiteralPath "$progIdKey\DefaultIcon" -Name '(default)' -Value "`"$resolvedIcon`",0"
      Set-ItemProperty -LiteralPath "$progIdKey\shell\open" -Name '(default)' -Value 'Open with Desk2D'
      Set-ItemProperty -LiteralPath "$progIdKey\shell\open" -Name 'Icon' -Value "`"$resolvedIcon`",0"
      Set-ItemProperty -LiteralPath "$progIdKey\shell\open\command" -Name '(default)' -Value $openCommand

      # Register in Capabilities\FileAssociations (surfaces in Windows Default Apps UI)
      Set-ItemProperty -LiteralPath $capAssocPath -Name $ext -Value $progId

      # Backup previous HKCU default handler once so unchecking restores it cleanly
      $existingHkcu = Get-RegistryDefaultValue $hkcuExtPath
      $alreadyBackedUp = $false
      try {
        if (Test-Path -LiteralPath $prevPath) {
          $existingBackup = (Get-ItemProperty -LiteralPath $prevPath -Name $ext -ErrorAction SilentlyContinue).$ext
          if ($null -ne $existingBackup) { $alreadyBackedUp = $true }
        }
      } catch {}
      if (-not $alreadyBackedUp) {
        if ($existingHkcu -and (-not $existingHkcu.Equals($progId, [System.StringComparison]::OrdinalIgnoreCase))) {
          Set-ItemProperty -LiteralPath $prevPath -Name $ext -Value $existingHkcu
        } elseif (-not $existingHkcu) {
          Set-ItemProperty -LiteralPath $prevPath -Name $ext -Value '__NONE__'
        }
      }

      # Set HKCU extension default + OpenWithProgids
      New-Item -Path $openWithPath -Force | Out-Null
      Set-ItemProperty -LiteralPath $hkcuExtPath -Name '(default)' -Value $progId
      Set-ItemProperty -LiteralPath $hkcuExtPath -Name 'Content Type' -Value $entry.contentType
      Set-ItemProperty -LiteralPath $openWithPath -Name $progId -Value ''
    } else {
      # Unselected: if HKCU default currently points to Desk2D.<ext>, cleanly restore previous handler
      $existingHkcu = Get-RegistryDefaultValue $hkcuExtPath
      if ($existingHkcu.Equals($progId, [System.StringComparison]::OrdinalIgnoreCase)) {
        $backupVal = $null
        try {
          if (Test-Path -LiteralPath $prevPath) {
            $backupVal = (Get-ItemProperty -LiteralPath $prevPath -Name $ext -ErrorAction SilentlyContinue).$ext
          }
        } catch {}

        if ($backupVal -and $backupVal -ne '__NONE__') {
          Set-ItemProperty -LiteralPath $hkcuExtPath -Name '(default)' -Value ([string]$backupVal)
        } else {
          try {
            $regKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Software\Classes\$ext", $true)
            if ($regKey) {
              $regKey.DeleteValue('', $false)
              $regKey.Close()
            }
          } catch {}
        }
      }
      # Remove from Capabilities\FileAssociations so Windows Default Apps reflects selection
      try {
        if (Test-Path -LiteralPath $capAssocPath) {
          Remove-ItemProperty -LiteralPath $capAssocPath -Name $ext -ErrorAction SilentlyContinue
        }
      } catch {}
      try {
        if (Test-Path -LiteralPath $openWithPath) {
          Remove-ItemProperty -LiteralPath $openWithPath -Name $progId -ErrorAction SilentlyContinue
        }
      } catch {}
    }
  }

  Invoke-Free2dCadShellNotify

  $statusAfter = Get-Free2dCadFileAssociationStatus $resolvedLauncher
  $lockedSelected = @()
  foreach ($it in $statusAfter.items) {
    if ($selectedSet.ContainsKey($it.ext) -and $it.userChoiceLocked) {
      $lockedSelected += $it.ext
    }
  }

  $openedWinSettings = $false
  if ($OpenWindowsSettingsOnLock -and $lockedSelected.Count -gt 0) {
    $openedWinSettings = Open-Free2dCadWindowsDefaultApps
  }

  $statusAfter['lockedExtensions'] = $lockedSelected
  $statusAfter['openedWindowsSettings'] = [bool]$openedWinSettings
  return $statusAfter
}

# Only execute CLI actions when run directly (NOT when dot-sourced by Launch-Desk2D-App.ps1)
if ($MyInvocation.InvocationName -ne '.') {
  if ($OpenWindowsSettings -and -not $Status -and -not $UnregisterAll -and $Extensions.Count -eq 0) {
    $opened = Open-Free2dCadWindowsDefaultApps
    if ($AsJson) {
      @{ opened = $opened } | ConvertTo-Json -Compress
    } else {
      Write-Output "Opened Windows Default Apps: $opened"
    }
    exit 0
  }

  if ($UnregisterAll) {
    $res = Set-Free2dCadFileAssociations -selectedExts @() -explicitLauncher $LauncherPath -explicitIcon $IconPath
    if ($AsJson) {
      $res | ConvertTo-Json -Depth 6 -Compress
    } else {
      Write-Output 'Restored previous Windows file associations for all Free2dCad CAD extensions.'
    }
    exit 0
  }

  if ($Extensions.Count -gt 0) {
    $res = Set-Free2dCadFileAssociations -selectedExts $Extensions -explicitLauncher $LauncherPath -explicitIcon $IconPath -OpenWindowsSettingsOnLock:$OpenWindowsSettings
    if ($AsJson) {
      $res | ConvertTo-Json -Depth 6 -Compress
    } else {
      foreach ($it in $res.items) {
        Write-Output "$($it.ext): isDefault=$($it.isDefault) registered=$($it.registered) current=$($it.currentHandler) locked=$($it.userChoiceLocked)"
      }
    }
    exit 0
  }

  # Default / -Status
  $st = Get-Free2dCadFileAssociationStatus $LauncherPath
  if ($AsJson) {
    $st | ConvertTo-Json -Depth 6 -Compress
  } else {
    foreach ($it in $st.items) {
      $cur = if ($it.currentHandler) { $it.currentHandler } else { '(none)' }
      Write-Output "$($it.ext): isDefault=$($it.isDefault) registered=$($it.registered) current=$cur locked=$($it.userChoiceLocked)"
    }
  }
}
