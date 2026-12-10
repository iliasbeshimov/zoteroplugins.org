#!/bin/bash
# Stands in for the desktop's zotero: handler (the real zotero.desktop runs `zotero -url %U`).
n=$(( $(cat /tmp/hcount 2>/dev/null || echo 0) + 1 )); echo $n > /tmp/hcount
echo "$(date +%s.%N) call $n: $*" >> /h/results/handler.log
[ $n -le 5 ] && exec /opt/zotero/zotero -profile /tmp/profile -url "$1"
