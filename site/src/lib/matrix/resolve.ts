import {
  batchable,
  crossrefSearch,
  crossrefWork,
  dataciteWork,
  OPENALEX_BATCH,
  openAlexBatch,
} from "./endpoints.ts";
import {
  judgeIdentifier,
  judgeIdentifierInRef,
  judgeSearch,
  matchText,
  type Verdict,
} from "./match.ts";
import type { Client } from "./net.ts";
import { fromCrossref, fromDataCite, invertedToText, type Rec } from "./records.ts";
import type { Entry } from "./split.ts";

export type Outcome =
  | Verdict
  | { state: "error"; rec: null; candidates: Rec[]; why: string; down: boolean }
  | { state: "cancelled"; rec: null; candidates: Rec[]; why: string };

type Got =
  | { rec: Rec }
  | { none: true }
  | { fail: "limited" | "down" | "budget" }
  | { cancelled: true };

type J = Record<string, unknown>;

/** A DOI: Crossref first, DataCite when Crossref has no such DOI. */
export async function byDoi(doi: string, client: Client): Promise<Got> {
  // arXiv's DOIs are DataCite's: ask it first, so Crossref being down doesn't hide them.
  const order: ("crossref" | "datacite")[] = /^10\.48550\/arxiv\./i.test(doi)
    ? ["datacite", "crossref"]
    : ["crossref", "datacite"];
  for (const who of order) {
    const r =
      who === "crossref"
        ? await client.get(crossrefWork(doi), "Crossref:work")
        : await client.get(dataciteWork(doi), "DataCite:work");
    if (r.kind === "cancelled") return { cancelled: true };
    if (r.kind === "failed") return { fail: r.why };
    if (r.kind === "ok") {
      const rec =
        who === "crossref" ? fromCrossref((r.json as J)?.message as J) : fromDataCite(r.json);
      if (rec) return { rec };
    }
  }
  return { none: true };
}

const arxivDoi = (id: string) => `10.48550/arxiv.${id.replace(/v\d+$/i, "")}`;

/** Finds the record for one entry. One request at a time; the caller waits. */
export async function resolveEntry(entry: Entry, client: Client): Promise<Outcome> {
  const fail = (why: "limited" | "down" | "budget"): Outcome => ({
    state: "error",
    rec: null,
    candidates: [],
    why: "Couldn't check: the lookup service didn't answer",
    down: why === "down",
  });
  const cancelled: Outcome = { state: "cancelled", rec: null, candidates: [], why: "" };

  // Identifiers first: the DOI as printed (two readings at most), else the arXiv number.
  const tries = [
    ...entry.dois.slice(0, 2),
    ...(entry.arxiv && !entry.dois.length ? [arxivDoi(entry.arxiv)] : []),
  ];
  let sawFail: "limited" | "down" | "budget" | null = null;
  for (const doi of tries) {
    const got = await byDoi(doi, client);
    if ("cancelled" in got) return cancelled;
    if ("fail" in got) {
      sawFail = got.fail;
      break;
    }
    if ("rec" in got) {
      return entry.kind === "doi" || entry.kind === "arxiv"
        ? judgeIdentifier(got.rec)
        : judgeIdentifierInRef(entry.text, got.rec);
    }
  }
  if (sawFail) return fail(sawFail);
  if (entry.kind === "doi" || entry.kind === "arxiv") {
    return {
      state: "notfound",
      rec: null,
      candidates: [],
      why: "No record for this identifier in Crossref or DataCite",
    };
  }

  // A reference or a title: ask Crossref's bibliographic search.
  const query = matchText(entry.text).replace(/\s+/g, " ").trim().slice(0, 500);
  if (query.length < 8)
    return { state: "notfound", rec: null, candidates: [], why: "Too little text to search" };
  const s = await client.get(crossrefSearch(query), "Crossref:search");
  if (s.kind === "cancelled") return cancelled;
  if (s.kind === "failed") return fail(s.why);
  if (s.kind === "notfound")
    return { state: "notfound", rec: null, candidates: [], why: "nothing close came back" };
  const items = (((s.json as J)?.message as J)?.items as J[] | undefined) ?? [];
  const recs = items.map((i) => fromCrossref(i)).filter((r): r is Rec => !!r);
  return judgeSearch(entry.text, entry.kind === "title" ? "title" : "ref", recs);
}

/** Abstracts OpenAlex has for DOIs Crossref gave none for: DOI to text. Stops quietly when OpenAlex refuses. */
export async function fetchAbstracts(dois: string[], client: Client): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const todo = [...new Set(dois.filter(batchable))];
  for (let i = 0; i < todo.length; i += OPENALEX_BATCH) {
    const chunk = todo.slice(i, i + OPENALEX_BATCH);
    const r = await client.get(openAlexBatch(chunk), "OpenAlex:batch");
    if (r.kind !== "ok") break;
    for (const w of ((r.json as J)?.results as J[] | undefined) ?? []) {
      const doi = String(w.doi ?? "")
        .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
        .toLowerCase();
      const text = invertedToText(w.abstract_inverted_index);
      if (doi && text) out.set(doi, text);
    }
  }
  return out;
}

/** Up to three records for a reference or title, for the "Wrong paper?" picker; the folded look-alikes come as one. */
export async function searchCandidates(
  text: string,
  client: Client,
): Promise<{ recs: Rec[] } | { fail: true } | { cancelled: true }> {
  const query = matchText(text).replace(/\s+/g, " ").trim().slice(0, 500);
  if (query.length < 8) return { recs: [] };
  const s = await client.get(crossrefSearch(query), "Crossref:search");
  if (s.kind === "cancelled") return { cancelled: true };
  if (s.kind !== "ok") return s.kind === "notfound" ? { recs: [] } : { fail: true };
  const items = (((s.json as J)?.message as J)?.items as J[] | undefined) ?? [];
  return { recs: items.map((i) => fromCrossref(i)).filter((r): r is Rec => !!r) };
}
