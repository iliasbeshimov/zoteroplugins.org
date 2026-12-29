import { Catalog, type PluginProfile, PublicRatings, type Release } from "@atlas/schema";
import { describe, expect, it } from "vitest";
import {
  buildCatalog,
  type CatalogSources,
  catalogEntry,
  previousReleases,
  serializeCatalog,
} from "../src/profile/catalog.ts";
import { serializeRatings } from "../src/profile/ratings.ts";

/** A listed plugin with one release, as the catalogue reads it. */
function profile(o: {
  slug?: string;
  hidden?: boolean;
  kind?: "plugin" | "legacy" | "no-release";
  install?: boolean;
  label?: string;
  reasons?: string[];
  tested?: boolean;
  check?: { result: string; version: string | null; label: string | null };
  builds?: { asset: string; supports: number[]; releaseFile: string }[];
  blocked?: string;
  description?: string | null;
}): PluginProfile {
  const slug = o.slug ?? "demo";
  const label = o.label ?? "low-concern";
  return {
    slug,
    repo: `dev/${slug}`,
    repoName: `Dev/${slug}`,
    name: "Demo",
    listing: { kind: o.kind ?? "plugin", hiddenByDefault: o.hidden ?? false, hiddenReason: null },
    links: {
      repo: `https://github.com/dev/${slug}`,
      homepage: null,
      issues: `https://github.com/dev/${slug}/issues`,
      releases: `https://github.com/dev/${slug}/releases`,
    },
    about: {
      githubDescription: o.description === undefined ? "Cites things in Word" : o.description,
      manifestDescription: null,
      topics: [],
      categoryHint: null,
    },
    languages: {
      docs: ["en"],
      docsAlternates: [],
      ui: [],
      chineseOnlyDocs: false,
      chineseOnlyUi: false,
    },
    popularity: { stars: 10, forks: 0, contributors: 1, downloads: 500, latestDownloads: 5 },
    maintenance: { status: "active", lastReleaseAt: "2026-10-01T00:00:00Z" },
    compatibility: {
      supports: [9, 10],
      minVersion: "9.0",
      maxVersion: "10.*",
      current: { major: 10, zoteroVersion: "10.0.7", status: "compatible" },
      previous: null,
      next: null,
      blockedByZotero: o.blocked ? { reason: o.blocked, source: "https://example.org" } : null,
    },
    install:
      o.install === false
        ? null
        : {
            version: "1.2.0",
            tag: "v1.2.0",
            publishedAt: "2026-10-01T00:00:00Z",
            prerelease: false,
            asset: {
              name: "demo.xpi",
              url: `https://github.com/dev/${slug}/releases/download/v1.2.0/demo.xpi`,
              size: 100,
              sha256: "a".repeat(64),
            },
            otherAssets: [],
            autoUpdates: true,
            ...(o.builds ? { builds: o.builds } : {}),
            ...(o.check ? { updates: { kind: "this-project", check: o.check } } : {}),
            releaseFile: `${slug}/1.2.0.json`,
          },
    addonId: "demo@example.org",
    scan: { status: "analyzed", reason: null },
    requirementsHints: {
      aiServices: ["OpenAI"],
      otherServices: [],
      storesCredentials: true,
      localModels: true,
      launchesPrograms: false,
    },
    trust: {
      overall: { label, reasons: o.reasons ?? [] },
      inputs: { currentZotero: "10.0.7", analyzerVersion: "0.13.1" },
      tested: o.tested ? { verdict: "as-described", zotero: "10.0.7" } : null,
      appliesTo: { version: "1.2.0" },
      rulesVersion: "0.9.0-preview",
    },
    requirements: null,
    categories: null,
  } as unknown as PluginProfile;
}

const release = (asset: string, sha: string): Release =>
  ({
    asset: {
      name: asset,
      url: `https://github.com/dev/demo/releases/download/v1.2.0/${asset}`,
      sha256: sha,
    },
    manifest: { strictMinVersion: "7.0", strictMaxVersion: "8.*" },
  }) as unknown as Release;

const sources = (overrides: Partial<CatalogSources> = {}): CatalogSources => ({
  summaries: {},
  requirements: {},
  release: () => null,
  ...overrides,
});

describe("catalogEntry", () => {
  it("carries the grade, the because line, the file and what it needs", () => {
    const e = catalogEntry(profile({ tested: true }), sources());
    expect(e).toMatchObject({
      slug: "demo",
      id: "demo@example.org",
      page: "https://zoteroplugins.org/p/demo",
      grade: "A+",
      because:
        "every code check came out low, and our live test in Zotero found nothing unexpected",
      version: "1.2.0",
      supports: [9, 10],
      current: { zotero: "10.0.7", status: "compatible" },
      file: { name: "demo.xpi", sha256: "a".repeat(64), min: "9.0", max: "10.*" },
      builds: [],
      update: null,
      blocked: null,
      tested: { zotero: "10.0.7", verdict: "as-described" },
      needs: { apiKey: "unknown", services: ["OpenAI"], localModel: true, launchesPrograms: false },
      jobs: ["citing", "ai"],
      summary: "Cites things in Word",
    });
  });

  it("prefers the site's summary and the reviewed requirements", () => {
    const e = catalogEntry(
      profile({}),
      sources({
        summaries: { "Dev/demo": { does: "Reviewed one-liner." } },
        requirements: {
          demo: { apiKey: { need: "required", services: ["Anthropic"] }, localModel: "no" },
        },
      }),
    );
    expect(e?.summary).toBe("Reviewed one-liner.");
    expect(e?.needs).toEqual({
      apiKey: "required",
      services: ["Anthropic"],
      localModel: true, // the code talks to a local model even if the review didn't confirm it
      launchesPrograms: false,
    });
  });

  it("leaves out hidden plugins, Zotero 6 plugins and plugins with nothing to install", () => {
    expect(catalogEntry(profile({ hidden: true }), sources())).toBeNull();
    expect(catalogEntry(profile({ kind: "legacy" }), sources())).toBeNull();
    expect(catalogEntry(profile({ install: false }), sources())).toBeNull();
  });

  it("says what the update address offers when it's a different file, by grade", () => {
    const worse = catalogEntry(
      profile({ check: { result: "different-file", version: "1.3.0", label: "high-concern" } }),
      sources(),
    );
    expect(worse?.update).toEqual({ version: "1.3.0", grade: "C", sha256: null });
    const unknown = catalogEntry(
      profile({ check: { result: "different-file", version: "1.3.0", label: null } }),
      sources(),
    );
    expect(unknown?.update).toEqual({ version: "1.3.0", grade: "–", sha256: null });
    const same = catalogEntry(
      profile({ check: { result: "same-file", version: "1.2.0", label: null } }),
      sources(),
    );
    expect(same?.update).toBeNull();
  });

  it("lists the other builds with their own hash and range, from their release documents", () => {
    const e = catalogEntry(
      profile({
        builds: [
          { asset: "demo.xpi", supports: [9, 10], releaseFile: "demo/1.2.0.json" },
          { asset: "demo-zotero7.xpi", supports: [7, 8], releaseFile: "demo/1.2.0+z7.json" },
        ],
      }),
      sources({
        release: (f) =>
          f === "demo/1.2.0+z7.json" ? release("demo-zotero7.xpi", "b".repeat(64)) : null,
      }),
    );
    expect(e?.builds).toEqual([
      {
        name: "demo-zotero7.xpi",
        url: "https://github.com/dev/demo/releases/download/v1.2.0/demo-zotero7.xpi",
        sha256: "b".repeat(64),
        supports: [7, 8],
        min: "7.0",
        max: "8.*",
      },
    ]);
  });

  it("grades B and C from the label, and the blocklist reason comes through", () => {
    const b = catalogEntry(
      profile({ label: "review-details", reasons: ["Launches programs on your computer"] }),
      sources(),
    );
    expect(b?.grade).toBe("B");
    expect(b?.because).toBe("it launches programs on your computer");
    const c = catalogEntry(
      profile({
        label: "high-concern",
        reasons: ["Obfuscated code"],
        blocked: "Crashes Zotero 10",
      }),
      sources(),
    );
    expect(c?.grade).toBe("C");
    expect(c?.blocked).toBe("Crashes Zotero 10");
  });
});

describe("buildCatalog", () => {
  it("writes one plugin per line, most downloaded first, and validates against the schema", () => {
    const profiles = [
      profile({ slug: "b-plugin" }),
      profile({ slug: "a-plugin" }),
      profile({ hidden: true, slug: "hidden" }),
    ];
    const catalog = buildCatalog(profiles, sources(), "2026-11-03T00:00:00.000Z");
    expect(catalog.currentZotero).toBe("10.0.7");
    expect(catalog.plugins.map((p) => p.slug)).toEqual(["a-plugin", "b-plugin"]);
    const text = serializeCatalog(catalog);
    const lines = text.trimEnd().split("\n");
    expect(lines[0]).toMatch(/^\{"schemaVersion":1,.*"plugins":\[$/);
    expect(lines.length).toBe(4); // header, two plugins, closing
    expect(Catalog.parse(JSON.parse(text))).toEqual(catalog);
  });
});

describe("ratings in the catalogue", () => {
  const summary = (count: number, average: number | null) => ({
    count,
    average,
    stars: [0, 0, 0, 0, count],
  });
  it("carries the count and average of all versions and of the version listed", () => {
    const e = catalogEntry(profile({}), {
      ...sources(),
      ratings: {
        demo: {
          all: summary(14, 4.6),
          versions: { "1.1.0": summary(3, 4.0), "1.2.0": summary(11, 4.8) },
          reviews: [],
        },
      },
    });
    expect(e?.version).toBe("1.2.0");
    expect(e?.ratings).toEqual({ count: 14, average: 4.6, version: { count: 11, average: 4.8 } });
  });
  it("is null with no ratings, and the catalogue still validates", () => {
    const e = catalogEntry(profile({}), sources());
    expect(e?.ratings).toBeNull();
    const catalog = buildCatalog([profile({})], sources(), "2026-11-03T00:00:00.000Z");
    expect(Catalog.parse(JSON.parse(serializeCatalog(catalog)))).toEqual(catalog);
  });
});

describe("ratings.json", () => {
  it("one plugin per line, sorted, and it reads back against the schema", () => {
    const r = {
      generatedAt: "2026-11-07T00:00:00.000Z",
      plugins: {
        zoplicate: {
          all: { count: 1, average: 1, stars: [1, 0, 0, 0, 0] },
          versions: { "5.1.1": { count: 1, average: 1, stars: [1, 0, 0, 0, 0] } },
          reviews: [
            {
              stars: 1,
              version: "5.1.1",
              text: "Crashed on start",
              by: "Zotero Atlas user",
              from: "zotero-atlas" as const,
              zotero: "10.0.7",
              usedDays: 0,
              posted: "2026-11-06",
            },
          ],
        },
        notero: {
          all: { count: 1, average: 4, stars: [0, 0, 0, 1, 0] },
          versions: { "2.1.0": { count: 1, average: 4, stars: [0, 0, 0, 1, 0] } },
          reviews: [],
        },
      },
    };
    const text = serializeRatings(r);
    const lines = text.trimEnd().split("\n");
    expect(lines.length).toBe(4);
    expect(lines[1]).toMatch(/^"notero":/);
    expect(PublicRatings.parse(JSON.parse(text))).toEqual(r);
  });
});

describe("previousReleases", () => {
  const doc = (
    version: string,
    o: { label?: string | null; prerelease?: boolean; sha?: string | null; max?: string } = {},
  ) =>
    ({
      version,
      prerelease: o.prerelease ?? false,
      asset: {
        name: `demo-${version}.xpi`,
        url: `https://github.com/o/demo/releases/download/v${version}/demo-${version}.xpi`,
        sha256: o.sha === undefined ? "a".repeat(64) : o.sha,
      },
      manifest: { strictMinVersion: "7.0", strictMaxVersion: o.max ?? "10.*" },
      trustCard: o.label === null ? null : { overall: { label: o.label ?? "low-concern" } },
    }) as unknown as Release;

  it("keeps up to three finished, analysed releases older than the listed one, newest first", () => {
    const prev = previousReleases(
      [
        doc("1.0.0"),
        doc("1.2.0"),
        doc("1.1.0", { label: "review-details" }),
        doc("0.9.0"),
        doc("1.1.5-beta.1", { prerelease: true }),
        doc("1.1.9", { sha: null }),
        doc("1.1.8", { label: null }),
        doc("1.3.0"),
      ],
      "1.2.0",
      11,
    );
    expect(prev.map((p) => p.version)).toEqual(["1.1.0", "1.0.0", "0.9.0"]);
    expect(prev[0]?.grade).toBe("B");
    expect(prev[1]?.grade).toBe("A");
    expect(prev[0]?.file).toMatchObject({
      name: "demo-1.1.0.xpi",
      sha256: "a".repeat(64),
      min: "7.0",
      max: "10.*",
      supports: [7, 8, 9, 10],
    });
  });

  it("offers no earlier release published after an advisory's freeze", () => {
    const at = (version: string, publishedAt: string) =>
      ({ ...doc(version), publishedAt }) as Release;
    const releasesOf = () => [
      at("1.1.0", "2026-09-01T00:00:00Z"),
      at("1.1.5", "2026-12-10T17:20:33Z"), // numbered below 1.2.0, published by whoever has the account
      at("1.0.0", "2026-08-01T00:00:00Z"),
    ];
    const listed = (freezes?: Map<string, string>) =>
      catalogEntry(
        profile({}),
        sources({ releasesOf, ...(freezes ? { freezes } : {}) }),
      )?.previous?.map((p) => p.version);
    expect(listed()).toEqual(["1.1.5", "1.1.0", "1.0.0"]);
    expect(listed(new Map([["dev/demo", "2026-10-01T00:00:00Z"]]))).toEqual(["1.1.0", "1.0.0"]);
  });

  it("takes a version's first document, so its own file wins over other builds", () => {
    const own = doc("1.0.0");
    const other = { ...doc("1.0.0"), asset: { ...doc("1.0.0").asset, name: "demo-z7.xpi" } };
    expect(previousReleases([own, other as Release], "2.0.0", 11)[0]?.file.name).toBe(
      "demo-1.0.0.xpi",
    );
  });
});

describe("lists and shelves in the catalogue", () => {
  const at = "2026-11-03T00:00:00.000Z";
  const withPopularity = (
    slug: string,
    inUse: number,
    createdAt: string,
    grade = "low-concern",
  ) => {
    const p = profile({ slug, label: grade });
    (p.popularity as { createdAt?: string }).createdAt = createdAt;
    return { p, inUse };
  };

  it("carries the tagline, else the summary's first sentence, the icon and the in-use estimate", () => {
    const tagged = catalogEntry(
      profile({ slug: "tagged" }),
      sources({
        taglines: { "Dev/tagged": "Cite in Word" },
        usage: new Map([["dev/tagged", 4200]]),
        icons: new Set(["tagged"]),
      }),
    );
    expect(tagged).toMatchObject({ line: "Cite in Word", icon: true, inUse: 4200 });
    const plain = catalogEntry(
      profile({ slug: "plain" }),
      sources({
        summaries: { "Dev/plain": { does: "Adds a button. It also does more." } },
        taglines: {},
        usage: new Map(),
        icons: new Set(),
      }),
    );
    expect(plain).toMatchObject({ line: "Adds a button.", icon: false, inUse: null });
  });

  it("carries how people ask for it, matched by owner/name ignoring case, and leaves it out when there are none", () => {
    const phrases = new Map([["dev/asked", ["merge duplicate items", "dedupe my library"]]]);
    const asked = catalogEntry(profile({ slug: "asked" }), sources({ phrases }));
    expect(asked?.ask).toEqual(["merge duplicate items", "dedupe my library"]);
    const quiet = catalogEntry(profile({ slug: "quiet" }), sources({ phrases }));
    expect(quiet && "ask" in quiet).toBe(false);
  });

  it("lists the jobs judged from the summary, main job first, as the site does", () => {
    const jobPicks = {
      "Dev/judged": { main: "translation", also: ["reading", "nope", "reading"] },
    };
    const judged = catalogEntry(profile({ slug: "judged" }), sources({ jobPicks }));
    expect(judged?.jobs).toEqual(["translation", "reading"]);
    // Not judged yet: the keyword guess, the same as without the picks loaded.
    const guessed = catalogEntry(profile({ slug: "guessed" }), sources({ jobPicks }));
    expect(guessed?.jobs).toEqual(catalogEntry(profile({ slug: "guessed" }), sources())?.jobs);
  });

  it("leaves the new fields and the shelves out when their sources aren't loaded", () => {
    const e = catalogEntry(profile({ slug: "old" }), sources());
    expect(e && "icon" in e).toBe(false);
    expect(e && "inUse" in e).toBe(false);
    expect(e && "ask" in e).toBe(false);
    expect(buildCatalog([profile({})], sources(), at).shelves).toBeUndefined();
  });

  it("writes New as B or better, created in the last 90 days, most used first; packs keep only listed slugs", () => {
    const rows = [
      withPopularity("fresh-a", 300, "2026-10-01T00:00:00Z"),
      withPopularity("fresh-b", 900, "2026-09-15T00:00:00Z"),
      withPopularity("fresh-c", 5000, "2026-10-10T00:00:00Z", "high-concern"),
      withPopularity("old", 9000, "2025-01-01T00:00:00Z"),
    ];
    const catalog = buildCatalog(
      rows.map((r) => r.p),
      sources({
        usage: new Map(rows.map((r) => [`dev/${r.p.slug}`, r.inUse])),
        growth: new Map(),
        icons: new Set(),
      }),
      at,
    );
    const shelves = catalog.shelves;
    expect(shelves?.new.map((n) => n.slug)).toEqual(["fresh-b", "fresh-a"]);
    expect(shelves?.new[0]?.since).toBe("2026-09-15T00:00:00Z");
    expect(shelves?.packs.length).toBeGreaterThan(0);
    // None of the demo slugs is in a pack, so every pack's plugin lists come out empty.
    expect(shelves?.packs.flatMap((k) => k.picks.flatMap((p) => p.plugins))).toEqual([]);
    expect(shelves?.picks).toEqual([]);
    expect(Catalog.parse(JSON.parse(serializeCatalog(catalog)))).toEqual(catalog);
  });

  it("writes Rising from the growth in stars, with the downloads check", () => {
    const rows = [
      withPopularity("riser", 20_000, "2024-01-01T00:00:00Z"),
      withPopularity("flat", 20_000, "2024-01-01T00:00:00Z"),
    ];
    const catalog = buildCatalog(
      rows.map((r) => r.p),
      sources({
        usage: new Map(rows.map((r) => [`dev/${r.p.slug}`, r.inUse])),
        growth: new Map([
          ["dev/riser", { stars: 80, downloads: 400 }],
          ["dev/flat", { stars: 90, downloads: 0 }],
        ]),
        icons: new Set(),
      }),
      at,
    );
    expect(catalog.shelves?.rising).toEqual([{ slug: "riser", stars: 80 }]);
  });
});
