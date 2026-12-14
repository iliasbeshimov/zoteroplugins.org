import { parseCsv } from "./csv.ts";
import { RECORD_HEAD, readCsv, unYours } from "./export.ts";
import type { Person, Rec } from "./records.ts";
import { LIMITS } from "./split.ts";
import {
  BIB,
  type Bib,
  COLS_MAX,
  type Column,
  emptyBib,
  type Row,
  type State,
  type Table,
  uid,
} from "./table.ts";

export const STORE_KEY = "zp-matrix-v1";
/** The earlier saved table, held here while the restore question is unanswered and a newer one is saved. */
export const PREV_KEY = "zp-matrix-v1-prev";

const S = (x: unknown, max = 20000): string => (typeof x === "string" ? x.slice(0, max) : "");
const STR = (x: unknown, max = 2000) => (typeof x === "string" ? x.slice(0, max) : "");

/** A saved record, every field checked; one that isn't shaped like a record is dropped (the row keeps its cells). */
function reviveRec(x: unknown): Rec | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  if (typeof o.doi !== "string" || typeof o.title !== "string" || !Array.isArray(o.authors))
    return null;
  const authors: Person[] = o.authors.slice(0, 200).flatMap((a) => {
    const p = a as Record<string, unknown>;
    if (!p || typeof p.family !== "string") return [];
    return [
      {
        family: p.family.slice(0, 200),
        given: STR(p.given, 200),
        ...(p.org === true ? { org: true } : {}),
      },
    ];
  });
  return {
    doi: o.doi.slice(0, 300),
    title: o.title.slice(0, 2000),
    authors,
    year: typeof o.year === "number" && Number.isFinite(o.year) ? Math.trunc(o.year) : null,
    type: STR(o.type, 60),
    container: STR(o.container),
    volume: STR(o.volume, 60),
    issue: STR(o.issue, 60),
    pages: STR(o.pages, 60),
    publisher: STR(o.publisher),
    isbn: Array.isArray(o.isbn) ? o.isbn.slice(0, 5).map((i) => STR(i, 30)) : [],
    abstract: null,
    source: o.source === "DataCite" ? "DataCite" : "Crossref",
  };
}

const STATES: State[] = ["found", "check", "notfound", "error", "pending"];

/** A table read back from storage, every field checked: anything unexpected is dropped, never trusted. */
export function revive(x: unknown): Table | null {
  if (!x || typeof x !== "object") return null;
  const t = x as Record<string, unknown>;
  if (!Array.isArray(t.cols) || !Array.isArray(t.rows)) return null;
  const cols: Column[] = t.cols.slice(0, COLS_MAX).flatMap((c) => {
    const o = c as Record<string, unknown>;
    return o && typeof o.id === "string" && typeof o.name === "string"
      ? [{ id: o.id.slice(0, 40), name: o.name.slice(0, 120) }]
      : [];
  });
  const ids = new Set(cols.map((c) => c.id));
  const rows: Row[] = t.rows.slice(0, LIMITS.rows).flatMap((r) => {
    const o = r as Record<string, unknown>;
    if (!o || typeof o !== "object") return [];
    const bibIn = (o.bib ?? {}) as Record<string, unknown>;
    const bib = emptyBib();
    for (const k of BIB) bib[k] = S(bibIn[k], 2000);
    const notesIn = (o.notes ?? {}) as Record<string, unknown>;
    const notes: Record<string, string> = {};
    for (const id of ids) if (typeof notesIn[id] === "string") notes[id] = S(notesIn[id]);
    const edited: Partial<Record<Bib, boolean>> = {};
    for (const k of BIB)
      if ((o.edited as Record<string, unknown> | undefined)?.[k] === true) edited[k] = true;
    const state = STATES.includes(o.state as State) ? (o.state as State) : "pending";
    return [
      {
        id: S(o.id, 40) || uid("r"),
        input: S(o.input, 5000),
        state,
        confirmed: o.confirmed === true,
        // Records are kept so a restored row can still go in a RIS with its volume and pages.
        rec: reviveRec(o.rec),
        candidates: Array.isArray(o.candidates)
          ? o.candidates
              .slice(0, 3)
              .map(reviveRec)
              .filter((c): c is Rec => !!c)
          : [],
        kept: o.kept === true,
        why: S(o.why, 200) || undefined,
        bib,
        edited,
        abstract: S(o.abstract, 20000),
        abstractFrom: ["Crossref", "DataCite", "OpenAlex", "you"].includes(o.abstractFrom as string)
          ? (o.abstractFrom as Row["abstractFrom"])
          : "",
        fetched: S(o.fetched, 10),
        notes,
      },
    ];
  });
  const preset = ["general", "nursing", "themes", "own"].includes(t.preset as string)
    ? (t.preset as Table["preset"])
    : "general";
  return { cols, rows, preset, example: t.example === true };
}

/** The table as text for storage and Undo. A row's abstract is kept once, not again in each record. */
export const snapshot = (t: Table) =>
  JSON.stringify({
    ...t,
    rows: t.rows.map((r) => ({
      ...r,
      rec: r.rec ? { ...r.rec, abstract: null } : null,
      candidates: r.candidates.map((c) => ({ ...c, abstract: null })),
    })),
  });

const WORD_STATE: Record<string, { state: State; confirmed: boolean }> = {
  Found: { state: "found", confirmed: false },
  Confirmed: { state: "found", confirmed: true },
  "By hand": { state: "notfound", confirmed: true },
  "Check this": { state: "check", confirmed: false },
  "Not found": { state: "notfound", confirmed: false },
  "Couldn't check": { state: "error", confirmed: false },
  "Not checked yet": { state: "pending", confirmed: false },
};

/** "Family, Given; Family, Given" back into people. */
const peopleOf = (line: string): Person[] =>
  line
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf(",");
      return i < 0
        ? { family: p, given: "" }
        : { family: p.slice(0, i).trim(), given: p.slice(i + 1).trim() };
    });

/** Re-opens a CSV this page wrote. Returns null for any other file. */
export function importCsv(text: string): Table | null {
  const parsed = readCsv(parseCsv(text));
  if (!parsed) return null;
  const { head, body } = parsed;
  const want = ["Citation", "Authors", "Title", "Source", "Year", "DOI"];
  if (want.some((w, i) => head[i] !== w)) return null;
  // The blank templates have no State column: their rows are the reader's own.
  const hasState = head[6] === "State";
  const abstractAt = hasState ? 7 : 6;
  const hasAbstract = head[abstractAt] === "Abstract";
  const first = abstractAt + (hasAbstract ? 1 : 0);
  // A saved file ends with the record's columns; any other file has none.
  const tail = head.slice(-RECORD_HEAD.length);
  const hasRecord =
    hasState &&
    head.length - RECORD_HEAD.length >= first &&
    RECORD_HEAD.every((h, i) => tail[i] === h);
  const userEnd = hasRecord ? head.length - RECORD_HEAD.length : head.length;
  const cols: Column[] = head
    .slice(first, userEnd)
    .slice(0, COLS_MAX)
    .map((name) => ({ id: uid("c"), name: unYours(name).slice(0, 120) }));
  const rows: Row[] = body.slice(0, LIMITS.rows).map((cells) => {
    const bib = emptyBib();
    BIB.forEach((k, i) => {
      bib[k] = (cells[i] ?? "").slice(0, 2000);
    });
    const st = hasState
      ? (WORD_STATE[cells[6] ?? ""] ?? WORD_STATE["Not found"])
      : WORD_STATE["By hand"];
    const notes: Record<string, string> = {};
    cols.forEach((c, i) => {
      const v = cells[first + i] ?? "";
      if (v) notes[c.id] = v.slice(0, 20000);
    });
    const abstract = hasAbstract ? (cells[abstractAt] ?? "").slice(0, 20000) : "";
    const rc = (i: number) => (hasRecord ? (cells[userEnd + i] ?? "") : "");
    const marks = rc(8).split(/\s+/);
    const edited: Partial<Record<Bib, boolean>> = hasRecord
      ? Object.fromEntries(BIB.filter((k) => marks.includes(k)).map((k) => [k, true]))
      : // A file without the record's columns: its cells are the visitor's, a re-match won't overwrite them.
        Object.fromEntries(BIB.filter((k) => bib[k]).map((k) => [k, true]));
    const unmatched = st.state !== "found" && !st.confirmed;
    const input = bib.title;
    // An unmatched row's title cell holds what was pasted: it goes back as the pasted text, not as a typed title.
    if (unmatched) bib.title = "";
    const rec: Rec | null =
      hasRecord && st.state === "found" && rc(6)
        ? {
            doi: bib.doi,
            title: bib.title,
            authors: peopleOf(bib.authors),
            year: /^\d{4}$/.test(bib.year) ? Number(bib.year) : null,
            type: rc(0),
            container: rc(1),
            volume: rc(2),
            issue: rc(3),
            pages: rc(4),
            publisher: rc(5),
            isbn: [],
            abstract: null,
            source: rc(6) === "DataCite" ? "DataCite" : "Crossref",
          }
        : null;
    return {
      id: uid("r"),
      input,
      state: st.state,
      confirmed: st.confirmed,
      rec,
      candidates: [],
      bib,
      edited,
      abstract,
      abstractFrom: abstract ? "you" : "",
      fetched: rc(7).slice(0, 10),
      notes,
      kept: marks.includes("kept"),
    };
  });
  return { cols, rows, preset: "own", example: false };
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The saved table and its text, or null when there is none worth offering. */
export function loadSaved(st: Store): { table: Table; raw: string } | null {
  const raw = st.getItem(STORE_KEY);
  if (!raw) return null;
  const table = revive(JSON.parse(raw));
  return table?.rows.length ? { table, raw } : null;
}

/**
 * Saves the table. An earlier saved table that the visitor hasn't answered for yet moves to
 * PREV_KEY first, so saving never leaves them with no way back to it.
 */
export function saveTable(st: Store, table: Table, earlierRaw = ""): void {
  if (earlierRaw) st.setItem(PREV_KEY, earlierRaw);
  st.setItem(STORE_KEY, snapshot(table));
}

export function dropSaved(st: Store): void {
  st.removeItem(STORE_KEY);
  st.removeItem(PREV_KEY);
}
