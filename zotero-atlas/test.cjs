// Offline check of the plugin's behaviour, with Zotero, Services and the AddonManager mocked:
//   node test.cjs
const vm = require("node:vm");
const fs = require("node:fs");
const assert = require("node:assert");
const code = fs.readFileSync(`${__dirname}/src/bootstrap.js`, "utf8");

const CATALOG_URL =
  "https://raw.githubusercontent.com/iliasbeshimov/zoteroplugins.org/main/data/generated/catalog.json";
const USAGE_URL = "https://zoteroatlas.com/api/v1/plugins";

// A version comparator close enough to Mozilla's for these tests: "*" is infinitely large.
function compare(a, b) {
  const pa = String(a).split("."),
    pb = String(b).split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] === "*" ? Infinity : Number(pa[i] ?? 0);
    const y = pb[i] === "*" ? Infinity : Number(pb[i] ?? 0);
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

const build = (o) => ({
  name: "x.xpi",
  url: "https://github.com/d/x/releases/download/v1/x.xpi",
  sha256: "a".repeat(64),
  supports: [9, 10],
  min: "9.0",
  max: "10.*",
  ...o,
});
const entry = (o) => ({
  slug: "x",
  name: "X",
  id: "x@example.org",
  repo: "https://github.com/d/x",
  page: "https://zoteroplugins.org/p/x",
  summary: "Does x.",
  jobs: ["citing"],
  grade: "A",
  because: "every code check came out low",
  version: "1.2.0",
  publishedAt: null,
  supports: [9, 10],
  current: { zotero: "10.0.7", status: "compatible" },
  file: build({}),
  builds: [],
  update: null,
  blocked: null,
  tested: null,
  needs: { apiKey: "none", services: [], localModel: false, launchesPrograms: false },
  downloads: 10,
  stars: 1,
  maintenance: "active",
  lastReleaseAt: null,
  docsChineseOnly: false,
  ...o,
});
const catalogJson = (plugins) =>
  JSON.stringify({
    schemaVersion: 1,
    generatedAt: "2026-11-03T00:00:00Z",
    currentZotero: "10.0.7",
    rulesVersion: "0.9.0",
    site: "https://zoteroplugins.org",
    plugins,
  });

/** A fresh mocked Zotero. `opts.answer` scripts the dialogs, `opts.http` the network, `opts.addons` what's installed. */
function load(opts = {}) {
  const prefs = {},
    observers = {},
    timers = [],
    log = [],
    http = [],
    notices = [],
    dialogs = [],
    files = {};
  const answers = [...(opts.answer ?? [])];
  const t = {
    prefs,
    timers,
    log,
    http,
    notices,
    dialogs,
    files,
    addons: opts.addons ?? [],
    installs: [],
    httpHandler:
      opts.http ??
      (() => {
        throw new Error("offline");
      }),
    installError: opts.installError ?? 0,
    protocol: {
      _extensions: {
        "zotero://attachment": { name: "attachment" },
        "zotero://select": { name: "select" },
        "zotero://open": { name: "open" },
      },
    },
    flush() {
      const due = timers.splice(0);
      for (const x of due) x.fn();
      return due.length;
    },
  };
  const file = (path) => ({
    path,
    get leafName() {
      return this.path.split("/").pop();
    },
    append(n) {
      this.path += `/${n}`;
    },
    exists() {
      return this.path in files || Object.keys(files).some((k) => k.startsWith(`${this.path}/`));
    },
    remove() {
      for (const k of Object.keys(files))
        if (k === this.path || k.startsWith(`${this.path}/`)) delete files[k];
    },
    // What's directly inside a folder.
    get directoryEntries() {
      const names = [
        ...new Set(
          Object.keys(files)
            .filter((k) => k.startsWith(`${this.path}/`))
            .map((k) => k.slice(this.path.length + 1).split("/")[0]),
        ),
      ];
      const dir = this.path;
      return {
        hasMoreElements: () => names.length > 0,
        get nextFile() {
          return file(`${dir}/${names.shift()}`);
        },
      };
    },
  });
  // A tiny DOM: elements know their parent, children, attributes and listeners.
  const node = (tag) => {
    const n = {
      tag,
      attrs: {},
      children: [],
      parentNode: null,
      listeners: {},
      textContent: "",
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      getAttribute(k) {
        return k in this.attrs ? this.attrs[k] : null;
      },
      removeAttribute(k) {
        delete this.attrs[k];
      },
      addEventListener(type, fn) {
        this.listeners[type] = this.listeners[type] ?? [];
        this.listeners[type].push(fn);
      },
      appendChild(c) {
        c.parentNode = this;
        this.children.push(c);
        return c;
      },
      insertBefore(c, ref) {
        c.parentNode = this;
        const i = this.children.indexOf(ref);
        this.children.splice(i < 0 ? this.children.length : i, 0, c);
        return c;
      },
      after(c) {
        const p = this.parentNode;
        c.parentNode = p;
        p.children.splice(p.children.indexOf(this) + 1, 0, c);
      },
      remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode = null;
      },
      get firstChild() {
        return this.children[0] ?? null;
      },
      click() {
        for (const f of this.listeners.click ?? []) f({ preventDefault() {} });
        for (const f of this.listeners.command ?? []) f({});
      },
    };
    Object.defineProperty(n, "textContent", {
      get() {
        return this._text ?? "";
      },
      set(v) {
        this._text = v;
        if (v === "") this.children = [];
      },
    });
    return n;
  };
  t.node = node;
  const mainWindow = () => {
    const ids = {};
    const doc = {
      documentElement: node("window"),
      getElementById: (id) => ids[id] ?? null,
      createXULElement: (tag) => node(tag),
      createElementNS: (_ns, tag) => node(tag),
    };
    t.popup = node("menupopup");
    ids.menu_ToolsPopup = t.popup;
    if (!opts.bareWindow) {
      const plugins = node("menuitem");
      plugins.attrs.id = "menu_addons";
      t.popup.appendChild(plugins);
      ids.menu_addons = plugins;
      const bar = node("hbox");
      const sync = node("toolbarbutton");
      bar.appendChild(sync);
      ids["zotero-tb-sync"] = sync;
      t.toolbar = bar;
      const pane = node("tab-content");
      const trees = node("hbox");
      pane.appendChild(trees);
      ids["zotero-trees"] = trees;
      t.pane = pane;
    }
    return {
      document: doc,
      screen: { availWidth: 1440, availHeight: 900 },
      openDialog: (url, name, features, args) => {
        if (String(url).includes("firstrun")) {
          t.firstRun = (t.firstRun ?? 0) + 1;
          t.firstRunGiven = { ...args };
          if (opts.firstRunFails) throw new Error("no window");
          if (opts.firstRun) Object.assign(args, opts.firstRun);
          return {};
        }
        t.opened = [url, name, features, args];
        t.atlasWin = {
          closed: false,
          focused: 0,
          focus() {
            this.focused++;
          },
          close() {},
          loads: [],
          addEventListener(type, fn) {
            if (type === "load") this.loads.push(fn);
          },
          onload() {
            for (const fn of this.loads.splice(0)) fn();
          },
          setTimeout: (fn) => fn(),
        };
        return t.atlasWin;
      },
    };
  };
  t.ours = () => t.popup.children.filter((c) => c.attrs.id === "zotero-atlas-menu");
  t.window = mainWindow();
  const ctx = {
    ADDON_INSTALL: 5,
    ADDON_UNINSTALL: 6,
    Date,
    JSON,
    Math,
    Promise,
    Error,
    Object,
    Array,
    Map,
    Set,
    String,
    Number,
    Boolean,
    setTimeout: (fn, ms) => {
      const id = { fn, ms };
      timers.push(id);
      return id;
    },
    clearTimeout: (id) => {
      const i = timers.indexOf(id);
      if (i >= 0) timers.splice(i, 1);
    },
    Components: {
      classes: {
        "@mozilla.org/addons/addon-manager-startup;1": {
          getService: () => ({
            registerChrome: (_u, entries) => {
              t.chrome = entries;
              return {
                destruct: () => {
                  t.chrome = null;
                },
              };
            },
          }),
        },
      },
      interfaces: { amIAddonManagerStartup: {} },
    },
    ChromeUtils: {
      importESModule: (url) =>
        String(url).includes("commandLineOptions")
          ? { CommandLineOptions: { url: opts.startUrl ? { spec: opts.startUrl } : null } }
          : { AddonManager: t.AM },
      import: () => ({ AddonManager: t.AM }),
    },
    Services: {
      wm: {
        addListener: (l) => {
          t.wm = l;
        },
        removeListener: () => {
          t.wm = null;
        },
        getEnumerator: () => [],
      },
      io: {
        newURI: (s) => s,
        // Zotero's zotero:// handler: its extensions in the order they were added.
        getProtocolHandler: () => ({ wrappedJSObject: t.protocol }),
      },
      vc: { compare },
      uuid: { generateUUID: () => ({ toString: () => "{12345678-1234-4123-8123-123456789abc}" }) },
      prefs: {
        PREF_INVALID: 0,
        PREF_STRING: 32,
        PREF_INT: 64,
        PREF_BOOL: 128,
        getPrefType: (k) =>
          !(k in prefs)
            ? 0
            : typeof prefs[k] === "boolean"
              ? 128
              : typeof prefs[k] === "number"
                ? 64
                : 32,
        getChildList: (b) => Object.keys(prefs).filter((k) => k.startsWith(b)),
        getBoolPref: (k) => prefs[k],
        getIntPref: (k) => prefs[k],
        setBoolPref: (k, v) => {
          prefs[k] = v;
        },
        setIntPref: (k, v) => {
          prefs[k] = v;
        },
        getStringPref: (k, d) => (k in prefs ? prefs[k] : d),
        setStringPref: (k, v) => {
          const was = prefs[k];
          prefs[k] = v;
          if (was !== v) for (const o of observers[k] ?? []) o();
        },
        clearUserPref: (k) => {
          const had = k in prefs;
          delete prefs[k];
          if (had) for (const o of observers[k] ?? []) o();
        },
        addObserver: (k, f) => {
          observers[k] = observers[k] ?? [];
          observers[k].push(f);
        },
        removeObserver: (k, f) => {
          observers[k] = (observers[k] ?? []).filter((x) => x !== f);
        },
      },
      prompt: {
        BUTTON_TITLE_IS_STRING: 127,
        BUTTON_POS_0: 1,
        BUTTON_POS_1: 256,
        BUTTON_POS_0_DEFAULT: 0,
        BUTTON_POS_1_DEFAULT: 1 << 24,
        confirmEx: (_w, title, text, flags, b0, b1) => {
          dialogs.push({ title, text, flags, b0, b1 });
          return answers.length ? answers.shift() : 1;
        },
      },
    },
    Zotero: {
      version: opts.zotero ?? "10.0.7",
      isWin: false,
      isMac: true,
      isLinux: false,
      debug: (m) => log.push(m),
      PreferencePanes: { register: (o) => log.push(`pane:${o.src}`) },
      getMainWindows: () => t.mainWindows ?? [],
      uiReadyPromise: Promise.resolve(),
      initializationPromise: Promise.resolve(),
      getMainWindow: () => t.window,
      launchURL: (u) => log.push(`open:${u}`),
      Users: { getLocalUserKey: () => t.localKey ?? "AbCd2345" },
      DataDirectory: { dir: "/data" },
      File: {
        pathToFile: file,
        createDirectoryIfMissingAsync: async () => {},
        putContentsAsync: async (f, s) => {
          files[f.path] = s;
        },
        getContentsAsync: async (f) => files[f.path],
      },
      HTTP: {
        request: async (method, url, o) => {
          http.push({ method, url, body: o?.body, headers: o?.headers });
          return t.httpHandler(method, url, o);
        },
      },
      ProgressWindow: class {
        constructor(o) {
          t.noticeOn = [...(t.noticeOn || []), o?.window ?? null];
          t.noticeFocus = [...(t.noticeFocus || []), o?.window?.focused ?? null];
        }
        changeHeadline(h) {
          t.headlines = [...(t.headlines || []), h];
        }
        addDescription(s) {
          notices.push(s);
        }
        show() {}
        startCloseTimer() {}
      },
      alert: () => {},
    },
  };
  t.AM = {
    ERROR_INCORRECT_HASH: -2,
    PENDING_UNINSTALL: 4,
    PERM_CAN_UNINSTALL: 1,
    PERM_CAN_ENABLE: 2,
    PERM_CAN_DISABLE: 4,
    STATE_DOWNLOADED: 6,
    UPDATE_WHEN_USER_REQUESTED: 1,
    installListeners: [],
    addonListeners: [],
    addInstallListener(l) {
      this.installListeners.push(l);
    },
    removeInstallListener(l) {
      this.installListeners = this.installListeners.filter((x) => x !== l);
    },
    addAddonListener(l) {
      this.addonListeners.push(l);
    },
    removeAddonListener(l) {
      this.addonListeners = this.addonListeners.filter((x) => x !== l);
    },
    getAddonByID: async (id) => {
      const a = t.addons.find((x) => x.id === id);
      if (!a) return null;
      return {
        ...a,
        disable: async () => {
          a.isActive = false;
          a.userDisabled = true;
          t.log.push(`disabled:${id}`);
        },
        enable: async () => {
          a.isActive = true;
          a.userDisabled = false;
          t.log.push(`enabled:${id}`);
        },
        // As Zotero does it: with Undo, the add-on stops and waits; without, it's deleted.
        uninstall: async (undo) => {
          if (t.uninstallError) throw new Error(t.uninstallError);
          if (undo) {
            a.pendingOperations = 4;
            a.wasActive = a.isActive;
            a.isActive = false;
            t.log.push(`removing:${id}`);
            return;
          }
          t.addons = t.addons.filter((x) => x !== a);
          t.log.push(`removed:${id}`);
          for (const l of t.AM.addonListeners) l.onUninstalled?.(a);
        },
        cancelUninstall: async () => {
          a.pendingOperations = 0;
          a.isActive = a.wasActive;
          t.log.push(`kept:${id}`);
        },
        findUpdates: (l) => {
          t.log.push(`findUpdates:${id}`);
          const inst = {
            version: t.offered?.[id] ?? "9.9.9",
            install() {
              t.log.push(`install:${id}@${this.version}`);
            },
          };
          l.onUpdateAvailable?.(a, inst);
        },
      };
    },
    getAllAddons: async () => [
      { id: "atlas@zoteroatlas.com", type: "extension", version: "0.1.0", isActive: true },
      ...t.addons,
    ],
    getInstallForURL: async (url, o) => {
      const inst = {
        url,
        opts: o,
        error: t.installError,
        listeners: [],
        addListener(l) {
          this.listeners.push(l);
        },
        install() {
          for (const l of this.listeners)
            (t.installError ? l.onDownloadFailed : l.onInstallEnded)();
        },
      };
      t.installs.push(inst);
      return inst;
    },
  };
  if (opts.backups) {
    // backup.js stood in for: makeBackups() hands back the test's own engine.
    ctx.IOUtils = {};
    ctx.PathUtils = {};
    ctx.Services.scriptloader = {
      loadSubScript: (url, scope) => {
        t.log.push(`loaded:${url}`);
        scope.makeBackups = (deps) => {
          t.backupDeps = deps;
          return opts.backups;
        };
      },
    };
  }
  t.AM.getInstallForFile = async (f) => {
    const inst = {
      file: f,
      install() {
        t.log.push(`reinstall:${f.path}`);
      },
    };
    t.installs.push(inst);
    return inst;
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  t.s = ctx;
  return t;
}

const ok200 = (text, etag = '"e1"') => ({
  status: 200,
  responseText: text,
  getResponseHeader: (h) => (h === "ETag" ? etag : null),
});
const tick = () => new Promise((r) => setImmediate(r));
const settle = async (n = 6) => {
  for (let i = 0; i < n; i++) await tick();
};
// What was done to add-ons, in order (the log also has other things in it).
const ops = (t) => t.log.filter((l) => /^(removing|kept|removed|disabled|enabled):/.test(l));
const run = async (name, fn) => {
  await fn();
  console.log("ok:", name);
};

(async () => {
  await run(
    "lifecycle: menu under Plugins, the button by sync, the bar, pane once; all removed; uninstall clears everything",
    async () => {
      const t = load();
      // An update, as Zotero 7–10 run it: uninstall(ADDON_UPGRADE) on the old version, then
      // install(ADDON_INSTALL) on the new one. The answers, the ID and the state stay.
      t.prefs["extensions.zotero-atlas.usage"] = "yes";
      t.prefs["extensions.zotero-atlas.updates"] = "hold";
      t.prefs["extensions.zotero-atlas.id"] = "abc";
      t.prefs["extensions.zotero-atlas.state"] = '{"seen":{}}';
      t.s.uninstall({}, 7);
      t.s.install({}, 5);
      assert.deepEqual(Object.keys(t.prefs).sort(), [
        "extensions.zotero-atlas.id",
        "extensions.zotero-atlas.state",
        "extensions.zotero-atlas.updates",
        "extensions.zotero-atlas.usage",
      ]);
      t.s.startup({ id: "atlas@zoteroatlas.com", version: "0.1.0", rootURI: "jar:x!/" });
      t.s.startup({ id: "atlas@zoteroatlas.com", version: "0.1.0", rootURI: "jar:x!/" });
      assert.deepEqual(t.chrome, [["content", "zotero-atlas", "content/"]]);
      assert.equal(t.log.filter((l) => l.startsWith("pane:")).length, 1);
      assert.ok(t.s.Zotero.ZoteroAtlas, "API exposed");
      t.s.onMainWindowLoad({ window: t.window });
      const style = t.window.document.documentElement.children.find((c) => c.tag === "link");
      assert.equal(
        style?.attrs.href,
        "chrome://zotero-atlas/content/zotero.css?v=0.1.0",
        "the stylesheet's address carries the version, so an update gets its own styles",
      );
      assert.equal(t.ours().length, 1);
      assert.equal(t.popup.children[1], t.ours()[0], "right under Plugins");
      assert.equal(t.ours()[0].attrs.label, "Zotero Atlas…");
      assert.equal(t.ours()[0].attrs.class, "menuitem-iconic");
      assert.match(t.ours()[0].attrs.image, /icons\/atlas\.svg$/);
      const button = t.toolbar.children[0];
      assert.equal(button.attrs.id, "zotero-atlas-tb", "the button sits before sync");
      assert.equal(button.attrs.attention, undefined, "no dot before anything is known");
      assert.equal(t.pane.children[0].attrs.id, "zotero-atlas-banner-container");
      assert.equal(t.pane.children[0].attrs.collapsed, "true", "the bar starts hidden");
      assert.equal(t.AM.installListeners.length, 1, "listens for updates");
      t.s.shutdown({}, 2);
      assert.equal(t.ours().length, 0);
      assert.equal(t.toolbar.children.length, 1, "button removed");
      assert.equal(t.pane.children.length, 1, "bar removed");
      assert.equal(t.AM.installListeners.length, 0, "stops listening");
      assert.equal(t.chrome, null);
      assert.ok(!t.s.Zotero.ZoteroAtlas);
      t.files["/data/zotero-atlas/catalog.json"] = "{}";
      t.files["/data/zotero-atlas/activity.jsonl"] = "{}";
      t.prefs["extensions.zotero-atlas.id"] = "abc";
      t.s.uninstall({}, 6);
      assert.deepEqual(t.prefs, {});
      assert.deepEqual(t.files, {});
      // Copies of files a plugin deleted for good are yours: removing Atlas keeps them.
      t.files["/data/zotero-atlas/catalog.json"] = "{}";
      t.files["/data/zotero-atlas/deleted/2026-12-09/ABCD1234/paper.pdf"] = "%PDF";
      t.s.uninstall({}, 6);
      assert.deepEqual(Object.keys(t.files), [
        "/data/zotero-atlas/deleted/2026-12-09/ABCD1234/paper.pdf",
      ]);
    },
  );

  const NO_REPORT = (t) => !t.http.some((h) => h.url.includes("zoteroatlas.com"));

  await run(
    "a new install: one question, holding updates; sharing starts on without one",
    async () => {
      const t = load({
        firstRun: { updates: "off" },
        http: (m) => (m === "POST" ? { status: 204 } : ok200(catalogJson([]))),
      });
      t.s.startup({ id: "a", version: "1.4.0", rootURI: "r/" });
      assert.equal(t.prefs["extensions.zotero-atlas.usage"], "yes");
      assert.equal(t.prefs["extensions.zotero-atlas.updates"], "ask", "not holding until answered");
      t.s.onMainWindowLoad({ window: t.window });
      t.s.onMainWindowLoad({ window: t.window });
      assert.equal(t.timers.filter((x) => x.ms === 8000).length, 1, "one ask timer");
      t.flush();
      await settle(20);
      assert.equal(t.firstRun, 1);
      assert.equal(t.prefs["extensions.zotero-atlas.updates"], "off");
      assert.equal(t.prefs["extensions.zotero-atlas.usage"], "yes", "sharing isn't on the screen");
      assert.equal(t.dialogs.length, 0);
      assert.ok(!t.headlines, "no notice");
      const posts = t.http.filter((h) => h.method === "POST");
      assert.equal(posts.length, 1, "one report, with the first check");
      assert.equal(JSON.parse(posts[0].body).event, "first-run");
      t.s.onMainWindowLoad({ window: t.window });
      t.flush();
      await settle();
      assert.equal(t.firstRun, 1, "not asked again");
    },
  );

  await run("a new install: closing the screen keeps the recommended answer (hold)", async () => {
    const t = load({ http: (m) => (m === "POST" ? { status: 204 } : ok200(catalogJson([]))) });
    t.s.startup({ id: "a", version: "1.4.0", rootURI: "r/" });
    t.s.onMainWindowLoad({ window: t.window });
    t.flush();
    await settle();
    assert.equal(t.prefs["extensions.zotero-atlas.updates"], "hold");
  });

  await run(
    "a new install: a pack picked on the first-run screen opens at Done and is kept here only",
    async () => {
      const http = (m) => (m === "POST" ? { status: 204 } : ok200(catalogJson([])));
      const t = load({ firstRun: { start: "phd-students", done: true }, http });
      t.s.startup({ id: "a", version: "1.6.0", rootURI: "r/" });
      t.s.onMainWindowLoad({ window: t.window });
      t.flush();
      await settle(20);
      assert.equal(t.prefs["extensions.zotero-atlas.start"], "phd-students");
      assert.equal(t.prefs["extensions.zotero-atlas.updates"], "hold");
      assert.match(t.opened[0], /atlas\.xhtml$/);
      assert.equal(t.opened[3].tab, "find");
      assert.equal(t.opened[3].pack, "phd-students");
      assert.equal(t.s.Zotero.ZoteroAtlas.startPack(), "phd-students");
      const post = t.http.find((h) => h.method === "POST");
      assert.ok(!post.body.includes("phd-students"), "the pick isn't in the report");
      t.s.uninstall({}, 6);
      assert.ok(!("extensions.zotero-atlas.start" in t.prefs), "removed with Atlas");
      for (const [answer, pref] of [
        [{ start: "", done: true }, undefined], // Just looking: today's behaviour
        [{ start: "researchers", done: false }, "researchers"], // closed another way: no window
        [{ start: "not-a-pack", done: true }, undefined],
      ]) {
        const u = load({ firstRun: answer, http });
        u.s.startup({ id: "a", version: "1.6.0", rootURI: "r/" });
        u.s.onMainWindowLoad({ window: u.window });
        u.flush();
        await settle();
        assert.equal(u.prefs["extensions.zotero-atlas.start"], pref);
        assert.equal(u.opened, undefined, "no window");
      }
    },
  );

  await run(
    "a new install: if the screen can't open, the same question is asked plainly",
    async () => {
      const t = load({ firstRunFails: true, answer: [1], http: () => ok200(catalogJson([])) });
      t.s.startup({ id: "a", version: "1.4.0", rootURI: "r/" });
      t.s.onMainWindowLoad({ window: t.window });
      t.flush();
      await settle();
      assert.equal(t.dialogs.length, 1);
      assert.ok(t.dialogs[0].text.startsWith("Hold plugin updates until they're checked?"));
      assert.ok(!/plugin list|send/i.test(t.dialogs[0].text), "nothing about sharing");
      assert.equal(t.dialogs[0].b0, "Hold updates");
      assert.equal(t.prefs["extensions.zotero-atlas.updates"], "off");
    },
  );

  await run("a new install closed before answering: asked again at the next start", async () => {
    const t = load({ http: () => ok200(catalogJson([])) });
    t.s.startup({ id: "a", version: "1.4.0", rootURI: "r/" });
    t.s.shutdown();
    const t2 = load({ firstRun: { updates: "hold" }, http: () => ok200(catalogJson([])) });
    Object.assign(t2.prefs, t.prefs);
    t2.s.startup({ id: "a", version: "1.4.0", rootURI: "r/" });
    t2.s.onMainWindowLoad({ window: t2.window });
    t2.flush();
    await settle();
    assert.equal(t2.firstRun, 1);
    assert.equal(t2.prefs["extensions.zotero-atlas.updates"], "hold");
  });

  await run(
    "an update keeps 'Don't send': nothing sent, no ID, holding as it was, nothing asked",
    async () => {
      const t = load({ http: () => ok200(catalogJson([])) });
      t.prefs["extensions.zotero-atlas.usage"] = "no";
      t.prefs["extensions.zotero-atlas.updates"] = "off";
      t.s.startup({ id: "a", version: "1.4.0", rootURI: "r/" });
      t.s.onMainWindowLoad({ window: t.window });
      t.flush();
      await settle(20);
      assert.equal(t.prefs["extensions.zotero-atlas.usage"], "no");
      assert.equal(t.prefs["extensions.zotero-atlas.updates"], "off");
      assert.ok(NO_REPORT(t), "nothing sent to zoteroatlas.com");
      assert.ok(!t.prefs["extensions.zotero-atlas.id"], "no ID made");
      assert.ok(!t.firstRun, "not asked");
    },
  );

  await run(
    "an update keeps sharing and its ID (no new first report); from before 1.0, holding isn't asked",
    async () => {
      const t = load({ http: (m) => (m === "POST" ? { status: 204 } : ok200(catalogJson([]))) });
      t.prefs["extensions.zotero-atlas.usage"] = "yes";
      t.prefs["extensions.zotero-atlas.id"] = "abc";
      t.prefs["extensions.zotero-atlas.state"] = JSON.stringify({
        sentAt: Date.now(),
        sentHash: "",
      });
      t.s.startup({ id: "a", version: "1.4.0", rootURI: "r/" });
      t.s.onMainWindowLoad({ window: t.window });
      t.flush();
      await settle(20);
      assert.equal(t.prefs["extensions.zotero-atlas.id"], "abc");
      assert.ok(!t.prefs["extensions.zotero-atlas.updates"], "left for the offer in Your plugins");
      assert.ok(NO_REPORT(t), "nothing new to send");
      assert.ok(!t.firstRun, "not asked");
    },
  );

  await run(
    "installed while Zotero is open: asked from startup, menu added to the open window",
    async () => {
      const t = load({ firstRun: { updates: "hold" }, http: () => ok200(catalogJson([])) });
      t.mainWindows = [t.window];
      t.s.startup({ id: "a", version: "1.4.0", rootURI: "r/" });
      await settle();
      assert.equal(t.ours().length, 1, "menu in the open window");
      assert.equal(t.timers.filter((x) => x.ms === 8000).length, 1, "ask scheduled from startup");
      t.s.onMainWindowLoad({ window: t.window });
      assert.equal(t.timers.filter((x) => x.ms === 8000).length, 1, "not scheduled twice");
      t.flush();
      await settle();
      assert.equal(t.firstRun, 1);
    },
  );

  await run(
    "at Zotero's start: the window comes with the UI-ready promise, asked once",
    async () => {
      const t = load({ http: () => ok200(catalogJson([])) });
      let ready;
      t.s.Zotero.uiReadyPromise = new Promise((r) => {
        ready = r;
      });
      t.s.startup({ id: "a", version: "1.4.0", rootURI: "r/" });
      assert.equal(t.ours().length, 0, "no window yet");
      t.mainWindows = [t.window];
      ready();
      await settle();
      assert.equal(t.ours().length, 1, "menu added when the UI is ready");
      t.s.onMainWindowLoad({ window: t.window });
      assert.equal(t.ours().length, 1, "not added twice");
      assert.equal(t.timers.filter((x) => x.ms === 8000).length, 1, "asked once");
    },
  );

  await run(
    "sharing the plugin list: a random ID and exactly these fields, our own plugin left out",
    async () => {
      const t = load({
        http: (m) => (m === "POST" ? { status: 204 } : ok200(catalogJson([]))),
        addons: [
          { id: "b@x", type: "extension", version: "2.0", isActive: false, name: "Secret Name" },
          { id: "a@x", type: "extension", version: "1.0", isActive: true, name: "A" },
          { id: "theme@x", type: "theme", version: "1", isActive: true },
        ],
      });
      t.s.startup({ id: "a", version: "0.1.0", rootURI: "r/" });
      t.s.onMainWindowLoad({ window: t.window });
      t.flush();
      await settle();
      assert.equal(t.prefs["extensions.zotero-atlas.usage"], "yes");
      assert.equal(t.prefs["extensions.zotero-atlas.id"], "12345678-1234-4123-8123-123456789abc");
      const post = t.http.find((h) => h.method === "POST");
      assert.equal(post.url, USAGE_URL);
      const body = JSON.parse(post.body);
      assert.deepEqual(Object.keys(body), ["id", "atlas", "zotero", "os", "event", "plugins"]);
      assert.deepEqual(body, {
        id: "12345678-1234-4123-8123-123456789abc",
        atlas: "0.1.0",
        zotero: "10.0.7",
        os: "mac",
        event: "first-run",
        plugins: [
          { id: "a@x", version: "1.0", enabled: true },
          { id: "b@x", version: "2.0", enabled: false },
        ],
      });
      assert.ok(!post.body.includes("Secret Name"), "no plugin names");
      assert.ok(!post.body.includes("zoteroatlas.com"), "our own plugin isn't listed");
    },
  );

  await run(
    "the daily check: catalogue fetched and kept, each notice once, grades remembered",
    async () => {
      const plugins = [
        entry({ id: "blocked@x", name: "Blocked", blocked: "crashes Zotero", slug: "blocked" }),
        entry({
          id: "worse@x",
          name: "Worse",
          update: { version: "1.3.0", grade: "C" },
          slug: "worse",
        }),
        entry({
          id: "drop@x",
          name: "Drop",
          grade: "B",
          because: "it launches programs on your computer",
          slug: "drop",
        }),
        entry({
          id: "dis@x",
          name: "Dis",
          supports: [11],
          file: build({ min: "11.0", max: "11.*", supports: [11] }),
          builds: [build({ name: "dis-z10.xpi", supports: [10], min: "10.0", max: "10.*" })],
          slug: "dis",
        }),
        entry({ id: "fine@x", name: "Fine", slug: "fine" }),
      ];
      let fetches = 0;
      const t = load({
        http: (_m, url) => {
          if (url === CATALOG_URL) {
            fetches++;
            return ok200(catalogJson(plugins));
          }
          throw new Error("unexpected");
        },
        addons: [
          { id: "blocked@x", type: "extension", version: "1.2.0", isActive: true },
          { id: "worse@x", type: "extension", version: "1.2.0", isActive: true },
          { id: "drop@x", type: "extension", version: "1.2.0", isActive: true },
          { id: "dis@x", type: "extension", version: "1.2.0", isActive: false, appDisabled: true },
          { id: "fine@x", type: "extension", version: "1.2.0", isActive: true },
          { id: "unknown@x", type: "extension", version: "0.1", isActive: true },
        ],
      });
      t.prefs["extensions.zotero-atlas.usage"] = "no";
      t.prefs["extensions.zotero-atlas.state"] = JSON.stringify({
        seen: { "drop@x": { grade: "A", version: "1.2.0" } },
      });
      t.s.startup({ id: "a", version: "0.1.0", rootURI: "r/" });
      assert.equal(t.timers[0].ms, 20000, "first check waits for Zotero to settle");
      t.flush();
      await settle(20);
      assert.equal(fetches, 1);
      assert.ok(
        t.files["/data/zotero-atlas/catalog.json"].includes('"schemaVersion":1'),
        "catalogue saved",
      );
      assert.deepEqual(t.notices, [
        "Blocked is blocked by Zotero: crashes Zotero.",
        "Zotero turned Dis off: the copy you have isn't for Zotero 10.0.7. Another build of 1.2.0 works, and we've checked it.",
        "2 more things to look at: click the Zotero Atlas button by the sync button.",
      ]);
      const st = JSON.parse(t.prefs["extensions.zotero-atlas.state"]);
      assert.equal(st.seen["drop@x"].grade, "B");
      assert.equal(st.seen["drop@x"].droppedFrom, "A", "the drop is remembered");
      assert.equal(st.catalogEtag, '"e1"');
      assert.equal(Object.keys(st.noticed).length, 4);
      const rv = await t.s.Zotero.ZoteroAtlas.review(false);
      const flags = Object.fromEntries(rv.items.map((i) => [i.addon.id, i.flags]));
      assert.deepEqual(flags, {
        "blocked@x": ["blocked"],
        "dis@x": ["disabled-fix"],
        "drop@x": ["grade-drop"],
        "fine@x": [],
        "unknown@x": ["not-listed"],
        "worse@x": ["worse-update"],
      });
      const levels = Object.fromEntries(
        rv.items.map((i) => [i.addon.id, i.alerts.map((a) => a.level).join(",")]),
      );
      assert.equal(levels["blocked@x"], "critical");
      assert.equal(levels["worse@x"], "important");
      assert.equal(rv.fresh.length, 0, "nothing new to notice");
      assert.equal(
        rv.items.find((i) => i.addon.id === "drop@x").alerts[0].text,
        "Drop went from A to B: it launches programs on your computer.",
      );
      assert.equal(fetches, 1, "within a day the saved catalogue is used");
      assert.ok(
        t.timers.some((x) => x.ms === 24 * 60 * 60 * 1000),
        "next check scheduled",
      );
      assert.ok(
        t.timers.some((x) => x.ms === 60 * 60 * 1000),
        "advisories every hour",
      );
      assert.ok(!t.http.some((h) => h.url.includes("zoteroatlas.com")), "'no' sends nothing");

      plugins[2].grade = "A";
      const back = await t.s.Zotero.ZoteroAtlas.review(true);
      assert.deepEqual(
        back.items.find((i) => i.addon.id === "drop@x").flags,
        [],
        "back up: no longer a drop",
      );
    },
  );

  await run("catalogue: a 304 and a failed fetch both keep the saved copy", async () => {
    let mode = "ok";
    const t = load({
      http: (_m, _url, o) => {
        if (mode === "ok") return ok200(catalogJson([entry({})]));
        if (mode === "304") {
          assert.equal(o.headers["If-None-Match"], '"e1"');
          return { status: 304, responseText: "", getResponseHeader: () => null };
        }
        throw new Error("down");
      },
    });
    t.s.startup({ id: "a", version: "0.1.0", rootURI: "r/" });
    const A = t.s.Zotero.ZoteroAtlas;
    const first = await A.catalog(true);
    assert.equal(first.plugins.length, 1);
    mode = "304";
    assert.equal((await A.catalog(true)).plugins.length, 1);
    mode = "down";
    assert.equal((await A.catalog(true)).plugins.length, 1, "kept after a failed fetch");
    const fresh = load({
      http: () => {
        throw new Error("down");
      },
    });
    fresh.s.startup({ id: "a", version: "0.1.0", rootURI: "r/" });
    await assert.rejects(fresh.s.Zotero.ZoteroAtlas.catalog(true), /couldn't be fetched/);
  });

  await run(
    "usage: weekly, on change, kept for retry when the server is down, deleted when the box is unticked",
    async () => {
      let down = false;
      const t = load({
        http: (_m, url) => {
          if (url === CATALOG_URL) return ok200(catalogJson([]));
          if (down) throw new Error("503");
          return { status: 204 };
        },
        addons: [{ id: "a@x", type: "extension", version: "1.0", isActive: true }],
      });
      t.prefs["extensions.zotero-atlas.usage"] = "yes";
      t.prefs["extensions.zotero-atlas.id"] = "11111111-1111-4111-8111-111111111111";
      const hash = "a@x@1.0:1";
      t.prefs["extensions.zotero-atlas.state"] = JSON.stringify({
        sentAt: Date.now() - 8 * 24 * 3600 * 1000,
        sentHash: hash,
      });
      t.s.startup({ id: "a", version: "0.1.0", rootURI: "r/" });
      t.flush();
      await settle(20);
      const posts = () =>
        t.http.filter((h) => h.method === "POST").map((h) => JSON.parse(h.body).event);
      assert.deepEqual(posts(), ["weekly"]);
      t.addons.push({ id: "b@x", type: "extension", version: "2.0", isActive: true });
      down = true;
      await t.s.maybeSend(await t.s.installed());
      assert.deepEqual(posts(), ["weekly", "changed"]);
      assert.equal(
        JSON.parse(t.prefs["extensions.zotero-atlas.state"]).sentHash,
        hash,
        "a failed send changes nothing",
      );
      down = false;
      await t.s.maybeSend(await t.s.installed());
      assert.deepEqual(posts(), ["weekly", "changed", "changed"]);
      assert.equal(
        JSON.parse(t.prefs["extensions.zotero-atlas.state"]).sentHash,
        "a@x@1.0:1\nb@x@2.0:1",
      );
      await t.s.maybeSend(await t.s.installed());
      assert.equal(posts().length, 3, "nothing to send");
      t.s.Zotero.ZoteroAtlas.usage.set("no");
      await settle();
      const del = t.http.find((h) => h.method === "DELETE");
      assert.equal(del.url, `${USAGE_URL}/11111111-1111-4111-8111-111111111111`);
      assert.equal(t.prefs["extensions.zotero-atlas.id"], "");
      assert.equal(JSON.parse(t.prefs["extensions.zotero-atlas.state"]).sentAt, 0);
      t.s.Zotero.ZoteroAtlas.usage.set("yes");
      await settle();
      assert.deepEqual(posts(), ["weekly", "changed", "changed", "first-run"]);
      assert.ok(t.prefs["extensions.zotero-atlas.id"], "a new ID");
    },
  );

  await run("usage: one weekly report per calendar week (UTC, from Monday)", async () => {
    const t = load({
      http: (_m, url) => (url === CATALOG_URL ? ok200(catalogJson([])) : { status: 204 }),
      addons: [{ id: "a@x", type: "extension", version: "1.0", isActive: true }],
    });
    let now = Date.parse("2026-11-29T23:59:00Z"); // a Sunday
    t.s.Date = class extends Date {
      static now() {
        return now;
      }
    };
    t.prefs["extensions.zotero-atlas.usage"] = "yes";
    t.prefs["extensions.zotero-atlas.id"] = "11111111-1111-4111-8111-111111111111";
    t.prefs["extensions.zotero-atlas.state"] = JSON.stringify({
      sentAt: Date.parse("2026-11-23T00:01:00Z"), // that week's Monday
      sentHash: "a@x@1.0:1",
    });
    const posts = () =>
      t.http.filter((h) => h.method === "POST").map((h) => JSON.parse(h.body).event);
    const all = async () => t.s.maybeSend(await t.s.installed());
    await all();
    assert.deepEqual(posts(), [], "six days later, the same week: nothing");
    now = Date.parse("2026-11-30T00:01:00Z"); // two minutes later, a new week
    await all();
    assert.deepEqual(posts(), ["weekly"]);
    now = Date.parse("2026-12-06T23:00:00Z");
    await all();
    assert.deepEqual(posts(), ["weekly"], "once a week, however often it checks");
    now = Date.parse("2026-12-07T09:00:00Z");
    await all();
    assert.deepEqual(posts(), ["weekly", "weekly"]);
  });

  await run(
    "removal: with sharing on, removing Atlas deletes its record and is counted; nothing else is",
    async () => {
      const ID_ = "11111111-1111-4111-8111-111111111111";
      const dels = (t) => t.http.filter((h) => h.method === "DELETE").map((h) => h.url);
      const t = load({ http: () => ({ status: 204 }) });
      t.prefs["extensions.zotero-atlas.usage"] = "yes";
      t.prefs["extensions.zotero-atlas.id"] = ID_;
      t.s.uninstall({}, 6);
      assert.deepEqual(dels(t), [`${USAGE_URL}/${ID_}?reason=removed`]);
      assert.deepEqual(t.prefs, {}, "and everything is cleared as before");
      // The server down: Atlas is removed all the same.
      const down = load({
        http: () => {
          throw new Error("503");
        },
      });
      down.prefs["extensions.zotero-atlas.usage"] = "yes";
      down.prefs["extensions.zotero-atlas.id"] = ID_;
      down.s.uninstall({}, 6);
      await settle();
      assert.deepEqual(down.prefs, {});
      for (const [usage, id, reason] of [
        ["no", ID_, 6], // sharing off
        ["yes", "", 6], // no ID yet
        ["yes", ID_, 7], // an update
        ["yes", ID_, 4], // turned off
      ]) {
        const u = load({ http: () => ({ status: 204 }) });
        u.prefs["extensions.zotero-atlas.usage"] = usage;
        u.prefs["extensions.zotero-atlas.id"] = id;
        u.s.uninstall({}, reason);
        assert.deepEqual(dels(u), [], `nothing sent (${usage}, ${id ? "ID" : "no ID"}, ${reason})`);
      }
    },
  );

  await run(
    "install: refuses an unanalysed file, cancel installs nothing, a wrong hash installs nothing, success",
    async () => {
      const t = load({ answer: [1, 0, 0] });
      t.s.startup({ id: "a", version: "0.1.0", rootURI: "r/" });
      const A = t.s.Zotero.ZoteroAtlas;
      const e = entry({});
      let r = await A.install(e, build({ sha256: null }), t.window);
      assert.ok(!r.ok && /haven't analysed/.test(r.message));
      assert.equal(t.installs.length, 0);
      r = await A.install(e, null, t.window);
      assert.ok(!r.ok && /No listed version/.test(r.message));
      r = await A.install(e, e.file, t.window);
      assert.ok(!r.ok && r.cancelled);
      assert.equal(t.installs.length, 0);
      assert.ok(/grade A: every code check came out low/.test(t.dialogs[0].text));
      assert.ok(/SHA-256 aaaaaaaaaaaa/.test(t.dialogs[0].text));
      t.installError = -2;
      r = await A.install(e, e.file, t.window);
      assert.ok(!r.ok && /doesn't match the one we analysed/.test(r.message));
      assert.deepEqual(t.installs[0].opts.hash, `sha256:${"a".repeat(64)}`);
      t.installError = 0;
      r = await A.install(e, e.file, t.window);
      assert.ok(r.ok && /is installed/.test(r.message));
      assert.ok(
        t.timers.some((x) => x.ms === 5000),
        "a check follows an install",
      );
    },
  );

  await run(
    "installChecked (after the window's sheet): no dialog of its own, same refusals, same hash check",
    async () => {
      const t = load({ answer: [1] });
      t.s.startup({ id: "a", version: "1.3.0", rootURI: "r/" });
      const A = t.s.Zotero.ZoteroAtlas;
      const e = entry({});
      let r = await A.installChecked(e, build({ sha256: null }));
      assert.ok(!r.ok && /haven't analysed/.test(r.message));
      r = await A.installChecked(e, null);
      assert.ok(!r.ok && /No listed version/.test(r.message));
      assert.equal(t.installs.length, 0);
      r = await A.installChecked(e, e.file);
      assert.ok(r.ok && /is installed/.test(r.message));
      assert.equal(t.dialogs.length, 0, "the sheet asked, not a dialog");
      assert.deepEqual(t.installs[0].opts.hash, `sha256:${"a".repeat(64)}`);
    },
  );

  await run(
    "pictures: only icons and shots from the directory's repository, never another host or path",
    async () => {
      const t = load();
      t.s.startup({ id: "a", version: "1.3.0", rootURI: "r/" });
      const A = t.s.Zotero.ZoteroAtlas;
      const base =
        "https://raw.githubusercontent.com/iliasbeshimov/zoteroplugins.org/main/site/public/";
      assert.equal(A.assetURL("shots/zoplicate.jpg"), `${base}shots/zoplicate.jpg`);
      assert.equal(A.iconURL({ slug: "zoplicate", icon: true }), `${base}icons/zoplicate.png`);
      assert.equal(A.iconURL({ slug: "zoplicate", icon: false }), null);
      assert.equal(A.iconURL({ slug: "zoplicate" }), null, "a catalogue from before icons");
      for (const bad of [
        "https://example.org/x.png",
        "//example.org/x.png",
        "shots/../../x.jpg",
        "icons/x.svg",
        "data/generated/catalog.json",
        "shots/x.jpg?y=1",
        null,
        42,
      ])
        assert.equal(A.assetURL(bad), null, String(bad));
      assert.equal(A.iconURL({ slug: "../x", icon: true }), null);
    },
  );

  await run(
    "ratings: a slow hash of Zotero's key, never the key; exactly these fields; the list ID only while sending",
    async () => {
      const t = load({ http: () => ({ status: 204, responseText: "" }) });
      t.s.startup({ id: "a", version: "0.2.0", rootURI: "r/" });
      const A = t.s.Zotero.ZoteroAtlas;
      const win = { crypto: require("node:crypto").webcrypto, TextEncoder };
      const target = { slug: "x", addon: "x@example.org", version: "1.2.0", name: "X" };
      const r = await A.ratings.rate({ ...target, stars: 4, text: "  Good.  " }, win);
      assert.ok(r.ok, r.message);
      const req = t.http.at(-1);
      assert.equal(req.url, "https://zoteroatlas.com/api/v1/ratings");
      const sent = JSON.parse(req.body);
      assert.deepEqual(Object.keys(sent).sort(), [
        "addon",
        "atlas",
        "os",
        "rater",
        "slug",
        "stars",
        "text",
        "version",
        "zotero",
      ]);
      const expected = require("node:crypto")
        .pbkdf2Sync("AbCd2345", "zotero-atlas ratings v1", 600000, 32, "sha256")
        .toString("hex");
      assert.equal(sent.rater, expected, "PBKDF2 of the local user key");
      assert.ok(!req.body.includes("AbCd2345"), "the key itself is never sent");
      assert.equal(sent.text, "Good.");
      assert.deepEqual(
        [sent.stars, sent.version, sent.atlas, sent.os],
        [4, "1.2.0", "0.2.0", "mac"],
      );
      assert.equal(A.ratings.rated("x", "1.2.0").stars, 4);
      assert.equal(A.ratings.rated("x", "1.1.0"), null);

      t.prefs["extensions.zotero-atlas.usage"] = "yes";
      t.prefs["extensions.zotero-atlas.id"] = "12345678-1234-4123-8123-123456789abc";
      await A.ratings.rate({ ...target, stars: 2 }, win);
      const again = JSON.parse(t.http.at(-1).body);
      assert.equal(again.install, "12345678-1234-4123-8123-123456789abc");
      assert.equal(again.rater, expected, "same Zotero, same ID");
      assert.equal(again.text, null);

      const n = t.http.length;
      assert.equal((await A.ratings.rate({ ...target, stars: 0 }, win)).ok, false);
      assert.equal((await A.ratings.rate({ ...target, stars: 6 }, win)).ok, false);
      assert.equal(t.http.length, n, "nothing sent without one to five stars");

      t.httpHandler = () => {
        const e = new Error("HTTP 429");
        e.status = 429;
        throw e;
      };
      const busy = await A.ratings.rate({ ...target, stars: 5 }, win);
      assert.ok(!busy.ok && /Too many ratings/.test(busy.message));
      assert.equal(A.ratings.rated("x", "1.2.0").stars, 2, "a failed rating isn't remembered");
    },
  );

  await run("ratings: a removed plugin can be rated for 30 days, then it's forgotten", async () => {
    const e = entry({});
    const x = {
      id: "x@example.org",
      type: "extension",
      name: "X",
      version: "1.1.0",
      isActive: true,
    };
    const t = load({ addons: [x], http: () => ok200(catalogJson([e])) });
    t.s.startup({ id: "a", version: "0.2.0", rootURI: "r/" });
    const A = t.s.Zotero.ZoteroAtlas;
    await A.review(true);
    assert.deepEqual(A.ratings.removed(), []);
    t.addons = [];
    await A.review(false);
    const gone = A.ratings.removed();
    assert.equal(gone.length, 1);
    assert.deepEqual(
      { id: gone[0].id, slug: gone[0].slug, name: gone[0].name, version: gone[0].version },
      { id: "x@example.org", slug: "x", name: "X", version: "1.1.0" },
    );
    t.addons = [x];
    await A.review(false);
    assert.deepEqual(A.ratings.removed(), [], "installed again: not listed as removed");
    t.addons = [];
    await A.review(false);
    const st = JSON.parse(t.prefs["extensions.zotero-atlas.state"]);
    st.removed["x@example.org"].at = Date.now() - 31 * 24 * 3600 * 1000;
    t.prefs["extensions.zotero-atlas.state"] = JSON.stringify(st);
    await A.review(false);
    assert.deepEqual(A.ratings.removed(), [], "forgotten after 30 days");
  });

  await run(
    "remove: stopped at once with Undo; Undo puts it back; done, it's deleted and can be rated",
    async () => {
      const x = {
        id: "x@example.org",
        type: "extension",
        name: "X",
        version: "1.2.0",
        isActive: true,
      };
      const y = { id: "y@x", type: "extension", name: "Y", version: "2.0", isActive: true };
      const t = load({ addons: [x, y], http: () => ok200(catalogJson([entry({})])) });
      t.prefs["extensions.zotero-atlas.usage"] = "yes";
      t.prefs["extensions.zotero-atlas.id"] = "abc";
      t.s.startup({ id: "a", version: "1.5.0", rootURI: "r/" });
      const A = t.s.Zotero.ZoteroAtlas;
      await A.review(true);

      assert.deepEqual(await A.decide.remove("x@example.org"), { ok: true });
      assert.deepEqual(ops(t), ["removing:x@example.org"], "stopped, not deleted yet");
      let mine = (await t.s.installed()).find((a) => a.id === "x@example.org");
      assert.equal(mine.removing, true);
      // Being removed: not in what's sent, nothing more said about it, nothing remembered as gone.
      const sent = await A.usage.payload("weekly");
      assert.deepEqual(
        sent.plugins.map((p) => p.id),
        ["y@x"],
      );
      const rv = await A.review(false);
      assert.deepEqual(rv.items.find((i) => i.addon.id === "x@example.org").alerts, []);
      assert.deepEqual(A.ratings.removed(), []);

      assert.equal(await A.decide.undoRemove("x@example.org"), true);
      mine = (await t.s.installed()).find((a) => a.id === "x@example.org");
      assert.equal(mine.removing, false);
      assert.equal(mine.enabled, true, "Undo: running again");

      await A.decide.remove("x@example.org");
      await A.decide.finishRemove();
      assert.deepEqual(ops(t), [
        "removing:x@example.org",
        "kept:x@example.org",
        "removing:x@example.org",
        "removed:x@example.org",
      ]);
      await settle();
      t.flush();
      await settle(20);
      assert.deepEqual(
        A.ratings.removed().map((g) => [g.id, g.slug, g.version]),
        [["x@example.org", "x", "1.2.0"]],
        "gone: in Removed in the last 30 days, to rate",
      );
      await A.decide.finishRemove();
      assert.equal(ops(t).length, 4, "finishing again does nothing");
    },
  );

  await run(
    "remove: never Atlas itself; Zotero's refusal is said, and nothing changes",
    async () => {
      const x = { id: "x@example.org", type: "extension", name: "X", version: "1", isActive: true };
      const t = load({ addons: [x] });
      t.s.startup({ id: "a", version: "1.5.0", rootURI: "r/" });
      const A = t.s.Zotero.ZoteroAtlas;
      const self = await A.decide.remove("atlas@zoteroatlas.com");
      assert.equal(self.ok, false);
      assert.deepEqual(await A.decide.remove("nope@x"), {
        ok: false,
        message: "It isn't installed any more.",
      });
      t.uninstallError = "locked";
      const r = await A.decide.remove("x@example.org");
      assert.equal(r.ok, false);
      assert.match(r.message, /Tools → Plugins/);
      assert.deepEqual(ops(t), []);
      await A.decide.finishRemove();
      assert.deepEqual(ops(t), [], "nothing to finish");
      assert.equal(await A.decide.undoRemove("x@example.org"), false, "nothing to undo");
    },
  );

  await run("turn off and on, and what Zotero allows for each plugin", async () => {
    const x = { id: "x@example.org", type: "extension", name: "X", version: "1", isActive: true };
    const sys = {
      id: "sys@x",
      type: "extension",
      name: "Locked",
      version: "1",
      isActive: true,
      permissions: 4, // can be turned off, not removed
    };
    const t = load({ addons: [x, sys] });
    t.s.startup({ id: "a", version: "1.5.0", rootURI: "r/" });
    const A = t.s.Zotero.ZoteroAtlas;
    assert.equal(await A.decide.off("x@example.org"), true);
    assert.equal(await A.decide.on("x@example.org"), true);
    assert.deepEqual(ops(t), ["disabled:x@example.org", "enabled:x@example.org"]);
    assert.equal(await A.decide.on("nope@x"), false);
    const locked = (await t.s.installed()).find((a) => a.id === "sys@x");
    assert.deepEqual([locked.canRemove, locked.canOff, locked.canOn], [false, true, false]);
  });

  await run("worksWith and fileFor compare versions the way Zotero does", async () => {
    const t = load();
    t.s.startup({ id: "a", version: "0.1.0", rootURI: "r/" });
    const A = t.s.Zotero.ZoteroAtlas;
    assert.equal(A.worksWith(build({ min: "7.0", max: "10.*" }), "10.0.7"), true);
    assert.equal(A.worksWith(build({ min: "7.0", max: "10.0" }), "10.0.7"), false);
    assert.equal(A.worksWith(build({ min: "7.0", max: "10.0.2" }), "10.0.4"), false);
    assert.equal(A.worksWith(build({ min: "11.0", max: "11.*" }), "10.0.7"), false);
    assert.equal(A.worksWith(build({ supports: [] }), "10.0.7"), false);
    const e = entry({
      supports: [11],
      file: build({ min: "11.0", max: "11.*", supports: [11] }),
      builds: [build({ name: "z10.xpi", supports: [10] })],
    });
    assert.equal(A.fileFor(e, "10.0.7").name, "z10.xpi");
    assert.equal(A.fileFor(entry({ supports: [] }), "10.0.7"), null);
    assert.equal(A.fileFor(entry({}), "10.0.7").name, "x.xpi");
  });

  const ADV_URL =
    "https://raw.githubusercontent.com/iliasbeshimov/zoteroplugins.org/main/data/advisories.json";
  const sha = (c) => c.repeat(64);
  const advJson = (advisories) =>
    JSON.stringify({ schemaVersion: 1, updatedAt: "2026-11-09T00:00:00Z", advisories });

  await run(
    "holdDecision: never for unlisted plugins; unchecked, worse, blocked, advisory, pinned",
    async () => {
      const t = load();
      const e = entry({
        grade: "A",
        version: "1.2.0",
        file: build({ sha256: sha("b") }),
        previous: [
          { version: "1.1.0", grade: "A", file: build({ sha256: sha("c") }) },
          { version: "1.0.0", grade: "B", file: build({ sha256: sha("d") }) },
        ],
      });
      const d = (o) =>
        t.s.holdDecision({
          entry: e,
          id: e.id,
          v: "1.2.0",
          from: "1.1.0",
          sha256: sha("b"),
          adv: [],
          ...o,
        });
      assert.deepEqual(d({ entry: null }), { hold: false }, "not listed: never held");
      assert.deepEqual(d({}), { hold: false }, "checked, same grade: installs");
      assert.equal(d({ sha256: sha("f") }).reason, "unchecked", "a file we never analysed");
      assert.equal(d({ sha256: null }).reason, "unchecked");
      assert.equal(d({ pinned: true }).reason, "pinned");
      const worse = t.s.holdDecision({
        entry: { ...e, grade: "B" },
        id: e.id,
        v: "1.2.0",
        from: "1.1.0",
        sha256: sha("b"),
        adv: [],
      });
      assert.deepEqual(worse, { hold: true, reason: "worse", grade: "B", before: "A" });
      assert.deepEqual(
        t.s.holdDecision({
          entry: e,
          id: e.id,
          v: "1.2.0",
          from: "1.0.0",
          sha256: sha("b"),
          adv: [],
        }),
        { hold: false },
        "better than the B you had",
      );
      assert.equal(d({ entry: { ...e, blocked: "crashes" } }).reason, "blocked");
      const adv = [{ addon: e.id, affects: { min: "1.2.0", max: null }, severity: "critical" }];
      assert.equal(d({ adv }).reason, "advisory");
      assert.equal(
        d({ adv: [{ ...adv[0], affects: { min: null, max: "1.1.9" } }] }).hold,
        false,
        "an advisory for older versions doesn't hold this one",
      );
      assert.equal(
        d({ entry: { ...e, grade: "–" } }).reason,
        "unchecked",
        "a file we couldn't grade waits",
      );
    },
  );

  await run(
    "holding: the update listener pauses unchecked updates, lets checked ones through",
    async () => {
      const e = entry({ grade: "A", version: "1.2.0", file: build({ sha256: sha("b") }) });
      const t = load({
        http: (_m, url) => (url === CATALOG_URL ? ok200(catalogJson([e])) : ok200(advJson([]))),
        addons: [
          { id: "x@example.org", type: "extension", name: "X", version: "1.1.0", isActive: true },
        ],
      });
      t.prefs["extensions.zotero-atlas.usage"] = "no";
      t.prefs["extensions.zotero-atlas.updates"] = "hold";
      t.s.startup({ id: "a", version: "1.0.0", rootURI: "r/" });
      await t.s.Zotero.ZoteroAtlas.catalog(true);
      const L = t.AM.installListeners[0];
      const inst = (o) => ({
        version: "1.2.0",
        file: {},
        existingAddon: { id: "x@example.org", version: "1.1.0", name: "X" },
        state: 6,
        install() {
          t.log.push("resumed");
        },
        ...o,
      });
      t.s.fileSha256 = () => sha("b");
      assert.equal(L.onDownloadEnded(inst()), undefined, "checked and not worse: installs");
      t.s.fileSha256 = () => sha("9");
      assert.equal(L.onDownloadEnded(inst()), false, "a file we haven't checked waits");
      let st = JSON.parse(t.prefs["extensions.zotero-atlas.state"]);
      assert.equal(st.held["x@example.org"].reason, "unchecked");
      assert.equal(st.held["x@example.org"].from, "1.1.0");
      assert.equal(
        L.onDownloadEnded(inst({ existingAddon: null })),
        undefined,
        "a new install is never held",
      );
      assert.equal(
        L.onDownloadEnded(
          inst({ existingAddon: { id: "atlas@zoteroatlas.com", version: "0.2.0" } }),
        ),
        undefined,
        "Atlas updates itself as usual",
      );
      assert.equal(
        L.onDownloadEnded(inst({ existingAddon: { id: "other@x", version: "1" } })),
        undefined,
        "a plugin we don't list is never held",
      );
      // "Update anyway": the paused download goes ahead, once.
      assert.equal(await t.s.Zotero.ZoteroAtlas.decide.update("x@example.org"), true);
      assert.ok(t.log.includes("resumed"));
      st = JSON.parse(t.prefs["extensions.zotero-atlas.state"]);
      assert.ok(!st.held["x@example.org"], "no longer held");
      t.prefs["extensions.zotero-atlas.updates"] = "off";
      assert.equal(L.onDownloadEnded(inst()), undefined, "holding off: Zotero's updates as usual");
    },
  );

  await run(
    "holding: an update waiting for our check goes ahead once the catalogue knows it",
    async () => {
      let plugins = [entry({ grade: "A", version: "1.1.0", file: build({ sha256: sha("a") }) })];
      const t = load({
        http: (_m, url) => (url === CATALOG_URL ? ok200(catalogJson(plugins)) : ok200(advJson([]))),
        addons: [
          { id: "x@example.org", type: "extension", name: "X", version: "1.1.0", isActive: true },
        ],
      });
      t.prefs["extensions.zotero-atlas.usage"] = "no";
      t.prefs["extensions.zotero-atlas.updates"] = "hold";
      t.s.startup({ id: "a", version: "1.0.0", rootURI: "r/" });
      const A = t.s.Zotero.ZoteroAtlas;
      await A.catalog(true);
      t.s.fileSha256 = () => sha("b");
      const inst = {
        version: "1.2.0",
        file: {},
        existingAddon: { id: "x@example.org", version: "1.1.0", name: "X" },
        state: 0,
        install() {},
      };
      assert.equal(t.AM.installListeners[0].onDownloadEnded(inst), false);
      let rv = await A.review(false);
      const al = rv.items[0].alerts.find((a) => a.flag === "waiting");
      assert.equal(al.level, "info", "waiting for our check is quiet: no dot");
      assert.equal(t.s.unseen(rv).length, 0);
      // A week without our check: it's yours to decide.
      const week = JSON.parse(t.prefs["extensions.zotero-atlas.state"]);
      const at = week.held["x@example.org"].at;
      week.held["x@example.org"].at = Date.now() - 8 * 24 * 3600 * 1000;
      t.prefs["extensions.zotero-atlas.state"] = JSON.stringify(week);
      const late = (await A.review(false)).items[0].alerts.find((a) => a.flag === "held");
      assert.equal(late.level, "important");
      assert.match(late.text, /^Update 1\.2\.0 has waited a week/);
      week.held["x@example.org"].at = at;
      t.prefs["extensions.zotero-atlas.state"] = JSON.stringify(week);
      // Next day: the catalogue has analysed 1.2.0, graded A.
      plugins = [
        entry({
          grade: "A",
          version: "1.2.0",
          file: build({ sha256: sha("b") }),
          previous: [{ version: "1.1.0", grade: "A", file: build({ sha256: sha("a") }) }],
        }),
      ];
      await A.catalog(true);
      await t.s.releaseHeld();
      assert.ok(t.log.includes("findUpdates:x@example.org"), "asks Zotero for the update again");
      assert.ok(t.log.some((l) => l.startsWith("install:x@example.org")));
      assert.ok(!JSON.parse(t.prefs["extensions.zotero-atlas.state"]).held["x@example.org"]);
      // Graded lower instead: it now needs you.
      const held = JSON.parse(t.prefs["extensions.zotero-atlas.state"]);
      held.held = {
        "x@example.org": { version: "1.2.0", from: "1.1.0", reason: "unchecked", at: Date.now() },
      };
      t.prefs["extensions.zotero-atlas.state"] = JSON.stringify(held);
      plugins[0].grade = "B";
      await A.catalog(true);
      await t.s.releaseHeld();
      const h = JSON.parse(t.prefs["extensions.zotero-atlas.state"]).held["x@example.org"];
      assert.deepEqual([h.reason, h.grade, h.before], ["worse", "B", "A"]);
      rv = await A.review(false);
      const need = rv.items[0].alerts.find((a) => a.flag === "held");
      assert.equal(need.level, "important");
      assert.equal(
        need.text,
        "Update 1.2.0 held: graded B, lower than the A of the version you have.",
      );
      // "Keep 1.1.0": quiet from then on.
      A.decide.keep("x@example.org");
      await settle();
      rv = await A.review(false);
      assert.deepEqual(
        rv.items[0].alerts.map((a) => [a.flag, a.level]),
        [["kept", "info"]],
      );
    },
  );

  await run(
    "a plugin you turned off: no dot and no notice; turned back on, it needs you again",
    async () => {
      const plugins = [
        entry({ id: "held@x", name: "Held", slug: "held" }),
        entry({
          id: "drop@x",
          name: "Drop",
          grade: "B",
          because: "it launches programs on your computer",
          slug: "drop",
        }),
        entry({
          id: "dis@x",
          name: "Dis",
          supports: [11],
          file: build({ min: "11.0", max: "11.*", supports: [11] }),
          builds: [build({ name: "dis-z10.xpi", supports: [10], min: "10.0", max: "10.*" })],
          slug: "dis",
        }),
      ];
      const t = load({
        http: (_m, url) => (url === CATALOG_URL ? ok200(catalogJson(plugins)) : ok200(advJson([]))),
        addons: [
          {
            id: "held@x",
            type: "extension",
            version: "1.2.0",
            isActive: false,
            userDisabled: true,
          },
          {
            id: "drop@x",
            type: "extension",
            version: "1.2.0",
            isActive: false,
            userDisabled: true,
          },
          // Zotero turned this one off, not you: a version that works still needs you.
          { id: "dis@x", type: "extension", version: "1.2.0", isActive: false, appDisabled: true },
        ],
      });
      t.prefs["extensions.zotero-atlas.usage"] = "no";
      t.prefs["extensions.zotero-atlas.updates"] = "hold";
      t.prefs["extensions.zotero-atlas.state"] = JSON.stringify({
        seen: { "drop@x": { grade: "A", version: "1.2.0" } },
        held: {
          "held@x": {
            version: "1.3.0",
            from: "1.2.0",
            reason: "worse",
            grade: "C",
            before: "A",
            at: Date.now(),
          },
          "dis@x": {
            version: "1.3.0",
            from: "1.2.0",
            reason: "worse",
            grade: "C",
            before: "A",
            at: Date.now(),
          },
        },
      });
      t.s.startup({ id: "a", version: "1.5.1", rootURI: "r/" });
      const A = t.s.Zotero.ZoteroAtlas;
      let rv = await A.review(true);
      const of = (id) => rv.items.find((i) => i.addon.id === id).alerts;
      assert.deepEqual(
        of("held@x").map((a) => [a.flag, a.level, a.text]),
        [
          [
            "held",
            "info",
            "Update 1.3.0 held: graded C, lower than the A of the version you have. It's turned off.",
          ],
        ],
        "still listed, without the dot",
      );
      assert.deepEqual(
        of("drop@x").map((a) => [a.flag, a.level]),
        [["grade-drop", "info"]],
      );
      assert.deepEqual(
        of("dis@x").map((a) => [a.flag, a.level]),
        [
          ["held", "important"],
          ["disabled-fix", "important"],
        ],
        "turned off by Zotero: still needs you",
      );
      assert.deepEqual(
        [...new Set(t.s.unseen(rv).map((a) => a.item.addon.id))],
        ["dis@x"],
        "the dot is only for the plugin Zotero turned off",
      );
      assert.deepEqual(
        rv.fresh.map((f) => f.flag),
        ["held", "disabled-fix"],
        "no notice for the plugins you turned off",
      );
      // Turned back on: the held update needs you, with the dot and one notice.
      const h = t.addons.find((a) => a.id === "held@x");
      h.isActive = true;
      h.userDisabled = false;
      rv = await A.review(false);
      assert.deepEqual(
        of("held@x").map((a) => [a.flag, a.level, a.text]),
        [
          [
            "held",
            "important",
            "Update 1.3.0 held: graded C, lower than the A of the version you have.",
          ],
        ],
      );
      assert.ok(
        t.s.unseen(rv).some((a) => a.item.addon.id === "held@x"),
        "the dot is back",
      );
      assert.deepEqual(
        rv.fresh.map((f) => f.text),
        ["Update 1.3.0 held: graded C, lower than the A of the version you have."],
        "one notice, now",
      );
    },
  );

  await run("the red dot, the bar and the notices: once each, cleared by looking", async () => {
    const e = entry({ id: "bad@x", name: "Bad", blocked: "it uploads your library" });
    const t = load({
      http: (_m, url) => (url === CATALOG_URL ? ok200(catalogJson([e])) : ok200(advJson([]))),
      addons: [{ id: "bad@x", type: "extension", name: "Bad", version: "1.2.0", isActive: true }],
    });
    t.prefs["extensions.zotero-atlas.usage"] = "no";
    t.prefs["extensions.zotero-atlas.updates"] = "hold";
    t.s.startup({ id: "a", version: "1.0.0", rootURI: "r/" });
    t.s.onMainWindowLoad({ window: t.window });
    t.flush();
    await settle(20);
    const button = t.toolbar.children[0];
    const banner = t.pane.children[0];
    assert.equal(button.attrs.attention, "true", "a red dot");
    assert.equal(button.attrs.tooltiptext, "Zotero Atlas: 1 thing to look at");
    assert.equal(banner.attrs.collapsed, undefined, "the bar shows");
    const bar = banner.children[0];
    assert.equal(bar.children[0].textContent, "Bad is blocked by Zotero: it uploads your library.");
    assert.deepEqual(
      bar.children.filter((c) => c.tag === "a").map((c) => c.textContent),
      ["Turn it off", "What we know"],
    );
    assert.deepEqual(t.notices, ["Bad is blocked by Zotero: it uploads your library."]);
    t.s.Zotero.ZoteroAtlas.ack();
    assert.equal(button.attrs.attention, undefined, "looked at: no dot");
    assert.equal(banner.attrs.collapsed, undefined, "the bar stays until dealt with or closed");
    bar.children.find((c) => c.tag === "a").click();
    await settle();
    assert.ok(t.log.includes("disabled:bad@x"), "Turn it off turns it off");
    bar.children.find((c) => c.attrs.class === "close-btn").click();
    assert.equal(banner.attrs.collapsed, "true", "closed");
    await t.s.Zotero.ZoteroAtlas.review(false);
    assert.equal(t.notices.length, 1, "each notice once");
    assert.equal(banner.attrs.collapsed, "true", "stays closed");
  });

  const DAYS = 24 * 3600 * 1000;
  const STATE = "extensions.zotero-atlas.state";
  const getState = (t) => JSON.parse(t.prefs[STATE]);
  const putState = (t, st) => {
    t.prefs[STATE] = JSON.stringify(st);
  };
  /** Pretends Atlas first saw each of these add-ons `days` ago. */
  const age = (t, days) => {
    const st = getState(t);
    for (const [id, d] of Object.entries(days)) st.seen[id].since = Date.now() - d * DAYS;
    putState(t, st);
  };
  const addon = (id, name, o = {}) => ({
    id,
    type: "extension",
    name,
    version: "1.0.0",
    isActive: true,
    ...o,
  });

  await run(
    "asking for ratings: two weeks in, three at a time, a blue dot that looking clears, once a month",
    async () => {
      const ids = ["a", "b", "c", "d", "off"];
      const plugins = ids.map((k) =>
        entry({ slug: k, id: `${k}@x`, name: k.toUpperCase(), version: "1.0.0" }),
      );
      const t = load({
        http: (_m, url) =>
          url === CATALOG_URL
            ? ok200(catalogJson(plugins))
            : url.includes("/ratings")
              ? { status: 204, responseText: "" }
              : ok200(advJson([])),
        addons: [
          ...ids.map((k) => addon(`${k}@x`, k.toUpperCase(), { isActive: k !== "off" })),
          addon("unlisted@x", "Unlisted"),
        ],
      });
      t.prefs["extensions.zotero-atlas.usage"] = "no";
      t.prefs["extensions.zotero-atlas.updates"] = "hold";
      t.s.startup({ id: "a", version: "1.0.0", rootURI: "r/" });
      t.s.onMainWindowLoad({ window: t.window });
      t.flush();
      await settle(20);
      const A = t.s.Zotero.ZoteroAtlas;
      const button = t.toolbar.children[0];
      assert.equal(button.attrs.attention, undefined, "nothing to rate on day one");
      assert.deepEqual(A.ratings.asking(), []);
      assert.equal(
        getState(t).seen["a@x"].early,
        true,
        "there before Atlas: in use at least that long",
      );

      // 13 days: still too soon.
      age(t, { "a@x": 13, "b@x": 13, "c@x": 13, "d@x": 13, "off@x": 13, "unlisted@x": 13 });
      await A.review(false);
      assert.deepEqual(A.ratings.asking(), []);
      assert.equal(getState(t).askRound, null);

      // Two weeks and more: the three in use longest; never a turned-off or unlisted plugin.
      age(t, { "a@x": 40, "b@x": 30, "c@x": 20, "d@x": 15, "off@x": 50, "unlisted@x": 60 });
      await A.review(false);
      assert.deepEqual(
        A.ratings.asking().map((i) => i.entry.slug),
        ["a", "b", "c"],
      );
      assert.equal(button.attrs.attention, "rate", "a blue dot, not the red one");
      assert.equal(button.attrs.tooltiptext, "Zotero Atlas: 3 plugins to rate");
      assert.deepEqual(t.notices, [], "no notice for ratings, ever");
      assert.ok(!t.http.some((r) => r.url.includes("/ratings")), "asking sends nothing");

      // Opening "Your plugins" clears the dot; the cards stay.
      A.ack();
      assert.equal(button.attrs.attention, undefined);
      assert.equal(A.ratings.asking().length, 3);

      // "Not now" and a rating each take a card away.
      A.ratings.later("b");
      const win = { crypto: require("node:crypto").webcrypto, TextEncoder };
      const r = await A.ratings.rate(
        { slug: "c", addon: "c@x", version: "1.0.0", name: "C", stars: 5 },
        win,
      );
      assert.ok(r.ok, r.message);
      assert.deepEqual(
        A.ratings.asking().map((i) => i.entry.slug),
        ["a"],
      );

      // Within the month: no new round, so D waits.
      await A.review(false);
      assert.deepEqual(getState(t).askRound.slugs, ["a", "b", "c"]);
      assert.equal(button.attrs.attention, undefined);

      // A month on: a new round with the next ready plugin only; asked, put off and rated ones
      // aren't asked about again.
      const st = getState(t);
      st.askRound.at = Date.now() - 31 * DAYS;
      putState(t, st);
      assert.deepEqual(A.ratings.asking(), [], "an old round's cards go");
      await A.review(false);
      assert.deepEqual(
        A.ratings.asking().map((i) => i.entry.slug),
        ["d"],
      );
      assert.equal(button.attrs.attention, "rate");
      assert.equal(button.attrs.tooltiptext, "Zotero Atlas: how is D working? Rate it");

      // Turned off since: its card goes.
      t.addons.find((x) => x.id === "d@x").isActive = false;
      await A.review(false);
      assert.deepEqual(A.ratings.asking(), []);
      assert.equal(button.attrs.attention, undefined);
    },
  );

  await run("asking for ratings: the red dot wins, and looking clears both", async () => {
    const plugins = [
      entry({ id: "bad@x", slug: "bad", name: "Bad", blocked: "it uploads your library" }),
      entry({ id: "good@x", slug: "good", name: "Good" }),
    ];
    const t = load({
      http: (_m, url) => (url === CATALOG_URL ? ok200(catalogJson(plugins)) : ok200(advJson([]))),
      addons: [addon("bad@x", "Bad", { version: "1.2.0" }), addon("good@x", "Good")],
    });
    t.prefs["extensions.zotero-atlas.usage"] = "no";
    t.prefs["extensions.zotero-atlas.updates"] = "hold";
    t.s.startup({ id: "a", version: "1.0.0", rootURI: "r/" });
    t.s.onMainWindowLoad({ window: t.window });
    t.flush();
    await settle(20);
    const A = t.s.Zotero.ZoteroAtlas;
    age(t, { "good@x": 20 });
    await A.review(false);
    const button = t.toolbar.children[0];
    assert.deepEqual(
      A.ratings.asking().map((i) => i.entry.slug),
      ["good"],
    );
    assert.equal(button.attrs.attention, "true", "red wins");
    assert.equal(button.attrs.tooltiptext, "Zotero Atlas: 1 thing to look at");
    A.ack();
    assert.equal(button.attrs.attention, undefined, "both seen");
    assert.ok(getState(t).askRound.seenAt);
  });

  await run(
    "asking for ratings: a plugin installed after Atlas counts from then; an upgrade from before since starts the clock",
    async () => {
      const plugins = [entry({}), entry({ id: "y@x", slug: "y", name: "Y" })];
      const t = load({
        http: (_m, url) => (url === CATALOG_URL ? ok200(catalogJson(plugins)) : ok200(advJson([]))),
        addons: [],
      });
      t.prefs["extensions.zotero-atlas.usage"] = "no";
      // State from an Atlas that didn't keep since: X was already known.
      putState(t, {
        seen: { "x@example.org": { grade: "A", version: "1.2.0", installed: "1.2.0" } },
      });
      t.addons = [addon("x@example.org", "X", { version: "1.2.0" })];
      t.s.startup({ id: "a", version: "1.0.0", rootURI: "r/" });
      const A = t.s.Zotero.ZoteroAtlas;
      await A.review(true);
      let seen = getState(t).seen["x@example.org"];
      assert.ok(Date.now() - seen.since < 60000, "the clock starts now");
      assert.equal(seen.early, true);
      t.addons.push(addon("y@x", "Y"));
      await A.review(false);
      seen = getState(t).seen;
      assert.equal(seen["y@x"].early, undefined, "installed with Atlas there: exact");
      const since = seen["x@example.org"].since;
      await A.review(false);
      assert.equal(getState(t).seen["x@example.org"].since, since, "kept across reviews");
    },
  );

  const openAdv = (o = {}) => ({
    id: "ZPA-2026-001",
    addon: "x@example.org",
    slug: "x",
    name: "X",
    affects: { min: null, max: null },
    severity: "critical",
    title: "can install a hacked package",
    text: "Don't press its install button.",
    fixedIn: null,
    url: "https://zoteroplugins.org/p/x",
    publishedAt: "2026-12-10T19:00:00Z",
    ...o,
  });
  const withAdv = async (advisories, past = []) => {
    const t = load({
      answer: [0, 0, 0],
      http: (_m, url) =>
        url === ADV_URL
          ? ok200(
              JSON.stringify({
                schemaVersion: 1,
                updatedAt: "2026-12-10T19:00:00Z",
                advisories,
                past,
              }),
            )
          : ok200(catalogJson([entry({})])),
    });
    t.s.startup({ id: "a", version: "1.3.0", rootURI: "r/" });
    await t.s.fetchAdvisories(true);
    return t;
  };

  await run(
    "advisories at install: paused refuses every path; warned leads the dialog and defaults to Cancel",
    async () => {
      const e = entry({});
      let t = await withAdv([openAdv({ install: "paused" })]);
      const A = t.s.Zotero.ZoteroAtlas;
      assert.equal(A.advisories(e).length, 1, "the window can ask");
      let r = await A.installChecked(e, e.file);
      assert.ok(!r.ok && /won't install it/.test(r.message), r.message);
      r = await A.install(e, e.file, t.window);
      assert.ok(!r.ok && /won't install it/.test(r.message));
      assert.equal(t.dialogs.length, 0, "no question about a paused install");
      r = await t.s.installFile({ id: e.id, name: e.name, version: "1.1.0", build: e.file });
      assert.ok(!r.ok, "nor another version it covers (going back, moving plugins)");
      assert.equal(t.installs.length, 0);
      t.s.saveState({
        held: { [e.id]: { version: "1.3.0", from: "1.2.0", reason: "advisory", at: 1 } },
      });
      assert.equal(await A.decide.update(e.id), false, "a held paused update stays held");
      assert.ok(t.s.state().held[e.id]);

      // "warned", and an advisory written before the field existed: the user decides.
      for (const a of [openAdv({ install: "warned" }), openAdv({})]) {
        t = await withAdv([a]);
        const B = t.s.Zotero.ZoteroAtlas;
        r = await B.install(e, e.file, t.window);
        assert.ok(r.ok, "installed after an explicit yes");
        assert.match(
          t.dialogs[0].text,
          /^Known security problem: X 1\.2\.0 can install a hacked package\. Don't press its install button\.\n\nX 1\.2\.0, grade A/,
        );
        assert.ok(t.dialogs[0].flags & (1 << 24), "Cancel is the default button");
        r = await B.installChecked(e, e.file);
        assert.ok(r.ok, "after the window's sheet, which leads with the alert");
      }

      // Lifted ones (`past`) are ignored, and so is an advisory for other versions.
      t = await withAdv(
        [openAdv({ affects: { min: null, max: "1.1.9" } })],
        [openAdv({ id: "ZPA-2026-002", install: "paused", liftedAt: "2026-12-11T00:00:00Z" })],
      );
      const C = t.s.Zotero.ZoteroAtlas;
      assert.equal(C.advisories(e).length, 0);
      r = await C.install(e, e.file, t.window);
      assert.ok(r.ok);
      assert.doesNotMatch(t.dialogs[0].text, /Known security problem/);
      assert.equal(t.dialogs[0].flags & (1 << 24), 0, "Install stays the default");
    },
  );

  await run(
    "advisories: checked every hour (a 304 when unchanged), matched by version, critical ones interrupt",
    async () => {
      const e = entry({ id: "q@x", name: "QuickCite" });
      let advFetches = 0;
      let unchanged = false;
      const t = load({
        http: (_m, url, o) => {
          if (url === CATALOG_URL) return ok200(catalogJson([e]));
          assert.equal(url, ADV_URL);
          advFetches++;
          if (unchanged) {
            assert.equal(o.headers["If-None-Match"], '"e1"', "asks only whether it changed");
            return { status: 304, responseText: "", getResponseHeader: () => null };
          }
          return ok200(
            advJson([
              {
                id: "ZPA-2026-001",
                addon: "q@x",
                slug: "x",
                name: "QuickCite",
                affects: { min: "1.0", max: "1.2.0" },
                severity: "critical",
                title: "uploads your library",
                text: "Turn it off and update to 1.2.1.",
                fixedIn: "1.2.1",
                url: "https://zoteroplugins.org/p/x",
                publishedAt: "2026-11-09T00:00:00Z",
              },
            ]),
          );
        },
        addons: [
          { id: "q@x", type: "extension", name: "QuickCite", version: "1.2.0", isActive: true },
        ],
      });
      t.prefs["extensions.zotero-atlas.usage"] = "no";
      t.s.startup({ id: "a", version: "1.0.0", rootURI: "r/" });
      const rv = await t.s.Zotero.ZoteroAtlas.review(true);
      const al = rv.items[0].alerts[0];
      assert.equal(al.level, "critical");
      assert.equal(
        al.text,
        "QuickCite 1.2.0 uploads your library. Turn it off and update to 1.2.1.",
      );
      assert.equal(al.url, "https://zoteroplugins.org/p/x");
      assert.ok(t.files["/data/zotero-atlas/advisories.json"], "kept on disk");
      await t.s.Zotero.ZoteroAtlas.review(false);
      assert.equal(advFetches, 1, "within the hour the saved copy is used");
      const fire = async (ms) => {
        const x = t.timers.find((y) => y.ms === ms);
        assert.ok(x, `a timer of ${ms} ms`);
        t.timers.splice(t.timers.indexOf(x), 1);
        x.fn();
        await settle(20);
      };
      unchanged = true;
      await fire(20000); // the first check, which schedules the advisories
      const before = advFetches;
      await fire(60 * 60 * 1000);
      assert.equal(advFetches, before + 1, "an hour later it asks again");
      assert.ok(
        t.timers.some((x) => x.ms === 60 * 60 * 1000),
        "and again an hour after that",
      );
      const still = await t.s.Zotero.ZoteroAtlas.review(false);
      assert.equal(still.items[0].alerts[0].level, "critical", "a 304 keeps the saved list");
      t.addons[0].version = "1.2.1";
      const fixed = await t.s.Zotero.ZoteroAtlas.review(false);
      assert.ok(!fixed.items[0].alerts.some((a) => a.flag === "advisory"), "1.2.1 isn't affected");
    },
  );

  await run(
    "the installed file: checked, a different copy, or a version we haven't checked",
    async () => {
      const e = entry({
        version: "1.2.0",
        file: build({ sha256: sha("b") }),
        previous: [{ version: "1.1.0", grade: "A", file: build({ sha256: sha("a") }) }],
      });
      const t = load({
        http: (_m, url) => (url === CATALOG_URL ? ok200(catalogJson([e])) : ok200(advJson([]))),
        addons: [
          { id: "x@example.org", type: "extension", name: "X", version: "1.2.0", isActive: true },
        ],
      });
      t.prefs["extensions.zotero-atlas.usage"] = "no";
      t.s.startup({ id: "a", version: "1.0.0", rootURI: "r/" });
      t.s.addonFile = () => ({ path: "/p/x.xpi", fileSize: 10, lastModifiedTime: 1 });
      let hashed = 0;
      let fileHash = sha("b");
      t.s.fileSha256 = () => {
        hashed++;
        return fileHash;
      };
      const lines = async () =>
        (await t.s.Zotero.ZoteroAtlas.review(false)).items[0].alerts.map((a) => a.flag);
      assert.deepEqual(await lines(), [], "the file we checked: nothing to say");
      await lines();
      assert.equal(hashed, 1, "hashed once while the file is unchanged");
      t.s.addonFile = () => ({ path: "/p/x.xpi", fileSize: 11, lastModifiedTime: 2 });
      fileHash = sha("e");
      assert.deepEqual(await lines(), ["different-file"]);
      t.addons[0].version = "1.3.0-beta.1";
      t.s.addonFile = () => ({ path: "/p/x.xpi", fileSize: 12, lastModifiedTime: 3 });
      const rv = await t.s.Zotero.ZoteroAtlas.review(false);
      const u = rv.items[0].alerts.find((a) => a.flag === "unchecked-version");
      assert.equal(
        u.text,
        "We haven't checked 1.3.0-beta.1. The newest version we've checked is 1.2.0.",
      );
      assert.equal(u.level, "info");
    },
  );

  await run(
    "going back: after an update, back to the file we checked, then held until you choose",
    async () => {
      const e = entry({
        version: "1.2.0",
        grade: "B",
        file: build({ sha256: sha("b") }),
        previous: [
          {
            version: "1.1.0",
            grade: "A",
            file: build({
              sha256: sha("a"),
              url: "https://github.com/d/x/releases/download/v1.1.0/x.xpi",
            }),
          },
        ],
      });
      const t = load({
        http: (_m, url) => (url === CATALOG_URL ? ok200(catalogJson([e])) : ok200(advJson([]))),
        addons: [
          { id: "x@example.org", type: "extension", name: "X", version: "1.1.0", isActive: true },
        ],
      });
      t.prefs["extensions.zotero-atlas.usage"] = "no";
      t.prefs["extensions.zotero-atlas.updates"] = "off";
      t.s.startup({ id: "a", version: "1.0.0", rootURI: "r/" });
      const A = t.s.Zotero.ZoteroAtlas;
      await A.review(true);
      t.addons[0].version = "1.2.0"; // Zotero updated it
      let rv = await A.review(false);
      const item = rv.items[0];
      const up = item.alerts.find((a) => a.flag === "updated");
      assert.match(up.text, /^Updated from 1\.1\.0 on .*\. Its grade went from A to B\.$/);
      assert.equal(item.back.version, "1.1.0");
      const r = await A.decide.back(item, t.window);
      assert.ok(r.ok, r.message);
      const inst = t.installs.at(-1);
      assert.equal(inst.url, "https://github.com/d/x/releases/download/v1.1.0/x.xpi");
      assert.equal(inst.opts.hash, `sha256:${sha("a")}`);
      assert.equal(
        JSON.parse(t.prefs["extensions.zotero-atlas.state"]).pinned["x@example.org"],
        "1.1.0",
      );
      t.addons[0].version = "1.1.0";
      rv = await A.review(false);
      assert.deepEqual(
        rv.items[0].alerts.map((a) => a.flag),
        ["pinned"],
      );
      // Zotero offers 1.2.0 again: it waits, even with holding off.
      t.s.fileSha256 = () => sha("b");
      const again = {
        version: "1.2.0",
        file: {},
        existingAddon: { id: "x@example.org", version: "1.1.0", name: "X" },
        state: 0,
        install() {},
      };
      assert.equal(t.AM.installListeners[0].onDownloadEnded(again), false);
      await A.decide.unpin("x@example.org");
      assert.ok(
        t.log.some((l) => l.startsWith("install:x@example.org")),
        "Update: it goes ahead",
      );
      assert.ok(!JSON.parse(t.prefs["extensions.zotero-atlas.state"]).pinned["x@example.org"]);
    },
  );

  await run(
    "a newer version Zotero hasn't installed for 3 days needs you; before that it's quiet",
    async () => {
      const e = entry({ version: "1.2.0" });
      const t = load({
        http: (_m, url) => (url === CATALOG_URL ? ok200(catalogJson([e])) : ok200(advJson([]))),
        addons: [
          { id: "x@example.org", type: "extension", name: "X", version: "1.1.0", isActive: true },
        ],
      });
      t.prefs["extensions.zotero-atlas.usage"] = "no";
      t.s.startup({ id: "a", version: "1.0.0", rootURI: "r/" });
      const A = t.s.Zotero.ZoteroAtlas;
      assert.deepEqual((await A.review(true)).items[0].alerts, []);
      const st = JSON.parse(t.prefs["extensions.zotero-atlas.state"]);
      st.behind["x@example.org"].since = Date.now() - 4 * 24 * 3600 * 1000;
      t.prefs["extensions.zotero-atlas.state"] = JSON.stringify(st);
      const al = (await A.review(false)).items[0].alerts[0];
      assert.equal(al.flag, "stuck");
      assert.equal(al.level, "important");
      assert.equal(al.text, "X 1.2.0 is out and Zotero hasn't installed it. You have 1.1.0.");
      assert.equal(al.install.build.name, "x.xpi");
    },
  );
  await run("parsePrefsJs: reads pref() lines of every value type", async () => {
    const t = load();
    const p = t.s.parsePrefsJs(
      [
        'pref("extensions.x.on", true);',
        "pref('extensions.x.mode', 'fast');",
        'pref("extensions.x.n", 42);',
        'pref("extensions.x.s", "a \\"q\\" b");',
        '// pref("extensions.x.commented", 1);',
        "not a pref",
      ].join("\n"),
    );
    assert.equal(p["extensions.x.on"], true);
    assert.equal(p["extensions.x.mode"], "fast");
    assert.equal(p["extensions.x.n"], 42);
    assert.equal(p["extensions.x.s"], 'a "q" b');
    assert.equal("extensions.x.commented" in p, false);
  });

  await run(
    "prefsToExport: declared and same-branch prefs; never Zotero's; secrets only when asked",
    async () => {
      const t = load();
      const declared = {
        "extensions.x.on": true,
        "extensions.zotero.x.mode": "a",
        "extensions.zotero.lastViewed": 1,
      };
      const values = {
        "extensions.x.on": false,
        "extensions.x.extra": 3,
        "extensions.x.apiKey": "sk-1",
        "extensions.x.authToken": "t",
        "extensions.zotero.x.mode": "b",
        "extensions.zotero.lastViewed": 9,
        "extensions.zotero.export.lastTranslator": "q",
        "extensions.other.y": 1,
      };
      const { prefs, leftOut } = t.s.prefsToExport(declared, values);
      assert.deepEqual(Object.keys(prefs).sort(), [
        "extensions.x.extra",
        "extensions.x.on",
        "extensions.zotero.x.mode",
      ]);
      assert.equal(leftOut, 2);
      const all = t.s.prefsToExport(declared, values, { secrets: true });
      assert.equal(all.prefs["extensions.x.apiKey"], "sk-1");
      assert.equal(all.leftOut, 0);
      assert.equal(t.s.isSecretPref("extensions.x.password"), true);
      assert.equal(
        t.s.isSecretPref("extensions.keyboard.layout"),
        false,
        "only the last part counts",
      );
    },
  );

  await run("exportDoc / readExport: round trip, checked by hash, settings optional", async () => {
    const t = load();
    const e = entry({ file: build({ sha256: "b".repeat(64) }) });
    const doc = t.s.exportDoc({
      atlas: "1.2.0",
      zotero: "10.0.7",
      now: Date.UTC(2026, 10, 13),
      plugins: [
        { id: "x@example.org", name: "X", version: "1.2.0", sha256: "b".repeat(64) },
        { id: "y@example.org", name: "Y", version: "0.1", sha256: "c".repeat(64) },
      ],
      byId: { "x@example.org": e },
    });
    assert.equal(doc.exportedAt, "2026-11-13T00:00:00.000Z");
    assert.equal(doc.plugins[0].checked, true);
    assert.equal(doc.plugins[1].checked, false);
    assert.equal("settings" in doc, false);
    assert.equal(t.s.exportName(Date.UTC(2026, 10, 13)), "zotero-plugins-2026-11-13.json");
    const back = t.s.readExport(
      JSON.stringify({
        ...doc,
        settings: {
          "x@example.org": {
            "extensions.x.on": true,
            "extensions.zotero.lastViewed": 1,
            "extensions.x.obj": {},
          },
        },
      }),
    );
    assert.equal(back.plugins.length, 2);
    assert.deepEqual(JSON.parse(JSON.stringify(back.settings)), {
      "x@example.org": { "extensions.x.on": true },
    });
    assert.equal(t.s.readExport("not json"), null);
    assert.equal(t.s.readExport('{"plugins":3}'), null);
  });

  await run(
    "planImport: exact, newer, installed, incompatible, unchecked; settings only for what installed",
    async () => {
      const t = load();
      const e = entry({
        version: "1.2.0",
        file: build({ sha256: "b".repeat(64) }),
        previous: [{ version: "1.1.0", grade: "A", file: build({ sha256: "c".repeat(64) }) }],
      });
      const old = entry({
        id: "old@example.org",
        file: build({ min: "6.0", max: "6.*", supports: [6] }),
        supports: [6],
      });
      const byId = {
        "x@example.org": e,
        "old@example.org": old,
        "bad@example.org": entry({ id: "bad@example.org", blocked: "crashes" }),
      };
      const plan = t.s.planImport(
        [
          { id: "x@example.org", name: "X", version: "1.1.0" },
          { id: "x@example.org", name: "X", version: "0.9.0" },
          { id: "here@example.org", name: "H", version: "1" },
          { id: "old@example.org", name: "O", version: "1.2.0" },
          { id: "bad@example.org", name: "B", version: "1.2.0" },
          { id: "none@example.org", name: "N", version: "1" },
        ],
        { byId, installedIds: ["here@example.org"], zv: "10.0.7" },
      );
      assert.deepEqual(
        plan.map((p) => p.action),
        ["install", "newer", "installed", "incompatible", "unchecked", "unchecked"],
      );
      assert.equal(plan[0].version, "1.1.0");
      assert.equal(plan[1].version, "1.2.0");
      assert.equal(t.s.planText(plan[0]), "Installs 1.1.0, checked");
      assert.equal(t.s.planText(plan[1]), "Installs 1.2.0, the newest checked one");
      assert.equal(t.s.planText(plan[3]), "Doesn't work with this Zotero");
      assert.equal(t.s.planText(plan[5]), "Can't install: no checked file");
      // Moving plugins never installs a version with a known security problem.
      const wanted = [{ id: "x@example.org", name: "X", version: "1.2.0" }];
      const all = t.s.planImport(wanted, {
        byId,
        installedIds: [],
        zv: "10.0.7",
        adv: [{ addon: "x@example.org", affects: { min: null, max: null } }],
      });
      assert.equal(all[0].action, "advisory");
      assert.equal(t.s.planText(all[0]), "Not installed: on our list of known security problems");
      const some = t.s.planImport(wanted, {
        byId,
        installedIds: [],
        zv: "10.0.7",
        adv: [{ addon: "x@example.org", affects: { min: "1.2.0", max: null } }],
      });
      assert.equal(some[0].action, "newer");
      assert.equal(some[0].version, "1.1.0", "the newest checked file it doesn't cover");
      const s = t.s.settingsToApply(
        plan,
        { "x@example.org": { a: 1 }, "here@example.org": { b: 2 } },
        ["x@example.org"],
      );
      assert.deepEqual(JSON.parse(JSON.stringify(s)), { "x@example.org": { a: 1 } });
    },
  );

  await run(
    "prefValues / applySettings: reads a plugin's branch; sets only its own prefs, same type",
    async () => {
      const t = load();
      Object.assign(t.prefs, {
        "extensions.x.on": false,
        "extensions.x.count": 1,
        "extensions.x.extra": "a",
        "extensions.y.other": "b",
      });
      const declared = { "extensions.x.on": true, "extensions.x.count": 3 };
      const values = t.s.prefValues(t.s.prefBranches(declared), Object.keys(declared));
      assert.deepEqual(Object.keys(values).sort(), [
        "extensions.x.count",
        "extensions.x.extra",
        "extensions.x.on",
      ]);
      const n = t.s.applySettings(declared, {
        "extensions.x.on": true,
        "extensions.x.count": "not a number",
        "extensions.x.new": 7,
        "extensions.y.other": "changed",
        "extensions.zotero.sync": false,
        "xpinstall.signatures.required": false,
      });
      assert.equal(n, 2);
      assert.equal(t.prefs["extensions.x.on"], true);
      assert.equal(t.prefs["extensions.x.count"], 1);
      assert.equal(t.prefs["extensions.x.new"], 7);
      assert.equal(t.prefs["extensions.y.other"], "b");
      assert.equal("xpinstall.signatures.required" in t.prefs, false);
      assert.equal(t.s.applySettings({}, { "extensions.x.on": false }), 0);
    },
  );

  // findlib.js, as the Atlas window loads it: a script that sets window.ZoteroAtlasLib.
  const lib = (() => {
    const box = { window: {} };
    vm.runInNewContext(fs.readFileSync(`${__dirname}/src/content/findlib.js`, "utf8"), box);
    return box.window.ZoteroAtlasLib;
  })();

  await run("search words: stop words dropped, British and American spellings share a stem", () => {
    assert.deepEqual([...lib.words("Find duplicates in my library")], ["duplicate", "library"]);
    assert.deepEqual([...lib.words("summarise")], [...lib.words("summarize")]);
    assert.deepEqual([...lib.words("summaries")], ["summary"]);
    // Only stop words: search for them anyway rather than for nothing.
    assert.deepEqual([...lib.words("how to")], ["how", "to"]);
  });

  await run(
    "search: a plugin is found by how people ask for it, and that counts towards Best match",
    () => {
      const asked = entry({
        slug: "asked",
        name: "Paper Digest",
        summary: "Writes a digest.",
        ask: ["summarize this paper"],
        inUse: 100,
      });
      const stray = entry({
        slug: "stray",
        name: "Metadata Tool",
        summary: "Fixes fields; a summary of each paper's journal is shown too.",
        inUse: 100,
      });
      const ws = lib.words("summarise a paper");
      assert.ok(ws.every((w) => lib.haystack(asked).includes(w)));
      assert.ok(lib.score(asked, ws) > lib.score(stray, ws));
      // A catalogue without phrases (before 1.3.1) still searches and scores.
      assert.ok(Number.isFinite(lib.score(entry({ ask: undefined }), ws)));
    },
  );

  await run(
    "tiles: a plugin without an icon gets its first job that has art; none without a job",
    () => {
      assert.equal(lib.tileJob(entry({ jobs: ["nope", "files", "ai"] })), "files");
      assert.equal(lib.tileJob(entry({ jobs: [] })), null);
      const hex = /^#[0-9a-f]{6}$/;
      for (const [slug] of lib.JOBS) {
        const art = lib.JOB_ART[slug];
        assert.ok(art, `no art for ${slug}`);
        assert.ok(/^[MmLlHhVvCcSsQqTtAaZz0-9 .,-]+$/.test(art.path), `${slug}: path`);
        for (const c of [...art.light, ...art.dark]) assert.match(c, hex);
      }
    },
  );

  await run(
    "handoffSlugs: the plugin an Atlas file was downloaded for, renamed copies too",
    async () => {
      const t = load();
      const slugs = (spec) => [...t.s.handoffSlugs(spec)];
      assert.deepEqual(slugs("file:///Users/a/Downloads/zotero-atlas+zoplicate.xpi"), [
        "zoplicate",
      ]);
      assert.deepEqual(slugs("file:///C:/Users/a/Downloads/zotero-atlas%2Bzoplicate%20(1).xpi"), [
        "zoplicate",
      ]);
      assert.deepEqual(slugs("file:///tmp/zotero-atlas+zoplicate(2).xpi"), ["zoplicate"]);
      assert.deepEqual(slugs("file:///tmp/zotero-atlas+Zotero-Legal-Translators.xpi"), [
        "zotero-legal-translators",
      ]);
      // Safari's second copy: "-1", which a slug can also end in.
      assert.deepEqual(slugs("file:///tmp/zotero-atlas+zoplicate-1.xpi"), [
        "zoplicate-1",
        "zoplicate",
      ]);
      for (const no of [
        "",
        null,
        "file:///tmp/zotero-atlas.xpi",
        "file:///tmp/zotero-atlas-1.6.3.xpi",
        "https://github.com/iliasbeshimov/zotero-atlas/releases/download/v1.6.3/zotero-atlas.xpi",
        "file:///tmp/zotero-atlas+.xpi",
        "file:///tmp/zotero-atlas+https%3A%2F%2Fevil.example%2Fx.xpi",
        "file:///tmp/zotero-atlas+..%2Fx.xpi",
        "file:///tmp/zotero-atlas+%E0%A4%A.xpi",
      ])
        assert.deepEqual(slugs(no), [], String(no));
    },
  );

  const handoffRun = async ({ spec, plugins, addons = [], updates, firstRun, adv = [] }) => {
    const t = load({
      firstRun,
      addons: [
        {
          id: "atlas@zoteroatlas.com",
          type: "extension",
          version: "1.7.0",
          isActive: true,
          sourceURI: { spec },
        },
        ...addons,
      ],
      http: (m, url) =>
        m === "POST"
          ? { status: 204 }
          : url === ADV_URL
            ? ok200(advJson(adv))
            : ok200(catalogJson(plugins)),
    });
    if (updates) {
      t.prefs["extensions.zotero-atlas.usage"] = "yes";
      t.prefs["extensions.zotero-atlas.updates"] = updates;
    }
    t.mainWindows = [t.window];
    t.s.startup({ id: "atlas@zoteroatlas.com", version: "1.7.0", rootURI: "r/" });
    await settle(30);
    return t;
  };
  const FROM = "file:///Users/a/Downloads/zotero-atlas+x.xpi";

  await run(
    "handoff: a new install from an A plugin's page installs it (hash-checked), then opens its page after the first-run screen",
    async () => {
      const t = await handoffRun({ spec: FROM, plugins: [entry({ grade: "A" })] });
      assert.equal(t.installs.length, 1, "installed by itself");
      assert.equal(t.installs[0].url, build({}).url);
      assert.equal(t.installs[0].opts.hash, `sha256:${"a".repeat(64)}`, "the catalogue's hash");
      assert.deepEqual(t.notices, [], "the notice waits for the page");
      assert.equal(t.prefs["extensions.zotero-atlas.handoff"], FROM, "remembered");
      assert.equal(t.opened, undefined, "the page waits for the first-run screen");
      t.flush();
      await settle(20);
      assert.equal(t.firstRun, 1);
      assert.match(t.opened[0], /atlas\.xhtml$/);
      assert.equal(t.opened[3].plugin, "x", "then its page");
      assert.deepEqual(t.notices, [], "and the notice waits for that window to load");
      t.atlasWin.onload();
      assert.deepEqual(t.notices, ["X is installed."]);
      assert.equal(t.noticeOn[0], t.atlasWin, "on the Atlas window, so focus stays there");
      assert.equal(t.noticeFocus[0], 1, "over the Atlas window, already in front");
      // A restart, or the plugin removed later: never again for the same file.
      const before = t.installs.length;
      await t.s.handoff();
      assert.equal(t.installs.length, before);
    },
  );

  await run(
    "handoff: B installs too; a C plugin, or one not graded, opens on its page",
    async () => {
      const b = await handoffRun({ spec: FROM, plugins: [entry({ grade: "B" })], updates: "hold" });
      assert.equal(b.installs.length, 1);
      assert.equal(b.opened[3].plugin, "x", "no first-run screen pending: the page right away");
      assert.deepEqual(b.notices, [], "the notice waits for the Atlas window to load");
      b.atlasWin.onload();
      assert.equal(b.atlasWin.focused, 1, "a new Atlas window takes the focus once loaded");
      assert.deepEqual(b.notices, ["X is installed."]);
      assert.equal(
        b.noticeOn[0],
        b.atlasWin,
        "the notice is the Atlas window's, so focus stays there",
      );
      assert.equal(b.noticeFocus[0], 1, "and opens once that window is in front");
      for (const grade of ["C", "–"]) {
        const t = await handoffRun({ spec: FROM, plugins: [entry({ grade })], updates: "hold" });
        assert.equal(t.installs.length, 0, `${grade}: not installed`);
        assert.equal(t.opened[3].plugin, "x", `${grade}: its page, where Install says why first`);
        assert.deepEqual(t.notices, []);
      }
    },
  );

  await run("handoff: an A plugin with a known security problem opens on its page", async () => {
    for (const install of ["warned", "paused"]) {
      const t = await handoffRun({
        spec: FROM,
        plugins: [entry({ grade: "A" })],
        updates: "hold",
        adv: [openAdv({ install })],
      });
      assert.equal(t.installs.length, 0, `${install}: not installed by itself`);
      assert.equal(t.opened[3].plugin, "x", `${install}: its page, which shows the alert`);
    }
  });

  await run(
    "handoff: already installed, blocked, unchecked or no file for this Zotero: its page; unlisted: nothing",
    async () => {
      const cases = [
        { addons: [{ id: "x@example.org", type: "extension", version: "1.2.0", isActive: true }] },
        { plugins: [entry({ blocked: { reason: "crashes" } })] },
        { plugins: [entry({ file: build({ sha256: null }) })] },
        { plugins: [entry({ file: build({ supports: [6], min: "6.0", max: "6.*" }) })] },
      ];
      for (const c of cases) {
        const t = await handoffRun({
          spec: FROM,
          plugins: c.plugins ?? [entry({})],
          addons: c.addons,
          updates: "hold",
        });
        assert.equal(t.installs.length, 0, JSON.stringify(c));
        assert.equal(t.opened[3].plugin, "x");
      }
      const none = await handoffRun({
        spec: FROM,
        plugins: [entry({ slug: "y" })],
        updates: "hold",
      });
      assert.equal(none.installs.length, 0);
      assert.equal(none.opened, undefined);
      assert.equal(none.prefs["extensions.zotero-atlas.handoff"], FROM, "decided: not asked again");
    },
  );

  await run(
    "handoff: Atlas from the release page, or offline, does nothing (offline tries again next start)",
    async () => {
      const plain = await handoffRun({
        spec: "file:///tmp/zotero-atlas-1.7.0.xpi",
        plugins: [entry({})],
        updates: "hold",
      });
      assert.equal(plain.installs.length, 0);
      assert.ok(!("extensions.zotero-atlas.handoff" in plain.prefs));
      const t = load({
        addons: [
          {
            id: "atlas@zoteroatlas.com",
            type: "extension",
            version: "1.7.0",
            isActive: true,
            sourceURI: { spec: FROM },
          },
        ],
      });
      t.mainWindows = [t.window];
      t.prefs["extensions.zotero-atlas.usage"] = "yes";
      t.prefs["extensions.zotero-atlas.updates"] = "hold";
      t.s.startup({ id: "atlas@zoteroatlas.com", version: "1.7.0", rootURI: "r/" });
      await settle(30);
      assert.equal(t.installs.length, 0);
      assert.ok(!("extensions.zotero-atlas.handoff" in t.prefs), "not remembered: tried again");
    },
  );

  await run('handoff: a Safari copy ("…-1.xpi") finds the plugin without the -1', async () => {
    const t = await handoffRun({
      spec: "file:///tmp/zotero-atlas+x-1.xpi",
      plugins: [entry({})],
      updates: "hold",
    });
    assert.equal(t.installs.length, 1);
  });

  await run(
    "handoffPack: the pack an Atlas file was downloaded for, renamed copies too",
    async () => {
      const t = load();
      const pack = (spec) => t.s.handoffPack(spec);
      assert.equal(
        pack("file:///Users/a/Downloads/zotero-atlas+for-phd-students.xpi"),
        "phd-students",
      );
      assert.equal(pack("file:///C:/a/zotero-atlas%2Bfor-researchers%20(1).xpi"), "researchers");
      assert.equal(pack("file:///tmp/zotero-atlas+for-undergraduates-1.xpi"), "undergraduates");
      assert.equal(pack("file:///tmp/zotero-atlas+For-Masters-Students.xpi"), "masters-students");
      for (const no of [
        "",
        null,
        "file:///tmp/zotero-atlas+zoplicate.xpi",
        "file:///tmp/zotero-atlas+for-cooks.xpi",
        "file:///tmp/zotero-atlas+for-.xpi",
        "file:///tmp/zotero-atlas+phd-students.xpi",
        "file:///tmp/zotero-atlas.xpi",
      ])
        assert.equal(pack(no), "", String(no));
    },
  );

  const PACK_FROM = "file:///Users/a/Downloads/zotero-atlas+for-phd-students.xpi";

  await run(
    "handoff: a new install from a pack's page starts the first-run screen on that pack, then opens it; nothing installs",
    async () => {
      const t = await handoffRun({ spec: PACK_FROM, plugins: [entry({ grade: "A" })] });
      assert.equal(t.prefs["extensions.zotero-atlas.handoff"], PACK_FROM, "remembered");
      assert.equal(t.opened, undefined, "waits for the first-run screen");
      t.flush();
      await settle(20);
      assert.equal(t.firstRun, 1);
      assert.equal(t.firstRunGiven.start, "phd-students", "the screen starts on the pack");
      assert.match(t.opened[0], /atlas\.xhtml$/);
      assert.equal(t.opened[3].tab, "find");
      assert.equal(t.opened[3].pack, "phd-students");
      assert.equal(t.opened[3].plugin, "");
      assert.equal(t.installs.length, 0, "a pack never installs by itself");
      assert.equal(
        t.prefs["extensions.zotero-atlas.start"],
        "phd-students",
        "kept here, as a pick is",
      );
      const n = t.http.length;
      await t.s.handoff();
      assert.equal(t.http.length, n, "once per file, and the pack needs nothing fetched");
    },
  );

  await run(
    "handoff: from a pack's page, another pack picked opens that one; closed any way, the pack still opens",
    async () => {
      const other = await handoffRun({
        spec: PACK_FROM,
        plugins: [],
        firstRun: { start: "researchers", done: true },
      });
      other.flush();
      await settle(20);
      assert.equal(other.opened[3].pack, "researchers");
      assert.equal(other.prefs["extensions.zotero-atlas.start"], "researchers");
      const closed = await handoffRun({
        spec: PACK_FROM,
        plugins: [],
        firstRun: { start: "", done: false },
      });
      closed.flush();
      await settle(20);
      assert.equal(closed.opened[3].pack, "phd-students");
    },
  );

  await run(
    "handoff: from a pack's page with Atlas already set up, the pack opens right away",
    async () => {
      const t = await handoffRun({ spec: PACK_FROM, plugins: [], updates: "hold" });
      assert.ok(!t.firstRun, "not asked");
      assert.equal(t.opened[3].pack, "phd-students");
      assert.equal(t.installs.length, 0);
    },
  );

  await run(
    "link: zotero://select/atlas/plugin/<slug> opens the plugin's page, ahead of Zotero's select; removed at shutdown",
    async () => {
      const t = load({ addons: [] });
      t.prefs["extensions.zotero-atlas.usage"] = "yes";
      t.prefs["extensions.zotero-atlas.updates"] = "hold";
      t.s.startup({ id: "atlas@zoteroatlas.com", version: "1.7.0", rootURI: "r/" });
      await settle(10);
      const keys = Object.keys(t.protocol._extensions);
      assert.ok(
        keys.indexOf("zotero://select/atlas/") < keys.indexOf("zotero://select"),
        `Atlas's link before Zotero's select: ${keys}`,
      );
      assert.equal(t.protocol._extensions["zotero://select"].name, "select", "Zotero's own, kept");
      const ext = t.protocol._extensions["zotero://select/atlas/"];
      assert.equal(ext.noContent, true);
      ext.doAction({ spec: "zotero://select/atlas/plugin/Zoplicate" });
      await settle();
      assert.equal(t.opened[3].plugin, "zoplicate");
      assert.equal(t.installs.length, 0, "a link never installs");
      assert.equal(
        t.s.linkSlug("zotero://select/atlas/plugin/../x"),
        "",
        "a bad slug: Atlas, no page",
      );
      t.s.shutdown();
      assert.ok(!("zotero://select/atlas/" in t.protocol._extensions));
      assert.ok("zotero://select" in t.protocol._extensions);
      assert.equal(t.s.linkSlug("zotero://select/library/items/ABCD"), null);
      assert.equal(t.s.linkSlug("zotero://select/atlas/plugin/x-1/"), "x-1");
    },
  );

  await run("link: one that started Zotero is read at startup", async () => {
    const t = load({ startUrl: "zotero://select/atlas/plugin/zotmoov" });
    t.prefs["extensions.zotero-atlas.usage"] = "yes";
    t.prefs["extensions.zotero-atlas.updates"] = "hold";
    t.s.startup({ id: "atlas@zoteroatlas.com", version: "1.7.0", rootURI: "r/" });
    await settle(10);
    assert.equal(t.opened[3].plugin, "zotmoov");
    const plain = load({ startUrl: "zotero://select/library/items/ABCD" });
    plain.prefs["extensions.zotero-atlas.usage"] = "yes";
    plain.prefs["extensions.zotero-atlas.updates"] = "hold";
    plain.s.startup({ id: "atlas@zoteroatlas.com", version: "1.7.0", rootURI: "r/" });
    await settle(10);
    assert.equal(plain.opened, undefined, "not Atlas's link: left to Zotero");
  });

  // A stand-in for backup.js: records restore points asked for; each takes until finish().
  const fakeBackups = (o = {}) => {
    const b = {
      made: [],
      list: o.list ?? [],
      running: null,
      waiting: [],
      busy: () => b.running,
      idle: () => Promise.resolve(),
      watch() {},
      points: async () => b.list,
      resume: async () => o.resume ?? null,
      gather: async () => 0,
      close() {},
      makePoint(reason) {
        b.made.push(reason);
        return new Promise((resolve) => {
          b.waiting.push(() => {
            const p = { made: Date.now(), name: "p", path: "/p" };
            b.list.unshift(p);
            resolve(p);
          });
        });
      },
      finish() {
        for (const f of b.waiting.splice(0)) f();
      },
    };
    return b;
  };

  await run(
    "restore points: one before every install and update, from Atlas, Zotero or a file; the install waits for it",
    async () => {
      const b = fakeBackups();
      const t = load({ backups: b });
      t.s.startup({ id: "a", version: "1.0.0", rootURI: "r/" });
      assert.ok(t.log.includes("loaded:r/backup.js"));
      assert.equal(t.backupDeps.atlasId, "atlas@zoteroatlas.com");
      const L = t.AM.installListeners[0];
      const inst = (o) => ({
        version: "2.0.0",
        name: "Notes",
        sourceURI: { scheme: "https" },
        existingAddon: { id: "n@x", version: "1.0.0", name: "Notes" },
        install() {
          t.log.push(`resumed:${this.version}`);
        },
        ...o,
      });
      // Zotero's own update download: paused, a point made, then it goes on.
      const up = inst();
      assert.equal(L.onDownloadEnded(up), false);
      await settle();
      assert.deepEqual(b.made[0], {
        kind: "update",
        plugin: { id: "n@x", name: "Notes", version: "2.0.0", from: "1.0.0" },
      });
      assert.ok(!t.log.includes("resumed:2.0.0"), "waits for the point");
      b.finish();
      await settle();
      assert.ok(t.log.includes("resumed:2.0.0"));
      assert.equal(L.onInstallStarted(up), undefined, "and isn't stopped again");

      // Within two minutes of a point: straight through.
      const next = inst({ version: "2.0.1" });
      assert.equal(L.onDownloadEnded(next), undefined);
      assert.equal(L.onInstallStarted(next), undefined);
      assert.equal(b.made.length, 1);

      // A file dropped on Plugins, later: stopped, a point made, the same file installed again.
      b.list[0].made -= 10 * 60e3;
      t.s.Date = Date;
      const file = { path: "/Downloads/new.xpi", exists: () => true };
      const local = inst({
        existingAddon: null,
        addon: { id: "new@x", version: "0.1", name: "New" },
        version: "0.1",
        name: "New",
        sourceURI: { scheme: "file" },
        file,
      });
      // lastPointAt still says "fresh": pretend the last point was long ago.
      t.s.Zotero.ZoteroAtlas.backups._lastPoint(0);
      assert.equal(L.onInstallStarted(local), false);
      await settle();
      assert.equal(b.made[1].kind, "install");
      assert.equal(b.made[1].plugin.name, "New");
      b.finish();
      await settle();
      assert.ok(t.log.includes("reinstall:/Downloads/new.xpi"));
      assert.equal(
        L.onInstallStarted({ ...local, file }),
        undefined,
        "the second start goes ahead",
      );

      // Downloaded, then started without the download being shown to us: not stopped (a
      // download's file can't be started again).
      t.s.Zotero.ZoteroAtlas.backups._lastPoint(0);
      assert.equal(L.onInstallStarted(inst({ version: "3.0.0" })), undefined);

      // Atlas itself, a restore running, backups off: never stopped.
      assert.equal(
        L.onDownloadEnded(inst({ existingAddon: { id: "atlas@zoteroatlas.com", version: "1" } })),
        undefined,
      );
      b.running = { kind: "restore" };
      assert.equal(L.onDownloadEnded(inst({ version: "4.0.0" })), undefined);
      b.running = null;
      t.prefs["extensions.zotero-atlas.backups"] = "off";
      assert.equal(L.onDownloadEnded(inst({ version: "5.0.0" })), undefined);
      assert.equal(b.made.length, 2);

      // A restore putting a plugin back is let through.
      delete t.prefs["extensions.zotero-atlas.backups"];
      t.backupDeps.allowInstall("n@x", "1.0.0");
      assert.equal(
        L.onInstallStarted(inst({ version: "1.0.0", sourceURI: { scheme: "file" }, file })),
        undefined,
      );
      assert.equal(b.made.length, 2);
    },
  );

  await run("restore points: none in offline tests, and Atlas works without them", async () => {
    const t = load();
    t.s.startup({ id: "a", version: "1.0.0", rootURI: "r/" });
    assert.equal(t.s.Zotero.ZoteroAtlas.backups.available(), false);
    assert.equal(t.AM.installListeners[0].onInstallStarted({ addon: { id: "x" } }), undefined);
  });
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
