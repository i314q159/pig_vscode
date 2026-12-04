param(
    [switch]$NoInstaller
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

$buildArgs = @((Join-Path $PSScriptRoot 'build-desktop.js'))
if ($NoInstaller) { $buildArgs += '--no-installer' }

node @buildArgs
if ($LASTEXITCODE -ne 0) {
    throw "desktop build failed (exit code $LASTEXITCODE)"
}
