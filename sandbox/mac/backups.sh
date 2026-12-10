#!/bin/bash
# Zotero Atlas's restore points on a Mac: the same end-to-end run as the Linux sandbox
# (sandbox/backups/), in the Zotero installed here, hidden (MOZ_HEADLESS), with a new profile and
# data folder under <out>. Never touches another Zotero: it starts its own with -no-remote and
# only ever waits for or stops the process started with <out>'s profile. Atlas sends nothing
# (usage "no", zoteroatlas.com pointed at this computer).
#
#   sandbox/mac/backups.sh <out> [template data.tar] [Zotero.app]
#   UPGRADE=1 sandbox/mac/backups.sh ...   an existing user's update instead: the released .xpi
#                                           installed, then this build over it
set -euo pipefail
OUT=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
TPL=${2:-}
APP=${3:-/Applications/Zotero.app}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
case "$OUT" in /private/tmp/* | /tmp/* | /var/folders/*) ;; *) echo "out must be a temporary folder" >&2; exit 2 ;; esac
P="$OUT/profile"; D="$OUT/data"; R="$OUT/results"; T="$OUT/tmp"; X="$OUT/xpi"
rm -rf "$OUT"
mkdir -p "$P/extensions" "$D" "$R" "$T" "$X"
python3 "$ROOT/sandbox/backups/make_xpis.py" "$X" > /dev/null
[ -n "$TPL" ] && tar -xf "$TPL" -C "$D"
cat > "$P/user.js" <<PREFS
user_pref("extensions.zotero.dataDir", "$D");
user_pref("extensions.zotero.useDataDir", true);
user_pref("extensions.zotero.firstRun2", false);
user_pref("extensions.zotero.firstRunGuidance", false);
user_pref("extensions.zotero.automaticScraperUpdates", false);
user_pref("extensions.zotero.sync.autoSync", false);
user_pref("extensions.zotero.httpServer.enabled", false);
user_pref("extensions.zotero.reportTranslationFailure", false);
user_pref("extensions.zotero.debug.log", true);
user_pref("extensions.zotero-atlas.updates", "off");
user_pref("extensions.zotero-atlas.usage", "no");
user_pref("network.dns.localDomains", "zoteroatlas.com");
user_pref("extensions.autoDisableScopes", 0);
user_pref("extensions.enabledScopes", 15);
user_pref("extensions.update.enabled", false);
user_pref("app.update.enabled", false);
user_pref("app.update.auto", false);
user_pref("app.update.disabledForTesting", true);
user_pref("toolkit.telemetry.enabled", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("extensions.bt.results", "$R");
user_pref("extensions.bt.xpi", "$X");
user_pref("extensions.bt.tmp", "$T");
PREFS
if [ "${UPGRADE:-0}" = 1 ]; then
  NEWV=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['version'])" "$ROOT/zotero-atlas/src/manifest.json")
  OLDXPI=$(ls "$ROOT"/zotero-atlas/site/zotero-atlas-*.xpi | head -1)
  if [ "$(basename "$OLDXPI")" = "zotero-atlas-$NEWV.xpi" ]; then
    echo "nothing to update from: the released file is already $NEWV"
    exit 0
  fi
  cp "$OLDXPI" "$P/extensions/atlas@zoteroatlas.com.xpi"
  (cd "$ROOT/zotero-atlas" && python3 build.py > /dev/null)
  cp "$ROOT/zotero-atlas/dist/zotero-atlas-$NEWV.xpi" "$X/atlas-new.xpi"
  printf 'user_pref("extensions.bt.mode", "upgrade");\nuser_pref("extensions.bt.newVersion", "%s");\n' "$NEWV" >> "$P/user.js"
else
  mkdir -p "$OUT/atlas" && cp -R "$ROOT/zotero-atlas/src/." "$OUT/atlas/"
  printf '%s' "$OUT/atlas/" > "$P/extensions/atlas@zoteroatlas.com"
fi
printf '%s' "$ROOT/sandbox/backups/driver/" > "$P/extensions/driver@bt.invalid"

# Zotero started here, or restarted by itself. A restart on a Mac drops the arguments, and ps
# can't see the new process's environment: it's found by the profile's lock, which it holds.
ours() {
  {
    ps -axeww -o pid=,command= | awk -v a="-profile $P" \
      '$2 ~ /\/Contents\/MacOS\/zotero$/ && index($0, a) { print $1 }'
    lsof -t "$P/.parentlock" 2> /dev/null || true
  } | sort -u
}
# The driver writes a line at least every few minutes: none for STALL seconds is a stall.
stalled() {
  local last
  last=$(stat -f %m "$R/log.jsonl" 2> /dev/null || echo "$started")
  [ $(( $(date +%s) - last )) -gt "${STALL:-300}" ]
}
start() {
  echo "launch at $(date +%T)" >> "$R/launches.txt"
  MOZ_HEADLESS=1 "$APP/Contents/MacOS/zotero" -profile "$P" -no-remote -ZoteroDebugText >> "$R/zotero.log" 2>&1 &
}
start
started=$(date +%s)
end=$(( started + ${MINUTES:-30} * 60 ))
gone=0
while [ "$(date +%s)" -lt "$end" ]; do
  sleep 1
  if [ -f "$R/done" ]; then [ -z "$(ours)" ] && break; continue; fi
  if [ -n "$(ours)" ]; then
    gone=0
    # Running but doing nothing: a failure. Keep what it was doing, then close it and open it
    # again, as a person would, so the rest of the run still says something.
    if stalled; then
      echo "stalled at $(date +%T): reopened" >> "$R/launches.txt"
      printf '{"t":%s000,"kind":"check","name":"runner: Zotero sat idle for %s s (stalled)","ok":false}\n' \
        "$(date +%s)" "${STALL:-300}" >> "$R/log.jsonl"
      cp "$P/zotero-atlas-restore.json" "$R/stall-marker.json" 2> /dev/null || true
      cp "$P/extensions.json" "$R/stall-extensions.json" 2> /dev/null || true
      for pid in $(ours); do
        sample "$pid" 1 -file "$R/stall-sample-$pid.txt" > /dev/null 2>&1 || true
        kill -9 "$pid" 2> /dev/null || true
      done
      sleep 3
      start
      touch "$R/log.jsonl"
    fi
    continue
  fi
  # Zotero restarts itself after a restore (a new process): give it time to appear.
  [ "$gone" = 0 ] && gone=$(date +%s) && continue
  [ $(( $(date +%s) - gone )) -lt 20 ] && continue
  if [ -f "$R/relaunch" ]; then rm -f "$R/relaunch"; gone=0; start; continue; fi
  break
done
for pid in $(ours); do kill -9 "$pid" 2> /dev/null || true; done
[ -f "$R/done" ] || echo "ERROR runner: the run didn't finish (Zotero gone, or out of time)"
python3 - "$R/log.jsonl" <<'PY'
import json, sys
n = bad = 0
try:
    lines = open(sys.argv[1], encoding="utf-8").readlines()
except FileNotFoundError:
    lines = []
for line in lines:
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
grep -h "stalled" "$R/launches.txt" 2> /dev/null || true
