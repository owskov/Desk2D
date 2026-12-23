<#
.SYNOPSIS
  Packages a self-contained Desk2D v1 Windows release ZIP (clean 2D CAD build without AI UI/agent bundle)
  with full GNU GPL v3.0 license, launchers, Start Menu & File Association installers, and corresponding source archive.

.PARAMETER Version
  Release version string used in the output filename (default: 1.0.0 -> Desk2D-v1.0.0-win-x64.zip).

.PARAMETER SkipBuild
  Skip running `npm.cmd run build` and package the existing `dist/` folder directly (still verifies no AI UI in `dist/`).

.PARAMETER IncludeThirdPartySource
  Also download upstream source tarballs for `@mlightcad/libredwg-web` and GNU LibreDWG into `source/third-party/`.

.PARAMETER OutDir
  Output directory for the release ZIP and SHA-256 file (default: `<repo>\release`).
#>
[CmdletBinding()]
param(
  [string]$Version = '',
  [switch]$SkipBuild,
  [switch]$IncludeThirdPartySource,
  [string]$OutDir = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $Version) {
  $pkgPath = Join-Path $repoRoot 'package.json'
  if (Test-Path -LiteralPath $pkgPath -PathType Leaf) {
    $pkgMeta = Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($pkgMeta.version) { $Version = [string]$pkgMeta.version }
  }
  if (-not $Version) { $Version = '1.0.0' }
}
if (-not $OutDir) {
  $OutDir = Join-Path $repoRoot 'release'
}

Write-Host "=== Desk2D v$Version Release Packager (Windows x64, GPL-3.0-or-later, Clean v1 without AI) ==="

# 1. Build clean v1 production bundle (VITE_ENABLE_AI, VITE_TEST_HOOKS, VITE_MUTANT_HARNESS explicitly disabled)
if (-not $SkipBuild) {
  Write-Host '[1/5] Building clean v1 dist/ (AI & test hooks disabled)...'
  $prevEnableMcp = $env:VITE_ENABLE_MCP
  $prevEnableAi = $env:VITE_ENABLE_AI
  $prevTestHooks = $env:VITE_TEST_HOOKS
  $prevMutantHarness = $env:VITE_MUTANT_HARNESS
  try {
    $env:VITE_ENABLE_AI = 'false'
    $env:VITE_ENABLE_MCP = 'false'
    $env:VITE_TEST_HOOKS = 'false'
    Remove-Item Env:VITE_MUTANT_HARNESS -ErrorAction SilentlyContinue
    Push-Location $repoRoot
    try {
      & npm.cmd run build
      if ($LASTEXITCODE -ne 0) {
        throw "npm.cmd run build failed with exit code $LASTEXITCODE"
      }
    } finally {
      Pop-Location
    }
  } finally {
    if ($null -eq $prevEnableMcp) { Remove-Item Env:VITE_ENABLE_MCP -ErrorAction SilentlyContinue } else { $env:VITE_ENABLE_MCP = $prevEnableMcp }
    if ($null -eq $prevEnableAi) { Remove-Item Env:VITE_ENABLE_AI -ErrorAction SilentlyContinue } else { $env:VITE_ENABLE_AI = $prevEnableAi }
    if ($null -eq $prevTestHooks) { Remove-Item Env:VITE_TEST_HOOKS -ErrorAction SilentlyContinue } else { $env:VITE_TEST_HOOKS = $prevTestHooks }
    if ($null -eq $prevMutantHarness) { Remove-Item Env:VITE_MUTANT_HARNESS -ErrorAction SilentlyContinue } else { $env:VITE_MUTANT_HARNESS = $prevMutantHarness }
  }
} else {
  Write-Host '[1/5] Skipping build (-SkipBuild); validating existing dist/...'
}

$distDir = Join-Path $repoRoot 'dist'
$distIndex = Join-Path $distDir 'index.html'
if (-not (Test-Path -LiteralPath $distIndex -PathType Leaf)) {
  throw "dist/index.html not found at '$distIndex'. Run without -SkipBuild first."
}

# Hard guardrail: confirm AI panel, Live Bridge, test hooks & mutants were completely tree-shaken out of v1 dist/
$jsBundles = Get-ChildItem -Path (Join-Path $distDir 'assets') -Filter '*.js' -File
$forbiddenMarkers = @(
  'AI & Voice Drafting Assistant',
  'Ollama / OpenAI',
  'Live MCP Co-pilot Bridge',
  'AICHAT',
  'AICONNECT',
  'AISCRIPT',
  'Write a script with AI',
  'Connect AI Agent',
  'mcp_next_request',
  'sync-from-ui',
  '__DESK2D_TEST__',
  '__DESK2D_MUTANT_ACTIVE__'
)
$forbiddenRegex = '\b(?:M01_CROSSING_INVERT|M02_GRIP_DROP_OFFSET|M03_DPR_WRONG_DIVISOR|M04_SNAP_DISABLED|M05_GEOM_BULGE_SIGN|M06_FILLET_RADIUS_EPS|M07_DRAWORDER_SWAP|M08_LAYER_FREEZE_DROP|M09_DWG_UNDECLARED_DROP|M10_UNDO_SKIP|M11_BRIDGE_CONFLICT_DROP|M12_BRIDGE_ECHO_LOOP|M13_AUTOSAVE_CORRUPT|M14_PAPER_SPACE_ALLOW_DRAW|M15_LOCKED_LAYER_DELETE|isMutantActive)\b'
# The JS macro sandbox names EventSource in its blocked globals. The Live Bridge constructs it.
$eventSourceConstructor = '\bnew\s+(?:(?:globalThis|window|self)\s*\.\s*)?EventSource\s*\('
foreach ($jf in $jsBundles) {
  $content = Get-Content -LiteralPath $jf.FullName -Raw -Encoding UTF8
  foreach ($marker in $forbiddenMarkers) {
    if ($content.Contains($marker)) {
      throw "Clean v1 verification FAILED: found forbidden marker '$marker' inside $($jf.Name). Rebuild with VITE_ENABLE_AI=false and VITE_TEST_HOOKS=false."
    }
  }
  if ($content -match $eventSourceConstructor) {
    throw "Clean v1 verification FAILED: found an EventSource constructor inside $($jf.Name)."
  }
  if ($content -match $forbiddenRegex) {
    throw "Clean v1 verification FAILED: found forbidden mutant identifier '$($Matches[0])' inside $($jf.Name)."
  }
}
Write-Host "    Verified clean v1 dist/: $($jsBundles.Count) JS chunk(s), zero AI/Bridge/test-hook/mutant markers."

# 2. Verify full official GNU GPL v3 LICENSE
$licenseFile = Join-Path $repoRoot 'LICENSE'
if (-not (Test-Path -LiteralPath $licenseFile -PathType Leaf)) {
  throw "LICENSE file not found at '$licenseFile'."
}
$licenseText = Get-Content -LiteralPath $licenseFile -Raw -Encoding UTF8
if ($licenseText.Length -lt 30000 -or -not $licenseText.Contains('GNU GENERAL PUBLIC LICENSE') -or -not $licenseText.Contains('Version 3, 29 June 2007')) {
  throw "LICENSE does not appear to contain the full official GNU GPL v3.0 text (found $($licenseText.Length) chars)."
}

# 3. Stage portable package
$stageRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("desk2d-v1-stage-" + [System.Guid]::NewGuid().ToString('N'))
$pkgRootName = "Desk2D-v$Version-win-x64"
$pkgDir = Join-Path $stageRoot $pkgRootName
New-Item -ItemType Directory -Path $pkgDir -Force | Out-Null

function Add-DirectoryToZip {
  param(
    [Parameter(Mandatory = $true)][string]$SourceDir,
    [Parameter(Mandatory = $true)][string]$ZipPath,
    [string]$RootPrefix = '',
    [string[]]$ExcludeDirs = @(),
    [string[]]$ExcludeExtensions = @()
  )
  if (Test-Path -LiteralPath $ZipPath) { Remove-Item -LiteralPath $ZipPath -Force }
  $srcFull = (Resolve-Path -LiteralPath $SourceDir).Path.TrimEnd('\', '/')
  $excludeDirSet = @{}
  $excludeDirGlobs = @()
  foreach ($d in $ExcludeDirs) {
    $dl = $d.ToLowerInvariant()
    if ($dl.Contains('*') -or $dl.Contains('?')) {
      $excludeDirGlobs += $dl
    } else {
      $excludeDirSet[$dl] = $true
    }
  }
  $excludeExtSet = @{}
  foreach ($e in $ExcludeExtensions) { $excludeExtSet[$e.ToLowerInvariant()] = $true }

  $zip = [System.IO.Compression.ZipFile]::Open($ZipPath, [System.IO.Compression.ZipArchiveMode]::Create)
  try {
    $stack = New-Object System.Collections.Generic.Stack[string]
    $stack.Push($srcFull)
    while ($stack.Count -gt 0) {
      $cur = $stack.Pop()
      foreach ($sub in [System.IO.Directory]::GetDirectories($cur)) {
        $name = [System.IO.Path]::GetFileName($sub).ToLowerInvariant()
        $relDir = $sub.Substring($srcFull.Length).TrimStart('\', '/').Replace('\', '/').ToLowerInvariant()
        if ($excludeDirSet.ContainsKey($name) -or $excludeDirSet.ContainsKey($relDir)) { continue }
        $matchedGlob = $false
        foreach ($g in $excludeDirGlobs) {
          if ($name -like $g -or $relDir -like $g) { $matchedGlob = $true; break }
        }
        if ($matchedGlob) { continue }
        $stack.Push($sub)
      }
      foreach ($file in [System.IO.Directory]::GetFiles($cur)) {
        $ext = [System.IO.Path]::GetExtension($file).ToLowerInvariant()
        if ($excludeExtSet.ContainsKey($ext)) { continue }
        $fileLower = $file.ToLowerInvariant()
        if ($excludeExtSet.ContainsKey('.tar.gz') -and $fileLower.EndsWith('.tar.gz')) { continue }
        $rel = $file.Substring($srcFull.Length).TrimStart('\', '/').Replace('\', '/')
        $entryName = if ($RootPrefix) { "$RootPrefix/$rel" } else { $rel }
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
          $zip,
          $file,
          $entryName,
          [System.IO.Compression.CompressionLevel]::Optimal
        ) | Out-Null
      }
    }
  } finally {
    $zip.Dispose()
  }
}

function Add-GitTrackedSourceToZip {
  param(
    [Parameter(Mandatory = $true)][string]$SourceDir,
    [Parameter(Mandatory = $true)][string]$ZipPath,
    [string]$RootPrefix = '',
    [string[]]$ExcludeDirPrefixes = @(),
    [string[]]$ExcludeExtensions = @()
  )
  if (-not (Test-Path -LiteralPath (Join-Path $SourceDir '.git'))) { return $false }
  $gitCmd = Get-Command git -ErrorAction SilentlyContinue
  if (-not $gitCmd) { return $false }

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $gitCmd.Source
  $psi.Arguments = "-C `"$SourceDir`" -c core.quotepath=false ls-files --cached --others --exclude-standard -z"
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.UseShellExecute = $false
  $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $proc = [System.Diagnostics.Process]::Start($psi)
  $stdout = $proc.StandardOutput.ReadToEnd()
  $proc.WaitForExit()
  if ($proc.ExitCode -ne 0 -or -not $stdout) { return $false }

  if (Test-Path -LiteralPath $ZipPath) { Remove-Item -LiteralPath $ZipPath -Force }
  $srcFull = (Resolve-Path -LiteralPath $SourceDir).Path.TrimEnd('\', '/')
  $excludeExtSet = @{}
  foreach ($e in $ExcludeExtensions) { $excludeExtSet[$e.ToLowerInvariant()] = $true }
  $prefixList = @()
  foreach ($p in $ExcludeDirPrefixes) { $prefixList += $p.Trim('/').ToLowerInvariant() }

  $zip = [System.IO.Compression.ZipFile]::Open($ZipPath, [System.IO.Compression.ZipArchiveMode]::Create)
  try {
    foreach ($rawRel in ($stdout -split "`0")) {
      if (-not $rawRel) { continue }
      $rel = $rawRel.Replace('\', '/').TrimStart('/')
      $relLower = $rel.ToLowerInvariant()
      $skip = $false
      foreach ($pref in $prefixList) {
        if ($pref.Contains('*')) {
          $seg = ($relLower -split '/')[0]
          if ($seg -like $pref -or $relLower -like "$pref/*" -or $relLower -like "*/$pref/*") { $skip = $true; break }
        } else {
          if ($relLower -eq $pref -or $relLower.StartsWith("$pref/") -or $relLower.Contains("/$pref/")) { $skip = $true; break }
        }
      }
      if ($skip) { continue }
      if ($relLower.EndsWith('.tar.gz') -or $relLower.EndsWith('.tgz')) { continue }
      $ext = [System.IO.Path]::GetExtension($relLower)
      if ($excludeExtSet.ContainsKey($ext)) { continue }
      $absFile = Join-Path $srcFull ($rel.Replace('/', '\'))
      if (-not (Test-Path -LiteralPath $absFile -PathType Leaf)) { continue }
      $entryName = if ($RootPrefix) { "$RootPrefix/$rel" } else { $rel }
      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $zip,
        $absFile,
        $entryName,
        [System.IO.Compression.CompressionLevel]::Optimal
      ) | Out-Null
    }
  } finally {
    $zip.Dispose()
  }
  return $true
}

try {
  Write-Host '[2/5] Staging dist/, desktop/, icon.ico, and LICENSE...'
  Copy-Item -LiteralPath $distDir -Destination (Join-Path $pkgDir 'dist') -Recurse -Force
  Copy-Item -LiteralPath (Join-Path $repoRoot 'desktop') -Destination (Join-Path $pkgDir 'desktop') -Recurse -Force

  $iconSrc = Join-Path $repoRoot 'src-tauri\icons\icon.ico'
  if (Test-Path -LiteralPath $iconSrc -PathType Leaf) {
    Copy-Item -LiteralPath $iconSrc -Destination (Join-Path $pkgDir 'desktop\icon.ico') -Force
  }
  Copy-Item -LiteralPath $licenseFile -Destination (Join-Path $pkgDir 'LICENSE') -Force
  foreach ($docFile in @('CHANGELOG.md', 'RELEASE_NOTES.md')) {
    $docSrc = Join-Path $repoRoot $docFile
    if (Test-Path -LiteralPath $docSrc -PathType Leaf) {
      Copy-Item -LiteralPath $docSrc -Destination (Join-Path $pkgDir $docFile) -Force
    }
  }

  # Read exact @mlightcad/libredwg-web version installed in package-lock / node_modules
  $libredwgPkgPath = Join-Path $repoRoot 'node_modules\@mlightcad\libredwg-web\package.json'
  $libredwgVer = '0.9.5'
  if (Test-Path -LiteralPath $libredwgPkgPath -PathType Leaf) {
    $libredwgMeta = Get-Content -LiteralPath $libredwgPkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($libredwgMeta.version) { $libredwgVer = [string]$libredwgMeta.version }
  }

  # Root-level Click-and-Run launchers (no need to dig into desktop\ or run .ps1 manually)
  $rootLaunchCmd = "@echo off`r`ncall `"%~dp0desktop\Desk2D-App.cmd`" %*`r`n"
  Set-Content -LiteralPath (Join-Path $pkgDir 'Desk2D.cmd') -Value $rootLaunchCmd -Encoding ASCII

  $rootSetupCmd = @"
@echo off
echo ============================================================
echo Desk2D v$Version - Start Menu Shortcuts ^& File Associations
echo ============================================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0desktop\Install-StartMenu-Shortcuts.ps1"
if errorlevel 1 (
  echo.
  echo [Warning] Start Menu shortcut setup returned an error.
)
echo.
choice /C YN /M "Associate .DWG, .DXF, .F2D, and .DWT files with Desk2D"
if errorlevel 2 (
  echo Skipped Windows file associations ^(you can change this anytime in Desk2D Settings^).
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0desktop\Register-FileAssociations.ps1" -Extensions .dwg,.dxf,.f2d,.dwt -OpenWindowsSettings
  if errorlevel 1 (
    echo.
    echo [Warning] File association setup returned an error.
  )
)
echo.
echo Done! You can now launch Desk2D from the Start Menu.
pause
"@
  Set-Content -LiteralPath (Join-Path $pkgDir 'Setup-Shortcuts-and-FileTypes.cmd') -Value $rootSetupCmd -Encoding ASCII

  $readmeInstall = @"
Desk2D v$Version — Open-Source Strictly 2D CAD Drafting Studio (Windows x64)
License: GNU General Public License v3.0 or later (see LICENSE)

========================================================================
QUICK START (CLICK & RUN — NO ADMIN RIGHTS REQUIRED)
========================================================================
1. Extract this entire ZIP folder to a permanent location, for example:
     C:\Tools\Desk2D\

2. Double-click:  Desk2D.cmd
   (Dedicated app window — Ctrl+N / Ctrl+W / Ctrl+S work directly.
    Or double-click desktop\Desk2D-Web.cmd to open in your default browser.)

3. Optional — One-Click Start Menu Shortcuts + .DWG/.DXF/.F2D/.DWT File Types:
   Double-click:  Setup-Shortcuts-and-FileTypes.cmd
   (Or click "Settings" -> "Windows File Associations" inside Desk2D.)

========================================================================
HURTIG START (DANSK)
========================================================================
1. Udpak hele ZIP-mappen til en fast placering (f.eks. C:\Tools\Desk2D\).
2. Dobbeltklik på:  Desk2D.cmd
3. Valgfrit — Startmenu-genveje + standardprogram for .dwg/.dxf/.f2d/.dwt:
   Dobbeltklik på:  Setup-Shortcuts-and-FileTypes.cmd
   (Eller slå det til med ét klik inde i Desk2D under Settings -> Windows File Associations.)

========================================================================
GPL v3.0 CORRESPONDING SOURCE CODE
========================================================================
- Complete Desk2D source code is bundled in:  source\desk2d-source.zip
- Third-party open-source dependency provenance: source\THIRD-PARTY-SOURCE.txt
- Full GNU General Public License v3.0 text:     LICENSE
"@
  Set-Content -LiteralPath (Join-Path $pkgDir 'README-INSTALL.txt') -Value $readmeInstall -Encoding UTF8

  Write-Host '[3/5] Bundling GPL v3.0 corresponding source archive (source/desk2d-source.zip)...'
  $sourceOutDir = Join-Path $pkgDir 'source'
  New-Item -ItemType Directory -Path $sourceOutDir -Force | Out-Null
  $sourceZipPath = Join-Path $sourceOutDir 'desk2d-source.zip'
  $sourceExcludeDirs = @(
    '.git', 'node_modules', 'dist', 'dist-agent', 'dist-v*', 'dist-mutants',
    'release', 'coverage', '.vite', '.cache', 'website', 'website/.cache', 'website/dist', 'website/_capture',
    'public/wasm', 'src-tauri/target', 'test-lab', 'playwright-report', 'test-results', '.playwright*', '.wrangler'
  )
  $usedGitList = Add-GitTrackedSourceToZip `
    -SourceDir $repoRoot `
    -ZipPath $sourceZipPath `
    -RootPrefix "desk2d-source-v$Version" `
    -ExcludeDirPrefixes $sourceExcludeDirs `
    -ExcludeExtensions @('.tsbuildinfo', '.tgz')
  if (-not $usedGitList) {
    Add-DirectoryToZip `
      -SourceDir $repoRoot `
      -ZipPath $sourceZipPath `
      -RootPrefix "desk2d-source-v$Version" `
      -ExcludeDirs $sourceExcludeDirs `
      -ExcludeExtensions @('.tsbuildinfo', '.tgz', '.tar.gz')
  }

  $thirdPartyNotes = @"
Desk2D v$Version — Third-Party Runtime Components & Corresponding Source Provenance
======================================================================================

1. @mlightcad/libredwg-web (version $libredwgVer)
   - License: GNU General Public License v3.0 (GPL-3.0)
   - Purpose: WebAssembly binary .DWG reader/writer bridge (bundled in dist/assets/libredwg-web*.wasm)
   - Upstream Repository: https://github.com/mlightcad/libredwg-web
   - npm Package: https://www.npmjs.com/package/@mlightcad/libredwg-web/v/$libredwgVer
   - Tarball URL: https://registry.npmjs.org/@mlightcad/libredwg-web/-/libredwg-web-$libredwgVer.tgz

2. GNU LibreDWG (compiled into @mlightcad/libredwg-web WASM binary)
   - License: GNU General Public License v3.0 or later (GPL-3.0-or-later)
   - Upstream Repository: https://git.savannah.gnu.org/cgit/libredwg.git
   - Official Releases: https://ftp.gnu.org/gnu/libredwg/
   - GitHub Mirror: https://github.com/LibreDWG/libredwg

3. React & React DOM (19.x)
   - License: MIT License
   - Upstream Repository: https://github.com/facebook/react

4. Build / Rebuild Instructions for Desk2D:
   Extract source/desk2d-source.zip, then run with Node.js >= 20:
     npm install
     npm run build        # For this browser-based ZIP set VITE_ENABLE_MCP=false first
     npm test             # Full unit test suite
"@

  if ($IncludeThirdPartySource) {
    Write-Host '[3b/5] Downloading third-party GPL source tarballs (-IncludeThirdPartySource)...'
    $tpDir = Join-Path $sourceOutDir 'third-party'
    New-Item -ItemType Directory -Path $tpDir -Force | Out-Null
    $downloads = @(
      @{
        Name = "mlightcad-libredwg-web-$libredwgVer-src.tar.gz"
        Url  = "https://github.com/mlightcad/libredwg-web/archive/refs/tags/v$libredwgVer.tar.gz"
      },
      @{
        Name = 'gnu-libredwg-0.13.3.tar.gz'
        Url  = 'https://github.com/LibreDWG/libredwg/archive/refs/tags/0.13.3.tar.gz'
      }
    )
    $tpChecksums = @()
    $cachedTpDir = Join-Path $repoRoot 'website\.cache\third-party'
    foreach ($dl in $downloads) {
      $dest = Join-Path $tpDir $dl.Name
      $cached = Join-Path $cachedTpDir $dl.Name
      if (Test-Path -LiteralPath $cached -PathType Leaf) {
        Write-Host "    Reusing cached $($dl.Name)..."
        Copy-Item -LiteralPath $cached -Destination $dest -Force
      } else {
        Write-Host "    Downloading $($dl.Url)..."
        Invoke-WebRequest -Uri $dl.Url -OutFile $dest -UseBasicParsing
      }
      $hash = (Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash.ToLowerInvariant()
      $tpChecksums += "$hash  third-party/$($dl.Name)"
    }
    $thirdPartyNotes += "`n`nBundled Third-Party Source Tarballs (SHA-256):`n" + ($tpChecksums -join "`n") + "`n"
  }
  Set-Content -LiteralPath (Join-Path $sourceOutDir 'THIRD-PARTY-SOURCE.txt') -Value $thirdPartyNotes -Encoding UTF8

  Write-Host '[4/5] Compressing final release ZIP & standalone GPL source archive...'
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
  $finalZip = Join-Path $OutDir "$pkgRootName.zip"
  Add-DirectoryToZip -SourceDir $stageRoot -ZipPath $finalZip

  # Check the shipped frontend, even when reusing an existing build with -SkipBuild.
  $verifyDir = Join-Path $stageRoot 'verify-portable'
  [System.IO.Compression.ZipFile]::ExtractToDirectory($finalZip, $verifyDir)
  node (Join-Path $repoRoot 'scripts/verify-release-frontend.mjs') clean (Join-Path $verifyDir "$pkgRootName/dist")
  if ($LASTEXITCODE -ne 0) { throw "Portable ZIP feature verification failed." }

  # Also emit a standalone corresponding GPL source archive alongside the Windows ZIP
  # (distinct download asset for GitHub Releases and website Go-Live Gate #2)
  $standaloneSourceStage = Join-Path $stageRoot "Desk2D-v$Version-source"
  New-Item -ItemType Directory -Path $standaloneSourceStage -Force | Out-Null
  Copy-Item -Path (Join-Path $sourceOutDir '*') -Destination $standaloneSourceStage -Recurse -Force
  Copy-Item -LiteralPath $licenseFile -Destination (Join-Path $standaloneSourceStage 'LICENSE') -Force
  $standaloneSourceZip = Join-Path $OutDir "Desk2D-v$Version-source.zip"
  Add-DirectoryToZip -SourceDir $standaloneSourceStage -ZipPath $standaloneSourceZip -RootPrefix "Desk2D-v$Version-source"

  Write-Host '[5/5] Computing SHA-256 checksums...'
  $zipInfo = Get-Item -LiteralPath $finalZip
  $zipHash = (Get-FileHash -LiteralPath $finalZip -Algorithm SHA256).Hash.ToLowerInvariant()
  $shaFile = "$finalZip.sha256"
  Set-Content -LiteralPath $shaFile -Value "$zipHash  $($zipInfo.Name)" -Encoding ASCII

  $srcArchiveInfo = Get-Item -LiteralPath $standaloneSourceZip
  $srcArchiveHash = (Get-FileHash -LiteralPath $standaloneSourceZip -Algorithm SHA256).Hash.ToLowerInvariant()
  $srcShaFile = "$standaloneSourceZip.sha256"
  Set-Content -LiteralPath $srcShaFile -Value "$srcArchiveHash  $($srcArchiveInfo.Name)" -Encoding ASCII

  $mb = [Math]::Round($zipInfo.Length / 1MB, 2)
  $srcMb = [Math]::Round($srcArchiveInfo.Length / 1MB, 2)
  Write-Host ''
  Write-Host "SUCCESS: Created $finalZip ($mb MB)"
  Write-Host "SHA-256: $zipHash"
  Write-Host "Checksum file: $shaFile"
  Write-Host "Standalone GPL source archive: $standaloneSourceZip ($srcMb MB, SHA-256: $srcArchiveHash)"
} finally {
  if (Test-Path -LiteralPath $stageRoot) {
    Remove-Item -LiteralPath $stageRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
