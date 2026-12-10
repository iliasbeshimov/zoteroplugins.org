import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface RetryHooks {
  /** Abort an attempt that takes longer than this, reading its body included, and retry it. */
  timeoutMs?: number;
  /** Told about each answer or error that is retried, and how long until the next try. */
  onRetry?: (why: string, waitMs: number) => void;
}

/**
 * fetch with retries on network errors, 5xx and rate limiting (429, or 403 with a retry-after or
 * exhausted-quota header). Waits as long as GitHub asks.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  retries = 4,
  hooks: RetryHooks = {},
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      const signal = hooks.timeoutMs ? AbortSignal.timeout(hooks.timeoutMs) : init.signal;
      res = await fetch(url, { ...init, signal });
    } catch (error) {
      if (attempt >= retries) throw error;
      const wait = 1000 * 2 ** attempt;
      hooks.onRetry?.(errorText(error), wait);
      await sleep(wait);
      continue;
    }
    const limited =
      res.status === 429 ||
      (res.status === 403 &&
        (res.headers.has("retry-after") || res.headers.get("x-ratelimit-remaining") === "0"));
    if ((limited || res.status >= 500) && attempt < retries) {
      const wait = retryDelayMs(res, attempt);
      if (hooks.onRetry) hooks.onRetry(await describeAnswer(res), wait);
      else await res.body?.cancel();
      await sleep(wait);
      continue;
    }
    return res;
  }
}

/** A failed request's error in one line, with the cause fetch hides behind "fetch failed". */
export function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause as { code?: string; message?: string } | undefined;
  const why = cause?.code ?? cause?.message;
  return `${error.name}: ${error.message}${why ? ` (${why})` : ""}`;
}

/** A failed answer in one line: its status, GitHub's rate-limit headers and its message. */
export async function describeAnswer(res: Response): Promise<string> {
  const header = (name: string) => res.headers.get(name);
  const parts = [`HTTP ${res.status}`];
  const retryAfter = header("retry-after");
  if (retryAfter !== null) parts.push(`retry-after ${retryAfter} s`);
  const remaining = header("x-ratelimit-remaining");
  if (remaining !== null) {
    const resource = header("x-ratelimit-resource");
    parts.push(
      `${remaining} of ${header("x-ratelimit-limit") ?? "?"} left${resource ? ` (${resource})` : ""}`,
    );
  }
  const body = await res.text().catch(() => "");
  let message = body;
  try {
    message = (JSON.parse(body) as { message?: string }).message ?? body;
  } catch {}
  message = message.replace(/\s+/g, " ").trim().slice(0, 200);
  return `${parts.join(", ")}${message ? `: ${message}` : ""}`;
}

function retryDelayMs(res: Response, attempt: number): number {
  const retryAfter = res.headers.get("retry-after");
  if (retryAfter) return Number(retryAfter) * 1000 + 250;
  const reset = res.headers.get("x-ratelimit-reset");
  if (res.headers.get("x-ratelimit-remaining") === "0" && reset) {
    return Math.max(0, Number(reset) * 1000 - Date.now()) + 1000;
  }
  return 1000 * 2 ** attempt;
}

/** Runs `fn` over `items` with at most `limit` in flight; results keep input order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

interface CacheRecord<T> {
  storedAt: number;
  value: T;
}

/** JSON-on-disk cache, keyed by any string (hashed to a file name). */
export class DiskCache {
  constructor(private readonly dir: string) {}

  private file(key: string): string {
    const h = createHash("sha256").update(key).digest("hex");
    return join(this.dir, h.slice(0, 2), `${h}.json`);
  }

  async get<T>(key: string, maxAgeMs = Number.POSITIVE_INFINITY): Promise<T | undefined> {
    try {
      const record = JSON.parse(await readFile(this.file(key), "utf8")) as CacheRecord<T>;
      return Date.now() - record.storedAt <= maxAgeMs ? record.value : undefined;
    } catch {
      return undefined;
    }
  }

  async set<T>(key: string, value: T): Promise<void> {
    const path = this.file(key);
    await mkdir(dirname(path), { recursive: true });
    const record: CacheRecord<T> = { storedAt: Date.now(), value };
    await writeFile(path, JSON.stringify(record));
  }
}
