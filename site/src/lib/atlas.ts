import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  Advisories,
  type Advisory,
  becauseClause,
  becauseOf,
  GRADE_RANK,
  type Grade,
  gradeOf,
  JOB_BY_SLUG,
  type JobPick,
  jobsOf,
  type PluginProfile,
} from "@atlas/schema";

import type { SearchDoc } from "./search.ts";
import { fmtUse, loadUsage } from "./usage.ts";

/**
 * Turns data/generated/<slug>/profile.json into what the pages show: the Zotero Plugins grade, its
 * "because" line, the scorecard's areas and the notices. Everything comes from the deterministic
 * profile; the only written text is the summaries in data/census/summaries.json, the taglines
 * made from them in data/census/taglines.json, the search phrases in data/search/phrases.json and
 * the screenshot captions in data/census/gallery.json (lib/gallery.ts).
 */

/** The repository's data/ folder, found from where the build runs (the site or the repo root). */
function findData(): string {
  for (let d = process.cwd(); ; d = dirname(d)) {
    if (existsSync(join(d, "data", "generated"))) return `${join(d, "data")}/`;
    if (dirname(d) === d) throw new Error("data/generated not found above the working directory");
  }
}
/**
 * The provenance explanation without its closing "we haven't yet…" sentence: the Code transparency
 * value already says whether the file was checked against the source.
 */
function provenanceNote(text: string | undefined): string | undefined {
  return (
    text?.replace(
      /\s*We haven't yet (?:rebuilt it from the source to compare|checked whether this file matches the public source code)\.$/,
      "",
    ) || undefined
  );
}

export const ROOT = findData();
const GENERATED = `${ROOT}generated/`;

export type { Grade };
export { becauseClause };
export type Tone = "few" | "rev" | "ser" | "nd";
export type Level = "low" | "medium" | "high" | "unknown" | "info";

export const GRADES: { g: Grade; word: string; long: string; sub: string; tone: Tone }[] = [
  {
    g: "A+",
    word: "Recommended",
    long: "Recommended, tested in Zotero",
    sub: "Passed the code checks, and behaved as its card describes installed in a live Zotero",
    tone: "few",
  },
  {
    g: "A",
    word: "Recommended",
    long: "Recommended",
    sub: "Every check of the code came out low",
    tone: "few",
  },
  {
    g: "B",
    word: "Use with care",
    long: "Use with care",
    sub: "Read why before installing",
    tone: "rev",
  },
  {
    g: "C",
    word: "Not recommended",
    long: "Not recommended",
    sub: "We found serious problems",
    tone: "ser",
  },
  {
    g: "–",
    word: "Not graded yet",
    long: "Not graded yet",
    sub: "We couldn't check it yet",
    tone: "nd",
  },
];
const G = Object.fromEntries(GRADES.map((x) => [x.g, x])) as Record<Grade, (typeof GRADES)[number]>;
export const RANK = GRADE_RANK;

export interface Item {
  t: string;
  note?: string;
  tone?: Tone | "accent";
  mono?: boolean;
}
export interface ItemGroup {
  name: string | null;
  items: Item[];
}
export interface Evidence {
  what: string;
  loc: string;
  code: string;
  /** What the finding means here, in a sentence (the badge's second line). */
  note?: string;
}
export interface Area {
  key: "code" | "data" | "caps" | "compat" | "needs" | "maint" | "lang";
  title: string;
  level: Level;
  value: string;
  sub?: string;
  highlight?: boolean;
  groups: ItemGroup[];
  evidence: Evidence[];
  /**
   * "compat" only: its update file raised its release's range. Zotero reads that file when it
   * installs a plugin or checks for plugin updates, not at the first start after a Zotero upgrade,
   * so until then it can mark the plugin incompatible. The page says how to turn it back on.
   */
  raisedByUpdateFile?: boolean;
}
export interface Notice {
  kind:
    | "lang"
    | "fork"
    | "id"
    | "compat"
    | "legacy"
    | "release"
    | "analysis"
    | "blocklist"
    | "info"
    | "legal";
  t: string;
  sub: string;
  /** For "lang": a letter in the docs' own script. */
  mark?: string;
  /** Said already on the plugin page (its opening line and the Works with row), so not repeated there. */
  onPage?: boolean;
}

/** "7–8" for a manifest range of 6.999 to 8.0.*: the majors it names, as people read them. */
function majorsOf(min: string | null, max: string | null): string | null {
  const parts = (v: string) => v.split(".").map((x) => Number.parseInt(x, 10));
  const lo = min ? parts(min) : [7];
  // "6.999" and "7.99" are the usual ways to say "from the next major".
  const from = (lo[0] ?? 7) + ((lo[1] ?? 0) >= 99 ? 1 : 0);
  const to = max && max !== "*" ? parts(max)[0] : undefined;
  if (to === undefined || Number.isNaN(to)) return null;
  return from >= to ? String(to) : `${from}–${to}`;
}

/**
 * The plain-words line for a plugin whose update file raised its release's maximum Zotero version:
 * "Its release lists Zotero 7–8; its update file extends support to later versions."
 */
function updateFileText(
  release: { min: string | null; max: string | null } | undefined,
  max: string | null,
): string {
  const listed = release ? majorsOf(release.min, release.max) : null;
  const upTo = !max || max === "*" ? null : max.replace(/(\.\*)+$/, "");
  const extends_ = upTo
    ? `its update file extends support up to Zotero ${upTo}`
    : "its update file extends support to later versions";
  return listed
    ? `Its release lists Zotero ${listed}; ${extends_}.`
    : `${extends_.charAt(0).toUpperCase()}${extends_.slice(1)}.`;
}

export interface Plugin {
  slug: string;
  name: string;
  repo: string;
  repoUrl: string;
  issuesUrl: string;
  releasesUrl: string;
  author: string;
  license: string;
  stars: string;
  /** GitHub stars as a number; null when unknown. */
  starsN: number | null;
  /** `stars` for lists: 8,440 → "8.4k", 405 → "405"; "" when unknown. */
  starsShort: string;
  downloads: string;
  downloadsN: number;
  /** About how many copies of Zotero have it, from the census history (lib/usage.ts); null without history. */
  inUse: number | null;
  /** `inUse` rounded for display, e.g. "570k"; "" without an estimate. */
  inUseText: string;
  /** Releases published on GitHub, formatted. */
  releases: string;
  /** Downloads of its latest release's files, formatted ("—" when unknown). */
  latestDownloads: string;
  /** How long ago its repository was created, as of the census, e.g. "8 months"; "" when unknown. */
  age: string;
  /** When its repository was created, as an ISO timestamp: when the plugin first appeared. */
  createdAt: string | null;
  contributors: string;
  maint: string;
  maintStatus: string;
  /** Explains the maintenance status, for its tooltip. */
  maintTip: string;
  lastActivity: string;
  /** Zotero versions it works with, e.g. ["8", "9", "10", "11 beta"]. */
  worksWith: string[];
  /** The same as a short range, e.g. "8–10, 11 beta". */
  worksRange: string;
  /**
   * The Zotero major its newest release declares as its maximum, as Zotero applies it (the file's
   * strict_max_version, or its update file's higher one): "any" for a wildcard with no major
   * ("*"), null when there's none we could read.
   */
  declaredMax: number | "any" | null;
  oneLiner: string;
  /** One line of at most 45 characters for lists (data/census/taglines.json), or null without one. */
  tagline: string | null;
  /** The tagline, or the summary's first sentence without one: what lists show under the name. */
  line: string;
  descSoon: boolean;
  description: string[] | null;
  version: string;
  released: string;
  /** `released` as an ISO timestamp, for the sitemap. */
  releasedAt: string | null;
  /** The day its summary was written, when the summary records it (YYYY-MM-DD). */
  summaryAt: string | null;
  /** When the census last checked its repository and releases, as an ISO timestamp. */
  checkedAt: string;
  /** The file is the one its update address serves, newer than its latest GitHub release. */
  fromUpdateAddress: boolean;
  size: string;
  installUrl: string | null;
  grade: Grade;
  gradeWord: string;
  gradeLong: string;
  gradeTone: Tone;
  because: string;
  next: string;
  /** The jobs it's listed under, main job first. */
  jobs: string[];
  /** The job it's listed under first (and the only one /best counts it for). */
  mainJob: string | null;
  categories: string[];
  hidden: boolean;
  /** Why it's hidden from lists ("fork", "legacy", "no-release", "retired", "removed"). */
  hiddenReason: string | null;
  /** Set when its developer retired it: the page says why and offers no install. */
  retired: {
    date: string;
    reason: string;
    url: string;
    alternative: { name: string; url: string; slug: string | null } | null;
  } | null;
  /**
   * What to use instead, checked by hand (data/plugins/<slug>.yaml): it replaces the plugins
   * matched from descriptions. `plugins` empty with no `builtIn` means we found none.
   */
  useInstead: {
    builtIn: { what: string; since: number; url: string } | null;
    plugins: { slug: string; note: string | null }[];
  } | null;
  /**
   * Set when its GitHub repository is gone: the page says so and offers no install.
   * `updatesStopped` when its update address was in that repository.
   */
  removed: { since: string; updatesStopped: boolean } | null;
  /** An open security alert on its add-on ID (data/advisories.json): the page leads with it. */
  alert: SiteAlert | null;
  /** An alert lifted in the last 90 days: a grey line at the top of the page. */
  pastAlert: { title: string; from: string; to: string; url: string | null } | null;
  addonId: string | null;
  currentOk: boolean;
  currentMajor: number;
  legacy: boolean;
  noRelease: boolean;
  banner: string | null;
  needsKey: boolean;
  /** From the requirements check (data/requirements): required, optional, none, or unknown. */
  keyNeed: "required" | "optional" | "none" | "unknown";
  keyTip: string;
  localModel: boolean;
  needsShort: string;
  /** The docs' language(s) when none is English, e.g. "Korean"; null otherwise. */
  docsOnly: string | null;
  /** A letter in that language's script, for the mark next to it. */
  docsMark: string;
  forkOf: { name: string; slug: string | null } | null;
  sameId: number;
  notices: Notice[];
  areas: Area[];
  needs: { t: string; sub: string }[];
  docs: string;
  ui: string;
  /** How many interface languages it declares (0 when none). */
  uiCount: number;
  /** `notYet`: the next major, in beta, before Zotero opens its compatibility testing (testingOpen). */
  compat: { v: string; cur: boolean; ok: boolean | null; notYet?: boolean }[];
  autoText: string;
  /** Its update address is in its own repository, so its developer can ship it updates. */
  ownUpdates: boolean;
  liveTest: { zotero: string; date: string; verdict: string } | null;
  /** What the browse page's search indexes (served as /search.json). */
  search: SearchDoc;
  /** Findings to fix for the next rung, for the developer page. */
  toFix: { t: string; level: Level; evidence: Evidence | null; guide?: string }[];
  passing: string[];
  /** IDs of the capability findings on its card, e.g. "link-installs-addons". */
  capIds: string[];
  /** Where its data goes, as the card's value, e.g. "unknown-endpoints". */
  dataValue: string | null;
  responses: {
    /** The page anchor of this conversation, e.g. "response-26". */
    id: string;
    who: string;
    date: string;
    about: string;
    version: string | null;
    text: string;
    url: string;
    status: string;
    reply: string | null;
    repliedAt: string | null;
    /** The developer's follow-ups and our replies, in order (empty: show `reply`). */
    messages: { by: "developer" | "us"; who: string; date: string; url: string; text: string }[];
  }[];
}

// ---------- formatting ----------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/**
 * Zotero majors whose plugin compatibility testing Zotero has opened. Zotero announces it on the
 * zotero-dev list once a beta is feature-frozen. Until then it asks developers not to declare the
 * new major, and beta builds load plugins whatever they declare, so for a beta not listed here a
 * plugin that doesn't declare it is "not tested yet", not "doesn't work". Add the major when Zotero
 * makes the announcement.
 * https://www.zotero.org/support/dev/zotero_11_for_developers#updating_plugin_compatibility
 */
const TESTING_OPEN: ReadonlySet<number> = new Set<number>([]);
/** The major of a declared maximum version: 11 for "11.*", "any" for "*", null when unreadable. */
export function declaredMajor(max: string | null | undefined): number | "any" | null {
  const v = max?.trim();
  if (!v) return null;
  if (v.startsWith("*")) return "any";
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}
/**
 * What stands behind "works with the current Zotero": our own test, or only what its file declares.
 * "tested" needs a live test of this release in the current major, in which it loaded. "declared"
 * names that major as its maximum; "open" accepts any version or one far ahead, so it doesn't show
 * that its developer tried the current one. Null when it doesn't work with it at all.
 */
export function currentBasis(
  p: Pick<Plugin, "currentOk" | "currentMajor" | "liveTest" | "declaredMax">,
): "tested" | "declared" | "open" | null {
  if (!p.currentOk) return null;
  const t = p.liveTest;
  if (
    t &&
    Number.parseInt(t.zotero, 10) === p.currentMajor &&
    (t.verdict === "as-described" || t.verdict === "unexpected")
  )
    return "tested";
  return p.declaredMax === p.currentMajor ? "declared" : "open";
}
/** currentBasis as a sentence, for tooltips and answers. */
export function basisText(p: Plugin): string {
  const z = `Zotero ${p.currentMajor}`;
  switch (currentBasis(p)) {
    case "tested":
      return `We ran this release in Zotero ${p.liveTest?.zotero}.`;
    case "declared":
      return `That's what its developer declares; we haven't tested it in ${z} yet.`;
    case "open":
      return `Its file sets no real upper limit, so its developer may not have tried it in ${z}, and we haven't tested it there yet.`;
    default:
      return "";
  }
}
/** Whether Zotero has opened compatibility testing for this major (see TESTING_OPEN). */
export const testingOpen = (major: number) => TESTING_OPEN.has(major);

/** How long from one date to another, roughly: "5 days", "3 weeks", "8 months", "4 years". */
export function fmtAge(fromIso: string, toIso: string): string {
  const days = Math.max(0, Math.floor((Date.parse(toIso) - Date.parse(fromIso)) / 86_400_000));
  const n = (k: number, unit: string) => `${k} ${unit}${k === 1 ? "" : "s"}`;
  if (days < 14) return n(Math.max(1, days), "day");
  if (days < 61) return n(Math.round(days / 7), "week");
  if (days < 730) return n(Math.round(days / 30.44), "month");
  return n(Math.floor(days / 365.25), "year");
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "unknown date";
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
export function fmtCount(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toPrecision(3).replace(/\.?0+$/, "")}M`;
  return n.toLocaleString("en-GB");
}
/** GitHub stars for lists: exact below 1,000, then two significant figures (8,440 → "8.4k"). */
export function fmtStars(n: number): string {
  if (n < 1000) return String(n);
  const r = Number(n.toPrecision(2));
  return r >= 1_000_000 ? `${r / 1_000_000}M` : `${r / 1000}k`;
}
function fmtSize(bytes: number): string {
  const mb = bytes / 1_000_000;
  return `${mb < 0.1 ? mb.toFixed(2) : mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}
export const capFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// "Chinese", not "Mandarin": READMEs are written Chinese, and Mandarin is a spoken language.
const LANG: Record<string, string> = {
  en: "English",
  zh: "Chinese",
  ja: "Japanese",
  ko: "Korean",
  ru: "Russian",
  es: "Spanish",
  pt: "Portuguese",
  fr: "French",
  de: "German",
  it: "Italian",
  tr: "Turkish",
};
/** A letter in each language's own script; Latin-script languages share "Aa". */
const LANG_MARK: Record<string, string> = { zh: "文", ja: "あ", ko: "한", ru: "Я" };

/**
 * The README's languages when none is English and it links no English version, e.g. "Korean".
 * Null when there's English, or when we couldn't name the language ("latin"): no claim then.
 */
function docsWithoutEnglish(L: PluginProfile["languages"]): { names: string; mark: string } | null {
  if (L.docs.includes("en") || L.docsAlternates.includes("en")) return null;
  const named = L.docs.flatMap((d) => LANG[d] ?? []);
  if (!named.length) return null;
  return { names: listJoin(named), mark: LANG_MARK[L.docs[0] ?? ""] ?? "Aa" };
}
const displayNames = new Intl.DisplayNames(["en"], { type: "language" });
function localeName(tag: string): string {
  try {
    return displayNames.of(tag) ?? tag;
  } catch {
    return tag;
  }
}
export const listJoin = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

const MAINT: Record<string, string> = {
  active: "Active",
  slowing: "Slowing down",
  dormant: "Dormant",
  archived: "Archived",
  unknown: "Unknown",
};

export const HOST_GROUP: Record<string, [string, Tone | null]> = {
  "llm-provider": ["AI services", null],
  translation: ["Translation", null],
  "scholarly-api": ["Scholarly services", null],
  zotero: ["Zotero", null],
  integration: ["Apps you connect", null],
  "code-hosting": ["Code hosting", null],
  cdn: ["Content delivery", null],
  documentation: ["Documentation", null],
  telemetry: ["Analytics and tracking", "rev"],
  "cloud-function": ["Cloud functions", "rev"],
  "developer-server": ["Developer's servers", "rev"],
  unknown: ["Not identified", "nd"],
  localhost: ["On your computer", "few"],
};
const HOST_ORDER = [
  "developer-server",
  "cloud-function",
  "unknown",
  "telemetry",
  "llm-provider",
  "translation",
  "scholarly-api",
  "integration",
  "zotero",
  "code-hosting",
  "cdn",
  "documentation",
  "localhost",
];

const CONCERN_LEVEL: Record<string, Level> = {
  none: "low",
  low: "low",
  medium: "medium",
  high: "high",
  unknown: "unknown",
};
const CONCERN_RANK: Record<string, number> = { high: 3, medium: 2, low: 1, none: 0, unknown: 0 };
const LEVEL_TONE: Record<string, Tone | undefined> = { medium: "rev", high: "ser" };
const CAP_GROUP = {
  high: "High concern",
  medium: "Medium concern",
  low: "Low concern",
  none: "Not a concern",
};

/** ["7","8","9","11 beta"] → "7–9, 11 beta". */
function rangeOf(vs: string[]): string {
  const nums = vs.filter((v) => /^\d+$/.test(v)).map(Number);
  const rest = vs.filter((v) => !/^\d+$/.test(v));
  const parts: string[] = [];
  for (let i = 0; i < nums.length; ) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    parts.push(j > i ? `${nums[i]}–${nums[j]}` : String(nums[i]));
    i = j + 1;
  }
  return [...parts, ...rest].join(", ");
}

// ---------- loading ----------

interface Summary {
  does: string;
  pain: string;
  /** The day it was written (YYYY-MM-DD); summaries from the batch runs have none (see seo.ts). */
  at?: string;
}
/** When the census last ran: every run, daily or weekly, re-checks every known plugin. */
let censusAt: string | null | undefined;
function censusDate(fallback: string): string {
  if (censusAt === undefined) {
    const f = `${ROOT}census/census.json`;
    censusAt = existsSync(f)
      ? (JSON.parse(readFileSync(f, "utf8")) as { generatedAt: string }).generatedAt
      : null;
  }
  return censusAt ?? fallback;
}
let jobPicks: Record<string, JobPick> | undefined;
function jobPick(p: PluginProfile): JobPick | undefined {
  if (jobPicks === undefined) {
    const f = `${ROOT}census/jobs.json`;
    jobPicks = existsSync(f)
      ? (JSON.parse(readFileSync(f, "utf8")) as { jobs: Record<string, JobPick> }).jobs
      : {};
  }
  return jobPicks[p.repoName] ?? jobPicks[p.repo];
}
/**
 * Taglines: one line per plugin for lists, at most 45 characters, written from the summary
 * (data/census/taglines.json, keyed by owner/repo like the summaries).
 */
function loadTaglines(): Record<string, string> {
  const f = `${ROOT}census/taglines.json`;
  if (!existsSync(f)) return {};
  return (JSON.parse(readFileSync(f, "utf8")) as { taglines: Record<string, string> }).taglines;
}
function loadSummaries(): Record<string, Summary> {
  const f = `${ROOT}census/summaries.json`;
  if (!existsSync(f)) return {};
  return (JSON.parse(readFileSync(f, "utf8")) as { summaries: Record<string, Summary> }).summaries;
}
/**
 * "Ways people ask" for each plugin, for the search index. Keyed by owner/repo in lower case:
 * GitHub names ignore case, and a repo renamed in case only keeps its phrases.
 */
function loadPhrases(): Record<string, string[]> {
  const f = `${ROOT}search/phrases.json`;
  if (!existsSync(f)) return {};
  const { phrases } = JSON.parse(readFileSync(f, "utf8")) as { phrases: Record<string, string[]> };
  return Object.fromEntries(Object.entries(phrases).map(([k, v]) => [k.toLowerCase(), v]));
}

interface Requirement {
  apiKey: { need: Plugin["keyNeed"]; keyFor: string; worksWithout: string; services: string[] };
  localModel: "yes" | "no" | "unknown";
}
/** The requirements check's answers: each backed by quoted evidence, "unknown" otherwise. */
function loadRequirements(): Record<string, Requirement> {
  const dir = `${ROOT}requirements/`;
  if (!existsSync(dir)) return {};
  const out: Record<string, Requirement> = {};
  for (const f of readdirSync(dir))
    if (f.endsWith(".json")) out[f.slice(0, -5)] = JSON.parse(readFileSync(dir + f, "utf8"));
  return out;
}

interface CodeEv {
  file: string;
  line: number;
  snippet: string;
  inVendoredCode?: boolean;
}
interface ReleaseAnalysis {
  network?: { hosts?: { host: string; category: string; usage: string; evidence: CodeEv[] }[] };
  capabilities?: {
    id: string;
    evidence: CodeEv[];
    libraries?: string[];
    inVendoredCodeOnly?: boolean;
  }[];
}
function loadRelease(p: PluginProfile): ReleaseAnalysis | null {
  const rf = p.install?.releaseFile;
  if (!rf || !existsSync(GENERATED + rf)) return null;
  try {
    return (
      (JSON.parse(readFileSync(GENERATED + rf, "utf8")) as { analysis?: ReleaseAnalysis })
        .analysis ?? null
    );
  } catch {
    return null;
  }
}
const pickEv = (evs: CodeEv[] | undefined) =>
  (evs ?? []).find((e) => !e.inVendoredCode) ?? evs?.[0];
const toEv = (what: string, e: CodeEv): Evidence => ({
  what,
  loc: `${e.file} · line ${e.line}`,
  code: e.snippet.trim().slice(0, 240),
});

// ---------- the view model ----------

/** An open advisory as the plugin page, its cards and the install sheet show it. */
export interface SiteAlert {
  id: string;
  /** "<name> <title>", e.g. "Zotero Agent can install a hacked version of …". */
  headline: string;
  text: string;
  /** "paused": the plugin file itself is malicious, so there's no install. */
  install: "warned" | "paused";
  since: string;
  details: { happened: string; affected: string; todo: string[] } | null;
  steps: { text: string; done: string | null }[];
  sources: { label: string; url: string }[];
}

let advisoriesDoc: Advisories | null = null;
function loadAdvisories(): Advisories {
  if (advisoriesDoc) return advisoriesDoc;
  const f = `${ROOT}advisories.json`;
  advisoriesDoc = existsSync(f)
    ? Advisories.parse(JSON.parse(readFileSync(f, "utf8")))
    : Advisories.parse({
        schemaVersion: 1,
        updatedAt: new Date(0).toISOString(),
        advisories: [],
        past: [],
      });
  return advisoriesDoc;
}

function siteAlert(a: Advisory): SiteAlert {
  return {
    id: a.id,
    headline: `${a.name} ${a.title}`,
    text: a.text,
    install: a.install,
    since: fmtDate(a.publishedAt),
    details: a.details ?? null,
    steps: a.steps.map((s) => ({ text: s.text, done: s.doneAt ? fmtDate(s.doneAt) : null })),
    sources: a.sources,
  };
}

const PAST_ALERT_DAYS = 90;

/** The open alert on an add-on ID (the most severe, then the newest), and a recently lifted one. */
function alertsOf(addonId: string | null | undefined): Pick<Plugin, "alert" | "pastAlert"> {
  if (!addonId) return { alert: null, pastAlert: null };
  const doc = loadAdvisories();
  const open = doc.advisories
    .filter((a) => a.addon === addonId)
    .sort(
      (a, b) =>
        Number(b.severity === "critical") - Number(a.severity === "critical") ||
        b.publishedAt.localeCompare(a.publishedAt),
    )[0];
  const cutoff = Date.now() - PAST_ALERT_DAYS * 86_400_000;
  const past = doc.past
    .filter((a) => a.addon === addonId && Date.parse(a.liftedAt) >= cutoff)
    .sort((a, b) => b.liftedAt.localeCompare(a.liftedAt))[0];
  return {
    alert: open ? siteAlert(open) : null,
    pastAlert: past
      ? {
          title: `${past.name} ${past.title}`,
          from: fmtDate(past.publishedAt),
          to: fmtDate(past.liftedAt),
          url: past.sources[0]?.url ?? null,
        }
      : null,
  };
}

/** Whether other pages may suggest it: not while it has an open security alert. */
export const recommendable = (p: Plugin) => !p.alert;

function build(
  p: PluginProfile,
  summaries: Record<string, Summary>,
  taglines: Record<string, string>,
  reqs: Record<string, Requirement>,
  phrases: Record<string, string[]>,
  usage: Map<string, number>,
): Plugin {
  const t = p.trust;
  const f = t?.facets;
  const rel = loadRelease(p);
  const grade = gradeOf(p);
  const gx = G[grade];
  const alerts = alertsOf(p.addonId);
  const reasons = t?.overall.reasons ?? [];
  const legacy = p.listing.kind === "legacy";
  const noRelease = p.listing.kind === "no-release" || !p.install;
  const blocked = p.compatibility.blockedByZotero;
  const installProblem = f?.compatibility.installProblem;
  const currentMajor =
    p.compatibility.current?.major ?? Number((t?.inputs.currentZotero ?? "10").split(".")[0]);
  const currentOk = p.compatibility.current?.status === "compatible" && !blocked && !installProblem;
  const tested = t?.tested;
  const summary = summaries[p.repoName] ?? summaries[p.repo];

  // because / next
  const because = becauseOf(p, grade);
  const next =
    grade === "A+"
      ? "Top of the ladder. The A+ lapses if a later release fails a check or the live test."
      : grade === "A"
        ? tested?.verdict === "unexpected"
          ? "Next rung: A+. In our live test it did something its card didn't describe."
          : tested?.verdict === "not-loaded"
            ? "Next rung: A+. It didn't load when we installed it in Zotero."
            : `Next rung: A+, once we've tested it installed in Zotero ${currentMajor}.`
        : grade === "B"
          ? "Next rung: A, once every finding in the code comes out low."
          : grade === "C"
            ? "Next rung: B, once nothing in the code is a serious concern."
            : t?.overall.label === "checking"
              ? "We'll grade it once we've traced where its network code sends data."
              : "We'll grade it once we can check it.";

  // areas
  const areas: Area[] = [];
  const st = f?.sourceTransparency;
  areas.push({
    key: "code",
    title: "Code transparency",
    level: st ? CONCERN_LEVEL[st.concern] : "unknown",
    // The provenance sub says who uploaded the file; "not yet checked against the published source" adds nothing.
    value:
      st?.label?.replace(/; not yet checked against the published source$/, "") ??
      "Not analysed yet",
    sub:
      [
        // The value already says "uploaded by the project's automated GitHub build" where that's so.
        provenanceNote(p.provenance?.explanation)?.replace(
          /^The release file was uploaded by the project's automated GitHub build\.\s*/,
          st?.label?.includes("automated GitHub build") ? "" : "$&",
        ),
        st?.partialAnalysis,
      ]
        .filter(Boolean)
        .join(" ") || undefined,
    // The usual case, updates from the plugin's own repository offering this version, needs no row.
    groups:
      st?.updates &&
      !(
        st.updates.kind === "this-project" &&
        (!st.updates.check || st.updates.check === "The update address offers this version")
      )
        ? [
            {
              name: "Updates",
              items: [
                { t: st.updates.label },
                ...(st.updates.check ? [{ t: st.updates.check }] : []),
              ],
            },
          ]
        : [],
    evidence: [],
  });

  const ds = f?.dataSharing;
  const dataEv: Evidence[] = [];
  if (rel?.network?.hosts) {
    const order = (c: string) => HOST_ORDER.indexOf(c);
    for (const h of [...rel.network.hosts]
      .filter((h) => h.usage === "request" && h.category !== "localhost")
      .sort((a, b) => order(a.category) - order(b.category))) {
      const e = pickEv(h.evidence);
      if (e) dataEv.push(toEv(h.host, e));
      if (dataEv.length >= 3) break;
    }
  }
  const hostCount = ds?.hosts.reduce((n, g) => n + g.hosts.length, 0) ?? 0;
  areas.push({
    key: "data",
    title: "Where your data goes",
    level: ds ? CONCERN_LEVEL[ds.concern] : "unknown",
    value: ds?.label ?? "Not checked yet",
    sub:
      [
        ds?.note,
        hostCount
          ? `${hostCount} address${hostCount > 1 ? "es" : ""} in ${ds?.hosts.length} group${(ds?.hosts.length ?? 0) > 1 ? "s" : ""}.`
          : undefined,
      ]
        .filter(Boolean)
        .join(" ") || undefined,
    groups: [...(ds?.hosts ?? [])]
      .sort((a, b) => HOST_ORDER.indexOf(a.category) - HOST_ORDER.indexOf(b.category))
      .map((g) => {
        const [name, tone] = HOST_GROUP[g.category] ?? [g.category, null];
        return {
          name: `${name} (${g.hosts.length})`,
          items: g.hosts.map((h) => {
            const note = g.unencrypted?.includes(h)
              ? "unencrypted"
              : g.observed?.includes(h)
                ? "seen when we ran it"
                : g.unconfirmed?.includes(h)
                  ? "named in its code"
                  : undefined;
            return {
              t: h,
              mono: true,
              note,
              tone: (note === "unencrypted" ? "rev" : tone) ?? undefined,
            };
          }),
        };
      }),
    evidence: dataEv,
  });

  const caps = f?.capabilities;
  const badges = [...(caps?.badges ?? [])].sort(
    (a, b) => CONCERN_RANK[b.concern] - CONCERN_RANK[a.concern],
  );
  // Every medium or high finding gets its evidence, with what it means here, and so does a download at any level, with why it's rated that way.
  const capEv: Evidence[] = [];
  for (const b of badges.filter((b) => CONCERN_RANK[b.concern] >= 2 || b.id === "download-exec")) {
    const e = pickEv(rel?.capabilities?.find((c) => c.id === b.id)?.evidence);
    if (e)
      capEv.push({
        ...toEv(b.label.length > 70 ? `${b.label.slice(0, 68)}…` : b.label, e),
        ...(b.detail ? { note: b.detail } : {}),
      });
  }
  areas.push({
    key: "caps",
    title: "Powerful capabilities",
    level: caps ? CONCERN_LEVEL[caps.concern] : "unknown",
    value: !caps
      ? "Not checked yet"
      : badges.length
        ? badges[0].label + (badges.length > 1 ? `, and ${badges.length - 1} more` : "")
        : "No powerful capabilities found",
    // One group per concern level, so the level is a heading rather than a word inside each pill.
    groups: (["high", "medium", "low", "none"] as const)
      .map((c) => {
        const items = badges.filter((b) => (b.concern === "unknown" ? "none" : b.concern) === c);
        return {
          name: `${CAP_GROUP[c]} (${items.length})`,
          items: items.map((b) => ({
            t: b.label + (b.libraries?.length ? ` (from ${b.libraries.join(", ")})` : ""),
            tone: LEVEL_TONE[b.concern],
          })),
        };
      })
      .filter((g) => g.items.length),
    evidence: capEv,
  });

  // compatibility rows
  const majors = new Set<number>(p.compatibility.supports);
  for (const c of [p.compatibility.previous, p.compatibility.current, p.compatibility.next])
    if (c) majors.add(c.major);
  const nextMajor = p.compatibility.next?.major;
  const compat = [...majors]
    .filter((m) => m >= 7 || legacy)
    .sort((a, b) => a - b)
    .map((m) => {
      const target = [p.compatibility.previous, p.compatibility.current, p.compatibility.next].find(
        (c) => c?.major === m,
      );
      const ok = target
        ? target.status === "unknown"
          ? null
          : target.status === "compatible"
        : p.compatibility.supports.includes(m);
      // Before Zotero opens testing for the beta, not declaring it is what Zotero asks for.
      const notYet =
        m === nextMajor && ok !== true && !testingOpen(m) && !blocked && !installProblem;
      return {
        v: m === nextMajor ? `${m} beta` : String(m),
        cur: m === currentMajor,
        ok: blocked || installProblem ? false : notYet ? null : ok,
        ...(notYet && { notYet }),
      };
    });
  // Its update file raised the release's range, which Zotero applies when it installs or updates it.
  const raisedBy =
    p.compatibility.maxFrom === "update-file" && !legacy && !blocked && !installProblem
      ? updateFileText(p.compatibility.releaseRange, p.compatibility.maxVersion)
      : null;
  const okList = compat.filter((c) => c.ok).map((c) => c.v);
  const noList = compat.filter((c) => c.ok === false).map((c) => c.v);
  const autoText = blocked
    ? "On Zotero's official blocklist"
    : installProblem
      ? "Zotero won't install this file"
      : p.install?.autoUpdates
        ? "Updates automatically"
        : "Manual updates only";
  areas.push({
    key: "compat",
    title: "Works with",
    level: currentOk ? "info" : "medium",
    value: legacy
      ? "Zotero 6 only (legacy plugin)"
      : blocked
        ? "Blocked by Zotero"
        : installProblem
          ? "Zotero won't install this file"
          : okList.length
            ? `Zotero ${okList.join(", ")}${noList.length ? ` · not ${noList.join(", ")}` : ""}`
            : "No Zotero version we know of",
    sub: raisedBy ?? (currentOk ? autoText : undefined),
    ...(raisedBy && { raisedByUpdateFile: true }),
    // Version by version only when one isn't simply works or doesn't (a beta not tested yet): the
    // value already lists them otherwise.
    groups: compat.some((c) => c.ok !== true && c.ok !== false)
      ? [
          {
            name: null,
            items: compat.map((c) => ({
              t: `Zotero ${c.v}  ${
                c.ok
                  ? "✓ works"
                  : c.ok === false
                    ? "✗ doesn't work"
                    : c.notYet
                      ? `not tested yet: Zotero hasn't opened Zotero ${Number.parseInt(c.v, 10)} testing`
                      : "? not known"
              }`,
              tone: c.ok ? "few" : c.v.includes("beta") || c.ok === null ? "nd" : "rev",
            })),
          },
        ]
      : [],
    evidence: [],
  });

  // "required" counts a key, token, password or sign-in of the user's own (requirements-check-1),
  // so the labels say "key or sign-in": a Claude Code or Notion sign-in isn't an API key.
  // what you'll need: only what the requirements check could show from quoted evidence
  // (data/requirements); "unknown" shows nothing. The code alone can't tell whether a stored key is
  // required, and a local address isn't necessarily a model.
  const req = reqs[p.slug];
  const keyNeed = req?.apiKey.need ?? "unknown";
  const svc = req?.apiKey.services.length ? ` (${listJoin(req.apiKey.services)})` : "";
  const keyTip =
    keyNeed === "required"
      ? `Needs a key or sign-in of your own${svc}. What needs it: ${req?.apiKey.keyFor}.`
      : keyNeed === "optional"
        ? `Works without one: ${req?.apiKey.worksWithout}. Needs a key or sign-in${svc}: ${req?.apiKey.keyFor}.`
        : keyNeed === "none"
          ? "Nothing in it needs a key you supply."
          : "";
  const needs: { t: string; sub: string }[] = [];
  if (keyNeed === "required") needs.push({ t: "A key or sign-in of your own", sub: keyTip });
  if (keyNeed === "optional") needs.push({ t: "A key or sign-in for some features", sub: keyTip });
  const needsKey = keyNeed === "required";
  const localModel = req?.localModel === "yes";
  if (localModel)
    needs.push({
      t: "Or: a model on your own computer",
      sub: "It can use a local model such as Ollama",
    });
  if (!currentOk && compat.length && !legacy)
    needs.push({
      t: okList.length ? `Zotero ${okList.join(", ")}` : "An older Zotero",
      sub: "",
    });
  const needsShort =
    keyNeed === "required"
      ? "Needs a key or sign-in"
      : keyNeed === "optional"
        ? "Key or sign-in optional"
        : keyNeed === "none"
          ? "No API key needed"
          : "";
  areas.push({
    key: "needs",
    title: "What you'll need",
    level: t ? "info" : "unknown",
    value: needs[0]?.t ?? (t ? "Nothing extra detected" : "Not detected yet"),
    groups: [],
    evidence: [],
  });

  const m = p.maintenance;
  const maint = MAINT[m.status] ?? "Unknown";
  areas.push({
    key: "maint",
    title: "Maintenance",
    level: "info",
    value: `${maint}${m.lastReleaseAt ? ` · last release ${fmtDate(m.lastReleaseAt)}` : ""}`,
    sub: p.popularity.contributors
      ? `${p.popularity.contributors} contributor${p.popularity.contributors > 1 ? "s" : ""}`
      : undefined,
    groups: [],
    evidence: [],
  });

  const L = p.languages;
  const noEnglish = docsWithoutEnglish(L);
  const docsLangs = L.docs.flatMap((d) => LANG[d] ?? []);
  const docs = noEnglish
    ? `${noEnglish.names} only`
    : docsLangs.length
      ? listJoin(docsLangs)
      : L.docs.length
        ? "Not identified"
        : "Not detected";
  const uiNames = [...new Set(L.ui.map((tag) => localeName(tag.split(/[-_]/)[0] ?? tag)))];
  const ui = uiNames.length ? listJoin(uiNames) : "Not declared";
  areas.push({
    key: "lang",
    title: "Languages",
    level: "info",
    value: noEnglish
      ? `Documentation in ${noEnglish.names} only`
      : docsLangs.length
        ? `Documentation in ${listJoin(docsLangs)}`
        : L.docs.length
          ? "Documentation language not identified"
          : "Documentation language not detected",
    highlight: Boolean(noEnglish),
    sub: uiNames.length ? `Interface: ${ui}` : "Interface language not declared",
    groups: [],
    evidence: [],
  });

  // notices
  const notices: Notice[] = [];
  if (blocked)
    notices.push({ kind: "blocklist", t: "On Zotero's official blocklist", sub: blocked.reason });
  if (legacy)
    notices.push({
      kind: "legacy",
      t: "Legacy plugin for Zotero 6 only",
      sub: "Uses the old plugin format. Zotero 7 and later can't load it.",
    });
  if (noRelease && !legacy)
    notices.push({
      kind: "release",
      t: "No installable release",
      sub: "We couldn't find a release file for current Zotero on GitHub.",
    });
  if (installProblem)
    notices.push({
      kind: "compat",
      t: "Zotero won't install this file",
      sub:
        t?.facets.compatibility.label ??
        "Its manifest fails one of the checks Zotero makes before installing.",
    });
  else if (!currentOk && !legacy && !noRelease && !blocked)
    notices.push({
      kind: "compat",
      t: `Doesn't work with the current Zotero (${currentMajor})`,
      sub: okList.length ? `Supports Zotero ${okList.join(", ")}.` : "",
      onPage: true,
    });
  if (p.scan.status === "not-analyzed")
    notices.push({
      kind: "analysis",
      t: "Code not analysed",
      sub: p.scan.reason ?? "We couldn't analyse the release file yet.",
    });
  if (p.fork)
    notices.push({
      kind: "fork",
      t: `Fork of ${p.fork.of}`,
      sub: "A copy of another listed plugin, changed by someone else.",
    });
  if (p.addonIdSharedWith.length)
    notices.push({
      kind: "id",
      t: "Another plugin uses the same ID",
      sub: `${p.addonIdSharedWith.length === 1 ? "One other plugin shares" : `${p.addonIdSharedWith.length} other plugins share`} this add-on ID. Zotero can only install one of them.`,
    });
  if (noEnglish)
    notices.push({
      kind: "lang",
      t: `Documentation in ${noEnglish.names} only`,
      sub: `Our summary is in English, but the plugin's own docs and support are in ${noEnglish.names}.`,
      mark: noEnglish.mark,
    });
  if (ds?.legalRisk)
    notices.push({
      kind: "legal",
      t: "Contacts a shadow library",
      sub: "Using a site such as Sci-Hub carries legal risk in some countries.",
    });
  for (const n of p.notices ?? []) notices.push({ kind: "info", t: n.text, sub: fmtDate(n.date) });

  // developer checklist
  const toFix: Plugin["toFix"] = [];
  if (grade === "B" || grade === "C") {
    const want = grade === "C" ? 3 : 2;
    for (const b of badges.filter((b) => CONCERN_RANK[b.concern] >= want)) {
      const cap = rel?.capabilities?.find((c) => c.id === b.id);
      const e = pickEv(cap?.evidence);
      // The toolkit's zotero:// links come from zotero-plugin-toolkit 5, not the plugin's own code.
      const fromToolkit =
        b.id.startsWith("link-") &&
        cap?.inVendoredCodeOnly === true &&
        (cap.libraries ?? []).includes("zotero-plugin-toolkit");
      toFix.push({
        t: b.label,
        level: CONCERN_LEVEL[b.concern],
        evidence: e ? toEv(b.id, e) : null,
        ...(fromToolkit ? { guide: "/developers/toolkit-6" } : {}),
      });
    }
    if (st && CONCERN_RANK[st.concern] >= want)
      toFix.push({ t: st.label, level: CONCERN_LEVEL[st.concern], evidence: null });
    if (ds && CONCERN_RANK[ds.concern] >= want)
      toFix.push({ t: ds.label, level: CONCERN_LEVEL[ds.concern], evidence: dataEv[0] ?? null });
    if (!toFix.length)
      for (const r of reasons)
        toFix.push({ t: r, level: grade === "C" ? "high" : "medium", evidence: null });
  }
  const passing: string[] = [];
  if (st && CONCERN_RANK[st.concern] <= 1) passing.push(st.label);
  if (ds && CONCERN_RANK[ds.concern] <= 1) passing.push(ds.label);
  if (caps && CONCERN_RANK[caps.concern] <= 1)
    passing.push(
      badges.length ? "No powerful capability above low concern" : "No powerful capabilities found",
    );
  if (currentOk) passing.push(`Supports Zotero ${currentMajor}`);

  const oneLiner =
    summary?.does.split(/(?<=\.)\s/)[0] ??
    p.about.githubDescription ??
    p.about.manifestDescription ??
    "Description coming soon.";
  const tagline = taglines[p.repoName] ?? taglines[p.repo] ?? null;
  const size = p.install ? fmtSize(p.install.asset.size) : "";
  const inUse = usage.get(p.repo.toLowerCase()) ?? null;
  // The jobs judged from its summary (data/census/jobs.json), or the keyword guess without one.
  const jobs = jobsOf(p, jobPick(p));

  return {
    slug: p.slug,
    name: p.name,
    repo: p.repoName,
    repoUrl: p.links.repo,
    issuesUrl: p.links.issues,
    releasesUrl: p.links.releases,
    author: p.author.login,
    license: p.license ?? "None stated",
    stars: fmtCount(p.popularity.stars),
    starsN: p.popularity.stars ?? null,
    starsShort: p.popularity.stars == null ? "" : fmtStars(p.popularity.stars),
    downloads: fmtCount(p.popularity.downloads),
    downloadsN: p.popularity.downloads ?? 0,
    inUse,
    inUseText: inUse == null ? "" : fmtUse(inUse),
    releases: fmtCount(p.popularity.releaseCount),
    latestDownloads: fmtCount(p.popularity.latestDownloads),
    age: p.popularity.createdAt ? fmtAge(p.popularity.createdAt, censusDate(p.generatedAt)) : "",
    createdAt: p.popularity.createdAt,
    contributors: fmtCount(p.popularity.contributors),
    maint,
    maintStatus: m.status,
    maintTip: {
      active: `Last commit or release on ${fmtDate(m.lastActivityAt)}, within the past 6 months.`,
      slowing: `No commit or release since ${fmtDate(m.lastActivityAt)}: 6 to 18 months ago.`,
      dormant: `No commit or release since ${fmtDate(m.lastActivityAt)}, more than 18 months ago. Problems may not get fixed.`,
      archived: "The developer has archived the repository: it won't get updates or fixes.",
      unknown: "We couldn't tell when it was last worked on.",
    }[m.status],
    lastActivity: fmtDate(m.lastActivityAt),
    worksWith: okList,
    worksRange: rangeOf(okList),
    declaredMax: declaredMajor(p.compatibility.maxVersion),
    oneLiner,
    tagline,
    line: tagline ?? oneLiner,
    descSoon: !summary && !p.about.githubDescription && !p.about.manifestDescription,
    description: summary ? [summary.does, summary.pain] : null,
    summaryAt: summary?.at ?? null,
    version: p.install?.version ?? "",
    released: fmtDate(p.install?.publishedAt ?? m.lastReleaseAt),
    releasedAt: p.install?.publishedAt ?? m.lastReleaseAt ?? null,
    checkedAt: censusDate(p.generatedAt),
    fromUpdateAddress: Boolean(p.install?.fromUpdateAddress),
    size,
    installUrl:
      blocked ||
      noRelease ||
      installProblem ||
      p.retired ||
      p.removed ||
      alerts.alert?.install === "paused"
        ? null
        : (p.install?.asset.url ?? null),
    grade,
    gradeWord: gx.word,
    gradeLong: gx.long,
    gradeTone: gx.tone,
    because,
    next,
    jobs,
    mainJob: jobs[0] ?? null,
    categories: jobs.map((j) => JOB_BY_SLUG[j].title),
    hidden: p.listing.hiddenByDefault,
    hiddenReason: p.listing.hiddenReason ?? null,
    retired: p.retired
      ? {
          date: fmtDate(p.retired.date),
          reason: p.retired.reason,
          url: p.retired.url,
          alternative: p.retired.alternative
            ? { ...p.retired.alternative, slug: p.retired.alternative.slug ?? null }
            : null,
        }
      : null,
    useInstead: p.useInstead
      ? {
          builtIn: p.useInstead.builtIn ?? null,
          plugins: p.useInstead.plugins.map((x) => ({ slug: x.slug, note: x.note ?? null })),
        }
      : null,
    removed: p.removed
      ? {
          since: fmtDate(p.removed.since),
          updatesStopped: inRepo(p.install?.updates?.url, p.repo),
        }
      : null,
    ...alerts,
    addonId: p.addonId ?? null,
    currentOk,
    currentMajor,
    legacy,
    noRelease,
    banner: blocked ? `${blocked.reason} It will not install.` : null,
    needsKey,
    keyNeed,
    keyTip,
    localModel,
    needsShort,
    docsOnly: noEnglish?.names ?? null,
    docsMark: noEnglish?.mark ?? "",
    forkOf: p.fork ? { name: p.fork.of, slug: p.fork.ofSlug } : null,
    sameId: p.addonIdSharedWith.length,
    notices,
    areas,
    needs,
    docs,
    ui,
    uiCount: uiNames.length,
    compat,
    autoText,
    ownUpdates: p.install?.updates?.kind === "this-project",
    liveTest: tested
      ? { zotero: tested.zotero, date: fmtDate(tested.testedAt), verdict: tested.verdict }
      : null,
    search: {
      slug: p.slug,
      name: p.name,
      repo: p.repoName,
      desc: [p.about.githubDescription, p.about.manifestDescription].filter(Boolean).join(" "),
      does: summary?.does ?? "",
      topics: p.about.topics.join(" "),
      jobs: jobs.map((j) => JOB_BY_SLUG[j].title).join(" "),
      ask: (phrases[p.repoName.toLowerCase()] ?? phrases[p.repo.toLowerCase()] ?? []).join("; "),
      dl: p.popularity.downloads ?? 0,
    },
    toFix,
    passing,
    capIds: badges.map((b) => b.id),
    dataValue: ds?.value ?? null,
    responses: (p.responses ?? []).map((r) => ({
      id: `response-${r.url.match(/(\d+)\/?$/)?.[1] ?? r.date}`,
      who: r.from,
      date: fmtDate(r.date),
      about: r.about,
      version: r.version ?? null,
      text: r.text,
      url: r.url,
      status: r.status,
      reply: r.reply ?? null,
      repliedAt: r.repliedAt ? fmtDate(r.repliedAt) : null,
      messages: (r.messages ?? []).map((m) => ({
        by: m.by,
        who: m.from,
        date: fmtDate(m.date),
        url: m.url,
        text: m.text,
      })),
    })),
  };
}

let cache: Plugin[] | null = null;
/** Every profiled plugin, most downloaded first. `hidden` ones (forks, legacy, no release) have pages but stay out of lists. */
/** Whether an address is a file in this GitHub repository (a release download or a raw file). */
function inRepo(url: string | null | undefined, repo: string): boolean {
  if (!url) return false;
  const u = url.toLowerCase();
  const r = repo.toLowerCase();
  return u.includes(`//github.com/${r}/`) || u.includes(`//raw.githubusercontent.com/${r}/`);
}

export function allPlugins(): Plugin[] {
  if (cache) return cache;
  const summaries = loadSummaries();
  const taglines = loadTaglines();
  const reqs = loadRequirements();
  const phrases = loadPhrases();
  const usage = loadUsage(`${ROOT}census/history`);
  const out: Plugin[] = [];
  for (const slug of readdirSync(GENERATED)) {
    const f = `${GENERATED}${slug}/profile.json`;
    if (!existsSync(f)) continue;
    out.push(
      build(
        JSON.parse(readFileSync(f, "utf8")) as PluginProfile,
        summaries,
        taglines,
        reqs,
        phrases,
        usage,
      ),
    );
  }
  out.sort((a, b) => b.downloadsN - a.downloadsN);
  cache = out;
  return out;
}
/** What the live test showed, for the scorecard's meta line and the cards. */
export function testedText(p: Plugin, short = false): string {
  const t = p.liveTest;
  if (!t) return short ? "code checked only" : "Code checked · not yet tested in a live Zotero";
  if (t.verdict === "as-described")
    return short
      ? `tested in Zotero ${t.zotero}`
      : `Code checked · tested installed in Zotero ${t.zotero} on ${t.date}`;
  if (t.verdict === "unexpected")
    return short
      ? "live test: did something unexpected"
      : `Code checked · in Zotero ${t.zotero} on ${t.date} it did something its card didn't describe`;
  if (t.verdict === "not-loaded")
    return short
      ? "didn't load in our live test"
      : `Code checked · it didn't load when we installed it in Zotero ${t.zotero}`;
  return short
    ? "code checked; live test incomplete"
    : `Code checked · the live test in Zotero ${t.zotero} was incomplete`;
}

export const shownPlugins = () => allPlugins().filter((p) => !p.hidden);

/** IDs that templates ship with as a placeholder, so plugins sharing one are otherwise unrelated. */
const TEMPLATE_IDS = new Set(["addontemplate@euclpts.com"]);

export interface SameIdGroup {
  id: string;
  /** The URL segment of its page, /id/<path>. */
  path: string;
  /** Most downloaded first. */
  plugins: Plugin[];
  /** copies: the others are forks of the most used one or carry its name; template: a template's placeholder ID; shared: neither. */
  cause: "copies" | "template" | "shared";
}

let groups: Map<string, SameIdGroup> | null = null;
/** Every add-on ID that two or more profiled plugins share, built once per site build. */
export function sameIdGroups(): Map<string, SameIdGroup> {
  if (groups) return groups;
  const byId = new Map<string, Plugin[]>();
  for (const p of allPlugins())
    if (p.addonId) byId.set(p.addonId, [...(byId.get(p.addonId) ?? []), p]);
  groups = new Map();
  // A name's core: no brackets, no "zotero", "for", "pdf" or "plugin", letters and digits only.
  const core = (t: string) =>
    t
      .toLowerCase()
      .replace(/\(.*?\)/g, "")
      .replace(/\b(zotero\d*|for|pdf|plugin)\b/g, "")
      .replace(/[^\p{L}\p{N}]+/gu, "");
  const repoCore = (r: string) => core(r.split("/").pop() ?? "");
  for (const [id, plugins] of byId) {
    if (plugins.length < 2) continue;
    const [top, ...rest] = plugins; // allPlugins() is most downloaded first
    const isCopy = (x: Plugin) =>
      x.forkOf?.slug === top.slug ||
      (core(x.name) !== "" && core(x.name) === core(top.name)) ||
      (repoCore(top.repo).length > 2 && repoCore(x.repo).includes(repoCore(top.repo)));
    const cause = TEMPLATE_IDS.has(id) ? "template" : rest.every(isCopy) ? "copies" : "shared";
    groups.set(id, { id, path: id.toLowerCase().replace(/[^a-z0-9.]+/g, "-"), plugins, cause });
  }
  return groups;
}
export const sameIdGroupOf = (p: Plugin) => (p.addonId ? sameIdGroups().get(p.addonId) : undefined);

/** Why a plugin is out of the directory's lists, in a few words; "fork" goes without saying next to "Fork". */
const HIDDEN_WHY: Record<string, string> = {
  legacy: "for an older Zotero",
  "no-release": "no release to install",
  removed: "removed from GitHub",
  retired: "retired by its developer",
};

/**
 * A plugin's note in a shared-ID list: how it relates to the most used one, and why we hide it if
 * we do. The /id page groups hidden ones under their own heading; a plugin page's short list
 * (`inList`) says "hidden by default" on the row instead, and names the most used one.
 */
export function sameIdNote(g: SameIdGroup, x: Plugin, inList = false): string {
  const top = g.plugins[0];
  const bits: string[] = [];
  if (x.slug === top.slug) {
    if (inList) bits.push("The most used");
  } else if (x.forkOf?.slug === top.slug) bits.push("Fork");
  else if (g.cause === "copies") bits.push("Copy");
  if (x.hiddenReason && HIDDEN_WHY[x.hiddenReason]) bits.push(HIDDEN_WHY[x.hiddenReason]);
  if (inList && x.hidden) bits.push("hidden by default");
  const note = bits.join(", ");
  return note.charAt(0).toUpperCase() + note.slice(1);
}

/**
 * The others a plugin page lists under its shared-ID box: the most used one first, then those in
 * the directory, then hidden ones (forks, older versions, removed), so the rows match the count in
 * the box's heading whenever there are `n` or fewer; the link to the /id page covers the rest.
 */
export function sameIdOthers(g: SameIdGroup, from: Plugin, n = 3): { p: Plugin; note: string }[] {
  const top = g.plugins[0];
  const rank = (x: Plugin) => (x.slug === top.slug ? 0 : x.hidden ? 2 : 1);
  return g.plugins
    .filter((x) => x.slug !== from.slug)
    .sort((a, b) => rank(a) - rank(b)) // stable: most downloaded first within each rank
    .slice(0, n)
    .map((x) => ({ p: x, note: sameIdNote(g, x, true) }));
}
export const bySlug = () => Object.fromEntries(allPlugins().map((p) => [p.slug, p]));

/** Other shown plugins for the same job, best grade first, then most downloaded. */
export function alternatives(p: Plugin, n = 4, betterThan?: Grade): Plugin[] {
  return shownPlugins()
    .filter((x) => x.slug !== p.slug && recommendable(x) && x.jobs.some((j) => p.jobs.includes(j)))
    .filter((x) => !betterThan || RANK[x.grade] > RANK[betterThan])
    .sort((a, b) => RANK[b.grade] - RANK[a.grade] || b.downloadsN - a.downloadsN)
    .slice(0, n);
}

/** Fewer downloads than this is mostly a days-old experiment. */
const MIN_VERSION_DOWNLOADS = 50;

export interface WorkingVersion {
  p: Plugin;
  /** How it relates to the plugin whose page shows it. */
  relation: "original" | "fork" | "copy" | "same-developer";
  /** It carries the plugin's add-on ID, so installing it replaces the plugin. */
  sameId: boolean;
}

let forksBySlug: Map<string, Plugin[]> | null = null;
/** Each listed plugin's forks, by the slug of the plugin they were forked from. */
function forksOf(): Map<string, Plugin[]> {
  if (forksBySlug) return forksBySlug;
  const m = new Map<string, Plugin[]>();
  for (const x of allPlugins())
    if (x.forkOf?.slug) m.set(x.forkOf.slug, [...(m.get(x.forkOf.slug) ?? []), x]);
  forksBySlug = m;
  return m;
}
/** The plugins in the catalogue that are GitHub forks of this one, most downloaded first. */
export const listedForks = (p: Plugin) => forksOf().get(p.slug) ?? [];
const ownerOf = (p: Plugin) => p.repo.split("/")[0].toLowerCase();

/**
 * For a plugin people can't use on the current Zotero (it doesn't work there, its repository is
 * gone, or it was retired without a named replacement): other versions of it that do work. Its
 * family is the line it was forked from, its own forks and theirs, and the plugins that kept its ID
 * as copies of it. Sibling forks aren't family: a fork of the same original can be a different plugin
 * built on its code. A family member with a different ID must also be listed for one of the same jobs.
 * Each one shown is installable, graded A or better and has some users. Best grade first, then those
 * that get updates from their own repository, then most downloaded.
 */
export function workingVersions(p: Plugin, n = 3): WorkingVersion[] {
  // A blocked plugin's ID is usually blocked too; a retired one already names its replacement.
  if (p.banner || p.retired?.alternative) return [];
  if (p.currentOk && !p.removed && !p.retired) return [];
  const by = bySlug();
  const forks = forksOf();
  const family = new Map<string, Plugin>();
  const ancestors = new Set<string>();
  for (let x = p; x.forkOf?.slug && by[x.forkOf.slug] && !ancestors.has(x.forkOf.slug); ) {
    ancestors.add(x.forkOf.slug);
    x = by[x.forkOf.slug];
    family.set(x.slug, x);
  }
  const descendants = new Set<string>();
  const walk = (x: Plugin) => {
    for (const f of forks.get(x.slug) ?? [])
      if (f.slug !== p.slug && !family.has(f.slug)) {
        family.set(f.slug, f);
        descendants.add(f.slug);
        walk(f);
      }
  };
  walk(p);
  const sid = sameIdGroupOf(p);
  const copies = sid?.cause === "copies" ? sid.plugins : [];
  for (const x of copies) if (x.slug !== p.slug) family.set(x.slug, x);
  const sameId = (x: Plugin) => !!p.addonId && x.addonId === p.addonId;

  const relation = (x: Plugin): WorkingVersion["relation"] => {
    if (ancestors.has(x.slug) || (x === copies[0] && !descendants.has(x.slug))) return "original";
    if (ownerOf(x) === ownerOf(p)) return "same-developer";
    const parent = x.forkOf?.slug;
    return parent && (family.has(parent) || parent === p.slug) ? "fork" : "copy";
  };
  return [...family.values()]
    .filter(
      (x) =>
        (sameId(x) || x.jobs.some((j) => p.jobs.includes(j))) &&
        x.currentOk &&
        !!x.installUrl &&
        !x.retired &&
        !x.removed &&
        recommendable(x) &&
        RANK[x.grade] >= RANK.A &&
        x.downloadsN >= MIN_VERSION_DOWNLOADS,
    )
    .sort(
      (a, b) =>
        RANK[b.grade] - RANK[a.grade] ||
        Number(b.ownUpdates) - Number(a.ownUpdates) ||
        b.downloadsN - a.downloadsN,
    )
    .slice(0, n)
    .map((x) => ({ p: x, relation: relation(x), sameId: sameId(x) }));
}

export const CURRENT_ZOTERO_MAJOR = () => shownPlugins()[0]?.currentMajor ?? 10;

/** Plain-language text about a shared ID, worded by its cause; `from` is the plugin whose page shows it. */
export function sameIdText(g: SameIdGroup, from?: Plugin) {
  const top = g.plugins[0];
  const others = g.plugins.length - 1;
  const tag = "Every Zotero plugin carries an ID, a name tag Zotero uses to tell plugins apart.";
  const why =
    g.cause === "copies"
      ? `These ${g.plugins.length} plugins carry the same one, because people copied ${top.name} to make their own versions and kept its ID.`
      : g.cause === "template"
        ? "Developers often start from a ready-made template, which comes with a placeholder ID. These plugins never replaced it, so they have nothing in common except that ID."
        : `These ${g.plugins.length} plugins carry the same one.`;
  const n = from ? others : g.plugins.length;
  const heading = from
    ? `${n === 1 ? "1 other plugin uses" : `${n} other plugins use`} the same ID as this one`
    : `${n} plugins share one ID`;
  const longWhy =
    g.cause === "copies"
      ? `Zotero plugins are open source, so anyone can copy one, change it and publish their own version. Each plugin has an ID that's meant to be unique, but when people copy a plugin they often keep its ID. That's what happened here: ${top.name} was copied.`
      : g.cause === "template"
        ? "Developers often start a new plugin from a ready-made template. The template comes with a placeholder ID, meant to be replaced. These plugins kept it, so Zotero can't tell them apart, even though they do different things."
        : "Each plugin has an ID that's meant to be unique, but these plugins use the same one. We can't tell from their code or names why.";
  return { tag, why, heading, longWhy };
}
