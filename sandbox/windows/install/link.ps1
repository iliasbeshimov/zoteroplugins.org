<#
"Open in Zotero Atlas" on a real Windows desktop: the link zotero://select/atlas/plugin/<slug>
goes from the browser to Windows to Zotero. Zotero is installed with its own installer (which
registers zotero:// with Windows) and started once so it makes its default profile, as on anyone's
computer. Then, with Zotero Atlas in that profile and the driver (driver/, link mode) answering:
  warm    Zotero open, Atlas 1.7+: the link opens the plugin's page in Atlas, installs nothing
  select  Zotero's own zotero://select/library/items/<key> still selects the item
  edge    the same link clicked on a zoteroplugins.org page in Edge
  cold    Zotero closed: the link starts it, and Atlas opens on the plugin
  old     Atlas 1.6.3 (before the link): nothing happens, and nothing loops
  none    no Atlas: nothing happens, nothing loops, and select still works
"Nothing loops": Windows starts Zotero a few times to pass a link on (a launcher, then the process
that hands it to the open Zotero; helper processes, "-contentproc", don't count), all at once. A
loop keeps starting it: so none may start more than 15 seconds after the first, watched for 30
seconds from the first; one Zotero is left at the end, and no window but Atlas's opened.

  pwsh sandbox/windows/install/link.ps1 -Setup Zotero-10.0.10_x64_setup.exe -Atlas zotero-atlas-1.7.0.xpi -Old zotero-atlas-1.6.3.xpi -Out out
#>
param(
  [Parameter(Mandatory)] [string] $Setup,
  [Parameter(Mandatory)] [string] $Atlas,
  [Parameter(Mandatory)] [string] $Old,
  [Parameter(Mandatory)] [string] $Out,
  [string] $Slug = 'zoplicate',
  [string] $Site = 'https://zoteroplugins.org',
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

$Out = [IO.Path]::GetFullPath($Out)
$Shots = Join-Path $Out 'shots'
$IO = Join-Path $Out 'io'
foreach ($dir in $Out, $Shots, $IO) { New-Item -ItemType Directory -Force $dir | Out-Null }
$checks = @()
function Check([string] $name, [bool] $ok, [string] $detail) {
  $script:checks += [ordered]@{ check = $name; ok = $ok; detail = $detail }
  Write-Host "$(if ($ok) { 'pass' } else { 'FAIL' }): $name $(if ($detail) { "- $detail" })"
}
$n = 0
function Snap([string] $name) {
  $script:n++
  Shot (Join-Path $Shots ('link-{0:d2}-{1}.png' -f $script:n, $name))
}

try {
  $oobe = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\OOBE'
  New-Item -Force $oobe | Out-Null
  Set-ItemProperty $oobe -Name DisablePrivacyExperience -Value 1 -Type DWord
  $edge = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge'
  New-Item -Force $edge | Out-Null
  Set-ItemProperty $edge -Name HideFirstRunExperience -Value 1 -Type DWord
  # Edge asks "Open Zotero?" before handing a zotero:// link to Windows; a person clicks Open. The
  # policy answers it for zoteroplugins.org only. (Without it, the question is photographed.)
  Set-ItemProperty $edge -Name AutoLaunchProtocolsFromOrigins -Type String -Value '[{"protocol":"zotero","allowed_origins":["https://zoteroplugins.org"]}]'
} catch { Write-Host "Couldn't set the policies: $_" }
# The Start menu can open by itself on the ARM image and keep the foreground from every app.
function Calm { Get-Process WWAHost, CloudExperienceHostBroker, UserOOBEBroker, SearchHost, StartMenuExperienceHost -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue }
# On ARM runners Windows can leave no Zotero window active; only there does the driver fall back to
# the topmost or last active Zotero window when it says which one is in front.
$arm = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -eq [Runtime.InteropServices.Architecture]::Arm64
Calm

# GitHub's raw files sometimes answer 503 for a while.
$catalog = Invoke-RestMethod -MaximumRetryCount 12 -RetryIntervalSec 15 'https://raw.githubusercontent.com/iliasbeshimov/zoteroplugins.org/main/data/generated/catalog.json'
$entry = $catalog.plugins | Where-Object { $_.slug -eq $Slug } | Select-Object -First 1
if (-not $entry) { throw "$Slug isn't in the catalogue" }
$link = "zotero://select/atlas/plugin/$Slug"

# --- Zotero, installed as anyone installs it --------------------------------------------------
$p = Start-Process $Setup -ArgumentList '/S' -PassThru -Wait
$exe = @("$env:ProgramFiles\Zotero\zotero.exe", "${env:ProgramFiles(x86)}\Zotero\zotero.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
Check 'The installer installed Zotero' ([bool]$exe) "exit $($p.ExitCode), $exe"
if (-not $exe) { throw 'no zotero.exe after the installer' }
$handler = $null
foreach ($root in 'Registry::HKEY_CURRENT_USER\Software\Classes\zotero', 'Registry::HKEY_LOCAL_MACHINE\Software\Classes\zotero') {
  $cmd = Join-Path $root 'shell\open\command'
  if (Test-Path $cmd) { $handler = "$root = $((Get-ItemProperty $cmd).'(default)')"; break }
}
Check 'Windows knows zotero:// links go to Zotero' ([bool]$handler) "$handler"

# First start: Zotero makes its default profile.
$first = Start-Process $exe -PassThru
Start-Sleep -Seconds 25
Snap 'first-start'
Get-Process zotero -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 3
$root = Join-Path $env:APPDATA 'Zotero\Zotero'
$ini = Get-Content (Join-Path $root 'profiles.ini') -Raw
$rel = [regex]::Match($ini, '(?m)^Path=(.+)$').Groups[1].Value.Trim()
$P = if ([regex]::IsMatch($ini, '(?m)^IsRelative=1')) { Join-Path $root ($rel -replace '/', '\') } else { $rel }
Check 'Zotero made its default profile' (Test-Path $P) $P
Write-Host "profiles.ini:`n$ini"

$js = { param($s) $s -replace '\\', '\\' }
$ext = Join-Path $P 'extensions'
New-Item -ItemType Directory -Force $ext | Out-Null
Add-Content (Join-Path $P 'user.js') @"
user_pref("extensions.zotero.firstRun2", false);
user_pref("extensions.zotero.firstRunGuidance", false);
user_pref("extensions.zotero.automaticScraperUpdates", false);
user_pref("extensions.zotero.sync.autoSync", false);
user_pref("extensions.zotero.reportTranslationFailure", false);
user_pref("extensions.autoDisableScopes", 0);
user_pref("extensions.enabledScopes", 15);
user_pref("extensions.startupScanScopes", 15);
user_pref("extensions.update.enabled", false);
user_pref("app.update.enabled", false);
user_pref("app.update.auto", false);
user_pref("app.update.disabledForTesting", true);
user_pref("toolkit.telemetry.enabled", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("extensions.zotero.debug.store", true);
user_pref("network.dns.localDomains", "zoteroatlas.com");
user_pref("extensions.zotero-atlas.updates", "hold");
user_pref("extensions.zotero-atlas.usage", "no");
user_pref("extensions.atlas-win-install.mode", "link");
user_pref("extensions.atlas-win-install.io", "$(& $js $IO)");
user_pref("extensions.atlas-win-install.slug", "$Slug");
user_pref("extensions.atlas-win-install.pluginid", "$($entry.id)");
user_pref("extensions.atlas-win-install.loose-front", "$(if ($arm) { 'yes' })");
"@
$driver = (Resolve-Path (Join-Path $PSScriptRoot 'driver')).Path + '\'
[IO.File]::WriteAllText((Join-Path $ext 'atlas-win-install-driver@zoteroplugins.invalid'), $driver)
$atlasFile = Join-Path $ext 'atlas@zoteroatlas.com.xpi'

# Zotero's main processes: each Zotero also runs helper processes ("-contentproc"), which don't count.
function Zoteros {
  @(Get-CimInstance Win32_Process -Filter "Name = 'zotero.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -notmatch '-contentproc' } | ForEach-Object { $_.ProcessId })
}
function WaitStart([int] $count) {
  $f = Join-Path $IO "start-$count.json"
  $end = (Get-Date).AddSeconds(90)
  while ((Get-Date) -lt $end -and -not (Test-Path $f)) { Start-Sleep -Milliseconds 500 }
  Start-Sleep -Milliseconds 500
  if (Test-Path $f) { Get-Content $f -Raw | ConvertFrom-Json } else { $null }
}
function Ask([string] $name) {
  $f = Join-Path $IO "cp-$name.json"
  Remove-Item $f -ErrorAction SilentlyContinue
  New-Item -ItemType File -Force (Join-Path $IO "cp-$name.req") | Out-Null
  $end = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $end -and -not (Test-Path $f)) { Start-Sleep -Milliseconds 300 }
  Start-Sleep -Milliseconds 300
  Snap $name
  if (Test-Path $f) { Get-Content $f -Raw | ConvertFrom-Json } else { $null }
}
function Quit {
  New-Item -ItemType File -Force (Join-Path $IO 'quit.req') | Out-Null
  $end = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $end -and (Get-Process zotero -ErrorAction SilentlyContinue)) { Start-Sleep -Milliseconds 500 }
  Get-Process zotero -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Seconds 2
}
# Open an address through Windows (as a browser does once it hands it over), or start $how (which
# returns at once: a browser that will click it), and watch Zotero's main processes from then:
# until 30 seconds after the first one starts (30 if none does, 75 at most). How many started, how
# many of those more than 15 seconds after the first, how many are left.
function Open([string] $address, [scriptblock] $how) {
  Calm
  $first = @{}
  foreach ($id in Zoteros) { $first[$id] = -1 }
  $t0 = Get-Date
  if ($how) { & $how } else { Start-Process $address }
  $firstAt = $null
  while ($true) {
    $now = ((Get-Date) - $t0).TotalSeconds
    foreach ($id in Zoteros) {
      if (-not $first.ContainsKey($id)) {
        $first[$id] = $now
        if ($null -eq $firstAt) { $firstAt = $now }
      }
    }
    $end = if ($null -ne $firstAt) { $firstAt + 30 } else { 30 }
    if ($now -ge [Math]::Min($end, 75)) { break }
    Start-Sleep -Milliseconds 250
  }
  $started = @($first.Values | Where-Object { $_ -ge 0 })
  $late = if ($null -ne $firstAt) { @($started | Where-Object { $_ -gt $firstAt + 15 }).Count } else { 0 }
  [ordered]@{ started = $started.Count; late = $late; left = (Zoteros).Count; firstAt = $firstAt }
}
function NoLoop([string] $case, $watch, $before, $after) {
  if (-not $before -or -not $after) { Check "${case}: nothing loops" $false "the driver didn't answer"; return }
  $new = @(@($after.opened) | Select-Object -Skip @($before.opened).Count | Where-Object { $_.url -notlike '*atlas.xhtml*' })
  Check "${case}: nothing loops (Zotero started $($watch.started), $($watch.late) more than 15 s after the first; $($watch.left) left; other new windows $($new.Count))" ($watch.late -eq 0 -and $watch.left -eq 1 -and $new.Count -eq 0) "$(($new | ForEach-Object { $_.url }) -join ', ')"
}
function CloseAtlas {
  $f = Join-Path $IO 'closeatlas.json'
  Remove-Item $f -ErrorAction SilentlyContinue
  New-Item -ItemType File -Force (Join-Path $IO 'closeatlas.req') | Out-Null
  $end = (Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $end -and -not (Test-Path $f)) { Start-Sleep -Milliseconds 300 }
}

$starts = 0
function Start-Zotero {
  $script:starts++
  Start-Process $exe | Out-Null
  WaitStart $script:starts
}

# --- warm, select, edge ------------------------------------------------------------------------
Copy-Item $Atlas $atlasFile -Force
$s = Start-Zotero
Check 'Zotero starts with Atlas and the driver' ([bool]($s -and $s.atlas.active)) "$($s.atlas | ConvertTo-Json -Compress)"
Write-Host "Zotero $($s.zotero) on Windows $($s.os); item $($s.key); Atlas $($s.atlas.version)"
$before = Ask 'warm-before'
$w = Open $link
$after = Ask 'warm-link'
Check "warm: the link opens $($entry.name) in Atlas" ([bool]($after.view.slug -eq $Slug)) "view = $($after.view | ConvertTo-Json -Compress)"
Check 'warm: and installs nothing' (-not $after.plugin) "$($after.plugin | ConvertTo-Json -Compress)"
NoLoop 'warm' $w $before $after
Check 'warm: the Atlas window is in front' ([bool]($after.front -like '*atlas.xhtml*')) "in front: $($after.front)"

$w = Open "zotero://select/library/items/$($s.key)"
$sel = Ask 'select'
Check "select: Zotero's own select link still selects the item" ([bool]($sel -and $s.key -and @($sel.selected) -contains $s.key)) "selected = $(@($sel.selected) -join ',')"

$edgeExe = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($edgeExe) {
  CloseAtlas
  $before = Ask 'edge-before'
  $udd = Join-Path $Out 'browser-edge-link'
  New-Item -ItemType Directory -Force $udd | Out-Null
  $block = 'MAP www.googletagmanager.com ~NOTFOUND, MAP *.google-analytics.com ~NOTFOUND, MAP *.analytics.google.com ~NOTFOUND, MAP static.cloudflareinsights.com ~NOTFOUND'
  $bp = Start-Process $edgeExe -PassThru -ArgumentList @("--user-data-dir=`"$udd`"", '--remote-debugging-port=9444', '--no-first-run', '--no-default-browser-check', "--host-resolver-rules=`"$block`"", '--window-size=1280,900', 'about:blank')
  # The browser clicks while the watch runs: Windows may start Zotero within a second of the click.
  $edgeOut = Join-Path $Out 'edge-link.json'
  $node = (Get-Command node).Source
  $w = Open $link {
    $script:edgeNode = Start-Process $node -PassThru -NoNewWindow -RedirectStandardOutput $edgeOut -ArgumentList @(
      "`"$(Join-Path $PSScriptRoot 'browser.mjs')`"", 9444, "`"$Site/p/$Slug`"", "`"$Shots`"", 'edge', 'link', $link)
  }
  $edgeNode.WaitForExit(90000) | Out-Null
  $edgeLine = if (Test-Path $edgeOut) { Get-Content $edgeOut -Raw } else { '' }
  Write-Host "edge: $edgeLine (Zotero first started $($w.firstAt) s after the browser did)"
  $e = try { $edgeLine | ConvertFrom-Json } catch { $null }
  $after = Ask 'edge-link'
  $what = if ($e.via -eq 'dialog') { "the dialog's own Open link" } else { 'a link put on the page: the dialog does not show its own yet' }
  Check "edge: clicked on zoteroplugins.org in Edge ($what), the link opens $($entry.name) in Atlas" ([bool]($before -and -not $before.atlasWindow -and $after.atlasWindow -and $after.view.slug -eq $Slug)) "before: Atlas window $($before.atlasWindow); after: $($after.view | ConvertTo-Json -Compress); $($e.error)"
  if ($e.opened.link -eq 'live') {
    Check "edge: the dialog shows Open $($entry.name) in Atlas, to the link, and then its Look in Zotero view" ([bool]($e.via -eq 'dialog' -and $e.ownHref -eq $link -and $e.afterOpen.view -eq 'opened')) "via $($e.via), href $($e.ownHref), view after $($e.afterOpen.view)"
  }
  NoLoop 'edge' $w $before $after
  Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
}
Quit

# --- cold ---------------------------------------------------------------------------------------
$script:starts++
$w = Open $link
$s2 = WaitStart $script:starts
$cold = Ask 'cold-link'
Check "cold: with Zotero closed, the link starts it and opens $($entry.name) in Atlas" ([bool]($s2 -and $cold.view.slug -eq $Slug)) "view = $($cold.view | ConvertTo-Json -Compress)"
Check 'cold: one Zotero, and nothing loops' ($w.left -eq 1 -and $w.late -eq 0) "Zotero started $($w.started), $($w.late) more than 15 s after the first; $($w.left) left"
Quit

# --- old Atlas, no Atlas -----------------------------------------------------------------------
Copy-Item $Old $atlasFile -Force
(Get-Item $atlasFile).LastWriteTime = Get-Date
$s3 = Start-Zotero
Check 'old: Zotero starts with Atlas 1.6.3' ([bool]($s3.atlas.version -eq '1.6.3')) "$($s3.atlas | ConvertTo-Json -Compress)"
$before = Ask 'old-before'
$w = Open $link
$after = Ask 'old-link'
Check 'old: with Atlas 1.6.3 the link does nothing' ([bool]($after -and -not $after.atlasWindow -and -not $after.plugin)) "atlas window: $($after.atlasWindow)"
NoLoop 'old' $w $before $after
Quit

Remove-Item $atlasFile -Force
$s4 = Start-Zotero
Check 'none: Zotero starts without Atlas' ([bool]($s4 -and -not $s4.atlas)) "$($s4.atlas | ConvertTo-Json -Compress)"
$before = Ask 'none-before'
$w = Open $link
$after = Ask 'none-link'
Check 'none: without Atlas the link does nothing' ([bool]($after -and -not $after.atlasWindow -and -not $after.plugin)) "$($after | ConvertTo-Json -Compress -Depth 2)"
NoLoop 'none' $w $before $after
$w = Open "zotero://select/library/items/$($s4.key)"
$sel = Ask 'none-select'
Check "none: Zotero's own select link still selects the item" ([bool]($sel -and $s4.key -and @($sel.selected) -contains $s4.key)) "selected = $(@($sel.selected) -join ',')"
Quit

# --- summary -----------------------------------------------------------------------------------
$err = Join-Path $IO 'link-error.json'
if (Test-Path $err) { Check 'driver error' $false (Get-Content $err -Raw) }
$checks | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 (Join-Path $Out 'summary.json')
$md = @("### Open in Zotero Atlas: $link, Atlas $(Split-Path $Atlas -Leaf)", '', '| Check | Result | Detail |', '|---|---|---|')
foreach ($c in $checks) { $md += "| $($c.check) | $(if ($c.ok) { 'pass' } else { '**FAIL**' }) | $(($c.detail -replace '\|', '/') -replace "`n", ' ') |" }
if ($env:GITHUB_STEP_SUMMARY) { ($md -join "`n") + "`n" | Add-Content $env:GITHUB_STEP_SUMMARY }
$failed = @($checks | Where-Object { -not $_.ok }).Count
Write-Host "$failed of $($checks.Count) checks failed"
if ($MustPass -and $failed) { exit 1 }
exit 0
