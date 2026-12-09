import { ecosystem } from "./ecosystem.ts";
import { SITE } from "./links.ts";

/**
 * The charts of /state-of-zotero-plugins, in one place: the page draws them from here, and so does
 * /embed/state/<id>, the chart on its own for other sites to frame. The code a site copies (from
 * the page's "Use these charts" box) carries its own source line under the frame.
 */

export const num = (n: number) => Math.round(n).toLocaleString("en-GB");
export const pct = (x: number) => `${Math.round(100 * x)}%`;
/** For bar labels: 14,914,376 → "14.9M", 513,708 → "514K". */
export const short = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}K` : num(n);
const p = (slug: string) => `/p/${slug}`;

interface Bar {
  name: string;
  value: number;
  text?: string;
  href?: string;
}
interface Column {
  x: string;
  value: number;
  label?: string;
  emphasis?: boolean;
}
interface Common {
  id: string;
  /** Its name in the chart picker and the frame's title. */
  title: string;
  /** The page section it sits in. */
  section: string;
}
export type BarsChart = Common & { kind: "bars"; items: Bar[]; caption: string; max?: number };
export type ColumnsChart = Common & {
  kind: "columns";
  items: Column[];
  unit: string;
  caption: string;
  format?: (v: number) => string;
  thin?: boolean;
  xPrefix?: string;
};
export type StateChart = BarsChart | ColumnsChart;

let cached: StateChart[] | undefined;
export function stateCharts(): StateChart[] {
  if (cached) return cached;
  const e = ecosystem();
  const { pace, popularity: pop, compat, ai, privacy, people } = e;
  const years: Column[] = [];
  for (let y = pace.firstYear; y <= pace.year; y++) {
    const count = pace.years.find((x) => x.y === y)?.count ?? 0;
    years.push({
      x: String(y),
      value: count,
      emphasis: y >= pace.year - 1,
      label: y >= pace.year - 1 ? num(count) : undefined,
    });
  }
  cached = [
    {
      id: "new-plugins",
      section: "boom",
      title: "New Zotero plugins each year",
      kind: "columns",
      items: years,
      unit: "new plugins",
      caption: `New Zotero plugins each year, ${pace.firstYear}–${pace.year} (${pace.year} so far)`,
      thin: true,
    },
    {
      id: "zotero-6-plugins",
      section: "extinction",
      title: "The most downloaded Zotero 6 plugins",
      kind: "bars",
      items: e.legacy.top.map((x) => ({
        name: x.name,
        href: p(x.slug),
        value: x.value,
        text: short(x.value),
      })),
      caption: "The most downloaded Zotero 6 plugins",
    },
    {
      id: "most-downloaded",
      section: "popularity",
      title: "The most downloaded Zotero plugins",
      kind: "bars",
      items: pop.top10.map((x) => ({
        name: x.name,
        href: p(x.slug),
        value: x.value,
        text: short(x.value),
      })),
      caption: "Most downloaded Zotero plugins, all time",
    },
    {
      id: "zotero-versions",
      section: "versions",
      title: "Which Zotero versions plugins work with",
      kind: "columns",
      items: compat.versions.map((v) => ({
        x: String(v.v),
        value: v.count,
        label: num(v.count),
        emphasis: v.v === compat.currentMajor,
      })),
      xPrefix: "Zotero ",
      unit: "plugins",
      caption: `How many of the ${num(compat.installable)} plugins with a download say they work with each Zotero version`,
    },
    {
      id: "ai-share",
      section: "ai",
      title: "Share of new plugins about AI",
      kind: "columns",
      items: ai.byYear.map((y) => ({
        x: String(y.y),
        value: Math.round(100 * y.share),
        label: y.share > 0 ? pct(y.share) : undefined,
        emphasis: true,
      })),
      unit: "% of new plugins",
      format: (v) => String(v),
      caption: "Share of each year's new plugins that are about AI",
    },
    {
      id: "ai-services",
      section: "ai",
      title: "Which AI services plugins call",
      kind: "bars",
      items: ai.providers.map((x) => ({ name: x.name, value: x.count })),
      caption: "Plugins whose code can call each AI service",
    },
    {
      id: "services-contacted",
      section: "your-data",
      title: "Where plugins send data",
      kind: "bars",
      items: privacy.kinds.map((k) => ({ name: k.name, value: k.count })),
      caption: "Plugins whose code contacts each kind of service",
    },
    {
      id: "interface-languages",
      section: "people",
      title: "The languages plugins speak",
      kind: "bars",
      items: people.languages.map((l) => ({ name: l.name, value: l.count, text: pct(l.share) })),
      max: e.listed,
      caption: "Share of listed plugins with an interface in each language",
    },
  ];
  return cached;
}

/** The frame's height where fit.js can't run: the chart, its caption and its credit line, with some room for names that wrap on a phone. */
export const embedHeight = (c: StateChart) =>
  c.kind === "columns" ? 400 : 110 + 36 * c.items.length;

export const STATE_PATH = "/state-of-zotero-plugins";

/** The code another site pastes: the frame, the script that fits the frame to the chart, then a plain source line of its own. */
export const embedCode = (c: StateChart) =>
  `<iframe src="${SITE}/embed/state/${c.id}" title="${c.title}" style="width:100%;height:${embedHeight(c)}px;border:0" loading="lazy"></iframe>
<script src="${SITE}/embed/fit.js" async></script>
<p>Source: <a href="${SITE}${STATE_PATH}">The state of Zotero plugins</a>, zoteroplugins.org (CC BY 4.0)</p>`;
