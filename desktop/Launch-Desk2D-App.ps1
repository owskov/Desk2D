<#
.SYNOPSIS
  Zero-dependency Windows & RDS Multi-Instance Desktop App & Local Web Launcher for Desk2D v1.0.0 (GPL-3.0-or-later).

.DESCRIPTION
  Serves the local production `dist/` bundle strictly on loopback (`127.0.0.1`) using built-in
  .NET TcpListener (no Administrator rights or HTTP URLACL needed) and opens Desk2D in either:
  - Desktop App mode (default): frameless Microsoft Edge/Chrome `--app` window with an isolated
    per-user profile under `%LOCALAPPDATA%\Desk2D\EdgeApp` using preferred loopback port `42741`
    (falling back automatically to an OS-assigned ephemeral port if busy) so localStorage settings
    and autosave persist reliably across App restarts.
  - Web edition mode (`-Web`): opens in the user's default web browser as a regular browser tab
    using preferred loopback port `42740` (falling back automatically to an ephemeral port if busy)
    so browser localStorage, bookmarks, and PWA installs keep a stable origin.

  Multi-instance & Windows RDS behavior:
  - Different RDS users on the same host each get their own `%LOCALAPPDATA%` profile and their
    own loopback port (zero port or profile conflicts).
  - Launching Desk2D multiple times within the same Windows user session reuses that user's
    active loopback server origin and opens a new independent window/tab; each window receives
    its own sessionStorage instanceId and isolated per-window autosave slot.
  - Passing a `.f2d`, `.dwt`, `.dxf`, `.dwg`, or `.pdf` file path opens that drawing directly
    via a one-time random token (`/__open_file?token=...`).
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [string]$FilePath = '',

  [string]$DistDir = '',

  [switch]$Web,

  [int]$PreferredPort = 0,

  [switch]$SmokeTest,

  [switch]$ServerOnly,

  [int]$IdleTimeoutSeconds = 0
)

$ErrorActionPreference = 'Stop'

$script:LauncherScriptPath = $MyInvocation.MyCommand.Path
$script:LauncherScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $script:LauncherScriptPath }
$script:FileAssocHelperAvailable = $false
$assocScriptCandidate = Join-Path $script:LauncherScriptDir 'Register-FileAssociations.ps1'
if (Test-Path -LiteralPath $assocScriptCandidate -PathType Leaf) {
  try {
    . $assocScriptCandidate
    $script:FileAssocHelperAvailable = $true
  } catch {
    $script:FileAssocHelperAvailable = $false
  }
}

function Resolve-DistPath {
  if ($DistDir -and (Test-Path -LiteralPath $DistDir -PathType Container)) {
    return (Resolve-Path -LiteralPath $DistDir).Path
  }
  $scriptRoot = Split-Path -Parent $MyInvocation.ScriptName
  if (-not $scriptRoot) { $scriptRoot = $PSScriptRoot }
  $candidates = @(
    (Join-Path (Split-Path -Parent $scriptRoot) 'dist'),
    (Join-Path $scriptRoot 'dist')
  )
  foreach ($c in $candidates) {
    if (Test-Path -LiteralPath (Join-Path $c 'index.html') -PathType Leaf) {
      return (Resolve-Path -LiteralPath $c).Path
    }
  }
  throw "Desk2D production bundle (dist/index.html) not found. Run 'npm run build' first."
}

function Find-AppBrowser {
  $candidates = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  )
  foreach ($p in $candidates) {
    if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) { return $p }
  }
  throw 'Neither Microsoft Edge nor Google Chrome was found on this Windows machine.'
}

function Get-MimeType([string]$ext) {
  switch ($ext.ToLowerInvariant()) {
    '.html'        { return 'text/html; charset=utf-8' }
    '.js'          { return 'application/javascript; charset=utf-8' }
    '.mjs'         { return 'application/javascript; charset=utf-8' }
    '.css'         { return 'text/css; charset=utf-8' }
    '.wasm'        { return 'application/wasm' }
    '.svg'         { return 'image/svg+xml' }
    '.png'         { return 'image/png' }
    '.ico'         { return 'image/x-icon' }
    '.webmanifest' { return 'application/manifest+json; charset=utf-8' }
    '.json'        { return 'application/json; charset=utf-8' }
    '.txt'         { return 'text/plain; charset=utf-8' }
    default        { return 'application/octet-stream' }
  }
}

function Send-HttpResponse(
  [System.Net.Sockets.NetworkStream]$stream,
  [int]$statusCode,
  [string]$statusText,
  [string]$contentType,
  [byte[]]$body,
  [hashtable]$extraHeaders = @{}
) {
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append("HTTP/1.1 $statusCode $statusText`r`n")
  [void]$sb.Append("Content-Type: $contentType`r`n")
  [void]$sb.Append("Content-Length: $($body.Length)`r`n")
  [void]$sb.Append("X-Content-Type-Options: nosniff`r`n")
  [void]$sb.Append("Connection: close`r`n")
  foreach ($k in $extraHeaders.Keys) {
    [void]$sb.Append("${k}: $($extraHeaders[$k])`r`n")
  }
  [void]$sb.Append("`r`n")
  $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($sb.ToString())
  $stream.Write($headerBytes, 0, $headerBytes.Length)
  if ($body.Length -gt 0) {
    $stream.Write($body, 0, $body.Length)
  }
  $stream.Flush()
}

function Read-HttpRequest([System.Net.Sockets.NetworkStream]$stream, [int]$maxHeaderBytes = 16384, [int]$maxBodyBytes = 16384) {
  $ms = New-Object System.IO.MemoryStream
  $buf = New-Object byte[] 4096
  $headerEnd = -1
  while ($ms.Length -lt $maxHeaderBytes) {
    $read = $stream.Read($buf, 0, $buf.Length)
    if ($read -le 0) { break }
    $ms.Write($buf, 0, $read)
    $arr = $ms.ToArray()
    for ($i = 0; $i -le $arr.Length - 4; $i++) {
      if ($arr[$i] -eq 13 -and $arr[$i + 1] -eq 10 -and $arr[$i + 2] -eq 13 -and $arr[$i + 3] -eq 10) {
        $headerEnd = $i
        break
      }
    }
    if ($headerEnd -ge 0) { break }
  }
  if ($headerEnd -lt 0) { return $null }

  $allBytes = $ms.ToArray()
  $headerText = [System.Text.Encoding]::ASCII.GetString($allBytes, 0, $headerEnd)
  $lines = $headerText.Split(@("`r`n"), [System.StringSplitOptions]::None)
  if ($lines.Length -lt 1 -or -not $lines[0]) { return $null }

  $headers = @{}
  for ($i = 1; $i -lt $lines.Length; $i++) {
    $colon = $lines[$i].IndexOf(':')
    if ($colon -gt 0) {
      $k = $lines[$i].Substring(0, $colon).Trim().ToLowerInvariant()
      $v = $lines[$i].Substring($colon + 1).Trim()
      $headers[$k] = $v
    }
  }

  $contentLen = 0
  if ($headers.ContainsKey('content-length')) {
    [void][int]::TryParse($headers['content-length'], [ref]$contentLen)
  }
  if ($contentLen -lt 0 -or $contentLen -gt $maxBodyBytes) {
    return @{ TooLarge = $true; RequestLine = $lines[0]; Headers = $headers; BodyText = '' }
  }

  $bodyStart = $headerEnd + 4
  $bodyStream = New-Object System.IO.MemoryStream
  $alreadyHave = $allBytes.Length - $bodyStart
  if ($alreadyHave -gt 0 -and $contentLen -gt 0) {
    $take = [Math]::Min($alreadyHave, $contentLen)
    $bodyStream.Write($allBytes, $bodyStart, $take)
  }
  while ($bodyStream.Length -lt $contentLen) {
    $need = [Math]::Min($buf.Length, $contentLen - [int]$bodyStream.Length)
    $read = $stream.Read($buf, 0, $need)
    if ($read -le 0) { break }
    $bodyStream.Write($buf, 0, $read)
  }
  $bodyText = if ($bodyStream.Length -gt 0) {
    [System.Text.Encoding]::UTF8.GetString($bodyStream.ToArray())
  } else {
    ''
  }

  return @{
    TooLarge    = $false
    RequestLine = $lines[0]
    Headers     = $headers
    BodyText    = $bodyText
  }
}

function Test-AllowedLoopbackHost([hashtable]$headers, [int]$boundPort) {
  $hostHdr = if ($headers.ContainsKey('host')) { $headers['host'].Trim().ToLowerInvariant() } else { '' }
  return ($hostHdr -eq "127.0.0.1:$boundPort" -or $hostHdr -eq "localhost:$boundPort")
}

function Test-AllowedLoopbackPost([hashtable]$headers, [int]$boundPort) {
  if (-not (Test-AllowedLoopbackHost $headers $boundPort)) { return $false }
  if (-not $headers.ContainsKey('x-free2dcad-action') -or $headers['x-free2dcad-action'].Trim() -ne '1') { return $false }
  if ($headers.ContainsKey('origin')) {
    $orig = $headers['origin'].Trim().ToLowerInvariant()
    if ($orig -ne "http://127.0.0.1:$boundPort" -and $orig -ne "http://localhost:$boundPort") {
      return $false
    }
  }
  return $true
}

function Handle-SingleHttpClient(
  [System.Net.Sockets.TcpClient]$client,
  [string]$rootFullPath,
  [hashtable]$pendingFiles,
  [int]$boundPort = 0,
  [string]$openTokensDir = ''
) {
  try {
    $client.ReceiveTimeout = 3000
    $client.SendTimeout = 10000
    $stream = $client.GetStream()
    $req = Read-HttpRequest $stream
    if (-not $req) { return }
    if ($req.TooLarge) {
      Send-HttpResponse $stream 413 'Payload Too Large' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Payload Too Large'))
      return
    }
    $headers = $req.Headers
    $parts = $req.RequestLine.Split(' ')
    if ($parts.Length -lt 2) {
      Send-HttpResponse $stream 400 'Bad Request' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Bad Request'))
      return
    }
    $method = $parts[0].ToUpperInvariant()

    if ($boundPort -gt 0 -and -not (Test-AllowedLoopbackHost $headers $boundPort)) {
      Send-HttpResponse $stream 403 'Forbidden' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Forbidden Host'))
      return
    }

    $rawTarget = $parts[1]
    $qIndex = $rawTarget.IndexOf('?')
    $urlPath = if ($qIndex -ge 0) { $rawTarget.Substring(0, $qIndex) } else { $rawTarget }
    $queryStr = if ($qIndex -ge 0) { $rawTarget.Substring($qIndex + 1) } else { '' }

    # Local Windows file-association status & configuration API (loopback + CSRF-guarded)
    if ($urlPath -eq '/__file-associations') {
      if (-not $script:FileAssocHelperAvailable) {
        $unavail = [System.Text.Encoding]::UTF8.GetBytes('{"supported":false,"reason":"File association helper not installed"}')
        Send-HttpResponse $stream 200 'OK' 'application/json; charset=utf-8' $(if ($method -eq 'HEAD') { [byte[]]@() } else { $unavail }) @{ 'Cache-Control' = 'no-store' }
        return
      }
      if ($method -eq 'GET' -or $method -eq 'HEAD') {
        if ($boundPort -gt 0 -and -not (Test-AllowedLoopbackHost $headers $boundPort)) {
          Send-HttpResponse $stream 403 'Forbidden' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Forbidden Host'))
          return
        }
        $st = Get-Free2dCadFileAssociationStatus $script:LauncherScriptPath
        $jsonBytes = [System.Text.Encoding]::UTF8.GetBytes(($st | ConvertTo-Json -Depth 6 -Compress))
        Send-HttpResponse $stream 200 'OK' 'application/json; charset=utf-8' $(if ($method -eq 'HEAD') { [byte[]]@() } else { $jsonBytes }) @{ 'Cache-Control' = 'no-store' }
        return
      }
      if ($method -eq 'POST') {
        if ($boundPort -gt 0 -and -not (Test-AllowedLoopbackPost $headers $boundPort)) {
          Send-HttpResponse $stream 403 'Forbidden' 'application/json; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('{"error":"Forbidden"}')) @{ 'Cache-Control' = 'no-store' }
          return
        }
        try {
          $payload = if ($req.BodyText) { $req.BodyText | ConvertFrom-Json } else { $null }
          $exts = @()
          if ($payload -and $null -ne $payload.extensions) {
            foreach ($e in $payload.extensions) {
              if ($e -is [string]) { $exts += $e }
            }
          }
          $openWinOnLock = [bool]($payload -and $payload.openWindowsSettingsOnLock)
          $res = Set-Free2dCadFileAssociations -selectedExts $exts -explicitLauncher $script:LauncherScriptPath -OpenWindowsSettingsOnLock:$openWinOnLock
          $jsonBytes = [System.Text.Encoding]::UTF8.GetBytes(($res | ConvertTo-Json -Depth 6 -Compress))
          Send-HttpResponse $stream 200 'OK' 'application/json; charset=utf-8' $jsonBytes @{ 'Cache-Control' = 'no-store' }
        } catch {
          $errJson = @{ error = $_.Exception.Message } | ConvertTo-Json -Compress
          Send-HttpResponse $stream 400 'Bad Request' 'application/json; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes($errJson)) @{ 'Cache-Control' = 'no-store' }
        }
        return
      }
      Send-HttpResponse $stream 405 'Method Not Allowed' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Method Not Allowed'))
      return
    }

    if ($urlPath -eq '/__open-default-apps') {
      if ($method -ne 'POST') {
        Send-HttpResponse $stream 405 'Method Not Allowed' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Method Not Allowed'))
        return
      }
      if ($boundPort -gt 0 -and -not (Test-AllowedLoopbackPost $headers $boundPort)) {
        Send-HttpResponse $stream 403 'Forbidden' 'application/json; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('{"error":"Forbidden"}')) @{ 'Cache-Control' = 'no-store' }
        return
      }
      $opened = if ($script:FileAssocHelperAvailable) { Open-Free2dCadWindowsDefaultApps } else { $false }
      $okBytes = [System.Text.Encoding]::UTF8.GetBytes((@{ opened = [bool]$opened } | ConvertTo-Json -Compress))
      Send-HttpResponse $stream 200 'OK' 'application/json; charset=utf-8' $okBytes @{ 'Cache-Control' = 'no-store' }
      return
    }

    if ($method -ne 'GET' -and $method -ne 'HEAD') {
      Send-HttpResponse $stream 405 'Method Not Allowed' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Method Not Allowed'))
      return
    }

    # Health check endpoint
    if ($urlPath -eq '/__health') {
      $okBody = [System.Text.Encoding]::UTF8.GetBytes('{"status":"ok","app":"Free2dCad"}')
      Send-HttpResponse $stream 200 'OK' 'application/json; charset=utf-8' $(if ($method -eq 'HEAD') { [byte[]]@() } else { $okBody }) @{ 'Cache-Control' = 'no-store' }
      return
    }

    # One-time file-association delivery endpoint (strictly token-gated, cleared on read)
    if ($urlPath -eq '/__open_file') {
      $token = ''
      foreach ($pair in $queryStr.Split('&')) {
        $kv = $pair.Split('=', 2)
        if ($kv.Length -eq 2 -and $kv[0] -eq 'token') {
          $token = [System.Uri]::UnescapeDataString($kv[1])
        }
      }
      if ($token -and $pendingFiles.ContainsKey($token)) {
        $entry = $pendingFiles[$token]
        $pendingFiles.Remove($token)
        $encodedName = [System.Uri]::EscapeDataString($entry.Name)
        Send-HttpResponse $stream 200 'OK' 'application/octet-stream' $(if ($method -eq 'HEAD') { [byte[]]@() } else { $entry.Bytes }) @{
          'Cache-Control'         = 'no-store'
          'X-Free2dCad-Filename'  = $encodedName
        }
        return
      }
      if ($openTokensDir -and ($token -match '^[0-9a-f]{32}$')) {
        $tokFile = Join-Path $openTokensDir "$token.json"
        if (Test-Path -LiteralPath $tokFile -PathType Leaf) {
          try {
            $tokInfo = Get-Content -LiteralPath $tokFile -Raw | ConvertFrom-Json
          } finally {
            Remove-Item -LiteralPath $tokFile -Force -ErrorAction SilentlyContinue
          }
          if ($tokInfo -and $tokInfo.path -and (Test-Path -LiteralPath $tokInfo.path -PathType Leaf)) {
            $fileBytes = [System.IO.File]::ReadAllBytes($tokInfo.path)
            $fileName = if ($tokInfo.name) { [string]$tokInfo.name } else { [System.IO.Path]::GetFileName($tokInfo.path) }
            $encodedName = [System.Uri]::EscapeDataString($fileName)
            Send-HttpResponse $stream 200 'OK' 'application/octet-stream' $(if ($method -eq 'HEAD') { [byte[]]@() } else { $fileBytes }) @{
              'Cache-Control'         = 'no-store'
              'X-Free2dCad-Filename'  = $encodedName
            }
            return
          }
        }
      }
      Send-HttpResponse $stream 404 'Not Found' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('File token not found or already consumed'))
      return
    }

    # Static file serving strictly inside $rootFullPath
    $decodedPath = [System.Uri]::UnescapeDataString($urlPath)
    if ($decodedPath -eq '/' -or $decodedPath -eq '') { $decodedPath = '/index.html' }
    $relPath = $decodedPath.TrimStart('/').Replace('/', [System.IO.Path]::DirectorySeparatorChar)
    $candidateFull = [System.IO.Path]::GetFullPath((Join-Path $rootFullPath $relPath))
    $rootWithSep = if ($rootFullPath.EndsWith([System.IO.Path]::DirectorySeparatorChar)) { $rootFullPath } else { $rootFullPath + [System.IO.Path]::DirectorySeparatorChar }

    if (-not $candidateFull.StartsWith($rootWithSep, [System.StringComparison]::OrdinalIgnoreCase) -and -not $candidateFull.Equals($rootFullPath, [System.StringComparison]::OrdinalIgnoreCase)) {
      Send-HttpResponse $stream 403 'Forbidden' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Forbidden'))
      return
    }

    if (-not (Test-Path -LiteralPath $candidateFull -PathType Leaf)) {
      # SPA navigation fallback for extensionless routes only
      if (-not [System.IO.Path]::HasExtension($candidateFull)) {
        $candidateFull = Join-Path $rootFullPath 'index.html'
      } else {
        Send-HttpResponse $stream 404 'Not Found' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Not Found'))
        return
      }
    }

    $ext = [System.IO.Path]::GetExtension($candidateFull)
    $mime = Get-MimeType $ext
    $bytes = [System.IO.File]::ReadAllBytes($candidateFull)
    $cacheCtrl = if ($decodedPath -eq '/sw.js') { 'no-cache, no-store, must-revalidate' } elseif ($decodedPath.StartsWith('/assets/')) { 'public, max-age=31536000, immutable' } else { 'no-cache, must-revalidate' }
    $respHeaders = @{
      'Cache-Control'               = $cacheCtrl
      'X-Frame-Options'             = 'DENY'
      'Referrer-Policy'             = 'no-referrer'
      'Permissions-Policy'          = 'camera=(), geolocation=(), payment=(), usb=(), microphone=(), interest-cohort=()'
      'Cross-Origin-Opener-Policy'  = 'same-origin'
      'Content-Security-Policy'     = $script:LauncherCsp
    }
    if ($decodedPath -eq '/sw.js') {
      $respHeaders['Service-Worker-Allowed'] = '/'
    }
    Send-HttpResponse $stream 200 'OK' $mime $(if ($method -eq 'HEAD') { [byte[]]@() } else { $bytes }) $respHeaders
  } catch {
    # Ignore aborted client connections
  } finally {
    try { $client.Close() } catch {}
  }
}

function Start-LoopbackListener([int]$tryPort) {
  if ($tryPort -gt 0 -and $tryPort -le 65535) {
    try {
      $preferred = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $tryPort)
      $preferred.Start()
      return $preferred
    } catch {
      # Preferred port is busy (e.g. another RDS user on this host) — fall back to OS-assigned ephemeral port
    }
  }
  $ephemeral = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
  $ephemeral.Start()
  return $ephemeral
}

function Open-WebBrowserUrl([string]$url) {
  try {
    Start-Process -FilePath $url | Out-Null
  } catch {
    $browser = Find-AppBrowser
    Start-Process -FilePath $browser -ArgumentList @($url) | Out-Null
  }
}

function Get-DefaultBrowserProcessName {
  try {
    $progId = (Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice' -Name 'ProgId' -ErrorAction SilentlyContinue).ProgId
    if ($progId) {
      $cmd = (Get-ItemProperty -Path "Registry::HKEY_CLASSES_ROOT\$progId\shell\open\command" -Name '(default)' -ErrorAction SilentlyContinue).'(default)'
      if ($cmd -match '"([^"]+\.exe)"' -or $cmd -match '^([^\s]+\.exe)') {
        return [System.IO.Path]::GetFileNameWithoutExtension($Matches[1]).ToLowerInvariant()
      }
    }
  } catch {}
  return $null
}

function Has-ActiveWebBrowser([string]$defaultProcName) {
  try {
    $mySession = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
    $names = @('msedge', 'chrome', 'firefox', 'brave', 'opera', 'vivaldi', 'arc', 'zen', 'waterfox', 'chromium', 'iexplore')
    if ($defaultProcName -and ($names -notcontains $defaultProcName)) {
      $names += $defaultProcName
    }
    $procs = Get-Process -Name $names -ErrorAction SilentlyContinue
    foreach ($p in $procs) {
      if ($p.SessionId -eq $mySession) {
        return $true
      }
    }
  } catch {
    return $true
  }
  return $false
}

if ($IdleTimeoutSeconds -le 0) {
  $IdleTimeoutSeconds = if ($Web) { 300 } else { 30 }
}
if (-not $PSBoundParameters.ContainsKey('PreferredPort') -or $PreferredPort -lt 0) {
  $PreferredPort = if ($Web) { 42740 } else { 42741 }
}

$distFull = Resolve-DistPath
$script:LauncherCsp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
$distHeadersFile = Join-Path $distFull '_headers'
if (Test-Path -LiteralPath $distHeadersFile -PathType Leaf) {
  foreach ($hdrLine in (Get-Content -LiteralPath $distHeadersFile)) {
    if ($hdrLine -match '^\s*Content-Security-Policy:\s*(.+)$') {
      $script:LauncherCsp = $Matches[1].Trim()
      break
    }
  }
}
$userAppDir = Join-Path $env:LOCALAPPDATA 'Desk2D'
$profileDir = Join-Path $userAppDir 'EdgeApp'
$openTokensDir = Join-Path $userAppDir 'open-tokens'
$serverInfoPath = Join-Path $userAppDir $(if ($Web) { 'loopback-web-server.json' } else { 'loopback-server.json' })
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null
New-Item -ItemType Directory -Force -Path $openTokensDir | Out-Null

# Self-contained HTTP smoke test mode (zero browser spawn, exits cleanly in < 1s)
if ($SmokeTest) {
  $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
  $listener.Start()
  $port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
  $pending = @{}
  try {
    # Verify index.html, manifest.webmanifest, /__health, /__file-associations, and libredwg WASM over loopback HTTP!
    $wasmPublic = Join-Path $distFull 'wasm\libredwg-web.wasm'
    $wasmAsset = Get-ChildItem -Path (Join-Path $distFull 'assets') -Filter '*.wasm' -ErrorAction SilentlyContinue | Select-Object -First 1
    $checks = @(
      @{ Path = '/'; ExpectMime = 'text/html'; ExpectPrefix = '' },
      @{ Path = '/manifest.webmanifest'; ExpectMime = 'application/manifest+json'; ExpectPrefix = '' },
      @{ Path = '/__health'; ExpectMime = 'application/json'; ExpectPrefix = '' },
      @{ Path = '/__file-associations'; ExpectMime = 'application/json'; ExpectPrefix = 'ASSOC' }
    )
    if (Test-Path -LiteralPath $wasmPublic -PathType Leaf) {
      $checks += @{ Path = '/wasm/libredwg-web.wasm'; ExpectMime = 'application/wasm'; ExpectPrefix = 'WASM' }
    }
    if ($wasmAsset) {
      $checks += @{ Path = "/assets/$($wasmAsset.Name)"; ExpectMime = 'application/wasm'; ExpectPrefix = 'WASM' }
    }

    foreach ($chk in $checks) {
      $url = "http://127.0.0.1:$port$($chk.Path)"
      $wc = New-Object System.Net.WebClient
      try {
        $reqTask = $wc.DownloadDataTaskAsync($url)
        $tcpClient = $listener.AcceptTcpClient()
        Handle-SingleHttpClient $tcpClient $distFull $pending $port $openTokensDir
        $data = $reqTask.GetAwaiter().GetResult()
        $ct = $wc.ResponseHeaders['Content-Type']
        if (-not $ct -or -not $ct.StartsWith($chk.ExpectMime)) {
          throw "Unexpected MIME for $($chk.Path): $ct"
        }
        if ($chk.ExpectPrefix -eq 'WASM') {
          if ($data.Length -lt 4 -or $data[0] -ne 0 -or $data[1] -ne 97 -or $data[2] -ne 115 -or $data[3] -ne 109) {
            throw "Invalid WASM magic header for $($chk.Path)"
          }
        }
        if ($chk.ExpectPrefix -eq 'ASSOC') {
          $parsedAssoc = ([System.Text.Encoding]::UTF8.GetString($data)) | ConvertFrom-Json
          if (-not $parsedAssoc.supported -or $parsedAssoc.items.Count -lt 4) {
            throw "Unexpected /__file-associations payload"
          }
        }
        if ($chk.Path -eq '/') {
          $cspHdr = $wc.ResponseHeaders['Content-Security-Policy']
          if (-not $cspHdr -or -not $cspHdr.Contains("default-src 'self'")) {
            throw "Missing or invalid Content-Security-Policy header on /: $cspHdr"
          }
        }
        Write-Output "SMOKE PASS: $($chk.Path) -> $ct ($($data.Length) bytes)"
      } finally {
        $wc.Dispose()
      }
    }

    # Verify CSRF guard blocks POST /__file-associations without X-Free2dCad-Action header (403 Forbidden)
    $csrfClient = New-Object System.Net.Sockets.TcpClient
    try {
      $csrfClient.Connect([System.Net.IPAddress]::Loopback, $port)
      $serverSide = $listener.AcceptTcpClient()
      $csrfStream = $csrfClient.GetStream()
      $rawReq = "POST /__file-associations HTTP/1.1`r`nHost: 127.0.0.1:$port`r`nOrigin: https://evil.example`r`nContent-Type: application/json`r`nContent-Length: 2`r`n`r`n{}"
      $rawBytes = [System.Text.Encoding]::ASCII.GetBytes($rawReq)
      $csrfStream.Write($rawBytes, 0, $rawBytes.Length)
      $csrfStream.Flush()
      Handle-SingleHttpClient $serverSide $distFull $pending $port $openTokensDir
      $respReader = New-Object System.IO.StreamReader($csrfStream, [System.Text.Encoding]::ASCII)
      $statusLine = $respReader.ReadLine()
      if (-not $statusLine -or -not $statusLine.Contains('403')) {
        throw "Expected 403 Forbidden for unauthenticated CSRF POST, got: $statusLine"
      }
      Write-Output "SMOKE PASS: CSRF guard rejected cross-origin POST /__file-associations ($statusLine)"
    } finally {
      $csrfClient.Close()
    }

    # Verify Host header DNS-rebinding guard blocks non-loopback Host (403 Forbidden)
    $hostClient = New-Object System.Net.Sockets.TcpClient
    try {
      $hostClient.Connect([System.Net.IPAddress]::Loopback, $port)
      $serverSideH = $listener.AcceptTcpClient()
      $hostStream = $hostClient.GetStream()
      $badHostReq = "GET / HTTP/1.1`r`nHost: evil.example:$port`r`nConnection: close`r`n`r`n"
      $badHostBytes = [System.Text.Encoding]::ASCII.GetBytes($badHostReq)
      $hostStream.Write($badHostBytes, 0, $badHostBytes.Length)
      $hostStream.Flush()
      Handle-SingleHttpClient $serverSideH $distFull $pending $port $openTokensDir
      $hostReader = New-Object System.IO.StreamReader($hostStream, [System.Text.Encoding]::ASCII)
      $hostStatus = $hostReader.ReadLine()
      if (-not $hostStatus -or -not $hostStatus.Contains('403')) {
        throw "Expected 403 Forbidden for non-loopback Host header, got: $hostStatus"
      }
      Write-Output "SMOKE PASS: Host guard rejected evil.example ($hostStatus)"
    } finally {
      $hostClient.Close()
    }

    $modeLabel = if ($Web) { 'WEB' } else { 'APP' }
    Write-Output "ALL LAUNCHER ($modeLabel) SMOKE CHECKS PASSED ON 127.0.0.1:$port"
  } finally {
    $listener.Stop()
  }
  exit 0
}

# Prepare optional CLI file argument
$pendingFiles = @{}
$openQuery = ''
$openToken = ''
$resolvedOpenFile = ''
$resolvedOpenName = ''
if ($FilePath -and (Test-Path -LiteralPath $FilePath -PathType Leaf)) {
  $resolvedOpenFile = (Resolve-Path -LiteralPath $FilePath).Path
  $resolvedOpenName = [System.IO.Path]::GetFileName($resolvedOpenFile)
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $tokBytes = New-Object byte[] 16
  $rng.GetBytes($tokBytes)
  $rng.Dispose()
  $openToken = [System.BitConverter]::ToString($tokBytes).Replace('-', '').ToLowerInvariant()
  $openQuery = "?openToken=$openToken"
}

# Check if this RDS user already has a live loopback server running (reuses stable origin even when opening a file via open-tokens handoff!)
if (-not $ServerOnly -and (Test-Path -LiteralPath $serverInfoPath -PathType Leaf)) {
  try {
    $info = Get-Content -LiteralPath $serverInfoPath -Raw | ConvertFrom-Json
    $distMatches = (-not $info.dist) -or ($info.dist.Equals($distFull, [System.StringComparison]::OrdinalIgnoreCase))
    if ($info -and $info.port -and $info.pid -and $distMatches) {
      $procAlive = Get-Process -Id ([int]$info.pid) -ErrorAction SilentlyContinue
      if ($procAlive) {
        $hc = Invoke-WebRequest -Uri "http://127.0.0.1:$($info.port)/__health" -UseBasicParsing -TimeoutSec 2
        if ($hc.StatusCode -eq 200) {
          if ($openToken -and $resolvedOpenFile) {
            @{ name = $resolvedOpenName; path = $resolvedOpenFile } |
              ConvertTo-Json -Compress |
              Set-Content -LiteralPath (Join-Path $openTokensDir "$openToken.json") -Encoding UTF8
          }
          $url = "http://127.0.0.1:$($info.port)/$openQuery"
          if ($Web) {
            Open-WebBrowserUrl $url
          } else {
            $browser = Find-AppBrowser
            Start-Process -FilePath $browser -ArgumentList @(
              "--app=$url",
              "--new-window",
              "--user-data-dir=`"$profileDir`"",
              "--no-first-run",
              "--no-default-browser-check"
            ) | Out-Null
          }
          exit 0
        }
      }
    }
  } catch {
    # Stale server info — start a fresh loopback server below
  }
}

if ($openToken -and $resolvedOpenFile) {
  $pendingFiles[$openToken] = @{
    Name  = $resolvedOpenName
    Bytes = [System.IO.File]::ReadAllBytes($resolvedOpenFile)
  }
}

# Start a fresh loopback HTTP server for this Windows user session (always try PreferredPort first so localStorage persists!)
$listener = Start-LoopbackListener $PreferredPort
$port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
$appUrl = "http://127.0.0.1:$port/$openQuery"

# Record this user's active loopback server so subsequent launches and Explorer double-clicks share the same origin
$ownsServerInfo = $false
try {
  @{
    pid       = $PID
    port      = $port
    mode      = $(if ($Web) { 'web' } else { 'app' })
    dist      = $distFull
    startedAt = (Get-Date).ToString('o')
  } |
    ConvertTo-Json -Compress |
    Set-Content -LiteralPath $serverInfoPath -Encoding UTF8
  $ownsServerInfo = $true
} catch {}

$defaultWebProcName = if ($Web) { Get-DefaultBrowserProcessName } else { $null }
$browserProc = $null
if (-not $ServerOnly) {
  if ($Web) {
    Open-WebBrowserUrl $appUrl
  } else {
    $browser = Find-AppBrowser
    $browserProc = Start-Process -FilePath $browser -PassThru -ArgumentList @(
      "--app=$appUrl",
      "--new-window",
      "--user-data-dir=`"$profileDir`"",
      "--no-first-run",
      "--no-default-browser-check"
    )
  }
}

function Has-ActiveFree2dCadBrowser([string]$profDir) {
  try {
    $procs = Get-CimInstance Win32_Process -Filter "Name = 'msedge.exe' OR Name = 'chrome.exe'" -ErrorAction SilentlyContinue
    foreach ($p in $procs) {
      if ($p.CommandLine -and $p.CommandLine.IndexOf($profDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
        return $true
      }
    }
  } catch {}
  return $false
}

$lastActivity = Get-Date
$graceUntil = (Get-Date).AddSeconds(15)

try {
  while ($true) {
    if ($listener.Pending()) {
      $client = $listener.AcceptTcpClient()
      Handle-SingleHttpClient $client $distFull $pendingFiles $port $openTokensDir
      $lastActivity = Get-Date
      continue
    }

    Start-Sleep -Milliseconds 75

    if (-not $ServerOnly -and (Get-Date) -gt $graceUntil) {
      $idleSec = ((Get-Date) - $lastActivity).TotalSeconds
      if ($idleSec -ge $IdleTimeoutSeconds) {
        $stillOpen = if ($Web) { Has-ActiveWebBrowser $defaultWebProcName } else { Has-ActiveFree2dCadBrowser $profileDir }
        if (-not $stillOpen) {
          break
        }
        $lastActivity = Get-Date
      }
    }
  }
} finally {
  try { $listener.Stop() } catch {}
  if ($ownsServerInfo) {
    try {
      $cur = Get-Content -LiteralPath $serverInfoPath -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
      if ($cur -and [int]$cur.pid -eq $PID) {
        Remove-Item -LiteralPath $serverInfoPath -Force -ErrorAction SilentlyContinue
      }
    } catch {}
  }
}
