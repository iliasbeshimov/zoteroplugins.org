/* global Zotero, Services, Components, ChromeUtils, ADDON_UNINSTALL, setTimeout, clearTimeout */
/*
 * Zotero Atlas
 *
 * Finds and installs plugins from zoteroplugins.org inside Zotero, filtered to this Zotero's
 * version, with each plugin's grade, and looks after the plugins already installed:
 * - it can hold each update until the directory has checked it (the one question on the first-run
 *   screen, recommended; a setting afterwards, in About and Zotero's settings). An update whose
 *   file we analysed and
 *   whose grade isn't lower than the version you have installs as usual; anything else waits in
 *   "Your plugins" for you to decide. Plugins the directory doesn't list are never held: we
 *   can't check them. Holding uses Zotero's own install listeners and changes no Zotero setting,
 *   so removing Atlas leaves Zotero's updates exactly as they were.
 * - it tells you when a plugin is blocked by Zotero's blocklist or named in our list of known
 *   security problems (a bar above your library until you deal with it), when one drops a grade,
 *   when an update is held, when Zotero turned one off and a version that works is listed, or when
 *   a newer version is out and Zotero hasn't installed it (one notice, and a red dot on the
 *   Atlas button by the sync button until you look). A plugin you turned off gets neither: what's
 *   known about it waits in "Your plugins", and comes back with the dot when you turn it on.
 * - it shows each plugin's grade in Tools → Plugins, marks the plugins it can't check, and after
 *   an update lets you go back to the version you had (the file we analysed).
 * - it turns plugins off and on, and removes them: "Remove…" asks first, then Zotero stops the
 *   plugin at once (and runs its uninstall, which may delete its settings) and deletes it when
 *   the Atlas window closes, with Undo until then: Zotero's own Plugins window does the same.
 *   Nothing is sent about it.
 * - two weeks after it first sees a listed plugin turned on, it asks how that plugin is working:
 *   a blue dot on the Atlas button (never the red one, which is kept for things that need you)
 *   and a card in "Your plugins" with five stars. At most three plugins at a time, at most once
 *   a month, each plugin asked about once, and no notice. Nothing is sent until you click Post.
 * - it moves your plugins to another computer: "Move to another computer" saves a list of them
 *   (and, if you ask, their settings) to a file you choose; opened in Atlas on the other
 *   computer, it installs the checked files for those plugins and sets those settings. The file
 *   is only read and written on your computer; nothing about it is sent.
 * - it makes restore points (backup.js): the library database, every attachment file (linked
 *   files outside the Zotero folder too), the plugins with their settings, and styles. One before
 *   any plugin installs or updates, listed or not (the install waits the seconds it takes), one a
 *   day, and one when you ask; one confirmed click puts one back and restarts Zotero. They go to
 *   a folder you can change (by default "Zotero Atlas Backups" beside the Zotero data folder; a
 *   cloud-drive folder works), 30 days, at most 10. API keys and passwords are never put in one.
 *   Atlas uploads none of it; after restoring a synced library, Zotero's own sync replaces the
 *   online My Library with it. Removing Atlas leaves the restore points where they are.
 * - it notes what plugins change in your library (activity.js): each change a plugin makes, with
 *   what it was before, kept 30 days, and a copy of each file a plugin deletes for good. A bar in
 *   Zotero's window when a plugin deletes something for good or changes many items at once.
 *   Nothing about it is sent.
 *
 * What it contacts:
 * - raw.githubusercontent.com, the directory's public repository: the catalogue (catalog.json)
 *   once a day, and the list of known security problems (advisories.json) every hour, asking
 *   with its ETag so an unchanged list isn't downloaded again. Find
 *   plugins shows plugin icons and screenshots from the same repository (site/public/icons and
 *   site/public/shots); pictures from anywhere else are never loaded.
 *   github.com for a plugin file when you click Install or go back to an earlier version.
 *   Zotero's own installer downloads the file and refuses it unless it matches the SHA-256 we
 *   analysed.
 * - zoteroatlas.com, while "Share my plugin list" is ticked (it is on a new install, and stays as
 *   it was on an update; the box is at the bottom of About in the Atlas window, and in Zotero's
 *   settings): the installed plugins' IDs, versions and whether each is enabled, under a random
 *   ID made on this computer, with the Zotero version, the operating system and this plugin's
 *   version. Sent shortly after it's installed, when that list changes, and once a week.
 *   Unticking it sends one request to delete the record. Nothing from your library, no account,
 *   nothing that identifies you.
 * - zoteroatlas.com, when you post a rating: the plugin and version you rate, your stars and
 *   review, the Zotero version, the operating system and this plugin's version, a scrambled ID
 *   for this Zotero (so rating again replaces your rating) and, while "Share my plugin list" is
 *   ticked, the random ID above (so the rating can say how long you had the plugin).
 *
 * What it stores: its settings (extensions.zotero-atlas.*) and, in <Zotero data
 * directory>/zotero-atlas/, the catalogue, the advisories, what plugins changed and the copies of
 * files they deleted. Uninstalling removes all of it but those copies (they're yours) and the
 * restore points.
 */

const ID = "atlas@zoteroatlas.com";
const RAW = "https://raw.githubusercontent.com/iliasbeshimov/zoteroplugins.org/main/data";
const CATALOG_URL = `${RAW}/generated/catalog.json`;
const ADVISORIES_URL = `${RAW}/advisories.json`;
const USAGE_URL = "https://zoteroatlas.com/api/v1/plugins";
const RATINGS_URL = "https://zoteroatlas.com/api/v1/ratings";
const SITE = "https://zoteroplugins.org";
// Plugin icons and screenshots, copied into the directory's repository: never a README's own host.
const ASSETS =
  "https://raw.githubusercontent.com/iliasbeshimov/zoteroplugins.org/main/site/public/";
const ASSET_PATH = /^(icons|shots)\/[a-z0-9][a-z0-9._-]*\.(png|jpg)$/;
const HOME = "https://zoteroatlas.com";

/**
 * Opens a page in the browser. Pages on zoteroplugins.org get ?ref=atlas, which only tells the site
 * not to show its note about this plugin; the site takes it out of the address straight away.
 */
function openPage(url) {
  if (url.startsWith(`${SITE}/`)) {
    const cut = url.indexOf("#");
    const path = cut < 0 ? url : url.slice(0, cut);
    const hash = cut < 0 ? "" : url.slice(cut);
    url = `${path}${path.includes("?") ? "&" : "?"}ref=atlas${hash}`;
  }
  Zotero.launchURL(url);
}
const PREF = {
  usage: "extensions.zotero-atlas.usage", // "yes" or "no"; "" only before the first start
  // "hold" or "off"; "ask" from a new install until the first-run screen is answered (not holding
  // meanwhile); "" from before 1.0, when it wasn't asked ("Your plugins" offers it): not holding.
  updates: "extensions.zotero-atlas.updates",
  id: "extensions.zotero-atlas.id", // the random ID, only while usage is "yes"
  state: "extensions.zotero-atlas.state", // JSON, see state()
  // The plugin pack picked on the first-run screen ("" for none): Discover shows it first. Kept
  // on this computer only, never sent.
  start: "extensions.zotero-atlas.start",
  // The address of the Atlas file whose plugin was handed over (see handoff()), so it's done once.
  handoff: "extensions.zotero-atlas.handoff",
  // "off" to stop making restore points; anything else (a new install too) makes them.
  backups: "extensions.zotero-atlas.backups",
  // "off" to stop noting what plugins change in the library; anything else notes it.
  activity: "extensions.zotero-atlas.activity",
};
// The first-run screen's answers to "What do you use Zotero for?", as pack slugs. Built in: the
// screen opens before the catalogue is fetched, so it can't wait for the catalogue's list.
const START_PACKS = ["undergraduates", "masters-students", "phd-students", "researchers"];
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const START_DELAY = 20 * 1000; // after startup, before the first check: let Zotero settle
const ASK_DELAY = 8 * 1000; // after the main window opens, before the first-run screen
const ADVISORIES_EVERY = HOUR;
const STUCK_AFTER = 3 * DAY; // behind the listed version this long, with nothing held: tell
const RECENT = 30 * DAY; // updates shown under "Updates", with a way back
const WAIT_AT_MOST = WEEK; // an update we haven't checked by then is yours to decide
const RANK = { "A+": 4, A: 3, B: 2, C: 1, "–": 0 };
const RATER_SALT = "zotero-atlas ratings v1";
const RATER_ROUNDS = 600000;
const REMOVED_FOR = 30 * DAY; // a removed plugin can still be rated for this long
const ASK_AFTER = 14 * DAY; // in use this long before Atlas asks how a plugin is working
const ASK_EVERY = 30 * DAY; // at most one round of asking a month; a round's cards last as long
const ASK_AT_MOST = 3; // plugins asked about in one round
const MAX_REVIEW = 1000;
const XHTML = "http://www.w3.org/1999/xhtml";
// Zotero keeps every stylesheet it has loaded, by its address, until it quits, and an update
// doesn't clear them. So each stylesheet's address ends in ?v=<this version>: after an update
// without a restart, the new version's pages get its own styles, not the old version's
// (build.py checks the two .xhtml pages; the two added here use `version`).
const CONTENT = "chrome://zotero-atlas/content";

// bootstrap.js's own scope: backup.js is loaded into it.
const SCOPE = this;
let rootURI = "";
let version = "";
let chromeHandle = null;
let started = false;
let timer = null;
let advTimer = null;
let askTimer = null;
let refreshTimer = null;
let asked = false;
let atlasWindow = null;
let handoffPage = ""; // a plugin's slug to open once the first-run screen is answered
let handoffNote = ""; // and the notice to show with it
let handoffStart = ""; // a pack the Atlas file was downloaded for: the first-run screen starts on it
let catalog = null; // { data, fetchedAt }
let advisories = null; // { data, fetchedAt }
let last = null; // the latest review(), for the windows and the Plugins window
let backups = null; // restore points (backup.js), or null where it can't run
let backupTimer = null;
let activity = null; // what plugins change (activity.js), or null where it can't run
let wantChanges = null; // { plugin, from }: "See what changed" in an alert, for the Atlas window
const windows = new Map(); // main window → { menu, button, banner, style }
const pages = new Set(); // open Plugins window documents we've added to
const listeners = new Set(); // the Atlas window's refresh, while it's open
const paused = new Map(); // add-on ID → an update download held this session
const allowOnce = new Set(); // "id@version": installs Atlas started or you allowed
const removing = new Set(); // add-on IDs removed from the Atlas window, with Undo until it's done

// ---------------------------------------------------------------------------------------------
// Lifecycle

// Nothing to set up, and nothing to clear: Zotero 7–10 call install() with ADDON_INSTALL for an
// update too (plugins.js forgets the old version in onInstalling, before onInstalled reads it), so
// clearing here wiped the sharing and holding choices, the ID and what Atlas remembers on every update. A
// removal clears everything in uninstall(), which Zotero does call with ADDON_UNINSTALL, so a
// later install still starts with nothing.
function install() {}

function startup({ id, version: v, rootURI: root }) {
  if (started) return;
  started = true;
  rootURI = root;
  version = v;
  const aomStartup = Components.classes["@mozilla.org/addons/addon-manager-startup;1"].getService(
    Components.interfaces.amIAddonManagerStartup,
  );
  chromeHandle = aomStartup.registerChrome(Services.io.newURI(`${rootURI}manifest.json`), [
    ["content", "zotero-atlas", "content/"],
  ]);
  Zotero.ZoteroAtlas = Atlas;
  backups = loadBackups();
  activity = loadActivity();
  // As early as Atlas starts, so a plugin's writes at startup are noted too.
  if (activityOn()) activity.start().catch((e) => Zotero.logError(e));
  // A new install: sharing the plugin list starts on, without a question (the box in About, or
  // Zotero's settings, turns it off), and holding updates is asked on the first-run screen. An
  // update keeps whatever was chosen before, "Don't send" included. Set before the observers, so
  // this sends nothing by itself: the first check, a little later, sends the first report.
  if (!pref(PREF.usage)) {
    setPref(PREF.usage, "yes");
    if (!pref(PREF.updates)) setPref(PREF.updates, "ask");
  }
  Services.prefs.addObserver(PREF.usage, onUsagePref);
  Services.prefs.addObserver(PREF.updates, onUpdatesPref);
  Zotero.PreferencePanes.register({
    pluginID: id,
    src: `${rootURI}settings.xhtml`,
    scripts: [`${rootURI}settings.js`],
  });
  const AM = addonManager();
  AM.addInstallListener(installListener);
  AM.addAddonListener(addonListener);
  // What was fetched last time, so an update that arrives before today's check can be judged.
  readSaved("catalog.json").then((c) => {
    if (c && !catalog) catalog = c;
  });
  readSaved("advisories.json").then((a) => {
    if (a && !advisories) advisories = a;
  });
  for (const win of Zotero.getMainWindows()) addToWindow(win);
  watchPluginsWindows(true);
  Zotero.initializationPromise.then(() => {
    if (started) addLinkHandler();
  });
  // At Zotero's start the main window opens after plugins; installed while Zotero is open, it
  // won't load again. Either way, wait for it here rather than for onMainWindowLoad alone.
  Zotero.uiReadyPromise.then(() => {
    if (!started) return;
    const win = Zotero.getMainWindows()[0];
    if (win) {
      addToWindow(win);
      maybeAsk(win);
      handoff().catch((e) => Zotero.debug(`Zotero Atlas: handoff failed: ${e}`));
    }
    startBackups();
  });
  timer = setTimeout(check, START_DELAY);
}

function shutdown() {
  if (!started) return;
  started = false;
  for (const t of [timer, advTimer, askTimer, refreshTimer, backupTimer]) clearTimeout(t);
  timer = advTimer = askTimer = refreshTimer = backupTimer = null;
  backups?.close();
  backups = null;
  activity?.close();
  activity = null;
  Services.prefs.removeObserver(PREF.usage, onUsagePref);
  Services.prefs.removeObserver(PREF.updates, onUpdatesPref);
  try {
    const AM = addonManager();
    AM.removeInstallListener(installListener);
    AM.removeAddonListener(addonListener);
  } catch (_e) {
    // Zotero is closing.
  }
  watchPluginsWindows(false);
  removeLinkHandler();
  for (const doc of [...pages]) undecorate(doc);
  for (const win of [...windows.keys()]) removeFromWindow(win);
  if (atlasWindow && !atlasWindow.closed) atlasWindow.close();
  atlasWindow = null;
  listeners.clear();
  paused.clear();
  allowOnce.clear();
  if (chromeHandle) chromeHandle.destruct();
  chromeHandle = null;
  delete Zotero.ZoteroAtlas;
}

function uninstall(_data, reason) {
  if (reason !== ADDON_UNINSTALL) return;
  removed();
  clearPrefs();
  let keep = false;
  try {
    const kept = dataFile("deleted");
    keep = kept.exists() && kept.directoryEntries.hasMoreElements();
  } catch (_e) {
    keep = false;
  }
  try {
    const dir = dataFile();
    if (keep) {
      // Copies of files a plugin deleted for good: yours, so they stay.
      const all = dir.directoryEntries;
      while (all.hasMoreElements()) {
        const f = all.nextFile;
        if (f.leafName !== "deleted") f.remove(true);
      }
    } else dir.remove(true);
  } catch (_e) {
    // Nothing stored yet.
  }
}

function onMainWindowLoad({ window }) {
  addToWindow(window);
  maybeAsk(window);
}

function onMainWindowUnload({ window }) {
  removeFromWindow(window);
}

// The first-run screen, once per session, a moment after the window is there, until it's answered:
// whether to hold plugin updates. Only a new install is asked ("ask"); someone from before 1.0
// ("") gets the offer in "Your plugins" instead.
function maybeAsk(window) {
  if (asked || pref(PREF.updates) !== "ask") return;
  asked = true;
  askTimer = setTimeout(() => ask(window), ASK_DELAY);
}

// ---------------------------------------------------------------------------------------------
// Settings and state

function pref(key) {
  return Services.prefs.getStringPref(key, "");
}

function setPref(key, value) {
  Services.prefs.setStringPref(key, value);
}

// Atlas removed while sharing was on: delete its record, as unticking the box does, and let the
// server count one removal (by day, version and how long it was installed; nothing else). Not
// waited for, and a failure is ignored: Zotero is removing Atlas either way. Never on an update.
function removed() {
  const id = pref(PREF.id);
  if (pref(PREF.usage) !== "yes" || !id) return;
  try {
    Zotero.HTTP.request("DELETE", `${USAGE_URL}/${id}?reason=removed`, {
      timeout: 20000,
      errorDelayMax: 0,
    }).catch((e) => Zotero.debug(`Zotero Atlas: removal not sent: ${e}`));
  } catch (e) {
    Zotero.debug(`Zotero Atlas: removal not sent: ${e}`);
  }
}

function clearPrefs() {
  for (const key of Object.values(PREF)) Services.prefs.clearUserPref(key);
}

/**
 * catalogEtag, advisoriesEtag: the files' freshness. sentAt, sentHash: the last usage report.
 * seen: { addonId: { grade, version, slug, name, installed, since, early } } as last reviewed, so
 *   a grade drop and an update can be told. since: when Atlas first saw it installed; early: it
 *   was there before Atlas (or before Atlas kept since), so it's been in use at least that long.
 * noticed: { key: time } notices already shown, so each shows once.
 * acked: { key: time } what needed you when you last opened "Your plugins": the red dot is for
 *   anything since. dismissed: { key: time } bars you closed.
 * removed: { addonId: { slug, name, version, at } } plugins removed in the last 30 days, so
 *   they can still be rated.
 * rated: { "slug|version": { stars, at } } ratings posted from this Zotero.
 * asked: { slug: { at, how } } plugins Atlas has asked about ("asked") or you put off ("later"):
 *   each is asked about once.
 * askRound: { at, slugs, seenAt } the plugins asked about now, and when you saw them in "Your
 *   plugins" (which clears the blue dot). A round's cards go after ASK_EVERY.
 * held: { addonId: { version, from, reason, at, name } } updates waiting: "unchecked" until the
 *   directory has analysed the file, "worse", "blocked" or "advisory" until you decide, "kept"
 *   once you chose to keep your version, "pinned" after you went back.
 * pinned: { addonId: version } the version you went back to; its updates wait for you.
 * history: { addonId: [{ from, to, at }] } recent version changes, newest first.
 * behind: { addonId: { version, since } } a newer listed version Zotero hasn't installed.
 * hashes: { addonId: { path, size, modified, sha256 } } installed files already hashed.
 */
function state() {
  try {
    const s = JSON.parse(pref(PREF.state) || "{}");
    return s && typeof s === "object" ? s : {};
  } catch (_e) {
    return {};
  }
}

function saveState(patch) {
  const next = { ...state(), ...patch };
  setPref(PREF.state, JSON.stringify(next));
  return next;
}

function dataFile(name) {
  const f = Zotero.File.pathToFile(Zotero.DataDirectory.dir);
  f.append("zotero-atlas");
  if (name) f.append(name);
  return f;
}

const holding = () => pref(PREF.updates) === "hold";

// ---------------------------------------------------------------------------------------------
// The catalogue (once a day) and the advisories (every hour), both from the directory's repository

async function readSaved(name) {
  try {
    const f = dataFile(name);
    if (!f.exists()) return null;
    const saved = JSON.parse(await Zotero.File.getContentsAsync(f));
    return saved?.data?.schemaVersion === 1 ? saved : null;
  } catch (_e) {
    return null;
  }
}

async function writeSaved(name, saved) {
  try {
    await Zotero.File.createDirectoryIfMissingAsync(dataFile().path);
    await Zotero.File.putContentsAsync(dataFile(name), JSON.stringify(saved));
  } catch (e) {
    Zotero.debug(`Zotero Atlas: couldn't save ${name}: ${e}`);
  }
}

/** A JSON file kept for `maxAge`, fetched again with its ETag: the cached copy or a fresh one. */
async function fetchKept({ name, url, maxAge, etagKey, cached, valid }, force) {
  let kept = cached || (await readSaved(name));
  if (!force && kept && Date.now() - kept.fetchedAt < maxAge) return kept;
  const headers = { Accept: "application/json" };
  const etag = state()[etagKey];
  if (kept && etag) headers["If-None-Match"] = etag;
  let xhr;
  try {
    xhr = await Zotero.HTTP.request("GET", url, {
      headers,
      successCodes: [200, 304],
      timeout: 30000,
    });
  } catch (e) {
    Zotero.debug(`Zotero Atlas: couldn't fetch ${name}: ${e}`);
    if (kept) return kept;
    throw e;
  }
  if (xhr.status === 304 && kept) {
    kept = { ...kept, fetchedAt: Date.now() };
  } else {
    const data = JSON.parse(xhr.responseText);
    if (data?.schemaVersion !== 1 || !valid(data)) throw new Error(`${name} isn't readable`);
    kept = { data, fetchedAt: Date.now() };
    saveState({ [etagKey]: xhr.getResponseHeader("ETag") || "" });
  }
  await writeSaved(name, kept);
  return kept;
}

async function fetchCatalog(force) {
  try {
    catalog = await fetchKept(
      {
        name: "catalog.json",
        url: CATALOG_URL,
        maxAge: DAY,
        etagKey: "catalogEtag",
        cached: catalog,
        valid: (d) => Array.isArray(d.plugins),
      },
      force,
    );
  } catch (e) {
    if (String(e.message).includes("readable"))
      throw new Error("The catalogue isn't in the form this version understands.");
    throw new Error("The catalogue couldn't be fetched. Check your connection and try again.");
  }
  return catalog.data;
}

/** The known security problems; an empty list when they can't be fetched. */
async function fetchAdvisories(force) {
  try {
    advisories = await fetchKept(
      {
        name: "advisories.json",
        url: ADVISORIES_URL,
        maxAge: ADVISORIES_EVERY,
        etagKey: "advisoriesEtag",
        cached: advisories,
        valid: (d) => Array.isArray(d.advisories),
      },
      force,
    );
  } catch (_e) {
    // Keep what we had; nothing new is known.
  }
  return advisories?.data?.advisories ?? [];
}

// ---------------------------------------------------------------------------------------------
// Installed plugins and what the catalogue says about them

function addonManager() {
  try {
    return ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs").AddonManager;
  } catch (_e) {
    return ChromeUtils.import("resource://gre/modules/AddonManager.jsm").AddonManager;
  }
}

async function installed() {
  const AM = addonManager();
  const all = await AM.getAllAddons();
  // What Zotero lets you do with each one (an add-on without permissions, in tests: anything).
  const may = (a, perm) => typeof a.permissions !== "number" || Boolean(a.permissions & perm);
  return all
    .filter((a) => a.type === "extension" && a.id && a.id !== ID)
    .map((a) => ({
      id: a.id,
      name: a.name || a.id,
      version: a.version || "",
      enabled: Boolean(a.isActive),
      appDisabled: Boolean(a.appDisabled),
      userDisabled: Boolean(a.userDisabled),
      // Removed, and deleted when the window that removed it closes (or at the next start).
      removing: Boolean(a.pendingOperations & AM.PENDING_UNINSTALL),
      canRemove: may(a, AM.PERM_CAN_UNINSTALL),
      canOff: may(a, AM.PERM_CAN_DISABLE),
      canOn: may(a, AM.PERM_CAN_ENABLE),
      file: addonFile(a),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The .xpi Zotero keeps for an installed add-on, or null for one loaded from a folder. */
function addonFile(addon) {
  try {
    const uri = addon.getResourceURI ? addon.getResourceURI() : null;
    if (uri?.scheme !== "jar") return null;
    return uri
      .QueryInterface(Components.interfaces.nsIJARURI)
      .JARFile.QueryInterface(Components.interfaces.nsIFileURL).file;
  } catch (_e) {
    return null;
  }
}

/** A file's SHA-256, read in one go (plugin files are a few megabytes at most). */
function fileSha256(file) {
  const Cc = Components.classes;
  const Ci = Components.interfaces;
  const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  hash.init(hash.SHA256);
  const stream = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(
    Ci.nsIFileInputStream,
  );
  stream.init(file, 0x01, 0, 0);
  try {
    hash.updateFromStream(stream, 0xffffffff);
  } finally {
    stream.close();
  }
  const bin = hash.finish(false);
  let out = "";
  for (let i = 0; i < bin.length; i++) out += bin.charCodeAt(i).toString(16).padStart(2, "0");
  return out;
}

/** The installed file's SHA-256, remembered until the file changes. */
function installedSha256(a, hashes) {
  const f = a.file;
  if (!f) return null;
  try {
    const known = hashes[a.id];
    const size = f.fileSize;
    const modified = f.lastModifiedTime;
    if (known && known.path === f.path && known.size === size && known.modified === modified)
      return known.sha256;
    const sha256 = fileSha256(f);
    hashes[a.id] = { path: f.path, size, modified, sha256 };
    return sha256;
  } catch (e) {
    Zotero.debug(`Zotero Atlas: couldn't read ${a.id}'s file: ${e}`);
    return null;
  }
}

/** Whether Zotero at `zv` installs this build, comparing versions the way Zotero does. */
function worksWith(build, zv) {
  if (!build || build.supports.length === 0) return false;
  if (build.min && Services.vc.compare(zv, build.min) < 0) return false;
  if (build.max && Services.vc.compare(zv, build.max) > 0) return false;
  return true;
}

/** The release file to install on Zotero `zv`: the main build, or another build that works. */
function fileFor(entry, zv) {
  if (entry.file && entry.supports.length > 0 && worksWith(entry.file, zv)) return entry.file;
  return entry.builds.find((b) => worksWith(b, zv)) || null;
}

/**
 * Every file of a plugin the directory analysed: the listed release's builds, what its update
 * address offers, and up to three earlier releases. Each with its version and grade.
 */
function checkedFiles(entry) {
  const out = [];
  for (const b of [entry.file, ...(entry.builds || [])])
    if (b?.sha256)
      out.push({ version: entry.version, grade: entry.grade, sha256: b.sha256, build: b });
  if (entry.update?.sha256 && entry.update.version)
    out.push({
      version: entry.update.version,
      grade: entry.update.grade,
      sha256: entry.update.sha256,
    });
  for (const p of entry.previous || [])
    if (p.file?.sha256)
      out.push({ version: p.version, grade: p.grade, sha256: p.file.sha256, build: p.file });
  return out;
}

/** The grade the directory gave this version of the plugin, or null if it never checked it. */
function gradeOfVersion(entry, v) {
  if (!entry || !v) return null;
  if (Services.vc.compare(v, entry.version) === 0) return entry.grade;
  if (entry.update?.version && Services.vc.compare(v, entry.update.version) === 0)
    return entry.update.grade;
  const p = (entry.previous || []).find((x) => Services.vc.compare(v, x.version) === 0);
  return p ? p.grade : null;
}

/**
 * Known security problems that cover this version of this add-on. Only open ones: the file's
 * `advisories` list (lifted ones move to its `past` list, which Atlas never reads).
 */
function advisoriesFor(list, addonId, v) {
  return (list || []).filter(
    (x) =>
      x.addon === addonId &&
      (!x.affects?.min || Services.vc.compare(v, x.affects.min) >= 0) &&
      (!x.affects?.max || Services.vc.compare(v, x.affects.max) <= 0),
  );
}

/**
 * Whether an advisory stops installs: "paused" when the plugin file itself is the problem, so
 * Atlas installs nothing it covers. "warned" (the default, also for entries written before the
 * field existed): the file is fine but something around it isn't, so installing stays your
 * choice, after the warning.
 */
const pauses = (x) => x.install === "paused";

/** The open advisories covering the version the catalogue lists for `entry`. */
function entryAdvisories(entry, list = advisories?.data?.advisories) {
  return entry ? advisoriesFor(list, entry.id, entry.version) : [];
}

/**
 * Whether an update to `v` (file `sha256`) of the plugin `entry`, replacing `from`, installs now
 * or waits, and why: { hold: false } or { hold: true, reason }. Plugins the directory doesn't
 * list are never held. A version you went back from waits while you're pinned to the old one.
 */
function holdDecision({ entry, id, v, from, sha256, adv, pinned }) {
  if (pinned) return { hold: true, reason: "pinned" };
  if (!entry) return { hold: false };
  if (advisoriesFor(adv, id, v).length) return { hold: true, reason: "advisory" };
  if (entry.blocked && Services.vc.compare(v, entry.version) === 0)
    return { hold: true, reason: "blocked" };
  const file = sha256 ? checkedFiles(entry).find((f) => f.sha256 === sha256) : null;
  if (!file || file.grade === "–") return { hold: true, reason: "unchecked" };
  const before = gradeOfVersion(entry, from);
  if (before && before !== "–" && RANK[file.grade] < RANK[before])
    return { hold: true, reason: "worse", grade: file.grade, before };
  return { hold: false };
}

/*
 * Moving plugins to another computer. Export writes a file listing the installed plugins (and,
 * if asked, their settings); import reads one, plans what to install from the catalogue's checked
 * files, installs through the same hash-verified path as the Atlas window, then applies settings.
 * The file stays on the user's computer: nothing about it is sent anywhere.
 */

/** Pref names that probably hold a credential; left out of an export unless the user asks. */
const SECRET_PREF = /key|token|secret|passw|auth|cookie|session/i;
function isSecretPref(name) {
  return SECRET_PREF.test(String(name).split(".").pop());
}

/** Zotero's own pref branches: never exported, even when a plugin declares a default there. */
function zoteroOwnPref(name) {
  const n = String(name);
  if (!n.startsWith("extensions.zotero.")) return false;
  // extensions.zotero.<plugin>.<pref> belongs to the plugin; extensions.zotero.<pref> to Zotero.
  return n.split(".").length <= 3;
}

/**
 * The default prefs a plugin declares in its prefs.js: { name: value } from lines like
 * pref("extensions.x.y", true);. Anything else in the file is ignored.
 */
function parsePrefsJs(text) {
  const out = {};
  const re = /^\s*(?:user_)?pref\(\s*(["'])((?:\\.|(?!\1).)+)\1\s*,\s*(.+?)\s*\)\s*;?\s*$/gm;
  for (const m of String(text || "").matchAll(re)) {
    const raw = m[3];
    let value;
    if (raw === "true" || raw === "false") value = raw === "true";
    else if (/^-?\d+$/.test(raw)) value = Number(raw);
    else {
      try {
        value = JSON.parse(raw.replace(/^'(.*)'$/s, (_s, x) => JSON.stringify(x)));
      } catch (_e) {
        continue;
      }
      if (typeof value !== "string") continue;
    }
    out[m[2]] = value;
  }
  return out;
}

/**
 * The branches to read a plugin's settings from: each declared pref's parent ("extensions.x."),
 * leaving out Zotero's own prefs and branches too short to belong to one plugin.
 */
function prefBranches(declared) {
  const out = new Set();
  for (const name of Object.keys(declared || {})) {
    if (zoteroOwnPref(name)) continue;
    const parts = name.split(".");
    if (parts.length < 3) continue;
    out.add(`${parts.slice(0, -1).join(".")}.`);
  }
  return [...out].sort();
}

/**
 * Which of a plugin's current pref values go in the file: those it declares, and others under the
 * same branches; never Zotero's own; secrets only with `secrets`. `values` is { name: value } read
 * from those branches. Returns { prefs, leftOut } where leftOut counts secrets withheld.
 */
function prefsToExport(declared, values, { secrets = false } = {}) {
  const branches = prefBranches(declared);
  const prefs = {};
  let leftOut = 0;
  for (const name of Object.keys(values || {}).sort()) {
    if (zoteroOwnPref(name)) continue;
    const mine = Object.hasOwn(declared || {}, name) || branches.some((b) => name.startsWith(b));
    if (!mine) continue;
    const v = values[name];
    if (!["string", "number", "boolean"].includes(typeof v)) continue;
    if (!secrets && isSecretPref(name)) {
      leftOut++;
      continue;
    }
    prefs[name] = v;
  }
  return { prefs, leftOut };
}

/** "zotero-plugins-2026-11-13.json" for a Date. */
function exportName(now) {
  return `zotero-plugins-${new Date(now).toISOString().slice(0, 10)}.json`;
}

/**
 * The export file. `plugins` are installed add-ons with their file's sha256; `byId` maps add-on
 * IDs to catalogue entries; `settings` (optional) maps add-on IDs to prefs from prefsToExport.
 */
function exportDoc({ atlas, zotero, now, plugins, byId, settings }) {
  const doc = {
    atlas,
    exportedAt: new Date(now).toISOString(),
    zotero,
    plugins: plugins.map((a) => {
      const entry = byId[a.id];
      const file =
        entry && a.sha256 ? checkedFiles(entry).find((f) => f.sha256 === a.sha256) : null;
      return {
        id: a.id,
        name: a.name,
        version: a.version,
        sha256: a.sha256 || null,
        checked: Boolean(file && file.grade !== "–"),
      };
    }),
  };
  if (settings) {
    doc.settings = {};
    for (const a of plugins)
      if (settings[a.id] && Object.keys(settings[a.id]).length) doc.settings[a.id] = settings[a.id];
  }
  return doc;
}

/** An export file read back, or null if it isn't one. */
function readExport(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (_e) {
    return null;
  }
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.plugins)) return null;
  const plugins = doc.plugins
    .filter((p) => p && typeof p.id === "string" && p.id && p.id !== ID)
    .map((p) => ({
      id: p.id,
      name: typeof p.name === "string" && p.name ? p.name : p.id,
      version: typeof p.version === "string" ? p.version : "",
    }));
  const settings = {};
  if (doc.settings && typeof doc.settings === "object")
    for (const [id, prefs] of Object.entries(doc.settings)) {
      if (!prefs || typeof prefs !== "object") continue;
      const ok = {};
      for (const [k, v] of Object.entries(prefs))
        if (!zoteroOwnPref(k) && ["string", "number", "boolean"].includes(typeof v)) ok[k] = v;
      settings[id] = ok;
    }
  return { plugins, settings };
}

/**
 * What import will do with each plugin in the file, on Zotero `zv`:
 *   installed: already installed (any version);
 *   install: the file's exact version, a checked file that works here;
 *   newer: the exact version can't be installed, so the newest checked one that works here;
 *   incompatible: the directory has checked files, but none for this Zotero;
 *   unchecked: no file the directory analysed (Atlas only installs those), or blocked;
 *   advisory: every checked file is on the list of known security problems.
 * Items to install carry `build`, `version` and `grade`.
 */
function planImport(plugins, { byId, installedIds, zv, adv }) {
  const have = new Set(installedIds || []);
  return plugins.map((p) => {
    const base = { id: p.id, name: p.name, wanted: p.version };
    if (have.has(p.id)) return { ...base, action: "installed" };
    const entry = byId[p.id];
    if (!entry || entry.blocked) return { ...base, action: "unchecked" };
    const checked = checkedFiles(entry).filter((f) => f.build && f.grade !== "–");
    if (!checked.length) return { ...base, action: "unchecked" };
    // Moving plugins installs without asking about each one: nothing with a known problem.
    const files = checked.filter((f) => !advisoriesFor(adv, p.id, f.version).length);
    if (!files.length) return { ...base, action: "advisory", slug: entry.slug };
    const exact = files.find(
      (f) => p.version && Services.vc.compare(f.version, p.version) === 0 && worksWith(f.build, zv),
    );
    if (exact)
      return {
        ...base,
        action: "install",
        version: exact.version,
        grade: exact.grade,
        build: exact.build,
        slug: entry.slug,
      };
    const works = files
      .filter((f) => worksWith(f.build, zv))
      .sort((a, b) => Services.vc.compare(b.version, a.version));
    if (works.length)
      return {
        ...base,
        action: "newer",
        version: works[0].version,
        grade: works[0].grade,
        build: works[0].build,
        slug: entry.slug,
      };
    return { ...base, action: "incompatible" };
  });
}

/** The one line the import list shows for a planned item. */
function planText(item) {
  switch (item.action) {
    case "install":
      return `Installs ${item.version}, checked`;
    case "newer":
      return `Installs ${item.version}, the newest checked one`;
    case "installed":
      return "Already installed";
    case "incompatible":
      return "Doesn't work with this Zotero";
    case "advisory":
      return "Not installed: on our list of known security problems";
    default:
      return "Can't install: no checked file";
  }
}

/** Settings to apply after import: only for plugins just installed, only prefs in the file. */
function settingsToApply(plan, settings, installedNow) {
  const done = new Set(installedNow || []);
  const out = {};
  for (const item of plan)
    if (
      (item.action === "install" || item.action === "newer") &&
      done.has(item.id) &&
      settings[item.id]
    )
      out[item.id] = settings[item.id];
  return out;
}

/** The prefs.js inside an installed plugin's .xpi, as { name: value }; {} if there is none. */
function declaredPrefs(file) {
  if (!file) return {};
  const Cc = Components.classes;
  const Ci = Components.interfaces;
  const zip = Cc["@mozilla.org/libjar/zip-reader;1"].createInstance(Ci.nsIZipReader);
  try {
    zip.open(file);
    if (!zip.hasEntry("prefs.js")) return {};
    const sis = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(
      Ci.nsIScriptableInputStream,
    );
    sis.init(zip.getInputStream("prefs.js"));
    let raw = "";
    try {
      raw = sis.readBytes(sis.available());
    } finally {
      sis.close();
    }
    let text = raw;
    try {
      text = decodeURIComponent(escape(raw)); // the bytes are UTF-8
    } catch (_e) {
      // Not UTF-8: the names are ASCII anyway.
    }
    return parsePrefsJs(text);
  } catch (e) {
    Zotero.debug(`Zotero Atlas: couldn't read prefs.js from ${file.path}: ${e}`);
    return {};
  } finally {
    try {
      zip.close();
    } catch (_e) {
      // never opened
    }
  }
}

/** Current values of these prefs and of every pref under these branches. */
function prefValues(branches, names) {
  const P = Services.prefs;
  const all = new Set(names || []);
  for (const b of branches) for (const n of P.getChildList(b)) all.add(n);
  const out = {};
  for (const n of all) {
    try {
      const t = P.getPrefType(n);
      if (t === P.PREF_BOOL) out[n] = P.getBoolPref(n);
      else if (t === P.PREF_INT) out[n] = P.getIntPref(n);
      else if (t === P.PREF_STRING) out[n] = P.getStringPref(n);
    } catch (_e) {
      // unreadable: left out
    }
  }
  return out;
}

/** A plugin's settings as they would be exported, read from its file and the current prefs. */
function pluginSettings(file, secrets) {
  const declared = declaredPrefs(file);
  return prefsToExport(declared, prefValues(prefBranches(declared), Object.keys(declared)), {
    secrets,
  });
}

/**
 * Set prefs from an import file, but only those the installed plugin owns (`declared` is its
 * prefs.js; those and others under the same branches), each only as the type it already has,
 * never Zotero's own. Returns how many were set.
 */
function applySettings(declared, prefs) {
  const own = prefsToExport(declared, prefs, { secrets: true }).prefs;
  const P = Services.prefs;
  let n = 0;
  for (const [k, v] of Object.entries(own)) {
    try {
      const t = P.getPrefType(k);
      if (typeof v === "boolean" && (t === P.PREF_INVALID || t === P.PREF_BOOL))
        P.setBoolPref(k, v);
      else if (Number.isInteger(v) && (t === P.PREF_INVALID || t === P.PREF_INT))
        P.setIntPref(k, v);
      else if (typeof v === "string" && (t === P.PREF_INVALID || t === P.PREF_STRING))
        P.setStringPref(k, v);
      else continue;
      n++;
    } catch (e) {
      Zotero.debug(`Zotero Atlas: couldn't set ${k}: ${e}`);
    }
  }
  return n;
}

async function catalogById() {
  const byId = {};
  let data = null;
  try {
    data = await fetchCatalog(false);
  } catch (_e) {
    data = catalog?.data || null;
  }
  for (const p of data?.plugins || []) if (p.id && !byId[p.id]) byId[p.id] = p;
  return byId;
}

function filePicker() {
  return ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs").FilePicker;
}

/**
 * A file picker set up on `win`, or on Zotero's main window if it can't be: Zotero 11 sets the
 * picker up on a window's browsing context and fails on a window without one. `mode` is
 * "modeSave" or "modeOpen".
 */
function pickerOn(win, title, mode) {
  const FP = filePicker();
  let error = null;
  for (const w of new Set([win, Zotero.getMainWindow()])) {
    if (!w || w.closed) continue;
    const fp = new FP();
    try {
      fp.init(w, title, fp[mode]);
      return fp;
    } catch (e) {
      error = e;
    }
  }
  throw error || new Error("No window to open the file dialog from");
}

/** Moving your plugins to another computer: a file you save and open; nothing is sent. */
const move = {
  /** The export file for what's installed now: { doc, plugins, settings, leftOut }. */
  async build({ settings: withSettings = false, secrets = false } = {}) {
    const byId = await catalogById();
    const addons = (await installed()).filter((a) => !a.removing);
    const hashes = state().hashes || {};
    const plugins = addons.map((a) => ({ ...a, sha256: installedSha256(a, hashes) }));
    saveState({ hashes });
    let settings = null;
    let leftOut = 0;
    let count = 0;
    if (withSettings) {
      settings = {};
      for (const a of addons) {
        const r = pluginSettings(a.file, secrets);
        settings[a.id] = r.prefs;
        leftOut += r.leftOut;
        count += Object.keys(r.prefs).length;
      }
    }
    const doc = exportDoc({
      atlas: version,
      zotero: Zotero.version,
      now: Date.now(),
      plugins,
      byId,
      settings,
    });
    return { doc, plugins: doc.plugins.length, settings: count, leftOut };
  },
  /** Write the export to `path`. */
  async write(path, opts) {
    const r = await move.build(opts);
    await Zotero.File.putContentsAsync(path, `${JSON.stringify(r.doc, null, 2)}\n`);
    return { ...r, path };
  },
  /** Ask where to save; null if you cancel. */
  async pickSave(win) {
    const fp = pickerOn(win, "Save the list of your plugins", "modeSave");
    fp.appendFilter("JSON", "*.json");
    fp.defaultString = exportName(Date.now());
    fp.defaultExtension = "json";
    const rv = await fp.show();
    return rv === fp.returnOK || rv === fp.returnReplace ? fp.file : null;
  },
  /** The file picker Save the list and Open a list use, set up but not shown. */
  picker: pickerOn,
  /** Ask which file to open; null if you cancel. */
  async pickOpen(win) {
    const fp = pickerOn(win, "Open a list of plugins", "modeOpen");
    fp.appendFilter("JSON", "*.json");
    const rv = await fp.show();
    return rv === fp.returnOK ? fp.file : null;
  },
  /** Read an export file and plan the import: { plan, settings, exportedAt } or { error }. */
  async read(path) {
    let text;
    try {
      text = await Zotero.File.getContentsAsync(path);
    } catch (_e) {
      return { error: "That file couldn't be read." };
    }
    const doc = readExport(text);
    if (!doc) return { error: "That file isn't a list of plugins saved by Zotero Atlas." };
    const seen = new Set();
    const plugins = doc.plugins.filter((p) => !seen.has(p.id) && seen.add(p.id));
    const byId = await catalogById();
    const installedIds = (await installed()).map((a) => a.id);
    const adv = await fetchAdvisories(false);
    const plan = planImport(plugins, { byId, installedIds, zv: Zotero.version, adv }).map((p) => ({
      ...p,
      text: planText(p),
      currentGrade: byId[p.id]?.grade ?? null,
      page: byId[p.id]?.page ?? null,
    }));
    let exportedAt = null;
    try {
      exportedAt = JSON.parse(text).exportedAt || null;
    } catch (_e) {
      // readExport already parsed it
    }
    return { plan, settings: doc.settings, exportedAt };
  },
  /**
   * Install what the plan says, one at a time through the hash-checked installer, then apply the
   * file's settings to the plugins just installed. `onEach(item, result)` reports progress.
   */
  async install(plan, settings, onEach) {
    const done = [];
    const results = [];
    for (const item of plan) {
      if (item.action !== "install" && item.action !== "newer") continue;
      const r = await installFile({
        id: item.id,
        name: item.name,
        version: item.version,
        build: item.build,
      });
      if (r.ok) done.push(item.id);
      results.push({ id: item.id, ...r });
      onEach?.(item, r);
    }
    let applied = 0;
    const apply = settingsToApply(plan, settings || {}, done);
    for (const [id, prefs] of Object.entries(apply)) {
      try {
        const addon = await addonManager().getAddonByID(id);
        if (addon) applied += applySettings(declaredPrefs(addonFile(addon)), prefs);
      } catch (e) {
        Zotero.debug(`Zotero Atlas: couldn't apply ${id}'s settings: ${e}`);
      }
    }
    refreshSoon();
    return { installed: done.length, failed: results.filter((r) => !r.ok), applied };
  },
};

const ago = (t) => Date.now() - (t || 0);

/**
 * What to tell you about one installed plugin, most serious first. Each alert: { key, level,
 * flag, text, actions }. critical: a bar above the library until dealt with, the red dot and
 * one notice. important: the red dot and one notice. info: only in Zotero Atlas and the
 * Plugins window. A plugin you turned off doesn't run, so nothing about it interrupts you: its
 * alerts are info until you turn it back on, when the dot and the notice come (the key is the
 * same, so one you'd already seen stays seen).
 */
function alertsFor(item, ctx) {
  const out = alertsOf(item, ctx);
  if (item.addon.userDisabled)
    for (const al of out)
      if (al.level !== "info") {
        al.level = "info";
        al.text += " It's turned off.";
      }
  return out;
}

function alertsOf(item, ctx) {
  const { addon: a, entry: e } = item;
  const out = [];
  const add = (level, flag, text, extra = {}, keyPart = "") =>
    out.push({ key: `${a.id}|${flag}|${a.version}|${keyPart}`, level, flag, text, ...extra });
  // Turned off, a plugin no longer runs: what's known about it stays, without interrupting.
  for (const x of advisoriesFor(ctx.advisories, a.id, a.version))
    add(
      !a.enabled ? "info" : x.severity === "critical" ? "critical" : "important",
      "advisory",
      `${x.name} ${a.version} ${x.title}. ${a.enabled ? x.text : "It's turned off; you can remove it."}`,
      { url: x.url, off: a.enabled },
      x.id,
    );
  const held = item.held;
  if (!e) {
    if (held?.reason === "pinned")
      add("info", "pinned", `You went back to ${a.version}. Its updates wait until you choose.`);
    return out;
  }
  const cmp = Services.vc.compare(a.version, e.version);
  if (e.blocked && cmp === 0)
    add(
      a.enabled ? "critical" : "info",
      "blocked",
      `${e.name} is blocked by Zotero: ${e.blocked}.${a.enabled ? "" : " It's turned off."}`,
      { url: e.page, off: a.enabled },
    );
  if (held) {
    const v = held.version;
    if (held.reason === "worse")
      add(
        "important",
        "held",
        `Update ${v} held: graded ${held.grade || gradeOfVersion(e, v) || "lower"}, lower than the ${held.before || gradeOfVersion(e, a.version) || e.grade} of the version you have.`,
        { held },
        v,
      );
    else if (held.reason === "blocked")
      add("important", "held", `Update ${v} held: Zotero's blocklist blocks it.`, { held }, v);
    else if (held.reason === "advisory") {
      const xs = advisoriesFor(ctx.advisories, a.id, v);
      add(
        "important",
        "held",
        `Update ${v} held: it's on our list of known security problems.`,
        { held, paused: xs.some(pauses), url: xs[0]?.url },
        v,
      );
    } else if (held.reason === "kept")
      add("info", "kept", `You kept ${a.version}; update ${v} isn't installed.`, { held }, v);
    else if (held.reason === "pinned")
      add(
        "info",
        "pinned",
        `You went back to ${a.version}. Its updates wait until you choose.`,
        { held },
        v,
      );
    else if (ago(held.at) > WAIT_AT_MOST)
      // Never trapped: a week without our check, and it's your call.
      add(
        "important",
        "held",
        `Update ${v} has waited a week, and we haven't checked it. You can install it anyway or keep ${a.version}.`,
        { held },
        `${v}|week`,
      );
    else
      add(
        "info",
        "waiting",
        `Update ${v} waits for our check. It installs after that if it isn't graded lower.`,
        { held },
        v,
      );
  }
  if (
    !holding() &&
    e.update &&
    e.update.grade !== "–" &&
    e.grade !== "–" &&
    RANK[e.update.grade] < RANK[e.grade] &&
    cmp >= 0
  )
    add(
      "important",
      "worse-update",
      `The update Zotero would install (${e.update.version || "a new version"}) is graded ${e.update.grade}, lower than the ${e.grade} of the version you have.`,
      {},
      e.update.version || "",
    );
  if (item.droppedFrom)
    add(
      "important",
      "grade-drop",
      `${e.name} went from ${item.droppedFrom} to ${e.grade}: ${e.because}.`,
      {},
      e.grade,
    );
  if (a.appDisabled) {
    const fix = fileFor(e, ctx.zv);
    if (fix)
      add(
        "important",
        "disabled-fix",
        cmp === 0
          ? `Zotero turned ${e.name} off: the copy you have isn't for Zotero ${ctx.zv}. Another build of ${e.version} works, and we've checked it.`
          : `Zotero turned ${e.name} off: ${a.version} isn't for Zotero ${ctx.zv}. Version ${e.version} works, and we've checked it.`,
        { install: { entry: e, build: fix } },
        e.version,
      );
    else
      add(
        "info",
        "disabled",
        `Zotero turned ${e.name} off: no version we know works with Zotero ${ctx.zv}.`,
      );
  }
  if (
    cmp < 0 &&
    !held &&
    !a.appDisabled &&
    item.behindSince &&
    ago(item.behindSince) > STUCK_AFTER
  ) {
    const build = fileFor(e, ctx.zv);
    if (build)
      add(
        "important",
        "stuck",
        `${e.name} ${e.version} is out and Zotero hasn't installed it. You have ${a.version}.`,
        { install: { entry: e, build } },
        e.version,
      );
  }
  if (item.check === "different-file")
    add(
      "info",
      "different-file",
      `Not the file we checked: this copy of ${a.version} differs from the one we analysed.`,
    );
  else if (item.check === "unchecked-version")
    add(
      "info",
      "unchecked-version",
      `We haven't checked ${a.version}. The newest version we've checked is ${e.version}.`,
    );
  const up = item.updated;
  if (up && !held) {
    const before = gradeOfVersion(e, up.from);
    const now = gradeOfVersion(e, a.version);
    const grades =
      before && now && before !== "–" && now !== "–"
        ? before === now
          ? ` Same grade, ${now}.`
          : ` Its grade went from ${before} to ${now}.`
        : "";
    add(
      "info",
      "updated",
      `Updated from ${up.from} on ${new Date(up.at).toLocaleDateString()}.${grades}`,
      { back: item.back },
      up.to,
    );
  }
  return out;
}

/**
 * Each installed plugin against the catalogue and the advisories: its entry (or none), what's
 * worth telling (alerts), and the notices not shown before. Remembers grades, versions, the
 * installed files' hashes and when a plugin fell behind.
 */
async function review(force) {
  const data = await fetchCatalog(force);
  const adv = await fetchAdvisories(force);
  const byId = new Map();
  for (const p of data.plugins) if (p.id && !byId.has(p.id)) byId.set(p.id, p);
  const addons = await installed();
  const zv = Zotero.version;
  const st = state();
  const seen = st.seen || {};
  const noticed = st.noticed || {};
  const hashes = st.hashes || {};
  const history = st.history || {};
  const behind = st.behind || {};
  const held = st.held || {};
  const pinned = st.pinned || {};
  const items = [];
  const fresh = [];
  const ctx = { advisories: adv, zv };
  const first = !st.seen; // Atlas's first look: everything installed was there before it
  for (const a of addons) {
    const e = byId.get(a.id) || null;
    const prev = seen[a.id];
    // When Atlas first saw it, for asking how it's working. Seen before Atlas kept this, or at
    // Atlas's first look, it's been in use at least that long ("early").
    const since = prev?.since || Date.now();
    const early = prev?.since ? Boolean(prev.early) : first || Boolean(prev);
    const kept = { since, ...(early ? { early } : {}) };
    // A version change since the last look: an update (or going back), kept for a month.
    if (prev?.installed && prev.installed !== a.version) {
      history[a.id] = [
        { from: prev.installed, to: a.version, at: Date.now() },
        ...(history[a.id] || []),
      ].slice(0, 3);
    }
    if (history[a.id]) history[a.id] = history[a.id].filter((h) => ago(h.at) < RECENT);
    if (history[a.id] && !history[a.id].length) delete history[a.id];
    // An update that has since installed, or one you went past, no longer waits.
    const h = held[a.id];
    if (h && h.reason !== "pinned" && Services.vc.compare(a.version, h.version) >= 0)
      delete held[a.id];
    if (pinned[a.id] && pinned[a.id] !== a.version) {
      delete pinned[a.id];
      if (held[a.id]?.reason === "pinned") delete held[a.id];
    }
    const item = { addon: a, entry: e, held: held[a.id] || null, flags: [] };
    if (pinned[a.id] && !item.held) item.held = { version: "", reason: "pinned", at: 0 };
    if (e) {
      const cmp = Services.vc.compare(a.version, e.version);
      item.same = cmp === 0;
      // Whether the installed file is one we analysed.
      const sha = installedSha256(a, hashes);
      const files = checkedFiles(e);
      const ofVersion = files.filter((f) => Services.vc.compare(f.version, a.version) === 0);
      item.check = !sha
        ? "unknown"
        : files.some((f) => f.sha256 === sha)
          ? "checked"
          : ofVersion.length
            ? "different-file"
            : cmp > 0
              ? "unchecked-version"
              : "older";
      // A drop stays on the list for a month, or until the grade is back up.
      let from = prev?.droppedFrom && ago(prev.droppedAt) < 30 * DAY ? prev : null;
      if (prev && e.grade !== "–" && prev.grade !== "–" && RANK[e.grade] < RANK[prev.grade])
        from = { droppedFrom: prev.grade, droppedAt: Date.now() };
      if (from && RANK[e.grade] >= RANK[from.droppedFrom]) from = null;
      // Only the version you have: a lower grade for a newer one is a held or worse update.
      if (from && cmp === 0) item.droppedFrom = from.droppedFrom;
      if (cmp < 0) {
        if (behind[a.id]?.version !== e.version)
          behind[a.id] = { version: e.version, since: Date.now() };
        item.behindSince = behind[a.id].since;
      } else delete behind[a.id];
      // The latest update this month, and the file to go back to: the version you had.
      const up = history[a.id]?.[0];
      if (up && Services.vc.compare(up.to, up.from) > 0) {
        item.updated = up;
        const target =
          Services.vc.compare(up.from, e.version) === 0
            ? { version: e.version, grade: e.grade, file: fileFor(e, zv) }
            : (e.previous || []).find((p) => Services.vc.compare(p.version, up.from) === 0);
        if (target?.file?.sha256 && worksWith(target.file, zv)) item.back = target;
      }
      seen[a.id] = {
        grade: e.grade,
        version: e.version,
        slug: e.slug,
        name: e.name,
        installed: a.version,
        ...kept,
        ...(from || {}),
      };
    } else {
      item.flags.push("not-listed");
      seen[a.id] = {
        grade: "–",
        version: "",
        slug: "",
        name: a.name,
        installed: a.version,
        ...kept,
      };
    }
    item.since = since;
    item.early = early;
    item.alerts = a.removing ? [] : alertsFor(item, ctx); // going: nothing more to say
    for (const al of item.alerts) item.flags.push(al.flag);
    for (const al of item.alerts) {
      if (al.level === "info" || noticed[al.key]) continue;
      noticed[al.key] = Date.now();
      fresh.push({ level: al.level, flag: al.flag, text: al.text });
    }
    items.push(item);
  }
  // A plugin gone since the last look is remembered for a month, so it can still be rated: the
  // people who remove a plugin at once are the ones who most need to say why.
  const removed = st.removed || {};
  for (const id of Object.keys(seen)) {
    if (addons.some((a) => a.id === id)) continue;
    const s = seen[id];
    if (s.slug)
      removed[id] = {
        slug: s.slug,
        name: s.name,
        version: s.installed || s.version,
        at: Date.now(),
      };
    for (const m of [seen, hashes, history, behind, held, pinned]) delete m[id];
  }
  for (const [id, r] of Object.entries(removed))
    if (addons.some((a) => a.id === id) || ago(r.at) > REMOVED_FOR) delete removed[id];
  for (const m of [noticed, st.acked || {}, st.dismissed || {}])
    for (const [key, at] of Object.entries(m)) if (ago(at) > 90 * DAY) delete m[key];
  // Asking how a plugin is working: two weeks after Atlas first saw it turned on, never one you
  // rated from this Zotero or were asked about before, a few at a time, at most once a month.
  const asked = st.asked || {};
  let askRound = st.askRound || null;
  if (!askRound || ago(askRound.at) >= ASK_EVERY) {
    const rated = ratedSlugs(st);
    const ready = items
      .filter(
        (i) =>
          i.entry &&
          i.addon.enabled &&
          !rated.has(i.entry.slug) &&
          !asked[i.entry.slug] &&
          ago(i.since) >= ASK_AFTER,
      )
      .sort((x, y) => x.since - y.since)
      .slice(0, ASK_AT_MOST);
    if (ready.length) {
      askRound = { at: Date.now(), slugs: ready.map((i) => i.entry.slug) };
      for (const i of ready) asked[i.entry.slug] = { at: askRound.at, how: "asked" };
    }
  }
  saveState({ seen, noticed, removed, hashes, history, behind, held, pinned, asked, askRound });
  last = {
    items,
    fresh,
    zotero: zv,
    catalog: data,
    fetchedAt: catalog.fetchedAt,
    advisoriesAt: advisories?.fetchedAt || 0,
  };
  changed();
  return last;
}

/** Alerts that want you: critical or important. */
function attention(rv) {
  return (rv?.items || []).flatMap((i) =>
    i.alerts.filter((a) => a.level !== "info").map((a) => ({ ...a, item: i })),
  );
}

/** Whether anything needs you that you haven't seen in "Your plugins" yet. */
function unseen(rv) {
  const acked = state().acked || {};
  return attention(rv).filter((a) => !acked[a.key]);
}

/** Slugs rated from this Zotero, any version. */
function ratedSlugs(st) {
  return new Set(Object.keys(st.rated || {}).map((k) => k.slice(0, k.lastIndexOf("|"))));
}

/**
 * The plugins Atlas is asking about now: this round's, still installed and turned on, not rated
 * and not put off. Read fresh each time, so a rating or "Not now" shows at once.
 */
function asking(rv) {
  const st = state();
  const round = st.askRound;
  if (!rv || !round || ago(round.at) >= ASK_EVERY) return [];
  const rated = ratedSlugs(st);
  const asked = st.asked || {};
  return round.slugs
    .map((slug) => rv.items.find((i) => i.entry?.slug === slug))
    .filter(
      (i) => i?.addon.enabled && !rated.has(i.entry.slug) && asked[i.entry.slug]?.how !== "later",
    );
}

/** Whether the blue dot is up: a round you haven't seen in "Your plugins" yet. */
function askUnseen(rv) {
  return !state().askRound?.seenAt && asking(rv).length > 0;
}

/** "Not now": the card goes, and Atlas doesn't ask about this plugin again. */
function later(slug) {
  const asked = state().asked || {};
  asked[slug] = { at: Date.now(), how: "later" };
  saveState({ asked });
  changed();
}

/** Opening "Your plugins" clears the dots until something new comes up. */
function ack() {
  const st = state();
  const acked = st.acked || {};
  const fresh = attention(last).filter((a) => !acked[a.key]);
  const ask = askUnseen(last);
  if (!fresh.length && !ask) return;
  for (const a of fresh) acked[a.key] = Date.now();
  saveState({ acked, ...(ask ? { askRound: { ...st.askRound, seenAt: Date.now() } } : {}) });
  changed();
}

function dismiss(key) {
  const dismissed = state().dismissed || {};
  dismissed[key] = Date.now();
  saveState({ dismissed });
  changed();
}

function notify(fresh) {
  if (!fresh.length) return;
  const win = new Zotero.ProgressWindow({ closeOnClick: true });
  win.changeHeadline("Zotero Atlas");
  const order = (n) => (n.level === "critical" ? 0 : 1);
  const shown = [...fresh].sort((a, b) => order(a) - order(b)).slice(0, 2);
  for (const n of shown) win.addDescription(n.text);
  const rest = fresh.length - shown.length;
  if (rest > 0)
    win.addDescription(
      `${rest} more thing${rest === 1 ? "" : "s"} to look at: click the Zotero Atlas button by the sync button.`,
    );
  win.show();
  win.startCloseTimer(12000);
}

async function check() {
  clearTimeout(timer);
  timer = null;
  try {
    const { fresh } = await review(false);
    notify(fresh);
    await releaseHeld();
    await maybeSend(await installed());
  } catch (e) {
    Zotero.debug(`Zotero Atlas: check failed: ${e}`);
  }
  if (started) {
    timer = setTimeout(check, DAY);
    clearTimeout(advTimer);
    advTimer = setTimeout(checkAdvisories, ADVISORIES_EVERY);
  }
}

// Between the daily checks: only the advisories, which are for anything urgent.
async function checkAdvisories() {
  advTimer = null;
  try {
    await fetchAdvisories(true);
    const { fresh } = await review(false);
    notify(fresh);
  } catch (e) {
    Zotero.debug(`Zotero Atlas: advisories check failed: ${e}`);
  }
  if (started) advTimer = setTimeout(checkAdvisories, ADVISORIES_EVERY);
}

/** After changes in Zotero's add-ons: review again with what's already fetched. */
function refreshSoon() {
  if (!started) return;
  activity?.refresh(); // a plugin's files moved, came or went
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    review(false).catch((e) => Zotero.debug(`Zotero Atlas: review failed: ${e}`));
  }, 1500);
}

const addonListener = {
  onEnabled: refreshSoon,
  onDisabled: refreshSoon,
  onInstalled: refreshSoon,
  onUninstalling: refreshSoon, // removed with Undo, here or in Tools → Plugins
  onOperationCancelled: refreshSoon, // and Undo
  onUninstalled: refreshSoon,
};

// ---------------------------------------------------------------------------------------------
// What plugins change (activity.js): each change a plugin makes, named; big ones alerted.

function loadActivity() {
  if (typeof IOUtils === "undefined" || !Services.scriptloader || !Zotero.DataObject) return null;
  try {
    Services.scriptloader.loadSubScript(`${rootURI}activity.js`, SCOPE);
    const a = SCOPE.makeActivity({
      Zotero,
      IOUtils,
      PathUtils,
      atlasId: ID,
      addons: () => addonManager().getAllAddons(),
      resolve: fileUrl,
      setTimeout,
      clearTimeout,
    });
    a.onAlert((s) => onActivityAlert(s).catch((e) => Zotero.logError(e)));
    return a;
  } catch (e) {
    Zotero.debug(`Zotero Atlas: what plugins change can't be noted: ${e}`);
    return null;
  }
}

const activityOn = () => Boolean(activity) && pref(PREF.activity) !== "off";

/** A chrome:// or resource:// URL as the file it comes from (jar:file:… or file:…). */
let chromeReg = null;
let resProto = null;
function fileUrl(u) {
  try {
    const Ci = Components.interfaces;
    if (u.startsWith("chrome://")) {
      chromeReg ??= Components.classes["@mozilla.org/chrome/chrome-registry;1"].getService(
        Ci.nsIChromeRegistry,
      );
      return chromeReg.convertChromeURL(Services.io.newURI(u)).spec;
    }
    if (u.startsWith("resource://")) {
      resProto ??= Services.io
        .getProtocolHandler("resource")
        .QueryInterface(Ci.nsIResProtocolHandler);
      return resProto.resolveURI(Services.io.newURI(u));
    }
  } catch (_e) {
    // not a registered URL
  }
  return u;
}

function saveActivity(patch) {
  return saveState({ activity: { ...(state().activity || {}), ...patch } });
}

/**
 * A plugin deleted something for good, or changed many items at once: a bar in Zotero's window
 * until you answer it. Unless you said that's fine for this plugin and this kind of change.
 */
async function onActivityAlert(s) {
  const st = state().activity || {};
  if (st.quiet?.[s.plugin]?.[s.kind]) return;
  const alerts = st.alerts || [];
  const before = alerts.find((a) => a.plugin === s.plugin);
  let sum = s;
  if (before && before.from < s.from && activity) {
    // Still unanswered: one alert, from its first change on.
    const recs = (await activity.since(before.from)).filter((r) => r.plugin === s.plugin);
    sum = activity.summarize(recs)[0] || s;
    sum.kind = before.kind === "delete" || s.kind === "delete" ? "delete" : "bulk";
  }
  const keep = {
    plugin: sum.plugin,
    name: sum.name,
    kind: sum.kind,
    text: sum.text,
    from: sum.from,
    to: sum.to,
    items: sum.items,
    deleted: sum.deleted,
    files: sum.files,
    rescued: sum.rescued,
  };
  saveActivity({ alerts: [keep, ...alerts.filter((a) => a.plugin !== s.plugin)].slice(0, 5) });
  changed();
}

/** The bar for a plugin's big change: what it did, see it, or say it's fine. */
function paintActivityBar(doc, banner, a) {
  const bar = banner.firstChild;
  bar.textContent = "";
  // Deleted for good: red. Many changes: a warning.
  if (a.kind === "delete") bar.removeAttribute("tone");
  else bar.setAttribute("tone", "warn");
  const msg = el(doc, "div", { class: "message" }, XHTML);
  const n = (k, one, many) => `${k.toLocaleString()} ${k === 1 ? one : many}`;
  if (a.kind === "delete" && a.deleted) {
    // The deletion first: it's what can't be undone from Zotero's trash.
    const what =
      a.files === a.deleted ? n(a.deleted, "file", "files") : n(a.deleted, "item", "items");
    const bits = [`${a.name} deleted ${what} for good (${when(a.from)}), not to Zotero's trash.`];
    if (a.files && a.rescued === a.files)
      bits.push(
        a.files === 1
          ? "Zotero Atlas kept a copy of the file."
          : `Zotero Atlas kept a copy of all ${a.files} files.`,
      );
    const others = (a.items || 0) - a.deleted;
    if (others > 0) bits.push(`It changed ${n(others, "other item", "other items")} too.`);
    msg.textContent = bits.join(" ");
  } else msg.textContent = `${a.name} ${a.text} (${when(a.from)}).`;
  bar.appendChild(msg);
  const link = (label, fn) => {
    const l = el(doc, "a", { class: "link", href: "#" }, XHTML);
    l.textContent = label;
    l.addEventListener("click", (ev) => {
      ev.preventDefault();
      Promise.resolve(fn()).catch((e) => Zotero.logError(e));
    });
    bar.appendChild(l);
  };
  link("See what changed", () => Atlas.activity.show(a.plugin, a.from));
  link("That's fine", () => Atlas.activity.fine(a.plugin));
  bar.appendChild(el(doc, "div", { class: "spacer" }, XHTML));
  banner.removeAttribute("collapsed");
}

// ---------------------------------------------------------------------------------------------
// Restore points (backup.js): before every plugin install and update, once a day, and on demand.
// Restoring one puts the library, its files, the plugins and their settings back as they were.

const BACKUP_DELAY = 60 * 1000; // after startup, before the daily restore point: let Zotero settle
const POINT_FRESH = 2 * MINUTE; // a restore point this recent covers the next install too
const SHOW_AFTER = 3000; // a job running longer gets a popup with a bar; a shorter one doesn't

function loadBackups() {
  if (typeof IOUtils === "undefined" || !Services.scriptloader) return null;
  try {
    Services.scriptloader.loadSubScript(`${rootURI}backup.js`, SCOPE);
    return SCOPE.makeBackups({
      Zotero,
      Services,
      IOUtils,
      PathUtils,
      atlasId: ID,
      addonManager,
      addonFile,
      declaredPrefs,
      prefBranches,
      prefValues,
      isSecretPref,
      setTimeout,
      version: () => version,
      allowInstall: (id, v) => {
        allowOnce.add(`${id}@${v}`);
        pointed.add(`${id}@${v}`);
      },
    });
  } catch (e) {
    Zotero.debug(`Zotero Atlas: restore points unavailable: ${e}`);
    return null;
  }
}

const backupsOn = () => Boolean(backups) && pref(PREF.backups) !== "off";

async function startBackups() {
  if (!backups) return;
  backups.watch(showJob);
  backups
    .points()
    .then((l) => {
      lastPointAt = Math.max(lastPointAt, l[0]?.made || 0);
    })
    .catch(() => {});
  try {
    const r = await backups.resume({ ask: askAboutFile, onSync: onRestoreSync });
    if (r?.done || r?.failed) await restored(r);
  } catch (e) {
    Zotero.logError(e);
    await restored({ failed: true, error: String(e?.message || e) });
  }
  if (started) backupTimer = setTimeout(dailyPoint, BACKUP_DELAY);
}

function saveBackup(patch) {
  return saveState({ backup: { ...(state().backup || {}), ...patch } });
}

/** The first full backup, then one restore point a day. */
async function dailyPoint() {
  backupTimer = null;
  if (!started) return;
  if (backupsOn() && !backups.busy()) {
    await backups.gather().catch((e) => Zotero.debug(`Zotero Atlas: points not moved: ${e}`));
    const list = await backups.points().catch(() => []);
    const last = state().backup || {};
    // After a failure, wait before trying again: a day when space ran out, six hours otherwise.
    const wait = last.ok === false ? (last.code === "space" ? DAY : 6 * HOUR) : 0;
    const due = !list.length || Date.now() - list[0].made > DAY;
    if (due && Date.now() - (last.failedAt || 0) > wait) {
      await backups
        .makePoint({ kind: list.length ? "daily" : "first" })
        .then(pointMade, pointFailed);
    }
  }
  if (started) backupTimer = setTimeout(dailyPoint, HOUR);
}

/**
 * A restore point right before a plugin is installed or updated, unless one was just made. Waits
 * for a job already running (the first full backup), then looks again. Never during a restore:
 * a restore puts plugins back itself.
 */
async function pointBefore(kind, plugin) {
  if (!backupsOn() || backups.busy()?.kind === "restore") return null;
  await backups.idle();
  const list = await backups.points().catch(() => []);
  if (list[0] && Date.now() - list[0].made < POINT_FRESH) {
    lastPointAt = Math.max(lastPointAt, list[0].made);
    return list[0];
  }
  return backups.makePoint({ kind, plugin }).then(pointMade, pointFailed);
}

/** A popup about backups at most once a day for the same thing. */
function popupOnce(key, headline, text) {
  const shown = state().backup?.shown || {};
  if (Date.now() - (shown[key] || 0) < DAY) return;
  saveBackup({ shown: { ...shown, [key]: Date.now() } });
  popup(headline, text);
}

function pointMade(r) {
  lastPointAt = Math.max(lastPointAt, r.made || 0);
  saveBackup({ ok: true, at: r.made, fellBack: Boolean(r.fellBack), code: null, failedAt: 0 });
  if (r.fellBack) {
    popupOnce(
      "fellBack",
      "Saved on this computer for now",
      "Your backup folder isn't available, so this restore point is on this computer. Zotero Atlas moves it there when the folder is back.",
    );
  }
  changed();
  return r;
}

function pointFailed(e) {
  const info = e?.atlas || { code: "error", message: String(e?.message || e) };
  saveBackup({
    ok: false,
    failedAt: Date.now(),
    code: info.code,
    need: info.need,
    free: info.free,
  });
  if (info.code === "space") {
    const gb = (n) => `${(n / 1e9).toFixed(1)} GB`;
    popupOnce(
      "space",
      "Your PDFs aren't backed up yet",
      `A backup needs ${gb(info.need)} and there's ${gb(info.free)} free. Open Zotero Atlas › Backups to choose another folder.`,
    );
  }
  Zotero.debug(`Zotero Atlas: no restore point: ${info.message || info.code}`);
  changed();
  return null;
}

let jobWin = null;
let jobItem = null;
let jobTimer = null;

/** A popup with a bar for any job that runs longer than a moment; quick ones show nothing. */
function showJob(job) {
  if (!job) {
    clearTimeout(jobTimer);
    jobTimer = null;
    if (jobWin) {
      try {
        jobItem?.setProgress(100);
        jobWin.startCloseTimer(4000);
      } catch (_e) {
        // closed already
      }
    }
    jobWin = jobItem = null;
    return;
  }
  const age = Date.now() - job.startedAt;
  if (!jobWin && age < SHOW_AFTER) {
    if (!jobTimer) {
      jobTimer = setTimeout(
        () => {
          jobTimer = null;
          const now = backups?.busy();
          if (now) showJob(now);
        },
        SHOW_AFTER - age + 50,
      );
    }
    return;
  }
  try {
    if (!jobWin) {
      jobWin = new Zotero.ProgressWindow({ closeOnClick: false });
      jobWin.changeHeadline("Zotero Atlas");
      jobItem = new jobWin.ItemProgress(null, job.text);
      jobWin.show();
    }
    const gb = (n) => `${(n / 1e9).toFixed(1)} GB`;
    const pct = job.bytesTotal
      ? Math.round((100 * (job.bytes || 0)) / job.bytesTotal)
      : job.total
        ? Math.round((100 * (job.done || 0)) / job.total)
        : 0;
    const detail = job.bytesTotal > 50e6 ? ` · ${gb(job.bytes || 0)} of ${gb(job.bytesTotal)}` : "";
    jobItem.setText(`${job.text}${job.phase ? `: ${job.phase}` : ""}${detail}`);
    jobItem.setProgress(pct);
  } catch (e) {
    Zotero.debug(`Zotero Atlas: couldn't show progress: ${e}`);
  }
}

/** A popup that stays a while (closing on click), for news about backups. */
function popup(headline, text) {
  try {
    const w = new Zotero.ProgressWindow();
    w.changeHeadline(headline);
    w.addDescription(text);
    w.show();
    w.startCloseTimer(15000);
  } catch (e) {
    Zotero.debug(`Zotero Atlas: ${headline}: ${text} (${e})`);
  }
}

/** A file that can't be put back (open in another program, on Windows): try again or skip. */
async function askAboutFile({ file }) {
  const ps = Services.prompt;
  const flags =
    ps.BUTTON_POS_0 * ps.BUTTON_TITLE_IS_STRING + ps.BUTTON_POS_1 * ps.BUTTON_TITLE_IS_STRING;
  const name = file.split(/[\\/]/).pop();
  const i = ps.confirmEx(
    Zotero.getMainWindow(),
    "Zotero Atlas",
    `Can't put back "${name}". It may be open in another program. Close it there, then click Try again.`,
    flags,
    "Try again",
    "Skip this file",
    null,
    null,
    {},
  );
  return i === 0 ? "retry" : "skip";
}

let restoreNote = null; // what the bar after a restore says, until closed

function onRestoreSync(p) {
  restoreNote = { ...(restoreNote || {}), syncing: p.phase !== "done" };
  changed();
}

/** After a restart that finished (or gave up on) a restore: what the bar in the main window says. */
async function restored(r) {
  const off = [];
  for (const id of r.stayedOff || []) {
    const a = await addonManager()
      .getAddonByID(id)
      .catch(() => null);
    if (a) off.push({ id, name: a.name || id });
  }
  restoreNote = { ...r, stayedOff: off, syncing: false };
  if (r.done) {
    saveBackup({ restoredAt: Date.now(), restoredTo: r.made });
    // Alerts about changes the restore undid go with them.
    const alerts = state().activity?.alerts || [];
    const left = alerts.filter((a) => a.from < r.made);
    if (left.length !== alerts.length) saveActivity({ alerts: left });
  }
  changed();
}

/**
 * What a restore to this point will do, for the window to ask first: plugins installed since
 * (they're turned off), plugins at another version then (they go back), whether the online
 * library is replaced.
 */
async function restorePlan(path, { newComputer, culprit } = {}) {
  const list = newComputer
    ? (
        await backups.computersIn(PathUtils.parent(PathUtils.parent(PathUtils.parent(path))))
      ).flatMap((c) => c.points)
    : await backups.points();
  const p = list.find((x) => x.path === path);
  if (!p) return null;
  const then = new Map((p.plugins || []).map((x) => [x.id, x]));
  const now = (await installed()).filter((a) => a.id !== ID);
  const newer = now.filter((a) => !then.has(a.id) && a.enabled).map((a) => a.name || a.id);
  const versions = now
    .filter((a) => then.has(a.id) && then.get(a.id).version !== a.version)
    .map((a) => ({ name: a.name || a.id, from: a.version, to: then.get(a.id).version }));
  const back = [...then.values()]
    .filter((x) => !now.some((a) => a.id === x.id))
    .map((x) => x.name || x.id);
  // The plugin whose changes are being undone: kept off after the restart (unless it's off
  // anyway, or installed since and so turned off with the rest).
  const c = culprit && now.find((a) => a.id === culprit && a.enabled && then.has(a.id));
  let sync = false;
  try {
    sync = Boolean(await Zotero.Sync.Data.Local.getAPIKey()) && !newComputer;
  } catch (_e) {
    sync = false;
  }
  return {
    made: p.made,
    reason: p.reason,
    zotero: p.zotero,
    newer,
    versions,
    back,
    culprit: c ? c.name || c.id : null,
    sync,
    tooNew: Services.vc.compare(Zotero.version, p.zotero) < 0,
    counts: p.counts,
  };
}

// ---------------------------------------------------------------------------------------------
// Holding updates: Zotero downloads an update, asks its install listeners, and installs it only
// if none says no. Atlas says no until the directory has checked the file.

const installListener = {
  onDownloadEnded(inst) {
    let held;
    try {
      held = onUpdateDownloaded(inst);
    } catch (e) {
      Zotero.debug(`Zotero Atlas: couldn't judge an update: ${e}`);
    }
    if (held === false) return false;
    return pointFirst(inst, true);
  },
  onInstallStarted(inst) {
    return pointFirst(inst, false);
  },
  onInstallEnded() {
    refreshSoon();
  },
};

// Installs and updates with a restore point made for them ("id@version"), or that need none (a
// restore putting a plugin back): let through once.
const pointed = new Set();
let lastPointAt = 0;

/**
 * Before any plugin is installed or updated, from anywhere (Atlas, Zotero's update check, a file
 * dropped on Plugins): a restore point. A download is paused while it's made, then goes on; a
 * file install can't be paused, so it's stopped and started again from the same file. Says
 * nothing (returns undefined) when a point was made in the last two minutes.
 */
function pointFirst(inst, downloaded) {
  try {
    const id = inst.existingAddon?.id || inst.addon?.id;
    const v = inst.version || inst.addon?.version || "";
    if (!id || id === ID || !backupsOn()) return undefined;
    const key = `${id}@${v}`;
    if (pointed.delete(key)) return undefined;
    if (backups.busy()?.kind === "restore") return undefined;
    if (Date.now() - lastPointAt < POINT_FRESH) {
      if (downloaded) pointed.add(key); // onInstallStarted comes next: no second look
      return undefined;
    }
    const plugin = {
      id,
      name: inst.name || inst.addon?.name || inst.existingAddon?.name || id,
      version: v,
      from: inst.existingAddon?.version || null,
    };
    const kind = inst.existingAddon ? "update" : "install";
    if (downloaded) {
      pointBefore(kind, plugin).finally(() => {
        pointed.add(key);
        inst.install();
      });
      return false;
    }
    // Not downloaded: only a file on this computer can be started again.
    const file = inst.file;
    if (inst.sourceURI?.scheme !== "file" || !file?.exists?.()) return undefined;
    pointBefore(kind, plugin).finally(async () => {
      pointed.add(key);
      try {
        const again = await addonManager().getInstallForFile(file);
        again?.install();
      } catch (e) {
        pointed.delete(key);
        Zotero.logError(e);
      }
    });
    return false;
  } catch (e) {
    Zotero.debug(`Zotero Atlas: no restore point before an install: ${e}`);
    return undefined;
  }
}

function onUpdateDownloaded(inst) {
  const existing = inst.existingAddon;
  const id = existing?.id || inst.addon?.id;
  const v = inst.version || inst.addon?.version;
  if (!existing || !id || id === ID || !v) return undefined; // a new install, or Atlas itself
  if (allowOnce.delete(`${id}@${v}`)) return undefined; // one Atlas started, or you allowed
  const st = state();
  const pinned = Boolean(st.pinned?.[id]);
  if (!pinned && !holding()) return undefined;
  const byId = catalog?.data?.plugins?.find((p) => p.id === id) || null;
  if (!catalog && !pinned) return undefined; // nothing to judge by yet: Zotero goes ahead
  let sha256 = null;
  try {
    sha256 = inst.file ? fileSha256(inst.file) : null;
  } catch (_e) {
    sha256 = null;
  }
  const d = holdDecision({
    entry: byId,
    id,
    v,
    from: existing.version,
    sha256,
    adv: advisories?.data?.advisories,
    pinned,
  });
  if (!d.hold) return undefined;
  const held = st.held || {};
  const was = held[id];
  held[id] = {
    version: v,
    from: existing.version,
    reason: was?.reason === "kept" && was.version === v ? "kept" : d.reason,
    grade: d.grade,
    before: d.before,
    at: was?.version === v ? was.at : Date.now(),
    name: existing.name || id,
  };
  saveState({ held });
  paused.set(id, inst);
  Zotero.debug(`Zotero Atlas: held ${id} ${v} (${d.reason})`);
  refreshSoon();
  return false;
}

/** Let a held update install: the paused download if it's still here, or ask Zotero for it again. */
async function letUpdate(id, v) {
  allowOnce.add(`${id}@${v}`);
  const inst = paused.get(id);
  paused.delete(id);
  const AM = addonManager();
  // The restore point first: a paused download, started again, isn't shown to listeners again.
  const had = await AM.getAddonByID(id).catch(() => null);
  if (backupsOn()) {
    await pointBefore("update", { id, name: had?.name || id, version: v, from: had?.version });
    pointed.add(`${id}@${v}`);
  }
  if (inst && inst.state === AM.STATE_DOWNLOADED && inst.version === v) {
    allowOnce.delete(`${id}@${v}`); // it won't ask the listeners again
    inst.install();
    return true;
  }
  const addon = await AM.getAddonByID(id);
  if (!addon) return false;
  return new Promise((resolve) => {
    addon.findUpdates(
      {
        onUpdateAvailable: (_a, install) => {
          install.install();
          resolve(true);
        },
        onNoUpdateAvailable: () => resolve(false),
        onUpdateFinished: () => resolve(false),
      },
      AM.UPDATE_WHEN_USER_REQUESTED,
    );
  });
}

/** Updates waiting only for our check, now checked and not graded lower: let them through. */
async function releaseHeld() {
  const st = state();
  const held = st.held || {};
  const byId = new Map((catalog?.data?.plugins || []).map((p) => [p.id, p]));
  for (const [id, h] of Object.entries(held)) {
    if (h.reason !== "unchecked") continue;
    if (!holding()) {
      delete held[id];
      await letUpdate(id, h.version).catch(() => false);
      continue;
    }
    const e = byId.get(id);
    if (!e) {
      delete held[id];
      await letUpdate(id, h.version).catch(() => false);
      continue;
    }
    const knows = checkedFiles(e).find((f) => Services.vc.compare(f.version, h.version) === 0);
    if (!knows || knows.grade === "–") continue;
    const before = gradeOfVersion(e, h.from);
    if (before && before !== "–" && RANK[knows.grade] < RANK[before]) {
      held[id] = { ...h, reason: "worse", grade: knows.grade, before };
      continue;
    }
    delete held[id];
    await letUpdate(id, h.version).catch(() => false);
  }
  saveState({ held });
}

/** "Update anyway", "Keep mine", "Go back", "Update" after going back, turn off or on, remove. */
const decide = {
  async update(id) {
    const held = state().held || {};
    const h = held[id];
    if (!h) return false;
    // A version whose file is itself the problem stays held: there's nothing safe to let through.
    if (advisoriesFor(advisories?.data?.advisories, id, h.version).some(pauses)) return false;
    delete held[id];
    const pinned = state().pinned || {};
    delete pinned[id];
    saveState({ held, pinned });
    const ok = await letUpdate(id, h.version);
    refreshSoon();
    return ok;
  },
  keep(id) {
    const held = state().held || {};
    if (!held[id]) return;
    held[id] = { ...held[id], reason: "kept" };
    saveState({ held });
    review(false).catch(() => {});
  },
  async unpin(id) {
    const pinned = state().pinned || {};
    const held = state().held || {};
    const h = held[id];
    delete pinned[id];
    delete held[id];
    saveState({ pinned, held });
    if (h?.version) await letUpdate(id, h.version);
    else {
      const addon = await addonManager().getAddonByID(id);
      addon?.findUpdates(
        { onUpdateAvailable: (_a, install) => install.install() },
        addonManager().UPDATE_WHEN_USER_REQUESTED,
      );
    }
    refreshSoon();
  },
  /** Install the version you had, the file we analysed, and hold its updates until you choose. */
  async back(item, window) {
    const t = item.back;
    if (!t?.file?.sha256) return { ok: false, message: "We don't have that version's file." };
    const entry = item.entry;
    const r = await installFile(
      { id: entry.id, name: entry.name, version: t.version, build: t.file },
      window,
    );
    if (r.ok) {
      const pinned = state().pinned || {};
      pinned[entry.id] = t.version;
      saveState({ pinned });
      refreshSoon();
    }
    return r;
  },
  async off(id) {
    const addon = await addonManager().getAddonByID(id);
    if (!addon) return false;
    await addon.disable();
    refreshSoon();
    return true;
  },
  async on(id) {
    const addon = await addonManager().getAddonByID(id);
    if (!addon) return false;
    await addon.enable();
    refreshSoon();
    return true;
  },
  /**
   * Remove a plugin, with Undo: like Zotero's Plugins window, Zotero stops it now (running its
   * uninstall) and deletes it when finishRemove() runs, which the Atlas window does as it closes,
   * or at the next start if Zotero quits first.
   */
  async remove(id) {
    if (!id || id === ID) return { ok: false, message: "Zotero Atlas doesn't remove itself." };
    const AM = addonManager();
    try {
      const addon = await AM.getAddonByID(id);
      if (!addon) return { ok: false, message: "It isn't installed any more." };
      if (!(addon.pendingOperations & AM.PENDING_UNINSTALL)) await addon.uninstall(true);
    } catch (e) {
      Zotero.debug(`Zotero Atlas: couldn't remove ${id}: ${e}`);
      return { ok: false, message: "Zotero couldn't remove it. Try Tools → Plugins." };
    }
    removing.add(id);
    refreshSoon();
    return { ok: true };
  },
  async undoRemove(id) {
    removing.delete(id);
    const AM = addonManager();
    const addon = await AM.getAddonByID(id);
    if (!addon || !(addon.pendingOperations & AM.PENDING_UNINSTALL)) return false;
    await addon.cancelUninstall();
    refreshSoon();
    return true;
  },
  /** Delete what was removed here: one plugin, or all of them. */
  async finishRemove(id) {
    const AM = addonManager();
    for (const x of id ? [id] : [...removing]) {
      removing.delete(x);
      try {
        const addon = await AM.getAddonByID(x);
        if (addon && (addon.pendingOperations & AM.PENDING_UNINSTALL) !== 0)
          await addon.uninstall();
      } catch (e) {
        Zotero.debug(`Zotero Atlas: couldn't finish removing ${x}: ${e}`);
      }
    }
    refreshSoon();
  },
};

// ---------------------------------------------------------------------------------------------
// Installing: Zotero's own installer, which refuses a file that doesn't match the hash

/** Why Atlas won't install this file, or null when it will. */
function cantInstall(entry, build) {
  const stop = entryAdvisories(entry).find(pauses);
  if (stop)
    return `${entry.name} ${entry.version} ${stop.title}, so Zotero Atlas won't install it. ${stop.text}`;
  if (!build) return `No listed version of ${entry.name} works with Zotero ${Zotero.version}.`;
  if (!build.sha256)
    return `We haven't analysed ${build.name}, so Zotero Atlas won't install it. You can install it from its GitHub page.`;
  return null;
}

/**
 * Install a listed plugin after the Atlas window's own install sheet, which shows the grade, what
 * it needs and the checked file, and asked you. The same hash-checked installer as installPlugin.
 */
async function installChecked(entry, build) {
  const no = cantInstall(entry, build);
  if (no) return { ok: false, message: no };
  return installFile({ id: entry.id, name: entry.name, version: entry.version, build });
}

/** A picture from the directory's repository ("icons/<slug>.png", "shots/<slug>.jpg"), or null. */
function assetURL(path) {
  return typeof path === "string" && ASSET_PATH.test(path) ? ASSETS + path : null;
}

async function installPlugin(entry, build, window) {
  const no = cantInstall(entry, build);
  if (no) return { ok: false, message: no };
  const p = Services.prompt;
  const flags =
    p.BUTTON_TITLE_IS_STRING * p.BUTTON_POS_0 +
    p.BUTTON_TITLE_IS_STRING * p.BUTTON_POS_1 +
    p.BUTTON_POS_0_DEFAULT;
  const grade = entry.grade === "–" ? "not graded yet" : `grade ${entry.grade}: ${entry.because}`;
  // A known security problem comes first, and the safe answer is the default.
  const warn = entryAdvisories(entry);
  const first = warn.length
    ? `Known security problem: ${entry.name} ${entry.version} ${warn[0].title}. ${warn[0].text}\n\n`
    : "";
  const choice = p.confirmEx(
    window || null,
    `Install ${entry.name}?`,
    `${first}${entry.name} ${entry.version}, ${grade}.\n\nZotero downloads ${build.name} from GitHub and installs it only if it matches the file we analysed (SHA-256 ${build.sha256.slice(0, 12)}…).`,
    warn.length
      ? p.BUTTON_TITLE_IS_STRING * p.BUTTON_POS_0 +
          p.BUTTON_TITLE_IS_STRING * p.BUTTON_POS_1 +
          p.BUTTON_POS_1_DEFAULT
      : flags,
    "Install",
    "Cancel",
    null,
    null,
    {},
  );
  if (choice !== 0) return { ok: false, cancelled: true, message: "" };
  return installFile({ id: entry.id, name: entry.name, version: entry.version, build }, window);
}

/** Hand one analysed file to Zotero's installer, which checks the hash. */
async function installFile({ id, name, version: v, build }) {
  const stop = id && advisoriesFor(advisories?.data?.advisories, id, v).find(pauses);
  if (stop)
    return {
      ok: false,
      message: `${name} ${v} ${stop.title}, so Zotero Atlas won't install it. ${stop.text}`,
    };
  const AM = addonManager();
  if (id) allowOnce.add(`${id}@${v}`);
  const inst = await AM.getInstallForURL(build.url, {
    hash: `sha256:${build.sha256}`,
    name,
    version: v,
    telemetryInfo: { source: "zotero-atlas" },
  });
  const result = await new Promise((resolve) => {
    const fail = (why) => () => {
      const hash = inst.error === AM.ERROR_INCORRECT_HASH;
      resolve({
        ok: false,
        message: hash
          ? `The file on GitHub doesn't match the one we analysed, so nothing was installed. The release may have been replaced; the plugin's page says when we've checked it again.`
          : `${why} (error ${inst.error}). Nothing was installed.`,
      });
    };
    inst.addListener({
      onDownloadFailed: fail("The download failed"),
      onDownloadCancelled: fail("The download was cancelled"),
      onInstallFailed: fail("Zotero couldn't install it"),
      onInstallCancelled: fail("The install was cancelled"),
      onInstallEnded: () => resolve({ ok: true, message: `${name} ${v} is installed.` }),
    });
    inst.install();
  });
  if (id && !result.ok) allowOnce.delete(`${id}@${v}`);
  if (result.ok) {
    clearTimeout(timer);
    timer = setTimeout(check, 5000);
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Handoff: Atlas downloaded from a plugin's page on zoteroplugins.org

/**
 * From a plugin's page, zoteroplugins.org serves the Atlas file as "zotero-atlas+<slug>.xpi".
 * Zotero remembers the file an add-on was installed from (its sourceURI), so once Atlas is in, it
 * knows which plugin you came for. The name only picks a plugin the catalogue lists; the file is
 * the catalogue's, checked against its hash like every install. Copies a browser renames ("… (1)",
 * "…-1") count too.
 */
const HANDOFF_NAME = /^zotero-atlas\+([a-z0-9][a-z0-9._-]{0,99}?)(?: ?\(\d+\))?\.xpi$/i;
// Installed by themselves; anything else opens on its page, where Install shows why first.
const HANDOFF_GRADES = new Set(["A+", "A", "B"]);

/** The slugs a file's address could name, most likely first, or [] when it names none. */
function handoffSlugs(spec) {
  if (typeof spec !== "string" || !spec) return [];
  let name = spec.split(/[?#]/)[0].split("/").pop() || "";
  try {
    name = decodeURIComponent(name);
  } catch (_e) {
    return [];
  }
  const m = HANDOFF_NAME.exec(name);
  if (!m) return [];
  const slug = m[1].toLowerCase();
  // Safari names a second copy "…-1.xpi", which a slug can also end in: try both.
  const bare = slug.replace(/-\d+$/, "");
  return bare && bare !== slug ? [slug, bare] : [slug];
}

/**
 * From a plugin pack's page, zoteroplugins.org serves the Atlas file as "zotero-atlas+for-<pack>.xpi".
 * The pack it names, if it's one of the first-run screen's packs, or "".
 */
function handoffPack(spec) {
  for (const s of handoffSlugs(spec)) {
    const pack = s.startsWith("for-") ? s.slice(4) : "";
    if (START_PACKS.includes(pack)) return pack;
  }
  return "";
}

/**
 * What to do for the plugin the Atlas file was downloaded for: "install" (A+, A or B, a file
 * for this Zotero, not installed yet), "page" (anything else listed), or null (not listed).
 */
function handoffPlan(entry, { have, zv, adv }) {
  if (!entry) return null;
  if (have || entry.blocked || !HANDOFF_GRADES.has(entry.grade)) return "page";
  // A known security problem: never by itself; its page says what it is.
  if (advisoriesFor(adv, entry.id, entry.version).length) return "page";
  return cantInstall(entry, fileFor(entry, zv)) ? "page" : "install";
}

/**
 * Once Atlas is in: install the plugin its file was downloaded for, or open its page. Once per
 * file: the file's address is remembered, so a restart, or removing the plugin later, does
 * nothing. Installing Atlas from another plugin's page, over this one, hands over that plugin.
 */
async function handoff() {
  const me = await addonManager().getAddonByID(ID);
  const spec = me?.sourceURI?.spec || "";
  const slugs = handoffSlugs(spec);
  if (!slugs.length || pref(PREF.handoff) === spec) return;
  // A pack's page: the first-run screen starts on that pack and Find plugins opens on it once
  // the screen is answered; already set up, it opens right away. Nothing installs by itself.
  const pack = handoffPack(spec);
  if (pack) {
    setPref(PREF.handoff, spec);
    if (pref(PREF.updates) === "ask") handoffStart = pack;
    else openWindow("find", pack);
    return;
  }
  // Offline: try again at the next start.
  const data = await fetchCatalog(false);
  if (!started) return;
  setPref(PREF.handoff, spec);
  const plugins = data?.plugins || [];
  const entry = slugs.map((s) => plugins.find((p) => p.slug === s)).find(Boolean);
  const have = entry && (await installed()).some((a) => a.id === entry.id);
  const adv = await fetchAdvisories(false);
  const plan = handoffPlan(entry, { have, zv: Zotero.version, adv });
  if (!plan) return;
  let note = "";
  if (plan === "install") {
    const build = fileFor(entry, Zotero.version);
    const r = await installFile({ id: entry.id, name: entry.name, version: entry.version, build });
    note = r.ok ? `${entry.name} is installed.` : r.message;
  }
  // Its page, right away or once the first-run screen is answered, with the notice on the Atlas
  // window: a closing notice gives the focus to its own window, and one on the main window brings
  // Zotero back over Atlas when it closes (eight seconds in, later while the pointer is on it).
  if (pref(PREF.updates) === "ask") {
    handoffPage = entry.slug;
    handoffNote = note;
  } else noticeOn(openWindow("find", "", entry.slug), note);
}

/**
 * Zotero's notice on `win`, once that window has loaded and come to the front. Shown sooner, a
 * new Atlas window comes up over it on a Mac, and Zotero places it by where the window was before
 * it opened.
 */
function noticeOn(win, text) {
  if (!text) return;
  if (!win || win.closed) {
    toast(text);
    return;
  }
  const show = () =>
    win.setTimeout(() => {
      if (!win.closed) toast(text, win);
    }, 300);
  if (win.document?.readyState === "complete") show();
  else win.addEventListener("load", show, { once: true });
}

/** A few seconds of Zotero's own notice, at the bottom right of `win` (the main window if none). */
function toast(text, win) {
  try {
    const pw = new Zotero.ProgressWindow(
      win ? { closeOnClick: true, window: win } : { closeOnClick: true },
    );
    pw.changeHeadline("Zotero Atlas");
    pw.addDescription(text);
    pw.show();
    pw.startCloseTimer(8000);
  } catch (e) {
    Zotero.debug(`Zotero Atlas: ${text} (${e})`);
  }
}

// ---------------------------------------------------------------------------------------------
// The link zoteroplugins.org shows to open a plugin here: zotero://select/atlas/plugin/<slug>

/**
 * Zotero hands a zotero:// link to the first handler whose prefix it starts with, in the order
 * they were added. zotero://select is Zotero's own and ignores a path it doesn't know (no prompt,
 * no loop), so without Atlas the link does nothing. Atlas adds its handler and moves Zotero's
 * after it, so it sees these links first; every other zotero://select link still reaches Zotero.
 * The link only opens the plugin's page: it never installs anything.
 */
const LINK = "zotero://select/atlas/";
const LINK_PLUGIN = /^zotero:\/\/select\/atlas\/plugin\/([a-z0-9][a-z0-9._-]{0,99})\/?$/i;
let linkHandler = null; // the protocol handler Atlas added itself to

/** The plugin a link names, "" for another Atlas link, or null for a link that isn't Atlas's. */
function linkSlug(spec) {
  const url = typeof spec === "string" ? spec.split(/[?#]/)[0] : "";
  if (!url.toLowerCase().startsWith(LINK)) return null;
  const m = LINK_PLUGIN.exec(url);
  return m ? m[1].toLowerCase() : "";
}

function onLink(spec) {
  const slug = linkSlug(spec);
  if (slug === null) return;
  // A link can start Zotero: wait for its window.
  Zotero.uiReadyPromise.then(() => {
    if (started) openWindow("find", "", slug);
  });
}

function addLinkHandler() {
  try {
    const ph = Services.io.getProtocolHandler("zotero").wrappedJSObject;
    if (!ph?._extensions || ph._extensions[LINK]) return;
    const select = ph._extensions["zotero://select"];
    delete ph._extensions["zotero://select"];
    ph._extensions[LINK] = {
      noContent: true,
      doAction: (uri) => onLink(uri.spec),
      newChannel(uri) {
        onLink(uri.spec);
      },
    };
    if (select) ph._extensions["zotero://select"] = select;
    linkHandler = ph;
  } catch (e) {
    Zotero.debug(`Zotero Atlas: no link handler: ${e}`);
  }
  // A link that started Zotero came before Atlas was there to take it; Zotero keeps it here.
  try {
    const { CommandLineOptions } = ChromeUtils.importESModule(
      "chrome://zotero/content/modules/commandLineOptions.mjs",
    );
    const spec = CommandLineOptions.url?.spec;
    if (spec) onLink(spec);
  } catch (_e) {
    // Older Zotero: the link reaches the handler once it's in.
  }
}

function removeLinkHandler() {
  if (linkHandler?._extensions) delete linkHandler._extensions[LINK];
  linkHandler = null;
}

// ---------------------------------------------------------------------------------------------
// Ratings: stars and an optional review, sent only when you click Post

let rater = null;

const hex = (buf) =>
  Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * The ID this Zotero's ratings are posted under: a slow, salted hash of the key Zotero made for
 * this database (Zotero.Users.getLocalUserKey()), never the key itself, which for a library that
 * doesn't sync appears in item addresses. The same Zotero gives the same ID, so rating again
 * replaces a rating, and nothing is stored for it.
 */
async function raterId(win) {
  if (rater) return rater;
  const key = Zotero.Users.getLocalUserKey();
  const w = win || Zotero.getMainWindow();
  if (!key || !w?.crypto?.subtle || !w.TextEncoder) throw new Error("no rater key");
  const enc = new w.TextEncoder();
  const subtle = w.crypto.subtle;
  const base = await subtle.importKey("raw", enc.encode(key), "PBKDF2", false, ["deriveBits"]);
  const bits = await subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(RATER_SALT), iterations: RATER_ROUNDS },
    base,
    256,
  );
  rater = hex(bits);
  return rater;
}

/** Exactly what a rating sends. */
async function ratingPayload({ slug, addon, version: rated, stars, text }, win) {
  const body = {
    rater: await raterId(win),
    slug,
    addon,
    version: rated,
    stars,
    text: text || null,
    os: os(),
    zotero: Zotero.version,
    atlas: version,
  };
  if (pref(PREF.usage) === "yes" && pref(PREF.id)) body.install = pref(PREF.id);
  return body;
}

async function rate(r, win) {
  const stars = Number(r.stars);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5)
    return { ok: false, message: "Choose from one to five stars." };
  const text = typeof r.text === "string" ? r.text.trim().slice(0, MAX_REVIEW) : "";
  let body;
  try {
    body = await ratingPayload({ ...r, stars, text }, win);
  } catch (e) {
    Zotero.debug(`Zotero Atlas: no rating ID: ${e}`);
    return { ok: false, message: "Zotero isn't ready to rate yet. Try again in a moment." };
  }
  try {
    await Zotero.HTTP.request("POST", RATINGS_URL, {
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
      timeout: 20000,
      errorDelayMax: 0,
    });
  } catch (e) {
    const status = e?.status ?? e?.xmlhttp?.status ?? 0;
    Zotero.debug(`Zotero Atlas: rating not sent: ${e}`);
    return {
      ok: false,
      message:
        status === 429
          ? "Too many ratings from your network in the last hour. Please try again later."
          : status >= 400 && status < 500
            ? "zoteroatlas.com didn't accept this rating."
            : "Couldn't reach zoteroatlas.com. Check your connection and try again.",
    };
  }
  const rated = state().rated || {};
  rated[`${r.slug}|${r.version}`] = { stars, at: Date.now() };
  saveState({ rated });
  return { ok: true, message: "Thanks. Your rating is in." };
}

const ASK_TEXT =
  "Hold plugin updates until they're checked? (Recommended)\n\n" +
  "Zotero installs plugin updates by itself without looking at what changed. With this on, an " +
  "update we've checked that isn't graded lower installs as usual, usually within a day. " +
  "Anything else waits for you in Zotero Atlas.\n\n" +
  "You can change this any time in Zotero Atlas, under About.";

function ask(window) {
  askTimer = null;
  if (pref(PREF.updates) !== "ask") return;
  // The recommended answer to start with; closing the screen keeps it.
  const answer = { updates: "hold", start: handoffStart, done: false };
  answer.wrappedJSObject = answer;
  try {
    (window || Zotero.getMainWindow()).openDialog(
      `${CONTENT}/firstrun.xhtml`,
      "zotero-atlas-firstrun",
      "chrome,modal,centerscreen,titlebar",
      answer,
    );
  } catch (e) {
    // The screen couldn't open: the same question, the plain way.
    Zotero.debug(`Zotero Atlas: first-run screen failed: ${e}`);
    const p = Services.prompt;
    const flags =
      p.BUTTON_TITLE_IS_STRING * p.BUTTON_POS_0 +
      p.BUTTON_TITLE_IS_STRING * p.BUTTON_POS_1 +
      p.BUTTON_POS_0_DEFAULT;
    const choice = p.confirmEx(
      window || null,
      "Zotero Atlas",
      ASK_TEXT,
      flags,
      "Hold updates",
      "Leave them to Zotero",
      null,
      null,
      {},
    );
    answer.updates = choice === 1 ? "off" : "hold";
  }
  setPref(PREF.updates, answer.updates === "off" ? "off" : "hold");
  // A pack picked: Discover shows it first from now on, and Done opens it. Nothing installs.
  // Atlas downloaded from a plugin's page opens on that plugin instead, however the screen closed.
  if (START_PACKS.includes(answer.start)) setPref(PREF.start, answer.start);
  if (handoffPage) {
    const slug = handoffPage;
    const note = handoffNote;
    handoffPage = "";
    handoffNote = "";
    noticeOn(openWindow("find", "", slug), note);
  } else if (handoffStart) {
    // Atlas downloaded from a pack's page opens on the pack picked, or that pack, however the
    // screen closed.
    const pack = START_PACKS.includes(answer.start) ? answer.start : handoffStart;
    handoffStart = "";
    openWindow("find", pack);
  } else if (START_PACKS.includes(answer.start) && answer.done) openWindow("find", answer.start);
}

// ---------------------------------------------------------------------------------------------
// Usage data: only while "Share my plugin list" is ticked

function newId() {
  return Services.uuid.generateUUID().toString().replace(/[{}]/g, "");
}

function os() {
  return Zotero.isWin ? "windows" : Zotero.isMac ? "mac" : "linux";
}

/** Exactly what is sent, and nothing else. */
function payload(all, event) {
  const addons = all.filter((a) => !a.removing);
  return {
    id: pref(PREF.id),
    atlas: version,
    zotero: Zotero.version,
    os: os(),
    event,
    plugins: addons.map((a) => ({ id: a.id, version: a.version, enabled: a.enabled })),
  };
}

function pluginsHash(addons) {
  return addons
    .filter((a) => !a.removing)
    .map((a) => `${a.id}@${a.version}:${a.enabled ? 1 : 0}`)
    .join("\n");
}

async function send(event, addons) {
  if (pref(PREF.usage) !== "yes") return false;
  if (!pref(PREF.id)) setPref(PREF.id, newId());
  const body = payload(addons, event);
  try {
    // No retries by Zotero's HTTP client on a server error: the next check sends again.
    await Zotero.HTTP.request("POST", USAGE_URL, {
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
      timeout: 20000,
      errorDelayMax: 0,
    });
  } catch (e) {
    Zotero.debug(`Zotero Atlas: usage report not sent (${event}): ${e}`);
    return false;
  }
  saveState({ sentAt: Date.now(), sentHash: pluginsHash(addons) });
  return true;
}

/**
 * The start of the UTC week (Monday 00:00) that `ms` falls in. One report per calendar week, the
 * weeks the server counts in, rather than one more than 7 days after the last: a copy opened
 * every week then counts every week, however the days fall.
 */
function weekOf(ms) {
  const day = Math.floor(ms / DAY);
  return (day - ((day + 3) % 7)) * DAY; // 1 January 1970 was a Thursday
}

async function maybeSend(addons) {
  if (pref(PREF.usage) !== "yes") return false;
  const st = state();
  // "first-run" is the server's name for an install's first report (it may come soon after
  // another one), whether it follows a new install or the box being ticked again.
  if (!st.sentAt) return send("first-run", addons);
  if (pluginsHash(addons) !== st.sentHash) return send("changed", addons);
  if (weekOf(st.sentAt) < weekOf(Date.now())) return send("weekly", addons);
  return false;
}

async function forget() {
  const id = pref(PREF.id);
  setPref(PREF.id, "");
  saveState({ sentAt: 0, sentHash: "" });
  if (!id) return false;
  try {
    await Zotero.HTTP.request("DELETE", `${USAGE_URL}/${id}`, {
      timeout: 20000,
      errorDelayMax: 0,
    });
    return true;
  } catch (e) {
    Zotero.debug(`Zotero Atlas: delete request failed: ${e}`);
    return false;
  }
}

// Holding turned off (here or in the settings pane): what waited only for our check goes ahead.
function onUpdatesPref() {
  if (!started) return;
  if (!holding()) releaseHeld().then(() => refreshSoon());
  changed();
}

// The box was ticked or unticked, in About or the settings pane.
function onUsagePref() {
  const choice = pref(PREF.usage);
  const done = choice === "yes" ? installed().then((a) => send("first-run", a)) : forget();
  changed();
  // Again once it's sent or deleted, for the "last sent" line in About.
  done.catch(() => {}).then(() => started && changed());
}

// ---------------------------------------------------------------------------------------------
// The main window: Tools → Zotero Atlas, the button by the sync button, the bar for critical alerts

function el(doc, tag, attrs = {}, ns = null) {
  const e = ns ? doc.createElementNS(ns, tag) : doc.createXULElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

function addToWindow(win) {
  const doc = win.document;
  if (windows.has(win)) return;
  const popup = doc.getElementById("menu_ToolsPopup");
  if (!popup) return;
  const parts = {};
  // The window's styles for the button and the bar.
  try {
    parts.style = el(
      doc,
      "link",
      { rel: "stylesheet", href: `${CONTENT}/zotero.css?v=${version}` },
      XHTML,
    );
    doc.documentElement.appendChild(parts.style);
  } catch (_e) {
    parts.style = null;
  }
  // Tools → Zotero Atlas…, right under Plugins, with the logo.
  const item = el(doc, "menuitem", {
    id: "zotero-atlas-menu",
    label: "Zotero Atlas…",
    class: "menuitem-iconic",
    image: `${CONTENT}/icons/atlas.svg`,
  });
  item.addEventListener("command", () => openWindow("find"));
  const plugins = doc.getElementById("menu_addons");
  if (plugins?.parentNode === popup) plugins.after(item);
  else popup.appendChild(item);
  parts.menu = item;
  // The button by the sync button, in every tab.
  const sync = doc.getElementById("zotero-tb-sync-error") || doc.getElementById("zotero-tb-sync");
  if (sync?.parentNode) {
    const button = el(doc, "toolbarbutton", {
      id: "zotero-atlas-tb",
      class: "zotero-tb-button",
      tooltiptext: "Zotero Atlas",
      tabindex: "-1",
    });
    button.addEventListener("command", () => openWindow("mine"));
    sync.parentNode.insertBefore(button, sync);
    parts.button = button;
  }
  // The bar for a blocked plugin, a known security problem, a restore, a plugin's big change:
  // with Zotero's own bars (Zotero 11 keeps them in #zotero-banners, across the window), else
  // just above the library (Zotero 7-10, where Zotero's bars are too).
  const banners = doc.getElementById("zotero-banners");
  const trees = doc.getElementById("zotero-trees");
  if (banners || trees?.parentNode) {
    const box = el(doc, "vbox", {
      id: "zotero-atlas-banner-container",
      class: "banner-container",
      collapsed: "true",
      role: "status",
    });
    const bar = el(doc, "div", { id: "zotero-atlas-banner", class: "banner" }, XHTML);
    box.appendChild(bar);
    if (banners) banners.appendChild(box);
    else trees.parentNode.insertBefore(box, trees);
    parts.banner = box;
  }
  windows.set(win, parts);
  paintWindow(win);
}

function removeFromWindow(win) {
  const parts = windows.get(win);
  if (!parts) return;
  for (const k of ["menu", "button", "banner", "style"]) parts[k]?.remove();
  windows.delete(win);
}

/** The dot, the button's tooltip and the bar, from the latest review. */
function paintWindow(win) {
  const parts = windows.get(win);
  if (!parts) return;
  const doc = win.document;
  const want = unseen(last);
  const all = attention(last);
  // Red for what needs you; blue, only when nothing red is new, for plugins to rate.
  const rate = !want.length && askUnseen(last) ? asking(last) : [];
  if (parts.button) {
    if (want.length) parts.button.setAttribute("attention", "true");
    else if (rate.length) parts.button.setAttribute("attention", "rate");
    else parts.button.removeAttribute("attention");
    const things = `Zotero Atlas: ${all.length} thing${all.length === 1 ? "" : "s"} to look at`;
    parts.button.setAttribute(
      "tooltiptext",
      want.length
        ? things
        : rate.length === 1
          ? `Zotero Atlas: how is ${rate[0].entry.name} working? Rate it`
          : rate.length
            ? `Zotero Atlas: ${rate.length} plugins to rate`
            : all.length
              ? things
              : last
                ? "Zotero Atlas: your plugins are fine"
                : "Zotero Atlas",
    );
  }
  if (parts.banner && restoreNote) {
    paintRestoreBar(doc, parts.banner);
    return;
  }
  const alert = activityOn() ? state().activity?.alerts?.[0] : null;
  if (parts.banner && alert) {
    paintActivityBar(doc, parts.banner, alert);
    return;
  }
  if (parts.banner) {
    const dismissed = state().dismissed || {};
    const crit = all.filter((a) => a.level === "critical" && !dismissed[a.key]);
    const bar = parts.banner.firstChild;
    bar.textContent = "";
    bar.removeAttribute("tone");
    if (!crit.length) {
      parts.banner.setAttribute("collapsed", "true");
      return;
    }
    const first = crit[0];
    const msg = el(doc, "div", { class: "message" }, XHTML);
    msg.textContent =
      crit.length > 1 ? `${first.text} (and ${crit.length - 1} more in Zotero Atlas)` : first.text;
    bar.appendChild(msg);
    const link = (label, fn) => {
      const a = el(doc, "a", { class: "link", href: "#" }, XHTML);
      a.textContent = label;
      a.addEventListener("click", (ev) => {
        ev.preventDefault();
        fn();
      });
      bar.appendChild(a);
    };
    if (first.off) link("Turn it off", () => decide.off(first.item.addon.id));
    link("What we know", () => (first.url ? openPage(first.url) : openWindow("mine")));
    bar.appendChild(el(doc, "div", { class: "spacer" }, XHTML));
    const close = el(
      doc,
      "div",
      { role: "button", class: "close-btn", title: "Close", tabindex: "0" },
      XHTML,
    );
    close.appendChild(el(doc, "span", { class: "icon" }, XHTML));
    close.addEventListener("click", () => dismiss(first.key));
    bar.appendChild(close);
    parts.banner.removeAttribute("collapsed");
  }
}

/** "today 14:02", "yesterday 16:40", "Mon 7 Dec 09:00" */
function when(t) {
  const d = new Date(t);
  const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day = new Date(d).setHours(0, 0, 0, 0);
  const today = new Date().setHours(0, 0, 0, 0);
  if (day === today) return `today ${hm}`;
  if (today - day === DAY) return `yesterday ${hm}`;
  return `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${hm}`;
}

/** The bar after a restore: what happened, what's still to do, undo. Stays until closed. */
function paintRestoreBar(doc, banner) {
  const n = restoreNote;
  const bar = banner.firstChild;
  bar.textContent = "";
  // Red only when it couldn't finish; waiting on sync is a warning; done is news.
  if (n.failed) bar.removeAttribute("tone");
  else bar.setAttribute("tone", n.syncPending ? "warn" : "info");
  const msg = el(doc, "div", { class: "message" }, XHTML);
  const link = (label, fn) => {
    const a = el(doc, "a", { class: "link", href: "#" }, XHTML);
    a.textContent = label;
    a.addEventListener("click", (ev) => {
      ev.preventDefault();
      Promise.resolve(fn()).catch((e) => Zotero.logError(e));
    });
    return a;
  };
  const links = [];
  let closable = true;
  const at = n.made ? when(n.made) : "the restore point";
  if (n.failed) {
    msg.textContent = `The restore to ${at} couldn't finish${n.error ? ` (${n.error})` : ""}. Sync is paused until you choose.`;
    if (n.point) links.push(link("Try again", () => Atlas.backups.tryAgain()));
    if (n.before) links.push(link("Put back how it was before", () => Atlas.backups.undo()));
    links.push(link("Leave it", () => Atlas.backups.leaveIt()));
    closable = false;
  } else if (n.syncing) {
    msg.textContent = `Zotero is back to ${at}. Updating your online library to match…`;
    closable = false;
  } else if (n.syncPending) {
    msg.textContent = `Zotero is back to ${at} on this computer. Your online library isn't updated yet${n.online?.error ? ` (${n.online.error})` : ""}, so sync is paused: syncing now would bring back what you restored away.`;
    links.push(link("Try again", () => Atlas.backups.retrySync()));
    links.push(link("Keep the online library instead", () => Atlas.backups.keepOnline()));
    closable = false;
  } else {
    const bits = [`Done. Zotero is back to ${at}${n.online?.ok ? ", online too" : ""}.`];
    const off = n.stayedOff || [];
    if (off.length === 1) bits.push(`${off[0].name} is turned off.`);
    else if (off.length) bits.push(`${off.map((p) => p.name).join(", ")} are turned off.`);
    if (n.skipped?.length) {
      bits.push(
        `${n.skipped.length} file${n.skipped.length === 1 ? "" : "s"} couldn't be put back (open in another program).`,
      );
    }
    if (n.linkedLeft?.length) {
      bits.push(
        `${n.linkedLeft.length} linked file${n.linkedLeft.length === 1 ? " was" : "s were"} left out: ${n.linkedLeft.length === 1 ? "its folder isn't" : "their folders aren't"} on this computer.`,
      );
    }
    msg.textContent = bits.join(" ");
    if (off.length === 1)
      links.push(link(`Turn ${off[0].name} back on`, () => Atlas.backups.turnOn(off[0].id)));
    if (n.before) links.push(link("Undo restore", () => Atlas.backups.undo()));
    links.push(link("Show backups", () => openWindow("backups")));
  }
  bar.appendChild(msg);
  for (const a of links) bar.appendChild(a);
  bar.appendChild(el(doc, "div", { class: "spacer" }, XHTML));
  if (closable) {
    const close = el(
      doc,
      "div",
      { role: "button", class: "close-btn", title: "Close", tabindex: "0" },
      XHTML,
    );
    close.appendChild(el(doc, "span", { class: "icon" }, XHTML));
    close.addEventListener("click", () => Atlas.backups.clearNote());
    bar.appendChild(close);
  }
  banner.removeAttribute("collapsed");
}

/** Something changed: repaint every window, the Plugins window and the Atlas window. */
function changed() {
  for (const win of windows.keys()) {
    try {
      paintWindow(win);
    } catch (e) {
      Zotero.debug(`Zotero Atlas: couldn't update a window: ${e}`);
    }
  }
  for (const doc of pages) decorate(doc);
  for (const fn of listeners) {
    try {
      fn();
    } catch (_e) {
      listeners.delete(fn);
    }
  }
}

/** The Atlas window, on a tab; `pack`, a pack's slug, opens Find plugins at that pack. */
function openWindow(tab, pack, plugin) {
  if (atlasWindow && !atlasWindow.closed) {
    atlasWindow.focus();
    if (tab) atlasWindow.zoteroAtlasShow?.(tab);
    if (plugin) atlasWindow.zoteroAtlasFind?.showPlugin(plugin);
    else if (pack) atlasWindow.zoteroAtlasFind?.openPack(pack);
    return atlasWindow;
  }
  const args = { tab: tab || "find", pack: pack || "", plugin: plugin || "" };
  args.wrappedJSObject = args;
  const main = Zotero.getMainWindow();
  // Zotero doesn't shrink a window it opens to fit the screen, and centring one taller than the
  // screen puts its title bar, close button included, above the top edge (a 1080p screen at
  // 150% on Windows leaves about 670 pixels). Leave room for the title bar and borders.
  const width = Math.max(600, Math.min(1000, main.screen.availWidth - 40));
  const height = Math.max(400, Math.min(720, main.screen.availHeight - 80));
  atlasWindow = main.openDialog(
    `${CONTENT}/atlas.xhtml`,
    "zotero-atlas",
    `chrome,centerscreen,resizable,dialog=no,width=${width},height=${height}`,
    args,
  );
  // Opened just as another window takes the focus back (the main window, as the first-run screen
  // closes), it can come up behind that one: it takes the focus once it has loaded.
  const win = atlasWindow;
  win.addEventListener?.(
    "load",
    () =>
      win.setTimeout(() => {
        if (!win.closed) win.focus();
      }, 0),
    { once: true },
  );
  return atlasWindow;
}

/**
 * Move a window back inside its screen's usable area, shrinking it first if it's too big, so its
 * title bar can always be reached. A size or position saved on a bigger screen can put it out.
 */
function keepOnScreen(win) {
  try {
    if (win.windowState !== win.STATE_NORMAL) return; // maximised, minimised or full screen
    const s = win.screen;
    const w = Math.min(win.outerWidth, s.availWidth);
    const h = Math.min(win.outerHeight, s.availHeight);
    if (w !== win.outerWidth || h !== win.outerHeight) win.resizeTo(w, h);
    const x = Math.min(Math.max(win.screenX, s.availLeft), s.availLeft + s.availWidth - w);
    const y = Math.min(Math.max(win.screenY, s.availTop), s.availTop + s.availHeight - h);
    if (x !== win.screenX || y !== win.screenY) win.moveTo(x, y);
  } catch (e) {
    Zotero.debug(`Zotero Atlas: couldn't keep the window on screen: ${e}`);
  }
}

/** Escape and Ctrl+W (Cmd+W on a Mac) close a window, unless it's in the middle of something. */
function closeOnEscape(win, busy) {
  win.addEventListener("keydown", (ev) => {
    if (ev.defaultPrevented || ev.altKey) return;
    const accel = Zotero.isMac ? ev.metaKey : ev.ctrlKey;
    const closeKey = accel && !ev.shiftKey && ev.key.toLowerCase() === "w";
    const esc = ev.key === "Escape" && !accel && !ev.shiftKey;
    if (!closeKey && !esc) return;
    if (esc && busy?.(ev)) return;
    ev.preventDefault();
    win.close();
  });
}

// ---------------------------------------------------------------------------------------------
// Tools → Plugins: each plugin's grade, a line when there's something to know, "Find more plugins"

const ADDONS_PAGE = "chrome://mozapps/content/extensions/aboutaddons.html";
let wmListener = null;

/** Notice the Plugins window (Zotero's viewer showing aboutaddons.html) when it opens. */
function watchPluginsWindows(on) {
  if (!on) {
    if (wmListener) Services.wm.removeListener(wmListener);
    wmListener = null;
    return;
  }
  const hook = (win) => {
    const tryPage = () => {
      const browser = win.document?.querySelector?.("browser");
      const doc = browser?.contentDocument;
      if (doc?.location?.href?.startsWith(ADDONS_PAGE)) {
        if (doc.readyState === "complete") decorate(doc);
        else doc.defaultView?.addEventListener("load", () => decorate(doc), { once: true });
      }
    };
    // The viewer makes its <browser> in its own load event; the page loads after that.
    win.addEventListener(
      "load",
      () => {
        if (win.document?.documentElement?.getAttribute("windowtype") !== "zotero:basicViewer")
          return;
        win.setTimeout(() => {
          const browser = win.document.querySelector("browser");
          browser?.addEventListener("pageshow", tryPage);
          tryPage();
        });
      },
      { once: true },
    );
  };
  wmListener = {
    onOpenWindow(xulWin) {
      try {
        hook(xulWin.docShell.domWindow);
      } catch (_e) {
        // Not a window we can look into.
      }
    },
    onCloseWindow() {},
  };
  Services.wm.addListener(wmListener);
  // A Plugins window already open (Atlas installed or updated while it was).
  for (const win of Services.wm.getEnumerator("zotero:basicViewer")) {
    const doc = win.document.querySelector("browser")?.contentDocument;
    if (doc?.location?.href?.startsWith(ADDONS_PAGE)) decorate(doc);
  }
}

/** The one line a plugin's card shows: the most serious thing to know, or nothing. */
function lineFor(item) {
  const order = { critical: 0, important: 1, info: 2 };
  const quiet = new Set(["updated"]); // a plain update shows only with a way back
  const pick = [...(item.alerts || [])]
    .filter((a) => !quiet.has(a.flag) || item.back)
    .sort((a, b) => order[a.level] - order[b.level])[0];
  return pick || null;
}

function decorate(doc) {
  if (!started || !doc?.defaultView || doc.defaultView.closed) {
    pages.delete(doc);
    return;
  }
  if (!pages.has(doc)) {
    pages.add(doc);
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.href = `${CONTENT}/plugins.css?v=${version}`;
    link.id = "zotero-atlas-style";
    doc.head.appendChild(link);
    const obs = new doc.defaultView.MutationObserver(() => {
      if (doc._zoteroAtlasPending) return;
      doc._zoteroAtlasPending = true;
      doc.defaultView.requestAnimationFrame(() => {
        doc._zoteroAtlasPending = false;
        paintPage(doc);
      });
    });
    obs.observe(doc.body, { childList: true, subtree: true });
    doc._zoteroAtlasObserver = obs;
    doc.defaultView.addEventListener("unload", () => pages.delete(doc), { once: true });
    if (!last) review(false).catch(() => {});
  }
  paintPage(doc);
}

function undecorate(doc) {
  pages.delete(doc);
  try {
    doc._zoteroAtlasObserver?.disconnect();
    for (const e of doc.querySelectorAll(".zotero-atlas, #zotero-atlas-style")) e.remove();
  } catch (_e) {
    // The window is gone.
  }
}

function paintPage(doc) {
  const obs = doc._zoteroAtlasObserver;
  obs?.disconnect(); // our own changes shouldn't wake it
  try {
    const heading = doc.querySelector(".main-heading");
    const menu = heading?.querySelector(".page-options-menu");
    if (heading && menu && !heading.querySelector(".zotero-atlas-find")) {
      const b = doc.createElement("button");
      b.className = "zotero-atlas zotero-atlas-find";
      b.textContent = "Find more plugins";
      b.title = "Open Zotero Atlas";
      b.addEventListener("click", () => openWindow("find"));
      heading.insertBefore(b, menu);
    }
    const byId = new Map((last?.items || []).map((i) => [i.addon.id, i]));
    for (const card of doc.querySelectorAll("addon-card")) {
      const id = card.addon?.id || card.getAttribute("addon-id");
      if (!id || id === ID) continue;
      const item = byId.get(id);
      const name = card.querySelector(".addon-name");
      const contents = card.querySelector(".card-contents");
      if (!name || !contents) continue;
      const sig = item
        ? JSON.stringify([
            item.entry?.grade,
            item.addon.version,
            (item.alerts || []).map((a) => a.key),
          ])
        : "none";
      // Unchanged and still there (a card that re-renders loses what we added).
      if (card.dataset.zoteroAtlas === sig && card.querySelector(".zotero-atlas-grade")) continue;
      card.dataset.zoteroAtlas = sig;
      for (const old of card.querySelectorAll(".zotero-atlas")) old.remove();
      if (!item) continue;
      // The grade, or "Not listed" for a plugin Atlas can't check.
      const pill = doc.createElement("a");
      pill.href = "#";
      const e = item.entry;
      if (e) {
        const g = e.grade;
        pill.className = `zotero-atlas zotero-atlas-grade g-${g === "–" ? "none" : g === "A+" ? "Ap" : g}`;
        pill.textContent = g === "–" ? "Not graded" : g;
        pill.title =
          g === "–"
            ? `Not graded yet on zoteroplugins.org. Click for its card.`
            : `Zotero Plugins grade ${g}: ${e.because}. Click for the full card.`;
        pill.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          openPage(e.page);
        });
      } else {
        pill.className = "zotero-atlas zotero-atlas-grade g-none";
        pill.textContent = "Not listed";
        pill.title =
          "Not on zoteroplugins.org, so Zotero Atlas can't check it or hold its updates. Click to submit it.";
        pill.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          openPage(`${SITE}/submit`);
        });
      }
      name.after(pill);
      const al = lineFor(item);
      if (!al) continue;
      const line = doc.createElement("div");
      line.className = `zotero-atlas zotero-atlas-line level-${al.level}`;
      const dot = doc.createElement("span");
      dot.className = "dot";
      const text = doc.createElement("span");
      text.className = "text";
      text.textContent = al.text;
      line.append(dot, text);
      const act = (label, fn, primary) => {
        const b = doc.createElement("button");
        b.className = primary ? "primary" : "";
        b.textContent = label;
        b.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          b.disabled = true;
          try {
            await fn();
          } finally {
            b.disabled = false;
          }
        });
        line.append(b);
      };
      if (al.off) act("Turn it off", () => decide.off(id), true);
      if (al.flag === "held") act("Review", () => openWindow("mine"));
      if (al.flag === "kept" || al.flag === "pinned") act("Review", () => openWindow("mine"));
      if (al.flag === "updated" && item.back)
        act(`Go back to ${item.back.version}`, () => openWindow("mine"));
      if (al.install)
        act(
          `Install ${al.install.entry.version}`,
          () => installPlugin(al.install.entry, al.install.build, doc.defaultView),
          true,
        );
      if (al.url) act("What we know", () => openPage(al.url));
      contents.appendChild(line);
    }
  } catch (e) {
    Zotero.debug(`Zotero Atlas: couldn't add to the Plugins window: ${e}`);
  } finally {
    obs?.observe(doc.body, { childList: true, subtree: true });
  }
}

/** What the window and the settings pane use. */
const Atlas = {
  ID,
  SITE,
  HOME,
  RANK,
  get version() {
    return version;
  },
  catalog: fetchCatalog,
  installed,
  review,
  last: () => last,
  worksWith,
  fileFor,
  install: installPlugin,
  installChecked,
  /** The open advisories covering the version the catalogue lists for `entry`. */
  advisories: (entry) => entryAdvisories(entry),
  iconURL: (entry) => (entry?.icon ? assetURL(`icons/${entry.slug}.png`) : null),
  assetURL,
  openWindow,
  keepOnScreen,
  closeOnEscape,
  openPage,
  attention: () => attention(last),
  ack,
  dismiss,
  decide,
  move,
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  startPack: () => pref(PREF.start),
  updates: {
    choice: () => pref(PREF.updates),
    set: (choice) => setPref(PREF.updates, choice === "hold" ? "hold" : "off"),
  },
  ratings: {
    rate,
    rated: (slug, v) => state().rated?.[`${slug}|${v}`] || null,
    removed: () => Object.entries(state().removed || {}).map(([id, r]) => ({ id, ...r })),
    asking: () => asking(last),
    later,
    payload: ratingPayload,
  },
  backups: {
    on: backupsOn,
    available: () => Boolean(backups),
    set: (on) => setPref(PREF.backups, on ? "on" : "off"),
    status: () => ({ ...(state().backup || {}), busy: backups?.busy() || null, note: restoreNote }),
    points: () => backups?.points() || Promise.resolve([]),
    make: () => backups.makePoint({ kind: "manual" }).then(pointMade, pointFailed),
    restore: (path, opts = {}) => backups.restore(path, { ask: askAboutFile, ...opts }),
    plan: restorePlan,
    homeDir: () => Services.dirsvc.get("Home", Components.interfaces.nsIFile).path,
    changesSince: (path) => backups.changesSince(path),
    freeSpace: (path) => backups?.freeSpace(path) ?? Infinity,
    pickFolder: async (win, title) => {
      const fp = pickerOn(win, title || "Choose a folder", "modeGetFolder");
      const rv = await fp.show();
      return rv === fp.returnOK ? fp.file : null;
    },
    insideData: (path) => backups?.insideData(path),
    // After a restore: the bar's buttons.
    retrySync: async () => {
      const r = await backups.resume({ ask: askAboutFile, onSync: onRestoreSync });
      if (r?.done || r?.failed) await restored(r);
      return r;
    },
    keepOnline: async () => {
      await backups.dropSync();
      restoreNote = null;
      changed();
    },
    undo: () => {
      const before = restoreNote?.before;
      restoreNote = null;
      changed();
      return before ? backups.restore(before, { ask: askAboutFile }) : null;
    },
    tryAgain: () => {
      const point = restoreNote?.point;
      restoreNote = null;
      changed();
      return point ? backups.restore(point, { ask: askAboutFile }) : null;
    },
    leaveIt: () => {
      if (restoreNote?.autoSync !== undefined && restoreNote?.autoSync !== null) {
        Zotero.Prefs.set("sync.autoSync", restoreNote.autoSync);
      }
      restoreNote = null;
      changed();
    },
    turnOn: async (id) => {
      const a = await addonManager().getAddonByID(id);
      if (a && !a.isActive) await a.enable();
      if (restoreNote?.stayedOff) {
        restoreNote = {
          ...restoreNote,
          stayedOff: restoreNote.stayedOff.filter((p) => p.id !== id),
        };
      }
      changed();
    },
    marker: () => backups?.marker() || Promise.resolve(null),
    root: () => backups?.root(),
    defaultRoot: () => backups?.defaultRoot(),
    computer: () => backups?.computer(),
    cloudFolders: () => backups?.cloudFolders() || Promise.resolve([]),
    computersIn: (folder) => backups.computersIn(folder),
    moveTo: (folder) => backups.moveTo(folder),
    // Points kept on this computer while the backup folder was away, moved there now.
    gather: () => backups?.gather() ?? Promise.resolve(0),
    usage: () => backups?.usage(),
    watch: (fn) => backups?.watch(fn),
    pointBefore,
    _lastPoint: (t) => {
      lastPointAt = t;
    },
    clearNote: () => {
      restoreNote = null;
      changed();
    },
  },
  activity: {
    available: () => Boolean(activity),
    on: activityOn,
    async set(on) {
      if (!activity) return;
      setPref(PREF.activity, on ? "on" : "off");
      if (on) await activity.start();
      else await activity.stop();
      changed();
    },
    since: (from, until) => (activity ? activity.since(from, until) : Promise.resolve([])),
    summarize: (records) => (activity ? activity.summarize(records) : []),
    fieldName: (f) => (activity ? activity.fieldName(f) : f),
    counts: () => activity?.counts() || { other: 0, since: Date.now() },
    alerts: () => state().activity?.alerts || [],
    /** "See what changed": the Atlas window, at what this plugin changed since `from`. */
    show(plugin, from) {
      wantChanges = { plugin, from };
      const w = openWindow("backups");
      w?.zoteroAtlasBackups?.wanted?.();
    },
    takeWanted() {
      const w = wantChanges;
      wantChanges = null;
      return w;
    },
    /** "That's fine": no more alerts for this plugin's kind of change (it's still noted). */
    fine(plugin) {
      const st = state().activity || {};
      const a = (st.alerts || []).find((x) => x.plugin === plugin);
      const quiet = { ...(st.quiet || {}) };
      if (a) quiet[plugin] = { ...(quiet[plugin] || {}), [a.kind]: true };
      saveActivity({ alerts: (st.alerts || []).filter((x) => x.plugin !== plugin), quiet });
      changed();
      if (a) {
        popup(
          "Zotero Atlas",
          `It won't alert you again when ${a.name} ${a.kind === "delete" ? "deletes things" : "changes many items"}. What it changes is still listed under Backups.`,
        );
      }
    },
    /** Alerts again for a plugin you said was fine. */
    unquiet(plugin) {
      const quiet = { ...(state().activity?.quiet || {}) };
      delete quiet[plugin];
      saveActivity({ quiet });
      changed();
    },
    quiet: () => state().activity?.quiet || {},
    reveal(path) {
      try {
        Zotero.File.reveal(path);
      } catch (_e) {
        Zotero.launchFile?.(PathUtils.parent(path));
      }
    },
    folder: () => activity?.folder(),
  },
  usage: {
    choice: () => pref(PREF.usage),
    set: (choice) => setPref(PREF.usage, choice === "yes" ? "yes" : "no"),
    id: () => pref(PREF.id),
    lastSent: () => state().sentAt || 0,
    payload: async (event) => payload(await installed(), event || "preview"),
    forget,
  },
};
