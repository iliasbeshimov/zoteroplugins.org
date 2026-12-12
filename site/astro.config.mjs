import { existsSync, readFileSync, writeFileSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

// Cards for repos that moved on GitHub redirect to the card for the new name, from the list the
// pipeline keeps (data/generated/redirects.json). Cloudflare Pages reads dist/_redirects.
const movedCards = {
  name: "moved-cards",
  hooks: {
    "astro:build:done": ({ dir }) => {
      const src = new URL("../data/generated/redirects.json", import.meta.url);
      const all = existsSync(src) ? (JSON.parse(readFileSync(src, "utf8")).moved ?? []) : [];
      // A redirect never takes a live card's addresses (Cloudflare serves _redirects before the
      // page) and never points at itself, whatever the file says.
      const live = (slug) =>
        existsSync(new URL(`../data/generated/${slug}/profile.json`, import.meta.url));
      const moved = all.filter(({ slug, target }) => slug !== target && !live(slug));
      const lines = moved.flatMap(({ slug, target }) => [
        `/p/${slug} /p/${target} 301`,
        // The addresses pages declared as canonical until 2026-11-05; Google still asks for them.
        `/p/${slug}.html /p/${target} 301`,
        `/p/${slug}.json /p/${target}.json 301`,
        `/badge/${slug}.svg /badge/${target}.svg 301`,
        `/developers/${slug} /developers/${target} 301`,
        `/developers/${slug}.html /developers/${target} 301`,
      ]);
      // Folders with no page of their own (Google asked for both): the list of every card, and
      // where the badges are explained.
      lines.push(
        "/p/ /a-z 301",
        "/p /a-z 301",
        "/badge/ /developers#badge 301",
        "/badge /developers#badge 301",
      );
      writeFileSync(new URL("_redirects", dir), `${lines.join("\n")}\n`);
    },
  },
};

export default defineConfig({
  site: "https://zoteroplugins.org",
  output: "static",
  trailingSlash: "never",
  // "file" (browse.html) so Cloudflare Pages serves /browse without redirecting to /browse/.
  build: { format: "file" },
  vite: { plugins: [tailwindcss()] },
  integrations: [movedCards],
});
