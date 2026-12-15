import { z } from "zod";
import { IsoDateTime, RepoKey, Slug } from "./common.ts";

/**
 * data/advisories.json: known security problems in plugin releases, or in what a plugin installs,
 * written when one is confirmed. Zotero Atlas fetches it every few hours (more often than the
 * catalogue) and warns people who have an affected version, holding updates to one. The site shows
 * an open advisory as a security alert on every listed plugin with its add-on ID. Short on
 * purpose: an advisory is for a problem serious enough to interrupt someone, not for a grade's
 * ordinary findings.
 *
 * Lifecycle: open (in `advisories`), then lifted: moved to `past` with `liftedAt`, which Atlas
 * ignores (it reads `advisories` only) and the site shows as a past alert for 90 days. The hourly
 * security watch (scripts/security) publishes, ticks, lifts and withdraws alerts on malicious
 * packages by its rules; a withdrawn alert, or one the owner takes down, leaves only its ID in
 * `retired`.
 */

/** A package on npm or PyPI, and the versions of it known to be malicious. */
export const AdvisoryPackage = z.object({
  ecosystem: z.enum(["npm", "pypi"]),
  name: z.string().min(1),
  versions: z
    .array(z.string().min(1))
    .min(1)
    .describe('The malicious versions; ["*"] when the registry took the whole package down'),
});

/**
 * How the watch job tells that a step towards lifting the alert has happened. Null on a step
 * the owner ticks by hand.
 */
export const AdvisoryCheck = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("registry-version-gone"),
      ecosystem: z.enum(["npm", "pypi"]),
      package: z.string().min(1),
      version: z.string().min(1),
    })
    .describe("Done when the registry no longer serves that version (removed or yanked)"),
  z
    .object({
      type: z.literal("registry-newer-clean"),
      ecosystem: z.enum(["npm", "pypi"]),
      package: z.string().min(1),
      after: z.string().min(1),
    })
    .describe("Done when a version newer than `after` is out and no malware check flags it"),
  z
    .object({
      type: z.literal("bad-versions-out"),
      ecosystem: z.enum(["npm", "pypi"]),
      package: z.string().min(1),
      versions: z.array(z.string().min(1)).min(1),
    })
    .describe(
      "Done when the registry serves none of the alert's bad versions of the package (removed, " +
        'yanked, or the package taken down) or OSV names a fixed version for each; ["*"]: when ' +
        "the registry has taken the package down",
    ),
  z
    .object({
      type: z.literal("newest-clean"),
      ecosystem: z.enum(["npm", "pypi"]),
      package: z.string().min(1),
    })
    .describe(
      "Done while the newest version the registry serves isn't a bad one and a malware check " +
        "found it clean",
    ),
  z
    .object({ type: z.literal("quiet-period"), hours: z.number().int().positive() })
    .describe(
      "Done when that many hours have passed since the last sign of trouble (a bad version's " +
        "upload, an OSV entry on one, a report opened after the alert), and since the alert",
    ),
  z
    .object({
      type: z.literal("repo-file-lacks"),
      repo: RepoKey,
      ref: z.string().min(1),
      path: z.string().min(1),
      pattern: z.string().min(1),
    })
    .describe("Done when the file at that branch or tag no longer contains the text (or is gone)"),
  z
    .object({ type: z.literal("repo-tag-gone"), repo: RepoKey, tag: z.string().min(1) })
    .describe("Done when the repository has neither that tag nor a release for it"),
  z
    .object({
      type: z.literal("image-tags-clean"),
      image: z.string().regex(/^ghcr\.io\/[a-z0-9._-]+\/[a-z0-9._/-]+$/),
      tags: z.array(z.string().min(1)).min(1),
      bad: z.array(z.string().regex(/^sha256:[0-9a-f]{64}$/)).min(1),
    })
    .describe(
      "Done when each of the container image's tags is gone or points at none of the bad builds " +
        "(digests), say rebuilt from clean code",
    ),
]);

export const AdvisoryStep = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  text: z.string().min(1).describe("What has to happen, as the alert's status list says it"),
  check: AdvisoryCheck.nullable(),
  doneAt: IsoDateTime.nullable().describe("When it was first seen done; null while waiting"),
});

export const Advisory = z.object({
  id: z
    .string()
    .regex(/^ZPA-\d{4}-\d{3}$/)
    .describe("ZPA-<year>-<number>, never reused"),
  addon: z.string().min(1).describe("The add-on ID Zotero knows the plugin by"),
  slug: Slug.nullable().describe("Its page on zoteroplugins.org, when it's listed"),
  name: z.string().min(1),
  affects: z
    .object({
      min: z.string().nullable().describe("The first affected version, or null for all before max"),
      max: z.string().nullable().describe("The last affected version, or null for every later one"),
    })
    .describe("Inclusive, compared the way Zotero compares versions"),
  severity: z
    .enum(["critical", "important"])
    .describe(
      "critical: a bar above the library until dealt with; important: one notice and the red dot",
    ),
  title: z
    .string()
    .min(1)
    .describe(
      "One line after '<name> <installed version>': what's wrong, e.g. 'uploads your library'",
    ),
  text: z.string().min(1).describe("What happens and what to do, in a sentence or two"),
  fixedIn: z.string().nullable().describe("The first version without the problem, if any"),
  url: z.url().describe("Where to read more: the plugin's card, or the developer's notice"),
  publishedAt: IsoDateTime,
  // The fields below are read by the site and the watch job; Zotero Atlas reads only those above.
  install: z
    .enum(["warned", "paused"])
    .default("warned")
    .describe(
      "paused: the plugin file itself is malicious, so the site and Atlas offer no install; " +
        "warned: the file is fine but something around it isn't, so install stays behind the alert",
    ),
  details: z
    .object({
      happened: z.string().min(1),
      affected: z.string().min(1).describe("Who is at risk"),
      todo: z.array(z.string().min(1)).min(1).describe("What to do, in order"),
    })
    .optional()
    .describe("The alert box on the plugin's page; without it the page shows `text`"),
  packages: z
    .array(AdvisoryPackage)
    .default([])
    .describe("Malicious package versions behind the alert"),
  freeze: z
    .array(z.object({ repo: RepoKey, after: IsoDateTime }))
    .default([])
    .describe(
      "While open, the census ignores these repositories' releases published after `after`, " +
        "so the catalogue keeps listing the last release from before the incident",
    ),
  steps: z.array(AdvisoryStep).default([]).describe("What we're waiting for before lifting it"),
  sources: z.array(z.object({ label: z.string().min(1), url: z.url() })).default([]),
  liftedAt: IsoDateTime.optional().describe("Set when it moves to `past`"),
});

export const Advisories = z.object({
  schemaVersion: z.literal(1),
  updatedAt: IsoDateTime,
  advisories: z.array(Advisory).describe("Open: Atlas warns and holds; the site shows the alert"),
  past: z
    .array(Advisory.extend({ liftedAt: IsoDateTime }))
    .default([])
    .describe("Lifted: Atlas ignores them; the site shows a past-alert line for 90 days"),
  retired: z
    .array(z.string().regex(/^ZPA-\d{4}-\d{3}$/))
    .default([])
    .describe(
      "IDs of alerts withdrawn or taken down, kept so they're never used again (Zotero Atlas " +
        "remembers a closed bar by its alert's ID)",
    ),
  dismissed: z
    .array(
      z.object({
        addon: z.string().min(1),
        ecosystem: z.enum(["npm", "pypi"]),
        package: z.string().min(1),
        versions: z.array(z.string().min(1)).min(1),
        at: IsoDateTime,
      }),
    )
    .default([])
    .describe(
      "Alerts the owner took down: the watch doesn't publish them again for these versions",
    ),
});

export type Advisory = z.infer<typeof Advisory>;
export type AdvisoryCheck = z.infer<typeof AdvisoryCheck>;
export type Advisories = z.infer<typeof Advisories>;

/** The open advisories that cover a plugin's add-on ID. */
export function openAdvisoriesFor(doc: Advisories, addonId: string): Advisory[] {
  return doc.advisories.filter((a) => a.addon === addonId);
}
