/**
 * Builds test/fixtures/matrix/cases-title.json: the same papers as the test set, entered as their title
 * on its own (what the page's placeholder invites). Books and reports come from the hand-decided
 * no-DOI cases; ordinary articles from the generated lists, with the DOI as the truth.
 * Run: node scripts/matrix-title-cases.ts, then record with scripts/record-matrix-fixtures.ts.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { titleGuess } from "../src/lib/matrix/text.ts";

const DIR = new URL("../test/fixtures/matrix/", import.meta.url);
type Case = {
  id: string;
  list: string;
  style: string;
  text: string;
  truth: string | null;
  alt?: string[];
  note?: string;
};
const manual = JSON.parse(readFileSync(new URL("cases-manual.json", DIR), "utf8")) as Case[];
const generated = JSON.parse(readFileSync(new URL("cases.json", DIR), "utf8")) as Case[];

// Titles typed by hand for the books and reports whose reference does not parse cleanly.
const BOOKS: Record<string, string> = {
  "nodoi-1": "Social learning theory",
  "nodoi-2": "Social foundations of thought and action: A social cognitive theory",
  "nodoi-3": "Exchange and power in social life",
  "nodoi-4": "A secure base: Parent-child attachment and healthy human development",
  "nodoi-5": "Attachment and loss: Vol. 2: Separation",
  "nodoi-6": "A Report on the Banality of Evil",
  "nodoi-7": "Misbehavior in organizations: Theory, research and management",
  "nodoi-8": "Insomnia: psychological assessment and management",
  "nodoi-9": "Designing emotions",
  "nodoi-13": "White Benevolence: Racism and Colonial Violence in the Helping Professions",
  "nodoi-15":
    "Closing the Gap in a Generation: Health Equity through Action on the Social Determinants of Health",
  "nodoi-18": "First Peoples, Second Class Treatment",
  "nodoi-20": "My Cat Makes me Happy: What Children and Youth Say about Measuring Their Well-Being",
  "r4-foucault": "Discipline and Punish: The Birth of the Prison",
};
const out: Case[] = [];
for (const m of manual) {
  const t = BOOKS[m.id];
  if (t)
    out.push({
      id: `title-${m.id}`,
      list: "title-only",
      style: "book title alone",
      text: t,
      truth: m.truth,
      alt: m.alt,
      note: m.note,
    });
}
// Every fifth generated case that has a DOI and a title long enough to stand alone.
let n = 0;
for (const c of generated) {
  if (!c.truth || c.id.includes("no-doi")) continue;
  const t = (titleGuess(c.text) ?? "").replace(/[.]+$/, "").trim();
  if (t.split(/\s+/).length < 4 || t.startsWith("(")) continue;
  if (n++ % 4 !== 0) continue;
  out.push({
    id: `title-${c.id}`,
    list: "title-only",
    style: "article title alone",
    text: t,
    truth: c.truth,
    alt: c.alt,
  });
}
writeFileSync(new URL("cases-title.json", DIR), `${JSON.stringify(out, null, 1)}\n`);
console.log(out.length, "title-only cases");
