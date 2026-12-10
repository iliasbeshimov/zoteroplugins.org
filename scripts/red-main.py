#!/usr/bin/env python3
"""One issue per workflow that fails on main, closed when it passes again.

Runs hourly from .github/workflows/red-main.yml. For each workflow in REPOS it
reads the latest finished run on the default branch (for a workflow that only
runs on release tags, the latest tag run):

- failed in a step: open, or bring up to date, a `red-main` issue in this
  repository, naming the failing jobs, steps and error annotations;
- failed only because jobs never got a runner (GitHub capacity): re-run the
  failed jobs once, here only (other repositories' runs can't be re-run with
  this token), and open an issue if a re-run starves too;
- passed: close that workflow's open issue.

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
    # Census reports its own failures (the nightly-failure issue).
    ("iliasbeshimov/zoteroplugins.org", ".github/workflows/census.yml"),
    ("iliasbeshimov/zoteroplugins.org", ".github/workflows/red-main.yml"),
}
LABEL = "red-main"
OWNER = "iliasbeshimov"
ESCALATE_HOURS = 24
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


def latest_run(repo, wf, branch):
    base = f"/repos/{repo}/actions/workflows/{wf['id']}/runs?status=completed&per_page=30"
    runs = gh("GET", f"{base}&branch={urllib.parse.quote(branch)}")["workflow_runs"]
    runs = [r for r in runs if r["event"] != "pull_request"]
    if not runs:
        runs = [
            r
            for r in gh("GET", base)["workflow_runs"]
            if r["event"] == "push" and TAG.match(r["head_branch"] or "")
        ]
    return next((r for r in runs if r["conclusion"] in DECISIVE), None)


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


def issue_body(repo, wf, run, lines, escalated):
    commit = (run.get("head_commit") or {}).get("message", "").splitlines()[0:1]
    commit = f": {commit[0][:100]}" if commit else ""
    where = "a release tag" if TAG.match(run["head_branch"] or "") else "main"
    body = [
        marker(repo, wf),
        f"**{wf['name']}** in [{repo}](https://github.com/{repo}) fails on {where}.",
        "",
        f"Latest failing run: {run['html_url']} ({run['event']}, "
        f"{run['head_sha'][:7]}{commit}), {run['updated_at']}.",
        "",
        *lines,
        "",
        "This issue closes itself when the workflow passes again.",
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
            run = latest_run(repo, wf, branch)
            if not run:
                continue
            issue = next((i for i in open_issues if marker(repo, wf) in (i["body"] or "")), None)
            state = "pass" if run["conclusion"] == "success" else None
            jobs = [] if state else jobs_of(repo, run["id"])
            state = state or classify(run, jobs)
            name = f"{repo} · {wf['name']}"
            print(f"{state:8} {name}  {run['html_url']}")

            if state == "pass":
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

            if state == "starved" and repo == HOME and run["run_attempt"] < 2:
                act(
                    f"re-run {name} {run['html_url']} (jobs never got a runner)",
                    "POST",
                    f"/repos/{repo}/actions/runs/{run['id']}/rerun-failed-jobs",
                )
                continue

            lines = failure_lines(repo, jobs) or [f"- The run ended as {run['conclusion']}."]
            if state == "starved":
                lines.append("- Jobs never got a runner, again after a re-run.")
            if not issue:
                act(
                    f"open issue: {name} fails ({run['html_url']})",
                    "POST",
                    f"/repos/{HOME}/issues",
                    {
                        "title": f"Failing on main: {wf['name']} ({repo.split('/')[1]})",
                        "body": issue_body(repo, wf, run, lines, False),
                        "labels": [LABEL],
                    },
                )
                continue

            escalated = ESCALATED in (issue["body"] or "")
            opened = datetime.fromisoformat(issue["created_at"].replace("Z", "+00:00"))
            due = not escalated and (now - opened).total_seconds() > ESCALATE_HOURS * 3600
            body = issue_body(repo, wf, run, lines, escalated or due)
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
                        "body": f"@{OWNER} {wf['name']} has failed on main for over "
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
