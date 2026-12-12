import { describe, expect, test } from "vitest";
import { bySlug } from "../src/lib/atlas.ts";
import { handoffSlug, resolveSetup, SETUPS } from "../src/lib/setups.ts";

describe("setup pages", () => {
  test("slugs are unique and path-safe", () => {
    const slugs = SETUPS.map((s) => s.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const s of slugs) expect(s).toMatch(/^[a-z0-9][a-z0-9-]*$/);
  });

  test("every plugin, alert and setting names a plugin the catalogue has", () => {
    const by = bySlug();
    for (const s of SETUPS) {
      expect(() => resolveSetup(s)).not.toThrow();
      for (const a of s.alerts ?? []) expect(by[a.slug], `${s.slug}: ${a.slug}`).toBeDefined();
      const rows = new Set(s.plugins.map((r) => r.slug));
      for (const x of s.settings ?? [])
        if (x.plugin) expect(rows.has(x.plugin), `${s.slug}: ${x.plugin}`).toBe(true);
    }
  });

  test("Atlas's download is named for a plugin it installs by itself", () => {
    for (const s of SETUPS) {
      const rows = resolveSetup(s);
      const h = handoffSlug(rows);
      if (!h) continue;
      const p = bySlug()[h];
      expect(["A+", "A", "B"]).toContain(p.grade);
      expect(p.currentOk && !p.alert && !p.hidden).toBe(true);
    }
  });

  test("no email addresses in the data (the repository is public)", () => {
    expect(JSON.stringify(SETUPS)).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
  });
});
