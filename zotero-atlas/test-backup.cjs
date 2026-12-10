// Offline check of restore points (src/backup.js) on real files in a temporary folder, with
// Zotero's database, sync and the AddonManager mocked:
//   node test-backup.cjs
const vm = require("node:vm");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert");

const backupCode = fs.readFileSync(`${__dirname}/src/backup.js`, "utf8");
const bootCode = fs.readFileSync(`${__dirname}/src/bootstrap.js`, "utf8");

function compare(a, b) {
  const pa = String(a).split(".");
  const pb = String(b).split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = Number(pa[i] ?? 0);
    const y = Number(pb[i] ?? 0);
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

// IOUtils and PathUtils as Firefox has them, on Node's fs. `fail(op, path)` can throw to stand in
// for a locked file or a crash.
function makeIO(t) {
  const hit = (op, p, src) => {
    const f = t.fail?.(op, p, src);
    if (f) throw new Error(f);
  };
  const IOUtils = {
    async readUTF8(p) {
      return fsp.readFile(p, "utf8");
    },
    async writeUTF8(p, s, o = {}) {
      hit("write", p);
      if (o.tmpPath) {
        await fsp.writeFile(o.tmpPath, s);
        await fsp.rename(o.tmpPath, p);
      } else await fsp.writeFile(p, s);
    },
    async exists(p) {
      try {
        await fsp.lstat(p);
        return true;
      } catch (_e) {
        return false;
      }
    },
    async makeDirectory(p, o = {}) {
      hit("mkdir", p);
      try {
        await fsp.mkdir(p, { recursive: o.createAncestors !== false });
      } catch (e) {
        if (!(e.code === "EEXIST" && o.ignoreExisting !== false)) throw e;
      }
    },
    async remove(p, o = {}) {
      hit("remove", p);
      try {
        const st = await fsp.lstat(p);
        if (st.isDirectory()) {
          if (o.recursive) await fsp.rm(p, { recursive: true, force: true });
          else await fsp.rmdir(p);
        } else await fsp.unlink(p);
      } catch (e) {
        if (e.code === "ENOENT" && o.ignoreAbsent !== false) return;
        throw e;
      }
    },
    async getChildren(p) {
      return (await fsp.readdir(p)).map((n) => path.join(p, n));
    },
    async stat(p) {
      const st = await fsp.stat(p);
      return {
        type: st.isDirectory() ? "directory" : st.isFile() ? "regular" : "other",
        size: st.size,
        lastModified: Math.floor(st.mtimeMs),
      };
    },
    async copy(a, b, o = {}) {
      hit("copy", b, a);
      const st = await fsp.stat(a);
      if (st.isDirectory()) {
        if (!o.recursive) throw new Error("copy: a folder needs recursive");
        await fsp.cp(a, b, { recursive: true, preserveTimestamps: true });
      } else await fsp.copyFile(a, b);
    },
    async move(a, b) {
      hit("move", b);
      await fsp.rename(a, b);
    },
    async setModificationTime(p, ms) {
      await fsp.utimes(p, new Date(ms), new Date(ms));
    },
  };
  const PathUtils = {
    join: (...p) => path.join(...p),
    parent: (p) => (path.dirname(p) === p ? null : path.dirname(p)),
    filename: (p) => path.basename(p),
    tempDir: t.tmp,
  };
  return { IOUtils, PathUtils };
}

function makePrefs(t) {
  const P = {
    PREF_INVALID: 0,
    PREF_STRING: 32,
    PREF_INT: 64,
    PREF_BOOL: 128,
    getPrefType: (k) =>
      !(k in t.prefs)
        ? 0
        : typeof t.prefs[k] === "boolean"
          ? 128
          : typeof t.prefs[k] === "number"
            ? 64
            : 32,
    getChildList: (b) => Object.keys(t.prefs).filter((k) => k.startsWith(b)),
    prefHasUserValue: (k) => k in t.prefs,
    clearUserPref: (k) => {
      delete t.prefs[k];
    },
    getBoolPref: (k, d) => (k in t.prefs ? t.prefs[k] : d),
    getIntPref: (k, d) => (k in t.prefs ? t.prefs[k] : d),
    getStringPref: (k, d) => (k in t.prefs ? t.prefs[k] : d),
    setBoolPref: (k, v) => {
      t.prefs[k] = Boolean(v);
    },
    setIntPref: (k, v) => {
      t.prefs[k] = v;
    },
    setStringPref: (k, v) => {
      t.prefs[k] = String(v);
    },
  };
  return P;
}

// A Zotero with a data folder, a profile folder and plugins under a fresh temporary folder.
async function setup(o = {}) {
  const top = await fsp.mkdtemp(path.join(os.tmpdir(), "atlas-backup-test-"));
  const t = {
    top,
    data: path.join(top, "Zotero"),
    profile: path.join(top, "profile"),
    home: path.join(top, "home"),
    tmp: path.join(top, "tmp"),
    prefs: {},
    log: [],
    addons: [],
    synced: [],
    quit: [],
    free: o.free ?? 1e12,
    apiKey: o.apiKey ?? null,
    zotero: o.zotero ?? "10.0.8",
    linked: [],
  };
  for (const d of [t.data, t.profile, t.home, t.tmp, path.join(t.top, "xpi")]) {
    await fsp.mkdir(d, { recursive: true });
  }
  await fsp.writeFile(path.join(t.data, "zotero.sqlite"), "library v1");
  const { IOUtils, PathUtils } = makeIO(t);
  const prefs = makePrefs(t);
  const Services = {
    prefs,
    vc: { compare },
    appinfo: { OS: "Linux" },
    env: { get: () => "" },
    dirsvc: {
      get: (k) => ({ path: k === "ProfD" ? t.profile : k === "Home" ? t.home : t.tmp }),
    },
  };
  const Zotero = {
    get version() {
      return t.zotero;
    },
    debug: (m) => t.log.push(String(m)),
    logError: (e) => t.log.push(`error: ${e}`),
    DataDirectory: { dir: t.data },
    Prefs: {
      get: (k) => t.prefs[`extensions.zotero.${k}`],
      set: (k, v) => {
        t.prefs[`extensions.zotero.${k}`] = v;
      },
    },
    File: {
      pathToFile: (p) => ({
        path: p,
        diskSpaceAvailable: t.free,
        normalize() {
          this.path = fs.realpathSync(this.path);
        },
      }),
    },
    Attachments: { LINK_MODE_LINKED_FILE: 2 },
    Items: {
      getAsync: async (id) => ({ getFilePathAsync: async () => t.linked[id] }),
    },
    DB: {
      // Zotero's own backup: zotero.sqlite.<suffix>.bak next to the database.
      backUpDatabase: async ({ suffix }) => {
        await fsp.copyFile(
          path.join(t.data, "zotero.sqlite"),
          path.join(t.data, `zotero.sqlite.${suffix}.bak`),
        );
        return true;
      },
      columnQueryAsync: async (sql) =>
        /itemAttachments/.test(sql) ? t.linked.map((_p, i) => i) : [],
      valueQueryAsync: async () => 7,
      queryAsync: async () => {},
      closeDatabase: async () => {
        t.log.push("db closed");
      },
    },
    Sync: {
      Data: { Local: { getAPIKey: async () => t.apiKey } },
      Runner: {
        RESET_MODE_TO_SERVER: 2,
        syncInProgress: false,
        stop() {},
        sync: async (opts) => {
          t.synced.push(opts);
        },
      },
    },
    Libraries: { userLibraryID: 1 },
    Utilities: { Internal: { quit: (restart) => t.quit.push(restart) } },
  };

  // Plugins: an .xpi on disk each, a version, on or off, a prefs.js of declared settings.
  const addonObj = (a) => ({
    ...a,
    type: "extension",
    disable: async () => {
      a.isActive = false;
      a.userDisabled = true;
      t.log.push(`off:${a.id}`);
    },
    enable: async () => {
      a.isActive = true;
      a.userDisabled = false;
      t.log.push(`on:${a.id}`);
    },
  });
  t.AM = {
    getAllAddons: async () => [
      addonObj({ id: "atlas@zoteroatlas.com", version: "1.7.0", isActive: true }),
      ...t.addons.map(addonObj),
    ],
    getAddonByID: async (id) => {
      const a = t.addons.find((x) => x.id === id);
      return a ? addonObj(a) : null;
    },
    getInstallForFile: async (file) => {
      const text = await fsp.readFile(file.path, "utf8");
      const [id, version] = text.split(" ");
      const listeners = [];
      return {
        addListener: (l) => listeners.push(l),
        install: async () => {
          let a = t.addons.find((x) => x.id === id);
          if (!a) {
            a = { id, name: id, declared: {} };
            t.addons.push(a);
          }
          a.version = version;
          a.isActive = true;
          a.userDisabled = false;
          a.xpi = path.join(t.top, "xpi", `${id}.xpi`);
          await fsp.writeFile(a.xpi, text);
          t.log.push(`installed:${id}@${version}`);
          for (const l of listeners) l.onInstallEnded?.();
        },
      };
    },
  };
  t.addPlugin = async (id, version, o2 = {}) => {
    const xpi = path.join(t.top, "xpi", `${id}.xpi`);
    await fsp.writeFile(xpi, `${id} ${version}`);
    const old = t.addons.find((x) => x.id === id);
    const a = old || { id, name: o2.name || id };
    Object.assign(a, {
      version,
      isActive: o2.active !== false,
      userDisabled: o2.active === false,
      xpi,
      declared: o2.declared || {},
    });
    if (!old) t.addons.push(a);
    return a;
  };

  // Atlas's own helpers (bootstrap.js) for plugins' settings, run as Zotero would.
  const boot = { Services, Zotero, Components: { interfaces: {}, classes: {} }, ChromeUtils: {} };
  vm.createContext(boot);
  vm.runInContext(bootCode, boot);
  const ctx = {
    Components: { interfaces: { nsIFile: {} }, classes: {} },
    ChromeUtils: {},
  };
  vm.createContext(ctx);
  vm.runInContext(backupCode, ctx);
  t.load = () =>
    ctx.makeBackups({
      Zotero,
      Services,
      IOUtils,
      PathUtils,
      atlasId: "atlas@zoteroatlas.com",
      addonManager: () => t.AM,
      addonFile: (a) => {
        const x = t.addons.find((y) => y.id === a.id);
        if (!x?.xpi) return null;
        return {
          path: x.xpi,
          exists: () => fs.existsSync(x.xpi),
          get fileSize() {
            return fs.statSync(x.xpi).size;
          },
          get lastModifiedTime() {
            return Math.floor(fs.statSync(x.xpi).mtimeMs);
          },
          declared: x.declared,
        };
      },
      declaredPrefs: (file) => file?.declared || {},
      prefBranches: boot.prefBranches,
      prefValues: boot.prefValues,
      isSecretPref: boot.isSecretPref,
      setTimeout,
      version: () => "1.7.0",
      allowInstall: (id, v) => t.log.push(`allow:${id}@${v}`),
    });
  t.b = t.load();
  t.Services = Services;
  t.Zotero = Zotero;
  t.write = async (rel, text, mtime) => {
    const p = path.join(t.data, ...rel.split("/"));
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, text);
    if (mtime) await fsp.utimes(p, new Date(mtime), new Date(mtime));
    return p;
  };
  t.read = (rel) => fsp.readFile(path.join(t.data, ...rel.split("/")), "utf8");
  t.has = (rel) => fs.existsSync(path.join(t.data, ...rel.split("/")));
  t.mtime = (rel) => Math.floor(fs.statSync(path.join(t.data, ...rel.split("/"))).mtimeMs);
  t.cleanup = () => fsp.rm(top, { recursive: true, force: true });
  return t;
}

// A library with PDFs (one with a name in three scripts), a note file, a style, a plugin's own
// files, Zotero's live database files and Atlas's own folder; two plugins with settings.
async function library(t) {
  const old = Date.now() - 3600e3;
  await t.write("storage/AAAA1111/paper.pdf", "%PDF original", old);
  await t.write("storage/BBBB2222/Résumé 論文 📄.pdf", "%PDF unicode", old);
  await t.write("storage/CCCC3333/.zotero-ft-cache", "words", old);
  await t.write("styles/apa.csl", "<style/>", old);
  await t.write("better-notes/note.md", "# note", old);
  await t.write("zotero.sqlite-wal", "live wal");
  await t.write("zotero.sqlite.1.bak", "zotero's backup");
  await t.write("zotero-atlas/state.json", "{}");
  await t.write("logs/x.log", "log");
  await t.write(".DS_Store", "x");
  await t.addPlugin("notes@example.org", "2.0.0", { declared: { "extensions.notes.mode": "a" } });
  await t.addPlugin("off@example.org", "1.0.0", { active: false });
  t.prefs["extensions.zotero.fontSize"] = "1.15";
  t.prefs["extensions.zotero.sync.autoSync"] = true;
  t.prefs["extensions.zotero.sync.server.username"] = "someone";
  t.prefs["extensions.zotero.dataDir"] = t.data;
  t.prefs["extensions.notes.mode"] = "b";
  t.prefs["extensions.notes.apiKey"] = "secret-1";
  t.prefs["extensions.zotero-atlas.updates"] = "hold";
  t.prefs["extensions.other.thing"] = "not ours";
}

const run = async (name, fn) => {
  const t = await setup(fn.opts || {});
  try {
    await fn(t);
  } finally {
    await t.cleanup();
  }
  console.log("ok:", name);
};
const withOpts = (opts, fn) => Object.assign(fn, { opts });
const blobCount = (dir) => {
  let n = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const sub of fs.readdirSync(dir)) n += fs.readdirSync(path.join(dir, sub)).length;
  return n;
};

(async () => {
  await run(
    "names: a file's ID follows its path, size and time; folder names are safe",
    async (t) => {
      const b = t.b;
      assert.equal(b._idOf("a", 1, 2), b._idOf("a", 1, 2));
      assert.notEqual(b._idOf("a", 1, 2), b._idOf("a", 1, 3));
      assert.notEqual(b._idOf("a", 1, 2), b._idOf("b", 1, 2));
      assert.match(b._idOf("storage/x.pdf", 12345, 1), /^[0-9a-f]{16}-12345$/);
      assert.equal(b._safeName('before installing A/B: "x"?'), "before installing A B x");
      assert.match(b._stamp(Date.UTC(2026, 11, 9, 14, 2, 3)), /^2026-12-\d\d \d\d-02-03$/);
      assert.ok(!b._prefAllowed("extensions.zotero.sync.autoSync", []));
      assert.ok(!b._prefAllowed("extensions.zotero.dataDir", []));
      assert.ok(!b._prefAllowed("extensions.zotero-atlas.updates", []));
      assert.ok(!b._prefAllowed("extensions.notes.apiKey", ["extensions.notes."]));
      assert.ok(b._prefAllowed("extensions.notes.mode", ["extensions.notes."]));
      assert.ok(b._prefAllowed("extensions.zotero.fontSize", []));
      assert.ok(!b._prefAllowed("extensions.other.thing", ["extensions.notes."]));
    },
  );

  await run(
    "first point: everything in the data folder, plugins and settings; never live database files, logs, Atlas's own folder or secrets",
    async (t) => {
      await library(t);
      const seen = [];
      t.b.watch((j) => seen.push(j));
      const r = await t.b.makePoint({ kind: "first" });
      assert.equal(r.fellBack, false);
      const root = path.join(t.top, "Zotero Atlas Backups");
      assert.equal(t.b.root(), root);
      assert.ok(fs.existsSync(path.join(root, "How to restore by hand.txt")));
      const list = await t.b.points();
      assert.equal(list.length, 1);
      const m = list[0];
      assert.equal(m.reason.kind, "first");
      assert.equal(m.zotero, "10.0.8");
      assert.deepEqual(Object.keys(m.files).sort(), [
        "better-notes/note.md",
        "storage/AAAA1111/paper.pdf",
        "storage/BBBB2222/Résumé 論文 📄.pdf",
        "storage/CCCC3333/.zotero-ft-cache",
        "styles/apa.csl",
      ]);
      assert.equal(
        await fsp.readFile(path.join(m.path, "zotero.sqlite"), "utf8"),
        "library v1",
        "the library is Zotero's own backup of it",
      );
      assert.ok(!t.has("zotero.sqlite.atlas-point.bak"), "the backup moved into the point");
      assert.deepEqual(
        m.plugins.map((p) => [p.id, p.version, p.active, Boolean(p.blob)]),
        [
          ["notes@example.org", "2.0.0", true, true],
          ["off@example.org", "1.0.0", false, true],
        ],
      );
      assert.deepEqual(m.prefs, {
        "extensions.zotero.fontSize": "1.15",
        "extensions.notes.mode": "b",
      });
      assert.deepEqual(m.branches, ["extensions.notes."]);
      assert.deepEqual(m.counts, { items: 7, attachments: 7, files: 5 });
      assert.equal(blobCount(path.join(t.b.home(), "files")), 7, "5 files and 2 plugins");
      assert.ok(seen.some((j) => j?.text === "Making your first full backup"));
      assert.equal(seen.at(-1), null, "the job ends");
      assert.equal(t.b.busy(), null);
    },
  );

  await run(
    "next point: only what changed is stored again; a point costs what changed",
    async (t) => {
      await library(t);
      await t.b.makePoint({ kind: "first" });
      const before = blobCount(path.join(t.b.home(), "files"));
      await t.write("storage/AAAA1111/paper.pdf", "%PDF with highlights");
      const r = await t.b.makePoint({
        kind: "install",
        plugin: { id: "x@example.org", name: "X Plugin" },
      });
      assert.equal(r.files, 1);
      assert.equal(r.newBytes, "%PDF with highlights".length);
      assert.equal(blobCount(path.join(t.b.home(), "files")), before + 1);
      assert.match(r.name, / before installing X Plugin$/);
      const list = await t.b.points();
      assert.equal(list.length, 2);
      assert.equal(list[0].name, r.name, "newest first");
      const usage = await t.b.usage();
      assert.ok(usage > 0);
    },
  );

  await run(
    "restore: files, settings, plugins and the library as they were; new files go; keys, passwords and sync settings stay; Zotero restarts",
    async (t) => {
      await library(t);
      t.apiKey = "k";
      const p = await t.b.makePoint({ kind: "manual" });
      const pdfTime = t.mtime("storage/AAAA1111/paper.pdf");
      // What a bad plugin (and time) did since.
      await t.write("storage/AAAA1111/paper.pdf", "%PDF overwritten");
      await fsp.rm(path.join(t.data, "storage", "BBBB2222"), { recursive: true });
      await t.write("storage/DDDD4444/new.pdf", "%PDF new");
      await fsp.writeFile(path.join(t.data, "zotero.sqlite"), "library damaged");
      t.prefs["extensions.zotero.fontSize"] = "2";
      t.prefs["extensions.zotero.newThing"] = true;
      t.prefs["extensions.notes.mode"] = "c";
      t.prefs["extensions.notes.apiKey"] = "secret-2";
      t.prefs["extensions.zotero.sync.server.username"] = "someone-else";
      await t.addPlugin("notes@example.org", "3.0.0");
      await t.addPlugin("bad@example.org", "0.1.0");

      const asked = [];
      const r = await t.b.restore(p.path, { ask: async (x) => asked.push(x) && "skip" });
      assert.deepEqual(r, { restarting: true, skipped: [] });
      assert.deepEqual(asked, []);
      assert.deepEqual(t.quit, [true], "Zotero restarts");
      assert.equal(await t.read("zotero.sqlite"), "library v1");
      assert.equal(await t.read("storage/AAAA1111/paper.pdf"), "%PDF original");
      assert.equal(t.mtime("storage/AAAA1111/paper.pdf"), pdfTime, "file sync sees the old time");
      assert.equal(await t.read("storage/BBBB2222/Résumé 論文 📄.pdf"), "%PDF unicode");
      assert.ok(!t.has("storage/DDDD4444/new.pdf"), "a file added since goes");
      assert.ok(t.has("zotero-atlas/state.json"), "Atlas's own folder is left alone");
      assert.ok(!t.has("zotero.sqlite-wal"), "the live journal goes with the old library");
      assert.equal(t.prefs["extensions.zotero.fontSize"], "1.15");
      assert.ok(!("extensions.zotero.newThing" in t.prefs), "a setting made since is cleared");
      assert.equal(t.prefs["extensions.notes.mode"], "b");
      assert.equal(t.prefs["extensions.notes.apiKey"], "secret-2", "keys stay as they are now");
      assert.equal(t.prefs["extensions.zotero.sync.server.username"], "someone-else");
      assert.equal(t.prefs["extensions.zotero.sync.autoSync"], false, "sync off until the end");
      assert.equal(t.prefs["extensions.zotero-atlas.updates"], "hold");
      const notes = t.addons.find((a) => a.id === "notes@example.org");
      assert.equal(notes.version, "2.0.0", "the version from then, from the point's own file");
      assert.equal(notes.isActive, false, "off until Zotero restarts");
      assert.ok(t.log.includes("allow:notes@example.org@2.0.0"), "Atlas lets that install through");
      assert.equal(t.addons.find((a) => a.id === "bad@example.org").isActive, false);
      const mk = await t.b.marker();
      assert.equal(mk.phase, "restarted");
      assert.ok(mk.before, "a point of how things were, to undo");

      // After the restart.
      const synced = [];
      const done = await t.b.resume({ onSync: (s) => synced.push(s.phase) });
      assert.equal(done.done, true);
      assert.deepEqual(done.stayedOff, ["bad@example.org"]);
      assert.equal(notes.isActive, true, "on again, as it was");
      assert.equal(
        t.addons.find((a) => a.id === "off@example.org").isActive,
        false,
        "off, as it was",
      );
      assert.equal(t.synced.length, 1, "the online library is replaced with this one");
      assert.equal(t.synced[0].resetMode, 2);
      assert.deepEqual(t.synced[0].libraries, [1]);
      assert.deepEqual(synced, ["start", "done"]);
      assert.equal(t.prefs["extensions.zotero.sync.autoSync"], true, "auto-sync back on");
      assert.equal(await t.b.marker(), null);
      assert.equal(await t.b.resume(), null, "nothing to do the next time");

      // Undo: the point made just before restoring brings it all back.
      t.quit = [];
      await t.b.restore(done.before, {});
      await t.b.resume({});
      assert.equal(await t.read("zotero.sqlite"), "library damaged");
      assert.equal(await t.read("storage/AAAA1111/paper.pdf"), "%PDF overwritten");
      assert.ok(t.has("storage/DDDD4444/new.pdf"));
      assert.ok(!t.has("storage/BBBB2222/Résumé 論文 📄.pdf"));
      assert.equal(t.prefs["extensions.zotero.fontSize"], "2");
      assert.equal(t.addons.find((a) => a.id === "notes@example.org").version, "3.0.0");
    },
  );

  await run("restore without sync: nothing goes online; auto-sync stays as it was", async (t) => {
    await library(t);
    t.prefs["extensions.zotero.sync.autoSync"] = false;
    const p = await t.b.makePoint({ kind: "manual" });
    await t.b.restore(p.path, {});
    const done = await t.b.resume({});
    assert.equal(done.online, null);
    assert.equal(t.synced.length, 0);
    assert.equal(t.prefs["extensions.zotero.sync.autoSync"], false);
  });

  await run(
    "a file that can't be put back (open elsewhere): try again, or skip and say so",
    async (t) => {
      await library(t);
      const p = await t.b.makePoint({ kind: "manual" });
      await t.write("storage/AAAA1111/paper.pdf", "%PDF changed");
      await t.write("styles/apa.csl", "<changed/>");
      const locked = new Map([
        ["paper.pdf", 1],
        ["apa.csl", 99],
      ]);
      t.fail = (op, p2) => {
        if (op !== "copy" && op !== "move") return null;
        for (const [name, n] of locked) {
          if (p2.includes(name) && p2.includes(t.data) && n > 0) {
            locked.set(name, n - 1);
            return `locked: ${name}`;
          }
        }
        return null;
      };
      const asked = [];
      const r = await t.b.restore(p.path, {
        ask: async ({ file }) => {
          asked.push(path.basename(file));
          return file.endsWith("paper.pdf") ? "retry" : "skip";
        },
      });
      t.fail = null;
      assert.deepEqual(asked, ["paper.pdf", "apa.csl"]);
      assert.equal(await t.read("storage/AAAA1111/paper.pdf"), "%PDF original", "the retry worked");
      assert.deepEqual(
        r.skipped.map((f) => path.basename(f)),
        ["apa.csl"],
      );
      const done = await t.b.resume({});
      assert.deepEqual(
        done.skipped.map((f) => path.basename(f)),
        ["apa.csl"],
      );
    },
  );

  await run(
    "a restore cut off (Zotero quit, power gone) finishes at the next start; three failures and it stops",
    async (t) => {
      await library(t);
      const p = await t.b.makePoint({ kind: "manual" });
      await t.write("storage/AAAA1111/paper.pdf", "%PDF changed");
      await fsp.writeFile(path.join(t.data, "zotero.sqlite"), "library damaged");
      // The power goes while files are being put back.
      t.fail = (op, p2) => (op === "copy" && p2.includes("paper.pdf") ? "power cut" : null);
      // (Throwing from ask() stops the restore where it is, as a crash would.) Restored from
      // Notes's changes: Notes stays off, also when the restore is finished at the next start.
      await assert.rejects(
        t.b.restore(p.path, {
          culprit: "notes@example.org",
          ask: async () => {
            throw new Error("power cut");
          },
        }),
        /power cut/,
      );
      const mk = await t.b.marker();
      assert.ok(mk, "the marker survives");
      assert.notEqual(mk.phase, "restarted");
      t.fail = null;

      // Next start: the restore finishes.
      const r = await t.b.resume({});
      assert.equal(r.restarting, true);
      assert.equal(await t.read("storage/AAAA1111/paper.pdf"), "%PDF original");
      assert.equal(await t.read("zotero.sqlite"), "library v1");
      assert.equal((await t.b.marker()).attempts, 2);
      // Zotero stops again right after the plugins came back on, before the marker was cleared:
      // the next start only finishes, it never restores again.
      const mkFile = path.join(t.profile, "zotero-atlas-restore.json");
      const late = JSON.parse(await fsp.readFile(mkFile, "utf8"));
      assert.equal(late.phase, "restarted");
      for (const a of t.addons)
        if ((late.enable || []).includes(a.id) && a.id !== late.culprit) a.isActive = true;
      assert.equal(late.culprit, "notes@example.org", "the marker keeps which plugin stays off");
      await fsp.writeFile(mkFile, JSON.stringify({ ...late, phase: "finish" }));
      await t.write("storage/AAAA1111/paper.pdf", "%PDF edited after the restore");
      t.quit = [];
      const done = await t.b.resume({});
      assert.equal(done.done, true);
      assert.deepEqual(t.quit, [], "no restart");
      const notes = t.addons.find((a) => a.id === "notes@example.org");
      assert.equal(notes.isActive, false, "Notes stays off");
      assert.ok(done.stayedOff.includes("notes@example.org"));
      notes.isActive = true; // "Turn Notes back on"
      assert.equal(await t.read("storage/AAAA1111/paper.pdf"), "%PDF edited after the restore");
      assert.equal(await t.b.marker(), null);
      // The undo point was made once, the first time.
      const befores = (await t.b.points()).filter((x) => x.reason.kind === "before-restore");
      assert.equal(befores.length, 1);

      // A restore that keeps failing (here, swapping the library in) stops after three tries.
      // Each try ends in a restart: Zotero can't go on with its database closed.
      t.prefs["extensions.zotero.sync.autoSync"] = true;
      t.quit = [];
      const live = path.join(t.data, "zotero.sqlite");
      t.fail = (op, p2) => (op === "move" && p2 === live ? "disk error" : null);
      await assert.rejects(t.b.restore(p.path, {}), /disk error/);
      await assert.rejects(t.b.resume({}), /disk error/);
      await assert.rejects(t.b.resume({}), /disk error/);
      assert.deepEqual(t.quit, [true, true, true]);
      const gaveUp = await t.b.resume({});
      t.fail = null;
      assert.equal(gaveUp.failed, true);
      assert.equal(await t.b.marker(), null);
      assert.equal(t.addons.find((a) => a.id === "notes@example.org").isActive, true, "plugins on");
      // Sync stays off (the library may be half put back) until the person chooses; the result
      // says what to put it back to.
      assert.equal(t.prefs["extensions.zotero.sync.autoSync"], false);
      assert.equal(gaveUp.autoSync, true);
      assert.ok(gaveUp.before);
    },
  );

  await run(
    "online part fails (no connection): sync stays off and it's tried again; or leave the online copy",
    withOpts({ apiKey: "k" }, async (t) => {
      await library(t);
      const p = await t.b.makePoint({ kind: "manual" });
      await t.b.restore(p.path, {});
      const sync = t.Zotero.Sync.Runner.sync;
      // Zotero's sync doesn't throw: it reports errors through onError.
      t.Zotero.Sync.Runner.sync = async (o) => {
        o.onError(new Error("The connection timed out"));
      };
      const r1 = await t.b.resume({});
      assert.equal(r1.syncPending, true);
      assert.equal(r1.online.error, "The connection timed out");
      assert.equal(t.prefs["extensions.zotero.sync.autoSync"], false);
      assert.equal((await t.b.marker()).phase, "sync");
      // Stopped early (a different account, or cancelled): false, also not done.
      t.Zotero.Sync.Runner.sync = async () => false;
      assert.equal((await t.b.resume({})).syncPending, true);
      // Plugins went on once, at the first start.
      assert.equal(t.log.filter((l) => l === "on:notes@example.org").length, 1);
      // Next start, connected.
      t.Zotero.Sync.Runner.sync = sync;
      const r3 = await t.b.resume({});
      assert.equal(r3.online.ok, true);
      assert.equal(r3.syncPending, undefined);
      assert.equal(t.prefs["extensions.zotero.sync.autoSync"], true);
      assert.equal(await t.b.marker(), null);

      // Or: leave the online library as it is.
      await t.b.restore(p.path, {});
      t.Zotero.Sync.Runner.sync = async () => false;
      await t.b.resume({});
      assert.equal(await t.b.dropSync(), true);
      assert.equal(t.prefs["extensions.zotero.sync.autoSync"], true);
      assert.equal(await t.b.marker(), null);
    }),
  );

  await run(
    "a new computer's restore cut off: still a new computer's restore after the restart",
    async (t) => {
      await library(t);
      t.apiKey = "k";
      const p = await t.b.makePoint({ kind: "manual" });
      t.fail = (op, p2) => (op === "copy" && p2.includes("paper.pdf") ? "power cut" : null);
      await t.write("storage/AAAA1111/paper.pdf", "%PDF changed");
      await assert.rejects(
        t.b.restore(p.path, {
          newComputer: true,
          ask: async () => {
            throw new Error("power cut");
          },
        }),
      );
      t.fail = null;
      assert.equal((await t.b.marker()).newComputer, true);
      assert.equal((await t.b.marker()).sync, false);
      await t.b.resume({});
      await t.b.resume({});
      assert.equal(t.synced.length, 0, "a new computer never replaces the online library");
    },
  );

  await run(
    "keeping: 30 days and 10 points, always the newest and the one being restored",
    async (t) => {
      await library(t);
      const day = 86400e3;
      // Ten points (made at once), then dated 40, 37, ... 13 days ago; each has a file of its own.
      const made = [];
      for (let i = 0; i < 10; i++) {
        await t.write(`storage/P${i}/f.pdf`, `pdf ${i}`, Date.now() - 3600e3);
        made.push(await t.b.makePoint({ kind: "manual" }));
      }
      for (const [i, r] of made.entries()) {
        const mf = path.join(r.path, "manifest.json");
        const m = JSON.parse(await fsp.readFile(mf, "utf8"));
        m.made = Date.now() - (40 - i * 3) * day;
        await fsp.writeFile(mf, JSON.stringify(m));
      }
      await fsp.mkdir(path.join(t.b.home(), "points", ".unfinished"), { recursive: true });
      const oldest = made[0];
      await t.b._prune(t.b.home(), oldest.path);
      let list = await t.b.points();
      assert.ok(
        list.some((p) => p.path === oldest.path),
        "the one being restored stays",
      );
      assert.equal(list.length, 7, "that one, and the six within 30 days");
      assert.ok(!fs.existsSync(path.join(t.b.home(), "points", ".unfinished")));
      await t.b._prune(t.b.home());
      list = await t.b.points();
      assert.equal(list.length, 6, "28 to 13 days old");
      assert.ok(!list.some((p) => p.path === made[3].path));
      // Files only old points used are gone; every file a kept point lists is there.
      const used = new Set();
      for (const p of list) {
        for (const v of Object.values(p.files)) used.add(v[0]);
        for (const pl of p.plugins) if (pl.blob) used.add(pl.blob);
      }
      const files = path.join(t.b.home(), "files");
      const stored = new Set(
        fs.readdirSync(files).flatMap((s) => fs.readdirSync(path.join(files, s))),
      );
      assert.deepEqual([...stored].sort(), [...used].sort());
      // Over 10 recent points: the 10 newest.
      for (let i = 0; i < 12; i++) await t.b.makePoint({ kind: "manual" });
      assert.equal((await t.b.points()).length, 10);
    },
  );

  await run(
    "a point that can't be read (still downloading from the cloud): no file is removed",
    async (t) => {
      await library(t);
      const first = await t.b.makePoint({ kind: "manual" });
      await t.write("storage/AAAA1111/paper.pdf", "%PDF v2");
      await t.b.makePoint({ kind: "manual" });
      const files = path.join(t.b.home(), "files");
      const before = blobCount(files);
      // The first point's manifest is a cloud placeholder now; the second point is pruned away.
      await fsp.writeFile(path.join(first.path, "manifest.json"), "");
      const second = (await t.b.points())[0];
      await fsp.rm(second.path, { recursive: true });
      await t.write("storage/AAAA1111/paper.pdf", "%PDF v3");
      await t.b.makePoint({ kind: "manual" });
      assert.ok(blobCount(files) >= before, "the unreadable point's files are all still there");
      await fsp.writeFile(path.join(first.path, "manifest.json"), "{}");
      assert.equal((await t.b.points()).length, 1);
    },
  );

  await run("the hand-restore note is rewritten when its text changes", async (t) => {
    await library(t);
    await t.b.makePoint({ kind: "manual" });
    const note = path.join(t.b.root(), "How to restore by hand.txt");
    await fsp.writeFile(note, "an old text");
    await t.b.makePoint({ kind: "manual" });
    const text = await fsp.readFile(note, "utf8");
    assert.match(text, /hold Shift \(Windows\) or\n {3}Option \(Mac\)/);
    assert.match(text, /Restart in Troubleshooting Mode/);
  });

  await run(
    "databases: plugins' own as snapshots without their journals, put back once Zotero's is closed; the full-text index never kept, and dropped on restore",
    async (t) => {
      await library(t);
      await t.write("better-bibtex.sqlite", "bbt db v1");
      await t.write("better-bibtex.sqlite-wal", "bbt wal 1");
      await t.write("better-bibtex.sqlite-shm", "shm");
      await t.write("fulltext.sqlite", "index");
      await t.write("fulltext.sqlite-wal", "index wal");
      await t.write("storage/EEEE5555/thesis.bak", "a user's file that ends in .bak");
      await t.write("storage/EEEE5555/zotero.sqlite", "a user's attachment with that name");
      const p = await t.b.makePoint({ kind: "manual" });
      const m = (await t.b.points())[0];
      const names = Object.keys(m.files);
      assert.ok(names.includes("better-bibtex.sqlite"));
      assert.ok(!names.some((n) => /sqlite-(wal|shm)$/.test(n)), "no journals");
      assert.ok(!names.some((n) => n.startsWith("fulltext")), "no full-text index");
      assert.ok(
        names.includes("storage/EEEE5555/thesis.bak"),
        "only Zotero's own .bak files are skipped",
      );
      assert.ok(names.includes("storage/EEEE5555/zotero.sqlite"));
      assert.deepEqual(m.dbs, ["better-bibtex.sqlite", "storage/EEEE5555/zotero.sqlite"]);
      // A change only in the journal is a new version of the database.
      const id1 = m.files["better-bibtex.sqlite"][0];
      await t.write("better-bibtex.sqlite-wal", "bbt wal 2, longer");
      await t.b.makePoint({ kind: "manual" });
      const id2 = (await t.b.points())[0].files["better-bibtex.sqlite"][0];
      assert.notEqual(id1, id2);

      // Restore the first point: databases go back after Zotero's database is closed.
      await t.write("better-bibtex.sqlite", "bbt db v2");
      let closed = false;
      const close = t.Zotero.DB.closeDatabase;
      t.Zotero.DB.closeDatabase = async () => {
        closed = true;
        return close();
      };
      const order = [];
      t.fail = (op, p2) => {
        if ((op === "copy" || op === "move") && p2.includes("better-bibtex.sqlite")) {
          order.push(closed ? "after" : "before");
        }
        return null;
      };
      await t.b.restore(p.path, {});
      t.fail = null;
      assert.ok(order.length && order.every((o) => o === "after"), order.join());
      assert.equal(await t.read("better-bibtex.sqlite"), "bbt db v1");
      assert.ok(!t.has("better-bibtex.sqlite-wal"), "the journal of the other version is gone");
      assert.ok(!t.has("better-bibtex.sqlite-shm"));
      assert.ok(!t.has("fulltext.sqlite"), "Zotero rebuilds the index for this library");
      assert.ok(!t.has("fulltext.sqlite-wal"));
      assert.equal(await t.read("storage/EEEE5555/thesis.bak"), "a user's file that ends in .bak");
      await t.b.resume({});
    },
  );

  await run(
    "a file another program holds (can't be read): left out of the point and left alone by a restore",
    async (t) => {
      await library(t);
      const io = t.b;
      // Reading paper.pdf into the backup fails, as with a file held with no sharing.
      t.fail = (op, dst, src) =>
        op === "copy" && src?.endsWith("paper.pdf") && dst.includes(`${path.sep}files${path.sep}`)
          ? "sharing violation"
          : null;
      const r = await io.makePoint({ kind: "manual" });
      t.fail = null;
      assert.deepEqual(r.missed, ["storage/AAAA1111/paper.pdf"]);
      const m = (await io.points())[0];
      assert.ok(!m.files["storage/AAAA1111/paper.pdf"]);
      assert.deepEqual(m.missed, ["storage/AAAA1111/paper.pdf"]);
      await io.restore(m.path, {});
      assert.equal(
        await t.read("storage/AAAA1111/paper.pdf"),
        "%PDF original",
        "not deleted as new",
      );
      await io.resume({});
    },
  );

  await run(
    "no space: the point isn't made, nothing half-made is left, and the reason says how much",
    withOpts({ free: 1000 }, async (t) => {
      await library(t);
      await t.write("storage/BIG/big.pdf", "x".repeat(5000));
      const e = await t.b.makePoint({ kind: "first" }).catch((x) => x);
      assert.equal(e.atlas.code, "space");
      assert.ok(e.atlas.need >= 5000);
      assert.equal(e.atlas.free, 1000);
      assert.deepEqual(fs.readdirSync(path.join(t.b.home(), "points")), []);
      assert.ok(!t.has("zotero.sqlite.atlas-point.bak"));
    }),
  );

  await run(
    "the chosen folder isn't there (drive unplugged): the point goes next to Zotero, and says so",
    async (t) => {
      await library(t);
      const gone = path.join(t.top, "unplugged-drive");
      await fsp.writeFile(gone, "a file where the folder should be");
      t.b.setRoot(path.join(gone, "Backups"));
      const r = await t.b.makePoint({ kind: "daily" });
      assert.equal(r.fellBack, true);
      assert.equal(r.root, t.b.defaultRoot());
      assert.equal(t.b.root(), path.join(gone, "Backups"), "the choice stays for when it's back");
      const listed = await t.b.points();
      assert.equal(listed.length, 1, "the point kept meanwhile is listed");
      assert.equal(listed[0].fallback, true);
      assert.equal(await t.b.gather(), 0, "still away: nothing to move");
      // The drive is back: the points kept meanwhile move there.
      await fsp.rm(gone);
      await fsp.mkdir(gone);
      assert.equal(await t.b.gather(), 1);
      const moved = await t.b.points();
      assert.equal(moved.length, 1);
      assert.equal(moved[0].fallback, undefined);
      assert.ok(moved[0].path.startsWith(path.join(gone, "Backups")));
      assert.ok(!fs.existsSync(t.b.home(t.b.defaultRoot())));
      // A restore from there works.
      await t.write("storage/AAAA1111/paper.pdf", "%PDF changed");
      await t.b.restore(moved[0].path, {});
      assert.equal(await t.read("storage/AAAA1111/paper.pdf"), "%PDF original");
      await t.b.resume({});
      await fsp.rm(gone, { recursive: true });
      await fsp.writeFile(gone, "away again");
      // Both gone: an error, not a silent skip.
      t.b.setRoot(path.join(gone, "Backups"));
      t.Zotero.DataDirectory.dir = path.join(gone, "Zotero");
      await assert.rejects(t.b.makePoint({ kind: "daily" }));
      t.Zotero.DataDirectory.dir = t.data;
    },
  );

  await run(
    "moving backups to another folder (a cloud folder): everything copied, then the old copy freed",
    async (t) => {
      await library(t);
      await t.b.makePoint({ kind: "first" });
      await t.write("storage/AAAA1111/paper.pdf", "%PDF v2");
      await t.b.makePoint({ kind: "manual" });
      const oldHome = t.b.home();
      const drive = path.join(t.home, "Library", "CloudStorage", "GoogleDrive-a@b.c", "My Drive");
      await fsp.mkdir(drive, { recursive: true });
      // Drive for desktop also puts a shortcut to the account folder in the home folder.
      await fsp.symlink(path.dirname(drive), path.join(t.home, "Google Drive"));
      const found = await t.b.cloudFolders();
      assert.deepEqual(found, [{ name: "Google Drive", path: drive }], "one entry, in My Drive");
      const second = path.join(t.home, "Library", "CloudStorage", "GoogleDrive-x@y.z", "My Drive");
      await fsp.mkdir(second, { recursive: true });
      assert.deepEqual(
        (await t.b.cloudFolders()).map((f) => f.name),
        ["Google Drive (a@b.c)", "Google Drive (x@y.z)"],
      );
      await fsp.rm(path.dirname(second), { recursive: true });
      const target = path.join(drive, "Zotero Atlas Backups");
      const r = await t.b.moveTo(target);
      assert.equal(r.moved, 2);
      assert.equal(t.b.root(), target);
      assert.ok(!fs.existsSync(oldHome), "the old copy is gone");
      const list = await t.b.points();
      assert.equal(list.length, 2);
      assert.ok(fs.existsSync(path.join(target, "How to restore by hand.txt")));
      // A restore from the new place works.
      await t.write("storage/AAAA1111/paper.pdf", "%PDF v3");
      await t.b.restore(list[1].path, {});
      assert.equal(await t.read("storage/AAAA1111/paper.pdf"), "%PDF original");
      await t.b.resume({});
      // Not inside the Zotero data folder, and not inside the backups themselves.
      assert.equal(
        (await t.b.moveTo(path.join(t.data, "bk")).catch((e) => e)).atlas.code,
        "inside",
      );
      assert.equal(
        (await t.b.moveTo(path.join(t.b.home(), "x")).catch((e) => e)).atlas.code,
        "inside",
      );
    },
  );

  await run("a point from a newer Zotero isn't restored into an older one", async (t) => {
    await library(t);
    const p = await t.b.makePoint({ kind: "manual" });
    t.zotero = "9.0.3";
    const e = await t.b.restore(p.path, {}).catch((x) => x);
    assert.equal(e.atlas.code, "newer");
    assert.equal(await t.b.marker(), null, "nothing was started");
  });

  await run(
    "a point still syncing (a file not here yet, one cut short) isn't restored; nothing changes",
    async (t) => {
      await library(t);
      const p = await t.b.makePoint({ kind: "manual" });
      await t.write("storage/AAAA1111/paper.pdf", "%PDF changed");
      const m = (await t.b.points())[0];
      const base = path.dirname(path.dirname(p.path));
      const blob = (rel) => {
        const id = m.files[rel][0];
        return path.join(base, "files", id.slice(0, 2), id);
      };
      const pdf = blob("storage/AAAA1111/paper.pdf");
      const csl = blob("styles/apa.csl");
      await fsp.rename(pdf, `${pdf}.away`);
      await fsp.writeFile(csl, "<st");
      const e = await t.b.restore(p.path, {}).catch((x) => x);
      assert.equal(e?.atlas?.code, "incomplete");
      assert.equal(e.atlas.missing, 2);
      assert.equal(await t.b.marker(), null, "nothing was started");
      assert.deepEqual(t.quit, [], "no restart");
      assert.equal((await t.b.points()).length, 1, "no undo point made");
      assert.equal(await t.read("storage/AAAA1111/paper.pdf"), "%PDF changed");
      assert.equal(t.addons.find((a) => a.id === "notes@example.org").isActive, true);
      assert.equal(t.prefs["extensions.zotero.sync.autoSync"], true);

      // Synced: the restore goes ahead.
      await fsp.rename(`${pdf}.away`, pdf);
      await fsp.writeFile(csl, "<style/>");
      await t.b.restore(p.path, {});
      assert.equal(await t.read("storage/AAAA1111/paper.pdf"), "%PDF original");
      assert.deepEqual(t.quit, [true]);
    },
  );

  await run(
    "a new computer: points from another computer's folder; linked files only where their folder exists",
    async (t) => {
      await library(t);
      const outside = path.join(t.top, "Papers");
      await fsp.mkdir(outside);
      const linkedPdf = path.join(outside, "linked.pdf");
      await fsp.writeFile(linkedPdf, "%PDF linked");
      t.linked = [linkedPdf, path.join(t.top, "Gone", "other.pdf")];
      await fsp.mkdir(path.join(t.top, "Gone"));
      await fsp.writeFile(t.linked[1], "%PDF other");
      const p = await t.b.makePoint({ kind: "manual" });
      assert.equal(Object.keys((await t.b.points())[0].linked).length, 2);
      const folder = t.b.root();

      // The other computer: a fresh Zotero with a new data folder, the same backup folder.
      await fsp.rm(path.join(t.top, "Gone"), { recursive: true });
      await fsp.writeFile(linkedPdf, "%PDF linked, changed");
      t.Services.prefs.clearUserPref("extensions.zotero-atlas.backupComputer");
      t.data = path.join(t.top, "Zotero2");
      t.Zotero.DataDirectory.dir = t.data;
      await fsp.mkdir(t.data);
      await fsp.writeFile(path.join(t.data, "zotero.sqlite"), "empty library");
      t.addons = [];
      t.linked = [];
      t.b = t.load();
      const comps = await t.b.computersIn(folder);
      assert.equal(comps.length, 1);
      assert.equal(comps[0].points[0].path, p.path);
      assert.notEqual(t.b.computer(), comps[0].name, "this computer gets a folder of its own");
      await t.b.restore(p.path, { newComputer: true });
      assert.equal(await t.read("zotero.sqlite"), "library v1");
      assert.equal(await t.read("storage/AAAA1111/paper.pdf"), "%PDF original");
      assert.equal(await fsp.readFile(linkedPdf, "utf8"), "%PDF linked");
      assert.ok(
        !fs.existsSync(path.join(t.top, "Gone")),
        "no folders made for another computer's paths",
      );
      assert.equal(t.addons.find((a) => a.id === "notes@example.org")?.version, "2.0.0");
      const done = await t.b.resume({});
      assert.deepEqual(done.linkedLeft, [path.join(t.top, "Gone", "other.pdf")]);
      assert.equal(t.synced.length, 0, "a new computer doesn't replace the online library");
      assert.equal(t.addons.find((a) => a.id === "notes@example.org").isActive, true);
    },
  );

  await run(
    "one job at a time: a second point waits for the first; progress is reported",
    async (t) => {
      await library(t);
      const kinds = [];
      t.b.watch((j) => j && kinds.push(j.text));
      const a = t.b.makePoint({ kind: "first" });
      const b = t.b.makePoint({ kind: "update", plugin: { name: "Notes" } });
      assert.equal(t.b.busy().text, "Making your first full backup");
      const [ra, rb] = await Promise.all([a, b]);
      assert.ok(ra.made <= rb.made);
      assert.notEqual(ra.name, rb.name);
      assert.ok(kinds.includes("Saving a restore point before updating Notes"));
      assert.equal(t.b.busy(), null);
    },
  );
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
