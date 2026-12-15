import { type Hit, stem, tokenize } from "./search.ts";

/**
 * The second half of the browse page's search: for a described need ("my PDFs have random file
 * names"), /api/match asks a decision model which plugins would do it, reading the summaries of
 * the plugins closest to it (lib/shortlist.ts). Its answer is folded into the keyword hits (lib/search.ts): the plugins it picked lead,
 * the keyword hits follow. This module is the part both the page and the tests can run.
 */

/** One plugin the model picked: its slug and how sure the model is (0.5 to 1). */
export type Match = [slug: string, p: number];

export const MIN_CHARS = 4;
export const MAX_CHARS = 300;

/** The query as it is sent and cached: one line, single spaces, trimmed, at most MAX_CHARS. */
export const cleanQuery = (q: unknown): string =>
  typeof q === "string"
    ? q
        // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_CHARS)
    : "";

/**
 * Whether a query is worth asking the model about. A plugin's name or one or two feature words
 * ("zotfile", "translate PDFs") are what the keyword search is good at; a sentence, or a query
 * the keyword search finds nothing for, is where reading the summaries helps.
 */
export function wantsMatch(query: string, keywordHits: number): boolean {
  const q = cleanQuery(query);
  if (q.length < MIN_CHARS) return false;
  if (/^(?:https?:\/\/|[\w.-]+\/[\w.-]+$)/i.test(q)) return false; // a pasted link or owner/repo
  const words = q.split(" ").length;
  const meaning = new Set(
    tokenize(q)
      .map((t) => stem(t))
      .filter(Boolean),
  ).size;
  return words >= 4 || meaning >= 3 || (keywordHits === 0 && meaning >= 1);
}

/**
 * Keyword hits with the model's picks placed first. Picks are ordered by how sure the model is,
 * in tenths (the list's own tie-breaker, downloads, orders plugins it is equally sure of); the
 * keyword hits it didn't pick keep their order after them.
 */
export function mergeHits(keyword: Hit[] | null, matches: Match[]): Hit[] {
  const top = Math.max(0, ...(keyword ?? []).map((h) => h.score));
  const picked = new Map(matches.map(([slug, p]) => [slug, top + 1 + Math.round(p * 10)]));
  const rest = (keyword ?? []).filter((h) => !picked.has(h.slug));
  return [...[...picked].map(([slug, score]) => ({ slug, score })), ...rest].sort(
    (a, b) => b.score - a.score,
  );
}
