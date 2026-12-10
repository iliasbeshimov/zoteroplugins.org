#!/usr/bin/env bash
# The repositories an alert froze after a census run had picked their releases: frozen in main's
# advisories (or frozen from an earlier time) but not in the ones the run read, and whose census
# row lists a release published after the freeze. Prints them comma-separated (nothing if none),
# for `census --only`, which picks their releases again under main's freezes.
#
# Usage: scripts/census-refrozen.sh <advisories the run read> <main's advisories> <census.json>
set -euo pipefail

jq -n -r --slurpfile a "$1" --slurpfile b "$2" --slurpfile c "$3" '
  def at: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
  def freezes: [.advisories[]?.freeze[]?] | group_by(.repo | ascii_downcase)
    | map({key: (.[0].repo | ascii_downcase), value: (map(.after | at) | min)}) | from_entries;
  ($a[0] | freezes) as $old
  | ($b[0] | freezes) as $new
  | [$c[0].rows[]
      | (.repo | ascii_downcase) as $r
      | select($new[$r] != null and ($old[$r] == null or $new[$r] < $old[$r]))
      | select(.latestReleaseAt != null and (.latestReleaseAt | at) > $new[$r])
      | .repo]
  | join(",")'
