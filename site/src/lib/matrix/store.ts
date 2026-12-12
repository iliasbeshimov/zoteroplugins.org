import { parseCsv } from "./csv.ts";
import { readCsv } from "./export.ts";
import { LIMITS } from "./split.ts";
import {
  BIB,
  type Bib,
  type Column,
  emptyBib,
  type Row,
  type State,
  type Table,
  uid,
} from "./table.ts";

export const STORE_KEY = "zp-matrix-v1";

const S = (x: unknown, max = 20000): string => (typeof x === "string" ? x.slice(0, max) : "");
const STATES: State[] = ["found", "check", "notfound", "error", "pending"];

/** A table read back from storage, every field checked: anything unexpected is dropped, never trusted. */
export function revive(x: unknown): Table | null {
  if (!x || typeof x !== "object") return null;
  const t = x as Record<string, unknown>;
  if (!Array.isArray(t.cols) || !Array.isArray(t.rows)) return null;
  const cols: Column[] = t.cols.slice(0, 30).flatMap((c) => {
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
        rec: o.rec && typeof o.rec === "object" ? (o.rec as Row["rec"]) : null,
        candidates: Array.isArray(o.candidates)
          ? (o.candidates.slice(0, 3) as Row["candidates"])
          : [],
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

export const snapshot = (t: Table) => JSON.stringify(t);

const WORD_STATE: Record<string, { state: State; confirmed: boolean }> = {
  Found: { state: "found", confirmed: false },
  Confirmed: { state: "found", confirmed: true },
  "By hand": { state: "notfound", confirmed: true },
  "Check this": { state: "check", confirmed: false },
  "Not found": { state: "notfound", confirmed: false },
  "Couldn't check": { state: "error", confirmed: false },
  "Not checked yet": { state: "pending", confirmed: false },
};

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
  const cols: Column[] = head
    .slice(first)
    .map((name) => ({ id: uid("c"), name: name.slice(0, 120) }));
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
    return {
      id: uid("r"),
      input: bib.title,
      state: st.state,
      confirmed: st.confirmed,
      rec: null,
      candidates: [],
      bib,
      // A re-opened row's cells are the visitor's: a later re-match won't overwrite them.
      edited: Object.fromEntries(BIB.filter((k) => bib[k]).map((k) => [k, true])),
      abstract,
      abstractFrom: abstract ? "you" : "",
      fetched: "",
      notes,
    };
  });
  return { cols, rows, preset: "own", example: false };
}
