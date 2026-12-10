// One browser's part of the install-path check (run.ps1): drives an installed Edge or Chrome over
// its debugging port with real mouse clicks, without taking over its downloads, so the browser
// names and saves the files itself, as for anyone. Opens a plugin's page on zoteroplugins.org,
// opens the install dialog, clicks "Get <plugin> via Zotero Atlas", goes Back and clicks it again
// (a second copy, which browsers rename), and photographs the page at each step.
// With "link <address>" instead (link.ps1): on the same page, opens the install dialog and clicks
// its own "Open <plugin> in Atlas" when the site shows it, so the browser hands the link to
// Windows; while the site keeps that link back, a link to the address put on the page instead.
//
//   node browser.mjs <port> <page url> <folder for pictures> <name> [link <address>]
//
// Prints one line of JSON: what the dialog showed.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const [port, url, shots, name, mode, href] = process.argv.slice(2);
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
  // Where the element is once the page has stopped moving, and only if it's what's under the
  // pointer there (a late font or picture can shift it onto a neighbouring link).
  let at = null;
  for (let i = 0; i < 20 && !at?.hit; i++) {
    at = await js(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getClientRects().length);
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const b = el.getBoundingClientRect();
      const x = b.x + b.width / 2;
      const y = b.y + b.height / 2;
      const top = document.elementFromPoint(x, y);
      return { x, y, hit: !!top && (top === el || el.contains(top)) };
    })()`);
    if (!at) throw new Error(`nothing to click: ${selector}`);
    if (!at.hit) await sleep(500);
  }
  if (!at.hit) throw new Error(`something else is over ${selector}`);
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
    const pause = d?.querySelector("[data-pause]");
    return { open: !!d?.open, pause: !!pause && !pause.hidden && pause.getClientRects().length > 0,
      view: v?.dataset.view ?? null, handoff: v?.dataset.handoff ?? null,
      link: v?.dataset.link ?? null, get: a?.getAttribute("href") ?? null,
      label: a?.textContent.trim().replace(/\\s+/g, " ") ?? null };
  })()`);

const GET = "dialog[data-install] a.go[data-atlas-get]";
const out = { browser: name, url };

/**
 * Install, Get, Back, Get again: two downloads the browser names itself. A B or C plugin's dialog
 * stops on its grade first; this goes on as a person who decides to install does.
 */
async function getTwice() {
  await click("[data-open-install]");
  await waitFor(`!!document.querySelector("dialog[data-install]")?.open`, 5000);
  await sleep(600);
  out.opened = await state();
  if (out.opened.pause) {
    out.paused = out.opened;
    await shot("0-dialog-grade");
    await js(`(() => {
      const b = [...document.querySelectorAll("dialog[data-install] [data-reveal]")]
        .find((e) => e.getClientRects().length > 0);
      b?.setAttribute("data-check-reveal", "");
      return !!b;
    })()`);
    await click("[data-check-reveal]");
    await sleep(600);
    out.revealed = out.opened = await state();
  }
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
}

/**
 * "Open <plugin> in Atlas" clicked as a visitor clicks it: the dialog's own link when the site shows
 * it (it must point at the address), else a link to the address put on the page.
 */
async function openLink() {
  await click("[data-open-install]");
  await waitFor(`!!document.querySelector("dialog[data-install]")?.open`, 5000);
  await sleep(600);
  out.opened = await state();
  const own = await js(`(() => {
    const a = [...document.querySelectorAll("dialog[data-install] [data-atlas-open]")]
      .find((e) => e.getClientRects().length > 0);
    if (!a) return null;
    a.setAttribute("data-check-open", "");
    return a.getAttribute("href");
  })()`);
  if (own !== null) {
    out.via = "dialog";
    out.ownHref = own;
    if (own !== href) throw new Error(`the dialog's link goes to ${own}, not ${href}`);
    await shot("link-1-dialog");
    await click("[data-check-open]");
  } else {
    out.via = "page";
    await js(`(() => {
      document.querySelector("dialog[data-install]")?.close();
      const a = document.createElement("a");
      a.href = ${JSON.stringify(href)};
      a.id = "atlas-link-check";
      a.textContent = "Open in Zotero Atlas (check)";
      a.style.cssText = "position:fixed;top:120px;left:40px;z-index:99999;padding:12px;background:#fff;font-size:20px";
      document.body.append(a);
    })()`);
    await shot("link-1-page");
    await click("#atlas-link-check");
  }
  await sleep(6000);
  out.afterOpen = await state();
  await shot("link-2-after-click");
  out.clicked = href;
}

try {
  await send("Page.enable");
  await send("Runtime.enable");
  // The browser's own user agent with a tag on the end, so these downloads can be told apart from
  // people's in the site's request counts.
  const own =
    (await send("Browser.getVersion")).result?.userAgent || (await js("navigator.userAgent"));
  out.tagged = (
    await send("Network.setUserAgentOverride", { userAgent: `${own} zoteroplugins-check` })
  ).error
    ? false
    : `${own} zoteroplugins-check`;
  await send("Page.navigate", { url });
  if (
    !(await waitFor(
      `document.readyState === "complete" && !!document.querySelector("[data-open-install]")`,
      60000,
    ))
  )
    throw new Error("the page has no Install button");
  await js("document.fonts.ready.then(() => true)");
  await sleep(1500);
  out.userAgent = await js("navigator.userAgent");
  await (mode === "link" ? openLink() : getTwice());
} catch (e) {
  out.error = String(e?.stack || e);
}
console.log(JSON.stringify(out));
ws.close();
process.exit(0);
