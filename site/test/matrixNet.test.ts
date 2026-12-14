import { describe, expect, it } from "vitest";
import { Client, type Net } from "../src/lib/matrix/net.ts";
import { byDoi } from "../src/lib/matrix/resolve.ts";

const ok = (body: unknown) => ({
  status: 200,
  json: async () => body,
  headers: { get: () => null },
});
const quick = (
  answer: (
    url: string,
  ) =>
    | ReturnType<typeof ok>
    | { status: number; json: () => Promise<unknown>; headers: { get: () => null } },
  log: string[] = [],
): Net => ({
  now: () => Date.now(),
  sleep: async () => {},
  fetch: async (url) => {
    log.push(url);
    return answer(url);
  },
});

describe("the lookup client", () => {
  it("after Cancel, nothing goes out until the stop is ended; then lookups work again", async () => {
    const log: string[] = [];
    const c = new Client(quick(() => ok({}), log));
    c.cancel();
    expect((await c.get("https://api.crossref.org/works/x", "Crossref:work")).kind).toBe(
      "cancelled",
    );
    expect(log).toHaveLength(0);
    c.resume();
    expect((await c.get("https://api.crossref.org/works/x", "Crossref:work")).kind).toBe("ok");
    expect(log).toHaveLength(1);
  });

  it("Cancel cuts a backoff wait short", async () => {
    let release: () => void = () => {};
    const net: Net = {
      now: () => Date.now(),
      // A wait that only ends when released: a real 8 second backoff stands in for it.
      sleep: () =>
        new Promise<void>((r) => {
          release = r;
        }),
      fetch: async () => ({ status: 503, json: async () => ({}), headers: { get: () => null } }),
    };
    const c = new Client(net);
    const p = c.get("https://api.crossref.org/works/x", "Crossref:work");
    await new Promise((r) => setTimeout(r, 20));
    c.cancel();
    const r = await Promise.race([p, new Promise((res) => setTimeout(() => res("hung"), 500))]);
    release();
    expect(r).toEqual({ kind: "cancelled" });
  });

  it("an arXiv DOI asks DataCite first, so Crossref being down doesn't hide it", async () => {
    const log: string[] = [];
    const datacite = ok({
      data: {
        attributes: {
          doi: "10.48550/arxiv.1706.03762",
          titles: [{ title: "Attention is all you need" }],
          creators: [{ familyName: "Vaswani", givenName: "A" }],
          publicationYear: 2017,
          types: { resourceTypeGeneral: "Preprint" },
        },
      },
    });
    const down = { status: 503, json: async () => ({}), headers: { get: () => null } };
    const c = new Client(quick((u) => (u.includes("datacite") ? datacite : down), log));
    const got = await byDoi("10.48550/arxiv.1706.03762", c);
    expect("rec" in got).toBe(true);
    expect(log[0]).toContain("datacite");
  });
});
