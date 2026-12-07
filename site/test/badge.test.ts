import { describe, expect, it } from "vitest";
import { downloadsBadge, flatBadge, metric, textWidth } from "../src/lib/badge.ts";

describe("metric", () => {
  it("writes counts the way shields.io does", () => {
    expect(metric(0)).toBe("0");
    expect(metric(999)).toBe("999");
    expect(metric(1000)).toBe("1k");
    expect(metric(15432)).toBe("15k");
    expect(metric(1250000)).toBe("1.3M");
  });

  it("rounds at the edges like shields.io", () => {
    expect(metric(1049)).toBe("1k");
    expect(metric(1050)).toBe("1.1k");
    expect(metric(9950)).toBe("9.9k");
    expect(metric(9999)).toBe("10k");
    expect(metric(999499)).toBe("999k");
    expect(metric(999500)).toBe("1M");
    expect(metric(1000000)).toBe("1M");
    expect(metric(12345678)).toBe("12M");
  });
});

describe("downloads badge", () => {
  // img.shields.io/badge/downloads-777-3a9e4a, fetched 2026-12-07.
  const SHIELDS_777 =
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="20" role="img" aria-label="downloads: 777"><title>downloads: 777</title><filter id="blur"><feGaussianBlur stdDeviation="16"/></filter><linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient><clipPath id="r"><rect width="100" height="20" rx="3"/></clipPath><g clip-path="url(#r)"><rect width="69" height="20" fill="#555"/><rect x="69" width="31" height="20" fill="#3a9e4a"/><rect width="100" height="20" fill="url(#s)"/></g><g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="110"><g transform="scale(.1)"><g aria-hidden="true" fill="#010101"><text x="355" y="150" fill-opacity=".8" filter="url(#blur)" textLength="590">downloads</text><text x="355" y="150" fill-opacity=".3" textLength="590">downloads</text></g><text x="355" y="140" textLength="590">downloads</text></g><g transform="scale(.1)"><g aria-hidden="true" fill="#010101"><text x="835" y="150" fill-opacity=".8" filter="url(#blur)" textLength="210">777</text><text x="835" y="150" fill-opacity=".3" textLength="210">777</text></g><text x="835" y="140" textLength="210">777</text></g></g></svg>';

  it("matches shields.io's flat badge exactly", () => {
    expect(downloadsBadge(777)).toBe(SHIELDS_777);
  });

  it("is as wide as shields.io makes it", () => {
    const width = (svg: string) => Number(/^<svg[^>]* width="(\d+)"/.exec(svg)?.[1]);
    // Widths of the same badges from img.shields.io.
    expect(width(downloadsBadge(0))).toBe(86);
    expect(width(downloadsBadge(1000))).toBe(92);
    expect(width(downloadsBadge(15432))).toBe(100);
    expect(width(downloadsBadge(1250000))).toBe(106);
  });

  it("says so when the count is unknown", () => {
    expect(downloadsBadge(null)).toContain('aria-label="downloads: —"');
    expect(textWidth("—")).toBe(11);
  });

  it("escapes its text", () => {
    const svg = flatBadge('a<b"', "&", "#000");
    expect(svg).toContain("a&lt;b&quot;: &amp;");
    expect(svg).not.toContain('a<b"');
  });
});
