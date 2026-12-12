/** Catalogue records (Crossref, DataCite, OpenAlex) reduced to the fields the page uses, all as plain text. */

export interface Person {
  family: string;
  given: string;
  /** A body, not a person. */
  org?: boolean;
}

export interface Rec {
  doi: string;
  title: string;
  authors: Person[];
  year: number | null;
  /** Crossref's work type, or DataCite's general type lower-cased. */
  type: string;
  container: string;
  volume: string;
  issue: string;
  pages: string;
  publisher: string;
  isbn: string[];
  abstract: string | null;
  source: "Crossref" | "DataCite";
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : " ";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const TAG = /<\/?[a-zA-Z][\w:.-]*(?:\s[^<>]*)?\/?>/g;

/** Markup in, text out: tags removed, entities decoded, a second pass for markup that came escaped. */
export function toText(s: unknown): string {
  const once = decode(String(s ?? "").replace(TAG, " "));
  return once.replace(TAG, " ").replace(/\s+/g, " ").trim();
}

/** A JATS abstract as plain text: section titles and paragraphs on their own lines. */
export function jatsToText(s: unknown): string | null {
  const raw = String(s ?? "");
  const lines = raw
    .replace(/<jats:title>\s*(?:abstract|summary)\s*:?\s*<\/jats:title>/gi, "")
    .replace(/<\/jats:(?:p|title|sec)>/gi, "\n")
    .replace(/<jats:(?:p|title|sec)[^>]*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .split("\n")
    .map((l) => toText(l))
    .filter(Boolean);
  const text = lines.join("\n").trim();
  return text.length >= 20 ? text : null;
}

/** OpenAlex's abstract_inverted_index (word to positions) back into text. */
export function invertedToText(index: unknown): string | null {
  if (!index || typeof index !== "object") return null;
  const at: string[] = [];
  for (const [word, pos] of Object.entries(index as Record<string, unknown>)) {
    if (!Array.isArray(pos)) continue;
    for (const p of pos) if (Number.isInteger(p) && p >= 0 && p < 20000) at[p as number] = word;
  }
  const text = toText(at.filter((w) => w !== undefined).join(" "));
  return text.length >= 20 ? text : null;
}

type J = Record<string, unknown>;
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string =>
  typeof x === "string" ? x : typeof x === "number" ? String(x) : "";

export function fromCrossref(m: J | undefined | null): Rec | null {
  if (!m || typeof m !== "object") return null;
  const doi = str(m.DOI).toLowerCase();
  const title = toText(arr(m.title)[0]);
  if (!doi) return null;
  const authors: Person[] = arr(m.author).map((a) => {
    const p = a as J;
    return p.family
      ? { family: toText(p.family), given: toText(p.given) }
      : { family: toText(p.name), given: "", org: true };
  });
  const parts = arr(arr((m.issued as J | undefined)?.["date-parts"])[0]);
  const year = Number.isInteger(parts[0]) ? (parts[0] as number) : null;
  return {
    doi,
    title,
    authors: authors.filter((a) => a.family),
    year,
    type: str(m.type),
    container: toText(arr(m["container-title"])[0]),
    volume: toText(m.volume),
    issue: toText(m.issue),
    pages: toText(m.page),
    publisher: toText(m.publisher),
    isbn: arr(m.ISBN).map(str).filter(Boolean),
    abstract: jatsToText(m.abstract),
    source: "Crossref",
  };
}

const DC_TYPE: Record<string, string> = {
  journalarticle: "journal-article",
  book: "book",
  bookchapter: "book-chapter",
  report: "report",
  dissertation: "dissertation",
  conferencepaper: "proceedings-article",
  conferenceproceeding: "proceedings-article",
  preprint: "posted-content",
};

export function fromDataCite(body: unknown): Rec | null {
  const a = ((body as J | undefined)?.data as J | undefined)?.attributes as J | undefined;
  if (!a) return null;
  const doi = str(a.doi).toLowerCase();
  if (!doi) return null;
  const general = str((a.types as J | undefined)?.resourceTypeGeneral).toLowerCase();
  const abstract = arr(a.descriptions)
    .map((d) => d as J)
    .find((d) => str(d.descriptionType).toLowerCase() === "abstract");
  const year = Number(a.publicationYear);
  return {
    doi,
    title: toText((arr(a.titles)[0] as J | undefined)?.title),
    authors: arr(a.creators)
      .map((c) => c as J)
      .map((c) =>
        c.familyName
          ? { family: toText(c.familyName), given: toText(c.givenName) }
          : { family: toText(c.name), given: "", org: c.nameType === "Organizational" },
      )
      .filter((p) => p.family),
    year: Number.isInteger(year) && year > 0 ? year : null,
    type: DC_TYPE[general] ?? (general || "other"),
    container: toText((a.container as J | undefined)?.title),
    volume: toText((a.container as J | undefined)?.volume),
    issue: toText((a.container as J | undefined)?.issue),
    pages: "",
    publisher: toText(typeof a.publisher === "object" ? (a.publisher as J)?.name : a.publisher),
    isbn: [],
    abstract: abstract ? toText(abstract.description) || null : null,
    source: "DataCite",
  };
}

/** The citation as written in a table: "Braun & Clarke, 2006", "Vaswani et al., 2017". */
export function citationOf(authors: Person[], year: number | string | null): string {
  const names = authors.map((a) => a.family);
  let who = "";
  if (names.length === 1) who = names[0];
  else if (names.length === 2) who = `${names[0]} & ${names[1]}`;
  else if (names.length > 2) who = `${names[0]} et al.`;
  return [who, year || "n.d."].filter(Boolean).join(", ");
}

export const authorLine = (authors: Person[]): string =>
  authors.map((a) => (a.org || !a.given ? a.family : `${a.family}, ${a.given}`)).join("; ");
