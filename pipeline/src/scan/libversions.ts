/**
 * Which version of a bundled library a plugin file holds, from evidence in the file (or, for the
 * profile, the lockfile in the plugin's repository at the release's tag). Never a guess: a source
 * either names the version or says nothing. The security watch matches a malicious release of a
 * library to the plugins that bundle it by these versions.
 */

export type VersionSource =
  | "hash"
  | "constant"
  | "package-json"
  | "banner"
  | "lockfile"
  | "source-map";

/** A release version as npm writes it: 1.2.3, 1.2.3-beta.1 (build metadata dropped). */
export const VERSION = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?`;
const EXACT = new RegExp(`^${VERSION}$`);

export const isVersion = (v: string): boolean => EXACT.test(v);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Distinct versions, in a stable order. */
export const distinct = (vs: Iterable<string>): string[] =>
  [...new Set(vs)].filter(isVersion).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));

/**
 * Versions a package manager's store path names for the package, wherever the path appears (a
 * bundler's module comment or key, a source map's sources):
 * pnpm `.pnpm/@scope+name@1.2.3_peer/` or `(peer)`, bun `.bun/…`, deno `.deno/…`, and Yarn Berry's
 * `.store/@scope-name-npm-1.2.3-abc123/package/`.
 */
export function pathVersions(text: string, name: string): string[] {
  const found: string[] = [];
  const plus = escapeRe(name.replace("/", "+"));
  const store = new RegExp(String.raw`\.(?:pnpm|bun|deno)/${plus}@(${VERSION})(?=[_(/])`, "g");
  for (const m of text.matchAll(store)) if (m[1]) found.push(m[1]);
  const dash = escapeRe(name.replace("/", "-"));
  const yarn = new RegExp(String.raw`\.store/${dash}-npm-(${VERSION}?)-[0-9a-f]{6,}/package/`, "g");
  for (const m of text.matchAll(yarn)) if (m[1]) found.push(m[1]);
  return distinct(found);
}

/** A package.json the file ships for the package (`node_modules/<name>/package.json`). */
export function shippedPackageJsonVersions(
  files: { path: string; text: () => string }[],
  name: string,
): string[] {
  const at = new RegExp(`(^|/)node_modules/${escapeRe(name)}/package\\.json$`);
  const found: string[] = [];
  for (const f of files) {
    if (!at.test(f.path)) continue;
    try {
      const doc = JSON.parse(f.text()) as { name?: unknown; version?: unknown };
      if (doc.name === name && typeof doc.version === "string") found.push(doc.version);
    } catch {
      // Not JSON: says nothing.
    }
  }
  return distinct(found);
}

/**
 * A package.json a bundler inlined as a module of its own, when code imports it: esbuild's
 * `// node_modules/<name>/package.json` comment or `"node_modules/<name>/package.json"(…){` wrapper,
 * webpack's `"./node_modules/<name>/package.json":` key. The module has to name the package too.
 */
export function inlinedPackageJsonVersions(text: string, name: string): string[] {
  const n = escapeRe(name);
  const marker = new RegExp(
    String.raw`node_modules/(?:\.pnpm/[^/"'\s]+/node_modules/)?${n}/package\.json["']?`,
    "g",
  );
  const found: string[] = [];
  for (const m of text.matchAll(marker)) {
    const from = (m.index ?? 0) + m[0].length;
    let window = text.slice(from, from + 4000);
    const next = window.search(/\/\/ node_modules\/|["'](?:\.\/)?node_modules\//);
    if (next >= 0) window = window.slice(0, next);
    const named = new RegExp(String.raw`["']?name["']?\s*:\s*["']${n}["']`).test(window);
    const version = new RegExp(String.raw`["']?version["']?\s*:\s*["'](${VERSION})["']`).exec(
      window,
    );
    if (named && version?.[1]) found.push(version[1]);
  }
  return distinct(found);
}

/** Licence comments: `/*! … *\/`, and block comments that say @license, @preserve or Copyright. */
const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;
const LICENCE = /^\/\*!|@license|@preserve|copyright|\blicen[cs]e/i;

/**
 * Versions a library's licence header names next to its name: `/*! jQuery v3.7.1`, `markdown-it
 * 14.1.0`, `KaTeX v0.16.9`, `@license React … v18.2.0`, or an `@version` line in a header that names
 * it. Also the file's opening line comments (`// https://d3js.org v7.9.0`).
 */
export function bannerVersions(text: string, name: string): string[] {
  const names = [...new Set([name, name.replace(/^@[^/]+\//, "")])].map(escapeRe);
  const nameThenVersion = new RegExp(
    String.raw`(?<![\w-])(?:${names.join("|")})(?![\w-])[^\n\d*]{0,16}?(?<![\d.])v?(${VERSION})(?![\d.])`,
    "i",
  );
  const named = new RegExp(String.raw`(?<![\w-])(?:${names.join("|")})(?![\w-])`, "i");
  const atVersion = new RegExp(String.raw`@version\s+v?(${VERSION})(?![\d.])`);
  const found: string[] = [];
  const consider = (comment: string) => {
    const direct = nameThenVersion.exec(comment);
    if (direct?.[1]) found.push(direct[1]);
    else if (named.test(comment)) {
      const v = atVersion.exec(comment);
      if (v?.[1]) found.push(v[1]);
    }
  };
  for (const m of text.matchAll(BLOCK_COMMENT)) {
    const c = m[0];
    if (c.length <= 4000 && LICENCE.test(c)) consider(c);
  }
  const opening = /^(?:[ \t]*\/\/[^\n]*\n){1,5}/.exec(text);
  if (opening) consider(opening[0]);
  return distinct(found);
}

/** Versions a source map's `sources` paths name for the package (see pathVersions). */
export function sourceMapVersions(mapText: string, name: string): string[] {
  try {
    const doc = JSON.parse(mapText) as { sources?: unknown; sections?: { map?: unknown }[] };
    const sources: string[] = [];
    const add = (m: unknown) => {
      const s = (m as { sources?: unknown })?.sources;
      if (Array.isArray(s)) for (const x of s) if (typeof x === "string") sources.push(x);
    };
    add(doc);
    for (const section of doc.sections ?? []) add(section.map);
    return pathVersions(sources.join("\n"), name);
  } catch {
    return [];
  }
}

/** The lockfiles we read, in the order we look for them. */
export const LOCKFILES = ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lock"] as const;
export type LockfileName = (typeof LOCKFILES)[number];

/** Package name → every version the lockfile resolves it to. */
export function lockfileVersions(file: LockfileName, text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (name: string, version: string) => {
    if (!name || !isVersion(version)) return;
    const set = out.get(name) ?? new Set<string>();
    set.add(version);
    out.set(name, set);
  };
  if (file === "pnpm-lock.yaml") {
    // Keys of `packages:` and `snapshots:` at two spaces: v9 `name@1.2.3:` / `'@s/n@1.2.3(peer)':`,
    // v6 `/name@1.2.3:`, v5 `/name/1.2.3_peer:`. Not `importers:` (its keys are folders).
    let section = "";
    for (const line of text.split("\n")) {
      const top = /^(\S[^:]*):/.exec(line);
      if (top) {
        section = top[1] ?? "";
        continue;
      }
      if (section !== "packages" && section !== "snapshots") continue;
      const key = /^ {2}'?([^\s':][^\s']*?)'?:\s*$/.exec(line)?.[1];
      if (!key) continue;
      const v6 = /^\/?((?:@[^/@]+\/)?[^/@]+)@([^(_/]+)/.exec(key);
      const v5 = /^\/((?:@[^/]+\/)?[^/@]+)\/([^(_/]+)/.exec(key);
      if (v6?.[1] && v6[2] && isVersion(v6[2])) add(v6[1], v6[2]);
      else if (v5?.[1] && v5[2]) add(v5[1], v5[2]);
    }
  } else if (file === "package-lock.json") {
    try {
      const doc = JSON.parse(text) as {
        packages?: Record<string, { version?: string; name?: string; link?: boolean }>;
        dependencies?: Record<string, LockDep>;
      };
      for (const [path, p] of Object.entries(doc.packages ?? {})) {
        if (!path.includes("node_modules/") || p.link || !p.version) continue;
        add(p.name ?? path.slice(path.lastIndexOf("node_modules/") + 13), p.version);
      }
      const walk = (deps: Record<string, LockDep> | undefined) => {
        for (const [name, d] of Object.entries(deps ?? {})) {
          if (d.version) add(name, d.version);
          walk(d.dependencies);
        }
      };
      walk(doc.dependencies);
    } catch {
      // Not JSON: nothing.
    }
  } else if (file === "yarn.lock") {
    // v1: `"name@^1", name@~1.2:` then `  version "1.2.3"`; Berry: `"name@npm:^1":` then `  version: 1.2.3`.
    let names: string[] = [];
    for (const line of text.split("\n")) {
      if (/^\S.*:\s*$/.test(line) && !line.startsWith("#") && !line.startsWith("__metadata")) {
        names = line
          .replace(/:\s*$/, "")
          .split(/,\s*/)
          .map((spec) => spec.replace(/^"|"$/g, "").trim())
          .map((spec) => {
            const at = spec.indexOf("@", 1);
            return at > 0 ? spec.slice(0, at) : "";
          })
          .filter(Boolean);
        continue;
      }
      const v = /^ {2}version:?\s+"?([^"\s]+)"?\s*$/.exec(line);
      if (v?.[1]) for (const n of new Set(names)) add(n, v[1]);
    }
  } else {
    // bun.lock (text, JSON with trailing commas): "packages": { "x": ["name@1.2.3", …] }.
    for (const m of text.matchAll(/\[\s*"((?:@[^/"@]+\/)?[^"@]+)@(?:npm:)?([^"]+)"/g))
      if (m[1] && m[2]) add(m[1], m[2]);
  }
  return out;
}

interface LockDep {
  version?: string;
  dependencies?: Record<string, LockDep>;
}

/** One library's versions as stored: `version` when there is one, `versions` when several. */
export function versionFields(
  versions: string[],
  from: VersionSource,
): { version?: string; versions?: string[]; versionFrom?: VersionSource } {
  const vs = distinct(versions);
  if (vs.length === 0) return {};
  if (vs.length === 1) return { version: vs[0] as string, versionFrom: from };
  return { versions: vs, versionFrom: from };
}
