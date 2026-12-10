// One browser's part of the install-path check (run.ps1): drives an installed Edge or Chrome over
// its debugging port with real mouse clicks, without taking over its downloads, so the browser
// names and saves the files itself, as for anyone. Opens a plugin's page on zoteroplugins.org,
// opens the install dialog, clicks "Get <plugin> via Zotero Atlas", goes Back and clicks it again
// (a second copy, which browsers rename), and photographs the page at each step.
//
//   node browser.mjs <port> <page url> <folder for pictures> <name>
//
// Prints one line of JSON: what the dialog showed.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const [port, url, shots, name] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pageSocket() {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      // not listening yet
    }
    await sleep(500);
  }
  throw new Error(`no page on port ${port}`);
}

const ws = new WebSocket(await pageSocket());
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let next = 0;
const waiting = new Map();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && waiting.has(d.id)) {
    waiting.get(d.id)(d);
    waiting.delete(d.id);
  }
};
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++next;
    waiting.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
async function js(expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.error || r.result?.exceptionDetails)
    throw new Error(JSON.stringify(r.error || r.result.exceptionDetails));
  return r.result?.result?.value;
}
async function shot(step) {
  const r = await send("Page.captureScreenshot", { format: "png" });
  if (r.result?.data)
    writeFileSync(join(shots, `${name}-${step}.png`), Buffer.from(r.result.data, "base64"));
}
async function waitFor(expression, ms) {
  for (let t = 0; t < ms; t += 250) {
    if (await js(expression).catch(() => false)) return true;
    await sleep(250);
  }
  return false;
}
// A real click (mouse down and up where the element is), so the browser treats each download as
// one a person started: a page that starts downloads by itself gets asked about, or blocked.
async function click(selector) {
  const at = await js(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getClientRects().length);
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    const b = el.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  })()`);
  if (!at) throw new Error(`nothing to click: ${selector}`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
    await send("Input.dispatchMouseEvent", {
      type,
      x: at.x,
      y: at.y,
      button: "left",
      clickCount: 1,
    });
}
const state = () =>
  js(`(() => {
    const d = document.querySelector("dialog[data-install]");
    const v = d?.querySelector("[data-view]");
    const a = d?.querySelector("a.go[data-atlas-get]");
    return { open: !!d?.open, view: v?.dataset.view ?? null, handoff: v?.dataset.handoff ?? null,
      link: v?.dataset.link ?? null, get: a?.getAttribute("href") ?? null,
      label: a?.textContent.trim().replace(/\\s+/g, " ") ?? null };
  })()`);

const GET = "dialog[data-install] a.go[data-atlas-get]";
const out = { browser: name, url };
try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url });
  if (!(await waitFor(`!!document.querySelector("[data-open-install]")`, 60000)))
    throw new Error("the page has no Install button");
  out.userAgent = await js("navigator.userAgent");
  await click("[data-open-install]");
  await waitFor(`!!document.querySelector("dialog[data-install]")?.open`, 5000);
  await sleep(600);
  out.opened = await state();
  await shot("1-dialog");
  await click(GET);
  await sleep(4000);
  out.afterGet = await state();
  await shot("2-after-get");
  await click("dialog[data-install] [data-back]");
  await sleep(800);
  await click(GET);
  await sleep(4000);
  out.afterSecondGet = await state();
  await shot("3-after-second-get");
} catch (e) {
  out.error = String(e?.stack || e);
}
console.log(JSON.stringify(out));
ws.close();
process.exit(0);
