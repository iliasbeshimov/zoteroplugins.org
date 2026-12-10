// Drives Zotero Atlas's restore points through a real Zotero, across restarts. Each start reads
// <results>/state.json and carries on from its phase; every check goes to <results>/log.jsonl.
// Paths are joined with PathUtils: Windows takes no "/" in a path.
const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const { Sqlite } = ChromeUtils.importESModule("resource://gre/modules/Sqlite.sys.mjs");
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
// Linux sandbox defaults; the Windows run sets these prefs.
const R = Services.prefs.getStringPref("extensions.bt.results", "/results");
const XPI = Services.prefs.getStringPref("extensions.bt.xpi", "/bt/xpi");
const TMP = Services.prefs.getStringPref("extensions.bt.tmp", "/tmp");
const WIN = Services.appinfo.OS === "WINNT";
const STATE = PathUtils.join(R, "state.json");
let conn = null; // the plugin database, held open as a plugin would

async function log(kind, data = {}) {
  const line = `${JSON.stringify({ t: Date.now(), kind, ...data })}\n`;
  await IOUtils.writeUTF8(PathUtils.join(R, "log.jsonl"), line, { mode: "appendOrCreate" });
}
async function check(name, ok, detail = {}) {
  await log("check", { name, ok: Boolean(ok), ...detail });
}
async function readState() {
  try {
    return JSON.parse(await IOUtils.readUTF8(STATE));
  } catch (_e) {
    return { phase: "seed" };
  }
}
async function saveState(s) {
  await IOUtils.writeUTF8(STATE, JSON.stringify(s));
}
async function until(fn, ms, step = 500) {
  const end = Date.now() + ms;
  for (;;) {
    let v;
    try {
      v = await fn();
    } catch (_e) {
      v = null;
    }
    if (v) return v;
    if (Date.now() > end) return null;
    await delay(step);
  }
}
const A = () => Zotero.ZoteroAtlas;
const B = () => Zotero.ZoteroAtlas?.backups;
const lib = () => Zotero.Libraries.userLibraryID;

async function installXpi(path) {
  const { AddonManager } = ChromeUtils.importESModule(
    "resource://gre/modules/AddonManager.sys.mjs",
  );
  const install = await AddonManager.getInstallForFile(Zotero.File.pathToFile(path));
  const events = [];
  install.addListener({
    onInstallStarted: () => events.push("started"),
    onInstallCancelled: () => events.push("cancelled"),
    onInstallEnded: () => events.push("ended"),
    onInstallFailed: () => events.push("failed"),
  });
  install.install();
  return events;
}
async function addon(id) {
  const { AddonManager } = ChromeUtils.importESModule(
    "resource://gre/modules/AddonManager.sys.mjs",
  );
  return AddonManager.getAddonByID(id);
}
async function dbRows(path) {
  const c = await Sqlite.openConnection({ path, readOnly: true });
  try {
    return (await c.execute("SELECT v FROM t ORDER BY v")).map((r) => r.getResultByName("v"));
  } finally {
    await c.close();
  }
}
const fileText = (p) => IOUtils.readUTF8(p).catch(() => null);
const mtime = async (p) => (await IOUtils.stat(p).catch(() => null))?.lastModified ?? null;

async function snapshot(st) {
  // What a restore must bring back (or, after undo, what it must bring back to).
  const a = await Zotero.Items.getAsync(st.itemA);
  const b = await Zotero.Items.getByLibraryAndKeyAsync(lib(), st.keyB);
  const c = st.keyC ? await Zotero.Items.getByLibraryAndKeyAsync(lib(), st.keyC) : null;
  const plug = await addon("plugtest@bt.invalid");
  return {
    titleA: a?.getField("title") ?? null,
    hasB: Boolean(b && !b.deleted),
    hasC: Boolean(c),
    pdfB: await fileText(st.pdfB),
    uni: await fileText(st.uniPath),
    uniTime: await mtime(st.uniPath),
    linked: await fileText(st.linkedPath),
    newFile: await IOUtils.exists(st.newFile),
    mode: Services.prefs.getStringPref("extensions.plugtest.mode", ""),
    apiKey: Services.prefs.getStringPref("extensions.plugtest.apiKey", ""),
    fontSize: Services.prefs.getStringPref("extensions.zotero.fontSize", ""),
    plugVersion: plug?.version ?? null,
    plugActive: plug?.isActive ?? null,
    rows: await dbRows(st.dbPath).catch((e) => `error: ${e}`),
    items: (await Zotero.Items.getAll(lib(), true, false, true)).length,
  };
}

async function compare(label, got, want, keys) {
  for (const k of keys) {
    await check(`${label}: ${k}`, JSON.stringify(got[k]) === JSON.stringify(want[k]), {
      got: got[k],
      want: want[k],
    });
  }
}

/** A picture of a window, drawn by Zotero itself, into /results. */
async function shot(win, name) {
  try {
    const doc = win.document;
    const canvas = doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    const w = win.innerWidth;
    const h = win.innerHeight;
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d").drawWindow(win, 0, 0, w, h, "rgb(255,255,255)");
    const b64 = canvas.toDataURL("image/png").split(",")[1];
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    await IOUtils.write(PathUtils.join(R, `${name}.png`), bytes);
    await log("shot", { name, w, h });
  } catch (e) {
    await log("shot failed", { name, error: String(e) });
  }
}

/** The Backups tab and its sheets, as people see them. */
async function shootWindow(prefix) {
  const win = A().openWindow("backups");
  await until(
    () => win.document?.readyState === "complete" && win.document.querySelector(".bk-row"),
    30000,
  );
  await delay(1500);
  await shot(win, `${prefix}-backups`);
  const q = (sel) => win.document.querySelector(sel);
  const press = async (sel, name) => {
    const b = q(sel);
    if (!b) return log("shot failed", { name, error: `no ${sel}` });
    b.click();
    await delay(2500);
    await shot(win, name);
    win.document.querySelector(".sheet-back:not(#sheet)")?.remove();
  };
  await press(".bk-row .linkish", `${prefix}-changes`);
  await press(".bk-row button:not(.linkish)", `${prefix}-confirm`);
  const change = [...win.document.querySelectorAll(".bk-acts button")].find((b) =>
    b.textContent.startsWith("Change"),
  );
  if (change) {
    change.click();
    await delay(2500);
    await shot(win, `${prefix}-folder`);
    win.document.querySelector(".sheet-back:not(#sheet)")?.remove();
  }
  win.close();
}

async function searchFulltext(word) {
  const s = new Zotero.Search();
  s.libraryID = lib();
  s.addCondition("fulltextContent", "contains", word);
  return (await s.search()).length;
}

// -----------------------------------------------------------------------------------------------

async function seed(st) {
  await log("start", {
    zotero: Zotero.version,
    io: typeof IOUtils,
    path: typeof PathUtils,
    atlas: Boolean(A()),
  });
  const ok = await until(() => B()?.available(), 30000);
  await check("Atlas loads backup.js (backups.available())", ok);
  if (!ok) return finish();
  await check("no restore point yet", (await B().points()).length === 0);

  // A plugin installed from a file: Atlas stops it, makes a restore point, installs it again.
  const t0 = Date.now();
  const ev1 = await installXpi(PathUtils.join(XPI, "plugtest-1.0.xpi"));
  const v1 = await until(
    async () => (await addon("plugtest@bt.invalid"))?.version === "1.0",
    300000,
  );
  const pts1 = await B().points();
  await log("install-1", { ms: Date.now() - t0, events: ev1, points: pts1.map((p) => p.name) });
  await check("file install goes through after the point", v1);
  await check(
    "file install: a restore point first",
    pts1.length === 1 && pts1[0].reason.kind === "install",
    {
      reason: pts1[0]?.reason,
    },
  );
  // The Linux and Mac runs start from the test library (with a PDF); Windows from a new one.
  const stored = await IOUtils.getChildren(
    PathUtils.join(Zotero.DataDirectory.dir, "storage"),
  ).catch(() => []);
  if (stored.length)
    await check(
      "first point holds the template's PDF",
      Object.keys(pts1[0]?.files || {}).some((f) => /^storage\/[A-Z0-9]{8}\/test\.pdf$/.test(f)),
    );
  else await log("no test library: a new one, its PDF added below");
  await check(
    "full-text index and Zotero's journals not in the point",
    !Object.keys(pts1[0]?.files || {}).some((f) => /^(fulltext|zotero)\.sqlite/.test(f)),
    { files: Object.keys(pts1[0]?.files || {}) },
  );
  await check(
    "hand-restore note written",
    await IOUtils.exists(PathUtils.join(B().root(), "How to restore by hand.txt")),
  );

  // Settings, a key, a linked file, a stored file with a name in three scripts, a plugin database.
  Services.prefs.setStringPref("extensions.plugtest.mode", "one");
  Services.prefs.setStringPref("extensions.plugtest.apiKey", "secret-1");
  Services.prefs.setStringPref("extensions.zotero.fontSize", "1.15");
  // A library without a PDF (a new one, on Windows): one item with a file, like the template's.
  let items = await Zotero.Items.getAll(lib(), true, false, false);
  const hasFile = async () => {
    for (const i of items) {
      for (const id of i.isRegularItem() ? i.getAttachments() : []) {
        const att = await Zotero.Items.getAsync(id);
        if (att.isFileAttachment() && (await att.fileExists())) return true;
      }
    }
    return false;
  };
  if (!(await hasFile())) {
    for (const t of ["Deep learning", "Attention is all you need"]) {
      const it = new Zotero.Item("journalArticle");
      it.setField("title", t);
      await it.saveTx();
    }
    const first = (await Zotero.Items.getAll(lib(), true, false, false))[0];
    await IOUtils.makeDirectory(PathUtils.join(TMP, "src"), { ignoreExisting: true });
    const pdf = PathUtils.join(TMP, "src", "test.pdf");
    await IOUtils.writeUTF8(pdf, "%PDF-1.4 computational test document");
    await Zotero.Attachments.importFromFile({ file: pdf, parentItemID: first.id });
    items = await Zotero.Items.getAll(lib(), true, false, false);
  }
  let parentB = null;
  let pdfB = null;
  for (const i of items) {
    for (const id of i.isRegularItem() ? i.getAttachments() : []) {
      const att = await Zotero.Items.getAsync(id);
      if (att.isFileAttachment() && (await att.fileExists())) {
        parentB = i;
        pdfB = att.getFilePath();
      }
    }
  }
  const itemA = items.find((i) => i.isRegularItem() && i !== parentB);
  st.itemA = itemA.id;
  st.keyB = parentB.key;
  st.pdfB = pdfB;
  st.titleA = itemA.getField("title");
  const linkedFile = PathUtils.join(TMP, "linked", "Linked paper é.pdf");
  await IOUtils.makeDirectory(PathUtils.join(TMP, "linked"), { ignoreExisting: true });
  await IOUtils.writeUTF8(linkedFile, "%PDF linked original");
  const linked = await Zotero.Attachments.linkFromFile({
    file: linkedFile,
    parentItemID: itemA.id,
  });
  st.linkedPath = linked.getFilePath();
  const uniSrc = PathUtils.join(TMP, "src", "Résumé 論文 📄.pdf");
  await IOUtils.makeDirectory(PathUtils.join(TMP, "src"), { ignoreExisting: true });
  await IOUtils.writeUTF8(uniSrc, "%PDF unicode original");
  const uni = await Zotero.Attachments.importFromFile({
    file: uniSrc,
    parentItemID: itemA.id,
  });
  st.uniPath = uni.getFilePath();
  // For the plugin to change: tags, a highlight's comment, and an item it trashes by saving.
  const tagged = new Zotero.Item("book");
  tagged.setField("title", "Tagged by me");
  tagged.setTags(["unread", "ml"]);
  await tagged.saveTx();
  const ann = new Zotero.Item("annotation");
  ann.libraryID = lib();
  ann.parentID = uni.id;
  ann.annotationType = "highlight";
  ann.annotationText = "a highlighted sentence";
  ann.annotationComment = "my note";
  ann.annotationColor = "#ffd400";
  ann.annotationPageLabel = "1";
  ann.annotationSortIndex = "00000|000000|00000";
  ann.annotationPosition = JSON.stringify({ pageIndex: 0, rects: [[100, 100, 200, 120]] });
  await ann.saveTx();
  const toTrash = new Zotero.Item("book");
  toTrash.setField("title", "Trashed by saving");
  await toTrash.saveTx();
  st.tagged = { id: tagged.id, key: tagged.key };
  st.ann = { id: ann.id, key: ann.key };
  st.toTrash = { id: toTrash.id, key: toTrash.key };
  st.dbPath = PathUtils.join(Zotero.DataDirectory.dir, "plugtest.sqlite");
  conn = await Sqlite.openConnection({ path: st.dbPath });
  await conn.execute("PRAGMA journal_mode=WAL");
  await conn.execute("CREATE TABLE t (v TEXT)");
  await conn.execute("INSERT INTO t VALUES ('a'), ('b')");
  st.newFile = PathUtils.join(Zotero.DataDirectory.dir, "storage", "NEWFILE1", "made later.txt");

  st.ftBefore = await searchFulltext("computational");
  await log("fulltext before", { found: st.ftBefore });
  // The restore point to come back to, made by hand.
  const t1 = Date.now();
  const target = await B().make();
  st.target = target?.path;
  st.want = await snapshot(st);
  const m = (await B().points()).find((p) => p.path === target?.path);
  await log("target", {
    ms: Date.now() - t1,
    name: target?.name,
    newBytes: m?.newBytes,
    files: Object.keys(m?.files || {}).length,
    linked: Object.keys(m?.linked || {}),
    plugins: m?.plugins,
    prefs: m?.prefs,
    dbs: m?.dbs,
    cloned: m?.cloned,
    want: st.want,
  });
  await check("manual point made", Boolean(target?.path));
  await check("point lists the linked file", Boolean(m?.linked?.[st.linkedPath]));
  await check(
    "point holds the plugin at 1.0 with its file",
    m?.plugins?.some((p) => p.id === "plugtest@bt.invalid" && p.version === "1.0" && p.blob),
  );
  await check(
    "point keeps the plugin's setting",
    m?.prefs?.["extensions.plugtest.mode"] === "one",
    { prefs: m?.prefs },
  );
  await check("point never keeps the key", !("extensions.plugtest.apiKey" in (m?.prefs || {})));
  await check("plugin database in the point", (m?.dbs || []).includes("plugtest.sqlite"), {
    dbs: m?.dbs,
  });
  await saveState(st);

  // Two minutes on (a point that recent covers an install), an update from a file.
  await delay(125000);
  const t2 = Date.now();
  const ev2 = await installXpi(PathUtils.join(XPI, "plugtest-2.0.xpi"));
  const v2 = await until(
    async () => (await addon("plugtest@bt.invalid"))?.version === "2.0",
    300000,
  );
  const pts2 = await B().points();
  await log("install-2", { ms: Date.now() - t2, events: ev2, points: pts2.map((p) => p.name) });
  await check("update installs after its point", v2);
  await check(
    "update: a restore point first",
    pts2[0]?.reason?.kind === "update" && pts2[0]?.reason?.plugin?.version === "2.0",
    { reason: pts2[0]?.reason },
  );
  await check(
    "the update keeps the setting",
    Services.prefs.getStringPref("extensions.plugtest.mode", "") === "one",
  );

  // Damage: the library by Plug Test 2.0 (a packed plugin, so Atlas names it), the rest here.
  const a = await Zotero.Items.getAsync(st.itemA);
  const pdfKey = PathUtils.filename(PathUtils.parent(st.pdfB));
  st.damageAt = Date.now();
  const keys = await Zotero.PlugTest.damage({
    itemA: st.itemA,
    parentB: parentB.id,
    tagged: st.tagged.id,
    annotation: st.ann.id,
    trashBySave: st.toTrash.id,
  });
  st.keyC = keys.keyC;
  await IOUtils.writeUTF8(st.uniPath, "%PDF unicode overwritten");
  await IOUtils.writeUTF8(st.linkedPath, "%PDF linked overwritten");
  await IOUtils.makeDirectory(PathUtils.parent(st.newFile), { ignoreExisting: true });
  await IOUtils.writeUTF8(st.newFile, "new");
  Services.prefs.setStringPref("extensions.plugtest.mode", "two");
  Services.prefs.setStringPref("extensions.plugtest.apiKey", "secret-2");
  Services.prefs.setStringPref("extensions.zotero.fontSize", "2");
  await conn.execute("INSERT INTO t VALUES ('c')");
  st.damaged = await snapshot(st);
  await log("damaged", { damaged: st.damaged });

  // What plugins changed: every change named, Plug Test's, with what it was before.
  const AC = A().activity;
  const recs = await AC.since(st.damageAt);
  await log("activity", { recs });
  const P = "plugtest@bt.invalid";
  const rec = (op, key) => recs.find((r) => r.op === op && r.key === key);
  await check("activity: on by default", AC.on());
  await check(
    "activity: every change is Plug Test's",
    recs.length >= 6 && recs.every((r) => r.plugin === P && r.name === "Plug Test"),
    { n: recs.length, who: [...new Set(recs.map((r) => r.plugin))] },
  );
  await check(
    "activity: the title, before and after",
    JSON.stringify(rec("save", a.key)?.fields?.title) ===
      JSON.stringify([st.titleA, "Changed by a bad plugin"]),
    { fields: rec("save", a.key)?.fields },
  );
  await check(
    "activity: the deleted item and its PDF",
    Boolean(rec("delete", st.keyB) && rec("delete", pdfKey)),
  );
  const kept = rec("delete", pdfKey)?.rescued;
  await check(
    "activity: the deleted PDF copied aside",
    Boolean(kept) && (await IOUtils.readUTF8(kept).catch(() => "")) === st.want.pdfB,
    { kept },
  );
  await check(
    "activity: added, trashed, SQL",
    Boolean(
      rec("add", keys.keyC) &&
        rec("trash", keys.keyT) &&
        recs.some((r) => r.op === "sql" && r.table === "items"),
    ),
  );
  const fieldsOf = (key) => recs.find((r) => r.op === "save" && r.key === key)?.fields;
  await check(
    "activity: tags, before and after",
    JSON.stringify(fieldsOf(st.tagged.key)?.tags) === JSON.stringify(["ml, unread", "read"]),
    { fields: fieldsOf(st.tagged.key) },
  );
  await check(
    "activity: a highlight's comment, before and after",
    JSON.stringify(fieldsOf(st.ann.key)?.annotationComment) ===
      JSON.stringify(["my note", "rewritten by a plugin"]),
    { fields: fieldsOf(st.ann.key) },
  );
  await check(
    "activity: moved to the trash by saving",
    JSON.stringify(fieldsOf(st.toTrash.key)?.trash) ===
      JSON.stringify([null, "moved to the trash"]),
    { fields: fieldsOf(st.toTrash.key) },
  );
  // The alert: a bar in Zotero's window, red (deleted for good).
  const main = Zotero.getMainWindow();
  const barText = () => {
    const b = main.document.getElementById("zotero-atlas-banner");
    return b && !b.parentNode.hasAttribute("collapsed") ? b.textContent : "";
  };
  await until(() => barText().includes("Plug Test"), 30000);
  await check(
    "alert: a bar in Zotero's window",
    /Plug Test .*deleted .* for good/.test(barText()),
    { text: barText() },
  );
  // Across the window, as Zotero's own bars are (not squeezed into a column beside the panes).
  const barBox = main.document.getElementById("zotero-atlas-banner")?.getBoundingClientRect();
  await check("alert: the bar spans the window", (barBox?.width || 0) > main.innerWidth * 0.7, {
    width: barBox?.width,
    window: main.innerWidth,
  });
  await delay(800);
  await shot(main, "main-alert");
  // "See what changed": the Atlas window, at Plug Test's changes.
  AC.show(P, st.damageAt);
  const win = await until(() => {
    const w =
      Services.wm.getMostRecentWindow("zotero-atlas") ||
      [...Services.wm.getEnumerator(null)].find((x) => x.location?.href?.includes("atlas.xhtml"));
    return w?.document?.querySelector(".bk-plugin") ? w : null;
  }, 30000);
  await check(
    "alert: See what changed shows Plug Test's card",
    Boolean(win?.document.querySelector(".bk-plugin")?.textContent.includes("Plug Test")),
  );
  if (win) {
    await delay(1500);
    await shot(win, "window-plugin-changes");
    // Restore from here: Plug Test stays off after the restart, and the sheet says so.
    const go = [...win.document.querySelectorAll(".sheet button")].find((b) =>
      b.textContent.startsWith("Restore to"),
    );
    go?.click();
    const plan = await until(() => {
      const ul = win.document.querySelector(".sheet .bk-plan");
      return ul?.textContent.includes("restarts") ? ul : null;
    }, 30000);
    await check(
      "restore from a plugin's changes: the sheet says it stays off",
      Boolean(plan?.textContent.includes("Plug Test stays turned off after the restart")),
      { text: plan?.textContent },
    );
    await delay(800);
    await shot(win, "window-plugin-confirm");
    win.document.querySelector(".sheet-back:not(#sheet)")?.remove();
    await until(() => win.document.querySelector("#bk-activity .bk-row"), 10000);
    win.document.getElementById("bk-activity")?.scrollIntoView();
    await delay(800);
    await shot(win, "window-activity");
    win.close();
  }
  // "That's fine": the bar goes, and Plug Test's deletes don't alert again.
  AC.fine(P);
  await check("alert: That's fine hides it", !barText().includes("Plug Test"));
  await check("alert: quiet for Plug Test's deletes", AC.quiet()[P]?.delete === true);

  // What changed since the target.
  const ch = await B().changesSince(st.target);
  await log("changes", {
    added: ch.added,
    deleted: ch.deleted,
    changed: ch.changed,
    trashed: ch.trashed,
    files: ch.files,
  });
  await check("changes: the added item", ch.added.includes(st.keyC), { added: ch.added });
  await check("changes: the deleted item", ch.deleted.includes(st.keyB), { deleted: ch.deleted });
  await check("changes: the changed item", ch.changed.includes(a.key), { changed: ch.changed });
  await check(
    "changes: files",
    ch.files.missing.length >= 1 && ch.files.changed.length >= 1 && ch.files.added.length >= 1,
    { files: ch.files },
  );

  // A point still syncing from another computer (a file not here yet): nothing is started.
  const pt = (await B().points()).find((x) => x.path === st.target);
  const rel = Object.keys(pt?.files || {}).find((k) => k.endsWith(".pdf"));
  const id = rel && pt.files[rel][0];
  const blob =
    id &&
    PathUtils.join(PathUtils.parent(PathUtils.parent(st.target)), "files", id.slice(0, 2), id);
  if (blob) await IOUtils.move(blob, `${blob}.away`);
  const early = await B()
    .restore(st.target, {})
    .then(
      () => null,
      (x) => x,
    );
  if (blob) await IOUtils.move(`${blob}.away`, blob);
  await check(
    "restore: a point with a file not here yet isn't started",
    Boolean(blob) && early?.atlas?.code === "incomplete" && early.atlas.missing === 1,
    { rel, error: String(early), atlas: early?.atlas },
  );
  const stillOn = Boolean((await addon(P))?.isActive);
  const mk0 = await B().marker();
  await check("restore: ...and nothing was changed", !mk0 && stillOn, { marker: mk0, stillOn });

  st.phase = "restored";
  st.restoreAt = Date.now();
  await saveState(st);
  await log("restoring", { target: st.target });
  // The plugin that owns the database closes it when Atlas turns it off for the restore.
  await conn?.close();
  conn = null;
  // As from Plug Test's changes: it stays off after the restart.
  const r = await B().restore(st.target, { culprit: P });
  await log("restore returned", { r });
}

async function afterRestore(st, label, want, next, { culprit } = {}) {
  // Atlas finishes the restore when it starts (plugins back on, auto-sync back): wait for it.
  const done = await until(
    async () => !(await B().marker?.()) && A().backups.status().note,
    120000,
  );
  const note = A().backups.status().note;
  await log(`${label}: note`, { note, ms: Date.now() - st.restoreAt });
  await check(`${label}: finished after the restart`, Boolean(note?.done), { note });
  const got = await snapshot(st);
  await log(`${label}: state`, { got });
  await compare(label, got, want, [
    "titleA",
    "hasB",
    "hasC",
    "pdfB",
    "uni",
    "linked",
    "newFile",
    "mode",
    "fontSize",
    "plugVersion",
    "rows",
    "items",
  ]);
  await check(`${label}: the key stays as it is now`, got.apiKey === "secret-2", {
    apiKey: got.apiKey,
  });
  if (culprit) {
    // The plugin whose changes were undone: off, named in the bar, until it's turned back on.
    await check(`${label}: that plugin stays off`, got.plugActive === false, {
      plugActive: got.plugActive,
    });
    await check(
      `${label}: the bar says so`,
      (note?.stayedOff || []).some((p) => p.id === culprit),
      { stayedOff: note?.stayedOff },
    );
    const main = Zotero.getMainWindow();
    const bar = () => main.document.getElementById("zotero-atlas-banner")?.textContent || "";
    await until(() => bar().includes("is turned off"), 10000);
    await check(
      `${label}: the bar in Zotero's window says so`,
      /Plug Test is turned off/.test(bar()),
      {
        text: bar(),
      },
    );
    await delay(800);
    await shot(main, `main-${label}-plugin-off`);
    await B().turnOn(culprit);
    got.plugActive = (await addon(culprit))?.isActive ?? null;
  }
  await check(`${label}: plugin on`, got.plugActive === true, { plugActive: got.plugActive });
  if (want.uniTime)
    await check(`${label}: file time put back`, got.uniTime === want.uniTime, {
      got: got.uniTime,
      want: want.uniTime,
    });
  const integrity = await Zotero.DB.valueQueryAsync("PRAGMA integrity_check");
  await check(`${label}: database intact`, integrity === "ok", { integrity });
  await check(
    `${label}: sync setting back`,
    Services.prefs.getBoolPref("extensions.zotero.sync.autoSync", null) === false,
  );
  if (next) await next(note);
  return { done, note };
}

async function restored(st) {
  const { note } = await afterRestore(st, "restore", st.want, null, {
    culprit: "plugtest@bt.invalid",
  });
  // The record of what plugins changed isn't in a restore point: a restore keeps it.
  const kept = await A().activity.since(st.damageAt);
  await check(
    "activity: kept through the restore",
    kept.some((r) => r.plugin === "plugtest@bt.invalid" && r.op === "delete"),
    { n: kept.length },
  );
  await delay(1000);
  await shot(Zotero.getMainWindow(), "main-after-restore");
  await shootWindow("window");
  // The full-text index (Zotero 10+: dropped and rebuilt) finds the template PDF's words again.
  if (st.ftBefore > 0) {
    const found = await until(
      async () => (await searchFulltext("computational")) > 0,
      120000,
      2000,
    );
    await check("full-text search works after the restore", Boolean(found));
  }
  // Undo: the point made just before restoring.
  st.phase = "undone";
  st.restoreAt = Date.now();
  st.undoFrom = note?.before;
  await saveState(st);
  await check("undo point named", Boolean(note?.before));
  await B().restore(note.before);
}

async function undone(st) {
  await afterRestore(st, "undo", { ...st.damaged, uniTime: null });
  // A crash halfway: restore the target again, and kill Zotero once files are being put back.
  st.phase = "crashed";
  st.restoreAt = Date.now();
  await saveState(st);
  await IOUtils.writeUTF8(PathUtils.join(R, "relaunch"), "1");
  const marker = PathUtils.join(
    Services.dirsvc.get("ProfD", Ci.nsIFile).path,
    "zotero-atlas-restore.json",
  );
  const killer = (async () => {
    const hit = await until(
      async () => JSON.parse(await IOUtils.readUTF8(marker)).phase === "files",
      300000,
      20,
    );
    await log("killing", { phase: hit ? "files" : "timeout" });
    const p = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
    const pid = String(Services.appinfo.processID);
    if (WIN) {
      p.init(Zotero.File.pathToFile("C:\\Windows\\System32\\taskkill.exe"));
      p.run(false, ["/F", "/PID", pid], 3);
    } else {
      p.init(Zotero.File.pathToFile("/bin/kill"));
      p.run(false, ["-9", pid], 2);
    }
  })();
  B()
    .restore(st.target)
    .catch(() => {});
  await killer;
}

// "You": code in a file no plugin owns, started from a timer, so no plugin is on the stack (as
// when you click). An import and a bulk edit; once "gate" opens, trash, empty-trash, an edit and
// a delete.
const YOU = `
var edited, done = new Promise((resolve, reject) => {
  let ok;
  edited = new Promise((r) => { ok = r; });
  win.setTimeout(function you() {
    (async function () {
      const tr = new Zotero.Translate.Import();
      tr.setString(ris);
      tr.setTranslator((await tr.getTranslators())[0]);
      const items = await tr.translate({ libraryID: lib });
      for (const it of items.slice(0, 21)) {
        it.setField("title", it.getField("title") + " (edited)");
        await it.saveTx();
      }
      ok();
      await gate;
      // All at once, while the plugin's transaction runs: Zotero queues each after it.
      const one = items[25];
      one.setField("title", "Edited once more");
      await Promise.all([
        Zotero.Items.trashTx(items.slice(21, 23).map((it) => it.id)),
        Zotero.Items.erase(items.slice(23, 25).map((it) => it.id)),
        one.saveTx(),
        items[26].eraseTx(),
      ]);
      return items.map((it) => it.key);
    })().then(resolve, reject);
  }, 0);
});
`;

/** Your own import and bulk edit, then trash, empty-trash, an edit and a delete while a plugin's
 * transaction runs: none of it named after a plugin, no alert. */
async function yours() {
  const AC = A().activity;
  const t0 = Date.now();
  const alerts = AC.alerts().length;
  const other = AC.counts().other;
  const dir = PathUtils.join(TMP, "you");
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });
  const file = PathUtils.join(dir, "you.js");
  await IOUtils.writeUTF8(file, YOU);
  let open;
  const ris = Array.from(
    { length: 27 },
    (_, i) => `TY  - JOUR\nTI  - Imported paper ${i}\nAU  - Doe, Jane\nPY  - 2020\nER  - \n`,
  ).join("\n");
  const scope = {
    Zotero,
    win: Zotero.getMainWindow(),
    ris,
    lib: lib(),
    gate: new Promise((r) => {
      open = r;
    }),
  };
  let keys = [];
  try {
    Services.scriptloader.loadSubScript(PathUtils.toFileURI(file), scope);
    await scope.edited;
    // A plugin's transaction (the driver's) is running when you trash and empty the trash.
    const held = Zotero.DB.executeTransaction(async () => {
      await delay(1500);
    });
    await until(() => Zotero.DB.inTransaction(), 5000, 20);
    open();
    keys = await scope.done;
    await held;
  } catch (e) {
    await log("error", { error: `yours: ${e}`, stack: e?.stack });
  }
  await delay(4000); // past an alert's wait for the rest of a burst
  const recs = (await AC.since(t0)).filter((r) => keys.includes(r.key));
  await check("yours: an import, 22 edits, trash, empty-trash, a delete", keys.length === 27, {
    n: keys.length,
  });
  await check("yours: none of it named after a plugin", recs.length === 0, {
    n: recs.length,
    who: [...new Set(recs.map((r) => `${r.plugin} ${r.op}`))],
  });
  await check("yours: no alert", AC.alerts().length === alerts, {
    alerts: AC.alerts().slice(alerts),
  });
  await check("yours: counted as other changes", AC.counts().other > other, {
    before: other,
    after: AC.counts().other,
  });
}

/** A plugin (the driver) emptying the trash: Zotero looks the items up first (an await) and
 * then deletes them for good. Each is named after the plugin, with an alert. */
async function pluginEmptiesTrash() {
  const AC = A().activity;
  const t0 = Date.now();
  const ids = await Zotero.Items.getDeleted(lib(), true);
  await Zotero.Items.emptyTrash(lib());
  await delay(4000); // past an alert's wait for the rest of a burst
  const dels = (await AC.since(t0)).filter((r) => r.op === "delete");
  const mine = dels.filter((r) => r.plugin === "driver@bt.invalid");
  await check(
    "a plugin emptying the trash: each item named",
    ids.length > 0 && mine.length >= ids.length && mine.length === dels.length,
    { trashed: ids.length, named: mine.length, deletes: dels.length },
  );
  await check(
    "a plugin emptying the trash: an alert",
    AC.alerts().some((a) => a.plugin === "driver@bt.invalid" && a.kind === "delete"),
    { alerts: AC.alerts() },
  );
}

/** The backup folder: moved to another (a stand-in for a cloud folder), away, back, and read
 * from as another computer would. */
async function folders() {
  const cloud = PathUtils.join(TMP, "cloud");
  const target = PathUtils.join(cloud, "Zotero Atlas Backups");
  const before = await B().points();
  const mv = await B().moveTo(target);
  const after = await B().points();
  await check(
    "folder: moved, every point across",
    B().root() === target && after.length === before.length && mv?.moved > 0,
    { mv, before: before.length, after: after.length },
  );
  await check("folder: the old copy freed", !(await IOUtils.exists(mv?.from || "")), {
    from: mv?.from,
  });
  const p1 = await B().make();
  await check(
    "folder: a new point goes there",
    Boolean(p1?.path?.startsWith(target) && !p1.fellBack),
    {
      path: p1?.path,
    },
  );
  // The folder goes away (a drive unplugged, a cloud app stopped): a file where it was.
  const away = `${cloud}-away`;
  await IOUtils.move(cloud, away);
  await IOUtils.writeUTF8(cloud, "not a folder");
  const p2 = await B().make();
  await check(
    "folder: away, the point kept on this computer",
    Boolean(p2?.fellBack && p2.path.startsWith(B().defaultRoot())),
    { path: p2?.path, fellBack: p2?.fellBack },
  );
  await IOUtils.remove(cloud);
  await IOUtils.move(away, cloud);
  const n = await B().gather();
  const list = await B().points();
  await check(
    "folder: back, the point moved there",
    n >= 1 && list.length > 0 && list.every((p) => p.path.startsWith(target)),
    { n, paths: list.map((p) => p.path) },
  );
  const comps = await B().computersIn(target);
  await check(
    "folder: another computer sees this one's points",
    comps.length === 1 && comps[0].points.length === list.length,
    { comps: comps.map((c) => [c.name, c.points.length]) },
  );
  const plan = await B().plan(comps[0]?.points[0]?.path, { newComputer: true });
  await log("folder: plan for a new computer", { plan });
  await check("folder: a restore plan for a new computer", Boolean(plan && !plan.tooNew));
  const home = await B().moveTo(B().defaultRoot());
  await check("folder: back to this computer", B().root() === B().defaultRoot(), { home });
}

async function crashed(st) {
  // First start after the kill: Atlas picks the restore up and restarts Zotero; the driver waits.
  // Past the restart ("restarted", "sync", "finish"), Atlas only finishes: go on.
  const mk = await B().marker();
  if (mk && !["restarted", "sync", "finish"].includes(mk.phase)) {
    await log("resuming after the crash", { phase: mk.phase, attempts: mk.attempts });
    return;
  }
  await afterRestore(st, "after crash", st.want);
  const pts = await B().points();
  await log("points at the end", {
    points: pts.map((p) => [p.name, p.reason.kind]),
    usage: await B().usage(),
  });
  await check("restore points kept", pts.length >= 4, { n: pts.length });
  await folders();
  await yours();
  await pluginEmptiesTrash();
  if (!WIN) return finish();
  // Windows: a PDF open in another program (held with no sharing): Atlas asks; Try again works.
  await IOUtils.writeUTF8(st.uniPath, "%PDF changed while open elsewhere");
  await IOUtils.writeUTF8(PathUtils.join(R, "lock-request"), st.uniPath);
  const held = await until(() => IOUtils.exists(PathUtils.join(R, "lock-held")), 60000);
  await check("windows: the file is held open elsewhere", Boolean(held));
  st.phase = "locked";
  st.restoreAt = Date.now();
  st.asked = [];
  await saveState(st);
  await B().restore(st.target, {
    ask: async ({ file, error }) => {
      st.asked.push({ file, error });
      await saveState(st);
      if (st.asked.length > 1) return "skip";
      await IOUtils.writeUTF8(PathUtils.join(R, "unlock-request"), "1");
      await until(() => IOUtils.exists(PathUtils.join(R, "lock-released")), 60000);
      return "retry";
    },
  });
}

async function locked(st) {
  await afterRestore(st, "after lock", st.want);
  await check("windows: Atlas asked about the open file once", st.asked?.length === 1, {
    asked: st.asked,
  });
  await check(
    "windows: the open file was the one asked about",
    st.asked?.[0]?.file === st.uniPath,
    { asked: st.asked?.[0]?.file, want: st.uniPath },
  );
  finish();
}

/** A big library: `n` attachment files (small, to keep the run short), then restore points timed. */
async function scale(n) {
  const data = Zotero.DataDirectory.dir;
  const body = `%PDF-1.4 ${"x".repeat(4000)}`;
  const file = (i) =>
    PathUtils.join(data, "storage", `SC${String(i).padStart(6, "0")}`, "paper.pdf");
  let t = Date.now();
  for (let i = 0; i < n; i++) {
    await IOUtils.makeDirectory(PathUtils.parent(file(i)), { ignoreExisting: true });
    await IOUtils.writeUTF8(file(i), `${body}${i}`);
  }
  await log("scale: files written", { n, ms: Date.now() - t });
  const time = async (label, fn) => {
    t = Date.now();
    const r = await fn();
    const ms = Date.now() - t;
    await log(`scale: ${label}`, { ms, files: r?.files, newBytes: r?.newBytes, name: r?.name });
    return { r, ms };
  };
  const first = await time("first point", () => B().make());
  const same = await time("next point, nothing changed", () => B().make());
  for (let i = 0; i < 100; i++) await IOUtils.writeUTF8(file(i * 7), `${body} changed`);
  const some = await time("next point, 100 files changed", () => B().make());
  t = Date.now();
  const ch = await B().changesSince(same.r.path);
  await log("scale: what changed", { ms: Date.now() - t, changed: ch.files.changed.length });
  t = Date.now();
  const plan = await A().backups.plan(first.r.path);
  await log("scale: restore plan", { ms: Date.now() - t, plan });
  await check(`scale: a point of ${n} more files`, Boolean(first.r?.name), { ms: first.ms });
  await check(
    "scale: the next point, nothing changed, under 60 s",
    Boolean(same.r?.name) && same.ms < 60000,
    { ms: same.ms },
  );
  await check(
    "scale: only the 100 changed files copied",
    some.r?.newBytes > 0 && some.r.newBytes < 100 * 5000,
    { newBytes: some.r?.newBytes },
  );
  await check("scale: what changed finds the 100", ch.files.changed.length === 100, {
    n: ch.files.changed.length,
  });
}

async function finish() {
  const n = Services.prefs.getIntPref("extensions.bt.scale", 0);
  if (n) {
    try {
      await scale(n);
    } catch (e) {
      await log("error", { error: `scale: ${e}`, stack: e.stack });
    }
  }
  await log("finish");
  await IOUtils.writeUTF8(PathUtils.join(R, "done"), "1");
  Services.startup.quit(Ci.nsIAppStartup.eForceQuit);
}

/** An existing user's update: the released Atlas runs, the new build installs over it while
 * Zotero runs (as Zotero's update does), and comes up with restore points and the log on. A
 * released Atlas with restore points (1.8.0 on) makes its first one before the update, and the
 * new build must keep it. */
async function upgrade() {
  const ID = "atlas@zoteroatlas.com";
  const want = Services.prefs.getStringPref("extensions.bt.newVersion", "");
  const before = await addon(ID);
  await log("upgrade: from", { version: before?.version });
  await check(
    "upgrade: the released Atlas runs first",
    Boolean(before?.isActive && before.version !== want && A()),
    { version: before?.version, want },
  );
  const old = A();
  let kept = [];
  if (B()?.available?.()) {
    const made = await until(
      async () => {
        const p = await B().points();
        return p.length ? p : null;
      },
      180000,
      2000,
    );
    kept = (made || []).map((p) => p.name);
    await check("upgrade: the released Atlas made a restore point to keep", kept.length > 0, {
      kept,
    });
  }
  await delay(5000);
  const t0 = Date.now();
  await installXpi(PathUtils.join(XPI, "atlas-new.xpi"));
  const now = await until(async () => {
    const a = await addon(ID);
    return a?.isActive && a.version === want ? a : null;
  }, 60000);
  await check("upgrade: the new version runs, no restart", Boolean(now), { want });
  // The new build's own Atlas, not the released one's still in memory.
  await until(() => A() && A() !== old && B(), 60000);
  await check(
    "upgrade: restore points on",
    Boolean(A() !== old && B()?.available?.()) &&
      Services.prefs.getStringPref("extensions.zotero-atlas.backups", "on") !== "off",
  );
  if (kept.length) {
    const after = (await B().points()).map((p) => p.name);
    await check(
      "upgrade: the released Atlas's restore points are kept",
      kept.every((n) => after.includes(n)),
      { kept, after },
    );
  }
  await check("upgrade: what plugins change, on", Boolean(A().activity?.on?.()));
  await delay(3000);
  const hrefs = () => [...Services.wm.getEnumerator(null)].map((w) => w.location?.href || "");
  await check("upgrade: no first-run screen", !hrefs().some((h) => h.includes("firstrun")), {
    windows: hrefs(),
  });
  await check(
    "upgrade: no install message (nothing handed over)",
    !hrefs().some((h) => h.includes("progressWindow")),
    { windows: hrefs() },
  );
  const main = Zotero.getMainWindow();
  await check(
    "upgrade: one Atlas button",
    main.document.querySelectorAll("#zotero-atlas-tb").length === 1,
    { n: main.document.querySelectorAll("#zotero-atlas-tb").length },
  );
  const first = await until(async () => (await B().points()).length > 0, 180000, 2000);
  await check("upgrade: a first restore point", Boolean(first), { ms: Date.now() - t0 });
  const errs = Services.console
    .getMessageArray()
    .filter(
      (m) =>
        m instanceof Ci.nsIScriptError &&
        !(m.flags & Ci.nsIScriptError.warningFlag) &&
        /atlas/i.test(`${m.sourceName} ${m.errorMessage}`),
    )
    .map((m) => `${m.errorMessage} @ ${m.sourceName}:${m.lineNumber}`);
  await check("upgrade: no errors from Atlas", errs.length === 0, { errs: errs.slice(0, 8) });
  await shot(main, "main-after-upgrade");
  finish();
}

async function main() {
  if (Services.prefs.getStringPref("extensions.bt.mode", "") === "upgrade") {
    await Zotero.uiReadyPromise;
    await until(() => A(), 60000);
    try {
      await upgrade();
    } catch (e) {
      await log("error", { phase: "upgrade", error: String(e), stack: e?.stack });
      finish();
    }
    return;
  }
  const st = await readState();
  await log("phase", { phase: st.phase });
  await Zotero.uiReadyPromise;
  await until(() => B(), 60000);
  try {
    if (st.phase === "seed") await seed(st);
    else if (st.phase === "restored") await restored(st);
    else if (st.phase === "undone") await undone(st);
    else if (st.phase === "crashed") await crashed(st);
    else if (st.phase === "locked") await locked(st);
  } catch (e) {
    await log("error", { phase: st.phase, error: String(e), stack: e?.stack });
    finish();
  }
}

function install() {}
function uninstall() {}
function startup() {
  // Not awaited: Zotero waits for each plugin's startup(). A failure before the log exists goes
  // to Zotero's debug output.
  main().catch((e) => Zotero.debug(`backup test driver: ${e}\n${e?.stack}`, 1));
}
function shutdown() {
  // As a plugin does: its database closed when it stops (or Zotero waits for it at quit).
  conn?.close().catch(() => {});
  conn = null;
}
