import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Catalog, PluginProfile } from "@atlas/schema";
import { describe, expect, it } from "vitest";
import {
  cell,
  compact,
  FLAGGED_MAX,
  fillReadme,
  readmeBlocks,
  readmeStats,
  writeReadmeStats,
} from "../src/profile/readme.ts";

/** Only the fields the README reads. */
function plugin(o: {
  slug: string;
  name?: string;
  grade: string;
  downloads?: number;
  status?: string;
  because?: string;
}) {
  return {
    slug: o.slug,
    name: o.name ?? o.slug,
    repo: `https://github.com/dev/${o.slug}`,
    page: `https://zoteroplugins.org/p/${o.slug}`,
    summary: null,
    grade: o.grade,
    because: o.because ?? "every code check came out low",
    current: { zotero: "10.0.10", status: o.status ?? "compatible" },
    downloads: o.downloads ?? 10,
  };
}
const catalogOf = (plugins: ReturnType<typeof plugin>[]) => ({ plugins }) as unknown as Catalog;
const profiles = (n: number, tested: string[] = []) =>
  Array.from({ length: n }, (_, i) => ({
    trust: { tested: tested[i] ? { verdict: tested[i] } : null },
  })) as unknown as PluginProfile[];

describe("README numbers", () => {
  it("counts every card as tracked and grades only the listed plugins", () => {
    const s = readmeStats(
      profiles(5, ["as-described", "unexpected", "as-described"]),
      catalogOf([
        plugin({ slug: "a", grade: "A+" }),
        plugin({ slug: "b", grade: "A" }),
        plugin({ slug: "c", grade: "C" }),
      ]),
      "2026-12-10T03:20:00Z",
    );
    expect(s).toMatchObject({
      asOf: "2026-12-10",
      tracked: 5,
      listed: 3,
      tested: 3,
      asDescribed: 2,
    });
    expect(s.grades.map((g) => [g.grade, g.count])).toEqual([
      ["A+", 1],
      ["A", 1],
      ["B", 0],
      ["C", 1],
      ["–", 0],
    ]);
  });

  it("lists widely downloaded C plugins that work with today's Zotero, one row per name", () => {
    const s = readmeStats(
      profiles(1),
      catalogOf([
        plugin({
          slug: "big-c",
          grade: "C",
          downloads: 8_000_000,
          because: "it runs encrypted code",
        }),
        plugin({ slug: "big-b", grade: "B", downloads: 9_000_000 }),
        plugin({ slug: "small-c", grade: "C", downloads: 99_999 }),
        plugin({ slug: "old-c", grade: "C", downloads: 500_000, status: "incompatible" }),
        plugin({ slug: "dup-1", name: "Doc2X", grade: "C", downloads: 300_000 }),
        plugin({ slug: "dup-2", name: "Doc2X", grade: "C", downloads: 200_000 }),
        plugin({ slug: "sci-hub-c", grade: "C", downloads: 400_000 }),
      ]),
      "2026-12-10",
    );
    expect(s.flagged.map((p) => p.page.split("/").at(-1))).toEqual(["big-c", "dup-1"]);
    expect(s.flagged[0]).toMatchObject({ downloads: 8_000_000, because: "it runs encrypted code" });
    expect(s.allC).toBe(6);
  });

  it(`stops at ${FLAGGED_MAX} rows`, () => {
    const many = Array.from({ length: FLAGGED_MAX + 3 }, (_, i) =>
      plugin({ slug: `c${i}`, grade: "C", downloads: 200_000 + i }),
    );
    expect(readmeStats(profiles(1), catalogOf(many), "2026-12-10").flagged).toHaveLength(
      FLAGGED_MAX,
    );
  });

  it("writes the badge, the grade table and the C list", () => {
    const blocks = readmeBlocks(
      readmeStats(
        profiles(2282),
        catalogOf([
          plugin({
            slug: "zotero-reference",
            name: "Ethereal Reference",
            grade: "C",
            downloads: 8_059_940,
            because: "it runs encrypted code we can't read",
          }),
          plugin({ slug: "a", grade: "A+" }),
        ]),
        "2026-12-10",
      ),
    );
    expect(blocks.badge).toContain("plugins%20tracked-2%2C282-5b3fc4");
    expect(blocks.badge).toContain('alt="2,282 plugins tracked"');
    expect(blocks.numbers).toContain("Counted by the census on 10 December 2026.");
    expect(blocks.numbers).toContain(
      "| [**A+**](https://zoteroplugins.org/browse?grade=A%2B) | Recommended, tested in Zotero | 1 | 50% |",
    );
    expect(blocks.numbers).toContain(
      "| [Ethereal Reference](https://zoteroplugins.org/p/zotero-reference) | 8.1M | it runs encrypted code we can't read |",
    );
    expect(blocks.numbers).toContain(
      "[All 1 plugins graded C](https://zoteroplugins.org/browse?grade=C)",
    );
  });

  it("leaves the C list out when no plugin qualifies", () => {
    const s = readmeStats(
      profiles(1),
      catalogOf([plugin({ slug: "a", grade: "A" })]),
      "2026-12-10",
    );
    expect(readmeBlocks(s).numbers).not.toContain("don't recommend");
  });
});

describe("README cells", () => {
  it("escapes Markdown and HTML in text from a plugin's files", () => {
    expect(cell("a | b <img src=x> [link](y) *x* `c` & d")).toBe(
      "a \\| b \\<img src=x\\> \\[link\\](y) \\*x\\* \\`c\\` \\& d",
    );
  });

  it("doesn't let a package name read as a GitHub @-mention", () => {
    expect(cell("a bundled package (@nutstore/sso-js)")).toBe(
      "a bundled package (\\@nutstore/sso-js)",
    );
  });

  it("puts host names and URLs in code spans, so GitHub doesn't link them", () => {
    expect(cell("contacts www.douban.com and find.nlc.cn")).toBe(
      "contacts `www.douban.com` and `find.nlc.cn`",
    );
    expect(cell("sends keys unencrypted (http://) to api.fanyi.baidu.com")).toBe(
      "sends keys unencrypted (`http://`) to `api.fanyi.baidu.com`",
    );
    expect(cell("version 0.18.1, e.g. this")).toBe("version 0.18.1, e.g. this");
  });

  it("shortens download counts", () => {
    expect([8_059_940, 1_993_942, 15_090_051, 627_973, 999].map(compact)).toEqual([
      "8.1M",
      "2.0M",
      "15M",
      "628k",
      "999",
    ]);
  });
});

describe("README markers", () => {
  it("fills inline and block markers and reports missing ones", () => {
    const { text, missing } = fillReadme(
      "<p><!-- census:badge -->old<!-- /census:badge --></p>\n\n<!-- census:numbers -->\nold\nlines\n<!-- /census:numbers -->\nrest\n",
      { badge: "B", numbers: "N1\nN2", gone: "x" },
    );
    expect(text).toBe(
      "<p><!-- census:badge -->B<!-- /census:badge --></p>\n\n<!-- census:numbers -->\nN1\nN2\n<!-- /census:numbers -->\nrest\n",
    );
    expect(missing).toEqual(["gone"]);
  });

  it("leaves a README without markers as it is, and says so", async () => {
    const dir = await mkdtemp(join(tmpdir(), "readme-"));
    const file = join(dir, "README.md");
    await writeFile(file, "# Hand-written\n");
    const log: string[] = [];
    await writeReadmeStats(profiles(1), catalogOf([]), "2026-12-10", (m) => log.push(m), file);
    expect(await readFile(file, "utf8")).toBe("# Hand-written\n");
    expect(log[0]).toContain("no <!-- census:badge");
  });

  it("is a warning, not a failure, when README.md is missing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "readme-"));
    const log: string[] = [];
    await writeReadmeStats(
      profiles(1),
      catalogOf([]),
      "2026-12-10",
      (m) => log.push(m),
      join(dir, "README.md"),
    );
    expect(log).toEqual(["README.md: not found, numbers not written"]);
  });
});
