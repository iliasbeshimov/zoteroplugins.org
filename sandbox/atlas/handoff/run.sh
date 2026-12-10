#!/bin/bash
# The handoff and the Open-in-Atlas link, in real Zotero 10 and 7 on Linux, before an Atlas release.
# Each Zotero runs in its own container (atlas-zotero:<v>, from sandbox/README.md) whose only way
# out is the logging proxy. entry.sh runs the phases; driver/ does the work inside Zotero:
#   F   Atlas installed from zotero-atlas+zoplicate.xpi in a new profile: installs Zoplicate where
#       it works (Zotero 10), else only opens its page (7)
#   R   restart after Zoplicate was removed: nothing happens again (once per file)
#   O   plugin-named files installed over that Atlas: an A+ plugin installs, a C one only opens
#   L   Zotero open: zotero://select/atlas/plugin/zoplicate opens the page, installs nothing; Zotero's
#       own zotero://select/library/items/<key> still selects
#   LC  Zotero closed: the link starts it and opens the page
#   D   Atlas off, then removed: Zotero's own select works, the Atlas link does nothing
#   U   upgrade: the previous release, then the candidate named for Zoplicate over it
# "handler calls" counts links Zotero handed back to the desktop (must be 0: that's the loop).
# check.py reads the results and prints one line per check.
#
#   sandbox/atlas/handoff/run.sh <candidate.xpi> <previous-release.xpi> [zotero versions...]
#
# Needs the podman machine atlas-sandbox started, its images and data templates (sandbox/README.md).
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
CAND=$1
PREV=$2
shift 2
VERSIONS=${*:-10.0.3 7.0.32}
HERE=sandbox/atlas/handoff
pm() { podman --connection atlas-sandbox "$@"; }
MITM=docker.io/mitmproxy/mitmproxy@sha256:62d266a86ee95187217866c0e35487837498daa3aa1cdce37d256f07e198a47b
BASE=handoff-$(date +%Y%m%d-%H%M%S)
# The machine sees only the main checkout's .cache/sandbox-io (as /io): a worktree uses that one.
RUNS="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.cache/sandbox-io/runs"
mkdir -p "$RUNS/$BASE/addon" "$RUNS/$BASE/proxy"
chmod 777 "$RUNS/$BASE/proxy"
cp sandbox/proxy/atlas_log.py "$RUNS/$BASE/addon/"
for v in $VERSIONS; do
  ID=$BASE-$v
  mkdir -p "$RUNS/$ID/in/files" "$RUNS/$ID/results"
  chmod 777 "$RUNS/$ID/results"
  cp -R "$HERE/driver" "$HERE/entry.sh" "$HERE/handler.sh" "$RUNS/$ID/in/"
  cp "$PREV" "$RUNS/$ID/in/files/previous.xpi"
  for slug in zoplicate zotero-better-authors zotero-if; do
    cp "$CAND" "$RUNS/$ID/in/files/zotero-atlas+$slug.xpi"
  done
done

NAMES=()
cleanup() {
  pm rm -f ${NAMES[@]+"${NAMES[@]}"} handoff-proxy >/dev/null 2>&1 || true
  pm network rm handoff-net >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup
pm network create --internal --disable-dns --subnet 10.97.3.0/24 handoff-net >/dev/null
pm run -d --name handoff-proxy --network podman --network handoff-net:ip=10.97.3.2 \
  --cap-drop ALL --security-opt no-new-privileges --memory 1g --pids-limit 256 --user 65534:65534 \
  --entrypoint mitmdump -e HOME=/tmp -v /io/ca:/ca:ro \
  -v "/io/runs/$BASE/addon/atlas_log.py:/addon/atlas_log.py:ro" -v "/io/runs/$BASE/proxy:/log" \
  "$MITM" --listen-host 10.97.3.2 --listen-port 8080 -s /addon/atlas_log.py --set confdir=/ca \
  --set connection_strategy=lazy -q >/dev/null
sleep 2
n=3
for v in $VERSIONS; do
  ID=$BASE-$v
  NAMES+=("handoff-z$n")
  pm run -d --name "handoff-z$n" --network "handoff-net:ip=10.97.3.$n" --dns none --cap-drop ALL \
    --security-opt no-new-privileges --memory 4g --cpus 2 --pids-limit 1024 \
    -e ATLAS_PROXY=10.97.3.2:8080 -v "/io/runs/$ID:/h" -v "/io/template/$v/data.tar:/template/data.tar:ro" \
    --entrypoint /bin/bash "atlas-zotero:$v" /h/in/entry.sh >/dev/null
  echo "started $ID"
  n=$((n + 1))
done

# About five minutes; give up after fifteen.
for _ in $(seq 1 180); do
  done=1
  for v in $VERSIONS; do grep -q "all done" "$RUNS/$BASE-$v/results/timeline.txt" 2>/dev/null || done=0; done
  [ $done = 1 ] && break
  sleep 5
done
DIRS=()
for v in $VERSIONS; do DIRS+=("$RUNS/$BASE-$v"); done
python3 "$HERE/check.py" "${DIRS[@]}"
