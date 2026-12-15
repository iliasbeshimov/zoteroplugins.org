import { afterEach, describe, expect, it, vi } from "vitest";
import { buildBody, CHUNK, onRequestPost } from "../functions/api/match.ts";
import { cleanQuery, mergeHits, wantsMatch } from "../src/lib/match.ts";

afterEach(() => vi.unstubAllGlobals());

describe("which searches are put to the model", () => {
  it("leaves names and one or two feature words to the keyword search", () => {
    for (const q of ["zotfile", "Better BibTeX", "translate PDFs", "cite in Word", "ab"])
      expect(wantsMatch(q, 5), q).toBe(false);
  });
  it("asks about a sentence, or about anything the keyword search found nothing for", () => {
    expect(wantsMatch("my PDFs have random file names", 12)).toBe(true);
    expect(wantsMatch("chat with my papers", 30)).toBe(true);
    expect(wantsMatch("知网下载的中文文献没有元数据，怎么自动补全？", 0)).toBe(true);
    expect(wantsMatch("notion", 0)).toBe(true);
  });
  it("never asks about a pasted link or repository", () => {
    expect(
      wantsMatch("https://github.com/retorquere/zotero-better-bibtex/releases/latest", 0),
    ).toBe(false);
    expect(wantsMatch("retorquere/zotero-better-bibtex", 0)).toBe(false);
  });
  it("cleans the query to one trimmed line", () => {
    expect(cleanQuery("  my\n PDFs\u0007  are   a mess ")).toBe("my PDFs are a mess");
    expect(cleanQuery("x".repeat(500))).toHaveLength(300);
    expect(cleanQuery(42)).toBe("");
  });
});

describe("folding the model's picks into the keyword hits", () => {
  const keyword = [
    { slug: "obsidian-zot", score: 9 },
    { slug: "notero", score: 4 },
    { slug: "zotlit", score: 2 },
  ];
  it("puts the picks first, surest first, and keeps the other keyword hits in order", () => {
    const merged = mergeHits(keyword, [
      ["zotero2notion", 0.72],
      ["notero", 0.96],
    ]);
    expect(merged.map((h) => h.slug)).toEqual([
      "notero",
      "zotero2notion",
      "obsidian-zot",
      "zotlit",
    ]);
  });
  it("gives equally sure picks the same score, so downloads decide", () => {
    const [a, b] = mergeHits(keyword, [
      ["a", 0.96],
      ["b", 0.97],
    ]);
    expect(a.score).toBe(b.score);
  });
  it("works when the keyword search found nothing", () => {
    expect(mergeHits(null, [["jasminum", 0.93]]).map((h) => h.slug)).toEqual(["jasminum"]);
    expect(mergeHits([], [])).toEqual([]);
  });
});

const docs = Array.from({ length: CHUNK + 10 }, (_, i) => ({
  slug: `p${i}`,
  name: `Plugin ${i}`,
  desc: `Description ${i}`,
  does: i === 3 ? "" : `Does thing ${i}.`,
}));
const env = (over: Record<string, unknown> = {}) => ({
  TYPESAFE_API_KEY: "k",
  ASSETS: { fetch: async () => Response.json(docs) },
  ...over,
});
const post = (
  q: unknown,
  e: Record<string, unknown> = env(),
  origin = "https://zoteroplugins.org",
) =>
  onRequestPost({
    request: new Request("https://zoteroplugins.org/api/match", {
      method: "POST",
      headers: origin ? { origin } : {},
      body: JSON.stringify({ q }),
    }),
    env: e as never,
  });

/** Stands in for the model: answers every question with `p`, and records the requests. */
function mockModel(p: (slug: string) => number, fail = 0) {
  const sent: { need: string; slugs: string[]; auth: string | null }[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push({
      need: body.state.need,
      slugs: Object.keys(body.questions),
      auth: new Headers(init.headers).get("authorization"),
    });
    if (sent.length <= fail) return new Response("no", { status: 500 });
    return Response.json({
      answers: Object.fromEntries(
        Object.keys(body.questions).map((s) => [s, { type: "noul", noul: p(s) }]),
      ),
    });
  });
  return sent;
}

describe("the match function", () => {
  it("asks about every plugin in batches and returns the ones the model is at least half sure of", async () => {
    const sent = mockModel((s) => (s === "p7" ? 0.954 : s === `p${CHUNK + 2}` ? 0.61 : 0.2));
    const r = await post("  my PDFs have\nrandom file names ");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      status: "ok",
      matches: [
        ["p7", 0.95],
        [`p${CHUNK + 2}`, 0.61],
      ],
      partial: false,
    });
    expect(sent).toHaveLength(2);
    expect(sent[0].need).toBe("my PDFs have random file names");
    expect(sent[0].auth).toBe("Bearer k");
    expect(sent.flatMap((x) => x.slugs)).toHaveLength(docs.length);
  });

  it("sends the summary, or the start of the description when there is none", () => {
    const body = buildBody("need", [docs[2], docs[3]]);
    expect(body.state.plugins.p2).toEqual({
      name: "Plugin 2",
      does: "Does thing 2.",
      description: "Description 2",
    });
    expect(body.state.plugins.p3).toEqual({ name: "Plugin 3", does: "Description 3" });
  });

  it("refuses other origins, short or oversized queries, and is off without the key", async () => {
    mockModel(() => 0.9);
    expect((await post("my PDFs have random names", env(), "https://evil.example")).status).toBe(
      403,
    );
    expect((await post("my PDFs have random names", env(), "")).status).toBe(403);
    expect((await post("ab")).status).toBe(400);
    expect((await post("x".repeat(601))).status).toBe(400);
    expect((await post(42)).status).toBe(400);
    const off = await post("my PDFs have random names", env({ TYPESAFE_API_KEY: undefined }));
    expect(off.status).toBe(503);
    expect(await off.json()).toEqual({ status: "off" });
  });

  it("returns what it has when a batch fails, marked partial, and an error when most fail", async () => {
    mockModel(() => 0.9, 1);
    const partial = await post("my PDFs have random names");
    expect(((await partial.json()) as { partial: boolean }).partial).toBe(true);
    mockModel(() => 0.9, 2);
    expect((await post("my PDFs have random names")).status).toBe(502);
  });

  it("stops asking the model once the day's allowance is used", async () => {
    const sent = mockModel(() => 0.9);
    const store = new Map<string, string>();
    const kv = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => void store.set(k, v),
    };
    const e = env({ MATCH_KV: kv, MATCH_DAILY_CAP: "2" });
    expect((await post("first need in words", e)).status).toBe(200);
    expect((await post("second need in words", e)).status).toBe(200);
    const third = await post("third need in words", e);
    expect(third.status).toBe(429);
    expect(sent).toHaveLength(4);
  });
});
