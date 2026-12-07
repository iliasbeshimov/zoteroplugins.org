#!/usr/bin/env python3
"""Draw the README badges zoteroatlas.com serves at /badge/<name>.svg.

GitHub shows README images through its image proxy, which gives up after about 4 seconds, and
shields.io often took longer, so badges from there showed as broken images. These are static
files drawn the way shields.io draws its "flat" style (same layout, colours and Verdana widths).
The release and the Zotero versions come from the manifest inside the .xpi the site serves, so
they follow each release; the deploy workflow runs this before deploying.

  python3 site_badges.py
"""
import json
import pathlib
import sys
import zipfile

SITE = pathlib.Path(__file__).resolve().parent / "site"

# Verdana's advance widths, in font units (2048 to the em), for the characters " " to "~".
VERDANA = [
    720, 806, 940, 1676, 1302, 2204, 1488, 550, 930, 930, 1302, 1676, 745, 930, 745, 930,
    1302, 1302, 1302, 1302, 1302, 1302, 1302, 1302, 1302, 1302, 930, 930, 1676, 1676, 1676, 1117,
    2048, 1400, 1404, 1430, 1578, 1295, 1177, 1588, 1539, 862, 931, 1419, 1140, 1726, 1532, 1612,
    1235, 1612, 1424, 1400, 1262, 1499, 1400, 2025, 1403, 1260, 1403, 930, 930, 930, 1676, 1302,
    1302, 1230, 1276, 1067, 1276, 1220, 720, 1276, 1296, 562, 705, 1212, 562, 1992, 1296, 1243,
    1276, 1276, 874, 1067, 807, 1296, 1212, 1676, 1212, 1212, 1076, 1300, 930, 1300, 1676,
]
EM = 2048


def preferred_width(s: str) -> int:
    """shields.io's text width: Verdana 11px rounded down, then up to an odd number of px.
    Anything outside ASCII counts as a full em."""
    units = sum(VERDANA[ord(c) - 32] if 32 <= ord(c) <= 126 else EM for c in s)
    w = units * 11 // EM
    return w + 1 if w % 2 == 0 else w


def esc(s: str) -> str:
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def text(s: str, x: int, width: int) -> str:
    """One side's text with shields' shadow under it; coordinates are tenths of a px."""
    t, n = esc(s), width * 10
    return (
        '<g transform="scale(.1)"><g aria-hidden="true" fill="#010101">'
        f'<text x="{x}" y="150" fill-opacity=".8" filter="url(#blur)" textLength="{n}">{t}</text>'
        f'<text x="{x}" y="150" fill-opacity=".3" textLength="{n}">{t}</text></g>'
        f'<text x="{x}" y="140" textLength="{n}">{t}</text></g>'
    )


def flat_badge(label: str, message: str, color: str) -> str:
    """Label on grey, message on `color` (a dark one: the text is white). Self-contained."""
    lw, mw = preferred_width(label), preferred_width(message)
    left = lw + 10
    w = left + mw + 10
    a11y = esc(f"{label}: {message}")
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="20" role="img" aria-label="{a11y}">'
        f'<title>{a11y}</title><filter id="blur"><feGaussianBlur stdDeviation="16"/></filter>'
        '<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/>'
        '<stop offset="1" stop-opacity=".1"/></linearGradient>'
        f'<clipPath id="r"><rect width="{w}" height="20" rx="3"/></clipPath>'
        f'<g clip-path="url(#r)"><rect width="{left}" height="20" fill="#555"/>'
        f'<rect x="{left}" width="{mw + 10}" height="20" fill="{esc(color)}"/>'
        f'<rect width="{w}" height="20" fill="url(#s)"/></g>'
        '<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" '
        'text-rendering="geometricPrecision" font-size="110">'
        + text(label, 60 + 5 * lw, lw)
        + text(message, 10 * (left + 4) + 5 * mw, mw)
        + "</g></svg>"
    )


def badges(manifest: dict) -> dict:
    zotero = manifest["applications"]["zotero"]
    first = zotero["strict_min_version"].split(".")[0]
    last = zotero["strict_max_version"].split(".")[0]
    return {
        "release": flat_badge("release", f"v{manifest['version']}", "#2f6fdb"),
        "zotero": flat_badge("Zotero", f"{first} to {last}", "#cc2936"),
        "build": flat_badge("build", "reproducible, attested", "#5b3fc4"),
        "license": flat_badge("license", "MIT", "#777"),
    }


def main() -> int:
    files = sorted(SITE.glob("zotero-atlas-*.xpi"))
    if len(files) != 1:
        print(f"site/ should hold exactly one .xpi, found {[f.name for f in files]}", file=sys.stderr)
        return 1
    with zipfile.ZipFile(files[0]) as z:
        manifest = json.loads(z.read("manifest.json"))
    out = SITE / "badge"
    out.mkdir(exist_ok=True)
    for name, svg in badges(manifest).items():
        path = out / f"{name}.svg"
        if not path.exists() or path.read_text(encoding="utf-8") != svg:
            path.write_text(svg, encoding="utf-8")
            print(f"wrote badge/{name}.svg")
    return 0


if __name__ == "__main__":
    sys.exit(main())
