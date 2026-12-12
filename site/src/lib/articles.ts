import { existsSync, readdirSync, readFileSync } from "node:fs";
import { ARTICLE_LINK_HOSTS, Article } from "@atlas/schema";
import { ROOT } from "./atlas.ts";

export type { Article };

/**
 * The notes at /notes/<slug>: data/articles/<slug>.json, written and checked by the articles
 * routine in the private outreach repository (schema/src/article.ts). Newest first. A file that
 * doesn't parse fails the build: the site's tests check every file before it gets this far.
 */
let cache: Article[] | undefined;
export function articles(): Article[] {
  if (cache) return cache;
  const dir = `${ROOT}articles/`;
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
  cache = files
    .map((f) => Article.parse(JSON.parse(readFileSync(dir + f, "utf8"))))
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.slug.localeCompare(b.slug));
  return cache;
}

export const articlePath = (a: { slug: string }) => `/notes/${a.slug}`;

/** The day a note last changed, for the sitemap and its JSON-LD. */
export const articleModified = (a: Article) => a.updatedAt ?? a.publishedAt;

/** "16 December 2026" */
export const longDay = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

const LINK = /\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*/g;
const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** Why a link target isn't allowed in a note, or null: a path on this site or a listed host only. */
export function linkProblem(href: string): string | null {
  if (/^\/(?!\/)/.test(href)) return null;
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return `not a path or an address: ${href}`;
  }
  if (u.protocol !== "https:") return `not https: ${href}`;
  if (!(ARTICLE_LINK_HOSTS as readonly string[]).includes(u.hostname))
    return `links only to this site or ${ARTICLE_LINK_HOSTS.join(", ")}: ${href}`;
  return null;
}

/** Every link target in a piece of inline text. */
export const linksIn = (text: string): string[] =>
  [...text.matchAll(LINK)].filter((m) => m[2]).map((m) => m[2]);

/**
 * Inline text as HTML: everything escaped, then **bold** and [label](href) links. A link to a
 * place a note may not link to shows as its label only (the tests fail on it before then).
 */
export function inline(text: string): string {
  let out = "";
  let at = 0;
  for (const m of text.matchAll(LINK)) {
    out += esc(text.slice(at, m.index));
    if (m[3] !== undefined) out += `<strong>${esc(m[3])}</strong>`;
    else if (linkProblem(m[2])) out += esc(m[1]);
    else {
      const label = m[1].replace(/\*\*([^*]+)\*\*/g, "$1");
      out += `<a href="${esc(m[2])}">${esc(label)}</a>`;
    }
    at = (m.index ?? 0) + m[0].length;
  }
  return out + esc(text.slice(at));
}

/** Inline text without its markup, for meta tags and JSON-LD. */
export const plain = (text: string) =>
  text.replace(LINK, (_m, label?: string, _href?: string, bold?: string) => label ?? bold ?? "");
