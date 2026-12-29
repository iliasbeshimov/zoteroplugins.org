// The install path on a real Mac, in Safari (sandbox/windows/install/run.ps1 does it for Windows):
//   1. Safari, driven by safaridriver, opens a plugin's page on zoteroplugins.org, opens Install
//      and clicks "Get <plugin> via Zotero Atlas" (then Back and Get again, for a second copy).
//      Safari saves the files into ~/Downloads itself: the checks are what it named them, that
//      they're whole, and that they're the release the site lists.
//   2. Zotero, in a new profile, installs the file from Downloads as Install Plugin From File
//      does; the Windows driver (sandbox/windows/install/driver, nothing Windows in it) records
//      what Zotero Atlas does next: installs the plugin or only opens its page, as the live
//      catalogue says.
// The screen is photographed at each step into <out>/shots; summary.json has every check.
//
//   node sandbox/mac/install/run.mjs --zotero <Zotero.app/Contents/MacOS/zotero> --out <dir>
//     --safari        download with Safari first (needs `sudo safaridriver --enable`)
//     --xpi <file>    install this build instead, under the name Safari gave (a release candidate)
//     --slug <slug>   the plugin page (default zoplicate)
//     --must-pass     exit 1 when a check fails
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const flag = (name) => args.includes(`--${name}`);
const ZOTERO = opt("zotero");
const OUT = resolve(opt("out") || "out");
const XPI = opt("xpi") ? resolve(opt("xpi")) : null;
const SLUG = opt("slug") || "zoplicate";
const SITE = opt("site") || "https://zoteroplugins.org";
const HERE = dirname(fileURLToPath(import.meta.url));
const DRIVER = resolve(HERE, "../../windows/install/driver");
const SHOTS = join(OUT, "shots");
const IO = join(OUT, "io");
const DOWNLOADS = join(homedir(), "Downloads");
for (const d of [OUT, SHOTS, IO, DOWNLOADS]) mkdirSync(d, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const shot = (name) => {
  try {
    execFileSync("screencapture", ["-x", join(SHOTS, `${name}.png`)]);
  } catch (e) {
    console.log(`no picture for ${name}: ${e}`);
  }
};
const checks = [];
function check(name, ok, detail = "") {
  checks.push({ check: name, ok: Boolean(ok), detail });
  console.log(`${ok ? "pass" : "FAIL"}: ${name}${detail ? ` - ${detail}` : ""}`);
}
// Atlas's own reader of the file name (zotero-atlas/src/bootstrap.js, handoffSlugs).
const HANDOFF_NAME = /^zotero-atlas\+([a-z0-9][a-z0-9._-]{0,99}?)(?: ?\(\d+\))?\.xpi$/i;
const readsAs = (name) => {
  const m = HANDOFF_NAME.exec(name);
  if (!m) return [];
  const slug = m[1].toLowerCase();
  const bare = slug.replace(/-\d+$/, "");
  return bare !== slug ? [slug, bare] : [slug];
};

const listed = await (await fetch(`${SITE}/data/atlas-file.json`)).json();
console.log(`The site lists Zotero Atlas ${listed.version} (${listed.sha256})`);
const atlasFiles = () =>
  readdirSync(DOWNLOADS)
    .filter((n) => n.startsWith("zotero-atlas"))
    .map((n) => ({ name: n, path: join(DOWNLOADS, n), st: statSync(join(DOWNLOADS, n)) }));

// --- 1. Safari ---------------------------------------------------------------------------------
let page = null;
let saved = [];
if (flag("safari")) {
  for (const f of atlasFiles()) rmSync(f.path, { recursive: true, force: true });
  const driver = spawn("safaridriver", ["-p", "4444"], { stdio: "ignore" });
  const W = "http://127.0.0.1:4444";
  let sid = null;
  const wd = async (method, path, body) => {
    const r = await fetch(W + path, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(j).slice(0, 300)}`);
    return j.value;
  };
  const s = (p) => `/session/${sid}${p}`;
  const exec = (script) => wd("POST", s("/execute/sync"), { script, args: [] });
  const click = async (css) => {
    const v = await wd("POST", s("/element"), { using: "css selector", value: css });
    await wd("POST", s(`/element/${Object.values(v)[0]}/click`), {});
  };
  const state = () =>
    exec(`const d = document.querySelector("dialog[data-install]");
      const v = d && d.querySelector("[data-view]");
      const a = d && d.querySelector("a.go[data-atlas-get]");
      const p = d && d.querySelector("[data-pause]");
      return { open: !!(d && d.open), pause: !!p && p.getClientRects().length > 0,
        view: v ? v.dataset.view : null, handoff: v ? v.dataset.handoff : null,
        get: a ? a.getAttribute("href") : null };`);
  const openDialog = async () => {
    for (let i = 0; i < 120; i++) {
      if (
        await exec(
          `return document.readyState === "complete" && !!document.querySelector("[data-open-install]")`,
        )
      )
        break;
      await sleep(500);
    }
    await sleep(1500);
    await click("[data-open-install]");
    await sleep(800);
    const st = await state();
    if (st.pause) {
      // A B or C plugin's dialog stops on its grade first; go on, as someone who decides to.
      await exec(`const b = [...document.querySelectorAll("dialog[data-install] [data-reveal]")]
        .find((e) => e.getClientRects().length > 0); if (b) b.setAttribute("data-check-reveal", ""); return !!b;`);
      await click("[data-check-reveal]");
      await sleep(600);
    }
    return st;
  };
  page = { browser: "safari" };
  try {
    for (let i = 0; i < 40; i++) {
      try {
        await wd("GET", "/status");
        break;
      } catch {
        await sleep(500);
      }
    }
    const sess = await wd("POST", "/session", {
      capabilities: { alwaysMatch: { browserName: "safari" } },
    });
    sid = sess.sessionId;
    page.version = sess.capabilities?.browserVersion;
    page.macos = sess.capabilities?.["safari:platformVersion"];
    await wd("POST", s("/window/rect"), { x: 0, y: 0, width: 1280, height: 900 });
    await wd("POST", s("/url"), { url: `${SITE}/p/${SLUG}` });
    page.paused = await openDialog();
    page.opened = await state();
    shot("safari-1-dialog");
    const GET = "dialog[data-install] a.go[data-atlas-get]";
    await click(GET);
    await sleep(8000);
    page.afterGet = await state();
    shot("safari-2-after-get");
    await click("dialog[data-install] [data-back]");
    await sleep(3000);
    await click(GET);
    await sleep(8000);
    page.afterSecondGet = await state();
    if (atlasFiles().length < 2) {
      // Safari kept one copy: the page again, then Get, as someone coming back to it does.
      page.again = true;
      await wd("POST", s("/refresh"), {});
      await openDialog();
      await click(GET);
      await sleep(8000);
    }
    shot("safari-3-after-second-get");
  } catch (e) {
    page.error = String(e?.stack || e);
    shot("safari-error");
  } finally {
    if (sid) await wd("DELETE", `/session/${sid}`).catch(() => {});
    driver.kill();
  }
  // Safari writes "<name>.download" while it downloads.
  let files = [];
  for (let i = 0; i < 45; i++) {
    files = atlasFiles();
    if (files.length && !files.some((f) => f.name.endsWith(".download"))) break;
    await sleep(2000);
  }
  const partial = files.filter((f) => f.name.endsWith(".download"));
  const whole = files
    .filter((f) => !f.name.endsWith(".download"))
    .sort((a, b) => a.st.mtimeMs - b.st.mtimeMs);
  const keep = join(OUT, "downloads-safari");
  mkdirSync(keep, { recursive: true });
  saved = whole.map((f) => {
    copyFileSync(f.path, join(keep, f.name));
    return { name: f.name, bytes: f.st.size, sha256: sha(f.path) };
  });
  const names = saved.map((f) => f.name);
  check(
    `safari: the dialog leads with Zotero Atlas and its Get link is /get/zotero-atlas/${SLUG}`,
    page.opened?.open && page.opened?.get === `/get/zotero-atlas/${SLUG}`,
    `${JSON.stringify(page.opened)} ${page.error || ""}`,
  );
  check(
    "safari: after Get the dialog shows the Atlas steps",
    page.afterGet?.view === "atlas",
    `view = ${page.afterGet?.view}`,
  );
  check(
    "safari: nothing left half-downloaded",
    partial.length === 0,
    partial.map((f) => f.name).join(", "),
  );
  check(
    `safari: the first copy is named zotero-atlas+${SLUG}.xpi`,
    names[0] === `zotero-atlas+${SLUG}.xpi`,
    names.join(" | "),
  );
  // A release can land while this runs: what the site lists after the download counts too.
  const now = await (await fetch(`${SITE}/data/atlas-file.json`)).json();
  const was =
    now.version !== listed.version
      ? ` (the site moved from ${listed.version} to ${now.version} meanwhile)`
      : "";
  check(
    `safari: every copy is the Zotero Atlas release the site lists${was}`,
    saved.length > 0 && saved.every((f) => f.sha256 === listed.sha256 || f.sha256 === now.sha256),
    saved.map((f) => `${f.name} ${f.bytes} B ${f.sha256.slice(0, 12)}`).join(" | "),
  );

  if (saved.length > 1) {
    check(
      `safari: the second copy (${names[1]}) still names ${SLUG} for Atlas`,
      readsAs(names[1]).includes(SLUG),
      `reads as ${readsAs(names[1]).join(" or ") || "nothing"}`,
    );
  } else {
    console.log("note: Safari saved one copy only; a second Get saved nothing (not a failure)");
  }
  console.log(`Safari ${page.version} on macOS ${page.macos}`);
}

// --- 2. Zotero installs the file from Downloads ------------------------------------------------
// The renamed copy if Safari made one (the harder name), else the first.
const name = saved.length ? saved[saved.length > 1 ? 1 : 0].name : `zotero-atlas+${SLUG}.xpi`;
const file = join(DOWNLOADS, name);
for (const f of atlasFiles()) rmSync(f.path, { recursive: true, force: true });
if (XPI) {
  copyFileSync(XPI, file);
  console.log(`Installing this build as ${name}`);
} else if (saved.length) {
  copyFileSync(join(OUT, "downloads-safari", name), file);
  console.log(`Installing what Safari saved: ${name}`);
} else {
  check("a downloaded Atlas file to install", false, "Safari saved none");
}

let z = null;
let onScreen = null; // macOS's own list of Zotero's windows, front to back, while the notice is up
if (existsSync(file)) {
  const lister = join(OUT, "zotero-windows");
  try {
    execFileSync("swiftc", ["-O", join(HERE, "windows.swift"), "-o", lister], { stdio: "pipe" });
  } catch (e) {
    console.log(`couldn't build the window lister: ${e}`);
  }
  const P = join(OUT, "profile");
  const D = join(OUT, "data");
  for (const d of [P, D, join(P, "extensions")]) mkdirSync(d, { recursive: true });
  writeFileSync(
    join(P, "user.js"),
    `${[
      ["extensions.zotero.dataDir", D],
      ["extensions.zotero.useDataDir", true],
      ["extensions.zotero.firstRun2", false],
      ["extensions.zotero.firstRunGuidance", false],
      ["extensions.zotero.automaticScraperUpdates", false],
      ["extensions.zotero.sync.autoSync", false],
      ["extensions.zotero.httpServer.enabled", false],
      ["extensions.zotero.reportTranslationFailure", false],
      ["extensions.zotero.debug.store", true],
      ["extensions.autoDisableScopes", 0],
      ["extensions.enabledScopes", 15],
      ["extensions.update.enabled", false],
      ["app.update.enabled", false],
      ["app.update.auto", false],
      ["app.update.disabledForTesting", true],
      ["toolkit.telemetry.enabled", false],
      ["datareporting.policy.dataSubmissionEnabled", false],
      ["network.dns.localDomains", "zoteroatlas.com"],
      ["extensions.atlas-win-install.io", IO],
      ["extensions.atlas-win-install.file", file],
      ["extensions.atlas-win-install.slug", SLUG],
    ]
      .map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`)
      .join("\n")}\n`,
  );
  writeFileSync(
    join(P, "extensions", "atlas-win-install-driver@zoteroplugins.invalid"),
    `${DRIVER}/`,
  );

  const zotero = spawn(ZOTERO, ["-profile", P, "-no-remote"], { stdio: "ignore" });
  console.log(`Zotero started (pid ${zotero.pid})`);
  const handled = new Set();
  const finished = join(IO, "finished.json");
  const app = resolve(dirname(ZOTERO), "../..");
  // Room for the driver's three minutes of retries on the catalogue.
  const deadline = Date.now() + 12 * 60000;
  while (Date.now() < deadline && !existsSync(finished)) {
    for (const f of readdirSync(IO).filter((n) => /^ready-.+\.json$/.test(n))) {
      if (handled.has(f)) continue;
      let r;
      try {
        r = JSON.parse(readFileSync(join(IO, f), "utf8"));
      } catch {
        continue;
      }
      handled.add(f);
      // Zotero started from a script isn't the app in front; a person clicks it first.
      if (r.step === "zotero") {
        try {
          execFileSync("open", ["-a", app]);
        } catch (e) {
          console.log(`couldn't bring Zotero forward: ${e}`);
        }
        await sleep(1500);
      }
      if (r.step === "notice") {
        try {
          onScreen = JSON.parse(execFileSync(lister, ["Zotero"], { encoding: "utf8" }));
        } catch (e) {
          onScreen = { error: String(e) };
        }
      }
      shot(`zotero-${String(handled.size).padStart(2, "0")}-${r.step}`);
      writeFileSync(join(IO, `acted-${r.step}`), "");
    }
    await sleep(250);
  }
  await sleep(2000);
  zotero.kill();
  try {
    execFileSync("pkill", ["-f", P]);
  } catch {
    // gone already
  }

  z = existsSync(finished) ? JSON.parse(readFileSync(finished, "utf8")) : null;
  if (!z) {
    check("Zotero: the run finished", false, "the driver never wrote finished.json");
  } else {
    for (const e of z.errors || []) check("Zotero: driver error", false, e);
    const x = z.expect || {};
    console.log(
      `Zotero ${z.zotero} on macOS ${z.os}; Atlas should: ${x.install ? `install ${x.name} ${x.version} (${x.grade}, ${x.file})` : `open the page of ${x.name} (${x.grade}; no install)`}`,
    );
    check(
      `Zotero: Atlas installed from Downloads/${name}`,
      z.atlas?.active,
      JSON.stringify(z.atlas),
    );
    check(
      "Zotero: Atlas knows the file it came from",
      String(z.atlas?.source || "").includes(`zotero-atlas+${SLUG}`),
      `sourceURI = ${z.atlas?.source}`,
    );
    check("Zotero: Atlas's first-run screen showed first", z.firstRun);
    if (x.install) {
      check(
        `Zotero: Atlas installed ${x.name} by itself`,
        z.plugin?.active && z.plugin?.version === x.version,
        JSON.stringify(z.plugin),
      );
      const notes = (z.opened || []).filter((o) => o.url?.includes("progressWindow") && o.text);
      check(
        `Zotero: a notice says ${x.name} is installed`,
        notes.some((o) => o.text?.includes(`${x.name} is installed`)),
        notes.map((o) => `${o.text} (on ${o.opener?.split("/").pop() || "no window"})`).join(" | "),
      );
      // A build of this commit shows the notice with the plugin's page, on the Atlas window.
      if (XPI)
        check(
          "Zotero: the notice is on the Atlas window (photographed while up)",
          Boolean(z.notice?.opener?.url?.includes("atlas.xhtml")),
          `on ${z.notice?.opener?.url}`,
        );
    } else {
      check(
        `Zotero: Atlas installed nothing (${x.grade} or no file for this Zotero)`,
        !z.plugin,
        JSON.stringify(z.plugin),
      );
    }
    if (z.notice) {
      const n = z.notice.at;
      const o = z.notice.opener;
      const leaf = o.url.split("/").pop();
      const corner =
        n.x >= o.x &&
        n.y >= o.y &&
        n.x + n.w <= o.x + o.w &&
        n.y + n.h <= o.y + o.h &&
        n.x + n.w >= o.x + o.w - 120 &&
        n.y + n.h >= o.y + o.h - 160;
      check(
        `Zotero: the notice sits at the bottom-right of ${leaf}`,
        corner,
        `notice ${JSON.stringify(n)}; window ${JSON.stringify(o)}`,
      );
      const near = (a, b) =>
        Math.abs(a.x - b.x) <= 8 &&
        Math.abs(a.y - b.y) <= 8 &&
        Math.abs(a.w - b.w) <= 8 &&
        Math.abs(a.h - b.h) <= 8;
      const list = Array.isArray(onScreen) ? onScreen : [];
      const iN = list.findIndex((w) => near(w, n));
      const iO = list.findIndex((w) => near(w, o));
      check(
        `Zotero: macOS shows the notice over ${leaf}`,
        iN >= 0 && iO >= 0 && iN < iO,
        `on screen, front to back: ${JSON.stringify(onScreen)}`,
      );
    }
    check(
      `Zotero: Atlas opened on ${x.name}`,
      z.view?.slug === SLUG,
      `view = ${JSON.stringify(z.view)}`,
    );
    check(
      `Zotero: the Atlas window is in front${z.noticeGone ? ", after the notice closed" : ""}`,
      z.atlasInFront && z.noticeGone,
      `in front: ${z.front}; notice gone: ${z.noticeGone}`,
    );
    check(
      "Zotero: Atlas remembers it handled this file (once per file)",
      z.handoffPref && z.handoffPref === z.atlas?.source,
      `handoff = ${z.handoffPref}`,
    );
  }
}

// --- summary -----------------------------------------------------------------------------------
writeFileSync(
  join(OUT, "summary.json"),
  JSON.stringify(
    {
      site: SITE,
      slug: SLUG,
      listed,
      xpi: XPI ? basename(XPI) : "as downloaded",
      checks,
      saved,
      page,
      zotero: z,
    },
    null,
    2,
  ),
);
const md = [
  `### Install path on macOS: ${SITE}/p/${SLUG}, Zotero Atlas ${XPI ? `build ${basename(XPI)}` : `${listed.version} as downloaded`}`,
  "",
  "| Check | Result | Detail |",
  "|---|---|---|",
  ...checks.map(
    (c) =>
      `| ${c.check} | ${c.ok ? "pass" : "**FAIL**"} | ${String(c.detail).replace(/\|/g, "/").replace(/\n/g, " ")} |`,
  ),
];
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md.join("\n")}\n`);
const failed = checks.filter((c) => !c.ok).length;
console.log(`${failed} of ${checks.length} checks failed`);
process.exit(flag("must-pass") && failed ? 1 : 0);
