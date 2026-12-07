/**
 * README badges drawn the way shields.io draws its "flat" style, so a badge served from this site
 * looks like the shields one it stands in for and GitHub fetches it from here alone.
 */

/** Verdana's advance widths, in font units (2048 to the em), for the characters " " to "~". */
const VERDANA = [
  720, 806, 940, 1676, 1302, 2204, 1488, 550, 930, 930, 1302, 1676, 745, 930, 745, 930, 1302, 1302,
  1302, 1302, 1302, 1302, 1302, 1302, 1302, 1302, 930, 930, 1676, 1676, 1676, 1117, 2048, 1400,
  1404, 1430, 1578, 1295, 1177, 1588, 1539, 862, 931, 1419, 1140, 1726, 1532, 1612, 1235, 1612,
  1424, 1400, 1262, 1499, 1400, 2025, 1403, 1260, 1403, 930, 930, 930, 1676, 1302, 1302, 1230, 1276,
  1067, 1276, 1220, 720, 1276, 1296, 562, 705, 1212, 562, 1992, 1296, 1243, 1276, 1276, 874, 1067,
  807, 1296, 1212, 1676, 1212, 1212, 1076, 1300, 930, 1300, 1676,
];
const EM = 2048;
const FONT_PX = 11;

/** Width in px of `s` in Verdana 11px. Anything outside ASCII counts as a full em (an em dash is one). */
export function textWidth(s: string): number {
  let units = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    units += c >= 32 && c <= 126 ? VERDANA[c - 32] : EM;
  }
  return (units * FONT_PX) / EM;
}

/** shields.io rounds a text's width down, then up to an odd number of px. */
function preferredWidth(s: string): number {
  const w = Math.floor(textWidth(s));
  return w % 2 === 0 ? w + 1 : w;
}

const PREFIXES = ["k", "M", "G", "T", "P", "E", "Z", "Y"];

/** A count the way shields.io writes one (its `metric` formatter): 999, 1k, 1.2k, 15k, 1.3M. */
export function metric(n: number): string {
  const abs = Math.abs(n);
  const sign = n > 0 ? "" : "-";
  for (let i = PREFIXES.length - 1; i >= 0; i--) {
    const limit = 1000 ** (i + 1);
    if (abs < limit) continue;
    const scaled = abs / limit;
    if (scaled < 10) {
      // One decimal for small values, unless it's a 0.
      const one = scaled.toFixed(1);
      if (!one.endsWith("0")) return `${sign}${one}${PREFIXES[i]}`;
    }
    const rounded = Math.round(scaled);
    return rounded < 1000 ? `${sign}${rounded}${PREFIXES[i]}` : `${sign}1${PREFIXES[i + 1]}`;
  }
  return `${n}`;
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** One side's text, with shields' shadow under it; coordinates are tenths of a px. */
function text(s: string, x: number, width: number): string {
  const t = esc(s);
  const len = width * 10;
  return (
    `<g transform="scale(.1)"><g aria-hidden="true" fill="#010101">` +
    `<text x="${x}" y="150" fill-opacity=".8" filter="url(#blur)" textLength="${len}">${t}</text>` +
    `<text x="${x}" y="150" fill-opacity=".3" textLength="${len}">${t}</text></g>` +
    `<text x="${x}" y="140" textLength="${len}">${t}</text></g>`
  );
}

/**
 * A shields "flat" badge: label on grey, message on `color`, white text (so `color` must be dark).
 * Self-contained: no fonts, links or scripts. `textLength` holds each text to the width measured
 * here, so it fits where Verdana is missing.
 */
export function flatBadge(label: string, message: string, color: string): string {
  const lw = preferredWidth(label);
  const mw = preferredWidth(message);
  const left = lw + 10;
  const w = left + mw + 10;
  const a11y = esc(`${label}: ${message}`);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${a11y}">` +
    `<title>${a11y}</title><filter id="blur"><feGaussianBlur stdDeviation="16"/></filter>` +
    `<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/>` +
    `<stop offset="1" stop-opacity=".1"/></linearGradient>` +
    `<clipPath id="r"><rect width="${w}" height="20" rx="3"/></clipPath>` +
    `<g clip-path="url(#r)"><rect width="${left}" height="20" fill="#555"/>` +
    `<rect x="${left}" width="${mw + 10}" height="20" fill="${esc(color)}"/>` +
    `<rect width="${w}" height="20" fill="url(#s)"/></g>` +
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="110">` +
    text(label, 10 * (1 + lw / 2 + 5), lw) +
    text(message, 10 * (left - 1 + mw / 2 + 5), mw) +
    `</g></svg>`
  );
}

/** The downloads badge: shields' number format, "—" when the count is unknown (as in /p/<slug>.json). */
export const downloadsBadge = (downloads: number | null) =>
  flatBadge("downloads", downloads == null ? "—" : metric(downloads), "#3a9e4a");
