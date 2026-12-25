@echo off
setlocal
set "RPL_SELF=%~f0"
set "RPL_PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%RPL_PS%" (
  echo No se encontro Windows PowerShell en este equipo.
  pause
  exit /b 1
)
"%RPL_PS%" -NoProfile -ExecutionPolicy Bypass -Command "$m='#'+'__RPL_PS__';$t=[IO.File]::ReadAllText($env:RPL_SELF,[Text.Encoding]::UTF8);$i=$t.LastIndexOf($m);if($i -lt 0){exit 97};& ([ScriptBlock]::Create($t.Substring($i+$m.Length))) @args" %*
set "RPL_EXIT=%ERRORLEVEL%"
if not "%RPL_EXIT%"=="0" (
  echo.
  echo La instalacion no se ha completado. Codigo de error: %RPL_EXIT%
  pause
)
exit /b %RPL_EXIT%

#__RPL_PS__
param(
  [switch]$NoPrompt,
  [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$AppName = 'RecortePL80E'

function Show-AppMessage {
  param([string]$Text, [string]$Icon = 'Information')
  if ($NoPrompt) { Write-Host $Text; return }
  try {
    Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
    $boxIcon = [System.Windows.Forms.MessageBoxIcon]::Information
    if ($Icon -eq 'Error') { $boxIcon = [System.Windows.Forms.MessageBoxIcon]::Error }
    elseif ($Icon -eq 'Warning') { $boxIcon = [System.Windows.Forms.MessageBoxIcon]::Warning }
    [System.Windows.Forms.MessageBox]::Show($Text, $AppName, [System.Windows.Forms.MessageBoxButtons]::OK, $boxIcon) | Out-Null
  } catch {
    Write-Host $Text
  }
}

function Stop-InstalledProcesses {
  param([string]$InstallDir)
  $needle = $InstallDir.ToLowerInvariant()
  try {
    $all = Get-CimInstance Win32_Process -ErrorAction Stop
    foreach ($proc in @($all)) {
      if (-not $proc.CommandLine) { continue }
      $cmd = $proc.CommandLine.ToLowerInvariant()
      if ($cmd.IndexOf($needle) -lt 0) { continue }
      $isServer = ($proc.Name -match '^(powershell|pwsh)\.exe$') -and ($cmd.IndexOf('servidor.ps1') -ge 0)
      $isLauncher = ($proc.Name -ieq 'wscript.exe') -and ($cmd.IndexOf('lanzar.vbs') -ge 0)
      if ($isServer -or $isLauncher) {
        try { Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue } catch { }
      }
    }
  } catch { }
}

# ---------------------------------------------------------------------------
# Plantilla del lanzador silencioso (lanzar.vbs)
# ---------------------------------------------------------------------------
$vbsContent = @'
Option Explicit
Dim shell, fso, base, ps, cmd
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
base = fso.GetParentFolderName(WScript.ScriptFullName)
ps = shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"
cmd = """" & ps & """ -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & base & "\servidor.ps1"""
shell.Run cmd, 0, False
'@

# ---------------------------------------------------------------------------
# Plantilla del servidor local (servidor.ps1)
# ---------------------------------------------------------------------------
$servidorContent = @'
param(
  [switch]$NoBrowser,
  [int]$IdleSeconds = 25
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$PortFile = Join-Path $Root 'puerto.txt'
$Mime = @{
  '.html' = 'text/html; charset=utf-8'
  '.htm'  = 'text/html; charset=utf-8'
  '.css'  = 'text/css; charset=utf-8'
  '.js'   = 'application/javascript; charset=utf-8'
  '.mjs'  = 'application/javascript; charset=utf-8'
  '.json' = 'application/json; charset=utf-8'
  '.webmanifest' = 'application/manifest+json; charset=utf-8'
  '.png'  = 'image/png'
  '.jpg'  = 'image/jpeg'
  '.jpeg' = 'image/jpeg'
  '.svg'  = 'image/svg+xml'
  '.ico'  = 'image/x-icon'
  '.txt'  = 'text/plain; charset=utf-8'
  '.map'  = 'application/json; charset=utf-8'
  '.woff' = 'font/woff'
  '.woff2' = 'font/woff2'
}

function Get-BrowserPath {
  $candidates = New-Object System.Collections.ArrayList
  $keys = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe',
    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe',
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe',
    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe'
  )
  foreach ($key in $keys) {
    try {
      $item = Get-ItemProperty -LiteralPath $key -ErrorAction Stop
      $exe = $item.'(default)'
      if ($exe) { [void]$candidates.Add([string]$exe) }
    } catch { }
  }
  $bases = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA) | Where-Object { $_ }
  foreach ($rel in @('Microsoft\Edge\Application\msedge.exe', 'Google\Chrome\Application\chrome.exe')) {
    foreach ($base in $bases) {
      [void]$candidates.Add((Join-Path $base $rel))
    }
  }
  foreach ($exe in $candidates) {
    if ($exe -and (Test-Path -LiteralPath $exe -PathType Leaf)) { return $exe }
  }
  return $null
}

function Start-AppWindow {
  param([string]$Url)
  if ($NoBrowser) { return }
  $browser = Get-BrowserPath
  if ($browser) {
    try {
      Start-Process -FilePath $browser -ArgumentList @("--app=$Url", '--no-first-run', '--no-default-browser-check') | Out-Null
      return
    } catch { }
  }
  try { Start-Process $Url | Out-Null } catch { }
}

function Test-ExistingServer {
  try {
    if (-not (Test-Path -LiteralPath $PortFile -PathType Leaf)) { return 0 }
    $raw = [System.IO.File]::ReadAllText($PortFile).Trim()
    $oldPort = 0
    if (-not [int]::TryParse($raw, [ref]$oldPort)) { return 0 }
    if ($oldPort -lt 8765 -or $oldPort -gt 65535) { return 0 }
    $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$oldPort/__ping")
    $req.Method = 'GET'
    $req.Timeout = 800
    $req.ReadWriteTimeout = 800
    $req.Proxy = $null
    $req.KeepAlive = $false
    $resp = [System.Net.HttpWebResponse]$req.GetResponse()
    try {
      if ($resp.StatusCode -eq [System.Net.HttpStatusCode]::NoContent -and $resp.Headers['X-RecortePL80E'] -eq '1') {
        return $oldPort
      }
    } finally {
      try { $resp.Close() } catch { }
    }
  } catch { }
  return 0
}

function Send-Text {
  param($Response, [int]$StatusCode, [string]$Text, [bool]$HeadOnly = $false)
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($Text)
  $Response.StatusCode = $StatusCode
  $Response.ContentType = 'text/plain; charset=utf-8'
  $Response.Headers['Cache-Control'] = 'no-store'
  $Response.ContentLength64 = $bytes.Length
  if (-not $HeadOnly -and $bytes.Length -gt 0) {
    $Response.OutputStream.Write($bytes, 0, $bytes.Length)
  }
  $Response.OutputStream.Close()
}

function Handle-Request {
  param($Context, [string]$RootFull, [hashtable]$MimeMap)
  $request = $Context.Request
  $response = $Context.Response
  $method = $request.HttpMethod
  $headOnly = ($method -eq 'HEAD')
  try {
    if ($method -ne 'GET' -and $method -ne 'HEAD') {
      $response.Headers['Allow'] = 'GET, HEAD'
      Send-Text $response 405 'Metodo no permitido.' $headOnly
      return
    }

    $path = $request.Url.AbsolutePath
    try { $path = [System.Uri]::UnescapeDataString($path) } catch { }

    if ($path -eq '/__ping') {
      $response.StatusCode = 204
      $response.Headers['X-RecortePL80E'] = '1'
      $response.Headers['Cache-Control'] = 'no-store'
      $response.ContentLength64 = 0
      $response.OutputStream.Close()
      return
    }

    if ($path -eq '/' -or $path -eq '') { $path = '/index.html' }
    if ($path.IndexOf([char]0) -ge 0) {
      Send-Text $response 400 'Peticion no valida.' $headOnly
      return
    }

    $rel = $path.TrimStart('/').Replace('/', '\')
    try {
      $full = [System.IO.Path]::GetFullPath((Join-Path $RootFull $rel))
    } catch {
      Send-Text $response 400 'Ruta no valida.' $headOnly
      return
    }
    if (-not $full.StartsWith($RootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
      Send-Text $response 403 'Acceso denegado.' $headOnly
      return
    }
    if ((Test-Path -LiteralPath $full -PathType Container) -or -not (Test-Path -LiteralPath $full -PathType Leaf)) {
      Send-Text $response 404 'Archivo no encontrado.' $headOnly
      return
    }

    $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
    $contentType = $MimeMap[$ext]
    if (-not $contentType) { $contentType = 'application/octet-stream' }
    $bytes = [System.IO.File]::ReadAllBytes($full)

    $response.StatusCode = 200
    $response.ContentType = $contentType
    $response.Headers['X-Content-Type-Options'] = 'nosniff'
    if ([System.IO.Path]::GetFileName($full) -ieq 'sw.js') {
      $response.Headers['Cache-Control'] = 'no-store'
    } else {
      $response.Headers['Cache-Control'] = 'no-cache'
    }
    $response.ContentLength64 = $bytes.Length
    if (-not $headOnly -and $bytes.Length -gt 0) {
      $response.OutputStream.Write($bytes, 0, $bytes.Length)
    }
    $response.OutputStream.Close()
  } catch {
    try { $response.Abort() } catch { }
  }
}

# Reutiliza un servidor ya activo (misma ventana/origen y misma cache offline).
$existingPort = Test-ExistingServer
if ($existingPort -gt 0) {
  Start-AppWindow "http://127.0.0.1:$existingPort/"
  exit 0
}
try { Remove-Item -LiteralPath $PortFile -Force -ErrorAction SilentlyContinue } catch { }

# Busca un puerto libre a partir de 8765.
$listener = $null
$port = 0
for ($p = 8765; $p -le 8835; $p++) {
  $candidate = New-Object System.Net.HttpListener
  $candidate.Prefixes.Add("http://127.0.0.1:$p/")
  try {
    $candidate.Start()
    $listener = $candidate
    $port = $p
    break
  } catch {
    try { $candidate.Close() } catch { }
  }
}
if (-not $listener) {
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show('No se pudo iniciar el servidor local de RecortePL80E (puertos 8765-8835 ocupados).', 'RecortePL80E', 'OK', 'Error') | Out-Null
  } catch { }
  exit 1
}

$rootFull = [System.IO.Path]::GetFullPath($Root).TrimEnd('\') + '\'
$url = "http://127.0.0.1:$port/"
try { Set-Content -LiteralPath $PortFile -Value ([string]$port) -Encoding ASCII -Force } catch { }

Start-AppWindow $url

# Bucle de peticiones con apagado automatico por inactividad.
# La app envia latidos a /__ping cada 4 s mientras la ventana siga abierta.
$idleMs = [Math]::Max(3, $IdleSeconds) * 1000
$last = [DateTime]::UtcNow
try {
  while ($true) {
    $task = $listener.GetContextAsync()
    $timedOut = $false
    while (-not $task.Wait(200)) {
      if (([DateTime]::UtcNow - $last).TotalMilliseconds -gt $idleMs) { $timedOut = $true; break }
    }
    if ($timedOut) { break }
    $context = $task.GetAwaiter().GetResult()
    $last = [DateTime]::UtcNow
    Handle-Request -Context $context -RootFull $rootFull -MimeMap $Mime
  }
} finally {
  try { $listener.Stop() } catch { }
  try { $listener.Close() } catch { }
  try {
    if (Test-Path -LiteralPath $PortFile -PathType Leaf) {
      $current = [System.IO.File]::ReadAllText($PortFile).Trim()
      if ($current -eq [string]$port) { Remove-Item -LiteralPath $PortFile -Force -ErrorAction SilentlyContinue }
    }
  } catch { }
}
'@

# ---------------------------------------------------------------------------
# Instalacion
# ---------------------------------------------------------------------------
try {
  if (-not $env:RPL_SELF) { throw 'No se pudo determinar la carpeta del instalador.' }
  $src = Split-Path -Parent $env:RPL_SELF
  $installDir = Join-Path $env:LOCALAPPDATA 'RecortePL80E'
  $iconsDir = Join-Path $installDir 'icons'

  $required = @('index.html', 'styles.css', 'app.js', 'manifest.json', 'sw.js', 'icons\icon-192.png', 'icons\icon-512.png')
  $missing = @()
  foreach ($rel in $required) {
    if (-not (Test-Path -LiteralPath (Join-Path $src $rel) -PathType Leaf)) { $missing += $rel }
  }
  if ($missing.Count -gt 0) {
    throw ("Faltan archivos de la aplicacion junto al instalador: " + ($missing -join ', ') + ". Extrae todo el contenido del ZIP y ejecuta de nuevo Instalar-RecortePL80E.bat.")
  }

  Write-Host 'Instalando RecortePL80E...'

  # 1) Detiene servidores/lanzadores de una instalacion anterior.
  Stop-InstalledProcesses -InstallDir $installDir
  Start-Sleep -Milliseconds 350

  # 2) Copia la aplicacion a %LOCALAPPDATA%\RecortePL80E.
  if (Test-Path -LiteralPath $installDir) {
    $removed = $false
    for ($attempt = 0; $attempt -lt 6 -and -not $removed; $attempt++) {
      try {
        Remove-Item -LiteralPath $installDir -Recurse -Force -ErrorAction Stop
        $removed = $true
      } catch {
        Start-Sleep -Milliseconds 350
      }
    }
    if (-not $removed) {
      throw "No se pudo reemplazar la carpeta $installDir. Cierra RecortePL80E y vuelve a intentarlo."
    }
  }
  New-Item -ItemType Directory -Path $installDir -Force | Out-Null
  New-Item -ItemType Directory -Path $iconsDir -Force | Out-Null

  foreach ($file in @('index.html', 'styles.css', 'app.js', 'manifest.json', 'sw.js')) {
    Copy-Item -LiteralPath (Join-Path $src $file) -Destination (Join-Path $installDir $file) -Force
  }
  Copy-Item -Path (Join-Path $src 'icons\*') -Destination $iconsDir -Recurse -Force

  # 3) Genera el lanzador silencioso y el servidor local.
  $vbsPath = Join-Path $installDir 'lanzar.vbs'
  $servidorPath = Join-Path $installDir 'servidor.ps1'
  [System.IO.File]::WriteAllText($vbsPath, $vbsContent, [System.Text.Encoding]::ASCII)
  [System.IO.File]::WriteAllText($servidorPath, $servidorContent, (New-Object System.Text.UTF8Encoding($true)))

  # 4) Icono .ico para los accesos directos (se usa el del repo; si falta, se genera).
  $icoPath = Join-Path $iconsDir 'app.ico'
  if (-not (Test-Path -LiteralPath $icoPath -PathType Leaf)) {
    $pngPath = Join-Path $iconsDir 'icon-192.png'
    $pngBytes = [System.IO.File]::ReadAllBytes($pngPath)
    $stream = New-Object System.IO.MemoryStream
    $writer = New-Object System.IO.BinaryWriter($stream)
    try {
      $writer.Write([uint16]0)
      $writer.Write([uint16]1)
      $writer.Write([uint16]1)
      $writer.Write([byte]192)
      $writer.Write([byte]192)
      $writer.Write([byte]0)
      $writer.Write([byte]0)
      $writer.Write([uint16]1)
      $writer.Write([uint16]32)
      $writer.Write([uint32]$pngBytes.Length)
      $writer.Write([uint32]22)
      $writer.Write($pngBytes)
      $writer.Flush()
      [System.IO.File]::WriteAllBytes($icoPath, $stream.ToArray())
    } finally {
      $writer.Close()
      $stream.Close()
    }
  }

  # 5) Accesos directos en el Escritorio y en el Menu Inicio.
  $desktop = [Environment]::GetFolderPath('Desktop')
  $programs = [Environment]::GetFolderPath('Programs')
  if (-not $programs) { $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs' }
  if (-not (Test-Path -LiteralPath $desktop -PathType Container)) { New-Item -ItemType Directory -Path $desktop -Force | Out-Null }
  if (-not (Test-Path -LiteralPath $programs -PathType Container)) { New-Item -ItemType Directory -Path $programs -Force | Out-Null }

  $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
  $shell = New-Object -ComObject WScript.Shell
  try {
    foreach ($folder in @($desktop, $programs)) {
      $lnkPath = Join-Path $folder 'RecortePL80E.lnk'
      $shortcut = $shell.CreateShortcut($lnkPath)
      try {
        $shortcut.TargetPath = $wscript
        $shortcut.Arguments = '"' + $vbsPath + '"'
        $shortcut.WorkingDirectory = $installDir
        $shortcut.IconLocation = "$icoPath,0"
        $shortcut.Description = 'RecortePL80E - Etiquetas Vinted listas para tu termica PL80E'
        $shortcut.WindowStyle = 1
        $shortcut.Save()
      } finally {
        try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shortcut) } catch { }
      }
    }
  } finally {
    try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell) } catch { }
  }

  # 6) Confirmacion y primer arranque.
  $doneText = "RecortePL80E se ha instalado correctamente.`n`nCarpeta: $installDir`nAccesos directos: Escritorio y Menu Inicio (RecortePL80E)`n`nPara desinstalarlo, ejecuta Desinstalar-RecortePL80E.bat desde la carpeta del ZIP."
  Write-Host ''
  Write-Host $doneText
  if (-not $NoPrompt) {
    Show-AppMessage ($doneText + "`n`nPulsa Aceptar para abrir RecortePL80E.") 'Information'
  }
  if (-not $NoLaunch) {
    Start-Process -FilePath $wscript -ArgumentList ('"' + $vbsPath + '"')
  }
  exit 0
} catch {
  Write-Host ''
  Write-Host ("No se pudo instalar RecortePL80E: " + $_.Exception.Message) -ForegroundColor Red
  exit 1
}
