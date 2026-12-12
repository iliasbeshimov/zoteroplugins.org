import { z } from "zod";

/**
 * data/articles/<slug>.json: a note at /notes/<slug>, a short piece for researchers built from the
 * catalogue's data (or a public dataset) and published by the articles routine in the private
 * outreach repository, which writes, checks and reviews it there first. The file is content only:
 * the page template (site/src/pages/notes/[slug].astro) is fixed, so a note can't change the site.
 *
 * Text fields are "inline text": plain words plus **bold** and [label](href) links, where href is a
 * path on this site ("/p/zoplicate") or an address on one of LINK_HOSTS. Nothing else is markup:
 * the page escapes the rest.
 */

/** Outside sites a note may link to: Zotero's own documentation and forum, and its data sources. */
export const ARTICLE_LINK_HOSTS = [
  "www.zotero.org",
  "zotero.org",
  "forums.zotero.org",
  "retractionwatch.com",
  "www.crossref.org",
  "citationstyles.org",
] as const;

/** The ten directions the notes come from (outreach repo, articles/directions.json). */
export const ARTICLE_DIRECTIONS = [
  "ai-and-your-papers",
  "safe-to-update",
  "library-guides",
  "zotero-already-does",
  "will-it-last",
  "your-writing-tool",
  "for-your-field",
  "researchers-asked",
  "styles-and-sites",
  "retractions",
] as const;

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a day, YYYY-MM-DD");
const Inline = z.string().min(1).max(1200);

const Paragraph = z.object({ type: z.literal("p"), text: Inline });
const List = z.object({
  type: z.literal("list"),
  ordered: z.boolean().default(false),
  items: z.array(Inline.max(400)).min(1).max(12),
});
const Bars = z
  .object({
    type: z.literal("bars"),
    caption: Inline.max(300),
    items: z
      .array(
        z.object({
          name: z.string().min(1).max(80),
          value: z.number().nonnegative(),
          /** The value as printed: "38%", "1,127". Defaults to the number. */
          text: z.string().max(20).optional(),
          /** A path on this site. */
          href: z
            .string()
            .regex(/^\/[^/]/, "a path on this site")
            .optional(),
          note: z.string().max(60).optional(),
        }),
      )
      .min(2)
      .max(15),
    /** Scale bars against this instead of the largest value (for shares of a whole). */
    max: z.number().positive().optional(),
  })
  .describe("Ranked horizontal bars, one series, largest first");
const Plugins = z
  .object({
    type: z.literal("plugins"),
    /** Catalogue slugs; each shows as a row with its current grade. */
    slugs: z
      .array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/))
      .min(1)
      .max(12),
  })
  .describe("Plugin rows, as on the guide pages: grade, name, what it does");
const Table = z.object({
  type: z.literal("table"),
  caption: Inline.max(300).optional(),
  head: z.array(z.string().min(1).max(60)).min(2).max(6),
  rows: z
    .array(z.array(Inline.max(200)).min(2).max(6))
    .min(1)
    .max(25),
});
const Note = z
  .object({ type: z.literal("note"), text: Inline.max(600) })
  .describe("A boxed aside, such as what Zotero already does on its own");

export const ArticleBlock = z.discriminatedUnion("type", [
  Paragraph,
  List,
  Bars,
  Plugins,
  Table,
  Note,
]);

export const Article = z
  .object({
    slug: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .max(80),
    /** The heading and the page title; the layout adds the site's name when it fits. */
    title: z.string().min(10).max(70),
    /** The search and share description. */
    description: z.string().min(50).max(160),
    direction: z.enum(ARTICLE_DIRECTIONS),
    publishedAt: Day,
    /** Set when the text changes after publishing. */
    updatedAt: Day.optional(),
    /** The day the numbers were taken. */
    dataAsOf: Day,
    /** The answer, in one to three paragraphs, right under the heading. */
    lead: z.array(Inline.max(700)).min(1).max(3),
    sections: z
      .array(
        z.object({
          heading: z.string().min(2).max(90),
          blocks: z.array(ArticleBlock).min(1).max(12),
        }),
      )
      .min(1)
      .max(8),
    /** How the numbers were counted, and from what: shown last, under "How we counted". */
    method: z.array(Inline.max(900)).min(1).max(5),
  })
  .strict();

export type Article = z.infer<typeof Article>;
export type ArticleBlock = z.infer<typeof ArticleBlock>;
