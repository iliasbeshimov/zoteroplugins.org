import { describe, expect, it } from "vitest";
import { guardCell, parseCsv, toCsv, unguardCell } from "../src/lib/matrix/csv.ts";
import {
  csvText,
  doiList,
  extraKey,
  extraValue,
  filename,
  htmlTable,
  matrixCells,
  risRows,
  risText,
  risType,
  tsvText,
  xlsxSheets,
} from "../src/lib/matrix/export.ts";
import { EXTRA_KEYS, normalizeExtraKey } from "../src/lib/matrix/extraKeys.ts";
import type { Rec } from "../src/lib/matrix/records.ts";
import {
  dropSaved,
  importCsv,
  loadSaved,
  PREV_KEY,
  revive,
  STORE_KEY,
  saveTable,
  snapshot,
} from "../src/lib/matrix/store.ts";
import {
  appendRows,
  applyOutcome,
  bibFromRec,
  emptyTable,
  keepMine,
  mergeDuplicates,
  newRow,
  PRESETS,
  parseHeadings,
  setColumns,
  setRec,
  type Table,
} from "../src/lib/matrix/table.ts";

const rec = (over: Partial<Rec> = {}): Rec => ({
  doi: "10.1191/1478088706qp063oa",
  title: "Using thematic analysis in psychology",
  authors: [
    { family: "Braun", given: "Virginia" },
    { family: "Clarke", given: "Victoria" },
  ],
  year: 2006,
  type: "journal-article",
  container: "Qualitative Research in Psychology",
  volume: "3",
  issue: "2",
  pages: "77-101",
  publisher: "Informa UK Limited",
  isbn: [],
  abstract:
    "Thematic analysis is a poorly demarcated, rarely acknowledged, yet widely used qualitative analytic method.",
  source: "Crossref",
  ...over,
});

function sample(): Table {
  const t = emptyTable("general");
  const r = newRow("Braun, V. (2006)");
  setRec(r, rec(), "2026-12-12", false);
  r.notes[t.cols[1].id] = 'Thematic analysis,\nsix phases: "familiarise" & code <b>bold</b>';
  r.notes[t.cols[4].id] = '=HYPERLINK("http://evil")';
  t.rows.push(r);
  const r2 = newRow("a book");
  setRec(
    r2,
    rec({
      doi: "10.1000/book",
      title: "+Cmd book",
      authors: [{ family: "@Smith", given: "J" }],
      type: "book",
      container: "",
      pages: "",
    }),
    "2026-12-12",
    true,
  );
  r2.notes[t.cols[0].id] = "\tTabbed";
  r2.notes[t.cols[2].id] = "'=already quoted";
  r2.notes[t.cols[3].id] = "-5 people";
  t.rows.push(r2);
  const r3 = newRow("TY  - JOUR\nER  - ");
  r3.state = "notfound";
  t.rows.push(r3);
  return t;
}

describe("CSV", () => {
  it("guards cells a spreadsheet would run (OWASP: = + - @ tab CR)", () => {
    for (const bad of ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"])
      expect(guardCell(bad)).toBe(`'${bad}`);
    expect(guardCell("plain")).toBe("plain");
    expect(guardCell("a=b")).toBe("a=b");
  });

  it("writes a BOM, CRLF and every field quoted", () => {
    const csv = toCsv([
      ["a", "b,c"],
      ['say "hi"', "line\nbreak"],
    ]);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toBe('﻿"a","b,c"\r\n"say ""hi""","line\nbreak"\r\n');
  });

  it("reads back what it writes, including a cell that already starts with an apostrophe and a trigger", () => {
    const cells = [["'=x", "''=y", "=z", "'plain", "-5", "", "a\r\nb"]];
    const back = parseCsv(toCsv(cells)).map((r) => r.map(unguardCell));
    expect(back).toEqual([["'=x", "''=y", "=z", "'plain", "-5", "", "a\r\nb"]]);
  });

  it("round trip: export, re-open, same table", () => {
    const t = sample();
    const opts = { leaveOutAbstracts: false };
    const back = importCsv(csvText(t, opts));
    expect(back).not.toBeNull();
    expect(back?.cols.map((c) => c.name)).toEqual(t.cols.map((c) => c.name));
    expect(back?.rows.length).toBe(3);
    const cells = (x: Table) => matrixCells(x, opts);
    expect(cells(back as Table)).toEqual(cells(t));
  });

  it("re-opens a file written without abstracts", () => {
    const t = sample();
    const back = importCsv(csvText(t, { leaveOutAbstracts: true }));
    expect(back?.cols.map((c) => c.name)).toEqual(t.cols.map((c) => c.name));
    expect(back?.rows[0].abstract).toBe("");
  });

  it("opens the CSV blank template, whose rows are then the reader's own", () => {
    const blank = `\uFEFF"Citation","Authors","Title","Source","Year","DOI","Abstract","Theme 1","Theme 2"\r\n"Smith, 2020","","A study","","2020","","","my note",""\r\n`;
    const t = importCsv(blank);
    expect(t?.cols.map((c) => c.name)).toEqual(["Theme 1", "Theme 2"]);
    expect(t?.rows[0].bib.citation).toBe("Smith, 2020");
    expect(t?.rows[0].notes[t?.cols[0].id as string]).toBe("my note");
    expect(t?.rows[0].confirmed).toBe(true);
  });

  it("refuses a file this page didn't write", () => {
    expect(importCsv('"Name","Age"\r\n"a","1"')).toBeNull();
    expect(importCsv("")).toBeNull();
  });
});

describe("copy table", () => {
  it("TSV carries the apostrophe rule and flattens tabs and line breaks", () => {
    const tsv = tsvText(sample(), { leaveOutAbstracts: true });
    expect(tsv).toContain("'=HYPERLINK");
    expect(tsv).toContain("'+Cmd book");
    expect(
      tsv.split("\n").every((l) => l.split("\t").length === tsv.split("\n")[0].split("\t").length),
    ).toBe(true);
  });
  it("HTML escapes every cell", () => {
    const html = htmlTable(sample(), { leaveOutAbstracts: false });
    expect(html).not.toContain("<b>bold</b>");
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
    expect(html).toContain("&quot;familiarise&quot; &amp; code");
    expect(html).not.toMatch(/<script/i);
  });
});

/** A minimal RIS reader: tag lines, one value each, records end at ER. */
function readRis(text: string) {
  const recs: Record<string, string[]>[] = [];
  let cur: Record<string, string[]> | null = null;
  for (const line of text.split("\r\n")) {
    const m = /^([A-Z][A-Z0-9]) {2}- ?(.*)$/.exec(line);
    if (!m) {
      expect(line).toBe("");
      continue;
    }
    if (m[1] === "TY") cur = {};
    if (!cur) throw new Error("tag outside a record");
    cur[m[1]] = [...(cur[m[1]] ?? []), m[2]];
    if (m[1] === "ER") {
      recs.push(cur);
      cur = null;
    }
  }
  return recs;
}

describe("RIS", () => {
  it("maps types, fields and the note, field by field", () => {
    const t = sample();
    const { text, included, left } = risText(t, { leaveOutAbstracts: false });
    const recs = readRis(text);
    expect(included).toBe(2);
    expect(left).toBe(1);
    expect(recs).toHaveLength(2);
    const a = recs[0];
    expect(a.TY).toEqual(["JOUR"]);
    expect(a.AU).toEqual(["Braun, Virginia", "Clarke, Victoria"]);
    expect(a.TI).toEqual(["Using thematic analysis in psychology"]);
    expect(a.T2).toEqual(["Qualitative Research in Psychology"]);
    expect(a.JO).toBeUndefined();
    expect(a.PY).toEqual(["2006"]);
    expect(a.VL).toEqual(["3"]);
    expect(a.IS).toEqual(["2"]);
    expect(a.SP).toEqual(["77"]);
    expect(a.EP).toEqual(["101"]);
    expect(a.PB).toEqual(["Informa UK Limited"]);
    expect(a.DO).toEqual(["10.1191/1478088706qp063oa"]);
    expect(a.UR).toEqual(["https://doi.org/10.1191/1478088706qp063oa"]);
    expect(a.AB?.[0]).toContain("Thematic analysis is a poorly demarcated");
    expect(a.M2).toBeUndefined();
    expect(recs[1].TY).toEqual(["BOOK"]);
    expect(risType("book-chapter")).toBe("CHAP");
    expect(risType("posted-content")).toBe("GEN");
    expect(risType("report")).toBe("RPRT");
    expect(risType("dissertation")).toBe("THES");
    expect(risType("proceedings-article")).toBe("CONF");
  });

  it("escapes the note as HTML, wraps each column in <p>, and writes no apostrophe guard", () => {
    const { text } = risText(sample(), { leaveOutAbstracts: false });
    const n1 = readRis(text)[0].N1[0];
    expect(n1).toContain(
      "<p><b>Method</b>: Thematic analysis,<br>six phases: &quot;familiarise&quot; &amp; code &lt;b&gt;bold&lt;/b&gt;</p>",
    );
    expect(n1).toContain("=HYPERLINK");
    expect(n1).not.toContain("'=HYPERLINK");
  });

  it("a cell can't inject tags: line breaks are flattened in every value", () => {
    const t = sample();
    t.rows[0].bib.title = "Title\nER  - \nTY  - JOUR";
    t.rows[0].notes[t.cols[0].id] = "line\nER  - ";
    const { text } = risText(t, { leaveOutAbstracts: false, columnsInExtra: true });
    expect(readRis(text)).toHaveLength(2);
  });

  it("leaves abstracts out on request", () => {
    expect(risText(sample(), { leaveOutAbstracts: true }).text).not.toContain("AB  -");
  });

  it("includes a row finished by hand with a title, and says how many were left out", () => {
    const t = sample();
    t.rows[2].bib.title = "A thing I typed";
    t.rows[2].edited.title = true;
    const r = risText(t, { leaveOutAbstracts: false });
    expect(r.included).toBe(3);
    expect(r.left).toBe(0);
    expect(readRis(r.text)[2].TY).toEqual(["GEN"]);
  });

  it("the Extra option writes one M2 line per column, newlines as ' / '", () => {
    const { text } = risText(sample(), { leaveOutAbstracts: true, columnsInExtra: true });
    const a = readRis(text)[0];
    expect(a.M2).toContain(
      'Method: Thematic analysis, / six phases: "familiarise" & code < b>bold< /b>',
    );
    expect(a.M2.every((l) => !l.includes("\n"))).toBe(true);
  });

  it("keeps tag-like text in Extra by spacing a '<' before a letter, slash, ! or ?", () => {
    expect(extraValue("a<b>c")).toBe("a< b>c");
    expect(extraValue("x<y")).toBe("x< y");
    expect(extraValue("<!x; <?y; a<b>")).toBe("< !x; < ?y; a< b>");
    expect(extraValue("</i>")).toBe("< /i>");
    expect(extraValue("p < 0.05, <5, n<30")).toBe("p < 0.05, <5, n<30");
  });

  it("puts a conference's container in C3, and gives a thesis or dataset none; datasets are DATA", () => {
    expect(risType("dataset")).toBe("DATA");
    const t = sample();
    for (const [type, tags] of [
      ["proceedings-article", { C3: ["Qualitative Research in Psychology"], T2: undefined }],
      ["dissertation", { C3: undefined, T2: undefined }],
      ["dataset", { C3: undefined, T2: undefined }],
    ] as const) {
      if (t.rows[0].rec) t.rows[0].rec.type = type;
      const a = readRis(risText(t, { leaveOutAbstracts: true, columnsInExtra: false }).text)[0];
      expect(a.C3).toEqual(tags.C3);
      expect(a.T2).toEqual(tags.T2);
    }
  });

  it("names Zotero reads as fields get ' (matrix)'", () => {
    expect(extraKey("Method")).toBe("Method");
    expect(extraKey("Level of evidence")).toBe("Level of evidence");
    expect(extraKey("Notes")).toBe("Notes");
    expect(extraKey("Title")).toBe("Title (matrix)");
    expect(extraKey("Abstract")).toBe("Abstract (matrix)");
    expect(extraKey("Language")).toBe("Language (matrix)");
    expect(extraKey("Original Date")).toBe("Original Date (matrix)");
    expect(extraKey("Author")).toBe("Author (matrix)");
    expect(extraKey("Type")).toBe("Type (matrix)");
    expect(extraKey("Why: this")).toBe("Why this");
  });

  it("every preset column is safe as it stands, and the key list holds Zotero's own names", () => {
    for (const p of Object.values(PRESETS)) for (const c of p.cols) expect(extraKey(c)).toBe(c);
    for (const k of [
      "title",
      "abstract-note",
      "doi",
      "publication-title",
      "container-title",
      "author",
      "editor",
      "type",
    ])
      expect(EXTRA_KEYS.has(k)).toBe(true);
    expect(normalizeExtraKey("Original Date")).toBe("original-date");
    expect(normalizeExtraKey("originalDate")).toBe("original-date");
  });
});

describe("DOIs and files", () => {
  it("lists the DOIs of accepted rows, one per line, no duplicates", () => {
    const t = sample();
    expect(doiList(t)).toEqual({ text: "10.1191/1478088706qp063oa\n10.1000/book", count: 2 });
  });
  it("names the file with the date", () => {
    expect(filename("csv", new Date("2026-12-12T10:00:00Z"))).toBe(
      "literature-matrix-2026-12-12.csv",
    );
  });
  it("xlsx cells are all strings, with a Sources sheet unless left out", () => {
    const s = xlsxSheets(sample(), { leaveOutAbstracts: false });
    expect(s.map((x) => x.sheet)).toEqual(["Matrix", "Sources"]);
    expect(s[0].stickyRowsCount).toBe(1);
    expect(s[0].data.flat().every((c) => c.type === String)).toBe(true);
    expect(xlsxSheets(sample(), { leaveOutAbstracts: false, leaveOutSources: true })).toHaveLength(
      1,
    );
  });
});

describe("table", () => {
  it("merges duplicates on the DOI, or title + year + first author, and counts them", () => {
    const t = emptyTable();
    const mk = (r: Rec) => {
      const row = newRow("x");
      setRec(row, r, "2026-12-12", false);
      return row;
    };
    expect(
      appendRows(t, [
        mk(rec()),
        mk(rec({ doi: "10.1/other", title: "Another study of things", year: 2010 })),
      ]),
    ).toMatchObject({ added: 2, merged: 0 });
    const again = appendRows(t, [
      mk(rec()),
      mk(rec({ doi: "10.9/other-doi", title: "Another study of things", year: 2010 })),
      mk(rec({ doi: "10.9/x", title: "Third", year: 2001 })),
    ]);
    expect(again).toMatchObject({ added: 2, merged: 1 });
    expect(t.rows).toHaveLength(4);
  });

  it("a different year or first author is no duplicate", () => {
    const t = emptyTable();
    const mk = (r: Rec) => {
      const row = newRow("x");
      setRec(row, r, "2026-12-12", false);
      row.rec = null;
      row.bib.doi = "";
      return row;
    };
    appendRows(t, [mk(rec())]);
    expect(
      appendRows(t, [
        mk(rec({ year: 2007 })),
        mk(rec({ authors: [{ family: "Other", given: "X" }] })),
      ]),
    ).toMatchObject({ added: 2, merged: 0 });
  });

  it("stops at 200 rows", () => {
    const t = emptyTable();
    const rows = Array.from({ length: 205 }, (_, i) => {
      const r = newRow(`r${i}`);
      r.bib.title = `Title ${i}`;
      r.bib.year = "2020";
      return r;
    });
    expect(appendRows(t, rows)).toMatchObject({ added: 200, full: 5 });
  });

  it("a re-match keeps typed notes and never overwrites a hand-edited cell", () => {
    const t = sample();
    const row = t.rows[0];
    row.bib.title = "My own title";
    row.edited.title = true;
    setRec(row, rec({ doi: "10.5/new", title: "Better title" }), "2026-12-13", true);
    expect(row.bib.title).toBe("My own title");
    expect(row.bib.doi).toBe("10.5/new");
    expect(row.notes[t.cols[1].id]).toContain("Thematic analysis");
    expect(bibFromRec(rec()).citation).toBe("Braun & Clarke, 2006");
  });

  it("a preset keeps typed text: columns map by name, typed ones that aren't in the new list stay", () => {
    const t = sample();
    const method = t.cols[1].id;
    setColumns(t, PRESETS.nursing.cols, "nursing");
    expect(t.cols.map((c) => c.name)).toContain("Design");
    expect(t.cols.some((c) => c.id === method)).toBe(true);
    expect(t.rows[0].notes[method]).toContain("Thematic analysis");
    // A column nothing was typed in and the new list lacks is gone; one with text stays.
    expect(t.cols.map((c) => c.name)).not.toContain("Notes");
    expect(t.cols.map((c) => c.name)).toContain("Purpose");
  });

  it("parses a line of headings, comma or tab separated", () => {
    expect(parseHeadings("Aim, Method ,Sample")).toEqual(["Aim", "Method", "Sample"]);
    expect(parseHeadings("Aim\tMethod\tSample size, n")).toEqual([
      "Aim",
      "Method",
      "Sample size, n",
    ]);
  });

  it("storage: a saved table comes back and anything unexpected is dropped", () => {
    const t = sample();
    const back = revive(JSON.parse(snapshot(t)));
    expect(back?.rows).toHaveLength(3);
    expect(back?.rows[0].notes[t.cols[1].id]).toContain("Thematic");
    expect(
      revive({ cols: [{ id: 1 }], rows: [{ state: "evil", bib: { title: { x: 1 } } }] })?.rows[0]
        .state,
    ).toBe("pending");
    expect(revive("nope")).toBeNull();
    expect(revive({ cols: [], rows: "x" })).toBeNull();
  });
});

describe("what the files and saving keep", () => {
  const opts = { leaveOutAbstracts: false };
  const table = (): Table => {
    const t = emptyTable("general");
    const a = newRow("Braun V. (2006). Using thematic analysis");
    setRec(a, rec(), "2026-12-12", true);
    a.edited.source = true;
    a.bib.source = "QRP";
    a.notes[t.cols[0].id] = "my purpose";
    t.rows.push(a);
    const b = newRow("Some pasted reference, 1999, that was not found");
    applyOutcome(b, { state: "notfound", rec: null, candidates: [], why: "x" }, "2026-12-12");
    t.rows.push(b);
    const c = newRow("Foucault, M. (1977). Discipline and punish. Pantheon.");
    keepMine(c);
    t.rows.push(c);
    return t;
  };

  it("an unmatched row's pasted text is in the files, and comes back as the pasted text", () => {
    const t = table();
    expect(matrixCells(t, opts)[2][2]).toBe("Some pasted reference, 1999, that was not found");
    const back = importCsv(csvText(t, opts)) as Table;
    expect(back.rows[1].input).toBe("Some pasted reference, 1999, that was not found");
    expect(back.rows[1].bib.title).toBe("");
    expect(back.rows[1].edited.title).toBeUndefined();
    expect(back.rows[1].state).toBe("notfound");
    expect(back.rows[1].confirmed).toBe(false);
  });

  it("a re-opened row keeps its record, its edit marks and its kept-text flag", () => {
    const back = importCsv(csvText(table(), opts)) as Table;
    const a = back.rows[0];
    expect(a.rec).toMatchObject({
      volume: "3",
      issue: "2",
      pages: "77-101",
      type: "journal-article",
      container: "Qualitative Research in Psychology",
      source: "Crossref",
    });
    expect(a.rec?.authors[0]).toEqual({ family: "Braun", given: "Virginia" });
    expect(a.edited).toEqual({ source: true });
    expect(a.confirmed).toBe(true);
    expect(a.fetched).toBe("2026-12-12");
    expect(back.rows[2].kept).toBe(true);
    // The RIS from the re-opened table has the volume and pages again.
    const ris = risText(back, opts).text;
    expect(ris).toContain("VL  - 3");
    expect(ris).toContain("SP  - 77");
    expect(ris).toContain("T2  - QRP");
  });

  it("a visitor's own Abstract column survives a file written without abstracts", () => {
    const t = emptyTable("own");
    t.cols = [
      { id: "c1", name: "Abstract" },
      { id: "c2", name: "Method" },
    ];
    const r = newRow("x");
    setRec(r, rec(), "2026-12-12", false);
    r.notes.c1 = "my summary";
    t.rows.push(r);
    const back = importCsv(csvText(t, { leaveOutAbstracts: true })) as Table;
    expect(back.cols.map((c) => c.name)).toEqual(["Abstract", "Method"]);
    expect(back.rows[0].notes[back.cols[0].id]).toBe("my summary");
    expect(back.rows[0].abstract).toBe("");
  });

  it("the copied table's HTML guards a cell that starts like a formula", () => {
    const t = sample();
    const html = htmlTable(t, opts);
    expect(html).toContain("<td>&#39;=HYPERLINK(");
    expect(html).not.toContain("<td>=HYPERLINK");
  });

  it("the RIS leaves out empty rows and kept text, and says how many were left out", () => {
    const t = table();
    const blank = newRow("");
    blank.confirmed = true;
    t.rows.push(blank);
    expect(risRows(t)).toHaveLength(1);
    expect(risText(t, opts)).toMatchObject({ included: 1, left: 3 });
  });

  it("merging duplicates joins notes and keeps a typed abstract and typed-over cells", () => {
    const t = emptyTable("general");
    const a = newRow("a");
    setRec(a, rec(), "2026-12-12", false);
    a.notes[t.cols[1].id] = "note A";
    const b = newRow("b");
    setRec(b, rec(), "2026-12-12", true);
    b.notes[t.cols[1].id] = "note B";
    b.abstract = "my abstract";
    b.abstractFrom = "you";
    b.edited.title = true;
    b.bib.title = "My title";
    t.rows.push(a, b);
    expect(mergeDuplicates(t)).toBe(1);
    expect(t.rows).toHaveLength(1);
    expect(t.rows[0].notes[t.cols[1].id]).toBe("note A\n\nnote B");
    expect(t.rows[0].abstract).toBe("my abstract");
    expect(t.rows[0].bib.title).toBe("My title");
  });

  it("saving drops the abstract from each record, and a record not shaped like one is dropped on restore", () => {
    const t = table();
    t.rows[0].abstract = "kept once on the row";
    const text = snapshot(t);
    expect(text.match(/Thematic analysis is a poorly demarcated/g)).toBeNull();
    const back = revive(JSON.parse(text)) as Table;
    expect(back.rows[0].abstract).toBe("kept once on the row");
    expect(back.rows[0].rec?.volume).toBe("3");
    const bad = JSON.parse(text);
    bad.rows[0].rec = { doi: "10.1/x" };
    bad.rows[0].candidates = [{ title: 3 }];
    const r = revive(bad) as Table;
    expect(r.rows[0].rec).toBeNull();
    expect(r.rows[0].candidates).toEqual([]);
  });

  it("opening a file stops at 30 columns", () => {
    const head = [
      "Citation",
      "Authors",
      "Title",
      "Source",
      "Year",
      "DOI",
      "State",
      "Abstract",
      ...Array.from({ length: 40 }, (_, i) => `C${i}`),
    ];
    const csv = toCsv([head, head.map(() => "")]);
    expect((importCsv(csv) as Table).cols).toHaveLength(30);
  });
});

describe("saving and restoring", () => {
  const fake = () => {
    const m = new Map<string, string>();
    return {
      m,
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  };
  const own = (note: string): Table => {
    const t = emptyTable("general");
    const r = newRow("x");
    setRec(r, rec(), "2026-12-12", false);
    r.notes[t.cols[0].id] = note;
    t.rows.push(r);
    return t;
  };

  it("what was saved comes back after a reload, notes and record included", () => {
    const st = fake();
    saveTable(st, own("my purpose"));
    const back = loadSaved(st);
    expect(back?.table.rows).toHaveLength(1);
    expect(back?.table.rows[0].notes[back.table.cols[0].id]).toBe("my purpose");
    expect(back?.table.rows[0].rec?.volume).toBe("3");
  });

  it("an empty table is nothing to offer", () => {
    const st = fake();
    saveTable(st, emptyTable("general"));
    expect(loadSaved(st)).toBeNull();
  });

  it("saving over a table the visitor hasn't answered for keeps the earlier one under a second key", () => {
    const st = fake();
    saveTable(st, own("earlier"));
    const first = loadSaved(st);
    saveTable(st, own("newer"), first?.raw);
    expect(st.m.get(PREV_KEY)).toBe(first?.raw);
    expect(
      loadSaved(st)?.table.rows[0].notes[(loadSaved(st) as { table: Table }).table.cols[0].id],
    ).toBe("newer");
  });

  it("clearing removes both", () => {
    const st = fake();
    saveTable(st, own("a"), snapshot(own("b")));
    dropSaved(st);
    expect(st.m.has(STORE_KEY)).toBe(false);
    expect(st.m.has(PREV_KEY)).toBe(false);
  });

  it("a saved table with something wrong in it is dropped, not trusted", () => {
    const st = fake();
    st.setItem(STORE_KEY, JSON.stringify({ cols: "no", rows: [] }));
    expect(loadSaved(st)).toBeNull();
  });
});
