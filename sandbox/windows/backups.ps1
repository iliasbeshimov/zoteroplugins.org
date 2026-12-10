<#
Zotero Atlas's restore points on Windows: the same end-to-end run as the Linux sandbox
(sandbox/backups/): a restore point before a plugin install and an update, damage, restore, undo,
a crash in mid-restore, and here also a PDF held open by another program during a restore. Starts
Zotero with Atlas and the test driver (sandbox/backups/driver/) in a new profile and data folder,
starts it again when the driver kills it, and holds a file open when the driver asks. Every check
goes to <Out>\results\log.jsonl; summary.json counts them.

  pwsh sandbox/windows/backups.ps1 -Zotero C:\zotero\zotero.exe -Xpi zotero-atlas-1.8.3.xpi -Out out

With -Upgrade, an existing user's update instead: the released .xpi (zotero-atlas/site/) installed
first, then -Xpi installed over it while Zotero runs.
#>
param(
  [Parameter(Mandatory)] [string] $Zotero,
  [Parameter(Mandatory)] [string] $Xpi,
  [Parameter(Mandatory)] [string] $Out,
  [int] $Minutes = 30,
  [switch] $Upgrade
)
$ErrorActionPreference = 'Stop'
$Out = [IO.Path]::GetFullPath($Out)
$P = Join-Path $Out 'profile'
$D = Join-Path $Out 'Zotero'
$R = Join-Path $Out 'results'
$T = Join-Path $Out 'tmp'
$X = Join-Path $Out 'xpi'
foreach ($dir in $P, $D, $R, $T, $X, (Join-Path $P 'extensions')) { New-Item -ItemType Directory -Force $dir | Out-Null }
python (Join-Path $PSScriptRoot '..\backups\make_xpis.py') $X
if ($LASTEXITCODE) { throw 'make_xpis.py failed' }

$js = { param($s) $s -replace '\\', '\\' }
[IO.File]::WriteAllText((Join-Path $P 'user.js'), @"
user_pref("extensions.zotero.dataDir", "$(& $js $D)");
user_pref("extensions.zotero.useDataDir", true);
user_pref("extensions.zotero.firstRun2", false);
user_pref("extensions.zotero.firstRunGuidance", false);
user_pref("extensions.zotero.automaticScraperUpdates", false);
user_pref("extensions.zotero.sync.autoSync", false);
user_pref("extensions.zotero.httpServer.enabled", false);
user_pref("extensions.zotero.reportTranslationFailure", false);
user_pref("extensions.zotero-atlas.updates", "off");
user_pref("extensions.zotero-atlas.usage", "no");
user_pref("network.dns.localDomains", "zoteroatlas.com");
user_pref("extensions.autoDisableScopes", 0);
user_pref("extensions.enabledScopes", 15);
user_pref("extensions.update.enabled", false);
user_pref("app.update.enabled", false);
user_pref("app.update.auto", false);
user_pref("app.update.disabledForTesting", true);
user_pref("toolkit.telemetry.enabled", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("extensions.bt.results", "$(& $js $R)");
user_pref("extensions.bt.xpi", "$(& $js $X)");
user_pref("extensions.bt.tmp", "$(& $js $T)");
"@)
if ($Upgrade) {
  $old = Get-ChildItem (Join-Path $PSScriptRoot '..\..\zotero-atlas\site') -Filter 'zotero-atlas-*.xpi' | Select-Object -First 1
  if (-not $old) { throw 'no released .xpi in zotero-atlas/site' }
  $newv = (Get-Content (Join-Path $PSScriptRoot '..\..\zotero-atlas\src\manifest.json') -Raw | ConvertFrom-Json).version
  if ($old.Name -eq "zotero-atlas-$newv.xpi") {
    $msg = "Nothing to update from: the released file is already $newv."
    if ($env:GITHUB_STEP_SUMMARY) { Add-Content $env:GITHUB_STEP_SUMMARY $msg }
    Write-Host $msg
    exit 0
  }
  Copy-Item $old.FullName (Join-Path $P 'extensions\atlas@zoteroatlas.com.xpi')
  Copy-Item $Xpi (Join-Path $X 'atlas-new.xpi')
  Add-Content (Join-Path $P 'user.js') "user_pref(`"extensions.bt.mode`", `"upgrade`");`nuser_pref(`"extensions.bt.newVersion`", `"$newv`");"
} else {
  Copy-Item $Xpi (Join-Path $P 'extensions\atlas@zoteroatlas.com.xpi')
}
$driver = (Resolve-Path (Join-Path $PSScriptRoot '..\backups\driver')).Path + '\'
[IO.File]::WriteAllText((Join-Path $P 'extensions\driver@bt.invalid'), $driver)

function Start-Zotero {
  $z = Start-Process -FilePath $Zotero -ArgumentList @('-profile', "`"$P`"", '-no-remote') -PassThru
  Add-Content (Join-Path $R 'launches.txt') "launch at $((Get-Date).ToString('HH:mm:ss')) pid $($z.Id)"
}
function Running { [bool](Get-Process zotero -ErrorAction SilentlyContinue) }

Start-Zotero
$deadline = (Get-Date).AddMinutes($Minutes)
$lock = $null
$gone = $null
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 300
  # The driver asks for a file to be held open as a PDF reader does: others may read it, not
  # write, move or delete it.
  $req = Join-Path $R 'lock-request'
  if (-not $lock -and (Test-Path $req) -and -not (Test-Path (Join-Path $R 'lock-held'))) {
    $file = (Get-Content $req -Raw -Encoding utf8).Trim()
    $lock = [IO.File]::Open($file, 'Open', 'Read', 'Read')
    Set-Content (Join-Path $R 'lock-held') '1'
    Write-Host "holding $file"
  }
  if ($lock -and (Test-Path (Join-Path $R 'unlock-request'))) {
    $lock.Dispose()
    $lock = $null
    Set-Content (Join-Path $R 'lock-released') '1'
    Write-Host 'released'
  }
  if (Test-Path (Join-Path $R 'done')) {
    if (-not (Running)) { break }
    continue
  }
  if (Running) { $gone = $null; continue }
  # Zotero restarts itself after a restore (a new process): give it time to appear.
  if (-not $gone) { $gone = Get-Date; continue }
  if (((Get-Date) - $gone).TotalSeconds -lt 20) { continue }
  $again = Join-Path $R 'relaunch'
  if (Test-Path $again) {
    Remove-Item $again
    $gone = $null
    Start-Zotero
    continue
  }
  break
}
if ($lock) { $lock.Dispose() }
Get-Process zotero -ErrorAction SilentlyContinue | Stop-Process -Force

# --- summary ---------------------------------------------------------------------------------
$checks = @()
$log = Join-Path $R 'log.jsonl'
if (Test-Path $log) {
  foreach ($line in Get-Content $log -Encoding utf8) {
    $o = $line | ConvertFrom-Json
    if ($o.kind -eq 'check') { $checks += $o }
    if ($o.kind -eq 'error') { Write-Host "driver error: $($o.error)" }
  }
}
$failed = @($checks | Where-Object { -not $_.ok })
$finished = Test-Path (Join-Path $R 'done')
$summary = [ordered]@{
  finished = $finished
  checks = $checks.Count
  failed = @($failed | ForEach-Object { $_.name })
}
$summary | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $Out 'summary.json') -Encoding utf8
$md = "### $(if ($Upgrade) { 'Update from the released Atlas' } else { 'Restore points' }) on Windows`n`n$($checks.Count) checks, $($failed.Count) failed, finished: $finished`n`n"
foreach ($c in $checks) { $md += "- $(if ($c.ok) { 'pass' } else { '**FAIL**' }) $($c.name)`n" }
if ($env:GITHUB_STEP_SUMMARY) { Add-Content $env:GITHUB_STEP_SUMMARY $md }
Write-Host $md
if (-not $finished -or $failed.Count -or $checks.Count -lt $(if ($Upgrade) { 9 } else { 30 })) { exit 1 }
