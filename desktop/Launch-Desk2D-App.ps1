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
$script:UpdateCheckCache = @{ Ok = $false; BodyBytes = $null; CachedAt = [DateTime]::MinValue }
$script:UpdateCheckAsync = @{ Ps = $null; Handle = $null; SharedReq = $null; StartedAt = [DateTime]::MinValue }
$script:UpdateCheckRetiring = New-Object System.Collections.ArrayList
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

function Read-HttpRequest(
  [System.Net.Sockets.NetworkStream]$stream,
  [int]$maxHeaderBytes = 16384,
  [int]$maxBodyBytes = 16384,
  [int]$totalDeadlineMs = 3000
) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $ms = New-Object System.IO.MemoryStream
  $buf = New-Object byte[] 4096
  $headerEnd = -1
  while ($ms.Length -lt $maxHeaderBytes) {
    $remaining = $totalDeadlineMs - [int]$sw.ElapsedMilliseconds
    if ($remaining -le 0) { return $null }
    $stream.ReadTimeout = [Math]::Max(50, $remaining)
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
    $remaining = $totalDeadlineMs - [int]$sw.ElapsedMilliseconds
    if ($remaining -le 0) { return $null }
    $stream.ReadTimeout = [Math]::Max(50, $remaining)
    $need = [Math]::Min($buf.Length, $contentLen - [int]$bodyStream.Length)
    $read = $stream.Read($buf, 0, $need)
    if ($read -le 0) { break }
    $bodyStream.Write($buf, 0, $read)
  }
  if ($bodyStream.Length -lt $contentLen) { return $null }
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

$script:AllowedOpenFileExts = @('.f2d', '.dwt', '.dxf', '.dwg', '.pdf', '.svg', '.json')
$script:MaxOpenFileBytes = 64 * 1024 * 1024 # 64 MiB
$script:OpenTokenTtlSeconds = 120
$script:CurrentSessionId = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
$script:ServerInstanceToken = ''

function New-CryptoHexToken([int]$byteLen = 16) {
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $bytes = New-Object byte[] $byteLen
    $rng.GetBytes($bytes)
    return [System.BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
  } finally {
    $rng.Dispose()
  }
}

function Get-DeterministicUserPort([bool]$isWeb) {
  try {
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    if (-not $sid) { $sid = "$env:USERDOMAIN\$env:USERNAME" }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
      $hash = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes("desk2d-rds-port-v1:$sid"))
      $val = ([uint32]$hash[0] -shl 8) -bor [uint32]$hash[1]
      $slot = [int]($val % 2400)
      return 42800 + ($slot * 2) + $(if ($isWeb) { 0 } else { 1 })
    } finally {
      $sha.Dispose()
    }
  } catch {
    return 0
  }
}

function Get-HmacSha256Hex([string]$secretHex, [string]$message) {
  $keyBytes = [System.Text.Encoding]::UTF8.GetBytes($secretHex)
  $msgBytes = [System.Text.Encoding]::UTF8.GetBytes($message)
  $hmac = New-Object System.Security.Cryptography.HMACSHA256 -ArgumentList @(,$keyBytes)
  try {
    $hash = $hmac.ComputeHash($msgBytes)
    return [System.BitConverter]::ToString($hash).Replace('-', '').ToLowerInvariant()
  } finally {
    $hmac.Dispose()
  }
}

function Initialize-LoopbackTcpHelper {
  if ('Desk2DLoopback.TcpOwner' -as [type]) { return $true }
  Add-Type -Namespace Desk2DLoopback -Name TcpOwner -MemberDefinition @'
    [System.Runtime.InteropServices.DllImport("iphlpapi.dll", SetLastError = true)]
    private static extern uint GetExtendedTcpTable(
      System.IntPtr pTcpTable,
      ref int pdwSize,
      bool bOrder,
      int ulAf,
      int tableClass,
      uint reserved
    );

    private static System.IntPtr QueryTable(int tableClass, out int actualSize) {
      const int AF_INET = 2;
      const uint ERROR_INSUFFICIENT_BUFFER = 122;
      int size = 0;
      GetExtendedTcpTable(System.IntPtr.Zero, ref size, false, AF_INET, tableClass, 0);
      if (size < 4) { actualSize = 0; return System.IntPtr.Zero; }
      for (int attempt = 0; attempt < 4; attempt++) {
        int allocSize = size + 8192;
        System.IntPtr buf = System.Runtime.InteropServices.Marshal.AllocHGlobal(allocSize);
        int cap = allocSize;
        uint rc = GetExtendedTcpTable(buf, ref cap, false, AF_INET, tableClass, 0);
        if (rc == 0) {
          actualSize = cap;
          return buf;
        }
        System.Runtime.InteropServices.Marshal.FreeHGlobal(buf);
        if (rc != ERROR_INSUFFICIENT_BUFFER || cap <= size) {
          actualSize = 0;
          return System.IntPtr.Zero;
        }
        size = cap;
      }
      actualSize = 0;
      return System.IntPtr.Zero;
    }

    public static int FindLoopbackClientPid(int clientAddrNet, int clientPort, int serverAddrNet, int serverPort) {
      const int TCP_TABLE_OWNER_PID_CONNECTIONS = 4;
      int bufSize;
      System.IntPtr buf = QueryTable(TCP_TABLE_OWNER_PID_CONNECTIONS, out bufSize);
      if (buf == System.IntPtr.Zero) return -1;
      try {
        if (bufSize < 4) return -1;
        int count = System.Runtime.InteropServices.Marshal.ReadInt32(buf);
        if (count < 0 || (long)4 + (long)count * 24L > (long)bufSize) return -1;
        System.IntPtr row = System.IntPtr.Add(buf, 4);
        for (int i = 0; i < count; i++) {
          int localAddr = System.Runtime.InteropServices.Marshal.ReadInt32(row, 4);
          int localPortNet = System.Runtime.InteropServices.Marshal.ReadInt32(row, 8);
          int remoteAddr = System.Runtime.InteropServices.Marshal.ReadInt32(row, 12);
          int remotePortNet = System.Runtime.InteropServices.Marshal.ReadInt32(row, 16);
          int pid = System.Runtime.InteropServices.Marshal.ReadInt32(row, 20);
          int lPort = ((localPortNet & 0xFF) << 8) | ((localPortNet >> 8) & 0xFF);
          int rPort = ((remotePortNet & 0xFF) << 8) | ((remotePortNet >> 8) & 0xFF);
          if (localAddr == clientAddrNet && remoteAddr == serverAddrNet && lPort == clientPort && rPort == serverPort) {
            return pid;
          }
          row = System.IntPtr.Add(row, 24);
        }
      } finally {
        System.Runtime.InteropServices.Marshal.FreeHGlobal(buf);
      }
      return -1;
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandleW(
      Microsoft.Win32.SafeHandles.SafeFileHandle hFile,
      System.Text.StringBuilder lpszFilePath,
      uint cchFilePath,
      uint dwFlags
    );

    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    private static extern uint GetDriveTypeW(string lpRootPathName);

    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
    private static extern bool MoveFileExW(string lpExistingFileName, string lpNewFileName, uint dwFlags);

    public static bool AtomicReplaceFile(string sourceTmpPath, string destPath) {
      const uint MOVEFILE_REPLACE_EXISTING = 0x1;
      const uint MOVEFILE_WRITE_THROUGH = 0x8;
      return MoveFileExW(sourceTmpPath, destPath, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
    }

    public static string GetFinalHandlePath(Microsoft.Win32.SafeHandles.SafeFileHandle handle) {
      if (handle == null || handle.IsInvalid) return null;
      uint needed = GetFinalPathNameByHandleW(handle, null, 0, 0);
      if (needed == 0 || needed > 32768) return null;
      System.Text.StringBuilder sb = new System.Text.StringBuilder((int)needed + 1);
      uint written = GetFinalPathNameByHandleW(handle, sb, (uint)sb.Capacity, 0);
      if (written == 0 || written >= sb.Capacity) return null;
      return sb.ToString();
    }

    public static bool IsLocalDrivePath(string normalizedDosPath) {
      if (string.IsNullOrEmpty(normalizedDosPath) || normalizedDosPath.Length < 3) return false;
      if (normalizedDosPath[1] != ':' || (normalizedDosPath[2] != '\\' && normalizedDosPath[2] != '/')) return false;
      string root = normalizedDosPath.Substring(0, 2) + "\\";
      uint dtype = GetDriveTypeW(root);
      // 2=DRIVE_REMOVABLE, 3=DRIVE_FIXED, 5=DRIVE_CDROM, 6=DRIVE_RAMDISK (rejects 0=UNKNOWN, 1=NO_ROOT_DIR, 4=DRIVE_REMOTE)
      return dtype == 2 || dtype == 3 || dtype == 5 || dtype == 6;
    }

    public static int FindLoopbackListenerPid(int serverPort) {
      const int TCP_TABLE_OWNER_PID_LISTENER = 3;
      const int LOOPBACK_NET = 0x0100007F;
      int bufSize;
      System.IntPtr buf = QueryTable(TCP_TABLE_OWNER_PID_LISTENER, out bufSize);
      if (buf == System.IntPtr.Zero) return -1;
      try {
        if (bufSize < 4) return -1;
        int count = System.Runtime.InteropServices.Marshal.ReadInt32(buf);
        if (count < 0 || (long)4 + (long)count * 24L > (long)bufSize) return -1;
        System.IntPtr row = System.IntPtr.Add(buf, 4);
        for (int i = 0; i < count; i++) {
          int localAddr = System.Runtime.InteropServices.Marshal.ReadInt32(row, 4);
          int localPortNet = System.Runtime.InteropServices.Marshal.ReadInt32(row, 8);
          int pid = System.Runtime.InteropServices.Marshal.ReadInt32(row, 20);
          int lPort = ((localPortNet & 0xFF) << 8) | ((localPortNet >> 8) & 0xFF);
          if ((localAddr == LOOPBACK_NET || localAddr == 0) && lPort == serverPort) {
            return pid;
          }
          row = System.IntPtr.Add(row, 24);
        }
      } finally {
        System.Runtime.InteropServices.Marshal.FreeHGlobal(buf);
      }
      return -1;
    }

    public static System.Threading.Timer StartWebRequestAbortTimer(System.Net.WebRequest req, int timeoutMs) {
      return new System.Threading.Timer(delegate (object state) {
        try {
          var r = state as System.Net.WebRequest;
          if (r != null) r.Abort();
        } catch {}
      }, req, timeoutMs, System.Threading.Timeout.Infinite);
    }
'@ -ErrorAction Stop
  return $true
}

function Test-LoopbackPeerSameSession([System.Net.Sockets.TcpClient]$client, [int]$boundPort) {
  # Strictly FAIL CLOSED: any lookup failure, buffer error, blocked Add-Type, or cross-session PID returns $false
  try {
    $remoteEp = $client.Client.RemoteEndPoint -as [System.Net.IPEndPoint]
    $localEp = $client.Client.LocalEndPoint -as [System.Net.IPEndPoint]
    if (-not $remoteEp -or -not $localEp) { return $false }
    if ($remoteEp.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) { return $false }
    if (-not [System.Net.IPAddress]::IsLoopback($remoteEp.Address)) { return $false }
    if (-not (Initialize-LoopbackTcpHelper)) { return $false }

    $clientAddrNet = [System.BitConverter]::ToInt32($remoteEp.Address.GetAddressBytes(), 0)
    $serverAddrNet = [System.BitConverter]::ToInt32($localEp.Address.GetAddressBytes(), 0)
    $clientPid = [Desk2DLoopback.TcpOwner]::FindLoopbackClientPid($clientAddrNet, $remoteEp.Port, $serverAddrNet, $boundPort)
    if ($clientPid -le 0) {
      return $false
    }
    if ($clientPid -eq $PID) {
      return $true
    }
    $peerProc = $null
    try {
      $peerProc = [System.Diagnostics.Process]::GetProcessById($clientPid)
      return ($peerProc.SessionId -eq $script:CurrentSessionId)
    } finally {
      if ($peerProc) { $peerProc.Dispose() }
    }
  } catch {
    return $false
  }
}

function Test-AllowedLoopbackHost([hashtable]$headers, [int]$boundPort) {
  $hostHdr = if ($headers.ContainsKey('host')) { $headers['host'].Trim().ToLowerInvariant() } else { '' }
  return ($hostHdr -eq "127.0.0.1:$boundPort" -or $hostHdr -eq "localhost:$boundPort")
}

function Test-AllowedLoopbackPost([hashtable]$headers, [int]$boundPort) {
  if (-not (Test-AllowedLoopbackHost $headers $boundPort)) { return $false }
  if (-not $headers.ContainsKey('x-free2dcad-action') -or $headers['x-free2dcad-action'].Trim() -ne '1') { return $false }
  # Require explicit same-origin Origin header (blocks cross-origin and headerless local script mutations)
  if (-not $headers.ContainsKey('origin')) { return $false }
  $orig = $headers['origin'].Trim().ToLowerInvariant()
  if ($orig -ne "http://127.0.0.1:$boundPort" -and $orig -ne "http://localhost:$boundPort") {
    return $false
  }
  if ($headers.ContainsKey('sec-fetch-site')) {
    $sfs = $headers['sec-fetch-site'].Trim().ToLowerInvariant()
    if ($sfs -ne 'same-origin' -and $sfs -ne 'none') {
      return $false
    }
  }
  return $true
}

function Test-NoReparsePointInPath([string]$fullPath) {
  try {
    $cur = $fullPath.TrimEnd('\', '/')
    $root = [System.IO.Path]::GetPathRoot($cur)
    if (-not $root) { return $false }
    $rootNorm = $root.TrimEnd('\', '/')
    while ($cur -and (-not $cur.Equals($rootNorm, [System.StringComparison]::OrdinalIgnoreCase))) {
      $attrs = [System.IO.File]::GetAttributes($cur)
      if (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
        return $false
      }
      $parent = [System.IO.Path]::GetDirectoryName($cur)
      if (-not $parent -or $parent.Equals($cur, [System.StringComparison]::OrdinalIgnoreCase)) { break }
      $cur = $parent.TrimEnd('\', '/')
    }
    return $true
  } catch {
    return $false
  }
}

function Write-AtomicUtf8File([string]$targetPath, [string]$content) {
  $dir = [System.IO.Path]::GetDirectoryName($targetPath)
  if ($dir -and -not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
  }
  $tmpPath = "$targetPath.$PID.$(New-CryptoHexToken 4).tmp"
  try {
    [System.IO.File]::WriteAllText($tmpPath, $content, (New-Object System.Text.UTF8Encoding($false)))
    if (-not (Initialize-LoopbackTcpHelper) -or -not [Desk2DLoopback.TcpOwner]::AtomicReplaceFile($tmpPath, $targetPath)) {
      throw "AtomicReplaceFile failed for $targetPath"
    }
  } catch {
    Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
    throw
  }
}

function Write-AtomicBinaryFile([string]$targetPath, [byte[]]$bytes) {
  $dir = [System.IO.Path]::GetDirectoryName($targetPath)
  if ($dir -and -not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
  }
  $tmpPath = "$targetPath.$PID.$(New-CryptoHexToken 4).tmp"
  try {
    [System.IO.File]::WriteAllBytes($tmpPath, $bytes)
    if (-not (Initialize-LoopbackTcpHelper) -or -not [Desk2DLoopback.TcpOwner]::AtomicReplaceFile($tmpPath, $targetPath)) {
      throw "AtomicReplaceFile failed for $targetPath"
    }
  } catch {
    Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
    throw
  }
}

$script:LauncherModeTag = if ($Web) { 'web' } else { 'app' }
$script:HandoffGraceUntil = [DateTime]::MinValue

function Clear-ExpiredPendingFiles([hashtable]$pending) {
  if (-not $pending -or $pending.Count -eq 0) { return }
  $now = Get-Date
  foreach ($k in @($pending.Keys)) {
    $entry = $pending[$k]
    if (-not $entry -or -not $entry.CreatedAt -or ((($now - $entry.CreatedAt).TotalSeconds) -gt $script:OpenTokenTtlSeconds)) {
      $pending.Remove($k)
    }
  }
}

function Test-HasActiveStagedTokens([string]$dir, [string]$modePrefix) {
  if (-not $dir -or -not (Test-Path -LiteralPath $dir -PathType Container)) { return $false }
  try {
    $now = Get-Date
    foreach ($f in (Get-ChildItem -LiteralPath $dir -Filter "$modePrefix-*.json" -File -ErrorAction SilentlyContinue)) {
      if ((($now - $f.LastWriteTime).TotalSeconds) -le $script:OpenTokenTtlSeconds) {
        return $true
      }
    }
  } catch {}
  return $false
}

function Clear-ExpiredOpenTokenFiles([string]$dir, [bool]$removeAll = $false, [string]$modePrefix = '') {
  if (-not $dir -or -not (Test-Path -LiteralPath $dir -PathType Container)) { return }
  try {
    $now = Get-Date
    foreach ($f in (Get-ChildItem -LiteralPath $dir -File -ErrorAction SilentlyContinue)) {
      $ageSec = ($now - $f.LastWriteTime).TotalSeconds
      $matchesPrefix = (-not $modePrefix) -or $f.Name.StartsWith("$modePrefix-", [System.StringComparison]::OrdinalIgnoreCase)
      if (($removeAll -and $matchesPrefix) -or $ageSec -gt $script:OpenTokenTtlSeconds) {
        Remove-Item -LiteralPath $f.FullName -Force -ErrorAction SilentlyContinue
      }
    }
  } catch {}
}

function Read-AllowedOpenFileBytes([string]$rawPath) {
  if (-not $rawPath) { return @{ Ok = $false; Status = 404; Reason = 'Not Found'; Bytes = $null; Name = '' } }
  # Reject UNC network paths and Win32 device namespace prefixes immediately
  if ($rawPath.StartsWith('\\') -or $rawPath.StartsWith('//')) {
    return @{ Ok = $false; Status = 403; Reason = 'UNC network paths are not permitted'; Bytes = $null; Name = '' }
  }
  try {
    $expectedFull = [System.IO.Path]::GetFullPath($rawPath)
  } catch {
    return @{ Ok = $false; Status = 403; Reason = 'Invalid file path'; Bytes = $null; Name = '' }
  }
  if ($expectedFull.StartsWith('\\')) {
    return @{ Ok = $false; Status = 403; Reason = 'UNC network paths are not permitted'; Bytes = $null; Name = '' }
  }
  if (-not [System.IO.File]::Exists($expectedFull)) {
    return @{ Ok = $false; Status = 404; Reason = 'Not Found'; Bytes = $null; Name = '' }
  }
  # Reject reparse points on the target file AND every ancestor directory (blocks junction/symlink traversal)
  if (-not (Test-NoReparsePointInPath $expectedFull)) {
    return @{ Ok = $false; Status = 403; Reason = 'Symlinks and reparse points are not permitted'; Bytes = $null; Name = '' }
  }
  $ext = [System.IO.Path]::GetExtension($expectedFull).ToLowerInvariant()
  if ($script:AllowedOpenFileExts -notcontains $ext) {
    return @{ Ok = $false; Status = 403; Reason = "Unsupported file type: $ext"; Bytes = $null; Name = '' }
  }
  # Single-handle open + kernel handle-target verification + bounded streaming read (zero TOCTOU)
  $fs = $null
  $ms = $null
  try {
    if (-not (Initialize-LoopbackTcpHelper)) {
      return @{ Ok = $false; Status = 403; Reason = 'Unable to verify local file handle'; Bytes = $null; Name = '' }
    }
    $fs = New-Object System.IO.FileStream($expectedFull, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
    # Verify the opened kernel handle itself resolves to the exact local-volume path (eliminates check-then-open swap)
    $rawFinal = [Desk2DLoopback.TcpOwner]::GetFinalHandlePath($fs.SafeFileHandle)
    if (-not $rawFinal) {
      return @{ Ok = $false; Status = 403; Reason = 'Unable to resolve opened file handle'; Bytes = $null; Name = '' }
    }
    if ($rawFinal.StartsWith('\\?\UNC\', [System.StringComparison]::OrdinalIgnoreCase)) {
      return @{ Ok = $false; Status = 403; Reason = 'UNC network paths are not permitted'; Bytes = $null; Name = '' }
    }
    $finalDos = if ($rawFinal.StartsWith('\\?\')) { $rawFinal.Substring(4) } else { $rawFinal }
    if (-not [Desk2DLoopback.TcpOwner]::IsLocalDrivePath($finalDos)) {
      return @{ Ok = $false; Status = 403; Reason = 'Only local volume files are permitted'; Bytes = $null; Name = '' }
    }
    if (-not $finalDos.Equals($expectedFull, [System.StringComparison]::OrdinalIgnoreCase)) {
      return @{ Ok = $false; Status = 403; Reason = 'Opened file handle diverged from validated path'; Bytes = $null; Name = '' }
    }
    $finalExt = [System.IO.Path]::GetExtension($finalDos).ToLowerInvariant()
    if ($script:AllowedOpenFileExts -notcontains $finalExt) {
      return @{ Ok = $false; Status = 403; Reason = "Unsupported file type: $finalExt"; Bytes = $null; Name = '' }
    }
    if ($fs.Length -gt $script:MaxOpenFileBytes) {
      return @{ Ok = $false; Status = 413; Reason = 'File exceeds 64 MiB limit'; Bytes = $null; Name = '' }
    }
    $ms = New-Object System.IO.MemoryStream
    $buf = New-Object byte[] 65536
    $total = 0L
    while ($true) {
      $read = $fs.Read($buf, 0, $buf.Length)
      if ($read -le 0) { break }
      $total += $read
      if ($total -gt $script:MaxOpenFileBytes) {
        return @{ Ok = $false; Status = 413; Reason = 'File exceeds 64 MiB limit'; Bytes = $null; Name = '' }
      }
      $ms.Write($buf, 0, $read)
    }
    return @{
      Ok     = $true
      Status = 200
      Reason = 'OK'
      Bytes  = $ms.ToArray()
      Name   = [System.IO.Path]::GetFileName($finalDos)
    }
  } catch {
    return @{ Ok = $false; Status = 403; Reason = 'Unable to open file safely'; Bytes = $null; Name = '' }
  } finally {
    if ($ms) { $ms.Dispose() }
    if ($fs) { $fs.Dispose() }
  }
}

function Handle-SingleHttpClient(
  [System.Net.Sockets.TcpClient]$client,
  [string]$rootFullPath,
  [hashtable]$pendingFiles,
  [int]$boundPort = 0,
  [string]$openTokensDir = ''
) {
  try {
    # Enforce same-RDS-session TCP ownership IMMEDIATELY on accept BEFORE reading any HTTP bytes
    # (prevents another Windows session on the same RDS host from stalling the serial listener)
    if ($boundPort -gt 0 -and -not (Test-LoopbackPeerSameSession $client $boundPort)) {
      return
    }
    $client.ReceiveTimeout = 3000
    $client.SendTimeout = 10000
    $stream = $client.GetStream()
    $req = Read-HttpRequest $stream 16384 16384 3000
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

    # Local Windows file-association status & configuration API (same-RDS-session + loopback + CSRF-guarded)
    if ($urlPath -eq '/__file-associations') {
      if ($boundPort -gt 0 -and -not (Test-LoopbackPeerSameSession $client $boundPort)) {
        Send-HttpResponse $stream 403 'Forbidden' 'application/json; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('{"error":"Forbidden session"}')) @{ 'Cache-Control' = 'no-store' }
        return
      }
      if (-not $script:FileAssocHelperAvailable) {
        $unavail = [System.Text.Encoding]::UTF8.GetBytes('{"supported":false,"updateCheckSupported":true,"reason":"File association helper not installed"}')
        Send-HttpResponse $stream 200 'OK' 'application/json; charset=utf-8' $(if ($method -eq 'HEAD') { [byte[]]@() } else { $unavail }) @{ 'Cache-Control' = 'no-store' }
        return
      }
      if ($method -eq 'GET' -or $method -eq 'HEAD') {
        if ($boundPort -gt 0 -and -not (Test-AllowedLoopbackHost $headers $boundPort)) {
          Send-HttpResponse $stream 403 'Forbidden' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Forbidden Host'))
          return
        }
        $st = Get-Free2dCadFileAssociationStatus $script:LauncherScriptPath
        # Never expose absolute server launcher path in HTTP JSON responses
        if ($st -is [System.Collections.IDictionary]) {
          if ($st.Contains('launcherPath')) { $st.Remove('launcherPath') }
          $st['updateCheckSupported'] = $true
        } elseif ($st) {
          if ($st.PSObject.Properties.Name -contains 'launcherPath') {
            $st.PSObject.Properties.Remove('launcherPath')
          }
          $st | Add-Member -NotePropertyName 'updateCheckSupported' -NotePropertyValue $true -Force
        }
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
          if ($res -is [System.Collections.IDictionary] -and $res.Contains('launcherPath')) {
            $res.Remove('launcherPath')
          } elseif ($res -and ($res.PSObject.Properties.Name -contains 'launcherPath')) {
            $res.PSObject.Properties.Remove('launcherPath')
          }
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
      if ($boundPort -gt 0 -and (-not (Test-LoopbackPeerSameSession $client $boundPort) -or -not (Test-AllowedLoopbackPost $headers $boundPort))) {
        Send-HttpResponse $stream 403 'Forbidden' 'application/json; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('{"error":"Forbidden"}')) @{ 'Cache-Control' = 'no-store' }
        return
      }
      $opened = if ($script:FileAssocHelperAvailable) { Open-Free2dCadWindowsDefaultApps } else { $false }
      $okBytes = [System.Text.Encoding]::UTF8.GetBytes((@{ opened = [bool]$opened } | ConvertTo-Json -Compress))
      Send-HttpResponse $stream 200 'OK' 'application/json; charset=utf-8' $okBytes @{ 'Cache-Control' = 'no-store' }
      return
    }

    # Read-only Portable ZIP update manifest proxy (non-blocking background fetch + 60s cache + CSRF/Sec-Fetch-Site guard)
    if ($urlPath -eq '/__check-update') {
      if ($method -ne 'GET' -and $method -ne 'HEAD') {
        Send-HttpResponse $stream 405 'Method Not Allowed' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Method Not Allowed'))
        return
      }
      $actionHdr = if ($headers.ContainsKey('x-free2dcad-action')) { $headers['x-free2dcad-action'].Trim() } else { '' }
      $fetchSite = if ($headers.ContainsKey('sec-fetch-site')) { $headers['sec-fetch-site'].Trim().ToLowerInvariant() } else { '' }
      $fetchSiteOk = ($fetchSite -eq '' -or $fetchSite -eq 'same-origin' -or $fetchSite -eq 'none')
      if (
        $actionHdr -ne '1' -or
        -not $fetchSiteOk -or
        ($boundPort -gt 0 -and (-not (Test-LoopbackPeerSameSession $client $boundPort) -or -not (Test-AllowedLoopbackHost $headers $boundPort)))
      ) {
        Send-HttpResponse $stream 403 'Forbidden' 'application/json; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('{"error":"Forbidden"}')) @{ 'Cache-Control' = 'no-store' }
        return
      }
      if ($method -eq 'HEAD') {
        Send-HttpResponse $stream 200 'OK' 'application/json; charset=utf-8' ([byte[]]@()) @{ 'Cache-Control' = 'no-store' }
        return
      }

      # 0. Reap any previously aborted background PowerShell instances once they finish unwinding (never blocks!)
      if ($script:UpdateCheckRetiring.Count -gt 0) {
        for ($ri = $script:UpdateCheckRetiring.Count - 1; $ri -ge 0; $ri--) {
          $ret = $script:UpdateCheckRetiring[$ri]
          if ($null -eq $ret -or $null -eq $ret.Handle -or $ret.Handle.IsCompleted) {
            try { if ($ret -and $ret.Ps) { $ret.Ps.Dispose() } } catch {}
            $script:UpdateCheckRetiring.RemoveAt($ri)
          }
        }
      }

      # 1. Harvest any finished (or timed-out) background manifest fetch without ever blocking the accept loop
      if ($null -ne $script:UpdateCheckAsync.Ps -and $null -ne $script:UpdateCheckAsync.Handle) {
        $jobElapsed = ((Get-Date) - $script:UpdateCheckAsync.StartedAt).TotalSeconds
        if ($script:UpdateCheckAsync.Handle.IsCompleted) {
          try {
            $res = $script:UpdateCheckAsync.Ps.EndInvoke($script:UpdateCheckAsync.Handle)
            $firstRes = if ($res -and $res.Count -gt 0) { $res[0] } else { $null }
            if ($firstRes -and $firstRes.Ok -and $firstRes.JsonText) {
              $script:UpdateCheckCache = @{
                Ok        = $true
                BodyBytes = [System.Text.Encoding]::UTF8.GetBytes([string]$firstRes.JsonText)
                CachedAt  = Get-Date
              }
            } else {
              $script:UpdateCheckCache = @{ Ok = $false; BodyBytes = $null; CachedAt = Get-Date }
            }
          } catch {
            $script:UpdateCheckCache = @{ Ok = $false; BodyBytes = $null; CachedAt = Get-Date }
          } finally {
            try { $script:UpdateCheckAsync.Ps.Dispose() } catch {}
            $script:UpdateCheckAsync = @{ Ps = $null; Handle = $null; SharedReq = $null; StartedAt = [DateTime]::MinValue }
          }
        } elseif ($jobElapsed -ge 6.5) {
          # Abort the underlying HTTP request and initiate async BeginStop — NEVER call synchronous Stop()/Dispose() here!
          try {
            $reqObj = if ($script:UpdateCheckAsync.SharedReq) { $script:UpdateCheckAsync.SharedReq['Req'] } else { $null }
            if ($null -ne $reqObj) { $reqObj.Abort() }
          } catch {}
          try { [void]$script:UpdateCheckAsync.Ps.BeginStop($null, $null) } catch {}
          [void]$script:UpdateCheckRetiring.Add(@{ Ps = $script:UpdateCheckAsync.Ps; Handle = $script:UpdateCheckAsync.Handle })
          $script:UpdateCheckCache = @{ Ok = $false; BodyBytes = $null; CachedAt = Get-Date }
          $script:UpdateCheckAsync = @{ Ps = $null; Handle = $null; SharedReq = $null; StartedAt = [DateTime]::MinValue }
        }
      }

      # 2. Serve fresh cached manifest (60s TTL for valid manifest, 5s cooldown for offline/error)
      $cacheAge = ((Get-Date) - $script:UpdateCheckCache.CachedAt).TotalSeconds
      if ($script:UpdateCheckCache.Ok -and $null -ne $script:UpdateCheckCache.BodyBytes -and $cacheAge -lt 60) {
        Send-HttpResponse $stream 200 'OK' 'application/json; charset=utf-8' $script:UpdateCheckCache.BodyBytes @{ 'Cache-Control' = 'no-store' }
        return
      }
      if (-not $script:UpdateCheckCache.Ok -and $script:UpdateCheckCache.CachedAt -gt [DateTime]::MinValue -and $cacheAge -lt 5) {
        $errBytes = [System.Text.Encoding]::UTF8.GetBytes('{"ok":false,"offline":true}')
        Send-HttpResponse $stream 502 'Bad Gateway' 'application/json; charset=utf-8' $errBytes @{ 'Cache-Control' = 'no-store' }
        return
      }

      # 3. Start an async background fetch if none is active, then return 202 Pending without stalling the server
      if ($null -eq $script:UpdateCheckAsync.Ps) {
        $sharedReq = [hashtable]::Synchronized(@{ Req = $null })
        $bgPs = [powershell]::Create()
        [void]$bgPs.AddScript({
          param($SharedReqSlot)
          $abortTimer = $null
          try {
            $proto = [System.Net.ServicePointManager]::SecurityProtocol
            [System.Net.ServicePointManager]::SecurityProtocol = $proto -bor [System.Net.SecurityProtocolType]::Tls12
            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            $deadlineMs = 5000
            $webReq = [System.Net.HttpWebRequest]::Create('https://desk2d.com/version.json')
            $webReq.Method = 'GET'
            $webReq.Timeout = $deadlineMs
            $webReq.ReadWriteTimeout = $deadlineMs
            $webReq.AllowAutoRedirect = $false
            $webReq.CookieContainer = $null
            $webReq.Accept = 'application/json'
            $webReq.UserAgent = 'Desk2D-Portable-Updater'
            $SharedReqSlot['Req'] = $webReq
            # Enforce hard 5s total wall-clock deadline via a compiled C# .NET ThreadPool timer
            # (never a PowerShell ScriptBlock delegate, which lacks a Runspace on ThreadPool threads!).
            if ('Desk2DLoopback.TcpOwner' -as [type]) {
              $abortTimer = [Desk2DLoopback.TcpOwner]::StartWebRequestAbortTimer($webReq, $deadlineMs)
            }
            $webResp = $webReq.GetResponse()
            try {
              if ([int]$webResp.StatusCode -ne 200) {
                return @{ Ok = $false; JsonText = '' }
              }
              $maxBytes = 131072
              $respStream = $webResp.GetResponseStream()
              $ms = New-Object System.IO.MemoryStream
              try {
                $buf = New-Object byte[] 4096
                while ($true) {
                  if ($sw.ElapsedMilliseconds -gt $deadlineMs) {
                    throw 'Update manifest fetch exceeded total deadline.'
                  }
                  $n = $respStream.Read($buf, 0, $buf.Length)
                  if ($n -le 0) { break }
                  if (($ms.Length + $n) -gt $maxBytes) {
                    throw 'Update manifest exceeds maximum allowed size.'
                  }
                  $ms.Write($buf, 0, $n)
                }
                $jsonText = [System.Text.Encoding]::UTF8.GetString($ms.ToArray())
                $null = $jsonText | ConvertFrom-Json
                return @{ Ok = $true; JsonText = $jsonText }
              } finally {
                if ($ms) { $ms.Dispose() }
                if ($respStream) { $respStream.Dispose() }
              }
            } finally {
              $webResp.Close()
            }
          } catch {
            return @{ Ok = $false; JsonText = '' }
          } finally {
            if ($abortTimer) { try { $abortTimer.Dispose() } catch {} }
            $SharedReqSlot['Req'] = $null
          }
        }).AddArgument($sharedReq)
        $script:UpdateCheckAsync = @{
          Ps        = $bgPs
          Handle    = $bgPs.BeginInvoke()
          SharedReq = $sharedReq
          StartedAt = Get-Date
        }
      }

      $pendingBytes = [System.Text.Encoding]::UTF8.GetBytes('{"pending":true}')
      Send-HttpResponse $stream 202 'Accepted' 'application/json; charset=utf-8' $pendingBytes @{ 'Cache-Control' = 'no-store' }
      return
    }

    if ($method -ne 'GET' -and $method -ne 'HEAD') {
      Send-HttpResponse $stream 405 'Method Not Allowed' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Method Not Allowed'))
      return
    }

    # Health check endpoint (HMAC-SHA256 challenge-response keeps ServerInstanceToken off the wire)
    if ($urlPath -eq '/__health') {
      $challenge = if ($headers.ContainsKey('x-desk2d-challenge')) { $headers['x-desk2d-challenge'].Trim() } else { '' }
      if ($script:ServerInstanceToken -ne '' -and ($challenge -match '^[0-9a-f]{16,64}$')) {
        $proof = Get-HmacSha256Hex $script:ServerInstanceToken $challenge
        # Extend handoff grace window so idle shutdown cannot tear down the listener before the new browser window claims its token
        $script:HandoffGraceUntil = (Get-Date).AddSeconds(30)
        $okPayload = "{`"status`":`"ok`",`"app`":`"Desk2D`",`"challengeProof`":`"$proof`"}"
      } else {
        $okPayload = '{"status":"ok","app":"Desk2D"}'
      }
      $okBody = [System.Text.Encoding]::UTF8.GetBytes($okPayload)
      Send-HttpResponse $stream 200 'OK' 'application/json; charset=utf-8' $(if ($method -eq 'HEAD') { [byte[]]@() } else { $okBody }) @{ 'Cache-Control' = 'no-store' }
      return
    }

    # One-time file-association delivery endpoint (GET-only, same-session, single-handle read, uniform TTL, cleared on read)
    if ($urlPath -eq '/__open_file') {
      if ($method -ne 'GET') {
        Send-HttpResponse $stream 405 'Method Not Allowed' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Method Not Allowed')) @{ 'Cache-Control' = 'no-store' }
        return
      }
      if ($boundPort -gt 0 -and -not (Test-LoopbackPeerSameSession $client $boundPort)) {
        Send-HttpResponse $stream 403 'Forbidden' 'text/plain; charset=utf-8' ([System.Text.Encoding]::UTF8.GetBytes('Forbidden session')) @{ 'Cache-Control' = 'no-store' }
        return
      }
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
        $expired = $entry.CreatedAt -and (((Get-Date) - $entry.CreatedAt).TotalSeconds -gt $script:OpenTokenTtlSeconds)
        if (-not $expired) {
          $encodedName = [System.Uri]::EscapeDataString($entry.Name)
          Send-HttpResponse $stream 200 'OK' 'application/octet-stream' $entry.Bytes @{
            'Cache-Control'         = 'no-store'
            'X-Free2dCad-Filename'  = $encodedName
          }
          return
        }
      }
      if ($openTokensDir) {
        Clear-ExpiredOpenTokenFiles $openTokensDir $false
      }
      if ($openTokensDir -and ($token -match '^[0-9a-f]{32}$')) {
        $tokFile = Join-Path $openTokensDir "$($script:LauncherModeTag)-$token.json"
        $binFile = Join-Path $openTokensDir "$($script:LauncherModeTag)-$token.bin"
        if (Test-Path -LiteralPath $tokFile -PathType Leaf) {
          $tokItem = Get-Item -LiteralPath $tokFile
          $tokExpired = ((Get-Date) - $tokItem.LastWriteTime).TotalSeconds -gt $script:OpenTokenTtlSeconds
          $tokInfo = $null
          $payloadBytes = $null
          try {
            if (-not $tokExpired -and (Test-NoReparsePointInPath $tokFile)) {
              $tokInfo = Get-Content -LiteralPath $tokFile -Raw | ConvertFrom-Json
              if ($tokInfo -and $tokInfo.name -and (Test-Path -LiteralPath $binFile -PathType Leaf) -and (Test-NoReparsePointInPath $binFile)) {
                $bfs = $null
                $bms = $null
                try {
                  $bfs = New-Object System.IO.FileStream($binFile, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::None)
                  if ($bfs.Length -le $script:MaxOpenFileBytes) {
                    $bms = New-Object System.IO.MemoryStream
                    $bbuf = New-Object byte[] 65536
                    $btotal = 0L
                    $overCap = $false
                    while ($true) {
                      $bread = $bfs.Read($bbuf, 0, $bbuf.Length)
                      if ($bread -le 0) { break }
                      $btotal += $bread
                      if ($btotal -gt $script:MaxOpenFileBytes) { $overCap = $true; break }
                      $bms.Write($bbuf, 0, $bread)
                    }
                    if (-not $overCap) { $payloadBytes = $bms.ToArray() }
                  }
                } finally {
                  if ($bms) { $bms.Dispose() }
                  if ($bfs) { $bfs.Dispose() }
                }
              }
            }
          } finally {
            Remove-Item -LiteralPath $tokFile -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath $binFile -Force -ErrorAction SilentlyContinue
          }
          if ($tokInfo -and $null -ne $payloadBytes) {
            $encodedName = [System.Uri]::EscapeDataString([string]$tokInfo.name)
            Send-HttpResponse $stream 200 'OK' 'application/octet-stream' $payloadBytes @{
              'Cache-Control'        = 'no-store'
              'X-Free2dCad-Filename' = $encodedName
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

function Start-LoopbackListener([int]$tryPort, [int]$userFallbackPort = 0) {
  $candidates = @()
  if ($tryPort -gt 0 -and $tryPort -le 65535) { $candidates += $tryPort }
  if ($userFallbackPort -gt 0 -and $userFallbackPort -le 65535 -and ($candidates -notcontains $userFallbackPort)) {
    $candidates += $userFallbackPort
  }
  foreach ($p in $candidates) {
    try {
      $preferred = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $p)
      $preferred.Start()
      return $preferred
    } catch {
      # Port is busy (e.g. another RDS user on this host) — try deterministic per-user SID port next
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
$explicitPreferredPort = $PSBoundParameters.ContainsKey('PreferredPort')
if (-not $explicitPreferredPort -or $PreferredPort -lt 0) {
  $PreferredPort = if ($Web) { 42740 } else { 42741 }
}
$rdsUserFallbackPort = if ($explicitPreferredPort -and $PreferredPort -eq 0) { 0 } else { Get-DeterministicUserPort ([bool]$Web) }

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
$preferredPortStatePath = Join-Path $userAppDir $(if ($Web) { 'preferred-port-web.json' } else { 'preferred-port-app.json' })
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null
New-Item -ItemType Directory -Force -Path $openTokensDir | Out-Null

# Preserve the user's previously bound stable RDS origin across restarts (so an RDS user who started on
# their deterministic SID port never flips back to 42741 later and loses localStorage autosaves)
if (-not $explicitPreferredPort -and (Test-Path -LiteralPath $preferredPortStatePath -PathType Leaf)) {
  try {
    $savedPortObj = Get-Content -LiteralPath $preferredPortStatePath -Raw | ConvertFrom-Json
    if ($savedPortObj -and [int]$savedPortObj.port -ge 1024 -and [int]$savedPortObj.port -le 65535) {
      $PreferredPort = [int]$savedPortObj.port
    }
  } catch {}
}

# Self-contained HTTP smoke test mode (zero browser spawn, exits cleanly in < 1s)
if ($SmokeTest) {
  $script:ServerInstanceToken = New-CryptoHexToken 16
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
          if ($parsedAssoc.PSObject.Properties.Name -contains 'launcherPath') {
            throw "/__file-associations must not expose launcherPath"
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

    # Verify HMAC-SHA256 challenge-response proof on /__health (secret never sent on the wire)
    $smokeNonce = New-CryptoHexToken 16
    $expectedProof = Get-HmacSha256Hex $script:ServerInstanceToken $smokeNonce
    $hcWc = New-Object System.Net.WebClient
    try {
      $hcWc.Headers.Add('X-Desk2D-Challenge', $smokeNonce)
      $hcTask = $hcWc.DownloadDataTaskAsync("http://127.0.0.1:$port/__health")
      $hcClient = $listener.AcceptTcpClient()
      Handle-SingleHttpClient $hcClient $distFull $pending $port $openTokensDir
      $hcData = ([System.Text.Encoding]::UTF8.GetString($hcTask.GetAwaiter().GetResult())) | ConvertFrom-Json
      if (-not $hcData.challengeProof -or $hcData.challengeProof -cne $expectedProof) {
        throw "HMAC challenge-response proof mismatch on /__health"
      }
      Write-Output "SMOKE PASS: HMAC-SHA256 challenge-response verified on /__health"
    } finally {
      $hcWc.Dispose()
    }

    # Verify fail-closed TCP ownership lookup returns -1 for unmapped port & listener PID matches current process
    if (-not (Initialize-LoopbackTcpHelper)) {
      throw "Initialize-LoopbackTcpHelper failed"
    }
    $listenerPid = [Desk2DLoopback.TcpOwner]::FindLoopbackListenerPid($port)
    if ($listenerPid -ne $PID) {
      throw "Expected listener PID $PID on port $port, got $listenerPid"
    }
    $missingPeerPid = [Desk2DLoopback.TcpOwner]::FindLoopbackClientPid(0x0100007F, 1, 0x0100007F, $port)
    if ($missingPeerPid -ne -1) {
      throw "Expected -1 for non-existent loopback peer, got $missingPeerPid"
    }
    Write-Output "SMOKE PASS: TCP listener ownership & fail-closed peer lookup verified"

    # Verify HEAD /__open_file returns 405 Method Not Allowed (never consumes one-time token)
    $headClient = New-Object System.Net.Sockets.TcpClient
    try {
      $headClient.Connect([System.Net.IPAddress]::Loopback, $port)
      $serverSideHead = $listener.AcceptTcpClient()
      $headStream = $headClient.GetStream()
      $rawHead = "HEAD /__open_file?token=0123456789abcdef0123456789abcdef HTTP/1.1`r`nHost: 127.0.0.1:$port`r`nConnection: close`r`n`r`n"
      $headBytes = [System.Text.Encoding]::ASCII.GetBytes($rawHead)
      $headStream.Write($headBytes, 0, $headBytes.Length)
      $headStream.Flush()
      Handle-SingleHttpClient $serverSideHead $distFull $pending $port $openTokensDir
      $headReader = New-Object System.IO.StreamReader($headStream, [System.Text.Encoding]::ASCII)
      $headStatus = $headReader.ReadLine()
      if (-not $headStatus -or -not $headStatus.Contains('405')) {
        throw "Expected 405 Method Not Allowed for HEAD /__open_file, got: $headStatus"
      }
      Write-Output "SMOKE PASS: HEAD /__open_file rejected without consuming token ($headStatus)"
    } finally {
      $headClient.Close()
    }

    # Verify Read-AllowedOpenFileBytes rejects UNC paths, disallowed extensions, and junction/reparse ancestors,
    # while accepting a verified local-volume DXF file via GetFinalPathNameByHandleW
    $badUnc = Read-AllowedOpenFileBytes '\\fileserver\share\drawing.dwg'
    if ($badUnc.Ok -or $badUnc.Status -ne 403) {
      throw "Expected 403 rejection for UNC path"
    }
    $smokeTmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("desk2d-smoke-" + (New-CryptoHexToken 6))
    $smokeJunction = Join-Path ([System.IO.Path]::GetTempPath()) ("desk2d-junc-" + (New-CryptoHexToken 6))
    try {
      New-Item -ItemType Directory -Path $smokeTmpDir -Force | Out-Null
      $smokeDxf = Join-Path $smokeTmpDir 'sample.dxf'
      [System.IO.File]::WriteAllText($smokeDxf, "0`nEOF`n", (New-Object System.Text.UTF8Encoding($false)))
      $goodLocal = Read-AllowedOpenFileBytes $smokeDxf
      if (-not $goodLocal.Ok -or $goodLocal.Name -ne 'sample.dxf' -or $goodLocal.Bytes.Length -lt 4) {
        throw "Expected local DXF file to pass Read-AllowedOpenFileBytes ($($goodLocal.Reason))"
      }
      New-Item -ItemType Junction -Path $smokeJunction -Target $smokeTmpDir | Out-Null
      $badJunction = Read-AllowedOpenFileBytes (Join-Path $smokeJunction 'sample.dxf')
      if ($badJunction.Ok -or $badJunction.Status -ne 403) {
        throw "Expected 403 rejection for file under junction/reparse ancestor"
      }
    } finally {
      if (Test-Path -LiteralPath $smokeJunction) {
        try { [System.IO.Directory]::Delete($smokeJunction, $false) } catch {}
      }
      Remove-Item -LiteralPath $smokeTmpDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    Write-Output "SMOKE PASS: Local handle verification, UNC rejection, and reparse-ancestor blocking verified"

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

    # Verify CSRF guard blocks POST /__file-associations without Origin header even with X-Free2dCad-Action: 1 (403 Forbidden)
    $noOriginClient = New-Object System.Net.Sockets.TcpClient
    try {
      $noOriginClient.Connect([System.Net.IPAddress]::Loopback, $port)
      $serverSideNo = $listener.AcceptTcpClient()
      $noOriginStream = $noOriginClient.GetStream()
      $rawNoOrig = "POST /__file-associations HTTP/1.1`r`nHost: 127.0.0.1:$port`r`nX-Free2dCad-Action: 1`r`nContent-Type: application/json`r`nContent-Length: 2`r`n`r`n{}"
      $rawNoOrigBytes = [System.Text.Encoding]::ASCII.GetBytes($rawNoOrig)
      $noOriginStream.Write($rawNoOrigBytes, 0, $rawNoOrigBytes.Length)
      $noOriginStream.Flush()
      Handle-SingleHttpClient $serverSideNo $distFull $pending $port $openTokensDir
      $noOrigReader = New-Object System.IO.StreamReader($noOriginStream, [System.Text.Encoding]::ASCII)
      $noOrigStatus = $noOrigReader.ReadLine()
      if (-not $noOrigStatus -or -not $noOrigStatus.Contains('403')) {
        throw "Expected 403 Forbidden for POST /__file-associations without Origin header, got: $noOrigStatus"
      }
      Write-Output "SMOKE PASS: Origin guard rejected headerless POST /__file-associations ($noOrigStatus)"
    } finally {
      $noOriginClient.Close()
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

    # Verify /__check-update rejects requests missing X-Free2dCad-Action or with cross-site Sec-Fetch-Site (403 Forbidden)
    foreach ($case in @(
      @{ Label = 'missing X-Free2dCad-Action'; Raw = "GET /__check-update HTTP/1.1`r`nHost: 127.0.0.1:$port`r`nConnection: close`r`n`r`n" },
      @{ Label = 'cross-site Sec-Fetch-Site'; Raw = "GET /__check-update HTTP/1.1`r`nHost: 127.0.0.1:$port`r`nX-Free2dCad-Action: 1`r`nSec-Fetch-Site: cross-site`r`nConnection: close`r`n`r`n" }
    )) {
      $updClient = New-Object System.Net.Sockets.TcpClient
      try {
        $updClient.Connect([System.Net.IPAddress]::Loopback, $port)
        $serverSideU = $listener.AcceptTcpClient()
        $updStream = $updClient.GetStream()
        $updBytes = [System.Text.Encoding]::ASCII.GetBytes($case.Raw)
        $updStream.Write($updBytes, 0, $updBytes.Length)
        $updStream.Flush()
        Handle-SingleHttpClient $serverSideU $distFull $pending $port $openTokensDir
        $updReader = New-Object System.IO.StreamReader($updStream, [System.Text.Encoding]::ASCII)
        $updStatus = $updReader.ReadLine()
        if (-not $updStatus -or -not $updStatus.Contains('403')) {
          throw "Expected 403 Forbidden for /__check-update ($($case.Label)), got: $updStatus"
        }
        Write-Output "SMOKE PASS: /__check-update guard rejected $($case.Label) ($updStatus)"
      } finally {
        $updClient.Close()
      }
    }

    # Verify compiled C# ThreadPool abort timer cleanly aborts a stalled HttpWebRequest without a PowerShell Runspace crash
    $stallListener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
    $stallListener.Start()
    try {
      $stallPort = ([System.Net.IPEndPoint]$stallListener.LocalEndpoint).Port
      $stallReq = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$stallPort/stall")
      $stallReq.Timeout = 5000
      $stallTimer = [Desk2DLoopback.TcpOwner]::StartWebRequestAbortTimer($stallReq, 80)
      $abortedCleanly = $false
      try {
        $null = $stallReq.GetResponse()
      } catch [System.Net.WebException] {
        $abortedCleanly = ($_.Exception.Status -eq [System.Net.WebExceptionStatus]::RequestCanceled)
      } finally {
        if ($stallTimer) { $stallTimer.Dispose() }
      }
      if (-not $abortedCleanly) {
        throw 'StartWebRequestAbortTimer failed to abort stalled HttpWebRequest with RequestCanceled.'
      }
      Write-Output 'SMOKE PASS: Compiled C# ThreadPool abort timer cleanly aborted stalled request'
    } finally {
      $stallListener.Stop()
    }

    $modeLabel = if ($Web) { 'WEB' } else { 'APP' }
    Write-Output "ALL LAUNCHER ($modeLabel) SMOKE CHECKS PASSED ON 127.0.0.1:$port"
  } finally {
    $listener.Stop()
  }
  exit 0
}

# Prepare optional CLI file argument (single-handle validation + bounded read — eliminates TOCTOU)
$pendingFiles = @{}
$openQuery = ''
$openToken = ''
$resolvedOpenName = ''
$initialFileBytes = $null
if ($FilePath) {
  $initialRead = Read-AllowedOpenFileBytes $FilePath
  if ($initialRead.Ok) {
    $resolvedOpenName = $initialRead.Name
    $initialFileBytes = $initialRead.Bytes
    $openToken = New-CryptoHexToken 16
    $openQuery = "?openToken=$openToken"
  }
}

# Sweep any stale staged drawing payloads from prior interrupted handoffs
Clear-ExpiredOpenTokenFiles $openTokensDir $false

# Serialize concurrent RDS starts per Windows session + mode so two rapid launches
# never split autosaves across two different loopback ports.
$modeTag = if ($Web) { 'web' } else { 'app' }
$startupMutex = $null
$startupMutexHeld = $false
$reusedUrl = ''
$listener = $null
$port = 0
$appUrl = ''
$ownsServerInfo = $false
try {
  $mutexName = "Local\Desk2D_Launcher_Start_$modeTag"
  $startupMutex = New-Object System.Threading.Mutex($false, $mutexName)
  try {
    $startupMutexHeld = $startupMutex.WaitOne(8000)
  } catch [System.Threading.AbandonedMutexException] {
    $startupMutexHeld = $true
  }

  # Re-read preferred port in case a sibling launch just persisted it
  if (-not $explicitPreferredPort -and (Test-Path -LiteralPath $preferredPortStatePath -PathType Leaf)) {
    try {
      $savedPref = Get-Content -LiteralPath $preferredPortStatePath -Raw | ConvertFrom-Json
      if ($savedPref -and [int]$savedPref.port -ge 1024 -and [int]$savedPref.port -le 65535) {
        $PreferredPort = [int]$savedPref.port
      }
    } catch {}
  }

  # Check if this RDS user already has a live loopback server running (authenticated via listener PID + HMAC challenge-response!)
  $liveOwnedDetected = $false
  $sideBySideDistConflict = $false
  $liveOwnedDist = ''
  $liveOwnedPid = 0
  $liveOwnedPort = 0
  if (-not $ServerOnly -and (Test-Path -LiteralPath $serverInfoPath -PathType Leaf)) {
    try {
      $info = Get-Content -LiteralPath $serverInfoPath -Raw | ConvertFrom-Json
      $distMatches = (-not $info.dist) -or ($info.dist.Equals($distFull, [System.StringComparison]::OrdinalIgnoreCase))
      # Always check live PID port ownership even if legacy HEAD loopback-server.json lacks `instanceToken`
      if ($info -and $info.port -and $info.pid) {
        $procAlive = $null
        $listenerOwnsPort = $false
        try {
          $procAlive = Get-Process -Id ([int]$info.pid) -ErrorAction SilentlyContinue
          if ($procAlive -and $procAlive.SessionId -eq $script:CurrentSessionId -and (Initialize-LoopbackTcpHelper)) {
            $listenerOwnsPort = ([Desk2DLoopback.TcpOwner]::FindLoopbackListenerPid([int]$info.port) -eq [int]$info.pid)
          }
        } finally {
          if ($procAlive) { $procAlive.Dispose() }
        }
        if ($listenerOwnsPort -and -not $distMatches) {
          # Side-by-side upgrade (including from legacy HEAD without instanceToken) while an older installation
          # is STILL active on this user's origin port: refuse to bind a fallback port or overwrite preferred-port!
          $sideBySideDistConflict = $true
          $liveOwnedDist = [string]$info.dist
          $liveOwnedPid = [int]$info.pid
          $liveOwnedPort = [int]$info.port
        } elseif ($listenerOwnsPort -and -not $info.instanceToken) {
          # Legacy HEAD launcher in the same directory is still running without HMAC challenge support:
          # refuse both unauthenticated reuse and splitting onto a second fallback port.
          $liveOwnedDetected = $true
          $liveOwnedPid = [int]$info.pid
          $liveOwnedPort = [int]$info.port
        } elseif ($listenerOwnsPort) {
          # Retry HMAC health verification up to 3x in case the live launcher is briefly busy serving a large file
          for ($probeAttempt = 0; $probeAttempt -lt 3; $probeAttempt++) {
            try {
              $challengeNonce = New-CryptoHexToken 16
              $expectedProof = Get-HmacSha256Hex ([string]$info.instanceToken) $challengeNonce
              $hc = Invoke-WebRequest -Uri "http://127.0.0.1:$($info.port)/__health" -Headers @{ 'X-Desk2D-Challenge' = $challengeNonce } -UseBasicParsing -TimeoutSec 4
              $hcJson = if ($hc.StatusCode -eq 200 -and $hc.Content) { $hc.Content | ConvertFrom-Json } else { $null }
              if ($hcJson -and $hcJson.challengeProof -and ($hcJson.challengeProof -ceq $expectedProof)) {
                # Pass ALREADY-VALIDATED raw bytes directly to the running server (never re-opens external path!)
                if ($openToken -and $null -ne $initialFileBytes) {
                  Write-AtomicBinaryFile (Join-Path $openTokensDir "$modeTag-$openToken.bin") $initialFileBytes
                  $metaJson = (@{ name = $resolvedOpenName; size = $initialFileBytes.Length } | ConvertTo-Json -Compress)
                  Write-AtomicUtf8File (Join-Path $openTokensDir "$modeTag-$openToken.json") $metaJson
                  $initialFileBytes = $null
                  $initialRead = $null
                }
                $reusedUrl = "http://127.0.0.1:$($info.port)/$openQuery"
                break
              }
            } catch {
              if ($probeAttempt -lt 2) { Start-Sleep -Milliseconds 300 }
            }
          }
          # If our same-session launcher PID STILL owns the recorded port after probe retries, NEVER bind a second origin!
          if (-not $reusedUrl -and (Initialize-LoopbackTcpHelper)) {
            $stillOwns = ([Desk2DLoopback.TcpOwner]::FindLoopbackListenerPid([int]$info.port) -eq [int]$info.pid)
            if ($stillOwns) {
              $liveOwnedDetected = $true
              $liveOwnedPid = [int]$info.pid
              $liveOwnedPort = [int]$info.port
            }
          }
        }
      }
    } catch {
      # Stale or unreadable server info — start a fresh loopback server below
    }
  }

  # Never split autosaves across two origins during a side-by-side upgrade while the previous installation is still running
  if (-not $reusedUrl -and $sideBySideDistConflict) {
    throw "Desk2D ($modeTag) is already running from another installation ($liveOwnedDist, PID $liveOwnedPid on 127.0.0.1:$liveOwnedPort). Close the running Desk2D window before launching the upgraded build so browser autosaves stay on the same origin."
  }

  # Never split autosaves across two origins when a live same-session launcher already owns the recorded port
  if (-not $reusedUrl -and $liveOwnedDetected) {
    throw "Existing Desk2D ($modeTag) launcher (PID $liveOwnedPid on 127.0.0.1:$liveOwnedPort) is still running but did not answer health verification; refusing to split browser storage origins."
  }

  # Never race a second listener bind when another launch still holds the startup mutex
  if (-not $reusedUrl -and -not $startupMutexHeld) {
    throw "Timed out waiting for another Desk2D ($modeTag) startup to complete; refusing to bind a second origin."
  }

  if (-not $reusedUrl) {
    if ($openToken -and $null -ne $initialFileBytes) {
      $pendingFiles[$openToken] = @{
        Name      = $resolvedOpenName
        Bytes     = $initialFileBytes
        CreatedAt = Get-Date
      }
      # Release top-level script references immediately so up-to-64 MiB buffers are GC-eligible after token handoff/expiry
      $initialFileBytes = $null
      $initialRead = $null
    }

    # Start a fresh loopback HTTP server for this Windows user session (tries PreferredPort, then deterministic per-SID RDS port!)
    $script:ServerInstanceToken = New-CryptoHexToken 16
    $listener = Start-LoopbackListener $PreferredPort $rdsUserFallbackPort
    $port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
    $appUrl = "http://127.0.0.1:$port/$openQuery"

    # Atomically persist the user's chosen stable port (when not explicitly forced to ephemeral 0)
    if (-not ($explicitPreferredPort -and $PreferredPort -eq 0)) {
      try {
        $portJson = (@{ port = $port; updatedAt = (Get-Date).ToString('o') } | ConvertTo-Json -Compress)
        Write-AtomicUtf8File $preferredPortStatePath $portJson
      } catch {}
    }

    # Atomically record this user's active loopback server so subsequent launches share the same origin
    try {
      $srvJson = (@{
        pid           = $PID
        port          = $port
        mode          = $(if ($Web) { 'web' } else { 'app' })
        dist          = $distFull
        instanceToken = $script:ServerInstanceToken
        startedAt     = (Get-Date).ToString('o')
      } | ConvertTo-Json -Compress)
      Write-AtomicUtf8File $serverInfoPath $srvJson
      $ownsServerInfo = $true
    } catch {}
  }
} finally {
  if ($startupMutexHeld -and $startupMutex) {
    try { $startupMutex.ReleaseMutex() } catch {}
  }
  if ($startupMutex) { $startupMutex.Dispose() }
}

if ($reusedUrl) {
  if ($Web) {
    Open-WebBrowserUrl $reusedUrl
  } else {
    $browser = Find-AppBrowser
    Start-Process -FilePath $browser -ArgumentList @(
      "--app=$reusedUrl",
      "--new-window",
      "--user-data-dir=`"$profileDir`"",
      "--no-first-run",
      "--no-default-browser-check"
    ) | Out-Null
  }
  exit 0
}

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
$lastTokenSweep = Get-Date
$graceUntil = (Get-Date).AddSeconds(15)

try {
  while ($true) {
    # Run periodic TTL sweep BEFORE checking Pending() so a continuously busy accept queue never starves cleanup
    if (((Get-Date) - $lastTokenSweep).TotalSeconds -ge 30) {
      Clear-ExpiredPendingFiles $pendingFiles
      Clear-ExpiredOpenTokenFiles $openTokensDir $false
      $lastTokenSweep = Get-Date
    }

    if ($listener.Pending()) {
      $client = $listener.AcceptTcpClient()
      Handle-SingleHttpClient $client $distFull $pendingFiles $port $openTokensDir
      $lastActivity = Get-Date
      continue
    }

    Start-Sleep -Milliseconds 75

    if (-not $ServerOnly -and (Get-Date) -gt $graceUntil -and (Get-Date) -gt $script:HandoffGraceUntil) {
      $idleSec = ((Get-Date) - $lastActivity).TotalSeconds
      if ($idleSec -ge $IdleTimeoutSeconds) {
        Clear-ExpiredPendingFiles $pendingFiles
        $hasPendingHandoff = ($pendingFiles.Count -gt 0) -or (Test-HasActiveStagedTokens $openTokensDir $modeTag)
        $stillOpen = $hasPendingHandoff -or $(if ($Web) { Has-ActiveWebBrowser $defaultWebProcName } else { Has-ActiveFree2dCadBrowser $profileDir })
        if (-not $stillOpen) {
          break
        }
        $lastActivity = Get-Date
      }
    }
  }
} finally {
  try { $listener.Stop() } catch {}
  # Immediately purge all unclaimed staged drawings belonging to this launcher mode on shutdown
  Clear-ExpiredOpenTokenFiles $openTokensDir $true $modeTag
  if ($ownsServerInfo) {
    try {
      $cur = Get-Content -LiteralPath $serverInfoPath -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
      if ($cur -and [int]$cur.pid -eq $PID) {
        Remove-Item -LiteralPath $serverInfoPath -Force -ErrorAction SilentlyContinue
      }
    } catch {}
  }
}
