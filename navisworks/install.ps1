# Builds the BIMja add-in for Navisworks and installs it for this Windows user. No administrator rights needed.
# MIT licence, see LICENSE.
#
#   .\navisworks\install.ps1                          # Navisworks Manage 2026
#   .\navisworks\install.ps1 -Version 2025            # another version
#   .\navisworks\install.ps1 -Product Simulate
#   .\navisworks\install.ps1 -Uninstall
#   .\navisworks\install.ps1 -SkipBuild -DllPath C:\path\BIMja.RenderStudio.dll   # install a DLL built elsewhere
#
# From a zip download with no .NET SDK, use INSTALL-NAVISWORKS-ADDIN.cmd at the top of the folder instead: it detects
# Navisworks, removes older copies of the add-in, compiles with the C# compiler package when there is no SDK, and then
# calls this script.
#
# It installs an Autodesk application bundle, the per-user place Navisworks loads add-ins from:
#   %APPDATA%\Autodesk\ApplicationPlugins\BIMja.RenderStudio.bundle\
#       PackageContents.xml                       which Navisworks release loads which DLL
#       Contents\v23\BIMja.RenderStudio.dll       v23 = Navisworks 2026 (release number = year - 2003)
# Earlier versions of this script copied BIMja.NavisworksBridge.dll to
#   %APPDATA%\Autodesk Navisworks <Product> <Version>\Plugins\BIMja.NavisworksBridge\
# That folder is removed here, so the old and the new add-in never load together.
# The Autodesk DLLs are referenced from your Navisworks install and are never copied.
param(
    [string]$Version = "2026",
    [ValidateSet("Manage", "Simulate")][string]$Product = "Manage",
    [string]$NavisworksDir,
    # For tests: a stand-in for %APPDATA%.
    [string]$AppDataRoot,
    [switch]$SkipBuild,
    [string]$DllPath,
    [switch]$Uninstall
)
$ErrorActionPreference = "Stop"
$name = "BIMja.RenderStudio"
$oldName = "BIMja.NavisworksBridge"
if ($Version -notmatch '^\d{4}$') { throw "-Version must be a year, for example 2026." }
$series = [int]$Version - 2003
if (-not $AppDataRoot) {
    if (-not $env:APPDATA) { throw "APPDATA is not set. Run this on Windows, or pass -AppDataRoot." }
    $AppDataRoot = $env:APPDATA
}
$bundle = Join-Path $AppDataRoot "Autodesk\ApplicationPlugins\$name.bundle"
$target = Join-Path $bundle "Contents\v$series"
$legacy = Join-Path $AppDataRoot "Autodesk Navisworks $Product $Version\Plugins\$oldName"

if (Get-Process -Name "Roamer" -ErrorAction SilentlyContinue) {
    throw "Navisworks is running. Close it first, so the add-in can be replaced."
}

# PackageContents.xml lists every Contents\v<NN> folder that holds the DLL: one <Components> block per Navisworks release.
function Write-PackageContents {
    $blocks = @()
    $folders = @(Get-ChildItem -LiteralPath (Join-Path $bundle "Contents") -Directory -Filter "v*" -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^v\d+$' -and (Test-Path (Join-Path $_.FullName "$name.dll")) } | Sort-Object Name)
    foreach ($f in $folders) {
        $n = [int]$f.Name.Substring(1)
        $blocks += "  <Components Description=`"Navisworks $($n + 2003)`">"
        $blocks += "    <RuntimeRequirements OS=`"Win64`" Platform=`"NAVMAN|NAVSIM`" SeriesMin=`"Nw$n`" SeriesMax=`"Nw$n`" />"
        $blocks += "    <ComponentEntry AppName=`"$name`" AppType=`"ManagedPlugin`" ModuleName=`"./Contents/v$n/$name.dll`" />"
        $blocks += "  </Components>"
    }
    $xml = @(
        '<?xml version="1.0" encoding="utf-8"?>',
        '<ApplicationPackage SchemaVersion="1.0" AutodeskProduct="Navisworks" ProductType="Application" Name="BIMja Render Studio" Description="Export the Navisworks selection to the BIMja rendering studio" AppVersion="0.2.0" FriendlyVersion="0.2.0" ProductCode="{6A7D7C5E-2B1F-4B7A-9C55-B1A7A0D26F01}" UpgradeCode="{C0E1B7F4-83A2-4C0D-A0D3-5E8F0B1D2A02}">',
        '  <CompanyDetails Name="BIMja" Url="https://github.com/2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-" />'
    ) + $blocks + '</ApplicationPackage>'
    Set-Content -LiteralPath (Join-Path $bundle "PackageContents.xml") -Value $xml -Encoding UTF8
    return $folders.Count
}

if ($Uninstall) {
    $any = $false
    if (Test-Path $target) { Remove-Item $target -Recurse -Force; Write-Host "Removed $target"; $any = $true }
    if (Test-Path $legacy) { Remove-Item $legacy -Recurse -Force; Write-Host "Removed $legacy"; $any = $true }
    if (Test-Path $bundle) { if ((Write-PackageContents) -eq 0) { Remove-Item $bundle -Recurse -Force; Write-Host "Removed $bundle" } }
    if (-not $any) { Write-Host "Not installed for Navisworks $Product $Version" }
    return
}

$project = Join-Path $PSScriptRoot "src\BIMja.NavisworksBridge.csproj"
$out = Join-Path $PSScriptRoot "src\bin\Release\net48"
if (-not $SkipBuild) {
    if (-not $NavisworksDir) {
        if (-not $env:ProgramFiles) { throw "ProgramFiles is not set. Run this on Windows, or pass -NavisworksDir." }
        $NavisworksDir = Join-Path $env:ProgramFiles "Autodesk\Navisworks $Product $Version"
    }
    if (-not (Test-Path (Join-Path $NavisworksDir "Autodesk.Navisworks.Api.dll"))) {
        throw "Navisworks API DLLs not found in '$NavisworksDir'. Pass -Version and -Product, or -NavisworksDir."
    }
    if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) {
        throw "The .NET SDK is not installed. Install the .NET SDK 8 or later, then run this again."
    }
    dotnet build $project -c Release "-p:NavisworksDir=$NavisworksDir" -o $out
    if ($LASTEXITCODE -ne 0) { throw "The build failed (see the messages above)." }
}

$dll = if ($DllPath) { $DllPath } else { Join-Path $out "$name.dll" }
if (-not (Test-Path $dll)) { throw "Not built yet: $dll" }
$out = Split-Path $dll -Parent
if (Test-Path $legacy) { Remove-Item $legacy -Recurse -Force; Write-Host "Removed the earlier add-in: $legacy" }
if (Test-Path $target) { Remove-Item $target -Recurse -Force }
New-Item -ItemType Directory -Force -Path $target | Out-Null
Copy-Item $dll $target -Force
$pdb = Join-Path $out "$name.pdb"
if (Test-Path $pdb) { Copy-Item $pdb $target -Force }
Write-PackageContents | Out-Null
# Files copied from a download can be marked as coming from the internet, and Navisworks then won't load them.
if ($env:OS -eq "Windows_NT") { Get-ChildItem $bundle -Recurse -File | Unblock-File }

Write-Host ""
Write-Host "Installed $name for Navisworks $Version in $bundle"
Write-Host "Next:"
Write-Host "  1. Start Navisworks $Product $Version. The buttons are on the Tool add-ins tab. 'BIMja: Export .bimja' works on its own."
Write-Host "  2. Open the exported .bimja files in the local rendering studio (START-RENDERING-STUDIO.cmd, or: node bin\bimja-render.mjs studio)."
Write-Host "  Only 'BIMja: Send / Update scene' needs this repository's command line: run 'npm install' and 'npm link' here,"
Write-Host "  or set BIMJA_RENDER_CLI to the full path of bin\bimja-render.mjs, then restart Navisworks."
