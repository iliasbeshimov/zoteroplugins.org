<#
The install path on a real Windows desktop, as most of zoteroplugins.org's visitors take it:
  1. A browser (the installed Edge and Chrome) opens a plugin's page on zoteroplugins.org, opens
     Install and clicks "Get <plugin> via Zotero Atlas" twice. The browser saves the files itself
     into Downloads: the check is what it named them ("zotero-atlas+<slug>.xpi", then a renamed
     second copy), that they're whole, and that they're the release the site lists.
  2. Zotero, in a new profile, installs the first file from Downloads, as Install Plugin From File
     does, and the driver (driver/) records what Zotero Atlas does next: installs the plugin (A+, A
     or B with a file for this Zotero) or only opens its page, as the live catalogue says it should.
The screen is photographed at each step into <Out>\shots; summary.json has every check.

  pwsh sandbox/windows/install/run.ps1 -Zotero C:\zotero\zotero.exe -Out out
  -Xpi <file>   install this build instead, under the name the browser gave (a release candidate)
  -Slug <slug>  the plugin page (default zoplicate; a C plugin's page shows its warning first), or
                for-<pack> for a plugin pack's page (with -Xpi and no browsers): Atlas starts its
                first-run screen on the pack, opens it and installs nothing
  -Grade <g>    the grade this row needs the plugin to have (fails if the catalogue moved it)
  -Over <file>  an earlier Atlas to install and set up first: someone who has Atlas already
  -MustPass     exit 1 when a check fails
#>
param(
  [Parameter(Mandatory)] [string] $Zotero,
  [Parameter(Mandatory)] [string] $Out,
  [string] $Xpi,
  [string] $Slug = 'zoplicate',
  [string] $Grade,
  [string] $Over,
  [string] $Site = 'https://zoteroplugins.org',
  [string[]] $Browsers = @('edge', 'chrome'),
  [switch] $MustPass
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class Dpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }
'@
[void][Dpi]::SetProcessDPIAware()

function Shot([string] $path) {
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose()
  $bmp.Dispose()
}
function Sha([string] $path) { (Get-FileHash -Algorithm SHA256 $path).Hash.ToLower() }

$Out = [IO.Path]::GetFullPath($Out)
$Shots = Join-Path $Out 'shots'
$IO = Join-Path $Out 'io'
foreach ($dir in $Out, $Shots, $IO) { New-Item -ItemType Directory -Force $dir | Out-Null }
$checks = @()
function Check([string] $name, [bool] $ok, [string] $detail) {
  $script:checks += [ordered]@{ check = $name; ok = $ok; detail = $detail }
  Write-Host "$(if ($ok) { 'pass' } else { 'FAIL' }): $name $(if ($detail) { "- $detail" })"
}

# Windows 11 runners can show a setup screen over everything; Edge its welcome pages.
try {
  $oobe = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\OOBE'
  New-Item -Force $oobe | Out-Null
  Set-ItemProperty $oobe -Name DisablePrivacyExperience -Value 1 -Type DWord
  $edge = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge'
  New-Item -Force $edge | Out-Null
  Set-ItemProperty $edge -Name HideFirstRunExperience -Value 1 -Type DWord
} catch { Write-Host "Couldn't set the policies: $_" }
# The Start menu can open by itself on the ARM image and keep the foreground from every app.
function Calm { Get-Process WWAHost, CloudExperienceHostBroker, UserOOBEBroker, SearchHost, StartMenuExperienceHost -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue }
# On ARM runners Windows can leave no Zotero window active; only there does the driver fall back to
# the topmost or last active Zotero window when it says which one is in front.
$arm = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -eq [Runtime.InteropServices.Architecture]::Arm64
Calm

$listed = Invoke-RestMethod "$Site/data/atlas-file.json"
Write-Host "The site lists Zotero Atlas $($listed.version) ($($listed.sha256))"

# --- 1. the browsers -------------------------------------------------------------------------
$Downloads = Join-Path $env:USERPROFILE 'Downloads'
New-Item -ItemType Directory -Force $Downloads | Out-Null
$exes = @{
  edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe")
  chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe")
}
$saved = @{}
$pages = @{}
$port = 9333
foreach ($b in $Browsers) {
  $exe = $exes[$b] | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $exe) { Check "$b is installed" $false ''; continue }
  Get-ChildItem $Downloads -Filter 'zotero-atlas*' -ErrorAction SilentlyContinue | Remove-Item -Force
  $udd = Join-Path $Out "browser-$b"
  New-Item -ItemType Directory -Force (Join-Path $udd 'Default') | Out-Null
  # Save into Downloads without asking, as both do out of the box.
  $prefs = @{ download = @{ default_directory = $Downloads; prompt_for_download = $false; directory_upgrade = $true } } | ConvertTo-Json -Depth 4
  [IO.File]::WriteAllText((Join-Path $udd 'Default\Preferences'), $prefs)
  # Analytics hosts don't resolve: test visits mustn't count as installs.
  $block = 'MAP www.googletagmanager.com ~NOTFOUND, MAP *.google-analytics.com ~NOTFOUND, MAP *.analytics.google.com ~NOTFOUND, MAP static.cloudflareinsights.com ~NOTFOUND'
  $proc = Start-Process $exe -PassThru -ArgumentList @(
    "--user-data-dir=`"$udd`"", "--remote-debugging-port=$port", '--no-first-run',
    '--no-default-browser-check', "--host-resolver-rules=`"$block`"", '--window-size=1280,900',
    '--window-position=0,0', 'about:blank')
  $line = node (Join-Path $PSScriptRoot 'browser.mjs') $port "$Site/p/$Slug" $Shots $b
  Write-Host "$b : $line"
  $page = $line | Select-Object -Last 1 | ConvertFrom-Json
  $pages[$b] = $page
  # Wait for the browser to finish writing (no .crdownload / .partial left, two files).
  $deadline = (Get-Date).AddSeconds(90)
  do {
    Start-Sleep -Seconds 2
    $files = @(Get-ChildItem $Downloads -Filter 'zotero-atlas*' -ErrorAction SilentlyContinue)
    $partial = @($files | Where-Object { $_.Extension -ne '.xpi' })
  } while ((Get-Date) -lt $deadline -and ($partial.Count -or $files.Count -lt 2))
  Shot (Join-Path $Shots "$b-4-desktop.png")
  Get-Process -Id $proc.Id -ErrorAction SilentlyContinue | Stop-Process -Force
  Get-Process msedge, chrome -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2

  $names = @($files | Sort-Object LastWriteTime | ForEach-Object { $_.Name })
  $keep = Join-Path $Out "downloads-$b"
  New-Item -ItemType Directory -Force $keep | Out-Null
  $saved[$b] = @()
  foreach ($f in $files) {
    Copy-Item $f.FullName (Join-Path $keep $f.Name)
    $saved[$b] += [ordered]@{ name = $f.Name; bytes = $f.Length; sha256 = Sha $f.FullName }
  }
  $ua = if ($page.userAgent) { $page.userAgent } else { '?' }
  if ($page.paused -or $Grade -in @('B', 'C')) {
    Check "${b}: the dialog stops on the grade first, then goes on" ([bool]($page.paused.pause -and $page.revealed.open -and -not $page.revealed.pause)) "$($page.paused | ConvertTo-Json -Compress)"
  }
  Check "${b}: the dialog leads with Zotero Atlas and its Get link is /get/zotero-atlas/$Slug" ([bool]($page.opened.open -and $page.opened.get -eq "/get/zotero-atlas/$Slug")) "$($page.opened | ConvertTo-Json -Compress) $($page.error)"
  Check "${b}: after Get the dialog shows the Atlas steps" ($page.afterGet.view -eq 'atlas') "view = $($page.afterGet.view), handoff = $($page.afterGet.handoff)"
  Check "${b}: nothing left half-downloaded" ($partial.Count -eq 0) (($partial | ForEach-Object { $_.Name }) -join ', ')
  Check "${b}: the first copy is named zotero-atlas+$Slug.xpi" ($names.Count -ge 1 -and $names[0] -eq "zotero-atlas+$Slug.xpi") ($names -join ' | ')
  Check "${b}: a second copy is saved too, renamed" ($names.Count -ge 2) ($names -join ' | ')
  # A release can land while this runs: what the site lists after the download counts too.
  $now = Invoke-RestMethod "$Site/data/atlas-file.json"
  $bad = @($saved[$b] | Where-Object { $_.sha256 -ne $listed.sha256 -and $_.sha256 -ne $now.sha256 })
  $was = if ($now.version -ne $listed.version) { " (the site moved from $($listed.version) to $($now.version) meanwhile)" } else { '' }
  Check "${b}: every copy is the Zotero Atlas release the site lists$was" ($saved[$b].Count -gt 0 -and $bad.Count -eq 0) (($saved[$b] | ForEach-Object { "$($_.name) $($_.bytes) B $($_.sha256.Substring(0, 12))" }) -join ' | ')
  Write-Host "$b user agent: $ua"
  $port++
}

# --- 2. Zotero installs the file from Downloads ----------------------------------------------
$from = @($Browsers | Where-Object { $saved[$_] -and $saved[$_].Count }) | Select-Object -First 1
$name = if ($from) { $saved[$from][0].name } else { "zotero-atlas+$Slug.xpi" }
$file = Join-Path $Downloads $name
Get-ChildItem $Downloads -Filter 'zotero-atlas*' -ErrorAction SilentlyContinue | Remove-Item -Force
if ($Xpi) {
  Copy-Item $Xpi $file
  Write-Host "Installing this build as $name"
} elseif ($from) {
  Copy-Item (Join-Path $Out "downloads-$from\$name") $file
  Write-Host "Installing what $from saved: $name"
} else {
  Check 'a downloaded Atlas file to install' $false 'no browser saved one'
}

if (Test-Path $file) {
  $P = Join-Path $Out 'profile'
  $D = Join-Path $Out 'data'
  foreach ($dir in $P, $D, (Join-Path $P 'extensions')) { New-Item -ItemType Directory -Force $dir | Out-Null }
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
user_pref("extensions.autoDisableScopes", 0);
user_pref("extensions.enabledScopes", 15);
user_pref("extensions.update.enabled", false);
user_pref("app.update.enabled", false);
user_pref("app.update.auto", false);
user_pref("app.update.disabledForTesting", true);
user_pref("toolkit.telemetry.enabled", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("extensions.zotero.debug.store", true);
user_pref("network.dns.localDomains", "zoteroatlas.com");
user_pref("extensions.atlas-win-install.io", "$(& $js $IO)");
user_pref("extensions.atlas-win-install.file", "$(& $js $file)");
user_pref("extensions.atlas-win-install.slug", "$Slug");
user_pref("extensions.atlas-win-install.over", "$(if ($Over) { & $js ([IO.Path]::GetFullPath($Over)) })");
user_pref("extensions.atlas-win-install.loose-front", "$(if ($arm) { 'yes' })");
"@)
  $driver = (Resolve-Path (Join-Path $PSScriptRoot 'driver')).Path + '\'
  [IO.File]::WriteAllText((Join-Path $P 'extensions\atlas-win-install-driver@zoteroplugins.invalid'), $driver)

  Calm
  $zotero = Start-Process -FilePath $Zotero -ArgumentList @('-profile', "`"$P`"", '-no-remote') -PassThru
  Write-Host "Zotero started (pid $($zotero.Id))"
  $handled = @{}
  $finished = Join-Path $IO 'finished.json'
  # Room for the driver's three minutes of retries on the catalogue.
  $deadline = (Get-Date).AddMinutes(12)
  while ((Get-Date) -lt $deadline -and -not (Test-Path $finished)) {
    foreach ($f in Get-ChildItem $IO -Filter 'ready-*.json') {
      if ($handled.ContainsKey($f.Name)) { continue }
      try { $r = Get-Content $f.FullName -Raw | ConvertFrom-Json } catch { continue }
      $handled[$f.Name] = $true
      Shot (Join-Path $Shots ('zotero-{0:d2}-{1}.png' -f $handled.Count, $r.step))
      New-Item -ItemType File -Force (Join-Path $IO "acted-$($r.step)") | Out-Null
    }
    Start-Sleep -Milliseconds 250
  }
  Start-Sleep -Seconds 2
  Get-Process zotero -ErrorAction SilentlyContinue | Stop-Process -Force

  $z = if (Test-Path $finished) { Get-Content $finished -Raw | ConvertFrom-Json } else { $null }
  if (-not $z) {
    Check 'Zotero: the run finished' $false 'the driver never wrote finished.json'
  } else {
    foreach ($e in $z.errors) { Check 'Zotero: driver error' $false $e }
    $x = $z.expect
    $what = if ($x.install) { "installs $($x.name) $($x.version) ($($x.grade), $($x.file))" } else { "opens the page of $($x.name) ($($x.grade); no install)" }
    Write-Host "Zotero $($z.zotero) on Windows $($z.os); Atlas should: $what"
    if ($Grade) {
      Check "the catalogue still grades $($x.name) $Grade, as this row needs" ($x.grade -eq $Grade) "grade $($x.grade): pick another $Grade plugin for -Slug"
    }
    if ($Over) {
      Check "Zotero: Atlas $($z.over.version) was in and set up first ($(Split-Path $Over -Leaf))" ([bool]($z.over.active -and $z.overFirstRun)) "$($z.over | ConvertTo-Json -Compress)"
    }
    Check "Zotero: Atlas installed from Downloads\$name" ([bool]$z.atlas.active) "$($z.atlas | ConvertTo-Json -Compress)"
    Check 'Zotero: Atlas knows the file it came from' ([bool]($z.atlas.source -and $z.atlas.source -like "*zotero-atlas+$Slug*")) "sourceURI = $($z.atlas.source)"
    if ($Over) {
      Check "Zotero: no first-run screen again over Atlas $($z.over.version)" (-not $z.firstRun) ''
    } else {
      Check "Zotero: Atlas's first-run screen showed first" ([bool]$z.firstRun) ''
    }
    if ($x.install) {
      Check "Zotero: Atlas installed $($x.name) by itself" ([bool]($z.plugin.active -and $z.plugin.version -eq $x.version)) "$($z.plugin | ConvertTo-Json -Compress)"
      $notes = @($z.opened | Where-Object { $_.url -like '*progressWindow*' -and $_.text -like "*$($x.name) is installed*" })
      Check "Zotero: a notice says $($x.name) is installed" ($notes.Count -ge 1) (($z.opened | Where-Object { $_.url -like '*progressWindow*' -and $_.text } | ForEach-Object { "$($_.text) (on $(if ($_.opener) { Split-Path $_.opener -Leaf } else { 'no window' }))" }) -join ' | ')
      # A build of this commit shows the notice with the plugin's page, on the Atlas window.
      if ($Xpi) { Check 'Zotero: the notice is on the Atlas window (photographed while up)' ([bool]($z.notice -and $z.notice.opener.url -like '*atlas.xhtml')) "on $($z.notice.opener.url)" }
    } else {
      Check "Zotero: Atlas installed nothing ($($x.grade) or no file for this Zotero)" (-not $z.plugin) "$($z.plugin | ConvertTo-Json -Compress)"
    }
    if ($z.notice) {
      $n = $z.notice.at; $o = $z.notice.opener
      $corner = $n.x -ge $o.x -and $n.y -ge $o.y -and ($n.x + $n.w) -le ($o.x + $o.w) -and ($n.y + $n.h) -le ($o.y + $o.h) -and
        ($n.x + $n.w) -ge ($o.x + $o.w - 120) -and ($n.y + $n.h) -ge ($o.y + $o.h - 160)
      Check "Zotero: the notice sits at the bottom-right of $(Split-Path $o.url -Leaf)" ([bool]$corner) "notice $($n | ConvertTo-Json -Compress); window $($o | ConvertTo-Json -Compress)"
    }
    if ($x.pack) {
      Check "Zotero: the first-run screen started on $($x.name)" ($z.'first-run-start' -eq $x.pack) "picked = $($z.'first-run-start')"
      Check "Zotero: Atlas opened on $($x.name)" ([bool]($z.view.name -eq 'pack' -and $z.view.slug -eq $x.pack)) "view = $($z.view | ConvertTo-Json -Compress)"
    } else {
      Check "Zotero: Atlas opened on $($x.name)" ([bool]($z.view.slug -eq $Slug)) "view = $($z.view | ConvertTo-Json -Compress)"
    }
    Check "Zotero: the Atlas window is in front$(if ($z.noticeGone) { ', after the notice closed' })" ([bool]($z.atlasInFront -and $z.noticeGone)) "in front: $($z.front); notice gone: $($z.noticeGone)"
    Check 'Zotero: Atlas remembers it handled this file (once per file)' ([bool]($z.handoffPref -and $z.handoffPref -eq $z.atlas.source)) "handoff = $($z.handoffPref)"
  }
}

# --- summary ---------------------------------------------------------------------------------
$summary = [ordered]@{
  site = $Site
  slug = $Slug
  listed = $listed
  xpi = if ($Xpi) { Split-Path $Xpi -Leaf } else { 'as downloaded' }
  over = if ($Over) { Split-Path $Over -Leaf } else { $null }
  checks = $checks
  saved = $saved
  pages = $pages
  zotero = $z
}
$summary | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 (Join-Path $Out 'summary.json')
$md = @("### Install path: $Site/p/$Slug, Zotero Atlas $(if ($Xpi) { "build $(Split-Path $Xpi -Leaf)" } else { "$($listed.version) as downloaded" })$(if ($Over) { ", over $(Split-Path $Over -Leaf)" })", '', '| Check | Result | Detail |', '|---|---|---|')
foreach ($c in $checks) { $md += "| $($c.check) | $(if ($c.ok) { 'pass' } else { '**FAIL**' }) | $(($c.detail -replace '\|', '/') -replace "`n", ' ') |" }
if ($env:GITHUB_STEP_SUMMARY) { ($md -join "`n") + "`n" | Add-Content $env:GITHUB_STEP_SUMMARY }
$failed = @($checks | Where-Object { -not $_.ok }).Count
Write-Host "$failed of $($checks.Count) checks failed"
if ($MustPass -and $failed) { exit 1 }
exit 0
