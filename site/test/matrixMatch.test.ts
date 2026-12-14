import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fold, judgeIdentifierInRef, judgeSearch } from "../src/lib/matrix/match.ts";
import { Client, type Net } from "../src/lib/matrix/net.ts";
import { fromCrossref, type Rec } from "../src/lib/matrix/records.ts";
import { fetchAbstracts, resolveEntry } from "../src/lib/matrix/resolve.ts";
import { classify } from "../src/lib/matrix/split.ts";

const DIR = new URL("./fixtures/matrix/", import.meta.url);
const NET: Record<string, { status: number; body: unknown }> = JSON.parse(
  readFileSync(new URL("net.json", DIR), "utf8"),
);

interface Case {
  id: string;
  list: string;
  style: string;
  text: string;
  truth: string | null;
  alt?: string[];
  note?: string;
}
const cases: Case[] = [
  ...JSON.parse(readFileSync(new URL("cases.json", DIR), "utf8")),
  ...JSON.parse(readFileSync(new URL("cases-manual.json", DIR), "utf8")),
  ...JSON.parse(readFileSync(new URL("cases-title.json", DIR), "utf8")),
];

/** The recorded answers, served as a browser's fetch would; an address that wasn't recorded is a network error. */
const missing: string[] = [];
const recorded = (): Net => ({
  now: () => Date.now(),
  sleep: async () => {},
  fetch: async (url) => {
    const hit = NET[url];
    if (!hit) {
      missing.push(url);
      throw new TypeError("Failed to fetch");
    }
    return { status: hit.status, json: async () => hit.body, headers: { get: () => null } };
  },
});

describe("the matcher on real reference lists", () => {
  it("never says Found for the wrong record", async () => {
    const client = new Client(recorded());
    const wrong: string[] = [];
    const tally = { found: 0, check: 0, notfound: 0, error: 0 };
    const byGroup: Record<string, typeof tally> = {};
    for (const c of cases) {
      const out = await resolveEntry(classify(c.text), client);
      byGroup[c.list] = byGroup[c.list] ?? { found: 0, check: 0, notfound: 0, error: 0 };
      const g = byGroup[c.list];
      if (out.state !== "cancelled") {
        tally[out.state]++;
        g[out.state]++;
      }
      if (out.state === "found") {
        const ok = c.truth && (out.rec.doi === c.truth || c.alt?.includes(out.rec.doi));
        if (!ok)
          wrong.push(`${c.id}: ${out.rec.doi} for ${c.text.slice(0, 80)} (truth ${c.truth})`);
      }
    }
    console.info(
      "matcher test set",
      cases.length,
      "cases",
      JSON.stringify(tally),
      JSON.stringify(byGroup),
    );
    expect(missing).toEqual([]);
    expect(wrong).toEqual([]);
    expect(tally.error).toBe(0);
    // The set is the contract: a change that moves these counts is looked at, not waved through.
    expect(cases.filter((c) => c.list === "no-doi").length).toBeGreaterThanOrEqual(30);
    expect(tally.found).toBeGreaterThanOrEqual(91);
  });

  it("a title entered alone is never Found, and the paper is offered when it is in the results", async () => {
    const client = new Client(recorded());
    let offered = 0;
    let withTruth = 0;
    for (const c of cases.filter((x) => x.list === "title-only")) {
      const out = await resolveEntry(classify(c.text), client);
      expect(out.state, c.id).not.toBe("found");
      if (c.truth) {
        withTruth++;
        if (out.candidates.some((r) => r.doi === c.truth || c.alt?.includes(r.doi))) offered++;
      }
    }
    expect(withTruth).toBeGreaterThanOrEqual(10);
    expect(offered).toBeGreaterThan(withTruth * 0.6);
  });

  it("the page's own example reference is Found, and nonsense is Not found", async () => {
    const client = new Client(recorded());
    const get = async (id: string) =>
      resolveEntry(classify((cases.find((c) => c.id === id) as Case).text), client);
    const bandura = await get("ph-bandura-apa");
    expect(bandura.state).toBe("found");
    if (bandura.state === "found") expect(bandura.rec.doi).toBe("10.1037/0033-295x.84.2.191");
    expect((await get("ph-nonsense")).state).toBe("notfound");
  });

  it("R4's cases", async () => {
    const client = new Client(recorded());
    const get = async (id: string) =>
      resolveEntry(classify((cases.find((c) => c.id === id) as Case).text), client);
    expect((await get("r4-bare-doi")).state).toBe("found");
    expect((await get("r4-doi-url")).state).toBe("found");
    expect((await get("r4-arxiv")).state).toBe("found");
    // A title on its own is never taken on trust, but the paper is offered first.
    const bare = await get("r4-title-only");
    expect(bare.state).toBe("check");
    expect(bare.candidates[0]?.doi).toBe("10.1191/1478088706qp063oa");
    expect((await get("r4-braun-apa")).state).toBe("found");
    expect((await get("r4-cyrillic")).state).toBe("found");
    expect((await get("r4-chinese")).state).toBe("found");
    // The look-alike reposts of "Attention is all you need" are never taken on trust.
    for (const id of ["r4-vaswani-no-year", "r4-vaswani-2017", "r4-vaswani-title"])
      expect((await get(id)).state).not.toBe("found");
    // A book Crossref has no record of.
    expect((await get("r4-foucault")).state).not.toBe("found");
    // A DOI that resolves to another paper, and one that doesn't exist.
    expect((await get("r4-doi-other-paper")).state).toBe("check");
    expect((await get("r4-invented-doi")).state).toBe("notfound");
    // A mistyped DOI falls back to the reference's own words and still lands on the paper.
    const mistyped = await get("r4-doi-mistyped");
    expect(mistyped.state === "found" ? mistyped.rec.doi : "").toBe("10.1191/1478088706qp063oa");
    expect(missing).toEqual([]);
  });

  it("OpenAlex fills abstracts for the DOIs Crossref gave none for", async () => {
    const url = Object.keys(NET).find((u) =>
      u.startsWith("https://api.openalex.org/works?filter=doi:"),
    ) as string;
    const dois = decodeURIComponent(url.split("filter=doi:")[1].split("&")[0]).split("|");
    const got = await fetchAbstracts(dois, new Client(recorded()));
    expect(got.size).toBeGreaterThan(0);
    for (const t of got.values()) expect(t).not.toMatch(/<[^>]+>/);
  });
});

const R = (over: Partial<Rec>): Rec => ({
  doi: "10.1/x",
  title: "Attention is all you need",
  authors: [{ family: "Vaswani", given: "A" }],
  year: 2017,
  type: "journal-article",
  container: "",
  volume: "",
  issue: "",
  pages: "",
  publisher: "",
  isbn: [],
  abstract: null,
  source: "Crossref",
  ...over,
});

describe("the acceptance rule", () => {
  const text = "Vaswani A, Shazeer N, Parmar N. Attention is all you need. NeurIPS. 2017.";
  it("Found needs title, first author and year", () => {
    expect(judgeSearch(text, "ref", [R({})]).state).toBe("found");
    expect(judgeSearch(text, "ref", [R({ year: 2010 })]).state).toBe("check");
    expect(
      judgeSearch(text, "ref", [R({ authors: [{ family: "Smith", given: "J" }] })]).state,
    ).toBe("check");
    expect(judgeSearch(text, "ref", [R({ title: "Something else entirely" })]).state).toBe(
      "notfound",
    );
  });
  it("a year one off is allowed", () => {
    expect(judgeSearch(text, "ref", [R({ year: 2018 })]).state).toBe("found");
  });
  it("no year in the text: the year can't count against a record", () => {
    expect(
      judgeSearch("Vaswani A. Attention is all you need.", "ref", [R({ year: 2001 })]).state,
    ).toBe("found");
  });
  it("reposts of one paper fold into one candidate, and a published version outranks a preprint", () => {
    const repost = (doi: string) => R({ doi, type: "posted-content", year: 2025 });
    const folded = fold([repost("10.65/a"), repost("10.65/b"), R({ doi: "10.1/pub" })], [2017]);
    expect(folded).toHaveLength(1);
    expect(folded[0].rec.doi).toBe("10.1/pub");
    expect(folded[0].versions).toHaveLength(3);
  });
  it("reposts alone are never Found, even with no year in the text", () => {
    const repost = (doi: string) => R({ doi, type: "posted-content", year: 2025 });
    const v = judgeSearch("Vaswani A, Shazeer N. Attention is all you need. NeurIPS.", "ref", [
      repost("10.65/a"),
      repost("10.65/b"),
      repost("10.65/c"),
    ]);
    expect(v.state).toBe("check");
    expect(v.candidates).toHaveLength(1);
  });
  it("two different papers that fit make it Check this", () => {
    const v = judgeSearch(text, "ref", [
      R({ doi: "10.1/a" }),
      R({
        doi: "10.1/b",
        title: "Attention is all you need",
        authors: [{ family: "Vaswani", given: "A" }],
        type: "book",
        year: 2017,
        publisher: "Other",
      }),
    ]);
    // Same title and first author: one paper in two records, so they fold.
    expect(v.state).toBe("found");
    const w = judgeSearch("Vaswani A. Attention is all you need and more. 2017", "ref", [
      R({ doi: "10.1/a", title: "Attention is all you need" }),
      R({ doi: "10.1/b", title: "Attention is all you need and more" }),
    ]);
    expect(w.state).toBe("check");
  });
  it("a record with no title words never passes", () => {
    expect(judgeSearch("Smith J. An 2017", "ref", [R({ title: "", doi: "10.1/e" })]).state).toBe(
      "notfound",
    );
    expect(
      judgeSearch("Smith J. (2017). An.", "ref", [
        R({ title: "An", authors: [{ family: "Smith", given: "J" }] }),
      ]).state,
    ).not.toBe("found");
  });
  it("a very short title is accepted only as the reference's whole title", () => {
    const rec = R({
      title: "Social learning",
      authors: [{ family: "Smith", given: "J" }],
      year: 2020,
    });
    expect(
      judgeSearch("Smith, J. (2020). Social learning in cats and dogs. Journal of Pets.", "ref", [
        rec,
      ]).state,
    ).not.toBe("found");
    expect(
      judgeSearch("Smith, J. (2020). Social learning. Journal of Pets.", "ref", [rec]).state,
    ).toBe("found");
    const one = R({ title: "Cats", authors: [{ family: "Smith", given: "J" }], year: 2020 });
    expect(judgeSearch("Smith, J. (2020). Cats. Journal of Pets.", "ref", [one]).state).not.toBe(
      "found",
    );
  });
  it("the first author has to lead the reference, not just be named in it", () => {
    const t =
      "Frenzel, A.C., Pekrun, R., and Goetz, T., 2010. Achievement emotions questionnaire for teachers.";
    const rec = R({
      title: "Achievement emotions questionnaire",
      authors: [{ family: "Pekrun", given: "R" }],
      year: 2011,
    });
    expect(judgeSearch(t, "ref", [rec]).state).toBe("check");
  });
  it("a body listed first is skipped for the first person", () => {
    const rec = R({
      title: "Systematic review of dance",
      authors: [
        { family: "Cochrane Group", given: "", org: true },
        { family: "Smith", given: "J" },
      ],
      year: 2020,
    });
    expect(judgeSearch("Smith J. Systematic review of dance. 2020.", "ref", [rec]).state).toBe(
      "found",
    );
  });
  it("a title alone is only ever offered, never Found", () => {
    expect(
      judgeSearch("Using thematic analysis in psychology", "title", [
        R({
          title: "Using thematic analysis in psychology",
          authors: [{ family: "Braun", given: "V" }],
        }),
      ]).state,
    ).toBe("check");
    expect(
      judgeSearch("Using thematic analysis", "title", [
        R({ title: "Using thematic analysis in psychology" }),
      ]).state,
    ).toBe("check");
  });
  it("types that aren't a work are skipped", () => {
    expect(
      judgeSearch(text, "ref", [R({ type: "component" }), R({ type: "peer-review" })]).state,
    ).toBe("notfound");
  });
  it("a DOI inside a reference must agree with the reference's words", () => {
    const rec = R({
      title: "Self-efficacy: toward a unifying theory of behavioral change",
      authors: [{ family: "Bandura", given: "A" }],
      year: 1977,
    });
    expect(
      judgeIdentifierInRef(
        "Bandura A. Self-efficacy: toward a unifying theory of behavioral change. 1977. 10.1037/x",
        rec,
      ).state,
    ).toBe("found");
    expect(
      judgeIdentifierInRef("Braun V. Using thematic analysis in psychology. 2006. 10.1037/x", rec)
        .state,
    ).toBe("check");
  });
  it("a DOI inside a reference also needs the first author and the year", () => {
    const rec = R({
      title: "Simulation in nursing education",
      authors: [{ family: "Smith", given: "J" }],
      year: 2015,
    });
    // The title words are all there, the author and year are someone else's.
    expect(
      judgeIdentifierInRef(
        "Jones K. (2019). Simulation in nursing education. Nurse Education Today. 10.1/x",
        rec,
      ).state,
    ).toBe("check");
    expect(
      judgeIdentifierInRef(
        "Smith J. (2015). Simulation in nursing education. Nurse Education Today. 10.1/x",
        rec,
      ).state,
    ).toBe("found");
    // A one-word title is no evidence by itself.
    const one = R({ title: "Introduction", authors: [{ family: "Lee", given: "A" }], year: 2020 });
    expect(
      judgeIdentifierInRef(
        "Kim B. (2018). Chapter titles and an introduction to the field. 10.1/y",
        one,
      ).state,
    ).toBe("check");
  });
  it("Crossref records come out as plain text", () => {
    const rec = fromCrossref({
      DOI: "10.1/Z",
      title: ["The <i>role</i> of &amp; markup &lt;b&gt;here&lt;/b&gt;"],
      author: [{ family: "O'Neil", given: "A" }],
      abstract:
        "<jats:title>Abstract</jats:title><jats:p>First <jats:italic>para</jats:italic> with enough words to count.</jats:p><jats:p>Second paragraph &amp; more words to count.</jats:p>",
      issued: { "date-parts": [[2020]] },
    });
    expect(rec?.doi).toBe("10.1/z");
    expect(rec?.title).toBe("The role of & markup here");
    expect(rec?.abstract).toBe(
      "First para with enough words to count.\nSecond paragraph & more words to count.",
    );
  });
});
