#!/usr/bin/env bash
# Saves a census run's snapshot to main (the census workflow's "Commit snapshot" step).
#
# Commits data/census, data/generated, data/slugs.json, data/submissions, the icons and
# README.md's numbers, then rebases on main and pushes, up to five times: a push to main between
# the two (a release, a hand fix) is rejected as behind, and GitHub sometimes refuses a push
# outright (500 on 2026-11-04).
#
# When main changed the same files during the run (a release listed by hand with `census --only`
# and `profile -p`, a catalogue regenerated after a picks edit: 2026-12-09), the rebase stops on a
# conflict. Then the snapshot is rebuilt on top of main instead ("land"), so neither side is lost:
#   - main's tree, plus every file only the run changed;
#   - where both changed: data/census/** is the run's (that night's measurement), then the repos
#     whose census rows main changed are measured again (`census --only`), so a release listed
#     by hand stays listed (past the census's own day, its history files stay the run's);
#     data/slugs.json keeps both sides' entries; anything else is main's;
#   - the files built from every profile (index, catalogue, grade state, grade log and README.md,
#     whose prose is main's and whose numbers `profile` rewrites) start from main's and are
#     rebuilt by `profile`, which only redoes changed plugins, then `icons`.
# An alert published during the run may freeze a repository whose release the run had already
# picked: before pushing, those repos are measured again under main's data/advisories.json
# (scripts/census-refrozen.sh), so the snapshot never lists a release from after the freeze.
# Still not pushed after five tries: the snapshot goes to a census-unsaved/<date>-<id> branch, so
# it doesn't vanish with the runner.
#
# Usage: scripts/census-save.sh "<commit message>"
#   REMOTE (origin), BRANCH (main): where to push. GITHUB_OUTPUT: gets changed=true when pushed.
#   RUN_ID: names the fallback branch. GITHUB_TOKEN: for the re-measure and the profile run.
#   SAVE_TRIES (5), SAVE_WAIT (15): tries, and seconds added to the wait after each.
set -euo pipefail

remote=${REMOTE:-origin}
branch=${BRANCH:-main}
tries=${SAVE_TRIES:-5}
wait=${SAVE_WAIT:-15}
msg=${1:?usage: census-save.sh "<commit message>"}
paths=(data/census data/generated data/slugs.json data/submissions site/public/icons README.md)
# Built from all the profiles at the end of a profile run: always main's, then rebuilt.
derived=(data/generated/index.json data/generated/catalog.json data/generated/grade-state.json
  data/generated/grade-log.json README.md)
# More repos than this changed on main: keep the run's rows rather than measure them all again.
max_remeasure=50

git add -A "${paths[@]}"
if git diff --cached --quiet; then
  echo "No changes."
  exit 0
fi
git commit -q -m "$msg"
run=$(git rev-parse HEAD)
base=$(git rev-parse HEAD^)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

is_derived() {
  local d
  for d in "${derived[@]}"; do [ "$1" = "$d" ] && return 0; done
  return 1
}

# Repos whose census row differs between two commits' data/census/census.json, comma-separated.
changed_rows() {
  git show "$1:data/census/census.json" >"$tmp/a.json"
  git show "$2:data/census/census.json" >"$tmp/b.json"
  jq -n -r --slurpfile a "$tmp/a.json" --slurpfile b "$tmp/b.json" '
    ($a[0].rows | map({key: .repo, value: .}) | from_entries) as $old
    | [$b[0].rows[] | select($old[.repo] != .) | .repo] | join(",")'
}

# Rebuilds the run's snapshot on top of $1 (main as fetched). Returns non-zero on any failure;
# called in an `if`, where set -e doesn't apply, so every step checks itself.
land() {
  local onto=$1 p status
  echo "Main changed the same files during the run: rebuilding the snapshot on top of it."
  git checkout -q --detach "$onto" || return 1
  git diff --name-only --no-renames "$base" "$onto" >"$tmp/main" || return 1
  : >"$tmp/take"
  : >"$tmp/drop"
  while IFS=$'\t' read -r status p; do
    if is_derived "$p"; then continue; fi
    if [ "$p" = data/slugs.json ] && grep -qxF "$p" "$tmp/main"; then
      # Both added plugins: keep every entry, main's slug where both have one.
      git show "$run:$p" >"$tmp/run-slugs.json" || return 1
      jq -s '.[0] * .[1]' "$tmp/run-slugs.json" "$p" >"$tmp/slugs.json" || return 1
      cp "$tmp/slugs.json" "$p"
      continue
    fi
    case $p in
      data/census/*) ;;
      *) if grep -qxF "$p" "$tmp/main"; then continue; fi ;;
    esac
    if [ "$status" = D ]; then echo "$p" >>"$tmp/drop"; else echo "$p" >>"$tmp/take"; fi
  done < <(git diff --name-status --no-renames "$base" "$run")
  if [ -s "$tmp/take" ]; then git checkout "$run" --pathspec-from-file="$tmp/take" || return 1; fi
  if [ -s "$tmp/drop" ]; then
    git rm -q --ignore-unmatch --pathspec-from-file="$tmp/drop" || return 1
  fi

  if ! git diff --quiet "$base" "$onto" -- pnpm-lock.yaml; then
    pnpm install --frozen-lockfile || return 1
  fi
  if ! git diff --quiet "$base" "$onto" -- data/census/census.json; then
    local repos n
    repos=$(changed_rows "$base" "$onto") || return 1
    n=$(awk -F, '{ print NF }' <<<"$repos")
    if [ -z "$repos" ]; then
      :
    elif [ "$n" -gt "$max_remeasure" ]; then
      echo "::warning::$n census rows changed on main during the run; keeping the run's rows."
    else
      echo "Measuring again the repos main changed: $repos"
      pnpm atlas census --mode refresh --only "$repos" || return 1
      # Past the census's own day (UTC), that also wrote a new day of history from the run's rows:
      # keep the run's history; the next run writes that day.
      if [ "$(git show "$run:data/census/census.json" | jq -r '.generatedAt[:10]')" != "$(date -u +%F)" ]; then
        echo "The run's day is over: keeping its history files."
        rm -rf data/census/history && git checkout -q "$run" -- data/census/history || return 1
      fi
    fi
  fi
  pnpm atlas census-explorer || return 1
  pnpm atlas profile || return 1
  pnpm atlas icons || return 1

  # Main's grade log plus this run's changes, each once.
  local dups
  dups=$(jq '[group_by([.slug, .version, .date, .from, .to])[] | select(length > 1)] | length' \
    data/generated/grade-log.json) || return 1
  if [ "$dups" != 0 ]; then
    echo "::error::The rebuilt grade log has $dups repeated entries."
    return 1
  fi
  git add -A "${paths[@]}" || return 1
  git commit -q -m "$msg" || return 1
}

# Repos an alert froze after the run picked their releases: picked again under main's freezes and
# folded into the snapshot commit. Returns non-zero on any failure.
refreeze() {
  local repos
  git show "$base:data/advisories.json" >"$tmp/adv-run.json" 2>/dev/null ||
    echo '{"advisories":[]}' >"$tmp/adv-run.json"
  repos=$(scripts/census-refrozen.sh "$tmp/adv-run.json" data/advisories.json data/census/census.json) ||
    return 1
  [ -z "$repos" ] && return 0
  echo "Frozen by an alert during the run, picking their releases again: $repos"
  pnpm atlas census --mode refresh --only "$repos" || return 1
  if [ "$(git show "$run:data/census/census.json" | jq -r '.generatedAt[:10]')" != "$(date -u +%F)" ]; then
    rm -rf data/census/history && git checkout -q "$run" -- data/census/history || return 1
  fi
  pnpm atlas census-explorer || return 1
  pnpm atlas profile || return 1
  pnpm atlas icons || return 1
  git add -A "${paths[@]}" || return 1
  git diff --cached --quiet || git commit -q --amend --no-edit || return 1
}

# Pushes HEAD after refreeze; a failed refreeze still pushes (the alert is up on the site and in
# Zotero Atlas either way) and warns, and the next run picks again.
push() {
  if ! refreeze; then
    echo "::warning::Couldn't pick the releases of repos frozen during the run again."
    git reset -q --hard HEAD
    git clean -fdq -- "${paths[@]}"
  fi
  git push -q "$remote" "HEAD:refs/heads/$branch"
}

saved() {
  [ -n "${GITHUB_OUTPUT:-}" ] && echo "changed=true" >>"$GITHUB_OUTPUT"
  echo "Saved to $branch: $(git log -1 --format='%h %s')"
  exit 0
}

for try in $(seq "$tries"); do
  if git fetch -q "$remote" "$branch"; then
    if git rebase -q FETCH_HEAD; then
      if push; then saved; fi
    else
      git rebase --abort || true
      if land "$(git rev-parse FETCH_HEAD)"; then
        if push; then saved; fi
      else
        echo "::warning::Couldn't rebuild the snapshot on top of $branch."
        break
      fi
    fi
  fi
  [ "$try" -lt "$tries" ] && sleep $((try * wait))
done

fallback="census-unsaved/$(date -u +%F)-${RUN_ID:-local}"
git push -q "$remote" "$run:refs/heads/$fallback" &&
  echo "::error::Couldn't save the snapshot to $branch; it's on the branch $fallback"
exit 1
