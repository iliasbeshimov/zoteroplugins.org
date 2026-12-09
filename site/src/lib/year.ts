import { ecosystem, ecosystemRows, NOT_FEATURED, type Row } from "./ecosystem.ts";
import { gradeLog } from "./gradeLog.ts";

/**
 * The numbers on /zotero-plugins-2026: one year of the census, from the same rows as
 * /state-of-zotero-plugins (lib/ecosystem.ts), so the figures the two pages share agree. Counts
 * about who started plugins and when leave copies (forks) out, as the state page does. The
 * findings ("what should give you pause") count the plugins we list, from the same code checks
 * as their cards, worded as the cards word them; they move with each night's census, so the page
 * dates them.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

interface Badge {
  id: string;
  label: string;
  concern?: string;
}
interface Facets {
  capabilities?: { badges?: Badge[] };
  sourceTransparency?: { obfuscated?: boolean; label?: string; updates?: { kind?: string } };
}
const facets = (r: Row) => (r.prof.trust?.facets ?? {}) as unknown as Facets;
const badges = (r: Row) => facets(r).capabilities?.badges ?? [];
const owner = (r: Row) => r.prof.repo.split("/")[0];
const featured = (r: Row) => !NOT_FEATURED.test(r.text);

/** A finding: how many listed plugins have it, and how many of those work with today's Zotero. */
export interface Finding {
  count: number;
  current: number;
  downloads: number;
  plugins: { name: string; slug: string; downloads: number }[];
}

/** Copies of a plugin under another name (same add-on ID) count once; their downloads all count. */
function finding(rows: Row[], has: (r: Row) => boolean): Finding {
  const hit = rows.filter(has).sort((a, b) => b.downloads - a.downloads);
  const id = (r: Row) => r.prof.addonId ?? r.p.slug;
  return {
    count: new Set(hit.map(id)).size,
    current: new Set(hit.filter((r) => r.p.currentOk).map(id)).size,
    downloads: hit.reduce((s, r) => s + r.downloads, 0),
    plugins: hit.map((r) => ({ name: r.p.name, slug: r.p.slug, downloads: r.downloads })),
  };
}

const badge = (r: Row, id: string, label?: RegExp) =>
  badges(r).some((b) => b.id === id && (!label || label.test(b.label)));

/** Words in plugin names whose use we compare with the year before. */
const NAME_WORDS: { word: string; re: RegExp }[] = [
  { word: "AI", re: /\bai\b/i },
  { word: "Codex", re: /codex/i },
  { word: "Agent", re: /\bagents?\b/i },
  { word: "MCP", re: /\bmcp\b/i },
  { word: "DeepSeek", re: /deepseek/i },
  { word: "Claude", re: /claude/i },
];

export function yearInReview(year: number) {
  const e = ecosystem();
  const rows = ecosystemRows();
  const bornIn = (r: Row, y: number) => r.born !== null && r.born.getUTCFullYear() === y;
  const originals = rows.filter((r) => r.original && r.born !== null);
  const thisYear = originals.filter((r) => bornIn(r, year));
  const lastYear = originals.filter((r) => bornIn(r, year - 1));
  const asOf = new Date(`${e.asOf}T00:00:00Z`);
  const yearOver = asOf.getUTCFullYear() > year;

  // Month by month; the current month is marked as not over yet.
  const lastMonth = yearOver ? 11 : asOf.getUTCMonth();
  const months = MONTHS.slice(0, lastMonth + 1).map((m, i) => ({
    x: m,
    value: thisYear.filter((r) => r.born?.getUTCMonth() === i).length,
    partial: !yearOver && i === lastMonth,
  }));
  const full = months.filter((m) => !m.partial);
  const peak = [...full].sort((a, b) => b.value - a.value)[0] ?? null;
  const peakDays = peak ? new Date(Date.UTC(year, MONTHS.indexOf(peak.x) + 1, 0)).getUTCDate() : 30;

  // The busiest single days, and the busiest day of the week.
  const perDay = new Map<string, number>();
  const perWeekday = new Array(7).fill(0);
  for (const r of thisYear) {
    const d = r.born?.toISOString().slice(0, 10) ?? "";
    perDay.set(d, (perDay.get(d) ?? 0) + 1);
    if (r.born) perWeekday[r.born.getUTCDay()]++;
  }
  const dayTop = Math.max(0, ...perDay.values());
  const busiestDays = [...perDay.entries()]
    .filter(([, n]) => n === dayTop)
    .map(([d]) => d)
    .sort();
  const weekdayTop = perWeekday.indexOf(Math.max(...perWeekday));
  const weekend = perWeekday[0] + perWeekday[6];
  const weekdays = perWeekday.slice(1, 6).reduce((s, n) => s + n, 0);

  // People: the developers whose first plugin (of any year) was started this year.
  const firstYear = new Map<string, number>();
  for (const r of originals) {
    const o = owner(r).toLowerCase();
    const y = r.born?.getUTCFullYear() ?? year;
    firstYear.set(o, Math.min(firstYear.get(o) ?? y, y));
  }
  const newcomers = [...firstYear.values()].filter((y) => y === year).length;

  // The year's most prolific developers: most plugins started this year (none from a list we
  // don't feature), with how many we grade A or better.
  const byOwner = new Map<string, Row[]>();
  for (const r of thisYear) {
    const o = owner(r);
    byOwner.set(o, [...(byOwner.get(o) ?? []), r]);
  }
  const creators = [...byOwner.entries()]
    .filter(([, rs]) => rs.every(featured))
    .map(([login, rs]) => {
      const top = [...rs].sort((a, b) => b.downloads - a.downloads)[0];
      return {
        login,
        count: rs.length,
        topGrade: rs.filter((r) => r.p.grade === "A" || r.p.grade === "A+").length,
        best: { name: top.p.name, slug: top.p.slug },
        names: rs.map((r) => r.p.name),
      };
    })
    .sort((a, b) => b.count - a.count || a.login.localeCompare(b.login));
  const cut = creators[3]?.count ?? 0;
  const prolific = creators.filter((c) => c.count >= Math.max(cut, 3)).slice(0, 5);

  // The hits: this year's new plugins with the most downloads.
  const hits = thisYear
    .filter((r) => !r.p.hidden && featured(r))
    .sort((a, b) => b.downloads - a.downloads)
    .slice(0, 6)
    .map((r) => ({
      name: r.p.name,
      slug: r.p.slug,
      value: r.downloads,
      month: r.born?.getUTCMonth() ?? 0,
    }));

  // Names: words that arrived with the year's AI plugins.
  const nameWords = NAME_WORDS.map(({ word, re }) => ({
    word,
    now: thisYear.filter((r) => re.test(r.p.name)).length,
    before: lastYear.filter((r) => re.test(r.p.name)).length,
  })).sort((a, b) => b.now - a.now);
  const longest = [...rows]
    .filter((r) => !r.p.hidden && featured(r))
    .sort((a, b) => b.p.name.length - a.p.name.length)[0];
  const bridge = thisYear.filter((r) => /bridge/i.test(r.p.name)).length;

  // What should give you pause: the plugins we list, as their cards describe them.
  const listed = rows.filter((r) => !r.p.hidden);
  const findings = {
    linkInstalls: finding(listed, (r) => badge(r, "link-installs-addons")),
    downloadExec: finding(listed, (r) => badge(r, "download-exec")),
    downloadExecHttp: finding(listed, (r) =>
      badge(r, "download-exec", /plain http|unencrypted http/i),
    ),
    unpinned: finding(listed, (r) => badge(r, "package-run", /without a fixed version/i)),
    aiCommands: finding(listed, (r) =>
      badges(r).some(
        (b) =>
          b.id === "runs-sent-code" &&
          /AI (agent|assistant)/.test(b.label) &&
          /commands/.test(b.label),
      ),
    ),
    httpText: finding(listed, (r) => badge(r, "sends-unencrypted", /your text or keys/i)),
    selfInstalls: finding(listed, (r) => badge(r, "self-installs")),
    unclaimedUpdates: finding(
      listed,
      (r) => facets(r).sourceTransparency?.updates?.kind === "unclaimed-namespace",
    ),
    // The plugin's own code, not a bundled package's (the card says which).
    obfuscated: finding(
      listed,
      (r) =>
        facets(r).sourceTransparency?.obfuscated === true &&
        !/bundled package/i.test(facets(r).sourceTransparency?.label ?? ""),
    ),
    browserCookies: finding(listed, (r) => badge(r, "browser-credentials")),
  };
  const aiHitLabel =
    badges(rows.find((r) => r.p.slug === hits[0]?.slug) ?? rows[0]).find(
      (b) => b.id === "runs-sent-code" && /AI agent/.test(b.label),
    )?.label ?? null;
  const tested = rows.filter((r) => r.p.liveTest);
  const unexpected = tested.filter((r) => r.p.liveTest?.verdict === "unexpected").length;

  // Good news: grades that went up since the log began.
  const log = gradeLog();
  const ups = log.filter((c) => c.dir === "up");
  const upPlugins = new Set(ups.map((c) => c.slug));
  const upByRelease = new Set(ups.filter((c) => /^New release/.test(c.why)).map((c) => c.slug));
  const logStart = log.map((c) => c.at).sort()[0] ?? null;

  return {
    year,
    asOf: e.asOf,
    yearOver,
    count: thisYear.length,
    lastYear: lastYear.length,
    months,
    peak: peak ? { month: peak.x, count: peak.value, perDay: peak.value / peakDays } : null,
    busiestDays: { dates: busiestDays, count: dayTop },
    weekday: { top: DAYS[weekdayTop], weekendPerDay: weekend / 2, weekdayPerDay: weekdays / 5 },
    developers: e.developers,
    newcomers,
    prolific,
    hits,
    aiHitLabel,
    ai: e.ai.byYear.find((y) => y.y === year) ?? null,
    nameWords,
    longest: longest
      ? { name: longest.p.name, slug: longest.p.slug, length: longest.p.name.length }
      : null,
    bridge,
    listed: listed.length,
    findings,
    tested: tested.length,
    unexpected,
    asDescribed: e.privacy.asDescribed,
    gradeUps: { plugins: upPlugins.size, byRelease: upByRelease.size, since: logStart },
    next: e.compat.next,
    currentMajor: e.compat.currentMajor,
  };
}
