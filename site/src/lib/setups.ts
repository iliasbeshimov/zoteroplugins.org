import { bySlug, CURRENT_ZOTERO_MAJOR, type Plugin, workingVersions } from "./atlas.ts";
import { similarPlugins } from "./similar.ts";

/**
 * Setup pages (/setups/<slug>): the Zotero plugins and settings one person published in a post or
 * video, each checked against the catalogue. Unlisted: noindex, out of the sitemap and linked from
 * nowhere on the site; each page credits and links the post it's built from. Names are as the post
 * signs them, settings are quoted from it, and nothing here is anyone's own words but theirs.
 */
export interface SetupRow {
  /** The plugin's catalogue slug. */
  slug: string;
  /** The name the post uses, when it isn't the catalogue's. */
  as?: string;
  /** The post lists it as optional. */
  optional?: boolean;
  /** A line of ours under the row, for something the grade and versions don't say. */
  note?: string;
}

export interface SetupSetting {
  /** The plugin it belongs to (a slug from the setup's rows), or null for Zotero's own settings. */
  plugin: string | null;
  /** Where the setting is, in the post's words or Zotero's menus. */
  where: string;
  /** The value, quoted from the post. */
  value: string;
  /** Show the value as code: a formula or template to copy. */
  code?: boolean;
}

export interface Setup {
  slug: string;
  /** As the post or its site signs it. */
  name: string;
  /** The post's or video's title. */
  title: string;
  url: string;
  kind: "post" | "video";
  /** Where in the post the plugins are, for the page's first line: "in" (the default), "named in the description of" a video. */
  scope?: string;
  /** As printed: YYYY-MM-DD, or null when the page shows none. */
  date: string | null;
  updated?: string;
  plugins: SetupRow[];
  /** Plugins the post names that we don't link: download sources we leave out. */
  leftOut?: { name: string; optional?: boolean; why: string }[];
  /** Other tools the post uses that have an open security alert in the catalogue. */
  alerts?: { name: string; slug: string; note: string }[];
  settings?: SetupSetting[];
}

const SHADOW = "it downloads papers from Sci-Hub, so we don't link it.";

export const SETUPS: Setup[] = [
  {
    slug: "maple60",
    name: "Maple60",
    title: "A Summary of Zotero Plugins I Use",
    url: "https://maple60.github.io/en/posts/2026-01-25-zotero-plugins/index.html",
    kind: "post",
    date: "2026-01-25",
    plugins: [
      { slug: "zotero-better-bibtex" },
      { slug: "zotero-style" },
      { slug: "zotero-pdf-translate" },
      { slug: "zotcard" },
      { slug: "zotero-attanger" },
      { slug: "zotero-reading-list" },
      { slug: "zotseek", as: "ZotSeek" },
    ],
  },
  {
    slug: "jack-chou",
    name: "Jack Chou",
    title: "My Zotero: Configuration and Core Plugins",
    url: "https://jackchou00.com/en/posts/zotero-workflow-and-philosophy/",
    kind: "post",
    date: "2025-09-13",
    plugins: [
      { slug: "zotero-addons" },
      { slug: "zotero-pdf-translate" },
      { slug: "zotero-format-metadata" },
      { slug: "jasminum" },
      { slug: "bionic-for-zotero" },
      { slug: "zotero-gpt" },
    ],
    leftOut: [{ name: "Sci PDF", why: SHADOW }],
  },
  {
    slug: "rui-wang",
    name: "Rui Wang",
    title: "Pairing Zotero with Claude, Codex, and NotebookLM",
    url: "https://wangru25.github.io/blog/2026/zotero/",
    kind: "post",
    date: "2026-04-28",
    updated: "2026-08-11",
    plugins: [
      { slug: "zotero-addons", as: "Zotero Add-on Market" },
      { slug: "zotero-better-bibtex", as: "Better BibTeX" },
      { slug: "zotero-better-notes", as: "Better Notes" },
      { slug: "zotero-style" },
      { slug: "zotero-attanger", as: "Attanger" },
      { slug: "zotero-actions-tags", optional: true },
      {
        slug: "zotero-shortdoi--bwiernik",
        as: "DOI Manager",
        optional: true,
        note: "The post links the Zotero Chinese plugin list for it, which lists this one, the original DOI Manager.",
      },
      { slug: "zotero-pdf-preview", optional: true },
      { slug: "zotero-pdf-translate", as: "Translate", optional: true },
      { slug: "zutilo", optional: true },
    ],
    leftOut: [{ name: "Sci-PDF", optional: true, why: SHADOW }],
    alerts: [
      {
        name: "zotero-mcp",
        slug: "zotero-mcp--54yyyu",
        note: "The post uses zotero-mcp with Claude and Codex. A hacked zotero-mcp-server 0.18.1 was published on 10 December 2026; 0.18.0 is the last clean release.",
      },
    ],
    settings: [
      {
        plugin: "zotero-better-bibtex",
        where: "Citation key formula",
        value: "auth.lower + year + shorttitle(1, 1).lower",
        code: true,
      },
      {
        plugin: "zotero-better-bibtex",
        where: "Fields to omit in export",
        value:
          "abstract,urldate,keywords,file,url,copyright,month,language,note,annotation,lccn,langid",
        code: true,
      },
      { plugin: null, where: "Export › Item Format", value: "Better BibTeX" },
      {
        plugin: null,
        where: "Sync › File Syncing",
        value:
          "uncheck both file-sync options if you don’t want to sync files through Zotero storage",
      },
      {
        plugin: "zotero-attanger",
        where: "Sync directory",
        value: "I set the sync directory to my Dropbox Folder.",
      },
    ],
  },
  {
    slug: "leonardo-silva",
    name: "Leonardo Silva",
    title: "Zotero setup",
    url: "https://www.lsilvam.xyz/posts/zoterosetupv7/",
    kind: "post",
    date: "2025-05-04",
    updated: "2026-09-27",
    plugins: [
      { slug: "zotmoov", as: "Zotmoov" },
      { slug: "zotero-better-bibtex", as: "BetterBibTex" },
      { slug: "zutilo", as: "zutilo" },
      {
        slug: "zotero-shortdoi--bwiernik",
        as: "doimanager",
        note: "The post links bwiernik/zotero-shortdoi, the original DOI Manager.",
      },
    ],
    settings: [
      {
        plugin: null,
        where: "Settings › General",
        value: "☑ Rename linked files > Customize Filename format > citationKey (in curly braces)",
      },
      { plugin: null, where: "Settings › General › Show tabs as", value: "Creator-Year-Title" },
      {
        plugin: "zotero-better-bibtex",
        where: "Citation Key formula",
        value: "auth+year",
        code: true,
      },
      {
        plugin: "zotero-better-bibtex",
        where: "File › Export Library",
        value: "select the Format to be Better CSL JSON; check Keep updated",
      },
    ],
  },
  {
    slug: "benjamin-buettner",
    name: "Benjamin Buettner",
    title: "Useful plugins (Learn about Zotero)",
    url: "https://b-benja.github.io/Bens_Zotero/useful-plugins/",
    kind: "post",
    date: null,
    plugins: [
      { slug: "zotfile" },
      { slug: "zotero-better-bibtex" },
      { slug: "zotero-night" },
      { slug: "zotero-auto-index", as: "zotero-auto-index" },
      { slug: "zotero-date-from-last-modified", as: "zotero-date-from-last-modified" },
      {
        slug: "zotero-shortdoi--bwiernik",
        as: "Zotero DOI Manager",
        note: "The page links bwiernik/zotero-shortdoi, the original DOI Manager.",
      },
      { slug: "zotero-scholar-citations--beloglazov", as: "Zotero Scholar Citations" },
      { slug: "zotero-storage-scanner", as: "Zotero Storage Scanner" },
    ],
    settings: [
      {
        plugin: "zotfile",
        where: "Location of Files",
        value:
          "Change to Custom Location and use the same path as for Links Attachment Base Directory",
      },
      {
        plugin: "zotfile",
        where: "Format for all Item Types except Patents",
        value: "{%a_}{%y_}{%t}",
        code: true,
      },
    ],
  },
  {
    slug: "gunnar-voet",
    name: "Gunnar Voet",
    title: "Publication Management with Zotero",
    url: "https://gunnarvoet.net/post/zotero/",
    kind: "post",
    date: "2023-06-22",
    plugins: [{ slug: "zotfile" }, { slug: "zotero-better-bibtex", as: "Better BibTex" }],
    settings: [
      {
        plugin: "zotero-better-bibtex",
        where: "Citation keys",
        value: "author1yy, author1author2yy, and author1etalyy depending on the number of authors",
      },
      {
        plugin: "zotero-better-bibtex",
        where: "Export Library",
        value: "select Better BibTex and check the Keep updated and Background export options",
      },
    ],
  },
  {
    slug: "hendrik-erz",
    name: "Hendrik Erz",
    title: "How I work, Part IV: Reference Management & Reading Literature",
    url: "https://www.hendrik-erz.de/post/how-i-work-part-iv-reference-management-reading-literature",
    kind: "post",
    date: "2021-03-26",
    updated: "2024-11-22",
    plugins: [{ slug: "zotmoov" }, { slug: "zotero-better-bibtex", as: "BetterBibTex" }],
    settings: [
      {
        plugin: "zotero-better-bibtex",
        where: "Automatic export",
        value: "auto-exporting my library to CSL JSON",
      },
      { plugin: null, where: "A collection for new papers", value: "@INBOX", code: true },
    ],
  },
  {
    slug: "nanami-kubota",
    name: "Nanami Kubota",
    title: "Managing papers and notes: Zotero-Obsidian pipeline",
    url: "https://www.nanamikubota.com/tutorials/ref_manager",
    kind: "post",
    date: null,
    updated: "2025-09-03",
    plugins: [
      {
        slug: "zotero-better-bibtex",
        as: "Better BibTex for Zotero v6.7.225",
        note: "v6.7.225 declares Zotero 6 and 7 only; Zotero 8 and later need a newer release, like the one linked here.",
      },
      {
        slug: "zotero-shortdoi--bwiernik",
        as: "DOI Manager v1.5.0",
        note: "1.5.0 is the newest release of the original DOI Manager, which declares Zotero 6 and 7.",
      },
    ],
  },
  {
    slug: "bryan-jenks",
    name: "Bryan Jenks",
    title: "Comprehensive Obsidian & Zotero Workflow For Zettelkasten & Evergreen Notes",
    url: "https://www.youtube.com/watch?v=_Fjhad-Z61o",
    kind: "video",
    scope: "named in the description of",
    date: "2020-11-23",
    plugins: [{ slug: "zotfile" }, { slug: "zotero-mdnotes", as: "MDNotes" }],
  },
  {
    slug: "bavish-kulur",
    name: "Bavish Kulur",
    title: "Zotero Tips and Tricks",
    url: "https://bavishhh.github.io/blog/2025/zotero-tips",
    kind: "post",
    date: "2025-12-25",
    plugins: [
      { slug: "zotmoov", as: "zotmoov" },
      { slug: "zutilo", as: "Zutilo" },
      { slug: "zotero-actions-tags", as: "zotero-actions-tags" },
      { slug: "zotero-plugins", as: "ZoteroPreview" },
    ],
    settings: [
      {
        plugin: "zutilo",
        where: "To fix attachment paths after moving computers",
        value: "Enable the “Modify Attachments” option in Zutilo settings",
      },
      {
        plugin: "zotero-actions-tags",
        where: "An action",
        value: "automatically add an unread tag to every new item",
      },
      {
        plugin: null,
        where: "Settings › General › Miscellaneous, unchecked",
        value: "“Automatically tag items with keywords and subject headings.”",
      },
    ],
  },
  {
    slug: "paul-stewens",
    name: "Paul P. Stewens",
    title: "Using Citation Keys for Personal Knowledge Management",
    url: "https://paul-stewens.com/blog/2024/citation-keys/",
    kind: "post",
    date: "2024-12-21",
    plugins: [
      { slug: "zotero-better-bibtex", as: "BetterBibTex" },
      { slug: "zotfile", as: "Zotfile" },
    ],
    settings: [
      {
        plugin: "zotero-better-bibtex",
        where: "Citation key formula",
        value: "zotero.clean",
        code: true,
      },
      {
        plugin: "zotero-better-bibtex",
        where: "Automatic export",
        value:
          "My full library gets exported every time I change something, to a folder within my Obsidian vault.",
      },
      {
        plugin: "zotfile",
        where: "Format for all Item Types except Patents",
        value: "{%b}",
        code: true,
      },
    ],
  },
  {
    slug: "chenzi-xu",
    name: "Chenzi Xu",
    title: "Let's talk about reference management and Zotero",
    url: "https://chenzixu.rbind.io/resources/4researchskill/bibliography1",
    kind: "post",
    scope: "in the Zotero 7 section of",
    date: null,
    updated: "2024-11-01",
    plugins: [
      { slug: "zotero-better-bibtex", as: "Better BibTex" },
      { slug: "zotero-reference", as: "Zotero Reference" },
      { slug: "zotero-style", as: "Zotero Style (Ethereal Style)" },
      { slug: "zotcard" },
      { slug: "zotero-gpt", as: "Zotero GPT" },
      { slug: "zotero-attanger" },
    ],
    settings: [
      {
        plugin: "zotero-better-bibtex",
        where: "Export",
        value: "Checking the Keep updated option will register the export for automation",
      },
    ],
  },
  {
    slug: "federico-tartarini",
    name: "Federico Tartarini",
    title: "How to Sync Zotero Across Computers for Free (Unlimited Storage)",
    url: "https://www.youtube.com/watch?v=ZAXV-z57rzo",
    kind: "video",
    scope: "named in the description of",
    date: "2026-04-16",
    plugins: [{ slug: "zotmoov", as: "Zotmoov" }, { slug: "zotero-better-bibtex" }],
    settings: [
      {
        plugin: null,
        where: "The template in the video's description",
        value:
          '{{ if citationKey }}{{ citationKey }}{{ else }}{{ authors max="1" name="family" case="lower" }}_{{ title case="lower" replaceFrom="[^\\w].*" replaceTo="" }}_{{ year }}{{ endif }}',
        code: true,
      },
    ],
  },
  {
    slug: "lauren-obrien",
    name: "Lauren O’Brien",
    title: "Research Notes Setup 2023",
    url: "https://obrl-soil.github.io/posts/2023-03-28_obsidian-setup-2023/",
    kind: "post",
    date: "2023-03-28",
    plugins: [
      { slug: "zotfile", as: "Zotfile" },
      { slug: "zotero-better-bibtex", as: "Better Bibtex" },
      { slug: "zutilo", as: "Zutilo" },
      { slug: "scite-zotero-plugin", as: "Scite" },
      { slug: "zotero-mdnotes", as: "Mdnotes", note: "The post says it's not currently used." },
    ],
    settings: [
      { plugin: "zotfile", where: "Location of Files", value: "Custom Location" },
      { plugin: "zotfile", where: "Renaming template", value: "{%a}_{%y}_{%t}", code: true },
      {
        plugin: "zotfile",
        where: "Ticked",
        value: "“change to lower case”, “truncate title after . or : or ?”",
      },
      { plugin: "zotfile", where: "Maximum length of title", value: "160" },
      { plugin: "zotfile", where: "Maximum number of authors", value: "1" },
      {
        plugin: "zotero-better-bibtex",
        where: "Automatic export",
        value: "“When Idle”, delayed for 60 seconds",
      },
      { plugin: "zotero-better-bibtex", where: "Export format", value: "Better Bibtex" },
    ],
  },
  {
    slug: "jewel-johnson",
    name: "Jewel Johnson",
    title: "Using Obsidian as a note-taking software for academic purposes",
    url: "https://sciquest.netlify.app/posts/obsidian_zotero/",
    kind: "post",
    date: "2022-11-08",
    updated: "2023-04-16",
    plugins: [
      {
        slug: "zotero-better-bibtex",
        note: "The post links zotero-better-bibtex-6.7.36.xpi, which declares Zotero 6 only; Zotero 7 and later need a newer release, like the one linked here.",
      },
    ],
    settings: [
      {
        plugin: "zotero-better-bibtex",
        where: "Citation key format",
        value: "authEtal2+year",
        code: true,
      },
      {
        plugin: "zotero-better-bibtex",
        where: "Export library",
        value: "select ‘Better BibLaTeX’ from the format option. Check the ‘Keep updated’ option",
      },
    ],
  },
];

/** What Zotero itself now does instead, for plugins whose job it took over (Zotero 7's release notes). */
const BUILT_IN: Record<string, { what: string; since: number; url: string }> = {
  zotfile: {
    what: "Customizable file renaming: Zotero renames attachment files by rules you write",
    since: 7,
    url: "https://www.zotero.org/blog/zotero-7/",
  },
  "zotero-night": { what: "Dark mode", since: 7, url: "https://www.zotero.org/blog/zotero-7/" },
};

export interface SetupPlugin {
  row: SetupRow;
  p: Plugin;
  /** It installs and runs on the current Zotero. */
  works: boolean;
  /** Its newest file declares the next Zotero major (or any). */
  next: boolean;
  /** Zotero Atlas can install it from here: what a plugin page offers Atlas for. */
  atlas: boolean;
  /** For one that doesn't work: what Zotero does itself, and plugins that do the job now. */
  instead: {
    builtIn: { what: string; since: number; url: string } | null;
    plugins: Plugin[];
  } | null;
}

export const setupPath = (s: Setup) => `/setups/${s.slug}`;

const RECOMMENDED = new Set(["A+", "A", "B"]);

/** The catalogue's plugin for each row, checked; throws on a slug the catalogue doesn't have. */
export function resolveSetup(s: Setup): SetupPlugin[] {
  const by = bySlug();
  const cur = CURRENT_ZOTERO_MAJOR();
  return s.plugins.map((row) => {
    const p = by[row.slug];
    if (!p) throw new Error(`setup ${s.slug}: no plugin "${row.slug}" in the catalogue`);
    const works = p.currentOk && !!p.installUrl && !p.removed && !p.retired && !p.banner;
    const next =
      p.declaredMax === "any" || (typeof p.declaredMax === "number" && p.declaredMax > cur);
    const atlas = works && !p.alert && !p.hidden && RECOMMENDED.has(p.grade);
    let instead: SetupPlugin["instead"] = null;
    if (!works) {
      const named = p.useInstead
        ? p.useInstead.plugins.map((x) => by[x.slug]).filter((x): x is Plugin => !!x)
        : [...workingVersions(p, 2).map((w) => w.p), ...similarPlugins(p, 3).shown.map((x) => x.p)];
      const seen = new Set<string>();
      const plugins = named
        .filter((x) => x.currentOk && !seen.has(x.slug) && seen.add(x.slug))
        .slice(0, 2);
      instead = { builtIn: BUILT_IN[p.slug] ?? p.useInstead?.builtIn ?? null, plugins };
    }
    return { row, p, works, next, atlas, instead };
  });
}

/**
 * The plugin Zotero Atlas's download is named for, so Atlas installs it first: the first it can
 * install, other than another plugin installer (Add-on Market).
 */
export const handoffSlug = (rows: SetupPlugin[]) =>
  rows.find((r) => r.atlas && r.p.slug !== "zotero-addons")?.p.slug ?? null;

export const setupBySlug = (slug: string) => SETUPS.find((s) => s.slug === slug) ?? null;
