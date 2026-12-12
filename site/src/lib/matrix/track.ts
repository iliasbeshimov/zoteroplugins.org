/**
 * The two analytics events of the literature review matrix page, and the one rule that lets them
 * reach Google Analytics: a fixed list of names and, for each, a fixed list of values. The page
 * dispatches `zp:track` on the window with `{event, ...values}`; lib/clicks.ts calls trackPayload and
 * pushes what it returns (or nothing). Nothing typed or pasted can pass: every value is one of the
 * strings below, and anything else drops the whole event.
 */
export const ENTRY_BUCKETS = ["1-10", "11-25", "26-50", "51-100"] as const;
export const FOUND_BUCKETS = ["0-25", "26-50", "51-75", "76-100"] as const;
export const SERVICES = ["ok", "limited", "down", "budget"] as const;
export const EXAMPLE = ["example", "own"] as const;
export const FORMATS = ["xlsx", "csv", "ris", "dois", "copy"] as const;

type Allowed = Record<string, readonly string[]>;
const EVENTS: Record<string, Allowed> = {
  matrix_lookup: {
    entries: ENTRY_BUCKETS,
    service: SERVICES,
    example: EXAMPLE,
    found: FOUND_BUCKETS,
  },
  matrix_export: { format: FORMATS, example: EXAMPLE, rows: ENTRY_BUCKETS },
};

export const TRACK_EVENTS = Object.keys(EVENTS);

export const entryBucket = (n: number) =>
  n <= 10 ? "1-10" : n <= 25 ? "11-25" : n <= 50 ? "26-50" : "51-100";
export const foundBucket = (pct: number) =>
  pct <= 25 ? "0-25" : pct <= 50 ? "26-50" : pct <= 75 ? "51-75" : "76-100";

export interface TrackPayload {
  name: string;
  /** Packed into the `control_value` dimension. */
  controlValue: string;
  /** The `results` dimension. */
  results: string;
}

/** The event as it is sent, or null when anything in it isn't on the list. */
export function trackPayload(detail: unknown): TrackPayload | null {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return null;
  const d = detail as Record<string, unknown>;
  const name = d.event;
  if (typeof name !== "string" || !Object.hasOwn(EVENTS, name)) return null;
  const spec = EVENTS[name];
  const keys = Object.keys(d).filter((k) => k !== "event");
  const fields = Object.keys(spec);
  if (keys.length !== fields.length || keys.some((k) => !fields.includes(k))) return null;
  for (const f of fields) {
    const v = d[f];
    if (typeof v !== "string" || !spec[f].includes(v)) return null;
  }
  const v = (f: string) => d[f] as string;
  return name === "matrix_lookup"
    ? { name, controlValue: `${v("entries")}|${v("service")}|${v("example")}`, results: v("found") }
    : { name, controlValue: `${v("format")}|${v("example")}`, results: v("rows") };
}

/** What a click may send as its value: nothing from a menu or field inside a quiet region. */
export const clickValue = (quiet: boolean, tag: string, value: string | undefined) =>
  quiet && /^(?:SELECT|INPUT|TEXTAREA)$/i.test(tag) ? undefined : value;
