# Restarts the background server (e.g. after `git pull` changed server code).
# Dashboard page changes (index.html) don't need a restart — just refresh the browser.
#   Run from an Administrator PowerShell:  powershell -ExecutionPolicy Bypass -File scripts\restart.ps1
$TaskName = 'BTF Dashboard'
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1
Start-ScheduledTask -TaskName $TaskName
Write-Host "Restarted. Open http://localhost:8787"
