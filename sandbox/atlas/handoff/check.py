"""What the handoff check found (run.sh): one line per check and Zotero version, exit 1 if any fails.

    python3 sandbox/atlas/handoff/check.py .cache/sandbox-io/runs/handoff-<time>-10.0.3 [...]

Each folder is one Zotero version's run: results/driver-<phase>.json (the driver's events) and
results/timeline.txt (phases, and how many links Zotero handed back to the desktop).
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ZOPLICATE = "zoplicate@chenglongma.com"


def events(results: Path, phase: str) -> list[dict]:
    f = results / f"driver-{phase}.json"
    if not f.exists():
        return []
    data = json.loads(f.read_text())
    return data.get("events", []) + [{"what": "error", "error": e} for e in data.get("errors", [])]


def find(evs: list[dict], what: str, key: str, value: str) -> dict:
    return next((e for e in evs if e.get("what") == what and e.get(key) == value), {})


def slug(e: dict) -> str | None:
    return (e.get("view") or {}).get("slug")


def check(run: Path) -> list[tuple[str, bool, str]]:
    results = run / "results"
    timeline = (results / "timeline.txt").read_text() if (results / "timeline.txt").exists() else ""
    out: list[tuple[str, bool, str]] = []

    def ok(name: str, cond: bool, detail: object = "") -> None:
        out.append((name, bool(cond), str(detail)[:200]))

    ok("every phase finished", "all done" in timeline and not re.search(r"did not finish|never ready|never (disabled|removed)", timeline), timeline.replace("\n", "; ")[-200:])
    calls = [int(c) for c in re.findall(r"handler calls: (\d+)", timeline)]
    ok("no link handed back to the desktop (no loop)", calls and not any(calls), f"handler calls {calls}")
    for ph in ("F", "R", "O", "L", "LC", "D", "U"):
        for e in events(results, ph):
            if e.get("what") == "error":
                ok(f"{ph}: driver error", False, e.get("error"))

    f = find(events(results, "F"), "result", "label", "F-zoplicate")
    want = f.get("wantInstall")
    ok(f"F: Atlas from zotero-atlas+zoplicate.xpi {'installs Zoplicate' if want else 'installs nothing (Zoplicate needs another Zotero)'}", bool(f.get("plugin")) == bool(want), f.get("plugin"))
    ok("F: and opens on Zoplicate", slug(f) == "zoplicate", f.get("view"))
    r = find(events(results, "R"), "result", "label", "R-restart")
    ok("R: a restart does nothing again", r and not r.get("plugin") and not r.get("atlasWindow"), r)
    ev_o = events(results, "O")
    ba = find(ev_o, "result", "label", "O-better-authors")
    ok("O: an A+ plugin's file over Atlas installs it", ba.get("plugin") and slug(ba) == "zotero-better-authors", ba.get("plugin"))
    c = find(ev_o, "result", "label", "O-zotero-if-C")
    ok("O: a C plugin's file only opens its page", c and not c.get("plugin") and slug(c) == "zotero-if", c.get("view"))

    ev_l = events(results, "L")
    key = next((e.get("key") for e in ev_l if e.get("what") == "item"), None)
    link = find(ev_l, "checkpoint", "name", "1-link-opens-page")
    ok("L: Zotero open, the link opens Zoplicate's page", slug(link) == "zoplicate", link.get("view"))
    ok("L: and installs nothing", link and not link.get("zoplicate"), link.get("zoplicate"))
    sel = find(ev_l, "checkpoint", "name", "2-native-select")
    ok("L: Zotero's own select link still selects", key and key in (sel.get("selected") or []), f"{key} in {sel.get('selected')}")
    cold = find(events(results, "LC"), "checkpoint", "name", "3-cold-link-opens-page")
    ok("LC: Zotero closed, the link starts it and opens Zoplicate's page", slug(cold) == "zoplicate", cold.get("view"))
    ev_d = events(results, "D")
    for name, label in (("4-off-native-select", "Atlas off"), ("6-removed-native-select", "Atlas removed")):
        s = find(ev_d, "checkpoint", "name", name)
        ok(f"D: {label}, Zotero's own select link still selects", key and key in (s.get("selected") or []), s.get("selected"))
    off = find(ev_d, "checkpoint", "name", "5-off-link")
    ok("D: Atlas off, the Atlas link does nothing", off and not off.get("atlasWindow"), off.get("view"))

    u = find(events(results, "U"), "result", "label", "U-zoplicate")
    want = u.get("wantInstall")
    ok(f"U: over the previous release, the candidate {'installs Zoplicate' if want else 'installs nothing'} and opens it", bool(u.get("plugin")) == bool(want) and slug(u) == "zoplicate", u.get("plugin"))
    return out


def main() -> int:
    failed = 0
    for arg in sys.argv[1:]:
        run = Path(arg)
        zotero = run.name.rsplit("-", 1)[-1]
        print(f"\nZotero {zotero}  ({run})")
        for name, good, detail in check(run):
            failed += not good
            print(f"  {'pass' if good else 'FAIL'}  {name}" + ("" if good else f"  [{detail}]"))
    print(f"\n{failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
