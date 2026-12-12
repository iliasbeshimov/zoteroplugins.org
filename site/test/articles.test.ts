import { existsSync, readdirSync, readFileSync } from "node:fs";
import { Article } from "@atlas/schema";
import { describe, expect, it } from "vitest";
import { inline, linkProblem, linksIn, plain } from "../src/lib/articles.ts";
import { allPlugins, ROOT } from "../src/lib/atlas.ts";

// The notes (data/articles/<slug>.json) are pushed by the articles workflow in the private
// outreach repository, which runs the same checks first; these keep a bad file off the site.
const dir = `${ROOT}articles/`;
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
const read = (f: string) => JSON.parse(readFileSync(dir + f, "utf8"));

/** Every piece of inline text in a note. */
function texts(a: Article): string[] {
  const out = [...a.lead, ...a.method];
  for (const s of a.sections)
    for (const b of s.blocks) {
      if (b.type === "p" || b.type === "note") out.push(b.text);
      if (b.type === "list") out.push(...b.items);
      if (b.type === "bars") out.push(b.caption);
      if (b.type === "table") out.push(...(b.caption ? [b.caption] : []), ...b.rows.flat());
    }
  return out;
}

describe("notes", () => {
  // One test per check over every file, so the suite also runs (and passes) before the first note.
  const notes = () => files.map((f) => ({ f, a: Article.parse(read(f)) }));

  it("are valid notes named after their slugs", () => {
    for (const { f, a } of notes()) {
      expect(`${a.slug}.json`, f).toBe(f);
      expect(a.dataAsOf <= a.publishedAt, f).toBe(true);
    }
  });

  it("link only to this site and the listed sources", () => {
    const bad = notes().flatMap(({ f, a }) =>
      texts(a)
        .flatMap(linksIn)
        .map(linkProblem)
        .filter((x) => x !== null)
        .map((x) => `${f}: ${x}`),
    );
    expect(bad).toEqual([]);
  });

  it("name only plugins the catalogue lists", () => {
    const known = new Map(allPlugins().map((p) => [p.slug, p]));
    const bad = notes().flatMap(({ f, a }) =>
      [
        ...a.sections.flatMap((s) =>
          s.blocks.flatMap((b) => (b.type === "plugins" ? b.slugs : [])),
        ),
        ...texts(a)
          .flatMap(linksIn)
          .flatMap((h) => h.match(/^\/p\/([a-z0-9-]+)$/)?.slice(1) ?? []),
      ]
        .filter((s) => !known.has(s) || known.get(s)?.hidden)
        .map((s) => `${f}: ${s}`),
    );
    expect(bad).toEqual([]);
  });
});

describe("inline text", () => {
  it("escapes everything but bold and allowed links", () => {
    expect(inline(`<script>x</script> **b** [card](/p/zoplicate)`)).toBe(
      `&lt;script&gt;x&lt;/script&gt; <strong>b</strong> <a href="/p/zoplicate">card</a>`,
    );
    expect(inline(`[docs](https://www.zotero.org/support/kb/x?a=1&b="2")`)).toBe(
      `<a href="https://www.zotero.org/support/kb/x?a=1&amp;b=&quot;2&quot;">docs</a>`,
    );
  });

  it("shows a link to anywhere else as its label only", () => {
    expect(inline("[repo](https://github.com/a/b)")).toBe("repo");
    expect(inline("[x](javascript:alert(1))")).toBe("x)");
    expect(inline("[x](//evil.example/p)")).toBe("x");
    expect(linkProblem("/p/zoplicate")).toBeNull();
    expect(linkProblem("http://www.zotero.org/")).toMatch(/https/);
    expect(linkProblem("https://github.com/a/b")).toMatch(/links only/);
  });

  it("drops markup for meta text", () => {
    expect(plain("**Two** of [three](/p/x)")).toBe("Two of three");
  });
});
