import { existsSync, readFileSync } from "node:fs";
import { JOBS } from "@atlas/schema";
import { articleModified, articlePath, articles } from "./articles.ts";
import { allPlugins, type Plugin, ROOT } from "./atlas.ts";
import { gradeLog } from "./gradeLog.ts";
import { howPages } from "./how.ts";
import { SITE } from "./links.ts";
import { PACKS, packPath } from "./packs.ts";

/**
 * Plugin pages the site lists by name (/a-z): every listed plugin, plus legacy and retired ones,
 * which people still look up ("ZotFile on Zotero 7"). Forks, cards with nothing to install and
 * cards for deleted repos stay reachable from the site but out of lists and search indexes.
 *
 * A card waits for its summary: until then the page says "Description coming soon", a placeholder.
 */
export const listable = (p: Plugin): boolean =>
  (!p.hidden || p.hiddenReason === "legacy" || p.hiddenReason === "retired") &&
  p.description !== null;

/** Fewest GitHub stars, or copies of Zotero it's in, for a plugin page to be offered to search engines. */
const MIN_STARS = 5;
const MIN_IN_USE = 100;

/**
 * Which plugin pages search engines should index; the sitemap lists exactly these. A listable page
 * of a plugin someone uses: MIN_STARS stars or MIN_IN_USE copies in use. Search engines judge the
 * whole site by its average page, and in December 2026 Google dropped most plugin pages it
 * re-crawled while it still visited only a third of them; the thousand-odd pages of plugins with
 * almost no users had earned about one search impression a day between them. Those pages stay on
 * the site (noindex, follow, listed on /a-z) and join the index once the plugin reaches either mark.
 */
export const indexable = (p: Plugin): boolean =>
  listable(p) && ((p.starsN ?? 0) >= MIN_STARS || (p.inUse ?? 0) >= MIN_IN_USE);

/** The guide pages (lib/guides.ts), which answer the questions people search for. */
const GUIDE_PATHS = [
  "/are-zotero-plugins-safe",
  "/best",
  "/for",
  ...PACKS.map(packPath),
  "/librarians",
  "/librarians/check",
  "/security-teams",
  "/works-with-zotero",
  "/zotero-11",
  "/review-sheets",
  "/ai-without-api-key",
  "/how",
  ...howPages().map((p) => p.path),
  "/zotero-6-plugins",
  "/state-of-zotero-plugins",
  "/zotero-plugins-2026",
  "/where-plugins-send-data",
];
/** Pages that aren't plugin cards, in the order they appear in the sitemap. */
const PAGES = [
  "/",
  "/browse",
  "/a-z",
  ...JOBS.map((j) => `/c/${j.slug}`),
  "/how-we-grade",
  ...GUIDE_PATHS,
  "/install",
  "/log",
  "/developers",
  "/submit",
  "/literature-review-matrix",
  "/about",
  "/further-reading",
];
/** Pages whose content moves with the data (lists, counts, the log). */
const DATA_PAGES = new Set([
  "/",
  "/browse",
  "/a-z",
  "/log",
  ...JOBS.map((j) => `/c/${j.slug}`),
  ...GUIDE_PATHS,
]);

export interface SitemapEntry {
  loc: string;
  lastmod: string | null;
}

const day = (iso: string) => iso.slice(0, 10);
export const latest = (dates: (string | null | undefined)[]): string | null =>
  dates
    .filter((d): d is string => !!d)
    .sort()
    .at(-1) ?? null;

/**
 * When the batch of summaries without a date of their own was written (data/census/summaries.json
 * `writtenAt`). Summaries written one at a time since carry their own `at`.
 */
function describedAt(): string | null {
  const f = `${ROOT}census/summaries.json`;
  return existsSync(f)
    ? ((JSON.parse(readFileSync(f, "utf8")) as { writtenAt?: string }).writtenAt ?? null)
    : null;
}

/**
 * The last day every plugin page's text changed at once (the page template, not the data): no
 * plugin page's lastmod is earlier. Move it when the template's text changes for every plugin.
 */
const PLUGIN_PAGES_REWRITTEN = "2026-12-25";

/**
 * A plugin page changes when a new release is graded, when its grade moves, when its summary is
 * written, or when every page was rewritten (PLUGIN_PAGES_REWRITTEN). Build times aren't used:
 * they'd change every page every day, and search engines learn to ignore a lastmod that always
 * says "today".
 */
export function pluginEntries(): SitemapEntry[] {
  const changed = new Map<string, string>();
  for (const c of gradeLog()) if (!changed.has(c.slug)) changed.set(c.slug, c.at);
  const written = describedAt();
  return allPlugins()
    .filter(indexable)
    .map((p) => {
      const described = p.description ? (p.summaryAt ?? written) : null;
      const last = latest([p.releasedAt, changed.get(p.slug), described, PLUGIN_PAGES_REWRITTEN]);
      return { loc: `${SITE}/p/${p.slug}`, lastmod: last ? day(last) : null };
    });
}

export function pageEntries(): SitemapEntry[] {
  const newest = latest([
    ...pluginEntries().map((e) => e.lastmod),
    ...gradeLog()
      .slice(0, 1)
      .map((c) => day(c.at)),
  ]);
  const pages = PAGES.map((path) => ({
    loc: `${SITE}${path === "/" ? "/" : path}`,
    lastmod: DATA_PAGES.has(path) ? newest : null,
  }));
  return [...pages, ...noteEntries()];
}

/** The notes (lib/articles.ts), each dated by its own text, and their list once there is one. */
function noteEntries(): SitemapEntry[] {
  const list = articles();
  if (list.length === 0) return [];
  return [
    { loc: `${SITE}/notes`, lastmod: latest(list.map(articleModified)) },
    ...list.map((a) => ({ loc: `${SITE}${articlePath(a)}`, lastmod: articleModified(a) })),
  ];
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function urlset(entries: SitemapEntry[]): Response {
  const body = entries
    .map(
      (e) =>
        `<url><loc>${esc(e.loc)}</loc>${e.lastmod ? `<lastmod>${e.lastmod}</lastmod>` : ""}</url>`,
    )
    .join("\n");
  return xml(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>`);
}

export function sitemapIndex(maps: SitemapEntry[]): Response {
  const body = maps
    .map(
      (e) =>
        `<sitemap><loc>${esc(e.loc)}</loc>${e.lastmod ? `<lastmod>${e.lastmod}</lastmod>` : ""}</sitemap>`,
    )
    .join("\n");
  return xml(
    `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>`,
  );
}

const xml = (s: string) =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${s}\n`, {
    headers: { "Content-Type": "application/xml; charset=utf-8" },
  });
