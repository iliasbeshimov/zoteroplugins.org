#!/usr/bin/env node
// IndexNow (indexnow.org): after a deploy, tell Bing, Yandex, Naver, Seznam and Yep which pages
// changed, so they fetch them the same day instead of waiting to re-read the sitemaps. Bing's
// Webmaster Tools flags new pages that weren't sent this way, and Bing feeds Copilot, DuckDuckGo
// and ChatGPT's searches. Run from site/, around the deploy:
//
//   node ../scripts/indexnow.mjs plan   before it: compare the live sitemaps with dist/'s and
//                                       note the pages that are new, gone or have a new <lastmod>
//   node ../scripts/indexnow.mjs send   after it: send those pages
//
// It never fails a deploy: problems are printed as warnings and it exits 0. The key below is
// public by design; IndexNow checks it against site/public/<key>.txt on the live site.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const HOST = "zoteroplugins.org";
const SITE = `https://${HOST}`;
export const KEY = "f9898bf45e2e2c0cb210c7e28c4624b1";
const DIST = "dist";
const LIST = join(process.env.RUNNER_TEMP || tmpdir(), "indexnow-urls.txt");

/** loc → lastmod ("" when it has none) for every <url> in a sitemap. */
export function parseUrlset(xml) {
  const out = new Map();
  for (const [, body] of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = /<loc>([^<]+)<\/loc>/.exec(body)?.[1]?.trim();
    if (loc)
      out.set(
        loc.replace(/&amp;/g, "&"),
        /<lastmod>([^<]+)<\/lastmod>/.exec(body)?.[1]?.trim() ?? "",
      );
  }
  return out;
}

/** The child sitemaps a sitemap index names, as paths ("/sitemap-plugins.xml"). */
const children = (xml) =>
  [...xml.matchAll(/<sitemap>[\s\S]*?<loc>([^<]+)<\/loc>/g)].map(
    ([, u]) => new URL(u.trim()).pathname,
  );

/** Pages that are new, gone, or whose lastmod moved, between two sitemaps' entries. */
export function changed(before, after) {
  const out = [];
  for (const [loc, mod] of after) if (before.get(loc) !== mod) out.push(loc);
  for (const loc of before.keys()) if (!after.has(loc)) out.push(loc);
  return out.filter((u) => new URL(u).host === HOST);
}

async function live(path) {
  // A query string skips Cloudflare's edge copy, which can lag a deploy by minutes.
  const r = await fetch(`${SITE}${path}?indexnow=${Date.now()}`);
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.text();
}

async function plan() {
  const index = readFileSync(join(DIST, "sitemap.xml"), "utf8");
  const paths = children(index);
  const after = new Map();
  for (const p of paths)
    for (const [k, v] of parseUrlset(readFileSync(join(DIST, p), "utf8"))) after.set(k, v);
  const before = new Map();
  for (const p of children(await live("/sitemap.xml")))
    for (const [k, v] of parseUrlset(await live(p))) before.set(k, v);
  const urls = changed(before, after);
  writeFileSync(LIST, urls.length ? `${urls.join("\n")}\n` : "");
  console.log(`indexnow: ${urls.length} changed page(s) of ${after.size} to send after the deploy`);
}

async function send() {
  if (!existsSync(LIST))
    return console.log("indexnow: nothing planned (plan didn't run or failed)");
  const urls = readFileSync(LIST, "utf8").split("\n").filter(Boolean);
  if (!urls.length) return console.log("indexnow: no changed pages");
  for (let i = 0; i < urls.length; i += 10000) {
    const urlList = urls.slice(i, i + 10000);
    const r = await fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ host: HOST, key: KEY, keyLocation: `${SITE}/${KEY}.txt`, urlList }),
    });
    // 200 and 202 (key still being checked) are both accepted.
    const note = r.ok ? "accepted" : `refused: ${(await r.text()).slice(0, 200)}`;
    console.log(`indexnow: sent ${urlList.length} page(s), HTTP ${r.status} ${note}`);
    if (!r.ok) console.log(`::warning::IndexNow refused the submission (HTTP ${r.status})`);
  }
}

const cmd = process.argv[2];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = { plan, send }[cmd];
  if (!run) {
    console.error("usage: node ../scripts/indexnow.mjs plan|send (from site/)");
    process.exit(2);
  }
  await run().catch((e) => console.log(`::warning::indexnow ${cmd}: ${e.message}`));
}
