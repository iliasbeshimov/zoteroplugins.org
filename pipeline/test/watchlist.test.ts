import type { Catalog, Release } from "@atlas/schema";
import { describe, expect, it } from "vitest";
import { buildWatchlist, ecosystemOf, parsePackageLabel } from "../src/profile/watchlist.ts";

describe("watchlist", () => {
  it("reads the scanner's package labels", () => {
    expect(parsePackageLabel("zotero-mcp-server")).toEqual({
      name: "zotero-mcp-server",
      pinned: null,
    });
    expect(parsePackageLabel("babeldoc 0.6.4")).toEqual({ name: "babeldoc", pinned: "0.6.4" });
    expect(parsePackageLabel("@openai/codex")).toEqual({ name: "@openai/codex", pinned: null });
    expect(parsePackageLabel("pdf2zh_next[gui]")).toEqual({ name: "pdf2zh_next", pinned: null });
  });

  it("tells npm from PyPI by the name and the command", () => {
    expect(ecosystemOf("@openai/codex", [])).toBe("npm");
    expect(ecosystemOf("PyMuPDF", [])).toBe("pypi");
    expect(ecosystemOf("zotero-mcp-server", ['["-m","pip","install","zotero-mcp-server"]'])).toBe(
      "pypi",
    );
    expect(ecosystemOf("tsx", ['spawn("npx", ["tsx", script])'])).toBe("npm");
    expect(ecosystemOf("requests", ["runProcessChecked(envPython, ["])).toBe("pypi");
    expect(ecosystemOf("numpy", ["["])).toBe("both");
  });

  it("lists each package once with the plugins that run it, and every repository", () => {
    const plugin = (slug: string, version: string) => ({
      slug,
      name: slug,
      id: `${slug}@example.org`,
      repo: `https://github.com/Owner/${slug}`,
      version,
    });
    const catalog = {
      plugins: [plugin("a", "1.0"), plugin("b", "2.0"), plugin("c", "3.0")],
    } as unknown as Catalog;
    const doc = (version: string, packages: string[], snippet: string) =>
      ({
        version,
        analysis: {
          capabilities: [
            {
              id: "package-run",
              evidence: [{ kind: "code", snippet }],
              details: { packages },
            },
          ],
        },
      }) as unknown as Release;
    const releases: Record<string, Release[]> = {
      a: [doc("1.0", ["zotero-mcp-server"], "uv tool install zotero-mcp-server")],
      b: [
        doc("1.9", ["old-package"], "pip install old-package"),
        doc("2.0", ["zotero-mcp-server", "babeldoc 0.6.4"], "python -m pip install"),
      ],
      c: [],
    };
    const list = buildWatchlist(catalog, (s) => releases[s] ?? [], "2026-12-10T00:00:00Z");
    expect(list.plugins.map((p) => p.repo)).toEqual(["owner/a", "owner/b", "owner/c"]);
    expect(list.packages.map((p) => [p.name, p.ecosystem, p.pinned, p.plugins.length])).toEqual([
      ["babeldoc", "pypi", "0.6.4", 1],
      ["zotero-mcp-server", "pypi", null, 2],
    ]);
    expect(list.packages[1]?.plugins[0]).toEqual({
      slug: "a",
      name: "a",
      addon: "a@example.org",
      repo: "owner/a",
      version: "1.0",
    });
  });
});
