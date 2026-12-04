$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

$manifest = Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json
$vsixPath = Join-Path $root ("build/vscode/{0}-{1}.vsix" -f $manifest.name, $manifest.version)

npm run build
if ($LASTEXITCODE -ne 0) {
    throw "Build failed (exit code $LASTEXITCODE)"
}

npx --yes '@vscode/vsce' package --no-dependencies --out build/vscode
if ($LASTEXITCODE -ne 0) {
    throw "VSIX packaging failed (exit code $LASTEXITCODE)"
}

code --install-extension $vsixPath --force
if ($LASTEXITCODE -ne 0) {
    throw "VSIX installation failed (exit code $LASTEXITCODE)"
}

Write-Host "Installed $(Split-Path -Leaf $vsixPath)." -ForegroundColor Green
Write-Host 'Reload VS Code: Ctrl+Shift+P -> Developer: Reload Window' -ForegroundColor Green
