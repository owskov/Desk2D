<#
.SYNOPSIS
  Packages the verified Desk2D Tauri Win32 binary (desk2d.exe) as a Microsoft Store-ready
  Windows MSIX package with generated Store visual assets, GPL-3.0 license files, and
  strict AppxManifest.xml validation.

.DESCRIPTION
  Builds an unsigned .msix ready for Microsoft Partner Center upload (Microsoft Store
  re-signs uploaded packages with Microsoft's trusted Store certificate, eliminating
  Windows Defender SmartScreen warnings at zero cost).

  Partner Center identity values are read from parameters or environment variables:
    - MSIX_IDENTITY_NAME           (e.g. "Publisher.Desk2D")
    - MSIX_PUBLISHER               (e.g. "CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX")
    - MSIX_PUBLISHER_DISPLAY_NAME  (e.g. "Desk2D Contributors")
    - MSIX_VERSION                 (optional explicit 4-part A.B.C.0 override)

.PARAMETER Version
  SemVer release string (defaults to package.json "version").

.PARAMETER MsixVersion
  Optional explicit 4-part MSIX Identity Version (must end in .0 for Microsoft Store).
  When omitted, derived deterministically from SemVer:
    - Stable X.Y.Z       -> X.Y.Z.0        (e.g. 1.0.0 -> 1.0.0.0)
    - X.0.0-beta.N (X>0) -> (X-1).99.N.0   (e.g. 1.0.0-beta.6 -> 0.99.6.0, strictly < 1.0.0.0)
    - X.Y.0-beta.N (Y>0) -> X.(Y-1).(9000+N).0

.PARAMETER ExePath
  Path to the verified Store desk2d.exe binary (built without external auto-updater).
  Defaults to src-tauri\target\release\desk2d.exe.

.PARAMETER WebView2LoaderPath
  Optional Microsoft-signed WebView2Loader.dll for desktop builds that dynamically link it.
  The default MSVC build uses the static loader.

.PARAMETER OutDir
  Output directory for Desk2D-v<Version>-win-<Arch>.msix and its .sha256 file.
  Defaults to <repo>\release\msix.

.PARAMETER IdentityName
  Partner Center Package/Identity/Name (falls back to $env:MSIX_IDENTITY_NAME).

.PARAMETER Publisher
  Partner Center Package/Identity/Publisher (falls back to $env:MSIX_PUBLISHER).

.PARAMETER PublisherDisplayName
  Partner Center PublisherDisplayName (falls back to $env:MSIX_PUBLISHER_DISPLAY_NAME or "Desk2D Contributors").

.PARAMETER DisplayName
  Package display name (default: "Desk2D").

.PARAMETER Architecture
  Target processor architecture (default: "x64").

.PARAMETER AllowPlaceholderIdentity
  Permit placeholder Identity/Publisher values for local sideload/packaging dry runs.
  Never use for Microsoft Store submission.

.PARAMETER SmokeTest
  Validate SemVer -> MSIX version mapping, manifest rendering, XML schema invariants,
  tile asset generation (exact pixel dimensions), GPL license staging, and clean dist/
  verification (when dist/ exists) without requiring desk2d.exe or makeappx.exe.
#>
[CmdletBinding()]
param(
  [string]$Version = '',
  [string]$MsixVersion = '',
  [string]$ExePath = '',
  [string]$WebView2LoaderPath = '',
  [string]$OutDir = '',
  [string]$IdentityName = '',
  [string]$Publisher = '',
  [string]$PublisherDisplayName = '',
  [string]$DisplayName = 'Desk2D',
  [ValidateSet('x64', 'arm64', 'x86')]
  [string]$Architecture = 'x64',
  [switch]$AllowPlaceholderIdentity,
  [switch]$SmokeTest
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repoRoot = Split-Path -Parent $PSScriptRoot
$templatePath = Join-Path $repoRoot 'src-tauri\msix\AppxManifest.xml.template'
$sourceIconPath = Join-Path $repoRoot 'src-tauri\icons\icon.png'
$tauriConfPath = Join-Path $repoRoot 'src-tauri\tauri.conf.json'

if (-not (Test-Path -LiteralPath $templatePath -PathType Leaf)) {
  throw "MSIX manifest template not found: $templatePath"
}
if (-not (Test-Path -LiteralPath $sourceIconPath -PathType Leaf)) {
  throw "Source icon not found: $sourceIconPath"
}

if (-not $Version) {
  $pkgPath = Join-Path $repoRoot 'package.json'
  if (-not (Test-Path -LiteralPath $pkgPath -PathType Leaf)) {
    throw "package.json not found at: $pkgPath"
  }
  $pkgMeta = Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $Version = [string]$pkgMeta.version
}
if (-not $Version) {
  throw 'Unable to resolve release version from package.json.'
}

$description = 'Strictly 2D open-source CAD drafting studio'
if (Test-Path -LiteralPath $tauriConfPath -PathType Leaf) {
  $tauriCfg = Get-Content -LiteralPath $tauriConfPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($tauriCfg.bundle -and $tauriCfg.bundle.shortDescription) {
    $description = [string]$tauriCfg.bundle.shortDescription
  }
}

function Convert-SemVerToMsixVersion([string]$SemVer) {
  $trimmed = $SemVer.Trim().TrimStart('v', 'V')
  if ($trimmed -notmatch '^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$') {
    throw "Invalid SemVer string '$SemVer' for MSIX version conversion."
  }
  $maj = [int]$Matches[1]
  $min = [int]$Matches[2]
  $pat = [int]$Matches[3]
  $pre = $Matches[4]

  if (-not $pre) {
    $a = $maj; $b = $min; $c = $pat; $d = 0
  } else {
    $preNum = 1
    if ($pre -match '(\d+)$') {
      $preNum = [int]$Matches[1]
    }
    if ($preNum -lt 1 -or $preNum -gt 999) {
      throw "Prerelease numeric suffix '$preNum' out of supported range (1..999) for MSIX conversion."
    }
    if ($min -eq 0 -and $pat -eq 0 -and $maj -gt 0) {
      # e.g. 1.0.0-beta.6 -> 0.99.6.0 (strictly < 1.0.0.0, Store 4th digit = 0)
      $a = $maj - 1; $b = 99; $c = $preNum; $d = 0
    } elseif ($pat -eq 0 -and $min -gt 0) {
      # e.g. 1.2.0-beta.3 -> 1.1.9003.0 (strictly < 1.2.0.0, Store 4th digit = 0)
      $a = $maj; $b = $min - 1; $c = 9000 + $preNum; $d = 0
    } else {
      # Non-zero patch prerelease: keep monotonic inside patch band or require -MsixVersion override
      $a = $maj; $b = $min; $c = $pat; $d = 0
      Write-Warning "Prerelease '$SemVer' has non-zero patch; defaulting MSIX version to '$a.$b.$c.0'. Pass -MsixVersion (or MSIX_VERSION) for a distinct Store upload version."
    }
  }

  foreach ($seg in @($a, $b, $c, $d)) {
    if ($seg -lt 0 -or $seg -gt 65535) {
      throw "Computed MSIX version segment '$seg' is outside uint16 range 0..65535."
    }
  }
  return "$a.$b.$c.$d"
}

function Assert-StoreMsixVersion([string]$Ver) {
  if ($Ver -notmatch '^(\d+)\.(\d+)\.(\d+)\.(\d+)$') {
    throw "MSIX version '$Ver' must have exactly 4 numeric segments (Major.Minor.Build.Revision)."
  }
  foreach ($idx in 1..4) {
    $val = [int]$Matches[$idx]
    if ($val -lt 0 -or $val -gt 65535) {
      throw "MSIX version '$Ver' has segment out of uint16 range 0..65535."
    }
  }
  if ([int]$Matches[4] -ne 0) {
    throw "MSIX version '$Ver' has non-zero 4th segment ($($Matches[4])). Microsoft Store reserves the 4th segment and requires it to be 0."
  }
}

function Escape-XmlAttribute([string]$Value) {
  return [System.Security.SecurityElement]::Escape($Value)
}

function New-ResizedPng {
  param(
    [Parameter(Mandatory = $true)][System.Drawing.Image]$SourceImage,
    [Parameter(Mandatory = $true)][int]$Width,
    [Parameter(Mandatory = $true)][int]$Height,
    [Parameter(Mandatory = $true)][string]$DestPath,
    [double]$PaddingRatio = 0.0
  )
  $bmp = New-Object System.Drawing.Bitmap($Width, $Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  try {
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $g.Clear([System.Drawing.Color]::Transparent)
      $g.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceOver
      $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
      $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

      $availW = [double]$Width * (1.0 - 2.0 * $PaddingRatio)
      $availH = [double]$Height * (1.0 - 2.0 * $PaddingRatio)
      $scale = [Math]::Min($availW / [double]$SourceImage.Width, $availH / [double]$SourceImage.Height)
      $drawW = [int][Math]::Round($SourceImage.Width * $scale)
      $drawH = [int][Math]::Round($SourceImage.Height * $scale)
      $drawX = [int][Math]::Floor(($Width - $drawW) / 2.0)
      $drawY = [int][Math]::Floor(($Height - $drawH) / 2.0)

      $rect = New-Object System.Drawing.Rectangle($drawX, $drawY, $drawW, $drawH)
      $g.DrawImage($SourceImage, $rect)
    } finally {
      $g.Dispose()
    }
    $bmp.Save($DestPath, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $bmp.Dispose()
  }
}

function Find-MakeAppx {
  $cmd = Get-Command 'makeappx.exe' -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }

  $kitsRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  if (Test-Path -LiteralPath $kitsRoot -PathType Container) {
    $candidates = Get-ChildItem -Path $kitsRoot -Directory -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
      Sort-Object { [version]$_.Name } -Descending
    foreach ($dir in $candidates) {
      foreach ($archDir in @('x64', 'x86')) {
        $probe = Join-Path $dir.FullName "$archDir\makeappx.exe"
        if (Test-Path -LiteralPath $probe -PathType Leaf) {
          return $probe
        }
      }
    }
  }
  return $null
}

# Resolve MSIX version
if (-not $MsixVersion -and $env:MSIX_VERSION) {
  $MsixVersion = $env:MSIX_VERSION.Trim()
}
if (-not $MsixVersion) {
  $MsixVersion = Convert-SemVerToMsixVersion -SemVer $Version
}
Assert-StoreMsixVersion -Ver $MsixVersion

# Resolve Partner Center identity fields
$placeholderIdentity = '00000Placeholder.Desk2D'
$placeholderPublisher = 'CN=00000000-0000-0000-0000-000000000000'

if (-not $IdentityName -and $env:MSIX_IDENTITY_NAME) { $IdentityName = $env:MSIX_IDENTITY_NAME.Trim() }
if (-not $Publisher -and $env:MSIX_PUBLISHER) { $Publisher = $env:MSIX_PUBLISHER.Trim() }
if (-not $PublisherDisplayName -and $env:MSIX_PUBLISHER_DISPLAY_NAME) { $PublisherDisplayName = $env:MSIX_PUBLISHER_DISPLAY_NAME.Trim() }
if (-not $PublisherDisplayName) { $PublisherDisplayName = 'Desk2D Contributors' }

if ($SmokeTest -or $AllowPlaceholderIdentity) {
  if (-not $IdentityName) { $IdentityName = $placeholderIdentity }
  if (-not $Publisher) { $Publisher = $placeholderPublisher }
} else {
  if (-not $IdentityName -or $IdentityName -eq $placeholderIdentity) {
    throw "MSIX Identity Name is required for Store packaging. Set MSIX_IDENTITY_NAME (or pass -IdentityName) from Microsoft Partner Center, or pass -AllowPlaceholderIdentity for local testing."
  }
  if (-not $Publisher -or $Publisher -eq $placeholderPublisher) {
    throw "MSIX Publisher is required for Store packaging. Set MSIX_PUBLISHER (or pass -Publisher) from Microsoft Partner Center, or pass -AllowPlaceholderIdentity for local testing."
  }
}

if ($IdentityName -notmatch '^[A-Za-z0-9.-]{3,50}$') {
  throw "Invalid MSIX Identity Name '$IdentityName' (expected 3..50 characters matching [A-Za-z0-9.-])."
}
if ($Publisher -notmatch '^CN=.+') {
  throw "Invalid MSIX Publisher '$Publisher' (must start with 'CN=', matching Partner Center Package/Identity/Publisher)."
}

# Load System.Drawing (built into Windows PowerShell 5.1; fallback error is actionable)
try {
  Add-Type -AssemblyName System.Drawing
} catch {
  throw "System.Drawing assembly unavailable in this PowerShell host. Run via Windows PowerShell: powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-msix.ps1"
}

Write-Host "=== Desk2D MSIX Packager (SemVer v$Version -> MSIX $MsixVersion, $Architecture) ==="
if ($SmokeTest) {
  Write-Host 'Mode: -SmokeTest (manifest, version mapping, asset rendering & GPL staging check)'
}

# Reject legacy voice/bridge, test hooks and mutants. Check native MCP on the actual staged binary below.
$distDir = Join-Path $repoRoot 'dist'
$distAssetsDir = Join-Path $distDir 'assets'
if (Test-Path -LiteralPath $distAssetsDir -PathType Container) {
  $jsBundles = Get-ChildItem -Path $distAssetsDir -Filter '*.js' -File
  $forbiddenMarkers = @(
    'AI & Voice Drafting Assistant',
    'Ollama / OpenAI',
    'Live MCP Co-pilot Bridge',
    '__DESK2D_TEST__',
    '__DESK2D_MUTANT_ACTIVE__'
  )
  foreach ($jf in $jsBundles) {
    $jsText = Get-Content -LiteralPath $jf.FullName -Raw -Encoding UTF8
    foreach ($marker in $forbiddenMarkers) {
      if ($jsText.Contains($marker)) {
        throw "Store verification FAILED: found forbidden marker '$marker' in $($jf.Name). Rebuild dist/ with VITE_ENABLE_AI=false and VITE_TEST_HOOKS=false."
      }
    }
  }
  Write-Host "    Verified dist/ ($($jsBundles.Count) JS chunk(s), zero legacy bridge/test-hook/mutant markers)."
}

# Verify GPL license resources exist
$licenseFiles = @(
  @{ Src = (Join-Path $repoRoot 'LICENSE'); Dst = 'LICENSE' },
  @{ Src = (Join-Path $repoRoot 'LICENSES.md'); Dst = 'LICENSES.md' },
  @{ Src = (Join-Path $repoRoot 'src-tauri\nsis\LICENSE-TAURI-MIT.txt'); Dst = 'LICENSE-TAURI-MIT.txt' }
)
foreach ($lf in $licenseFiles) {
  if (-not (Test-Path -LiteralPath $lf.Src -PathType Leaf)) {
    throw "Required license resource missing: $($lf.Src)"
  }
}

# Validate desk2d.exe in full packaging mode
if (-not $SmokeTest) {
  if (-not $ExePath) {
    $ExePath = Join-Path $repoRoot 'src-tauri\target\release\desk2d.exe'
  }
  if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
    throw "Tauri executable not found at '$ExePath'. Build desk2d.exe first (or pass -ExePath)."
  }
  $exeBytes = New-Object byte[] 2
  $fs = [System.IO.File]::OpenRead($ExePath)
  try {
    $read = $fs.Read($exeBytes, 0, 2)
  } finally {
    $fs.Dispose()
  }
  if ($read -ne 2 -or $exeBytes[0] -ne 0x4D -or $exeBytes[1] -ne 0x5A) {
    throw "File '$ExePath' does not have a valid Windows PE ('MZ') header."
  }
}

# Required Store visual asset definitions (rendered from src-tauri/icons/icon.png).
# Uses unqualified filenames so makeappx pack /d produces a Store-valid package without requiring a PRI index.
$assetSpecs = @(
  @{ Name = 'StoreLogo.png'; Width = 50; Height = 50; Padding = 0.0 },
  @{ Name = 'Square44x44Logo.png'; Width = 44; Height = 44; Padding = 0.0 },
  @{ Name = 'SmallTile.png'; Width = 71; Height = 71; Padding = 0.12 },
  @{ Name = 'Square150x150Logo.png'; Width = 150; Height = 150; Padding = 0.16 },
  @{ Name = 'Wide310x150Logo.png'; Width = 310; Height = 150; Padding = 0.16 },
  @{ Name = 'LargeTile.png'; Width = 310; Height = 310; Padding = 0.18 }
)

$stageDir = Join-Path ([System.IO.Path]::GetTempPath()) ("desk2d-msix-stage-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

try {
  $assetsOutDir = Join-Path $stageDir 'Assets'
  New-Item -ItemType Directory -Path $assetsOutDir -Force | Out-Null

  # 1. Generate Store visual assets from src-tauri/icons/icon.png
  $srcImg = [System.Drawing.Image]::FromFile($sourceIconPath)
  try {
    foreach ($spec in $assetSpecs) {
      $destPng = Join-Path $assetsOutDir $spec.Name
      New-ResizedPng -SourceImage $srcImg -Width $spec.Width -Height $spec.Height -DestPath $destPng -PaddingRatio $spec.Padding
    }
  } finally {
    $srcImg.Dispose()
  }

  # Verify exact pixel dimensions of every generated asset
  foreach ($spec in $assetSpecs) {
    $destPng = Join-Path $assetsOutDir $spec.Name
    if (-not (Test-Path -LiteralPath $destPng -PathType Leaf)) {
      throw "Failed to generate MSIX asset: $($spec.Name)"
    }
    $checkImg = [System.Drawing.Image]::FromFile($destPng)
    try {
      if ($checkImg.Width -ne $spec.Width -or $checkImg.Height -ne $spec.Height) {
        throw "Asset '$($spec.Name)' has dimensions $($checkImg.Width)x$($checkImg.Height), expected $($spec.Width)x$($spec.Height)."
      }
    } finally {
      $checkImg.Dispose()
    }
  }
  Write-Host "    Generated and verified $($assetSpecs.Count) Store PNG assets from src-tauri/icons/icon.png."

  # 2. Stage GPL license files
  foreach ($lf in $licenseFiles) {
    Copy-Item -LiteralPath $lf.Src -Destination (Join-Path $stageDir $lf.Dst) -Force
  }

  # 3. Stage desk2d.exe (full mode)
  if (-not $SmokeTest) {
    Copy-Item -LiteralPath $ExePath -Destination (Join-Path $stageDir 'desk2d.exe') -Force
    if ($WebView2LoaderPath) {
      $loader = Join-Path $stageDir 'WebView2Loader.dll'
      Copy-Item -LiteralPath $WebView2LoaderPath -Destination $loader
      $signature = Get-AuthenticodeSignature -LiteralPath $loader
      if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|, )O=Microsoft Corporation(,|$)') {
        throw 'Expected a Microsoft-signed WebView2Loader.dll.'
      }
    }
    & node (Join-Path $repoRoot 'scripts/verify-windows-agent.mjs') (Join-Path $stageDir 'desk2d.exe') msix
    if ($LASTEXITCODE -ne 0) { throw 'Store executable failed the MCP inventory check.' }
    Write-Host "    Staged verified executable: $ExePath"
  }

  # 4. Render AppxManifest.xml
  $manifestText = Get-Content -LiteralPath $templatePath -Raw -Encoding UTF8
  $tokens = @{
    '{{MSIX_IDENTITY_NAME}}'           = Escape-XmlAttribute $IdentityName
    '{{MSIX_PUBLISHER}}'               = Escape-XmlAttribute $Publisher
    '{{MSIX_VERSION}}'                 = Escape-XmlAttribute $MsixVersion
    '{{MSIX_PROCESSOR_ARCHITECTURE}}'  = Escape-XmlAttribute $Architecture
    '{{MSIX_DISPLAY_NAME}}'            = Escape-XmlAttribute $DisplayName
    '{{MSIX_PUBLISHER_DISPLAY_NAME}}'  = Escape-XmlAttribute $PublisherDisplayName
    '{{MSIX_DESCRIPTION}}'             = Escape-XmlAttribute $description
  }
  foreach ($k in $tokens.Keys) {
    $manifestText = $manifestText.Replace($k, $tokens[$k])
  }
  if ($manifestText -match '\{\{[^}]+\}\}') {
    throw "Unreplaced placeholder token found in rendered AppxManifest.xml: $($Matches[0])"
  }

  $manifestOutPath = Join-Path $stageDir 'AppxManifest.xml'
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($manifestOutPath, $manifestText, $utf8NoBom)

  # 5. Parse and strictly validate rendered AppxManifest.xml
  $xmlDoc = New-Object System.Xml.XmlDocument
  $xmlDoc.Load($manifestOutPath)
  $nsMgr = New-Object System.Xml.XmlNamespaceManager($xmlDoc.NameTable)
  $nsMgr.AddNamespace('m', 'http://schemas.microsoft.com/appx/manifest/foundation/windows10')
  $nsMgr.AddNamespace('uap', 'http://schemas.microsoft.com/appx/manifest/uap/windows10')
  $nsMgr.AddNamespace('rescap', 'http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities')

  $identityNode = $xmlDoc.SelectSingleNode('/m:Package/m:Identity', $nsMgr)
  if (-not $identityNode) { throw 'AppxManifest.xml missing Package/Identity element.' }
  Assert-StoreMsixVersion -Ver $identityNode.GetAttribute('Version')
  if ($identityNode.GetAttribute('ProcessorArchitecture') -ne $Architecture) {
    throw "AppxManifest Identity ProcessorArchitecture mismatch."
  }

  $appNode = $xmlDoc.SelectSingleNode('/m:Package/m:Applications/m:Application', $nsMgr)
  if (-not $appNode -or $appNode.GetAttribute('Executable') -ne 'desk2d.exe') {
    throw 'AppxManifest Application/@Executable must be desk2d.exe.'
  }
  if ($appNode.GetAttribute('EntryPoint') -ne 'Windows.FullTrustApplication') {
    throw 'AppxManifest Application/@EntryPoint must be Windows.FullTrustApplication.'
  }

  $runFullTrust = $xmlDoc.SelectSingleNode("/m:Package/m:Capabilities/rescap:Capability[@Name='runFullTrust']", $nsMgr)
  if (-not $runFullTrust) {
    throw 'AppxManifest missing required runFullTrust capability.'
  }

  $fileTypes = @($xmlDoc.SelectNodes('//uap:FileType', $nsMgr) | ForEach-Object { $_.InnerText.Trim().ToLowerInvariant() })
  foreach ($reqExt in @('.dwg', '.dxf', '.f2d', '.dwt')) {
    if ($fileTypes -notcontains $reqExt) {
      throw "AppxManifest missing required file association for '$reqExt'."
    }
  }

  # Verify every Assets\ path referenced anywhere in AppxManifest.xml exists in staging
  $assetRefs = [regex]::Matches($manifestText, 'Assets\\[A-Za-z0-9._-]+\.png') |
    ForEach-Object { $_.Value } |
    Select-Object -Unique
  foreach ($relAsset in $assetRefs) {
    $absAsset = Join-Path $stageDir $relAsset
    if (-not (Test-Path -LiteralPath $absAsset -PathType Leaf)) {
      throw "AppxManifest references missing asset: $relAsset"
    }
  }
  Write-Host "    Validated AppxManifest.xml (Identity=$($identityNode.GetAttribute('Name')), Version=$MsixVersion, FileTypes=$($fileTypes -join ', '), runFullTrust=OK)."

  if ($SmokeTest) {
    # Also self-test SemVer -> MSIX monotonicity across beta and stable versions
    $vBeta6 = Convert-SemVerToMsixVersion '1.0.0-beta.6'
    $vBeta7 = Convert-SemVerToMsixVersion '1.0.0-beta.7'
    $vStable = Convert-SemVerToMsixVersion '1.0.0'
    $vNextBeta = Convert-SemVerToMsixVersion '1.1.0-beta.1'
    $vNextStable = Convert-SemVerToMsixVersion '1.1.0'
    if ([version]$vBeta6 -ge [version]$vBeta7 -or [version]$vBeta7 -ge [version]$vStable -or [version]$vStable -ge [version]$vNextBeta -or [version]$vNextBeta -ge [version]$vNextStable) {
      throw "SemVer -> MSIX version monotonicity check failed: $vBeta6 < $vBeta7 < $vStable < $vNextBeta < $vNextStable"
    }
    Write-Host "    Verified SemVer -> MSIX monotonicity: $vBeta6 < $vBeta7 < $vStable < $vNextBeta < $vNextStable"
    Write-Host '✔ MSIX smoke test passed.'
    exit 0
  }

  # 6. Pack .msix via Windows SDK makeappx.exe
  $makeAppx = Find-MakeAppx
  if (-not $makeAppx) {
    throw "Windows SDK tool 'makeappx.exe' not found. Install the Windows 10/11 SDK (or run on GitHub Actions windows-latest where Windows SDK is preinstalled)."
  }

  if (-not $OutDir) {
    $OutDir = Join-Path $repoRoot 'release\msix'
  }
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

  $msixFileName = "Desk2D-v$Version-win-$Architecture.msix"
  $msixOutPath = Join-Path $OutDir $msixFileName

  Write-Host "    Running makeappx.exe pack -> $msixOutPath"
  & $makeAppx pack /v /o /d $stageDir /p $msixOutPath
  if ($LASTEXITCODE -ne 0) {
    throw "makeappx.exe pack failed with exit code $LASTEXITCODE"
  }
  if (-not (Test-Path -LiteralPath $msixOutPath -PathType Leaf)) {
    throw "Expected MSIX output missing after makeappx pack: $msixOutPath"
  }

  $hash = (Get-FileHash -LiteralPath $msixOutPath -Algorithm SHA256).Hash.ToLowerInvariant()
  Set-Content -LiteralPath "$msixOutPath.sha256" -Value "$hash  $msixFileName" -Encoding ASCII

  $sizeMb = [Math]::Round((Get-Item -LiteralPath $msixOutPath).Length / 1MB, 2)
  Write-Host "✔ Built MSIX package: $msixOutPath ($sizeMb MB, SHA-256: $hash)"
} finally {
  Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
}
