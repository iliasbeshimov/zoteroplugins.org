import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { paths } from "../paths.ts";
import { VERSION } from "../scan/libversions.ts";
import { collect, hashKey } from "./normalize.ts";
import { parseJs } from "./parse.ts";

/**
 * What the scanner knows about third-party libraries: the calls and string literals of their
 * official npm releases (data/libraries/), stored as short hashes. Only the releases are a
 * reference; a copy found inside a plugin is never one.
 */

/**
 * What a library sends, and which of the plugin's settings decide it. The fingerprints say the
 * code is the official release; this says what that release does with the settings it's given.
 */
export const NetworkDescriptor = z.object({
  /** How the card names it, and what it is to the plugin: "Vditor, the Markdown editor it bundles". */
  displayName: z.string(),
  role: z.string(),
  /** Keys that identify the library's configuration object in the plugin's own code. */
  configKeys: z.array(z.string()),
  minConfigKeys: z.number().int().min(1),
  /** Settings that hold an address. `{cdn}` in a default is the resolved `cdn`, `{version}` the release. */
  options: z.array(
    z.object({
      path: z.string(),
      default: z.string(),
      /** Settings that, when present, switch this one off (an upload handler replaces the upload address). */
      unlessSet: z.array(z.string()).optional(),
      what: z.string(),
      sends: z.boolean().optional(),
    }),
  ),
  /** Destinations no setting turns off. */
  fixed: z.array(
    z.object({
      host: z.string(),
      literal: z.string(),
      what: z.string(),
      /** A file the xpi must ship for the library to send there when its scripts come from the xpi. */
      needsAsset: z.string().optional(),
      sends: z.boolean().optional(),
    }),
  ),
  /** Loads that happen only for addresses the user puts in their own content. */
  userContent: z.array(
    z.object({
      literal: z.string(),
      /** A setting that turns it off when the plugin sets it to `false`. */
      unlessFalse: z.string().optional(),
      what: z.string(),
    }),
  ),
});
export type NetworkDescriptor = z.infer<typeof NetworkDescriptor>;

export const Catalogue = z.object({
  schemaVersion: z.literal(1),
  libraries: z.record(
    z.string(),
    z.object({
      aliases: z.array(z.string()),
      network: NetworkDescriptor.optional(),
      versionConstants: z
        .array(z.string())
        .optional()
        .describe(
          'Patterns for the version constant the library keeps in its own code (`VERSION = "{version}"`), each with one {version} placeholder; matched only inside the library\'s own module or code',
        ),
      markers: z
        .array(z.string())
        .optional()
        .describe(
          "Words the library's own code always holds (its name when not given): a file whose code matches the library's release is listed as holding it only when one appears in its text or path",
        ),
    }),
  ),
});
export type Catalogue = z.infer<typeof Catalogue>;

export const LibraryReference = z.object({
  schemaVersion: z.literal(1),
  library: z.string(),
  source: z.literal("npm"),
  builtAt: z.string(),
  normalizerVersion: z.number().int(),
  versions: z.array(
    z.object({
      version: z.string(),
      integrity: z.string(),
      files: z.number().int(),
      skipped: z.number().int(),
    }),
  ),
  calls: z.array(z.string()),
  literals: z.array(z.string()),
});
export type LibraryReference = z.infer<typeof LibraryReference>;

export interface LibraryIndex {
  /** Hash of a normalised call → the npm names whose release has it. */
  calls: Map<string, string[]>;
  /** Hash of a string literal → the npm names whose release has it. */
  literals: Map<string, string[]>;
  /** A name the scanner detected (`pdf.js`, `purify`) → its npm name; unknown names stay as they are. */
  aliasOf(name: string): string;
  /** Whether the library is in the catalogue and has a reference file. */
  has(npmName: string): boolean;
  /** What each library sends, for the ones that have a descriptor. */
  network: Map<string, NetworkDescriptor>;
  /** The official releases each library's reference was built from (`katex` → `0.16.9`, …). */
  versions: Map<string, string[]>;
  /** The catalogue's version-constant patterns, compiled (capture group 1 is the version). */
  constants: Map<string, RegExp[]>;
  /**
   * Whether a file's text names the library (its markers, or its name): a release that bundles
   * other libraries (vditor ships KaTeX and MathJax) matches their code too, so calls alone don't
   * say the library is there.
   */
  named(npmName: string, text: string): boolean;
}

export const EMPTY_INDEX: LibraryIndex = {
  calls: new Map(),
  literals: new Map(),
  aliasOf: (name) => name,
  has: () => false,
  network: new Map(),
  versions: new Map(),
  constants: new Map(),
  named: () => true,
};

/** `@pdf-lib/fontkit` → /fontkit/i; markers, when given, instead. */
function markerPattern(name: string, markers?: string[]): RegExp {
  const words = markers?.length ? markers : [name.split("/").pop() as string];
  return new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i");
}

/** `@scope/name` → `@scope__name`, safe as a file name. */
export const libraryFileName = (name: string) => name.replaceAll("/", "__");

/** An index from each library's hashed calls and literals (the plugin check ships them in its data file). */
export function build(
  sets: Map<string, { calls: Iterable<string>; literals: Iterable<string>; versions?: string[] }>,
  aliases: Record<string, string[]>,
  network = new Map<string, NetworkDescriptor>(),
  constants: Record<string, string[]> = {},
  markers: Record<string, string[]> = {},
): LibraryIndex {
  const calls = new Map<string, string[]>();
  const literals = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, hash: string, name: string) => {
    const list = map.get(hash);
    if (list) list.push(name);
    else map.set(hash, [name]);
  };
  for (const [name, set] of sets) {
    for (const h of set.calls) add(calls, h, name);
    for (const h of set.literals) add(literals, h, name);
  }
  const alias = new Map<string, string>();
  for (const [name, list] of Object.entries(aliases))
    for (const a of list) alias.set(a.toLowerCase(), name);
  const versions = new Map<string, string[]>();
  for (const [name, set] of sets) if (set.versions?.length) versions.set(name, set.versions);
  const patterns = new Map<string, RegExp>();
  for (const name of sets.keys()) patterns.set(name, markerPattern(name, markers[name]));
  return {
    named: (name, text) => (patterns.get(name) ?? markerPattern(name)).test(text),
    calls,
    literals,
    aliasOf: (name) => (sets.has(name) ? name : (alias.get(name.toLowerCase()) ?? name)),
    has: (name) => sets.has(name),
    network,
    versions,
    constants: compileConstants(constants),
  };
}

/** `VERSION = "{version}"` → a global regex whose group 1 is a release version. */
export function compileConstants(patterns: Record<string, string[]>): Map<string, RegExp[]> {
  const out = new Map<string, RegExp[]>();
  for (const [name, list] of Object.entries(patterns)) {
    const res = list
      .filter((p) => p.split("{version}").length === 2)
      .map((p) => new RegExp(p.replace("{version}", `(${VERSION})`), "g"));
    if (res.length) out.set(name, res);
  }
  return out;
}

const loaded = new Map<string, LibraryIndex>();

export function loadLibraryIndex(dir = join(paths.root, "data", "libraries")): LibraryIndex {
  const cached = loaded.get(dir);
  if (cached) return cached;
  const catalogueFile = join(dir, "catalogue.json");
  let index = EMPTY_INDEX;
  if (existsSync(catalogueFile)) {
    const catalogue = Catalogue.parse(JSON.parse(readFileSync(catalogueFile, "utf8")));
    const sets = new Map<
      string,
      { calls: Iterable<string>; literals: Iterable<string>; versions: string[] }
    >();
    const aliases: Record<string, string[]> = {};
    const network = new Map<string, NetworkDescriptor>();
    const constants: Record<string, string[]> = {};
    const markers: Record<string, string[]> = {};
    for (const [name, entry] of Object.entries(catalogue.libraries)) {
      aliases[name] = entry.aliases;
      if (entry.network) network.set(name, entry.network);
      if (entry.versionConstants) constants[name] = entry.versionConstants;
      if (entry.markers) markers[name] = entry.markers;
      const file = join(dir, `${libraryFileName(name)}.json`);
      if (!existsSync(file)) continue;
      const ref = LibraryReference.parse(JSON.parse(readFileSync(file, "utf8")));
      sets.set(name, { ...ref, versions: ref.versions.map((v) => v.version) });
    }
    index = build(sets, aliases, network, constants, markers);
  }
  loaded.set(dir, index);
  return index;
}

/**
 * An index built from source text, for tests: library name → the sources of its release, and
 * the network descriptors of the libraries that have one.
 */
export function indexFromSources(
  refs: Record<string, string[]>,
  network: Record<string, NetworkDescriptor> = {},
  versions: Record<string, string[]> = {},
  constants: Record<string, string[]> = {},
): LibraryIndex {
  const sets = new Map<
    string,
    { calls: Set<string>; literals: Set<string>; versions?: string[] }
  >();
  for (const [name, sources] of Object.entries(refs)) {
    const set = {
      calls: new Set<string>(),
      literals: new Set<string>(),
      ...(versions[name] ? { versions: versions[name] } : {}),
    };
    for (const source of sources) {
      const { calls, literals } = collect(parseJs(source));
      for (const c of calls) set.calls.add(hashKey(c.key));
      for (const l of literals) set.literals.add(hashKey(l.value));
    }
    sets.set(name, set);
  }
  return build(sets, {}, new Map(Object.entries(network)), constants);
}
