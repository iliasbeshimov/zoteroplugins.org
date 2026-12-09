// Offline check of what-plugins-change (src/activity.js): a small stand-in for Zotero's data layer
// (items, transactions, SQL), with "plugin" code loaded from plugin-like URLs so stack frames
// name it, and stacks shaped as Firefox prints them (no async frames, as in Zotero releases):
//   node test-activity.cjs
const vm = require("node:vm");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert");

const code = fs.readFileSync(`${__dirname}/src/activity.js`, "utf8");

// Firefox's stack format: "name@url:line:col", one per line, no async frames.
Error.stackTraceLimit = 80;
Error.prepareStackTrace = (_e, cs) =>
  cs
    .filter((c) => !c.isAsync?.())
    .map(
      (c) =>
        `${c.getFunctionName() || ""}@${c.getFileName()}:${c.getLineNumber()}:${c.getColumnNumber()}`,
    )
    .join("\n");

const URL = {
  atlas:
    "jar:file:///profile/extensions/atlas@zoteroatlas.com.xpi!/bootstrap.js -> jar:file:///profile/extensions/atlas@zoteroatlas.com.xpi!/activity.js",
  db: "chrome://zotero/content/xpcom/db.js",
  data: "chrome://zotero/content/xpcom/data/dataObject.js",
  items: "chrome://zotero/content/xpcom/data/items.js",
  pane: "chrome://zotero/content/zoteroPane.js",
  bad: "jar:file:///profile/extensions/bad@example.org.xpi!/content/bad.js",
  wrap: "file:///home/dev/wrap-plugin/bootstrap.js",
};
const load = (src, url) => vm.runInThisContext(`(${src})`, { filename: url });

const IOUtils = {
  readUTF8: (p) => fsp.readFile(p, "utf8"),
  async writeUTF8(p, s, o = {}) {
    if (o.mode === "appendOrCreate") return fsp.appendFile(p, s);
    if (o.tmpPath) {
      await fsp.writeFile(o.tmpPath, s);
      return fsp.rename(o.tmpPath, p);
    }
    return fsp.writeFile(p, s);
  },
  exists: (p) =>
    fsp.access(p).then(
      () => true,
      () => false,
    ),
  makeDirectory: (p) => fsp.mkdir(p, { recursive: true }),
  copy: (a, b) => fsp.copyFile(a, b),
  stat: async (p) => ({ size: (await fsp.stat(p)).size }),
  getChildren: async (p) => (await fsp.readdir(p)).map((n) => path.join(p, n)),
  remove: (p, o) => fsp.rm(p, { recursive: Boolean(o?.recursive), force: true }),
};
const PathUtils = { join: path.join, filename: path.basename, parent: path.dirname };

async function setup() {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "atlas-activity-"));
  const t = { dir, sql: [], alerts: [] };
  const FIELDS = { 1: "title", 2: "extra", 3: "date" };
  const ID = Object.fromEntries(Object.entries(FIELDS).map(([k, v]) => [v, k]));
  const byId = new Map();
  let nextId = 1;

  // Zotero's database: transactions wait before they run (so a caller's frames are gone), and
  // one at a time: another waits until the running one is done.
  const DBConnection = load(
    `function DBConnection() { this._tx = 0; this._running = null; }`,
    URL.db,
  );
  DBConnection.prototype.inTransaction = load(
    `function inTransaction() { return this._tx > 0; }`,
    URL.db,
  );
  DBConnection.prototype.executeTransaction = load(
    `async function executeTransaction(fn) {
      await null;
      while (this._running) await this._running;
      let done;
      this._running = new Promise((r) => { done = r; });
      this._tx++;
      try { return await fn(); } finally { this._tx--; this._running = null; done(); }
    }`,
    URL.db,
  );
  DBConnection.prototype.queryAsync = load(
    `async function queryAsync(sql) { this._log.push(sql); return []; }`,
    URL.db,
  );
  const DB = new DBConnection();
  DB._log = t.sql;

  // Items, as Zotero.DataObject does it: save() and erase() wait before writing.
  const DataObject = load(`function DataObject() {}`, URL.data);
  Object.assign(
    DataObject.prototype,
    load(
      `{
      saveTx() { return this.save({ tx: true }); },
      eraseTx() { return this.erase({ tx: true }); },
      hasChanged() { return !this.id || Object.keys(this._changed).length + Object.keys(this._changedData).length > 0; },
      async save(o = {}) {
        await null;
        const run = async () => {
          if (!this.id) {
            this.id = Zotero.nextId();
            this.key = Math.random().toString(36).slice(2, 10).toUpperCase();
            this.libraryID = 1;
            Zotero.byId.set(this.id, this);
          }
          await Zotero.DB.queryAsync("UPDATE items SET clientDateModified=1 WHERE itemID=" + this.id);
          for (const [k, v] of Object.entries(this._changedData)) {
            if (k === "deleted") this.deleted = v;
            else this["_" + k] = v;
          }
          this._previousData = {};
          this._changed = {};
          this._changedData = {};
        };
        return o.tx ? Zotero.DB.executeTransaction(run) : run();
      },
      async erase(o = {}) {
        await null;
        const run = async () => {
          for (const c of this.getAttachments()) await Zotero.byId.get(c).erase();
          if (this.file) await Zotero.unlink(this.file);
          await Zotero.DB.queryAsync("DELETE FROM items WHERE itemID=" + this.id);
          Zotero.byId.delete(this.id);
        };
        return o.tx ? Zotero.DB.executeTransaction(run) : run();
      },
    }`,
      URL.data,
    ),
  );
  const Items = load(
    `{
      get(id) { return Zotero.byId.get(id) || false; },
      erase(ids) {
        return Zotero.DB.executeTransaction(async () => {
          for (const id of ids) { const it = Zotero.byId.get(id); if (it) await it.erase(); }
        });
      },
      trashTx(ids) { return Zotero.DB.executeTransaction(() => this.trash(ids)); },
      // Zotero finds what's in the trash first (an await), then erases it.
      async emptyTrash(libraryID) {
        await null;
        const ids = [...Zotero.byId.values()].filter((it) => it.deleted).map((it) => it.id);
        if (ids.length) await this.erase(ids);
        return ids.length;
      },
      async trash(ids) {
        await null;
        for (const id of ids) Zotero.byId.get(id).deleted = true;
        await Zotero.DB.queryAsync("INSERT OR IGNORE INTO deletedItems (itemID) VALUES (" + ids.join("), (") + ")");
      },
    }`,
    URL.items,
  );

  class Item extends DataObject {
    constructor(title, o = {}) {
      super();
      this._objectType = "item";
      this.key = null; // Zotero makes it as it saves a new item
      this.libraryID = null;
      this.itemTypeID = o.file ? 2 : 1;
      this.id = null;
      this.data = { title };
      this.file = o.file || null;
      this.parentKey = o.parent?.key || null;
      this.children = [];
      if (o.parent) o.parent.children.push(this);
      this._previousData = {};
      this._changed = {};
      // Zotero keeps the new value of 'deleted', 'tags' and 'annotation…' here, not the old one.
      this._changedData = {};
      this._tags = [];
      this._annotationComment = null;
      this.deleted = false;
    }
    setTags(tags) {
      this._changedData.tags = tags.map((t) => (typeof t === "string" ? { tag: t } : t));
    }
    getTags() {
      return this._changedData.tags || this._tags;
    }
    set annotationComment(v) {
      this._changedData.annotationComment = v;
      this._changed.annotation = true;
    }
    markDeleted(v) {
      this._changedData.deleted = v;
    }
    setField(f, v) {
      if (this._previousData[f] === undefined) this._previousData[f] = this.data[f] ?? "";
      this.data[f] = v;
      this._changed.itemData = { ...this._changed.itemData, [ID[f]]: true };
    }
    getField(f) {
      return this.data[f] ?? "";
    }
    getDisplayTitle() {
      return this.data.title;
    }
    isNote() {
      return false;
    }
    isAnnotation() {
      return false;
    }
    isRegularItem() {
      return !this.file;
    }
    isAttachment() {
      return Boolean(this.file);
    }
    isFileAttachment() {
      return Boolean(this.file);
    }
    async getFilePathAsync() {
      return this.file && fs.existsSync(this.file) ? this.file : false;
    }
    getAttachments() {
      return this.children.filter((c) => c.id).map((c) => c.id);
    }
    getNotes() {
      return [];
    }
  }

  const Zotero = {
    DataDirectory: { dir },
    DataObject,
    DBConnection,
    DB,
    Items,
    byId,
    nextId: () => nextId++,
    unlink: (p) => fsp.rm(p, { force: true }),
    ItemFields: {
      getName: (id) => FIELDS[id],
      getLocalizedString: (f) => f[0].toUpperCase() + f.slice(1),
    },
    ItemTypes: { getName: (id) => (id === 2 ? "attachment" : "book") },
    Collections: { get: () => null },
    debug: () => {},
  };
  global.Zotero = Zotero;
  t.Zotero = Zotero;
  t.Item = Item;

  // In this realm, so its stacks are printed as above, from Atlas's URL.
  const makeActivity = vm.runInThisContext(`${code}\nmakeActivity`, { filename: URL.atlas });
  const addons = [
    {
      id: "atlas@zoteroatlas.com",
      type: "extension",
      name: "Zotero Atlas",
      spec: "jar:file:///profile/extensions/atlas@zoteroatlas.com.xpi!/",
    },
    {
      id: "bad@example.org",
      type: "extension",
      name: "Bad Plugin",
      spec: "jar:file:///profile/extensions/bad@example.org.xpi!/",
    },
    {
      id: "wrap@example.org",
      type: "extension",
      name: "Wrapper",
      spec: "file:///home/dev/wrap-plugin/",
    },
  ].map((a) => ({ ...a, getResourceURI: () => ({ spec: a.spec }) }));
  t.a = makeActivity({
    Zotero,
    IOUtils,
    PathUtils,
    atlasId: "atlas@zoteroatlas.com",
    addons: async () => addons,
    setTimeout,
    clearTimeout,
    settle: 50,
  });
  t.a.onAlert((s) => t.alerts.push(s));

  // Made before Atlas watches.
  t.make = async (title, o) => {
    const it = new Item(title, o);
    await it.saveTx();
    return it;
  };
  return t;
}

// The "plugin": its code runs from its own URL.
const bad = load(
  `{
    async emptyExtra(items) {
      for (const it of items) { it.setField("extra", ""); await it.saveTx(); }
    },
    async inOwnTransaction(items) {
      await Zotero.DB.executeTransaction(async () => {
        for (const it of items) { it.setField("date", "2001"); await it.save(); }
      });
    },
    viaZotero(items) {
      // Zotero's code does the save, after an await: only the transaction names the plugin.
      return Zotero.DB.executeTransaction(async () => { await null; await Zotero.helperSave(items); });
    },
    eraseOne(it) { return it.eraseTx(); },
    bulkErase(ids) { return Zotero.Items.erase(ids); },
    trash(ids) { return Zotero.Items.trashTx(ids); },
    emptyTrash() { return Zotero.Items.emptyTrash(1); },
    sql() { return Zotero.DB.queryAsync("DELETE FROM itemTags WHERE tagID=7"); },
    add(Item) { return new Item("Added by a plugin").saveTx(); },
    retag(it) { it.setTags(["read"]); return it.saveTx(); },
    trashBySave(it) { it.markDeleted(true); return it.saveTx(); },
    comment(it) { it.annotationComment = "rewritten"; return it.saveTx(); },
    // A long transaction (a sync, an index): open until \`gate\` resolves.
    async slow(it, gate) {
      await Zotero.DB.executeTransaction(async () => {
        await gate;
        it.setField("date", "1999");
        await it.save();
      });
    },
  }`,
  URL.bad,
);
const user = load(
  `{
    edit(it) { it.setField("title", "Edited by me"); return it.saveTx(); },
    trash(ids) { return Zotero.Items.trashTx(ids); },
    emptyTrash(ids) { return Zotero.Items.erase(ids); },
    untrash(it) { it.markDeleted(false); return it.saveTx(); },
    emptyAll() { return Zotero.Items.emptyTrash(1); },
    eraseOne(it) { return it.eraseTx(); },
  }`,
  URL.pane,
);
const helperSave = load(
  `async function helperSave(items) { for (const it of items) { it.setField("extra", "x"); await it.save(); } }`,
  URL.items,
);

async function run(name, fn) {
  const t = await setup();
  try {
    await fn(t);
    console.log(`ok - ${name}`);
  } catch (e) {
    console.log(`not ok - ${name}`);
    throw e;
  } finally {
    await t.a.close();
    await fsp.rm(t.dir, { recursive: true, force: true });
  }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await run(
    "a plugin emptying a field on 25 items: named, before and after kept, one alert",
    async (t) => {
      const items = [];
      for (let i = 0; i < 25; i++) {
        const it = await t.make(`Paper ${i}`);
        it.setField("extra", `Citation Key: key${i}`);
        await it.saveTx();
        items.push(it);
      }
      await t.a.start();
      await bad.emptyExtra(items);
      const recs = await t.a.since();
      assert.equal(recs.length, 25);
      assert.ok(recs.every((r) => r.plugin === "bad@example.org" && r.name === "Bad Plugin"));
      assert.deepEqual(recs[0].fields, { extra: ["Citation Key: key0", ""] });
      assert.equal(recs[0].title, "Paper 0");
      await wait(120);
      assert.equal(t.alerts.length, 1, "one alert for the burst");
      assert.equal(t.alerts[0].kind, "bulk");
      assert.equal(t.alerts[0].text, "emptied the Extra field on 25 items");
      assert.equal(t.a.counts().other, 0);
    },
  );

  await run("your own edits and trash are counted, never named", async (t) => {
    const it = await t.make("Mine");
    await t.a.start();
    await user.edit(it);
    await user.trash([it.id]);
    assert.equal((await t.a.since()).length, 0);
    assert.ok(t.a.counts().other >= 2);
  });

  await run(
    "your trash, empty-trash, edit and delete while a plugin's transaction runs: not its, no alert",
    async (t) => {
      const items = [];
      for (let i = 0; i < 30; i++) items.push(await t.make(`Paper ${i}`));
      await t.a.start();
      let open;
      const gate = new Promise((r) => {
        open = r;
      });
      const plugin = bad.slow(items[0], gate);
      await wait(5);
      assert.equal(t.Zotero.DB.inTransaction(), true, "the plugin's transaction is running");
      // You, meanwhile: 22 papers to the trash, 5 deleted for good, one edited, one deleted.
      // Zotero runs each of these after the plugin's transaction.
      const mine = [
        user.trash(items.slice(1, 23).map((it) => it.id)),
        user.emptyTrash(items.slice(25).map((it) => it.id)),
        user.edit(items[23]),
        user.eraseOne(items[24]),
      ];
      await wait(5);
      open();
      await Promise.all([plugin, ...mine]);
      assert.equal(items[3].deleted, true);
      assert.equal(t.Zotero.Items.get(items[27].id), false);
      assert.equal(items[23].getField("title"), "Edited by me");
      assert.equal(t.Zotero.Items.get(items[24].id), false);
      const recs = await t.a.since();
      assert.deepEqual(
        recs.map((r) => [r.plugin, r.op, r.key]),
        [["bad@example.org", "save", items[0].key]],
        "only the plugin's own edit",
      );
      await wait(120);
      assert.equal(t.alerts.length, 0);
    },
  );

  await run("a plugin emptying the trash: each item named, its file kept, an alert", async (t) => {
    const f = path.join(t.dir, "old.pdf");
    await fsp.writeFile(f, "%PDF in the trash");
    const a = await t.make("Old paper");
    const att = await t.make("old.pdf", { file: f, parent: a });
    const b = await t.make("Another");
    await user.trash([a.id, att.id, b.id]);
    await t.a.start();
    await bad.emptyTrash();
    assert.equal(t.Zotero.Items.get(b.id), false, "Zotero deleted them");
    const recs = await t.a.since();
    assert.deepEqual(
      recs.map((r) => [r.plugin, r.op, r.key]).sort(),
      [
        ["bad@example.org", "delete", a.key],
        ["bad@example.org", "delete", att.key],
        ["bad@example.org", "delete", b.key],
      ].sort(),
    );
    const kept = recs.find((r) => r.key === att.key)?.rescued;
    assert.equal(await fsp.readFile(kept, "utf8"), "%PDF in the trash");
    await wait(120);
    assert.equal(t.alerts[0]?.kind, "delete");
  });

  await run("you, or Zotero's 30-day clean-up, emptying the trash: not named", async (t) => {
    const a = await t.make("Old paper");
    await user.trash([a.id]);
    await t.a.start();
    await user.emptyAll();
    assert.equal(t.Zotero.Items.get(a.id), false);
    assert.equal((await t.a.since()).length, 0);
    await wait(120);
    assert.equal(t.alerts.length, 0);
  });

  await run("a plugin trashed it, you took it back out: that part is yours", async (t) => {
    const it = await t.make("Wanted");
    await t.a.start();
    await bad.trash([it.id]);
    await user.untrash(it);
    assert.equal(it.deleted, false);
    const recs = await t.a.since();
    assert.deepEqual(
      recs.map((r) => [r.plugin, r.op]),
      [["bad@example.org", "trash"]],
    );
  });

  await run(
    "writes inside a plugin's transaction, and Zotero's saves it starts, are the plugin's",
    async (t) => {
      const items = [await t.make("A"), await t.make("B")];
      t.Zotero.helperSave = helperSave;
      await t.a.start();
      await bad.inOwnTransaction(items);
      await bad.viaZotero(items);
      const recs = await t.a.since();
      assert.equal(recs.length, 4);
      assert.ok(recs.every((r) => r.plugin === "bad@example.org"));
      assert.deepEqual(recs[0].fields, { date: ["", "2001"] });
      assert.deepEqual(recs[2].fields, { extra: ["", "x"] });
    },
  );

  await run("a deleted attachment's file is copied aside first; an alert says so", async (t) => {
    const f = path.join(t.dir, "storage", "paper.pdf");
    await fsp.mkdir(path.dirname(f), { recursive: true });
    await fsp.writeFile(f, "%PDF the only copy");
    const att = await t.make("paper.pdf", { file: f });
    await t.a.start();
    await bad.eraseOne(att);
    assert.equal(fs.existsSync(f), false, "Zotero deleted it");
    const [r] = await t.a.since();
    assert.equal(r.op, "delete");
    assert.equal(r.file, "paper.pdf");
    assert.equal(await fsp.readFile(r.rescued, "utf8"), "%PDF the only copy");
    assert.ok(r.rescued.startsWith(path.join(t.dir, "zotero-atlas", "deleted")));
    await wait(120);
    assert.equal(t.alerts[0].kind, "delete");
    assert.equal(t.alerts[0].text, "deleted 1 file for good");
    assert.equal(t.alerts[0].rescued, 1);
  });

  await run("Zotero.Items.erase of an item with a PDF: both named, the file kept", async (t) => {
    const parent = await t.make("Parent");
    const f = path.join(t.dir, "child.pdf");
    await fsp.writeFile(f, "%PDF child");
    const child = await t.make("child.pdf", { file: f, parent });
    await t.a.start();
    await bad.bulkErase([parent.id]);
    const recs = await t.a.since();
    assert.deepEqual(recs.map((r) => r.key).sort(), [child.key, parent.key].sort());
    assert.ok(recs.every((r) => r.op === "delete" && r.plugin === "bad@example.org"));
    assert.equal(
      await fsp.readFile(recs.find((r) => r.key === child.key).rescued, "utf8"),
      "%PDF child",
    );
    assert.equal(t.a.counts().other, 0, "the inner erase isn't counted as someone else's");
  });

  await run("trash, a new item, and SQL run directly are named", async (t) => {
    const it = await t.make("To trash");
    await t.a.start();
    await bad.trash([it.id]);
    await bad.add(t.Item);
    await bad.sql();
    await wait(10); // a new item is noted once Zotero has saved it
    const recs = await t.a.since();
    assert.deepEqual(
      recs.map((r) => r.op),
      ["trash", "add", "sql"],
    );
    assert.match(recs[1].key, /^[A-Z0-9]{8}$/, "the new item's key");
    assert.equal(recs[1].lib, 1);
    assert.equal(recs[2].table, "itemTags");
    assert.equal(recs[2].verb, "DELETE");
    assert.equal(recs[2].core, true);
    const s = t.a.summarize(recs)[0];
    assert.equal(
      s.text,
      "added 1 item, moved 1 item to the trash, deleted from Zotero's database directly",
    );
    assert.equal(
      t.sql.filter((q) => q.startsWith("UPDATE items")).length >= 2,
      true,
      "Zotero's own SQL for a save isn't a plugin's SQL",
    );
    assert.equal(recs.filter((r) => r.op === "sql").length, 1);
  });

  await run("a plugin wrapping saveTx over Atlas isn't blamed for your edit", async (t) => {
    const it = await t.make("Mine");
    it.setField("extra", "kept");
    await it.saveTx();
    await t.a.start();
    const DO = t.Zotero.DataObject.prototype;
    const orig = DO.saveTx;
    DO.saveTx = load(`function wrapSaveTx(o) { return wrapSaveTx.orig.call(this, o); }`, URL.wrap);
    DO.saveTx.orig = orig;
    await user.edit(it);
    assert.equal((await t.a.since()).length, 0, "not the wrapper's");
    // ... and the wrapper still names the plugin that asked.
    await bad.emptyExtra([it]);
    const recs = await t.a.since();
    assert.equal(recs.length, 1);
    assert.equal(recs[0].plugin, "bad@example.org");
    DO.saveTx = orig;
  });

  await run(
    "a plugin wrapping saveTx on the item class (in front of Atlas) isn't blamed",
    async (t) => {
      const it = await t.make("Mine");
      it.setField("extra", "kept");
      await it.saveTx();
      await t.a.start();
      const IP = Object.getPrototypeOf(it); // the item class, over Zotero.DataObject.prototype
      IP.saveTx = load(
        `function wrapItemSaveTx(o) { return wrapItemSaveTx.orig.call(this, o); }`,
        URL.wrap,
      );
      IP.saveTx.orig = t.Zotero.DataObject.prototype.saveTx;
      await user.edit(it);
      assert.equal((await t.a.since()).length, 0, "not the wrapper's");
      await bad.emptyExtra([it]);
      const recs = await t.a.since();
      assert.equal(recs.length, 1);
      assert.equal(recs[0].plugin, "bad@example.org");
      delete IP.saveTx;
    },
  );

  await run("stopped: nothing recorded; closed: Zotero's methods as they were", async (t) => {
    const DO = t.Zotero.DataObject.prototype;
    const before = {
      save: DO.save,
      erase: DO.erase,
      q: t.Zotero.DBConnection.prototype.queryAsync,
    };
    const it = await t.make("A");
    await t.a.start();
    assert.notEqual(DO.save, before.save);
    await t.a.stop();
    await bad.emptyExtra([it]);
    assert.equal((await t.a.since()).length, 0);
    await t.a.close();
    assert.equal(DO.save, before.save);
    assert.equal(DO.erase, before.erase);
    assert.equal(t.Zotero.DBConnection.prototype.queryAsync, before.q);
    assert.equal(Object.hasOwn(t.Zotero.Items, "erase"), true);
  });

  await run("tags, trash and annotation edits, kept as Zotero keeps them", async (t) => {
    const it = await t.make("Tagged");
    it.setTags(["unread", "ml"]);
    it.annotationComment = "mine";
    await it.saveTx();
    await t.a.start();
    await bad.retag(it);
    await bad.comment(it);
    await bad.trashBySave(it);
    const recs = await t.a.since();
    assert.equal(recs.length, 3);
    assert.deepEqual(recs[0].fields, { tags: ["ml, unread", "read"] });
    assert.deepEqual(recs[1].fields, { annotationComment: ["mine", "rewritten"] });
    assert.deepEqual(recs[2].fields, { trash: [null, "moved to the trash"] });
    assert.equal(it.deleted, true);
    assert.equal(t.a.summarize(recs)[0].text.includes("tags"), true);
  });

  await run("older than 30 days: dropped, with the files kept for them", async (t) => {
    await t.a.start();
    const folder = path.join(t.dir, "zotero-atlas");
    const day = 86400e3;
    const now = Date.now();
    const lines = [now - 40 * day, now - 2 * day, now]
      .map((ts) => JSON.stringify({ t: ts, plugin: "bad@example.org", op: "save", key: "K" }))
      .join("\n");
    await fsp.mkdir(folder, { recursive: true });
    await fsp.writeFile(path.join(folder, "activity.jsonl"), `${lines}\n`);
    const old = path.join(folder, "deleted", new Date(now - 40 * day).toISOString().slice(0, 10));
    const fresh = path.join(folder, "deleted", new Date(now - 2 * day).toISOString().slice(0, 10));
    await fsp.mkdir(path.join(old, "K"), { recursive: true });
    await fsp.mkdir(path.join(fresh, "K"), { recursive: true });
    await t.a._prune(now);
    assert.equal((await t.a.since()).length, 2);
    assert.equal(fs.existsSync(old), false);
    assert.equal(fs.existsSync(fresh), true);
  });

  await run("summaries read plainly", async (t) => {
    const s = t.a.summarize([
      {
        t: 1,
        plugin: "p",
        name: "P",
        op: "save",
        key: "A",
        fields: { title: ["a", "b"], extra: ["x", "y"], date: ["1", "2"] },
      },
      { t: 2, plugin: "p", name: "P", op: "delete", key: "B" },
      { t: 3, plugin: "p", name: "P", op: "delete", key: "C", file: "c.pdf" },
      { t: 4, plugin: "q", name: "Q", op: "save", key: "D", fields: { tags: ["a", "a, b"] } },
    ]);
    assert.equal(s[0].text, "changed 1 item, deleted 2 items for good");
    assert.equal(s[0].from, 1);
    assert.equal(s[0].to, 3);
    assert.equal(s[1].text, "changed the tags on 1 item");
  });
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
