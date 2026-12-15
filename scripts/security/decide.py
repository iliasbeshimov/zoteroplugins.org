"""The rules: what publishes an alert, what it does to each plugin, what lifts or withdraws it.

Everything here is a pure function of what this run saw (Evidence) and the advisories file, so
the rules can be tested without the network.

Publish without anyone's yes only on evidence a reader can check:
  (a) an OSV MAL- entry covering the version, not withdrawn;
  (b) a registry takedown: PyPI quarantined the project or yanked the version for malware, npm put
      its security placeholder up, or the version was removed after a report or a malware verdict
      (removed = an earlier run saw it served; owners may delete their own releases, so removal
      alone isn't enough);
  (c) a high-confidence malware verdict from SafeDep together with a public report (an issue whose
      title says compromised, malware, … opened after the version came out) in the package's or
      a plugin's repository.
SafeDep alone, a report alone, a removal alone, an ecosystem we only guessed, a range we can't
read, a dependency behind an environment marker, a bundled copy whose version we don't know: a
private issue, never an alert. Public text cites OSV, the registry or the report.

A plugin is affected when the way it gets the package resolves to the bad version: the bad
version is inside its release file (install "paused", the catalogue frozen at the release before);
or it installs the package, itself or through dependencies, and at the bad version's upload an
install would have picked it, and either it still would or that was in the last 30 days
("warned"). An old bad version that a newer clean one has replaced publishes nothing.

Lift (to `past`) when every step is done: the bad versions are gone from the registry or OSV names
a fixed version; a version newer than every bad one is checked clean; 72 hours without a new bad
sign; plus any extra steps (a repository cleaned, a release taken down). A step that can't be told
this run (a registry or a check that didn't answer) keeps its state. No step done for 14 days while
it waits on the newest version or the quiet period: a private issue, then a reminder at most
weekly (a clean re-upload under a bad number, or a bad version numbered above the real releases,
never lifts by the rules alone). Withdraw (removed, no past line, its
ID retired) when every bad version has been taken back by a source (OSV withdrew the entry, the
malware check now says clean, the registry serves a version it had taken down) and no bad sign is
left. More than 20 plugins in one run: publish nothing, page the owner.
"""

import copy, hashlib, re
from datetime import timedelta

from common import iso, norm, parse_ts
from ranges import satisfies, vkey
from registry import TAKEN_DOWN, newest, served, upload_time

REGISTRY = {"pypi": "PyPI", "npm": "npm"}
QUIET_HOURS = 72
STUCK_HOURS = 48
WAITING_DAYS = 14  # no step done for this long, waiting on the newest version or the quiet period
RECENT_DAYS = 30
BREAKER = 20
MALWARE_WORDS = re.compile(r"malware|malicious|compromis|backdoor|hijack|hacked", re.I)


def reg_page(eco, name):
    return f"https://pypi.org/project/{name}/" if eco == "pypi" else f"https://www.npmjs.com/package/{name}"


def _dedupe(items, key=lambda x: x.get("url")):
    seen, out = set(), []
    for x in items:
        if key(x) not in seen:
            seen.add(key(x))
            out.append(x)
    return out


# ---------- evidence ----------

class Evidence:
    """What one run saw, keyed by normalised names and lower-case repositories.
    reg: {(eco, name): registry summary}; queried: {(eco, name, v)} asked of OSV and SafeDep;
    osv: {(eco, name, v): [MAL- entry]}; sd: {(eco, name, v): verdict};
    reports: {repo: [issue]}, searched back far enough for every package with a sign or an alert;
    new_reports: issues opened since the last run in a plugin's repository."""

    def __init__(self, reg=None, osv=None, sd=None, reports=None, queried=None, new_reports=None):
        self.reg = {(e, norm(e, n)): s for (e, n), s in (reg or {}).items()}
        self.osv = {(e, norm(e, n), v): x for (e, n, v), x in (osv or {}).items()}
        self.sd = {(e, norm(e, n), v): x for (e, n, v), x in (sd or {}).items()}
        self.queried = {(e, norm(e, n), v) for e, n, v in (queried if queried is not None else
                                                           list(self.sd) + list(self.osv))}
        self.reports = {r.lower(): xs for r, xs in (reports or {}).items()}
        self.new_reports = list(new_reports or [])

    def summary(self, eco, name):
        return self.reg.get((eco, norm(eco, name))) or {}

    def asked(self, eco, name, v):
        return (eco, norm(eco, name), v) in self.queried

    def osv_entries(self, eco, name, v):
        return [e for e in self.osv.get((eco, norm(eco, name), v)) or [] if e.get("known")]

    def active_osv(self, eco, name, v):
        return [e for e in self.osv_entries(eco, name, v) if not e.get("withdrawn")]

    def verdict(self, eco, name, v):
        return self.sd.get((eco, norm(eco, name), v)) or {"verdict": "unknown"}

    def reports_since(self, repos, since):
        out = []
        for repo in dict.fromkeys(r.lower() for r in repos if r):
            for r in self.reports.get(repo) or []:
                t = parse_ts(r.get("at"))
                if t and (since is None or t >= since):
                    out.append(r)
        return _dedupe(out)

    def versions(self, eco, name):
        n = norm(eco, name)
        s = self.summary(eco, name)
        vs = {v for (e, nn, v) in self.queried if e == eco and nn == n} | set(s.get("removed") or {})
        return sorted(vs, key=lambda v: vkey(eco, v))


def report_floor(s, v, now):
    """Reports count for a version only when opened after it came out (an hour's slack)."""
    t = upload_time(s, v)
    return t - timedelta(hours=1) if t else now - timedelta(days=RECENT_DAYS)


def package_level(s):
    """A takedown of the whole package: public text, or None."""
    if s.get("status") == "quarantined":
        return "PyPI has quarantined the project"
    if s.get("status") == "placeholder":
        return "npm replaced it with its security placeholder"
    return None


def assess(ev, eco, name, v, repos, now):
    """(public bases, private signs, sources, evidence lines) for one version. `repos`: where a
    report counts (the package's repository and its plugins'). Evidence lines may quote the
    malware check: they go to private issues only."""
    s = ev.summary(eco, name)
    R = REGISTRY[eco]
    bases, signs, sources, lines = [], [], [], []
    for e in ev.active_osv(eco, name, v):
        bases.append(f"OSV {e['id']}")
        sources.append({"label": f"OSV {e['id']}", "url": e["url"]})
        lines.append(f"OSV {e['id']}: {e.get('summary') or ''}".strip())
    x = (s.get("versions") or {}).get(v) or {}
    if x.get("yanked") and x.get("reason") and MALWARE_WORDS.search(x["reason"]):
        bases.append(f"{R} yanked it: {x['reason']}")
        sources.append({"label": f"{name} on {R}", "url": reg_page(eco, name)})
        lines.append(f"{R} yanked {v}: {x['reason']}")
    vd = ev.verdict(eco, name, v)
    malware = vd.get("verdict") == "malware"
    if malware:
        lines.append(f"SafeDep: malware, {vd.get('confidence') or '?'} confidence, analysed {vd.get('at') or '?'}. "
                     f"{vd.get('summary') or ''}".strip())
    reports = ev.reports_since(repos, report_floor(s, v, now))
    removed = v in (s.get("removed") or {})
    if removed:
        lines.append(f"{R} no longer serves {v} (first missed {(s['removed'][v] or {}).get('removedAt')})")
    if removed and (reports or malware):
        bases.append(f"{R} removed it after it was flagged")
        sources.append({"label": f"{name} on {R}", "url": reg_page(eco, name)})
    if malware and vd.get("confidence") == "high" and reports:
        bases.append("a malware analysis and a public report")
    if bases or malware or removed:
        lines += [f"Report: [{r['repo']}#{r['number']}]({r['url']}) “{r['title']}”, {r['at']}" for r in reports]
    if bases:
        sources += [{"label": f"Report in {r['repo']}", "url": r["url"]} for r in reports]
    else:
        if malware:
            signs.append("malware verdict only" + (" (with a report)" if reports else ""))
        if removed:
            signs.append(f"{R} removed it, no report or malware verdict")
    return bases, signs, _dedupe(sources), lines


# ---------- who uses what ----------

def _newest_in(eco, s, rng):
    return newest(eco, s, lambda w: satisfies(eco, rng, w) is True)


def resolves(eco, s, rng, v, now):
    """Would an install asking for `rng` have got `v`? True, False, or None when we can't tell.
    At `v`'s upload no newer version in the range existed, and either it's still the one picked
    or it came out in the last 30 days (people may have installed it before it was replaced)."""
    ok = satisfies(eco, rng, v)
    if ok is None:
        return None
    if not ok:
        return False
    at = upload_time(s, v)
    known = {**(s.get("removed") or {}), **(s.get("versions") or {})}
    if at:
        for w in known:
            if w != v and satisfies(eco, rng, w) is True and vkey(eco, w) > vkey(eco, v):
                tw = upload_time(s, w)
                if tw and tw <= at:
                    return False  # a newer version in range was already out: never picked
    if _newest_in(eco, s, rng) == v:
        return True
    if at is None:
        return None
    return now - at <= timedelta(days=RECENT_DAYS)


class Usage:
    """One way a plugin gets a package.
    kind: 'runs' (it installs or runs it), 'dep' (through the dependencies of `via`), 'bundled'
    (inside its release file), 'upstream' (a dependency of `via`, a library bundled in the plugin: what
    its next release could pick up, never its file as it is; private only), 'own' (our own stack: never
    public; `plugin` says where).
    certain: False when the ecosystem was a guess. For 'dep' and 'upstream', `edges` holds the ranges
    and markers into the package; for 'bundled', `version` (None: unknown), `exact` and the release's time."""

    def __init__(self, kind, eco, name, plugin=None, certain=True, pinned=None, edges=(), version=None,
                 exact=True, released=None, plugin_version=None, via=None, source=None, found_by=None):
        self.kind, self.eco, self.name, self.plugin, self.certain = kind, eco, norm(eco, name), plugin, certain
        self.pinned, self.edges, self.version, self.exact = pinned, list(edges), version, exact
        self.released, self.plugin_version, self.via = released, plugin_version, via
        self.source = source  # 'bundled': where the scanner read the version (a lockfile: built with it)
        self.found_by = found_by  # 'bundled': how the scanner found the library ('hash' alone is often wrong)

    def effect(self, bad, s, now, first_bad=None):
        """'paused' | 'warned' | 'private' | None for this plugin, given the bad versions ('*' = the
        whole package was taken down)."""
        allv = "*" in bad
        if self.kind == "own":
            return None
        if self.kind == "upstream":
            if allv:
                return "private"
            hit = any(resolves(self.eco, s, rng, v, now) is not False for rng, _ in self.edges for v in bad)
            return "private" if hit else None
        if self.kind == "bundled":
            if self.version is None:
                rel = parse_ts(self.released)
                if not allv and first_bad and rel and rel < first_bad:
                    return None  # this release came out before the bad version existed
                return "private"
            if allv:
                return "private"
            if self.version in bad:
                # paused only on the file's own evidence: a lockfile says what the build had installed,
                # not that it ended up in the file (an install-time worm may never reach it)
                return "paused" if self.exact and self.source != "lockfile" else "private"
            return None
        if allv:
            return "warned" if self.kind == "runs" and self.certain else "private"
        if self.kind == "runs":
            if self.pinned:
                hit = self.pinned in bad
            elif self.eco == "npm":  # npx and npm install take the `latest` tag
                hit = any(s.get("latest") == v or resolves("npm", s, "", v, now) for v in bad)
            else:
                rs = [resolves(self.eco, s, "", v, now) for v in bad]
                hit = True if any(r is True for r in rs) else None if any(r is None for r in rs) else False
            if hit is None:
                return "private"
            return ("warned" if self.certain else "private") if hit else None
        out = None
        for rng, marker in self.edges:
            for v in bad:
                r = resolves(self.eco, s, rng, v, now)
                if r is None or (r and (marker or not self.certain)):
                    out = "private"
                elif r:
                    return "warned"
        return out


# ---------- drafting ----------

def next_id(doc, now, taken=()):
    year = now.year
    used = {a["id"] for a in (doc.get("advisories") or []) + (doc.get("past") or [])}
    used |= set(doc.get("retired") or []) | set(taken)
    n = 1 + max([int(i.split("-")[2]) for i in used if i.startswith(f"ZPA-{year}-")] or [0])
    return f"ZPA-{year}-{n:03d}"


def _or(xs):
    return xs[0] if len(xs) == 1 else f"{', '.join(xs[:-1])} or {xs[-1]}"


def newest_clean_text(eco, name):
    return f"A {name} newer than every bad version is out on {REGISTRY[eco]} and checked clean"


def auto_steps(packages, start=1):
    steps = []
    for i, p in enumerate(packages, start):
        R = REGISTRY[p["ecosystem"]]
        if p["versions"] == ["*"]:
            pulled = f"{R} has taken {p['name']} down"
        else:
            pulled = f"{R} has pulled {p['name']} {', '.join(p['versions'])}, or a fixed version is named"
        steps.append({"id": f"pulled-{i}", "text": pulled,
                      "check": {"type": "bad-versions-out", "ecosystem": p["ecosystem"], "package": p["name"],
                                "versions": list(p["versions"])}, "doneAt": None})
        steps.append({"id": f"newest-clean-{i}", "text": newest_clean_text(p["ecosystem"], p["name"]),
                      "check": {"type": "newest-clean", "ecosystem": p["ecosystem"], "package": p["name"]},
                      "doneAt": None})
    steps.append({"id": "quiet", "text": f"{QUIET_HOURS} hours pass with no new sign of trouble",
                  "check": {"type": "quiet-period", "hours": QUIET_HOURS}, "doneAt": None})
    return steps


def _day(t):
    return f"{t.day} {t.strftime('%B')}"


def _someone(first_bad, now):
    """"On 11 May someone" (with the year when it isn't this one), or "Someone" when nobody knows when."""
    if not first_bad:
        return "Someone"
    return f"On {_day(first_bad)}{'' if first_bad.year == now.year else f' {first_bad.year}'} someone"


def draft(doc, now, plugin, eco, name, bad, effect, sources, first_bad, taken, usage=None):
    R = REGISTRY[eco]
    allv = bad == ["*"]
    vs = ", ".join(bad)
    via = f" through {usage.via}" if usage is not None and usage.kind == "dep" and usage.via else ""
    if effect == "paused":
        title = f"includes a hacked copy of {name}"
        text = (f"This plugin's release file includes {name} {vs}, a version someone published with malware in it "
                f"using its developer's account. We don't offer this plugin for install until a clean release is "
                f"out. If you have it, remove it from Zotero (Tools → Plugins) and restart Zotero.")
    elif allv:
        title = f"installs {name}, which {R} took down for malware"
        text = (f"{R} has taken {name} down after a malware report. This plugin installs or runs {name}{via}. "
                f"Don't use the part of it that does until {name} is back and checked clean; if you installed "
                f"{name} recently, remove it.")
    elif usage is not None and usage.kind == "bundled":
        title = f"may include a hacked copy of {name}"
        has = (f"This plugin's release was built with {name} {usage.version} installed, so it may be inside its file."
               if usage.source == "lockfile" and usage.version else
               f"This plugin's release file bundles {name}, and we can't tell which version.")
        text = (f"{_someone(first_bad, now)} used the developer's account to publish {name} {vs} on {R} with "
                f"malware in it. {has} If you installed or updated the plugin since then, remove it from Zotero "
                f"(Tools → Plugins) until its developer confirms the release is clean.")
    else:
        title = f"can install a hacked version of {name}"
        text = (f"{_someone(first_bad, now)} used the developer's account to publish {name} {vs} on {R} with "
                f"malware in it. This plugin installs or runs {name}{via}. Don't use the part of it that does until "
                f"a clean {name} is out; if you installed or updated {name} since then, remove it.")
    pkgs = [{"ecosystem": eco, "name": name, "versions": list(bad)}]
    freeze, affects = [], {"min": None, "max": None}
    if effect == "paused" and usage is not None:
        rel = parse_ts(usage.released)
        if rel and plugin.get("repo"):
            freeze = [{"repo": plugin["repo"], "after": iso(rel - timedelta(seconds=1))}]
        affects = {"min": usage.plugin_version, "max": None}
    return {
        "id": next_id(doc, now, taken), "addon": plugin["addon"], "slug": plugin.get("slug"), "name": plugin["name"],
        "affects": affects, "severity": "critical", "title": title, "text": text, "fixedIn": None,
        "url": f"https://zoteroplugins.org/p/{plugin['slug']}" if plugin.get("slug") else reg_page(eco, name),
        "publishedAt": iso(now), "install": "paused" if effect == "paused" else "warned", "packages": pkgs,
        "freeze": freeze, "steps": auto_steps(pkgs),
        "sources": _dedupe(sources + [{"label": f"{name} on {R}", "url": reg_page(eco, name)}]),
    }


# ---------- steps, lifts, withdrawals ----------

def _alert_versions(adv, eco, name):
    return {v for p in adv.get("packages") or [] if p["ecosystem"] == eco and norm(eco, p["name"]) == norm(eco, name)
            for v in p["versions"]}


def quiet_since(ev, adv, repos, now):
    """The last bad sign: a bad version's upload, an OSV entry on one, a report opened after the
    alert; never earlier than the alert itself."""
    pub = parse_ts(adv.get("publishedAt")) or now
    times = [pub]
    for p in adv.get("packages") or []:
        s = ev.summary(p["ecosystem"], p["name"])
        for v in p["versions"]:
            if v == "*":
                continue
            times.append(upload_time(s, v))
            times += [parse_ts(e.get("published")) for e in ev.active_osv(p["ecosystem"], p["name"], v)]
    times += [parse_ts(r["at"]) for r in ev.reports_since(repos, pub)]
    return max(t for t in times if t)


def step_done(check, ev, adv, now, repo_check, repos=()):
    """(True | False | None, why). None: couldn't tell this run (a registry or a check that didn't
    answer, a version not asked about): the step keeps its state."""
    t = check["type"]
    eco, name = check.get("ecosystem"), check.get("package")
    if t in ("bad-versions-out", "registry-version-gone"):
        s = ev.summary(eco, name)
        if not s or s.get("status") in (None, "error"):
            return None, f"{REGISTRY[eco]} didn't answer"
        versions = sorted(set(check.get("versions") or [check.get("version")]) | _alert_versions(adv, eco, name))
        if "*" in versions:
            restored = parse_ts(s.get("restoredAt"))
            if s.get("status") in TAKEN_DOWN or (restored and restored >= parse_ts(adv["publishedAt"])):
                return True, f"{REGISTRY[eco]} took {name} down"
            return False, f"{name} is still on {REGISTRY[eco]}"
        left = []
        for v in versions:
            if not served(s, v):
                continue
            fixed = [f for e in ev.active_osv(eco, name, v) for f in e.get("fixed") or []]
            if t == "bad-versions-out" and fixed:
                continue
            left.append(v)
        if not left:
            return True, f"{REGISTRY[eco]} no longer serves {name} {', '.join(versions)}, or OSV names a fixed version"
        return False, f"{name} {', '.join(left)} is still on {REGISTRY[eco]}"
    if t in ("newest-clean", "registry-newer-clean"):
        s = ev.summary(eco, name)
        if not s or s.get("status") in (None, "error"):
            return None, f"{REGISTRY[eco]} didn't answer"
        bad = _alert_versions(adv, eco, name)
        nv = newest(eco, s)
        # Newer than every bad version: an older release left newest after a pull isn't a fix.
        floor = [v for v in bad if v != "*"] + ([check["after"]] if t == "registry-newer-clean" else [])
        top = max(floor, key=lambda v: vkey(eco, v)) if floor else None
        if top and (not nv or vkey(eco, nv) <= vkey(eco, top)):
            return False, f"nothing newer than {top} yet"
        if not nv:
            return False, f"{REGISTRY[eco]} serves no version of {name}"
        if nv in bad:
            return False, f"the newest, {nv}, is a bad version"
        if not ev.asked(eco, name, nv):
            return None, f"{name} {nv} wasn't checked this run"
        vd = ev.verdict(eco, name, nv).get("verdict")
        if ev.active_osv(eco, name, nv) or vd == "malware":
            return False, f"{name} {nv} is flagged"
        if vd == "clean":
            return True, f"{name} {nv} checked clean"
        if vd == "error":
            return None, f"the malware check didn't answer for {name} {nv}"
        return False, f"{name} {nv} not checked yet"
    if t == "quiet-period":
        last = quiet_since(ev, adv, repos, now)
        if now - last >= timedelta(hours=check["hours"]):
            return True, f"no new sign since {iso(last)}"
        return False, f"last sign {iso(last)}"
    if t in ("repo-file-lacks", "repo-tag-gone", "image-tags-clean"):
        return repo_check(check)
    return None, f"unknown check {t}"


def withdrawable(ev, adv):
    """Every bad version taken back by a source and no bad sign left."""
    pk = adv.get("packages") or []
    if not pk:
        return False
    for p in pk:
        eco, name = p["ecosystem"], p["name"]
        s = ev.summary(eco, name)
        if s.get("status") != "ok" or "*" in p["versions"]:
            return False
        for v in p["versions"]:
            if not ev.asked(eco, name, v):
                return False
            vd = ev.verdict(eco, name, v).get("verdict")
            if ev.active_osv(eco, name, v) or vd in ("malware", "error") or v in (s.get("removed") or {}):
                return False
            x = (s.get("versions") or {}).get(v) or {}
            if x.get("yanked") and MALWARE_WORDS.search(x.get("reason") or ""):
                return False
            retracted = any(e.get("withdrawn") for e in ev.osv_entries(eco, name, v)) or vd == "clean" \
                or v in (s.get("restored") or {})
            if not retracted:
                return False
    return True


def _stuck(a, ev, now, status):
    """Waiting on nothing but the newest version's check, for over 48 hours."""
    waiting = [sid for sid, d, _ in status if d is not True]
    checks = {st["id"]: (st.get("check") or {}).get("type") for st in a.get("steps") or []}
    if not waiting or not all(checks.get(sid) in ("newest-clean", "registry-newer-clean") for sid in waiting):
        return None
    for p in a.get("packages") or []:
        s = ev.summary(p["ecosystem"], p["name"])
        nv = newest(p["ecosystem"], s)
        at = upload_time(s, nv) if nv else None
        if nv and at and now - at > timedelta(hours=STUCK_HOURS) and \
                ev.verdict(p["ecosystem"], p["name"], nv).get("verdict") == "unknown":
            return f"{p['name']}@{nv}", f"{p['name']} {nv} has waited over {STUCK_HOURS} hours for a malware check"
        pub = parse_ts(a.get("publishedAt"))
        if not nv and pub and now - pub > timedelta(hours=STUCK_HOURS):
            return f"{p['name']}@none", f"{REGISTRY[p['ecosystem']]} serves no version of {p['name']}, so none can be checked clean"
    return None


def _waiting(a, ev, now, status):
    """An alert with no step done for over WAITING_DAYS that still waits on the newest version or the
    quiet period: (since, the steps it waits on, hints), else None. Two ways the rules alone never
    lift one: a clean re-upload under a bad version's number (it is the newest and it's on the
    alert), and a bad version numbered above the real releases (nothing newer comes for a long time)."""
    kinds = {st["id"]: (st.get("check") or {}).get("type") for st in a.get("steps") or []}
    waiting = [sid for sid, d, _ in status if d is not True]
    if not any(kinds.get(sid) in ("newest-clean", "registry-newer-clean", "quiet-period") for sid in waiting):
        return None
    times = [parse_ts(a.get("publishedAt"))] + [parse_ts(st.get("doneAt")) for st in a.get("steps") or []]
    since = max((t for t in times if t), default=None)
    if not since or now - since <= timedelta(days=WAITING_DAYS):
        return None
    hints = []
    for p in a.get("packages") or []:
        eco, name = p["ecosystem"], p["name"]
        bad = [v for v in p["versions"] if v != "*"]
        nv = newest(eco, ev.summary(eco, name) or {})
        if not bad or not nv:
            continue
        top = max(bad, key=lambda v: vkey(eco, v))
        if nv in bad:
            hints.append(f"{name} {nv}, the newest on {REGISTRY[eco]}, has a bad version's number: if it's a clean "
                         f"re-upload, the rules can't tell it from the bad one. Check it, then lift by hand or take "
                         f"{nv} off the alert.")
        elif vkey(eco, nv) < vkey(eco, top):
            hints.append(f"{name} {top}, a bad version, is numbered above the newest real release ({nv}), so a "
                         f"release past it may not come for a long time. If {nv} is checked clean, lift by hand.")
    return since, waiting, hints


# ---------- the run ----------

def _matches(a, addon, eco, name):
    return a["addon"] == addon and any(p["ecosystem"] == eco and norm(eco, p["name"]) == norm(eco, name)
                                       for p in a.get("packages") or [])


def _dismissed(doc, addon, eco, name, versions):
    return any(d["addon"] == addon and d["ecosystem"] == eco and norm(eco, d["package"]) == norm(eco, name)
               and set(versions) <= set(d["versions"]) for d in doc.get("dismissed") or [])


def _clean(a):
    return {k: v for k, v in a.items() if not k.startswith("_")}


def run(doc, ev, uses, now, repo_check, repos_of=lambda eco, name: [], plugin_repo=None, settle=True,
        breaker=BREAKER):
    """-> (new doc, actions, notices, commit message or None).
    uses: {(eco, name): [Usage]}; repos_of(eco, name): the package's repository and its plugins';
    plugin_repo: {addon: repo}. settle=False leaves steps, lifts and withdrawals for a later run
    (the census is running) and only publishes."""
    doc = copy.deepcopy(doc)
    doc.setdefault("past", [])
    plugin_repo = plugin_repo or {}
    notices, actions = [], []
    open_ = doc["advisories"]
    drafts, widen = [], []  # widen: (alert, eco, name, new versions, evidence)

    # 1. signs on watched packages
    for (eco, name0), us in sorted(uses.items()):
        name = norm(eco, name0)
        s = ev.summary(eco, name)
        repos = repos_of(eco, name)
        pub, priv, sources, lines = [], [], [], []
        for v in ev.versions(eco, name):
            b, sg, so, ln = assess(ev, eco, name, v, repos, now)
            if b:
                pub.append(v)
                sources += so
            elif sg:
                priv.append(v)
            if b or sg:
                lines += [f"{v}: {x}" for x in ln]
        alerted = {v for a in open_ for v in _alert_versions(a, eco, name)}
        priv = [v for v in priv if v not in alerted]  # already behind an alert
        pl = package_level(s)
        if pl:
            lines.append(pl)
        if not pub and not priv and not pl:
            continue
        # when the first bad version came out: its upload, else when OSV published the entry
        times = [upload_time(s, v) or min((t for t in (parse_ts(e.get("published")) for e in ev.osv_entries(eco, name, v))
                                           if t), default=None) for v in pub + priv]
        first_bad = min((t for t in times if t), default=None)
        for u in us:
            if u.kind != "own":
                continue
            hit = [v for v in pub + priv if v == u.version] or (["*"] if pl else [])
            if hit:
                notices.append({"key": f"own:{eco}:{name}@{','.join(hit)}", "kind": "own", "eco": eco, "name": name,
                                "versions": hit, "where": u.plugin, "evidence": lines})
        by_addon, private_plugins, private_drafts, upstream, pending, weak = {}, [], [], {}, set(), set()
        for u in us:
            if u.kind == "own":
                continue
            addon = (u.plugin or {}).get("addon")
            star = False
            e1 = u.effect(pub, s, now, first_bad) if pub else None
            if e1 is None and pl and not any(_matches(a, addon, eco, name) for a in open_):
                e1, star = u.effect(["*"], s, now), True
            e2 = u.effect(priv, s, now, first_bad) if priv else None
            if e1 and not e2 and any(_matches(a, addon, eco, name) and set(pub) <= _alert_versions(a, eco, name)
                                     for a in open_):
                continue  # an open alert already covers this plugin for these versions
            if e1 in ("paused", "warned") and addon:
                x = by_addon.setdefault(addon, {"plugin": u.plugin, "effect": e1, "usage": u,
                                                "versions": ["*"] if star else pub})
                if e1 == "paused" and x["effect"] != "paused":
                    x.update(effect="paused", usage=u)
            elif e1 or e2:
                if u.kind == "upstream":  # a signal about next releases: nothing to publish, a count
                    upstream.setdefault(u.via, set()).add((u.plugin or {}).get("slug"))
                    continue
                if u.kind == "bundled" and u.version is None and u.found_by == "hash":
                    weak.add((u.plugin or {}).get("slug"))  # a hash match alone: a count, no drafts
                    continue
                private_plugins.append(u.plugin)
                if u.kind == "bundled" and (u.version is None or (not u.exact and u.source != "lockfile")):
                    pending.add((u.plugin or {}).get("slug"))
                eff = e2 if e2 in ("paused", "warned") else e1 if e1 in ("paused", "warned") else "warned"
                if addon:
                    private_drafts.append((u, eff))
        if private_plugins or upstream or weak:
            vs = priv or pub or ["*"]
            dr = [draft(doc, now, u.plugin, eco, name, vs, eff, [], first_bad, [], u) for u, eff in private_drafts]
            notices.append({"key": f"sign:{eco}:{name}:{','.join(vs)}", "kind": "sign", "eco": eco, "name": name,
                            "versions": vs, "plugins": _dedupe(private_plugins, key=lambda p: p.get("slug")),
                            "evidence": lines, "drafts": _dedupe(dr, key=lambda d: d["addon"]),
                            "upstream": {lib: len(sl) for lib, sl in sorted(upstream.items())},
                            "pending": sorted(pending - {None}), "weak": len(weak), "public": bool(pub)})
        for addon, x in sorted(by_addon.items()):
            vs = x["versions"]
            if _dismissed(doc, addon, eco, name, vs):
                continue
            existing = next((a for a in open_ if _matches(a, addon, eco, name)), None)
            if existing:
                have = _alert_versions(existing, eco, name)
                new = [v for v in vs if v != "*" and v not in have and "*" not in have]
                if new:
                    widen.append((existing, eco, name, new, lines))
                continue
            drafts.append((draft(doc, now, x["plugin"], eco, name, vs, x["effect"], _dedupe(sources), first_bad,
                                 [d["id"] for d, _ in drafts], x["usage"]), lines))

    # Reports alone: private, once each.
    for r in ev.new_reports:
        notices.append({"key": f"report:{r['repo']}#{r['number']}", "kind": "report", "report": r})

    # 2. the breaker: too many plugins at once is more likely our mistake than an attack
    if len({d["addon"] for d, _ in drafts} | {a["addon"] for a, *_ in widen}) > breaker:
        body = sorted([f"{d['addon']}|{p['ecosystem']}:{p['name']}@{','.join(p['versions'])}"
                       for d, _ in drafts for p in d["packages"]]
                      + [f"{a['id']}+{e}:{n}@{','.join(vs)}" for a, e, n, vs, _ in widen])
        notices.append({"key": "breaker:" + hashlib.sha1("\n".join(body).encode()).hexdigest()[:12],
                        "kind": "breaker", "drafts": [d for d, _ in drafts], "widen": body})
        drafts, widen = [], []
    for d, lines in drafts:
        open_.append(d)
        actions.append(("published", d["id"], f"{d['name']}: {d['title']}"))
        notices.append({"key": f"zpa:{d['id']}", "kind": "published", "advisory": d, "evidence": lines})
    for a, eco, name, new, lines in widen:
        for p in a["packages"]:
            if p["ecosystem"] == eco and norm(eco, p["name"]) == name:
                p["versions"] = sorted(set(p["versions"]) | set(new), key=lambda v: vkey(eco, v))
        what = f"{name} {', '.join(new)}"
        actions.append(("updated", a["id"], what))
        notices.append({"key": f"zpa:{a['id']}", "kind": "updated", "advisory": a, "what": what, "evidence": lines})

    # 3. steps, lifts, withdrawals of open alerts
    if settle:
        for a in list(open_):
            if not a.get("packages") and not a.get("steps"):
                continue
            repos = sorted({r for p in a.get("packages") or [] for r in repos_of(p["ecosystem"], p["name"])}
                           | ({plugin_repo[a["addon"]]} if plugin_repo.get(a["addon"]) else set()))
            if withdrawable(ev, a):
                open_.remove(a)
                doc.setdefault("retired", []).append(a["id"])
                actions.append(("withdrawn", a["id"], a["name"]))
                notices.append({"key": f"zpa:{a['id']}", "kind": "withdrawn", "advisory": _clean(a)})
                continue
            status = []
            for st in a.get("steps") or []:
                if st.get("check") is None:
                    status.append((st["id"], True if st.get("doneAt") else False, "by hand"))
                    continue
                done, why = step_done(st["check"], ev, a, now, repo_check, repos)
                if done is True and not st.get("doneAt"):
                    st["doneAt"] = iso(now)
                    actions.append(("step", a["id"], st["id"]))
                elif done is False and st.get("doneAt"):
                    st["doneAt"] = None
                    actions.append(("step-undone", a["id"], st["id"]))
                status.append((st["id"], done, why))
            if a.get("steps") and all(d is True for _, d, _ in status):
                open_.remove(a)
                a["liftedAt"] = iso(now)
                doc["past"].append(a)
                actions.append(("lifted", a["id"], a["name"]))
                notices.append({"key": f"zpa:{a['id']}", "kind": "lifted", "advisory": _clean(a), "status": status})
            else:
                stuck = _stuck(a, ev, now, status)
                if stuck:
                    notices.append({"key": f"stuck:{a['id']}:{stuck[0]}", "kind": "stuck", "advisory": _clean(a),
                                    "why": stuck[1], "status": status})
                waits = _waiting(a, ev, now, status)
                if waits:
                    notices.append({"key": f"waiting:{a['id']}", "kind": "waiting", "advisory": _clean(a),
                                    "since": iso(waits[0]), "steps": waits[1], "hints": waits[2], "status": status})
    if actions:
        doc["updatedAt"] = iso(now)
    msg = ("Advisories: " + "; ".join(_say(k, i, x) for k, i, x in actions)) if actions else None
    return doc, actions, notices, msg


def _say(kind, aid, x):
    return {"published": f"publish {aid} ({x})", "updated": f"{aid} adds {x}", "withdrawn": f"withdraw {aid}",
            "lifted": f"lift {aid}", "step": f"{aid} step done: {x}", "step-undone": f"{aid} step waiting again: {x}"}[kind]


def migrate_steps(doc):
    """Put alerts written before the automatic rules on them: a hand-ticked review step becomes the
    72-hour quiet period, a newer-release step the newest-clean check, a pulled step also accepts a
    fixed version that OSV names. Other steps (a repository cleaned, a release taken down) stay as
    extra conditions. Returns True when something changed."""
    changed = False
    for a in doc.get("advisories") or []:
        if not a.get("packages"):
            continue
        out = []
        for st in a.get("steps") or []:
            c = st.get("check")
            if c is None and st["id"] == "reviewed" and not st.get("doneAt"):
                st = {"id": "quiet", "text": f"{QUIET_HOURS} hours pass with no new sign of trouble",
                      "check": {"type": "quiet-period", "hours": QUIET_HOURS}, "doneAt": None}
                changed = True
            elif c and c["type"] == "registry-newer-clean":
                st = dict(st, text=newest_clean_text(c["ecosystem"], c["package"]),
                          check={"type": "newest-clean", "ecosystem": c["ecosystem"], "package": c["package"]})
                changed = True
            elif c and c["type"] == "registry-version-gone":
                eco = c["ecosystem"]
                vs = sorted({c["version"]} | _alert_versions(a, eco, c["package"]), key=lambda v: vkey(eco, v))
                st = dict(st, text=f"{REGISTRY[eco]} doesn't serve {c['package']} {_or(vs)}, "
                                   "or a fixed version is named",
                          check={"type": "bad-versions-out", "ecosystem": eco, "package": c["package"],
                                 "versions": vs})
                changed = True
            out.append(st)
        a["steps"] = out
    return changed
