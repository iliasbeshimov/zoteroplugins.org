/* global Zotero, Services, ChromeUtils, IOUtils, PathUtils, Ci */
/*
 * The install path on a real Windows desktop (sandbox/windows/install/run.ps1). Zotero installs
 * Zotero Atlas from the file a browser saved from a plugin's page, as Tools › Plugins › Install
 * Plugin From File does, and this records what Atlas does next: whether it installed the plugin
 * (or only opened its page) and whether its window came up in front. What should happen comes from
 * the live catalogue, by Atlas's own rule: A+, A or B with a checked file for this Zotero installs;
 * anything else opens its page.
 *
 * Settings (user.js), under extensions.atlas-win-install.:
 *   io     folder shared with the script
 *   file   the Atlas file in Downloads, as the browser named it
 *   slug   the plugin page it came from, or for-<pack> for a plugin pack's page: Atlas should then
 *          start its first-run screen on that pack, open the pack and install nothing
 *   over   an earlier Atlas file to install first (someone who has Atlas already gets the file)
 *   catalog, mirror  other addresses for the catalogue and its copy (to test this driver)
 * Files in io:
 *   ready-<step>.json  written here when there's something to photograph
 *   acted-<step>       written by the script once it has
 *   finished.json      written here at the end: everything this saw
 */
const P = "extensions.atlas-win-install.";
const setting = (k) => {
  try {
    return Services.prefs.getStringPref(P + k);
  } catch (_e) {
    return "";
  }
};
const IO = setting("io");
const FILE = setting("file");
const SLUG = setting("slug") || "zoplicate";
const PACK = SLUG.startsWith("for-") ? SLUG.slice(4) : "";
const OVER = setting("over");
// Only on ARM runners, where Windows can leave no Zotero window active (the Start menu takes the
// foreground): there, the topmost or last active Zotero window counts, marked so.
const LOOSE_FRONT = setting("loose-front") === "yes";
const ATLAS = "atlas@zoteroatlas.com";
const CATALOG =
  setting("catalog") ||
  "https://raw.githubusercontent.com/iliasbeshimov/zoteroplugins.org/main/data/generated/catalog.json";
/** The same file from a CDN that copies GitHub. */
const MIRROR =
  setting("mirror") ||
  "https://cdn.jsdelivr.net/gh/iliasbeshimov/zoteroplugins.org@main/data/generated/catalog.json";
const INSTALLS = new Set(["A+", "A", "B"]);
const out = { slug: SLUG, file: FILE, events: [], errors: [], console: [] };
let AM;

// biome-ignore lint/correctness/noUnusedVariables: Zotero calls it
function install() {}
// biome-ignore lint/correctness/noUnusedVariables: Zotero calls it
function uninstall() {}
// biome-ignore lint/correctness/noUnusedVariables: Zotero calls it
function shutdown() {}

const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const write = (name, data) =>
  IOUtils.writeUTF8(PathUtils.join(IO, name), JSON.stringify(data, null, 2));
const ev = (what, o = {}) => out.events.push({ what, at: Date.now(), ...o });

async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (_e) {
      // not yet
    }
    await delay(500);
  }
  return null;
}

function windows() {
  const l = [];
  for (const w of Services.wm.getEnumerator(null)) if (!w.closed) l.push(w);
  return l;
}
const byUrl = (part) => windows().find((w) => (w.document?.documentURI || "").includes(part));
const atlasWindow = () => byUrl("zotero-atlas/content/atlas.xhtml");
const firstRunWindow = () => byUrl("zotero-atlas/content/firstrun.xhtml");

function atlasView() {
  const w = atlasWindow();
  if (!w) return null;
  try {
    const v = w.zoteroAtlasFind?.view;
    return { name: v?.name ?? null, slug: v?.slug ?? null };
  } catch (e) {
    return { error: String(e) };
  }
}

async function addon(id) {
  const a = await AM.getAddonByID(id);
  return a
    ? { id: a.id, version: a.version, active: a.isActive, source: a.sourceURI?.spec ?? null }
    : null;
}

/**
 * The Zotero window in front: the active one. With loose-front (ARM runners only), when another
 * app holds the foreground, the topmost or last active of Zotero's windows (marked so).
 */
function front() {
  const w = Services.focus.activeWindow;
  if (w) return w.document?.documentURI || "?";
  if (!LOOSE_FRONT) return null;
  try {
    for (const top of Services.wm.getZOrderDOMWindowEnumerator(null, true)) {
      if (!top.closed)
        return `${top.document?.documentURI || "?"} (topmost; Zotero not in the foreground)`;
    }
  } catch (_e) {
    // no z-order on this system
  }
  if (lastActive && !lastActive.closed)
    return `${lastActive.document?.documentURI || "?"} (last active; Zotero not in the foreground)`;
  return null;
}
const isFront = (win, f) => Boolean(win && f && f.split(" ")[0] === win.document?.documentURI);

/** Hand a step to the script: it photographs the screen, then says so. */
async function step(name, data = {}) {
  ev(`step ${name}`, data);
  await write(`ready-${name}.json`, { step: name, ...data });
  await waitFor(() => IOUtils.exists(PathUtils.join(IO, `acted-${name}`)), 30000);
}

/**
 * The live catalogue. GitHub's raw files answer 503 now and then, and 429 for minutes on end to a
 * build machine whose address many jobs share. Zotero 10's own retries then go on for up to an
 * hour, past the script's limit, so the run ended with nothing written. Here each try fails at
 * once; after three, this Zotero (Atlas too) reads the CDN's copy instead, and the report says so.
 */
async function liveCatalog() {
  let last;
  for (let i = 0; i < 8; i++) {
    if (i) await delay(10000);
    if (i === 3) useMirror();
    try {
      const xhr = await Zotero.HTTP.request("GET", CATALOG, {
        responseType: "json",
        timeout: 30000,
        errorDelayMax: 0,
        noRetryOnThrottle: true,
      });
      if (xhr.response?.plugins) return xhr.response;
      last = new Error("no plugins in it");
    } catch (e) {
      last = e;
    }
    ev("catalogue not served", { error: String(last?.message || last).slice(0, 200) });
  }
  throw new Error(`The catalogue couldn't be fetched, so nothing was checked: ${last}`);
}

/** From here on, every request in this Zotero for the catalogue goes to the CDN's copy. */
function useMirror() {
  const target = Services.io.newURI(MIRROR);
  Services.obs.addObserver((subject) => {
    const channel = subject.QueryInterface(Ci.nsIHttpChannel);
    if (channel.URI.spec === CATALOG) channel.redirectTo(target);
  }, "http-on-modify-request");
  out.mirror = MIRROR;
  ev("using the catalogue's copy", { from: MIRROR });
}

/** What Atlas should do for this plugin on this Zotero, by its own rule (handoffPlan). */
async function expectation() {
  if (PACK) return { listed: false, install: false, pack: PACK, name: `the ${PACK} pack` };
  const entry = (await liveCatalog()).plugins.find((p) => p.slug === SLUG);
  if (!entry) return { listed: false, install: false };
  const zv = Zotero.version;
  const works = (b) =>
    b?.supports?.length > 0 &&
    !(b.min && Services.vc.compare(zv, b.min) < 0) &&
    !(b.max && Services.vc.compare(zv, b.max) > 0);
  const build =
    entry.file && entry.supports.length > 0 && works(entry.file)
      ? entry.file
      : (entry.builds || []).find(works);
  return {
    listed: true,
    id: entry.id,
    name: entry.name,
    grade: entry.grade,
    version: entry.version,
    file: build?.name ?? null,
    install: INSTALLS.has(entry.grade) && !entry.blocked && Boolean(build?.sha256),
  };
}

/** Tools › Plugins, as a person opens it before choosing Install Plugin From File. */
async function openPlugins() {
  const doc = Zotero.getMainWindow().document;
  const item = [...doc.querySelectorAll("menuitem")].find((m) =>
    /^(Plugins|Add-ons)$/.test(m.getAttribute("label") || ""),
  );
  if (item) item.doCommand();
  const w = await waitFor(() => byUrl("about:addons"), 15000);
  ev("plugins window", {
    menu: item?.id || item?.getAttribute("label") || null,
    open: Boolean(w),
    windows: windows().map((x) => x.document?.documentURI || "?"),
  });
  await delay(2000);
}

async function run() {
  await Zotero.initializationPromise;
  await Promise.race([Zotero.uiReadyPromise, delay(60000)]);
  AM = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs").AddonManager;
  out.zotero = Zotero.version;
  out.os = Services.sysinfo.getProperty("version");
  out.expect = await expectation();
  ev("ready", { atlas: await addon(ATLAS), expect: out.expect });
  await delay(3000);
  await step("zotero");

  await openPlugins();
  await step("plugins");

  const { FileUtils } = ChromeUtils.importESModule("resource://gre/modules/FileUtils.sys.mjs");
  const installFile = async (path) => {
    const inst = await AM.getInstallForFile(new FileUtils.File(path), null, {
      source: "about:addons",
      method: "install-from-file",
    });
    await inst.install();
  };
  /** Atlas's first-run screen, answered with its own Done (the recommended choice). */
  const answerFirstRun = async (name, ms) => {
    const first = await waitFor(() => firstRunWindow(), ms);
    if (first) {
      await delay(2500);
      await step(name, { front: front() });
      out[`${name}-start`] =
        [...first.document.querySelectorAll('input[name="start"]')].find((r) => r.checked)?.value ??
        null;
      const done = first.document.getElementById("done");
      if (done) done.click();
      else first.close();
      await waitFor(() => !firstRunWindow(), 10000);
    }
    return Boolean(first);
  };

  if (OVER) {
    // Atlas is in already, set up as a person leaves it; then they get the plugin-named file.
    await installFile(OVER);
    out.overFirstRun = await answerFirstRun("first-run-over", 40000);
    await delay(5000);
    out.over = await addon(ATLAS);
    out.overView = atlasView();
    ev("earlier atlas installed", { atlas: out.over, view: out.overView });
    atlasWindow()?.close();
    await delay(2000);
    await step("over", { atlas: out.over });
  }

  out.fileExists = new FileUtils.File(FILE).exists();
  // Zotero's notice, photographed while it is up, whichever step the run is at: with the plugin's
  // page, or (Atlas 1.8.0 and before) on the main window before the first-run screen. Where it is
  // against the window it belongs to; on a Mac the script asks macOS which of the two is in front.
  let stopNotice = false;
  const isNotice = (w) =>
    w.document?.documentURI?.includes("progressWindow") && w.opener && !w.opener.closed;
  const noticeShot = (async () => {
    const note = await waitFor(() => (stopNotice ? "stop" : windows().find(isNotice)), 180000);
    if (!note || note === "stop") return;
    await delay(1500);
    if (note.closed || !note.opener || note.opener.closed) return;
    const rect = (w) => ({
      url: w.document?.documentURI || "?",
      x: w.screenX,
      y: w.screenY,
      w: w.outerWidth,
      h: w.outerHeight,
    });
    out.notice = {
      text: note.document?.documentElement?.textContent?.replace(/\s+/g, " ").trim().slice(0, 200),
      at: rect(note),
      opener: rect(note.opener),
    };
    await step("notice", out.notice);
  })();
  await installFile(FILE);
  out.atlas = await addon(ATLAS);
  ev("atlas installed", { atlas: out.atlas });

  // Atlas's first-run screen comes first (not again over an Atlas already set up); the plugin
  // waits until it's answered.
  out.firstRun = await answerFirstRun("first-run", OVER ? 15000 : 40000);

  const id = out.expect.id;
  if (out.expect.install) {
    out.plugin = await waitFor(() => (id ? addon(id) : null), 120000);
  } else {
    // Nothing should install: give it time to, then look.
    await delay(25000);
    out.plugin = id ? await addon(id) : null;
  }
  const shown = await waitFor(() => {
    const v = atlasView();
    return v?.slug ? v : null;
  }, 60000);
  await delay(2500);
  stopNotice = true;
  await noticeShot;
  // Zotero's notice ("... is installed") closes by itself after 8 s and gives the focus to the
  // window it belongs to: look once it's gone.
  out.noticeGone = Boolean(
    await waitFor(
      () => !windows().some((w) => w.document?.documentURI?.includes("progressWindow")),
      20000,
    ),
  );
  await delay(1500);
  out.view = shown || atlasView();
  out.atlasWindow = Boolean(atlasWindow());
  out.front = front();
  out.atlasInFront = isFront(atlasWindow(), out.front);
  try {
    out.handoffPref = Services.prefs.getStringPref("extensions.zotero-atlas.handoff");
  } catch (_e) {
    out.handoffPref = null;
  }
  out.focus = [...focus];
  out.opened = [...opened];
  out.windows = windows().map((w) => w.document?.documentURI || "?");
  out.debug = await debugLines();
  await step("result", { view: out.view, plugin: out.plugin, front: out.front });
}

/*
 * Link mode (link.ps1, setting mode = "link"): Zotero runs as a person's would, from its default
 * profile, and the script opens zotero:// links through Windows. This answers the script's
 * questions until it says quit: cp-<name>.req asks for a checkpoint, written to cp-<name>.json
 * (Atlas's page, what's installed, the selected item, every window opened so far); closeatlas.req
 * closes the Atlas window; quit.req quits.
 * It also keeps an item to select (itemkey.txt) and notes each start (start-<n>.json).
 */
const opened = [];
/** Which window became active, and when: what ends up in front, and what put it there. */
const focus = [];
let lastActive = null;
const noteFocus = (win) =>
  win.addEventListener("activate", () => {
    lastActive = win;
    focus.push({ at: Date.now(), url: win.document?.documentURI || "?" });
  });
/** Zotero's own debug lines about links, selection and errors (extensions.zotero.debug.store). */
async function debugLines() {
  try {
    const text = await Zotero.Debug.get();
    return text
      .split("\n")
      .filter((l) => /select|not found|loadURI|error|exception|atlas/i.test(l))
      .slice(-40)
      .map((l) => l.slice(0, 300));
  } catch (e) {
    return [String(e)];
  }
}
async function checkpoint() {
  const pluginId = setting("pluginid");
  let selected = null;
  try {
    selected =
      Zotero.getActiveZoteroPane()
        ?.getSelectedItems()
        .map((i) => i.key) ?? null;
  } catch (e) {
    selected = String(e);
  }
  return {
    at: Date.now(),
    atlas: await addon(ATLAS),
    plugin: pluginId ? await addon(pluginId) : null,
    atlasWindow: Boolean(atlasWindow()),
    view: atlasView(),
    selected,
    mainSelected: (() => {
      try {
        const w = Zotero.getMainWindow();
        return {
          tab: w?.Zotero_Tabs?.selectedType ?? null,
          library: w?.ZoteroPane?.getSelectedLibraryID?.() ?? null,
          items: w?.ZoteroPane?.getSelectedItems().map((i) => i.key) ?? null,
        };
      } catch (e) {
        return String(e);
      }
    })(),
    front: front(),
    windows: windows().map((w) => w.document?.documentURI || "?"),
    opened: [...opened],
    focus: [...focus],
    debug: await debugLines(),
  };
}

async function runLink() {
  await Zotero.initializationPromise;
  await Promise.race([Zotero.uiReadyPromise, delay(60000)]);
  AM = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs").AddonManager;
  const keyFile = PathUtils.join(IO, "itemkey.txt");
  let key = await IOUtils.readUTF8(keyFile).catch(() => "");
  if (!key || !(await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID, key))) {
    // After the item list has loaded: an item saved while it loads leaves Zotero 7's list on
    // "Loading items…" for good ("item is undefined"), and every select after that fails.
    const view = await waitFor(() => Zotero.getMainWindow()?.ZoteroPane?.itemsView, 60000);
    if (view?.waitForLoad) await Promise.race([view.waitForLoad(), delay(60000)]);
    await delay(2000);
    const item = new Zotero.Item("book");
    item.setField("title", "Atlas link check");
    await item.saveTx();
    key = item.key;
    await IOUtils.writeUTF8(keyFile, key);
  }
  let n = 1;
  while (await IOUtils.exists(PathUtils.join(IO, `start-${n}.json`))) n++;
  await delay(3000);
  await write(`start-${n}.json`, {
    zotero: Zotero.version,
    os: Services.sysinfo.getProperty("version"),
    key,
    ...(await checkpoint()),
  });
  for (;;) {
    for (const child of await IOUtils.getChildren(IO)) {
      const name = PathUtils.filename(child);
      if (name === "closeatlas.req") {
        await IOUtils.remove(child);
        atlasWindow()?.close();
        await delay(1500);
        await write("closeatlas.json", { atlasWindow: Boolean(atlasWindow()) });
        continue;
      }
      if (name === "quit.req") {
        await IOUtils.remove(child);
        Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
        return;
      }
      const m = /^cp-(.+)\.req$/.exec(name);
      if (!m) continue;
      await IOUtils.remove(child);
      await write(`cp-${m[1]}.json`, await checkpoint());
    }
    await delay(500);
  }
}

// biome-ignore lint/correctness/noUnusedVariables: Zotero calls it
function startup() {
  if (!IO) return;
  for (const w of windows()) noteFocus(w);
  Services.ww.registerNotification((win, topic) => {
    if (topic !== "domwindowopened") return;
    noteFocus(win);
    win.addEventListener(
      "load",
      () => {
        const entry = {
          at: Date.now(),
          url: win.document?.documentURI || "?",
          opener: win.opener?.document?.documentURI || null,
        };
        opened.push(entry);
        // A notice's words are filled in after it loads.
        win.setTimeout(() => {
          entry.text = win.document?.documentElement?.textContent
            ?.replace(/\s+/g, " ")
            .trim()
            .slice(0, 200);
        }, 1000);
        win.addEventListener("unload", () => (entry.closedAt = Date.now()), { once: true });
      },
      { once: true },
    );
  });
  if (setting("mode") === "link") {
    runLink().catch((e) => write("link-error.json", { error: String(e?.stack || e) }));
    return;
  }
  Services.console.registerListener({
    observe(m) {
      const s = String(m.message ?? m);
      if (/atlas/i.test(s) && out.console.length < 200) out.console.push(s.slice(0, 400));
    },
  });
  run()
    .catch((e) => out.errors.push(String(e?.stack || e)))
    .finally(async () => {
      await write("finished.json", out).catch(() => {});
      Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
    });
}
