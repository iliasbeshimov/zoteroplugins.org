#!/bin/bash
# Zotero with Atlas (unpacked) and the test driver, a fresh profile over the seeded library.
# Zotero restarts itself after a restore; when the driver kills it (a crash in mid-restore), it
# leaves /results/relaunch and Zotero is started again here, as a person would.
set -u
P=/tmp/profile; D=/tmp/data; R=/results
mkdir -p "$P/extensions" "$D" /tmp/linked
tar -xf /template/data.tar -C "$D"
cp -R /bt/atlas /tmp/atlas; cp -R /bt/driver /tmp/driver
if [ "${BT_UPGRADE:-0}" = 1 ]; then
  # An existing user: the released Atlas installed as Zotero installs it; the driver updates it.
  cp /bt/xpi/atlas-old.xpi "$P/extensions/atlas@zoteroatlas.com.xpi"
else
  printf '%s' /tmp/atlas/ > "$P/extensions/atlas@zoteroatlas.com"
fi
printf '%s' /tmp/driver/ > "$P/extensions/driver@bt.invalid"
cat > "$P/prefs.js" <<PREFS
user_pref("extensions.zotero.dataDir", "$D");
user_pref("extensions.zotero.useDataDir", true);
user_pref("extensions.zotero.firstRun2", false);
user_pref("extensions.zotero.firstRunGuidance", false);
user_pref("extensions.zotero.sync.autoSync", false);
user_pref("extensions.zotero-atlas.updates", "off");
user_pref("extensions.autoDisableScopes", 0);
user_pref("extensions.enabledScopes", 15);
user_pref("app.update.enabled", false);
user_pref("app.update.disabledForTesting", true);
user_pref("extensions.bt.scale", ${BT_SCALE:-0});
user_pref("extensions.bt.mode", "$( [ "${BT_UPGRADE:-0}" = 1 ] && echo upgrade )");
user_pref("extensions.bt.newVersion", "${BT_NEW_VERSION:-}");
PREFS
export MOZ_CRASHREPORTER_DISABLE=1 DISPLAY=:99
Xvfb :99 -screen 0 1400x900x24 -nolisten tcp > /dev/null 2>&1 &
sleep 1
start=$(date +%s)
run=0
while :; do
  run=$((run + 1))
  echo "launch $run at $(( $(date +%s) - start ))s" >> "$R/launches.txt"
  timeout --kill-after=10 2400 /opt/zotero/zotero -profile "$P" -no-remote -datadir "$D" -ZoteroDebugText >> "$R/zotero.log" 2>&1
  for i in $(seq 1 900); do pgrep -f zotero-bin > /dev/null || break; sleep 2; done
  if [ -f "$R/relaunch" ] && [ $run -lt 6 ] && [ $(( $(date +%s) - start )) -lt 2400 ]; then rm -f "$R/relaunch"; continue; fi
  break
done
ls -laR "$D" > "$R/data-after.txt"
sqlite3 "$D/zotero.sqlite" "PRAGMA integrity_check;" > "$R/sqlite-integrity.txt" 2>&1
ls -laR /tmp/Zotero\ Atlas\ Backups > "$R/backups-after.txt" 2>&1
echo done > "$R/finished.txt"
