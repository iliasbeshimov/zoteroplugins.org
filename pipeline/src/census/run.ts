import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Advisories } from "@atlas/schema";
import { loadConfig, requireGithubToken } from "../config.ts";
import { GitHub } from "../net/github.ts";
import { DiskCache, mapLimit } from "../net/http.ts";
import { paths } from "../paths.ts";
import { submittedRepos } from "../submit/records.ts";
import { detectZoteroVersions } from "../zotero-version.ts";
import { newestRelease, supportedMajors, supportsVersion, type ZoteroVersions } from "./compat.ts";
import { countContributors } from "./contributors.ts";
import { parseCsv, toCsv } from "./csv.ts";
import { fetchFull, fetchLight, isXpi, type ReleaseInfo, type RepoFull } from "./metadata.ts";
import { buildReport } from "./report.ts";
import {
  curatedLists,
  type Discovery,
  discover,
  type Listed,
  loadSeeds,
  SOURCE_IDS,
  type SourceId,
} from "./sources.ts";
import { httpRangeReader, readXpiManifests, type XpiManifest } from "./xpi.ts";

export const CURATED_SOURCES: SourceId[] = [
  "addon-market",
  "addon-market-tracked",
  "zotero-chinese",
  "sheet",
  "zotero-wiki-archive",
  "zotdex",
];

export type Verdict =
  | "zotero-plugin"
  | "zotero-plugin-legacy"
  | "firefox-extension"
  | "xpi-unreadable"
  | "no-xpi-release"
  | "repo-unavailable";

export type Maintenance = "active" | "slowing" | "dormant" | "archived" | "unknown";

export interface CensusRow {
  repo: string;
  url: string;
  name: string;
  verdict: Verdict;
  sources: SourceId[];
  newFind: boolean;
  stars: number | null;
  forks: number | null;
  /** People who committed to the plugin: no bots, nor a fork's parent's or a copied template's authors. */
  contributors: number | null;
  commits: number | null;
  totalXpiDownloads: number | null;
  latestXpiDownloads: number | null;
  releaseCount: number | null;
  latestTag: string | null;
  latestReleaseAt: string | null;
  lastCommitAt: string | null;
  lastActivityAt: string | null;
  createdAt: string | null;
  maintenance: Maintenance;
  archived: boolean | null;
  isFork: boolean | null;
  parent: string | null;
  license: string | null;
  addonId: string | null;
  manifestVersion: string | null;
  manifestFormat: string | null;
  minVersion: string | null;
  maxVersion: string | null;
  supports: number[];
  worksWithCurrent: boolean;
  addonMarketTargets: number[];
  sheetToolType: string | null;
  sheetWorkflowPart: string | null;
  description: string | null;
  topics: string[];
  note: string | null;
  /** The latest release's .xpi files; a changed upload time or size under the same tag means replaced. */
  latestAssets: { name: string; size: number; updatedAt: string; downloadCount: number }[];
  /**
   * GitHub issues, not pull requests: whether the repo takes them, open and closed counts.
   * Collected since 2026-11-09, not shown yet; absent in rows from before then.
   */
  issues?: { enabled: boolean; open: number; closed: number } | null;
}

const DAY = 86_400_000;

export function maintenanceOf(lastActivityAt: string | null, archived: boolean, now: number) {
  if (archived) return "archived" as const;
  if (!lastActivityAt) return "unknown" as const;
  const age = now - Date.parse(lastActivityAt);
  return age <= 183 * DAY ? "active" : age <= 548 * DAY ? "slowing" : "dormant";
}

/**
 * The repositories an open advisory freezes, with the time after which their releases are
 * ignored: while someone else controls a developer's account, the catalogue keeps listing the
 * last release from before the incident instead of whatever the account publishes next.
 */
export async function loadFreezes(
  file = join(paths.root, "data", "advisories.json"),
): Promise<Map<string, string>> {
  const doc = Advisories.parse(JSON.parse(await readFile(file, "utf8")));
  const out = new Map<string, string>();
  for (const a of doc.advisories)
    for (const f of a.freeze) {
      const was = out.get(f.repo);
      if (!was || Date.parse(f.after) < Date.parse(was)) out.set(f.repo, f.after);
    }
  return out;
}

/** The releases the census may pick from: none published after the repository's freeze time. */
export function unfrozen(releases: ReleaseInfo[], after: string | undefined): ReleaseInfo[] {
  if (!after) return releases;
  const cut = Date.parse(after);
  return releases.filter((r) => r.publishedAt !== null && Date.parse(r.publishedAt) <= cut);
}

/** Latest non-prerelease release that ships an .xpi, else the latest one that does. */
export function pickRelease(releases: ReleaseInfo[]): ReleaseInfo | null {
  const withXpi = releases.filter((r) => r.assets.some((a) => isXpi(a.name)));
  return withXpi.find((r) => !r.prerelease) ?? withXpi[0] ?? null;
}

function verdictOf(manifests: XpiManifest[]): Verdict {
  if (manifests.some((m) => m.target === "zotero" && m.format === "manifest.json")) {
    return "zotero-plugin";
  }
  if (manifests.some((m) => m.target === "zotero")) return "zotero-plugin-legacy";
  if (manifests.some((m) => m.target === "firefox")) return "firefox-extension";
  return "xpi-unreadable";
}

const maxDate = (...dates: (string | null | undefined)[]) =>
  dates
    .filter((d): d is string => Boolean(d))
    .sort()
    .at(-1) ?? null;

export type CensusMode = "full" | "refresh";

const PLUGIN_VERDICTS = new Set(["zotero-plugin", "zotero-plugin-legacy"]);

/**
 * Every repo we already know as a plugin, with the sources it was found by: the last census's
 * plugin rows, and every repo with a plugin card in data/generated (a repo a full run missed, then
 * dropped, keeps its card). Discovery samples GitHub's code search differently each run; these
 * stay candidates so a plugin isn't dropped because one search didn't return it.
 */
export async function knownRepos(
  outDir: string,
  generatedDir = join(paths.root, "data", "generated"),
): Promise<Map<string, Set<SourceId>>> {
  const known = new Map<string, Set<SourceId>>();
  for (const [key, r] of await lastRows(outDir))
    if (PLUGIN_VERDICTS.has(r.verdict)) known.set(key, new Set(r.sources));
  let index: { slug: string; repo: string; kind: string }[] = [];
  try {
    index = JSON.parse(await readFile(join(generatedDir, "index.json"), "utf8"));
  } catch {}
  for (const p of index) {
    const key = p.repo?.toLowerCase();
    if (!key || p.kind !== "plugin" || known.has(key)) continue;
    let sources: SourceId[] = [];
    try {
      const profile = JSON.parse(
        await readFile(join(generatedDir, p.slug, "profile.json"), "utf8"),
      ) as { sources?: SourceId[] };
      sources = (profile.sources ?? []).filter((s) => SOURCE_IDS.includes(s));
    } catch {}
    known.set(key, new Set(sources));
  }
  return known;
}

/** The last census's rows by lower-case repo, or none before the first census. */
async function lastRows(outDir: string): Promise<Map<string, CensusRow>> {
  try {
    const prev = JSON.parse(await readFile(join(outDir, "census.json"), "utf8")) as {
      rows: CensusRow[];
    };
    return new Map(prev.rows.map((r) => [r.repo.toLowerCase(), r]));
  } catch {
    return new Map();
  }
}

/**
 * Repos on the curated lists that the last census didn't measure, under GitHub's current name,
 * with the lists that name them. A list can still use a repo's old name (MuiseDestiny/ZoteroStyle
 * is now zotero-style): pass A folds it into the current one, so a renamed plugin isn't measured
 * twice. A repo GitHub says is gone, or keeps failing on, is left to the weekly full run.
 */
export async function newOnLists(
  gh: GitHub,
  lists: Listed[],
  measured: Set<string>,
  log: (msg: string) => void,
): Promise<Map<string, { sources: Set<SourceId>; hasXpi: boolean }>> {
  const listed = new Map<string, Set<SourceId>>();
  for (const l of lists)
    for (const key of l.repos) {
      if (measured.has(key)) continue;
      listed.set(key, (listed.get(key) ?? new Set<SourceId>()).add(l.source));
    }
  const out = new Map<string, { sources: Set<SourceId>; hasXpi: boolean }>();
  if (listed.size === 0) return out;
  const light = await fetchLight(gh, [...listed.keys()].sort(), log);
  for (const [key, sources] of listed) {
    const l = light.get(key);
    if (!l) continue;
    const c = l.nameWithOwner.toLowerCase();
    if (measured.has(c)) continue;
    const found = out.get(c) ?? { sources: new Set<SourceId>(), hasXpi: false };
    for (const s of sources) found.sources.add(s);
    found.hasXpi ||= l.hasXpi;
    out.set(c, found);
  }
  return out;
}

/**
 * full: discover candidates from every source, then measure them (weekly).
 * refresh: re-measure the repos from the last census, plus any new on the curated lists (nightly);
 * with `only`, just those repos, keeping every other row as it was.
 */
export async function runCensus(
  mode: CensusMode = "full",
  log: (msg: string) => void = console.log,
  only?: string[],
): Promise<void> {
  const onlyKeys = only && new Set(only.map((k) => k.toLowerCase()));
  if (onlyKeys && mode !== "refresh") throw new Error("--only works with --mode refresh");
  const config = loadConfig();
  const token = requireGithubToken(config);
  const cache = new DiskCache(join(config.cacheDir, "http"));
  const gh = new GitHub(token, config.userAgent, cache);
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const outDir = join(paths.root, "data", "census");
  const isCurated = (s: Set<SourceId>) => CURATED_SOURCES.some((c) => s.has(c));

  log(`Census (${mode})`);
  log("Detecting Zotero versions");
  const zv = await detectZoteroVersions(gh, config.userAgent);
  log(`  current major ${zv.currentMajor}, next ${zv.nextMajor ?? "none"}`);

  let discovery: Discovery;
  const sourcesOf = new Map<string, Set<SourceId>>();
  let carriedRows: CensusRow[] = [];
  let candidatesCsv: string | null = null;
  let base: { candidates: number; existing: number; unavailable: number; withXpiRelease: number };

  if (mode === "full") {
    log("Discovering candidates");
    discovery = await discover(gh, config.userAgent, log);
    // Repos people submitted (submit/run.ts) stay candidates even if no search finds them.
    for (const key of await submittedRepos()) {
      const set = discovery.candidates.get(key) ?? new Set<SourceId>();
      set.add("submitted");
      discovery.candidates.set(key, set);
    }
    // Known plugins stay candidates (citation-phoenix, zotvim: found only by code search, dropped
    // by the 2026-10-18 full run that didn't return them). One found again keeps this run's
    // sources; one not found keeps the sources it was found by. Pass A still drops a repo GitHub
    // says is gone or that has no .xpi release, and folds a renamed one into its new name.
    let carried = 0;
    for (const [key, sources] of await knownRepos(outDir)) {
      if (discovery.candidates.has(key)) continue;
      discovery.candidates.set(key, new Set(sources));
      carried++;
    }
    log(`  ${carried} known plugins kept as candidates though no search found them this run`);
    const keys = [...discovery.candidates.keys()].sort();
    log(`  ${keys.length} unique candidate repos`);
    log("Pass A: which candidates release .xpi files");
    const light = await fetchLight(gh, keys, log);
    // Collapse renamed/duplicate keys onto GitHub's canonical name, merging their sources.
    const hasXpi = new Map<string, boolean>();
    const unavailable: string[] = [];
    for (const key of keys) {
      const l = light.get(key);
      const sources = discovery.candidates.get(key) ?? new Set<SourceId>();
      // GitHub kept failing on it: measure it anyway, pass B decides.
      if (l === undefined) {
        sourcesOf.set(key, new Set(sources));
        hasXpi.set(key, true);
        continue;
      }
      if (!l) {
        unavailable.push(key);
        continue;
      }
      const c = l.nameWithOwner.toLowerCase();
      const merged = sourcesOf.get(c) ?? new Set<SourceId>();
      for (const s of sources) merged.add(s);
      sourcesOf.set(c, merged);
      hasXpi.set(c, (hasXpi.get(c) ?? false) || l.hasXpi);
    }
    for (const [c, merged] of [...sourcesOf]) {
      if (!hasXpi.get(c) && !isCurated(merged)) sourcesOf.delete(c);
    }
    carriedRows = unavailable
      .filter((k) => isCurated(discovery.candidates.get(k) ?? new Set()))
      .map((k) => unavailableRow(k, discovery.candidates.get(k) ?? new Set(), discovery));
    candidatesCsv = toCsv(
      keys.map((k) => ({
        candidate: k,
        canonical: light.get(k)?.nameWithOwner ?? "",
        sources: [...(discovery.candidates.get(k) ?? [])].sort(),
        has_xpi_release: light.get(k)?.hasXpi ?? "",
      })),
      ["candidate", "canonical", "sources", "has_xpi_release"],
    );
    base = {
      candidates: keys.length,
      existing: hasXpi.size,
      unavailable: unavailable.length,
      withXpiRelease: [...hasXpi.values()].filter(Boolean).length,
    };
  } else {
    const prev = JSON.parse(await readFile(join(outDir, "census.json"), "utf8")) as {
      funnel: typeof base;
      queries: Discovery["queries"];
      rows: CensusRow[];
    };
    const seeds = await loadSeeds(config.userAgent);
    discovery = { candidates: new Map(), ...seeds, queries: prev.queries };
    for (const r of prev.rows) {
      if (r.verdict === "repo-unavailable" || (onlyKeys && !onlyKeys.has(r.repo.toLowerCase())))
        carriedRows.push(r);
      else sourcesOf.set(r.repo.toLowerCase(), new Set(r.sources));
    }
    // `--only` can name a repo the last census lost: measure it with the sources its card records.
    if (onlyKeys) {
      const inLast = new Set(prev.rows.map((r) => r.repo.toLowerCase()));
      const known = await knownRepos(outDir);
      for (const key of onlyKeys)
        if (!inLast.has(key)) sourcesOf.set(key, new Set(known.get(key) ?? []));
    }
    log(`  refreshing ${sourcesOf.size} repos from the last census`);
    // A plugin new on a curated list is measured tonight, not at the weekly full discovery. The
    // lists failing doesn't stop the re-measure.
    let found = new Map<string, { sources: Set<SourceId>; hasXpi: boolean }>();
    if (!onlyKeys) {
      try {
        const lists = await curatedLists(gh, config.userAgent, seeds.addonMarket);
        const inLast = new Set(prev.rows.map((r) => r.repo.toLowerCase()));
        found = await newOnLists(gh, lists, inLast, log);
        for (const [key, f] of found) sourcesOf.set(key, f.sources);
        const names = found.size ? `: ${[...found.keys()].join(", ")}` : "";
        log(`  ${found.size} new on the curated lists${names}`);
      } catch (error) {
        log(`  curated lists skipped: ${(error as Error).message}`);
      }
    }
    const newWithXpi = [...found.values()].filter((f) => f.hasXpi).length;
    base = {
      candidates: prev.funnel.candidates + found.size,
      existing: prev.funnel.existing + found.size,
      unavailable: prev.funnel.unavailable,
      withXpiRelease: prev.funnel.withXpiRelease + newWithXpi,
    };
  }
  const selected = [...sourcesOf.keys()].sort();

  const skipped: string[] = [];
  const rows = await measureRepos(gh, selected, sourcesOf, discovery, zv, now, log, skipped);
  rows.push(...carriedRows);
  // A repo GitHub kept failing on keeps its last row rather than reading as "no release".
  if (skipped.length) {
    const last = await lastRows(outDir);
    for (const key of skipped) {
      const row = last.get(key);
      if (row) rows.push(row);
      log(`  ${key}: not measured, ${row ? "kept its last row" : "left out until the next run"}`);
    }
  }

  rows.sort((a, b) => (b.stars ?? -1) - (a.stars ?? -1) || a.repo.localeCompare(b.repo, "en"));

  await mkdir(outDir, { recursive: true });
  const funnel = {
    ...base,
    selected: selected.length,
    zoteroPlugins: rows.filter((r) => r.verdict === "zotero-plugin").length,
    legacyPlugins: rows.filter((r) => r.verdict === "zotero-plugin-legacy").length,
  };
  const meta = {
    generatedAt: new Date(now).toISOString(),
    mode,
    zoteroVersions: zv,
    funnel,
    queries: discovery.queries,
  };
  await writeFile(join(outDir, "census.json"), `${JSON.stringify({ ...meta, rows }, null, 1)}\n`);
  await writeFile(join(outDir, "census.csv"), toCsv(rows.map(flatten), CSV_COLUMNS));
  if (candidatesCsv) await writeFile(join(outDir, "candidates.csv"), candidatesCsv);
  await appendHistory(rows, today, funnel);

  const reports = join(paths.root, "docs", "reports");
  await mkdir(reports, { recursive: true });
  const report = buildReport(rows, meta);
  await writeFile(join(reports, "census-latest.md"), report);
  if (mode === "full") await writeFile(join(reports, `census-${today}.md`), report);
  log(
    `Wrote data/census/*, data/census/history/${today.slice(0, 7)}.csv, docs/reports/census-latest.md`,
  );
  log(`Confirmed Zotero plugins: ${funnel.zoteroPlugins} (+${funnel.legacyPlugins} legacy)`);
}

/**
 * Full metadata, download counts, the manifests inside each latest release's .xpi files and the
 * contributor count, as census rows. Shared by the census and by single submissions (submit/run.ts).
 * A repository GitHub kept failing on gets no row; its key goes in `skipped`.
 */
export async function measureRepos(
  gh: GitHub,
  allKeys: string[],
  sourcesOf: Map<string, Set<SourceId>>,
  discovery: Discovery,
  zv: ZoteroVersions,
  now: number,
  log: (msg: string) => void,
  skipped: string[] = [],
): Promise<CensusRow[]> {
  log("Pass B: full metadata and download counts");
  const freezes = await loadFreezes();
  for (const [repo, after] of freezes)
    log(`Frozen by an advisory: ${repo}, releases after ${after}`);
  const full = await fetchFull(gh, allKeys, log);
  const keys = allKeys.filter((k) => full.has(k));
  skipped.push(...allKeys.filter((k) => !full.has(k)));

  log("Reading manifests from release files (HTTP range requests)");
  const manifestCache = new DiskCache(join(loadConfig().cacheDir, "manifests"));
  const manifests = new Map<
    string,
    { release: ReleaseInfo; manifests: XpiManifest[]; error?: string }
  >();
  await mapLimit(keys, 8, async (key) => {
    const repo = full.get(key);
    const release = repo && pickRelease(unfrozen(repo.releases, freezes.get(key.toLowerCase())));
    if (!release) return;
    const found: XpiManifest[] = [];
    let error: string | undefined;
    for (const asset of release.assets.filter((a) => isXpi(a.name)).slice(0, 3)) {
      const cacheKey = `v2|${asset.downloadUrl}|${asset.size}|${asset.updatedAt}`;
      let parsed = await manifestCache.get<XpiManifest[]>(cacheKey);
      if (!parsed) {
        try {
          parsed = await readXpiManifests(
            httpRangeReader(asset.downloadUrl, loadConfig().userAgent),
            asset.size,
          );
          await manifestCache.set(cacheKey, parsed);
        } catch (e) {
          error = `${asset.name}: ${(e as Error).message}`;
          continue;
        }
      }
      found.push(...parsed);
    }
    manifests.set(key, { release, manifests: found, ...(error ? { error } : {}) });
  });

  const rows: CensusRow[] = keys.map((key) =>
    buildRow(
      key,
      sourcesOf.get(key) ?? new Set(),
      full.get(key) ?? null,
      manifests.get(key),
      discovery,
      zv,
      now,
    ),
  );

  log("Counting contributors for confirmed plugins");
  await countContributors(
    gh,
    rows.filter((r) => r.verdict.startsWith("zotero-plugin")),
    full,
    log,
  );
  return rows;
}

const HISTORY_COLUMNS = [
  "date",
  "repo",
  "verdict",
  "stars",
  "forks",
  "downloads",
  "latest_downloads",
  "contributors",
  "commits",
  "release_count",
  "latest_tag",
  "latest_release_at",
  "latest_asset_updated_at",
  "latest_asset_size",
  "last_activity_at",
  "maintenance",
  "supports",
];
const SUMMARY_COLUMNS = [
  "date",
  "candidates",
  "plugins",
  "legacy_plugins",
  "works_with_current",
  "active",
  "total_downloads",
  "total_stars",
];

/**
 * Trend data: one row per plugin per day in data/census/history/YYYY-MM.csv, and one summary row
 * per day in history/summary.csv. Re-running on the same day replaces that day's rows, except a
 * plugin whose latest release changed in between: its earlier row stays, so the old release's last
 * download count isn't lost (the in-use estimate, schema/src/usage.ts, takes each release's highest
 * count, and a release published the day before has no other row). The new release gets its first
 * row at the next day's run.
 */
export async function appendHistory(
  rows: CensusRow[],
  date: string,
  funnel: { candidates: number },
  dir = join(paths.root, "data", "census", "history"),
): Promise<void> {
  await mkdir(dir, { recursive: true });
  const plugins = rows.filter((r) => r.verdict.startsWith("zotero-plugin"));
  const replaceDay = async (
    file: string,
    columns: string[],
    records: Record<string, unknown>[],
    keepEarlier: (line: string) => boolean = () => false,
  ) => {
    const existing = await readFile(file, "utf8").catch(() => "");
    const kept = existing
      .split("\n")
      .slice(1)
      .filter((line) => line && (!line.startsWith(`${date},`) || keepEarlier(line)));
    const fresh = toCsv(records, columns).split("\n").slice(1).filter(Boolean);
    const all = [...kept, ...fresh].sort();
    await writeFile(file, `${columns.join(",")}\n${all.join("\n")}\n`);
  };
  const monthFile = join(dir, `${date.slice(0, 7)}.csv`);
  const monthRecords = plugins.map((r) => ({
    date,
    repo: r.repo,
    verdict: r.verdict,
    stars: r.stars,
    forks: r.forks,
    downloads: r.totalXpiDownloads,
    latest_downloads: r.latestXpiDownloads,
    contributors: r.contributors,
    commits: r.commits,
    release_count: r.releaseCount,
    latest_tag: r.latestTag,
    latest_release_at: r.latestReleaseAt,
    latest_asset_updated_at: r.latestAssets[0]?.updatedAt,
    latest_asset_size: r.latestAssets[0]?.size,
    last_activity_at: r.lastActivityAt,
    maintenance: r.maintenance,
    supports: r.supports,
  }));
  // Repos whose row from earlier today names another release than this run found.
  const tagNow = new Map(plugins.map((r) => [r.repo, r.latestTag ?? ""]));
  const [head = "", ...lines] = (await readFile(monthFile, "utf8").catch(() => "")).split("\n");
  const names = parseCsv(head)[0] ?? [];
  const repoAt = names.indexOf("repo");
  const tagAt = names.indexOf("latest_tag");
  const repoOf = (line: string) => parseCsv(line)[0]?.[repoAt] ?? "";
  const keepToday = new Set<string>();
  if (repoAt >= 0 && tagAt >= 0) {
    for (const line of lines) {
      if (!line.startsWith(`${date},`)) continue;
      const fields = parseCsv(line)[0] ?? [];
      const repo = fields[repoAt] ?? "";
      const was = fields[tagAt] ?? "";
      const now = tagNow.get(repo);
      if (was && now && now !== was) keepToday.add(repo);
    }
  }
  await replaceDay(
    monthFile,
    HISTORY_COLUMNS,
    monthRecords.filter((r) => !keepToday.has(r.repo)),
    (line) => keepToday.has(repoOf(line)),
  );
  await replaceDay(join(dir, "summary.csv"), SUMMARY_COLUMNS, [
    {
      date,
      candidates: funnel.candidates,
      plugins: plugins.length,
      legacy_plugins: plugins.filter((r) => r.verdict === "zotero-plugin-legacy").length,
      works_with_current: plugins.filter((r) => r.worksWithCurrent).length,
      active: plugins.filter((r) => r.maintenance === "active").length,
      total_downloads: plugins.reduce((s, r) => s + (r.totalXpiDownloads ?? 0), 0),
      total_stars: plugins.reduce((s, r) => s + (r.stars ?? 0), 0),
    },
  ]);
}

function buildRow(
  key: string,
  sources: Set<SourceId>,
  repo: RepoFull | null,
  m: { release: ReleaseInfo; manifests: XpiManifest[]; error?: string } | undefined,
  discovery: Discovery,
  zv: ZoteroVersions,
  now: number,
): CensusRow {
  const market = discovery.addonMarket.get(key);
  const sheet = discovery.sheet.get(key);
  const zoteroManifests = (m?.manifests ?? []).filter((x) => x.target === "zotero");
  const primary =
    zoteroManifests.find((x) => x.format === "manifest.json") ??
    zoteroManifests[0] ??
    m?.manifests[0];
  const verdict: Verdict = !repo
    ? "repo-unavailable"
    : !m
      ? "no-xpi-release"
      : verdictOf(m.manifests);
  const supports = supportedMajors(zoteroManifests, zv);
  const latestXpi = m?.release.assets.filter((a) => isXpi(a.name)) ?? [];
  const lastActivityAt = maxDate(
    repo?.lastCommitAt,
    m?.release.publishedAt,
    repo?.releases[0]?.publishedAt,
  );
  const sourceList = [...sources].sort();
  return {
    repo: repo?.nameWithOwner ?? key,
    url: repo?.url ?? `https://github.com/${key}`,
    name:
      primary?.name && !primary.name.startsWith("__MSG")
        ? primary.name
        : (market?.name ?? sheet?.name ?? key.split("/")[1] ?? key),
    verdict,
    sources: sourceList,
    newFind: !CURATED_SOURCES.some((c) => sources.has(c)),
    stars: repo?.stars ?? null,
    forks: repo?.forks ?? null,
    contributors: null,
    commits: repo?.commitCount ?? null,
    totalXpiDownloads: repo?.totalXpiDownloads ?? null,
    latestXpiDownloads: latestXpi.length
      ? latestXpi.reduce((s, a) => s + a.downloadCount, 0)
      : null,
    releaseCount: repo?.releaseCount ?? null,
    latestTag: m?.release.tag ?? null,
    latestReleaseAt: m?.release.publishedAt ?? null,
    lastCommitAt: repo?.lastCommitAt ?? null,
    lastActivityAt,
    createdAt: repo?.createdAt ?? null,
    maintenance: maintenanceOf(lastActivityAt, repo?.archived ?? false, now),
    archived: repo?.archived ?? null,
    isFork: repo?.isFork ?? null,
    parent: repo?.parent ?? null,
    license: repo?.license ?? null,
    addonId: primary?.addonId ?? null,
    manifestVersion: primary?.version ?? null,
    manifestFormat: primary?.format ?? null,
    minVersion: primary?.minVersion ?? null,
    maxVersion: primary?.maxVersion ?? null,
    supports,
    // At the current version exactly: a maximum of "10.0.2" supports Zotero 10 but not 10.0.4.
    worksWithCurrent: zoteroManifests.some((x) =>
      supportsVersion(x, newestRelease(zv.currentMajor, zv)),
    ),
    addonMarketTargets: [
      ...new Set((market?.releases ?? []).map((r) => Number(r.targetZoteroVersion))),
    ].sort((a, b) => a - b),
    sheetToolType: sheet?.toolType ?? null,
    sheetWorkflowPart: sheet?.workflowPart ?? null,
    description: repo?.description ?? market?.description ?? null,
    topics: repo?.topics ?? [],
    note: m?.error ?? null,
    latestAssets: latestXpi.map((a) => ({
      name: a.name,
      size: a.size,
      updatedAt: a.updatedAt,
      downloadCount: a.downloadCount,
    })),
    issues: repo?.issues ?? null,
  };
}

function unavailableRow(key: string, sources: Set<SourceId>, discovery: Discovery): CensusRow {
  const sheet = discovery.sheet.get(key);
  const market = discovery.addonMarket.get(key);
  return {
    repo: key,
    url: `https://github.com/${key}`,
    name: market?.name ?? sheet?.name ?? key,
    verdict: "repo-unavailable",
    sources: [...sources].sort(),
    newFind: false,
    stars: null,
    forks: null,
    contributors: null,
    commits: null,
    totalXpiDownloads: null,
    latestXpiDownloads: null,
    releaseCount: null,
    latestTag: null,
    latestReleaseAt: null,
    lastCommitAt: null,
    lastActivityAt: null,
    createdAt: null,
    maintenance: "unknown",
    archived: null,
    isFork: null,
    parent: null,
    license: null,
    addonId: null,
    manifestVersion: null,
    manifestFormat: null,
    minVersion: null,
    maxVersion: null,
    supports: [],
    worksWithCurrent: false,
    addonMarketTargets: [],
    sheetToolType: sheet?.toolType ?? null,
    sheetWorkflowPart: sheet?.workflowPart ?? null,
    description: market?.description ?? null,
    topics: [],
    note: "repository not found (deleted, private or renamed away)",
    latestAssets: [],
    issues: null,
  };
}

const CSV_COLUMNS = [
  "repo",
  "name",
  "verdict",
  "stars",
  "total_xpi_downloads",
  "latest_xpi_downloads",
  "contributors",
  "commits",
  "release_count",
  "latest_tag",
  "latest_release_at",
  "last_commit_at",
  "maintenance",
  "works_with_current",
  "supports",
  "z6",
  "z7",
  "z8",
  "z9",
  "z10",
  "z11",
  "min_version",
  "max_version",
  "manifest_format",
  "addon_id",
  "addon_market_targets",
  "archived",
  "is_fork",
  "parent",
  "license",
  "forks",
  "created_at",
  "issues_enabled",
  "open_issues",
  "closed_issues",
  "sources",
  "new_find",
  "sheet_tool_type",
  "sheet_workflow_part",
  "description",
  "topics",
  "url",
  "note",
];

function flatten(r: CensusRow): Record<string, unknown> {
  const z = Object.fromEntries([6, 7, 8, 9, 10, 11].map((n) => [`z${n}`, r.supports.includes(n)]));
  return {
    repo: r.repo,
    name: r.name,
    verdict: r.verdict,
    stars: r.stars,
    total_xpi_downloads: r.totalXpiDownloads,
    latest_xpi_downloads: r.latestXpiDownloads,
    contributors: r.contributors,
    commits: r.commits,
    release_count: r.releaseCount,
    latest_tag: r.latestTag,
    latest_release_at: r.latestReleaseAt?.slice(0, 10),
    last_commit_at: r.lastCommitAt?.slice(0, 10),
    maintenance: r.maintenance,
    works_with_current: r.worksWithCurrent,
    supports: r.supports,
    ...z,
    min_version: r.minVersion,
    max_version: r.maxVersion,
    manifest_format: r.manifestFormat,
    addon_id: r.addonId,
    addon_market_targets: r.addonMarketTargets,
    archived: r.archived,
    is_fork: r.isFork,
    parent: r.parent,
    license: r.license,
    forks: r.forks,
    created_at: r.createdAt?.slice(0, 10),
    issues_enabled: r.issues?.enabled,
    open_issues: r.issues?.open,
    closed_issues: r.issues?.closed,
    sources: r.sources,
    new_find: r.newFind,
    sheet_tool_type: r.sheetToolType,
    sheet_workflow_part: r.sheetWorkflowPart,
    description: r.description,
    topics: r.topics,
    url: r.url,
    note: r.note,
  };
}
