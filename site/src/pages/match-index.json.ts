import type { APIRoute } from "astro";
import { shownPlugins } from "../lib/atlas.ts";
import { buildMatchIndex } from "../lib/shortlist.ts";

/** What /api/match reads: every listed plugin's summary, the feature words, and which plugins have which word (see lib/shortlist.ts). */
export const GET: APIRoute = () =>
  new Response(JSON.stringify(buildMatchIndex(shownPlugins().map((p) => p.search))), {
    headers: { "Content-Type": "application/json" },
  });
