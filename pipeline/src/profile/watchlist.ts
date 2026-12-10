import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Catalog, Release } from "@atlas/schema";
import { paths } from "../paths.ts";

/**
 * data/generated/watchlist.json: what the security watch job (in the private outreach repository)
 * checks every hour. The packages each listed plugin installs or runs from npm or PyPI at run time
 * (the scanner's `package-run` capability on the version we list), and every listed plugin with
 * its repository, for reports of a compromise. Written with catalog.json, from the same release
 * documents.
 */
export const WATCHLIST_FILE = join(paths.generated, "watchlist.json");

export type Ecosystem = "npm" | "pypi" | "both";

export interface WatchedPlugin {
  slug: string;
  name: string;
  addon: string | null;
  repo: string;
  version: string;
}

export interface WatchedPackage {
  name: string;
  /** npm or PyPI as the plugin's code shows it; "both" when it doesn't say. */
  ecosystem: Ecosystem;
  /** The version it fixes, or null when it installs whatever is newest. */
  pinned: string | null;
  plugins: WatchedPlugin[];
}

export interface Watchlist {
  schemaVersion: 1;
  generatedAt: string;
  packages: WatchedPackage[];
  /** Every listed plugin (repo: owner/name, lower case), for reports of a compromise. */
  plugins: WatchedPlugin[];
}

const NPM = /\b(npx|pnpm|yarn|bunx)\b|\bnpm/i;
const PYPI = /python|\bpip(3|x)?\b|\buvx?\b/i;

/** "babeldoc 0.6.4" → babeldoc pinned to 0.6.4; "pdf2zh_next[gui]" → pdf2zh_next, unpinned. */
export function parsePackageLabel(label: string): { name: string; pinned: string | null } | null {
  const m = /^\s*(@?[A-Za-z0-9._/-]+?)(?:\[[^\]]*\])?(?:\s+v?([0-9][^\s]*))?\s*$/.exec(label);
  if (!m?.[1]) return null;
  return { name: m[1], pinned: m[2] ?? null };
}

/** npm or PyPI, from the name (scoped names are npm) and the commands in the scanner's evidence. */
export function ecosystemOf(name: string, snippets: string[]): Ecosystem {
  if (name.startsWith("@")) return "npm";
  // npm hasn't taken names with capitals since 2017: Pillow, PyMuPDF, BabelDOC are PyPI's.
  if (/[A-Z]/.test(name)) return "pypi";
  const text = snippets.join("\n");
  const npm = NPM.test(text);
  const pypi = PYPI.test(text);
  if (npm && !pypi) return "npm";
  if (pypi && !npm) return "pypi";
  return "both";
}

const repoKey = (url: string) =>
  url
    .replace(/^https?:\/\/github\.com\//i, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "")
    .toLowerCase();

export function buildWatchlist(
  catalog: Catalog,
  releasesOf: (slug: string) => Release[],
  generatedAt: string,
): Watchlist {
  const byKey = new Map<string, WatchedPackage>();
  const plugins: WatchedPlugin[] = [];
  for (const p of catalog.plugins) {
    const self = {
      slug: p.slug,
      name: p.name,
      addon: p.id,
      repo: repoKey(p.repo),
      version: p.version,
    };
    plugins.push(self);
    const doc = releasesOf(p.slug).find((r) => r.version === p.version);
    for (const cap of doc?.analysis?.capabilities ?? []) {
      if (cap.id !== "package-run") continue;
      const snippets = (cap.evidence ?? []).map((e) => ("snippet" in e ? (e.snippet ?? "") : ""));
      for (const label of cap.details?.packages ?? []) {
        const parsed = parsePackageLabel(label);
        if (!parsed) continue;
        const ecosystem = ecosystemOf(parsed.name, snippets);
        const key = `${ecosystem}|${parsed.name.toLowerCase()}|${parsed.pinned ?? ""}`;
        const entry = byKey.get(key) ?? { ...parsed, ecosystem, plugins: [] };
        if (!entry.plugins.some((x) => x.slug === p.slug)) entry.plugins.push(self);
        byKey.set(key, entry);
      }
    }
  }
  const packages = [...byKey.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || (a.pinned ?? "").localeCompare(b.pinned ?? ""),
  );
  plugins.sort((a, b) => a.slug.localeCompare(b.slug));
  return { schemaVersion: 1, generatedAt, packages, plugins };
}

export async function writeWatchlist(
  catalog: Catalog,
  releasesOf: (slug: string) => Release[],
  generatedAt: string,
  log: (msg: string) => void = console.log,
): Promise<Watchlist> {
  const list = buildWatchlist(catalog, releasesOf, generatedAt);
  await writeFile(WATCHLIST_FILE, `${JSON.stringify(list, null, 1)}\n`);
  log(
    `Wrote ${list.packages.length} packages and ${list.plugins.length} plugins to watchlist.json`,
  );
  return list;
}
