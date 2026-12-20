# Builds the BIMja add-in for Navisworks and installs it for this Windows user. No administrator rights needed.
# MIT licence, see LICENSE.
#
#   .\navisworks\install.ps1                          # Navisworks Manage 2025
#   .\navisworks\install.ps1 -Version 2026            # another version
#   .\navisworks\install.ps1 -Product Simulate
#   .\navisworks\install.ps1 -Uninstall
#   .\navisworks\install.ps1 -SkipBuild -DllPath C:\path\BIMja.NavisworksBridge.dll   # install a DLL built elsewhere
#
# From a zip download with no .NET SDK, use INSTALL-NAVISWORKS-ADDIN.cmd at the top of the folder instead: it detects
# Navisworks, compiles with the C# compiler package when there is no SDK, and then calls this script.
#
# It copies BIMja.NavisworksBridge.dll to
#   %APPDATA%\Autodesk Navisworks <Product> <Version>\Plugins\BIMja.NavisworksBridge\
# Navisworks only loads a plug-in from a folder with the same name as its DLL.
# The Autodesk DLLs are referenced from your Navisworks install and are never copied.
param(
    [string]$Version = "2025",
    [ValidateSet("Manage", "Simulate")][string]$Product = "Manage",
    [string]$NavisworksDir,
    [string]$PluginsRoot,
    [switch]$SkipBuild,
    [string]$DllPath,
    [switch]$Uninstall
)
$ErrorActionPreference = "Stop"
$name = "BIMja.NavisworksBridge"
if (-not $PluginsRoot) {
    if (-not $env:APPDATA) { throw "APPDATA is not set. Run this on Windows, or pass -PluginsRoot." }
    $PluginsRoot = Join-Path $env:APPDATA "Autodesk Navisworks $Product $Version\Plugins"
}
$target = Join-Path $PluginsRoot $name

if (Get-Process -Name "Roamer" -ErrorAction SilentlyContinue) {
    throw "Navisworks is running. Close it first, so the add-in can be replaced."
}

if ($Uninstall) {
    if (Test-Path $target) { Remove-Item $target -Recurse -Force; Write-Host "Removed $target" }
    else { Write-Host "Not installed in $target" }
    return
}

$project = Join-Path $PSScriptRoot "src\$name.csproj"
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
New-Item -ItemType Directory -Force -Path $target | Out-Null
Copy-Item $dll $target -Force
$pdb = Join-Path $out "$name.pdb"
if (Test-Path $pdb) { Copy-Item $pdb $target -Force }
# Files copied from a download can be marked as coming from the internet, and Navisworks then won't load them.
if ($env:OS -eq "Windows_NT") { Get-ChildItem $target -File | Unblock-File }

Write-Host ""
Write-Host "Installed $name in $target"
Write-Host "Next:"
Write-Host "  1. Start Navisworks $Product $Version. The buttons are on the Tool add-ins tab. 'BIMja: Export .bimja' works on its own."
Write-Host "  2. Open the exported .bimja files in the local rendering studio (START-RENDERING-STUDIO.cmd, or: node bin\bimja-render.mjs studio)."
Write-Host "  Only 'BIMja: Send / Update scene' needs this repository's command line: run 'npm install' and 'npm link' here,"
Write-Host "  or set BIMJA_RENDER_CLI to the full path of bin\bimja-render.mjs, then restart Navisworks."
