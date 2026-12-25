$ErrorActionPreference = "Stop"

$WorkerDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $WorkerDir
$EnvFile = Join-Path $WorkerDir ".env"
$StartScript = Join-Path $WorkerDir "Start-Home-Worker.ps1"
$TaskName = "GDLA Home Worker"

if (-not (Test-Path $EnvFile)) {
    throw "Missing .env. First copy home-worker\.env.example to home-worker\.env and fill it in."
}
if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
    throw "Node.js 22 or newer is required. Install Node.js 22 LTS first."
}

$CurrentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$PowerShell = (Get-Command powershell.exe).Source
$Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $StartScript + '"'

$Action = New-ScheduledTaskAction -Execute $PowerShell -Argument $Arguments -WorkingDirectory $RepoRoot
$Trigger = New-ScheduledTaskTrigger -AtLogOn
$Principal = New-ScheduledTaskPrincipal -UserId $CurrentUser -LogonType Interactive -RunLevel Limited
$Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 5) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Description "GD Level Archive local diagnostics and optional guarded Internet Archive uploader." -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Write-Host "Installed and started '$TaskName'."
Write-Host "It runs when this Windows user signs in. Keep the computer awake and connected."
Write-Host "Logs: $WorkerDir\logs"
