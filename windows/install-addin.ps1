# Installs the BIMja add-in for Navisworks from a plain zip download of this repository. No Git, no clone, no
# administrator rights and no Visual Studio. MIT licence, see LICENSE.
#
# Normally started by double-clicking INSTALL-NAVISWORKS-ADDIN.cmd at the top of the extracted folder. By hand:
#   powershell -ExecutionPolicy Bypass -File windows\install-addin.ps1
#   ... -Version 2026 -Product Manage      only that Navisworks (default: every Navisworks Manage/Simulate found)
#   ... -NavisworksDir "D:\Apps\Navisworks Manage 2026"   Navisworks installed somewhere unusual
#   ... -CompilerPackage C:\Downloads\microsoft.net.compilers.toolset.4.11.0.nupkg   offline compiler package
#   ... -Uninstall                         removes the add-in from every Navisworks version
#
# What it does:
#   1. Removes the "downloaded from the internet" mark from the extracted files (Windows otherwise blocks the DLL),
#      and removes older copies of this add-in from the other folders Navisworks loads plug-ins from (its own folders
#      only; a copy inside another add-in, or one that needs administrator rights, is reported instead).
#   2. Finds Navisworks Manage / Simulate 2022 to 2027 under Program Files.
#   3. Compiles the add-in against that Navisworks (the Autodesk DLLs stay where they are and are never copied):
#      with the .NET SDK if it is installed, otherwise with Microsoft's C# compiler package (Microsoft.Net.Compilers.Toolset
#      from nuget.org, about 10 MB, kept in %LOCALAPPDATA%\BIMja\tools). It asks before downloading it; with no internet,
#      download the .nupkg on another PC and put it in the tools folder, or pass -CompilerPackage.
#   4. Installs it as an Autodesk application bundle, the per-user place Navisworks loads add-ins from:
#      %APPDATA%\Autodesk\ApplicationPlugins\BIMja.RenderStudio.bundle\ (PackageContents.xml + Contents\v<NN>\BIMja.RenderStudio.dll;
#      navisworks\install.ps1 does this step). Every run is a clean reinstall: step 1 removes what was there first.
# Safe to run again: it replaces the add-in with the current version.
param(
    [string]$Version = "",
    [string]$Product = "",
    [string]$NavisworksDir,
    [string]$CompilerPackage,
    [ValidateSet("auto", "dotnet", "csc")][string]$Compiler = "auto",
    [switch]$Yes,
    [switch]$Uninstall,
    [switch]$NoPause,
    # For tests: a stand-in for %APPDATA% (the add-in goes to <PluginsBase>\Autodesk\ApplicationPlugins\BIMja.RenderStudio.bundle)
    # and DLLs to compile against instead of the three Navisworks API DLLs.
    [string]$PluginsBase,
    [string[]]$ApiReferences,
    # For tests: look for older copies of the add-in under these folders instead of the real plug-in locations.
    [string[]]$SearchRoots
)
$ErrorActionPreference = "Stop"
$Root = Split-Path $PSScriptRoot -Parent
$Name = "BIMja.RenderStudio"          # the add-in DLL and bundle (0.2.0 on)
$OldName = "BIMja.NavisworksBridge"    # the DLL of earlier versions, removed wherever Navisworks could load it from
$RoslynVersion = "4.11.0"
# SHA-512 of microsoft.net.compilers.toolset.4.11.0.nupkg as served by nuget.org (checked after every download).
$RoslynSha512 = "af26e52b26f1e7f03bb6d3bdbc919814e45bc2e0d337d8e163cddb82743c3fdeefb12363c14f4bad0284d0d4aa723597ea3a09c923e566ea035b92d78a9f4203"
$RoslynUrl = "https://www.nuget.org/api/v2/package/Microsoft.Net.Compilers.Toolset/$RoslynVersion"

function Say($text) { Write-Host $text }
function Step($text) { Write-Host ""; Write-Host "== $text" -ForegroundColor Cyan }
function Done($code) {
    if (-not $NoPause -and $Host.Name -eq "ConsoleHost" -and [Environment]::UserInteractive) { Write-Host ""; Read-Host "Press Enter to close" | Out-Null }
    exit $code
}
function Ask($question) {
    if ($Yes) { return $true }
    if (-not [Environment]::UserInteractive) { return $false }
    $a = Read-Host "$question [y/N]"; return $a -match '^(y|yes)$'
}

trap {
    Write-Host ""
    Write-Host "STOPPED: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "See 'Troubleshooting' in START-HERE.md. Nothing was changed in Navisworks itself."
    Done 1
}

if ($env:OS -ne "Windows_NT" -and -not $PluginsBase) { throw "This installs a Windows add-in; run it on the Windows PC that has Navisworks." }
$AppData = if ($PluginsBase) { $PluginsBase } else { $env:APPDATA }
if (-not $AppData) { throw "APPDATA is not set." }

Step "BIMja add-in for Navisworks ($(if ($Uninstall) { 'uninstall' } else { 'install' }))"
Say "Folder: $Root"

# 1. Files extracted from a downloaded zip carry a mark that makes Windows and Navisworks refuse them.
if ($env:OS -eq "Windows_NT") {
    Get-ChildItem -LiteralPath $Root -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
}

if (Get-Process -Name "Roamer" -ErrorAction SilentlyContinue) {
    throw "Navisworks is running. Save your work, close Navisworks, then run this again."
}

# 1b. Older copies of this add-in in the other places Navisworks loads plug-ins from. Navisworks loads only one copy, and an
#     older one wins over the one installed here: its buttons show and the new ones (BIMja: Export .bimja) do not.
#     Only this add-in's own folders are removed: a folder named BIMja.NavisworksBridge or BIMja.RenderStudio, or a BIMja*.bundle. A copy that
#     sits inside another add-in's folder is reported, never deleted.
function Find-OldCopies {
    $roots = @()
    if ($SearchRoots) { $roots += $SearchRoots }
    elseif (-not $PluginsBase) {
        foreach ($b in @($env:ProgramFiles, $env:ProgramW6432) | Where-Object { $_ } | Select-Object -Unique) {
            $roots += Get-ChildItem -LiteralPath (Join-Path $b "Autodesk") -Directory -Filter "Navisworks *" -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName "Plugins" }
            $roots += Join-Path $b "Autodesk\ApplicationPlugins"
        }
        if ($env:LOCALAPPDATA) { $roots += Get-ChildItem -LiteralPath $env:LOCALAPPDATA -Directory -Filter "Autodesk Navisworks *" -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName "Plugins" } }
        foreach ($b in @($env:ProgramData, $env:CommonProgramFiles) | Where-Object { $_ }) { $roots += Join-Path $b "Autodesk\ApplicationPlugins" }
    }
    # This user's own folders: the earlier install location (per Navisworks product) and the bundle folder used now.
    $roots += Get-ChildItem -LiteralPath $AppData -Directory -Filter "Autodesk Navisworks *" -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName "Plugins" }
    $roots += Join-Path $AppData "Autodesk\ApplicationPlugins"
    $found = @()
    foreach ($r in $roots | Select-Object -Unique) {
        if (Test-Path -LiteralPath $r) { foreach ($n in $OldName, $Name) { $found += @(Get-ChildItem -LiteralPath $r -Recurse -File -Filter "$n*.dll" -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }) } }
    }
    return @($found | Sort-Object -Unique)
}
$script:OldLeft = @(); $script:OldRemoved = 0
function Remove-OldCopies {
    $old = @(Find-OldCopies)
    if ($old.Count -eq 0) { return }
    Step "Removing what is installed now (clean reinstall)"
    foreach ($dll in $old) {
        if (-not (Test-Path -LiteralPath $dll)) { continue }   # went with a folder removed just before
        $dir = Split-Path $dll -Parent
        $bundle = $null; $d = $dir
        while ($d) { if ((Split-Path $d -Leaf) -like "BIMja*.bundle") { $bundle = $d; break }; $up = Split-Path $d -Parent; if ($up -eq $d) { break }; $d = $up }
        $target = if ($bundle) { $bundle } elseif (@($Name, $OldName) -contains (Split-Path $dir -Leaf)) { $dir } else { $null }
        if (-not $target) {
            Say "Found inside another add-in's folder, left in place: $dll"
            $script:OldLeft += "$dll (inside another add-in: remove or update that add-in)"
            continue
        }
        try { Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction Stop; Say "Removed: $target"; $script:OldRemoved++ }
        catch {
            Say "Could not remove $target ($($_.Exception.Message))"
            $script:OldLeft += "$target (needs administrator rights: ask IT to delete this folder)"
        }
    }
}
if ($Uninstall) {
    Remove-OldCopies
    if ($script:OldRemoved -eq 0) { Say "The add-in was not installed for this Windows user." } else { Say "Done. Start Navisworks again; the BIMja buttons are gone." }
    if ($script:OldLeft.Count -gt 0) { Say ""; Say "Still on this PC (BIMja buttons from these can remain):"; $script:OldLeft | ForEach-Object { Say "  $_" } }
    Done 0
}

# 2. Find Navisworks.
function Find-Navisworks {
    $list = @()
    if ($NavisworksDir) {
        $m = [regex]::Match((Split-Path $NavisworksDir -Leaf), 'Navisworks (Manage|Simulate) (\d{4})')
        $p = if ($Product) { $Product } elseif ($m.Success) { $m.Groups[1].Value } else { "" }
        $v = if ($Version) { $Version } elseif ($m.Success) { $m.Groups[2].Value } else { "" }
        if (-not $p -or -not $v) { throw "Could not tell the product and version from '$NavisworksDir'. Add -Product Manage -Version 2026 (for example)." }
        $list += [pscustomobject]@{ Product = $p; Version = $v; Dir = $NavisworksDir }
        return $list
    }
    $bases = @($env:ProgramFiles, $env:ProgramW6432) | Where-Object { $_ } | Select-Object -Unique
    foreach ($b in $bases) { foreach ($p in "Manage", "Simulate") { foreach ($v in 2027..2022) {
        $d = Join-Path $b "Autodesk\Navisworks $p $v"
        if (Test-Path (Join-Path $d "Autodesk.Navisworks.Api.dll")) { $list += [pscustomobject]@{ Product = $p; Version = "$v"; Dir = $d } }
    } } }
    if ($Product) { $list = @($list | Where-Object { $_.Product -eq $Product }) }
    if ($Version) { $list = @($list | Where-Object { $_.Version -eq $Version }) }
    return $list
}
$targets = @(Find-Navisworks)
if ($targets.Count -eq 0) {
    throw "No Navisworks Manage or Simulate found under Program Files$(if ($Version -or $Product) { " for $Product $Version" }). If it is installed elsewhere, run: powershell -ExecutionPolicy Bypass -File windows\install-addin.ps1 -NavisworksDir `"<its folder>`""
}
foreach ($t in $targets) {
    if (-not $ApiReferences) {
        foreach ($f in "Autodesk.Navisworks.Api.dll", "Autodesk.Navisworks.ComApi.dll", "Autodesk.Navisworks.Interop.ComApi.dll") {
            if (-not (Test-Path (Join-Path $t.Dir $f))) { throw "$f is missing in $($t.Dir). Repair Navisworks, or pass -NavisworksDir." }
        }
    }
    Say "Found Navisworks $($t.Product) $($t.Version): $($t.Dir)"
}

# 3. A compiler.
function Have-DotnetSdk {
    if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) { return $false }
    $sdks = & dotnet --list-sdks 2>$null
    return ($LASTEXITCODE -eq 0 -and $sdks)
}
function Get-Csc {
    $cacheRoot = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "BIMja\tools" } else { Join-Path $Root "tools\.cache" }
    $cache = Join-Path $cacheRoot "roslyn-$RoslynVersion"
    $csc = Join-Path $cache "tasks\net472\csc.exe"
    if (Test-Path $csc) { return $csc }

    $pkg = $CompilerPackage
    if (-not $pkg) {
        $local = Get-ChildItem -LiteralPath (Join-Path $Root "tools") -Filter "microsoft.net.compilers.toolset*.nupkg" -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
        if ($local) { $pkg = $local.FullName }
    }
    $downloaded = $false
    if (-not $pkg) {
        Say ""
        Say "There is no .NET SDK on this PC, so the add-in is compiled with Microsoft's C# compiler package"
        Say "(Microsoft.Net.Compilers.Toolset $RoslynVersion, about 10 MB, from nuget.org). It is kept in $cacheRoot"
        Say "and nothing else is installed."
        if (-not (Ask "Download it now?")) {
            throw "No compiler. Either allow the download, or download $RoslynUrl on any PC, put the .nupkg file in the 'tools' folder here, and run this again."
        }
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        try { [System.Net.WebRequest]::DefaultWebProxy.Credentials = [System.Net.CredentialCache]::DefaultNetworkCredentials } catch { }
        $pkg = Join-Path ([IO.Path]::GetTempPath()) "microsoft.net.compilers.toolset.$RoslynVersion.nupkg"
        Say "Downloading $RoslynUrl"
        $old = $ProgressPreference; $ProgressPreference = "SilentlyContinue"
        try { Invoke-WebRequest -Uri $RoslynUrl -OutFile $pkg -UseBasicParsing }
        catch { throw "The download failed ($($_.Exception.Message)). Download $RoslynUrl in a browser, put the file in the 'tools' folder here, and run this again." }
        finally { $ProgressPreference = $old }
        $downloaded = $true
    }
    if (-not (Test-Path $pkg)) { throw "Compiler package not found: $pkg" }
    $hash = (Get-FileHash -LiteralPath $pkg -Algorithm SHA512).Hash.ToLowerInvariant()
    if ($RoslynSha512 -and (Split-Path $pkg -Leaf) -match [regex]::Escape($RoslynVersion) -and $hash -ne $RoslynSha512) {
        throw "The compiler package does not match the expected checksum. Delete $pkg and download it again from nuget.org."
    }
    Say "Compiler package: $pkg"
    Say "  SHA-512 $hash"

    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("bimja-roslyn-" + [guid]::NewGuid().ToString("N"))
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($pkg, $tmp)
    if (-not (Test-Path (Join-Path $tmp "tasks\net472\csc.exe"))) { Remove-Item $tmp -Recurse -Force; throw "That package has no tasks\net472\csc.exe. Use Microsoft.Net.Compilers.Toolset $RoslynVersion." }
    New-Item -ItemType Directory -Force -Path $cacheRoot | Out-Null
    if (Test-Path $cache) { Remove-Item $cache -Recurse -Force }
    Move-Item $tmp $cache
    if ($downloaded) { Remove-Item $pkg -Force -ErrorAction SilentlyContinue }
    if ($env:OS -eq "Windows_NT") { Get-ChildItem -LiteralPath $cache -Recurse -File | Unblock-File -ErrorAction SilentlyContinue }
    return $csc
}
function Build-WithCsc($csc, $t, $outDir) {
    $fw = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319"
    if (-not (Test-Path (Join-Path $fw "mscorlib.dll"))) { throw ".NET Framework 4.8 (64-bit) was not found in $fw. Navisworks needs it too; repair Windows Update or ask IT." }
    $api = if ($ApiReferences) { $ApiReferences } else { "Autodesk.Navisworks.Api.dll", "Autodesk.Navisworks.ComApi.dll", "Autodesk.Navisworks.Interop.ComApi.dll" | ForEach-Object { Join-Path $t.Dir $_ } }
    $framework = "System.dll", "System.Core.dll", "System.Data.dll", "System.Drawing.dll", "System.Numerics.dll", "System.Xml.dll", "System.Xml.Linq.dll",
        "System.Runtime.Serialization.dll", "Microsoft.CSharp.dll", "System.IO.Compression.dll", "System.IO.Compression.FileSystem.dll",
        "System.Windows.Forms.dll", "UIAutomationClient.dll", "UIAutomationTypes.dll", "WindowsBase.dll"
    $src = Get-ChildItem -LiteralPath (Join-Path $Root "navisworks\src") -Recurse -Filter "*.cs" | Where-Object { $_.FullName -notmatch '\\(bin|obj)\\' } | ForEach-Object { $_.FullName }
    if (-not $src) { throw "The add-in's source (navisworks\src) is missing from this folder. Extract the whole zip." }
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
    $info = Join-Path $outDir "AssemblyInfo.g.cs"
    Set-Content -LiteralPath $info -Encoding UTF8 -Value '[assembly: System.Reflection.AssemblyVersion("0.2.0.0")] [assembly: System.Reflection.AssemblyFileVersion("0.2.0.0")] [assembly: System.Reflection.AssemblyTitle("BIMja add-in for Navisworks")]'
    $dll = Join-Path $outDir "$Name.dll"
    $rsp = @("/nologo", "/target:library", "/platform:x64", "/langversion:9.0", "/optimize+", "/deterministic", "/debug:portable",
        "/nowarn:1701,1702", "/lib:`"$fw`"", "/lib:`"$(Join-Path $fw 'WPF')`"", "/out:`"$dll`"")
    $rsp += $framework | ForEach-Object { "/r:$_" }
    $rsp += $api | ForEach-Object { "/r:`"$_`"" }
    $rsp += $info, $src | ForEach-Object { $_ } | ForEach-Object { "`"$_`"" }
    $rspFile = Join-Path $outDir "build.rsp"
    Set-Content -LiteralPath $rspFile -Encoding ASCII -Value $rsp
    & $csc /noconfig "@$rspFile" | Out-Host   # /noconfig only counts on the command line
    if ($LASTEXITCODE -ne 0) { throw "Compiling the add-in for Navisworks $($t.Product) $($t.Version) failed (messages above)." }
    return $dll
}

$useDotnet = switch ($Compiler) { "dotnet" { $true } "csc" { $false } default { Have-DotnetSdk } }
if ($Compiler -eq "dotnet" -and -not (Have-DotnetSdk)) { throw "-Compiler dotnet was asked for, but no .NET SDK is installed." }
$csc = $null
if (-not $useDotnet) { Step "Compiler"; $csc = Get-Csc; Say "Using $csc" } else { Say "Using the .NET SDK (dotnet)." }

# 4. Clean reinstall: remove every copy of the add-in Navisworks could load, then build and install for each Navisworks found.
Remove-OldCopies
$installer = Join-Path $Root "navisworks\install.ps1"
$ok = @()
foreach ($t in $targets) {
    Step "Navisworks $($t.Product) $($t.Version)"
    $common = @{ Version = $t.Version; Product = $t.Product }
    if ($PluginsBase) { $common.AppDataRoot = $PluginsBase }
    if ($useDotnet) {
        & $installer @common -NavisworksDir $t.Dir
    } else {
        $outDir = Join-Path $Root "navisworks\build\$($t.Product)-$($t.Version)"
        $dll = Build-WithCsc $csc $t $outDir
        Say "Compiled $dll"
        & $installer @common -SkipBuild -DllPath $dll
    }
    $ok += "$($t.Product) $($t.Version)"
}

Step "Finished"
Say "The add-in is installed for: $($ok -join ', ')"
Say ""
Say "Next:"
Say "  1. Start Navisworks and open your model. The buttons are on the 'Tool add-ins' tab: BIMja: Export .bimja."
Say "  2. Select what to export (or nothing for the whole model), press BIMja: Export .bimja, and choose"
Say "     Yes = one file per loaded model (batches) or No = one file for everything."
Say "  3. Double-click START-RENDERING-STUDIO.cmd in this folder and open the .bimja files in the studio."
Say ""
Say "The 'Tool add-ins' tab is at the right end of the Navisworks ribbon; there is no separate BIMja tab."
Say "You should see four buttons: BIMja: Connect, BIMja: Export .bimja, BIMja: Send / Update scene, BIMja: Render view."
Say "If any is missing, keep Navisworks open and double-click CHECK-NAVISWORKS-ADDIN.cmd."
if ($script:OldLeft.Count -gt 0) {
    Write-Host ""
    Write-Host "ATTENTION: an older copy of the add-in is still on this PC and Navisworks may load it instead of the new one:" -ForegroundColor Yellow
    $script:OldLeft | ForEach-Object { Write-Host "  $_" -ForegroundColor Yellow }
    Write-Host "Until it is gone, 'BIMja: Export .bimja' can be missing from the Tool add-ins tab." -ForegroundColor Yellow
}
Done 0
