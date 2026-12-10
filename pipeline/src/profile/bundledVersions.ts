import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Analysis, Release } from "@atlas/schema";
import { loadConfig } from "../config.ts";
import { loadLibraryIndex } from "../libs/index.ts";
import { fetchWithRetry } from "../net/http.ts";
import { paths } from "../paths.ts";
import { analyzeXpi, developerHints } from "../scan/analyze.ts";
import { loadHostTable } from "../scan/hosts.ts";
import { unzip } from "../scan/run.ts";
import { lockfileReader, withLockfileVersions } from "./lockfile.ts";

type Libraries = Analysis["transparency"]["vendoredLibraries"];

/**
 * Fills in the bundled libraries' versions on the stored release documents of every listed
 * plugin's current release, without re-running the rest of the analysis: the scanner reads the
 * cached file again and only `version`, `versions` and `versionFrom` are copied over, then the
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
  const catalog = JSON.parse(await readFile(join(paths.generated, "catalog.json"), "utf8")) as {
    plugins: { slug: string; version: string; id: string | null; repo: string }[];
  };
  let plugins = catalog.plugins.filter((p) => !opts.plugin || p.slug === opts.plugin);
  if (opts.limit) plugins = plugins.slice(0, opts.limit);

  const work: { file: string; doc: Release; addon: string | null }[] = [];
  for (const p of plugins) {
    const found = await currentRelease(p.slug, p.version);
    if (found?.doc.analysis?.transparency.vendoredLibraries.length)
      work.push({ ...found, addon: p.id });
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
    const next = await withLockfileVersions(
      { ...analysis, transparency: { ...analysis.transparency, vendoredLibraries: libs } },
      w.doc.repo,
      w.doc.tag,
      analysis,
      read,
    );
    const before = JSON.stringify(analysis.transparency.vendoredLibraries);
    if (JSON.stringify(next.transparency.vendoredLibraries) === before) continue;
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

/** The stored document for the listed version. */
async function currentRelease(
  slug: string,
  version: string,
): Promise<{ file: string; doc: Release } | null> {
  const dir = join(paths.generated, slug);
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return null;
  }
  for (const name of names.sort()) {
    if (!name.endsWith(".json") || name === "profile.json") continue;
    const file = join(dir, name);
    const doc = JSON.parse(await readFile(file, "utf8")) as Release;
    if (doc.version === version) return { file, doc };
  }
  return null;
}

/** The stored libraries with the version fields a fresh read of the same file gives. */
export function transplant(stored: Libraries, fresh: Libraries): Libraries {
  const byName = new Map(fresh.map((l) => [l.name, l]));
  return stored.map((lib) => {
    const { version: _v, versions: _vs, versionFrom: _f, ...rest } = lib;
    const f = byName.get(lib.name);
    return {
      ...rest,
      ...(f?.version ? { version: f.version } : {}),
      ...(f?.versions ? { versions: f.versions } : {}),
      ...(f?.versionFrom ? { versionFrom: f.versionFrom } : {}),
    };
  });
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
