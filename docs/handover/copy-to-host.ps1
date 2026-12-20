# Copies the files listed in manifest.json from this repository into your host app's repository, so an assistant such as
# GitHub Copilot only has to wire them in (docs/handover/03-embed-in-your-host-app.md), not write them. MIT licence.
#
#   powershell -ExecutionPolicy Bypass -File docs\handover\copy-to-host.ps1 -HostRepo C:\src\your-app -Into vendor\bimja
#   ... -Groups studio,server        # only some groups (default: studio, server)
#   ... -Groups addin                # the add-in files, for a host that has its own Navisworks add-in
#   ... -DryRun                      # list what would be copied
param(
    [Parameter(Mandatory = $true)][string]$HostRepo,
    [string]$Into = "vendor\bimja",
    [string[]]$Groups = @("studio", "server"),
    [switch]$DryRun
)
$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$manifest = Get-Content (Join-Path $PSScriptRoot "manifest.json") -Raw | ConvertFrom-Json
$dest = Join-Path $HostRepo $Into
$n = 0
foreach ($g in $manifest.groups) {
    if ($Groups -notcontains $g.name) { continue }
    foreach ($f in $g.files) {
        $src = Join-Path $root $f.path; $dst = Join-Path $dest $f.path
        if (-not (Test-Path $src)) { throw "missing in this repository: $($f.path)" }
        if ($DryRun) { Write-Host "would copy $($f.path) -> $dst"; $n++; continue }
        New-Item -ItemType Directory -Force -Path (Split-Path $dst) | Out-Null
        Copy-Item $src $dst -Force; $n++
    }
}
$commit = (git -C $root rev-parse --short HEAD) 2>$null
if (-not $DryRun) { Set-Content -Path (Join-Path $dest "BIMJA-VERSION.txt") -Value "Copied from BIMja Render $commit on $(Get-Date -Format s) (groups: $($Groups -join ', '))" }
Write-Host "$n files $(if ($DryRun) { 'to copy' } else { 'copied' }) into $dest"
