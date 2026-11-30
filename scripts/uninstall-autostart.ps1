# Stops the BTF dashboard background server and removes its autostart task.
#   Run:  powershell -ExecutionPolicy Bypass -File scripts\uninstall-autostart.ps1
$TaskName = 'BTF Dashboard'
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host "Removed '$TaskName'." -ForegroundColor Green
} else {
  Write-Host "No '$TaskName' task found."
}
