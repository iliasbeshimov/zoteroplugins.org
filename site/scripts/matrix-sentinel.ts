/**
 * Privacy sentinel for the literature review matrix page. Run by hand, not from the test suite:
 *
 *   node scripts/matrix-sentinel.ts http://127.0.0.1:4871
 *
 * It starts headless Chrome with analytics actually loading (navigator.webdriver false, consent
 * stored as granted), types a unique marker into every place the tool takes text (a pasted
 * reference, a notes cell, a column heading, an abstract, "Paste a DOI", a re-opened CSV), runs a
 * lookup and every export, and records the URL, the POST body and every header of every request.
 * It fails if a marker shows up in a request to anything but the three lookup services, if one
 * shows up in a lookup request where it should not, or if one shows up in the data layer. A positive
 * control (a hit to a Google host that names matrix_lookup or matrix_export) shows analytics was on.
 *
 * This sends real hits to the live analytics property of the site's tag, so run it once per change.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DRY = process.env.SENTINEL_DRY === "1"; // consent denied: checks the driving without sending hits
const BASE = process.argv[2] ?? "http://127.0.0.1:4871";
// Where Chrome is: CHROME in the environment, else the usual places on macOS and Linux.
const CHROME =
  [
    process.env.CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].find((p) => p && existsSync(p)) ?? "";
const PORT = 9400 + Math.floor(Math.random() * 400);
const LOOKUP_HOSTS = ["api.crossref.org", "api.datacite.org", "api.openalex.org"];
const GOOGLE =
  /(^|\.)(google-analytics|analytics\.google|googletagmanager|doubleclick)\.(com|net)$|(^|\.)google\.com$/;

const rand = () =>
  Math.random()
    .toString(36)
    .replace(/[^a-z0-9]/g, "")
    .slice(2, 8);
// Letters and digits only, and unlikely to match anything real.
const M = {
  paste: `zqmx${rand()}paste`,
  notes: `zqmx${rand()}notes`,
  heading: `zqmx${rand()}heading`,
  abstract: `zqmx${rand()}abstract`,
  doi: `zqmx${rand()}doi`,
  csv: `zqmx${rand()}csv`,
  // Text a click lands on that was made from input: a details field, a column's remove button.
  edit: `zqmx${rand()}edit`,
  column: `zqmx${rand()}column`,
};
// These two are looked up by design: the reference text and the DOI go to the lookup services.
const LOOKED_UP: (keyof typeof M)[] = ["paste", "doi"];

type Reply = {
  postData?: string;
  root?: { nodeId: number };
  nodeId?: number;
  exceptionDetails?: unknown;
  result?: { value?: unknown };
};
type Req = {
  url: string;
  host: string;
  method: string;
  post: string;
  headers: Record<string, string>;
};
const reqs: Req[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let chrome: ChildProcess | undefined;
const fail: string[] = [];

async function main() {
  const profile = mkdtempSync(join(tmpdir(), "mx-sentinel-"));
  chrome = spawn(
    CHROME,
    [
      "--headless=new",
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-blink-features=AutomationControlled",
      "--window-size=1280,1000",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  console.log(`chrome pid ${chrome.pid}`);

  let ws: WebSocket | undefined;
  for (let i = 0; i < 50 && !ws; i++) {
    await sleep(200);
    try {
      const tabs = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()) as {
        type: string;
        webSocketDebuggerUrl: string;
      }[];
      const page = tabs.find((t) => t.type === "page");
      if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
    } catch {
      // Chrome is still starting.
    }
  }
  if (!ws) throw new Error("could not reach Chrome");
  const sock = ws;
  await new Promise((r) => sock.addEventListener("open", r, { once: true }));

  let id = 0;
  const pending = new Map<number, (v: Reply) => void>();
  const post = new Map<string, Req>();
  const byId = new Map<string, Req>();
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<
      Record<string, unknown> & {
        postData?: string;
        root?: { nodeId: number };
        nodeId?: number;
        result?: { value?: unknown; exceptionDetails?: unknown };
      }
    >((resolve) => {
      const n = ++id;
      pending.set(n, resolve);
      sock.send(JSON.stringify({ id: n, method, params, sessionId }));
    });

  sock.addEventListener("message", (m) => {
    const msg = JSON.parse(String(m.data));
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)?.(msg.result ?? msg.error);
      pending.delete(msg.id);
      return;
    }
    if (msg.method === "Target.attachedToTarget") {
      const s = msg.params.sessionId;
      send("Network.enable", {}, s);
      send(
        "Target.setAutoAttach",
        { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
        s,
      );
      send("Runtime.runIfWaitingForDebugger", {}, s);
    }
    if (msg.method === "Network.requestWillBeSent") {
      const r = msg.params.request;
      let host = "";
      try {
        host = new URL(r.url).host;
      } catch {
        // not a URL we can read
      }
      const q: Req = {
        url: r.url,
        host,
        method: r.method,
        post: r.postData ?? "",
        headers: r.headers ?? {},
      };
      reqs.push(q);
      byId.set(msg.params.requestId, q);
      if (r.hasPostData && !r.postData) post.set(msg.params.requestId, q);
      if (post.has(msg.params.requestId)) {
        send("Network.getRequestPostData", { requestId: msg.params.requestId }, msg.sessionId).then(
          (d) => {
            if (d?.postData) q.post = d.postData;
          },
        );
      }
    }
    if (msg.method === "Network.requestWillBeSentExtraInfo") {
      // The headers Chrome really sent, such as Referer and Cookie, can differ from the first set.
      const q = byId.get(msg.params.requestId);
      if (q) Object.assign(q.headers, msg.params.headers);
    }
  });

  const ev = async (expression: string) => {
    const r = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r?.exceptionDetails)
      throw new Error(`page error: ${JSON.stringify(r.exceptionDetails).slice(0, 400)}`);
    return r?.result?.value;
  };
  const waitFor = async (expr: string, what: string, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await ev(expr)) return;
      await sleep(250);
    }
    throw new Error(`timed out waiting for ${what}`);
  };

  await send("Network.enable");
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });
  await send("Browser.setDownloadBehavior", { behavior: "deny" }).catch(() => {});
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.setItem("zp-analytics", "${DRY ? "denied" : "granted"}"); } catch (e) {}`,
  });

  await send("Page.navigate", { url: `${BASE}/literature-review-matrix` });
  await waitFor(
    `!!document.getElementById("mx-body") && document.querySelector("#mx-body table, #mx-body .mx-cards")`,
    "the example table",
  );

  const wd = await ev("navigator.webdriver");
  console.log(`navigator.webdriver = ${wd}`);
  if (wd) fail.push("navigator.webdriver is true: analytics would not load");
  if (!DRY)
    await waitFor(
      `!!window.dataLayer && window.dataLayer.length > 2`,
      "the data layer",
      15000,
    ).catch(() => fail.push("data layer never filled"));

  const click = (sel: string) =>
    ev(
      `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error("no element"); e.click(); return true; })()`,
    );
  const typeIn = (sel: string, text: string) =>
    ev(
      `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error("no element"); e.focus(); e.value = ${JSON.stringify(text)}; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`,
    );
  const idle = `!document.querySelector("#mx-progress:not([hidden])") && !document.querySelector(".mx-state-pending")`;

  // 1. A pasted reference (marker in the reference text), plus a real DOI so a lookup finds something.
  await click("#mx-clear-example");
  await typeIn(
    "#mx-paste",
    `Zzqq, A. (2020). A study of ${M.paste} things in practice. Journal of Things, 4(2), 10-20.\n10.1191/1478088706qp063oa`,
  );
  await click("#mx-fill");
  await sleep(500);
  await waitFor(
    `${idle} && document.querySelectorAll("#mx-body tbody tr[data-row], #mx-body .mx-card").length >= 2`,
    "the lookup",
    120000,
  );
  console.log("lookup done");

  // 2. A notes cell.
  await typeIn("#mx-body textarea.mx-note", `my notes ${M.notes}`);
  // 3. A custom column heading.
  await typeIn("#mx-body input.mx-colname", M.heading);
  // 4. A pasted abstract in a new row.
  await click("#mx-add-row");
  await sleep(300);
  await ev(
    `(() => { const rows = [...document.querySelectorAll("#mx-body tbody tr[data-row]")]; const r = rows[rows.length - 1]; const b = [...r.querySelectorAll("button")].find((x) => x.textContent === "Abstract"); b.click(); return true; })()`,
  );
  await sleep(300);
  await ev(
    `(() => { const rows = [...document.querySelectorAll("#mx-body tbody tr")]; const t = rows.map((r) => r.querySelector("textarea.mx-abs-edit")).filter(Boolean).pop(); t.focus(); t.value = ${JSON.stringify(`an abstract ${M.abstract}`)}; t.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`,
  );
  // 5. "Paste a DOI" on a row.
  await ev(
    `(() => { const b = [...document.querySelectorAll("#mx-body button")].find((x) => x.textContent === "Paste a DOI"); b.click(); return true; })()`,
  );
  await sleep(300);
  await typeIn(`.mx-panel input`, `10.9999/${M.doi}`);
  await ev(
    `(() => { const b = [...document.querySelectorAll(".mx-panel button")].find((x) => x.textContent === "Look it up"); b.click(); return true; })()`,
  );
  await sleep(500);
  await waitFor(idle, "the DOI lookup", 60000);
  await sleep(2500);

  // 5b. Clicks on elements made from input: the pasted reference shown in its row, a candidate's
  // "This is it", Copy, the Edit details fields, and a column's remove button named after its heading.
  await ev(
    `(() => { const e = [...document.querySelectorAll("#mx-body .mx-cite")].find((x) => x.textContent.includes(${JSON.stringify(M.paste)})); if (e) e.click(); return !!e; })()`,
  );
  await ev(
    `(() => { const b = [...document.querySelectorAll("#mx-body button")].find((x) => x.textContent === "Copy"); if (b) b.click(); return true; })()`,
  );
  await ev(
    `(() => { const b = [...document.querySelectorAll("#mx-body button")].find((x) => x.textContent === "More"); b.click(); [...document.querySelectorAll("#mx-body button")].find((x) => x.textContent === "Edit details").click(); return true; })()`,
  );
  await sleep(300);
  await typeIn(".mx-panel .mx-field:nth-child(3) textarea", `title ${M.edit}`);
  await click(".mx-panel .mx-field:nth-child(3) textarea");
  await ev(
    `(() => { [...document.querySelectorAll(".mx-panel button")].find((x) => x.textContent === "Done").click(); return true; })()`,
  );
  await sleep(300);
  await ev(
    `(() => { const b = document.querySelector(".mx-cand button"); if (b) b.click(); return true; })()`,
  );
  await sleep(500);
  await ev(
    `(() => { const add = [...document.querySelectorAll("#mx-body th button")].find((x) => x.textContent === "Add a column"); add.click(); return true; })()`,
  );
  await sleep(200);
  await ev(
    `(() => { const i = [...document.querySelectorAll("#mx-body input.mx-colname")].pop(); i.value = ${JSON.stringify(M.column)}; i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`,
  );
  // A second added column re-draws the headers, so the first one's remove button carries the new name.
  await ev(
    `(() => { [...document.querySelectorAll("#mx-body th button")].find((x) => x.textContent === "Add a column").click(); return true; })()`,
  );
  await sleep(200);
  await click(`#mx-body button.mx-x[aria-label*="${M.column}"]`);

  // 6. Every export, with the extra columns box ticked for the RIS file.
  for (const f of ["xlsx", "csv", "copy", "dois"]) {
    await click(`button[data-export="${f}"]`);
    await sleep(900);
  }
  await ev(
    `(() => { const c = document.getElementById("mx-extra"); if (!c.checked) c.click(); return true; })()`,
  );
  await click(`button[data-export="ris"]`);
  await sleep(900);

  // Each marker must really be in the page, or "not sent" proves nothing.
  for (const name of ["notes", "heading", "abstract"] as const) {
    const there = await ev(
      `[...document.querySelectorAll("textarea, input")].some((e) => e.value.includes(${JSON.stringify(M[name])}))`,
    );
    console.log(`marker ${name} present in the page: ${there}`);
    if (!there) fail.push(`marker "${name}" was never in a field, so that step tested nothing`);
  }

  // 7. A re-opened CSV with a marker in a notes column.
  const csv = join(profile, "reopen.csv");
  writeFileSync(
    csv,
    `﻿"Citation","Authors","Title","Source","Year","DOI","Abstract","Purpose"\r\n"Reopened, 2021","Reopened, A","A paper","A journal","2021","","","note ${M.csv}"\r\n`,
  );
  const doc = await send("DOM.getDocument", {});
  const node = await send("DOM.querySelector", { nodeId: doc.root?.nodeId, selector: "#mx-file" });
  await send("DOM.setFileInputFiles", { files: [csv], nodeId: node.nodeId });
  await sleep(1500);
  const seen = await ev(
    `document.body.innerText.includes(${JSON.stringify(M.csv)}) || [...document.querySelectorAll("textarea")].some((t) => t.value.includes(${JSON.stringify(M.csv)}))`,
  );
  console.log(`re-opened CSV shown in the table: ${seen}`);
  if (!seen)
    fail.push("the re-opened CSV marker never reached the table, so that step tested nothing");

  // The data layer, walked by hand: it holds Arguments objects as well as plain objects.
  const dl = await ev(
    `(() => { const out = []; for (let i = 0; i < (window.dataLayer || []).length; i++) { const e = window.dataLayer[i]; let s; try { s = Object.prototype.toString.call(e) === "[object Arguments]" ? JSON.stringify(Array.prototype.slice.call(e)) : JSON.stringify(e); } catch (x) { s = String(e); } out.push(s); } return out; })()`,
  );
  const dataLayer = (dl as string[]).join("\n");

  // Let Google's tag flush its batch: hide the page, then leave it, then wait.
  await ev(
    `window.dispatchEvent(new Event("pagehide")); document.dispatchEvent(new Event("visibilitychange"));`,
  );
  await sleep(3000);
  await send("Page.navigate", { url: "about:blank" });
  await sleep(6000);

  // Checks.
  const text = (q: Req) =>
    `${q.url}\n${q.post}\n${Object.entries(q.headers)
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n")}`;
  const report: Record<string, unknown> = { marker: M };
  const byHost: Record<string, number> = {};
  for (const q of reqs) byHost[q.host || "(none)"] = (byHost[q.host || "(none)"] ?? 0) + 1;
  report.requestsByHost = byHost;
  report.requests = reqs.length;

  for (const [name, m] of Object.entries(M) as [keyof typeof M, string][]) {
    const hits = reqs.filter((q) => text(q).toLowerCase().includes(m.toLowerCase()));
    const hostsHit = [...new Set(hits.map((q) => q.host))];
    const allowed = LOOKED_UP.includes(name) ? LOOKUP_HOSTS : [];
    const bad = hostsHit.filter((h) => !allowed.includes(h));
    report[`marker_${name}`] = {
      requests: hits.length,
      hosts: hostsHit,
      allowedHosts: allowed,
    };
    if (bad.length) fail.push(`marker "${name}" appeared in requests to ${bad.join(", ")}`);
    if (dataLayer.toLowerCase().includes(m.toLowerCase()))
      fail.push(`marker "${name}" appeared in the data layer`);
    // Where the marker is looked up on purpose it must have reached a lookup service, or the test proved nothing.
    if (LOOKED_UP.includes(name) && hits.length === 0)
      fail.push(`marker "${name}" never reached a lookup service, so it tested nothing`);
  }

  const google = reqs.filter((q) => GOOGLE.test(q.host));
  const control = google.filter(
    (q) => /matrix_(lookup|export)/.test(text(q)) && /collect/.test(q.url),
  );
  report.googleRequests = google.length;
  report.positiveControl = control.map((q) => ({
    host: q.host,
    method: q.method,
    bytes: q.url.length + q.post.length,
    names: [...new Set(text(q).match(/matrix_(lookup|export)/g))],
  }));
  if (control.length === 0 && !DRY)
    fail.push(
      "positive control failed: no collect hit to a Google host named matrix_lookup or matrix_export",
    );

  const sentToGoogle = control.map((q) =>
    decodeURIComponent(`${q.url} ${q.post}`).replace(/\s+/g, " ").slice(0, 1200),
  );
  report.collectSample = sentToGoogle.slice(0, 3);
  const referers = new Set(
    reqs
      .filter((q) => q.host && !q.url.startsWith(BASE))
      .map((q) => `${q.host} <- ${q.headers.Referer || q.headers.referer || "(none)"}`),
  );
  report.referers = [...referers].sort();
  // No Referer on a lookup; only the page's origin, never its path, on a Google host.
  for (const q of reqs) {
    const ref = q.headers.Referer || q.headers.referer || "";
    if (LOOKUP_HOSTS.includes(q.host) && ref)
      fail.push(`a request to ${q.host} carried a Referer: ${ref}`);
    if (GOOGLE.test(q.host) && ref && !/^https?:\/\/[^/]+\/?$/.test(ref))
      fail.push(`a request to ${q.host} carried a Referer with a path: ${ref}`);
  }
  report.dataLayerEntries = (dl as string[]).length;
  report.dataLayerMatrixEvents = (dl as string[]).filter((s: string) =>
    /matrix_(lookup|export)/.test(s),
  );

  console.log(JSON.stringify(report, null, 2));
}

main()
  .catch((e) => fail.push(String(e)))
  .finally(async () => {
    chrome?.kill("SIGKILL");
    await sleep(300);
    if (fail.length) {
      console.error(`\nSENTINEL FAILED:\n- ${fail.join("\n- ")}`);
      process.exit(1);
    }
    console.log("\nSENTINEL PASSED");
    process.exit(0);
  });
