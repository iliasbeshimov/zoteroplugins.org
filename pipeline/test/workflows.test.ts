import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// What our workflows run is fixed in the repository: every action at a commit (the release in a
// comment, which the security watch checks), and no tool fetched as "newest" at run time.
const root = fileURLToPath(new URL("../../", import.meta.url));
const SKIP = new Set(["node_modules", "data", ".git", ".cache", "dist"]);

function workflowFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) workflowFiles(p, out);
    else if (
      /\.ya?ml$/.test(e.name) &&
      (/\/\.github\/workflows$/.test(dir) || /^action\.ya?ml$/.test(e.name))
    )
      out.push(p);
  }
  return out;
}

const files = workflowFiles(root).map((p) => ({
  path: relative(root, p),
  text: readFileSync(p, "utf8"),
}));

describe("workflows", () => {
  it("are found, nested repositories' included", () => {
    const paths = files.map((f) => f.path);
    expect(paths).toContain(".github/workflows/ci.yml");
    expect(paths).toContain("zotero-atlas/.github/workflows/release.yml");
  });

  it("use actions pinned to a commit, with the release in a comment", () => {
    const loose: string[] = [];
    for (const f of files) {
      for (const m of f.text.matchAll(/^[ \t-]*uses:[ \t]*['"]?([^\s'"#]+)['"]?[ \t]*(#.*)?$/gm)) {
        const spec = m[1] ?? "";
        const comment = m[2] ?? "";
        if (spec.startsWith("./") || spec.startsWith("docker://")) continue;
        if (!/@[0-9a-f]{40}$/.test(spec) || !/^#\s*v\d+\.\d+\.\d+\s*$/.test(comment))
          loose.push(`${f.path}: ${spec} ${comment}`);
      }
    }
    // Pin with the commit the release tag points at, e.g.
    //   gh api repos/actions/checkout/git/ref/tags/v7.0.1 --jq .object.sha   (follow an annotated tag)
    //   uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
    expect(loose).toEqual([]);
  });

  it("don't fetch tools at run time (npx): run what the lockfile pins with pnpm exec", () => {
    const npx = files.filter((f) => /^(?![ \t]*#).*\bnpx\b/m.test(f.text)).map((f) => f.path);
    expect(npx).toEqual([]);
  });
});
