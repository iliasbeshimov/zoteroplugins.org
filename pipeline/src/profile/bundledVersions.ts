import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Analysis, Release } from "@atlas/schema";
import { loadConfig } from "../config.ts";
import { loadLibraryIndex } from "../libs/index.ts";
import { fetchWithRetry } from "../net/http.ts";
import { paths } from "../paths.ts";
import { analyzeXpi, developerHints, UNNAMED_LIBRARY } from "../scan/analyze.ts";
import { loadHostTable } from "../scan/hosts.ts";
import { unzip } from "../scan/run.ts";
import { lockfileReader, withLockfileVersions } from "./lockfile.ts";

type Libraries = Analysis["transparency"]["vendoredLibraries"];

/**
 * Fills in the bundled libraries' versions on the stored release documents of every plugin's
 * current release (hidden ones too), without re-running the rest of the analysis: the scanner reads the
 * cached file again and only `version`, `versions` and `versionFrom` are copied over (and a library
 * found only by code its file never names is dropped, its findings naming it generically), then the
 * lockfile at the release's tag fills what the file doesn't say. Nothing else in a document
 * changes, so no grade moves.
 */
export async function backfillLibraryVersions(opts: {
  plugin?: string;
  limit?: number;
  offline: boolean;
  dryRun: boolean;
  log?: (msg: string) => void;
}): Promise<{ changed: number; releases: number; missingFile: number }> {
  const log = opts.log ?? console.log;
  const config = loadConfig();
  const table = await loadHostTable();
  const libraries = loadLibraryIndex();
  const read = lockfileReader({
    cacheDir: config.cacheDir,
    userAgent: config.userAgent,
    token: config.githubToken,
    offline: opts.offline,
  });
  // Every profile, hidden ones too: catalog.json lists only the plugins shown by default.
  let slugs = (await readdir(paths.generated, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && (!opts.plugin || d.name === opts.plugin))
    .map((d) => d.name)
    .sort();
  if (opts.limit) slugs = slugs.slice(0, opts.limit);

  const work: { file: string; doc: Release; addon: string | null }[] = [];
  for (const slug of slugs) {
    const found = await currentRelease(slug);
    if (found?.doc.analysis?.transparency.vendoredLibraries.length)
      work.push({ ...found, addon: found.doc.manifest?.addonId ?? null });
  }
  log(`${work.length} current releases bundle libraries`);

  let changed = 0;
  let missingFile = 0;
  // One file in memory at a time: some bundles are 10 MB of code.
  for (const w of work) {
    const analysis = w.doc.analysis as Analysis;
    let libs = analysis.transparency.vendoredLibraries;
    const bytes = await blob(w.doc, config.cacheDir, opts.offline);
    if (bytes) {
      const fresh = analyzeXpi({
        slug: w.doc.slug,
        sha256: w.doc.asset.sha256,
        entries: await unzip(bytes),
        table,
        analyzedAt: analysis.analyzedAt,
        developer: developerHints(w.doc.repo, w.addon, null),
        libraries,
      }).analysis.transparency.vendoredLibraries;
      libs = transplant(libs, fresh);
    } else missingFile++;
    const kept = new Set(libs.map((l) => l.name));
    const dropped = new Set(
      analysis.transparency.vendoredLibraries.map((l) => l.name).filter((n) => !kept.has(n)),
    );
    const next = await withLockfileVersions(
      relabel(
        { ...analysis, transparency: { ...analysis.transparency, vendoredLibraries: libs } },
        dropped,
      ),
      w.doc.repo,
      w.doc.tag,
      analysis,
      read,
    );
    if (JSON.stringify(next) === JSON.stringify(analysis)) continue;
    changed++;
    if (!opts.dryRun)
      await writeFile(w.file, `${JSON.stringify({ ...w.doc, analysis: next }, null, 1)}\n`);
  }
  log(
    `${changed} release documents ${opts.dryRun ? "would change" : "updated"}; ` +
      `${missingFile} release files not in the cache${opts.offline ? "" : " or unreachable"}`,
  );
  return { changed, releases: work.length, missingFile };
}

/** The stored document of the release a plugin's card is for. */
async function currentRelease(slug: string): Promise<{ file: string; doc: Release } | null> {
  let profile: { install?: { releaseFile?: string | null } | null };
  try {
    profile = JSON.parse(await readFile(join(paths.generated, slug, "profile.json"), "utf8"));
  } catch {
    return null;
  }
  const rel = profile.install?.releaseFile;
  if (!rel) return null;
  const file = join(paths.generated, rel);
  try {
    return { file, doc: JSON.parse(await readFile(file, "utf8")) as Release };
  } catch {
    return null;
  }
}

/**
 * The stored libraries with the version fields a fresh read of the same file gives. A library
 * found only by its code that the fresh read no longer lists (the file never names it) goes.
 */
export function transplant(stored: Libraries, fresh: Libraries): Libraries {
  const byName = new Map(fresh.map((l) => [l.name, l]));
  return stored
    .filter((lib) => lib.identifiedBy !== "hash" || byName.has(lib.name))
    .map((lib) => {
      const { version: _v, versions: _vs, versionFrom: _f, copies: _c, ...rest } = lib;
      const f = byName.get(lib.name);
      return {
        ...rest,
        ...(f?.version ? { version: f.version } : {}),
        ...(f?.versions ? { versions: f.versions } : {}),
        ...(f?.versionFrom ? { versionFrom: f.versionFrom } : {}),
        ...(f?.copies ? { copies: f.copies } : {}),
      };
    });
}

/**
 * The findings' library names with the libraries a release no longer lists named generically: the
 * code is still a library's (inVendoredCode stays), only not one the file names.
 */
export function relabel(analysis: Analysis, dropped: Set<string>): Analysis {
  if (!dropped.size) return analysis;
  const fix = <T extends { libraries?: string[] }>(x: T): T =>
    x.libraries?.some((l) => dropped.has(l))
      ? {
          ...x,
          libraries: [
            ...new Set(x.libraries.map((l) => (dropped.has(l) ? UNNAMED_LIBRARY : l))),
          ].sort(),
        }
      : x;
  return {
    ...analysis,
    capabilities: analysis.capabilities.map(fix),
    network: {
      ...analysis.network,
      apis: analysis.network.apis.map(fix),
      hosts: analysis.network.hosts.map(fix),
    },
  };
}

/** The release file from the blob cache, else downloaded (checked against the stored SHA-256). */
async function blob(doc: Release, cacheDir: string, offline: boolean): Promise<Uint8Array | null> {
  const sha = doc.asset.sha256;
  const dir = join(cacheDir, "blobs", "sha256", sha.slice(0, 2));
  const file = join(dir, `${sha}.xpi`);
  if (existsSync(file)) return new Uint8Array(await readFile(file));
  if (offline || !doc.asset.url) return null;
  try {
    const res = await fetchWithRetry(doc.asset.url, {
      headers: { "user-agent": loadConfig().userAgent },
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== sha) return null;
    await mkdir(dir, { recursive: true });
    await writeFile(file, bytes);
    return bytes;
  } catch {
    return null;
  }
}
