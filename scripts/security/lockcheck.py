"""Fails when our lockfile holds a package version known to be malicious (an OSV MAL- entry,
which also covers npm's own malware takedowns). Runs before `pnpm install` in CI and in every job
that deploys, so a flagged version never installs where our tokens are.

Public sources only: the log is public. OSV unreachable: a warning, not a failure (the hourly
security watch checks the lockfile again).

    python3 scripts/security/lockcheck.py [pnpm-lock.yaml ...]
"""

import os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from checks import OSV, lock_packages  # noqa: E402
from common import Net  # noqa: E402


def check(paths, net=None):
    """(exit code, lines to print)."""
    pk = set()
    for p in paths:
        with open(p, encoding="utf-8") as f:
            pk |= {("npm", n, v) for n, v in lock_packages(f.read())}
    if not pk:
        return 1, [f"::error::No package versions found in {', '.join(paths)}: is it a pnpm lockfile?"]
    try:
        hits = OSV(net or Net()).malicious(sorted(pk))
    except RuntimeError:
        return 0, ["::warning::Couldn't reach OSV to check the lockfile; the hourly security watch checks it again."]
    bad = []
    for (_, n, v), entries in sorted(hits.items()):
        active = [e["id"] for e in entries if e.get("known") and not e.get("withdrawn")]
        if active:
            bad.append(f"::error::{n}@{v} is known to be malicious ({', '.join(active)}): remove it from the lockfile.")
    if bad:
        return 1, bad
    return 0, [f"Checked {len(pk)} package versions: none known to be malicious."]


def main(argv):
    code, lines = check(argv[1:] or ["pnpm-lock.yaml"])
    for line in lines:
        print(line, flush=True)
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv))
