# Plugin sandbox

Runs one Zotero plugin in a throwaway Zotero and records what it does, so a card's findings can be
checked against real behaviour. This is the test behind the A+ grade: the plugin loaded, and
everything it did during the test is something its card already says.

## What a run does

1. A fresh Zotero (11.0, or 10.0.3 for plugins that stop at Zotero 10) starts with a small test
   library: two articles (one with a PDF and a note), a book, a collection, tags, and one item
   with a Chinese title.
2. Our harness add-on walks through ordinary use: 25 seconds of startup, selecting each item,
   opening the PDF in the reader, opening Zotero's settings at the plugin's pane, then clicking
   every menu item the plugin added (to the item and collection context menus and the menu bar)
   with an item selected, closing any window or dialog that opens. Then 20 seconds idle.
3. The run is compared with a baseline run of the same Zotero without the plugin
   (`sandbox/report.py`). What's left is the plugin's doing: web requests (with their full
   addresses and the first 2 KB of what they send), attempts to reach this computer or a private
   network, other connection attempts, programs started, servers opened, settings changed outside
   its own, files written outside Zotero's folders, changes to Zotero's database structure, and
   new errors.
4. The verdict is `as-described` when every one of those is something its card says, and
   `unexpected` otherwise, with the reasons.

## Isolation

- A dedicated podman machine, `atlas-sandbox` (a Linux VM). It shares one folder with the Mac,
  `.cache/sandbox-io/`, instead of podman's default of the whole home folder.
- Rootless containers with every capability dropped, no privilege escalation, and limits on memory,
  CPUs and processes.
- The Zotero container is on an internal network of its own with no route out and no DNS. Its only
  neighbour is the proxy.
- The proxy (mitmproxy, pinned by digest) is the only way out. It logs every request and refuses
  any destination on this computer or a private network (the Mac, the local network, the VM's
  gateway), so a plugin can reach only the public internet. It decrypts HTTPS with its own CA,
  which only the throwaway profile trusts.
  Zotero Atlas's plugin-list reports (`zoteroatlas.com/api/v1/plugins`, which a new Atlas install
  sends by default) are logged and answered by the proxy itself, never passed on, so no sandbox
  run becomes a record in the real database.
- A monitor container shares the Zotero container's process and network namespaces with only the
  capabilities to capture packets. It records processes, listening sockets and every connection
  attempt that bypasses the proxy.
- Each run gets new containers and a new network, all removed afterwards; the raw logs stay in
  `.cache/sandbox-io/runs/`.

A plugin under test can still use the public internet through the proxy, as it would for a user.
It can't reach your files, your Zotero, or anything on your network.

## What a test can't show

- Features that need an API key, an account, another program, or input we don't script.
- Behaviour that waits longer than the run, depends on the date, or targets another operating
  system.
- Code that notices it's being tested. The card's static analysis covers every path in the code;
  the sandbox confirms what happens on the paths a test reaches.

## Commands

```sh
sandbox/run.sh setup                         # build the images, seed the test libraries
sandbox/run.sh baseline 11.0                 # Zotero with no plugin
sandbox/run.sh test 11.0 path/to/plugin.xpi name
python3 sandbox/report.py <run> <baseline> data/generated/<slug>/profile.json
python3 sandbox/batch.py --jobs 4 <slug> ...  # current release of each, one report per plugin
EXTRA=install-link-blocker/dist/install-link-blocker-1.0.0.xpi \
  sandbox/run.sh links 10.0.3 path/to/plugin.xpi name  # the link check, with the blocker
sandbox/run.sh clicks 10.0.3 path/to/plugin.xpi name   # clicking those links in a note and a PDF
python3 sandbox/atlas/prepare.py                       # inputs for Zotero Atlas's walk-through
EXTRA_DIR=.cache/atlas-sandbox/extra ATLAS_DATA=.cache/atlas-sandbox/data \
  sandbox/run.sh atlas 11.0 zotero-atlas/dist/zotero-atlas-1.0.0.xpi
```

`sandbox/run.sh atlas` walks through Zotero Atlas itself, beside three test plugins
(`sandbox/atlas/prepare.py`): it answers the first-run screen (one question, holding updates;
sharing the plugin list starts on without one, and the first report is answered by the proxy), lets
Zotero check for updates (the test catalogue grades ZotMoov's newer release lower, so Atlas holds
it), and takes pictures of the button and its dot, the bar for a known security problem, the Tools
menu, Tools → Plugins and the Atlas window: About, where it unticks "Share my plugin list", and
last Backups, after letting ZotMoov's held update through once the first full backup is over two
minutes old, so the update gets a restore point of its own (`results/shots/`), with what it found
in `results/atlas.json`. With `ATLAS_SCALE=2` the pictures are 2x; the image must be built from
`sandbox/zotero/` as it is now (an older build ignores the setting: build another tag and pass
`ATLAS_IMAGE`). The driver is
`sandbox/atlas/driver/`; the harness only records. Pictures of the whole screen, menus included,
come from Xvfb's framebuffer file.

`sandbox/run.sh clicks` puts the toolkit's two links in a note (shown in the item pane's note editor)
and on a PDF page beside an ordinary https link, then clicks each with real mouse events: a plain
click, the address in the editor's link popup, and Ctrl+click. Per click, `harness.json`
(`clickTrials`) records installs started (cancelled at once, address on `.invalid`), whether the
debug link's test code ran, and every prompt, window and popup.

## The link check (Install Link Blocker)

Zotero has blocked both links itself since 10.0.8, so this check is for older versions; on 10.0.8
and later it shows that the links do nothing, and the blocker can't start there.

`sandbox/run.sh links` runs a plugin built on zotero-plugin-toolkit, optionally with
[Install Link Blocker](../install-link-blocker/) beside it (`EXTRA=`), and instead of the usual walk
through it tries the toolkit's two zotero:// links by both routes Zotero hands an address to its
handlers: the window's link handling and loading the address. With the blocker it repeats the
tries with the blocker on, off, on again, disabled and enabled again. `harness.json` records, per
try, which handler was in place, how many add-on installs started, the notices shown, whether the
debug link's test code ran and whether it asked first. An install is cancelled the moment it
starts, before anything downloads, and its address is on `.invalid`, which never resolves; the
debug link's test code only sets a setting.

Needs podman with the `atlas-sandbox` machine
(`podman machine init atlas-sandbox --cpus 6 --memory 12288 --volume "$PWD/.cache/sandbox-io:/io"`).
A plugin's own file can stop at an earlier Zotero while its update file allows this one; Zotero goes by
the update file, so its card says it's supported. The sandbox puts plugins straight in the profile,
where Zotero sees only the file, so `batch.py` has Zotero ignore the limit for those
(`ATLAS_IGNORE_MAX`). Without it they'd be recorded as "didn't load".

`sandbox/run.sh setup` downloads any Zotero Linux ARM64 tarball that isn't in
`.cache/sandbox/zotero/` yet.
