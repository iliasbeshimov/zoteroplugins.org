import { readFileSync } from "node:fs";
import type { APIRoute } from "astro";
import { ROOT } from "../../lib/atlas.ts";

/**
 * The Zotero Atlas release file that functions/get/zotero-atlas/[slug].ts hands out, from Atlas's
 * own profile: its address on GitHub and the SHA-256 of the file we checked.
 */
export const GET: APIRoute = () => {
  const p = JSON.parse(readFileSync(`${ROOT}generated/zotero-atlas/profile.json`, "utf8"));
  const a = p.install?.asset ?? {};
  return new Response(
    JSON.stringify({
      version: p.install?.version ?? null,
      url: a.url ?? null,
      sha256: a.sha256 ?? null,
    }),
    { headers: { "Content-Type": "application/json" } },
  );
};
