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
  echo La desinstalacion no se ha completado. Codigo de error: %RPL_EXIT%
  pause
)
exit /b %RPL_EXIT%

#__RPL_PS__
param(
  [switch]$NoPrompt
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

try {
  $installDir = Join-Path $env:LOCALAPPDATA $AppName
  $needle = $installDir.ToLowerInvariant()
  $desktop = [Environment]::GetFolderPath('Desktop')
  $programs = [Environment]::GetFolderPath('Programs')
  if (-not $programs) { $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs' }
  $wasInstalled = (Test-Path -LiteralPath $installDir) -or
    (Test-Path -LiteralPath (Join-Path $desktop "$AppName.lnk")) -or
    (Test-Path -LiteralPath (Join-Path $programs "$AppName.lnk"))

  Write-Host 'Desinstalando RecortePL80E...'

  # 1) Detiene el servidor local, el lanzador silencioso y las ventanas de la
  #    app abiertas en modo --app contra 127.0.0.1 (puertos 8765-8835).
  $targets = New-Object System.Collections.Generic.List[int]
  try {
    $all = Get-CimInstance Win32_Process -ErrorAction Stop
    foreach ($proc in @($all)) {
      if (-not $proc.CommandLine) { continue }
      $cmd = $proc.CommandLine.ToLowerInvariant()
      $name = [string]$proc.Name
      $id = [int]$proc.ProcessId
      if ($id -eq $PID) { continue }

      $isServer = ($name -match '^(powershell|pwsh)\.exe$') -and
        ($cmd.IndexOf($needle) -ge 0) -and ($cmd.IndexOf('servidor.ps1') -ge 0)
      $isLauncher = ($name -match '^(wscript|cscript)\.exe$') -and
        ($cmd.IndexOf($needle) -ge 0) -and ($cmd.IndexOf('lanzar.vbs') -ge 0)
      $isAppWindow = $false
      if ($name -match '^(msedge|chrome)\.exe$') {
        $match = [regex]::Match($cmd, '--app=http://127\.0\.0\.1:(\d+)')
        if ($match.Success) {
          $appPort = 0
          if ([int]::TryParse($match.Groups[1].Value, [ref]$appPort)) {
            if ($appPort -ge 8765 -and $appPort -le 8835) { $isAppWindow = $true }
          }
        }
      }
      if ($isServer -or $isLauncher -or $isAppWindow) { [void]$targets.Add($id) }
    }
  } catch { }

  foreach ($id in @($targets | Select-Object -Unique)) {
    try { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } catch { }
  }
  if ($targets.Count -gt 0) { Start-Sleep -Milliseconds 600 }

  # 2) Borra la carpeta instalada en %LOCALAPPDATA%\RecortePL80E.
  if (Test-Path -LiteralPath $installDir) {
    $removed = $false
    for ($attempt = 0; $attempt -lt 15 -and -not $removed; $attempt++) {
      try {
        Remove-Item -LiteralPath $installDir -Recurse -Force -ErrorAction Stop
        $removed = $true
      } catch {
        Start-Sleep -Milliseconds 350
      }
    }
    if (-not $removed) {
      throw "No se pudo eliminar la carpeta $installDir. Cierra las ventanas de RecortePL80E y vuelve a intentarlo."
    }
  }

  # 3) Borra los accesos directos del Escritorio y del Menu Inicio.
  foreach ($folder in @($desktop, $programs)) {
    if (-not $folder) { continue }
    $lnkPath = Join-Path $folder "$AppName.lnk"
    for ($attempt = 0; $attempt -lt 5; $attempt++) {
      if (-not (Test-Path -LiteralPath $lnkPath)) { break }
      try {
        Remove-Item -LiteralPath $lnkPath -Force -ErrorAction Stop
      } catch {
        Start-Sleep -Milliseconds 200
      }
    }
    if (Test-Path -LiteralPath $lnkPath) {
      throw "No se pudo eliminar el acceso directo $lnkPath."
    }
  }

  if ($wasInstalled) {
    $doneText = "RecortePL80E se ha desinstalado correctamente.`n`nSe han detenido sus procesos, se ha eliminado la carpeta instalada y se han quitado los accesos directos del Escritorio y del Menu Inicio."
  } else {
    $doneText = "RecortePL80E no estaba instalado en este equipo.`n`nNo queda ningun resto que eliminar."
  }
  Write-Host ''
  Write-Host $doneText
  if (-not $NoPrompt) { Show-AppMessage $doneText 'Information' }
  exit 0
} catch {
  Write-Host ''
  Write-Host ("No se pudo desinstalar RecortePL80E: " + $_.Exception.Message) -ForegroundColor Red
  exit 1
}
