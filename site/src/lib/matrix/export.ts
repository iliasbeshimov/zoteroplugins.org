import { guardCell, toCsv, unguardCell } from "./csv.ts";
import { EXTRA_KEYS, normalizeExtraKey } from "./extraKeys.ts";
import { accepted, BIB, BIB_LABEL, type Bib, type Row, stateWord, type Table } from "./table.ts";

/** Whether exports carry abstracts unless the visitor ticks "Leave out abstracts". */
export const LEAVE_OUT_ABSTRACTS_DEFAULT = false;

export interface ExportOptions {
  leaveOutAbstracts: boolean;
  /** RIS only: also write the visitor's columns as Extra lines. */
  columnsInExtra?: boolean;
  /** xlsx only: leave out the Sources sheet. */
  leaveOutSources?: boolean;
}

const oneLine = (s: string, sep = " ") => s.replace(/\s*[\r\n]+\s*/g, sep).trim();

/** The header and cells of the matrix, as written in CSV, xlsx and the copied table. */
export function matrixCells(
  table: Table,
  opts: Pick<ExportOptions, "leaveOutAbstracts">,
  withRecord = false,
): string[][] {
  // With abstracts left out a visitor's own "Abstract" column would be read back as the abstract.
  const colName = (n: string) =>
    opts.leaveOutAbstracts && n.trim().toLowerCase() === "abstract" ? YOURS(n) : n;
  const head = [
    ...BIB.map((k) => BIB_LABEL[k]),
    "State",
    ...(opts.leaveOutAbstracts ? [] : ["Abstract"]),
    ...table.cols.map((c) => colName(c.name)),
    ...(withRecord ? RECORD_HEAD : []),
  ];
  const rows = table.rows.map((r) => [
    ...BIB.map((k) => (k === "title" ? titleCell(r) : r.bib[k])),
    stateWord(r),
    ...(opts.leaveOutAbstracts ? [] : [r.abstract]),
    ...table.cols.map((c) => r.notes[c.id] ?? ""),
    ...(withRecord ? recordCells(r) : []),
  ]);
  return [head, ...rows];
}

/** The suffix that marks a visitor's column named "Abstract" in a file written without abstracts. */
const YOURS = (n: string) => `${n} (your column)`;
export const unYours = (n: string) => n.replace(/ \(your column\)$/, "");

/** An unmatched row has no title of its own: the pasted reference stands in, so no file loses it. */
const titleCell = (r: Row) =>
  r.bib.title || (r.state !== "found" && !r.confirmed ? oneLine(r.input) : "");

/** What a saved CSV carries after the visitor's columns, so a re-opened row is the row it was. */
export const RECORD_HEAD = [
  "Record type",
  "Container",
  "Volume",
  "Issue",
  "Pages",
  "Publisher",
  "Record from",
  "Date fetched",
  "Edited fields",
];

function recordCells(r: Row): string[] {
  const rec = r.rec;
  const edited = [...BIB.filter((k) => r.edited[k]), ...(r.kept ? ["kept"] : [])].join(" ");
  return [
    rec?.type ?? "",
    rec?.container ?? "",
    rec?.volume ?? "",
    rec?.issue ?? "",
    rec?.pages ?? "",
    rec?.publisher ?? "",
    rec?.source ?? "",
    r.fetched,
    edited,
  ];
}

export const filename = (ext: string, now = new Date()) =>
  `literature-matrix-${now.toISOString().slice(0, 10)}.${ext}`;

export const csvText = (table: Table, opts: ExportOptions) => toCsv(matrixCells(table, opts, true));

/** Tab-separated text for pasting into Word, Sheets, Excel or Notion: tabs and line breaks inside a cell become spaces. */
export function tsvText(table: Table, opts: ExportOptions): string {
  return matrixCells(table, opts)
    .map((r) => r.map((c) => guardCell(c.replace(/[\t\r\n]+/g, " "))).join("\t"))
    .join("\n");
}

export const escapeHtml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** The same table as HTML, every cell escaped. */
export function htmlTable(table: Table, opts: ExportOptions): string {
  const [head, ...rows] = matrixCells(table, opts);
  // Excel and Sheets read a pasted cell that starts with = + - @ as a formula: same guard as the text.
  const cell = (tag: string, v: string) =>
    `<${tag}>${escapeHtml(guardCell(v)).replace(/\n/g, "<br>")}</${tag}>`;
  return `<table><thead><tr>${head.map((h) => cell("th", h)).join("")}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c) => cell("td", c)).join("")}</tr>`)
    .join("")}</tbody></table>`;
}

/** The DOIs of the rows that count, one per line, for Zotero's Add Item by Identifier. */
export function doiList(table: Table): { text: string; count: number } {
  const dois = table.rows
    .filter((r) => (accepted(r) || r.edited.doi) && r.bib.doi.trim())
    .map((r) => r.bib.doi.trim());
  return { text: [...new Set(dois)].join("\n"), count: new Set(dois).size };
}

// ---- RIS

const TYPE: Record<string, string> = {
  "journal-article": "JOUR",
  book: "BOOK",
  monograph: "BOOK",
  "edited-book": "BOOK",
  "reference-book": "BOOK",
  "book-chapter": "CHAP",
  "book-section": "CHAP",
  "book-part": "CHAP",
  "reference-entry": "CHAP",
  report: "RPRT",
  "report-component": "RPRT",
  dissertation: "THES",
  "proceedings-article": "CONF",
  dataset: "DATA",
};
export const risType = (type: string | undefined) => (type && TYPE[type]) || "GEN";

/** RIS has one value to a line: a line break would start a new tag. */
const risValue = (s: string) => oneLine(s);

/**
 * A column name as it goes in an Extra line. A colon or line break in it would end the key early. A
 * name Zotero reads as a field ("Title", "Language", "Genre", "Note") gets " (matrix)" so it stays
 * text in Extra.
 */
export function extraKey(name: string): string {
  const clean = oneLine(name.replace(/:/g, " ")).replace(/\s+/g, " ").trim() || "Column";
  return EXTRA_KEYS.has(normalizeExtraKey(clean)) ? `${clean} (matrix)` : clean;
}

/**
 * Zotero strips tag-like text from Extra on import ("a<b>c" becomes "ac"): a space after a "<" that
 * starts a letter, slash, "!" or "?" keeps it as text. "p < 0.05" and "n<30" are unchanged.
 */
export const extraValue = (v: string) => v.replace(/<(?=[A-Za-z/!?])/g, "< ");

const authorsOf = (r: Row) =>
  r.bib.authors
    .split(";")
    .map((a) => a.trim())
    .filter(Boolean);

/** Rows that go in the RIS: found or confirmed, and rows finished by hand with at least a title. */
export const risRows = (table: Table) =>
  table.rows.filter((r) => r.bib.title.trim() && !r.kept && (accepted(r) || r.edited.title));

export interface Ris {
  text: string;
  included: number;
  left: number;
}

export function risText(table: Table, opts: ExportOptions): Ris {
  const rows = risRows(table);
  const out: string[] = [];
  const tag = (t: string, v: string | undefined) => {
    const val = risValue(v ?? "");
    if (val) out.push(`${t}  - ${val}`);
  };
  for (const r of rows) {
    const rec = r.rec;
    tag("TY", risType(rec?.type));
    for (const a of authorsOf(r)) tag("AU", a);
    tag("TI", r.bib.title);
    // Where Zotero puts the container: T2 is the publication (or series, for a book); a conference's
    // goes in C3 (Proceedings title); a thesis or dataset has none, and T2 would land in Extra.
    const ty = risType(rec?.type);
    const container = rec && !r.edited.source ? rec.container : r.bib.source;
    if (ty === "CONF") tag("C3", container);
    else if (ty !== "THES" && ty !== "DATA") tag("T2", container);
    tag("PY", r.bib.year);
    tag("VL", rec?.volume);
    tag("IS", rec?.issue);
    const [sp, ep] = (rec?.pages ?? "").split(/[-–—]/).map((p) => p.trim());
    tag("SP", sp);
    tag("EP", ep);
    tag("PB", rec?.publisher);
    tag("DO", r.bib.doi);
    if (r.bib.doi.trim()) tag("UR", `https://doi.org/${r.bib.doi.trim()}`);
    if (!opts.leaveOutAbstracts) tag("AB", r.abstract);
    const parts = table.cols
      .map((c) => ({ name: c.name, v: (r.notes[c.id] ?? "").trim() }))
      .filter((p) => p.v);
    if (parts.length) {
      // The note is stored by Zotero as HTML: every column name and value is escaped, a line break is a <br>.
      tag(
        "N1",
        parts
          .map(
            (p) =>
              `<p><b>${escapeHtml(oneLine(p.name))}</b>: ${escapeHtml(p.v).replace(/\r?\n/g, "<br>")}</p>`,
          )
          .join(""),
      );
    }
    if (opts.columnsInExtra)
      for (const p of parts) tag("M2", `${extraKey(p.name)}: ${extraValue(oneLine(p.v, " / "))}`);
    out.push("ER  - ", "");
  }
  return { text: out.join("\r\n"), included: rows.length, left: table.rows.length - rows.length };
}

// ---- the Sources sheet and the xlsx

export function sourcesCells(table: Table, now = new Date()): string[][] {
  const day = now.toISOString().slice(0, 10);
  return [
    ["Citation", "Found in", "Date fetched", "Confirmed by you"],
    ...table.rows.map((r) => [
      r.bib.citation,
      r.rec ? r.rec.source : r.confirmed ? "Entered by hand" : "",
      r.fetched || (r.rec ? day : ""),
      r.confirmed ? "Yes" : "No",
    ]),
    [],
    ["Made with the literature review matrix at zoteroplugins.org/literature-review-matrix"],
  ];
}

/** A cell as write-excel-file takes it: always a string, so nothing is read as a formula. */
export const textCell = (value: string, extra: Record<string, unknown> = {}) => ({
  value,
  type: String,
  ...extra,
});

export type XlsxSheet = {
  sheet: string;
  data: Record<string, unknown>[][];
  stickyRowsCount?: number;
  columns?: { width: number }[];
};

export function xlsxSheets(table: Table, opts: ExportOptions, now = new Date()): XlsxSheet[] {
  const [head, ...rows] = matrixCells(table, opts);
  const widths = head.map((h) => ({
    width: /^(?:Abstract|Title|Authors)$/.test(h) ? 48 : /^(?:DOI|Source)$/.test(h) ? 30 : 24,
  }));
  const sheets: XlsxSheet[] = [
    {
      sheet: "Matrix",
      stickyRowsCount: 1,
      columns: widths,
      data: [
        head.map((h) => textCell(h, { fontWeight: "bold" })),
        ...rows.map((r) => r.map((c) => textCell(c, { wrap: true, alignVertical: "top" }))),
      ],
    },
  ];
  if (!opts.leaveOutSources) {
    sheets.push({
      sheet: "Sources",
      columns: [{ width: 28 }, { width: 18 }, { width: 14 }, { width: 18 }],
      data: sourcesCells(table, now).map((r, i) =>
        r.map((c) => textCell(c, i === 0 ? { fontWeight: "bold" } : {})),
      ),
    });
  }
  return sheets;
}

/** Reads a CSV written by csvText back into columns and rows (the visitor's own columns after Abstract). */
export function readCsv(rows: string[][]): { head: string[]; body: string[][] } | null {
  if (rows.length < 1) return null;
  const head = rows[0].map(unguardCell);
  if (head[0] !== BIB_LABEL.citation) return null;
  return { head, body: rows.slice(1).map((r) => r.map(unguardCell)) };
}

export type { Bib };
