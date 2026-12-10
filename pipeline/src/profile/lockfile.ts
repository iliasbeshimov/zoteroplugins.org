import { join } from "node:path";
import type { Analysis } from "@atlas/schema";
import { DiskCache, fetchWithRetry } from "../net/http.ts";
import {
  LOCKFILES,
  type LockfileName,
  lockfileVersions,
  versionFields,
} from "../scan/libversions.ts";

type Libraries = Analysis["transparency"]["vendoredLibraries"];

/**
 * The bundled libraries' versions from the lockfile in the plugin's repository at the release's
 * tag: the exact versions the build resolved. Only for libraries the file shows were bundled from
 * node_modules or whose code matched their release; a copy kept in the plugin's own folders
 * (lib/jquery.min.js) needn't be the version its package.json lists.
 */
const LOCKFILE_EVIDENCE = new Set(["package-json", "hash"]);

/** Package → versions from every lockfile at the tag; null when it has none, or we can't tell. */
export type LockfileRead = (repo: string, tag: string) => Promise<Map<string, Set<string>> | null>;

/** `refs/tags/<tag>` with each segment escaped, so a tag with a slash can't be read as a path. */
export const rawLockfileUrl = (repo: string, tag: string, file: LockfileName) =>
  `https://raw.githubusercontent.com/${repo}/refs/tags/${tag
    .split("/")
    .map(encodeURIComponent)
    .join("/")}/${file}`;

/**
 * Reads lockfiles from raw.githubusercontent.com (not the API's rate limit), keeping what each
 * repo and tag resolves in the cache: a tag's files don't change. Offline, only the cache.
 */
export function lockfileReader(opts: {
  cacheDir: string;
  userAgent: string;
  token?: string | undefined;
  offline: boolean;
  fetch?: typeof fetchWithRetry;
}): LockfileRead {
  const cache = new DiskCache(join(opts.cacheDir, "lockfiles"));
  const get = opts.fetch ?? fetchWithRetry;
  return async (repo, tag) => {
    const key = `${repo.toLowerCase()}@${tag}`;
    const cached = await cache.get<Record<string, string[]> | null>(key);
    if (cached !== undefined) return cached ? toMap(cached) : null;
    if (opts.offline) return null;
    const merged = new Map<string, Set<string>>();
    let found = false;
    for (const file of LOCKFILES) {
      let text: string | null;
      try {
        text = await fetchText(get, rawLockfileUrl(repo, tag, file), opts.userAgent, opts.token);
      } catch {
        // Unreachable or unexpected: say nothing and don't remember it, so a later run asks again.
        return null;
      }
      if (text === null) continue;
      found = true;
      for (const [name, vs] of lockfileVersions(file, text)) {
        const set = merged.get(name) ?? new Set<string>();
        for (const v of vs) set.add(v);
        merged.set(name, set);
      }
    }
    await cache.set(key, found ? fromMap(merged) : null);
    return found ? merged : null;
  };
}

/** The file's text; null when the tag has no such file; throws on anything else. */
async function fetchText(
  get: typeof fetchWithRetry,
  url: string,
  userAgent: string,
  token: string | undefined,
): Promise<string | null> {
  const res = await get(url, {
    headers: { "user-agent": userAgent, ...(token ? { authorization: `token ${token}` } : {}) },
  });
  if (res.status === 404) {
    await res.body?.cancel();
    return null;
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`${url}: HTTP ${res.status}`);
  }
  return res.text();
}

const toMap = (r: Record<string, string[]>) =>
  new Map(Object.entries(r).map(([k, v]) => [k, new Set(v)]));
const fromMap = (m: Map<string, Set<string>>) =>
  Object.fromEntries([...m].map(([k, v]) => [k, [...v].sort()]));

/** Whether a library still wants a version the lockfile could give (none yet, or a weaker one). */
const wantsLockfile = (lib: Libraries[number]) =>
  LOCKFILE_EVIDENCE.has(lib.identifiedBy) &&
  ((!lib.version && !lib.versions) || lib.versionFrom === "source-map");

const withoutVersion = (lib: Libraries[number]) => {
  const { version: _v, versions: _vs, versionFrom: _f, copies: _c, ...rest } = lib;
  return rest;
};

/**
 * The libraries with the lockfile's versions where the file named none. `previous` is the same
 * file's earlier analysis: an offline rebuild keeps what an online run read.
 */
export function applyLockfile(
  libs: Libraries,
  lock: Map<string, Set<string>> | null,
  previous: Libraries | null = null,
): Libraries {
  return libs.map((lib) => {
    if (!wantsLockfile(lib)) return lib;
    const vs = lock?.get(lib.name);
    if (vs?.size) return { ...withoutVersion(lib), ...versionFields([...vs], "lockfile") };
    const before = previous?.find((p) => p.name === lib.name && p.versionFrom === "lockfile");
    if (before) {
      const { version, versions, versionFrom } = before;
      return {
        ...withoutVersion(lib),
        ...(version ? { version } : {}),
        ...(versions ? { versions } : {}),
        ...(versionFrom ? { versionFrom } : {}),
      };
    }
    return lib;
  });
}

/** The analysis with lockfile versions added, when its libraries need any. */
export async function withLockfileVersions(
  analysis: Analysis,
  repo: string,
  tag: string | null | undefined,
  previous: Analysis | null,
  read: LockfileRead,
): Promise<Analysis> {
  const libs = analysis.transparency.vendoredLibraries;
  if (!libs.some(wantsLockfile)) return analysis;
  const lock = tag && /^[\w.-]+\/[\w.-]+$/.test(repo) ? await read(repo, tag) : null;
  const next = applyLockfile(libs, lock, previous?.transparency.vendoredLibraries ?? null);
  return { ...analysis, transparency: { ...analysis.transparency, vendoredLibraries: next } };
}
