import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { incompleteNote, searchCode } from "../src/census/sources.ts";
import { GitHub, type SearchAnswer } from "../src/net/github.ts";
import { DiskCache } from "../src/net/http.ts";

const newGitHub = async () =>
  new GitHub("t", "test", new DiskCache(await mkdtemp(join(tmpdir(), "search-"))));

const ok = (items: unknown[], total = items.length, extra: Record<string, unknown> = {}) =>
  Response.json({ total_count: total, incomplete_results: false, items, ...extra });
const secondaryLimit = () =>
  Response.json(
    { message: "You have exceeded a secondary rate limit. Please wait a few minutes." },
    { status: 403, headers: { "x-ratelimit-remaining": "7", "x-ratelimit-limit": "10" } },
  );

/** Answers each request with the next of `answers` (the last repeats); counts the requests. */
function answer(...answers: (() => Response | Promise<Response>)[]) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    const next = answers[Math.min(calls.length - 1, answers.length - 1)];
    return next?.() ?? new Response("no answer", { status: 599 });
  });
  return calls;
}

/**
 * Runs a call that sleeps, moving the clock on to each wait it sets until it's done (its cache
 * reads are real file I/O, so the waits appear only as it goes).
 */
async function settle<T>(p: Promise<T>): Promise<T> {
  let done = false;
  const out = p.finally(() => {
    done = true;
  });
  while (!done) await vi.advanceTimersToNextTimerAsync();
  return out;
}

describe("GitHub search: a failure never reads as no results", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("returns a whole answer as is, without logging", async () => {
    const gh = await newGitHub();
    answer(() => ok([{ full_name: "a/b" }], 1));
    const log: string[] = [];
    const r = await settle(gh.search("repositories", "zotero", 1, (m) => log.push(m)));
    expect(r).toEqual({ total: 1, items: [{ full_name: "a/b" }] });
    expect(log).toEqual([]);
  });

  it("tries a secondary rate limit again after a minute, logging GitHub's status and message", async () => {
    const gh = await newGitHub();
    const calls = answer(secondaryLimit, () => ok([{ full_name: "a/b" }]));
    const log: string[] = [];
    const r = await settle(gh.search("code", "zotero", 1, (m) => log.push(m)));
    expect(calls).toHaveLength(2);
    expect(r.failed).toBeUndefined();
    expect(r.items).toHaveLength(1);
    expect(log.join("\n")).toMatch(
      /code search "zotero" page 1: HTTP 403: You have exceeded a secondary rate limit.*again in 60 s/,
    );
  });

  it("gives up after its tries with `failed` set, not a silent zero", async () => {
    const gh = await newGitHub();
    const calls = answer(secondaryLimit);
    const log: string[] = [];
    const r: SearchAnswer<unknown> = await settle(gh.search("code", "q", 1, (m) => log.push(m)));
    expect(calls).toHaveLength(2);
    expect(r).toMatchObject({ total: 0, items: [] });
    expect(r.failed).toMatch(/^HTTP 403: You have exceeded a secondary rate limit/);
    expect(log.at(-1)).toMatch(/giving up$/);
  });

  it("keeps the results of an answer GitHub marks incomplete, and says so", async () => {
    const gh = await newGitHub();
    answer(() => ok([{ full_name: "a/b" }], 400, { incomplete_results: true }));
    const r = await settle(gh.search("code", "q", 1));
    expect(r.total).toBe(400);
    expect(r.items).toHaveLength(1);
    expect(r.failed).toMatch(/incomplete_results/);
  });

  it("takes the second try's whole answer over the first's partial one", async () => {
    const gh = await newGitHub();
    answer(
      () => ok([{ full_name: "a/b" }], 400, { incomplete_results: true }),
      () => ok([{ full_name: "a/b" }, { full_name: "c/d" }], 2),
    );
    const r = await settle(gh.search("code", "q", 1));
    expect(r).toEqual({ total: 2, items: [{ full_name: "a/b" }, { full_name: "c/d" }] });
  });

  it("counts a 200 whose body can't be read as a failure", async () => {
    const gh = await newGitHub();
    answer(() => new Response('{"total_count": 12, "items": [', { status: 200 }));
    const r = await settle(gh.search("code", "q", 1));
    expect(r.total).toBe(0);
    expect(r.failed).toMatch(/^unreadable answer \(SyntaxError: /);
  });

  it("doesn't retry a query GitHub rejects", async () => {
    const gh = await newGitHub();
    const calls = answer(() => Response.json({ message: "Validation Failed" }, { status: 422 }));
    const r = await settle(gh.search("code", "q", 1));
    expect(calls).toHaveLength(1);
    expect(r.failed).toBe("HTTP 422: Validation Failed");
  });

  it("logs each 5xx it retries, with the wait", async () => {
    const gh = await newGitHub();
    answer(
      () => new Response("Bad gateway", { status: 502 }),
      () => ok([]),
    );
    const log: string[] = [];
    const r = await settle(gh.search("code", "q", 1, (m) => log.push(m)));
    expect(r.failed).toBeUndefined();
    expect(log).toEqual(['    code search "q" page 1: HTTP 502: Bad gateway; again in 1 s']);
  });

  it("turns a network error on the last try into `failed`, not a stopped census", async () => {
    const gh = await newGitHub();
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
    });
    const r = await settle(gh.search("code", "q", 1));
    expect(calls).toHaveLength(10); // five per fetchWithRetry round, two rounds
    expect(r.failed).toBe("TypeError: fetch failed (ECONNRESET)");
  });

  it("names a timed-out attempt", async () => {
    const gh = await newGitHub();
    vi.stubGlobal("fetch", async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    const r = await settle(gh.search("code", "q", 1));
    expect(r.failed).toBe("TimeoutError: The operation was aborted due to timeout");
  });

  it("stops trying failed searches a second time once the run's retry time is spent", async () => {
    const gh = await newGitHub();
    const calls = answer(secondaryLimit);
    for (let i = 0; i < 25; i++) await settle(gh.search("code", `q${i}`, 1));
    // 10 minutes of budget at a minute's wait per retry: 10 searches tried twice, then once.
    expect(calls).toHaveLength(10 * 2 + 15);
  });

  it("still retries a 5xx four times once the retry time is spent", async () => {
    const gh = await newGitHub();
    const calls = answer(secondaryLimit);
    for (let i = 0; i < 10; i++) await settle(gh.search("code", `q${i}`, 1));
    expect(calls).toHaveLength(20);
    answer(...Array.from({ length: 4 }, () => () => new Response("", { status: 502 })), () =>
      ok([]),
    );
    const r = await settle(gh.search("code", "after", 1));
    expect(r.failed).toBeUndefined(); // the fifth answer, after four retries
  });

  it("sends no ETag for an answer whose body couldn't be read", async () => {
    const gh = await newGitHub();
    const sent: (string | null)[] = [];
    let n = 0;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push(new Headers(init.headers).get("if-none-match"));
      n++;
      return n === 1
        ? new Response("{cut off", { status: 200, headers: { etag: '"one"' } })
        : Response.json({ ok: true }, { headers: { etag: '"two"' } });
    });
    const first = await gh.rest<{ ok: boolean }>("/repos/a/b");
    expect(first.data).toBeNull();
    expect(first.unreadable).toMatch(/SyntaxError/);
    await gh.rest("/repos/a/b");
    await gh.rest("/repos/a/b");
    expect(sent).toEqual([null, null, '"two"']);
  });
});

describe("code search walk: failed requests are listed, the rest kept", () => {
  type Item = { repository: { full_name: string } };
  const item = (name: string): Item => ({ repository: { full_name: name } });

  /** A GitHub whose code search answers by size range and page. */
  const fakeGitHub = (answers: (range: string, page: number) => SearchAnswer<Item>) => {
    const asked: string[] = [];
    const gh = {
      search: async (_kind: string, q: string, page: number) => {
        const range = q.split(" ").at(-1) ?? "";
        asked.push(`${range} p${page}`);
        return answers(range, page);
      },
    } as unknown as GitHub;
    return { gh, asked };
  };

  it("lists a failed first page and keeps the other half's results", async () => {
    const { gh } = fakeGitHub((range) => {
      if (range === "size:0..384000") return { total: 1500, items: [] };
      if (range === "size:0..192000") return { total: 0, items: [], failed: "HTTP 403: limit" };
      return { total: 2, items: [item("A/One"), item("b/two")] };
    });
    const r = await searchCode(gh, "zotero-types filename:package.json");
    expect([...r.repos]).toEqual(["a/one", "b/two"]);
    expect(r.failed).toEqual(["size:0..192000 page 1: HTTP 403: limit"]);
  });

  it("doesn't list a range it split, whose halves were searched", async () => {
    const { gh, asked } = fakeGitHub((range) =>
      range === "size:0..384000"
        ? { total: 1500, items: [], failed: "GitHub marked the results incomplete" }
        : { total: 1, items: [item("a/one")] },
    );
    const r = await searchCode(gh, "q");
    expect(asked).toEqual(["size:0..384000 p1", "size:0..192000 p1", "size:192001..384000 p1"]);
    expect(r.failed).toEqual([]);
  });

  it("lists a failed later page and keeps the pages around it", async () => {
    const { gh } = fakeGitHub((_range, page) =>
      page === 2
        ? { total: 0, items: [], failed: "TimeoutError: timed out" }
        : { total: 250, items: [item(`a/p${page}`)] },
    );
    const r = await searchCode(gh, "q");
    expect([...r.repos]).toEqual(["a/p1", "a/p3"]);
    expect(r.failed).toEqual(["size:0..384000 page 2: TimeoutError: timed out"]);
  });

  it("sums up the failures by kind for the census record, without GitHub's messages", () => {
    expect(
      incompleteNote([
        "size:0..192000 page 1: HTTP 403: You have exceeded a secondary rate limit",
        "size:192001..384000 page 3: HTTP 403: limit",
        "size:0..10 page 2: TimeoutError: The operation was aborted due to timeout",
        "size:0..10 page 3: GitHub marked the results incomplete (incomplete_results)",
        "size:0..10 page 4: unreadable answer (SyntaxError: bad)",
        "size:0..10 page 5: TypeError: fetch failed (ECONNRESET)",
      ]),
    ).toBe(
      "6 search requests failed: HTTP 403 (×2), timed out, partial results, unreadable answer, network error",
    );
    expect(incompleteNote(["created:2008-01-01..2026-12-10 page 1: HTTP 502: Bad gateway"])).toBe(
      "1 search request failed: HTTP 502",
    );
  });
});
