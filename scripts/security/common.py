"""Shared pieces of the security watch: the network, times, and what the job may print.

The job runs in a public repository, so its log is public. In GitHub Actions (GITHUB_ACTIONS=true)
`say()` prints only lines from the whitelist below; everything else (package names, verdicts,
counts of findings, errors' text) goes nowhere public. Run by hand, it prints everything.
"""

import gzip, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone

UA = "zoteroplugins-security-watch (+https://zoteroplugins.org)"
PUBLIC_LOG = os.environ.get("GITHUB_ACTIONS", "").lower() == "true"
ALLOWED = (
    re.compile(r"^Checked \d+ packages \(\d+ versions\)\.$"),
    re.compile(r"^Shadow run: nothing written\.$"),
    re.compile(r"^Sources: [a-z ]+ \d+(, [a-z ]+ \d+)*\.$"),
    re.compile(r"^Seconds: [a-z]+ \d+(\.\d)?(, [a-z]+ \d+(\.\d)?)*\.$"),
    re.compile(r"^Done\.$"),
    re.compile(r"^The watch stopped early\.$"),
)


def say(line):
    """Print a line; in Actions only whitelisted ones."""
    if not PUBLIC_LOG or any(p.match(line) for p in ALLOWED):
        print(line, flush=True)


def utcnow():
    return datetime.now(timezone.utc)


def iso(dt):
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def parse_ts(s):
    if not s:
        return None
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None


def norm_pypi(name):
    """PEP 503 name normalisation."""
    return re.sub(r"[-_.]+", "-", name).lower()


def norm(eco, name):
    return norm_pypi(name) if eco == "pypi" else name


class Net:
    """HTTP with a User-Agent (Cloudflare refuses Python's default), gzip, retries and ETags."""

    def __init__(self, token=None):
        self.token = token

    def request(self, method, url, headers=None, body=None, etag=None):
        """(status, parsed JSON or text, etag). 304 when `etag` still matches; status 0 when unreachable."""
        data = json.dumps(body).encode() if body is not None else None
        h = {"user-agent": UA, "accept-encoding": "gzip", **(headers or {})}
        if data is not None:
            h.setdefault("content-type", "application/json")
        if etag:
            h["if-none-match"] = etag
        for attempt in range(3):
            req = urllib.request.Request(url, data=data, headers=h, method=method)
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    return r.status, self._parse(r.read(), r.headers), r.headers.get("etag")
            except urllib.error.HTTPError as e:
                if e.code == 304:
                    return 304, None, etag
                if e.code in (429, 500, 502, 503, 504) and attempt < 2:
                    time.sleep(3 * (attempt + 1))
                    continue
                return e.code, self._parse(e.read(), e.headers), None
            except (urllib.error.URLError, TimeoutError, OSError) as e:
                if attempt < 2:
                    time.sleep(3 * (attempt + 1))
                    continue
                return 0, str(e), None
        return 0, "unreachable", None

    @staticmethod
    def _parse(raw, headers):
        if (headers.get("content-encoding") or "").lower() == "gzip":
            raw = gzip.decompress(raw)
        text = raw.decode("utf-8", "replace")
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            return text

    def github(self, method, path, body=None, token=None):
        """GitHub's REST API: (status, JSON)."""
        tok = token or self.token
        h = {"accept": "application/vnd.github+json", "x-github-api-version": "2022-11-28"}
        if tok:
            h["authorization"] = f"Bearer {tok}"
        st, d, _ = self.request(method, "https://api.github.com/" + path.lstrip("/"), h, body)
        return st, d


def days_ago(now, n):
    return now - timedelta(days=n)


def die_quietly(exc):
    """In Actions: one whitelisted line, nothing about the error. By hand: the traceback."""
    if PUBLIC_LOG:
        say("The watch stopped early.")
    else:
        import traceback
        traceback.print_exception(type(exc), exc, exc.__traceback__, file=sys.stderr)
