$ErrorActionPreference = "Stop"
$TaskName = "GDLA Home Worker"

Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Write-Host "Removed the '$TaskName' scheduled task. Local logs and .env were left untouched."
