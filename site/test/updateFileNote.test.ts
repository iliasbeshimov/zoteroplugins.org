import { describe, expect, it } from "vitest";
import { allPlugins, bySlug } from "../src/lib/atlas.ts";

/**
 * Plugins whose update file raised their release's range: Zotero can mark them incompatible right
 * after an upgrade, before it reads that file again, so their page says how to turn them back on.
 */
describe("the after-upgrade note", () => {
  const compat = (slug: string) => bySlug()[slug]?.areas.find((a) => a.key === "compat");

  it("shows on exactly the pages that say the update file extends support", () => {
    let shown = 0;
    for (const p of allPlugins()) {
      const a = p.areas.find((x) => x.key === "compat");
      if (!a) continue;
      const raised = /its update file extends support/i.test(a.sub ?? "");
      expect(!!a.raisedByUpdateFile, p.slug).toBe(raised);
      if (raised) shown++;
    }
    expect(shown).toBeGreaterThan(0);
  });

  it("shows for scite, whose release stops at Zotero 8", () => {
    expect(compat("scite-zotero-plugin")?.raisedByUpdateFile).toBe(true);
  });

  it("is only on the compatibility area", () => {
    for (const p of allPlugins())
      for (const a of p.areas)
        if (a.key !== "compat") expect(a.raisedByUpdateFile, p.slug).toBeUndefined();
  });
});
