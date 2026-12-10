"""npm and PyPI, as the watch needs them: versions with their upload times, takedown signs, the
dependencies a version declares, and the GitHub repository behind a package.

Each package is fetched with its last ETag, so an unchanged package costs a 304. The cache holds
only what the registries publish (plus when a version was first missed or served again), never a
malware verdict: it lives in the Actions cache of a public repository.

A version counts as removed only when an earlier run saw it served and the registry answered
this time without it; `removed` keeps its upload time, so an alert's quiet period stays datable.
A removed version served again is `restored`, and a package taken down and back is too
(`restoredAt`): the registry taking back its takedown. A registry that doesn't answer (status 0,
5xx) changes nothing.
"""

import re, urllib.parse
from concurrent.futures import ThreadPoolExecutor

from common import iso, norm_pypi, parse_ts
from ranges import split_requirement, vkey

GITHUB_RE = re.compile(r"github\.com[/:]([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[/#?].*)?$")
TAKEN_DOWN = ("placeholder", "quarantined", "unpublished", "missing")


def github_repo(url):
    m = GITHUB_RE.search(url or "")
    return f"{m.group(1)}/{m.group(2)}".lower() if m else None


def _empty():
    return {"etag": None, "status": None, "latest": None, "versions": {}, "deps": {}, "repo": None,
            "removed": {}, "restored": {}, "restoredAt": None, "checkedAt": None, "goneAt": {}}


class Registry:
    """info(eco, name) -> summary; the summaries persist between runs in `cache`."""

    def __init__(self, net, cache, now, workers=16):
        self.net, self.cache, self.now, self.workers = net, cache, now, workers
        self.fresh = {}  # this run's answers: key -> summary

    @staticmethod
    def key(eco, name):
        return f"{eco}:{norm_pypi(name) if eco == 'pypi' else name}"

    def info(self, eco, name):
        k = self.key(eco, name)
        if k not in self.fresh:
            self.fresh[k] = self._fetch(eco, name, self.cache.get(k))
            if self.fresh[k]["status"] != "error":
                self.cache[k] = self.fresh[k]
        return self.fresh[k]

    def prefetch(self, pairs):
        todo = list(dict.fromkeys((e, n) for e, n in pairs if self.key(e, n) not in self.fresh))
        with ThreadPoolExecutor(self.workers) as pool:
            list(pool.map(lambda p: self.info(*p), todo))

    # ---------- fetching ----------

    def _fetch(self, eco, name, old):
        old = old or _empty()
        out = self._npm(name, old) if eco == "npm" else self._pypi(name, old)
        if out["status"] == "error":
            return dict(old, status="error") if old.get("status") else dict(_empty(), status="error")
        out = dict(out)
        out["removed"] = dict(old.get("removed") or {})
        out["restored"] = dict(old.get("restored") or {})
        out["restoredAt"] = old.get("restoredAt")
        # Versions seen served before and missing now: removed (never on a first sighting).
        for v, x in (old.get("versions") or {}).items():
            if v not in out["versions"] and v not in out["removed"]:
                out["removed"][v] = {"removedAt": iso(self.now), "at": (x or {}).get("at")}
        for v in list(out["removed"]):
            if v in out["versions"]:
                del out["removed"][v]
                out["restored"][v] = iso(self.now)
        if old.get("status") in TAKEN_DOWN and out["status"] == "ok":
            out["restoredAt"] = iso(self.now)
        out["checkedAt"] = iso(self.now)
        return out

    def _npm(self, name, old):
        url = "https://registry.npmjs.org/" + urllib.parse.quote(name, safe="@")
        st, d, etag = self.net.request("GET", url, {"accept": "application/json"}, etag=old.get("etag"))
        if st == 304 and old.get("status"):
            return dict(old)
        if st == 404:
            return dict(_empty(), status="missing", repo=old.get("repo"))
        if st != 200 or not isinstance(d, dict):
            return {"status": "error"}
        out = dict(_empty(), etag=etag)
        times = d.get("time") or {}
        if times.get("unpublished"):
            out["status"] = "unpublished"
            out["repo"] = old.get("repo")
            return out
        for v, man in (d.get("versions") or {}).items():
            out["versions"][v] = {"at": times.get(v), "yanked": False, "reason": None}
            deps = {**(man.get("optionalDependencies") or {}), **(man.get("dependencies") or {})}
            out["deps"][v] = [[n, r, ""] for n, r in sorted(deps.items())]
        # npm keeps the upload time of a version it no longer serves: when a bad version came out
        out["goneAt"] = {v: t for v, t in times.items() if v not in out["versions"] and v not in ("created", "modified")}
        out["latest"] = (d.get("dist-tags") or {}).get("latest")
        # npm's security holding package is a lone 0.0.1-security as `latest` (tslib has an old one
        # from a name dispute and is fine).
        placeholder = out["latest"] == "0.0.1-security" or (
            "security holding package" in (d.get("description") or "") and set(out["versions"]) <= {"0.0.1-security"})
        out["status"] = "placeholder" if placeholder else "ok"
        repo = d.get("repository")
        out["repo"] = github_repo(repo.get("url") if isinstance(repo, dict) else repo)
        # Dependencies are kept for the versions the watch may resolve to, not all thousands.
        keep = self._deps_to_keep(out) | set(old.get("deps") or {})
        out["deps"] = {v: ds for v, ds in out["deps"].items() if v in keep}
        return out

    def _pypi(self, name, old):
        st, d, etag = self.net.request("GET", f"https://pypi.org/pypi/{urllib.parse.quote(name)}/json",
                                       etag=old.get("etag"))
        if st == 304 and old.get("status"):
            return dict(old)
        if st == 404:
            st2, simple, _ = self.net.request("GET", f"https://pypi.org/simple/{norm_pypi(name)}/",
                                              {"accept": "application/vnd.pypi.simple.v1+json"})
            if st2 == 200 and isinstance(simple, dict) and (simple.get("project-status") or {}).get("status") == "quarantined":
                return dict(_empty(), status="quarantined", repo=old.get("repo"))
            if st2 in (200, 404):
                return dict(_empty(), status="missing", repo=old.get("repo"))
            return {"status": "error"}
        if st != 200 or not isinstance(d, dict):
            return {"status": "error"}
        out = dict(_empty(), etag=etag, status="ok")
        info = d.get("info") or {}
        for v, files in (d.get("releases") or {}).items():
            if not files:
                continue  # no files: nothing to install
            times = sorted(f.get("upload_time_iso_8601") or "" for f in files if f.get("upload_time_iso_8601"))
            yanked = all(f.get("yanked") for f in files)
            reason = next((f.get("yanked_reason") for f in files if f.get("yanked_reason")), None)
            out["versions"][v] = {"at": times[0] if times else None, "yanked": yanked, "reason": reason}
        out["latest"] = info.get("version")
        old_deps = old.get("deps") or {}
        out["deps"] = {v: ds for v, ds in old_deps.items() if v in out["versions"] and v != out["latest"]}
        if out["latest"]:
            out["deps"][out["latest"]] = [list(r) for r in (split_requirement(x) for x in info.get("requires_dist") or []) if r]
        urls = list((info.get("project_urls") or {}).values()) + [info.get("home_page") or ""]
        out["repo"] = next((r for r in map(github_repo, urls) if r), None)
        return out

    def _deps_to_keep(self, s):
        served_ = sorted(s["versions"], key=lambda v: vkey("npm", v))
        return set(served_[-3:]) | ({s["latest"]} if s["latest"] else set())

    def version_deps(self, eco, name, version):
        """[[dep, range, marker]] that `version` declares, or None when it can't be read."""
        s = self.info(eco, name)
        if version in s.get("deps", {}):
            return s["deps"][version]
        if eco == "npm":
            st, d, _ = self.net.request("GET", "https://registry.npmjs.org/" + urllib.parse.quote(name, safe="@") + "/" + version)
            if st != 200 or not isinstance(d, dict):
                return None
            deps = {**(d.get("optionalDependencies") or {}), **(d.get("dependencies") or {})}
            out = [[n, r, ""] for n, r in sorted(deps.items())]
        else:
            st, d, _ = self.net.request("GET", f"https://pypi.org/pypi/{urllib.parse.quote(name)}/{version}/json")
            if st != 200 or not isinstance(d, dict):
                return None
            out = [list(r) for r in (split_requirement(x) for x in (d.get("info") or {}).get("requires_dist") or []) if r]
        s.setdefault("deps", {})[version] = out
        return out


def served(s, v):
    """The registry hands out this version to an install that asks for it by range."""
    x = (s.get("versions") or {}).get(v)
    return bool(x) and not x.get("yanked") and s.get("status") == "ok"


def newest(eco, s, rng_ok=None):
    """The newest served, non-yanked version (that `rng_ok` accepts)."""
    vs = [v for v in s.get("versions") or {} if served(s, v) and (rng_ok is None or rng_ok(v))]
    return max(vs, key=lambda v: vkey(eco, v)) if vs else None


def upload_time(s, v):
    """When `v` was uploaded, also after the registry removed it."""
    x = (s.get("versions") or {}).get(v) or (s.get("removed") or {}).get(v) or {}
    return parse_ts(x.get("at") if isinstance(x, dict) else None) or parse_ts((s.get("goneAt") or {}).get(v))


def recent_versions(eco, s, now, days, cap):
    from common import days_ago
    cutoff = days_ago(now, days)
    vs = [v for v, x in (s.get("versions") or {}).items() if parse_ts(x.get("at")) and parse_ts(x["at"]) >= cutoff]
    return sorted(vs, key=lambda v: vkey(eco, v), reverse=True)[:cap]
