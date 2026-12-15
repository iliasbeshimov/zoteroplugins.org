import { afterEach, describe, expect, it, vi } from "vitest";
import { judgeBody, onRequestPost, SHORTLIST, wordsBody } from "../functions/api/match.ts";
import { cleanQuery, mergeHits, wantsMatch } from "../src/lib/match.ts";
import { stem } from "../src/lib/search.ts";
import { buildMatchIndex, shortlist } from "../src/lib/shortlist.ts";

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

const doc = (slug: string, does: string, ask: string) => ({
  slug,
  name: slug,
  desc: `${slug} for Zotero`,
  does,
  jobs: "",
  ask,
});
// Six renamers, six translators and filler, so "rename" and "translate" are feature words.
const catalogue = [
  ...Array.from({ length: 6 }, (_, i) =>
    doc(
      `renamer${i}`,
      "Renames attachment files from metadata.",
      "rename pdf files; tidy filenames",
    ),
  ),
  ...Array.from({ length: 6 }, (_, i) =>
    doc(`translator${i}`, "Translates the selected text.", "translate papers; bilingual reading"),
  ),
  ...Array.from({ length: SHORTLIST + 20 }, (_, i) =>
    doc(`filler${i}`, `Does thing ${i} with notes.`, `thing ${i}`),
  ),
  { ...doc("bare", "", "nothing"), desc: "Only a description" },
];
const index = buildMatchIndex(catalogue);

describe("the shortlist", () => {
  it("keeps feature words that are neither rare nor everywhere, as people write them", () => {
    const words = index.words.map(([w]) => w);
    expect(words).toContain("rename");
    expect(words).toContain("translate");
    expect(words).not.toContain("nothing");
    expect(index.docs.find((d) => d.slug === "bare")).toEqual({
      slug: "bare",
      name: "bare",
      text: "Only a description",
    });
  });
  it("ranks plugins by the visitor's words and by the words the model picked", () => {
    const own = shortlist(index, "rename my files", [], 6).map((i) => index.docs[i].slug);
    expect(own.every((s) => s.startsWith("renamer"))).toBe(true);
    // No word in common with the translators: only the model's pick finds them.
    expect(shortlist(index, "understand another language", [], 6)).toEqual([]);
    const picked = shortlist(
      index,
      "understand another language",
      [[stem("translation") as string, 0.9]],
      6,
    );
    expect(picked.map((i) => index.docs[i].slug).every((s) => s.startsWith("translator"))).toBe(
      true,
    );
  });
});

const env = (over: Record<string, unknown> = {}) => ({
  TYPESAFE_API_KEY: "k",
  ASSETS: { fetch: async () => Response.json(index) },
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

/**
 * Stands in for the model: scores each feature word with `word` and each plugin with `plugin`,
 * and records the requests. `fail` names the question ("words" or "plugins") that errors.
 */
function mockModel(word: (w: string) => number, plugin: (slug: string) => number, fail = "") {
  const sent: { kind: string; need: string; keys: string[]; auth: string | null }[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const kind = body.state.plugins ? "plugins" : "words";
    const keys = Object.keys(body.questions);
    sent.push({
      kind,
      need: body.state.need,
      keys,
      auth: new Headers(init.headers).get("authorization"),
    });
    if (kind === fail) return new Response("no", { status: 500 });
    return Response.json({
      answers: Object.fromEntries(
        keys.map((k) => [
          k,
          {
            type: "noul",
            noul:
              kind === "words"
                ? word(body.questions[k].instructions.replace(/[?"]/g, ""))
                : plugin(k),
          },
        ]),
      ),
    });
  });
  return sent;
}

describe("the match function", () => {
  it("asks for the feature words, then about the shortlisted plugins only", async () => {
    const sent = mockModel(
      (w) => (w === "translate" ? 0.9 : 0.05),
      (s) => (s === "translator2" ? 0.954 : s === "translator4" ? 0.61 : 0.2),
    );
    const r = await post("  understand another\nlanguage ");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      status: "ok",
      matches: [
        ["translator2", 0.95],
        ["translator4", 0.61],
      ],
      partial: false,
    });
    expect(sent.map((x) => x.kind)).toEqual(["words", "plugins"]);
    expect(sent[0].need).toBe("understand another language");
    expect(sent[0].auth).toBe("Bearer k");
    expect(sent[0].keys).toHaveLength(index.words.length);
    expect(sent[1].keys.sort()).toEqual(Array.from({ length: 6 }, (_, i) => `translator${i}`));
  });

  it("never reads more than the shortlist", async () => {
    const sent = mockModel(
      () => 0.05,
      () => 0.2,
    );
    await post("something to do with my notes");
    expect(sent[1].keys).toHaveLength(SHORTLIST);
  });

  it("sends the summary, and the start of the description beside it", () => {
    const body = judgeBody("need", [
      index.docs[0],
      index.docs.find((d) => d.slug === "bare") as never,
    ]);
    expect(body.state.plugins.renamer0).toEqual({
      name: "renamer0",
      does: "Renames attachment files from metadata.",
      description: "renamer0 for Zotero",
    });
    expect(body.state.plugins.bare).toEqual({ name: "bare", does: "Only a description" });
    expect(wordsBody("need", [["rename", "renam"]]).questions).toEqual({
      w0: { type: "noul", instructions: '"rename"?' },
    });
  });

  it("refuses other origins, short or oversized queries, and is off without the key", async () => {
    mockModel(
      () => 0.9,
      () => 0.9,
    );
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

  it("falls back to the visitor's own words when the word question fails, and errors when the plugin question does", async () => {
    mockModel(
      () => 0.9,
      (s) => (s === "renamer1" ? 0.9 : 0.1),
      "words",
    );
    const partial = await post("rename my pdf files");
    expect(await partial.json()).toEqual({
      status: "ok",
      matches: [["renamer1", 0.9]],
      partial: true,
    });
    mockModel(
      () => 0.9,
      () => 0.9,
      "plugins",
    );
    expect((await post("rename my pdf files")).status).toBe(502);
  });

  it("stops asking the model once the day's allowance is used", async () => {
    const sent = mockModel(
      () => 0.1,
      () => 0.9,
    );
    const store = new Map<string, string>();
    const kv = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => void store.set(k, v),
    };
    const e = env({ MATCH_KV: kv, MATCH_DAILY_CAP: "2" });
    expect((await post("rename my files please", e)).status).toBe(200);
    expect((await post("translate my papers please", e)).status).toBe(200);
    expect((await post("third need in words", e)).status).toBe(429);
    expect(sent).toHaveLength(4);
  });
});
