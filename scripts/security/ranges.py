"""Version ranges, as npm and pip read them: does a declared range let an install get this version?

satisfies(eco, range, version) -> True, False, or None when the range can't be read here (a git URL,
an alias, a dist-tag other than latest, an unknown operator). None is never taken as "affected":
the caller sends the case to a private issue instead.

npm follows node-semver (||, hyphen ranges, ^, ~, x-ranges, comparators; a prerelease only
matches a comparator on the same major.minor.patch that has one). PyPI follows PEP 440 (~=, ==,
!=, <=, >=, <, >, ===, ==1.2.*; prereleases only when a specifier names one, as pip does).
"""

import re

# ---------- npm ----------

_SEMVER = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$")
_PARTIAL = re.compile(r"^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$")


def npm_parse(v):
    """(major, minor, patch, prerelease tuple) or None."""
    m = _SEMVER.match(v.strip())
    if not m:
        return None
    pre = tuple(int(p) if p.isdigit() else p for p in m.group(4).split(".")) if m.group(4) else ()
    return int(m.group(1)), int(m.group(2)), int(m.group(3)), pre


def _pre_key(pre):
    # A version without prerelease sorts after one with; numeric identifiers before alphanumeric.
    if not pre:
        return (1,)
    return (0, tuple((0, p, "") if isinstance(p, int) else (1, 0, p) for p in pre))


def npm_key(v):
    p = npm_parse(v) if isinstance(v, str) else v
    return (p[0], p[1], p[2], _pre_key(p[3]))


def _cmp_ok(op, ver, ref):
    a, b = npm_key(ver), npm_key(ref)
    return {"<": a < b, "<=": a <= b, ">": a > b, ">=": a >= b, "=": a == b}[op]


def _desugar(token):
    """One range token -> [(op, (maj, min, pat, pre))], or None if unreadable."""
    m = re.match(r"^(\^|~>?|<=|>=|<|>|=)?\s*(.*)$", token)
    op, rest = m.group(1) or "", m.group(2)
    p = _PARTIAL.match(rest)
    if not p:
        return None
    wild = lambda s: s is None or s in ("x", "X", "*")
    M, mi, pa = p.group(1), p.group(2), p.group(3)
    pre = tuple(int(x) if x.isdigit() else x for x in p.group(4).split(".")) if p.group(4) else ()
    if wild(M):
        return [] if op in ("", "=", ">=", "<=", "^", "~", "~>") else ([(">=", (0, 0, 0, ()))] if op == ">" else [("<", (0, 0, 0, ()))])
    M = int(M)
    if wild(mi):
        lo, hi = (M, 0, 0, ()), (M + 1, 0, 0, (0,))
        return {"": [(">=", lo), ("<", hi)], "=": [(">=", lo), ("<", hi)], "^": [(">=", lo), ("<", hi)],
                "~": [(">=", lo), ("<", hi)], "~>": [(">=", lo), ("<", hi)], ">=": [(">=", lo)],
                ">": [(">=", (M + 1, 0, 0, ()))], "<": [("<", (M, 0, 0, (0,)))], "<=": [("<", hi)]}[op]
    mi = int(mi)
    if wild(pa):
        lo, hi = (M, mi, 0, ()), (M, mi + 1, 0, (0,))
        if op == "^":
            hi = (M + 1, 0, 0, (0,)) if M > 0 else (0, mi + 1, 0, (0,))
        return {"": [(">=", lo), ("<", hi)], "=": [(">=", lo), ("<", hi)], "^": [(">=", lo), ("<", hi)],
                "~": [(">=", lo), ("<", hi)], "~>": [(">=", lo), ("<", hi)], ">=": [(">=", lo)],
                ">": [(">=", (M, mi + 1, 0, ()))], "<": [("<", (M, mi, 0, (0,)))], "<=": [("<", hi)]}[op]
    v = (M, mi, int(pa), pre)
    if op == "^":
        hi = (M + 1, 0, 0, (0,)) if M > 0 else (0, mi + 1, 0, (0,)) if mi > 0 else (0, 0, int(pa) + 1, (0,))
        return [(">=", v), ("<", hi)]
    if op in ("~", "~>"):
        return [(">=", v), ("<", (M, mi + 1, 0, (0,)))]
    return [(op or "=", v)]


def _npm_set(comparators, version):
    ver = npm_parse(version)
    for op, ref in comparators:
        if not _cmp_ok(op, ver, ref):
            return False
    if ver[3]:  # a prerelease needs a comparator with a prerelease on the same tuple
        return any(ref[3] and ref[:3] == ver[:3] and ref[3] != (0,) for _, ref in comparators)
    return True


def npm_satisfies(rng, version):
    if npm_parse(version) is None:
        return None
    rng = (rng or "").strip()
    if rng in ("", "*", "latest", "x", "X"):
        return not npm_parse(version)[3]
    if re.search(r"[:/#]|^npm:|^file:|^git|^link:|^workspace:", rng):
        return None  # URLs, aliases, paths: not a version range
    out = False
    for part in rng.split("||"):
        part = part.strip()
        hy = re.match(r"^(\S+)\s+-\s+(\S+)$", part)
        if hy:
            lo, hi = _desugar(hy.group(1)), _desugar(hy.group(2))
            if lo is None or hi is None:
                return None
            # lower bound inclusive; an upper bound partial excludes the next one up
            upper = [] if not hi else [("<=", hi[0][1])] if len(hi) == 1 else [hi[1]]
            comps = [(">=", c[1]) for c in lo[:1]] + upper
        else:
            comps = []
            for tok in re.findall(r"(?:\^|~>?|<=|>=|<|>|=)?\s*[^\s<>=^~]+", part):
                d = _desugar(tok.replace(" ", ""))
                if d is None:
                    return None
                comps += d
        if _npm_set(comps, version):
            out = True
    return out


# ---------- PyPI (PEP 440) ----------

_PEP440 = re.compile(
    r"^\s*v?(?:(?P<epoch>\d+)!)?(?P<release>\d+(?:\.\d+)*)"
    r"(?:[-_.]?(?P<pre_l>a|b|c|rc|alpha|beta|pre|preview)[-_.]?(?P<pre_n>\d+)?)?"
    r"(?:-(?P<post_n1>\d+)|[-_.]?(?P<post_l>post|rev|r)[-_.]?(?P<post_n2>\d+)?)?"
    r"(?:[-_.]?(?P<dev_l>dev)[-_.]?(?P<dev_n>\d+)?)?"
    r"(?:\+(?P<local>[a-z0-9]+(?:[-_.][a-z0-9]+)*))?\s*$", re.I)


def pep440_parse(v):
    m = _PEP440.match(v or "")
    if not m:
        return None
    rel = tuple(int(x) for x in m.group("release").split("."))
    pre = None
    if m.group("pre_l"):
        l = m.group("pre_l").lower()
        pre = ({"alpha": "a", "beta": "b", "c": "rc", "pre": "rc", "preview": "rc"}.get(l, l), int(m.group("pre_n") or 0))
    post = None
    if m.group("post_n1") or m.group("post_l"):
        post = int(m.group("post_n1") or m.group("post_n2") or 0)
    dev = int(m.group("dev_n") or 0) if m.group("dev_l") else None
    return {"epoch": int(m.group("epoch") or 0), "release": rel, "pre": pre, "post": post, "dev": dev}


def pep440_key(v):
    p = pep440_parse(v) if isinstance(v, str) else v
    rel = p["release"]
    while len(rel) > 1 and rel[-1] == 0:
        rel = rel[:-1]
    # dev before pre before final before post
    if p["pre"] is None and p["post"] is None and p["dev"] is not None:
        pre = (-1, "", 0)
    elif p["pre"] is None:
        pre = (1, "", 0)
    else:
        pre = (0, p["pre"][0], p["pre"][1])
    post = (-1,) if p["post"] is None else (0, p["post"])
    dev = (1,) if p["dev"] is None else (0, p["dev"])
    return (p["epoch"], rel, pre, post, dev)


def _is_pre(p):
    return p["pre"] is not None or p["dev"] is not None


def _spec_ok(op, ref, ver, vp):
    if op == "===":
        return ref.strip().lower() == ver.strip().lower()
    if op in ("==", "!=") and ref.endswith(".*"):
        rp = pep440_parse(ref[:-2])
        if rp is None:
            return None
        n = len(rp["release"])
        rel = (vp["release"] + (0,) * n)[:n]
        hit = vp["epoch"] == rp["epoch"] and rel == rp["release"]
        return hit if op == "==" else not hit
    rp = pep440_parse(ref)
    if rp is None:
        return None
    a = pep440_key(dict(vp, local=None))
    b = pep440_key(rp)
    if op == "~=":
        if len(rp["release"]) < 2:
            return None
        prefix = rp["release"][:-1]
        return a >= b and vp["epoch"] == rp["epoch"] and vp["release"][:len(prefix)] == prefix
    return {"==": a == b, "!=": a != b, "<=": a <= b, ">=": a >= b,
            "<": a < b and not (_is_pre(vp) and not _is_pre(rp) and vp["release"] == rp["release"]),
            ">": a > b and not (vp["post"] is not None and rp["post"] is None and vp["release"] == rp["release"])}[op]


def pypi_satisfies(spec, version):
    vp = pep440_parse(version)
    if vp is None:
        return None
    spec = (spec or "").strip().strip("()")
    parts = [s.strip() for s in spec.split(",") if s.strip()]
    if not parts:
        return not _is_pre(vp)
    mentions_pre = False
    for s in parts:
        m = re.match(r"^(===|~=|==|!=|<=|>=|<|>)\s*(\S+)$", s)
        if not m:
            return None
        ok = _spec_ok(m.group(1), m.group(2), version, vp)
        if ok is None:
            return None
        if not ok:
            return False
        rp = pep440_parse(m.group(2).rstrip(".*")) if not m.group(2).endswith(".*") else None
        mentions_pre = mentions_pre or bool(rp and _is_pre(rp))
    return mentions_pre or not _is_pre(vp)


def split_requirement(req):
    """'name[extra] (>=1, <2); marker' -> (name, spec, marker) or None."""
    m = re.match(r"^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?\s*(\([^)]*\)|[^;@]*)?\s*(@[^;]*)?\s*(?:;\s*(.*))?$", req or "")
    if not m:
        return None
    if m.group(4):
        return m.group(1), "@", (m.group(5) or "").strip()  # a direct URL: not a range
    return m.group(1), (m.group(3) or "").strip().strip("()").strip(), (m.group(5) or "").strip()


def satisfies(eco, rng, version):
    return npm_satisfies(rng, version) if eco == "npm" else pypi_satisfies(rng, version)


def vkey(eco, v):
    """Sort key for a registry version; unparseable versions sort first."""
    if eco == "npm":
        p = npm_parse(v)
        return (1, npm_key(p)) if p else (0, (v,))
    p = pep440_parse(v)
    return (1, pep440_key(p)) if p else (0, (v,))
