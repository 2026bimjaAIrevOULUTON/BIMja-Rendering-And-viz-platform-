# One command on Windows: get BIMja Render, install what it needs, build and install the Navisworks add-in, and open the
# local rendering studio. Safe to run again (it updates the clone). MIT licence, see LICENSE.
#
#   powershell -ExecutionPolicy Bypass -File setup.ps1                       # everything, into C:\BIMja\bimja-render
#   powershell -ExecutionPolicy Bypass -File setup.ps1 -Dir D:\tools\bimja   # another folder
#   ... -SkipAddin            # no Navisworks on this PC (studio only)
#   ... -NavisworksVersion 2026 -Product Simulate
#   ... -NoStart              # install only
#
# Needs: Git, Node.js 20 or newer (winget install OpenJS.NodeJS.LTS), and for the add-in the .NET SDK 8 (winget install Microsoft.DotNet.SDK.8).
# It installs only this repository's npm packages (three.js for the studio, Fragments and web-ifc for the older viewer).
# Nothing is sent anywhere; the studio listens on 127.0.0.1 only.
param(
    [string]$Dir = "C:\BIMja\bimja-render",
    [string]$Repo = "https://github.com/2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-.git",
    [string]$Branch = "main",
    [string]$NavisworksVersion = "2025",
    [ValidateSet("Manage", "Simulate")][string]$Product = "Manage",
    [int]$Port = 7788,
    [switch]$SkipAddin,
    [switch]$NoStart
)
$ErrorActionPreference = "Stop"
function Need($cmd, $hint) { if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "$cmd was not found. $hint" } }
Need git "Install Git: winget install Git.Git"
Need node "Install Node.js 20 or newer: winget install OpenJS.NodeJS.LTS"
$nodeMajor = [int]((node -v).TrimStart("v").Split(".")[0]); if ($nodeMajor -lt 20) { throw "Node.js $nodeMajor is too old; 20 or newer is needed." }

Write-Host "1/4  Getting BIMja Render into $Dir"
if (Test-Path (Join-Path $Dir ".git")) { git -C $Dir fetch origin $Branch; git -C $Dir checkout $Branch; git -C $Dir pull --ff-only origin $Branch }
else { New-Item -ItemType Directory -Force -Path (Split-Path $Dir) | Out-Null; git clone --branch $Branch $Repo $Dir }

Write-Host "2/4  Installing its npm packages"
Push-Location $Dir; try { npm install --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw "npm install failed" } } finally { Pop-Location }

if (-not $SkipAddin) {
    Write-Host "3/4  Building and installing the Navisworks add-in ($Product $NavisworksVersion)"
    Need dotnet "Install the .NET SDK 8: winget install Microsoft.DotNet.SDK.8 (or run with -SkipAddin)"
    & (Join-Path $Dir "navisworks\install.ps1") -Version $NavisworksVersion -Product $Product
} else { Write-Host "3/4  Skipped the Navisworks add-in (-SkipAddin)" }

Write-Host "4/4  Checking"
Push-Location $Dir; try { node tests/bimja.mjs; node tests/bimja-studio.mjs } finally { Pop-Location }
if ($NoStart) { Write-Host "Done. Start the studio with: node `"$Dir\bin\bimja-render.mjs`" studio"; return }
Write-Host "Starting the rendering studio (Ctrl+C stops it). In Navisworks: Tool add-ins > BIMja: Export .bimja, then Library in the studio."
node (Join-Path $Dir "bin\bimja-render.mjs") studio --port $Port
