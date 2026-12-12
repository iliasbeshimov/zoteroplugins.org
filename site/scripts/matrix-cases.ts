/**
 * Builds the matcher's test cases (test/fixtures/matrix/cases.json) from the reference lists of six
 * recent review articles, as deposited in Crossref. Lists that deposit the printed reference
 * ("unstructured") give the real string; lists that deposit parts give a string built from the
 * parts; lists that deposit only a DOI give a reference formatted from the cited record. The truth
 * for each case is the DOI the citing article deposited (or printed). One request at a time, no
 * email or key. Run: node scripts/matrix-cases.ts
 */
import { readFileSync, writeFileSync } from "node:fs";

const OUT = new URL("../test/fixtures/matrix/cases.json", import.meta.url);
const ARTICLES = {
  nursing: { doi: "10.1016/j.iccn.2026.104421", take: 16 },
  education: { doi: "10.1080/19415257.2026.2734910", take: 14 },
  psychology: { doi: "10.3390/adolescents4030024", take: 16 },
  management: { doi: "10.1177/15480518241265399", take: 14 },
  publichealth: { doi: "10.1155/2024/4079061", take: 12 },
  socialwork: { doi: "10.1332/27551768y2026d000000105", take: 16 },
};

type Ref = Record<string, string>;
export interface Case {
  id: string;
  list: string;
  style: string;
  text: string;
  /** The DOI of the right record, or null where no record should be accepted. */
  truth: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function get(url: string) {
  await sleep(1100);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return (await r.json()) as { message: Record<string, unknown> };
}

const stride = <T>(xs: T[], n: number) => {
  if (xs.length <= n) return xs;
  const step = xs.length / n;
  return Array.from({ length: n }, (_, i) => xs[Math.floor(i * step)]);
};

const PRINTED_DOI = /\bdoi:?\s*(10\.\d{4,9}\/[^\s,;]+?)[.,;]?\s*$/i;

type Person = { family?: string; given?: string; name?: string };
const initials = (g = "") =>
  g
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((p) => `${p[0]}.`)
    .join(" ");
const vInitials = (g = "") =>
  g
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((p) => p[0])
    .join("");

function format(m: Record<string, unknown>, style: "apa" | "vancouver" | "title") {
  const authors = ((m.author as Person[]) ?? []).slice(0, 6);
  const title = ((m.title as string[]) ?? [""])[0].replace(/<[^>]+>/g, "");
  const container = ((m["container-title"] as string[]) ?? [""])[0];
  const year = (m.issued as { "date-parts": number[][] })?.["date-parts"]?.[0]?.[0] ?? "";
  const vol = (m.volume as string) ?? "";
  const iss = (m.issue as string) ?? "";
  const page = (m.page as string) ?? "";
  if (style === "title") return title;
  if (style === "apa") {
    const a = authors
      .map((p) => (p.family ? `${p.family}, ${initials(p.given)}` : p.name))
      .join(", ");
    return `${a} (${year}). ${title}. ${container}${vol ? `, ${vol}` : ""}${iss ? `(${iss})` : ""}${page ? `, ${page}` : ""}.`;
  }
  const a = authors
    .map((p) => (p.family ? `${p.family} ${vInitials(p.given)}` : p.name))
    .join(", ");
  return `${a}. ${title}. ${container}. ${year}${vol ? `;${vol}` : ""}${iss ? `(${iss})` : ""}${page ? `:${page}` : ""}.`;
}

const cases: Case[] = [];
for (const [list, { doi, take }] of Object.entries(ARTICLES)) {
  const refs = (await get(`https://api.crossref.org/works/${encodeURIComponent(doi)}`)).message
    .reference as Ref[];
  const usable = refs.filter((r) => {
    if (list === "socialwork") return PRINTED_DOI.test(r.unstructured ?? "");
    return !!r.DOI;
  });
  let n = 0;
  for (const r of stride(usable, take)) {
    n++;
    const id = `${list}-${n}`;
    if (list === "socialwork") {
      const full = r.unstructured.replace(/\s+/g, " ").trim();
      const truth = PRINTED_DOI.exec(full)?.[1].toLowerCase() ?? null;
      cases.push({ id: `${id}-with-doi`, list, style: "printed, DOI included", text: full, truth });
      cases.push({
        id: `${id}-no-doi`,
        list,
        style: "printed, DOI removed",
        text: full.replace(/[,.]?\s*doi:?\s*10\.\S+\s*$/i, "").trim(),
        truth,
      });
      continue;
    }
    const truth = r.DOI.toLowerCase();
    if (r.unstructured) {
      cases.push({
        id,
        list,
        style: "printed",
        text: r.unstructured.replace(/\s+/g, " ").trim(),
        truth,
      });
    } else if (r.author && r["article-title"] && r["journal-title"] && r.year) {
      cases.push({
        id,
        list,
        style: "from parts",
        text: `${r.author}, et al. (${r.year}). ${r["article-title"]}. ${r["journal-title"]}${r.volume ? `, ${r.volume}` : ""}${r["first-page"] ? `, ${r["first-page"]}` : ""}.`,
        truth,
      });
    } else {
      const m = (await get(`https://api.crossref.org/works/${encodeURIComponent(truth)}`)).message;
      const style = (["apa", "vancouver", "title"] as const)[n % 3 === 0 ? 2 : n % 2];
      const text = format(m, style);
      if (text.length > 20) cases.push({ id, list, style: `formatted ${style}`, text, truth });
    }
  }
  console.log(list, usable.length, cases.length);
}
writeFileSync(OUT, `${JSON.stringify(cases, null, 1)}\n`);
console.log("wrote", cases.length, readFileSync(OUT, "utf8").length);
