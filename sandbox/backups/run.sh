#!/bin/bash
# Zotero Atlas's restore points end to end, in a throwaway Zotero inside the atlas-sandbox podman
# machine (images and test libraries from `sandbox/run.sh setup`): a restore point before a
# plugin install and an update, damage, what changed, restore, undo, and a crash in mid-restore,
# across Zotero's own restarts. The driver (driver/) writes every check to results/log.jsonl.
#
#   sandbox/backups/run.sh <zotero-version>...     e.g. 10.0.3 9.0.6 8.0.4 7.0.32 (in parallel)
#   SCALE=20000 sandbox/backups/run.sh 10.0.3      then times restore points with 20,000 more files
#
# Results: .cache/sandbox-io/runs/backups-<version>/results/ (log.jsonl, *.png, zotero.log);
# with UPGRADE=1, runs/upgrade-<version>/.
# No network: the containers have none.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
# The folder the podman machine mounts as /io: the main checkout's, also when run from a worktree
# (a worktree's own .cache isn't mounted, and the containers would run what an earlier run left).
IO="${SANDBOX_IO:-$(dirname "$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)")/.cache/sandbox-io}"
PM=(podman --connection atlas-sandbox)
[ $# -ge 1 ] || { echo "usage: $0 <zotero-version>..." >&2; exit 2; }

# UPGRADE=1: an existing user's update instead (the released .xpi, then this build over it).
NAME=backups
[ "${UPGRADE:-0}" = 1 ] && NAME=upgrade
NEWV=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['version'])" "$ROOT/zotero-atlas/src/manifest.json")
OLDXPI=$(ls "$ROOT"/zotero-atlas/site/zotero-atlas-*.xpi | head -1)
if [ "$NAME" = upgrade ] && [ "$(basename "$OLDXPI")" = "zotero-atlas-$NEWV.xpi" ]; then
  echo "nothing to update from: the released file is already $NEWV"
  exit 0
fi
for v in "$@"; do
  d="$IO/runs/$NAME-$v"
  rm -rf "$d"
  mkdir -p "$d/bt/xpi" "$d/results"
  cp -R "$ROOT/zotero-atlas/src" "$d/bt/atlas"
  cp -R "$ROOT/sandbox/backups/driver" "$ROOT/sandbox/backups/entry.sh" "$d/bt/"
  python3 "$ROOT/sandbox/backups/make_xpis.py" "$d/bt/xpi" > /dev/null
  if [ "${UPGRADE:-0}" = 1 ]; then
    cp "$OLDXPI" "$d/bt/xpi/atlas-old.xpi"
    (cd "$ROOT/zotero-atlas" && python3 build.py > /dev/null)
    cp "$ROOT/zotero-atlas/dist/zotero-atlas-$NEWV.xpi" "$d/bt/xpi/atlas-new.xpi"
  fi
  chmod 777 "$d/results"
  "${PM[@]}" rm -f "$NAME-$v" > /dev/null 2>&1 || true
  "${PM[@]}" run -d --name "$NAME-$v" --network none --cap-drop ALL \
    --security-opt no-new-privileges --memory 3g --cpus 2 --entrypoint /bt/entry.sh \
    --env "BT_SCALE=${SCALE:-0}" --env "BT_UPGRADE=${UPGRADE:-0}" --env "BT_NEW_VERSION=$NEWV" \
    -v "/io/runs/$NAME-$v/bt:/bt:ro" -v "/io/runs/$NAME-$v/results:/results" \
    -v "/io/template/$v/data.tar:/template/data.tar:ro" "atlas-zotero:$v" > /dev/null
  echo "started $NAME-$v"
done

# Wait for every run, then print its checks.
for v in "$@"; do
  r="$IO/runs/$NAME-$v/results"
  for _ in $(seq 1 240); do [ -f "$r/finished.txt" ] && break; sleep 15; done
  "${PM[@]}" rm -f "$NAME-$v" > /dev/null 2>&1 || true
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
