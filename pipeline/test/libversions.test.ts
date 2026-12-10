import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Analysis } from "@atlas/schema";
import { describe, expect, it } from "vitest";
import { indexFromSources, loadLibraryIndex } from "../src/libs/index.ts";
import { relabel, transplant } from "../src/profile/bundledVersions.ts";
import {
  applyLockfile,
  lockfileReader,
  rawLockfileUrl,
  withLockfileVersions,
} from "../src/profile/lockfile.ts";
import { UNNAMED_LIBRARY } from "../src/scan/analyze.ts";
import {
  bannerVersions,
  inlinedPackageJsonVersions,
  lockfileVersions,
  pathVersions,
  shippedPackageJsonVersions,
  sourceMapVersions,
  versionFields,
} from "../src/scan/libversions.ts";
import { scanFiles } from "./helpers/scan.ts";

type Libraries = Analysis["transparency"]["vendoredLibraries"];

describe("bundled library versions: evidence in the file", () => {
  it("reads package manager store paths", () => {
    const text = [
      "// node_modules/.pnpm/zotero-plugin-toolkit@4.1.2/node_modules/zotero-plugin-toolkit/dist/index.js",
      '"./node_modules/.pnpm/@notionhq+client@4.0.1_react@18.2.0/node_modules/@notionhq/client/build/x.js":',
      "// node_modules/.pnpm/eventemitter3@5.0.4(supports-color@9.0.0)/node_modules/eventemitter3/index.mjs",
      "// node_modules/.bun/marked@15.0.12/node_modules/marked/lib/marked.esm.js",
      "// .yarn/__virtual__/x/0/cache/.store/@scope-lib-npm-2.0.0-rc.1-abcdef12/package/index.js",
      "// .store/zotero-plugin-toolkit-npm-6.0.0-a1b2c3d4/package/dist/index.js",
    ].join("\n");
    expect(pathVersions(text, "zotero-plugin-toolkit")).toEqual(["4.1.2", "6.0.0"]);
    expect(pathVersions(text, "@notionhq/client")).toEqual(["4.0.1"]);
    expect(pathVersions(text, "eventemitter3")).toEqual(["5.0.4"]);
    expect(pathVersions(text, "marked")).toEqual(["15.0.12"]);
    expect(pathVersions(text, "@scope/lib")).toEqual(["2.0.0-rc.1"]);
    // A package whose name another one starts with isn't read from it.
    expect(pathVersions(text, "zotero-plugin")).toEqual([]);
    expect(pathVersions("// node_modules/marked/lib/marked.esm.js", "marked")).toEqual([]);
  });

  it("reads a package.json the file ships, when it is that package's", () => {
    const files = [
      {
        path: "content/node_modules/pako/package.json",
        text: () => '{"name":"pako","version":"2.1.0"}',
      },
      {
        path: "content/node_modules/fake/package.json",
        text: () => '{"name":"other","version":"1.0.0"}',
      },
      { path: "content/node_modules/broken/package.json", text: () => "{" },
    ];
    expect(shippedPackageJsonVersions(files, "pako")).toEqual(["2.1.0"]);
    expect(shippedPackageJsonVersions(files, "fake")).toEqual([]);
    expect(shippedPackageJsonVersions(files, "broken")).toEqual([]);
  });

  it("reads a package.json a bundler inlined as a module", () => {
    const esbuild = `// node_modules/openai/package.json
var package_default = { name: "openai", version: "4.104.0", description: "x" };
// node_modules/openai/index.mjs
var x = 1;`;
    expect(inlinedPackageJsonVersions(esbuild, "openai")).toEqual(["4.104.0"]);
    const webpack = `"./node_modules/yaml/package.json": (module) => { module.exports = JSON.parse('{"name":"yaml","version":"2.9.1"}'); },
"./node_modules/other/index.js": () => {}`;
    expect(inlinedPackageJsonVersions(webpack, "yaml")).toEqual(["2.9.1"]);
    // The next module's version isn't this package's.
    const wrongName = `// node_modules/a/package.json
var p = { name: "b", version: "1.0.0" };`;
    expect(inlinedPackageJsonVersions(wrongName, "a")).toEqual([]);
  });

  it("reads a licence header that names the library and its version", () => {
    expect(
      bannerVersions("/*! jQuery v3.7.1 | (c) OpenJS Foundation */\n!function(){}", "jquery"),
    ).toEqual(["3.7.1"]);
    expect(
      bannerVersions(
        "/*! markdown-it 14.1.0 https://github.com/markdown-it/markdown-it @license MIT */",
        "markdown-it",
      ),
    ).toEqual(["14.1.0"]);
    expect(
      bannerVersions("/**\n * @license MIT\n * vditor helpers\n * @version 3.10.4\n */", "vditor"),
    ).toEqual(["3.10.4"]);
    expect(
      bannerVersions("// https://example.org/tiny v1.2.3 Copyright 2020\nvar a;", "tiny"),
    ).toEqual(["1.2.3"]);
    // Another library's header, a plugin of this one, a plain comment: nothing.
    expect(bannerVersions("/*! markdown-it-footnote 3.0.3 @license MIT */", "markdown-it")).toEqual(
      [],
    );
    expect(bannerVersions("/*! DOMPurify 3.0.6 | (c) Cure53 */", "jquery")).toEqual([]);
    expect(bannerVersions("/* jquery 3.7.1 was here */", "jquery")).toEqual([]);
  });

  it("reads a source map's sources", () => {
    const map = JSON.stringify({
      version: 3,
      sources: [
        "webpack://x/./node_modules/.pnpm/katex@0.16.9/node_modules/katex/dist/katex.mjs",
        "webpack://x/./src/index.ts",
      ],
    });
    expect(sourceMapVersions(map, "katex")).toEqual(["0.16.9"]);
    expect(sourceMapVersions("not json", "katex")).toEqual([]);
  });

  it("stores one version, several, or none", () => {
    expect(versionFields(["1.0.0", "1.0.0"], "banner")).toEqual({
      version: "1.0.0",
      versionFrom: "banner",
    });
    expect(versionFields(["2.0.0", "1.10.0"], "lockfile")).toEqual({
      versions: ["1.10.0", "2.0.0"],
      versionFrom: "lockfile",
    });
    expect(versionFields(["latest", "^1.0.0"], "lockfile")).toEqual({});
  });
});

describe("bundled library versions: lockfiles", () => {
  const of = (m: Map<string, Set<string>>, name: string) => [...(m.get(name) ?? [])].sort();

  it("reads pnpm lockfiles, versions 5 to 9", () => {
    const v9 = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      zotero-plugin-toolkit:
        specifier: ^4.1.2
        version: 4.1.2
packages:
  '@notionhq/client@4.0.1':
    resolution: {integrity: sha512-x}
  zotero-plugin-toolkit@4.1.2:
    resolution: {integrity: sha512-y}
snapshots:
  '@notionhq/client@4.0.1(react@18.2.0)':
    dependencies: {}
`;
    const m9 = lockfileVersions("pnpm-lock.yaml", v9);
    expect(of(m9, "zotero-plugin-toolkit")).toEqual(["4.1.2"]);
    expect(of(m9, "@notionhq/client")).toEqual(["4.0.1"]);
    expect(m9.has(".")).toBe(false);
    const v6 = `lockfileVersion: '6.0'
packages:
  /marked@4.3.0:
    resolution: {integrity: sha512-z}
  /@scope/pkg@1.0.0(peer@2.0.0):
    dev: false
`;
    const m6 = lockfileVersions("pnpm-lock.yaml", v6);
    expect(of(m6, "marked")).toEqual(["4.3.0"]);
    expect(of(m6, "@scope/pkg")).toEqual(["1.0.0"]);
    const v5 = `lockfileVersion: 5.4
packages:
  /marked/4.2.12:
    resolution: {integrity: sha512-z}
  /@scope/pkg/1.0.0_peer@2.0.0:
    dev: false
`;
    const m5 = lockfileVersions("pnpm-lock.yaml", v5);
    expect(of(m5, "marked")).toEqual(["4.2.12"]);
    expect(of(m5, "@scope/pkg")).toEqual(["1.0.0"]);
  });

  it("reads npm lockfiles, old and new", () => {
    const v3 = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { name: "plugin", version: "1.0.0" },
        "node_modules/marked": { version: "12.0.2" },
        "node_modules/a/node_modules/marked": { version: "4.3.0" },
        "node_modules/@scope/pkg": { version: "1.0.0" },
        "node_modules/linked": { link: true, resolved: "../x" },
      },
    });
    const m3 = lockfileVersions("package-lock.json", v3);
    expect(of(m3, "marked")).toEqual(["12.0.2", "4.3.0"]);
    expect(of(m3, "@scope/pkg")).toEqual(["1.0.0"]);
    expect(m3.has("linked")).toBe(false);
    const v1 = JSON.stringify({
      lockfileVersion: 1,
      dependencies: {
        katex: { version: "0.16.9", dependencies: { commander: { version: "8.3.0" } } },
      },
    });
    const m1 = lockfileVersions("package-lock.json", v1);
    expect(of(m1, "katex")).toEqual(["0.16.9"]);
    expect(of(m1, "commander")).toEqual(["8.3.0"]);
  });

  it("reads yarn lockfiles, classic and Berry, and bun's", () => {
    const classic = `# yarn lockfile v1

"@scope/pkg@^1.0.0", "@scope/pkg@~1.0":
  version "1.0.3"
  resolved "https://registry.yarnpkg.com/x"

marked@^4.0.0:
  version "4.3.0"
`;
    const mc = lockfileVersions("yarn.lock", classic);
    expect(of(mc, "@scope/pkg")).toEqual(["1.0.3"]);
    expect(of(mc, "marked")).toEqual(["4.3.0"]);
    const berry = `__metadata:
  version: 8

"zotero-plugin-toolkit@npm:^6.0.0":
  version: 6.0.0
  resolution: "zotero-plugin-toolkit@npm:6.0.0"
`;
    expect(of(lockfileVersions("yarn.lock", berry), "zotero-plugin-toolkit")).toEqual(["6.0.0"]);
    const bun = `{
  "lockfileVersion": 1,
  "packages": {
    "marked": ["marked@15.0.12", "", {}, "sha512-x"],
    "@scope/pkg": ["@scope/pkg@1.0.0", "", {}, "sha512-y"],
  }
}`;
    const mb = lockfileVersions("bun.lock", bun);
    expect(of(mb, "marked")).toEqual(["15.0.12"]);
    expect(of(mb, "@scope/pkg")).toEqual(["1.0.0"]);
  });

  it("fills only what the file didn't say, for libraries bundled from node_modules", () => {
    const libs: Libraries = [
      { name: "a", files: ["x.js"], identifiedBy: "package-json" },
      {
        name: "b",
        files: ["x.js"],
        identifiedBy: "package-json",
        version: "1.0.0",
        versionFrom: "banner",
      },
      { name: "c", files: ["lib/c.min.js"], identifiedBy: "file-name" },
      {
        name: "d",
        files: ["x.js"],
        identifiedBy: "hash",
        version: "3.0.0",
        versionFrom: "source-map",
      },
      { name: "e", files: ["x.js"], identifiedBy: "package-json" },
      { name: "f", files: ["x.js"], identifiedBy: "package-json" },
    ];
    const lock = new Map([
      ["a", new Set(["2.0.0"])],
      ["b", new Set(["9.9.9"])],
      ["c", new Set(["1.2.3"])],
      ["d", new Set(["3.1.0"])],
      ["e", new Set(["1.0.0", "2.0.0"])],
    ]);
    const out = applyLockfile(libs, lock);
    expect(
      out.map((l) => [l.name, l.version ?? l.versions ?? null, l.versionFrom ?? null]),
    ).toEqual([
      ["a", "2.0.0", "lockfile"],
      ["b", "1.0.0", "banner"],
      ["c", null, null],
      ["d", "3.1.0", "lockfile"],
      ["e", ["1.0.0", "2.0.0"], "lockfile"],
      ["f", null, null],
    ]);
    // Offline, the same file's earlier read is kept.
    const again = applyLockfile(
      [{ name: "a", files: ["x.js"], identifiedBy: "package-json" }],
      null,
      out,
    );
    expect(again[0]).toEqual(
      expect.objectContaining({ version: "2.0.0", versionFrom: "lockfile" }),
    );
  });

  it("reads every lockfile at the tag once, and says nothing when GitHub can't be reached", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lockfiles-"));
    try {
      const urls: string[] = [];
      const ok = (async (url: string) => {
        urls.push(url);
        return url.endsWith("/package-lock.json")
          ? new Response(
              JSON.stringify({ packages: { "node_modules/marked": { version: "4.3.0" } } }),
            )
          : new Response("", { status: 404 });
      }) as unknown as typeof fetch;
      const read = lockfileReader({ cacheDir: dir, userAgent: "t", offline: false, fetch: ok });
      expect([...((await read("o/r", "v1"))?.get("marked") ?? [])]).toEqual(["4.3.0"]);
      expect(urls).toHaveLength(4);
      // The tag's answer is kept: no second round of requests, and offline reads it too.
      await read("o/r", "v1");
      expect(urls).toHaveLength(4);
      const offline = lockfileReader({ cacheDir: dir, userAgent: "t", offline: true });
      expect((await offline("o/r", "v1"))?.has("marked")).toBe(true);
      expect(await offline("o/r", "v2")).toBeNull();
      const down = (async () => {
        throw new Error("connect ETIMEDOUT");
      }) as unknown as typeof fetch;
      const failing = lockfileReader({
        cacheDir: dir,
        userAgent: "t",
        offline: false,
        fetch: down,
      });
      expect(await failing("o/r", "v3")).toBeNull();
      // Not remembered: a later run asks again.
      const later = lockfileReader({ cacheDir: dir, userAgent: "t", offline: false, fetch: ok });
      expect((await later("o/r", "v3"))?.has("marked")).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("asks for the tag's lockfiles only when a library needs one", async () => {
    const asked: string[] = [];
    const read = async (repo: string, tag: string) => {
      asked.push(`${repo}@${tag}`);
      return new Map([["a", new Set(["2.0.0"])]]);
    };
    const analysis = (libs: Libraries) =>
      ({ transparency: { vendoredLibraries: libs } }) as unknown as Analysis;
    const known = analysis([
      {
        name: "a",
        files: ["x.js"],
        identifiedBy: "package-json",
        version: "1.0.0",
        versionFrom: "banner",
      },
    ]);
    expect(await withLockfileVersions(known, "o/r", "v1", null, read)).toBe(known);
    const unknown = analysis([{ name: "a", files: ["x.js"], identifiedBy: "package-json" }]);
    const noTag = await withLockfileVersions(unknown, "o/r", null, null, read);
    expect(noTag.transparency.vendoredLibraries[0]?.version).toBeUndefined();
    const filled = await withLockfileVersions(unknown, "o/r", "v1", null, read);
    expect(filled.transparency.vendoredLibraries[0]?.version).toBe("2.0.0");
    expect(asked).toEqual(["o/r@v1"]);
    expect(rawLockfileUrl("o/r", "release/v1.0", "pnpm-lock.yaml")).toBe(
      "https://raw.githubusercontent.com/o/r/refs/tags/release/v1.0/pnpm-lock.yaml",
    );
  });
});

// A library with enough distinct calls to be recognised on content alone, saying its version.
function libSource(api: string, version: string) {
  const lines = Array.from(
    { length: 40 },
    (_, i) => `  ${api}.registerWidget("widget-name-${i}", options.widgets.item${i});`,
  ).join("\n");
  return `/*! libx */
var ${api} = {};
var options = {};
${lines}
${api}.version = "${version}";
`;
}

describe("bundled library versions: version constants from the catalogue", () => {
  const hits = (name: string, text: string) =>
    (loadLibraryIndex().constants.get(name) ?? []).flatMap((re) =>
      [...text.matchAll(re)].map((m) => m[1]),
    );

  it("compiles every pattern in the catalogue to one version group", () => {
    const constants = loadLibraryIndex().constants;
    expect(constants.size).toBeGreaterThan(10);
    for (const res of constants.values())
      for (const re of res) expect(new RegExp(`${re.source}|`).exec("")?.length).toBe(2);
  });

  it("reads the constants libraries keep, and not their neighbours'", () => {
    expect(hits("axios", 'var VERSION = "1.12.2";')).toEqual(["1.12.2"]);
    expect(
      hits(
        "@mistralai/mistralai",
        'sdkVersion: "1.5.1", genVersion: "2.548.6", userAgent: "speakeasy-sdk/typescript 1.5.1 2.548.6 1.0.0 @mistralai/mistralai"',
      ),
    ).toEqual(["1.5.1", "1.5.1"]);
    expect(hits("katex", 'var go={version:"0.19.0",render:mo,renderToString:po}')).toEqual([
      "0.19.0",
    ]);
    expect(hits("katex", '// version: "3.3.0" for MathJax and KaTeX')).toEqual([]);
    // esbuild's ESM bundle renames it (zotero-ai-butler's aiButler.js).
    expect(hits("katex", 'version3 = "0.18.1";\n      __domTree = {')).toEqual(["0.18.1"]);
    expect(hits("katex", 'var version = "0.18.1";\nvar __domTree = {')).toEqual([
      "0.18.1",
      "0.18.1",
    ]);
    expect(
      hits("mermaid", 'DEFAULT_INFO_DB = { version: "11.17.2" + (true ? "" : "-tiny") }'),
    ).toEqual(["11.17.2"]);
    expect(
      hits(
        "mermaid",
        'globalThis.injected??={includeLargeFeatures:!0,profiling:!1,version:"0.0.0"}',
      ),
    ).toEqual([]);
    expect(hits("react-dom", 'version: "19.3.0", rendererPackageName: "react-dom"')).toEqual([
      "19.3.0",
    ]);
    expect(hits("vditor", 'e.CDN="https://unpkg.com/vditor@".concat("3.11.3")')).toEqual([
      "3.11.3",
    ]);
    expect(hits("pdfjs-dist", 'const z={docId:n,apiVersion:"6.3.289",data:r}')).toEqual([
      "6.3.289",
    ]);
  });

  it("takes a constant only inside the library's own modules", async () => {
    const libraries = indexFromSources(
      {},
      {},
      {},
      {
        axios: ["\\bVERSION\\s*=\\s*[\"']{version}[\"']"],
        lodash: ["\\bVERSION\\s*=\\s*[\"']{version}[\"']"],
      },
    );
    const bundle = `(() => {
  // node_modules/lodash/lodash.js
  var VERSION = "4.17.21";
  var chunk = function (a) { return a; };
  // node_modules/axios/lib/env/data.js
  var VERSION = "1.12.2";
  // node_modules/axios/lib/core/Axios.js
  var Axios = class { request() { return VERSION; } };
  // src/index.ts
  var client = new Axios();
})();
`;
    const r = await scanFiles({ "content/scripts/index.js": bundle }, { libraries });
    const libs = r.analysis.transparency.vendoredLibraries;
    expect(libs.find((l) => l.name === "axios")).toEqual(
      expect.objectContaining({ version: "1.12.2", versionFrom: "constant" }),
    );
    expect(libs.find((l) => l.name === "lodash")).toEqual(
      expect.objectContaining({ version: "4.17.21", versionFrom: "constant" }),
    );
    // Without a module of its own in the file, a library's pattern reads nothing.
    const flat = await scanFiles(
      {
        "content/scripts/index.js":
          '// node_modules/axios/index.js\nvar a = 1;\n// src/x.ts\nvar VERSION = "9.9.9";',
      },
      { libraries },
    );
    expect(flat.analysis.transparency.vendoredLibraries[0]?.version).toBeUndefined();
  });
});

describe("bundled library versions in the scanner", () => {
  it("takes the version string of a catalogued release, in code that matched it", async () => {
    const libraries = indexFromSources(
      { libx: [libSource("api", "2.4.1"), libSource("api", "2.4.0")] },
      {},
      { libx: ["2.4.1", "2.4.0"] },
    );
    const r = await scanFiles({ "content/editor.js": libSource("q", "2.4.1") }, { libraries });
    expect(r.analysis.transparency.vendoredLibraries).toEqual([
      expect.objectContaining({
        name: "libx",
        identifiedBy: "hash",
        version: "2.4.1",
        versionFrom: "hash",
      }),
    ]);
    // A version we don't hold the release of says nothing.
    const other = await scanFiles({ "content/editor.js": libSource("q", "9.9.9") }, { libraries });
    expect(other.analysis.transparency.vendoredLibraries[0]?.version).toBeUndefined();
  });

  it("takes the version a bundler's module path names", async () => {
    const bundle = `(() => {
  // node_modules/.pnpm/zotero-plugin-toolkit@4.1.2/node_modules/zotero-plugin-toolkit/dist/index.js
  var BasicTool = class { log() { return 1; } };
  // src/index.ts
  var addon = new BasicTool();
})();
`;
    const r = await scanFiles({ "content/scripts/index.js": bundle });
    expect(r.analysis.transparency.vendoredLibraries).toEqual([
      expect.objectContaining({
        name: "zotero-plugin-toolkit",
        identifiedBy: "package-json",
        version: "4.1.2",
        versionFrom: "package-json",
      }),
    ]);
  });

  it("lists each copy when separate files hold the library at different versions", async () => {
    const bundle = (version: string) => `(() => {
  // node_modules/.pnpm/zotero-plugin-toolkit@${version}/node_modules/zotero-plugin-toolkit/dist/index.js
  var BasicTool = class { log() { return 1; } };
  // src/index.ts
  var addon = new BasicTool();
})();
`;
    const r = await scanFiles({
      "content/scripts/index.js": bundle("5.0.0"),
      "content/vendor/viewer.js": bundle("4.1.2"),
      "legacy/content/vendor/viewer.js": bundle("4.1.2"),
    });
    expect(r.analysis.transparency.vendoredLibraries).toEqual([
      expect.objectContaining({
        name: "zotero-plugin-toolkit",
        versions: ["4.1.2", "5.0.0"],
        versionFrom: "package-json",
        copies: [
          {
            version: "4.1.2",
            versionFrom: "package-json",
            files: ["content/vendor/viewer.js", "legacy/content/vendor/viewer.js"],
          },
          { version: "5.0.0", versionFrom: "package-json", files: ["content/scripts/index.js"] },
        ],
      }),
    ]);
    expect(r.analysis.transparency.vendoredLibraries[0]?.version).toBeUndefined();
    // Every file at the same version: one version, no copies.
    const same = await scanFiles({
      "content/scripts/index.js": bundle("4.1.2"),
      "content/vendor/viewer.js": bundle("4.1.2"),
    });
    expect(same.analysis.transparency.vendoredLibraries[0]).toEqual(
      expect.objectContaining({ version: "4.1.2" }),
    );
    expect(same.analysis.transparency.vendoredLibraries[0]?.copies).toBeUndefined();
    // One file naming two versions can't say which copy is where: "one or more of these".
    const mixed = await scanFiles({
      "content/scripts/index.js": `${bundle("4.1.2")}${bundle("5.0.0")}`,
      "content/vendor/viewer.js": bundle("4.1.2"),
    });
    expect(mixed.analysis.transparency.vendoredLibraries[0]).toEqual(
      expect.objectContaining({ versions: ["4.1.2", "5.0.0"] }),
    );
    expect(mixed.analysis.transparency.vendoredLibraries[0]?.copies).toBeUndefined();
    // Two spellings of one release (React 18.2.0's production build) aren't two copies.
    const spelled = await scanFiles({
      "content/scripts/index.js": bundle("4.1.2"),
      "content/vendor/viewer.js": bundle("4.1.2-next-9e3b772b8-20220608"),
    });
    expect(spelled.analysis.transparency.vendoredLibraries[0]?.copies).toBeUndefined();
  });

  it("takes a library file's licence header, and leaves an unknown version empty", async () => {
    const r = await scanFiles({
      "content/lib/jquery.min.js":
        "/*! jQuery v3.7.1 | (c) OpenJS Foundation */\n!function(e){e.x=1}(window);",
      "content/lib/purify.min.js": "/*! DOMPurify | (c) Cure53 */\n!function(e){e.y=2}(window);",
    });
    const libs = r.analysis.transparency.vendoredLibraries;
    expect(libs.find((l) => l.name === "jquery")).toEqual(
      expect.objectContaining({ version: "3.7.1", versionFrom: "banner" }),
    );
    const purify = libs.find((l) => l.name !== "jquery");
    expect(purify?.version).toBeUndefined();
    expect(purify?.versionFrom).toBeUndefined();
  });
});

describe("bundled library versions: the backfill onto stored documents", () => {
  type Libs = Analysis["transparency"]["vendoredLibraries"];
  const lib = (name: string, identifiedBy: Libs[number]["identifiedBy"], extra = {}) => ({
    name,
    files: ["content/index.js"],
    identifiedBy,
    ...extra,
  });

  it("copies the fresh read's version fields, and drops a library found by code the file never names", () => {
    const stored: Libs = [
      lib("katex", "package-json", { version: "0.1.0", versionFrom: "lockfile" }),
      lib("vditor", "hash"),
      lib("jquery", "file-name"),
    ];
    const fresh: Libs = [lib("katex", "package-json", { version: "0.16.9", versionFrom: "hash" })];
    expect(transplant(stored, fresh)).toEqual([
      lib("katex", "package-json", { version: "0.16.9", versionFrom: "hash" }),
      // Found by its file name: the fresh read not listing it says nothing about it.
      lib("jquery", "file-name"),
    ]);
  });

  it("names a dropped library generically in the findings, and leaves the code a library's", () => {
    const analysis = {
      capabilities: [
        { id: "dynamic-code", inVendoredCodeOnly: true, libraries: ["katex", "vditor"] },
        { id: "clipboard", libraries: ["katex"] },
      ],
      network: {
        apis: [{ api: "xhr", inVendoredCodeOnly: true, libraries: ["vditor"] }],
        hosts: [{ host: "cdn.example.org", inVendoredCode: true, libraries: ["vditor"] }],
      },
    } as unknown as Analysis;
    const next = relabel(analysis, new Set(["vditor"]));
    expect(next.capabilities.map((c) => c.libraries)).toEqual([
      [UNNAMED_LIBRARY, "katex"],
      ["katex"],
    ]);
    expect(next.capabilities[0]?.inVendoredCodeOnly).toBe(true);
    expect(next.network.apis[0]?.libraries).toEqual([UNNAMED_LIBRARY]);
    expect(next.network.hosts[0]?.libraries).toEqual([UNNAMED_LIBRARY]);
    expect(next.network.hosts[0]?.inVendoredCode).toBe(true);
    expect(relabel(analysis, new Set())).toBe(analysis);
  });
});
