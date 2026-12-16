# Run the AMDG portal locally on Windows, without Docker.
#   .\run-local.ps1            build the frontend if needed, then start the server
#   .\run-local.ps1 -Rebuild   force a frontend rebuild first
#   .\run-local.ps1 -Dev       also start the Vite dev server on http://localhost:5173
param(
    [switch]$Rebuild,
    [switch]$Dev
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$rust = Join-Path $root 'rust'
$front = Join-Path $root 'frontend'
$envFile = Join-Path $rust '.env'

if (-not (Test-Path $envFile)) {
    throw "Missing $envFile. Copy rust\.env.example to rust\.env and fill it in."
}

# The server reads real environment variables and does not load .env itself.
Get-Content $envFile | ForEach-Object {
    $line = $_.Trim()
    if ($line -eq '' -or $line.StartsWith('#')) { return }
    $i = $line.IndexOf('=')
    if ($i -lt 1) { return }
    $name = $line.Substring(0, $i).Trim()
    $value = $line.Substring($i + 1).Trim().Trim('"').Trim("'")
    Set-Item -Path "Env:$name" -Value $value
}

$dbPath = if ($env:DB_PATH) { $env:DB_PATH } else { 'data/amdg.db' }
$dbDir = Split-Path -Parent (Join-Path $rust $dbPath)
if ($dbDir -and -not (Test-Path $dbDir)) { New-Item -ItemType Directory -Path $dbDir | Out-Null }

$index = Join-Path $front 'dist\index.html'
if ($Rebuild -or -not (Test-Path $index)) {
    Push-Location $front
    try {
        if (-not (Test-Path 'node_modules')) { npm install; if ($LASTEXITCODE) { throw 'npm install failed' } }
        npm run build
        if ($LASTEXITCODE) { throw 'frontend build failed' }
    } finally { Pop-Location }
}

$devProc = $null
if ($Dev) {
    $devProc = Start-Process -FilePath 'npm.cmd' -ArgumentList 'run', 'dev' -WorkingDirectory $front -PassThru -NoNewWindow
}

Push-Location $rust
try {
    Write-Host "Starting AMDG portal on http://localhost:$(if ($env:PORT) { $env:PORT } else { '8080' })"
    cargo run --release
    $code = $LASTEXITCODE
} finally {
    Pop-Location
    if ($devProc -and -not $devProc.HasExited) { Stop-Process -Id $devProc.Id -Force }
}

exit $code
