# Registers a Windows scheduled task that starts the BTF dashboard server at boot, in the background
# (no window, no sign-in needed — survives Windows Update reboots), and restarts it if it crashes.
#
#   Run once from an ADMINISTRATOR PowerShell, in the dashboard folder:
#     powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
#   Undo:
#     powershell -ExecutionPolicy Bypass -File scripts\uninstall-autostart.ps1

$ErrorActionPreference = 'Stop'
$TaskName = 'BTF Dashboard'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { throw 'Please run this from an Administrator PowerShell (right-click PowerShell > Run as administrator).' }

$Root = Split-Path -Parent $PSScriptRoot
$Node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $Node) { throw 'Node.js not found. Install it first:  winget install OpenJS.NodeJS.LTS  (then open a new PowerShell window)' }
$ver = (& $Node -v).TrimStart('v'); if ([int]($ver.Split('.')[0]) -lt 22) { throw "Node $ver is too old — install Node 22+ (winget install OpenJS.NodeJS.LTS)." }

$Server = Join-Path $Root 'server\server.js'
$Action = New-ScheduledTaskAction -Execute $Node -Argument "`"$Server`"" -WorkingDirectory $Root
$Trigger = New-ScheduledTaskTrigger -AtStartup
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -StartWhenAvailable -MultipleInstances IgnoreNew
# S4U = runs as you, whether or not you're signed in, without storing your password. No window appears;
# output goes to data\server.log.
$Principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Principal $Principal -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 3
try {
  $h = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/api/health' -TimeoutSec 5
  Write-Host "Installed and running: http://localhost:8787  (Node $($h.node))" -ForegroundColor Green
} catch {
  Write-Host "Task installed but the server didn't answer yet. Check data\server.log, or run start-dashboard.bat to see errors." -ForegroundColor Yellow
}
Write-Host "It starts automatically at boot. Restart it after updates with: scripts\restart.ps1"
