import { type DiskCache, errorText, fetchWithRetry, type RetryHooks, sleep } from "./http.ts";

const API = "https://api.github.com";

export interface RestResponse<T> {
  status: number;
  data: T | null;
  link: string | null;
  rateRemaining: number | null;
  rateReset: number | null;
  /** Why the body of a 200 couldn't be read (data is then null): cut off, timed out, not JSON. */
  unreadable?: string;
}

interface CachedRest {
  etag: string;
  status: number;
  data: unknown;
  link: string | null;
}

type SearchKind = "repositories" | "code";

/** One page of search results, and why it may be short. */
export interface SearchAnswer<T> {
  total: number;
  items: T[];
  /**
   * Set when GitHub's answer, after retrying, failed or came back partial: results it has are
   * missing. Absent when the answer is whole.
   */
  failed?: string;
}

interface SearchBody<T> {
  total_count: number;
  incomplete_results?: boolean;
  items: T[];
}

/** Each search attempt gets this long, reading the body included; GitHub answers in seconds. */
const SEARCH_TIMEOUT_MS = 60_000;
/** GitHub's advice for a secondary rate limit that names no wait: at least a minute. */
const SEARCH_RETRY_WAIT_MS = 60_000;
/** Tries per search page; each is a full fetchWithRetry round. */
const SEARCH_TRIES = 2;
/**
 * Time a run may spend on failed searches before it stops retrying them, so a bad day on GitHub's
 * side can't push the census past its time limit.
 */
const SEARCH_RETRY_BUDGET_MS = 10 * 60_000;

const restUrl = (path: string) => (path.startsWith("http") ? path : `${API}${path}`);

/**
 * The last successful answer to a REST GET, from the cache and without a request: what an offline
 * rebuild, or a run that skipped the call, can still read. Null when nothing is cached.
 */
export async function cachedRest<T>(cache: DiskCache, path: string): Promise<T | null> {
  const cached = await cache.get<CachedRest>(`rest:${restUrl(path)}`);
  return cached?.status === 200 ? ((cached.data as T | null) ?? null) : null;
}

export class GitHub {
  /** When each search family may be called again, from GitHub's x-ratelimit-* headers. */
  private searchBlockedUntil: Record<SearchKind, number> = { repositories: 0, code: 0 };
  /** What's left of SEARCH_RETRY_BUDGET_MS. */
  private searchRetryBudgetMs = SEARCH_RETRY_BUDGET_MS;

  constructor(
    private readonly token: string,
    private readonly userAgent: string,
    private readonly cache: DiskCache,
  ) {}

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      authorization: `Bearer ${this.token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": this.userAgent,
      ...extra,
    };
  }

  /**
   * GET with ETag revalidation. A 304 is served from the cache and doesn't count against the
   * rate limit, so re-running the census is nearly free.
   */
  async rest<T>(
    path: string,
    hooks: RetryHooks & { retries?: number } = {},
  ): Promise<RestResponse<T>> {
    const url = restUrl(path);
    const cached = await this.cache.get<CachedRest>(`rest:${url}`);
    const res = await fetchWithRetry(
      url,
      { headers: this.headers(cached ? { "if-none-match": cached.etag } : {}) },
      hooks.retries,
      hooks,
    );
    const remaining = res.headers.get("x-ratelimit-remaining");
    const reset = res.headers.get("x-ratelimit-reset");
    const rate = {
      rateRemaining: remaining === null ? null : Number(remaining),
      rateReset: reset === null ? null : Number(reset),
    };
    if (res.status === 304 && cached) {
      return { status: cached.status, data: cached.data as T, link: cached.link, ...rate };
    }
    const link = res.headers.get("link");
    let data: T | null = null;
    let unreadable: string | undefined;
    if (res.status !== 204) {
      try {
        data = (await res.json()) as T;
      } catch (error) {
        unreadable = errorText(error);
      }
    }
    const etag = res.headers.get("etag");
    // An answer whose body couldn't be read isn't cached: a 304 would serve its null for good.
    if (etag && res.ok && unreadable === undefined) {
      await this.cache.set<CachedRest>(`rest:${url}`, { etag, status: res.status, data, link });
    }
    return {
      status: res.status,
      data,
      link,
      ...rate,
      ...(res.ok && unreadable ? { unreadable } : {}),
    };
  }

  /** Follows `rel="next"` links until exhausted or `maxPages` is reached. */
  async restPaginate<T>(path: string, maxPages = 100): Promise<T[]> {
    const out: T[] = [];
    let url: string | null = path.includes("?") ? `${path}&per_page=100` : `${path}?per_page=100`;
    for (let page = 0; url && page < maxPages; page++) {
      const res: RestResponse<T[]> = await this.rest<T[]>(url);
      if (res.status !== 200 || !Array.isArray(res.data)) break;
      out.push(...res.data);
      url = nextLink(res.link);
    }
    return out;
  }

  /**
   * Search API. Paces itself from GitHub's rate-limit headers: calls go out back to back until the
   * per-minute allowance (30 search, 10 code search) is used up, then wait for the reset.
   *
   * Never answers "no results" for a failure: an answer that failed, timed out, couldn't be read
   * or that GitHub marked incomplete is tried again after a minute, then returned with `failed`
   * set (and whatever results it had). Each failed attempt is logged with GitHub's status,
   * rate-limit headers and message.
   */
  async search<T>(
    kind: SearchKind,
    q: string,
    page: number,
    log: (msg: string) => void = () => {},
  ): Promise<SearchAnswer<T>> {
    const path = `/search/${kind}?q=${encodeURIComponent(q)}&per_page=100&page=${page}`;
    const label = `${kind} search "${q}" page ${page}`;
    const secs = (ms: number) => `${Math.round(ms / 1000)} s`;
    let partial: SearchAnswer<T> | null = null;
    for (let attempt = 1; ; attempt++) {
      const blocked = this.searchBlockedUntil[kind] - Date.now();
      if (blocked > 0) await sleep(blocked);
      const started = Date.now();
      const hooks = {
        timeoutMs: SEARCH_TIMEOUT_MS,
        // Out of retry time, a failing search gets one more try, not four.
        retries: this.searchRetryBudgetMs > 0 ? 4 : 1,
        onRetry: (why: string, wait: number) => log(`    ${label}: ${why}; again in ${secs(wait)}`),
      };
      let failed: string;
      let permanent = false;
      try {
        const res = await this.rest<SearchBody<T>>(path, hooks);
        if (res.rateRemaining === 0 && res.rateReset) {
          this.searchBlockedUntil[kind] = res.rateReset * 1000 + 1000;
        }
        const body = res.data;
        if (res.status === 200 && body && Array.isArray(body.items)) {
          const answer = { total: body.total_count ?? 0, items: body.items };
          if (!body.incomplete_results) return answer;
          failed = "GitHub marked the results incomplete (incomplete_results)";
          partial = answer;
        } else if (res.status === 200) {
          failed = `unreadable answer${res.unreadable ? ` (${res.unreadable})` : ""}`;
        } else {
          const message = (body as { message?: string } | null)?.message;
          failed = `HTTP ${res.status}${message ? `: ${message.slice(0, 200)}` : ""}`;
          // A bad query or a missing grant: trying again gets the same answer.
          permanent = res.status >= 400 && res.status < 500 && ![403, 429].includes(res.status);
        }
      } catch (error) {
        failed = errorText(error);
      }
      const spent = Date.now() - started;
      const retry = attempt < SEARCH_TRIES && !permanent && this.searchRetryBudgetMs > 0;
      log(
        `    ${label}: ${failed}, after ${secs(spent)}; ${retry ? `again in ${secs(SEARCH_RETRY_WAIT_MS)}` : "giving up"}`,
      );
      if (!retry) return { ...(partial ?? { total: 0, items: [] }), failed };
      this.searchRetryBudgetMs -= spent + SEARCH_RETRY_WAIT_MS;
      await sleep(SEARCH_RETRY_WAIT_MS);
    }
  }

  /**
   * GraphQL call, cached by query text. Returns `data` even when some aliases fail (GitHub reports
   * missing repositories as per-alias errors). Only answers whose errors are all NOT_FOUND are
   * cached: any other error means GitHub dropped part of the answer.
   *
   * An answer is reused only by the workflow run that fetched it (a re-run of a failed job keeps
   * its run id), and locally for an hour. A later run reusing it would publish GitHub as it was
   * hours before, next to fresher facts found elsewhere: a release seen at its update address, but
   * a last-release date from before it.
   */
  async graphql<T>(
    query: string,
    maxAgeMs = graphqlRunId() ? 20 * 60 * 60 * 1000 : 60 * 60 * 1000,
  ): Promise<{ data: T | null; errors: GraphqlError[] }> {
    const key = `graphql:${query}`;
    const runId = graphqlRunId();
    const cached = await this.cache.get<CachedGraphql<T>>(key, maxAgeMs);
    if (cached && (cached.runId ?? null) === runId)
      return { data: cached.data, errors: cached.errors };
    const res = await fetchWithRetry(`${API}/graphql`, {
      method: "POST",
      headers: this.headers({ "content-type": "application/json" }),
      body: JSON.stringify({ query }),
    });
    if (!res.ok) throw new Error(`GraphQL HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const body = (await res.json()) as { data: T | null; errors?: GraphqlError[] };
    const result = { data: body.data, errors: body.errors ?? [] };
    if (body.data && partialErrors(result.errors).length === 0)
      await this.cache.set<CachedGraphql<T>>(key, { ...result, runId });
    return result;
  }
}

interface CachedGraphql<T> {
  data: T | null;
  errors: GraphqlError[];
  /** The workflow run that fetched it; null outside Actions. Absent in entries from before. */
  runId?: string | null;
}

/** The current GitHub Actions run, read per call so tests can set it. */
const graphqlRunId = (): string | null => process.env.GITHUB_RUN_ID || null;

export interface GraphqlError {
  message: string;
  type?: string;
  path?: (string | number)[];
}

/**
 * Errors that mean part of the answer is missing, as opposed to NOT_FOUND for a deleted or private
 * repository. An oversized query gets RESOURCE_LIMITS_EXCEEDED and nulls in place of the fields
 * GitHub dropped, which would otherwise read as "this release has no files".
 */
export const partialErrors = (errors: GraphqlError[]) =>
  errors.filter((e) => e.type !== "NOT_FOUND");

export function nextLink(link: string | null): string | null {
  return link?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null;
}

export function lastPage(link: string | null): number | null {
  const m = link?.match(/[?&]page=(\d+)[^>]*>;\s*rel="last"/);
  return m?.[1] ? Number(m[1]) : null;
}
