/* global Services, ChromeUtils, IOUtils, Zotero, Ci */
// Handoff driver (sandbox/atlas/handoff/run.sh). Phases (HOFF_PHASE): F installs Atlas from a plugin-named file in a
// fresh profile; R restarts after the plugin was removed; O installs plugin-named Atlas files over
// the Atlas already there; U (its own profile) installs the previous release, then the candidate
// named for Zoplicate over it. L, LC and D wait for links the outside script delivers and record
// checkpoints (Atlas's page, what's installed, the selected item) until /tmp/done-<phase>.
const PHASE = Services.env.get("HOFF_PHASE") || "F";
const OUT = `/h/results/driver-${PHASE}.json`;
const XHTML = "http://www.w3.org/1999/xhtml";
const ATLAS = "atlas@zoteroatlas.com";
const out = { phase: PHASE, events: [], windows: [], errors: [], console: [] };
const save = () => IOUtils.writeUTF8(OUT, JSON.stringify(out, null, 1)).catch(() => {});
const ev = (what, o = {}) => {
  out.events.push({ what, at: Date.now(), ...o });
  save();
};
const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
let AM;

// biome-ignore lint/correctness/noUnusedVariables: Zotero calls it
function install() {}
// biome-ignore lint/correctness/noUnusedVariables: Zotero calls it
function uninstall() {}
// biome-ignore lint/correctness/noUnusedVariables: Zotero calls it
function shutdown() {}

function wins() {
  const l = [];
  const e = Services.wm.getEnumerator(null);
  while (e.hasMoreElements()) l.push(e.getNext());
  return l;
}
const byUrl = (re) => wins().find((w) => re.test(w.document?.documentURI || ""));
const atlasWin = () => byUrl(/zotero-atlas\/content\/atlas\.xhtml/);
const firstRunWin = () => byUrl(/zotero-atlas\/content\/firstrun\.xhtml/);
async function waitFor(fn, ms) {
  for (let t = 0; t < ms; t += 1000) {
    const v = await fn();
    if (v) return v;
    await delay(1000);
  }
  return null;
}
async function addon(id) {
  const a = await AM.getAddonByID(id);
  return a
    ? { id: a.id, version: a.version, active: a.isActive, source: a.sourceURI?.spec || null }
    : null;
}
function prefs() {
  const o = {};
  for (const k of Services.prefs.getChildList("extensions.zotero-atlas."))
    if (!/state|Etag|etag/.test(k))
      try {
        o[k] = Services.prefs.getStringPref(k);
      } catch (_e) {
        o[k] = "?";
      }
  return o;
}
function view() {
  const w = atlasWin();
  if (!w) return null;
  try {
    const v = w.zoteroAtlasFind?.view;
    return { name: v?.name ?? null, slug: v?.slug ?? null };
  } catch (e) {
    return { error: String(e) };
  }
}

async function snap(name) {
  try {
    const buf = await IOUtils.read("/tmp/fb/Xvfb_screen0");
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const f = (i) => dv.getUint32(i * 4, false);
    const [headerSize, width, height, bpp, bpl, ncolors] = [f(0), f(4), f(5), f(11), f(12), f(19)];
    const lsb = f(7) === 0;
    const start = headerSize + ncolors * 12;
    const win = Zotero.getMainWindow();
    const canvas = win.document.createElementNS(XHTML, "canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(width, height);
    const px = bpp / 8;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const o = start + y * bpl + x * px,
          p = (y * width + x) * 4;
        img.data[p] = lsb ? buf[o + 2] : buf[o + 1];
        img.data[p + 1] = lsb ? buf[o + 1] : buf[o + 2];
        img.data[p + 2] = lsb ? buf[o] : buf[o + 3];
        img.data[p + 3] = 255;
      }
    ctx.putImageData(img, 0, 0);
    const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
    await IOUtils.write(
      `/h/results/${PHASE}-${name}.png`,
      new Uint8Array(await blob.arrayBuffer()),
    );
  } catch (e) {
    out.errors.push(`snap ${name}: ${e}`);
  }
}

async function installFrom(path) {
  const { FileUtils } = ChromeUtils.importESModule("resource://gre/modules/FileUtils.sys.mjs");
  const inst = await AM.getInstallForFile(new FileUtils.File(path), null, {
    source: "about:addons",
    method: "install-from-file",
  });
  await inst.install();
  ev("installed-file", { path, atlas: await addon(ATLAS) });
}

// The first-run screen: note it, picture it, and close it as a person might (keeps "hold").
async function closeFirstRun(ms) {
  const w = await waitFor(() => firstRunWin(), ms);
  if (!w) {
    ev("first-run", { shown: false });
    return;
  }
  await delay(1500);
  await snap("first-run");
  ev("first-run", {
    shown: true,
    text: (w.document.documentElement.textContent || "").replace(/\s+/g, " ").slice(0, 300),
  });
  w.close();
}

async function expect(label, pluginId, { install: wantInstall, slug }) {
  let got;
  if (wantInstall) got = await waitFor(() => addon(pluginId), 120000);
  else {
    // Nothing should install: give it time to, then look.
    await delay(25000);
    got = await addon(pluginId);
  }
  await waitFor(() => view()?.slug, 60000);
  await delay(2500);
  await snap(label);
  ev("result", {
    label,
    plugin: got,
    atlasWindow: !!atlasWin(),
    view: view(),
    wantInstall,
    slug,
    prefs: prefs(),
  });
  return got;
}

// biome-ignore lint/correctness/noUnusedVariables: Zotero calls it
function startup() {
  Services.console.registerListener({
    observe(m) {
      const s = String(m.message ?? m);
      if (/atlas/i.test(s) && out.console.length < 300) out.console.push(s.slice(0, 400));
    },
  });
  Services.ww.registerNotification((win, topic) => {
    if (topic !== "domwindowopened") return;
    win.addEventListener(
      "load",
      () => {
        out.windows.push({ at: Date.now(), url: win.document.documentURI });
        save();
      },
      { once: true },
    );
  });
  run()
    .catch((e) => {
      out.errors.push(String(e?.stack || e));
      save();
    })
    .finally(async () => {
      await save();
      await IOUtils.writeUTF8(`/tmp/finished-${PHASE}`, "1");
      Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
    });
}

const exists = (p) => IOUtils.exists(p).catch(() => false);
async function checkpoints() {
  const items = await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, true);
  const regular = items.filter((i) => i.isRegularItem());
  const item = regular[regular.length - 1];
  if (item) await IOUtils.writeUTF8("/tmp/itemkey", item.key);
  ev("item", { key: item?.key, regular: regular.length });
  await delay(2000);
  await IOUtils.writeUTF8(`/tmp/ready-${PHASE}`, "1");
  for (let i = 0; i < 400 && !(await exists(`/tmp/done-${PHASE}`)); i++) {
    if (await exists(`/tmp/snap-${PHASE}`)) {
      await IOUtils.remove(`/tmp/snap-${PHASE}`);
      const name = (await IOUtils.readUTF8(`/tmp/snapname-${PHASE}`).catch(() => "x")).trim();
      let selected = null;
      try {
        selected = Zotero.getActiveZoteroPane()
          ?.getSelectedItems()
          .map((x) => x.key);
      } catch (e) {
        selected = String(e);
      }
      ev("checkpoint", {
        name,
        view: view(),
        atlasWindow: !!atlasWin(),
        atlas: await addon(ATLAS),
        zoplicate: await addon("zoplicate@chenglongma.com"),
        selected,
        windows: wins().map((w) => w.document?.documentURI),
      });
      await snap(name);
      await IOUtils.writeUTF8(`/tmp/snapped-${PHASE}`, "1");
    }
    for (const act of ["disable", "uninstall"]) {
      if (!(await exists(`/tmp/${act}-${PHASE}`))) continue;
      await IOUtils.remove(`/tmp/${act}-${PHASE}`);
      atlasWin()?.close();
      const a = await AM.getAddonByID(ATLAS);
      if (act === "disable") await a?.disable();
      else await a?.uninstall();
      await delay(2000);
      ev(`atlas-${act}d`, { atlas: await addon(ATLAS) });
      await IOUtils.writeUTF8(`/tmp/${act}d-${PHASE}`, "1");
    }
    await delay(1000);
  }
}

async function run() {
  await Zotero.initializationPromise;
  await Promise.race([Zotero.uiReadyPromise, delay(60000)]);
  AM = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs").AddonManager;
  out.zotero = Zotero.version;
  ev("ui-ready", { atlas: await addon(ATLAS) });
  await delay(3000);
  const v10 = Zotero.version.startsWith("10.");
  if (PHASE === "F") {
    await installFrom("/h/in/files/zotero-atlas+zoplicate.xpi");
    await closeFirstRun(40000);
    await expect("F-zoplicate", "zoplicate@chenglongma.com", {
      install: v10,
      slug: "zoplicate",
    });
    const a = await AM.getAddonByID("zoplicate@chenglongma.com");
    if (a) {
      await a.uninstall();
      ev("removed-zoplicate");
    }
    atlasWin()?.close();
    await delay(3000);
  } else if (PHASE === "R") {
    await delay(45000);
    ev("result", {
      label: "R-restart",
      plugin: await addon("zoplicate@chenglongma.com"),
      atlasWindow: !!atlasWin(),
      prefs: prefs(),
    });
    await snap("R-restart");
  } else if (PHASE === "U") {
    await installFrom("/h/in/files/previous.xpi");
    await closeFirstRun(40000);
    await delay(5000);
    atlasWin()?.close();
    ev("released", { atlas: await addon(ATLAS), prefs: prefs() });
    await installFrom("/h/in/files/zotero-atlas+zoplicate.xpi");
    await expect("U-zoplicate", "zoplicate@chenglongma.com", { install: v10, slug: "zoplicate" });
  } else if (["L", "LC", "D"].includes(PHASE)) {
    await checkpoints();
  } else if (PHASE === "O") {
    await installFrom("/h/in/files/zotero-atlas+zotero-better-authors.xpi");
    await expect("O-better-authors", "betterauthors@github.com", {
      install: true,
      slug: "zotero-better-authors",
    });
    atlasWin()?.close();
    await delay(3000);
    await installFrom("/h/in/files/zotero-atlas+zotero-if.xpi");
    await expect("O-zotero-if-C", "zoteroif@qnscholar", { install: false, slug: "zotero-if" });
  }
}
