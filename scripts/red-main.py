#!/usr/bin/env python3
"""One issue per workflow that fails on main, closed when it passes again.

Runs hourly from .github/workflows/red-main.yml. For each workflow in REPOS it
judges the newest finished run on the default branch whose jobs actually ran
(for a workflow that only runs on release tags, tag runs):

- failed in a step: open, or bring up to date, a `red-main` issue in this
  repository, naming the failing jobs, steps and error annotations;
- passed: close that workflow's open issue.

A run whose failed jobs never got a runner (GitHub capacity, mostly macOS)
tested nothing, so it is no verdict either way. Here it is re-run, at once and
then every RERUN_EVERY_HOURS (other repositories' runs can't be re-run with this
token). Only if the newest run has stayed untested for STARVED_HOURS does it
get an issue, saying that commit is untested.

An issue still open ESCALATE_HOURS after it opened mentions the owner once.
Branch runs are ignored: whoever pushed a branch watches its runs.

  python3 scripts/red-main.py                     act (needs GITHUB_TOKEN)
  python3 scripts/red-main.py --dry-run           print what it would do
  python3 scripts/red-main.py --classify REPO RUN [ATTEMPT]
"""

import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

API = "https://api.github.com"
HOME = os.environ.get("GITHUB_REPOSITORY", "iliasbeshimov/zoteroplugins.org")
REPOS = [
    "iliasbeshimov/zoteroplugins.org",
    "iliasbeshimov/zotero-source-finder",
    "iliasbeshimov/zotero-atlas",
]
SKIP = {
    # Its own failure notifies the owner (and nothing else would report it).
    ("iliasbeshimov/zoteroplugins.org", ".github/workflows/red-main.yml"),
}
LABEL = "red-main"
OWNER = "iliasbeshimov"
ESCALATE_HOURS = 24
STARVED_HOURS = 24
RERUN_EVERY_HOURS = 3
LOOK_BACK = 6
DECISIVE = {"success", "failure", "timed_out", "startup_failure"}
TAG = re.compile(r"^v\d")
ESCALATED = "<!-- red-main escalated -->"
TOKEN = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or ""


def gh(method, path, body=None):
    req = urllib.request.Request(
        API + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={
            "Authorization": f"Bearer {TOKEN}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "red-main",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        data = r.read()
    return json.loads(data) if data else None


def finished_runs(repo, wf, branch):
    """Finished runs on the default branch, newest first (tag runs for a tag-only workflow)."""
    base = f"/repos/{repo}/actions/workflows/{wf['id']}/runs?status=completed&per_page=30"
    runs = gh("GET", f"{base}&branch={urllib.parse.quote(branch)}")["workflow_runs"]
    runs = [r for r in runs if r["event"] != "pull_request"]
    if not runs:
        runs = [
            r
            for r in gh("GET", base)["workflow_runs"]
            if r["event"] == "push" and TAG.match(r["head_branch"] or "")
        ]
    return [r for r in runs if r["conclusion"] in DECISIVE]


def verdict(repo, runs):
    """(run, state, jobs, streak): the newest run whose jobs ran, 'pass' or 'fail'
    (None if none did in LOOK_BACK runs), and the starved runs newer than it,
    newest first."""
    streak = []
    for run in runs[:LOOK_BACK]:
        if run["conclusion"] == "success":
            return run, "pass", [], streak
        jobs = jobs_of(repo, run["id"])
        if classify(run, jobs) == "fail":
            return run, "fail", jobs, streak
        streak.append(run)
    return None, None, [], streak


def pending_since(repo, wf, branch, stamp):
    """A run of this workflow on branch created at or after stamp is queued or running
    (a new push, or a re-run of a starved run)."""
    path = f"/repos/{repo}/actions/workflows/{wf['id']}/runs?per_page=10"
    runs = gh("GET", f"{path}&branch={urllib.parse.quote(branch)}")["workflow_runs"]
    return any(r["status"] != "completed" and r["created_at"] >= stamp for r in runs)


def hours_since(stamp, now):
    return (now - datetime.fromisoformat(stamp.replace("Z", "+00:00"))).total_seconds() / 3600


def jobs_of(repo, run_id, attempt=None):
    path = f"/repos/{repo}/actions/runs/{run_id}"
    path += f"/attempts/{attempt}/jobs" if attempt else "/jobs"
    return gh("GET", f"{path}?per_page=100")["jobs"]


def classify(run, jobs):
    """'pass', 'starved' (bad jobs never started) or 'fail'."""
    if run["conclusion"] == "success":
        return "pass"
    bad = [j for j in jobs if j["conclusion"] not in ("success", "skipped", "neutral")]
    if not bad:
        return "fail"

    def never_started(j):
        ran = [s for s in j.get("steps") or [] if s["conclusion"] not in (None, "skipped")]
        return j["conclusion"] == "cancelled" and not ran

    return "starved" if all(never_started(j) for j in bad) else "fail"


def failure_lines(repo, jobs):
    lines = []
    for j in jobs:
        if j["conclusion"] in ("success", "skipped", "neutral"):
            continue
        steps = [s["name"] for s in j.get("steps") or [] if s["conclusion"] == "failure"]
        where = f" ({', '.join(steps)})" if steps else f" ({j['conclusion']})"
        lines.append(f"- [{j['name']}]({j['html_url']}){where}")
        try:
            notes = gh("GET", f"/repos/{repo}/check-runs/{j['id']}/annotations")
        except urllib.error.HTTPError:
            notes = []
        msgs = [
            n["message"].strip().splitlines()[0][:200]
            for n in notes
            if n.get("annotation_level") == "failure"
            and not n["message"].startswith("Process completed with exit code")
        ]
        lines += [f"  > {m}" for m in msgs[:3]]
        if len(lines) > 40:
            lines.append("- …")
            break
    return lines


def issue_body(repo, wf, run, lines, escalated, untested=False):
    commit = (run.get("head_commit") or {}).get("message", "").splitlines()[0:1]
    commit = f": {commit[0][:100]}" if commit else ""
    where = "a release tag" if TAG.match(run["head_branch"] or "") else "main"
    what = (
        f"has not run on {where} for {STARVED_HOURS} hours: its jobs never got a GitHub runner"
        if untested
        else f"fails on {where}"
    )
    body = [
        marker(repo, wf),
        f"**{wf['name']}** in [{repo}](https://github.com/{repo}) {what}.",
        "",
        f"{'Untested' if untested else 'Latest failing'} run: {run['html_url']} ({run['event']}, "
        f"{run['head_sha'][:7]}{commit}), {run['updated_at']}.",
        "",
        *lines,
        "",
        "This issue closes itself when the workflow runs and passes again.",
    ]
    if escalated:
        body.append(ESCALATED)
    return "\n".join(body)


def marker(repo, wf):
    return f"<!-- red-main {repo} {wf['path']} -->"


def main(dry):
    def act(what, method, path, body=None):
        if what:
            print(("would " if dry else "") + what)
        return None if dry else gh(method, path, body)

    if not dry:
        try:
            gh("POST", f"/repos/{HOME}/labels", {"name": LABEL, "color": "b60205"})
        except urllib.error.HTTPError as e:
            if e.code != 422:
                raise
    open_issues = gh("GET", f"/repos/{HOME}/issues?labels={LABEL}&state=open&per_page=100")
    now = datetime.now(timezone.utc)

    for repo in REPOS:
        branch = gh("GET", f"/repos/{repo}")["default_branch"]
        workflows = gh("GET", f"/repos/{repo}/actions/workflows?per_page=100")["workflows"]
        for wf in workflows:
            if wf["state"] != "active" or (repo, wf["path"]) in SKIP:
                continue
            runs = finished_runs(repo, wf, branch)
            if not runs:
                continue
            issue = next((i for i in open_issues if marker(repo, wf) in (i["body"] or "")), None)
            run, state, jobs, streak = verdict(repo, runs)
            name = f"{repo} · {wf['name']}"
            starved = streak[0] if streak else None
            untested = False
            if starved:
                # Untested since the oldest run of the streak: a new push that starves
                # too doesn't restart the clock.
                age = hours_since(streak[-1]["created_at"], now)
                print(f"starved  {name}  {starved['html_url']} (no runner, {age:.0f} h)")
                if pending_since(repo, wf, branch, starved["created_at"]):
                    print(f"         {name}: a newer run or a re-run is queued or running; wait")
                elif age < STARVED_HOURS:
                    due = starved["run_attempt"] == 1 or (
                        hours_since(starved["updated_at"], now) >= RERUN_EVERY_HOURS
                    )
                    if repo == HOME and due:
                        try:
                            act(
                                f"re-run {name} {starved['html_url']} (jobs never got a runner)",
                                "POST",
                                f"/repos/{repo}/actions/runs/{starved['id']}/rerun-failed-jobs",
                            )
                        except urllib.error.HTTPError as e:
                            print(f"         re-run refused: HTTP {e.code}")
                elif state != "fail":
                    run, state, jobs, untested = starved, "fail", jobs_of(repo, starved["id"]), True
            if not run:
                continue
            print(f"{'untested' if untested else state:8} {name}  {run['html_url']}")

            if state == "pass":
                if starved:
                    continue  # the newest commit is untested: don't call it fixed yet
                if issue:
                    act(
                        f"close #{issue['number']} ({name} passes)",
                        "POST",
                        f"/repos/{HOME}/issues/{issue['number']}/comments",
                        {"body": f"Passes again: {run['html_url']}"},
                    )
                    act(
                        "",
                        "PATCH",
                        f"/repos/{HOME}/issues/{issue['number']}",
                        {"state": "closed", "state_reason": "completed"},
                    )
                continue

            lines = failure_lines(repo, jobs) or [f"- The run ended as {run['conclusion']}."]
            if untested:
                lines.append(
                    f"- Re-run {starved['run_attempt'] - 1} times; this commit is untested there."
                )
            elif starved:
                lines.append(
                    f"- A newer run never got a runner, so it is not known yet whether it "
                    f"passes: {starved['html_url']}"
                )
            if not issue:
                kind = "Untested" if untested else "Failing"
                act(
                    f"open issue: {name} {kind.lower()} ({run['html_url']})",
                    "POST",
                    f"/repos/{HOME}/issues",
                    {
                        "title": f"{kind} on main: {wf['name']} ({repo.split('/')[1]})",
                        "body": issue_body(repo, wf, run, lines, False, untested),
                        "labels": [LABEL],
                    },
                )
                continue

            escalated = ESCALATED in (issue["body"] or "")
            due = not escalated and hours_since(issue["created_at"], now) > ESCALATE_HOURS
            body = issue_body(repo, wf, run, lines, escalated or due, untested)
            if body != issue["body"]:
                act(
                    f"update #{issue['number']} ({name}: {run['html_url']})",
                    "PATCH",
                    f"/repos/{HOME}/issues/{issue['number']}",
                    {"body": body},
                )
            if due:
                act(
                    f"mention @{OWNER} on #{issue['number']} (open {ESCALATE_HOURS} h)",
                    "POST",
                    f"/repos/{HOME}/issues/{issue['number']}/comments",
                    {
                        "body": (
                            f"@{OWNER} {wf['name']} has not been able to run on main for over "
                            f"{STARVED_HOURS + ESCALATE_HOURS} hours: GitHub never gave its "
                            "jobs a runner. Running that check another way is up to you."
                        )
                        if untested
                        else f"@{OWNER} {wf['name']} has failed on main for over "
                        f"{ESCALATE_HOURS} hours and nothing has fixed it yet."
                    },
                )


if __name__ == "__main__":
    if not TOKEN:
        sys.exit("red-main: set GITHUB_TOKEN")
    args = sys.argv[1:]
    if args[:1] == ["--classify"]:
        repo, run_id = args[1], args[2]
        attempt = args[3] if len(args) > 3 else None
        run = gh("GET", f"/repos/{repo}/actions/runs/{run_id}")
        if attempt:
            run = gh("GET", f"/repos/{repo}/actions/runs/{run_id}/attempts/{attempt}")
        jobs = jobs_of(repo, run_id, attempt)
        print(classify(run, jobs))
        print("\n".join(failure_lines(repo, jobs)))
    else:
        main(dry="--dry-run" in args)
