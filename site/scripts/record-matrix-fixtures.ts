/**
 * Records the catalogue answers the matrix tests run against (test/fixtures/matrix/net.json) by
 * running every test case through the page's own lookup code against the live services, one request
 * at a time and at least a second apart, with no email or key. Answers already saved are reused, so
 * the run can be stopped and resumed. Run: node scripts/record-matrix-fixtures.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Client } from "../src/lib/matrix/net.ts";
import { resolveEntry } from "../src/lib/matrix/resolve.ts";
import { classify } from "../src/lib/matrix/split.ts";

const DIR = new URL("../test/fixtures/matrix/", import.meta.url);
const NET = new URL("net.json", DIR);
const saved: Record<string, { status: number; body: unknown }> = existsSync(NET)
  ? JSON.parse(readFileSync(NET, "utf8"))
  : {};

type J = Record<string, unknown>;
const KEEP = [
  "DOI",
  "title",
  "author",
  "issued",
  "type",
  "container-title",
  "volume",
  "issue",
  "page",
  "publisher",
  "ISBN",
  "URL",
];
// Abstracts are other people's text: they are never written to the fixtures. (The abstract tests use
// the five CC BY example papers, in a hand-made OpenAlex answer.)
const pick = (o: J) => {
  const out: J = {};
  for (const k of KEEP) if (o[k] !== undefined) out[k] = o[k];
  return out;
};
function trim(url: string, body: J): unknown {
  if (url.includes("api.crossref.org/works?")) {
    const m = body.message as J;
    return { message: { items: ((m?.items as J[]) ?? []).map((i) => pick(i)) } };
  }
  if (url.includes("api.crossref.org/works/")) return { message: pick(body.message as J) };
  if (url.includes("api.datacite.org")) {
    const a = ((body.data as J)?.attributes ?? {}) as J;
    return {
      data: {
        attributes: {
          doi: a.doi,
          titles: a.titles,
          creators: a.creators,
          publicationYear: a.publicationYear,
          types: a.types,
          descriptions: [],
          publisher: a.publisher,
          container: a.container,
        },
      },
    };
  }
  return body;
}

let lastReal = 0;
let fresh = 0;
const net = {
  now: () => Date.now(),
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  fetch: async (url: string, init: { signal: AbortSignal }) => {
    if (url.startsWith("https://api.openalex.org/") && !saved[url])
      return { status: 200, json: async () => ({ results: [] }), headers: { get: () => null } };
    const hit = saved[url];
    if (hit)
      return { status: hit.status, json: async () => hit.body, headers: { get: () => null } };
    const wait = lastReal + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastReal = Date.now();
    const res = await fetch(url, { signal: init.signal });
    const raw = res.status === 200 ? ((await res.json()) as J) : {};
    if (res.status === 200 || res.status === 404) {
      saved[url] = { status: res.status, body: res.status === 200 ? trim(url, raw) : {} };
      if (++fresh % 10 === 0) writeFileSync(NET, JSON.stringify(saved));
      console.log(res.status, url.slice(0, 110));
    }
    return { status: res.status, json: async () => raw, headers: res.headers };
  },
};

const cases = [
  ...(JSON.parse(readFileSync(new URL("cases.json", DIR), "utf8")) as { text: string }[]),
  ...(JSON.parse(readFileSync(new URL("cases-manual.json", DIR), "utf8")) as { text: string }[]),
  ...(JSON.parse(readFileSync(new URL("cases-title.json", DIR), "utf8")) as { text: string }[]),
];
const client = new Client(net);
for (const c of cases) {
  const out = await resolveEntry(classify(c.text), client);
  if (out.state === "error") console.log("ERROR", out.why, c.text.slice(0, 60));
}
writeFileSync(NET, JSON.stringify(saved));
console.log("saved", Object.keys(saved).length, "answers;", client.requests, "requests this run");
