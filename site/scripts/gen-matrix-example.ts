/**
 * Writes src/lib/matrix/example.data.json: the five papers of the page's example table, fetched from
 * Crossref with their abstracts as plain text. Each must carry a CC BY 4.0 licence on the version of
 * record, or this stops: the example shows their abstracts, which is only allowed under that licence.
 * One request at a time, no email or key. Run: node scripts/gen-matrix-example.ts
 */
import { writeFileSync } from "node:fs";
import { fromCrossref } from "../src/lib/matrix/records.ts";

const DOIS = [
  "10.3390/nursrep14020078",
  "10.3390/nursrep15050138",
  "10.3390/nursrep15010001",
  "10.3390/nursrep14020074",
  "10.3390/healthcare11081060",
];
const BY = "https://creativecommons.org/licenses/by/4.0/";
const out = [];
for (const doi of DOIS) {
  await new Promise((r) => setTimeout(r, 1100));
  const m = (
    (await (await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`)).json()) as {
      message: Record<string, unknown>;
    }
  ).message;
  const lic = (m.license as { URL: string; "content-version": string }[]).find(
    (l) => l.URL === BY && l["content-version"] === "vor",
  );
  if (!lic) throw new Error(`${doi}: no CC BY 4.0 licence on the version of record`);
  const rec = fromCrossref(m);
  if (!rec?.abstract) throw new Error(`${doi}: no abstract`);
  out.push({
    ...rec,
    pages: rec.pages || String(m["article-number"] ?? ""),
    license: BY,
    issuedDate: (m.issued as { "date-parts": number[][] })["date-parts"][0].join("-"),
  });
}
writeFileSync(
  new URL("../src/lib/matrix/example.data.json", import.meta.url),
  `${JSON.stringify(out, null, 2)}\n`,
);
console.log("wrote", out.length);
