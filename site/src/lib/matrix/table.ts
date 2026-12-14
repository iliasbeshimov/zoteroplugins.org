import { authorLine, citationOf, type Rec } from "./records.ts";
import type { Outcome } from "./resolve.ts";
import { LIMITS } from "./split.ts";
import { normalize } from "./text.ts";

/** The columns the page fills in from the record, in the order they appear. */
export const BIB = ["citation", "authors", "title", "source", "year", "doi"] as const;
export type Bib = (typeof BIB)[number];
export const BIB_LABEL: Record<Bib, string> = {
  citation: "Citation",
  authors: "Authors",
  title: "Title",
  source: "Source",
  year: "Year",
  doi: "DOI",
};

export type State = "found" | "check" | "notfound" | "error" | "pending";

export interface Row {
  id: string;
  /** What was pasted. */
  input: string;
  state: State;
  /** The visitor chose or confirmed the record (or the row was filled in by hand). */
  confirmed: boolean;
  rec: Rec | null;
  /** Up to three records offered while the state is "check". */
  candidates: Rec[];
  bib: Record<Bib, string>;
  /** Cells the visitor typed over: a re-match never overwrites them. */
  edited: Partial<Record<Bib, boolean>>;
  abstract: string;
  abstractFrom: "" | "Crossref" | "DataCite" | "OpenAlex" | "you";
  /** The day the record was fetched, YYYY-MM-DD. */
  fetched: string;
  /** The visitor's own text, by column id. */
  notes: Record<string, string>;
  /** "Keep my text, no match": the whole pasted reference stands in as the title, so it stays out of a RIS. */
  kept?: boolean;
  /** Why the state is "check" or "not found", in words for the visitor. */
  why?: string;
}

/** The lookup's own reason, worded for the person reading the table. */
export function visitorReason(why: string): string {
  if (why.startsWith("only a title"))
    return "A title alone can match a book and a review of it. Pick the right one.";
  if (why.startsWith("more than one")) return "More than one paper fits. Pick the right one.";
  if (why.startsWith("only preprints"))
    return "Only preprints or reposts came back. Pick the version you mean.";
  if (why.startsWith("the title fits"))
    return "Close, but the author or year doesn't agree. Check it is the right paper.";
  if (why.startsWith("the identifier resolves"))
    return "That DOI belongs to a different paper than the reference describes. It may be mistyped.";
  if (why.startsWith("nothing close")) return "Nothing close came back.";
  if (why.startsWith("No record")) return "No record for this identifier in Crossref or DataCite.";
  if (why.startsWith("Too little")) return "Too little text to search.";
  return why;
}

export interface Column {
  id: string;
  name: string;
}

export interface Table {
  cols: Column[];
  rows: Row[];
  preset: PresetKey;
  /** True while the rows are the built-in example. */
  example: boolean;
}

/** The most columns a table holds, on screen, in storage and in an opened file. */
export const COLS_MAX = 30;

export type PresetKey = "general" | "nursing" | "themes" | "own";

export const PRESETS: Record<Exclude<PresetKey, "own">, { label: string; cols: string[] }> = {
  general: {
    label: "General",
    cols: ["Purpose", "Method", "Sample", "Findings", "Limitations", "Notes"],
  },
  nursing: {
    label: "Nursing evidence table",
    cols: [
      "Design",
      "Level of evidence",
      "Sample and setting",
      "Intervention",
      "Outcomes",
      "Findings",
      "Limitations",
    ],
  },
  themes: {
    label: "Themes (synthesis or concept matrix)",
    cols: ["Theme 1", "Theme 2", "Theme 3", "Notes"],
  },
};

let counter = 0;
export const uid = (prefix: string) =>
  `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

export const emptyBib = (): Record<Bib, string> => ({
  citation: "",
  authors: "",
  title: "",
  source: "",
  year: "",
  doi: "",
});

export const newRow = (input: string): Row => ({
  id: uid("r"),
  input,
  state: "pending",
  confirmed: false,
  rec: null,
  candidates: [],
  bib: emptyBib(),
  edited: {},
  abstract: "",
  abstractFrom: "",
  fetched: "",
  notes: {},
});

export function emptyTable(preset: PresetKey = "general"): Table {
  const names = PRESETS[preset === "own" ? "general" : preset].cols;
  return { cols: names.map((name) => ({ id: uid("c"), name })), rows: [], preset, example: false };
}

export function bibFromRec(rec: Rec): Record<Bib, string> {
  return {
    citation: citationOf(rec.authors, rec.year),
    authors: authorLine(rec.authors),
    title: rec.title,
    source: rec.container || rec.publisher,
    year: rec.year ? String(rec.year) : "",
    doi: rec.doi,
  };
}

/** Puts a record in a row: its cells are filled unless the visitor typed over them; notes stay. */
export function setRec(row: Row, rec: Rec, today: string, confirmed: boolean): void {
  row.rec = rec;
  row.candidates = [];
  row.confirmed = confirmed;
  row.kept = false;
  row.why = undefined;
  row.state = "found";
  row.fetched = today;
  const bib = bibFromRec(rec);
  for (const k of BIB) if (!row.edited[k]) row.bib[k] = bib[k];
  if (!row.abstract || row.abstractFrom !== "you") {
    row.abstract = rec.abstract ?? "";
    row.abstractFrom = rec.abstract ? rec.source : "";
  }
}

/** What a lookup came back with, put in the row. */
export function applyOutcome(row: Row, out: Outcome, today: string): void {
  if (out.state === "cancelled") return;
  if (out.state === "found") {
    setRec(row, out.rec, today, false);
    return;
  }
  row.state = out.state;
  row.why = visitorReason(out.why);
  row.rec = null;
  row.candidates = out.candidates;
  row.confirmed = false;
  row.kept = false;
  row.fetched = out.state === "check" ? today : "";
  if (!row.abstract || row.abstractFrom !== "you") {
    row.abstract = "";
    row.abstractFrom = "";
  }
  // A row that found nothing keeps the pasted text so it can be read and fixed.
  if (!row.edited.title && !row.bib.title) row.bib.title = "";
  if (out.state === "notfound" || out.state === "error" || out.state === "check") {
    for (const k of BIB) if (!row.edited[k]) row.bib[k] = "";
  }
}

/** Keep the pasted text as the row's own: no match, the visitor's cells. */
export function keepMine(row: Row): void {
  row.rec = null;
  row.candidates = [];
  row.state = "notfound";
  row.why = undefined;
  row.confirmed = true;
  row.kept = true;
  if (!row.edited.title) {
    row.bib.title = row.input.replace(/\s+/g, " ").trim().slice(0, 300);
    row.edited.title = true;
  }
}

const firstFamily = (r: Row) =>
  normalize((r.rec?.authors[0]?.family ?? r.bib.authors.split(/[;,]/)[0]) || "");

/** Duplicates merge on the same DOI, or the same normalised title, year and first author. */
export const mergeKey = (r: Row): string | null => {
  const doi = (r.rec?.doi ?? r.bib.doi).trim().toLowerCase();
  if (doi) return `doi:${doi}`;
  const t = normalize(r.bib.title);
  if (!t || !r.bib.year) return null;
  return `t:${t}|${r.bib.year}|${firstFamily(r)}`;
};

/** Adds rows after the ones there; a duplicate of a row already there is dropped (its notes stay with the old row). */
export function appendRows(
  table: Table,
  incoming: Row[],
): { added: number; merged: number; full: number } {
  const seen = new Map<string, Row>();
  for (const r of table.rows) {
    const k = mergeKey(r);
    if (k) seen.set(k, r);
  }
  let added = 0;
  let merged = 0;
  let full = 0;
  for (const r of incoming) {
    const k = mergeKey(r);
    if (k && seen.has(k)) {
      merged++;
      continue;
    }
    if (table.rows.length >= LIMITS.rows) {
      full++;
      continue;
    }
    table.rows.push(r);
    if (k) seen.set(k, r);
    added++;
  }
  return { added, merged, full };
}

/** After a lookup finds a record, a row that now duplicates an earlier one is merged into it. */
export function mergeDuplicates(table: Table): number {
  const seen = new Map<string, Row>();
  const keep: Row[] = [];
  let merged = 0;
  for (const r of table.rows) {
    const k = r.state === "found" ? mergeKey(r) : null;
    const dup = k ? seen.get(k) : undefined;
    if (dup) {
      // Nothing typed is lost: notes are joined, a typed abstract and typed-over cells are kept.
      for (const [id, v] of Object.entries(r.notes)) {
        const mine = dup.notes[id] ?? "";
        if (v.trim() && v.trim() !== mine.trim())
          dup.notes[id] = mine.trim() ? `${mine}\n\n${v}` : v;
      }
      if (r.abstractFrom === "you" && dup.abstractFrom !== "you") {
        dup.abstract = r.abstract;
        dup.abstractFrom = "you";
      }
      for (const k of BIB) {
        if (r.edited[k] && !dup.edited[k]) {
          dup.bib[k] = r.bib[k];
          dup.edited[k] = true;
        }
      }
      merged++;
      continue;
    }
    if (k) seen.set(k, r);
    keep.push(r);
  }
  table.rows = keep;
  return merged;
}

export const hasTyped = (t: Table) =>
  t.rows.some((r) => Object.values(r.notes).some((v) => v.trim()));

const key = (name: string) => normalize(name);

/**
 * Sets the columns to `names`. A column already there with the same name keeps its text; a column
 * the visitor has typed in but that isn't in the new list stays (nothing typed is ever lost); the
 * other old columns go. New names are added empty.
 */
export function setColumns(table: Table, names: string[], preset: PresetKey): void {
  const wanted = [...new Set(names.map((n) => n.trim()).filter(Boolean))].slice(0, COLS_MAX);
  const old = table.cols;
  const typed = (c: Column) => table.rows.some((r) => (r.notes[c.id] ?? "").trim());
  const next: Column[] = wanted.map(
    (name) => old.find((c) => key(c.name) === key(name)) ?? { id: uid("c"), name },
  );
  for (const c of old) if (!next.includes(c) && typed(c)) next.push(c);
  table.cols = next;
  table.preset = preset;
  const ids = new Set(next.map((c) => c.id));
  for (const r of table.rows)
    for (const id of Object.keys(r.notes)) if (!ids.has(id)) delete r.notes[id];
}

/** A line of headings, comma or tab separated. */
export function parseHeadings(line: string): string[] {
  const parts = line.includes("\t") ? line.split("\t") : line.split(",");
  return parts.map((p) => p.trim().replace(/^"|"$/g, "").trim()).filter(Boolean);
}

/** Rows that go in a file, and the ones left out of a RIS. */
export const accepted = (r: Row) => r.state === "found" || r.confirmed;

export const STATE_LABEL: Record<State, string> = {
  found: "Found",
  check: "Check this",
  notfound: "Not found",
  error: "Couldn't check",
  pending: "Not checked yet",
};

/** The state as written in a file: a row the visitor confirmed says so. */
export const stateWord = (r: Row): string =>
  r.confirmed && r.state === "found" ? "Confirmed" : r.confirmed ? "By hand" : STATE_LABEL[r.state];
