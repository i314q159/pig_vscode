# Build the extension from source and install the resulting VSIX into VS Code.
# Usage: .\dev.ps1

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

function Invoke-Step {
    param(
        [string]$Name,
        [scriptblock]$Action
    )
    Write-Host "==> $Name" -ForegroundColor Cyan
    & $Action
    if ($LASTEXITCODE -ne 0) {
        throw "$Name failed (exit code $LASTEXITCODE)"
    }
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw 'npm was not found on PATH.'
}
if (-not (Get-Command code -ErrorAction SilentlyContinue)) {
    throw "The 'code' CLI was not found on PATH. In VS Code run: Shell Command: Install 'code' command in PATH."
}

$manifest = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'package.json') | ConvertFrom-Json
$vsixName = '{0}-{1}.vsix' -f $manifest.name, $manifest.version
$vsixPath = Join-Path (Join-Path $PSScriptRoot 'build/vscode') $vsixName

# vsce package runs the vscode:prepublish script, which builds with --production.
Invoke-Step 'Packaging VSIX' { npx --yes '@vscode/vsce' package --out build/vscode }

if (-not (Test-Path -LiteralPath $vsixPath)) {
    throw "Expected package was not produced: $vsixPath"
}

Invoke-Step "Installing $vsixName" { code --install-extension $vsixPath --force }

Write-Host ''
Write-Host "Installed $vsixName." -ForegroundColor Green
Write-Host "Reload VS Code to apply: Ctrl+Shift+P -> Developer: Reload Window" -ForegroundColor Green
