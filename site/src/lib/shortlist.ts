import { stem, tokenize } from "./search.ts";

/**
 * The shortlist behind /api/match: instead of putting every plugin to the decision model, the
 * model first scores a list of feature words ("translation", "rename", "duplicate") against what
 * the visitor typed, and the plugins described with the words it picks, or with the visitor's
 * own words, are the ones it then reads. Built once per site build (/match-index.json), so the
 * function only adds up scores.
 */

export interface MatchDoc {
  slug: string;
  name: string;
  desc: string;
  does: string;
  jobs: string;
  ask: string;
}

export interface MatchIndex {
  /** One entry per listed plugin; postings refer to positions here. */
  docs: { slug: string; name: string; text: string; more?: string }[];
  /** Feature words the model is asked about: [word as people write it, its stem]. */
  words: [string, string][];
  /** For each stem, the plugins whose name, summary, jobs or "asked for as" phrases have it. */
  postings: Record<string, number[]>;
}

/** Feature words are neither rare (a product name) nor everywhere ("paper"). */
const MIN_DF = 6;
const MAX_DF = 320;
const HAN = /\p{Script=Han}/u;

const stemsOf = (text: string) => {
  const out = new Set<string>();
  for (const t of tokenize(text)) {
    const s = stem(t);
    if (s) out.add(s);
  }
  return out;
};

export function buildMatchIndex(all: MatchDoc[]): MatchIndex {
  const docs = all.filter((d) => d.slug && (d.does || d.desc));
  const postings: Record<string, number[]> = {};
  const df = new Map<string, number>();
  const forms = new Map<string, Map<string, number>>();
  docs.forEach((d, i) => {
    for (const s of stemsOf(`${d.name} ${d.does} ${d.jobs} ${d.ask}`)) {
      postings[s] ??= [];
      postings[s].push(i);
    }
    const seen = new Set<string>();
    for (const t of tokenize(`${d.ask} ${d.jobs}`)) {
      const s = stem(t);
      if (!s || HAN.test(t) || /^\d+$/.test(t)) continue;
      const f = forms.get(s) ?? new Map<string, number>();
      f.set(t, (f.get(t) ?? 0) + 1);
      forms.set(s, f);
      if (!seen.has(s)) {
        seen.add(s);
        df.set(s, (df.get(s) ?? 0) + 1);
      }
    }
  });
  const words = [...df]
    .filter(([, n]) => n >= MIN_DF && n <= MAX_DF)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([s]): [string, string] => [
      [...(forms.get(s) ?? [])].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
      s,
    ]);
  return {
    docs: docs.map((d) => ({
      slug: d.slug,
      name: d.name,
      text: d.does || d.desc.slice(0, 300),
      ...(d.does && d.desc ? { more: d.desc.slice(0, 200) } : {}),
    })),
    words,
    postings,
  };
}

/** How much a model-picked word counts beside one of the visitor's own words. */
const WORD_WEIGHT = 1.5;

/**
 * The `size` plugins most worth reading for a query: each scores by the visitor's words it is
 * described with and by the feature words the model picked (`picked`: word stem and the model's
 * probability), rarer words counting more.
 */
export function shortlist(
  index: MatchIndex,
  query: string,
  picked: [stem: string, p: number][],
  size: number,
): number[] {
  const n = index.docs.length;
  const score = new Float64Array(n);
  const add = (s: string, weight: number) => {
    const list = index.postings[s];
    if (!list || !weight) return;
    const w = weight * Math.log(1 + n / (1 + list.length));
    for (const i of list) score[i] += w;
  };
  const own = stemsOf(query);
  for (const s of own) add(s, 1);
  for (const [s, p] of picked) add(s, WORD_WEIGHT * p * p);
  return [...score.keys()]
    .filter((i) => score[i] > 0)
    .sort((a, b) => score[b] - score[a] || a - b)
    .slice(0, size);
}
