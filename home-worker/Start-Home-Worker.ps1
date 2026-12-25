$ErrorActionPreference = "Stop"

$WorkerDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $WorkerDir
$EnvFile = Join-Path $WorkerDir ".env"
$WorkerFile = Join-Path $WorkerDir "gdla-home-worker.mjs"

if (-not (Test-Path $EnvFile)) {
    throw "Missing $EnvFile. Copy .env.example to .env and fill in the credentials locally."
}

$NodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $NodeCommand) {
    $NodeCommand = Get-Command node -ErrorAction SilentlyContinue
}
if (-not $NodeCommand) {
    throw "Node.js 22 or newer was not found on PATH. Install Node.js 22 LTS, then reopen PowerShell."
}

$NodeVersion = & $NodeCommand.Source --version
if ($NodeVersion -notmatch '^v?(\d+)') {
    throw "Could not understand Node.js version: $NodeVersion"
}
if ([int]$Matches[1] -lt 22) {
    throw "GDLA home worker requires Node.js 22 or newer. Found $NodeVersion."
}

Push-Location $RepoRoot
try {
    & $NodeCommand.Source $WorkerFile
    if ($LASTEXITCODE -ne 0) {
        throw "GDLA home worker exited with code $LASTEXITCODE."
    }
}
finally {
    Pop-Location
}
