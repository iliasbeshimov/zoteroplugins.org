import { describe, expect, it } from "vitest";
import { classify, LIMITS, previewLine, splitPaste } from "../src/lib/matrix/split.ts";
import { arxivId, doiReadings, normalize, words, yearsIn } from "../src/lib/matrix/text.ts";

const texts = (s: string) => splitPaste(s).entries.map((e) => e.text);

describe("splitter", () => {
  it("one reference per line", () => {
    const t = texts(
      "Braun, V., & Clarke, V. (2006). Using thematic analysis in psychology. Qualitative Research in Psychology, 3(2), 77-101.\nBandura, A. (1977). Self-efficacy: toward a unifying theory of behavioral change. Psychological Review, 84(2), 191-215.",
    );
    expect(t).toHaveLength(2);
    expect(t[1]).toMatch(/^Bandura/);
  });

  it("APA with wrapped lines and a hanging indent", () => {
    const paste = [
      "Braun, V., & Clarke, V. (2006). Using thematic analysis in",
      "    psychology. Qualitative Research in Psychology, 3(2), 77-101.",
      "Bandura, A. (1977). Self-efficacy: toward a unifying theory of",
      "    behavioral change. Psychological Review, 84(2), 191-215.",
    ].join("\n");
    const t = texts(paste);
    expect(t).toHaveLength(2);
    expect(t[0]).toContain("Using thematic analysis in psychology.");
  });

  it("Vancouver, numbered with dots, wrapped over lines", () => {
    const paste = [
      "1. Vaswani A, Shazeer N, Parmar N, et al. Attention is all you",
      "need. Adv Neural Inf Process Syst. 2017;30:5998-6008.",
      "2. Bandura A. Self-efficacy: toward a unifying theory of behavioral change.",
      "Psychol Rev. 1977;84(2):191-215.",
      "3. Foucault M. Discipline and punish. New York: Pantheon; 1977.",
    ].join("\n");
    const t = texts(paste);
    expect(t).toHaveLength(3);
    expect(t[0].startsWith("Vaswani")).toBe(true);
    expect(t[1]).toContain("Psychol Rev. 1977");
  });

  it("numbered with brackets", () => {
    const t = texts(
      "[1] Smith J, Jones K. A study of things. J Stuff. 2020;1:1-2.\n[2] Lee A. Another study of other things. J Stuff. 2021;2:3-4.",
    );
    expect(t).toHaveLength(2);
    expect(t[0].startsWith("Smith")).toBe(true);
  });

  it("blank-line separated blocks, lines inside a block belong together", () => {
    const paste =
      "Smith, J. (2020). A long title that was\nwrapped by a PDF. Journal of Things, 4, 5-6.\n\nLee, A. (2021). Another one.\nJournal of Things, 5, 7-8.";
    const t = texts(paste);
    expect(t).toHaveLength(2);
    expect(t[0]).toContain("title that was wrapped by a PDF");
  });

  it("identifiers: DOIs, doi.org links, arXiv ids, several on a line", () => {
    const r = splitPaste(
      "10.1191/1478088706qp063oa\nhttps://doi.org/10.1037/0033-295x.84.2.191\ndoi: 10.1080/14780887.2020.1769238\narXiv:1706.03762\n10.1000/a1 10.1000/b2, 10.1000/c3",
    );
    expect(r.entries.map((e) => e.kind)).toEqual([
      "doi",
      "doi",
      "doi",
      "arxiv",
      "doi",
      "doi",
      "doi",
    ]);
    expect(r.entries[1].dois[0]).toBe("10.1037/0033-295x.84.2.191");
  });

  it("a DOI inside a reference is a reference with an identifier", () => {
    const e = classify(
      "Braun V, Clarke V. Using thematic analysis in psychology. Qual Res Psychol. 2006. doi:10.1191/1478088706qp063oa",
    );
    expect(e.kind).toBe("ref");
    expect(e.dois[0]).toBe("10.1191/1478088706qp063oa");
  });

  it("title only: no author, no year", () => {
    expect(classify("Using thematic analysis in psychology").kind).toBe("title");
    expect(classify("Smith, J. (2020). A title.").kind).toBe("ref");
  });

  it("drops headings and empty lines", () => {
    expect(
      texts("References\n\nSmith, J. (2020). A title of a thing. Journal, 1, 2-3.\n"),
    ).toHaveLength(1);
  });

  it("refuses a paste over 100 KB or 300 lines before reading it", () => {
    expect(splitPaste("x".repeat(LIMITS.bytes + 1)).refused).toBe("size");
    expect(splitPaste(Array(301).fill("Smith, J. (2020). A title. J, 1.").join("\n")).refused).toBe(
      "lines",
    );
  });

  it("caps one paste at 100 entries and says how many were over", () => {
    const r = splitPaste(Array.from({ length: 150 }, (_, i) => `10.1000/x${i}`).join("\n"));
    expect(r.entries).toHaveLength(100);
    expect(r.over).toBe(50);
  });

  it("the preview line", () => {
    const r = splitPaste(
      "10.1000/aaa\n10.1000/bbb\nSmith, J. (2020). A title of a thing. Journal, 1, 2-3.",
    );
    expect(previewLine(r.entries)).toMatch(
      /^3 entries: 2 identifiers, 1 reference to look up · about \d+ seconds$/,
    );
  });
});

describe("text helpers", () => {
  it("DOI readings: trailing punctuation and a broken line", () => {
    expect(doiReadings("see https://doi.org/10.1016/s0021-9290(03)00010-1).")[0]).toBe(
      "10.1016/s0021-9290(03)00010-1",
    );
    expect(doiReadings("10.1038/s41467- 023-41217-6")[0]).toBe("10.1038/s41467-023-41217-6");
  });
  it("arXiv id and years", () => {
    expect(arxivId("arXiv:1706.03762v5")).toBe("1706.03762");
    expect(yearsIn("Smith (2019). Title. 10.1000/x2020")).toEqual([2019]);
  });
  it("normalize keeps every script and drops accents and markup", () => {
    expect(normalize("Café <i>au</i> lait")).toBe("cafe au lait");
    expect(normalize("基于异构信息网络")).toBe("基于异构信息网络");
    expect(words("Влияние цифровых технологий")).toEqual(["влияние", "цифровых", "технологии"]);
  });
});

describe("a blank line inside a list", () => {
  const refs = [
    "Bandura, A. (1977). Self-efficacy: toward a unifying theory of behavioral change. Psychological Review, 84(2), 191-215.",
    "Braun, V., & Clarke, V. (2006). Using thematic analysis in psychology. Qualitative Research in Psychology, 3(2), 77-101.",
    "Deci, E. L., & Ryan, R. M. (2000). The what and why of goal pursuits. Psychological Inquiry, 11(4), 227-268.",
    "Kahneman, D. (2011). Thinking, fast and slow. Farrar, Straus and Giroux.",
  ];
  it("keeps one entry for each line after a heading and a blank line", () => {
    const s = splitPaste(`References\n\n${refs.join("\n")}`);
    expect(s.entries.map((e) => e.text)).toEqual(refs);
  });
  it("keeps one entry for each line when a blank line splits the list", () => {
    const s = splitPaste(`${refs.slice(0, 2).join("\n")}\n\n${refs.slice(2).join("\n")}`);
    expect(s.entries).toHaveLength(4);
  });
  it("still joins one reference wrapped over lines inside a block", () => {
    const s = splitPaste(
      `${refs[0]}\n\nBraun, V., & Clarke, V. (2006). Using thematic\nanalysis in psychology. Qualitative Research in Psychology, 3(2), 77-101.`,
    );
    expect(s.entries).toHaveLength(2);
  });
});
