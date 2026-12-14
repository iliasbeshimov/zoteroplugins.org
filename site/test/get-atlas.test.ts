import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { onRequestGet, SLUG } from "../functions/get/zotero-atlas/[slug].ts";

const XPI = new Uint8Array([80, 75, 3, 4, 1, 2, 3]);
const SHA = createHash("sha256").update(XPI).digest("hex");
const URL_ =
  "https://github.com/iliasbeshimov/zotero-atlas/releases/download/v1.7.0/zotero-atlas-1.7.0.xpi";

/** The site's own files: plugin pages that exist, and the Atlas file record. */
const env = (file: object = { version: "1.7.0", url: URL_, sha256: SHA }) => ({
  ASSETS: {
    fetch: async (req: Request | string) => {
      const u = new URL(String(req));
      if (u.pathname === "/data/atlas-file.json") return Response.json(file);
      if (u.pathname === "/p/zoplicate.json") return Response.json({ slug: "zoplicate" });
      return new Response("nope", { status: 404 });
    },
  },
});
const get = (slug: string, e = env()) =>
  onRequestGet({
    request: new Request(`https://zoteroplugins.org/get/zotero-atlas/${slug}`),
    env: e,
    params: { slug },
  });

afterEach(() => vi.unstubAllGlobals());

describe("Atlas download named for a plugin", () => {
  it("serves Atlas's release as zotero-atlas+<slug>.xpi, checked against its hash", async () => {
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => {
      fetched.push(u);
      return new Response(XPI);
    });
    const r = await get("zoplicate");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toBe(
      'attachment; filename="zotero-atlas+zoplicate.xpi"',
    );
    expect(r.headers.get("content-type")).toBe("application/octet-stream");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(XPI);
    expect(fetched).toEqual([URL_]);
  });

  it("404 for a slug without a plugin page, a bad slug or Atlas itself", async () => {
    vi.stubGlobal("fetch", async () => new Response(XPI));
    for (const s of ["nope", "../x", "a/b", "", "zotero-atlas", "x\r\nset-cookie: a", "-x"])
      expect((await get(s)).status, s).toBe(404);
    expect(SLUG.test("zotero-legal-translators")).toBe(true);
  });

  it("serves it as zotero-atlas+for-<pack>.xpi for a plugin pack; 404 for a pack that isn't one", async () => {
    vi.stubGlobal("fetch", async () => new Response(XPI));
    const r = await get("for-phd-students");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toBe(
      'attachment; filename="zotero-atlas+for-phd-students.xpi"',
    );
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(XPI);
    for (const s of ["for-undergraduates", "for-masters-students", "for-researchers"])
      expect((await get(s)).status, s).toBe(200);
    for (const s of ["for-cooks", "for-", "for-phd-students-1"])
      expect((await get(s)).status, s).toBe(404);
  });

  it("502, never a file, when GitHub's file doesn't match or can't be fetched", async () => {
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2, 3])));
    expect((await get("zoplicate")).status).toBe(502);
    vi.stubGlobal("fetch", async () => new Response("down", { status: 503 }));
    expect((await get("zoplicate")).status).toBe(502);
    vi.stubGlobal("fetch", async () => new Response(XPI));
    expect((await get("zoplicate", env({ url: null, sha256: null }))).status).toBe(502);
  });
});
