import { updated } from "@atlas/schema";
import { describe, expect, it } from "vitest";
import type { Plugin } from "../src/lib/atlas.ts";

const NOW = Date.parse("2026-12-12T03:00:00Z");
const DAY = 86_400_000;
const daysAgo = (d: number) => new Date(NOW - d * DAY).toISOString();
const plugin = (slug: string, o: Partial<Plugin> = {}): Plugin =>
  ({
    slug,
    repo: `o/${slug}`,
    grade: "A",
    currentOk: true,
    inUse: 10_000,
    releasedAt: daysAgo(1),
    ...o,
  }) as Plugin;

describe("updated this week", () => {
  it("lists releases from the last seven days, most used first", () => {
    const ps = [
      plugin("small", { inUse: 2_000 }),
      plugin("big", { inUse: 90_000, releasedAt: daysAgo(6.9) }),
      plugin("mid", { inUse: 20_000 }),
      plugin("old", { inUse: 99_000, releasedAt: daysAgo(7) }),
    ];
    expect(updated(ps, NOW, new Set(), 6).map((p) => p.slug)).toEqual(["big", "mid", "small"]);
  });

  it("leaves out poor grades, small plugins, ones that don't work with the current Zotero, unknown dates and skipped ones", () => {
    const ps = [
      plugin("c-grade", { grade: "C" }),
      plugin("ungraded", { grade: "–" }),
      plugin("small", { inUse: 999 }),
      plugin("no-use", { inUse: null }),
      plugin("old-zotero", { currentOk: false }),
      plugin("no-date", { releasedAt: null }),
      plugin("shown-above"),
      plugin("ok", { grade: "B" }),
    ];
    expect(updated(ps, NOW, new Set(["shown-above"]), 6).map((p) => p.slug)).toEqual(["ok"]);
  });

  it("shows at most n", () => {
    const ps = Array.from({ length: 9 }, (_, i) => plugin(`p${i}`, { inUse: 1_000 + i }));
    expect(updated(ps, NOW, new Set(), 6)).toHaveLength(6);
  });
});
