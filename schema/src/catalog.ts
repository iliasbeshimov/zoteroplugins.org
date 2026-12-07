import { z } from "zod";
import { IsoDateTime, Sha256, Slug } from "./common.ts";

/**
 * data/generated/catalog.json: what the Zotero Atlas plugin reads, one row per listed plugin
 * with a release. Written by `atlas profile` (and `atlas catalog`), fetched by the plugin from
 * GitHub once a day. Everything here comes from the profiles; nothing is written by hand or by
 * an LLM except the summaries the site already shows.
 */

export const CatalogGrade = z.enum(["A+", "A", "B", "C", "–"]);

export const CatalogBuild = z.object({
  name: z.string().describe("The release file's name"),
  url: z.url().describe("The GitHub release asset"),
  sha256: Sha256.nullable().describe(
    "The file we analysed; the plugin installs only a file with this hash",
  ),
  supports: z
    .array(z.int().positive())
    .describe("Zotero majors its range covers, as Zotero applies it (its update file included)"),
  min: z
    .string()
    .nullable()
    .describe(
      "strict_min_version, compared the way Zotero does; its update file's when that raised the range",
    ),
  max: z
    .string()
    .nullable()
    .describe(
      "strict_max_version, or the higher one its update file's entry for this version gives (Zotero applies it on install)",
    ),
});

export const CatalogEntry = z.object({
  slug: Slug,
  name: z.string(),
  id: z.string().nullable().describe("The add-on ID Zotero knows the plugin by"),
  repo: z.url(),
  page: z.url().describe("The plugin's page on the site, with the full card"),
  summary: z.string().nullable(),
  jobs: z
    .array(z.string())
    .describe(
      "The site's job slugs (reading, citing, ai, …), main job first, as the site lists them",
    ),
  grade: CatalogGrade,
  because: z.string().describe("The card's 'because …' line, without 'because'"),
  version: z.string(),
  publishedAt: IsoDateTime.nullable(),
  supports: z
    .array(z.int().positive())
    .describe("Zotero majors the release works with; empty when Zotero won't install it"),
  current: z
    .object({
      zotero: z.string(),
      status: z.enum(["compatible", "incompatible", "unknown"]),
    })
    .nullable()
    .describe(
      "Whether the Zotero version current when the catalogue was written installs and runs it",
    ),
  file: CatalogBuild.nullable().describe("The build current Zotero installs"),
  builds: z.array(CatalogBuild).describe("The release's other builds, e.g. for an older Zotero"),
  update: z
    .object({
      version: z.string().nullable(),
      grade: CatalogGrade,
      sha256: Sha256.nullish().describe(
        "That file's SHA-256 once downloaded; absent in catalogues written before Atlas 1.0",
      ),
    })
    .nullable()
    .describe(
      "What the plugin's own update address offers today, when it's a different file from this one",
    ),
  blocked: z.string().nullable().describe("Why Zotero's official blocklist blocks this version"),
  tested: z
    .object({ zotero: z.string(), verdict: z.string() })
    .nullable()
    .describe("Our live test of this exact file"),
  needs: z.object({
    apiKey: z.enum(["none", "optional", "required", "unknown"]),
    services: z.array(z.string()).describe("AI services it can use"),
    localModel: z.boolean().describe("Can use a model on this computer"),
    launchesPrograms: z.boolean(),
  }),
  downloads: z.int().nonnegative().nullable(),
  stars: z.int().nonnegative().nullable(),
  maintenance: z.string(),
  lastReleaseAt: IsoDateTime.nullable(),
  docsChineseOnly: z.boolean(),
  previous: z
    .array(
      z.object({
        version: z.string(),
        grade: CatalogGrade.describe(
          "Its grade when we checked it (A at most: live tests are of the listed version)",
        ),
        file: CatalogBuild,
      }),
    )
    .optional()
    .describe(
      "Up to three earlier releases we analysed, newest first: what Atlas can go back to, and the grade an update is compared with. Absent in catalogues written before Atlas 1.0",
    ),
  ratings: z
    .object({
      count: z.int().nonnegative().describe("Published ratings of every version"),
      average: z.number().nullable(),
      version: z
        .object({ count: z.int().nonnegative(), average: z.number().nullable() })
        .nullable()
        .describe("Ratings of the version listed here"),
    })
    .nullish()
    .describe(
      "Published ratings from Zotero Atlas and zoteroplugins.org; never part of the grade. Absent in catalogues written before ratings",
    ),
  line: z
    .string()
    .optional()
    .describe(
      "One line for lists: the site's tagline, or the summary's first sentence. Absent in catalogues written before Atlas 1.3",
    ),
  icon: z
    .boolean()
    .optional()
    .describe(
      "The plugin's own icon is in the repository at site/public/icons/<slug>.png (96 px). Absent in catalogues written before Atlas 1.3",
    ),
  inUse: z
    .int()
    .nonnegative()
    .nullish()
    .describe(
      "About how many copies of Zotero have it, estimated from the census history like the site's 'in use'. Absent in catalogues written before Atlas 1.3",
    ),
  ask: z
    .array(z.string())
    .optional()
    .describe(
      "How people ask for it, in the words they type into a search box (data/search/phrases.json), for search. Absent when none are written, and in catalogues written before Atlas 1.3.1",
    ),
});

/** A plugin pack's task, with the plugin for it and fallbacks, best first. */
export const CatalogPackPick = z.object({
  task: z.string(),
  why: z.string(),
  ifYou: z.string().nullable(),
  plugins: z.array(Slug).describe("The plugin for the task, then fallbacks; listed slugs only"),
  or: z
    .object({ ifYou: z.string(), why: z.string(), plugins: z.array(Slug) })
    .nullable()
    .describe("A plugin for readers who work differently"),
});

/** The site's home-page shelves, for Zotero Atlas's Find plugins page. */
export const CatalogShelves = z.object({
  picks: z
    .array(
      z.object({
        slug: Slug,
        shot: z
          .string()
          .regex(/^shots\/[a-z0-9-]+\.(jpg|png)$/)
          .describe("The screenshot's path under site/public in the repository"),
        w: z.int().positive(),
        h: z.int().positive(),
        alt: z.string(),
        ours: z
          .literal(true)
          .optional()
          .describe(
            "Made by the people who run zoteroplugins.org: shown with a 'Made by us' label. Absent on everyone else's picks",
          ),
      }),
    )
    .describe("Chosen by hand, in order; a reader is shown the first few that fit"),
  rising: z
    .array(z.object({ slug: Slug, stars: z.int().positive() }))
    .describe(
      "Most new GitHub stars in the last six weeks, among plugins whose downloads grew too",
    ),
  new: z
    .array(z.object({ slug: Slug, since: IsoDateTime }))
    .describe("Repositories created in the last 90 days, B or better, most used first"),
  packs: z.array(
    z.object({
      slug: Slug,
      name: z.string(),
      who: z.string(),
      lead: z.string(),
      picks: z.array(CatalogPackPick),
    }),
  ),
});

export const Catalog = z.object({
  schemaVersion: z.literal(1),
  generatedAt: IsoDateTime,
  currentZotero: z
    .string()
    .describe("The Zotero version the grades and 'current' were computed for"),
  rulesVersion: z.string().nullable(),
  site: z.url(),
  shelves: CatalogShelves.optional().describe(
    "The site's home-page shelves. Absent in catalogues written before Atlas 1.3",
  ),
  plugins: z.array(CatalogEntry),
});

export type Catalog = z.infer<typeof Catalog>;
export type CatalogEntry = z.infer<typeof CatalogEntry>;
export type CatalogBuild = z.infer<typeof CatalogBuild>;
export type CatalogGrade = z.infer<typeof CatalogGrade>;
