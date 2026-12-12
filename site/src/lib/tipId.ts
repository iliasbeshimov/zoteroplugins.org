/**
 * Ids for tooltips, numbered per page (tip-1, tip-2, …). Every page render has its own request, so
 * counting per request keeps them unique on a page and the same from one build to the next, and
 * short runs of digits compress far better than random strings on pages with a thousand cards.
 */
const counts = new WeakMap<Request, number>();

export function tipId(request: Request): string {
  const n = (counts.get(request) ?? 0) + 1;
  counts.set(request, n);
  return `tip-${n}`;
}

const shared = new WeakMap<Request, Map<string, string>>();

/**
 * One id per explanation text on a page, for tooltips that repeat (Tip.astro `shared`). `first` is
 * true for the label that should carry the text; the rest point to it.
 */
export function sharedTipId(request: Request, text: string): { id: string; first: boolean } {
  const ids = shared.get(request) ?? new Map<string, string>();
  shared.set(request, ids);
  const seen = ids.get(text);
  if (seen) return { id: seen, first: false };
  const id = tipId(request);
  ids.set(text, id);
  return { id, first: true };
}
