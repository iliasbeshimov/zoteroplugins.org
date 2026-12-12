import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { changed, KEY, parseUrlset } from "../../scripts/indexnow.mjs";

const urlset = (rows: [string, string?][]) =>
  `<urlset>${rows.map(([u, m]) => `<url><loc>${u}</loc>${m ? `<lastmod>${m}</lastmod>` : ""}</url>`).join("\n")}</urlset>`;

describe("IndexNow after a deploy", () => {
  it("sends pages that are new, gone or have a new lastmod, and nothing else", () => {
    const before = parseUrlset(
      urlset([
        ["https://zoteroplugins.org/p/same", "2026-12-01"],
        ["https://zoteroplugins.org/p/updated", "2026-12-01"],
        ["https://zoteroplugins.org/p/gone", "2026-11-01"],
        ["https://zoteroplugins.org/about"],
      ]),
    );
    const after = parseUrlset(
      urlset([
        ["https://zoteroplugins.org/p/same", "2026-12-01"],
        ["https://zoteroplugins.org/p/updated", "2026-12-12"],
        ["https://zoteroplugins.org/p/new", "2026-12-12"],
        ["https://zoteroplugins.org/about"],
      ]),
    );
    expect(changed(before, after).sort()).toEqual([
      "https://zoteroplugins.org/p/gone",
      "https://zoteroplugins.org/p/new",
      "https://zoteroplugins.org/p/updated",
    ]);
  });

  it("serves the key file IndexNow checks", () => {
    const f = new URL(`../public/${KEY}.txt`, import.meta.url);
    expect(existsSync(f)).toBe(true);
    expect(readFileSync(f, "utf8")).toBe(KEY);
  });
});
