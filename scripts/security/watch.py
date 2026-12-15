"""The hourly security watch: every package a listed plugin installs, runs or bundles, the whole
dependency tree behind them, and our own stack, checked against OSV, the registries and SafeDep's
malware analysis. Alerts publish, lift and withdraw by the rules in decide.py, with no one's yes.

Runs in the public repository (.github/workflows/security-watch.yml). What stays private:
  - the log: in Actions it says only how many packages were checked (common.say);
  - SafeDep's results: asked fresh every run, never written to the cache, a commit or the log;
    they reach the private outreach repository's issues only;
  - private notices (a sign without public evidence, our own stack, the breaker, a stuck lift)
    go to the outreach repository through a GitHub App token that can only open issues there.
Without that token the run is a shadow run: it decides everything and writes nothing.

    python3 scripts/security/watch.py [--watchlist F] [--advisories F] [--cache F] [--json F]

Run by hand it prints what it decided and what it would write (nothing is written unless
OUTREACH_TOKEN is set and --advisories isn't given).
"""

import base64, json, os, sys, time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import decide  # noqa: E402
from checks import OSV, SafeDep, file_lacks, image_tags_clean, in_ranges, keyword_issues, stack, tag_commit, tag_gone  # noqa: E402
from common import PUBLIC_LOG, Net, die_quietly, iso, norm, parse_ts, say, utcnow  # noqa: E402
from ranges import satisfies, vkey  # noqa: E402
from registry import Registry, newest, recent_versions  # noqa: E402

SITE_REPO = "iliasbeshimov/zoteroplugins.org"
OUTREACH = "iliasbeshimov/zoteroplugins-outreach"
RAW = f"https://raw.githubusercontent.com/{SITE_REPO}/main"
ADVISORIES = "data/advisories.json"
CACHE = ".cache/security/registry.json"
COMMITTER = {"name": "Ilias Beshimov", "email": "2678455+iliasbeshimov@users.noreply.github.com"}
AGENT = "<!-- agent -->"
SITE = "https://zoteroplugins.org"
RECENT_DAYS = 30
MAX_VERSIONS = 12
MAX_NODES = 8000  # versions resolved in what plugins install
MAX_BUNDLED_NODES = 12000  # and, separately, under libraries bundled in their files
MAX_REPORT_REPOS = 40
CENSUS_WAIT_MIN = 40
COMMIT_KINDS = {"published", "updated", "lifted", "withdrawn"}
CACHE_VERSION = 2
LABELS = {"security-published": ("B60205", "Published by the security watch: reply no to take it down"),
          "security-alert": ("D93F0B", "Security watch: reply yes to publish the draft, no to drop it"),
          "security-notice": ("0E8A16", "Security watch: for your information")}


def log(*a):
    """Detail for a run by hand; nothing in Actions."""
    if not PUBLIC_LOG:
        print(*a, flush=True)


def read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


# ---------- what we watch ----------

class Watch:
    def __init__(self, net, reg, wl, doc, stack_):
        self.net, self.reg, self.wl, self.doc, self.stack = net, reg, wl, doc, stack_
        self.uses = {}  # (eco, name) -> [Usage]
        self.versions = {}  # (eco, name) -> set of versions to ask about
        self.plugins = {p["slug"]: p for p in wl.get("plugins") or []}
        self.plugin_repo = {p["addon"]: p["repo"] for p in wl.get("plugins") or [] if p.get("addon")}
        self.resolved = {}  # (eco, name, range) -> version
        self.deps = {}  # (eco, name, version) -> [[dep, range, marker]] or None
        self.capped = self.capped_bundled = False

    def use(self, u):
        self.uses.setdefault((u.eco, u.name), []).append(u)

    def want(self, eco, name, *versions):
        self.versions.setdefault((eco, norm(eco, name)), set()).update(v for v in versions if v)

    # top level: what plugins name, with the ecosystem settled where it can be
    def tops(self):
        both = [p["name"] for p in self.wl.get("packages") or [] if p["ecosystem"] == "both"]
        self.reg.prefetch([(e, n) for n in both for e in ("npm", "pypi")] +
                          [(p["ecosystem"], p["name"]) for p in self.wl.get("packages") or [] if p["ecosystem"] != "both"])
        out = []
        for p in self.wl.get("packages") or []:
            ecos, certain = [p["ecosystem"]], True
            if p["ecosystem"] == "both":
                found = [e for e in ("npm", "pypi") if self.reg.info(e, p["name"]).get("status") not in ("missing", "error", None)]
                ecos, certain = (found, True) if len(found) == 1 else (found or ["npm", "pypi"], False)
            for eco in ecos:
                rng = (f"=={p['pinned']}" if eco == "pypi" else p["pinned"]) if p.get("pinned") else ""
                for pl in p["plugins"]:
                    self.use(decide.Usage("runs", eco, p["name"], plugin=pl, certain=certain, pinned=p.get("pinned")))
                out.append((eco, norm(eco, p["name"]), rng, p["plugins"], certain))
        return out

    def resolve(self, eco, name, rng):
        k = (eco, name, rng)
        if k not in self.resolved:
            s = self.reg.info(eco, name)
            if eco == "npm" and rng in ("", "*", "latest") and s.get("latest"):
                v = s["latest"]
            else:
                v = newest(eco, s, lambda w: satisfies(eco, rng, w) is True)
            self.resolved[k] = v
        return self.resolved[k]

    def walk(self, tops, cap):
        """Resolve every top-level package and its dependencies, level by level, in parallel, up to
        `cap` resolved versions. True when it stopped at the cap."""
        frontier = {(eco, name, rng) for eco, name, rng, _, _ in tops}
        seen = set()
        with ThreadPoolExecutor(16) as pool:
            while frontier and len(seen) < cap:
                self.reg.prefetch([(e, n) for e, n, _ in frontier])
                nodes = set()
                for e, n, r in frontier:
                    v = self.resolve(e, n, r)
                    if v and (e, n, v) not in seen:
                        nodes.add((e, n, v))
                seen |= nodes
                todo = [x for x in nodes if x not in self.deps]
                for x, d in zip(todo, pool.map(lambda t: self.reg.version_deps(*t), todo)):
                    self.deps[x] = d
                frontier = set()
                for e, n, v in nodes:
                    for dn, dr, mk in self.deps.get((e, n, v)) or []:
                        if "extra" in (mk or ""):
                            continue  # only with an extra the plugin doesn't ask for
                        frontier.add((e, norm(e, dn), dr or ""))
        return bool(frontier) and len(seen) >= cap

    def closure(self, eco, name, rng):
        """{dep: [(range, marker)]} reachable from one top-level package, from the walked graph."""
        out, stack_, seen = {}, [(name, rng)], set()
        while stack_:
            n, r = stack_.pop()
            v = self.resolved.get((eco, n, r))
            if not v or (n, v) in seen:
                continue
            seen.add((n, v))
            for dn, dr, mk in self.deps.get((eco, n, v)) or []:
                if "extra" in (mk or ""):
                    continue
                dn = norm(eco, dn)
                out.setdefault(dn, set()).add((dr or "", mk or ""))
                stack_.append((dn, dr or ""))
        return out

    def build(self):
        tops = self.tops()
        bundled = [(b.get("eco", "npm"), norm(b.get("eco", "npm"), b["name"]), b.get("version") or "", b)
                   for b in self.wl.get("bundled") or []]
        # What plugins install first, with its own budget: bundled libraries can't crowd it out.
        self.capped = self.walk(tops, MAX_NODES)
        # A bundled library's own dependencies sit frozen in the file at whatever versions the build
        # had; the scanner lists the libraries it finds in the file, not their trees. Walked at their
        # newest, those dependencies only say what the plugins' next releases could pick up.
        self.capped_bundled = self.walk([(e, n, r, [], True) for e, n, r, _ in bundled], MAX_BUNDLED_NODES)
        for eco, name, rng, plugins, certain in tops:
            self.want(eco, name, self.resolve(eco, name, rng))
            for dep, edges in self.closure(eco, name, rng).items():
                if dep == name:
                    continue
                for pl in plugins:
                    self.use(decide.Usage("dep", eco, dep, plugin=pl, certain=certain, edges=sorted(edges), via=name))
                self.want(eco, dep, *[self.resolved.get((eco, dep, r)) for r, _ in edges])
        for eco, name, rng, b in bundled:
            pls = [(bp, dict(self.plugins.get(bp["slug"]) or {"slug": bp["slug"], "name": bp["slug"], "repo": None},
                             addon=bp.get("addonId"), version=bp.get("pluginVersion")))
                   for bp in b.get("plugins") or []]
            for bp, pl in pls:
                self.use(decide.Usage("bundled", eco, name, plugin=pl, version=b.get("version"),
                                      exact=bp.get("exact", True), released=bp.get("releasedAt"),
                                      plugin_version=bp.get("pluginVersion"), source=b.get("versionFrom"),
                                      found_by=bp.get("identifiedBy") or b.get("identifiedBy")))
            self.want(eco, name, b.get("version"))
            for dep, edges in self.closure(eco, name, rng).items():
                if dep == name:
                    continue
                for _, pl in pls:
                    self.use(decide.Usage("upstream", eco, dep, plugin=pl, edges=sorted(edges), via=b["name"]))
                self.want(eco, dep, *[self.resolved.get((eco, dep, r)) for r, _ in edges])
        # a library bundled at a version nobody could tell: every version a MAL- entry names
        loose = {(e, n) for e, n, _, b in bundled if not b.get("version")}
        for (e, n), vs in (OSV(self.net).mal_versions(loose) if loose else {}).items():
            self.want(e, n, *vs)
        for name, version, where in (self.stack or {}).get("packages") or []:
            self.use(decide.Usage("own", "npm", name, plugin={"where": where}, version=version))
            self.want("npm", name, version)
        for a in self.doc.get("advisories") or []:
            for p in a.get("packages") or []:
                self.want(p["ecosystem"], p["name"], *[v for v in p["versions"] if v != "*"])
                self.uses.setdefault((p["ecosystem"], norm(p["ecosystem"], p["name"])), [])
        # every watched package: its newest, its latest tag, what came out lately, what went lately
        keys = sorted(set(self.uses) | set(self.versions))
        self.reg.prefetch(keys)
        now = self.reg.now
        for eco, name in keys:
            s = self.reg.info(eco, name)
            recent_gone = [v for v, x in (s.get("removed") or {}).items()
                           if (parse_ts((x or {}).get("removedAt")) or now) >= now - timedelta(days=RECENT_DAYS)]
            self.want(eco, name, newest(eco, s), s.get("latest") if s.get("status") == "ok" else None,
                      *recent_versions(eco, s, now, RECENT_DAYS, MAX_VERSIONS), *recent_gone)
        return self

    def sources(self):
        """How many packages each source adds, counting each package under the first that has it."""
        sets = {k: set() for k in ("named", "trees", "bundled", "bundled trees", "ours")}
        for k, us in self.uses.items():
            for u in us:
                sets[{"runs": "named", "dep": "trees", "bundled": "bundled", "upstream": "bundled trees",
                      "own": "ours"}[u.kind]].add(k)
        out, seen = {}, set()
        for name, s in sets.items():
            out[name] = len(s - seen)
            seen |= s
        return out

    def pairs(self):
        return sorted({(e, n, v) for (e, n), vs in self.versions.items() for v in vs},
                      key=lambda t: (t[0], t[1], str(t[2])))

    def repos_of(self, eco, name):
        name = norm(eco, name)
        own = self.reg.info(eco, name).get("repo") if (eco, name) in self.uses else None
        rs = [own] + sorted({(u.plugin or {}).get("repo") for u in self.uses.get((eco, name), [])
                           if u.kind not in ("own", "upstream")} - {None})
        return [r.lower() for r in dict.fromkeys(rs) if r]


# ---------- the run ----------

def read_advisories(net):
    st, d = net.github("GET", f"repos/{SITE_REPO}/contents/{ADVISORIES}?ref=main")
    if st != 200 or not isinstance(d, dict):
        raise RuntimeError("advisories")
    return json.loads(base64.b64decode(d["content"]).decode("utf-8")), d["sha"]


def census_running(net):
    for status in ("in_progress", "queued"):
        st, d = net.github("GET", f"repos/{SITE_REPO}/actions/workflows/census.yml/runs?status={status}&per_page=1")
        if st != 200 or not isinstance(d, dict):
            return True  # can't tell: hold, as if it were
        if d.get("total_count"):
            return True
    return False


def repo_checker(net):
    seen = {}

    def check(c):
        k = json.dumps(c, sort_keys=True)
        if k not in seen:  # once a run, however often the rules are applied
            if c["type"] == "repo-file-lacks":
                seen[k] = file_lacks(net, c["repo"], c["ref"], c["path"], c["pattern"])
            elif c["type"] == "image-tags-clean":
                seen[k] = image_tags_clean(c["image"], c["tags"], c["bad"])
            else:
                seen[k] = tag_gone(net, c["repo"], c["tag"])
        return seen[k]
    return check


def gather_reports(net, w, sd, osv, ev_reg, doc, now, since):
    """Reports opened since the last run in any plugin's repository, and for every package with a
    sign or an open alert, the reports in its repositories back to the bad version."""
    plugin_repos = {p["repo"] for p in w.wl.get("plugins") or [] if p.get("repo")}
    new = keyword_issues(net, repos=plugin_repos, since=since.strftime("%Y-%m-%dT%H:%M:%SZ"))
    flagged = {(e, norm(e, n)) for (e, n, v), x in sd.items() if x.get("verdict") == "malware"}
    flagged |= {(e, norm(e, n)) for (e, n, v) in osv}
    flagged |= {k for k, s in ev_reg.items() if s.get("removed") and any(
        (parse_ts((x or {}).get("removedAt")) or now) >= now - timedelta(days=RECENT_DAYS) for x in s["removed"].values())}
    flagged |= {k for k, s in ev_reg.items() if decide.package_level(s)}
    for a in doc.get("advisories") or []:
        flagged |= {(p["ecosystem"], norm(p["ecosystem"], p["name"])) for p in a.get("packages") or []}
        if w.plugin_repo.get(a["addon"]):
            flagged.add(("repo", w.plugin_repo[a["addon"]]))
    repos = []
    for k in sorted(flagged):
        repos += [k[1]] if k[0] == "repo" else w.repos_of(*k)
    repos = list(dict.fromkeys(repos))[:MAX_REPORT_REPOS]
    floor = (now - timedelta(days=RECENT_DAYS)).strftime("%Y-%m-%d")
    reports = {}
    for r in repos:
        reports[r] = keyword_issues(net, repo=r, since=floor)
        time.sleep(2.1)  # the search API allows 30 a minute
    for r in new:
        reports.setdefault(r["repo"], []).append(r)
    return reports, new


def own_actions(net, stack_):
    """Notices for our workflow actions: an OSV entry covering the version we pin, or a tag that
    no longer points at the commit we pin."""
    out = []
    acts = [a for a in (stack_ or {}).get("actions") or [] if a.get("version")]
    if not acts:
        return out
    entries = OSV(net).by_package("GitHub Actions", [a["name"] for a in acts])
    key = lambda v: vkey("npm", v if v.count(".") == 2 else (v + ".0.0")[: len(v) + 4 - 2 * v.count(".")])
    for a in acts:
        for e in entries.get(a["name"]) or []:
            if e.get("withdrawn"):
                continue
            for aff in e.get("affected") or []:
                if (aff.get("package") or {}).get("name", "").lower() != a["name"].lower():
                    continue
                if any(r.get("type") in ("SEMVER", "ECOSYSTEM") and in_ranges(r.get("events") or [], a["version"], key)
                       for r in aff.get("ranges") or []) or a["version"] in (aff.get("versions") or []):
                    out.append({"key": f"own:action:{a['name']}@{a['version']}:{e['id']}", "kind": "own",
                                "name": a["name"], "versions": [a["version"]], "where": a["where"],
                                "evidence": [f"OSV {e['id']}: {e.get('summary') or ''}"]})
        if a.get("sha"):
            st, sha = tag_commit(net, a["name"], "v" + a["version"])
            if st == "ok" and sha != a["ref"]:
                out.append({"key": f"own:action-tag:{a['name']}@{a['version']}:{sha[:12]}", "kind": "own",
                            "name": a["name"], "versions": [a["version"]], "where": a["where"],
                            "evidence": [f"The tag v{a['version']} now points at {sha}, not the pinned {a['ref']}"]})
    return out


def write_doc(net, change, message):
    """Re-reads the file, applies change(doc) -> new doc or None, commits it; retries when someone
    else committed in between. Returns the result of the last change()."""
    for attempt in range(4):
        doc, sha = read_advisories(net)
        res = change(doc)
        if res is None:
            return None
        new, msg = res[0], res[1] or message or "Advisories: update"
        problems = validate(new)
        if problems:
            raise RuntimeError("invalid advisories: " + "; ".join(problems[:5]))
        text = json.dumps(new, indent=2, ensure_ascii=False) + "\n"
        st, d = net.github("PUT", f"repos/{SITE_REPO}/contents/{ADVISORIES}", {
            "message": msg, "content": base64.b64encode(text.encode()).decode(), "sha": sha, "branch": "main",
            "committer": COMMITTER, "author": COMMITTER})
        if st in (200, 201):
            net.github("POST", f"repos/{SITE_REPO}/actions/workflows/advisories.yml/dispatches", {"ref": "main"})
            return res
        if st in (409, 422):
            time.sleep(2 + 3 * attempt)
            continue
        raise RuntimeError(f"commit {st}")
    raise RuntimeError("advisories kept changing")


def prune_caches(net, keep=3):
    """Each run saves a new cache; the older ones would crowd out the other workflows' caches."""
    st, d = net.github("GET", f"repos/{SITE_REPO}/actions/caches?key=security-registry-&sort=created_at"
                              "&direction=desc&per_page=100")
    if st != 200 or not isinstance(d, dict):
        return
    for c in (d.get("actions_caches") or [])[keep:]:
        net.github("DELETE", f"repos/{SITE_REPO}/actions/caches/{c['id']}")


CHECK_FIELDS = {"registry-version-gone": {"ecosystem", "package", "version"},
                "registry-newer-clean": {"ecosystem", "package", "after"},
                "bad-versions-out": {"ecosystem", "package", "versions"},
                "newest-clean": {"ecosystem", "package"}, "quiet-period": {"hours"},
                "repo-file-lacks": {"repo", "ref", "path", "pattern"}, "repo-tag-gone": {"repo", "tag"},
                "image-tags-clean": {"image", "tags", "bad"}}


def validate(doc):
    """The schema's rules that matter for Atlas and the site (schema/src/advisories.ts); the
    tests check documents this module writes against the schema itself."""
    import re
    out = []
    if doc.get("schemaVersion") != 1 or not isinstance(doc.get("advisories"), list):
        return ["schemaVersion 1 and an advisories list"]
    ids = []
    for where, items in (("advisories", doc["advisories"]), ("past", doc.get("past") or [])):
        for a in items:
            aid = a.get("id", "?")
            ids.append(aid)
            if not re.match(r"^ZPA-\d{4}-\d{3}$", str(aid)):
                out.append(f"{aid}: id")
            for k in ("addon", "name", "title", "text", "url", "publishedAt"):
                if not isinstance(a.get(k), str) or not a[k]:
                    out.append(f"{aid}: {k}")
            if a.get("severity") not in ("critical", "important") or a.get("install", "warned") not in ("warned", "paused"):
                out.append(f"{aid}: severity or install")
            if where == "past" and not a.get("liftedAt"):
                out.append(f"{aid}: liftedAt")
            for s in a.get("steps") or []:
                c = s.get("check")
                if not re.match(r"^[a-z0-9-]+$", str(s.get("id", ""))) or (
                        c is not None and (c.get("type") not in CHECK_FIELDS or not CHECK_FIELDS[c["type"]] <= set(c))):
                    out.append(f"{aid}: step {s.get('id')}")
            for f in a.get("freeze") or []:
                if not re.match(r"^[a-z0-9-]+/[a-z0-9._-]+$", str(f.get("repo", ""))) or not f.get("after"):
                    out.append(f"{aid}: freeze")
    ids += doc.get("retired") or []
    if len(set(ids)) != len(ids):
        out.append("duplicate ids")
    return out


# ---------- private notices ----------

class Private:
    """Issues in the outreach repository, one per key (kept in the issue as a marker)."""

    def __init__(self, net, token):
        self.net, self.token, self.known, self.labels = net, token, None, set()

    @property
    def live(self):
        return bool(self.token)

    def _index(self):
        if self.known is None:
            self.known = {}
            for label in LABELS:
                for page in (1, 2, 3):
                    st, d = self.net.github("GET", f"repos/{OUTREACH}/issues?labels={label}&state=all&per_page=100&page={page}",
                                            token=self.token)
                    if st != 200 or not isinstance(d, list):
                        raise RuntimeError("issues")
                    for it in d:
                        import re
                        m = re.search(r"<!-- security-key: (.+?) -->", it.get("body") or "")
                        if m:
                            self.known.setdefault(m.group(1), it)
                    if len(d) < 100:
                        break
        return self.known

    def _label(self, label):
        if label not in self.labels:
            color, desc = LABELS[label]
            self.net.github("POST", f"repos/{OUTREACH}/labels", {"name": label, "color": color, "description": desc},
                            token=self.token)
            self.labels.add(label)

    def send(self, key, label, title, body, comment=None, close=False, every=None, now=None):
        """Opens the key's issue once; after that adds `comment` if given. With `every`, the comment
        waits until the issue has been quiet that long, and a closed issue gets none."""
        if not self.live:
            log(f"[shadow] {label} {key}: {title}\n{body if key not in (self.known or {}) else comment or ''}\n")
            return
        it = self._index().get(key)
        if it is not None and comment and every:
            last = parse_ts(it.get("updated_at"))
            if it.get("state") == "closed" or (last and (now or utcnow()) - last < every):
                comment = None
        if it is None:
            self._label(label)
            st, d = self.net.github("POST", f"repos/{OUTREACH}/issues", {
                "title": title[:250], "labels": [label],
                "body": f"{AGENT}\n<!-- security-key: {key} -->\n{body}"}, token=self.token)
            if st != 201:
                raise RuntimeError("issue")
            self.known[key] = d
            it = d
            if not close:
                return
        elif comment:
            self.net.github("POST", f"repos/{OUTREACH}/issues/{it['number']}/comments",
                            {"body": f"{AGENT}\n{comment}"}, token=self.token)
            it["updated_at"] = iso(now or utcnow())
        if close and it.get("state") != "closed":
            self.net.github("PATCH", f"repos/{OUTREACH}/issues/{it['number']}", {"state": "closed"}, token=self.token)


def plugin_line(p):
    if not p:
        return "- ?"
    if "where" in p:
        return f"- {', '.join(p['where']) if isinstance(p['where'], list) else p['where']}"
    return f"- {p.get('name')} {p.get('version') or ''} ([card]({SITE}/p/{p.get('slug')}), `{p.get('addon')}`, github.com/{p.get('repo')})"


def send_notices(priv, notices):
    for n in notices:
        k = n["kind"]
        ev = "\n".join(f"- {x}" for x in n.get("evidence") or [])
        if k in ("published", "updated", "lifted", "withdrawn"):
            a = n["advisory"]
            head = f"{a['id']} ({a['name']}): {a['title']}"
            if k == "published":
                body = (f"**Published automatically: {head}.**\n\nEvidence (internal):\n{ev}\n\nIt shows on the plugin's page "
                        f"within minutes and in Zotero Atlas within the hour. Reply **no** to take it down (it won't come back "
                        f"for the same versions); nothing else is needed.\n\n```json\n{json.dumps(a, indent=2, ensure_ascii=False)}\n```\n")
                priv.send(n["key"], "security-published", f"Security: published {head}", body)
            elif k == "updated":
                priv.send(n["key"], "security-published", f"Security: {head}", f"**{a['id']} widened: {n['what']}.**\n\n{ev}",
                          comment=f"Added {n['what']} to {a['id']}.\n\n{ev}")
            else:
                st = "\n".join(f"- {'✓' if d else '…'} {sid}: {why}" for sid, d, why in n.get("status") or [])
                what = ("Lifted: every step is done. It moves to the past alerts (a grey line on the page for 90 days)."
                        if k == "lifted" else "Withdrawn: every source took it back. It's gone from the file, with no past line.")
                priv.send(n["key"], "security-notice", f"Security: {k} {head}", f"**{what}**\n\n{st}",
                          comment=f"{what}\n\n{st}", close=True)
        elif k == "sign":
            head = (f"**{n['name']} ({decide.REGISTRY[n['eco']]}) {', '.join(n['versions'])}: "
                    + ("public sources list them as malicious, but we can't tell whether these plugins carry or "
                       "install them.** Nothing is published by itself."
                       if n.get("public") else "a sign without public evidence yet.** Nothing is published until OSV, "
                       "the registry or a public report backs it."))
            up, pl_, pend = n.get("upstream") or {}, n["plugins"], n.get("pending") or []
            body = (head
                    + ("\n\nPlugins:\n" + "\n".join(plugin_line(p) for p in pl_[:40])
                       + (f"\n- and {len(pl_) - 40} more" if len(pl_) > 40 else "") if pl_ else "")
                    + (f"\n\nVersion check pending for {', '.join(pend[:40])}{f' and {len(pend) - 40} more' if len(pend) > 40 else ''}: "
                       f"the scanner couldn't tell which {n['name']} version the file carries. When it can, the watch "
                       "checks that exact version." if pend else "")
                    + (f"\n\nIn {n['weak']} more plugin{'s' if n['weak'] != 1 else ''}, only a hash match names {n['name']}, "
                       "with no version: often a false match, so no drafts for those." if n.get("weak") else "")
                    + ("\n\nAlso a dependency of libraries bundled in plugins: "
                       + "; ".join(f"{lib} (in {c} plugin{'s' if c != 1 else ''})" for lib, c in up.items())
                       + ". Never an alert: the files out now hold the versions their lockfiles picked; the plugins' "
                       "next releases could pick this one up." if up else "")
                    + f"\n\nEvidence (internal):\n{ev}\n\n")
            drafts = json.dumps(n.get("drafts") or [], indent=2, ensure_ascii=False)
            if n.get("drafts") and len(body) + len(drafts) < 60000:  # GitHub's limit is 65,536
                body += "Reply **yes** to publish the drafts below now, **no** to drop them.\n\n```json\n" + drafts + "\n```\n"
                label = "security-alert"
            else:
                body += (f"{len(n['drafts'])} drafts are too long for one issue: write any alert by hand."
                         if n.get("drafts") else "")
                label = "security-notice"
            priv.send(n["key"], label, f"Security: {n['name']} {', '.join(n['versions'])} flagged (private)", body)
        elif k == "breaker":
            body = (f"**{len(n['drafts'])} alerts at once: more than the watch publishes by itself, so nothing went out.**\n\n"
                    + "\n".join(f"- {x}" for x in n["widen"]) + "\n\nReply **yes** to publish the drafts below, **no** to drop "
                    "them.\n\n```json\n" + json.dumps(n["drafts"], indent=2, ensure_ascii=False) + "\n```\n")
            priv.send(n["key"], "security-alert", "Security: too many alerts at once, held", body)
        elif k == "stuck":
            a = n["advisory"]
            st = "\n".join(f"- {'✓' if d else '…'} {sid}: {why}" for sid, d, why in n.get("status") or [])
            priv.send(n["key"], "security-notice", f"Security: {a['id']} can't lift by itself",
                      f"**{n['why']}.** Every other step is done. Lift it by hand if the new version is fine.\n\n{st}")
        elif k == "waiting":
            a = n["advisory"]
            st = "\n".join(f"- {'✓' if d else '…'} {sid}: {why}" for sid, d, why in n.get("status") or [])
            hints = n.get("hints") or []
            why = ("\n\nWhy it may not lift by itself:" + "".join(f"\n- {h}" for h in hints)) if hints else ""
            text = (f"**{a['id']} ({a['name']}) has had no step done since {n['since'][:10]}.** It waits on: "
                    f"{', '.join(n['steps'])}.{why}\n\n{st}")
            priv.send(n["key"], "security-notice", f"Security: {a['id']} has waited over {decide.WAITING_DAYS} days",
                      text, comment=text, every=timedelta(days=7))
        elif k == "own":
            where = n.get("where")
            body = (f"**Our own stack: {n['name']} {', '.join(n['versions'])} is flagged.** No public alert.\n\nWhere:\n"
                    + plugin_line({"where": where.get("where") if isinstance(where, dict) else where}) + f"\n\nEvidence:\n{ev}\n")
            priv.send(n["key"], "security-notice", f"Security: our stack uses a flagged {n['name']}", body)
        elif k == "report":
            r = n["report"]
            priv.send(n["key"], "security-notice", f"Security: a report in {r['repo']}: “{r['title'][:120]}”",
                      f"[{r['repo']}#{r['number']}]({r['url']}) by {r.get('author')}, {r['at']}.\n\nA report alone "
                      "publishes nothing; the watch combines it with a malware verdict or a takedown if one comes.")
        elif k == "capped":
            priv.send(n["key"], "security-notice", f"Security: the watch stopped walking {n['what']}",
                      f"**The dependency walk under {n['what']} stopped at {n['cap']} versions**, so some packages "
                      f"deeper in those trees went unchecked. Raise the cap in scripts/security/watch.py.")


# ---------- main ----------

def main(argv):
    args, rest = {}, list(argv[1:])
    while rest:
        f = rest.pop(0)
        if f in ("--watchlist", "--advisories", "--cache", "--json") and rest:
            args[f[2:]] = rest.pop(0)
        else:
            print(__doc__)
            return 2
    t0 = time.time()
    now = utcnow()
    net = Net(os.environ.get("GITHUB_TOKEN") or None)
    priv = Private(net, None if args.get("advisories") else os.environ.get("OUTREACH_TOKEN") or None)
    cache_path = args.get("cache") or CACHE
    try:
        cache = read_json(cache_path)
    except (OSError, ValueError):
        cache = {}
    # A registry answers 304 to an ETag it has seen: what we derive from its answer is cached with
    # it, so a change to how that's read needs a fresh start.
    packages_cache = (cache.get("packages") or {}) if cache.get("v") == CACHE_VERSION else {}

    if args.get("watchlist"):
        wl = read_json(args["watchlist"])
    else:
        st, wl, _ = net.request("GET", f"{RAW}/data/generated/watchlist.json")
        if st != 200 or not isinstance(wl, dict):
            raise RuntimeError("watchlist")
    doc = read_json(args["advisories"]) if args.get("advisories") else read_advisories(net)[0]
    phases, t1 = {}, [time.time()]

    def lap(name):
        phases[name] = round(time.time() - t1[0], 1)
        t1[0] = time.time()

    stack_err = None
    try:
        stack_ = stack(net)
    except Exception as e:  # noqa: BLE001 - the plugin checks still run; the failure is a notice
        stack_, stack_err = None, f"{type(e).__name__}"
    lap("stack")
    reg = Registry(net, packages_cache, now)
    w = Watch(net, reg, wl, doc, stack_).build()
    pairs = w.pairs()
    lap("registries")
    osv = OSV(net).malicious(pairs)
    lap("osv")
    sd = SafeDep(net).many(pairs)
    lap("safedep")
    reg_now = {(e, n): reg.info(e, n) for e, n in set(w.uses) | set(w.versions)}
    since = parse_ts(cache.get("lastRunAt"))
    since = (since - timedelta(minutes=15)) if since else now - timedelta(hours=3)
    reports, new_reports = gather_reports(net, w, sd, osv, reg_now, doc, now, since)
    lap("reports")
    ev = decide.Evidence(reg=reg_now, osv=osv, sd=sd, reports=reports, queried=pairs, new_reports=new_reports)
    extra = own_actions(net, stack_) if stack_ else []
    if stack_err:
        extra.append({"key": f"own:stack-error:{now.strftime('%Y-%m-%d')}", "kind": "own", "name": "our stack",
                      "versions": ["?"], "where": "the three repositories", "evidence": [f"couldn't read it: {stack_err}"]})
    for what, cap, hit in (("what plugins install", MAX_NODES, w.capped),
                            ("libraries bundled in plugins", MAX_BUNDLED_NODES, w.capped_bundled)):
        if hit:
            extra.append({"key": f"capped:{what}:{now.strftime('%Y-%m')}", "kind": "capped", "what": what, "cap": cap})
    lap("actions")
    check = repo_checker(net)

    def decision(d, settle):
        d = json.loads(json.dumps(d))
        migrated = decide.migrate_steps(d)
        new, actions, notices, msg = decide.run(d, ev, w.uses, now, check, w.repos_of, w.plugin_repo, settle=settle)
        if migrated and not msg:
            msg = "Advisories: steps on the automatic rules"
        return new, actions, notices, msg, migrated

    full = decision(doc, True)
    census = census_running(net) if not args.get("advisories") else False
    first = decision(doc, False) if census else full
    lap("decide")
    report = {"packages": len(w.versions), "versions": len(pairs), "nodes": len(w.deps), "capped": [w.capped, w.capped_bundled],
              "uses": sum(len(x) for x in w.uses.values()), "census": census,
              "actions": full[1], "notices": [n["key"] for n in full[2] + extra],
              "sources": w.sources(), "seconds": None, "phases": phases, "live": priv.live}
    log(f"Watching {len(w.versions)} packages, {len(pairs)} versions; {len(w.deps)} resolved in the trees"
        + (" (capped)" if w.capped else "") + f"; census running: {census}")
    for k, aid, x in full[1]:
        log(f"DECISION {k} {aid}: {x}")

    if priv.live:
        def change(settle):
            def f(d):
                new, actions, notices, msg, migrated = decision(d, settle)
                return (new, msg, notices) if actions or migrated else None
            return f

        committed = []
        if first[1] or first[4]:  # new alerts at once; with no census running, everything
            res = write_doc(net, change(not census), first[3])
            committed += [n for n in (res or (None, None, []))[2] if n["kind"] in COMMIT_KINDS]
        if census and len(full[1]) > len(first[1]):  # ticks, lifts, withdrawals wait for the census
            for _ in range(CENSUS_WAIT_MIN):
                time.sleep(60)
                if not census_running(net):
                    res = write_doc(net, change(True), full[3])
                    committed += [n for n in (res or (None, None, []))[2] if n["kind"] in COMMIT_KINDS]
                    break
        send_notices(priv, committed + [n for n in full[2] if n["kind"] not in COMMIT_KINDS] + extra)
    else:
        send_notices(priv, full[2] + extra)
        say("Shadow run: nothing written.")
    lap("writes")

    if PUBLIC_LOG and net.token:
        prune_caches(net)
    cache = {"v": CACHE_VERSION, "lastRunAt": iso(now), "packages": packages_cache}
    os.makedirs(os.path.dirname(cache_path) or ".", exist_ok=True)
    with open(cache_path, "w") as f:
        json.dump(cache, f, separators=(",", ":"))
    report["seconds"] = round(time.time() - t0)
    if args.get("json"):
        with open(args["json"], "w") as f:
            json.dump(report, f, indent=1, default=str)
    say(f"Checked {len(w.versions)} packages ({len(pairs)} versions).")
    say("Sources: " + ", ".join(f"{k} {v}" for k, v in report["sources"].items()) + ".")
    say("Seconds: " + ", ".join(f"{k} {v}" for k, v in phases.items()) + f", total {report['seconds']}.")
    say("Done.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except Exception as e:  # noqa: BLE001
        die_quietly(e)
        sys.exit(1)
