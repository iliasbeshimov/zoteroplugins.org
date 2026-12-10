import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Catalog, CatalogGrade, PluginProfile } from "@atlas/schema";
import { repoRoot } from "../paths.ts";

/**
 * The numbers in the repository's README.md, rewritten by every full profile run (so the nightly
 * census saves them with its snapshot): how many plugins we track, how the listed ones grade, and
 * the most downloaded plugins graded C. Each block sits between `<!-- census:NAME -->` and
 * `<!-- /census:NAME -->`; a README without a block's markers is left as it is.
 */
export const README_FILE = join(repoRoot, "README.md");

/** The grade words on the site (site/src/lib/atlas.ts GRADES). */
const GRADE_WORDS: [CatalogGrade, string][] = [
  ["A+", "Recommended, tested in Zotero"],
  ["A", "Recommended"],
  ["B", "Use with care"],
  ["C", "Not recommended"],
  ["–", "Not graded yet"],
];

/** Plugins for shadow libraries aren't featured (site/src/lib/ecosystem.ts NOT_FEATURED). */
const NOT_FEATURED = /sci-?hub|libgen|shadow ?librar/i;

/** "Widely used": at least this many GitHub downloads, and at most this many rows. */
export const FLAGGED_MIN_DOWNLOADS = 100_000;
export const FLAGGED_MAX = 10;

const SITE = "https://zoteroplugins.org";
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const num = (n: number) => n.toLocaleString("en-GB");

/** 8059940 → "8.1M", 1993942 → "2.0M", 15090051 → "15M", 627973 → "628k". */
export function compact(n: number): string {
  if (n >= 999_500) return `${(n / 1_000_000).toFixed(n >= 9_950_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

/** "2026-12-10…" → "10 December 2026". */
function longDate(iso: string): string {
  const [y = 0, m = 1, d = 1] = iso.slice(0, 10).split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/**
 * Text from a plugin's card (its name, the "because" line) as one Markdown table cell. That text
 * comes from developers' own files and lands in the README unread: host names and URLs go in code
 * spans, so GitHub doesn't turn them into links, and everything else that Markdown, HTML or a
 * GitHub @-mention would read is escaped.
 */
export function cell(text: string): string {
  const plain = (s: string) => s.replace(/[\\`*_[\]<>|~&@]/g, (c) => `\\${c}`);
  const one = text.replace(/\s+/g, " ").trim();
  const out: string[] = [];
  let last = 0;
  for (const m of one.matchAll(/\b(?:https?:\/\/[^\s)]*|(?:[a-z0-9-]+\.)+[a-z]{2,}\b)/gi)) {
    out.push(plain(one.slice(last, m.index)), `\`${m[0].replace(/[`|]/g, "")}\``);
    last = m.index + m[0].length;
  }
  out.push(plain(one.slice(last)));
  return out.join("");
}

export interface ReadmeStats {
  /** The census day the numbers come from (YYYY-MM-DD). */
  asOf: string;
  /** Every plugin with a card, hidden ones too: the site's "We track N". */
  tracked: number;
  listed: number;
  grades: { grade: CatalogGrade; words: string; count: number }[];
  tested: number;
  asDescribed: number;
  /** The most downloaded C plugins that work with today's Zotero. */
  flagged: { name: string; page: string; downloads: number; because: string }[];
  allC: number;
}

export function readmeStats(
  profiles: PluginProfile[],
  catalog: Catalog,
  asOf: string,
): ReadmeStats {
  const plugins = catalog.plugins;
  const tested = profiles.filter((p) => p.trust?.tested);
  const seen = new Set<string>();
  const flagged = plugins
    .filter(
      (p) =>
        p.grade === "C" &&
        p.current?.status === "compatible" &&
        (p.downloads ?? 0) >= FLAGGED_MIN_DOWNLOADS &&
        !NOT_FEATURED.test(`${p.name} ${p.repo} ${p.summary ?? ""}`),
    )
    .sort((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0))
    // Two builds of one plugin under the same name: the more downloaded one stands for both.
    .filter((p) => !seen.has(p.name.toLowerCase()) && seen.add(p.name.toLowerCase()))
    .slice(0, FLAGGED_MAX)
    .map((p) => ({ name: p.name, page: p.page, downloads: p.downloads ?? 0, because: p.because }));
  return {
    asOf: asOf.slice(0, 10),
    tracked: profiles.length,
    listed: plugins.length,
    grades: GRADE_WORDS.map(([grade, words]) => ({
      grade,
      words,
      count: plugins.filter((p) => p.grade === grade).length,
    })),
    tested: tested.length,
    asDescribed: tested.filter((p) => p.trust?.tested?.verdict === "as-described").length,
    flagged,
    allC: plugins.filter((p) => p.grade === "C").length,
  };
}

/** Each block's Markdown, by marker name. */
export function readmeBlocks(s: ReadmeStats): Record<string, string> {
  const pct = (n: number) => `${Math.round((100 * n) / Math.max(1, s.listed))}%`;
  const badge = `<a href="${SITE}/state-of-zotero-plugins"><img src="https://img.shields.io/badge/plugins%20tracked-${encodeURIComponent(num(s.tracked))}-5b3fc4" alt="${num(s.tracked)} plugins tracked"></a>`;
  const lines = [
    `Counted by the census on ${longDate(s.asOf)}. This section is rewritten every night.`,
    "",
    `- **${num(s.tracked)}** Zotero plugins tracked on GitHub`,
    `- **${num(s.listed)}** listed in the catalogue`,
    `- **${num(s.tested)}** installed in a live Zotero and watched: ${num(s.asDescribed)} did just what they said`,
    "",
    "| Grade | Means | Plugins | Share |",
    "| :---: | --- | ---: | ---: |",
    ...s.grades.map(
      (g) =>
        `| [**${g.grade}**](${SITE}/browse?grade=${encodeURIComponent(g.grade)}) | ${g.words} | ${num(g.count)} | ${pct(g.count)} |`,
    ),
  ];
  if (s.flagged.length) {
    lines.push(
      "",
      "### Popular plugins we don't recommend",
      "",
      "Some of the most downloaded Zotero plugins are graded C. Each card shows the evidence, and its developer can respond on it.",
      "",
      "| Plugin | GitHub downloads | Graded C because |",
      "| --- | ---: | --- |",
      ...s.flagged.map(
        (p) => `| [${cell(p.name)}](${p.page}) | ${compact(p.downloads)} | ${cell(p.because)} |`,
      ),
      "",
      `[All ${num(s.allC)} plugins graded C](${SITE}/browse?grade=C)`,
    );
  }
  return { badge, numbers: lines.join("\n") };
}

/**
 * The README with each block's text put between its markers. Inline markers (on one line) take
 * the text inline; markers on lines of their own take it on lines between them. Returns the
 * names of blocks whose markers it couldn't find.
 */
export function fillReadme(
  readme: string,
  blocks: Record<string, string>,
): { text: string; missing: string[] } {
  const missing: string[] = [];
  let text = readme;
  for (const [name, body] of Object.entries(blocks)) {
    const re = new RegExp(`(<!-- census:${name} -->)([\\s\\S]*?)(<!-- /census:${name} -->)`);
    const m = re.exec(text);
    if (!m) {
      missing.push(name);
      continue;
    }
    const [all, open, old = "", close] = m;
    const inner = old.includes("\n") ? `\n${body}\n` : body;
    text = text.slice(0, m.index) + open + inner + close + text.slice(m.index + all.length);
  }
  return { text, missing };
}

/** Rewrites README.md's blocks; a missing README or block is a warning, never a failure. */
export async function writeReadmeStats(
  profiles: PluginProfile[],
  catalog: Catalog,
  asOf: string,
  log: (msg: string) => void = console.log,
  file = README_FILE,
): Promise<void> {
  let readme: string;
  try {
    readme = await readFile(file, "utf8");
  } catch {
    log("README.md: not found, numbers not written");
    return;
  }
  const stats = readmeStats(profiles, catalog, asOf);
  const { text, missing } = fillReadme(readme, readmeBlocks(stats));
  if (missing.length) log(`README.md: no <!-- census:${missing.join(" / census:")} --> markers`);
  if (text !== readme) await writeFile(file, text);
  log(
    `README.md: ${num(stats.tracked)} tracked, ${num(stats.listed)} listed, ${stats.flagged.length} popular C plugins`,
  );
}
