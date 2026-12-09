#!/bin/bash
# Zotero Atlas's restore points end to end, in a throwaway Zotero inside the atlas-sandbox podman
# machine (images and test libraries from `sandbox/run.sh setup`): a restore point before a
# plugin install and an update, damage, what changed, restore, undo, and a crash in mid-restore,
# across Zotero's own restarts. The driver (driver/) writes every check to results/log.jsonl.
#
#   sandbox/backups/run.sh <zotero-version>...     e.g. 10.0.3 9.0.6 8.0.4 7.0.32 (in parallel)
#   SCALE=20000 sandbox/backups/run.sh 10.0.3      then times restore points with 20,000 more files
#
# Results: .cache/sandbox-io/runs/backups-<version>/results/ (log.jsonl, *.png, zotero.log).
# No network: the containers have none.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
IO="${SANDBOX_IO:-$ROOT/.cache/sandbox-io}" # the folder the podman machine mounts as /io
PM=(podman --connection atlas-sandbox)
[ $# -ge 1 ] || { echo "usage: $0 <zotero-version>..." >&2; exit 2; }

for v in "$@"; do
  d="$IO/runs/backups-$v"
  rm -rf "$d"
  mkdir -p "$d/bt/xpi" "$d/results"
  cp -R "$ROOT/zotero-atlas/src" "$d/bt/atlas"
  cp -R "$ROOT/sandbox/backups/driver" "$ROOT/sandbox/backups/entry.sh" "$d/bt/"
  python3 "$ROOT/sandbox/backups/make_xpis.py" "$d/bt/xpi" > /dev/null
  chmod 777 "$d/results"
  "${PM[@]}" rm -f "backups-$v" > /dev/null 2>&1 || true
  "${PM[@]}" run -d --name "backups-$v" --network none --cap-drop ALL \
    --security-opt no-new-privileges --memory 3g --cpus 2 --entrypoint /bt/entry.sh \
    --env "BT_SCALE=${SCALE:-0}" \
    -v "/io/runs/backups-$v/bt:/bt:ro" -v "/io/runs/backups-$v/results:/results" \
    -v "/io/template/$v/data.tar:/template/data.tar:ro" "atlas-zotero:$v" > /dev/null
  echo "started backups-$v"
done

# Wait for every run, then print its checks.
for v in "$@"; do
  r="$IO/runs/backups-$v/results"
  for _ in $(seq 1 240); do [ -f "$r/finished.txt" ] && break; sleep 15; done
  "${PM[@]}" rm -f "backups-$v" > /dev/null 2>&1 || true
  echo "== Zotero $v"
  python3 - "$r/log.jsonl" <<'PY'
import json, sys
n = bad = 0
for line in open(sys.argv[1], encoding="utf-8"):
    o = json.loads(line)
    if o["kind"] == "check":
        n += 1
        if not o["ok"]:
            bad += 1
            extra = {k: v for k, v in o.items() if k not in ("t", "kind", "name", "ok")}
            print("FAIL", o["name"], json.dumps(extra)[:300])
    elif o["kind"] == "error":
        print("ERROR", o.get("error"))
print(f"{n} checks, {bad} failed")
PY
done
