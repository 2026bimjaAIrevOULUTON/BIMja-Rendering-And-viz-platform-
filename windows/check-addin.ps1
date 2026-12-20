# Says whether Navisworks has loaded the BIMja add-in, and where its buttons are. Changes nothing. MIT licence, see LICENSE.
#
# Normally started by double-clicking CHECK-NAVISWORKS-ADDIN.cmd at the top of the extracted folder, with Navisworks open.
# It looks at: the installed bundle (%APPDATA%\Autodesk\ApplicationPlugins\BIMja.RenderStudio.bundle\),
# whether Navisworks is running, the add-in's load log and bridge file in %LOCALAPPDATA%\BIMja, and whether the add-in
# answers on this PC (GET /api/ping, which needs no token). The token is never read out or printed.
param(
    [switch]$NoPause,
    # For tests: stand-ins for %APPDATA% and %LOCALAPPDATA%.
    [string]$PluginsBase,
    [string]$DataBase
)
$ErrorActionPreference = "Stop"
$Name = "BIMja.RenderStudio"
function Say($text) { Write-Host $text }
function Step($text) { Write-Host ""; Write-Host "== $text" -ForegroundColor Cyan }
function Done($code) {
    if (-not $NoPause -and $Host.Name -eq "ConsoleHost" -and [Environment]::UserInteractive) { Write-Host ""; Read-Host "Press Enter to close" | Out-Null }
    exit $code
}
trap { Write-Host ""; Write-Host "STOPPED: $($_.Exception.Message)" -ForegroundColor Red; Done 1 }

$appData = if ($PluginsBase) { $PluginsBase } else { $env:APPDATA }
$local = if ($DataBase) { $DataBase } else { $env:LOCALAPPDATA }
if (-not $appData -or -not $local) { throw "APPDATA / LOCALAPPDATA are not set. Run this on Windows." }
$data = Join-Path $local "BIMja"

Step "BIMja add-in for Navisworks (check)"

# 1. Installed?
$bundle = Join-Path $appData "Autodesk\ApplicationPlugins\$Name.bundle"
$installed = @(Get-ChildItem -LiteralPath (Join-Path $bundle "Contents") -Directory -Filter "v*" -ErrorAction SilentlyContinue | ForEach-Object {
    $dll = Join-Path $_.FullName "$Name.dll"
    if ((Test-Path -LiteralPath $dll) -and $_.Name -match '^v(\d+)$') { [pscustomobject]@{ For = "Navisworks $([int]$Matches[1] + 2003)"; Dll = Get-Item -LiteralPath $dll } }
})
if ($installed.Count -gt 0 -and -not (Test-Path -LiteralPath (Join-Path $bundle "PackageContents.xml"))) { Say "Installed:  the bundle has no PackageContents.xml; run INSTALL-NAVISWORKS-ADDIN.cmd again."; $installed = @() }
if ($installed.Count -eq 0) { Say "Installed:  no. Close Navisworks and double-click INSTALL-NAVISWORKS-ADDIN.cmd first." }
else { foreach ($i in $installed) { Say ("Installed:  yes, for {0} (built {1:yyyy-MM-dd HH:mm})" -f $i.For, $i.Dll.LastWriteTime) } }
# The BIMja ribbon tab needs its layout and icons next to the DLL.
$tabFiles = $true
foreach ($i in $installed) {
    $d = $i.Dll.DirectoryName
    $have = (Test-Path -LiteralPath (Join-Path $d "en-US\BIMjaRibbon.xaml")) -and (Test-Path -LiteralPath (Join-Path $d "BIMjaConnect_32.ico"))
    if (-not $have) { $tabFiles = $false }
    Say ("BIMja tab:  {0} for {1}" -f $(if ($have) { "layout and icons are in place" } else { "layout or icons are MISSING (run INSTALL-NAVISWORKS-ADDIN.cmd again)" }), $i.For)
}

# 2. Navisworks running?
$roamer = @(Get-Process -Name "Roamer" -ErrorAction SilentlyContinue)
if ($roamer.Count -gt 0) { Say ("Navisworks: running since {0:HH:mm}" -f ($roamer | Sort-Object StartTime | Select-Object -First 1).StartTime) } else { Say "Navisworks: not running" }

# 2b. Which copy of the add-in is Navisworks using? An older copy somewhere else (the Navisworks program folder, an
#     ApplicationPlugins bundle, another add-in that ships it) wins over the one just installed, and shows old buttons.
$loadedFrom = @()
foreach ($p in $roamer) { try { $loadedFrom += @($p.Modules | Where-Object { $_.ModuleName -like "BIMja*.dll" } | ForEach-Object { $_.FileName }) } catch { } }
$loadedFrom = @($loadedFrom | Sort-Object -Unique)
$expected = @($installed | ForEach-Object { $_.Dll.FullName })
$foreign = @($loadedFrom | Where-Object { $expected -notcontains $_ })
foreach ($f in $loadedFrom) { Say ("In use:     {0} (built {1:yyyy-MM-dd HH:mm})" -f $f, (Get-Item -LiteralPath $f).LastWriteTime) }
# Other copies on disk, loaded or not
$places = @()
if ($env:ProgramFiles) { $places += Get-ChildItem -LiteralPath (Join-Path $env:ProgramFiles "Autodesk") -Directory -Filter "Navisworks *" -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName "Plugins" } }
if (-not $PluginsBase) { foreach ($b in $env:ProgramData, $env:ProgramFiles) { if ($b) { $places += Join-Path $b "Autodesk\ApplicationPlugins" } } }
$places += Join-Path $appData "Autodesk\ApplicationPlugins"
$places += Get-ChildItem -LiteralPath $appData -Directory -Filter "Autodesk Navisworks *" -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName "Plugins" }
$copies = @()
foreach ($pl in $places) { if (Test-Path -LiteralPath $pl) { $copies += @(Get-ChildItem -LiteralPath $pl -Recurse -Filter "BIMja*.dll" -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }) } }
$copies = @($copies | Where-Object { $expected -notcontains $_ } | Sort-Object -Unique)
foreach ($c in $copies) { Say ("Other copy: {0} (built {1:yyyy-MM-dd HH:mm})" -f $c, (Get-Item -LiteralPath $c).LastWriteTime) }

# 3. Did Navisworks load the add-in? (the add-in writes one log line each time it loads)
$log = Join-Path $data "navisworks-addin.log"
$lastLoad = $null
if (Test-Path -LiteralPath $log) { $lastLoad = Get-Content -LiteralPath $log -Tail 1 }
if ($lastLoad) { Say "Last load:  $lastLoad" } else { Say "Last load:  none recorded" }

# 4. Does it answer? The bridge file holds a token: only its url and pid are used here.
$bridge = Join-Path $data "navisworks-bridge.json"
$answers = $false; $bridgeNote = "no bridge file (the add-in writes it when Navisworks loads it)"
if (Test-Path -LiteralPath $bridge) {
    try {
        $j = Get-Content -LiteralPath $bridge -Raw | ConvertFrom-Json
        $alive = $false; if ($j.pid) { $alive = [bool](Get-Process -Id $j.pid -ErrorAction SilentlyContinue) }
        if (-not $alive) { $bridgeNote = "the bridge file is left over from a Navisworks that has closed" }
        elseif ($j.url -notmatch '^http://127\.0\.0\.1:\d+/?$') { $bridgeNote = "the bridge file has an unexpected address" }
        else {
            try {
                $r = Invoke-WebRequest -Uri ($j.url.TrimEnd('/') + "/api/ping") -UseBasicParsing -TimeoutSec 5
                if ($r.StatusCode -eq 200 -and $r.Content -match 'bimja-navisworks-bridge') { $answers = $true; $bridgeNote = "answers at $($j.url) (this PC only)" }
                else { $bridgeNote = "something else answers at $($j.url)" }
            } catch { $bridgeNote = "no answer at $($j.url): $($_.Exception.Message)" }
        }
    } catch { $bridgeNote = "the bridge file could not be read" }
}
Say "Add-in:     $bridgeNote"

# 5. What it means
Step "Result"
$code = 0
if ($installed.Count -eq 0) { Say "The add-in is not installed for this Windows user."; $code = 1 }
elseif ($roamer.Count -eq 0) { Say "Start Navisworks, open a model, and run this check again." }
elseif ($foreign.Count -gt 0) {
    $code = 1
    Say "Navisworks is using ANOTHER copy of the BIMja add-in, not the one this folder installed:"
    foreach ($f in $foreign) { Say "  $f" }
    Say "That copy is older or comes with another add-in, so the BIMja tab can be missing or show old buttons."
    Say "Close Navisworks, remove that copy (its whole folder; a copy under Program Files needs IT or administrator"
    Say "rights), start Navisworks and run this check again."
}
elseif ($answers) {
    Say "Navisworks has loaded the add-in."
    Say "Its buttons are on the 'BIMja' tab of the Navisworks ribbon:"
    Say "  Connect, Export BIMja, Send / Update, Project"
    Say "If there is no BIMja tab, the same four buttons are on the 'Tool add-ins' tab (the last tabs on the right;"
    Say "Navisworks may call it 'Tool add-ins 1'). Seeing them there AND on the BIMja tab is harmless: report it."
    if (-not $tabFiles) { Say "The BIMja tab's files are missing (see 'BIMja tab' above): close Navisworks and run INSTALL-NAVISWORKS-ADDIN.cmd again." }
    Say "If the buttons are old or missing, Navisworks is running an older add-in: close every Navisworks window, run"
    Say "INSTALL-NAVISWORKS-ADDIN.cmd again, start Navisworks and run this check again."
    if ($copies.Count -gt 0) { Say "Note: other copies of the add-in exist on this PC (listed above). If the buttons are wrong, remove them." }
} else {
    $code = 1
    $since = ($roamer | Sort-Object StartTime | Select-Object -First 1).StartTime
    $loadedNow = $false
    if ($lastLoad -and $lastLoad -match '^(\S+) ') { try { $loadedNow = ([datetime]::Parse($Matches[1]).ToLocalTime() -ge $since.AddSeconds(-5)) } catch { } }
    if ($loadedNow) {
        Say "Navisworks loaded the add-in, but its local connection is not answering (see 'Last load' above)."
        Say "The buttons should still be on the 'BIMja' tab (or 'Tool add-ins'). Restart Navisworks; if it stays like this, report the lines above."
    } else {
        Say "Navisworks is running but has NOT loaded the add-in."
        Say "Try, in this order:"
        Say "  1. Close every Navisworks window, start it again, then run this check again."
        Say "     (An add-in installed while Navisworks was open only loads at the next start.)"
        Say "  2. Check the installed version above matches the Navisworks you opened (Manage or Simulate, and the year)."
        Say "  3. If it still does not load, report the lines above. They hold no token and no model names."
    }
}
Done $code
