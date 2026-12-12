/**
 * CSV for the table: UTF-8 with a byte order mark, CRLF, every field quoted. A cell that a
 * spreadsheet would run as a formula (a first character of = + - @, a tab or a carriage return) gets
 * a leading apostrophe; one that already starts with apostrophes before such a character gets one
 * more, so reading the file back takes exactly one off.
 */

const TRIGGER = /^'*[=+\-@\t\r]/;
const STARTS = /^[=+\-@\t\r]/;

/** Text safe to put in a spreadsheet cell. */
export const guardCell = (v: string): string => (STARTS.test(v) || TRIGGER.test(v) ? `'${v}` : v);

/** Undoes guardCell. */
export const unguardCell = (v: string): string =>
  v.startsWith("'") && TRIGGER.test(v.slice(1)) ? v.slice(1) : v;

const quote = (v: string) => `"${v.replace(/"/g, '""')}"`;

export function toCsv(rows: string[][]): string {
  const body = rows.map((r) => r.map((c) => quote(guardCell(c))).join(",")).join("\r\n");
  return `﻿${body}\r\n`;
}

/** Reads CSV text (quotes, doubled quotes, commas and line breaks inside quotes, CRLF or LF) into rows of fields. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let any = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      any = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
      any = true;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      if (any || field) {
        row.push(field);
        rows.push(row);
      }
      row = [];
      field = "";
      any = false;
    } else {
      field += ch;
      any = true;
    }
  }
  if (any || field) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
