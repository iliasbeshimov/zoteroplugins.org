/**
 * A developer's response, and our reply, as the plugin page shows them. Developers write in the
 * GitHub issue form, so responses use Markdown: the common parts are rendered (headings, lists,
 * code, bold, links), everything else stays as written. All text is escaped before any tag is
 * added. Long responses are folded after their opening blocks.
 */

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Inline Markdown: `code`, **bold**, [text](https://…) and bare https links. */
export function inline(text: string): string {
  return text
    .split(/(`[^`\n]+`)/)
    .map((part, i) => {
      if (i % 2 === 1) return `<code>${esc(part.slice(1, -1))}</code>`;
      const links: string[] = [];
      // Links are set aside behind private-use marks while the rest is escaped.
      const keep = (html: string) => `\uE000${links.push(html) - 1}\uE001`;
      const withLinks = part
        .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t: string, u: string) =>
          keep(`<a href="${esc(u)}" rel="nofollow ugc noopener">${esc(t)}</a>`),
        )
        .replace(/https?:\/\/[^\s<>()"'`]+[^\s<>()"'`.,;:!?]/g, (u) =>
          keep(`<a href="${esc(u)}" rel="nofollow ugc noopener">${esc(u)}</a>`),
        );
      return esc(withLinks)
        .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\uE000(\d+)\uE001/g, (_, n: string) => links[Number(n)] ?? "");
    })
    .join("");
}

const indentOf = (line: string) => line.match(/^\s*/)?.[0].length ?? 0;
const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s+(.*)$/;
const FENCE = /^\s*(```|~~~)/;
const HEADING = /^\s*#{1,6}\s+(.*?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;

const QUOTE = /^\s*>\s?(.*)$/;

/** One block of a message: its HTML, its text for measuring, and a paragraph's own lines. */
export interface Block {
  html: string;
  plain: string;
  lines?: string[];
}

const plainOf = (html: string) =>
  html
    .replace(/<br>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&(amp|lt|gt|quot);/g, "_");

/** A paragraph: its lines kept apart, as GitHub shows a message's single line breaks. */
const paragraph = (lines: string[]): Block => {
  const html = `<p>${lines.map(inline).join("<br>")}</p>`;
  return { html, plain: plainOf(html), lines };
};

/**
 * The text as blocks: paragraphs (line breaks kept), quotes, headings, lists and code.
 */
export function blockList(text: string): Block[] {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .split("\n");
  const out: Block[] = [];
  const push = (html: string) => out.push({ html, plain: plainOf(html) });
  let para: string[] = [];
  let quote: string[] | null = null;
  let list: { ordered: boolean; indent: number; items: string[] } | null = null;
  const flush = () => {
    if (para.length) out.push(paragraph(para));
    if (quote) {
      const parts = quote
        .join("\n")
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => `<p>${p.split("\n").map(inline).join("<br>")}</p>`);
      if (parts.length) push(`<blockquote>${parts.join("")}</blockquote>`);
    }
    if (list) {
      const tag = list.ordered ? "ol" : "ul";
      push(`<${tag}>${list.items.map((t) => `<li>${inline(t)}</li>`).join("")}</${tag}>`);
    }
    para = [];
    quote = null;
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (FENCE.test(line)) {
      flush();
      const mark = (line.match(FENCE)?.[1] ?? "```") as string;
      const code: string[] = [];
      for (i++; i < lines.length && !(lines[i] as string).trim().startsWith(mark); i++)
        code.push(lines[i] as string);
      const cut = Math.min(...code.filter((l) => l.trim()).map(indentOf), Infinity);
      const body = code.map((l) => l.slice(Number.isFinite(cut) ? cut : 0)).join("\n");
      if (body.trim()) push(`<pre><code>${esc(body.replace(/^\n+|\n+$/g, ""))}</code></pre>`);
      continue;
    }
    const q = line.match(QUOTE);
    if (q) {
      if (!quote) {
        flush();
        quote = [];
      }
      quote.push(q[1] ?? "");
      continue;
    }
    if (!line.trim() || RULE.test(line)) {
      flush();
      continue;
    }
    if (quote) flush();
    const heading = line.match(HEADING);
    if (heading) {
      flush();
      push(`<p class="rh"><strong>${inline(heading[1] ?? "")}</strong></p>`);
      continue;
    }
    const item = line.match(LIST_ITEM);
    if (item) {
      const ordered = /\d/.test(item[1] ?? "");
      const current = list as { ordered: boolean; indent: number; items: string[] } | null;
      if (!current || current.ordered !== ordered || indentOf(line) > current.indent + 1) {
        flush();
        list = { ordered, indent: indentOf(line), items: [] };
      }
      (list as unknown as { items: string[] }).items.push(item[2] ?? "");
      continue;
    }
    const current = list as { indent: number; items: string[] } | null;
    if (current && indentOf(line) > current.indent) {
      current.items[current.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    if (current) flush();
    para.push(line.trim());
  }
  flush();
  return out;
}

/** The text as HTML blocks. */
export function blocks(text: string): string[] {
  return blockList(text).map((b) => b.html);
}

/** About 60 words of a message show; the rest folds behind "Read more". */
export const FOLD_AT = 380;
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * A message as the page shows it: the opening up to about FOLD_AT characters (so long links count),
 * cut at a sentence or line end inside a long paragraph, and the rest to fold. Nothing folds when
 * the rest is under 25 words or 150 characters. The same rule for the developer and for us.
 */
export function foldMessage(text: string): { shown: string[]; more: string[]; moreWords: number } {
  const all = blockList(text);
  const whole = { shown: all.map((b) => b.html), more: [], moreWords: 0 };
  const shown: Block[] = [];
  const more: Block[] = [];
  let used = 0;
  for (let i = 0; i < all.length; i++) {
    const b = all[i] as Block;
    const fits = used + b.plain.length <= FOLD_AT;
    // A block that fits shows; so does a first block that can't be cut (a list, a quote, code).
    if (fits || (!shown.length && !b.lines)) {
      shown.push(b);
      used += b.plain.length;
      continue;
    }
    if (b.lines) {
      // A long paragraph is cut at a sentence or line end; at least one sentence shows.
      const units = b.lines.flatMap((l) =>
        l.split(/(?<=[.!?])\s+/).map((s, k, a) => ({ s, end: k === a.length - 1 })),
      );
      let k = 0;
      for (; k < units.length; k++) {
        const len = (units[k] as { s: string }).s.length + 1;
        if (used + len > FOLD_AT && (shown.length || k > 0)) break;
        used += len;
      }
      const toLines = (us: typeof units) => {
        const out: string[] = [];
        let cur = "";
        for (const u of us) {
          cur = cur ? `${cur} ${u.s}` : u.s;
          if (u.end) {
            out.push(cur);
            cur = "";
          }
        }
        if (cur) out.push(cur);
        return out;
      };
      if (k > 0) shown.push(paragraph(toLines(units.slice(0, k))));
      if (k < units.length) more.push(paragraph(toLines(units.slice(k))));
    } else more.push(b);
    more.push(...all.slice(i + 1));
    break;
  }
  // A heading on its own at the end goes with what it introduces.
  while (shown.length > 1 && /^<p class="rh">/.test((shown.at(-1) as Block).html))
    more.unshift(shown.pop() as Block);
  const rest = more.map((b) => b.plain).join(" ");
  if (!more.length || rest.length < 150 || words(rest) < 25) return whole;
  return { shown: shown.map((b) => b.html), more: more.map((b) => b.html), moreWords: words(rest) };
}
