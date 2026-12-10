#!/bin/bash
# The handoff check inside atlas-zotero:<v> (run.sh), /h mounted (in/, results/). The only way out is the logging
# proxy (ATLAS_PROXY), which answers Atlas's plugin-list reports itself.
set -u
P=/tmp/profile; D=/tmp/data; R=/h/results
HOST=${ATLAS_PROXY%:*}; PORT=${ATLAS_PROXY#*:}
mkdir -p "$P/extensions" "$D" /tmp/fb ~/.local/share/applications ~/.config
[ -f /template/data.tar ] && tar -xf /template/data.tar -C "$D"
printf '%s' /h/in/driver/ > "$P/extensions/hoff-driver@zoteroplugins.invalid"
cat > "$P/prefs.js" <<PREFS
user_pref("extensions.zotero.dataDir", "$D");
user_pref("extensions.zotero.useDataDir", true);
user_pref("extensions.zotero.firstRun2", false);
user_pref("extensions.zotero.firstRunGuidance", false);
user_pref("extensions.zotero.automaticScraperUpdates", false);
user_pref("extensions.zotero.sync.autoSync", false);
user_pref("extensions.autoDisableScopes", 0);
user_pref("extensions.enabledScopes", 15);
user_pref("extensions.update.enabled", false);
user_pref("app.update.enabled", false);
user_pref("app.update.disabledForTesting", true);
user_pref("toolkit.telemetry.enabled", false);
user_pref("devtools.console.stdout.chrome", true);
user_pref("network.proxy.type", 1);
user_pref("network.proxy.http", "$HOST");
user_pref("network.proxy.http_port", $PORT);
user_pref("network.proxy.ssl", "$HOST");
user_pref("network.proxy.ssl_port", $PORT);
user_pref("network.proxy.share_proxy_settings", true);
user_pref("network.proxy.no_proxies_on", "localhost, 127.0.0.1");
PREFS
certutil -N -d "sql:$P" --empty-password
certutil -A -n atlas-sandbox-proxy -t "C,," -i /sandbox/proxy-ca.pem -d "sql:$P"
# U runs in its own profile and data directory, made the same way.
P2=/tmp/profile2; D2=/tmp/data2
mkdir -p "$P2/extensions" "$D2"
[ -f /template/data.tar ] && tar -xf /template/data.tar -C "$D2"
printf '%s' /h/in/driver/ > "$P2/extensions/hoff-driver@zoteroplugins.invalid"
sed "s#$D#$D2#g" "$P/prefs.js" > "$P2/prefs.js"
certutil -N -d "sql:$P2" --empty-password
certutil -A -n atlas-sandbox-proxy -t "C,," -i /sandbox/proxy-ca.pem -d "sql:$P2"
cat > ~/.local/share/applications/zotero-handoff.desktop <<DESK
[Desktop Entry]
Name=Zotero
Exec=/bin/bash /h/in/handler.sh %u
Type=Application
Terminal=false
MimeType=x-scheme-handler/zotero;
DESK
printf '[Default Applications]\nx-scheme-handler/zotero=zotero-handoff.desktop\n' > ~/.config/mimeapps.list
eval "$(dbus-launch --sh-syntax)"
export DBUS_SESSION_BUS_ADDRESS DISPLAY=:99 MOZ_CRASHREPORTER_DISABLE=1
Xvfb :99 -screen 0 1400x900x24 -fbdir /tmp/fb -nolisten tcp > /dev/null 2>&1 &
sleep 1
t0=$(date +%s)
QUIET="zotero://select/atlas/plugin/zoplicate"
phase() { # phase <name> <profile> <datadir>: the driver does the work and quits
  local ph=$1
  echo "$ph start at $(( $(date +%s) - t0 ))s" >> $R/timeline.txt
  HOFF_PHASE=$ph /opt/zotero/zotero -profile "$2" -datadir "$3" -ZoteroDebugText > "$R/zotero-$ph.log" 2>&1 &
  local pid=$!
  for i in $(seq 1 420); do kill -0 $pid 2>/dev/null || break; sleep 1; done
  [ -f /tmp/finished-$ph ] || echo "$ph did not finish" >> $R/timeline.txt
  kill -9 $pid 2>/dev/null; pkill -9 -f /opt/zotero 2>/dev/null; sleep 2
  echo "$ph ended at $(( $(date +%s) - t0 ))s" >> $R/timeline.txt
}
waitfile() { for i in $(seq 1 ${2:-240}); do [ -f "$1" ] && return 0; sleep 1; done; return 1; }
snap() { rm -f /tmp/snapped-$1; echo "$2" > /tmp/snapname-$1; touch /tmp/snap-$1; waitfile /tmp/snapped-$1 30; }
deliver() { # deliver <phase> <tag> <url>: a second process hands the link over, as the desktop does
  echo "$(date +%s.%N) [$1] deliver $2: $3" >> $R/handler.log
  timeout 40 /opt/zotero/zotero -profile "$P" -url "$3" > "$R/remote-$1-$2.log" 2>&1
  echo "exit=$?" >> "$R/remote-$1-$2.log"
}
start() { # start <phase> [args...]: the driver waits for checkpoints
  local ph=$1; shift
  rm -f /tmp/hcount
  echo "$ph start at $(( $(date +%s) - t0 ))s" >> $R/timeline.txt
  HOFF_PHASE=$ph /opt/zotero/zotero -profile "$P" -datadir "$D" -ZoteroDebugText "$@" > "$R/zotero-$ph.log" 2>&1 &
  ZPID=$!
  waitfile /tmp/ready-$ph && return 0
  echo "$ph never ready" >> $R/timeline.txt; return 1
}
stop() {
  echo "$1 handler calls: $(cat /tmp/hcount 2>/dev/null || echo 0)" >> $R/timeline.txt
  touch /tmp/done-$1
  for i in $(seq 1 60); do kill -0 $ZPID 2>/dev/null || break; sleep 1; done
  kill -9 $ZPID 2>/dev/null; pkill -9 -f /opt/zotero 2>/dev/null; sleep 2
  echo "$1 ended at $(( $(date +%s) - t0 ))s" >> $R/timeline.txt
}

phase F "$P" "$D"
phase R "$P" "$D"
phase O "$P" "$D"

# L: Atlas 1.7.0 in, Zotero running: the Open-in-Atlas link, then Zotero's own select link.
if start L; then
  sleep 5; snap L 0-before
  deliver L quiet "$QUIET"; sleep 15; snap L 1-link-opens-page
  KEY=$(cat /tmp/itemkey)
  deliver L native "zotero://select/library/items/$KEY"; sleep 10; snap L 2-native-select
fi
stop L

# LC: Zotero closed when the link is clicked.
if start LC -url "$QUIET"; then sleep 20; snap LC 3-cold-link-opens-page; fi
stop LC

# D: Atlas turned off, then removed: Zotero's own select link still works; the Atlas link does nothing.
if start D; then
  KEY=$(cat /tmp/itemkey)
  touch /tmp/disable-D; waitfile /tmp/disabled-D 90 || echo "D: never disabled" >> $R/timeline.txt
  deliver D native-off "zotero://select/library/items/$KEY"; sleep 10; snap D 4-off-native-select
  deliver D quiet-off "$QUIET"; sleep 12; snap D 5-off-link
  touch /tmp/uninstall-D; waitfile /tmp/uninstalld-D 90 || echo "D: never removed" >> $R/timeline.txt
  deliver D native-gone "zotero://select/library/items/$KEY"; sleep 10; snap D 6-removed-native-select
fi
stop D

phase U "$P2" "$D2"
echo "all done at $(( $(date +%s) - t0 ))s" >> $R/timeline.txt
