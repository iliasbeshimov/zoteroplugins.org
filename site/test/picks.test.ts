import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { shownPlugins } from "../src/lib/atlas.ts";
import { PICK_GRADES, PICKS, weekPicks } from "../src/lib/picks.ts";

/** Width and height from a JPEG's start-of-frame marker. */
function jpegSize(file: string): [number, number] {
  const b = readFileSync(file);
  let i = 2;
  while (i < b.length) {
    const marker = b[i + 1] ?? 0;
    const len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    i += 2 + len;
  }
  return [0, 0];
}

describe("our picks", () => {
  const bySlug = new Map(shownPlugins().map((p) => [p.slug, p]));

  it("names listed plugins once each, with a screenshot of the stated size", () => {
    expect(new Set(PICKS.map((k) => k.slug)).size).toBe(PICKS.length);
    for (const k of PICKS) {
      expect(bySlug.has(k.slug), k.slug).toBe(true);
      const file = new URL(`../public${k.shot}`, import.meta.url).pathname;
      expect(existsSync(file), file).toBe(true);
      expect(jpegSize(file), k.slug).toEqual([k.w, k.h]);
      expect(k.alt.length).toBeGreaterThan(20);
    }
  });

  it("has more than three to choose from, and at least three that qualify today", () => {
    expect(PICKS.length).toBeGreaterThan(3);
    const ok = PICKS.filter((k) => {
      const p = bySlug.get(k.slug);
      return p?.currentOk && PICK_GRADES.has(p.grade);
    });
    expect(ok.length).toBeGreaterThanOrEqual(3);
  });

  it("turns every week: ours first, two new plugins beside it, the same all week", () => {
    const day = 86_400_000;
    const mon = Date.UTC(2026, 11, 14);
    const a = weekPicks(PICKS, mon);
    expect(a[0]?.ours).toBe(true);
    expect(weekPicks(PICKS, mon + 6 * day + day - 1).map((k) => k.slug)).toEqual(
      a.map((k) => k.slug),
    );
    const b = weekPicks(PICKS, mon + 7 * day);
    expect(new Set(b.map((k) => k.slug))).toEqual(new Set(PICKS.map((k) => k.slug)));
    expect(b.slice(1, 3).some((k) => a.slice(1, 3).some((j) => j.slug === k.slug))).toBe(false);
  });

  it("has enough picks that qualify today for weeks without repeating", () => {
    const ok = PICKS.filter((k) => {
      const p = bySlug.get(k.slug);
      return !k.ours && p?.currentOk && PICK_GRADES.has(p.grade);
    });
    // Two new picks a week, so ten that qualify last five weeks without a repeat. Zotero 11, current since
    // 2026-12-22, took the list from 12 to 11; add a pick before it falls under ten.
    expect(ok.length).toBeGreaterThanOrEqual(10);
  });
});
