/**
 * GET /get/zotero-atlas/<slug>: the Zotero Atlas release file, named "zotero-atlas+<slug>.xpi".
 * A plugin page's install dialog links here. Zotero remembers the file a plugin was installed
 * from, so once Atlas is in it knows which plugin you came for: it installs it (A+, A or B) or
 * opens its page. Only the name changes: the bytes are Atlas's own release from GitHub, served
 * only when they match the SHA-256 in /data/atlas-file.json. A slug with no plugin page is a 404.
 * "for-<pack>" names a plugin pack (/for/<pack>): from 1.9.0 Atlas opens that pack instead.
 */

interface Env {
  ASSETS: { fetch: (req: Request | string) => Promise<Response> };
}
interface Ctx {
  request: Request;
  env: Env;
  params: { slug?: string | string[] };
}

export const SLUG = /^[a-z0-9][a-z0-9._-]{0,99}$/;
/** The packs Atlas knows (START_PACKS in zotero-atlas/src/bootstrap.js). */
export const PACK_SLUGS = ["undergraduates", "masters-students", "phd-students", "researchers"];

const text = (body: string, status: number) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });

const hex = (buf: ArrayBuffer) =>
  Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

export async function onRequestGet({ request, env, params }: Ctx): Promise<Response> {
  const slug = String(
    Array.isArray(params.slug) ? params.slug[0] : (params.slug ?? ""),
  ).toLowerCase();
  if (!SLUG.test(slug) || slug === "zotero-atlas") return text("Not found", 404);
  const origin = new URL(request.url).origin;
  const pack = slug.startsWith("for-") && PACK_SLUGS.includes(slug.slice(4));
  if (!pack) {
    const page = await env.ASSETS.fetch(`${origin}/p/${slug}.json`);
    if (!page.ok) return text("Not found", 404);
  }
  const file = (await (await env.ASSETS.fetch(`${origin}/data/atlas-file.json`)).json()) as {
    url?: string | null;
    sha256?: string | null;
  };
  const failed = () =>
    text(
      "Zotero Atlas couldn't be fetched just now. Download it from https://zoteroatlas.com instead.",
      502,
    );
  if (!file.url || !file.sha256) return failed();
  const res = await fetch(file.url, {
    cf: { cacheTtl: 86400, cacheEverything: true },
  } as RequestInit);
  if (!res.ok) return failed();
  const bytes = await res.arrayBuffer();
  if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== file.sha256) return failed();
  return new Response(bytes, {
    headers: {
      // Not application/x-xpinstall: Firefox would try to install it into Firefox.
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="zotero-atlas+${slug}.xpi"`,
      "cache-control": "public, max-age=3600",
      "x-robots-tag": "noindex",
    },
  });
}
