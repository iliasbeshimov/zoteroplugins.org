/* global Components, ChromeUtils */
/*
 * Zotero Atlas: restore points.
 *
 * A restore point is everything needed to put Zotero back as it was: the library database, every
 * file in the Zotero data folder (attachments in storage/, styles, translators, plugins' own
 * files), files linked from elsewhere on the disk, the installed plugins' files, and the settings
 * of Zotero and of each plugin, minus anything that looks like an API key or a password.
 *
 * Layout, under the backup folder (a folder next to the Zotero data folder unless the user picks
 * another, such as a Google Drive folder):
 *
 *   How to restore by hand.txt
 *   <computer>/files/<2 hex>/<id>       each file once, named by its path, size and time
 *   <computer>/points/<time> <reason>/  one restore point
 *     zotero.sqlite                     the library, as Zotero's own backup made it
 *     manifest.json                     written last: a point without one is unfinished
 *
 * A file that hasn't changed since the last point is stored once, so a restore point costs only
 * what changed. On a Mac each stored file is a clone (no extra space until either copy changes)
 * when the backup folder is on the same disk. Loaded into bootstrap.js's scope by
 * Services.scriptloader.loadSubScript; makeBackups() takes what it needs from there.
 */

// eslint-disable-next-line no-unused-vars
function makeBackups(deps) {
  const {
    Zotero,
    Services,
    IOUtils,
    PathUtils,
    atlasId,
    addonManager,
    addonFile,
    declaredPrefs,
    prefBranches,
    prefValues,
    isSecretPref,
    setTimeout,
  } = deps;
  const Ci = Components.interfaces;

  const FORMAT = 1;
  const KEEP_DAYS = 30;
  const KEEP_MAX = 10;
  const PREF_DIR = "extensions.zotero-atlas.backupDir";
  const PREF_COMPUTER = "extensions.zotero-atlas.backupComputer";
  const MARKER = "zotero-atlas-restore.json"; // in the profile folder: a restore never touches it
  const DB_SUFFIX = "atlas-point";
  const HAND =
    "How to restore by hand\n" +
    "======================\n\n" +
    "Zotero Atlas puts Zotero back from here with one click (Zotero Atlas > Backups). If Zotero\n" +
    "won't open because of a plugin:\n\n" +
    "1. Start Zotero in Troubleshooting Mode, where plugins stay off: hold Shift (Windows) or\n" +
    "   Option (Mac) while Zotero starts, or use Help > Restart in Troubleshooting Mode. On\n" +
    "   Linux, start it from a terminal with: zotero -safe-mode\n" +
    "2. In Tools > Plugins, turn off the plugin you installed or updated last.\n" +
    "3. Restart Zotero normally and open Zotero Atlas > Backups.\n\n" +
    "Without Zotero Atlas: quit Zotero, then in the Zotero data folder replace zotero.sqlite with\n" +
    "the zotero.sqlite from a folder under points/. That brings back items, notes and highlights.\n" +
    "Files are under files/, named by an ID; each point's manifest.json lists which file goes\n" +
    "where.\n";

  // Never copied or put back: Zotero's database (snapshotted on its own), its backups, Atlas's own
  // data, logs and temporary files.
  const SKIP_TOP = new Set(["zotero-atlas", "logs", "tmp", "pipes", "cache"]);
  // In the data folder itself: Zotero's database and its journals and backups, and the full-text
  // index (Zotero 10+: rebuilt from the .zotero-ft-cache files, so never kept).
  const skipTopName = (name) =>
    /^(zotero|fulltext)\.sqlite([-.].*)?$/.test(name) || name.endsWith(".bak");
  // Anywhere.
  const skipName = (name) => name.startsWith(".atlas-") || name === ".DS_Store";
  // Plugins' own databases (Better BibTeX keeps one): a snapshot each, never the live journal.
  const isDb = (rel) => rel.endsWith(".sqlite");
  const isDbSide = (rel) => /\.sqlite-(wal|shm|journal)$/.test(rel);

  // Settings Zotero keeps per computer, and Atlas's own: left alone by a restore.
  const KEEP_PREF = [
    /^extensions\.zotero\.(dataDir|useDataDir|lastDataDir)$/,
    /^extensions\.zotero\.sync\./,
    /^extensions\.zotero\.firstRun/,
    /^extensions\.zotero\.lastVersion/,
    /^extensions\.zotero-atlas\./,
  ];

  let busy = null; // the job running now: { kind, text, done, total, bytes, bytesTotal }
  const queue = [];
  const idleWaiters = [];
  const watchers = new Set();
  let cloneFn;
  let cloneLib = null;

  // -------------------------------------------------------------------------------------------
  // Small helpers

  function notify() {
    for (const fn of watchers) {
      try {
        fn(busy ? { ...busy } : null);
      } catch (_e) {
        watchers.delete(fn);
      }
    }
  }

  function step(patch) {
    if (!busy) return;
    Object.assign(busy, patch);
    const now = Date.now();
    if (now - (busy.paintedAt || 0) > 150 || patch.final) {
      busy.paintedAt = now;
      notify();
    }
  }

  /** One job at a time; later ones wait their turn. */
  function run(kind, text, fn) {
    return new Promise((resolve, reject) => {
      queue.push({ kind, text, fn, resolve, reject });
      if (queue.length === 1) next();
    });
  }

  async function next() {
    const job = queue[0];
    if (!job) return;
    busy = { kind: job.kind, text: job.text, startedAt: Date.now(), done: 0, total: 0 };
    notify();
    try {
      job.resolve(await job.fn());
    } catch (e) {
      Zotero.logError(e);
      job.reject(e);
    } finally {
      queue.shift();
      busy = null;
      notify();
      if (queue.length) next();
      else for (const w of idleWaiters.splice(0)) w();
    }
  }

  /** Resolves once no job is running or waiting. */
  function idle() {
    return queue.length ? new Promise((r) => idleWaiters.push(r)) : Promise.resolve();
  }

  /** Two 32-bit FNV-1a hashes side by side: a short, stable name for a file's version. */
  function idOf(rel, size, mtime) {
    const s = `${rel}\u0000${size}\u0000${mtime}`;
    let a = 0x811c9dc5;
    let b = 0x01000193 ^ 0x5bd1e995;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193) >>> 0;
      b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
    }
    return `${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}-${size}`;
  }

  function safeName(s) {
    return String(s)
      .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
  }

  function stamp(t) {
    const d = new Date(t);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(
      d.getMinutes(),
    )}-${p(d.getSeconds())}`;
  }

  const join = (...parts) => PathUtils.join(...parts);
  const relParts = (rel) => rel.split("/");

  async function readJSON(path) {
    try {
      return JSON.parse(await IOUtils.readUTF8(path));
    } catch (_e) {
      return null;
    }
  }

  async function writeJSON(path, obj) {
    await IOUtils.writeUTF8(path, JSON.stringify(obj), { tmpPath: `${path}.tmp` });
  }

  function profileDir() {
    return Services.dirsvc.get("ProfD", Ci.nsIFile).path;
  }

  function freeSpace(path) {
    try {
      return Zotero.File.pathToFile(path).diskSpaceAvailable;
    } catch (_e) {
      return Infinity;
    }
  }

  /** clonefile() on a Mac, or null: a clone takes no space until one of the copies changes. */
  function cloner() {
    if (cloneFn !== undefined) return cloneFn;
    cloneFn = null;
    if (Services.appinfo.OS !== "Darwin") return null;
    try {
      const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
      cloneLib = ctypes.open("/usr/lib/libSystem.B.dylib");
      const fn = cloneLib.declare(
        "clonefile",
        ctypes.default_abi,
        ctypes.int,
        ctypes.char.ptr,
        ctypes.char.ptr,
        ctypes.uint32_t,
      );
      // Paths go in as UTF-8, whatever language the file names are in.
      cloneFn = (a, b) => fn(ctypes.char.array()(a), ctypes.char.array()(b), 0) === 0;
    } catch (e) {
      Zotero.debug(`Zotero Atlas: no clonefile: ${e}`);
      cloneFn = null;
    }
    return cloneFn;
  }

  const cloneOk = new Map();

  /** Files copied into this folder become clones (same disk, on a Mac): they take no space. */
  async function clonesInto(r) {
    if (cloneOk.has(r)) return cloneOk.get(r);
    let ok = false;
    const clone = cloner();
    if (clone) {
      const src = join(Zotero.DataDirectory.dir, `.atlas-clone-probe-${Date.now()}`);
      const dst = join(r, `.atlas-clone-probe-${Date.now()}`);
      try {
        await IOUtils.writeUTF8(src, "probe");
        ok = clone(src, dst);
      } catch (_e) {
        ok = false;
      }
      await IOUtils.remove(src, { ignoreAbsent: true }).catch(() => {});
      await IOUtils.remove(dst, { ignoreAbsent: true }).catch(() => {});
    }
    cloneOk.set(r, ok);
    return ok;
  }

  /** Copy src to dst through a temporary name, cloning where the disk can. */
  async function put(src, dst) {
    const tmp = `${dst}.part`;
    await IOUtils.remove(tmp, { ignoreAbsent: true });
    const clone = cloner();
    let cloned = false;
    if (clone) {
      try {
        cloned = clone(src, tmp);
      } catch (_e) {
        cloned = false;
      }
    }
    if (!cloned) await IOUtils.copy(src, tmp);
    await IOUtils.move(tmp, dst);
    return cloned;
  }

  /**
   * A consistent copy of a database a plugin may have open: SQLite's VACUUM INTO, from a
   * read-only connection. False if that can't be done (then the file is copied as it is, which
   * holds everything up to the last checkpoint).
   */
  async function snapshotDb(src, dst) {
    let conn = null;
    try {
      const { Sqlite } = ChromeUtils.importESModule("resource://gre/modules/Sqlite.sys.mjs");
      conn = await Sqlite.openConnection({ path: src, readOnly: true });
      await conn.execute("VACUUM INTO :dst", { dst });
      return true;
    } catch (e) {
      Zotero.debug(`Zotero Atlas: no snapshot of ${src} (${e}); copying it`);
      await IOUtils.remove(dst, { ignoreAbsent: true }).catch(() => {});
      return false;
    } finally {
      await conn?.close().catch(() => {});
    }
  }

  // -------------------------------------------------------------------------------------------
  // Where backups go

  function defaultRoot() {
    const data = Zotero.DataDirectory.dir;
    const parent = PathUtils.parent(data);
    return parent ? join(parent, "Zotero Atlas Backups") : join(data, "Zotero Atlas Backups");
  }

  function root() {
    return Services.prefs.getStringPref(PREF_DIR, "") || defaultRoot();
  }

  function hostName() {
    try {
      const dns = Components.classes["@mozilla.org/network/dns-service;1"].getService(
        Ci.nsIDNSService,
      );
      return dns.myHostName.replace(/\.local$/i, "");
    } catch (_e) {
      return "";
    }
  }

  /** This Zotero's folder name: the computer's name and a short ID, fixed once chosen. */
  function computer() {
    let c = Services.prefs.getStringPref(PREF_COMPUTER, "");
    if (!c) {
      const id = Math.random().toString(36).slice(2, 6);
      c = `${safeName(hostName().replace(/-/g, " ")) || "This computer"} (${id})`;
      Services.prefs.setStringPref(PREF_COMPUTER, c);
    }
    return c;
  }

  const home = (r = root()) => join(r, computer());
  const blobPath = (base, id) => join(base, "files", id.slice(0, 2), id);

  async function ensureHome(r = root()) {
    await IOUtils.makeDirectory(join(r, computer(), "files"), { ignoreExisting: true });
    await IOUtils.makeDirectory(join(r, computer(), "points"), { ignoreExisting: true });
    const hand = join(r, "How to restore by hand.txt");
    const was = await IOUtils.readUTF8(hand).catch(() => null);
    if (was !== HAND) await IOUtils.writeUTF8(hand, HAND).catch(() => {});
  }

  /** The folder is there and takes a file (a cloud folder whose app isn't running may not). */
  async function usable(r) {
    try {
      await IOUtils.makeDirectory(r, { ignoreExisting: true });
      const probe = join(r, `.atlas-probe-${Date.now()}`);
      await IOUtils.writeUTF8(probe, "ok");
      await IOUtils.remove(probe);
      return true;
    } catch (_e) {
      return false;
    }
  }

  /** Cloud folders on this computer that backups could go to. */
  async function cloudFolders() {
    const homeDir = Services.dirsvc.get("Home", Ci.nsIFile).path;
    const found = [];
    // The folder itself, through any shortcut (~/Google Drive is one to Drive's own folder).
    const real = (p) => {
      try {
        const f = Zotero.File.pathToFile(p);
        f.normalize();
        return f.path;
      } catch (_e) {
        return p;
      }
    };
    const add = async (name, path, account = "") => {
      if (!path || !(await IOUtils.exists(path))) return;
      // Google Drive's account folder takes no new folders: "My Drive" inside it does.
      if (name === "Google Drive" && (await IOUtils.exists(join(path, "My Drive"))))
        path = join(path, "My Drive");
      found.push({ name, path, account, real: real(path) });
    };
    // Mac: Google Drive, OneDrive, Dropbox and Box live under ~/Library/CloudStorage, one folder
    // per account ("GoogleDrive-you@example.com", "OneDrive-Personal").
    const cs = join(homeDir, "Library", "CloudStorage");
    if (await IOUtils.exists(cs)) {
      for (const p of await IOUtils.getChildren(cs)) {
        const n = PathUtils.filename(p);
        const account = n.includes("-") ? n.slice(n.indexOf("-") + 1) : "";
        if (n.startsWith("GoogleDrive-")) await add("Google Drive", p, account);
        else if (n.startsWith("OneDrive")) await add("OneDrive", p, account);
        else if (n.startsWith("Dropbox")) await add("Dropbox", p, account);
        else if (n.startsWith("Box")) await add("Box", p, account);
      }
    }
    await add("iCloud Drive", join(homeDir, "Library", "Mobile Documents", "com~apple~CloudDocs"));
    // Windows and older Macs: folders in the home folder; Google Drive is a drive letter (G:).
    await add("OneDrive", Services.env?.get("OneDrive") || "");
    await add("Dropbox", join(homeDir, "Dropbox"));
    await add("Google Drive", join(homeDir, "Google Drive"));
    if (Services.appinfo.OS === "WINNT") {
      for (const letter of "GHIJKLMNOPQRSTUVWXYZ") {
        await add("Google Drive", `${letter}:\\My Drive`);
      }
    }
    const seen = new Set();
    const list = found.filter((f) => !seen.has(f.real) && seen.add(f.real));
    // Two accounts of one service: say which is which.
    return list.map(({ name, path, account }) => ({
      name:
        account && list.filter((f) => f.name === name).length > 1 ? `${name} (${account})` : name,
      path,
    }));
  }

  // -------------------------------------------------------------------------------------------
  // What goes in a restore point

  async function walk(dir, base, out, skipDirs) {
    let children;
    try {
      children = await IOUtils.getChildren(dir);
    } catch (_e) {
      return out;
    }
    for (const child of children) {
      const name = PathUtils.filename(child);
      if (skipName(name)) continue;
      if (skipDirs.has(child)) continue;
      let st;
      try {
        st = await IOUtils.stat(child);
      } catch (_e) {
        continue;
      }
      const rel = child.slice(base.length + 1).replace(/\\/g, "/");
      if (dir === base && (SKIP_TOP.has(name) || skipTopName(name))) continue;
      if (st.type === "directory") await walk(child, base, out, skipDirs);
      else if (st.type === "regular") out[rel] = { size: st.size, mtime: st.lastModified };
    }
    return out;
  }

  async function dataFiles(also) {
    const data = Zotero.DataDirectory.dir;
    const skip = new Set([root(), join(data, "Zotero Atlas Backups")]);
    if (also) skip.add(also);
    return walk(data, data, {}, skip);
  }

  /** The backup folder sits inside the Zotero data folder (it would back itself up). */
  function insideData(r) {
    const data = Zotero.DataDirectory.dir;
    const a = String(r).replace(/[\\/]+$/, "");
    return a === data || a.startsWith(`${data}/`) || a.startsWith(`${data}\\`);
  }

  /** Files linked from outside the data folder: absolute path → size and time. */
  async function linkedFiles() {
    const out = {};
    const rows = await Zotero.DB.columnQueryAsync(
      "SELECT itemID FROM itemAttachments WHERE linkMode=?",
      [Zotero.Attachments.LINK_MODE_LINKED_FILE],
    );
    for (const id of rows) {
      try {
        const item = await Zotero.Items.getAsync(id);
        const p = item && (await item.getFilePathAsync());
        if (!p) continue;
        const st = await IOUtils.stat(p);
        out[p] = { size: st.size, mtime: st.lastModified };
      } catch (_e) {
        // missing: nothing to keep
      }
    }
    return out;
  }

  function prefAllowed(name, branches) {
    if (KEEP_PREF.some((re) => re.test(name))) return false;
    if (isSecretPref(name)) return false;
    return name.startsWith("extensions.zotero.") || branches.some((b) => name.startsWith(b));
  }

  /** Zotero's settings and each plugin's, as { name: value }, never keys or passwords. */
  function settingsNow(addons) {
    const branches = new Set();
    for (const a of addons) {
      const file = addonFile(a);
      for (const b of prefBranches(declaredPrefs(file))) branches.add(b);
    }
    const list = [...branches];
    const values = prefValues(["extensions.zotero.", ...list], []);
    const out = {};
    for (const [k, v] of Object.entries(values)) {
      if (!Services.prefs.prefHasUserValue(k)) continue;
      if (prefAllowed(k, list)) out[k] = v;
    }
    return { prefs: out, branches: list };
  }

  async function addonsNow() {
    const AM = addonManager();
    return (await AM.getAllAddons()).filter(
      (a) => a.type === "extension" && a.id && a.id !== atlasId && !a.isBuiltin && !a.isSystem,
    );
  }

  async function counts() {
    const q = (sql) => Zotero.DB.valueQueryAsync(sql).catch(() => 0);
    return {
      items: await q(
        "SELECT COUNT(*) FROM items WHERE itemTypeID NOT IN (SELECT itemTypeID FROM itemTypes WHERE typeName IN ('attachment','note','annotation'))",
      ),
      attachments: await q("SELECT COUNT(*) FROM itemAttachments"),
    };
  }

  // -------------------------------------------------------------------------------------------
  // Making a restore point

  async function pointsIn(base) {
    const dir = join(base, "points");
    let names = [];
    try {
      names = await IOUtils.getChildren(dir);
    } catch (_e) {
      return [];
    }
    const out = [];
    for (const p of names) {
      if (PathUtils.filename(p).startsWith(".")) continue;
      const m = await readJSON(join(p, "manifest.json"));
      if (m?.format === FORMAT) out.push({ ...m, path: p, name: PathUtils.filename(p) });
    }
    return out.sort((a, b) => b.made - a.made);
  }

  /** This computer's restore points, newest first, with any kept next to Zotero meanwhile. */
  async function points() {
    const list = await pointsIn(home());
    if (root() !== defaultRoot()) {
      for (const p of await pointsIn(home(defaultRoot()))) list.push({ ...p, fallback: true });
      list.sort((a, b) => b.made - a.made);
    }
    return list;
  }

  /** Copy one computer's restore points from one folder to another (files, then each point). */
  async function copyHome(from, to) {
    const list = await pointsIn(from);
    const all = (await blobs(from)).filter((f) => !f.endsWith(".part"));
    const size = (f) => Number(PathUtils.filename(f).split("-")[1]) || 0;
    const bytesTotal =
      all.reduce((n, f) => n + size(f), 0) + list.reduce((n, p) => n + (p.dbSize || 0), 0);
    const space = freeSpace(PathUtils.parent(to));
    if (space < bytesTotal + 50e6) {
      const e = new Error("Not enough space there");
      e.atlas = { code: "space", need: bytesTotal, free: space, folder: PathUtils.parent(to) };
      throw e;
    }
    step({ done: 0, total: all.length + list.length, bytes: 0, bytesTotal });
    let done = 0;
    let bytes = 0;
    for (const f of all) {
      const id = PathUtils.filename(f);
      const dst = blobPath(to, id);
      if (!(await IOUtils.exists(dst))) {
        await IOUtils.makeDirectory(PathUtils.parent(dst), { ignoreExisting: true });
        await put(f, dst);
      }
      done++;
      bytes += size(f);
      step({ done, bytes });
    }
    for (const p of list) {
      const dst = join(to, "points", p.name);
      if (!(await IOUtils.exists(dst))) {
        const tmp = join(to, "points", `.${p.name}`);
        await IOUtils.remove(tmp, { recursive: true, ignoreAbsent: true });
        await IOUtils.makeDirectory(tmp);
        await put(join(p.path, "zotero.sqlite"), join(tmp, "zotero.sqlite"));
        await IOUtils.copy(join(p.path, "manifest.json"), join(tmp, "manifest.json"));
        await IOUtils.move(tmp, dst);
      }
      done++;
      bytes += p.dbSize || 0;
      step({ done, bytes });
    }
    return list.length;
  }

  /**
   * The chosen folder is back (drive plugged in, cloud app running): move points kept next to
   * Zotero meanwhile into it. Returns how many moved; 0 when there was nothing to do.
   */
  async function gather() {
    const r = root();
    if (r === defaultRoot()) return 0;
    const from = home(defaultRoot());
    if (!(await pointsIn(from)).length || !(await usable(r))) return 0;
    return run("move", "Moving restore points to your backup folder", async () => {
      await ensureHome(r);
      const n = await copyHome(from, home(r));
      await prune(home(r));
      await IOUtils.remove(from, { recursive: true, ignoreAbsent: true });
      return n;
    });
  }

  /**
   * Make a restore point. reason: { kind: "first"|"daily"|"manual"|"install"|"update"|
   * "before-restore", plugin?: { id, name, version, from } }.
   */
  function makePoint(reason) {
    const label =
      reason.kind === "install"
        ? `Saving a restore point before installing ${reason.plugin?.name || "a plugin"}`
        : reason.kind === "update"
          ? `Saving a restore point before updating ${reason.plugin?.name || "a plugin"}`
          : reason.kind === "first"
            ? "Making your first full backup"
            : "Saving a restore point";
    return run("point", label, () => makePointNow(reason));
  }

  async function makePointNow(reason, { into, protect } = {}) {
    let r = into || root();
    let fellBack = false;
    if (!(await usable(r))) {
      // The chosen folder isn't there (a drive unplugged, a cloud app not running): keep this
      // point next to the data folder for now, and say so.
      if (r === defaultRoot() || !(await usable(defaultRoot()))) {
        throw new Error(`The backup folder can't be written to: ${r}`);
      }
      r = defaultRoot();
      fellBack = true;
    }
    await ensureHome(r);
    const base = home(r);
    const made = Date.now();
    const what =
      reason.kind === "install"
        ? `before installing ${reason.plugin?.name}`
        : reason.kind === "update"
          ? `before updating ${reason.plugin?.name}`
          : reason.kind === "before-restore"
            ? "before restoring"
            : reason.kind;
    let name = `${stamp(made)} ${safeName(what)}`;
    for (let n = 2; await IOUtils.exists(join(base, "points", name)); n++) {
      name = `${stamp(made)} ${safeName(what)} ${n}`;
    }
    const tmpDir = join(base, "points", `.${name}`);
    await IOUtils.remove(tmpDir, { recursive: true, ignoreAbsent: true });
    await IOUtils.makeDirectory(tmpDir);

    step({ text: busy?.text, phase: "Looking for changed files" });
    const data = Zotero.DataDirectory.dir;
    const files = await dataFiles(r);
    const linked = await linkedFiles();
    const addons = await addonsNow();
    const plugins = [];
    const pluginFiles = {};
    for (const a of addons) {
      const f = addonFile(a);
      let fileRel = null;
      if (f?.exists()) {
        fileRel = `plugin:${a.id}`;
        pluginFiles[fileRel] = { path: f.path, size: f.fileSize, mtime: f.lastModifiedTime };
      }
      plugins.push({
        id: a.id,
        name: a.name || a.id,
        version: a.version || "",
        active: Boolean(a.isActive),
        userDisabled: Boolean(a.userDisabled),
        file: fileRel,
      });
    }

    // Which files aren't stored yet.
    const dbs = [];
    for (const rel of Object.keys(files)) {
      if (!isDb(rel) || isDbSide(rel)) continue;
      const w = files[`${rel}-wal`];
      if (w) {
        files[rel] = {
          size: files[rel].size + w.size,
          mtime: Math.max(files[rel].mtime, w.mtime),
        };
      }
      dbs.push(rel);
    }
    for (const rel of Object.keys(files)) if (isDbSide(rel)) delete files[rel];
    const all = [];
    for (const [rel, m] of Object.entries(files))
      all.push({ rel, src: join(data, ...relParts(rel)), ...m, db: dbs.includes(rel) });
    for (const [abs, m] of Object.entries(linked))
      all.push({ rel: `linked:${abs}`, src: abs, ...m });
    for (const [rel, m] of Object.entries(pluginFiles))
      all.push({ rel, src: m.path, size: m.size, mtime: m.mtime });
    const todo = [];
    let bytesTotal = 0;
    for (const f of all) {
      f.id = idOf(f.rel, f.size, f.mtime);
      if (!(await IOUtils.exists(blobPath(base, f.id)))) {
        todo.push(f);
        bytesTotal += f.size;
      }
    }

    // The database first: Zotero's own backup, made with its connection closed for a moment.
    step({ phase: "Copying your library", done: 0, total: todo.length, bytes: 0, bytesTotal });
    const dbFile = join(data, "zotero.sqlite");
    const dbSize = (await IOUtils.stat(dbFile)).size;
    const space = freeSpace(r);
    const need = (await clonesInto(r)) ? dbSize : bytesTotal + dbSize;
    if (space < need + 50e6) {
      await IOUtils.remove(tmpDir, { recursive: true, ignoreAbsent: true });
      const e = new Error("Not enough space for the backup");
      e.atlas = { code: "space", need, free: space, folder: r };
      throw e;
    }
    const bak = `${dbFile}.${DB_SUFFIX}.bak`;
    await IOUtils.remove(bak, { ignoreAbsent: true });
    let ok;
    if (Zotero.DB.backUpDatabase)
      ok = await Zotero.DB.backUpDatabase({ suffix: DB_SUFFIX, force: true, online: false });
    else ok = await Zotero.DB.backupDatabase(DB_SUFFIX, true);
    if (!ok || !(await IOUtils.exists(bak)))
      throw new Error("Zotero couldn't back up its database");
    await IOUtils.move(bak, join(tmpDir, "zotero.sqlite"));

    // Then every file not stored yet.
    let bytes = 0;
    let done = 0;
    let clones = 0;
    const missed = [];
    for (const f of todo) {
      const dst = blobPath(base, f.id);
      try {
        await IOUtils.makeDirectory(PathUtils.parent(dst), { ignoreExisting: true });
        if (f.db && (await snapshotDb(f.src, `${dst}.part`))) {
          await IOUtils.move(`${dst}.part`, dst);
        } else if (await put(f.src, dst)) clones++;
      } catch (e) {
        await IOUtils.remove(`${dst}.part`, { ignoreAbsent: true }).catch(() => {});
        // A file that went away while we looked is simply not in this point. One that can't be
        // read (another program holds it, on Windows) is left out and listed, so a restore
        // leaves it alone; many such files mean something else is wrong.
        const gone = !(await IOUtils.exists(f.src));
        if (!gone) {
          if (missed.length >= 20) throw e;
          missed.push(f.rel);
          Zotero.debug(`Zotero Atlas: couldn't keep ${f.src}: ${e}`);
        }
        if (f.rel.startsWith("linked:")) delete linked[f.rel.slice(7)];
        else if (f.rel.startsWith("plugin:")) pluginFiles[f.rel].missing = true;
        else delete files[f.rel];
      }
      bytes += f.size;
      done++;
      step({ done, bytes });
    }

    const manifest = {
      format: FORMAT,
      made,
      reason,
      atlas: deps.version(),
      zotero: Zotero.version,
      os: Services.appinfo.OS,
      computer: computer(),
      dataDir: data,
      files: Object.fromEntries(
        Object.entries(files).map(([rel, m]) => [
          rel,
          [idOf(rel, m.size, m.mtime), m.size, m.mtime],
        ]),
      ),
      linked: Object.fromEntries(
        Object.entries(linked).map(([abs, m]) => [
          abs,
          [idOf(`linked:${abs}`, m.size, m.mtime), m.size, m.mtime],
        ]),
      ),
      plugins: plugins.map((p) => ({
        ...p,
        blob:
          p.file && !pluginFiles[p.file].missing
            ? idOf(p.file, pluginFiles[p.file].size, pluginFiles[p.file].mtime)
            : null,
      })),
      ...settingsNow(addons),
      counts: {
        ...(await counts()),
        files: Object.keys(files).length + Object.keys(linked).length,
      },
      dbs,
      missed,
      dbSize,
      newBytes: bytesTotal,
      cloned: clones > 0,
    };
    await writeJSON(join(tmpDir, "manifest.json"), manifest);
    await IOUtils.move(tmpDir, join(base, "points", name));
    await prune(base, protect);
    step({ final: true });
    return {
      name,
      path: join(base, "points", name),
      made,
      fellBack,
      root: r,
      newBytes: bytesTotal,
      files: done,
      missed,
    };
  }

  /**
   * Keep 30 days and at most 10 points (always the newest, and `protect`, a point being restored
   * from), then drop files no point uses and anything an interrupted run left behind.
   */
  async function prune(base, protect) {
    const list = await pointsIn(base);
    const cutoff = Date.now() - KEEP_DAYS * 86400e3;
    const keep = list.filter(
      (p, i) => i === 0 || p.path === protect || (i < KEEP_MAX && p.made >= cutoff),
    );
    for (const p of list) {
      if (!keep.includes(p)) await IOUtils.remove(p.path, { recursive: true, ignoreAbsent: true });
    }
    for (const p of await IOUtils.getChildren(join(base, "points")).catch(() => [])) {
      if (PathUtils.filename(p).startsWith(".")) {
        await IOUtils.remove(p, { recursive: true, ignoreAbsent: true }).catch(() => {});
      }
    }
    // A point that can't be read (still downloading from the cloud, or from a newer Atlas) may
    // use any file: then no file is removed.
    const dirs = (await IOUtils.getChildren(join(base, "points")).catch(() => [])).filter(
      (p) => !PathUtils.filename(p).startsWith("."),
    );
    if (dirs.length > keep.length) return sizeOf(base);
    const used = new Set();
    for (const p of keep) {
      for (const v of Object.values(p.files || {})) used.add(v[0]);
      for (const v of Object.values(p.linked || {})) used.add(v[0]);
      for (const pl of p.plugins || []) if (pl.blob) used.add(pl.blob);
    }
    for (const f of await blobs(base)) {
      if (!used.has(PathUtils.filename(f))) await IOUtils.remove(f, { ignoreAbsent: true });
    }
    return sizeOf(base);
  }

  async function blobs(base) {
    const out = [];
    for (const sub of await IOUtils.getChildren(join(base, "files")).catch(() => [])) {
      for (const f of await IOUtils.getChildren(sub).catch(() => [])) out.push(f);
    }
    return out;
  }

  /** Space the restore points take (as if no file were a clone): stored files and libraries. */
  async function sizeOf(base) {
    let size = 0;
    for (const f of await blobs(base)) {
      const id = PathUtils.filename(f);
      size += id.endsWith(".part") ? 0 : Number(id.split("-")[1]) || 0;
    }
    for (const p of await pointsIn(base)) size += p.dbSize || 0;
    return size;
  }

  // -------------------------------------------------------------------------------------------
  // Restoring

  const markerPath = () => join(profileDir(), MARKER);

  async function marker() {
    return readJSON(markerPath());
  }

  /**
   * Put Zotero back to a restore point. `point` is a path from points() (or from another
   * computer's folder, for a new computer). ask({ file, error }) answers "retry" or "skip" when a
   * file can't be replaced (open in another program on Windows). Ends by restarting Zotero.
   */
  function restore(pointPath, { ask, culprit, newComputer } = {}) {
    return run("restore", "Restoring Zotero", () =>
      restoreNow(pointPath, { ask, culprit, newComputer }),
    );
  }

  async function restoreNow(pointPath, { ask, culprit, newComputer, resumed } = {}) {
    const m = await readJSON(join(pointPath, "manifest.json"));
    if (m?.format !== FORMAT) throw new Error("This restore point can't be read");
    if (Services.vc.compare(Zotero.version, m.zotero) < 0) {
      const e = new Error(`This restore point was made with Zotero ${m.zotero}`);
      e.atlas = { code: "newer", zotero: m.zotero };
      throw e;
    }
    const base = PathUtils.parent(PathUtils.parent(pointPath));
    // A point in a cloud folder can reach another computer before all of its files do: check
    // before anything is changed. (A restore resumed after a restart is past that.)
    if (!resumed) {
      step({ phase: "Checking the restore point" });
      const short = await notHere(m, pointPath, base);
      if (short) {
        const e = new Error(`${short} of this restore point's files aren't here yet`);
        e.atlas = { code: "incomplete", missing: short };
        throw e;
      }
    }
    const syncOn = Boolean(
      Zotero.Sync?.Data?.Local?.getAPIKey && (await Zotero.Sync.Data.Local.getAPIKey()),
    );
    let mk = (resumed && (await marker())) || null;
    if (!mk) {
      mk = {
        point: pointPath,
        label: m.made,
        phase: "start",
        autoSync: Zotero.Prefs.get("sync.autoSync"),
        sync: syncOn && !newComputer,
        culprit: culprit || null,
        newComputer: Boolean(newComputer),
        at: Date.now(),
        attempts: 0,
      };
    }
    newComputer = mk.newComputer;
    mk.attempts = (mk.attempts || 0) + 1;
    await writeJSON(markerPath(), mk);

    // 1. Sync off, and wait for one that's running.
    step({ phase: "Stopping sync" });
    Zotero.Prefs.set("sync.autoSync", false);
    try {
      if (Zotero.Sync.Runner.syncInProgress) Zotero.Sync.Runner.stop();
      for (let i = 0; i < 60 && Zotero.Sync.Runner.syncInProgress; i++)
        await new Promise((r) => setTimeout(r, 500));
    } catch (_e) {
      // no sync
    }

    // 2. Keep Zotero as it is now, so the restore can be undone.
    if (!mk.before) {
      step({ phase: "Keeping your library as it is now, so you can undo" });
      const b = await makePointNow(
        { kind: "before-restore", target: m.made },
        { into: PathUtils.parent(base), protect: pointPath },
      );
      mk.before = b.path;
      mk.phase = "files";
      await writeJSON(markerPath(), mk);
    }

    // 3. Plugins off, so none writes its own files while they're put back.
    step({ phase: "Turning plugins off" });
    const AM = addonManager();
    const now = await addonsNow();
    // Which were on, written down before any is turned off (a crash may come in between).
    if (!mk.turnedOff) {
      mk.turnedOff = now.filter((a) => a.isActive).map((a) => a.id);
      await writeJSON(markerPath(), mk);
    }
    for (const a of now) {
      if (!a.isActive) continue;
      try {
        await a.disable();
      } catch (e) {
        Zotero.debug(`Zotero Atlas: couldn't turn off ${a.id}: ${e}`);
      }
    }

    // 4. Files: put back what differs, remove what's new (it's in the point just made).
    const data = Zotero.DataDirectory.dir;
    const current = await dataFiles();
    const want = m.files || {};
    const jobs = [];
    const later = [];
    for (const [rel, [id, size, mtime]] of Object.entries(want)) {
      const job = { src: blobPath(base, id), dst: join(data, ...relParts(rel)), size, mtime, rel };
      if (isDb(rel)) {
        later.push(job);
        continue;
      }
      const c = current[rel];
      if (c && c.size === size && c.mtime === mtime) continue;
      jobs.push(job);
    }
    const cur = await linkedFiles().catch(() => ({}));
    const linkedLeft = [];
    for (const [abs, [id, size, mtime]] of Object.entries(m.linked || {})) {
      // On another computer, only where the folder exists: its paths may mean nothing here.
      if (newComputer && !(await IOUtils.exists(PathUtils.parent(abs)))) {
        linkedLeft.push(abs);
        continue;
      }
      let c = cur[abs];
      if (!c) {
        try {
          const st = await IOUtils.stat(abs);
          c = { size: st.size, mtime: st.lastModified };
        } catch (_e) {
          c = null;
        }
      }
      if (c && c.size === size && c.mtime === mtime) continue;
      jobs.push({ src: blobPath(base, id), dst: abs, size, mtime, rel: abs, linked: true });
    }
    // Not in the point: new since (removed), unless the point couldn't read it then.
    const missed = new Set(m.missed || []);
    const extra = Object.keys(current).filter(
      (rel) => !want[rel] && !missed.has(rel) && !isDb(rel) && !isDbSide(rel),
    );
    const extraLater = Object.keys(current).filter(
      (rel) =>
        !want[rel] &&
        !missed.has(rel.replace(/-(wal|shm|journal)$/, "")) &&
        (isDb(rel) || isDbSide(rel)),
    );
    const bytesTotal = jobs.reduce((n, j) => n + j.size, 0);
    step({
      phase: `Putting back ${jobs.length} file${jobs.length === 1 ? "" : "s"}`,
      done: 0,
      total: jobs.length,
      bytes: 0,
      bytesTotal,
    });
    let bytes = 0;
    let done = 0;
    const skipped = [];
    const putBack = async (j) => {
      for (;;) {
        try {
          await IOUtils.makeDirectory(PathUtils.parent(j.dst), { ignoreExisting: true });
          await put(j.src, j.dst);
          await IOUtils.setModificationTime(j.dst, j.mtime).catch(() => {});
          return;
        } catch (e) {
          const answer = ask ? await ask({ file: j.dst, error: String(e) }) : "skip";
          if (answer === "retry") continue;
          skipped.push(j.dst);
          return;
        }
      }
    };
    for (const j of jobs) {
      await putBack(j);
      bytes += j.size;
      done++;
      step({ done, bytes });
    }
    for (const rel of extra) {
      await IOUtils.remove(join(data, ...relParts(rel)), { ignoreAbsent: true }).catch((e) =>
        Zotero.debug(`Zotero Atlas: couldn't remove ${rel}: ${e}`),
      );
    }

    // 5. Settings: as they were, except keys and passwords, which stay as they are now.
    step({ phase: "Putting back settings" });
    applyPrefs(m);

    // 6. Plugins: as they were (versions from the point's own files); newer ones stay off.
    step({ phase: "Putting back plugins" });
    const plugins = await restorePlugins(m, base, now, AM);
    mk.enable = plugins.enable;
    mk.skipped = skipped;
    mk.linkedLeft = linkedLeft;
    mk.phase = "database";
    await writeJSON(markerPath(), mk);

    // 7. The library itself: Zotero closes its database, the point's copy takes its place.
    step({ phase: "Putting back items, notes and highlights" });
    const dbFile = join(data, "zotero.sqlite");
    const incoming = `${dbFile}.atlas-restore`;
    await IOUtils.copy(join(pointPath, "zotero.sqlite"), incoming);
    await Zotero.DB.closeDatabase(true);
    try {
      for (const s of ["-wal", "-shm", "-journal"]) {
        await IOUtils.remove(dbFile + s, { ignoreAbsent: true });
      }
      // Plugins' databases, and the full-text index (Zotero rebuilds it for this library).
      for (const rel of extraLater) {
        await IOUtils.remove(join(data, ...relParts(rel)), { ignoreAbsent: true }).catch(() => {});
      }
      for (const j of later) await putBack(j);
      for (const s of ["", "-wal", "-shm", "-journal"]) {
        await IOUtils.remove(join(data, `fulltext.sqlite${s}`), { ignoreAbsent: true });
      }
      await IOUtils.move(incoming, dbFile);
      mk.skipped = skipped;
      mk.phase = "restarted";
      await writeJSON(markerPath(), mk);
    } finally {
      // 8. Restart (also when the swap failed: Zotero can't go on without its database, and the
      // next start tries again).
      step({ phase: "Restarting Zotero", final: true });
      Zotero.Utilities.Internal.quit(true);
    }
    return { restarting: true, skipped };
  }

  function applyPrefs(m) {
    const P = Services.prefs;
    const branches = m.branches || [];
    const want = m.prefs || {};
    // Clear what wasn't set then (in the same branches, never keys and passwords).
    for (const b of ["extensions.zotero.", ...branches]) {
      for (const n of P.getChildList(b)) {
        if (!P.prefHasUserValue(n) || Object.hasOwn(want, n)) continue;
        if (!prefAllowed(n, branches)) continue;
        try {
          P.clearUserPref(n);
        } catch (_e) {
          // locked
        }
      }
    }
    for (const [k, v] of Object.entries(want)) {
      if (!prefAllowed(k, branches)) continue;
      try {
        if (typeof v === "boolean") P.setBoolPref(k, v);
        else if (Number.isInteger(v)) P.setIntPref(k, v);
        else if (typeof v === "string") P.setStringPref(k, v);
      } catch (e) {
        Zotero.debug(`Zotero Atlas: couldn't set ${k}: ${e}`);
      }
    }
  }

  /** How many of the files a point needs aren't in the backup folder (or not whole). */
  async function notHere(m, pointPath, base) {
    // Databases are stored as snapshots, whose size isn't the one listed: only that they're there.
    const need = [[join(pointPath, "zotero.sqlite"), null]];
    for (const [rel, [id, size]] of Object.entries(m.files || {}))
      need.push([blobPath(base, id), isDb(rel) ? null : size]);
    for (const [id, size] of Object.values(m.linked || {})) need.push([blobPath(base, id), size]);
    for (const p of m.plugins || []) if (p.blob) need.push([blobPath(base, p.blob), null]);
    let short = 0;
    for (let i = 0; i < need.length; i += 64) {
      const ok = await Promise.all(
        need.slice(i, i + 64).map(([path, size]) =>
          IOUtils.stat(path).then(
            (st) => size === null || st.size === size,
            () => false,
          ),
        ),
      );
      short += ok.filter((x) => !x).length;
    }
    return short;
  }

  async function restorePlugins(m, base, now, AM) {
    const byId = new Map(now.map((a) => [a.id, a]));
    const enable = [];
    for (const p of m.plugins || []) {
      const have = byId.get(p.id);
      const same = have && have.version === p.version;
      if (!same && p.blob) {
        // Put the version from then back, from the point's own copy of its file.
        try {
          const tmp = join(PathUtils.tempDir, `atlas-restore-${safeName(p.id)}.xpi`);
          await IOUtils.copy(blobPath(base, p.blob), tmp);
          const install = await AM.getInstallForFile(Zotero.File.pathToFile(tmp));
          if (install) {
            deps.allowInstall?.(p.id, p.version);
            await new Promise((resolve) => {
              install.addListener({
                onInstallEnded: resolve,
                onInstallFailed: resolve,
                onInstallCancelled: resolve,
              });
              install.install();
            });
            const fresh = await AM.getAddonByID(p.id);
            if (fresh?.isActive) await fresh.disable();
          }
        } catch (e) {
          Zotero.debug(`Zotero Atlas: couldn't put back ${p.id} ${p.version}: ${e}`);
        }
      }
      if (p.active) enable.push(p.id);
    }
    return { enable };
  }

  /**
   * At startup: finish a restore. After the restart, turn the plugins back on, bring the
   * online library in line (synced users), and put auto-sync back. A restore cut off before the
   * restart starts again where it stopped. onSync(progress) reports the online part.
   */
  async function resume({ onSync, ask } = {}) {
    const mk = await marker();
    if (!mk) return null;
    const AM = addonManager();
    const turnOn = async (ids) => {
      for (const id of ids) {
        try {
          const a = await AM.getAddonByID(id);
          if (a && !a.isActive) await a.enable();
        } catch (e) {
          Zotero.debug(`Zotero Atlas: couldn't turn ${id} back on: ${e}`);
        }
      }
    };
    // "finish": the plugins are back on and only the clean-up was left (Zotero stopped in
    // between): finish it, never restore again.
    if (!["restarted", "sync", "finish"].includes(mk.phase)) {
      if ((mk.attempts || 0) >= 3 || !(await IOUtils.exists(join(mk.point, "manifest.json")))) {
        // Tried three times, or the point is gone (a cloud folder offline): stop, put the plugins
        // back on, and say so. Sync stays off: the library may be part restored; the person
        // chooses (try again, undo, or leave it), and auto-sync comes back with that choice.
        await turnOn(mk.turnedOff || []);
        await IOUtils.remove(markerPath(), { ignoreAbsent: true });
        return {
          done: false,
          failed: true,
          made: mk.label,
          point: mk.point,
          before: mk.before,
          phase: mk.phase,
          autoSync: mk.autoSync,
        };
      }
      // Cut off (Zotero quit or the computer turned off): do it again from the files on.
      return run("restore", "Finishing the restore that was interrupted", () =>
        restoreNow(mk.point, { ask, resumed: true }),
      );
    }
    if (mk.phase === "restarted") {
      await turnOn((mk.enable || []).filter((id) => id !== mk.culprit));
      mk.phase = mk.sync ? "sync" : "finish";
      await writeJSON(markerPath(), mk);
    }
    const result = {
      done: true,
      made: mk.label,
      culprit: mk.culprit,
      online: null,
      skipped: mk.skipped || [],
      linkedLeft: mk.linkedLeft || [],
      // On before the restore and not now: newer than the point, or the one that caused it.
      stayedOff: (mk.turnedOff || []).filter(
        (id) => id === mk.culprit || !(mk.enable || []).includes(id),
      ),
      before: mk.before,
    };
    if (mk.phase === "sync") {
      result.online = await replaceOnline(onSync).catch((e) => ({ ok: false, error: String(e) }));
      if (!result.online.ok) {
        // Not online yet (no connection, the server said no): sync stays off, or the next sync
        // would bring the online copy, with whatever went wrong, back. Tried again next start.
        mk.syncTries = (mk.syncTries || 0) + 1;
        await writeJSON(markerPath(), mk);
        result.syncPending = true;
        return result;
      }
    }
    if (mk.autoSync !== null && mk.autoSync !== undefined) {
      Zotero.Prefs.set("sync.autoSync", mk.autoSync);
    }
    await IOUtils.remove(markerPath(), { ignoreAbsent: true });
    return result;
  }

  /** After a restore whose online part failed: leave the online library as it is, sync again. */
  async function dropSync() {
    const mk = await marker();
    if (!mk || mk.phase !== "sync") return false;
    if (mk.autoSync !== null && mk.autoSync !== undefined) {
      Zotero.Prefs.set("sync.autoSync", mk.autoSync);
    }
    await IOUtils.remove(markerPath(), { ignoreAbsent: true });
    return true;
  }

  /**
   * Zotero's own "Replace Online Library" for My Library: the server takes this computer's.
   * Zotero's sync doesn't throw: errors come through onError, and false means it stopped early.
   */
  async function replaceOnline(onSync) {
    const lib = Zotero.Libraries.userLibraryID;
    const errors = [];
    onSync?.({ phase: "start" });
    const r = await Zotero.Sync.Runner.sync({
      libraries: [lib],
      resetMode: Zotero.Sync.Runner.RESET_MODE_TO_SERVER,
      onError: (e) => errors.push(String(e?.message || e)),
    });
    const ok = r !== false && !errors.length;
    onSync?.({ phase: "done", ok });
    return ok ? { ok: true } : { ok: false, error: errors[0] || "Sync stopped" };
  }

  // -------------------------------------------------------------------------------------------
  // What changed since a restore point

  /** Items added, changed, deleted and moved to the trash since a point, and files that differ. */
  async function changesSince(pointPath) {
    const m = await readJSON(join(pointPath, "manifest.json"));
    if (!m) throw new Error("This restore point can't be read");
    // A copy on this computer: the point may be in a cloud folder.
    const tmp = join(PathUtils.tempDir, `atlas-compare-${Date.now()}.sqlite`);
    await IOUtils.copy(join(pointPath, "zotero.sqlite"), tmp);
    const out = { made: m.made };
    try {
      if (Zotero.DB.waitForTransaction) await Zotero.DB.waitForTransaction("atlas-compare");
      await Zotero.DB.queryAsync("ATTACH DATABASE ? AS rp", [tmp]);
      const q = (sql) => Zotero.DB.columnQueryAsync(sql);
      out.added = await q("SELECT key FROM items WHERE key NOT IN (SELECT key FROM rp.items)");
      out.deleted = await q("SELECT key FROM rp.items WHERE key NOT IN (SELECT key FROM items)");
      out.changed = await q(
        "SELECT I.key FROM items I JOIN rp.items O USING (key) WHERE I.clientDateModified != O.clientDateModified OR I.dateModified != O.dateModified",
      );
      out.trashed = await q(
        "SELECT key FROM items WHERE itemID IN (SELECT itemID FROM deletedItems) AND key NOT IN (SELECT I.key FROM rp.items I JOIN rp.deletedItems USING (itemID))",
      );
      // Titles to show: items gone since are only in the point's copy.
      out.titles = {};
      const titled = async (db, keys) => {
        for (let i = 0; i < keys.length && i < 400; i += 100) {
          const part = keys.slice(i, i + 100);
          const marks = part.map(() => "?").join(",");
          const rows = await Zotero.DB.queryAsync(
            `SELECT I.key AS k, COALESCE((SELECT V.value FROM ${db}itemData D JOIN ${db}itemDataValues V USING (valueID) JOIN ${db}fields F USING (fieldID) WHERE D.itemID=I.itemID AND F.fieldName='title'), (SELECT N.title FROM ${db}itemNotes N WHERE N.itemID=I.itemID), (SELECT A.path FROM ${db}itemAttachments A WHERE A.itemID=I.itemID)) AS t FROM ${db}items I WHERE I.key IN (${marks})`,
            part,
          );
          for (const r of rows || []) out.titles[r.k] = String(r.t || "").replace(/^storage:/, "");
        }
      };
      await titled("rp.", out.deleted);
      await titled("", [...out.added, ...out.changed, ...out.trashed]);
    } finally {
      await Zotero.DB.queryAsync("DETACH DATABASE rp").catch(() => {});
      await IOUtils.remove(tmp, { ignoreAbsent: true });
    }
    const now = await dataFiles();
    const want = m.files || {};
    out.files = {
      missing: Object.keys(want).filter((r) => r.startsWith("storage/") && !now[r]),
      changed: Object.keys(want).filter(
        (r) =>
          r.startsWith("storage/") &&
          now[r] &&
          (now[r].size !== want[r][1] || now[r].mtime !== want[r][2]),
      ),
      added: Object.keys(now).filter((r) => r.startsWith("storage/") && !want[r]),
    };
    return out;
  }

  // -------------------------------------------------------------------------------------------
  // A new computer: restore points made elsewhere

  /** Computers with restore points under a backup folder, newest point first. */
  async function computersIn(folder) {
    const out = [];
    for (const c of await IOUtils.getChildren(folder).catch(() => [])) {
      const list = await pointsIn(c);
      if (list.length) out.push({ name: PathUtils.filename(c), path: c, points: list });
    }
    return out.sort((a, b) => b.points[0].made - a.points[0].made);
  }

  /**
   * Make newRoot the backup folder and bring this computer's restore points there. The old copies
   * are deleted once everything is across (that's what frees space on this computer).
   */
  async function moveTo(newRoot) {
    return run("move", "Moving your backups", async () => {
      if (insideData(newRoot)) {
        const e = new Error("The backup folder can't be inside the Zotero data folder");
        e.atlas = { code: "inside" };
        throw e;
      }
      if (!(await usable(newRoot))) {
        const e = new Error(`Can't write to ${newRoot}`);
        e.atlas = { code: "unwritable", folder: newRoot };
        throw e;
      }
      const from = home();
      await ensureHome(newRoot);
      const to = home(newRoot);
      if (to === from) return { moved: 0 };
      if (to.startsWith(`${from}/`) || to.startsWith(`${from}\\`)) {
        const e = new Error("The new folder is inside the backups themselves");
        e.atlas = { code: "inside" };
        throw e;
      }
      step({ phase: "Copying restore points" });
      const moved = await copyHome(from, to);
      Services.prefs.setStringPref(PREF_DIR, newRoot === defaultRoot() ? "" : newRoot);
      await IOUtils.remove(from, { recursive: true, ignoreAbsent: true }).catch((e) =>
        Zotero.debug(`Zotero Atlas: couldn't remove the old backups: ${e}`),
      );
      return { moved, from, to };
    });
  }

  return {
    root,
    defaultRoot,
    computer,
    home,
    usable,
    cloudFolders,
    points,
    pointsIn,
    computersIn,
    freeSpace,
    gather,
    dropSync,
    makePoint,
    restore,
    resume,
    marker,
    changesSince,
    moveTo,
    setRoot: (r) => Services.prefs.setStringPref(PREF_DIR, !r || r === defaultRoot() ? "" : r),
    insideData,
    busy: () => (busy ? { ...busy } : null),
    idle,
    watch(fn) {
      watchers.add(fn);
      return () => watchers.delete(fn);
    },
    usage: async () => sizeOf(home()),
    close() {
      try {
        cloneLib?.close();
      } catch (_e) {
        // already closed
      }
      cloneLib = null;
      cloneFn = undefined;
    },
    // for tests
    _idOf: idOf,
    _safeName: safeName,
    _stamp: stamp,
    _prefAllowed: prefAllowed,
    _prune: prune,
  };
}
