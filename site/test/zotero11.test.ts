import { describe, expect, it } from "vitest";
import { allPlugins, basisText, currentBasis, type Plugin } from "../src/lib/atlas.ts";

const plugin = (o: Partial<Plugin>) =>
  ({ currentOk: true, currentMajor: 11, declaredMax: 11, liveTest: null, ...o }) as Plugin;
const test = (zotero: string, verdict = "as-described") => ({
  zotero,
  verdict,
  date: "1 Jan 2027",
});

describe("what stands behind a plugin's support for the current Zotero", () => {
  it("counts a live test only in the current major, and only when the plugin loaded", () => {
    expect(currentBasis(plugin({ liveTest: test("11.0") }))).toBe("tested");
    expect(currentBasis(plugin({ liveTest: test("11.0", "unexpected") }))).toBe("tested");
    expect(currentBasis(plugin({ liveTest: test("11.0", "not-loaded") }))).toBe("declared");
    expect(currentBasis(plugin({ liveTest: test("10.0.3") }))).toBe("declared");
  });

  it("tells a plugin that names the version from one that accepts any", () => {
    expect(currentBasis(plugin({}))).toBe("declared");
    expect(currentBasis(plugin({ declaredMax: "any" }))).toBe("open");
    expect(currentBasis(plugin({ declaredMax: 99 }))).toBe("open");
    expect(currentBasis(plugin({ currentOk: false, declaredMax: 10 }))).toBeNull();
  });

  it("never says we tested a plugin we didn't run in the current Zotero", () => {
    for (const p of allPlugins()) {
      if (!p.currentOk) expect(basisText(p), p.slug).toBe("");
      else if (Number.parseInt(p.liveTest?.zotero ?? "0", 10) !== p.currentMajor)
        expect(basisText(p), p.slug).toContain("we haven't tested it");
    }
  });
});
