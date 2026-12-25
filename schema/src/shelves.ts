/**
 * The home page's shelves, shared by the site and the catalogue Zotero Atlas reads, so both show
 * the same picks, the same Rising and the same New and catching on.
 */

/**
 * "Our picks": plugins we chose by hand, each with a picture from its own README
 * (site/public/shots/<slug>.jpg, at most 1200px wide). Picked for a grade of A or A+, a release
 * that works with the current Zotero, and a screenshot that shows what it does. Nobody pays to be
 * here. The order turns every week (weekPicks): the site shows the first three that still qualify,
 * Zotero Atlas the first three the reader hasn't installed. A pick whose plugin stops being
 * listed or stops working drops out until it's replaced. A pick made by the people who run this
 * site is marked `ours` and always shows a "Made by us" label; it has to qualify the same way.
 */
export interface Pick {
  slug: string;
  /** The screenshot's path under site/public, and its size in px. */
  shot: string;
  w: number;
  h: number;
  /** What the screenshot shows, for its alt text. */
  alt: string;
  /** Made by the people who run this site: shown with a "Made by us" label wherever it appears. */
  ours?: true;
}

export const PICKS: Pick[] = [
  {
    slug: "zotero-source-finder",
    shot: "/shots/zotero-source-finder.jpg",
    w: 1200,
    h: 750,
    alt: "Getting a cited paper by hand takes six steps: scroll to the references, copy the title, search for it, find a free PDF, download it, drag it into Zotero. With Source Finder, three: select a reference, get its free PDF if there is one, and click the citation to open it",
    ours: true,
  },
  {
    slug: "zoplicate",
    shot: "/shots/zoplicate.jpg",
    w: 1156,
    h: 768,
    alt: "Zotero's item pane with Zoplicate's Non-duplicates section listing an item marked as not a duplicate",
  },
  {
    slug: "zotero-actions-tags",
    shot: "/shots/zotero-actions-tags.jpg",
    w: 900,
    h: 492,
    alt: "A collection's right-click menu with Actions and Tags' Trigger Action submenu and its shortcut",
  },
  {
    slug: "modern-zotero-themes",
    shot: "/shots/modern-zotero-themes.jpg",
    w: 1200,
    h: 764,
    alt: "The Zotero window split into three of the plugin's colour themes: light, paper and dark",
  },
  {
    slug: "zotero-openalex-pdf",
    shot: "/shots/zotero-openalex-pdf.jpg",
    w: 960,
    h: 338,
    alt: "OpenAlex PDF Finder's progress window: six items with a PDF attached and one not found on OpenAlex",
  },
  {
    slug: "zotero-openalex",
    shot: "/shots/zotero-openalex.jpg",
    w: 960,
    h: 610,
    alt: "A citation graph of a collection beside the item list, with OpenAlex citation counts in a column",
  },
  {
    slug: "zotero-tag-explorer",
    shot: "/shots/zotero-tag-explorer.jpg",
    w: 960,
    h: 640,
    alt: "Tag Explorer's tag list beside every highlight carrying the selected tag, grouped by book",
  },
  {
    slug: "zotero-chatgpt",
    shot: "/shots/zotero-chatgpt.jpg",
    w: 960,
    h: 512,
    alt: "A paper open in the reader with the ChatGPT assistant summarising it in the side pane",
  },
  {
    slug: "zotero-reference-checker",
    shot: "/shots/zotero-reference-checker.jpg",
    w: 960,
    h: 640,
    alt: "A paper's references listed beside the PDF, filtered by section and journal, each marked in your library or not",
  },
  {
    slug: "zotero-time-tracking",
    shot: "/shots/zotero-time-tracking.jpg",
    w: 960,
    h: 533,
    alt: "Reading Time's history: totals for today, the week, the month and all time over a heatmap of reading days",
  },
  {
    slug: "semantic-zotero",
    shot: "/shots/semantic-zotero.jpg",
    w: 960,
    h: 567,
    alt: "A references window from Semantic Scholar listing a paper's cited works, each with an Add button, and an abstract",
  },
  {
    slug: "notero",
    shot: "/shots/notero.jpg",
    w: 734,
    h: 459,
    alt: "A Zotero item beside the Notion database Notero syncs it into, with a Syncing items to Notion progress note",
  },
  {
    slug: "scite-zotero-plugin",
    shot: "/shots/scite-zotero-plugin.jpg",
    w: 960,
    h: 600,
    alt: "Item list columns counting the citations that support, contrast or mention each paper, and Scite's section in the item pane",
  },
  {
    slug: "zotero-excalidraw",
    shot: "/shots/zotero-excalidraw.jpg",
    w: 960,
    h: 600,
    alt: "An Excalidraw whiteboard open in a Zotero tab, with a quote card from a paper on the board and the notes beside it",
  },
  {
    slug: "zotero-reading-list",
    shot: "/shots/zotero-reading-list.jpg",
    w: 746,
    h: 466,
    alt: "An item list with a Read Status column (New, In Progress, Read, Not Reading) and the right-click menu to set it",
  },
  {
    slug: "zotero-better-notes",
    shot: "/shots/zotero-better-notes.jpg",
    w: 960,
    h: 600,
    alt: "Better Notes' note editor in light and dark, with a mind-map picture, headings, a formula and links to other notes",
  },
  {
    slug: "zotero-pdf2zh",
    shot: "/shots/zotero-pdf2zh.jpg",
    w: 883,
    h: 552,
    alt: "A paper open in Zotero's reader beside its translation, page for page, with the figures and layout kept",
  },
  {
    slug: "zotero-better-authors",
    shot: "/shots/zotero-better-authors.jpg",
    w: 546,
    h: 341,
    alt: "Item list columns showing each paper's last author and a short authors list",
  },
  {
    slug: "zotero-google-scholar-citation-count",
    shot: "/shots/zotero-google-scholar-citation-count.jpg",
    w: 610,
    h: 381,
    alt: "An item's right-click menu with Update Google Scholar citation count, beside the item list",
  },
  {
    slug: "zotero-cita",
    shot: "/shots/zotero-cita.jpg",
    w: 960,
    h: 600,
    alt: "Cita's local citation network: the papers in a collection listed beside a graph of who cites whom",
  },
  {
    slug: "zotcard",
    shot: "/shots/zotcard.jpg",
    w: 600,
    h: 453,
    alt: "An item's right-click menu with ZotCard's card types: abstract, quotes, concept and more",
  },
];

/** Grades a pick may have. */
export const PICK_GRADES = new Set(["A+", "A"]);

const WEEK = 7 * 86_400_000;
/** Monday 5 January 1970, 00:00 UTC: weeks start on Monday. */
const FIRST_MONDAY = 4 * 86_400_000;

/**
 * This week's order of the picks: ours first, then the rest turned by two places each week
 * (weeks start on Monday, UTC), so the site's three cards show two new plugins every week and
 * Zotero Atlas, which shows the first three the reader hasn't installed, follows the same order.
 * A pick that doesn't qualify is skipped where it's shown, so the next one in the order fills in.
 */
export function weekPicks<T extends Pick>(picks: T[], asOf: number): T[] {
  const ours = picks.filter((k) => k.ours);
  const rest = picks.filter((k) => !k.ours);
  if (!rest.length) return ours;
  const week = Math.floor((asOf - FIRST_MONDAY) / WEEK);
  const turn = (((week * 2) % rest.length) + rest.length) % rest.length;
  return [...ours, ...rest.slice(turn), ...rest.slice(0, turn)];
}

/** Growth over the last days of the census history: new GitHub stars and new downloads. */
export interface Growth {
  stars: number;
  downloads: number;
}

/** What a shelf needs to know about a plugin; the site's plugins and catalogue rows both fit. */
export interface ShelfPlugin {
  slug: string;
  /** owner/repo, as the census history keys it (any case). */
  repo: string;
  grade: string;
  /** Its release works with the current Zotero. */
  currentOk: boolean;
  /** About how many copies of Zotero have it (usage.ts); null without history. */
  inUse: number | null;
  /** When its repository was created. */
  createdAt?: string | null;
}

/** B or better: the grades Rising and New and catching on show. */
const GOOD = new Set(["A+", "A", "B"]);

/**
 * "Rising": the plugins that gained the most GitHub stars in the last six weeks, among those whose
 * downloads grew too. Stars alone can be bought or come from people who never use the plugin, so
 * a plugin also needs:
 * - a grade of B or better, a release that works with the current Zotero, and at least MIN_USE
 *   copies in use;
 * - new downloads in the same weeks;
 * - no more than MAX_PER_THOUSAND new stars per 1,000 copies in use: a burst of stars far ahead of
 *   use is left out until use catches up.
 */
export const RISING_DAYS = 42;
export const MIN_USE = 1000;
export const MAX_PER_THOUSAND = 30;

export function rising<T extends ShelfPlugin>(
  plugins: T[],
  growth: Map<string, Growth>,
  skip: Set<string>,
  n: number,
): { plugin: T; stars: number }[] {
  const out: { plugin: T; stars: number }[] = [];
  for (const p of plugins) {
    if (skip.has(p.slug) || !p.currentOk || !GOOD.has(p.grade)) continue;
    const use = p.inUse ?? 0;
    if (use < MIN_USE) continue;
    const g = growth.get(p.repo.toLowerCase());
    if (!g || g.stars <= 0 || g.downloads <= 0) continue;
    if (g.stars / (use / 1000) > MAX_PER_THOUSAND) continue;
    out.push({ plugin: p, stars: g.stars });
  }
  return out.sort((a, b) => b.stars - a.stars).slice(0, n);
}

/**
 * "New and catching on": repositories created in the last NEW_DAYS before `asOf` (ms), graded B or
 * better and working with the current Zotero, most used first.
 */
export const NEW_DAYS = 90;

export function newest<T extends ShelfPlugin>(plugins: T[], asOf: number, n: number): T[] {
  return plugins
    .filter(
      (p) =>
        p.currentOk &&
        GOOD.has(p.grade) &&
        p.inUse != null &&
        p.createdAt &&
        asOf - Date.parse(p.createdAt) < NEW_DAYS * 86_400_000,
    )
    .sort((a, b) => (b.inUse ?? 0) - (a.inUse ?? 0) || a.slug.localeCompare(b.slug, "en"))
    .slice(0, n);
}

/**
 * "Updated this week": plugins whose newest release came out in the last UPDATED_DAYS before
 * `asOf` (ms), most used first, leaving out `skip` (what the page already shows higher up). Each
 * needs a grade of B or better, a release that works with the current Zotero and at least MIN_USE
 * copies in use. The grade is always the newest release's, so the shelf shows how each new version
 * came out of our checks. Ranking by downloads would show the same thing less plainly: every copy
 * in use downloads an update, so a release is what moves downloads in a week.
 */
export const UPDATED_DAYS = 7;

export function updated<T extends ShelfPlugin & { releasedAt: string | null }>(
  plugins: T[],
  asOf: number,
  skip: Set<string>,
  n: number,
): T[] {
  return plugins
    .filter(
      (p) =>
        !skip.has(p.slug) &&
        p.currentOk &&
        GOOD.has(p.grade) &&
        (p.inUse ?? 0) >= MIN_USE &&
        p.releasedAt != null &&
        asOf - Date.parse(p.releasedAt) < UPDATED_DAYS * 86_400_000,
    )
    .sort((a, b) => (b.inUse ?? 0) - (a.inUse ?? 0) || a.slug.localeCompare(b.slug, "en"))
    .slice(0, n);
}
