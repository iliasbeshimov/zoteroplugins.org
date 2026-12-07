import type { APIRoute } from "astro";
import { allPlugins, type Plugin } from "../../../lib/atlas.ts";
import { downloadsBadge } from "../../../lib/badge.ts";

/** The downloads badge for READMEs: the count in /p/<slug>.json, as a static SVG per plugin. */
export function getStaticPaths() {
  return allPlugins().map((p) => ({ params: { slug: p.slug }, props: { p } }));
}

export const GET: APIRoute = ({ props }) => {
  const p = (props as { p: Plugin }).p;
  // An unknown count is "—" in `downloads` and 0 in `downloadsN`; the badge says "—" too.
  const svg = downloadsBadge(p.downloads === "—" ? null : p.downloadsN);
  return new Response(svg, { headers: { "Content-Type": "image/svg+xml" } });
};
