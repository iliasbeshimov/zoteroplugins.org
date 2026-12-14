import type { Rec } from "./records.ts";
import { leadsWith, normalize, stripLabel, titleGuess, words, yearsIn } from "./text.ts";

/**
 * The acceptance rule, in numbers. A wrong "Found" is worse than any miss: the visitor would build
 * a review on the wrong paper. So Found needs the title, the first author and the year to agree
 * with exactly one record; anything weaker is "Check this", shown for the visitor to decide.
 */

export type Verdict =
  | { state: "found"; rec: Rec; candidates: Rec[]; why: string }
  | { state: "check"; rec: null; candidates: Rec[]; why: string }
  | { state: "notfound"; rec: null; candidates: Rec[]; why: string };

/** Crossref types that aren't a paper, book or report a person cites. */
const SKIP = new Set([
  "component",
  "peer-review",
  "grant",
  "journal-issue",
  "journal-volume",
  "journal",
  "book-series",
  "book-set",
  "proceedings",
  "database",
  "standard-series",
]);

const share = (titleWords: string[], text: Set<string>) =>
  titleWords.length ? titleWords.filter((w) => text.has(w)).length / titleWords.length : 0;

/** Words that say nothing about which paper is meant; the loose "close" path ignores them. */
const COMMON = new Set(
  "the and for with from that this these those are was were not does did but its has have had how what why who when where which their there than then into about between among over under can could would should will may might one two".split(
    " ",
  ),
);

/** The words of an entry as it is compared: the printed label, DOIs and web addresses taken out. */
export function matchText(entry: string): string {
  return stripLabel(entry)
    .replace(/\b10\.\d{4,9}\/\S+/g, " ")
    .replace(/https?:\/\/\S+/g, " ");
}

const preprint = (r: Rec) => r.type === "posted-content";

/** First author's family name, and the first person's when a body (a "Group") is listed first. */
function leadNames(r: Rec): string[] {
  const first = r.authors[0];
  if (!first) return [];
  if (!first.org) return [first.family];
  const person = r.authors.find((a) => !a.org)?.family;
  return person ? [first.family, person] : [first.family];
}

const lookAlikeKey = (r: Rec) => `${normalize(r.title)}|${normalize(r.authors[0]?.family ?? "")}`;

/**
 * Records that are the same paper under another address (a repost, a version) fold into one
 * candidate. The one to show is a published version over a preprint; among preprints, the one
 * whose year is nearest the printed year, and a preprint more than a year off is demoted.
 */
export function fold(recs: Rec[], years: number[]): { rec: Rec; versions: Rec[] }[] {
  const near = (r: Rec) =>
    years.length && r.year ? Math.min(...years.map((y) => Math.abs(y - (r.year as number)))) : 99;
  const rank = (r: Rec) => (preprint(r) ? (near(r) > 1 ? 2 : 1) : 0);
  const groups = new Map<string, Rec[]>();
  for (const r of recs) {
    const k = lookAlikeKey(r);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()]
    .map((versions) => ({
      rec: [...versions].sort((a, b) => rank(a) - rank(b) || near(a) - near(b))[0],
      versions,
    }))
    .sort((a, b) => rank(a.rec) - rank(b.rec));
}

const EMPTY = (why: string): Verdict => ({ state: "notfound", rec: null, candidates: [], why });

/** A DOI (or arXiv number) that resolves, alone: Found. */
export function judgeIdentifier(rec: Rec): Verdict {
  return { state: "found", rec, candidates: [rec], why: "the identifier resolves" };
}

/**
 * Does this record fit a full reference? Its title is in the text (all of a short one, 80% of a long
 * one), its first author is the one the reference leads with, and its year is the printed year or
 * one off. The same test judges search results and a DOI that is inside a reference.
 */
function fitsReference(text: string, rec: Rec, textWords: Set<string>, years: number[]): boolean {
  const tw = words(rec.title);
  const s = share(tw, textWords);
  // A very short title ("Introduction") is no evidence in words: it must be the reference's whole title.
  const nt = normalize(rec.title);
  // Where words aren't set apart by spaces (Chinese, Japanese), a run of six characters is a long title.
  const long = tw.length >= 3 || (!/[a-z]/.test(nt) && nt.replace(/ /g, "").length >= 6);
  const a = long ? s >= 0.8 : tw.length > 0 && normalize(titleGuess(text)) === nt;
  // The record's first author must be the one the reference leads with, not just named in it.
  const b = leadNames(rec).some((n) => leadsWith(text, n));
  const c =
    !years.length ||
    (rec.year !== null && years.some((y) => Math.abs(y - (rec.year as number)) <= 1));
  return a && b && c;
}

/** A DOI inside a full reference: it must agree with the reference's own words, author and year. */
export function judgeIdentifierInRef(entry: string, rec: Rec): Verdict {
  const text = matchText(entry);
  if (fitsReference(text, rec, new Set(words(text)), yearsIn(text))) {
    return {
      state: "found",
      rec,
      candidates: [rec],
      why: "the identifier resolves and the reference's title, first author and year agree",
    };
  }
  return {
    state: "check",
    rec: null,
    candidates: [rec],
    why: "the identifier resolves to a paper the reference doesn't match; it may be mistyped",
  };
}

interface Scored {
  rec: Rec;
  share: number;
  passes: boolean;
  /** How many of the title's distinctive (not common) words the text has. */
  shared: number;
  distinct: number;
}

/** Judges what a search returned for a reference or a title. `kind` is "title" when no author or year was found. */
export function judgeSearch(entry: string, kind: "ref" | "title", found: Rec[]): Verdict {
  const text = matchText(entry);
  const textNorm = normalize(text);
  const textWords = new Set(words(text));
  const years = yearsIn(text);
  const recs = found.filter((r) => r.title && !SKIP.has(r.type));
  if (!recs.length) return EMPTY("nothing close came back");

  const scored: Scored[] = recs.map((rec) => {
    const tw = words(rec.title);
    const s = share(tw, textWords);
    let passes: boolean;
    if (kind === "title") {
      passes = normalize(rec.title) === textNorm && tw.length >= 2;
    } else {
      passes = fitsReference(text, rec, textWords, years);
    }
    const distinct = tw.filter((w) => !COMMON.has(w));
    const shared = distinct.filter((w) => textWords.has(w)).length;
    return { rec, share: s, passes, shared, distinct: distinct.length };
  });

  const passing = scored.filter((s) => s.passes);
  if (passing.length) {
    let groups = fold(
      passing.map((p) => p.rec),
      years,
    );
    // When several fit, the one whose whole title is printed in the reference is the paper meant
    // ("Self-efficacy: toward a unifying theory..." against "Analysis of self-efficacy theory...").
    if (groups.length > 1 && kind === "ref") {
      const whole = groups.filter((g) => ` ${textNorm} `.includes(` ${normalize(g.rec.title)} `));
      if (whole.length === 1) groups = whole;
    }
    if (groups.length === 1) {
      const g = groups[0];
      // A title on its own never decides: a book, a review of it and a chapter of the same name all fit it.
      if (kind === "title") {
        return {
          state: "check",
          rec: null,
          candidates: groups.slice(0, 3).map((x) => x.rec),
          why: "only a title was given, which can't tell a paper from a review of it or a reprint; check it",
        };
      }
      // Reposts of one paper, none of them a published version, are not taken on trust.
      if (g.versions.every(preprint)) {
        return {
          state: "check",
          rec: null,
          candidates: [g.rec],
          why: "only preprints or reposts match; check which version you mean",
        };
      }
      return {
        state: "found",
        rec: g.rec,
        candidates: [g.rec],
        why: "title, first author and year agree",
      };
    }
    return {
      state: "check",
      rec: null,
      candidates: groups.slice(0, 3).map((g) => g.rec),
      why: "more than one record fits",
    };
  }
  const near = scored
    .filter((s) => s.share >= 0.5 && s.shared >= 2 && s.shared / s.distinct >= 0.7)
    .sort((a, b) => b.share - a.share);
  if (near.length) {
    const groups = fold(
      near.map((n) => n.rec),
      years,
    );
    return {
      state: "check",
      rec: null,
      candidates: groups.slice(0, 3).map((g) => g.rec),
      why: "the title fits but the author or year doesn't, or only part of the title does",
    };
  }
  return EMPTY("nothing close came back");
}
