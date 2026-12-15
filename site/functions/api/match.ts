/**
 * POST /api/match: which plugins would do what a visitor described in the browse page's search
 * box. Two questions to TypeSafe's decision model, which answers with probabilities, not text:
 *
 *  1. Which feature words ("translation", "rename", "duplicate") describe a plugin that would
 *     meet the need? The words it picks, with the visitor's own, choose the SHORTLIST plugins
 *     most worth reading (src/lib/shortlist.ts, from /match-index.json).
 *  2. For each of those: would installing it give the user what they asked for? Those it is at
 *     least half sure of are returned, and the page folds them into its keyword results
 *     (src/lib/match.ts).
 *
 * Only the typed words are sent: no IP address, no cookie, nothing else about the visitor.
 * Answers are cached for a day per query. Limits: the page's own origin only, MAX_CHARS, and a
 * daily number of searches when the MATCH_KV namespace is bound (MATCH_DAILY_CAP).
 * Secret: TYPESAFE_API_KEY. Without it the function answers "off" and the page keeps its
 * keyword results, as it does on any error here.
 */

import { cleanQuery, MAX_CHARS, type Match, MIN_CHARS } from "../../src/lib/match.ts";
import { type MatchIndex, shortlist } from "../../src/lib/shortlist.ts";

interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

interface Env {
  TYPESAFE_API_KEY?: string;
  MATCH_KV?: KV;
  MATCH_DAILY_CAP?: string;
  ASSETS?: { fetch(input: Request | string | URL): Promise<Response> };
}

type Doc = MatchIndex["docs"][number];

const ENDPOINT = "https://api.typesafe.ai/v1/systemone";
/** Plugins the model reads, in one request: its input limit sits between 200 and 400 of them. */
export const SHORTLIST = 180;
/** Feature words that count towards the shortlist: the model's surest, above WORD_FLOOR. */
const WORDS_KEPT = 12;
const WORD_FLOOR = 0.3;
const WORDS_MS = 2000;
const JUDGE_MS = 3500;
export const FLOOR = 0.5;
export const MAX_MATCHES = 40;
const DAILY_CAP = 400;
const CACHE_VERSION = "2";

const ABOUT =
  "Zotero is a desktop reference manager. Plugins are add-ons installed into it. `need` is what a " +
  "Zotero user typed into a plugin directory's search box: a question, a wish or a problem. Each " +
  "entry in `plugins` describes one plugin in its own words.";
const ABOUT_WORDS =
  "Zotero is a desktop reference manager; plugins add features to it. `need` is what a user typed " +
  "into a plugin directory's search box. Each question names one word; answer whether a plugin " +
  "that gives the user what `need` asks for would be described with that word.";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

async function model(
  body: unknown,
  key: string,
  ms: number,
): Promise<Record<string, { noul?: unknown }> | null> {
  try {
    const r = await fetch(ENDPOINT, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ms),
    });
    if (!r.ok) return null;
    return ((await r.json()) as { answers?: Record<string, { noul?: unknown }> }).answers ?? null;
  } catch {
    return null;
  }
}

/** Question 1: one yes/no per feature word. */
export function wordsBody(need: string, words: MatchIndex["words"]) {
  const questions: Record<string, unknown> = {};
  words.forEach(([word], i) => {
    questions[`w${i}`] = { type: "noul", instructions: `"${word}"?` };
  });
  return { model: "jev-latest", state: { about: ABOUT_WORDS, need }, questions };
}

/** Question 2: the need, the shortlisted plugins, and one yes/no for each. */
export function judgeBody(need: string, docs: Doc[]) {
  const plugins: Record<string, unknown> = {};
  const questions: Record<string, unknown> = {};
  for (const d of docs) {
    plugins[d.slug] = { name: d.name, does: d.text, ...(d.more ? { description: d.more } : {}) };
    questions[d.slug] = {
      type: "noul",
      instructions: `Would installing \`plugins.${d.slug}\` give the user what \`need\` asks for, or most of it?`,
      criteria: {
        true: `The described features of \`plugins.${d.slug}\` directly do what \`need\` asks, or most of it.`,
        false: `\`plugins.${d.slug}\` only shares the broad topic or some words with \`need\`, or does something different.`,
      },
    };
  }
  return { model: "jev-latest", state: { about: ABOUT, need, plugins }, questions };
}

// The index, kept between requests on the same isolate.
let indexAt = 0;
let index: MatchIndex | null = null;
async function loadIndex(request: Request, env: Env): Promise<MatchIndex> {
  if (index && Date.now() - indexAt < 10 * 60_000) return index;
  const url = new URL("/match-index.json", request.url);
  const r = await (env.ASSETS ? env.ASSETS.fetch(url) : fetch(url));
  if (!r.ok) throw new Error("no index");
  index = (await r.json()) as MatchIndex;
  indexAt = Date.now();
  return index;
}

/** Counts today's searches put to the model; false once the day's allowance is used. Not exact: good enough for a ceiling. */
async function underCap(env: Env): Promise<boolean> {
  if (!env.MATCH_KV) return true;
  const cap = Number(env.MATCH_DAILY_CAP) || DAILY_CAP;
  const day = `match:${new Date().toISOString().slice(0, 10)}`;
  try {
    const n = Number(await env.MATCH_KV.get(day)) || 0;
    if (n >= cap) return false;
    await env.MATCH_KV.put(day, String(n + 1), { expirationTtl: 3 * 86_400 });
  } catch {}
  return true;
}

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }) => {
  // The page's own script only: another site's page, or a script without an Origin, is refused.
  const origin = request.headers.get("origin");
  if (!origin || new URL(origin).host !== new URL(request.url).host)
    return json({ status: "invalid" }, 403);
  let body: { q?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ status: "invalid" }, 400);
  }
  if (typeof body.q !== "string" || body.q.length > MAX_CHARS * 2)
    return json({ status: "invalid" }, 400);
  const q = cleanQuery(body.q);
  if (q.length < MIN_CHARS) return json({ status: "invalid" }, 400);
  const key = env.TYPESAFE_API_KEY;
  if (!key) return json({ status: "off" }, 503);

  const cacheKey = new Request(
    `${new URL(request.url).origin}/api/match/cached?v=${CACHE_VERSION}&q=${encodeURIComponent(q.toLowerCase())}`,
  );
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  try {
    const hit = await cache?.match(cacheKey);
    if (hit) return json(await hit.json());
  } catch {}

  if (!(await underCap(env))) return json({ status: "busy" }, 429);
  let ix: MatchIndex;
  try {
    ix = await loadIndex(request, env);
  } catch {
    return json({ status: "error" }, 502);
  }

  // 1. The feature words. If this fails, the visitor's own words still make a shortlist.
  const said = await model(wordsBody(q, ix.words), key, WORDS_MS);
  const picked: [string, number][] = [];
  if (said)
    ix.words.forEach(([, s], i) => {
      const p = said[`w${i}`]?.noul;
      if (typeof p === "number" && p >= WORD_FLOOR) picked.push([s, p]);
    });
  picked.sort((a, b) => b[1] - a[1]).splice(WORDS_KEPT);

  // 2. The plugins worth reading.
  const docs = shortlist(ix, q, picked, SHORTLIST).map((i) => ix.docs[i]);
  const matches: Match[] = [];
  if (docs.length) {
    const answers = await model(judgeBody(q, docs), key, JUDGE_MS);
    if (!answers) return json({ status: "error" }, 502);
    for (const d of docs) {
      const p = answers[d.slug]?.noul;
      if (typeof p === "number" && p >= FLOOR) matches.push([d.slug, Math.round(p * 100) / 100]);
    }
    matches.sort((a, b) => b[1] - a[1]).splice(MAX_MATCHES);
  }
  const result = { status: "ok", matches, partial: !said };
  if (said)
    try {
      await cache?.put(
        cacheKey,
        new Response(JSON.stringify(result), {
          headers: { "content-type": "application/json", "cache-control": "public, max-age=86400" },
        }),
      );
    } catch {}
  return json(result);
};

export const onRequest = () => json({ status: "invalid" }, 405);
