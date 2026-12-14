/**
 * The page's one polite client: requests go out one at a time, spaced for each service, with a
 * timeout, and a refused or failed request is retried after 2, 4 and 8 seconds. A failure is never
 * a "not found": only a clean 404 is.
 */

export type Service = "Crossref" | "DataCite" | "OpenAlex";
export type Health = "ok" | "limited" | "down" | "budget";

export interface Net {
  fetch: (url: string, init: { signal: AbortSignal }) => Promise<NetResponse>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export interface NetResponse {
  status: number;
  json: () => Promise<unknown>;
  headers: { get: (name: string) => string | null };
}

export type Reply =
  | { kind: "ok"; json: unknown }
  | { kind: "notfound" }
  | { kind: "failed"; why: "limited" | "down" | "budget" }
  | { kind: "cancelled" };

export const TIMEOUT_MS = 15_000;
export const BACKOFF_MS = [2000, 4000, 8000] as const;
/** The least time between two requests to one service. */
export const GAP_MS: Record<string, number> = {
  "Crossref:work": 500,
  "Crossref:search": 1000,
  "DataCite:work": 500,
  "OpenAlex:batch": 250,
};

export const browserNet = (): Net => ({
  fetch: (url, init) =>
    fetch(url, { signal: init.signal, credentials: "omit", referrerPolicy: "no-referrer" }),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
});

export class Client {
  /** The worst thing each service did during this run. */
  health: Record<Service, Health> = { Crossref: "ok", DataCite: "ok", OpenAlex: "ok" };
  private last = new Map<string, number>();
  private stopped = false;
  private ctl: AbortController | null = null;
  requests = 0;

  private net: Net;
  private stop!: Promise<void>;
  private wake: () => void = () => {};

  constructor(net: Net) {
    this.net = net;
    this.arm();
  }

  private arm() {
    this.stop = new Promise<void>((r) => {
      this.wake = r;
    });
  }

  /** A wait that Cancel cuts short. */
  private pause(ms: number) {
    return Promise.race([this.net.sleep(ms), this.stop]);
  }

  /** Stops the run: the request in flight is dropped and every later call returns "cancelled". */
  cancel() {
    this.stopped = true;
    this.ctl?.abort();
    this.wake();
  }

  /** Ends a stop: lookups the visitor starts by hand (a picker, a DOI box) go out again. */
  resume() {
    if (!this.stopped) return;
    this.stopped = false;
    this.arm();
  }

  reset() {
    this.resume();
    this.health = { Crossref: "ok", DataCite: "ok", OpenAlex: "ok" };
  }

  private note(service: Service, h: Health) {
    const rank = { ok: 0, limited: 1, down: 2, budget: 3 };
    if (rank[h] > rank[this.health[service]]) this.health[service] = h;
  }

  /** `bucket` names the service and the kind of request ("Crossref:search"): each has its own spacing. */
  async get(url: string, bucket: string): Promise<Reply> {
    const service = bucket.split(":")[0] as Service;
    let why: "limited" | "down" = "down";
    for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
      if (this.stopped) return { kind: "cancelled" };
      if (attempt > 0) await this.pause(BACKOFF_MS[attempt - 1]);
      const wait = (this.last.get(bucket) ?? 0) + (GAP_MS[bucket] ?? 500) - this.net.now();
      if (wait > 0) await this.pause(wait);
      if (this.stopped) return { kind: "cancelled" };
      this.last.set(bucket, this.net.now());
      this.requests++;
      const ctl = new AbortController();
      this.ctl = ctl;
      const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
      try {
        const r = await this.net.fetch(url, { signal: ctl.signal });
        if (r.status === 200) {
          try {
            return { kind: "ok", json: await r.json() };
          } catch {
            why = "down";
            continue;
          }
        }
        if (r.status === 404) return { kind: "notfound" };
        if (r.status === 429) {
          if (service === "OpenAlex" && (await budgetSpent(r))) {
            this.note(service, "budget");
            return { kind: "failed", why: "budget" };
          }
          why = "limited";
          this.note(service, "limited");
          continue;
        }
        if (r.status === 401 || r.status === 403) {
          this.note(service, "limited");
          return { kind: "failed", why: "limited" };
        }
        if (r.status >= 500) {
          why = "down";
          continue;
        }
        // Any other answer (a 400 for a request we built wrong) is no proof the paper doesn't exist.
        this.note(service, "down");
        return { kind: "failed", why: "down" };
      } catch {
        // A TypeError from fetch is an offline browser or a refusal without CORS headers: never "not found".
        if (this.stopped) return { kind: "cancelled" };
        why = "down";
      } finally {
        clearTimeout(timer);
        this.ctl = null;
      }
    }
    this.note(service, why);
    return { kind: "failed", why };
  }
}

/** OpenAlex's 429 for the day's allowance, as against a burst: the message or the dollars left say so. */
async function budgetSpent(r: NetResponse): Promise<boolean> {
  const left = Number.parseFloat(r.headers.get("x-ratelimit-remaining-usd") ?? "");
  if (Number.isFinite(left) && left <= 0) return true;
  try {
    const body = (await r.json()) as { error?: string; message?: string };
    return /budget|daily|per day|credit/i.test(`${body.error ?? ""} ${body.message ?? ""}`);
  } catch {
    return false;
  }
}
