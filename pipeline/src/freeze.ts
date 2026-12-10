import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Advisories } from "@atlas/schema";
import { paths } from "./paths.ts";

/**
 * Advisory freezes. While someone else controls a developer's account, every choice of "the
 * release to install" keeps to the last release from before the incident instead of whatever the
 * account publishes next: the census's release, the profile's file (also one its update address
 * serves), the catalogue's file and its previous releases.
 */

/** owner/name in lower case → the time after which that repository's releases are ignored. */
export type Freezes = ReadonlyMap<string, string>;

/** The freezes open advisories set (data/advisories.json); the earliest time per repository. */
export async function loadFreezes(
  file = join(paths.root, "data", "advisories.json"),
): Promise<Map<string, string>> {
  const doc = Advisories.parse(JSON.parse(await readFile(file, "utf8")));
  const out = new Map<string, string>();
  for (const a of doc.advisories)
    for (const f of a.freeze) {
      const repo = f.repo.toLowerCase();
      const was = out.get(repo);
      if (!was || Date.parse(f.after) < Date.parse(was)) out.set(repo, f.after);
    }
  return out;
}

/** The freeze time for a repository, in any case. */
export function freezeOf(
  freezes: Freezes | undefined,
  repo: string | null | undefined,
): string | undefined {
  return repo ? freezes?.get(repo.toLowerCase()) : undefined;
}

/** A release published after the freeze time, or at a time nobody knows while one is set. */
export function frozenOut(
  publishedAt: string | null | undefined,
  after: string | undefined,
): boolean {
  if (!after) return false;
  const t = publishedAt ? Date.parse(publishedAt) : Number.NaN;
  return !(t <= Date.parse(after));
}

/** The releases a freeze leaves to pick from: none published after its time. */
export function unfrozen<T extends { publishedAt: string | null }>(
  releases: T[],
  after: string | undefined,
): T[] {
  return after ? releases.filter((r) => !frozenOut(r.publishedAt, after)) : releases;
}
