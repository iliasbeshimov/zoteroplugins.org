"""Tests of the security watch: the rules (decide.py), version ranges, and that a run in Actions
prints nothing but the whitelisted lines. Run: python3 -m unittest discover -s scripts/security
(pipeline/test/security-watch.test.ts runs them with the other tests)."""

import contextlib, io, json, os, sys, tempfile, unittest
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import checks, common, decide, watch  # noqa: E402
from decide import Evidence, Usage  # noqa: E402
from ranges import npm_satisfies, pypi_satisfies, split_requirement  # noqa: E402
from registry import Registry  # noqa: E402

NOW = datetime(2026, 12, 10, 20, 0, tzinfo=timezone.utc)
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def ago(hours=0, days=0):
    return common.iso(NOW - timedelta(hours=hours, days=days))


def write_json(path, obj):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f)


def summ(versions, status="ok", latest=None, removed=None, restored=None, repo="dev/pkg", restored_at=None):
    vs = {v: ({"at": x, "yanked": False, "reason": None} if isinstance(x, str) else x) for v, x in versions.items()}
    return {"status": status, "versions": vs, "latest": latest or (max(vs) if vs else None), "deps": {},
            "repo": repo, "removed": removed or {}, "restored": restored or {}, "restoredAt": restored_at}


def plugin(n=1, repo=None):
    return {"addon": f"p{n}@example.org", "slug": f"plugin-{n}", "name": f"Plugin {n}",
            "repo": repo or f"someone/plugin-{n}", "version": "1.0.0"}


def mal(vid="MAL-2026-1", withdrawn=None, fixed=(), published=None):
    return {"id": vid, "summary": "Malicious code in pkg", "withdrawn": withdrawn, "published": published or ago(1),
            "fixed": list(fixed), "url": f"https://osv.dev/vulnerability/{vid}", "known": True}


def verdict(v="malware", confidence="high"):
    return {"verdict": v, "confidence": confidence, "at": ago(1), "summary": "steals tokens"}


def report(repo="dev/pkg", hours=0.5, n=1):
    return {"repo": repo, "number": n, "title": "Compromised release 1.0.1", "url": f"https://github.com/{repo}/issues/{n}",
            "at": ago(hours), "author": "someone"}


def no_repo_check(check):
    return None, "not asked"


def run(doc, ev, uses, **kw):
    kw.setdefault("repos_of", lambda e, n: ["dev/pkg", "someone/plugin-1"])
    return decide.run(doc, ev, uses, NOW, kw.pop("repo_check", no_repo_check), **kw)


def empty_doc():
    return {"schemaVersion": 1, "updatedAt": ago(10), "advisories": [], "past": []}


def runs(n=1, eco="npm", name="pkg", **kw):
    return Usage("runs", eco, name, plugin=plugin(n), **kw)


BAD = {"1.0.0": ago(days=40), "1.0.1": ago(2)}  # 1.0.1: the bad one, newest


class Publish(unittest.TestCase):
    def test_osv_entry_publishes_a_warning_without_naming_safedep(self):
        ev = Evidence(reg={("npm", "pkg"): summ(BAD)}, osv={("npm", "pkg", "1.0.1"): [mal()]},
                      sd={("npm", "pkg", "1.0.1"): verdict()}, queried=[("npm", "pkg", "1.0.0"), ("npm", "pkg", "1.0.1")])
        doc, actions, notices, msg = run(empty_doc(), ev, {("npm", "pkg"): [runs()]})
        self.assertEqual([a[0] for a in actions], ["published"])
        a = doc["advisories"][0]
        self.assertEqual((a["install"], a["packages"]), ("warned", [{"ecosystem": "npm", "name": "pkg", "versions": ["1.0.1"]}]))
        text = json.dumps(a)
        self.assertNotIn("SafeDep", text)
        self.assertNotIn("steals", text)
        self.assertIn("someone used the developer's account", a["text"])
        self.assertEqual([s["check"]["type"] for s in a["steps"]], ["bad-versions-out", "newest-clean", "quiet-period"])
        self.assertIn("https://osv.dev/vulnerability/MAL-2026-1", [s["url"] for s in a["sources"]])
        self.assertTrue(any(n["kind"] == "published" for n in notices))

    def test_malware_verdict_alone_stays_private(self):
        ev = Evidence(reg={("npm", "pkg"): summ(BAD)}, sd={("npm", "pkg", "1.0.1"): verdict()},
                      queried=[("npm", "pkg", "1.0.1")])
        doc, actions, notices, _ = run(empty_doc(), ev, {("npm", "pkg"): [runs()]})
        self.assertEqual(actions, [])
        sign = [n for n in notices if n["kind"] == "sign"]
        self.assertEqual(len(sign), 1)
        self.assertEqual(sign[0]["drafts"][0]["addon"], "p1@example.org")
        self.assertIn("steals tokens", "\n".join(sign[0]["evidence"]))

    def test_verdict_and_a_later_report_publish_an_earlier_report_does_not(self):
        uses = {("npm", "pkg"): [runs()]}
        q = [("npm", "pkg", "1.0.1")]
        late = Evidence(reg={("npm", "pkg"): summ(BAD)}, sd={("npm", "pkg", "1.0.1"): verdict()},
                        reports={"Dev/Pkg": [report(hours=1)]}, queried=q)
        self.assertEqual([a[0] for a in run(empty_doc(), late, uses)[1]], ["published"])
        early = Evidence(reg={("npm", "pkg"): summ(BAD)}, sd={("npm", "pkg", "1.0.1"): verdict()},
                         reports={"dev/pkg": [report(hours=5)]}, queried=q)
        self.assertEqual(run(empty_doc(), early, uses)[1], [])
        low = Evidence(reg={("npm", "pkg"): summ(BAD)}, sd={("npm", "pkg", "1.0.1"): verdict(confidence="medium")},
                       reports={"dev/pkg": [report(hours=1)]}, queried=q)
        self.assertEqual(run(empty_doc(), low, uses)[1], [])

    def test_removal_publishes_only_with_a_report_or_verdict(self):
        s = summ({"1.0.0": ago(days=40)}, removed={"1.0.1": {"removedAt": ago(1), "at": ago(2)}})
        uses = {("npm", "pkg"): [runs()]}
        alone = Evidence(reg={("npm", "pkg"): s}, queried=[("npm", "pkg", "1.0.0"), ("npm", "pkg", "1.0.1")])
        doc, actions, notices, _ = run(empty_doc(), alone, uses)
        self.assertEqual(actions, [])
        self.assertTrue(any(n["kind"] == "sign" for n in notices))
        flagged = Evidence(reg={("npm", "pkg"): s}, reports={"dev/pkg": [report(hours=1)]},
                           queried=[("npm", "pkg", "1.0.0"), ("npm", "pkg", "1.0.1")])
        self.assertEqual([a[0] for a in run(empty_doc(), flagged, uses)[1]], ["published", "step"])

    def test_a_report_alone_is_a_private_notice(self):
        ev = Evidence(reg={("npm", "pkg"): summ(BAD)}, queried=[("npm", "pkg", "1.0.1")],
                      new_reports=[report(repo="someone/plugin-1")])
        doc, actions, notices, _ = run(empty_doc(), ev, {("npm", "pkg"): [runs()]})
        self.assertEqual(actions, [])
        self.assertEqual([n["kind"] for n in notices], ["report"])

    def test_quarantine_publishes_for_a_plugin_without_an_alert_but_never_widens_one(self):
        s = summ({}, status="quarantined", removed={"0.18.1": {"removedAt": ago(1), "at": ago(3)}})
        existing = dict(decide.draft(empty_doc(), NOW - timedelta(hours=2), plugin(1), "pypi", "pkg", ["0.18.1"], "warned",
                                     [], NOW - timedelta(hours=3), []))
        doc0 = dict(empty_doc(), advisories=[existing])
        ev = Evidence(reg={("pypi", "pkg"): s}, queried=[("pypi", "pkg", "0.18.1")])
        uses = {("pypi", "pkg"): [runs(1, "pypi"), runs(2, "pypi")]}
        doc, actions, notices, _ = run(doc0, ev, uses, settle=False)
        self.assertEqual(doc["advisories"][0]["packages"][0]["versions"], ["0.18.1"])
        new = [a for a in doc["advisories"] if a["addon"] == "p2@example.org"]
        self.assertEqual(len(new), 1)
        self.assertEqual(new[0]["packages"][0]["versions"], ["*"])
        self.assertIn("quarantined", json.dumps(notices))


class Resolution(unittest.TestCase):
    def dep(self, rng, marker="", certain=True):
        return {("npm", "pkg"): [Usage("dep", "npm", "pkg", plugin=plugin(1), edges=[(rng, marker)], via="top",
                                       certain=certain)]}

    def test_an_old_bad_version_a_clean_one_replaced_publishes_nothing(self):
        s = summ({"1.0.0": ago(days=200), "1.1.0": ago(days=100)})
        ev = Evidence(reg={("npm", "pkg"): s}, osv={("npm", "pkg", "1.0.0"): [mal()]}, queried=[("npm", "pkg", "1.0.0")])
        doc, actions, notices, _ = run(empty_doc(), ev, self.dep("^1.0.0"))
        self.assertEqual((actions, notices), ([], []))

    def test_the_newest_version_in_range_being_bad_warns(self):
        ev = Evidence(reg={("npm", "pkg"): summ(BAD)}, osv={("npm", "pkg", "1.0.1"): [mal()]}, queried=[("npm", "pkg", "1.0.1")])
        doc, actions, _, _ = run(empty_doc(), ev, self.dep("^1.0.0"))
        self.assertEqual(doc["advisories"][0]["install"], "warned")
        self.assertIn("through top", doc["advisories"][0]["text"])

    def test_a_bad_backport_warns_the_old_range_only(self):
        s = summ({"1.2.8": ago(days=90), "2.0.0": ago(days=10), "1.2.9": ago(2)}, latest="2.0.0")
        osv = {("pypi", "pkg", "1.2.9"): [mal()]}
        ev = Evidence(reg={("pypi", "pkg"): s}, osv=osv, queried=[("pypi", "pkg", "1.2.9")])
        old = {("pypi", "pkg"): [Usage("dep", "pypi", "pkg", plugin=plugin(1), edges=[("<2", "")], via="top")]}
        self.assertEqual([a[0] for a in run(empty_doc(), ev, old)[1]], ["published"])
        unpinned = {("pypi", "pkg"): [runs(1, "pypi")]}
        self.assertEqual(run(empty_doc(), ev, unpinned)[1:3], ([], []))

    def test_markers_unreadable_ranges_and_guessed_ecosystems_stay_private(self):
        ev = Evidence(reg={("npm", "pkg"): summ(BAD)}, osv={("npm", "pkg", "1.0.1"): [mal()]}, queried=[("npm", "pkg", "1.0.1")])
        for uses in (self.dep("^1.0.0", marker='sys_platform == "win32"'), self.dep("github:dev/pkg"),
                     {("npm", "pkg"): [runs(certain=False)]}):
            doc, actions, notices, _ = run(empty_doc(), ev, uses)
            self.assertEqual(actions, [])
            self.assertEqual([n["kind"] for n in notices], ["sign"])

    def test_a_pinned_clean_version_is_not_affected(self):
        ev = Evidence(reg={("npm", "pkg"): summ(BAD)}, osv={("npm", "pkg", "1.0.1"): [mal()]}, queried=[("npm", "pkg", "1.0.1")])
        doc, actions, notices, _ = run(empty_doc(), ev, {("npm", "pkg"): [runs(pinned="1.0.0")]})
        self.assertEqual((actions, notices), ([], []))


class Bundled(unittest.TestCase):
    ev = Evidence(reg={("npm", "pkg"): summ(BAD)}, osv={("npm", "pkg", "1.0.1"): [mal()]}, queried=[("npm", "pkg", "1.0.1")])

    def bundled(self, **kw):
        return {("npm", "pkg"): [Usage("bundled", "npm", "pkg", plugin=plugin(1), plugin_version="2.3.0", **kw)]}

    def test_the_bad_version_inside_the_file_pauses_and_freezes(self):
        doc, actions, _, _ = run(empty_doc(), self.ev, self.bundled(version="1.0.1", released=ago(1)))
        a = doc["advisories"][0]
        self.assertEqual((a["install"], a["affects"]["min"]), ("paused", "2.3.0"))
        self.assertEqual(a["freeze"], [{"repo": "someone/plugin-1", "after": common.iso(NOW - timedelta(hours=1, seconds=1))}])

    def test_a_hash_match_alone_with_no_version_is_counted_not_drafted(self):
        _, actions, notices, _ = run(empty_doc(), self.ev, self.bundled(version=None, released=ago(1), found_by="hash"))
        self.assertEqual([(n["plugins"], n["drafts"], n["weak"]) for n in notices], [([], [], 1)])

    def test_a_bad_version_in_the_lockfile_is_private_with_its_own_wording(self):
        doc, actions, notices, _ = run(empty_doc(), self.ev, self.bundled(version="1.0.1", released=ago(1),
                                                                          source="lockfile"))
        self.assertEqual((actions, notices[0]["pending"]), ([], []))
        self.assertIn("built with pkg 1.0.1 installed, so it may be inside its file", notices[0]["drafts"][0]["text"])

    def test_unsure_or_unknown_versions_stay_private_unless_the_release_is_older(self):
        for kw in ({"version": "1.0.1", "exact": False}, {"version": None, "released": ago(1)}):
            doc, actions, notices, _ = run(empty_doc(), self.ev, self.bundled(**kw))
            self.assertEqual(actions, [])
            self.assertEqual([n["kind"] for n in notices], ["sign"])
        doc, actions, notices, _ = run(empty_doc(), self.ev, self.bundled(version=None, released=ago(days=3)))
        self.assertEqual((actions, notices), ([], []))

    def test_a_bundled_library_s_dependencies_are_watched_privately(self):
        class LibNeedsPkg(FakeNet):
            def request(self, method, url, headers=None, body=None, etag=None):
                st, d, e = super().request(method, url, headers, body, etag)
                if url == "https://registry.npmjs.org/lib":
                    d["versions"]["2.0.0"]["dependencies"] = {"pkg": "^1.0.0"}
                return st, d, e

        net = LibNeedsPkg()
        wl = {"plugins": [plugin(1)], "packages": [],
              "bundled": [{"eco": "npm", "name": "lib", "version": "2.0.0", "versionFrom": "banner",
                           "plugins": [{"addonId": "p1@example.org", "slug": "plugin-1", "pluginVersion": "2.3.0",
                                        "releasedAt": ago(1), "exact": True}]}]}
        w = watch.Watch(net, Registry(net, {}, NOW), wl, empty_doc(), None).build()
        u = w.uses[("npm", "pkg")][0]
        self.assertEqual((u.kind, u.via, u.edges), ("upstream", "lib", [("^1.0.0", "")]))
        self.assertIn("1.0.1", w.versions[("npm", "pkg")])
        self.assertEqual(w.sources()["bundled trees"], 1)
        # even with OSV behind it and the file built after the bad version: a private notice, no drafts
        doc, actions, notices, _ = run(empty_doc(), self.ev, {("npm", "pkg"): [u]})
        self.assertEqual(actions, [])
        self.assertEqual([(n["kind"], n["plugins"], n["drafts"], n["upstream"]) for n in notices],
                         [("sign", [], [], {"lib": 1})])
        # a bad version outside the library's range isn't something its next release picks up
        u2 = Usage("upstream", "npm", "pkg", plugin=plugin(1), edges=[("~1.0.0 <1.0.1", "")], via="lib")
        self.assertEqual(run(empty_doc(), self.ev, {("npm", "pkg"): [u2]})[2], [])

    def test_bundled_trees_have_their_own_budget(self):
        class PkgNeedsLib(FakeNet):
            def request(self, method, url, headers=None, body=None, etag=None):
                st, d, e = super().request(method, url, headers, body, etag)
                if url == "https://registry.npmjs.org/pkg":
                    for v in d["versions"]:
                        d["versions"][v]["dependencies"] = {"lib": "^2.0.0"}
                return st, d, e

        def bundled(name, version, source):
            return {"eco": "npm", "name": name, "version": version, "versionFrom": source,
                    "plugins": [{"addonId": "p2@example.org", "slug": "plugin-2", "pluginVersion": "1.0.0",
                                 "releasedAt": ago(1), "exact": True}]}

        net = PkgNeedsLib()
        wl = {"plugins": [plugin(1), plugin(2)],
              "packages": [{"name": "pkg", "ecosystem": "npm", "pinned": None, "plugins": [plugin(1)]}],
              "bundled": [bundled("pkg", "1.0.0", "lockfile")]}
        w = watch.Watch(net, Registry(net, {}, NOW), wl, empty_doc(), None).build()
        # a version read from the lockfile is still one library the scanner found: its tree is walked
        self.assertEqual(sorted(u.kind for u in w.uses[("npm", "lib")]), ["dep", "upstream"])
        wl["bundled"] = [bundled("pkg", "1.0.0", "banner")] * 3
        with unittest.mock.patch.object(watch, "MAX_BUNDLED_NODES", 0):
            w = watch.Watch(net, Registry(net, {}, NOW), wl, empty_doc(), None).build()
        self.assertEqual((w.capped, w.capped_bundled), (False, True))
        self.assertIn("dep", [u.kind for u in w.uses[("npm", "lib")]])

    def test_a_library_bundled_at_an_unknown_version_gets_every_version_a_mal_entry_names(self):
        class OldMal(FakeNet):
            def request(self, method, url, headers=None, body=None, etag=None):
                if url.endswith("/v1/querybatch") and "version" not in body["queries"][0]:
                    return 200, {"results": [{"vulns": [{"id": "MAL-2022-9"}]} if q["package"]["name"] == "lib"
                                             else {} for q in body["queries"]]}, None
                if url.endswith("/v1/vulns/MAL-2022-9"):
                    return 200, {"id": "MAL-2022-9", "affected": [{"package": {"name": "lib"}, "versions": ["1.9.9"]}]}, None
                return super().request(method, url, headers, body, etag)

        net = OldMal()
        wl = {"plugins": [plugin(1)], "packages": [],
              "bundled": [{"eco": "npm", "name": "lib", "version": None, "versionFrom": None,
                           "plugins": [{"addonId": "p1@example.org", "slug": "plugin-1", "pluginVersion": "2.3.0",
                                        "releasedAt": ago(1), "exact": True}]}]}
        w = watch.Watch(net, Registry(net, {}, NOW), wl, empty_doc(), None).build()
        self.assertIn("1.9.9", w.versions[("npm", "lib")])

    def test_an_unknown_bundled_version_drafts_the_bundled_wording(self):
        _, _, notices, _ = run(empty_doc(), self.ev, self.bundled(version=None, released=ago(1)))
        self.assertEqual(notices[0]["pending"], ["plugin-1"])
        d = notices[0]["drafts"][0]
        self.assertEqual(d["title"], "may include a hacked copy of pkg")
        self.assertIn("bundles pkg, and we can't tell which version", d["text"])

    def test_the_date_rule_holds_when_the_registry_no_longer_serves_the_bad_version(self):
        # npm unpublished 1.0.1 but keeps its upload time
        gone = summ({"1.0.0": ago(days=400)})
        gone["goneAt"] = {"1.0.1": ago(days=200)}
        ev = Evidence(reg={("npm", "pkg"): gone}, osv={("npm", "pkg", "1.0.1"): [mal()]}, queried=[("npm", "pkg", "1.0.1")])
        self.assertEqual(run(empty_doc(), ev, self.bundled(version=None, released=ago(days=300)))[2], [])
        notices = run(empty_doc(), ev, self.bundled(version=None, released=ago(days=100)))[2]
        self.assertIn("someone used", notices[0]["drafts"][0]["text"])
        # no upload time at all: OSV's published date stands in; with neither, nobody claims a day
        bare = Evidence(reg={("npm", "pkg"): summ({"1.0.0": ago(days=400)})}, osv={("npm", "pkg", "1.0.1"): [
            mal(published=ago(days=200))]}, queried=[("npm", "pkg", "1.0.1")])
        self.assertEqual(run(empty_doc(), bare, self.bundled(version=None, released=ago(days=300)))[2], [])
        undated = Evidence(reg={("npm", "pkg"): summ({"1.0.0": ago(days=400)})}, osv={("npm", "pkg", "1.0.1"): [
            dict(mal(), published=None)]}, queried=[("npm", "pkg", "1.0.1")])
        text = run(empty_doc(), undated, self.bundled(version=None, released=ago(days=300)))[2][0]["drafts"][0]["text"]
        self.assertTrue(text.startswith("Someone used"), text)


class Valves(unittest.TestCase):
    def test_more_than_twenty_plugins_publish_nothing(self):
        ev = Evidence(reg={("npm", "pkg"): summ(BAD)}, osv={("npm", "pkg", "1.0.1"): [mal()]}, queried=[("npm", "pkg", "1.0.1")])
        doc, actions, notices, _ = run(empty_doc(), ev, {("npm", "pkg"): [runs(n) for n in range(21)]})
        self.assertEqual(actions, [])
        breaker = [n for n in notices if n["kind"] == "breaker"]
        self.assertEqual(len(breaker[0]["drafts"]), 21)
        again = run(empty_doc(), ev, {("npm", "pkg"): [runs(n) for n in range(21)]})[2]
        self.assertEqual(breaker[0]["key"], [n for n in again if n["kind"] == "breaker"][0]["key"])

    def test_a_dismissed_alert_is_not_published_again(self):
        ev = Evidence(reg={("npm", "pkg"): summ(BAD)}, osv={("npm", "pkg", "1.0.1"): [mal()]}, queried=[("npm", "pkg", "1.0.1")])
        d = dict(empty_doc(), dismissed=[{"addon": "p1@example.org", "ecosystem": "npm", "package": "pkg",
                                          "versions": ["1.0.1"], "at": ago(1)}])
        self.assertEqual(run(d, ev, {("npm", "pkg"): [runs()]})[1], [])

    def test_our_own_stack_is_a_notice_never_an_alert(self):
        ev = Evidence(reg={("npm", "pkg"): summ(BAD)}, osv={("npm", "pkg", "1.0.1"): [mal()]}, queried=[("npm", "pkg", "1.0.1")])
        own = Usage("own", "npm", "pkg", plugin={"where": ["us: pnpm-lock.yaml"]}, version="1.0.1")
        doc, actions, notices, _ = run(empty_doc(), ev, {("npm", "pkg"): [own]})
        self.assertEqual(actions, [])
        self.assertEqual([n["kind"] for n in notices], ["own"])


class GH:
    """The outreach repository's issues API: `issues` carry the security labels; calls are recorded."""

    def __init__(self, issues):
        self.issues, self.calls = issues, []

    def github(self, method, path, body=None, token=None):
        self.calls.append((method, path, body))
        if method == "GET":
            return 200, self.issues if "labels=security-notice" in path else []
        if method == "POST" and path.endswith("/issues"):
            return 201, {"number": 99, "state": "open", "body": body["body"]}
        return 201, {}


def open_alert(published_hours=80, versions=("1.0.1",), name="pkg", eco="npm"):
    a = decide.draft(empty_doc(), NOW - timedelta(hours=published_hours), plugin(1), eco, name, list(versions), "warned",
                     [], NOW - timedelta(hours=published_hours + 1), [])
    return dict(empty_doc(), advisories=[a])


class Lifecycle(unittest.TestCase):
    def test_lifts_when_every_step_is_done(self):
        s = summ({"1.0.0": ago(days=40), "1.0.2": ago(50)}, removed={"1.0.1": {"removedAt": ago(70), "at": ago(81)}})
        ev = Evidence(reg={("npm", "pkg"): s}, sd={("npm", "pkg", "1.0.2"): verdict("clean")},
                      queried=[("npm", "pkg", "1.0.1"), ("npm", "pkg", "1.0.2")])
        doc, actions, notices, msg = run(open_alert(), ev, {("npm", "pkg"): [runs()]})
        self.assertEqual(doc["advisories"], [])
        self.assertEqual(doc["past"][0]["liftedAt"], common.iso(NOW))
        self.assertIn("lifted", [a[0] for a in actions])
        self.assertTrue(msg.startswith("Advisories: "))

    def test_waits_for_the_quiet_period(self):
        s = summ({"1.0.0": ago(days=40), "1.0.2": ago(10)}, removed={"1.0.1": {"removedAt": ago(20), "at": ago(30)}})
        ev = Evidence(reg={("npm", "pkg"): s}, sd={("npm", "pkg", "1.0.2"): verdict("clean")},
                      queried=[("npm", "pkg", "1.0.1"), ("npm", "pkg", "1.0.2")])
        doc, actions, _, _ = run(open_alert(published_hours=20), ev, {("npm", "pkg"): [runs()]})
        self.assertEqual(len(doc["advisories"]), 1)
        self.assertNotIn("lifted", [a[0] for a in actions])

    def test_an_older_release_left_newest_is_not_a_clean_one(self):
        # 1.0.1 and 1.0.2 bad, both pulled: the newest is 1.0.0, clean but older than them
        s = summ({"1.0.0": ago(days=40)}, removed={"1.0.1": {"removedAt": ago(70), "at": ago(81)}})
        ev = Evidence(reg={("npm", "pkg"): s}, sd={("npm", "pkg", "1.0.0"): verdict("clean")},
                      queried=[("npm", "pkg", "1.0.0"), ("npm", "pkg", "1.0.1"), ("npm", "pkg", "1.0.2")])
        doc, actions, _, _ = run(open_alert(versions=("1.0.1", "1.0.2")), ev, {("npm", "pkg"): [runs()]})
        a = doc["advisories"][0]
        self.assertIsNone({st["id"]: st["doneAt"] for st in a["steps"]}["newest-clean-1"])
        self.assertNotIn("lifted", [x[0] for x in actions])
        done, why = decide.step_done(a["steps"][1]["check"], ev, a, NOW, no_repo_check)
        self.assertEqual((done, why), (False, "nothing newer than 1.0.2 yet"))

    def test_a_bad_version_uploaded_after_the_alert_restarts_the_quiet_period(self):
        # 1.0.2 is on the alert before it reaches the registry; its upload 5 hours ago is the last sign
        s = summ({"1.0.0": ago(days=40), "1.0.2": ago(5)}, removed={"1.0.1": {"removedAt": ago(70), "at": ago(81)}})
        ev = Evidence(reg={("npm", "pkg"): s}, queried=[("npm", "pkg", "1.0.1"), ("npm", "pkg", "1.0.2")])
        a = open_alert(versions=("1.0.1", "1.0.2"))["advisories"][0]
        self.assertEqual(decide.quiet_since(ev, a, [], NOW), NOW - timedelta(hours=5))
        self.assertEqual(decide.step_done({"type": "quiet-period", "hours": 72}, ev, a, NOW, no_repo_check)[0], False)

    def test_a_quarantined_package_still_dates_its_quiet_period(self):
        s = summ({}, status="quarantined", removed={"1.0.1": {"removedAt": ago(70), "at": ago(81)}})
        ev = Evidence(reg={("npm", "pkg"): s}, queried=[("npm", "pkg", "1.0.1")])
        doc, actions, _, _ = run(open_alert(), ev, {("npm", "pkg"): [runs()]}, settle=True)
        steps = {st["id"]: st["doneAt"] for st in doc["advisories"][0]["steps"]}
        self.assertIsNotNone(steps["quiet"])
        self.assertIsNotNone(steps["pulled-1"])
        self.assertIsNone(steps["newest-clean-1"])

    def test_widening_keeps_the_lift_waiting_for_the_new_version(self):
        s = summ({"1.0.0": ago(days=40), "1.0.2": ago(1)}, removed={"1.0.1": {"removedAt": ago(70), "at": ago(81)}})
        ev = Evidence(reg={("npm", "pkg"): s}, osv={("npm", "pkg", "1.0.2"): [mal("MAL-2026-2")]},
                      queried=[("npm", "pkg", "1.0.1"), ("npm", "pkg", "1.0.2")])
        doc, actions, _, _ = run(open_alert(), ev, {("npm", "pkg"): [runs()]})
        a = doc["advisories"][0]
        self.assertEqual(a["packages"][0]["versions"], ["1.0.1", "1.0.2"])
        self.assertIn("updated", [x[0] for x in actions])
        self.assertIsNone({st["id"]: st["doneAt"] for st in a["steps"]}["pulled-1"])

    def test_a_registry_that_did_not_answer_keeps_a_done_step(self):
        d = open_alert()
        d["advisories"][0]["steps"][0]["doneAt"] = ago(5)
        ev = Evidence(reg={("npm", "pkg"): {"status": "error"}}, queried=[("npm", "pkg", "1.0.1")])
        doc, actions, _, _ = run(d, ev, {("npm", "pkg"): [runs()]})
        self.assertEqual(doc["advisories"][0]["steps"][0]["doneAt"], ago(5))
        back = Evidence(reg={("npm", "pkg"): summ(BAD)}, queried=[("npm", "pkg", "1.0.1")])
        doc, actions, _, _ = run(d, back, {("npm", "pkg"): [runs()]})
        self.assertIsNone(doc["advisories"][0]["steps"][0]["doneAt"])
        self.assertIn("step-undone", [a[0] for a in actions])

    def test_withdraws_only_on_a_retraction_and_retires_the_id(self):
        q = [("npm", "pkg", "1.0.1")]
        for sd in ({("npm", "pkg", "1.0.1"): verdict("error")}, {}):
            ev = Evidence(reg={("npm", "pkg"): summ(BAD)}, sd=sd, queried=q)
            self.assertNotIn("withdrawn", [a[0] for a in run(open_alert(), ev, {("npm", "pkg"): [runs()]})[1]])
        ev = Evidence(reg={("npm", "pkg"): summ(BAD)}, osv={("npm", "pkg", "1.0.1"): [mal(withdrawn=ago(1))]}, queried=q)
        doc, actions, _, _ = run(open_alert(), ev, {("npm", "pkg"): [runs()]})
        self.assertEqual([a[0] for a in actions], ["withdrawn"])
        self.assertEqual((doc["advisories"], doc["past"], doc["retired"]), ([], [], ["ZPA-2026-001"]))
        self.assertEqual(decide.next_id(doc, NOW), "ZPA-2026-002")

    def test_flags_a_lift_stuck_on_an_unchecked_newest_version(self):
        s = summ({"1.0.0": ago(days=40), "1.0.2": ago(50)}, removed={"1.0.1": {"removedAt": ago(70), "at": ago(81)}})
        ev = Evidence(reg={("npm", "pkg"): s}, queried=[("npm", "pkg", "1.0.1"), ("npm", "pkg", "1.0.2")])
        doc, actions, notices, _ = run(open_alert(), ev, {("npm", "pkg"): [runs()]})
        self.assertEqual([n["kind"] for n in notices], ["stuck"])

    def _aged(self, versions, done):
        d = open_alert(published_hours=20 * 24, versions=versions)
        for st in d["advisories"][0]["steps"]:
            st["doneAt"] = done.get(st["id"])
        return d

    def test_a_clean_reupload_under_a_bad_number_is_flagged_after_14_days(self):
        # 1.0.1 and 1.0.2 were bad and pulled; 16 days ago a clean file came back as 1.0.2
        s = summ({"1.0.0": ago(days=40), "1.0.2": ago(days=16)},
                 removed={"1.0.1": {"removedAt": ago(days=19), "at": ago(days=21)}})
        ev = Evidence(reg={("npm", "pkg"): s}, sd={("npm", "pkg", "1.0.2"): verdict("clean")},
                      queried=[("npm", "pkg", "1.0.1"), ("npm", "pkg", "1.0.2")])
        doc, actions, notices, _ = run(self._aged(("1.0.1", "1.0.2"), {"quiet": ago(days=15)}), ev,
                                       {("npm", "pkg"): [runs()]})
        self.assertEqual(len(doc["advisories"]), 1)
        w = [n for n in notices if n["kind"] == "waiting"]
        self.assertEqual([n["key"] for n in w], ["waiting:ZPA-2026-001"])
        self.assertEqual(w[0]["steps"], ["pulled-1", "newest-clean-1"])
        self.assertIn("clean re-upload", w[0]["hints"][0])
        # rendered as one private issue
        gh = GH([])
        watch.send_notices(watch.Private(gh, "t"), w)
        posts = [b for m, p, b in gh.calls if m == "POST" and p.endswith("/issues")]
        self.assertEqual(len(posts), 1)
        self.assertIn("Why it may not lift by itself", posts[0]["body"])
        self.assertIn("<!-- security-key: waiting:ZPA-2026-001 -->", posts[0]["body"])

    def test_a_bad_version_above_the_real_releases_is_flagged_after_14_days(self):
        # 2.0.0, published by whoever had the account, sits above the real 1.0.x line
        s = summ({"1.0.0": ago(days=40), "1.0.3": ago(days=16)},
                 removed={"1.0.1": {"removedAt": ago(days=19), "at": ago(days=21)},
                          "2.0.0": {"removedAt": ago(days=18), "at": ago(days=20)}})
        ev = Evidence(reg={("npm", "pkg"): s}, sd={("npm", "pkg", "1.0.3"): verdict("clean")},
                      queried=[("npm", "pkg", v) for v in ("1.0.1", "1.0.3", "2.0.0")])
        d = self._aged(("1.0.1", "2.0.0"), {"pulled-1": ago(days=18), "quiet": ago(days=15)})
        doc, actions, notices, _ = run(d, ev, {("npm", "pkg"): [runs()]})
        a = doc["advisories"][0]
        self.assertIsNone({st["id"]: st["doneAt"] for st in a["steps"]}["newest-clean-1"])
        w = [n for n in notices if n["kind"] == "waiting"]
        self.assertEqual(w[0]["steps"], ["newest-clean-1"])
        self.assertIn("numbered above the newest real release (1.0.3)", w[0]["hints"][0])
        # 13 days after the last step done: nothing yet
        d = self._aged(("1.0.1", "2.0.0"), {"pulled-1": ago(days=18), "quiet": ago(days=13)})
        self.assertEqual([n for n in run(d, ev, {("npm", "pkg"): [runs()]})[2] if n["kind"] == "waiting"], [])

    def test_a_waiting_reminder_comes_weekly_at_most(self):
        key = "waiting:ZPA-2026-001"
        for updated, state, comments in ((ago(days=3), "open", 0), (ago(days=8), "open", 1), (ago(days=8), "closed", 0)):
            gh = GH([{"number": 7, "state": state, "updated_at": updated, "body": f"<!-- security-key: {key} -->"}])
            p = watch.Private(gh, "t")
            for _ in range(3):  # hourly runs the same day
                p.send(key, "security-notice", "t", "b", comment="c", every=timedelta(days=7), now=NOW)
            self.assertEqual(sum(1 for m, path, _ in gh.calls if m == "POST" and path.endswith("/comments")), comments)
            self.assertFalse(any(m == "POST" and path.endswith("/issues") for m, path, _ in gh.calls))

    def test_census_running_publishes_but_leaves_steps(self):
        d = open_alert()
        s = summ({"1.0.0": ago(days=40), "2.0.0": ago(1)}, removed={"1.0.1": {"removedAt": ago(70), "at": ago(81)}})
        ev = Evidence(reg={("npm", "pkg"): s, ("npm", "other"): summ(BAD)}, osv={("npm", "other", "1.0.1"): [mal()]},
                      queried=[("npm", "pkg", "1.0.1"), ("npm", "other", "1.0.1")])
        uses = {("npm", "pkg"): [runs()], ("npm", "other"): [runs(2, name="other")]}
        doc, actions, _, _ = run(d, ev, uses, settle=False)
        self.assertEqual([a[0] for a in actions], ["published"])
        self.assertIsNone(doc["advisories"][0]["steps"][0]["doneAt"])

    def test_zpa_2026_001_moves_onto_the_automatic_steps(self):
        doc = watch.read_json(os.path.join(ROOT, "data", "advisories.json"))
        a = next((x for x in doc["advisories"] if x["id"] == "ZPA-2026-001"), None)
        if a is None or not any(st["id"] == "reviewed" for st in a["steps"]):
            self.skipTest("already migrated")
        self.assertTrue(decide.migrate_steps(doc))
        steps = [(st["id"], (st["check"] or {}).get("type")) for st in a["steps"]]
        self.assertEqual(steps, [("pypi-pulled", "bad-versions-out"), ("main-clean", "repo-file-lacks"),
                                 ("release-gone", "repo-tag-gone"), ("release-2-gone", "repo-tag-gone"),
                                 ("new-release", "newest-clean"), ("quiet", "quiet-period")])
        pulled = a["steps"][0]
        self.assertEqual(pulled["check"]["versions"], ["0.18.1", "0.18.2"])
        self.assertEqual(pulled["text"], "PyPI doesn't serve zotero-mcp-server 0.18.1 or 0.18.2, or a fixed version is named")
        self.assertIsNotNone(pulled["doneAt"])
        self.assertFalse(decide.migrate_steps(doc))
        self.assertEqual(watch.validate(doc), [])


class ImageTags(unittest.TestCase):
    BAD = "sha256:" + "a" * 64
    CLEAN = "sha256:" + "b" * 64

    def fetch(self, tags):
        """A ghcr.io that answers each tag with its digest, None = gone, 0 = unreachable."""
        def f(url, headers, method="GET"):
            if "/token?" in url:
                return 200, {}, b'{"token": "t"}'
            tag = url.rsplit("/", 1)[1]
            d = tags.get(tag)
            if d == 0:
                return 0, {}, b""
            if d is None:
                return 404, {}, b""
            return 200, {"docker-content-digest": d}, b""
        return f

    def check(self, tags):
        return checks.image_tags_clean("ghcr.io/dev/pkg", list(tags), [self.BAD], self.fetch(tags))

    def test_waits_while_a_tag_serves_a_bad_build(self):
        done, why = self.check({"1.0": self.BAD, "1.0.1": None})
        self.assertIs(done, False)
        self.assertIn("1.0", why)

    def test_done_when_the_tags_are_gone_or_rebuilt(self):
        self.assertIs(self.check({"1.0": self.CLEAN, "1.0.1": None})[0], True)

    def test_unknown_when_the_registry_does_not_answer(self):
        self.assertIsNone(self.check({"1.0": 0, "1.0.1": None})[0])

    def test_step_done_asks_the_repo_checker(self):
        c = {"type": "image-tags-clean", "image": "ghcr.io/dev/pkg", "tags": ["1.0"], "bad": [self.BAD]}
        self.assertEqual(decide.step_done(c, None, {}, NOW, lambda check: (True, "asked"))[0], True)
        doc = watch.read_json(os.path.join(ROOT, "data", "advisories.json"))
        self.assertEqual(watch.validate(doc), [])


class Ranges(unittest.TestCase):
    def test_npm(self):
        self.assertTrue(npm_satisfies("^1.2.0", "1.9.3"))
        self.assertFalse(npm_satisfies("^1.2.0", "2.0.0"))
        self.assertFalse(npm_satisfies("^1.2.0", "1.3.0-beta.1"))
        self.assertTrue(npm_satisfies("1.x || >=3 <4", "3.5.0"))
        self.assertTrue(npm_satisfies("1.0.0 - 1.2", "1.2.9"))
        self.assertIsNone(npm_satisfies("github:dev/pkg", "1.0.0"))

    def test_pypi(self):
        self.assertTrue(pypi_satisfies(">=1.0,<2", "1.5"))
        self.assertTrue(pypi_satisfies("~=1.4", "1.9"))
        self.assertFalse(pypi_satisfies(">=1.0", "2.0rc1"))
        self.assertTrue(pypi_satisfies("==1.*", "1.7.2"))
        self.assertEqual(split_requirement('requests[socks]>=2.0; python_version >= "3.8"')[:2], ("requests", ">=2.0"))


class Hygiene(unittest.TestCase):
    """In Actions the log is public: only the whitelisted lines, whatever the run finds."""

    def test_say_prints_only_whitelisted_lines(self):
        out = io.StringIO()
        with unittest.mock.patch.object(common, "PUBLIC_LOG", True), contextlib.redirect_stdout(out):
            common.say("Checked 3 packages (5 versions).")
            common.say("pkg 1.0.1 is malware")
        self.assertEqual(out.getvalue(), "Checked 3 packages (5 versions).\n")

    def test_a_run_that_finds_malware_logs_nothing_about_it(self):
        tmp = tempfile.mkdtemp()
        wl = {"schemaVersion": 1, "generatedAt": ago(1), "plugins": [plugin(1)],
              "packages": [{"name": "pkg", "ecosystem": "npm", "pinned": None, "plugins": [plugin(1)]}],
              "bundled": [{"eco": "npm", "name": "lib", "version": "2.0.0", "versionFrom": "banner",
                           "plugins": [{"addonId": "p1@example.org", "slug": "plugin-1", "pluginVersion": "1.0.0",
                                        "releasedAt": ago(days=3), "exact": True}]}]}
        paths = {k: os.path.join(tmp, f"{k}.json") for k in ("watchlist", "advisories", "cache", "json")}
        write_json(paths["watchlist"], wl)
        write_json(paths["advisories"], empty_doc())
        out = io.StringIO()
        with unittest.mock.patch.object(common, "PUBLIC_LOG", True), unittest.mock.patch.object(watch, "PUBLIC_LOG", True), \
                unittest.mock.patch.object(watch, "Net", FakeNet), unittest.mock.patch.object(watch.time, "sleep", lambda s: None), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = watch.main(["watch.py"] + [x for k in ("watchlist", "advisories", "cache", "json") for x in (f"--{k}", paths[k])])
        self.assertEqual(code, 0)
        lines = out.getvalue().splitlines()
        self.assertTrue(lines)
        for line in lines:
            self.assertTrue(any(p.match(line) for p in common.ALLOWED), line)
        rep = watch.read_json(paths["json"])
        self.assertTrue(any(k.startswith("sign:npm:pkg") for k in rep["notices"]), rep["notices"])
        cache = json.dumps(watch.read_json(paths["cache"]))
        self.assertNotIn("malware", cache)
        self.assertNotIn("steals", cache)


class FakeNet:
    """npm with pkg (1.0.1 flagged by the malware check only) and lib; nothing else anywhere."""

    def __init__(self, token=None):
        self.token = token

    def request(self, method, url, headers=None, body=None, etag=None):
        if url.startswith("https://registry.npmjs.org/"):
            name = url.rsplit("/", 1)[1]
            if name not in ("pkg", "lib"):
                return 404, {"error": "Not found"}, None
            vs = {"1.0.0": ago(days=40), "1.0.1": ago(2)} if name == "pkg" else {"2.0.0": ago(days=90)}
            return 200, {"name": name, "dist-tags": {"latest": max(vs)}, "time": vs,
                         "versions": {v: {"dependencies": {}} for v in vs},
                         "repository": {"url": f"git+https://github.com/dev/{name}.git"}}, '"e1"'
        if "pypi.org" in url:
            return 404, "not found", None
        if url.endswith("/v1/querybatch"):
            return 200, {"results": [{} for _ in body["queries"]]}, None
        if "safedep.io" in url:
            pv = body["target"]["packageVersion"]
            if pv["package"]["name"] == "pkg" and pv["version"] == "1.0.1":
                return 200, {"report": {"analyzedAt": ago(1), "inference": {
                    "isMalware": True, "confidence": "CONFIDENCE_HIGH", "summary": "steals tokens"}}}, None
            return 404, {"code": "not_found"}, None
        if url.startswith("https://api.github.com/"):
            path = url[len("https://api.github.com/"):]
            if path.startswith("search/issues"):
                return 200, {"items": []}, None
            if "/git/trees/" in path:
                return 200, {"tree": [], "truncated": False}, None
            if "/actions/workflows/" in path:
                return 200, {"total_count": 0, "workflow_runs": []}, None
            return 404, {}, None
        return 404, "", None

    def github(self, method, path, body=None, token=None):
        st, d, _ = self.request(method, "https://api.github.com/" + path.lstrip("/"), None, body)
        return st, d


import unittest.mock  # noqa: E402


class LockCheck(unittest.TestCase):
    LOCK = ("lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    devDependencies:\n      pkg:\n        specifier: 1.0.1\n"
            "\npackages:\n\n  pkg@1.0.1:\n    resolution: {integrity: sha512-x}\n\n  '@scope/ok@2.0.0':\n"
            "    resolution: {integrity: sha512-y}\n")

    class Net:
        def __init__(self, up=True):
            self.up = up

        def request(self, method, url, headers=None, body=None, etag=None):
            if not self.up:
                return 0, "unreachable", None
            if url.endswith("/querybatch"):
                return 200, {"results": [{"vulns": [{"id": "MAL-2026-9"}]} if q["package"]["name"] == "pkg" else {}
                                         for q in body["queries"]]}, None
            return 200, {"id": "MAL-2026-9", "summary": "Malicious code in pkg"}, None

    def lockfile(self):
        path = os.path.join(tempfile.mkdtemp(), "pnpm-lock.yaml")
        with open(path, "w", encoding="utf-8") as f:
            f.write(self.LOCK)
        return path

    def test_fails_on_a_malicious_version(self):
        import lockcheck
        code, lines = lockcheck.check([self.lockfile()], self.Net())
        self.assertEqual(code, 1)
        self.assertIn("pkg@1.0.1", lines[0])

    def test_warns_when_osv_is_unreachable(self):
        import lockcheck
        code, lines = lockcheck.check([self.lockfile()], self.Net(up=False))
        self.assertEqual(code, 0)
        self.assertTrue(lines[0].startswith("::warning::"))


def sample_docs():
    """Documents the watch writes, for pipeline/test/security-watch.test.ts to parse with the
    schema itself: published (warned, paused, a whole package), lifted, withdrawn, migrated, and a
    private notice's drafts."""
    q = [("npm", "pkg", "1.0.1")]
    ev = Evidence(reg={("npm", "pkg"): summ(BAD)}, osv={("npm", "pkg", "1.0.1"): [mal()]}, queried=q)
    out = [run(empty_doc(), ev, {("npm", "pkg"): [runs()]})[0],
           run(empty_doc(), ev, {("npm", "pkg"): [Usage("bundled", "npm", "pkg", plugin=plugin(1), version="1.0.1",
                                                        released=ago(1), plugin_version="2.3.0")]})[0]]
    quarantined = Evidence(reg={("pypi", "pkg"): summ({}, status="quarantined")}, queried=[])
    out.append(run(empty_doc(), quarantined, {("pypi", "pkg"): [runs(1, "pypi")]})[0])
    s = summ({"1.0.0": ago(days=40), "1.0.2": ago(50)}, removed={"1.0.1": {"removedAt": ago(70), "at": ago(81)}})
    lifted = Evidence(reg={("npm", "pkg"): s}, sd={("npm", "pkg", "1.0.2"): verdict("clean")},
                      queried=[("npm", "pkg", "1.0.1"), ("npm", "pkg", "1.0.2")])
    out.append(run(open_alert(), lifted, {("npm", "pkg"): [runs()]})[0])
    gone = Evidence(reg={("npm", "pkg"): summ(BAD)}, osv={("npm", "pkg", "1.0.1"): [mal(withdrawn=ago(1))]}, queried=q)
    w = run(open_alert(), gone, {("npm", "pkg"): [runs()]})[0]
    w["dismissed"] = [{"addon": "p1@example.org", "ecosystem": "npm", "package": "pkg", "versions": ["1.0.1"], "at": ago(1)}]
    out.append(w)
    real = watch.read_json(os.path.join(ROOT, "data", "advisories.json"))
    decide.migrate_steps(real)
    out.append(real)
    # a private notice's drafts, as the owner's yes would publish them
    unsure = run(empty_doc(), ev, {("npm", "pkg"): [Usage("bundled", "npm", "pkg", plugin=plugin(1), released=ago(1))]})
    out.append(dict(empty_doc(), advisories=unsure[2][0]["drafts"]))
    return out


if __name__ == "__main__":
    if sys.argv[1:] == ["--samples"]:
        print(json.dumps(sample_docs()))
    else:
        unittest.main()
