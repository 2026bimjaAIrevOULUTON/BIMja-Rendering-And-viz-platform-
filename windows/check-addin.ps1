# Says whether Navisworks has loaded the BIMja add-in, and where its buttons are. Changes nothing. MIT licence, see LICENSE.
#
# Normally started by double-clicking CHECK-NAVISWORKS-ADDIN.cmd at the top of the extracted folder, with Navisworks open.
# It looks at: the installed DLL (%APPDATA%\Autodesk Navisworks <Product> <Version>\Plugins\BIMja.NavisworksBridge\),
# whether Navisworks is running, the add-in's load log and bridge file in %LOCALAPPDATA%\BIMja, and whether the add-in
# answers on this PC (GET /api/ping, which needs no token). The token is never read out or printed.
param(
    [switch]$NoPause,
    # For tests: stand-ins for %APPDATA% and %LOCALAPPDATA%.
    [string]$PluginsBase,
    [string]$DataBase
)
$ErrorActionPreference = "Stop"
$Name = "BIMja.NavisworksBridge"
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
$installed = @(Get-ChildItem -LiteralPath $appData -Directory -Filter "Autodesk Navisworks *" -ErrorAction SilentlyContinue | ForEach-Object {
    $dll = Join-Path $_.FullName "Plugins\$Name\$Name.dll"
    if (Test-Path -LiteralPath $dll) { [pscustomobject]@{ For = $_.Name -replace '^Autodesk ', ''; Dll = Get-Item -LiteralPath $dll } }
})
if ($installed.Count -eq 0) { Say "Installed:  no. Close Navisworks and double-click INSTALL-NAVISWORKS-ADDIN.cmd first." }
else { foreach ($i in $installed) { Say ("Installed:  yes, for {0} (built {1:yyyy-MM-dd HH:mm})" -f $i.For, $i.Dll.LastWriteTime) } }

# 2. Navisworks running?
$roamer = @(Get-Process -Name "Roamer" -ErrorAction SilentlyContinue)
if ($roamer.Count -gt 0) { Say ("Navisworks: running since {0:HH:mm}" -f ($roamer | Sort-Object StartTime | Select-Object -First 1).StartTime) } else { Say "Navisworks: not running" }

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
elseif ($answers) {
    Say "Navisworks has loaded the add-in."
    Say "Its buttons are on the 'Tool add-ins' tab of the Navisworks ribbon (the last tabs on the right, after 'Render'"
    Say "and 'BIM 360'; Navisworks may call it 'Tool add-ins 1'):"
    Say "  BIMja: Connect, BIMja: Send / Update scene, BIMja: Export .bimja, BIMja: Render view"
    Say "There is no separate 'BIMja' tab yet. If the 'Tool add-ins' tab is missing while this says loaded, report that."
} else {
    $code = 1
    $since = ($roamer | Sort-Object StartTime | Select-Object -First 1).StartTime
    $loadedNow = $false
    if ($lastLoad -and $lastLoad -match '^(\S+) ') { try { $loadedNow = ([datetime]::Parse($Matches[1]).ToLocalTime() -ge $since.AddSeconds(-5)) } catch { } }
    if ($loadedNow) {
        Say "Navisworks loaded the add-in, but its local connection is not answering (see 'Last load' above)."
        Say "The buttons should still be on the 'Tool add-ins' tab. Restart Navisworks; if it stays like this, report the lines above."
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
