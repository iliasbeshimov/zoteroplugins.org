"""What the watch asks besides the registries: SafeDep's malware analysis, OSV, GitHub.

SafeDep's results are licensed for internal use: they reach only private issues, never the public
log, a commit, the Actions cache or an alert's text. A `not_found` (never analysed) is not clean.
"""

import json, os, re, threading
from concurrent.futures import ThreadPoolExecutor

from common import parse_ts

SAFEDEP_ECO = {"pypi": "ECOSYSTEM_PYPI", "npm": "ECOSYSTEM_NPM"}
OSV_ECO = {"pypi": "PyPI", "npm": "npm"}
WORDS = ("compromised", "malware", "malicious", "backdoor", "hacked")


# ---------- SafeDep ----------

class SafeDep:
    METHOD = "/safedep.services.malysis.v1.MalwareAnalysisService/QueryPackageAnalysis"

    def __init__(self, net, workers=32):
        self.net, self.workers = net, workers
        self.key, self.tenant = os.environ.get("SAFEDEP_API_KEY"), os.environ.get("SAFEDEP_TENANT_ID")
        self.key_refused = False
        self.lock = threading.Lock()

    def one(self, eco, name, version):
        """{'verdict': 'malware'|'clean'|'unknown'|'error', 'confidence', 'at', 'summary'}"""
        body = {"target": {"packageVersion": {"package": {"ecosystem": SAFEDEP_ECO[eco], "name": name}, "version": version}}}
        tries = []
        if self.key and self.tenant and not self.key_refused:
            tries.append(("https://api.safedep.io", {"authorization": self.key, "x-tenant-id": self.tenant}))
        tries.append(("https://community-api.safedep.io", {}))
        for base, headers in tries:
            st, d, _ = self.net.request("POST", base + self.METHOD, headers, body)
            if st in (401, 403) and headers:
                with self.lock:
                    self.key_refused = True
                continue
            if st == 200 and isinstance(d, dict):
                rep = d.get("report") or {}
                inf = rep.get("inference") or {}
                return {"verdict": "malware" if inf.get("isMalware") else "clean",
                        "confidence": (inf.get("confidence") or "").replace("CONFIDENCE_", "").lower() or None,
                        "at": rep.get("analyzedAt"),
                        "summary": (inf.get("summary") or "").replace(
                            "**Note:** *This report is updated by a verification record*", "").strip()[:1500]}
            if st == 404 or (isinstance(d, dict) and d.get("code") == "not_found"):
                return {"verdict": "unknown", "confidence": None, "at": None, "summary": None}
            return {"verdict": "error", "confidence": None, "at": None, "summary": f"HTTP {st}"}
        return {"verdict": "error", "confidence": None, "at": None, "summary": "no endpoint answered"}

    def many(self, triples):
        triples = list(dict.fromkeys(triples))
        if not triples:
            return {}
        first = self.one(*triples[0])  # a refused key is found out once, not per lookup
        with ThreadPoolExecutor(self.workers) as pool:
            rest = list(pool.map(lambda t: self.one(*t), triples[1:]))
        return dict(zip(triples, [first] + rest))


# ---------- OSV ----------

class OSV:
    def __init__(self, net):
        self.net = net
        self.entries = {}

    def entry(self, vid):
        if vid not in self.entries:
            st, d, _ = self.net.request("GET", f"https://api.osv.dev/v1/vulns/{vid}")
            self.entries[vid] = d if st == 200 and isinstance(d, dict) else None
        return self.entries[vid]

    def malicious(self, triples):
        """{(eco, name, version): [entry]} for MAL- entries OSV matches to that exact version. Raises
        when OSV doesn't answer: a run without OSV mustn't look like a clean one."""
        out = {}
        triples = list(dict.fromkeys(triples))
        for i in range(0, len(triples), 1000):
            chunk = triples[i:i + 1000]
            st, d, _ = self.net.request("POST", "https://api.osv.dev/v1/querybatch", None, {
                "queries": [{"package": {"name": n, "ecosystem": OSV_ECO[e]}, "version": v} for e, n, v in chunk]})
            if st != 200 or not isinstance(d, dict):
                raise RuntimeError("osv querybatch")
            for (e, n, v), res in zip(chunk, d.get("results") or []):
                vulns = list((res or {}).get("vulns") or [])
                token = (res or {}).get("next_page_token")
                while token:  # a long list comes in pages; a MAL- entry may be on a later one
                    st, more, _ = self.net.request("POST", "https://api.osv.dev/v1/query", None, {
                        "package": {"name": n, "ecosystem": OSV_ECO[e]}, "version": v, "page_token": token})
                    if st != 200 or not isinstance(more, dict):
                        raise RuntimeError("osv query")
                    vulns += more.get("vulns") or []
                    token = more.get("next_page_token")
                ids = list(dict.fromkeys(x["id"] for x in vulns if str(x.get("id", "")).startswith("MAL-")))
                if ids:
                    out[(e, n, v)] = [summary_of(self.entry(i), i) for i in ids]
        return out

    def mal_versions(self, pairs):
        """{(eco, name): [versions]} that any MAL- entry on the name lists, whichever version is asked
        about (for libraries bundled at a version nobody could tell)."""
        out, pairs = {}, sorted(set(pairs))
        for i in range(0, len(pairs), 1000):
            chunk = pairs[i:i + 1000]
            st, d, _ = self.net.request("POST", "https://api.osv.dev/v1/querybatch", None, {
                "queries": [{"package": {"name": n, "ecosystem": OSV_ECO[e]}} for e, n in chunk]})
            if st != 200 or not isinstance(d, dict):
                raise RuntimeError("osv querybatch")
            for (e, n), res in zip(chunk, d.get("results") or []):
                ids = [x["id"] for x in (res or {}).get("vulns") or []]
                token = (res or {}).get("next_page_token")
                while token:
                    st, more, _ = self.net.request("POST", "https://api.osv.dev/v1/query", None, {
                        "package": {"name": n, "ecosystem": OSV_ECO[e]}, "page_token": token})
                    if st != 200 or not isinstance(more, dict):
                        raise RuntimeError("osv query")
                    ids += [x["id"] for x in more.get("vulns") or []]
                    token = more.get("next_page_token")
                vs = {v for i_ in ids if str(i_).startswith("MAL-")
                      for a in (self.entry(i_) or {}).get("affected") or []
                      if (a.get("package") or {}).get("name") == n for v in a.get("versions") or []}
                if vs:
                    out[(e, n)] = sorted(vs)
        return out

    def by_package(self, eco_label, names):
        """{name: [full entries]} for package-level queries (GitHub Actions: OSV can't match their versions)."""
        names = sorted(set(names))
        if not names:
            return {}
        st, d, _ = self.net.request("POST", "https://api.osv.dev/v1/querybatch", None, {
            "queries": [{"package": {"name": n, "ecosystem": eco_label}} for n in names]})
        if st != 200 or not isinstance(d, dict):
            raise RuntimeError("osv querybatch")
        return {n: [e for e in (self.entry(x["id"]) for x in (res or {}).get("vulns") or []) if e]
                for n, res in zip(names, d.get("results") or [])}


def summary_of(e, vid):
    e = e or {}
    fixed = sorted({ev["fixed"] for a in e.get("affected") or [] for r in a.get("ranges") or []
                    for ev in r.get("events") or [] if "fixed" in ev})
    return {"id": vid, "summary": e.get("summary") or (e.get("details") or "")[:300], "withdrawn": e.get("withdrawn"),
            "published": e.get("published"), "fixed": fixed, "url": f"https://osv.dev/vulnerability/{vid}",
            "known": bool(e)}


# ---------- GitHub reports ----------

def keyword_issues(net, repos=None, since=None, repo=None):
    """Issues whose title says compromised, malware, malicious, backdoor or hacked: opened since
    `since` anywhere and kept for `repos`, or (with `repo`) ever in that one repository."""
    words = " OR ".join(WORDS)
    q = f"is:issue in:title {words}" + (f" repo:{repo}" if repo else "") + (f" created:>={since}" if since else "")
    out, page = [], 1
    while page <= 10:
        st, d = net.github("GET", f"search/issues?q={_quote(q)}&per_page=100&page={page}")
        if st != 200 or not isinstance(d, dict):
            raise RuntimeError("github search")
        for it in d.get("items") or []:
            r = "/".join((it.get("repository_url") or "").split("/")[-2:]).lower()
            if repo or r in (repos or ()):
                if any(w in (it.get("title") or "").lower() for w in WORDS):
                    out.append({"repo": r, "number": it["number"], "title": it["title"], "url": it["html_url"],
                                "at": it["created_at"], "author": (it.get("user") or {}).get("login")})
        if len(d.get("items") or []) < 100:
            break
        page += 1
    return out


def _quote(s):
    import urllib.parse
    return urllib.parse.quote(s, safe="")


def file_lacks(net, repo, ref, path, pattern):
    """True when the file at that branch or tag lacks the text (or is gone), False when it has it,
    None when GitHub didn't answer."""
    import urllib.parse
    st, text, _ = net.request("GET", f"https://raw.githubusercontent.com/{repo}/{urllib.parse.quote(ref)}/{path}")
    if st == 404:
        return True, f"{path} is gone from {repo}@{ref}"
    if st != 200:
        return None, f"couldn't read {path} (HTTP {st})"
    import json
    body = text if isinstance(text, str) else json.dumps(text)
    if pattern in body:
        return False, f"{repo}@{ref} {path} still contains {pattern}"
    return True, f"{repo}@{ref} {path} no longer contains {pattern}"


def tag_gone(net, repo, tag):
    """True when the repository has neither the tag nor a release for it."""
    import urllib.parse
    t = urllib.parse.quote(tag, safe="")
    s1, _ = net.github("GET", f"repos/{repo}/git/ref/tags/{t}")
    s2, _ = net.github("GET", f"repos/{repo}/releases/tags/{t}")
    if s1 == 404 and s2 == 404:
        return True, f"{repo} has neither the tag {tag} nor a release for it"
    if s1 not in (200, 404) or s2 not in (200, 404):
        return None, f"GitHub didn't answer for {repo}"
    return False, f"{repo} still has " + " and ".join(x for x, s in (("the tag", s1), ("the release", s2)) if s == 200)


IMAGE_ACCEPT = ", ".join(("application/vnd.oci.image.index.v1+json",
                          "application/vnd.docker.distribution.manifest.list.v2+json",
                          "application/vnd.oci.image.manifest.v1+json",
                          "application/vnd.docker.distribution.manifest.v2+json"))


def image_digest(image, tag, fetch=None):
    """(status, digest) of a public ghcr.io image tag: 404 when the tag is gone, 0 when unreachable."""
    import urllib.error, urllib.request
    from common import UA

    def default_fetch(url, headers, method="GET"):
        req = urllib.request.Request(url, headers={"user-agent": UA, **headers}, method=method)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, b""
        except (urllib.error.URLError, TimeoutError, OSError):
            return 0, {}, b""

    fetch = fetch or default_fetch
    path = image.removeprefix("ghcr.io/")
    st, _, body = fetch(f"https://ghcr.io/token?scope=repository:{path}:pull", {})
    if st != 200:
        return 0, None
    token = json.loads(body or b"{}").get("token")
    st, headers, _ = fetch(f"https://ghcr.io/v2/{path}/manifests/{tag}",
                           {"authorization": f"Bearer {token}", "accept": IMAGE_ACCEPT}, "HEAD")
    return st, (headers.get("docker-content-digest") if st == 200 else None)


def image_tags_clean(image, tags, bad, fetch=None):
    """True when each tag is gone or points at none of the bad digests (rebuilt from clean code)."""
    left = []
    for tag in tags:
        st, digest = image_digest(image, tag, fetch)
        if st == 404:
            continue
        if st != 200 or not digest:
            return None, f"{image} didn't answer for {tag}"
        if digest in bad:
            left.append(tag)
    if left:
        return False, f"{image} still serves the hacked build under {', '.join(left)}"
    return True, f"{image} no longer serves a hacked build under {', '.join(tags)}"


# ---------- our own stack (public repositories) ----------

STACK_REPOS = ("iliasbeshimov/zoteroplugins.org", "iliasbeshimov/zotero-atlas", "iliasbeshimov/zotero-source-finder")
WORKFLOW_RE = re.compile(r"(^|/)\.github/workflows/[^/]+\.ya?ml$")
ACTION_FILE_RE = re.compile(r"(^|/)action\.ya?ml$")
LOCK_RE = re.compile(r"(^|/)pnpm-lock\.yaml$")


def lock_packages(text):
    """{(name, version)} from the packages: section of a pnpm lockfile (v9): exact versions only."""
    out, on = set(), False
    for line in text.splitlines():
        if re.match(r"^\S", line):
            on = line.rstrip() == "packages:"
            continue
        m = on and re.match(r"^  '?(@?[^\s'@]+(?:/[^\s'@]+)?)@([^\s'(]+)'?:\s*$", line)
        if m and re.match(r"^\d+\.\d+\.\d+", m.group(2)):
            out.add((m.group(1), m.group(2)))
    return out


def uses_of(text):
    out = []
    for m in re.finditer(r"^[ \t-]*uses:[ \t]*['\"]?([^\s'\"#]+)['\"]?[ \t]*(?:#[ \t]*(\S+))?", text, re.M):
        spec = m.group(1)
        if spec.startswith(("./", "docker://")) or "@" not in spec:
            continue
        name, ref = spec.split("@", 1)
        comment = (m.group(2) or "").lstrip("v")
        pinned = bool(re.match(r"^[0-9a-f]{40}$", ref))
        exact = ref.lstrip("v") if re.match(r"^v?\d+\.\d+\.\d+$", ref) else None
        version = comment if pinned and re.match(r"^\d+(\.\d+)*$", comment) else exact
        out.append({"name": "/".join(name.split("/")[:2]), "ref": ref, "version": version, "sha": pinned})
    return out


def secrets_of(text):
    return sorted(set(re.findall(r"secrets\.([A-Za-z0-9_]+)", text)) - {"GITHUB_TOKEN"})


def stack(net, repos=STACK_REPOS):
    """{'packages': [(name, version, where)], 'actions': [{name, ref, version, sha, where}], 'jobs': {...}}"""
    import json
    pk, acts, jobs = {}, {}, {}
    for repo in repos:
        st, tree = net.github("GET", f"repos/{repo}/git/trees/HEAD?recursive=1")
        if st != 200 or not isinstance(tree, dict) or tree.get("truncated"):
            raise RuntimeError("stack tree")
        for t in tree.get("tree") or []:
            p = t["path"]
            if t.get("type") != "blob" or "node_modules/" in p:
                continue
            if not (WORKFLOW_RE.search(p) or ACTION_FILE_RE.search(p) or LOCK_RE.search(p) or p == "package.json"):
                continue
            st, text, _ = net.request("GET", f"https://raw.githubusercontent.com/{repo}/HEAD/{p}")
            if st != 200:
                raise RuntimeError("stack file")
            text = text if isinstance(text, str) else json.dumps(text)
            where = f"{repo}: {p}"
            if LOCK_RE.search(p):
                for n, v in lock_packages(text):
                    pk.setdefault((n, v), set()).add(where)
            elif p == "package.json":
                try:
                    m = re.match(r"^(pnpm|yarn|npm)@(\d+\.\d+\.\d+)", (json.loads(text) or {}).get("packageManager") or "")
                except json.JSONDecodeError:
                    m = None
                if m:
                    pk.setdefault((m.group(1), m.group(2)), set()).add(f"{where} (packageManager)")
            else:
                used = uses_of(text)
                for u in used:
                    acts.setdefault((u["name"], u["ref"]), dict(u, where=set()))["where"].add(where)
                if WORKFLOW_RE.search(p):
                    jobs[where] = {"secrets": secrets_of(text), "pnpm": bool(re.search(r"\bpnpm (install|i)\b", text)),
                                   "actions": sorted({u["name"] for u in used})}
    return {"packages": [(n, v, sorted(w)) for (n, v), w in sorted(pk.items())],
            "actions": [dict(a, where=sorted(a["where"])) for _, a in sorted(acts.items())], "jobs": jobs}


def in_ranges(events, version, key):
    v = key(version)
    at = lambda e: key(re.sub(r"^v", "", str(next(iter(e.values())))))
    hit = False
    for e in sorted(events, key=at):
        kind = next(iter(e))
        if kind == "introduced" and at(e) <= v:
            hit = True
        elif kind == "fixed" and at(e) <= v:
            hit = False
        elif kind == "last_affected" and at(e) < v:
            hit = False
    return hit


def tag_commit(net, repo, tag):
    """('ok', sha) following annotated tags; ('gone', None) only on a 404; ('error', None) otherwise."""
    st, d = net.github("GET", f"repos/{repo}/git/ref/tags/{tag}")
    if st == 404:
        return "gone", None
    if st != 200 or not isinstance(d, dict):
        return "error", None
    obj = d.get("object") or {}
    for _ in range(3):
        if obj.get("type") != "tag":
            break
        st, d = net.github("GET", f"repos/{repo}/git/tags/{obj.get('sha')}")
        if st != 200 or not isinstance(d, dict):
            return "error", None
        obj = d.get("object") or {}
    return ("ok", obj["sha"]) if obj.get("type") == "commit" and obj.get("sha") else ("error", None)


def jobs_running(stack_, where, kind, name):
    out = {}
    repos = {w.split(": ")[0] for w in where}
    for job, j in stack_["jobs"].items():
        repo = job.split(": ")[0]
        if kind == "action" and job in where:
            out[job] = j["secrets"]
        elif kind == "npm" and repo in repos and (j["pnpm"] if name != "pnpm" else "pnpm/action-setup" in j["actions"]):
            out[job] = j["secrets"]
    return out


def newest_at(times):
    ts = [parse_ts(t) for t in times if t]
    ts = [t for t in ts if t]
    return max(ts) if ts else None
