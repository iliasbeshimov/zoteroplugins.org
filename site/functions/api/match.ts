/**
 * POST /api/match: which plugins would do what a visitor described in the browse page's search
 * box. It sends the typed words and every listed plugin's name and summary (search.json) to
 * TypeSafe's decision model, which answers one yes/no question per plugin with a probability,
 * and returns the plugins it is at least half sure of. The page folds them into its keyword
 * results (src/lib/match.ts). Only the typed words are sent: no IP address, no cookie, nothing
 * else about the visitor.
 *
 * Answers are cached for a day per query. Limits: the page's own origin only, MAX_CHARS, and a
 * daily number of model questions when the MATCH_KV namespace is bound (MATCH_DAILY_CAP).
 * Secret: TYPESAFE_API_KEY. Without it the function answers "off" and the page keeps its
 * keyword results, as it does on any error here.
 */

import { cleanQuery, MAX_CHARS, type Match, MIN_CHARS } from "../../src/lib/match.ts";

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

interface Doc {
  slug: string;
  name: string;
  desc: string;
  does: string;
}

const ENDPOINT = "https://api.typesafe.ai/v1/systemone";
/** Plugins per request: the model's input limit sits between 200 and 400 of these. */
export const CHUNK = 150;
/** A request slower than this is dropped; the answer is then partial and isn't cached. */
const CHUNK_MS = 2500;
export const FLOOR = 0.5;
export const MAX_MATCHES = 40;
const DAILY_CAP = 400;
const CACHE_VERSION = "1";

const ABOUT =
  "Zotero is a desktop reference manager. Plugins are add-ons installed into it. `need` is what a " +
  "Zotero user typed into a plugin directory's search box: a question, a wish or a problem. Each " +
  "entry in `plugins` describes one plugin in its own words.";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/** What the model reads about one plugin: its name, its summary, and the start of its own description. */
export function pluginText(d: Doc) {
  const t: Record<string, string> = { name: d.name, does: d.does || d.desc.slice(0, 300) };
  if (d.does && d.desc) t.description = d.desc.slice(0, 200);
  return t;
}

/** One request: the need, a batch of plugins, and one yes/no question for each. */
export function buildBody(need: string, docs: Doc[]) {
  const plugins: Record<string, unknown> = {};
  const questions: Record<string, unknown> = {};
  for (const d of docs) {
    plugins[d.slug] = pluginText(d);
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

async function ask(need: string, docs: Doc[], key: string): Promise<Match[] | null> {
  try {
    const r = await fetch(ENDPOINT, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(buildBody(need, docs)),
      signal: AbortSignal.timeout(CHUNK_MS),
    });
    if (!r.ok) return null;
    const out = (await r.json()) as { answers?: Record<string, { noul?: unknown }> };
    if (!out.answers) return null;
    const found: Match[] = [];
    for (const d of docs) {
      const p = out.answers[d.slug]?.noul;
      if (typeof p === "number" && p >= FLOOR) found.push([d.slug, Math.round(p * 100) / 100]);
    }
    return found;
  } catch {
    return null;
  }
}

// The catalogue as the model sees it, kept between requests on the same isolate.
let docsAt = 0;
let docs: Doc[] = [];
async function loadDocs(request: Request, env: Env): Promise<Doc[]> {
  if (docs.length && Date.now() - docsAt < 10 * 60_000) return docs;
  const url = new URL("/search.json", request.url);
  const r = await (env.ASSETS ? env.ASSETS.fetch(url) : fetch(url));
  if (!r.ok) throw new Error("no catalogue");
  docs = ((await r.json()) as Doc[]).filter((d) => d.slug && (d.does || d.desc));
  docsAt = Date.now();
  return docs;
}

/** Counts today's model questions; false once the day's allowance is used. Not exact: good enough for a ceiling. */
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
  if (!env.TYPESAFE_API_KEY) return json({ status: "off" }, 503);

  const cacheKey = new Request(
    `${new URL(request.url).origin}/api/match/cached?v=${CACHE_VERSION}&q=${encodeURIComponent(q.toLowerCase())}`,
  );
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  try {
    const hit = await cache?.match(cacheKey);
    if (hit) return json(await hit.json());
  } catch {}

  if (!(await underCap(env))) return json({ status: "busy" }, 429);
  let all: Doc[];
  try {
    all = await loadDocs(request, env);
  } catch {
    return json({ status: "error" }, 502);
  }
  const parts: Doc[][] = [];
  for (let i = 0; i < all.length; i += CHUNK) parts.push(all.slice(i, i + CHUNK));
  const key = env.TYPESAFE_API_KEY;
  const answers = await Promise.all(parts.map((p) => ask(q, p, key)));
  const failed = answers.filter((a) => a === null).length;
  if (failed > parts.length / 2) return json({ status: "error" }, 502);
  const matches = answers
    .flatMap((a) => a ?? [])
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_MATCHES);
  const result = { status: "ok", matches, partial: failed > 0 };
  if (!failed)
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
